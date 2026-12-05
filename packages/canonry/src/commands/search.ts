import { CitationStates, type CitationState } from '@canonry/canonry-contracts'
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
  opts: { query: string; limit?: number; format?: string },
): Promise<void> {
  const client = createApiClient()
  const result = await client.searchProject(project, { q: opts.query, limit: opts.limit })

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
    if (hit.kind === 'snapshot') {
      console.log(`  [snapshot] ${hit.query} (${hit.provider}, ${CITATION_STATE_LABEL[hit.citationState]}) — ${hit.matchedField}`)
      console.log(`    ${hit.snippet}`)
      console.log(`    run=${hit.runId}  at ${hit.createdAt}`)
    } else {
      const dismissed = hit.dismissed ? ' [dismissed]' : ''
      console.log(`  [insight ${hit.severity.toUpperCase()}] ${hit.type} — ${hit.title}${dismissed}`)
      console.log(`    ${hit.snippet}`)
      console.log(`    query=${hit.query}  at ${hit.createdAt}`)
    }
    console.log('')
  }
}
