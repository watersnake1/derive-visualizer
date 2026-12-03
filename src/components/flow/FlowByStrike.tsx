import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import type { StrikeFlow } from '../../domain/flow'
import { robustRange } from '../../domain/grid'
import { rowAxis, stackedLayout } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

export function FlowByStrike({ calls, puts, spot, theme }: { calls: StrikeFlow[]; puts: StrikeFlow[]; spot: number; theme: PlotTheme }) {
  const data = useMemo<Data[]>(
    () =>
      [calls, puts].flatMap((rows, i) => [
        {
          type: 'bar',
          name: 'bought',
          legendgroup: 'bought',
          showlegend: i === 0,
          x: rows.map((r) => r.strike),
          y: rows.map((r) => r.bought),
          yaxis: rowAxis(i),
          marker: { color: theme.long },
          hovertemplate: 'K %{x}: bought %{y:$,.0f}<extra></extra>',
        } as Data,
        {
          type: 'bar',
          name: 'sold',
          legendgroup: 'sold',
          showlegend: i === 0,
          x: rows.map((r) => r.strike),
          y: rows.map((r) => -r.sold),
          yaxis: rowAxis(i),
          marker: { color: theme.short },
          customdata: rows.map((r) => r.sold),
          hovertemplate: 'K %{x}: sold %{customdata:$,.0f}<extra></extra>',
        } as Data,
      ]),
    [calls, puts, theme],
  )
  const layout = useMemo<Partial<Layout>>(
    () => ({
      ...stackedLayout(theme, {
        xTitle: 'strike',
        rows: ['calls — premium bought ↑ / sold ↓ (USD)', 'puts — premium bought ↑ / sold ↓ (USD)'],
        showLegend: true,
        x: { range: robustRange([...calls, ...puts].map((r) => r.strike)) ?? undefined },
      }),
      barmode: 'relative',
      bargap: 0.25,
      hovermode: 'x unified',
      shapes: [{ type: 'line', xref: 'x', yref: 'paper', x0: spot, x1: spot, y0: 0, y1: 1, line: { color: theme.textSecondary, width: 1, dash: 'dash' } }],
    }),
    [theme, spot, calls, puts],
  )
  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label="Premium bought and sold by strike, calls and puts" />
}
