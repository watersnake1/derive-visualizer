import { useMemo } from 'react'
import { buildChain } from '../domain/chain'
import { useInstruments, useSpot, useTickers } from './queries'

/** Live option chain and spot for one currency. Pass undefined to stay idle. */
export function useChain(currency: string | undefined) {
  const ccy = currency ?? ''
  const instruments = useInstruments(ccy, currency !== undefined)
  const tickers = useTickers(ccy, currency !== undefined ? instruments.data : undefined)
  const spot = useSpot(ccy, currency !== undefined)

  const chain = useMemo(
    () =>
      instruments.data && tickers.data ? buildChain(instruments.data, tickers.data, tickers.dataUpdatedAt) : [],
    [instruments.data, tickers.data, tickers.dataUpdatedAt],
  )
  return {
    chain,
    spot: spot.data,
    spotPrice: spot.data?.spot_price ?? chain[0]?.index,
    updatedAt: tickers.dataUpdatedAt,
    error: instruments.error ?? tickers.error ?? spot.error,
  }
}
