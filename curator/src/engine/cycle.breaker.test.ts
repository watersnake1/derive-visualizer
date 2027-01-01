import { describe, expect, it } from 'vitest'
import type { TrendMarket } from '../../../src/domain/vaultCycle'
import type { DvolFeed } from '../exchange/dvol'
import { newPaperBook, PaperExchange, type MarketSource } from '../exchange/paper'
import { STRATEGIES } from '../strategies'
import { emptyMemory, type Strategy, type StrategyMemory } from '../strategies/types'
import { chainFor, DAY, indexCandles, market, rising, T0 } from '../testkit'
import { runSubaccountCycle, runVaultCycle, type BreakerSetup } from './cycle'

const H = 3_600_000
const NOW = T0 + 10 * 60_000
const paths = { BTC: rising(150, 50_000), ETH: rising(150, 2_000) }

/** A market that only ever trends up; the breaker's index window and DVOL are set per test. */
function setup(seed = 100_000) {
  const feed = {
    window: { BTC: { high: 100, low: 99, close: 100 }, ETH: { high: 10, low: 9.9, close: 10 } } as Record<string, { high: number; low: number; close: number }>,
    dvol: { BTC: { now: 50, low24: 49 }, ETH: { now: 60, low24: 59 } } as Record<string, { now: number; low24: number }>,
  }
  const src: MarketSource = {
    async loadMarket(asset: string, _req: unknown, nowMs: number): Promise<TrendMarket> {
      const m = market(asset, paths[asset as 'BTC' | 'ETH'], nowMs)
      m.chain = chainFor(asset, paths[asset as 'BTC' | 'ETH'].at(-1)!, NOW, [60])
      return m
    },
    async indexWindow(asset: string, _f: number, toMs: number) {
      return indexCandles(toMs, feed.window[asset]!)
    },
  }
  const dvol: DvolFeed = { read: async (a) => feed.dvol[a]! }
  const breaker: BreakerSetup = { dvol, sleep: async () => undefined }
  const ex = new PaperExchange(newPaperBook(seed), src)
  const crash = () => {
    feed.window.BTC = { high: 100, low: 77, close: 77 }
    feed.dvol.BTC = { now: 85, low24: 50 }
  }
  const calm = () => {
    feed.window.BTC = { high: 100, low: 99, close: 100 }
    feed.dvol.BTC = { now: 50, low24: 49 }
  }
  return { ex, breaker, crash, calm }
}

const held = (ex: PaperExchange) => [...Object.keys(ex.book.perps), ...Object.keys(ex.book.options)]

async function vaultCycle(s: ReturnType<typeof setup>, memory: StrategyMemory, nowMs: number, strategy: Strategy = STRATEGIES.BULL_PERPS) {
  return runVaultCycle({ ex: s.ex, strategy, vaultId: 1, key: 't', depositAssetName: 'USDC', memory, nowMs, breaker: s.breaker })
}

describe('the circuit breaker in a vault cycle', () => {
  it('trips at the start of a cycle, sells everything and holds cash while the strategy still wants the trade', async () => {
    const s = setup()
    const first = await vaultCycle(s, emptyMemory(), NOW)
    expect(held(s.ex)).toEqual(['BTC-PERP', 'ETH-PERP'])
    expect(first.events.find((e) => e.kind === 'cycle')!.reason).toMatch(/breaker armed \(BTC \+0\.0% from 24h high/)
    s.crash()
    const r = await vaultCycle(s, first.memory, NOW + H)
    expect(held(s.ex)).toEqual([])
    expect(r.memory.breaker).toMatchObject({ status: 'halted', flat: true })
    expect(r.events.some((e) => e.kind === 'breaker' && /TRIPPED: BTC -23\.0%/.test(e.reason))).toBe(true)
    expect(r.events.find((e) => e.kind === 'cycle')!.reason).toMatch(/breaker HALTED since/)
    // the trend is still up, but nothing is bought back while halted, even once the market calms
    s.calm()
    const again = await vaultCycle(s, r.memory, NOW + 2 * H)
    expect(held(s.ex)).toEqual([])
    expect(again.events.filter((e) => e.kind === 'order')).toEqual([])
    expect(again.memory.breaker?.status).toBe('halted')
  })

  it('keeps settling deposits and withdrawals while halted', async () => {
    const s = setup()
    const first = await vaultCycle(s, emptyMemory(), NOW)
    s.crash()
    const halted = await vaultCycle(s, first.memory, NOW + H)
    const shares0 = s.ex.book.shares
    s.ex.requestDeposit('0xa', 20_000, NOW + H)
    s.ex.requestWithdraw('0xb', 0.5 * shares0, NOW + H)
    const r = await vaultCycle(s, halted.memory, NOW + 2 * H)
    expect(r.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['mint', 'burn']))
    expect(s.ex.book.deposits).toHaveLength(0)
    expect(s.ex.book.withdrawals).toHaveLength(0)
    expect(held(s.ex)).toEqual([])
  })

  it('re-enters only at the first daily close after the 24-hour halt has cleared', async () => {
    const s = setup()
    const first = await vaultCycle(s, emptyMemory(), NOW)
    s.crash()
    let r = await vaultCycle(s, first.memory, NOW + H) // trips at Jan 1 01:10
    s.calm()
    r = await vaultCycle(s, r.memory, NOW + 23 * H + 50 * 60_000) // Jan 2 00:00 close, inside the halt: consumed, still cash
    expect(r.memory.breaker?.status).toBe('halted')
    expect(held(s.ex)).toEqual([])
    r = await vaultCycle(s, r.memory, NOW + 25 * H + 5 * 60_000) // halt over, conditions clear: waits for the next close
    expect(r.memory.breaker).toMatchObject({ status: 'resuming' })
    expect(held(s.ex)).toEqual([])
    expect(r.events.find((e) => e.kind === 'cycle')!.reason).toMatch(/re-entering at the next close/)
    r = await vaultCycle(s, r.memory, T0 + 2 * DAY + 5 * 60_000) // Jan 3 00:05: the close after the halt
    expect(r.memory.breaker).toBeUndefined()
    expect(r.events.some((e) => e.kind === 'breaker' && /re-armed/.test(e.reason))).toBe(true)
    expect(held(s.ex)).toEqual(['BTC-PERP', 'ETH-PERP'])
  })

  it('the options strategy sells its calls on a trip and buys fresh ones at the re-entry close', async () => {
    const s = setup()
    const first = await vaultCycle(s, emptyMemory(), NOW, STRATEGIES.BULL_OPTIONS)
    expect(Object.keys(s.ex.book.options)).toHaveLength(2)
    s.crash()
    let r = await vaultCycle(s, first.memory, NOW + H, STRATEGIES.BULL_OPTIONS)
    expect(held(s.ex)).toEqual([])
    expect(r.memory.book!.amounts).toEqual({})
    s.calm()
    r = await vaultCycle(s, r.memory, NOW + 25 * H + 5 * 60_000, STRATEGIES.BULL_OPTIONS)
    expect(r.memory.breaker?.status).toBe('resuming')
    expect(held(s.ex)).toEqual([])
    r = await vaultCycle(s, r.memory, T0 + 2 * DAY + 5 * 60_000, STRATEGIES.BULL_OPTIONS)
    expect(r.memory.breaker).toBeUndefined()
    expect(Object.keys(s.ex.book.options)).toHaveLength(2)
  })

  it('without breaker feeds a cycle does no checks', async () => {
    const s = setup()
    const r = await runVaultCycle({ ex: s.ex, strategy: STRATEGIES.BULL_PERPS, vaultId: 1, key: 't', depositAssetName: 'USDC', memory: emptyMemory(), nowMs: NOW })
    expect(r.events.find((e) => e.kind === 'cycle')!.reason).not.toMatch(/breaker/)
  })
})

describe('the circuit breaker on a plain subaccount', () => {
  it('closes only the strategy’s own positions', async () => {
    const s = setup(5_000)
    const first = await runSubaccountCycle({ ex: s.ex, strategy: STRATEGIES.BULL_PERPS, subaccountId: 7, key: 't', depositAssetName: 'USDC', memory: emptyMemory(), nowMs: NOW, breaker: s.breaker })
    s.ex.book.perps['SOL-PERP'] = { size: 3, mark: 100 }
    s.crash()
    const r = await runSubaccountCycle({ ex: s.ex, strategy: STRATEGIES.BULL_PERPS, subaccountId: 7, key: 't', depositAssetName: 'USDC', memory: first.memory, nowMs: NOW + H, breaker: s.breaker })
    expect(held(s.ex)).toEqual(['SOL-PERP'])
    expect(r.memory.breaker).toMatchObject({ status: 'halted', flat: true })
  })
})
