import { CitationStates, isCitationStateMeasured, percentOf, type CitationState, type ScoreSummaryDto } from '@canonry/canonry-contracts'
import { gapTone } from './score-tones.js'

export interface GapQueryScoreSnapshot {
  queryId: string
  /** As read through `readCitationState`. */
  citationState: CitationState
  /** Tracked competitors present in source-list citation evidence. */
  citedCompetitorDomains: readonly string[]
  /** Tracked competitors present in answer prose. */
  mentionedCompetitorDomains: readonly string[]
  /** True when the project's brand/domain appears in the LLM answer text. */
  answerMentioned?: boolean | null
}

type GapEvidence = 'project' | 'competitor-only' | 'neither'

// A project hit settles the query across every provider. Competitor identities
// and multiplicity cannot change the count, so keep one state per query.
function addGapEvidence(previous: GapEvidence | undefined, project: boolean, rivalCount: number): GapEvidence {
  if (project || previous === 'project') return 'project'
  if (rivalCount > 0 || previous === 'competitor-only') return 'competitor-only'
  return 'neither'
}

function countGaps(queries: ReadonlyMap<string, GapEvidence>): number {
  let count = 0
  for (const evidence of queries.values()) {
    if (evidence === 'competitor-only') count++
  }
  return count
}

/**
 * Computes the "Citation Gaps" score gauge — tracked queries where a competitor
 * is cited but the project is not. A query counts as a gap when:
 *   1. No snapshot for that query has citationState='cited' for the project
 *   2. At least one snapshot cites a tracked competitor in source evidence
 *
 * The gauge value is the gap count itself (so the dashboard reads the magnitude
 * directly), with `progress` set to the 0–100 percentage of tracked queries
 * that are gaps, at wire precision.
 *
 * Only answers whose sources were checked count: an answer without sources
 * shows neither the project's citation nor a competitor's. A query with no
 * such answer is out of the denominator, and with none at all the gauge
 * reads "Not measured".
 */
export function buildGapQueryScore(
  snapshots: readonly GapQueryScoreSnapshot[],
): ScoreSummaryDto {
  const tooltip = 'Tracked queries where a competitor is cited in the latest run but your domain is not.'

  if (snapshots.length === 0) {
    return {
      label: 'Citation Gaps',
      value: 'No data',
      delta: 'Run a sweep first',
      tone: 'neutral',
      description: 'Run a visibility sweep to identify queries where competitors are cited and your domain is not.',
      tooltip,
      trend: [],
    }
  }

  const byQuery = new Map<string, GapEvidence>()
  for (const snap of snapshots) {
    if (!isCitationStateMeasured(snap.citationState)) continue
    byQuery.set(snap.queryId, addGapEvidence(
      byQuery.get(snap.queryId), snap.citationState === CitationStates.cited, snap.citedCompetitorDomains.length,
    ))
  }

  if (byQuery.size === 0) {
    return {
      label: 'Citation Gaps',
      value: 'Not measured',
      delta: 'No answer carries sources',
      tone: 'neutral',
      description: 'Your engines return no sources, so citation gaps are not measured.',
      tooltip,
      trend: [],
    }
  }

  const totalCount = byQuery.size
  const gapCount = countGaps(byQuery)
  const gapPhrase = gapCount === 1 ? 'query currently cites' : 'queries currently cite'

  return {
    label: 'Citation Gaps',
    value: `${gapCount}`,
    delta: `${gapCount} of ${totalCount} ${totalCount === 1 ? 'query' : 'queries'}`,
    tone: gapTone(gapCount, totalCount),
    description: gapCount > 0
      ? `${gapCount} tracked ${gapPhrase} competitors without citing your domain.`
      : 'No competitive citation gaps detected in the latest visibility run.',
    tooltip,
    trend: [],
    progress: percentOf(gapCount, totalCount) ?? 0,
  }
}

/**
 * Mirror of {@link buildGapQueryScore} on the mention signal. A query counts
 * as a mention gap when:
 *   1. No snapshot for that query has `answerMentioned=true` (your brand /
 *      domain never appears in the LLM answer prose)
 *   2. At least one snapshot mentions a tracked competitor in answer prose
 *
 * Reported alongside the citation gap because per AGENTS.md the two signals
 * are independent — a query can be cited but not mentioned (citation card
 * but no brand acknowledgement in the prose) or vice versa.
 */
export function buildMentionGapScore(
  snapshots: readonly GapQueryScoreSnapshot[],
): ScoreSummaryDto {
  const tooltip = 'Tracked queries where a competitor surfaces in the latest run but your brand / domain is not mentioned in the answer text.'

  if (snapshots.length === 0) {
    return {
      label: 'Mention Gaps',
      value: 'No data',
      delta: 'Run a sweep first',
      tone: 'neutral',
      description: 'Run a visibility sweep to identify queries where competitors are mentioned and your brand is not.',
      tooltip,
      trend: [],
    }
  }

  const byQuery = new Map<string, GapEvidence>()
  for (const snap of snapshots) {
    byQuery.set(snap.queryId, addGapEvidence(
      byQuery.get(snap.queryId), snap.answerMentioned === true, snap.mentionedCompetitorDomains.length,
    ))
  }

  const totalCount = byQuery.size
  const gapCount = countGaps(byQuery)
  const gapPhrase = gapCount === 1 ? 'query mentions' : 'queries mention'

  return {
    label: 'Mention Gaps',
    value: `${gapCount}`,
    delta: `${gapCount} of ${totalCount} ${totalCount === 1 ? 'query' : 'queries'}`,
    tone: gapTone(gapCount, totalCount),
    description: gapCount > 0
      ? `${gapCount} tracked ${gapPhrase} competitors but never your brand.`
      : 'No competitive mention gaps detected in the latest visibility run.',
    tooltip,
    trend: [],
    progress: percentOf(gapCount, totalCount) ?? 0,
  }
}
