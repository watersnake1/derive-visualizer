import { describe, expect, it } from 'vitest'
import { signedFeedsSchema } from '../api/schemas'
import feedsJson from '../__fixtures__/svi-feeds-btc.json'
import btcHistory from '../../public/data/history/BTC.json'
import type { AssetHistory } from './history'
import { computeSignals, excessKurtosis, harFit, harPredict, leastSquares, returnCorrelation, semiVolRatio, zscore } from './signals'
import { sviFromFeed } from './svi'

/** Deterministic normal draws (LCG + Box–Muller). */
function normals(n: number, seed = 7): number[] {
  let s = seed
  const u = () => ((s = (s * 1664525 + 1013904223) % 2 ** 32) + 0.5) / 2 ** 32
  return Array.from({ length: n }, () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u()))
}
const gbm = (vol: number, n: number, seed?: number) => {
  const z = normals(n, seed)
  const out = [100]
  for (const x of z) out.push(out[out.length - 1]! * Math.exp((vol / Math.sqrt(365)) * x))
  return out
}

describe('statistics', () => {
  it('zscore needs enough history and handles the basics', () => {
    const h = Array.from({ length: 20 }, (_, i) => i)
    expect(zscore(9.5, h)).toBeCloseTo(0, 9)
    expect(zscore(1, [1, 2, 3])).toBeUndefined()
  })

  it('leastSquares recovers exact coefficients', () => {
    const X = Array.from({ length: 30 }, (_, i) => [1, i, i * i])
    const y = X.map(([a, b, c]) => 2 * a! - 3 * b! + 0.5 * c!)
    leastSquares(X, y)!.forEach((c, i) => expect(c).toBeCloseTo([2, -3, 0.5][i]!, 6))
  })

  it('distribution shape is neutral for symmetric normal returns', () => {
    const closes = gbm(0.6, 2000, 3)
    expect(semiVolRatio(closes, 1000)!).toBeGreaterThan(0.85)
    expect(semiVolRatio(closes, 1000)!).toBeLessThan(1.15)
    expect(Math.abs(excessKurtosis(closes, 1000)!)).toBeLessThan(0.6)
  })
})

describe('HAR forecast', () => {
  it('forecasts close to the true vol of a constant-vol series', () => {
    const closes = gbm(0.6, 1500, 11)
    const fc = harPredict(harFit(closes)!, closes)!
    expect(fc).toBeGreaterThan(0.45)
    expect(fc).toBeLessThan(0.75)
  })

  it('needs a few months of data', () => {
    expect(harFit(gbm(0.5, 50))).toBeUndefined()
  })
})

describe('returnCorrelation', () => {
  it('is 1 for an asset against itself', () => {
    const h = btcHistory as unknown as AssetHistory
    expect(returnCorrelation(h, h)).toBeCloseTo(1, 9)
  })
})

describe('computeSignals (real BTC history + captured SVI fits)', () => {
  const svis = Object.values(signedFeedsSchema.parse(feedsJson).vol_data.BTC!).map(sviFromFeed)
  const dec25 = svis.find((s) => s.expiry === 1798185600)!
  const nowMs = (dec25.expiry - dec25.refTau * 365 * 86_400) * 1000
  const s = computeSignals({ history: btcHistory as unknown as AssetHistory, svis, nowMs })

  it('produces a VRP with a z-score and high confidence for BTC', () => {
    expect(s.surface?.atm30).toBeGreaterThan(0.3)
    expect(s.rvForecast).toBeGreaterThan(0.2)
    expect(s.vrp.value).toBeCloseTo((s.surface!.atm30! - s.rvForecast!) * 100, 9)
    expect(s.vrp.z).toBeDefined()
    expect(s.confidence).not.toBe('low')
  })

  it('normalises skew by ATM vol', () => {
    expect(s.skew.value).toBeCloseTo(s.surface!.rr25! / (s.surface!.atm30! * 100), 9)
  })
})
