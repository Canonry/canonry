import { formatPercent, queryClassFilterSchema, SOURCE_BREAKDOWN_MAX_LAST_SWEEPS, type QueryClassFilter, type RankedSourceList, type SourceBreakdownDto } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat, usageError } from '../cli-error.js'
import { emitJsonl, printJson } from '../cli-output.js'

function getClient() {
  return createApiClient()
}

export const SOURCES_USAGE =
  'canonry sources <project> [--rank] [--limit N] [--offset N] [--by-provider] [--window 7d|30d|90d|all] [--last-sweeps N] [--query-class all|branded|non-brand] [--run-id <id>] [--include-by-query true|false] [--format json|jsonl]'

export interface SourcesOptions {
  rank?: boolean
  byProvider?: boolean
  limit?: number
  offset?: number
  window?: string
  /** One answer-visibility run instead of every run in the window. */
  runId?: string
  /** The newest N sweeps in the window instead of all of them. */
  lastSweeps?: number
  /** Branded or non-brand answers only; omitted pools both (server default). */
  queryClass?: QueryClassFilter
  /** `false` drops the per-query breakdown; omitted keeps the server default (included). */
  includeByQuery?: boolean
  format?: string
}

/** `--query-class` → the API's class filter. Undefined when the flag is absent. */
export function parseSourcesQueryClass(value: string | undefined): QueryClassFilter | undefined {
  if (value === undefined) return undefined
  const parsed = queryClassFilterSchema.safeParse(value)
  if (parsed.success) return parsed.data
  const message = `--query-class must be one of ${queryClassFilterSchema.options.join(', ')}`
  throw usageError(`Error: ${message}\nUsage: ${SOURCES_USAGE}`, {
    message,
    details: { command: 'sources', usage: SOURCES_USAGE, option: 'query-class', value },
  })
}

/** `--include-by-query true|false`. Undefined when the flag is absent, so the server default stands. */
export function parseSourcesIncludeByQuery(value: string | undefined, usage = SOURCES_USAGE, command = 'sources'): boolean | undefined {
  if (value === undefined) return undefined
  if (value === 'true') return true
  if (value === 'false') return false
  const message = '--include-by-query must be true or false'
  throw usageError(`Error: ${message}\nUsage: ${usage}`, {
    message,
    details: { command, usage, option: 'include-by-query', value },
  })
}

/**
 * `canonry sources <project>` — full ranked, per-provider, classified
 * cited-domain rankings. All counts/shares/classification come from the API
 * (`GET /analytics/sources`); this command only renders. See #675.
 */
export async function showSources(project: string, options: SourcesOptions): Promise<void> {
  if (options.limit !== undefined && (!Number.isInteger(options.limit) || options.limit <= 0)) {
    throw usageError(`Error: --limit must be a positive integer\nUsage: ${SOURCES_USAGE}`, {
      message: '--limit must be a positive integer',
      details: { command: 'sources', option: 'limit', value: options.limit },
    })
  }

  if (options.lastSweeps !== undefined) {
    const inRange = Number.isInteger(options.lastSweeps) && options.lastSweeps >= 1 && options.lastSweeps <= SOURCE_BREAKDOWN_MAX_LAST_SWEEPS
    const message = !inRange
      ? `--last-sweeps must be a whole number from 1 to ${SOURCE_BREAKDOWN_MAX_LAST_SWEEPS}`
      : options.runId !== undefined
        ? '--last-sweeps cannot be combined with --run-id: name one run, or the newest sweeps, not both'
        : null
    if (message) {
      throw usageError(`Error: ${message}\nUsage: ${SOURCES_USAGE}`, {
        message,
        details: { command: 'sources', usage: SOURCES_USAGE, option: 'last-sweeps', value: options.lastSweeps },
      })
    }
  }

  const client = getClient()
  const data = await client.getAnalyticsSources(project, {
    window: options.window,
    limit: options.limit,
    offset: options.offset,
    ...(options.runId === undefined ? {} : { runId: options.runId }),
    ...(options.lastSweeps === undefined ? {} : { lastSweeps: options.lastSweeps }),
    ...(options.queryClass === undefined ? {} : { queryClass: options.queryClass }),
    ...(options.includeByQuery === undefined ? {} : { includeByQuery: options.includeByQuery }),
  })

  // jsonl streams the primary collection — the flat ranked domain list — one
  // self-contained record per line, stamped with the project.
  if (options.format === 'jsonl') {
    emitJsonl(data.ranked.entries.map(e => ({ project, ...e })))
    return
  }

  // json emits the whole DTO directly (clean parity with the API response).
  if (isMachineFormat(options.format)) {
    printJson(data)
    return
  }

  printSourceRankings(data, options)
}

function printSourceRankings(data: SourceBreakdownDto, options: SourcesOptions): void {
  console.log(`\nSource Rankings (${data.window})`)
  console.log('─'.repeat(50))
  const scope = describeScope(data)
  if (scope) console.log(`  ${scope}`)

  if (data.ranked.totalCitedSlots === 0) {
    console.log('  No source data available')
    return
  }

  console.log('\n  By surface class:')
  printSurfaceClasses(data.ranked)

  printCategoryMix(data.ranked)

  if (options.rank) {
    console.log(data.offset ? `\n  Sources after row ${data.offset}:` : '\n  Top sources:')
    printRankedEntries(data.ranked)
  }

  if (data.nextOffset != null) console.log(`  Next page: --offset ${data.nextOffset}`)

  if (options.byProvider) {
    console.log('\n  By provider:')
    for (const [provider, list] of Object.entries(data.byProvider)) {
      console.log(`\n    ${provider} (${list.totalCitedSlots} cited slots):`)
      printRankedEntries(list, '    ')
      printCategoryMix(list, '    ')
    }
    for (const provider of data.providersWithoutSources ?? []) {
      console.log(`\n    ${provider}: answered, but no answer named a source`)
    }
    for (const provider of data.providersCitationNotMeasured ?? []) {
      console.log(`\n    ${provider}: citations not measured, the engine returns no sources`)
    }
  }
}

/**
 * What the counts pool. Each field is optional so an older server's response
 * still renders; nothing is printed when the server does not say.
 */
function describeScope(data: SourceBreakdownDto): string | null {
  const parts: string[] = []
  if (data.answerTotal !== undefined) parts.push(`${data.answerTotal} answers`)
  if (data.filters?.runId) parts.push(`run ${data.filters.runId}`)
  else if (data.runCount !== undefined) parts.push(`${data.runCount} ${data.runCount === 1 ? 'run' : 'runs'} pooled`)
  const lastSweeps = data.filters?.lastSweeps
  if (lastSweeps != null && data.sweepCount !== undefined) {
    const asked = data.sweepCount < lastSweeps ? ` (${lastSweeps} asked for)` : ''
    parts.push(`newest ${data.sweepCount} ${data.sweepCount === 1 ? 'sweep' : 'sweeps'}${asked}`)
  }
  if (data.filters) {
    parts.push(data.filters.queryClass === 'all' ? 'branded and non-brand pooled' : `${data.filters.queryClass} queries only`)
  }
  if (data.unclassifiedAnswers) {
    parts.push(`${data.unclassifiedAnswers} unclassified ${data.unclassifiedAnswers === 1 ? 'answer' : 'answers'} excluded`)
  }
  if (data.citationNotMeasuredAnswers) {
    parts.push(`${data.citationNotMeasuredAnswers} ${data.citationNotMeasuredAnswers === 1 ? 'answer' : 'answers'} without sources excluded`)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

function printSurfaceClasses(list: RankedSourceList): void {
  for (const c of list.bySurfaceClass) {
    const noun = c.domainCount === 1 ? 'domain' : 'domains'
    console.log(`    ${c.label.padEnd(28)} ${formatPercent(c.percentage).padStart(6)}  (${c.count})  ${c.domainCount} ${noun}`)
  }
}

/**
 * The category mix in answers: an answer counts once per category it cites, so
 * the shares do not add up to 100%. An older server sends no `byCategory`.
 */
function printCategoryMix(list: RankedSourceList, indent = ''): void {
  if (!list.byCategory?.length || list.answerTotal === undefined) return
  console.log(`\n${indent}  By category (answers that cite at least one, of ${list.answerTotal} answers):`)
  for (const c of list.byCategory) {
    const noun = c.domainCount === 1 ? 'domain' : 'domains'
    console.log(`${indent}    ${c.label.padEnd(28)} ${formatPercent(c.answerShare).padStart(6)}  (${c.answers})  ${c.domainCount} ${noun}`)
  }
}

function printRankedEntries(list: RankedSourceList, indent = ''): void {
  for (const e of list.entries) {
    const owned = e.ownedUrlAnswers
      ? ` · ${e.ownedUrlAnswers} ${e.ownedUrlAnswers === 1 ? 'answer cites' : 'answers cite'} your pages`
      : ''
    console.log(`${indent}    ${e.domain.padEnd(32)} ${String(e.count).padStart(4)}  ${formatPercent(e.percentage).padStart(6)}  ${e.surfaceClass}${owned}`)
  }
  if (list.truncatedDomainCount > 0) {
    console.log(`${indent}    … +${list.truncatedDomainCount} domains outside this page (${list.truncatedCitedSlots} cited slots)`)
  }
}
