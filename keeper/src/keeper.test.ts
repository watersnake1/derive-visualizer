import { describe, expect, it } from 'vitest'
import { EXITS, THRESHOLDS } from '../../src/domain/sleeves'
import { canonicalConfig, canonicalJson, configHash } from './config'
import { leafOf, merkleProof, merkleRoot, verifyProof } from './merkle'
import { VAULTS } from '../../src/domain/vaults'

describe('config', () => {
  it('canonical JSON sorts keys at every level and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: undefined } })).toBe('{"a":{"d":[2,{"y":2,"z":1}]},"b":1}')
  })

  it('the hash covers every threshold and exit rule', () => {
    const v = VAULTS.PRIME
    const cfg = canonicalConfig(v)
    expect(cfg.thresholds).toBe(THRESHOLDS)
    expect(cfg.exits).toBe(EXITS)
    expect(cfg.mode).toBe('directional')
    expect(cfg.directional.budgetPct).toBe(5)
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
