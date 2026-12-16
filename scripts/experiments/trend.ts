/**
 * Experiment 7: a strategy that beats spot in trends.
 *
 * Goal: in an uptrend, return more than spot; in a downtrend, lose less than spot or make money.
 * That needs more than 1× exposure in uptrends and less than 1× in downtrends, from a trend signal
 * (perps), from convexity (calls), or both. Sideways markets are where any of them pays: wrong
 * signals and option decay. This measures all of it on BTC and ETH since March 2021.
 *
 * Data (public/data/trend, from `pnpm trend:data`): Deribit perpetual daily closes and funding
 * since 2020; DVOL since 2021-03-24, which sets the start of the test.
 *
 * Mechanics: 50/50 BTC/ETH; positions set at each close from closes up to that day and held to the
 * next close (no look-ahead); NAV compounds daily.
 *  - Perps: 0.05% of notional per trade; the day's actual funding, paid on longs, received on shorts.
 *  - Calls: priced off DVOL × 0.94 (Derive's ATM 30-day vol ÷ DVOL, Jun–Dec 2026: median 0.94,
 *    p10–p90 0.90–0.97), flat term structure, no skew. Buys pay +1 vol pt, sells get −1, plus
 *    Derive's fees. Rolled at expiry; with a signal, sold when it turns bear.
 *  - Idle USDC earns nothing. The benchmark is 1× spot, rebalanced daily, no costs.
 *
 * Scored on every rolling 90- and 180-day window (weekly steps), classified by the benchmark's
 * return: uptrend > +20%, downtrend < −20%, sideways otherwise. Also split 2021–2023 / 2024–2026,
 * because the vault's 20d/50d rule was designed on 2026 data.
 *
 *   pnpm tsx scripts/experiments/trend.ts
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { feePerContract } from '../../src/domain/fees'
import { black76 } from '../../src/domain/black76'
import { parseSeries, regimeFor, trendState, type Regime } from '../../src/domain/trend'

const TRADE_COST = 0.0005
const ATM_PER_DVOL = 0.94
const ASSETS = ['BTC', 'ETH'] as const
// public/data/trend (pnpm trend:data): aligned daily closes, funding and DVOL
const loaded = ASSETS.map((a) => parseSeries(JSON.parse(readFileSync(join(process.cwd(), 'public', 'data', 'trend', `${a}.json`), 'utf8'))))
const dates = loaded[0]!.dates
const n = dates.length
const closes = loaded.map((s) => s.close)
const funding = loaded.map((s) => s.funding)
const dvol = loaded.map((s) => s.dvol)
const START = dates.findIndex((_, i) => dvol.every((v) => Number.isFinite(v[i])))
const SPLIT = dates.indexOf('2024-01-01')

// ── signals: true = bull, from closes[0..i] ─────────────────────────────────
type Signal = (c: number[], i: number, state: { r?: Regime }) => boolean
const sma = (c: number[], i: number, k: number) => c.slice(i - k + 1, i + 1).reduce((a, b) => a + b, 0) / k
const SIGNALS: Record<string, Signal> = {
  'vault rule 20d/50d': (c, i, s) => (s.r = regimeFor(trendState(c.slice(Math.max(0, i - 50), i + 1)), s.r) ?? 'bear') === 'bull',
  'SMA 50 > SMA 200': (c, i) => sma(c, i, 50) > sma(c, i, 200),
  'price > SMA 100': (c, i) => c[i]! > sma(c, i, 100),
  '90-day momentum': (c, i) => c[i]! > c[i - 90]!,
}

// ── positions ────────────────────────────────────────────────────────────────
type Exposure = (bull: boolean) => number
interface Calls {
  /** Calls per unit of the asset's NAV share, in notional multiples. */
  k: number
  /** Strike ÷ spot at purchase. */
  m: number
  days: number
  /** Hold calls whatever the signal (pure convexity). */
  always?: boolean
}
interface Strategy {
  signal: string
  perp: Exposure
  calls?: Calls
}

const volAt = (a: number, i: number) => (dvol[a]![i]! / 100) * ATM_PER_DVOL
const callPx = (S: number, K: number, days: number, vol: number) => black76('C', S, K, days / 365, Math.max(0.05, vol), 1)

/** Daily NAV from START (1 at START); null = the 1× spot benchmark. */
function navPath(st: Strategy | null): number[] {
  let cash = 1 // perp P&L settles into cash daily
  const perp = ASSETS.map(() => 0) // notional, NAV units
  const held: ({ qty: number; K: number; exp: number } | undefined)[] = ASSETS.map(() => undefined)
  const states = ASSETS.map(() => ({}))
  const navs = [1]
  const w = 1 / ASSETS.length
  for (let i = START; i < n - 1; i++) {
    const nav = navs.at(-1)!
    for (let a = 0; a < ASSETS.length; a++) {
      const c = closes[a]!
      const S = c[i]!
      if (!st) {
        cash += w * nav * (c[i + 1]! / S - 1)
        continue
      }
      const bull = SIGNALS[st.signal]!(c, i, states[a]!)
      const target = st.perp(bull) * w * nav
      cash -= Math.abs(target - perp[a]!) * TRADE_COST
      perp[a] = target
      cash += target * (c[i + 1]! / S - 1) - target * funding[a]![i + 1]!
      if (!st.calls) continue
      const pos = held[a]
      const want = bull || !!st.calls.always
      if (pos && i >= pos.exp) {
        cash += pos.qty * Math.max(S - pos.K, 0)
        held[a] = undefined
      } else if (pos && !want) {
        const px = callPx(S, pos.K, pos.exp - i, volAt(a, i) - 0.01)
        cash += pos.qty * (px - feePerContract(S, px))
        held[a] = undefined
      }
      if (want && !held[a]) {
        const qty = (st.calls.k * w * nav) / S
        const K = st.calls.m * S
        const px = callPx(S, K, st.calls.days, volAt(a, i) + 0.01)
        cash -= qty * (px + feePerContract(S, px))
        held[a] = { qty, K, exp: i + st.calls.days }
      }
    }
    navs.push(cash + held.reduce((acc, h, a) => acc + (h ? h.qty * callPx(closes[a]![i + 1]!, h.K, h.exp - i - 1, volAt(a, i + 1)) : 0), 0))
  }
  return navs
}

const STRATEGIES: Record<string, Strategy> = {}
const EXPOSURES: Record<string, Exposure> = {
  'perp 1× / flat': (b) => (b ? 1 : 0),
  'perp 1.25× / flat': (b) => (b ? 1.25 : 0),
  'perp 1.5× / flat': (b) => (b ? 1.5 : 0),
  'perp 2× / flat': (b) => (b ? 2 : 0),
  'perp 1.5× / 0.5×': (b) => (b ? 1.5 : 0.5),
  'perp 1× / short 1×': (b) => (b ? 1 : -1),
}
for (const sn of Object.keys(SIGNALS)) for (const [en, e] of Object.entries(EXPOSURES)) STRATEGIES[`${sn} · ${en}`] = { signal: sn, perp: e }
const none: Exposure = () => 0
for (const sn of ['vault rule 20d/50d', 'price > SMA 100']) {
  STRATEGIES[`${sn} · calls 2× ATM 60d / flat`] = { signal: sn, perp: none, calls: { k: 2, m: 1, days: 60 } }
  STRATEGIES[`${sn} · perp 1× + calls 1× 110% 60d / flat`] = { signal: sn, perp: (b) => (b ? 1 : 0), calls: { k: 1, m: 1.1, days: 60 } }
  // blends: calls held always (in at the start of a rally), perps follow the signal
  STRATEGIES[`${sn} · always calls 1× ATM 90d + perp 1× in bull`] = { signal: sn, perp: (b) => (b ? 1 : 0), calls: { k: 1, m: 1, days: 90, always: true } }
  STRATEGIES[`${sn} · always calls 2× ATM 90d + perp short 0.5× in bear`] = { signal: sn, perp: (b) => (b ? 0 : -0.5), calls: { k: 2, m: 1, days: 90, always: true } }
  STRATEGIES[`${sn} · always calls 1.5× ATM 90d + perp 0.5× / short 0.5×`] = { signal: sn, perp: (b) => (b ? 0.5 : -0.5), calls: { k: 1.5, m: 1, days: 90, always: true } }
}
for (const [days, m] of [[60, 1], [90, 1], [180, 1], [90, 1.1]] as const)
  STRATEGIES[`no signal · always calls 2× ${m === 1 ? 'ATM' : `${Math.round(m * 100)}%`} ${days}d`] = { signal: 'price > SMA 100', perp: none, calls: { k: 2, m, days, always: true } }

// ── scoring ──────────────────────────────────────────────────────────────────
const pct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(0)}%`
const maxDD = (nav: number[]) => {
  let peak = nav[0]!
  let dd = 0
  for (const v of nav) dd = Math.min(dd, v / (peak = Math.max(peak, v)) - 1)
  return dd
}
const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : NaN)
type Kind = 'up' | 'down' | 'side'

const spot = navPath(null)
const years = (spot.length - 1) / 365
console.log(`Period ${dates[START]} → ${dates[n - 1]} (${years.toFixed(1)} years). 50/50 spot: ${pct(spot.at(-1)! - 1)}, max drawdown ${pct(maxDD(spot))}`)
console.log('Columns: uptrend windows (share where the strategy beats spot, median vs spot) | downtrend (beats spot, median vs spot, makes money) | sideways (median vs spot) | beats spot in up/down windows 2021–23 and 2024–26 | whole period, max drawdown\n')

// ── plain summary: $10k in each, calendar years, worst fall (--simple [--csv for weekly values]) ──
if (process.argv.includes('--simple')) {
  const SIMPLE: Record<string, Strategy | null> = {
    'Spot 50/50 (buy and hold)': null,
    'Trend, perps 1× (flat in downtrends)': STRATEGIES['vault rule 20d/50d · perp 1× / flat']!,
    'Trend, perps 1.5× (flat in downtrends)': STRATEGIES['vault rule 20d/50d · perp 1.5× / flat']!,
    'Trend, options: 2× calls (flat in downtrends)': STRATEGIES['vault rule 20d/50d · calls 2× ATM 60d / flat']!,
    'Options, no signal: always 2× calls': STRATEGIES['no signal · always calls 2× ATM 90d']!,
  }
  const navs = Object.fromEntries(Object.entries(SIMPLE).map(([k, st]) => [k, navPath(st)]))
  const at = (j: number) => dates[START + j]!
  if (process.argv.includes('--csv')) {
    console.log(['date', ...Object.keys(navs)].map((h) => `"${h}"`).join(','))
    for (let j = 0; j < spot.length; j += 7) console.log([at(j), ...Object.values(navs).map((v) => Math.round(v[j]! * 10_000))].join(','))
    process.exit(0)
  }
  const usd = (x: number) => `$${Math.round(x).toLocaleString('en-US')}`
  const yearsList = [...new Set(dates.slice(START).map((d) => d.slice(0, 4)))]
  const idx = (y: string) => dates.slice(START).findIndex((d) => d.slice(0, 4) === y)
  console.log(`$10,000 invested ${dates[START]}, value on ${dates[n - 1]}, and return by calendar year\n`)
  console.log(`${''.padEnd(46)} ${'value now'.padStart(10)} ${'worst fall'.padStart(11)} ${yearsList.map((y) => (y === yearsList[0] ? `${y} (Mar–)` : y === yearsList.at(-1) ? `${y} (–Dec 16)` : y).padStart(13)).join('')}`)
  for (const [k, v] of Object.entries(navs)) {
    const yr = yearsList.map((y, m) => {
      const a = idx(y)
      const b = m + 1 < yearsList.length ? idx(yearsList[m + 1]!) : v.length - 1
      return pct(v[b]! / v[a]! - 1).padStart(13)
    })
    console.log(`${k.padEnd(46)} ${usd(10_000 * v.at(-1)!).padStart(10)} ${pct(maxDD(v)).padStart(11)} ${yr.join('')}`)
  }
  process.exit(0)
}

const paths = Object.fromEntries(Object.entries(STRATEGIES).map(([k, st]) => [k, navPath(st)]))
for (const W of [90, 180]) {
  const starts = Array.from({ length: Math.floor((spot.length - 1 - W) / 7) + 1 }, (_, k) => k * 7)
  const ret = (nav: number[], s: number) => nav[s + W]! / nav[s]! - 1
  const kind = (s: number): Kind => (ret(spot, s) > 0.2 ? 'up' : ret(spot, s) < -0.2 ? 'down' : 'side')
  const half = (s: number) => (START + s + W <= SPLIT ? 1 : START + s >= SPLIT ? 2 : 0)
  const of = (k: Kind, h?: number) => starts.filter((s) => kind(s) === k && (h === undefined || half(s) === h))
  const med = (k: Kind) => pct(median(of(k).map((s) => ret(spot, s))))
  console.log(`${W}-day windows: ${of('up').length} uptrend, ${of('down').length} downtrend, ${of('side').length} sideways (spot median ${med('up')} / ${med('down')} / ${med('side')})`)
  for (const [name, nav] of Object.entries(paths)) {
    const beat = (ss: number[]) => ss.filter((s) => ret(nav, s) > ret(spot, s)).length / ss.length
    const ex = (k: Kind) => median(of(k).map((s) => ret(nav, s) - ret(spot, s)))
    const up = beat(of('up'))
    const dn = beat(of('down'))
    const pass = up >= 0.75 && dn >= 0.75 ? '✓' : ' '
    const halves = [1, 2].map((h) => `${pct(beat(of('up', h))).padStart(5)}/${pct(beat(of('down', h))).padEnd(5)}`).join('  ')
    console.log(
      `${pass} ${name.padEnd(62)} ${pct(up).padStart(5)} ${pct(ex('up')).padStart(5)} | ${pct(dn).padStart(5)} ${pct(ex('down')).padStart(5)} ${pct(of('down').filter((s) => ret(nav, s) > 0).length / of('down').length).padStart(5)} | ${pct(ex('side')).padStart(5)} | ${halves} | ${pct(nav.at(-1)! - 1).padStart(7)}, ${pct(maxDD(nav))}`,
    )
  }
  console.log()
}
