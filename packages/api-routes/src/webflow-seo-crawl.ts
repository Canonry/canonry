import { and, desc, eq } from 'drizzle-orm'
import { runs, siteCrawlPages as pages, siteCrawlSnapshots as scans } from '@canonry/canonry-db'
import type { FastifyInstance } from 'fastify'
import { visibleCrawlFilters } from './technical-aeo.js'

/** Use only the published attempt for this exact URL. Staging and production can have the same path. */
export function webflowCrawlEvidence(db: FastifyInstance['db'], projectId: string, url: string) {
  const row = db.select({
    runId: scans.runId, attemptId: pages.attemptId, complete: scans.complete, recordedAt: scans.createdAt,
    fetchedAt: pages.fetchedAt, effectiveOptions: scans.effectiveOptions, url: pages.url,
    fetchState: pages.fetchState, httpStatus: pages.httpStatus, finalUrl: pages.finalUrl,
    discoverySource: pages.discoverySource, sitemapMetadata: pages.sitemapMetadata,
    directives: pages.directives, canonicalUrl: pages.canonicalUrl,
    indexabilityState: pages.indexabilityState, indexabilityReasons: pages.indexabilityReasons,
    inboundUniqueEdges: pages.inboundUniqueEdges, inboundOccurrences: pages.inboundOccurrences,
  }).from(scans).innerJoin(runs, eq(runs.id, scans.runId))
    .innerJoin(pages, and(eq(pages.projectId, scans.projectId), eq(pages.runId, scans.runId), eq(pages.attemptId, scans.attemptId)))
    .where(and(...visibleCrawlFilters(projectId), eq(scans.detailsAvailable, true), eq(pages.url, url)))
    .orderBy(desc(scans.createdAt), desc(scans.id)).limit(1).get()
  if (!row) return null
  const { effectiveOptions, complete, recordedAt, fetchedAt, ...evidence } = row
  return {
    ...evidence, source: 'agent-readiness' as const, observedAt: fetchedAt ?? recordedAt,
    agent: typeof effectiveOptions.userAgent === 'string' ? effectiveOptions.userAgent : null,
    coverage: complete ? 'complete' as const : 'partial' as const,
    robotsAccess: row.fetchState === 'robots-blocked' ? 'blocked' as const : row.httpStatus !== null ? 'fetched' as const : 'unobserved' as const,
    searchIndexing: 'unobserved' as const,
  }
}
