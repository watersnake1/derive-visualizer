import { useMemo, useState } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { useInstruments, useOptionCurrencies, useSpot, useTickers } from './api/queries'
import { buildChain, filterChain } from './domain/chain'
import { formatPrice, priceDecimals } from './domain/format'
import { Controls, DEFAULT_CONTROLS, type ControlState } from './components/Controls'
import { DataTable } from './components/DataTable'
import { GREEK_LABELS, GreeksSurface } from './components/GreeksSurface'
import { VolSurface } from './components/VolSurface'
import { plotTheme, useColorScheme } from './components/theme'

const pct = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2, signDisplay: 'always' })

export function App() {
  const [controls, setControls] = useState<ControlState>(DEFAULT_CONTROLS)
  const scheme = useColorScheme()
  const theme = useMemo(() => plotTheme(scheme), [scheme])
  const queryClient = useQueryClient()
  const fetching = useIsFetching() > 0
  const { asset, greek, side } = controls

  const currencies = useOptionCurrencies()
  const instruments = useInstruments(asset)
  const tickers = useTickers(asset, instruments.data)
  const spot = useSpot(asset)

  const chain = useMemo(
    () =>
      instruments.data && tickers.data ? buildChain(instruments.data, tickers.data, tickers.dataUpdatedAt) : [],
    [instruments.data, tickers.data, tickers.dataUpdatedAt],
  )
  const spotPrice = spot.data?.spot_price ?? chain[0]?.index
  const filtered = useMemo(
    () =>
      spotPrice
        ? filterChain(chain, spotPrice, { minDte: controls.minDte, strikeRange: controls.strikeRange })
        : [],
    [chain, spotPrice, controls.minDte, controls.strikeRange],
  )
  const decimals = priceDecimals(spotPrice ?? 0)

  const error = instruments.error ?? tickers.error ?? spot.error ?? currencies.error
  const expiryCount = new Set(filtered.map((p) => p.expiry)).size
  const change = spot.data?.spot_price_24h && spot.data.spot_price / spot.data.spot_price_24h - 1
  const loading = chain.length === 0 && !error
  const emptyWindow = !loading && filtered.length === 0
  const sidePoints = filtered.filter((p) => p.type === side)
  // Derive rounds greeks to 5 decimals, which zeroes vega/theta on very low-priced assets.
  const greekRoundsToZero = sidePoints.length > 0 && sidePoints.every((p) => p[greek] === 0)

  const placeholder = (
    <div className="plot placeholder">
      {loading ? `Loading ${asset} options from Derive…` : 'No options in this strike / expiry window.'}
    </div>
  )

  return (
    <div className="app">
      <header className="header">
        <div>
          <h1>{asset} options surface</h1>
          <p className="muted">Live data from Derive · refreshes every 30s</p>
        </div>
        <div className="header-stats">
          {spotPrice !== undefined && (
            <div className="stat">
              <span className="stat-label">{asset} spot</span>
              <span className="stat-value">{formatPrice(spotPrice, decimals, true)}</span>
              {typeof change === 'number' && <span className="stat-sub">{pct.format(change)} 24h</span>}
            </div>
          )}
          <div className="stat">
            <span className="stat-label">Updated</span>
            <span className="stat-value small">
              {tickers.dataUpdatedAt ? new Date(tickers.dataUpdatedAt).toLocaleTimeString() : '–'}
            </span>
          </div>
          <button type="button" className="refresh" onClick={() => queryClient.invalidateQueries()} disabled={fetching}>
            {fetching ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </header>

      <Controls value={controls} onChange={setControls} assets={currencies.data} />

      {error && (
        <div className="banner" role="alert">
          ⚠ Could not load Derive data: {error.message}
          {chain.length > 0 && ' · showing last good snapshot'}
        </div>
      )}

      <main className="panels">
        <section className="panel">
          <h2>
            {GREEK_LABELS[greek].title} · {side === 'C' ? 'calls' : 'puts'}
          </h2>
          <p className="muted caption">
            Surface interpolated between listed strikes per expiry; dots are listed instruments.
          </p>
          {loading || emptyWindow ? (
            placeholder
          ) : greekRoundsToZero ? (
            <div className="plot placeholder">
              Derive reports greeks to 5 decimals, so {GREEK_LABELS[greek].title.split(' ')[0]!.toLowerCase()} rounds to
              0 for every {asset} {side === 'C' ? 'call' : 'put'} shown.
            </div>
          ) : (
            <GreeksSurface
              points={filtered}
              greek={greek}
              side={side}
              xMode={controls.xMode}
              logTime={controls.logTime}
              theme={theme}
              strikeDecimals={decimals}
            />
          )}
        </section>
        <section className="panel">
          <h2>Implied volatility · OTM</h2>
          <p className="muted caption">Mark IV, puts below the forward and calls above.</p>
          {loading || emptyWindow ? (
            placeholder
          ) : (
            <VolSurface
              points={filtered}
              xMode={controls.xMode}
              logTime={controls.logTime}
              theme={theme}
              strikeDecimals={decimals}
            />
          )}
        </section>
      </main>

      <p className="muted footnote">
        {filtered.length} options across {expiryCount} {expiryCount === 1 ? 'expiry' : 'expiries'} shown
        {expiryCount === 1 && ' (one expiry, so each plot is a single curve rather than a surface)'}. Greeks per 1{' '}
        {asset} contract, as reported by Derive (Black-76 on the forward): vega in USD per vol point, theta in USD per
        day.
      </p>

      <DataTable points={filtered} priceDecimals={decimals} />
    </div>
  )
}
