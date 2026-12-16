/**
 * Scoring for the research harness and the regression test: both vaults against 1× spot on the
 * Deribit history, and the rule a change has to pass against the accepted settings.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { backtest, backtestStart, COSTS, maxDrawdown, OPTIONS, parseSeries, PERPS, seriesUntil, SIGNAL, WEIGHTS, windowStats, type Series } from '../src/domain/trend'
import { VAULTS, type VaultSpec } from '../src/domain/vaults'

export const ACCEPTED_PATH = join(process.cwd(), 'research', 'accepted.json')
export const TRIALS_PATH = join(process.cwd(), 'research', 'trials.jsonl')

export function loadSeries(): Series[] {
  return Object.keys(WEIGHTS).map((a) => parseSeries(JSON.parse(readFileSync(join(process.cwd(), 'public', 'data', 'trend', `${a}.json`), 'utf8'))))
}

export interface Score {
  /** NAV multiple over the test. */
  final: number
  maxDrawdown: number
  /** Share of 90-day uptrend / downtrend windows (spot ±20%) where the vault beat spot. */
  beatsUp: number
  beatsDown: number
}

export interface Scores {
  from: string
  to: string
  spot: Score
  vaults: Record<VaultSpec['name'], Score>
}

/** Both vaults and spot from the first day the options vault can price calls, to the last close. */
export function scoreAll(series: Series[]): Scores {
  const from = backtestStart(series, 'options')
  const spot = backtest(series, 'spot', from)
  const score = (r: ReturnType<typeof backtest>): Score => {
    const w = windowStats(r, spot, 90)
    return { final: r.nav.at(-1)!, maxDrawdown: maxDrawdown(r.nav), beatsUp: w.up.beatShare, beatsDown: w.down.beatShare }
  }
  const vaults = Object.fromEntries(Object.values(VAULTS).map((v) => [v.name, score(backtest(series, v.strategy, from, { side: v.side }))])) as Scores['vaults']
  return { from: spot.dates[0]!, to: spot.dates[spot.nav.length - 1]!, spot: score(spot), vaults }
}

export const currentConfig = () => ({ signal: SIGNAL, perps: PERPS, options: OPTIONS, costs: COSTS, weights: WEIGHTS })

export interface Accepted {
  acceptedAt: string
  why: string
  /** Last close in the data the settings were accepted on: comparisons use data up to here. */
  dataEnd: string
  config: ReturnType<typeof currentConfig>
  scores: Scores
}

export const loadAccepted = (): Accepted => JSON.parse(readFileSync(ACCEPTED_PATH, 'utf8')) as Accepted

/**
 * A change passes only if, for each vault, on the data the accepted settings were judged on, it
 * ends at least as high (within 1%), its worst fall is not more than 2 points deeper, and it beats
 * spot in uptrends and in downtrends at least as often (within 3 points).
 */
export const TOLERANCE = { final: 0.01, maxDrawdown: 0.02, beats: 0.03 }

export function compare(accepted: Scores, candidate: Scores): { vault: string; pass: boolean; reasons: string[] }[] {
  return Object.keys(accepted.vaults).map((name) => {
    const a = accepted.vaults[name as VaultSpec['name']]
    const c = candidate.vaults[name as VaultSpec['name']]
    const reasons: string[] = []
    const pct = (x: number) => `${(x * 100).toFixed(1)}%`
    if (c.final < a.final * (1 - TOLERANCE.final)) reasons.push(`ends at ${c.final.toFixed(3)}× instead of ${a.final.toFixed(3)}×`)
    if (c.maxDrawdown < a.maxDrawdown - TOLERANCE.maxDrawdown) reasons.push(`worst fall ${pct(c.maxDrawdown)} instead of ${pct(a.maxDrawdown)}`)
    if (c.beatsUp < a.beatsUp - TOLERANCE.beats) reasons.push(`beats spot in ${pct(c.beatsUp)} of uptrends instead of ${pct(a.beatsUp)}`)
    if (c.beatsDown < a.beatsDown - TOLERANCE.beats) reasons.push(`beats spot in ${pct(c.beatsDown)} of downtrends instead of ${pct(a.beatsDown)}`)
    return { vault: name, pass: !reasons.length, reasons }
  })
}

/** The current settings scored on the data the accepted settings were judged on. */
export const scoreOnAcceptedData = (series: Series[], accepted: Accepted) => scoreAll(series.map((s) => seriesUntil(s, accepted.dataEnd)))
