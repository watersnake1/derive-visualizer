import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { signedFeedsSchema, tradesPageSchema, type Trade } from '../../src/api/schemas'
import { enrichTrades, summarize } from '../../src/domain/flow'
import { dayKey, type AssetHistory } from '../../src/domain/history'
import { sviFromFeed } from '../../src/domain/svi'
import type { AssetMarket } from '../../src/domain/vaultCycle'
import { fetchChain } from '../../scripts/chain'
import { call, pool } from '../../scripts/derive'
import { OUT_DIR, updateAsset } from '../../scripts/historyJob'

/**
 * Market data for one asset, fetched the same way the strategy tab does (same endpoints, schemas
 * and chain builder) but from Node, with the history file read from disk instead of over HTTP.
 */
const DAY_MS = 86_400_000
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

/** The history file, refreshed if the daily recorder has not run for more than a day. */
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
  const [history, live, feeds, trades] = await Promise.all([
    freshHistory(asset, nowMs),
    fetchChain(asset, nowMs),
    call('get_latest_signed_feeds', { currency: asset }, signedFeedsSchema),
    trades24h(asset, nowMs),
  ])
  const nowSec = nowMs / 1000
  const svis = Object.values(feeds.vol_data[asset] ?? {})
    .filter((f) => f.expiry > nowSec)
    .map(sviFromFeed)
  const byName = new Map(live.chain.map((p) => [p.name, p]))
  const flow24 = trades.length ? summarize(enrichTrades(trades, byName, nowSec)) : undefined
  const specs = new Map(live.instruments.map((i) => [i.instrument_name, { tick: i.tick_size ?? 0, step: i.amount_step ?? 0, min: i.minimum_amount ?? 0 }]))
  return { asset, history, svis, chain: live.chain, flow24, specs, trades }
}
