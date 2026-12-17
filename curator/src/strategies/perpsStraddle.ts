import { flipHistory, isStrongFlip, pickStraddle, STRADDLE, straddleQty, upperMedian } from '../../../src/domain/overlay'
import { TAKER_RATE, FEE_CAP, BASE_FEE } from '../../../src/domain/fees'
import { perpTarget, regimeHistory, WEIGHTS, type Regime } from '../../../src/domain/trend'
import { completedCloses } from '../../../src/domain/vaultCycle'
import { closeDayOf, perpName, scaledBook, signalReason, way } from './common'
import type { Note, StraddleMemo, Strategy, StrategyContext, StrategyMemory, StrategyOutput } from './types'

/**
 * BULL_PERPS_STRADDLE: bull perps (1.5× long each half while the asset trends up) plus the
 * long-volatility overlay of src/domain/overlay.ts. On a trend change, in either direction, at least
 * 2× as strong as the median of the asset's earlier changes, it buys an at-the-money straddle for
 * 7.5% of NAV (expiry closest to 30 days) and holds it to Derive's cash settlement. While straddles
 * are open the perps are sized on NAV minus their premium.
 *
 * The trend and the flip strengths are read from one long close series per asset: the repo's
 * Deribit history (public/data/trend) up to the first live close, then Derive's daily index closes.
 * That is the series the published backtest used, extended live.
 */
const ASSETS = Object.keys(WEIGHTS)

/** History before the first live close, then the live completed closes. */
export function longCloses(ctx: StrategyContext, asset: string): number[] {
  const live = completedCloses(ctx.markets.get(asset)!, ctx.nowMs)
  const first = live[0]?.t ?? Number.POSITIVE_INFINITY
  const hist = (ctx.history?.get(asset) ?? []).filter((x) => x.t < first)
  return [...hist, ...live].map((x) => x.c)
}

const legFee = (index: number, price: number) => Math.min(TAKER_RATE * index, FEE_CAP * price)

export const perpsStraddleStrategy: Strategy = {
  id: 'BULL_PERPS_STRADDLE',
  label: 'Bull Prime Perps + Straddle',
  description:
    'Bull Prime Perps (1.5× long BTC and ETH perps on each half of NAV while the asset trends up) plus a long-volatility overlay: on an unusually strong trend change it buys a ~30-day at-the-money straddle for 7.5% of NAV and holds it to expiry.',
  side: 'long',
  assets: ASSETS,
  weights: WEIGHTS,
  universe: 'PRIME',
  needs: { perp: true, options: true, history: true },
  limits: { maxExposureBps: 15_000, maxPremiumBps: Math.round(2 * STRADDLE.premiumFrac * 10_000) },
  run(ctx: StrategyContext): StrategyOutput {
    const memory: StrategyMemory = structuredClone(ctx.memory)
    const notes: Note[] = []
    const nowSec = ctx.nowMs / 1000
    const closeDay = closeDayOf(ctx.markets, ASSETS, ctx.nowMs)
    const newDay = closeDay !== undefined && closeDay !== memory.signalDay
    const targets = scaledBook(ctx.memory.book, ctx.shares, ctx.nowMs)
    const straddles: Record<string, StraddleMemo> = { ...(memory.straddles ?? {}) }
    const pending = new Set(newDay ? [] : (memory.pending ?? []))

    // expired straddles: Derive cash-settles them, the premium is no longer reserved
    for (const [a, s] of Object.entries(straddles)) {
      if (s.expiry > nowSec) continue
      delete straddles[a]
      notes.push({ kind: 'expiry', asset: a, reason: `straddle ${s.call} / ${s.put} expired: Derive cash-settles it (cost $${s.premiumUsd.toFixed(2)})` })
    }

    // the signal and the overlay trigger, once per new close
    if (newDay) {
      for (const a of ASSETS) {
        const closes = longCloses(ctx, a)
        const r: Regime | undefined = regimeHistory(closes).at(-1)
        if (!r) continue
        const before = memory.regimes[a]
        memory.regimes[a] = r
        const flips = flipHistory(closes)
        const last = flips.at(-1)
        let extra = ''
        if (last && last.i === closes.length - 1) {
          const prior = flips.slice(0, -1).map((f) => f.strength)
          const ratio = prior.length ? last.strength / upperMedian(prior) : NaN
          const strong = isStrongFlip(last.strength, prior)
          extra = ` · change strength ${ratio.toFixed(2)}× the median of ${prior.length} earlier changes${strong ? ' · STRONG' : ''}`
          if (strong) {
            if (straddles[a]) extra += ' · a straddle is already open on this asset'
            else pending.add(a)
          }
        }
        notes.push({ kind: 'signal', asset: a, reason: signalReason(closes, r, before, closeDay!, extra) })
      }
      memory.signalDay = closeDay
    }

    // buy straddles the trigger asked for (retried until the next close if nothing suitable is listed)
    let bought = false
    for (const a of [...pending]) {
      const m = ctx.markets.get(a)
      if (!m || straddles[a]) {
        pending.delete(a)
        continue
      }
      const pick = m.chain ? pickStraddle(m.chain, nowSec) : undefined
      if (!pick) {
        notes.push({ kind: 'skip', asset: a, reason: `strong trend change but no straddle listed ${STRADDLE.minTenorDays}–${STRADDLE.maxTenorDays} days out with both legs offered: retrying until the next close` })
        continue
      }
      const qty = straddleQty(ctx.navUsd, pick, m.index)
      if (!(qty > 0)) continue
      const premiumUsd = qty * (pick.call.ask + pick.put.ask + legFee(m.index, pick.call.ask) + legFee(m.index, pick.put.ask)) + 2 * BASE_FEE
      targets[pick.call.name] = qty
      targets[pick.put.name] = qty
      straddles[a] = { call: pick.call.name, put: pick.put.name, strike: pick.strike, expiry: pick.expiry, qty, premiumUsd, shares: ctx.shares, opened: closeDay ?? memory.signalDay ?? '' }
      pending.delete(a)
      bought = true
      notes.push({ kind: 'target', asset: a, reason: `buy ${qty.toPrecision(4)} straddles at ${pick.strike} (${Math.round((pick.expiry - nowSec) / 86_400)} days, index ${m.index.toFixed(0)}), premium $${premiumUsd.toFixed(2)} = ${((premiumUsd / ctx.navUsd) * 100).toFixed(1)}% of NAV` })
    }

    // perps: at each close, and whenever a straddle was just bought (its premium comes out of the perp book)
    if (newDay || bought || !ctx.memory.book) {
      const reserved = Object.values(straddles).reduce((acc, s) => acc + s.premiumUsd * (s.shares > 0 ? ctx.shares / s.shares : 1), 0)
      for (const a of ASSETS) {
        const m = ctx.markets.get(a)
        const r = memory.regimes[a]
        if (!m || !r) continue
        const amt = perpTarget(r, Math.max(0, ctx.navUsd - reserved), WEIGHTS[a] ?? 0, m.index, 'long')
        if (amt !== 0) targets[perpName(a)] = amt
        else delete targets[perpName(a)]
        notes.push({ kind: 'target', asset: a, reason: amt !== 0 ? `trend ${way(r)}: long ${amt.toPrecision(4)} ${perpName(a)} (1.5× its half of NAV${reserved > 0 ? ` less $${reserved.toFixed(0)} of straddle premium` : ''})` : `trend ${way(r)}: perps flat` })
      }
    }

    memory.straddles = straddles
    if (!Object.keys(straddles).length) delete memory.straddles
    if (pending.size) memory.pending = [...pending]
    else delete memory.pending
    memory.book = { shares: ctx.shares, amounts: targets }
    return { targets, memory, notes, newDay }
  },
}
