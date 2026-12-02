import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import type { VaultPerformancePoint } from '../../api/schemas'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

export function SharePriceChart({ points, theme }: { points: VaultPerformancePoint[]; theme: PlotTheme }) {
  const data = useMemo<Data[]>(() => {
    const x = points.map((p) => new Date(p.ts * 1000).toISOString())
    return [
      {
        type: 'scatter',
        mode: 'lines',
        name: 'share price',
        x,
        y: points.map((p) => p.share_price),
        line: { color: theme.accent, width: 2 },
        hovertemplate: 'share price %{y:$,.4~f}<extra></extra>',
      },
      {
        type: 'scatter',
        mode: 'lines',
        name: 'high-water mark',
        x,
        y: points.map((p) => p.global_hwm),
        line: { color: theme.textSecondary, width: 1.5, dash: 'dot', shape: 'hv' },
        hovertemplate: 'high-water mark %{y:$,.4~f}<extra></extra>',
      },
    ]
  }, [points, theme])
  const layout = useMemo<Partial<Layout>>(
    () => ({
      ...layout2d(theme, { xTitle: '', yTitle: 'USD per share', showLegend: true, x: { type: 'date' } }),
      hovermode: 'x unified',
    }),
    [theme],
  )
  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label="Vault share price and high-water mark over time" />
}
