import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { rpc } from './derive'
import { currencySchema, instrumentsPageSchema, tickersSchema, type Instrument, type Ticker } from './schemas'

const TICKER_REFRESH_MS = 30_000
const INSTRUMENT_REFRESH_MS = 5 * 60_000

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

export function useInstruments(currency: string) {
  return useQuery({
    queryKey: ['instruments', currency],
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
    placeholderData: keepPreviousData,
  })
}

export function useSpot(currency: string) {
  return useQuery({
    queryKey: ['currency', currency],
    queryFn: ({ signal }) => rpc('get_currency', { currency }, currencySchema, signal),
    staleTime: TICKER_REFRESH_MS - 5_000,
    refetchInterval: TICKER_REFRESH_MS,
  })
}
