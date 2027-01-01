import type { MarketRequest } from '../../../src/api/trendMarket'
import type { Side } from '../../../src/domain/trend'
import { parseOptionName } from '../../../src/domain/instrument'
import type { TrendMarket } from '../../../src/domain/vaultCycle'
import { isConnectionError } from '../exchange/connection'
import type { DvolFeed, DvolReading } from '../exchange/dvol'
import type { Exchange } from '../exchange/types'
import { isExpired, pct } from '../strategies/common'
import type { BreakerState, Position, Strategy, StrategyMemory } from '../strategies/types'
import { EMERGENCY_EXECUTION } from './orders'
import { tradeTo, type Log } from './trade'

export type { BreakerState } from '../strategies/types'

const HOUR = 3_600_000

/**
 * The circuit breaker: a market-wide emergency stop, checked every minute, that closes the whole book
 * to cash on a catastrophic move against the strategy, halts for at least a day and then lets the
 * strategy re-enter at a daily close.
 *
 * Calibrated on hourly BTC and ETH data from Deribit, March 2021 to January 2027:
 *  - bull strategies trip when an asset is 20% or more below its 24-hour high AND its DVOL is at
 *    least 1.5× its 24-hour low. That fired about once a year (BTC twice, ETH five times: LUNA, FTX,
 *    August 2024, February 2025, December 2026). DVOL never doubled within a day in that history
 *    (the most was 1.88×), so a 2× rule would never have fired.
 *  - bear strategies trip when an asset is 25% or more above its 24-hour low, on price alone:
 *    squeezes do not come with implied-vol spikes (DVOL was 1.0–1.4× on the biggest rallies). BTC
 *    twice, ETH seven times.
 *  - if DVOL cannot be read, the bull rule falls back to a 25% drop alone.
 * In that history the bull trips mostly sold near the bottom (price was higher a day later in 17 of
 * 21 events), which is why the halt is short: this is insurance against a collapse that keeps going.
 */
export const BREAKER = {
  /** DVOL now over its lowest hourly close of the previous 24 hours. */
  volRatio: 1.5,
  /** Bull trip: index this far below its 24-hour high (with the vol condition). */
  bullDrop: 0.2,
  /** Bear trip: index this far above its 24-hour low. */
  bearRally: 0.25,
  /** Bull trip when DVOL is unavailable: this drop alone. */
  fallbackDrop: 0.25,
  windowMs: 24 * HOUR,
  /** Shortest halt after a trip; it also lasts until the trigger has cleared. */
  haltMs: 24 * HOUR,
  /** How often the run loop checks between cycles. */
  checkMs: 60_000,
  /** Unwind attempts per check, and the pause between them. */
  unwindRounds: 5,
  unwindPauseMs: 3_000,
  /** Index candles older than this are stale: no reading for that asset. */
  staleMs: 20 * 60_000,
}
export type BreakerConfig = typeof BREAKER

export interface BreakerReading {
  asset: string
  index: number
  high24: number
  low24: number
  dvol?: DvolReading
}

export interface BreakerEvaluation {
  tripped: boolean
  asset?: string
  reason?: string
  /** One line on where every asset stands against its trigger. */
  detail: string
}

const EPS = 1e-9
const ratio = (d: DvolReading) => d.now / d.low24

/** Whether any asset meets the trip condition for a strategy of this side. One asset trips the whole book. */
export function evaluateBreaker(side: Side, readings: BreakerReading[], cfg: BreakerConfig = BREAKER): BreakerEvaluation {
  const parts: string[] = []
  let hit: { asset: string; reason: string } | undefined
  for (const r of readings) {
    if (side === 'long') {
      const drop = r.index / r.high24 - 1
      const vol = r.dvol ? ratio(r.dvol) : undefined
      parts.push(`${r.asset} ${pct(drop)} from 24h high, DVOL ${vol !== undefined ? `${vol.toFixed(2)}×` : 'n/a'}`)
      const trips = vol !== undefined ? drop <= -cfg.bullDrop + EPS && vol >= cfg.volRatio - EPS : drop <= -cfg.fallbackDrop + EPS
      if (trips && !hit)
        hit = {
          asset: r.asset,
          reason:
            vol !== undefined
              ? `${r.asset} ${pct(drop)} from its 24h high (${r.high24.toFixed(2)} → ${r.index.toFixed(2)}) with DVOL ${vol.toFixed(2)}× its 24h low (${r.dvol!.low24.toFixed(1)} → ${r.dvol!.now.toFixed(1)})`
              : `${r.asset} ${pct(drop)} from its 24h high (${r.high24.toFixed(2)} → ${r.index.toFixed(2)}), DVOL unavailable: price-only rule (${pct(-cfg.fallbackDrop)})`,
        }
    } else {
      const rally = r.index / r.low24 - 1
      parts.push(`${r.asset} ${pct(rally)} from 24h low`)
      if (rally >= cfg.bearRally - EPS && !hit) hit = { asset: r.asset, reason: `${r.asset} ${pct(rally)} from its 24h low (${r.low24.toFixed(2)} → ${r.index.toFixed(2)})` }
    }
  }
  return { tripped: !!hit, asset: hit?.asset, reason: hit?.reason, detail: parts.join(' · ') || 'no market data' }
}

/**
 * The breaker's state machine. Armed (undefined) → halted on a trip. Halted → resuming once the halt
 * has lasted `haltMs` and the trigger no longer holds. Resuming → halted again on a new trip. The
 * engine ends `resuming` (back to armed) at the first daily close after it.
 */
export function stepBreaker(state: BreakerState | undefined, ev: BreakerEvaluation, nowMs: number, cfg: BreakerConfig = BREAKER): { state: BreakerState | undefined; notes: string[] } {
  const hours = (ms: number) => `${(ms / HOUR).toFixed(1)}h`
  if (ev.tripped && (!state || state.status === 'resuming'))
    return {
      state: { status: 'halted', trippedAt: nowMs, asset: ev.asset!, reason: ev.reason!, flat: false },
      notes: [`TRIPPED: ${ev.reason}. Closing every position to cash; halted for at least ${hours(cfg.haltMs)} and until the trigger clears`],
    }
  if (state?.status === 'halted' && !ev.tripped && nowMs - state.trippedAt >= cfg.haltMs)
    return {
      state: { ...state, status: 'resuming', clearedAt: nowMs },
      notes: [`halt over after ${hours(nowMs - state.trippedAt)} and the trigger has cleared (${ev.detail}): the strategy re-enters at the next daily close`],
    }
  return { state, notes: [] }
}

/** Strategy memory for a halted book: nothing held, no straddles or pending buys, so the re-entry is a fresh start. */
export function haltMemory(m: StrategyMemory, shares: number): StrategyMemory {
  const out: StrategyMemory = { ...m, book: { shares: m.book?.shares ?? shares, amounts: {} } }
  delete out.straddles
  delete out.pending
  return out
}

/** Index window and (for bull strategies) DVOL per asset. An asset whose price cannot be read gives no reading. */
export async function readBreaker(
  ex: Exchange,
  dvol: DvolFeed | undefined,
  assets: readonly string[],
  side: Side,
  nowMs: number,
  cfg: BreakerConfig = BREAKER,
): Promise<{ readings: BreakerReading[]; warnings: string[] }> {
  const warnings: string[] = []
  const rows = await Promise.all(
    assets.map(async (asset): Promise<BreakerReading | undefined> => {
      const [candles, vol] = await Promise.all([
        ex.indexWindow(asset, nowMs - cfg.windowMs, nowMs).catch((err: Error) => {
          if (isConnectionError(err)) throw err
          warnings.push(`breaker: ${asset} index candles failed (${err.message}): no reading for ${asset}`)
          return undefined
        }),
        side === 'long' && dvol
          ? dvol.read(asset, nowMs).catch((err: Error) => {
              warnings.push(`breaker: ${err.message}: ${asset} falls back to the price-only rule (${pct(-cfg.fallbackDrop)})`)
              return undefined
            })
          : undefined,
      ])
      if (!candles) return undefined
      const last = candles.at(-1)
      if (!last || nowMs - last.t > cfg.staleMs) {
        warnings.push(`breaker: ${asset} index candles are ${last ? `${Math.round((nowMs - last.t) / 60_000)} min old` : 'empty'}: no reading for ${asset}`)
        return undefined
      }
      const index = last.close
      return { asset, index, high24: Math.max(index, ...candles.map((c) => c.high)), low24: Math.min(index, ...candles.map((c) => c.low)), ...(vol ? { dvol: vol } : {}) }
    }),
  )
  return { readings: rows.filter((r): r is BreakerReading => !!r), warnings }
}

export interface UnwindInput {
  ex: Exchange
  accountId: number
  label: string
  depositAssetName: string
  /** Which positions are the strategy's to close (all of a vault's; only its own assets on a shared subaccount). */
  owns: (p: Position) => boolean
  nowMs: number
  trade: boolean
  log: Log
  cfg?: BreakerConfig
  sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** The strategy's open positions (expired options excluded: Derive cash-settles them). */
async function openPositions(u: UnwindInput): Promise<Position[]> {
  const pf = await u.ex.portfolio(u.accountId, u.depositAssetName)
  return pf.positions.filter((p) => u.owns(p) && p.amount !== 0 && !isExpired(p.instrument, u.nowMs))
}

/**
 * Close every position the strategy holds, reduce-only at emergency limits, re-reading the book and
 * the quotes between attempts. Returns true once nothing is left open. An option with no bid stays
 * open and is retried at the next check. With trade false, journals one pass of what it would send.
 */
export async function unwindAll(u: UnwindInput): Promise<boolean> {
  const cfg = u.cfg ?? BREAKER
  const sleep = u.sleep ?? defaultSleep
  for (let round = 1; round <= cfg.unwindRounds; round++) {
    const held = await openPositions(u)
    if (!held.length) return true
    if (round > 1) await sleep(cfg.unwindPauseMs)
    const expiries = [...new Set(held.map((p) => parseOptionName(p.instrument)?.expiry).filter((e): e is number => e !== undefined))]
    const req: MarketRequest = { perp: held.some((p) => p.instrument.endsWith('-PERP')), options: expiries.length > 0, heldExpiries: expiries, windows: [] }
    const markets = new Map<string, TrendMarket>()
    for (const asset of new Set(held.map((p) => p.instrument.split('-')[0]!))) {
      try {
        markets.set(asset, await u.ex.loadMarket(asset, req, u.nowMs))
      } catch (err) {
        if (isConnectionError(err)) throw err
        u.log({ kind: 'warn', asset, reason: `breaker unwind: market data failed: ${(err as Error).message}` })
      }
    }
    // the book may have moved while the markets loaded (the paper exchange settles on load)
    const now = await openPositions(u)
    if (!now.length) return true
    await tradeTo({ ex: u.ex, accountId: u.accountId, label: u.label, targets: {}, positions: now, markets, nowMs: u.nowMs, trade: u.trade, log: u.log, execution: EMERGENCY_EXECUTION })
    if (!u.trade) return false
  }
  const left = await openPositions(u)
  if (left.length) u.log({ kind: 'breaker', reason: `still open after ${cfg.unwindRounds} attempts, retried at the next check: ${left.map((p) => `${p.amount} ${p.instrument}`).join(', ')}` })
  return !left.length
}

export interface CheckInput extends Omit<UnwindInput, 'log'> {
  strategy: Strategy
  dvol?: DvolFeed
  memory: StrategyMemory
  /** Vault shares (or 1 on a plain subaccount), for the halted book's share count. */
  shares?: number
  /** Leave out the routine warnings (feed failures): for the minute-by-minute checks between cycles. */
  quiet?: boolean
}

export interface CheckResult {
  memory: StrategyMemory
  evaluation: BreakerEvaluation
  events: Parameters<Log>[0][]
}

/**
 * One breaker check: read the index windows and DVOL, evaluate, step the state, and while halted
 * close whatever is still open. The run loop calls it every minute and each cycle calls it first.
 */
export async function checkBreaker(c: CheckInput): Promise<CheckResult> {
  const cfg = c.cfg ?? BREAKER
  const events: Parameters<Log>[0][] = []
  const log: Log = (e) => events.push(e)
  const { readings, warnings } = await readBreaker(c.ex, c.dvol, c.strategy.assets, c.strategy.side, c.nowMs, cfg)
  if (!c.quiet) for (const w of warnings) log({ kind: 'warn', reason: w })
  const evaluation = evaluateBreaker(c.strategy.side, readings, cfg)
  const step = stepBreaker(c.memory.breaker, evaluation, c.nowMs, cfg)
  for (const n of step.notes) log({ kind: 'breaker', asset: step.state?.asset, reason: n, data: { state: step.state, detail: evaluation.detail } })
  let memory: StrategyMemory = { ...c.memory }
  if (step.state) memory.breaker = step.state
  else delete memory.breaker
  if (step.state?.status === 'halted') {
    memory = haltMemory(memory, c.shares ?? 1)
    if (!step.state.flat) {
      const flat = await unwindAll({ ...c, log, cfg })
      if (flat) log({ kind: 'breaker', reason: 'book is flat: all cash' })
      // a plan-only run journals the unwind once rather than every minute
      memory.breaker = { ...step.state, flat: flat || !c.trade }
    }
  }
  return { memory, evaluation, events }
}

/** A short status for logs and `status`. */
export function describeBreaker(state: BreakerState | undefined, detail?: string): string {
  if (!state) return `breaker armed${detail ? ` (${detail})` : ''}`
  const since = new Date(state.trippedAt).toISOString().slice(0, 16).replace('T', ' ')
  return state.status === 'halted'
    ? `breaker HALTED since ${since} UTC (${state.asset})${state.flat ? '' : ', still closing'}`
    : `breaker cleared, re-entering at the next close (tripped ${since} UTC on ${state.asset})`
}
