import { dayKey, median, surfaceFromSvi, type AssetHistory, type SurfacePoint } from './history'
import type { FlowSummary } from './flow'
import { scoreOptions } from './richCheap'
import type { SviParams } from './svi'
import type { OptionPoint } from './types'

/**
 * Per-asset strategy signals. Each is a raw value plus, when the asset has enough history,
 * a z-score against that asset's own past — so "high" means high for this asset, not in absolute terms.
 */

export const FORECAST_DAYS = 30
const MIN_Z_POINTS = 15

export interface Signal {
  value?: number
  z?: number
}

export type Confidence = 'high' | 'medium' | 'low'

export interface AssetSignals {
  asset: string
  spot: number
  /** Live 7d/30d surface summary from Derive's SVI fits. */
  surface?: SurfacePoint
  /** HAR forecast of realised vol over the next 30 days (decimal). */
  rvForecast?: number
  /** Trailing 30-day realised vol (decimal). */
  rv30?: number
  /** Implied 30d − forecast realised, vol points. */
  vrp: Signal
  /** 25-delta risk reversal ÷ ATM vol (dimensionless). */
  skew: Signal
  /** Downside ÷ upside semi-volatility over the last 30 days (>1 = falls bigger than rises). */
  realizedSkew?: number
  /** 25-delta butterfly, vol points. */
  wing: Signal
  /** Excess kurtosis of daily returns over the last 90 days. */
  realizedKurtosis?: number
  /** 7d − 30d ATM vol, vol points (positive = inverted / front-end stress). */
  term: Signal
  /** Taker net vega bought in the last 24h, USD per vol point. */
  flow: Signal
  /** Net vega held by Derive vaults in this asset, USD per vol point (negative = vaults short vol). */
  vault: Signal
  /** Perp funding, annualised % (positive = longs pay). */
  carry: Signal
  /** Median cost to buy near-the-money options vs the model: ask IV − model IV, vol points. */
  quoteEdge: Signal
  /** Median near-the-money bid–ask spread, vol points. */
  spreadPts?: number
  /** 20-day log return of the index. */
  trend: Signal
  surfaceDays: number
  spotDays: number
  confidence: Confidence
}

export const zscore = (x: number | undefined, history: number[]): number | undefined => {
  if (x === undefined || history.length < MIN_Z_POINTS) return undefined
  const mean = history.reduce((s, v) => s + v, 0) / history.length
  const sd = Math.sqrt(history.reduce((s, v) => s + (v - mean) ** 2, 0) / (history.length - 1))
  return sd > 1e-12 ? (x - mean) / sd : undefined
}

export const logReturns = (closes: number[]) => closes.slice(1).map((c, i) => Math.log(c / closes[i]!))

export function realizedVol(closes: number[], days: number): number | undefined {
  const r = logReturns(closes.slice(-(days + 1)))
  return r.length >= 5 ? Math.sqrt((r.reduce((s, x) => s + x * x, 0) / r.length) * 365) : undefined
}

// ── HAR-RV forecast ─────────────────────────────────────────────────────────

export interface HarModel {
  coef: number[]
  horizon: number
}

function harFeatures(v: number[], t: number): number[] {
  const mean = (a: number, b: number) => v.slice(a, b + 1).reduce((s, x) => s + x, 0) / (b - a + 1)
  return [1, v[t]!, mean(t - 4, t), mean(t - 21, t)]
}

/**
 * Heterogeneous autoregressive model of realised variance (Corsi 2009): next-`horizon`-day mean
 * squared return regressed on yesterday's, last week's and last month's. Needs ~4 months of data.
 *
 * On Derive's daily index data the fitted persistence is low and 30-day forecasts sit near the
 * long-run level. That is borne out out-of-sample (2025–26, BTC/ETH/SOL): trailing 30-day realised
 * vol was the worst predictor of the next 30 days, the long-run level and this model the best.
 */
export function harFit(closes: number[], horizon = FORECAST_DAYS): HarModel | undefined {
  const v = logReturns(closes).map((r) => r * r)
  const X: number[][] = []
  const y: number[] = []
  for (let t = 21; t + horizon < v.length; t++) {
    X.push(harFeatures(v, t))
    y.push(v.slice(t + 1, t + 1 + horizon).reduce((s, x) => s + x, 0) / horizon)
  }
  if (X.length < 60) return undefined
  const coef = leastSquares(X, y)
  return coef ? { coef, horizon } : undefined
}

/** Forecast annualised vol from the model, using returns up to the last close. */
export function harPredict(model: HarModel, closes: number[]): number | undefined {
  const v = logReturns(closes).map((r) => r * r)
  if (v.length < 22) return undefined
  const x = harFeatures(v, v.length - 1)
  const pred = model.coef.reduce((s, c, i) => s + c * x[i]!, 0)
  const monthly = x[3]!
  // Guard against a negative or absurd extrapolation: stay within a sane band around the monthly level.
  const bounded = Math.min(Math.max(pred, monthly * 0.25), monthly * 4)
  return Math.sqrt(bounded * 365)
}

/** HAR forecast when there's enough history, otherwise a blend of trailing realised vols. */
export function forecastVol(closes: number[], model?: HarModel): number | undefined {
  const fitted = model ?? harFit(closes)
  const har = fitted ? harPredict(fitted, closes) : undefined
  if (har !== undefined) return har
  const r30 = realizedVol(closes, 30)
  const rAll = realizedVol(closes, closes.length - 1)
  return r30 !== undefined && rAll !== undefined ? 0.5 * r30 + 0.5 * rAll : (r30 ?? rAll)
}

// ── distribution shape ──────────────────────────────────────────────────────

export function semiVolRatio(closes: number[], days = 30): number | undefined {
  const r = logReturns(closes.slice(-(days + 1)))
  const down = r.filter((x) => x < 0)
  const up = r.filter((x) => x > 0)
  if (down.length < 3 || up.length < 3) return undefined
  const sv = (xs: number[]) => Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / r.length)
  return sv(down) / sv(up)
}

export function excessKurtosis(closes: number[], days = 90): number | undefined {
  const r = logReturns(closes.slice(-(days + 1)))
  if (r.length < 20) return undefined
  const m = r.reduce((s, x) => s + x, 0) / r.length
  const m2 = r.reduce((s, x) => s + (x - m) ** 2, 0) / r.length
  const m4 = r.reduce((s, x) => s + (x - m) ** 4, 0) / r.length
  return m2 > 0 ? m4 / (m2 * m2) - 3 : undefined
}

// ── assembly ────────────────────────────────────────────────────────────────

export interface SignalInputs {
  history: AssetHistory
  svis: SviParams[]
  nowMs: number
  /** Live chain (for quote cost and liquidity). */
  chain?: OptionPoint[]
  /** Last 24h taker flow. */
  flow24?: FlowSummary
  /** Net vega held by vaults in this asset. */
  vaultVega?: number
}

/** Closes up to and including `day`, from the history's daily candles. */
function closesUpTo(h: AssetHistory, day: string): number[] {
  const out: number[] = []
  for (let i = 0; i < h.spot.t.length; i++) {
    if (dayKey(h.spot.t[i]!) > day) break
    out.push(h.spot.c[i]!)
  }
  return out
}

export function computeSignals(input: SignalInputs): AssetSignals {
  const { history: h, svis, nowMs, chain, flow24, vaultVega } = input
  const closes = h.spot.c
  const spot = chain?.[0]?.index ?? closes[closes.length - 1] ?? 0
  const live = surfaceFromSvi(svis, nowMs)
  // The current day may already be in history from the recorder; keep past days only for the z baselines.
  const today = dayKey(nowMs)
  const past = h.surface.filter((p) => p.d < today)

  const model = harFit(closes)
  const rvForecast = forecastVol(closes, model)
  const rv30 = realizedVol(closes, 30)

  // VRP history: implied 30d on each past day vs the forecast that could have been made that day.
  const vrpHist = past.flatMap((p) => {
    if (p.atm30 === undefined) return []
    const fc = forecastVol(closesUpTo(h, p.d), model)
    return fc === undefined ? [] : [(p.atm30 - fc) * 100]
  })
  const vrpNow = live?.atm30 !== undefined && rvForecast !== undefined ? (live.atm30 - rvForecast) * 100 : undefined

  const skewOf = (p: SurfacePoint) => (p.rr25 !== undefined && p.atm30 ? p.rr25 / (p.atm30 * 100) : undefined)
  const skewHist = past.flatMap((p) => skewOf(p) ?? [])
  const wingHist = past.flatMap((p) => p.bf25 ?? [])
  const termOf = (p: SurfacePoint) => (p.atm7 !== undefined && p.atm30 !== undefined ? (p.atm7 - p.atm30) * 100 : undefined)
  const termHist = past.flatMap((p) => termOf(p) ?? [])

  const flowHist = h.flow.filter((f) => f.d < today).map((f) => f.netVega)

  const fundingNow = h.funding.r.length ? h.funding.r[h.funding.r.length - 1]! * 24 * 365 * 100 : undefined
  const fundingHist = h.funding.r.map((r) => r * 24 * 365 * 100)

  const ret20 = closes.length > 21 ? Math.log(closes[closes.length - 1]! / closes[closes.length - 21]!) : undefined
  const ret20Hist = closes.slice(21).map((c, i) => Math.log(c / closes[i]!))

  // Quote cost and spread near the money, from the live chain vs the SVI model.
  let quoteCost: number | undefined
  let spreadPts: number | undefined
  if (chain?.length && svis.length) {
    const nowSec = nowMs / 1000
    const near = chain.filter((p) => p.dte >= 3 && p.dte <= 60 && Math.abs(Math.log(p.strike / p.forward)) <= 0.5 * p.markIv * Math.sqrt(p.tYears))
    const scored = scoreOptions(near, new Map(svis.map((s) => [s.expiry, s])), { nowSec, volShift: 0 })
    const costs = scored.flatMap((s) => (s.askIv !== undefined ? [s.askIv - s.modelIv] : []))
    const spreads = scored.flatMap((s) => s.spread ?? [])
    quoteCost = costs.length ? median(costs) : undefined
    spreadPts = spreads.length ? median(spreads) : undefined
  }

  const surfaceDays = past.filter((p) => p.atm30 !== undefined).length
  const confidence: Confidence = surfaceDays >= 60 && closes.length >= 365 ? 'high' : surfaceDays >= MIN_Z_POINTS && closes.length >= 60 ? 'medium' : 'low'

  return {
    asset: h.asset,
    spot,
    surface: live,
    rvForecast,
    rv30,
    vrp: { value: vrpNow, z: zscore(vrpNow, vrpHist) },
    skew: { value: live ? skewOf(live) : undefined, z: zscore(live ? skewOf(live) : undefined, skewHist) },
    realizedSkew: semiVolRatio(closes),
    wing: { value: live?.bf25, z: zscore(live?.bf25, wingHist) },
    realizedKurtosis: excessKurtosis(closes),
    term: { value: live ? termOf(live) : undefined, z: zscore(live ? termOf(live) : undefined, termHist) },
    flow: { value: flow24?.netVega, z: zscore(flow24?.netVega, flowHist) },
    vault: { value: vaultVega },
    carry: { value: fundingNow, z: zscore(fundingNow, fundingHist) },
    quoteEdge: { value: quoteCost },
    spreadPts,
    trend: { value: ret20, z: zscore(ret20, ret20Hist) },
    surfaceDays,
    spotDays: closes.length,
    confidence,
  }
}

/** Correlation of two assets' daily log returns over their last `days` common days. */
export function returnCorrelation(a: AssetHistory, b: AssetHistory, days = 30): number | undefined {
  const rets = (h: AssetHistory) => {
    const m = new Map<string, number>()
    for (let i = 1; i < h.spot.t.length; i++) m.set(dayKey(h.spot.t[i]!), Math.log(h.spot.c[i]! / h.spot.c[i - 1]!))
    return m
  }
  const ra = rets(a)
  const rb = rets(b)
  const common = [...ra.keys()].filter((d) => rb.has(d)).sort().slice(-days)
  if (common.length < 10) return undefined
  const x = common.map((d) => ra.get(d)!)
  const y = common.map((d) => rb.get(d)!)
  const mx = x.reduce((s, v) => s + v, 0) / x.length
  const my = y.reduce((s, v) => s + v, 0) / y.length
  const sxy = x.reduce((s, v, i) => s + (v - mx) * (y[i]! - my), 0)
  const sx = Math.sqrt(x.reduce((s, v) => s + (v - mx) ** 2, 0))
  const sy = Math.sqrt(y.reduce((s, v) => s + (v - my) ** 2, 0))
  return sx > 0 && sy > 0 ? sxy / (sx * sy) : undefined
}

// ── small linear algebra ────────────────────────────────────────────────────

/** Ordinary least squares via the normal equations. */
export function leastSquares(X: number[][], y: number[]): number[] | undefined {
  const k = X[0]?.length ?? 0
  const A = Array.from({ length: k }, () => new Array<number>(k + 1).fill(0))
  X.forEach((row, n) => {
    for (let i = 0; i < k; i++) {
      A[i]![k]! += row[i]! * y[n]!
      for (let j = 0; j < k; j++) A[i]![j]! += row[i]! * row[j]!
    }
  })
  for (let col = 0; col < k; col++) {
    let piv = col
    for (let r = col + 1; r < k; r++) if (Math.abs(A[r]![col]!) > Math.abs(A[piv]![col]!)) piv = r
    if (Math.abs(A[piv]![col]!) < 1e-18) return undefined
    ;[A[col], A[piv]] = [A[piv]!, A[col]!]
    for (let r = 0; r < k; r++) {
      if (r === col) continue
      const f = A[r]![col]! / A[col]![col]!
      for (let c = col; c <= k; c++) A[r]![c]! -= f * A[col]![c]!
    }
  }
  return A.map((row, i) => row[k]! / row[i]!)
}
