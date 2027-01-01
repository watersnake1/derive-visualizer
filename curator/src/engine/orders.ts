import { parseOptionName } from '../../../src/domain/instrument'
import type { TrendMarket } from '../../../src/domain/vaultCycle'
import type { InstrumentSpec, OrderRequest } from '../exchange/types'
import { isExpired } from '../strategies/common'
import type { Position } from '../strategies/types'

/** Execution settings: IOC limits at the touch, never further than this from Derive's mark. */
export const EXECUTION = {
  /** Perps: limit at most this fraction past the mark. */
  perpSlippage: 0.003,
  /** Options: limit at most this many vol points past the mark (via the option's vega). */
  optionVolPts: 2,
  /** Skip a resize smaller than this fraction of the target (flows and rounding, not signals). */
  band: 0.02,
}

/**
 * Execution for the circuit breaker's unwind: getting out matters more than the price, in a market
 * that is moving fast with thin books. Perps up to 2% past the mark, options up to 10 vol points
 * under it, and no band: every position is closed in full.
 */
export const EMERGENCY_EXECUTION: typeof EXECUTION = {
  perpSlippage: 0.02,
  optionVolPts: 10,
  band: 0,
}

export interface PlannedOrder extends OrderRequest {
  current: number
  target: number
}

const towardZero = (x: number, step: number) => (step > 0 ? Number((Math.trunc(Number((x / step).toFixed(6))) * step).toFixed(12)) : x)
const roundTick = (x: number, tick: number, side: 'buy' | 'sell') => (tick > 0 ? (side === 'buy' ? Math.floor(x / tick) * tick : Math.ceil(x / tick) * tick) : x)

/** Mark and the price cap for an order, from the loaded markets. Undefined when there is no quote. */
export function limitFor(instrument: string, side: 'buy' | 'sell', markets: Map<string, TrendMarket>, ex = EXECUTION): { mark: number; limit: number } | undefined {
  const asset = instrument.split('-')[0]!
  const m = markets.get(asset)
  if (!m) return undefined
  if (instrument.endsWith('-PERP')) {
    const q = m.perp
    if (!q || !(q.mark > 0)) return undefined
    return { mark: q.mark, limit: q.mark * (side === 'buy' ? 1 + ex.perpSlippage : 1 - ex.perpSlippage) }
  }
  const o = m.chain?.find((x) => x.name === instrument)
  if (!o || !(o.mark > 0)) return undefined
  const vegaPerPt = Math.abs(o.vega) > 0 ? Math.abs(o.vega) : o.mark * 0.02
  const limit = side === 'buy' ? o.mark + ex.optionVolPts * vegaPerPt : Math.max(0, o.mark - ex.optionVolPts * vegaPerPt)
  return { mark: o.mark, limit }
}

/**
 * Orders that take the vault from its positions to the strategy's targets. Reductions come first so
 * they free margin and cash before anything is bought. Positions the targets leave out are closed,
 * except options past expiry, which Derive cash-settles. A resize within `band` of the target is
 * skipped, so small flows and rounding do not churn the book.
 */
export function planOrders(args: {
  targets: Record<string, number>
  positions: Position[]
  markets: Map<string, TrendMarket>
  specs: Map<string, InstrumentSpec>
  nowMs: number
  label: string
  execution?: typeof EXECUTION
}): { orders: PlannedOrder[]; skipped: { instrument: string; reason: string }[] } {
  const ex = args.execution ?? EXECUTION
  const current = new Map(args.positions.filter((p) => !isExpired(p.instrument, args.nowMs)).map((p) => [p.instrument, p.amount]))
  const names = [...new Set([...Object.keys(args.targets), ...current.keys()])]
  const orders: PlannedOrder[] = []
  const skipped: { instrument: string; reason: string }[] = []
  for (const name of names) {
    const cur = current.get(name) ?? 0
    const tgt = args.targets[name] ?? 0
    const spec = args.specs.get(name) ?? { step: 0, min: 0, tick: 0 }
    const closing = tgt === 0 && cur !== 0
    let diff = closing ? -cur : towardZero(tgt - cur, spec.step)
    if (diff === 0) continue
    if (!closing && cur !== 0 && Math.abs(diff) < ex.band * Math.abs(tgt)) continue
    if (Math.abs(diff) < spec.min) {
      if (closing) diff = -cur
      else {
        skipped.push({ instrument: name, reason: `change ${diff.toPrecision(4)} is below the minimum ${spec.min}` })
        continue
      }
    }
    if (parseOptionName(name) && tgt < 0) {
      skipped.push({ instrument: name, reason: 'short option target refused: the strategies only buy options' })
      continue
    }
    const side = diff > 0 ? 'buy' : 'sell'
    const px = limitFor(name, side, args.markets, ex)
    if (!px) {
      skipped.push({ instrument: name, reason: 'no mark for this instrument' })
      continue
    }
    const reduceOnly = Math.sign(cur) !== 0 && Math.sign(diff) === -Math.sign(cur) && Math.abs(diff) <= Math.abs(cur) + 1e-12
    orders.push({ instrument: name, side, amount: Math.abs(diff), limitPrice: roundTick(px.limit, spec.tick, side), reduceOnly, label: args.label, current: cur, target: tgt })
  }
  orders.sort((a, b) => Number(b.reduceOnly) - Number(a.reduceOnly))
  return { orders, skipped }
}
