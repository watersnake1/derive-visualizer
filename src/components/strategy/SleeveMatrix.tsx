import { SLEEVE_INFO, type Proposal, type SleeveId } from '../../domain/sleeves'
import { signed } from './heat'

const TRADING: SleeveId[] = ['sellVol', 'buyConvexity', 'skew', 'calendar']

function Cell({ p, selected, onSelect }: { p?: Proposal; selected?: string; onSelect: (id: string) => void }) {
  if (!p) return <td className="sleeve-cell na" title="no suitable expiries or quotes to build this structure">–</td>
  const tip = [p.title, ...p.checks.map((c) => `${c.ok ? '✓' : '✗'} ${c.label}: ${c.detail}`)].join('\n')
  return (
    <td className={`sleeve-cell clickable ${p.triggered ? 'on' : 'off'} ${selected === p.id ? 'cell-selected' : ''}`} title={tip} onClick={() => onSelect(p.id)}>
      {p.triggered ? '● signal' : `○ ${p.checks.filter((c) => c.ok).length}/${p.checks.length}`}
    </td>
  )
}

export function SleeveMatrix({
  assets,
  proposals,
  pairs,
  selected,
  onSelect,
}: {
  assets: string[]
  proposals: Proposal[]
  pairs: Proposal[]
  selected?: string
  onSelect: (id: string) => void
}) {
  const find = (asset: string, sleeve: SleeveId) => proposals.find((p) => p.sleeve === sleeve && p.assets[0] === asset)
  return (
    <div className="sleeve-grid">
      <div className="table-scroll strategy-table">
        <table>
          <thead>
            <tr>
              <th>asset</th>
              {TRADING.map((s) => (
                <th key={s} title={SLEEVE_INFO[s].idea}>
                  {SLEEVE_INFO[s].title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {assets.map((a) => (
              <tr key={a}>
                <td>{a}</td>
                {TRADING.map((s) => (
                  <Cell key={s} p={find(a, s)} selected={selected} onSelect={onSelect} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="table-scroll strategy-table">
        <table>
          <thead>
            <tr>
              <th title={SLEEVE_INFO.relativeValue.idea}>relative value pair</th>
              <th>gap</th>
              <th>status</th>
            </tr>
          </thead>
          <tbody>
            {pairs.map((p) => {
              return (
                <tr key={p.id} className={`clickable ${selected === p.id ? 'row-selected' : ''}`} onClick={() => onSelect(p.id)} title={p.checks.map((c) => `${c.ok ? '✓' : '✗'} ${c.label}: ${c.detail}`).join('\n')}>
                  <td>{p.id.split(':')[1]}</td>
                  <td>{p.metrics?.gapPct !== undefined ? `${signed(p.metrics.gapPct, 0)}%` : '–'}</td>
                  <td className={`sleeve-cell ${p.triggered ? 'on' : 'off'}`}>{p.triggered ? '● signal' : `○ ${p.checks.filter((c) => c.ok).length}/${p.checks.length}`}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
