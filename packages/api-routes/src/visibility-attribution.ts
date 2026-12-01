import { normalizeQueryText } from '@canonry/canonry-contracts'

/** Minimal snapshot identity needed to attribute historical observations. */
export interface QueryAttributionSnapshot {
  queryId: string | null
  queryText: string | null
}

/** A query that is currently tracked by the project. */
export interface CurrentQuery {
  id: string
  query: string
}

export interface QueryAttribution {
  byId: Map<string, CurrentQuery>
  byText: Map<string, CurrentQuery>
}

/**
 * Build the current-query lookup used by historical visibility readers. The
 * text fallback is keyed by `normalizeQueryText`, the identity the catalog
 * dedups by and topic membership is keyed on: a query removed and added back
 * in another case is the same query, and its earlier answers stay its own.
 */
export function buildQueryAttribution(projectQueries: CurrentQuery[]): QueryAttribution {
  const byId = new Map<string, CurrentQuery>()
  const byText = new Map<string, CurrentQuery>()
  for (const q of projectQueries) {
    byId.set(q.id, q)
    byText.set(normalizeQueryText(q.query), q)
  }
  return { byId, byText }
}

/** Resolve by stable id first, then by the preserved snapshot text (normalized) for replaced queries. */
export function resolveCurrentQuery(
  attribution: QueryAttribution,
  snap: QueryAttributionSnapshot,
): CurrentQuery | undefined {
  if (snap.queryId && attribution.byId.has(snap.queryId)) return attribution.byId.get(snap.queryId)
  if (snap.queryText) return attribution.byText.get(normalizeQueryText(snap.queryText))
  return undefined
}
