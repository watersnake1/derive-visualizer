import type { Trade } from '../api/schemas'
import { impliedVol } from './black76'
import { parseOptionName } from './instrument'
import { sviVol, type SviParams } from './svi'

/** Assets the strategy researches: liquid enough to trade and with daily spot history. */
export const STRATEGY_ASSETS = ['BTC', 'ETH', 'HYPE', 'SOL', 'XRP', 'ZEC', 'NVDA', 'ANT', 'US500', 'US100', 'XAUT', 'WTI'] as const

const YEAR_MS = 365 * 86_400_000
const DAY_MS = 86_400_000
/** Log-moneyness distance of a ~25-delta option, in units of σ√T. */
export const K25 = 0.67

/** One day of the vol surface, summarized at two tenors. Vol fields are decimals (0.5 = 50%). */
export interface SurfacePoint {
  d: string // YYYY-MM-DD (UTC)
  atm7?: number
  atm30?: number
  /** 25-delta risk reversal at 30d, vol points (put vol − call vol). */
  rr25?: number
  /** 25-delta butterfly at 30d, vol points ((put + call)/2 − ATM). */
  bf25?: number
  /** Number of priced points behind the day. */
  n: number
  source: 'tape' | 'svi'
}

export interface FlowPoint {
  d: string
  trades: number
  /** Taker premium bought − sold, USD. */
  netPremium: number
  callPremium: number
  putPremium: number
  /** Taker net vega bought, USD per vol point. */
  netVega: number
  notional: number
}

export interface AssetHistory {
  asset: string
  generatedAt: number
  /** Daily index closes. */
  spot: { t: number[]; c: number[] }
  /** Daily perp funding (hourly rate, decimal). */
  funding: { t: number[]; r: number[] }
  surface: SurfacePoint[]
  flow: FlowPoint[]
  /** Daily snapshot of quote quality, recorded live (there is no history of quotes to backfill). */
  quotes?: QuotePoint[]
}

/**
 * Near-the-money quote quality at one moment: what it actually costs to trade. Backtests assume a
 * flat spread per leg; this is the measured one.
 */
export interface QuotePoint {
  d: string
  /** Snapshot time (ms). */
  t: number
  /** Near-the-money options listed (3–45 days, within ±0.5σ√T of the forward). */
  near: number
  /** Of those, how many have both a bid and an ask. */
  twoSided: number
  /** Median bid–ask spread in vol points, 3–14 days and 15–45 days. */
  spreadFront?: number
  spreadMonth?: number
  /** Median size at the touch (smaller of bid and ask), in contracts and USD of underlying. */
  depthContracts?: number
  depthUsd?: number
}

export function quoteSnapshot(chain: { dte: number; strike: number; forward: number; markIv: number; tYears: number; bidIv: number; askIv: number; bid: number; ask: number; bidSize: number; askSize: number; index: number }[], nowMs: number): QuotePoint | undefined {
  const near = chain.filter((p) => p.dte >= 3 && p.dte <= 45 && p.markIv > 0 && Math.abs(Math.log(p.strike / p.forward)) <= 0.5 * p.markIv * Math.sqrt(p.tYears))
  if (!near.length) return undefined
  const two = near.filter((p) => p.bid > 0 && p.ask > 0 && p.askIv > p.bidIv && p.bidIv > 0)
  const spreads = (lo: number, hi: number) => two.filter((p) => p.dte >= lo && p.dte <= hi).map((p) => (p.askIv - p.bidIv) * 100)
  const r = (x: number, dp = 2) => Number(x.toFixed(dp))
  const front = spreads(3, 14)
  const month = spreads(15, 45)
  const depth = two.map((p) => Math.min(p.bidSize, p.askSize))
  return {
    d: dayKey(nowMs),
    t: nowMs,
    near: near.length,
    twoSided: two.length,
    spreadFront: front.length ? r(median(front)) : undefined,
    spreadMonth: month.length ? r(median(month)) : undefined,
    depthContracts: depth.length ? r(median(depth), 4) : undefined,
    depthUsd: depth.length ? Math.round(median(depth) * two[0]!.index) : undefined,
  }
}

export const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** A trade's mark converted to implied vol (forward ≈ index, no discounting: short tenors). */
export interface MarkPoint {
  day: string
  expiry: number
  years: number
  k: number
  iv: number
}

export function markPoints(rows: Trade[]): MarkPoint[] {
  const seen = new Set<string>()
  const out: MarkPoint[] = []
  for (const r of rows) {
    if (seen.has(r.trade_id)) continue
    seen.add(r.trade_id)
    const o = parseOptionName(r.instrument_name)
    if (!o || r.index_price <= 0 || r.mark_price <= 0) continue
    const years = (o.expiry * 1000 - r.timestamp) / YEAR_MS
    if (years < 1 / 365 || years > 150 / 365) continue
    const k = Math.log(o.strike / r.index_price)
    if (Math.abs(k) > 0.6) continue
    const iv = impliedVol(o.type, r.index_price, o.strike, years, 1, r.mark_price)
    if (iv === undefined || iv < 0.03 || iv > 5) continue
    out.push({ day: dayKey(r.timestamp), expiry: o.expiry, years, k, iv })
  }
  return out
}

export interface SmileFit {
  years: number
  atm: number
  rr25: number
  bf25: number
}

/**
 * Plausible smile shape: normalised skew (RR25 ÷ ATM) in [−0.35, 1] and wings (BF25 ÷ ATM) in
 * [−0.05, 0.4]. Across all assets' reconstructed days ~98% fall well inside; the rest are fit failures
 * from thin or lopsided tape (e.g. a −2.4 skew), which would otherwise poison z-scores and backtests.
 */
export function plausibleShape(atm: number, rr25: number | undefined, bf25: number | undefined): boolean {
  const skew = rr25 === undefined ? 0 : rr25 / (atm * 100)
  const wing = bf25 === undefined ? 0 : bf25 / (atm * 100)
  return skew >= -0.35 && skew <= 1 && wing >= -0.05 && wing <= 0.4
}

/**
 * Weighted least-squares quadratic iv(k) = a + b·k + c·k² for one expiry's points, weighting
 * near-the-money points most. Needs points on both sides of the money.
 */
export function fitSmile(points: { k: number; iv: number; years: number }[]): SmileFit | undefined {
  if (points.length < 4) return undefined
  if (!points.some((p) => p.k < -0.005) || !points.some((p) => p.k > 0.005)) return undefined
  const years = points.reduce((s, p) => s + p.years, 0) / points.length
  const atmGuess = median(points.map((p) => p.iv))
  const scale = Math.max(atmGuess * Math.sqrt(years), 0.01)
  // Normal equations for [a, b, c].
  const m = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ]
  const v = [0, 0, 0]
  for (const p of points) {
    const w = Math.exp(-((p.k / (2 * scale)) ** 2))
    const x = [1, p.k, p.k * p.k]
    for (let i = 0; i < 3; i++) {
      v[i]! += w * x[i]! * p.iv
      for (let j = 0; j < 3; j++) m[i]![j]! += w * x[i]! * x[j]!
    }
  }
  const sol = solve3(m, v)
  if (!sol) return undefined
  const [a, b, c] = sol
  if (!(a > 0.03 && a < 5)) return undefined
  const k25 = K25 * a * Math.sqrt(years)
  const fit = { years, atm: a, rr25: -2 * b * k25 * 100, bf25: c * k25 * k25 * 100 }
  return plausibleShape(fit.atm, fit.rr25, fit.bf25) ? fit : undefined
}

/** Interpolate expiry fits to a target tenor: ATM in total variance, skew/wings linearly. */
export function atTenor(fits: SmileFit[], days: number): SmileFit | undefined {
  if (fits.length === 0) return undefined
  const t = days / 365
  const sorted = [...fits].sort((a, b) => a.years - b.years)
  const lo = [...sorted].reverse().find((f) => f.years <= t)
  const hi = sorted.find((f) => f.years >= t)
  if (lo && hi && lo !== hi) {
    const w = (t - lo.years) / (hi.years - lo.years)
    const variance = (1 - w) * lo.atm * lo.atm * lo.years + w * hi.atm * hi.atm * hi.years
    return {
      years: t,
      atm: Math.sqrt(variance / t),
      rr25: (1 - w) * lo.rr25 + w * hi.rr25,
      bf25: (1 - w) * lo.bf25 + w * hi.bf25,
    }
  }
  const near = lo ?? hi!
  // Only extrapolate a short way past the listed tenors.
  return near.years / t > 0.5 && near.years / t < 2 ? { ...near, years: t } : undefined
}

/** Daily 7d/30d surface summaries from a tape's mark-implied vols. */
export function surfaceFromMarks(points: MarkPoint[]): SurfacePoint[] {
  const byDay = groupBy(points, (p) => p.day)
  const out: SurfacePoint[] = []
  for (const [day, pts] of byDay) {
    const fits = [...groupBy(pts, (p) => String(p.expiry)).values()].flatMap((g) => fitSmile(g) ?? [])
    const f7 = atTenor(fits, 7)
    const f30 = atTenor(fits, 30)
    if (!f7 && !f30) continue
    out.push({ d: day, atm7: f7?.atm, atm30: f30?.atm, rr25: f30?.rr25, bf25: f30?.bf25, n: pts.length, source: 'tape' })
  }
  return out.sort((a, b) => a.d.localeCompare(b.d))
}

/** Black-76 vega per 1 vol point. */
function vegaPerPoint(forward: number, strike: number, years: number, vol: number): number {
  const sd = vol * Math.sqrt(years)
  const d1 = (Math.log(forward / strike) + (sd * sd) / 2) / sd
  return (forward * Math.exp((-d1 * d1) / 2) * Math.sqrt(years)) / Math.sqrt(2 * Math.PI) / 100
}

/** Daily taker flow from tape rows (each trade appears once per side; keep the taker). */
export function flowFromTrades(rows: Trade[]): FlowPoint[] {
  const taker = new Map<string, Trade>()
  for (const r of rows) {
    const seen = taker.get(r.trade_id)
    if (!seen || (seen.liquidity_role !== 'taker' && r.liquidity_role === 'taker')) taker.set(r.trade_id, r)
  }
  const byDay = new Map<string, FlowPoint>()
  for (const r of taker.values()) {
    const o = parseOptionName(r.instrument_name)
    if (!o) continue
    const d = dayKey(r.timestamp)
    const row = byDay.get(d) ?? { d, trades: 0, netPremium: 0, callPremium: 0, putPremium: 0, netVega: 0, notional: 0 }
    const sign = r.direction === 'buy' ? 1 : -1
    const premium = r.trade_price * r.trade_amount
    row.trades++
    row.netPremium += sign * premium
    if (o.type === 'C') row.callPremium += premium
    else row.putPremium += premium
    row.notional += r.trade_amount * r.index_price
    const years = (o.expiry * 1000 - r.timestamp) / YEAR_MS
    const iv = years > 0 ? impliedVol(o.type, r.index_price, o.strike, years, 1, r.mark_price) : undefined
    if (iv !== undefined) row.netVega += sign * vegaPerPoint(r.index_price, o.strike, years, iv) * r.trade_amount
    byDay.set(d, row)
  }
  return [...byDay.values()].sort((a, b) => a.d.localeCompare(b.d))
}

/** Today's exact surface summary from Derive's live SVI fits. */
export function surfaceFromSvi(svis: SviParams[], nowMs: number): SurfacePoint | undefined {
  const fits: SmileFit[] = svis
    .filter((s) => s.expiry * 1000 > nowMs + DAY_MS / 2 && s.refTau > 0)
    .map((s) => {
      const atm = sviVol(s, s.fwd)
      const k25 = K25 * atm * Math.sqrt(s.refTau)
      const put = sviVol(s, s.fwd * Math.exp(-k25))
      const call = sviVol(s, s.fwd * Math.exp(k25))
      return { years: s.refTau, atm, rr25: (put - call) * 100, bf25: ((put + call) / 2 - atm) * 100 }
    })
  const f7 = atTenor(fits, 7)
  const f30 = atTenor(fits, 30)
  if (!f7 && !f30) return undefined
  return { d: dayKey(nowMs), atm7: f7?.atm, atm30: f30?.atm, rr25: f30?.rr25, bf25: f30?.bf25, n: fits.length, source: 'svi' }
}

/** Merge surface series by day; an SVI point beats a tape reconstruction for the same day. */
export function mergeSurface(a: SurfacePoint[], b: SurfacePoint[]): SurfacePoint[] {
  const m = new Map(a.map((p) => [p.d, p]))
  for (const p of b) {
    const cur = m.get(p.d)
    if (!cur || p.source === 'svi' || cur.source !== 'svi') m.set(p.d, p)
  }
  return [...m.values()].sort((x, y) => x.d.localeCompare(y.d))
}

export function mergeByDay<T extends { d: string }>(a: T[], b: T[]): T[] {
  const m = new Map(a.map((p) => [p.d, p]))
  for (const p of b) m.set(p.d, p)
  return [...m.values()].sort((x, y) => x.d.localeCompare(y.d))
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
}

function groupBy<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const x of xs) {
    const k = key(x)
    const g = m.get(k)
    if (g) g.push(x)
    else m.set(k, [x])
  }
  return m
}

/** Solve a 3×3 linear system by Gaussian elimination with partial pivoting. */
function solve3(m: number[][], v: number[]): [number, number, number] | undefined {
  const a = m.map((row, i) => [...row, v[i]!])
  for (let col = 0; col < 3; col++) {
    let piv = col
    for (let r = col + 1; r < 3; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[piv]![col]!)) piv = r
    if (Math.abs(a[piv]![col]!) < 1e-14) return undefined
    ;[a[col], a[piv]] = [a[piv]!, a[col]!]
    for (let r = 0; r < 3; r++) {
      if (r === col) continue
      const f = a[r]![col]! / a[col]![col]!
      for (let c = col; c < 4; c++) a[r]![c]! -= f * a[col]![c]!
    }
  }
  return [a[0]![3]! / a[0]![0]!, a[1]![3]! / a[1]![1]!, a[2]![3]! / a[2]![2]!]
}
