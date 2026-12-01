import { useMemo } from 'react'
import type { OptionPoint } from '../domain/types'

const usd = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const fixed = (n: number, d: number) => n.toFixed(d)

export function DataTable({ points }: { points: OptionPoint[] }) {
  const rows = useMemo(
    () => [...points].sort((a, b) => a.expiry - b.expiry || a.strike - b.strike || a.type.localeCompare(b.type)),
    [points],
  )
  return (
    <details className="table-wrap">
      <summary>Data table ({rows.length} options)</summary>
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
                <td>{usd.format(p.mark)}</td>
                <td>{fixed(p.markIv * 100, 1)}%</td>
                <td>{p.bidIv ? `${fixed(p.bidIv * 100, 1)}%` : '–'}</td>
                <td>{p.askIv ? `${fixed(p.askIv * 100, 1)}%` : '–'}</td>
                <td>{fixed(p.delta, 3)}</td>
                <td>{p.gamma.toExponential(2)}</td>
                <td>{usd.format(p.vega)}</td>
                <td>{usd.format(p.theta)}</td>
                <td>{usd.format(p.rho)}</td>
                <td>{usd.format(p.openInterest)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}
