import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import cron from 'node-cron'
import { eq } from 'drizzle-orm'
import { afterEach, expect, it, vi } from 'vitest'
import { waitForDispatch } from './helpers/wait-for-dispatch.js'
import { isIndependentRefreshKind, OutcomeReasonCodes, RunKinds, RunStatuses, RunTriggers, type SchedulableRunKind } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, runs, schedules, scheduleTableForKind, scheduledRefreshes, apiKeys, googleAdsConnections, gtmConnections } from '@canonry/canonry-db'
import { dailyAmplitude, EVENTS_LIST, fakeAmplitude } from '../../integration-web-analytics/test/providers/amplitude/fixtures.js'
import { measurementPlanV2Fixture, publishPlanV2 } from '../../api-routes/test/measurement-plan-v2-fixture.js'
import { createServer, waitForServerRuntimeStartup } from '../src/server.js'
import type { CanonryConfig } from '../src/config.js'
import * as adsSync from '../src/ads-sync.js'
import { Notifier } from '../src/notifier.js'
import * as bingInspect from '../src/bing-inspect-sitemap.js'
import * as bingSync from '../src/bing-sync.js'
import * as gbpSync from '../src/gbp-sync.js'
import * as marketingSync from '../src/google-marketing-sync.js'
import * as gscInspect from '../src/gsc-inspect-sitemap.js'
import * as gscSync from '../src/gsc-sync.js'
import { withOutcomeReason } from '../src/sync-outcome.js'
import { invokeCli } from './cli-test-utils.js'

const apiKey = 'cnry_synthetic_scheduler_key'
const start = '2026-12-01T00:00:00.000Z'
const bundle = { kind: 'data-refresh', minute: 17 } as const
const cleanup: Array<() => void | Promise<void>> = []

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

async function host(
  timers: Array<{ kind: SchedulableRunKind; minute: number }>,
  google: CanonryConfig['google'],
  beforeScheduledPost?: () => Promise<void>,
  bing?: CanonryConfig['bing'],
  server: Pick<CanonryConfig, 'apiUrl' | 'basePath'> = { apiUrl: 'http://127.0.0.1' },
) {
  vi.setSystemTime(new Date(start))
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-scheduled-sync-server-'))
  cleanup.push(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const database = path.join(tmp, 'test.db')
  const db = createTestDatabase(database)
  cleanup.push(() => { db.$client.close() })
  db.insert(projects).values({ id: 'project', name: 'example', displayName: 'Example', canonicalDomain: 'example.test', country: 'US', language: 'en', createdAt: start, updatedAt: start }).run()
  db.insert(apiKeys).values({ id: 'key', name: 'test', keyHash: crypto.createHash('sha256').update(apiKey).digest('hex'), keyPrefix: 'cnry_', scopes: ['*'], createdAt: start }).run()
  const callbacks = new Map<string, (tick: Date) => void>()
  vi.spyOn(cron, 'schedule').mockImplementation((expr, task, options) => {
    if (typeof task !== 'function') throw new Error('Expected an in-process cron callback')
    callbacks.set(expr, date => { Reflect.apply(task, undefined, [{ date }]) })
    return cron.createTask(expr, task, options)
  })
  for (const { kind, minute } of timers) {
    const dedicated = isIndependentRefreshKind(kind)
    db.insert(scheduleTableForKind(kind)).values({
      id: kind, projectId: 'project', kind, cronExpr: `${minute} */6 * * *`, timezone: 'UTC',
      enabled: !dedicated, integrationEnabled: dedicated ? true : null,
      nextRunAt: `2026-12-01T00:${minute}:00.000Z`, providers: [], createdAt: start, updatedAt: start,
    }).run()
  }
  vi.stubEnv('CANONRY_CONFIG_DIR', tmp)
  vi.stubEnv('DO_NOT_TRACK', '1')
  vi.stubEnv('CANONRY_DISABLE_UPDATE_CHECK', '1')
  vi.stubEnv('CANONRY_AGENT_DISABLED', '1')
  const configPath = path.join(tmp, 'config.yaml')
  const config: CanonryConfig = { ...server, database, apiKey, providers: {}, google, ...(bing ? { bing } : {}) }
  fs.writeFileSync(configPath, JSON.stringify(config))
  const app = await createServer({ config, configPath, db, logger: false, scheduleSpreadMs: 0 })
  cleanup.push(() => app.close())
  const responses: Array<{ url: string; status: number; body: unknown }> = []
  if (beforeScheduledPost) app.addHook('onRequest', async request => {
    if (request.method === 'POST' && request.headers['x-canonry-surface'] === 'system') await beforeScheduledPost()
  })
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.method === 'POST' && request.headers['x-canonry-surface'] === 'system') {
      responses.push({ url: request.url, status: reply.statusCode, body: JSON.parse(String(payload)) })
    }
    return payload
  })
  config.apiUrl = await app.listen({ host: '127.0.0.1', port: 0 })
  fs.writeFileSync(configPath, JSON.stringify(config))
  await waitForServerRuntimeStartup(app)

  const fireTwice = (kind: SchedulableRunKind, slot: string, expectedDue = slot) => {
    const table = scheduleTableForKind(kind)
    const row = db.select().from(table).where(eq(table.id, kind)).get()!
    expect(row.nextRunAt).toBe(expectedDue)
    const tick = new Date(slot)
    vi.setSystemTime(tick)
    const callback = callbacks.get(row.cronExpr)!
    callback(tick)
    callback(tick)
  }
  return { app, db, config, responses, fireTwice }
}

async function connectAmplitudeProperties(app: Awaited<ReturnType<typeof createServer>>, db: ReturnType<typeof createTestDatabase>) {
  publishPlanV2(db, 'project', measurementPlanV2Fixture(), start)
  const headers = { authorization: `Bearer ${apiKey}` }
  for (const targetKey of ['harbor', 'bayside']) {
    const connected = await app.inject({ method: 'POST', url: '/api/v1/projects/example/web-analytics/connect', headers,
      payload: { provider: 'amplitude', targetKey, credentials: { apiKey: `synthetic-${targetKey}`, secretKey: 'synthetic-secret' } },
    })
    expect(connected.statusCode, connected.body).toBe(200)
  }
}

it('stores one host refresh per slot and manual CLI syncs, including after a refused refresh', async () => {
  const connection = { domain: 'example.test', connectionType: 'gsc' as const, propertyId: 'sc-domain:example.test', createdAt: start, updatedAt: start }
  const { db, config, responses, fireTwice } = await host([bundle], { connections: [connection] })
  const gscRuns = () => db.select().from(runs).where(eq(runs.kind, RunKinds['gsc-sync'])).all()
  fireTwice(bundle.kind, '2026-12-01T00:17:00.000Z')
  await waitForDispatch(() => expect(responses).toHaveLength(10), { timeout: 10_000 })
  expect(gscRuns()).toEqual([expect.objectContaining({
    trigger: RunTriggers.scheduled, status: RunStatuses.failed,
    finishedAt: expect.any(String), error: expect.stringContaining('Google OAuth credentials are not configured'),
  })])
  const manual = await invokeCli(['google', 'sync', 'example', '--format', 'json'])
  expect(manual.exitCode, manual.stderr).toBeUndefined()
  expect(gscRuns().map(row => row.trigger).sort()).toEqual([RunTriggers.manual, RunTriggers.scheduled])

  config.google!.connections = []
  fireTwice(bundle.kind, '2026-12-01T06:17:00.000Z')
  await waitForDispatch(() => expect(responses).toHaveLength(20), { timeout: 10_000 })
  expect(gscRuns()).toHaveLength(2)
  config.google!.connections = [connection]
  const afterRefusal = await invokeCli(['google', 'sync', 'example', '--format', 'json'])
  expect(afterRefusal.exitCode, afterRefusal.stderr).toBeUndefined()
  expect(gscRuns().map(row => row.trigger).sort()).toEqual([RunTriggers.manual, RunTriggers.manual, RunTriggers.scheduled])
})

it('keeps a scheduler-supported nearest-weekday cron firing exactly once per occurrence', async () => {
  const { app, db, fireTwice, responses } = await host([bundle], undefined)
  // May 15 is a Saturday. The nearest weekday is Friday.
  vi.setSystemTime(new Date('2027-05-01T00:00:00.000Z'))
  const saved = await app.inject({
    method: 'PUT', url: '/api/v1/projects/example/schedule', headers: { authorization: `Bearer ${apiKey}` },
    payload: { kind: bundle.kind, cron: '0 9 15W * *' },
  })
  expect(saved.statusCode, saved.body).toBe(200)
  const slot = '2027-05-14T09:00:00.000Z'
  expect(saved.json().nextRunAt).toBe(slot)
  fireTwice(bundle.kind, slot)
  await waitForDispatch(() => expect(responses).toHaveLength(10))
  expect(db.select().from(schedules).where(eq(schedules.id, bundle.kind)).get()?.nextRunAt).toBe('2027-06-15T09:00:00.000Z')
  expect(db.select().from(scheduledRefreshes).all().map(row => row.dueAt)).toEqual(Array(10).fill(slot))
})

it('keeps queued GBP work across a legacy edit and switches to dedicated runs on recreation', async () => {
  const blocked = Promise.withResolvers<void>()
  const kind = RunKinds['gbp-sync']
  const { app, db, fireTwice, responses } = await host([bundle, { kind, minute: 23 }], undefined, () => blocked.promise)
  const url = '/api/v1/projects/example/schedule'
  const headers = { authorization: `Bearer ${apiKey}` }
  const save = () => app.inject({ method: 'PUT', url, headers, payload: { kind, preset: 'daily' } })
  const receipt = () => db.select().from(scheduledRefreshes).where(eq(scheduledRefreshes.kind, kind)).get()
  const slot = '2026-12-01T00:17:00.000Z'
  try {
    fireTwice(bundle.kind, slot)
    await waitForDispatch(() => expect(db.select().from(scheduledRefreshes).all().filter(row => row.startedAt)).toHaveLength(3))
    expect(receipt()).toMatchObject({ dueAt: slot, startedAt: null, finishedAt: null })
    expect((await save()).statusCode).toBe(200)
  } finally { blocked.resolve() }
  await waitForDispatch(() => expect(responses).toHaveLength(10))
  expect(receipt()).toMatchObject({ dueAt: slot, startedAt: expect.any(String) })
  expect((await app.inject({ method: 'DELETE', url: `${url}?kind=${kind}`, headers })).statusCode).toBe(204)
  expect((await save()).statusCode).toBe(201)
  fireTwice(bundle.kind, '2026-12-01T06:17:00.000Z')
  await waitForDispatch(() => expect(responses).toHaveLength(19))
  expect(receipt()?.dueAt).toBe(slot)
})

it.each([
  ['an unchanged save', { cron: '17 */6 * * *' }, 10],
  ['a cadence change', { preset: 'weekly' }, 10],
  ['a pause', { cron: '17 */6 * * *', enabled: false }, 3],
] as const)('keeps the refreshes a fired bundle queued across %s only while it stays enabled', async (_, change, sent) => {
  const blocked = Promise.withResolvers<void>()
  const { app, db, fireTwice, responses } = await host([bundle], undefined, () => blocked.promise)
  const receipts = () => db.select().from(scheduledRefreshes).all()
  try {
    fireTwice(bundle.kind, '2026-12-01T00:17:00.000Z')
    // Three dispatches hold every queue slot; seven refreshes wait behind them.
    await waitForDispatch(() => expect(receipts().filter(row => row.startedAt)).toHaveLength(3))
    const saved = await app.inject({
      method: 'PUT', url: '/api/v1/projects/example/schedule', headers: { authorization: `Bearer ${apiKey}` },
      payload: { kind: bundle.kind, ...change },
    })
    expect(saved.statusCode, saved.body).toBe(200)
  } finally { blocked.resolve() }
  await waitForDispatch(() => expect(receipts().filter(row => !row.finishedAt)).toHaveLength(0))
  expect(responses).toHaveLength(sent)
  expect(receipts().filter(row => row.startedAt)).toHaveLength(sent)
})

it.each([RunKinds['gsc-sync'], RunKinds['bing-inspect-sitemap']] as const)(
  'frees the queue slot when %s finishes, while its GSC coverage sweep runs',
  async (kind) => {
    const coverage = Promise.withResolvers<boolean>()
    const held = Promise.withResolvers<void>()
    let gate = Promise.resolve()
    const finish = (db: Parameters<typeof gscSync.executeGscSync>[0], runId: string) => {
      db.update(runs).set({ status: RunStatuses.completed, finishedAt: new Date().toISOString() }).where(eq(runs.id, runId)).run()
      return true
    }
    vi.spyOn(gscSync, 'executeGscSync').mockImplementation(async (db, runId) => finish(db, runId))
    vi.spyOn(bingInspect, 'executeBingInspectSitemap').mockImplementation(async (db, runId) => finish(db, runId))
    vi.spyOn(bingSync, 'executeBingSync').mockImplementation(async (db, runId) => finish(db, runId))
    const sweep = vi.spyOn(gscInspect, 'executeInspectSitemap').mockImplementation(() => coverage.promise)
    const alert = vi.spyOn(Notifier.prototype, 'onSitemapInspected').mockResolvedValue(null)
    const { db, fireTwice, responses } = await host([{ kind, minute: 16 }, bundle], {
      clientId: 'synthetic-client', clientSecret: 'synthetic-secret',
      connections: [{ domain: 'example.test', connectionType: 'gsc', propertyId: 'sc-domain:example.test',
        refreshToken: 'synthetic-refresh', createdAt: start, updatedAt: start }],
    }, () => gate, {
      connections: [{ domain: 'example.test', apiKey: 'synthetic-bing-key', siteUrl: 'https://example.test/', createdAt: start, updatedAt: start }],
    })
    const receipts = () => db.select().from(scheduledRefreshes).all()
    try {
      fireTwice(kind, '2026-12-01T00:16:00.000Z')
      await waitForDispatch(() => expect(sweep).toHaveBeenCalledOnce())
      expect(receipts()).toEqual([expect.objectContaining({ kind, startedAt: expect.any(String), finishedAt: expect.any(String) })])
      // The sweep is still running. The bundle's other refreshes get all three slots.
      gate = held.promise
      fireTwice(bundle.kind, '2026-12-01T00:17:00.000Z')
      await waitForDispatch(() => expect(receipts().filter(row => row.kind !== kind && row.startedAt)).toHaveLength(3))
      held.resolve()
      // Every refresh finishes while the first sweep still runs, and none starts another.
      await waitForDispatch(() => expect(receipts().filter(row => !row.finishedAt)).toEqual([]))
      expect(responses).toHaveLength(10)
      expect(sweep).toHaveBeenCalledOnce()
      // Webhooks hear about its problems once it is done.
      expect(alert).not.toHaveBeenCalled()
      coverage.resolve(true)
      await waitForDispatch(() => expect(alert.mock.calls).toEqual([[sweep.mock.calls[0]![1], 'project']]))
    } finally {
      held.resolve()
      coverage.resolve(false)
    }
  },
)

it('boots and dispatches scheduled refreshes when the saved apiUrl is not a URL', async () => {
  // loadConfig leaves an unparseable apiUrl as it is, and scheduled requests
  // never leave the process, so they need only the base path.
  const { fireTwice, responses } = await host([bundle], undefined, undefined, undefined, { apiUrl: 'localhost:4100', basePath: 'canonry' })
  fireTwice(bundle.kind, '2026-12-01T00:17:00.000Z')
  await waitForDispatch(() => expect(responses).toHaveLength(10))
  expect(responses.map(row => row.url).filter(url => !url.startsWith('/canonry/api/v1/projects/example/'))).toEqual([])
  expect(responses.map(row => row.status).filter(status => status === 404)).toEqual([])
})

it('fails a scheduled Ads run whose worker rejects before claiming it, so the next slot still runs', async () => {
  const worker = vi.spyOn(adsSync, 'executeAdsSync').mockRejectedValueOnce(new Error('SQLITE_BUSY: database is locked'))
  const kind = RunKinds['ads-sync']
  const { db, fireTwice } = await host([{ kind, minute: 16 }], undefined)
  const adsRuns = () => db.select().from(runs).where(eq(runs.kind, kind)).orderBy(runs.createdAt).all()
  fireTwice(kind, '2026-12-01T00:16:00.000Z')
  await waitForDispatch(() => expect(adsRuns()).toEqual([expect.objectContaining({
    status: RunStatuses.failed, finishedAt: expect.any(String), error: expect.stringContaining('SQLITE_BUSY'),
  })]))
  fireTwice(kind, '2026-12-01T06:16:00.000Z')
  // The real worker runs this time and fails on the missing Ads connection.
  await waitForDispatch(() => expect(adsRuns().map(row => row.status)).toEqual([RunStatuses.failed, RunStatuses.failed]))
  expect(worker).toHaveBeenCalledTimes(2)
})

it('fails a scheduled GBP run whose worker rejects before claiming it, so the next slot still runs', async () => {
  const worker = vi.spyOn(gbpSync, 'executeGbpSync').mockRejectedValueOnce(new Error('SQLITE_BUSY: database is locked'))
  const kind = RunKinds['gbp-sync']
  // Google OAuth is configured, so the server hands the run to the worker.
  const { db, fireTwice } = await host([{ kind, minute: 17 }], { clientId: 'synthetic-client', clientSecret: 'synthetic-secret' })
  const gbpRuns = () => db.select().from(runs).where(eq(runs.kind, kind)).orderBy(runs.createdAt).all()
  fireTwice(kind, '2026-12-01T00:17:00.000Z')
  await waitForDispatch(() => expect(gbpRuns()).toEqual([expect.objectContaining({
    status: RunStatuses.failed, finishedAt: expect.any(String), error: expect.stringContaining('SQLITE_BUSY'),
  })]))
  fireTwice(kind, '2026-12-01T06:17:00.000Z')
  // The real worker runs this time and fails on the missing GBP connection.
  await waitForDispatch(() => expect(gbpRuns().map(row => row.status)).toEqual([RunStatuses.failed, RunStatuses.failed]))
  expect(worker).toHaveBeenCalledTimes(2)
})

it('does not run a waiting combined Bing sync when a dedicated schedule is created and removed', async () => {
  const blocked = Promise.withResolvers<void>()
  const kind = RunKinds['bing-sync']
  const bing = {
    connections: [{
      domain: 'example.test', apiKey: 'synthetic-bing-key', siteUrl: 'https://example.test/',
      createdAt: start, updatedAt: start,
    }],
  }
  const { app, db, fireTwice, responses } = await host([bundle], undefined, () => blocked.promise, bing)
  const receipt = () => db.select().from(scheduledRefreshes).where(eq(scheduledRefreshes.kind, kind)).get()
  const bingRuns = () => db.select().from(runs).where(eq(runs.kind, kind)).all()
  const url = '/api/v1/projects/example/schedule'
  const headers = { authorization: `Bearer ${apiKey}` }
  const slot = '2026-12-01T00:17:00.000Z'
  try {
    fireTwice(bundle.kind, slot)
    await waitForDispatch(() => expect(receipt()).toMatchObject({ dueAt: slot, startedAt: expect.any(String), finishedAt: null }))
    const saved = await app.inject({ method: 'PUT', url, headers, payload: { kind, preset: 'daily' } })
    expect(saved.statusCode, saved.body).toBe(201)
    const removed = await app.inject({ method: 'DELETE', url: `${url}?kind=${kind}`, headers })
    expect(removed.statusCode).toBe(204)
    // The queue has admitted the combined sync, but the sync has not reached Bing.
    // Removing the dedicated timer must not let that waiting job continue.
    expect(receipt()).toMatchObject({ dueAt: slot, startedAt: expect.any(String), finishedAt: expect.any(String) })
  } finally {
    blocked.resolve()
  }
  await waitForDispatch(() => expect(responses.some(row => row.url.endsWith('/bing/sync'))).toBe(true))
  expect(bingRuns()).toEqual([])
  expect(responses.find(row => row.url.endsWith('/bing/sync'))).toMatchObject({
    status: 409,
    body: { error: { code: 'CONFLICT', message: expect.stringContaining('no longer current') } },
  })
})

it('does not revive pending bundled work when a dedicated timer takes over and is removed', async () => {
  const blocked = Promise.withResolvers<void>()
  const { app, db, fireTwice, responses } = await host([bundle], undefined, () => blocked.promise)
  const kind = RunKinds['web-analytics-sync']
  const receipt = () => db.select().from(scheduledRefreshes).where(eq(scheduledRefreshes.kind, kind)).get()
  const url = '/api/v1/projects/example/schedule'
  const headers = { authorization: `Bearer ${apiKey}` }
  const slot = '2026-12-01T00:17:00.000Z'
  try {
    fireTwice(bundle.kind, slot)
    await waitForDispatch(() => expect(db.select().from(scheduledRefreshes).all().filter(row => row.startedAt)).toHaveLength(3))
    expect(receipt()).toMatchObject({ dueAt: slot, startedAt: null, finishedAt: null })
    const saved = await app.inject({ method: 'PUT', url, headers, payload: { kind, preset: 'daily' } })
    expect(saved.statusCode, saved.body).toBe(201)
    const removed = await app.inject({ method: 'DELETE', url: `${url}?kind=${kind}`, headers })
    expect(removed.statusCode).toBe(204)
  } finally {
    blocked.resolve()
  }
  const finished = () => db.select().from(scheduledRefreshes).all().filter(row => row.finishedAt)
  await waitForDispatch(() => expect(finished()).toHaveLength(10))
  expect(receipt()).toMatchObject({ dueAt: slot, startedAt: null, finishedAt: expect.any(String) })
  expect(responses).toHaveLength(9)
  const next = '2026-12-01T06:17:00.000Z'
  fireTwice(bundle.kind, next)
  await waitForDispatch(() => expect(finished()).toHaveLength(10))
  expect(receipt()).toMatchObject({ dueAt: next, startedAt: expect.any(String) })
  expect(responses).toHaveLength(19)
})

it('a missed cron tick cannot dispatch again through the bundle after a same-slot handoff', async () => {
  const kind = RunKinds['gsc-sync']
  const { app, db, fireTwice } = await host([bundle, { kind, minute: 16 }], { connections: [{
    domain: 'example.test', connectionType: 'gsc', propertyId: 'sc-domain:example.test', createdAt: start, updatedAt: start,
  }] })
  const url = '/api/v1/projects/example/schedule'
  const headers = { authorization: `Bearer ${apiKey}` }
  const saved = await app.inject({ method: 'PUT', url, headers, payload: { kind, cron: '16,17 */6 * * *' } })
  expect(saved.statusCode, saved.body).toBe(200)

  // The 00:16 callback was missed. Both timers now fire for 00:17.
  const slot = '2026-12-01T00:17:00.000Z'
  fireTwice(kind, slot, '2026-12-01T00:16:00.000Z')
  const settled = () => db.select().from(scheduledRefreshes).all().filter(row => row.finishedAt)
  await waitForDispatch(() => expect(settled()).toHaveLength(10))
  const gscRuns = () => db.select().from(runs).where(eq(runs.kind, kind)).all()
  const first = gscRuns()
  expect(first).toEqual([expect.objectContaining({ trigger: RunTriggers.scheduled, status: RunStatuses.failed })])
  const removed = await app.inject({ method: 'DELETE', url: `${url}?kind=${kind}`, headers })
  expect(removed.statusCode).toBe(204)
  const snapshot = settled()
  fireTwice(bundle.kind, slot, '2026-12-01T06:17:00.000Z')
  expect(settled()).toEqual(snapshot)
  expect(gscRuns()).toEqual(first)
  expect(settled().find(row => row.kind === kind)).toMatchObject({ dueAt: slot, scheduleId: kind })
})

it('keeps dedicated GA4 and Web Analytics out of the bundle and answers each timer with its synchronous results', async () => {
  const amplitude = fakeAmplitude()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname === 'amplitude.com') {
      // The fixture traffic is Nov 28–30. Earlier request windows have no events.
      const end = url.searchParams.get('end')
      if (end && end < '20261128') return Response.json({ data: { xValues: [], series: [], seriesLabels: [] } })
      return amplitude.fetchImpl(input, init)
    }
    if (url.hostname === 'analyticsadmin.googleapis.com') return Response.json({ keyEvents: [] })
    if (url.hostname !== 'analyticsdata.googleapis.com') throw new Error(`Unexpected provider ${url.hostname}`)
    const report = { rowCount: 0, rows: [], metadata: { timeZone: 'UTC' } }
    if (url.pathname.endsWith(':runReport')) return Response.json(report)
    if (!url.pathname.endsWith(':batchRunReports')) throw new Error(`Unexpected GA report ${url.pathname}`)
    const { requests } = JSON.parse(String(init?.body)) as { requests: unknown[] }
    return Response.json({ reports: requests.map(() => report) })
  })
  const { app, db, responses, fireTwice } = await host([
    bundle, { kind: RunKinds['ga-sync'], minute: 18 }, { kind: RunKinds['web-analytics-sync'], minute: 19 },
  ], { connections: [{
    domain: 'example.test', connectionType: 'ga4', propertyId: '12345', accessToken: 'synthetic-access',
    refreshToken: 'synthetic-refresh', tokenExpiresAt: '2026-12-02T00:00:00.000Z', createdAt: start, updatedAt: start,
  }] })
  await connectAmplitudeProperties(app, db)

  fireTwice(bundle.kind, '2026-12-01T00:17:00.000Z')
  await waitForDispatch(() => expect(responses).toHaveLength(8), { timeout: 10_000 })
  expect(responses.map(row => row.url)).not.toContain('/api/v1/projects/example/ga/sync')
  expect(responses.map(row => row.url)).not.toContain('/api/v1/projects/example/web-analytics/sync')

  fireTwice(RunKinds['ga-sync'], '2026-12-01T00:18:00.000Z')
  await waitForDispatch(() => expect(responses).toHaveLength(9), { timeout: 10_000 })
  expect(responses[8]).toMatchObject({ status: 200, body: { synced: true, rowCount: 0, days: 31, clamped: false } })
  expect(db.select().from(runs).where(eq(runs.kind, RunKinds['ga-sync'])).all()).toEqual([
    expect.objectContaining({ trigger: RunTriggers.scheduled, status: RunStatuses.completed }),
  ])

  fireTwice(RunKinds['web-analytics-sync'], '2026-12-01T00:19:00.000Z')
  await waitForDispatch(() => expect(responses).toHaveLength(10), { timeout: 10_000 })
  const rows = db.select().from(runs).where(eq(runs.kind, RunKinds['web-analytics-sync'])).orderBy(runs.sourceId).all()
  expect(rows.map(row => [row.sourceId, row.trigger, row.status])).toEqual([
    ['amplitude:bayside', RunTriggers.scheduled, RunStatuses.completed],
    ['amplitude:harbor', RunTriggers.scheduled, RunStatuses.completed],
  ])
  expect(responses[9]).toMatchObject({ status: 200, body: { syncs: [
    { targetKey: 'bayside', runId: rows[0]!.id, aiReferralCount: 45 },
    { targetKey: 'harbor', runId: rows[1]!.id, aiReferralCount: 45 },
  ] } })
})

it('stops a scheduled web analytics sync before the next Property when its timer is paused', async () => {
  const kind = RunKinds['web-analytics-sync']
  const providerResponse = Promise.withResolvers<void>()
  const amplitude = dailyAmplitude()
  const reportAccounts = new Set<string>()
  const bayside = `Basic ${Buffer.from('synthetic-bayside:synthetic-secret').toString('base64')}`
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname !== 'amplitude.com') throw new Error(`Unexpected provider ${url.hostname}`)
    if (url.pathname.endsWith('/events/list')) return Response.json(EVENTS_LIST)
    reportAccounts.add(new Headers(init?.headers).get('authorization') ?? '')
    await providerResponse.promise
    return amplitude.fetchImpl(input, init)
  })
  const { app, db, responses, fireTwice } = await host([{ kind, minute: 19 }], undefined)
  await connectAmplitudeProperties(app, db)
  const syncRuns = () => db.select().from(runs).where(eq(runs.kind, kind)).all()
  try {
    fireTwice(kind, '2026-12-01T00:19:00.000Z')
    await waitForDispatch(() => expect(reportAccounts).toEqual(new Set([bayside])))
    const [first] = syncRuns()
    expect(first).toMatchObject({ sourceId: 'amplitude:bayside', status: RunStatuses.running, trigger: RunTriggers.scheduled })
    const paused = await app.inject({ method: 'PUT', url: '/api/v1/projects/example/schedule',
      headers: { authorization: `Bearer ${apiKey}` }, payload: { kind, cron: '19 */6 * * *', timezone: 'UTC', enabled: false },
    })
    expect(paused.statusCode, paused.body).toBe(200)
    expect(paused.json()).toMatchObject({ enabled: false, nextRunAt: null })
    providerResponse.resolve()
    await waitForDispatch(() => expect(responses).toHaveLength(1))
    expect(responses[0]).toMatchObject({ status: 409, body: { error: { code: 'CONFLICT', details: { completed: ['amplitude:bayside'] } } } })
    expect(syncRuns()).toEqual([expect.objectContaining({ id: first!.id, status: RunStatuses.completed })])
    expect(reportAccounts).toEqual(new Set([bayside]))
  } finally {
    providerResponse.resolve()
  }
})

it('keeps scheduled GSC admission request-local and holds its queue slot until OAuth settles', async () => {
  const admission = Promise.withResolvers<void>()
  const worker = Promise.withResolvers<void>()
  const beforePost = vi.fn(() => admission.promise)
  const rejectGrant = () => Response.json({ error: 'invalid_grant' }, { status: 400 })
  const provider = vi.spyOn(globalThis, 'fetch')
    .mockImplementationOnce(async () => rejectGrant())
    .mockImplementation(async () => { await worker.promise; return rejectGrant() })
  const kind = RunKinds['gsc-sync']
  const { app, db, fireTwice, responses } = await host([{ kind, minute: 18 }], {
    clientId: 'synthetic-client', clientSecret: 'synthetic-secret',
    connections: [{ domain: 'example.test', connectionType: 'gsc', propertyId: 'sc-domain:example.test',
      refreshToken: 'synthetic-refresh', createdAt: start, updatedAt: start }],
  }, beforePost)
  const receipt = () => db.select().from(scheduledRefreshes).where(eq(scheduledRefreshes.kind, kind)).get()
  try {
    fireTwice(kind, '2026-12-01T00:18:00.000Z')
    await waitForDispatch(() => expect(beforePost).toHaveBeenCalledTimes(1))
    const manual = await app.inject({ method: 'POST', url: '/api/v1/projects/example/google/gsc/sync',
      headers: { authorization: `Bearer ${apiKey}` }, payload: {} })
    expect(manual.statusCode, manual.body).toBe(200)
    const manualId = manual.json<{ id: string }>().id
    await waitForDispatch(() => expect(db.select().from(runs).where(eq(runs.id, manualId)).get())
      .toMatchObject({ trigger: RunTriggers.manual, status: RunStatuses.failed }))
    admission.resolve()
    await waitForDispatch(() => {
      expect(provider).toHaveBeenCalledTimes(2)
      expect(responses).toHaveLength(1)
    })
    expect(responses[0]).toMatchObject({ status: 200, body: { trigger: RunTriggers.scheduled, status: RunStatuses.running } })
    // Allow the HTTP completion and queue callbacks to drain while Google still holds the worker.
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(receipt()).toMatchObject({ startedAt: expect.any(String), finishedAt: null })
    worker.resolve()
    await waitForDispatch(() => expect(receipt()?.finishedAt).toEqual(expect.any(String)))
  } finally {
    admission.resolve()
    worker.resolve()
  }
})

it.each([
  ['google-ads', 'executeGoogleAdsMarketingSync', 'Google Ads sync failed'],
  ['gtm', 'executeGtmMarketingSync', 'GTM sync failed'],
] as const)('logs %s failures and stays quiet on cancellation', async (provider, execute, message) => {
  const { app, config, db } = await host([], undefined)
  const connection = { id: 'conn', projectId: 'project', scopes: [], createdAt: start, updatedAt: start }
  const credentials = { connections: [{
    projectId: 'project', projectName: 'example', accessToken: 'test-access', createdAt: start, updatedAt: start,
  }] }
  if (provider === 'gtm') {
    db.insert(gtmConnections).values(connection).run()
    config.gtm = credentials
  } else {
    db.insert(googleAdsConnections).values(connection).run()
    config.googleAds = credentials
  }
  const log = vi.spyOn(app.log, 'error')
  const worker = vi.spyOn(marketingSync, execute).mockImplementationOnce(async (_db, _runtime, runId) => {
    db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: start }).where(eq(runs.id, runId)).run()
    throw withOutcomeReason(new Error('Run stopped'), OutcomeReasonCodes.CANCELLED_BY_USER)
  })
  worker.mockImplementationOnce(async (_db, _runtime, runId) => {
    db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: start }).where(eq(runs.id, runId)).run()
    throw new Error('Provider timed out after cancellation')
  })
  worker.mockImplementationOnce(async (_db, _runtime, runId) => {
    db.update(runs).set({ status: RunStatuses.failed, finishedAt: start }).where(eq(runs.id, runId)).run()
    throw withOutcomeReason(new Error('Selection changed'), OutcomeReasonCodes.CANCELLED_BY_USER)
  })
  const sync = () => app.inject({
    method: 'POST', url: `/api/v1/projects/example/${provider}/sync`, headers: { authorization: `Bearer ${apiKey}` },
  })
  const cancelled = await sync()
  expect(cancelled.statusCode, cancelled.body).toBe(200)
  const timedOut = await sync()
  expect(timedOut.statusCode, timedOut.body).toBe(200)
  const changed = await sync()
  expect(changed.statusCode, changed.body).toBe(200)
  // No selected account, so the real worker rejects.
  const failed = await sync()
  expect(failed.statusCode, failed.body).toBe(200)
  expect(worker).toHaveBeenCalledTimes(4)
  expect(log.mock.calls.filter(call => call[1] === message)).toEqual([
    [{ runId: changed.json().id, projectId: 'project' }, message],
    [{ runId: failed.json().id, projectId: 'project' }, message],
  ])
})
