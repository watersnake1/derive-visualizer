import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import type { FlowTrade } from '../../domain/flow'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

/** How far from the mark (in vol points) each trade printed, against its size. */
export function EdgeScatter({ trades, theme }: { trades: FlowTrade[]; theme: PlotTheme }) {
  const data = useMemo<Data[]>(
    () =>
      (['buy', 'sell'] as const).map((side) => {
        const ts = trades.filter((t) => t.side === side && t.edge !== undefined && t.premium > 0)
        return {
          type: 'scatter',
          mode: 'markers',
          name: side === 'buy' ? 'taker buy' : 'taker sell',
          x: ts.map((t) => t.premium),
          y: ts.map((t) => t.edge),
          customdata: ts.map((t) => [t.name, t.venue, t.tradeIv ?? NaN, t.markIv ?? NaN]),
          hovertemplate: '<b>%{customdata[0]}</b> · %{customdata[1]}<br>%{y:+.2f} pts vs mark (%{customdata[2]:.1f}% vs %{customdata[3]:.1f}%)<br>premium %{x:$,.0f}<extra></extra>',
          marker: {
            color: side === 'buy' ? theme.long : theme.short,
            symbol: ts.map((t) => (t.venue === 'book' ? 'circle' : 'diamond')),
            size: 8,
            opacity: 0.75,
            line: { color: theme.surface, width: 1 },
          },
        } as Data
      }),
    [trades, theme],
  )
  const layout = useMemo<Partial<Layout>>(
    () => ({
      ...layout2d(theme, { xTitle: 'premium (USD, log)', yTitle: 'trade iv − mark iv (vol pts)', showLegend: true, x: { type: 'log' } }),
      hovermode: 'closest',
    }),
    [theme],
  )
  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label="Implied vol paid relative to mark, by trade size" />
}
