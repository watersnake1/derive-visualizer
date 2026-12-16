import { describe, expect, it } from 'vitest'
import { compare, loadAccepted, loadSeries, scoreOnAcceptedData } from './trendResearch'

/**
 * The strategy's regression test: on the data the accepted settings were judged on, the current
 * settings must do at least as well for both vaults (research/trendResearch.ts, compare). A change
 * that fails needs `pnpm research --accept "why"`, a deliberate product decision.
 */
describe('trend vaults vs the accepted settings', () => {
  const accepted = loadAccepted()
  const results = compare(accepted.scores, scoreOnAcceptedData(loadSeries(), accepted))
  for (const r of results)
    it(`${r.vault} is no worse than accepted on ${accepted.dataEnd}`, () => {
      expect(r.reasons).toEqual([])
    })
})
