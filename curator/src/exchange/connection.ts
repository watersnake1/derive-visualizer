import { DeriveConnectionError, DeriveTimeoutError } from '@derivexyz/derive-ts'

/** After a timeout or websocket error, wait this long before the next cycle instead of the normal interval. */
export const CONNECTION_RETRY_MS = 20_000

/** True when the failure is a dead, timed-out, or dropped Derive connection rather than a strategy or RPC rejection. */
export function isConnectionError(err: unknown): boolean {
  if (err instanceof DeriveTimeoutError || err instanceof DeriveConnectionError) return true
  if (!err || typeof err !== 'object') return false
  const name = (err as { name?: string }).name
  if (name === 'DeriveTimeoutError' || name === 'DeriveConnectionError') return true
  const message = String((err as { message?: unknown }).message ?? err)
  return /no response within|websocket closed|websocket is not connected|websocket send failed|failed to connect|websocket reconnection failed/i.test(message)
}
