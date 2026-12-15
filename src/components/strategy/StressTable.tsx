import { formatUsd } from '../../domain/format'
import type { StressGrid } from '../../domain/sleeves'
import type { PlotTheme } from '../theme'
import { pnlStyle, signed } from './heat'

/** P&L grid: rows are vol shifts, columns spot moves; blue gains, orange losses. */
export function StressTable({ grid, theme }: { grid: StressGrid; theme: PlotTheme }) {
  const scale = Math.max(...grid.pnl.flat().map(Math.abs), 1e-9)
  return (
    <div className="table-scroll">
      <table className="stress">
        <thead>
          <tr>
            <th>vol \ spot</th>
            {grid.spotMoves.map((m) => (
              <th key={m}>{signed(m * 100, 0)}%</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.volShifts.map((v, vi) => (
            <tr key={v}>
              <td>{signed(v, 0)} pts</td>
              {grid.pnl[vi]!.map((x, si) => (
                <td key={si} style={pnlStyle(x, scale, theme)}>
                  {formatUsd(x, true)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
