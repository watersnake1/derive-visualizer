import { black76, normCdf } from './black76'
import { BASE_FEE, FEE_CAP, TAKER_RATE } from './fees'
import { dayKey, plausibleShape, type AssetHistory, type SurfacePoint } from './history'
import { harFit, harPredict, realizedVol, zscore, type HarModel } from './signals'
import { trendState, type TrendState } from './directional'
import { EXITS, THRESHOLDS, type Exits, type Thresholds } from './sleeves'
import type { OptionType } from './types'

/**
 * Daily, point-in-time backtest of the trading sleeves on the reconstructed history.
 *
 * Options are priced with Black-76 (forward ≈ spot) off each day's surface summary: ATM vol by
 * tenor plus a smile in normalised moneyness that reproduces that day's 25-delta risk reversal
 * and butterfly. Fills cross a configurable spread (vol points per leg) and pay Derive's fee.
 * Results are in R: P&L ÷ max loss at entry (the premium, for bought convexity).
 */

const DAY_MS = 86_400_000
const YEAR_DAYS = 365
const K25 = 0.67

export type BacktestSleeve = 'sellVol' | 'buyConvexity' | 'skew' | 'calendar' | 'relativeValue'
export const BACKTEST_SLEEVES: BacktestSleeve[] = ['sellVol', 'buyConvexity', 'skew', 'calendar', 'relativeValue']

export interface BacktestParams {
  /** Spread paid per leg on entry and exit, vol points. */
  costPts: number
  includeFees: boolean
  /** Entry thresholds and exit rules to test; default to the live THRESHOLDS and EXITS. */
  thresholds?: Thresholds
  exits?: Exits
}

export const DEFAULT_BACKTEST: BacktestParams = { costPts: 1, includeFees: true }

/** One day of point-in-time state for an asset. */
export interface Day {
  d: string
  t: number
  spot: number
  surface: SurfacePoint
  /** Forecast realised vol from data up to this day. */
  fc?: number
  rv30?: number
  vrp?: number
  vrpZ?: number
  skew?: number
  skewZ?: number
  term?: number
  termZ?: number
  realizedSkew?: number
  /** Trend measures for the directional regime, from closes up to this day. */
  trend?: TrendState
  /** The asset's full close series (shared, not copied) and this day's index in it. */
  closes?: number[]
  ci?: number
}

// ── synthetic smile ─────────────────────────────────────────────────────────

/** ATM vol at `years`, interpolated in total variance between the 7d and 30d points. */
export function atmAt(s: SurfacePoint, years: number): number | undefined {
  const a7 = s.atm7 ?? s.atm30
  const a30 = s.atm30 ?? s.atm7
  if (a7 === undefined || a30 === undefined) return undefined
  const t7 = 7 / YEAR_DAYS
  const t30 = 30 / YEAR_DAYS
  if (years <= t7) return a7
  if (years >= t30) return a30
  const w = (years - t7) / (t30 - t7)
  return Math.sqrt(((1 - w) * a7 * a7 * t7 + w * a30 * a30 * t30) / years)
}

/** Smile vol at log-moneyness `k`: quadratic in z = k/(ATM·√T) matching the day's RR25 and BF25. */
export function smileVol(s: SurfacePoint, k: number, years: number): number | undefined {
  const atm = atmAt(s, years)
  if (atm === undefined) return undefined
  const ref = s.atm30 ?? atm
  const beta = s.rr25 !== undefined ? -s.rr25 / (2 * K25 * ref * 100) : 0
  const gamma = s.bf25 !== undefined ? s.bf25 / (K25 * K25 * ref * 100) : 0
  const z = k / (atm * Math.sqrt(Math.max(years, 1 / YEAR_DAYS)))
  return Math.max(atm * (1 + beta * z + gamma * z * z), 0.05)
}

/** Inverse standard normal CDF (Acklam's rational approximation). */
export function invNorm(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628274631]
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572]
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416]
  const lo = 0.02425
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p))
    return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
  }
  if (p > 1 - lo) return -invNorm(1 - p)
  const q = p - 0.5
  const r = q * q
  return ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1)
}

/** Strike whose Black-76 delta (on the day's smile) is `absDelta`, found by fixed-point iteration. */
export function strikeForDelta(s: SurfacePoint, spot: number, years: number, type: OptionType, absDelta: number): number {
  const d1 = type === 'C' ? invNorm(absDelta) : invNorm(1 - absDelta)
  let k = 0
  for (let i = 0; i < 6; i++) {
    const vol = smileVol(s, k, years) ?? 0.5
    const sd = vol * Math.sqrt(years)
    k = (sd * sd) / 2 - d1 * sd
  }
  return spot * Math.exp(k)
}

// ── simulated positions ─────────────────────────────────────────────────────

interface SimLeg {
  asset: string
  type: OptionType
  strike: number
  expiry: number // ms
  side: 'buy' | 'sell'
  qty: number
  entryPrice: number
}

export interface Attribution {
  delta: number
  gamma: number
  vega: number
  theta: number
  costs: number
  residual: number
}

export interface SimTrade {
  sleeve: BacktestSleeve
  assets: string[]
  entry: string
  exit: string
  /** P&L per unit, USD, after costs. */
  pnl: number
  /** Max loss at entry per unit (USD). */
  risk: number
  r: number
  reason: string
  attribution: Attribution
}

const sgn = (side: 'buy' | 'sell') => (side === 'buy' ? 1 : -1)

function legVol(day: Day, leg: SimLeg, t: number): { years: number; vol: number } {
  const years = Math.max((leg.expiry - t) / DAY_MS / YEAR_DAYS, 0)
  return { years, vol: smileVol(day.surface, Math.log(leg.strike / day.spot), Math.max(years, 1 / YEAR_DAYS)) ?? 0.5 }
}

function legValue(day: Day, leg: SimLeg, t: number, spot = day.spot): number {
  const { years, vol } = legVol(day, leg, t)
  return years <= 0 ? black76(leg.type, spot, leg.strike, 0, vol, 1) : black76(leg.type, spot, leg.strike, years, vol, 1)
}

function legGreeks(day: Day, leg: SimLeg, t: number) {
  const { years, vol } = legVol(day, leg, t)
  if (years <= 0) return { delta: 0, gamma: 0, vega: 0, theta: 0 }
  const sd = vol * Math.sqrt(years)
  const d1 = (Math.log(day.spot / leg.strike) + (sd * sd) / 2) / sd
  const pdf = Math.exp((-d1 * d1) / 2) / Math.sqrt(2 * Math.PI)
  return {
    delta: leg.type === 'C' ? normCdf(d1) : normCdf(d1) - 1,
    gamma: pdf / (day.spot * sd),
    vega: (day.spot * pdf * Math.sqrt(years)) / 100,
    theta: (-day.spot * pdf * vol) / (2 * Math.sqrt(years)) / YEAR_DAYS,
  }
}

/** The backtest works per unit, so the per-order base fee is spread over a reference order of $10,000 notional. */
export const REFERENCE_ORDER_USD = 10_000
export const feePerContract = (spot: number, price: number) => Math.min(TAKER_RATE * spot, FEE_CAP * price) + (BASE_FEE * spot) / REFERENCE_ORDER_USD

/** Price paid (buy) or received (sell) after crossing the spread and paying fees. */
function fillPrice(day: Day, leg: Omit<SimLeg, 'entryPrice'>, t: number, side: 'buy' | 'sell', p: BacktestParams): { price: number; cost: number } {
  const { years, vol } = legVol(day, { ...leg, entryPrice: 0 }, t)
  const mid = black76(leg.type, day.spot, leg.strike, years, vol, 1)
  const shifted = black76(leg.type, day.spot, leg.strike, years, Math.max(vol + (sgn(side) * p.costPts) / 100, 0.01), 1)
  const fee = p.includeFees ? feePerContract(day.spot, mid) : 0
  const price = side === 'buy' ? shifted + fee : Math.max(shifted - fee, 0)
  return { price, cost: Math.abs(price - mid) }
}

/** Worst loss per unit at the first expiry over a wide price range, on the entry day's smile. */
function maxLossAtEntry(day: Day, legs: SimLeg[]): number {
  const first = Math.min(...legs.map((l) => l.expiry))
  let worst = 0
  for (let i = 0; i <= 120; i++) {
    const s = day.spot * Math.exp(Math.log(0.3) + (i / 120) * (Math.log(3) - Math.log(0.3)))
    const pnl = legs.reduce((acc, l) => acc + sgn(l.side) * l.qty * (legValue(day, l, first, s) - l.entryPrice), 0)
    worst = Math.min(worst, pnl)
  }
  return -worst
}

// ── point-in-time signals ───────────────────────────────────────────────────

const HAR_REFIT_DAYS = 30
const FORECAST_DAYS = 30
const BIAS_WINDOW = 90

/**
 * Which 30-day realised-vol forecast VRP is measured against:
 *  - har: the HAR model (live default)
 *  - harDebiased: HAR minus its mean error over the last 90 forecasts whose 30-day outcome is known
 *  - rv30: trailing 30-day realised vol
 */
export type ForecastModel = 'har' | 'harDebiased' | 'rv30'

export interface BuildDaysOptions {
  forecast?: ForecastModel
}

/**
 * Walk-forward HAR forecast errors (forecast − realised over the next 30 days) for every close, each
 * forecast made from closes up to that day. Undefined where there is no forecast or no outcome yet.
 */
export function harErrors(closes: number[]): (number | undefined)[] {
  const out: (number | undefined)[] = closes.map(() => undefined)
  let model: HarModel | undefined
  let fitted = -Infinity
  for (let k = 0; k + FORECAST_DAYS < closes.length; k++) {
    const upTo = closes.slice(0, k + 1)
    if (k - fitted >= HAR_REFIT_DAYS) {
      model = harFit(upTo) ?? model
      fitted = k
    }
    const fc = model && harPredict(model, upTo)
    const real = realizedVol(closes.slice(k, k + FORECAST_DAYS + 1), FORECAST_DAYS)
    if (fc !== undefined && real !== undefined) out[k] = fc - real
  }
  return out
}

/** Align surface history with spot and compute each day's signals from data up to that day only. */
export function buildDays(h: AssetHistory, opts: BuildDaysOptions = {}): Day[] {
  const forecast = opts.forecast ?? 'har'
  const errors = forecast === 'harDebiased' ? harErrors(h.spot.c) : []
  const closeByDay = new Map(h.spot.t.map((t, i) => [dayKey(t), i]))
  const days: Day[] = []
  let model: HarModel | undefined
  let fittedAt = -Infinity
  const vrpHist: number[] = []
  const skewHist: number[] = []
  const termHist: number[] = []
  let last: SurfacePoint | undefined
  for (const raw of h.surface) {
    const i = closeByDay.get(raw.d)
    if (i === undefined) continue
    // Drop an implausible smile shape but keep the day's ATM vols.
    const s = raw.atm30 !== undefined && !plausibleShape(raw.atm30, raw.rr25, raw.bf25) ? { ...raw, rr25: undefined, bf25: undefined } : raw
    const surface = { ...last, ...Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) } as SurfacePoint
    last = surface
    const closes = h.spot.c.slice(0, i + 1)
    if (i - fittedAt >= HAR_REFIT_DAYS) {
      model = harFit(closes) ?? model
      fittedAt = i
    }
    const har = (model && harPredict(model, closes)) ?? realizedVol(closes, Math.min(90, closes.length - 1))
    const rv30 = realizedVol(closes, 30)
    let fc = har
    if (forecast === 'rv30') fc = rv30
    if (forecast === 'harDebiased' && har !== undefined) {
      // Only forecasts made ≥ 30 days ago have a known outcome by day i.
      const known = errors.slice(Math.max(0, i - FORECAST_DAYS - BIAS_WINDOW + 1), Math.max(0, i - FORECAST_DAYS + 1)).filter((e): e is number => e !== undefined)
      fc = known.length >= 30 ? Math.max(0.05, har - known.reduce((a, e) => a + e, 0) / known.length) : har
    }
    const vrp = surface.atm30 !== undefined && fc !== undefined ? (surface.atm30 - fc) * 100 : undefined
    const skew = surface.rr25 !== undefined && surface.atm30 ? surface.rr25 / (surface.atm30 * 100) : undefined
    const term = surface.atm7 !== undefined && surface.atm30 !== undefined ? (surface.atm7 - surface.atm30) * 100 : undefined
    const r = closes.slice(-31).slice(1).map((c, j) => Math.log(c / closes[closes.length - 31 + j]!))
    const down = r.filter((x) => x < 0)
    const up = r.filter((x) => x > 0)
    const sv = (xs: number[]) => Math.sqrt(xs.reduce((a, x) => a + x * x, 0) / Math.max(r.length, 1))
    days.push({
      d: s.d,
      t: h.spot.t[i]!,
      spot: h.spot.c[i]!,
      surface,
      fc,
      rv30,
      vrp,
      vrpZ: zscore(vrp, vrpHist),
      skew,
      skewZ: zscore(skew, skewHist),
      term,
      termZ: zscore(term, termHist),
      realizedSkew: down.length >= 3 && up.length >= 3 ? sv(down) / sv(up) : undefined,
      trend: trendState(closes),
      closes: h.spot.c,
      ci: i,
    })
    if (vrp !== undefined) vrpHist.push(vrp)
    if (skew !== undefined) skewHist.push(skew)
    if (term !== undefined) termHist.push(term)
  }
  return days
}

// ── sleeve rules (mirroring the live tab, minus the order-book liquidity check) ──

function entryFor(sleeve: Exclude<BacktestSleeve, 'relativeValue'>, day: Day, T: Thresholds): boolean {
  const ratio = day.surface.atm30 && day.fc ? day.surface.atm30 / day.fc : undefined
  switch (sleeve) {
    case 'sellVol':
      return (
        (day.vrpZ !== undefined ? day.vrpZ >= T.vrpZ : ratio !== undefined && ratio >= T.vrpRatioRich) &&
        (day.vrp ?? 0) > 0 &&
        day.rv30 !== undefined &&
        day.surface.atm30 !== undefined &&
        day.rv30 <= day.surface.atm30 &&
        day.term !== undefined &&
        day.term <= T.maxTermForSelling
      )
    case 'buyConvexity':
      return (day.vrpZ !== undefined ? day.vrpZ <= -T.vrpZ : ratio !== undefined && ratio <= T.vrpRatioCheap) && (day.vrp ?? 0) < 0
    case 'skew':
      return (
        (day.skewZ !== undefined ? day.skewZ >= T.skewZ : (day.skew ?? 0) >= T.skewRaw) &&
        day.realizedSkew !== undefined &&
        day.realizedSkew <= T.maxRealizedSkew
      )
    case 'calendar':
      return day.termZ !== undefined ? day.termZ >= T.termZ : (day.term ?? 0) >= T.termRaw
  }
}

interface Structure {
  legs: Omit<SimLeg, 'entryPrice'>[]
  /** Daily delta hedge with the perp (skew sleeve). */
  hedge?: boolean
}

function structureFor(sleeve: Exclude<BacktestSleeve, 'relativeValue'>, asset: string, day: Day): Structure {
  const at = (days: number) => day.t + days * DAY_MS
  const y = (days: number) => days / YEAR_DAYS
  const K = (days: number, type: OptionType, d: number) => strikeForDelta(day.surface, day.spot, y(days), type, d)
  const L = (type: OptionType, strike: number, days: number, side: 'buy' | 'sell') => ({ asset, type, strike, expiry: at(days), side, qty: 1 })
  switch (sleeve) {
    case 'sellVol':
      return { legs: [L('P', K(21, 'P', 0.1), 21, 'buy'), L('P', K(21, 'P', 0.25), 21, 'sell'), L('C', K(21, 'C', 0.25), 21, 'sell'), L('C', K(21, 'C', 0.1), 21, 'buy')] }
    case 'buyConvexity':
      return (day.skew ?? 0) >= 0.1
        ? { legs: [L('C', K(21, 'C', 0.25), 21, 'buy'), L('C', K(21, 'C', 0.1), 21, 'sell')] }
        : { legs: [L('P', day.spot, 14, 'buy'), L('C', day.spot, 14, 'buy')] }
    case 'skew':
      return {
        legs: [L('P', K(30, 'P', 0.1), 30, 'buy'), L('P', K(30, 'P', 0.25), 30, 'sell'), L('C', K(30, 'C', 0.25), 30, 'buy'), L('C', K(30, 'C', 0.1), 30, 'sell')],
        hedge: true,
      }
    case 'calendar':
      return { legs: [L('P', day.spot, 7, 'sell'), L('C', day.spot, 7, 'sell'), L('P', day.spot, 30, 'buy'), L('C', day.spot, 30, 'buy')] }
  }
}

function exitFor(sleeve: Exclude<BacktestSleeve, 'relativeValue'>, day: Day, legs: SimLeg[], pnl: number, credit: number, risk: number, entryT: number, X: Exits): string | undefined {
  const dteFirst = (Math.min(...legs.map((l) => l.expiry)) - day.t) / DAY_MS
  switch (sleeve) {
    case 'sellVol':
      if (credit > 0 && pnl >= X.sellVolTakeProfit * credit) return `profit target (${X.sellVolTakeProfit * 100}% of credit)`
      if (dteFirst <= X.closeDaysLeft) return `${X.closeDaysLeft} days left`
      if (day.vrpZ !== undefined && day.vrpZ < 0) return 'VRP z below 0'
      return undefined
    case 'buyConvexity':
      if (pnl >= X.buyConvexityTakeProfit * risk) return `profit target (${X.buyConvexityTakeProfit + 1}× premium)`
      // Half the time has gone once the time elapsed is at least the time remaining.
      if ((day.t - entryT) / DAY_MS >= dteFirst && pnl <= 0) return 'half the time gone, not profitable'
      if (dteFirst <= 0) return 'expiry'
      if (day.vrpZ !== undefined && day.vrpZ > 0) return 'VRP z back above 0'
      return undefined
    case 'skew':
      if (day.skewZ !== undefined && day.skewZ <= 0) return 'skew normalised'
      if (dteFirst <= X.closeDaysLeft) return `${X.closeDaysLeft} days left`
      if (pnl <= -X.skewStop * risk) return `stop (${X.skewStop * 100}% of max loss)`
      return undefined
    case 'calendar':
      if (dteFirst <= 0) return 'front expiry'
      if (day.termZ !== undefined && day.termZ <= 0) return 'term spread normalised'
      return undefined
  }
}

const MIN_RISK_FRACTION = 0.001
const MIN_WING_FRACTION = 0.005

/** Strikes in the intended order with wings at least 0.5% of spot apart. */
function wellFormed(sleeve: Exclude<BacktestSleeve, 'relativeValue'>, legs: Omit<SimLeg, 'entryPrice'>[], spot: number): boolean {
  if (!legs.every((l) => Number.isFinite(l.strike) && l.strike > 0)) return false
  const gap = (a: number, b: number) => b - a >= MIN_WING_FRACTION * spot
  const k = legs.map((l) => l.strike)
  switch (sleeve) {
    case 'sellVol': // long put < short put < short call < long call
    case 'skew':
      return gap(k[0]!, k[1]!) && gap(k[1]!, k[2]!) && gap(k[2]!, k[3]!)
    case 'buyConvexity':
      return legs.length === 2 && (legs[0]!.strike === legs[1]!.strike || gap(k[0]!, k[1]!))
    case 'calendar':
      return true
  }
}

interface OpenPosition {
  legs: SimLeg[]
  entry: Day
  credit: number
  risk: number
  hedge?: boolean
  hedgeUnits: number
  hedgePnl: number
  costs: number
  attribution: Attribution
  prevValue: number
  prevDay: Day
}

function value(legs: SimLeg[], day: Day): number {
  return legs.reduce((a, l) => a + sgn(l.side) * l.qty * legValue(day, l, day.t), 0)
}

function attribute(pos: OpenPosition, day: Day) {
  const prev = pos.prevDay
  const dS = day.spot - prev.spot
  const dtDays = (day.t - prev.t) / DAY_MS
  let delta = 0
  let gamma = 0
  let vega = 0
  let theta = 0
  for (const l of pos.legs) {
    const g = legGreeks(prev, l, prev.t)
    const q = sgn(l.side) * l.qty
    const dVol = ((legVol(day, l, day.t).vol - legVol(prev, l, prev.t).vol) * 100)
    delta += q * g.delta * dS
    gamma += q * 0.5 * g.gamma * dS * dS
    vega += q * g.vega * dVol
    theta += q * g.theta * dtDays
  }
  const now = value(pos.legs, day)
  const step = now - pos.prevValue
  const a = pos.attribution
  a.delta += delta + (pos.hedge ? -pos.hedgeUnits * dS : 0)
  a.gamma += gamma
  a.vega += vega
  a.theta += theta
  a.residual += step - (delta + gamma + vega + theta)
  pos.hedgePnl += pos.hedge ? -pos.hedgeUnits * dS : 0
  pos.prevValue = now
  pos.prevDay = day
  if (pos.hedge) pos.hedgeUnits = pos.legs.reduce((s, l) => s + sgn(l.side) * l.qty * legGreeks(day, l, day.t).delta, 0)
}

/** Run one single-asset sleeve over an asset's days. */
export function runSleeve(sleeve: Exclude<BacktestSleeve, 'relativeValue'>, asset: string, days: Day[], params: BacktestParams): SimTrade[] {
  const T = params.thresholds ?? THRESHOLDS
  const X = params.exits ?? EXITS
  const trades: SimTrade[] = []
  let pos: OpenPosition | undefined
  for (let i = 0; i < days.length; i++) {
    const day = days[i]!
    if (pos) {
      attribute(pos, day)
      const pnlMark = value(pos.legs, day) - pos.legs.reduce((a, l) => a + sgn(l.side) * l.qty * l.entryPrice, 0) + pos.hedgePnl
      const reason = exitFor(sleeve, day, pos.legs, pnlMark, pos.credit, pos.risk, pos.entry.t, X) ?? (i === days.length - 1 ? 'end of data' : undefined)
      if (reason) {
        let proceeds = 0
        for (const l of pos.legs) {
          const close = fillPrice(day, l, day.t, l.side === 'buy' ? 'sell' : 'buy', params)
          proceeds += sgn(l.side) * l.qty * close.price
          pos.costs += close.cost * l.qty
        }
        const pnl = proceeds - pos.legs.reduce((a, l) => a + sgn(l.side) * l.qty * l.entryPrice, 0) + pos.hedgePnl
        const a = pos.attribution
        a.costs = -pos.costs
        a.residual = pnl - (a.delta + a.gamma + a.vega + a.theta + a.costs)
        trades.push({ sleeve, assets: [asset], entry: pos.entry.d, exit: day.d, pnl, risk: pos.risk, r: pos.risk > 0 ? pnl / pos.risk : 0, reason, attribution: { ...a } })
        pos = undefined
      }
      continue
    }
    if (i === days.length - 1 || !entryFor(sleeve, day, T)) continue
    const s = structureFor(sleeve, asset, day)
    if (!wellFormed(sleeve, s.legs, day.spot)) continue
    let costs = 0
    const legs: SimLeg[] = s.legs.map((l) => {
      const f = fillPrice(day, l, day.t, l.side, params)
      costs += f.cost * l.qty
      return { ...l, entryPrice: f.price }
    })
    const net = legs.reduce((a, l) => a + sgn(l.side) * l.qty * l.entryPrice, 0)
    const risk = sleeve === 'buyConvexity' ? Math.max(net, 0) : maxLossAtEntry(day, legs)
    // A near-zero risk means the structure collapsed (e.g. wings on the short strikes): R would explode.
    if (!(risk > MIN_RISK_FRACTION * day.spot)) continue
    pos = {
      legs,
      entry: day,
      credit: -net,
      risk,
      hedge: s.hedge,
      hedgeUnits: s.hedge ? legs.reduce((a, l) => a + sgn(l.side) * l.qty * legGreeks(day, l, day.t).delta, 0) : 0,
      hedgePnl: 0,
      costs,
      attribution: { delta: 0, gamma: 0, vega: 0, theta: 0, costs: 0, residual: 0 },
      prevValue: value(legs, day),
      prevDay: day,
    }
  }
  return trades
}

/** Relative-value pair: long cheap ATM straddle vs short rich iron fly, vega-neutral, 30 days. */
export function runPair(a: string, b: string, daysA: Day[], daysB: Day[], params: BacktestParams): SimTrade[] {
  const T = params.thresholds ?? THRESHOLDS
  const X = params.exits ?? EXITS
  const byDayB = new Map(daysB.map((d) => [d.d, d]))
  const joint = daysA.flatMap((da) => {
    const db = byDayB.get(da.d)
    return db ? [[da, db] as const] : []
  })
  const trades: SimTrade[] = []
  let open: { legs: SimLeg[]; entry: string; gap: number; risk: number; costs: number; entryT: number } | undefined
  const gapOf = (da: Day, db: Day) =>
    da.surface.atm30 && db.surface.atm30 && da.fc && db.fc ? Math.log(da.surface.atm30 / db.surface.atm30) - Math.log(da.fc / db.fc) : undefined
  const dayFor = (asset: string, da: Day, db: Day) => (asset === a ? da : db)
  for (let i = 0; i < joint.length; i++) {
    const [da, db] = joint[i]!
    const gap = gapOf(da, db)
    if (open) {
      const dte = (Math.min(...open.legs.map((l) => l.expiry)) - da.t) / DAY_MS
      const reason =
        gap !== undefined && Math.abs(gap) <= Math.abs(open.gap) * X.rvGapClose ? 'gap closed' : dte <= X.closeDaysLeft ? `${X.closeDaysLeft} days left` : i === joint.length - 1 ? 'end of data' : undefined
      if (reason) {
        let pnl = 0
        let costs = open.costs
        for (const l of open.legs) {
          const day = dayFor(l.asset, da, db)
          const close = fillPrice(day, l, day.t, l.side === 'buy' ? 'sell' : 'buy', params)
          pnl += sgn(l.side) * l.qty * (close.price - l.entryPrice)
          costs += close.cost * l.qty
        }
        trades.push({
          sleeve: 'relativeValue',
          assets: [a, b],
          entry: open.entry,
          exit: da.d,
          pnl,
          risk: open.risk,
          r: open.risk > 0 ? pnl / open.risk : 0,
          reason,
          attribution: { delta: 0, gamma: 0, vega: 0, theta: 0, costs: -costs, residual: pnl + costs },
        })
        open = undefined
      }
      continue
    }
    const rich = gap !== undefined && gap > 0 ? da : db
    if (
      gap === undefined ||
      Math.abs(gap) < T.rvGap ||
      i === joint.length - 1 ||
      rich.rv30 === undefined ||
      rich.surface.atm30 === undefined ||
      rich.rv30 > rich.surface.atm30
    )
      continue
    const [cheapAsset, richAsset] = gap < 0 ? [a, b] : [b, a]
    const cheapDay = dayFor(cheapAsset, da, db)
    const richDay = dayFor(richAsset, da, db)
    const at = (d: Day) => d.t + 30 * DAY_MS
    const wp = strikeForDelta(richDay.surface, richDay.spot, 30 / YEAR_DAYS, 'P', 0.1)
    const wc = strikeForDelta(richDay.surface, richDay.spot, 30 / YEAR_DAYS, 'C', 0.1)
    if (!(richDay.spot - wp >= MIN_WING_FRACTION * richDay.spot && wc - richDay.spot >= MIN_WING_FRACTION * richDay.spot)) continue
    const base: Omit<SimLeg, 'entryPrice'>[] = [
      { asset: cheapAsset, type: 'P', strike: cheapDay.spot, expiry: at(cheapDay), side: 'buy', qty: 1 },
      { asset: cheapAsset, type: 'C', strike: cheapDay.spot, expiry: at(cheapDay), side: 'buy', qty: 1 },
      { asset: richAsset, type: 'P', strike: wp, expiry: at(richDay), side: 'buy', qty: 1 },
      { asset: richAsset, type: 'P', strike: richDay.spot, expiry: at(richDay), side: 'sell', qty: 1 },
      { asset: richAsset, type: 'C', strike: richDay.spot, expiry: at(richDay), side: 'sell', qty: 1 },
      { asset: richAsset, type: 'C', strike: wc, expiry: at(richDay), side: 'buy', qty: 1 },
    ]
    const vega = (l: Omit<SimLeg, 'entryPrice'>) => sgn(l.side) * legGreeks(dayFor(l.asset, da, db), { ...l, entryPrice: 0 }, da.t).vega
    const longVega = base.filter((l) => l.asset === cheapAsset).reduce((s, l) => s + vega(l), 0)
    const shortVega = -base.filter((l) => l.asset === richAsset).reduce((s, l) => s + vega(l), 0)
    if (shortVega <= 0) continue
    const ratio = longVega / shortVega
    let costs = 0
    const legs: SimLeg[] = base.map((l) => {
      const qty = l.asset === richAsset ? ratio : 1
      const f = fillPrice(dayFor(l.asset, da, db), l, da.t, l.side, params)
      costs += f.cost * qty
      return { ...l, qty, entryPrice: f.price }
    })
    const premium = legs.filter((l) => l.asset === cheapAsset).reduce((s, l) => s + l.qty * l.entryPrice, 0)
    const flyLoss = maxLossAtEntry(richDay, legs.filter((l) => l.asset === richAsset))
    if (!(premium + flyLoss > MIN_RISK_FRACTION * cheapDay.spot)) continue
    open = { legs, entry: da.d, gap, risk: premium + flyLoss, costs, entryT: da.t }
  }
  return trades
}

// ── aggregation ─────────────────────────────────────────────────────────────

export interface SleeveStats {
  sleeve: BacktestSleeve
  trades: number
  hitRate: number
  avgR: number
  totalR: number
  worstR: number
  maxDrawdownR: number
  /** Mean ÷ std of per-trade R, × √trades: a rough t-stat of the edge. */
  tStat: number
  attribution: Attribution
  /** Cumulative R by exit date. */
  equity: { d: string; r: number }[]
}

export function summarizeTrades(sleeve: BacktestSleeve, trades: SimTrade[]): SleeveStats {
  const sorted = [...trades].sort((a, b) => a.exit.localeCompare(b.exit))
  let cum = 0
  let peak = 0
  let dd = 0
  const equity = sorted.map((t) => {
    cum += t.r
    peak = Math.max(peak, cum)
    dd = Math.max(dd, peak - cum)
    return { d: t.exit, r: cum }
  })
  const rs = sorted.map((t) => t.r)
  const mean = rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : 0
  const sd = rs.length > 1 ? Math.sqrt(rs.reduce((a, b) => a + (b - mean) ** 2, 0) / (rs.length - 1)) : 0
  const attribution = sorted.reduce<Attribution>(
    (acc, t) => {
      const k = t.risk > 0 ? 1 / t.risk : 0
      return {
        delta: acc.delta + t.attribution.delta * k,
        gamma: acc.gamma + t.attribution.gamma * k,
        vega: acc.vega + t.attribution.vega * k,
        theta: acc.theta + t.attribution.theta * k,
        costs: acc.costs + t.attribution.costs * k,
        residual: acc.residual + t.attribution.residual * k,
      }
    },
    { delta: 0, gamma: 0, vega: 0, theta: 0, costs: 0, residual: 0 },
  )
  return {
    sleeve,
    trades: rs.length,
    hitRate: rs.length ? rs.filter((r) => r > 0).length / rs.length : 0,
    avgR: mean,
    totalR: cum,
    worstR: rs.length ? Math.min(...rs) : 0,
    maxDrawdownR: dd,
    tStat: sd > 0 ? (mean / sd) * Math.sqrt(rs.length) : 0,
    attribution,
    equity,
  }
}

export interface BacktestResult {
  params: BacktestParams
  trades: SimTrade[]
  stats: SleeveStats[]
  /** Total R per sleeve at alternative spread costs (the execution sleeve's sensitivity). */
  costSensitivity: { costPts: number; totalR: Record<BacktestSleeve, number> }[]
  window: { from?: string; to?: string }
}

export function runBacktest(histories: AssetHistory[], pairs: [string, string][], params: BacktestParams): BacktestResult {
  const days = new Map(histories.map((h) => [h.asset, buildDays(h)]))
  const run = (p: BacktestParams) => {
    const trades: SimTrade[] = []
    for (const [asset, ds] of days) {
      for (const sleeve of ['sellVol', 'buyConvexity', 'skew', 'calendar'] as const) trades.push(...runSleeve(sleeve, asset, ds, p))
    }
    for (const [a, b] of pairs) {
      const da = days.get(a)
      const db = days.get(b)
      if (da && db) trades.push(...runPair(a, b, da, db, p))
    }
    return trades
  }
  const trades = run(params)
  const stats = BACKTEST_SLEEVES.map((s) => summarizeTrades(s, trades.filter((t) => t.sleeve === s)))
  const costSensitivity = [0, 0.5, 1, 2].map((costPts) => {
    const ts = costPts === params.costPts ? trades : run({ ...params, costPts })
    const totalR = Object.fromEntries(BACKTEST_SLEEVES.map((s) => [s, ts.filter((t) => t.sleeve === s).reduce((a, t) => a + t.r, 0)])) as Record<BacktestSleeve, number>
    return { costPts, totalR }
  })
  const allDays = [...days.values()].flat().map((d) => d.d).sort()
  return { params, trades, stats, costSensitivity, window: { from: allDays[0], to: allDays[allDays.length - 1] } }
}
