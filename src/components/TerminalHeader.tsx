import type { ReactNode } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { hrefs, type Route } from '../router'

interface Props {
  route: Route
  stats?: ReactNode
}

const PAGES = [
  { page: 'surface', label: 'surface', href: hrefs.surface },
  { page: 'vaults', label: 'vaults', href: hrefs.vaults() },
  { page: 'pnl', label: 'pnl', href: hrefs.asset('pnl') },
  { page: 'scanner', label: 'scanner', href: hrefs.asset('scanner') },
  { page: 'flow', label: 'flow', href: hrefs.asset('flow') },
  { page: 'strategy', label: 'strategy', href: hrefs.strategy },
] as const

export function TerminalHeader({ route, stats }: Props) {
  const queryClient = useQueryClient()
  const fetching = useIsFetching() > 0
  return (
    <header className="header">
      <div className="titlebar">
        <span className="titlebar-name">derive-surface</span>
        <nav className="tabs" aria-label="Pages">
          {PAGES.map((p, i) => (
            <a
              key={p.page}
              href={p.href}
              className={route.page === p.page ? 'active' : ''}
              aria-current={route.page === p.page ? 'page' : undefined}
            >
              {i + 1}:{p.label}
            </a>
          ))}
        </nav>
        <span className="dim titlebar-meta">api.derive.xyz/v3</span>
      </div>
      <div className="header-row">
        <div className="header-stats">
          {stats}
          <button type="button" className="refresh" onClick={() => queryClient.invalidateQueries()} disabled={fetching}>
            {fetching ? '[ syncing… ]' : '[ refresh ]'}
          </button>
        </div>
      </div>
    </header>
  )
}
