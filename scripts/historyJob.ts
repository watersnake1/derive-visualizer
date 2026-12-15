/**
 * Builds public/data/history/<ASSET>.json for the strategy tab:
 *  - daily index closes (up to ~3 years) and perp funding,
 *  - a daily 7d/30d vol-surface summary reconstructed from the option tape's mark prices,
 *  - daily taker flow,
 *  - today's exact point from Derive's live SVI fits,
 *  - a snapshot of near-the-money quote quality (spread, two-sided share, depth at the touch).
 * Re-running merges into the existing file, so a short `--days` window refreshes recent days only.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { signedFeedsSchema, tradesPageSchema, type Trade } from '../src/api/schemas'
import {
  flowFromTrades,
  markPoints,
  mergeByDay,
  mergeSurface,
  quoteSnapshot,
  surfaceFromMarks,
  surfaceFromSvi,
  STRATEGY_ASSETS,
  type AssetHistory,
} from '../src/domain/history'
import { sviFromFeed } from '../src/domain/svi'
import { fetchChain } from './chain'
import { call, pool } from './derive'

export const OUT_DIR = join(process.cwd(), 'public', 'data', 'history')
const DAY_MS = 86_400_000
const SPOT_YEARS = 3
const TAPE_WINDOW_DAYS = 10 // the tape endpoint caps unfiltered queries at 30 days per window

const num = z.union([z.string(), z.number()]).transform(Number)
const candlesSchema = z.array(z.object({ timestamp: z.number(), close_price: num }))
const fundingSchema = z.object({ funding_rate_history: z.array(z.object({ timestamp: z.number(), funding_rate: num })) })

export function parseArgs(argv: string[]) {
  const get = (flag: string) => {
    const i = argv.indexOf(flag)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const assets = get('--assets')?.split(',').map((a) => a.trim().toUpperCase()) ?? [...STRATEGY_ASSETS]
  return { assets, days: Number(get('--days') ?? 180) }
}

async function fetchTape(asset: string, days: number, nowMs: number): Promise<Trade[]> {
  const windows: [number, number][] = []
  for (let to = nowMs; to > nowMs - days * DAY_MS; to -= TAPE_WINDOW_DAYS * DAY_MS) {
    windows.push([Math.max(to - TAPE_WINDOW_DAYS * DAY_MS, nowMs - days * DAY_MS), to])
  }
  const rows: Trade[] = []
  await pool(windows, 3, async ([from, to]) => {
    const page = (n: number) =>
      call('get_trade_history', { currency: asset, instrument_type: 'option', from_timestamp: from, to_timestamp: to, page: n, page_size: 1000 }, tradesPageSchema)
    const first = await page(1)
    rows.push(...first.trades)
    const rest = await pool(
      Array.from({ length: first.pagination.num_pages - 1 }, (_, i) => i + 2),
      3,
      page,
    )
    for (const p of rest) rows.push(...p.trades)
  })
  return rows
}

const round = (x: number, sig = 6) => (x === 0 || !Number.isFinite(x) ? x : Number(x.toPrecision(sig)))

export async function updateAsset(asset: string, days: number, nowMs = Date.now()): Promise<AssetHistory> {
  const file = join(OUT_DIR, `${asset}.json`)
  const prev: AssetHistory | undefined = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined

  const nowSec = Math.floor(nowMs / 1000)
  const [candles, funding, rows, feeds, live] = await Promise.all([
    call('get_index_chart_data', { currency: asset, start_timestamp: nowSec - SPOT_YEARS * 365 * 86_400, end_timestamp: nowSec, period: 86_400 }, candlesSchema),
    call('get_funding_rate_history', { instrument_name: `${asset}-PERP`, start_timestamp: nowMs - SPOT_YEARS * 365 * DAY_MS, end_timestamp: nowMs, period: 86_400 }, fundingSchema).catch(() => ({ funding_rate_history: [] })),
    fetchTape(asset, days, nowMs),
    call('get_latest_signed_feeds', { currency: asset }, signedFeedsSchema).catch(() => ({ vol_data: {} as Record<string, never> })),
    fetchChain(asset, nowMs).catch(() => undefined),
  ])

  const spot = [...candles].sort((a, b) => a.timestamp - b.timestamp)
  const fund = [...funding.funding_rate_history].sort((a, b) => a.timestamp - b.timestamp)
  const svis = Object.values(feeds.vol_data[asset] ?? {}).map(sviFromFeed)
  const sviPoint = surfaceFromSvi(svis, nowMs)

  let surface = mergeSurface(prev?.surface ?? [], surfaceFromMarks(markPoints(rows)))
  if (sviPoint) surface = mergeSurface(surface, [sviPoint])
  const flow = mergeByDay(prev?.flow ?? [], flowFromTrades(rows))
  const snap = live ? quoteSnapshot(live.chain, nowMs) : undefined
  const quotes = mergeByDay(prev?.quotes ?? [], snap ? [snap] : [])

  const history: AssetHistory = {
    asset,
    generatedAt: nowMs,
    spot: { t: spot.map((c) => c.timestamp * 1000), c: spot.map((c) => round(c.close_price)) },
    funding: { t: fund.map((f) => f.timestamp), r: fund.map((f) => round(f.funding_rate, 5)) },
    surface: surface.map((p) => ({
      ...p,
      atm7: p.atm7 === undefined ? undefined : round(p.atm7, 5),
      atm30: p.atm30 === undefined ? undefined : round(p.atm30, 5),
      rr25: p.rr25 === undefined ? undefined : round(p.rr25, 4),
      bf25: p.bf25 === undefined ? undefined : round(p.bf25, 4),
    })),
    flow: flow.map((f) => ({ ...f, netPremium: round(f.netPremium), callPremium: round(f.callPremium), putPremium: round(f.putPremium), netVega: round(f.netVega), notional: round(f.notional) })),
    quotes,
  }
  mkdirSync(OUT_DIR, { recursive: true })
  writeFileSync(file, JSON.stringify(history))
  return history
}

export async function run(argv: string[]) {
  const { assets, days } = parseArgs(argv)
  const started = Date.now()
  for (const asset of assets) {
    const t0 = Date.now()
    try {
      const h = await updateAsset(asset, days)
      const sviDays = h.surface.filter((p) => p.source === 'svi').length
      const q = h.quotes?.at(-1)
      console.log(
        `${asset.padEnd(6)} spot ${h.spot.c.length}d · surface ${h.surface.length}d (${sviDays} svi) · flow ${h.flow.length}d · funding ${h.funding.r.length}d · quotes ${h.quotes?.length ?? 0}d${q ? ` (spread ${q.spreadFront ?? '–'}/${q.spreadMonth ?? '–'} pts, ${q.twoSided}/${q.near} two-sided)` : ''} · ${((Date.now() - t0) / 1000).toFixed(1)}s`,
      )
    } catch (err) {
      console.error(`${asset}: ${(err as Error).message}`)
      process.exitCode = 1
    }
  }
  const index = { assets: STRATEGY_ASSETS.filter((a) => existsSync(join(OUT_DIR, `${a}.json`))), generatedAt: Date.now() }
  writeFileSync(join(OUT_DIR, 'index.json'), JSON.stringify(index))
  console.log(`done in ${((Date.now() - started) / 1000).toFixed(0)}s → ${OUT_DIR}`)
}
