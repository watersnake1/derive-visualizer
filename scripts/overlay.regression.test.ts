import { describe, expect, it } from 'vitest'
import { backtestPerpsStraddle } from '../src/domain/overlay'
import { backtest, backtestStart, maxDrawdown, seriesUntil } from '../src/domain/trend'
import { loadSeries } from './trendResearch'

/**
 * BULL_PERPS_STRADDLE on the data the overlay article was written on (Deribit closes to
 * 2026-12-15, start 2021-03-24 as in the other option backtests). The live strategy uses the same
 * domain functions, so this pins the trigger, the sizing and the perp-book funding to the published
 * numbers: $10,000 → $58,296 with the overlay, $47,204 for bull perps alone, 28 straddles.
 */
describe('perps + straddle overlay vs the published backtest', () => {
  const series = loadSeries().map((s) => seriesUntil(s, '2026-12-15'))
  const start = backtestStart(series, 'options')
  const overlay = backtestPerpsStraddle(series, start)

  it('starts on 2021-03-24', () => expect(series[0]!.dates[start]).toBe('2021-03-24'))
  it('reproduces bull perps alone with the overlay switched off', () => {
    const off = backtestPerpsStraddle(series, start, { enabled: false })
    const base = backtest(series, 'perps', start, { side: 'long' })
    expect(Math.round(10_000 * off.nav.at(-1)!)).toBe(47_204)
    expect(off.nav.at(-1)!).toBeCloseTo(base.nav.at(-1)!, 9)
  })
  it('ends at $58,296 with 28 straddles, 13 profitable', () => {
    expect(Math.round(10_000 * overlay.nav.at(-1)!)).toBe(58_296)
    expect(overlay.trades).toHaveLength(28)
    expect(overlay.trades.filter((t) => t.pnl > 0)).toHaveLength(13)
  })
  it('keeps the worst fall at −71.9%', () => expect(maxDrawdown(overlay.nav)).toBeCloseTo(-0.719, 3))
  it('has its best trade on BTC, bought 2024-02-07', () => {
    const best = [...overlay.trades].sort((a, b) => b.pnl / b.cost - a.pnl / a.cost)[0]!
    expect([best.asset, best.open]).toEqual(['BTC', '2024-02-07'])
  })
})
