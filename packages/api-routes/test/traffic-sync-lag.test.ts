import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, trafficSources, crawlerEventsHourly } from '@canonry/canonry-db'
import { TRAFFIC_SOURCE_CHECKS } from '../src/doctor/checks/traffic-source.js'
import {
  resolveCloudflareQueueSyncDeadlineMs,
  resolveVercelSyncDeadlineMs,
  DEFAULT_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS,
  DEFAULT_VERCEL_SYNC_DEADLINE_MS,
  VERCEL_MAX_SYNC_WINDOW_MS,
} from '../src/traffic-limits.js'
import type { DoctorContext } from '../src/doctor/types.js'

// Both Vercel traffic sources silently fell ~24h behind: every sync completed,
// `status` stayed `connected`, `lastError` stayed empty, and once the watermark
// passed the 24h single-sync reach each sync began discarding the oldest traffic
// instead of ingesting it. Nothing surfaced it. These tests pin the signal that
// makes that condition visible while the data is still recoverable.

const syncLagCheck = TRAFFIC_SOURCE_CHECKS.find(c => c.id === 'traffic.source.sync-lag')!
const recentDataCheck = TRAFFIC_SOURCE_CHECKS.find(c => c.id === 'traffic.source.recent-data')!

function seed(opts: {
  lagMs: number | null
  sourceType?: string
  status?: 'connected' | 'paused'
  withRecentEvents?: boolean
  skippedThroughAt?: string | null
  configJson?: Record<string, unknown>
}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cnry-lag-'))
  const db = createTestDatabase(path.join(tmp, 'test.db'))
  const now = new Date()
  const projectId = crypto.randomUUID()
  const sourceId = crypto.randomUUID()
  const iso = now.toISOString()

  db.insert(projects).values({
    id: projectId, name: 'lagproj', displayName: 'Lag', canonicalDomain: 'example.com',
    country: 'US', language: 'en', providers: [], createdAt: iso, updatedAt: iso,
  }).run()

  db.insert(trafficSources).values({
    id: sourceId, projectId,
    sourceType: opts.sourceType ?? 'vercel',
    displayName: 'Vercel (example.com)',
    status: opts.status ?? 'connected',
    lastSyncedAt: opts.lagMs === null ? null : new Date(now.getTime() - opts.lagMs).toISOString(),
    lastError: null,
    skippedThroughAt: opts.skippedThroughAt ?? null,
    configJson: opts.configJson ?? {},
    createdAt: iso, updatedAt: iso,
  }).run()

  if (opts.withRecentEvents) {
    // A full week of healthy-looking event data, exactly as the real sources had.
    for (let hoursAgo = 24; hoursAgo < 24 * 7; hoursAgo += 6) {
      db.insert(crawlerEventsHourly).values({
        projectId, sourceId,
        tsHour: new Date(now.getTime() - hoursAgo * 3_600_000).toISOString(),
        botId: 'gptbot', operator: 'openai', verificationStatus: 'verified',
        pathNormalized: '/', status: 200, hits: 40,
        createdAt: iso, updatedAt: iso,
      }).run()
    }
  }

  const ctx = { db, project: { id: projectId, name: 'lagproj' } } as unknown as DoctorContext
  return { ctx, sourceId, cleanup: () => fs.rmSync(tmp, { recursive: true, force: true }) }
}

describe('traffic sync lag', () => {
  it('fails once a source is further behind than one sync can reach, because data is being discarded', async () => {
    const { ctx, cleanup } = seed({ lagMs: VERCEL_MAX_SYNC_WINDOW_MS + 30 * 60_000 })
    try {
      const out = await syncLagCheck.run(ctx)
      expect(out.status).toBe('fail')
      expect(out.code).toBe('traffic.sync-lag.discarding')
      expect(out.remediation).toMatch(/backfill/i)
      const first = (out.details as { sources: { discardingOlderTraffic: boolean }[] }).sources[0]!
      expect(first.discardingOlderTraffic).toBe(true)
    } finally { cleanup() }
  })

  it('warns while the source is still behind but recoverable', async () => {
    const { ctx, cleanup } = seed({ lagMs: 5 * 3_600_000 })
    try {
      const out = await syncLagCheck.run(ctx)
      expect(out.status).toBe('warn')
      expect(out.code).toBe('traffic.sync-lag.behind')
      const first = (out.details as { sources: { discardingOlderTraffic: boolean }[] }).sources[0]!
      expect(first.discardingOlderTraffic).toBe(false)
    } finally { cleanup() }
  })

  it('passes a source that is keeping up', async () => {
    const { ctx, cleanup } = seed({ lagMs: 8 * 60_000 })
    try {
      const out = await syncLagCheck.run(ctx)
      expect(out.status).toBe('ok')
      expect(out.code).toBe('traffic.sync-lag.current')
    } finally { cleanup() }
  })

  it('reports Cloud Run lag without inventing a time-based catch-up cliff', async () => {
    const { ctx, cleanup } = seed({ lagMs: 72 * 3_600_000, sourceType: 'cloud-run' })
    try {
      const out = await syncLagCheck.run(ctx)
      expect(out.status).toBe('warn')
      expect(out.code).toBe('traffic.sync-lag.behind')
      expect((out.details as { sources: unknown[] }).sources).toEqual([
        expect.objectContaining({
          sourceType: 'cloud-run',
          maxCatchUpMs: null,
          discardingOlderTraffic: false,
        }),
      ])
    } finally { cleanup() }
  })

  it('skips pull sync lag for a Cloudflare push source', async () => {
    const { ctx, cleanup } = seed({
      lagMs: VERCEL_MAX_SYNC_WINDOW_MS * 3,
      sourceType: 'cloudflare',
      configJson: { deliveryMode: 'direct-push' },
    })
    try {
      const out = await syncLagCheck.run(ctx)
      expect(out.status).toBe('skipped')
      expect(out.code).toBe('traffic.sync-lag.push-only')
    } finally { cleanup() }
  })

  it('does not skip a Cloudflare queue-pull source by provider type alone', async () => {
    const { ctx, cleanup } = seed({
      lagMs: 5 * 3_600_000,
      sourceType: 'cloudflare',
      configJson: { deliveryMode: 'queue-pull' },
    })
    try {
      const out = await syncLagCheck.run(ctx)
      expect(out.status).toBe('warn')
      expect(out.code).toBe('traffic.sync-lag.behind')
    } finally { cleanup() }
  })

  it('excludes a paused staged queue source from pull-lag evaluation', async () => {
    const { ctx, cleanup } = seed({
      lagMs: 5 * 3_600_000,
      status: 'paused',
      sourceType: 'cloudflare',
      configJson: { deliveryMode: 'queue-pull' },
    })
    try {
      const out = await syncLagCheck.run(ctx)
      expect(out.status).toBe('skipped')
      expect(out.code).toBe('traffic.sync-lag.no-active-source')
    } finally { cleanup() }
  })

  it('catches the case the existing recent-data check reports healthy', async () => {
    // The real incident: 24h behind and discarding, with a full week of older
    // events. recent-data sums a 7-day window, so it sees data and says ok.
    const { ctx, cleanup } = seed({
      lagMs: VERCEL_MAX_SYNC_WINDOW_MS + 60 * 60_000,
      withRecentEvents: true,
    })
    try {
      const recent = await recentDataCheck.run(ctx)
      expect(recent.status).toBe('ok')
      expect(recent.code).toBe('traffic.recent-data.fresh')

      const lag = await syncLagCheck.run(ctx)
      expect(lag.status).toBe('fail')
    } finally { cleanup() }
  })
})

describe('unrecovered skips', () => {
  // An alert writes a gap's day with its year only in another year. The gaps here are in 2026, so the clock is too.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-09-01T12:00:00.000Z'))
  })
  afterEach(() => { vi.useRealTimers() })

  it('keeps failing after the watermark recovers, because a skip does not heal itself', async () => {
    // The regression this exists for: the sync that clamps past traffic also
    // advances the watermark, so one cycle later current lag looks perfectly
    // healthy while the source has a permanent hole. Reading lag alone let the
    // loss state clear itself.
    const { ctx, cleanup } = seed({
      lagMs: 5 * 60_000, // fully caught up right now
      skippedThroughAt: '2026-07-30T04:00:00.000Z',
    })
    try {
      const out = await syncLagCheck.run(ctx)
      expect(out.status).toBe('fail')
      expect(out.code).toBe('traffic.sync-lag.unrecovered-skip')
      expect(out.remediation).toMatch(/--days N/)
      const first = (out.details as { sources: { skippedThroughAt: string | null }[] }).sources[0]!
      expect(first.skippedThroughAt).toBe('2026-07-30T04:00:00.000Z')
    } finally { cleanup() }
  })

  it('tells the operator to declare a WordPress gap, naming the exact source, in plain words', async () => {
    const { ctx, sourceId, cleanup } = seed({ lagMs: 5 * 60_000, sourceType: 'wordpress', skippedThroughAt: '2026-08-20T20:39:49.403Z' })
    try {
      const out = await syncLagCheck.run(ctx)
      expect(out.code).toBe('traffic.sync-lag.unrecovered-skip')
      expect(out.remediation).toContain('canonry traffic declare-gap <project> --source <id>')
      expect(out.alert).toEqual({
        label: 'Traffic gap before Aug 20',
        line: "A stretch of traffic before Aug 20 is missing for Vercel (example.com). WordPress can't replay it.",
        next: `Record it as lost with \`cnry traffic declare-gap lagproj --source ${sourceId}\`.`,
      })
    } finally { cleanup() }
  })

  it('tells the operator to backfill a gap a provider can still replay', async () => {
    const { ctx, sourceId, cleanup } = seed({ lagMs: 5 * 60_000, skippedThroughAt: '2026-07-30T04:00:00.000Z' })
    try {
      const out = await syncLagCheck.run(ctx)
      // Missing, not lost: a provider that still retains the span can replay it.
      expect(out.alert?.line).toBe('A stretch of traffic before Jul 30 is missing for Vercel (example.com).')
      expect(out.alert?.next).toBe(`Backfill it with \`cnry traffic backfill lagproj --source ${sourceId} --days N\`.`)
    } finally { cleanup() }
  })

  it.each([
    ['wordpress', 'vercel', 'Record each WordPress gap with `cnry traffic declare-gap lagproj --source <id>`, and backfill the others with `cnry traffic backfill lagproj --source <id> --days N`.'],
    ['vercel', 'vercel', 'Backfill each with `cnry traffic backfill lagproj --source <id> --days N`.'],
    ['wordpress', 'wordpress', 'Record each as lost with `cnry traffic declare-gap lagproj --source <id>`.'],
  ])('gives a %s gap and a %s gap the command each kind needs, project included', async (first, second, next) => {
    const { ctx, cleanup } = seed({ lagMs: 5 * 60_000, sourceType: first, skippedThroughAt: '2026-08-20T20:39:49.403Z' })
    try {
      const iso = new Date().toISOString()
      ctx.db.insert(trafficSources).values({
        id: crypto.randomUUID(), projectId: ctx.project!.id, sourceType: second, displayName: 'Second (example.com)', status: 'connected',
        lastSyncedAt: new Date(Date.now() - 5 * 60_000).toISOString(), lastError: null, skippedThroughAt: '2026-08-19T00:00:00.000Z',
        configJson: {}, createdAt: iso, updatedAt: iso,
      }).run()
      const out = await syncLagCheck.run(ctx)
      expect(out.code).toBe('traffic.sync-lag.unrecovered-skip')
      expect(out.alert?.next).toBe(next)
    } finally { cleanup() }
  })

  it('returns to ok once the skip marker is cleared', async () => {
    const { ctx, cleanup } = seed({ lagMs: 5 * 60_000, skippedThroughAt: null })
    try {
      const out = await syncLagCheck.run(ctx)
      expect(out.status).toBe('ok')
    } finally { cleanup() }
  })
})

describe('never-synced siblings', () => {
  it('reports a never-synced source even when another is current', async () => {
    // A current sibling used to mask this: the warn required EVERY source to be
    // null, so a half-instrumented project reported ok.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cnry-lag-mixed-'))
    const db = createTestDatabase(path.join(tmp, 'test.db'))
    const now = new Date()
    const iso = now.toISOString()
    const projectId = crypto.randomUUID()
    db.insert(projects).values({
      id: projectId, name: 'mixedproj', displayName: 'Mixed', canonicalDomain: 'example.com',
      country: 'US', language: 'en', providers: [], createdAt: iso, updatedAt: iso,
    }).run()
    for (const [name, lastSyncedAt] of [['current', new Date(now.getTime() - 60_000).toISOString()], ['never', null]] as const) {
      db.insert(trafficSources).values({
        id: crypto.randomUUID(), projectId, sourceType: 'vercel', displayName: name,
        status: 'connected', lastSyncedAt, lastError: null, skippedThroughAt: null,
        createdAt: iso, updatedAt: iso,
      }).run()
    }
    try {
      const out = await syncLagCheck.run({ db, project: { id: projectId, name: 'mixedproj' } } as never)
      expect(out.status).toBe('warn')
      expect(out.code).toBe('traffic.sync-lag.never-synced')
      expect(out.summary).toContain('never')
    } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  })
})

describe.each([
  ['vercel', resolveVercelSyncDeadlineMs, 'CANONRY_VERCEL_SYNC_DEADLINE_MS', DEFAULT_VERCEL_SYNC_DEADLINE_MS],
  ['cloudflare queue', resolveCloudflareQueueSyncDeadlineMs, 'CANONRY_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS', DEFAULT_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS],
] as const)('%s sync deadline override', (_label, resolve, envName, defaultMs) => {
  it('is unset by default so the built-in budget applies', () => {
    expect(resolve({})).toBeUndefined()
    expect(resolve({ [envName]: '' })).toBeUndefined()
    expect(defaultMs).toBe(4 * 60_000)
  })

  it('accepts a raise, which is the whole point of the knob', () => {
    expect(resolve({ [envName]: '600000' })).toBe(600_000)
  })

  it('clamps rather than rejects, so a bad value cannot remove the bound', () => {
    expect(resolve({ [envName]: '1' })).toBe(30_000)
    expect(resolve({ [envName]: '99999999' })).toBe(15 * 60_000)
    expect(resolve({ [envName]: 'abc' })).toBeUndefined()
    expect(resolve({ [envName]: '-5' })).toBeUndefined()
  })
})
