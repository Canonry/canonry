import { CitationStates, isCitationStateMeasured, type CitationState } from '@canonry/canonry-contracts'

// Undefined means outside the denominator. A measured miss adds the query
// once and any hit remains a hit, even if a later provider misses.
function nextCoverage(previous: boolean | undefined, observation: boolean | null): boolean | undefined {
  if (observation === null) return previous
  return previous === true || observation
}

export function recordCoverage(queries: Map<string, boolean>, queryId: string, observation: boolean | null): void {
  const previous = queries.get(queryId)
  const next = nextCoverage(previous, observation)
  if (next !== undefined && previous !== next) queries.set(queryId, next)
}

export function recordCitation(queries: Map<string, boolean>, queryId: string, state: CitationState): void {
  recordCoverage(queries, queryId, isCitationStateMeasured(state) ? state === CitationStates.cited : null)
}

export function partialProviderRun(configured: number, present: number): boolean {
  return configured > 1 && present < configured
}
