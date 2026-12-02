import { useMemo, useSyncExternalStore } from 'react'

export type Route = { page: 'surface' } | { page: 'vaults'; vaultId?: number } | { page: 'pnl'; asset?: string }

export function parseHash(hash: string): Route {
  const m = /^#\/vaults(?:\/(\d+))?\/?$/.exec(hash)
  if (m) return { page: 'vaults', vaultId: m[1] ? Number(m[1]) : undefined }
  const p = /^#\/pnl(?:\/([A-Za-z0-9]+))?\/?$/.exec(hash)
  if (p) return { page: 'pnl', asset: p[1]?.toUpperCase() }
  return { page: 'surface' }
}

export const hrefs = {
  surface: '#/',
  vaults: (id?: number) => (id === undefined ? '#/vaults' : `#/vaults/${id}`),
  pnl: (asset?: string) => (asset === undefined ? '#/pnl' : `#/pnl/${asset}`),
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
