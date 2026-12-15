/**
 * Keeper loop. Dry run only: it runs the strategy for each vault against live Derive data and keeps
 * a paper book and a decision journal, but sends no orders. That forward record is what the go-live
 * gate (≥ 8 weeks positive after costs) is judged on.
 *
 *   pnpm keeper                       # both vaults, every 5 minutes
 *   pnpm keeper --once --vault PRIME  # one cycle
 *   pnpm keeper --root --vault PRIME --day 2026-12-15   # that day's DecisionLog root
 *
 * Env: KEEPER_NAV (paper NAV per vault, default 10000), KEEPER_DATA_DIR,
 *      REGISTRY_ADDRESS + L1_RPC_URL (optional: check the on-chain params hash each cycle).
 */
import { dayKey } from '../../src/domain/history'
import { pool } from '../../scripts/derive'
import { configHash, vaultKey } from './config'
import { runCycle, type Decision } from './cycle'
import { loadMarket, type AssetMarket } from './market'
import { checkRegistry } from './registry'
import { appendDecisions, dayRoot, journalPath, journalRecords, loadState, saveState } from './store'
import { VAULTS, type VaultSpec } from './vaults'

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : undefined
}

const argv = process.argv.slice(2)
const vaultArg = (arg(argv, 'vault') ?? 'all').toUpperCase()
const vaults: VaultSpec[] = vaultArg === 'ALL' ? Object.values(VAULTS) : [VAULTS[vaultArg as VaultSpec['name']]].filter(Boolean)
if (!vaults.length) throw new Error(`unknown vault ${vaultArg}: use PRIME, RWA or all`)

if (argv.includes('--live')) {
  console.error(
    'live execution is not implemented. Sending orders needs Derive order signing with the vault session key,\n' +
      'and real capital is gated on the checks in contracts/README.md (testnet run, 8+ weeks of positive\n' +
      'forward results, an external review). Run without --live for the dry run.',
  )
  process.exit(1)
}

if (argv.includes('--root')) {
  const day = arg(argv, 'day') ?? dayKey(Date.now())
  for (const v of vaults) {
    const n = journalRecords(v.name, day).length
    console.log(`${v.name} ${day}: ${n} records, root ${dayRoot(v.name, day) ?? '(none)'}\n  vaultKey ${vaultKey(v.name)}\n  file ${journalPath(v.name, day)}`)
  }
  process.exit(0)
}

const BASE_NAV = Number(process.env.KEEPER_NAV ?? 10_000)
const INTERVAL_MS = Number(arg(argv, 'interval') ?? 300) * 1000

async function cycle(v: VaultSpec) {
  const nowMs = Date.now()
  const hash = configHash(v)
  const reg = await checkRegistry(vaultKey(v.name), hash)
  if (reg.configured && !reg.ok && !reg.halted) {
    // Wrong hash or unreadable registry: do nothing at all, not even exits, and say why.
    console.error(`[${v.name}] registry check failed: ${reg.error ?? `on-chain hash ${reg.onchainHash} ≠ local ${hash}`}`)
    return
  }

  const loaded = await pool([...v.assets], 2, async (a) => {
    try {
      return await loadMarket(a, nowMs)
    } catch (err) {
      console.error(`[${v.name}] ${a}: ${(err as Error).message}`)
      return undefined
    }
  })
  const markets = new Map(loaded.filter((m): m is AssetMarket => !!m).map((m) => [m.asset, m]))

  const state = loadState(v.name)
  const realized = state.book.positions.reduce((s, p) => s + (p.realized ?? 0), 0)
  const out = runCycle({ vault: v, nowMs, nav: BASE_NAV + realized, markets, state, halted: reg.configured && reg.halted === true })
  saveState(v.name, out.state)
  appendDecisions(out.decisions)
  report(v, out.decisions, hash, reg.configured)
}

function report(v: VaultSpec, decisions: Decision[], hash: string, registry: boolean) {
  const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ')
  const summary = decisions.find((d) => d.kind === 'cycle')?.reason
  console.log(`${stamp} [${v.name}] dry run · ${summary} · config ${hash.slice(0, 10)}${registry ? ' (registry ok)' : ''}`)
  for (const d of decisions) {
    if (d.kind === 'open') console.log(`  OPEN  ${d.id}  ${d.ticket?.legs.map((l) => `${l.side} ${l.amount} ${l.name} @ ${l.limitPrice}`).join(', ')}`)
    if (d.kind === 'close') console.log(`  CLOSE ${d.id}  ${d.reason}  P&L ${d.pnl?.toFixed(2)}`)
    if (d.kind === 'skip') console.log(`  skip  ${d.id}  ${d.reason}`)
  }
}

async function loop() {
  for (;;) {
    for (const v of vaults) {
      try {
        await cycle(v)
      } catch (err) {
        console.error(`[${v.name}] cycle failed: ${(err as Error).stack ?? err}`)
      }
    }
    if (argv.includes('--once')) return
    await new Promise((r) => setTimeout(r, INTERVAL_MS))
  }
}

await loop()
