/**
 * Strategy research harness (see src/domain/research.ts).
 *
 *   pnpm research                    # current settings vs research/accepted.json, per vault and block
 *   pnpm research --sweep [--weights-only]   # purged blocked CV over the parameter grids
 *   pnpm research --accept "why"     # make the current settings the accepted baseline
 *
 * Every run is appended to research/trials.jsonl, so the number of things tried stays on record.
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildDays, type Day } from '../src/domain/backtest'
import type { AssetHistory } from '../src/domain/history'
import { compareConfigs, COST_LEVELS, crossValidate, currentConfig, scoreVault, type Grid, type StrategyConfig } from '../src/domain/research'
import { VAULTS } from '../src/domain/vaults'
import { OUT_DIR } from './historyJob'

const DIR = join(process.cwd(), 'research')
const ACCEPTED = join(DIR, 'accepted.json')
const TRIALS = join(DIR, 'trials.jsonl')

export function loadDays(): Map<string, Day[]> {
  const assets = [...new Set(Object.values(VAULTS).flatMap((v) => v.assets))]
  return new Map(assets.map((a) => [a, buildDays(JSON.parse(readFileSync(join(OUT_DIR, `${a}.json`), 'utf8')) as AssetHistory)]))
}
export const loadAccepted = (): StrategyConfig & { acceptedAt: string; note: string } => JSON.parse(readFileSync(ACCEPTED, 'utf8'))

const GRIDS: Record<string, Grid> = {
  sellVol: { vrpZ: [0.5, 0.75, 1, 1.25, 1.5, 2], sellVolTakeProfit: [0.3, 0.5, 0.75], maxTermForSelling: [0, 2, 4], closeDaysLeft: [5, 7, 10] },
  buyConvexity: { vrpZ: [0.5, 0.75, 1, 1.25, 1.5, 2], buyConvexityTakeProfit: [0.5, 1, 2] },
  skew: { skewZ: [1, 1.25, 1.5, 2, 2.5], maxRealizedSkew: [1.1, 1.25, 1.5], skewStop: [0.3, 0.5, 0.75], closeDaysLeft: [5, 7, 10] },
  calendar: { termZ: [0.5, 0.75, 1, 1.5, 2] },
  relativeValue: { rvGap: [0.1, 0.15, 0.2, 0.25, 0.3], rvGapClose: [0.25, 0.5, 0.75], closeDaysLeft: [5, 7, 10] },
}

const argv = process.argv.slice(2)
const pct = (x: number) => `${x >= 0 ? '+' : ''}${x.toFixed(2)}%`
const log = (entry: object) => appendFileSync(TRIALS, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)
const days = loadDays()
const current = currentConfig()

if (argv.includes('--accept')) {
  const note = argv[argv.indexOf('--accept') + 1] ?? ''
  if (!note || note.startsWith('--')) throw new Error('say why: pnpm research --accept "reason"')
  writeFileSync(ACCEPTED, `${JSON.stringify({ ...current, acceptedAt: new Date().toISOString().slice(0, 10), note }, null, 2)}\n`)
  log({ kind: 'accept', note, config: current })
  console.log(`accepted the current settings: ${note}`)
} else if (argv.includes('--sweep')) {
  const weightsOnly = argv.includes('--weights-only')
  const grids = weightsOnly ? {} : GRIDS
  const tried = Object.values(grids).reduce((n, g) => n + Object.values(g).reduce((m, vs) => m * (vs?.length ?? 1), 1), 0)
  for (const v of Object.values(VAULTS))
    for (const cost of COST_LEVELS) {
      const folds = crossValidate(v, days, current, grids, cost)
      const mb = folds.reduce((a, f) => a + f.baseline, 0) / folds.length
      const mt = folds.reduce((a, f) => a + f.tuned, 0) / folds.length
      const wins = folds.filter((f) => f.tuned > f.baseline + 1e-9).length
      const pass = mt > mb && wins > folds.length / 2
      console.log(`${v.name} @${cost}pt  ${folds.length} folds  current ${pct(mb)}/30d  tuned ${pct(mt)}/30d  better in ${wins}/${folds.length}  ${pass ? 'PASS' : 'FAIL'}`)
      for (const f of folds) console.log(`   B${f.block + 1}  ${pct(f.baseline)} → ${pct(f.tuned)}   ${Object.entries(f.picks).map(([s, p]) => `${s}:w${p.weight}${Object.keys(p.params).length ? ` ${JSON.stringify(p.params)}` : ''}`).join(' ')}`)
      log({ kind: 'sweep', vault: v.name, costPts: cost, weightsOnly, configsTried: tried, folds: folds.length, current: mb, tuned: mt, wins, pass })
    }
} else {
  const accepted = loadAccepted()
  for (const v of Object.values(VAULTS)) {
    const s = scoreVault(v, days, current, 1)
    console.log(`${v.name} @1pt · ${s.blocks.length} blocks · ${s.trades} trades`)
    for (const [sleeve, r] of Object.entries(s.bySleeve)) console.log(`   ${sleeve.padEnd(14)} ${r.map(pct).join(' ')}`)
    console.log(`   ${'total'.padEnd(14)} ${s.total.map(pct).join(' ')}`)
  }
  const results = compareConfigs(days, accepted, current)
  for (const c of results) console.log(`${c.vault} @${c.costPts}pt vs accepted (${accepted.acceptedAt}): ${c.pass ? 'PASS' : 'FAIL'} ${pct(c.baseline.mean)} → ${pct(c.candidate.mean)} per 30d${c.reasons.length ? ` — ${c.reasons.join('; ')}` : ''}`)
  log({ kind: 'compare', results: results.map(({ vault, costPts, pass, baseline, candidate }) => ({ vault, costPts, pass, baseline, candidate })) })
}
