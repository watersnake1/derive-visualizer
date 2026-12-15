import { orderFee } from './fees'
import { bucketOf as defaultBucketOf, LIMITS, type PaperBook } from './paper'
import { THRESHOLDS, type Check, type Proposal, type StrategySettings } from './sleeves'

/**
 * Manual execution tickets: turn a proposal into exchange-ready orders (amounts and prices rounded to
 * each instrument's step and tick) plus a pre-trade checklist. Nothing is sent anywhere: placing
 * orders needs a signed Derive session, so the ticket is copied into Derive by hand.
 */

export interface InstrumentSpec {
  tick: number
  step: number
  min: number
}

export interface TicketLeg {
  name: string
  asset: string
  side: 'buy' | 'sell'
  amount: number
  limitPrice: number
  /** post-only: rest at the model price and wait; IOC: take the touch now. */
  tif: 'post-only' | 'IOC'
  fee: number
  topSize: number
  rfq: boolean
  belowMinimum: boolean
  costPts?: number
}

export interface Ticket {
  proposalId: string
  title: string
  units: number
  legs: TicketLeg[]
  /** Net premium at the limit prices: positive = paid (USD). */
  netPremium: number
  fees: number
  maxLoss?: number
  checks: Check[]
}

/** Round down to a positive step (amounts never round up past what was sized). */
export function floorToStep(x: number, step: number): number {
  if (!(step > 0)) return x
  return Number((Math.floor(x / step + 1e-9) * step).toFixed(10))
}

/** Round a limit price to the tick in the trader's favour: buys down, sells up. */
export function roundToTick(price: number, tick: number, side: 'buy' | 'sell'): number {
  if (!(tick > 0)) return price
  const n = side === 'buy' ? Math.floor(price / tick + 1e-9) : Math.ceil(price / tick - 1e-9)
  return Number((n * tick).toFixed(10))
}

/** `bucketOf` groups assets for the concentration limit (default: all crypto majors as one bucket). */
export function buildTicket(
  p: Proposal,
  units: number,
  specs: Map<string, InstrumentSpec>,
  settings: StrategySettings,
  journal: PaperBook,
  bucketOf: (asset: string) => string = defaultBucketOf,
): Ticket {
  const legs: TicketLeg[] = p.legs.map((l, i) => {
    const e = p.execution[i]!
    const spec = specs.get(l.point.name) ?? { tick: 0, step: 0, min: 0 }
    const amount = floorToStep(units * l.qty, spec.step)
    // Patient when the touch is worse than the model by more than the threshold; otherwise take it.
    const patient = l.indicative || (e.costPts !== undefined && e.costPts > THRESHOLDS.executionCostPts)
    const raw = patient ? e.limitPrice : l.price
    const limitPrice = roundToTick(raw, spec.tick, l.side)
    return {
      name: l.point.name,
      asset: l.asset,
      side: l.side,
      amount,
      limitPrice,
      tif: patient ? 'post-only' : 'IOC',
      fee: orderFee(l.point.index, limitPrice, amount),
      topSize: e.topSize,
      rfq: amount > e.topSize,
      belowMinimum: amount < spec.min || amount <= 0,
      costPts: e.costPts,
    }
  })
  const netPremium = legs.reduce((s, l) => s + (l.side === 'buy' ? 1 : -1) * l.amount * l.limitPrice, 0)
  const fees = legs.reduce((s, l) => s + l.fee, 0)
  const maxLoss = p.maxLoss !== undefined ? p.maxLoss * units : undefined

  const open = journal.positions.filter((x) => x.closedAt === undefined)
  const openRisk = open.reduce((s, x) => s + x.risk, 0)
  const newRisk = (maxLoss ?? Math.max(0, -Math.min(...p.stress.pnl.flat())) * units) + fees
  const totalRisk = openRisk + newRisk
  const riskPct = (totalRisk / settings.capital) * 100
  const bucket = bucketOf(p.assets[0]!)
  const bucketShare = (open.filter((x) => x.assets.some((a) => bucketOf(a) === bucket)).reduce((s, x) => s + x.risk, 0) + newRisk) / totalRisk
  // Concentration only means something once other positions are open.
  const concentrated = open.length > 0 && bucketShare > LIMITS.maxBucketShare
  const checks: Check[] = [
    { label: 'signal on', ok: p.triggered, detail: p.triggered ? 'every sleeve check passes' : `${p.checks.filter((c) => !c.ok).map((c) => c.label).join(', ')} not met` },
    { label: 'quoted both sides', ok: p.legs.every((l) => !l.indicative), detail: p.legs.some((l) => l.indicative) ? 'a leg has no quote on the needed side' : 'every leg has a live quote' },
    { label: 'tradable size', ok: legs.every((l) => !l.belowMinimum), detail: legs.some((l) => l.belowMinimum) ? 'a leg rounds below the instrument minimum: raise --units' : 'all legs at or above the minimum amount' },
    { label: 'book depth', ok: legs.every((l) => !l.rfq), detail: legs.some((l) => l.rfq) ? 'a leg exceeds the size at the touch: work it or use RFQ' : 'all legs fit the size shown' },
    {
      label: 'within risk limits',
      ok: riskPct <= LIMITS.maxOpenRiskPct && !concentrated,
      detail: `journal open risk after this trade ${riskPct.toFixed(1)}% of capital (≤ ${LIMITS.maxOpenRiskPct}%)${open.length ? `, ${(bucketShare * 100).toFixed(0)}% in ${bucket} (≤ ${LIMITS.maxBucketShare * 100}%)` : ''}`,
    },
  ]
  return { proposalId: p.id, title: p.title, units, legs, netPremium, fees, maxLoss, checks }
}

/** Plain-text order list to paste or read off while entering orders in Derive. */
export function ticketText(t: Ticket): string {
  const lines = t.legs.map(
    (l) => `${l.side.toUpperCase().padEnd(4)} ${String(l.amount).padStart(10)}  ${l.name.padEnd(26)} limit ${l.limitPrice} (${l.tif}${l.rfq ? ', size > book: RFQ' : ''})`,
  )
  return [
    `# ${t.title} × ${t.units} units`,
    ...lines,
    `# net ${t.netPremium >= 0 ? 'debit' : 'credit'} ${Math.abs(t.netPremium).toFixed(2)} USD · est. fees ${t.fees.toFixed(2)} USD${t.maxLoss !== undefined ? ` · max loss ${t.maxLoss.toFixed(2)} USD` : ''}`,
  ].join('\n')
}

/**
 * Params for public/get_margin: the trade simulated on a fresh USDC account of `capital`, under standard
 * margin for the asset's risk universe (`market` selects it; RWAs fail without it). The simulation does
 * not debit premium, so capital needed = margin used + any net premium paid.
 */
export function marginRequest(t: Ticket, capital: number, market: string) {
  return {
    margin_type: 'SM',
    market,
    simulated_collaterals: [{ asset_name: 'USDC', amount: String(capital) }],
    simulated_positions: [],
    simulated_position_changes: t.legs.filter((l) => l.amount > 0).map((l) => ({ instrument_name: l.name, amount: String(l.side === 'buy' ? l.amount : -l.amount) })),
  }
}
