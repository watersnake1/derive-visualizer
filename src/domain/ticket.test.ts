import { describe, expect, it } from 'vitest'
import { black76 } from './black76'
import { emptyBook, openFromProposal, openWithFills } from './paper'
import type { AssetSignals } from './signals'
import { DEFAULT_SETTINGS, sellVol } from './sleeves'
import type { SviParams } from './svi'
import { buildTicket, floorToStep, marginRequest, roundToTick, ticketText } from './ticket'
import type { OptionPoint } from './types'

const NOW = 1_800_000_000
const VOL = 0.6

function chain(spot: number, spreadPts: number): { chain: OptionPoint[]; svis: SviParams[] } {
  const out: OptionPoint[] = []
  const svis: SviParams[] = []
  for (const dte of [7, 21, 30]) {
    const expiry = NOW + dte * 86_400
    const t = dte / 365
    svis.push({ expiry, a: VOL * VOL * t, b: 0, rho: 0, m: 0, sigma: 0.1, fwd: spot, refTau: t, timestamp: NOW })
    for (let k = 0.5; k <= 1.5001; k += 0.05) {
      const strike = Math.round(spot * k)
      for (const type of ['C', 'P'] as const) {
        const px = (v: number) => black76(type, spot, strike, t, v, 1)
        const h = spreadPts / 200
        out.push({
          name: `X-${dte}-${strike}-${type}`, strike, expiry, tYears: t, dte, type, delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0,
          markIv: VOL, bidIv: VOL - h, askIv: VOL + h, forward: spot, df: 1, mark: px(VOL), bid: px(VOL - h), ask: px(VOL + h),
          bidSize: 3, askSize: 3, index: spot, openInterest: 0,
        })
      }
    }
  }
  return { chain: out, svis }
}

const signals = { asset: 'X', spot: 1000, surface: { d: 'x', atm7: VOL, atm30: VOL, rr25: 0, bf25: 0, n: 1, source: 'svi' }, rvForecast: 0.5, rv30: 0.5,
  vrp: { value: 10, z: 2 }, skew: {}, wing: {}, term: { value: 0, z: 0 }, flow: {}, vault: {}, carry: {}, quoteEdge: {}, spreadPts: 2, trend: {},
  surfaceDays: 100, spotDays: 1000, confidence: 'high' } as AssetSignals
const proposalAt = (spreadPts: number) => {
  const c = chain(1000, spreadPts)
  return sellVol({ signals, chain: c.chain, svis: c.svis }, DEFAULT_SETTINGS, NOW)!
}
const specs = (p: ReturnType<typeof proposalAt>) => new Map(p.legs.map((l) => [l.point.name, { tick: 0.5, step: 0.01, min: 0.1 }]))

describe('rounding', () => {
  it('floors amounts to the step and rounds prices to the tick in the trader’s favour', () => {
    expect(floorToStep(0.2379, 0.01)).toBe(0.23)
    expect(roundToTick(12.34, 0.5, 'buy')).toBe(12)
    expect(roundToTick(12.34, 0.5, 'sell')).toBe(12.5)
    expect(roundToTick(12.5, 0.5, 'buy')).toBe(12.5)
  })
})

describe('buildTicket', () => {
  it('takes tight quotes (IOC) and works wide ones at the model price (post-only)', () => {
    const tight = proposalAt(2)
    const t = buildTicket(tight, 1, specs(tight), DEFAULT_SETTINGS, emptyBook())
    expect(t.legs.every((l) => l.tif === 'IOC')).toBe(true)
    const wide = proposalAt(8) // 4 pts worse than model on each side > 2 pt threshold
    const w = buildTicket(wide, 1, specs(wide), DEFAULT_SETTINGS, emptyBook())
    expect(w.legs.every((l) => l.tif === 'post-only')).toBe(true)
    for (const [i, l] of w.legs.entries()) {
      const p = wide.legs[i]!.point
      expect(l.limitPrice).toBeGreaterThanOrEqual(roundToTick(p.bid, 0.5, l.side) - 0.5)
      expect(l.limitPrice).toBeLessThanOrEqual(roundToTick(p.ask, 0.5, l.side) + 0.5)
    }
  })

  it('flags sizes below the minimum and beyond the book, and checks risk limits', () => {
    const p = proposalAt(2)
    expect(buildTicket(p, 0.05, specs(p), DEFAULT_SETTINGS, emptyBook()).checks.find((c) => c.label === 'tradable size')!.ok).toBe(false)
    const big = buildTicket(p, 5, specs(p), DEFAULT_SETTINGS, emptyBook())
    expect(big.legs.every((l) => l.rfq)).toBe(true) // 5 contracts vs 3 at the touch
    expect(big.checks.find((c) => c.label === 'book depth')!.ok).toBe(false)
    const tiny = buildTicket(p, 1, specs(p), { ...DEFAULT_SETTINGS, capital: 100 }, emptyBook())
    expect(tiny.checks.find((c) => c.label === 'within risk limits')!.ok).toBe(false)
  })

  it('renders text and a margin request for the trade', () => {
    const p = proposalAt(2)
    const t = buildTicket(p, 1, specs(p), DEFAULT_SETTINGS, emptyBook())
    expect(ticketText(t).split('\n')).toHaveLength(t.legs.length + 2)
    const req = marginRequest(t, 10_000, 'X')
    expect(req.market).toBe('X')
    expect(req.simulated_position_changes.map((c) => Number(c.amount))).toEqual(t.legs.map((l) => (l.side === 'buy' ? l.amount : -l.amount)))
  })
})

describe('openWithFills', () => {
  it('records the prices actually obtained', () => {
    const p = proposalAt(2)
    const fills = p.legs.map((l) => ({ amount: 1, price: l.price * 1.01 }))
    const pos = openWithFills(p, 1, fills, 1)
    expect(pos.legs.map((l) => l.entryPrice)).toEqual(fills.map((f) => f.price))
    expect(pos.id.startsWith('live:')).toBe(true)
    expect(pos.debit).not.toBeCloseTo(openFromProposal(p, 1, 1).debit, 6)
    // A partial / rounded fill scales units and risk.
    const half = openWithFills(p, 2, p.legs.map((l) => ({ amount: 1, price: l.price })), 1)
    expect(half.units).toBe(1)
    expect(half.risk).toBeCloseTo(openFromProposal(p, 1, 1).risk, 9)
  })
})
