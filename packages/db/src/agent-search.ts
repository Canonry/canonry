import { sql } from 'drizzle-orm'
import type { DatabaseClient } from './client.js'
import { buildScopedFtsQuery } from './fts-query.js'

export type AgentSearchDocKind = 'memory' | 'session' | 'conversation'

export interface AgentSearchMatch {
  docKind: AgentSearchDocKind
  docId: string
  rank: number
  updatedAt: string
}

export interface AgentSearchIndexResult {
  matches: AgentSearchMatch[]
  hasMore: boolean
}

export interface SearchAgentIndexOptions {
  kinds: readonly AgentSearchDocKind[]
  limit: number
  offset?: number
}

const CONTENT_COLUMN_FILTER = '{title_text body_text}'

interface RawAgentFtsRow {
  docKind: string
  docId: string
  updatedAt: string
  rank: number
}

/**
 * Administrator-only full-text search across Aero's durable memory (`memory`),
 * active session (`session`), and archived conversations (`conversation`)
 * backed by `agent_search_fts`, ranked by weighted BM25 (key/title 4.0, body
 * 1.0), then `updated_at DESC`, then `doc_id ASC`.
 */
export function searchAgentIndex(
  db: DatabaseClient,
  projectId: string,
  rawQuery: string,
  opts: SearchAgentIndexOptions,
): AgentSearchIndexResult {
  if (opts.kinds.length === 0) {
    return { matches: [], hasMore: false }
  }
  const ftsQuery = buildScopedFtsQuery(projectId, rawQuery, CONTENT_COLUMN_FILTER)
  if (!ftsQuery) {
    return { matches: [], hasMore: false }
  }

  const limit = Math.max(1, Math.trunc(opts.limit))
  const offset = Math.max(0, Math.trunc(opts.offset ?? 0))
  const kindFilter = sql`AND d.doc_kind IN (${sql.join(opts.kinds.map(kind => sql`${kind}`), sql`, `)})`

  // Column weights follow `agent_search_fts`:
  //   0: project_id (0.0 — postings filter only)
  //   1: doc_kind (UNINDEXED, 0.0)
  //   2: doc_id (UNINDEXED, 0.0)
  //   3: title_text (4.0 — memory key or archived conversation title)
  //   4: body_text (1.0 — memory value or extracted user/assistant prose)
  const rows = db.all(sql`
    SELECT
      d.doc_kind AS docKind,
      d.doc_id AS docId,
      d.updated_at AS updatedAt,
      bm25(agent_search_fts, 0.0, 0.0, 0.0, 4.0, 1.0) AS rank
    FROM agent_search_fts
    JOIN agent_search_docs d ON d.doc_rowid = agent_search_fts.rowid
    WHERE agent_search_fts MATCH ${ftsQuery}
      AND d.project_id = ${projectId}
      ${kindFilter}
    ORDER BY rank ASC, d.updated_at DESC, d.doc_id ASC
    LIMIT ${limit + 1}
    OFFSET ${offset}
  `) as RawAgentFtsRow[]

  const hasMore = rows.length > limit
  const trimmed = hasMore ? rows.slice(0, limit) : rows
  const matches: AgentSearchMatch[] = trimmed.flatMap((row) => {
    if (row.docKind !== 'memory' && row.docKind !== 'session' && row.docKind !== 'conversation') return []
    return [{
      docKind: row.docKind,
      docId: row.docId,
      rank: row.rank,
      updatedAt: row.updatedAt,
    }]
  })

  return { matches, hasMore }
}
