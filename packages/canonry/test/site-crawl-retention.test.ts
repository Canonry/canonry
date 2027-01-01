import { count, eq, sql } from 'drizzle-orm'
import { expect, test } from 'vitest'
import { projects, runs, siteCrawlAttempts, siteCrawlEdges, siteCrawlGraphLayouts, siteCrawlGraphNodes, siteCrawlPages, siteCrawlSnapshots } from '@canonry/canonry-db'
import { createSchemaFixture } from '../../db/test/fixture.js'
import { removeOldCrawlLinks } from '../src/site-crawl-retention.js'

test('keeps links for the newest five scans, the newest two finished ones and the default one, and every page', async () => {
  const db = createSchemaFixture()
  // Scan 0 is the oldest. Only scans 1, 2 and 3 finished.
  const seed = (projectId: string, scans: number, edgesPerScan: number) => {
    db.insert(projects).values({ id: projectId, name: projectId, displayName: projectId, canonicalDomain: 'example.com', country: 'US', language: 'en', createdAt: '2026-01-01', updatedAt: '2026-01-01' }).run()
    for (let scan = 0; scan < scans; scan++) {
      const runId = `${projectId}-${scan}`
      const at = `2026-01-${String(scan + 1).padStart(2, '0')}T00:00:00.000Z`
      const scope = { projectId, runId, attemptId: runId }
      const times = { createdAt: at, updatedAt: at }
      const complete = scan >= 1 && scan <= 3
      db.insert(runs).values({ id: runId, projectId, kind: 'site-audit', status: complete ? 'completed' : 'partial', trigger: 'manual', createdAt: at }).run()
      db.insert(siteCrawlAttempts).values({ id: runId, projectId, runId, attemptNumber: 1, state: 'completed', ...times }).run()
      db.insert(siteCrawlSnapshots).values({ id: runId, ...scope, rootUrl: 'https://example.com/', complete, detailsAvailable: true, ...times }).run()
      db.insert(siteCrawlPages).values({ id: runId, ...scope, nodeKey: 'home', url: 'https://example.com/', path: '/', parentPath: '/', discoverySource: 'link', fetchState: 'html', indexabilityState: 'indexable', auditState: 'complete', inboundUniqueEdges: 9, ...times }).run()
      const edges = Array.from({ length: edgesPerScan }, (_, index) => ({
        id: `${runId}-${index}`, ...scope, edgeKey: String(index), sourceNodeKey: 'home', sourceUrl: 'https://example.com/',
        targetNodeKey: 'home', targetUrl: 'https://example.com/', relation: 'anchor', internal: true, ...times,
      }))
      for (let start = 0; start < edges.length; start += 500) db.insert(siteCrawlEdges).values(edges.slice(start, start + 500)).run()
      db.insert(siteCrawlGraphLayouts).values({ id: runId, ...scope, layoutVersion: 'v1', state: 'ready', ...times }).run()
      db.insert(siteCrawlGraphNodes).values({ id: runId, layoutId: runId, ...scope, nodeKey: 'home', sampleRank: 0, x: 0, y: 0, createdAt: at }).run()
    }
  }
  seed('p', 9, 501)
  seed('other', 7, 1)
  // On the newest day the scan with the most pages is the default one, here the oldest of six.
  seed('same-day', 7, 1)
  db.update(siteCrawlSnapshots).set({ createdAt: sql`'2026-02-01T00:00:0' || substr(${siteCrawlSnapshots.runId}, -1)`, complete: false, pagesFetched: sql`10 - substr(${siteCrawlSnapshots.runId}, -1)` }).where(eq(siteCrawlSnapshots.projectId, 'same-day')).run()
  const withLinks = (projectId: string) => db.select({ runId: siteCrawlEdges.runId, n: count() }).from(siteCrawlEdges)
    .where(eq(siteCrawlEdges.projectId, projectId)).groupBy(siteCrawlEdges.runId).all()

  expect(await removeOldCrawlLinks(db, 'p')).toBe(2 * 501)

  const kept = ['p-2', 'p-3', 'p-4', 'p-5', 'p-6', 'p-7', 'p-8']
  expect(withLinks('p')).toEqual(kept.map(runId => ({ runId, n: 501 })))
  expect(db.select().from(siteCrawlGraphNodes).where(eq(siteCrawlGraphNodes.projectId, 'p')).all().map(row => row.runId).sort()).toEqual(kept)
  // The layout row holds the scan's link total.
  expect(db.select().from(siteCrawlGraphLayouts).where(eq(siteCrawlGraphLayouts.projectId, 'p')).all()).toHaveLength(9)
  const marked = db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.projectId, 'p')).all().filter(scan => scan.linksRemovedAt)
  expect(marked.map(scan => scan.runId).sort()).toEqual(['p-0', 'p-1'])
  // Pages keep their link counts.
  expect(db.select().from(siteCrawlPages).where(eq(siteCrawlPages.projectId, 'p')).all().map(page => page.inboundUniqueEdges)).toEqual(Array(9).fill(9))
  expect(withLinks('other')).toHaveLength(7)
  await removeOldCrawlLinks(db, 'same-day')
  expect(withLinks('same-day').map(row => row.runId)).toEqual(['same-day-0', 'same-day-2', 'same-day-3', 'same-day-4', 'same-day-5', 'same-day-6'])

  // Another run changes nothing, and finishes a cleanup that stopped halfway.
  expect(await removeOldCrawlLinks(db, 'p')).toBe(0)
  const [edge] = db.select().from(siteCrawlEdges).where(eq(siteCrawlEdges.runId, 'p-2')).limit(1).all()
  db.insert(siteCrawlEdges).values({ ...edge!, id: 'left', edgeKey: 'left', runId: 'p-0', attemptId: 'p-0' }).run()
  expect(await removeOldCrawlLinks(db, 'p')).toBe(1)
})
