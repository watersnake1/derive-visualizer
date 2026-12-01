import { useEffect, useRef } from 'react'
import Plotly from 'plotly.js-dist-min'
import type { Config, Data, Layout } from 'plotly.js'

const CONFIG: Partial<Config> = { displaylogo: false, responsive: true }

/** Render/update a Plotly figure into the returned div ref. */
export function usePlotly(data: Data[], layout: Partial<Layout>) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (ref.current) void Plotly.react(ref.current, data, layout, CONFIG)
  }, [data, layout])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    // responsive:true only tracks window resizes; also follow container resizes.
    const ro = new ResizeObserver(() => {
      if (el.querySelector('.plot-container')) void Plotly.Plots.resize(el)
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      Plotly.purge(el)
    }
  }, [])

  return ref
}
