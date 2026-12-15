import { describe, expect, it } from 'vitest'
import { tradesPageSchema, type Trade } from '../api/schemas'
import tradesJson from '../__fixtures__/option-trades-btc.json'
import { black76, impliedVol } from './black76'
import { enrichTrades, flowByExpiry, flowByStrike, summarize, takerRows } from './flow'
import type { OptionPoint } from './types'

const rows = tradesPageSchema.parse(tradesJson).trades

describe('impliedVol', () => {
  it('round-trips Black-76', () => {
    const price = black76('P', 60000, 55000, 0.05, 0.47, 0.997)
    expect(impliedVol('P', 60000, 55000, 0.05, 0.997, price)).toBeCloseTo(0.47, 6)
    expect(impliedVol('C', 100, 90, 0.1, 1, 9)).toBeUndefined() // below intrinsic
  })
})

describe('takerRows', () => {
  it('keeps one row per trade, preferring the taker', () => {
    const t = takerRows(rows)
    expect(new Set(t.map((r) => r.trade_id)).size).toBe(t.length)
    expect(t.every((r) => r.liquidity_role === 'taker')).toBe(true)
    expect(t.length).toBe(rows.length / 2)
  })
})

describe('enrichTrades', () => {
  const r = takerRows(rows)[0]!
  const o = r.instrument_name.split('-')
  const expiry = Date.UTC(+o[1]!.slice(0, 4), +o[1]!.slice(4, 6) - 1, +o[1]!.slice(6, 8), 8) / 1000
  const nowSec = r.timestamp / 1000
  const tYears = (expiry - nowSec) / (365 * 86_400)
  // A chain point whose forward/index ratio is 1 and df 1, so the mark's IV is recoverable exactly.
  const point = {
    name: r.instrument_name, strike: Number(o[2]!.replace('_', '.')), expiry, tYears, dte: tYears * 365,
    type: o[3] as 'C' | 'P', delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0, markIv: 0.5, bidIv: 0, askIv: 0,
    forward: r.index_price, df: 1, mark: r.mark_price, bid: 0, ask: 0, bidSize: 1, askSize: 1, index: r.index_price, openInterest: 0,
  } satisfies OptionPoint
  const [t] = enrichTrades([r], new Map([[r.instrument_name, point]]), nowSec)

  it('derives premium, venue, and vol paid vs mark', () => {
    expect(t!.premium).toBeCloseTo(r.trade_price * r.trade_amount, 9)
    expect(t!.venue).toBe(r.rfq_id ? 'rfq' : 'book')
    expect(t!.markIv).toBeGreaterThan(0)
    if (r.trade_price === r.mark_price) expect(t!.edge).toBeCloseTo(0, 9)
    else expect(Math.sign(t!.edge!)).toBe(Math.sign(r.trade_price - r.mark_price))
  })

  it('leaves IV undefined without a live ticker', () => {
    expect(enrichTrades([r], new Map(), nowSec)[0]!.tradeIv).toBeUndefined()
  })
})

describe('aggregations', () => {
  const mk = (side: 'buy' | 'sell', type: 'C' | 'P', strike: number, price: number, amount: number): Trade => ({
    trade_id: `${side}${type}${strike}${price}`, instrument_name: `BTC-20271231-${strike}-${type}`, timestamp: 1, trade_price: price,
    trade_amount: amount, mark_price: price, index_price: 60000, direction: side, liquidity_role: 'taker', rfq_id: side === 'sell' ? 'q' : null,
  })
  const trades = enrichTrades([mk('buy', 'C', 70000, 100, 2), mk('sell', 'C', 70000, 50, 1), mk('buy', 'P', 50000, 30, 1)], new Map(), 0)

  it('summarizes premium by side, type and venue', () => {
    const s = summarize(trades)
    expect(s.premiumBought).toBe(230)
    expect(s.premiumSold).toBe(50)
    expect(s.netPremium).toBe(180)
    expect(s.putPremium).toBe(30)
    expect(s.rfqShare).toBeCloseTo(50 / 280, 12)
  })

  it('groups by strike and expiry', () => {
    expect(flowByStrike(trades, 'C')).toEqual([{ strike: 70000, bought: 200, sold: 50 }])
    expect(flowByExpiry(trades)[0]!.netPremium).toBe(180)
  })
})
