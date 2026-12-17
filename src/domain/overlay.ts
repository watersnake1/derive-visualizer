import { black76, intrinsic } from './black76'
import { BASE_FEE, FEE_CAP, feePerContract, TAKER_RATE } from './fees'
import { COSTS, PERPS, regimeFor, regimeHistory, SIGNAL, trendState, WEIGHTS, type BacktestResult, type Regime, type Series } from './trend'
import type { OptionPoint } from './types'

/**
 * The long-volatility overlay on the bull perps vault (BULL_PERPS_STRADDLE).
 *
 * At a trend change that is at least `mult` times as strong as the median of the asset's earlier
 * trend changes, the vault spends `premiumFrac` of NAV on an at-the-money straddle on that asset and
 * holds it to expiry. The premium comes out of the perp book: while a straddle is open the perps are
 * sized on NAV minus the premium. One straddle per asset at a time; changes in either direction count.
 *
 * Strength of a change = min(|z20|, |zSMA|): the 20-day log return and the log distance from the
 * 50-day average, each divided by σ√20 with σ the RMS of the last 30 daily log returns. The signal
 * needs both to agree, so the weaker one measures how convincing the change is.
 */
export const STRADDLE = {
  /** A change is strong at or above mult × the median strength of the asset's earlier changes. */
  mult: 2,
  /** Earlier changes needed before the median is trusted. */
  minPriorFlips: 10,
  /** Premium, fees included, as a fraction of NAV. */
  premiumFrac: 0.075,
  /** Target days to expiry (the backtest holds exactly this long). */
  tenorDays: 30,
  /**
   * Listed expiries accepted live. Derive lists weeklies a few weeks out, then monthlies 28–35 days
   * apart, so a window this wide always holds one; the expiry closest to tenorDays wins.
   */
  minTenorDays: 20,
  maxTenorDays: 56,
  /** Daily returns in the volatility estimate. */
  volDays: 30,
} as const

export type StraddleParams = typeof STRADDLE

/** Strength of a trend change at close i (needs i ≥ max(slowDays − 1, volDays)). */
export function flipStrength(closes: readonly number[], i: number, p = STRADDLE, sig = SIGNAL): number {
  let ss = 0
  for (let k = 0; k < p.volDays; k++) ss += Math.log(closes[i - k]! / closes[i - k - 1]!) ** 2
  const sd = Math.sqrt(ss / p.volDays)
  let sum = 0
  for (let k = i - sig.slowDays + 1; k <= i; k++) sum += closes[k]!
  const sma = sum / sig.slowDays
  const scale = sd * Math.sqrt(sig.fastDays)
  const z20 = Math.log(closes[i]! / closes[i - sig.fastDays]!) / scale
  const zs = Math.log(closes[i]! / sma) / scale
  return Math.min(Math.abs(z20), Math.abs(zs))
}

/** Upper median, as the backtest used: sorted[floor(n/2)]. */
export function upperMedian(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]!
}

/** Whether a change of this strength opens a straddle, given the strengths of the asset's earlier changes. */
export function isStrongFlip(strength: number, prior: readonly number[], p = STRADDLE): boolean {
  if (prior.length < p.minPriorFlips) return false
  return strength >= p.mult * upperMedian(prior)
}

export interface Flip {
  /** Index of the close the regime changed on. */
  i: number
  regime: Regime
  strength: number
}

/** Every trend change in a close series with its strength (the history the median is taken over). */
export function flipHistory(closes: readonly number[], p = STRADDLE, sig = SIGNAL): Flip[] {
  const h = regimeHistory(closes, sig)
  const out: Flip[] = []
  const first = Math.max(sig.slowDays + 1, p.volDays + 1)
  for (let i = first; i < closes.length; i++) {
    if (h[i - 1] && h[i] && h[i] !== h[i - 1]) out.push({ i, regime: h[i]!, strength: flipStrength(closes, i, p, sig) })
  }
  return out
}

export interface StraddlePick {
  call: OptionPoint
  put: OptionPoint
  strike: number
  expiry: number
}

/** The listed straddle to buy: expiry closest to tenorDays inside the window, strike closest to the index, both legs offered. */
export function pickStraddle(chain: readonly OptionPoint[], nowSec: number, p = STRADDLE): StraddlePick | undefined {
  const days = (e: number) => (e - nowSec) / 86_400
  const offered = chain.filter((o) => o.ask > 0 && days(o.expiry) >= p.minTenorDays && days(o.expiry) <= p.maxTenorDays)
  const expiries = [...new Set(offered.map((o) => o.expiry))].sort((a, b) => Math.abs(days(a) - p.tenorDays) - Math.abs(days(b) - p.tenorDays))
  for (const expiry of expiries) {
    const at = offered.filter((o) => o.expiry === expiry)
    const index = at[0]?.index ?? 0
    const strikes = [...new Set(at.map((o) => o.strike))].sort((a, b) => Math.abs(a - index) - Math.abs(b - index))
    for (const strike of strikes) {
      const call = at.find((o) => o.strike === strike && o.type === 'C')
      const put = at.find((o) => o.strike === strike && o.type === 'P')
      if (call && put) return { call, put, strike, expiry }
    }
  }
  return undefined
}

/** Straddles (one call + one put each) that `premiumFrac` of NAV buys at the asks, Derive fees included (two orders). */
export function straddleQty(navUsd: number, pick: StraddlePick, index: number, p = STRADDLE): number {
  const perContract = (price: number) => Math.min(TAKER_RATE * index, FEE_CAP * price)
  const unit = pick.call.ask + pick.put.ask + perContract(pick.call.ask) + perContract(pick.put.ask)
  return Math.max(0, (p.premiumFrac * navUsd - 2 * BASE_FEE) / unit)
}

// ── backtest ──────────────────────────────────────────────────────────────────

/** Skew for marking open straddles: extra vol points by standardised moneyness (puts ≈ +5 at 25Δ, +9 at 10Δ). */
const skewPts = (x: number) => (x < 0 ? 7 * -x : 1 * x)
const ivAt = (atm: number, S: number, K: number, T: number) => atm + skewPts(Math.log(K / S) / (atm * Math.sqrt(T))) / 100

export interface StraddleTrade {
  asset: string
  open: string
  close: string
  regime: Regime
  spot0: number
  spot1: number
  /** Premium and fees paid, as a fraction of NAV units. */
  cost: number
  pnl: number
}

export interface OverlayResult extends BacktestResult {
  trades: StraddleTrade[]
}

/**
 * Daily simulation of BULL_PERPS_STRADDLE, on the same conventions as `backtest` (trend.ts): perps at
 * 1.5× the half while the trend is up, paying COSTS.perpTrade and funding; straddles bought at the
 * close at DVOL × atmPerDvol + optionVolPts plus Derive fees, held `tenorDays` and settled at
 * intrinsic, marked daily with a skew. Flip strengths are warmed up on data before `from`.
 */
export function backtestPerpsStraddle(series: readonly Series[], from: number, opts: { overlay?: StraddleParams; weights?: Record<string, number>; enabled?: boolean } = {}): OverlayResult {
  const p = opts.overlay ?? STRADDLE
  const weights = opts.weights ?? WEIGHTS
  const enabled = opts.enabled ?? true
  const n = Math.min(...series.map((s) => s.dates.length))
  const pts = COSTS.optionVolPts / 100
  const regime: (Regime | undefined)[] = series.map(() => undefined)
  const prior: number[][] = series.map(() => [])
  const first = Math.max(SIGNAL.slowDays + 1, p.volDays + 1)
  const step = (a: number, i: number) => {
    const C = series[a]!.close
    const prev = regime[a]
    regime[a] = regimeFor(trendState(C.slice(Math.max(0, i - SIGNAL.slowDays), i + 1)), prev)
    if (prev === undefined || prev === regime[a] || i < first) return false
    const st = flipStrength(C, i, p)
    const strong = isStrongFlip(st, prior[a]!, p)
    prior[a]!.push(st)
    return strong
  }
  series.forEach((_, a) => {
    for (let i = SIGNAL.fastDays; i < from; i++) step(a, i)
  })
  const vol = (a: number, i: number) => (series[a]!.dvol[i]! / 100) * COSTS.atmPerDvol
  const px = (type: 'C' | 'P', S: number, K: number, days: number, v: number) => black76(type, S, K, Math.max(days, 0) / 365, Math.max(0.05, v), 1)

  interface Open { asset: number; K: number; qty: number; exp: number; cost: number; open: string; regime: Regime; spot0: number }
  let cash = 1
  const perp = series.map(() => 0)
  let open: Open[] = []
  const trades: StraddleTrade[] = []
  const navs = [1]
  for (let i = from; i < n - 1; i++) {
    const nav = navs.at(-1)!
    open = open.filter((o) => {
      if (i < o.exp) return true
      const S = series[o.asset]!.close[i]!
      const payoff = o.qty * (intrinsic('C', S, o.K) + intrinsic('P', S, o.K))
      cash += payoff
      trades.push({ asset: series[o.asset]!.asset, open: o.open, close: series[o.asset]!.dates[i]!, regime: o.regime, spot0: o.spot0, spot1: S, cost: o.cost, pnl: payoff - o.cost })
      return false
    })
    series.forEach((s, a) => {
      const w = weights[s.asset] ?? 0
      const S = s.close[i]!
      const r = s.close[i + 1]! / S - 1
      const strong = step(a, i)
      if (enabled && strong && !open.some((o) => o.asset === a)) {
        const iv = vol(a, i) + pts
        const cp = px('C', S, S, p.tenorDays, iv)
        const pp = px('P', S, S, p.tenorDays, iv)
        const unit = cp + feePerContract(S, cp) + pp + feePerContract(S, pp)
        const qty = (p.premiumFrac * nav) / unit
        cash -= qty * unit
        open.push({ asset: a, K: S, qty, exp: i + p.tenorDays, cost: qty * unit, open: s.dates[i]!, regime: regime[a]!, spot0: S })
      }
      const reserved = open.reduce((acc, o) => acc + o.cost, 0)
      const target = regime[a] === 'bull' ? PERPS.exposure * w * (nav - reserved) : 0
      cash -= Math.abs(target - perp[a]!) * COSTS.perpTrade
      perp[a] = target
      cash += target * r - target * s.funding[i + 1]!
    })
    const value = open.reduce((acc, o) => {
      const S = series[o.asset]!.close[i + 1]!
      const left = o.exp - i - 1
      const T = Math.max(left, 1) / 365
      const atm = vol(o.asset, i + 1)
      return acc + o.qty * (px('C', S, o.K, left, ivAt(atm, S, o.K, T)) + px('P', S, o.K, left, ivAt(atm, S, o.K, T)))
    }, 0)
    navs.push(cash + value)
  }
  return { dates: series[0]!.dates.slice(from, n), nav: navs, events: [], trades }
}

