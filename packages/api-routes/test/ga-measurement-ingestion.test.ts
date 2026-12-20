import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import {
  RunStatuses,
} from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  gaAcquisitionDaily,
  gaLeadEventsDaily,
  gaMeasurementSyncStates,
  gaSyncCoverage,
  projects,
  runs,
} from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import type { Ga4CredentialRecord, Ga4CredentialStore } from '../src/ga.js'
import { dailyTotals, unknownWindowMetrics } from './ga-sync-fixtures.js'

function dateDaysAgo(days: number): string {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() - days)
  return date.toISOString().slice(0, 10)
}

function measurementRange(days: number) {
  return {
    startDate: dateDaysAgo(days),
    endDate: dateDaysAgo(0),
  }
}

function buildApp(leadEventNames: string[] = ['generate_lead', 'book_demo']) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-ga-measurement-ingestion-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const credentials = new Map<string, Ga4CredentialRecord>()
  const ga4CredentialStore: Ga4CredentialStore = {
    getConnection: projectName => credentials.get(projectName),
    upsertConnection: connection => {
      credentials.set(connection.projectName, connection)
      return connection
    },
    deleteConnection: projectName => credentials.delete(projectName),
  }
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true, ga4CredentialStore })
  return { app, db, credentials, tmpDir, leadEventNames }
}

type Context = ReturnType<typeof buildApp> & { projectId: string }

async function seedProject(ctx: ReturnType<typeof buildApp>): Promise<string> {
  const response = await ctx.app.inject({
    method: 'PUT',
    url: '/api/v1/projects/measurement-ingestion',
    payload: {
      displayName: 'Measurement Ingestion',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      measurement: {
        marketingHosts: ['offers.example.com'],
        brandTerms: ['Example'],
        leadEventNames: ctx.leadEventNames,
      },
    },
  })
  expect(response.statusCode).toBe(201)
  const projectId = (JSON.parse(response.body) as { id: string }).id
  const now = new Date().toISOString()
  ctx.credentials.set('measurement-ingestion', {
    projectName: 'measurement-ingestion',
    propertyId: '123456',
    clientEmail: 'measurement@test.iam.gserviceaccount.com',
    privateKey: 'fake-key',
    createdAt: now,
    updatedAt: now,
  })
  return projectId
}

async function mockLegacyGa() {
  const ga = await import('@canonry/canonry-integration-google-analytics')
  vi.spyOn(ga, 'getAccessToken').mockResolvedValue('fake-token')
  vi.spyOn(ga, 'fetchAggregateSummary').mockResolvedValue({
    periodStart: dateDaysAgo(29),
    periodEnd: dateDaysAgo(0),
    totalSessions: 10,
    totalOrganicSessions: 4,
    totalUsers: 8,
  })
  vi.spyOn(ga, 'fetchWindowSummary').mockImplementation(async (_token, _property, windowKey) => ({
    windowKey,
    periodStart: dateDaysAgo(windowKey === '7d' ? 6 : windowKey === '30d' ? 29 : 89),
    periodEnd: dateDaysAgo(0),
    totalSessions: 10,
    totalOrganicSessions: 4,
    totalDirectSessions: 2,
    totalUsers: 8,
  }))
  vi.spyOn(ga, 'fetchDailyTotals').mockResolvedValue(dailyTotals([
    { date: dateDaysAgo(1), sessions: 10, users: 8, engagementRate: 0.7, newUsers: 6},
  ]))
  vi.spyOn(ga, 'fetchWindowMetrics').mockImplementation(async (_token, _property, windowKey) => unknownWindowMetrics(windowKey))
  vi.spyOn(ga, 'fetchTrafficByLandingPage').mockResolvedValue([
    {
      date: dateDaysAgo(1),
      landingPage: '/',
      sessions: 10,
      organicSessions: 4,
      directSessions: 2,
      users: 8,
    },
  ])
  vi.spyOn(ga, 'fetchAiReferrals').mockResolvedValue([])
  vi.spyOn(ga, 'fetchSocialReferrals').mockResolvedValue([])
  // Its own component, covered in ga-search-landing-pages.test.ts.
  vi.spyOn(ga, 'fetchSearchLandingPages').mockResolvedValue({ status: 'ready', windows: [] })
  // A property with no key events, so the configured lead events are the counted set.
  vi.spyOn(ga, 'fetchKeyEventNames').mockResolvedValue([])
  return ga
}

describe('GA measurement ingestion', () => {
  let ctx: Context

  beforeEach(async () => {
    const base = buildApp()
    await base.app.ready()
    const projectId = await seedProject(base)
    ctx = { ...base, projectId }
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await ctx.app.close()
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
  })

  it('backfills 180 days on first sync, ingests every host, and records independent ready states', async () => {
    const ga = await mockLegacyGa()
    const acquisitionSpy = vi.spyOn(ga, 'fetchAcquisitionByChannel').mockResolvedValue({
      ...measurementRange(180), rows: [
      {
        date: dateDaysAgo(2),
        channelGroup: 'Paid Search',
        source: 'google',
        medium: 'cpc',
        hostName: 'offers.example.com',
        landingPage: '/quote?utm_campaign=summer',
        sessions: 6,
      },
      {
        date: dateDaysAgo(1),
        channelGroup: 'Organic Search',
        source: 'google',
        medium: 'organic',
        hostName: 'docs.example.net',
        landingPage: '/guides/solar',
        sessions: 4,
      },
    ] })
    const leadsSpy = vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue({
      ...measurementRange(180),
      attributionScope: 'landing-page',
      rows: [{
        date: dateDaysAgo(1),
        eventName: 'book_demo',
        channelGroup: 'Paid Search',
        source: 'google',
        medium: 'cpc',
        hostName: 'offers.example.com',
        landingPage: '/demo?utm_source=google',
        eventCount: 2,
      }],
    })

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/projects/measurement-ingestion/ga/sync',
      payload: { days: 30 },
    })

    expect(response.statusCode).toBe(200)
    expect(acquisitionSpy).toHaveBeenCalledWith('fake-token', '123456', 180, { dateRange: measurementRange(180) })
    expect(leadsSpy).toHaveBeenCalledWith(
      'fake-token',
      '123456',
      ['book_demo', 'generate_lead'],
      180,
      measurementRange(180),
    )
    expect(JSON.parse(response.body)).toMatchObject({
      synced: true,
      measurement: {
        acquisition: { days: 180, status: 'ready', rowCount: 2 },
        leads: { days: 180, status: 'ready', rowCount: 1, attributionScope: 'landing-page' },
      },
    })

    const acquisition = ctx.db.select().from(gaAcquisitionDaily)
      .where(eq(gaAcquisitionDaily.projectId, ctx.projectId)).all()
      .sort((a, b) => a.hostName.localeCompare(b.hostName))
    expect(acquisition.map(row => row.hostName)).toEqual([
      'docs.example.net',
      'offers.example.com',
    ])
    expect(acquisition.find(row => row.hostName === 'offers.example.com')).toMatchObject({
      channelGroup: 'Paid Search',
      landingPageNormalized: '/quote',
      sessions: 6,
    })

    expect(ctx.db.select().from(gaLeadEventsDaily)
      .where(eq(gaLeadEventsDaily.projectId, ctx.projectId)).get()).toMatchObject({
      eventName: 'book_demo',
      landingPageNormalized: '/demo',
      attributionScope: 'landing-page',
      eventCount: 2,
    })
    expect(ctx.db.select().from(gaMeasurementSyncStates)
      .where(eq(gaMeasurementSyncStates.projectId, ctx.projectId)).get()).toMatchObject({
      acquisitionStatus: 'ready',
      acquisitionError: null,
      leadStatus: 'ready',
      leadError: null,
      leadAttributionScope: 'landing-page',
    })
  })

  it('uses the requested window after first success and treats an empty report as resolved zero', async () => {
    const ga = await mockLegacyGa()
    const acquisitionSpy = vi.spyOn(ga, 'fetchAcquisitionByChannel').mockResolvedValue({
      ...measurementRange(30), rows: [],
    })
    const leadsSpy = vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue({
      ...measurementRange(30),
      attributionScope: 'landing-page',
      rows: [],
    })
    const now = new Date().toISOString()
    ctx.db.insert(gaMeasurementSyncStates).values({
      projectId: ctx.projectId,
      acquisitionStatus: 'ready',
      acquisitionSyncedAt: now,
      leadStatus: 'ready',
      leadSyncedAt: now,
      leadAttributionScope: 'landing-page',
      // The same counted set as this sync, so the lead refresh stays incremental.
      leadEventNames: ['book_demo', 'generate_lead'],
      updatedAt: now,
    }).run()
    ctx.db.insert(gaAcquisitionDaily).values([
      {
        id: crypto.randomUUID(),
        projectId: ctx.projectId,
        date: dateDaysAgo(5),
        channelGroup: 'Organic Search',
        source: 'google',
        medium: 'organic',
        hostName: 'example.com',
        landingPage: '/stale',
        sessions: 9,
        syncedAt: now,
        createdAt: now,
      },
      {
        id: crypto.randomUUID(),
        projectId: ctx.projectId,
        date: dateDaysAgo(60),
        channelGroup: 'Organic Search',
        source: 'google',
        medium: 'organic',
        hostName: 'example.com',
        landingPage: '/outside-window',
        sessions: 3,
        syncedAt: now,
        createdAt: now,
      },
    ]).run()
    ctx.db.insert(gaLeadEventsDaily).values({
      id: crypto.randomUUID(),
      projectId: ctx.projectId,
      date: dateDaysAgo(5),
      eventName: 'generate_lead',
      channelGroup: 'Organic Search',
      source: 'google',
      medium: 'organic',
      hostName: 'example.com',
      landingPage: '/stale-lead',
      attributionScope: 'landing-page',
      eventCount: 1,
      syncedAt: now,
      createdAt: now,
    }).run()

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/projects/measurement-ingestion/ga/sync',
      payload: { days: 30 },
    })

    expect(response.statusCode).toBe(200)
    expect(acquisitionSpy).toHaveBeenCalledWith('fake-token', '123456', 30, { dateRange: measurementRange(30) })
    expect(leadsSpy).toHaveBeenCalledWith(
      'fake-token',
      '123456',
      ['book_demo', 'generate_lead'],
      30,
      measurementRange(30),
    )
    expect(JSON.parse(response.body)).toMatchObject({
      measurement: {
        acquisition: { days: 30, status: 'ready', rowCount: 0 },
        leads: { days: 30, status: 'ready', rowCount: 0, attributionScope: 'landing-page' },
      },
    })
    expect(ctx.db.select().from(gaAcquisitionDaily)
      .where(eq(gaAcquisitionDaily.projectId, ctx.projectId)).all()).toMatchObject([
      { landingPage: '/outside-window', sessions: 3 },
    ])
    expect(ctx.db.select().from(gaLeadEventsDaily)
      .where(eq(gaLeadEventsDaily.projectId, ctx.projectId)).all()).toEqual([])
    expect(ctx.db.select().from(gaMeasurementSyncStates)
      .where(eq(gaMeasurementSyncStates.projectId, ctx.projectId)).get()).toMatchObject({
      acquisitionStatus: 'ready',
      acquisitionError: null,
      leadStatus: 'ready',
      leadError: null,
    })
  })

  it('preserves last-good acquisition data on component failure while successful lead and legacy syncs commit', async () => {
    const ga = await mockLegacyGa()
    vi.spyOn(ga, 'fetchAcquisitionByChannel').mockRejectedValue(new Error('acquisition quota exhausted'))
    vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue({
      ...measurementRange(30),
      attributionScope: 'channel',
      rows: [{
        date: dateDaysAgo(1),
        eventName: 'generate_lead',
        channelGroup: 'Organic Search',
        source: 'google',
        medium: 'organic',
        hostName: '(not available)',
        landingPage: '(not available)',
        eventCount: 2,
      }],
    })
    const lastGood = '2026-07-01T00:00:00.000Z'
    const now = new Date().toISOString()
    ctx.db.insert(gaMeasurementSyncStates).values({
      projectId: ctx.projectId,
      acquisitionStatus: 'ready',
      acquisitionSyncedAt: lastGood,
      leadStatus: 'ready',
      leadSyncedAt: lastGood,
      leadAttributionScope: 'landing-page',
      leadEventNames: ['book_demo', 'generate_lead'],
      updatedAt: now,
    }).run()
    ctx.db.insert(gaAcquisitionDaily).values({
      id: crypto.randomUUID(),
      projectId: ctx.projectId,
      date: dateDaysAgo(5),
      channelGroup: 'Organic Search',
      source: 'google',
      medium: 'organic',
      hostName: 'example.com',
      landingPage: '/last-good',
      sessions: 12,
      syncedAt: lastGood,
      createdAt: lastGood,
    }).run()

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/projects/measurement-ingestion/ga/sync',
      payload: { days: 30 },
    })

    expect(response.statusCode).toBe(200)
    expect(JSON.parse(response.body)).toMatchObject({
      synced: true,
      measurement: {
        acquisition: { days: 30, status: 'error', rowCount: 0, error: 'acquisition quota exhausted' },
        leads: { days: 30, status: 'ready', rowCount: 1, attributionScope: 'channel' },
      },
    })
    expect(ctx.db.select().from(gaAcquisitionDaily)
      .where(eq(gaAcquisitionDaily.projectId, ctx.projectId)).all()).toMatchObject([
      { landingPage: '/last-good', sessions: 12 },
    ])
    expect(ctx.db.select().from(gaLeadEventsDaily)
      .where(eq(gaLeadEventsDaily.projectId, ctx.projectId)).get()).toMatchObject({
      attributionScope: 'channel',
      hostName: '(not available)',
      landingPage: '(not available)',
      landingPageNormalized: null,
      eventCount: 2,
    })
    expect(ctx.db.select().from(gaMeasurementSyncStates)
      .where(eq(gaMeasurementSyncStates.projectId, ctx.projectId)).get()).toMatchObject({
      acquisitionStatus: 'error',
      acquisitionError: 'acquisition quota exhausted',
      acquisitionSyncedAt: lastGood,
      leadStatus: 'ready',
      leadError: null,
      leadAttributionScope: 'channel',
    })
    expect(ctx.db.select().from(runs).orderBy(runs.createdAt).all().at(-1)).toMatchObject({
      status: RunStatuses.completed,
    })
  })

  it('backfills each measurement component independently until that component succeeds', async () => {
    const ga = await mockLegacyGa()
    const acquisitionSpy = vi.spyOn(ga, 'fetchAcquisitionByChannel')
      .mockRejectedValueOnce(new Error('temporary acquisition failure'))
      .mockResolvedValueOnce({ ...measurementRange(180), rows: [] })
    const leadsSpy = vi.spyOn(ga, 'fetchLeadEvents')
      .mockResolvedValueOnce({
        ...measurementRange(180),
        attributionScope: 'landing-page',
        rows: [],
      })
      .mockResolvedValueOnce({
        ...measurementRange(30),
        attributionScope: 'landing-page',
        rows: [],
      })

    const first = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/projects/measurement-ingestion/ga/sync',
      payload: { days: 30 },
    })
    expect(first.statusCode).toBe(200)

    const second = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/projects/measurement-ingestion/ga/sync',
      payload: { days: 30 },
    })
    expect(second.statusCode).toBe(200)
    expect(acquisitionSpy.mock.calls.map(call => call[2])).toEqual([180, 180])
    expect(leadsSpy.mock.calls.map(call => call[3])).toEqual([180, 30])
    expect(JSON.parse(second.body)).toMatchObject({
      measurement: {
        acquisition: { days: 180, status: 'ready' },
        leads: { days: 30, status: 'ready' },
      },
    })
  })

  it('deletes only the exact date range returned by the GA4 acquisition report', async () => {
    const ga = await mockLegacyGa()
    vi.spyOn(ga, 'fetchAcquisitionByChannel').mockResolvedValue({
      startDate: dateDaysAgo(10),
      endDate: dateDaysAgo(3),
      rows: [],
    })
    vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue({
      ...measurementRange(30),
      attributionScope: 'landing-page',
      rows: [],
    })
    const now = new Date().toISOString()
    ctx.db.insert(gaMeasurementSyncStates).values({
      projectId: ctx.projectId,
      acquisitionStatus: 'ready',
      acquisitionSyncedAt: now,
      leadStatus: 'ready',
      leadSyncedAt: now,
      leadAttributionScope: 'landing-page',
      updatedAt: now,
    }).run()
    for (const daysAgo of [11, 5, 2]) {
      ctx.db.insert(gaAcquisitionDaily).values({
        id: crypto.randomUUID(),
        projectId: ctx.projectId,
        date: dateDaysAgo(daysAgo),
        channelGroup: 'Organic Search',
        source: 'google',
        medium: 'organic',
        hostName: 'example.com',
        landingPage: `/existing-${daysAgo}`,
        sessions: daysAgo,
        syncedAt: now,
        createdAt: now,
      }).run()
    }

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/projects/measurement-ingestion/ga/sync',
      payload: { days: 30 },
    })
    expect(response.statusCode).toBe(200)
    expect(ctx.db.select().from(gaAcquisitionDaily)
      .where(eq(gaAcquisitionDaily.projectId, ctx.projectId)).all()
      .map(row => row.landingPage)
      .sort()).toEqual(['/existing-11', '/existing-2'])
  })

  it('clears stale lead evidence and resets lead sync state when lead events are disabled', async () => {
    const ga = await mockLegacyGa()
    vi.spyOn(ga, 'fetchAcquisitionByChannel').mockResolvedValue({
      ...measurementRange(30), rows: [],
    })
    const leadsSpy = vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue({
      ...measurementRange(180), attributionScope: 'landing-page', rows: [{
        date: dateDaysAgo(30), eventName: 'generate_lead', channelGroup: 'Organic Search',
        source: 'google', medium: 'organic', hostName: 'example.com', landingPage: '/old-lead', eventCount: 4,
      }],
    })
    const initial = await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/measurement-ingestion/ga/sync', payload: { days: 30 } })
    expect(initial.statusCode).toBe(200)
    expect(ctx.db.select().from(gaSyncCoverage).all().filter(row => row.component === 'leads')).toHaveLength(181)
    leadsSpy.mockClear()
    const update = await ctx.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/measurement-ingestion',
      payload: {
        displayName: 'Measurement Ingestion',
        canonicalDomain: 'example.com',
        country: 'US',
        language: 'en',
        measurement: {
          marketingHosts: ['offers.example.com'],
          brandTerms: ['Example'],
          leadEventNames: [],
        },
      },
    })
    expect(update.statusCode).toBe(200)

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/projects/measurement-ingestion/ga/sync',
      payload: { days: 30 },
    })
    expect(response.statusCode).toBe(200)
    expect(leadsSpy).not.toHaveBeenCalled()
    expect(JSON.parse(response.body)).toMatchObject({
      measurement: {
        leads: { days: 0, status: 'not-configured', rowCount: 0 },
      },
    })
    expect(ctx.db.select().from(gaLeadEventsDaily)
      .where(eq(gaLeadEventsDaily.projectId, ctx.projectId)).all()).toEqual([])
    expect(ctx.db.select().from(gaMeasurementSyncStates)
      .where(eq(gaMeasurementSyncStates.projectId, ctx.projectId)).get()).toMatchObject({
      leadStatus: 'never-synced',
      leadError: null,
      leadSyncedAt: null,
      leadAttributionScope: null,
    })
    expect(ctx.db.select().from(gaSyncCoverage).all().filter(row => row.component === 'leads')).toEqual([])
    const enabled = await ctx.app.inject({ method: 'PUT', url: '/api/v1/projects/measurement-ingestion', payload: {
      displayName: 'Measurement Ingestion', canonicalDomain: 'example.com', country: 'US', language: 'en',
      measurement: { marketingHosts: ['offers.example.com'], brandTerms: ['Example'], leadEventNames: ['generate_lead', 'book_demo'] },
    } })
    expect(enabled.statusCode, enabled.body).toBe(200)
    const restored = await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/measurement-ingestion/ga/sync', payload: { days: 30 } })
    expect(restored.statusCode).toBe(200)
    expect(leadsSpy).toHaveBeenCalledExactlyOnceWith('fake-token', '123456', ['book_demo', 'generate_lead'], 180, measurementRange(180))
  })

  describe('GA4 key events', () => {
    const emptyLeads = (days: number) => ({ ...measurementRange(days), attributionScope: 'landing-page' as const, rows: [] })
    const sync = () => ctx.app.inject({
      method: 'POST',
      url: '/api/v1/projects/measurement-ingestion/ga/sync',
      payload: { days: 30 },
    })
    const seedLeadState = (fields: Partial<typeof gaMeasurementSyncStates.$inferInsert>) => {
      const now = new Date().toISOString()
      ctx.db.insert(gaMeasurementSyncStates).values({
        projectId: ctx.projectId,
        acquisitionStatus: 'ready',
        acquisitionSyncedAt: now,
        leadStatus: 'ready',
        leadSyncedAt: now,
        leadAttributionScope: 'landing-page',
        updatedAt: now,
        ...fields,
      }).run()
    }
    const leadState = () => ctx.db.select().from(gaMeasurementSyncStates)
      .where(eq(gaMeasurementSyncStates.projectId, ctx.projectId)).get()

    it('counts the property key events with the configured lead events and records both', async () => {
      const ga = await mockLegacyGa()
      vi.spyOn(ga, 'fetchAcquisitionByChannel').mockResolvedValue({ ...measurementRange(180), rows: [] })
      vi.spyOn(ga, 'fetchKeyEventNames').mockResolvedValue(['generate_lead', 'purchase'])
      const leadsSpy = vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue(emptyLeads(180))

      const response = await sync()

      expect(response.statusCode).toBe(200)
      expect(leadsSpy).toHaveBeenCalledWith('fake-token', '123456', ['book_demo', 'generate_lead', 'purchase'], 180, measurementRange(180))
      expect(JSON.parse(response.body).measurement.leads).toMatchObject({
        status: 'ready',
        eventNames: ['book_demo', 'generate_lead', 'purchase'],
        keyEvents: { status: 'read', names: ['generate_lead', 'purchase'] },
      })
      expect(leadState()).toMatchObject({
        leadEventNames: ['book_demo', 'generate_lead', 'purchase'],
        keyEventNames: ['generate_lead', 'purchase'],
        keyEventsError: null,
      })
    })

    it('does not fetch key events that are funnel or engagement steps', async () => {
      const ga = await mockLegacyGa()
      vi.spyOn(ga, 'fetchAcquisitionByChannel').mockResolvedValue({ ...measurementRange(180), rows: [] })
      vi.spyOn(ga, 'fetchKeyEventNames').mockResolvedValue(['add_to_cart', 'begin_checkout', 'purchase', 'view_item'])
      const leadsSpy = vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue(emptyLeads(180))

      const response = await sync()

      expect(leadsSpy).toHaveBeenCalledWith('fake-token', '123456', ['book_demo', 'generate_lead', 'purchase'], 180, measurementRange(180))
      expect(JSON.parse(response.body).measurement.leads).toMatchObject({
        eventNames: ['book_demo', 'generate_lead', 'purchase'],
        keyEvents: { status: 'read', names: ['add_to_cart', 'begin_checkout', 'purchase', 'view_item'] },
      })
    })

    it('refreshes the whole GA4 window when the counted set changes', async () => {
      const ga = await mockLegacyGa()
      vi.spyOn(ga, 'fetchAcquisitionByChannel').mockResolvedValue({ ...measurementRange(30), rows: [] })
      seedLeadState({ leadEventNames: ['book_demo', 'generate_lead'], keyEventNames: [] })
      vi.spyOn(ga, 'fetchKeyEventNames').mockResolvedValue(['purchase'])
      const leadsSpy = vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue(emptyLeads(180))

      await sync()

      expect(leadsSpy).toHaveBeenCalledWith('fake-token', '123456', ['book_demo', 'generate_lead', 'purchase'], 180, measurementRange(180))
    })

    it('refreshes the whole GA4 window once when a past sync recorded no counted set', async () => {
      const ga = await mockLegacyGa()
      vi.spyOn(ga, 'fetchAcquisitionByChannel').mockResolvedValue({ ...measurementRange(30), rows: [] })
      seedLeadState({})
      const leadsSpy = vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue(emptyLeads(180))

      await sync()
      await sync()

      expect(leadsSpy.mock.calls.map(call => call[3])).toEqual([180, 30])
    })

    it('keeps the previous key events when the read fails, and does not fail the sync', async () => {
      const ga = await mockLegacyGa()
      vi.spyOn(ga, 'fetchAcquisitionByChannel').mockResolvedValue({ ...measurementRange(30), rows: [] })
      seedLeadState({ leadEventNames: ['book_demo', 'generate_lead', 'purchase'], keyEventNames: ['purchase'] })
      vi.spyOn(ga, 'fetchKeyEventNames').mockRejectedValue(new Error('Failed to list GA4 key events. caller lacks permission'))
      const leadsSpy = vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue(emptyLeads(30))

      const response = await sync()

      expect(response.statusCode).toBe(200)
      // Same counted set as before, so the refresh stays incremental.
      expect(leadsSpy).toHaveBeenCalledWith('fake-token', '123456', ['book_demo', 'generate_lead', 'purchase'], 30, measurementRange(30))
      expect(JSON.parse(response.body).measurement.leads.keyEvents).toEqual({
        status: 'error',
        names: ['purchase'],
        error: 'Failed to list GA4 key events. caller lacks permission',
      })
      expect(leadState()).toMatchObject({
        keyEventNames: ['purchase'],
        keyEventsError: 'Failed to list GA4 key events. caller lacks permission',
      })
    })

    it('counts only the configured lead events when the project turns key events off', async () => {
      const ga = await mockLegacyGa()
      vi.spyOn(ga, 'fetchAcquisitionByChannel').mockResolvedValue({ ...measurementRange(180), rows: [] })
      const keyEventsSpy = vi.spyOn(ga, 'fetchKeyEventNames').mockResolvedValue(['purchase'])
      const leadsSpy = vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue(emptyLeads(180))
      ctx.db.update(projects).set({
        measurement: { marketingHosts: [], brandTerms: [], leadEventNames: ['generate_lead', 'book_demo'], countKeyEvents: false },
      }).where(eq(projects.id, ctx.projectId)).run()

      const response = await sync()

      expect(keyEventsSpy).not.toHaveBeenCalled()
      expect(leadsSpy).toHaveBeenCalledWith('fake-token', '123456', ['book_demo', 'generate_lead'], 180, measurementRange(180))
      expect(JSON.parse(response.body).measurement.leads.keyEvents).toEqual({ status: 'disabled', names: [] })
    })
  })
})
