import type { MarginWatch } from '../api/schemas'
import type { OptionType } from './types'

/** `spot` is collateral; Derive reports it with no cost basis, so it has no meaningful uPnL. */
export type HoldingKind = 'option' | 'perp' | 'spot'

/** One line of a vault's book: an option or perp position, or a collateral balance. */
export interface Holding {
  name: string
  kind: HoldingKind
  /** Underlying currency for exposure purposes (e.g. WBTC collateral counts as BTC). */
  currency: string
  amount: number
  avgPrice: number
  mark: number
  markValue: number
  upnl: number
  /** Price of the underlying (index for positions, the asset's own mark for collateral). */
  underlying: number
  /** Per-unit greeks as reported by Derive. */
  delta: number
  gamma: number
  vega: number
  theta: number
  option?: { strike: number; expiry: number; type: OptionType }
}

// Derive options expire at 08:00 UTC on the date in the instrument name.
const EXPIRY_HOUR_UTC = 8

/** Parse "XRP-20261204-1_02-C" → currency, expiry (unix s), strike 1.02, call. */
export function parseOptionName(name: string) {
  const m = /^([A-Z0-9]+)-(\d{4})(\d{2})(\d{2})-([\d_]+)-([CP])$/.exec(name)
  if (!m) return null
  const [, currency, y, mo, d, strike, type] = m
  return {
    currency: currency!,
    expiry: Date.UTC(Number(y), Number(mo) - 1, Number(d), EXPIRY_HOUR_UTC) / 1000,
    strike: Number(strike!.replace('_', '.')),
    type: type as OptionType,
  }
}

export function holdingsFromMargin(margin: MarginWatch): Holding[] {
  const positions: Holding[] = margin.positions.map((p) => {
    const parsed = p.instrument_type === 'option' ? parseOptionName(p.instrument_name) : null
    return {
      name: p.instrument_name,
      kind: parsed ? 'option' : p.instrument_type === 'perp' ? 'perp' : 'spot',
      currency: parsed?.currency ?? p.instrument_name.split('-')[0]!,
      amount: p.amount,
      avgPrice: p.average_price,
      mark: p.mark_price,
      markValue: p.mark_value,
      upnl: p.unrealized_pnl,
      underlying: p.index_price,
      delta: p.delta,
      gamma: p.gamma,
      vega: p.vega,
      theta: p.theta,
      option: parsed ? { strike: parsed.strike, expiry: parsed.expiry, type: parsed.type } : undefined,
    }
  })
  const collaterals: Holding[] = margin.collaterals.map((c) => ({
    name: c.asset_name,
    kind: 'spot',
    currency: c.delta_currency ?? c.currency,
    amount: c.amount,
    avgPrice: c.average_price,
    mark: c.mark_price,
    markValue: c.mark_value,
    upnl: c.unrealized_pnl,
    underlying: c.mark_price,
    delta: c.delta,
    gamma: 0,
    vega: 0,
    theta: 0,
  }))
  return [...positions, ...collaterals]
}

/**
 * Underlyings the vault has market exposure to, largest dollar delta first. Collateral only
 * counts when its currency has an option market (so USDC cash is excluded).
 */
export function exposureCurrencies(holdings: Holding[], optionCurrencies: Set<string>): string[] {
  const exposure = new Map<string, number>()
  for (const h of holdings) {
    if (h.kind === 'spot' && !optionCurrencies.has(h.currency)) continue
    const weight = Math.abs(h.amount * h.delta * h.underlying) + Math.abs(h.markValue)
    exposure.set(h.currency, (exposure.get(h.currency) ?? 0) + weight)
  }
  return [...exposure.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c)
}

export interface GreekTotals {
  /** Net delta in units of the underlying. */
  deltaUnits: number
  deltaUsd: number
  /** Change in dollar delta for a 1% move in the underlying. */
  gammaUsdPer1Pct: number
  /** USD per 1 vol point. */
  vega: number
  /** USD per day. */
  theta: number
}

export function greekTotals(holdings: Holding[], currency: string, spot: number): GreekTotals {
  let deltaUnits = 0
  let gamma = 0
  let vega = 0
  let theta = 0
  for (const h of holdings) {
    if (h.currency !== currency) continue
    deltaUnits += h.amount * h.delta
    gamma += h.amount * h.gamma
    vega += h.amount * h.vega
    theta += h.amount * h.theta
  }
  return { deltaUnits, deltaUsd: deltaUnits * spot, gammaUsdPer1Pct: gamma * spot * spot * 0.01, vega, theta }
}

export type LadderMetric = 'delta' | 'gamma' | 'vega' | 'theta'

export interface LadderBucket {
  label: string
  /** Expiry in unix seconds; undefined for the linear (perp + spot) bucket. */
  expiry?: number
  value: number
}

/** Net exposure per option expiry, plus a perp/spot bucket for delta. Values in USD terms. */
export function riskLadder(holdings: Holding[], currency: string, metric: LadderMetric, spot: number): LadderBucket[] {
  const scale = metric === 'delta' ? spot : metric === 'gamma' ? spot * spot * 0.01 : 1
  const byExpiry = new Map<number, number>()
  let linear = 0
  for (const h of holdings) {
    if (h.currency !== currency) continue
    const v = h.amount * h[metric] * scale
    if (h.option) byExpiry.set(h.option.expiry, (byExpiry.get(h.option.expiry) ?? 0) + v)
    else linear += v
  }
  const buckets: LadderBucket[] = [...byExpiry.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([expiry, value]) => ({ label: expiryLabel(expiry), expiry, value }))
  if (metric === 'delta' && linear !== 0) buckets.push({ label: 'perp+spot', value: linear })
  return buckets
}

export function expiryLabel(expirySec: number): string {
  return new Date(expirySec * 1000).toLocaleDateString('en-US', { month: 'short', day: '2-digit', timeZone: 'UTC' })
}
