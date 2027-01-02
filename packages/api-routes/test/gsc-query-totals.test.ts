import crypto from 'node:crypto'
import fc from 'fast-check'
import { expect, onTestFinished, test } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, runs, gscQueryDailyTotals, gscSearchData } from '@canonry/canonry-db'
import { mergeGscQueryTotalsWithFallback, readGscQueryDailyFallbackRows, readGscQueryDailyRows } from '../src/gsc-totals.js'

test('backfill preserves every query-day once, weighting position by the winning impressions', () => {
  const sample = fc.tuple(fc.boolean(), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 20 }))
  fc.assert(fc.property(fc.array(sample, { maxLength: 12 }), days => {
    // Generate the true impression history before making an inflated
    // page sum for each backfilled day. Rank each impression separately.
    const query = 'harborline hotel'
    const calendar = days.map(([backfilled, impressions, position], i) => ({
      backfilled, row: { date: '2026-07-' + String(i + 1).padStart(2, '0'), query, clicks: 1, impressions, position },
    }))
    const accurate = calendar.filter(day => day.backfilled).map(day => day.row)
    const pageSums = calendar.map(({ backfilled, row }) => backfilled
      ? { ...row, clicks: 2, impressions: row.impressions * 6, position: 99 }
      : row)
    const ranks = days.flatMap(([, impressions, position]) => Array<number>(impressions).fill(position))
    const merged = mergeGscQueryTotalsWithFallback(accurate.reverse(), pageSums)
    expect(merged).toEqual(days.length ? [{
      query, days: days.length, clicks: days.length, impressions: ranks.length,
      position: ranks.reduce((sum, rank) => sum + rank, 0) / ranks.length,
      source: !accurate.length ? 'page-summed' : accurate.length === days.length ? 'google' : 'mixed',
    }] : [])
  }), {
    seed: 495, numRuns: 24,
    examples: [[[]], [[[true, 1, 2], [true, 4, 3]]], [[[false, 5, 4]]], [[[false, 5, 4], [false, 5, 1], [true, 1, 2]]]],
  })
})

test('a partially backfilled query retains its lead over another query on the same day', () => {
  const day = (date: string, query: string, impressions: number, position = 3) =>
    ({ date, query, clicks: 0, impressions, position })
  // The original property showed 11,900 page impressions against 2,000 true ones.
  const totals = mergeGscQueryTotalsWithFallback(
    [day('2026-07-03', 'hotel', 2000), day('2026-07-03', 'spa', 2500),
      day('2026-07-01', 'quiet', 0, 4), day('2026-07-02', 'quiet', 0, 6)],
    [day('2026-07-01', 'hotel', 600), day('2026-07-02', 'hotel', 600), day('2026-07-03', 'hotel', 11900)],
  ).sort((a, b) => b.impressions - a.impressions)
  expect(totals).toEqual([
    { query: 'hotel', source: 'mixed', days: 3, impressions: 3200, clicks: 0, position: 3 },
    { query: 'spa', source: 'google', days: 1, impressions: 2500, clicks: 0, position: 3 },
    { query: 'quiet', source: 'google', days: 2, impressions: 0, clicks: 0, position: 5 },
  ])
})

test('stored daily readers preserve date grain and numeric ranks through the inclusive window and merge', () => {
  const db = createTestDatabase()
  onTestFinished(() => { db.$client.close() })
  const projectId = 'p1'
  const syncRunId = 'r1'
  const createdAt = '2026-07-21T00:00:00Z'
  db.insert(projects).values({
    id: projectId, name: 'p', displayName: 'P', canonicalDomain: 'example.com',
    country: 'US', language: 'en', createdAt, updatedAt: createdAt,
  }).run()
  db.insert(runs).values({ id: syncRunId, projectId, kind: 'gsc-sync', status: 'completed', trigger: 'manual', createdAt }).run()
  const window = [db, projectId, '2026-07-01', '2026-07-31'] as const
  expect(readGscQueryDailyRows(...window)).toEqual([])
  function seed(date: string, query: string, clicks: number, impressions: number, position: string) {
    db.insert(gscQueryDailyTotals).values({
      id: crypto.randomUUID(), projectId, date, query, clicks, impressions, position, syncedAt: createdAt, createdAt,
    }).run()
  }
  function pageRow(date: string, query: string, page: string, clicks: number, impressions: number, position: string) {
    db.insert(gscSearchData).values({
      id: crypto.randomUUID(), projectId, syncRunId, date, query, page: 'https://example.com/' + page,
      country: 'usa', device: 'DESKTOP', clicks, impressions, ctr: '0', position, createdAt,
    }).run()
  }
  for (const outside of ['2026-06-30', '2026-08-01']) {
    seed(outside, 'harborline', 99, 999, '9.0')
    pageRow(outside, 'blue widget', 'a', 9, 900, '1.0')
  }
  seed('2026-07-01', 'harborline', 10, 100, '2.5')
  seed('2026-07-31', 'harborline', 5, 400, '3.0')
  seed('2026-07-02', 'malformed', 1, 100, 'not-a-number')
  pageRow('2026-07-01', '', 'a', 7, 700, '1.0')
  pageRow('2026-07-01', 'blue widget', 'a', 3, 10, '10.5')
  pageRow('2026-07-01', 'blue widget', 'b', 1, 30, '9.5')
  pageRow('2026-07-31', 'blue widget', 'a', 2, 50, '4.0')
  const byDate = (a: { date: string }, b: { date: string }) => a.date.localeCompare(b.date)
  const daily = readGscQueryDailyRows(...window).sort(byDate)
  const fallback = readGscQueryDailyFallbackRows(...window).sort(byDate)
  expect(daily).toEqual([
    { date: '2026-07-01', query: 'harborline', clicks: 10, impressions: 100, position: 2.5 },
    { date: '2026-07-02', query: 'malformed', clicks: 1, impressions: 100, position: 0 },
    { date: '2026-07-31', query: 'harborline', clicks: 5, impressions: 400, position: 3 },
  ])
  expect(fallback).toEqual([
    { date: '2026-07-01', query: 'blue widget', clicks: 4, impressions: 40, position: 9.75 },
    { date: '2026-07-31', query: 'blue widget', clicks: 2, impressions: 50, position: 4 },
  ])
  expect(mergeGscQueryTotalsWithFallback(daily, fallback)).toContainEqual({
    query: 'harborline', days: 2, clicks: 15, impressions: 500, position: 2.9, source: 'google',
  })
})
