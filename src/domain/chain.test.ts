import { describe, expect, it } from 'vitest'
import { instrumentsPageSchema, tickersSchema } from '../api/schemas'
import { expiryDateKey } from '../api/queries'
import { buildChain, filterChain, otmPoints } from './chain'
import instrumentsJson from '../__fixtures__/instruments-20261225.json'
import tickersJson from '../__fixtures__/tickers-20261225.json'

// Snapshot timestamp of the captured tickers (2026-12-01).
const NOW = 1796142877230
const { instruments } = instrumentsPageSchema.parse(instrumentsJson)
const { tickers } = tickersSchema.parse(tickersJson)

describe('schemas', () => {
  it('parses compact ticker keys and string numbers', () => {
    const t = tickers['BTC-20261225-68000-C']!
    expect(t.option_pricing).toMatchObject({ d: 0.16082, i: 0.4263, v: 37.7213, t: -34.00821, f: 60709 })
    expect(t.I).toBe(60554)
  })
})

describe('expiryDateKey', () => {
  it('formats unix seconds as UTC YYYYMMDD', () => {
    expect(expiryDateKey(1798185600)).toBe('20261225')
  })
})

describe('buildChain', () => {
  const chain = buildChain(instruments, tickers, NOW)

  it('joins every instrument with its ticker', () => {
    expect(chain).toHaveLength(instruments.length)
    const p = chain.find((c) => c.name === 'BTC-20261225-68000-C')!
    expect(p).toMatchObject({ strike: 68000, type: 'C', delta: 0.16082, markIv: 0.4263, forward: 60709 })
    expect(p.dte).toBeCloseTo(23.64, 1)
  })

  it('skips instruments without a ticker and expired ones', () => {
    expect(buildChain(instruments, {}, NOW)).toEqual([])
    expect(buildChain(instruments, tickers, 1798185600 * 1000 + 1)).toEqual([])
  })

  it('filters by strike window and min DTE', () => {
    expect(filterChain(chain, 60000, { minDte: 0, strikeRange: 0.05 }).every((p) => p.strike <= 63000)).toBe(true)
    expect(filterChain(chain, 60000, { minDte: 30, strikeRange: 1 })).toEqual([])
  })
})

describe('otmPoints', () => {
  it('uses puts below the forward and calls above', () => {
    const otm = otmPoints(buildChain(instruments, tickers, NOW))
    const strikes = new Set(otm.map((p) => p.strike))
    expect(otm).toHaveLength(strikes.size)
    for (const p of otm) expect(p.type).toBe(p.strike < p.forward ? 'P' : 'C')
  })
})
