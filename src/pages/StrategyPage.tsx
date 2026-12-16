import { useTrendMarkets, useTrendSeries } from '../api/trend'
import { StatusBar } from '../components/StatusBar'
import { TerminalHeader } from '../components/TerminalHeader'
import { TrendBacktest } from '../components/strategy/TrendBacktest'
import { TrendSignal } from '../components/strategy/TrendSignal'
import { HYPOTHETICAL_NAV, VaultAllocation } from '../components/strategy/VaultAllocation'
import { TERMINAL_THEME as theme } from '../components/theme'
import { formatUsd } from '../domain/format'
import { OPTIONS, PERPS, regimeAt, SIGNAL } from '../domain/trend'
import { completedCloses } from '../domain/vaultCycle'
import { VAULTS } from '../domain/vaults'
import type { Route } from '../router'

const loading = (text: string) => (
  <div className="plot short placeholder">
    <span>
      {`> ${text}`}
      <span className="cursor" aria-hidden="true" />
    </span>
  </div>
)

export function StrategyPage({ route }: { route: Route }) {
  const live = useTrendMarkets()
  const hist = useTrendSeries()
  const nowMs = live.updatedAt || Date.now()
  const trends = live.markets
    ? [...live.markets.values()].map((m) => `${m.asset} ${regimeAt(completedCloses(m, nowMs).map((x) => x.c)) === 'bull' ? '▲' : '▼'}`)
    : []
  const errors = [...live.errors, ...(hist.error ? [hist.error] : [])]

  return (
    <div className="app">
      <TerminalHeader
        route={route}
        stats={
          <div className="stat">
            <span className="stat-label">trend</span>
            <span className="stat-value">{trends.length ? trends.join(' ') : '…'}</span>
            <span className="stat-sub dim">after the last daily close</span>
          </div>
        }
      />

      <div className="controls">
        <p className="caption controls-note">
          # four vaults hold BTC and ETH half and half and follow one daily trend signal per asset · bull vaults are invested while an asset trends
          up, bear vaults while it trends down, both hold USDC otherwise · perps: {PERPS.exposure}× long (bull) or short (bear) · options:
          at-the-money calls (bull) or puts (bear) on {OPTIONS.perNav}× the position, ~{OPTIONS.tenorDays} days, rolled at expiry · research tool, not
          advice
        </p>
      </div>

      {errors.length > 0 && (
        <div className="banner" role="alert">
          <span className="err-tag">ERR</span> {errors.length} request{errors.length === 1 ? '' : 's'} failed: {errors[0]!.message}
        </div>
      )}

      <section className="panel">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[1]</span> signal::trend
          </h2>
          <p className="caption">
            # up when the close is above the close {SIGNAL.fastDays} days earlier and above its {SIGNAL.slowDays}-day average; down when it is below both;
            otherwise it stays as it was · read once a day, on the last daily close (00:00 UTC)
          </p>
        </div>
        {live.markets ? <TrendSignal markets={live.markets} nowMs={nowMs} /> : loading('loading daily closes')}
      </section>

      <section className="panel">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[2]</span> vaults::allocation
          </h2>
          <p className="caption">
            # hypothetical: what each vault would buy if {formatUsd(HYPOTHETICAL_NAV)} landed right now · the keeper&apos;s own cycle on an empty book, at
            live prices (ask to buy) · a snapshot, nothing is traded
          </p>
        </div>
        {live.markets ? (
          <div className="vault-alloc-grid">
            {Object.values(VAULTS).map((v) => (
              <VaultAllocation key={v.name} vault={v} markets={live.markets!} nowMs={nowMs} stamp={live.stamp} />
            ))}
          </div>
        ) : (
          loading('loading live prices')
        )}
      </section>

      <section className="panel">
        <div className="pane-head">
          <h2>
            <span className="pane-index">[3]</span> backtest::vs_spot
          </h2>
          <p className="caption"># all four vaults replayed day by day since March 2021, against holding BTC/ETH 50/50 · log scale</p>
        </div>
        {hist.series ? <TrendBacktest series={hist.series} theme={theme} /> : loading('loading history')}
      </section>

      <StatusBar error={errors.length > 0} items={['strategy', ...trends]} updatedAt={live.updatedAt || undefined} />
    </div>
  )
}
