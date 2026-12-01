import { useMemo, useState } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { useInstruments, useSpot, useTickers } from './api/queries'
import { buildChain, filterChain } from './domain/chain'
import { Controls, DEFAULT_CONTROLS, type ControlState } from './components/Controls'
import { DataTable } from './components/DataTable'
import { GREEK_LABELS, GreeksSurface } from './components/GreeksSurface'
import { VolSurface } from './components/VolSurface'
import { plotTheme, useColorScheme } from './components/theme'

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const pct = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2, signDisplay: 'always' })

export function App() {
  const [controls, setControls] = useState<ControlState>(DEFAULT_CONTROLS)
  const scheme = useColorScheme()
  const theme = useMemo(() => plotTheme(scheme), [scheme])
  const queryClient = useQueryClient()
  const fetching = useIsFetching() > 0

  const instruments = useInstruments(controls.asset)
  const tickers = useTickers(controls.asset, instruments.data)
  const spot = useSpot(controls.asset)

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

  const error = instruments.error ?? tickers.error ?? spot.error
  const expiryCount = new Set(filtered.map((p) => p.expiry)).size
  const change =
    spot.data?.spot_price_24h && spot.data.spot_price / spot.data.spot_price_24h - 1
  const loading = chain.length === 0 && !error

  return (
    <div className="app">
      <header className="header">
        <div>
          <h1>{controls.asset} options surface</h1>
          <p className="muted">Live data from Derive · refreshes every 30s</p>
        </div>
        <div className="header-stats">
          {spotPrice !== undefined && (
            <div className="stat">
              <span className="stat-label">{controls.asset} spot</span>
              <span className="stat-value">{usd.format(spotPrice)}</span>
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

      <Controls value={controls} onChange={setControls} />

      {error && (
        <div className="banner" role="alert">
          ⚠ Could not load Derive data: {error.message}
          {chain.length > 0 && ' · showing last good snapshot'}
        </div>
      )}

      <main className="panels">
        <section className="panel">
          <h2>
            {GREEK_LABELS[controls.greek].title} · {controls.side === 'C' ? 'calls' : 'puts'}
          </h2>
          <p className="muted caption">
            Surface interpolated between listed strikes per expiry; dots are listed instruments.
          </p>
          {loading ? (
            <div className="plot placeholder">Loading Derive data…</div>
          ) : (
            <GreeksSurface
              points={filtered}
              greek={controls.greek}
              side={controls.side}
              xMode={controls.xMode}
              logTime={controls.logTime}
              theme={theme}
            />
          )}
        </section>
        <section className="panel">
          <h2>Implied volatility · OTM</h2>
          <p className="muted caption">Mark IV, puts below the forward and calls above.</p>
          {loading ? (
            <div className="plot placeholder">Loading Derive data…</div>
          ) : (
            <VolSurface points={filtered} xMode={controls.xMode} logTime={controls.logTime} theme={theme} />
          )}
        </section>
      </main>

      <p className="muted footnote">
        {filtered.length} options across {expiryCount} expiries shown. Greeks per 1 {controls.asset} contract, as
        reported by Derive (Black-76 on the forward): vega in USD per vol point, theta in USD per day.
      </p>

      <DataTable points={filtered} />
    </div>
  )
}
