import type { FlowTrade } from '../../domain/flow'
import { formatUsd } from '../../domain/format'

const sig = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4 })
const MAX_ROWS = 300

export function TradeTape({ trades }: { trades: FlowTrade[] }) {
  const rows = [...trades].sort((a, b) => b.ts - a.ts).slice(0, MAX_ROWS)
  return (
    <details className="table-wrap" open>
      <summary>
        <span className="prompt-sign">$</span> tail -f tape.log{' '}
        <span className="dim"># newest {rows.length} of {trades.length} · taker side · wallets omitted</span>
      </summary>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>time</th>
              <th>instrument</th>
              <th>side</th>
              <th>venue</th>
              <th>size</th>
              <th>price</th>
              <th>mark</th>
              <th>iv</th>
              <th>vs mark</th>
              <th>premium</th>
              <th>notional</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.id}>
                <td>{new Date(t.ts).toLocaleString('en-US', { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}</td>
                <td>{t.name}</td>
                <td className={t.side === 'buy' ? 'long' : 'short'}>{t.side}</td>
                <td>{t.venue}</td>
                <td>{sig.format(t.amount)}</td>
                <td>{sig.format(t.price)}</td>
                <td>{sig.format(t.mark)}</td>
                <td>{t.tradeIv === undefined ? '–' : `${t.tradeIv.toFixed(1)}%`}</td>
                <td>{t.edge === undefined ? '–' : `${t.edge >= 0 ? '+' : ''}${t.edge.toFixed(2)}`}</td>
                <td>{formatUsd(t.premium)}</td>
                <td>{formatUsd(t.notional)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}
