import { describe, expect, it } from 'vitest'
import { backtest, maxDrawdown, optionQty, perpTarget, pickOption, regimeAt, regimeFor, regimeHistory, trendState, windowStats, yearlyReturns, type Series } from './trend'
import type { OptionPoint } from './types'

const trend = (n: number, daily: number, start = 100) => Array.from({ length: n }, (_, i) => start * (1 + daily) ** i)

function series(asset: string, closes: number[], opts: { funding?: number; dvol?: number; from?: string } = {}): Series {
  const t0 = Date.parse(opts.from ?? '2022-01-01')
  return {
    asset,
    dates: closes.map((_, i) => new Date(t0 + i * 86_400_000).toISOString().slice(0, 10)),
    close: closes,
    funding: closes.map(() => opts.funding ?? 0),
    dvol: closes.map(() => opts.dvol ?? 60),
  }
}

describe('signal', () => {
  it('needs both measures to agree, and otherwise keeps the regime', () => {
    expect(regimeFor({ up: true, above: true }, 'bear')).toBe('bull')
    expect(regimeFor({ up: false, above: false }, 'bull')).toBe('bear')
    expect(regimeFor({ up: true, above: false }, 'bear')).toBe('bear')
    expect(regimeFor({ up: false, above: true }, 'bull')).toBe('bull')
    expect(regimeFor(undefined, 'bull')).toBe('bull')
  })

  it('reads an uptrend as bull and a downtrend as bear', () => {
    expect(regimeAt(trend(80, 0.01))).toBe('bull')
    expect(regimeAt(trend(80, -0.01))).toBe('bear')
    expect(trendState(trend(10, 0.01))).toBeUndefined()
  })

  it('history switches when the trend turns', () => {
    const closes = [...trend(60, 0.01), ...trend(60, -0.015, 100 * 1.01 ** 59)]
    const h = regimeHistory(closes)
    expect(h[55]).toBe('bull')
    expect(h.at(-1)).toBe('bear')
  })
})

describe('live targets', () => {
  it('perps: 1.5× long the asset share in a bull regime (bull vault), 1.5× short in a bear one (bear vault)', () => {
    expect(perpTarget('bull', 100_000, 0.5, 50_000, 'long')).toBeCloseTo(1.5)
    expect(perpTarget('bear', 100_000, 0.5, 50_000, 'long')).toBe(0)
    expect(perpTarget('bear', 100_000, 0.5, 50_000, 'short')).toBeCloseTo(-1.5)
    expect(perpTarget('bull', 100_000, 0.5, 50_000, 'short')).toBe(0)
  })

  it('options: on 2× the asset share', () => {
    expect(optionQty(100_000, 0.5, 50_000)).toBeCloseTo(2)
  })

  it('picks the expiry closest to 60 days inside 45–75, and the strike closest to the forward', () => {
    const now = Date.parse('2026-12-16') / 1000
    const opt = (days: number, strike: number, ask = 100, type: 'C' | 'P' = 'C'): OptionPoint => ({ name: `BTC-${days}-${strike}-${type}`, strike, expiry: now + days * 86_400, type, ask, bid: ask - 5, mark: ask - 2, forward: 50_100, index: 50_000 }) as OptionPoint
    const chain = [opt(30, 50_000), opt(44, 50_000), opt(72, 48_000), opt(72, 50_000), opt(72, 52_000), opt(100, 50_000), opt(72, 50_000, 0), opt(72, 50_000, 100, 'P'), opt(72, 45_000, 100, 'P')]
    const p = pickOption(chain, now, 'C')
    expect(p?.strike).toBe(50_000)
    expect(Math.round((p!.expiry - now) / 86_400)).toBe(72)
    expect(pickOption(chain, now, 'P')?.name).toBe('BTC-72-50000-P')
    expect(pickOption([opt(30, 50_000), opt(100, 50_000)], now, 'C')).toBeUndefined()
  })
})

describe('backtest', () => {
  const up = [series('BTC', trend(400, 0.003)), series('ETH', trend(400, 0.003))]
  const down = [series('BTC', trend(400, -0.003)), series('ETH', trend(400, -0.003))]

  it('perps: about 1.5× spot in a steady uptrend, flat in a downtrend', () => {
    const spot = backtest(up, 'spot').nav.at(-1)! - 1
    const perps = backtest(up, 'perps').nav.at(-1)! - 1
    expect(perps).toBeGreaterThan(spot * 1.5) // compounding at 1.5× beats 1.5× the simple return
    expect(backtest(down, 'perps').nav.at(-1)!).toBeCloseTo(1, 2)
    expect(backtest(down, 'spot').nav.at(-1)!).toBeLessThan(0.5)
  })

  it('perps pay funding on longs', () => {
    const withFunding = [series('BTC', trend(400, 0.003), { funding: 0.0003 }), series('ETH', trend(400, 0.003), { funding: 0.0003 })]
    expect(backtest(withFunding, 'perps').nav.at(-1)!).toBeLessThan(backtest(up, 'perps').nav.at(-1)!)
  })

  it('options: beat spot in a strong uptrend, lose only premium in a downtrend', () => {
    const strong = [series('BTC', trend(400, 0.006)), series('ETH', trend(400, 0.006))]
    expect(backtest(strong, 'options').nav.at(-1)!).toBeGreaterThan(backtest(strong, 'spot').nav.at(-1)!)
    const d = backtest(down, 'options')
    expect(d.nav.at(-1)!).toBeGreaterThan(0.9)
    expect(d.events.some((e) => e.what.startsWith('calls bought'))).toBe(false)
  })

  it('bear side: about 1.5× short in a steady downtrend, flat in an uptrend', () => {
    const fall = 1 - backtest(down, 'spot').nav.at(-1)!
    expect(backtest(down, 'perps', undefined, { side: 'short' }).nav.at(-1)! - 1).toBeGreaterThan(fall * 1.5)
    expect(backtest(up, 'perps', undefined, { side: 'short' }).nav.at(-1)!).toBeCloseTo(1, 2)
    const steep = [series('BTC', trend(400, -0.006)), series('ETH', trend(400, -0.006))]
    expect(backtest(steep, 'options', undefined, { side: 'short' }).nav.at(-1)!).toBeGreaterThan(1.5)
    expect(backtest(up, 'options', undefined, { side: 'short' }).events.some((e) => e.what.startsWith('puts bought'))).toBe(false)
  })

  it('shorts receive funding', () => {
    const withFunding = [series('BTC', trend(400, -0.003), { funding: 0.0003 }), series('ETH', trend(400, -0.003), { funding: 0.0003 })]
    expect(backtest(withFunding, 'perps', undefined, { side: 'short' }).nav.at(-1)!).toBeGreaterThan(backtest(down, 'perps', undefined, { side: 'short' }).nav.at(-1)!)
  })

  it('uses no data from after each day', () => {
    const base = [series('BTC', [...trend(300, 0.002), ...trend(100, -0.01, 100 * 1.002 ** 299)]), series('ETH', trend(400, 0.002))]
    const changed = base.map((s) => ({ ...s, close: s.close.map((c, i) => (i > 320 ? c * 3 : c)) }))
    for (const [kind, side] of [['perps', 'long'], ['options', 'long'], ['perps', 'short'], ['options', 'short']] as const) {
      const a = backtest(base, kind, undefined, { side })
      const b = backtest(changed, kind, undefined, { side })
      // NAV up to day 320 depends only on closes up to day 320
      const k = a.dates.indexOf(base[0]!.dates[320]!)
      expect(b.nav.slice(0, k + 1)).toEqual(a.nav.slice(0, k + 1))
      expect(b.nav[k + 1]).not.toEqual(a.nav[k + 1])
    }
  })
})

describe('summaries', () => {
  it('drawdown, years and windows', () => {
    expect(maxDrawdown([1, 2, 1, 1.5, 0.5, 3])).toBeCloseTo(-0.75)
    const r = backtest([series('BTC', trend(800, 0.001), { from: '2022-06-01' }), series('ETH', trend(800, 0.001), { from: '2022-06-01' })], 'spot')
    const years = yearlyReturns(r)
    expect(years.map((y) => y.year)).toEqual(['2022', '2023', '2024'])
    expect(years.reduce((a, y) => a * (1 + y.ret), 1)).toBeCloseTo(r.nav.at(-1)!)
    const w = windowStats(r, r, 90)
    expect(w.up.windows + w.down.windows + w.sideways.windows).toBe(Math.floor((r.nav.length - 1 - 90) / 7) + 1)
  })
})
