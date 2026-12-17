import { DeriveClient, type NetworkName } from '@derivexyz/derive-ts'
import type { z } from 'zod'
import { loadTrendMarket, type Caller, type MarketRequest } from '../../../src/api/trendMarket'
import type { TrendMarket } from '../../../src/domain/vaultCycle'
import type { Credentials } from '../env'
import type { Position } from '../strategies/types'
import type { Exchange, Fill, InstrumentSpec, OrderRequest, Portfolio, QueueRequest, VaultInfo } from './types'
import { decodeVaultAction } from './vaultAction'

const num = (x: string | number | null | undefined) => (x === null || x === undefined || x === '' ? NaN : Number(x))
const numOrNull = (x: string | null | undefined) => (x === null || x === undefined ? null : Number(x))

/** Decimal string for the wire: no exponent, trailing zeros trimmed, at most 12 places. */
export function dec(x: number, places = 12): string {
  if (!Number.isFinite(x)) throw new Error(`not a finite number: ${x}`)
  return x.toFixed(places).replace(/\.?0+$/, '') || '0'
}

/**
 * Derive through the official TypeScript SDK (@derivexyz/derive-ts).
 *
 * Market data goes through `client.send('public/…')` into the same loader and zod schemas the web
 * app and the dry-run keeper use (src/api/trendMarket.ts), so all three read the market identically.
 * Vault reads are public. Settling the queues and placing orders need a session key with the
 * curator and trading scopes (DERIVE_SESSION_KEY + DERIVE_OWNER_ADDRESS): without them those calls
 * throw before anything is sent.
 */
export class DeriveExchange implements Exchange {
  readonly kind = 'derive' as const
  readonly client: DeriveClient
  private readonly canSign: boolean
  private loggedIn = false
  private readonly specs = new Map<string, InstrumentSpec>()

  constructor(
    readonly network: NetworkName,
    creds: Credentials = {},
  ) {
    const wallet = creds.ownerKey
    const sessionKey = creds.sessionKey
    this.canSign = !!(sessionKey && creds.ownerAddress) || !!wallet
    this.client = new DeriveClient({ network, ...(sessionKey ? { sessionKey, ownerAddress: creds.ownerAddress } : {}), ...(wallet ? { wallet } : {}) })
  }

  /** Open the websocket and log in, once, before the first private call. */
  async ensureLogin() {
    if (!this.canSign) throw new Error('this needs a Derive signer: set DERIVE_SESSION_KEY and DERIVE_OWNER_ADDRESS on the host')
    if (this.loggedIn) return
    await this.client.connect()
    await this.client.login()
    this.loggedIn = true
  }

  /** The loader's caller: public methods by bare name, parsed with the loader's own schemas. */
  readonly caller: Caller = async <S extends z.ZodType>(method: string, params: Record<string, unknown>, schema: S) => {
    const res = await (this.client.send as (m: string, p: unknown) => Promise<unknown>)(`public/${method}`, params)
    return schema.parse(res) as z.output<S>
  }

  loadMarket(asset: string, req: MarketRequest, nowMs: number): Promise<TrendMarket> {
    return loadTrendMarket(asset, nowMs, this.caller, req)
  }

  async instrument(name: string): Promise<InstrumentSpec> {
    const hit = this.specs.get(name)
    if (hit) return hit
    const i = await this.client.marketData.getInstrument(name)
    const spec = { step: num(i.amount_step), min: num(i.minimum_amount), tick: num(i.tick_size) }
    this.specs.set(name, spec)
    return spec
  }

  async vault(vaultId: number): Promise<VaultInfo> {
    const v = await this.client.vaults.getVault(vaultId)
    const c = v.protocol.config
    return {
      vaultId,
      name: v.name,
      navUsd: numOrNull(v.nav_usd),
      sharePrice: numOrNull(v.simulated_share_price_usd),
      totalShares: num(v.protocol.total_shares),
      depositAsset: c.deposit_spot_asset.toLowerCase(),
      closed: v.protocol.closed,
      mtmCapUsd: numOrNull(v.mtm_cap),
      cooldownSec: c.cooldown_sec,
      maxSlippageBps: c.max_slippage_bps,
      managementFeeBps: c.management_fee_bps,
      performanceFeeBps: c.performance_fee_bps,
    }
  }

  /** `depositAsset` is the currency name of the deposit asset (e.g. USDC), as collaterals are listed by name. */
  async portfolio(vaultId: number, depositAsset: string): Promise<Portfolio> {
    await this.ensureLogin()
    const s = await this.client.subaccounts.get(vaultId)
    const cash = s.collaterals.filter((c) => c.asset_name.toUpperCase() === depositAsset.toUpperCase() || c.currency.toUpperCase() === depositAsset.toUpperCase()).reduce((a, c) => a + num(c.mark_value), 0)
    const positions: Position[] = s.positions.map((p) => ({ instrument: p.instrument_name, amount: num(p.amount), mark: num(p.mark_price) }))
    return { subaccountId: vaultId, valueUsd: num(s.subaccount_value), cash, marginHeadroomUsd: num(s.initial_margin), positions }
  }

  private toRequest(kind: 'deposit' | 'withdraw', r: Awaited<ReturnType<DeriveClient['vaults']['curator']['getLiveMintRequests']>>['requests'][number]): QueueRequest {
    const d = decodeVaultAction(r.signed_action.action.data)
    return { kind, id: r.id, hash: r.user_action_hash, wallet: r.wallet, createdMs: r.creation_timestamp_ms, amount: d?.kind === 'deposit' ? d.amount : undefined, shares: d?.kind === 'withdraw' ? d.shares : undefined }
  }

  async liveDeposits(vaultId: number): Promise<QueueRequest[]> {
    await this.ensureLogin()
    return (await this.client.vaults.curator.getLiveMintRequests(vaultId, 100)).requests.map((r) => this.toRequest('deposit', r))
  }

  async liveWithdrawals(vaultId: number): Promise<QueueRequest[]> {
    await this.ensureLogin()
    return (await this.client.vaults.curator.getLiveBurnRequests(vaultId, 100)).requests.map((r) => this.toRequest('withdraw', r))
  }

  async mint(vaultId: number, req: QueueRequest, sharePrice: number) {
    await this.ensureLogin()
    await this.client.vaults.curator.mintShares({ vaultSubaccountId: vaultId, sharePrice: dec(sharePrice), depositHash: req.hash, requestId: req.id as never })
  }

  async burn(vaultId: number, req: QueueRequest, sharePrice: number) {
    await this.ensureLogin()
    await this.client.vaults.curator.burnShares({ vaultSubaccountId: vaultId, sharePrice: dec(sharePrice), withdrawHash: req.hash, requestId: req.id as never })
  }

  async rejectDeposit(req: QueueRequest, reason: string) {
    await this.ensureLogin()
    await this.client.vaults.curator.rejectDepositRequest(req.id as never, reason.slice(0, 20))
  }

  async placeIoc(vaultId: number, o: OrderRequest): Promise<Fill> {
    await this.ensureLogin()
    const res = await this.client.orders.place({
      subaccountId: vaultId,
      instrumentName: o.instrument,
      direction: o.side,
      amount: dec(o.amount),
      limitPrice: dec(o.limitPrice, 8),
      ...(o.maxFee !== undefined ? { maxFee: dec(o.maxFee, 8) } : {}),
      orderType: 'limit',
      timeInForce: 'ioc',
      reduceOnly: o.reduceOnly,
      label: o.label,
    })
    const ord = res.order
    return { instrument: o.instrument, side: o.side, requested: o.amount, filled: num(ord.filled_amount), avgPrice: num(ord.average_price), fee: num(ord.order_fee), status: String(ord.order_status) }
  }

  async close() {
    await this.client.close().catch(() => undefined)
  }
}
