import { perpTarget, WEIGHTS, type Side } from '../../../src/domain/trend'
import { perpName, readSignal, scaledBook, way } from './common'
import type { Strategy, StrategyContext, StrategyOutput } from './types'

/**
 * BULL_PERPS / BEAR_PERPS: 1.5× long (bull) or short (bear) perps on each half of NAV while that
 * asset trends the vault's way, flat otherwise. Targets are set at each daily close from NAV; between
 * closes they follow the share count, so deposits and withdrawals resize the book pro rata.
 */
export function perpsStrategy(side: Side): Strategy {
  const bull = side === 'long'
  const assets = Object.keys(WEIGHTS)
  return {
    id: bull ? 'BULL_PERPS' : 'BEAR_PERPS',
    label: bull ? 'Bull Prime Perps' : 'Bear Prime Perps',
    description: bull
      ? 'BTC and ETH, half of NAV each. 1.5× long perps while an asset trends up (close above its 20-day-ago close and its 50-day average), USDC otherwise. Rebalanced at the daily 00:00 UTC close.'
      : 'BTC and ETH, half of NAV each. 1.5× short perps while an asset trends down (close below its 20-day-ago close and its 50-day average), USDC otherwise. Rebalanced at the daily 00:00 UTC close.',
    side,
    assets,
    weights: WEIGHTS,
    universe: 'PRIME',
    needs: { perp: true, options: false, history: false },
    limits: { maxExposureBps: 15_000, maxPremiumBps: 0 },
    run(ctx: StrategyContext): StrategyOutput {
      const sig = readSignal(ctx, assets)
      const notes = sig.notes
      let targets = scaledBook(ctx.memory.book, ctx.shares, ctx.nowMs)
      if (sig.newDay || !ctx.memory.book) {
        targets = {}
        for (const a of assets) {
          const m = ctx.markets.get(a)
          const r = sig.memory.regimes[a]
          if (!m || !r) continue
          const amt = perpTarget(r, ctx.navUsd, WEIGHTS[a] ?? 0, m.index, side)
          if (amt !== 0) targets[perpName(a)] = amt
          notes.push({ kind: 'target', asset: a, reason: amt !== 0 ? `trend ${way(r)}: ${bull ? 'long' : 'short'} ${Math.abs(amt).toPrecision(4)} ${perpName(a)} (1.5× its half of NAV)` : `trend ${way(r)}: flat` })
        }
      }
      return { targets, memory: { ...sig.memory, book: { shares: ctx.shares, amounts: targets } }, notes, newDay: sig.newDay }
    },
  }
}
