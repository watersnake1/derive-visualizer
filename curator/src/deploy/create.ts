import type { CreateVaultRequest } from '@derivexyz/derive-ts'
import { join } from 'node:path'
import type { DeriveExchange } from '../exchange/derive'
import { dec } from '../exchange/derive'
import { DATA_DIR, readJson, writeJson } from '../state'
import { STRATEGIES } from '../strategies'
import type { StrategyId } from '../strategies/types'
import type { DeployConfig } from './config'

export interface Deployment {
  strategy: StrategyId
  network: 'testnet' | 'mainnet'
  vaultId: number
  depositAsset: string
  name: string
  createdAt: string
}

const deploymentsPath = () => join(DATA_DIR, 'deployments.json')
export const loadDeployments = (): Deployment[] => readJson<Deployment[]>(deploymentsPath()) ?? []
export function recordDeployment(d: Deployment) {
  writeJson(deploymentsPath(), [...loadDeployments().filter((x) => !(x.network === d.network && x.vaultId === d.vaultId)), d])
}

export interface ResolvedCreate {
  request: Omit<CreateVaultRequest, 'subaccountId'> & { subaccountId?: number }
  manager: { id: number; marginType: string; universe: string }
  depositAssetAddress: string
  info: { name: string; description: string; whitelistOnly: boolean; mtmCap: string | null }
}

interface Universe {
  name: string
  managers: { manager_id: number; margin_type?: string; instruments: string[]; collaterals: { name: string; address: string }[] }[]
}

/**
 * Turn a deploy config into the exact createVault request: the margin manager in the strategy's
 * risk universe that lists every instrument the strategy trades and takes the deposit asset
 * (portfolio margin preferred), and the deposit asset's protocol address on this network.
 */
export async function resolveCreate(ex: DeriveExchange, cfg: DeployConfig, fundingSubaccountId?: number): Promise<ResolvedCreate> {
  const strategy = STRATEGIES[cfg.strategy]
  const universes = (await ex.client.marketData.getRiskUniverses()) as unknown as Universe[]
  const universe = universes.find((u) => u.name === strategy.universe)
  if (!universe) throw new Error(`no ${strategy.universe} risk universe on ${cfg.network}`)
  const needed = strategy.assets.flatMap((a) => [...(strategy.needs.perp ? [`${a}-PERP`] : []), ...(strategy.needs.options ? [`${a}-OPTION`] : [])])
  const fits = universe.managers.filter((m) => needed.every((i) => m.instruments.includes(i)) && m.collaterals.some((c) => c.name.toUpperCase() === cfg.depositAsset.toUpperCase()))
  const manager =
    cfg.managerId !== undefined
      ? universe.managers.find((m) => m.manager_id === cfg.managerId)
      : (fits.find((m) => (m.margin_type ?? '').startsWith('PM')) ?? fits[0])
  if (!manager) throw new Error(`no manager in ${strategy.universe} trades ${needed.join(', ')} against ${cfg.depositAsset}${cfg.managerId !== undefined ? ` (manager ${cfg.managerId} not found)` : ''}`)
  const asset = manager.collaterals.find((c) => c.name.toUpperCase() === cfg.depositAsset.toUpperCase())
  if (!asset) throw new Error(`manager ${manager.manager_id} does not take ${cfg.depositAsset}`)
  return {
    request: {
      subaccountId: fundingSubaccountId,
      managerId: manager.manager_id,
      depositSpotAsset: asset.address,
      initialDeposit: dec(cfg.seedAmount),
      initialSharePriceUsd: dec(cfg.initialSharePriceUsd),
      managementFeeBps: cfg.managementFeeBps,
      performanceFeeBps: cfg.performanceFeeBps,
      maxSlippageBps: cfg.maxSlippageBps,
      cooldownSec: cfg.cooldownSec,
      maxFeeUsd: dec(cfg.maxFeeUsd),
    },
    manager: { id: manager.manager_id, marginType: manager.margin_type ?? '?', universe: universe.name },
    depositAssetAddress: asset.address,
    info: { name: cfg.name ?? strategy.label, description: cfg.description ?? strategy.description, whitelistOnly: cfg.whitelistOnly, mtmCap: cfg.mtmCapUsd === null ? null : dec(cfg.mtmCapUsd) },
  }
}

/** Create the vault, find its id, set its name and description, and record it. Signs with the curator's keys. */
export async function createVault(ex: DeriveExchange, cfg: DeployConfig, r: ResolvedCreate, log: (s: string) => void = console.log): Promise<number> {
  if (r.request.subaccountId === undefined) throw new Error('set DERIVE_FUNDING_SUBACCOUNT (or fundingSubaccountId in the config): the seed deposit leaves from it')
  await ex.ensureLogin()
  const curator = ex.client.vaults.curator
  const before = new Set((await curator.getCuratedVaults()).subaccount_ids)
  await curator.createVault(r.request as CreateVaultRequest)
  log('createVault sent; waiting for the vault id…')
  let vaultId: number | undefined
  for (let i = 0; i < 240 && vaultId === undefined; i++) {
    await new Promise((res) => setTimeout(res, 500))
    vaultId = (await curator.getCuratedVaults()).subaccount_ids.find((id) => !before.has(id))
  }
  if (vaultId === undefined) throw new Error('the vault did not appear in getCuratedVaults within 2 minutes: check the Derive app before retrying')
  await curator.updateInfo({ vaultSubaccountId: vaultId, name: r.info.name, description: r.info.description, whitelistOnly: r.info.whitelistOnly, mtmCap: r.info.mtmCap })
  recordDeployment({ strategy: cfg.strategy, network: cfg.network, vaultId, depositAsset: cfg.depositAsset.toUpperCase(), name: r.info.name, createdAt: new Date().toISOString() })
  return vaultId
}
