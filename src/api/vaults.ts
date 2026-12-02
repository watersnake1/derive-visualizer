import { useQuery } from '@tanstack/react-query'
import { rpc } from './derive'
import { marginWatchSchema, vaultPerformanceSchema, vaultsPageSchema } from './schemas'

const POSITIONS_REFRESH_MS = 30_000
const VAULTS_REFRESH_MS = 60_000
const PERFORMANCE_REFRESH_MS = 5 * 60_000

export type PerformanceResolution = '1h' | '8h' | '24h'

/** Every vault, largest NAV first. */
export function useVaults() {
  return useQuery({
    queryKey: ['vaults'],
    queryFn: ({ signal }) => rpc('get_vaults', { page: 1, page_size: 1000 }, vaultsPageSchema, signal),
    select: (res) => [...res.vaults].sort((a, b) => (b.nav_usd ?? 0) - (a.nav_usd ?? 0)),
    staleTime: VAULTS_REFRESH_MS,
    refetchInterval: VAULTS_REFRESH_MS,
  })
}

/** Live positions and collateral of the vault's subaccount. */
export function useVaultMargin(subaccountId: number | undefined) {
  return useQuery({
    queryKey: ['margin_watch', subaccountId],
    enabled: subaccountId !== undefined,
    queryFn: ({ signal }) => rpc('margin_watch', { subaccount_id: subaccountId }, marginWatchSchema, signal),
    staleTime: POSITIONS_REFRESH_MS - 5_000,
    refetchInterval: POSITIONS_REFRESH_MS,
  })
}

export function useVaultPerformance(subaccountId: number | undefined, resolution: PerformanceResolution) {
  return useQuery({
    queryKey: ['vault_performance', subaccountId, resolution],
    enabled: subaccountId !== undefined,
    queryFn: ({ signal }) =>
      rpc('get_vault_performance_history', { subaccount_id: subaccountId, resolution }, vaultPerformanceSchema, signal),
    select: (res) => [...res.points].sort((a, b) => a.ts - b.ts),
    staleTime: PERFORMANCE_REFRESH_MS,
    refetchInterval: PERFORMANCE_REFRESH_MS,
  })
}
