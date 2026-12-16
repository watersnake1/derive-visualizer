/**
 * Experiment 6: hold spot alongside the books (trade-off 4).
 *
 * Hypothesis (written before results): the books only pay when a move arrives inside a window, so
 * in a steady rally they participate little. A linear position (perps, the vault can't hold spot)
 * gives that participation. Held unconditionally it breaks the downside goal (breakeven-ish when
 * BTC falls >10%), so the interesting versions follow the same trend regime as the books: long in a
 * bull regime, flat or short in a bear one. Chop should cost: every regime flip trades the perp.
 *
 * Costs: 0.05% of notional per trade (0.03% taker fee plus spread), funding 10% a year paid on a
 * long and received on a short (Derive's crypto perps averaged about that over the last 180 days).
 * Exposure is a fixed % of NAV, equal across the vault's assets, not compounded.
 *
 *   pnpm tsx scripts/experiments/spot.ts [paths=100]
 */
import type { Day } from '../../src/domain/backtest'
import { regimeFor, trendState, type Regime } from '../../src/domain/directional'
import { scoreHistory, scoreScenarios, type Overlay, type Variant } from './directionalHarness'

const N = Number(process.argv[2] ?? 100)
const TRADE_COST = 0.0005
const FUNDING_APR = 0.1

type Mode = 'hold' | 'long/flat' | 'long/short'

/** Daily P&L of a perp position of `weight` × NAV, split equally across the vault's assets. */
export function perpOverlay(weight: number, mode: Mode, fundingApr = FUNDING_APR): Overlay {
  return (vault, days, p, from) => {
    const rows: { d: string; navPct: number }[] = []
    const size = (weight * 100) / vault.assets.length // % of NAV per asset
    for (const a of vault.assets) {
      const ds: Day[] = days.get(a) ?? []
      let regime: Regime | undefined
      let pos = 0
      for (let i = 0; i < ds.length - 1; i++) {
        const day = ds[i]!
        const trend = day.closes && day.ci !== undefined ? trendState(day.closes.slice(Math.max(0, day.ci - Math.max(p.fastDays, p.slowDays)), day.ci + 1), p) : day.trend
        regime = regimeFor(trend, regime)
        if (from && day.d < from) continue // the vault is funded at `from`
        if (!regime) continue
        const target = mode === 'hold' ? 1 : regime === 'bull' ? 1 : mode === 'long/short' ? -1 : 0
        let pnl = -Math.abs(target - pos) * size * TRADE_COST
        pos = target
        const years = (ds[i + 1]!.t - day.t) / (365 * 86_400_000)
        pnl += pos * size * (ds[i + 1]!.spot / day.spot - 1) - pos * size * fundingApr * years
        rows.push({ d: day.d, navPct: pnl })
      }
    }
    return rows
  }
}

const BASE = 'books only (current)'
const VARIANTS: Record<string, Variant> = {
  [BASE]: {},
  'hold 25%': { overlay: perpOverlay(0.25, 'hold') },
  'hold 50%': { overlay: perpOverlay(0.5, 'hold') },
  'trend 25% long/flat': { overlay: perpOverlay(0.25, 'long/flat') },
  'trend 50% long/flat': { overlay: perpOverlay(0.5, 'long/flat') },
  'trend 25% long/short': { overlay: perpOverlay(0.25, 'long/short') },
  'trend 50% long/short': { overlay: perpOverlay(0.5, 'long/short') },
}
scoreHistory('spot', VARIANTS, BASE)
scoreScenarios('spot', VARIANTS, N, BASE)
