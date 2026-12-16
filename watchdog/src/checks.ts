import type { MarginWatch, Trade } from '../../src/api/schemas'
import { impliedVol } from '../../src/domain/black76'
import { parseOptionName } from '../../src/domain/instrument'
import { optionType, type Side, type StrategyKind } from '../../src/domain/trend'

/**
 * The watchdog's checks, as a pure function of what Derive reports for the vault subaccount. They
 * use only Derive's own numbers (margin_watch, the subaccount's fills) and the vault's registry
 * limits, never the keeper's state, so a keeper bug or a stolen keeper key shows up here.
 *
 * What each vault may hold:
 *  - perps: only the BTC and ETH perps, long or flat (bull) or short or flat (bear), with notional
 *    within its exposure limit.
 *  - options: only long BTC and ETH calls (bull) or puts (bear), expiring within the buying window.
 *
 * Every finding is critical: when armed, any one of them revokes the keeper key and halts the vault.
 */

export interface Limits {
  /**
   * Largest fall in subaccount value from its trailing-24h high. Wide on purpose: at 1.5× a −25%
   * crypto day is a −37% day for the vault, and tripping then would stop the keeper from selling.
   */
  maxDrawdown24h: number
  /** Worst an option fill may be versus Derive's mark, in implied-vol points. */
  maxFillOffPts: number
  /** Worst a perp fill may be versus the mark, as a fraction. */
  maxPerpFillOff: number
  /** The strategy buys options at most 75 days out. */
  maxOptionDays: number
  /** Headroom over the registry's exposure limit for price moves between daily rebalances. */
  exposureHeadroom: number
}

export const DEFAULT_LIMITS: Limits = { maxDrawdown24h: 0.4, maxFillOffPts: 6, maxPerpFillOff: 0.005, maxOptionDays: 80, exposureHeadroom: 1.25 }

export interface Finding {
  severity: 'critical'
  check: 'allowlist' | 'exposure' | 'drawdown' | 'fill' | 'expiry'
  detail: string
}

export interface NavPoint {
  t: number
  v: number
}

export interface WatchInput {
  nowMs: number
  strategy: StrategyKind
  side: Side
  /** Underlyings the vault may hold (registry params, or the vault spec as fallback). */
  assets: readonly string[]
  /** Most the vault may hold per unit of NAV, in bps (registry maxExposureBps). */
  maxExposureBps: number
  margin: MarginWatch
  /** The subaccount's fills since the last poll. */
  fills: Trade[]
  /** Subaccount value history, including older polls; trimmed to 24h here. */
  navHistory: NavPoint[]
  limits?: Limits
}

const YEAR_MS = 365 * 86_400_000
const SETTLEMENT = ['USDC']

/** Implied-vol points a fill gave away versus the mark: positive = worse than mark. */
export function fillCostPts(f: Trade): number | undefined {
  const o = parseOptionName(f.instrument_name)
  if (!o) return undefined
  const years = (o.expiry * 1000 - f.timestamp) / YEAR_MS
  const ivFill = impliedVol(o.type, f.index_price, o.strike, years, 1, f.trade_price)
  const ivMark = impliedVol(o.type, f.index_price, o.strike, years, 1, f.mark_price)
  if (ivFill === undefined || ivMark === undefined) return undefined
  return (f.direction === 'buy' ? ivFill - ivMark : ivMark - ivFill) * 100
}

export function evaluate({ nowMs, strategy, side, assets, maxExposureBps, margin, fills, navHistory, limits = DEFAULT_LIMITS }: WatchInput): { findings: Finding[]; navHistory: NavPoint[] } {
  const findings: Finding[] = []
  const allowed = new Set(assets)
  const value = margin.subaccount_value
  let notional = 0

  for (const p of margin.positions) {
    if (p.amount === 0) continue
    const o = p.instrument_type === 'option' ? parseOptionName(p.instrument_name) : null
    const currency = o?.currency ?? p.instrument_name.split('-')[0]!
    const what = `${p.amount} ${p.instrument_name}`
    if (!allowed.has(currency)) findings.push({ severity: 'critical', check: 'allowlist', detail: `holds ${what}; allowed underlyings: ${assets.join(', ')}` })
    if (strategy === 'perps') {
      const wrongWay = side === 'long' ? p.amount < 0 : p.amount > 0
      if (p.instrument_type !== 'perp') findings.push({ severity: 'critical', check: 'allowlist', detail: `holds ${what} (${p.instrument_type}); the perps vault holds perps only` })
      else if (wrongWay) findings.push({ severity: 'critical', check: 'allowlist', detail: `${p.amount < 0 ? 'short' : 'long'} ${what}; this perps vault is ${side === 'long' ? 'long' : 'short'} or flat` })
      else notional += Math.abs(p.amount) * p.index_price
    } else {
      const type = optionType(side)
      const kind = type === 'C' ? 'calls' : 'puts'
      if (!o || o.type !== type) findings.push({ severity: 'critical', check: 'allowlist', detail: `holds ${what} (${p.instrument_type}); this options vault holds ${kind} only` })
      else if (p.amount < 0) findings.push({ severity: 'critical', check: 'allowlist', detail: `short ${what}; this options vault only buys ${kind}` })
      if (o && (o.expiry * 1000 - nowMs) / 86_400_000 > limits.maxOptionDays) {
        findings.push({ severity: 'critical', check: 'expiry', detail: `${p.instrument_name} expires in ${Math.round((o.expiry * 1000 - nowMs) / 86_400_000)} days (strategy max ${limits.maxOptionDays})` })
      }
    }
  }
  for (const c of margin.collaterals) {
    if (c.amount !== 0 && !SETTLEMENT.includes(c.currency)) findings.push({ severity: 'critical', check: 'allowlist', detail: `holds ${c.amount} ${c.asset_name} as collateral (USDC only)` })
  }
  const cap = (maxExposureBps / 10_000) * limits.exposureHeadroom
  if (strategy === 'perps' && value > 0 && notional / value > cap) {
    findings.push({ severity: 'critical', check: 'exposure', detail: `perp notional ${notional.toFixed(0)} is ${(notional / value).toFixed(2)}× the subaccount value (limit ${(maxExposureBps / 10_000).toFixed(2)}×, tripping above ${cap.toFixed(2)}×)` })
  }

  for (const f of fills) {
    if (parseOptionName(f.instrument_name)) {
      const cost = fillCostPts(f)
      if (cost !== undefined && cost > limits.maxFillOffPts) {
        findings.push({ severity: 'critical', check: 'fill', detail: `${f.direction} ${f.trade_amount} ${f.instrument_name} at ${f.trade_price} vs mark ${f.mark_price}: ${cost.toFixed(1)} vol pts worse (limit ${limits.maxFillOffPts})` })
      }
    } else if (f.mark_price > 0) {
      const off = ((f.direction === 'buy' ? 1 : -1) * (f.trade_price - f.mark_price)) / f.mark_price
      if (off > limits.maxPerpFillOff) {
        findings.push({ severity: 'critical', check: 'fill', detail: `${f.direction} ${f.trade_amount} ${f.instrument_name} at ${f.trade_price} vs mark ${f.mark_price}: ${(off * 100).toFixed(2)}% worse (limit ${limits.maxPerpFillOff * 100}%)` })
      }
    }
  }

  const history = [...navHistory.filter((p) => p.t >= nowMs - 86_400_000), { t: nowMs, v: value }]
  const high = Math.max(...history.map((p) => p.v))
  if (high > 0 && (high - value) / high > limits.maxDrawdown24h) {
    findings.push({ severity: 'critical', check: 'drawdown', detail: `value ${value.toFixed(2)} is ${(((high - value) / high) * 100).toFixed(1)}% below the 24h high ${high.toFixed(2)} (limit ${limits.maxDrawdown24h * 100}%)` })
  }

  return { findings, navHistory: history }
}
