/**
 * Print each vault's canonical config and its hash: the JSON to publish at paramsUri and the
 * paramsHash to propose to StrategyRegistry through the timelock.
 *
 *   pnpm keeper:config            # hashes
 *   pnpm keeper:config --json     # full canonical JSON per vault
 */
import { canonicalConfig, canonicalJson, configHash, vaultKey } from './config'
import { VAULTS } from '../../src/domain/vaults'

const json = process.argv.includes('--json')
for (const v of Object.values(VAULTS)) {
  console.log(`${v.name} (${v.label})\n  vaultKey   ${vaultKey(v.name)}\n  paramsHash ${configHash(v)}\n  managerId  ${v.managerId}\n  assets     ${v.assets.map((a) => `${a} ${v.weights[a]! * 100}%`).join(', ')}\n  limits     exposure ≤ ${v.maxExposureBps / 10_000}× NAV${v.maxPremiumBps ? `, premium ≤ ${v.maxPremiumBps / 100}% of NAV per roll` : ''}`)
  if (json) console.log(canonicalJson(canonicalConfig(v)))
}
