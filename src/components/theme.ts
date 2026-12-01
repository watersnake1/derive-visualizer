import { useSyncExternalStore } from 'react'

export type Scheme = 'light' | 'dark'

const query = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null

export function useColorScheme(): Scheme {
  return useSyncExternalStore(
    (cb) => {
      query?.addEventListener('change', cb)
      return () => query?.removeEventListener('change', cb)
    },
    () => (query?.matches ? 'dark' : 'light'),
  )
}

type Ramp = [number, string][]

// Single-hue sequential ramps. The lightest step means "low" and recedes into the
// light surface; on the dark surface the ramp is flipped so low recedes into dark.
const BLUE = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf', '#184f95', '#0d366b']
const ORANGE = ['#fde3d6', '#f8bfa3', '#f29670', '#eb6834', '#c4501f', '#963b15', '#6b290e']

function ramp(steps: string[], scheme: Scheme): Ramp {
  const ordered = scheme === 'dark' ? [...steps].reverse() : steps
  return ordered.map((c, i) => [i / (ordered.length - 1), c])
}

export interface PlotTheme {
  surface: string
  text: string
  textSecondary: string
  grid: string
  marker: string
  greekScale: Ramp
  volScale: Ramp
}

export function plotTheme(scheme: Scheme): PlotTheme {
  const dark = scheme === 'dark'
  return {
    surface: dark ? '#1a1a19' : '#fcfcfb',
    text: dark ? '#f0efec' : '#0b0b0b',
    textSecondary: dark ? '#c3c2b7' : '#52514e',
    grid: dark ? '#383835' : '#e4e3df',
    marker: dark ? '#f0efec' : '#0b0b0b',
    greekScale: ramp(BLUE, scheme),
    volScale: ramp(ORANGE, scheme),
  }
}
