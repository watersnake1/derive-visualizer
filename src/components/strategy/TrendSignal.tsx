import { regimeHistory, SIGNAL, signalDetail, WEIGHTS } from '../../domain/trend'
import { completedCloses, dayKey, type TrendMarket } from '../../domain/vaultCycle'

const pct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`
const usd = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: x < 100 ? 2 : 0 })

/** Each asset's trend after the last daily close, and what would flip it. */
export function TrendSignal({ markets, nowMs }: { markets: Map<string, TrendMarket>; nowMs: number }) {
  const rows = Object.keys(WEIGHTS).flatMap((asset) => {
    const m = markets.get(asset)
    if (!m) return []
    const done = completedCloses(m, nowMs)
    const closes = done.map((x) => x.c)
    const hist = regimeHistory(closes)
    const regime = hist.at(-1)
    const d = signalDetail(closes)
    if (!regime || !d) return []
    let k = hist.length - 1
    while (k > 0 && hist[k - 1] === regime) k--
    const ref = closes[closes.length - 1 - SIGNAL.fastDays]!
    return [{ asset, regime, d, since: dayKey(done[k]!.t), closeDay: dayKey(done.at(-1)!.t), flipAt: regime === 'bull' ? Math.min(ref, d.sma) : Math.max(ref, d.sma) }]
  })
  if (!rows.length) return <p className="caption pane-sub"># loading closes…</p>
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>asset</th>
            <th>trend</th>
            <th>since</th>
            <th>close ({rows[0]!.closeDay})</th>
            <th>{SIGNAL.fastDays}-day return</th>
            <th>vs {SIGNAL.slowDays}-day average</th>
            <th>flips when the close is</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.asset}>
              <td>{r.asset}</td>
              <td className={r.regime === 'bull' ? 'up' : 'down'}>{r.regime === 'bull' ? '▲ up: bull vaults invested' : '▼ down: bear vaults invested'}</td>
              <td>{r.since}</td>
              <td>{usd(r.d.close)}</td>
              <td className={r.d.fastReturn >= 0 ? 'up' : 'down'}>{pct(r.d.fastReturn)}</td>
              <td className={r.d.vsSma >= 0 ? 'up' : 'down'}>{pct(r.d.vsSma)}</td>
              <td>
                {r.regime === 'bull' ? 'below' : 'above'} ~{usd(r.flipAt)} <span className="dim">(both measures must agree)</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
