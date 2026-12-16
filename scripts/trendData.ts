/**
 * Daily history for the trend backtest, from Deribit's public API (it reaches back further than
 * Derive's): perpetual closes and funding since 2020, and DVOL (its 30-day implied-vol index) since
 * March 2021. Writes public/data/trend/<ASSET>.json as aligned arrays (see Series in trend.ts).
 *
 *   pnpm trend:data
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const API = 'https://www.deribit.com/api/v2/public/'
const HEADERS = { 'user-agent': 'derive-visualizer-research/1.0' }
const DAY = 86_400_000
const FROM = Date.UTC(2020, 0, 1)
export const TREND_DATA_DIR = join(process.cwd(), 'public', 'data', 'trend')

async function get<T>(method: string, params: Record<string, string | number>): Promise<T> {
  const url = `${API}${method}?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}`
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return ((await res.json()) as { result: T }).result
    } catch (err) {
      if (attempt >= 4) throw new Error(`${method}: ${(err as Error).message}`)
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt))
    }
  }
}

const iso = (t: number) => new Date(t).toISOString().slice(0, 10)

async function asset(currency: string, now: number) {
  const chart = await get<{ ticks: number[]; close: number[] }>('get_tradingview_chart_data', { instrument_name: `${currency}-PERPETUAL`, start_timestamp: FROM, end_timestamp: now, resolution: '1D' })
  const close = new Map(chart.ticks.map((t, i) => [iso(t), chart.close[i]!]))

  const funding = new Map<string, number>()
  for (let t0 = FROM; t0 < now; t0 += 30 * DAY) {
    const rows = await get<{ timestamp: number; interest_1h: number }[]>('get_funding_rate_history', { instrument_name: `${currency}-PERPETUAL`, start_timestamp: t0, end_timestamp: Math.min(now, t0 + 30 * DAY) })
    const seen = new Set<number>()
    for (const r of rows) {
      if (seen.has(r.timestamp)) continue
      seen.add(r.timestamp)
      const d = iso(r.timestamp)
      funding.set(d, (funding.get(d) ?? 0) + r.interest_1h)
    }
  }

  const dvol = new Map<string, number>()
  for (let end = now; ; ) {
    const r = await get<{ data: [number, number, number, number, number][]; continuation: number | null }>('get_volatility_index_data', { currency, start_timestamp: FROM, end_timestamp: end, resolution: '1D' })
    for (const [t, , , , c] of r.data) dvol.set(iso(t), c)
    if (!r.continuation || r.continuation >= end) break
    end = r.continuation
  }

  const dates = [...close.keys()].filter((d) => d < iso(now)).sort() // completed days only
  const out = {
    asset: currency,
    source: `Deribit public API: ${currency}-PERPETUAL daily close (00:00 UTC), daily sum of hourly funding (interest_1h), DVOL daily close`,
    updatedAt: new Date(now).toISOString(),
    dates,
    close: dates.map((d) => close.get(d)!),
    funding: dates.map((d) => Number((funding.get(d) ?? 0).toPrecision(6))),
    dvol: dates.map((d) => dvol.get(d) ?? null),
  }
  mkdirSync(TREND_DATA_DIR, { recursive: true })
  writeFileSync(join(TREND_DATA_DIR, `${currency}.json`), JSON.stringify(out))
  console.log(`${currency}: ${dates.length} days ${dates[0]} → ${dates.at(-1)}, DVOL from ${out.dates[out.dvol.findIndex((v) => v !== null)]}`)
}

const now = Date.now()
for (const c of ['BTC', 'ETH']) await asset(c, now)
