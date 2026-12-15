import { intrinsic } from './black76'
import { orderFee } from './fees'
import { parseOptionName } from './instrument'
import { EXITS, structurePnl, type Leg, type Proposal, type SleeveId, type StrategySettings, type StressGrid } from './sleeves'
import { modelGreeks } from './strikePnl'
import type { OptionPoint } from './types'

/** Paper trading: open proposals at live fills, mark them to the live chain, close at the bid/ask. */

export interface PaperLeg {
  asset: string
  name: string
  side: 'buy' | 'sell'
  /** Total contracts (units × the structure's per-unit quantity). */
  qty: number
  entryPrice: number
  entryFee: number
}

export interface PaperPosition {
  id: string
  sleeve: SleeveId
  title: string
  assets: string[]
  openedAt: number
  units: number
  /** Max loss of the whole position at entry (USD), or the worst stress loss if open-ended. */
  risk: number
  /** Net premium at entry: positive = paid, negative = received (USD, whole position). */
  debit: number
  legs: PaperLeg[]
  exits: string[]
  closedAt?: number
  /** Realised P&L after entry and exit fees (USD). */
  realized?: number
  closeReason?: string
}

export interface PaperBook {
  version: 1
  positions: PaperPosition[]
  /** Snapshots of total P&L (realised + open at liquidation value) for the equity curve. */
  equity: { t: number; pnl: number }[]
}

export const emptyBook = (): PaperBook => ({ version: 1, positions: [], equity: [] })

const sign = (side: 'buy' | 'sell') => (side === 'buy' ? 1 : -1)

export function openFromProposal(p: Proposal, units: number, nowMs: number): PaperPosition {
  const legs = p.legs.map((l) => {
    const qty = units * l.qty
    return { asset: l.asset, name: l.point.name, side: l.side, qty, entryPrice: l.price, entryFee: orderFee(l.point.index, l.price, qty) }
  })
  const worstStress = Math.max(0, -Math.min(...p.stress.pnl.flat()))
  return {
    id: `${p.id}@${nowMs}`,
    sleeve: p.sleeve,
    title: p.title,
    assets: p.assets,
    openedAt: nowMs,
    units,
    risk: (p.maxLoss ?? worstStress) * units,
    debit: p.debit * units,
    legs,
    exits: p.exits,
  }
}

/** Open a journal position at the prices actually obtained (one per leg, in leg order), with fees. */
export function openWithFills(p: Proposal, units: number, fills: { amount: number; price: number }[], nowMs: number): PaperPosition {
  const base = openFromProposal(p, units, nowMs)
  const legs = base.legs.map((l, i) => {
    const f = fills[i] ?? { amount: l.qty, price: l.entryPrice }
    return { ...l, qty: f.amount, entryPrice: f.price, entryFee: orderFee(p.legs[i]!.point.index, f.price, f.amount) }
  })
  const debit = legs.reduce((s, l) => s + (l.side === 'buy' ? 1 : -1) * l.qty * l.entryPrice, 0)
  // Amounts round to each instrument's step, so scale units and risk to what actually filled.
  const filledUnits = p.legs[0]!.qty > 0 ? (fills[0]?.amount ?? base.legs[0]!.qty) / p.legs[0]!.qty : units
  const scale = units > 0 ? filledUnits / units : 1
  return { ...base, id: `live:${base.id}`, legs, debit, units: Number(filledUnits.toPrecision(6)), risk: base.risk * scale }
}

export interface LegMark {
  leg: PaperLeg
  point?: OptionPoint
  /** Mid-market value per contract (mark), or intrinsic once expired. */
  mark: number
  /** Price closing would fetch now: the bid for longs, the ask for shorts (mark if that side is empty). */
  exit: number
  expired: boolean
  missing: boolean
}

export interface PositionMark {
  legs: LegMark[]
  /** Open P&L at mark prices, after entry fees (USD). */
  pnlMark: number
  /** Open P&L if closed now at the bid/ask, after entry and exit fees (USD). */
  pnlExit: number
  delta: Record<string, number>
  vega: number
  theta: number
  /** Days to the earliest unexpired leg. */
  dteMin: number
  alerts: string[]
}

/**
 * Mark one leg: from the live chain when listed, at intrinsic against `spot` once expired, else at the
 * entry price (flagged missing).
 */
function markLeg(leg: PaperLeg, quotes: Map<string, OptionPoint>, spots: Map<string, number>, nowSec: number): LegMark {
  const point = quotes.get(leg.name)
  const parsed = parseOptionName(leg.name)
  if (point) {
    const quoted = leg.side === 'buy' ? point.bid : point.ask
    return { leg, point, mark: point.mark, exit: quoted > 0 ? quoted : point.mark, expired: false, missing: false }
  }
  if (parsed && parsed.expiry <= nowSec) {
    const spot = spots.get(leg.asset)
    const value = spot !== undefined ? intrinsic(parsed.type, spot, parsed.strike) : leg.entryPrice
    return { leg, mark: value, exit: value, expired: true, missing: spot === undefined }
  }
  return { leg, mark: leg.entryPrice, exit: leg.entryPrice, expired: false, missing: true }
}

export function markPosition(pos: PaperPosition, quotes: Map<string, OptionPoint>, spots: Map<string, number>, nowSec: number): PositionMark {
  const legs = pos.legs.map((l) => markLeg(l, quotes, spots, nowSec))
  const entryFees = pos.legs.reduce((s, l) => s + l.entryFee, 0)
  let pnlMark = -entryFees
  let pnlExit = -entryFees
  const delta: Record<string, number> = {}
  let vega = 0
  let theta = 0
  let dteMin = Infinity
  for (const m of legs) {
    const q = sign(m.leg.side) * m.leg.qty
    pnlMark += q * (m.mark - m.leg.entryPrice)
    pnlExit += q * (m.exit - m.leg.entryPrice) - (m.expired ? 0 : orderFee(m.point?.index ?? 0, m.exit, m.leg.qty))
    if (m.point) {
      const g = modelGreeks(m.point, { nowSec, spot: m.point.index, volShift: 0 })
      delta[m.leg.asset] = (delta[m.leg.asset] ?? 0) + q * g.delta
      vega += q * g.vega
      theta += q * g.theta
      dteMin = Math.min(dteMin, m.point.dte)
    }
  }
  return { legs, pnlMark, pnlExit, delta, vega, theta, dteMin, alerts: exitAlerts(pos, pnlExit, dteMin, nowSec) }
}

const pct = (x: number) => `${Math.round(x * 100)}%`

/** The sleeve's exit rules (EXITS in sleeves.ts), evaluated on the live mark (signal-based exits are shown in the signals tab). */
export function exitAlerts(pos: PaperPosition, pnl: number, dteMin: number, nowSec: number): string[] {
  const out: string[] = []
  const credit = -pos.debit
  const elapsedDays = (nowSec * 1000 - pos.openedAt) / 86_400_000
  switch (pos.sleeve) {
    case 'sellVol':
      if (credit > 0 && pnl >= EXITS.sellVolTakeProfit * credit) out.push(`profit target: ${pct(EXITS.sellVolTakeProfit)} of the credit`)
      if (dteMin <= EXITS.closeDaysLeft) out.push(`${EXITS.closeDaysLeft} days left: close`)
      break
    case 'buyConvexity':
      if (pnl >= EXITS.buyConvexityTakeProfit * pos.debit) out.push(`profit target: ${EXITS.buyConvexityTakeProfit + 1}× the premium`)
      if (elapsedDays >= dteMin && pnl <= 0) out.push('half the time gone and not profitable: close')
      break
    case 'skew':
      if (dteMin <= EXITS.closeDaysLeft) out.push(`${EXITS.closeDaysLeft} days left: close`)
      if (pnl <= -EXITS.skewStop * pos.risk) out.push(`stop: ${pct(EXITS.skewStop)} of the max loss`)
      break
    case 'calendar':
      if (dteMin <= 0.5) out.push('front month expiring: close')
      break
    case 'relativeValue':
      if (dteMin <= EXITS.closeDaysLeft) out.push(`${EXITS.closeDaysLeft} days left: close`)
      break
  }
  if (!Number.isFinite(dteMin)) out.push('all legs expired: close to settle')
  return out
}

export function closePosition(pos: PaperPosition, mark: PositionMark, nowMs: number, reason: string): PaperPosition {
  return { ...pos, closedAt: nowMs, realized: mark.pnlExit, closeReason: reason }
}

export interface PortfolioSummary {
  open: number
  openRisk: number
  unrealized: number
  realized: number
  delta: Record<string, number>
  vega: number
  theta: number
  warnings: string[]
}

/** Portfolio limits: total open risk and the share of it in one correlated bucket. */
export const LIMITS = { maxOpenRiskPct: 10, maxBucketShare: 0.6 }

/** Crypto majors move together (~0.85–0.9 correlation): treat them as one risk bucket. */
export const bucketOf = (asset: string) => (['BTC', 'ETH', 'SOL', 'XRP', 'HYPE', 'ZEC'].includes(asset) ? 'crypto' : asset)

export function summarizeBook(book: PaperBook, marks: Map<string, PositionMark>, settings: StrategySettings): PortfolioSummary {
  const open = book.positions.filter((p) => p.closedAt === undefined)
  const delta: Record<string, number> = {}
  let vega = 0
  let theta = 0
  let unrealized = 0
  const bucketRisk = new Map<string, number>()
  for (const p of open) {
    const m = marks.get(p.id)
    if (m) {
      unrealized += m.pnlExit
      vega += m.vega
      theta += m.theta
      for (const [a, d] of Object.entries(m.delta)) delta[a] = (delta[a] ?? 0) + d
    }
    for (const b of new Set(p.assets.map(bucketOf))) bucketRisk.set(b, (bucketRisk.get(b) ?? 0) + p.risk / p.assets.length)
  }
  const openRisk = open.reduce((s, p) => s + p.risk, 0)
  const warnings: string[] = []
  const riskPct = (openRisk / settings.capital) * 100
  if (riskPct > LIMITS.maxOpenRiskPct) warnings.push(`open risk ${riskPct.toFixed(1)}% of capital exceeds the ${LIMITS.maxOpenRiskPct}% limit`)
  for (const [b, r] of bucketRisk) {
    if (open.length > 1 && openRisk > 0 && r / openRisk > LIMITS.maxBucketShare) warnings.push(`${(100 * r / openRisk).toFixed(0)}% of open risk sits in ${b} (limit ${LIMITS.maxBucketShare * 100}%)`)
  }
  for (const p of open) for (const a of marks.get(p.id)?.alerts ?? []) warnings.push(`${p.title}: ${a}`)
  return { open: open.length, openRisk, unrealized, realized: book.positions.reduce((s, p) => s + (p.realized ?? 0), 0), delta, vega, theta, warnings }
}

/** Instant-shock stress of all open positions (each underlying moves by the same %). */
export function portfolioStress(book: PaperBook, quotes: Map<string, OptionPoint>, nowSec: number, spotMoves: number[], volShifts: number[]): StressGrid {
  const legs: Leg[] = []
  for (const p of book.positions) {
    if (p.closedAt !== undefined) continue
    for (const l of p.legs) {
      const point = quotes.get(l.name)
      if (point) legs.push({ asset: l.asset, point, side: l.side, qty: l.qty, price: l.entryPrice, indicative: false })
    }
  }
  return { spotMoves, volShifts, pnl: volShifts.map((v) => spotMoves.map((m) => (legs.length ? structurePnl(legs, m, nowSec, nowSec, v) : 0))) }
}

/** Record an equity snapshot at most every `minGapMs`. */
export function withSnapshot(book: PaperBook, pnl: number, nowMs: number, minGapMs = 10 * 60_000): PaperBook {
  const last = book.equity[book.equity.length - 1]
  if (last && nowMs - last.t < minGapMs) return book
  return { ...book, equity: [...book.equity, { t: nowMs, pnl }] }
}

export function parseBook(json: string): PaperBook {
  const b = JSON.parse(json) as PaperBook
  if (b?.version !== 1 || !Array.isArray(b.positions) || !Array.isArray(b.equity)) throw new Error('not a paper-book export')
  return b
}
