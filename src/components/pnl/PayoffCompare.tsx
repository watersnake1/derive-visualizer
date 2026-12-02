import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import { formatPrice } from '../../domain/format'
import type { OptionType } from '../../domain/types'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

export interface PayoffSeries {
  strike: number
  color: string
  y: number[]
}

interface Props {
  series: PayoffSeries[]
  grid: number[]
  spot: number
  band: [number, number]
  side: OptionType
  yTitle: string
  /** d3 format for hover values. */
  yFormat: string
  currency: string
  decimals: number
  theme: PlotTheme
}

export function PayoffCompare({ series, grid, spot, band, side, yTitle, yFormat, currency, decimals, theme }: Props) {
  const data = useMemo<Data[]>(
    () =>
      series.map((s) => ({
        type: 'scatter',
        mode: 'lines',
        name: `${formatPrice(s.strike, decimals)}${side}`,
        x: grid,
        y: s.y,
        line: { color: s.color, width: 2 },
        hovertemplate: `${formatPrice(s.strike, decimals)}${side}: %{y:${yFormat}}<extra></extra>`,
      })),
    [series, grid, side, yFormat, decimals],
  )

  const layout = useMemo<Partial<Layout>>(() => {
    // Direct labels at whichever edge the lines fan out most, so they don't stack.
    const spread = (i: number) => {
      const ys = series.map((s) => s.y[i] ?? 0)
      return Math.max(...ys) - Math.min(...ys)
    }
    const last = grid.length - 1
    const right = spread(last) >= spread(0)
    const edge = right ? last : 0
    return {
      ...layout2d(theme, { xTitle: `${currency} price at horizon`, yTitle, showLegend: true }),
      hovermode: 'x unified',
      shapes: [
        { type: 'rect', xref: 'x', yref: 'paper', x0: band[0], x1: band[1], y0: 0, y1: 1, fillcolor: theme.accent, opacity: 0.06, line: { width: 0 }, layer: 'below' },
        { type: 'line', xref: 'x', yref: 'paper', x0: spot, x1: spot, y0: 0, y1: 1, line: { color: theme.textSecondary, width: 1, dash: 'dash' } },
      ],
      annotations: [
        { x: spot, y: 1, xref: 'x', yref: 'paper', text: `spot ${formatPrice(spot, decimals)}`, showarrow: false, xanchor: 'left', yanchor: 'top', xshift: 4, font: { color: theme.textSecondary, size: 10 } },
        ...series.map((s) => ({
          x: grid[edge],
          y: s.y[edge],
          xref: 'x' as const,
          yref: 'y' as const,
          text: formatPrice(s.strike, decimals),
          showarrow: false,
          xanchor: right ? ('left' as const) : ('right' as const),
          xshift: right ? 4 : -4,
          font: { color: s.color, size: 10 },
        })),
      ],
    }
  }, [theme, currency, yTitle, band, spot, decimals, series, grid, side])

  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label={`P&L by ${currency} price for the selected strikes`} />
}
