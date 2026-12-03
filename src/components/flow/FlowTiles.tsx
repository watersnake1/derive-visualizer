import type { FlowSummary } from '../../domain/flow'
import { formatUsd } from '../../domain/format'

const pct = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 0 })

export function FlowTiles({ s }: { s: FlowSummary }) {
  const pcr = s.callPremium > 0 ? (s.putPremium / s.callPremium).toFixed(2) : '–'
  const tiles = [
    { label: 'trades', value: s.trades.toLocaleString('en-US'), sub: `${pct.format(s.rfqShare)} of premium via RFQ` },
    { label: 'premium bought', value: formatUsd(s.premiumBought), sub: 'taker buys' },
    { label: 'premium sold', value: formatUsd(s.premiumSold), sub: 'taker sells' },
    { label: 'net premium', value: formatUsd(s.netPremium, true), sub: 'bought − sold' },
    { label: 'put/call', value: pcr, sub: 'premium ratio' },
    { label: 'net Δ bought', value: formatUsd(s.netDeltaUsd, true), sub: 'taker side' },
    { label: 'net vega bought', value: formatUsd(s.netVega, true), sub: 'per vol pt' },
  ]
  return (
    <div className="tiles">
      {tiles.map((t) => (
        <div key={t.label} className="tile">
          <span className="stat-label">{t.label}</span>
          <span className="tile-value">{t.value}</span>
          <span className="dim tile-sub">{t.sub}</span>
        </div>
      ))}
    </div>
  )
}
