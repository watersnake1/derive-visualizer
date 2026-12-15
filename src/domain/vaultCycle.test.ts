import { describe, expect, it } from 'vitest'
import type { Trade } from '../api/schemas'
import { black76 } from './black76'
import { quoteSnapshot, type AssetHistory } from './history'
import type { AssetSignals } from './signals'
import type { SviParams } from './svi'
import type { OptionPoint } from './types'
import { emptyState, fillStats, runCycle, shadowFilled, signalExits, SHADOW_TTL_MS, type AssetMarket, type KeeperState } from './vaultCycle'
import { VAULTS, type VaultSpec } from './vaults'

// ── cycle ────────────────────────────────────────────────────────────────────

const NOW_MS = 1_800_000_000_000
const NOW = NOW_MS / 1000
const VOL = 0.6
const TEST_VAULT: VaultSpec = { ...VAULTS.PRIME, assets: ['BTC'], pairs: [] }

function market(asset: string, spot = 100): AssetMarket {
  const chain: OptionPoint[] = []
  const svis: SviParams[] = []
  for (const dte of [7, 14, 21, 30]) {
    const expiry = NOW + dte * 86_400
    const t = dte / 365
    svis.push({ expiry, a: VOL * VOL * t, b: 0, rho: 0, m: 0, sigma: 0.1, fwd: spot, refTau: t, timestamp: NOW })
    for (let k = 0.5; k <= 1.5001; k += 0.05) {
      const strike = Math.round(spot * k * 100) / 100
      for (const type of ['C', 'P'] as const) {
        const px = (v: number) => black76(type, spot, strike, t, v, 1)
        chain.push({
          name: `${asset}-${dte}-${strike}-${type}`, strike, expiry, tYears: t, dte, type,
          delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0,
          markIv: VOL, bidIv: VOL - 0.01, askIv: VOL + 0.01,
          forward: spot, df: 1, mark: px(VOL), bid: px(VOL - 0.01), ask: px(VOL + 0.01), bidSize: 1000, askSize: 1000,
          index: spot, openInterest: 0,
        })
      }
    }
  }
  const history: AssetHistory = { asset, generatedAt: NOW_MS, spot: { t: [NOW_MS], c: [spot] }, funding: { t: [], r: [] }, surface: [], flow: [] }
  return { asset, history, svis, chain, specs: new Map() }
}

function sig(asset: string, over: Partial<AssetSignals> = {}): AssetSignals {
  return {
    asset, spot: 100, surface: { d: '2027-01-15', atm7: VOL, atm30: VOL, rr25: 0, bf25: 0, n: 4, source: 'svi' },
    rvForecast: VOL, rv30: VOL, vrp: { value: 0, z: 0 }, skew: { value: 0, z: 0 }, realizedSkew: 1, wing: {}, realizedKurtosis: 0,
    term: { value: 0, z: 0 }, flow: {}, vault: {}, carry: {}, quoteEdge: {}, spreadPts: 2, trend: {},
    surfaceDays: 100, spotDays: 1000, confidence: 'high', ...over,
  }
}

const cheapVol = { vrp: { value: -10, z: -1.5 } }
const markets = new Map([['BTC', market('BTC')]])
const run = (state: KeeperState, over: Partial<AssetSignals>, extra: { nowMs?: number; halted?: boolean } = {}) =>
  runCycle({ vault: TEST_VAULT, nowMs: extra.nowMs ?? NOW_MS, nav: 10_000, markets, state, halted: extra.halted, signalsFor: (m) => sig(m.asset, over) })

describe('runCycle', () => {
  it('opens a triggered trade once, logs it, and holds it on the next cycle', () => {
    const first = run(emptyState(), cheapVol)
    const opened = first.decisions.filter((d) => d.kind === 'open')
    expect(opened.map((d) => d.sleeve)).toEqual(['buyConvexity'])
    expect(opened[0]!.ticket!.legs.length).toBeGreaterThan(0)
    expect(first.state.book.positions).toHaveLength(1)
    expect(first.decisions.at(-1)!.kind).toBe('cycle')

    const second = run(first.state, cheapVol, { nowMs: NOW_MS + 60_000 })
    expect(second.decisions.filter((d) => d.kind === 'open' || d.kind === 'close')).toEqual([])
    expect(second.state.book.positions).toHaveLength(1)
  })

  it('closes on the backtest signal exit (VRP z back above 0)', () => {
    const opened = run(emptyState(), cheapVol).state
    const out = run(opened, { vrp: { value: 2, z: 0.5 } }, { nowMs: NOW_MS + 60_000 })
    const closed = out.decisions.filter((d) => d.kind === 'close')
    expect(closed).toHaveLength(1)
    expect(closed[0]!.reason).toContain('VRP z back above 0')
    expect(out.state.book.positions[0]!.closedAt).toBe(NOW_MS + 60_000)
    expect(out.state.book.positions[0]!.realized).toBeTypeOf('number')
  })

  it('opens nothing while halted but says so', () => {
    const out = run(emptyState(), cheapVol, { halted: true })
    expect(out.state.book.positions).toEqual([])
    expect(out.decisions.some((d) => d.kind === 'skip' && d.reason.includes('halted'))).toBe(true)
  })

  it('skips trades that fail a ticket check and records why', () => {
    const noAsk = new Map([['BTC', { ...market('BTC'), chain: market('BTC').chain.map((p) => ({ ...p, ask: 0, askSize: 0 })) }]])
    const out = runCycle({ vault: TEST_VAULT, nowMs: NOW_MS, nav: 10_000, markets: noAsk, state: emptyState(), signalsFor: (m) => sig(m.asset, cheapVol) })
    expect(out.state.book.positions).toEqual([])
    expect(out.decisions.find((d) => d.kind === 'skip')?.reason).toContain('quoted both sides')
  })

  it('routes size beyond the top of book to RFQ instead of skipping', () => {
    const thin = new Map([['BTC', { ...market('BTC'), chain: market('BTC').chain.map((p) => ({ ...p, bidSize: 0.01, askSize: 0.01 })) }]])
    const out = runCycle({ vault: TEST_VAULT, nowMs: NOW_MS, nav: 10_000, markets: thin, state: emptyState(), signalsFor: (m) => sig(m.asset, cheapVol) })
    const opened = out.decisions.find((d) => d.kind === 'open')!
    expect(opened.reason).toContain('RFQ')
    expect(opened.ticket!.legs.every((l) => l.rfq)).toBe(true)
  })
})

describe('signalExits', () => {
  const pos = (sleeve: string) => ({ id: 'x@1', sleeve, assets: ['BTC'] }) as Parameters<typeof signalExits>[0]
  const s = (over: Partial<AssetSignals>) => new Map([['BTC', sig('BTC', over)]])

  it('mirrors the backtest exits per sleeve', () => {
    expect(signalExits(pos('sellVol'), s({ vrp: { z: -0.1 } }), undefined, undefined)).toHaveLength(1)
    expect(signalExits(pos('sellVol'), s({ vrp: { z: 0.1 } }), undefined, undefined)).toHaveLength(0)
    expect(signalExits(pos('skew'), s({ skew: { z: 0 } }), undefined, undefined)).toHaveLength(1)
    expect(signalExits(pos('calendar'), s({ term: { z: -1 } }), undefined, undefined)).toHaveLength(1)
    expect(signalExits(pos('relativeValue'), s({}), 10, 20)).toHaveLength(1)
    expect(signalExits(pos('relativeValue'), s({}), 11, 20)).toHaveLength(0)
  })
})

describe('per-vault buckets', () => {
  it('lets PRIME hold BTC and ETH trades side by side', () => {
    const both = new Map([['BTC', market('BTC')], ['ETH', market('ETH')]])
    const out = runCycle({ vault: { ...VAULTS.PRIME, pairs: [] }, nowMs: NOW_MS, nav: 10_000, markets: both, state: emptyState(), signalsFor: (m) => sig(m.asset, cheapVol) })
    expect(out.decisions.filter((d) => d.kind === 'open').map((d) => d.assets![0])).toEqual(['BTC', 'ETH'])
  })

  it('still blocks a second trade that would put most of the risk on one asset', () => {
    const crowded = runCycle({ vault: TEST_VAULT, nowMs: NOW_MS, nav: 10_000, markets, state: emptyState(), signalsFor: (m) => sig(m.asset, { ...cheapVol, term: { value: 5, z: 2 } }) })
    expect(crowded.decisions.filter((d) => d.kind === 'open')).toHaveLength(1)
    expect(crowded.decisions.find((d) => d.kind === 'skip')?.reason).toContain('in BTC')
  })
})

describe('shadow orders', () => {
  const trade = (name: string, price: number, timestamp: number): Trade =>
    ({ trade_id: 'x', instrument_name: name, timestamp, trade_price: price, trade_amount: 1, mark_price: price, index_price: 100, direction: 'sell', liquidity_role: 'taker' }) as Trade
  const order = { side: 'buy' as const, limit: 5, placedAt: NOW_MS, name: 'X' }

  it('a resting buy fills on a trade at or below the limit after it was placed, or when the ask comes to it', () => {
    expect(shadowFilled(order, [trade('X', 5.1, NOW_MS + 1)], undefined).filled).toBe(false)
    expect(shadowFilled(order, [trade('X', 4.9, NOW_MS - 1)], undefined).filled).toBe(false) // before placement
    expect(shadowFilled(order, [trade('Y', 4.9, NOW_MS + 1)], undefined).filled).toBe(false) // other instrument
    expect(shadowFilled(order, [trade('X', 5, NOW_MS + 60_000)], undefined)).toEqual({ filled: true, at: NOW_MS + 60_000 })
    expect(shadowFilled(order, [], { ask: 4.95, bid: 4 } as OptionPoint).filled).toBe(true)
    expect(shadowFilled({ ...order, side: 'sell' }, [trade('X', 5.2, NOW_MS + 1)], undefined).filled).toBe(true)
  })

  it('opening a trade places one shadow per leg; they resolve as filled or expire unfilled', () => {
    const opened = run(emptyState(), cheapVol)
    const shadows = opened.state.shadows!
    expect(shadows.length).toBe(opened.state.book.positions[0]!.legs.length)
    expect(shadows.every((o) => o.stage === 'entry' && (o.side === 'buy' ? o.limit <= o.touch : o.limit >= o.touch))).toBe(true)

    // A trade through the first leg's limit fills it; the rest keep resting.
    const first = shadows[0]!
    const through = new Map([['BTC', { ...market('BTC'), trades: [trade(first.name, first.side === 'buy' ? first.limit - 0.01 : first.limit + 0.01, NOW_MS + 30 * 60_000)] }]])
    const next = runCycle({ vault: TEST_VAULT, nowMs: NOW_MS + 3_600_000, nav: 10_000, markets: through, state: opened.state, signalsFor: (m) => sig(m.asset, cheapVol) })
    const fills = next.decisions.filter((d) => d.kind === 'fill')
    expect(fills).toHaveLength(1)
    expect(fills[0]!.fill).toMatchObject({ filled: true, waitMin: 30, stage: 'entry' })
    expect(fills[0]!.fill!.savedUsd).toBeGreaterThan(0)
    expect(next.state.shadows).toHaveLength(shadows.length - 1)

    // Past the TTL the others expire unfilled.
    const later = run(next.state, cheapVol, { nowMs: NOW_MS + SHADOW_TTL_MS + 1 })
    const expired = later.decisions.filter((d) => d.kind === 'fill')
    expect(expired.length).toBe(shadows.length - 1)
    expect(expired.every((d) => !d.fill!.filled && d.fill!.savedUsd === 0)).toBe(true)
    expect(fillStats([...fills, ...expired], () => 'all')[0]).toMatchObject({ orders: shadows.length, filled: 1 })
  })
})

describe('quoteSnapshot', () => {
  it('measures near-the-money spread by tenor, the two-sided share and depth', () => {
    const q = quoteSnapshot(market('BTC').chain, NOW_MS)!
    expect(q.spreadFront).toBeCloseTo(2, 6) // chain is quoted ±1 vol pt
    expect(q.spreadMonth).toBeCloseTo(2, 6)
    expect(q.twoSided).toBe(q.near)
    expect(q.depthContracts).toBe(1000)
    expect(q.depthUsd).toBe(100_000)
    const oneSided = market('BTC').chain.map((p) => ({ ...p, bid: 0 }))
    expect(quoteSnapshot(oneSided, NOW_MS)).toMatchObject({ twoSided: 0, spreadFront: undefined })
  })
})
