export interface SamplePoint {
  x: number
  y: number
  z: number
}

export interface Grid {
  x: number[]
  y: number[]
  /** z[row][col] with row = y index, col = x index (Plotly surface layout). */
  z: (number | null)[][]
  /** true where the cell is interpolated rather than a listed point. */
  interpolated: boolean[][]
}

/**
 * Put scattered (x, y, z) samples on a rectangular grid for a surface plot.
 * Each y-row is interpolated linearly in x between its own listed points and left
 * null outside them, so the surface never extrapolates past what the market lists.
 */
export function buildGrid(points: SamplePoint[], xs?: number[]): Grid {
  const rows = new Map<number, SamplePoint[]>()
  for (const p of points) {
    const row = rows.get(p.y)
    if (row) row.push(p)
    else rows.set(p.y, [p])
  }
  const y = [...rows.keys()].sort((a, b) => a - b)
  const x = xs ?? [...new Set(points.map((p) => p.x))].sort((a, b) => a - b)

  const z: (number | null)[][] = []
  const interpolated: boolean[][] = []
  for (const yv of y) {
    const row = rows.get(yv)!.slice().sort((a, b) => a.x - b.x)
    const zRow: (number | null)[] = []
    const iRow: boolean[] = []
    let seg = 0
    for (const xv of x) {
      const first = row[0]!
      const last = row[row.length - 1]!
      if (xv < first.x || xv > last.x) {
        zRow.push(null)
        iRow.push(false)
        continue
      }
      while (seg < row.length - 2 && row[seg + 1]!.x < xv) seg++
      const a = row[seg]!
      const b = row[Math.min(seg + 1, row.length - 1)]!
      if (xv === a.x || xv === b.x) {
        zRow.push(xv === a.x ? a.z : b.z)
        iRow.push(false)
      } else {
        zRow.push(a.z + ((xv - a.x) / (b.x - a.x)) * (b.z - a.z))
        iRow.push(true)
      }
    }
    z.push(zRow)
    interpolated.push(iRow)
  }
  return { x, y, z, interpolated }
}

export function linspace(start: number, end: number, n: number): number[] {
  if (n <= 1) return [start]
  const step = (end - start) / (n - 1)
  return Array.from({ length: n }, (_, i) => start + i * step)
}

/**
 * Range covering the central `coverage` share of values (e.g. 0.96 drops the top and bottom 2%),
 * padded by `pad` of its width, so a few outliers don't squash the rest of a chart.
 */
export function robustRange(values: number[], coverage = 0.96, pad = 0.08): [number, number] | undefined {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (v.length === 0) return undefined
  const tail = (1 - coverage) / 2
  const at = (q: number) => v[Math.min(v.length - 1, Math.max(0, Math.round(q * (v.length - 1))))]!
  const lo = at(tail)
  const hi = at(1 - tail)
  const width = hi - lo || Math.abs(hi) * 0.1 || 1
  return [lo - width * pad, hi + width * pad]
}
