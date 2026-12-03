import { formatUsd } from '../../domain/format'
import { metricValue, type RichMetric, type ScoredOption } from '../../domain/richCheap'
import { METRIC_LABELS } from './RichnessMap'

const pts = (v: number | undefined) => (v === undefined ? '–' : `${v.toFixed(2)}%`)

function Rows({ title, items, metric, onPick }: { title: string; items: ScoredOption[]; metric: RichMetric; onPick: (expiry: number) => void }) {
  return (
    <>
      <tr className="group-row">
        <td colSpan={10}>{title}</td>
      </tr>
      {items.map((s) => {
        const v = metricValue(s, metric)!
        return (
          <tr key={s.point.name} className="clickable" onClick={() => onPick(s.point.expiry)} title="show this expiry's smile">
            <td>{s.point.name}</td>
            <td>{s.point.dte.toFixed(1)}</td>
            <td>{pts(s.modelIv)}</td>
            <td>{pts(s.bidIv)}</td>
            <td>{pts(s.askIv)}</td>
            <td>{pts(s.midIv)}</td>
            <td className={v > 0 ? (metric === 'buy' ? 'long' : 'short') : metric === 'buy' ? 'short' : 'long'}>{v > 0 ? '+' : ''}{v.toFixed(2)}</td>
            <td>{formatUsd(v * s.vega, true)}</td>
            <td>{s.spread === undefined ? '–' : s.spread.toFixed(2)}</td>
            <td>{s.point.openInterest.toLocaleString('en-US', { maximumFractionDigits: 2 })}</td>
          </tr>
        )
      })}
    </>
  )
}

export function RichCheapTable({ top, bottom, metric, onPick }: { top: ScoredOption[]; bottom: ScoredOption[]; metric: RichMetric; onPick: (expiry: number) => void }) {
  const label = METRIC_LABELS[metric]
  return (
    <details className="table-wrap" open>
      <summary>
        <span className="prompt-sign">$</span> sort -k {label.title} scan.tsv <span className="dim"># top and bottom {top.length} · click a row for its smile</span>
      </summary>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>instrument</th>
              <th>dte</th>
              <th>model</th>
              <th>bid iv</th>
              <th>ask iv</th>
              <th>mid iv</th>
              <th>{metric === 'mid' ? 'rich/cheap' : 'edge'} pts</th>
              <th>$ / contract</th>
              <th>spread pts</th>
              <th>oi</th>
            </tr>
          </thead>
          <tbody>
            <Rows title={`▲ most ${label.positive}`} items={top} metric={metric} onPick={onPick} />
            <Rows title={`▼ least ${label.positive}`} items={bottom} metric={metric} onPick={onPick} />
          </tbody>
        </table>
      </div>
      <p className="caption"># $ / contract = vol-point gap × model vega · model = Derive's live SVI fit for that expiry</p>
    </details>
  )
}
