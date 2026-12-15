import { describe, expect, it } from 'vitest'
import { black76 } from './black76'
import type { AssetSignals } from './signals'
import { buyConvexity, calendar, DEFAULT_SETTINGS, EXITS, relativeValue, sellVol, skewTrade, structurePnl, type AssetContext } from './sleeves'
import type { SviParams } from './svi'
import type { OptionPoint } from './types'

const NOW = 1_800_000_000
const VOL = 0.6

/** A flat-vol chain quoted ±1 vol point around the model. */
function chainFor(asset: string, spot: number, dtes = [7, 21, 30]): { chain: OptionPoint[]; svis: SviParams[] } {
  const chain: OptionPoint[] = []
  const svis: SviParams[] = []
  for (const dte of dtes) {
    const expiry = NOW + dte * 86_400
    const t = dte / 365
    // Flat SVI: w = a = VOL² · τ.
    svis.push({ expiry, a: VOL * VOL * t, b: 0, rho: 0, m: 0, sigma: 0.1, fwd: spot, refTau: t, timestamp: NOW })
    for (let k = 0.5; k <= 1.5001; k += 0.05) {
      const strike = Math.round(spot * k * 100) / 100
      for (const type of ['C', 'P'] as const) {
        const px = (v: number) => black76(type, spot, strike, t, v, 1)
        chain.push({
          name: `${asset}-${dte}-${strike}-${type}`, strike, expiry, tYears: t, dte, type,
          delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0,
          markIv: VOL, bidIv: VOL - 0.01, askIv: VOL + 0.01,
          forward: spot, df: 1, mark: px(VOL), bid: px(VOL - 0.01), ask: px(VOL + 0.01), bidSize: 5, askSize: 5,
          index: spot, openInterest: 0,
        })
      }
    }
  }
  return { chain, svis }
}

function signals(asset: string, over: Partial<AssetSignals> = {}): AssetSignals {
  return {
    asset, spot: 100, surface: { d: '2027-01-01', atm7: VOL, atm30: VOL, rr25: 0, bf25: 0, n: 3, source: 'svi' },
    rvForecast: VOL, rv30: VOL, vrp: { value: 0, z: 0 }, skew: { value: 0, z: 0 }, realizedSkew: 1, wing: {}, realizedKurtosis: 0,
    term: { value: 0, z: 0 }, flow: {}, vault: {}, carry: {}, quoteEdge: {}, spreadPts: 2, trend: {},
    surfaceDays: 100, spotDays: 1000, confidence: 'high', ...over,
  }
}

const ctx = (asset: string, over: Partial<AssetSignals> = {}, spot = 100): AssetContext => ({ ...chainFor(asset, spot), signals: signals(asset, over) })

describe('sellVol', () => {
  it('builds a credit iron condor with capped loss and only triggers when vol is rich', () => {
    const quiet = sellVol(ctx('X'), DEFAULT_SETTINGS, NOW)!
    expect(quiet.triggered).toBe(false)
    const p = sellVol(ctx('X', { vrp: { value: 8, z: 1.6 } }), DEFAULT_SETTINGS, NOW)!
    expect(p.triggered).toBe(true)
    expect(p.legs.map((l) => `${l.side}${l.point.type}`)).toEqual(['buyP', 'sellP', 'sellC', 'buyC'])
    expect(p.debit).toBeLessThan(0) // a credit
    const put = p.legs.filter((l) => l.point.type === 'P').map((l) => l.point.strike)
    const call = p.legs.filter((l) => l.point.type === 'C').map((l) => l.point.strike)
    const widest = Math.max(put[1]! - put[0]!, call[1]! - call[0]!)
    expect(p.maxLoss).toBeCloseTo(widest + p.debit, 6)
    expect(p.maxGain).toBeCloseTo(-p.debit, 6)
    expect(p.units).toBeCloseTo(Number(((DEFAULT_SETTINGS.capital * DEFAULT_SETTINGS.riskPct) / 100 / p.maxLoss!).toPrecision(2)), 9)
  })
})

describe('buyConvexity', () => {
  it('buys a straddle when skew is mild and a call spread when puts are expensive', () => {
    const straddle = buyConvexity(ctx('X', { vrp: { value: -10, z: -1.5 } }), DEFAULT_SETTINGS, NOW)!
    expect(straddle.triggered).toBe(true)
    expect(straddle.legs.every((l) => l.side === 'buy')).toBe(true)
    expect(straddle.maxGain).toBeUndefined() // open-ended upside
    const spread = buyConvexity(ctx('X', { vrp: { value: -10, z: -1.5 }, skew: { value: 0.2, z: 1 } }), DEFAULT_SETTINGS, NOW)!
    expect(spread.legs.map((l) => l.side)).toEqual(['buy', 'sell'])
    expect(spread.maxLoss).toBeCloseTo(spread.debit, 6)
    expect(spread.units * spread.debit).toBeLessThanOrEqual((DEFAULT_SETTINGS.capital * DEFAULT_SETTINGS.premiumPct) / 100 * 1.06)
  })
})

describe('skew and calendar', () => {
  it('risk reversal needs stretched skew without realised downside to back it', () => {
    expect(skewTrade(ctx('X', { skew: { value: 0.3, z: 2 }, realizedSkew: 1.6 }), DEFAULT_SETTINGS, NOW)!.triggered).toBe(false)
    const p = skewTrade(ctx('X', { skew: { value: 0.3, z: 2 }, realizedSkew: 1 }), DEFAULT_SETTINGS, NOW)!
    expect(p.triggered).toBe(true)
    expect(p.notes.some((n) => n.includes('delta-hedge'))).toBe(true)
    // the stop the tab shows is the one the backtest and paper book apply
    expect(p.exits).toContain(`stop at ${EXITS.skewStop * 100}% of the max loss`)
  })

  it('calendar sells the front and buys the back at one strike', () => {
    const p = calendar(ctx('X', { term: { value: 5 } }), DEFAULT_SETTINGS, NOW)!
    expect(p.triggered).toBe(true) // raw fallback: ≥ +3 pts without a z
    const sold = p.legs.filter((l) => l.side === 'sell')
    const bought = p.legs.filter((l) => l.side === 'buy')
    expect(new Set(p.legs.map((l) => l.point.strike)).size).toBe(1)
    expect(Math.max(...sold.map((l) => l.point.expiry))).toBeLessThan(Math.min(...bought.map((l) => l.point.expiry)))
    expect(p.greeks.vega).toBeGreaterThan(0) // long back-month vega
  })
})

describe('relativeValue', () => {
  it('goes long the cheap asset and short the rich one, vega-neutral', () => {
    const cheap = ctx('A', { surface: { d: 'x', atm7: 0.5, atm30: 0.5, n: 1, source: 'svi' }, rvForecast: 0.8 })
    const rich = ctx('B', { surface: { d: 'x', atm7: 0.6, atm30: 0.6, n: 1, source: 'svi' }, rvForecast: 0.6 }, 200)
    const p = relativeValue(cheap, rich, 0.8, DEFAULT_SETTINGS, NOW)!
    expect(p.triggered).toBe(true)
    expect(p.assets).toEqual(['A', 'B'])
    expect(p.legs.filter((l) => l.asset === 'A').every((l) => l.side === 'buy')).toBe(true)
    expect(Math.abs(p.greeks.vega)).toBeLessThan(1e-6)
  })
})

describe('execution overlay and P&L', () => {
  it('measures each leg against the model and suggests a limit inside the quote', () => {
    const p = sellVol(ctx('X', { vrp: { value: 8, z: 1.6 } }), DEFAULT_SETTINGS, NOW)!
    for (const e of p.execution) {
      expect(e.costPts).toBeCloseTo(1, 6) // quotes sit 1 vol pt either side of the model
      expect(e.spreadPts).toBeCloseTo(2, 6)
    }
    const leg = p.legs[1]!
    expect(p.execution[1]!.limitPrice).toBeGreaterThanOrEqual(leg.point.bid)
    expect(p.execution[1]!.limitPrice).toBeLessThanOrEqual(leg.point.ask)
  })

  it('starts at minus the round-trip cost with no move', () => {
    const p = sellVol(ctx('X', { vrp: { value: 8, z: 1.6 } }), DEFAULT_SETTINGS, NOW)!
    expect(structurePnl(p.legs, 0, NOW, NOW)).toBeLessThan(0)
  })
})
