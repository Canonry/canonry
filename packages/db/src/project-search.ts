import { sql } from 'drizzle-orm'
import type { SearchHitKind } from '@canonry/canonry-contracts'
import type { DatabaseClient } from './client.js'
import { buildScopedFtsQuery, extractWordTokens } from './fts-query.js'

export type ProjectSearchDocKind = SearchHitKind
export type ProjectSearchSnapshotField = 'answerText' | 'citedDomains' | 'citedUrls' | 'searchQueries' | 'query'
export type ProjectSearchInsightField = 'title' | 'query' | 'recommendation' | 'cause'
export type ProjectSearchResearchField = 'answerText' | 'citedDomains' | 'searchQueries' | 'query'
export type ProjectSearchSocialField = 'title' | 'contentText' | 'matchedQuery' | 'linkedUrls' | 'community' | 'author'
export type ProjectSearchReviewField = 'comment' | 'reply' | 'reviewer'

export type ProjectSearchMatch =
  | {
      docKind: 'snapshot'
      docId: string
      matchedField: ProjectSearchSnapshotField
      snippet: string
      rank: number
      createdAt: string
    }
  | {
      docKind: 'insight'
      docId: string
      matchedField: ProjectSearchInsightField
      snippet: string
      rank: number
      createdAt: string
    }
  | {
      docKind: 'research'
      docId: string
      matchedField: ProjectSearchResearchField
      snippet: string
      rank: number
      createdAt: string
    }
  | {
      docKind: 'social'
      docId: string
      matchedField: ProjectSearchSocialField
      snippet: string
      rank: number
      createdAt: string
    }
  | {
      docKind: 'review'
      docId: string
      matchedField: ProjectSearchReviewField
      snippet: string
      rank: number
      createdAt: string
    }

export interface ProjectSearchIndexResult {
  matches: ProjectSearchMatch[]
  truncated: boolean
}

export interface SearchProjectIndexOptions {
  limit: number
  /** Zero-based offset for direct paginated FTS5 reads. */
  offset?: number
  kinds?: readonly ProjectSearchDocKind[]
  /** Optional provider filter pushed down into SQL (`d.provider = ?`). */
  provider?: string
}

export interface ProjectSearchCandidate {
  docRowid: number
  docKind: ProjectSearchDocKind
  docId: string
  createdAt: string
  rank: number
}

export interface ScanProjectSearchCandidatesOptions {
  kinds?: readonly ProjectSearchDocKind[]
  /** Optional provider filter pushed down into SQL (`d.provider = ?`). */
  provider?: string
  /** Batch size pulled from the single open SQLite cursor per callback. */
  batchSize?: number
}

const SNIPPET_OPEN = '\uE000'
const SNIPPET_CLOSE = '\uE001'
const CONTENT_COLUMN_FILTER = '{query_text title_text body_text cited_domains cited_urls search_queries recommendation cause}'
const HIGHLIGHT_SPAN = new RegExp(`${SNIPPET_OPEN}([^${SNIPPET_CLOSE}]+)${SNIPPET_CLOSE}`, 'gu')

interface RawFtsRow {
  docRowid: number
  docKind: string
  docId: string
  createdAt: string
  rank: number
  queryText: string
  querySnippet: string
  titleSnippet: string
  bodySnippet: string
  citedDomainsSnippet: string
  citedUrlsSnippet: string
  searchQueriesSnippet: string
  recommendationSnippet: string
  causeSnippet: string
}

function distinctHighlightedTokenCount(snippet: string): number {
  if (!snippet.includes(SNIPPET_OPEN)) return 0
  const matched = new Set<string>()
  for (const match of snippet.matchAll(HIGHLIGHT_SPAN)) {
    for (const token of extractWordTokens(match[1]!.toLowerCase())) {
      matched.add(token)
    }
  }
  return matched.size
}

function cleanSnippet(snippet: string): string {
  return snippet.replaceAll(SNIPPET_OPEN, '').replaceAll(SNIPPET_CLOSE, '')
}

function pickBestField<Field extends string>(
  candidates: ReadonlyArray<{ field: Field; rawSnippet: string; resolvedSnippet?: string }>,
  fallback: { field: Field; snippet: string },
): { matchedField: Field; snippet: string } {
  let bestCount = 0
  let best: { matchedField: Field; snippet: string } | null = null
  for (const candidate of candidates) {
    const count = distinctHighlightedTokenCount(candidate.rawSnippet)
    // Strictly greater keeps the declared priority order on ties.
    if (count > bestCount) {
      bestCount = count
      best = {
        matchedField: candidate.field,
        snippet: candidate.resolvedSnippet ?? cleanSnippet(candidate.rawSnippet),
      }
    }
  }
  return best ?? { matchedField: fallback.field, snippet: fallback.snippet }
}

function resolveSnapshotField(row: RawFtsRow): { matchedField: ProjectSearchSnapshotField; snippet: string } {
  return pickBestField<ProjectSearchSnapshotField>(
    [
      { field: 'answerText', rawSnippet: row.bodySnippet },
      { field: 'citedDomains', rawSnippet: row.citedDomainsSnippet },
      { field: 'citedUrls', rawSnippet: row.citedUrlsSnippet },
      { field: 'searchQueries', rawSnippet: row.searchQueriesSnippet },
      { field: 'query', rawSnippet: row.querySnippet, resolvedSnippet: row.queryText },
    ],
    { field: 'query', snippet: row.queryText },
  )
}

function resolveInsightField(row: RawFtsRow): { matchedField: ProjectSearchInsightField; snippet: string } {
  return pickBestField<ProjectSearchInsightField>(
    [
      { field: 'title', rawSnippet: row.titleSnippet },
      { field: 'query', rawSnippet: row.querySnippet, resolvedSnippet: row.queryText },
      { field: 'recommendation', rawSnippet: row.recommendationSnippet },
      { field: 'cause', rawSnippet: row.causeSnippet },
    ],
    { field: 'cause', snippet: cleanSnippet(row.causeSnippet) },
  )
}

function resolveResearchField(row: RawFtsRow): { matchedField: ProjectSearchResearchField; snippet: string } {
  return pickBestField<ProjectSearchResearchField>(
    [
      { field: 'answerText', rawSnippet: row.bodySnippet },
      { field: 'citedDomains', rawSnippet: row.citedDomainsSnippet },
      { field: 'searchQueries', rawSnippet: row.searchQueriesSnippet },
      { field: 'query', rawSnippet: row.querySnippet, resolvedSnippet: row.queryText },
    ],
    { field: 'query', snippet: row.queryText },
  )
}

function resolveSocialField(row: RawFtsRow): { matchedField: ProjectSearchSocialField; snippet: string } {
  return pickBestField<ProjectSearchSocialField>(
    [
      { field: 'title', rawSnippet: row.titleSnippet },
      { field: 'contentText', rawSnippet: row.bodySnippet },
      { field: 'linkedUrls', rawSnippet: row.citedUrlsSnippet },
      { field: 'community', rawSnippet: row.citedDomainsSnippet },
      { field: 'author', rawSnippet: row.causeSnippet },
      { field: 'matchedQuery', rawSnippet: row.querySnippet, resolvedSnippet: row.queryText },
    ],
    { field: 'contentText', snippet: cleanSnippet(row.bodySnippet) },
  )
}

function resolveReviewField(row: RawFtsRow): { matchedField: ProjectSearchReviewField; snippet: string } {
  return pickBestField<ProjectSearchReviewField>(
    [
      { field: 'comment', rawSnippet: row.bodySnippet },
      { field: 'reply', rawSnippet: row.recommendationSnippet },
      { field: 'reviewer', rawSnippet: row.titleSnippet },
    ],
    { field: 'comment', snippet: cleanSnippet(row.bodySnippet) },
  )
}

function mapRawFtsRow(row: RawFtsRow): ProjectSearchMatch | null {
  if (row.docKind === 'snapshot') {
    const { matchedField, snippet } = resolveSnapshotField(row)
    return { docKind: 'snapshot', docId: row.docId, matchedField, snippet, rank: row.rank, createdAt: row.createdAt }
  }
  if (row.docKind === 'insight') {
    const { matchedField, snippet } = resolveInsightField(row)
    return { docKind: 'insight', docId: row.docId, matchedField, snippet, rank: row.rank, createdAt: row.createdAt }
  }
  if (row.docKind === 'research') {
    const { matchedField, snippet } = resolveResearchField(row)
    return { docKind: 'research', docId: row.docId, matchedField, snippet, rank: row.rank, createdAt: row.createdAt }
  }
  if (row.docKind === 'social') {
    const { matchedField, snippet } = resolveSocialField(row)
    return { docKind: 'social', docId: row.docId, matchedField, snippet, rank: row.rank, createdAt: row.createdAt }
  }
  if (row.docKind === 'review') {
    const { matchedField, snippet } = resolveReviewField(row)
    return { docKind: 'review', docId: row.docId, matchedField, snippet, rank: row.rank, createdAt: row.createdAt }
  }
  return null
}

/**
 * Single-pass streaming candidate scan over `project_search_fts` using one open
 * SQLite cursor (`stmt.iterate()`), with ZERO `snippet()` calls and ZERO
 * repeated `OFFSET` re-scans. Callers apply post-index filters (GBP review
 * dedup, Advanced Property attribution, query-class scope) per batch and return
 * `false` as soon as enough eligible winners are collected, then call
 * `hydrateProjectSearchSnippets` for only the winning rowids.
 */
export function scanProjectSearchCandidates(
  db: DatabaseClient,
  projectId: string,
  rawQuery: string,
  opts: ScanProjectSearchCandidatesOptions,
  onBatch: (batch: readonly ProjectSearchCandidate[]) => boolean,
): void {
  const ftsQuery = buildScopedFtsQuery(projectId, rawQuery, CONTENT_COLUMN_FILTER)
  if (!ftsQuery) return
  if (opts.kinds && opts.kinds.length === 0) return

  const batchSize = Math.max(1, Math.trunc(opts.batchSize ?? 50))
  const params: unknown[] = [ftsQuery, projectId]
  let kindClause = ''
  if (opts.kinds && opts.kinds.length > 0) {
    kindClause = `AND d.doc_kind IN (${opts.kinds.map(() => '?').join(', ')})`
    params.push(...opts.kinds)
  }
  let providerClause = ''
  const normalizedProvider = opts.provider?.trim().toLocaleLowerCase('en')
  if (normalizedProvider) {
    providerClause = 'AND d.provider = ?'
    params.push(normalizedProvider)
  }

  const stmt = db.$client.prepare(`
    SELECT
      d.doc_rowid AS docRowid,
      d.doc_kind AS docKind,
      d.doc_id AS docId,
      d.created_at AS createdAt,
      bm25(project_search_fts, 0.0, 0.0, 0.0, 4.0, 4.0, 1.0, 3.0, 2.0, 2.0, 2.5, 2.0) AS rank
    FROM project_search_fts
    JOIN project_search_docs d ON d.doc_rowid = project_search_fts.rowid
    WHERE project_search_fts MATCH ?
      AND d.project_id = ?
      ${kindClause}
      ${providerClause}
    ORDER BY rank ASC, d.created_at DESC, d.doc_id ASC
  `)

  const iter = stmt.iterate(...params) as IterableIterator<ProjectSearchCandidate>
  let batch: ProjectSearchCandidate[] = []
  try {
    for (const row of iter) {
      batch.push(row)
      if (batch.length >= batchSize) {
        const keepGoing = onBatch(batch)
        batch = []
        if (!keepGoing) return
      }
    }
    if (batch.length > 0) {
      onBatch(batch)
    }
  } finally {
    iter.return?.()
  }
}

/**
 * Computes FTS5 `snippet()` highlights and `matchedField` for ONLY the final
 * winning `docRowid`s (at most `limit`, <= 50) in a single query.
 */
export function hydrateProjectSearchSnippets(
  db: DatabaseClient,
  projectId: string,
  rawQuery: string,
  candidates: readonly ProjectSearchCandidate[],
): Map<number, ProjectSearchMatch> {
  const result = new Map<number, ProjectSearchMatch>()
  if (candidates.length === 0) return result
  const ftsQuery = buildScopedFtsQuery(projectId, rawQuery, CONTENT_COLUMN_FILTER)
  if (!ftsQuery) return result

  const rowids = candidates.map(c => c.docRowid)
  const rows = db.all(sql`
    SELECT
      d.doc_rowid AS docRowid,
      d.doc_kind AS docKind,
      d.doc_id AS docId,
      d.created_at AS createdAt,
      d.query_text AS queryText,
      bm25(project_search_fts, 0.0, 0.0, 0.0, 4.0, 4.0, 1.0, 3.0, 2.0, 2.0, 2.5, 2.0) AS rank,
      snippet(project_search_fts, 3, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 32) AS querySnippet,
      snippet(project_search_fts, 4, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 32) AS titleSnippet,
      snippet(project_search_fts, 5, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 28) AS bodySnippet,
      snippet(project_search_fts, 6, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 32) AS citedDomainsSnippet,
      snippet(project_search_fts, 7, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 32) AS citedUrlsSnippet,
      snippet(project_search_fts, 8, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 32) AS searchQueriesSnippet,
      snippet(project_search_fts, 9, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 28) AS recommendationSnippet,
      snippet(project_search_fts, 10, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 28) AS causeSnippet
    FROM project_search_fts
    JOIN project_search_docs d ON d.doc_rowid = project_search_fts.rowid
    WHERE project_search_fts MATCH ${ftsQuery}
      AND d.project_id = ${projectId}
      AND d.doc_rowid IN (${sql.join(rowids.map(id => sql`${id}`), sql`, `)})
  `) as RawFtsRow[]

  for (const row of rows) {
    const mapped = mapRawFtsRow(row)
    if (mapped) result.set(row.docRowid, mapped)
  }
  return result
}

/**
 * Full-text search across a project's indexed evidence (`snapshot`, `insight`,
 * `research`, `social`, `review`) using SQLite FTS5 (`project_search_fts`),
 * ordered by weighted BM25 relevance (most negative score first), then newest
 * `created_at`, then `doc_id`.
 */
export function searchProjectIndex(
  db: DatabaseClient,
  projectId: string,
  rawQuery: string,
  opts: SearchProjectIndexOptions,
): ProjectSearchIndexResult {
  const ftsQuery = buildScopedFtsQuery(projectId, rawQuery, CONTENT_COLUMN_FILTER)
  if (!ftsQuery) {
    return { matches: [], truncated: false }
  }
  if (opts.kinds && opts.kinds.length === 0) {
    return { matches: [], truncated: false }
  }

  const limit = Math.max(1, Math.trunc(opts.limit))
  const offset = Math.max(0, Math.trunc(opts.offset ?? 0))
  const kindFilter = opts.kinds && opts.kinds.length > 0
    ? sql`AND d.doc_kind IN (${sql.join(opts.kinds.map(kind => sql`${kind}`), sql`, `)})`
    : sql``
  const normalizedProvider = opts.provider?.trim().toLocaleLowerCase('en')
  const providerFilter = normalizedProvider
    ? sql`AND d.provider = ${normalizedProvider}`
    : sql``

  // Column weights follow the exact declaration order of `project_search_fts`:
  //   0: project_id (0.0 — postings filter only, zero ranking contribution)
  //   1: doc_kind (UNINDEXED, 0.0)
  //   2: doc_id (UNINDEXED, 0.0)
  //   3: query_text (4.0)
  //   4: title_text (4.0)
  //   5: body_text (1.0)
  //   6: cited_domains (3.0)
  //   7: cited_urls (2.0)
  //   8: search_queries (2.0)
  //   9: recommendation (2.5)
  //  10: cause (2.0)
  const rows = db.all(sql`
    SELECT
      d.doc_rowid AS docRowid,
      d.doc_kind AS docKind,
      d.doc_id AS docId,
      d.created_at AS createdAt,
      d.query_text AS queryText,
      bm25(project_search_fts, 0.0, 0.0, 0.0, 4.0, 4.0, 1.0, 3.0, 2.0, 2.0, 2.5, 2.0) AS rank,
      snippet(project_search_fts, 3, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 32) AS querySnippet,
      snippet(project_search_fts, 4, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 32) AS titleSnippet,
      snippet(project_search_fts, 5, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 28) AS bodySnippet,
      snippet(project_search_fts, 6, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 32) AS citedDomainsSnippet,
      snippet(project_search_fts, 7, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 32) AS citedUrlsSnippet,
      snippet(project_search_fts, 8, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 32) AS searchQueriesSnippet,
      snippet(project_search_fts, 9, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 28) AS recommendationSnippet,
      snippet(project_search_fts, 10, ${SNIPPET_OPEN}, ${SNIPPET_CLOSE}, '…', 28) AS causeSnippet
    FROM project_search_fts
    JOIN project_search_docs d ON d.doc_rowid = project_search_fts.rowid
    WHERE project_search_fts MATCH ${ftsQuery}
      AND d.project_id = ${projectId}
      ${kindFilter}
      ${providerFilter}
    ORDER BY rank ASC, d.created_at DESC, d.doc_id ASC
    LIMIT ${limit + 1}
    OFFSET ${offset}
  `) as RawFtsRow[]

  const truncated = rows.length > limit
  const trimmed = truncated ? rows.slice(0, limit) : rows
  const matches: ProjectSearchMatch[] = []

  for (const row of trimmed) {
    const mapped = mapRawFtsRow(row)
    if (mapped) matches.push(mapped)
  }

  return { matches, truncated }
}
