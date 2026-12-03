import { describe, expect, it } from 'vitest'
import { buildGrid, linspace, robustRange } from './grid'

describe('buildGrid', () => {
  const points = [
    { x: 10, y: 1, z: 1 },
    { x: 30, y: 1, z: 3 },
    { x: 20, y: 2, z: 5 },
    { x: 40, y: 2, z: 7 },
    { x: 30, y: 2, z: 6 },
  ]
  const g = buildGrid(points)

  it('uses the sorted union of x and sorted y', () => {
    expect(g.x).toEqual([10, 20, 30, 40])
    expect(g.y).toEqual([1, 2])
  })

  it('keeps listed values exact, interpolates inside, and nulls outside each row', () => {
    expect(g.z).toEqual([
      [1, 2, 3, null],
      [null, 5, 6, 7],
    ])
    expect(g.interpolated).toEqual([
      [false, true, false, false],
      [false, false, false, false],
    ])
  })

  it('resamples onto a supplied x grid', () => {
    const r = buildGrid(points, [15, 25, 35])
    expect(r.z[0]).toEqual([1.5, 2.5, null])
    expect(r.z[1]).toEqual([null, 5.5, 6.5])
  })

  it('handles single-point rows', () => {
    expect(buildGrid([{ x: 5, y: 1, z: 9 }], [4, 5, 6]).z).toEqual([[null, 9, null]])
  })
})

describe('robustRange', () => {
  it('ignores outliers beyond the coverage band and pads the rest', () => {
    const values = [...Array.from({ length: 98 }, (_, i) => 50 + i * 0.1), 1000, -1000]
    const [lo, hi] = robustRange(values, 0.96, 0)!
    expect(lo).toBeGreaterThanOrEqual(50)
    expect(hi).toBeLessThan(60)
    expect(robustRange([])).toBeUndefined()
  })
})

describe('linspace', () => {
  it('includes both ends', () => {
    expect(linspace(0, 1, 5)).toEqual([0, 0.25, 0.5, 0.75, 1])
  })
})
