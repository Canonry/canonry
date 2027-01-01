import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitForDispatch } from './helpers/wait-for-dispatch.js'
import { captureTelemetryEvents } from './helpers/capture-telemetry.js'
import { eq } from 'drizzle-orm'
import { queries, seoBudgets, seoJobs, seoProfiles, seoTasks } from '@canonry/canonry-db'
import type { SeoMarketRanking, SeoTask } from '@canonry/canonry-contracts'
import type { SeoInstallConfig } from '@canonry/canonry-config'
import { SeoRuntime } from '../src/seo-runtime.js'
import { createSeoHarness, seoProfileFixture } from '../../api-routes/test/seo-fixture.js'

const trackEvent = captureTelemetryEvents()
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(close => close())); vi.unstubAllGlobals(); vi.useRealTimers() })
async function setup(dailyLimit = 1_000_000, read?: (config: SeoInstallConfig) => SeoInstallConfig, fingerprint?: () => string, captureRouteOutcomes = false) {
  const config: SeoInstallConfig = { enabled: true, fundingMode: 'hosted', policy: { maxRunCostMicros: 100_000, accountDailyLimitMicros: 1_000_000, accountMonthlyLimitMicros: 1_000_000, projectMonthlyLimitMicros: 1_000_000 }, connections: { primary: { provider: 'dataforseo', label: 'SEO data', enabled: true, login: 'operator@example.com', password: 'test-secret' } } }
  config.policy.accountDailyLimitMicros = dailyLimit
  const h = createSeoHarness({
    getSeoRuntime: () => runtime.getRuntime(),
    onSeoRunRequested: () => runtime.wake(),
    ...(captureRouteOutcomes ? { onOutcome: event => trackEvent(event.event, event.properties, event.errorCode ? { errorCode: event.errorCode } : undefined) } : {}),
  })
  const runtime = new SeoRuntime(h.db, () => ({ seo: read ? read(config) : config }), fingerprint)
  cleanups.push(async () => { await runtime.stop(); await h.close() })
  const base = '/api/v1/projects/alpha/seo'
  const saved = await h.app.inject({ method: 'PUT', url: `${base}/profiles/main`, payload: seoProfileFixture })
  expect(saved.statusCode, saved.body).toBe(200)
  const intent = (await h.app.inject({ method: 'POST', url: `${base}/refresh-intents`, payload: { profileId: 'main' } })).json()
  const accepted = await h.app.inject({ method: 'POST', url: `${base}/sync`, payload: { quoteToken: intent.token, idempotencyKey: 'runtime-one' } })
  expect(accepted.statusCode, accepted.body).toBe(202)
  return { ...h, runtime, config, id: accepted.json().id as string, base }
}
const success = () => Response.json({ status_code: 20000, tasks: [{ id: 'remote-1', status_code: 20000, cost: 0.01212, result: [{ location_code: 2840, language_code: 'en', items: [{ keyword: 'solar installer', keyword_info: { search_volume: 0, cpc: null }, keyword_properties: { keyword_difficulty: 25 } }] }] }] })

describe('durable SEO runtime with the real upstream adapter', () => {
  it('reuses unchanged configuration and pauses accepted work across a failed reload until repair', async () => {
    let revision = 'original'
    let unreadable = false
    const read = vi.fn((config: SeoInstallConfig) => {
      if (unreadable) throw new SyntaxError('Configuration is temporarily unreadable')
      return structuredClone(config)
    })
    const fetch = vi.fn().mockImplementation(success); vi.stubGlobal('fetch', fetch)
    const h = await setup(1_000_000, read, () => revision)
    await h.app.inject({ url: `${h.base}/context` })
    await h.app.inject({ url: `${h.base}/status` })
    const unchangedReads = read.mock.calls.length
    revision = 'being-edited'; unreadable = true
    h.runtime.start()
    expect((await h.app.inject({ url: `${h.base}/context` })).json().available).toBe(false)
    await h.runtime.stop()
    expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, h.id)).get()?.status).toBe('queued')
    expect(fetch).not.toHaveBeenCalled()
    expect(unchangedReads).toBe(1)
    unreadable = false; revision = 'repaired'
    h.runtime.start()
    await waitForDispatch(() => expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, h.id)).get()?.status).toBe('completed'))
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('emits one cancelled outcome when a queued job is cancelled while another job is in flight', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const fetch = vi.fn(async () => {
      if (fetch.mock.calls.length === 1) await gate
      return success()
    })
    vi.stubGlobal('fetch', fetch)
    const h = await setup(1_000_000, undefined, undefined, true)
    const intent = (await h.app.inject({ method: 'POST', url: `${h.base}/refresh-intents`, payload: { profileId: 'main' } })).json()
    const queued = await h.app.inject({ method: 'POST', url: `${h.base}/sync`, payload: { quoteToken: intent.token, idempotencyKey: 'runtime-two' } })
    expect(queued.statusCode, queued.body).toBe(202)
    const secondId = queued.json().id as string

    h.runtime.start()
    await waitForDispatch(() => expect(fetch).toHaveBeenCalledTimes(1))
    expect((await h.app.inject({ method: 'POST', url: `${h.base}/runs/${secondId}/cancel` })).statusCode).toBe(200)
    release()
    await waitForDispatch(() => expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, h.id)).get()?.status).toBe('completed'))
    await h.runtime.stop()

    const seoOutcomes = trackEvent.mock.calls
      .filter(([event, props]) => event === 'feature.completed' && (props as { feature?: string }).feature === 'seo')
      .map(([, props]) => (props as { status?: string }).status)
    expect(seoOutcomes.sort()).toEqual(['cancelled', 'succeeded'])
  })

  it('retains the exact successful response across storage failure and shutdown without another paid call', async () => {
    const fetch = vi.fn().mockImplementation(success); vi.stubGlobal('fetch', fetch)
    const h = await setup()
    h.db.$client.exec("CREATE TRIGGER refuse_seo_receipt BEFORE UPDATE OF actual_micros ON seo_tasks BEGIN SELECT RAISE(FAIL, 'Storage temporarily unavailable'); END")
    h.runtime.start()
    await waitForDispatch(() => expect(fetch).toHaveBeenCalledTimes(1))
    await h.runtime.stop()
    expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, h.id)).get()?.status).toBe('running')
    expect(h.db.select().from(seoBudgets).all()).toEqual([])
    h.db.$client.exec('DROP TRIGGER refuse_seo_receipt')
    h.runtime.start()
    await waitForDispatch(() => expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, h.id)).get()?.status).toBe('completed'))
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(h.db.select().from(seoTasks).get()).toMatchObject({ actualMicros: 12120, receipts: [{ remoteTaskId: 'remote-1', statusCode: 20000, costMicros: 12120 }], results: { keywordMetrics: [{ keyword: 'solar installer', searchVolume: 0, keywordDifficulty: 25 }] } })
    expect(h.db.select().from(seoBudgets).all().map(row => [row.reservedMicros, row.spentMicros])).toEqual([[0, 12120], [0, 12120], [0, 12120]])
  })

  it('settles an explicit free request refusal without spending or stopping the next refresh', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ status_code: 40200, cost: 0, tasks: [] })).mockImplementation(success)
    vi.stubGlobal('fetch', fetch)
    const h = await setup(); h.runtime.start()
    await waitForDispatch(() => expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, h.id)).get()?.status).toBe('failed'))
    expect(h.db.select().from(seoBudgets).all().map(row => row.spentMicros)).toEqual([0, 0, 0])
    const intent = (await h.app.inject({ method: 'POST', url: `${h.base}/refresh-intents`, payload: { profileId: 'main' } })).json()
    const next = await h.app.inject({ method: 'POST', url: `${h.base}/sync`, payload: { quoteToken: intent.token, idempotencyKey: 'after-free-refusal' } })
    expect(next.statusCode).toBe(202)
    await waitForDispatch(() => expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, next.json().id)).get()?.status).toBe('completed'))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('bounds shutdown even when a transport ignores abort, counting the unknown charge as the rest of the refresh limit', async () => {
    let signal: AbortSignal | undefined
    const fetch = vi.fn((_url: string, options?: RequestInit) => { signal = options?.signal ?? undefined; return new Promise<Response>(() => {}) })
    vi.stubGlobal('fetch', fetch)
    const h = await setup(); h.runtime.start()
    await waitForDispatch(() => expect(fetch).toHaveBeenCalledTimes(1))
    await h.runtime.stop()
    expect(signal?.aborted).toBe(true)
    expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, h.id)).get()?.status).toBe('failed')
    expect(h.db.select().from(seoBudgets).all().map(row => row.spentMicros)).toEqual([100_000, 100_000, 100_000])
    h.runtime.start(); await h.runtime.stop()
    expect(fetch).toHaveBeenCalledTimes(1)
  }, 2000)

  it('dispatches only after start, stores provider evidence, and settles each receipt once', async () => {
    const fetch = vi.fn().mockImplementation(success); vi.stubGlobal('fetch', fetch)
    const h = await setup()
    expect(fetch).not.toHaveBeenCalled()
    h.runtime.start()
    await waitForDispatch(() => expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, h.id)).get()?.status).toBe('completed'))
    h.runtime.wake()
    await waitForDispatch(() => expect(fetch).toHaveBeenCalledTimes(1))
    const rows = (await h.app.inject({ url: `${h.base}/keyword-metrics?profileId=main` })).json()
    expect(rows.items[0]).toMatchObject({ keyword: 'solar installer', searchVolume: 0, cpcUsd: null, keywordDifficulty: 25 })
    expect(h.db.select().from(seoBudgets).all().map(row => [row.reservedMicros, row.spentMicros])).toEqual([[0, 12120], [0, 12120], [0, 12120]])
    expect(trackEvent.mock.calls.filter(([event, props]) => event === 'feature.completed' && (props as { feature?: string }).feature === 'seo')).toEqual([
      ['feature.completed', expect.objectContaining({
        feature: 'seo', operation: 'sync', status: 'succeeded', trigger: 'manual', counts: { targets: 1, costMicros: 12120 },
      }), undefined],
    ])
  })

  it('spends a refresh queued yesterday from today’s budget and dispatches later projects without blocking', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-21T12:00:00.000Z'))
    const fetch = vi.fn().mockImplementation(success); vi.stubGlobal('fetch', fetch)
    const h = await setup(12120)
    vi.setSystemTime(new Date('2026-10-22T12:00:00.000Z'))
    h.config.policy.accountDailyLimitMicros = 50_000
    const account = h.runtime.getRuntime()!.connections[0]!.adapter.accountKey
    // Stored prior work has already consumed today's capacity, independently of the queued job.
    h.db.insert(seoBudgets).values({ scope: `account-day:${account}`, period: '2026-10-22', spentMicros: 12120 }).run()
    h.db.insert(seoBudgets).values({ scope: `account-month:${account}`, period: '2026-10', spentMicros: 12120 }).run()
    const beta = '/api/v1/projects/beta/seo'
    expect((await h.app.inject({ method: 'PUT', url: `${beta}/profiles/main`, payload: seoProfileFixture })).statusCode).toBe(200)
    const intent = (await h.app.inject({ method: 'POST', url: `${beta}/refresh-intents`, payload: { profileId: 'main' } })).json()
    const accepted = await h.app.inject({ method: 'POST', url: `${beta}/sync`, payload: { quoteToken: intent.token, idempotencyKey: 'today-second-project' } })
    expect(accepted.statusCode, accepted.body).toBe(202)
    h.runtime.start()
    await waitForDispatch(() => expect(h.db.select().from(seoJobs).all().map(row => row.status)).toEqual(['completed', 'completed']))
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(h.db.select().from(seoBudgets).where(eq(seoBudgets.scope, `account-day:${account}`)).all().map(row => [row.period, row.reservedMicros, row.spentMicros])).toEqual([['2026-10-22', 0, 36360]])
    expect(h.db.select().from(seoBudgets).where(eq(seoBudgets.scope, `account-month:${account}`)).get()).toMatchObject({ reservedMicros: 0, spentMicros: 36360 })
    expect(h.db.select().from(seoBudgets).where(eq(seoBudgets.scope, 'project-month:alpha')).get()).toMatchObject({ reservedMicros: 0, spentMicros: 12120 })
    expect(h.db.select().from(seoBudgets).where(eq(seoBudgets.scope, 'project-month:beta')).get()).toMatchObject({ reservedMicros: 0, spentMicros: 12120 })
  })

  it.each(['ceiling', 'daily', 'monthly', 'project', 'request', 'account'] as const)('never dispatches work when the accepted %s no longer applies', async changed => {
    const fetch = vi.fn().mockImplementation(success); vi.stubGlobal('fetch', fetch)
    const h = await setup()
    // Another refresh spent 100 since this one was accepted.
    const account = h.runtime.getRuntime()!.connections[0]!.adapter.accountKey
    const today = new Date().toISOString()
    for (const [scope, period] of [[`account-day:${account}`, today.slice(0, 10)], [`account-month:${account}`, today.slice(0, 7)], ['project-month:alpha', today.slice(0, 7)]] as const) h.db.insert(seoBudgets).values({ scope, period, spentMicros: 100 }).run()
    if (changed === 'ceiling') h.config.policy.maxRunCostMicros = 0
    else if (changed === 'daily') h.config.policy.accountDailyLimitMicros = 100
    else if (changed === 'monthly') h.config.policy.accountMonthlyLimitMicros = 100
    else if (changed === 'project') h.config.policy.projectMonthlyLimitMicros = 100
    else if (changed === 'account') h.config.connections.primary!.login = 'different-account@example.com'
    else {
      // A request saved by an earlier version that this one would not send.
      const task = h.db.select().from(seoTasks).get()!
      h.db.update(seoTasks).set({ request: { ...task.request, keywords: [] } }).run()
    }
    // A limit that stopped everything is a failed refresh, never one a person cancelled.
    const status = changed === 'request' || changed === 'account' ? 'cancelled' : 'failed'
    h.runtime.start()
    await waitForDispatch(() => expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, h.id)).get()?.status).toBe(status))
    await waitForDispatch(() => expect(trackEvent.mock.calls.filter(([event, props]) => event === 'feature.completed' && (props as { feature?: string }).feature === 'seo')).toHaveLength(1))
    expect(fetch).not.toHaveBeenCalled()
    expect(h.db.select().from(seoBudgets).all().map(row => row.spentMicros)).toEqual([100, 100, 100])
    const expectedReason = changed === 'request'
      ? 'VALIDATION'
      : changed === 'account'
        ? 'NOT_CONNECTED'
        : 'QUOTA_EXCEEDED'
    expect(trackEvent.mock.calls.filter(([event, props]) => event === 'feature.completed' && (props as { feature?: string }).feature === 'seo')).toEqual([
      ['feature.completed', expect.objectContaining({
        feature: 'seo', operation: 'sync', status, reasonCode: expectedReason,
      }), expect.objectContaining({ errorCode: expectedReason })],
    ])
  })

  it('reports a budget-stopped partial refresh with the quota reason, never user cancellation', async () => {
    const gapSuccess = () => Response.json({ status_code: 20000, tasks: [{ id: 'remote-1', status_code: 20000, cost: 0.01212, result: [{ target1: 'beta.com', target2: 'alpha.com', location_code: 2840, language_code: 'en', items: [] }] }] })
    const fetch = vi.fn(async () => {
      // Lower the daily budget after the first paid search succeeds.
      h.config.policy.accountDailyLimitMicros = 1
      return gapSuccess()
    })
    vi.stubGlobal('fetch', fetch)
    const h = await setup()
    const twoTasks = {
      ...seoProfileFixture,
      capabilities: ['keyword-gaps'],
      targets: [{ kind: 'domain' as const, value: 'alpha.com', includeSubdomains: true }],
      competitors: [{ kind: 'domain' as const, value: 'beta.com', includeSubdomains: true }],
      keywords: [],
    }
    expect((await h.app.inject({ method: 'PUT', url: `${h.base}/profiles/main`, payload: twoTasks })).statusCode).toBe(200)
    const intent = (await h.app.inject({ method: 'POST', url: `${h.base}/refresh-intents`, payload: { profileId: 'main' } })).json()
    // The setup helper already queued one single-task refresh; queue a two-task one and run only it.
    const second = await h.app.inject({ method: 'POST', url: `${h.base}/sync`, payload: { quoteToken: intent.token, idempotencyKey: 'partial-budget' } })
    expect(second.statusCode, second.body).toBe(202)
    const partialId = second.json().id as string
    // Cancel the setup job so the partial job runs first.
    expect((await h.app.inject({ method: 'POST', url: `${h.base}/runs/${h.id}/cancel` })).statusCode).toBe(200)
    h.runtime.start()
    await waitForDispatch(() => expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, partialId)).get()?.status).toBe('partial'))
    await waitForDispatch(() => expect(trackEvent.mock.calls.filter(([event, props]) => event === 'feature.completed' && (props as { feature?: string }).feature === 'seo' && (props as { status?: string }).status === 'partial')).toHaveLength(1))
    const partial = trackEvent.mock.calls.filter(([event, props]) => event === 'feature.completed' && (props as { feature?: string }).feature === 'seo' && (props as { status?: string }).status === 'partial')[0]![1]
    expect(partial).toMatchObject({ feature: 'seo', operation: 'sync', status: 'partial', reasonCode: 'QUOTA_EXCEEDED' })
    expect(partial).not.toMatchObject({ reasonCode: 'CANCELLED_BY_USER' })
  })

  it('records a large charge as reported and pauses nobody, and the limit it reached stops the next refresh', async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ status_code: 20000, tasks: [{ id: 'large', status_code: 20000, cost: 0.5, result: [{ location_code: 2840, language_code: 'en', items: [{ keyword: 'solar installer' }] }] }] })))
    vi.stubGlobal('fetch', fetch)
    const h = await setup(); h.runtime.start()
    const again = async (key: string) => {
      const intent = (await h.app.inject({ method: 'POST', url: `${h.base}/refresh-intents`, payload: { profileId: 'main' } })).json()
      return h.app.inject({ method: 'POST', url: `${h.base}/sync`, payload: { quoteToken: intent.token, idempotencyKey: key } })
    }
    const finished = (id: string) => waitForDispatch(() => expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, id)).get()?.status).toBe('completed'))
    await finished(h.id)
    expect(h.db.select().from(seoBudgets).all().map(row => row.spentMicros)).toEqual([500_000, 500_000, 500_000])
    const second = await again('after-large')
    expect(second.statusCode, second.body).toBe(202)
    await finished(second.json().id)
    const refused = await again('past-limit')
    expect(refused.json().error.details).toMatchObject({ reason: 'seo-budget-exhausted', limit: 'account-day' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('counts a lost answer once through repeated wakeups, never sends it again, and lets the next refresh run', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('socket disconnected')).mockImplementation(success); vi.stubGlobal('fetch', fetch)
    const h = await setup(); h.runtime.start()
    await waitForDispatch(() => expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, h.id)).get()?.status).toBe('failed'))
    h.runtime.wake(); h.runtime.wake()
    await h.runtime.stop()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(h.db.select().from(seoBudgets).all().map(row => row.spentMicros)).toEqual([100_000, 100_000, 100_000])
    h.runtime.start()
    const intent = (await h.app.inject({ method: 'POST', url: `${h.base}/refresh-intents`, payload: { profileId: 'main' } })).json()
    const next = await h.app.inject({ method: 'POST', url: `${h.base}/sync`, payload: { quoteToken: intent.token, idempotencyKey: 'after-lost' } })
    expect(next.statusCode, next.body).toBe(202)
    await waitForDispatch(() => expect(h.db.select().from(seoJobs).where(eq(seoJobs.id, next.json().id)).get()?.status).toBe('completed'))
  })
})

// A Google results page for one search, and what comes back when Google itself errors on it (status 40101).
const ranked = (keyword: string) => Response.json({ status_code: 20000, cost: 0.004, tasks: [{ id: `serp-${keyword}`, status_code: 20000, cost: 0.004, result: [{
  keyword, type: 'organic', se_domain: 'google.com', location_code: 2840, language_code: 'en', datetime: '2026-10-25 17:10:11 +00:00', item_types: ['organic'],
  se_results_count: 1000, pages_count: 1, items_count: 1, items: [{ type: 'organic', rank_group: 3, rank_absolute: 3, domain: 'www.alpha.com', url: 'https://www.alpha.com/solar' }],
}] }] })
const googleError = (keyword: string, cost = 0) => Response.json({ status_code: 20000, cost, tasks: [{ id: `serp-${keyword}`, status_code: 40101, cost, result: null }] })

describe('market-rankings retries with the real upstream adapter', () => {
  /** A market-rankings refresh of two tracked queries at depth 10, answered by `answer`. */
  async function rankingRefresh(answer: (keyword: string, attempt: number) => Response, policy: Partial<SeoInstallConfig['policy']> = {}) {
    const config: SeoInstallConfig = { enabled: true, fundingMode: 'hosted', policy: { maxRunCostMicros: 100_000, accountDailyLimitMicros: 1_000_000, accountMonthlyLimitMicros: 1_000_000, projectMonthlyLimitMicros: 1_000_000, ...policy }, connections: { primary: { provider: 'dataforseo', label: 'SEO data', enabled: true, login: 'operator@example.com', password: 'test-secret' } } }
    const attempts = new Map<string, number>()
    const searched = (init?: RequestInit) => (JSON.parse(String(init?.body)) as Array<{ keyword: string }>)[0]!.keyword
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      const keyword = searched(init)
      const attempt = (attempts.get(keyword) ?? 0) + 1
      attempts.set(keyword, attempt)
      return answer(keyword, attempt)
    })
    vi.stubGlobal('fetch', fetch)
    const h = createSeoHarness({ getSeoRuntime: () => runtime.getRuntime(), onSeoRunRequested: () => runtime.wake() })
    const runtime = new SeoRuntime(h.db, () => ({ seo: config }))
    cleanups.push(async () => { await runtime.stop(); await h.close() })
    const now = new Date().toISOString()
    h.db.insert(queries).values([{ id: 'q1', projectId: 'alpha', query: 'solar installer', createdAt: now }, { id: 'q2', projectId: 'alpha', query: 'home battery', createdAt: now }]).run()
    const base = '/api/v1/projects/alpha/seo'
    const saved = await h.app.inject({ method: 'PUT', url: `${base}/profiles/markets`, payload: {
      ...seoProfileFixture, name: 'Market rankings', capabilities: ['market-rankings'], keywords: [], targets: [{ kind: 'domain', value: 'alpha.com', includeSubdomains: true }],
      scope: { kind: 'project' }, rankings: { locations: [], depth: 10, device: 'mobile', searchText: 'query' },
    } })
    expect(saved.statusCode, saved.body).toBe(200)
    const intent = (await h.app.inject({ method: 'POST', url: `${base}/refresh-intents`, payload: { profileId: 'markets' } })).json()
    const accepted = await h.app.inject({ method: 'POST', url: `${base}/sync`, payload: { quoteToken: intent.token, idempotencyKey: 'rankings' } })
    expect(accepted.statusCode, accepted.body).toBe(202)
    const id = accepted.json().id as string
    return {
      ...h, runtime, fetch, id,
      searched: () => fetch.mock.calls.map(([, init]) => searched(init)),
      status: () => h.db.select().from(seoJobs).where(eq(seoJobs.id, id)).get()?.status,
      holds: () => h.db.select().from(seoBudgets).all().map(row => [row.reservedMicros, row.spentMicros]),
      detail: async () => (await h.app.inject({ url: `${base}/runs/${id}` })).json(),
      listed: async () => (await h.app.inject({ url: `${base}/runs?profileId=markets` })).json().runs[0],
      rows: async () => (await h.app.inject({ url: `${base}/market-rankings?profileId=markets` })).json().items as SeoMarketRanking[],
    }
  }
  const byText = (tasks: SeoTask[]) => tasks.map(task => [task.searchText, task.status, task.retried]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))

  it('sends a search Google errored on once more after every first attempt, and the retry decides its row', async () => {
    const h = await rankingRefresh((keyword, attempt) => keyword === 'home battery' && attempt === 1 ? googleError(keyword) : ranked(keyword))
    h.runtime.start()
    await waitForDispatch(() => expect(h.status()).toBe('completed'), { timeout: 5000 })
    expect(h.searched()).toHaveLength(3)
    expect(h.searched().slice(0, 2).sort()).toEqual(['home battery', 'solar installer'])
    expect(h.searched()[2]).toBe('home battery')
    // The search reads once, as its retry ended.
    const detail = await h.detail()
    expect(detail).toMatchObject({ status: 'completed', taskCount: 2, completedTasks: 2, failedTasks: 0 })
    expect(byText(detail.tasks)).toEqual([['home battery', 'completed', true], ['solar installer', 'completed', false]])
    expect(await h.listed()).toMatchObject({ taskCount: 2, completedTasks: 2, failedTasks: 0 })
    expect((await h.rows()).map(row => [row.searchText, row.searchStatus, row.rankOrganic])).toEqual([['home battery', 'completed', 3], ['solar installer', 'completed', 3]])
    // The error was free; each page that came back cost 4,000.
    expect(h.holds()).toEqual([[0, 8000], [0, 8000], [0, 8000]])
  })

  it('retries a search only once', async () => {
    const h = await rankingRefresh(keyword => keyword === 'home battery' ? googleError(keyword) : ranked(keyword))
    h.runtime.start()
    await waitForDispatch(() => expect(h.status()).toBe('partial'), { timeout: 5000 })
    expect(h.searched().filter(keyword => keyword === 'home battery')).toHaveLength(2)
    const detail = await h.detail()
    expect(detail).toMatchObject({ status: 'partial', taskCount: 2, completedTasks: 1, failedTasks: 1 })
    expect(byText(detail.tasks)).toEqual([['home battery', 'failed', true], ['solar installer', 'completed', false]])
    expect((await h.rows()).map(row => [row.searchText, row.searchStatus])).toEqual([['home battery', 'failed'], ['solar installer', 'completed']])
    expect(h.holds()).toEqual([[0, 4000], [0, 4000], [0, 4000]])
  })

  it('does not retry past the host spending limits', async () => {
    // A charged error brings spending to the 8,000 daily limit, so the retry is not sent.
    const h = await rankingRefresh(keyword => keyword === 'home battery' ? googleError(keyword, 0.004) : ranked(keyword), { accountDailyLimitMicros: 8000 })
    h.runtime.start()
    await waitForDispatch(() => expect(h.status()).toBe('partial'), { timeout: 5000 })
    expect(h.fetch).toHaveBeenCalledTimes(2)
    expect(h.db.select().from(seoTasks).all().filter(task => task.status !== 'cancelled')).toHaveLength(2)
    expect(h.holds()).toEqual([[0, 8000], [0, 8000], [0, 8000]])
  })
})

describe('cloro SEO connection', () => {
  it('offers a cloro connection for market rankings only', async () => {
    const config: SeoInstallConfig = { enabled: true, fundingMode: 'hosted', policy: { maxRunCostMicros: 100_000, accountDailyLimitMicros: 1_000_000, accountMonthlyLimitMicros: 1_000_000, projectMonthlyLimitMicros: 1_000_000 }, connections: { rankings: { provider: 'cloro', label: 'Search rankings', enabled: true, apiKey: 'test-secret', creditMicros: 800 } } }
    const h = createSeoHarness({ getSeoRuntime: () => runtime.getRuntime(), onSeoRunRequested: () => runtime.wake() })
    const runtime = new SeoRuntime(h.db, () => ({ seo: config }))
    cleanups.push(async () => { await runtime.stop(); await h.close() })
    const context = (await h.app.inject({ url: '/api/v1/projects/alpha/seo/context' })).json()
    expect(context.connections).toEqual([{ id: 'rankings', label: 'Search rankings', maxRankingDepth: 30, provider: 'cloro', capabilities: ['market-rankings'] }])
    // A profile for another dataset is refused before any paid call.
    const refused = await h.app.inject({ method: 'PUT', url: '/api/v1/projects/alpha/seo/profiles/main', payload: { ...seoProfileFixture, connectionId: 'rankings' } })
    expect(refused.statusCode).toBe(400)
    expect(refused.json().error.message).toMatch(/does not support every requested capability/)
  })

  it('refuses a depth past result 30 when a cloro profile is saved or quoted', async () => {
    const config: SeoInstallConfig = { enabled: true, fundingMode: 'hosted', policy: { maxRunCostMicros: 100_000, accountDailyLimitMicros: 1_000_000, accountMonthlyLimitMicros: 1_000_000, projectMonthlyLimitMicros: 1_000_000 }, connections: { rankings: { provider: 'cloro', label: 'Search rankings', enabled: true, apiKey: 'test-secret', creditMicros: 800 } } }
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const h = createSeoHarness({ getSeoRuntime: () => runtime.getRuntime(), onSeoRunRequested: () => runtime.wake() })
    const runtime = new SeoRuntime(h.db, () => ({ seo: config }))
    cleanups.push(async () => { await runtime.stop(); await h.close() })
    h.db.insert(queries).values({ id: 'q1', projectId: 'alpha', query: 'solar installer', createdAt: new Date().toISOString() }).run()
    const base = '/api/v1/projects/alpha/seo'
    const profile = (depth: number) => ({
      ...seoProfileFixture, connectionId: 'rankings', name: 'Market rankings', capabilities: ['market-rankings'], keywords: [], targets: [{ kind: 'domain', value: 'alpha.com', includeSubdomains: true }],
      scope: { kind: 'project' }, rankings: { locations: [], depth, device: 'desktop', searchText: 'query' },
    })
    const refusal = { code: 'VALIDATION_ERROR', message: 'cloro checks Google results up to position 30 only. Set a result depth of 10, 20 or 30 for this connection.' }
    const deep = await h.app.inject({ method: 'PUT', url: `${base}/profiles/markets`, payload: profile(50) })
    expect([deep.statusCode, deep.json().error]).toEqual([400, refusal])
    const saved = await h.app.inject({ method: 'PUT', url: `${base}/profiles/markets`, payload: profile(30) })
    expect(saved.statusCode, saved.body).toBe(200)
    const quote = () => h.app.inject({ method: 'POST', url: `${base}/refresh-intents`, payload: { profileId: 'markets' } })
    expect((await quote()).statusCode).toBe(200)
    // A depth-50 profile saved before the limit is refused when it is quoted.
    const stored = h.db.select().from(seoProfiles).where(eq(seoProfiles.id, 'markets')).get()!
    h.db.update(seoProfiles).set({ input: { ...stored.input, rankings: { ...stored.input.rankings!, depth: 50 } } }).where(eq(seoProfiles.id, 'markets')).run()
    const quoted = await quote()
    expect([quoted.statusCode, quoted.json().error]).toEqual([400, refusal])
    expect(fetch).not.toHaveBeenCalled()
  })

  /** A market-rankings refresh of two tracked queries at depth 10 through a cloro connection (3 credits at 800 microUSD a search). */
  async function cloroRefresh(fetch: (url: string, init?: RequestInit) => Promise<Response>) {
    const config: SeoInstallConfig = { enabled: true, fundingMode: 'hosted', policy: { maxRunCostMicros: 100_000, accountDailyLimitMicros: 1_000_000, accountMonthlyLimitMicros: 1_000_000, projectMonthlyLimitMicros: 1_000_000 }, connections: { rankings: { provider: 'cloro', label: 'Search rankings', enabled: true, apiKey: 'test-secret', creditMicros: 800 } } }
    vi.stubGlobal('fetch', fetch)
    const h = createSeoHarness({ getSeoRuntime: () => runtime.getRuntime(), onSeoRunRequested: () => runtime.wake() })
    const runtime = new SeoRuntime(h.db, () => ({ seo: config }))
    cleanups.push(async () => { await runtime.stop(); await h.close() })
    const now = new Date().toISOString()
    h.db.insert(queries).values([{ id: 'q1', projectId: 'alpha', query: 'solar installer', createdAt: now }, { id: 'q2', projectId: 'alpha', query: 'home battery', createdAt: now }]).run()
    const base = '/api/v1/projects/alpha/seo'
    const saved = await h.app.inject({ method: 'PUT', url: `${base}/profiles/markets`, payload: {
      ...seoProfileFixture, connectionId: 'rankings', name: 'Market rankings', capabilities: ['market-rankings'], keywords: [], targets: [{ kind: 'domain', value: 'alpha.com', includeSubdomains: true }],
      scope: { kind: 'project' }, rankings: { locations: [], depth: 10, device: 'desktop', searchText: 'query' },
    } })
    expect(saved.statusCode, saved.body).toBe(200)
    const intent = (await h.app.inject({ method: 'POST', url: `${base}/refresh-intents`, payload: { profileId: 'markets' } })).json()
    const accepted = await h.app.inject({ method: 'POST', url: `${base}/sync`, payload: { quoteToken: intent.token, idempotencyKey: 'cloro-rankings' } })
    expect(accepted.statusCode, accepted.body).toBe(202)
    const id = accepted.json().id as string
    return {
      ...h, runtime,
      status: () => h.db.select().from(seoJobs).where(eq(seoJobs.id, id)).get()?.status,
      holds: () => h.db.select().from(seoBudgets).all().map(row => [row.reservedMicros, row.spentMicros]),
      rows: async () => (await h.app.inject({ url: `${base}/market-rankings?profileId=markets` })).json().items as SeoMarketRanking[],
    }
  }
  /** A cloro answer that ranks alpha.com at 4 for "solar installer" and at 7 for any other query, after other sites, charged 5 credits. */
  const cloroAnswer = (init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { query: string }
    const rank = body.query === 'solar installer' ? 4 : 7
    const organicResults = Array.from({ length: rank }, (_, index) => index + 1 === rank
      ? { position: rank, link: 'https://www.alpha.com/solar', displayedLink: 'https://www.alpha.com' }
      : { position: index + 1, link: `https://www.listing-${index + 1}.com/solar`, displayedLink: `https://www.listing-${index + 1}.com` })
    return Response.json({ success: true, result: { organicResults } }, { headers: { 'X-Credits-Charged': '3', 'X-Request-ID': `request-${body.query}` } })
  }

  it('refreshes market rankings through cloro and spends the credits it reports', async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => cloroAnswer(init))
    const h = await cloroRefresh(fetch)
    h.runtime.start()
    await vi.waitFor(() => expect(h.status()).toBe('completed'), { timeout: 5000 })
    // The project-wide market searches the profile's country code (2840) as the United States.
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>).map(body => [body.query, body.country, body.location]).sort())
      .toEqual([['home battery', 'US', undefined], ['solar installer', 'US', undefined]])
    // cloro gives the organic position only, so the absolute rank stays empty.
    expect((await h.rows()).map(row => [row.searchText, row.searchStatus, row.rankOrganic, row.rankAbsolute, row.depth, row.provenance?.provider]))
      .toEqual([['home battery', 'completed', 7, null, 10, 'cloro'], ['solar installer', 'completed', 4, null, 10, 'cloro']])
    // Each search spent 3 credits at 800 microUSD.
    expect(h.holds()).toEqual([[0, 4800], [0, 4800], [0, 4800]])
  })

  it('settles a search with a 0.1-credit redirect lookup and runs the next search', async () => {
    let searches = 0
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/goto')) return Response.json({ url: 'https://forum.example.org/thread/1' }, { headers: { 'X-Credits-Charged': '0.1', 'X-Request-ID': 'goto-1' } })
      const answer = await cloroAnswer(init).json() as { success: true; result: { organicResults: Record<string, unknown>[] } }
      // In the first search, result 1 shows no address, so only a redirect lookup names its site.
      if (++searches === 1) answer.result.organicResults[0] = { position: 1, link: null, displayedLink: '', redirectLink: 'https://www.google.com/goto?url=CAES' }
      return Response.json(answer, { headers: { 'X-Credits-Charged': '3', 'X-Request-ID': `request-${searches}` } })
    })
    const h = await cloroRefresh(fetch)
    h.runtime.start()
    await vi.waitFor(() => expect(h.status()).toBe('completed'), { timeout: 5000 })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://api.cloro.dev/v1/monitor/google', 'https://api.cloro.dev/v1/monitor/google/goto', 'https://api.cloro.dev/v1/monitor/google'])
    expect((await h.rows()).map(row => [row.searchText, row.searchStatus, row.rankOrganic])).toEqual([['home battery', 'completed', 7], ['solar installer', 'completed', 4]])
    // Two searches at 5 credits and one lookup at 0.1 credits, at 800 microUSD a credit: 4,000 + 4,000 + 80.
    expect(h.holds()).toEqual([[0, 4880], [0, 4880], [0, 4880]])
  })

  it('waits for a cloro search that ends after 90 seconds, saves its result and charge once, and runs the next search', async () => {
    let finish = () => {}
    const fetch = vi.fn((_url: string, init?: RequestInit) => fetch.mock.calls.length === 1
      // The first search answers only when the test releases it; the second answers at once.
      ? new Promise<Response>(resolve => { finish = () => resolve(cloroAnswer(init)) })
      : Promise.resolve(cloroAnswer(init)))
    const h = await cloroRefresh(fetch)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    h.runtime.start()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    // Past the 90 seconds other providers get: the search is still running, not aborted.
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fetch.mock.calls[0]![1]?.signal?.aborted).toBe(false)
    expect([h.status(), fetch.mock.calls.length]).toEqual(['running', 1])
    finish()
    vi.useRealTimers()
    await vi.waitFor(() => expect(h.status()).toBe('completed'), { timeout: 5000 })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect((await h.rows()).map(row => [row.searchText, row.searchStatus, row.rankOrganic])).toEqual([['home battery', 'completed', 7], ['solar installer', 'completed', 4]])
    expect(h.holds()).toEqual([[0, 4800], [0, 4800], [0, 4800]])
  })
})
