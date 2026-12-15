import { describe, expect, it } from 'vitest'
import { black76 } from './black76'
import { coreSpec, DIRECTIONAL, pickSpread, regimeFor, sideRatio, trendState, type Strike } from './directional'

describe('regime', () => {
  const up = Array.from({ length: 60 }, (_, i) => 100 + i)
  const down = Array.from({ length: 60 }, (_, i) => 200 - i)
  it('is bull when the 20-day return and the 50-day average agree up, bear when both point down', () => {
    expect(regimeFor(trendState(up), undefined)).toBe('bull')
    expect(regimeFor(trendState(down), 'bull')).toBe('bear')
  })
  it('keeps the previous regime when the two measures disagree (hysteresis)', () => {
    // long rise, then a sharp 20-day drop that leaves price still above the 50-day average
    const mixed = [...Array.from({ length: 40 }, (_, i) => 100 + 3 * i), ...Array.from({ length: 21 }, (_, i) => 220 - i)]
    const t = trendState(mixed)!
    expect(t.up).toBe(false)
    expect(t.above).toBe(true)
    expect(regimeFor(t, 'bull')).toBe('bull')
    expect(regimeFor(t, 'bear')).toBe('bear')
  })
  it('uses a shorter average for new listings and needs 21 closes', () => {
    expect(trendState(up.slice(0, 20))).toBeUndefined()
    expect(regimeFor(trendState(up.slice(0, 25)), undefined)).toBe('bull')
  })
})

describe('pickSpread', () => {
  const S = 100, T = 35 / 365, vol = 0.6, u = vol * Math.sqrt(T)
  const strikes = (type: 'C' | 'P'): Strike[] =>
    Array.from({ length: 41 }, (_, i) => 60 + 2 * i).map((k) => ({ strike: k, buy: black76(type, S, k, T, vol + 0.01, 1), sell: black76(type, S, k, T, vol - 0.01, 1) }))

  it('bull: the smallest rally that pays 5–10×, within 1.5σ', () => {
    const p = pickSpread(strikes('C'), S, u, coreSpec('bull'))!
    expect(p.onTarget).toBe(true)
    expect(p.multiple).toBeGreaterThanOrEqual(5)
    expect(p.multiple).toBeLessThanOrEqual(10)
    expect(p.move).toBeGreaterThan(0)
    expect(p.move).toBeLessThanOrEqual(DIRECTIONAL.bullMaxMove)
    // nothing on target needs a smaller move
    for (const l of strikes('C')) for (const s of strikes('C')) {
      if (s.strike <= l.strike || l.strike < S * 0.98) continue
      const m = (s.strike - l.strike) / (l.buy - s.sell)
      if (m >= 5 && m <= 10 && Math.log(s.strike / S) / u <= 1.5) expect(Math.log(s.strike / S) / u).toBeGreaterThanOrEqual(p.move - 1e-9)
    }
  })

  it('bear: a put spread paying 5–10× on a fall near 1.5σ', () => {
    const p = pickSpread(strikes('P'), S, u, coreSpec('bear'))!
    expect(p.onTarget).toBe(true)
    expect(p.short).toBeLessThan(p.long)
    expect(Math.abs(p.move)).toBeGreaterThanOrEqual(DIRECTIONAL.bearMinMove)
    expect(Math.abs(p.move)).toBeLessThanOrEqual(DIRECTIONAL.bearMaxMove)
  })

  it('flags an off-target pick when no spread reaches the multiple', () => {
    const p = pickSpread(strikes('C'), S, u, { ...coreSpec('bull'), minMultiple: 50, maxMultiple: 60 })
    expect(p?.onTarget ?? false).toBe(false)
  })

  it('splits premium 80/20 between the core and the side spread', () => {
    const core = { cost: 2, width: 10 } as never
    const side = { cost: 0.5, width: 10 } as never
    expect(sideRatio(core, side) * 0.5).toBeCloseTo(0.25 * 2, 10)
  })
})
