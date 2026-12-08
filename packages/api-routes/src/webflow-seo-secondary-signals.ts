import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm'
import {
  aiReferralEventsHourly, backlinkDomains, backlinkSummaries, crawlerEventsHourly, currentSeoTaskCondition,
  projects, queries, querySnapshots, runs, seoJobs, seoTasks, type DatabaseClient,
} from '@canonry/canonry-db'
import {
  BacklinkSources, CitedUrlCaptureStatuses, hostOf, isCitationStateMeasured, MentionIdentities, readCitationState, RunKinds, RunStatuses, SeoAdapterOutcomes, seoMarketRankingSchema, SeoMarketRankingSearchStatuses,
  seoRankedKeywordSchema, SeoRunStatuses, VerificationStatuses,
} from '@canonry/canonry-contracts'
import {
  type WebflowSeoProjectSignalsDto, type WebflowSeoSignalsDto, webflowSeoUrlKey,
} from '@canonry/canonry-contracts'
import { compareReleaseIds, isValidReleaseId } from '@canonry/canonry-integration-commoncrawl'
import { countableReferralCondition } from './ai-referral-status.js'
import { notProbeRun, snapshotMentionObserver } from './helpers.js'
import { projectQueryClassifier } from './mention-share-inputs.js'
import { createSnapshotPlanAttributor, type SearchAttributionSnapshotRow } from './measurement-report-adapter.js'
import { webflowSignalCoverage } from './webflow-seo-signals.js'

const SOURCE_LIMIT = 20_000
const ROW_LIMIT = 40
const PROJECT_TRAFFIC_LIMIT = 100

type ReadScope = { projectId: string; capturedAt: string; from: string; to: string; projectName: string }
type SecondarySignals = Pick<WebflowSeoSignalsDto, 'rankings' | 'backlinks' | 'citations' | 'traffic'>
type Citation = SecondarySignals['citations']['rows'][number]
type Ranking = SecondarySignals['rankings']['rows'][number]

function append<T>(rows: Map<string, T[]>, key: string, row: T): void {
  const list = rows.get(key) ?? []
  list.push(row)
  rows.set(key, list)
}

function latest(values: Array<string | null>): string | null {
  return values.reduce<string | null>((max, value) => value && (!max || value > max) ? value : max, null)
}

function citationSignals(db: DatabaseClient, scope: ReadScope, keys: Set<string>) {
  const project = db.select().from(projects).where(eq(projects.id, scope.projectId)).get()
  const classifier = project ? projectQueryClassifier(project) : null
  const observeMention = project ? snapshotMentionObserver(project) : null
  const capturedAnswers = db.select({
    id: querySnapshots.id, runId: querySnapshots.runId, queryId: querySnapshots.queryId, queryText: querySnapshots.queryText,
    currentQuery: queries.query, provider: querySnapshots.provider, model: querySnapshots.servedModel,
    citationState: querySnapshots.citationState, retrievalStatus: querySnapshots.retrievalStatus,
    citedUrls: querySnapshots.citedUrls, captureStatus: querySnapshots.captureStatus, createdAt: querySnapshots.createdAt,
    answerMentioned: querySnapshots.answerMentioned, mentionIdentity: querySnapshots.mentionIdentity,
    planVersionId: runs.measurementPlanVersionId,
  }).from(querySnapshots).innerJoin(runs, eq(querySnapshots.runId, runs.id))
    .leftJoin(queries, and(eq(querySnapshots.queryId, queries.id), eq(queries.projectId, runs.projectId)))
    .where(and(
      eq(runs.projectId, scope.projectId), eq(runs.kind, RunKinds['answer-visibility']), notProbeRun(),
      inArray(runs.status, [RunStatuses.completed, RunStatuses.partial]),
      gte(querySnapshots.createdAt, `${scope.from}T00:00:00.000Z`), lte(querySnapshots.createdAt, scope.capturedAt),
      lte(runs.finishedAt, scope.capturedAt),
    )).orderBy(desc(querySnapshots.createdAt), asc(querySnapshots.id)).limit(SOURCE_LIMIT + 1).all()

  const measured = capturedAnswers.slice(0, SOURCE_LIMIT).flatMap(row => {
    const citationState = readCitationState(row)
    return isCitationStateMeasured(citationState) ? [{ ...row, citationState }] : []
  })
  const matched = measured.flatMap(row => {
    const urls = [...new Set((row.citedUrls ?? []).flatMap(url => webflowSeoUrlKey(url) ?? []))].filter(url => keys.has(url))
    return urls.length ? [{ row, urls }] : []
  })
  const advancedIds: string[] = []
  const simpleIds: string[] = []
  for (const { row } of matched) (row.planVersionId === null ? simpleIds : advancedIds).push(row.id)
  const answerTexts = new Map<string, string | null>()
  for (let offset = 0; offset < simpleIds.length; offset += 400) {
    const simple = db.select({ id: querySnapshots.id, answerText: querySnapshots.answerText })
      .from(querySnapshots).where(inArray(querySnapshots.id, simpleIds.slice(offset, offset + 400))).all()
    for (const row of simple) answerTexts.set(row.id, row.answerText)
  }
  const advanced: SearchAttributionSnapshotRow[] = []
  for (let offset = 0; offset < advancedIds.length; offset += 400) {
    advanced.push(...db.select({
      id: querySnapshots.id, runId: querySnapshots.runId, queryText: querySnapshots.queryText, provider: querySnapshots.provider,
      model: querySnapshots.model, citationState: querySnapshots.citationState, retrievalStatus: querySnapshots.retrievalStatus,
      answerText: querySnapshots.answerText, citedUrls: querySnapshots.citedUrls, captureStatus: querySnapshots.captureStatus,
      rawResponse: querySnapshots.rawResponse, location: querySnapshots.location, measurementExecutionId: querySnapshots.measurementExecutionId,
      requestedContext: querySnapshots.requestedContext, supportedContext: querySnapshots.supportedContext,
      wrongSubjectTargetKeys: querySnapshots.wrongSubjectTargetKeys,
    }).from(querySnapshots).where(inArray(querySnapshots.id, advancedIds.slice(offset, offset + 400))).all())
  }
  const owners = createSnapshotPlanAttributor(db, scope.projectId)(advanced)
  const rows = new Map<string, Citation[]>()
  for (const { row, urls } of matched) {
    const answerMeasurement = owners.get(row.id)
    if (answerMeasurement?.kind === 'excluded') continue
    const measurement = answerMeasurement?.kind === 'attributed' ? answerMeasurement.measurement : null
    const classes = [...new Set(measurement?.targets.map(target => target.queryClass).filter(value => value !== null) ?? [])]
    const query = row.queryText ?? row.currentQuery ?? ''
    const queryClass = row.planVersionId === null ? (query.trim() ? classifier?.(query) ?? null : null)
      : classes.length === 1 ? classes[0]! : null
    const mentioned = row.planVersionId !== null ? null : row.mentionIdentity === MentionIdentities['wrong-subject'] ? false
      : observeMention?.({ ...row, answerText: answerTexts.get(row.id) ?? null }) ?? null
    for (const url of urls) {
      append(rows, url, {
        id: row.id, runId: row.runId, observedAt: row.createdAt, url, queryId: row.queryId,
        query, provider: row.provider, model: row.model, queryClass,
        planVersionId: row.planVersionId, answerMeasurement: measurement, citationState: row.citationState, mentioned,
      })
    }
  }
  return {
    rows, capped: capturedAnswers.length > SOURCE_LIMIT,
    partial: measured.some(row => row.captureStatus !== CitedUrlCaptureStatuses.complete) || matched.some(({ row }) =>
      row.planVersionId !== null && owners.get(row.id)?.kind !== 'attributed'),
  }
}

function rankingSignals(db: DatabaseClient, scope: ReadScope, keys: Set<string>) {
  const tasks = db.select({
    id: seoTasks.id, jobId: seoJobs.id, profileId: seoJobs.profileId, profileRevision: seoJobs.profileRevision,
    finishedAt: seoTasks.finishedAt, results: seoTasks.results, reconciliation: seoTasks.reconciliation,
  }).from(seoTasks).innerJoin(seoJobs, eq(seoTasks.jobId, seoJobs.id))
    .innerJoin(runs, and(eq(seoJobs.runId, runs.id), eq(seoJobs.projectId, runs.projectId))).where(and(
    eq(seoJobs.projectId, scope.projectId), eq(runs.kind, RunKinds['seo-sync']), notProbeRun(),
    lte(seoJobs.finishedAt, scope.capturedAt), inArray(seoJobs.status, [SeoRunStatuses.completed, SeoRunStatuses.partial]),
    inArray(seoTasks.status, [SeoRunStatuses.completed, SeoRunStatuses.partial]), currentSeoTaskCondition(),
    gte(seoTasks.finishedAt, `${scope.from}T00:00:00.000Z`), lte(seoTasks.finishedAt, scope.capturedAt),
  )).orderBy(desc(seoTasks.finishedAt), asc(seoTasks.id)).limit(501).all()
  const rows = new Map<string, Ranking[]>()
  for (const task of tasks.slice(0, 500)) {
    if (task.reconciliation?.outcome === SeoAdapterOutcomes.failed || !task.finishedAt) continue
    const provenance = { jobId: task.jobId, profileId: task.profileId, profileRevision: task.profileRevision, taskId: task.id, observedAt: task.finishedAt }
    for (const entry of task.results.rankedKeywords ?? []) {
      const url = webflowSeoUrlKey(entry.url)
      if (!url || !keys.has(url)) continue
      const parsed = seoRankedKeywordSchema.safeParse({ ...entry, url })
      if (parsed.success) append(rows, url, { grain: 'vendor-estimate', ...provenance, result: parsed.data })
    }
    for (const entry of task.results.marketRankings ?? []) {
      const url = webflowSeoUrlKey(entry.url)
      if (!url || !keys.has(url)) continue
      const parsed = seoMarketRankingSchema.safeParse({
        ...entry, url, searchStatus: entry.searchStatus ?? SeoMarketRankingSearchStatuses.completed,
      })
      if (parsed.success) append(rows, url, { grain: 'observed-market-rank', ...provenance, result: parsed.data })
    }
  }
  return { rows, capped: tasks.length > 500 }
}

function backlinkSignals(db: DatabaseClient, scope: ReadScope, keys: Set<string>) {
  const hosts = new Set([...keys].map(hostOf))
  const summaries = db.select().from(backlinkSummaries).where(and(
    eq(backlinkSummaries.projectId, scope.projectId), lte(backlinkSummaries.queriedAt, scope.capturedAt),
    lte(backlinkSummaries.createdAt, scope.capturedAt),
  )).orderBy(desc(backlinkSummaries.queriedAt), asc(backlinkSummaries.id)).all()
  const latestByHostAndSource = new Map<string, typeof summaries[number]>()
  for (const row of summaries) {
    const host = hostOf(row.targetDomain)
    if (!host || !hosts.has(host)) continue
    const key = JSON.stringify([row.source, host])
    const current = latestByHostAndSource.get(key)
    if (!current || (row.source === BacklinkSources.commoncrawl
      && isValidReleaseId(row.release) && isValidReleaseId(current.release) && compareReleaseIds(row.release, current.release) > 0)) {
      latestByHostAndSource.set(key, row)
    }
  }
  const releases = [...new Set([...latestByHostAndSource.values()].map(row => row.release))]
  const domains = releases.length === 0 ? [] : db.select().from(backlinkDomains).where(and(
    eq(backlinkDomains.projectId, scope.projectId), lte(backlinkDomains.createdAt, scope.capturedAt),
    inArray(backlinkDomains.release, releases),
  )).orderBy(desc(backlinkDomains.numHosts), asc(backlinkDomains.id)).limit(SOURCE_LIMIT + 1).all()
  const domainRows = new Map<string, SecondarySignals['backlinks']['rows'][number]['referringDomains']>()
  for (const row of domains.slice(0, SOURCE_LIMIT)) {
    append(domainRows, JSON.stringify([row.source, row.release, hostOf(row.targetDomain)]),
      { id: row.id, domain: row.linkingDomain, hosts: row.numHosts })
  }
  const rows = new Map<string, SecondarySignals['backlinks']['rows']>()
  const truncatedHosts = new Set<string>()
  for (const row of latestByHostAndSource.values()) {
    const host = hostOf(row.targetDomain)!
    const referringDomains = domainRows.get(JSON.stringify([row.source, row.release, host])) ?? []
    if (referringDomains.length > ROW_LIMIT) truncatedHosts.add(host)
    append(rows, host, {
      id: row.id, grain: 'domain', targetDomain: row.targetDomain, source: row.source, release: row.release,
      observedAt: row.queriedAt, linkingDomains: row.totalLinkingDomains, linkingHosts: row.totalHosts,
      referringDomains: referringDomains.slice(0, ROW_LIMIT),
    })
  }
  return { rows, capped: domains.length > SOURCE_LIMIT, truncatedHosts }
}

export function readWebflowSeoSecondarySignals(db: DatabaseClient, scope: ReadScope, keys: Set<string>) {
  const citations = citationSignals(db, scope, keys)
  const rankings = rankingSignals(db, scope, keys)
  const backlinks = backlinkSignals(db, scope, keys)
  return (url: string): SecondarySignals => {
    const cites = citations.rows.get(url) ?? []
    const ranks = rankings.rows.get(url) ?? []
    const host = hostOf(url)!
    const domainRows = backlinks.rows.get(host) ?? []
    return {
      citations: {
        coverage: webflowSignalCoverage(citations.capped ? null : cites.length || null, Math.min(cites.length, ROW_LIMIT),
          latest(cites.map(row => row.observedAt)), scope.capturedAt, `canonry run ${scope.projectName}`,
          citations.partial ? 'some-answers-lack-complete-url-or-measurement-provenance' : null,
          citations.capped || cites.length > ROW_LIMIT),
        rows: cites.slice(0, ROW_LIMIT),
      },
      rankings: {
        coverage: webflowSignalCoverage(rankings.capped ? null : ranks.length || null, Math.min(ranks.length, ROW_LIMIT),
          latest(ranks.map(row => row.observedAt)), scope.capturedAt, `canonry seo refresh-intent ${scope.projectName} <profile-id>`,
          null, rankings.capped || ranks.length > ROW_LIMIT),
        rows: ranks.slice(0, ROW_LIMIT),
      },
      backlinks: {
        coverage: webflowSignalCoverage(backlinks.capped ? null : domainRows.length || null, domainRows.length,
          latest(domainRows.map(item => item.observedAt)), scope.capturedAt,
          `canonry backlinks extract ${scope.projectName}`, 'domain-level-referrers-are-not-links-to-this-url',
          backlinks.capped || backlinks.truncatedHosts.has(host)),
        rows: domainRows,
      },
      traffic: {
        coverage: webflowSignalCoverage(null, 0, null, scope.capturedAt,
          `canonry traffic referral-assessment ${scope.projectName} --start-date ${scope.from} --end-date ${scope.to}`,
          'server-rollups-record-a-source-and-path-but-no-exact-url-host'),
        rows: [],
      },
    }
  }
}

function trafficPath(path: string): string | null {
  if (!path.startsWith('/') || path.startsWith('//')) return null
  return webflowSeoUrlKey('https://source.invalid' + path)?.slice('https://source.invalid'.length) ?? null
}

export function readWebflowTrafficSignals(db: DatabaseClient, scope: ReadScope): WebflowSeoProjectSignalsDto['traffic'] {
  const firstHour = `${scope.from}T00:00:00.000Z`
  const crawlers = db.select().from(crawlerEventsHourly).where(and(
    eq(crawlerEventsHourly.projectId, scope.projectId), eq(crawlerEventsHourly.verificationStatus, VerificationStatuses.verified),
    gte(crawlerEventsHourly.tsHour, firstHour), lte(crawlerEventsHourly.tsHour, scope.capturedAt),
    lte(crawlerEventsHourly.updatedAt, scope.capturedAt),
  )).orderBy(desc(crawlerEventsHourly.tsHour), asc(crawlerEventsHourly.sourceId), asc(crawlerEventsHourly.pathNormalized))
    .limit(PROJECT_TRAFFIC_LIMIT + 1).all()
  const referrals = db.select().from(aiReferralEventsHourly).where(and(
    eq(aiReferralEventsHourly.projectId, scope.projectId), countableReferralCondition(),
    gte(aiReferralEventsHourly.tsHour, firstHour), lte(aiReferralEventsHourly.tsHour, scope.capturedAt),
    lte(aiReferralEventsHourly.updatedAt, scope.capturedAt),
  )).orderBy(desc(aiReferralEventsHourly.tsHour), asc(aiReferralEventsHourly.sourceId), asc(aiReferralEventsHourly.landingPathNormalized))
    .limit(PROJECT_TRAFFIC_LIMIT + 1).all()
  const rows: WebflowSeoProjectSignalsDto['traffic']['rows'] = [
    ...crawlers.flatMap(row => {
      const path = trafficPath(row.pathNormalized)
      return !path ? [] : [{
        kind: 'crawler' as const, id: JSON.stringify([row.sourceId, row.tsHour, row.botId, row.verificationStatus, path, row.status]),
        path, sourceId: row.sourceId, hour: row.tsHour, actor: row.botId, status: row.status,
        verification: row.verificationStatus, hits: row.hits,
      }]
    }),
    ...referrals.flatMap(row => {
      const path = trafficPath(row.landingPathNormalized)
      return !path ? [] : [{
        kind: 'referral' as const, id: JSON.stringify([row.sourceId, row.tsHour, row.product, row.sourceDomain, row.evidenceType, path, row.status]),
        path, sourceId: row.sourceId, hour: row.tsHour, actor: row.product, status: row.status, sourceDomain: row.sourceDomain,
        evidenceType: row.evidenceType, hits: row.sessionsOrHits,
      }]
    }),
  ]
  rows.sort((left, right) => right.hour.localeCompare(left.hour) || left.id.localeCompare(right.id))
  const shown = rows.slice(0, PROJECT_TRAFFIC_LIMIT)
  const capped = Math.max(crawlers.length, referrals.length) > PROJECT_TRAFFIC_LIMIT || rows.length > PROJECT_TRAFFIC_LIMIT
  return {
    grain: 'source-and-path', rows: shown,
    coverage: webflowSignalCoverage(capped ? null : rows.length || null, shown.length,
      latest([...crawlers, ...referrals].map(row => row.updatedAt)), scope.capturedAt,
      `canonry traffic sync ${scope.projectName} --source <source-id>`, 'only-source-and-path-grain-is-recorded', capped),
  }
}
