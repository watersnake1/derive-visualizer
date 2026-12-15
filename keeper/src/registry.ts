import { createPublicClient, http, isAddress, parseAbi, type Hex } from 'viem'

/**
 * Read-only check against StrategyRegistry: is this vault known, not halted, and does the on-chain
 * paramsHash match the config this keeper is running? Needs REGISTRY_ADDRESS and L1_RPC_URL;
 * without them the keeper runs as a dry run only.
 */
const abi = parseAbi([
  'function canTrade(bytes32 vaultKey, bytes32 localHash) view returns (bool)',
  'function status(bytes32 vaultKey) view returns (bytes32 paramsHash, uint32 version, uint64 updatedAt, bool halted)',
])

export type RegistryCheck = { configured: false } | { configured: true; ok: boolean; onchainHash?: Hex; halted?: boolean; error?: string }

export async function checkRegistry(key: Hex, localHash: Hex): Promise<RegistryCheck> {
  const address = process.env.REGISTRY_ADDRESS
  const rpc = process.env.L1_RPC_URL
  if (!address || !rpc) return { configured: false }
  if (!isAddress(address)) return { configured: true, ok: false, error: 'REGISTRY_ADDRESS is not an address' }
  const client = createPublicClient({ transport: http(rpc) })
  try {
    const ok = await client.readContract({ address, abi, functionName: 'canTrade', args: [key, localHash] })
    if (ok) return { configured: true, ok }
    const [onchainHash, , , halted] = await client.readContract({ address, abi, functionName: 'status', args: [key] })
    return { configured: true, ok, onchainHash, halted }
  } catch (err) {
    return { configured: true, ok: false, error: (err as Error).message.split('\n')[0] }
  }
}
