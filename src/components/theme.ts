type Ramp = [number, string][]

// Single-hue sequential ramps on a near-black surface: low values recede into the
// background, high values glow. Green for greeks, amber for implied vol.
const PHOSPHOR = ['#08240f', '#0d3b19', '#135c27', '#1b8236', '#26a947', '#46d468', '#a8f7b9']
const AMBER = ['#2b1b00', '#4a2f00', '#704800', '#9a6400', '#c98400', '#f5a700', '#ffd98a']

const ramp = (steps: string[]): Ramp => steps.map((c, i) => [i / (steps.length - 1), c])

export interface PlotTheme {
  font: string
  surface: string
  text: string
  textSecondary: string
  grid: string
  accent: string
  marker: string
  /** Long / short positions (validated CVD-safe pair on the dark surface). */
  long: string
  short: string
  /** Fixed-order categorical slots (validated on the dark surface); never cycled. */
  categorical: string[]
  /** Neutral midpoint for diverging scales. */
  neutral: string
  greekScale: Ramp
  volScale: Ramp
}

// Keep in sync with the tokens in styles.css.
export const TERMINAL_THEME: PlotTheme = {
  font: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
  surface: '#070b08',
  text: '#c4f5cd',
  textSecondary: '#6fa57a',
  grid: '#163020',
  accent: '#4dff7a',
  marker: '#c4f5cd',
  long: '#2f9bd6',
  short: '#d9771f',
  categorical: ['#3987e5', '#d95926', '#199e70', '#c98500', '#9085e9'],
  neutral: '#2a2f2b',
  greekScale: ramp(PHOSPHOR),
  volScale: ramp(AMBER),
}

/**
 * Ordinal single-hue ramp for n ordered series (e.g. strikes low → high): dark green to pale
 * green. The darkest step still clears 2:1 against the surface.
 */
export function strikeRamp(n: number): string[] {
  const from = [0x2a, 0x8a, 0x45]
  const to = [0xc8, 0xfa, 0xd2]
  return Array.from({ length: n }, (_, i) => {
    const t = n === 1 ? 1 : i / (n - 1)
    return '#' + from.map((c, k) => Math.round(c + (to[k]! - c) * t).toString(16).padStart(2, '0')).join('')
  })
}
