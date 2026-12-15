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

const position = (instrument_name: string, instrument_type = 'option') =>
  ({ instrument_name, instrument_type, amount: 1, average_price: 0, mark_price: 0, mark_value: 0, index_price: 0, unrealized_pnl: 0, delta: 0, gamma: 0, vega: 0, theta: 0 }) as MarginWatch['positions'][number]

function fill(direction: 'buy' | 'sell', fillVol: number, markVol = 0.6): Trade {
  const years = (EXP_MS - NOW) / (365 * 86_400_000)
  const px = (v: number) => black76('C', 100_000, 100_000, years, v, 1)
  return { trade_id: 't', instrument_name: `BTC-${EXP}-100000-C`, timestamp: NOW, trade_price: px(fillVol), trade_amount: 1, mark_price: px(markVol), index_price: 100_000, direction, liquidity_role: 'taker' }
}

const run = (over: Partial<Parameters<typeof evaluate>[0]>) => evaluate({ nowMs: NOW, assets: ['BTC', 'ETH'], margin: margin(), fills: [], navHistory: [], ...over })

describe('watchdog checks', () => {
  it('passes a clean book', () => {
    expect(run({ margin: margin({ positions: [position(`BTC-${EXP}-100000-C`), position('ETH-PERP', 'perp')] }) }).findings).toEqual([])
  })

  it('trips on an asset or instrument type outside the allowlist', () => {
    const f = run({ margin: margin({ positions: [position(`SOL-${EXP}-200-C`), position('BTC', 'erc20')] }) }).findings
    expect(f.map((x) => x.check)).toEqual(['allowlist', 'allowlist'])
  })

  it('trips on options far beyond the strategy tenor', () => {
    expect(run({ margin: margin({ positions: [position('BTC-20270625-100000-C')] }) }).findings.map((x) => x.check)).toEqual(['expiry'])
  })

  it('measures fill cost in vol points against the mark, by side', () => {
    expect(fillCostPts(fill('buy', 0.7))).toBeCloseTo(10, 3)
    expect(fillCostPts(fill('sell', 0.7))).toBeCloseTo(-10, 3) // selling above mark is fine
    expect(run({ fills: [fill('buy', 0.63)] }).findings).toEqual([])
    expect(run({ fills: [fill('buy', 0.7)] }).findings.map((x) => x.check)).toEqual(['fill'])
  })

  it('trips on a 24h drawdown past the limit and ages out old highs', () => {
    const high = [{ t: NOW - 3_600_000, v: 10_000 }]
    expect(run({ margin: margin({ subaccount_value: 9_600 }), navHistory: high }).findings).toEqual([])
    expect(run({ margin: margin({ subaccount_value: 9_400 }), navHistory: high }).findings.map((x) => x.check)).toEqual(['drawdown'])
    const stale = [{ t: NOW - 25 * 3_600_000, v: 10_000 }]
    const out = run({ margin: margin({ subaccount_value: 9_400 }), navHistory: stale })
    expect(out.findings).toEqual([])
    expect(out.navHistory).toEqual([{ t: NOW, v: 9_400 }])
  })
})
