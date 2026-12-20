import { describe, test, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { and, count, eq, max, min } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  createClient,
  projects,
  runs,
  gbpLocations,
  gbpDailyMetrics,
  gbpKeywordImpressions,
  gbpKeywordMonthly,
  gbpPlaceDetails,
  gbpLodgingSnapshots,
  gbpAttributesSnapshots,
  gbpReviews,
  gbpReviewRatings,
  writeNegativeReviewMaxStars,
} from '@canonry/canonry-db'
import { hashPlaceDetails } from '@canonry/canonry-integration-google-places'
import { hashLodging, countPopulatedGroups, hashAttributes, GbpApiError, type GbpLocation } from '@canonry/canonry-integration-google-business-profile'
import { RunStatuses, GBP_NO_SELECTED_LOCATIONS_ERROR, serializeRunError, shiftIsoCalendarDate } from '@canonry/canonry-contracts'
import { addLogListener } from '../src/logger.js'
import { executeGbpSync } from '../src/gbp-sync.js'
import type { CanonryConfig } from '../src/config.js'

const trackEvent = vi.hoisted(() => vi.fn())
vi.mock('../src/telemetry.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/telemetry.js')>()),
  trackEvent,
}))

// --- mock the integration HTTP clients (no network in unit tests) ---
const listLocationsMock = vi.fn()
const fetchDailyMetricsMock = vi.fn()
const listMonthlyKeywordsMock = vi.fn()
const listPlaceActionLinksMock = vi.fn()
const getLodgingMock = vi.fn()
const getAttributesMock = vi.fn()
const getPlaceDetailsMock = vi.fn()
const listReviewsMock = vi.fn()
const getPlaceReviewSignalsMock = vi.fn()
const refreshAccessTokenMock = vi.fn()

vi.mock('@canonry/canonry-integration-google-business-profile', async () => {
  const actual = await vi.importActual<typeof import('@canonry/canonry-integration-google-business-profile')>(
    '@canonry/canonry-integration-google-business-profile',
  )
  return {
    ...actual,
    listLocations: (...a: unknown[]) => listLocationsMock(...a),
    fetchDailyMetrics: (...a: unknown[]) => fetchDailyMetricsMock(...a),
    listMonthlyKeywords: (...a: unknown[]) => listMonthlyKeywordsMock(...a),
    listPlaceActionLinks: (...a: unknown[]) => listPlaceActionLinksMock(...a),
    getLodging: (...a: unknown[]) => getLodgingMock(...a),
    getAttributes: (...a: unknown[]) => getAttributesMock(...a),
    listReviews: (...a: unknown[]) => listReviewsMock(...a),
  }
})
vi.mock('@canonry/canonry-integration-google', async () => {
  const actual = await vi.importActual<typeof import('@canonry/canonry-integration-google')>(
    '@canonry/canonry-integration-google',
  )
  return { ...actual, refreshAccessToken: (...a: unknown[]) => refreshAccessTokenMock(...a) }
})
// Keep hashPlaceDetails real (snapshot-on-change depends on it); mock only the network call.
vi.mock('@canonry/canonry-integration-google-places', async () => {
  const actual = await vi.importActual<typeof import('@canonry/canonry-integration-google-places')>(
    '@canonry/canonry-integration-google-places',
  )
  return {
    ...actual,
    getPlaceDetails: (...a: unknown[]) => getPlaceDetailsMock(...a),
    getPlaceReviewSignals: (...a: unknown[]) => getPlaceReviewSignalsMock(...a),
  }
})

/** The gated-v4 response most installs get: the legacy API is not enabled for the Cloud project. */
function serviceDisabled(): GbpApiError {
  return new GbpApiError('Google My Business API has not been used in project 123 before or it is disabled.', 403, 'SERVICE_DISABLED', {
    error: { code: 403, status: 'PERMISSION_DENIED', details: [{ reason: 'SERVICE_DISABLED' }] },
  })
}

const DOMAIN = 'harborline.example.com'
const LOCATION = 'locations/12345'

/** YYYY-MM string for `n` calendar months before now (mirrors the sync's monthMinus + monthKey). */
function monthsAgoKey(n: number): string {
  const d = new Date()
  d.setUTCDate(1) // anchor before shifting months to avoid short-month overflow
  d.setUTCMonth(d.getUTCMonth() - n)
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

function createTempDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-gbp-sync-test-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  return { db, tmpDir }
}

function listedLocation(opts: { placeId?: string | null; description?: string | null } = {}): GbpLocation {
  return {
    name: LOCATION,
    title: 'Harborline Bayport',
    profile: opts.description === undefined || opts.description === null
      ? undefined
      : { description: opts.description },
    metadata: opts.placeId ? { placeId: opts.placeId, mapsUri: `https://maps.google.com/?q=${opts.placeId}` } : undefined,
  }
}

function seedProject(db: ReturnType<typeof createClient>, opts: { placeId?: string; description?: string | null } = {}) {
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: 'proj_gbp',
    name: 'harborline',
    displayName: 'Harborline',
    canonicalDomain: DOMAIN,
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()
  db.insert(gbpLocations).values({
    id: 'loc_1',
    projectId: 'proj_gbp',
    accountName: 'accounts/1',
    locationName: LOCATION,
    displayName: 'Harborline Bayport',
    placeId: opts.placeId ?? null,
    description: opts.description ?? null,
    selected: true,
    createdAt: now,
    updatedAt: now,
  }).run()
  listLocationsMock.mockResolvedValue([listedLocation({ placeId: opts.placeId ?? null, description: opts.description ?? null })])
}

function seedRun(db: ReturnType<typeof createClient>, runId: string) {
  db.insert(runs).values({
    id: runId,
    projectId: 'proj_gbp',
    kind: 'gbp-sync',
    status: 'queued',
    trigger: 'manual',
    createdAt: new Date().toISOString(),
  }).run()
}

function testConfig(): CanonryConfig {
  return {
    google: {
      clientId: 'cid',
      clientSecret: 'csec',
      connections: [
        {
          domain: DOMAIN,
          connectionType: 'gbp',
          accessToken: 'tok',
          refreshToken: 'rt',
          // Far-future expiry so the refresh branch (and saveConfigPatch) is skipped.
          tokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          propertyId: null,
          sitemapUrl: null,
          scopes: ['https://www.googleapis.com/auth/business.manage'],
          createdByProjectId: 'proj_gbp',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    },
  } as unknown as CanonryConfig
}

beforeEach(() => {
  vi.clearAllMocks()
  listLocationsMock.mockResolvedValue([listedLocation()])
  fetchDailyMetricsMock.mockResolvedValue([])
  listPlaceActionLinksMock.mockResolvedValue([])
  getLodgingMock.mockResolvedValue(null)
  getAttributesMock.mockResolvedValue([])
  getPlaceDetailsMock.mockResolvedValue({ id: 'place_default', servesBreakfast: true, allowsDogs: false })
  listReviewsMock.mockRejectedValue(serviceDisabled())
  getPlaceReviewSignalsMock.mockResolvedValue({ rating: null, userRatingCount: null, reviews: [] })
  // Month-aware: a per-month call (startMonth === endMonth) returns a count
  // derived from the month so the test can assert which month was stored; the
  // legacy trailing-window call (startMonth !== endMonth) returns one aggregate.
  listMonthlyKeywordsMock.mockImplementation(
    (_token: string, _loc: string, opts: { startMonth: { year: number; month: number }; endMonth: { year: number; month: number } }) => {
      const single = opts.startMonth.year === opts.endMonth.year && opts.startMonth.month === opts.endMonth.month
      if (single) {
        return Promise.resolve([{ keyword: 'bayport hotel', valueCount: opts.startMonth.month * 10, valueThreshold: null }])
      }
      return Promise.resolve([{ keyword: 'bayport hotel', valueCount: 999, valueThreshold: null }])
    },
  )
})

describe('executeGbpSync — selected location profile refresh', () => {
  test('refreshes owner profile fields from the Business Information API during sync', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { description: null })
      listLocationsMock.mockResolvedValue([{
        ...listedLocation({ description: 'Fresh owner description.' }),
        categories: {
          primaryCategory: { displayName: 'Restaurant' },
          additionalCategories: [{ displayName: 'Hotel' }],
        },
        storefrontAddress: {
          addressLines: ['100 Harbor St'],
          locality: 'Bayport',
          administrativeArea: 'CA',
          postalCode: '90000',
          regionCode: 'US',
        },
        websiteUri: 'https://harborline.example.com',
        phoneNumbers: { primaryPhone: '+1 310-555-1212' },
        openInfo: { status: 'OPEN', openingDate: { year: 2012 } },
      }])
      seedRun(db, 'run_1')

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })

      expect(listLocationsMock).toHaveBeenCalledWith('tok', 'accounts/1')
      const row = db.select().from(gbpLocations).where(eq(gbpLocations.id, 'loc_1')).get()
      expect(row!.description).toBe('Fresh owner description.')
      expect(row!.primaryCategoryDisplayName).toBe('Restaurant')
      expect(row!.additionalCategories).toEqual(['Hotel'])
      expect(row!.storefrontAddress).toBe('100 Harbor St, Bayport, CA, 90000, US')
      expect(row!.websiteUri).toBe('https://harborline.example.com')
      expect(row!.primaryPhone).toBe('+1 310-555-1212')
      expect(row!.openStatus).toBe('OPEN')
      expect(row!.openingDate).toBe('2012')
      expect(row!.syncedAt).toBeTruthy()
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

test.each(['cancelled', 'grant', 'selection', 'domain', 'sibling', 'persist-error', 'unchanged'] as const)('binds a GBP sync to its scope while OAuth refreshes (%s)', async change => {
  const { db, tmpDir } = createTempDb()
  try {
    seedProject(db)
    seedRun(db, 'refresh')
    const config = testConfig()
    const current = config.google!.connections![0]!
    current.tokenExpiresAt = '2000-01-01T00:00:00.000Z'
    const saveConfigPatch = vi.fn(() => {
      if (change === 'persist-error') throw new Error('disk full')
    })
    refreshAccessTokenMock.mockImplementationOnce(async () => {
      if (change === 'cancelled') {
        db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: new Date().toISOString() }).where(eq(runs.id, 'refresh')).run()
      }
      if (change === 'grant') config.google!.connections![0] = { ...current, grantId: 'replacement', accessToken: 'new-grant' }
      if (change === 'selection') {
        db.update(gbpLocations).set({ selected: false }).run()
        const first = db.select().from(gbpLocations).get()!
        db.insert(gbpLocations).values({ ...first, id: 'other', locationName: 'locations/67890', selected: true }).run()
      }
      if (change === 'domain') {
        db.update(projects).set({ canonicalDomain: 'moved.example.com' }).where(eq(projects.id, 'proj_gbp')).run()
      }
      if (change === 'sibling') {
        config.google!.connections![0] = {
          ...current,
          accessToken: 'sibling-grant',
          tokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        }
      }
      return { access_token: 'old-grant', expires_in: 3600 }
    })
    const result = executeGbpSync(db, 'refresh', 'proj_gbp', { config, saveConfigPatch })
    if (change === 'unchanged' || change === 'sibling') {
      await expect(result).resolves.toBe(true)
      const expectedToken = change === 'sibling' ? 'sibling-grant' : 'old-grant'
      expect(config.google!.connections![0]!.accessToken).toBe(expectedToken)
      if (change === 'sibling') {
        expect(saveConfigPatch).not.toHaveBeenCalled()
      } else {
        expect(saveConfigPatch).toHaveBeenCalledOnce()
        expect(saveConfigPatch).toHaveBeenCalledWith({ google: config.google })
      }
      expect(listLocationsMock).toHaveBeenCalledWith(expectedToken, 'accounts/1')
      expect(fetchDailyMetricsMock).toHaveBeenCalledOnce()
    } else if (change === 'cancelled') {
      await expect(result).resolves.toBe(false)
      expect(config.google!.connections![0]!.accessToken).toBe('tok')
      expect(saveConfigPatch).not.toHaveBeenCalled()
      expect(listLocationsMock).not.toHaveBeenCalled()
    } else if (change === 'persist-error') {
      await expect(result).rejects.toThrow('disk full')
      expect(db.select().from(runs).get()?.status).toBe('failed')
      expect(config.google!.connections![0]!.accessToken).toBe('tok')
      expect(listLocationsMock).not.toHaveBeenCalled()
      expect(fetchDailyMetricsMock).not.toHaveBeenCalled()
    } else {
      await expect(result).rejects.toThrow('Business Profile connection or locations changed during authorization')
      expect(db.select().from(runs).get()?.status).toBe('failed')
      expect(config.google!.connections![0]!.accessToken).toBe(change === 'grant' ? 'new-grant' : 'tok')
      expect(saveConfigPatch).not.toHaveBeenCalled()
      expect(listLocationsMock).not.toHaveBeenCalled()
      expect(fetchDailyMetricsMock).not.toHaveBeenCalled()
    }
  } finally {
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test.each(['write failure', 'cancelled', 'cancelled during fetch', 'active'] as const)('GBP profile updates are atomic per account and stop between accounts (%s)', async scenario => {
  const { db, tmpDir } = createTempDb()
  try {
    seedProject(db, { description: 'Original' })
    seedRun(db, 'profiles')
    const first = db.select().from(gbpLocations).get()!
    db.insert(gbpLocations).values([
      { ...first, id: 'loc_2', locationName: 'locations/67890' },
      { ...first, id: 'loc_3', accountName: 'accounts/2', locationName: 'locations/99999' },
    ]).run()
    const updated = listedLocation({ description: 'Updated' })
    listLocationsMock.mockImplementation(async (_token: string, account: string) => {
      if (scenario === 'cancelled during fetch') {
        db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: new Date().toISOString() }).where(eq(runs.id, 'profiles')).run()
      }
      return account === 'accounts/1'
        ? [updated, { ...updated, name: 'locations/67890' }]
        : [{ ...updated, name: 'locations/99999' }]
    })
    if (scenario === 'write failure') {
      db.$client.exec(`CREATE TRIGGER reject_profile BEFORE UPDATE OF description ON gbp_locations
        WHEN NEW.id = 'loc_2' BEGIN SELECT RAISE(ABORT, 'profile rejected'); END`)
    } else if (scenario === 'cancelled') {
      db.$client.exec(`CREATE TRIGGER cancel_after_account AFTER UPDATE OF description ON gbp_locations
        WHEN NEW.id = 'loc_2' BEGIN UPDATE runs SET status = 'cancelled' WHERE id = 'profiles'; END`)
    }
    const sync = executeGbpSync(db, 'profiles', 'proj_gbp', { config: testConfig() })
    if (scenario === 'write failure') await expect(sync).rejects.toThrow('profile rejected')
    else await expect(sync).resolves.toBe(scenario === 'active')

    expect(listLocationsMock.mock.calls.map(call => call[1])).toEqual(scenario === 'active' ? ['accounts/1', 'accounts/2'] : ['accounts/1'])
    const descriptions = db.select().from(gbpLocations).orderBy(gbpLocations.id).all().map(loc => loc.description)
    const firstAccount = scenario === 'write failure' || scenario === 'cancelled during fetch' ? 'Original' : 'Updated'
    expect(descriptions).toEqual([firstAccount, firstAccount, scenario === 'active' ? 'Updated' : 'Original'])
  } finally {
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test.for(['late response', 'late rejection'])('a cancelled GBP request cannot replace its successor or report a location failure (%s)', async (outcome, { onTestFinished }) => {
  const errors: string[] = []
  onTestFinished(addLogListener(entry => {
    if (entry.module === 'GbpSync' && entry.level === 'error') errors.push(entry.action)
  }))
  const { db, tmpDir } = createTempDb()
  try {
    seedProject(db)
    seedRun(db, 'first')
    const config = testConfig()
    const metric = { date: '2026-05-01', metric: 'WEBSITE_CLICKS', value: 7 }
    fetchDailyMetricsMock.mockImplementationOnce(async () => {
      db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: new Date().toISOString() }).where(eq(runs.id, 'first')).run()
      seedRun(db, 'replacement')
      fetchDailyMetricsMock.mockResolvedValueOnce([metric])
      await executeGbpSync(db, 'replacement', 'proj_gbp', { config })
      if (outcome === 'late rejection') throw new Error('Metrics request timed out')
      return [{ ...metric, value: 1 }]
    })
    await expect(executeGbpSync(db, 'first', 'proj_gbp', { config })).resolves.toBe(false)
    expect(db.select().from(runs).where(eq(runs.id, 'first')).get()?.status).toBe(RunStatuses.cancelled)
    expect(errors).toEqual([])
    expect(db.select().from(gbpDailyMetrics).all()).toMatchObject([{ syncRunId: 'replacement', value: 7 }])
    expect(db.select().from(gbpKeywordMonthly).where(eq(gbpKeywordMonthly.syncRunId, 'first')).all()).toEqual([])
  } finally {
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

describe('executeGbpSync when a location is deselected mid-sync', () => {
  test('writes nothing for it, so a deselect that already cleared its data stays cleared', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      seedRun(db, 'run_deselect')
      // The operator deselects while the sync waits on Google; the deselect
      // flips the row (and clears the location's data) before the write.
      fetchDailyMetricsMock.mockImplementation(async () => {
        db.update(gbpLocations).set({ selected: false }).where(eq(gbpLocations.id, 'loc_1')).run()
        return [{ date: '2026-05-01', metric: 'WEBSITE_CLICKS', value: 7 }]
      })

      await executeGbpSync(db, 'run_deselect', 'proj_gbp', { config: testConfig() })

      expect(db.select().from(gbpKeywordMonthly).all()).toEqual([])
      expect(db.select().from(gbpKeywordImpressions).all()).toEqual([])
      expect(db.select().from(gbpReviewRatings).all()).toEqual([])
      expect(db.select().from(gbpAttributesSnapshots).all()).toEqual([])
      const location = db.select().from(gbpLocations).where(eq(gbpLocations.id, 'loc_1')).get()
      expect(location?.selected).toBe(false)
      expect(location?.syncedAt).toBeNull()
      expect(db.select().from(runs).where(eq(runs.id, 'run_deselect')).get()?.status).toBe('completed')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('executeGbpSync without a selected location', () => {
  test('fails with the shared no-locations error, stored as the doctor sync check matches it', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      db.update(gbpLocations).set({ selected: false }).where(eq(gbpLocations.id, 'loc_1')).run()
      seedRun(db, 'run_1')

      await expect(executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })).rejects.toThrow(GBP_NO_SELECTED_LOCATIONS_ERROR)

      // `gbp.sync.recent-failures` leaves out runs whose error is exactly this.
      expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({
        status: 'failed',
        error: serializeRunError({ message: GBP_NO_SELECTED_LOCATIONS_ERROR }),
      })
      expect(listLocationsMock).not.toHaveBeenCalled()
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('executeGbpSync — keyword monthly accumulate', () => {
  test('writes a per-month keyword series into gbp_keyword_monthly (one row per fetched month)', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      seedRun(db, 'run_1')

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })

      const monthly = db.select().from(gbpKeywordMonthly)
        .where(eq(gbpKeywordMonthly.projectId, 'proj_gbp')).all()

      // The three most recent COMPLETE months were fetched, one row each.
      const expectedMonths = [monthsAgoKey(1), monthsAgoKey(2), monthsAgoKey(3)].sort()
      expect(monthly.map((r) => r.month).sort()).toEqual(expectedMonths)
      // Each row carries the run id and the month-derived count.
      for (const row of monthly) {
        expect(row.keyword).toBe('bayport hotel')
        expect(row.syncRunId).toBe('run_1')
        const monthNum = Number(row.month.split('-')[1])
        expect(row.valueCount).toBe(monthNum * 10)
      }

      // The legacy trailing-window table is still populated unchanged.
      const trailing = db.select().from(gbpKeywordImpressions)
        .where(eq(gbpKeywordImpressions.projectId, 'proj_gbp')).all()
      expect(trailing).toHaveLength(1)
      expect(trailing[0]!.valueCount).toBe(999)

      const runRow = db.select().from(runs).where(eq(runs.id, 'run_1')).get()
      expect(runRow!.status).toBe('completed')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('accumulates — preserves older in-retention months, prunes beyond retention, idempotent on re-run', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      const now = new Date().toISOString()
      // Pre-seed history from earlier syncs: one month inside the retention
      // window but outside the fetch window (must be preserved), and one month
      // older than retention (must be pruned).
      const preserved = monthsAgoKey(6)
      const prunable = monthsAgoKey(30)
      db.insert(gbpKeywordMonthly).values([
        { id: 'k_pres', projectId: 'proj_gbp', locationName: LOCATION, month: preserved, keyword: 'old keyword', valueCount: 5, valueThreshold: null, syncRunId: null, syncedAt: now },
        { id: 'k_prune', projectId: 'proj_gbp', locationName: LOCATION, month: prunable, keyword: 'ancient keyword', valueCount: 7, valueThreshold: null, syncRunId: null, syncedAt: now },
      ]).run()

      seedRun(db, 'run_2')
      await executeGbpSync(db, 'run_2', 'proj_gbp', { config: testConfig() })

      const months = db.select().from(gbpKeywordMonthly)
        .where(eq(gbpKeywordMonthly.projectId, 'proj_gbp')).all()
        .map((r) => r.month)

      // Older in-retention month survived; beyond-retention month pruned.
      expect(months).toContain(preserved)
      expect(months).not.toContain(prunable)
      // Plus the three freshly-fetched months.
      expect(months).toContain(monthsAgoKey(1))

      // Re-run with a new run id: fetched months are replaced (not duplicated).
      seedRun(db, 'run_3')
      await executeGbpSync(db, 'run_3', 'proj_gbp', { config: testConfig() })

      const afterReRun = db.select().from(gbpKeywordMonthly)
        .where(and(eq(gbpKeywordMonthly.projectId, 'proj_gbp'), eq(gbpKeywordMonthly.month, monthsAgoKey(1)))).all()
      expect(afterReRun).toHaveLength(1)
      expect(afterReRun[0]!.syncRunId).toBe('run_3')
      // The preserved older month is untouched by the re-run.
      expect(
        db.select().from(gbpKeywordMonthly)
          .where(and(eq(gbpKeywordMonthly.projectId, 'proj_gbp'), eq(gbpKeywordMonthly.month, preserved))).all(),
      ).toHaveLength(1)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('executeGbpSync: daily metrics history', () => {
  /** Google answers with every requested day. `value` marks which sync a stored number came from. */
  function googleReports(value: number): void {
    fetchDailyMetricsMock.mockImplementation(async (_token: string, _location: string, range: { startDate: Date; endDate: Date }) => {
      const rows: Array<{ date: string; metric: string; value: number }> = []
      const lastDay = range.endDate.toISOString().slice(0, 10)
      for (let date = range.startDate.toISOString().slice(0, 10); date <= lastDay; date = shiftIsoCalendarDate(date, 1)) {
        rows.push({ date, metric: 'WEBSITE_CLICKS', value }, { date, metric: 'CALL_CLICKS', value })
      }
      return rows
    })
  }

  test('a sync updates the days Google sent, never deletes a stored day and leaves no gap after a pause', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { db, tmpDir } = createTempDb()
    const sync = async (runId: string, daysOfMetrics?: number) => {
      seedRun(db, runId)
      await executeGbpSync(db, runId, 'proj_gbp', { config: testConfig(), daysOfMetrics })
      return db.select({ status: runs.status }).from(runs).where(eq(runs.id, runId)).get()?.status
    }
    const storedSpans = () => db
      .select({ value: gbpDailyMetrics.value, from: min(gbpDailyMetrics.date), to: max(gbpDailyMetrics.date), rows: count() })
      .from(gbpDailyMetrics).groupBy(gbpDailyMetrics.value).orderBy(gbpDailyMetrics.value).all()
    try {
      vi.setSystemTime(new Date('2026-06-10T12:50:00.000Z'))
      seedProject(db)
      // A day another location stored, inside every range fetched below.
      db.insert(gbpDailyMetrics).values({ id: 'sibling', projectId: 'proj_gbp', locationName: 'locations/67890', date: '2026-06-01', metric: 'WEBSITE_CLICKS', value: 1, syncRunId: null }).run()
      const sibling = { value: 1, from: '2026-06-01', to: '2026-06-01', rows: 1 }

      googleReports(5)
      expect(await sync('run_long', 180)).toBe('completed')
      expect(storedSpans()).toEqual([sibling, { value: 5, from: '2025-12-12', to: '2026-06-09', rows: 360 }])

      // The next day's routine sync fetches 30 days, which Google has restated.
      vi.setSystemTime(new Date('2026-06-11T12:50:00.000Z'))
      googleReports(7)
      expect(await sync('run_routine')).toBe('completed')
      const afterRoutine = [
        sibling,
        { value: 5, from: '2025-12-12', to: '2026-05-11', rows: 302 },
        { value: 7, from: '2026-05-12', to: '2026-06-10', rows: 60 },
      ]
      expect(storedSpans()).toEqual(afterRoutine)

      // A failed fetch loses nothing, and neither does an answer with no days.
      fetchDailyMetricsMock.mockRejectedValueOnce(new GbpApiError('Backend Error', 500, null, {}))
      expect(await sync('run_failed')).toBe('failed')
      fetchDailyMetricsMock.mockResolvedValueOnce([])
      expect(await sync('run_empty')).toBe('completed')
      expect(storedSpans()).toEqual(afterRoutine)

      // A sync that started before midnight and saved last updates its own days
      // without duplicates, and leaves the newer day it never asked for.
      vi.setSystemTime(new Date('2026-06-10T23:59:00.000Z'))
      googleReports(8)
      expect(await sync('run_late')).toBe('completed')
      expect(storedSpans()).toEqual([
        sibling,
        { value: 5, from: '2025-12-12', to: '2026-05-10', rows: 300 },
        { value: 7, from: '2026-06-10', to: '2026-06-10', rows: 2 },
        { value: 8, from: '2026-05-11', to: '2026-06-09', rows: 60 },
      ])

      // Two months without a sync, then a short one: it starts a week before this
      // location's newest stored day, so no day is missing and late numbers are
      // read again. Another location that kept syncing does not move that start.
      const now = '2026-08-12T12:50:00.000Z'
      db.insert(gbpLocations).values({ id: 'loc_2', projectId: 'proj_gbp', accountName: 'accounts/1', locationName: 'locations/67890', displayName: 'Sibling', selected: false, createdAt: now, updatedAt: now }).run()
      db.insert(gbpDailyMetrics).values({ id: 'sibling-2', projectId: 'proj_gbp', locationName: 'locations/67890', date: '2026-08-10', metric: 'WEBSITE_CLICKS', value: 1, syncRunId: null }).run()
      vi.setSystemTime(new Date(now))
      googleReports(9)
      expect(await sync('run_after_pause', 3)).toBe('completed')
      expect(storedSpans()).toEqual([
        { ...sibling, to: '2026-08-10', rows: 2 },
        { value: 5, from: '2025-12-12', to: '2026-05-10', rows: 300 },
        { value: 8, from: '2026-05-11', to: '2026-06-02', rows: 46 },
        { value: 9, from: '2026-06-03', to: '2026-08-11', rows: 140 },
      ])

      // A longer pause than Google serves asks for the 540 days it does.
      vi.setSystemTime(new Date('2028-03-01T12:50:00.000Z'))
      expect(await sync('run_after_years')).toBe('completed')
      expect(fetchDailyMetricsMock.mock.lastCall![2].startDate.toISOString().slice(0, 10)).toBe('2026-09-08')
    } finally {
      vi.useRealTimers()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('executeGbpSync — Places enrichment (#648)', () => {
  const PLACE_ID = 'ChIJharborline'
  const LODGING = { name: `${LOCATION}/lodging`, pools: { pool: true } }

  function placesConfig(places: NonNullable<CanonryConfig['places']>): CanonryConfig {
    return { ...testConfig(), places }
  }

  function placeRows(db: ReturnType<typeof createClient>) {
    return db.select().from(gbpPlaceDetails).where(eq(gbpPlaceDetails.projectId, 'proj_gbp')).all()
  }

  test('discards the entire location write if cancelled during Place Details', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { placeId: PLACE_ID })
      seedRun(db, 'stopped')
      getLodgingMock.mockResolvedValue(LODGING)
      getPlaceDetailsMock.mockImplementationOnce(async () => {
        db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: new Date().toISOString() }).where(eq(runs.id, 'stopped')).run()
        return { id: PLACE_ID, servesBreakfast: true }
      })
      const result = await executeGbpSync(db, 'stopped', 'proj_gbp', { config: placesConfig({ apiKey: 'K', tier: 'atmosphere' }) })
      expect(placeRows(db)).toEqual([])
      expect(db.select().from(gbpLodgingSnapshots).all()).toEqual([])
      expect(result).toBe(false)
    } finally {
      db.$client.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('snapshots Place Details for a lodging location with a placeId + key', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { placeId: PLACE_ID })
      seedRun(db, 'run_1')
      getLodgingMock.mockResolvedValue(LODGING)
      getPlaceDetailsMock.mockResolvedValue({ id: 'p', servesBreakfast: true, allowsDogs: false })

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: placesConfig({ apiKey: 'K', tier: 'atmosphere' }) })

      expect(getPlaceDetailsMock).toHaveBeenCalledWith(PLACE_ID, 'K', expect.objectContaining({ tier: 'atmosphere' }))
      const rows = placeRows(db)
      expect(rows).toHaveLength(1)
      expect(rows[0]!.placeId).toBe(PLACE_ID)
      expect(rows[0]!.tier).toBe('atmosphere')
      expect(rows[0]!.syncRunId).toBe('run_1')
      expect((rows[0]!.attributes as { servesBreakfast?: boolean }).servesBreakfast).toBe(true)
      expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()!.status).toBe('completed')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('does NOT call Places when no API key is configured', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { placeId: PLACE_ID })
      seedRun(db, 'run_1')
      getLodgingMock.mockResolvedValue(LODGING)

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() }) // no places config

      expect(getPlaceDetailsMock).not.toHaveBeenCalled()
      expect(placeRows(db)).toHaveLength(0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('does NOT call Places when tier is off', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { placeId: PLACE_ID })
      seedRun(db, 'run_1')
      getLodgingMock.mockResolvedValue(LODGING)

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: placesConfig({ apiKey: 'K', tier: 'off' }) })

      expect(getPlaceDetailsMock).not.toHaveBeenCalled()
      expect(placeRows(db)).toHaveLength(0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('does NOT call Places for a non-lodging location', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { placeId: PLACE_ID })
      seedRun(db, 'run_1')
      getLodgingMock.mockResolvedValue(null) // not lodging-capable

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: placesConfig({ apiKey: 'K', tier: 'atmosphere' }) })

      expect(getPlaceDetailsMock).not.toHaveBeenCalled()
      expect(placeRows(db)).toHaveLength(0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('does NOT call Places when the location has no placeId', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db) // no placeId
      seedRun(db, 'run_1')
      getLodgingMock.mockResolvedValue(LODGING)

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: placesConfig({ apiKey: 'K', tier: 'atmosphere' }) })

      expect(getPlaceDetailsMock).not.toHaveBeenCalled()
      expect(placeRows(db)).toHaveLength(0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('refresh cadence: skips the Places call on an immediate re-run within the interval', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { placeId: PLACE_ID })
      getLodgingMock.mockResolvedValue(LODGING)
      const cfg = placesConfig({ apiKey: 'K', tier: 'atmosphere', refreshIntervalDays: 7 })

      seedRun(db, 'run_1')
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: cfg })
      seedRun(db, 'run_2')
      await executeGbpSync(db, 'run_2', 'proj_gbp', { config: cfg })

      // Snapshot from run_1 is seconds old (< 7d) → run_2 must not re-fetch.
      expect(getPlaceDetailsMock).toHaveBeenCalledTimes(1)
      expect(placeRows(db)).toHaveLength(1)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('refresh cadence: a stable listing past the interval is not re-fetched on every sync', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { placeId: PLACE_ID })
      getLodgingMock.mockResolvedValue(LODGING)
      const content = { id: 'p', servesBreakfast: true }
      getPlaceDetailsMock.mockResolvedValue(content)
      const cfg = placesConfig({ apiKey: 'K', tier: 'atmosphere', refreshIntervalDays: 7 })

      // Existing snapshot 10 days old whose content matches what the next fetch
      // returns, so the fetch finds the listing UNCHANGED (the common steady
      // state — amenities change rarely).
      db.insert(gbpPlaceDetails).values({
        id: 'seed', projectId: 'proj_gbp', locationName: LOCATION, placeId: PLACE_ID,
        contentHash: hashPlaceDetails(content), tier: 'atmosphere', attributes: content,
        syncedAt: new Date(Date.now() - 10 * 86_400_000).toISOString(), syncRunId: null,
      }).run()

      // First sync: 10d old → re-fetch; unchanged → no new row, but the row's
      // syncedAt is re-stamped to now so the cadence gate can throttle next time.
      seedRun(db, 'run_1')
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: cfg })
      expect(getPlaceDetailsMock).toHaveBeenCalledTimes(1)
      expect(placeRows(db)).toHaveLength(1)

      // Immediate second sync: just verified (< 7d) → must NOT re-fetch (the bug
      // was that an unchanged listing past the interval re-fetched every sync).
      seedRun(db, 'run_2')
      await executeGbpSync(db, 'run_2', 'proj_gbp', { config: cfg })
      expect(getPlaceDetailsMock).toHaveBeenCalledTimes(1)
      expect(placeRows(db)).toHaveLength(1)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('snapshot-on-change: re-fetch with identical content adds no new row; changed content does', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { placeId: PLACE_ID })
      getLodgingMock.mockResolvedValue(LODGING)
      const cfg = placesConfig({ apiKey: 'K', tier: 'atmosphere', refreshIntervalDays: 0 }) // always re-fetch

      getPlaceDetailsMock.mockResolvedValue({ id: 'p', servesBreakfast: true })
      seedRun(db, 'run_1')
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: cfg })
      seedRun(db, 'run_2')
      await executeGbpSync(db, 'run_2', 'proj_gbp', { config: cfg })
      // Identical content → no second row even though the fetch ran twice.
      expect(getPlaceDetailsMock).toHaveBeenCalledTimes(2)
      expect(placeRows(db)).toHaveLength(1)

      // Changed content → a new snapshot.
      getPlaceDetailsMock.mockResolvedValue({ id: 'p', servesBreakfast: false })
      seedRun(db, 'run_3')
      await executeGbpSync(db, 'run_3', 'proj_gbp', { config: cfg })
      expect(placeRows(db)).toHaveLength(2)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('a Places API error does not fail the run (supplemental, best-effort)', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { placeId: PLACE_ID })
      seedRun(db, 'run_1')
      getLodgingMock.mockResolvedValue(LODGING)
      getPlaceDetailsMock.mockRejectedValue(new Error('Places 403 PERMISSION_DENIED'))

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: placesConfig({ apiKey: 'K', tier: 'atmosphere' }) })

      // Metrics/keywords/lodging succeeded → run completes; Places error swallowed.
      expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()!.status).toBe('completed')
      expect(placeRows(db)).toHaveLength(0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('executeGbpSync — lodging snapshot freshness', () => {
  const LODGING = { name: `${LOCATION}/lodging`, pools: { pool: true } }

  function lodgingRows(db: ReturnType<typeof createClient>) {
    return db.select().from(gbpLodgingSnapshots).where(eq(gbpLodgingSnapshots.projectId, 'proj_gbp')).all()
  }

  test('an unchanged lodging re-fetch re-stamps the latest snapshot (no new row, syncedAt advances)', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      getLodgingMock.mockResolvedValue(LODGING)

      // Existing snapshot 30 days old whose content matches what the fetch
      // returns, so the sync finds the lodging profile UNCHANGED — the common
      // steady state (hotel attributes change rarely). Before the touch this
      // row kept its 30-day-old syncedAt and read as stale.
      const oldSyncedAt = new Date(Date.now() - 30 * 86_400_000).toISOString()
      db.insert(gbpLodgingSnapshots).values({
        id: 'seed_lodging',
        projectId: 'proj_gbp',
        locationName: LOCATION,
        contentHash: hashLodging(LODGING),
        attributes: LODGING,
        populatedGroupCount: countPopulatedGroups(LODGING),
        syncedAt: oldSyncedAt,
        syncRunId: null,
      }).run()

      seedRun(db, 'run_1')
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })

      const rows = lodgingRows(db)
      expect(rows).toHaveLength(1)                  // unchanged → no duplicate row
      expect(rows[0]!.id).toBe('seed_lodging')       // same row, touched in place
      expect(rows[0]!.syncRunId).toBe('run_1')       // re-stamped by this run
      // Freshness advanced: the row no longer reads as 30 days stale.
      expect(new Date(rows[0]!.syncedAt).getTime()).toBeGreaterThan(new Date(oldSyncedAt).getTime())
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('changed lodging content appends a new snapshot (snapshot-on-change preserved)', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)

      getLodgingMock.mockResolvedValue(LODGING)
      seedRun(db, 'run_1')
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })
      expect(lodgingRows(db)).toHaveLength(1)

      // Different attributes → a new content hash → a new snapshot row, so the
      // touch must not swallow a genuine change.
      getLodgingMock.mockResolvedValue({ ...LODGING, services: { roomService: true } })
      seedRun(db, 'run_2')
      await executeGbpSync(db, 'run_2', 'proj_gbp', { config: testConfig() })
      expect(lodgingRows(db)).toHaveLength(2)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('first-ever lodging sync inserts a snapshot (no prior row to touch)', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      getLodgingMock.mockResolvedValue(LODGING)

      seedRun(db, 'run_1')
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })

      const rows = lodgingRows(db)
      expect(rows).toHaveLength(1)
      expect(rows[0]!.syncRunId).toBe('run_1')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('executeGbpSync — owner-set attributes snapshot', () => {
  const ATTRS = [
    { name: 'attributes/has_onsite_services', valueType: 'BOOL', values: [true], unsetValues: [], uris: [] },
    { name: 'attributes/url_instagram', valueType: 'URL', values: [], unsetValues: [], uris: ['https://instagram.com/x'] },
  ]

  function attrRows(db: ReturnType<typeof createClient>) {
    return db.select().from(gbpAttributesSnapshots).where(eq(gbpAttributesSnapshots.projectId, 'proj_gbp')).all()
  }

  test('first sync writes a snapshot with the owner attributes + count', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      getAttributesMock.mockResolvedValue(ATTRS)
      seedRun(db, 'run_1')

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })

      const rows = attrRows(db)
      expect(rows).toHaveLength(1)
      expect(rows[0]!.attributeCount).toBe(2)
      expect(rows[0]!.syncRunId).toBe('run_1')
      expect(rows[0]!.attributes).toEqual(ATTRS)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('unchanged attributes re-stamp the latest row (no duplicate)', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      getAttributesMock.mockResolvedValue(ATTRS)
      const oldSyncedAt = new Date(Date.now() - 30 * 86_400_000).toISOString()
      db.insert(gbpAttributesSnapshots).values({
        id: 'seed_attrs',
        projectId: 'proj_gbp',
        locationName: LOCATION,
        contentHash: hashAttributes(ATTRS),
        attributes: ATTRS,
        attributeCount: 2,
        syncedAt: oldSyncedAt,
        syncRunId: null,
      }).run()

      seedRun(db, 'run_1')
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })

      const rows = attrRows(db)
      expect(rows).toHaveLength(1)
      expect(rows[0]!.id).toBe('seed_attrs')
      expect(rows[0]!.syncRunId).toBe('run_1')
      expect(new Date(rows[0]!.syncedAt).getTime()).toBeGreaterThan(new Date(oldSyncedAt).getTime())
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('changed attributes append a new snapshot', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      getAttributesMock.mockResolvedValue(ATTRS)
      seedRun(db, 'run_1')
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })
      expect(attrRows(db)).toHaveLength(1)

      getAttributesMock.mockResolvedValue([...ATTRS, { name: 'attributes/is_owned_by_women', valueType: 'BOOL', values: [true], unsetValues: [], uris: [] }])
      seedRun(db, 'run_2')
      await executeGbpSync(db, 'run_2', 'proj_gbp', { config: testConfig() })
      const rows = attrRows(db)
      expect(rows).toHaveLength(2)
      expect(Math.max(...rows.map((r) => r.attributeCount))).toBe(3)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('changed REPEATED_ENUM unset values append a new snapshot', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      getAttributesMock.mockResolvedValue([{ name: 'attributes/payments', valueType: 'REPEATED_ENUM', values: ['cash'], unsetValues: ['check'], uris: [] }])
      seedRun(db, 'run_1')
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })
      expect(attrRows(db)).toHaveLength(1)

      getAttributesMock.mockResolvedValue([{ name: 'attributes/payments', valueType: 'REPEATED_ENUM', values: ['cash'], unsetValues: ['credit_card'], uris: [] }])
      seedRun(db, 'run_2')
      await executeGbpSync(db, 'run_2', 'proj_gbp', { config: testConfig() })

      const rows = attrRows(db)
      const expectedHashes = [
        hashAttributes([{ name: 'attributes/payments', valueType: 'REPEATED_ENUM', values: ['cash'], unsetValues: ['check'], uris: [] }]),
        hashAttributes([{ name: 'attributes/payments', valueType: 'REPEATED_ENUM', values: ['cash'], unsetValues: ['credit_card'], uris: [] }]),
      ]
      expect(rows).toHaveLength(2)
      expect(rows.map((r) => r.contentHash).sort()).toEqual(expectedHashes.sort())
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('executeGbpSync — reviews', () => {
  const PLACE_ID = 'ChIJharborline'
  const HOUR = 3_600_000
  const DAY = 24 * HOUR

  function ago(ms: number): string {
    return new Date(Date.now() - ms).toISOString()
  }

  function v4Review(id: string, starRating: number, updateTime: string, extra: Partial<Record<string, unknown>> = {}) {
    return {
      reviewName: `accounts/1/${LOCATION}/reviews/${id}`,
      starRating,
      comment: `Comment ${id}`,
      reviewerName: `Reviewer ${id}`,
      createTime: updateTime,
      updateTime,
      replyComment: null,
      replyUpdateTime: null,
      ...extra,
    }
  }

  function placeReview(id: string, starRating: number, publishTime: string) {
    return {
      reviewName: `places/${PLACE_ID}/reviews/${id}`,
      starRating,
      comment: `Comment ${id}`,
      reviewerName: `Reviewer ${id}`,
      publishTime,
      googleMapsUri: `https://www.google.com/maps/reviews/${id}`,
    }
  }

  function reviewsByName(db: ReturnType<typeof createClient>) {
    const rows = db.select().from(gbpReviews).where(eq(gbpReviews.projectId, 'proj_gbp')).all()
    return new Map(rows.map((r) => [r.reviewName.split('/').at(-1)!, r]))
  }

  function ratingRows(db: ReturnType<typeof createClient>) {
    return db.select().from(gbpReviewRatings).where(eq(gbpReviewRatings.projectId, 'proj_gbp')).all()
      .sort((a, b) => a.firstObservedAt.localeCompare(b.firstObservedAt))
  }

  function location(db: ReturnType<typeof createClient>) {
    return db.select().from(gbpLocations).where(eq(gbpLocations.id, 'loc_1')).get()!
  }

  const placesOn = (): CanonryConfig => ({ ...testConfig(), places: { apiKey: 'K', tier: 'atmosphere' } })

  /** Moves every stored Places fetch a day earlier, as if the next sync ran a day later. Order is preserved. */
  function aDayPasses(db: ReturnType<typeof createClient>) {
    for (const row of db.select().from(gbpReviewRatings).where(eq(gbpReviewRatings.origin, 'places')).all()) {
      db.update(gbpReviewRatings)
        .set({ observedAt: new Date(Date.parse(row.observedAt) - DAY).toISOString() })
        .where(eq(gbpReviewRatings.id, row.id))
        .run()
    }
  }

  test('the first Business Profile sync records a silent baseline, even for a recent 1-star review', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { placeId: PLACE_ID })
      seedRun(db, 'run_1')
      listReviewsMock.mockResolvedValue({
        reviews: [v4Review('bad', 1, ago(2 * HOUR)), v4Review('good', 5, ago(3 * DAY))],
        averageRating: 4.2,
        totalReviewCount: 2,
        stoppedEarly: false,
      })

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: placesOn() })

      // Every page is read before a baseline exists.
      expect(listReviewsMock).toHaveBeenCalledWith('tok', 'accounts/1', LOCATION, { stopBefore: null })
      const reviews = reviewsByName(db)
      expect(reviews.get('bad')!.alertState).toBe('baseline')
      expect(reviews.get('good')!.alertState).toBe('baseline')
      expect(ratingRows(db)).toMatchObject([{ origin: 'gbp', rating: 4.2, reviewCount: 2, alertState: 'baseline' }])
      expect(location(db)).toMatchObject({ reviewsAccess: 'ok', reviewsAccessReason: null })
      // With Business Profile access, the paid Places fallback is not called.
      expect(getPlaceReviewSignalsMock).not.toHaveBeenCalled()
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('a later sync queues only the new negative review and pages back to a week before the newest stored one', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      seedRun(db, 'run_1')
      const known = v4Review('known', 5, ago(10 * DAY))
      listReviewsMock.mockResolvedValue({ reviews: [known], averageRating: 5, totalReviewCount: 1, stoppedEarly: false })
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })

      seedRun(db, 'run_2')
      listReviewsMock.mockResolvedValue({
        reviews: [v4Review('bad', 2, ago(HOUR)), v4Review('fine', 4, ago(2 * HOUR)), known],
        averageRating: 3.7,
        totalReviewCount: 3,
        stoppedEarly: false,
      })
      await executeGbpSync(db, 'run_2', 'proj_gbp', { config: testConfig() })

      const stopBefore = (listReviewsMock.mock.calls[1]![3] as { stopBefore: string }).stopBefore
      expect(stopBefore).toBe(new Date(Date.parse(known.updateTime) - 7 * DAY).toISOString())
      const reviews = reviewsByName(db)
      expect(reviews.get('bad')!.alertState).toBe('pending')
      expect(reviews.get('fine')!.alertState).toBe('none')
      expect(reviews.get('known')!.alertState).toBe('baseline')
      // A falling Business Profile average never alerts on its own: each review already does.
      expect(ratingRows(db).map((r) => [r.rating, r.alertState])).toEqual([[5, 'baseline'], [3.7, 'none']])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('an edit that lowers the rating queues an alert; a new timestamp or an owner reply alone does not', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      seedRun(db, 'run_1')
      listReviewsMock.mockResolvedValue({
        reviews: [v4Review('edited', 5, ago(5 * DAY)), v4Review('replied', 1, ago(6 * DAY))],
        averageRating: 3,
        totalReviewCount: 2,
        stoppedEarly: false,
      })
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })

      seedRun(db, 'run_2')
      listReviewsMock.mockResolvedValue({
        reviews: [
          v4Review('edited', 2, ago(HOUR), { comment: 'Changed my mind.' }),
          v4Review('replied', 1, ago(2 * HOUR), { replyComment: 'We are sorry.', replyUpdateTime: ago(2 * HOUR) }),
        ],
        averageRating: 1.5,
        totalReviewCount: 2,
        stoppedEarly: false,
      })
      await executeGbpSync(db, 'run_2', 'proj_gbp', { config: testConfig() })

      const reviews = reviewsByName(db)
      expect(reviews.get('edited')).toMatchObject({ alertState: 'pending', starRating: 2, comment: 'Changed my mind.' })
      expect(reviews.get('replied')).toMatchObject({ alertState: 'baseline', replyComment: 'We are sorry.' })
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test("the project's threshold decides which new reviews queue an alert", async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      writeNegativeReviewMaxStars(db, 'proj_gbp', 2, new Date().toISOString())
      seedRun(db, 'run_1')
      listReviewsMock.mockResolvedValue({ reviews: [], averageRating: null, totalReviewCount: 0, stoppedEarly: false })
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })

      seedRun(db, 'run_2')
      listReviewsMock.mockResolvedValue({
        reviews: [v4Review('three', 3, ago(HOUR)), v4Review('two', 2, ago(2 * HOUR))],
        averageRating: 2.5,
        totalReviewCount: 2,
        stoppedEarly: false,
      })
      await executeGbpSync(db, 'run_2', 'proj_gbp', { config: testConfig() })

      const reviews = reviewsByName(db)
      expect(reviews.get('two')!.alertState).toBe('pending')
      expect(reviews.get('three')!.alertState).toBe('none')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('a negative review first seen after the alert window is recorded as stale', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      seedRun(db, 'run_1')
      listReviewsMock.mockResolvedValue({ reviews: [], averageRating: null, totalReviewCount: null, stoppedEarly: false })
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })

      seedRun(db, 'run_2')
      listReviewsMock.mockResolvedValue({ reviews: [v4Review('old', 1, ago(45 * DAY))], averageRating: 1, totalReviewCount: 1, stoppedEarly: false })
      await executeGbpSync(db, 'run_2', 'proj_gbp', { config: testConfig() })

      // A location with no reviews still gets a baseline marker, so its first review is not swallowed as baseline.
      expect(reviewsByName(db).get('old')!.alertState).toBe('stale')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('gated v4 is recorded on the location, does not fail the run, and falls back to Places', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { placeId: PLACE_ID })
      seedRun(db, 'run_1')
      getPlaceReviewSignalsMock.mockResolvedValue({
        rating: 4.6,
        userRatingCount: 212,
        reviews: [placeReview('p1', 5, ago(20 * DAY))],
      })

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: placesOn() })

      expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()!.status).toBe('completed')
      expect(location(db)).toMatchObject({ reviewsAccess: 'unavailable', reviewsAccessReason: 'SERVICE_DISABLED' })
      expect(location(db).reviewsCheckedAt).toBeTruthy()
      expect(getPlaceReviewSignalsMock).toHaveBeenCalledWith(PLACE_ID, 'K')
      expect(reviewsByName(db).get('p1')).toMatchObject({ origin: 'places', alertState: 'baseline', reviewUri: 'https://www.google.com/maps/reviews/p1' })
      expect(ratingRows(db)).toMatchObject([{ origin: 'places', rating: 4.6, reviewCount: 212, alertState: 'baseline' }])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('does not start a paid Places fallback after cancellation during a reviews request', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { placeId: PLACE_ID })
      seedRun(db, 'first')
      listReviewsMock.mockImplementationOnce(async () => {
        db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: new Date().toISOString() }).where(eq(runs.id, 'first')).run()
        throw serviceDisabled()
      })
      await expect(executeGbpSync(db, 'first', 'proj_gbp', { config: placesOn() })).resolves.toBe(false)
      expect(getPlaceReviewSignalsMock).not.toHaveBeenCalled()
      expect(ratingRows(db)).toEqual([])

      seedRun(db, 'current')
      await executeGbpSync(db, 'current', 'proj_gbp', { config: placesOn() })
      expect(getPlaceReviewSignalsMock).toHaveBeenCalledExactlyOnceWith(PLACE_ID, 'K')
    } finally {
      db.$client.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('the Places fallback only runs on the atmosphere tier, with a key, for a location on Maps', async () => {
    for (const [config, placeId] of [
      [{ ...testConfig(), places: { apiKey: 'K', tier: 'pro' } }, PLACE_ID],
      [{ ...testConfig(), places: { tier: 'atmosphere' } }, PLACE_ID],
      [placesOn(), undefined],
    ] as Array<[CanonryConfig, string | undefined]>) {
      const { db, tmpDir } = createTempDb()
      try {
        getPlaceReviewSignalsMock.mockClear()
        seedProject(db, { placeId })
        seedRun(db, 'run_1')
        await executeGbpSync(db, 'run_1', 'proj_gbp', { config })
        expect(getPlaceReviewSignalsMock).not.toHaveBeenCalled()
        expect(ratingRows(db)).toHaveLength(0)
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
    }
  })

  test('Places: a falling rating and a new low review are queued; an old one surfacing by relevance is stale', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db, { placeId: PLACE_ID })
      seedRun(db, 'run_1')
      getPlaceReviewSignalsMock.mockResolvedValue({ rating: 4.6, userRatingCount: 100, reviews: [placeReview('p1', 5, ago(20 * DAY))] })
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: placesOn() })

      aDayPasses(db)
      seedRun(db, 'run_2')
      getPlaceReviewSignalsMock.mockResolvedValue({
        rating: 4.5,
        userRatingCount: 101,
        reviews: [placeReview('p2', 2, ago(3 * HOUR)), placeReview('p1', 5, ago(20 * DAY)), placeReview('p0', 1, ago(200 * DAY))],
      })
      await executeGbpSync(db, 'run_2', 'proj_gbp', { config: placesOn() })

      const reviews = reviewsByName(db)
      expect(reviews.get('p2')!.alertState).toBe('pending')
      expect(reviews.get('p0')!.alertState).toBe('stale')
      expect(reviews.get('p1')!.alertState).toBe('baseline')
      const ratings = ratingRows(db)
      expect(ratings).toHaveLength(2)
      expect(ratings[1]).toMatchObject({
        rating: 4.5, reviewCount: 101, previousRating: 4.6, previousReviewCount: 100, alertState: 'pending',
      })

      // A second sync the same day does not call Places again.
      seedRun(db, 'run_3')
      await executeGbpSync(db, 'run_3', 'proj_gbp', { config: placesOn() })
      expect(getPlaceReviewSignalsMock).toHaveBeenCalledTimes(2)

      // The next day, an unchanged rating re-stamps the latest row instead of adding one.
      aDayPasses(db)
      seedRun(db, 'run_4')
      await executeGbpSync(db, 'run_4', 'proj_gbp', { config: placesOn() })
      expect(getPlaceReviewSignalsMock).toHaveBeenCalledTimes(3)
      const latest = ratingRows(db)
      expect(latest).toHaveLength(2)
      expect(latest[1]).toMatchObject({ rating: 4.5, alertState: 'pending', syncRunId: 'run_4' })
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('a transient v4 failure is recorded as an error and leaves the rest of the sync intact', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      seedRun(db, 'run_1')
      listReviewsMock.mockRejectedValue(new GbpApiError('Backend Error', 500, null, {}))

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })

      expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()!.status).toBe('completed')
      expect(location(db)).toMatchObject({ reviewsAccess: 'error', reviewsAccessReason: 'HTTP_500' })
      expect(db.select().from(gbpReviews).all()).toHaveLength(0)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('executeGbpSync outcome telemetry', () => {
  function outcomes() {
    return trackEvent.mock.calls.filter((call) => call[0] === 'feature.completed').map((call) => call.slice(1))
  }

  test('reports the sync with rows and locations, and v4 reviews Google has not enabled as skipped', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      seedRun(db, 'run_1')

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })

      // One trailing-window keyword row plus one per complete month (three).
      expect(outcomes()).toEqual([
        [
          { operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'gbp', operation: 'sync', trigger: 'manual', status: 'succeeded', durationBucket: 'under_1s', counts: { rows: 4, items: 1, failures: 0 } },
          undefined,
        ],
        [
          {
            operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'gbp', operation: 'reviews', trigger: 'manual', status: 'skipped', reasonCode: 'PERMISSION_MISSING',
            durationBucket: 'under_1s', counts: { items: 1, reviews: 0, skipped: 1, failures: 0 },
          },
          { errorCode: 'PERMISSION_MISSING' },
        ],
      ])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  // Each case stops at a different place: the profile write's run check, a
  // request that fails after the cancel, and the final run write.
  test.each([
    ['while Google lists its locations', 'answers'],
    ['while Google lists its locations', 'fails'],
    ['while a location loads', 'answers'],
  ] as const)('reports a sync cancelled %s as cancelled, once, when the request %s', async (when, answer) => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      seedRun(db, 'run_1')
      const cancel = () => db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: new Date().toISOString() }).where(eq(runs.id, 'run_1')).run()
      if (when === 'while a location loads') {
        fetchDailyMetricsMock.mockImplementationOnce(async () => {
          cancel()
          return []
        })
      } else {
        listLocationsMock.mockImplementationOnce(async () => {
          cancel()
          if (answer === 'fails') throw new GbpApiError('Backend Error', 500, null, {})
          return [listedLocation()]
        })
      }

      await expect(executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })).resolves.toBe(false)

      expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, error: null })
      expect(outcomes()).toEqual([[
        { operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'gbp', operation: 'sync', trigger: 'manual', status: 'cancelled', reasonCode: 'CANCELLED_BY_USER', durationBucket: 'under_1s' },
        { errorCode: 'CANCELLED_BY_USER' },
      ]])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('reports nothing for a sync cancelled before it started', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      seedRun(db, 'run_1')
      db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: new Date().toISOString() }).where(eq(runs.id, 'run_1')).run()

      await expect(executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })).resolves.toBe(false)

      expect(listLocationsMock).not.toHaveBeenCalled()
      expect(outcomes()).toEqual([])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('reports the reviews Business Profile returned, and a transient v4 failure by its HTTP class', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      seedRun(db, 'run_1')
      seedRun(db, 'run_2')
      const review = (id: string) => ({
        reviewName: `accounts/1/${LOCATION}/reviews/${id}`, starRating: 5, comment: 'Great', reviewerName: 'Guest',
        createTime: '2026-10-01T00:00:00.000Z', updateTime: '2026-10-01T00:00:00.000Z', replyComment: null, replyUpdateTime: null,
      })
      listReviewsMock.mockResolvedValue({ reviews: [review('a'), review('b')], averageRating: 5, totalReviewCount: 2, stoppedEarly: false })

      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })
      listReviewsMock.mockRejectedValue(new GbpApiError('Backend Error', 500, null, {}))
      await executeGbpSync(db, 'run_2', 'proj_gbp', { config: testConfig() })

      const reviews = outcomes().filter(([properties]) => properties.operation === 'reviews')
      expect(reviews).toEqual([
        [
          { operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'gbp', operation: 'reviews', trigger: 'manual', status: 'succeeded', durationBucket: 'under_1s', counts: { items: 1, reviews: 2, skipped: 0, failures: 0 } },
          undefined,
        ],
        [
          {
            operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'gbp', operation: 'reviews', trigger: 'manual', status: 'failed', reasonCode: 'HTTP_5XX',
            durationBucket: 'under_1s', counts: { items: 1, reviews: 0, skipped: 0, failures: 1 },
          },
          { errorCode: 'HTTP_5XX' },
        ],
      ])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('reports a location that failed, the API access gate, and an unselected location by reason, with no reviews outcome', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      seedRun(db, 'run_1')
      seedRun(db, 'run_2')
      seedRun(db, 'run_3')

      fetchDailyMetricsMock.mockRejectedValue(new GbpApiError('Permission denied', 403, 'PERMISSION_DENIED', {}))
      await executeGbpSync(db, 'run_1', 'proj_gbp', { config: testConfig() })
      listLocationsMock.mockRejectedValue(new GbpApiError('Quota exceeded', 429, 'RATE_LIMIT_EXCEEDED', {}, 0))
      await expect(executeGbpSync(db, 'run_2', 'proj_gbp', { config: testConfig() })).rejects.toThrow('Quota exceeded')
      db.update(gbpLocations).set({ selected: false }).where(eq(gbpLocations.id, 'loc_1')).run()
      await expect(executeGbpSync(db, 'run_3', 'proj_gbp', { config: testConfig() })).rejects.toThrow(GBP_NO_SELECTED_LOCATIONS_ERROR)

      expect(outcomes()).toEqual([
        [
          {
            operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'gbp', operation: 'sync', trigger: 'manual', status: 'failed', reasonCode: 'PERMISSION_MISSING',
            errorName: 'GbpApiError', durationBucket: 'under_1s', counts: { rows: 0, items: 0, failures: 1 },
          },
          { errorCode: 'PERMISSION_MISSING' },
        ],
        [
          {
            operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'gbp', operation: 'sync', trigger: 'manual', status: 'failed', reasonCode: 'QUOTA_EXCEEDED',
            errorName: 'GbpApiError', durationBucket: 'under_1s',
          },
          { errorCode: 'QUOTA_EXCEEDED' },
        ],
        [
          {
            operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'gbp', operation: 'sync', trigger: 'manual', status: 'failed', reasonCode: 'PROPERTY_NOT_FOUND',
            errorName: 'Error', durationBucket: 'under_1s',
          },
          { errorCode: 'PROPERTY_NOT_FOUND' },
        ],
      ])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('executes and reports a scheduled sync once across concurrent and late delivery', async () => {
    const { db, tmpDir } = createTempDb()
    try {
      seedProject(db)
      db.insert(runs).values({
        id: 'run_scheduled', projectId: 'proj_gbp', kind: 'gbp-sync', status: 'queued', trigger: 'scheduled', createdAt: new Date().toISOString(),
      }).run()

      const dispatch = () => executeGbpSync(db, 'run_scheduled', 'proj_gbp', { config: testConfig() })
      const claims = await Promise.all([dispatch(), dispatch()])
      const replay = await dispatch()
      expect(fetchDailyMetricsMock).toHaveBeenCalledTimes(1)
      expect(claims).toEqual([true, false])
      expect(replay).toBe(false)

      expect(outcomes()).toHaveLength(2) // One sync and one reviews outcome.
      expect(outcomes()[0]).toEqual([
        {
          operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'gbp', operation: 'sync', trigger: 'scheduled', surface: 'system', status: 'succeeded',
          durationBucket: 'under_1s', counts: { rows: 4, items: 1, failures: 0 },
        },
        undefined,
      ])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
