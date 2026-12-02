import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import { buildGrid, linspace } from '../domain/grid'
import type { OptionPoint } from '../domain/types'
import type { PlotTheme } from './theme'
import { usePlotly } from './usePlotly'

export type XMode = 'strike' | 'moneyness'

export interface SurfacePlotProps {
  points: OptionPoint[]
  value: (p: OptionPoint) => number
  zTitle: string
  /** d3-format spec for z in hover labels. */
  zFormat: string
  colorscale: [number, string][]
  xMode: XMode
  logTime: boolean
  theme: PlotTheme
  label: string
  /** Decimals for strike in hover labels (see priceDecimals). */
  strikeDecimals: number
  /** Extra traces drawn on top (e.g. a vault's positions). */
  overlay?: Data[]
}

const MONEYNESS_STEPS = 61
// Plotly's default log ticks label every minor step, which crowds a 3D axis.
const LOG_DTE_TICKS = [1, 2, 5, 10, 20, 50, 100, 200, 365]

export function SurfacePlot({
  points,
  value,
  zTitle,
  zFormat,
  colorscale,
  xMode,
  logTime,
  theme,
  label,
  strikeDecimals,
  overlay,
}: SurfacePlotProps) {
  const data = useMemo<Data[]>(() => {
    const xOf = (p: OptionPoint) => (xMode === 'strike' ? p.strike : Math.log(p.strike / p.forward))
    const samples = points.map((p) => ({ x: xOf(p), y: p.dte, z: value(p) }))
    if (samples.length === 0) return []

    // Listed strikes line up across expiries; log-moneyness does not, so resample it evenly.
    const xs =
      xMode === 'moneyness'
        ? linspace(Math.min(...samples.map((s) => s.x)), Math.max(...samples.map((s) => s.x)), MONEYNESS_STEPS)
        : undefined
    const grid = buildGrid(samples, xs)
    const allNonPositive = samples.every((s) => s.z <= 0)
    const xHover = xMode === 'strike' ? `Strike %{x:,.${strikeDecimals}~f}` : 'ln(K/F) %{x:.3f}'

    const colorbar = {
      title: { text: zTitle, side: 'right', font: { color: theme.textSecondary } },
      thickness: 10,
      len: 0.6,
      outlinewidth: 0,
      tickfont: { color: theme.textSecondary },
    }
    const markers = {
      type: 'scatter3d',
      mode: 'markers',
      x: samples.map((s) => s.x),
      y: samples.map((s) => s.y),
      z: samples.map((s) => s.z),
      text: points.map((p) => p.name),
      marker: { size: 2.5, color: theme.marker, opacity: 0.7 },
      hovertemplate: `<b>%{text}</b><br>${xHover}<br>DTE %{y:.1f}d<br>${zTitle} %{z:${zFormat}}<extra></extra>`,
      showlegend: false,
    } as Data

    // A surface needs at least two expiries; with one, draw that expiry as a colored curve.
    if (grid.y.length < 2) {
      const cells = grid.x.flatMap((x, i) => {
        const z = grid.z[0]![i]
        return z == null ? [] : [{ x, z }]
      })
      const zs = cells.map((c) => c.z)
      return [
        {
          type: 'scatter3d',
          mode: 'lines',
          x: cells.map((c) => c.x),
          y: cells.map(() => grid.y[0]),
          z: zs,
          line: { width: 6, color: zs, colorscale, reversescale: allNonPositive, showscale: true, colorbar },
          hoverinfo: 'skip',
          showlegend: false,
        } as Data,
        markers,
        ...(overlay ?? []),
      ]
    }

    return [
      {
        type: 'surface',
        x: grid.x,
        y: grid.y,
        z: grid.z,
        text: grid.interpolated.map((row) => row.map((i) => (i ? 'interpolated' : 'listed'))),
        hovertemplate: `${xHover}<br>DTE %{y:.1f}d<br>${zTitle} %{z:${zFormat}}<br><i>%{text}</i><extra></extra>`,
        colorscale,
        // Negative-valued greeks (theta, put delta): keep "larger magnitude = stronger color".
        reversescale: allNonPositive,
        opacity: 0.92,
        colorbar,
        contours: { z: { show: false, highlight: true, highlightcolor: theme.text, highlightwidth: 1 } },
        lighting: { ambient: 0.85, diffuse: 0.35, specular: 0.05, roughness: 0.9 },
        // @types/plotly.js doesn't model surface's 2D `text`.
      } as unknown as Data,
      markers,
      ...(overlay ?? []),
    ]
  }, [points, value, zTitle, zFormat, colorscale, xMode, theme, strikeDecimals, overlay])

  const layout = useMemo<Partial<Layout>>(() => {
    const axis = (title: string) => ({
      title: { text: title, font: { color: theme.textSecondary, size: 11 } },
      gridcolor: theme.grid,
      zerolinecolor: theme.grid,
      linecolor: theme.grid,
      tickfont: { color: theme.textSecondary, size: 10 },
      backgroundcolor: theme.surface,
      showbackground: true,
    })
    return {
      paper_bgcolor: theme.surface,
      plot_bgcolor: theme.surface,
      font: { family: theme.font, color: theme.text },
      margin: { l: 0, r: 0, t: 0, b: 0 },
      // Keeps the camera where the user left it across data refreshes and control changes.
      uirevision: 'keep',
      hoverlabel: { bgcolor: theme.surface, bordercolor: theme.accent, font: { family: theme.font, color: theme.text } },
      legend: { x: 0, y: 1, bgcolor: 'rgba(0,0,0,0)', font: { color: theme.textSecondary, size: 11 } },
      scene: {
        xaxis: axis(xMode === 'strike' ? 'strike' : 'ln(K/F)'),
        yaxis: logTime
          ? { ...axis('dte'), type: 'log', tickvals: LOG_DTE_TICKS, ticktext: LOG_DTE_TICKS.map(String) }
          : { ...axis('dte'), type: 'linear' },
        zaxis: axis(zTitle),
        aspectmode: 'manual',
        aspectratio: { x: 1.4, y: 1.2, z: 0.8 },
        camera: { eye: { x: 1.7, y: -1.7, z: 0.8 } },
      },
    }
  }, [theme, xMode, logTime, zTitle])

  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot" role="img" aria-label={label} />
}
