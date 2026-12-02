import { useMemo, useState } from 'react'
import { useOptionCurrencies } from '../api/queries'
import { useChain } from '../api/useChain'
import { filterChain } from '../domain/chain'
import { formatPrice, priceDecimals } from '../domain/format'
import { Controls, DEFAULT_CONTROLS, type ControlState } from '../components/Controls'
import { DataTable } from '../components/DataTable'
import { GREEK_LABELS, GreeksSurface } from '../components/GreeksSurface'
import { StatusBar } from '../components/StatusBar'
import { TerminalHeader } from '../components/TerminalHeader'
import { VolSurface } from '../components/VolSurface'
import { TERMINAL_THEME as theme } from '../components/theme'
import type { Route } from '../router'

const pct = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2, signDisplay: 'always' })

export function SurfacePage({ route }: { route: Route }) {
  const [controls, setControls] = useState<ControlState>(DEFAULT_CONTROLS)
  const { asset, greek, side } = controls

  const currencies = useOptionCurrencies()
  const { chain, spot, spotPrice, updatedAt, error: chainError } = useChain(asset)
  const filtered = useMemo(
    () =>
      spotPrice
        ? filterChain(chain, spotPrice, { minDte: controls.minDte, strikeRange: controls.strikeRange })
        : [],
    [chain, spotPrice, controls.minDte, controls.strikeRange],
  )
  const decimals = priceDecimals(spotPrice ?? 0)

  const error = chainError ?? currencies.error
  const expiryCount = new Set(filtered.map((p) => p.expiry)).size
  const change = spot?.spot_price_24h && spot.spot_price / spot.spot_price_24h - 1
  const loading = chain.length === 0 && !error
  const emptyWindow = !loading && filtered.length === 0
  const sidePoints = filtered.filter((p) => p.type === side)
  // Derive rounds greeks to 5 decimals, which zeroes vega/theta on very low-priced assets.
  const greekRoundsToZero = sidePoints.length > 0 && sidePoints.every((p) => p[greek] === 0)
  const sideName = side === 'C' ? 'call' : 'put'

  const flags = [
    `--asset ${asset}`,
    `--greek ${greek}`,
    `--side ${sideName}`,
    `--x ${controls.xMode === 'strike' ? 'strike' : 'ln(K/F)'}`,
    `--strikes ±${controls.strikeRange * 100}%`,
    `--min-dte ${controls.minDte}`,
    controls.logTime ? '--log-time' : '',
  ].filter(Boolean)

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
      <TerminalHeader
        route={route}
        program="./surface"
        flags={flags}
        stats={
          spotPrice !== undefined && (
            <div className="stat">
              <span className="stat-label">{asset}/USD</span>
              <span className="stat-value">{formatPrice(spotPrice, decimals, true)}</span>
              {typeof change === 'number' && (
                <span className={`stat-sub ${change >= 0 ? 'up' : 'down'}`}>{pct.format(change)} 24h</span>
              )}
            </div>
          )
        }
      />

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

      <StatusBar
        error={!!error}
        items={[asset, `${filtered.length} opts`, `${expiryCount} exp`]}
        updatedAt={updatedAt}
      />
    </div>
  )
}
