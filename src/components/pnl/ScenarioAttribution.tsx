import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import type { Attribution } from '../../domain/strikePnl'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

const PARTS = ['delta', 'gamma', 'vega', 'theta'] as const

export function ScenarioAttribution({
  items,
  yTitle,
  yFormat,
  theme,
}: {
  items: { label: string; attribution: Attribution }[]
  yTitle: string
  yFormat: string
  theme: PlotTheme
}) {
  const data = useMemo<Data[]>(() => {
    const x = items.map((i) => i.label)
    return [
      ...PARTS.map(
        (part, k) =>
          ({
            type: 'bar',
            name: part,
            x,
            y: items.map((i) => i.attribution[part]),
            marker: { color: theme.categorical[k], line: { color: theme.surface, width: 1 } },
            hovertemplate: `${part} %{y:${yFormat}}<extra></extra>`,
          }) as Data,
      ),
      {
        type: 'scatter',
        mode: 'markers',
        name: 'full reprice',
        x,
        y: items.map((i) => i.attribution.full),
        marker: { color: theme.text, symbol: 'diamond', size: 10, line: { color: theme.surface, width: 2 } },
        hovertemplate: `full reprice %{y:${yFormat}}<extra></extra>`,
      },
    ]
  }, [items, yFormat, theme])
  const layout = useMemo<Partial<Layout>>(
    () => ({
      ...layout2d(theme, { xTitle: 'strike', yTitle, showLegend: true, x: { type: 'category' } }),
      barmode: 'relative',
      bargap: 0.45,
      hovermode: 'x unified',
    }),
    [theme, yTitle],
  )
  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label="Scenario P&L split into delta, gamma, vega and theta per strike" />
}
