/**
 * Scenario paths for PRIME experiments: BTC and ETH price paths pinned to waypoints (Brownian
 * bridges in log price between them, 50% realised vol, correlation 0.8), appended to the real
 * history, with a synthetic surface whose day-to-day behaviour is fitted to the last six months:
 * ATM implied mean-reverts to `implied` at the historical speed; term, skew and wings wander
 * around their historical means.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AssetHistory, SurfacePoint } from '../../src/domain/history'
import { OUT_DIR } from '../historyJob'

const DAY = 86_400_000

export interface Waypoint {
  day: number
  btc: number
  eth: number
}

export function rng(seed: number) {
  let s = seed >>> 0
  const u = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32)
  return () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u())
}

interface Ar {
  mean: number
  sd: number
  phi: number
}
function ar1(x: number[]): Ar {
  const m = x.reduce((a, b) => a + b, 0) / x.length
  const d = x.map((v) => v - m)
  const phi = d.slice(0, -1).reduce((a, v, i) => a + v * d[i + 1]!, 0) / d.slice(0, -1).reduce((a, v) => a + v * v, 0)
  return { mean: m, sd: Math.sqrt(d.reduce((a, v) => a + v * v, 0) / d.length), phi }
}

const load = (a: string) => JSON.parse(readFileSync(join(OUT_DIR, `${a}.json`), 'utf8')) as AssetHistory

export function makeSimulator(opts: { vol?: number; corr?: number; implied?: number } = {}) {
  const vol = opts.vol ?? 0.5
  const corr = opts.corr ?? 0.8
  const implied = opts.implied ?? 0.5
  const sig = vol / Math.sqrt(365)
  const base = { BTC: load('BTC'), ETH: load('ETH') }
  const fits = Object.fromEntries(
    (['BTC', 'ETH'] as const).map((a) => {
      const s = base[a].surface.filter((p) => p.atm30 && p.atm7 && p.rr25 !== undefined && p.bf25 !== undefined)
      return [a, { atm: ar1(s.map((p) => p.atm30!)), term: ar1(s.map((p) => p.atm7! - p.atm30!)), rr: ar1(s.map((p) => p.rr25! / (p.atm30! * 100))), bf: ar1(s.map((p) => p.bf25!)), last: s.at(-1)! }]
    }),
  ) as Record<'BTC' | 'ETH', { atm: Ar; term: Ar; rr: Ar; bf: Ar; last: SurfacePoint }>
  const start = new Date(base.BTC.spot.t.at(-1)! + DAY).toISOString().slice(0, 10)

  /** Waypoints start at day 0 with the starting prices. */
  function simulate(points: Waypoint[], gauss: () => number): Record<'BTC' | 'ETH', AssetHistory> {
    const H = points.at(-1)!.day
    const w = { BTC: [0], ETH: [0] }
    for (let i = 1; i <= H; i++) {
      const z1 = gauss()
      const z2 = corr * z1 + Math.sqrt(1 - corr * corr) * gauss()
      w.BTC.push(w.BTC[i - 1]! + z1)
      w.ETH.push(w.ETH[i - 1]! + z2)
    }
    const out = {} as Record<'BTC' | 'ETH', AssetHistory>
    for (const a of ['BTC', 'ETH'] as const) {
      const h = base[a]
      const f = fits[a]
      const level = (p: Waypoint) => (a === 'BTC' ? p.btc : p.eth)
      const k = level(points[0]!) / h.spot.c.at(-1)!
      const t = [...h.spot.t]
      const c = h.spot.c.map((x) => x * k)
      const surface = [...h.surface]
      const t0 = h.spot.t.at(-1)!
      let atm = f.last.atm30!
      let term = f.last.atm7! - f.last.atm30!
      let rr = f.last.rr25! / (f.last.atm30! * 100)
      let bf = f.last.bf25!
      const step = (x: number, target: number, q: Ar) => target + q.phi * (x - target) + q.sd * Math.sqrt(1 - q.phi ** 2) * gauss()
      for (let i = 1; i <= H; i++) {
        const j = points.findIndex((p) => p.day >= i)
        const p0 = points[j - 1]!
        const p1 = points[j]!
        const span = p1.day - p0.day
        const x = (i - p0.day) / span
        const bridge = w[a][i]! - w[a][p0.day]! - x * (w[a][p1.day]! - w[a][p0.day]!)
        const ms = t0 + i * DAY
        t.push(ms)
        c.push(level(p0) * Math.exp(x * Math.log(level(p1) / level(p0)) + sig * bridge))
        atm = Math.max(0.15, step(atm, implied, f.atm))
        term = step(term, f.term.mean, f.term)
        rr = step(rr, f.rr.mean, f.rr)
        bf = Math.max(0, step(bf, f.bf.mean, f.bf))
        surface.push({ d: new Date(ms).toISOString().slice(0, 10), atm30: atm, atm7: Math.max(0.1, atm + term), rr25: rr * atm * 100, bf25: bf, n: 4, source: 'svi' })
      }
      out[a] = { ...h, spot: { t, c }, surface }
    }
    return out
  }
  return { simulate, start }
}
