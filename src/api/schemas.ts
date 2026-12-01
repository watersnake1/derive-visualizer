import { z } from 'zod'

// Derive encodes almost every number as a decimal string.
const num = z.union([z.string(), z.number()]).transform((v) => Number(v))

export const instrumentSchema = z.object({
  instrument_name: z.string(),
  instrument_type: z.string(),
  is_active: z.boolean(),
  base_currency: z.string(),
  option_details: z
    .object({
      expiry: z.number(), // unix seconds
      strike: num,
      option_type: z.enum(['C', 'P']),
    })
    .nullable(),
})
export type Instrument = z.infer<typeof instrumentSchema>

export const instrumentsPageSchema = z.object({
  instruments: z.array(instrumentSchema),
  pagination: z.object({ num_pages: z.number(), count: z.number() }),
})

// public/get_tickers returns TickerSlimSnapshot with single-letter keys.
export const optionPricingSchema = z.object({
  d: num, // delta
  g: num, // gamma
  v: num, // vega (USD per 1 vol point)
  t: num, // theta (USD per day)
  r: num, // rho
  i: num, // mark implied vol (decimal)
  bi: num, // best bid implied vol
  ai: num, // best ask implied vol
  f: num, // forward price
  m: num, // mark price
  df: num, // discount factor
})

export const tickerSchema = z.object({
  t: z.number(), // snapshot timestamp, ms
  I: num, // index price
  M: num, // mark price
  b: num,
  a: num,
  option_pricing: optionPricingSchema.nullish(),
  stats: z.object({ oi: num }),
})
export type Ticker = z.infer<typeof tickerSchema>

export const tickersSchema = z.object({
  tickers: z.record(z.string(), tickerSchema),
})

export const currencySchema = z.object({
  currency: z.string(),
  spot_price: num,
  spot_price_24h: num.nullish(),
  // Present only for currencies that have an option market.
  option: z.object({ name: z.string() }).nullish(),
})
export type Currency = z.infer<typeof currencySchema>

export const currencyListSchema = z.array(currencySchema)
