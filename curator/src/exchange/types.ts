import type { MarketRequest } from '../../../src/api/trendMarket'
import type { TrendMarket } from '../../../src/domain/vaultCycle'
import type { Position } from '../strategies/types'

/** The vault row as the curator needs it (public/get_vault). Null prices mean Derive cannot price the vault now. */
export interface VaultInfo {
  vaultId: number
  name: string
  navUsd: number | null
  sharePrice: number | null
  totalShares: number
  /** Protocol spot-asset address shareholders deposit and are paid in. */
  depositAsset: string
  closed: boolean
  mtmCapUsd: number | null
  cooldownSec: number
  maxSlippageBps: number
  managementFeeBps: number
  performanceFeeBps: number
}

/** The vault subaccount's balances and positions (private/get_subaccount). */
export interface Portfolio {
  subaccountId: number
  /** Mark-to-market value of everything in the subaccount, USD. */
  valueUsd: number
  /** Balance of the deposit asset at its mark, USD (what withdrawals are paid from). */
  cash: number
  /** Initial-margin surplus, USD: how much collateral could leave before new risk is blocked. */
  marginHeadroomUsd: number
  positions: Position[]
}

/** A queued shareholder request. `id` is the protocol's request id, passed back verbatim to settle it. */
export interface QueueRequest {
  kind: 'deposit' | 'withdraw'
  id: unknown
  /** The user-action hash the settle approval commits to. */
  hash: string
  wallet: string
  createdMs: number
  /** Deposits: amount of the deposit asset. */
  amount?: number
  /** Withdrawals: shares to burn. */
  shares?: number
}

/** A spot-index candle (Derive's index, the price the venue marks to). `t` is the bucket start, ms. */
export interface IndexCandle {
  t: number
  high: number
  low: number
  close: number
}

export interface InstrumentSpec {
  step: number
  min: number
  tick: number
}

export interface OrderRequest {
  instrument: string
  side: 'buy' | 'sell'
  amount: number
  limitPrice: number
  /** Highest fee per contract the signature allows; omitted, the SDK sets a bound that covers the taker fee. */
  maxFee?: number
  reduceOnly: boolean
  label: string
}

export interface Fill {
  instrument: string
  side: 'buy' | 'sell'
  requested: number
  filled: number
  avgPrice: number
  fee: number
  status: string
}

/**
 * Everything the engine does to the outside world. DeriveExchange talks to Derive through the SDK;
 * PaperExchange simulates the vault (fills at the touch, a simulated queue) for dry runs and tests.
 */
export interface Exchange {
  readonly kind: 'derive' | 'paper'
  loadMarket(asset: string, req: MarketRequest, nowMs: number): Promise<TrendMarket>
  instrument(name: string): Promise<InstrumentSpec>
  /** 5-minute index candles between two times (ms), oldest first, for the circuit breaker. */
  indexWindow(asset: string, fromMs: number, toMs: number): Promise<IndexCandle[]>
  vault(vaultId: number): Promise<VaultInfo>
  portfolio(vaultId: number, depositAsset: string): Promise<Portfolio>
  liveDeposits(vaultId: number): Promise<QueueRequest[]>
  liveWithdrawals(vaultId: number): Promise<QueueRequest[]>
  mint(vaultId: number, req: QueueRequest, sharePrice: number): Promise<void>
  burn(vaultId: number, req: QueueRequest, sharePrice: number): Promise<void>
  rejectDeposit(req: QueueRequest, reason: string): Promise<void>
  placeIoc(vaultId: number, order: OrderRequest): Promise<Fill>
  close(): Promise<void>
}
