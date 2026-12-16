import { WEIGHTS, type StrategyKind } from './trend'

/**
 * The two vaults. Both trade BTC and ETH (half the NAV each) on Derive's BTC/ETH portfolio-margin
 * universe and follow the same daily trend signal; they differ in how they hold the upside
 * (src/domain/trend.ts).
 */
export interface VaultSpec {
  name: 'TREND_PERPS' | 'TREND_OPTIONS'
  /** Shown in the app. */
  label: string
  strategy: StrategyKind
  /** Derive PM2 manager for the BTC/ETH universe. */
  managerId: number
  assets: readonly string[]
  weights: Readonly<Record<string, number>>
  /**
   * Most the vault may hold, per unit of NAV: perp notional for TREND_PERPS, call notional for
   * TREND_OPTIONS. Stored in the registry and enforced by the watchdog (with headroom for drift).
   */
  maxExposureBps: number
  /** TREND_OPTIONS: most a roll may spend on premium, of NAV. 0 for perps. */
  maxPremiumBps: number
}

const ASSETS = Object.keys(WEIGHTS)

export const VAULTS: Record<VaultSpec['name'], VaultSpec> = {
  TREND_PERPS: { name: 'TREND_PERPS', label: 'Trend · perps 1.5×', strategy: 'perps', managerId: 5, assets: ASSETS, weights: WEIGHTS, maxExposureBps: 15_000, maxPremiumBps: 0 },
  TREND_OPTIONS: { name: 'TREND_OPTIONS', label: 'Trend · options (2× calls)', strategy: 'options', managerId: 5, assets: ASSETS, weights: WEIGHTS, maxExposureBps: 20_000, maxPremiumBps: 4_000 },
}
