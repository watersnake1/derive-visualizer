import { useMemo } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { buildChain } from '../domain/chain'
import { enrichTrades, summarize, type FlowSummary } from '../domain/flow'
import { STRATEGY_ASSETS, type AssetHistory } from '../domain/history'
import type { SviParams } from '../domain/svi'
import type { OptionPoint } from '../domain/types'
import { holdingsFromMargin } from '../domain/vault'
import { rpc } from './derive'
import { fetchSviFeeds, fetchTrades, sviMap } from './market'
import { fetchInstruments, fetchTickers, tickerExpiries } from './queries'
import { marginWatchSchema } from './schemas'
import { useVaults } from './vaults'

/** The strategy tab watches 12 assets at once, so it refreshes less often than the single-asset pages. */
const LIVE_REFRESH_MS = 120_000
/** Expiries fetched at once per currency (×12 currencies): keeps the request burst modest. */
const TICKER_CONCURRENCY = 4
const DAY_MS = 86_400_000

export async function fetchHistory(asset: string, signal?: AbortSignal): Promise<AssetHistory> {
  const res = await fetch(`/data/history/${asset}.json`, { signal })
  if (!res.ok) throw new Error(`history for ${asset}: HTTP ${res.status}`)
  return res.json() as Promise<AssetHistory>
}

export interface InstrumentSpec {
  tick: number
  step: number
  min: number
}

export interface StrategyAssetData {
  asset: string
  history?: AssetHistory
  svis: SviParams[]
  chain: OptionPoint[]
  flow24?: FlowSummary
  vaultVega?: number
}

export function useStrategyData() {
  const assets = STRATEGY_ASSETS as readonly string[]

  const histories = useQueries({
    queries: assets.map((a) => ({ queryKey: ['history', a], queryFn: ({ signal }: { signal: AbortSignal }) => fetchHistory(a, signal), staleTime: Infinity })),
  })
  const svis = useQueries({
    queries: assets.map((a) => ({
      queryKey: ['svi', a],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchSviFeeds(a, signal),
      staleTime: LIVE_REFRESH_MS - 5_000,
      refetchInterval: LIVE_REFRESH_MS,
    })),
  })
  const instruments = useQueries({
    queries: assets.map((a) => ({
      queryKey: ['instruments', a],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchInstruments(a, signal),
      staleTime: 5 * 60_000,
    })),
  })
  const tickers = useQueries({
    queries: assets.map((a, i) => {
      const expiries = tickerExpiries(instruments[i]!.data)
      return {
        queryKey: ['tickers', a, expiries],
        queryFn: ({ signal }: { signal: AbortSignal }) => fetchTickers(a, expiries, signal, TICKER_CONCURRENCY),
        enabled: expiries.length > 0,
        staleTime: LIVE_REFRESH_MS - 5_000,
        refetchInterval: LIVE_REFRESH_MS,
      }
    }),
  })
  const trades = useQueries({
    queries: assets.map((a) => ({
      queryKey: ['trades', a, DAY_MS],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchTrades(a, DAY_MS, signal),
      staleTime: LIVE_REFRESH_MS - 5_000,
      refetchInterval: LIVE_REFRESH_MS,
    })),
  })

  // Vault positioning: every vault's live book, summed into net vega per underlying.
  const vaults = useVaults()
  const ids = (vaults.data ?? []).map((v) => v.protocol.subaccount_id)
  const margins = useQueries({
    queries: ids.map((id) => ({
      queryKey: ['margin_watch', id],
      queryFn: ({ signal }: { signal: AbortSignal }) => rpc('margin_watch', { subaccount_id: id }, marginWatchSchema, signal),
      staleTime: LIVE_REFRESH_MS - 5_000,
      refetchInterval: LIVE_REFRESH_MS,
    })),
  })
  const vaultVega = useMemo(() => {
    const m = new Map<string, number>()
    for (const q of margins) {
      if (!q.data) continue
      for (const h of holdingsFromMargin(q.data)) if (h.option) m.set(h.currency, (m.get(h.currency) ?? 0) + h.amount * h.vega)
    }
    return m
    // Keyed on refresh stamps: useQueries returns new arrays every render.
  }, [margins.map((q) => q.dataUpdatedAt).join()])

  const tickerStamp = tickers.map((q) => q.dataUpdatedAt).join()
  const sviStamp = svis.map((q) => q.dataUpdatedAt).join()
  const tradeStamp = trades.map((q) => q.dataUpdatedAt).join()
  const historyStamp = histories.map((q) => q.dataUpdatedAt).join()

  const data = useMemo<StrategyAssetData[]>(
    () =>
      assets.map((asset, i) => {
        const inst = instruments[i]!.data
        const tk = tickers[i]!.data
        const chain = inst && tk ? buildChain(inst, tk, tickers[i]!.dataUpdatedAt) : []
        const svi = svis[i]!.data ? [...sviMap(svis[i]!.data!, asset).values()] : []
        const chainByName = new Map(chain.map((p) => [p.name, p]))
        const tw = trades[i]!.data
        const flow24 = tw ? summarize(enrichTrades(tw.rows, chainByName, Date.now() / 1000)) : undefined
        return { asset, history: histories[i]!.data, svis: svi, chain, flow24, vaultVega: vaultVega.get(asset) }
      }),
    [tickerStamp, sviStamp, tradeStamp, historyStamp, vaultVega],
  )

  const instrumentStamp = instruments.map((q) => q.dataUpdatedAt).join()
  const specs = useMemo(() => {
    const m = new Map<string, InstrumentSpec>()
    for (const q of instruments)
      for (const i of q.data ?? []) m.set(i.instrument_name, { tick: i.tick_size ?? 0, step: i.amount_step ?? 0, min: i.minimum_amount ?? 0 })
    return m
  }, [instrumentStamp]) // keyed on refresh stamps: useQueries returns new arrays every render

  const all = [...histories, ...svis, ...instruments, ...tickers, ...trades]
  return {
    data,
    specs,
    loaded: data.filter((d) => d.history && d.svis.length && d.chain.length).length,
    total: assets.length,
    fetching: all.some((q) => q.isFetching),
    errors: all.flatMap((q) => (q.error ? [q.error] : [])),
    updatedAt: Math.max(0, ...tickers.map((q) => q.dataUpdatedAt)),
  }
}

/** Last time the history files were regenerated. */
export function useHistoryIndex() {
  return useQuery({
    queryKey: ['history-index'],
    queryFn: async ({ signal }) => {
      const res = await fetch('/data/history/index.json', { signal })
      if (!res.ok) throw new Error(`history index: HTTP ${res.status}`)
      return res.json() as Promise<{ assets: string[]; generatedAt: number }>
    },
    staleTime: Infinity,
  })
}
