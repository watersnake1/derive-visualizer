/**
 * Strategy regression test. The settings in code (THRESHOLDS, EXITS, each vault's setups) are
 * compared with research/accepted.json on the committed history, in 30-day blocks, at 1 and 2 vol
 * points of spread. A change must do at least as well on average, in most blocks and in the worst
 * block. To adopt a change that fails on purpose, run `pnpm research --accept "why"` and commit the
 * updated accepted.json (the trial log keeps the record).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildDays } from '../src/domain/backtest'
import type { AssetHistory } from '../src/domain/history'
import { compare, compareConfigs, currentConfig, type StrategyConfig, type VaultScore } from '../src/domain/research'
import { VAULTS } from '../src/domain/vaults'

const root = process.cwd()
const days = new Map(
  [...new Set(Object.values(VAULTS).flatMap((v) => v.assets))].map((a) => [
    a,
    buildDays(JSON.parse(readFileSync(join(root, 'public', 'data', 'history', `${a}.json`), 'utf8')) as AssetHistory),
  ]),
)
const accepted = JSON.parse(readFileSync(join(root, 'research', 'accepted.json'), 'utf8')) as StrategyConfig

describe('strategy regression', () => {
  it('current settings do no worse than the accepted ones, out of sample by 30-day block', () => {
    const failures = compareConfigs(days, accepted, currentConfig()).filter((c) => !c.pass)
    expect(failures.map((f) => `${f.vault} @${f.costPts}pt: ${f.reasons.join('; ')}`)).toEqual([])
  })
})

describe('compare', () => {
  const score = (total: number[]): VaultScore => ({ vault: 'PRIME', costPts: 1, blocks: total.map(() => ({ start: 0, end: 0 })), total, bySleeve: {}, trades: 0 })

  it('passes identical results and clear improvements', () => {
    expect(compare(score([1, -1, 0]), score([1, -1, 0])).pass).toBe(true)
    expect(compare(score([1, -1, 0]), score([1.5, -0.5, 0])).pass).toBe(true)
  })

  it('fails a lower mean, more worse blocks than better, or a deeper worst block', () => {
    expect(compare(score([1, 1, 1]), score([0.9, 0.9, 0.9])).reasons[0]).toContain('mean')
    expect(compare(score([1, 1, 1, 1]), score([3, 0.5, 0.5, 0.5])).reasons.join()).toContain('worse in 3 of 4')
    expect(compare(score([1, -1, 1]), score([3, -2, 1])).reasons.join()).toContain('worst block')
  })
})
