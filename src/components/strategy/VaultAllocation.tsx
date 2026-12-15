import { useMemo } from 'react'
import { useQueries } from '@tanstack/react-query'
import { rpc } from '../../api/derive'
import { marginSimSchema } from '../../api/schemas'
import type { InstrumentSpec, StrategyAssetData } from '../../api/strategy'
import { formatUsd } from '../../domain/format'
import { DIRECTIONAL } from '../../domain/directional'
import { SLEEVE_INFO } from '../../domain/sleeves'
import { marginRequest } from '../../domain/ticket'
import { emptyState, runCycle, type AssetMarket } from '../../domain/vaultCycle'
import type { VaultSpec } from '../../domain/vaults'

/** The hypothetical deposit: what each vault would hold if this much USDC landed right now. */
export const HYPOTHETICAL_NAV = 100_000

interface Props {
  vault: VaultSpec
  data: StrategyAssetData[]
  specs: Map<string, InstrumentSpec>
  nowMs: number
}

const pctOfNav = (x: number) => `${((x / HYPOTHETICAL_NAV) * 100).toFixed(1)}%`

/**
 * One vault on an empty book with HYPOTHETICAL_NAV: the keeper's own cycle (signals, proposals,
 * ticket checks, per-asset risk limits) run once on the live data this page already loads.
 */
export function VaultAllocation({ vault, data, specs, nowMs }: Props) {
  const run = useMemo(() => {
    const markets = new Map<string, AssetMarket>()
    for (const d of data) {
      if (!vault.assets.includes(d.asset) || !d.history || !d.svis.length || !d.chain.length) continue
      markets.set(d.asset, { asset: d.asset, history: d.history, svis: d.svis, chain: d.chain, flow24: d.flow24, specs })
    }
    return { markets, out: runCycle({ vault, nowMs, nav: HYPOTHETICAL_NAV, markets, state: emptyState() }) }
  }, [vault, data, specs, nowMs])

  const positions = run.out.state.book.positions
  const rows = positions.map((pos) => ({ pos, ticket: run.out.tickets.get(pos.id)! }))

  // Derive's margin engine, standard margin per position: the vaults use portfolio margin, which nets
  // the legs, so this sum is a conservative upper bound on what the allocation ties up.
  const margins = useQueries({
    queries: rows.map(({ pos, ticket }) => {
      const request = marginRequest(ticket, HYPOTHETICAL_NAV, pos.assets[0]!)
      return {
        queryKey: ['margin-sim', JSON.stringify(request)],
        queryFn: ({ signal }: { signal: AbortSignal }) => rpc('get_margin', request, marginSimSchema, signal),
        staleTime: 60_000,
      }
    }),
  })
  const marginUsed = margins.map((m) => (m.data ? Math.max(0, m.data.pre_initial_margin - m.data.post_initial_margin) : undefined))
  const marginKnown = marginUsed.every((m) => m !== undefined)

  const atRisk = positions.reduce((s, p) => s + p.risk, 0)
  const premium = rows.reduce((s, r) => s + r.ticket.netPremium, 0)
  const fees = rows.reduce((s, r) => s + r.ticket.fees, 0)
  const tiedUp = rows.reduce((s, r, i) => s + (marginUsed[i] ?? 0) + Math.max(r.ticket.netPremium, 0) + r.ticket.fees, 0)
  const free = HYPOTHETICAL_NAV - tiedUp
  const buffer = (vault.liquidityBufferBps / 10_000) * HYPOTHETICAL_NAV
  const skipped = run.out.decisions.filter((d) => d.kind === 'skip')
  const idle = run.out.proposals.filter((p) => !p.triggered).length
  const loaded = run.markets.size

  const directional = vault.mode === 'directional'
  const regimes = run.out.state.regimes ?? {}
  const statusOf = (id: string) => {
    const d = run.out.decisions.find((x) => (x.kind === 'open' || x.kind === 'skip') && (x.id === id || x.id?.startsWith(`${id}@`)))
    return d?.kind === 'open' ? 'bought' : d ? d.reason : 'not triggered'
  }

  const byAsset = new Map<string, number>()
  for (const p of positions) byAsset.set(p.assets[0]!, (byAsset.get(p.assets[0]!) ?? 0) + p.risk)

  return (
    <div className="paper vault-alloc">
      <p className="sub-head">
        {vault.name} <span className="dim"># {vault.assets.join(', ')} · {formatUsd(HYPOTHETICAL_NAV)} deposited now · {loaded}/{vault.assets.length} assets live</span>
      </p>
      <div className="kv proposal-kv">
        <div>
          <dt>positions</dt>
          <dd>{positions.length}</dd>
        </div>
        <div>
          <dt>capital at risk (max loss)</dt>
          <dd>
            {formatUsd(atRisk)} ({pctOfNav(atRisk)} · cap {vault.maxOpenRiskBps / 100}%)
          </dd>
        </div>
        <div>
          <dt>net premium</dt>
          <dd>{premium >= 0 ? `${formatUsd(premium)} paid` : `${formatUsd(-premium)} received`}</dd>
        </div>
        <div>
          <dt>fees</dt>
          <dd>{formatUsd(fees)}</dd>
        </div>
        <div>
          <dt>margin + premium tied up</dt>
          <dd>{positions.length ? (marginKnown ? `${formatUsd(tiedUp)} (${pctOfNav(tiedUp)})` : 'checking with Derive…') : formatUsd(0)}</dd>
        </div>
        <div>
          <dt>left in USDC</dt>
          <dd className={free >= buffer ? '' : 'down'}>
            {formatUsd(free)} ({pctOfNav(free)} · keep ≥ {vault.liquidityBufferBps / 100}%)
          </dd>
        </div>
      </div>

      {directional && (
        <>
          <p className="caption pane-sub">
            # regime (20-day return and 50-day average agree): {vault.assets.map((a) => `${a} ${regimes[a] ?? '–'}`).join(' · ')}
          </p>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>asset</th>
                  <th>book</th>
                  <th>core pays</th>
                  <th>{'hedge / kicker'}</th>
                  <th>status</th>
                </tr>
              </thead>
              <tbody>
                {run.out.proposals.map((p) => (
                  <tr key={p.id}>
                    <td>{p.assets[0]}</td>
                    <td>{p.title.split(': ')[1]}</td>
                    <td>
                      {p.metrics!.multiple!.toFixed(1)}× at {p.metrics!.coreMovePct! >= 0 ? '+' : ''}
                      {p.metrics!.coreMovePct!.toFixed(0)}%
                    </td>
                    <td>
                      {p.metrics!.sideMultiple!.toFixed(1)}× at {p.metrics!.sideMovePct! >= 0 ? '+' : ''}
                      {p.metrics!.sideMovePct!.toFixed(0)}%
                    </td>
                    <td className={statusOf(p.id) === 'bought' ? 'up' : 'dim'}>{statusOf(p.id)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {byAsset.size > 0 && (
        <p className="caption pane-sub">
          # risk by asset: {[...byAsset].map(([a, r]) => `${a} ${formatUsd(r)} (${((r / atRisk) * 100).toFixed(0)}%)`).join(' · ')} · limit {vault.maxBucketShareBps / 100}% in one asset
        </p>
      )}

      {rows.length === 0 ? (
        <p className="caption pane-sub">
          {loaded ? '# no setup would open right now: the whole deposit would wait in USDC' : '# loading live data…'}
        </p>
      ) : (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>setup</th>
                <th>trade</th>
                <th>orders</th>
                <th>premium</th>
                <th>max loss</th>
                <th>margin (SM)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ pos, ticket }, i) => (
                <tr key={pos.id}>
                  <td>{SLEEVE_INFO[pos.sleeve].title}</td>
                  <td>{pos.title}</td>
                  <td className="mono-small">
                    {ticket.legs.map((l) => (
                      <div key={l.name}>
                        {l.side} {l.amount} {l.name} @ {l.limitPrice} <span className="dim">{l.rfq ? 'RFQ' : l.tif}</span>
                      </div>
                    ))}
                  </td>
                  <td>{ticket.netPremium >= 0 ? `${formatUsd(ticket.netPremium)} paid` : `${formatUsd(-ticket.netPremium)} recv`}</td>
                  <td>
                    {formatUsd(pos.risk)} <span className="dim">{pctOfNav(pos.risk)}</span>
                  </td>
                  <td>{marginUsed[i] !== undefined ? formatUsd(marginUsed[i]!) : margins[i]?.error ? 'n/a' : '…'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {rows.some((r) => r.ticket.legs.some((l) => l.rfq)) && (
        <p className="caption pane-sub"># RFQ: the order is larger than the size at the touch, so it goes out as a request for quote; the premium shown assumes the touch price, which is optimistic for size</p>
      )}

      {!directional && skipped.length > 0 && (
        <ul className="checks">
          {skipped.map((d) => (
            <li key={d.id} className="warn-line">
              <span className="warn-tag">SKIP</span> {d.id}: {d.reason}
            </li>
          ))}
        </ul>
      )}
      <p className="caption pane-sub">
        {directional
          ? `# bull book: call spread paying ${DIRECTIONAL.minMultiple}–${DIRECTIONAL.maxMultiple}× on a rally of up to ${DIRECTIONAL.bullMaxMove}σ + far put-spread hedge · bear book: put spread paying ${DIRECTIONAL.minMultiple}–${DIRECTIONAL.maxMultiple}× on a ~${DIRECTIONAL.bearMove}σ fall + call-spread kicker · ${DIRECTIONAL.budgetPct}% of NAV per month, split across assets · rich options (VRP z ≥ ${DIRECTIONAL.richZ}) wait up to ${DIRECTIONAL.maxWaitDays} days, then half size`
          : `# ${idle} other candidate trade${idle === 1 ? '' : 's'} with no signal · setups: ${vault.sleeves.map((s) => SLEEVE_INFO[s].title).join(', ')}`}
      </p>
    </div>
  )
}
