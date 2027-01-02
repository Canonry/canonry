import crypto from 'node:crypto'
import { sql } from 'drizzle-orm'
import { expect, onTestFinished, test } from 'vitest'
import { TEMPLATE_LINK_MIN_FETCHED_PAGES } from '@canonry/canonry-contracts'
import {
  createClient,
  migrate,
  MIGRATION_VERSIONS,
  projects,
  runs,
  siteCrawlAttempts,
  siteCrawlEdges,
  siteCrawlGraphEdges,
  siteCrawlGraphLayouts,
  siteCrawlGraphNodes,
  siteCrawlPages,
  siteCrawlSnapshots,
} from '../src/index.js'

// v131 classifies each stored scan's links as nav/header/footer chrome or
// content. Everything it needs is already persisted (anchors, node keys, and
// the attempt's fetched-page count), so an existing install gains the filter
// without re-crawling. It deliberately does NOT rewrite published layout
// coordinates, and the layout row records that.

const NAV_TARGETS = ['services', 'pricing', 'about'] as const

function freshDb() {
  const db = createClient(':memory:')
  onTestFinished(() => db.$client.close())
  migrate(db)
  return db
}

/** A crawl as it looked before v131: links stored, nothing classified. */
function seedLegacyCrawl(db: ReturnType<typeof createClient>, pageCount: number) {
  const projectId = crypto.randomUUID()
  const runId = crypto.randomUUID()
  const attemptId = crypto.randomUUID()
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: projectId, name: `p-${projectId.slice(0, 8)}`, displayName: 'p',
    canonicalDomain: 'example.com', country: 'US', language: 'en', createdAt: now, updatedAt: now,
  }).run()
  db.insert(runs).values({
    id: runId, projectId, kind: 'site-audit', status: 'completed', trigger: 'manual', createdAt: now,
  }).run()
  db.insert(siteCrawlAttempts).values({
    id: attemptId, projectId, runId, attemptNumber: 1, state: 'completed',
    pagesFetched: pageCount, createdAt: now, updatedAt: now,
  }).run()
  db.insert(siteCrawlSnapshots).values({
    id: crypto.randomUUID(), projectId, runId, attemptId,
    rootUrl: 'https://example.com/', complete: true, detailsAvailable: true,
    pagesFetched: pageCount, createdAt: now, updatedAt: now,
  }).run()

  const sources = Array.from({ length: pageCount }, (_, index) => `page-${String(index).padStart(2, '0')}`)
  const nodeKeys = [...sources, ...NAV_TARGETS, ...sources.map((source) => `guide-${source}`)]
  db.insert(siteCrawlPages).values(nodeKeys.map((nodeKey) => ({
    id: crypto.randomUUID(), projectId, runId, attemptId, nodeKey,
    url: `https://example.com/${nodeKey}`, path: `/${nodeKey}`, parentPath: '/',
    discoverySource: 'link', fetchState: 'html', indexabilityState: 'indexable',
    healthState: 'eligible', auditState: 'complete', inventoryEligible: true, depth: 1,
    createdAt: now, updatedAt: now,
  }))).run()

  const edges = []
  for (const source of sources) {
    for (const target of NAV_TARGETS) {
      edges.push({
        id: crypto.randomUUID(), projectId, runId, attemptId,
        edgeKey: `nav:${source}->${target}`,
        sourceNodeKey: source, sourceUrl: `https://example.com/${source}`,
        targetNodeKey: target, targetUrl: `https://example.com/${target}`,
        relation: 'anchor', internal: true, followable: true,
        occurrences: 1, followableOccurrences: 1, nofollowOccurrences: 0,
        anchors: [target], createdAt: now, updatedAt: now,
      })
    }
    edges.push({
      id: crypto.randomUUID(), projectId, runId, attemptId,
      edgeKey: `body:${source}->guide`,
      sourceNodeKey: source, sourceUrl: `https://example.com/${source}`,
      targetNodeKey: `guide-${source}`, targetUrl: `https://example.com/guide-${source}`,
      relation: 'anchor', internal: true, followable: true,
      occurrences: 1, followableOccurrences: 1, nofollowOccurrences: 0,
      anchors: [`read the ${source} guide`], createdAt: now, updatedAt: now,
    })
  }
  db.insert(siteCrawlEdges).values(edges).run()

  // A published layout from before the split: coordinates exist, and it must
  // stay marked as NOT having excluded template links.
  db.insert(siteCrawlGraphLayouts).values({
    id: crypto.randomUUID(), projectId, runId, attemptId, state: 'ready',
    layoutVersion: 'site-health-fa2-v2-deadbeef',
    totalNodes: nodeKeys.length, totalEdges: edges.length,
    nodeCount: nodeKeys.length, edgeCount: edges.length,
    createdAt: now, updatedAt: now,
  }).run()
  db.insert(siteCrawlGraphNodes).values(nodeKeys.map((nodeKey, sampleRank) => ({
    id: crypto.randomUUID(), projectId, runId, attemptId, nodeKey, sampleRank,
    x: sampleRank / 100, y: 0, createdAt: now,
  }))).run()
  db.insert(siteCrawlGraphEdges).values(edges.map((edge, sampleRank) => ({
    id: crypto.randomUUID(), projectId, runId, attemptId, edgeKey: edge.edgeKey, sampleRank,
    sourceNodeKey: edge.sourceNodeKey, targetNodeKey: edge.targetNodeKey,
    followable: true, occurrences: 1, createdAt: now,
  }))).run()

  // Exactly the pre-v131 state: the columns exist but were never written.
  db.run(sql`UPDATE site_crawl_edges SET is_template = NULL, template_ratio = NULL`)
  db.run(sql`UPDATE site_crawl_graph_edges SET is_template = 0`)
  db.run(sql`UPDATE site_crawl_snapshots SET template_detection = NULL`)
  return { projectId, runId, attemptId, edgeCount: edges.length, navEdgeCount: sources.length * NAV_TARGETS.length }
}

test('v131 classifies the stored crawl and v133 recovers mixed editorial links in both tables', () => {
  const db = freshDb()
  const seeded = seedLegacyCrawl(db, 20)

  const before = db.all(sql`SELECT count(*) AS n FROM site_crawl_edges WHERE is_template IS NULL`) as Array<{ n: number }>
  expect(before[0]!.n).toBe(seeded.edgeCount)

  db.$client.exec('DELETE FROM _migrations WHERE version >= 131')
  migrate(db, MIGRATION_VERSIONS.filter(m => m.version <= 131))

  const rows = db.select().from(siteCrawlEdges).all()
  expect(rows.every((row) => row.isTemplate !== null)).toBe(true)
  expect(rows.filter((row) => row.isTemplate)).toHaveLength(seeded.navEdgeCount)
  expect(rows.filter((row) => row.isTemplate).every((row) => row.edgeKey.startsWith('nav:'))).toBe(true)
  expect(rows.filter((row) => row.edgeKey.startsWith('body:')).every((row) => row.isTemplate === false)).toBe(true)

  const snapshot = db.select().from(siteCrawlSnapshots).get()
  expect(snapshot?.templateDetection).toBe('applied')

  // The bounded map sample carries the same decision, so a map read never
  // joins the full link table to learn it.
  const graphEdges = db.select().from(siteCrawlGraphEdges).all()
  expect(graphEdges.filter((row) => row.isTemplate)).toHaveLength(seeded.navEdgeCount)

  const layout = db.select().from(siteCrawlGraphLayouts).get()
  expect(layout?.totalTemplateEdges).toBe(seeded.navEdgeCount)
  // Positions were computed with the nav mesh in, and this migration does not
  // rewrite them. Saying so is what stops the map claiming otherwise.
  expect(layout?.templateLinksExcluded).toBe(false)

  // v133 must reverse a previous nav classification when a page also
  // links to the same target from prose. The graph starts with a true flag.
  const mixedKey = 'nav:page-00->services'
  expect(graphEdges.find(row => row.edgeKey === mixedKey)?.isTemplate).toBe(true)
  db.run(sql`
    UPDATE site_crawl_edges
    SET anchors = ${JSON.stringify(['services', 'why our roof crews book out'])}
    WHERE edge_key = ${mixedKey}
  `)
  migrate(db, MIGRATION_VERSIONS.filter(m => m.version <= 133))
  const decisions = (links: typeof rows) => links.map(row => [row.edgeKey, row.isTemplate, row.templateRatio]).sort()
  const expected = rows.map(row => row.edgeKey === mixedKey ? { ...row, isTemplate: false, templateRatio: 0.05 } : row)
  expect(decisions(db.select().from(siteCrawlEdges).all())).toEqual(decisions(expected))
  expect(db.select().from(siteCrawlGraphEdges).where(sql`edge_key = ${mixedKey}`).get()?.isTemplate).toBe(false)
  expect(db.select().from(siteCrawlGraphLayouts).get()?.totalTemplateEdges).toBe(seeded.navEdgeCount - 1)
})

test('records why a small scan could not be classified instead of marking nothing silently', () => {
  const db = freshDb()
  seedLegacyCrawl(db, TEMPLATE_LINK_MIN_FETCHED_PAGES - 1)

  db.$client.exec('DELETE FROM _migrations WHERE version >= 133')
  migrate(db, MIGRATION_VERSIONS.filter(m => m.version <= 133))

  const rows = db.select().from(siteCrawlEdges).all()
  expect(rows.length).toBeGreaterThan(0)
  expect(rows.every((row) => row.isTemplate === false)).toBe(true)
  expect(rows.every((row) => row.templateRatio === null)).toBe(true)
  expect(db.select().from(siteCrawlSnapshots).get()?.templateDetection).toBe('unavailable-too-few-pages')
  expect(db.select().from(siteCrawlGraphLayouts).get()?.totalTemplateEdges).toBe(0)
})
