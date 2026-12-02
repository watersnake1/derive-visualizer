import { useMemo, useState } from 'react'
import { useOptionCurrencies } from '../api/queries'
import { useChain } from '../api/useChain'
import { formatPrice, priceDecimals } from '../domain/format'
import { linspace } from '../domain/grid'
import { expectedMove, priceRange } from '../domain/payoff'
import {
  capital,
  greekAttribution,
  modelGreeks,
  strikePnl,
  strikeStats,
  strikesNearForward,
  toUnits,
  type Direction,
  type EntryMode,
  type Market,
  type Units,
} from '../domain/strikePnl'
import type { OptionPoint, OptionType } from '../domain/types'
import { expiryLabel } from '../domain/vault'
import { Segmented } from '../components/Controls'
import { StatusBar } from '../components/StatusBar'
import { TerminalHeader } from '../components/TerminalHeader'
import { PayoffCompare } from '../components/pnl/PayoffCompare'
import { PayoffHeatmap } from '../components/pnl/PayoffHeatmap'
import { ScenarioAttribution } from '../components/pnl/ScenarioAttribution'
import { StrikeChips } from '../components/pnl/StrikeChips'
import { StrikeScorecard } from '../components/pnl/StrikeScorecard'
import { StrikeTable } from '../components/pnl/StrikeTable'
import { strikeRamp, TERMINAL_THEME as theme } from '../components/theme'
import { hrefs, type Route } from '../router'

const DAY = 86_400
const YEAR = 365 * DAY
const GRID_POINTS = 241
const DEFAULT_SELECTED = 6
const MAX_SELECTED = 8
const DEFAULT_ASSET = 'BTC'

type HorizonKey = 'today' | '1' | '3' | '7' | 'expiry'

export function PnlPage({ route }: { route: Route & { page: 'pnl' } }) {
  const asset = route.asset ?? DEFAULT_ASSET
  // Keyed so expiry / strike choices reset when switching assets.
  return <PnlView key={asset} route={route} asset={asset} />
}

function PnlView({ route, asset }: { route: Route; asset: string }) {
  const [expiryChoice, setExpiryChoice] = useState<number>()
  const [side, setSide] = useState<OptionType>('C')
  const [dir, setDir] = useState<Direction>('long')
  const [entry, setEntry] = useState<EntryMode>('mark')
  const [units, setUnits] = useState<Units>('usd')
  const [horizonKey, setHorizonKey] = useState<HorizonKey>('expiry')
  const [volShift, setVolShift] = useState(0)
  const [spotMovePct, setSpotMovePct] = useState(5)
  const [selection, setSelection] = useState<{ key: string; strikes: number[] }>()

  const currencies = useOptionCurrencies()
  const { chain, updatedAt, error } = useChain(asset)
  const nowSec = updatedAt ? updatedAt / 1000 : Date.now() / 1000

  // Expiries at least half a day out; default to the one closest to 30 days.
  const expiries = useMemo(
    () => [...new Set(chain.filter((p) => p.dte >= 0.5).map((p) => p.expiry))].sort((a, b) => a - b),
    [chain],
  )
  const defaultExpiry = expiries.reduce<number | undefined>(
    (best, e) => (best === undefined || Math.abs(e - nowSec - 30 * DAY) < Math.abs(best - nowSec - 30 * DAY) ? e : best),
    undefined,
  )
  const expiry = expiryChoice && expiries.includes(expiryChoice) ? expiryChoice : defaultExpiry

  const sidePoints = useMemo(
    () =>
      chain
        .filter((p) => p.expiry === expiry && p.type === side && p.markIv > 0)
        .sort((a, b) => a.strike - b.strike),
    [chain, expiry, side],
  )
  const spot = sidePoints[0]?.index
  const yearsToExpiry = expiry ? Math.max((expiry - nowSec) / YEAR, 2 / 365) : 0
  const atm = sidePoints.reduce<OptionPoint | undefined>(
    (best, p) => (!best || Math.abs(Math.log(p.strike / p.forward)) < Math.abs(Math.log(best.strike / best.forward)) ? p : best),
    undefined,
  )
  const atmVol = atm?.markIv ?? 0.6

  // Strikes worth comparing: about ±2.5σ to expiry around spot (all of them if that leaves too few).
  const windowPoints = useMemo(() => {
    if (spot === undefined) return []
    const k = Math.min(Math.max(2.5 * atmVol * Math.sqrt(yearsToExpiry), 0.1), 0.8)
    const inside = sidePoints.filter((p) => p.strike >= spot * (1 - k) && p.strike <= spot * (1 + k))
    return inside.length >= 3 ? inside : sidePoints
  }, [sidePoints, spot, atmVol, yearsToExpiry])

  const selKey = `${expiry}:${side}`
  const defaultSelected = useMemo(() => strikesNearForward(windowPoints, DEFAULT_SELECTED), [windowPoints])
  const selected = selection?.key === selKey ? selection.strikes : defaultSelected
  const toggleStrike = (k: number) => {
    const next = selected.includes(k) ? selected.filter((s) => s !== k) : [...selected, k].sort((a, b) => a - b)
    if (next.length >= 1 && next.length <= MAX_SELECTED) setSelection({ key: selKey, strikes: next })
  }
  const selectedPoints = windowPoints.filter((p) => selected.includes(p.strike))

  const dte = expiry ? (expiry - nowSec) / DAY : 0
  const horizons: { key: HorizonKey; label: string; days: number }[] = [
    { key: 'today', label: 'today', days: 0 },
    ...([1, 3, 7] as const).filter((d) => d < dte).map((d) => ({ key: String(d) as HorizonKey, label: `+${d}d`, days: d })),
    { key: 'expiry', label: 'expiry', days: dte },
  ]
  const horizon = horizons.find((h) => h.key === horizonKey) ?? horizons[horizons.length - 1]!
  const atSec = horizon.key === 'expiry' && expiry ? expiry : nowSec + horizon.days * DAY

  const market = useMemo<Market | undefined>(
    () => (spot === undefined ? undefined : { nowSec, spot, volShift }),
    [nowSec, spot, volShift],
  )

  const grid = useMemo(() => {
    if (spot === undefined) return []
    const [lo, hi] = priceRange(spot, atmVol, yearsToExpiry, windowPoints.map((p) => p.strike))
    return linspace(lo, hi, GRID_POINTS)
  }, [spot, atmVol, yearsToExpiry, windowPoints])

  // P&L curves for every strike in the window (heatmap) — the compare chart picks the selected ones.
  const curves = useMemo(() => {
    if (!market) return new Map<number, number[]>()
    return new Map(
      windowPoints.map((p) => {
        const cap = capital(p, dir, entry)
        return [p.strike, grid.map((s) => toUnits(strikePnl(p, dir, entry, s, atSec, market), units, cap))]
      }),
    )
  }, [windowPoints, grid, dir, entry, units, atSec, market])

  const rows = useMemo(
    () =>
      market
        ? windowPoints.map((p) => ({
            point: p,
            stats: strikeStats(p, dir, entry, market),
            greeks: modelGreeks(p, market),
            selected: selected.includes(p.strike),
          }))
        : [],
    [windowPoints, dir, entry, market, selected],
  )

  const sign = dir === 'long' ? 1 : -1
  const ramp = strikeRamp(selectedPoints.length)
  const yTitle =
    units === 'usd' ? 'P&L per contract (USD)' : dir === 'long' ? 'return on premium (%)' : 'return on capital (%)'
  const yFormat = units === 'usd' ? '$,.4~g' : '+.1f'
  const decimals = priceDecimals(spot ?? 0)
  const band = market ? expectedMove(market.spot, atmVol, Math.max((atSec - nowSec) / YEAR, 1 / 365)) : ([0, 0] as [number, number])
  const loading = chain.length === 0 && !error

  const attribution = useMemo(
    () =>
      market
        ? selectedPoints.map((p) => {
            const a = greekAttribution(p, dir, market, { spotMovePct, volPts: volShift, days: horizon.days })
            const cap = capital(p, dir, entry)
            const u = (v: number) => toUnits(v, units, cap)
            return {
              label: `${formatPrice(p.strike, decimals)}${p.type}`,
              attribution: { delta: u(a.delta), gamma: u(a.gamma), vega: u(a.vega), theta: u(a.theta), approx: u(a.approx), full: u(a.full) },
            }
          })
        : [],
    [selectedPoints, dir, market, spotMovePct, volShift, horizon.days, entry, units, decimals],
  )

  const flags = [
    `--asset ${asset}`,
    expiry ? `--expiry ${expiryLabel(expiry).toLowerCase().replace(' ', '')}` : '',
    `--side ${side === 'C' ? 'call' : 'put'}`,
    `--dir ${dir}`,
    `--entry ${entry}`,
    `--units ${units}`,
    `--horizon ${horizon.label}`,
    `--vol-shift ${volShift >= 0 ? '+' : ''}${volShift}`,
  ].filter(Boolean)

  const placeholder = (msg: string, tall = false) => (
    <div className={`plot ${tall ? 'tall' : 'short'} placeholder`}>
      <span>
        {msg}
        <span className="cursor" aria-hidden="true" />
      </span>
    </div>
  )
  const ready = !loading && market && windowPoints.length > 0
  const waitMsg = loading ? `> fetching ${asset} option chain from derive` : `> no ${asset} ${side === 'C' ? 'calls' : 'puts'} listed for this expiry`

  return (
    <div className="app">
      <TerminalHeader
        route={route}
        program="./pnl"
        flags={flags}
        stats={
          spot !== undefined && (
            <div className="stat">
              <span className="stat-label">{asset}/USD</span>
              <span className="stat-value">{formatPrice(spot, decimals, true)}</span>
              <span className="stat-sub dim">
                atm iv {(atmVol * 100).toFixed(1)}% · {dte.toFixed(1)}d
              </span>
            </div>
          )
        }
      />

      <div className="controls">
        <label className="field">
          <span className="field-label">--asset</span>
          <select value={asset} onChange={(e) => (window.location.hash = hrefs.pnl(e.target.value))} disabled={!currencies.data}>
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
        <Segmented label="--side" options={[{ value: 'C', label: 'call' }, { value: 'P', label: 'put' }]} value={side} onChange={setSide} />
        <Segmented label="--dir" options={[{ value: 'long', label: 'long' }, { value: 'short', label: 'short' }]} value={dir} onChange={setDir} />
        <Segmented label="--entry" options={[{ value: 'mark', label: 'mark' }, { value: 'cross', label: 'cross' }]} value={entry} onChange={setEntry} />
        <Segmented label="--units" options={[{ value: 'usd', label: 'usd' }, { value: 'pct', label: '%' }]} value={units} onChange={setUnits} />
        <Segmented label="--horizon" options={horizons.map((h) => ({ value: h.key, label: h.label }))} value={horizon.key} onChange={setHorizonKey} />
        <label className="field slider">
          <span className="field-label">
            --vol-shift <span className="slider-value">{volShift >= 0 ? '+' : ''}{volShift} pts</span>
          </span>
          <input type="range" min={-20} max={20} step={1} value={volShift} onChange={(e) => setVolShift(Number(e.target.value))} aria-label="Implied vol shift in vol points" />
        </label>
      </div>

      {error && (
        <div className="banner" role="alert">
          <span className="err-tag">ERR</span> could not load derive data: {error.message}
        </div>
      )}

      <section className="panel strikes-panel">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[0]</span> strikes::compare
          </h2>
          <p className="caption">
            # pick up to {MAX_SELECTED} {side === 'C' ? 'calls' : 'puts'} to compare · window ≈ ±2.5σ to expiry around spot
          </p>
        </div>
        <StrikeChips
          strikes={windowPoints.map((p) => p.strike)}
          selected={selected}
          max={MAX_SELECTED}
          decimals={decimals}
          suffix={side}
          onToggle={toggleStrike}
        />
      </section>

      <main className="panels">
        <section className="panel">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[1]</span> payoff::compare
            </h2>
            <p className="caption">
              # {dir} {side === 'C' ? 'call' : 'put'} P&L at {horizon.label === 'expiry' ? 'expiry' : horizon.label} vs {asset} price · darker = lower strike · shaded = ±1σ
            </p>
          </div>
          {ready ? (
            <PayoffCompare
              series={selectedPoints.map((p, i) => ({ strike: p.strike, color: ramp[i]!, y: curves.get(p.strike) ?? [] }))}
              grid={grid}
              spot={spot!}
              band={band}
              side={side}
              yTitle={yTitle}
              yFormat={yFormat}
              currency={asset}
              decimals={decimals}
              theme={theme}
            />
          ) : (
            placeholder(waitMsg)
          )}
        </section>

        <section className="panel">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[2]</span> payoff::heatmap
            </h2>
            <p className="caption"># every strike × {asset} price · blue gain, orange loss · white line = breakeven</p>
          </div>
          {ready ? (
            <PayoffHeatmap
              strikes={windowPoints.map((p) => p.strike)}
              grid={grid}
              z={windowPoints.map((p) => curves.get(p.strike) ?? [])}
              spot={spot!}
              side={side}
              zTitle={units === 'usd' ? 'P&L (USD)' : yTitle}
              zFormat={yFormat}
              currency={asset}
              decimals={decimals}
              theme={theme}
            />
          ) : (
            placeholder(waitMsg)
          )}
        </section>

        <section className="panel">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[3]</span> strike::scorecard
            </h2>
            <p className="caption"># per-strike cost, breakeven, odds, decay and vol exposure for a {dir} position · big dots = compared</p>
          </div>
          {ready ? (
            <StrikeScorecard
              rows={rows.map((r) => ({
                strike: r.point.strike,
                entry: r.stats.entry,
                breakevenPct: r.stats.breakevenPct,
                pop: r.stats.pop,
                thetaPctPerDay: r.stats.entry > 0 ? ((sign * r.greeks.theta) / r.stats.entry) * 100 : 0,
                vega: sign * r.greeks.vega,
                selected: r.selected,
              }))}
              atmStrike={atm!.strike}
              theme={theme}
            />
          ) : (
            placeholder(waitMsg, true)
          )}
        </section>

        <section className="panel">
          <div className="pane-head pane-head-row">
            <div>
              <h2>
                <span className="pane-index">[4]</span> scenario::attribution
              </h2>
              <p className="caption">
                # {asset} {spotMovePct >= 0 ? '+' : ''}{spotMovePct}% · vol {volShift >= 0 ? '+' : ''}{volShift} pts · {horizon.days.toFixed(1)}d · bars = greek terms, ◆ = full reprice
              </p>
            </div>
            <label className="field slider">
              <span className="field-label">
                --spot-move <span className="slider-value">{spotMovePct >= 0 ? '+' : ''}{spotMovePct}%</span>
              </span>
              <input type="range" min={-30} max={30} step={1} value={spotMovePct} onChange={(e) => setSpotMovePct(Number(e.target.value))} aria-label="Spot move in percent" />
            </label>
          </div>
          {ready ? (
            <ScenarioAttribution items={attribution} yTitle={units === 'usd' ? 'value change per contract (USD)' : 'value change (%)'} yFormat={yFormat} theme={theme} />
          ) : (
            placeholder(waitMsg)
          )}
        </section>
      </main>

      <p className="footnote">
        # premium-based P&L per 1 {asset} contract, excluding trading fees. repriced with black-76 at each strike's mark iv
        (sticky strike) plus the vol shift; forward moves with spot. % units: return on premium when long, on cash-secured
        strike (put) or covered forward (call) when short.
      </p>

      {ready && <StrikeTable rows={rows} decimals={decimals} />}

      <StatusBar
        error={!!error}
        items={[asset, expiry ? expiryLabel(expiry) : '–', `${windowPoints.length} strikes`, `${selected.length} compared`]}
        updatedAt={updatedAt}
      />
    </div>
  )
}
