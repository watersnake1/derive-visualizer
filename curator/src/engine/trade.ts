import type { TrendMarket } from '../../../src/domain/vaultCycle'
import { isConnectionError } from '../exchange/connection'
import type { Exchange, InstrumentSpec } from '../exchange/types'
import type { JournalEvent } from '../state'
import type { Position } from '../strategies/types'
import { EXECUTION, planOrders } from './orders'

export type Log = (e: Omit<JournalEvent, 'at' | 'vault'>) => void

/** Plan the orders from the current positions to the targets and send them (or, with trade false, journal them). */
export async function tradeTo(a: {
  ex: Exchange
  accountId: number
  label: string
  targets: Record<string, number>
  positions: Position[]
  markets: Map<string, TrendMarket>
  nowMs: number
  trade: boolean
  log: Log
  execution?: typeof EXECUTION
}) {
  const { ex, log } = a
  const names = [...new Set([...Object.keys(a.targets), ...a.positions.map((p) => p.instrument)])]
  const specs = new Map<string, InstrumentSpec>()
  for (const n of names) {
    specs.set(
      n,
      await ex.instrument(n).catch((err: Error) => {
        if (isConnectionError(err)) throw err
        return { step: 0, min: 0, tick: 0 }
      }),
    )
  }
  const plan = planOrders({ targets: a.targets, positions: a.positions, markets: a.markets, specs, nowMs: a.nowMs, label: a.label, execution: a.execution ?? EXECUTION })
  for (const s of plan.skipped) log({ kind: 'skip', reason: `${s.instrument}: ${s.reason}` })
  for (const o of plan.orders) {
    if (!a.trade) {
      log({ kind: 'order', reason: `would ${o.side} ${o.amount} ${o.instrument} (limit ${o.limitPrice.toPrecision(6)}, ${o.current} → ${o.target.toPrecision(6)})`, data: { ...o, sent: false } })
      continue
    }
    try {
      const f = await ex.placeIoc(a.accountId, o)
      log({ kind: 'order', reason: `${o.side} ${o.amount} ${o.instrument}: filled ${f.filled}${f.filled ? ` @ ${f.avgPrice}` : ''} (${f.status}, fee ${f.fee.toFixed(2)})`, data: { ...o, ...f, sent: true } })
    } catch (err) {
      if (isConnectionError(err)) throw err
      log({ kind: 'warn', reason: `order ${o.side} ${o.amount} ${o.instrument} failed: ${(err as Error).message}` })
    }
  }
}
