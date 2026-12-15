import { createPublicClient, createWalletClient, http, isAddress, keccak256, parseAbi, stringToBytes, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

/**
 * L1 side of the watchdog: read each vault's subaccount and allowlist from StrategyRegistry, and,
 * when armed, send CuratorController.emergencyRevoke(keeperKey) and StrategyRegistry.halt(vaultKey)
 * with the guardian key. The key comes from the environment of the watchdog host only.
 */
const registryAbi = parseAbi([
  'struct Params { uint256 subaccountId; uint32 managerId; address depositAsset; uint8 enabledSleeves; uint16 riskBps; uint16 premiumBps; uint16 maxOpenRiskBps; uint16 maxBucketShareBps; uint16 liquidityBufferBps; bytes32 paramsHash; string paramsUri; string[] assets; }',
  'function params(bytes32 vaultKey) view returns (Params)',
  'function halt(bytes32 vaultKey)',
])
const controllerAbi = parseAbi(['function emergencyRevoke(address key) returns (uint256)'])

export const vaultKey = (name: string): Hex => keccak256(stringToBytes(name))

function env(name: string): string | undefined {
  const v = process.env[name]
  return v && v.length ? v : undefined
}

function address(name: string): Address | undefined {
  const v = env(name)
  if (v === undefined) return undefined
  if (!isAddress(v)) throw new Error(`${name} is not an address`)
  return v
}

export interface VaultTarget {
  name: string
  subaccountId: number
  assets: string[]
  source: 'registry' | 'env' | 'cli'
}

/** Subaccount and allowlist from the registry when it is configured, else undefined. */
export async function registryTarget(name: string): Promise<VaultTarget | undefined> {
  const registry = address('REGISTRY_ADDRESS')
  const rpc = env('L1_RPC_URL')
  if (!registry || !rpc) return undefined
  const client = createPublicClient({ transport: http(rpc) })
  const p = await client.readContract({ address: registry, abi: registryAbi, functionName: 'params', args: [vaultKey(name)] })
  return { name, subaccountId: Number(p.subaccountId), assets: [...p.assets], source: 'registry' }
}

export interface Guardian {
  revokeAndHalt(vault: string): Promise<string[]>
}

/** The armed guardian, or the reason it cannot be armed. */
export function guardian(): Guardian | string {
  const missing = ['GUARDIAN_PRIVATE_KEY', 'CONTROLLER_ADDRESS', 'KEEPER_KEY_ADDRESS', 'L1_RPC_URL'].filter((n) => !env(n))
  if (missing.length) return `missing ${missing.join(', ')}`
  const key = env('GUARDIAN_PRIVATE_KEY')! as Hex
  const controller = address('CONTROLLER_ADDRESS')!
  const keeperKey = address('KEEPER_KEY_ADDRESS')!
  const registry = address('REGISTRY_ADDRESS')
  const transport = http(env('L1_RPC_URL')!)
  const account = privateKeyToAccount(key)
  const wallet = createWalletClient({ account, transport })
  const reader = createPublicClient({ transport })

  return {
    async revokeAndHalt(vault) {
      const sent: string[] = []
      // Revoke first: it stops the key everywhere, and pausing blocks renewals.
      const revoke = await wallet.writeContract({ chain: null, address: controller, abi: controllerAbi, functionName: 'emergencyRevoke', args: [keeperKey] })
      sent.push(`emergencyRevoke ${revoke}`)
      await reader.waitForTransactionReceipt({ hash: revoke })
      if (registry) {
        const halt = await wallet.writeContract({ chain: null, address: registry, abi: registryAbi, functionName: 'halt', args: [vaultKey(vault)] })
        sent.push(`halt ${halt}`)
      }
      return sent
    },
  }
}
