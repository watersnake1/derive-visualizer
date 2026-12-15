/**
 * Experiment 1, part 2: does a different VRP forecast improve the strategy? Each variant rebuilds
 * the point-in-time signals and is scored against the current (HAR) signals with the regression
 * test's rule, per vault and on all 12 assets, at 1 and 2 vol pts. Logged to research/trials.jsonl.
 *
 *   pnpm tsx scripts/experiments/forecastStrategy.ts
 */
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildDays, type Day, type ForecastModel } from '../../src/domain/backtest'
import { STRATEGY_ASSETS, type AssetHistory } from '../../src/domain/history'
import { compare, COST_LEVELS, currentConfig, scoreVault } from '../../src/domain/research'
import { RV_PAIRS } from '../../src/domain/sleeves'
import { VAULTS, type VaultSpec } from '../../src/domain/vaults'
import { OUT_DIR } from '../historyJob'

const histories = new Map(STRATEGY_ASSETS.map((a) => [a as string, JSON.parse(readFileSync(join(OUT_DIR, `${a}.json`), 'utf8')) as AssetHistory]))
const daysFor = (f: ForecastModel) => new Map<string, Day[]>([...histories].map(([a, h]) => [a, buildDays(h, { forecast: f })]))
// All 12 assets as one pseudo-vault (scored on all sleeves and pairs): more trades, same rule.
const ALL: VaultSpec = { ...VAULTS.PRIME, name: 'PRIME', assets: [...STRATEGY_ASSETS], pairs: RV_PAIRS, buckets: {} }
const targets: [string, VaultSpec][] = [['PRIME', VAULTS.PRIME], ['RWA', VAULTS.RWA], ['ALL-12', ALL]]
const cfg = currentConfig()
const cfgFor = (v: VaultSpec) => ({ ...cfg, sleeves: { ...cfg.sleeves, [v.name]: [...v.sleeves] } })
const pct = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(2)}%`
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

const base = daysFor('har')
for (const variant of ['harDebiased', 'rv30'] as ForecastModel[]) {
  const days = daysFor(variant)
  console.log(`\n=== VRP against ${variant} (vs HAR)`)
  for (const [label, v] of targets)
    for (const cost of COST_LEVELS) {
      const b = scoreVault(v, base, cfgFor(v), cost)
      const c = scoreVault(v, days, cfgFor(v), cost)
      const r = compare(b, c)
      const sleeves = ['sellVol', 'buyConvexity', 'relativeValue'].map((s) => `${s} ${pct(sum(b.bySleeve[s] ?? []))}→${pct(sum(c.bySleeve[s] ?? []))}`).join(' · ')
      console.log(`${label.padEnd(6)} @${cost}pt ${r.pass ? 'PASS' : 'FAIL'}  mean/30d ${pct(r.baseline.mean)} → ${pct(r.candidate.mean)}  better ${r.better}/${r.blocks} worse ${r.worse}  trades ${b.trades}→${c.trades}`)
      console.log(`        totals: ${sleeves}${r.reasons.length ? `\n        ${r.reasons.join('; ')}` : ''}`)
      appendFileSync(join(process.cwd(), 'research', 'trials.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), kind: 'experiment', name: 'vrp-forecast', variant, target: label, costPts: cost, pass: r.pass, baseline: r.baseline, candidate: r.candidate, better: r.better, worse: r.worse, blocks: r.blocks })}\n`)
    }
}
