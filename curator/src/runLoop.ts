import { CONNECTION_RETRY_MS, isConnectionError } from './exchange/connection'

export interface RunLoopOptions {
  once: boolean
  /** Wait after a successful cycle, and after a non-connection failure. */
  intervalMs: number
  /** Wait after a connection timeout or websocket error. Defaults to {@link CONNECTION_RETRY_MS}. */
  retryMs?: number
  runCycle: () => Promise<void>
  /** Drop the dead socket and connect/login again. Called after a connection error, before the short retry. */
  recover?: (err: unknown) => Promise<void>
  sleep?: (ms: number) => Promise<void>
  onError?: (err: unknown) => void
  /** A light check (the circuit breaker) run every `everyMs` while waiting for the next cycle. */
  watch?: { everyMs: number; check: () => Promise<void> }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Run curator cycles until `once` or forever. A connection timeout or websocket
 * error recovers the connection and retries after `retryMs`; every other outcome
 * keeps `intervalMs`. With `watch`, the wait is slept in `watch.everyMs` slices
 * with a check after each one (not after the last: the cycle comes next).
 */
export async function runLoop(opts: RunLoopOptions): Promise<void> {
  const retryMs = opts.retryMs ?? CONNECTION_RETRY_MS
  const sleep = opts.sleep ?? defaultSleep
  /** Run a step; returns true when it failed on the connection (already recovered). */
  const attempt = async (step: () => Promise<void>): Promise<boolean> => {
    try {
      await step()
      return false
    } catch (err) {
      opts.onError?.(err)
      if (!isConnectionError(err)) return false
      try {
        await opts.recover?.(err)
      } catch (recoverErr) {
        opts.onError?.(recoverErr)
      }
      return true
    }
  }
  for (;;) {
    const lost = await attempt(opts.runCycle)
    if (opts.once) break
    let remaining = lost ? retryMs : opts.intervalMs
    while (remaining > 0) {
      const slice = opts.watch && opts.watch.everyMs > 0 ? Math.min(opts.watch.everyMs, remaining) : remaining
      await sleep(slice)
      remaining -= slice
      if (opts.watch && remaining > 0 && (await attempt(opts.watch.check))) remaining = Math.min(remaining, retryMs)
    }
  }
}
