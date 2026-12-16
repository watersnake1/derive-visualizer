/**
 * Derive's option fee schedule (identical across the assets traded here, from the instrument fields
 * base_fee / taker_fee_rate / mark_price_fee_rate_cap): a $0.50 base fee per order plus, per contract,
 * the smaller of 0.03% of the index and 12.5% of the option price. An estimate: Derive does not
 * publish the formula, and maker fills pay a lower rate.
 */
export const BASE_FEE = 0.5
export const TAKER_RATE = 0.0003
export const FEE_CAP = 0.125

/** Taker fee for one order of `qty` contracts at `price`. */
export function orderFee(index: number, price: number, qty: number): number {
  return qty > 0 ? BASE_FEE + Math.min(TAKER_RATE * index, FEE_CAP * price) * qty : 0
}

/** Base fee spread over an order of this size (USD notional) in the backtest. */
export const REFERENCE_ORDER_USD = 10_000

/** Per-contract fee in the backtest: the taker rate plus the base fee spread over a reference order. */
export const feePerContract = (spot: number, price: number) => Math.min(TAKER_RATE * spot, FEE_CAP * price) + (BASE_FEE * spot) / REFERENCE_ORDER_USD

/** Perp taker fee: Derive charges taker_fee_rate on notional (0.03% for BTC and ETH perps). */
export const PERP_TAKER_RATE = 0.0003
