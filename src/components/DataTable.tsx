import { useMemo } from 'react'
import { formatPrice } from '../domain/format'
import type { OptionPoint } from '../domain/types'

const amount = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
// Greek magnitudes vary by orders of magnitude across assets.
const sig = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4 })
const fixed = (n: number, d: number) => n.toFixed(d)

export function DataTable({ points, priceDecimals }: { points: OptionPoint[]; priceDecimals: number }) {
  const rows = useMemo(
    () => [...points].sort((a, b) => a.expiry - b.expiry || a.strike - b.strike || a.type.localeCompare(b.type)),
    [points],
  )
  return (
    <details className="table-wrap">
      <summary>
        <span className="prompt-sign">$</span> cat chain.tsv <span className="dim"># {rows.length} rows</span>
      </summary>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Instrument</th>
              <th>DTE</th>
              <th>Mark</th>
              <th>IV</th>
              <th>Bid IV</th>
              <th>Ask IV</th>
              <th>Delta</th>
              <th>Gamma</th>
              <th>Vega</th>
              <th>Theta</th>
              <th>Rho</th>
              <th>OI</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.name}>
                <td>{p.name}</td>
                <td>{fixed(p.dte, 1)}</td>
                <td>{formatPrice(p.mark, priceDecimals)}</td>
                <td>{fixed(p.markIv * 100, 1)}%</td>
                <td>{p.bidIv ? `${fixed(p.bidIv * 100, 1)}%` : '–'}</td>
                <td>{p.askIv ? `${fixed(p.askIv * 100, 1)}%` : '–'}</td>
                <td>{fixed(p.delta, 3)}</td>
                <td>{sig.format(p.gamma)}</td>
                <td>{sig.format(p.vega)}</td>
                <td>{sig.format(p.theta)}</td>
                <td>{sig.format(p.rho)}</td>
                <td>{amount.format(p.openInterest)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}
