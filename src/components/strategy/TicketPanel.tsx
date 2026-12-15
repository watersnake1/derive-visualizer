import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { rpc } from '../../api/derive'
import { marginSimSchema } from '../../api/schemas'
import type { InstrumentSpec } from '../../api/strategy'
import { formatUsd } from '../../domain/format'
import type { PaperBook } from '../../domain/paper'
import type { Check, Proposal, StrategySettings } from '../../domain/sleeves'
import { buildTicket, marginRequest, ticketText } from '../../domain/ticket'
import { signed } from './heat'

interface Props {
  p: Proposal
  units: number
  specs: Map<string, InstrumentSpec>
  settings: StrategySettings
  journal: PaperBook
  onRecord: (fills: { amount: number; price: number }[]) => void
}

export function TicketPanel({ p, units, specs, settings, journal, onRecord }: Props) {
  const ticket = useMemo(() => buildTicket(p, units, specs, settings, journal), [p, units, specs, settings, journal])
  const request = marginRequest(ticket, settings.capital, p.assets[0]!)
  const margin = useQuery({
    queryKey: ['margin-sim', JSON.stringify(request)],
    queryFn: ({ signal }) => rpc('get_margin', request, marginSimSchema, signal),
    enabled: request.simulated_position_changes.length > 0,
    staleTime: 60_000,
  })
  const [fills, setFills] = useState<Record<number, { amount?: number; price?: number }>>({})
  const [copied, setCopied] = useState(false)

  // The simulation doesn't debit premium, so add any net premium paid to the margin it reports.
  const used = margin.data ? Math.max(0, margin.data.pre_initial_margin - margin.data.post_initial_margin) : undefined
  const needed = used !== undefined ? used + Math.max(ticket.netPremium, 0) + ticket.fees : undefined
  const marginCheck: Check = margin.data
    ? {
        label: 'margin',
        ok: margin.data.is_valid_trade && needed !== undefined && needed <= settings.capital,
        detail: `needs ~${formatUsd(needed ?? 0)} of a ${formatUsd(settings.capital)} USDC account (${formatUsd(used ?? 0)} standard margin from Derive's margin engine + premium and fees)`,
      }
    : { label: 'margin', ok: false, detail: margin.error ? `margin check failed: ${margin.error.message}` : 'checking with Derive…' }
  const checks = [...ticket.checks, marginCheck]
  const ready = checks.every((c) => c.ok)
  const text = ticketText(ticket)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="paper">
      <div className="proposal-head">
        <span className={`badge ${ready ? 'badge-on' : 'badge-warn'}`}>{ready ? 'ready' : 'review'}</span>
        <strong>
          {ticket.title} × {units} units
        </strong>
      </div>
      <ul className="checks">
        {checks.map((c) => (
          <li key={c.label} className={c.ok ? 'ok' : 'no'}>
            <span aria-hidden="true">{c.ok ? '✓' : '✗'}</span> {c.label}: <span className="dim">{c.detail}</span>
          </li>
        ))}
      </ul>

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>side</th>
              <th>amount</th>
              <th>instrument</th>
              <th>limit</th>
              <th>order type</th>
              <th>est. fee</th>
              <th>at touch</th>
              <th>vs model</th>
              <th>fill amount</th>
              <th>fill price</th>
            </tr>
          </thead>
          <tbody>
            {ticket.legs.map((l, i) => (
              <tr key={l.name + l.side}>
                <td className={l.side === 'buy' ? 'long' : 'short'}>{l.side}</td>
                <td className={l.belowMinimum ? 'down' : ''}>{l.amount}</td>
                <td>{l.name}</td>
                <td>{l.limitPrice}</td>
                <td>
                  {l.tif}
                  {l.rfq && <span className="warn-inline"> · RFQ</span>}
                </td>
                <td>{formatUsd(l.fee)}</td>
                <td>{l.topSize}</td>
                <td>{l.costPts === undefined ? '–' : `${signed(l.costPts)} pts`}</td>
                <td>
                  <input
                    className="cell-input"
                    type="number"
                    step="any"
                    min={0}
                    aria-label={`filled amount for ${l.name}`}
                    value={fills[i]?.amount ?? l.amount}
                    onChange={(e) => setFills({ ...fills, [i]: { ...fills[i], amount: Number(e.target.value) } })}
                  />
                </td>
                <td>
                  <input
                    className="cell-input"
                    type="number"
                    step="any"
                    min={0}
                    aria-label={`fill price for ${l.name}`}
                    value={fills[i]?.price ?? l.limitPrice}
                    onChange={(e) => setFills({ ...fills, [i]: { ...fills[i], price: Number(e.target.value) } })}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="caption">
        # net {ticket.netPremium >= 0 ? 'debit' : 'credit'} {formatUsd(Math.abs(ticket.netPremium))} · est. fees {formatUsd(ticket.fees)}
        {ticket.maxLoss !== undefined && ` · max loss ${formatUsd(ticket.maxLoss)}`} · post-only = rest at the model price; IOC = take the touch now
      </p>

      <pre className="ticket-text">{text}</pre>
      <div className="pane-controls">
        <button type="button" className="refresh" onClick={copy}>
          {copied ? '[ copied ]' : '[ copy orders ]'}
        </button>
        <button
          type="button"
          className="refresh"
          disabled={ticket.legs.some((l) => l.amount <= 0)}
          onClick={() => {
            onRecord(ticket.legs.map((l, i) => ({ amount: fills[i]?.amount ?? l.amount, price: fills[i]?.price ?? l.limitPrice })))
            setFills({})
          }}
        >
          [ record fills to live journal ]
        </button>
        <p className="caption">
          # this app never places orders: enter them in Derive yourself, then record what actually filled (edit amounts and prices above)
        </p>
      </div>
    </div>
  )
}
