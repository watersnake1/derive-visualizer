import { describe, expect, it } from 'vitest'
import { marginWatchSchema } from '../api/schemas'
import marginJson from '../__fixtures__/margin-watch-117554.json'
import { parseOptionName } from './instrument'
import { exposureCurrencies, greekTotals, holdingsFromMargin, riskLadder } from './vault'

const holdings = holdingsFromMargin(marginWatchSchema.parse(marginJson))

describe('parseOptionName', () => {
  it('parses underscored decimal strikes and 08:00 UTC expiry', () => {
    expect(parseOptionName('XRP-20261204-1_02-C')).toEqual({
      currency: 'XRP',
      expiry: Date.UTC(2026, 11, 4, 8) / 1000,
      strike: 1.02,
      type: 'C',
    })
    expect(parseOptionName('US500-20261204-7275-P')?.strike).toBe(7275)
    expect(parseOptionName('XRP-PERP')).toBeNull()
  })
})

describe('holdingsFromMargin (fXRP vault)', () => {
  it('maps options, perps and collateral', () => {
    const kinds = Object.fromEntries(holdings.map((h) => [h.name, h.kind]))
    expect(kinds).toMatchObject({ 'XRP-PERP': 'perp', 'XRP-20261204-1_02-C': 'option', FXRP: 'spot', USDC: 'spot' })
    expect(holdings.find((h) => h.name === 'FXRP')?.currency).toBe('XRP')
  })

  it('ignores cash collateral when picking exposure currencies', () => {
    expect(exposureCurrencies(holdings, new Set(['XRP', 'BTC']))).toEqual(['XRP'])
  })
})

describe('greekTotals / riskLadder', () => {
  const spot = 0.9365
  const totals = greekTotals(holdings, 'XRP', spot)
  const manualDelta = holdings.filter((h) => h.currency === 'XRP').reduce((s, h) => s + h.amount * h.delta, 0)

  it('sums per-unit greeks by position size', () => {
    expect(totals.deltaUnits).toBeCloseTo(manualDelta, 9)
    expect(totals.deltaUsd).toBeCloseTo(manualDelta * spot, 9)
  })

  it('buckets delta by expiry plus a linear perp/spot bucket that sums to the total', () => {
    const ladder = riskLadder(holdings, 'XRP', 'delta', spot)
    expect(ladder.at(-1)?.label).toBe('perp+spot')
    expect(ladder.reduce((s, b) => s + b.value, 0)).toBeCloseTo(totals.deltaUsd, 9)
  })

  it('has no linear bucket for vega', () => {
    expect(riskLadder(holdings, 'XRP', 'vega', spot).every((b) => b.expiry !== undefined)).toBe(true)
  })
})
