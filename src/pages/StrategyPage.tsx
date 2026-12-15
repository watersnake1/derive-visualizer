import { useMemo, useState } from 'react'
import { LIVE_KEY, usePaperBook } from '../api/paperBook'
import { useHistoryIndex, useStrategyData } from '../api/strategy'
import { openFromProposal, openWithFills } from '../domain/paper'
import { computeSignals, returnCorrelation, type AssetSignals } from '../domain/signals'
import { DEFAULT_SETTINGS, proposalsFor, relativeValue, RV_PAIRS, SLEEVE_INFO, type AssetContext, type Proposal, type StrategySettings } from '../domain/sleeves'
import { StatusBar } from '../components/StatusBar'
import { TerminalHeader } from '../components/TerminalHeader'
import { BacktestPanel } from '../components/strategy/BacktestPanel'
import { PaperPanel } from '../components/strategy/PaperPanel'
import { TicketPanel } from '../components/strategy/TicketPanel'
import { HYPOTHETICAL_NAV, VaultAllocation } from '../components/strategy/VaultAllocation'
import { VAULTS } from '../domain/vaults'
import { formatUsd } from '../domain/format'
import { ProposalView } from '../components/strategy/ProposalView'
import { SignalHeatmap } from '../components/strategy/SignalHeatmap'
import { SleeveMatrix } from '../components/strategy/SleeveMatrix'
import { TERMINAL_THEME as theme } from '../components/theme'
import type { Route } from '../router'

function NumberField({ label, value, step, onChange, suffix }: { label: string; value: number; step: number; onChange: (v: number) => void; suffix?: string }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <span className="num-input">
        <input type="number" value={value} step={step} min={0} onChange={(e) => onChange(Math.max(0, Number(e.target.value) || 0))} />
        {suffix && <span className="dim">{suffix}</span>}
      </span>
    </label>
  )
}

export function StrategyPage({ route }: { route: Route }) {
  const [settings, setSettings] = useState<StrategySettings>(DEFAULT_SETTINGS)
  const [selectedId, setSelectedId] = useState<string>()
  const [selectedAsset, setSelectedAsset] = useState<string>()
  const live = useStrategyData()
  const index = useHistoryIndex()
  const nowMs = live.updatedAt || Date.now()

  const contexts = useMemo(() => {
    const out = new Map<string, AssetContext>()
    for (const d of live.data) {
      if (!d.history || !d.svis.length) continue
      const signals = computeSignals({ history: d.history, svis: d.svis, nowMs, chain: d.chain, flow24: d.flow24, vaultVega: d.vaultVega })
      out.set(d.asset, { signals, chain: d.chain, svis: d.svis })
    }
    return out
  }, [live.data, nowMs])

  const signals: AssetSignals[] = [...contexts.values()].map((c) => c.signals)
  const nowSec = nowMs / 1000
  const proposals = useMemo(
    () => [...contexts.values()].filter((c) => c.chain.length).flatMap((c) => proposalsFor(c, settings, nowSec)),
    [contexts, settings, nowSec],
  )
  const pairs = useMemo(
    () =>
      RV_PAIRS.flatMap(([a, b]) => {
        const ca = contexts.get(a)
        const cb = contexts.get(b)
        const ha = live.data.find((d) => d.asset === a)?.history
        const hb = live.data.find((d) => d.asset === b)?.history
        if (!ca?.chain.length || !cb?.chain.length || !ha || !hb) return []
        return relativeValue(ca, cb, returnCorrelation(ha, hb), settings, nowSec) ?? []
      }),
    [contexts, live.data, settings, nowSec],
  )

  const histories = useMemo(() => live.data.flatMap((d) => d.history ?? []), [live.data])
  const [book, updateBook] = usePaperBook()
  const [journal, updateJournal] = usePaperBook(LIVE_KEY)
  const [unitsById, setUnitsById] = useState<Record<string, number>>({})
  const quotes = useMemo(() => new Map(live.data.flatMap((d) => d.chain.map((p) => [p.name, p] as const))), [live.data])
  const spots = useMemo(
    () => new Map(live.data.flatMap((d) => { const s = d.chain[0]?.index ?? d.history?.spot.c.at(-1); return s === undefined ? [] : [[d.asset, s] as const] })),
    [live.data],
  )
  const all = [...proposals, ...pairs]
  const triggered = all.filter((p) => p.triggered)
  const fallback = (selectedAsset && (all.find((p) => p.assets.includes(selectedAsset) && p.triggered) ?? all.find((p) => p.assets.includes(selectedAsset)))) || triggered[0] || all[0]
  const selected: Proposal | undefined = all.find((p) => p.id === selectedId) ?? fallback
  const loading = live.loaded < live.total
  const units = selected ? (unitsById[selected.id] ?? selected.units) : 0

  return (
    <div className="app">
      <TerminalHeader
        route={route}
        stats={
          <div className="stat">
            <span className="stat-label">signals on</span>
            <span className="stat-value">{triggered.length}</span>
            <span className="stat-sub dim">of {all.length} candidate trades</span>
          </div>
        }
      />

      <div className="controls">
        <NumberField label="--capital" value={settings.capital} step={1000} suffix="USD" onChange={(capital) => setSettings({ ...settings, capital })} />
        <NumberField label="--risk" value={settings.riskPct} step={0.5} suffix="% max loss / trade" onChange={(riskPct) => setSettings({ ...settings, riskPct })} />
        <NumberField label="--premium" value={settings.premiumPct} step={0.25} suffix="% per convexity buy" onChange={(premiumPct) => setSettings({ ...settings, premiumPct })} />
        <p className="caption controls-note">
          # research tool, not advice · live data refreshes every 2 min · history files from{' '}
          {index.data ? new Date(index.data.generatedAt).toISOString().slice(0, 10) : '…'} (refresh with <code>pnpm record</code>)
        </p>
      </div>

      {live.errors.length > 0 && (
        <div className="banner" role="alert">
          <span className="err-tag">ERR</span> {live.errors.length} request{live.errors.length === 1 ? '' : 's'} failed: {live.errors[0]!.message}
        </div>
      )}

      <section className="panel">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[1]</span> signals::heatmap
          </h2>
          <p className="caption"># each signal vs that asset&apos;s own history · orange = high / rich, blue = low / cheap · hover a header for its definition · click a row</p>
        </div>
        {signals.length ? (
          <SignalHeatmap rows={signals} selected={selected?.assets[0]} onSelect={(a) => { setSelectedAsset(a); setSelectedId(undefined) }} theme={theme} />
        ) : (
          <div className="plot short placeholder">
            <span>
              {`> loading ${live.total} assets (${live.loaded}/${live.total})`}
              <span className="cursor" aria-hidden="true" />
            </span>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[2]</span> sleeves::triggers
          </h2>
          <p className="caption">
            # ● every check passes · ○ n/m checks pass · hover for the checks, click to inspect · {SLEEVE_INFO.execution.title}: applied to every leg below
          </p>
        </div>
        <SleeveMatrix assets={signals.map((s) => s.asset)} proposals={proposals} pairs={pairs} selected={selected?.id} onSelect={setSelectedId} />
        {loading && <p className="caption pane-sub"># {live.loaded}/{live.total} assets loaded…</p>}
      </section>

      <section className="panel">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[3]</span> trade::{selected ? selected.sleeve : '-'}
          </h2>
          <p className="caption"># fills at the live bid/ask · greeks per unit · stress is an instant shock</p>
        </div>
        {selected ? (
          <ProposalView
            p={selected}
            theme={theme}
            units={units}
            onUnits={(u) => setUnitsById({ ...unitsById, [selected.id]: u })}
            onPaperTrade={(u) => updateBook((b) => ({ ...b, positions: [...b.positions, openFromProposal(selected, u, Date.now())] }))}
          />
        ) : <div className="plot short placeholder"><span>{'> no candidate trades yet'}<span className="cursor" aria-hidden="true" /></span></div>}
      </section>

      <section className="panel">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[4]</span> backtest::sleeves
          </h2>
          <p className="caption"># every sleeve replayed day by day on the reconstructed history, using only data available at the time</p>
        </div>
        {histories.length ? <BacktestPanel histories={histories} theme={theme} /> : <div className="plot short placeholder"><span>{'> loading history'}<span className="cursor" aria-hidden="true" /></span></div>}
      </section>

      <section className="panel">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[5]</span> paper::portfolio
          </h2>
          <p className="caption"># paper positions marked to the live chain · exit alerts follow each sleeve&apos;s rules · limits: open risk ≤ 10% of capital, ≤ 60% in one bucket</p>
        </div>
        <PaperPanel book={book} update={updateBook} quotes={quotes} spots={spots} nowMs={nowMs} settings={settings} theme={theme} />
      </section>

      <section className="panel">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[6]</span> execution::ticket
          </h2>
          <p className="caption"># the selected trade as exchange-ready orders with a pre-trade checklist · for small, manual live trading</p>
        </div>
        {selected ? (
          <TicketPanel
            p={selected}
            units={units}
            specs={live.specs}
            settings={settings}
            journal={journal}
            onRecord={(fills) => updateJournal((b) => ({ ...b, positions: [...b.positions, openWithFills(selected, units, fills, Date.now())] }))}
          />
        ) : (
          <div className="plot short placeholder"><span>{'> select a trade in [2]'}<span className="cursor" aria-hidden="true" /></span></div>
        )}
      </section>

      <section className="panel">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[7]</span> live::journal
          </h2>
          <p className="caption"># positions you actually traded, at your recorded fills · marked to the live chain like the paper book · stored in this browser</p>
        </div>
        <PaperPanel kind="live journal" book={journal} update={updateJournal} quotes={quotes} spots={spots} nowMs={nowMs} settings={settings} theme={theme} />
      </section>

      <section className="panel">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[8]</span> vaults::allocation
          </h2>
          <p className="caption">
            # hypothetical: what each vault would hold if {formatUsd(HYPOTHETICAL_NAV)} landed right now · each asset holds the bull or bear book for its
            trend · the keeper&apos;s own cycle on an empty book · a snapshot, not tracked over time · nothing is traded
          </p>
        </div>
        <div className="vault-alloc-grid">
          {Object.values(VAULTS).map((v) => (
            <VaultAllocation key={v.name} vault={v} data={live.data} specs={live.specs} nowMs={nowMs} />
          ))}
        </div>
      </section>

      <p className="footnote">
        # sleeves: sell vol (iron condor when vol is rich), buy convexity (straddle or cheap-wing spread when vol is cheap), skew (risk reversal when put
        skew is stretched), calendar (sell inverted front month), relative value (vega-neutral pair), execution (every leg checked against Derive&apos;s model
        and the book). thresholds use z-scores where an asset has ≥15 days of history, raw levels otherwise.
      </p>

      <StatusBar error={live.errors.length > 0} items={['strategy', `${live.loaded}/${live.total} assets`, `${triggered.length} signals`]} updatedAt={live.updatedAt} />
    </div>
  )
}
