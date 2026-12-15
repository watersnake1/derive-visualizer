import { keccak256, stringToBytes, type Hex } from 'viem'
import { BASE_FEE, FEE_CAP, TAKER_RATE } from '../../src/domain/fees'
import { DIRECTIONAL } from '../../src/domain/directional'
import { EXITS, THRESHOLDS } from '../../src/domain/sleeves'
import type { VaultSpec } from '../../src/domain/vaults'

/**
 * The keeper's full configuration as one canonical JSON document. Its keccak256 is the
 * `paramsHash` stored in StrategyRegistry: the keeper refuses to trade when the on-chain hash
 * differs, so a code change that moves any threshold has to go through the timelock first.
 */
export const CONFIG_SCHEMA = 'derive-vault-keeper/1'

export function canonicalConfig(v: VaultSpec) {
  return {
    schema: CONFIG_SCHEMA,
    vault: v.name,
    mode: v.mode,
    managerId: v.managerId,
    assets: v.assets,
    pairs: v.pairs,
    sleeves: v.sleeves,
    sizing: { riskBps: v.riskBps, premiumBps: v.premiumBps },
    limits: { maxOpenRiskBps: v.maxOpenRiskBps, maxBucketShareBps: v.maxBucketShareBps, liquidityBufferBps: v.liquidityBufferBps },
    buckets: v.buckets,
    thresholds: THRESHOLDS,
    exits: EXITS,
    directional: DIRECTIONAL,
    fees: { baseFee: BASE_FEE, takerRate: TAKER_RATE, feeCap: FEE_CAP },
  }
}

/** JSON with object keys sorted at every level and no whitespace: one byte string per config. */
export function canonicalJson(x: unknown): string {
  if (x === null || typeof x !== 'object') {
    if (typeof x === 'number' && !Number.isFinite(x)) throw new Error('non-finite number in config')
    return JSON.stringify(x)
  }
  if (Array.isArray(x)) return `[${x.map(canonicalJson).join(',')}]`
  const entries = Object.entries(x as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}

export const configHash = (v: VaultSpec): Hex => keccak256(stringToBytes(canonicalJson(canonicalConfig(v))))

/** The registry / decision-log key for a vault: keccak256 of its name. */
export const vaultKey = (name: string): Hex => keccak256(stringToBytes(name))
