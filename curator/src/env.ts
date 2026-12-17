import type { NetworkName } from '@derivexyz/derive-ts'

/**
 * Runtime settings, all from the environment of the host the curator runs on. Nothing here is ever
 * written to the repo. Public reads (market data, vault rows) need none of the keys.
 *
 *   DERIVE_NETWORK            testnet (default) | mainnet
 *   DERIVE_SESSION_KEY        session key private key: scopes vault:curator_mint_and_burn + trading
 *   DERIVE_OWNER_ADDRESS      the curator wallet the session key acts for
 *   DERIVE_OWNER_KEY          owner wallet private key, only for `create` if no session key has vault:curator_create
 *   DERIVE_FUNDING_SUBACCOUNT the curator subaccount the seed deposit leaves from (create)
 *   CURATOR_DATA_DIR          where memory, journals and paper books go (default curator/data)
 */
export function network(override?: string): NetworkName {
  const n = (override ?? process.env.DERIVE_NETWORK ?? 'testnet').toLowerCase()
  if (n !== 'testnet' && n !== 'mainnet') throw new Error(`DERIVE_NETWORK must be testnet or mainnet, not ${n}`)
  return n
}

export interface Credentials {
  sessionKey?: string
  ownerAddress?: string
  ownerKey?: string
}

const get = (name: string) => {
  const v = process.env[name]
  return v && v.trim().length ? v.trim() : undefined
}

export const credentials = (): Credentials => ({ sessionKey: get('DERIVE_SESSION_KEY'), ownerAddress: get('DERIVE_OWNER_ADDRESS'), ownerKey: get('DERIVE_OWNER_KEY') })

export function fundingSubaccount(fromConfig?: number): number | undefined {
  const v = get('DERIVE_FUNDING_SUBACCOUNT')
  return v !== undefined ? Number(v) : fromConfig
}
