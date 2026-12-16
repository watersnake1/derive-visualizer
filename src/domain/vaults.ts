import { WEIGHTS, type Side, type StrategyKind } from './trend'

/**
 * The four vaults. All trade BTC and ETH (half the NAV each) on Derive's BTC/ETH portfolio-margin
 * universe and follow the same daily trend signal (src/domain/trend.ts). The bull vaults are invested
 * while an asset trends up, the bear vaults while it trends down; each holds USDC otherwise.
 */
export interface VaultSpec {
  name: 'BULL_PERPS' | 'BULL_OPTIONS' | 'BEAR_PERPS' | 'BEAR_OPTIONS'
  /** Shown in the app. */
  label: string
  strategy: StrategyKind
  side: Side
  /** Derive PM2 manager for the BTC/ETH universe. */
  managerId: number
  assets: readonly string[]
  weights: Readonly<Record<string, number>>
  /**
   * Most the vault may hold, per unit of NAV: perp notional (long or short) for the perps vaults,
   * option notional for the options vaults. Stored in the registry and enforced by the watchdog
   * (with headroom for drift).
   */
  maxExposureBps: number
  /** Options vaults: most a roll may spend on premium, of NAV. 0 for perps. */
  maxPremiumBps: number
}

const ASSETS = Object.keys(WEIGHTS)
const common = { managerId: 5, assets: ASSETS, weights: WEIGHTS }
const perps = { strategy: 'perps' as const, maxExposureBps: 15_000, maxPremiumBps: 0 }
const options = { strategy: 'options' as const, maxExposureBps: 20_000, maxPremiumBps: 4_000 }

export const VAULTS: Record<VaultSpec['name'], VaultSpec> = {
  BULL_PERPS: { name: 'BULL_PERPS', label: 'Bull · perps 1.5× long', side: 'long', ...perps, ...common },
  BULL_OPTIONS: { name: 'BULL_OPTIONS', label: 'Bull · options (2× calls)', side: 'long', ...options, ...common },
  BEAR_PERPS: { name: 'BEAR_PERPS', label: 'Bear · perps 1.5× short', side: 'short', ...perps, ...common },
  BEAR_OPTIONS: { name: 'BEAR_OPTIONS', label: 'Bear · options (2× puts)', side: 'short', ...options, ...common },
}
