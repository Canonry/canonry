import { test, expect, vi } from 'vitest'
import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import { createSchemaFixture } from '../../db/test/fixture.js'
import { claimSearchSite } from '@canonry/canonry-api-routes'
import { gscIssueNotifyState, gscUrlInspections, notifications, projects, runs } from '@canonry/canonry-db'
import type { GscRichResultIssue, SearchConsoleIssueWebhookPayload } from '@canonry/canonry-contracts'
import { Notifier } from '../src/notifier.js'

const EVENT = 'search-console.issue.new'
const site = 'https://harborline.example.com'
const problem = (message: string, severity: GscRichResultIssue['severity'] = 'WARNING'): GscRichResultIssue => ({ richResultType: 'FAQ', message, severity, itemCount: 1, itemNames: [] })
const DATE = problem('Bad date')
const PRICE = problem('Missing price', 'ERROR')

function harness(events: string[] = [EVENT]) {
  const db = createSchemaFixture()
  const projectId = crypto.randomUUID()
  const createdAt = '2026-10-01T00:00:00.000Z'
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-11-01T06:00:00.000Z') })
  db.insert(projects).values({
    id: projectId, name: 'harborline', displayName: 'Harborline', canonicalDomain: 'harborline.example.com',
    country: 'US', language: 'en', providers: [], createdAt, updatedAt: createdAt,
  }).run()
  const subscribe = (list: string[], enabled = true) => db.insert(notifications).values({
    id: crypto.randomUUID(), projectId, channel: 'webhook', config: { url: 'https://hooks.example/gsc', events: list }, enabled, createdAt, updatedAt: createdAt,
  } as never).run()
  subscribe(events)
  const notifier = new Notifier(db, 'https://canonry.test')
  const sent: SearchConsoleIssueWebhookPayload[] = []
  const accept = { value: true }
  const slow: { until?: Promise<void> } = {}
  vi.spyOn(notifier as never, 'sendWebhook').mockImplementation(async (...args: unknown[]) => {
    sent.push(args[1] as SearchConsoleIssueWebhookPayload)
    await slow.until
    return accept.value
  })
  /** Save inspections a day after the last ones. A page is crawled at that moment unless `crawl` says otherwise; null does not say. */
  const save = (pages: Record<string, GscRichResultIssue[] | null>, opts: { runId?: string; crawl?: string } = {}) => {
    vi.setSystemTime(Date.now() + 86_400_000)
    const at = new Date().toISOString()
    const crawlTime = opts.crawl ?? at
    for (const [path, richResultIssues] of Object.entries(pages)) {
      db.insert(gscUrlInspections).values({
        id: crypto.randomUUID(), projectId, syncRunId: opts.runId ?? null, url: path.startsWith('http') ? path : site + path,
        crawlTime, richResultIssues, inspectedAt: at, createdAt: at,
      }).run()
    }
  }
  /** One sitemap sweep, then the alert step. Returns the problems sent, as `message: new pages`. */
  const sweep = async (pages: Record<string, GscRichResultIssue[] | null>, opts: { status?: string; crawl?: string; kind?: string } = {}) => {
    const runId = crypto.randomUUID()
    db.insert(runs).values({ id: runId, projectId, kind: opts.kind ?? 'inspect-sitemap', status: opts.status ?? 'completed', trigger: 'scheduled', createdAt, finishedAt: createdAt } as never).run()
    save(pages, { runId, crawl: opts.crawl })
    const before = sent.length
    const result = await notifier.onSitemapInspected(runId, projectId)
    expect(result).toBe(sent.length > before && accept.value ? EVENT : null)
    return sent.slice(before).flatMap(payload => payload.issues.map(issue => `${issue.message}: ${issue.newPages}`))
  }
  const state = () => db.select().from(gscIssueNotifyState).where(eq(gscIssueNotifyState.projectId, projectId)).get()
  const claim = (property: string) => claimSearchSite(db, 'google', { id: projectId, canonicalDomain: 'harborline.example.com' }, property)
  return { save, sweep, sent, accept, slow, subscribe, state, claim }
}

test('the first sweep is silent, then each problem is sent once per page, worst first', async () => {
  const h = harness()
  expect(await h.sweep({ '/a': [DATE], '/b': [] })).toEqual([])
  // Recording the site of rows that had none is no move. Another site's first sweep is silent again.
  h.claim(`${site}/`)
  expect(h.state()).toBeDefined()
  h.claim('https://new.harborline.example.com/')
  expect(await h.sweep({ 'https://new.harborline.example.com/a': [DATE] })).toEqual([])
  h.claim(`${site}/`)
  expect(await h.sweep({ '/a': [DATE], '/b': [] })).toEqual([])
  expect(await h.sweep({ '/a': [DATE], '/b': [DATE, PRICE], '/new': [DATE] })).toEqual(['Missing price: 1', 'Bad date: 2'])
  expect(h.sent).toEqual([{
    source: 'canonry', event: EVENT, project: { name: 'harborline', canonicalDomain: 'harborline.example.com' },
    run: { id: h.state()!.runId, status: 'completed', finishedAt: '2026-10-01T00:00:00.000Z' },
    issues: [
      { key: expect.stringMatching(/^[0-9a-f]{16}$/), richResultType: 'FAQ', message: 'Missing price', severity: 'ERROR', affectedPages: 1, newPages: 1, examples: [`${site}/b`] },
      { key: expect.stringMatching(/^[0-9a-f]{16}$/), richResultType: 'FAQ', message: 'Bad date', severity: 'WARNING', affectedPages: 3, newPages: 2, examples: [`${site}/b`, `${site}/new`] },
    ],
    dashboardUrl: 'https://canonry.test/projects/harborline/search-console',
  }])
  // At most five examples, however many pages are new.
  expect(await h.sweep(Object.fromEntries(['/1', '/2', '/3', '/4', '/5', '/6'].map(path => [path, [DATE]])))).toEqual(['Bad date: 6'])
  expect(h.sent[1]!.issues[0]!.examples).toHaveLength(5)
  // An http address is the same page, not a new one.
  expect(await h.sweep({ [`${site.replace('https', 'http')}/b`]: [DATE, PRICE] }, { status: 'partial' })).toEqual([])
})

test('a page inspected before the baseline is silent on its first readable answer; one first seen later is not', async () => {
  const h = harness()
  h.save({ '/old': null, '/older': null })
  await h.sweep({ '/a': [], '/unread': null })
  // A single inspection sends nothing, and does not use up the page's silent baseline.
  h.save({ '/old': [DATE] })
  expect(await h.sweep({ '/old': [DATE], '/unread': [DATE], '/later': null })).toEqual([])
  expect(await h.sweep({ '/old': [DATE, PRICE], '/later': [DATE] })).toEqual(['Missing price: 1', 'Bad date: 1'])
  // The first sweep failed on this page and saved nothing, but Google crawled it before that sweep.
  expect(await h.sweep({ '/failed': [DATE] }, { crawl: '2026-10-20T00:00:00Z' })).toEqual([])
  // Every page with the problem counts, this silent one included.
  expect(await h.sweep({ '/older': [DATE], '/later': [DATE], '/newest': [DATE] })).toEqual(['Bad date: 1'])
  expect(h.sent.at(-1)!.issues[0]).toMatchObject({ affectedPages: 3, newPages: 1 })
})

test('an unknown answer neither sends nor clears; only a newer crawl clears, and then a return is sent', async () => {
  const h = harness()
  await h.sweep({ '/a': [DATE] }, { crawl: '2026-11-01T00:00:00Z' })
  const before = h.state()!.pages
  expect(await h.sweep({ '/a': null })).toEqual([])
  expect(h.state()!.pages).toEqual(before)
  // The same crawl without the problem is no evidence that the page was fixed.
  await h.sweep({ '/a': [] }, { crawl: '2026-11-01T00:00:00Z' })
  expect(await h.sweep({ '/a': [DATE] }, { crawl: '2026-11-01T00:00:00Z' })).toEqual([])
  await h.sweep({ '/a': [] }, { crawl: '2026-11-05T00:00:00Z' })
  // An answer about a crawl before the fix is old news.
  expect(await h.sweep({ '/a': [DATE] }, { crawl: '2026-11-01T00:00:00Z' })).toEqual([])
  expect(await h.sweep({ '/a': [DATE] }, { crawl: '2026-11-08T00:00:00Z' })).toEqual(['Bad date: 1'])
  expect(await h.sweep({ '/a': [DATE] })).toEqual([])
  // Its https answer does not say, so a clean http one proves nothing.
  await h.sweep({ '/a': null, [`${site.replace('https', 'http')}/a`]: [] })
  expect(await h.sweep({ '/a': [DATE] })).toEqual([])
})

test('a sweep that ends during a slow delivery waits, so nothing is sent twice or forgotten', async () => {
  const h = harness()
  await h.sweep({ '/a': [] })
  const delivery = Promise.withResolvers<void>()
  h.slow.until = delivery.promise
  const runs = [h.sweep({ '/a': [DATE] }), h.sweep({ '/a': [DATE] }), h.sweep({ '/a': [] })]
  await vi.waitFor(() => expect(h.sent).toHaveLength(1))
  delivery.resolve()
  await Promise.allSettled(runs)
  expect(h.sent).toHaveLength(1)
  // The last of them saw the fix, so a return is news.
  expect(await h.sweep({ '/a': [DATE] })).toEqual(['Bad date: 1'])
})

test('a refused alert is owed after the next sweep that still finds the problem', async () => {
  const h = harness()
  await h.sweep({ '/a': [], '/b': [] })
  h.accept.value = false
  expect(await h.sweep({ '/a': [DATE], '/b': [DATE] })).toEqual(['Bad date: 2'])
  expect(h.state()!.notifiedAt).toBeNull()
  h.accept.value = true
  expect(await h.sweep({ '/a': [DATE], '/b': [] })).toEqual(['Bad date: 1'])
  expect(h.state()!.notifiedAt).not.toBeNull()
  expect(await h.sweep({ '/a': [DATE], '/b': [] })).toEqual([])
})

test('only webhooks that list the event receive it, and a new one hears only what appears next', async () => {
  const h = harness(['run.completed', 'site-health.issue.new'])
  await h.sweep({ '/a': [] })
  expect(await h.sweep({ '/a': [DATE] })).toEqual([])
  h.subscribe([EVENT], false)
  expect(await h.sweep({ '/a': [DATE], '/b': [DATE] })).toEqual([])
  h.subscribe([EVENT])
  expect(await h.sweep({ '/a': [DATE] })).toEqual([])
  expect(await h.sweep({ '/a': [DATE, PRICE] })).toEqual(['Missing price: 1'])
})

test('a failed sweep, another run kind or a sweep with no readable answer sets no baseline', async () => {
  const h = harness()
  await h.sweep({ '/a': [DATE] }, { status: 'failed' })
  await h.sweep({ '/a': [DATE] }, { kind: 'gsc-sync' })
  await h.sweep({ '/a': null })
  expect(h.state()).toBeUndefined()
})
