import { describe, expect, it } from 'vitest'
import { black76 } from './black76'
import { expectedMove, pnlCurve, portfolioValue, priceRange, zeroCrossings, type PayoffModel } from './payoff'
import type { Holding } from './vault'

const DAY = 86_400
const now = 1_800_000_000
const expiry = now + 7 * DAY

function option(amount: number, strike: number, type: 'C' | 'P'): Holding {
  return {
    name: `X-${strike}-${type}`,
    kind: 'option',
    currency: 'X',
    amount,
    avgPrice: 0,
    mark: 0,
    markValue: 0,
    upnl: 0,
    underlying: 100,
    delta: 0,
    gamma: 0,
    vega: 0,
    theta: 0,
    option: { strike, expiry, type },
  }
}

const shortPut = option(-1, 90, 'P')
const model: PayoffModel = {
  holdings: [shortPut],
  spot: 100,
  nowSec: now,
  pricing: () => ({ vol: 0.6, forward: 100, df: 1 }),
  fallbackVol: 0.6,
}
const premium = black76('P', 100, 90, 7 / 365, 0.6, 1)

describe('portfolioValue / pnlCurve', () => {
  it('values a short put at minus its Black-76 price today', () => {
    expect(portfolioValue(model, 100, now)).toBeCloseTo(-premium, 9)
  })

  it('today curve passes through zero at spot', () => {
    expect(pnlCurve(model, [100], now)[0]).toBeCloseTo(0, 9)
  })

  it('at expiry keeps the premium above the strike and loses below it', () => {
    const [below, above] = pnlCurve(model, [80, 120], expiry)
    expect(above).toBeCloseTo(premium, 9)
    expect(below).toBeCloseTo(premium - 10, 9)
  })

  it('adds perp and spot exposure linearly', () => {
    const perp: Holding = { ...shortPut, name: 'X-PERP', kind: 'perp', amount: 2, delta: 1, option: undefined }
    const m = { ...model, holdings: [perp] }
    expect(pnlCurve(m, [110], expiry)[0]).toBeCloseTo(20, 9)
  })
})

describe('helpers', () => {
  it('finds interpolated zero crossings', () => {
    expect(zeroCrossings([0, 1, 2, 3], [-1, 1, 1, -1])).toEqual([0.5, 2.5])
  })

  it('computes a symmetric lognormal 1-sd move', () => {
    const [lo, hi] = expectedMove(100, 0.5, 1)
    expect(lo * hi).toBeCloseTo(100 * 100, 6)
  })

  it('widens the price range to cover held strikes', () => {
    const [lo, hi] = priceRange(100, 0.1, 7 / 365, [50, 200])
    expect(lo).toBeLessThanOrEqual(50)
    expect(hi).toBeGreaterThanOrEqual(200)
  })
})
