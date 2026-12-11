import { and, desc, eq, sql } from 'drizzle-orm'
import { runs, siteCrawlPages as pages, siteCrawlSnapshots as scans } from '@canonry/canonry-db'
import type { FastifyInstance } from 'fastify'
import { visibleCrawlFilters } from './technical-aeo.js'

/** Follow Agent Readiness's current crawl selection policy. */
export function webflowCrawlOrder() {
  return [
    desc(sql`substr(${scans.createdAt}, 1, 10)`),
    desc(scans.complete),
    desc(sql`case when ${scans.complete} then ${scans.createdAt} end`),
    desc(scans.pagesFetched),
    desc(scans.createdAt),
    desc(scans.runId),
  ]
}

/** Read the exact URL only from the selected crawl's published attempt. */
export function webflowCrawlEvidence(db: FastifyInstance['db'], projectId: string, url: string) {
  const scan = db.select({
    runId: scans.runId, attemptId: scans.attemptId, complete: scans.complete, recordedAt: scans.createdAt,
    effectiveOptions: scans.effectiveOptions, detailsAvailable: scans.detailsAvailable,
  }).from(scans).innerJoin(runs, eq(runs.id, scans.runId))
    .where(and(...visibleCrawlFilters(projectId)))
    .orderBy(...webflowCrawlOrder()).limit(1).get()
  if (!scan?.attemptId || !scan.detailsAvailable) return null
  const row = db.select({
    fetchedAt: pages.fetchedAt, url: pages.url, fetchState: pages.fetchState, httpStatus: pages.httpStatus, finalUrl: pages.finalUrl,
    discoverySource: pages.discoverySource, sitemapMetadata: pages.sitemapMetadata,
    directives: pages.directives, canonicalUrl: pages.canonicalUrl,
    indexabilityState: pages.indexabilityState, indexabilityReasons: pages.indexabilityReasons,
    inboundUniqueEdges: pages.inboundUniqueEdges, inboundOccurrences: pages.inboundOccurrences,
  }).from(pages).where(and(
    eq(pages.projectId, projectId), eq(pages.runId, scan.runId), eq(pages.attemptId, scan.attemptId), eq(pages.url, url),
  )).get()
  if (!row) return null
  const { fetchedAt, ...evidence } = row
  const { effectiveOptions, complete, recordedAt, runId, attemptId } = scan
  return {
    ...evidence, runId, attemptId, source: 'agent-readiness' as const, observedAt: fetchedAt ?? recordedAt,
    agent: typeof effectiveOptions.userAgent === 'string' ? effectiveOptions.userAgent : null,
    coverage: complete ? 'complete' as const : 'partial' as const,
    robotsAccess: row.fetchState === 'robots-blocked' ? 'blocked' as const : row.httpStatus !== null ? 'fetched' as const : 'unobserved' as const,
    searchIndexing: 'unobserved' as const,
  }
}
