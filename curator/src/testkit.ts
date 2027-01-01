import { black76 } from '../../src/domain/black76'
import type { OptionPoint } from '../../src/domain/types'
import type { TrendMarket } from '../../src/domain/vaultCycle'

/** Synthetic markets for tests: daily closes from a price path, a perp quote and a Black-76 chain. */
export const DAY = 86_400_000
export const T0 = Date.UTC(2026, 0, 1)

/** Daily closes ending yesterday (relative to nowMs), from a price path. */
export function closesFrom(path: number[], nowMs: number) {
  const today = Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate())
  return path.map((c, k) => ({ t: today - (path.length - k) * DAY, c }))
}

export const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10).replaceAll('-', '')

/** A Black-76 chain at a flat vol: strikes every 1% around the index, expiries at the given days. */
export function chainFor(asset: string, index: number, nowMs: number, days: number[], vol = 0.6): OptionPoint[] {
  const out: OptionPoint[] = []
  for (const d of days) {
    const expiry = Math.floor((nowMs + d * DAY) / 1000)
    for (let k = -5; k <= 5; k++) {
      const strike = Math.round(index * (1 + k / 100))
      for (const type of ['C', 'P'] as const) {
        const mark = black76(type, index, strike, d / 365, vol, 1)
        out.push({ name: `${asset}-${ymd(nowMs + d * DAY)}-${strike}-${type}`, strike, expiry, tYears: d / 365, dte: d, type, delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0, markIv: vol, bidIv: vol, askIv: vol, forward: index, df: 1, mark, bid: mark * 0.99, ask: mark * 1.01, bidSize: 10, askSize: 10, index } as OptionPoint)
      }
    }
  }
  return out
}

export function market(asset: string, path: number[], nowMs: number, optionDays: number[] = []): TrendMarket {
  const index = path.at(-1)!
  return {
    asset,
    closes: closesFrom(path, nowMs),
    index,
    perp: { name: `${asset}-PERP`, mark: index, bid: index * 0.9999, ask: index * 1.0001, fundingHourly: 0, step: 0.001, min: 0.001 },
    chain: optionDays.length ? chainFor(asset, index, nowMs, optionDays) : undefined,
  }
}

export const rising = (n: number, start: number) => Array.from({ length: n }, (_, i) => start * 1.01 ** i)
export const falling = (n: number, start: number) => Array.from({ length: n }, (_, i) => start * 0.99 ** i)

/** 24 hours of 5-minute index candles ending at nowMs: the first at `high`, one at `low`, the last closing at `close`. */
export function indexCandles(nowMs: number, w: { high: number; low: number; close: number }) {
  const step = 300_000
  const n = 288
  const start = nowMs - (n - 1) * step
  return Array.from({ length: n }, (_, k) => {
    const mid = (w.high + w.low) / 2
    const c = k === n - 1 ? w.close : mid
    const high = k === 0 ? w.high : Math.max(c, mid)
    const low = k === Math.floor(n / 2) ? w.low : Math.min(c, mid)
    return { t: start + k * step, high, low, close: c }
  })
}
