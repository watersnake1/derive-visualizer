import type { PlotTheme } from '../theme'

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',')

/**
 * Background for a z-score cell: orange for high (rich / stretched), blue for low (cheap / compressed),
 * fading to nothing near zero. Saturates at |z| = 3.
 */
export function heatStyle(z: number | undefined, theme: PlotTheme): React.CSSProperties | undefined {
  if (z === undefined || !Number.isFinite(z)) return undefined
  const alpha = Math.min(Math.abs(z) / 3, 1) * 0.7
  return { background: `rgba(${rgb(z >= 0 ? theme.short : theme.long)},${alpha.toFixed(2)})` }
}

/** Background for a P&L cell scaled to the largest absolute value in the grid. */
export function pnlStyle(v: number, scale: number, theme: PlotTheme): React.CSSProperties {
  const alpha = scale > 0 ? Math.min(Math.abs(v) / scale, 1) * 0.7 : 0
  return { background: `rgba(${rgb(v >= 0 ? theme.long : theme.short)},${alpha.toFixed(2)})` }
}

export const signed = (x: number | undefined, d = 1) => (x === undefined || !Number.isFinite(x) ? '–' : `${x >= 0 ? '+' : ''}${x.toFixed(d)}`)
