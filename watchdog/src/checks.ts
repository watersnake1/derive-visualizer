import type { MarginWatch, Trade } from '../../src/api/schemas'
import { impliedVol } from '../../src/domain/black76'
import { parseOptionName } from '../../src/domain/instrument'

/**
 * The watchdog's checks, as a pure function of what Derive reports for the vault subaccount. They
 * use only Derive's own numbers (margin_watch, the subaccount's fills) and the allowlist, never the
 * keeper's state, so a keeper bug or a stolen keeper key shows up here.
 *
 * Every finding is critical: when armed, any one of them revokes the keeper key and halts the vault.
 */

export interface Limits {
  /** Largest fall in subaccount value from its trailing-24h high, as a fraction. */
  maxDrawdown24h: number
  /** Worst a fill may be versus Derive's mark, in implied-vol points. */
  maxFillOffPts: number
  /** No option the strategy trades runs past ~50 days; anything further out is not ours. */
  maxOptionDays: number
}

export const DEFAULT_LIMITS: Limits = { maxDrawdown24h: 0.05, maxFillOffPts: 6, maxOptionDays: 60 }

export interface Finding {
  severity: 'critical'
  check: 'allowlist' | 'drawdown' | 'fill' | 'expiry'
  detail: string
}

export interface NavPoint {
  t: number
  v: number
}

export interface WatchInput {
  nowMs: number
  /** Underlyings the vault may hold (registry params, or the keeper's vault list as fallback). */
  assets: readonly string[]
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

export function evaluate({ nowMs, assets, margin, fills, navHistory, limits = DEFAULT_LIMITS }: WatchInput): { findings: Finding[]; navHistory: NavPoint[] } {
  const findings: Finding[] = []
  const allowed = new Set(assets)

  for (const p of margin.positions) {
    const o = p.instrument_type === 'option' ? parseOptionName(p.instrument_name) : null
    const currency = o?.currency ?? p.instrument_name.split('-')[0]!
    if (!allowed.has(currency) || (p.instrument_type !== 'option' && p.instrument_type !== 'perp')) {
      findings.push({ severity: 'critical', check: 'allowlist', detail: `holds ${p.amount} ${p.instrument_name} (${p.instrument_type}); allowed: ${assets.join(', ')} options and perps` })
    }
    if (o && (o.expiry * 1000 - nowMs) / 86_400_000 > limits.maxOptionDays) {
      findings.push({ severity: 'critical', check: 'expiry', detail: `${p.instrument_name} expires in ${Math.round((o.expiry * 1000 - nowMs) / 86_400_000)} days (strategy max ${limits.maxOptionDays})` })
    }
  }
  for (const c of margin.collaterals) {
    if (c.amount !== 0 && !SETTLEMENT.includes(c.currency) && !allowed.has(c.currency)) {
      findings.push({ severity: 'critical', check: 'allowlist', detail: `holds ${c.amount} ${c.asset_name} as collateral` })
    }
  }

  for (const f of fills) {
    const cost = fillCostPts(f)
    if (cost !== undefined && cost > limits.maxFillOffPts) {
      findings.push({ severity: 'critical', check: 'fill', detail: `${f.direction} ${f.trade_amount} ${f.instrument_name} at ${f.trade_price} vs mark ${f.mark_price}: ${cost.toFixed(1)} vol pts worse (limit ${limits.maxFillOffPts})` })
    }
  }

  const value = margin.subaccount_value
  const history = [...navHistory.filter((p) => p.t >= nowMs - 86_400_000), { t: nowMs, v: value }]
  const high = Math.max(...history.map((p) => p.v))
  if (high > 0 && (high - value) / high > limits.maxDrawdown24h) {
    findings.push({ severity: 'critical', check: 'drawdown', detail: `value ${value.toFixed(2)} is ${(((high - value) / high) * 100).toFixed(1)}% below the 24h high ${high.toFixed(2)} (limit ${limits.maxDrawdown24h * 100}%)` })
  }

  return { findings, navHistory: history }
}
