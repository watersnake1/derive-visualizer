import { z } from 'zod'
import { STRATEGIES } from '../strategies'
import type { StrategyId } from '../strategies/types'

/**
 * Derive's deployment-wide vault limits (docs.derive.xyz/vaults/create-a-vault, "Global limits").
 * Checked here so a bad config fails before anything is signed; Derive checks them again.
 */
export const GLOBAL_CAPS = {
  minCreationDepositUsd: 10_000,
  maxManagementFeeBps: 300,
  maxPerformanceFeeBps: 5_000,
  maxSlippageBps: 300,
  minCooldownSec: 60,
  maxCooldownSec: 604_800,
  creationFeeUsd: 500,
  minSharePriceUsd: 0.01,
  maxSharePriceUsd: 1_000_000,
  /** Curator stake floor: the larger of this and minCuratorStakeFracBps of the vault's value. */
  minCuratorStakeUsd: 10_000,
  minCuratorStakeFracBps: 100,
} as const

/** Deposit assets whose units are dollars, so the seed can be checked against the $10k floor here. */
const STABLES = new Set(['USDC', 'USDT', 'AUSD', 'USDE', 'FXUSDC', 'SC_USDC_2', 'SC_USDT_2'])

const ids = Object.keys(STRATEGIES) as [StrategyId, ...StrategyId[]]

/**
 * One vault's deployment: which strategy, where, what shareholders deposit (and are paid out in),
 * the seed and the fees. Everything else comes from the strategy. No keys or addresses of wallets
 * belong here: those are env vars on the host (src/env.ts).
 */
export const deployConfigSchema = z
  .object({
    strategy: z.enum(ids),
    network: z.enum(['testnet', 'mainnet']).default('testnet'),
    /** Shown on Derive's vault page; defaults to the strategy's label and description. */
    name: z.string().min(1).max(64).optional(),
    description: z.string().max(1_000).optional(),
    /** Deposit and payout asset, by Derive collateral name (e.g. USDC). */
    depositAsset: z.string().min(1).default('USDC'),
    /** Seed deposit from the curator's funding subaccount, in units of the deposit asset. */
    seedAmount: z.number().positive(),
    initialSharePriceUsd: z.number().min(GLOBAL_CAPS.minSharePriceUsd).max(GLOBAL_CAPS.maxSharePriceUsd).default(1),
    managementFeeBps: z.number().int().min(0).max(GLOBAL_CAPS.maxManagementFeeBps),
    performanceFeeBps: z.number().int().min(0).max(GLOBAL_CAPS.maxPerformanceFeeBps),
    maxSlippageBps: z.number().int().min(1).max(GLOBAL_CAPS.maxSlippageBps).default(50),
    cooldownSec: z.number().int().min(GLOBAL_CAPS.minCooldownSec).max(GLOBAL_CAPS.maxCooldownSec).default(86_400),
    whitelistOnly: z.boolean().default(false),
    /** Advisory NAV cap in USD; the curator also rejects deposits that would pass it. */
    mtmCapUsd: z.number().positive().nullable().default(null),
    /** Curator subaccount the seed leaves from; DERIVE_FUNDING_SUBACCOUNT overrides it. */
    fundingSubaccountId: z.number().int().positive().optional(),
    /** Margin manager override; by default the strategy's universe's portfolio-margin manager. */
    managerId: z.number().int().nonnegative().optional(),
    /** Most the creation may cost in sequencer fees, USD (covers the $500 creation fee). */
    maxFeeUsd: z.number().min(GLOBAL_CAPS.creationFeeUsd).default(GLOBAL_CAPS.creationFeeUsd),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (STABLES.has(c.depositAsset.toUpperCase()) && c.seedAmount < GLOBAL_CAPS.minCreationDepositUsd)
      ctx.addIssue({ code: 'custom', path: ['seedAmount'], message: `Derive needs a seed of at least $${GLOBAL_CAPS.minCreationDepositUsd.toLocaleString()} to create a vault` })
    if (STABLES.has(c.depositAsset.toUpperCase()) && c.seedAmount < GLOBAL_CAPS.minCuratorStakeUsd)
      ctx.addIssue({ code: 'custom', path: ['seedAmount'], message: `the curator's stake may not drop below $${GLOBAL_CAPS.minCuratorStakeUsd.toLocaleString()}` })
  })

export type DeployConfig = z.output<typeof deployConfigSchema>

export function parseDeployConfig(json: unknown): DeployConfig {
  const r = deployConfigSchema.safeParse(json)
  if (!r.success) throw new Error(`invalid vault config:\n${r.error.issues.map((i) => `  ${i.path.join('.') || '(config)'}: ${i.message}`).join('\n')}`)
  return r.data
}

export const isStable = (asset: string) => STABLES.has(asset.toUpperCase())
