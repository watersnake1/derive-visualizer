import { describe, expect, it } from 'vitest'
import type { TrendMarket } from '../../../src/domain/vaultCycle'
import type { DvolFeed } from '../exchange/dvol'
import { dvolFromCandles } from '../exchange/dvol'
import { newPaperBook, PaperExchange, type MarketSource } from '../exchange/paper'
import type { Fill, OrderRequest } from '../exchange/types'
import { STRATEGIES } from '../strategies'
import { emptyMemory, type BreakerState } from '../strategies/types'
import { chainFor, indexCandles, market, rising, T0 } from '../testkit'
import { BREAKER, checkBreaker, evaluateBreaker, readBreaker, stepBreaker, unwindAll, type BreakerReading } from './breaker'
import { EMERGENCY_EXECUTION } from './orders'

const H = 3_600_000
const NOW = T0 + 10 * 60_000
const btc = (drop: number, vol?: number): BreakerReading => ({ asset: 'BTC', index: 100 * (1 + drop), high24: 100, low24: 100 * (1 + drop), ...(vol ? { dvol: { now: 50 * vol, low24: 50 } } : {}) })
const eth = (move: number, vol?: number): BreakerReading => ({ asset: 'ETH', index: 10 * (1 + move), high24: Math.max(10, 10 * (1 + move)), low24: Math.min(10, 10 * (1 + move)), ...(vol ? { dvol: { now: 60 * vol, low24: 60 } } : {}) })

describe('evaluateBreaker: bull strategies', () => {
  it('trips on a 20% drop from the 24h high with DVOL at 1.5× its 24h low', () => {
    expect(evaluateBreaker('long', [btc(-0.2, 1.5), eth(0, 1)]).tripped).toBe(true)
    expect(evaluateBreaker('long', [btc(-0.22, 1.6)]).asset).toBe('BTC')
  })
  it('needs both: a drop without the vol spike, or a vol spike without the drop, does not trip', () => {
    expect(evaluateBreaker('long', [btc(-0.3, 1.3)]).tripped).toBe(false)
    expect(evaluateBreaker('long', [btc(-0.18, 1.9)]).tripped).toBe(false)
  })
  it('falls back to a 25% drop alone when DVOL is unavailable', () => {
    expect(evaluateBreaker('long', [btc(-0.22)]).tripped).toBe(false)
    const ev = evaluateBreaker('long', [btc(-0.26)])
    expect(ev.tripped).toBe(true)
    expect(ev.reason).toMatch(/price-only/)
  })
  it('one asset tripping trips the whole book', () => {
    const ev = evaluateBreaker('long', [btc(-0.05, 1.1), eth(-0.24, 1.7)])
    expect(ev).toMatchObject({ tripped: true, asset: 'ETH' })
    expect(ev.detail).toMatch(/BTC -5\.0% from 24h high, DVOL 1\.10× · ETH -24\.0%/)
  })
})

describe('evaluateBreaker: bear strategies', () => {
  it('trips on a 25% rally from the 24h low, on price alone', () => {
    expect(evaluateBreaker('short', [eth(0.25)]).tripped).toBe(true)
    expect(evaluateBreaker('short', [eth(0.22, 2)]).tripped).toBe(false)
  })
  it('ignores a crash and a vol spike', () => {
    expect(evaluateBreaker('short', [btc(-0.4, 2)]).tripped).toBe(false)
  })
})

describe('stepBreaker', () => {
  const trip = evaluateBreaker('long', [btc(-0.25, 1.8)])
  const calm = evaluateBreaker('long', [btc(-0.02, 1.05)])
  it('halts on a trip, holds at least 24h and until the trigger clears, then waits for a close', () => {
    const a = stepBreaker(undefined, trip, NOW)
    expect(a.state).toMatchObject({ status: 'halted', trippedAt: NOW, asset: 'BTC', flat: false })
    expect(a.notes[0]).toMatch(/TRIPPED/)
    const s = { ...a.state!, flat: true }
    expect(stepBreaker(s, calm, NOW + 23 * H).state).toBe(s)
    expect(stepBreaker(s, trip, NOW + 30 * H).state).toBe(s)
    const r = stepBreaker(s, calm, NOW + 24 * H)
    expect(r.state).toMatchObject({ status: 'resuming', clearedAt: NOW + 24 * H })
  })
  it('halts again if the trigger returns while waiting for the close', () => {
    const resuming: BreakerState = { status: 'resuming', trippedAt: NOW, asset: 'BTC', reason: 'x', flat: true, clearedAt: NOW + 25 * H }
    expect(stepBreaker(resuming, trip, NOW + 26 * H).state).toMatchObject({ status: 'halted', trippedAt: NOW + 26 * H, flat: false })
    expect(stepBreaker(resuming, calm, NOW + 26 * H).state).toBe(resuming)
    expect(stepBreaker(undefined, calm, NOW).state).toBeUndefined()
  })
})

describe('dvolFromCandles', () => {
  const rows = (vals: number[], endMs: number) => vals.map((v, k) => [endMs - (vals.length - 1 - k) * H, v, v, v, v] as [number, number, number, number, number])
  it('reads the hour in progress against the lowest close of the 24 before', () => {
    const vals = [...Array.from({ length: 24 }, (_, k) => 40 + k), 70]
    expect(dvolFromCandles('BTC', rows(vals, NOW), NOW)).toEqual({ now: 70, low24: 40 })
  })
  it('refuses stale or thin data', () => {
    expect(() => dvolFromCandles('BTC', rows(Array(25).fill(50), NOW - 3 * H), NOW)).toThrow(/old/)
    expect(() => dvolFromCandles('BTC', rows(Array(5).fill(50), NOW), NOW)).toThrow(/only 4/)
  })
})

// ── against the paper exchange ──

interface World {
  paths: Record<string, number[]>
  window: Record<string, { high: number; low: number; close: number }>
  dvol: Record<string, { now: number; low24: number } | undefined>
}

function world(): World {
  return {
    paths: { BTC: rising(150, 50_000), ETH: rising(150, 2_000) },
    window: { BTC: { high: 100, low: 99, close: 100 }, ETH: { high: 10, low: 9.9, close: 10 } },
    dvol: { BTC: { now: 50, low24: 49 }, ETH: { now: 60, low24: 59 } },
  }
}

/** Markets from the world's paths (a fixed option chain anchored at NOW), index candles from its window. */
function source(w: World): MarketSource {
  return {
    async loadMarket(asset: string, _req: unknown, nowMs: number): Promise<TrendMarket> {
      const m = market(asset, w.paths[asset]!, nowMs)
      m.chain = chainFor(asset, w.paths[asset]!.at(-1)!, NOW, [60])
      return m
    },
    async indexWindow(asset: string, _from: number, toMs: number) {
      return indexCandles(toMs, w.window[asset]!)
    },
  }
}

const dvolOf = (w: World): DvolFeed => ({
  async read(asset) {
    const d = w.dvol[asset]
    if (!d) throw new Error(`Deribit DVOL ${asset}: HTTP 503`)
    return d
  },
})

const noSleep = async () => undefined

describe('readBreaker', () => {
  it('reads the 24h window from the index candles and DVOL per asset', async () => {
    const w = world()
    w.window.BTC = { high: 120, low: 90, close: 95 }
    const ex = new PaperExchange(newPaperBook(1), source(w))
    const { readings, warnings } = await readBreaker(ex, dvolOf(w), ['BTC', 'ETH'], 'long', NOW)
    expect(warnings).toEqual([])
    expect(readings[0]).toEqual({ asset: 'BTC', index: 95, high24: 120, low24: 90, dvol: { now: 50, low24: 49 } })
  })
  it('falls back to price alone when DVOL fails, and skips an asset whose candles are stale', async () => {
    const w = world()
    w.dvol.BTC = undefined
    const src = source(w)
    const ex = new PaperExchange(newPaperBook(1), { ...src, indexWindow: async (a, f, t) => (a === 'ETH' ? indexCandles(t - 3 * H, w.window.ETH!) : src.indexWindow!(a, f, t)) })
    const { readings, warnings } = await readBreaker(ex, dvolOf(w), ['BTC', 'ETH'], 'long', NOW)
    expect(readings.map((r) => r.asset)).toEqual(['BTC'])
    expect(readings[0]!.dvol).toBeUndefined()
    expect(warnings.join('\n')).toMatch(/price-only rule[\s\S]*ETH index candles are 180 min old/)
  })
})

describe('checkBreaker and unwindAll', () => {
  async function opened(strategy = STRATEGIES.BULL_PERPS) {
    const w = world()
    const ex = new PaperExchange(newPaperBook(100_000), source(w))
    const { runVaultCycle } = await import('./cycle')
    const r = await runVaultCycle({ ex, strategy, vaultId: 1, key: 't', depositAssetName: 'USDC', memory: emptyMemory(), nowMs: NOW })
    return { w, ex, memory: r.memory }
  }

  it('on a crash with a vol spike, closes the whole book to cash at emergency limits and halts', async () => {
    const { w, ex, memory } = await opened()
    expect(Object.keys(ex.book.perps)).toEqual(['BTC-PERP', 'ETH-PERP'])
    w.window.BTC = { high: 100, low: 78, close: 78 }
    w.dvol.BTC = { now: 80, low24: 50 }
    const sent: OrderRequest[] = []
    const place = ex.placeIoc.bind(ex)
    ex.placeIoc = async (id: number, o: OrderRequest) => (sent.push(o), place(id, o))
    const r = await checkBreaker({ ex, accountId: 1, label: 'vault-1', depositAssetName: 'USDC', owns: () => true, nowMs: NOW + H, trade: true, strategy: STRATEGIES.BULL_PERPS, memory, dvol: dvolOf(w), sleep: noSleep })
    expect(ex.book.perps).toEqual({})
    expect(sent.every((o) => o.reduceOnly && o.side === 'sell')).toBe(true)
    const mark = w.paths.BTC!.at(-1)!
    expect(sent.find((o) => o.instrument === 'BTC-PERP')!.limitPrice).toBeCloseTo(mark * (1 - EMERGENCY_EXECUTION.perpSlippage), 6)
    expect(r.memory.breaker).toMatchObject({ status: 'halted', asset: 'BTC', flat: true })
    expect(r.memory.book!.amounts).toEqual({})
    expect(r.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['breaker', 'order']))
  })

  it('stays armed and trades nothing when calm', async () => {
    const { w, ex, memory } = await opened()
    const before = structuredClone(ex.book.perps)
    const r = await checkBreaker({ ex, accountId: 1, label: 'vault-1', depositAssetName: 'USDC', owns: () => true, nowMs: NOW + H, trade: true, strategy: STRATEGIES.BULL_PERPS, memory, dvol: dvolOf(w) })
    expect(r.memory.breaker).toBeUndefined()
    expect(r.events).toEqual([])
    expect(ex.book.perps).toEqual(before)
    expect(r.evaluation.detail).toMatch(/^BTC \+0\.0% from 24h high, DVOL 1\.02×/)
  })

  it('a bear book trips on a squeeze', async () => {
    const w = world()
    w.paths = { BTC: rising(150, 50_000).reverse(), ETH: rising(150, 2_000).reverse() }
    const ex = new PaperExchange(newPaperBook(100_000), source(w))
    const { runVaultCycle } = await import('./cycle')
    const first = await runVaultCycle({ ex, strategy: STRATEGIES.BEAR_PERPS, vaultId: 1, key: 't', depositAssetName: 'USDC', memory: emptyMemory(), nowMs: NOW })
    expect(ex.book.perps['BTC-PERP']!.size).toBeLessThan(0)
    w.window.ETH = { high: 13, low: 10, close: 12.6 }
    const r = await checkBreaker({ ex, accountId: 1, label: 'vault-1', depositAssetName: 'USDC', owns: () => true, nowMs: NOW + H, trade: true, strategy: STRATEGIES.BEAR_PERPS, memory: first.memory, dvol: dvolOf(w), sleep: noSleep })
    expect(r.memory.breaker).toMatchObject({ status: 'halted', asset: 'ETH' })
    expect(ex.book.perps).toEqual({})
  })

  it('closes options too (calls and puts, e.g. a straddle), retrying a partial fill', async () => {
    const w = world()
    const ex = new PaperExchange(newPaperBook(100_000), source(w))
    const chain = chainFor('BTC', w.paths.BTC!.at(-1)!, NOW, [60])
    const call = chain.find((o) => o.type === 'C' && o.strike === Math.round(w.paths.BTC!.at(-1)!))!.name
    const put = call.replace(/-C$/, '-P')
    ex.book.options = { [call]: 2, [put]: 2 }
    ex.book.perps = { 'BTC-PERP': { size: 1, mark: w.paths.BTC!.at(-1)! } }
    const place = ex.placeIoc.bind(ex)
    let first = true
    ex.placeIoc = async (id: number, o: OrderRequest): Promise<Fill> => {
      if (first && o.instrument === call) {
        first = false
        return place(id, { ...o, amount: o.amount / 2 })
      }
      return place(id, o)
    }
    const pauses: number[] = []
    const events: string[] = []
    const flat = await unwindAll({ ex, accountId: 1, label: 'x', depositAssetName: 'USDC', owns: () => true, nowMs: NOW + H, trade: true, log: (e) => events.push(e.reason), sleep: async (ms) => void pauses.push(ms) })
    expect(flat).toBe(true)
    expect(ex.book.options).toEqual({})
    expect(ex.book.perps).toEqual({})
    expect(pauses).toEqual([BREAKER.unwindPauseMs])
  })

  it('reports a position it cannot close (no bid) and leaves positions it does not own', async () => {
    const w = world()
    const src = source(w)
    const noBids: MarketSource = {
      ...src,
      async loadMarket(a, req, now) {
        const m = await src.loadMarket(a, req, now)
        m.chain = m.chain?.map((o) => ({ ...o, bid: 0 }))
        return m
      },
    }
    const ex = new PaperExchange(newPaperBook(100_000), noBids)
    const call = chainFor('BTC', w.paths.BTC!.at(-1)!, NOW, [60]).find((o) => o.type === 'C')!.name
    ex.book.options = { [call]: 1 }
    ex.book.perps = { 'SOL-PERP': { size: 5, mark: 100 } }
    const events: string[] = []
    const flat = await unwindAll({ ex, accountId: 1, label: 'x', depositAssetName: 'USDC', owns: (p) => !p.instrument.startsWith('SOL-'), nowMs: NOW + H, trade: true, log: (e) => events.push(e.reason), sleep: noSleep })
    expect(flat).toBe(false)
    expect(ex.book.options[call]).toBe(1)
    expect(ex.book.perps['SOL-PERP']!.size).toBe(5)
    expect(events.at(-1)).toMatch(/still open after 5 attempts/)
  })
})
