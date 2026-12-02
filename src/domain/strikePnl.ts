import { black76, intrinsic, normCdf } from './black76'
import type { OptionPoint } from './types'

const YEAR_SECONDS = 365 * 86_400
const DAY_SECONDS = 86_400

export type Direction = 'long' | 'short'
/** Enter at the mark, or cross the spread (pay the ask when buying, hit the bid when selling). */
export type EntryMode = 'mark' | 'cross'
export type Units = 'usd' | 'pct'

/** Market state the comparison is evaluated against. */
export interface Market {
  nowSec: number
  /** Underlying index price now. */
  spot: number
  /** Parallel implied-vol shift in vol points (5 = +5%). */
  volShift: number
}

const sign = (dir: Direction) => (dir === 'long' ? 1 : -1)

export function entryPrice(p: OptionPoint, dir: Direction, entry: EntryMode): number {
  if (entry === 'cross') {
    const px = dir === 'long' ? p.ask : p.bid
    if (px > 0) return px
  }
  return p.mark
}

/**
 * Value of one contract if the underlying is at `underlying` at `atSec`: Black-76 at the
 * option's mark IV (sticky strike, plus the vol shift) with the forward scaled by the spot
 * move, or intrinsic at and after expiry.
 */
export function optionValueAt(p: OptionPoint, underlying: number, atSec: number, m: Market): number {
  const years = (p.expiry - atSec) / YEAR_SECONDS
  if (years <= 0) return intrinsic(p.type, underlying, p.strike)
  const yearsNow = Math.max((p.expiry - m.nowSec) / YEAR_SECONDS, 1e-9)
  const rate = -Math.log(p.df) / yearsNow
  const forward = p.forward * (underlying / m.spot)
  const vol = Math.max(p.markIv + m.volShift / 100, 0.01)
  return black76(p.type, forward, p.strike, years, vol, Math.exp(-rate * years))
}

/** P&L of one contract (USD), signed by direction, against the entry premium. */
export function strikePnl(p: OptionPoint, dir: Direction, entry: EntryMode, underlying: number, atSec: number, m: Market): number {
  return sign(dir) * (optionValueAt(p, underlying, atSec, m) - entryPrice(p, dir, entry))
}

/**
 * Capital the trade ties up: the premium when buying; for a seller, the cash-secured strike
 * (put) or one unit of the underlying at the forward (covered call).
 */
export function capital(p: OptionPoint, dir: Direction, entry: EntryMode): number {
  if (dir === 'long') return entryPrice(p, dir, entry)
  return p.type === 'P' ? p.strike : p.forward
}

export function toUnits(pnl: number, units: Units, cap: number): number {
  return units === 'usd' ? pnl : cap > 0 ? (pnl / cap) * 100 : 0
}

/** Risk-neutral probability the underlying finishes above `level` (lognormal, forward F, vol σ). */
export function probAbove(level: number, forward: number, vol: number, years: number): number {
  if (level <= 0) return 1
  if (years <= 0 || vol <= 0) return forward > level ? 1 : 0
  const sd = vol * Math.sqrt(years)
  return normCdf((Math.log(forward / level) - (sd * sd) / 2) / sd)
}

export interface StrikeStats {
  entry: number
  /** Underlying price at expiry where the trade breaks even. */
  breakeven: number
  breakevenPct: number
  /** Risk-neutral probability of finishing past breakeven in the trade's favour. */
  pop: number
  /** Per contract, as positive amounts; Infinity where unbounded. */
  maxLoss: number
  maxGain: number
}

export function strikeStats(p: OptionPoint, dir: Direction, entry: EntryMode, m: Market): StrikeStats {
  const prem = entryPrice(p, dir, entry)
  const breakeven = p.type === 'C' ? p.strike + prem : p.strike - prem
  const years = (p.expiry - m.nowSec) / YEAR_SECONDS
  const above = probAbove(breakeven, p.forward, p.markIv, years)
  const longPop = p.type === 'C' ? above : breakeven <= 0 ? 0 : 1 - above
  const longMaxGain = p.type === 'C' ? Infinity : Math.max(p.strike - prem, 0)
  return {
    entry: prem,
    breakeven,
    breakevenPct: (breakeven / m.spot - 1) * 100,
    pop: dir === 'long' ? longPop : 1 - longPop,
    maxLoss: dir === 'long' ? prem : longMaxGain,
    maxGain: dir === 'long' ? longMaxGain : prem,
  }
}

export interface Greeks {
  /** Per 1 unit move in the underlying. */
  delta: number
  gamma: number
  /** USD per 1 vol point. */
  vega: number
  /** USD per day. */
  theta: number
}

/**
 * Long-contract greeks from Black-76 at the current mark IV, with respect to the spot index
 * (forward moving one-for-one in percentage terms). Recomputed rather than taken from the
 * ticker because Derive rounds greeks to 5 decimals, which zeroes them on low-priced assets.
 */
export function modelGreeks(p: OptionPoint, m: Market): Greeks {
  const years = (p.expiry - m.nowSec) / YEAR_SECONDS
  const vol = p.markIv
  if (years <= 0 || vol <= 0) return { delta: 0, gamma: 0, vega: 0, theta: 0 }
  const sd = vol * Math.sqrt(years)
  const d1 = (Math.log(p.forward / p.strike) + (sd * sd) / 2) / sd
  const pdf = Math.exp((-d1 * d1) / 2) / Math.sqrt(2 * Math.PI)
  const fps = p.forward / m.spot // dF/dS
  const rate = -Math.log(p.df) / years
  const price = black76(p.type, p.forward, p.strike, years, vol, p.df)
  const callDelta = p.df * normCdf(d1)
  const fwdDelta = p.type === 'C' ? callDelta : callDelta - p.df
  return {
    delta: fwdDelta * fps,
    gamma: ((p.df * pdf) / (p.forward * sd)) * fps * fps,
    vega: (p.df * p.forward * pdf * Math.sqrt(years)) / 100,
    theta: ((-p.df * p.forward * pdf * vol) / (2 * Math.sqrt(years)) + rate * price) / 365,
  }
}

export interface Attribution {
  delta: number
  gamma: number
  vega: number
  theta: number
  /** Sum of the greek terms. */
  approx: number
  /** Full Black-76 revaluation under the same scenario. */
  full: number
}

/**
 * Change in the position's value (not vs entry) for a spot move, vol shift and time step,
 * split into greek contributions, alongside a full repricing to show where the expansion breaks.
 */
export function greekAttribution(
  p: OptionPoint,
  dir: Direction,
  m: Market,
  scenario: { spotMovePct: number; volPts: number; days: number },
): Attribution {
  const s = sign(dir)
  const g = modelGreeks(p, m)
  const dS = (m.spot * scenario.spotMovePct) / 100
  const dte = (p.expiry - m.nowSec) / DAY_SECONDS
  const days = Math.min(scenario.days, Math.max(dte * 0.999, 0))
  const delta = s * g.delta * dS
  const gamma = s * 0.5 * g.gamma * dS * dS
  const vega = s * g.vega * scenario.volPts
  const theta = s * g.theta * days
  const base = optionValueAt(p, m.spot, m.nowSec, { ...m, volShift: 0 })
  const moved = optionValueAt(p, m.spot + dS, m.nowSec + days * DAY_SECONDS, { ...m, volShift: scenario.volPts })
  return { delta, gamma, vega, theta, approx: delta + gamma + vega + theta, full: s * (moved - base) }
}

/** The `n` strikes closest to the forward in log-moneyness, in strike order. */
export function strikesNearForward(points: OptionPoint[], n: number): number[] {
  return [...points]
    .sort((a, b) => Math.abs(Math.log(a.strike / a.forward)) - Math.abs(Math.log(b.strike / b.forward)))
    .slice(0, n)
    .map((p) => p.strike)
    .sort((a, b) => a - b)
}
