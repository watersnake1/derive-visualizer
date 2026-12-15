/**
 * Experiment 1, part 1: how biased is each 30-day vol forecast against the realised vol that
 * followed? Walk-forward, point in time: every forecast uses closes up to that day only.
 *
 *   pnpm tsx scripts/experiments/forecastBias.ts [ASSETS]
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AssetHistory } from '../../src/domain/history'
import { dayKey } from '../../src/domain/history'
import { harFit, harPredict, realizedVol, type HarModel } from '../../src/domain/signals'
import { OUT_DIR } from '../historyJob'

const H = 30
const assets = (process.argv[2] ?? 'BTC,ETH,SOL,XRP,HYPE,XAUT').split(',')
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
const pts = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}`

for (const a of assets) {
  const h = JSON.parse(readFileSync(join(OUT_DIR, `${a}.json`), 'utf8')) as AssetHistory
  const c = h.spot.c
  const implied = new Map(h.surface.filter((s) => s.atm30 !== undefined).map((s) => [s.d, s.atm30!]))
  let model: HarModel | undefined
  let fitted = -Infinity
  const rows: { d: string; real: number; har: number; rv30: number; long: number; iv?: number }[] = []
  for (let t = 120; t + H < c.length; t++) {
    const closes = c.slice(0, t + 1)
    if (t - fitted >= 30) {
      model = harFit(closes) ?? model
      fitted = t
    }
    const har = model && harPredict(model, closes)
    const rv30 = realizedVol(closes, 30)
    const long = realizedVol(closes, Math.min(365, closes.length - 1))
    const real = realizedVol(c.slice(t, t + H + 1), H)
    if (har === undefined || rv30 === undefined || long === undefined || real === undefined) continue
    rows.push({ d: dayKey(h.spot.t[t]!), real, har, rv30, long, iv: implied.get(dayKey(h.spot.t[t]!)) })
  }
  // Debiased HAR: subtract the mean error of the forecasts whose 30-day outcome was already known.
  const debiased = rows.map((r, i) => {
    const known = rows.slice(Math.max(0, i - H - 90), Math.max(0, i - H))
    return known.length >= 30 ? r.har - mean(known.map((k) => k.har - k.real)) : undefined
  })
  const recent = (r: { d: string }) => r.d >= '2026-06-18'
  const report = (label: string, f: (r: (typeof rows)[number], i: number) => number | undefined, only = (_: (typeof rows)[number]) => true) => {
    const e = rows.flatMap((r, i) => (only(r) && f(r, i) !== undefined ? [f(r, i)! - r.real] : []))
    return e.length ? `${label} bias ${pts(mean(e))} rmse ${(Math.sqrt(mean(e.map((x) => x * x))) * 100).toFixed(1)}` : `${label} n/a`
  }
  console.log(`\n${a}: ${rows.length} forecasts (${rows[0]?.d} → ${rows.at(-1)?.d}), ${rows.filter(recent).length} since 2026-06-18`)
  for (const [name, only] of [['all', () => true], ['since Jun', recent]] as const) {
    console.log(`  ${name.padEnd(9)} ${[report('HAR', (r) => r.har, only), report('HAR-debiased', (_, i) => debiased[i], only), report('rv30', (r) => r.rv30, only), report('1y rv', (r) => r.long, only), report('implied30', (r) => r.iv, only)].join(' · ')}`)
  }
}
