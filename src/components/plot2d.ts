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

/**
 * Small multiples stacked vertically on one shared x axis: one y axis per row (`y`, `y2`, …),
 * each titled by an annotation above it. Traces for row i use `yaxis: rowAxis(i)`.
 */
export function stackedLayout(
  theme: PlotTheme,
  opts: { xTitle: string; rows: string[]; gap?: number; x?: Partial<LayoutAxis>; showLegend?: boolean },
): Partial<Layout> {
  const n = opts.rows.length
  const gap = opts.gap ?? 0.07
  const height = (1 - gap * (n - 1)) / n
  const domain = (i: number): [number, number] => {
    const top = 1 - i * (height + gap)
    return [top - height, top]
  }
  const base = layout2d(theme, { xTitle: opts.xTitle, yTitle: '', showLegend: opts.showLegend, x: opts.x })
  const yAxes: Record<string, Partial<LayoutAxis>> = {}
  opts.rows.forEach((_, i) => {
    yAxes[i === 0 ? 'yaxis' : `yaxis${i + 1}`] = {
      ...(base.yaxis as Partial<LayoutAxis>),
      title: { text: '' },
      domain: domain(i),
      anchor: 'x',
      nticks: 4,
    }
  })
  return {
    ...base,
    ...yAxes,
    xaxis: { ...(base.xaxis as Partial<LayoutAxis>), anchor: `y${n}` as 'y' },
    margin: { l: 8, r: 16, t: opts.showLegend ? 34 : 18, b: 8 },
    legend: { ...base.legend, x: 1, xanchor: 'right', y: 1, yanchor: 'bottom' },
    annotations: opts.rows.map((text, i) => ({
      text,
      x: 0,
      xref: 'paper' as const,
      y: domain(i)[1],
      yref: 'paper' as const,
      xanchor: 'left' as const,
      yanchor: 'bottom' as const,
      showarrow: false,
      font: { color: theme.textSecondary, size: 10 },
    })),
  }
}

export const rowAxis = (i: number) => (i === 0 ? 'y' : `y${i + 1}`)
