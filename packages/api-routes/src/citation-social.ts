import crypto from 'node:crypto'
import { and, asc, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { citedSourceDetails, competitors, querySnapshots, sourceOwners, type DatabaseClient } from '@canonry/canonry-db'
import {
  canonicalCitedUrl,
  CITATION_URLS_DEFAULT_LIMIT,
  CITATION_URLS_MAX_LIMIT,
  CITED_SOCIAL_GROUP_LIMIT,
  CITED_SOCIAL_LOOKUP_DEFAULT_LIMIT,
  CITED_SOCIAL_OWNER_HINT,
  CITED_SOCIAL_PLATFORM_HINT,
  CitedSocialKinds,
  CitedSocialOwners,
  citedSocialLookupRequestSchema,
  citedSourceKey,
  cleanCitedSourceText,
  cleanCitedSourceTitle,
  isWholeSocialPlatformPattern,
  matchSourceOwner,
  normalizeCompetitorDomain,
  normalizeSourceOwnerPattern,
  notFound,
  parseCitedSocialOwners,
  parseCitedSocialPlatforms,
  parseCitedSocialUrl,
  redditThreadLinkTitle,
  resolveCitedSocialOwner,
  socialPlatformLabel,
  SocialPlatforms,
  SOURCE_OWNER_PATTERN_HINT,
  SourceOwners,
  sourceOwnerSetRequestSchema,
  validationError,
  type CitedSocialEntry,
  type CitedSocialGroup,
  type CitedSocialLookupResponse,
  type CitedSocialOwner,
  type CitedSocialRef,
  type CitedSocialResponse,
  type CitedSocialTitleSource,
  type SocialPlatform,
  type SourceOwner,
  type SourceOwnerDto,
  type SourceOwnersResponse,
} from '@canonry/canonry-contracts'
import {
  citedPagesCursorBasis,
  decodePageCursor,
  encodePageCursor,
  optionalQueryString,
  parseCitedPagesScope,
  parsePageLimit,
  rankedQueryCounts,
  refuseUnknownQueryParams,
  scanCitedPages,
  sortCitedPageEntries,
  sortedCountRecord,
  type CitedPagesAnswer,
} from './cited-pages-scan.js'
import { resolveProject, writeAuditLog } from './helpers.js'
import { readStoredEvidence } from './stored-evidence.js'
import { fetchYoutubeVideoRecord, type YoutubeOembedOptions, type YoutubeVideoRecord } from './youtube-oembed.js'

const KNOWN_PARAMS = new Set(['window', 'platform', 'owner', 'competitor', 'provider', 'queryClass', 'query', 'newInLatest', 'sort', 'limit', 'cursor'])

/** Stored answers read per query when collecting source titles. */
const TITLE_READ_BATCH = 200
/** Lookups in flight at once. */
const LOOKUP_CONCURRENCY = 4
/** One lookup call starts no new request after this long; the rest wait for the next call. */
const LOOKUP_TIME_BUDGET_MS = 60_000

const DetailStatuses = { found: 'found', unavailable: 'unavailable' } as const

export interface CitationSocialRoutesOptions {
  /** Replaces the network and the clock for the YouTube record lookup. Injected in tests. */
  citedSourceLookup?: YoutubeOembedOptions & { now?: () => number }
}

type SourceOwnerRow = typeof sourceOwners.$inferSelect
type DetailRow = typeof citedSourceDetails.$inferSelect

interface SocialAggregate {
  ref: CitedSocialRef
  /** A link to the page as an answer cited it, kept for the words a thread link carries. */
  citedAs: string
  answerIds: Set<string>
  answersMentioned: number
  answersMentionUnchecked: number
  providers: Map<string, number>
  queries: Map<string, number>
  runIds: Set<string>
}

interface SocialRow {
  aggregate: SocialAggregate
  detail: DetailRow | undefined
  account: CitedSocialGroup | null
  owner: CitedSocialOwner
  ownerCompetitor: string | null
  ownerPattern: string | null
  entry: Omit<CitedSocialEntry, 'title' | 'titleSource'>
}

/** The competitors a project tracks: each domain as stored, and as competitor domains are compared. */
function readTrackedCompetitors(app: FastifyInstance, projectId: string): Array<{ domain: string; key: string }> {
  return app.db
    .select({ domain: competitors.domain })
    .from(competitors)
    .where(eq(competitors.projectId, projectId))
    .all()
    .map((row) => ({ domain: row.domain, key: normalizeCompetitorDomain(row.domain) }))
}

/**
 * A competitor's source owner whose competitor the project no longer tracks.
 * It stays on record, because a competitor list is rewritten whole by apply
 * and the same competitor often comes back, and it decides nothing meanwhile.
 */
function isStaleSourceOwner(rule: Pick<SourceOwnerRow, 'owner' | 'competitorDomain'>, trackedKeys: ReadonlySet<string>): boolean {
  return rule.owner === SourceOwners.competitor
    && !(rule.competitorDomain !== null && trackedKeys.has(normalizeCompetitorDomain(rule.competitorDomain)))
}

function ownerRuleDto(row: SourceOwnerRow, trackedKeys: ReadonlySet<string>): SourceOwnerDto {
  return {
    id: row.id,
    pattern: row.pattern,
    owner: row.owner === SourceOwners.competitor ? SourceOwners.competitor : SourceOwners.own,
    competitorDomain: row.competitorDomain,
    stale: isStaleSourceOwner(row, trackedKeys),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * The stored source owner for a pattern: the pattern itself, or the
 * all-lowercase form version 7.141.0 stored a one-link pattern in, so setting
 * or removing that link by its real spelling reaches the row it already has.
 */
function findSourceOwner(db: Pick<DatabaseClient, 'select'>, projectId: string, pattern: string): SourceOwnerRow | undefined {
  const rows = db
    .select()
    .from(sourceOwners)
    .where(and(eq(sourceOwners.projectId, projectId), inArray(sourceOwners.pattern, [...new Set([pattern, pattern.toLowerCase()])])))
    .all()
  return rows.find((row) => row.pattern === pattern) ?? rows[0]
}

function readSourceOwners(app: FastifyInstance, projectId: string): Array<SourceOwnerRow & { owner: SourceOwner }> {
  return app.db
    .select()
    .from(sourceOwners)
    .where(eq(sourceOwners.projectId, projectId))
    .orderBy(asc(sourceOwners.pattern))
    .all()
    .map((row) => ({ ...row, owner: row.owner === SourceOwners.competitor ? SourceOwners.competitor : SourceOwners.own }))
}

/** The social links the answers cite, one aggregate per link written one way. */
function aggregateSocialPages(answers: readonly CitedPagesAnswer[], platforms: readonly SocialPlatform[]): SocialAggregate[] {
  const refs = new Map<string, CitedSocialRef | null>()
  const byUrl = new Map<string, SocialAggregate>()
  for (const answer of answers) {
    for (const [url, citedAs] of answer.pages) {
      let ref = refs.get(url)
      if (ref === undefined) {
        ref = parseCitedSocialUrl(url)
        refs.set(url, ref)
      }
      if (!ref || (platforms.length > 0 && !platforms.includes(ref.platform))) continue
      let aggregate = byUrl.get(url)
      if (!aggregate) {
        aggregate = {
          ref, citedAs: citedAs[0]!, answerIds: new Set(), answersMentioned: 0, answersMentionUnchecked: 0,
          providers: new Map(), queries: new Map(), runIds: new Set(),
        }
        byUrl.set(url, aggregate)
      }
      // Prefer a cited form that carries the thread's title words.
      if (!redditThreadLinkTitle(aggregate.citedAs)) {
        aggregate.citedAs = citedAs.find((link) => redditThreadLinkTitle(link) !== null) ?? aggregate.citedAs
      }
      aggregate.answerIds.add(answer.id)
      if (answer.mentioned === true) aggregate.answersMentioned += 1
      if (answer.mentioned === null) aggregate.answersMentionUnchecked += 1
      aggregate.providers.set(answer.provider, (aggregate.providers.get(answer.provider) ?? 0) + 1)
      if (answer.query) aggregate.queries.set(answer.query, (aggregate.queries.get(answer.query) ?? 0) + 1)
      aggregate.runIds.add(answer.runId)
    }
  }
  return [...byUrl.values()]
}

function isYoutubeVideo(ref: CitedSocialRef): boolean {
  return ref.platform === SocialPlatforms.youtube && ref.kind === CitedSocialKinds.video
}

/**
 * The title each engine returned with a cited link, for the rows on one page
 * of the response. Reads the stored raw response of only the answers that cite
 * those rows. The title most answers agree on wins; ties go to text order.
 */
function answerSourceTitles(app: FastifyInstance, rows: readonly SocialRow[]): Map<string, string> {
  const wanted = new Map(rows.map((row) => [row.aggregate.ref.url, row.aggregate.ref.platform]))
  const answerIds = [...new Set(rows.flatMap((row) => [...row.aggregate.answerIds]))]
  const votes = new Map<string, Map<string, number>>()
  for (let start = 0; start < answerIds.length; start += TITLE_READ_BATCH) {
    const stored = app.db
      .select({ rawResponse: querySnapshots.rawResponse })
      .from(querySnapshots)
      .where(inArray(querySnapshots.id, answerIds.slice(start, start + TITLE_READ_BATCH)))
      .all()
    for (const { rawResponse } of stored) {
      const seen = new Set<string>()
      for (const source of readStoredEvidence(rawResponse).groundingSources) {
        const url = canonicalCitedUrl(source.uri)
        const platform = url ? wanted.get(url) : undefined
        if (!url || !platform || seen.has(url)) continue
        const title = cleanCitedSourceTitle(source.title, platform)
        if (!title) continue
        seen.add(url)
        const counts = votes.get(url) ?? new Map<string, number>()
        counts.set(title, (counts.get(title) ?? 0) + 1)
        votes.set(url, counts)
      }
    }
  }
  const titles = new Map<string, string>()
  for (const [url, counts] of votes) {
    const [best] = [...counts].sort(([a, an], [b, bn]) => bn - an || (a < b ? -1 : a > b ? 1 : 0))
    titles.set(url, best![0])
  }
  return titles
}

function rowTitle(row: SocialRow, answerTitles: ReadonlyMap<string, string>): { title: string | null; titleSource: CitedSocialTitleSource | null } {
  if (row.detail?.status === DetailStatuses.found && row.detail.title) return { title: row.detail.title, titleSource: 'lookup' }
  const fromAnswer = answerTitles.get(row.aggregate.ref.url)
  if (fromAnswer) return { title: fromAnswer, titleSource: 'answer-source' }
  const fromLink = row.aggregate.ref.platform === SocialPlatforms.reddit && row.aggregate.ref.kind === CitedSocialKinds.thread
    ? redditThreadLinkTitle(row.aggregate.citedAs)
    : null
  return fromLink ? { title: fromLink, titleSource: 'link' } : { title: null, titleSource: null }
}

function unionSize(sets: Iterable<ReadonlySet<string>>): number {
  const union = new Set<string>()
  for (const set of sets) for (const value of set) union.add(value)
  return union.size
}

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

const OWNER_ORDER: readonly CitedSocialOwner[] = [CitedSocialOwners.own, CitedSocialOwners.competitor, CitedSocialOwners.other, CitedSocialOwners.unknown]

/**
 * Cited social links (threads, videos, posts, channels and communities), one
 * row per link, with who owns each, plus the project's source owners and the
 * lookup that stores a YouTube video's title and channel.
 */
export async function citationSocialRoutes(app: FastifyInstance, opts: CitationSocialRoutesOptions = {}) {
  app.get<{ Params: { name: string }; Querystring: Record<string, unknown> }>('/projects/:name/citations/social', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const query = request.query
    refuseUnknownQueryParams(query, KNOWN_PARAMS)

    const scope = parseCitedPagesScope(query)

    const platformParam = optionalQueryString(query, 'platform')
    const platforms = platformParam === null ? [] : parseCitedSocialPlatforms(platformParam)
    if (!platforms) throw validationError(`"platform" must be ${CITED_SOCIAL_PLATFORM_HINT}`)

    const ownerParam = optionalQueryString(query, 'owner')
    let owners = ownerParam === null ? [] : parseCitedSocialOwners(ownerParam)
    if (!owners) throw validationError(`"owner" must be ${CITED_SOCIAL_OWNER_HINT}`)

    const competitorParam = optionalQueryString(query, 'competitor')
    const competitor = competitorParam === null ? null : normalizeCompetitorDomain(competitorParam)
    if (competitorParam !== null && !competitor) throw validationError('"competitor" must be a tracked competitor\'s domain')
    if (competitor !== null) {
      if (owners.some((owner) => owner !== CitedSocialOwners.competitor)) {
        throw validationError('"competitor" reads one competitor\'s rows, so "owner" must be competitor or left out')
      }
      owners = [CitedSocialOwners.competitor]
    }

    const limit = parsePageLimit(query, CITATION_URLS_DEFAULT_LIMIT, CITATION_URLS_MAX_LIMIT)

    const cursorBasis = citedPagesCursorBasis({
      window: scope.window, platforms, owners, competitor, provider: scope.provider, queryClass: scope.queryClass,
      newInLatest: scope.newInLatest, sort: scope.sort,
    }, scope.query)
    const cursorParam = optionalQueryString(query, 'cursor')
    const offset = cursorParam === null ? 0 : decodePageCursor(cursorParam, cursorBasis)

    const scan = scanCitedPages(app, project, scope)
    const filters = {
      window: scope.window, platforms, owners, competitor, provider: scope.provider, queryClass: scope.queryClass,
      query: scan.query, newInLatest: scope.newInLatest, sort: scope.sort,
    }

    // A source owner whose competitor is no longer tracked decides nothing here.
    const trackedCompetitors = readTrackedCompetitors(app, project.id)
    const trackedKeys = new Set(trackedCompetitors.map((tracked) => tracked.key))
    const storedRules = readSourceOwners(app, project.id)
    const rules = storedRules.filter((rule) => !isStaleSourceOwner(rule, trackedKeys))
    const competitorsWithSourceOwner = new Set(
      rules.flatMap((rule) => (rule.owner === SourceOwners.competitor && rule.competitorDomain !== null ? [normalizeCompetitorDomain(rule.competitorDomain)] : [])),
    )
    const competitorsWithoutSourceOwner = trackedCompetitors
      .filter((tracked) => !competitorsWithSourceOwner.has(tracked.key))
      .map((tracked) => tracked.domain)
      .sort(byText)

    // Text stored before it was cleaned on write still reads clean.
    const details = new Map(
      app.db.select().from(citedSourceDetails).where(eq(citedSourceDetails.projectId, project.id)).all()
        .map((row) => [row.url, { ...row, title: cleanCitedSourceText(row.title), accountName: cleanCitedSourceText(row.accountName) }]),
    )

    let rows: SocialRow[] = aggregateSocialPages(scan.answers, platforms).map((aggregate) => {
      const { ref } = aggregate
      const detail = details.get(ref.url)
      const lookedUp = detail?.status === DetailStatuses.found && detail.accountKey
        ? { key: detail.accountKey, name: detail.accountName ?? detail.accountKey }
        : null
      const account = ref.account ?? lookedUp
      const resolved = resolveCitedSocialOwner(ref, rules, lookedUp?.key ?? null)
      const ownerCompetitor = resolved.rule?.owner === SourceOwners.competitor ? resolved.rule.competitorDomain : null
      return {
        aggregate,
        detail,
        account,
        owner: resolved.owner,
        ownerCompetitor,
        ownerPattern: resolved.rule?.pattern ?? null,
        entry: {
          url: ref.url,
          platform: ref.platform,
          platformLabel: socialPlatformLabel(ref.platform),
          kind: ref.kind,
          community: ref.community,
          account,
          owner: resolved.owner,
          ownerCompetitor,
          ownerPattern: resolved.rule?.pattern ?? null,
          answers: aggregate.answerIds.size,
          answersMentioned: aggregate.answersMentioned,
          answersMentionUnchecked: aggregate.answersMentionUnchecked,
          providers: sortedCountRecord(aggregate.providers),
          queries: rankedQueryCounts(aggregate.queries),
          ...scan.timeline(aggregate.runIds),
        },
      }
    })
    if (scope.newInLatest) rows = rows.filter((row) => row.entry.newInLatest)

    // Counted before the owner filters, so a read of one owner still says how
    // many rows could not be placed, and how many of those a lookup would fill.
    const unknownRows = rows.filter((row) => row.owner === CitedSocialOwners.unknown)
    const ownerUnknown = unknownRows.length
    const lookupPending = unknownRows.filter((row) => isYoutubeVideo(row.aggregate.ref) && !row.detail).length
    const lookupUnavailable = unknownRows
      .filter((row) => isYoutubeVideo(row.aggregate.ref) && row.detail?.status === DetailStatuses.unavailable).length

    if (owners.length > 0) rows = rows.filter((row) => owners.includes(row.owner))
    if (competitor !== null) rows = rows.filter((row) => row.ownerCompetitor !== null && normalizeCompetitorDomain(row.ownerCompetitor) === competitor)

    const platformRows = new Map<SocialPlatform, SocialRow[]>()
    const ownerRows = new Map<string, SocialRow[]>()
    const groupRows = new Map<string, { type: 'community' | 'account'; group: CitedSocialGroup; platform: SocialPlatform; rows: SocialRow[] }>()
    for (const row of rows) {
      const { ref } = row.aggregate
      platformRows.set(ref.platform, [...(platformRows.get(ref.platform) ?? []), row])
      const ownerKey = `${row.owner}\n${row.ownerCompetitor ?? ''}`
      ownerRows.set(ownerKey, [...(ownerRows.get(ownerKey) ?? []), row])
      for (const [type, group] of [['community', ref.community], ['account', row.account]] as const) {
        if (!group) continue
        const key = `${type}\n${group.key}`
        const existing = groupRows.get(key)
        if (existing) existing.rows.push(row)
        else groupRows.set(key, { type, group, platform: ref.platform, rows: [row] })
      }
    }
    const answersOf = (members: readonly SocialRow[]) => unionSize(members.map((row) => row.aggregate.answerIds))

    const byPlatform = [...platformRows]
      .map(([platform, members]) => ({ platform, label: socialPlatformLabel(platform), posts: members.length, answers: answersOf(members) }))
      .sort((a, b) => b.answers - a.answers || b.posts - a.posts || byText(a.platform, b.platform))
    const byOwner = [...ownerRows.values()]
      .map((members) => ({ owner: members[0]!.owner, competitor: members[0]!.ownerCompetitor, posts: members.length, answers: answersOf(members) }))
      .sort((a, b) => OWNER_ORDER.indexOf(a.owner) - OWNER_ORDER.indexOf(b.owner) || b.answers - a.answers || byText(a.competitor ?? '', b.competitor ?? ''))
    const groups = [...groupRows.values()]
      .map(({ type, group, platform, rows: members }) => {
        const rule = matchSourceOwner(rules, [group.key])
        return {
          type,
          key: group.key,
          name: group.name,
          platform,
          owner: rule ? rule.owner : CitedSocialOwners.other,
          ownerCompetitor: rule?.owner === SourceOwners.competitor ? rule.competitorDomain : null,
          posts: members.length,
          answers: answersOf(members),
        }
      })
      .sort((a, b) => b.answers - a.answers || b.posts - a.posts || byText(a.key, b.key))

    const sorted = sortCitedPageEntries(rows.map((row) => ({ ...row.entry, row })), scope.sort)
    const page = sorted.slice(offset, offset + limit)
    const answerTitles = answerSourceTitles(app, page.map((entry) => entry.row).filter((row) => !(row.detail?.status === DetailStatuses.found && row.detail.title)))
    const posts: CitedSocialEntry[] = page.map(({ row, ...entry }) => ({ ...entry, ...rowTitle(row, answerTitles) }))
    const nextOffset = offset + page.length

    return {
      filters,
      latestRun: scan.latestRun,
      runCount: scan.runCount,
      answerTotal: scan.answerTotal,
      answersCitingSocial: answersOf(rows),
      sweepsWithPages: scan.sweepsWithPages,
      answersPagesNotCaptured: scan.answersPagesNotCaptured,
      answersPagesIncomplete: scan.answersPagesIncomplete,
      unclassifiedAnswers: scan.unclassifiedAnswers,
      ownerUnknown,
      lookupPending,
      lookupUnavailable,
      competitorsWithoutSourceOwner,
      staleSourceOwners: storedRules.length - rules.length,
      byPlatform,
      byOwner,
      groups: groups.slice(0, CITED_SOCIAL_GROUP_LIMIT),
      groupTotal: groups.length,
      total: rows.length,
      returned: posts.length,
      truncated: nextOffset < rows.length,
      nextCursor: nextOffset < rows.length ? encodePageCursor(cursorBasis, nextOffset) : null,
      posts,
    } satisfies CitedSocialResponse
  })

  // POST /projects/:name/citations/social/lookup: store the title and channel
  // of cited YouTube videos that have no record yet. One request to YouTube's
  // public oEmbed endpoint per video, most cited first, bounded by `limit`.
  // With `retryUnavailable`, the videos stored as unavailable follow them.
  app.post<{ Params: { name: string }; Body: unknown }>('/projects/:name/citations/social/lookup', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = citedSocialLookupRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) throw validationError(parsed.error.issues[0]?.message ?? 'Invalid request body.')
    const limit = parsed.data.limit ?? CITED_SOCIAL_LOOKUP_DEFAULT_LIMIT

    const scan = scanCitedPages(app, project, { window: 'all', provider: null, queryClass: 'all' })
    const records = new Map(
      app.db
        .select({ url: citedSourceDetails.url, status: citedSourceDetails.status, fetchedAt: citedSourceDetails.fetchedAt })
        .from(citedSourceDetails)
        .where(eq(citedSourceDetails.projectId, project.id))
        .all()
        .map((row) => [row.url, row]),
    )
    // Most cited first.
    const videos = aggregateSocialPages(scan.answers, [SocialPlatforms.youtube])
      .filter((aggregate) => isYoutubeVideo(aggregate.ref))
      .sort((a, b) => b.answerIds.size - a.answerIds.size || byText(a.ref.url, b.ref.url))
    const pending = videos.filter((aggregate) => !records.has(aggregate.ref.url))
    // Least recently asked first, so repeated calls work through all of them.
    const storedUnavailable = videos
      .filter((aggregate) => records.get(aggregate.ref.url)?.status === DetailStatuses.unavailable)
      .sort((a, b) => byText(records.get(a.ref.url)!.fetchedAt, records.get(b.ref.url)!.fetchedAt))
    const batch = [...pending, ...(parsed.data.retryUnavailable === true ? storedUnavailable : [])].slice(0, limit)

    const clock = opts.citedSourceLookup?.now ?? Date.now
    const deadline = clock() + LOOKUP_TIME_BUDGET_MS
    const results: Array<{ url: string; record: YoutubeVideoRecord | null }> = []
    for (let start = 0; start < batch.length && clock() < deadline; start += LOOKUP_CONCURRENCY) {
      const group = await Promise.all(batch.slice(start, start + LOOKUP_CONCURRENCY).map(async ({ ref }) => {
        try {
          return { url: ref.url, record: await fetchYoutubeVideoRecord(ref.url, opts.citedSourceLookup) }
        } catch (err) {
          request.log.warn({ err, project: project.name }, 'cited source lookup failed')
          return { url: ref.url, record: null }
        }
      }))
      results.push(...group)
      // Every request in the group failed: YouTube is limiting or out of
      // reach, so asking about the rest now would only add to it.
      if (group.every((result) => result.record === null)) break
    }

    const now = new Date().toISOString()
    const stored = results.filter((result): result is { url: string; record: YoutubeVideoRecord } => result.record !== null)
    const found = stored.filter((result) => result.record.status === DetailStatuses.found).length
    const response: CitedSocialLookupResponse = {
      pending: pending.length,
      storedUnavailable: storedUnavailable.length,
      attempted: results.length,
      retried: results.filter((result) => records.has(result.url)).length,
      found,
      unavailable: stored.length - found,
      failed: results.length - stored.length,
      remaining: pending.length - stored.filter((result) => !records.has(result.url)).length,
    }
    if (stored.length > 0) {
      app.db.transaction((tx) => {
        for (const { url, record } of stored) {
          const channelUrl = record.status === DetailStatuses.found ? canonicalCitedUrl(record.channelUrl) : null
          const values = {
            platform: SocialPlatforms.youtube,
            status: record.status,
            title: record.status === DetailStatuses.found ? cleanCitedSourceText(record.title) : null,
            accountKey: channelUrl ? citedSourceKey(channelUrl) : null,
            accountName: record.status === DetailStatuses.found ? cleanCitedSourceText(record.channelName) : null,
            httpStatus: record.status === DetailStatuses.unavailable ? record.httpStatus : null,
            fetchedAt: now,
          }
          tx.insert(citedSourceDetails)
            .values({ id: crypto.randomUUID(), projectId: project.id, url, ...values })
            .onConflictDoUpdate({ target: [citedSourceDetails.projectId, citedSourceDetails.url], set: values })
            .run()
        }
        writeAuditLog(tx, {
          projectId: project.id,
          actor: 'api',
          action: 'cited-sources.looked-up',
          entityType: 'cited-source-details',
          diff: { attempted: response.attempted, retried: response.retried, found: response.found, unavailable: response.unavailable, failed: response.failed },
        })
      })
    }
    return response
  })

  app.get<{ Params: { name: string } }>('/projects/:name/source-owners', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const trackedKeys = new Set(readTrackedCompetitors(app, project.id).map((tracked) => tracked.key))
    const owners = readSourceOwners(app, project.id).map((row) => ownerRuleDto(row, trackedKeys))
    return { owners, total: owners.length } satisfies SourceOwnersResponse
  })

  // POST /projects/:name/source-owners: set who owns one page, channel or
  // community. Idempotent: the same pattern again replaces its owner.
  app.post<{ Params: { name: string }; Body: unknown }>('/projects/:name/source-owners', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = sourceOwnerSetRequestSchema.safeParse(request.body)
    if (!parsed.success) throw validationError(parsed.error.issues[0]?.message ?? 'Invalid request body.')
    const body = parsed.data

    const pattern = normalizeSourceOwnerPattern(body.pattern)
    if (!pattern) throw validationError(`"pattern" must be ${SOURCE_OWNER_PATTERN_HINT}`)
    if (isWholeSocialPlatformPattern(pattern)) {
      throw validationError(`"${pattern}" is a whole platform. Name the channel, community or profile, such as ${pattern}/@handle.`)
    }

    const trackedCompetitors = readTrackedCompetitors(app, project.id)
    let competitorDomain: string | null = null
    if (body.owner === SourceOwners.competitor) {
      if (!body.competitor) throw validationError('"competitor" is required with owner competitor: the domain of a competitor this project tracks')
      const wanted = normalizeCompetitorDomain(body.competitor)
      const tracked = trackedCompetitors.find((row) => row.key === wanted)
      if (!tracked) throw validationError(`"${body.competitor}" is not a competitor this project tracks. Add it first, then set its sources.`)
      competitorDomain = tracked.domain
    } else if (body.competitor) {
      throw validationError('"competitor" only applies with owner competitor')
    }

    const now = new Date().toISOString()
    const row = app.db.transaction((tx) => {
      const before = findSourceOwner(tx, project.id, pattern)
      if (before) {
        tx.update(sourceOwners)
          .set({ pattern, owner: body.owner, competitorDomain, updatedAt: now })
          .where(eq(sourceOwners.id, before.id))
          .run()
      } else {
        tx.insert(sourceOwners)
          .values({ id: crypto.randomUUID(), projectId: project.id, pattern, owner: body.owner, competitorDomain, createdAt: now, updatedAt: now })
          .onConflictDoUpdate({
            target: [sourceOwners.projectId, sourceOwners.pattern],
            set: { owner: body.owner, competitorDomain, updatedAt: now },
          })
          .run()
      }
      const saved = tx
        .select()
        .from(sourceOwners)
        .where(and(eq(sourceOwners.projectId, project.id), eq(sourceOwners.pattern, pattern)))
        .get()!
      if (!before || before.pattern !== saved.pattern || before.owner !== saved.owner || before.competitorDomain !== saved.competitorDomain) {
        writeAuditLog(tx, {
          projectId: project.id,
          actor: 'api',
          action: 'source-owners.set',
          entityType: 'source-owner',
          entityId: saved.id,
          diff: {
            pattern,
            owner: saved.owner,
            competitorDomain: saved.competitorDomain,
            ...(before
              ? { previous: { ...(before.pattern !== saved.pattern ? { pattern: before.pattern } : {}), owner: before.owner, competitorDomain: before.competitorDomain } }
              : {}),
          },
        })
      }
      return saved
    })
    return ownerRuleDto(row, new Set(trackedCompetitors.map((tracked) => tracked.key)))
  })

  app.delete<{ Params: { name: string }; Querystring: Record<string, unknown> }>('/projects/:name/source-owners', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const query = request.query
    refuseUnknownQueryParams(query, new Set(['pattern']))
    const patternParam = optionalQueryString(query, 'pattern')
    if (patternParam === null) throw validationError('"pattern" is required: the source owner to remove')
    const pattern = normalizeSourceOwnerPattern(patternParam)
    if (!pattern) throw validationError(`"pattern" must be ${SOURCE_OWNER_PATTERN_HINT}`)

    app.db.transaction((tx) => {
      const existing = findSourceOwner(tx, project.id, pattern)
      if (!existing) throw notFound('Source owner', pattern)
      tx.delete(sourceOwners).where(eq(sourceOwners.id, existing.id)).run()
      writeAuditLog(tx, {
        projectId: project.id,
        actor: 'api',
        action: 'source-owners.removed',
        entityType: 'source-owner',
        entityId: existing.id,
        diff: { pattern: existing.pattern, owner: existing.owner, competitorDomain: existing.competitorDomain },
      })
    })
    return reply.status(204).send()
  })
}
