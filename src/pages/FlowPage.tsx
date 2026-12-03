import { useMemo, useState } from 'react'
import { useOptionTrades } from '../api/market'
import { useOptionCurrencies } from '../api/queries'
import { useChain } from '../api/useChain'
import { enrichTrades, flowByExpiry, flowByStrike, summarize, type FlowTrade, type Venue } from '../domain/flow'
import { expiryFlag, expiryLabel } from '../domain/instrument'
import type { OptionType } from '../domain/types'
import { Segmented } from '../components/Controls'
import { StatusBar } from '../components/StatusBar'
import { TerminalHeader } from '../components/TerminalHeader'
import { EdgeScatter } from '../components/flow/EdgeScatter'
import { FlowByExpiry } from '../components/flow/FlowByExpiry'
import { FlowByStrike } from '../components/flow/FlowByStrike'
import { FlowTiles } from '../components/flow/FlowTiles'
import { FlowTimeline } from '../components/flow/FlowTimeline'
import { TradeTape } from '../components/flow/TradeTape'
import { TERMINAL_THEME as theme } from '../components/theme'
import { hrefs, type Route } from '../router'

const HOUR_MS = 3_600_000
const WINDOWS = { '1h': HOUR_MS, '6h': 6 * HOUR_MS, '24h': 24 * HOUR_MS, '7d': 7 * 24 * HOUR_MS } as const
type WindowKey = keyof typeof WINDOWS
const MIN_PREMIUMS = [0, 100, 1_000, 10_000]

export function FlowPage({ route }: { route: Route & { page: 'flow' } }) {
  const asset = route.asset ?? 'BTC'
  return <FlowView key={asset} route={route} asset={asset} />
}

function FlowView({ route, asset }: { route: Route; asset: string }) {
  const [windowKey, setWindowKey] = useState<WindowKey>('24h')
  const [type, setType] = useState<'all' | OptionType>('all')
  const [venue, setVenue] = useState<'all' | Exclude<Venue, 'block'>>('all')
  const [minPremium, setMinPremium] = useState(0)
  const [expiryChoice, setExpiryChoice] = useState<number | 'all'>('all')

  const currencies = useOptionCurrencies()
  const { chain, updatedAt, error: chainError } = useChain(asset)
  const trades = useOptionTrades(asset, WINDOWS[windowKey])
  const nowSec = updatedAt ? updatedAt / 1000 : Date.now() / 1000

  const chainByName = useMemo(() => new Map(chain.map((p) => [p.name, p])), [chain])
  const all = useMemo(
    () => (trades.data ? enrichTrades(trades.data.rows, chainByName, nowSec) : []),
    [trades.data, chainByName, nowSec],
  )
  const expiries = useMemo(() => [...new Set(all.map((t) => t.expiry))].sort((a, b) => a - b), [all])
  const expiry = expiryChoice !== 'all' && expiries.includes(expiryChoice) ? expiryChoice : 'all'

  const shown = useMemo(
    () =>
      all.filter(
        (t: FlowTrade) =>
          (type === 'all' || t.type === type) &&
          (venue === 'all' || (venue === 'rfq' ? t.venue !== 'book' : t.venue === 'book')) &&
          t.premium >= minPremium &&
          (expiry === 'all' || t.expiry === expiry),
      ),
    [all, type, venue, minPremium, expiry],
  )
  const summary = useMemo(() => summarize(shown), [shown])
  const byStrike = useMemo(() => ({ calls: flowByStrike(shown, 'C'), puts: flowByStrike(shown, 'P') }), [shown])
  const byExpiry = useMemo(() => flowByExpiry(shown), [shown])
  const spot = chain[0]?.index ?? shown[0]?.index ?? 0

  const error = chainError ?? trades.error
  const loading = !trades.data && !error
  const flags = [
    `--asset ${asset}`,
    `--window ${windowKey}`,
    type !== 'all' ? `--type ${type === 'C' ? 'call' : 'put'}` : '',
    venue !== 'all' ? `--venue ${venue}` : '',
    minPremium > 0 ? `--min-premium ${minPremium}` : '',
    expiry !== 'all' ? `--expiry ${expiryFlag(expiry)}` : '',
  ].filter(Boolean)

  const placeholder = (msg: string) => (
    <div className="plot short placeholder">
      <span>
        {msg}
        <span className="cursor" aria-hidden="true" />
      </span>
    </div>
  )
  const empty = loading ? `> fetching ${asset} option trades from derive` : `> no ${asset} option trades match in the last ${windowKey}`

  return (
    <div className="app">
      <TerminalHeader route={route} program="./flow" flags={flags} />

      <div className="controls">
        <label className="field">
          <span className="field-label">--asset</span>
          <select value={asset} onChange={(e) => (window.location.hash = hrefs.asset('flow', e.target.value))} disabled={!currencies.data}>
            {(currencies.data ?? [asset]).map((a) => (
              <option key={a}>{a}</option>
            ))}
          </select>
        </label>
        <Segmented label="--window" options={(Object.keys(WINDOWS) as WindowKey[]).map((k) => ({ value: k, label: k }))} value={windowKey} onChange={setWindowKey} />
        <Segmented
          label="--type"
          options={[
            { value: 'all', label: 'all' },
            { value: 'C', label: 'call' },
            { value: 'P', label: 'put' },
          ]}
          value={type}
          onChange={setType}
        />
        <Segmented
          label="--venue"
          options={[
            { value: 'all', label: 'all' },
            { value: 'book', label: 'book' },
            { value: 'rfq', label: 'rfq' },
          ]}
          value={venue}
          onChange={setVenue}
        />
        <label className="field">
          <span className="field-label">--min-premium</span>
          <select value={minPremium} onChange={(e) => setMinPremium(Number(e.target.value))}>
            {MIN_PREMIUMS.map((m) => (
              <option key={m} value={m}>
                {m === 0 ? 'any' : `≥ $${m.toLocaleString('en-US')}`}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">--expiry</span>
          <select value={expiry} onChange={(e) => setExpiryChoice(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
            <option value="all">all</option>
            {expiries.map((e) => (
              <option key={e} value={e}>
                {expiryLabel(e)}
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
          <span className="warn-tag">WARN</span> more trades in this window than the view loads; showing the newest only. pick a shorter window for the full picture
        </div>
      )}

      <section className="panel vault-info">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[0]</span> flow::summary
          </h2>
          <p className="caption"># aggressor (taker) side · greeks from the current chain · last {windowKey}</p>
        </div>
        <FlowTiles s={summary} />
      </section>

      <main className="panels">
        <section className="panel wide">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[1]</span> flow::timeline
            </h2>
            <p className="caption"># each trade at its strike over time · ▲ call ▼ put · blue bought, orange sold · area = premium · dotted = index</p>
          </div>
          {shown.length ? <FlowTimeline trades={shown} currency={asset} theme={theme} /> : placeholder(empty)}
        </section>
        <section className="panel">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[2]</span> flow::by_strike
            </h2>
            <p className="caption"># where premium changed hands · dashed = spot</p>
          </div>
          {shown.length ? <FlowByStrike calls={byStrike.calls} puts={byStrike.puts} spot={spot} theme={theme} /> : placeholder(empty)}
        </section>
        <section className="panel">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[3]</span> flow::by_expiry
            </h2>
            <p className="caption"># net bought (blue) or sold (orange) per expiry</p>
          </div>
          {shown.length ? <FlowByExpiry rows={byExpiry} theme={theme} /> : placeholder(empty)}
        </section>
        <section className="panel wide">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[4]</span> edge::vs_mark
            </h2>
            <p className="caption"># implied vol each trade printed at minus the mark&apos;s at that moment · ● order book ◆ RFQ · above 0 = paid over model</p>
          </div>
          {shown.some((t) => t.edge !== undefined) ? <EdgeScatter trades={shown} theme={theme} /> : placeholder(empty)}
        </section>
      </main>

      <TradeTape trades={shown} />

      <StatusBar
        error={!!error}
        items={[asset, windowKey, `${shown.length}/${all.length} trades`, trades.data?.truncated ? 'truncated' : 'complete']}
        updatedAt={trades.dataUpdatedAt}
      />
    </div>
  )
}
