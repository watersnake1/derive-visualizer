import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import type { FlowTrade } from '../../domain/flow'
import { robustRange } from '../../domain/grid'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

const MAX_MARKER_PX = 34

export function FlowTimeline({ trades, currency, theme }: { trades: FlowTrade[]; currency: string; theme: PlotTheme }) {
  const data = useMemo<Data[]>(() => {
    const maxPremium = Math.max(...trades.map((t) => t.premium), 1e-9)
    const bySide = (side: 'buy' | 'sell') => {
      const ts = trades.filter((t) => t.side === side)
      return {
        type: 'scatter',
        mode: 'markers',
        name: side === 'buy' ? 'taker buy' : 'taker sell',
        x: ts.map((t) => new Date(t.ts).toISOString()),
        y: ts.map((t) => t.strike),
        customdata: ts.map((t) => [t.name, t.amount, t.price, t.premium, t.venue, t.tradeIv ?? NaN]),
        hovertemplate:
          `<b>%{customdata[0]}</b> · ${side}<br>%{customdata[1]:,.4~g} @ %{customdata[2]:,.4~g} · iv %{customdata[5]:.1f}%` +
          '<br>premium %{customdata[3]:$,.0f} · %{customdata[4]}<extra></extra>',
        marker: {
          color: side === 'buy' ? theme.long : theme.short,
          symbol: ts.map((t) => (t.type === 'C' ? 'triangle-up' : 'triangle-down')),
          size: ts.map((t) => t.premium),
          sizemode: 'area',
          sizeref: (2 * maxPremium) / MAX_MARKER_PX ** 2,
          sizemin: 4,
          opacity: 0.8,
          line: { color: theme.surface, width: 1 },
        },
      } as Data
    }
    const sorted = [...trades].sort((a, b) => a.ts - b.ts)
    return [
      {
        type: 'scatter',
        mode: 'lines',
        name: `${currency} index`,
        x: sorted.map((t) => new Date(t.ts).toISOString()),
        y: sorted.map((t) => t.index),
        line: { color: theme.textSecondary, width: 1.5, dash: 'dot', shape: 'hv' },
        hovertemplate: `${currency} %{y:,.4~f}<extra></extra>`,
      },
      bySide('buy'),
      bySide('sell'),
    ]
  }, [trades, currency, theme])
  const layout = useMemo<Partial<Layout>>(() => {
    // A few far-OTM prints shouldn't flatten the action near spot; double-click still autoscales.
    const yRange = robustRange([...trades.map((t) => t.strike), ...trades.map((t) => t.index)])
    return {
      ...layout2d(theme, { xTitle: '', yTitle: `strike / ${currency} price`, showLegend: true, x: { type: 'date' }, y: yRange ? { range: yRange } : {} }),
      hovermode: 'closest',
    }
  }, [theme, currency, trades])
  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label={`${currency} option trades over time by strike, sized by premium`} />
}
