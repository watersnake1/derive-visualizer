import { describe, expect, it } from 'vitest'
import { rankBy, scoreOptions } from './richCheap'
import type { SviParams } from './svi'
import type { OptionPoint } from './types'

// Flat 50% model: w = a = 0.25 · refTau.
const svi: SviParams = { expiry: 2_000_000_000, a: 0.25 * 0.1, b: 0, rho: 0, m: 0, sigma: 0.1, fwd: 100, refTau: 0.1, timestamp: 0 }

function opt(strike: number, bidIv: number, askIv: number): OptionPoint {
  return {
    name: `X-${strike}`, strike, expiry: svi.expiry, tYears: 0.1, dte: 36.5, type: 'C',
    delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0, markIv: 0.5, bidIv, askIv,
    forward: 100, df: 1, mark: 5, bid: 4, ask: 6, bidSize: 1, askSize: 1, index: 100, openInterest: 0,
  }
}

const scored = scoreOptions(
  [opt(90, 0.52, 0.56), opt(100, 0.44, 0.48), opt(110, 0, 0.55)],
  new Map([[svi.expiry, svi]]),
  { nowSec: svi.expiry - 0.1 * 365 * 86_400, volShift: 0 },
)

describe('scoreOptions', () => {
  it('measures mid, bid and ask against the model in vol points', () => {
    const [rich, cheap, oneSided] = scored
    expect(rich!.modelIv).toBeCloseTo(50, 9)
    expect(rich!.richness).toBeCloseTo(4, 9)
    expect(rich!.sellEdge).toBeCloseTo(2, 9) // bid 52 above model 50
    expect(cheap!.buyEdge).toBeCloseTo(2, 9) // ask 48 below model 50
    expect(oneSided!.richness).toBeUndefined() // no bid → no mid
    expect(oneSided!.buyEdge).toBeCloseTo(-5, 9)
    expect(rich!.vega).toBeGreaterThan(0)
  })

  it('ranks rich and cheap', () => {
    const { top, bottom } = rankBy(scored, 'mid', 1)
    expect(top[0]!.point.strike).toBe(90)
    expect(bottom[0]!.point.strike).toBe(100)
  })
})
