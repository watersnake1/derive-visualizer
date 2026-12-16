import { loadTrendMarket } from '../../src/api/trendMarket'
import type { KeeperState, TrendMarket } from '../../src/domain/vaultCycle'
import type { VaultSpec } from '../../src/domain/vaults'
import { call } from '../../scripts/derive'

/**
 * Market data for one asset of a vault, fetched the same way the strategy tab does (same loader,
 * endpoints and schemas) but directly from Node. The options vault also loads the expiries it holds,
 * so its calls can be marked and sold even once they are outside the buying window.
 */
export function loadMarket(v: VaultSpec, asset: string, state: KeeperState, nowMs: number): Promise<TrendMarket> {
  const held = Object.values(state.options).map((c) => c.expiry)
  return loadTrendMarket(asset, nowMs, call, { perp: v.strategy === 'perps', options: v.strategy === 'options', heldExpiries: held })
}
