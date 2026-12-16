import { useMemo } from 'react'
import { formatUsd } from '../../domain/format'
import { activeRegime } from '../../domain/trend'
import { emptyState, runCycle, type TrendMarket } from '../../domain/vaultCycle'
import type { VaultSpec } from '../../domain/vaults'

export const HYPOTHETICAL_NAV = 100_000

/**
 * What a vault would hold if HYPOTHETICAL_NAV landed now: the keeper's own cycle on an empty book,
 * at today's live prices. A snapshot; nothing is traded or tracked.
 */
export function VaultAllocation({ vault, markets, nowMs, stamp }: { vault: VaultSpec; markets: Map<string, TrendMarket>; nowMs: number; stamp: string }) {
  // keyed on the refresh stamp: the markets map is rebuilt every render
  const out = useMemo(() => runCycle({ vault, nowMs, markets, state: emptyState(HYPOTHETICAL_NAV) }), [vault, stamp])
  const trades = out.decisions.filter((d) => d.kind === 'trade')
  const skips = out.decisions.filter((d) => d.kind === 'skip')
  const exposure = out.holdings.reduce((a, h) => a + h.exposure, 0)
  const premium = out.holdings.reduce((a, h) => a + (h.paidUsd ?? 0), 0)
  const fees = trades.reduce((a, d) => a + (d.trade?.fee ?? 0), 0)
  const cash = out.state.cash
  const pctNav = (x: number) => `${((x / HYPOTHETICAL_NAV) * 100).toFixed(1)}%`
  const way = activeRegime(vault.side) === 'bull' ? 'up' : 'down'
  const other = way === 'up' ? 'down' : 'up'
  const kind = vault.side === 'long' ? 'calls' : 'puts'
  const direction = (x: number) => (x > 0 ? ' long' : x < 0 ? ' short' : '')

  return (
    <div className="paper vault-alloc">
      <p className="sub-head">
        {vault.label}{' '}
        <span className="dim">
          # {vault.name} · invested while an asset trends {way} · {formatUsd(HYPOTHETICAL_NAV)} deposited now
        </span>
      </p>
      <div className="kv proposal-kv">
        <div>
          <dt>trend</dt>
          <dd>{vault.assets.map((a) => `${a} ${out.state.regimes[a] === 'bull' ? '▲ up' : out.state.regimes[a] === 'bear' ? '▼ down' : '–'}`).join(' · ')}</dd>
        </div>
        <div>
          <dt>{vault.strategy === 'perps' ? 'perp exposure' : `${kind} on`}</dt>
          <dd>
            {Math.abs(exposure).toFixed(2)}× NAV{direction(vault.strategy === 'perps' ? exposure : 0)}{' '}
            <span className="dim">
              (max {vault.maxExposureBps / 10_000}× when both trend {way})
            </span>
          </dd>
        </div>
        {vault.strategy === 'options' && (
          <div>
            <dt>premium paid</dt>
            <dd>
              {formatUsd(premium)} ({pctNav(premium)}) <span className="dim">most it can lose until the next roll</span>
            </dd>
          </div>
        )}
        <div>
          <dt>fees and spread</dt>
          <dd>{formatUsd(vault.strategy === 'perps' ? HYPOTHETICAL_NAV - cash : fees)}</dd>
        </div>
        <div>
          <dt>{vault.strategy === 'perps' ? 'USDC (margin)' : 'left in USDC'}</dt>
          <dd>
            {formatUsd(cash)} ({pctNav(cash)})
          </dd>
        </div>
      </div>

      {out.holdings.length === 0 ? (
        <p className="caption pane-sub"># both assets are trending {other}: the whole deposit waits in USDC</p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>asset</th>
                <th>order</th>
                <th>{vault.strategy === 'perps' ? 'notional' : 'premium'}</th>
                <th>exposure</th>
                <th>why</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((d, i) => {
                const e = out.holdings.find((h) => h.asset === d.asset)?.exposure ?? 0
                return (
                  <tr key={i}>
                    <td>{d.asset}</td>
                    <td className="mono-small">
                      {d.trade!.side} {d.trade!.amount} {d.trade!.instrument} @ {d.trade!.price}
                    </td>
                    <td>{formatUsd(vault.strategy === 'perps' ? d.trade!.amount * d.trade!.price : d.trade!.amount * d.trade!.price + d.trade!.fee)}</td>
                    <td>
                      {Math.abs(e).toFixed(2)}× NAV{vault.strategy === 'perps' ? direction(e) : ''}
                    </td>
                    <td className="dim">{d.reason}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {out.holdings.length > 0 && out.holdings.length < vault.assets.length && (
        <p className="caption pane-sub">
          # {vault.assets.filter((a) => !out.holdings.some((h) => h.asset === a)).join(', ')} trending {other}: that half waits in USDC
        </p>
      )}
      {skips.map((d, i) => (
        <p key={i} className="caption pane-sub">
          # {d.asset}: {d.reason}
        </p>
      ))}
    </div>
  )
}
