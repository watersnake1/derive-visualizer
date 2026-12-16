import type { AssetSignals } from './signals'
import { finish, makeLeg, pickExpiry, type AssetContext, type Check, type DirectionalBook, type Proposal } from './sleeves'
import type { OptionPoint, OptionType } from './types'

/**
 * Directional books for the vaults. Each asset is in a BULL or BEAR regime (trend with hysteresis).
 *
 *  - BULL: a call spread chosen to pay 5–10× on the smallest (vol-scaled) rally that does it, plus a
 *    small far-out-of-the-money put spread as a crash hedge.
 *  - BEAR: a put spread paying 5–10× on a large (~1.5σ) fall, plus a small call spread so a big
 *    rally still returns something.
 *
 * Moves are measured in σ√T units (σ = the expiry's ATM implied vol), so "large" means about −30%
 * for BTC but about −8 to −12% for the S&P 500. Each asset gets an equal share of a monthly premium
 * budget; the most a cycle can lose is that premium. The market-neutral signals only time entries.
 */

export type Regime = DirectionalBook

export const DIRECTIONAL = {
  /** Premium per monthly cycle across the vault, % of NAV (split equally across assets). */
  budgetPct: 5,
  /** Share of an asset's budget in the core spread; the rest buys the hedge or kicker. */
  coreShare: 0.8,
  tenorDays: 35,
  /** Research only (experiments.md #5, rejected; the live cycle uses tenorDays): bull books' tenor, 0 = tenorDays. */
  bullTenorDays: 0,
  minTenorDays: 21,
  maxTenorDays: 50,
  /** Core spread payoff multiple (width ÷ cost at the touch). */
  minMultiple: 5,
  maxMultiple: 10,
  /** BULL core: full payoff after at most this rally, in σ√T. */
  bullMaxMove: 1.5,
  /** BEAR core: full payoff after a fall of about this size, in σ√T (allowed range below). */
  bearMove: 1.5,
  bearMinMove: 1,
  bearMaxMove: 2.25,
  /** Side spreads (bull hedge, bear kicker): target full-payoff move, σ√T. */
  hedgeMove: 2,
  kickerMove: 1.5,
  /** Close early once the book is worth this share of its maximum payoff (both spreads can't pay at once). */
  takeProfitShare: 0.8,
  /** One entry per asset per this many days: keeps spend within the monthly budget. */
  cooldownDays: 28,
  /**
   * Research only (experiments.md #5, rejected; the live cycle holds one book per asset): open books per
   * asset at once. Above 1 it is a ladder, and each entry spends budget × cooldown ÷ 28 days.
   */
  maxBooks: 1,
  /** Entry timing from the vol signals: if VRP z ≥ richZ, wait up to maxWaitDays, then enter at richSize. */
  richZ: 1,
  maxWaitDays: 7,
  richSize: 0.5,
  /** Research only (experiments.md #4, rejected): when VRP z ≤ cheapZ, enter at cheapSize (1 = off). */
  cheapZ: -1,
  cheapSize: 1,
  /** Regime: 20-day return and price vs its 50-day average must agree to switch. */
  fastDays: 20,
  slowDays: 50,
  /**
   * Research only (the live cycle always holds to expiry): on a regime flip, 0 = hold the book to
   * expiry; 1 = sell it and buy the new direction at once; 2 = sell it and wait out the cooldown.
   * Both 1 and 2 were rejected in research/experiments.md #3.
   */
  flipExit: 0,
}
export type DirectionalParams = { -readonly [K in keyof typeof DIRECTIONAL]: number }

// ── regime ──────────────────────────────────────────────────────────────────

export interface TrendState {
  /** 20-day log return > 0 */
  up: boolean
  /** close above its 50-day simple average */
  above: boolean
}

/** Needs fastDays + 1 closes; until slowDays exist, the average uses what there is (new listings). */
export function trendState(closes: number[], p: Pick<DirectionalParams, 'fastDays' | 'slowDays'> = DIRECTIONAL): TrendState | undefined {
  if (closes.length < p.fastDays + 1) return undefined
  const last = closes[closes.length - 1]!
  const n = Math.min(p.slowDays, closes.length)
  const sma = closes.slice(-n).reduce((a, b) => a + b, 0) / n
  return { up: last > closes[closes.length - 1 - p.fastDays]!, above: last > sma }
}

/** BULL when both trend measures are up, BEAR when both are down, otherwise keep the previous regime. */
export function regimeFor(t: TrendState | undefined, prev: Regime | undefined): Regime | undefined {
  if (!t) return prev
  if (t.up && t.above) return 'bull'
  if (!t.up && !t.above) return 'bear'
  return prev ?? (t.above ? 'bull' : 'bear')
}

// ── spread selection ────────────────────────────────────────────────────────

/** A strike that can be bought at `buy` and sold at `sell` (per unit of underlying). */
export interface Strike {
  strike: number
  buy: number
  sell: number
}

export interface SpreadPick {
  long: number
  short: number
  cost: number
  width: number
  multiple: number
  /** Move to full payoff, in σ√T (positive = up). */
  move: number
  onTarget: boolean
}

interface SpreadSpec {
  dir: 'up' | 'down'
  /** Allowed full-payoff move, σ√T (magnitudes). */
  minMove: number
  maxMove: number
  /** Preferred move; undefined = the smallest that qualifies. */
  target?: number
  minMultiple: number
  maxMultiple: number
}

/**
 * Choose a vertical spread from priced strikes: long the nearer strike, short the farther one, in the
 * direction of the bet. Qualifying spreads have a full-payoff move within [minMove, maxMove] and a
 * payoff multiple within range; among them the move closest to `target` wins (the smallest move when
 * there is no target), then the higher multiple. If none qualifies, the best multiple within the move
 * range is returned and flagged off-target.
 */
export function pickSpread(strikes: Strike[], spot: number, u: number, spec: SpreadSpec): SpreadPick | undefined {
  const sorted = [...strikes].filter((s) => s.buy > 0 && s.sell > 0).sort((a, b) => a.strike - b.strike)
  const out: SpreadPick[] = []
  for (const l of sorted)
    for (const s of sorted) {
      const ok = spec.dir === 'up' ? l.strike >= spot * 0.98 && s.strike > l.strike : l.strike <= spot * 1.02 && s.strike < l.strike
      if (!ok) continue
      const cost = l.buy - s.sell
      const width = Math.abs(s.strike - l.strike)
      if (!(cost > 0) || cost >= width) continue
      const move = Math.log(s.strike / spot) / u
      const mag = Math.abs(move)
      if (mag < spec.minMove || mag > spec.maxMove) continue
      const multiple = width / cost
      out.push({ long: l.strike, short: s.strike, cost, width, multiple, move, onTarget: multiple >= spec.minMultiple && multiple <= spec.maxMultiple })
    }
  if (!out.length) return undefined
  const score = (x: SpreadPick) => (spec.target === undefined ? Math.abs(x.move) : Math.abs(Math.abs(x.move) - spec.target))
  const on = out.filter((x) => x.onTarget).sort((a, b) => score(a) - score(b) || b.multiple - a.multiple)
  if (on.length) return on[0]
  return out.filter((x) => x.multiple <= spec.maxMultiple).sort((a, b) => b.multiple - a.multiple)[0]
}

export function coreSpec(book: Regime, p: DirectionalParams = DIRECTIONAL): SpreadSpec {
  return book === 'bull'
    ? { dir: 'up', minMove: 0, maxMove: p.bullMaxMove, minMultiple: p.minMultiple, maxMultiple: p.maxMultiple }
    : { dir: 'down', minMove: p.bearMinMove, maxMove: p.bearMaxMove, target: p.bearMove, minMultiple: p.minMultiple, maxMultiple: p.maxMultiple }
}

/** The side spread: a bull book's crash hedge, a bear book's rally kicker. Cheap, so no multiple cap. */
export function sideSpec(book: Regime, p: DirectionalParams = DIRECTIONAL): SpreadSpec {
  return book === 'bull'
    ? { dir: 'down', minMove: p.hedgeMove - 0.75, maxMove: p.hedgeMove + 0.75, target: p.hedgeMove, minMultiple: 3, maxMultiple: 50 }
    : { dir: 'up', minMove: p.kickerMove - 0.5, maxMove: p.kickerMove + 0.75, target: p.kickerMove, minMultiple: 3, maxMultiple: 50 }
}

/** Contracts of the side spread per contract of the core, so premium splits coreShare : (1 − coreShare). */
export const sideRatio = (core: SpreadPick, side: SpreadPick, p: DirectionalParams = DIRECTIONAL) => ((1 - p.coreShare) / p.coreShare) * (core.cost / side.cost)

/**
 * Most a two-spread book can be worth at expiry: the larger of the two spreads' width × contracts
 * (the core and the side spread point in opposite directions, so only one can pay).
 */
export function bookMaxValue(legs: { name: string; side: 'buy' | 'sell'; qty: number }[], strikeOf: (name: string) => { strike: number; type: OptionType } | null): number {
  let best = 0
  for (const type of ['C', 'P'] as const) {
    const ls = legs.flatMap((l) => {
      const o = strikeOf(l.name)
      return o && o.type === type ? [{ ...o, side: l.side, qty: l.qty }] : []
    })
    const long = ls.find((l) => l.side === 'buy')
    const short = ls.find((l) => l.side === 'sell')
    if (long && short) best = Math.max(best, Math.abs(long.strike - short.strike) * Math.min(long.qty, short.qty))
  }
  return best
}

// ── live proposal ───────────────────────────────────────────────────────────

const coreType = (b: Regime): OptionType => (b === 'bull' ? 'C' : 'P')
const sideType = (b: Regime): OptionType => (b === 'bull' ? 'P' : 'C')

function strikesOf(points: OptionPoint[]): Strike[] {
  return points.map((p) => ({ strike: p.strike, buy: p.ask > 0 ? p.ask : 0, sell: p.bid > 0 ? p.bid : 0 }))
}

function atmIv(points: OptionPoint[]): number | undefined {
  const f = points[0]?.forward
  if (!f) return undefined
  return [...points].sort((a, b) => Math.abs(a.strike - f) - Math.abs(b.strike - f))[0]?.markIv
}

/**
 * The asset's book for its regime, on the live chain at touch prices, sized to `budgetUsd` of premium.
 * Triggered when both spreads exist and the core pays within the target multiple.
 */
export function directionalProposal(ctx: AssetContext, book: Regime, budgetUsd: number, nowSec: number, p: DirectionalParams = DIRECTIONAL): Proposal | undefined {
  const { signals: s, chain, svis } = ctx
  const expiry = pickExpiry(chain, p.tenorDays, p.minTenorDays, p.maxTenorDays)
  if (!expiry) return undefined
  const atExpiry = chain.filter((x) => x.expiry === expiry)
  const iv = atmIv(atExpiry)
  if (!iv) return undefined
  const spot = atExpiry[0]!.index
  const years = atExpiry[0]!.tYears
  const u = iv * Math.sqrt(years)
  const core = pickSpread(strikesOf(atExpiry.filter((x) => x.type === coreType(book))), spot, u, coreSpec(book, p))
  const side = pickSpread(strikesOf(atExpiry.filter((x) => x.type === sideType(book))), spot, u, sideSpec(book, p))
  if (!core || !side) return undefined
  const point = (type: OptionType, k: number) => atExpiry.find((x) => x.type === type && x.strike === k)!
  const ratio = sideRatio(core, side, p)
  const legs = [
    makeLeg(s.asset, point(coreType(book), core.long), 'buy', 1, svis),
    makeLeg(s.asset, point(coreType(book), core.short), 'sell', 1, svis),
    makeLeg(s.asset, point(sideType(book), side.long), 'buy', Number(ratio.toPrecision(3)), svis),
    makeLeg(s.asset, point(sideType(book), side.short), 'sell', Number(ratio.toPrecision(3)), svis),
  ]
  const pct = (m: number) => `${m >= 0 ? '+' : ''}${((Math.exp(m * u) - 1) * 100).toFixed(0)}%`
  const checks: Check[] = [
    { label: `${book} regime`, ok: true, detail: book === 'bull' ? '20-day return up and price above its 50-day average' : '20-day return down and price below its 50-day average' },
    {
      label: `core pays ${p.minMultiple}–${p.maxMultiple}×`,
      ok: core.onTarget,
      detail: `${core.long}/${core.short} ${coreType(book) === 'C' ? 'call' : 'put'} spread pays ${core.multiple.toFixed(1)}× at ${pct(core.move)} (${Math.abs(core.move).toFixed(2)}σ in ${Math.round(years * 365)}d)`,
    },
    timingCheck(s, p),
  ]
  const title = `${s.asset} ${book}: ${core.long}/${core.short}${coreType(book)} (${core.multiple.toFixed(1)}×) + ${side.long}/${side.short}${sideType(book)} ${book === 'bull' ? 'hedge' : 'kicker'}`
  return finish(
    {
      id: `${book}:${s.asset}`,
      sleeve: book,
      assets: [s.asset],
      title,
      triggered: core.onTarget,
      checks,
      legs,
      exits: [`hold to expiry`, `take profit once worth ${p.takeProfitShare * 100}% of the maximum payoff`],
      notes: [
        `${Math.round(p.coreShare * 100)}% of the premium in the core spread, ${Math.round((1 - p.coreShare) * 100)}% in the ${book === 'bull' ? 'crash hedge' : 'rally kicker'} (${side.multiple.toFixed(1)}× at ${pct(side.move)})`,
        `moves are vol-scaled: σ√T = ${(u * 100).toFixed(1)}% at ${(iv * 100).toFixed(0)}% implied`,
      ],
      metrics: { multiple: core.multiple, coreMoveSigma: core.move, coreMovePct: (Math.exp(core.move * u) - 1) * 100, sideMultiple: side.multiple, sideMovePct: (Math.exp(side.move * u) - 1) * 100, iv, vrpZ: s.vrp.z ?? NaN },
    },
    { capital: budgetUsd, riskPct: 100, premiumPct: 100 },
    nowSec,
    'premium',
  )
}

export function timingCheck(s: AssetSignals, p: DirectionalParams = DIRECTIONAL): Check {
  const z = s.vrp.z
  return {
    label: 'options not rich',
    ok: z === undefined || z < p.richZ,
    detail: `VRP z ${z === undefined ? '–' : z.toFixed(2)} (< ${p.richZ}); when rich, wait up to ${p.maxWaitDays} days, then ${p.richSize > 0 ? `buy at ${p.richSize * 100}% size` : 'skip this cycle'}`,
  }
}
