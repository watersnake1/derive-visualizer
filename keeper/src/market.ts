import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { instrumentsPageSchema, signedFeedsSchema, tickersSchema, tradesPageSchema, type Instrument, type Ticker, type Trade } from '../../src/api/schemas'
import { buildChain } from '../../src/domain/chain'
import { enrichTrades, summarize, type FlowSummary } from '../../src/domain/flow'
import { dayKey, type AssetHistory } from '../../src/domain/history'
import { sviFromFeed, type SviParams } from '../../src/domain/svi'
import type { InstrumentSpec } from '../../src/domain/ticket'
import type { OptionPoint } from '../../src/domain/types'
import { call, pool } from '../../scripts/derive'
import { OUT_DIR, updateAsset } from '../../scripts/historyJob'

/**
 * Market data for one asset, fetched the same way the strategy tab does (same endpoints, schemas
 * and chain builder) but from Node, with the history file read from disk instead of over HTTP.
 */
export interface AssetMarket {
  asset: string
  history: AssetHistory
  svis: SviParams[]
  chain: OptionPoint[]
  flow24?: FlowSummary
  specs: Map<string, InstrumentSpec>
}

const DAY_MS = 86_400_000
const TICKER_CONCURRENCY = 4
const TRADE_PAGE = 1000
const MAX_TRADE_PAGES = 20

export function readHistory(asset: string): AssetHistory {
  return JSON.parse(readFileSync(join(OUT_DIR, `${asset}.json`), 'utf8')) as AssetHistory
}

/** Days between the newest surface point in the history file and today (UTC). */
export function historyLagDays(h: AssetHistory, nowMs: number): number {
  const last = h.surface.at(-1)?.d
  if (!last) return Infinity
  return Math.round((Date.parse(dayKey(nowMs)) - Date.parse(last)) / DAY_MS)
}

/** Refresh the history file when it is more than a day behind (the daily recorder's job). */
export async function freshHistory(asset: string, nowMs: number): Promise<AssetHistory> {
  let h: AssetHistory | undefined
  try {
    h = readHistory(asset)
  } catch {
    h = undefined
  }
  if (h && historyLagDays(h, nowMs) <= 1) return h
  return updateAsset(asset, 3, nowMs)
}

async function instruments(asset: string): Promise<Instrument[]> {
  const out: Instrument[] = []
  for (let page = 1, pages = 1; page <= pages; page++) {
    const res = await call('get_all_instruments', { currency: asset, instrument_type: 'option', expired: false, page, page_size: 1000 }, instrumentsPageSchema)
    out.push(...res.instruments)
    pages = res.pagination.num_pages
  }
  return out.filter((i) => i.is_active && i.option_details)
}

async function tickers(asset: string, list: Instrument[]): Promise<Record<string, Ticker>> {
  const expiries = [...new Set(list.map((i) => new Date(i.option_details!.expiry * 1000).toISOString().slice(0, 10).replaceAll('-', '')))].sort()
  const pages = await pool(expiries, TICKER_CONCURRENCY, (expiry_date) =>
    call('get_tickers', { currency: asset, instrument_type: 'option', expiry_date }, tickersSchema),
  )
  return Object.assign({}, ...pages.map((p) => p.tickers)) as Record<string, Ticker>
}

async function trades24h(asset: string, nowMs: number): Promise<Trade[]> {
  const params = { currency: asset, instrument_type: 'option', from_timestamp: nowMs - DAY_MS, to_timestamp: nowMs, page_size: TRADE_PAGE }
  const first = await call('get_trade_history', { ...params, page: 1 }, tradesPageSchema)
  const n = Math.min(first.pagination.num_pages, MAX_TRADE_PAGES)
  const rest = await pool(
    Array.from({ length: n - 1 }, (_, i) => i + 2),
    4,
    (page) => call('get_trade_history', { ...params, page }, tradesPageSchema),
  )
  return [first, ...rest].flatMap((p) => p.trades)
}

export async function loadMarket(asset: string, nowMs: number): Promise<AssetMarket> {
  const [history, list, feeds] = await Promise.all([
    freshHistory(asset, nowMs),
    instruments(asset),
    call('get_latest_signed_feeds', { currency: asset }, signedFeedsSchema),
  ])
  const [tk, rows] = await Promise.all([tickers(asset, list), trades24h(asset, nowMs)])
  const chain = buildChain(list, tk, nowMs)
  const nowSec = nowMs / 1000
  const svis = Object.values(feeds.vol_data[asset] ?? {})
    .filter((f) => f.expiry > nowSec)
    .map(sviFromFeed)
  const byName = new Map(chain.map((p) => [p.name, p]))
  const flow24 = rows.length ? summarize(enrichTrades(rows, byName, nowSec)) : undefined
  const specs = new Map(list.map((i) => [i.instrument_name, { tick: i.tick_size ?? 0, step: i.amount_step ?? 0, min: i.minimum_amount ?? 0 }]))
  return { asset, history, svis, chain, flow24, specs }
}
