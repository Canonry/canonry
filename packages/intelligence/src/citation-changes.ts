import { recordCoverage } from './query-coverage.js'
import { queryLocationKey, queryProviderKey, sameRunLocation, snapshotKey } from './snapshot-key.js'
import type { AnalysisResult, FirstCitation, Gain, ProviderPickup, Regression, RunData } from './types.js'

interface CitationDecision {
  gain: boolean
  loss: boolean
  first: boolean
  pickup: boolean
}

// A movement needs evidence in the same market. The published identity
// spans markets, so a citation moving from one market to another is stable.
function citationDecision(
  query: boolean | undefined, pair: boolean | undefined, current: boolean | null,
  queryWasCited: boolean, pairWasCited: boolean, pairNowCited: boolean,
): CitationDecision {
  const gain = pair === false && current === true && !pairWasCited
  return {
    gain,
    loss: pair === true && current === false && !pairNowCited,
    first: query === false && current === true && !queryWasCited,
    pickup: queryWasCited && gain,
  }
}

type Changes = Pick<AnalysisResult, 'gains' | 'regressions' | 'firstCitations' | 'providerPickups'>

// Compute both levels of coverage once for every detector. Include location
// even if the run label is stale and the snapshots carry the true location.
export function detectCitationChanges(currentRun: RunData, previousRun: RunData): Changes {
  const result: Changes = { gains: [], regressions: [], firstCitations: [], providerPickups: [] }
  if (!sameRunLocation(currentRun.location, previousRun.location)) return result

  const queries = new Map<string, boolean>()
  const pairs = new Map<string, boolean>()
  const urls = new Map<string, string | undefined>()
  const sweeps = new Map<string, string | undefined>()
  const citedQueries = new Set<string>()
  const citedPairs = new Set<string>()
  for (const snap of previousRun.snapshots) {
    const key = snapshotKey(snap)
    recordCoverage(queries, queryLocationKey(snap), snap.cited)
    recordCoverage(pairs, key, snap.cited)
    if (snap.cited === true) {
      urls.set(key, snap.citationUrl)
      sweeps.set(key, snap.runId)
      citedQueries.add(snap.query)
      citedPairs.add(queryProviderKey(snap))
    }
  }

  const stillCited = new Set<string>()
  for (const snap of currentRun.snapshots) {
    if (snap.cited === true) stillCited.add(queryProviderKey(snap))
  }
  const changed = new Set<string>()
  const seen = new Set<string>()
  for (const snap of currentRun.snapshots) {
    const key = snapshotKey(snap)
    const pair = queryProviderKey(snap)
    const change = citationDecision(
      queries.get(queryLocationKey(snap)), pairs.get(key), snap.cited,
      citedQueries.has(snap.query), citedPairs.has(pair), stillCited.has(pair),
    )
    if (change.loss && !changed.has(pair)) {
      changed.add(pair)
      result.regressions.push({
        query: snap.query, provider: snap.provider, previousCitationUrl: urls.get(key),
        previousRunId: sweeps.get(key) ?? previousRun.runId, currentRunId: currentRun.runId,
      })
    }
    if (change.gain && !changed.has(pair)) {
      changed.add(pair)
      result.gains.push({
        query: snap.query, provider: snap.provider, citationUrl: snap.citationUrl,
        snippet: snap.snippet, runId: currentRun.runId,
      })
    }
    if ((!change.first && !change.pickup) || seen.has(pair)) continue
    seen.add(pair)
    const citation = { query: snap.query, provider: snap.provider, citationUrl: snap.citationUrl, runId: currentRun.runId }
    if (change.first) result.firstCitations.push(citation)
    if (change.pickup) result.providerPickups.push(citation)
  }
  return result
}

export function detectGains(currentRun: RunData, previousRun: RunData): Gain[] {
  return detectCitationChanges(currentRun, previousRun).gains
}

export function detectRegressions(currentRun: RunData, previousRun: RunData): Regression[] {
  return detectCitationChanges(currentRun, previousRun).regressions
}

export function detectFirstCitations(currentRun: RunData, previousRun: RunData): FirstCitation[] {
  return detectCitationChanges(currentRun, previousRun).firstCitations
}

export function detectProviderPickups(currentRun: RunData, previousRun: RunData): ProviderPickup[] {
  return detectCitationChanges(currentRun, previousRun).providerPickups
}
