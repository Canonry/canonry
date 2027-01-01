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
  /** By exact stored text. The `queries` table is unique on it, per project. */
  byText: Map<string, CurrentQuery>
  /**
   * By `normalizeQueryText`, holding only a key exactly one tracked query has.
   * Two tracked queries can differ only in case ("Root canal" and "root
   * canal"); their shared key is left out, so neither takes the other's answers.
   */
  byNormalizedText: Map<string, CurrentQuery>
}

/**
 * Build the current-query lookup that visibility stats and its by-topic rows,
 * visibility compare, the timeline and snapshot diff, the report-sweeps check,
 * and a run's answers in run detail and the setup read
 * (`createRemovedQueryResolver`) share, so they attribute an answer the same way.
 * The snapshot diff and the report-sweeps check read a frozen run's answers
 * through its frozen record instead.
 */
export function buildQueryAttribution(projectQueries: readonly CurrentQuery[]): QueryAttribution {
  const byId = new Map<string, CurrentQuery>()
  const byText = new Map<string, CurrentQuery>()
  const byKey = new Map<string, CurrentQuery[]>()
  for (const q of projectQueries) {
    byId.set(q.id, q)
    byText.set(q.query, q)
    const key = normalizeQueryText(q.query)
    const group = byKey.get(key)
    if (group) group.push(q)
    else byKey.set(key, [q])
  }
  const byNormalizedText = new Map<string, CurrentQuery>()
  for (const [key, group] of byKey) {
    if (group.length === 1) byNormalizedText.set(key, group[0]!)
  }
  return { byId, byText, byNormalizedText }
}

/**
 * The tracked query an answer belongs to: by its `query_id`; else, for an
 * answer whose query row was replaced or removed, by its stored text exactly;
 * else by that text with case and surrounding spaces ignored, when exactly one
 * tracked query matches (a query removed and added back in another case). An
 * answer that matches two tracked queries that way is attributed to neither,
 * like an answer that matches none.
 */
export function resolveCurrentQuery(
  attribution: QueryAttribution,
  snap: QueryAttributionSnapshot,
): CurrentQuery | undefined {
  if (snap.queryId) {
    const byId = attribution.byId.get(snap.queryId)
    if (byId) return byId
  }
  if (!snap.queryText) return undefined
  return attribution.byText.get(snap.queryText) ?? attribution.byNormalizedText.get(normalizeQueryText(snap.queryText))
}
