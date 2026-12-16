/**
 * Experiment 4: the premium budget (trade-off 1).
 *
 * Hypothesis (written before results): a flat budget is leverage. Every book's P&L scales with it, so
 * the mean and the worst block scale together and the regression rule should reject any change in
 * either direction; it is a risk-appetite choice, not an improvement. A budget that leans on the vol
 * signal (spend more when options are cheap, skip when rich) changes *which* books get the money
 * and could improve return per unit of premium.
 *
 *   pnpm tsx scripts/experiments/budget.ts [paths=100]
 */
import { scoreHistory, scoreScenarios, type Variant } from './directionalHarness'

const N = Number(process.argv[2] ?? 100)
// Baseline: the settings this experiment started from (rich options → wait 7 days, then half size).
const BASE = 'half size when rich'
const VARIANTS: Record<string, Variant> = {
  [BASE]: { params: { richSize: 0.5 } },
  'budget 2.5%/mo': { params: { richSize: 0.5, budgetPct: 2.5 } },
  'budget 7.5%/mo': { params: { richSize: 0.5, budgetPct: 7.5 } },
  'budget 10%/mo': { params: { richSize: 0.5, budgetPct: 10 } },
  'budget 15%/mo': { params: { richSize: 0.5, budgetPct: 15 } },
  'cheap ×1.5': { params: { richSize: 0.5, cheapSize: 1.5 } },
  'cheap ×2': { params: { richSize: 0.5, cheapSize: 2 } },
  'rich: skip the month': { params: { richSize: 0 } },
  'rich: skip, z ≥ 0.5': { params: { richSize: 0, richZ: 0.5 } },
  'rich: skip, z ≥ 1.5': { params: { richSize: 0, richZ: 1.5 } },
  'rich: wait until fair': { params: { richSize: 0.5, maxWaitDays: 365 } },
  'rich: wait 14d, half': { params: { richSize: 0.5, maxWaitDays: 14 } },
  'cheap ×2, rich skip': { params: { cheapSize: 2, richSize: 0 } },
}
scoreHistory('budget', VARIANTS, BASE)
scoreScenarios('budget', VARIANTS, N, BASE)
