import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import { formatPrice, formatUsd } from '../../domain/format'
import { linspace } from '../../domain/grid'
import { expectedMove, pnlCurve, priceRange, zeroCrossings, type PayoffModel } from '../../domain/payoff'
import { expiryLabel } from '../../domain/instrument'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

const YEAR_SECONDS = 365 * 86_400
const GRID_POINTS = 301

interface Props {
  model: PayoffModel
  /** Horizon to evaluate at (an option expiry); undefined when the vault holds no options. */
  horizonSec: number | undefined
  currency: string
  decimals: number
  theme: PlotTheme
}

export function PnlProfile({ model, horizonSec, currency, decimals, theme }: Props) {
  const curves = useMemo(() => {
    const years = horizonSec ? (horizonSec - model.nowSec) / YEAR_SECONDS : 7 / 365
    const strikes = model.holdings.flatMap((h) => (h.option ? [h.option.strike] : []))
    const [lo, hi] = priceRange(model.spot, model.fallbackVol, years, strikes)
    const grid = linspace(lo, hi, GRID_POINTS)
    const today = pnlCurve(model, grid, model.nowSec)
    const horizon = horizonSec ? pnlCurve(model, grid, horizonSec) : undefined
    const headline = horizon ?? today
    let worst = 0
    let best = 0
    headline.forEach((v, i) => {
      if (v < headline[worst]!) worst = i
      if (v > headline[best]!) best = i
    })
    return {
      grid,
      today,
      horizon,
      breakevens: zeroCrossings(grid, headline),
      band: expectedMove(model.spot, model.fallbackVol, Math.max(years, 1 / 365)),
      worst: { x: grid[worst]!, y: headline[worst]! },
      best: { x: grid[best]!, y: headline[best]! },
    }
  }, [model, horizonSec])

  const horizonName = horizonSec ? `at ${expiryLabel(horizonSec)} expiry` : 'today'

  const data = useMemo<Data[]>(() => {
    const traces: Data[] = []
    if (curves.horizon) {
      traces.push({
        type: 'scatter',
        mode: 'lines',
        name: horizonName,
        x: curves.grid,
        y: curves.horizon,
        line: { color: theme.accent, width: 2 },
        hovertemplate: `${horizonName}: %{y:$,.2f}<extra></extra>`,
      })
    }
    traces.push({
      type: 'scatter',
      mode: 'lines',
      name: 'today',
      x: curves.grid,
      y: curves.today,
      line: { color: curves.horizon ? theme.textSecondary : theme.accent, width: curves.horizon ? 1.5 : 2, dash: curves.horizon ? 'dot' : 'solid' },
      hovertemplate: 'today: %{y:$,.2f}<extra></extra>',
    })
    if (curves.breakevens.length) {
      traces.push({
        type: 'scatter',
        mode: 'text+markers',
        name: 'breakeven',
        x: curves.breakevens,
        y: curves.breakevens.map(() => 0),
        text: curves.breakevens.map((b) => `BE ${formatPrice(b, decimals)}`),
        textposition: 'top center',
        textfont: { color: theme.text, size: 10 },
        marker: { color: theme.text, size: 7, symbol: 'diamond', line: { color: theme.surface, width: 2 } },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }
    return traces
  }, [curves, horizonName, theme, decimals])

  const layout = useMemo<Partial<Layout>>(() => {
    const base = layout2d(theme, {
      xTitle: `${currency} price`,
      yTitle: 'P&L (USD)',
      showLegend: curves.horizon !== undefined,
      y: { tickprefix: '$', separatethousands: true },
    })
    return {
      ...base,
      hovermode: 'x unified',
      shapes: [
        {
          type: 'rect',
          xref: 'x',
          yref: 'paper',
          x0: curves.band[0],
          x1: curves.band[1],
          y0: 0,
          y1: 1,
          fillcolor: theme.accent,
          opacity: 0.06,
          line: { width: 0 },
          layer: 'below',
        },
        {
          type: 'line',
          xref: 'x',
          yref: 'paper',
          x0: model.spot,
          x1: model.spot,
          y0: 0,
          y1: 1,
          line: { color: theme.textSecondary, width: 1, dash: 'dash' },
        },
      ],
      annotations: [
        {
          x: model.spot,
          y: 1,
          xref: 'x',
          yref: 'paper',
          text: `spot ${formatPrice(model.spot, decimals)}`,
          showarrow: false,
          xanchor: 'left',
          yanchor: 'top',
          xshift: 4,
          font: { color: theme.textSecondary, size: 10 },
        },
        {
          x: curves.band[1],
          y: 0,
          xref: 'x',
          yref: 'paper',
          text: '±1σ',
          showarrow: false,
          xanchor: 'right',
          yanchor: 'bottom',
          font: { color: theme.textSecondary, size: 10 },
        },
      ],
    }
  }, [theme, currency, curves, model.spot, decimals])

  const ref = usePlotly(data, layout)
  return (
    <>
      <p className="caption pane-sub">
        # worst {formatUsd(curves.worst.y, true)} @ {formatPrice(curves.worst.x, decimals)} · best{' '}
        {formatUsd(curves.best.y, true)} @ {formatPrice(curves.best.x, decimals)}
        {curves.breakevens.length > 0 &&
          ` · breakeven ${curves.breakevens.map((b) => formatPrice(b, decimals)).join(', ')}`}{' '}
        (within range shown)
      </p>
      <div ref={ref} className="plot short" role="img" aria-label={`Vault P&L versus ${currency} price, ${horizonName} and today`} />
    </>
  )
}
