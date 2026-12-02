import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import { formatPrice } from '../../domain/format'
import type { OptionType } from '../../domain/types'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

interface Props {
  strikes: number[]
  grid: number[]
  /** z[strikeIndex][priceIndex] */
  z: number[][]
  spot: number
  side: OptionType
  zTitle: string
  zFormat: string
  currency: string
  decimals: number
  theme: PlotTheme
}

export function PayoffHeatmap({ strikes, grid, z, spot, side, zTitle, zFormat, currency, decimals, theme }: Props) {
  const data = useMemo<Data[]>(
    () => [
      {
        type: 'heatmap',
        x: grid,
        y: strikes,
        z,
        zmid: 0,
        // Diverging: loss (short color) ← neutral at zero → gain (long color).
        colorscale: [
          [0, theme.short],
          [0.5, theme.neutral],
          [1, theme.long],
        ],
        colorbar: { title: { text: zTitle, side: 'right', font: { color: theme.textSecondary } }, thickness: 10, len: 0.8, outlinewidth: 0, tickfont: { color: theme.textSecondary } },
        hovertemplate: `strike %{y:,.${decimals}~f}${side}<br>${currency} %{x:,.${decimals}~f}<br>${zTitle} %{z:${zFormat}}<extra></extra>`,
      } as Data,
      {
        // Breakeven boundary across every strike at once.
        type: 'contour',
        x: grid,
        y: strikes,
        z,
        contours: { start: 0, end: 0, size: 1, coloring: 'lines' },
        colorscale: [
          [0, theme.text],
          [1, theme.text],
        ],
        line: { width: 1.5 },
        showscale: false,
        hoverinfo: 'skip',
      } as Data,
    ],
    [strikes, grid, z, side, zTitle, zFormat, currency, decimals, theme],
  )
  const layout = useMemo<Partial<Layout>>(
    () => ({
      ...layout2d(theme, { xTitle: `${currency} price at horizon`, yTitle: 'strike' }),
      shapes: [{ type: 'line', xref: 'x', yref: 'paper', x0: spot, x1: spot, y0: 0, y1: 1, line: { color: theme.text, width: 1, dash: 'dash' } }],
      annotations: [{ x: spot, y: 1, xref: 'x', yref: 'paper', text: `spot ${formatPrice(spot, decimals)}`, showarrow: false, xanchor: 'left', yanchor: 'top', xshift: 4, font: { color: theme.text, size: 10 } }],
    }),
    [theme, currency, spot, decimals],
  )
  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label={`P&L heatmap by strike and ${currency} price`} />
}
