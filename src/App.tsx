import { Fragment, useMemo, useState } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { useInstruments, useOptionCurrencies, useSpot, useTickers } from './api/queries'
import { buildChain, filterChain } from './domain/chain'
import { formatPrice, priceDecimals } from './domain/format'
import { Controls, DEFAULT_CONTROLS, type ControlState } from './components/Controls'
import { DataTable } from './components/DataTable'
import { GREEK_LABELS, GreeksSurface } from './components/GreeksSurface'
import { VolSurface } from './components/VolSurface'
import { TERMINAL_THEME as theme } from './components/theme'

const pct = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2, signDisplay: 'always' })

export function App() {
  const [controls, setControls] = useState<ControlState>(DEFAULT_CONTROLS)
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
  const sideName = side === 'C' ? 'call' : 'put'
  const updated = tickers.dataUpdatedAt ? new Date(tickers.dataUpdatedAt).toLocaleTimeString() : '--:--:--'

  const flags = [
    `--asset ${asset}`,
    `--greek ${greek}`,
    `--side ${sideName}`,
    `--x ${controls.xMode === 'strike' ? 'strike' : 'ln(K/F)'}`,
    `--strikes ±${controls.strikeRange * 100}%`,
    `--min-dte ${controls.minDte}`,
    controls.logTime ? '--log-time' : '',
  ]
    .filter(Boolean)

  const placeholder = (
    <div className="plot placeholder">
      <span>
        {loading ? `> fetching ${asset} option chain from derive` : '> no options in this strike / expiry window'}
        <span className="cursor" aria-hidden="true" />
      </span>
    </div>
  )

  return (
    <div className="app">
      <header className="header">
        <div className="titlebar">
          <span className="titlebar-name">derive-surface</span>
          <span className="dim">api.derive.xyz/v3 · refresh 30s</span>
        </div>
        <div className="prompt-row">
          <p className="prompt">
            <span className="prompt-user">user@derive</span>:<span className="prompt-path">~</span>
            <span className="prompt-sign">$</span> ./surface{' '}
            {flags.map((flag) => (
              // Each flag wraps as a unit; browsers otherwise break after the leading "--".
              <Fragment key={flag}>
                <span className="flag">{flag}</span>{' '}
              </Fragment>
            ))}
            <span className="cursor" aria-hidden="true" />
          </p>
          <div className="header-stats">
            {spotPrice !== undefined && (
              <div className="stat">
                <span className="stat-label">{asset}/USD</span>
                <span className="stat-value">{formatPrice(spotPrice, decimals, true)}</span>
                {typeof change === 'number' && (
                  <span className={`stat-sub ${change >= 0 ? 'up' : 'down'}`}>{pct.format(change)} 24h</span>
                )}
              </div>
            )}
            <button type="button" className="refresh" onClick={() => queryClient.invalidateQueries()} disabled={fetching}>
              {fetching ? '[ syncing… ]' : '[ refresh ]'}
            </button>
          </div>
        </div>
      </header>

      <Controls value={controls} onChange={setControls} assets={currencies.data} />

      {error && (
        <div className="banner" role="alert">
          <span className="err-tag">ERR</span> could not load derive data: {error.message}
          {chain.length > 0 && ' · showing last good snapshot'}
        </div>
      )}

      <main className="panels">
        <section className="panel">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[1]</span> greeks::{GREEK_LABELS[greek].title.split(' ')[0]}/{sideName}
            </h2>
            <p className="caption"># interpolated between listed strikes per expiry · dots = listed instruments</p>
          </div>
          {loading || emptyWindow ? (
            placeholder
          ) : greekRoundsToZero ? (
            <div className="plot placeholder">
              <span>
                <span className="warn-tag">WARN</span> derive reports greeks to 5 decimals; {greek} rounds to 0 for
                every {asset} {sideName} shown
              </span>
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
          <div className="pane-head">
            <h2>
              <span className="pane-index">[2]</span> implied_vol::otm
            </h2>
            <p className="caption"># mark iv · puts below the forward, calls above</p>
          </div>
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

      <p className="footnote">
        # {filtered.length} options across {expiryCount} {expiryCount === 1 ? 'expiry' : 'expiries'}
        {expiryCount === 1 && ' (one expiry, so each plot is a single curve rather than a surface)'}. greeks per 1{' '}
        {asset} contract as reported by derive (black-76 on the forward): vega in usd per vol point, theta in usd per
        day.
      </p>

      <DataTable points={filtered} priceDecimals={decimals} />

      <footer className="statusbar" aria-live="polite">
        <span className={`mode ${error ? 'mode-err' : fetching ? 'mode-sync' : ''}`}>
          {error ? 'ERROR' : fetching ? 'SYNC' : 'LIVE'}
        </span>
        <span>{asset}</span>
        <span>{filtered.length} opts</span>
        <span>{expiryCount} exp</span>
        <span className="statusbar-right">upd {updated}</span>
      </footer>
    </div>
  )
}
