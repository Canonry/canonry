import { recordCoverage } from './query-coverage.js'
import { queryLocationKey, sameRunLocation, snapshotKey } from './snapshot-key.js'
import type { AnalysisResult, FirstCitation, Gain, ProviderPickup, Regression, RunData } from './types.js'

interface CitationDecision {
  gain: boolean
  loss: boolean
  first: boolean
  pickup: boolean
}

// Missing rows and answers without sources contribute no evidence. A first
// citation needs a measured query, a pickup needs this particular engine
// to have missed while a sibling cited. Only the former can be a new engine.
function citationDecision(query: boolean | undefined, pair: boolean | undefined, current: boolean | null): CitationDecision {
  return {
    gain: pair === false && current === true,
    loss: pair === true && current === false,
    first: query === false && current === true,
    pickup: query === true && pair === false && current === true,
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
  for (const snap of previousRun.snapshots) {
    const key = snapshotKey(snap)
    recordCoverage(queries, queryLocationKey(snap), snap.cited)
    recordCoverage(pairs, key, snap.cited)
    if (snap.cited === true) urls.set(key, snap.citationUrl)
  }

  const seen = new Set<string>()
  for (const snap of currentRun.snapshots) {
    const key = snapshotKey(snap)
    const change = citationDecision(queries.get(queryLocationKey(snap)), pairs.get(key), snap.cited)
    if (change.loss) {
      result.regressions.push({
        query: snap.query, provider: snap.provider, previousCitationUrl: urls.get(key),
        previousRunId: previousRun.runId, currentRunId: currentRun.runId,
      })
    }
    if (change.gain) {
      result.gains.push({
        query: snap.query, provider: snap.provider, citationUrl: snap.citationUrl,
        snippet: snap.snippet, runId: currentRun.runId,
      })
    }
    if ((!change.first && !change.pickup) || seen.has(key)) continue
    seen.add(key)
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
