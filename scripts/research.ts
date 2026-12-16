/**
 * Research harness for the trend vaults: both vaults against holding spot on Deribit's daily BTC/ETH
 * history, and the current settings against the accepted ones (research/accepted.json).
 *
 *   pnpm research                     # plain summary and the regression check
 *   pnpm research --accept "why"      # make the current settings the accepted baseline
 *   pnpm trend:data                   # refresh the history first (public/data/trend)
 */
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { backtest, backtestStart, maxDrawdown, yearlyReturns } from '../src/domain/trend'
import { VAULTS } from '../src/domain/vaults'
import { ACCEPTED_PATH, compare, currentConfig, loadAccepted, loadSeries, scoreAll, scoreOnAcceptedData, TRIALS_PATH, type Accepted } from './trendResearch'

const argv = process.argv.slice(2)
const series = loadSeries()
const from = backtestStart(series, 'options')
const pct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(0)}%`
const usd = (x: number) => `$${Math.round(x).toLocaleString('en-US')}`

const rows = [
  { name: 'Spot 50/50 (buy and hold)', r: backtest(series, 'spot', from) },
  ...Object.values(VAULTS).map((v) => ({ name: v.label, r: backtest(series, v.strategy, from, { side: v.side }) })),
]
const years = yearlyReturns(rows[0]!.r).map((y) => y.year)
console.log(`$10,000 invested ${rows[0]!.r.dates[0]}, worth on ${rows[0]!.r.dates.at(-1)}, worst fall, and return by calendar year\n`)
console.log(`${''.padEnd(30)}${'worth'.padStart(10)}${'worst'.padStart(8)}${years.map((y) => y.padStart(8)).join('')}`)
for (const { name, r } of rows) console.log(`${name.padEnd(30)}${usd(10_000 * r.nav.at(-1)!).padStart(10)}${pct(maxDrawdown(r.nav)).padStart(8)}${yearlyReturns(r).map((y) => pct(y.ret).padStart(8)).join('')}`)

const now = scoreAll(series)
console.log('\nHow often each vault beat spot over 90-day windows (spot up / down more than 20%)')
for (const v of Object.values(VAULTS)) console.log(`  ${v.label.padEnd(28)} uptrends ${pct(now.vaults[v.name].beatsUp).slice(1)}, downtrends ${pct(now.vaults[v.name].beatsDown).slice(1)}`)

if (argv.includes('--accept')) {
  const why = argv[argv.indexOf('--accept') + 1]
  if (!why || why.startsWith('--')) throw new Error('--accept needs a reason: pnpm research --accept "why"')
  const accepted: Accepted = { acceptedAt: new Date().toISOString(), why, dataEnd: now.to, config: currentConfig(), scores: now }
  writeFileSync(ACCEPTED_PATH, `${JSON.stringify(accepted, null, 2)}\n`)
  appendFileSync(TRIALS_PATH, `${JSON.stringify({ at: accepted.acceptedAt, kind: 'accept', why, dataEnd: now.to, config: accepted.config, scores: now })}\n`)
  console.log(`\naccepted as the baseline (data to ${now.to}): ${why}`)
} else if (existsSync(ACCEPTED_PATH)) {
  const accepted = loadAccepted()
  const results = compare(accepted.scores, scoreOnAcceptedData(series, accepted))
  console.log(`\nRegression check against the settings accepted ${accepted.acceptedAt.slice(0, 10)} (data to ${accepted.dataEnd})`)
  for (const r of results) console.log(`  ${r.vault.padEnd(14)} ${r.pass ? 'PASS' : 'FAIL'}${r.reasons.length ? ` — ${r.reasons.join('; ')}` : ''}`)
  appendFileSync(TRIALS_PATH, `${JSON.stringify({ at: new Date().toISOString(), kind: 'check', config: currentConfig(), results })}\n`)
} else console.log('\nno accepted baseline yet: pnpm research --accept "why"')
