/**
 * Shared scoring for directional-book experiments (research/experiments.md #3 onwards):
 *
 *  1. Real history: each variant against the current settings with the regression rule (mean per 30
 *     days, blocks better vs worse, worst block), for both vaults at 1 and 2 vol pts.
 *  2. Simulated 6-month PRIME scenarios (scenarioSim.ts): the same random paths for every variant,
 *     reported as the median, 10th and 90th percentile return, and the median change vs current.
 *
 * A variant is directional parameters plus an optional overlay: extra P&L by day (e.g. a spot or
 * perp position), in % of NAV, added to the books' returns.
 */
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildDays, type Day } from '../../src/domain/backtest'
import { DIRECTIONAL, type DirectionalParams } from '../../src/domain/directional'
import type { AssetHistory } from '../../src/domain/history'
import { compare, currentConfig, directionalTrades, scoreVault, type VaultScore } from '../../src/domain/research'
import { VAULTS, type VaultSpec } from '../../src/domain/vaults'
import { OUT_DIR } from '../historyJob'
import { makeSimulator, rng, type Waypoint } from './scenarioSim'

export type Overlay = (vault: VaultSpec, days: Map<string, Day[]>, p: DirectionalParams, from?: string) => { d: string; navPct: number }[]

export interface Variant {
  params?: Partial<DirectionalParams>
  overlay?: Overlay
}

export const pct = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(1)}%`
export const q = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))]!

const S = { btc: 44_000, eth: 1_300 }
export const SCENARIOS: Record<string, Waypoint[]> = {
  'rally to 98k/2000': [{ day: 0, ...S }, { day: 182, btc: 98_000, eth: 2_000 }],
  '+50%': [{ day: 0, ...S }, { day: 182, btc: 66_000, eth: 1_950 }],
  'flat (chop)': [{ day: 0, ...S }, { day: 182, ...S }],
  '-30%': [{ day: 0, ...S }, { day: 182, btc: 30_800, eth: 910 }],
  'V: -25% by day 60, then +50%': [{ day: 0, ...S }, { day: 60, btc: 33_000, eth: 975 }, { day: 182, btc: 66_000, eth: 1_950 }],
}

function withOverlay(score: VaultScore, rows: { d: string; navPct: number }[]): VaultScore {
  const total = score.total.map((x, k) => {
    const b = score.blocks[k]!
    return x + rows.filter((r) => Date.parse(r.d) >= b.start && Date.parse(r.d) < b.end).reduce((a, r) => a + r.navPct, 0)
  })
  return { ...score, total }
}

export interface HistoryRow {
  variant: string
  vault: string
  costPts: number
  pass: boolean
  mean: number
  worst: number
  reasons: string[]
}

export function scoreHistory(name: string, variants: Record<string, Variant>, baseline = 'current'): HistoryRow[] {
  const log = (e: object) => appendFileSync(join(process.cwd(), 'research', 'trials.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), kind: 'experiment', name, ...e })}\n`)
  const assets = [...new Set(Object.values(VAULTS).flatMap((v) => v.assets))]
  const real = new Map(assets.map((a) => [a, buildDays(JSON.parse(readFileSync(join(OUT_DIR, `${a}.json`), 'utf8')) as AssetHistory)]))
  const cfg = currentConfig()
  const rows: HistoryRow[] = []
  console.log(`1) Real history, regression rule vs '${baseline}', mean per 30 days`)
  for (const [vname, v] of Object.entries(variants)) {
    const line: string[] = []
    for (const vault of Object.values(VAULTS))
      for (const cost of [1, 2]) {
        const score = (x: Variant) => {
          const p = { ...DIRECTIONAL, ...x.params }
          const s = scoreVault(vault, real, { ...cfg, directional: p }, cost)
          return x.overlay ? withOverlay(s, x.overlay(vault, real, p)) : s
        }
        const c = compare(score(variants[baseline] ?? {}), score(v))
        line.push(`${vault.name}@${cost} ${c.pass ? 'PASS' : 'FAIL'} ${pct(c.candidate.mean)} (worst ${pct(c.candidate.worst)})`)
        rows.push({ variant: vname, vault: vault.name, costPts: cost, pass: c.pass, mean: c.candidate.mean, worst: c.candidate.worst, reasons: c.reasons })
        if (vname !== baseline) log({ variant: vname, data: 'history', vault: vault.name, costPts: cost, pass: c.pass, baseline: c.baseline, candidate: c.candidate, worse: c.worse, better: c.better })
      }
    console.log(`   ${vname.padEnd(24)} ${line.join(' · ')}`)
  }
  return rows
}

export interface ScenarioRow {
  variant: string
  scenario: string
  median: number
  p10: number
  p90: number
  medianDelta: number
  betterShare: number
  spent: number
}

export function scoreScenarios(name: string, variants: Record<string, Variant>, paths: number, baseline = 'current'): ScenarioRow[] {
  const log = (e: object) => appendFileSync(join(process.cwd(), 'research', 'trials.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), kind: 'experiment', name, ...e })}\n`)
  const { simulate, start } = makeSimulator()
  const rows: ScenarioRow[] = []
  console.log(`\n2) Simulated 6 months from ${start} (${paths} paths each, 1 vol pt), PRIME % of NAV: median [p10, p90] · median change vs '${baseline}' on the same paths`)
  for (const [scenario, points] of Object.entries(SCENARIOS)) {
    const gauss = rng(7)
    const results: Record<string, number[]> = Object.fromEntries(Object.keys(variants).map((k) => [k, []]))
    const spent: Record<string, number[]> = Object.fromEntries(Object.keys(variants).map((k) => [k, []]))
    for (let n = 0; n < paths; n++) {
      const sim = simulate(points, gauss)
      const days = new Map<string, Day[]>([['BTC', buildDays(sim.BTC)], ['ETH', buildDays(sim.ETH)]])
      for (const [vname, v] of Object.entries(variants)) {
        const p = { ...DIRECTIONAL, ...v.params }
        const ts = directionalTrades(VAULTS.PRIME, days, p, 1).filter((t) => t.entry >= start)
        const extra = v.overlay ? v.overlay(VAULTS.PRIME, days, p, start).reduce((a, r) => a + r.navPct, 0) : 0
        results[vname]!.push(ts.reduce((a, t) => a + t.navPct, 0) + extra)
        spent[vname]!.push(ts.reduce((a, t) => a + t.spendPct, 0))
      }
    }
    console.log(`   ${scenario}`)
    const base = results[baseline]!
    for (const vname of Object.keys(variants)) {
      const r = results[vname]!
      const diff = r.map((x, i) => x - base[i]!)
      const row = { variant: vname, scenario, median: q(r, 0.5), p10: q(r, 0.1), p90: q(r, 0.9), medianDelta: q(diff, 0.5), betterShare: diff.filter((d) => d > 0.01).length / paths, spent: q(spent[vname]!, 0.5) }
      rows.push(row)
      console.log(`     ${vname.padEnd(24)} ${pct(row.median).padStart(7)} [${pct(row.p10)}, ${pct(row.p90)}]  Δ ${pct(row.medianDelta)} (better on ${Math.round(100 * row.betterShare)}% of paths)  premium ${pct(row.spent)}`)
      if (vname !== baseline) log({ variant: vname, data: 'simulated', scenario, paths, median: row.median, p10: row.p10, p90: row.p90, medianDelta: row.medianDelta })
    }
  }
  return rows
}
