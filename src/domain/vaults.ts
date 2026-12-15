import { LIMITS } from './paper'
import { DEFAULT_SETTINGS, RV_PAIRS, type SleeveId } from './sleeves'

/**
 * The two vaults. Each maps to one Derive risk universe (one subaccount → one manager → one
 * universe), so assets and relative-value pairs are limited to what that universe can trade.
 * Sizing and limits come from the same constants the strategy tab and the backtest use.
 */
export type TradeSleeve = Exclude<SleeveId, 'execution' | 'bull' | 'bear'>

/**
 * neutral: the five market-neutral setups trade on their own.
 * directional: each asset holds the BULL or BEAR book for its trend regime; the neutral signals only
 * time entries (src/domain/directional.ts).
 */
export type VaultMode = 'neutral' | 'directional'

export interface VaultSpec {
  name: 'PRIME' | 'RWA'
  mode: VaultMode
  /** Derive PM2 manager for the universe: 5 = PRIME, 8 = RWA. */
  managerId: number
  assets: readonly string[]
  pairs: readonly (readonly [string, string])[]
  sleeves: readonly TradeSleeve[]
  riskBps: number
  premiumBps: number
  maxOpenRiskBps: number
  maxBucketShareBps: number
  /** Share of NAV kept in USDC so withdrawals never force an unwind. */
  liquidityBufferBps: number
  /**
   * Concentration buckets: no bucket may hold more than maxBucketShareBps of open risk. Every
   * vault buckets per asset, so PRIME can hold BTC and ETH trades side by side (the strategy tab,
   * spanning 12 assets, still treats all crypto as one bucket).
   */
  buckets: Readonly<Record<string, string>>
}

export const bucketIn = (v: VaultSpec) => (asset: string) => v.buckets[asset] ?? asset

const ALL_SLEEVES: TradeSleeve[] = ['sellVol', 'buyConvexity', 'skew', 'calendar', 'relativeValue']
const bps = (pct: number) => Math.round(pct * 100)

function vault(name: VaultSpec['name'], managerId: number, assets: string[]): VaultSpec {
  return {
    name,
    mode: 'directional',
    managerId,
    assets,
    pairs: RV_PAIRS.filter(([a, b]) => assets.includes(a) && assets.includes(b)),
    sleeves: ALL_SLEEVES,
    riskBps: bps(DEFAULT_SETTINGS.riskPct),
    premiumBps: bps(DEFAULT_SETTINGS.premiumPct),
    maxOpenRiskBps: bps(LIMITS.maxOpenRiskPct),
    maxBucketShareBps: bps(LIMITS.maxBucketShare * 100),
    liquidityBufferBps: 2000,
    buckets: Object.fromEntries(assets.map((a) => [a, a])),
  }
}

export const VAULTS: Record<VaultSpec['name'], VaultSpec> = {
  PRIME: vault('PRIME', 5, ['BTC', 'ETH']),
  RWA: vault('RWA', 8, ['NVDA', 'ANT', 'US500', 'US100', 'XAUT', 'WTI']),
}
