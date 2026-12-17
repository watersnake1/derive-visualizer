import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { black76 } from '../../../src/domain/black76'
import { backtestPerpsStraddle } from '../../../src/domain/overlay'
import { backtestStart, OPTIONS, optionQty, parseSeries, seriesUntil, WEIGHTS } from '../../../src/domain/trend'
import type { OptionPoint } from '../../../src/domain/types'
import type { TrendMarket } from '../../../src/domain/vaultCycle'
import { STRATEGIES } from './index'
import { emptyMemory, type StrategyContext, type StrategyMemory } from './types'

const DAY = 86_400_000
const T0 = Date.UTC(2026, 0, 1)

/** Daily closes ending yesterday (relative to nowMs), from a price path. */
function closesFrom(path: number[], nowMs: number) {
  const today = Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate())
  return path.map((c, k) => ({ t: today - (path.length - k) * DAY, c }))
}

const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10).replaceAll('-', '')

/** A Black-76 chain at a flat vol: strikes every 1% around the index, expiries at the given days. */
function chainFor(asset: string, index: number, nowMs: number, days: number[], vol = 0.6): OptionPoint[] {
  const out: OptionPoint[] = []
  for (const d of days) {
    const expiry = Math.floor((nowMs + d * DAY) / 1000)
    for (let k = -5; k <= 5; k++) {
      const strike = Math.round(index * (1 + k / 100))
      for (const type of ['C', 'P'] as const) {
        const mark = black76(type, index, strike, d / 365, vol, 1)
        out.push({ name: `${asset}-${ymd(nowMs + d * DAY)}-${strike}-${type}`, strike, expiry, tYears: d / 365, dte: d, type, delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0, markIv: vol, bidIv: vol, askIv: vol, forward: index, df: 1, mark, bid: mark * 0.99, ask: mark * 1.01, bidSize: 10, askSize: 10, index } as OptionPoint)
      }
    }
  }
  return out
}

function market(asset: string, path: number[], nowMs: number, optionDays: number[] = []): TrendMarket {
  const index = path.at(-1)!
  return {
    asset,
    closes: closesFrom(path, nowMs),
    index,
    perp: { name: `${asset}-PERP`, mark: index, bid: index * 0.9999, ask: index * 1.0001, fundingHourly: 0, step: 0.001, min: 0.001 },
    chain: optionDays.length ? chainFor(asset, index, nowMs, optionDays) : undefined,
  }
}

const rising = (n: number, start: number) => Array.from({ length: n }, (_, i) => start * 1.01 ** i)
const falling = (n: number, start: number) => Array.from({ length: n }, (_, i) => start * 0.99 ** i)

function ctx(paths: Record<string, number[]>, over: Partial<StrategyContext> = {}, optionDays: number[] = []): StrategyContext {
  const nowMs = over.nowMs ?? T0 + 10 * 60_000
  return {
    nowMs,
    navUsd: 100_000,
    shares: 100_000,
    markets: new Map(Object.entries(paths).map(([a, p]) => [a, market(a, p, nowMs, optionDays)])),
    positions: [],
    memory: emptyMemory(),
    ...over,
  }
}

describe('perps strategies', () => {
  it('bull: 1.5× long each half in an uptrend', () => {
    const c = ctx({ BTC: rising(150, 50_000), ETH: rising(150, 2_000) })
    const out = STRATEGIES.BULL_PERPS.run(c)
    const btc = c.markets.get('BTC')!.index
    expect(out.newDay).toBe(true)
    expect(out.targets['BTC-PERP']).toBeCloseTo((1.5 * 100_000 * 0.5) / btc, 9)
    expect(out.targets['ETH-PERP']).toBeGreaterThan(0)
  })
  it('bear: short in a downtrend, flat in an uptrend', () => {
    const out = STRATEGIES.BEAR_PERPS.run(ctx({ BTC: falling(150, 50_000), ETH: rising(150, 2_000) }))
    expect(out.targets['BTC-PERP']).toBeLessThan(0)
    expect(out.targets['ETH-PERP']).toBeUndefined()
  })
  it('between closes, follows the share count and ignores price moves', () => {
    const c = ctx({ BTC: rising(150, 50_000), ETH: rising(150, 2_000) })
    const first = STRATEGIES.BULL_PERPS.run(c)
    const later = ctx({ BTC: rising(150, 50_000).map((x) => x * 1.1), ETH: rising(150, 2_000) }, { nowMs: c.nowMs + 3_600_000, navUsd: 150_000, shares: 150_000, memory: first.memory })
    const out = STRATEGIES.BULL_PERPS.run(later)
    expect(out.newDay).toBe(false)
    expect(out.targets['BTC-PERP']).toBeCloseTo(first.targets['BTC-PERP']! * 1.5, 9)
    const sameShares = STRATEGIES.BULL_PERPS.run({ ...later, shares: 100_000, navUsd: 120_000 })
    expect(sameShares.targets['BTC-PERP']).toBeCloseTo(first.targets['BTC-PERP']!, 9)
  })
})

describe('options strategies', () => {
  it('bull: buys ~60-day at-the-money calls on 2× the half', () => {
    const c = ctx({ BTC: rising(150, 50_000), ETH: rising(150, 2_000) }, {}, [14, 42, 60, 98])
    const out = STRATEGIES.BULL_OPTIONS.run(c)
    const name = Object.keys(out.targets).find((n) => n.startsWith('BTC-'))!
    expect(name).toMatch(/-C$/)
    const btc = c.markets.get('BTC')!.index
    expect(out.targets[name]).toBeCloseTo(optionQty(100_000, 0.5, btc), 9)
    expect(Math.round((c.markets.get('BTC')!.chain!.find((o) => o.name === name)!.expiry * 1000 - c.nowMs) / DAY)).toBe(OPTIONS.tenorDays)
  })
  it('waits and retries when no expiry fits', () => {
    const out = STRATEGIES.BULL_OPTIONS.run(ctx({ BTC: rising(150, 50_000), ETH: rising(150, 2_000) }, {}, [14, 98]))
    expect(Object.keys(out.targets)).toEqual([])
    expect(out.memory.pending).toEqual(['BTC', 'ETH'])
  })
  it('bear: buys puts in a downtrend and sells them when the trend turns up', () => {
    const c = ctx({ BTC: falling(150, 50_000), ETH: falling(150, 2_000) }, {}, [60])
    const out = STRATEGIES.BEAR_OPTIONS.run(c)
    expect(Object.keys(out.targets).every((n) => n.endsWith('-P'))).toBe(true)
    const next = ctx({ BTC: [...falling(100, 50_000), ...rising(50, 50_000 * 0.99 ** 99)], ETH: falling(150, 2_000) }, { nowMs: c.nowMs + DAY, memory: out.memory }, [60])
    const out2 = STRATEGIES.BEAR_OPTIONS.run(next)
    expect(Object.keys(out2.targets).some((n) => n.startsWith('BTC-'))).toBe(false)
    expect(Object.keys(out2.targets).some((n) => n.startsWith('ETH-'))).toBe(true)
  })
})

describe('perps + straddle', () => {
  it('replays 2021–2026 and opens straddles on the same days as the backtest', () => {
    const series = ['BTC', 'ETH'].map((a) => seriesUntil(parseSeries(JSON.parse(readFileSync(join(process.cwd(), 'public', 'data', 'trend', `${a}.json`), 'utf8'))), '2026-12-15'))
    const start = backtestStart(series, 'options')
    const expected = backtestPerpsStraddle(series, start).trades.map((t) => `${t.asset} ${t.open}`).sort()

    const toMs = (d: string) => Date.parse(`${d}T00:00:00Z`)
    const history = new Map(series.map((s) => [s.asset, s.dates.map((d, i) => ({ t: toMs(d), c: s.close[i]! }))]))
    let memory: StrategyMemory = emptyMemory()
    const opened: string[] = []
    for (let i = start; i < series[0]!.dates.length - 1; i++) {
      const nowMs = toMs(series[0]!.dates[i + 1]!) + 5 * 60_000
      const markets = new Map<string, TrendMarket>()
      for (const s of series) {
        const closes = history.get(s.asset)!.slice(Math.max(0, i - 149), i + 1)
        const index = s.close[i]!
        // only build a chain on days a straddle could be bought, to keep the replay fast
        markets.set(s.asset, { asset: s.asset, closes, index, chain: [] })
      }
      const c: StrategyContext = { nowMs, navUsd: 100_000, shares: 100_000, markets, positions: [], memory, history }
      let out = STRATEGIES.BULL_PERPS_STRADDLE.run(c)
      if (out.memory.pending?.length) {
        for (const a of out.memory.pending) markets.get(a)!.chain = chainFor(a, markets.get(a)!.index, nowMs, [30])
        out = STRATEGIES.BULL_PERPS_STRADDLE.run({ ...c, memory: out.memory })
      }
      for (const [a, s] of Object.entries(out.memory.straddles ?? {})) if (!opened.includes(`${a} ${s.opened}`)) opened.push(`${a} ${s.opened}`)
      memory = out.memory
    }
    expect(opened.sort()).toEqual(expected)
    expect(opened).toHaveLength(28)
  }, 120_000)

  it('sizes the perps on NAV less the open straddle premium', () => {
    const memory: StrategyMemory = { ...emptyMemory(), signalDay: '2025-12-30', regimes: { BTC: 'bull', ETH: 'bull' }, straddles: { BTC: { call: 'BTC-20260131-50000-C', put: 'BTC-20260131-50000-P', strike: 50_000, expiry: (T0 + 30 * DAY) / 1000, qty: 0.1, premiumUsd: 7_500, shares: 100_000, opened: '2025-12-30' } } }
    const c = ctx({ BTC: rising(150, 50_000), ETH: rising(150, 2_000) }, { memory })
    const out = STRATEGIES.BULL_PERPS_STRADDLE.run(c)
    const eth = c.markets.get('ETH')!.index
    expect(out.targets['ETH-PERP']).toBeCloseTo((1.5 * (100_000 - 7_500) * WEIGHTS.ETH!) / eth, 6)
  })
})
