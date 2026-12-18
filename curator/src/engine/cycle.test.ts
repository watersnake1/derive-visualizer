import { describe, expect, it } from 'vitest'
import type { TrendMarket } from '../../../src/domain/vaultCycle'
import { newPaperBook, PaperExchange, type MarketSource } from '../exchange/paper'
import type { VaultInfo } from '../exchange/types'
import { STRATEGIES } from '../strategies'
import { emptyMemory, type StrategyMemory } from '../strategies/types'
import { DAY, market, rising, T0 } from '../testkit'
import { runSubaccountCycle, runVaultCycle, type CycleInput, type SubaccountCycleInput } from './cycle'

const NOW = T0 + 10 * 60_000
const paths = { BTC: rising(150, 50_000), ETH: rising(150, 2_000) }

/** Markets fixed at the given paths, rebuilt for whatever time the engine asks about. */
const fixed = (optionDays: number[] = []): MarketSource => ({
  async loadMarket(asset: string, _req: unknown, nowMs: number): Promise<TrendMarket> {
    return market(asset, paths[asset as 'BTC' | 'ETH'], nowMs, optionDays)
  },
})

function setup(seed = 100_000, im = 0.1) {
  const book = newPaperBook(seed)
  book.imPerNotional = im
  const ex = new PaperExchange(book, fixed())
  return { ex, book }
}

async function cycle(ex: PaperExchange, memory: StrategyMemory, nowMs: number, over: Partial<CycleInput> = {}) {
  return runVaultCycle({ ex, strategy: STRATEGIES.BULL_PERPS, vaultId: 1, key: 'test', depositAssetName: 'USDC', memory, nowMs, ...over })
}

const perp = (ex: PaperExchange, name: string) => ex.book.perps[name]?.size ?? 0
const kinds = (events: { kind: string }[]) => events.map((e) => e.kind)

describe('runVaultCycle on a paper vault', () => {
  it('opens the book on the first close', async () => {
    const { ex } = setup()
    const r = await cycle(ex, emptyMemory(), NOW)
    expect(perp(ex, 'BTC-PERP')).toBeCloseTo((1.5 * 100_000 * 0.5) / paths.BTC.at(-1)!, 2)
    expect(perp(ex, 'ETH-PERP')).toBeGreaterThan(0)
    expect(r.memory.signalDay).toBeDefined()
  })

  it('mints a deposit at the share price and scales the book up with the shares', async () => {
    const { ex, book } = setup()
    const first = await cycle(ex, emptyMemory(), NOW)
    const btc0 = perp(ex, 'BTC-PERP')
    const shares0 = book.shares
    ex.requestDeposit('0xholder', 50_000, NOW + 1_000)
    const r = await cycle(ex, first.memory, NOW + 3_600_000)
    expect(kinds(r.events)).toContain('mint')
    expect(book.deposits).toHaveLength(0)
    const price = r.events.find((e) => e.kind === 'mint')!.data!.sharePrice as number
    expect(book.shares).toBeCloseTo(shares0 + 50_000 / price, 6)
    expect(perp(ex, 'BTC-PERP') / btc0).toBeCloseTo(book.shares / shares0, 2)
  })

  it('unwinds pro rata to pay a withdrawal the margin cannot cover, then burns it', async () => {
    const { ex, book } = setup(100_000, 0.5) // heavy margin: 1.5× perps lock up most of the cash
    const first = await cycle(ex, emptyMemory(), NOW)
    const btc0 = perp(ex, 'BTC-PERP')
    const shares0 = book.shares
    ex.requestWithdraw('0xholder', 0.4 * shares0, NOW + 1_000)
    const r = await cycle(ex, first.memory, NOW + 3_600_000)
    expect(kinds(r.events)).toContain('burn')
    expect(book.withdrawals).toHaveLength(0)
    expect(book.shares).toBeCloseTo(0.6 * shares0, 6)
    expect(perp(ex, 'BTC-PERP') / btc0).toBeCloseTo(0.6, 2)
    // next cycle: nothing left to do
    const again = await cycle(ex, r.memory, NOW + 7_200_000)
    expect(kinds(again.events).filter((k) => k === 'order')).toHaveLength(0)
  })

  it('nets a deposit against a withdrawal without trading', async () => {
    const { ex, book } = setup()
    const first = await cycle(ex, emptyMemory(), NOW)
    const shares0 = book.shares
    const price = (await ex.vault(1)).sharePrice!
    ex.requestDeposit('0xa', 30_000, NOW + 1_000)
    ex.requestWithdraw('0xb', 30_000 / price, NOW + 2_000)
    const r = await cycle(ex, first.memory, NOW + 3_600_000)
    expect(kinds(r.events)).toEqual(expect.arrayContaining(['mint', 'burn']))
    expect(kinds(r.events)).not.toContain('order')
    expect(book.shares).toBeCloseTo(shares0, 6)
  })

  it('leaves a small flow inside the 2% band alone', async () => {
    const { ex } = setup()
    const first = await cycle(ex, emptyMemory(), NOW)
    ex.requestDeposit('0xa', 1_000, NOW + 1_000)
    const r = await cycle(ex, first.memory, NOW + 3_600_000)
    expect(kinds(r.events)).toContain('mint')
    expect(kinds(r.events)).not.toContain('order')
  })

  it('settles and trades nothing while Derive cannot price the vault', async () => {
    const { ex, book } = setup()
    const first = await cycle(ex, emptyMemory(), NOW)
    ex.requestDeposit('0xa', 50_000, NOW + 1_000)
    const unpriced = Object.assign(Object.create(Object.getPrototypeOf(ex)) as PaperExchange, ex, { vault: async (id: number): Promise<VaultInfo> => ({ ...(await PaperExchange.prototype.vault.call(ex, id)), sharePrice: null, navUsd: null }) })
    const r = await cycle(unpriced, first.memory, NOW + 3_600_000)
    expect(kinds(r.events)).toEqual(['warn'])
    expect(book.deposits).toHaveLength(1)
  })

  it('warns when a withdrawal has waited more than 7 days', async () => {
    const { ex } = setup()
    const first = await cycle(ex, emptyMemory(), NOW)
    ex.requestWithdraw('0xa', 10, NOW - 8 * DAY)
    const r = await cycle(ex, first.memory, NOW + 3_600_000)
    expect(r.events.some((e) => e.kind === 'warn' && /waited 8\.\d days/.test(e.reason))).toBe(true)
  })

  it('rejects a deposit that would take NAV past the cap', async () => {
    const { ex, book } = setup()
    book.mtmCapUsd = 120_000
    const first = await cycle(ex, emptyMemory(), NOW)
    ex.requestDeposit('0xa', 50_000, NOW + 1_000)
    const r = await cycle(ex, first.memory, NOW + 3_600_000)
    expect(kinds(r.events)).toContain('reject')
    expect(book.deposits).toHaveLength(0)
  })

  it('in plan-only mode journals the orders without sending them', async () => {
    const { ex, book } = setup()
    const r = await cycle(ex, emptyMemory(), NOW, { trade: false })
    expect(r.events.filter((e) => e.kind === 'order').every((e) => e.data?.sent === false)).toBe(true)
    expect(Object.keys(book.perps)).toHaveLength(0)
  })

  it('buys calls for the options vault and a straddle plus perps for the overlay vault', async () => {
    const book = newPaperBook(100_000)
    const ex = new PaperExchange(book, fixed([14, 30, 60, 98]))
    await runVaultCycle({ ex, strategy: STRATEGIES.BULL_OPTIONS, vaultId: 1, key: 'test', depositAssetName: 'USDC', memory: emptyMemory(), nowMs: NOW })
    expect(Object.keys(book.options).filter((n) => n.endsWith('-C'))).toHaveLength(2)

    const book2 = newPaperBook(100_000)
    const ex2 = new PaperExchange(book2, fixed([14, 30, 60, 98]))
    const memory: StrategyMemory = { ...emptyMemory(), pending: ['BTC'], signalDay: new Date(NOW - DAY).toISOString().slice(0, 10), regimes: { BTC: 'bull', ETH: 'bull' } }
    const r = await runVaultCycle({ ex: ex2, strategy: STRATEGIES.BULL_PERPS_STRADDLE, vaultId: 1, key: 'test', depositAssetName: 'USDC', memory, nowMs: NOW })
    const legs = Object.keys(book2.options)
    expect(legs.some((n) => n.startsWith('BTC-') && n.endsWith('-C')) && legs.some((n) => n.startsWith('BTC-') && n.endsWith('-P'))).toBe(true)
    expect(r.memory.straddles?.BTC?.premiumUsd).toBeCloseTo(7_500, -1)
    expect(book2.perps['ETH-PERP']!.size * paths.ETH.at(-1)!).toBeCloseTo(1.5 * 0.5 * (100_000 - r.memory.straddles!.BTC!.premiumUsd), -2)
  })
})

describe('runSubaccountCycle on a plain paper subaccount', () => {
  const sub = (ex: PaperExchange, memory: StrategyMemory, nowMs: number, over: Partial<SubaccountCycleInput> = {}) =>
    runSubaccountCycle({ ex, strategy: STRATEGIES.BULL_PERPS, subaccountId: 7, key: 'sub-test', depositAssetName: 'USDC', memory, nowMs, ...over })

  it('sizes on the subaccount value at the close and holds the book until the next close', async () => {
    const { ex, book } = setup(10_000)
    const first = await sub(ex, emptyMemory(), NOW)
    const btc0 = perp(ex, 'BTC-PERP')
    expect(btc0).toBeCloseTo((1.5 * 10_000 * 0.5) / paths.BTC.at(-1)!, 3)
    expect(first.events.at(-1)!.reason).toMatch(/^subaccount 7 · value \$/)

    book.cash += 5_000 // a transfer in, mid-day
    const mid = await sub(ex, first.memory, NOW + 3_600_000)
    expect(kinds(mid.events)).not.toContain('order')
    expect(perp(ex, 'BTC-PERP')).toBe(btc0)

    await sub(ex, mid.memory, NOW + DAY)
    expect(perp(ex, 'BTC-PERP') / btc0).toBeCloseTo(15_000 / 10_000, 2)
  })

  it('skips a leg below the minimum order size and still opens the other', async () => {
    const book = newPaperBook(200)
    const ex = new PaperExchange(book, {
      async loadMarket(asset: string, _req: unknown, nowMs: number) {
        const m = market(asset, paths[asset as 'BTC' | 'ETH'], nowMs)
        if (asset === 'BTC') m.perp = { ...m.perp!, min: 0.01, step: 0.0001 }
        return m
      },
    })
    const r = await sub(ex, emptyMemory(), NOW)
    expect(perp(ex, 'BTC-PERP')).toBe(0)
    expect(r.events.some((e) => e.kind === 'skip' && /BTC-PERP: change .* below the minimum 0.01/.test(e.reason))).toBe(true)
    expect(perp(ex, 'ETH-PERP')).toBeCloseTo((1.5 * 200 * 0.5) / paths.ETH.at(-1)!, 3)
  })

  it('leaves positions on other assets alone', async () => {
    const { ex, book } = setup(10_000)
    book.perps['SOL-PERP'] = { size: 5, mark: 100 }
    const r = await sub(ex, emptyMemory(), NOW)
    expect(book.perps['SOL-PERP']!.size).toBe(5)
    expect(r.events.some((e) => e.kind === 'skip' && e.reason.includes('5 SOL-PERP'))).toBe(true)
    expect(perp(ex, 'BTC-PERP')).toBeGreaterThan(0)
  })

  it('only journals the orders when trading is off', async () => {
    const { ex } = setup(10_000)
    const r = await sub(ex, emptyMemory(), NOW, { trade: false })
    expect(perp(ex, 'BTC-PERP')).toBe(0)
    expect(r.events.filter((e) => e.kind === 'order').every((e) => e.reason.startsWith('would '))).toBe(true)
  })
})
