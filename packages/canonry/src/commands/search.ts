import { CitationStates, SearchHitKinds, type CitationState, type SearchHitKind } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat } from '../cli-error.js'
import { printJson } from '../cli-output.js'

const CITATION_STATE_LABEL: Record<CitationState, string> = {
  [CitationStates.cited]: 'cited',
  [CitationStates['not-cited']]: 'not-cited',
  [CitationStates['not-measured']]: 'citation not measured',
}

export async function searchProject(
  project: string,
  opts: { query: string; limit?: number; kinds?: readonly SearchHitKind[]; format?: string },
): Promise<void> {
  const client = createApiClient()
  const result = await client.searchProject(project, {
    q: opts.query,
    limit: opts.limit,
    kinds: opts.kinds,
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
      case SearchHitKinds.snapshot:
        console.log(`  [snapshot] ${hit.query} (${hit.provider}, ${CITATION_STATE_LABEL[hit.citationState]}) — ${hit.matchedField}`)
        console.log(`    ${hit.snippet}`)
        console.log(`    run=${hit.runId}  at ${hit.createdAt}`)
        break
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
        void _exhaustive
      }
    }
    console.log('')
  }
}
