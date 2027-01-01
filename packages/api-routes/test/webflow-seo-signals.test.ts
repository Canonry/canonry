import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { aiReferralEventsHourly, backlinkDomains, backlinkSummaries, crawlerEventsHourly, gaAcquisitionDaily, gaLeadEventsDaily, gaSearchLandingWindows, gaSyncCoverage, gscDailyTotals, gscSearchData, gscUrlInspections, projects, querySnapshots, runs, siteCrawlAttempts, siteCrawlEdges, siteCrawlPages, siteCrawlSnapshots, trafficSources, type DatabaseClient } from '@canonry/canonry-db'
import { CitationStates, MentionIdentities, RunKinds, RunStatuses, RunTriggers, VerificationStatuses, type RunKind, type RunTrigger } from '@canonry/canonry-contracts'
import { captureWebflowSeoProjectSignals, captureWebflowSeoSignals, filterWebflowSeoProjectSignals, filterWebflowSeoSignals } from '../src/webflow-seo-signals.js'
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
  db = createTestDatabase()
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
    expect(english.search.rows.map(row => row.impressions)).toEqual([10, 30])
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

  it('marks one-sided windows beyond the pinned days as outside coverage', () => {
    const options = { projectId: 'project-one', capturedAt: cutoff }
    const pageSignals = captureWebflowSeoSignals(db, { ...options, urls: [page] })[page]!
    const projectSignals = captureWebflowSeoProjectSignals(db, options)
    for (const [filter, day] of [[{ from: '2026-11-12' }, '2026-11-12'], [{ to: '2026-01-01' }, '2026-01-01']] as const) {
      const result = {
        page: filterWebflowSeoSignals(pageSignals, filter),
        project: filterWebflowSeoProjectSignals(projectSignals, filter),
      }
      for (const scoped of [result.page, result.project]) {
        expect(scoped.window).toEqual({ from: day, to: day })
        expect(scoped.search.coverage).toMatchObject({
          state: 'partial', returned: 0, reason: 'requested-window-extends-beyond-the-pinned-evidence',
        })
      }
    }
  })

  it('reports coverage from the exact GA search-landing window selected for replay', () => {
    const projectId = 'project-one'
    const periodEnd = '2026-11-05'
    const base = { projectId, propertyId: '1234', periodEnd, timeZone: 'America/New_York' }
    db.insert(gaSearchLandingWindows).values([
      { ...base, id: 'complete', windowKey: '7d', periodStart: '2026-10-30',
        syncedAt: recordedAt, createdAt: recordedAt },
      { ...base, id: 'thresholded', windowKey: '28d', periodStart: '2026-10-09', subjectToThresholding: true,
        syncedAt: '2026-11-09T12:00:00.000Z', createdAt: '2026-11-09T12:00:00.000Z' },
    ]).run()

    const pinned = captureWebflowSeoProjectSignals(db, { projectId, capturedAt: cutoff })
    expect(pinned.gaSearchLanding.coverage).toMatchObject({ state: 'partial', matched: 2, reason: 'provider-window-incomplete' })
    const result = filterWebflowSeoProjectSignals(pinned, { from: '2026-10-30', to: periodEnd })
    expect(result.gaSearchLanding).toMatchObject({
      windows: [{ id: 'complete' }],
      coverage: { state: 'observed', matched: 1, returned: 1, sourceAt: recordedAt, reason: null },
    })
  })

  it('admits measured citation evidence with the observed model and current mention identity', () => {
    addRun('official')
    const citation = { runId: 'official', queryText: 'Example Brand guide', citedUrls: [page], createdAt: recordedAt }
    db.insert(querySnapshots).values([
      { ...citation, id: 'name-match', provider: 'gemini', model: 'configured', servedModel: 'served',
        citationState: CitationStates.cited, answerText: 'Example Brand is in this guide.', captureStatus: 'complete',
        answerMentioned: false },
      { ...citation, id: 'wrong-subject', provider: 'gemini', model: 'configured',
        citationState: CitationStates.cited, answerText: 'Example Brand is in this guide.', captureStatus: 'complete',
        answerMentioned: true, mentionIdentity: MentionIdentities['wrong-subject'] },
      { ...citation, id: 'local', provider: 'local', citationState: CitationStates['not-measured'], captureStatus: 'unsupported' },
    ]).run()
    const { citations } = captureWebflowSeoSignals(db, { projectId: 'project-one', urls: [page], capturedAt: cutoff })[page]!
    expect(citations.coverage).toMatchObject({ state: 'observed', matched: 2, returned: 2 })
    expect(citations.rows.map(({ id, mentioned, model }) => ({ id, mentioned, model }))).toEqual([
      { id: 'name-match', mentioned: true, model: 'served' },
      { id: 'wrong-subject', mentioned: false, model: null },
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
    db.update(querySnapshots).set({ wrongSubjectTargetKeys: ['harbor'] }).where(eq(querySnapshots.runId, 'advanced')).run()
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
          expect.objectContaining({ targetKey: 'harbor', queryClass: 'non-brand', marketKeys: ['harbor-market'], citationState: CitationStates.cited, mentioned: false }),
          expect.objectContaining({ targetKey: 'bayside', queryClass: 'non-brand', marketKeys: [], citationState: CitationStates['not-cited'] }),
        ]),
      },
    })
    expect(getCitations('project-one')).toMatchObject([{ id: 'simple-answer', planVersionId: null, answerMeasurement: null }])
  })

  it('retains recent search and analytics detail while preserving complete daily aggregates', () => {
    const latestDay = '2026-11-05'
    addRun('gsc', undefined, RunKinds['gsc-sync'])
    addRun('ga-old', undefined, RunKinds['ga-sync'])
    addRun('ga-latest', undefined, RunKinds['ga-sync'])
    const acquisition = { projectId: 'project-one', channelGroup: 'Organic Search', source: 'google', medium: 'organic',
      hostName: 'www.example.com', landingPage: '/en/guide?edition=2', syncedAt: recordedAt, createdAt: recordedAt }
    for (let i = 0; i < 40; i++) {
      addSearch('old-' + i, page, 3, 1, 2)
      db.insert(gaAcquisitionDaily).values({
        ...acquisition, id: 'old-' + i, date, source: 'source-' + i, sessions: 2, syncRunId: 'ga-old',
      }).run()
    }
    addSearch('recent-search', page, 10, 2, 4, 'gsc', undefined, undefined, latestDay)
    db.insert(gaAcquisitionDaily).values({ ...acquisition, id: 'recent-ga', date: latestDay, sessions: 7, syncRunId: 'ga-latest' }).run()
    for (const [component, coverageDate, syncRunId] of [
      ['acquisition', date, 'ga-old'], ['acquisition', latestDay, 'ga-latest'], ['leads', latestDay, 'ga-latest'],
    ] as const) {
      const zone = syncRunId === 'ga-old' ? 'America/Los_Angeles' : 'America/New_York'
      const definition = JSON.stringify(['v1', zone])
      db.insert(gaSyncCoverage).values({
        projectId: 'project-one', component, date: coverageDate, propertyId: '1234',
        definition: component === 'leads' ? JSON.stringify([definition, 'generate_lead']) : definition,
        settled: true, syncedAt: recordedAt, syncRunId,
      }).run()
    }
    db.insert(gaLeadEventsDaily).values([
      { ...acquisition, id: 'landing-lead', date: latestDay, eventName: 'generate_lead', eventCount: 3,
        attributionScope: 'landing-page', syncRunId: 'ga-latest' },
      { ...acquisition, id: 'channel-lead', date: latestDay, eventName: 'generate_lead', eventCount: 90,
        hostName: '', landingPage: '', attributionScope: 'channel', syncRunId: 'ga-latest' },
    ]).run()
    db.insert(gscUrlInspections).values([
      { id: 'inspection', projectId: 'project-one', url: page, indexingState: 'INDEXING_ALLOWED', verdict: 'PASS',
        referringUrls: [sibling, sibling + '&gclid=ignored', sibling + '&sig=private'], inspectedAt: recordedAt, createdAt: recordedAt },
      { id: 'unrelated-inspection', projectId: 'project-one', url: sibling, inspectedAt: recordedAt, createdAt: recordedAt },
      { id: 'later-inspection', projectId: 'project-one', url: page, inspectedAt: future, createdAt: future },
    ]).run()

    const pinned = captureWebflowSeoSignals(db, { projectId: 'project-one', urls: [page], capturedAt: cutoff })[page]!
    expect(pinned.analytics.rows.find(row => row.id === 'old-0')).toMatchObject({ propertyId: '1234', timeZone: 'America/Los_Angeles' })
    expect(pinned.search.inspections).toMatchObject([
      { id: 'inspection', url: page, indexingState: 'INDEXING_ALLOWED', verdict: 'PASS', referringUrls: [sibling] },
    ])
    expect(pinned.analytics.sessions).toBe(87)
    expect(pinned.search.observedTotals).toMatchObject({ impressions: 130, clicks: 42 })
    const recent = filterWebflowSeoSignals(pinned, { from: latestDay, to: latestDay })
    expect(recent.search.rows).toMatchObject([{ date: latestDay, impressions: 10 }])
    expect(recent.search.observedTotals).toEqual({ clicks: 2, impressions: 10, ctr: 0.2, position: 4 })
    expect(recent.analytics.rows).toMatchObject([{ id: 'recent-ga', sessions: 7, propertyId: '1234', timeZone: 'America/New_York' }])
    expect(recent.analytics.sessions).toBe(7)
    expect(recent.analytics.outcomes).toMatchObject([{ id: 'landing-lead', eventCount: 3, propertyId: '1234', timeZone: 'America/New_York' }])
  })

  it('retains recent detail when older project rows exhaust search and GA acquisition capture limits', () => {
    const projectId = 'project-one'
    const recent = '2026-11-05'
    const landingPath = '/en/guide?edition=2'
    addRun('gsc', undefined, RunKinds['gsc-sync'])
    const moreThanSourceLimit = sql`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM n WHERE i < 20001)`
    db.run(sql`${moreThanSourceLimit}
      INSERT INTO gsc_search_data (id, project_id, sync_run_id, date, query, page, device, country, clicks, impressions, position, created_at)
      SELECT 'old-' || i, ${projectId}, 'gsc', ${date}, 'query-' || i, ${sibling}, 'MOBILE', 'USA', 0, 2, '3', ${recordedAt} FROM n`)
    db.run(sql`${moreThanSourceLimit}
      INSERT INTO ga_acquisition_daily (id, project_id, date, channel_group, source, medium, host_name, landing_page, sessions, synced_at, created_at)
      SELECT 'old-' || i, ${projectId}, ${date}, 'organic', 'source-' || i, 'organic', 'www.example.com',
        '/en/guidebook?edition=2', 1, ${recordedAt}, ${recordedAt} FROM n`)
    addSearch('recent-search', page, 10, 2, 4, 'gsc', projectId, recordedAt, recent)
    db.insert(gaAcquisitionDaily).values({
      id: 'recent-ga', projectId, date: recent, channelGroup: 'Organic Search', source: 'google', medium: 'organic',
      hostName: 'www.example.com', landingPage: landingPath, sessions: 7, syncedAt: recordedAt, createdAt: recordedAt,
    }).run()
    const result = captureWebflowSeoSignals(db, { projectId, urls: [page], capturedAt: cutoff })[page]!
    expect(result.search).toMatchObject({ coverage: { matched: null, returned: 1, truncated: true },
      observedTotals: null, daily: [], rows: [{ date: recent, clicks: 2 }] })
    expect(result.analytics).toMatchObject({ coverage: { matched: null, returned: 1, truncated: true },
      sessions: null, daily: [], rows: [{ id: 'recent-ga', sessions: 7 }] })
  })

  it('reports unknown outcome totals when an acquisition-complete source has capped outcome data', () => {
    const projectId = 'project-one'
    const path = '/en/guide?edition=2'
    db.run(sql`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i + 1 FROM n WHERE i < 20001)
      INSERT INTO ga_lead_events_daily (id, project_id, date, channel_group, source, medium, host_name, landing_page,
        attribution_scope, event_name, event_count, synced_at, created_at)
      SELECT 'old-' || i, ${projectId}, ${date}, 'organic', 'source-' || i, 'organic', 'www.example.com', ${path},
        'landing-page', 'generate_lead', 1, ${recordedAt}, ${recordedAt} FROM n`)
    db.insert(gaLeadEventsDaily).values({
      id: 'recent', projectId, date: '2026-11-05', channelGroup: 'Organic Search', source: 'google', medium: 'organic',
      hostName: 'www.example.com', landingPage: path, attributionScope: 'landing-page', eventName: 'generate_lead',
      eventCount: 2, syncedAt: recordedAt, createdAt: recordedAt,
    }).run()
    const { analytics } = captureWebflowSeoSignals(db, { projectId, urls: [page], capturedAt: cutoff })[page]!
    expect(analytics.coverage).toMatchObject({ state: 'partial', matched: null, returned: 40, truncated: true })
    expect(analytics.outcomes.find(row => row.id === 'recent')).toMatchObject({ eventCount: 2 })
  })

  it('keeps verified crawler hits and landed referrals at their stored project, source and path grain', () => {
    const projectId = 'project-one'
    const sourceId = 'source'
    const hour = '2026-11-06T12:00:00.000Z'
    const base = { projectId, sourceId, tsHour: hour, operator: 'OpenAI', createdAt: recordedAt, updatedAt: recordedAt }
    db.insert(trafficSources).values({ id: sourceId, projectId, sourceType: 'cloudflare', displayName: 'Edge',
      status: 'connected', createdAt: recordedAt, updatedAt: recordedAt }).run()
    db.insert(crawlerEventsHourly).values([
      { ...base, botId: 'GPTBot', verificationStatus: VerificationStatuses.verified, pathNormalized: '/en/guide', status: 200, hits: 2 },
      { ...base, botId: 'GPTBot', verificationStatus: VerificationStatuses.claimed_unverified, pathNormalized: '/en/guide', status: 200, hits: 50 },
      { ...base, botId: 'GPTBot', verificationStatus: VerificationStatuses.verified, pathNormalized: '/later', status: 200, hits: 30, updatedAt: future },
    ]).run()
    const referral = { ...base, product: 'chatgpt', sourceDomain: 'chatgpt.com', evidenceType: 'referer', sessionsOrHits: 4 }
    db.insert(aiReferralEventsHourly).values([
      { ...referral, landingPathNormalized: '/en/guide', status: 304 },
      { ...referral, landingPathNormalized: '/en/guide', status: 301 },
      { ...referral, landingPathNormalized: '/assets/main.js', status: 200 },
    ]).run()
    const result = captureWebflowSeoProjectSignals(db, { projectId, capturedAt: cutoff }).traffic
    expect(result).toMatchObject({ grain: 'source-and-path', coverage: { matched: 2, returned: 2 } })
    expect(result.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'crawler', sourceId, path: '/en/guide', hour, hits: 2, status: 200 }),
      expect.objectContaining({ kind: 'referral', sourceId, path: '/en/guide', hour, hits: 4, status: 304 }),
    ]))
    const urlResult = captureWebflowSeoSignals(db, { projectId, urls: ['https://www.example.com/en/guide'], capturedAt: cutoff })
    expect(urlResult['https://www.example.com/en/guide']!.traffic.rows).toEqual([])
  })

  it('keeps the newest Common Crawl release as domain-level evidence in a recent page window', () => {
    const projectId = 'project-one'
    const targetDomain = 'https://WWW.Example.com/site'
    db.update(projects).set({ canonicalDomain: targetDomain }).where(eq(projects.id, projectId)).run()
    const release = 'cc-main-2026-aug-sep-oct'
    const queriedAt = '2026-10-23T12:00:00.000Z'
    const base = { projectId, targetDomain, totalLinkingDomains: 1, totalHosts: 4, top10HostsShare: '1' }
    db.insert(backlinkSummaries).values([
      { ...base, id: 'current-release', release, queriedAt, createdAt: queriedAt },
      { ...base, id: 'recent-extraction', release: 'cc-main-2026-may-jun-jul', queriedAt: recordedAt, createdAt: recordedAt },
    ]).run()
    db.insert(backlinkDomains).values({ id: 'referrer', projectId, release, targetDomain: 'example.com',
      linkingDomain: 'referrer.example', numHosts: 4, createdAt: queriedAt }).run()

    const pinned = captureWebflowSeoSignals(db, { projectId, urls: [page], capturedAt: cutoff })[page]!
    const recent = filterWebflowSeoSignals(pinned, { from: date })
    expect(recent.backlinks.rows).toEqual([{
      id: 'current-release', grain: 'domain', targetDomain, source: 'commoncrawl', release,
      observedAt: queriedAt, linkingDomains: 1, linkingHosts: 4,
      referringDomains: [{ id: 'referrer', domain: 'referrer.example', hosts: 4 }],
    }])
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
      relation: 'anchor', occurrences: 4, anchors: ['guide'], isTemplate: false,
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

    // Removed links never make a page an orphan, and the other findings stay.
    db.delete(siteCrawlEdges).run()
    db.update(siteCrawlSnapshots).set({ linksRemovedAt: recordedAt }).run()
    const older = captureWebflowSeoSignals(db, { projectId: 'project-one', urls: [page, locale], capturedAt: cutoff })
    expect(older[locale]!.crawl).toMatchObject({ orphan: 'unverified', coverage: { truncated: true } })
    expect(older[page]!.findings.map(finding => finding.code)).toContain('site.duplicate-title')
  })
})
