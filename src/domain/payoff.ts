import { black76, intrinsic } from './black76'
import type { Holding } from './vault'

const YEAR_SECONDS = 365 * 86_400

/** Market inputs for repricing one option, taken from its live ticker. */
export interface OptionPricing {
  vol: number
  forward: number
  df: number
}

export interface PayoffModel {
  /** Holdings in a single underlying. */
  holdings: Holding[]
  spot: number
  nowSec: number
  pricing: (h: Holding) => OptionPricing | undefined
  /** Vol for options without a live ticker (e.g. delisted strikes). */
  fallbackVol: number
}

/**
 * Value of the holdings if the underlying is at `underlying` at time `atSec`.
 * Options are repriced with Black-76 at their current implied vol (sticky strike), with the
 * forward scaled by the spot move; options expired by `atSec` pay intrinsic. Perps and spot
 * collateral move one-for-one with their delta.
 */
export function portfolioValue(model: PayoffModel, underlying: number, atSec: number): number {
  let total = 0
  for (const h of model.holdings) {
    if (!h.option) {
      total += h.amount * h.delta * underlying
      continue
    }
    const { strike, expiry, type } = h.option
    const years = (expiry - atSec) / YEAR_SECONDS
    if (years <= 0) {
      total += h.amount * intrinsic(type, underlying, strike)
      continue
    }
    const p = model.pricing(h) ?? { vol: model.fallbackVol, forward: model.spot, df: 1 }
    const yearsNow = Math.max((expiry - model.nowSec) / YEAR_SECONDS, 1e-9)
    const rate = -Math.log(p.df) / yearsNow
    const forward = p.forward * (underlying / model.spot)
    total += h.amount * black76(type, forward, strike, years, p.vol, Math.exp(-rate * years))
  }
  return total
}

/** P&L across `grid` at `atSec`, relative to the portfolio's model value at spot right now. */
export function pnlCurve(model: PayoffModel, grid: number[], atSec: number): number[] {
  const base = portfolioValue(model, model.spot, model.nowSec)
  return grid.map((s) => portfolioValue(model, s, atSec) - base)
}

/** Underlying prices where a curve crosses zero, linearly interpolated. */
export function zeroCrossings(xs: number[], ys: number[]): number[] {
  const out: number[] = []
  for (let i = 1; i < xs.length; i++) {
    const y0 = ys[i - 1]!
    const y1 = ys[i]!
    if (y0 === 0 && i === 1) out.push(xs[0]!)
    if ((y0 < 0 && y1 >= 0) || (y0 > 0 && y1 <= 0)) {
      if (y1 === 0) out.push(xs[i]!)
      else out.push(xs[i - 1]! + ((0 - y0) / (y1 - y0)) * (xs[i]! - xs[i - 1]!))
    }
  }
  return out
}

/** One-standard-deviation price range over `years` at `vol` (lognormal). */
export function expectedMove(spot: number, vol: number, years: number): [number, number] {
  const sd = vol * Math.sqrt(Math.max(years, 0))
  return [spot * Math.exp(-sd), spot * Math.exp(sd)]
}

/**
 * Price range for the chart: about 2.5 standard deviations to the horizon, widened to
 * include every strike held, and never below 5% of spot.
 */
export function priceRange(spot: number, vol: number, years: number, strikes: number[]): [number, number] {
  const k = Math.min(Math.max(2.5 * vol * Math.sqrt(Math.max(years, 3 / 365)), 0.08), 0.9)
  let lo = spot * (1 - k)
  let hi = spot * (1 + k)
  for (const s of strikes) {
    lo = Math.min(lo, s * 0.95)
    hi = Math.max(hi, s * 1.05)
  }
  return [Math.max(lo, spot * 0.05), hi]
}
