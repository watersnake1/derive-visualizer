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
  greekScale: ramp(PHOSPHOR),
  volScale: ramp(AMBER),
}
