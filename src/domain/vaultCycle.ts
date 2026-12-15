import type { Trade } from '../api/schemas'
import type { FlowSummary } from './flow'
import type { AssetHistory } from './history'
import { bookMaxValue, DIRECTIONAL, directionalProposal, regimeFor, trendState, type Regime } from './directional'
import { parseOptionName } from './instrument'
import { closePosition, markPosition, openFromProposal, type PaperBook, type PaperPosition, type PositionMark } from './paper'
import { computeSignals, returnCorrelation, type AssetSignals } from './signals'
import { EXITS, proposalsFor, relativeValue, type AssetContext, type Proposal, type StrategySettings } from './sleeves'
import type { SviParams } from './svi'
import { buildTicket, type InstrumentSpec, type Ticket } from './ticket'
import type { OptionPoint } from './types'
import { bucketIn, type VaultSpec } from './vaults'

/**
 * One vault cycle as a pure function: market data and the current book in, decisions and the next
 * book out. The keeper runs it every few minutes; the strategy tab runs it once on an empty book to
 * show what a freshly funded vault would hold. The same domain code as the strategy tab decides what
 * to open (proposals, ticket checks, risk limits) and the same exit rules as the backtest decide what
 * to close.
 */

export interface AssetMarket {
  asset: string
  history: AssetHistory
  svis: SviParams[]
  chain: OptionPoint[]
  flow24?: FlowSummary
  specs: Map<string, InstrumentSpec>
  /** Recent option trades (the keeper loads the last 24h): used to resolve shadow orders. */
  trades?: Trade[]
}

/**
 * A passive order the keeper did not send but tracks: would resting at the model price (entries) or
 * Derive's mark (exits) have filled, instead of crossing the spread? The paper book always assumes
 * the spread is crossed; these measure how much of it patience would save.
 */
export interface ShadowOrder {
  id: string
  positionId: string
  sleeve: string
  asset: string
  name: string
  stage: 'entry' | 'exit'
  side: 'buy' | 'sell'
  amount: number
  limit: number
  /** Price crossing the spread would have paid (ask for buys, bid for sells). */
  touch: number
  placedAt: number
  expiresAt: number
}

/** The ticket check for size at the touch; for the vaults it routes legs to RFQ instead of blocking. */
export const BOOK_DEPTH = 'book depth'

/** How long a shadow order rests before it counts as unfilled. */
export const SHADOW_TTL_MS = 24 * 3_600_000

export interface KeeperState {
  version: 1
  book: PaperBook
  /** Relative-value gap (%) at entry, by position id: the exit fires when it shrinks enough. */
  entryGaps: Record<string, number>
  shadows?: ShadowOrder[]
  /** Directional mode: each asset's regime, last entry (ms) and since when options have been rich (ms). */
  regimes?: Record<string, Regime>
  lastEntry?: Record<string, number>
  richSince?: Record<string, number>
}

export const emptyState = (): KeeperState => ({ version: 1, book: { version: 1, positions: [], equity: [] }, entryGaps: {}, shadows: [] })

export type DecisionKind = 'open' | 'close' | 'skip' | 'fill' | 'cycle'

export interface Decision {
  kind: DecisionKind
  vault: string
  at: number
  /** Proposal id for open/skip, position id for close, shadow order id for fill. */
  id?: string
  sleeve?: string
  assets?: string[]
  reason: string
  ticket?: Pick<Ticket, 'units' | 'netPremium' | 'fees' | 'maxLoss'> & { legs: Pick<Ticket['legs'][number], 'name' | 'side' | 'amount' | 'limitPrice' | 'tif' | 'rfq'>[] }
  pnl?: number
  signals?: Record<string, number | undefined>
  fill?: { name: string; stage: 'entry' | 'exit'; side: 'buy' | 'sell'; amount: number; limit: number; touch: number; filled: boolean; waitMin: number; savedUsd: number }
}

export interface CycleInput {
  vault: VaultSpec
  nowMs: number
  /** Vault net asset value (USD); sizing and limits scale off it. */
  nav: number
  markets: Map<string, AssetMarket>
  state: KeeperState
  /** True when the registry halted the vault: exits still run, nothing new opens. */
  halted?: boolean
  /** Signal source; defaults to computeSignals on the asset's history and live data (tests inject). */
  signalsFor?: (m: AssetMarket, nowMs: number) => AssetSignals
}

export interface CycleOutput {
  state: KeeperState
  decisions: Decision[]
  proposals: Proposal[]
  /** Tickets for the trades opened this cycle, by position id. */
  tickets: Map<string, Ticket>
}

const liveSignals = (m: AssetMarket, nowMs: number) => computeSignals({ history: m.history, svis: m.svis, nowMs, chain: m.chain, flow24: m.flow24 })

export function settingsFor(v: VaultSpec, nav: number): StrategySettings {
  return { capital: nav, riskPct: v.riskBps / 100, premiumPct: v.premiumBps / 100 }
}

const proposalIdOf = (pos: PaperPosition) => pos.id.split('@')[0]!

/** Signal-based exits, the ones the backtest applies on top of the price-based alerts. */
export function signalExits(pos: PaperPosition, signals: Map<string, AssetSignals>, currentGap: number | undefined, entryGap: number | undefined): string[] {
  const s = signals.get(pos.assets[0]!)
  switch (pos.sleeve) {
    case 'sellVol':
      return s?.vrp.z !== undefined && s.vrp.z < 0 ? ['VRP z below 0'] : []
    case 'buyConvexity':
      return s?.vrp.z !== undefined && s.vrp.z > 0 ? ['VRP z back above 0'] : []
    case 'skew':
      return s?.skew.z !== undefined && s.skew.z <= 0 ? ['skew normalised (z ≤ 0)'] : []
    case 'calendar':
      return s?.term.z !== undefined && s.term.z <= 0 ? ['term spread normalised (z ≤ 0)'] : []
    case 'relativeValue':
      return currentGap !== undefined && entryGap !== undefined && Math.abs(currentGap) <= Math.abs(entryGap) * EXITS.rvGapClose
        ? [`gap closed to ${currentGap.toFixed(1)}% from ${entryGap.toFixed(1)}%`]
        : []
    default:
      return []
  }
}

/**
 * A resting buy at `limit` fills once anyone trades at or below it, or the ask comes down to it;
 * a resting sell once anyone trades at or above it, or the bid comes up to it.
 */
export function shadowFilled(o: Pick<ShadowOrder, 'side' | 'limit' | 'placedAt' | 'name'>, trades: Trade[], quote: OptionPoint | undefined): { filled: boolean; at?: number } {
  const through = trades
    .filter((t) => t.instrument_name === o.name && t.timestamp >= o.placedAt && (o.side === 'buy' ? t.trade_price <= o.limit : t.trade_price >= o.limit))
    .map((t) => t.timestamp)
  if (through.length) return { filled: true, at: Math.min(...through) }
  if (quote && (o.side === 'buy' ? quote.ask > 0 && quote.ask <= o.limit : quote.bid > 0 && quote.bid >= o.limit)) return { filled: true }
  return { filled: false }
}

const ticketSummary = (t: Ticket): Decision['ticket'] => ({
  units: t.units,
  netPremium: t.netPremium,
  fees: t.fees,
  maxLoss: t.maxLoss,
  legs: t.legs.map(({ name, side, amount, limitPrice, tif, rfq }) => ({ name, side, amount, limitPrice, tif, rfq })),
})

const signalSnapshot = (s: AssetSignals | undefined) =>
  s && { vrp: s.vrp.value, vrpZ: s.vrp.z, skew: s.skew.value, skewZ: s.skew.z, term: s.term.value, termZ: s.term.z, spreadPts: s.spreadPts }

function entryShadows(pos: PaperPosition, p: Proposal, nowMs: number): ShadowOrder[] {
  return p.legs.map((l, i) => ({
    id: `${pos.id}:${i}:entry`,
    positionId: pos.id,
    sleeve: p.sleeve,
    asset: l.asset,
    name: l.point.name,
    stage: 'entry' as const,
    side: l.side,
    amount: pos.legs[i]?.qty ?? l.qty * pos.units,
    limit: p.execution[i]?.limitPrice ?? l.price,
    touch: l.price,
    placedAt: nowMs,
    expiresAt: nowMs + SHADOW_TTL_MS,
  }))
}

function exitShadows(pos: PaperPosition, mark: PositionMark, nowMs: number): ShadowOrder[] {
  return mark.legs.flatMap((m, i) =>
    m.point && !m.expired
      ? [
          {
            id: `${pos.id}:${i}:exit`,
            positionId: pos.id,
            sleeve: pos.sleeve,
            asset: m.leg.asset,
            name: m.leg.name,
            stage: 'exit' as const,
            side: m.leg.side === 'buy' ? ('sell' as const) : ('buy' as const),
            amount: m.leg.qty,
            limit: m.point.mark,
            touch: m.exit,
            placedAt: nowMs,
            expiresAt: nowMs + SHADOW_TTL_MS,
          },
        ]
      : [],
  )
}

export function runCycle({ vault, nowMs, nav, markets, state, halted = false, signalsFor = liveSignals }: CycleInput): CycleOutput {
  const nowSec = nowMs / 1000
  const settings = settingsFor(vault, nav)
  const bucketOf = bucketIn(vault)
  const decisions: Decision[] = []
  const tickets = new Map<string, Ticket>()
  const log = (d: Omit<Decision, 'vault' | 'at'>) => decisions.push({ vault: vault.name, at: nowMs, ...d })

  // ── signals and proposals (same calls as the strategy tab) ────────────────
  const contexts = new Map<string, AssetContext>()
  for (const a of vault.assets) {
    const m = markets.get(a)
    if (!m || !m.svis.length || !m.chain.length) continue
    contexts.set(a, { signals: signalsFor(m, nowMs), chain: m.chain, svis: m.svis })
  }
  const signals = new Map([...contexts].map(([a, c]) => [a, c.signals]))
  const directional = vault.mode === 'directional'
  const D = DIRECTIONAL

  // Directional mode: each asset's trend regime picks its book; the five setups only time entries.
  const regimes: Record<string, Regime> = { ...state.regimes }
  const lastEntry = { ...state.lastEntry }
  const richSince = { ...state.richSince }
  if (directional)
    for (const a of vault.assets) {
      const m = markets.get(a)
      if (!m) continue
      const closes = [...m.history.spot.c]
      const live = m.chain[0]?.index
      if (live !== undefined && m.history.spot.t.length && new Date(m.history.spot.t.at(-1)!).toISOString().slice(0, 10) < new Date(nowMs).toISOString().slice(0, 10)) closes.push(live)
      const r = regimeFor(trendState(closes), regimes[a])
      if (r) regimes[a] = r
    }
  const assetBudget = (nav * D.budgetPct) / 100 / vault.assets.length
  const enabled = new Set<string>(vault.sleeves)
  const single = directional
    ? [...contexts].flatMap(([a, c]) => (regimes[a] ? (directionalProposal(c, regimes[a]!, assetBudget, nowSec) ?? []) : []))
    : [...contexts.values()].flatMap((c) => proposalsFor(c, settings, nowSec)).filter((p) => enabled.has(p.sleeve))
  const pairs = !directional && enabled.has('relativeValue')
    ? vault.pairs.flatMap(([a, b]) => {
        const ca = contexts.get(a)
        const cb = contexts.get(b)
        const ha = markets.get(a)?.history
        const hb = markets.get(b)?.history
        if (!ca || !cb || !ha || !hb) return []
        return relativeValue(ca, cb, returnCorrelation(ha, hb), settings, nowSec) ?? []
      })
    : []
  const proposals = [...single, ...pairs]
  const byId = new Map(proposals.map((p) => [p.id, p]))

  const quotes = new Map<string, OptionPoint>()
  const spots = new Map<string, number>()
  for (const m of markets.values()) {
    for (const p of m.chain) quotes.set(p.name, p)
    const s = m.chain[0]?.index ?? m.history.spot.c.at(-1)
    if (s !== undefined) spots.set(m.asset, s)
  }
  const specs = new Map<string, InstrumentSpec>([...markets.values()].flatMap((m) => [...m.specs]))
  const trades = [...markets.values()].flatMap((m) => m.trades ?? [])

  // ── shadow orders placed earlier: filled, expired, or still resting ───────
  const shadows: ShadowOrder[] = []
  for (const o of state.shadows ?? []) {
    const r = shadowFilled(o, trades, quotes.get(o.name))
    if (!r.filled && nowMs < o.expiresAt) {
      shadows.push(o)
      continue
    }
    const at = r.at ?? nowMs
    log({
      kind: 'fill',
      id: o.id,
      sleeve: o.sleeve,
      assets: [o.asset],
      reason: r.filled ? `a resting ${o.side} at ${o.limit} would have filled` : `a resting ${o.side} at ${o.limit} did not fill within ${SHADOW_TTL_MS / 3_600_000}h`,
      fill: {
        name: o.name,
        stage: o.stage,
        side: o.side,
        amount: o.amount,
        limit: o.limit,
        touch: o.touch,
        filled: r.filled,
        waitMin: Math.round((at - o.placedAt) / 60_000),
        savedUsd: r.filled ? Math.abs(o.touch - o.limit) * o.amount : 0,
      },
    })
  }

  // ── exits first, so freed risk is available to new entries ────────────────
  let positions = [...state.book.positions]
  const entryGaps = { ...state.entryGaps }
  for (const [i, pos] of positions.entries()) {
    if (pos.closedAt !== undefined) continue
    const mark = markPosition(pos, quotes, spots, nowSec)
    if (mark.legs.some((l) => l.missing)) {
      log({ kind: 'skip', id: pos.id, sleeve: pos.sleeve, assets: pos.assets, reason: 'cannot mark every leg: holding', pnl: mark.pnlExit })
      continue
    }
    const gapNow = byId.get(proposalIdOf(pos))?.metrics?.gapPct
    const maxValue = pos.sleeve === 'bull' || pos.sleeve === 'bear' ? bookMaxValue(pos.legs, parseOptionName) : 0
    const takeProfit = maxValue > 0 && mark.pnlExit + pos.debit >= D.takeProfitShare * maxValue
    const reasons = [...mark.alerts, ...signalExits(pos, signals, gapNow, entryGaps[pos.id]), ...(takeProfit ? [`take profit: worth ${Math.round(((mark.pnlExit + pos.debit) / maxValue) * 100)}% of the maximum payoff`] : [])]
    if (!reasons.length) continue
    positions[i] = closePosition(pos, mark, nowMs, reasons[0]!)
    delete entryGaps[pos.id]
    shadows.push(...exitShadows(pos, mark, nowMs))
    log({ kind: 'close', id: pos.id, sleeve: pos.sleeve, assets: pos.assets, reason: reasons.join('; '), pnl: mark.pnlExit, signals: signalSnapshot(signals.get(pos.assets[0]!)) })
  }

  // ── entries ───────────────────────────────────────────────────────────────
  const openIds = () => new Set(positions.filter((p) => p.closedAt === undefined).map(proposalIdOf))
  for (const p of proposals.filter((x) => x.triggered)) {
    const base = { id: p.id, sleeve: p.sleeve, assets: p.assets, signals: signalSnapshot(signals.get(p.assets[0]!)) }
    if (halted) {
      log({ ...base, kind: 'skip', reason: 'vault halted in the registry' })
      continue
    }
    if (openIds().has(p.id)) continue // already holding this trade: nothing to decide
    let units = p.units
    if (directional) {
      const a = p.assets[0]!
      // One book per asset at a time, one entry per cooldown: spend stays within the monthly budget.
      if (positions.some((x) => x.closedAt === undefined && x.assets[0] === a && (x.sleeve === 'bull' || x.sleeve === 'bear'))) continue
      if (lastEntry[a] !== undefined && nowMs - lastEntry[a]! < D.cooldownDays * 86_400_000) continue
      const z = signals.get(a)?.vrp.z
      if (z !== undefined && z >= D.richZ) {
        richSince[a] ??= nowMs
        const waited = (nowMs - richSince[a]!) / 86_400_000
        if (waited < D.maxWaitDays) {
          log({ ...base, kind: 'skip', reason: `options rich (VRP z ${z.toFixed(2)} ≥ ${D.richZ}): waiting, day ${Math.floor(waited) + 1} of ${D.maxWaitDays}` })
          continue
        }
        units = Number((p.units * D.richSize).toPrecision(2))
      }
    }
    const ticket = buildTicket(p, units, specs, settings, { ...state.book, positions }, bucketOf)
    // Size beyond the top of book is an execution route (RFQ), not a reason to skip the trade.
    const failed = ticket.checks.filter((c) => !c.ok && c.label !== BOOK_DEPTH)
    if (failed.length) {
      log({ ...base, kind: 'skip', reason: failed.map((c) => `${c.label}: ${c.detail}`).join('; '), ticket: ticketSummary(ticket) })
      continue
    }
    const pos = openFromProposal(p, units, nowMs)
    positions = [...positions, pos]
    if (directional) {
      lastEntry[p.assets[0]!] = nowMs
      delete richSince[p.assets[0]!]
    }
    tickets.set(pos.id, ticket)
    shadows.push(...entryShadows(pos, p, nowMs))
    if (p.metrics?.gapPct !== undefined) entryGaps[pos.id] = p.metrics.gapPct
    const rfq = ticket.legs.filter((l) => l.rfq).length
    log({ ...base, kind: 'open', id: pos.id, reason: `signal on and every ticket check passes${rfq ? `; ${rfq} leg${rfq > 1 ? 's' : ''} larger than the top of book: RFQ` : ''}`, ticket: ticketSummary(ticket) })
  }

  const open = positions.filter((p) => p.closedAt === undefined)
  log({
    kind: 'cycle',
    reason: `${contexts.size}/${vault.assets.length} assets live, ${proposals.filter((p) => p.triggered).length} of ${proposals.length} signals on, ${open.length} open, ${shadows.length} shadow orders resting`,
  })

  return { state: { version: 1, book: { ...state.book, positions }, entryGaps, shadows, regimes, lastEntry, richSince }, decisions, proposals, tickets }
}

export interface FillStats {
  key: string
  orders: number
  filled: number
  medianWaitMin?: number
  savedUsd: number
}

/** Fill rate of shadow orders from journal records, grouped by `groupBy`. */
export function fillStats(decisions: Decision[], groupBy: (d: Decision) => string): FillStats[] {
  const groups = new Map<string, Decision[]>()
  for (const d of decisions) if (d.kind === 'fill' && d.fill) groups.set(groupBy(d), [...(groups.get(groupBy(d)) ?? []), d])
  return [...groups].map(([key, ds]) => {
    const waits = ds.filter((d) => d.fill!.filled).map((d) => d.fill!.waitMin).sort((a, b) => a - b)
    return {
      key,
      orders: ds.length,
      filled: waits.length,
      medianWaitMin: waits.length ? waits[waits.length >> 1] : undefined,
      savedUsd: ds.reduce((s, d) => s + d.fill!.savedUsd, 0),
    }
  })
}
