import { useQueries } from '@tanstack/react-query'
import { parseSeries, WEIGHTS, type Series } from '../domain/trend'
import type { TrendMarket } from '../domain/vaultCycle'
import { rpc } from './derive'
import { loadTrendMarket } from './trendMarket'

const ASSETS = Object.keys(WEIGHTS)
const LIVE_REFRESH_MS = 120_000

async function fetchSeries(asset: string, signal?: AbortSignal): Promise<Series> {
  const res = await fetch(`/data/trend/${asset}.json`, { signal })
  if (!res.ok) throw new Error(`trend history for ${asset}: HTTP ${res.status}`)
  return parseSeries(await res.json())
}

/** Deribit daily history for the backtest (public/data/trend, refreshed with `pnpm trend:data`). */
export function useTrendSeries() {
  const qs = useQueries({ queries: ASSETS.map((a) => ({ queryKey: ['trend-series', a], queryFn: ({ signal }: { signal: AbortSignal }) => fetchSeries(a, signal), staleTime: Infinity })) })
  const series = qs.map((q) => q.data).filter((s): s is Series => !!s)
  return { series: series.length === ASSETS.length ? series : undefined, error: qs.find((q) => q.error)?.error ?? undefined }
}

/** Live closes, perp quotes and the option chain in the buying window, for both assets. */
export function useTrendMarkets() {
  const qs = useQueries({
    queries: ASSETS.map((a) => ({
      queryKey: ['trend-market', a],
      queryFn: ({ signal }: { signal: AbortSignal }) => loadTrendMarket(a, Date.now(), (m, p, s) => rpc(m, p, s, signal), { perp: true, options: true }),
      staleTime: LIVE_REFRESH_MS - 5_000,
      refetchInterval: LIVE_REFRESH_MS,
    })),
  })
  const markets = new Map<string, TrendMarket>(qs.flatMap((q) => (q.data ? [[q.data.asset, q.data] as const] : [])))
  return {
    markets: markets.size === ASSETS.length ? markets : undefined,
    updatedAt: Math.max(0, ...qs.map((q) => q.dataUpdatedAt)),
    errors: qs.flatMap((q) => (q.error ? [q.error] : [])),
    stamp: qs.map((q) => q.dataUpdatedAt).join(),
  }
}
