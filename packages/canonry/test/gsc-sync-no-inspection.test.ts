import * as google from '@canonry/canonry-integration-google'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { RunKinds, RunStatuses } from '@canonry/canonry-contracts'
import { gscCoverageSnapshots, projects, runs } from '@canonry/canonry-db'
import { createTestDatabase } from '../../db/test/fixture.js'
import { executeGscSync } from '../src/gsc-sync.js'

/**
 * `gsc-sync` must not call the URL Inspection API.
 *
 * Each inspection costs ~7.1s — roughly 6.3s of Google's own latency for a live
 * index lookup, plus the ~1.1s pacing its 1 req/sec soft limit requires — and
 * one unit of a 2000/property/day quota. Doing it inline made the run scale with
 * the site: 240.9s of a 241.9s sync for 31 URLs, while the search-analytics work
 * finished in 1.07s. The dashboard polls this run for 120s, so past ~17 indexed
 * pages every sync timed out and silently showed pre-sync numbers.
 *
 * Coverage is owned by `inspect-sitemap`, which the server chains off a
 * successful sync. This test is the guard: it fails the moment an inspection
 * call is reintroduced here, because the cost is invisible until a site grows.
 */

const GSC_INSPECT_ENDPOINT = 'urlInspection/index:inspect'

function makeDb() {
  const db = createTestDatabase()
  const createdAt = new Date().toISOString()
  db.insert(projects).values({
    id: 'proj-1', name: 'example', displayName: 'Example', canonicalDomain: 'example.com',
    country: 'US', language: 'en', createdAt, updatedAt: createdAt,
  }).run()
  db.insert(runs).values({ id: 'run-1', projectId: 'proj-1', kind: RunKinds['gsc-sync'], status: RunStatuses.queued, createdAt }).run()
  return db
}

const statusOf = (db: ReturnType<typeof makeDb>) => db.select({ status: runs.status }).from(runs).get()?.status

/** Google answers a report with the dimensions it was asked for, in that order. */
function searchAnalyticsResponse(init: RequestInit | undefined, pages: Array<{ query: string; page: string; clicks: number; impressions: number; position: number }>): Response {
  const { dimensions } = JSON.parse(String(init?.body)) as { dimensions: string[] }
  const rows = pages.map(({ query, page, ...metrics }) => {
    const values: Record<string, string> = { query, page, country: 'US', device: 'DESKTOP', date: '2026-08-01' }
    return { keys: dimensions.map(name => values[name]), ...metrics }
  })
  // The property total has one row a day.
  return Response.json({ rows: dimensions.length === 1 ? rows.slice(0, 1) : rows })
}

const CONFIG = {
  apiUrl: 'http://localhost:4100',
  database: '/tmp/test.db',
  apiKey: 'cnry_test',
  google: {
    clientId: 'id',
    clientSecret: 'secret',
    connections: [
      { domain: 'example.com', propertyId: 'sc-domain:example.com', refreshToken: 'r', accessToken: 'a', connectionType: 'gsc' },
    ],
  },
}

describe('gsc-sync does not inspect URLs', () => {
  let originalFetch: typeof globalThis.fetch
  let requested: string[]

  beforeEach(() => {
    originalFetch = globalThis.fetch
    requested = []
    vi.spyOn(google, 'fetchGscReport').mockResolvedValue({})
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('never calls the URL Inspection endpoint, even with pages that would rank', async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      requested.push(url)

      if (url.includes('oauth2') || url.includes('token')) {
        return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 })
      }
      // searchanalytics — three pages that all earned clicks, i.e. exactly the
      // set the old top-50-by-clicks selection would have inspected.
      return searchAnalyticsResponse(init, [
        { query: 'q1', page: 'https://example.com/a', clicks: 9, impressions: 90, position: 3 },
        { query: 'q2', page: 'https://example.com/b', clicks: 5, impressions: 50, position: 5 },
        { query: 'q3', page: 'https://example.com/c', clicks: 2, impressions: 20, position: 8 },
      ])
    }) as unknown as typeof globalThis.fetch

    const db = makeDb()
    await executeGscSync(db, 'run-1', 'proj-1', { config: CONFIG as never })

    const inspectCalls = requested.filter((u) => u.includes(GSC_INSPECT_ENDPOINT))
    expect(
      inspectCalls,
      'gsc-sync called the URL Inspection API. At ~7.1s and one quota unit per URL ' +
      'this makes the run scale with the site and re-times-out the dashboard. ' +
      'Coverage belongs to inspect-sitemap.',
    ).toEqual([])

    expect(statusOf(db)).toBe(RunStatuses.completed)
  })

  it('still fetches the search-analytics data it is responsible for', async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      requested.push(url)
      if (url.includes('oauth2') || url.includes('token')) {
        return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 })
      }
      return searchAnalyticsResponse(init, [])
    }) as unknown as typeof globalThis.fetch

    const db = makeDb()
    await executeGscSync(db, 'run-1', 'proj-1', { config: CONFIG as never })

    // Removing inspection must not have removed the work the run exists for:
    // the dimensioned fetch, the property-level daily totals, the per-query
    // totals and the days of the six saved reports are nine distinct
    // searchanalytics calls.
    expect(requested.filter((u) => u.includes('searchAnalytics')).length).toBe(9)
    expect(statusOf(db)).toBe(RunStatuses.completed)
  })

  it('still writes a coverage snapshot, carrying the derived columns', async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      requested.push(url)
      if (url.includes('oauth2') || url.includes('token')) {
        return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 })
      }
      return searchAnalyticsResponse(init, [{ query: 'q1', page: 'https://example.com/a', clicks: 9, impressions: 90, position: 3 }])
    }) as unknown as typeof globalThis.fetch

    const db = makeDb()
    await executeGscSync(db, 'run-1', 'proj-1', { config: CONFIG as never })

    // The derived NUMBERS are asserted in gsc-coverage-single-writer.test.ts,
    // where the two writers also run against each other, which is where the
    // interesting bug lived.
    const snapshots = db.select({ unknownPages: gscCoverageSnapshots.unknownPages }).from(gscCoverageSnapshots).all()
    expect(snapshots, 'gsc-sync should still write a coverage snapshot').toHaveLength(1)
    expect(requested.filter((u) => u.includes(GSC_INSPECT_ENDPOINT))).toEqual([])
  })
})
