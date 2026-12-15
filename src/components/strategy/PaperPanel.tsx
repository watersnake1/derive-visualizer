import { useEffect, useMemo, useRef } from 'react'
import type { Data, Layout } from 'plotly.js'
import { formatUsd } from '../../domain/format'
import { closePosition, emptyBook, markPosition, parseBook, portfolioStress, summarizeBook, withSnapshot, type PaperBook } from '../../domain/paper'
import { SLEEVE_INFO, type StrategySettings } from '../../domain/sleeves'
import type { OptionPoint } from '../../domain/types'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'
import { signed } from './heat'
import { StressTable } from './StressTable'

const SPOT_MOVES = [-0.3, -0.2, -0.1, -0.05, 0, 0.05, 0.1, 0.2, 0.3]
const VOL_SHIFTS = [-20, -10, 0, 10, 20]

function EquityCurve({ points, theme }: { points: { t: number; pnl: number }[]; theme: PlotTheme }) {
  const data = useMemo<Data[]>(
    () => [
      {
        type: 'scatter',
        mode: 'lines',
        x: points.map((p) => new Date(p.t).toISOString()),
        y: points.map((p) => p.pnl),
        line: { color: theme.accent, width: 2, shape: 'hv' },
        hovertemplate: 'P&L %{y:$,.2f}<extra></extra>',
      },
    ],
    [points, theme],
  )
  const layout = useMemo<Partial<Layout>>(() => ({ ...layout2d(theme, { xTitle: '', yTitle: 'paper P&L (USD)', x: { type: 'date' }, y: { tickprefix: '$' } }), hovermode: 'x unified' }), [theme])
  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label="Paper portfolio P&L over time" />
}

interface Props {
  /** "paper" or "live journal": wording only, the mechanics are identical. */
  kind?: 'paper' | 'live journal'
  book: PaperBook
  update: (fn: (b: PaperBook) => PaperBook) => void
  quotes: Map<string, OptionPoint>
  spots: Map<string, number>
  nowMs: number
  settings: StrategySettings
  theme: PlotTheme
}

export function PaperPanel({ kind = 'paper', book, update, quotes, spots, nowMs, settings, theme }: Props) {
  const nowSec = nowMs / 1000
  const fileRef = useRef<HTMLInputElement>(null)
  const marks = useMemo(
    () => new Map(book.positions.filter((p) => p.closedAt === undefined).map((p) => [p.id, markPosition(p, quotes, spots, nowSec)])),
    [book.positions, quotes, spots, nowSec],
  )
  const summary = summarizeBook(book, marks, settings)
  const stress = useMemo(() => portfolioStress(book, quotes, nowSec, SPOT_MOVES, VOL_SHIFTS), [book, quotes, nowSec])
  const open = book.positions.filter((p) => p.closedAt === undefined)
  const closed = book.positions.filter((p) => p.closedAt !== undefined)

  // Record the equity curve each time live data refreshes (withSnapshot keeps at most one per 10 minutes).
  // Keyed on the refresh time only, so opening or closing a position doesn't add an extra point.
  const total = summary.realized + summary.unrealized
  const totalRef = useRef(total)
  totalRef.current = total
  useEffect(() => {
    if (book.positions.length && quotes.size) update((b) => withSnapshot(b, totalRef.current, nowMs))
  }, [nowMs, update, quotes.size, book.positions.length])

  const exportBook = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(book, null, 1)], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `${kind === 'paper' ? 'paper-book' : 'live-journal'}-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }
  const importBook = async (file: File) => {
    try {
      const b = parseBook(await file.text())
      update(() => b)
    } catch (err) {
      alert(`Could not import: ${(err as Error).message}`)
    }
  }

  return (
    <div className="paper">
      <div className="kv proposal-kv">
        <div>
          <dt>open positions</dt>
          <dd>{summary.open}</dd>
        </div>
        <div>
          <dt>open risk</dt>
          <dd>
            {formatUsd(summary.openRisk)} ({((summary.openRisk / settings.capital) * 100).toFixed(1)}%)
          </dd>
        </div>
        <div>
          <dt>open P&amp;L (if closed now)</dt>
          <dd className={summary.unrealized >= 0 ? 'up' : 'down'}>{formatUsd(summary.unrealized, true)}</dd>
        </div>
        <div>
          <dt>realised</dt>
          <dd className={summary.realized >= 0 ? 'up' : 'down'}>{formatUsd(summary.realized, true)}</dd>
        </div>
        <div>
          <dt>net Δ</dt>
          <dd>{Object.entries(summary.delta).map(([a, d]) => `${signed(d, 3)} ${a}`).join(' · ') || '–'}</dd>
        </div>
        <div>
          <dt>vega · θ</dt>
          <dd>
            {formatUsd(summary.vega, true)} · {formatUsd(summary.theta, true)}/d
          </dd>
        </div>
      </div>

      {summary.warnings.length > 0 && (
        <ul className="checks">
          {summary.warnings.map((w) => (
            <li key={w} className="warn-line">
              <span className="warn-tag">WARN</span> {w}
            </li>
          ))}
        </ul>
      )}

      {open.length === 0 ? (
        <p className="caption pane-sub">
          {kind === 'paper' ? '# no open paper positions: use [ paper trade ] on a trade in [3]' : '# no live positions recorded: record fills from the ticket in [6]'}
        </p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>position</th>
                <th>sleeve</th>
                <th>opened</th>
                <th>units</th>
                <th>risk</th>
                <th>P&amp;L at mark</th>
                <th>P&amp;L if closed</th>
                <th>days left</th>
                <th>exit alerts</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {open.map((p) => {
                const m = marks.get(p.id)!
                return (
                  <tr key={p.id}>
                    <td>{p.title}</td>
                    <td>{SLEEVE_INFO[p.sleeve].title}</td>
                    <td>{new Date(p.openedAt).toISOString().slice(0, 16).replace('T', ' ')}</td>
                    <td>{p.units}</td>
                    <td>{formatUsd(p.risk)}</td>
                    <td className={m.pnlMark >= 0 ? 'up' : 'down'}>{formatUsd(m.pnlMark, true)}</td>
                    <td className={m.pnlExit >= 0 ? 'up' : 'down'}>{formatUsd(m.pnlExit, true)}</td>
                    <td>{Number.isFinite(m.dteMin) ? m.dteMin.toFixed(1) : 'expired'}</td>
                    <td className="advice">
                      {m.alerts.join(' · ') || '–'}
                      {m.legs.some((l) => l.missing) && ' · some legs unquoted (marked at entry)'}
                    </td>
                    <td>
                      <button type="button" className="refresh" onClick={() => update((b) => ({ ...b, positions: b.positions.map((x) => (x.id === p.id ? closePosition(x, m, Date.now(), m.alerts[0] ?? 'manual close') : x)) }))}>
                        [ close ]
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {book.equity.length > 1 && <EquityCurve points={book.equity} theme={theme} />}

      {open.length > 0 && (
        <>
          <h3 className="sub-head">portfolio stress · P&amp;L of open positions now (each underlying moves by the same %)</h3>
          <StressTable grid={stress} theme={theme} />
        </>
      )}

      {closed.length > 0 && (
        <details className="table-wrap">
          <summary>
            <span className="prompt-sign">$</span> cat closed.log <span className="dim"># {closed.length} closed · realised {formatUsd(summary.realized, true)}</span>
          </summary>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>position</th>
                  <th>opened</th>
                  <th>closed</th>
                  <th>realised</th>
                  <th>R</th>
                  <th>reason</th>
                </tr>
              </thead>
              <tbody>
                {[...closed].sort((a, b) => b.closedAt! - a.closedAt!).map((p) => (
                  <tr key={p.id}>
                    <td>{p.title}</td>
                    <td>{new Date(p.openedAt).toISOString().slice(0, 10)}</td>
                    <td>{new Date(p.closedAt!).toISOString().slice(0, 10)}</td>
                    <td className={p.realized! >= 0 ? 'up' : 'down'}>{formatUsd(p.realized!, true)}</td>
                    <td>{p.risk > 0 ? signed(p.realized! / p.risk, 2) : '–'}</td>
                    <td className="advice">{p.closeReason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      <div className="pane-controls">
        <button type="button" className="refresh" onClick={exportBook} disabled={!book.positions.length}>
          [ export ]
        </button>
        <button type="button" className="refresh" onClick={() => fileRef.current?.click()}>
          [ import ]
        </button>
        <button type="button" className="refresh" disabled={!book.positions.length} onClick={() => confirm(`Delete every ${kind} position and the equity history?`) && update(() => emptyBook())}>
          [ reset ]
        </button>
        <input ref={fileRef} type="file" accept="application/json" hidden onChange={(e) => e.target.files?.[0] && importBook(e.target.files[0])} />
        <p className="caption"># stored in this browser only · export to keep a copy · fills include Derive&apos;s fee estimate</p>
      </div>
    </div>
  )
}
