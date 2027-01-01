/**
 * Curator CLI: run the five trend strategies as Derive vaults through the Derive TypeScript SDK.
 *
 *   pnpm curator strategies                                  what each strategy does
 *   pnpm curator market   [--network testnet|mainnet]        public market check through the SDK
 *   pnpm curator create   --config <file> [--yes]            validate (and with --yes, create) a vault
 *   pnpm curator run      --vault <id|STRATEGY> [--once] [--interval 300] [--breaker-check 60] [--plan]
 *   pnpm curator run      --paper STRATEGY [--seed 100000] [--deposit N] [--withdraw SHARES] [--once]
 *   pnpm curator run      --subaccount <id> --strategy STRATEGY [--once] [--interval 300] [--plan]
 *   pnpm curator run      --paper STRATEGY --plain [--seed 200] [--once]
 *   pnpm curator status   --vault <id|STRATEGY>
 *
 * Testnet unless --network mainnet or DERIVE_NETWORK=mainnet. Keys come from the environment only
 * (src/env.ts); without them everything public still works and private calls refuse to run.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pool } from '../../scripts/derive'
import { STRADDLE } from '../../src/domain/overlay'
import { OPTIONS, parseSeries } from '../../src/domain/trend'
import { completedCloses, dayKey } from '../../src/domain/vaultCycle'
import { parseDeployConfig } from './deploy/config'
import { createVault, loadDeployments, resolveCreate, type Deployment } from './deploy/create'
import { BREAKER, checkBreaker, describeBreaker } from './engine/breaker'
import { runSubaccountCycle, runVaultCycle, splitPositions } from './engine/cycle'
import { deribitDvol } from './exchange/dvol'
import { credentials, fundingSubaccount, network } from './env'
import { DeriveExchange } from './exchange/derive'
import { newPaperBook, PaperExchange, type PaperBook } from './exchange/paper'
import type { Exchange } from './exchange/types'
import { runLoop } from './runLoop'
import { appendJournal, loadMemory, readJson, saveMemory, vaultDir, writeJson, type JournalEvent } from './state'
import { STRATEGIES, strategyById } from './strategies'
import type { Strategy } from './strategies/types'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

export function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 ? argv[i + 1] : undefined
}
const flag = (argv: string[], name: string) => argv.includes(`--${name}`)

/** Deribit daily closes since 2019 (public/data/trend), the history the overlay's flip strengths start from. */
function loadHistory(strategy: Strategy): Map<string, { t: number; c: number }[]> | undefined {
  if (!strategy.needs.history) return undefined
  return new Map(
    strategy.assets.map((a) => {
      const s = parseSeries(JSON.parse(readFileSync(join(REPO, 'public', 'data', 'trend', `${a}.json`), 'utf8')))
      return [a, s.dates.map((d, i) => ({ t: Date.parse(`${d}T00:00:00Z`), c: s.close[i]! }))]
    }),
  )
}

/** A vault by id, or by strategy name from the deployments recorded on this network. */
function findDeployment(spec: string | undefined, net: string): Deployment {
  if (!spec) throw new Error('--vault <id|STRATEGY> is required')
  const all = loadDeployments().filter((d) => d.network === net)
  const hit = /^\d+$/.test(spec) ? all.find((d) => d.vaultId === Number(spec)) : all.filter((d) => d.strategy === spec.toUpperCase())
  if (Array.isArray(hit)) {
    if (hit.length === 1) return hit[0]!
    throw new Error(hit.length ? `several ${spec} vaults on ${net}: pass the vault id (${hit.map((d) => d.vaultId).join(', ')})` : `no ${spec} vault recorded on ${net}: run \`pnpm curator create\` first, or pass --vault <id> --strategy <STRATEGY>`)
  }
  if (!hit) throw new Error(`vault ${spec} is not recorded on ${net}: add --strategy <STRATEGY> to run it anyway`)
  return hit
}

function print(events: JournalEvent[]) {
  const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ')
  const cyc = events.find((e) => e.kind === 'cycle')
  console.log(`${stamp} [${events[0]?.vault ?? '?'}] ${cyc?.reason ?? ''}`)
  for (const e of events) if (e.kind !== 'cycle') console.log(`  ${e.kind.padEnd(6)} ${e.asset ? `${e.asset} ` : ''}${e.reason}`)
}

// ── commands ──────────────────────────────────────────────────────────────────

async function strategies() {
  for (const s of Object.values(STRATEGIES)) {
    console.log(`${s.id}  (${s.label})\n  ${s.description}\n  trades ${s.assets.join(', ')} on the ${s.universe} universe · max exposure ${s.limits.maxExposureBps / 10_000}× NAV${s.limits.maxPremiumBps ? ` · premium up to ${s.limits.maxPremiumBps / 100}%` : ''}\n`)
  }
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

async function create(argv: string[]) {
  const path = arg(argv, 'config')
  if (!path) throw new Error('--config <file> is required (see curator/vaults/*.example.json)')
  const cfg = parseDeployConfig(JSON.parse(readFileSync(path, 'utf8')))
  const ex = new DeriveExchange(network(cfg.network), credentials())
  try {
    const r = await resolveCreate(ex, cfg, fundingSubaccount(cfg.fundingSubaccountId))
    console.log(`Vault to create on Derive ${cfg.network}:`)
    console.log(`  strategy        ${cfg.strategy} (${STRATEGIES[cfg.strategy].label})`)
    console.log(`  name            ${r.info.name}`)
    console.log(`  manager         ${r.manager.id} (${r.manager.marginType}, ${r.manager.universe} universe)`)
    console.log(`  deposit/payout  ${cfg.depositAsset} (${r.depositAssetAddress})`)
    console.log(`  seed            ${r.request.initialDeposit} ${cfg.depositAsset} from subaccount ${r.request.subaccountId ?? '(set DERIVE_FUNDING_SUBACCOUNT)'}`)
    console.log(`  share price     $${r.request.initialSharePriceUsd}`)
    console.log(`  fees            management ${cfg.managementFeeBps / 100}%/yr, performance ${cfg.performanceFeeBps / 100}% above the high-water mark (USD)`)
    console.log(`  slippage        ${cfg.maxSlippageBps} bps · cooldown ${cfg.cooldownSec}s · whitelist ${cfg.whitelistOnly ? 'on' : 'off'} · NAV cap ${r.info.mtmCap ?? 'none'}`)
    console.log(`  creation fee    up to $${r.request.maxFeeUsd} (Derive charges $500)`)
    if (!flag(argv, 'yes')) {
      console.log('\nNothing sent. Re-run with --yes to create it (signs with the curator keys from the environment).')
      return
    }
    const id = await createVault(ex, cfg, r)
    console.log(`\nCreated vault ${id} on ${cfg.network}. Start it with: pnpm curator run --vault ${id}`)
  } finally {
    await ex.close()
  }
}

async function run(argv: string[]) {
  const net = network(arg(argv, 'network'))
  const paperId = arg(argv, 'paper')
  const subArg = arg(argv, 'subaccount')
  const plain = flag(argv, 'plain') || subArg !== undefined
  if (plain && (arg(argv, 'deposit') || arg(argv, 'withdraw'))) throw new Error('--deposit and --withdraw are vault queue requests: a plain subaccount has no queue')
  if (subArg !== undefined && paperId) throw new Error('use either --subaccount <id> (live) or --paper STRATEGY --plain, not both')
  const creds = credentials()
  if (!paperId && !((creds.sessionKey && creds.ownerAddress) || creds.ownerKey)) throw new Error('live runs need a Derive signer: set DERIVE_SESSION_KEY and DERIVE_OWNER_ADDRESS on the host (or use --paper)')
  let ex: Exchange
  let strategy: Strategy
  let vaultId: number
  let key: string
  let depositAsset = 'USDC'
  let paperBook: PaperBook | undefined
  let paperPath: string | undefined
  const live = new DeriveExchange(net, paperId ? {} : credentials())
  if (paperId) {
    strategy = strategyById(paperId)
    vaultId = 0
    key = `paper-${net}-${plain ? 'plain-' : ''}${strategy.id}`
    paperPath = join(vaultDir(key), 'paper.json')
    paperBook = readJson<PaperBook>(paperPath) ?? newPaperBook(Number(arg(argv, 'seed') ?? 100_000))
    ex = new PaperExchange(paperBook, live)
  } else if (subArg !== undefined) {
    const s = arg(argv, 'strategy')
    if (!s) throw new Error('--strategy <STRATEGY> is required with --subaccount (see `pnpm curator strategies`)')
    strategy = strategyById(s)
    vaultId = Number(subArg)
    if (!Number.isInteger(vaultId) || vaultId <= 0) throw new Error('--subaccount <id> must be a subaccount id')
    depositAsset = arg(argv, 'deposit-asset') ?? 'USDC'
    key = `${net}-sub${vaultId}-${strategy.id}`
    ex = live
  } else {
    const d = arg(argv, 'strategy') ? undefined : findDeployment(arg(argv, 'vault'), net)
    strategy = strategyById(d?.strategy ?? arg(argv, 'strategy')!)
    vaultId = d?.vaultId ?? Number(arg(argv, 'vault'))
    if (!Number.isInteger(vaultId) || vaultId <= 0) throw new Error('--vault <id> is required')
    depositAsset = d?.depositAsset ?? arg(argv, 'deposit-asset') ?? 'USDC'
    key = `${net}-${vaultId}`
    ex = live
  }
  const history = loadHistory(strategy)
  const interval = Number(arg(argv, 'interval') ?? 300) * 1000
  const once = flag(argv, 'once')
  const trade = !flag(argv, 'plan')
  // the circuit breaker: checked at the start of every cycle and every --breaker-check seconds in between (0: cycles only)
  const breaker = { dvol: deribitDvol() }
  const checkMs = Number(arg(argv, 'breaker-check') ?? BREAKER.checkMs / 1000) * 1000
  const owns = plain ? (p: { instrument: string; amount: number; mark: number }) => splitPositions(strategy, [p]).owned.length > 0 : () => true
  let first = true
  try {
    await runLoop({
      once,
      intervalMs: interval,
      watch: {
        everyMs: checkMs,
        check: async () => {
          const memory = loadMemory(key)
          const b = await checkBreaker({ ex, accountId: vaultId, label: plain ? `sub-${vaultId}` : `vault-${vaultId}`, depositAssetName: depositAsset, owns, nowMs: Date.now(), trade, strategy, memory, dvol: breaker.dvol, quiet: true })
          if (!b.events.length) return
          const events: JournalEvent[] = b.events.map((e) => ({ at: Date.now(), vault: key, ...e }))
          saveMemory(key, b.memory)
          appendJournal(key, events)
          if (paperBook && paperPath) writeJson(paperPath, paperBook)
          print([...events, { at: Date.now(), vault: key, kind: 'cycle', reason: describeBreaker(b.memory.breaker, b.evaluation.detail) }])
        },
      },
      runCycle: async () => {
        const nowMs = Date.now()
        if (paperBook && first) {
          const dep = arg(argv, 'deposit')
          const wd = arg(argv, 'withdraw')
          if (dep) (ex as PaperExchange).requestDeposit('0xpaper-depositor', Number(dep), nowMs)
          if (wd) (ex as PaperExchange).requestWithdraw('0xpaper-holder', Number(wd), nowMs)
        }
        first = false
        const memory = loadMemory(key)
        const r = plain
          ? await runSubaccountCycle({ ex, strategy, subaccountId: vaultId, key, depositAssetName: depositAsset, memory, nowMs, history, trade, breaker })
          : await runVaultCycle({ ex, strategy, vaultId, key, depositAssetName: depositAsset, memory, nowMs, history, trade, breaker })
        saveMemory(key, r.memory)
        appendJournal(key, r.events)
        if (paperBook && paperPath) writeJson(paperPath, paperBook)
        print(r.events)
      },
      recover: async () => {
        console.error(`[${key}] connection lost: dropping the Derive socket and logging in again`)
        await live.recover()
      },
      onError: (err) => console.error(`[${key}] cycle failed: ${(err as Error).stack ?? err}`),
    })
  } finally {
    await live.close()
  }
}

async function status(argv: string[]) {
  const net = network(arg(argv, 'network'))
  const d = findDeployment(arg(argv, 'vault'), net)
  const creds = credentials()
  const ex = new DeriveExchange(net, creds)
  try {
    const v = await ex.vault(d.vaultId)
    console.log(`${d.name} · vault ${d.vaultId} on ${net} · ${d.strategy}`)
    console.log(`  NAV $${v.navUsd?.toFixed(2) ?? '?'} · ${v.totalShares} shares at $${v.sharePrice?.toFixed(6) ?? '?'} · fees ${v.managementFeeBps / 100}% / ${v.performanceFeeBps / 100}% · ${v.closed ? 'CLOSED' : 'open'}`)
    const m = loadMemory(`${net}-${d.vaultId}`)
    console.log(`  ${describeBreaker(m.breaker)}${m.breaker ? `: ${m.breaker.reason}` : ''}`)
    console.log(`  trend ${Object.entries(m.regimes).map(([a, r]) => `${a} ${r === 'bull' ? 'up' : 'down'}`).join(', ') || '–'} (close of ${m.signalDay ?? '–'})${m.straddles ? ` · straddles ${Object.values(m.straddles).map((s) => `${s.call}/${s.put}`).join(', ')}` : ''}`)
    if (!creds.sessionKey) {
      console.log('  (set DERIVE_SESSION_KEY and DERIVE_OWNER_ADDRESS to see positions and the queues)')
      return
    }
    const p = await ex.portfolio(d.vaultId, d.depositAsset)
    console.log(`  cash $${p.cash.toFixed(2)} · margin surplus $${p.marginHeadroomUsd.toFixed(2)} · ${p.positions.map((x) => `${x.amount} ${x.instrument}`).join(', ') || 'no positions'}`)
    const [dep, wd] = await Promise.all([ex.liveDeposits(d.vaultId), ex.liveWithdrawals(d.vaultId)])
    console.log(`  queue: ${dep.length} deposits (${dep.reduce((a, x) => a + (x.amount ?? 0), 0)} ${d.depositAsset}), ${wd.length} withdrawals (${wd.reduce((a, x) => a + (x.shares ?? 0), 0)} shares)`)
  } finally {
    await ex.close()
  }
}

const argv = process.argv.slice(2)
const commands: Record<string, (argv: string[]) => Promise<void>> = { strategies, market, create, run, status }
const cmd = argv[0]
if (!cmd || !commands[cmd]) {
  console.error(`usage: pnpm curator <${Object.keys(commands).join(' | ')}> [options]   (see curator/README.md)`)
  process.exit(1)
}
try {
  await commands[cmd]!(argv.slice(1))
} catch (err) {
  console.error((err as Error).message)
  process.exit(1)
}
