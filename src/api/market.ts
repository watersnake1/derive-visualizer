import { useQuery } from '@tanstack/react-query'
import type { z } from 'zod'
import { sviFromFeed, type SviParams } from '../domain/svi'
import { rpc } from './derive'
import { signedFeedsSchema, tradesPageSchema, type Trade } from './schemas'

const SVI_REFRESH_MS = 30_000
const PAGE_SIZE = 1000
/** Cap on pages per window (each 1000 rows = ~500 trades) to bound requests on busy assets. */
const MAX_PAGES = 20

export const fetchSviFeeds = (currency: string, signal?: AbortSignal) =>
  rpc('get_latest_signed_feeds', { currency }, signedFeedsSchema, signal)

/** Live (unexpired) SVI fits from a get_latest_signed_feeds response, keyed by expiry (unix s). */
export function sviMap(res: z.output<typeof signedFeedsSchema>, currency: string): Map<number, SviParams> {
  const nowSec = Date.now() / 1000
  const feeds = Object.values(res.vol_data[currency] ?? {})
  return new Map(feeds.filter((f) => f.expiry > nowSec).map((f) => [f.expiry, sviFromFeed(f)]))
}

/** Derive's live SVI fit for every listed expiry of a currency, keyed by expiry (unix s). */
export function useSviFeeds(currency: string) {
  return useQuery({
    queryKey: ['svi', currency],
    queryFn: ({ signal }) => fetchSviFeeds(currency, signal),
    select: (res) => sviMap(res, currency),
    staleTime: SVI_REFRESH_MS - 5_000,
    refetchInterval: SVI_REFRESH_MS,
  })
}

export interface TradeWindow {
  rows: Trade[]
  /** True when the window held more rows than MAX_PAGES allows. */
  truncated: boolean
  fromMs: number
  toMs: number
}

export async function fetchTrades(currency: string, windowMs: number, signal?: AbortSignal): Promise<TradeWindow> {
  const toMs = Date.now()
  const fromMs = toMs - windowMs
  const page = (n: number) =>
    rpc(
      'get_trade_history',
      { currency, instrument_type: 'option', from_timestamp: fromMs, to_timestamp: toMs, page: n, page_size: PAGE_SIZE },
      tradesPageSchema,
      signal,
    )
  const first = await page(1)
  const pages = Math.min(first.pagination.num_pages, MAX_PAGES)
  const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => page(i + 2)))
  return {
    rows: [first, ...rest].flatMap((p) => p.trades),
    truncated: first.pagination.num_pages > MAX_PAGES,
    fromMs,
    toMs,
  }
}

/** Option trades for a currency over the trailing window; refreshes faster for short windows. */
export function useOptionTrades(currency: string, windowMs: number) {
  const refresh = windowMs <= 6 * 3_600_000 ? 15_000 : windowMs <= 86_400_000 ? 30_000 : 120_000
  return useQuery({
    queryKey: ['trades', currency, windowMs],
    queryFn: ({ signal }) => fetchTrades(currency, windowMs, signal),
    staleTime: refresh - 5_000,
    refetchInterval: refresh,
    placeholderData: (prev, prevQuery) =>
      prevQuery?.queryKey[1] === currency && prevQuery.queryKey[2] === windowMs ? prev : undefined,
  })
}
