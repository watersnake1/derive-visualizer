import { describe, expect, it } from 'vitest'
import { OPTIONS, PERPS, SIGNAL } from '../../src/domain/trend'
import { VAULTS } from '../../src/domain/vaults'
import { canonicalConfig, canonicalJson, configHash } from './config'
import { leafOf, merkleProof, merkleRoot, verifyProof } from './merkle'

describe('config', () => {
  it('canonical JSON sorts keys at every level and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: undefined } })).toBe('{"a":{"d":[2,{"y":2,"z":1}]},"b":1}')
  })

  it('each hash covers the signal and its own strategy, and nothing of the other', () => {
    const perps = canonicalConfig(VAULTS.TREND_PERPS)
    const options = canonicalConfig(VAULTS.TREND_OPTIONS)
    expect(perps.signal).toBe(SIGNAL)
    expect('perps' in perps && perps.perps).toBe(PERPS)
    expect('options' in options && options.options).toBe(OPTIONS)
    expect('options' in perps).toBe(false)
    expect('perps' in options).toBe(false)
    expect(configHash(VAULTS.TREND_PERPS)).toMatch(/^0x[0-9a-f]{64}$/)
    expect(configHash(VAULTS.TREND_PERPS)).not.toBe(configHash(VAULTS.TREND_OPTIONS))
    expect(configHash({ ...VAULTS.TREND_PERPS, maxExposureBps: 14_000 })).not.toBe(configHash(VAULTS.TREND_PERPS))
  })

  it('both vaults trade BTC and ETH half and half, within their registry limits', () => {
    for (const v of Object.values(VAULTS)) {
      expect(v.assets).toEqual(['BTC', 'ETH'])
      expect(Object.values(v.weights).reduce((a, b) => a + b, 0)).toBe(1)
    }
    expect(PERPS.bullExposure * 10_000).toBeLessThanOrEqual(VAULTS.TREND_PERPS.maxExposureBps)
    expect(OPTIONS.callsPerNav * 10_000).toBeLessThanOrEqual(VAULTS.TREND_OPTIONS.maxExposureBps)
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
