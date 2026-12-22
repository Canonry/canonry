import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  projects,
  runs,
  trafficSources,
  crawlerEventsHourly,
  aiUserFetchEventsHourly,
  aiReferralEventsHourly,
} from '@canonry/canonry-db'
import type { CloudflareQueueDrainStopReason } from '@canonry/canonry-contracts'
import { CURRENT_CLOUDFLARE_WORKER_VERSION } from '../src/cloudflare-worker-version.js'
import { TRAFFIC_SOURCE_CHECKS } from '../src/doctor/checks/traffic-source.js'
import { runChecks } from '../src/doctor/runner.js'
import type { TrafficSourceValidator } from '../src/doctor/types.js'

const project = { id: 'p', name: 'test-project', canonicalDomain: 'example.com', displayName: 'Test' }
let db: ReturnType<typeof createTestDatabase>

beforeAll(() => {
  db = createTestDatabase()
  const now = new Date().toISOString()
  db.insert(projects).values({ ...project, country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
})
beforeEach(() => { db.$client.exec('SAVEPOINT scenario') })
afterEach(() => { db.$client.exec('ROLLBACK TO scenario; RELEASE scenario') })
afterAll(() => { db.$client.close() })

function checkById(name: string) {
  const check = TRAFFIC_SOURCE_CHECKS.find(c => c.id === `traffic.source.${name}`)
  if (!check) throw new Error(`No traffic source check registered for ${name}`)
  return (trafficSourceValidators?: Record<string, TrafficSourceValidator>) =>
    check.run({ db, project, trafficSourceValidators })
}

const connected = checkById('connected')
const recentData = checkById('recent-data')
const credentials = checkById('credentials')
const scopes = checkById('scopes')
const cacheBlindSpot = checkById('cache-blindspot')
const workerVersion = checkById('worker-version')
const queueBacklog = checkById('queue-backlog')
const syncLag = checkById('sync-lag')

type Source = Pick<typeof trafficSources.$inferInsert, 'sourceType' | 'displayName' | 'status' | 'lastSyncedAt'
  | 'lastError' | 'configJson' | 'lastWorkerVersion' | 'queueBacklogCount' | 'queueBacklogObservedAt'>

function source(values: Partial<Source> = {}) {
  const id = randomUUID()
  const now = new Date().toISOString()
  db.insert(trafficSources).values({
    id, projectId: project.id, sourceType: 'cloud-run', displayName: 'Source', status: 'connected',
    configJson: {}, createdAt: now, updatedAt: now, ...values,
  }).run()
  return id
}

function update(id: string, values: Partial<Source>) {
  db.update(trafficSources).set(values).where(eq(trafficSources.id, id)).run()
}

function isoMinusDays(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60_000).toISOString()
}

function insertCrawlerHit(sourceId: string, opts: { tsHour?: string; hits?: number } = {}) {
  db.insert(crawlerEventsHourly).values({
    projectId: project.id,
    sourceId,
    tsHour: opts.tsHour ?? isoMinusDays(1),
    botId: 'gptbot',
    operator: 'OpenAI',
    verificationStatus: 'verified',
    pathNormalized: '/blog',
    status: 200,
    hits: opts.hits ?? 1,
    sampledUserAgent: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).run()
}

function insertReferralHit(sourceId: string, opts: { tsHour?: string; hits?: number } = {}) {
  db.insert(aiReferralEventsHourly).values({
    projectId: project.id,
    sourceId,
    tsHour: opts.tsHour ?? isoMinusDays(1),
    product: 'ChatGPT',
    operator: 'OpenAI',
    sourceDomain: 'chatgpt.com',
    evidenceType: 'referer',
    landingPathNormalized: '/blog',
    status: 200,
    sessionsOrHits: opts.hits ?? 1,
    usersEstimated: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).run()
}

function insertUserFetchHit(sourceId: string, opts: { tsHour?: string; hits?: number } = {}) {
  db.insert(aiUserFetchEventsHourly).values({
    projectId: project.id,
    sourceId,
    tsHour: opts.tsHour ?? isoMinusDays(1),
    botId: 'chatgpt-user',
    operator: 'OpenAI',
    verificationStatus: 'self-declared',
    pathNormalized: '/blog',
    status: 200,
    hits: opts.hits ?? 1,
    sampledUserAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).run()
}

it('dispatches every traffic check only for projects and reports the missing evidence for each', async () => {
  const global = { db, project: null }
  expect((await runChecks(global, TRAFFIC_SOURCE_CHECKS)).checks).toEqual([])
  for (const check of TRAFFIC_SOURCE_CHECKS) {
    expect(await check.run(global), check.id).toMatchObject({ status: 'skipped', code: 'traffic.no-project' })
  }
  const report = await runChecks({ db, project }, TRAFFIC_SOURCE_CHECKS)
  expect(report.checks.map(c => [c.id, c.status, c.code])).toEqual([
    ['traffic.source.connected', 'skipped', 'traffic.source.none'],
    ['traffic.source.recent-data', 'skipped', 'traffic.recent-data.no-source'],
    ['traffic.source.sync-lag', 'skipped', 'traffic.sync-lag.no-source'],
    ['traffic.source.queue-backlog', 'skipped', 'traffic.queue-backlog.not-applicable'],
    ['traffic.source.worker-version', 'skipped', 'traffic.worker-version.not-applicable'],
    ['traffic.source.credentials', 'skipped', 'traffic.credentials.no-source'],
    ['traffic.source.scopes', 'skipped', 'traffic.scopes.no-source'],
    ['traffic.source.cache-blindspot', 'skipped', 'traffic.cache-blindspot.no-wordpress-source'],
  ])
})

describe('active traffic sources', () => {
  it('keeps a staged queue out of ingestion, version and backlog reports until activation', async () => {
    const queue = source({
      sourceType: 'cloudflare', status: 'paused', configJson: { deliveryMode: 'queue-pull', workerVersion: '1.0.0' },
      queueBacklogCount: 50, lastSyncedAt: new Date().toISOString(),
    })
    insertCrawlerHit(queue)
    expect(await connected()).toMatchObject({ status: 'skipped', code: 'traffic.source.paused' })
    expect(await recentData()).toMatchObject({ status: 'skipped', code: 'traffic.recent-data.no-active-source' })
    const live = source({ queueBacklogCount: 50 })
    expect(await connected()).toMatchObject({ status: 'ok', code: 'traffic.source.connected', details: { sourceCount: 1, pausedCount: 1 } })
    expect(await workerVersion()).toMatchObject({ status: 'skipped', code: 'traffic.worker-version.not-applicable' })
    expect(await queueBacklog()).toMatchObject({ status: 'skipped', code: 'traffic.queue-backlog.not-applicable' })
    expect(await recentData()).toMatchObject({ status: 'fail', code: 'traffic.recent-data.empty' })
    update(queue, { status: 'connected' })
    expect(await recentData()).toMatchObject({ status: 'ok', details: { crawlerHits: 1 } })
    update(queue, { status: 'archived' })
    update(live, { status: 'archived' })
    expect(await connected()).toMatchObject({ status: 'skipped', code: 'traffic.source.none' })
  })

  it('treats errors outside a sync as an outage only when no other source reports', async () => {
    source({ status: 'error', lastError: 'auth bad' })
    const outage = await connected()
    expect(outage).toMatchObject({ status: 'fail', code: 'traffic.source.all-errored', urgent: true })
    expect(outage.remediation).toContain('auth bad')
    source()
    expect(await connected()).toMatchObject({ status: 'warn', code: 'traffic.source.partially-errored' })
  })

  it('escalates on the third failed sync per source regardless of a healthy sibling', async () => {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString()
    const lastSyncedAt = hoursAgo(4)
    const id = source({ sourceType: 'wordpress', displayName: 'Logs', lastSyncedAt })
    const sibling = source({ displayName: 'Edge' })
    function sync(sourceId: string, status: string, hours: number) {
      db.insert(runs).values({
        id: randomUUID(), projectId: project.id, kind: 'traffic-sync', status, trigger: 'manual',
        sourceId, createdAt: hoursAgo(hours), finishedAt: hoursAgo(hours - 0.01),
      }).run()
    }
    sync(id, 'completed', 4)
    update(id, { status: 'error', lastError: 'hostname could not be resolved' })
    for (const failed of [1, 2, 3]) {
      sync(id, 'failed', 4 - failed)
      sync(sibling, 'completed', 3.5 - failed)
      const urgent = failed === 3
      const partial = await connected()
      expect(partial, `failure ${failed}`).toMatchObject({
        status: 'warn', code: 'traffic.source.partially-errored', details: { failingIds: urgent ? [id] : [] },
      })
      expect(partial.urgent).toBe(urgent || undefined)
      if (urgent) {
        expect(partial.alert?.line).toContain('Traffic syncs for Logs failed 3 or more times in a row')
        expect(partial.alert?.line).toContain('Other sources are still reporting.')
        expect(partial.alert?.next).toContain('cnry traffic sources')
      } else {
        expect(partial.alert).toBeUndefined()
      }
      update(sibling, { status: 'paused' })
      const only = await connected()
      expect(only, `failure ${failed}`).toMatchObject({
        status: urgent ? 'fail' : 'warn',
        code: urgent ? 'traffic.source.all-errored' : 'traffic.source.all-errored-recently',
        details: { failuresInARow: failed },
      })
      expect(only.urgent).toBe(urgent || undefined)
      expect(only.summary).toContain(`No new data since ${lastSyncedAt}`)
      update(sibling, { status: 'connected' })
    }
  })

  it('recommends replacing credentials only for a complete provider refusal code', async () => {
    const id = source({ status: 'error', displayName: 'Logs', lastSyncedAt: isoMinusDays(4) })
    db.insert(runs).values([3, 2, 1].map(days => ({
      id: randomUUID(), sourceId: id, projectId: project.id, kind: 'traffic-sync', status: 'failed',
      trigger: 'scheduled', createdAt: isoMinusDays(days), finishedAt: isoMinusDays(days),
    }))).run()
    for (const [lastError, rejected] of [
      ['Vercel request-logs endpoint returned HTTP 403', true], ['Cloud Run logs returned HTTP 401', true],
      ['Vercel request-logs endpoint returned HTTP 4031', false], ['hostname could not be resolved', false],
    ] as const) {
      update(id, { lastError })
      const result = await connected()
      expect(result, lastError).toMatchObject({ status: 'fail', code: 'traffic.source.all-errored', urgent: true })
      if (rejected) {
        expect(result.alert?.next, lastError).toContain('rejected the saved token or key')
        expect(result.alert?.next, lastError).toContain('backfill')
      } else {
        expect(result.alert?.next, lastError).toBe('Check the source with `cnry traffic sources test-project`, then reconnect it if needed.')
      }
    }
  })
})

describe('traffic freshness', () => {
  it.each([
    ['crawlerHits', insertCrawlerHit],
    ['aiUserFetchHits', insertUserFetchHit],
    ['referralHits', insertReferralHit],
  ] as const)('uses the same 7 and 30 day windows for %s even without a sync watermark', async (metric, hit) => {
    const id = source()
    // A paused source must neither rescue the active source nor inflate its total.
    hit(source({ status: 'paused' }), { hits: 80 })
    hit(id, { tsHour: isoMinusDays(31), hits: 40 })
    expect(await recentData()).toMatchObject({ status: 'fail', code: 'traffic.recent-data.empty' })
    hit(id, { tsHour: isoMinusDays(29), hits: 20 })
    expect(await recentData()).toMatchObject({ status: 'warn', code: 'traffic.recent-data.stale' })
    hit(id, { tsHour: isoMinusDays(8), hits: 10 })
    hit(id, { tsHour: isoMinusDays(6), hits: 3 })
    expect(await recentData()).toMatchObject({
      status: 'ok', code: 'traffic.recent-data.fresh',
      details: { ...{ crawlerHits: 0, aiUserFetchHits: 0, referralHits: 0 }, [metric]: 3, windowDays: 7 },
    })
  })

  it('gives a direct-push source with a sync but no hits a Worker check', async () => {
    source({ sourceType: 'cloudflare', lastSyncedAt: new Date().toISOString() })
    const result = await recentData()
    expect(result).toMatchObject({ status: 'warn', code: 'traffic.recent-data.stale' })
    expect(result.remediation).toContain('Cloudflare Worker')
    expect(result.remediation).not.toContain('traffic sync')
  })
})

describe('adapter results', () => {
  it('distinguishes a missing validator from a validator that cannot check scopes', async () => {
    const id = source({ sourceType: 'unknown-future-adapter' })
    expect(await credentials({})).toMatchObject({
      status: 'skipped', code: 'traffic.credentials.all-skipped', details: { sources: [{ code: 'traffic.credentials.no-validator' }] },
    })
    update(id, { sourceType: 'cloud-run' })
    expect(await scopes({ 'cloud-run': { validateScopes: () => null } })).toMatchObject({
      status: 'skipped', code: 'traffic.scopes.all-skipped', details: { sources: [{ code: 'traffic.scopes.unsupported' }] },
    })
  })

  it('dispatches once per source and reports failed adapters even alongside valid ones', async () => {
    const prod = source({ displayName: 'Prod' })
    const wp = source({ sourceType: 'wordpress' })
    const seen: string[] = []
    const validators = {
      'cloud-run': { validateCredentials: s => {
        seen.push(`gcp:${s.id}`)
        return { status: 'ok', code: 'cr.ok', summary: 'cr ok' }
      } },
      'wordpress': { validateCredentials: s => {
        seen.push(`wp:${s.id}`)
        return { status: 'ok', code: 'wp.ok', summary: 'wp ok' }
      } },
    } satisfies Record<string, TrafficSourceValidator>
    const healthy = await credentials(validators)
    expect(healthy).toMatchObject({ status: 'ok', code: 'traffic.credentials.ok' })
    expect(seen.sort()).toEqual([`gcp:${prod}`, `wp:${wp}`])
    expect(healthy.details?.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: prod, sourceType: 'cloud-run', code: 'cr.ok' }),
      expect.objectContaining({ id: wp, sourceType: 'wordpress', code: 'wp.ok' }),
    ]))
    const failure = await credentials({
      ...validators,
      'cloud-run': { validateCredentials: () => ({ status: 'fail', code: 'cloud-run.token-missing', summary: 'no token', remediation: 're-connect' }) },
    })
    expect(failure).toMatchObject({ status: 'fail', code: 'traffic.credentials.failed', remediation: 're-connect' })
    expect(failure.summary).toContain('Prod')
    const thrown = await credentials({
      ...validators,
      'cloud-run': { validateCredentials: () => { throw new Error('invalid credential file') } },
    })
    expect(thrown).toMatchObject({ status: 'fail', code: 'traffic.credentials.failed' })
    expect(thrown.details?.sources).toContainEqual(expect.objectContaining({ id: prod, code: 'traffic.credentials.validator-error' }))
  })

  it('counts only WordPress sources for cache advice', async () => {
    source()
    expect(await cacheBlindSpot()).toMatchObject({ status: 'skipped', code: 'traffic.cache-blindspot.no-wordpress-source' })
    for (const count of [1, 2]) {
      source({ sourceType: 'wordpress', displayName: `WP ${count}` })
      const result = await cacheBlindSpot()
      expect(result).toMatchObject({ status: 'warn', code: 'traffic.cache-blindspot.wordpress-plugin', details: { wordpressSourceCount: count } })
      expect(result.remediation).toMatch(/user.?agent/i)
    }
  })
})

describe('traffic.source.worker-version', () => {
  // Connect defaults to direct push. A Queue source redeployed with the plain
  // command would become a different source instead of being repaired.
  const queueSource = {
    schemaVersion: 1, deliveryMode: 'queue-pull', workerVersion: '1.0.0', expectedBotListVersion: 'v1',
    zoneId: 'zone-1', forwardPageViews: false, accountId: 'acct-1', queueId: 'queue-1',
    queueName: 'canonry-traffic', retentionSeconds: 345600,
  }
  const queueCommand = '`cnry traffic connect cloudflare test-project --delivery-mode queue-pull --account-id acct-1'
    + ' --queue-id queue-1 --queue-name canonry-traffic --retention-seconds 345600 --zone-id zone-1 --api-token-file <path>`'

  it.each([
    ['direct-push', { deliveryMode: 'direct-push', workerVersion: '1.0.0' }, '`cnry traffic connect cloudflare test-project`'],
    ['queue-pull', queueSource, queueCommand],
  ] as const)('preserves the %s delivery mode through the whole redeploy cycle', async (deliveryMode, configJson, command) => {
    const id = source({ sourceType: 'cloudflare', configJson })
    const expectedVersion = CURRENT_CLOUDFLARE_WORKER_VERSION
    const waiting = await workerVersion()
    expect(waiting).toMatchObject({
      status: 'warn', code: 'traffic.worker-version.waiting-for-first-event',
      details: { sources: [{ deliveryMode, expectedVersion, observedVersion: null, state: 'waiting-for-first-event' }] },
    })
    expect(waiting.remediation).toContain('smoke-test request')
    update(id, { lastWorkerVersion: '1.0.0' })
    const stale = await workerVersion()
    expect(stale).toMatchObject({
      status: 'warn', code: 'traffic.worker-version.stale', alert: { next: `Redeploy it with ${command}.` },
      details: { sources: [{ deliveryMode, expectedVersion, observedVersion: '1.0.0', state: 'stale' }] },
    })
    expect(stale.remediation).toContain('traffic connect cloudflare')
    update(id, { lastWorkerVersion: expectedVersion })
    expect(await workerVersion()).toMatchObject({
      status: 'ok', code: 'traffic.worker-version.current',
      details: { sources: [{ deliveryMode, expectedVersion, state: 'current' }] },
    })
  })

  it('defaults only legacy Workers to direct-push and preserves incomplete Queue configuration', async () => {
    const id = source({
      sourceType: 'cloudflare', configJson: { workerVersion: '1.0.0' }, lastWorkerVersion: CURRENT_CLOUDFLARE_WORKER_VERSION,
    })
    expect(await workerVersion()).toMatchObject({
      status: 'ok', code: 'traffic.worker-version.current',
      details: { sources: [{ deliveryMode: 'direct-push', expectedVersion: CURRENT_CLOUDFLARE_WORKER_VERSION, state: 'current' }] },
    })
    update(id, { configJson: { deliveryMode: 'queue-pull', workerVersion: '1.0.0' }, lastWorkerVersion: '1.0.0' })
    expect(await workerVersion()).toMatchObject({
      status: 'warn', code: 'traffic.worker-version.stale',
      details: { sources: [{ deliveryMode: 'queue-pull', state: 'stale' }] },
      alert: { next: 'Redeploy it with `cnry traffic connect cloudflare test-project --delivery-mode queue-pull` with its Queue options (`cnry traffic sources test-project`).' },
    })
  })

  it('gives each stale source its own command when there are several', async () => {
    source({ sourceType: 'cloudflare', displayName: 'Queue', configJson: queueSource, lastWorkerVersion: '1.0.0' })
    source({ sourceType: 'cloudflare', displayName: 'Edge', configJson: { deliveryMode: 'direct-push', workerVersion: '1.0.0' }, lastWorkerVersion: '1.0.0' })
    const next = (await workerVersion()).alert?.next ?? ''
    expect(next.startsWith('Redeploy each in its own delivery mode: ')).toBe(true)
    expect(next).toContain(`Queue: ${queueCommand}`)
    expect(next).toContain('Edge: `cnry traffic connect cloudflare test-project`')
  })

  it('expects the page-view version when a source forwards page views', async () => {
    const pageViewVersion = `${CURRENT_CLOUDFLARE_WORKER_VERSION}+page-views`
    source({
      sourceType: 'cloudflare',
      configJson: { deliveryMode: 'direct-push', workerVersion: pageViewVersion, forwardPageViews: true },
      lastWorkerVersion: CURRENT_CLOUDFLARE_WORKER_VERSION,
    })
    const stale = await workerVersion()
    expect(stale.code).toBe('traffic.worker-version.stale')
    expect(stale.details).toMatchObject({ sources: [{ expectedVersion: pageViewVersion, observedVersion: CURRENT_CLOUDFLARE_WORKER_VERSION, state: 'stale' }] })

    db.update(trafficSources).set({ lastWorkerVersion: pageViewVersion }).run()
    const current = await workerVersion()
    expect(current.code).toBe('traffic.worker-version.current')
  })
})

describe('traffic.source.queue-backlog', () => {
  const queueConfig = { deliveryMode: 'queue-pull' }

  it('distinguishes an unknown backlog from zero and sums only outstanding active queues at the drain threshold', async () => {
    const id = source({ sourceType: 'cloudflare', configJson: queueConfig })
    expect(await queueBacklog()).toMatchObject({ status: 'skipped', code: 'traffic.queue-backlog.not-observed' })
    const observed = '2026-08-11T12:00:00.000Z'
    update(id, { queueBacklogCount: 0, queueBacklogObservedAt: observed })
    expect(await queueBacklog()).toMatchObject({
      status: 'ok', code: 'traffic.queue-backlog.empty',
      details: { sources: [{ queueBacklogCount: 0, queueBacklogObservedAt: observed }] },
    })
    // Only active pulls contribute, including when one observation is
    // unknown and two active siblings together reach the exact threshold.
    update(id, { queueBacklogCount: 625 })
    source({ sourceType: 'cloudflare', configJson: queueConfig, queueBacklogCount: 375, queueBacklogObservedAt: observed })
    source({ sourceType: 'cloudflare', configJson: queueConfig })
    source({ sourceType: 'cloudflare', configJson: queueConfig, status: 'archived', queueBacklogCount: 4000 })
    source({ sourceType: 'cloudflare', configJson: { deliveryMode: 'direct-push' }, queueBacklogCount: 4000 })
    const sibling = source({ sourceType: 'cloudflare', configJson: queueConfig, status: 'paused', queueBacklogCount: 1 })
    const normal = await queueBacklog()
    expect(normal).toMatchObject({ status: 'ok', code: 'traffic.queue-backlog.within-drain-budget' })
    expect(normal.summary).toMatch(/^1,000 message/)
    expect(normal.remediation).toContain('next scheduled sync drains')
    update(sibling, { status: 'connected', queueBacklogObservedAt: observed })
    const residual = await queueBacklog()
    expect(residual).toMatchObject({ status: 'warn', code: 'traffic.queue-backlog.remaining' })
    expect(residual.summary).toMatch(/^1,001 message.*across 3 Cloudflare/)
  })

  /** A finished Queue sync run that recorded why it stopped. */
  function recordQueueSync(sourceId: string, stopReason: CloudflareQueueDrainStopReason, minutesAgo: number) {
    const at = new Date(Date.now() - minutesAgo * 60_000).toISOString()
    db.insert(runs).values({
      id: randomUUID(), projectId: project.id, kind: 'traffic-sync', status: 'completed', trigger: 'scheduled',
      sourceId, createdAt: at, startedAt: at, finishedAt: at,
      syncSummary: {
        type: 'cloudflare-queue', stopReason, pulls: 5, emptyPulls: 2, messagesPulled: 300, messagesAcknowledged: 300,
        poisonMessages: 0, skippedUnleasedMessages: 0, acceptedEvents: 300, duplicateEvents: 0,
        backlogAtFirstPull: 5000, backlogAtLastPull: 4500, elapsedMs: 8_000,
      },
    }).run()
  }

  function insertResidualQueue(): string {
    return source({
      sourceType: 'cloudflare',
      displayName: 'Production Queue',
      configJson: queueConfig,
      queueBacklogCount: 1250,
      queueBacklogObservedAt: '2026-08-11T12:00:00.000Z',
    })
  }

  it('warns and points to the stored stop reason when no sync recorded one', async () => {
    insertResidualQueue()

    const result = await queueBacklog()
    expect(result.status).toBe('warn')
    expect(result.code).toBe('traffic.queue-backlog.remaining')
    expect(result.summary).toContain('1,250')
    expect(result.summary).toContain('stopped before the Queue was empty')
    expect(result.summary).not.toContain('time limit')
    expect(result.remediation).toContain('canonry runs <project> --kind traffic-sync')
    expect(result.remediation).toContain('CANONRY_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS')
    expect(result.details).toMatchObject({ sources: [{ lastStopReason: null }] })
    expect(result.alert).toEqual({
      label: 'Traffic backlog',
      line: '1,250 site requests are waiting to be processed. Normal is under 1,000.',
      next: 'See why the last sync stopped with `cnry runs test-project --kind traffic-sync`.',
    })
  })

  it('attributes the backlog to the latest stop for this source, excluding newer sibling runs', async () => {
    const id = insertResidualQueue()
    const other = source({ sourceType: 'cloudflare', status: 'paused', configJson: queueConfig })
    recordQueueSync(other, 'deadline', 1)
    recordQueueSync(id, 'empty-pulls', 50)
    for (const [stop, minutesAgo] of [['deadline', 40], ['batch-cap', 30]] as const) {
      recordQueueSync(id, stop, minutesAgo)
      const result = await queueBacklog()
      expect(result, stop).toMatchObject({
        status: 'warn', code: 'traffic.queue-backlog.remaining', details: { sources: [{ lastStopReason: stop }] },
      })
      expect(result.summary).toContain('stopped at its time limit or pull cap')
      expect(result.remediation).toContain('Shorten the traffic-sync schedule interval')
      expect(result.remediation).toContain('CANONRY_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS')
      expect(result.alert?.next).toBe('If it keeps growing, sync more often, or the oldest requests expire from the queue.')
    }

    for (const [stop, minutesAgo] of [['empty-pulls', 20], ['unleased-only', 10]] as const) {
      recordQueueSync(id, stop, minutesAgo)
      const result = await queueBacklog()
      expect(result, stop).toMatchObject({
        status: 'warn', code: 'traffic.queue-backlog.remaining', details: { sources: [{ lastStopReason: stop }] },
      })
      expect(result.summary).toContain('leased or not yet visible')
      expect(result.summary).not.toContain('time limit or pull cap')
      expect(result.remediation).toContain('Later syncs pull them as they become visible')
      expect(result.remediation).not.toContain('CANONRY_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS')
      expect(result.alert?.next).toBe('Nothing yet. Later syncs pull them once Cloudflare releases them.')
    }

    recordQueueSync(id, 'error', 5)
    const failed = await queueBacklog()
    expect(failed.summary).toContain('last sync failed')
    expect(failed.remediation).toContain('Fix the sync error')
    expect(failed.alert?.next).toBe(`Fix the sync error, then run \`cnry traffic sync test-project --source ${id}\`.`)
  })
})

describe('access-log import sources', () => {
  const IMPORT_STEP = 'Import a newer access log with `canonry traffic import <project> --file <path>`.'

  it('points a log-only project with no data at an import, and one with a pulled source at a sync', async () => {
    source({ sourceType: 'generic-log', displayName: 'Access log import' })
    expect(await recentData()).toMatchObject({
      status: 'fail', code: 'traffic.recent-data.empty', remediation: IMPORT_STEP,
    })

    source({ sourceType: 'cloud-run' })
    const mixed = await recentData()
    expect(mixed.code).toBe('traffic.recent-data.empty')
    expect(mixed.remediation).toContain('run a manual sync')
  })

  it('names the newest imported request when the imported data is old, where a pulled source names its last sync', async () => {
    const imported = isoMinusDays(15)
    const logSource = source({ sourceType: 'generic-log', displayName: 'Access log import', lastSyncedAt: imported })
    insertCrawlerHit(logSource, { tsHour: imported })
    expect(await recentData()).toMatchObject({
      status: 'warn', code: 'traffic.recent-data.stale', remediation: `Newest imported request: ${imported}. ${IMPORT_STEP}`,
    })

    db.update(trafficSources).set({ sourceType: 'cloud-run' }).run()
    expect((await recentData()).remediation).toBe(
      `Last sync: ${imported}. Run \`canonry traffic sync <project> --source <id>\` to refresh, or check the source connection.`,
    )
  })

  it('does not report sync lag for a log source, which a pulled source with the same watermark does', async () => {
    const watermark = new Date(Date.now() - 5 * 60 * 60_000).toISOString()
    source({ sourceType: 'generic-log', displayName: 'Access log import', lastSyncedAt: watermark })
    expect(await syncLag()).toMatchObject({ status: 'skipped', code: 'traffic.sync-lag.push-only' })

    db.update(trafficSources).set({ sourceType: 'cloud-run' }).run()
    expect(await syncLag()).toMatchObject({ status: 'warn', code: 'traffic.sync-lag.behind' })
  })
})
