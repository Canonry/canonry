import crypto from 'node:crypto'
import {
  PROVIDER_NAMES,
  ProviderDispatchModes,
  classifyProviderErrorMessage,
  compareText,
  extractProviderHttpStatus,
  median,
  mostActionableProviderErrorCode,
  isBrowserProvider,
  modelIdSchema,
  providerConnectionName,
  summarizeRunUsage,
  type ProviderDispatchMode,
  type ProviderErrorCode,
  type SnapshotUsage,
} from '@canonry/canonry-contracts'

/**
 * Extract the registrable host part of a domain string for non-PII telemetry
 * aggregation. Returns the lowercased hostname with leading `www.` stripped,
 * the protocol/port removed, and any path discarded. Returns `null` when the
 * input cannot be parsed into a host (empty/whitespace/garbage).
 *
 * This is intentionally a heuristic, not a strict eTLD+1 split — that would
 * require the Public Suffix List. For ICP analysis (`how many users audit
 * shopify.com vs wordpress.com`) the hostname is sufficient because most
 * customers configure a registrable domain rather than `*.myshopify.com`
 * style subdomains.
 */

/**
 * The connection telemetry reports for a provider key: OpenRouter routes and
 * any other `<connection>:<selection>` route collapse to their connection, so
 * no model or profile id leaves the machine. Browser targets keep their name.
 */
export function telemetryConnectionName(name: string): string {
  const connection = providerConnectionName(name)
  if (connection !== name || isBrowserProvider(name)) return connection
  const separator = name.indexOf(':')
  return separator > 0 ? name.slice(0, separator) : name
}

export function extractRegistrableHost(input: string | null | undefined): string | null {
  if (!input) return null
  const trimmed = input.trim()
  if (!trimmed) return null

  let host: string
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    host = new URL(candidate).hostname
  } catch {
    return null
  }

  host = host.toLowerCase()
  if (host.startsWith('www.')) host = host.slice(4)
  if (!host || !host.includes('.')) return null
  return host
}

/**
 * SHA-256 hash a domain string for telemetry. Returns `null` if the input
 * cannot be parsed into a usable host, so callers can drop the field rather
 * than emit garbage. The host is normalized via `extractRegistrableHost`
 * first so `Example.com`, `https://www.example.com/foo`, and `example.com`
 * all hash to the same value.
 *
 * Lives in the canonry package (not `@canonry/canonry-contracts`) because
 * `node:crypto` is Node-only — pulling it into shared contracts would force
 * Vite to externalize it for the browser build.
 */
export function hashDomain(input: string | null | undefined): string | null {
  const host = extractRegistrableHost(input)
  if (!host) return null
  return crypto.createHash('sha256').update(host).digest('hex')
}

export interface RunPhaseTimings {
  /** From entry to the first provider call dispatch — DB lookups, quota
   *  checks, gate setup. */
  setup_ms: number
  /** Wall-clock for the `runWithConcurrency` block + browser provider loop.
   *  Includes per-snapshot DB inserts since they happen inside the worker. */
  provider_call_ms: number
  /** End-to-end from entry to telemetry emission. Mirrors the legacy
   *  `durationMs` field. */
  total_ms: number
}

export interface RunTelemetryProps {
  // Index signature lets `RunTelemetryProps` satisfy the `TelemetryProperties`
  // (`Record<string, unknown>`) contract on `trackEvent` without losing the
  // typed fields below for every other consumer.
  [key: string]: unknown
  status: 'completed' | 'partial' | 'failed' | 'cancelled'
  providerCount: number
  providers: string[]
  queryCount: number
  durationMs: number
  trigger?: string
  domainHash?: string
  phases?: RunPhaseTimings
  location?: string
  providerOutcomes?: Record<string, ProviderOutcome>
  providerHttpStatus?: Record<string, number>
  errorName?: string
  errorSysCode?: string
  errorSite?: RunFailureSite
  failureStreak?: number
  sampleRate?: number
  /** Answers each provider returned that the run stored, sync and batch. */
  providerCalls?: Record<string, number>
  usage?: RunUsageTelemetry
  /** Median latency of each provider's sync calls; batch-only providers are absent. */
  providerLatencyMs?: Record<string, number>
  /** Exact model ids each provider served in this run, keyed `provider/model`. Flat and capped for the collector. */
  providerModels?: Record<string, number>
}

/**
 * Token and cost totals of a run's stored answers, summed by
 * `summarizeRunUsage` like the run detail's `usage`. Tokens are absent when no
 * answer recorded usage, and cost unless every such answer was priced, so an
 * unknown is never sent as a zero.
 */
export interface RunUsageTelemetry {
  inputTokens?: number
  outputTokens?: number
  costMicros?: number
  batchCalls: number
}

/** One stored answer of a run, as `run.completed` reads it. */
export interface RunAnswerUsage {
  provider: string
  usage: SnapshotUsage | null
  dispatchMode: ProviderDispatchMode | null
  model?: string | null
  servedModel?: string | null
}

const KNOWN_PROVIDERS: ReadonlySet<string> = new Set(PROVIDER_NAMES)

export function buildRunCompletedProps(input: {
  status: RunTelemetryProps['status']
  providerCount: number
  providers: readonly string[]
  queryCount: number
  startTime: number
  trigger?: string | null
  canonicalDomain?: string | null
  phases?: RunPhaseTimings
  location?: string
  /** The run's stored answers. */
  answers?: readonly RunAnswerUsage[]
  /** Each provider's sync call latencies in this run, in ms. */
  callLatencies?: ReadonlyMap<string, readonly number[]>
  /** Public catalog model ids allowed per telemetry provider connection; anything else is reported as `custom`. */
  allowedModels?: ReadonlyMap<string, ReadonlySet<string>>
}): RunTelemetryProps {
  const totalMs = input.phases?.total_ms ?? Date.now() - input.startTime
  const props: RunTelemetryProps = {
    status: input.status,
    providerCount: input.providerCount,
    providers: [...new Set(input.providers.map(telemetryConnectionName))],
    queryCount: input.queryCount,
    durationMs: totalMs,
  }
  if (input.trigger) props.trigger = input.trigger
  const domainHash = hashDomain(input.canonicalDomain ?? null)
  if (domainHash) props.domainHash = domainHash
  if (input.phases) props.phases = input.phases
  if (input.location) props.location = input.location
  Object.assign(props, runUsageProps(input.answers ?? [], input.allowedModels), providerLatencyProps(input.callLatencies))
  return props
}

const MAX_PROVIDER_MODEL_KEYS = 12
const MAX_PROVIDER_MODEL_KEY_LENGTH = 64
/** Conservative serialized budget for providerModels; with the envelope and every other run property this stays under 2048 bytes. */
const MAX_PROVIDER_MODELS_BYTES = 340
const CUSTOM_MODEL = 'custom'

/** A served model is public only when it is a catalog id or a dated/variant suffix of one. */
function isCatalogModel(value: string, allowed: ReadonlySet<string> | undefined): boolean {
  if (!allowed || allowed.size === 0) return false
  const candidate = value.toLowerCase()
  for (const known of allowed) {
    const id = known.toLowerCase()
    if (candidate === id) return true
    if (candidate.startsWith(`${id}-`) || candidate.startsWith(`${id}@`) || candidate.startsWith(`${id}:`) || candidate.startsWith(`${id}.`)) {
      const suffix = candidate.slice(id.length + 1)
      if (/^[a-z0-9][a-z0-9._-]{0,29}$/.test(suffix)) return true
    }
  }
  return false
}

function runUsageProps(
  answers: readonly RunAnswerUsage[],
  allowedModels?: ReadonlyMap<string, ReadonlySet<string>>,
): Pick<RunTelemetryProps, 'providerCalls' | 'usage' | 'providerModels'> {
  const counted = answers.map(answer => ({ ...answer, provider: telemetryConnectionName(answer.provider) }))
    .filter(answer => KNOWN_PROVIDERS.has(answer.provider))
  if (counted.length === 0) return {}
  const providerCalls: Record<string, number> = {}
  const modelCounts = new Map<string, number>()
  for (const answer of [...counted].sort((left, right) => compareText(left.provider, right.provider))) {
    providerCalls[answer.provider] = (providerCalls[answer.provider] ?? 0) + 1
    const rawModel = answer.servedModel ?? answer.model
    const parsed = rawModel === null || rawModel === undefined ? null : modelIdSchema.safeParse(rawModel)
    const model = parsed?.success && isCatalogModel(parsed.data, allowedModels?.get(answer.provider))
      ? parsed.data
      : CUSTOM_MODEL
    const candidate = `${answer.provider}/${model}`
    const key = candidate.length <= MAX_PROVIDER_MODEL_KEY_LENGTH ? candidate : `${answer.provider}/${CUSTOM_MODEL}`
    modelCounts.set(key, (modelCounts.get(key) ?? 0) + 1)
  }
  const rankedModels = [...modelCounts]
    .sort(([leftKey, leftCount], [rightKey, rightCount]) => rightCount - leftCount || compareText(leftKey, rightKey))
  const providerModels: Record<string, number> = {}
  let bytesUsed = 0
  for (const [key, count] of rankedModels) {
    if (Object.keys(providerModels).length >= MAX_PROVIDER_MODEL_KEYS) break
    const entryBytes = JSON.stringify(key).length + String(count).length + 2
    if (bytesUsed + entryBytes > MAX_PROVIDER_MODELS_BYTES) break
    providerModels[key] = count
    bytesUsed += entryBytes
  }
  const usage: RunUsageTelemetry = {
    batchCalls: counted.filter(answer => answer.dispatchMode === ProviderDispatchModes.batch).length,
  }
  const rows = summarizeRunUsage(counted)
  if (rows.length > 0) {
    usage.inputTokens = rows.reduce((sum, row) => sum + row.inputTokens, 0)
    usage.outputTokens = rows.reduce((sum, row) => sum + row.outputTokens, 0)
    if (rows.every(row => row.unpricedAnswers === 0)) {
      usage.costMicros = rows.reduce((sum, row) => sum + (row.estimatedCostMicros ?? 0), 0)
    }
  }
  return { providerCalls, usage, providerModels }
}

function providerLatencyProps(latencies: ReadonlyMap<string, readonly number[]> | undefined): Pick<RunTelemetryProps, 'providerLatencyMs'> {
  const byConnection = new Map<string, number[]>()
  for (const [provider, values] of latencies ?? []) {
    const connection = telemetryConnectionName(provider)
    if (!KNOWN_PROVIDERS.has(connection)) continue
    const samples = byConnection.get(connection) ?? []
    samples.push(...values)
    byConnection.set(connection, samples)
  }
  const providerLatencyMs: Record<string, number> = {}
  for (const [provider, values] of [...byConnection].sort(([left], [right]) => compareText(left, right))) {
    const middle = median(values)
    if (middle !== null) providerLatencyMs[provider] = Math.max(0, Math.round(middle))
  }
  return Object.keys(providerLatencyMs).length > 0 ? { providerLatencyMs } : {}
}

export type SiteAuditTelemetryStatus = 'completed' | 'partial' | 'failed' | 'cancelled'

/** What a published crawl can report. Absent when the audit failed or was
 *  cancelled before a crawl summary existed. */
export interface SiteAuditCrawlOutcome {
  complete: boolean
  termination?: string | null
  pagesDiscovered: number
  pagesFetched: number
  pagesAudited: number
  pagesErrored: number
  aggregateScore?: number | null
  pageBudget: number
  checkDeadLinks: boolean
  deadLinksFound: number
}

export interface SiteAuditCompletedProps {
  [key: string]: unknown
  status: SiteAuditTelemetryStatus
  durationMs: number
  trigger?: string
  domainHash?: string
  complete?: boolean
  termination?: string
  pagesDiscovered?: number
  pagesFetched?: number
  pagesAudited?: number
  pagesErrored?: number
  aggregateScore?: number
  pageBudget?: number
  checkDeadLinks?: boolean
  deadLinksFound?: number
}

/**
 * Compose the `site_audit.completed` payload.
 *
 * Optional fields are omitted, never nulled: the collector's property schema
 * has no null, so a single null value rejects the whole event. The score is
 * sent only when at least one page was audited, because a crawl that audited
 * nothing has no score, and a zero would read as a measured failing site.
 */
export function buildSiteAuditCompletedProps(input: {
  status: SiteAuditTelemetryStatus
  startTime: number
  trigger?: string | null
  canonicalDomain?: string | null
  crawl?: SiteAuditCrawlOutcome
}): SiteAuditCompletedProps {
  const props: SiteAuditCompletedProps = {
    status: input.status,
    durationMs: Date.now() - input.startTime,
  }
  if (input.trigger) props.trigger = input.trigger
  const domainHash = hashDomain(input.canonicalDomain ?? null)
  if (domainHash) props.domainHash = domainHash
  const crawl = input.crawl
  if (!crawl) return props

  props.complete = crawl.complete
  if (crawl.termination) props.termination = crawl.termination
  props.pagesDiscovered = crawl.pagesDiscovered
  props.pagesFetched = crawl.pagesFetched
  props.pagesAudited = crawl.pagesAudited
  props.pagesErrored = crawl.pagesErrored
  if (crawl.pagesAudited > 0 && typeof crawl.aggregateScore === 'number' && Number.isFinite(crawl.aggregateScore)) {
    props.aggregateScore = crawl.aggregateScore
  }
  props.pageBudget = crawl.pageBudget
  props.checkDeadLinks = crawl.checkDeadLinks
  if (crawl.checkDeadLinks) props.deadLinksFound = crawl.deadLinksFound
  return props
}

/**
 * `ok`, why that provider failed this run, or `skipped` when the run did not
 * call it because it keeps failing on its account (the run's `errorCode`
 * carries that account code).
 */
export type ProviderOutcome = 'ok' | 'skipped' | ProviderErrorCode

/** The collector caps a nested property object at 12 keys. */
const MAX_NESTED_KEYS = 12

/**
 * Per-provider outcome of one run, so a partial run says WHICH provider failed
 * and why. The run-level `errorCode` keeps reporting one code (the most
 * actionable); this is the breakdown behind it.
 *
 * `providerHttpStatus` is sent only for providers whose failure message carried
 * a status. Everything is derived from the message because that is all the
 * batch path persists; no message text leaves the machine.
 */
export function buildProviderOutcomeProps(
  providers: readonly string[],
  providerErrors: ReadonlyMap<string, string>,
  skippedProviders: readonly string[] = [],
): Pick<RunTelemetryProps, 'providerOutcomes' | 'providerHttpStatus'> {
  if (providerErrors.size === 0 && skippedProviders.length === 0) return {}
  const skipped = new Set(skippedProviders)
  const grouped = new Map<string, string[]>()
  for (const provider of new Set([...providers, ...providerErrors.keys(), ...skipped])) {
    const name = telemetryConnectionName(provider)
    grouped.set(name, [...(grouped.get(name) ?? []), provider])
  }
  const providerOutcomes: Record<string, ProviderOutcome> = {}
  const providerHttpStatus: Record<string, number> = {}
  for (const [name, routes] of [...grouped].slice(0, MAX_NESTED_KEYS)) {
    const failures = routes.flatMap(route => {
      const message = providerErrors.get(route)
      return !skipped.has(route) && message !== undefined ? [{ message, code: classifyProviderErrorMessage(message) }] : []
    })
    if (failures.length === 0) {
      providerOutcomes[name] = routes.every(route => skipped.has(route)) ? 'skipped' : 'ok'
      continue
    }
    const code = mostActionableProviderErrorCode(failures.map(failure => failure.code))
    const message = failures.find(failure => failure.code === code)!.message
    providerOutcomes[name] = code
    const status = extractProviderHttpStatus(message)
    if (status !== undefined) providerHttpStatus[name] = status
  }
  return Object.keys(providerHttpStatus).length > 0
    ? { providerOutcomes, providerHttpStatus }
    : { providerOutcomes }
}

export interface RunRefusedProps {
  [key: string]: unknown
  reason: 'providers_failing'
  providerCount: number
  providers: string[]
  /** How each provider failed in its newest failure: `PROVIDER_AUTH` or `PROVIDER_BILLING`. */
  providerOutcomes: Record<string, ProviderOutcome>
  trigger: string
  domainHash?: string
  location?: string
}

/**
 * The `run.aborted` event of a sweep refused because every provider it would
 * call keeps failing on its account (`errorCode: PROVIDERS_FAILING`). The
 * scheduler sends it once per refusal, with the `run.refused` audit row, not
 * once per skipped slot: a minute-by-minute schedule would otherwise send one
 * a minute while nothing changes. A manual refusal is already counted as the
 * CLI command's or API request's error.
 */
export function buildRunRefusedProps(input: {
  providers: Readonly<Record<string, ProviderErrorCode>>
  trigger: string
  canonicalDomain?: string | null
  location?: string | null
}): RunRefusedProps {
  const outcomes = new Map<string, ProviderErrorCode>()
  for (const [provider, code] of Object.entries(input.providers)) {
    const name = telemetryConnectionName(provider)
    const previous = outcomes.get(name)
    outcomes.set(name, previous === undefined ? code : mostActionableProviderErrorCode([previous, code]))
  }
  const props: RunRefusedProps = {
    reason: 'providers_failing',
    providerCount: Object.keys(input.providers).length,
    providers: [...outcomes.keys()],
    providerOutcomes: Object.fromEntries([...outcomes].slice(0, MAX_NESTED_KEYS)),
    trigger: input.trigger,
  }
  const domainHash = hashDomain(input.canonicalDomain ?? null)
  if (domainHash) props.domainHash = domainHash
  if (input.location) props.location = input.location
  return props
}

/** Where in a run an unexpected exception escaped: before any provider was
 *  called, while providers were running, or after they all returned. */
export type RunFailureSite = 'setup' | 'provider_call' | 'finalize'

export function runFailureSite(providerCallStart?: number, providerCallEnd?: number): RunFailureSite {
  if (providerCallStart === undefined) return 'setup'
  return providerCallEnd === undefined ? 'provider_call' : 'finalize'
}

const ERROR_NAME_RE = /^[a-z_$][\w$]{0,39}$/i
const ERROR_SYS_CODE_RE = /^[A-Z][A-Z0-9_]{1,39}$/

/**
 * A stable, message-free description of an unexpected exception: its class
 * name (`TypeError`, `SqliteError`) and, when it has one, its system code
 * (`SQLITE_BUSY`, `ENOSPC`). Raw error text is never sent; values that do not
 * look like identifiers are dropped rather than truncated.
 */
export function describeRunFailure(
  err: unknown,
  site?: RunFailureSite,
): Pick<RunTelemetryProps, 'errorName' | 'errorSysCode' | 'errorSite'> {
  const props: Pick<RunTelemetryProps, 'errorName' | 'errorSysCode' | 'errorSite'> = site ? { errorSite: site } : {}
  const name = err instanceof Error ? err.name : typeof err
  if (ERROR_NAME_RE.test(name)) props.errorName = name
  const code = err && typeof err === 'object' && 'code' in err ? (err as { code: unknown }).code : undefined
  if (typeof code === 'string' && ERROR_SYS_CODE_RE.test(code)) props.errorSysCode = code
  return props
}

/** Failed or partial runs in a row before telemetry starts sampling. */
export const FAILURE_STREAK_SAMPLE_AFTER = 5
/** One in this many runs is reported once a streak is past the threshold. */
export const FAILURE_STREAK_SAMPLE_RATE = 20

/**
 * Decide whether to report a run that failed again, and stamp the streak.
 *
 * An install stuck on a bad key retries the same failure indefinitely, and one
 * such install has produced over 90% of every real failure the collector has
 * seen. The first few failures of a streak are always reported; past that, a
 * stable 1-in-N sample by run id, carrying `sampleRate` so analysis can weight
 * it back up. A run that succeeds is never sampled.
 */
export function failureStreakSampling(
  status: RunTelemetryProps['status'],
  priorStreak: number,
  runId: string,
): { report: boolean; props: Pick<RunTelemetryProps, 'failureStreak' | 'sampleRate'> } {
  if (status !== 'failed' && status !== 'partial') return { report: true, props: {} }
  if (priorStreak < FAILURE_STREAK_SAMPLE_AFTER) {
    return { report: true, props: { failureStreak: priorStreak } }
  }
  const bucket = crypto.createHash('sha256').update(runId).digest().readUInt32BE(0) % FAILURE_STREAK_SAMPLE_RATE
  return {
    report: bucket === 0,
    props: { failureStreak: priorStreak, sampleRate: FAILURE_STREAK_SAMPLE_RATE },
  }
}
