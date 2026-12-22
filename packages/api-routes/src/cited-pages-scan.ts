import crypto from 'node:crypto'
import { and, desc, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { groupRunsByCreatedAt, pickGroupRepresentative, queries, querySnapshots, runs } from '@canonry/canonry-db'
import {
  parseDecimalInteger,
  canonicalCitedUrl,
  citationUrlSortSchema,
  isCitationStateMeasured,
  MEASUREMENT_PLAN_V2_SCHEMA_VERSION,
  metricsWindowSchema,
  normalizeQueryText,
  queryClassFilterSchema,
  QueryClasses,
  readCitationState,
  RunKinds,
  RunStatuses,
  TrafficPagesQueryClassBases,
  validationError,
  windowCutoff,
  type CitationUrlSort,
  type MetricsWindow,
  type QueryClass,
  type QueryClassFilter,
  type TrafficPagesQueryClassBasis,
} from '@canonry/canonry-contracts'
import { isProviderInfraDomain, measuredWhole } from './analytics.js'
import { planQueryClassesByRun } from './competitor-landscape.js'
import { notProbeRun, snapshotMentionObserver, type resolveProject } from './helpers.js'
import { projectQueryClassifier } from './mention-share-inputs.js'
import { activeMeasurementPlan } from './measurement-overview.js'

type Project = ReturnType<typeof resolveProject>

/** One query-string value, trimmed; null when absent. Refuses a repeated or empty value. */
export function optionalQueryString(query: Record<string, unknown>, name: string): string | null {
  const value = query[name]
  if (value === undefined) return null
  if (typeof value !== 'string' || value.trim() === '') throw validationError(`"${name}" must be one non-empty value`)
  return value.trim()
}

export function refuseUnknownQueryParams(query: Record<string, unknown>, known: ReadonlySet<string>): void {
  for (const key of Object.keys(query)) {
    if (!known.has(key)) throw validationError(`Unknown query parameter "${key}"`)
  }
}

/** A short digest of JSON-serializable values, for cursor checks. */
export function cursorDigest(basis: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(basis)).digest('hex').slice(0, 16)
}

/** A paging cursor bound to the filters it was issued for. */
export function encodePageCursor(basis: unknown, offset: number): string {
  return Buffer.from(JSON.stringify({ v: 1, offset, check: cursorDigest([basis, offset]) })).toString('base64url')
}

export function decodePageCursor(raw: string, basis: unknown): number {
  try {
    const body = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { v?: unknown; offset?: unknown; check?: unknown }
    if (body.v === 1 && typeof body.offset === 'number' && Number.isInteger(body.offset) && body.offset >= 0
      && body.check === cursorDigest([basis, body.offset])) {
      return body.offset
    }
  } catch {
    // fall through to the refusal below
  }
  throw validationError('"cursor" belongs to a read with different filters. Pass the nextCursor of the previous page with the same filters.')
}

export interface CitedPagesScope {
  window: MetricsWindow
  provider: string | null
  queryClass: QueryClassFilter
  /** Only answers to this query, as the caller wrote it; null for every query. */
  query: string | null
  newInLatest: boolean
  sort: CitationUrlSort
}

/**
 * What a paging cursor is bound to: the read's filters, plus the query when
 * one is set. A read without `query` binds to exactly the filters it always
 * did, so a cursor issued before the filter existed still pages.
 */
export function citedPagesCursorBasis<T extends object>(filters: T, query: string | null): T | (T & { query: string }) {
  return query === null ? filters : { ...filters, query: normalizeQueryText(query) }
}

/** The scope parameters every cited-page read shares: `window`, `provider`, `queryClass`, `query`, `newInLatest`, `sort`. */
export function parseCitedPagesScope(query: Record<string, unknown>): CitedPagesScope {
  const windowParsed = metricsWindowSchema.safeParse(optionalQueryString(query, 'window') ?? 'all')
  if (!windowParsed.success) throw validationError(`"window" must be one of: ${metricsWindowSchema.options.join(', ')}`)

  const provider = optionalQueryString(query, 'provider')

  const queryClassParsed = queryClassFilterSchema.safeParse(optionalQueryString(query, 'queryClass') ?? 'all')
  if (!queryClassParsed.success) throw validationError(`"queryClass" must be one of: ${queryClassFilterSchema.options.join(', ')}`)

  const newInLatestParam = optionalQueryString(query, 'newInLatest')
  if (newInLatestParam !== null && !['true', 'false', '1', '0'].includes(newInLatestParam)) {
    throw validationError('"newInLatest" must be true or false')
  }

  const sortParsed = citationUrlSortSchema.safeParse(optionalQueryString(query, 'sort') ?? 'answers')
  if (!sortParsed.success) throw validationError(`"sort" must be one of: ${citationUrlSortSchema.options.join(', ')}`)

  return {
    window: windowParsed.data,
    provider,
    queryClass: queryClassParsed.data,
    query: optionalQueryString(query, 'query'),
    newInLatest: newInLatestParam === 'true' || newInLatestParam === '1',
    sort: sortParsed.data,
  }
}

export function parsePageLimit(query: Record<string, unknown>, defaultLimit: number, maxLimit: number): number {
  const limitParam = optionalQueryString(query, 'limit')
  const limit = limitParam === null ? defaultLimit : parseDecimalInteger(limitParam)
  if (limit === null || !Number.isSafeInteger(limit) || limit < 1 || limit > maxLimit) {
    throw validationError(`"limit" must be an integer from 1 to ${maxLimit}`)
  }
  return limit
}

/** One stored answer with at least one captured page. */
export interface CitedPagesAnswer {
  /** The stored answer's id. */
  id: string
  runId: string
  provider: string
  /** The tracked query's current text, or `''` when the answer has none. */
  query: string
  /** Whether the answer's text mentions the brand; null when it was never checked. */
  mentioned: boolean | null
  /** Each cited page written one way (`canonicalCitedUrl`), with the links as the answer cited them. */
  pages: Map<string, string[]>
  /**
   * Set only by a scan asked to `classify`: the answer's query classes (one,
   * or both on an Advanced answer whose query is assigned with each), or null
   * when its query has no class.
   */
  classes?: ReadonlySet<QueryClass> | null
}

/** Answers counted in `answerTotal`, by query class; set only by a scan asked to `classify`. */
export interface CitedPagesClassTotals {
  nonBrand: number
  branded: number
  unclassified: number
  /** Answers counted in both `nonBrand` and `branded`. */
  both: number
}

export interface CitedPagesTimeline {
  sweeps: number
  firstSeenAt: string
  firstRunId: string
  lastSeenAt: string
  lastRunId: string
  newInLatest: boolean
  citedInLatest: boolean
}

export interface CitedPagesScan {
  /** The query the scan was narrowed to, as tracked or as its answers store it; null for every query. */
  query: string | null
  /** The latest sweep in scope, or null when no sweep is. */
  latestRun: { id: string; createdAt: string } | null
  /** Sweeps in scope. A multi-location sweep is one sweep. */
  runCount: number
  /** The runs in scope, newest first, each with the plan revision it measured (null for a run of no plan). */
  runs: ReadonlyArray<{ id: string; measurementPlanVersionId: string | null }>
  /** Every run in the window, as `runs` lists them, before `providers` narrows them to one engine's. */
  windowRuns: ReadonlyArray<{ id: string; measurementPlanVersionId: string | null }>
  /** Answers whose engine returns sources and whose pages were captured, with or without a page. */
  answerTotal: number
  sweepsWithPages: number
  answersPagesNotCaptured: number
  answersPagesIncomplete: number
  unclassifiedAnswers: number
  /** How a scan asked to `classify` put answers in a class; null otherwise. */
  queryClassBasis: TrafficPagesQueryClassBasis | null
  /** Set only by a scan asked to `classify`. */
  classTotals: CitedPagesClassTotals | null
  /** The answers that cite at least one page. */
  answers: CitedPagesAnswer[]
  /** First and last sweep of a page, from the runs whose answers cite it. */
  timeline: (runIds: ReadonlySet<string>) => CitedPagesTimeline
}

/**
 * The stored answers a cited-page read counts, and the pages each one cites.
 * The same run selection as the sources read: completed or partial sweeps,
 * never probes, measured whole, inside the window. An engine that returns no
 * sources is left out; an answer stored before page capture existed is counted
 * apart, because which pages it cited is unknown, not "none".
 *
 * With `query`, only that query's answers are read, so every count is the
 * query's own. The text must be a query the project tracks or one a stored
 * answer in scope carries: a text that is neither is refused, because zeros
 * for a misspelled query would read as "its answers cite nothing".
 */
export function scanCitedPages(
  app: FastifyInstance,
  project: Project,
  scope: Pick<CitedPagesScope, 'window' | 'provider' | 'queryClass'> & {
    query?: string | null
    ownedUrlPrefixes?: readonly string[]
    /** Sweeps created at or after `since` and before `until` (ISO instants), in place of `window`. */
    range?: { since: string; until: string }
    /**
     * Put every answer in its query class (`CitedPagesAnswer.classes`) instead
     * of filtering by one, with `queryClass` left at `all`. A project that
     * cannot classify is not refused: its answers have no class.
     */
    classify?: boolean
    /**
     * One engine's providers: only their answers, and only the sweeps that
     * hold one, so `latestRun`, `runCount` and `runs` are the engine's own.
     * An empty list reads no sweep. `provider` instead keeps every sweep and
     * narrows the answers only.
     */
    providers?: readonly string[] | null
  },
): CitedPagesScan {
  const { provider, queryClass } = scope
  const providers = scope.providers ? new Set(scope.providers) : null
  const classify = scope.classify === true
  if (classify && queryClass !== queryClassFilterSchema.enum.all) throw new Error('A classifying scan reads every class; leave queryClass at all.')
  const queryFilter = scope.query ?? null
  const queryKey = queryFilter === null ? null : normalizeQueryText(queryFilter)
  // The tracked spelling of the query, when the project tracks it.
  let matchedQuery = queryKey === null
    ? null
    : app.db
      .select({ query: queries.query })
      .from(queries)
      .where(eq(queries.projectId, project.id))
      .all()
      .find((row) => normalizeQueryText(row.query) === queryKey)?.query ?? null
  const refuseUnknownQuery = () => validationError(
    `"query" matches no query this project tracks and no stored answer in this window: ${JSON.stringify(queryFilter)}. `
    + 'Pass the exact text of one query, as the query list shows it.',
  )
  const cutoff = windowCutoff(scope.window)
  const range = scope.range ?? null
  const inScope = (createdAt: string) => range
    ? createdAt >= range.since && createdAt < range.until
    : !cutoff || createdAt >= cutoff
  const windowRuns = app.db
    .select()
    .from(runs)
    .where(and(eq(runs.projectId, project.id), eq(runs.kind, RunKinds['answer-visibility']), notProbeRun()))
    .orderBy(desc(runs.createdAt), desc(runs.id))
    .all()
    .filter((run) => run.status === RunStatuses.completed || run.status === RunStatuses.partial)
    // The window before completeness: `measuredWhole` reads a sweep's slots,
    // which would otherwise happen for every sweep the project ever ran.
    .filter((run) => inScope(run.createdAt))
    .filter((run) => measuredWhole(app.db, run))
  const answeredByProviders = providers === null || providers.size === 0 || windowRuns.length === 0
    ? null
    : new Set(app.db
      .selectDistinct({ runId: querySnapshots.runId })
      .from(querySnapshots)
      .where(and(inArray(querySnapshots.runId, windowRuns.map((run) => run.id)), inArray(querySnapshots.provider, [...providers])))
      .all()
      .map((row) => row.runId))
  const scopeRuns = providers === null
    ? windowRuns
    : windowRuns.filter((run) => answeredByProviders?.has(run.id) === true)
  const runRef = (run: (typeof windowRuns)[number]) => ({ id: run.id, measurementPlanVersionId: run.measurementPlanVersionId ?? null })

  if (scopeRuns.length === 0) {
    if (queryKey !== null && matchedQuery === null) throw refuseUnknownQuery()
    return {
      query: matchedQuery,
      latestRun: null, runCount: 0, runs: [], windowRuns: windowRuns.map(runRef), answerTotal: 0, sweepsWithPages: 0, answersPagesNotCaptured: 0,
      answersPagesIncomplete: 0, unclassifiedAnswers: 0, answers: [],
      // No sweep, so no answer to classify: the basis is the project's, so a
      // reader still learns whether it can split by class at all.
      queryClassBasis: classify ? classificationBasis(app, project) : null,
      classTotals: classify ? { nonBrand: 0, branded: 0, unclassified: 0, both: 0 } : null,
      timeline: () => { throw new Error('No sweep is in scope, so no page has a timeline.') },
    }
  }

  // A sweep is a group of runs started together (a multi-location sweep is
  // several runs); newest first. Pages are counted per sweep, never per run.
  const sweepGroups = groupRunsByCreatedAt(scopeRuns)
  const latestGroup = sweepGroups[0] ?? []
  const latestRepresentative = pickGroupRepresentative(latestGroup) ?? scopeRuns[0]!
  const sweepOf = new Map<string, number>()
  sweepGroups.forEach((group, index) => {
    for (const run of group) sweepOf.set(run.id, index)
  })
  const runCreatedAt = new Map(scopeRuns.map((run) => [run.id, run.createdAt]))

  // Same class rule as the sources read: a published v2 plan classifies by
  // each run's frozen assignments; otherwise the brand classifier reads the
  // query text.
  const splitByClass = queryClass !== 'all'
  const needClasses = splitByClass || classify
  const planClassified = needClasses && classifiesByPlanAssignments(app, project.id)
  const classifyQueryText = needClasses && !planClassified ? projectQueryClassifier(project) : null
  if (splitByClass && !planClassified && !classifyQueryText) {
    throw validationError(`Query class "${queryClass}" needs a brand name or alias on this project. Add one, or omit queryClass.`)
  }
  const planClasses = planClassified ? planQueryClassesByRun(app.db, project.id, scopeRuns) : null
  const classesOf = (runId: string, measurementExecutionId: string | null, queryText: string): ReadonlySet<QueryClass> | undefined => planClasses
    ? measurementExecutionId ? planClasses.get(runId)?.get(measurementExecutionId) : undefined
    : classifyQueryText && queryText.trim() ? new Set([classifyQueryText(queryText)]) : undefined
  const classTotals: CitedPagesClassTotals | null = classify ? { nonBrand: 0, branded: 0, unclassified: 0, both: 0 } : null

  const snapshots = app.db
    .select({
      id: querySnapshots.id,
      runId: querySnapshots.runId,
      query: queries.query,
      queryText: querySnapshots.queryText,
      provider: querySnapshots.provider,
      citationState: querySnapshots.citationState,
      retrievalStatus: querySnapshots.retrievalStatus,
      citedDomains: querySnapshots.citedDomains,
      citedUrls: querySnapshots.citedUrls,
      measurementExecutionId: querySnapshots.measurementExecutionId,
      answerText: querySnapshots.answerText,
      captureStatus: querySnapshots.captureStatus,
      answerMentioned: querySnapshots.answerMentioned,
      mentionIdentity: querySnapshots.mentionIdentity,
    })
    .from(querySnapshots)
    .leftJoin(queries, eq(querySnapshots.queryId, queries.id))
    .where(inArray(querySnapshots.runId, scopeRuns.map((run) => run.id)))
    .all()

  const mentionOf = snapshotMentionObserver(project)
  const answers: CitedPagesAnswer[] = []
  let answerTotal = 0
  let unclassifiedAnswers = 0
  let answersPagesNotCaptured = 0
  let answersPagesIncomplete = 0
  const sweepsWithPages = new Set<number>()

  for (const snap of snapshots) {
    const queryText = snap.query ?? snap.queryText ?? ''
    if (queryKey !== null) {
      if (normalizeQueryText(queryText) !== queryKey) continue
      matchedQuery ??= queryText.trim()
    }
    if (provider !== null && snap.provider !== provider) continue
    if (providers !== null && !providers.has(snap.provider)) continue
    const classes = needClasses ? classesOf(snap.runId, snap.measurementExecutionId, queryText) : undefined
    if (splitByClass) {
      if (!classes || classes.size === 0) {
        unclassifiedAnswers += 1
        continue
      }
      if (!classes.has(queryClass)) continue
    }
    if (!isCitationStateMeasured(readCitationState(snap))) continue
    // Stored before page capture existed: which pages it cited is unknown,
    // which is not the same as citing none. Counting it would make the
    // first sweep with captured pages read as all new.
    if (snap.captureStatus === null) {
      answersPagesNotCaptured += 1
      continue
    }
    if (snap.captureStatus !== 'complete') answersPagesIncomplete += 1
    answerTotal += 1
    sweepsWithPages.add(sweepOf.get(snap.runId)!)
    const answerClasses = classes && classes.size > 0 ? classes : null
    if (classTotals) {
      if (!answerClasses) classTotals.unclassified += 1
      else {
        if (answerClasses.has(QueryClasses['non-brand'])) classTotals.nonBrand += 1
        if (answerClasses.has(QueryClasses.branded)) classTotals.branded += 1
        if (answerClasses.size > 1) classTotals.both += 1
      }
    }

    const pages = new Map<string, string[]>()
    for (const raw of snap.citedUrls ?? []) {
      if (typeof raw !== 'string') continue
      const url = canonicalCitedUrl(raw, scope.ownedUrlPrefixes)
      if (!url || isProviderInfraDomain(url)) continue
      const cited = pages.get(url)
      if (cited) cited.push(raw)
      else pages.set(url, [raw])
    }
    if (pages.size === 0) continue
    answers.push({
      id: snap.id, runId: snap.runId, provider: snap.provider, query: queryText, mentioned: mentionOf(snap), pages,
      ...(classify ? { classes: answerClasses } : {}),
    })
  }

  // Oldest first, ties by id, so first and last are stable.
  const runOrder = (a: string, b: string) => {
    const at = runCreatedAt.get(a)!
    const bt = runCreatedAt.get(b)!
    return at < bt ? -1 : at > bt ? 1 : a < b ? -1 : a > b ? 1 : 0
  }
  if (queryKey !== null && matchedQuery === null) throw refuseUnknownQuery()

  // Something to be new against: a sweep older than the latest that captured pages.
  const earlierSweepWithPages = [...sweepsWithPages].some((sweep) => sweep > 0)

  return {
    query: matchedQuery,
    latestRun: { id: latestRepresentative.id, createdAt: latestRepresentative.createdAt },
    runCount: sweepGroups.length,
    runs: scopeRuns.map(runRef),
    windowRuns: windowRuns.map(runRef),
    answerTotal,
    sweepsWithPages: sweepsWithPages.size,
    answersPagesNotCaptured,
    answersPagesIncomplete,
    unclassifiedAnswers,
    queryClassBasis: classify
      ? planClassified
        ? TrafficPagesQueryClassBases['plan-assignments']
        : classifyQueryText ? TrafficPagesQueryClassBases['brand-names'] : TrafficPagesQueryClassBases.unavailable
      : null,
    classTotals,
    answers,
    timeline: (runIds) => {
      const ordered = [...runIds].sort(runOrder)
      const firstRunId = ordered[0]!
      const lastRunId = ordered[ordered.length - 1]!
      const sweeps = new Set(ordered.map((id) => sweepOf.get(id)!))
      const citedInLatest = sweeps.has(0)
      return {
        sweeps: sweeps.size,
        firstSeenAt: runCreatedAt.get(firstRunId)!,
        firstRunId,
        lastSeenAt: runCreatedAt.get(lastRunId)!,
        lastRunId,
        newInLatest: citedInLatest && sweeps.size === 1 && earlierSweepWithPages,
        citedInLatest,
      }
    },
  }
}

/**
 * Whether the project's answers are classed by a published v2 plan's frozen
 * assignments. One check, so the scan and the basis it reports never disagree.
 */
function classifiesByPlanAssignments(app: FastifyInstance, projectId: string): boolean {
  return activeMeasurementPlan(app.db, projectId)?.plan.schemaVersion === MEASUREMENT_PLAN_V2_SCHEMA_VERSION
}

/** How a classifying scan of this project puts answers in a class, as `scanCitedPages` decides it. */
function classificationBasis(app: FastifyInstance, project: Project): TrafficPagesQueryClassBasis {
  if (classifiesByPlanAssignments(app, project.id)) return TrafficPagesQueryClassBases['plan-assignments']
  return projectQueryClassifier(project) ? TrafficPagesQueryClassBases['brand-names'] : TrafficPagesQueryClassBases.unavailable
}

/** Counts by key, written as a record with the keys in text order. */
export function sortedCountRecord(counts: ReadonlyMap<string, number>): Record<string, number> {
  return Object.fromEntries([...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

/** Queries with their answer counts, most answers first, ties by text. */
export function rankedQueryCounts(counts: ReadonlyMap<string, number>): Array<{ query: string; answers: number }> {
  return [...counts]
    .map(([text, answers]) => ({ query: text, answers }))
    .sort((a, b) => b.answers - a.answers || (a.query < b.query ? -1 : a.query > b.query ? 1 : 0))
}

interface TimelineSortable {
  url: string
  answers: number
  firstSeenAt: string
  lastSeenAt: string
}

/** `answers`: most citing answers first, then most recently cited. `newest`: most recent first citation first. Ties by link. */
export function sortCitedPageEntries<T extends TimelineSortable>(entries: T[], sort: CitationUrlSort): T[] {
  const byUrlText = (a: T, b: T) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0)
  return entries.sort(sort === 'newest'
    ? (a, b) => (a.firstSeenAt < b.firstSeenAt ? 1 : a.firstSeenAt > b.firstSeenAt ? -1 : 0) || b.answers - a.answers || byUrlText(a, b)
    : (a, b) => b.answers - a.answers || (a.lastSeenAt < b.lastSeenAt ? 1 : a.lastSeenAt > b.lastSeenAt ? -1 : 0) || byUrlText(a, b))
}
