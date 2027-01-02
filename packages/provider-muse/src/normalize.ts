import OpenAI from 'openai'
import {
  AI_ENGINE_DOMAINS,
  asRecord,
  describeError,
  hostMatchesAnyDomain,
  hostOf,
  isRetryableHttpError,
  normalizeServedModel,
  registrableDomain,
  retryAfterDelayMs,
  uncachedInputTokens,
  usageCount,
  withRetry,
  type GroundingSource,
  type ProviderUsage,
  type RetrievalStatus,
} from '@canonry/canonry-contracts'
import type { MuseConfig, MuseNormalizedResult, MuseRawResult, MuseTrackedQueryInput, RetrievedSource } from './types.js'

export const MUSE_DEFAULT_MODEL = 'muse-spark-1.3'
export const MUSE_BASE_URL = 'https://api.meta.ai/v1'
export const MUSE_SPARK_MODEL = /^muse-spark-[a-z0-9]+(?:[.-][a-z0-9]+)*$/
// Kept out of the shared AI_ENGINE_SELF_DOMAINS: an entry there also drops
// these hosts from every other provider's cited URLs.
const MUSE_SELF_DOMAINS: readonly string[] = [AI_ENGINE_DOMAINS.metaAi]
// A longer Retry-After would park the call inside the shared provider gate.
const MAX_RETRY_AFTER_MS = 60_000
const RETRYABLE_RESPONSE_ERROR_CODES = new Set(['rate_limit_exceeded', 'server_error'])

function createClient(config: MuseConfig): OpenAI {
  return new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseUrl || MUSE_BASE_URL,
    // Otherwise the SDK sends OPENAI_ORG_ID / OPENAI_PROJECT_ID to Meta.
    organization: null,
    project: null,
    maxRetries: 0,
  })
}

function modelOf(config: MuseConfig): string {
  return config.model || MUSE_DEFAULT_MODEL
}

export function validateConfig(config: MuseConfig): { ok: boolean; provider: 'muse'; message: string; model?: string } {
  if (!config.apiKey.trim()) return { ok: false, provider: 'muse', message: 'missing api key' }
  const model = modelOf(config)
  if (!MUSE_SPARK_MODEL.test(model)) {
    return { ok: false, provider: 'muse', message: 'model must be a Muse Spark text model' }
  }
  return { ok: true, provider: 'muse', message: 'config valid', model }
}

/** A 200 body that reports its own failure; its error code decides whether a retry can help. */
class MuseResponseError extends Error {
  constructor(message: string, readonly retryable: boolean) {
    super(message)
    this.name = 'MuseResponseError'
  }
}

function retryRequest<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return withRetry(fn, {
    maxRetries: 3,
    baseDelayMs: 1000,
    signal,
    isRetryable: error => error instanceof MuseResponseError ? error.retryable : isRetryableHttpError(error),
    computeDelayMs: (_attempt, error, delay) => {
      const retryDelay = retryAfterDelayMs(error) ?? delay
      if (retryDelay > MAX_RETRY_AFTER_MS) throw error
      return retryDelay
    },
  })
}

function statusMessage(rawResponse: Record<string, unknown>): string {
  const status = typeof rawResponse.status === 'string' ? rawResponse.status : 'missing or invalid'
  const error = asRecord(rawResponse.error)
  const detail = [error?.code, error?.message, asRecord(rawResponse.incomplete_details)?.reason]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join(': ')
  return `Meta Model API response status: ${status}${detail ? ` (${detail})` : ''}`
}

/**
 * One Responses call, retried as a unit so a throttle reported in a 200 body
 * backs off like an HTTP 429. `completed` and `incomplete` bodies carry an
 * answer to record; any other status fails the call.
 */
function createResponse(
  config: MuseConfig,
  body: OpenAI.Responses.ResponseCreateParamsNonStreaming,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const client = createClient(config)
  return retryRequest(async () => {
    const rawResponse = responseToRecord(await client.responses.create(body, { signal }))
    if (rawResponse.status !== 'completed' && rawResponse.status !== 'incomplete') {
      const code = asRecord(rawResponse.error)?.code
      throw new MuseResponseError(
        statusMessage(rawResponse),
        typeof code === 'string' && RETRYABLE_RESPONSE_ERROR_CODES.has(code),
      )
    }
    return rawResponse
  }, signal)
}

/** Once `signal` aborts, no further attempt starts and the request in flight is cancelled. */
export async function healthcheck(config: MuseConfig, signal?: AbortSignal): Promise<{ ok: boolean; provider: 'muse'; message: string; model?: string }> {
  const validation = validateConfig(config)
  if (!validation.ok) return validation
  try {
    const rawResponse = await createResponse(config, { model: modelOf(config), input: 'Say "ok"' }, signal)
    const answerText = reparseStoredResult(rawResponse).answerText
    return {
      ok: answerText.length > 0,
      provider: 'muse',
      message: answerText.length > 0 ? 'muse api key verified' : 'empty response from muse',
      model: modelOf(config),
    }
  } catch (err: unknown) {
    return { ok: false, provider: 'muse', message: describeError(err), model: modelOf(config) }
  }
}

export async function executeTrackedQuery(input: MuseTrackedQueryInput): Promise<MuseRawResult> {
  const validation = validateConfig(input.config)
  if (!validation.ok) throw new Error(`[provider-muse] ${validation.message}`)
  const model = modelOf(input.config)
  const tool: OpenAI.Responses.WebSearchTool = { type: 'web_search' }
  if (input.location) {
    tool.user_location = {
      type: 'approximate',
      ...(input.location.city ? { city: input.location.city } : {}),
      ...(input.location.region ? { region: input.location.region } : {}),
      ...(input.location.country ? { country: input.location.country } : {}),
      ...(input.location.timezone ? { timezone: input.location.timezone } : {}),
    }
  }
  try {
    // `web_search_call.results` returns the pages each search listed, so the
    // stored response shows what Muse could see. They are kept apart from
    // citations: only `url_citation` annotations count as cited.
    const rawResponse = await createResponse(input.config, {
      model,
      input: input.query,
      tools: [tool],
      include: ['web_search_call.results'],
    } as OpenAI.Responses.ResponseCreateParamsNonStreaming)
    const parsed = parseResponse(rawResponse)
    if (!parsed) throw new Error('Meta Model API returned a malformed response')
    return {
      provider: 'muse',
      rawResponse,
      model,
      servedModel: normalizeServedModel(rawResponse.model),
      groundingSources: parsed.groundingSources,
      searchQueries: parsed.searchQueries,
      retrievedSources: parsed.retrievedSources,
      retrievalStatus: parsed.retrievalStatus,
      usage: extractUsage(rawResponse),
      stopReason: extractStopReason(rawResponse),
    }
  } catch (err: unknown) {
    throw new Error(`[provider-muse] ${describeError(err)}`)
  }
}

/**
 * Billable usage off the response's `usage` object. Meta documents the same
 * fields as OpenAI's Responses usage (https://dev.meta.ai/docs/api-reference/responses/schemas),
 * so cached tokens are read as a part of `input_tokens` and subtracted from it.
 */
function extractUsage(rawResponse: Record<string, unknown>): ProviderUsage | undefined {
  const usage = asRecord(rawResponse.usage)
  if (!usage) return undefined
  const inputTokens = usageCount(usage.input_tokens)
  const cachedInputTokens = usageCount(asRecord(usage.input_tokens_details)?.cached_tokens)
  const output = Array.isArray(rawResponse.output) ? rawResponse.output : []
  return {
    inputTokens: uncachedInputTokens(inputTokens, cachedInputTokens),
    cachedInputTokens,
    cacheWriteTokens: 0,
    outputTokens: usageCount(usage.output_tokens),
    searchCount: output.filter((item) => asRecord(item)?.type === 'web_search_call').length,
  }
}

/** Why the response stopped: `incomplete_details.reason` when it has one, else `status`. */
function extractStopReason(rawResponse: Record<string, unknown>): string | undefined {
  const reason = asRecord(rawResponse.incomplete_details)?.reason
  if (typeof reason === 'string' && reason.length > 0) return reason
  const status = rawResponse.status
  return typeof status === 'string' && status.length > 0 ? status : undefined
}

export function normalizeResult(raw: MuseRawResult): MuseNormalizedResult {
  return reparseStoredResult(raw.rawResponse)
}

function validCitedUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && Boolean(hostOf(value)) && Boolean(registrableDomain(value))
  } catch {
    return false
  }
}

function responseToRecord(response: OpenAI.Responses.Response): Record<string, unknown> {
  return JSON.parse(JSON.stringify(response)) as Record<string, unknown>
}

export function reparseStoredResult(rawResponse: Record<string, unknown>): MuseNormalizedResult {
  return parseResponse(rawResponse) ?? {
    provider: 'muse', answerText: '', citedDomains: [], groundingSources: [], searchQueries: [], retrievedSources: null, retrievalStatus: 'unknown',
  }
}

/**
 * Parse an intact `completed` or `incomplete` body, or return null. A refused
 * or truncated answer is still an observation: its text and citations count
 * as they stand. Commentary messages narrate the model's work and are not
 * part of the answer.
 */
function parseResponse(rawResponse: Record<string, unknown>): MuseNormalizedResult | null {
  const output = Array.isArray(rawResponse.output) ? rawResponse.output : null
  if ((rawResponse.status !== 'completed' && rawResponse.status !== 'incomplete') || !output) return null
  const messageTexts: string[] = []
  const groundingSources: GroundingSource[] = []
  const citedDomains = new Set<string>()
  const searchQueries = new Set<string>()
  const seenUrls = new Set<string>()
  const retrievedSources: RetrievedSource[] = []
  const seenRetrieved = new Set<string>()
  // Cleared when a completed search carries no result list: responses stored
  // before Canonry requested `include` report searches but not their pages,
  // so their retrieved list is unknown (null), not empty.
  let retrievalReported = true
  let completedSearch = false
  let failedSearch = false

  for (const itemValue of output) {
    const item = asRecord(itemValue)
    if (!item || typeof item.type !== 'string') return null
    if (item.type === 'web_search_call') {
      if (item.status === 'completed') completedSearch = true
      else failedSearch = true
      const action = asRecord(item.action)
      if (typeof action?.query === 'string' && action.query) searchQueries.add(action.query)
      if (Array.isArray(action?.queries)) {
        for (const query of action.queries) {
          if (typeof query === 'string' && query) searchQueries.add(query)
        }
      }
      collectRetrieved(item, action, retrievedSources, seenRetrieved)
      if (action?.type !== 'open_page' && item.status === 'completed' && !Array.isArray(item.results)) retrievalReported = false
      continue
    }
    if (item.type !== 'message' || item.phase === 'commentary') continue
    if (item.status !== undefined && item.status !== 'completed' && item.status !== 'incomplete') return null
    if (!Array.isArray(item.content)) return null
    const blockTexts: string[] = []
    for (const blockValue of item.content) {
      const block = asRecord(blockValue)
      if (!block || typeof block.type !== 'string') return null
      if (block.type !== 'output_text') continue
      if (typeof block.text !== 'string') return null
      blockTexts.push(block.text)
      if (!Array.isArray(block.annotations)) continue
      for (const annotationValue of block.annotations) {
        const annotation = asRecord(annotationValue)
        if (annotation?.type !== 'url_citation' || !validCitedUrl(annotation.url)) continue
        if (seenUrls.has(annotation.url)) continue
        seenUrls.add(annotation.url)
        groundingSources.push({ uri: annotation.url, title: typeof annotation.title === 'string' ? annotation.title : '' })
        const host = hostOf(annotation.url)
        if (host && !hostMatchesAnyDomain(host, MUSE_SELF_DOMAINS)) citedDomains.add(host)
      }
    }
    const messageText = blockTexts.join('')
    if (messageText.trim()) messageTexts.push(messageText)
  }

  const answerText = messageTexts.join('\n\n')
  return {
    provider: 'muse',
    answerText,
    citedDomains: [...citedDomains],
    groundingSources,
    searchQueries: [...searchQueries],
    retrievedSources: retrievalReported ? retrievedSources : null,
    retrievalStatus: museRetrieval(answerText.length > 0, completedSearch, failedSearch),
  }
}

function museRetrieval(answered: boolean, completedSearch: boolean, failedSearch: boolean): RetrievalStatus {
  if (!answered) return 'unknown'
  if (completedSearch) return 'used'
  return failedSearch ? 'unknown' : 'not-used'
}

/**
 * Add one `web_search_call`'s pages: each result a completed search listed,
 * or the page a completed `open_page` action read. Failed calls add nothing,
 * and a URL is listed once per kind.
 */
function collectRetrieved(
  item: Record<string, unknown>,
  action: Record<string, unknown> | null,
  sources: RetrievedSource[],
  seen: Set<string>,
): void {
  if (item.status !== 'completed') return
  if (action?.type === 'open_page') {
    if (validCitedUrl(action.url) && !seen.has(`page-read ${action.url}`)) {
      seen.add(`page-read ${action.url}`)
      sources.push({ uri: action.url, title: '', kind: 'page-read', query: null })
    }
    return
  }
  if (!Array.isArray(item.results)) return
  const query = typeof action?.query === 'string' && action.query ? action.query : null
  for (const resultValue of item.results) {
    const result = asRecord(resultValue)
    if (!result || !validCitedUrl(result.url) || seen.has(`search-result ${result.url}`)) continue
    seen.add(`search-result ${result.url}`)
    sources.push({ uri: result.url, title: typeof result.title === 'string' ? result.title : '', kind: 'search-result', query })
  }
}

export async function generateText(prompt: string, config: MuseConfig): Promise<string> {
  const validation = validateConfig(config)
  if (!validation.ok) throw new Error(`[provider-muse] ${validation.message}`)
  try {
    const rawResponse = await createResponse(config, { model: modelOf(config), input: prompt })
    // Generated text is consumed whole, so a truncated answer fails here.
    if (rawResponse.status !== 'completed') throw new Error(statusMessage(rawResponse))
    const answerText = reparseStoredResult(rawResponse).answerText
    if (!answerText) throw new Error('Meta Model API returned no answer text')
    return answerText
  } catch (err: unknown) {
    throw new Error(`[provider-muse] ${describeError(err)}`)
  }
}
