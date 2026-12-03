import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import { expiryLabel } from '../../domain/instrument'
import { metricValue, type RichMetric, type ScoredOption } from '../../domain/richCheap'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

export const METRIC_LABELS: Record<RichMetric, { title: string; positive: string }> = {
  mid: { title: 'mid − model (vol pts)', positive: 'rich' },
  sell: { title: 'bid − model (vol pts)', positive: 'sell above model' },
  buy: { title: 'model − ask (vol pts)', positive: 'buy below model' },
}

const MAX_ABS_MONEYNESS = 0.6

export function RichnessMap({ scored, metric, theme }: { scored: ScoredOption[]; metric: RichMetric; theme: PlotTheme }) {
  const data = useMemo<Data[]>(() => {
    const pts = scored.filter((s) => metricValue(s, metric) !== undefined && Math.abs(Math.log(s.point.strike / s.point.forward)) <= MAX_ABS_MONEYNESS)
    const values = pts.map((s) => metricValue(s, metric)!)
    const bound = Math.max(1, ...values.map(Math.abs).sort((a, b) => a - b).slice(0, Math.ceil(values.length * 0.95)))
    // Selling edges and richness read as "expensive" (short color); buying edges as "cheap" (long color).
    const positiveColor = metric === 'buy' ? theme.long : theme.short
    const negativeColor = metric === 'buy' ? theme.short : theme.long
    return [
      {
        type: 'scatter',
        mode: 'markers',
        x: pts.map((s) => Math.log(s.point.strike / s.point.forward)),
        y: pts.map((s) => expiryLabel(s.point.expiry)),
        customdata: pts.map((s) => [s.point.name, s.modelIv, s.bidIv ?? NaN, s.askIv ?? NaN, metricValue(s, metric)!]),
        hovertemplate:
          `<b>%{customdata[0]}</b><br>${METRIC_LABELS[metric].title}: %{customdata[4]:+.2f}` +
          '<br>model %{customdata[1]:.2f}% · bid %{customdata[2]:.2f}% · ask %{customdata[3]:.2f}%<extra></extra>',
        marker: {
          symbol: 'square',
          size: 13,
          color: values,
          cmin: -bound,
          cmax: bound,
          colorscale: [
            [0, negativeColor],
            [0.5, theme.neutral],
            [1, positiveColor],
          ],
          colorbar: { title: { text: METRIC_LABELS[metric].title, side: 'right', font: { color: theme.textSecondary } }, thickness: 10, len: 0.8, outlinewidth: 0, tickfont: { color: theme.textSecondary } },
          line: { color: theme.surface, width: 1 },
        },
      } as Data,
    ]
  }, [scored, metric, theme])
  const layout = useMemo<Partial<Layout>>(
    () => ({
      ...layout2d(theme, {
        xTitle: 'log-moneyness ln(K/F)',
        yTitle: '',
        y: { type: 'category', categoryorder: 'array', categoryarray: [...new Set([...scored].sort((a, b) => a.point.expiry - b.point.expiry).map((s) => expiryLabel(s.point.expiry)))] },
      }),
      hovermode: 'closest',
      shapes: [{ type: 'line', xref: 'x', yref: 'paper', x0: 0, x1: 0, y0: 0, y1: 1, line: { color: theme.textSecondary, width: 1, dash: 'dash' } }],
    }),
    [scored, theme],
  )
  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label={`Rich/cheap map by moneyness and expiry (${METRIC_LABELS[metric].title})`} />
}
