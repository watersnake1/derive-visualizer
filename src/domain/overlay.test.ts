import { describe, expect, it } from 'vitest'
import { flipHistory, flipStrength, isStrongFlip, pickStraddle, STRADDLE, straddleQty, upperMedian } from './overlay'
import type { OptionPoint } from './types'

const opt = (o: Partial<OptionPoint>): OptionPoint =>
  ({ name: 'X', strike: 100, expiry: 0, tYears: 0, dte: 0, type: 'C', delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0, markIv: 0.6, bidIv: 0, askIv: 0, forward: 100, df: 1, mark: 5, bid: 4.9, ask: 5, bidSize: 1, askSize: 1, index: 100, ...o }) as OptionPoint

describe('flip strength', () => {
  it('is the weaker of the two z-scores', () => {
    // flat at 100 with a little noise, then a steady climb
    const closes = Array.from({ length: 80 }, (_, i) => (i < 60 ? 100 + (i % 2 ? 0.5 : -0.5) : 100 * 1.01 ** (i - 59)))
    const s = flipStrength(closes, 79)
    expect(s).toBeGreaterThan(0)
    expect(Number.isFinite(s)).toBe(true)
  })
  it('uses the upper median of prior flips and needs ten of them', () => {
    expect(upperMedian([3, 1, 2, 4])).toBe(3)
    const prior = Array.from({ length: 9 }, () => 1)
    expect(isStrongFlip(5, prior)).toBe(false)
    expect(isStrongFlip(2, [...prior, 1])).toBe(true)
    expect(isStrongFlip(1.99, [...prior, 1])).toBe(false)
  })
  it('finds trend changes in a series that turns', () => {
    const up = Array.from({ length: 120 }, (_, i) => 100 * 1.01 ** i)
    const down = Array.from({ length: 80 }, (_, i) => up.at(-1)! * 0.985 ** (i + 1))
    const flips = flipHistory([...up, ...down])
    expect(flips.length).toBeGreaterThanOrEqual(1)
    expect(flips[0]!.regime).toBe('bear')
  })
})

describe('pickStraddle', () => {
  const now = 1_000_000
  const day = 86_400
  const chain = [
    opt({ name: 'C14', type: 'C', expiry: now + 14 * day, strike: 100 }),
    opt({ name: 'P14', type: 'P', expiry: now + 14 * day, strike: 100 }),
    opt({ name: 'C42-100', type: 'C', expiry: now + 42 * day, strike: 100 }),
    opt({ name: 'P42-100', type: 'P', expiry: now + 42 * day, strike: 100, ask: 0 }),
    opt({ name: 'C42-105', type: 'C', expiry: now + 42 * day, strike: 105 }),
    opt({ name: 'P42-105', type: 'P', expiry: now + 42 * day, strike: 105 }),
    opt({ name: 'C70', type: 'C', expiry: now + 70 * day, strike: 100 }),
    opt({ name: 'P70', type: 'P', expiry: now + 70 * day, strike: 100 }),
  ]
  it('takes the expiry in the window closest to 30 days and the nearest strike with both legs offered', () => {
    const p = pickStraddle(chain, now)!
    expect([p.call.name, p.put.name]).toEqual(['C42-105', 'P42-105'])
  })
  it('returns nothing outside the window', () => expect(pickStraddle(chain.slice(0, 2), now)).toBeUndefined())
  it('sizes to the premium budget including fees', () => {
    const p = pickStraddle(chain, now)!
    const q = straddleQty(100_000, p, 100)
    const fee = (px: number) => Math.min(0.0003 * 100, 0.125 * px)
    const cost = q * (5 + 5 + fee(5) + fee(5)) + 2 * 0.5
    expect(cost).toBeCloseTo(STRADDLE.premiumFrac * 100_000, 6)
  })
})
