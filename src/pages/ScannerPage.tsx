import { useMemo, useState } from 'react'
import { useSviFeeds, useOptionTrades } from '../api/market'
import { useOptionCurrencies } from '../api/queries'
import { useChain } from '../api/useChain'
import { otmPoints } from '../domain/chain'
import { enrichTrades } from '../domain/flow'
import { formatPrice, priceDecimals } from '../domain/format'
import { expiryFlag, expiryLabel } from '../domain/instrument'
import { rankBy, scoreOptions, type RichMetric } from '../domain/richCheap'
import { sviAtmVol, sviSkew, type SviParams } from '../domain/svi'
import { Segmented } from '../components/Controls'
import { StatusBar } from '../components/StatusBar'
import { TerminalHeader } from '../components/TerminalHeader'
import { RichCheapTable } from '../components/scanner/RichCheapTable'
import { METRIC_LABELS, RichnessMap } from '../components/scanner/RichnessMap'
import { SmileChart } from '../components/scanner/SmileChart'
import { TermStructure } from '../components/scanner/TermStructure'
import { TERMINAL_THEME as theme } from '../components/theme'
import { hrefs, type Route } from '../router'

const DAY = 86_400
const TRADES_WINDOW_MS = DAY * 1000
const RANKED = 10
/** A mark this far from the fit (vol pts) counts as capped/overridden in the wings. */
const CAP_THRESHOLD = 1
const MAX_SPREADS = [2, 5, 10, Infinity]

export function ScannerPage({ route }: { route: Route & { page: 'scanner' } }) {
  const asset = route.asset ?? 'BTC'
  return <ScannerView key={asset} route={route} asset={asset} />
}

function ScannerView({ route, asset }: { route: Route; asset: string }) {
  const [expiryChoice, setExpiryChoice] = useState<number>()
  const [metric, setMetric] = useState<RichMetric>('mid')
  const [maxSpread, setMaxSpread] = useState(5)

  const currencies = useOptionCurrencies()
  const { chain, updatedAt, error: chainError } = useChain(asset)
  const svi = useSviFeeds(asset)
  const trades = useOptionTrades(asset, TRADES_WINDOW_MS)
  const nowSec = updatedAt ? updatedAt / 1000 : Date.now() / 1000

  const sviMap = useMemo(() => svi.data ?? new Map<number, SviParams>(), [svi.data])
  const scored = useMemo(
    () => scoreOptions(otmPoints(chain.filter((p) => p.dte >= 0.25)), sviMap, { nowSec, volShift: 0 }),
    [chain, sviMap, nowSec],
  )
  const expiries = useMemo(() => [...new Set(scored.map((s) => s.point.expiry))].sort((a, b) => a - b), [scored])
  const defaultExpiry = expiries.reduce<number | undefined>(
    (best, e) => (best === undefined || Math.abs(e - nowSec - 30 * DAY) < Math.abs(best - nowSec - 30 * DAY) ? e : best),
    undefined,
  )
  const expiry = expiryChoice && expiries.includes(expiryChoice) ? expiryChoice : defaultExpiry
  const selectedSvi = expiry ? sviMap.get(expiry) : undefined

  const chainByName = useMemo(() => new Map(chain.map((p) => [p.name, p])), [chain])
  const flow = useMemo(
    () => (trades.data ? enrichTrades(trades.data.rows, chainByName, nowSec) : []),
    [trades.data, chainByName, nowSec],
  )
  const expiryScored = useMemo(() => scored.filter((s) => s.point.expiry === expiry), [scored, expiry])
  const expiryTrades = useMemo(() => flow.filter((t) => t.expiry === expiry), [flow, expiry])

  // Smile range: ±2.5σ to expiry around the forward (log-symmetric), at least ±15%.
  const range = useMemo<[number, number]>(() => {
    if (!selectedSvi) return [0, 0]
    const k = Math.min(Math.max(2.5 * sviAtmVol(selectedSvi) * Math.sqrt(selectedSvi.refTau), 0.15), 0.9)
    return [selectedSvi.fwd * Math.exp(-k), selectedSvi.fwd * Math.exp(k)]
  }, [selectedSvi])

  // Wide quotes make any mid look rich or cheap; only rank/map options quoted tighter than maxSpread.
  const tradable = useMemo(
    () => (Number.isFinite(maxSpread) ? scored.filter((s) => s.spread !== undefined && s.spread <= maxSpread) : scored),
    [scored, maxSpread],
  )
  const ranked = useMemo(() => rankBy(tradable, metric, RANKED), [tradable, metric])
  const svis = useMemo(() => [...sviMap.values()].sort((a, b) => a.expiry - b.expiry), [sviMap])
  const capped = expiryScored.filter((s) => Math.abs(s.markIv - s.modelIv) > CAP_THRESHOLD).length

  const error = chainError ?? svi.error ?? trades.error
  const loading = (chain.length === 0 || !svi.data) && !error
  const decimals = priceDecimals(selectedSvi?.fwd ?? chain[0]?.index ?? 0)

  const flags = [
    `--asset ${asset}`,
    expiry ? `--expiry ${expiryFlag(expiry)}` : '',
    `--metric ${metric}`,
    Number.isFinite(maxSpread) ? `--max-spread ${maxSpread}` : '',
  ].filter(Boolean)
  const placeholder = (msg: string) => (
    <div className="plot short placeholder">
      <span>
        {msg}
        <span className="cursor" aria-hidden="true" />
      </span>
    </div>
  )
  const waitMsg = loading ? `> fetching ${asset} chain and SVI fits from derive` : `> no SVI fit published for ${asset}`

  return (
    <div className="app">
      <TerminalHeader
        route={route}
        program="./scan"
        flags={flags}
        stats={
          selectedSvi && (
            <div className="stat">
              <span className="stat-label">{expiry ? expiryLabel(expiry) : ''} ATM</span>
              <span className="stat-value">{(sviAtmVol(selectedSvi) * 100).toFixed(1)}%</span>
              <span className="stat-sub dim">skew {sviSkew(selectedSvi) >= 0 ? '+' : ''}{sviSkew(selectedSvi).toFixed(2)} pts</span>
            </div>
          )
        }
      />

      <div className="controls">
        <label className="field">
          <span className="field-label">--asset</span>
          <select value={asset} onChange={(e) => (window.location.hash = hrefs.asset('scanner', e.target.value))} disabled={!currencies.data}>
            {(currencies.data ?? [asset]).map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">--expiry</span>
          <select value={expiry ?? ''} onChange={(e) => setExpiryChoice(Number(e.target.value))} disabled={expiries.length === 0}>
            {expiries.map((e) => (
              <option key={e} value={e}>
                {expiryLabel(e)} · {((e - nowSec) / DAY).toFixed(1)}d
              </option>
            ))}
          </select>
        </label>
        <Segmented
          label="--metric"
          options={[
            { value: 'mid', label: 'mid−model' },
            { value: 'sell', label: 'bid−model' },
            { value: 'buy', label: 'model−ask' },
          ]}
          value={metric}
          onChange={setMetric}
        />
        <label className="field">
          <span className="field-label">--max-spread</span>
          <select value={maxSpread} onChange={(e) => setMaxSpread(Number(e.target.value))}>
            {MAX_SPREADS.map((m) => (
              <option key={m} value={m}>
                {Number.isFinite(m) ? `≤ ${m} vol pts` : 'any'}
              </option>
            ))}
          </select>
        </label>
      </div>

      {error && (
        <div className="banner" role="alert">
          <span className="err-tag">ERR</span> could not load derive data: {error.message}
        </div>
      )}
      {trades.data?.truncated && (
        <div className="banner banner-warn" role="status">
          <span className="warn-tag">WARN</span> more trades in the last 24h than this view loads; only the newest are shown
        </div>
      )}

      <main className="panels">
        <section className="panel">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[1]</span> smile::{expiry ? expiryFlag(expiry) : '-'}
            </h2>
            <p className="caption">
              # derive's SVI fit vs live bid–ask (grey bars), mids (blue cheap → orange rich), marks (○) and 24h trades (▲ bought ▼ sold)
              {capped > 0 && ` · ${capped} strike${capped === 1 ? '' : 's'} marked >${CAP_THRESHOLD} pt off the fit (wing caps)`}
            </p>
          </div>
          {selectedSvi && expiryScored.length > 0
            ? <SmileChart scored={expiryScored} svi={selectedSvi} trades={expiryTrades} range={range} decimals={decimals} currency={asset} theme={theme} />
            : placeholder(waitMsg)}
        </section>

        <section className="panel">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[2]</span> rich_cheap::map
            </h2>
            <p className="caption">
              # OTM options {Number.isFinite(maxSpread) ? `quoted within ${maxSpread} vol pts` : 'with a quote'} · {METRIC_LABELS[metric].title} · orange = expensive, blue = cheap
            </p>
          </div>
          {tradable.length > 0 ? <RichnessMap scored={tradable} metric={metric} theme={theme} /> : placeholder(scored.length ? '> no options quoted that tightly' : waitMsg)}
        </section>

        <section className="panel wide">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[3]</span> term::structure
            </h2>
            <p className="caption"># ATM vol and skew per expiry from the SVI fits · selected expiry highlighted</p>
          </div>
          {svis.length > 0 ? <TermStructure svis={svis} selected={expiry} theme={theme} /> : placeholder(waitMsg)}
        </section>
      </main>

      <p className="footnote">
        # model = Derive&apos;s live SVI fit (public/get_latest_signed_feeds), the curve its marks are taken from. rich/cheap
        compares quotes and trades against it — a gap is where the market disagrees with Derive&apos;s fit, not a guaranteed edge
        (fees, size and the fit&apos;s own staleness matter). spot {selectedSvi ? formatPrice(selectedSvi.fwd, decimals) : '–'} forward.
      </p>

      {ranked.top.length > 0 && (
        <RichCheapTable top={ranked.top} bottom={ranked.bottom} metric={metric} onPick={(e) => setExpiryChoice(e)} />
      )}

      <StatusBar
        error={!!error}
        items={[asset, `${tradable.length}/${scored.length} scored`, `${flow.length} trades 24h`, `${svis.length} fits`]}
        updatedAt={updatedAt}
      />
    </div>
  )
}
