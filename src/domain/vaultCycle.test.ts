import { describe, expect, it } from 'vitest'
import type { OptionPoint } from './types'
import { dayKey, emptyState, runCycle, type KeeperState, type TrendMarket } from './vaultCycle'
import { VAULTS } from './vaults'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-16T06:00:00Z')
const NOW_SEC = NOW / 1000

/** 80 completed daily closes ending yesterday, moving `daily` per day to `last`, plus today's partial candle. */
function closes(last: number, daily: number, nowMs = NOW) {
  const today = Date.parse(dayKey(nowMs))
  const out = Array.from({ length: 80 }, (_, i) => ({ t: today - (80 - i) * DAY, c: last / (1 + daily) ** (79 - i) }))
  return [...out, { t: today, c: last * 0.5 }] // the partial candle must be ignored
}

function chain(asset: string, index: number, nowSec = NOW_SEC): OptionPoint[] {
  const out: OptionPoint[] = []
  for (const days of [20, 44, 72, 100])
    for (const k of [0.9, 1, 1.1]) {
      const strike = Math.round(index * k)
      const mark = Math.max(index - strike, 0) + index * 0.06
      out.push({ name: `${asset}-${days}D-${strike}-C`, type: 'C', strike, expiry: nowSec + days * 86_400, mark, bid: mark * 0.97, ask: mark * 1.03, forward: index, index } as OptionPoint)
    }
  return out
}

function market(asset: string, index: number, daily: number, nowMs = NOW): TrendMarket {
  return {
    asset,
    closes: closes(index, daily, nowMs),
    index,
    perp: { name: `${asset}-PERP`, mark: index, bid: index - 1, ask: index + 1, fundingHourly: 0.00001, step: 0.0001, min: 0.01 },
    chain: chain(asset, index, nowMs / 1000),
    specs: new Map(chain(asset, index, nowMs / 1000).map((o) => [o.name, { step: 0.01, min: 0.01 }])),
  }
}

const markets = (daily: number, btc = 50_000, eth = 2_000, nowMs = NOW) => new Map([['BTC', market('BTC', btc, daily, nowMs)], ['ETH', market('ETH', eth, daily, nowMs)]])
const run = (vault: keyof typeof VAULTS, m: Map<string, TrendMarket>, state: KeeperState = emptyState(100_000), nowMs = NOW, halted = false) => runCycle({ vault: VAULTS[vault], nowMs, markets: m, state, halted })

describe('bull perps vault', () => {
  it('in an uptrend, buys 1.5× of each half at the ask', () => {
    const out = run('BULL_PERPS', markets(0.01))
    expect(out.state.regimes).toEqual({ BTC: 'bull', ETH: 'bull' })
    expect(out.state.perps.BTC!.size).toBeCloseTo(1.5, 3) // 1.5 × 50k ÷ 50k
    expect(out.state.perps.ETH!.size).toBeCloseTo(37.5, 3)
    const trades = out.decisions.filter((d) => d.kind === 'trade')
    expect(trades.map((d) => d.trade!.price)).toEqual([50_001, 2_001])
    expect(out.holdings.reduce((a, h) => a + h.exposure, 0)).toBeCloseTo(1.5, 2) // 1.5× of each half = 1.5× NAV in total
    expect(out.state.signalDay).toBe('2026-12-15')
    // spread and fees only
    expect(100_000 - out.nav).toBeGreaterThan(0)
    expect(100_000 - out.nav).toBeLessThan(100)
  })

  it('in a downtrend, holds USDC', () => {
    const out = run('BULL_PERPS', markets(-0.01))
    expect(out.state.perps).toEqual({})
    expect(out.nav).toBe(100_000)
  })

  it('trades once a day: a second cycle the same day only marks the book', () => {
    const first = run('BULL_PERPS', markets(0.01))
    const later = NOW + 3_600_000
    const m = markets(0.01, 51_000, 2_000, later)
    const second = run('BULL_PERPS', m, first.state, later)
    expect(second.decisions.filter((d) => d.kind === 'trade')).toEqual([])
    // BTC up $1,000 on 1.5 contracts, less an hour of funding
    expect(second.nav - first.nav).toBeCloseTo(1_500 - 1.5 * 51_000 * 0.00001 - 37.5 * 2_000 * 0.00001, 0)
  })

  it('sells to flat when the trend turns down', () => {
    const first = run('BULL_PERPS', markets(0.01))
    const next = NOW + DAY
    const out = run('BULL_PERPS', markets(-0.01, 50_000, 2_000, next), first.state, next)
    expect(out.state.regimes.BTC).toBe('bear')
    expect(out.state.perps).toEqual({})
    expect(out.decisions.filter((d) => d.kind === 'trade').map((d) => d.trade!.side)).toEqual(['sell', 'sell'])
  })

  it('halted: may shrink the book, never grow it', () => {
    expect(run('BULL_PERPS', markets(0.01), emptyState(100_000), NOW, true).state.perps).toEqual({})
    const first = run('BULL_PERPS', markets(0.01))
    const next = NOW + DAY
    expect(run('BULL_PERPS', markets(-0.01, 50_000, 2_000, next), first.state, next, true).state.perps).toEqual({})
  })
})

describe('bull options vault', () => {
  it('in an uptrend, buys at-the-money calls ~60 days out on 2× each half', () => {
    const out = run('BULL_OPTIONS', markets(0.01))
    const btc = out.state.options.BTC!
    expect(btc.name).toBe('BTC-72D-50000-C')
    expect(btc.qty).toBeCloseTo(2, 2) // 2 × 50k ÷ 50k
    expect(out.state.options.ETH!.qty).toBeCloseTo(50, 2)
    const premium = btc.paid + out.state.options.ETH!.paid
    expect(premium / 100_000).toBeCloseTo(0.124, 2) // 6% of notional × 2× × both halves, at the ask
    expect(out.nav).toBeLessThan(100_000) // bought at the ask, marked at mid
  })

  it('sells when the trend turns down, and buys nothing in a downtrend', () => {
    expect(run('BULL_OPTIONS', markets(-0.01)).state.options).toEqual({})
    const first = run('BULL_OPTIONS', markets(0.01))
    const next = NOW + DAY
    const out = run('BULL_OPTIONS', markets(-0.01, 50_000, 2_000, next), first.state, next)
    expect(out.state.options).toEqual({})
    expect(out.decisions.filter((d) => d.kind === 'trade').every((d) => d.trade!.side === 'sell')).toBe(true)
  })

  it('settles at expiry and rolls straight into new calls if the trend is still up', () => {
    const first = run('BULL_OPTIONS', markets(0.01))
    const after = first.state.options.BTC!.expiry * 1000 + 3_600_000
    const out = run('BULL_OPTIONS', markets(0.01, 60_000, 2_400, after), first.state, after)
    const settle = out.decisions.find((d) => d.kind === 'settle' && d.asset === 'BTC')
    expect(settle?.reason).toContain('in the money')
    expect(out.state.options.BTC!.expiry).toBeGreaterThan(after / 1000 + 45 * 86_400)
  })

  it('caps the premium per roll, and retries when no call fits', () => {
    const rich = markets(0.01)
    for (const m of rich.values()) m.chain = m.chain!.map((o) => ({ ...o, ask: o.ask * 6, mark: o.mark * 6, bid: o.bid * 6 }))
    const capped = run('BULL_OPTIONS', rich)
    expect(capped.state.options.BTC!.paid).toBeLessThanOrEqual(0.4 * 50_000 * 1.01)

    const bare = markets(0.01)
    for (const m of bare.values()) m.chain = []
    const none = run('BULL_OPTIONS', bare)
    expect(none.state.pendingBuy).toEqual(['BTC', 'ETH'])
    const retry = run('BULL_OPTIONS', markets(0.01, 50_000, 2_000, NOW + 600_000), none.state, NOW + 600_000)
    expect(Object.keys(retry.state.options)).toEqual(['BTC', 'ETH'])
    expect(retry.state.pendingBuy).toBeUndefined()
  })
})

describe('bear vaults', () => {
  it('perps: in a downtrend, 1.5× short of each half at the bid; flat in an uptrend', () => {
    const out = run('BEAR_PERPS', markets(-0.01))
    expect(out.state.perps.BTC!.size).toBeCloseTo(-1.5, 3)
    expect(out.state.perps.ETH!.size).toBeCloseTo(-37.5, 3)
    expect(out.decisions.filter((d) => d.kind === 'trade').map((d) => [d.trade!.side, d.trade!.price])).toEqual([['sell', 49_999], ['sell', 1_999]])
    expect(out.holdings.reduce((a, h) => a + h.exposure, 0)).toBeCloseTo(-1.5, 2)
    expect(run('BEAR_PERPS', markets(0.01)).state.perps).toEqual({})
  })

  it('perps: a short gains as the price falls and receives funding', () => {
    const first = run('BEAR_PERPS', markets(-0.01))
    const later = NOW + 3_600_000
    const second = run('BEAR_PERPS', markets(-0.01, 49_000, 2_000, later), first.state, later)
    // BTC down $1,000 on 1.5 short contracts, plus an hour of funding received on both
    expect(second.nav - first.nav).toBeCloseTo(1_500 + 1.5 * 49_000 * 0.00001 + 37.5 * 2_000 * 0.00001, 0)
  })

  it('perps: covers to flat when the trend turns up', () => {
    const first = run('BEAR_PERPS', markets(-0.01))
    const next = NOW + DAY
    const out = run('BEAR_PERPS', markets(0.01, 50_000, 2_000, next), first.state, next)
    expect(out.state.perps).toEqual({})
    expect(out.decisions.filter((d) => d.kind === 'trade').map((d) => d.trade!.side)).toEqual(['buy', 'buy'])
  })

  it('options: in a downtrend, buys at-the-money puts ~60 days out on 2× each half; sells them when the trend turns up', () => {
    const withPuts = (m: Map<string, TrendMarket>) => {
      for (const x of m.values()) x.chain = [...x.chain!, ...x.chain!.map((o) => ({ ...o, type: 'P' as const, name: o.name.replace(/-C$/, '-P') }))]
      for (const x of m.values()) x.specs = new Map(x.chain!.map((o) => [o.name, { step: 0.01, min: 0.01 }]))
      return m
    }
    const out = run('BEAR_OPTIONS', withPuts(markets(-0.01)))
    expect(out.state.options.BTC!.name).toBe('BTC-72D-50000-P')
    expect(out.state.options.BTC!.type).toBe('P')
    expect(out.state.options.BTC!.qty).toBeCloseTo(2, 2)
    expect(run('BEAR_OPTIONS', withPuts(markets(0.01))).state.options).toEqual({})
    const next = NOW + DAY
    const turned = run('BEAR_OPTIONS', withPuts(markets(0.01, 50_000, 2_000, next)), out.state, next)
    expect(turned.state.options).toEqual({})
  })

  it('options: puts settle at the put payoff', () => {
    const m = markets(-0.01)
    for (const x of m.values()) {
      x.chain = x.chain!.map((o) => ({ ...o, type: 'P' as const, name: o.name.replace(/-C$/, '-P') }))
      x.specs = new Map(x.chain.map((o) => [o.name, { step: 0.01, min: 0.01 }]))
    }
    const first = run('BEAR_OPTIONS', m)
    const after = first.state.options.BTC!.expiry * 1000 + 3_600_000
    const out = run('BEAR_OPTIONS', markets(0.01, 40_000, 1_600, after), first.state, after)
    expect(out.decisions.find((d) => d.kind === 'settle' && d.asset === 'BTC')?.reason).toContain('paid $20000.00') // 2 puts × (50k − 40k)
  })
})
