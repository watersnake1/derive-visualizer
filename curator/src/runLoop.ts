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
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Run curator cycles until `once` or forever. A connection timeout or websocket
 * error recovers the connection and retries after `retryMs`; every other outcome
 * keeps `intervalMs`.
 */
export async function runLoop(opts: RunLoopOptions): Promise<void> {
  const retryMs = opts.retryMs ?? CONNECTION_RETRY_MS
  const sleep = opts.sleep ?? defaultSleep
  for (;;) {
    let waitMs = opts.intervalMs
    try {
      await opts.runCycle()
    } catch (err) {
      opts.onError?.(err)
      if (isConnectionError(err)) {
        waitMs = retryMs
        try {
          await opts.recover?.(err)
        } catch (recoverErr) {
          opts.onError?.(recoverErr)
        }
      }
    }
    if (opts.once) break
    await sleep(waitMs)
  }
}
