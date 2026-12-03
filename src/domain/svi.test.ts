import { describe, expect, it } from 'vitest'
import { signedFeedsSchema, tickersSchema } from '../api/schemas'
import feedsJson from '../__fixtures__/svi-feeds-btc.json'
import tickersJson from '../__fixtures__/tickers-svi-20261225.json'
import { sviAtmVol, sviFromFeed, sviSkew, sviVol } from './svi'

const feeds = signedFeedsSchema.parse(feedsJson).vol_data.BTC!
const svi = sviFromFeed(feeds['1798185600']!)
const { tickers } = tickersSchema.parse(tickersJson)

describe('sviVol', () => {
  it("reproduces Derive's mark IV (captured at the same time as the feed)", () => {
    for (const [name, t] of Object.entries(tickers)) {
      const strike = Number(name.split('-')[2])
      const diff = Math.abs(sviVol(svi, strike) - t.option_pricing!.i)
      // Calls match the fit; put marks sit within a few hundredths of a vol point of it.
      expect(diff).toBeLessThan(name.endsWith('-C') ? 0.0005 : 0.001)
    }
  })

  it('has a put skew for BTC (vol higher below the forward)', () => {
    expect(sviSkew(svi)).toBeGreaterThan(0)
    expect(sviAtmVol(svi)).toBeCloseTo(sviVol(svi, svi.fwd), 12)
  })
})
