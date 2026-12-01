import { z } from 'zod'

const BASE = '/api/derive'

export class DeriveError extends Error {
  constructor(
    readonly method: string,
    message: string,
  ) {
    super(`${method}: ${message}`)
  }
}

const envelopeSchema = z.union([
  z.object({ result: z.unknown() }),
  z.object({ error: z.object({ code: z.number(), message: z.string(), data: z.unknown().optional() }) }),
])

export async function rpc<S extends z.ZodType>(
  method: string,
  params: Record<string, unknown>,
  schema: S,
  signal?: AbortSignal,
): Promise<z.output<S>> {
  const res = await fetch(`${BASE}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
    signal,
  })
  if (!res.ok) throw new DeriveError(method, `HTTP ${res.status}`)

  const envelope = envelopeSchema.parse(await res.json())
  if ('error' in envelope) {
    const { message, data } = envelope.error
    throw new DeriveError(method, data ? `${message} (${String(data)})` : message)
  }
  const parsed = schema.safeParse(envelope.result)
  if (!parsed.success) throw new DeriveError(method, `unexpected response shape: ${parsed.error.message}`)
  return parsed.data
}
