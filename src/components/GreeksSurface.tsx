import { useCallback, useMemo } from 'react'
import type { Greek, OptionPoint, OptionType } from '../domain/types'
import { SurfacePlot, type XMode } from './SurfacePlot'
import type { PlotTheme } from './theme'

export const GREEK_LABELS: Record<Greek, { title: string; format: string }> = {
  delta: { title: 'Delta', format: '.3f' },
  gamma: { title: 'Gamma', format: '.4~g' },
  vega: { title: 'Vega ($/vol pt)', format: '.4~g' },
  theta: { title: 'Theta ($/day)', format: '.4~g' },
  rho: { title: 'Rho', format: '.4~g' },
}

interface Props {
  points: OptionPoint[]
  greek: Greek
  side: OptionType
  xMode: XMode
  logTime: boolean
  theme: PlotTheme
  strikeDecimals: number
}

export function GreeksSurface({ points, greek, side, xMode, logTime, theme, strikeDecimals }: Props) {
  const sidePoints = useMemo(() => points.filter((p) => p.type === side), [points, side])
  const value = useCallback((p: OptionPoint) => p[greek], [greek])
  const { title, format } = GREEK_LABELS[greek]
  return (
    <SurfacePlot
      points={sidePoints}
      value={value}
      zTitle={title}
      zFormat={format}
      colorscale={theme.greekScale}
      xMode={xMode}
      logTime={logTime}
      theme={theme}
      strikeDecimals={strikeDecimals}
      label={`${title} surface for ${side === 'C' ? 'calls' : 'puts'} by strike and days to expiry`}
    />
  )
}
