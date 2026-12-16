/**
 * Watchdog loop: polls Derive for each vault subaccount and runs the checks in checks.ts.
 * Alert-only by default; with --arm, the first critical finding revokes the keeper key and halts
 * the vault using the guardian key, once (state records that it tripped).
 *
 *   pnpm watchdog                                   # vaults from the registry (or <VAULT>_SUBACCOUNT, e.g. BEAR_PERPS_SUBACCOUNT)
 *   pnpm watchdog --once --subaccount 123 --vault BULL_PERPS   # watch any subaccount as that vault, alert only
 *   pnpm watchdog --arm                             # trip on critical findings
 *
 * Env: REGISTRY_ADDRESS + L1_RPC_URL (targets from the registry), <VAULT>_SUBACCOUNT for each of
 *      BULL_PERPS, BULL_OPTIONS, BEAR_PERPS, BEAR_OPTIONS (fallback), WATCHDOG_DATA_DIR; to arm: GUARDIAN_PRIVATE_KEY,
 *      CONTROLLER_ADDRESS, KEEPER_KEY_ADDRESS.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { marginWatchSchema, tradesPageSchema, type Trade } from '../../src/api/schemas'
import { call } from '../../scripts/derive'
import { VAULTS, type VaultSpec } from '../../src/domain/vaults'
import { guardian, registryTarget, type VaultTarget } from './chain'
import { evaluate, type NavPoint } from './checks'

const argv = process.argv.slice(2)
const arg = (name: string) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : undefined
}
const armed = argv.includes('--arm')
const INTERVAL_MS = Number(arg('interval') ?? 60) * 1000
const DATA_DIR = process.env.WATCHDOG_DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'data')

interface WatchState {
  navHistory: NavPoint[]
  lastFillMs: number
  trippedAt?: number
}

const statePath = (name: string) => join(DATA_DIR, `${name}.json`)
function loadState(name: string, nowMs: number): WatchState {
  const p = statePath(name)
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as WatchState) : { navHistory: [], lastFillMs: nowMs - 3_600_000 }
}
function saveState(name: string, s: WatchState) {
  mkdirSync(DATA_DIR, { recursive: true })
  writeFileSync(`${statePath(name)}.tmp`, JSON.stringify(s))
  renameSync(`${statePath(name)}.tmp`, statePath(name))
}

async function targets(): Promise<VaultTarget[]> {
  const fromSpec = (v: VaultSpec, subaccountId: number, source: VaultTarget['source']): VaultTarget => ({ name: v.name, subaccountId, strategy: v.strategy, side: v.side, assets: [...v.assets], maxExposureBps: v.maxExposureBps, source })
  const sub = arg('subaccount')
  if (sub) {
    const v = VAULTS[(arg('vault') ?? '').toUpperCase() as VaultSpec['name']]
    if (!v) throw new Error(`--subaccount needs --vault ${Object.keys(VAULTS).join(' | ')}`)
    return [{ ...fromSpec(v, Number(sub), 'cli'), name: `SUB${sub}` }]
  }
  const out: VaultTarget[] = []
  for (const v of Object.values(VAULTS)) {
    const fromRegistry = await registryTarget(v.name)
    if (fromRegistry) out.push(fromRegistry)
    else if (process.env[`${v.name}_SUBACCOUNT`]) out.push(fromSpec(v, Number(process.env[`${v.name}_SUBACCOUNT`]), 'env'))
  }
  return out
}

async function fillsSince(subaccountId: number, fromMs: number, toMs: number): Promise<Trade[]> {
  const out: Trade[] = []
  for (let page = 1, pages = 1; page <= Math.min(pages, 10); page++) {
    const res = await call('get_trade_history', { subaccount_id: subaccountId, from_timestamp: fromMs, to_timestamp: toMs, page, page_size: 1000 }, tradesPageSchema)
    out.push(...res.trades)
    pages = res.pagination.num_pages
  }
  return out
}

async function poll(t: VaultTarget) {
  const nowMs = Date.now()
  const state = loadState(t.name, nowMs)
  const [margin, fills] = await Promise.all([
    call('margin_watch', { subaccount_id: t.subaccountId }, marginWatchSchema),
    fillsSince(t.subaccountId, state.lastFillMs, nowMs),
  ])
  const { findings, navHistory } = evaluate({ nowMs, strategy: t.strategy, side: t.side, assets: t.assets, maxExposureBps: t.maxExposureBps, margin, fills, navHistory: state.navHistory })
  const next: WatchState = { ...state, navHistory, lastFillMs: nowMs }
  const stamp = new Date(nowMs).toISOString().slice(0, 19).replace('T', ' ')
  console.log(`${stamp} [${t.name}] ${t.strategy} ${t.side} · subaccount ${t.subaccountId} (${t.source}) value ${margin.subaccount_value.toFixed(2)} · ${margin.positions.length} positions · ${fills.length} new fills · ${findings.length ? `${findings.length} CRITICAL` : 'ok'}`)
  for (const f of findings) console.log(`  CRITICAL ${f.check}: ${f.detail}`)

  if (findings.length && armed && state.trippedAt === undefined) {
    const g = guardian()
    if (typeof g === 'string') console.error(`  cannot trip: ${g}`)
    else {
      const sent = await g.revokeAndHalt(t.name)
      next.trippedAt = nowMs
      for (const s of sent) console.log(`  TRIPPED ${s}`)
    }
  } else if (findings.length && !armed) console.log('  (alert only: run with --arm to revoke and halt)')
  saveState(t.name, next)
}

const list = await targets()
if (!list.length) {
  console.error('no vaults to watch: set REGISTRY_ADDRESS + L1_RPC_URL, <VAULT>_SUBACCOUNT (e.g. BULL_PERPS_SUBACCOUNT), or pass --subaccount and --vault')
  process.exit(1)
}
if (armed) {
  const g = guardian()
  if (typeof g === 'string') {
    console.error(`--arm needs the guardian setup: ${g}`)
    process.exit(1)
  }
}
for (;;) {
  for (const t of list) {
    try {
      await poll(t)
    } catch (err) {
      console.error(`[${t.name}] poll failed: ${(err as Error).message}`)
    }
  }
  if (argv.includes('--once')) break
  await new Promise((r) => setTimeout(r, INTERVAL_MS))
}
