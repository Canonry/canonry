import type { FastifyInstance } from 'fastify'
import {
  categorizeSource,
  citedUrlHost,
  CITATION_URL_CATEGORY_HINT,
  CITATION_URLS_DEFAULT_LIMIT,
  CITATION_URLS_MAX_LIMIT,
  effectiveDomains,
  hostMatchesDomain,
  parseCitationUrlCategories,
  validationError,
  type CitationUrlEntry,
  type CitationUrlsResponse,
  type SourceCategory,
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
} from './cited-pages-scan.js'
import { resolveProject } from './helpers.js'

const KNOWN_PARAMS = new Set(['window', 'domain', 'category', 'provider', 'queryClass', 'query', 'newInLatest', 'sort', 'limit', 'cursor'])

interface UrlAggregate {
  url: string
  domain: string
  category: SourceCategory
  label: string
  answers: number
  answersMentioned: number
  answersMentionUnchecked: number
  providers: Map<string, number>
  queries: Map<string, number>
  runIds: Set<string>
}

/**
 * Cited pages, one row per page, from the stored source lists of the sweeps in
 * scope (see `scanCitedPages` for the run selection). It answers which
 * threads, posts and articles engines cite, when each first appeared, and which
 * ones the latest sweep cited for the first time.
 */
export async function citationUrlRoutes(app: FastifyInstance) {
  app.get<{ Params: { name: string }; Querystring: Record<string, unknown> }>('/projects/:name/citations/urls', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const query = request.query ?? {}
    refuseUnknownQueryParams(query, KNOWN_PARAMS)

    const scope = parseCitedPagesScope(query)

    const domainParam = optionalQueryString(query, 'domain')
    const domain = domainParam === null ? null : citedUrlHost(domainParam)
    if (domainParam !== null && !domain) throw validationError('"domain" must be a host such as reddit.com')

    const categoryParam = optionalQueryString(query, 'category')
    const categories = categoryParam === null ? [] : parseCitationUrlCategories(categoryParam)
    if (!categories) throw validationError(`"category" must be ${CITATION_URL_CATEGORY_HINT}`)

    const limit = parsePageLimit(query, CITATION_URLS_DEFAULT_LIMIT, CITATION_URLS_MAX_LIMIT)

    const cursorBasis = citedPagesCursorBasis({
      window: scope.window, domain, categories, provider: scope.provider, queryClass: scope.queryClass,
      newInLatest: scope.newInLatest, sort: scope.sort,
    }, scope.query)
    const cursorParam = optionalQueryString(query, 'cursor')
    const offset = cursorParam === null ? 0 : decodePageCursor(cursorParam, cursorBasis)

    const scan = scanCitedPages(app, project, { ...scope, ownedUrlPrefixes: project.ownedUrlPrefixes })
    const filters = {
      window: scope.window, domain, categories, provider: scope.provider, queryClass: scope.queryClass,
      query: scan.query, newInLatest: scope.newInLatest, sort: scope.sort,
    }

    const ownership = { domains: effectiveDomains(project), ownedUrlPrefixes: project.ownedUrlPrefixes }
    const byUrl = new Map<string, UrlAggregate>()
    for (const answer of scan.answers) {
      for (const url of answer.pages.keys()) {
        const { category, label, domain: host } = categorizeSource(url, ownership)
        if (domain !== null && !hostMatchesDomain(citedUrlHost(url) ?? host, domain)) continue
        if (categories.length > 0 && !categories.includes(category)) continue
        let agg = byUrl.get(url)
        if (!agg) {
          agg = {
            url, domain: host, category, label,
            answers: 0, answersMentioned: 0, answersMentionUnchecked: 0,
            providers: new Map(), queries: new Map(), runIds: new Set(),
          }
          byUrl.set(url, agg)
        }
        agg.answers += 1
        if (answer.mentioned === true) agg.answersMentioned += 1
        if (answer.mentioned === null) agg.answersMentionUnchecked += 1
        agg.providers.set(answer.provider, (agg.providers.get(answer.provider) ?? 0) + 1)
        if (answer.query) agg.queries.set(answer.query, (agg.queries.get(answer.query) ?? 0) + 1)
        agg.runIds.add(answer.runId)
      }
    }

    let entries: CitationUrlEntry[] = [...byUrl.values()].map((agg) => ({
      url: agg.url,
      domain: agg.domain,
      category: agg.category,
      label: agg.label,
      answers: agg.answers,
      answersMentioned: agg.answersMentioned,
      answersMentionUnchecked: agg.answersMentionUnchecked,
      providers: sortedCountRecord(agg.providers),
      queries: rankedQueryCounts(agg.queries),
      ...scan.timeline(agg.runIds),
    }))
    if (scope.newInLatest) entries = entries.filter((entry) => entry.newInLatest)
    sortCitedPageEntries(entries, scope.sort)

    const page = entries.slice(offset, offset + limit)
    const nextOffset = offset + page.length
    return {
      filters,
      latestRun: scan.latestRun,
      runCount: scan.runCount,
      answerTotal: scan.answerTotal,
      sweepsWithPages: scan.sweepsWithPages,
      answersPagesNotCaptured: scan.answersPagesNotCaptured,
      answersPagesIncomplete: scan.answersPagesIncomplete,
      unclassifiedAnswers: scan.unclassifiedAnswers,
      total: entries.length,
      returned: page.length,
      truncated: nextOffset < entries.length,
      nextCursor: nextOffset < entries.length ? encodePageCursor(cursorBasis, nextOffset) : null,
      urls: page,
    } satisfies CitationUrlsResponse
  })
}
