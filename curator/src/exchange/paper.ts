import type { MarketRequest } from '../../../src/api/trendMarket'
import { intrinsic } from '../../../src/domain/black76'
import { orderFee, PERP_TAKER_RATE } from '../../../src/domain/fees'
import { parseOptionName } from '../../../src/domain/instrument'
import type { TrendMarket } from '../../../src/domain/vaultCycle'
import type { Exchange, Fill, IndexCandle, InstrumentSpec, OrderRequest, Portfolio, QueueRequest, VaultInfo } from './types'

/** Where paper markets come from: live public Derive data (DeriveExchange) or fixed markets in tests. */
export interface MarketSource {
  loadMarket(asset: string, req: MarketRequest, nowMs: number): Promise<TrendMarket>
  indexWindow?(asset: string, fromMs: number, toMs: number): Promise<IndexCandle[]>
}

export interface PaperBook {
  version: 1
  /** Deposit-asset balance (USDC). */
  cash: number
  shares: number
  /** Perps: signed size and the price P&L was last booked at. Options: long quantity (entry is in cash). */
  perps: Record<string, { size: number; mark: number }>
  options: Record<string, number>
  deposits: { wallet: string; amount: number; createdMs: number; nonce: number }[]
  withdrawals: { wallet: string; shares: number; createdMs: number; nonce: number }[]
  nonce: number
  /** Margin the paper exchange charges per unit of perp notional (initial margin). */
  imPerNotional: number
  mtmCapUsd: number | null
}

export const newPaperBook = (seedUsd: number, sharePrice = 1): PaperBook => ({
  version: 1,
  cash: seedUsd,
  shares: seedUsd / sharePrice,
  perps: {},
  options: {},
  deposits: [],
  withdrawals: [],
  nonce: 0,
  imPerNotional: 0.1,
  mtmCapUsd: null,
})

/**
 * A simulated vault subaccount: perps and long options filled at the touch plus Derive's fees,
 * funding, option settlement at the index, and a deposit/withdraw queue that the engine settles the
 * same way it settles Derive's. Every market read refreshes the marks, as Derive's risk engine would.
 */
export class PaperExchange implements Exchange {
  readonly kind = 'paper' as const
  private readonly markets = new Map<string, TrendMarket>()
  private fundedAt?: number

  constructor(
    readonly book: PaperBook,
    private readonly source: MarketSource,
    private readonly depositAssetName = 'USDC',
  ) {}

  async loadMarket(asset: string, req: MarketRequest, nowMs: number): Promise<TrendMarket> {
    const m = await this.source.loadMarket(asset, req, nowMs)
    this.markets.set(asset, m)
    this.mark(nowMs)
    return m
  }

  async indexWindow(asset: string, fromMs: number, toMs: number): Promise<IndexCandle[]> {
    if (!this.source.indexWindow) throw new Error('this market source has no index candles')
    return this.source.indexWindow(asset, fromMs, toMs)
  }

  /** Book perp P&L and funding to the current marks, and settle expired options at the index. */
  mark(nowMs: number) {
    for (const [name, p] of Object.entries(this.book.perps)) {
      const q = this.markets.get(name.replace('-PERP', ''))?.perp
      if (!q) continue
      this.book.cash += p.size * (q.mark - p.mark)
      if (this.fundedAt !== undefined) this.book.cash -= p.size * q.mark * q.fundingHourly * ((nowMs - this.fundedAt) / 3_600_000)
      p.mark = q.mark
    }
    this.fundedAt = nowMs
    for (const [name, qty] of Object.entries(this.book.options)) {
      const o = parseOptionName(name)
      const m = o && this.markets.get(o.currency)
      if (!o || !m || o.expiry * 1000 > nowMs) continue
      this.book.cash += qty * intrinsic(o.type, m.index, o.strike)
      delete this.book.options[name]
    }
  }

  private optionMark(name: string): number {
    const o = parseOptionName(name)
    const q = o && this.markets.get(o.currency)?.chain?.find((x) => x.name === name)
    return q?.mark ?? 0
  }

  navUsd(): number {
    return this.book.cash + Object.entries(this.book.options).reduce((a, [n, q]) => a + q * this.optionMark(n), 0)
  }

  async instrument(name: string): Promise<InstrumentSpec> {
    const asset = name.split('-')[0]!
    const m = this.markets.get(asset)
    if (name.endsWith('-PERP')) return { step: m?.perp?.step ?? 0, min: m?.perp?.min ?? 0, tick: 0 }
    const s = m?.specs?.get(name)
    return { step: s?.step ?? 0, min: s?.min ?? 0, tick: 0 }
  }

  async vault(vaultId: number): Promise<VaultInfo> {
    const nav = this.navUsd()
    return {
      vaultId,
      name: 'paper vault',
      navUsd: nav,
      sharePrice: this.book.shares > 0 ? nav / this.book.shares : 1,
      totalShares: this.book.shares,
      depositAsset: this.depositAssetName,
      closed: false,
      mtmCapUsd: this.book.mtmCapUsd,
      cooldownSec: 0,
      maxSlippageBps: 50,
      managementFeeBps: 0,
      performanceFeeBps: 0,
    }
  }

  async portfolio(vaultId: number): Promise<Portfolio> {
    const perpNotional = Object.entries(this.book.perps).reduce((a, [n, p]) => a + Math.abs(p.size) * (this.markets.get(n.replace('-PERP', ''))?.perp?.mark ?? p.mark), 0)
    const positions = [
      ...Object.entries(this.book.perps).map(([instrument, p]) => ({ instrument, amount: p.size, mark: p.mark })),
      ...Object.entries(this.book.options).map(([instrument, amount]) => ({ instrument, amount, mark: this.optionMark(instrument) })),
    ]
    return { subaccountId: vaultId, valueUsd: this.navUsd(), cash: this.book.cash, marginHeadroomUsd: this.book.cash - this.book.imPerNotional * perpNotional, positions }
  }

  // ── the queue ──
  requestDeposit(wallet: string, amount: number, createdMs: number) {
    this.book.deposits.push({ wallet, amount, createdMs, nonce: ++this.book.nonce })
  }
  requestWithdraw(wallet: string, shares: number, createdMs: number) {
    this.book.withdrawals.push({ wallet, shares, createdMs, nonce: ++this.book.nonce })
  }
  async liveDeposits(): Promise<QueueRequest[]> {
    return this.book.deposits.map((d) => ({ kind: 'deposit', id: d.nonce, hash: `0xdeposit${d.nonce}`, wallet: d.wallet, createdMs: d.createdMs, amount: d.amount }))
  }
  async liveWithdrawals(): Promise<QueueRequest[]> {
    return this.book.withdrawals.map((w) => ({ kind: 'withdraw', id: w.nonce, hash: `0xwithdraw${w.nonce}`, wallet: w.wallet, createdMs: w.createdMs, shares: w.shares }))
  }
  async mint(_vaultId: number, req: QueueRequest, sharePrice: number) {
    const i = this.book.deposits.findIndex((d) => d.nonce === req.id)
    if (i < 0) throw new Error(`no queued deposit ${String(req.id)}`)
    const d = this.book.deposits[i]!
    this.book.cash += d.amount
    this.book.shares += d.amount / sharePrice
    this.book.deposits.splice(i, 1)
  }
  async burn(_vaultId: number, req: QueueRequest, sharePrice: number) {
    const i = this.book.withdrawals.findIndex((w) => w.nonce === req.id)
    if (i < 0) throw new Error(`no queued withdrawal ${String(req.id)}`)
    const w = this.book.withdrawals[i]!
    const pay = w.shares * sharePrice
    if (pay > this.book.cash + 1e-9) throw new Error(`paper vault: $${pay.toFixed(2)} withdrawal but only $${this.book.cash.toFixed(2)} cash`)
    this.book.cash -= pay
    this.book.shares -= w.shares
    this.book.withdrawals.splice(i, 1)
  }
  async rejectDeposit(req: QueueRequest) {
    this.book.deposits = this.book.deposits.filter((d) => d.nonce !== req.id)
  }

  async placeIoc(_vaultId: number, o: OrderRequest): Promise<Fill> {
    const asset = o.instrument.split('-')[0]!
    const m = this.markets.get(asset)
    const none = (status: string): Fill => ({ instrument: o.instrument, side: o.side, requested: o.amount, filled: 0, avgPrice: 0, fee: 0, status })
    if (o.instrument.endsWith('-PERP')) {
      const q = m?.perp
      if (!q) return none('no market')
      const px = o.side === 'buy' ? q.ask : q.bid
      if (!(px > 0) || (o.side === 'buy' ? px > o.limitPrice : px < o.limitPrice)) return none('cancelled: no liquidity inside the limit')
      const signed = o.side === 'buy' ? o.amount : -o.amount
      const fee = PERP_TAKER_RATE * o.amount * px
      const cur = this.book.perps[o.instrument] ?? { size: 0, mark: q.mark }
      this.book.cash -= o.amount * Math.abs(px - q.mark) + fee
      const size = Number((cur.size + signed).toFixed(12))
      if (Math.abs(size) < 1e-12) delete this.book.perps[o.instrument]
      else this.book.perps[o.instrument] = { size, mark: q.mark }
      return { instrument: o.instrument, side: o.side, requested: o.amount, filled: o.amount, avgPrice: px, fee, status: 'filled' }
    }
    const q = m?.chain?.find((x) => x.name === o.instrument)
    if (!q) return none('no market')
    const px = o.side === 'buy' ? q.ask : q.bid
    if (!(px > 0) || (o.side === 'buy' ? px > o.limitPrice : px < o.limitPrice)) return none('cancelled: no liquidity inside the limit')
    const held = this.book.options[o.instrument] ?? 0
    const amount = o.side === 'sell' ? Math.min(o.amount, held) : o.amount
    if (amount <= 0) return none('rejected: long options only')
    const fee = orderFee(m!.index, px, amount)
    this.book.cash += (o.side === 'buy' ? -1 : 1) * amount * px - fee
    const next = Number((held + (o.side === 'buy' ? amount : -amount)).toFixed(12))
    if (next <= 1e-12) delete this.book.options[o.instrument]
    else this.book.options[o.instrument] = next
    return { instrument: o.instrument, side: o.side, requested: o.amount, filled: amount, avgPrice: px, fee, status: amount < o.amount ? 'partial' : 'filled' }
  }

  async close() {}
}
