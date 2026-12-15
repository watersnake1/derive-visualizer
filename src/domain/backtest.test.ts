import { describe, expect, it } from 'vitest'
import { normCdf } from './black76'
import { atmAt, buildDays, invNorm, runBacktest, runSleeve, smileVol, strikeForDelta, DEFAULT_BACKTEST } from './backtest'
import type { AssetHistory, SurfacePoint } from './history'

const DAY = 86_400_000

function normals(n: number, seed: number): number[] {
  let s = seed
  const u = () => ((s = (s * 1664525 + 1013904223) % 2 ** 32) + 0.5) / 2 ** 32
  return Array.from({ length: n }, () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u()))
}

/** Spot following GBM at `realised` vol, with a flat surface quoted at `implied` for the last `surfaceDays`. */
function synthetic(asset: string, realised: number, implied: number, seed: number, days = 420, surfaceDays = 240): AssetHistory {
  const t0 = Date.UTC(2025, 0, 1)
  const c = [100]
  for (const z of normals(days - 1, seed)) c.push(c[c.length - 1]! * Math.exp((realised / Math.sqrt(365)) * z - (realised * realised) / 730))
  const t = c.map((_, i) => t0 + i * DAY)
  const surface: SurfacePoint[] = t.slice(-surfaceDays).map((ms) => ({
    d: new Date(ms).toISOString().slice(0, 10), atm7: implied, atm30: implied, rr25: 0, bf25: 0, n: 10, source: 'tape',
  }))
  return { asset, generatedAt: 0, spot: { t, c }, funding: { t: [], r: [] }, surface, flow: [] }
}

describe('smile and strikes', () => {
  it('invNorm inverts the normal CDF', () => {
    for (const p of [0.01, 0.1, 0.25, 0.5, 0.9, 0.975, 0.999]) expect(normCdf(invNorm(p))).toBeCloseTo(p, 6)
  })

  const s: SurfacePoint = { d: 'x', atm7: 0.8, atm30: 0.6, rr25: 9, bf25: 2, n: 1, source: 'svi' }

  it('reproduces the 30d risk reversal and butterfly at the 25-delta distance', () => {
    const y = 30 / 365
    const k = 0.67 * 0.6 * Math.sqrt(y)
    const put = smileVol(s, -k, y)!
    const call = smileVol(s, k, y)!
    expect((put - call) * 100).toBeCloseTo(9, 6)
    expect(((put + call) / 2 - 0.6) * 100).toBeCloseTo(2, 6)
    expect(atmAt(s, 7 / 365)).toBe(0.8)
  })

  it('finds strikes at the requested delta', () => {
    const y = 21 / 365
    for (const [type, target] of [['C', 0.25], ['P', 0.1]] as const) {
      const K = strikeForDelta(s, 100, y, type, target)
      const vol = smileVol(s, Math.log(K / 100), y)!
      const sd = vol * Math.sqrt(y)
      const d1 = (Math.log(100 / K) + (sd * sd) / 2) / sd
      expect(Math.abs(type === 'C' ? normCdf(d1) : normCdf(d1) - 1)).toBeCloseTo(target, 2)
    }
  })
})

describe('buildDays', () => {
  it('is point-in-time: z-scores appear only after enough history', () => {
    const days = buildDays(synthetic('X', 0.5, 0.8, 3))
    expect(days.length).toBe(240)
    expect(days[0]!.fc).toBeDefined()
    expect(days.slice(0, 15).every((d) => d.vrpZ === undefined)).toBe(true)
  })
})

describe('economics', () => {
  // Aggregate over several paths so the test checks the edge, not one lucky path.
  const total = (sleeve: 'sellVol' | 'buyConvexity', realised: number, implied: number, costPts = 0) =>
    [1, 2, 3, 4, 5, 6].reduce((acc, seed) => {
      const h = synthetic('X', realised, implied, seed)
      return acc + runSleeve(sleeve, 'X', buildDays(h), { costPts, includeFees: false }).reduce((s, t) => s + t.r, 0)
    }, 0)

  it('selling rich vol makes money and buying it does not', () => {
    expect(total('sellVol', 0.4, 0.8)).toBeGreaterThan(0)
  })

  it('buying cheap vol makes money', () => {
    expect(total('buyConvexity', 0.9, 0.4)).toBeGreaterThan(0)
  })

  it('costs only ever reduce the result', () => {
    expect(total('sellVol', 0.4, 0.8, 2)).toBeLessThan(total('sellVol', 0.4, 0.8, 0))
  })
})

describe('runBacktest', () => {
  it('summarises every sleeve and the cost sensitivity', () => {
    const r = runBacktest([synthetic('A', 0.4, 0.8, 1), synthetic('B', 0.6, 0.5, 2)], [['A', 'B']], DEFAULT_BACKTEST)
    expect(r.stats.map((s) => s.sleeve)).toEqual(['sellVol', 'buyConvexity', 'skew', 'calendar', 'relativeValue'])
    expect(r.costSensitivity.map((c) => c.costPts)).toEqual([0, 0.5, 1, 2])
    for (const s of r.stats) {
      expect(s.equity.length).toBe(s.trades)
      if (s.trades) expect(s.totalR).toBeCloseTo(s.equity[s.equity.length - 1]!.r, 9)
    }
    // Every trade's attribution adds up to its P&L.
    for (const t of r.trades) {
      const a = t.attribution
      expect(a.delta + a.gamma + a.vega + a.theta + a.costs + a.residual).toBeCloseTo(t.pnl, 6)
    }
  })
})

describe('forecast models', () => {
  // ~2 years of closes with a vol regime change, and a surface for the last 200 days.
  const N = 700
  const t = Array.from({ length: N }, (_, i) => Date.UTC(2025, 0, 1) + i * 86_400_000)
  let x = 100
  const c = t.map((_, i) => (x *= Math.exp((i < 400 ? 0.04 : 0.015) * Math.sin(i * 1.7) )))
  const surface = t.slice(-200).map((ms) => ({ d: new Date(ms).toISOString().slice(0, 10), atm7: 0.5, atm30: 0.5, rr25: 0, bf25: 0.01, n: 3, source: 'svi' as const }))
  const full = { asset: 'X', generatedAt: 0, spot: { t, c }, funding: { t: [], r: [] }, surface, flow: [] }

  it('debiased HAR uses only outcomes known by each day (no look-ahead)', () => {
    const cut = N - 60
    const truncated = { ...full, spot: { t: t.slice(0, cut), c: c.slice(0, cut) }, surface: surface.filter((s) => Date.parse(s.d) < t[cut]!) }
    const a = buildDays(full, { forecast: 'harDebiased' })
    const b = buildDays(truncated, { forecast: 'harDebiased' })
    expect(b.length).toBeGreaterThan(50)
    const har = buildDays(full)
    expect(a.filter((d, i) => Math.abs(d.fc! - har[i]!.fc!) > 0.005).length).toBeGreaterThan(50) // the correction is active
    for (const d of b) expect(a.find((x) => x.d === d.d)!.fc).toBeCloseTo(d.fc!, 12)
  })

  it('rv30 measures VRP against trailing realised vol; the default stays HAR', () => {
    const rv = buildDays(full, { forecast: 'rv30' })
    expect(rv.every((d) => d.fc === d.rv30)).toBe(true)
    expect(buildDays(full).map((d) => d.fc)).toEqual(buildDays(full, { forecast: 'har' }).map((d) => d.fc))
  })
})
