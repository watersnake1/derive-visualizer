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
  console.log(`${v.name}\n  vaultKey   ${vaultKey(v.name)}\n  paramsHash ${configHash(v)}\n  managerId  ${v.managerId}\n  assets     ${v.assets.join(', ')}\n  pairs      ${v.pairs.map((p) => p.join('/')).join(', ') || '–'}`)
  if (json) console.log(canonicalJson(canonicalConfig(v)))
}
