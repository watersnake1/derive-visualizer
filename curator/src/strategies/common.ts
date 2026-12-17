import { parseOptionName } from '../../../src/domain/instrument'
import { regimeAt, regimeFor, SIGNAL, signalDetail, trendState, type Regime } from '../../../src/domain/trend'
import { completedCloses, dayKey, type TrendMarket } from '../../../src/domain/vaultCycle'
import type { Book, Note, StrategyContext, StrategyMemory } from './types'

export const pct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`
export const way = (r: Regime | undefined) => (r === 'bull' ? 'up' : r === 'bear' ? 'down' : '–')

/** The UTC day of the latest daily close every asset has, or undefined if one has none. */
export function closeDayOf(markets: Map<string, TrendMarket>, assets: readonly string[], nowMs: number): string | undefined {
  const days = assets.map((a) => {
    const m = markets.get(a)
    const cl = m ? completedCloses(m, nowMs) : []
    return cl.length ? dayKey(cl.at(-1)!.t) : undefined
  })
  return days.every((d) => d !== undefined) ? [...(days as string[])].sort()[0] : undefined
}

export interface SignalRead {
  memory: StrategyMemory
  newDay: boolean
  closeDay?: string
  notes: Note[]
  /** Regime before this cycle, per asset. */
  prev: Record<string, Regime | undefined>
}

/**
 * Re-read the 20/50 trend once per new daily close, as the backtest does at each close and as
 * runCycle (src/domain/vaultCycle.ts) does for the dry-run keeper: replay the hysteresis from the
 * closes the first time, then step it one close at a time.
 */
export function readSignal(ctx: StrategyContext, assets: readonly string[]): SignalRead {
  const memory: StrategyMemory = structuredClone(ctx.memory)
  const notes: Note[] = []
  const prev: Record<string, Regime | undefined> = { ...memory.regimes }
  const closeDay = closeDayOf(ctx.markets, assets, ctx.nowMs)
  const newDay = closeDay !== undefined && closeDay !== memory.signalDay
  if (newDay) {
    for (const a of assets) {
      const closes = completedCloses(ctx.markets.get(a)!, ctx.nowMs).map((x) => x.c)
      const before = memory.regimes[a]
      const r = before ? regimeFor(trendState(closes.slice(-(SIGNAL.slowDays + 1))), before) : regimeAt(closes)
      if (!r) continue
      memory.regimes[a] = r
      notes.push({ kind: 'signal', asset: a, reason: signalReason(closes, r, before, closeDay) })
    }
    memory.signalDay = closeDay
    delete memory.pending
  }
  return { memory, newDay, closeDay, notes, prev }
}

export function signalReason(closes: readonly number[], r: Regime, before: Regime | undefined, closeDay: string, extra = '') {
  const d = signalDetail(closes)
  return `${r === before ? 'still' : before ? 'turns' : 'starts'} ${way(r)}: ${SIGNAL.fastDays}-day return ${d ? pct(d.fastReturn) : '–'}, close ${d ? pct(d.vsSma) : '–'} vs its ${SIGNAL.slowDays}-day average (close of ${closeDay})${extra}`
}

/** True for an option whose expiry has passed (Derive cash-settles it; nothing to trade). */
export function isExpired(instrument: string, nowMs: number): boolean {
  const o = parseOptionName(instrument)
  return o !== null && o.expiry * 1000 <= nowMs
}

/**
 * The last book scaled to the current share count, without expired options. Between daily closes
 * this is the whole target: deposits and withdrawals change the share count, and the positions
 * follow it, so each share keeps the same exposure and price moves alone never cause a trade.
 */
export function scaledBook(book: Book | undefined, shares: number, nowMs: number): Record<string, number> {
  if (!book || !(book.shares > 0)) return {}
  const k = shares / book.shares
  const out: Record<string, number> = {}
  for (const [name, amt] of Object.entries(book.amounts)) if (!isExpired(name, nowMs) && amt !== 0) out[name] = amt * k
  return out
}

export const perpName = (asset: string) => `${asset}-PERP`

/** The live (unexpired) option the book holds on an asset, if any. */
export function heldOption(targets: Record<string, number>, asset: string, nowMs: number): string | undefined {
  return Object.keys(targets).find((n) => n.startsWith(`${asset}-`) && parseOptionName(n) !== null && !isExpired(n, nowMs) && targets[n]! > 0)
}
