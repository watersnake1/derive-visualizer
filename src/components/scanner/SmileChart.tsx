import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import type { FlowTrade } from '../../domain/flow'
import { formatPrice } from '../../domain/format'
import { linspace } from '../../domain/grid'
import type { ScoredOption } from '../../domain/richCheap'
import { sviVol, type SviParams } from '../../domain/svi'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

interface Props {
  /** OTM options of one expiry, scored against `svi`. */
  scored: ScoredOption[]
  svi: SviParams
  trades: FlowTrade[]
  range: [number, number]
  decimals: number
  currency: string
  theme: PlotTheme
}

const MODEL_POINTS = 200

export function SmileChart({ scored, svi, trades, range, decimals, currency, theme }: Props) {
  const data = useMemo<Data[]>(() => {
    const xs = linspace(range[0], range[1], MODEL_POINTS)
    const inRange = scored.filter((s) => s.point.strike >= range[0] && s.point.strike <= range[1])
    const quoted = inRange.filter((s) => s.bidIv !== undefined || s.askIv !== undefined)
    // Bid–ask ranges as one segmented trace (null breaks between strikes).
    const segX: (number | null)[] = []
    const segY: (number | null)[] = []
    for (const s of quoted) {
      const lo = s.bidIv ?? s.askIv!
      const hi = s.askIv ?? s.bidIv!
      segX.push(s.point.strike, s.point.strike, null)
      segY.push(lo, hi, null)
    }
    const withMid = inRange.filter((s) => s.midIv !== undefined)
    const tradeTrace = (side: 'buy' | 'sell') => {
      const ts = trades.filter((t) => t.side === side && t.tradeIv !== undefined && t.strike >= range[0] && t.strike <= range[1])
      const maxPremium = Math.max(...trades.map((t) => t.premium), 1)
      return {
        type: 'scatter',
        mode: 'markers',
        name: side === 'buy' ? 'traded: taker buy' : 'traded: taker sell',
        x: ts.map((t) => t.strike),
        y: ts.map((t) => t.tradeIv),
        customdata: ts.map((t) => [t.name, t.amount, t.premium, t.edge ?? 0, new Date(t.ts).toLocaleTimeString()]),
        hovertemplate:
          '<b>%{customdata[0]}</b> · %{customdata[4]}<br>iv %{y:.1f}% · %{customdata[3]:+.1f} vs mark' +
          '<br>size %{customdata[1]:,.4~g} · premium %{customdata[2]:$,.0f}<extra></extra>',
        marker: {
          color: side === 'buy' ? theme.long : theme.short,
          symbol: side === 'buy' ? 'triangle-up' : 'triangle-down',
          size: ts.map((t) => 7 + 13 * Math.sqrt(t.premium / maxPremium)),
          line: { color: theme.surface, width: 1 },
          opacity: 0.85,
        },
      } as Data
    }
    return [
      {
        type: 'scatter',
        mode: 'lines',
        name: 'bid–ask',
        x: segX,
        y: segY,
        line: { color: theme.textSecondary, width: 3 },
        opacity: 0.55,
        hoverinfo: 'skip',
      } as Data,
      {
        type: 'scatter',
        mode: 'lines',
        name: 'SVI model',
        x: xs,
        y: xs.map((k) => sviVol(svi, k) * 100),
        line: { color: theme.accent, width: 2 },
        hovertemplate: 'model %{y:.2f}%<extra></extra>',
      },
      {
        type: 'scatter',
        mode: 'markers',
        name: 'mark',
        x: inRange.map((s) => s.point.strike),
        y: inRange.map((s) => s.markIv),
        marker: { color: theme.text, size: 4, symbol: 'circle-open' },
        hoverinfo: 'skip',
      },
      {
        type: 'scatter',
        mode: 'markers',
        name: 'mid (rich ↑ / cheap ↓)',
        x: withMid.map((s) => s.point.strike),
        y: withMid.map((s) => s.midIv),
        customdata: withMid.map((s) => [s.point.name, s.modelIv, s.bidIv, s.askIv, s.richness]),
        hovertemplate:
          '<b>%{customdata[0]}</b><br>model %{customdata[1]:.2f}% · mid %{y:.2f}% (%{customdata[4]:+.2f})' +
          '<br>bid %{customdata[2]:.2f}% · ask %{customdata[3]:.2f}%<extra></extra>',
        marker: {
          color: withMid.map((s) => s.richness!),
          cmid: 0,
          colorscale: [
            [0, theme.long],
            [0.5, theme.neutral],
            [1, theme.short],
          ],
          size: 9,
          symbol: 'line-ew-open',
          line: { width: 3 },
        },
      } as Data,
      tradeTrace('buy'),
      tradeTrace('sell'),
    ]
  }, [scored, svi, trades, range, theme])

  const layout = useMemo<Partial<Layout>>(() => {
    const visible = scored.filter((s) => s.point.strike >= range[0] && s.point.strike <= range[1])
    const ys = visible.flatMap((s) => [s.modelIv, s.bidIv, s.askIv].filter((v): v is number => v !== undefined))
    const lo = Math.max(0, Math.min(...ys) - 3)
    const hi = Math.max(...ys) + 3
    return {
      ...layout2d(theme, {
        xTitle: `strike (${currency})`,
        yTitle: 'implied vol (%)',
        showLegend: true,
        x: { range },
        y: ys.length ? { range: [lo, hi] } : {},
      }),
      hovermode: 'closest',
      shapes: [{ type: 'line', xref: 'x', yref: 'paper', x0: svi.fwd, x1: svi.fwd, y0: 0, y1: 1, line: { color: theme.textSecondary, width: 1, dash: 'dash' } }],
      annotations: [{ x: svi.fwd, y: 1, xref: 'x', yref: 'paper', text: `fwd ${formatPrice(svi.fwd, decimals)}`, showarrow: false, xanchor: 'left', yanchor: 'top', xshift: 4, font: { color: theme.textSecondary, size: 10 } }],
    }
  }, [scored, range, svi.fwd, decimals, currency, theme])

  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label={`${currency} implied vol smile: SVI model, quotes and trades`} />
}
