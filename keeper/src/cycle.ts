import { closePosition, markPosition, openFromProposal, type PaperBook, type PaperPosition } from '../../src/domain/paper'
import { computeSignals, returnCorrelation, type AssetSignals } from '../../src/domain/signals'
import { EXITS, proposalsFor, relativeValue, type AssetContext, type Proposal, type StrategySettings } from '../../src/domain/sleeves'
import { buildTicket, type InstrumentSpec, type Ticket } from '../../src/domain/ticket'
import type { OptionPoint } from '../../src/domain/types'
import type { AssetMarket } from './market'
import type { VaultSpec } from './vaults'

/**
 * One keeper cycle for one vault, as a pure function: market data and the current book in,
 * decisions and the next book out. The same domain code as the strategy tab decides what to open
 * (proposals, ticket checks, risk limits) and the same exit rules as the backtest decide what to close.
 */

export interface KeeperState {
  version: 1
  book: PaperBook
  /** Relative-value gap (%) at entry, by position id: the exit fires when it shrinks enough. */
  entryGaps: Record<string, number>
}

export const emptyState = (): KeeperState => ({ version: 1, book: { version: 1, positions: [], equity: [] }, entryGaps: {} })

export type DecisionKind = 'open' | 'close' | 'skip' | 'cycle'

export interface Decision {
  kind: DecisionKind
  vault: string
  at: number
  /** Proposal id for open/skip, position id for close. */
  id?: string
  sleeve?: string
  assets?: string[]
  reason: string
  ticket?: Pick<Ticket, 'units' | 'netPremium' | 'fees' | 'maxLoss'> & { legs: Pick<Ticket['legs'][number], 'name' | 'side' | 'amount' | 'limitPrice' | 'tif' | 'rfq'>[] }
  pnl?: number
  signals?: Record<string, number | undefined>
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

const liveSignals = (m: AssetMarket, nowMs: number) => computeSignals({ history: m.history, svis: m.svis, nowMs, chain: m.chain, flow24: m.flow24 })

export interface CycleOutput {
  state: KeeperState
  decisions: Decision[]
  proposals: Proposal[]
}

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

const ticketSummary = (t: Ticket): Decision['ticket'] => ({
  units: t.units,
  netPremium: t.netPremium,
  fees: t.fees,
  maxLoss: t.maxLoss,
  legs: t.legs.map(({ name, side, amount, limitPrice, tif, rfq }) => ({ name, side, amount, limitPrice, tif, rfq })),
})

const signalSnapshot = (s: AssetSignals | undefined) =>
  s && { vrp: s.vrp.value, vrpZ: s.vrp.z, skew: s.skew.value, skewZ: s.skew.z, term: s.term.value, termZ: s.term.z, spreadPts: s.spreadPts }

export function runCycle({ vault, nowMs, nav, markets, state, halted = false, signalsFor = liveSignals }: CycleInput): CycleOutput {
  const nowSec = nowMs / 1000
  const settings = settingsFor(vault, nav)
  const decisions: Decision[] = []
  const log = (d: Omit<Decision, 'vault' | 'at'>) => decisions.push({ vault: vault.name, at: nowMs, ...d })

  // ── signals and proposals (same calls as the strategy tab) ────────────────
  const contexts = new Map<string, AssetContext>()
  for (const a of vault.assets) {
    const m = markets.get(a)
    if (!m || !m.svis.length || !m.chain.length) continue
    const signals = signalsFor(m, nowMs)
    contexts.set(a, { signals, chain: m.chain, svis: m.svis })
  }
  const signals = new Map([...contexts].map(([a, c]) => [a, c.signals]))
  const enabled = new Set<string>(vault.sleeves)
  const single = [...contexts.values()].flatMap((c) => proposalsFor(c, settings, nowSec)).filter((p) => enabled.has(p.sleeve))
  const pairs = enabled.has('relativeValue')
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
    const reasons = [...mark.alerts, ...signalExits(pos, signals, gapNow, entryGaps[pos.id])]
    if (!reasons.length) continue
    positions[i] = closePosition(pos, mark, nowMs, reasons[0]!)
    delete entryGaps[pos.id]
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
    const ticket = buildTicket(p, p.units, specs, settings, { ...state.book, positions })
    const failed = ticket.checks.filter((c) => !c.ok)
    if (failed.length) {
      log({ ...base, kind: 'skip', reason: failed.map((c) => `${c.label}: ${c.detail}`).join('; '), ticket: ticketSummary(ticket) })
      continue
    }
    const pos = openFromProposal(p, p.units, nowMs)
    positions = [...positions, pos]
    if (p.metrics?.gapPct !== undefined) entryGaps[pos.id] = p.metrics.gapPct
    log({ ...base, kind: 'open', id: pos.id, reason: 'signal on and every ticket check passes', ticket: ticketSummary(ticket) })
  }

  const open = positions.filter((p) => p.closedAt === undefined)
  log({
    kind: 'cycle',
    reason: `${contexts.size}/${vault.assets.length} assets live, ${proposals.filter((p) => p.triggered).length} of ${proposals.length} signals on, ${open.length} open`,
  })

  return { state: { version: 1, book: { ...state.book, positions }, entryGaps }, decisions, proposals }
}
