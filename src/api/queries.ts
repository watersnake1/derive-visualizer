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

async function fetchInstruments(currency: string, signal: AbortSignal): Promise<Instrument[]> {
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

/** One get_tickers call per expiry (options require expiry_date), merged into a single map. */
export function useTickers(currency: string, instruments: Instrument[] | undefined) {
  const expiries = [...new Set(instruments?.map((i) => expiryDateKey(i.option_details!.expiry)))].sort()
  return useQuery({
    queryKey: ['tickers', currency, expiries],
    enabled: expiries.length > 0,
    queryFn: async ({ signal }) => {
      const pages = await Promise.all(
        expiries.map((expiry_date) =>
          rpc('get_tickers', { currency, instrument_type: 'option', expiry_date }, tickersSchema, signal),
        ),
      )
      return Object.assign({}, ...pages.map((p) => p.tickers)) as Record<string, Ticker>
    },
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
