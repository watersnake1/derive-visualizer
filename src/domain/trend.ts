import { black76, intrinsic } from './black76'
import { feePerContract } from './fees'
import type { OptionPoint, OptionType } from './types'

/**
 * The trend strategies behind the four vaults. BTC and ETH, half the NAV each, follow one daily trend
 * signal per asset. Each strategy comes in a long (bull) and a short (bear) version:
 *
 *  - Perps: 1.5× long while the asset trends up (BULL_PERPS), or 1.5× short while it trends down
 *    (BEAR_PERPS); flat (all USDC) otherwise.
 *  - Options: at-the-money options on 2× the asset's NAV share, ~60 days out: calls while it trends
 *    up (BULL_OPTIONS) or puts while it trends down (BEAR_OPTIONS). Rolled at expiry, sold when the
 *    trend turns; flat otherwise.
 *
 * The signal uses daily closes only and is evaluated once a day on the last completed close; the
 * position it sets is held until the next one. research/experiments.md #7 has the research.
 */

export type Regime = 'bull' | 'bear'

export const SIGNAL = {
  /** The 20-day return and the price against its 50-day average must agree to switch regime. */
  fastDays: 20,
  slowDays: 50,
}

export const PERPS = {
  /** Exposure per unit of the asset's NAV share while the trend is the vault's way (long or short). */
  exposure: 1.5,
}

export const OPTIONS = {
  /** Options per unit of the asset's NAV share, in notional (2 = options on twice the share). */
  perNav: 2,
  /** Strike ÷ forward at purchase (1 = at the money). */
  moneyness: 1,
  tenorDays: 60,
  /** Listed expiries accepted live: the one closest to tenorDays inside this window. */
  minTenorDays: 45,
  maxTenorDays: 75,
}

/** Each asset's share of NAV. */
export const WEIGHTS: Readonly<Record<string, number>> = { BTC: 0.5, ETH: 0.5 }

export type StrategyKind = 'perps' | 'options'

/** long: invested while the trend is up (calls, long perps); short: while it is down (puts, short perps). */
export type Side = 'long' | 'short'

/** The regime a side is invested in. */
export const activeRegime = (side: Side): Regime => (side === 'long' ? 'bull' : 'bear')

/** The option type a side buys. */
export const optionType = (side: Side): OptionType => (side === 'long' ? 'C' : 'P')

// ── signal ──────────────────────────────────────────────────────────────────

export interface TrendState {
  /** Close above the close fastDays earlier. */
  up: boolean
  /** Close above its slowDays simple average. */
  above: boolean
}

/** Needs fastDays + 1 closes; until slowDays exist, the average uses what there is. */
export function trendState(closes: readonly number[], p = SIGNAL): TrendState | undefined {
  if (closes.length < p.fastDays + 1) return undefined
  const last = closes[closes.length - 1]!
  const n = Math.min(p.slowDays, closes.length)
  const sma = closes.slice(-n).reduce((a, b) => a + b, 0) / n
  return { up: last > closes[closes.length - 1 - p.fastDays]!, above: last > sma }
}

/** BULL when both measures are up, BEAR when both are down, otherwise keep the previous regime. */
export function regimeFor(t: TrendState | undefined, prev: Regime | undefined): Regime | undefined {
  if (!t) return prev
  if (t.up && t.above) return 'bull'
  if (!t.up && !t.above) return 'bear'
  return prev ?? (t.above ? 'bull' : 'bear')
}

/** The regime after the last close, replaying the hysteresis over the whole series. */
export function regimeAt(closes: readonly number[], p = SIGNAL): Regime | undefined {
  let r: Regime | undefined
  for (let i = p.fastDays; i < closes.length; i++) r = regimeFor(trendState(closes.slice(Math.max(0, i - p.slowDays), i + 1), p), r)
  return r
}

/** The plain-language numbers behind the regime. */
export function signalDetail(closes: readonly number[], p = SIGNAL) {
  const last = closes.at(-1)
  if (last === undefined || closes.length < p.fastDays + 1) return undefined
  const n = Math.min(p.slowDays, closes.length)
  const sma = closes.slice(-n).reduce((a, b) => a + b, 0) / n
  return { close: last, fastReturn: last / closes[closes.length - 1 - p.fastDays]! - 1, sma, vsSma: last / sma - 1 }
}

// ── live targets ──────────────────────────────────────────────────────────────

/** Perp contracts (signed) for an asset: ± exposure × NAV share ÷ index while the trend is the side's way, else 0. */
export const perpTarget = (regime: Regime | undefined, navUsd: number, weight: number, index: number, side: Side = 'long', p = PERPS) =>
  regime === activeRegime(side) ? ((side === 'long' ? 1 : -1) * p.exposure * navUsd * weight) / index : 0

/** Options to hold for an asset: perNav × NAV share ÷ index. */
export const optionQty = (navUsd: number, weight: number, index: number, p = OPTIONS) => (p.perNav * navUsd * weight) / index

/** The listed option to buy: expiry closest to tenorDays inside the window, strike closest to moneyness × forward. */
export function pickOption(chain: readonly OptionPoint[], nowSec: number, type: OptionType, p = OPTIONS): OptionPoint | undefined {
  const calls = chain.filter((o) => o.type === type && o.ask > 0)
  const days = (o: OptionPoint) => (o.expiry - nowSec) / 86_400
  const expiries = [...new Set(calls.map((o) => o.expiry))].filter((e) => {
    const d = (e - nowSec) / 86_400
    return d >= p.minTenorDays && d <= p.maxTenorDays
  })
  if (!expiries.length) return undefined
  const expiry = expiries.sort((a, b) => Math.abs((a - nowSec) / 86_400 - p.tenorDays) - Math.abs((b - nowSec) / 86_400 - p.tenorDays))[0]!
  const atExpiry = calls.filter((o) => o.expiry === expiry && days(o) > 0)
  const target = (atExpiry[0]?.forward ?? atExpiry[0]?.index ?? 0) * p.moneyness
  return atExpiry.sort((a, b) => Math.abs(a.strike - target) - Math.abs(b.strike - target))[0]
}

// ── backtest ──────────────────────────────────────────────────────────────────

/** Daily series for one asset, aligned by date (Deribit history: public/data/trend). */
export interface Series {
  asset: string
  dates: string[]
  close: number[]
  /** That day's perp funding, as a fraction of notional (positive = longs pay). */
  funding: number[]
  /** Deribit DVOL (vol points); NaN before it exists. */
  dvol: number[]
}

export const COSTS = {
  /** Per unit of perp notional traded: 0.03% taker fee plus spread. */
  perpTrade: 0.0005,
  /** Option buys pay this many vol points over the model, sells receive this many under. */
  optionVolPts: 1,
  /** Derive's ATM 30-day vol ÷ DVOL, Jun–Dec 2026: median 0.94 (p10–p90 0.90–0.97). */
  atmPerDvol: 0.94,
}

export interface BacktestEvent {
  date: string
  asset: string
  what: string
}

export interface BacktestResult {
  dates: string[]
  /** NAV, 1 at the first date. */
  nav: number[]
  events: BacktestEvent[]
}

/** First index at which every series has a vol (options need DVOL) and the signal has warmed up. */
export function backtestStart(series: readonly Series[], kind: StrategyKind | 'spot', p = SIGNAL): number {
  const warm = p.slowDays
  if (kind !== 'options') return warm
  const n = series[0]!.dates.length
  for (let i = warm; i < n; i++) if (series.every((s) => Number.isFinite(s.dvol[i]))) return i
  return n
}

/**
 * Daily close-to-close simulation. The position for day i → i+1 is set at close i from closes up to
 * i (no look-ahead); NAV compounds. Perps pay COSTS.perpTrade on notional traded and the next day's
 * funding. Calls are priced with Black-76 at DVOL × atmPerDvol (flat term, no skew), ± optionVolPts,
 * plus Derive fees; they settle at intrinsic on expiry and are rolled if the trend is still up.
 * `kind: 'spot'` is the benchmark: 1× each asset, rebalanced daily to its weight, no costs.
 */
export function backtest(series: readonly Series[], kind: StrategyKind | 'spot', from?: number, opts: { side?: Side; signal?: typeof SIGNAL; perps?: typeof PERPS; options?: typeof OPTIONS; weights?: Record<string, number> } = {}): BacktestResult {
  const side = opts.side ?? 'long'
  const type = optionType(side)
  const sig = opts.signal ?? SIGNAL
  const pp = opts.perps ?? PERPS
  const op = opts.options ?? OPTIONS
  const weights = opts.weights ?? WEIGHTS
  const n = Math.min(...series.map((s) => s.dates.length))
  const start = from ?? backtestStart(series, kind, sig)
  const regime: (Regime | undefined)[] = series.map(() => undefined)
  // warm the hysteresis up to the start
  series.forEach((s, a) => {
    for (let i = sig.fastDays; i < start; i++) regime[a] = regimeFor(trendState(s.close.slice(Math.max(0, i - sig.slowDays), i + 1), sig), regime[a])
  })
  const vol = (a: number, i: number) => (series[a]!.dvol[i]! / 100) * COSTS.atmPerDvol
  const optPx = (S: number, K: number, days: number, v: number) => black76(type, S, K, days / 365, Math.max(0.05, v), 1)

  let cash = 1
  const perp = series.map(() => 0)
  const held: ({ qty: number; K: number; exp: number } | undefined)[] = series.map(() => undefined)
  const navs = [1]
  const events: BacktestEvent[] = []
  for (let i = start; i < n - 1; i++) {
    const nav = navs.at(-1)!
    series.forEach((s, a) => {
      const w = weights[s.asset] ?? 0
      const S = s.close[i]!
      const r = s.close[i + 1]! / S - 1
      if (kind === 'spot') {
        cash += w * nav * r
        return
      }
      const prev = regime[a]
      regime[a] = regimeFor(trendState(s.close.slice(Math.max(0, i - sig.slowDays), i + 1), sig), prev)
      const on = regime[a] === activeRegime(side)
      if (prev !== regime[a]) events.push({ date: s.dates[i]!, asset: s.asset, what: `trend turns ${regime[a] === 'bull' ? 'up' : 'down'}` })
      if (kind === 'perps') {
        const target = on ? (side === 'long' ? 1 : -1) * pp.exposure * w * nav : 0
        cash -= Math.abs(target - perp[a]!) * COSTS.perpTrade
        perp[a] = target
        cash += target * r - target * s.funding[i + 1]! // shorts receive positive funding
        return
      }
      const pos = held[a]
      const pts = COSTS.optionVolPts / 100
      const name = type === 'C' ? 'calls' : 'puts'
      if (pos && i >= pos.exp) {
        cash += pos.qty * intrinsic(type, S, pos.K)
        held[a] = undefined
        events.push({ date: s.dates[i]!, asset: s.asset, what: `${name} expire ${intrinsic(type, S, pos.K) > 0 ? 'in' : 'out of'} the money` })
      } else if (pos && !on) {
        const px = optPx(S, pos.K, pos.exp - i, vol(a, i) - pts)
        cash += pos.qty * (px - feePerContract(S, px))
        held[a] = undefined
        events.push({ date: s.dates[i]!, asset: s.asset, what: `${name} sold` })
      }
      if (on && !held[a]) {
        const qty = (op.perNav * w * nav) / S
        const K = op.moneyness * S
        const px = optPx(S, K, op.tenorDays, vol(a, i) + pts)
        cash -= qty * (px + feePerContract(S, px))
        held[a] = { qty, K, exp: i + op.tenorDays }
        events.push({ date: s.dates[i]!, asset: s.asset, what: `${name} bought: ${(((qty * px) / nav) * 100).toFixed(1)}% of NAV` })
      }
    })
    const value = held.reduce((acc, h, a) => acc + (h ? h.qty * optPx(series[a]!.close[i + 1]!, h.K, h.exp - i - 1, vol(a, i + 1)) : 0), 0)
    navs.push(cash + value)
  }
  return { dates: series[0]!.dates.slice(start, n), nav: navs, events }
}

// ── summaries ─────────────────────────────────────────────────────────────────

export function maxDrawdown(nav: readonly number[]): number {
  let peak = nav[0] ?? 1
  let dd = 0
  for (const v of nav) dd = Math.min(dd, v / (peak = Math.max(peak, v)) - 1)
  return dd
}

/** Return per calendar year (partial years at either end included). */
export function yearlyReturns(r: BacktestResult): { year: string; ret: number }[] {
  const out: { year: string; ret: number }[] = []
  let from = 0
  for (let j = 1; j <= r.dates.length; j++) {
    if (j === r.dates.length || r.dates[j]!.slice(0, 4) !== r.dates[from]!.slice(0, 4)) {
      const to = Math.min(j, r.nav.length - 1)
      out.push({ year: r.dates[from]!.slice(0, 4), ret: r.nav[to]! / r.nav[from]! - 1 })
      from = j
    }
  }
  return out
}

export interface WindowGroup {
  windows: number
  /** Share of windows where the strategy beat the benchmark. */
  beatShare: number
  /** Median strategy return minus benchmark return. */
  medianExcess: number
  /** Share of windows where the strategy made money, and its median return. */
  positiveShare: number
  medianReturn: number
}

export interface WindowStats {
  days: number
  up: WindowGroup
  down: WindowGroup
  sideways: WindowGroup
}

const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : NaN)

/**
 * Rolling windows (weekly steps) classified by the benchmark: uptrend if it rose more than 20%,
 * downtrend if it fell more than 20%. How often, and by how much, the strategy beat it in each.
 * Both results must cover the same dates.
 */
export function windowStats(strategy: BacktestResult, benchmark: BacktestResult, days: number, threshold = 0.2): WindowStats {
  const ret = (nav: readonly number[], s: number) => nav[s + days]! / nav[s]! - 1
  const groups = { up: [] as [number, number][], down: [] as [number, number][], sideways: [] as [number, number][] }
  for (let s = 0; s + days < benchmark.nav.length; s += 7) {
    const b = ret(benchmark.nav, s)
    groups[b > threshold ? 'up' : b < -threshold ? 'down' : 'sideways'].push([ret(strategy.nav, s), b])
  }
  const stat = (xs: [number, number][]): WindowGroup => ({
    windows: xs.length,
    beatShare: xs.length ? xs.filter(([r, b]) => r > b).length / xs.length : NaN,
    medianExcess: median(xs.map(([r, b]) => r - b)),
    positiveShare: xs.length ? xs.filter(([r]) => r > 0).length / xs.length : NaN,
    medianReturn: median(xs.map(([r]) => r)),
  })
  return { days, up: stat(groups.up), down: stat(groups.down), sideways: stat(groups.sideways) }
}

/** public/data/trend/<ASSET>.json → Series (DVOL is null before it exists). */
export function parseSeries(json: { asset: string; dates: string[]; close: number[]; funding: number[]; dvol: (number | null)[] }): Series {
  return { asset: json.asset, dates: json.dates, close: json.close, funding: json.funding, dvol: json.dvol.map((v) => (v === null ? NaN : v)) }
}

/** Series cut to dates up to and including `end`. */
export const seriesUntil = (s: Series, end: string): Series => {
  const n = s.dates.filter((d) => d <= end).length
  return { ...s, dates: s.dates.slice(0, n), close: s.close.slice(0, n), funding: s.funding.slice(0, n), dvol: s.dvol.slice(0, n) }
}

/** The regime after each close (undefined until the signal has enough data). */
export function regimeHistory(closes: readonly number[], p = SIGNAL): (Regime | undefined)[] {
  const out: (Regime | undefined)[] = []
  let r: Regime | undefined
  for (let i = 0; i < closes.length; i++) {
    if (i >= p.fastDays) r = regimeFor(trendState(closes.slice(Math.max(0, i - p.slowDays), i + 1), p), r)
    out.push(r)
  }
  return out
}
