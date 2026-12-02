import { formatUsd } from '../../domain/format'
import type { Holding } from '../../domain/vault'

const sigFormat = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4 })
// `v || 0` turns -0 (e.g. a short perp's zero gamma) into 0 so it doesn't print as "-0".
const sig = { format: (v: number) => sigFormat.format(v || 0) }
const KIND_ORDER = { option: 0, perp: 1, spot: 2 }

export function PositionsTable({ holdings }: { holdings: Holding[] }) {
  const rows = [...holdings].sort(
    (a, b) =>
      a.currency.localeCompare(b.currency) ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      (a.option?.expiry ?? 0) - (b.option?.expiry ?? 0) ||
      (a.option?.strike ?? 0) - (b.option?.strike ?? 0),
  )
  return (
    <details className="table-wrap" open>
      <summary>
        <span className="prompt-sign">$</span> cat positions.tsv <span className="dim"># {rows.length} rows</span>
      </summary>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>instrument</th>
              <th>kind</th>
              <th>amount</th>
              <th>avg px</th>
              <th>mark</th>
              <th>value</th>
              <th>uPnL</th>
              <th>Δ</th>
              <th>Γ</th>
              <th>vega</th>
              <th>θ</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((h) => (
              <tr key={h.name}>
                <td>{h.name}</td>
                <td>{h.kind}</td>
                <td className={h.amount < 0 ? 'short' : 'long'}>{sig.format(h.amount)}</td>
                <td>{h.avgPrice ? sig.format(h.avgPrice) : '–'}</td>
                <td>{sig.format(h.mark)}</td>
                <td>{formatUsd(h.markValue)}</td>
                <td className={h.kind === 'spot' ? '' : h.upnl < 0 ? 'down' : h.upnl > 0 ? 'up' : ''}>
                  {h.kind === 'spot' ? '–' : formatUsd(h.upnl, true)}
                </td>
                <td>{sig.format(h.amount * h.delta)}</td>
                <td>{sig.format(h.amount * h.gamma)}</td>
                <td>{sig.format(h.amount * h.vega)}</td>
                <td>{sig.format(h.amount * h.theta)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="caption"># greeks are position totals (per-unit × amount); spot rows are collateral (delta only, no cost basis)</p>
    </details>
  )
}
