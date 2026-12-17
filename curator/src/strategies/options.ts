import { activeRegime, OPTIONS, optionQty, optionType, pickOption, WEIGHTS, type Side } from '../../../src/domain/trend'
import { heldOption, isExpired, readSignal, scaledBook, way } from './common'
import type { Strategy, StrategyContext, StrategyOutput } from './types'

/**
 * BULL_OPTIONS / BEAR_OPTIONS: at-the-money calls (bull) or puts (bear) on 2× each half of NAV,
 * about 60 days out (the listed expiry closest to 60 in 45–75 days), bought when the asset trends
 * the vault's way and sold when it turns. Premium is capped at maxPremiumBps of the half. An expired
 * option is re-bought if the trend still holds. The same rules as runCycle in src/domain/vaultCycle.ts.
 */
export function optionsStrategy(side: Side): Strategy {
  const bull = side === 'long'
  const assets = Object.keys(WEIGHTS)
  const type = optionType(side)
  const kind = type === 'C' ? 'calls' : 'puts'
  const maxPremiumBps = 4_000
  return {
    id: bull ? 'BULL_OPTIONS' : 'BEAR_OPTIONS',
    label: bull ? 'Bull Prime Options' : 'Bear Prime Options',
    description: `BTC and ETH, half of NAV each. While an asset trends ${bull ? 'up' : 'down'}, holds at-the-money ${kind} on twice its half, about 60 days out; USDC otherwise. Signal read at the daily 00:00 UTC close.`,
    side,
    assets,
    weights: WEIGHTS,
    universe: 'PRIME',
    needs: { perp: false, options: true, history: false },
    limits: { maxExposureBps: 20_000, maxPremiumBps },
    run(ctx: StrategyContext): StrategyOutput {
      const sig = readSignal(ctx, assets)
      const notes = sig.notes
      const nowSec = ctx.nowMs / 1000
      const targets = scaledBook(ctx.memory.book, ctx.shares, ctx.nowMs)
      const pending = new Set(sig.memory.pending ?? [])
      for (const a of assets) {
        const m = ctx.markets.get(a)
        const r = sig.memory.regimes[a]
        if (!m || !r) continue
        const on = r === activeRegime(side)
        let held = heldOption(targets, a, ctx.nowMs)
        if (held && !on && sig.newDay) {
          delete targets[held]
          notes.push({ kind: 'target', asset: a, reason: `trend ${way(r)}: sell the ${kind} (${held})` })
          held = undefined
          continue
        }
        const expired = Object.keys(ctx.memory.book?.amounts ?? {}).filter((n) => n.startsWith(`${a}-`) && isExpired(n, ctx.nowMs))
        for (const n of expired) notes.push({ kind: 'expiry', asset: a, reason: `${n} expired: Derive cash-settles it` })
        if (held || !on || !(sig.newDay || expired.length || pending.has(a) || !ctx.memory.book)) continue
        const pick = m.chain ? pickOption(m.chain, nowSec, type) : undefined
        if (!pick) {
          pending.add(a)
          notes.push({ kind: 'skip', asset: a, reason: `trend ${way(r)} but no listed ${kind.slice(0, -1)} fits (${OPTIONS.minTenorDays}–${OPTIONS.maxTenorDays} days, at the money): retrying` })
          continue
        }
        const w = WEIGHTS[a] ?? 0
        let qty = optionQty(ctx.navUsd, w, m.index)
        const cap = (maxPremiumBps / 10_000) * ctx.navUsd * w
        if (qty * pick.ask > cap) qty = cap / pick.ask
        targets[pick.name] = qty
        pending.delete(a)
        notes.push({ kind: 'target', asset: a, reason: `trend ${way(r)}: buy ${qty.toPrecision(4)} ${pick.name} (${((qty * m.index) / (ctx.navUsd * w)).toFixed(2)}× its half, ${Math.round((pick.expiry - nowSec) / 86_400)} days, premium ${(((qty * pick.ask) / ctx.navUsd) * 100).toFixed(1)}% of NAV)` })
      }
      const memory = { ...sig.memory, book: { shares: ctx.shares, amounts: targets } }
      if (pending.size) memory.pending = [...pending]
      else delete memory.pending
      return { targets, memory, notes, newDay: sig.newDay }
    },
  }
}
