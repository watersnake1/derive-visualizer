import { black76 } from './black76'
import { linspace } from './grid'
import type { AssetSignals } from './signals'
import { modelGreeks, optionValueAt } from './strikePnl'
import { sviVol, type SviParams } from './svi'
import type { OptionPoint, OptionType } from './types'

/** The six strategy sleeves. The last is an overlay applied to every trade the others propose. */
export const SLEEVES = ['sellVol', 'buyConvexity', 'skew', 'calendar', 'relativeValue', 'execution'] as const
/** The vaults' directional books (src/domain/directional.ts). */
export const DIRECTIONAL_BOOKS = ['bull', 'bear'] as const
export type DirectionalBook = (typeof DIRECTIONAL_BOOKS)[number]
export type SleeveId = (typeof SLEEVES)[number] | DirectionalBook

export const SLEEVE_INFO: Record<SleeveId, { title: string; idea: string }> = {
  sellVol: { title: 'sell vol', idea: 'Implied vol rich vs forecast realised: sell a defined-risk iron condor.' },
  buyConvexity: { title: 'buy convexity', idea: 'Implied vol cheap vs forecast realised: buy a straddle, or a spread in the cheap wing.' },
  skew: { title: 'skew', idea: 'Put skew stretched beyond what realised downside justifies: sell the put wing to fund the call wing.' },
  calendar: { title: 'calendar', idea: 'Front month inverted beyond normal: sell front-month vol, buy back-month vol.' },
  relativeValue: { title: 'relative value', idea: "One asset's vol out of line with a correlated asset's: long the cheap one, short the rich one, vega-neutral." },
  execution: { title: 'execution', idea: "Only pay close to Derive's own model price; route size that exceeds the book to RFQ." },
  bull: { title: 'bull book', idea: 'Uptrend: a call spread paying 5–10× on a modest rally, plus a small far put spread as a crash hedge.' },
  bear: { title: 'bear book', idea: 'Downtrend: a put spread paying 5–10× on a large fall, plus a small call spread for a big rally.' },
}

/** Trigger thresholds. z-scores are used when the asset has enough history, raw levels otherwise. */
export const THRESHOLDS = {
  vrpZ: 1,
  vrpRatioRich: 1.15,
  vrpRatioCheap: 0.87,
  maxSpreadPts: 5,
  maxTermForSelling: 2,
  skewZ: 1.5,
  skewRaw: 0.22,
  maxRealizedSkew: 1.25,
  termZ: 1,
  termRaw: 3,
  rvGap: 0.15,
  minPairCorrelation: 0.5,
  executionCostPts: 2,
}

export type Thresholds = { -readonly [K in keyof typeof THRESHOLDS]: number }

export interface StrategySettings {
  /** Account size, USD. */
  capital: number
  /** Max loss per trade, % of capital. */
  riskPct: number
  /** Premium spent per convexity trade, % of capital. */
  premiumPct: number
}

export const DEFAULT_SETTINGS: StrategySettings = { capital: 10_000, riskPct: 2, premiumPct: 0.75 }

/**
 * Exit rules. The single source for the proposal text, the backtest, the paper/live books and the
 * keeper, so what the tab promises is what the backtest measured.
 */
export const EXITS = {
  /** Sell vol: take profit once P&L reaches this share of the credit. */
  sellVolTakeProfit: 0.5,
  /** Buy convexity: take profit once P&L reaches this multiple of the premium paid (1 = worth 2×). */
  buyConvexityTakeProfit: 1,
  /** Sell vol, skew, relative value: close with this many days left on the nearest leg. */
  closeDaysLeft: 7,
  /** Skew: stop once the loss reaches this share of the max loss at entry. */
  skewStop: 0.5,
  /** Relative value: close once the vol gap has shrunk to this share of the entry gap. */
  rvGapClose: 0.5,
} as const

export type Exits = { -readonly [K in keyof typeof EXITS]: number }

const pct = (x: number) => `${Math.round(x * 100)}%`

export interface Leg {
  asset: string
  point: OptionPoint
  side: 'buy' | 'sell'
  /** Contracts per unit of the structure. */
  qty: number
  /** Fill price: ask for buys, bid for sells (mark when that side is empty). */
  price: number
  /** True when the needed side of the book was empty and the mark was used. */
  indicative: boolean
  /** Derive's SVI model vol at this strike (decimal). */
  modelIv?: number
}

export interface Check {
  label: string
  ok: boolean
  detail: string
}

export interface ExecutionCheck {
  leg: string
  side: 'buy' | 'sell'
  /** Vol points paid over the model (buys) or given up below it (sells). Positive = worse than model. */
  costPts?: number
  spreadPts?: number
  /** Model price clamped inside the quote: a patient limit price. */
  limitPrice: number
  /** Contracts shown at the touch. */
  topSize: number
  needed: number
  advice: string
}

export interface StressGrid {
  spotMoves: number[] // fractions, e.g. -0.2
  volShifts: number[] // vol points
  /** pnl[volIndex][spotIndex], USD per unit. */
  pnl: number[][]
}

export interface Proposal {
  id: string
  sleeve: SleeveId
  assets: string[]
  title: string
  triggered: boolean
  checks: Check[]
  legs: Leg[]
  /** Net premium per unit: positive = debit paid, negative = credit received. */
  debit: number
  /** Worst / best P&L per unit at the first expiry (vol unchanged); undefined = open-ended. */
  maxLoss?: number
  maxGain?: number
  greeks: { delta: Record<string, number>; gamma: number; vega: number; theta: number }
  stress: StressGrid
  /** Suggested number of units for the risk settings. */
  units: number
  sizingNote: string
  exits: string[]
  notes: string[]
  execution: ExecutionCheck[]
  /** Structured inputs behind the trigger, for display (e.g. relative-value gap). */
  metrics?: Record<string, number>
}

export interface AssetContext {
  signals: AssetSignals
  chain: OptionPoint[]
  svis: SviParams[]
}

// ── helpers ─────────────────────────────────────────────────────────────────

const pts = (x: number | undefined, d = 1) => (x === undefined ? '–' : `${x >= 0 ? '+' : ''}${x.toFixed(d)}`)
const sign = (side: 'buy' | 'sell') => (side === 'buy' ? 1 : -1)

function liveExpiries(chain: OptionPoint[]): number[] {
  return [...new Set(chain.filter((p) => p.dte >= 1).map((p) => p.expiry))].sort((a, b) => a - b)
}

/** Listed expiry closest to `target` days, within [min, max]. */
export function pickExpiry(chain: OptionPoint[], target: number, min: number, max: number): number | undefined {
  const nowDte = new Map(chain.map((p) => [p.expiry, p.dte]))
  return liveExpiries(chain)
    .filter((e) => nowDte.get(e)! >= min && nowDte.get(e)! <= max)
    .sort((a, b) => Math.abs(nowDte.get(a)! - target) - Math.abs(nowDte.get(b)! - target))[0]
}

/** Out-of-the-money option whose model delta is closest to `absDelta`. */
export function pickByDelta(chain: OptionPoint[], expiry: number, type: OptionType, absDelta: number, nowSec: number): OptionPoint | undefined {
  const pts = chain.filter((p) => p.expiry === expiry && p.type === type && (type === 'C' ? p.strike >= p.forward : p.strike <= p.forward))
  return pts
    .map((p) => ({ p, d: Math.abs(Math.abs(modelGreeks(p, { nowSec, spot: p.index, volShift: 0 }).delta) - absDelta) }))
    .sort((a, b) => a.d - b.d)[0]?.p
}

/** The option of `type` at the strike nearest the forward. */
export function pickAtm(chain: OptionPoint[], expiry: number, type: OptionType): OptionPoint | undefined {
  return chain
    .filter((p) => p.expiry === expiry && p.type === type)
    .sort((a, b) => Math.abs(Math.log(a.strike / a.forward)) - Math.abs(Math.log(b.strike / b.forward)))[0]
}

export function makeLeg(asset: string, p: OptionPoint, side: 'buy' | 'sell', qty: number, svis: SviParams[]): Leg {
  const quoted = side === 'buy' ? p.ask : p.bid
  const svi = svis.find((s) => s.expiry === p.expiry)
  return { asset, point: p, side, qty, price: quoted > 0 ? quoted : p.mark, indicative: !(quoted > 0), modelIv: svi ? sviVol(svi, p.strike) : undefined }
}

function legValue(l: Leg, spotMove: number, atSec: number, nowSec: number, volShift = 0): number {
  return optionValueAt(l.point, l.point.index * (1 + spotMove), atSec, { nowSec, spot: l.point.index, volShift })
}

/** P&L per unit if every underlying moves by `spotMove` (fraction) at `atSec`. */
export function structurePnl(legs: Leg[], spotMove: number, atSec: number, nowSec: number, volShift = 0): number {
  return legs.reduce((s, l) => s + sign(l.side) * l.qty * (legValue(l, spotMove, atSec, nowSec, volShift) - l.price), 0)
}

const STRESS_SPOT = [-0.4, -0.3, -0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.2, 0.3, 0.4]
const STRESS_VOL = [-20, -10, 0, 10, 20, 40]

function stressGrid(legs: Leg[], nowSec: number): StressGrid {
  return {
    spotMoves: STRESS_SPOT,
    volShifts: STRESS_VOL,
    pnl: STRESS_VOL.map((v) => STRESS_SPOT.map((m) => structurePnl(legs, m, nowSec, nowSec, v))),
  }
}

/** Worst and best P&L at the first expiry over a wide price range; flags an edge extremum as open-ended. */
function payoffBounds(legs: Leg[], nowSec: number): { maxLoss?: number; maxGain?: number } {
  const first = Math.min(...legs.map((l) => l.point.expiry))
  const moves = linspace(Math.log(0.25), Math.log(3), 241).map((x) => Math.exp(x) - 1)
  const pnl = moves.map((m) => structurePnl(legs, m, first, nowSec))
  const last = pnl.length - 1
  const minI = pnl.indexOf(Math.min(...pnl))
  const maxI = pnl.indexOf(Math.max(...pnl))
  // Signed slope heading outwards at a grid edge (0 for interior points).
  const outward = (i: number) => (i === 0 ? pnl[0]! - pnl[1]! : i === last ? pnl[last]! - pnl[last - 1]! : 0)
  return {
    // An extreme sitting on the edge and still moving outwards would keep growing past the grid.
    maxLoss: outward(minI) < -1e-9 ? undefined : Math.max(0, -pnl[minI]!),
    maxGain: outward(maxI) > 1e-9 ? undefined : pnl[maxI]!,
  }
}

function greeksOf(legs: Leg[], nowSec: number) {
  const delta: Record<string, number> = {}
  let gamma = 0
  let vega = 0
  let theta = 0
  for (const l of legs) {
    const g = modelGreeks(l.point, { nowSec, spot: l.point.index, volShift: 0 })
    const q = sign(l.side) * l.qty
    delta[l.asset] = (delta[l.asset] ?? 0) + q * g.delta
    gamma += q * g.gamma
    vega += q * g.vega
    theta += q * g.theta
  }
  return { delta, gamma, vega, theta }
}

function executionChecks(legs: Leg[], units: number): ExecutionCheck[] {
  return legs.map((l) => {
    const p = l.point
    const fillIv = l.side === 'buy' ? p.askIv : p.bidIv
    const costPts = l.modelIv !== undefined && fillIv > 0 ? (l.side === 'buy' ? fillIv - l.modelIv : l.modelIv - fillIv) * 100 : undefined
    const spreadPts = p.bidIv > 0 && p.askIv > 0 ? (p.askIv - p.bidIv) * 100 : undefined
    const model = l.modelIv !== undefined ? black76(p.type, p.forward, p.strike, p.tYears, l.modelIv, p.df) : p.mark
    const lo = p.bid > 0 ? p.bid : 0
    const hi = p.ask > 0 ? p.ask : Infinity
    const limitPrice = Math.min(Math.max(model, lo), hi)
    const topSize = l.side === 'buy' ? p.askSize : p.bidSize
    const needed = units * l.qty
    const advice = l.indicative
      ? `no ${l.side === 'buy' ? 'offer' : 'bid'} in the book: post a limit at the model price or request a quote`
      : needed > topSize && topSize > 0
        ? `size exceeds the ${topSize.toPrecision(3)} shown at the touch: use RFQ or split the order`
        : costPts !== undefined && costPts > THRESHOLDS.executionCostPts
          ? `quote is ${costPts.toFixed(1)} pts worse than model: work a limit near ${limitPrice.toPrecision(5)}`
          : 'quote is close to model: fine to take'
    return { leg: p.name, side: l.side, costPts, spreadPts, limitPrice, topSize, needed, advice }
  })
}

export function finish(
  base: Omit<Proposal, 'debit' | 'maxLoss' | 'maxGain' | 'greeks' | 'stress' | 'units' | 'sizingNote' | 'execution'>,
  settings: StrategySettings,
  nowSec: number,
  sizing: 'risk' | 'premium' = 'risk',
): Proposal {
  const legs = base.legs
  const debit = legs.reduce((s, l) => s + sign(l.side) * l.qty * l.price, 0)
  const { maxLoss, maxGain } = payoffBounds(legs, nowSec)
  const stress = stressGrid(legs, nowSec)
  const worstStress = Math.max(0, -Math.min(...stress.pnl.flat()))
  const riskPerUnit = maxLoss ?? worstStress
  const budget = sizing === 'premium' ? (settings.capital * settings.premiumPct) / 100 : (settings.capital * settings.riskPct) / 100
  const perUnit = sizing === 'premium' ? Math.max(debit, 0) : riskPerUnit
  const raw = perUnit > 0 ? budget / perUnit : 0
  const units = raw > 0 ? Number(raw.toPrecision(2)) : 0
  const sizingNote =
    perUnit <= 0
      ? 'no measurable risk per unit (check quotes)'
      : `${sizing === 'premium' ? 'premium budget' : 'risk budget'} $${budget.toFixed(0)} ÷ $${perUnit.toPrecision(4)} ${sizing === 'premium' ? 'debit' : maxLoss !== undefined ? 'max loss' : 'worst stress loss'} per unit`
  return { ...base, debit, maxLoss, maxGain, greeks: greeksOf(legs, nowSec), stress, units, sizingNote, execution: executionChecks(legs, units) }
}

const vrpRatio = (s: AssetSignals) => (s.surface?.atm30 && s.rvForecast ? s.surface.atm30 / s.rvForecast : undefined)

function liquidityCheck(s: AssetSignals): Check {
  return {
    label: 'liquid book',
    ok: s.spreadPts !== undefined && s.spreadPts <= THRESHOLDS.maxSpreadPts,
    detail: `median near-money spread ${s.spreadPts === undefined ? '–' : s.spreadPts.toFixed(1)} vol pts (≤ ${THRESHOLDS.maxSpreadPts})`,
  }
}

// ── sleeves ─────────────────────────────────────────────────────────────────

export function sellVol({ signals: s, chain, svis }: AssetContext, settings: StrategySettings, nowSec: number): Proposal | undefined {
  const r = vrpRatio(s)
  const checks: Check[] = [
    s.vrp.z !== undefined
      ? { label: 'vol rich', ok: s.vrp.z >= THRESHOLDS.vrpZ, detail: `VRP ${pts(s.vrp.value)} pts, z ${pts(s.vrp.z, 2)} (≥ ${THRESHOLDS.vrpZ})` }
      : { label: 'vol rich', ok: r !== undefined && r >= THRESHOLDS.vrpRatioRich, detail: `implied ÷ forecast ${r?.toFixed(2) ?? '–'} (≥ ${THRESHOLDS.vrpRatioRich}; too little history for z)` },
    { label: 'implied above forecast', ok: (s.vrp.value ?? 0) > 0, detail: `VRP ${pts(s.vrp.value)} pts (> 0): a premium to collect, not just high for this asset` },
    {
      label: 'not a vol spike',
      ok: s.rv30 !== undefined && s.surface?.atm30 !== undefined && s.rv30 <= s.surface.atm30,
      detail: `trailing 30d realised ${s.rv30 ? (s.rv30 * 100).toFixed(0) : '–'}% ≤ implied ${s.surface?.atm30 ? (s.surface.atm30 * 100).toFixed(0) : '–'}%: don't sell into active turbulence`,
    },
    { label: 'term not inverted', ok: s.term.value !== undefined && s.term.value <= THRESHOLDS.maxTermForSelling, detail: `7d − 30d ${pts(s.term.value)} pts (≤ +${THRESHOLDS.maxTermForSelling})` },
    liquidityCheck(s),
  ]
  const expiry = pickExpiry(chain, 21, 10, 40)
  if (!expiry) return undefined
  const sp = pickByDelta(chain, expiry, 'P', 0.25, nowSec)
  const lp = pickByDelta(chain, expiry, 'P', 0.1, nowSec)
  const sc = pickByDelta(chain, expiry, 'C', 0.25, nowSec)
  const lc = pickByDelta(chain, expiry, 'C', 0.1, nowSec)
  if (!sp || !lp || !sc || !lc || lp.strike >= sp.strike || lc.strike <= sc.strike) return undefined
  const legs = [makeLeg(s.asset, lp, 'buy', 1, svis), makeLeg(s.asset, sp, 'sell', 1, svis), makeLeg(s.asset, sc, 'sell', 1, svis), makeLeg(s.asset, lc, 'buy', 1, svis)]
  return finish(
    {
      id: `sellVol:${s.asset}`,
      sleeve: 'sellVol',
      assets: [s.asset],
      title: `${s.asset} iron condor ${lp.strike}/${sp.strike}P – ${sc.strike}/${lc.strike}C`,
      triggered: checks.every((c) => c.ok),
      checks,
      legs,
      exits: [`take profit at ${pct(EXITS.sellVolTakeProfit)} of the credit`, `close with ${EXITS.closeDaysLeft} days left`, 'close if VRP z falls below 0'],
      notes: ['short 25-delta strangle, long 10-delta wings: loss is capped at wing width − credit'],
    },
    settings,
    nowSec,
  )
}

export function buyConvexity({ signals: s, chain, svis }: AssetContext, settings: StrategySettings, nowSec: number): Proposal | undefined {
  const r = vrpRatio(s)
  const checks: Check[] = [
    s.vrp.z !== undefined
      ? { label: 'vol cheap', ok: s.vrp.z <= -THRESHOLDS.vrpZ, detail: `VRP ${pts(s.vrp.value)} pts, z ${pts(s.vrp.z, 2)} (≤ −${THRESHOLDS.vrpZ})` }
      : { label: 'vol cheap', ok: r !== undefined && r <= THRESHOLDS.vrpRatioCheap, detail: `implied ÷ forecast ${r?.toFixed(2) ?? '–'} (≤ ${THRESHOLDS.vrpRatioCheap}; too little history for z)` },
    { label: 'implied below forecast', ok: (s.vrp.value ?? 0) < 0, detail: `VRP ${pts(s.vrp.value)} pts (< 0): options cost less than the expected movement` },
    liquidityCheck(s),
  ]
  const skew = s.skew.value ?? 0
  const callWingCheap = skew >= 0.1
  const expiry = pickExpiry(chain, callWingCheap ? 21 : 14, 7, 35)
  if (!expiry) return undefined
  let legs: Leg[]
  let title: string
  let notes: string[]
  if (callWingCheap) {
    const lo = pickByDelta(chain, expiry, 'C', 0.25, nowSec)
    const hi = pickByDelta(chain, expiry, 'C', 0.1, nowSec)
    if (!lo || !hi || hi.strike <= lo.strike) return undefined
    legs = [makeLeg(s.asset, lo, 'buy', 1, svis), makeLeg(s.asset, hi, 'sell', 1, svis)]
    title = `${s.asset} call spread ${lo.strike}/${hi.strike}C`
    notes = [`put skew ${skew.toFixed(2)} makes the call wing the cheap side: buy convexity there`]
  } else {
    const c = pickAtm(chain, expiry, 'C')
    const p = c && chain.find((x) => x.expiry === expiry && x.type === 'P' && x.strike === c.strike)
    if (!c || !p) return undefined
    legs = [makeLeg(s.asset, p, 'buy', 1, svis), makeLeg(s.asset, c, 'buy', 1, svis)]
    title = `${s.asset} ATM straddle ${c.strike}`
    notes = ['skew is mild, so buy both sides at the money']
  }
  return finish(
    {
      id: `buyConvexity:${s.asset}`,
      sleeve: 'buyConvexity',
      assets: [s.asset],
      title,
      triggered: checks.every((c) => c.ok),
      checks,
      legs,
      exits: [`take profit at ${EXITS.buyConvexityTakeProfit + 1}× the premium`, 'close at half the time to expiry if not profitable', 'close if VRP z rises back above 0'],
      notes: [...notes, 'sized by premium budget, not max loss: the whole premium can be lost'],
    },
    settings,
    nowSec,
    'premium',
  )
}

export function skewTrade({ signals: s, chain, svis }: AssetContext, settings: StrategySettings, nowSec: number): Proposal | undefined {
  const checks: Check[] = [
    s.skew.z !== undefined
      ? { label: 'skew stretched', ok: s.skew.z >= THRESHOLDS.skewZ, detail: `normalised skew ${s.skew.value?.toFixed(2) ?? '–'}, z ${pts(s.skew.z, 2)} (≥ ${THRESHOLDS.skewZ})` }
      : { label: 'skew stretched', ok: (s.skew.value ?? 0) >= THRESHOLDS.skewRaw, detail: `normalised skew ${s.skew.value?.toFixed(2) ?? '–'} (≥ ${THRESHOLDS.skewRaw}; too little history for z)` },
    {
      label: 'downside not dominating',
      ok: s.realizedSkew !== undefined && s.realizedSkew <= THRESHOLDS.maxRealizedSkew,
      detail: `realised down ÷ up volatility ${s.realizedSkew?.toFixed(2) ?? '–'} (≤ ${THRESHOLDS.maxRealizedSkew})`,
    },
    liquidityCheck(s),
  ]
  const expiry = pickExpiry(chain, 30, 14, 50)
  if (!expiry) return undefined
  const sp = pickByDelta(chain, expiry, 'P', 0.25, nowSec)
  const lp = pickByDelta(chain, expiry, 'P', 0.1, nowSec)
  const lc = pickByDelta(chain, expiry, 'C', 0.25, nowSec)
  const sc = pickByDelta(chain, expiry, 'C', 0.1, nowSec)
  if (!sp || !lp || !lc || !sc || lp.strike >= sp.strike || sc.strike <= lc.strike) return undefined
  const legs = [makeLeg(s.asset, lp, 'buy', 1, svis), makeLeg(s.asset, sp, 'sell', 1, svis), makeLeg(s.asset, lc, 'buy', 1, svis), makeLeg(s.asset, sc, 'sell', 1, svis)]
  const proposal = finish(
    {
      id: `skew:${s.asset}`,
      sleeve: 'skew',
      assets: [s.asset],
      title: `${s.asset} risk reversal: sell ${sp.strike}/${lp.strike}P, buy ${lc.strike}/${sc.strike}C`,
      triggered: checks.every((c) => c.ok),
      checks,
      legs,
      exits: ['close when normalised skew falls back to its average (z ≤ 0)', `close with ${EXITS.closeDaysLeft} days left`, `stop at ${pct(EXITS.skewStop)} of the max loss`],
      notes: [],
    },
    settings,
    nowSec,
  )
  const d = proposal.greeks.delta[s.asset] ?? 0
  proposal.notes.push(`delta-hedge with the perp: ${d >= 0 ? 'sell' : 'buy'} ${Math.abs(d).toPrecision(2)} ${s.asset} per unit to isolate the skew`)
  return proposal
}

export function calendar({ signals: s, chain, svis }: AssetContext, settings: StrategySettings, nowSec: number): Proposal | undefined {
  const checks: Check[] = [
    s.term.z !== undefined
      ? { label: 'front inverted', ok: s.term.z >= THRESHOLDS.termZ, detail: `7d − 30d ${pts(s.term.value)} pts, z ${pts(s.term.z, 2)} (≥ ${THRESHOLDS.termZ})` }
      : { label: 'front inverted', ok: (s.term.value ?? 0) >= THRESHOLDS.termRaw, detail: `7d − 30d ${pts(s.term.value)} pts (≥ +${THRESHOLDS.termRaw}; too little history for z)` },
    liquidityCheck(s),
  ]
  const front = pickExpiry(chain, 7, 3, 12)
  const back = pickExpiry(chain, 30, 20, 50)
  if (!front || !back || back <= front) return undefined
  const fc = pickAtm(chain, front, 'C')
  if (!fc) return undefined
  const at = (e: number, t: OptionType) => chain.find((p) => p.expiry === e && p.type === t && p.strike === fc.strike)
  const fp = at(front, 'P')
  const bc = at(back, 'C')
  const bp = at(back, 'P')
  if (!fp || !bc || !bp) return undefined
  const legs = [makeLeg(s.asset, fp, 'sell', 1, svis), makeLeg(s.asset, fc, 'sell', 1, svis), makeLeg(s.asset, bp, 'buy', 1, svis), makeLeg(s.asset, bc, 'buy', 1, svis)]
  return finish(
    {
      id: `calendar:${s.asset}`,
      sleeve: 'calendar',
      assets: [s.asset],
      title: `${s.asset} straddle calendar ${fc.strike}: sell ${Math.round(fc.dte)}d, buy ${Math.round(bc.dte)}d`,
      triggered: checks.every((c) => c.ok),
      checks,
      legs,
      exits: ['close when the front month expires or the term spread normalises (z ≤ 0)'],
      notes: ['loses if the underlying moves far from the strike before the front expiry (short gamma)'],
    },
    settings,
    nowSec,
  )
}

export const RV_PAIRS: [string, string][] = [
  ['NVDA', 'US100'],
  ['ANT', 'US100'],
  ['US500', 'US100'],
  ['ETH', 'BTC'],
  ['SOL', 'BTC'],
  ['XRP', 'BTC'],
  ['HYPE', 'BTC'],
]

export function relativeValue(a: AssetContext, b: AssetContext, correlation: number | undefined, settings: StrategySettings, nowSec: number): Proposal | undefined {
  const ivA = a.signals.surface?.atm30
  const ivB = b.signals.surface?.atm30
  const fcA = a.signals.rvForecast
  const fcB = b.signals.rvForecast
  if (!ivA || !ivB || !fcA || !fcB) return undefined
  // Positive gap: A's vol is rich relative to B's, compared with how they are expected to move.
  const gap = Math.log(ivA / ivB) - Math.log(fcA / fcB)
  const checks: Check[] = [
    { label: 'relative mispricing', ok: Math.abs(gap) >= THRESHOLDS.rvGap, detail: `implied ratio ${(ivA / ivB).toFixed(2)} vs forecast ratio ${(fcA / fcB).toFixed(2)} → gap ${pts(gap * 100, 0)}% (|gap| ≥ ${THRESHOLDS.rvGap * 100}%)` },
    { label: 'correlated', ok: correlation !== undefined && correlation >= THRESHOLDS.minPairCorrelation, detail: `30-day return correlation ${correlation?.toFixed(2) ?? '–'} (≥ ${THRESHOLDS.minPairCorrelation})` },
    { ...liquidityCheck(a.signals), label: `${a.signals.asset} liquid` },
    { ...liquidityCheck(b.signals), label: `${b.signals.asset} liquid` },
  ]
  const [cheap, rich] = gap < 0 ? [a, b] : [b, a]
  // The pair sells the rich leg's vol, so it gets the same guard as the sell-vol sleeve.
  const r = rich.signals
  checks.push({
    label: `${r.asset} not a vol spike`,
    ok: r.rv30 !== undefined && r.surface?.atm30 !== undefined && r.rv30 <= r.surface.atm30,
    detail: `${r.asset} trailing 30d realised ${r.rv30 ? (r.rv30 * 100).toFixed(0) : '–'}% ≤ implied ${r.surface?.atm30 ? (r.surface.atm30 * 100).toFixed(0) : '–'}%`,
  })
  const eLong = pickExpiry(cheap.chain, 30, 14, 50)
  const eShort = pickExpiry(rich.chain, 30, 14, 50)
  if (!eLong || !eShort) return undefined
  const lc = pickAtm(cheap.chain, eLong, 'C')
  const lp = lc && cheap.chain.find((p) => p.expiry === eLong && p.type === 'P' && p.strike === lc.strike)
  const sc = pickAtm(rich.chain, eShort, 'C')
  const sp = sc && rich.chain.find((p) => p.expiry === eShort && p.type === 'P' && p.strike === sc.strike)
  const wp = pickByDelta(rich.chain, eShort, 'P', 0.1, nowSec)
  const wc = pickByDelta(rich.chain, eShort, 'C', 0.1, nowSec)
  if (!lc || !lp || !sc || !sp || !wp || !wc) return undefined
  const vega = (p: OptionPoint) => modelGreeks(p, { nowSec, spot: p.index, volShift: 0 }).vega
  const longVega = vega(lc) + vega(lp)
  const shortVega = vega(sc) + vega(sp) - vega(wp) - vega(wc)
  if (shortVega <= 0) return undefined
  const ratio = longVega / shortVega
  const C = cheap.signals.asset
  const R = rich.signals.asset
  const legs = [
    makeLeg(C, lp, 'buy', 1, cheap.svis),
    makeLeg(C, lc, 'buy', 1, cheap.svis),
    makeLeg(R, wp, 'buy', ratio, rich.svis),
    makeLeg(R, sp, 'sell', ratio, rich.svis),
    makeLeg(R, sc, 'sell', ratio, rich.svis),
    makeLeg(R, wc, 'buy', ratio, rich.svis),
  ]
  return finish(
    {
      id: `relativeValue:${a.signals.asset}/${b.signals.asset}`,
      sleeve: 'relativeValue',
      assets: [C, R],
      title: `long ${C} vol / short ${R} vol (vega-neutral, ${ratio.toPrecision(3)}× ${R} iron fly per ${C} straddle)`,
      triggered: checks.every((c) => c.ok),
      checks,
      legs,
      exits: [`close when the gap shrinks to ${pct(EXITS.rvGapClose)} of its entry size`, `close with ${EXITS.closeDaysLeft} days left on either leg`],
      notes: ['stress grid assumes both underlyings move by the same percentage', `long ${C} ATM straddle; short ${R} iron butterfly (ATM straddle with 10-delta wings)`],
      metrics: { gapPct: gap * 100, ...(correlation !== undefined && { correlation }) },
    },
    settings,
    nowSec,
  )
}

/** Every proposal the five trading sleeves can make for one asset (relative value is pairwise). */
export function proposalsFor(ctx: AssetContext, settings: StrategySettings, nowSec: number): Proposal[] {
  return [sellVol(ctx, settings, nowSec), buyConvexity(ctx, settings, nowSec), skewTrade(ctx, settings, nowSec), calendar(ctx, settings, nowSec)].filter(
    (p): p is Proposal => p !== undefined,
  )
}
