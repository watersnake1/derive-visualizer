import type { Data } from 'plotly.js'
import type { OptionPoint } from '../../domain/types'
import type { Holding } from '../../domain/vault'
import type { PlotTheme } from '../theme'

/**
 * Scatter3d traces placing a vault's options on the vol surface at (strike, days to expiry,
 * mark IV), sized by notional. Options without a live ticker are skipped.
 */
export function positionOverlay(options: Holding[], chainByName: Map<string, OptionPoint>, spot: number, theme: PlotTheme): Data[] {
  const placed = options.flatMap((h) => {
    const p = chainByName.get(h.name)
    return p ? [{ h, p, notional: Math.abs(h.amount) * spot }] : []
  })
  const maxNotional = Math.max(...placed.map((x) => x.notional), 1e-9)
  const traces = (['long', 'short'] as const).map((side) => {
    const pts = placed.filter(({ h }) => (side === 'long' ? h.amount > 0 : h.amount < 0))
    return {
      type: 'scatter3d',
      mode: 'markers',
      name: side,
      x: pts.map(({ p }) => p.strike),
      y: pts.map(({ p }) => p.dte),
      z: pts.map(({ p }) => p.markIv * 100),
      text: pts.map(({ h }) => `${h.name}<br>amount ${h.amount}`),
      hovertemplate: `<b>${side}</b> %{text}<br>iv %{z:.1f}%<extra></extra>`,
      marker: {
        color: side === 'long' ? theme.long : theme.short,
        size: pts.map(({ notional }) => 6 + 14 * Math.sqrt(notional / maxNotional)),
        symbol: pts.map(({ h }) => (h.option!.type === 'C' ? 'circle' : 'diamond')),
        line: { color: theme.surface, width: 1 },
        opacity: 1,
      },
      showlegend: false,
    } as Data
  })
  const legend = (['long', 'short'] as const).map(
    (side) =>
      ({
        type: 'scatter3d',
        mode: 'markers',
        name: side,
        x: [null],
        y: [null],
        z: [null],
        marker: { color: side === 'long' ? theme.long : theme.short, symbol: 'square', size: 8 },
        hoverinfo: 'skip',
      }) as Data,
  )
  return [...traces, ...legend]
}
