import type { Regime, Side } from '../../../src/domain/trend'
import type { TrendMarket } from '../../../src/domain/vaultCycle'

export type StrategyId = 'BULL_PERPS' | 'BULL_OPTIONS' | 'BEAR_PERPS' | 'BEAR_OPTIONS' | 'BULL_PERPS_STRADDLE'

/** A live position on the vault subaccount, as Derive reports it. */
export interface Position {
  instrument: string
  /** Contracts, signed (negative = short). */
  amount: number
  mark: number
}

/** What the strategy last asked to hold, and the vault share count it was sized for. */
export interface Book {
  shares: number
  amounts: Record<string, number>
}

/** An open straddle of the overlay strategy. */
export interface StraddleMemo {
  call: string
  put: string
  strike: number
  /** Unix seconds. */
  expiry: number
  /** Contracts per leg when bought. */
  qty: number
  /** Premium and fees paid, USD. */
  premiumUsd: number
  /** Vault shares outstanding when bought (the premium scales with shares after flows). */
  shares: number
  /** UTC day of the close that triggered it. */
  opened: string
}

/**
 * The circuit breaker after a trip (absent while it is armed). `halted`: the book is being, or has
 * been, closed to cash and nothing is bought. `resuming`: the halt is over and the trigger has cleared;
 * the strategy re-enters at the next daily close.
 */
export interface BreakerState {
  status: 'halted' | 'resuming'
  /** When it tripped, ms. */
  trippedAt: number
  asset: string
  reason: string
  /** True once the book has been seen flat since the trip. */
  flat: boolean
  /** When the halt ended, ms (resuming only). */
  clearedAt?: number
}

/**
 * The strategy's own memory between cycles. Positions and NAV always come from Derive; this holds
 * only what Derive cannot tell us: the trend state, what was targeted and for how many shares, and
 * the overlay's open straddles. Losing it is recoverable: the regimes replay from the closes.
 */
export interface StrategyMemory {
  version: 1
  regimes: Record<string, Regime>
  /** UTC day of the close the signal last used. */
  signalDay?: string
  book?: Book
  /** Assets whose buy found nothing suitable listed; retried every cycle until the next close. */
  pending?: string[]
  straddles?: Record<string, StraddleMemo>
  /** The circuit breaker's state while tripped; absent while armed. Set by the engine, not the strategy. */
  breaker?: BreakerState
}

export const emptyMemory = (): StrategyMemory => ({ version: 1, regimes: {} })

export interface Note {
  kind: 'signal' | 'target' | 'skip' | 'expiry'
  asset?: string
  reason: string
}

export interface StrategyContext {
  nowMs: number
  /** NAV the targets are for, USD (after queued withdrawals when the engine is raising cash). */
  navUsd: number
  /** Vault shares the targets are for. */
  shares: number
  markets: Map<string, TrendMarket>
  positions: Position[]
  memory: StrategyMemory
  /** Long daily close history per asset (t = candle start, ms), for strategies that need it. */
  history?: Map<string, { t: number; c: number }[]>
}

export interface StrategyOutput {
  /**
   * Contracts to hold per instrument, signed. Anything the vault holds that is missing here is
   * closed, except options past expiry, which Derive cash-settles.
   */
  targets: Record<string, number>
  memory: StrategyMemory
  notes: Note[]
  /** True when a new daily close was read this cycle. */
  newDay: boolean
}

export interface Strategy {
  id: StrategyId
  label: string
  description: string
  side: Side
  assets: readonly string[]
  weights: Readonly<Record<string, number>>
  /** Derive risk universe whose portfolio-margin manager the vault is created under. */
  universe: 'PRIME'
  /** What market data a cycle needs. */
  needs: { perp: boolean; options: boolean; history: boolean }
  /** Most the vault may hold per unit of NAV (perp or option notional), and most it may spend on premium. */
  limits: { maxExposureBps: number; maxPremiumBps: number }
  run(ctx: StrategyContext): StrategyOutput
}
