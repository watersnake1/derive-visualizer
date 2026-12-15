import { formatPrice, formatUsd, priceDecimals } from '../../domain/format'
import { expiryLabel } from '../../domain/instrument'
import { SLEEVE_INFO, type Proposal } from '../../domain/sleeves'
import type { PlotTheme } from '../theme'
import { signed } from './heat'
import { StressTable } from './StressTable'

const sig = (x: number, p = 4) => Number(x.toPrecision(p)).toLocaleString('en-US', { maximumFractionDigits: 8 })

interface Props {
  p: Proposal
  theme: PlotTheme
  /** Units chosen for paper/live trading (defaults to the suggested size). */
  units: number
  onUnits: (units: number) => void
  onPaperTrade?: (units: number) => void
}

export function ProposalView({ p, theme, units: qty, onUnits, onPaperTrade }: Props) {
  const credit = p.debit < 0
  return (
    <div className="proposal">
      <div className="proposal-head">
        <span className={`badge ${p.triggered ? 'badge-on' : ''}`}>{p.triggered ? 'signal on' : 'watching'}</span>
        <strong>{p.title}</strong>
        <span className="dim">· {SLEEVE_INFO[p.sleeve].idea}</span>
      </div>

      <ul className="checks">
        {p.checks.map((c) => (
          <li key={c.label} className={c.ok ? 'ok' : 'no'}>
            <span aria-hidden="true">{c.ok ? '✓' : '✗'}</span> {c.label}: <span className="dim">{c.detail}</span>
          </li>
        ))}
      </ul>

      <div className="kv proposal-kv">
        <div>
          <dt>{credit ? 'credit / unit' : 'debit / unit'}</dt>
          <dd>{formatUsd(Math.abs(p.debit))}</dd>
        </div>
        <div>
          <dt>max loss / unit</dt>
          <dd>{p.maxLoss === undefined ? 'open-ended' : formatUsd(p.maxLoss)}</dd>
        </div>
        <div>
          <dt>max gain / unit</dt>
          <dd>{p.maxGain === undefined ? 'open-ended' : formatUsd(p.maxGain)}</dd>
        </div>
        <div>
          <dt>suggested size</dt>
          <dd title={p.sizingNote}>{p.units > 0 ? `${sig(p.units, 2)} units` : '–'}</dd>
        </div>
        <div>
          <dt>Δ / unit</dt>
          <dd>{Object.entries(p.greeks.delta).map(([a, d]) => `${signed(d, 3)} ${a}`).join(' · ')}</dd>
        </div>
        <div>
          <dt>vega · θ / unit</dt>
          <dd>
            {formatUsd(p.greeks.vega, true)} · {formatUsd(p.greeks.theta, true)}/d
          </dd>
        </div>
      </div>
      <p className="caption"># sizing: {p.sizingNote}</p>
      {onPaperTrade && (
        <div className="paper-entry">
          <label className="field">
            <span className="field-label">--units</span>
            <span className="num-input">
              <input type="number" min={0} step="any" value={qty} onChange={(e) => onUnits(Math.max(0, Number(e.target.value) || 0))} />
            </span>
          </label>
          <button type="button" className="refresh" disabled={!(qty > 0) || p.legs.some((l) => l.indicative)} onClick={() => onPaperTrade(qty)}>
            [ paper trade ]
          </button>
          {p.legs.some((l) => l.indicative) && <span className="caption">a leg has no quote on the needed side: not tradable as shown</span>}
        </div>
      )}

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>leg</th>
              <th>side</th>
              <th>qty / unit</th>
              <th>expiry</th>
              <th>fill price</th>
              <th>fill iv</th>
              <th>model iv</th>
              <th>vs model</th>
              <th>execution</th>
            </tr>
          </thead>
          <tbody>
            {p.legs.map((l, i) => {
              const e = p.execution[i]!
              const fillIv = l.side === 'buy' ? l.point.askIv : l.point.bidIv
              return (
                <tr key={l.point.name + l.side}>
                  <td>{l.point.name}</td>
                  <td className={l.side === 'buy' ? 'long' : 'short'}>{l.side}</td>
                  <td>{sig(l.qty, 3)}</td>
                  <td>
                    {expiryLabel(l.point.expiry)} ({l.point.dte.toFixed(0)}d)
                  </td>
                  <td>
                    {formatPrice(l.price, priceDecimals(l.price))}
                    {l.indicative && <span className="warn-inline" title="that side of the book was empty: mark price used"> *</span>}
                  </td>
                  <td>{fillIv > 0 ? `${(fillIv * 100).toFixed(1)}%` : '–'}</td>
                  <td>{l.modelIv !== undefined ? `${(l.modelIv * 100).toFixed(1)}%` : '–'}</td>
                  <td className={e.costPts !== undefined && e.costPts > 2 ? 'down' : ''}>{e.costPts === undefined ? '–' : `${signed(e.costPts)} pts`}</td>
                  <td className="advice">{e.advice}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <h3 className="sub-head">stress · P&amp;L per unit now (rows: vol shift, cols: spot move)</h3>
      <StressTable grid={p.stress} theme={theme} />

      <div className="proposal-cols">
        <div>
          <h3 className="sub-head">exits</h3>
          <ul className="plain">
            {p.exits.map((x) => (
              <li key={x}>— {x}</li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="sub-head">notes</h3>
          <ul className="plain">
            {p.notes.map((x) => (
              <li key={x}>— {x}</li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  )
}
