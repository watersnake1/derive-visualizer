import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import type { ExpiryFlow } from '../../domain/flow'
import { expiryLabel } from '../../domain/instrument'
import { rowAxis, stackedLayout } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

export function FlowByExpiry({ rows, theme }: { rows: ExpiryFlow[]; theme: PlotTheme }) {
  const data = useMemo<Data[]>(() => {
    const x = rows.map((r) => expiryLabel(r.expiry))
    return [
      { key: 'netPremium' as const, label: 'net premium' },
      { key: 'netVega' as const, label: 'net vega' },
    ].map(
      (m, i) =>
        ({
          type: 'bar',
          x,
          y: rows.map((r) => r[m.key]),
          yaxis: rowAxis(i),
          marker: { color: rows.map((r) => (r[m.key] >= 0 ? theme.long : theme.short)) },
          hovertemplate: `%{x} ${m.label}: %{y:$,.2f}<extra></extra>`,
          showlegend: false,
        }) as Data,
    )
  }, [rows, theme])
  const layout = useMemo<Partial<Layout>>(
    () => ({
      ...stackedLayout(theme, { xTitle: 'expiry', rows: ['net premium bought (USD)', 'net vega bought (USD per vol pt)'], x: { type: 'category' } }),
      bargap: 0.5,
      hovermode: 'x unified',
    }),
    [theme],
  )
  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label="Net premium and vega bought by expiry" />
}
