import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import type { LadderBucket, LadderMetric } from '../../domain/vault'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

export const LADDER_UNITS: Record<LadderMetric, string> = {
  delta: '$ delta',
  gamma: '$Δ per 1% move',
  vega: '$ per vol pt',
  theta: '$ per day',
}

export function RiskLadder({ buckets, metric, theme }: { buckets: LadderBucket[]; metric: LadderMetric; theme: PlotTheme }) {
  const data = useMemo<Data[]>(
    () => [
      {
        type: 'bar',
        x: buckets.map((b) => b.label),
        y: buckets.map((b) => b.value),
        // Sign is the polarity: long exposure in the long color, short in the short color.
        marker: { color: buckets.map((b) => (b.value >= 0 ? theme.long : theme.short)) },
        hovertemplate: `%{x}<br>${metric} %{y:$,.2f}<extra></extra>`,
      },
    ],
    [buckets, metric, theme],
  )
  const layout = useMemo<Partial<Layout>>(
    () => ({
      ...layout2d(theme, { xTitle: 'expiry', yTitle: LADDER_UNITS[metric], x: { type: 'category' }, y: { tickprefix: '$' } }),
      bargap: 0.55,
    }),
    [theme, metric],
  )
  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label={`Net ${metric} by expiry`} />
}
