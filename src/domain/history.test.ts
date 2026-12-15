import { describe, expect, it } from 'vitest'
import { signedFeedsSchema, type Trade } from '../api/schemas'
import feedsJson from '../__fixtures__/svi-feeds-btc.json'
import { black76 } from './black76'
import { atTenor, fitSmile, flowFromTrades, markPoints, mergeSurface, surfaceFromMarks, surfaceFromSvi, type SurfacePoint } from './history'
import { sviFromFeed, sviVol } from './svi'

const DAY = 86_400_000

describe('fitSmile', () => {
  it('recovers a known quadratic smile and its 25-delta skew and wings', () => {
    const years = 30 / 365
    const smile = (k: number) => 0.6 - 0.3 * k + 0.8 * k * k
    const pts = [-0.2, -0.12, -0.05, 0, 0.04, 0.1, 0.18].map((k) => ({ k, iv: smile(k), years }))
    const f = fitSmile(pts)!
    expect(f.atm).toBeCloseTo(0.6, 6)
    const k25 = 0.67 * 0.6 * Math.sqrt(years)
    expect(f.rr25).toBeCloseTo((smile(-k25) - smile(k25)) * 100, 4)
    expect(f.bf25).toBeCloseTo(((smile(-k25) + smile(k25)) / 2 - 0.6) * 100, 4)
  })

  it('rejects implausible shapes (fit failures)', () => {
    const years = 30 / 365
    // A smile so steep its normalised skew is far beyond anything real.
    const pts = [-0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.2].map((k) => ({ k, iv: 0.6 - 8 * k, years }))
    expect(fitSmile(pts)).toBeUndefined()
  })

  it('refuses one-sided or tiny samples', () => {
    expect(fitSmile([0.01, 0.02, 0.03, 0.04].map((k) => ({ k, iv: 0.5, years: 0.1 })))).toBeUndefined()
    expect(fitSmile([{ k: -0.1, iv: 0.5, years: 0.1 }])).toBeUndefined()
  })
})

describe('atTenor', () => {
  it('interpolates ATM in total variance between bracketing expiries', () => {
    const f = atTenor([{ years: 7 / 365, atm: 0.8, rr25: 10, bf25: 2 }, { years: 35 / 365, atm: 0.6, rr25: 6, bf25: 1 }], 21)!
    const w = 0.5
    expect(f.atm).toBeCloseTo(Math.sqrt(((1 - w) * 0.64 * 7 + w * 0.36 * 35) / 21), 9)
    expect(f.rr25).toBeCloseTo(8, 9)
  })

  it('only extrapolates a short way', () => {
    expect(atTenor([{ years: 7 / 365, atm: 0.5, rr25: 0, bf25: 0 }], 30)).toBeUndefined()
    expect(atTenor([{ years: 25 / 365, atm: 0.5, rr25: 0, bf25: 0 }], 30)?.atm).toBe(0.5)
  })
})

function trade(id: string, name: string, ts: number, price: number, index: number, side: 'buy' | 'sell', role = 'taker'): Trade {
  return { trade_id: id, instrument_name: name, timestamp: ts, trade_price: price, trade_amount: 1, mark_price: price, index_price: index, direction: side, liquidity_role: role }
}

describe('markPoints / surfaceFromMarks / flowFromTrades', () => {
  const expiry = Date.UTC(2027, 0, 15, 8)
  const ts = expiry - 30 * DAY
  const years = 30 / 365
  const strikes = [50000, 55000, 58000, 60000, 62000, 65000, 70000]
  const rows = strikes.map((K, i) => {
    const type = K < 60000 ? 'P' : 'C'
    return trade(`t${i}`, `BTC-20270115-${K}-${type}`, ts, black76(type, 60000, K, years, 0.55, 1), 60000, i % 2 ? 'buy' : 'sell')
  })

  it('inverts marks back to the vol they were priced at and summarizes the day', () => {
    const pts = markPoints([...rows, ...rows]) // duplicates (maker rows) are dropped
    expect(pts).toHaveLength(strikes.length)
    for (const p of pts) expect(p.iv).toBeCloseTo(0.55, 5)
    const [day] = surfaceFromMarks(pts)
    expect(day!.atm30).toBeCloseTo(0.55, 4)
    expect(Math.abs(day!.rr25!)).toBeLessThan(0.01)
  })

  it('aggregates taker flow per day', () => {
    const [f] = flowFromTrades(rows)
    expect(f!.trades).toBe(strikes.length)
    const net = rows.reduce((s, r) => s + (r.direction === 'buy' ? 1 : -1) * r.trade_price, 0)
    expect(f!.netPremium).toBeCloseTo(net, 6)
    expect(f!.putPremium + f!.callPremium).toBeCloseTo(rows.reduce((s, r) => s + r.trade_price, 0), 6)
  })
})

describe('surfaceFromSvi / mergeSurface', () => {
  const svis = Object.values(signedFeedsSchema.parse(feedsJson).vol_data.BTC!).map(sviFromFeed)
  const dec25 = svis.find((s) => s.expiry === 1798185600)!

  it("summarizes Derive's live fits at 7d/30d", () => {
    const now = (dec25.expiry - dec25.refTau * 365 * 86_400) * 1000 // feed time
    const p = surfaceFromSvi(svis, now)!
    expect(p.source).toBe('svi')
    expect(p.atm30).toBeGreaterThan(0.3)
    // The 30d point sits between the listed expiries' ATM vols.
    const atms = svis.map((s) => sviVol(s, s.fwd))
    expect(p.atm30!).toBeGreaterThanOrEqual(Math.min(...atms) - 1e-9)
    expect(p.atm30!).toBeLessThanOrEqual(Math.max(...atms) + 1e-9)
  })

  it('prefers SVI points over tape reconstructions for the same day', () => {
    const tape: SurfacePoint = { d: '2026-12-01', atm30: 0.5, n: 10, source: 'tape' }
    const svi: SurfacePoint = { d: '2026-12-01', atm30: 0.6, n: 5, source: 'svi' }
    expect(mergeSurface([svi], [tape])[0]!.source).toBe('svi')
    expect(mergeSurface([tape], [svi])[0]!.atm30).toBe(0.6)
  })
})
