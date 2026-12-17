/**
 * Curator CLI: run the five strategies as Derive vaults through the Derive SDK.
 *
 *   pnpm curator market [--network testnet|mainnet]          public read-only market check
 *
 * See curator/README.md. Keys are read from the environment only (src/env.ts).
 */
import { pool } from '../../scripts/derive'
import { STRADDLE } from '../../src/domain/overlay'
import { OPTIONS } from '../../src/domain/trend'
import { completedCloses, dayKey } from '../../src/domain/vaultCycle'
import { network } from './env'
import { DeriveExchange } from './exchange/derive'

export function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : undefined
}

async function market(argv: string[]) {
  const net = network(arg(argv, 'network'))
  const ex = new DeriveExchange(net)
  const nowMs = Date.now()
  try {
    const ms = await pool(['BTC', 'ETH'], 2, (a) => ex.loadMarket(a, { perp: true, options: true, windows: [{ minDays: STRADDLE.minTenorDays, maxDays: OPTIONS.maxTenorDays }] }, nowMs))
    console.log(`Derive ${net} (${ex.client.network.httpUrl}), public data through the SDK:`)
    for (const m of ms) {
      const cl = completedCloses(m, nowMs)
      const expiries = [...new Set((m.chain ?? []).map((o) => o.expiry))].sort().map((e) => `${dayKey(e * 1000)} (${Math.round((e - nowMs / 1000) / 86_400)}d)`)
      console.log(
        `  ${m.asset}: index ${m.index.toFixed(2)} · ${cl.length} daily closes to ${cl.length ? dayKey(cl.at(-1)!.t) : '–'} · ` +
          `perp bid ${m.perp?.bid} / ask ${m.perp?.ask}, funding ${((m.perp?.fundingHourly ?? 0) * 24 * 365 * 100).toFixed(1)}%/yr · ` +
          `${m.chain?.length ?? 0} options ${STRADDLE.minTenorDays}–${OPTIONS.maxTenorDays} days out: ${expiries.join(', ') || 'none'}`,
      )
    }
  } finally {
    await ex.close()
  }
}

const argv = process.argv.slice(2)
const cmd = argv[0]
const commands: Record<string, (argv: string[]) => Promise<void>> = { market }
if (!cmd || !commands[cmd]) {
  console.error(`usage: pnpm curator <${Object.keys(commands).join(' | ')}> [options]`)
  process.exit(1)
}
await commands[cmd]!(argv.slice(1))
