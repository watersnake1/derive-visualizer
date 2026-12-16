import { keccak256, stringToBytes, type Hex } from 'viem'
import { BASE_FEE, FEE_CAP, PERP_TAKER_RATE, TAKER_RATE } from '../../src/domain/fees'
import { OPTIONS, PERPS, SIGNAL } from '../../src/domain/trend'
import type { VaultSpec } from '../../src/domain/vaults'

/**
 * The keeper's full configuration as one canonical JSON document. Its keccak256 is the
 * `paramsHash` stored in StrategyRegistry: the keeper refuses to trade when the on-chain hash
 * differs, so a code change that moves any threshold has to go through the timelock first.
 */
export const CONFIG_SCHEMA = 'derive-vault-keeper/3'

export function canonicalConfig(v: VaultSpec) {
  return {
    schema: CONFIG_SCHEMA,
    vault: v.name,
    strategy: v.strategy,
    side: v.side,
    managerId: v.managerId,
    assets: v.assets,
    weights: v.weights,
    limits: { maxExposureBps: v.maxExposureBps, maxPremiumBps: v.maxPremiumBps },
    signal: SIGNAL,
    // only the half of the strategy this vault runs, so a change to one vault's rules leaves the other's hash alone
    ...(v.strategy === 'perps' ? { perps: PERPS } : { options: OPTIONS }),
    fees: v.strategy === 'perps' ? { perpTakerRate: PERP_TAKER_RATE } : { baseFee: BASE_FEE, takerRate: TAKER_RATE, feeCap: FEE_CAP },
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
