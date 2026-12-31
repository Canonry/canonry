import {
  asRecord,
  CompletionStatuses,
  CostBases,
  SourceRelationships,
  unknownUsageObservation,
  usdToMicros,
  type AnswerSource,
  type Completion,
  type SourceRelationship,
  type UsageObservation,
} from '@canonry/canonry-contracts'
import type { AnswerServiceParseContext, ParsedAnswer } from '../../core/types.js'
import { DataForSeoProfiles } from './descriptor.js'

/** The status of a task that finished. Every other task status is a failure, whatever the HTTP status. */
const TASK_OK = 20_000

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function records(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.map(asRecord).filter((item): item is Record<string, unknown> => item !== null)
}

/** One source per URL and relationship. List order is display order, not a documented ranking. */
function sourcesOf(items: readonly Record<string, unknown>[], relationship: SourceRelationship): AnswerSource[] {
  const byUrl = new Map<string, AnswerSource>()
  for (const item of items) {
    const url = nonEmptyString(item.url)
    if (!url || byUrl.has(url)) continue
    byUrl.set(url, {
      url,
      title: nonEmptyString(item.title),
      relationship,
      rank: null,
      publishedAt: nonEmptyString(item.publication_date),
      upstreamId: null,
    })
  }
  return [...byUrl.values()]
}

interface SurfaceAnswer {
  text: string | null
  sources: AnswerSource[]
  searchQueries: string[]
  model: string | null
}

/**
 * ChatGPT and Gemini: `markdown` is the whole answer and `sources` are the
 * pages "actually cited or relied on" in it. ChatGPT adds `search_results`,
 * every page its search returned, which are never citations, and the searches
 * it ran (`fan_out_queries`).
 */
function scraperAnswer(result: Record<string, unknown>): SurfaceAnswer {
  return {
    text: nonEmptyString(result.markdown),
    sources: [
      ...sourcesOf(records(result.sources), SourceRelationships['answer-support']),
      ...sourcesOf(records(result.search_results), SourceRelationships['search-result']),
    ],
    searchQueries: Array.isArray(result.fan_out_queries)
      ? result.fan_out_queries.filter((item): item is string => nonEmptyString(item) !== null)
      : [],
    model: nonEmptyString(result.model),
  }
}

/** DataForSEO marks the phrases Google highlights with literal labels, which are not part of the answer. */
const HIGHLIGHT_LABEL = /[ \t]*\[Highlight (?:start|end)\]/g

/**
 * Google AI Mode: the answer is the `ai_overview` item's `markdown`, and its
 * `references` are the pages used to write it. A nested element can repeat a
 * reference or carry one of its own, so both levels are read.
 */
function aiModeAnswer(result: Record<string, unknown>): SurfaceAnswer {
  const answers = records(result.items).filter(item => item.type === 'ai_overview')
  const references = answers.flatMap(item => [...records(item.references), ...records(item.items).flatMap(element => records(element.references))])
  return {
    text: answers.map(item => nonEmptyString(item.markdown)).filter((part): part is string => part !== null).join('\n\n').replace(HIGHLIGHT_LABEL, '') || null,
    sources: sourcesOf(references, SourceRelationships['answer-support']),
    searchQueries: [],
    model: null,
  }
}

function usageOf(cost: unknown): UsageObservation {
  const usage = unknownUsageObservation()
  const micros = usdToMicros(cost)
  if (micros !== null) usage.cost = { micros, currency: 'USD', basis: CostBases.reported, estimatedBy: null }
  return usage
}

/** Plain explanations for the documented codes an operator has to act on. */
const CODE_EXPLANATIONS: Readonly<Record<number, string>> = {
  40100: 'The DataForSEO login or password is wrong',
  40102: 'The AI surface showed no answer for this query',
  40200: 'The DataForSEO account needs a payment',
  40202: 'The DataForSEO rate limit was reached',
  40210: 'The DataForSEO account is out of funds',
}

function statusMessage(record: Record<string, unknown>): string | null {
  const code = typeof record.status_code === 'number' ? record.status_code : null
  const message = nonEmptyString(record.status_message)
  const detail = message && code !== null ? `${message} (${code})` : message ?? (code === null ? null : `status ${code}`)
  const explanation = code === null ? undefined : CODE_EXPLANATIONS[code]
  if (explanation) return detail ? `${explanation}. DataForSEO said: ${detail}` : explanation
  return detail
}

/** An error body uses the same envelope as an answer, with the reason in `status_code` and `status_message`. */
export function dataForSeoErrorMessage(body: unknown): string | null {
  const envelope = asRecord(body)
  if (!envelope) return null
  const task = records(envelope.tasks)[0]
  return statusMessage(task && task.status_code !== TASK_OK ? task : envelope)
}

/** The account check passes only when its task says so: a refusal can arrive with HTTP 200 too. */
export function dataForSeoKeyCheckProblem(body: unknown): string | null {
  const task = records(asRecord(body)?.tasks)[0]
  return task?.status_code === TASK_OK ? null : dataForSeoErrorMessage(body) ?? 'DataForSEO did not confirm the account.'
}

/**
 * DataForSEO answers most failures with HTTP 200 and the reason in the task's
 * `status_code`, so a response is an answer only when its task says 20000.
 * The charge is on the task either way and is kept on a failed answer too.
 */
export function parseDataForSeoResponse(body: Record<string, unknown>, context: AnswerServiceParseContext): ParsedAnswer {
  const task = records(body.tasks)[0]
  const result = task?.status_code === TASK_OK ? records(task.result)[0] : undefined
  const failure = result ? null : task?.status_code === TASK_OK
    ? 'The task finished with no result.'
    : dataForSeoErrorMessage(body) ?? 'The response carried no task.'
  const answer = context.profile.id === DataForSeoProfiles.aimode ? aiModeAnswer(result ?? {}) : scraperAnswer(result ?? {})
  const completion: Completion = {
    status: failure ? CompletionStatuses.failed : CompletionStatuses.complete,
    finishReason: null,
    upstreamStatus: typeof task?.status_code === 'number' ? String(task.status_code) : null,
    upstreamRequestId: nonEmptyString(task?.id) ?? context.headerRequestId,
    upstreamJobId: null,
    error: failure,
  }
  return {
    answerText: answer.text,
    sources: answer.sources,
    searchQueries: answer.searchQueries,
    searchEventCount: answer.searchQueries.length,
    completion,
    usage: usageOf(task?.cost),
    disclosedModel: answer.model,
  }
}
