/** Live option chain for one currency from Node: instruments, tickers per expiry, built into OptionPoints. */
import { instrumentsPageSchema, tickersSchema, type Instrument, type Ticker } from '../src/api/schemas'
import { buildChain } from '../src/domain/chain'
import type { OptionPoint } from '../src/domain/types'
import { call, pool } from './derive'

const TICKER_CONCURRENCY = 4

export async function fetchInstruments(asset: string): Promise<Instrument[]> {
  const out: Instrument[] = []
  for (let page = 1, pages = 1; page <= pages; page++) {
    const res = await call('get_all_instruments', { currency: asset, instrument_type: 'option', expired: false, page, page_size: 1000 }, instrumentsPageSchema)
    out.push(...res.instruments)
    pages = res.pagination.num_pages
  }
  return out.filter((i) => i.is_active && i.option_details)
}

export async function fetchTickers(asset: string, list: Instrument[]): Promise<Record<string, Ticker>> {
  const expiries = [...new Set(list.map((i) => new Date(i.option_details!.expiry * 1000).toISOString().slice(0, 10).replaceAll('-', '')))].sort()
  const pages = await pool(expiries, TICKER_CONCURRENCY, (expiry_date) => call('get_tickers', { currency: asset, instrument_type: 'option', expiry_date }, tickersSchema))
  return Object.assign({}, ...pages.map((p) => p.tickers)) as Record<string, Ticker>
}

export async function fetchChain(asset: string, nowMs: number): Promise<{ instruments: Instrument[]; chain: OptionPoint[] }> {
  const instruments = await fetchInstruments(asset)
  return { instruments, chain: buildChain(instruments, await fetchTickers(asset, instruments), nowMs) }
}
