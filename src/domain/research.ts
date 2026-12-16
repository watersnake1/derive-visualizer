import { runPair, runSleeve, type BacktestSleeve, type Day, type SimTrade } from './backtest'
import { DIRECTIONAL, type DirectionalParams } from './directional'
import { runDirectional, type DirTrade } from './directionalBacktest'
import { DEFAULT_SETTINGS, EXITS, THRESHOLDS, type Exits, type Thresholds } from './sleeves'
import { VAULTS, type TradeSleeve, type VaultMode, type VaultSpec } from './vaults'

/**
 * Research harness: score strategy settings on non-overlapping 30-day blocks of the backtest, and
 * compare a candidate against the accepted settings like a regression test. A change passes only if
 * it does at least as well on average, in most blocks, and in the worst block, at every cost level.
 */

export interface StrategyConfig {
  thresholds: Thresholds
  exits: Exits
  /** Enabled setups per vault (weight 1; everything else 0). Used in neutral mode. */
  sleeves: Record<VaultSpec['name'], TradeSleeve[]>
  /** What each vault runs; absent = neutral (configs accepted before directional mode). */
  modes?: Record<VaultSpec['name'], VaultMode>
  directional?: DirectionalParams
}

export const currentConfig = (): StrategyConfig => ({
  thresholds: { ...THRESHOLDS },
  exits: { ...EXITS },
  sleeves: { PRIME: [...VAULTS.PRIME.sleeves], RWA: [...VAULTS.RWA.sleeves] },
  modes: { PRIME: VAULTS.PRIME.mode, RWA: VAULTS.RWA.mode },
  directional: { ...DIRECTIONAL },
})

const DAY_MS = 86_400_000
export const BLOCK_DAYS = 30
export const COST_LEVELS = [1, 2]

export interface Block {
  start: number
  end: number
}

/** Non-overlapping 30-day blocks counted back from the last day with data. */
export function blocksFor(days: Day[][]): Block[] {
  const ts = days.flat().map((d) => d.t)
  if (!ts.length) return []
  const end = Math.max(...ts) + DAY_MS
  const start = Math.min(...ts)
  const n = Math.floor((end - start) / DAY_MS / BLOCK_DAYS)
  return Array.from({ length: n }, (_, k) => ({ start: end - (n - k) * BLOCK_DAYS * DAY_MS, end: end - (n - k - 1) * BLOCK_DAYS * DAY_MS }))
}

/** % of NAV at risk per trade: convexity buys are sized by premium, everything else by max loss. */
export const sizePct = (s: BacktestSleeve) => (s === 'buyConvexity' ? DEFAULT_SETTINGS.premiumPct : DEFAULT_SETTINGS.riskPct)

export function sleeveTrades(vault: Pick<VaultSpec, 'assets' | 'pairs'>, days: Map<string, Day[]>, s: BacktestSleeve, thresholds: Thresholds, exits: Exits, costPts: number): SimTrade[] {
  const p = { costPts, includeFees: true, thresholds, exits }
  return s === 'relativeValue'
    ? vault.pairs.flatMap(([a, b]) => (days.has(a) && days.has(b) ? runPair(a, b, days.get(a)!, days.get(b)!, p) : []))
    : vault.assets.flatMap((a) => (days.has(a) ? runSleeve(s, a, days.get(a)!, p) : []))
}

/** Return per block (% of NAV), trades assigned to the block they were entered in. */
export function blockReturns(trades: SimTrade[], blocks: Block[], s: BacktestSleeve, weight = 1): number[] {
  const out = blocks.map(() => 0)
  for (const t of trades) {
    const at = Date.parse(t.entry)
    const k = blocks.findIndex((b) => at >= b.start && at < b.end)
    if (k >= 0) out[k]! += t.r * sizePct(s) * weight
  }
  return out
}

export interface VaultScore {
  vault: VaultSpec['name']
  costPts: number
  blocks: Block[]
  /** Total return per block, and per setup. */
  total: number[]
  bySleeve: Record<string, number[]>
  trades: number
}

/** Directional trades for a vault: each asset with data gets an equal share of the monthly budget. */
export function directionalTrades(vault: Pick<VaultSpec, 'assets'>, days: Map<string, Day[]>, p: DirectionalParams, costPts: number): DirTrade[] {
  const live = vault.assets.filter((a) => days.get(a)?.length)
  return live.flatMap((a) => runDirectional(a, days.get(a)!, 1 / vault.assets.length, costPts, p))
}

export function scoreVault(vault: VaultSpec, days: Map<string, Day[]>, cfg: StrategyConfig, costPts: number): VaultScore {
  const blocks = blocksFor(vault.assets.flatMap((a) => days.get(a) ?? []).length ? vault.assets.map((a) => days.get(a) ?? []) : [])
  if ((cfg.modes?.[vault.name] ?? 'neutral') === 'directional') {
    // Configs accepted before a parameter existed get its default (the behaviour they were accepted with).
    const trades = directionalTrades(vault, days, { ...DIRECTIONAL, ...cfg.directional }, costPts)
    const bySleeve: Record<string, number[]> = {}
    for (const book of ['bull', 'bear'] as const) {
      bySleeve[book] = blocks.map((b) => trades.filter((t) => t.book === book && Date.parse(t.entry) >= b.start && Date.parse(t.entry) < b.end).reduce((a, t) => a + t.navPct, 0))
    }
    const total = blocks.map((_, k) => bySleeve.bull![k]! + bySleeve.bear![k]!)
    return { vault: vault.name, costPts, blocks, total, bySleeve, trades: trades.length }
  }
  const enabled = new Set(cfg.sleeves[vault.name])
  const bySleeve: Record<string, number[]> = {}
  let trades = 0
  for (const s of vault.sleeves) {
    if (s === 'relativeValue' && !vault.pairs.length) continue
    const ts = enabled.has(s) ? sleeveTrades(vault, days, s, cfg.thresholds, cfg.exits, costPts) : []
    trades += ts.length
    bySleeve[s] = blockReturns(ts, blocks, s)
  }
  const total = blocks.map((_, k) => Object.values(bySleeve).reduce((a, r) => a + r[k]!, 0))
  return { vault: vault.name, costPts, blocks, total, bySleeve, trades }
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)

export interface Comparison {
  vault: string
  costPts: number
  pass: boolean
  baseline: { mean: number; worst: number }
  candidate: { mean: number; worst: number }
  better: number
  worse: number
  blocks: number
  reasons: string[]
}

/** Tolerance for "not worse" in a block or the worst block (% of NAV per 30 days). */
export const TOLERANCE = 0.05

export function compare(base: VaultScore, cand: VaultScore): Comparison {
  const diffs = cand.total.map((c, k) => c - base.total[k]!)
  const better = diffs.filter((d) => d > TOLERANCE).length
  const worse = diffs.filter((d) => d < -TOLERANCE).length
  const b = { mean: mean(base.total), worst: Math.min(0, ...base.total) }
  const c = { mean: mean(cand.total), worst: Math.min(0, ...cand.total) }
  const reasons: string[] = []
  if (c.mean < b.mean - 1e-9) reasons.push(`mean 30-day return falls from ${b.mean.toFixed(2)}% to ${c.mean.toFixed(2)}%`)
  if (worse > better) reasons.push(`worse in ${worse} of ${diffs.length} blocks, better in ${better}`)
  if (c.worst < b.worst - TOLERANCE) reasons.push(`worst block falls from ${b.worst.toFixed(2)}% to ${c.worst.toFixed(2)}%`)
  return { vault: base.vault, costPts: base.costPts, pass: !reasons.length, baseline: b, candidate: c, better, worse, blocks: diffs.length, reasons }
}

export function compareConfigs(days: Map<string, Day[]>, baseline: StrategyConfig, candidate: StrategyConfig): Comparison[] {
  return Object.values(VAULTS).flatMap((v) => COST_LEVELS.map((cost) => compare(scoreVault(v, days, baseline, cost), scoreVault(v, days, candidate, cost))))
}

// ── tuning: purged, blocked cross-validation ──────────────────────────────────

export type Grid = Partial<Record<keyof Thresholds | keyof Exits, number[]>>

export function expandGrid(g: Grid): Record<string, number>[] {
  return Object.entries(g).reduce<Record<string, number>[]>((acc, [k, vs]) => acc.flatMap((p) => (vs ?? []).map((v) => ({ ...p, [k]: v }))), [{}])
}

function apply(cfg: StrategyConfig, p: Record<string, number>): { thresholds: Thresholds; exits: Exits } {
  const thresholds = { ...cfg.thresholds }
  const exits = { ...cfg.exits }
  for (const [k, v] of Object.entries(p)) {
    if (k in thresholds) (thresholds as Record<string, number>)[k] = v
    else if (k in exits) (exits as Record<string, number>)[k] = v
    else throw new Error(`unknown parameter ${k}`)
  }
  return { thresholds, exits }
}

export interface FoldResult {
  block: number
  baseline: number
  tuned: number
  picks: Record<string, { params: Record<string, number>; weight: number }>
}

/**
 * For each held-out block: per setup, pick parameters from `grids` and a weight in {0, 1, 2} on the
 * other blocks (trades overlapping the held-out block purged), then score the held-out block.
 * A change must beat the current settings on the training blocks by `margin` and rest on ≥ 3 trades.
 */
export function crossValidate(vault: VaultSpec, days: Map<string, Day[]>, cfg: StrategyConfig, grids: Partial<Record<BacktestSleeve, Grid>>, costPts: number, margin = 0.1): FoldResult[] {
  const blocks = blocksFor(vault.assets.map((a) => days.get(a) ?? []))
  const sleeves = vault.sleeves.filter((s) => s !== 'relativeValue' || vault.pairs.length)
  const cache = new Map<string, SimTrade[]>()
  const tradesFor = (s: BacktestSleeve, p: Record<string, number>) => {
    const k = `${s}|${JSON.stringify(p)}`
    if (!cache.has(k)) {
      const { thresholds, exits } = apply(cfg, p)
      cache.set(k, sleeveTrades(vault, days, s, thresholds, exits, costPts))
    }
    return cache.get(k)!
  }
  const training = (ts: SimTrade[], s: BacktestSleeve, held: number) => {
    const hb = blocks[held]!
    const kept = ts.filter((t) => !(Date.parse(t.entry) < hb.end && Date.parse(t.exit) >= hb.start))
    return blockReturns(kept, blocks, s).filter((_, k) => k !== held)
  }
  return blocks.map((_, held) => {
    let baseline = 0
    let tuned = 0
    const picks: FoldResult['picks'] = {}
    for (const s of sleeves) {
      const base = tradesFor(s, {})
      baseline += cfg.sleeves[vault.name].includes(s) ? blockReturns(base, blocks, s)[held]! : 0
      let best = { p: {} as Record<string, number>, train: training(base, s, held) }
      for (const p of expandGrid(grids[s] ?? {})) {
        const ts = tradesFor(s, p)
        const tr = training(ts, s, held)
        if (ts.length >= 3 && mean(tr) > mean(best.train) + (Object.keys(best.p).length ? 0 : margin)) best = { p, train: tr }
      }
      const m = mean(best.train)
      const sd = Math.sqrt(best.train.reduce((a, x) => a + (x - m) ** 2, 0) / Math.max(1, best.train.length - 1))
      const t = sd > 0 ? m / (sd / Math.sqrt(best.train.length)) : 0
      const weight = m <= 0 ? 0 : t >= 2 ? 2 : 1
      picks[s] = { params: best.p, weight }
      tuned += weight * blockReturns(tradesFor(s, best.p), blocks, s)[held]!
    }
    return { block: held, baseline, tuned, picks }
  })
}
