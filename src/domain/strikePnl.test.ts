import { describe, expect, it } from 'vitest'
import { instrumentsPageSchema, tickersSchema } from '../api/schemas'
import instrumentsJson from '../__fixtures__/instruments-20261225.json'
import tickersJson from '../__fixtures__/tickers-20261225.json'
import { buildChain } from './chain'
import {
  capital,
  entryPrice,
  greekAttribution,
  modelGreeks,
  probAbove,
  strikePnl,
  strikeStats,
  strikesNearForward,
  toUnits,
  type Market,
} from './strikePnl'
import type { OptionPoint } from './types'

const NOW = 1796142877230
const chain = buildChain(
  instrumentsPageSchema.parse(instrumentsJson).instruments,
  tickersSchema.parse(tickersJson).tickers,
  NOW,
)
const market: Market = { nowSec: NOW / 1000, spot: chain[0]!.index, volShift: 0 }

function synthetic(over: Partial<OptionPoint>): OptionPoint {
  return {
    name: 'X',
    strike: 100,
    expiry: market.nowSec + 30 * 86_400,
    tYears: 30 / 365,
    dte: 30,
    type: 'C',
    delta: 0,
    gamma: 0,
    vega: 0,
    theta: 0,
    rho: 0,
    markIv: 0.5,
    bidIv: 0,
    askIv: 0,
    forward: 100,
    df: 1,
    mark: 5,
    bid: 4.5,
    ask: 5.5, bidSize: 1, askSize: 1,
    index: 100,
    openInterest: 0,
    ...over,
  }
}

describe('entryPrice', () => {
  it('crosses the spread by direction and falls back to mark when a side is empty', () => {
    const p = synthetic({})
    expect(entryPrice(p, 'long', 'cross')).toBe(5.5)
    expect(entryPrice(p, 'short', 'cross')).toBe(4.5)
    expect(entryPrice(synthetic({ bid: 0 }), 'short', 'cross')).toBe(5)
    expect(entryPrice(p, 'long', 'mark')).toBe(5)
  })
})

describe('strikePnl', () => {
  const p = synthetic({})
  const m = { ...market, spot: 100 }

  it('is intrinsic minus premium at expiry, and short mirrors long', () => {
    for (const s of [80, 100, 120]) {
      const long = strikePnl(p, 'long', 'mark', s, p.expiry, m)
      expect(long).toBeCloseTo(Math.max(s - 100, 0) - 5, 9)
      expect(strikePnl(p, 'short', 'mark', s, p.expiry, m)).toBeCloseTo(-long, 9)
    }
  })

  it('converts to % of capital', () => {
    expect(toUnits(2.5, 'pct', capital(p, 'long', 'mark'))).toBeCloseTo(50, 9)
    expect(capital(synthetic({ type: 'P' }), 'short', 'mark')).toBe(100)
    expect(toUnits(2.5, 'usd', 5)).toBe(2.5)
  })
})

describe('strikeStats', () => {
  const m = { ...market, spot: 100 }

  it('computes breakeven, bounded/unbounded risk, and complementary PoP', () => {
    const call = strikeStats(synthetic({}), 'long', 'mark', m)
    expect(call.breakeven).toBe(105)
    expect(call.maxLoss).toBe(5)
    expect(call.maxGain).toBe(Infinity)
    const short = strikeStats(synthetic({}), 'short', 'mark', m)
    expect(short.pop).toBeCloseTo(1 - call.pop, 12)
    expect(short.maxLoss).toBe(Infinity)
    const put = strikeStats(synthetic({ type: 'P' }), 'long', 'mark', m)
    expect(put.breakeven).toBe(95)
    expect(put.maxGain).toBe(95)
  })

  it('PoP matches the lognormal closed form', () => {
    const years = 30 / 365
    const s = strikeStats(synthetic({}), 'long', 'mark', m)
    expect(s.pop).toBeCloseTo(probAbove(105, 100, 0.5, years), 12)
    expect(probAbove(0, 100, 0.5, years)).toBe(1)
  })
})

describe('modelGreeks', () => {
  it("matches Derive's reported greeks on the fixture chain", () => {
    for (const p of chain) {
      const g = modelGreeks(p, market)
      expect(g.delta).toBeCloseTo(p.delta, 2)
      expect(g.vega).toBeCloseTo(p.vega, 0)
      expect(Math.abs(g.theta - p.theta)).toBeLessThan(Math.max(0.03 * Math.abs(p.theta), 0.5))
    }
  })
})

describe('greekAttribution', () => {
  const p = chain.find((c) => c.name === 'BTC-20261225-64000-C')!

  it('agrees with full repricing for a small scenario', () => {
    const a = greekAttribution(p, 'long', market, { spotMovePct: 0.5, volPts: 0.5, days: 0.2 })
    expect(a.approx).toBeCloseTo(a.full, 0)
    expect(a.approx).toBeCloseTo(a.delta + a.gamma + a.vega + a.theta, 9)
  })

  it('flips sign for short', () => {
    const scen = { spotMovePct: 3, volPts: 2, days: 1 }
    const l = greekAttribution(p, 'long', market, scen)
    const s = greekAttribution(p, 'short', market, scen)
    expect(s.full).toBeCloseTo(-l.full, 9)
    expect(s.delta).toBeCloseTo(-l.delta, 9)
  })
})

describe('strikesNearForward', () => {
  it('picks strikes closest to the forward, sorted', () => {
    const calls = chain.filter((p) => p.type === 'C')
    const picked = strikesNearForward(calls, 3)
    expect(picked).toEqual([...picked].sort((a, b) => a - b))
    expect(picked).toContain(60000)
  })
})
