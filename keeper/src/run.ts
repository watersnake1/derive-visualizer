/**
 * Keeper loop. Dry run only: it runs the strategy for each vault against live Derive data and keeps
 * a paper book and a decision journal, but sends no orders. That forward record is what the go-live
 * gate (≥ 8 weeks positive after costs) is judged on.
 *
 *   pnpm keeper                       # both vaults, every 5 minutes, plus the daily recorder
 *   pnpm keeper --once --vault PRIME  # one cycle
 *   pnpm keeper --root --vault PRIME --day 2026-12-15   # that day's DecisionLog root
 *   pnpm keeper --fills [--days 30]   # would resting at the model price have filled?
 *
 * Env: KEEPER_NAV (paper NAV per vault, default 10000), KEEPER_DATA_DIR, KEEPER_NO_RECORD=1 (skip the
 *      daily recorder), REGISTRY_ADDRESS + L1_RPC_URL (optional: check the on-chain params hash).
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dayKey } from '../../src/domain/history'
import { fillStats, runCycle, type AssetMarket, type Decision } from '../../src/domain/vaultCycle'
import { VAULTS, type VaultSpec } from '../../src/domain/vaults'
import { pool } from '../../scripts/derive'
import { run as recordHistory } from '../../scripts/historyJob'
import { configHash, vaultKey } from './config'
import { loadMarket } from './market'
import { checkRegistry } from './registry'
import { appendDecisions, DATA_DIR, dayRoot, journalPath, journalRecords, loadState, saveState } from './store'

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

if (argv.includes('--fills')) {
  const days = Number(arg(argv, 'days') ?? 30)
  const records: Decision[] = []
  for (const v of vaults)
    for (let i = 0; i < days; i++) records.push(...journalRecords(v.name, dayKey(Date.now() - i * 86_400_000)).map((l) => JSON.parse(l) as Decision))
  const rows = fillStats(records, (d) => `${d.vault} ${d.assets?.[0]} ${d.fill!.stage}`).sort((a, b) => a.key.localeCompare(b.key))
  if (!rows.length) console.log(`no resolved shadow orders in the last ${days} days`)
  for (const r of rows)
    console.log(`${r.key.padEnd(22)} ${String(r.filled).padStart(4)}/${String(r.orders).padEnd(4)} filled (${((100 * r.filled) / r.orders).toFixed(0)}%) · median wait ${r.medianWaitMin ?? '–'} min · spread saved $${r.savedUsd.toFixed(2)}`)
  process.exit(0)
}

const BASE_NAV = Number(process.env.KEEPER_NAV ?? 10_000)
const INTERVAL_MS = Number(arg(argv, 'interval') ?? 300) * 1000

/** Once per UTC day: refresh every history file (surface, flow, quote snapshot) on this host. */
async function dailyRecord(nowMs: number) {
  if (process.env.KEEPER_NO_RECORD) return
  const marker = join(DATA_DIR, 'recorder', `${dayKey(nowMs)}.done`)
  if (existsSync(marker)) return
  console.log(`recorder: refreshing history for ${dayKey(nowMs)}`)
  await recordHistory(['--days', '3'])
  mkdirSync(join(DATA_DIR, 'recorder'), { recursive: true })
  writeFileSync(marker, new Date().toISOString())
}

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
    if (d.kind === 'fill') console.log(`  fill  ${d.fill!.filled ? 'yes' : 'no '} ${d.fill!.stage} ${d.fill!.side} ${d.fill!.name} @ ${d.fill!.limit} (touch ${d.fill!.touch}, ${d.fill!.waitMin} min)`)
  }
}

for (;;) {
  try {
    await dailyRecord(Date.now())
  } catch (err) {
    console.error(`recorder failed: ${(err as Error).message}`)
  }
  for (const v of vaults) {
    try {
      await cycle(v)
    } catch (err) {
      console.error(`[${v.name}] cycle failed: ${(err as Error).stack ?? err}`)
    }
  }
  if (argv.includes('--once')) break
  await new Promise((r) => setTimeout(r, INTERVAL_MS))
}
