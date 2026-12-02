import { useIsFetching } from '@tanstack/react-query'

export function StatusBar({ error, items, updatedAt }: { error: boolean; items: string[]; updatedAt?: number }) {
  const fetching = useIsFetching() > 0
  const updated = updatedAt ? new Date(updatedAt).toLocaleTimeString() : '--:--:--'
  return (
    <footer className="statusbar" aria-live="polite">
      <span className={`mode ${error ? 'mode-err' : fetching ? 'mode-sync' : ''}`}>
        {error ? 'ERROR' : fetching ? 'SYNC' : 'LIVE'}
      </span>
      {items.map((item) => (
        <span key={item}>{item}</span>
      ))}
      <span className="statusbar-right">upd {updated}</span>
    </footer>
  )
}
