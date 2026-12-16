import { orderFee, PERP_TAKER_RATE } from './fees'
import { intrinsic } from './black76'
import { activeRegime, optionQty, optionType, perpTarget, pickOption, regimeAt, regimeFor, SIGNAL, signalDetail, trendState, type Regime } from './trend'
import type { OptionPoint } from './types'
import type { VaultSpec } from './vaults'

/**
 * One vault cycle as a pure function: market data and the paper book in, decisions and the next
 * book out. The keeper runs it every few minutes; the strategy tab runs it once on an empty book to
 * show what a freshly funded vault would buy.
 *
 * Every cycle marks the book (perp P&L, funding, call marks) and settles expired calls. Once per UTC
 * day, after a new daily close, it re-reads the trend and trades to the target, as the backtest does
 * at each close. Fills are at the touch (ask to buy, bid to sell) plus Derive fees.
 */

export const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export interface PerpQuote {
  name: string
  mark: number
  bid: number
  ask: number
  /** Funding rate per hour, as a fraction of notional (positive = longs pay). */
  fundingHourly: number
  step: number
  min: number
}

export interface AmountSpec {
  step: number
  min: number
}

export interface TrendMarket {
  asset: string
  /** Daily index closes, oldest first; `t` is the candle's start (ms). Today's partial candle is ignored. */
  closes: { t: number; c: number }[]
  index: number
  perp?: PerpQuote
  chain?: OptionPoint[]
  /** Option amount step and minimum, by instrument name. */
  specs?: Map<string, AmountSpec>
}

export interface PerpPosition {
  name: string
  /** Contracts, signed. */
  size: number
  /** Mark the P&L was last booked at. */
  mark: number
}

export interface OptionPosition {
  name: string
  type: 'C' | 'P'
  qty: number
  strike: number
  /** Unix seconds. */
  expiry: number
  /** Premium and fees paid, USD. */
  paid: number
  mark: number
}

export interface KeeperState {
  version: 3
  /** Paper USDC: starting NAV, plus every P&L, fee, premium and funding payment. */
  cash: number
  perps: Record<string, PerpPosition>
  /** Long calls (bull vault) or long puts (bear vault), by asset. */
  options: Record<string, OptionPosition>
  regimes: Record<string, Regime>
  /** UTC day of the close the signal last used. */
  signalDay?: string
  /** When funding was last accrued (ms). */
  fundingAt?: number
  /** Options: assets whose buy found no suitable call; retried every cycle until it goes through. */
  pendingBuy?: string[]
  /** NAV after each daily signal. */
  equity: { d: string; nav: number }[]
}

export const emptyState = (nav: number): KeeperState => ({ version: 3, cash: nav, perps: {}, options: {}, regimes: {}, equity: [] })

export type DecisionKind = 'signal' | 'trade' | 'settle' | 'skip' | 'cycle'

export interface Decision {
  kind: DecisionKind
  vault: string
  at: number
  asset?: string
  reason: string
  regime?: Regime
  trade?: { instrument: string; side: 'buy' | 'sell'; amount: number; price: number; fee: number }
  nav?: number
}

export interface Holding {
  asset: string
  instrument: string
  amount: number
  /** Perps: notional; calls: market value (USD). */
  valueUsd: number
  /** Options: premium and fees paid. */
  paidUsd?: number
  /** Notional ÷ NAV, signed (perp notional, or the options' underlying notional). */
  exposure: number
}

export interface CycleInput {
  vault: VaultSpec
  nowMs: number
  markets: Map<string, TrendMarket>
  state: KeeperState
  /** True when the registry halted the vault: the book may shrink, nothing new opens. */
  halted?: boolean
}

export interface CycleOutput {
  state: KeeperState
  decisions: Decision[]
  nav: number
  holdings: Holding[]
}

const towardZero = (x: number, step: number) => (step > 0 ? Math.trunc(round(x / step, 6)) * step : x)
const round = (x: number, digits = 8) => Number(x.toFixed(digits))
const pct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`

/** Completed daily closes (candles that started before today, UTC). */
export const completedCloses = (m: TrendMarket, nowMs: number) => m.closes.filter((x) => x.t < Date.parse(dayKey(nowMs)))

export function runCycle({ vault, nowMs, markets, state, halted = false }: CycleInput): CycleOutput {
  const s: KeeperState = structuredClone(state)
  const decisions: Decision[] = []
  const log = (d: Omit<Decision, 'vault' | 'at'>) => decisions.push({ vault: vault.name, at: nowMs, ...d })
  const nowSec = nowMs / 1000
  const nav = () => s.cash + Object.values(s.options).reduce((a, c) => a + c.qty * c.mark, 0)

  // ── 1. mark the book: perp P&L and funding, call marks, expiries ─────────────
  for (const [a, p] of Object.entries(s.perps)) {
    const q = markets.get(a)?.perp
    if (!q) continue
    s.cash += p.size * (q.mark - p.mark)
    if (s.fundingAt !== undefined) s.cash -= p.size * q.mark * q.fundingHourly * ((nowMs - s.fundingAt) / 3_600_000)
    p.mark = q.mark
  }
  s.fundingAt = nowMs
  const settled = new Set<string>()
  for (const [a, c] of Object.entries(s.options)) {
    const m = markets.get(a)
    if (!m) continue
    if (nowSec >= c.expiry) {
      // Derive cash-settles at expiry; the index at the first cycle after it stands in for the settlement price.
      const payoff = c.qty * intrinsic(c.type, m.index, c.strike)
      s.cash += payoff
      delete s.options[a]
      settled.add(a)
      log({ kind: 'settle', asset: a, reason: `${c.name} expired ${payoff > 0 ? `in the money: paid $${payoff.toFixed(2)}` : 'worthless'} (index ${m.index.toFixed(2)}, cost $${c.paid.toFixed(2)})` })
    } else {
      const q = m.chain?.find((o) => o.name === c.name)
      if (q && q.mark > 0) c.mark = q.mark
    }
  }

  // ── 2. the signal, once per new daily close ───────────────────────────────
  const closeDays = vault.assets.map((a) => {
    const m = markets.get(a)
    const cl = m ? completedCloses(m, nowMs) : []
    return cl.length ? dayKey(cl.at(-1)!.t) : undefined
  })
  const closeDay = closeDays.every((d) => d !== undefined) ? [...(closeDays as string[])].sort()[0] : undefined
  const newDay = closeDay !== undefined && closeDay !== s.signalDay
  if (newDay) {
    for (const a of vault.assets) {
      const closes = completedCloses(markets.get(a)!, nowMs).map((x) => x.c)
      const prev = s.regimes[a]
      const r = prev ? regimeFor(trendState(closes.slice(-(SIGNAL.slowDays + 1))), prev) : regimeAt(closes)
      if (!r) continue
      s.regimes[a] = r
      const d = signalDetail(closes)
      log({
        kind: 'signal',
        asset: a,
        regime: r,
        reason: `${r === prev ? 'still' : prev ? 'turns' : 'starts'} ${r === 'bull' ? 'up' : 'down'}: ${SIGNAL.fastDays}-day return ${d ? pct(d.fastReturn) : '–'}, close ${d ? pct(d.vsSma) : '–'} vs its ${SIGNAL.slowDays}-day average (close of ${closeDay})`,
      })
    }
    s.signalDay = closeDay
  }

  // ── 3. trade to the target ────────────────────────────────────────────────
  const navNow = nav()
  for (const a of vault.assets) {
    const m = markets.get(a)
    const regime = s.regimes[a]
    if (!m || !regime) continue
    const w = vault.weights[a] ?? 0

    if (vault.strategy === 'perps') {
      if (!newDay) continue
      const q = m.perp
      if (!q) {
        log({ kind: 'skip', asset: a, reason: 'no perp quote: holding' })
        continue
      }
      const cur = s.perps[a]?.size ?? 0
      let target = towardZero(perpTarget(regime, navNow, w, m.index, vault.side), q.step)
      if (halted && Math.abs(target) > Math.abs(cur)) target = cur
      const diff = round(target - cur)
      if (Math.abs(diff) < q.min) continue
      const side = diff > 0 ? 'buy' : 'sell'
      const price = side === 'buy' ? q.ask : q.bid
      if (!(price > 0)) {
        log({ kind: 'skip', asset: a, reason: `no ${side === 'buy' ? 'ask' : 'bid'} on ${q.name}: holding` })
        continue
      }
      const fee = PERP_TAKER_RATE * Math.abs(diff) * price
      s.cash -= Math.abs(diff) * Math.abs(price - q.mark) + fee
      if (round(target) === 0) delete s.perps[a]
      else s.perps[a] = { name: q.name, size: round(target), mark: q.mark }
      log({
        kind: 'trade',
        asset: a,
        regime,
        reason:
          target !== 0
            ? `trend ${regime === 'bull' ? 'up' : 'down'}: ${target > 0 ? 'long' : 'short'} ${(Math.abs(target * m.index) / (navNow * w)).toFixed(2)}× its half of NAV (${(Math.abs(target * m.index) / navNow).toFixed(2)}× of NAV)`
            : `trend ${regime === 'bull' ? 'up' : 'down'}: flat`,
        trade: { instrument: q.name, side, amount: Math.abs(diff), price, fee },
      })
      continue
    }

    // options: buy calls (bull vault) or puts (bear vault) while the trend is the vault's way, sell when it turns
    const type = optionType(vault.side)
    const kind = type === 'C' ? 'calls' : 'puts'
    const on = regime === activeRegime(vault.side)
    const way = regime === 'bull' ? 'up' : 'down'
    const held = s.options[a]
    if (held && !on && newDay) {
      const q = m.chain?.find((o) => o.name === held.name)
      if (!q || !(q.bid > 0)) {
        log({ kind: 'skip', asset: a, reason: `trend ${way} but no bid on ${held.name}: holding` })
        continue
      }
      const fee = orderFee(m.index, q.bid, held.qty)
      s.cash += held.qty * q.bid - fee
      delete s.options[a]
      log({ kind: 'trade', asset: a, regime, reason: `trend ${way}: sell the ${kind}`, trade: { instrument: held.name, side: 'sell', amount: held.qty, price: q.bid, fee } })
    }
    if (!held && on && (newDay || settled.has(a) || s.pendingBuy?.includes(a))) {
      if (halted) {
        log({ kind: 'skip', asset: a, reason: `trend ${way} but the vault is halted in the registry: not buying` })
        continue
      }
      const pick = m.chain ? pickOption(m.chain, nowSec, type) : undefined
      if (!pick) {
        log({ kind: 'skip', asset: a, reason: `trend ${way} but no listed ${kind.slice(0, -1)} fits (45–75 days, at the money): retrying next cycle` })
        s.pendingBuy = [...new Set([...(s.pendingBuy ?? []), a])]
        continue
      }
      const spec = m.specs?.get(pick.name) ?? { step: 0, min: 0 }
      let qty = towardZero(optionQty(navNow, w, m.index), spec.step)
      const cap = (vault.maxPremiumBps / 10_000) * navNow * w
      if (qty * pick.ask > cap) qty = towardZero(cap / pick.ask, spec.step)
      if (qty <= 0 || qty < spec.min) {
        log({ kind: 'skip', asset: a, reason: `trend ${way} but ${pick.name} size ${qty} is below the minimum ${spec.min}` })
        continue
      }
      const fee = orderFee(m.index, pick.ask, qty)
      s.cash -= qty * pick.ask + fee
      s.options[a] = { name: pick.name, type, qty: round(qty), strike: pick.strike, expiry: pick.expiry, paid: qty * pick.ask + fee, mark: pick.mark }
      s.pendingBuy = s.pendingBuy?.filter((x) => x !== a)
      log({
        kind: 'trade',
        asset: a,
        regime,
        reason: `trend ${way}: ${kind} on ${((qty * m.index) / (navNow * w)).toFixed(2)}× its half of NAV, strike ${pick.strike} (index ${m.index.toFixed(0)}), ${Math.round((pick.expiry - nowSec) / 86_400)} days, premium ${(((qty * pick.ask + fee) / navNow) * 100).toFixed(1)}% of NAV`,
        trade: { instrument: pick.name, side: 'buy', amount: round(qty), price: pick.ask, fee },
      })
    }
  }
  if (s.pendingBuy && !s.pendingBuy.length) delete s.pendingBuy

  // ── 4. record ─────────────────────────────────────────────────────────────
  const navEnd = nav()
  if (newDay && closeDay) s.equity = [...s.equity.filter((e) => e.d !== closeDay), { d: closeDay, nav: round(navEnd, 2) }].slice(-3650)
  const holdings: Holding[] = [
    ...Object.entries(s.perps).map(([a, p]) => {
      const px = markets.get(a)?.perp?.mark ?? p.mark
      return { asset: a, instrument: p.name, amount: p.size, valueUsd: p.size * px, exposure: (p.size * px) / navEnd }
    }),
    ...Object.entries(s.options).map(([a, c]) => ({ asset: a, instrument: c.name, amount: c.qty, valueUsd: c.qty * c.mark, paidUsd: c.paid, exposure: ((c.type === 'C' ? 1 : -1) * c.qty * (markets.get(a)?.index ?? c.strike)) / navEnd })),
  ]
  const regimes = vault.assets.map((a) => `${a} ${s.regimes[a] === 'bull' ? 'up' : s.regimes[a] === 'bear' ? 'down' : '–'}`).join(', ')
  log({ kind: 'cycle', nav: round(navEnd, 2), reason: `NAV $${navEnd.toFixed(2)} · trend ${regimes} · ${holdings.length ? holdings.map((h) => `${h.amount} ${h.instrument}`).join(', ') : 'flat (all USDC)'}${newDay ? ` · signal on the ${closeDay} close` : ''}` })
  return { state: s, decisions, nav: navEnd, holdings }
}
