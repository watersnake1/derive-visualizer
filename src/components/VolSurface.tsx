import { useMemo } from 'react'
import { otmPoints } from '../domain/chain'
import type { OptionPoint } from '../domain/types'
import type { Data } from 'plotly.js'
import { SurfacePlot, type XMode } from './SurfacePlot'
import type { PlotTheme } from './theme'

const ivPercent = (p: OptionPoint) => p.markIv * 100

interface Props {
  points: OptionPoint[]
  xMode: XMode
  logTime: boolean
  theme: PlotTheme
  strikeDecimals: number
  overlay?: Data[]
  label?: string
}

export function VolSurface({ points, xMode, logTime, theme, strikeDecimals, overlay, label }: Props) {
  const otm = useMemo(() => otmPoints(points), [points])
  return (
    <SurfacePlot
      points={otm}
      value={ivPercent}
      zTitle="iv (%)"
      zFormat=".1f"
      colorscale={theme.volScale}
      xMode={xMode}
      logTime={logTime}
      theme={theme}
      strikeDecimals={strikeDecimals}
      overlay={overlay}
      label={label ?? "Implied volatility surface (out-of-the-money options) by strike and days to expiry"}
    />
  )
}
