/**
 * Decimal places that keep roughly four significant digits for prices near `ref`:
 * 0 for BTC (~60,000), 2 for SOL (~70), 6 for PUMP (~0.003).
 */
export function priceDecimals(ref: number): number {
  if (!(ref > 0)) return 2
  return Math.min(8, Math.max(0, 3 - Math.floor(Math.log10(ref))))
}

export function formatPrice(value: number, decimals: number, currency = false): string {
  return new Intl.NumberFormat('en-US', {
    ...(currency && { style: 'currency', currency: 'USD' }),
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  }).format(value)
}

/** USD amounts of any size: whole dollars from $1,000, cents above $1, 3 significant digits below. */
export function formatUsd(value: number, signed = false): string {
  const abs = Math.abs(value)
  const digits =
    abs >= 1000 ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : abs >= 1 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumSignificantDigits: 3 }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    ...digits,
    signDisplay: signed ? 'exceptZero' : 'auto',
  }).format(value)
}
