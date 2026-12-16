import { describe, expect, it } from 'vitest'
import type { MarginWatch, Trade } from '../../src/api/schemas'
import { black76 } from '../../src/domain/black76'
import { evaluate, fillCostPts } from './checks'

const NOW = Date.UTC(2026, 11, 15, 12)
const EXP = '20261225' // 10 days out, 08:00 UTC
const EXP_MS = Date.UTC(2026, 11, 25, 8)

function margin(over: Partial<MarginWatch> = {}): MarginWatch {
  return { subaccount_id: 1, subaccount_value: 10_000, initial_margin: 0, maintenance_margin: 0, valuation_timestamp: NOW / 1000, positions: [], collaterals: [], ...over }
}

const position = (instrument_name: string, instrument_type = 'option', amount = 1, index_price = 0) =>
  ({ instrument_name, instrument_type, amount, average_price: 0, mark_price: 0, mark_value: 0, index_price, unrealized_pnl: 0, delta: 0, gamma: 0, vega: 0, theta: 0 }) as MarginWatch['positions'][number]

function fill(direction: 'buy' | 'sell', fillVol: number, markVol = 0.6): Trade {
  const years = (EXP_MS - NOW) / (365 * 86_400_000)
  const px = (v: number) => black76('C', 100_000, 100_000, years, v, 1)
  return { trade_id: 't', instrument_name: `BTC-${EXP}-100000-C`, timestamp: NOW, trade_price: px(fillVol), trade_amount: 1, mark_price: px(markVol), index_price: 100_000, direction, liquidity_role: 'taker' }
}

const perpFill = (direction: 'buy' | 'sell', price: number): Trade => ({ trade_id: 'p', instrument_name: 'BTC-PERP', timestamp: NOW, trade_price: price, trade_amount: 0.1, mark_price: 100_000, index_price: 100_000, direction, liquidity_role: 'taker' })

type Input = Parameters<typeof evaluate>[0]
const options = (over: Partial<Input>) => evaluate({ nowMs: NOW, strategy: 'options', side: 'long', assets: ['BTC', 'ETH'], maxExposureBps: 20_000, margin: margin(), fills: [], navHistory: [], ...over })
const perps = (over: Partial<Input>) => evaluate({ nowMs: NOW, strategy: 'perps', side: 'long', assets: ['BTC', 'ETH'], maxExposureBps: 15_000, margin: margin(), fills: [], navHistory: [], ...over })

describe('watchdog checks: bull options vault', () => {
  it('passes long BTC and ETH calls', () => {
    expect(options({ margin: margin({ positions: [position(`BTC-${EXP}-100000-C`), position(`ETH-${EXP}-3000-C`)] }) }).findings).toEqual([])
  })

  it('trips on other assets, puts, perps and short calls', () => {
    const f = options({ margin: margin({ positions: [position(`SOL-${EXP}-200-C`), position(`BTC-${EXP}-90000-P`), position('BTC-PERP', 'perp'), position(`BTC-${EXP}-110000-C`, 'option', -1)] }) }).findings
    expect(f.map((x) => x.check)).toEqual(['allowlist', 'allowlist', 'allowlist', 'allowlist'])
  })

  it('trips on calls beyond the buying window', () => {
    expect(options({ margin: margin({ positions: [position('BTC-20270625-100000-C')] }) }).findings.map((x) => x.check)).toEqual(['expiry'])
  })

  it('measures option fill cost in vol points against the mark, by side', () => {
    expect(fillCostPts(fill('buy', 0.7))).toBeCloseTo(10, 3)
    expect(fillCostPts(fill('sell', 0.7))).toBeCloseTo(-10, 3) // selling above mark is fine
    expect(options({ fills: [fill('buy', 0.63)] }).findings).toEqual([])
    expect(options({ fills: [fill('buy', 0.7)] }).findings.map((x) => x.check)).toEqual(['fill'])
  })
})

describe('watchdog checks: bull perps vault', () => {
  it('passes long perps within the exposure limit', () => {
    // 0.075 BTC at 100k = 7.5k = 0.75× of a 10k vault, plus ETH for another 0.75×
    expect(perps({ margin: margin({ positions: [position('BTC-PERP', 'perp', 0.075, 100_000), position('ETH-PERP', 'perp', 2.5, 3_000)] }) }).findings).toEqual([])
  })

  it('trips on options, shorts and exposure beyond the limit plus headroom', () => {
    expect(perps({ margin: margin({ positions: [position(`BTC-${EXP}-100000-C`)] }) }).findings.map((x) => x.check)).toEqual(['allowlist'])
    expect(perps({ margin: margin({ positions: [position('BTC-PERP', 'perp', -0.01, 100_000)] }) }).findings.map((x) => x.check)).toEqual(['allowlist'])
    expect(perps({ margin: margin({ positions: [position('BTC-PERP', 'perp', 0.18, 100_000)] }) }).findings).toEqual([]) // 1.8× < 1.875×
    expect(perps({ margin: margin({ positions: [position('BTC-PERP', 'perp', 0.2, 100_000)] }) }).findings.map((x) => x.check)).toEqual(['exposure'])
  })

  it('trips on a perp fill far from the mark', () => {
    expect(perps({ fills: [perpFill('buy', 100_300)] }).findings).toEqual([])
    expect(perps({ fills: [perpFill('buy', 100_600)] }).findings.map((x) => x.check)).toEqual(['fill'])
    expect(perps({ fills: [perpFill('sell', 100_600)] }).findings).toEqual([]) // selling above mark is fine
  })

  it('trips on a 24h drawdown past the (wide) limit and ages out old highs', () => {
    const high = [{ t: NOW - 3_600_000, v: 10_000 }]
    expect(perps({ margin: margin({ subaccount_value: 6_500 }), navHistory: high }).findings).toEqual([])
    expect(perps({ margin: margin({ subaccount_value: 5_900 }), navHistory: high }).findings.map((x) => x.check)).toEqual(['drawdown'])
    const stale = [{ t: NOW - 25 * 3_600_000, v: 10_000 }]
    const out = perps({ margin: margin({ subaccount_value: 5_900 }), navHistory: stale })
    expect(out.findings).toEqual([])
    expect(out.navHistory).toEqual([{ t: NOW, v: 5_900 }])
  })
})

describe('watchdog checks: bear vaults', () => {
  const bearPerps = (over: Partial<Input>) => perps({ side: 'short', ...over })
  const bearOptions = (over: Partial<Input>) => options({ side: 'short', ...over })

  it('perps: passes shorts within the limit, trips on longs and on too much short exposure', () => {
    expect(bearPerps({ margin: margin({ positions: [position('BTC-PERP', 'perp', -0.075, 100_000), position('ETH-PERP', 'perp', -2.5, 3_000)] }) }).findings).toEqual([])
    expect(bearPerps({ margin: margin({ positions: [position('BTC-PERP', 'perp', 0.01, 100_000)] }) }).findings.map((x) => x.check)).toEqual(['allowlist'])
    expect(bearPerps({ margin: margin({ positions: [position('BTC-PERP', 'perp', -0.2, 100_000)] }) }).findings.map((x) => x.check)).toEqual(['exposure'])
  })

  it('options: passes long puts, trips on calls and short puts', () => {
    expect(bearOptions({ margin: margin({ positions: [position(`BTC-${EXP}-100000-P`)] }) }).findings).toEqual([])
    expect(bearOptions({ margin: margin({ positions: [position(`BTC-${EXP}-100000-C`), position(`ETH-${EXP}-3000-P`, 'option', -1)] }) }).findings.map((x) => x.check)).toEqual(['allowlist', 'allowlist'])
  })
})
