import { isDeepStrictEqual } from 'node:util'
import type { FastifyInstance } from 'fastify'
import {
  notFound, validationError,
  type WebflowInventoryUrlRow, type WebflowItemDetailDto, type WebflowPageDetailDto,
  type WebflowPublicHtmlDto, type WebflowSeoPageDto, type WebflowSeoPageQuery, type WebflowSeoSection,
} from '@canonry/canonry-contracts'
import { webflowRevision, webflowWindow } from './webflow-evidence.js'
import type { WebflowReadService } from './webflow-read-service.js'
import { readWebflowPublicHtml } from './webflow-seo-html.js'
import { webflowCrawlEvidence } from './webflow-seo-crawl.js'

const publicSections = ['metadata', 'content', 'links', 'images', 'schema'] as const
type Db = FastifyInstance['db']
type Detail = { page: WebflowPageDetailDto; item?: never } | { page?: never; item: WebflowItemDetailDto }

async function resolveTarget(service: WebflowReadService, query: WebflowSeoPageQuery): Promise<Detail> {
  const host = query.url ? new URL(query.url).hostname : query.host
  const scope = { host, localeId: query.localeId }
  const inventory = await service.readInventory({ ...scope, section: 'urls', url: query.url, id: query.id, limit: 2 })
  const matches = inventory.rows.filter((entry): entry is WebflowInventoryUrlRow => 'kind' in entry)
  if (matches.length > 1) throw validationError('Select one Webflow identity and locale for this URL.')
  const target = matches.at(0)
  if (target) {
    const selected = { host, localeId: target.localeId ?? query.localeId }
    if (target.kind === 'cms' && target.collectionId) {
      return { item: await service.readItem(target.id, { ...selected, collection: target.collectionId, source: 'both' }) }
    }
    return { page: await service.readPage(target.id, { ...selected, limit: 10000, include: 'components' }) }
  }
  if (query.id) {
    const pages = await service.readPages({ ...scope, id: query.id, limit: 2 })
    if (pages.total > 1) throw validationError('Select one page locale.')
    if (pages.rows[0]) return { page: await service.readPage(pages.rows[0].id, { ...scope, limit: 10000, include: 'components' }) }
    const items = await service.readItems({ ...scope, source: 'staged', id: query.id, limit: 2 })
    if (items.total > 1) throw validationError('Select one CMS identity and locale.')
    if (items.rows[0]) return { item: await service.readItem(items.rows[0].id, { ...scope, collection: items.rows[0].collectionId, source: 'both' }) }
  }
  throw notFound('Webflow SEO target', 'selected resource')
}

function differences(item?: WebflowItemDetailDto) {
  if (!item?.live || !item.staged) return []
  const { live, staged } = item
  return Object.keys(staged.fieldData).sort().flatMap(field => {
    if (!Object.hasOwn(live.fieldData, field) || isDeepStrictEqual(staged.fieldData[field], live.fieldData[field])) return []
    return [{
      field,
      stagedEvidenceId: webflowRevision([staged.identity, 'staged', field, staged.fieldData[field]]),
      liveEvidenceId: webflowRevision([live.identity, 'live', field, live.fieldData[field]]),
    }]
  })
}

function brokenCanonicals(db: Db, projectId: string, html: WebflowPublicHtmlDto | null) {
  const issues: WebflowSeoPageDto['canonicalIssues'] = []
  for (const row of html?.metadata ?? []) {
    if (row.kind !== 'canonical' || !row.resolvedUrl) continue
    const target = webflowCrawlEvidence(db, projectId, row.resolvedUrl)
    if (target?.httpStatus && target.httpStatus >= 400) issues.push({
      code: 'broken-canonical-target', target: row.resolvedUrl, source: 'agent-readiness', evidenceId: row.id,
      httpStatus: target.httpStatus, runId: target.runId, observedAt: target.observedAt,
    })
  }
  return issues
}

/** One continuation advances each requested section by the same window, preserving repeated occurrences. */
export async function readWebflowSeoPage(
  db: Db, projectId: string, service: WebflowReadService, query: WebflowSeoPageQuery,
): Promise<WebflowSeoPageDto> {
  const { page, item } = await resolveTarget(service, query)
  const record = page?.page ?? item?.live ?? item?.staged
  if (!record) throw notFound('Webflow source', 'selected resource')
  const meta = page ?? item
  const url = page?.page.url ?? item?.live?.url ?? null
  if (query.url && new URL(query.url).href !== url) throw validationError('The Webflow URL changed. Select the current inventory row.')
  const include = new Set(query.include?.split(',') ?? [])
  const wantsPublic = include.has('public') || publicSections.some(section => include.has(section))
  const html = wantsPublic && url ? await readWebflowPublicHtml({ url, allowedHosts: [new URL(url).hostname] }) : null
  const crawl = url ? webflowCrawlEvidence(db, projectId, url) : null
  const canonicalIssues = brokenCanonicals(db, projectId, html)
  const { observedAt: _publicObservedAt, ...publicRevision } = html?.transport ?? {}
  const revision = webflowRevision([record.identity, meta.revision, page?.page, page?.components, item?.staged,
    item?.live, item?.collection, publicRevision, html?.metadata, crawl, canonicalIssues])
  const selected = (section: WebflowSeoSection) => include.has(section) || include.has('public') && section !== 'source' && section !== 'crawl'
  const lengths = {
    source: page ? page.nodes.length : 1,
    metadata: html?.metadata.length ?? 0, links: html?.links.length ?? 0, images: html?.images.length ?? 0,
    content: Math.max(html?.headings.length ?? 0, html?.content.length ?? 0), schema: html?.schema.length ?? 0,
    crawl: crawl ? 1 : 0,
  }
  const names = Object.keys(lengths) as (keyof typeof lengths)[]
  const total = Math.max(0, ...names.filter(selected).map(name => lengths[name]))
  const { cursor, limit = 25, ...selection } = query
  const window = webflowWindow(Array.from({ length: total }, (_, i) => i), [projectId, meta.siteId, selection], revision, cursor, limit)
  const start = window.rows[0] ?? 0
  const end = start + limit
  const sections = names.map(section => ({
    section, total: lengths[section], returned: selected(section) ? Math.max(0, Math.min(lengths[section], end) - start) : 0,
    truncated: selected(section) && lengths[section] > end,
  }))
  const slice = <T>(section: WebflowSeoSection, rows: T[]) => selected(section) ? rows.slice(start, end) : []
  const nodes = slice('source', page?.nodes ?? [])
  const ids = new Set(nodes.map(node => node.id))
  const source = !selected('source') || start >= lengths.source && start > 0 ? null : {
    page: page ? { ...page, nodes, components: page.components?.filter(c => ids.has(c.instancePath[0]!)) ?? null,
      nextCursor: null, truncated: page.truncated || end < page.nodes.length } : null,
    staged: item?.staged ?? null, live: item?.live ?? null, collection: item?.collection ?? null,
    stagedState: item?.stagedState ?? 'unrequested' as const, liveState: item?.liveState ?? 'unrequested' as const,
    differences: differences(item),
  }
  return {
    projectName: meta.projectName, siteId: meta.siteId, resourceId: record.id, identity: record.identity,
    kind: page ? 'page' : 'cms', localeId: meta.localeId, cmsLocaleId: meta.cmsLocaleId, url, observedAt: meta.observedAt,
    revision, warnings: meta.warnings, coverage: meta.coverage === 'unavailable' ? 'unavailable'
      : meta.coverage === 'partial' || wantsPublic && html?.transport.coverage !== 'complete' ? 'partial' : 'complete',
    editorTitle: page?.page.seo.title ?? page?.page.title ?? item?.staged?.name ?? null,
    liveTitle: item?.live?.name ?? null, publicTitle: html?.metadata.find(m => m.kind === 'title')?.value ?? null,
    crawl, canonicalIssues, findings: html?.findings ?? [], source,
    publicHtml: html ? { transport: html.transport, metadata: slice('metadata', html.metadata), headings: slice('content', html.headings),
      content: slice('content', html.content), links: slice('links', html.links), images: slice('images', html.images),
      schema: slice('schema', html.schema), findings: html.findings } : null,
    sections, total, returned: window.rows.length, truncated: window.truncated, nextCursor: window.nextCursor,
  }
}
