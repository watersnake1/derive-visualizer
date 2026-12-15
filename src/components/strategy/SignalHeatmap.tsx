import { formatUsd } from '../../domain/format'
import type { AssetSignals, Signal } from '../../domain/signals'
import type { PlotTheme } from '../theme'
import { heatStyle, signed } from './heat'

interface Column {
  key: string
  label: string
  help: string
  signal: (s: AssetSignals) => Signal
  value: (s: AssetSignals) => string
  extra?: (s: AssetSignals) => string
}

const COLUMNS: Column[] = [
  {
    key: 'vrp',
    label: 'VRP',
    help: 'implied 30d vol − forecast realised vol (HAR model), vol pts. High = options rich.',
    signal: (s) => s.vrp,
    value: (s) => signed(s.vrp.value),
    extra: (s) => `iv ${s.surface?.atm30 ? (s.surface.atm30 * 100).toFixed(0) : '–'} / fc ${s.rvForecast ? (s.rvForecast * 100).toFixed(0) : '–'}`,
  },
  {
    key: 'skew',
    label: 'skew',
    help: '25-delta risk reversal ÷ ATM vol. High = puts expensive vs calls. Second line: realised down ÷ up volatility (30d).',
    signal: (s) => s.skew,
    value: (s) => (s.skew.value === undefined ? '–' : s.skew.value.toFixed(2)),
    extra: (s) => `real ${s.realizedSkew?.toFixed(2) ?? '–'}`,
  },
  {
    key: 'wing',
    label: 'wings',
    help: '25-delta butterfly, vol pts: the premium for big moves either way. Second line: realised excess kurtosis (90d).',
    signal: (s) => s.wing,
    value: (s) => signed(s.wing.value),
    extra: (s) => `kurt ${s.realizedKurtosis?.toFixed(1) ?? '–'}`,
  },
  {
    key: 'term',
    label: 'term',
    help: '7d − 30d ATM vol, vol pts. Positive = front month inverted (near-term stress or event).',
    signal: (s) => s.term,
    value: (s) => signed(s.term.value),
  },
  {
    key: 'flow',
    label: 'flow 24h',
    help: 'net vega bought by aggressors in the last 24h (USD per vol pt). z vs the daily history.',
    signal: (s) => s.flow,
    value: (s) => (s.flow.value === undefined ? '–' : formatUsd(s.flow.value, true)),
  },
  {
    key: 'vault',
    label: 'vaults',
    help: 'net vega held by Derive vaults (USD per vol pt). Negative = vaults are short vol here.',
    signal: (s) => s.vault,
    value: (s) => (s.vault.value === undefined ? '–' : formatUsd(s.vault.value, true)),
  },
  {
    key: 'carry',
    label: 'funding',
    help: 'perp funding, annualised %. Positive = longs pay shorts.',
    signal: (s) => s.carry,
    value: (s) => (s.carry.value === undefined ? '–' : `${signed(s.carry.value, 1)}%`),
  },
  {
    key: 'quote',
    label: 'quote cost',
    help: 'median ask IV − model IV near the money (vol pts): what buying costs over Derive’s fit. Second line: median bid–ask spread.',
    signal: (s) => ({ value: s.quoteEdge.value }),
    value: (s) => signed(s.quoteEdge.value),
    extra: (s) => `sprd ${s.spreadPts?.toFixed(1) ?? '–'}`,
  },
  {
    key: 'trend',
    label: 'trend 20d',
    help: '20-day log return of the index. z vs its own history.',
    signal: (s) => s.trend,
    value: (s) => (s.trend.value === undefined ? '–' : `${signed(s.trend.value * 100, 1)}%`),
  },
]

export function SignalHeatmap({ rows, selected, onSelect, theme }: { rows: AssetSignals[]; selected?: string; onSelect: (asset: string) => void; theme: PlotTheme }) {
  return (
    <div className="table-scroll strategy-table">
      <table>
        <thead>
          <tr>
            <th>asset</th>
            <th title="high: ≥60 days of surface history and ≥1 year of spot · medium: ≥15 days · low: less (raw thresholds, no z-scores)">conf</th>
            {COLUMNS.map((c) => (
              <th key={c.key} title={c.help}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.asset} className={`clickable ${selected === s.asset ? 'row-selected' : ''}`} onClick={() => onSelect(s.asset)}>
              <td>{s.asset}</td>
              <td className={`conf conf-${s.confidence}`}>{s.confidence}</td>
              {COLUMNS.map((c) => {
                const sig = c.signal(s)
                return (
                  <td key={c.key} style={heatStyle(sig.z, theme)} title={`${c.help}${sig.z !== undefined ? `\nz = ${sig.z.toFixed(2)}` : '\nno z-score (not enough history)'}`}>
                    <span className="cell-main">{c.value(s)}</span>
                    <span className="cell-sub">{sig.z !== undefined ? `z ${signed(sig.z, 1)}` : (c.extra?.(s) ?? '')}</span>
                    {sig.z !== undefined && c.extra && <span className="cell-sub">{c.extra(s)}</span>}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
