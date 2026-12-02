import { describe, expect, it } from 'vitest'
import { formatPrice, formatUsd, priceDecimals } from './format'

describe('priceDecimals', () => {
  it('scales with price magnitude', () => {
    expect(priceDecimals(60673)).toBe(0)
    expect(priceDecimals(1684)).toBe(0)
    expect(priceDecimals(73.3)).toBe(2)
    expect(priceDecimals(0.95)).toBe(4)
    expect(priceDecimals(0.0029)).toBe(6)
    expect(priceDecimals(0)).toBe(2)
  })
})

describe('formatPrice', () => {
  it('formats tiny and large prices', () => {
    expect(formatPrice(60744.3, 0, true)).toBe('$60,744')
    expect(formatPrice(0.0029075, 6, true)).toBe('$0.002908')
    expect(formatPrice(0.0015, 6)).toBe('0.0015')
  })
})

describe('formatUsd', () => {
  it('picks precision by magnitude and can sign', () => {
    expect(formatUsd(12345.6)).toBe('$12,346')
    expect(formatUsd(-34.567)).toBe('-$34.57')
    expect(formatUsd(0.0012345)).toBe('$0.00123')
    expect(formatUsd(5, true)).toBe('+$5.00')
  })
})
