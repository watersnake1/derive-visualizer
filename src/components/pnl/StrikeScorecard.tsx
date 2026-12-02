import { useMemo } from 'react'
import type { Data, Layout, LayoutAxis } from 'plotly.js'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

export interface ScoreRow {
  strike: number
  entry: number
  breakevenPct: number
  pop: number
  thetaPctPerDay: number
  vega: number
  selected: boolean
}

const METRICS: { key: keyof Omit<ScoreRow, 'strike' | 'selected'>; title: string; format: string }[] = [
  { key: 'entry', title: 'premium (USD)', format: '$,.4~g' },
  { key: 'breakevenPct', title: 'breakeven move from spot (%)', format: '+.2f' },
  { key: 'pop', title: 'probability of profit (%, risk-neutral)', format: '.1f' },
  { key: 'thetaPctPerDay', title: 'theta per day (% of premium)', format: '+.2f' },
  { key: 'vega', title: 'vega per contract ($ per vol pt, signed)', format: '$,.4~g' },
]
const GAP = 0.045
const ROW_HEIGHT = (1 - GAP * (METRICS.length - 1)) / METRICS.length
/** Paper-y domain of metric row i (first metric on top). */
function domain(i: number): [number, number] {
  const top = 1 - i * (ROW_HEIGHT + GAP)
  return [top - ROW_HEIGHT, top]
}

export function StrikeScorecard({ rows, atmStrike, theme }: { rows: ScoreRow[]; atmStrike: number; theme: PlotTheme }) {
  const data = useMemo<Data[]>(
    () =>
      METRICS.map((m, i) => ({
        type: 'scatter',
        mode: 'lines+markers',
        name: m.title,
        x: rows.map((r) => r.strike),
        y: rows.map((r) => (m.key === 'pop' ? r.pop * 100 : r[m.key])),
        xaxis: 'x',
        yaxis: i === 0 ? 'y' : `y${i + 1}`,
        line: { color: theme.accent, width: 1.5 },
        // Selected strikes stand out; the rest give context.
        marker: {
          color: rows.map((r) => (r.selected ? theme.accent : theme.textSecondary)),
          size: rows.map((r) => (r.selected ? 8 : 4)),
        },
        hovertemplate: `strike %{x}<br>${m.title}: %{y:${m.format}}<extra></extra>`,
        showlegend: false,
      })) as Data[],
    [rows, theme],
  )

  const layout = useMemo<Partial<Layout>>(() => {
    const base = layout2d(theme, { xTitle: 'strike', yTitle: '' })
    const yAxes: Record<string, Partial<LayoutAxis>> = {}
    METRICS.forEach((_, i) => {
      yAxes[i === 0 ? 'yaxis' : `yaxis${i + 1}`] = {
        ...(base.yaxis as Partial<LayoutAxis>),
        title: { text: '' },
        domain: domain(i),
        anchor: 'x',
        nticks: 4,
      }
    })
    return {
      ...base,
      ...yAxes,
      xaxis: { ...(base.xaxis as Partial<LayoutAxis>), anchor: `y${METRICS.length}` as 'y' },
      margin: { l: 8, r: 16, t: 18, b: 8 },
      hovermode: 'x unified',
      shapes: [{ type: 'line', xref: 'x', yref: 'paper', x0: atmStrike, x1: atmStrike, y0: 0, y1: 1, line: { color: theme.textSecondary, width: 1, dash: 'dash' } }],
      annotations: [
        ...METRICS.map((m, i) => ({
          text: m.title,
          x: 0,
          xref: 'paper' as const,
          y: domain(i)[1],
          yref: 'paper' as const,
          xanchor: 'left' as const,
          yanchor: 'bottom' as const,
          showarrow: false,
          font: { color: theme.textSecondary, size: 10 },
        })),
        { text: 'ATM', x: atmStrike, xref: 'x', y: 1, yref: 'paper', yanchor: 'bottom', showarrow: false, font: { color: theme.textSecondary, size: 10 } },
      ],
    }
  }, [theme, atmStrike])

  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot tall" role="img" aria-label="Per-strike premium, breakeven, probability of profit, decay and vega" />
}
