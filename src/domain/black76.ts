import type { OptionType } from './types'

/** Standard normal CDF (Abramowitz & Stegun 7.1.26 erf, |error| < 1.5e-7). */
export function normCdf(x: number): number {
  const z = Math.abs(x) / Math.SQRT2
  const t = 1 / (1 + 0.3275911 * z)
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))))
  const erf = 1 - poly * Math.exp(-z * z)
  return 0.5 * (1 + (x >= 0 ? erf : -erf))
}

export function intrinsic(type: OptionType, underlying: number, strike: number): number {
  return type === 'C' ? Math.max(underlying - strike, 0) : Math.max(strike - underlying, 0)
}

/**
 * Black-76 price of a European option on a forward, which is how Derive marks its options.
 * `years` is time to expiry, `vol` a decimal (0.5 = 50%), `df` the discount factor to expiry.
 */
export function black76(type: OptionType, forward: number, strike: number, years: number, vol: number, df: number): number {
  if (years <= 0 || vol <= 0) return df * intrinsic(type, forward, strike)
  const sd = vol * Math.sqrt(years)
  const d1 = (Math.log(forward / strike) + (sd * sd) / 2) / sd
  const d2 = d1 - sd
  return type === 'C'
    ? df * (forward * normCdf(d1) - strike * normCdf(d2))
    : df * (strike * normCdf(-d2) - forward * normCdf(-d1))
}
