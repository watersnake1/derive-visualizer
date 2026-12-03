import type { Trade } from '../api/schemas'
import { impliedVol } from './black76'
import { parseOptionName } from './instrument'
import { modelGreeks } from './strikePnl'
import type { OptionPoint, OptionType } from './types'

const YEAR_MS = 365 * 86_400_000

export type Venue = 'book' | 'rfq' | 'block'

/** One executed option trade from the taker's (aggressor's) side. */
export interface FlowTrade {
  id: string
  name: string
  ts: number // ms
  side: 'buy' | 'sell'
  venue: Venue
  amount: number
  price: number
  mark: number
  index: number
  strike: number
  expiry: number
  type: OptionType
  /** USD paid/received: price × amount. */
  premium: number
  /** USD notional: amount × index. */
  notional: number
  /** Vol points; undefined when the instrument has no live ticker to anchor the forward. */
  tradeIv?: number
  markIv?: number
  /** Trade IV − mark IV at the time (vol points): positive = traded above model. */
  edge?: number
  /** Per-contract model greeks from the current chain (long). */
  delta?: number
  vega?: number
}

/** Each trade is reported twice (taker and maker); keep the taker row, else the first seen. */
export function takerRows(rows: Trade[]): Trade[] {
  const byId = new Map<string, Trade>()
  for (const r of rows) {
    const seen = byId.get(r.trade_id)
    if (!seen || (seen.liquidity_role !== 'taker' && r.liquidity_role === 'taker')) byId.set(r.trade_id, r)
  }
  return [...byId.values()]
}

/**
 * Add instrument details, venue, premium, and the trade's implied vol vs the mark's implied vol at
 * the time. The forward at trade time is the trade's index scaled by today's forward/index ratio
 * for that expiry (basis drifts slowly), discounted with today's rate.
 */
export function enrichTrades(rows: Trade[], chainByName: Map<string, OptionPoint>, nowSec: number): FlowTrade[] {
  return takerRows(rows).flatMap((r) => {
    const o = parseOptionName(r.instrument_name)
    if (!o) return []
    const p = chainByName.get(r.instrument_name)
    let tradeIv: number | undefined
    let markIv: number | undefined
    if (p) {
      const years = (o.expiry * 1000 - r.timestamp) / YEAR_MS
      const forward = r.index_price * (p.forward / p.index)
      const df = Math.exp((Math.log(p.df) / p.tYears) * years)
      const t = impliedVol(o.type, forward, o.strike, years, df, r.trade_price)
      const m = impliedVol(o.type, forward, o.strike, years, df, r.mark_price)
      tradeIv = t !== undefined ? t * 100 : undefined
      markIv = m !== undefined ? m * 100 : undefined
    }
    const g = p ? modelGreeks(p, { nowSec, spot: p.index, volShift: 0 }) : undefined
    return [
      {
        id: r.trade_id,
        name: r.instrument_name,
        ts: r.timestamp,
        side: r.direction,
        venue: r.block_trade_id ? 'block' : r.rfq_id ? 'rfq' : 'book',
        amount: r.trade_amount,
        price: r.trade_price,
        mark: r.mark_price,
        index: r.index_price,
        strike: o.strike,
        expiry: o.expiry,
        type: o.type,
        premium: r.trade_price * r.trade_amount,
        notional: r.trade_amount * r.index_price,
        tradeIv,
        markIv,
        edge: tradeIv !== undefined && markIv !== undefined ? tradeIv - markIv : undefined,
        delta: g?.delta,
        vega: g?.vega,
      },
    ]
  })
}

const signed = (t: FlowTrade) => (t.side === 'buy' ? 1 : -1)

export interface FlowSummary {
  trades: number
  premiumBought: number
  premiumSold: number
  netPremium: number
  callPremium: number
  putPremium: number
  /** Taker-perspective net delta in USD (Σ ±delta × amount × index). */
  netDeltaUsd: number
  /** Taker-perspective net vega, USD per vol point. */
  netVega: number
  /** Share of premium that traded via RFQ / block. */
  rfqShare: number
}

export function summarize(trades: FlowTrade[]): FlowSummary {
  let premiumBought = 0
  let premiumSold = 0
  let callPremium = 0
  let putPremium = 0
  let netDeltaUsd = 0
  let netVega = 0
  let rfqPremium = 0
  for (const t of trades) {
    if (t.side === 'buy') premiumBought += t.premium
    else premiumSold += t.premium
    if (t.type === 'C') callPremium += t.premium
    else putPremium += t.premium
    if (t.venue !== 'book') rfqPremium += t.premium
    netDeltaUsd += signed(t) * (t.delta ?? 0) * t.amount * t.index
    netVega += signed(t) * (t.vega ?? 0) * t.amount
  }
  const total = premiumBought + premiumSold
  return {
    trades: trades.length,
    premiumBought,
    premiumSold,
    netPremium: premiumBought - premiumSold,
    callPremium,
    putPremium,
    netDeltaUsd,
    netVega,
    rfqShare: total > 0 ? rfqPremium / total : 0,
  }
}

export interface StrikeFlow {
  strike: number
  bought: number
  sold: number
}

/** Premium bought and sold per strike for one option type, sorted by strike. */
export function flowByStrike(trades: FlowTrade[], type: OptionType): StrikeFlow[] {
  const m = new Map<number, StrikeFlow>()
  for (const t of trades) {
    if (t.type !== type) continue
    const row = m.get(t.strike) ?? { strike: t.strike, bought: 0, sold: 0 }
    if (t.side === 'buy') row.bought += t.premium
    else row.sold += t.premium
    m.set(t.strike, row)
  }
  return [...m.values()].sort((a, b) => a.strike - b.strike)
}

export interface ExpiryFlow {
  expiry: number
  netPremium: number
  netVega: number
}

export function flowByExpiry(trades: FlowTrade[]): ExpiryFlow[] {
  const m = new Map<number, ExpiryFlow>()
  for (const t of trades) {
    const row = m.get(t.expiry) ?? { expiry: t.expiry, netPremium: 0, netVega: 0 }
    row.netPremium += signed(t) * t.premium
    row.netVega += signed(t) * (t.vega ?? 0) * t.amount
    m.set(t.expiry, row)
  }
  return [...m.values()].sort((a, b) => a.expiry - b.expiry)
}
