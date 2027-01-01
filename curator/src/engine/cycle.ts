import type { MarketRequest } from '../../../src/api/trendMarket'
import { STRADDLE } from '../../../src/domain/overlay'
import { parseOptionName } from '../../../src/domain/instrument'
import type { TrendMarket } from '../../../src/domain/vaultCycle'
import { isConnectionError } from '../exchange/connection'
import type { DvolFeed } from '../exchange/dvol'
import type { Exchange, Portfolio, QueueRequest } from '../exchange/types'
import type { JournalEvent } from '../state'
import type { Position, Strategy, StrategyMemory, StrategyOutput } from '../strategies/types'
import { checkBreaker, describeBreaker, haltMemory, type BreakerConfig } from './breaker'
import { EMERGENCY_EXECUTION, EXECUTION } from './orders'
import { tradeTo, type Log } from './trade'

export const QUEUE = {
  /** Share of the initial-margin surplus a withdrawal may use (the rest stays as a buffer). */
  headroomUse: 0.8,
  /** Warn once a queued withdrawal is this old: Derive requires processing within 14 days. */
  staleMs: 7 * 86_400_000,
}

/** The circuit breaker's feeds and settings. Without it a cycle does no checks (a halt already in memory still holds). */
export interface BreakerSetup {
  dvol?: DvolFeed
  cfg?: BreakerConfig
  sleep?: (ms: number) => Promise<void>
}

export interface CycleInput {
  ex: Exchange
  strategy: Strategy
  vaultId: number
  /** Journal key for the vault (e.g. testnet-86273). */
  key: string
  /** Currency name of the deposit asset, as Derive lists collaterals (e.g. USDC). */
  depositAssetName: string
  memory: StrategyMemory
  nowMs: number
  history?: Map<string, { t: number; c: number }[]>
  /** Settle the deposit/withdraw queues (default true). */
  settle?: boolean
  /** Place orders (default true); false plans them and journals what it would send. */
  trade?: boolean
  breaker?: BreakerSetup
}

export interface CycleResult {
  memory: StrategyMemory
  events: JournalEvent[]
  navUsd?: number
  sharePrice?: number
  shares?: number
}

/** What a strategy needs loaded for one asset. */
export function marketRequest(strategy: Strategy, memory: StrategyMemory, positions: { instrument: string }[]): MarketRequest {
  const held = [...Object.keys(memory.book?.amounts ?? {}), ...positions.map((p) => p.instrument)].map(parseOptionName).filter((o) => o !== null).map((o) => o.expiry)
  const req: MarketRequest = { perp: strategy.needs.perp, options: strategy.needs.options, heldExpiries: [...new Set(held)] }
  if (strategy.id === 'BULL_PERPS_STRADDLE') req.windows = [{ minDays: STRADDLE.minTenorDays, maxDays: STRADDLE.maxTenorDays }]
  return req
}

/** Every asset the strategy trades, or undefined (after logging why) if any failed to load. */
async function loadMarkets(ex: Exchange, strategy: Strategy, memory: StrategyMemory, positions: Position[], nowMs: number, log: Log): Promise<Map<string, TrendMarket> | undefined> {
  const req = marketRequest(strategy, memory, positions)
  const loaded = await Promise.all(
    strategy.assets.map((a) =>
      ex.loadMarket(a, req, nowMs).catch((err: Error) => {
        if (isConnectionError(err)) throw err
        log({ kind: 'warn', asset: a, reason: `market data failed: ${err.message}` })
        return undefined
      }),
    ),
  )
  const markets = new Map(loaded.filter((m): m is TrendMarket => !!m).map((m) => [m.asset, m]))
  if (markets.size < strategy.assets.length) {
    log({ kind: 'warn', reason: `${markets.size}/${strategy.assets.length} assets loaded: skipping this cycle rather than trade on half the data` })
    return undefined
  }
  return markets
}

/**
 * The breaker over a strategy run. While halted, or cleared but waiting for a close, the strategy still
 * runs (its trend keeps stepping at each close) but its targets are set aside for cash, at emergency
 * limits, and its book is emptied. At the first close after the halt clears, its targets stand again.
 */
function guard(out: StrategyOutput, shares: number, log: Log): { targets: Record<string, number>; memory: StrategyMemory; execution: typeof EXECUTION } {
  const b = out.memory.breaker
  // the close must have happened after the halt cleared (the close of day D is at D+1 00:00 UTC), even if a cycle read it late
  const reenter = !!b && b.status === 'resuming' && out.newDay && !!out.memory.signalDay && Date.parse(`${out.memory.signalDay}T00:00:00Z`) + 86_400_000 >= (b.clearedAt ?? 0)
  const notes = b && !reenter ? out.notes.filter((n) => n.kind !== 'target') : out.notes
  for (const n of notes) log({ kind: n.kind, asset: n.asset, reason: n.reason })
  if (!b) return { targets: out.targets, memory: out.memory, execution: EXECUTION }
  if (reenter) {
    const memory = { ...out.memory }
    delete memory.breaker
    log({ kind: 'breaker', reason: `re-armed: back to the strategy's targets at this close (halted since ${new Date(b.trippedAt).toISOString().slice(0, 16).replace('T', ' ')} UTC)` })
    return { targets: out.targets, memory, execution: EXECUTION }
  }
  log({ kind: 'skip', reason: `${describeBreaker(b)}: the strategy's targets are set aside, the book stays in cash` })
  return { targets: {}, memory: haltMemory(out.memory, shares), execution: EMERGENCY_EXECUTION }
}

const trendLine = (strategy: Strategy, memory: StrategyMemory) =>
  `trend ${strategy.assets.map((a) => `${a} ${memory.regimes[a] === 'bull' ? 'up' : memory.regimes[a] === 'bear' ? 'down' : '–'}`).join(', ')}`

/**
 * One curator cycle for one vault:
 *  1. read the vault row, the subaccount and the markets;
 *  2. mint queued deposits at Derive's share price (FIFO), first, since their cash can fund withdrawals;
 *  3. size the book for the shares left after queued withdrawals and run the strategy;
 *  4. trade to the targets with IOC limits, reductions first;
 *  5. burn queued withdrawals (FIFO) as far as the cash and margin allow; the rest wait for the next cycle.
 * Nothing is settled or traded while Derive cannot price the vault.
 */
export async function runVaultCycle(c: CycleInput): Promise<CycleResult> {
  const events: JournalEvent[] = []
  const log = (e: Omit<JournalEvent, 'at' | 'vault'>) => events.push({ at: c.nowMs, vault: c.key, ...e })
  const settle = c.settle ?? true
  const trade = c.trade ?? true

  let vault = await c.ex.vault(c.vaultId)
  if (vault.closed) {
    log({ kind: 'warn', reason: 'vault is closed: nothing to do' })
    return { memory: c.memory, events }
  }
  let memory = c.memory
  let breakerDetail: string | undefined
  if (c.breaker) {
    const b = await checkBreaker({ ex: c.ex, accountId: c.vaultId, label: `vault-${c.vaultId}`, depositAssetName: c.depositAssetName, owns: () => true, nowMs: c.nowMs, trade, strategy: c.strategy, memory, shares: vault.totalShares, dvol: c.breaker.dvol, cfg: c.breaker.cfg, sleep: c.breaker.sleep })
    for (const e of b.events) log(e)
    memory = b.memory
    breakerDetail = b.evaluation.detail
  }
  let portfolio = await c.ex.portfolio(c.vaultId, c.depositAssetName)
  const markets = await loadMarkets(c.ex, c.strategy, memory, portfolio.positions, c.nowMs, log)
  if (!markets) return { memory, events }
  // re-read after the market load: the paper exchange marks its book on load
  vault = await c.ex.vault(c.vaultId)
  if (vault.sharePrice === null || vault.navUsd === null) {
    log({ kind: 'warn', reason: 'Derive cannot price the vault right now (share price or NAV unset): no settlement or trading this cycle' })
    return { memory, events }
  }

  // ── deposits ──
  if (settle) {
    const deposits = await c.ex.liveDeposits(c.vaultId)
    let nav = vault.navUsd
    for (const d of deposits) {
      if (d.amount === undefined) {
        log({ kind: 'warn', reason: `deposit from ${d.wallet} could not be decoded: left in the queue`, data: { hash: d.hash } })
        continue
      }
      if (vault.mtmCapUsd !== null && nav + d.amount > vault.mtmCapUsd) {
        await c.ex.rejectDeposit(d, 'mtm cap')
        log({ kind: 'reject', reason: `deposit of ${d.amount} rejected: NAV would pass the $${vault.mtmCapUsd} cap`, data: { wallet: d.wallet, amount: d.amount } })
        continue
      }
      try {
        await c.ex.mint(c.vaultId, d, vault.sharePrice)
        nav += d.amount
        log({ kind: 'mint', reason: `deposit of ${d.amount} ${c.depositAssetName} → ${(d.amount / vault.sharePrice).toFixed(6)} shares at $${vault.sharePrice.toFixed(6)}`, data: { wallet: d.wallet, amount: d.amount, sharePrice: vault.sharePrice } })
      } catch (err) {
        if (isConnectionError(err)) throw err
        log({ kind: 'warn', reason: `mint failed: ${(err as Error).message}`, data: { wallet: d.wallet, hash: d.hash } })
      }
    }
    if (deposits.length) {
      vault = await c.ex.vault(c.vaultId)
      portfolio = await c.ex.portfolio(c.vaultId, c.depositAssetName)
    }
  }
  const price = vault.sharePrice ?? 0

  // ── withdrawals waiting: size the book for the shares that will remain ──
  const burns: QueueRequest[] = settle ? await c.ex.liveWithdrawals(c.vaultId) : []
  for (const b of burns) {
    if (b.shares === undefined) log({ kind: 'warn', reason: `withdrawal from ${b.wallet} could not be decoded: left in the queue`, data: { hash: b.hash } })
    if (c.nowMs - b.createdMs > QUEUE.staleMs)
      log({ kind: 'warn', reason: `withdrawal from ${b.wallet} has waited ${((c.nowMs - b.createdMs) / 86_400_000).toFixed(1)} days: Derive requires processing within 14`, data: { hash: b.hash } })
  }
  const burnShares = burns.reduce((a, b) => a + (b.shares ?? 0), 0)
  const shares = Math.max(0, vault.totalShares - burnShares)
  const navUsd = price * shares

  // ── strategy ──
  const out = c.strategy.run({ nowMs: c.nowMs, navUsd, shares, markets, positions: portfolio.positions, memory, history: c.history })
  const g = guard(out, shares, log)

  // ── trade ──
  await tradeTo({ ex: c.ex, accountId: c.vaultId, label: `vault-${c.vaultId}`, targets: g.targets, positions: portfolio.positions, markets, nowMs: c.nowMs, trade, log, execution: g.execution })

  // ── burns, FIFO, as far as cash and margin allow ──
  if (burns.length && trade) {
    vault = await c.ex.vault(c.vaultId)
    portfolio = await c.ex.portfolio(c.vaultId, c.depositAssetName)
    const px = vault.sharePrice
    let available = Math.min(portfolio.cash, QUEUE.headroomUse * portfolio.marginHeadroomUsd)
    for (const b of burns) {
      if (b.shares === undefined || px === null) continue
      const pay = b.shares * px
      if (pay > available) {
        log({ kind: 'skip', reason: `withdrawal of ${b.shares} shares ($${pay.toFixed(2)}) waits: $${Math.max(0, available).toFixed(2)} free after the unwind`, data: { wallet: b.wallet } })
        break
      }
      try {
        await c.ex.burn(c.vaultId, b, px)
        available -= pay
        log({ kind: 'burn', reason: `withdrawal of ${b.shares} shares → ${pay.toFixed(2)} ${c.depositAssetName} at $${px.toFixed(6)}`, data: { wallet: b.wallet, shares: b.shares, sharePrice: px } })
      } catch (err) {
        if (isConnectionError(err)) throw err
        log({ kind: 'warn', reason: `burn failed: ${(err as Error).message}`, data: { wallet: b.wallet, hash: b.hash } })
        break
      }
    }
  }

  vault = await c.ex.vault(c.vaultId)
  log({ kind: 'cycle', reason: `NAV $${(vault.navUsd ?? 0).toFixed(2)} · ${vault.totalShares.toFixed(4)} shares at $${(vault.sharePrice ?? 0).toFixed(6)} · ${trendLine(c.strategy, g.memory)}${out.newDay ? ' · new close' : ''}${c.breaker || g.memory.breaker ? ` · ${describeBreaker(g.memory.breaker, breakerDetail)}` : ''}` })
  return { memory: g.memory, events, navUsd: vault.navUsd ?? undefined, sharePrice: vault.sharePrice ?? undefined, shares: vault.totalShares }
}

export interface SubaccountCycleInput {
  ex: Exchange
  strategy: Strategy
  /** A plain Derive subaccount of the signer's account, dedicated to this strategy. */
  subaccountId: number
  /** Journal and memory key (e.g. testnet-sub123-BEAR_PERPS). */
  key: string
  /** Collateral the cash figure in the log is read from (e.g. USDC). */
  depositAssetName: string
  memory: StrategyMemory
  nowMs: number
  history?: Map<string, { t: number; c: number }[]>
  /** Place orders (default true); false plans them and journals what it would send. */
  trade?: boolean
  breaker?: BreakerSetup
}

/** Positions on the assets the strategy trades are its own; anything else in the subaccount is left alone. */
export function splitPositions(strategy: Strategy, positions: Position[]): { owned: Position[]; ignored: Position[] } {
  const mine = (p: Position) => strategy.assets.some((a) => p.instrument.startsWith(`${a}-`))
  return { owned: positions.filter(mine), ignored: positions.filter((p) => !mine(p)) }
}

/**
 * One cycle on a plain subaccount: no vault, no shares, no deposit or withdrawal queue. For testing a
 * strategy with real orders before (or without) creating a vault.
 *
 * The strategy sizes on the subaccount's whole mark-to-market value at each daily close and holds that
 * book until the next one (the share count is fixed at 1), so price moves and transfers in or out
 * between closes change nothing until the next close. Orders below Derive's minimum size are skipped
 * and logged, which at small balances can leave a leg unopened (0.01 BTC, 0.1 ETH on perps).
 */
export async function runSubaccountCycle(c: SubaccountCycleInput): Promise<CycleResult> {
  const events: JournalEvent[] = []
  const log: Log = (e) => events.push({ at: c.nowMs, vault: c.key, ...e })
  const trade = c.trade ?? true

  let memory = c.memory
  let breakerDetail: string | undefined
  if (c.breaker) {
    const owns = (p: Position) => splitPositions(c.strategy, [p]).owned.length > 0
    const b = await checkBreaker({ ex: c.ex, accountId: c.subaccountId, label: `sub-${c.subaccountId}`, depositAssetName: c.depositAssetName, owns, nowMs: c.nowMs, trade, strategy: c.strategy, memory, shares: 1, dvol: c.breaker.dvol, cfg: c.breaker.cfg, sleep: c.breaker.sleep })
    for (const e of b.events) log(e)
    memory = b.memory
    breakerDetail = b.evaluation.detail
  }
  let portfolio: Portfolio = await c.ex.portfolio(c.subaccountId, c.depositAssetName)
  const markets = await loadMarkets(c.ex, c.strategy, memory, splitPositions(c.strategy, portfolio.positions).owned, c.nowMs, log)
  if (!markets) return { memory, events }
  // re-read after the market load: the paper exchange marks its book on load
  portfolio = await c.ex.portfolio(c.subaccountId, c.depositAssetName)
  const { owned, ignored } = splitPositions(c.strategy, portfolio.positions)
  if (ignored.length) log({ kind: 'skip', reason: `left alone (not ${c.strategy.assets.join('/')}): ${ignored.map((p) => `${p.amount} ${p.instrument}`).join(', ')}` })
  const navUsd = portfolio.valueUsd
  if (!Number.isFinite(navUsd) || navUsd <= 0) {
    log({ kind: 'warn', reason: `subaccount ${c.subaccountId} has no value to trade ($${navUsd}): nothing to do` })
    return { memory, events }
  }

  const out = c.strategy.run({ nowMs: c.nowMs, navUsd, shares: 1, markets, positions: owned, memory, history: c.history })
  const g = guard(out, 1, log)
  await tradeTo({ ex: c.ex, accountId: c.subaccountId, label: `sub-${c.subaccountId}`, targets: g.targets, positions: owned, markets, nowMs: c.nowMs, trade, log, execution: g.execution })

  portfolio = await c.ex.portfolio(c.subaccountId, c.depositAssetName)
  const held = splitPositions(c.strategy, portfolio.positions).owned
  log({
    kind: 'cycle',
    reason: `subaccount ${c.subaccountId} · value $${portfolio.valueUsd.toFixed(2)} · cash $${portfolio.cash.toFixed(2)} · ${held.map((p) => `${p.amount} ${p.instrument}`).join(', ') || 'no positions'} · ${trendLine(c.strategy, g.memory)}${out.newDay ? ' · new close' : ''}${c.breaker || g.memory.breaker ? ` · ${describeBreaker(g.memory.breaker, breakerDetail)}` : ''}`,
  })
  return { memory: g.memory, events, navUsd: portfolio.valueUsd }
}
