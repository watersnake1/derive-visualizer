import type { OptionType } from './types'

// Derive options expire at 08:00 UTC on the date in the instrument name.
const EXPIRY_HOUR_UTC = 8

export interface ParsedOption {
  currency: string
  /** Unix seconds. */
  expiry: number
  strike: number
  type: OptionType
}

/** Parse "XRP-20261204-1_02-C" → currency, expiry (unix s), strike 1.02, call. */
export function parseOptionName(name: string): ParsedOption | null {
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

/** "Dec 04" */
export function expiryLabel(expirySec: number): string {
  return new Date(expirySec * 1000).toLocaleDateString('en-US', { month: 'short', day: '2-digit', timeZone: 'UTC' })
}

/** "dec04", for CLI-style flags in the prompt. */
export function expiryFlag(expirySec: number): string {
  return expiryLabel(expirySec).toLowerCase().replace(' ', '')
}
