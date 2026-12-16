/**
 * Experiment 5: a ladder of overlapping, longer-dated books (trade-off 2).
 *
 * Hypothesis (written before results): most losses are premium bleed. A 35-day book needs the move
 * to arrive inside its window; at 50% vol a +50% half-year drift is only ~8% a month against a
 * σ√T of ~15%, so most monthly books expire worthless even in a rally. Longer books give a trend
 * time to show up (drift grows with T, noise with √T), and staggering entries spreads the timing
 * risk. Every variant spends the same premium per month: each entry buys budget × cooldown ÷ 28 days.
 * Caveat: the backtest surface is flat in term beyond 30 days, so longer tenors are priced at the
 * 30-day vol (checked against the live chain in the write-up).
 *
 *   pnpm tsx scripts/experiments/ladder.ts [paths=100]
 */
import { scoreHistory, scoreScenarios, type Variant } from './directionalHarness'

const N = Number(process.argv[2] ?? 100)
const BASE = 'current (35d, monthly)'
const VARIANTS: Record<string, Variant> = {
  [BASE]: {},
  '35d, every 14d': { params: { cooldownDays: 14, maxBooks: 3 } },
  '70d, every 56d': { params: { tenorDays: 70, cooldownDays: 56 } },
  '70d ladder, monthly': { params: { tenorDays: 70, maxBooks: 3 } },
  '70d ladder, every 14d': { params: { tenorDays: 70, cooldownDays: 14, maxBooks: 5 } },
  '105d ladder, monthly': { params: { tenorDays: 105, maxBooks: 4 } },
  '105d ladder, every 14d': { params: { tenorDays: 105, cooldownDays: 14, maxBooks: 8 } },
  '140d ladder, monthly': { params: { tenorDays: 140, maxBooks: 5 } },
  // Controls: the ladders spend the full 5%/month; the current rule spends less (a 35-day book
  // blocks the next monthly entry for a week). Same spend without a ladder, and a ladder at 4%:
  'current, 2 books (same spend)': { params: { maxBooks: 2 } },
  '105d ladder at 4%/mo': { params: { tenorDays: 105, maxBooks: 4, budgetPct: 4 } },
  // Rallies need time, crashes are fast: long bull books, short bear books.
  'bull 70d ladder, bear 35d': { params: { bullTenorDays: 70, maxBooks: 3 } },
  'bull 105d ladder, bear 35d': { params: { bullTenorDays: 105, maxBooks: 4 } },
  'bull 105d/14d, bear 35d': { params: { bullTenorDays: 105, cooldownDays: 14, maxBooks: 8 } },
}
scoreHistory('ladder', VARIANTS, BASE)
scoreScenarios('ladder', VARIANTS, N, BASE)
