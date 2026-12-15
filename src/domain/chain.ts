import type { Instrument, Ticker } from '../api/schemas'
import type { OptionPoint } from './types'

const YEAR_SECONDS = 365 * 86_400

/** Join static instrument metadata with live tickers into one flat option chain. */
export function buildChain(
  instruments: Instrument[],
  tickers: Record<string, Ticker>,
  nowMs: number,
): OptionPoint[] {
  const points: OptionPoint[] = []
  for (const inst of instruments) {
    const od = inst.option_details
    const tk = tickers[inst.instrument_name]
    const op = tk?.option_pricing
    if (!od || !tk || !op) continue

    const tYears = (od.expiry - nowMs / 1000) / YEAR_SECONDS
    if (tYears <= 0) continue

    points.push({
      name: inst.instrument_name,
      strike: od.strike,
      expiry: od.expiry,
      tYears,
      dte: tYears * 365,
      type: od.option_type,
      delta: op.d,
      gamma: op.g,
      vega: op.v,
      theta: op.t,
      rho: op.r,
      markIv: op.i,
      bidIv: op.bi,
      askIv: op.ai,
      forward: op.f,
      df: op.df,
      mark: op.m,
      bid: tk.b,
      ask: tk.a,
      bidSize: tk.B,
      askSize: tk.A,
      index: tk.I,
      openInterest: tk.stats.oi,
    })
  }
  return points
}

export interface ChainFilter {
  /** Drop expiries closer than this many days (very short tenors dominate the z-range). */
  minDte: number
  /** Keep strikes within spot × (1 ± strikeRange). */
  strikeRange: number
}

export function filterChain(points: OptionPoint[], spot: number, f: ChainFilter): OptionPoint[] {
  const lo = spot * (1 - f.strikeRange)
  const hi = spot * (1 + f.strikeRange)
  return points.filter((p) => p.dte >= f.minDte && p.strike >= lo && p.strike <= hi && p.markIv > 0)
}

/**
 * One point per (expiry, strike) using the out-of-the-money side:
 * puts below the forward, calls at or above it. Falls back to whichever side is listed.
 */
export function otmPoints(points: OptionPoint[]): OptionPoint[] {
  const byKey = new Map<string, OptionPoint>()
  for (const p of points) {
    const key = `${p.expiry}:${p.strike}`
    const existing = byKey.get(key)
    const wantType = p.strike < p.forward ? 'P' : 'C'
    if (!existing || (existing.type !== wantType && p.type === wantType)) byKey.set(key, p)
  }
  return [...byKey.values()]
}
