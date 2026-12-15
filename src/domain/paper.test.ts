import { describe, expect, it } from 'vitest'
import { black76 } from './black76'
import { orderFee } from './fees'
import { closePosition, emptyBook, exitAlerts, markPosition, openFromProposal, parseBook, portfolioStress, summarizeBook, withSnapshot } from './paper'
import type { AssetSignals } from './signals'
import { DEFAULT_SETTINGS, EXITS, sellVol } from './sleeves'
import type { SviParams } from './svi'
import type { OptionPoint } from './types'

const NOW = 1_800_000_000
const VOL = 0.6

function chain(asset: string, spot: number): { chain: OptionPoint[]; svis: SviParams[] } {
  const out: OptionPoint[] = []
  const svis: SviParams[] = []
  for (const dte of [7, 21, 30]) {
    const expiry = NOW + dte * 86_400
    const t = dte / 365
    svis.push({ expiry, a: VOL * VOL * t, b: 0, rho: 0, m: 0, sigma: 0.1, fwd: spot, refTau: t, timestamp: NOW })
    for (let k = 0.5; k <= 1.5001; k += 0.05) {
      const strike = Math.round(spot * k * 100) / 100
      for (const type of ['C', 'P'] as const) {
        const px = (v: number) => black76(type, spot, strike, t, v, 1)
        // Derive-format names so expiries parse (YYYYMMDD of the expiry, '_' for decimals).
        const ymd = new Date(expiry * 1000).toISOString().slice(0, 10).replaceAll('-', '')
        out.push({
          name: `${asset}-${ymd}-${String(strike).replace('.', '_')}-${type}`, strike, expiry, tYears: t, dte, type, delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0,
          markIv: VOL, bidIv: VOL - 0.01, askIv: VOL + 0.01, forward: spot, df: 1, mark: px(VOL), bid: px(VOL - 0.01), ask: px(VOL + 0.01),
          bidSize: 5, askSize: 5, index: spot, openInterest: 0,
        })
      }
    }
  }
  return { chain: out, svis }
}

const signals = { asset: 'X', spot: 100, surface: { d: 'x', atm7: VOL, atm30: VOL, rr25: 0, bf25: 0, n: 1, source: 'svi' }, rvForecast: 0.5, rv30: 0.5,
  vrp: { value: 10, z: 2 }, skew: {}, wing: {}, term: { value: 0, z: 0 }, flow: {}, vault: {}, carry: {}, quoteEdge: {}, spreadPts: 2, trend: {},
  surfaceDays: 100, spotDays: 1000, confidence: 'high' } as AssetSignals
const { chain: c, svis } = chain('X', 100)
const proposal = sellVol({ signals, chain: c, svis }, DEFAULT_SETTINGS, NOW)!
const quotes = new Map(c.map((p) => [p.name, p]))
const spots = new Map([['X', 100]])

describe('paper positions', () => {
  const pos = openFromProposal(proposal, 2, NOW * 1000)

  it('opens at the proposal fills with per-order fees and scales by units', () => {
    expect(pos.legs.map((l) => l.qty)).toEqual(proposal.legs.map((l) => 2 * l.qty))
    expect(pos.debit).toBeCloseTo(2 * proposal.debit, 9)
    expect(pos.legs[0]!.entryFee).toBeCloseTo(orderFee(100, proposal.legs[0]!.price, 2), 9)
    expect(pos.risk).toBeCloseTo(2 * proposal.maxLoss!, 9)
  })

  it('marks at mid and at liquidation prices, net of fees', () => {
    const m = markPosition(pos, quotes, spots, NOW)
    const fees = pos.legs.reduce((s, l) => s + l.entryFee, 0)
    // Entered at the bid/ask, so at the mark the position is down the gap to the mark on every leg, plus fees.
    const toMark = pos.legs.reduce((s, l) => s + (l.side === 'buy' ? 1 : -1) * l.qty * (quotes.get(l.name)!.mark - l.entryPrice), 0)
    expect(toMark).toBeLessThan(0)
    expect(m.pnlMark).toBeCloseTo(toMark - fees, 9)
    expect(m.pnlExit).toBeLessThan(m.pnlMark) // closing crosses the spread again and pays fees
    expect(m.dteMin).toBe(21)
    const closed = closePosition(pos, m, NOW * 1000 + 1, 'test')
    expect(closed.realized).toBeCloseTo(m.pnlExit, 9)
  })

  it('settles expired legs at intrinsic', () => {
    const later = NOW + 40 * 86_400
    const m = markPosition(pos, new Map(), new Map([['X', 60]]), later)
    expect(m.legs.every((l) => l.expired)).toBe(true)
    const put = m.legs.find((l) => l.leg.name.endsWith('-P') && l.leg.side === 'sell')!
    expect(put.mark).toBeGreaterThan(0) // spot 60 is below the short put strike
    expect(m.alerts).toContain('all legs expired: close to settle')
  })
})

describe('exit alerts', () => {
  const skew = { sleeve: 'skew', openedAt: 0, risk: 1000, debit: 50 } as Parameters<typeof exitAlerts>[0]

  it('stops the skew trade at the shared share of max loss', () => {
    const stop = -EXITS.skewStop * skew.risk
    expect(exitAlerts(skew, stop + 1, 20, 0).some((a) => a.startsWith('stop'))).toBe(false)
    expect(exitAlerts(skew, stop, 20, 0)).toContain(`stop: ${EXITS.skewStop * 100}% of the max loss`)
  })

  it('closes with the shared days-left rule', () => {
    expect(exitAlerts(skew, 0, EXITS.closeDaysLeft, 0)).toContain(`${EXITS.closeDaysLeft} days left: close`)
    expect(exitAlerts(skew, 0, EXITS.closeDaysLeft + 1, 0)).toEqual([])
  })
})

describe('portfolio', () => {
  it('sums open risk, raises limit warnings and stresses open legs', () => {
    let book = emptyBook()
    for (let i = 0; i < 4; i++) book = { ...book, positions: [...book.positions, { ...openFromProposal(proposal, 20, NOW * 1000 + i), id: `p${i}` }] }
    const marks = new Map(book.positions.map((p) => [p.id, markPosition(p, quotes, spots, NOW)]))
    const s = summarizeBook(book, marks, { ...DEFAULT_SETTINGS, capital: 1_000 })
    expect(s.open).toBe(4)
    expect(s.openRisk).toBeCloseTo(4 * 20 * proposal.maxLoss!, 6)
    expect(s.warnings.some((w) => w.includes('exceeds'))).toBe(true)
    const g = portfolioStress(book, quotes, NOW, [0], [0])
    expect(g.pnl[0]![0]).toBeLessThan(0) // entry costs show at zero move
  })

  it('snapshots equity at most every 10 minutes and validates imports', () => {
    let b = withSnapshot(emptyBook(), 1, 0)
    b = withSnapshot(b, 2, 5 * 60_000)
    b = withSnapshot(b, 3, 11 * 60_000)
    expect(b.equity.map((e) => e.pnl)).toEqual([1, 3])
    expect(parseBook(JSON.stringify(b)).equity.length).toBe(2)
    expect(() => parseBook('{"foo":1}')).toThrow()
  })
})
