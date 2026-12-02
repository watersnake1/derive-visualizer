export type OptionType = 'C' | 'P'

export const GREEKS = ['delta', 'gamma', 'vega', 'theta', 'rho'] as const
export type Greek = (typeof GREEKS)[number]

export interface OptionPoint {
  name: string
  strike: number
  expiry: number // unix seconds
  tYears: number
  dte: number
  type: OptionType
  delta: number
  gamma: number
  vega: number
  theta: number
  rho: number
  markIv: number
  bidIv: number
  askIv: number
  forward: number
  /** Discount factor to expiry. */
  df: number
  mark: number
  index: number
  openInterest: number
}
