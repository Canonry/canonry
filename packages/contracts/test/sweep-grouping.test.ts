import { describe, expect, it } from 'vitest'
import { groupSimpleSweeps } from '../src/sweep-grouping.js'

describe('groupSimpleSweeps', () => {
  it('returns empty for no runs and keeps a single run in its own sweep', () => {
    expect(groupSimpleSweeps([])).toEqual([])
    const only = { id: 'r1', createdAt: '2026-12-12T15:00:00.000Z', location: null }
    expect(groupSimpleSweeps([only])).toEqual([[only]])
  })

  it('groups sibling runs sharing createdAt with distinct locations in order', () => {
    const t2 = '2026-12-12T15:00:00.000Z'
    const t1 = '2026-12-05T15:00:00.000Z'
    const runs = [
      { id: 'r1', createdAt: t2, location: 'Miami' },
      { id: 'r2', createdAt: t2, location: 'Austin' },
      { id: 'r3', createdAt: t1, location: 'Miami' },
    ]
    expect(groupSimpleSweeps(runs).map(sweep => sweep.map(r => r.id))).toEqual([
      ['r1', 'r2'],
      ['r3'],
    ])
  })

  it('splits runs at the same instant when a location repeats, treating undefined and null alike', () => {
    const t = '2026-12-12T15:00:00.000Z'
    const runs = [
      { id: 'a', createdAt: t, location: 'Miami' },
      { id: 'b', createdAt: t, location: 'Miami' },
      { id: 'c', createdAt: t, location: null },
      { id: 'd', createdAt: t },
    ]
    expect(groupSimpleSweeps(runs).map(sweep => sweep.map(r => r.id))).toEqual([
      ['a'],
      ['b', 'c'],
      ['d'],
    ])
  })

  it('does not merge non-consecutive runs that share createdAt', () => {
    const t1 = '2026-12-05T15:00:00.000Z'
    const t2 = '2026-12-12T15:00:00.000Z'
    const runs = [
      { id: 'r1', createdAt: t1, location: 'Miami' },
      { id: 'r2', createdAt: t2, location: 'Austin' },
      { id: 'r3', createdAt: t1, location: 'Denver' },
    ]
    expect(groupSimpleSweeps(runs).map(sweep => sweep.map(r => r.id))).toEqual([
      ['r1'],
      ['r2'],
      ['r3'],
    ])
  })
})
