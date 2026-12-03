import type { SviFeed } from '../api/schemas'

/**
 * Derive's raw-SVI fit for one expiry: total implied variance
 *   w(k) = a + b·(ρ·(k − m) + √((k − m)² + σ²)),  k = ln(K / fwd)
 * at time-to-expiry `refTau`, so implied vol = √(w / refTau). Derive marks its options off this
 * fit (verified against ticker mark IVs), except in the far wings where marks are capped.
 */
export interface SviParams {
  expiry: number
  a: number
  b: number
  rho: number
  m: number
  sigma: number
  fwd: number
  refTau: number
  /** Feed timestamp (unix s). */
  timestamp: number
}

export function sviFromFeed(feed: SviFeed): SviParams {
  const v = feed.vol_data
  return {
    expiry: feed.expiry,
    a: v.SVI_a,
    b: v.SVI_b,
    rho: v.SVI_rho,
    m: v.SVI_m,
    sigma: v.SVI_sigma,
    fwd: v.SVI_fwd,
    refTau: v.SVI_refTau,
    timestamp: feed.timestamp,
  }
}

export function sviTotalVariance(p: SviParams, k: number): number {
  const x = k - p.m
  return p.a + p.b * (p.rho * x + Math.sqrt(x * x + p.sigma * p.sigma))
}

/** Model implied vol (decimal) at `strike`. */
export function sviVol(p: SviParams, strike: number): number {
  if (p.refTau <= 0 || strike <= 0) return 0
  return Math.sqrt(Math.max(sviTotalVariance(p, Math.log(strike / p.fwd)), 0) / p.refTau)
}

export const sviAtmVol = (p: SviParams) => sviVol(p, p.fwd)

/** Skew: vol 10% below the forward minus vol 10% above it (in log-moneyness), in vol points. */
export function sviSkew(p: SviParams): number {
  return (sviVol(p, p.fwd * Math.exp(-0.1)) - sviVol(p, p.fwd * Math.exp(0.1))) * 100
}
