import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createClient, gaAcquisitionDaily, gscDailyTotals, gscSearchData, migrate, projects, querySnapshots, runs, siteCrawlAttempts, siteCrawlEdges, siteCrawlPages, siteCrawlSnapshots, type DatabaseClient } from '@canonry/canonry-db'
import { CitationStates, RunKinds, RunStatuses, RunTriggers, type RunKind, type RunTrigger } from '@canonry/canonry-contracts'
import { captureWebflowSeoProjectSignals, captureWebflowSeoSignals, filterWebflowSeoSignals } from '../src/webflow-seo-signals.js'
import { measurementPlanV2Fixture, publishPlanV2, seedPlanV2Sweep } from './measurement-plan-v2-fixture.js'

const page = 'https://www.example.com/en/guide?edition=2'
const sibling = 'https://www.example.com/en/guidebook?edition=2'
const canonicalAlias = 'https://www.example.com/en/guide?edition=1'
const locale = 'https://www.example.com/fr/guide?edition=2'
const older = 'https://www.example.com/en/old-guide?edition=2'
const date = '2026-11-04'
const recordedAt = '2026-11-06T13:00:00.000Z'
const cutoff = '2026-11-10T23:00:00.000Z'
const future = '2026-11-11T12:00:00.000Z'
let db: DatabaseClient

beforeEach(() => {
  db = createClient(':memory:')
  migrate(db)
  for (const id of ['project-one', 'project-two']) {
    db.insert(projects).values({
      id, name: id, displayName: 'Example Brand', canonicalDomain: 'example.com',
      country: 'US', language: 'en', createdAt: recordedAt, updatedAt: recordedAt,
    }).run()
  }
})
afterEach(() => db.$client.close())

function addRun(
  id: string,
  projectId = 'project-one',
  kind: RunKind = RunKinds['answer-visibility'],
  trigger: RunTrigger = RunTriggers.manual,
  at = recordedAt,
) {
  db.insert(runs).values({ id, projectId, kind, trigger, status: RunStatuses.completed, createdAt: at, finishedAt: at }).run()
}

function addSearch(
  id: string, url: string, impressions: number, clicks: number, position: number,
  syncRunId = 'gsc', projectId = 'project-one', createdAt = recordedAt, day = date,
) {
  db.insert(gscSearchData).values({
    id, projectId, syncRunId, page: url, date: day, query: id,
    device: 'MOBILE', country: 'USA', impressions, clicks, position: String(position), createdAt,
  }).run()
}

describe('pinned Webflow SEO signals', () => {
  it('joins exact page and date evidence, preserves zeroes, and never attributes a property total to a page', () => {
    addRun('gsc', undefined, RunKinds['gsc-sync'])
    addRun('gsc-other', 'project-two', RunKinds['gsc-sync'])
    addRun('gsc-later', undefined, RunKinds['gsc-sync'], undefined, future)
    addSearch('query-one', page + '&gclid=ignored', 10, 2, 4)
    addSearch('query-two', page, 30, 4, 8)
    addSearch('later-day', page, 2, 1, 6, undefined, undefined, undefined, '2026-11-05')
    addSearch('neighbor', sibling, 100, 48, 4)
    addSearch('canonical-alias', canonicalAlias, 100, 48, 4)
    addSearch('old-slug', older, 100, 48, 4)
    addSearch('trailing-slash', 'https://www.example.com/en/guide/?edition=2', 100, 48, 4)
    addSearch('versioned-copy', page + '&version=2', 100, 48, 4)
    addSearch('signed-copy', page + '&X-Amz-Signature=private-value', 100, 48, 4)
    addSearch('measured-zero', locale, 0, 0, 0)
    addSearch('home', 'https://www.example.com/', 25, 5, 5)
    addSearch('separate-index', 'https://www.example.com/index.html', 100, 48, 4)
    addSearch('another-project', page, 300, 24, 2, 'gsc-other', 'project-two')
    addSearch('later-refresh', page, 800, 27, 7, 'gsc-later', 'project-one', future)
    db.insert(gscDailyTotals).values({
      id: 'site-total', projectId: 'project-one', date, clicks: 115, impressions: 700, position: '4', createdAt: recordedAt,
    }).run()

    const home = 'https://www.example.com/'
    const pinned = captureWebflowSeoSignals(db, { projectId: 'project-one', urls: [page, locale, home], capturedAt: cutoff })
    expect(pinned[home]!.search.observedTotals).toEqual({ clicks: 5, impressions: 25, ctr: 0.2, position: 5 })
    const english = filterWebflowSeoSignals(pinned[page]!, { from: date, to: date })
    expect(english.search.rows.map(row => row.id)).toEqual(['query-one', 'query-two'])
    expect(english.search.coverage.state).toBe('partial')
    expect(english.search.observedTotals).toEqual({ clicks: 6, impressions: 40, ctr: 0.15, position: 7 })
    expect(pinned[locale]!.search.observedTotals).toEqual({ clicks: 0, impressions: 0, ctr: null, position: null })
    expect(english.analytics.coverage.state).toBe('unavailable')
    expect(english.analytics.sessions).toBeNull()
    expect(captureWebflowSeoProjectSignals(db, { projectId: 'project-one', capturedAt: cutoff }).search).toMatchObject({
      grain: 'property',
      totals: { clicks: 115, impressions: 700, ctr: 115 / 700, position: 4 },
    })

    db.delete(gscSearchData).where(eq(gscSearchData.syncRunId, 'gsc')).run()
    expect(filterWebflowSeoSignals(pinned[page]!, { from: date, to: date })).toEqual(english)
  })

  it('keeps the GA hostname and meaningful parameters and identifies citation evidence separately from mentions', () => {
    addRun('official')
    addRun('probe', undefined, undefined, RunTriggers.probe)
    addRun('another', 'project-two')
    for (const [id, runId, queryText, citedUrls, answerMentioned] of [
      ['answer-a', 'official', 'Example Brand guide', [page, sibling], false],
      ['answer-b', 'official', 'How to find a guide', [page], true],
      ['answer-probe', 'probe', 'Example Brand guide', [page], true],
      ['answer-other-project', 'another', 'Example Brand guide', [page], true],
      ['answer-alias', 'official', 'How to find a guide', [canonicalAlias], true],
    ] as const) {
      db.insert(querySnapshots).values({
        id, runId, queryText, provider: 'gemini', citationState: CitationStates.cited,
        citedUrls: [...citedUrls], captureStatus: 'complete', answerMentioned, createdAt: recordedAt,
      }).run()
    }
    for (const [id, hostName, landingPage, sessions] of [
      ['correct', 'www.example.com', '/en/guide?edition=2', 7],
      ['other-host', 'example.com', '/en/guide?edition=2', 10],
      ['other-query', 'www.example.com', '/en/guide?edition=1', 20],
      ['prefix', 'www.example.com', '/en/guidebook?edition=2', 40],
    ] as const) {
      db.insert(gaAcquisitionDaily).values({
        id, projectId: 'project-one', date, channelGroup: 'Organic Search', source: 'google', medium: 'organic',
        hostName, landingPage, sessions, createdAt: recordedAt, syncedAt: recordedAt,
      }).run()
    }

    const result = captureWebflowSeoSignals(db, { projectId: 'project-one', urls: [page], capturedAt: cutoff })[page]!
    expect(result.analytics.rows.map(row => row.id)).toEqual(['correct'])
    expect(result.analytics.sessions).toBe(7)
    expect(result.citations.rows.map(({ id, url, queryClass, mentioned }) => ({ id, url, queryClass, mentioned }))).toEqual([
      { id: 'answer-a', url: page, queryClass: 'branded', mentioned: false },
      { id: 'answer-b', url: page, queryClass: 'non-brand', mentioned: true },
    ])
  })

  it('projects citations through the run’s frozen Advanced revision, targets and market without crossing projects', () => {
    const url = 'https://northstar.example/locations/harbor/details'
    const plan = measurementPlanV2Fixture({
      reportingScopes: [{
        stableKey: 'harbor-market', label: 'Harbor market', kind: 'market',
        usageEdges: [{ executionNodeKey: 'exec-nearby', targetKey: 'harbor', queryId: 'q-nearby' }],
      }],
    })
    const versionId = publishPlanV2(db, 'project-two', plan, recordedAt)
    seedPlanV2Sweep(db, {
      projectId: 'project-two', runId: 'advanced', versionId, plan, createdAt: recordedAt,
      answer: ({ executionId, provider }) => ({
        answerText: 'Harbor Homes has available listings.',
        citedUrls: executionId === 'exec-nearby' && provider === 'gemini' ? [url] : [url + '/other'],
      }),
    })
    addRun('simple')
    db.insert(querySnapshots).values({
      id: 'simple-answer', runId: 'simple', queryText: 'Example Brand guide', provider: 'gemini',
      citationState: CitationStates.cited, citedUrls: [url], captureStatus: 'complete', createdAt: recordedAt,
    }).run()

    const getCitations = (projectId: string) => captureWebflowSeoSignals(db, { projectId, urls: [url], capturedAt: cutoff })[url]!.citations.rows
    const advanced = getCitations('project-two')
    expect(advanced.map(row => row.runId)).toEqual(['advanced'])
    expect(advanced[0]).toMatchObject({
      provider: 'gemini', url, queryClass: 'non-brand', planVersionId: versionId,
      answerMeasurement: {
        revision: 1, executionId: 'exec-nearby',
        targets: expect.arrayContaining([
          expect.objectContaining({ targetKey: 'harbor', queryClass: 'non-brand', marketKeys: ['harbor-market'], citationState: CitationStates.cited }),
          expect.objectContaining({ targetKey: 'bayside', queryClass: 'non-brand', marketKeys: [], citationState: CitationStates['not-cited'] }),
        ]),
      },
    })
    expect(getCitations('project-one')).toMatchObject([{ id: 'simple-answer', planVersionId: null, answerMeasurement: null }])
  })

  it.each([false, true])('separates navigation from page anchors and requires sufficient graph coverage for orphan candidates (%s)', (complete) => {
    addRun('crawl', undefined, RunKinds['site-audit'])
    db.insert(siteCrawlAttempts).values({
      id: 'attempt', projectId: 'project-one', runId: 'crawl', attemptNumber: 1,
      createdAt: recordedAt, updatedAt: recordedAt,
    }).run()
    db.insert(siteCrawlSnapshots).values({
      id: 'crawl-snapshot', projectId: 'project-one', runId: 'crawl', attemptId: 'attempt',
      rootUrl: 'https://www.example.com/', complete, detailsAvailable: true,
      pagesDiscovered: 3, pagesFetched: complete ? 3 : 2, pagesErrored: 0,
      createdAt: recordedAt, updatedAt: recordedAt,
      issueEvidence: {
        schemaVersion: '1.0', groupIdentityVersion: 'duplicate-metadata-v1',
        siteIssues: [{ key: 'same-title', code: 'site.duplicate-title', message: 'Duplicate title', affectedUrls: [page, sibling] }],
      },
    }).run()
    for (const [nodeKey, url, inboundOccurrences] of [['target', page, 4], ['source', sibling, 0], ['lonely', locale, 0]] as const) {
      db.insert(siteCrawlPages).values({
        id: nodeKey, projectId: 'project-one', runId: 'crawl', attemptId: 'attempt',
        nodeKey, url, path: new URL(url).pathname, parentPath: '/', fetchState: 'html',
        inboundOccurrences, discoverySource: 'sitemap',
        createdAt: recordedAt, updatedAt: recordedAt,
      }).run()
    }
    db.insert(siteCrawlEdges).values({
      id: 'link', projectId: 'project-one', runId: 'crawl', attemptId: 'attempt', edgeKey: 'related',
      sourceNodeKey: 'source', sourceUrl: sibling, targetNodeKey: 'target', targetUrl: page,
      occurrences: 4, anchors: ['guide'], isTemplate: false,
      placementNavigationOccurrences: 3, placementContentOccurrences: 1, placementUnknownOccurrences: 0,
      createdAt: recordedAt, updatedAt: recordedAt,
    }).run()
    const result = captureWebflowSeoSignals(db, { projectId: 'project-one', urls: [page, locale], capturedAt: cutoff })
    expect(result[page]!.crawl.incoming).toMatchObject([{
      id: 'link', sourceUrl: sibling, anchors: ['guide'], occurrences: 4,
      navigationOccurrences: 3, contentOccurrences: 1,
    }])
    expect(result[page]!.findings).toContainEqual(expect.objectContaining({
      code: 'site.duplicate-title', peers: [sibling], evidenceIds: ['same-title'],
    }))
    expect(result[locale]!.crawl.orphan).toBe(complete ? 'candidate' : 'unverified')
    expect(result[locale]!.findings.some(finding => finding.code === 'internal-orphan-candidate')).toBe(complete)
  })
})
