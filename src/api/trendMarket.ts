import { z } from 'zod'
import { buildChain } from '../domain/chain'
import { OPTIONS } from '../domain/trend'
import type { AmountSpec, TrendMarket } from '../domain/vaultCycle'
import { instrumentsPageSchema, tickersSchema, type Instrument, type Ticker } from './schemas'

/**
 * Live market data for one asset of a trend vault, from Derive's public API. Shared by the strategy
 * tab (through the /api/derive proxy) and the keeper (direct), which pass in their own caller.
 *
 * Daily index closes for the signal; the perp's quote for the perps vaults; for the options vaults
 * the chain (calls and puts), but only for expiries in the buying window plus any the vault holds.
 */
export type Caller = <S extends z.ZodType>(method: string, params: Record<string, unknown>, schema: S) => Promise<z.output<S>>

const num = z.union([z.string(), z.number()]).transform((v) => Number(v))
const candlesSchema = z.array(z.object({ timestamp: z.number(), close_price: num }))
const perpTickerSchema = z.object({ I: num, M: num, b: num, a: num, f: num.nullish() })
const instrumentSchema = z.object({ amount_step: num.nullish(), minimum_amount: num.nullish() })

/** Enough daily closes for the 50-day average, with room for the hysteresis to settle. */
const CLOSE_DAYS = 150
const DAY_SEC = 86_400

const expiryKey = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10).replaceAll('-', '')

export interface MarketRequest {
  perp?: boolean
  options?: boolean
  /** Option expiries (unix seconds) to load in addition to the buying window: the options held. */
  heldExpiries?: number[]
  /** Buying windows in days to expiry; default the options vaults' window (OPTIONS.minTenorDays–maxTenorDays). */
  windows?: { minDays: number; maxDays: number }[]
}

export async function loadTrendMarket(asset: string, nowMs: number, call: Caller, req: MarketRequest): Promise<TrendMarket> {
  const nowSec = Math.floor(nowMs / 1000)
  const [candles, perp, perpSpec] = await Promise.all([
    call('get_index_chart_data', { currency: asset, start_timestamp: nowSec - CLOSE_DAYS * DAY_SEC, end_timestamp: nowSec, period: DAY_SEC }, candlesSchema),
    call('get_ticker', { instrument_name: `${asset}-PERP` }, perpTickerSchema),
    req.perp ? call('get_instrument', { instrument_name: `${asset}-PERP` }, instrumentSchema) : Promise.resolve(undefined),
  ])
  const closes = [...candles].sort((a, b) => a.timestamp - b.timestamp).map((c) => ({ t: c.timestamp * 1000, c: c.close_price }))
  const market: TrendMarket = { asset, closes, index: perp.I }
  if (req.perp)
    market.perp = { name: `${asset}-PERP`, mark: perp.M, bid: perp.b, ask: perp.a, fundingHourly: perp.f ?? 0, step: perpSpec?.amount_step ?? 0, min: perpSpec?.minimum_amount ?? 0 }

  if (req.options) {
    const instruments: Instrument[] = []
    for (let page = 1, pages = 1; page <= pages; page++) {
      const res = await call('get_all_instruments', { currency: asset, instrument_type: 'option', expired: false, page, page_size: 1000 }, instrumentsPageSchema)
      instruments.push(...res.instruments.filter((i) => i.is_active && i.option_details))
      pages = res.pagination.num_pages
    }
    const held = new Set((req.heldExpiries ?? []).map(expiryKey))
    const windows = req.windows ?? [{ minDays: OPTIONS.minTenorDays, maxDays: OPTIONS.maxTenorDays }]
    const wanted = [...new Set(instruments.map((i) => i.option_details!.expiry))].filter((e) => {
      const days = (e - nowSec) / DAY_SEC
      return windows.some((w) => days >= w.minDays && days <= w.maxDays) || held.has(expiryKey(e))
    })
    const tickers: Record<string, Ticker> = {}
    for (const e of wanted) Object.assign(tickers, (await call('get_tickers', { currency: asset, instrument_type: 'option', expiry_date: expiryKey(e) }, tickersSchema)).tickers)
    const inWindow = instruments.filter((i) => wanted.includes(i.option_details!.expiry))
    market.chain = buildChain(inWindow, tickers, nowMs)
    market.specs = new Map<string, AmountSpec>(inWindow.map((i) => [i.instrument_name, { step: i.amount_step ?? 0, min: i.minimum_amount ?? 0 }]))
  }
  return market
}
