import { formatUsd } from '../../domain/format'
import type { GreekTotals } from '../../domain/vault'

const units = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 4, signDisplay: 'exceptZero' })

export function GreekTiles({ totals, upnl, currency }: { totals: GreekTotals; upnl: number; currency: string }) {
  const tiles = [
    { label: `net Δ (${currency})`, value: formatUsd(totals.deltaUsd, true), sub: `${units.format(totals.deltaUnits)} ${currency}` },
    { label: 'net Γ', value: formatUsd(totals.gammaUsdPer1Pct, true), sub: '$Δ per 1% move' },
    { label: 'net vega', value: formatUsd(totals.vega, true), sub: 'per vol pt' },
    { label: 'net θ', value: formatUsd(totals.theta, true), sub: 'per day' },
    { label: 'uPnL', value: formatUsd(upnl, true), sub: `${currency} options + perps` },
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
