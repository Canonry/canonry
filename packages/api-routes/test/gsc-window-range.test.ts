import fc from 'fast-check'
import crypto from 'node:crypto'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, projects, runs, gscSearchData, gscDailyTotals, gscDataWatermarks } from '@canonry/canonry-db'

import {
  readEarliestGscDataDate, readLatestGscDataDate, resolveGscWindowDays, resolveGscWindowRange,
} from '../src/gsc-totals.js'
import { assertForwardRange, resolveReportedWindow } from '../src/google.js'

/**
 * Reproduces the real canonry.ai disagreement that motivated the change.
 *
 * On 2026-08-12 the property had published through 2026-08-09 (a 3-day lag).
 * Canonry's now-anchored `30d` covered 07-13..08-09 and reported 1,174
 * impressions; Search Console's `28 days` covered 07-14..08-10 and reported
 * 1,360. Neither range contains the other, so the WIDER window reported FEWER
 * impressions — which is indistinguishable from a real decline.
 */
const TODAY = '2026-08-12'
const LATEST = '2026-08-09'

it('anchors every inclusive window to the last published date and reports actual calendar days since then', () => {
  const start = Date.UTC(2020, 0, 1)
  const msPerDay = 86_400_000
  const observed = fc.nat(3652).map(n => new Date(start + n * msPerDay).toISOString().slice(0, 10))
  fc.assert(fc.property(observed, fc.integer({ min: -8, max: 95 }), fc.constantFrom(...(['7d', '30d', '90d'] as const)), (latest, lag, label) => {
    const date = (offset: number) => new Date(Date.parse(latest) + offset * msPerDay).toISOString().slice(0, 10)
    const today = date(lag)
    const frontier = { endDate: latest, latestDataDate: latest, daysSinceLatestData: Math.max(0, lag) }
    const days = parseInt(label, 10)
    expect(resolveGscWindowRange(label, latest, today)).toEqual({ ...frontier, startDate: date(1 - days) })
    expect(resolveGscWindowDays(28, latest, today)).toEqual({ ...frontier, startDate: date(-27) })
  }), {
    seed: 712, numRuns: 20,
    examples: [
      [LATEST, 3, '30d'], [LATEST, 30, '90d'], [LATEST, 0, '7d'], [LATEST, -8, '7d'],
      ['2026-08-01', 11, '30d'], ['2026-03-02', 2, '7d'], ['2028-03-02', 2, '7d'],
    ],
  })
})

it('leaves all-history open below and bounds empty projects by their requested horizon', () => {
  expect(resolveGscWindowRange('all', LATEST, TODAY)).toEqual({
    startDate: null, endDate: LATEST, latestDataDate: LATEST, daysSinceLatestData: 3,
  })
  const empty = { endDate: null, latestDataDate: null, daysSinceLatestData: null }
  expect(resolveGscWindowRange('30d', null, TODAY)).toEqual({ ...empty, startDate: '2026-07-13' })
  expect(resolveGscWindowDays(28, null, TODAY)).toEqual({ ...empty, startDate: '2026-07-15' })
})

describe('stored GSC date bounds', () => {
  let db: ReturnType<typeof createClient>
  let projectId: string

  beforeEach(() => {
    db = createTestDatabase()
    projectId = crypto.randomUUID()
    const now = '2026-08-12T00:00:00.000Z'
    db.insert(projects).values({
      id: projectId, name: 'perf', displayName: 'Perf', canonicalDomain: 'perf.example.com',
      country: 'US', language: 'en', createdAt: now, updatedAt: now,
    }).run()
  })

  afterEach(() => {
    db.$client.close()
  })

  function seedDimensioned(date: string) {
    const syncRunId = crypto.randomUUID()
    db.insert(runs).values({
      id: syncRunId, projectId, kind: 'gsc-sync', status: 'completed', trigger: 'manual',
      createdAt: '2026-08-12T00:00:00.000Z',
    }).run()
    db.insert(gscSearchData).values({
      id: crypto.randomUUID(), projectId, syncRunId, date, query: 'q', page: '/p',
      country: 'usa', device: 'DESKTOP', impressions: 10, clicks: 1, ctr: '0.1', position: '5',
      createdAt: '2026-08-12T00:00:00.000Z',
    }).run()
  }

  function seedProperty(date: string) {
    db.insert(gscDailyTotals).values({
      id: crypto.randomUUID(), projectId, date, clicks: 1, impressions: 10, position: '5',
      createdAt: '2026-08-12T00:00:00.000Z',
    }).run()
  }

  it('extends an empty property range through first publication, lagging sync and later traffic', () => {
    expect(readEarliestGscDataDate(db, projectId)).toBeNull()
    expect(readLatestGscDataDate(db, projectId)).toBeNull()
    seedProperty('2026-07-05')
    expect(readLatestGscDataDate(db, projectId)).toBe('2026-07-05')
    expect(readEarliestGscDataDate(db, projectId)).toBe('2026-07-05')
    seedProperty('2026-08-09')
    expect(readEarliestGscDataDate(db, projectId)).toBe('2026-07-05')
    expect(readLatestGscDataDate(db, projectId)).toBe('2026-08-09')
    setWatermark('2026-08-05')
    expect(readLatestGscDataDate(db, projectId)).toBe('2026-08-09')
  })

  it('reads both bounds for a project that predates property totals', () => {
    seedDimensioned('2026-06-02')
    expect(readEarliestGscDataDate(db, projectId)).toBe('2026-06-02')
    expect(readLatestGscDataDate(db, projectId)).toBe('2026-06-02')
    seedDimensioned('2026-08-08')
    expect(readEarliestGscDataDate(db, projectId)).toBe('2026-06-02')
    expect(readLatestGscDataDate(db, projectId)).toBe('2026-08-08')
  })

  it('tracks the outer bounds as the two tables sync independently', () => {
    seedProperty('2026-08-05')
    seedDimensioned('2026-08-09')
    expect(readEarliestGscDataDate(db, projectId)).toBe('2026-08-05')
    expect(readLatestGscDataDate(db, projectId)).toBe('2026-08-09')

    seedDimensioned('2026-05-14')
    seedProperty('2026-08-11')
    expect(readEarliestGscDataDate(db, projectId)).toBe('2026-05-14')
    expect(readLatestGscDataDate(db, projectId)).toBe('2026-08-11')
  })

  function setWatermark(dataThroughDate: string) {
    db.insert(gscDataWatermarks).values({
      projectId, dataThroughDate, syncedThroughDate: '2026-08-12',
      updatedAt: '2026-08-12T00:00:00.000Z',
    }).run()
  }

  it('holds the frontier when a quiet tail makes the observed max walk backward', () => {
    // THE BUG: Search Analytics omits zero-data days. The property reached
    // 08-09, then went quiet — the newest row is now 08-01. Without the
    // watermark the anchor follows the rows down and every window slides a week
    // into the past, changing totals for a reason unrelated to performance.
    setWatermark('2026-08-09')
    expect(readEarliestGscDataDate(db, projectId)).toBeNull()
    seedProperty('2026-08-01')
    expect(readEarliestGscDataDate(db, projectId)).toBe('2026-08-01')
    const latest = readLatestGscDataDate(db, projectId)
    expect(latest).toBe('2026-08-09')

    const window = resolveGscWindowRange('30d', latest, TODAY)
    expect(window.endDate).toBe('2026-08-09')
    expect(window.startDate).toBe('2026-07-11')
  })
})

describe('resolveReportedWindow', () => {
  const resolved = resolveGscWindowRange('30d', LATEST, TODAY)

  it('passes a forward range through untouched', () => {
    expect(resolveReportedWindow(resolved, '2026-07-20', '2026-08-01')).toMatchObject({
      startDate: '2026-07-20', endDate: '2026-08-01',
    })
  })

  it('lets an explicit bound win over the computed one', () => {
    expect(resolveReportedWindow(resolved, '2026-07-20', undefined).startDate).toBe('2026-07-20')
    expect(resolveReportedWindow(resolved, undefined, '2026-08-01').endDate).toBe('2026-08-01')
  })

  it('drops the COMPUTED bound when mixing it with an explicit one would reverse the range', () => {
    // Explicit start past the computed end: report the start, drop the end.
    // Absent is honest about being unspecified; reversed is not.
    const forward = resolveReportedWindow(resolved, '2030-01-01', undefined)
    expect(forward.startDate).toBe('2030-01-01')
    expect(forward.endDate).toBeNull()
    // And the mirror case: explicit end before the computed start.
    const backward = resolveReportedWindow(resolved, undefined, '2020-01-01')
    expect(backward.endDate).toBe('2020-01-01')
    expect(backward.startDate).toBeNull()
  })

  it('never reports a range whose start is after its end, for any combination', () => {
    for (const start of [undefined, '2020-01-01', '2030-01-01']) {
      for (const end of [undefined, '2020-06-01', '2030-06-01']) {
        if (start && end && start > end) continue // refused upstream, see below
        const w = resolveReportedWindow(resolved, start, end)
        if (w.startDate !== null && w.endDate !== null) {
          expect(w.startDate <= w.endDate).toBe(true)
        }
      }
    }
  })
})

it('refuses a reversed caller range and accepts ordered, equal and open bounds', () => {
  expect(() => assertForwardRange('2030-01-01', '2026-01-06')).toThrow(expect.objectContaining({
    code: 'VALIDATION_ERROR', message: expect.stringContaining('is after endDate'),
  }))
  expect(() => assertForwardRange('2026-01-06', '2030-01-01')).not.toThrow()
  expect(() => assertForwardRange('2026-01-06', '2026-01-06')).not.toThrow()
  expect(() => assertForwardRange('2026-01-06', undefined)).not.toThrow()
  expect(() => assertForwardRange(undefined, '2026-01-06')).not.toThrow()
  expect(() => assertForwardRange(undefined, undefined)).not.toThrow()
})
