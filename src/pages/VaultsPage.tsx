import { useMemo, useState } from 'react'
import { useOptionCurrencies } from '../api/queries'
import type { Vault } from '../api/schemas'
import { useChain } from '../api/useChain'
import { useVaultMargin, useVaultPerformance, useVaults, type PerformanceResolution } from '../api/vaults'
import { filterChain } from '../domain/chain'
import { expiryFlag, expiryLabel } from '../domain/instrument'
import { formatPrice, formatUsd, priceDecimals } from '../domain/format'
import type { PayoffModel } from '../domain/payoff'
import type { OptionPoint } from '../domain/types'
import {
  exposureCurrencies,
  greekTotals,
  holdingsFromMargin,
  riskLadder,
  type Holding,
  type LadderMetric,
} from '../domain/vault'
import { Segmented } from '../components/Controls'
import { StatusBar } from '../components/StatusBar'
import { TerminalHeader } from '../components/TerminalHeader'
import { VolSurface } from '../components/VolSurface'
import { TERMINAL_THEME as theme } from '../components/theme'
import { GreekTiles } from '../components/vault/GreekTiles'
import { PnlProfile } from '../components/vault/PnlProfile'
import { PositionMap } from '../components/vault/PositionMap'
import { positionOverlay } from '../components/vault/positionOverlay'
import { PositionsTable } from '../components/vault/PositionsTable'
import { LADDER_UNITS, RiskLadder } from '../components/vault/RiskLadder'
import { SharePriceChart } from '../components/vault/SharePriceChart'
import { hrefs, type Route } from '../router'

const DEFAULT_VOL = 0.6
const pct = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 })
const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

export function VaultsPage({ route }: { route: Route & { page: 'vaults' } }) {
  const vaults = useVaults()
  const list = vaults.data ?? []
  const vault = list.find((v) => v.protocol.subaccount_id === route.vaultId) ?? list[0]

  if (!vault) {
    return (
      <div className="app">
        <TerminalHeader route={route} program="./vault" flags={[]} />
        {vaults.error ? (
          <div className="banner" role="alert">
            <span className="err-tag">ERR</span> could not load vaults: {vaults.error.message}
          </div>
        ) : (
          <div className="panel plot placeholder">
            <span>
              {vaults.isLoading ? '> fetching vaults from derive' : '> no vaults listed on derive'}
              <span className="cursor" aria-hidden="true" />
            </span>
          </div>
        )}
        <StatusBar error={!!vaults.error} items={['vaults']} />
      </div>
    )
  }
  // Keyed so per-vault choices (currency, horizon) reset when switching vaults.
  return <VaultView key={vault.protocol.subaccount_id} route={route} vault={vault} vaults={list} />
}

function VaultView({ route, vault, vaults }: { route: Route; vault: Vault; vaults: Vault[] }) {
  const id = vault.protocol.subaccount_id
  const [currencyChoice, setCurrencyChoice] = useState<string>()
  const [horizonChoice, setHorizonChoice] = useState<number>()
  const [ladderMetric, setLadderMetric] = useState<LadderMetric>('vega')
  const [resolution, setResolution] = useState<PerformanceResolution>('8h')

  const margin = useVaultMargin(id)
  const performance = useVaultPerformance(id, resolution)
  const optionCurrencies = useOptionCurrencies()

  const holdings = useMemo(() => (margin.data ? holdingsFromMargin(margin.data) : []), [margin.data])
  const currencies = useMemo(
    () => exposureCurrencies(holdings, new Set(optionCurrencies.data ?? [])),
    [holdings, optionCurrencies.data],
  )
  const currency = currencyChoice && currencies.includes(currencyChoice) ? currencyChoice : currencies[0]
  const { chain, spotPrice: chainSpot, updatedAt, error: chainError } = useChain(currency)

  const nowSec = (margin.data?.valuation_timestamp ?? Date.now() / 1000)
  const inCurrency = useMemo(() => holdings.filter((h) => h.currency === currency), [holdings, currency])
  const liveOptions = useMemo(
    () => inCurrency.filter((h) => h.option && h.option.expiry > nowSec),
    [inCurrency, nowSec],
  )
  const spot = chainSpot ?? inCurrency.find((h) => h.kind !== 'option')?.underlying ?? inCurrency[0]?.underlying
  const decimals = priceDecimals(spot ?? 0)

  const horizons = useMemo(
    () => [...new Set(liveOptions.map((h) => h.option!.expiry))].sort((a, b) => a - b),
    [liveOptions],
  )
  const horizon = horizonChoice && horizons.includes(horizonChoice) ? horizonChoice : horizons[0]

  const chainByName = useMemo(() => new Map(chain.map((p) => [p.name, p])), [chain])
  const atmVol = useMemo(() => atTheMoneyVol(chain, horizon), [chain, horizon])

  const model = useMemo<PayoffModel | undefined>(
    () =>
      spot === undefined
        ? undefined
        : {
            holdings: inCurrency,
            spot,
            nowSec,
            fallbackVol: atmVol,
            pricing: (h: Holding) => {
              const p = chainByName.get(h.name)
              return p && { vol: p.markIv, forward: p.forward, df: p.df }
            },
          },
    [inCurrency, spot, nowSec, atmVol, chainByName],
  )

  const totals = spot !== undefined ? greekTotals(holdings, currency ?? '', spot) : undefined
  const upnl = inCurrency.reduce((s, h) => (h.kind === 'spot' ? s : s + h.upnl), 0)
  const ladder = useMemo(
    () => (spot !== undefined && currency ? riskLadder(holdings, currency, ladderMetric, spot) : []),
    [holdings, currency, ladderMetric, spot],
  )

  // Vol surface around the vault's book: wide enough for every held strike, out to a bit past its last expiry.
  const surfacePoints = useMemo(() => {
    if (spot === undefined) return []
    const strikeReach = Math.max(0.3, ...liveOptions.map((h) => Math.abs(h.option!.strike / spot - 1) * 1.25))
    const lastDte = Math.max(0, ...liveOptions.map((h) => (h.option!.expiry - nowSec) / 86_400))
    const maxDte = Math.max(60, lastDte * 1.5)
    return filterChain(chain, spot, { minDte: 0.25, strikeRange: Math.min(strikeReach, 1) }).filter((p) => p.dte <= maxDte)
  }, [chain, spot, liveOptions, nowSec])
  const overlay = useMemo(
    () => (spot !== undefined ? positionOverlay(liveOptions, chainByName, spot, theme) : []),
    [liveOptions, chainByName, spot],
  )

  const error = margin.error ?? chainError ?? performance.error
  const loading = !margin.data && !margin.error
  const fees = vault.protocol.config
  const curatorStake = vault.protocol.total_shares ? vault.curator_shares / vault.protocol.total_shares : 0

  const flags = [
    `--vault ${id}`,
    currency ? `--ccy ${currency}` : '',
    horizon ? `--horizon ${expiryFlag(horizon)}` : '',
  ].filter(Boolean)

  const waiting = (msg: string) => (
    <div className="plot short placeholder">
      <span>
        {msg}
        <span className="cursor" aria-hidden="true" />
      </span>
    </div>
  )

  return (
    <div className="app">
      <TerminalHeader
        route={route}
        program="./vault"
        flags={flags}
        stats={
          <div className="stat">
            <span className="stat-label">NAV</span>
            <span className="stat-value">{vault.nav_usd != null ? formatUsd(vault.nav_usd) : '–'}</span>
            {vault.simulated_share_price_usd != null && (
              <span className="stat-sub dim">{formatUsd(vault.simulated_share_price_usd)}/share</span>
            )}
          </div>
        }
      />

      <div className="controls">
        <label className="field">
          <span className="field-label">--vault</span>
          <select
            value={id}
            onChange={(e) => {
              window.location.hash = hrefs.vaults(Number(e.target.value))
            }}
          >
            {vaults.map((v) => (
              <option key={v.protocol.subaccount_id} value={v.protocol.subaccount_id}>
                {v.name} · {v.nav_usd != null ? formatUsd(v.nav_usd) : '–'}
              </option>
            ))}
          </select>
        </label>
        {currencies.length > 0 && (
          <Segmented
            label="--ccy"
            options={currencies.map((c) => ({ value: c, label: c }))}
            value={currency!}
            onChange={setCurrencyChoice}
          />
        )}
        {horizons.length > 0 && (
          <label className="field">
            <span className="field-label">--horizon</span>
            <select value={horizon} onChange={(e) => setHorizonChoice(Number(e.target.value))}>
              {horizons.map((h) => (
                <option key={h} value={h}>
                  {expiryLabel(h)} expiry
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {error && (
        <div className="banner" role="alert">
          <span className="err-tag">ERR</span> could not load vault data: {error.message}
        </div>
      )}

      <section className="panel vault-info">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[0]</span> {vault.name}
            {vault.whitelist_only && <span className="badge">whitelist</span>}
            {vault.protocol.closed && <span className="badge badge-warn">closed</span>}
          </h2>
          <p className="caption"># {vault.description}</p>
        </div>
        <dl className="kv">
          <div>
            <dt>curator</dt>
            <dd title={vault.curator}>{shortAddr(vault.curator)}</dd>
          </div>
          <div>
            <dt>fees</dt>
            <dd>
              {fees.management_fee_bps / 100}% mgmt · {fees.performance_fee_bps / 100}% perf
            </dd>
          </div>
          <div>
            <dt>shares</dt>
            <dd>{vault.protocol.total_shares.toLocaleString('en-US', { maximumFractionDigits: 2 })}</dd>
          </div>
          <div>
            <dt>curator stake</dt>
            <dd>{pct.format(curatorStake)}</dd>
          </div>
          <div>
            <dt>account value</dt>
            <dd>{margin.data ? formatUsd(margin.data.subaccount_value) : '–'}</dd>
          </div>
          <div>
            <dt>{currency ?? '–'} spot</dt>
            <dd>{spot !== undefined ? formatPrice(spot, decimals, true) : '–'}</dd>
          </div>
        </dl>
        {totals && currency && <GreekTiles totals={totals} upnl={upnl} currency={currency} />}
      </section>

      <main className="panels">
        <section className="panel">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[1]</span> pnl_profile::{currency?.toLowerCase() ?? '-'}
            </h2>
            <p className="caption">
              # P&L vs {currency} price{horizon ? `, today and at ${expiryLabel(horizon)} expiry` : ' (no open options)'} ·
              shaded = ±1σ expected move
            </p>
          </div>
          {loading || !model || !currency
            ? waiting(loading ? '> fetching vault positions' : '> vault holds no market exposure')
            : <PnlProfile model={model} horizonSec={horizon} currency={currency} decimals={decimals} theme={theme} />}
        </section>

        <section className="panel">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[2]</span> position_map::2d
            </h2>
            <p className="caption"># strike × days to expiry · ▲ call ▼ put · area = notional · blue long, orange short</p>
          </div>
          {liveOptions.length === 0 || spot === undefined
            ? waiting(loading ? '> fetching vault positions' : `> no open ${currency ?? ''} option positions`)
            : <PositionMap options={liveOptions} spot={spot} nowSec={nowSec} currency={currency!} decimals={decimals} theme={theme} />}
        </section>

        <section className="panel">
          <div className="pane-head">
            <h2>
              <span className="pane-index">[3]</span> position_map::3d
            </h2>
            <p className="caption"># positions on the {currency} OTM vol surface · ● call ◆ put · size = notional</p>
          </div>
          {surfacePoints.length === 0 ? (
            <div className="plot placeholder">
              <span>
                {currency ? `> fetching ${currency} vol surface` : '> no currency to show'}
                <span className="cursor" aria-hidden="true" />
              </span>
            </div>
          ) : (
            <VolSurface
              points={surfacePoints}
              xMode="strike"
              logTime
              theme={theme}
              strikeDecimals={decimals}
              overlay={overlay}
              label={`${currency} implied volatility surface with the vault's option positions overlaid`}
            />
          )}
        </section>

        <section className="panel">
          <div className="pane-head pane-head-row">
            <div>
              <h2>
                <span className="pane-index">[4]</span> risk_ladder::{ladderMetric}
              </h2>
              <p className="caption"># net {ladderMetric} by expiry ({LADDER_UNITS[ladderMetric]})</p>
            </div>
            <Segmented
              label="ladder metric"
              hideLabel
              options={(['delta', 'gamma', 'vega', 'theta'] as const).map((m) => ({ value: m, label: m }))}
              value={ladderMetric}
              onChange={setLadderMetric}
            />
          </div>
          {ladder.length === 0
            ? waiting(loading ? '> fetching vault positions' : `> no ${ladderMetric} exposure`)
            : <RiskLadder buckets={ladder} metric={ladderMetric} theme={theme} />}
        </section>

        <section className="panel wide">
          <div className="pane-head pane-head-row">
            <div>
              <h2>
                <span className="pane-index">[5]</span> share_price::history
              </h2>
              <p className="caption"># share price vs high-water mark (performance fees accrue above it)</p>
            </div>
            <Segmented
              label="resolution"
              hideLabel
              options={(['1h', '8h', '24h'] as const).map((r) => ({ value: r, label: r }))}
              value={resolution}
              onChange={setResolution}
            />
          </div>
          {performance.data && performance.data.length > 1
            ? <SharePriceChart points={performance.data} theme={theme} />
            : waiting(performance.isLoading ? '> fetching performance history' : '> not enough history yet')}
        </section>
      </main>

      <PositionsTable holdings={holdings} />

      <StatusBar
        error={!!error}
        items={[`vault ${id}`, currency ?? '–', `${holdings.length} lines`, `${liveOptions.length} opts`]}
        updatedAt={Math.max(margin.dataUpdatedAt, updatedAt)}
      />
    </div>
  )
}

/** Mark IV of the listed option closest to the forward, at the expiry nearest the horizon. */
function atTheMoneyVol(chain: OptionPoint[], horizon: number | undefined): number {
  if (chain.length === 0) return DEFAULT_VOL
  const target = horizon ?? Math.min(...chain.map((p) => p.expiry))
  const expiry = chain.reduce((best, p) => (Math.abs(p.expiry - target) < Math.abs(best - target) ? p.expiry : best), chain[0]!.expiry)
  const atm = chain
    .filter((p) => p.expiry === expiry && p.markIv > 0)
    .reduce<OptionPoint | undefined>((best, p) => (!best || Math.abs(p.strike - p.forward) < Math.abs(best.strike - best.forward) ? p : best), undefined)
  return atm?.markIv ?? DEFAULT_VOL
}
