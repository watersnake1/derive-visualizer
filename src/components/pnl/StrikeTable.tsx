import { formatPrice, formatUsd } from '../../domain/format'
import type { Greeks, StrikeStats } from '../../domain/strikePnl'
import type { OptionPoint } from '../../domain/types'

const sig = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4 })
const fmt = (v: number) => sig.format(v || 0)
const money = (v: number) => (Number.isFinite(v) ? formatUsd(v) : '∞')

export interface StrikeRow {
  point: OptionPoint
  stats: StrikeStats
  greeks: Greeks
  selected: boolean
}

export function StrikeTable({ rows, decimals }: { rows: StrikeRow[]; decimals: number }) {
  return (
    <details className="table-wrap" open>
      <summary>
        <span className="prompt-sign">$</span> cat strikes.tsv <span className="dim"># {rows.length} rows · ● = compared</span>
      </summary>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>strike</th>
              <th>bid</th>
              <th>ask</th>
              <th>mark</th>
              <th>entry</th>
              <th>iv</th>
              <th>Δ</th>
              <th>Γ</th>
              <th>vega</th>
              <th>θ/day</th>
              <th>breakeven</th>
              <th>be move</th>
              <th>PoP</th>
              <th>max loss</th>
              <th>max gain</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ point: p, stats: s, greeks: g, selected }) => (
              <tr key={p.name} className={selected ? 'row-selected' : ''}>
                <td>
                  {selected ? '● ' : '  '}
                  {formatPrice(p.strike, decimals)}
                  {p.type}
                </td>
                <td>{p.bid ? fmt(p.bid) : '–'}</td>
                <td>{p.ask ? fmt(p.ask) : '–'}</td>
                <td>{fmt(p.mark)}</td>
                <td>{fmt(s.entry)}</td>
                <td>{(p.markIv * 100).toFixed(1)}%</td>
                <td>{fmt(g.delta)}</td>
                <td>{fmt(g.gamma)}</td>
                <td>{fmt(g.vega)}</td>
                <td>{fmt(g.theta)}</td>
                <td>{formatPrice(s.breakeven, decimals)}</td>
                <td>{s.breakevenPct >= 0 ? '+' : ''}{s.breakevenPct.toFixed(2)}%</td>
                <td>{(s.pop * 100).toFixed(1)}%</td>
                <td>{money(s.maxLoss)}</td>
                <td>{money(s.maxGain)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="caption"># greeks per long contract, recomputed with black-76 from derive's iv and forward · PoP is risk-neutral, not a forecast</p>
    </details>
  )
}
