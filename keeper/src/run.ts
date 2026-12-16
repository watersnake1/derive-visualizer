/**
 * Keeper loop. Dry run only: it runs each vault's trend strategy against live Derive data and keeps
 * a paper book and a decision journal, but sends no orders. That forward record is what the go-live
 * gate is judged on.
 *
 *   pnpm keeper                              # both vaults, every 5 minutes
 *   pnpm keeper --once --vault TREND_PERPS   # one cycle
 *   pnpm keeper --root --vault TREND_PERPS --day 2026-12-16   # that day's DecisionLog root
 *
 * Every cycle marks the paper book; trades happen once a day, after the 00:00 UTC close.
 *
 * Env: KEEPER_NAV (starting paper NAV per vault, default 10000), KEEPER_DATA_DIR,
 *      REGISTRY_ADDRESS + L1_RPC_URL (optional: check the on-chain params hash).
 */
import { pool } from '../../scripts/derive'
import { dayKey, runCycle, type Decision, type TrendMarket } from '../../src/domain/vaultCycle'
import { VAULTS, type VaultSpec } from '../../src/domain/vaults'
import { configHash, vaultKey } from './config'
import { loadMarket } from './market'
import { checkRegistry } from './registry'
import { appendDecisions, dayRoot, journalPath, journalRecords, loadState, saveState } from './store'

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : undefined
}

const argv = process.argv.slice(2)
const vaultArg = (arg(argv, 'vault') ?? 'all').toUpperCase()
const vaults: VaultSpec[] = vaultArg === 'ALL' ? Object.values(VAULTS) : [VAULTS[vaultArg as VaultSpec['name']]].filter(Boolean)
if (!vaults.length) throw new Error(`unknown vault ${vaultArg}: use ${Object.keys(VAULTS).join(', ')} or all`)

if (argv.includes('--live')) {
  console.error(
    'live execution is not implemented. Sending orders needs Derive order signing with the vault session key,\n' +
      'and real capital is gated on the checks in contracts/README.md (testnet run, a positive forward record,\n' +
      'an external review). Run without --live for the dry run.',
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

const START_NAV = Number(process.env.KEEPER_NAV ?? 10_000)
const INTERVAL_MS = Number(arg(argv, 'interval') ?? 300) * 1000

async function cycle(v: VaultSpec) {
  const nowMs = Date.now()
  const hash = configHash(v)
  const reg = await checkRegistry(vaultKey(v.name), hash)
  if (reg.configured && !reg.ok && !reg.halted) {
    // Wrong hash or unreadable registry: do nothing at all, not even marking, and say why.
    console.error(`[${v.name}] registry check failed: ${reg.error ?? `on-chain hash ${reg.onchainHash} ≠ local ${hash}`}`)
    return
  }
  const state = loadState(v.name, START_NAV)
  const loaded = await pool([...v.assets], 2, async (a) => {
    try {
      return await loadMarket(v, a, state, nowMs)
    } catch (err) {
      console.error(`[${v.name}] ${a}: ${(err as Error).message}`)
      return undefined
    }
  })
  const markets = new Map(loaded.filter((m): m is TrendMarket => !!m).map((m) => [m.asset, m]))
  if (markets.size < v.assets.length) {
    // The signal and the target need every asset: skip the cycle rather than trade on half the data.
    console.error(`[${v.name}] ${markets.size}/${v.assets.length} assets loaded: skipping this cycle`)
    return
  }
  const out = runCycle({ vault: v, nowMs, markets, state, halted: reg.configured && reg.halted === true })
  saveState(v.name, out.state)
  appendDecisions(out.decisions)
  report(v, out.decisions, hash, reg.configured)
}

function report(v: VaultSpec, decisions: Decision[], hash: string, registry: boolean) {
  const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ')
  const summary = decisions.find((d) => d.kind === 'cycle')?.reason
  console.log(`${stamp} [${v.name}] dry run · ${summary} · config ${hash.slice(0, 10)}${registry ? ' (registry ok)' : ''}`)
  for (const d of decisions) {
    if (d.kind === 'signal') console.log(`  signal ${d.asset} ${d.reason}`)
    if (d.kind === 'trade') console.log(`  TRADE  ${d.asset} ${d.trade!.side} ${d.trade!.amount} ${d.trade!.instrument} @ ${d.trade!.price} (fee ${d.trade!.fee.toFixed(2)}) · ${d.reason}`)
    if (d.kind === 'settle') console.log(`  settle ${d.asset} ${d.reason}`)
    if (d.kind === 'skip') console.log(`  skip   ${d.asset} ${d.reason}`)
  }
}

for (;;) {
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
