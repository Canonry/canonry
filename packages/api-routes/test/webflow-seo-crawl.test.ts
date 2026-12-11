import { describe, expect, it } from 'vitest'
import { createClient, migrate, projects, runs, siteCrawlAttempts, siteCrawlPages, siteCrawlSnapshots } from '@canonry/canonry-db'
import { RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { webflowCrawlEvidence } from '../src/webflow-seo-crawl.js'
import { captureWebflowSeoSignals } from '../src/webflow-seo-signals.js'

describe('Webflow stored page evidence', () => {
  it('joins the exact published attempt, host and project, ignoring probes and failed scans without reusing superseded scans', () => {
    const db = createClient(':memory:')
    migrate(db)
    const url = 'https://www.example.test/fr/news'
    const at = '2026-01-01T00:00:00.000Z'
    for (const id of ['one', 'other']) db.insert(projects).values({
      id, name: id, canonicalDomain: 'example.test', displayName: id, country: 'US', language: 'en', createdAt: at, updatedAt: at,
    }).run()
    expect(webflowCrawlEvidence(db, 'one', url)).toBeNull()
    for (const [index, id] of ['correct', 'probe', 'other', 'failed', 'stale', 'wrong-host'].entries()) {
      if (id === 'stale') {
        expect(webflowCrawlEvidence(db, 'one', url)).toMatchObject({
          runId: 'correct', coverage: 'partial', observedAt: at, agent: null, discoverySource: 'sitemap',
          httpStatus: 200, directives: { metaRobots: ['noindex'] }, canonicalUrl: 'https://www.example.test/fr/older',
          indexabilityState: 'not-indexable', searchIndexing: 'unobserved',
        })
      }
      const projectId = id === 'other' ? id : 'one'
      const createdAt = new Date(Date.parse(at) + index * 1000).toISOString()
      db.insert(runs).values({ projectId, id, kind: 'site-audit', status: id === 'failed' ? 'failed' : 'completed',
        trigger: id === 'probe' ? 'probe' : 'manual', createdAt, finishedAt: createdAt }).run()
      for (const [attempt, attemptId] of (id === 'stale' ? ['old', id] : [id]).entries()) {
        db.insert(siteCrawlAttempts).values({ id: attemptId, projectId, runId: id, attemptNumber: attempt + 1,
          state: 'completed', startedAt: createdAt, finishedAt: createdAt, createdAt, updatedAt: createdAt }).run()
      }
      db.insert(siteCrawlSnapshots).values({
        id, projectId, runId: id, rootUrl: 'https://www.example.test/', attemptId: id, detailsAvailable: true,
        complete: false, termination: 'max-pages', createdAt, updatedAt: createdAt,
      }).run()
      db.insert(siteCrawlPages).values({
        id, projectId, runId: id, attemptId: id === 'stale' ? 'old' : id,
        nodeKey: 'a', url: id === 'wrong-host' ? 'https://other.example.test/fr/news' : url,
        path: '/fr/news', parentPath: '/fr', fetchState: 'html', httpStatus: 200, discoverySource: 'sitemap',
        directives: { metaRobots: ['noindex'], xRobots: [] }, canonicalUrl: 'https://www.example.test/fr/older',
        indexabilityState: 'not-indexable', indexabilityReasons: ['noindex'], createdAt, updatedAt: createdAt,
      }).run()
    }
    expect(webflowCrawlEvidence(db, 'one', url)).toBeNull()
    expect(webflowCrawlEvidence(db, 'one', url + '/missing')).toBeNull()
  })

  it('prefers complete crawls within a UTC day, then the partial crawl with the largest sample', () => {
    const db = createClient(':memory:')
    migrate(db)
    try {
      const projectId = 'one'
      const url = 'https://www.example.test/guide'
      const createdAt = '2026-01-01T08:00:00.000Z'
      db.insert(projects).values({
        id: projectId, name: projectId, canonicalDomain: 'example.test', displayName: projectId,
        country: 'US', language: 'en', createdAt, updatedAt: createdAt,
      }).run()
      const scans = [
        ['complete', '2026-01-01T09:00:00.000Z', true, 20, 200],
        ['same-day-partial', '2026-01-01T10:00:00.000Z', false, 40, 403],
        ['broad-partial', '2026-01-02T09:00:00.000Z', false, 30, 200],
        ['narrow-partial', '2026-01-02T10:00:00.000Z', false, 2, 404],
      ] as const
      for (const [id, at, complete, pagesFetched, httpStatus] of scans) {
        db.insert(runs).values({
          id, projectId, kind: RunKinds['site-audit'], status: complete ? RunStatuses.completed : RunStatuses.partial,
          trigger: RunTriggers.manual, createdAt: at, finishedAt: at,
        }).run()
        db.insert(siteCrawlAttempts).values({
          id, projectId, runId: id, attemptNumber: 1, createdAt: at, updatedAt: at,
        }).run()
        db.insert(siteCrawlSnapshots).values({
          id, projectId, runId: id, attemptId: id, rootUrl: 'https://www.example.test/', complete, pagesFetched,
          detailsAvailable: true, createdAt: at, updatedAt: at,
        }).run()
        db.insert(siteCrawlPages).values({
          id, projectId, runId: id, attemptId: id, nodeKey: 'guide', url, path: '/guide', parentPath: '/',
          fetchState: 'html', httpStatus, createdAt: at, updatedAt: at,
        }).run()
      }
      const capturedOn = (capturedAt: string) => captureWebflowSeoSignals(db, { projectId, capturedAt, urls: [url] })[url]!.crawl
      expect(capturedOn('2026-01-01T12:00:00.000Z')).toMatchObject({ runId: 'complete', page: { httpStatus: 200 } })
      expect(capturedOn('2026-01-02T12:00:00.000Z')).toMatchObject({ runId: 'broad-partial', page: { httpStatus: 200 } })
      expect(webflowCrawlEvidence(db, projectId, url)).toMatchObject({ runId: 'broad-partial', httpStatus: 200 })
    } finally {
      db.$client.close()
    }
  })
})
