import { useMemo, useSyncExternalStore } from 'react'

export type AssetPage = 'pnl' | 'scanner' | 'flow'

export type Route = { page: 'surface' } | { page: 'vaults'; vaultId?: number } | { page: AssetPage; asset?: string } | { page: 'strategy' }

export function parseHash(hash: string): Route {
  const m = /^#\/vaults(?:\/(\d+))?\/?$/.exec(hash)
  if (m) return { page: 'vaults', vaultId: m[1] ? Number(m[1]) : undefined }
  if (/^#\/strategy\/?$/.test(hash)) return { page: 'strategy' }
  const p = /^#\/(pnl|scanner|flow)(?:\/([A-Za-z0-9]+))?\/?$/.exec(hash)
  if (p) return { page: p[1] as AssetPage, asset: p[2]?.toUpperCase() }
  return { page: 'surface' }
}

export const hrefs = {
  surface: '#/',
  vaults: (id?: number) => (id === undefined ? '#/vaults' : `#/vaults/${id}`),
  strategy: '#/strategy',
  asset: (page: AssetPage, asset?: string) => (asset === undefined ? `#/${page}` : `#/${page}/${asset}`),
}

function subscribe(cb: () => void) {
  window.addEventListener('hashchange', cb)
  return () => window.removeEventListener('hashchange', cb)
}

/** Hash-based routing: works on any static host (Vercel included) without rewrites. */
export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash)
  return useMemo(() => parseHash(hash), [hash])
}
