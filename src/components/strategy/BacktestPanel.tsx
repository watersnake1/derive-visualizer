import { useMemo, useState } from 'react'
import type { Data, Layout } from 'plotly.js'
import { BACKTEST_SLEEVES, DEFAULT_BACKTEST, runBacktest, type BacktestParams, type BacktestSleeve } from '../../domain/backtest'
import type { AssetHistory } from '../../domain/history'
import { RV_PAIRS, SLEEVE_INFO } from '../../domain/sleeves'
import { Segmented } from '../Controls'
import { layout2d } from '../plot2d'
import type { PlotTheme } from '../theme'
import { usePlotly } from '../usePlotly'
import { pnlStyle, signed } from './heat'

const ATTRIBUTION = ['delta', 'gamma', 'vega', 'theta', 'costs', 'residual'] as const

function EquityChart({ series, theme }: { series: { sleeve: BacktestSleeve; points: { d: string; r: number }[] }[]; theme: PlotTheme }) {
  const data = useMemo<Data[]>(
    () =>
      series.map(({ sleeve, points }) => ({
        type: 'scatter',
        mode: 'lines',
        name: SLEEVE_INFO[sleeve].title,
        x: points.map((p) => p.d),
        y: points.map((p) => p.r),
        line: { color: theme.categorical[BACKTEST_SLEEVES.indexOf(sleeve)], width: 2, shape: 'hv' },
        hovertemplate: `${SLEEVE_INFO[sleeve].title}: %{y:+.2f} R<extra></extra>`,
      })),
    [series, theme],
  )
  const layout = useMemo<Partial<Layout>>(
    () => ({ ...layout2d(theme, { xTitle: '', yTitle: 'cumulative R', showLegend: true, x: { type: 'date' } }), hovermode: 'x unified' }),
    [theme],
  )
  const ref = usePlotly(data, layout)
  return <div ref={ref} className="plot short" role="img" aria-label="Cumulative R by sleeve over the backtest window" />
}

export function BacktestPanel({ histories, theme }: { histories: AssetHistory[]; theme: PlotTheme }) {
  const [params, setParams] = useState<BacktestParams>(DEFAULT_BACKTEST)
  const result = useMemo(() => (histories.length ? runBacktest(histories, RV_PAIRS, params) : undefined), [histories, params])
  if (!result) return null
  const series = result.stats.filter((s) => s.trades > 0).map((s) => ({ sleeve: s.sleeve, points: s.equity }))
  const attrScale = Math.max(...result.stats.flatMap((s) => ATTRIBUTION.map((k) => Math.abs(s.attribution[k]))), 1e-9)
  const costScale = Math.max(...result.costSensitivity.flatMap((c) => Object.values(c.totalR).map(Math.abs)), 1e-9)

  return (
    <div className="backtest">
      <div className="pane-controls">
        <Segmented
          label="--spread"
          options={[0, 0.5, 1, 2].map((c) => ({ value: String(c), label: `${c} pts` }))}
          value={String(params.costPts)}
          onChange={(v) => setParams({ ...params, costPts: Number(v) })}
        />
        <Segmented
          label="--fees"
          options={[
            { value: 'on', label: 'on' },
            { value: 'off', label: 'off' },
          ]}
          value={params.includeFees ? 'on' : 'off'}
          onChange={(v) => setParams({ ...params, includeFees: v === 'on' })}
        />
        <p className="caption">
          # {result.window.from} → {result.window.to} · {result.trades.length} trades · 1 unit per trade, results in R (P&amp;L ÷ max loss at entry)
        </p>
      </div>

      <div className="table-scroll strategy-table">
        <table>
          <thead>
            <tr>
              <th>sleeve</th>
              <th>trades</th>
              <th>hit rate</th>
              <th>avg R</th>
              <th>total R</th>
              <th>worst R</th>
              <th>max drawdown</th>
              <th title="mean ÷ std of per-trade R × √trades: |t| below ~2 is indistinguishable from luck">t-stat</th>
            </tr>
          </thead>
          <tbody>
            {result.stats.map((s) => (
              <tr key={s.sleeve}>
                <td>
                  <span className="swatch" style={{ background: theme.categorical[BACKTEST_SLEEVES.indexOf(s.sleeve)] }} aria-hidden="true" /> {SLEEVE_INFO[s.sleeve].title}
                </td>
                <td>{s.trades}</td>
                <td>{s.trades ? `${(s.hitRate * 100).toFixed(0)}%` : '–'}</td>
                <td>{s.trades ? signed(s.avgR, 2) : '–'}</td>
                <td className={s.totalR > 0 ? 'up' : s.totalR < 0 ? 'down' : ''}>{s.trades ? signed(s.totalR, 2) : '–'}</td>
                <td>{s.trades ? signed(s.worstR, 2) : '–'}</td>
                <td>{s.trades ? `${s.maxDrawdownR.toFixed(2)} R` : '–'}</td>
                <td>{s.trades > 1 ? signed(s.tStat, 2) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {series.length > 0 && <EquityChart series={series} theme={theme} />}

      <div className="proposal-cols">
        <div>
          <h3 className="sub-head">where the P&amp;L came from (R, summed over trades)</h3>
          <div className="table-scroll strategy-table">
            <table>
              <thead>
                <tr>
                  <th>sleeve</th>
                  {ATTRIBUTION.map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.stats.map((s) => (
                  <tr key={s.sleeve}>
                    <td>{SLEEVE_INFO[s.sleeve].title}</td>
                    {ATTRIBUTION.map((k) => (
                      <td key={k} style={pnlStyle(s.attribution[k], attrScale, theme)}>
                        {s.trades ? signed(s.attribution[k], 2) : '–'}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="caption"># daily Taylor expansion on each day&apos;s smile; pair trades are not decomposed (residual)</p>
        </div>
        <div>
          <h3 className="sub-head">execution: total R at each spread cost</h3>
          <div className="table-scroll strategy-table">
            <table>
              <thead>
                <tr>
                  <th>sleeve</th>
                  {result.costSensitivity.map((c) => (
                    <th key={c.costPts}>{c.costPts} pts</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {BACKTEST_SLEEVES.map((s) => (
                  <tr key={s}>
                    <td>{SLEEVE_INFO[s].title}</td>
                    {result.costSensitivity.map((c) => (
                      <td key={c.costPts} style={pnlStyle(c.totalR[s], costScale, theme)}>
                        {signed(c.totalR[s], 2)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="caption"># the execution sleeve&apos;s value: how much of each edge survives paying the spread (vol pts per leg, each way)</p>
        </div>
      </div>

      <details className="table-wrap">
        <summary>
          <span className="prompt-sign">$</span> cat trades.log <span className="dim"># {result.trades.length} simulated trades</span>
        </summary>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>sleeve</th>
                <th>asset</th>
                <th>entry</th>
                <th>exit</th>
                <th>R</th>
                <th>exit reason</th>
              </tr>
            </thead>
            <tbody>
              {[...result.trades].sort((a, b) => b.exit.localeCompare(a.exit)).map((t, i) => (
                <tr key={i}>
                  <td>{SLEEVE_INFO[t.sleeve].title}</td>
                  <td>{t.assets.join('/')}</td>
                  <td>{t.entry}</td>
                  <td>{t.exit}</td>
                  <td className={t.r > 0 ? 'up' : 'down'}>{signed(t.r, 2)}</td>
                  <td className="advice">{t.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <p className="caption">
        # caveats: ~6 months of reconstructed surfaces (RWAs only weeks) · synthetic expiries at the target tenor · no historical order books,
        so liquidity is not checked · fees use Derive&apos;s schedule with the $0.50 base fee spread over a $10k order · past results do not predict
      </p>
    </div>
  )
}
