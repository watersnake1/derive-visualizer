import { useMemo } from 'react'
import type { Data, Layout } from 'plotly.js'
import { backtest, backtestStart, maxDrawdown, windowStats, yearlyReturns, type BacktestResult, type Series } from '../../domain/trend'
import { VAULTS } from '../../domain/vaults'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'

const START_USD = 10_000
const pct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(0)}%`
const usd = (x: number) => `$${Math.round(x).toLocaleString('en-US')}`

interface Row {
  name: string
  r: BacktestResult
  color: string
}

function GrowthChart({ rows, theme }: { rows: Row[]; theme: PlotTheme }) {
  const data = useMemo<Data[]>(
    () =>
      rows.map(({ name, r, color }) => ({
        type: 'scatter',
        mode: 'lines',
        name,
        x: r.dates.slice(0, r.nav.length),
        y: r.nav.map((v) => v * START_USD),
        line: { color, width: 2 },
        hovertemplate: `${name}: $%{y:,.0f}<extra></extra>`,
      })),
    [rows],
  )
  const layout = useMemo<Partial<Layout>>(
    () => ({ ...layout2d(theme, { xTitle: '', yTitle: `value of ${usd(START_USD)} (log scale)`, showLegend: true, x: { type: 'date' }, y: { type: 'log', tickprefix: '$', tickformat: ',.0f' } }), hovermode: 'x unified' }),
    [theme],
  )
  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot" role="img" aria-label={`Value of ${usd(START_USD)} over time for spot and both trend vaults`} />
}

/** The two vaults vs holding spot, replayed day by day on Deribit's BTC/ETH history. */
export function TrendBacktest({ series, theme }: { series: Series[]; theme: PlotTheme }) {
  const rows = useMemo<Row[]>(() => {
    const from = backtestStart(series, 'options') // the options vault needs implied vol: start both there
    return [
      { name: 'Spot 50/50 (buy and hold)', r: backtest(series, 'spot', from), color: theme.textSecondary },
      { name: VAULTS.TREND_PERPS.label, r: backtest(series, 'perps', from), color: theme.categorical[0]! },
      { name: VAULTS.TREND_OPTIONS.label, r: backtest(series, 'options', from), color: theme.categorical[1]! },
    ]
  }, [series, theme])
  const spot = rows[0]!.r
  const years = yearlyReturns(spot).map((y) => y.year)
  const first = spot.dates[0]!
  const last = spot.dates[spot.nav.length - 1]!

  return (
    <>
      <GrowthChart rows={rows} theme={theme} />
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>{usd(START_USD)} invested {first}</th>
              <th>worth on {last}</th>
              <th>worst fall</th>
              {years.map((y, i) => (
                <th key={y}>{i === 0 ? `${y} (from ${first.slice(5)})` : i === years.length - 1 ? `${y} (to ${last.slice(5)})` : y}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ name, r, color }) => (
              <tr key={name}>
                <td>
                  <span className="swatch" style={{ background: color }} aria-hidden="true" /> {name}
                </td>
                <td>{usd(START_USD * r.nav.at(-1)!)}</td>
                <td className="down">{pct(maxDrawdown(r.nav))}</td>
                {yearlyReturns(r).map((y) => (
                  <td key={y.year} className={y.ret >= 0 ? 'up' : 'down'}>
                    {pct(y.ret)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>how often it beat spot</th>
              <th>in 90-day uptrends (spot &gt; +20%)</th>
              <th>in 90-day downtrends (spot &lt; −20%)</th>
              <th>in 90-day sideways spells, median vs spot</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(1).map(({ name, r }) => {
              const w = windowStats(r, spot, 90)
              return (
                <tr key={name}>
                  <td>{name}</td>
                  <td>
                    {pct(w.up.beatShare).slice(1)} of {w.up.windows} <span className="dim">(median {pct(w.up.medianExcess)})</span>
                  </td>
                  <td>
                    {pct(w.down.beatShare).slice(1)} of {w.down.windows} <span className="dim">(median {pct(w.down.medianExcess)})</span>
                  </td>
                  <td className={w.sideways.medianExcess >= 0 ? 'up' : 'down'}>{pct(w.sideways.medianExcess)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="caption pane-sub">
        # a backtest, not live results · daily closes, positions set at each close from data up to that day · perps pay 0.05% per trade and Deribit&apos;s
        actual daily funding · calls priced off Deribit&apos;s DVOL × 0.94 (Derive&apos;s ATM vol / DVOL this year), 1 vol pt of spread, Derive fees · idle
        USDC earns nothing · the start (March 2021) was near a market top
      </p>
    </>
  )
}
