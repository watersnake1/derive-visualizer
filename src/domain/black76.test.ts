import { describe, expect, it } from 'vitest'
import { black76, intrinsic, normCdf } from './black76'

describe('normCdf', () => {
  it('matches known values', () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 7)
    expect(normCdf(1.96)).toBeCloseTo(0.975, 4)
    expect(normCdf(-1)).toBeCloseTo(0.158655, 5)
  })
})

describe('black76', () => {
  // BTC-20261225-68000-C from the captured tickers: mark 530, iv 42.63%, F 60709, df 0.997.
  const years = (1798185600 - 1796142877.23) / (365 * 86_400)

  it("reproduces Derive's mark price", () => {
    expect(black76('C', 60709, 68000, years, 0.4263, 0.997)).toBeCloseTo(530, -1)
  })

  it('satisfies put-call parity', () => {
    const c = black76('C', 100, 95, 0.5, 0.6, 0.98)
    const p = black76('P', 100, 95, 0.5, 0.6, 0.98)
    expect(c - p).toBeCloseTo(0.98 * (100 - 95), 9)
  })

  it('collapses to discounted intrinsic at expiry or zero vol', () => {
    expect(black76('P', 90, 100, 0, 0.5, 1)).toBe(10)
    expect(black76('C', 90, 100, 1, 0, 0.9)).toBe(0)
    expect(intrinsic('C', 110, 100)).toBe(10)
  })
})
