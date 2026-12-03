import { modelGreeks, type Market } from './strikePnl'
import { sviVol, type SviParams } from './svi'
import type { OptionPoint } from './types'

/**
 * - `mid`: mid IV − model IV. Positive = the market prices the option above Derive's fit (rich).
 * - `sell`: bid IV − model IV. Positive = you can sell at the bid above model.
 * - `buy`: model IV − ask IV. Positive = you can buy at the ask below model.
 */
export type RichMetric = 'mid' | 'sell' | 'buy'

export interface ScoredOption {
  point: OptionPoint
  /** Vol fields in vol points (45.3 = 45.3%). */
  modelIv: number
  markIv: number
  bidIv?: number
  askIv?: number
  midIv?: number
  spread?: number
  richness?: number
  sellEdge?: number
  buyEdge?: number
  /** USD per contract per vol point (model). */
  vega: number
}

/** Score options against the SVI model of their expiry. Options without a model are skipped. */
export function scoreOptions(points: OptionPoint[], sviByExpiry: Map<number, SviParams>, market: Omit<Market, 'spot'>): ScoredOption[] {
  return points.flatMap((p) => {
    const svi = sviByExpiry.get(p.expiry)
    if (!svi) return []
    const modelIv = sviVol(svi, p.strike) * 100
    const bidIv = p.bidIv > 0 ? p.bidIv * 100 : undefined
    const askIv = p.askIv > 0 ? p.askIv * 100 : undefined
    const midIv = bidIv !== undefined && askIv !== undefined ? (bidIv + askIv) / 2 : undefined
    return [
      {
        point: p,
        modelIv,
        markIv: p.markIv * 100,
        bidIv,
        askIv,
        midIv,
        spread: midIv !== undefined ? askIv! - bidIv! : undefined,
        richness: midIv !== undefined ? midIv - modelIv : undefined,
        sellEdge: bidIv !== undefined ? bidIv - modelIv : undefined,
        buyEdge: askIv !== undefined ? modelIv - askIv : undefined,
        vega: modelGreeks(p, { ...market, spot: p.index }).vega,
      },
    ]
  })
}

export function metricValue(s: ScoredOption, metric: RichMetric): number | undefined {
  return metric === 'mid' ? s.richness : metric === 'sell' ? s.sellEdge : s.buyEdge
}

/** Largest positive and most negative scores for a metric. */
export function rankBy(scored: ScoredOption[], metric: RichMetric, n: number) {
  const valued = scored.filter((s) => metricValue(s, metric) !== undefined)
  const sorted = [...valued].sort((a, b) => metricValue(b, metric)! - metricValue(a, metric)!)
  return { top: sorted.slice(0, n), bottom: sorted.slice(-n).reverse() }
}
