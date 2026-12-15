/**
 * Experiment 3: a faster regime switch for the directional books.
 *
 * Hypothesis (written before results): the switch lags. It needs the 20-day return and the 50-day
 * average to agree, and a wrong-way book is held to expiry, so the vault stays on the wrong side for
 * up to a month after a turn. Shorter windows and/or selling the book on a flip should help in
 * trending and V-shaped markets, at the cost of whipsaws in flat ones.
 *
 *   pnpm tsx scripts/experiments/regimeSpeed.ts [paths=100]
 */
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildDays, type Day } from '../../src/domain/backtest'
import { DIRECTIONAL, type DirectionalParams } from '../../src/domain/directional'
import type { AssetHistory } from '../../src/domain/history'
import { compare, currentConfig, directionalTrades, scoreVault } from '../../src/domain/research'
import { VAULTS } from '../../src/domain/vaults'
import { OUT_DIR } from '../historyJob'
import { makeSimulator, rng, type Waypoint } from './scenarioSim'

const N = Number(process.argv[2] ?? 100)
const VARIANTS: Record<string, Partial<DirectionalParams>> = {
  'current 20/50': {},
  'windows 10/20': { fastDays: 10, slowDays: 20 },
  'windows 5/10': { fastDays: 5, slowDays: 10 },
  'flip exit': { flipExit: 1 },
  '10/20 + flip exit': { fastDays: 10, slowDays: 20, flipExit: 1 },
  '5/10 + flip exit': { fastDays: 5, slowDays: 10, flipExit: 1 },
  'flip cut, budget kept': { flipExit: 2 },
  '10/20 + flip cut': { fastDays: 10, slowDays: 20, flipExit: 2 },
}
const pct = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(1)}%`
const q = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(p * xs.length))]!
const log = (e: object) => appendFileSync(join(process.cwd(), 'research', 'trials.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), kind: 'experiment', name: 'regime-speed', ...e })}\n`)

// ── 1. real history, regression rule ──────────────────────────────────────────
const assets = [...new Set(Object.values(VAULTS).flatMap((v) => v.assets))]
const real = new Map(assets.map((a) => [a, buildDays(JSON.parse(readFileSync(join(OUT_DIR, `${a}.json`), 'utf8')) as AssetHistory)]))
const cfg = currentConfig()
console.log('1) Real history (Jun 18 → Dec 15), regression rule vs current, mean per 30 days')
for (const [name, over] of Object.entries(VARIANTS)) {
  const row: string[] = []
  for (const v of Object.values(VAULTS))
    for (const cost of [1, 2]) {
      const c = compare(scoreVault(v, real, cfg, cost), scoreVault(v, real, { ...cfg, directional: { ...DIRECTIONAL, ...over } }, cost))
      row.push(`${v.name}@${cost} ${c.pass ? 'PASS' : 'FAIL'} ${pct(c.candidate.mean)}`)
      if (name !== 'current 20/50') log({ variant: name, data: 'history', vault: v.name, costPts: cost, pass: c.pass, baseline: c.baseline, candidate: c.candidate, worse: c.worse, better: c.better })
    }
  console.log(`   ${name.padEnd(20)} ${row.join(' · ')}`)
}

// ── 2. simulated scenarios, same paths for every variant ─────────────────────
const S = { btc: 44_000, eth: 1_300 }
const SCENARIOS: Record<string, Waypoint[]> = {
  'rally to 98k/2000': [{ day: 0, ...S }, { day: 182, btc: 98_000, eth: 2_000 }],
  '+50%': [{ day: 0, ...S }, { day: 182, btc: 66_000, eth: 1_950 }],
  'flat (chop)': [{ day: 0, ...S }, { day: 182, ...S }],
  '-30%': [{ day: 0, ...S }, { day: 182, btc: 30_800, eth: 910 }],
  'V: -25% by day 60, then +50%': [{ day: 0, ...S }, { day: 60, btc: 33_000, eth: 975 }, { day: 182, btc: 66_000, eth: 1_950 }],
}
const { simulate, start } = makeSimulator()
console.log(`\n2) Simulated 6 months from ${start} (${N} paths each, 1 vol pt), PRIME % of NAV: median [p10, p90] · median change vs current on the same paths`)
for (const [scenario, points] of Object.entries(SCENARIOS)) {
  const gauss = rng(7)
  const results: Record<string, number[]> = Object.fromEntries(Object.keys(VARIANTS).map((k) => [k, []]))
  const spent: Record<string, number[]> = Object.fromEntries(Object.keys(VARIANTS).map((k) => [k, []]))
  for (let n = 0; n < N; n++) {
    const sim = simulate(points, gauss)
    const days = new Map<string, Day[]>([['BTC', buildDays(sim.BTC)], ['ETH', buildDays(sim.ETH)]])
    for (const [name, over] of Object.entries(VARIANTS)) {
      const ts = directionalTrades(VAULTS.PRIME, days, { ...DIRECTIONAL, ...over }, 1).filter((t) => t.entry >= start)
      results[name]!.push(ts.reduce((a, t) => a + t.navPct, 0))
      spent[name]!.push(ts.reduce((a, t) => a + t.spendPct, 0))
    }
  }
  console.log(`   ${scenario}`)
  const base = results['current 20/50']!
  for (const name of Object.keys(VARIANTS)) {
    const r = results[name]!
    const diff = r.map((x, i) => x - base[i]!)
    console.log(`     ${name.padEnd(20)} ${pct(q(r, 0.5)).padStart(7)} [${pct(q(r, 0.1))}, ${pct(q(r, 0.9))}]  Δ ${pct(q(diff, 0.5))} (better on ${Math.round((100 * diff.filter((d) => d > 0.01).length) / N)}% of paths)  premium ${pct(q(spent[name]!, 0.5))}`)
    if (name !== 'current 20/50') log({ variant: name, data: 'simulated', scenario, paths: N, median: q(r, 0.5), p10: q(r, 0.1), p90: q(r, 0.9), medianDelta: q(diff, 0.5) })
  }
}
