import { parseJsonColumn } from '@canonry/canonry-db'
import type { GroundingSource } from '@canonry/canonry-contracts'

/**
 * The sources and web searches an engine returned with one answer, read from
 * the stored raw response. Tolerant of any stored shape: a value that is not
 * the expected list reads as empty. A source's `title` is `''` when the engine
 * returned none.
 */
export function readStoredEvidence(rawResponse: string | null): {
  groundingSources: GroundingSource[]
  searchQueries: string[]
} {
  const parsed = parseJsonColumn<Record<string, unknown>>(rawResponse, {})
  const groundingSources = Array.isArray(parsed.groundingSources)
    ? parsed.groundingSources
      .filter((source): source is { uri: string; title?: string } =>
        typeof source === 'object' && source !== null && typeof (source as { uri?: unknown }).uri === 'string',
      )
      .map(source => ({ uri: source.uri, title: typeof source.title === 'string' ? source.title : '' }))
    : []
  const searchQueries = Array.isArray(parsed.searchQueries)
    ? parsed.searchQueries.filter((query): query is string => typeof query === 'string')
    : []
  return { groundingSources, searchQueries }
}
