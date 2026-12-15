import { describe, expect, it } from 'vitest'
import { black76 } from '../../src/domain/black76'
import type { AssetHistory } from '../../src/domain/history'
import type { AssetSignals } from '../../src/domain/signals'
import { EXITS, THRESHOLDS } from '../../src/domain/sleeves'
import type { SviParams } from '../../src/domain/svi'
import type { OptionPoint } from '../../src/domain/types'
import { canonicalConfig, canonicalJson, configHash } from './config'
import { emptyState, runCycle, signalExits, type KeeperState } from './cycle'
import type { AssetMarket } from './market'
import { leafOf, merkleProof, merkleRoot, verifyProof } from './merkle'
import { VAULTS, type VaultSpec } from './vaults'

describe('config', () => {
  it('canonical JSON sorts keys at every level and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: undefined } })).toBe('{"a":{"d":[2,{"y":2,"z":1}]},"b":1}')
  })

  it('the hash covers every threshold and exit rule', () => {
    const v = VAULTS.PRIME
    const cfg = canonicalConfig(v)
    expect(cfg.thresholds).toBe(THRESHOLDS)
    expect(cfg.exits).toBe(EXITS)
    expect(configHash(v)).toMatch(/^0x[0-9a-f]{64}$/)
    expect(configHash(v)).not.toBe(configHash(VAULTS.RWA))
    expect(configHash({ ...v, riskBps: v.riskBps + 1 })).not.toBe(configHash(v))
  })

  it('vaults only hold assets and pairs from their own risk universe', () => {
    expect(VAULTS.PRIME.assets).toEqual(['BTC', 'ETH'])
    expect(VAULTS.PRIME.pairs).toEqual([['ETH', 'BTC']])
    for (const v of Object.values(VAULTS)) for (const [a, b] of v.pairs) expect(v.assets.includes(a) && v.assets.includes(b)).toBe(true)
  })
})

describe('merkle', () => {
  it('matches the vector asserted in contracts/test/DecisionLog.t.sol', () => {
    const recs = ['{"kind":"open","id":"a"}', '{"kind":"skip","id":"b"}', '{"kind":"close","id":"c"}']
    expect(merkleRoot(recs)).toBe('0x42be9afd900c455f02f79aa862299c7d30c8367727feca9df746a2e60244334d')
  })

  it('every record proves into the root, for odd and even sizes', () => {
    for (let n = 1; n <= 9; n++) {
      const recs = Array.from({ length: n }, (_, i) => `{"i":${i}}`)
      const root = merkleRoot(recs)!
      recs.forEach((r, i) => expect(verifyProof(r, merkleProof(recs, i), root)).toBe(true))
      expect(verifyProof('{"i":99}', merkleProof(recs, 0), root)).toBe(false)
    }
    expect(merkleRoot(['x'])).toBe(leafOf('x'))
    expect(merkleRoot([])).toBeUndefined()
  })
})

// ── cycle ────────────────────────────────────────────────────────────────────

const NOW_MS = 1_800_000_000_000
const NOW = NOW_MS / 1000
const VOL = 0.6
const TEST_VAULT: VaultSpec = { ...VAULTS.PRIME, assets: ['BTC'], pairs: [] }

function market(asset: string, spot = 100): AssetMarket {
  const chain: OptionPoint[] = []
  const svis: SviParams[] = []
  for (const dte of [7, 14, 21, 30]) {
    const expiry = NOW + dte * 86_400
    const t = dte / 365
    svis.push({ expiry, a: VOL * VOL * t, b: 0, rho: 0, m: 0, sigma: 0.1, fwd: spot, refTau: t, timestamp: NOW })
    for (let k = 0.5; k <= 1.5001; k += 0.05) {
      const strike = Math.round(spot * k * 100) / 100
      for (const type of ['C', 'P'] as const) {
        const px = (v: number) => black76(type, spot, strike, t, v, 1)
        chain.push({
          name: `${asset}-${dte}-${strike}-${type}`, strike, expiry, tYears: t, dte, type,
          delta: 0, gamma: 0, vega: 0, theta: 0, rho: 0,
          markIv: VOL, bidIv: VOL - 0.01, askIv: VOL + 0.01,
          forward: spot, df: 1, mark: px(VOL), bid: px(VOL - 0.01), ask: px(VOL + 0.01), bidSize: 1000, askSize: 1000,
          index: spot, openInterest: 0,
        })
      }
    }
  }
  const history: AssetHistory = { asset, generatedAt: NOW_MS, spot: { t: [NOW_MS], c: [spot] }, funding: { t: [], r: [] }, surface: [], flow: [] }
  return { asset, history, svis, chain, specs: new Map() }
}

function sig(asset: string, over: Partial<AssetSignals> = {}): AssetSignals {
  return {
    asset, spot: 100, surface: { d: '2027-01-15', atm7: VOL, atm30: VOL, rr25: 0, bf25: 0, n: 4, source: 'svi' },
    rvForecast: VOL, rv30: VOL, vrp: { value: 0, z: 0 }, skew: { value: 0, z: 0 }, realizedSkew: 1, wing: {}, realizedKurtosis: 0,
    term: { value: 0, z: 0 }, flow: {}, vault: {}, carry: {}, quoteEdge: {}, spreadPts: 2, trend: {},
    surfaceDays: 100, spotDays: 1000, confidence: 'high', ...over,
  }
}

const cheapVol = { vrp: { value: -10, z: -1.5 } }
const markets = new Map([['BTC', market('BTC')]])
const run = (state: KeeperState, over: Partial<AssetSignals>, extra: { nowMs?: number; halted?: boolean } = {}) =>
  runCycle({ vault: TEST_VAULT, nowMs: extra.nowMs ?? NOW_MS, nav: 10_000, markets, state, halted: extra.halted, signalsFor: (m) => sig(m.asset, over) })

describe('runCycle', () => {
  it('opens a triggered trade once, logs it, and holds it on the next cycle', () => {
    const first = run(emptyState(), cheapVol)
    const opened = first.decisions.filter((d) => d.kind === 'open')
    expect(opened.map((d) => d.sleeve)).toEqual(['buyConvexity'])
    expect(opened[0]!.ticket!.legs.length).toBeGreaterThan(0)
    expect(first.state.book.positions).toHaveLength(1)
    expect(first.decisions.at(-1)!.kind).toBe('cycle')

    const second = run(first.state, cheapVol, { nowMs: NOW_MS + 60_000 })
    expect(second.decisions.filter((d) => d.kind === 'open' || d.kind === 'close')).toEqual([])
    expect(second.state.book.positions).toHaveLength(1)
  })

  it('closes on the backtest signal exit (VRP z back above 0)', () => {
    const opened = run(emptyState(), cheapVol).state
    const out = run(opened, { vrp: { value: 2, z: 0.5 } }, { nowMs: NOW_MS + 60_000 })
    const closed = out.decisions.filter((d) => d.kind === 'close')
    expect(closed).toHaveLength(1)
    expect(closed[0]!.reason).toContain('VRP z back above 0')
    expect(out.state.book.positions[0]!.closedAt).toBe(NOW_MS + 60_000)
    expect(out.state.book.positions[0]!.realized).toBeTypeOf('number')
  })

  it('opens nothing while halted but says so', () => {
    const out = run(emptyState(), cheapVol, { halted: true })
    expect(out.state.book.positions).toEqual([])
    expect(out.decisions.some((d) => d.kind === 'skip' && d.reason.includes('halted'))).toBe(true)
  })

  it('skips trades that fail a ticket check and records why', () => {
    const thin = new Map([['BTC', { ...market('BTC'), chain: market('BTC').chain.map((p) => ({ ...p, bidSize: 0.01, askSize: 0.01 })) }]])
    const out = runCycle({ vault: TEST_VAULT, nowMs: NOW_MS, nav: 10_000, markets: thin, state: emptyState(), signalsFor: (m) => sig(m.asset, cheapVol) })
    expect(out.state.book.positions).toEqual([])
    expect(out.decisions.find((d) => d.kind === 'skip')?.reason).toContain('book depth')
  })
})

describe('signalExits', () => {
  const pos = (sleeve: string) => ({ id: 'x@1', sleeve, assets: ['BTC'] }) as Parameters<typeof signalExits>[0]
  const s = (over: Partial<AssetSignals>) => new Map([['BTC', sig('BTC', over)]])

  it('mirrors the backtest exits per sleeve', () => {
    expect(signalExits(pos('sellVol'), s({ vrp: { z: -0.1 } }), undefined, undefined)).toHaveLength(1)
    expect(signalExits(pos('sellVol'), s({ vrp: { z: 0.1 } }), undefined, undefined)).toHaveLength(0)
    expect(signalExits(pos('skew'), s({ skew: { z: 0 } }), undefined, undefined)).toHaveLength(1)
    expect(signalExits(pos('calendar'), s({ term: { z: -1 } }), undefined, undefined)).toHaveLength(1)
    expect(signalExits(pos('relativeValue'), s({}), 10, 20)).toHaveLength(1)
    expect(signalExits(pos('relativeValue'), s({}), 11, 20)).toHaveLength(0)
  })
})
