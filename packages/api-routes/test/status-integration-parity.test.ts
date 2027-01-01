import crypto from 'node:crypto'
import dns from 'node:dns/promises'
import tls from 'node:tls'
import Fastify from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { adsConnections, createClient, gbpLocations, projects, runs, scheduleTableForKind, trafficSources } from '@canonry/canonry-db'
import { instanceStatusDtoSchema, type RunKind, type SchedulableRunKind } from '@canonry/canonry-contracts'
import { statusRoutes, type StatusRoutesOptions } from '../src/status.js'
import { INTEGRATION_SYNC_CHECKS } from '../src/doctor/checks/integration-sync.js'
import type { GoogleMarketingDoctorInput } from '../src/doctor/checks/google-marketing.js'

const DAY = 86_400_000
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString()
afterEach(() => vi.restoreAllMocks())

async function fixture() {
  const db = createTestDatabase()
  const project = { id: 'p', name: 'demo', displayName: 'Demo', canonicalDomain: 'demo.example' }
  db.insert(projects).values({ ...project, country: 'US', language: 'en', createdAt: daysAgo(60), updatedAt: daysAgo(60) }).run()
  db.insert(gbpLocations).values({ id: 'location', projectId: 'p', accountName: 'accounts/1', locationName: 'locations/1', displayName: 'Demo', selected: true, createdAt: daysAgo(60), updatedAt: daysAgo(60) }).run()
  db.insert(adsConnections).values({ id: 'ads', projectId: 'p', adAccountId: 'account-1', createdAt: daysAgo(60), updatedAt: daysAgo(60) }).run()
  for (const id of ['fresh', 'lagged', 'archived']) db.insert(trafficSources).values({ id, projectId: 'p', sourceType: 'cloudflare', configJson: { deliveryMode: 'queue-pull' }, lastWorkerVersion: '1.0.0', displayName: id, status: 'active', lastSyncedAt: daysAgo(id === 'fresh' ? 0 : 4 / 24), archivedAt: id === 'archived' ? daysAgo(1) : null, createdAt: daysAgo(60), updatedAt: daysAgo(60) }).run()
  const marketing: GoogleMarketingDoctorInput = {
    googleAds: { credentialsPresent: true, grantedScopes: [], selectedLoginCustomerId: null, selectedCustomerId: '1', latestSnapshotAt: null },
    gtm: { credentialsPresent: true, grantedScopes: [], selectedAccountId: '1', selectedContainerId: '1', selectedWorkspaceId: '1', latestSnapshotAt: null },
  }
  const options: StatusRoutesOptions = {
    db,
    googleConnectionStore: { getConnection: () => ({ createdAt: daysAgo(60) }) } as unknown as StatusRoutesOptions['googleConnectionStore'],
    bingConnectionStore: { getConnection: () => ({}) } as unknown as StatusRoutesOptions['bingConnectionStore'],
    getGoogleMarketingDoctorInput: () => marketing,
  }
  const app = Fastify()
  await app.register(statusRoutes, options)
  const addRun = (kind: RunKind, status: string, days: number, sourceId: string | null = null) => db.insert(runs).values({ id: crypto.randomUUID(), projectId: 'p', kind, status, sourceId, trigger: 'scheduled', createdAt: daysAgo(days), finishedAt: daysAgo(days), error: status === 'failed' ? 'Synthetic DNS failure' : null }).run()
  const read = async () => {
    const result = await app.inject({ url: '/status' })
    expect(result.statusCode).toBe(200)
    return instanceStatusDtoSchema.parse(result.json()).projects[0]!.integrations
  }
  const close = async () => { await app.close(); db.$client.close() }
  return { db, app, project, options, marketing, addRun, read, close }
}

describe('stored status integration parity', () => {
  it('matches all five doctor streak readers without any provider or host probe', async () => {
    const f = await fixture()
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected provider call'))
    const lookup = vi.spyOn(dns, 'lookup').mockRejectedValue(new Error('unexpected DNS call'))
    const connect = vi.spyOn(tls, 'connect').mockImplementation(() => { throw new Error('unexpected TLS call') })
    try {
      for (const kind of ['gsc-sync', 'ga-sync', 'gbp-sync', 'google-ads-sync', 'gtm-sync'] as const) {
        f.addRun(kind, 'completed', 10)
        for (const days of [4, 3, 2, 1]) f.addRun(kind, 'failed', days)
      }
      f.db.update(adsConnections).set({ lastSyncedAt: daysAgo(8) }).where(eq(adsConnections.projectId, 'p')).run()
      f.marketing.googleAds!.latestSnapshotAt = daysAgo(8)
      f.marketing.gtm!.latestSnapshotAt = daysAgo(8)
      const rows = await f.read()
      for (const integration of ['gsc', 'ga', 'gbp', 'google-ads', 'gtm']) {
        const row = rows.find(value => value.integration === integration)!
        const check = INTEGRATION_SYNC_CHECKS.find(value => value.id === `${integration}.sync.recent-failures`)!
        const verdict = await check.run({ ...f.options, project: f.project })
        expect(row.state).toBe('failing')
        expect(verdict.details).toMatchObject({ consecutiveFailures: row.consecutiveFailures, latestRunAt: row.latestRunAt, lastSuccessAt: row.lastSuccessAt, latestError: row.latestError })
      }
      expect(fetch).not.toHaveBeenCalled()
      expect(lookup).not.toHaveBeenCalled()
      expect(connect).not.toHaveBeenCalled()
    } finally { await f.close() }
  })

  it('keeps integration freshness thresholds and each traffic source independent', async () => {
    const f = await fixture()
    try {
      for (const kind of ['gsc-sync', 'ga-sync', 'gbp-sync', 'ads-sync', 'google-ads-sync', 'gtm-sync', 'bing-inspect-sitemap', 'bing-sync'] as const) f.addRun(kind, 'completed', 3.5)
      for (const sourceId of ['fresh', 'lagged', 'archived']) f.addRun('traffic-sync', 'completed', 0, sourceId)
      const quietAt = daysAgo(8)
      // Nothing pulls these, so they have no sync runs. Connecting a Worker sets the time, its first batch the version.
      const received = { projectId: 'p', sourceType: 'cloudflare', status: 'connected', configJson: { deliveryMode: 'direct-push' }, lastWorkerVersion: '1.0.0', createdAt: daysAgo(60), updatedAt: daysAgo(60) }
      f.db.insert(trafficSources).values([
        { ...received, id: 'log', displayName: 'log', sourceType: 'generic-log', configJson: {}, lastWorkerVersion: null, lastSyncedAt: daysAgo(6) },
        { ...received, id: 'pushed', displayName: 'pushed', lastSyncedAt: daysAgo(6) },
        { ...received, id: 'pushed-legacy', displayName: 'pushed-legacy', configJson: {}, lastSyncedAt: daysAgo(6) },
        { ...received, id: 'pushed-quiet', displayName: 'pushed-quiet', lastSyncedAt: quietAt },
        { ...received, id: 'pushed-waiting', displayName: 'pushed-waiting', lastWorkerVersion: null, lastSyncedAt: daysAgo(0) },
        // Another source records the project's traffic, so nobody has to look at these.
        { ...received, id: 'pushed-replaced', displayName: 'pushed-replaced', status: 'paused', lastSyncedAt: quietAt },
        { ...received, id: 'queue-staged', displayName: 'queue-staged', status: 'paused', configJson: { deliveryMode: 'queue-pull' }, lastSyncedAt: quietAt },
      ]).run()
      const rows = await f.read()
      expect(Object.fromEntries(rows.filter(row => row.integration !== 'traffic').map(row => [row.integration, row.state]))).toEqual({ gsc: 'stale', ga: 'stale', gbp: 'ok', bing: 'ok', 'bing-search': 'stale', ads: 'ok', 'google-ads': 'ok', gtm: 'ok' })
      expect(rows.filter(row => row.integration === 'traffic').map(row => ({ sourceId: row.sourceId, state: row.state })).sort((a, b) => a.sourceId!.localeCompare(b.sourceId!))).toEqual([
        { sourceId: 'fresh', state: 'ok' }, { sourceId: 'lagged', state: 'stale' }, { sourceId: 'log', state: 'ok' }, { sourceId: 'pushed', state: 'ok' },
        { sourceId: 'pushed-legacy', state: 'ok' }, { sourceId: 'pushed-quiet', state: 'stale' }, { sourceId: 'pushed-waiting', state: 'never-synced' },
      ])
      expect(rows.find(row => row.sourceId === 'pushed-quiet')).toMatchObject({ dataThrough: quietAt.slice(0, 10), dataAgeDays: 8 })
      expect(rows.find(row => row.sourceId === 'pushed-waiting')).toMatchObject({ dataThrough: null, dataAgeDays: null })
      // A data refresh keeps all but the traffic sources current, so each of those rows names the check of its schedule.
      expect(rows.filter(row => row.doctorChecks.includes('data-refresh.schedule')).map(row => row.integration).sort()).toEqual(['ads', 'bing', 'bing-search', 'ga', 'gbp', 'google-ads', 'gsc', 'gtm'])
      dbAgeAllRuns(f.db, daysAgo(8))
      const oldRows = await f.read()
      expect(oldRows.filter(row => !['bing', 'traffic'].includes(row.integration)).every(row => row.state === 'stale')).toBe(true)
    } finally { await f.close() }
  })

  it('says since when a planned update has not come, by the schedule that updates each source', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-18T12:00:00.000Z'))
    const f = await fixture()
    const schedule = (kind: SchedulableRunKind, cronExpr: string, enabled = true) => f.db.insert(scheduleTableForKind(kind)).values({
      id: kind, projectId: 'p', kind, cronExpr, timezone: 'UTC', enabled, integrationEnabled: enabled, createdAt: daysAgo(60), updatedAt: daysAgo(60),
    }).run()
    const late = async () => Object.fromEntries((await f.read()).filter(row => ['ga', 'gsc', 'gbp'].includes(row.integration)).map(row => [row.integration, [row.schedule, row.overdueSince]]))
    try {
      // Each was last read on Monday, Dec 14, at noon.
      for (const kind of ['ga-sync', 'gsc-sync', 'gbp-sync'] as const) f.addRun(kind, 'completed', 4)
      expect(await late()).toEqual({ ga: ['none', null], gsc: ['none', null], gbp: ['none', null] })

      schedule('data-refresh', '0 6 * * *')
      schedule('ga-sync', '0 6 * * 1')
      schedule('gsc-sync', '0 6 * * 1', false)
      expect(await late()).toEqual({ ga: ['on', null], gsc: ['on', '2026-12-15T06:00:00.000Z'], gbp: ['on', '2026-12-15T06:00:00.000Z'] })
      // Connected and never read, which its state says.
      expect((await f.read()).find(row => row.integration === 'gtm')).toMatchObject({ state: 'never-synced', schedule: 'on', overdueSince: null })

      // Switched off and on again this morning, so the next one it planned is still to come.
      f.db.update(scheduleTableForKind('data-refresh')).set({ enabledAt: '2026-12-18T09:00:00.000Z' }).run()
      expect(await late()).toMatchObject({ gsc: ['on', null], gbp: ['on', null] })

      f.db.update(scheduleTableForKind('data-refresh')).set({ enabled: false, enabledAt: null }).run()
      expect(await late()).toEqual({ ga: ['on', null], gsc: ['off', null], gbp: ['off', null] })

      // Moved this morning from Mondays to Wednesdays. Last Wednesday was never planned, next Wednesday is.
      const moved = (values: object) => f.db.update(scheduleTableForKind('ga-sync')).set(values).run()
      moved({ cronExpr: '0 6 * * 3', lastRunAt: '2026-12-14T06:00:00.000Z', nextRunAt: '2026-12-23T06:00:00.000Z' })
      expect(await late()).toMatchObject({ ga: ['on', null] })
      vi.setSystemTime(new Date('2026-12-25T12:00:00.000Z'))
      expect(await late()).toMatchObject({ ga: ['on', '2026-12-23T06:00:00.000Z'] })
      // Had it stayed on Mondays: the run this Monday started and read nothing, so waiting for the next one hides nothing.
      moved({ cronExpr: '0 6 * * 1', lastRunAt: '2026-12-21T06:00:00.000Z', nextRunAt: '2026-12-28T06:00:00.000Z' })
      expect(await late()).toMatchObject({ ga: ['on', '2026-12-21T06:00:00.000Z'] })
      // The scheduler cannot run this one, so the run it had saved never came.
      moved({ cronExpr: '0 0 31 2 *', lastRunAt: '2026-12-14T06:00:00.000Z', nextRunAt: '2026-12-23T06:00:00.000Z' })
      expect(await late()).toMatchObject({ ga: ['on', '2026-12-23T06:00:00.000Z'] })
      // Someone read it by hand since, so the next one planned counts.
      moved({ cronExpr: '0 6 * * 3', nextRunAt: '2026-12-09T06:00:00.000Z' })
      expect(await late()).toMatchObject({ ga: ['on', '2026-12-16T06:00:00.000Z'] })
    } finally { vi.useRealTimers(); await f.close() }
  })

  it('uses stored ads and marketing freshness after a successful run, while no run remains never-synced', async () => {
    const f = await fixture()
    try {
      const staleAt = daysAgo(8)
      f.db.update(adsConnections).set({ lastSyncedAt: staleAt }).where(eq(adsConnections.projectId, 'p')).run()
      f.marketing.googleAds!.latestSnapshotAt = staleAt
      f.marketing.gtm!.latestSnapshotAt = staleAt

      const withoutRuns = await f.read()
      expect(Object.fromEntries(withoutRuns.filter(row => ['ads', 'google-ads', 'gtm'].includes(row.integration)).map(row => [row.integration, row.state]))).toEqual({ ads: 'never-synced', 'google-ads': 'never-synced', gtm: 'never-synced' })

      for (const kind of ['ads-sync', 'google-ads-sync', 'gtm-sync'] as const) f.addRun(kind, 'completed', 0.5)
      const withRecentRuns = await f.read()
      expect(Object.fromEntries(withRecentRuns.filter(row => ['ads', 'google-ads', 'gtm'].includes(row.integration)).map(row => [row.integration, row.state]))).toEqual({ ads: 'stale', 'google-ads': 'stale', gtm: 'stale' })
      for (const integration of ['ads', 'google-ads', 'gtm']) {
        const row = withRecentRuns.find(value => value.integration === integration)!
        expect(row.dataThrough).toBeNull()
        expect(row.dataAgeDays).toBe(8)
        expect(row.lastSuccessAt).not.toBeNull()
      }

      f.marketing.googleAds!.latestSnapshotAt = daysAgo(0)
      dbAgeRuns(f.db, 'google-ads-sync', daysAgo(8))
      const oldRunWithFreshSnapshot = await f.read()
      const googleAds = oldRunWithFreshSnapshot.find(row => row.integration === 'google-ads')!
      expect(googleAds.state).toBe('stale')
      expect(googleAds.dataThrough).toBeNull()
      expect(googleAds.dataAgeDays).toBe(0)
      expect(googleAds.lastSuccessAt).not.toBeNull()
    } finally { await f.close() }
  })

  it('reports never-synced connections and hides disconnected integrations with old failures', async () => {
    const f = await fixture()
    try {
      expect((await f.read()).every(row => row.state === 'never-synced')).toBe(true)
      f.addRun('gsc-sync', 'failed', 1)
      f.options.googleConnectionStore!.getConnection = () => undefined
      expect((await f.read()).some(row => ['gsc', 'ga', 'gbp'].includes(row.integration))).toBe(false)
    } finally { await f.close() }
  })
})

function dbAgeAllRuns(db: ReturnType<typeof createClient>, time: string) {
  db.update(runs).set({ createdAt: time, finishedAt: time }).where(eq(runs.projectId, 'p')).run()
}

function dbAgeRuns(db: ReturnType<typeof createClient>, kind: RunKind, time: string) {
  db.update(runs).set({ createdAt: time, finishedAt: time }).where(and(eq(runs.projectId, 'p'), eq(runs.kind, kind))).run()
}
