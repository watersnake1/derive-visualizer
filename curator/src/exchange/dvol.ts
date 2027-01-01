import { z } from 'zod'

/** Deribit's 30-day implied-vol index now, and its lowest hourly close of the 24 hours before. */
export interface DvolReading {
  now: number
  low24: number
}

export interface DvolFeed {
  read(asset: string, nowMs: number): Promise<DvolReading>
}

const HOUR = 3_600_000
const resultSchema = z.object({ result: z.object({ data: z.array(z.tuple([z.number(), z.number(), z.number(), z.number(), z.number()])) }) })

/**
 * DVOL from Deribit's public API (no keys), for the circuit breaker's volatility condition. Derive has
 * no implied-vol index of its own; DVOL exists for BTC and ETH, the assets the strategies trade.
 * Hourly candles over the last 25 hours: `now` is the close of the hour in progress, `low24` the
 * lowest close of the 24 hours before it.
 */
export function deribitDvol(opts: { baseUrl?: string; timeoutMs?: number; fetchImpl?: typeof fetch } = {}): DvolFeed {
  const base = opts.baseUrl ?? 'https://www.deribit.com'
  const timeoutMs = opts.timeoutMs ?? 10_000
  const get = opts.fetchImpl ?? fetch
  return {
    async read(asset, nowMs) {
      const url = `${base}/api/v2/public/get_volatility_index_data?currency=${encodeURIComponent(asset)}&start_timestamp=${nowMs - 25 * HOUR}&end_timestamp=${nowMs}&resolution=3600`
      const res = await get(url, { signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) throw new Error(`Deribit DVOL ${asset}: HTTP ${res.status}`)
      const rows = [...resultSchema.parse(await res.json()).result.data].sort((a, b) => a[0] - b[0])
      return dvolFromCandles(asset, rows, nowMs)
    },
  }
}

/** `[t, open, high, low, close]` hourly candles, oldest first, to a reading. Throws on stale or thin data. */
export function dvolFromCandles(asset: string, rows: [number, number, number, number, number][], nowMs: number): DvolReading {
  const last = rows.at(-1)
  if (!last) throw new Error(`Deribit DVOL ${asset}: no data`)
  if (nowMs - last[0] > 2 * HOUR) throw new Error(`Deribit DVOL ${asset}: latest value is ${((nowMs - last[0]) / HOUR).toFixed(1)}h old`)
  const before = rows.filter((r) => r[0] < last[0] && r[0] >= last[0] - 24 * HOUR).map((r) => r[4])
  if (before.length < 12) throw new Error(`Deribit DVOL ${asset}: only ${before.length} hourly values in the last 24h`)
  const low24 = Math.min(...before)
  if (!(low24 > 0) || !(last[4] > 0)) throw new Error(`Deribit DVOL ${asset}: bad values`)
  return { now: last[4], low24 }
}
