import { useQuery } from '@tanstack/react-query'
import { rpc } from './derive'
import { currencyListSchema, currencySchema, instrumentsPageSchema, tickersSchema, type Instrument, type Ticker } from './schemas'

const TICKER_REFRESH_MS = 30_000
const INSTRUMENT_REFRESH_MS = 5 * 60_000
const CURRENCY_LIST_REFRESH_MS = 60 * 60_000

/** Derive's get_tickers wants expiries as YYYYMMDD (UTC). */
export function expiryDateKey(expirySeconds: number): string {
  return new Date(expirySeconds * 1000).toISOString().slice(0, 10).replaceAll('-', '')
}

export async function fetchInstruments(currency: string, signal?: AbortSignal): Promise<Instrument[]> {
  const instruments: Instrument[] = []
  for (let page = 1, numPages = 1; page <= numPages; page++) {
    const res = await rpc(
      'get_all_instruments',
      { currency, instrument_type: 'option', expired: false, page, page_size: 1000 },
      instrumentsPageSchema,
      signal,
    )
    instruments.push(...res.instruments)
    numPages = res.pagination.num_pages
  }
  return instruments.filter((i) => i.is_active && i.option_details)
}

export function useInstruments(currency: string, enabled = true) {
  return useQuery({
    queryKey: ['instruments', currency],
    enabled,
    queryFn: ({ signal }) => fetchInstruments(currency, signal),
    staleTime: INSTRUMENT_REFRESH_MS,
    refetchInterval: INSTRUMENT_REFRESH_MS,
  })
}

export const tickerExpiries = (instruments: Instrument[] | undefined) =>
  [...new Set(instruments?.map((i) => expiryDateKey(i.option_details!.expiry)))].sort()

/**
 * One get_tickers call per expiry (options require expiry_date), merged into a single map.
 * `concurrency` caps expiries in flight: the strategy tab loads 12 currencies at once and limits it.
 */
export async function fetchTickers(currency: string, expiries: string[], signal?: AbortSignal, concurrency = Infinity): Promise<Record<string, Ticker>> {
  const out: Record<string, Ticker> = {}
  const step = Math.max(1, Math.min(concurrency, expiries.length))
  for (let i = 0; i < expiries.length; i += step) {
    const pages = await Promise.all(
      expiries
        .slice(i, i + step)
        .map((expiry_date) => rpc('get_tickers', { currency, instrument_type: 'option', expiry_date }, tickersSchema, signal)),
    )
    for (const p of pages) Object.assign(out, p.tickers)
  }
  return out
}

export function useTickers(currency: string, instruments: Instrument[] | undefined) {
  const expiries = tickerExpiries(instruments)
  return useQuery({
    queryKey: ['tickers', currency, expiries],
    enabled: expiries.length > 0,
    queryFn: ({ signal }) => fetchTickers(currency, expiries, signal),
    staleTime: TICKER_REFRESH_MS - 5_000,
    refetchInterval: TICKER_REFRESH_MS,
    // Bridge expiry roll-overs for the same asset, but never show another asset's chain.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === currency ? prev : undefined),
  })
}

export function useSpot(currency: string, enabled = true) {
  return useQuery({
    queryKey: ['currency', currency],
    enabled,
    queryFn: ({ signal }) => rpc('get_currency', { currency }, currencySchema, signal),
    staleTime: TICKER_REFRESH_MS - 5_000,
    refetchInterval: TICKER_REFRESH_MS,
  })
}

/** Currencies with an option market on Derive, alphabetically. */
export function useOptionCurrencies() {
  return useQuery({
    queryKey: ['currencies'],
    queryFn: ({ signal }) => rpc('get_all_currencies', {}, currencyListSchema, signal),
    select: (list) =>
      list
        .filter((c) => c.option)
        .map((c) => c.currency)
        .sort(),
    staleTime: CURRENCY_LIST_REFRESH_MS,
  })
}
