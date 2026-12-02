import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import { formatPrice } from '../../domain/format'
import type { Holding } from '../../domain/vault'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

const MAX_MARKER_PX = 40
const LABELLED = 3

interface Props {
  /** Option holdings in one underlying that have not expired. */
  options: Holding[]
  spot: number
  nowSec: number
  currency: string
  decimals: number
  theme: PlotTheme
}

const dteOf = (h: Holding, nowSec: number) => (h.option!.expiry - nowSec) / 86_400

export function PositionMap({ options, spot, nowSec, currency, decimals, theme }: Props) {
  const data = useMemo<Data[]>(() => {
    const notional = (h: Holding) => Math.abs(h.amount) * spot
    const maxNotional = Math.max(...options.map(notional), 1e-9)
    // Label only the largest few positions; the rest are identified on hover.
    const labelled = new Set([...options].sort((a, b) => notional(b) - notional(a)).slice(0, LABELLED).map((h) => h.name))

    // Legend-only swatches: the data traces mix ▲/▼ symbols, which would make the legend glyph misleading.
    const legend = (['long', 'short'] as const).map(
      (side) =>
        ({
          type: 'scatter',
          mode: 'markers',
          name: side,
          x: [null],
          y: [null],
          marker: { color: side === 'long' ? theme.long : theme.short, symbol: 'square', size: 10 },
          hoverinfo: 'skip',
        }) as Data,
    )
    const traces = (['long', 'short'] as const).map((side) => {
      const pts = options.filter((h) => (side === 'long' ? h.amount > 0 : h.amount < 0))
      return {
        type: 'scatter',
        mode: 'text+markers',
        name: side,
        x: pts.map((h) => h.option!.strike),
        y: pts.map((h) => dteOf(h, nowSec)),
        text: pts.map((h) => (labelled.has(h.name) ? `${formatPrice(h.option!.strike, decimals)}${h.option!.type}` : '')),
        textposition: 'top center',
        textfont: { color: theme.textSecondary, size: 10 },
        customdata: pts.map((h) => [h.name, h.amount, h.mark, h.upnl, h.delta * h.amount, h.vega * h.amount]),
        hovertemplate:
          '<b>%{customdata[0]}</b><br>amount %{customdata[1]:,.4~g}<br>mark %{customdata[2]:,.4~g}' +
          '<br>uPnL %{customdata[3]:$,.2f}<br>Δ %{customdata[4]:,.4~g} · vega %{customdata[5]:$,.2f}<extra></extra>',
        showlegend: false,
        marker: {
          color: side === 'long' ? theme.long : theme.short,
          symbol: pts.map((h) => (h.option!.type === 'C' ? 'triangle-up' : 'triangle-down')),
          size: pts.map(notional),
          sizemode: 'area',
          sizeref: (2 * maxNotional) / MAX_MARKER_PX ** 2,
          sizemin: 6,
          line: { color: theme.surface, width: 2 },
        },
      } as Data
    })
    return [...traces, ...legend]
  }, [options, spot, nowSec, decimals, theme])

  const layout = useMemo<Partial<Layout>>(
    () => ({
      ...layout2d(theme, {
        xTitle: `strike (${currency})`,
        yTitle: 'days to expiry',
        showLegend: true,
        y: { rangemode: 'tozero' },
      }),
      hovermode: 'closest',
      shapes: [
        {
          type: 'line',
          xref: 'x',
          yref: 'paper',
          x0: spot,
          x1: spot,
          y0: 0,
          y1: 1,
          line: { color: theme.textSecondary, width: 1, dash: 'dash' },
        },
      ],
      annotations: [
        {
          x: spot,
          y: 1,
          xref: 'x',
          yref: 'paper',
          text: `spot ${formatPrice(spot, decimals)}`,
          showarrow: false,
          xanchor: 'left',
          yanchor: 'top',
          xshift: 4,
          font: { color: theme.textSecondary, size: 10 },
        },
      ],
    }),
    [theme, currency, spot, decimals],
  )

  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label={`Vault ${currency} option positions by strike and days to expiry`} />
}
