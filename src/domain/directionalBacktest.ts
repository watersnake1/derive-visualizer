import { atmAt, feePerContract, smileVol, type Day } from './backtest'
import { black76, intrinsic } from './black76'
import { coreSpec, DIRECTIONAL, pickSpread, regimeFor, sideRatio, sideSpec, trendState, type DirectionalParams, type Regime, type SpreadPick, type Strike } from './directional'
import type { OptionType } from './types'

/**
 * Point-in-time backtest of the directional books on the reconstructed daily smiles. Strikes come
 * from a fine grid (σ√T / 8 steps) instead of the listed chain; buys pay `costPts` vol over the
 * smile and sells receive `costPts` under it, plus Derive fees. Returns are in % of vault NAV: each
 * asset spends its share of the monthly budget per entry and can lose at most that.
 */

export interface DirTrade {
  asset: string
  book: Regime
  entry: string
  exit: string
  /** Premium spent, % of NAV. */
  spendPct: number
  /** Core payoff multiple at entry. */
  multiple: number
  /** Exit value ÷ entry cost (after fees). */
  valueX: number
  navPct: number
  reason: string
}

const DAY_MS = 86_400_000

interface Leg {
  type: OptionType
  strike: number
  side: 'buy' | 'sell'
  qty: number
}

function price(day: Day, l: Leg, expiryT: number, side: 'buy' | 'sell', costPts: number): number {
  const years = (expiryT - day.t) / (365 * DAY_MS)
  if (years <= 0) return intrinsic(l.type, day.spot, l.strike)
  const vol = smileVol(day.surface, Math.log(l.strike / day.spot), years)
  if (vol === undefined) return intrinsic(l.type, day.spot, l.strike)
  return black76(l.type, day.spot, l.strike, years, Math.max(0.01, vol + ((side === 'buy' ? 1 : -1) * costPts) / 100), 1)
}

function grid(day: Day, type: OptionType, years: number, u: number, costPts: number): Strike[] {
  const out: Strike[] = []
  for (let j = -24; j <= 24; j++) {
    const strike = day.spot * Math.exp((j * u) / 8)
    const leg = { type, strike, side: 'buy' as const, qty: 1 }
    const t = day.t + years * 365 * DAY_MS
    out.push({ strike, buy: price(day, leg, t, 'buy', costPts), sell: price(day, leg, t, 'sell', costPts) })
  }
  return out
}

export function runDirectional(asset: string, days: Day[], share: number, costPts: number, p: DirectionalParams = DIRECTIONAL): DirTrade[] {
  const trades: DirTrade[] = []
  let regime: Regime | undefined
  let lastEntry = -Infinity
  let richSince: number | undefined
  type Pos = { legs: Leg[]; expiryT: number; cost: number; maxValue: number; spend: number; entry: Day; book: Regime; multiple: number }
  let open: Pos[] = []
  const fees = (legs: Leg[], day: Day, px: (l: Leg) => number) => legs.reduce((a, l) => a + l.qty * feePerContract(day.spot, px(l)), 0)
  // Spend per entry keeps the monthly budget: a 14-day cooldown buys half a month's budget each time.
  const perEntry = (p.budgetPct / 100) * share * (p.cooldownDays / 28)

  for (let i = 0; i < days.length; i++) {
    const day = days[i]!
    const trend = day.closes && day.ci !== undefined ? trendState(day.closes.slice(Math.max(0, day.ci - Math.max(p.fastDays, p.slowDays)), day.ci + 1), p) : day.trend
    regime = regimeFor(trend, regime)
    let rebuy = false
    let closedToday = false
    open = open.filter((pos) => {
      const flipped = p.flipExit > 0 && regime !== undefined && regime !== pos.book
      const expired = day.t >= pos.expiryT
      const exitPx = (l: Leg) => price(day, l, pos.expiryT, l.side === 'buy' ? 'sell' : 'buy', expired ? 0 : costPts)
      const value = pos.legs.reduce((a, l) => a + (l.side === 'buy' ? 1 : -1) * l.qty * exitPx(l), 0) - (expired ? 0 : fees(pos.legs, day, exitPx))
      const tp = value >= p.takeProfitShare * pos.maxValue
      if (!(expired || tp || flipped || i === days.length - 1)) return true
      const valueX = value / pos.cost
      trades.push({ asset, book: pos.book, entry: pos.entry.d, exit: day.d, spendPct: pos.spend * 100, multiple: pos.multiple, valueX, navPct: pos.spend * (valueX - 1) * 100, reason: expired ? 'expiry' : tp ? `take profit (${p.takeProfitShare * 100}% of max)` : flipped ? 'regime flip' : 'end of data' })
      closedToday = true
      if (flipped && !expired && !tp && p.flipExit === 1) rebuy = true
      return false
    })
    if (rebuy) lastEntry = -Infinity // buy the new direction now
    else if (closedToday && p.maxBooks <= 1) continue
    if (open.length >= p.maxBooks) continue
    if (!regime || day.t - lastEntry < p.cooldownDays * DAY_MS || i === days.length - 1) continue
    // Timing from the vol signals: wait while options are rich, then buy smaller.
    let size = 1
    if (day.vrpZ !== undefined && day.vrpZ >= p.richZ) {
      richSince ??= day.t
      if (day.t - richSince < p.maxWaitDays * DAY_MS) continue
      size = p.richSize
    }
    richSince = undefined
    if (day.vrpZ !== undefined && day.vrpZ <= p.cheapZ) size = p.cheapSize
    if (size <= 0) {
      lastEntry = day.t // skipped this cycle: the next try is a cooldown away
      continue
    }
    const tenor = regime === 'bull' && p.bullTenorDays > 0 ? p.bullTenorDays : p.tenorDays
    const years = tenor / 365
    const atm = atmAt(day.surface, years)
    if (!atm) continue
    const u = atm * Math.sqrt(years)
    const ct: OptionType = regime === 'bull' ? 'C' : 'P'
    const st: OptionType = regime === 'bull' ? 'P' : 'C'
    const core = pickSpread(grid(day, ct, years, u, costPts), day.spot, u, coreSpec(regime, p))
    const side = pickSpread(grid(day, st, years, u, costPts), day.spot, u, sideSpec(regime, p))
    if (!core?.onTarget || !side) continue
    const ratio = sideRatio(core, side, p)
    const legs: Leg[] = [
      { type: ct, strike: core.long, side: 'buy', qty: 1 },
      { type: ct, strike: core.short, side: 'sell', qty: 1 },
      { type: st, strike: side.long, side: 'buy', qty: ratio },
      { type: st, strike: side.short, side: 'sell', qty: ratio },
    ]
    const expiryT = day.t + tenor * DAY_MS
    const entryPx = (l: Leg) => price(day, l, expiryT, l.side, costPts)
    const cost = legs.reduce((a, l) => a + (l.side === 'buy' ? 1 : -1) * l.qty * entryPx(l), 0) + fees(legs, day, entryPx)
    if (!(cost > 0)) continue
    open.push({ legs, expiryT, cost, maxValue: Math.max(core.width, ratio * side.width), spend: perEntry * size, entry: day, book: regime, multiple: (core as SpreadPick).multiple })
    lastEntry = day.t
  }
  return trades
}
