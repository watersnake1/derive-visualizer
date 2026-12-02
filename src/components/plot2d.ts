import type { Layout, LayoutAxis } from 'plotly.js'
import type { PlotTheme } from './theme'

/** Shared terminal styling for 2D Plotly charts. */
export function layout2d(
  theme: PlotTheme,
  opts: { xTitle: string; yTitle: string; showLegend?: boolean; x?: Partial<LayoutAxis>; y?: Partial<LayoutAxis> },
): Partial<Layout> {
  const axis = (title: string): Partial<LayoutAxis> => ({
    title: { text: title, font: { color: theme.textSecondary, size: 11 } },
    gridcolor: theme.grid,
    linecolor: theme.grid,
    zerolinecolor: theme.textSecondary,
    zerolinewidth: 1,
    tickfont: { color: theme.textSecondary, size: 10 },
    automargin: true,
  })
  return {
    paper_bgcolor: theme.surface,
    plot_bgcolor: theme.surface,
    font: { family: theme.font, color: theme.text, size: 11 },
    margin: { l: 8, r: 16, t: opts.showLegend ? 28 : 12, b: 8 },
    uirevision: 'keep',
    hoverlabel: { bgcolor: theme.surface, bordercolor: theme.accent, font: { family: theme.font, color: theme.text } },
    showlegend: opts.showLegend ?? false,
    legend: { orientation: 'h', x: 0, y: 1, yanchor: 'bottom', font: { color: theme.textSecondary, size: 11 } },
    xaxis: { ...axis(opts.xTitle), ...opts.x },
    yaxis: { ...axis(opts.yTitle), ...opts.y },
  }
}
