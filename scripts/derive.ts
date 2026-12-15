/** Minimal Node client for Derive's public API, used by the history scripts. */
import type { z } from 'zod'

const BASE = 'https://api.derive.xyz/v3/public/'
// Derive's edge rejects requests without a browser-like or descriptive user agent.
const HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json',
  'user-agent': 'derive-surface-history/1.0 (+https://github.com/watersnake1/derive-visualizer)',
}

export async function call<S extends z.ZodType>(method: string, params: Record<string, unknown>, schema: S, tries = 4): Promise<z.output<S>> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(BASE + method, { method: 'POST', headers: HEADERS, body: JSON.stringify(params) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = (await res.json()) as { result?: unknown; error?: { message: string; data?: unknown } }
      if (body.error) throw new Error(`${body.error.message}${body.error.data ? ` (${String(body.error.data)})` : ''}`)
      return schema.parse(body.result)
    } catch (err) {
      if (attempt >= tries) throw new Error(`${method}: ${(err as Error).message}`)
      await new Promise((r) => setTimeout(r, 800 * attempt))
    }
  }
}

/** Run `fn` over `items` with at most `n` in flight, preserving order. */
export async function pool<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i]!)
      }
    }),
  )
  return out
}
