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

// ── vaults ────────────────────────────────────────────

export const vaultSchema = z.object({
  protocol: z.object({
    subaccount_id: z.number(),
    total_shares: num,
    global_hwm: num,
    closed: z.boolean(),
    config: z.object({
      management_fee_bps: z.number(),
      performance_fee_bps: z.number(),
      cooldown_sec: z.number().nullish(),
    }),
  }),
  name: z.string(),
  description: z.string(),
  whitelist_only: z.boolean(),
  nav_usd: num.nullish(),
  simulated_share_price_usd: num.nullish(),
  curator_shares: num,
  curator: z.string(),
})
export type Vault = z.infer<typeof vaultSchema>

export const vaultsPageSchema = z.object({
  vaults: z.array(vaultSchema),
  pagination: z.object({ num_pages: z.number(), count: z.number() }),
})

export const vaultPerformanceSchema = z.object({
  points: z.array(
    z.object({
      ts: z.number(), // unix seconds
      nav: num,
      share_price: num,
      total_shares: num,
      global_hwm: num,
    }),
  ),
})
export type VaultPerformancePoint = z.infer<typeof vaultPerformanceSchema>['points'][number]

// public/margin_watch: live positions and collateral for any subaccount (vaults included).
const marginPositionSchema = z.object({
  instrument_name: z.string(),
  instrument_type: z.string(),
  amount: num,
  average_price: num,
  mark_price: num,
  mark_value: num,
  index_price: num,
  unrealized_pnl: num,
  delta: num,
  gamma: num,
  vega: num,
  theta: num,
})

const marginCollateralSchema = z.object({
  asset_name: z.string(),
  currency: z.string(),
  delta_currency: z.string().nullish(),
  amount: num,
  average_price: num,
  mark_price: num,
  mark_value: num,
  unrealized_pnl: num,
  delta: num,
})

export const marginWatchSchema = z.object({
  subaccount_id: z.number(),
  subaccount_value: num,
  initial_margin: num,
  maintenance_margin: num,
  valuation_timestamp: z.number(),
  positions: z.array(marginPositionSchema),
  collaterals: z.array(marginCollateralSchema),
})
export type MarginWatch = z.infer<typeof marginWatchSchema>
