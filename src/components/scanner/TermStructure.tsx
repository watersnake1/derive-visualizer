import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import { expiryLabel } from '../../domain/instrument'
import { sviAtmVol, sviSkew, type SviParams } from '../../domain/svi'
import { rowAxis, stackedLayout } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

export function TermStructure({ svis, selected, theme }: { svis: SviParams[]; selected?: number; theme: PlotTheme }) {
  const data = useMemo<Data[]>(() => {
    const x = svis.map((s) => expiryLabel(s.expiry))
    const rows = [
      { y: svis.map((s) => sviAtmVol(s) * 100), fmt: '.1f', unit: '%' },
      { y: svis.map(sviSkew), fmt: '+.2f', unit: ' pts' },
    ]
    return rows.map((r, i) => ({
      type: 'scatter',
      mode: 'lines+markers',
      x,
      y: r.y,
      yaxis: rowAxis(i),
      line: { color: theme.accent, width: 1.5 },
      marker: {
        color: svis.map((s) => (s.expiry === selected ? theme.accent : theme.textSecondary)),
        size: svis.map((s) => (s.expiry === selected ? 9 : 5)),
      },
      hovertemplate: `%{x}: %{y:${r.fmt}}${r.unit}<extra></extra>`,
      showlegend: false,
    })) as Data[]
  }, [svis, selected, theme])
  const layout = useMemo<Partial<Layout>>(
    () => ({
      ...stackedLayout(theme, {
        xTitle: 'expiry',
        rows: ['ATM vol (%) — SVI at the forward', 'skew (vol pts) — vol 10% below fwd minus 10% above'],
        x: { type: 'category' },
      }),
      hovermode: 'x unified',
    }),
    [theme],
  )
  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label="ATM implied vol and skew by expiry from the SVI model" />
}
