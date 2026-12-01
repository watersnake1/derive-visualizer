import { useMemo } from 'react'
import { otmPoints } from '../domain/chain'
import type { OptionPoint } from '../domain/types'
import { SurfacePlot, type XMode } from './SurfacePlot'
import type { PlotTheme } from './theme'

const ivPercent = (p: OptionPoint) => p.markIv * 100

interface Props {
  points: OptionPoint[]
  xMode: XMode
  logTime: boolean
  theme: PlotTheme
}

export function VolSurface({ points, xMode, logTime, theme }: Props) {
  const otm = useMemo(() => otmPoints(points), [points])
  return (
    <SurfacePlot
      points={otm}
      value={ivPercent}
      zTitle="Implied vol (%)"
      zFormat=".1f"
      colorscale={theme.volScale}
      xMode={xMode}
      logTime={logTime}
      theme={theme}
      label="Implied volatility surface (out-of-the-money options) by strike and days to expiry"
    />
  )
}
