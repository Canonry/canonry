import {
  CitationStates,
  ProjectSearchTargetCitationStates,
  SearchHitKinds,
  type CitationState,
  type ProjectSearchTargetCitationState,
  type QueryClass,
  type SearchHitKind,
} from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat } from '../cli-error.js'
import { printJson } from '../cli-output.js'

const CITATION_STATE_LABEL: Record<CitationState, string> = {
  [CitationStates.cited]: 'cited',
  [CitationStates['not-cited']]: 'not-cited',
  [CitationStates['not-measured']]: 'citation not measured',
}

const TARGET_CITATION_STATE_LABEL: Record<ProjectSearchTargetCitationState, string> = {
  [ProjectSearchTargetCitationStates.cited]: 'cited',
  [ProjectSearchTargetCitationStates['not-cited']]: 'not-cited',
  [ProjectSearchTargetCitationStates['not-measured']]: 'citation not measured',
  [ProjectSearchTargetCitationStates.unchecked]: 'citation unchecked',
}

export async function searchProject(
  project: string,
  opts: {
    query: string
    limit?: number
    kinds?: readonly SearchHitKind[]
    targetKey?: string
    marketKey?: string
    provider?: string
    queryClass?: QueryClass
    format?: string
  },
): Promise<void> {
  const client = createApiClient()
  const result = await client.searchProject(project, {
    q: opts.query,
    limit: opts.limit,
    ...(opts.kinds !== undefined ? { kinds: opts.kinds } : {}),
    ...(opts.targetKey !== undefined ? { targetKey: opts.targetKey } : {}),
    ...(opts.marketKey !== undefined ? { marketKey: opts.marketKey } : {}),
    ...(opts.provider !== undefined ? { provider: opts.provider } : {}),
    ...(opts.queryClass !== undefined ? { queryClass: opts.queryClass } : {}),
  })

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`Search: "${result.query}" — ${result.totalHits} hit${result.totalHits === 1 ? '' : 's'}${result.truncated ? ' (truncated)' : ''}\n`)
  if (result.hits.length === 0) {
    console.log('  No matches.')
    return
  }
  for (const hit of result.hits) {
    switch (hit.kind) {
      case SearchHitKinds.snapshot: {
        const attribution = hit.measurement && hit.measurement.targets.length > 0
          ? hit.measurement.targets.map(t => `${t.label}: ${TARGET_CITATION_STATE_LABEL[t.citationState]}`).join('; ')
          : TARGET_CITATION_STATE_LABEL[hit.citationState]
        console.log(`  [snapshot] ${hit.query} (${hit.provider}, ${attribution}) — ${hit.matchedField}`)
        console.log(`    ${hit.snippet}`)
        // A probe's answer is evidence, never a tracked result, so the run is labelled.
        console.log(`    run=${hit.runId}${hit.probe ? ' (probe run)' : ''}  at ${hit.createdAt}`)
        break
      }
      case SearchHitKinds.insight: {
        const dismissed = hit.dismissed ? ' [dismissed]' : ''
        console.log(`  [insight ${hit.severity.toUpperCase()}] ${hit.type} — ${hit.title}${dismissed}`)
        console.log(`    ${hit.snippet}`)
        console.log(`    query=${hit.query}  at ${hit.createdAt}`)
        break
      }
      case SearchHitKinds.research: {
        const stateLabel = hit.citationState ? `, ${CITATION_STATE_LABEL[hit.citationState]}` : ''
        console.log(`  [research] ${hit.query} (${hit.provider}/${hit.model}${stateLabel}) — ${hit.matchedField}`)
        console.log(`    ${hit.snippet}`)
        console.log(`    researchRun=${hit.researchRunId}  at ${hit.createdAt}`)
        break
      }
      case SearchHitKinds.social: {
        const header = hit.title ?? hit.community ?? hit.externalUrl
        console.log(`  [social ${hit.platform}] ${header} — ${hit.matchedField}`)
        console.log(`    ${hit.snippet}`)
        console.log(`    url=${hit.externalUrl}  posted ${hit.postedAt}`)
        break
      }
      case SearchHitKinds.review: {
        const rating = hit.starRating !== null ? ` ${hit.starRating}★` : ''
        const who = hit.reviewerName ? ` by ${hit.reviewerName}` : ''
        console.log(`  [review${rating}]${who} (${hit.origin}) — ${hit.matchedField}`)
        console.log(`    ${hit.snippet}`)
        console.log(`    location=${hit.locationName}  at ${hit.createdAt}`)
        break
      }
      default: {
        const _exhaustive: never = hit
        // Graceful fallback if a newer server returns an unfamiliar hit kind.
        const unknown = _exhaustive as { kind?: unknown; id?: unknown; snippet?: unknown; createdAt?: unknown }
        const kindLabel = typeof unknown.kind === 'string' ? unknown.kind : 'unknown'
        const idLabel = typeof unknown.id === 'string' ? unknown.id : ''
        console.log(`  [${kindLabel}] ${idLabel}`)
        if (typeof unknown.snippet === 'string' && unknown.snippet.length > 0) {
          console.log(`    ${unknown.snippet}`)
        }
        if (typeof unknown.createdAt === 'string') {
          console.log(`    at ${unknown.createdAt}`)
        }
      }
    }
    console.log('')
  }
}
