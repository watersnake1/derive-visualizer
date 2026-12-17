/**
 * Decode the amount out of a queued vault request's signed action. The action's `data` is the
 * ABI-encoded module payload (SDK codecs: encodeVaultDeposit / encodeVaultWithdraw):
 *   deposit  (kind 1): [kind, vaultSubaccountId, depositSpotAsset, amountE18]
 *   withdraw (kind 2): [kind, vaultSubaccountId, sharesToBurnE18]
 * each a 32-byte word. Returns undefined for anything that does not match, so the caller can fall
 * back to Derive's public/decode_action rather than settle a request it cannot size.
 */
export const VAULT_KIND = { deposit: 1n, withdraw: 2n } as const

function words(data: readonly number[] | string): bigint[] | undefined {
  const hex = typeof data === 'string' ? data.replace(/^0x/, '') : data.map((b) => b.toString(16).padStart(2, '0')).join('')
  if (!hex.length || hex.length % 64 !== 0 || /[^0-9a-f]/i.test(hex)) return undefined
  const out: bigint[] = []
  for (let i = 0; i < hex.length; i += 64) out.push(BigInt(`0x${hex.slice(i, i + 64)}`))
  return out
}

/** e18 fixed point to a number (12 significant decimals are all the protocol allows). */
export const fromE18 = (x: bigint) => Number(x / 1_000_000n) / 1e12

export interface DecodedVaultAction {
  kind: 'deposit' | 'withdraw'
  vaultId: number
  amount?: number
  shares?: number
  asset?: string
}

export function decodeVaultAction(data: readonly number[] | string): DecodedVaultAction | undefined {
  const w = words(data)
  if (!w) return undefined
  if (w.length === 4 && w[0] === VAULT_KIND.deposit)
    return { kind: 'deposit', vaultId: Number(w[1]), asset: `0x${w[2]!.toString(16).padStart(40, '0')}`, amount: fromE18(w[3]!) }
  if (w.length === 3 && w[0] === VAULT_KIND.withdraw) return { kind: 'withdraw', vaultId: Number(w[1]), shares: fromE18(w[2]!) }
  return undefined
}
