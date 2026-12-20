import Fastify from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FACTOR_DEFINITIONS, OPTIONAL_FACTOR_DEFINITIONS, scoreFactors } from '@canonry/agent-readiness/scoring'
import { and, eq } from 'drizzle-orm'
import type { SiteCrawlAuditFactorDto, SiteCrawlGraphResponseDto } from '@canonry/canonry-contracts'
import { apiRoutes } from '@canonry/canonry-api-routes'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, runs, siteCrawlGraphLayouts, siteCrawlGraphNodes, type DatabaseClient } from '@canonry/canonry-db'
import { SITE_CRAWL_GRAPH_LAYOUT_VERSION } from '../src/site-crawl-graph-layout.js'
import {
  buildDemoSiteCrawl, DEMO_AUDIT_FACTORS, seedSiteCrawl,
  type DemoSiteCrawl, type DemoSiteCrawlInput, type DemoSiteInventory, type DemoSitePage,
} from '../src/demo/seed-site-crawl.js'
import { harborResortsInventory } from '../src/demo/site-inventories/harbor-resorts.js'
import { summitRoofingInventory } from '../src/demo/site-inventories/summit-roofing.js'
import { createDemoSeedContext } from '../src/demo/types.js'

const context = createDemoSeedContext(new Date('2026-09-09T12:00:00.000Z'))
const nowIso = context.now.toISOString()

function crawlInput(project: typeof context.simple, inventory: DemoSiteInventory): DemoSiteCrawlInput {
  const prefix = `test-${project.id}`
  return { project, prefix, root: `https://${project.domain}/`, crawlRunId: `${prefix}-crawl`, attemptId: `${prefix}-attempt`, nowIso, inventory }
}

const SITES = [
  {
    name: 'summit-roofing', input: () => crawlInput(context.simple, summitRoofingInventory()),
    pages: 205, health: { eligible: 177, hidden: 14, redirect: 6, resource: 4, failed: 4 },
    edges: 4269, templateEdges: 3188, contentEdges: 1081, findings: 5,
    orphans: ['/guides/choosing-roof-color/', '/llms.txt', '/service-areas/fox-meadow/gutters/', '/spring-roof-special/'],
  },
  {
    name: 'harbor-resorts', input: () => crawlInput(context.portfolio, harborResortsInventory()),
    pages: 604, health: { eligible: 556, hidden: 12, redirect: 12, resource: 12, failed: 12 },
    edges: 3618, templateEdges: 1512, contentEdges: 2106, findings: 12,
    orphans: [],
  },
] as const

describe('demo site crawl inventory validation', () => {
  const valid = (): { pages: DemoSitePage[]; templateLinks: string[]; links: [string, string][] } => ({
    pages: [
      { path: '/', kind: 'html', score: 80 },
      { path: '/services/', kind: 'html', score: 80 },
      { path: '/guides/', kind: 'html', score: 80 },
      { path: '/guides/page/2/', kind: 'canonicalized', canonicalTo: '/guides/', score: 70 },
      { path: '/thank-you/', kind: 'noindex', score: 60 },
      { path: '/old-services/', kind: 'redirect', redirectTo: '/services/' },
      { path: '/removed/', kind: 'broken' },
      { path: '/terms.pdf', kind: 'resource', contentType: 'application/pdf' },
      { path: '/sitemap-only/', kind: 'html', score: 70 },
    ],
    templateLinks: ['/', '/services/', '/guides/'],
    links: [['/guides/', '/guides/page/2/'], ['/services/', '/thank-you/'], ['/guides/', '/old-services/'], ['/guides/', '/removed/'], ['/services/', '/terms.pdf']],
  })
  const build = (inventory: DemoSiteInventory) => buildDemoSiteCrawl(crawlInput(context.simple, inventory))

  it('keeps the sitemap-only page even without an inbound link', () => {
    const crawl = build(valid())
    expect(crawl.pages.find(page => page.path === '/sitemap-only/')).toMatchObject({ discoverySource: 'sitemap', inboundUniqueEdges: 0 })
  })

  it.each([
    ['a duplicate path', (inventory: ReturnType<typeof valid>) => { inventory.pages.push({ path: '/services/', kind: 'html', score: 50 }) }, /lists \/services\/ more than once/],
    ['no root page', (inventory: ReturnType<typeof valid>) => { inventory.pages.shift() }, /no root page/],
    ['a link to a missing page', (inventory: ReturnType<typeof valid>) => { inventory.links.push(['/services/', '/missing/']) }, /link target \/missing\/ is not a page/],
    ['a link from a missing page', (inventory: ReturnType<typeof valid>) => { inventory.links.push(['/missing/', '/services/']) }, /link source \/missing\/ is not a page/],
    ['a menu link to a missing page', (inventory: ReturnType<typeof valid>) => { inventory.templateLinks.push('/missing/') }, /menu or footer link target \/missing\/ is not a page/],
    ['a redirect to a missing page', (inventory: ReturnType<typeof valid>) => { inventory.pages.push({ path: '/gone/', kind: 'redirect', redirectTo: '/missing/' }); inventory.links.push(['/', '/gone/']) }, /\/gone\/ redirects to \/missing\/, which is not an indexable HTML page/],
    ['a redirect to a noindex page', (inventory: ReturnType<typeof valid>) => { inventory.pages.push({ path: '/gone/', kind: 'redirect', redirectTo: '/thank-you/' }); inventory.links.push(['/', '/gone/']) }, /\/gone\/ redirects to \/thank-you\/, which is not an indexable HTML page/],
    ['a canonical to a redirect', (inventory: ReturnType<typeof valid>) => { inventory.pages.push({ path: '/guides/page/3/', kind: 'canonicalized', canonicalTo: '/old-services/', score: 60 }); inventory.links.push(['/guides/', '/guides/page/3/']) }, /\/guides\/page\/3\/ declares its canonical as \/old-services\/, which is not an indexable HTML page/],
    ['a link from a broken page', (inventory: ReturnType<typeof valid>) => { inventory.links.push(['/removed/', '/']) }, /link source \/removed\/ is not an HTML page/],
    ['a link from a PDF', (inventory: ReturnType<typeof valid>) => { inventory.links.push(['/terms.pdf', '/']) }, /link source \/terms\.pdf is not an HTML page/],
    ['a link from a redirect', (inventory: ReturnType<typeof valid>) => { inventory.links.push(['/old-services/', '/guides/']) }, /link source \/old-services\/ is not an HTML page/],
    ['a page no crawl could find', (inventory: ReturnType<typeof valid>) => { inventory.pages.push({ path: '/unlinked/', kind: 'noindex', score: 60 }) }, /\/unlinked\/ has no inbound link and is not in the sitemap/],
  ])('rejects %s', (_label, mutate, message) => {
    const inventory = valid()
    mutate(inventory)
    expect(() => build(inventory)).toThrow(message)
  })
})

describe('demo site crawls', () => {
  // Both projects share the same read-only server. Inspect the exact crawls
  // that were persisted, including their original inventories and layout inputs.
  const sites = new Map<string, { input: DemoSiteCrawlInput; crawl: DemoSiteCrawl }>()
  let db: DatabaseClient
  let app: ReturnType<typeof Fastify>

  beforeAll(async () => {
    db = createTestDatabase()
    for (const site of SITES) {
      const input = site.input()
      db.insert(projects).values({ id: input.project.id, name: input.project.name, displayName: input.project.displayName, canonicalDomain: input.project.domain, country: 'US', language: 'en', createdAt: nowIso, updatedAt: nowIso }).run()
      db.insert(runs).values({ id: input.crawlRunId, projectId: input.project.id, kind: 'site-audit', status: 'completed', trigger: 'manual', startedAt: nowIso, finishedAt: nowIso, createdAt: nowIso }).run()
      sites.set(site.name, { input, crawl: await seedSiteCrawl(db, input) })
    }
    app = Fastify()
    app.register(apiRoutes, { db, skipAuth: true, googleStateSecret: 'test-only-google-state-secret-32b' })
    await app.ready()
  }, 30_000)

  afterAll(async () => {
    try {
      await app?.close()
    } finally {
      db?.$client.close()
    }
  })

  it.each(SITES)('$name has the exact page, link, and finding counts', site => {
    const { crawl } = sites.get(site.name)!
    expect(crawl.pages).toHaveLength(site.pages)
    const health: Record<string, number> = {}
    for (const page of crawl.pages) health[page.healthState!] = (health[page.healthState!] ?? 0) + 1
    expect(health).toEqual(site.health)
    expect(crawl.edges).toHaveLength(site.edges)
    expect(crawl.edges.filter(edge => edge.isTemplate)).toHaveLength(site.templateEdges)
    expect(crawl.edges.filter(edge => !edge.isTemplate)).toHaveLength(site.contentEdges)
    expect(crawl.findings).toHaveLength(site.findings)
    expect(crawl.pages.filter(page => page.nodeKey !== '/' && page.inboundUniqueEdges === 0).map(page => page.nodeKey).sort()).toEqual(site.orphans)

    const counts = { pagesDiscovered: site.pages, pagesFetched: site.pages, pagesEligible: site.health.eligible, pagesErrored: site.health.failed, edgesDiscovered: site.edges }
    expect(crawl.attempt).toMatchObject({ state: 'completed', ...counts })
    expect(crawl.snapshot).toMatchObject({ complete: true, ...counts, findingsCount: site.findings, deadLinksFound: site.findings, deadLinkState: 'complete' })
    expect(crawl.layoutInput).toMatchObject({ totalNodes: site.pages, totalEdges: site.edges, totalTemplateEdges: site.templateEdges })
  })

  it.each(SITES)('$name records only links between known pages, from parsed HTML and with the right placement', site => {
    const { input, crawl } = sites.get(site.name)!
    const pages = new Map(crawl.pages.map(page => [page.nodeKey, page]))
    expect(pages.size).toBe(crawl.pages.length)
    const html = new Set(input.inventory.pages.filter(page => ['html', 'noindex', 'canonicalized'].includes(page.kind)).map(page => page.path))
    const invalid = crawl.edges.filter(edge =>
      !html.has(edge.sourceNodeKey) || pages.get(edge.sourceNodeKey)?.fetchState !== 'html' ||
      !pages.has(edge.targetNodeKey) || edge.relation !== 'anchor' ||
      edge.placementNavigationOccurrences! + edge.placementContentOccurrences! !== edge.occurrences ||
      (edge.isTemplate ? edge.placementContentOccurrences !== 0 : !(edge.placementContentOccurrences! > 0)),
    )
    expect(invalid.map(edge => edge.edgeKey)).toEqual([])
    const layoutKeys = new Set(crawl.layoutInput.nodes.map(node => node.nodeKey))
    expect(crawl.layoutInput.edges.filter(edge => !layoutKeys.has(edge.sourceNodeKey) || !layoutKeys.has(edge.targetNodeKey))).toEqual([])
    const eligible = new Set(crawl.pages.filter(page => page.healthState === 'eligible').map(page => page.url))
    for (const page of crawl.pages) {
      if (page.fetchState === 'redirect') expect(eligible.has(page.finalUrl!), page.nodeKey).toBe(true)
      if (page.canonicalUrl && page.canonicalUrl !== page.url) expect(eligible.has(page.canonicalUrl), page.nodeKey).toBe(true)
    }
  })

  it('sizes each Harbor property home above the pages it links to', () => {
    const { crawl } = sites.get('harbor-resorts')!
    const score = (key: string) => crawl.pages.find(page => page.nodeKey === key)!.linkScoreNormalized!
    expect(score('/')).toBe(100)
    for (const key of ['/destinations/key-west/resort/', '/destinations/coastal-maine/villas-3/']) {
      expect(score(key), key).toBeGreaterThan(50)
      expect(score(key), key).toBeGreaterThan(score(`${key}rooms/ocean-suite/`))
    }
  })

  it.each(SITES)('$name writes link importance on the 0 to 100 scale a real crawl writes', site => {
    // @canonry/agent-readiness writes `linkScore` as `value / maximum * 100` rounded
    // to two decimals, and executeSiteAudit stores it unchanged as
    // `linkScoreNormalized`. A demo on any other scale makes every reader guess.
    const { crawl } = sites.get(site.name)!
    for (const page of crawl.pages) {
      const score = page.linkScoreNormalized!
      expect(score, page.nodeKey).toBeGreaterThanOrEqual(0)
      expect(score, page.nodeKey).toBeLessThanOrEqual(100)
      expect(Number(score.toFixed(2)), page.nodeKey).toBe(score)
    }
    const scores = crawl.pages.map(page => page.linkScoreNormalized!)
    // The most linked page is the 100 every other page is measured against,
    expect(Math.max(...scores)).toBe(100)
    // an unlinked page scores exactly 0,
    for (const orphan of site.orphans) expect(crawl.pages.find(page => page.nodeKey === orphan)!.linkScoreNormalized, orphan).toBe(0)
    // and more links in never lowers a page's score.
    const byInbound = [...crawl.pages].sort((left, right) => left.inboundUniqueEdges! - right.inboundUniqueEdges!)
    for (const [index, page] of byInbound.entries()) {
      if (index > 0) expect(page.linkScoreNormalized!, page.nodeKey).toBeGreaterThanOrEqual(byInbound[index - 1]!.linkScoreNormalized!)
    }
  })

  it.each(SITES)('$name reports one dead link for every link to a failed page', site => {
    const { crawl } = sites.get(site.name)!
    const failed = crawl.pages.filter(page => page.healthState === 'failed')
    const statuses = new Map(failed.map(page => [page.nodeKey, page.httpStatus]))
    const expected = crawl.edges.filter(edge => statuses.has(edge.targetNodeKey)).map(edge => ({
      sourceNodeKey: edge.sourceNodeKey, targetNodeKey: edge.targetNodeKey, findingType: 'dead-link',
      evidence: { statusCode: statuses.get(edge.targetNodeKey), reason: 'http-error' },
    }))
    expect(new Set(expected.map(row => row.targetNodeKey))).toEqual(new Set(statuses.keys()))
    expect(crawl.findings.map(({ sourceNodeKey, targetNodeKey, findingType, evidence }) =>
      ({ sourceNodeKey, targetNodeKey, findingType, evidence }))).toEqual(expect.arrayContaining(expected))
    expect(crawl.findings).toHaveLength(expected.length)
    for (const page of failed) expect(page).toMatchObject({ fetchState: 'fetch-error', auditState: 'error', auditScore: null })
  })

  it('gives every audited page the installed factor weights, shares and weighted score', () => {
    const installed = new Map([...FACTOR_DEFINITIONS, ...OPTIONAL_FACTOR_DEFINITIONS].map(factor => [factor.id, factor]))
    const definitions = DEMO_AUDIT_FACTORS.map(({ id, name, weight }) => ({ id, name, weight }))
    expect(definitions).toEqual(definitions.map(({ id }) => installed.get(id)))
    const totalWeight = definitions.reduce((sum, factor) => sum + factor.weight, 0)
    const engine = scoreFactors(definitions.map(factor => ({
      ...factor, score: 80, applicable: true, findings: [], recommendations: [],
    })))
    const shares = new Map(engine.factors.map(factor => [factor.id, factor.sharePct]))
    expect(shares.get('structured-data')).toBe(9.1)
    expect(shares.get('ai-crawler-access')).toBe(3)
    const expected = definitions.map(factor => ({ ...factor, sharePct: shares.get(factor.id) }))
    for (const site of SITES) {
      const { input, crawl } = sites.get(site.name)!
      const audited = crawl.pages.filter(page => page.auditState === 'success')
      expect(audited.map(page => page.nodeKey).sort()).toEqual(input.inventory.pages.filter(page => 'score' in page).map(page => page.path).sort())
      for (const page of audited) {
        const factors = page.auditFields!.factors as SiteCrawlAuditFactorDto[]
        expect(factors.map(({ id, name, weight, sharePct }) => ({ id, name, weight, sharePct })), page.nodeKey).toEqual(expected)
        expect(Number(factors.reduce((sum, factor) => sum + (factor.sharePct ?? 0), 0).toFixed(6)), page.nodeKey).toBe(100)
        expect(page.auditScore, page.nodeKey).toBe(Math.round(factors.reduce((sum, factor) => sum + factor.score * factor.weight, 0) / totalWeight))
      }
    }
  })

  it.each(SITES)('$name stores a ready production layout for every page', async site => {
    const { input, crawl } = sites.get(site.name)!
    const layout = db.select().from(siteCrawlGraphLayouts).where(eq(siteCrawlGraphLayouts.projectId, input.project.id)).get()
    expect(layout).toMatchObject({ state: 'ready', layoutVersion: SITE_CRAWL_GRAPH_LAYOUT_VERSION, totalNodes: site.pages, totalEdges: site.edges, totalTemplateEdges: site.templateEdges, nodeCount: site.pages, edgeCount: site.edges })
    const nodes = db.select().from(siteCrawlGraphNodes).where(and(eq(siteCrawlGraphNodes.projectId, input.project.id), eq(siteCrawlGraphNodes.runId, input.crawlRunId))).all()
    expect(nodes).toHaveLength(site.pages)
    expect(nodes.every(node => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(true)

    const graph: SiteCrawlGraphResponseDto = (await app.inject(`/api/v1/projects/${site.name}/technical-aeo/graph?linkKind=all`)).json()
    expect(graph).toMatchObject({ totalNodes: site.pages, totalEdges: site.edges, totalTemplateEdges: site.templateEdges, sampled: false, layout: { state: 'ready' } })
    expect(graph.nodes).toHaveLength(site.pages)
    expect(new Map(graph.nodes.map(node => [node.nodeKey, node.linkScoreNormalized])))
      .toEqual(new Map(crawl.pages.map(page => [page.nodeKey, page.linkScoreNormalized])))
    const deadLinks = (await app.inject(`/api/v1/projects/${site.name}/technical-aeo/dead-links`)).json()
    expect(deadLinks).toMatchObject({ state: 'complete', total: site.findings, found: site.findings })
  })

  it('serves the standard business map with complete page evidence and a path to a sub-service', async () => {
    const base = '/api/v1/projects/summit-roofing/technical-aeo'
    const detail = await app.inject(`${base}/crawl/pages/audit?nodeKey=${encodeURIComponent('/services/roof-repair/leak-repair/')}`)
    expect(detail.statusCode, detail.body.slice(0, 200)).toBe(200)
    expect(detail.json()).toMatchObject({ state: 'ready', evidenceState: 'complete' })
    const route = await app.inject(`${base}/path?toNodeKey=${encodeURIComponent('/services/roof-repair/leak-repair/')}`)
    expect(route.statusCode, route.body.slice(0, 200)).toBe(200)
    expect(route.json().state).toBe('found')
  })
})
