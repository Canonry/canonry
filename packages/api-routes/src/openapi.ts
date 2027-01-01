import type { FastifyInstance } from 'fastify'
import { z, type ZodObject } from 'zod'
import {
  WINDOW_SETS,
  aiReferralEngineSchema,
  AdsAdGroupBillingEventTypes,
  AdsCampaignBiddingTypes,
  AdsOperationStates,
  MIN_PCT_BASE,
  GBP_REVIEWER_MATCH_HEADER,
  INTEGRATION_SCHEDULES_HEADER,
  SCHEDULE_KINDS_HEADER,
  OPERATIONAL_LOG_FIELDS_HEADER,
  PROVIDER_ACCOUNT_FAILURE_STREAK,
  PROVIDER_ACCOUNT_RETRY_HOURS,
  SOURCE_BREAKDOWN_MAX_LAST_SWEEPS,
  googleMarketingSnapshotPageQuerySchema,
  gscAiPerformanceParamsSchema,
  gscReportParamsSchema,
  gaSearchLandingWindowSchema,
  gaSyncOnlySchema,
  providerDispatchModeSchema,
  runKindSchema,
  runStatusSchema,
  sentimentOutcomeSchema,
  seoKeywordGapKindSchema,
  seoKeywordGapSortSchema,
  seoCompetitorSortSchema,
  seoRankedKeywordBandSchema, seoRankedKeywordMoveSchema,
  seoRankedKeywordSortSchema,
  seoMarketRankingFilterSchema,
  seoMarketRankingSortSchema,
  legacyAgentReadinessPath,
  seoTrendDaysSchema,
  SEO_TREND_DEFAULT_DAYS,
  operationAccess,
  webflowAssetsQuerySchema,
  webflowCollectionsQuerySchema,
  webflowInventoryQuerySchema,
  webflowSeoPageQuerySchema,
  webflowItemDetailQuerySchema,
  webflowDraftPreviewQuerySchema,
  webflowSchemaCheckQuerySchema,
  webflowItemsQuerySchema,
  webflowSeoContextQuerySchema,
  webflowChangesQuerySchema,
  webflowPageDetailQuerySchema,
  webflowPagesQuerySchema,
  wordpressPostStatusFilterSchema,
} from '@canonry/canonry-contracts'
import {
  buildComponentSchemas,
  errorResponse,
  jsonArrayResponse,
  jsonResponse,
  looseObjectSchema,
  rawJsonResponse,
  type RegisteredSchemaName,
} from './openapi-schemas.js'

/** How the two GA trend reads pick and state a biggest mover (`findBiggestMover`). */
const GA_MOVER_DESCRIPTION = 'A biggest mover is the source whose sessions changed most, in either direction, over the last 7 days against the 7 before. '
  + 'A source with no sessions in the prior 7 days has changeBasis new and a null changePct: a change from zero has no percentage. '
  + `Below ${MIN_PCT_BASE} prior sessions changeBasis is small-base and changeSessions is the figure to state.`

export interface OpenApiInfo {
  title?: string
  version?: string
  description?: string
  /** API route prefix (default: '/api/v1') */
  routePrefix?: string
  /**
   * Include canonry-local routes (Aero agent endpoints) in the generated
   * spec. Set only when calling from canonry — the shared api-routes
   * package itself doesn't register them, so the contract test omits them.
   */
  includeCanonryLocal?: boolean
}

type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete'

interface OpenApiParameter {
  name: string
  /** `header` covers the concurrency and idempotency guards on draft mutations. */
  in: 'path' | 'query' | 'header'
  required?: boolean
  style?: 'form'
  explode?: boolean
  description: string
  schema: Record<string, unknown>
}

/**
 * A response definition. `description` alone is the legacy shape used for
 * status codes without a body (204 No Content, error responses where the
 * envelope is documented elsewhere). The `content`-bearing shape declares a
 * typed body so codegen tools can produce strongly typed clients.
 */
type ResponseDefinition =
  | { description: string }
  | { description: string; content: Record<string, { schema: Record<string, unknown> }> }

function webflowQueryParameters(query: ZodObject): OpenApiParameter[] {
  return schemaQueryParameters(query, 'Webflow')
}

function schemaQueryParameters(query: ZodObject, source: string): OpenApiParameter[] {
  const { properties, required = [] } = z.toJSONSchema(query, { target: 'openapi-3.0' })
  return Object.entries(properties ?? {}).flatMap(([name, schema]) => typeof schema === 'boolean' ? [] : [{
    name, in: 'query', required: required.includes(name),
    description: schema.description ?? `${required.includes(name) ? 'Required' : 'Optional'} ${source} ${name} filter.`, schema,
  }])
}

interface OpenApiOperation {
  method: HttpMethod
  path: string
  summary: string
  tags: string[]
  auth?: boolean
  /** Emitted as OpenAPI `deprecated`; generated clients mark the call `@deprecated`. */
  deprecated?: boolean
  description?: string
  parameters?: OpenApiParameter[]
  requestBody?: {
    required?: boolean
    description?: string
    content: Record<string, { schema: Record<string, unknown> }>
  }
  responses: Record<string, ResponseDefinition>
}

const stringSchema = { type: 'string' }
const booleanSchema = { type: 'boolean' }
const integerSchema = { type: 'integer' }
const objectSchema = { type: 'object', additionalProperties: true }
const stringArraySchema = { type: 'array', items: stringSchema }
const adsOperationKeySchema = {
  type: 'string',
  minLength: 8,
  maxLength: 128,
  pattern: '^[\\w.:-]+$',
}
const adsEntityIdSchema = { type: 'string', minLength: 1, maxLength: 200 }
const adsActivationEntityRefSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'expectedUpdatedAt'],
  properties: {
    id: adsEntityIdSchema,
    expectedUpdatedAt: { type: 'integer', minimum: 0 },
  },
}
const adsActivationManifestSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['campaign'],
  properties: {
    campaign: {
      ...adsActivationEntityRefSchema,
      required: ['id', 'expectedUpdatedAt', 'adGroups'],
      properties: {
        ...adsActivationEntityRefSchema.properties,
        adGroups: {
          type: 'array',
          minItems: 1,
          maxItems: 1000,
          items: {
            ...adsActivationEntityRefSchema,
            required: ['id', 'expectedUpdatedAt', 'ads'],
            properties: {
              ...adsActivationEntityRefSchema.properties,
              ads: {
                type: 'array',
                minItems: 1,
                maxItems: 1000,
                items: adsActivationEntityRefSchema,
              },
            },
          },
        },
      },
    },
  },
}
const adsCreativeRequestSchema = {
  type: 'object',
  required: ['title', 'body', 'targetUrl', 'fileId'],
  properties: {
    title: { type: 'string', minLength: 3, maxLength: 50 },
    body: { type: 'string', minLength: 1, maxLength: 100 },
    targetUrl: { type: 'string', format: 'uri' },
    fileId: stringSchema,
  },
}
const googleConnectionTypeSchema = { type: 'string', enum: ['gsc', 'ga4', 'gbp'] }
const dispatchModeRequestSchema = {
  type: 'string',
  enum: providerDispatchModeSchema.options,
  description: 'How to dispatch the providers. Omitted or `sync` calls each provider per answer. `batch` sends every provider '
    + 'that can (a full sweep of a published plan, a batch-capable provider enabled in config.yaml, every answer\'s model '
    + 'frozen) to its asynchronous batch API; the rest run sync. Tuning, not identity: it changes cost and latency, never '
    + 'what is measured, and is frozen on the run as `dispatchModes`.',
}
const locationSchema = {
  type: 'object',
  required: ['label', 'city', 'region', 'country'],
  properties: {
    label: stringSchema,
    city: stringSchema,
    region: stringSchema,
    country: stringSchema,
    timezone: stringSchema,
  },
}

const nameParameter: OpenApiParameter = {
  name: 'name',
  in: 'path',
  required: true,
  description: 'Project name.',
  schema: stringSchema,
}

const agentJourneyParameters: OpenApiParameter[] = [
  nameParameter,
  { name: 'since', in: 'query', description: 'Inclusive timestamp or UTC date. Defaults to 24 hours before until; maximum window 31 days.', schema: stringSchema },
  { name: 'until', in: 'query', description: 'Inclusive timestamp or UTC date (end of day). Defaults to now. Pin both bounds from the list when opening detail.', schema: stringSchema },
  { name: 'sourceId', in: 'query', description: 'Project-owned source. Sequences never link across sources.', schema: stringSchema },
  { name: 'agentId', in: 'query', description: 'Classified user-triggered agent ID.', schema: stringSchema },
  { name: 'trust', in: 'query', description: 'Keep requests at this agent trust level. Verified requests match a published IP range or have a valid Web Bot Auth signature. likely_real: no IP check was possible but the user agent matches the operator\'s published string. unknown: anything else that was not judged likely fake. Likely fake requests are counted in coverage.likelyFakeRequests, never listed. Trust does not verify session continuity.', schema: { type: 'string', enum: ['verified', 'likely_real', 'unknown'] } },
  { name: 'targetKey', in: 'query', description: 'Keep requests attributed to this Property using current-plan URL matchers. Market, query, and model attribution are unavailable.', schema: stringSchema },
  { name: 'limit', in: 'query', description: 'Page size: sequences on list, requests on detail. Defaults to 50 and 100 respectively.', schema: { type: 'integer', minimum: 1, maximum: 200 } },
  { name: 'offset', in: 'query', description: 'Items to skip, default 0.', schema: { type: 'integer', minimum: 0 } },
]

const userNameParameter: OpenApiParameter = {
  name: 'name',
  in: 'path',
  required: true,
  description: 'Account name. Matched without regard to letter case.',
  schema: stringSchema,
}

const measurementPlanRevisionParameter: OpenApiParameter = {
  name: 'revision',
  in: 'path',
  required: true,
  description: 'Immutable project-local measurement-plan revision.',
  schema: { type: 'integer', minimum: 1 },
}

const measurementReportRevisionParameter: OpenApiParameter = {
  name: 'revision',
  in: 'query',
  required: true,
  description: 'Immutable project-local measurement-plan revision to report.',
  schema: { type: 'integer', minimum: 1 },
}

const measurementReportRunParameter: OpenApiParameter = {
  name: 'runId',
  in: 'query',
  required: false,
  description: 'Eligible full measurement run to reconstruct. Omit to use the latest run for the revision.',
  schema: stringSchema,
}

const measurementReportQueryClassParameter: OpenApiParameter = {
  name: 'queryClass',
  in: 'query',
  required: false,
  description: 'Query class every group, Target and evidence row is taken over. Defaults to non-brand; branded is a separate read. all pools branded and non-brand into one rate and is served only when asked for. A schema v1 revision records no class: omit this (or pass all) to read every answer, and the response echoes queryClass null.',
  schema: { type: 'string', enum: ['non-brand', 'branded', 'all'], default: 'non-brand' },
}

const runIdParameter: OpenApiParameter = {
  name: 'id',
  in: 'path',
  required: true,
  description: 'Run ID.',
  schema: stringSchema,
}

const queryIdParameter: OpenApiParameter = {
  name: 'id',
  in: 'path',
  required: true,
  description: 'Query ID.',
  schema: stringSchema,
}

const queryTopicParameter: OpenApiParameter = {
  name: 'topic',
  in: 'path',
  required: true,
  description: 'Topic id, or its name (case and spacing ignored; URL-encode spaces).',
  schema: stringSchema,
}

const competitorIdParameter: OpenApiParameter = {
  name: 'id',
  in: 'path',
  required: true,
  description: 'Competitor ID.',
  schema: stringSchema,
}

const competitorDomainParameter: OpenApiParameter = {
  name: 'domain',
  in: 'path',
  required: true,
  description: 'Tracked competitor domain (any spelling of it; it is reduced to the stored registrable domain, and a row stored as a subdomain is found too). A competitor stored as two rows is refused (400) rather than one picked.',
  schema: stringSchema,
}

const notificationIdParameter: OpenApiParameter = {
  name: 'id',
  in: 'path',
  required: true,
  description: 'Notification ID.',
  schema: stringSchema,
}

const keyIdParameter: OpenApiParameter = {
  name: 'id',
  in: 'path',
  required: true,
  description: 'API key ID.',
  schema: stringSchema,
}

const providerNameParameter: OpenApiParameter = {
  name: 'name',
  in: 'path',
  required: true,
  description: 'Registered API provider connection name. OpenRouter settings use the bare `openrouter` connection id, never a model route.',
  schema: { type: 'string', minLength: 1 },
}

const queryGenerationProviderSchema = {
  type: 'string',
  minLength: 1,
  description: 'Configured sweep provider. OpenRouter models use `openrouter:publisher/model`; the bare `openrouter` connection is not executable.',
}

const locationLabelParameter: OpenApiParameter = {
  name: 'label',
  in: 'path',
  required: true,
  description: 'Location label.',
  schema: stringSchema,
}

const confirmSharedGbpParameter: OpenApiParameter = {
  name: 'confirmShared',
  in: 'query',
  description: 'For a shared Business Profile grant, review error.details.affectedProjects and pass error.details.confirmShared only after approval to permanently clear their locations, reviews and metrics.',
  schema: stringSchema,
}

const googleTypeParameter: OpenApiParameter = {
  name: 'type',
  in: 'path',
  required: true,
  description: 'Google connection type.',
  schema: googleConnectionTypeSchema,
}

const projectRunIdParameter: OpenApiParameter = {
  name: 'runId',
  in: 'path',
  required: true,
  description: 'Run ID for a project run.',
  schema: stringSchema,
}

const snapshotIdParameter: OpenApiParameter = {
  name: 'snapshotId',
  in: 'path',
  required: true,
  description: 'Snapshot ID.',
  schema: stringSchema,
}

const conversionTrackingContractIdParameter: OpenApiParameter = {
  name: 'contractId',
  in: 'path',
  required: true,
  description: 'Project-scoped conversion tracking contract ID.',
  schema: stringSchema,
}

const googleMarketingAccountIdParameter: OpenApiParameter = {
  name: 'accountId',
  in: 'path',
  required: true,
  description: 'Google Tag Manager account ID.',
  schema: stringSchema,
}

const googleMarketingContainerIdParameter: OpenApiParameter = {
  name: 'containerId',
  in: 'path',
  required: true,
  description: 'Google Tag Manager container ID.',
  schema: stringSchema,
}

const googleMarketingSnapshotParameters = schemaQueryParameters(googleMarketingSnapshotPageQuerySchema, 'Google Marketing')

const googleAdsMetricsWindowParameter: OpenApiParameter = {
  name: 'window',
  in: 'query',
  description: 'Reporting window over closed days: 7d, 14d, or 30d. Defaults to 14d.',
  schema: { type: 'string', enum: ['7d', '14d', '30d'] },
}

const limitQueryParameter: OpenApiParameter = {
  name: 'limit',
  in: 'query',
  description: 'Maximum number of records to return.',
  schema: integerSchema,
}

const offsetQueryParameter: OpenApiParameter = {
  name: 'offset',
  in: 'query',
  description: 'Number of records to skip.',
  schema: integerSchema,
}

const locationQueryParameter: OpenApiParameter = {
  name: 'location',
  in: 'query',
  description: 'Filter by location label. Use an empty value to request locationless results.',
  schema: stringSchema,
}

const excludeBacklinkCrawlersParameter: OpenApiParameter = {
  name: 'excludeCrawlers',
  in: 'query',
  description: 'Set to "1", "true" or "yes" to exclude crawler and proxy hosts from linking domains and totals.',
  schema: stringSchema,
}

const scheduleKindQueryParameter: OpenApiParameter = {
  name: 'kind',
  in: 'query',
  description: 'Schedulable run kind. Defaults to "answer-visibility" for backward compatibility.',
  schema: { $ref: '#/components/schemas/SchedulableRunKind' },
}

const scheduleExpectedUpdatedAtQueryParameter: OpenApiParameter = {
  name: 'expectedUpdatedAt',
  in: 'query',
  description: 'Delete only the schedule version carrying this exact updatedAt timestamp. A mismatch returns 409.',
  schema: { type: 'string', format: 'date-time' },
}

// List filters take their enum from the contracts schema the route
// validates against, so the spec (and the generated SDK) cannot drift from
// what the server accepts.
const runsListKindQueryParameter: OpenApiParameter = {
  name: 'kind',
  in: 'query',
  description: 'Restrict results to a single run kind. Without this filter, integration syncs (bing-inspect, gsc-sync, ga-sync) can fill the default 500-row cap within minutes on busy projects and push answer-visibility runs out of the response. Unknown values are rejected with 400.',
  schema: { type: 'string', enum: [...runKindSchema.options] },
}

const runsListExcludeKindQueryParameter: OpenApiParameter = {
  name: 'excludeKind',
  in: 'query',
  description: 'Exclude one run kind before applying the row limit. Combines with kind and status filters. Unknown values are rejected with 400.',
  schema: { type: 'string', enum: [...runKindSchema.options] },
}

const runsListExcludeKindsQueryParameter: OpenApiParameter = {
  name: 'excludeKinds',
  in: 'query',
  description: 'Exclude multiple run kinds before applying the row limit. Accepts repeated or comma-separated values. Combines with excludeKind, kind, and status; unknown values are rejected with 400.',
  style: 'form',
  explode: true,
  schema: { type: 'array', items: { type: 'string', enum: [...runKindSchema.options] }, maxItems: runKindSchema.options.length },
}

const runsListStatusQueryParameter: OpenApiParameter = {
  name: 'status',
  in: 'query',
  description: 'Restrict results to a single run status, e.g. "running" to find in-flight work or "failed" to triage. Unknown values are rejected with 400 rather than returning an empty list.',
  schema: { type: 'string', enum: [...runStatusSchema.options] },
}

const runsListSinceQueryParameter: OpenApiParameter = {
  name: 'since',
  in: 'query',
  description: 'Only return runs with created_at >= this ISO 8601 timestamp. Defaults to 30 days ago.',
  schema: stringSchema,
}

const projectRunsSinceQueryParameter: OpenApiParameter = {
  name: 'since',
  in: 'query',
  description: 'Only return runs created at or after this ISO 8601 timestamp. Omitted means no lower bound.',
  schema: stringSchema,
}

const projectRunsUntilQueryParameter: OpenApiParameter = {
  name: 'until',
  in: 'query',
  description: 'Only return runs created at or before this ISO 8601 timestamp, applied before the limit. Omitted means no upper bound.',
  schema: stringSchema,
}

const runsListIncludeProbeQueryParameter: OpenApiParameter = {
  name: 'includeProbe',
  in: 'query',
  description: 'Set to "1" or "true" to include probe runs. Probes are excluded by default because they are operator/agent test runs and must not pollute dashboard aggregates.',
  schema: stringSchema,
}

const analyticsWindowParameter: OpenApiParameter = {
  name: 'window',
  in: 'query',
  description: 'Time window for analytics queries. An unrecognised value is rejected with 400; it is never widened to the full history.',
  schema: { type: 'string', enum: ['7d', '30d', '90d', 'all'] },
}

const gaTrafficWindowParameter: OpenApiParameter = {
  ...analyticsWindowParameter,
  schema: { type: 'string', enum: [...WINDOW_SETS.gaTraffic] },
}

const gaOverviewWindowParameter: OpenApiParameter = {
  name: 'window',
  in: 'query',
  description: 'Overview window: the complete days ending yesterday, as GA4 counts "Last 30 days". Defaults to 30d. Any other value is rejected with 400.',
  schema: { type: 'string', enum: [...WINDOW_SETS.gaOverview] },
}

const competitorLandscapeGroupKeyParameter: OpenApiParameter = {
  name: 'groupKey',
  in: 'query',
  description: 'Advanced Measurement market (v2 group stable key). Omit for the project-wide landscape.',
  schema: stringSchema,
}

const sentimentSelectionParameters: OpenApiParameter[] = [
  { name: 'runIds', in: 'query', description: 'Exact group of stored runs, mutually exclusive with runId. Not supported for comparison.', style: 'form', explode: true, schema: { type: 'array', items: stringSchema, minItems: 1, maxItems: 100 } },
  { name: 'queryId', in: 'query', description: 'Exact frozen query identity within the selected query class.', schema: stringSchema },
  { name: 'executionNodeKey', in: 'query', description: 'Exact frozen Advanced execution node of the selected query. Identity: it narrows the assessed population.', schema: stringSchema },
  { name: 'mode', in: 'query', description: 'Frozen Simple or Advanced source mode.', schema: { type: 'string', enum: ['auto', 'simple', 'advanced'], default: 'auto' } },
  { name: 'queryClass', in: 'query', description: 'One query class per denominator; branded and non-brand are always separate.', schema: { type: 'string', enum: ['branded', 'non-brand'], default: 'branded' } },
  { name: 'scope', in: 'query', description: 'Selected answer-subject population.', schema: { type: 'string', enum: ['project', 'property', 'group', 'market'], default: 'project' } },
  ...Object.entries({ runId: 'Exact stored run.', scopeKey: 'Required for a non-project scope.', marketKey: 'Exact frozen market-edge refinement.', provider: 'Exact answer provider.', model: 'Exact served source model.', location: 'Exact execution location label, or none.', evaluationDefinitionId: 'Pinned reusable evaluator. Omission resolves the latest admitted definition for this selection.' }).map(([name, description]) => ({ name, in: 'query' as const, description, schema: stringSchema })),
  { name: 'revision', in: 'query', description: 'Exact frozen measurement revision.', schema: { type: 'integer', minimum: 1 } },
]

const competitorLandscapeScopeParameter: OpenApiParameter = {
  name: 'scope',
  in: 'query',
  description: 'Set to "all-markets" to aggregate raw stored evidence across every Property in the Advanced Measurement plan, including Properties in no market. It cannot be combined with groupKey.',
  schema: { type: 'string', enum: ['project', 'all-markets'] },
}

const competitorLandscapeProviderParameter: OpenApiParameter = {
  name: 'provider',
  in: 'query',
  description: 'Restrict evidence to one answer provider.',
  schema: stringSchema,
}

const competitorLandscapeModelParameter: OpenApiParameter = {
  name: 'model',
  in: 'query',
  description: 'Restrict all evidence and exclusions to one exact stored requested model ID (surrounding whitespace ignored). Requires provider. Never matches by served model or current configuration.',
  schema: { type: 'string', minLength: 1 },
}

const competitorLandscapeGroupByParameter: OpenApiParameter = {
  name: 'groupBy',
  in: 'query',
  description: 'Set to "model" for an additional provider/requested-model breakdown with each group\'s sample counts and raw served-model evidence. Unknown requested IDs form a null group. Groups are descriptive, not equal-weight or matched-query comparisons; absent models are not measured zeros. At most 50 groups in provider/model order (unknown first), with totalGroups and truncation disclosed.',
  schema: { type: 'string', enum: ['model'] },
}

const competitorLandscapeFromParameter: OpenApiParameter = {
  name: 'from',
  in: 'query',
  description: 'Inclusive UTC lower bound (YYYY-MM-DD) on run creation time. Overrides window when supplied.',
  schema: { type: 'string', format: 'date' },
}

const competitorLandscapeToParameter: OpenApiParameter = {
  name: 'to',
  in: 'query',
  description: 'Inclusive UTC upper bound (YYYY-MM-DD) on run creation time. Includes the whole UTC day.',
  schema: { type: 'string', format: 'date' },
}

const projectRunsIncludeProbeQueryParameter: OpenApiParameter = {
  name: 'includeProbe',
  in: 'query',
  description: 'Set to "0" or "false" to exclude probe runs before the limit. Set to "1" or "true" to include them. Omitted preserves existing behavior (includes probes).',
  schema: stringSchema,
}

const competitorLandscapeQueryClassParameter: OpenApiParameter = {
  name: 'queryClass',
  in: 'query',
  description: 'Restrict evidence to a query class. Advanced groups use their frozen assignment classes; simple projects classify stored query text. On a project with an active v2 measurement plan, branded or non-brand without scope or groupKey defaults to scope=all-markets, so the class comes from the plan rather than the text classifier.',
  schema: { type: 'string', enum: ['all', 'branded', 'non-brand'] },
}

const competitorLandscapeLocationParameter: OpenApiParameter = {
  name: 'location',
  in: 'query',
  description: 'Restrict evidence to one stored location label, ignoring case. An answer belongs to the location it was asked for, including from an engine that ignored it.',
  schema: stringSchema,
}

const competitorLandscapeNamedInsteadParameter: OpenApiParameter = {
  name: 'namedInstead',
  in: 'query',
  description: 'A competitor\'s domain. Adds namedInstead: every query with a counted answer that named this competitor and not the project, with the engines that did. It changes no count. A domain that is no competitor in the scope read is a 404, because the answers were not searched for it.',
  schema: stringSchema,
}

const competitorLandscapeRunIdParameter: OpenApiParameter = {
  name: 'runId',
  in: 'query',
  description: 'Restrict evidence to one stored answer-visibility run, or to several separated by commas (a check of several locations is one run each: latestCheck and each trend point list them). Pass latest for the latest sweep (same rule as analytics/sources). An unknown run is refused with 404.',
  schema: stringSchema,
}

const sourcesRunIdParameter: OpenApiParameter = {
  name: 'runId',
  in: 'query',
  description: 'Read one stored answer-visibility run, or several separated by commas (a check of several locations is one run each), instead of pooling every run in the window. An unknown id is 404; a probe, unfinished, partially measured, or out-of-window run is 400. Pass latest to read the latest sweep: with an active measurement plan, the run the measurement reads display; otherwise the newest completed or partial sweep, every location included. A latest sweep older than the window is 400.',
  schema: stringSchema,
}

const sourcesQueryClassParameter: OpenApiParameter = {
  name: 'queryClass',
  in: 'query',
  description: 'Restrict to branded or non-brand answers. With an active v2 measurement plan the class comes from each run\'s frozen plan assignments (the same answers as the competitor landscape at scope=all-markets); otherwise from the project\'s brand-name classifier over the query text. Answers neither basis can place are excluded and counted in unclassifiedAnswers. Defaults to all, which pools both classes.',
  schema: { type: 'string', enum: ['all', 'branded', 'non-brand'] },
}

const metricsQueryClassParameter: OpenApiParameter = {
  name: 'queryClass',
  in: 'query',
  description: 'Restrict every rate, bucket, change and query-set event to branded or non-brand answers, classified from the query text by the project\'s brand names (the same split mention share uses). Mention share stays non-brand, so it is empty under branded. Bucket boundaries do not move with the class, so the two classes plot on the same dates. 400 when the project has no brand name or alias to classify with, or has a published v2 measurement plan (its classes live on the plan assignments; read the split from the visibility report). Defaults to all, which pools both classes.',
  schema: { type: 'string', enum: ['all', 'branded', 'non-brand'] },
}

const sourcesIncludeByQueryParameter: OpenApiParameter = {
  name: 'includeByQuery',
  in: 'query',
  description: 'Set to false to omit the per-query breakdown (byQuery), which grows with every tracked query. Defaults to true.',
  schema: { type: 'string', enum: ['true', 'false', '1', '0'] },
}

const sourcesLastSweepsParameter: OpenApiParameter = {
  name: 'lastSweeps',
  in: 'query',
  description: `Pool only the newest N sweeps in the window, from 1 to ${SOURCE_BREAKDOWN_MAX_LAST_SWEEPS}. A multi-location sweep counts once, with every location's run. sweepCount says how many were pooled. Cannot be combined with runId.`,
  schema: { type: 'integer', minimum: 1, maximum: SOURCE_BREAKDOWN_MAX_LAST_SWEEPS },
}

const analyticsStartDateParameter: OpenApiParameter = {
  name: 'startDate',
  in: 'query',
  description: 'Inclusive lower bound as a calendar date (YYYY-MM-DD). Takes precedence over "window", which is rolling from now and cannot name a calendar month.',
  schema: stringSchema,
}

const analyticsEndDateParameter: OpenApiParameter = {
  name: 'endDate',
  in: 'query',
  description: 'Inclusive upper bound as a calendar date (YYYY-MM-DD).',
  schema: stringSchema,
}

const organicEvidencePeriodQueryParameter: OpenApiParameter = {
  name: 'period',
  in: 'query',
  description:
    'Evidence window in days — 60 or 90 (default 90). GSC and GA4 retain source-specific 30-day cohort dates.',
  schema: { type: 'integer', enum: [60, 90] },
}

const sinceQueryParameter: OpenApiParameter = {
  name: 'since',
  in: 'query',
  description:
    'Inclusive lower bound on run createdAt (ISO 8601). A date-only value (YYYY-MM-DD) is the start of that UTC day. Mutually exclusive with "lastRuns".',
  schema: stringSchema,
}

const untilQueryParameter: OpenApiParameter = {
  name: 'until',
  in: 'query',
  description:
    'Inclusive upper bound on run createdAt (ISO 8601). A date-only value (YYYY-MM-DD) covers the whole UTC day (through 23:59:59.999). Mutually exclusive with "lastRuns".',
  schema: stringSchema,
}

const lastRunsQueryParameter: OpenApiParameter = {
  name: 'lastRuns',
  in: 'query',
  description: 'Aggregate only the most recent N answer-visibility runs. Mutually exclusive with "since"/"until".',
  schema: integerSchema,
}

const groupByProviderQueryParameter: OpenApiParameter = {
  name: 'groupBy',
  in: 'query',
  description: 'Set to "provider" to include a per-provider breakdown whose counts sum to the pooled counts, or to "topic" for `byTopic`: mention and citation counts per query topic (current membership), in one query class, with per-engine counts in each row. Topics are for Simple projects only.',
  schema: { type: 'string', enum: ['provider', 'topic'] },
}

const visibilityTopicQueryParameter: OpenApiParameter = {
  name: 'topic',
  in: 'query',
  description: 'Narrow every figure (totals, query rows, share of voice, byTopic) to one topic\'s current queries: its id or its name (case and spacing ignored), or "Unassigned" for tracked queries with no topic. An empty value is refused (omit the parameter to read every query). The response echoes it as `topic`. Simple projects only.',
  schema: stringSchema,
}

const metricsTopicQueryParameter: OpenApiParameter = {
  name: 'topic',
  in: 'query',
  description: 'Narrow every rate, bucket, query change and query-set change to one topic\'s current queries: its id or its name (case and spacing ignored), or "Unassigned" for tracked queries with no topic. A query that left tracking keeps the topic it was in (Unassigned if it had none), so its query-set changes stay under that topic. Combines with `queryClass`, which still decides whether a topic holding both classes is split or pooled. An empty value is refused (omit the parameter to read every query). The response echoes it as `topic`. Simple projects only.',
  schema: stringSchema,
}

const monthQueryParameter: OpenApiParameter = {
  name: 'month',
  in: 'query',
  description:
    'Aggregate a single calendar month (YYYY-MM), expanded to that month\'s inclusive UTC bounds. Mutually exclusive with "since"/"until"/"lastRuns".',
  schema: stringSchema,
}

const compareFromQueryParameter: OpenApiParameter = {
  name: 'from',
  in: 'query',
  required: true,
  description: 'Earlier calendar month (YYYY-MM) — the baseline period. Must be strictly before "to".',
  schema: stringSchema,
}

const compareToQueryParameter: OpenApiParameter = {
  name: 'to',
  in: 'query',
  required: true,
  description: 'Later calendar month (YYYY-MM) — the reporting period compared against "from".',
  schema: stringSchema,
}

const shareOfVoiceQueryParameter: OpenApiParameter = {
  name: 'shareOfVoice',
  in: 'query',
  description:
    'Set to "1" to include share of voice (project vs tracked-competitor brand mentions in answer text) across the window, with each competitor\'s `share` and `rank` and the project\'s `projectRank`. Scoped by `queryClass`, which defaults to non-brand. With `groupBy=topic`, every `byTopic` row carries its own `shareOfVoice` too, counted against the whole read\'s competitors (tracked, or else the observed ones the whole read selected), so the rows\' mention counts sum to the whole and `topic` reads the same figures as that row.',
  schema: { type: 'string', enum: ['1'] },
}

const shareOfVoiceQueryClassParameter: OpenApiParameter = {
  name: 'queryClass',
  in: 'query',
  description:
    'Which query class `shareOfVoice` and `byTopic` cover. Defaults to `non-brand`: a branded query names the project, so it is mentioned on nearly all of them and a competitor structurally cannot be, and one shared denominator would report brand recall as category placement. Never pooled across classes; a project with no usable brand name reports `pooled`.',
  schema: { type: 'string', enum: ['branded', 'non-brand'], default: 'non-brand' },
}

const wordpressEnvQueryParameter: OpenApiParameter = {
  name: 'env',
  in: 'query',
  description: 'WordPress environment to target.',
  schema: { type: 'string', enum: ['live', 'staging'] },
}

const wordpressPostIdParameter: OpenApiParameter = {
  name: 'id',
  in: 'path',
  required: true,
  description: 'WordPress post ID.',
  schema: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
}

const wordpressSlugQueryParameter: OpenApiParameter = {
  name: 'slug',
  in: 'query',
  required: true,
  description: 'WordPress page slug.',
  schema: stringSchema,
}

const measurementIfMatchParameter: OpenApiParameter = {
  name: 'If-Match',
  in: 'header',
  required: true,
  description: 'Current draft ETag. Missing returns 428; stale returns 412.',
  schema: stringSchema,
}

const measurementIdempotencyKeyParameter: OpenApiParameter = {
  name: 'Idempotency-Key',
  in: 'header',
  required: true,
  description: 'Replay key. The same key with a different request body returns 409.',
  schema: stringSchema,
}

const measurementSearchParameter: OpenApiParameter = {
  name: 'search',
  in: 'query',
  description: 'Case-insensitive filter over the returned rows. It never changes a metric denominator.',
  schema: stringSchema,
}

const measurementCursorParameter: OpenApiParameter = {
  name: 'cursor',
  in: 'query',
  description: 'Opaque cursor from the previous page.',
  schema: stringSchema,
}

const crawlCursorParameter: OpenApiParameter = {
  name: 'cursor',
  in: 'query',
  description: 'Opaque cursor from the previous bounded crawl response.',
  schema: stringSchema,
}

const crawlLimitParameter: OpenApiParameter = {
  name: 'limit',
  in: 'query',
  description: 'Page size. Defaults to 100 (50 for structure/neighbors); maximum 200 (100 for structure/neighbors).',
  schema: { type: 'integer', minimum: 1, maximum: 200 },
}

const linkKindParameter: OpenApiParameter = {
  name: 'linkKind',
  in: 'query',
  description: 'Restrict links to `content` (excludes nav, header, and footer links) or `template` (only those). Defaults to `all`. A link neither rule could classify matches neither filter, which is why every link response also carries `templateDetection` and every edge carries `templateSource`: an empty `content` list means "could not tell" under an `unavailable-*` detection, and `templateSource` says whether a link that IS classified was decided by where it sits in the page (`placement`) or by how many pages repeat it (`ubiquity`).',
  schema: { type: 'string', enum: ['all', 'content', 'template'], default: 'all' },
}

const measurementOverviewSortParameter: OpenApiParameter = {
  name: 'sort',
  in: 'query',
  description: 'Snapshot row order. label-asc is the default. For coverage sorts, unavailable rows form the first bucket in either direction; available rates then follow the requested direction.',
  schema: {
    type: 'string',
    enum: [
      'label-asc',
      'label-desc',
      'citationCoverage-asc',
      'citationCoverage-desc',
      'mentionCoverage-asc',
      'mentionCoverage-desc',
    ],
    default: 'label-asc',
  },
}

const measurementOverviewCursorParameter: OpenApiParameter = {
  name: 'cursor',
  in: 'query',
  description: 'Opaque, sort-aware cursor from the previous page. It pins pagination to the active revision, displayed run, evidence snapshot, and same filters even if a newer run completes. Reuse it unchanged with the same sort and filters; a mismatch or newly appended evidence is rejected. A legacy label cursor works only when sort is omitted; an explicit sort requires a new sort-bound cursor.',
  schema: stringSchema,
}

const measurementPropertyEvidenceShapeParameter: OpenApiParameter = {
  name: 'shape',
  in: 'query',
  description: 'What one row is. sources (the default) returns one row per cited URL under evidence, which is what a caller written before this parameter existed reads. answers returns one row per measured answer under answers, with the cited URLs nested inside it, so the answers that cited nothing at all are present rather than missing. other-queries returns, under otherQueries, one row per answer to a query NOT assigned to this Property that cited one of its own pages, per assignment class; those answers are outside its rates. Exactly one of the keys is returned; the others are absent, not empty.',
  schema: { type: 'string', enum: ['sources', 'answers', 'other-queries'], default: 'sources' },
}

const measurementPropertyEvidenceCursorParameter: OpenApiParameter = {
  name: 'cursor',
  in: 'query',
  description: 'Opaque cursor from the previous page. It pins pagination to the active revision, displayed run, evidence snapshot, same filters, and the shape it was issued for; a mismatch or newly appended evidence is rejected rather than silently paged across. An answer page is keyed on the slot, so a boundary never falls between one answer and its own cited URLs.',
  schema: stringSchema,
}

const measurementLimitParameter: OpenApiParameter = {
  name: 'limit',
  in: 'query',
  description: 'Page size. Defaults to 50, maximum 100.',
  schema: { type: 'integer', minimum: 1, maximum: 100 },
}

const measurementQuerySetIdParameter: OpenApiParameter = {
  name: 'setId',
  in: 'path',
  required: true,
  description: 'Measurement query-set ID.',
  schema: stringSchema,
}

const measurementQueryTemplateIdParameter: OpenApiParameter = {
  name: 'templateId',
  in: 'path',
  required: true,
  description: 'Measurement query-template ID.',
  schema: stringSchema,
}

const measurementDraftCollectionParameters: OpenApiParameter[] = [
  nameParameter,
  measurementSearchParameter,
  measurementCursorParameter,
  measurementLimitParameter,
]

/**
 * One typed draft action. Every one is a POST under the same prefix and
 * carries an idempotency key. Actions against an existing draft also carry
 * its ETag and answer with the new ETag plus counts, so the shared half is
 * built once here rather than repeated per action.
 */
function measurementDraftAction(input: {
  action: string
  summary: string
  description?: string
  request?: RegisteredSchemaName
  response?: RegisteredSchemaName
  responseDescription?: string
  /** Set for the previews, which compile the stored draft and write nothing. */
  readOnly?: boolean
  /** False only when the action creates the draft and no current ETag exists. */
  requiresDraftEtag?: boolean
  /** The route enforces a bounded request body in addition to schema limits. */
  payloadTooLarge?: boolean
  /** The route has a per-caller request budget and can return HTTP 429. */
  rateLimited?: boolean
}): OpenApiOperation {
  const requiresDraftEtag = !input.readOnly && input.requiresDraftEtag !== false
  const parameters = input.readOnly
    ? [nameParameter]
    : [
        nameParameter,
        ...(requiresDraftEtag ? [measurementIfMatchParameter] : []),
        measurementIdempotencyKeyParameter,
      ]
  return {
    method: 'post',
    path: `/api/v1/projects/{name}/measurement-plan/draft/actions/${input.action}`,
    summary: input.summary,
    ...(input.description ? { description: input.description } : {}),
    tags: ['measurement-plans'],
    parameters,
    ...(input.request
      ? {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { $ref: `#/components/schemas/${input.request}` } } },
          },
        }
      : {}),
    responses: {
      200: jsonResponse(
        input.responseDescription ?? 'Draft mutated; the new ETag and counts are returned.',
        input.response ?? 'MeasurementDraftMutationResponse',
      ),
      400: errorResponse('The action payload is invalid.'),
      403: errorResponse('The caller may read the draft but not mutate it.'),
      404: errorResponse('Project or draft not found.'),
      ...(input.payloadTooLarge ? { 413: errorResponse('The request body or embedded CSV exceeds its limit.') } : {}),
      ...(input.rateLimited ? { 429: errorResponse('The preview request budget has been exceeded.') } : {}),
      ...(input.readOnly
        ? {}
        : {
            409: errorResponse('The idempotency key was already used with a different request body.'),
            ...(requiresDraftEtag
              ? {
                  412: errorResponse('The draft changed since it was loaded.'),
                  428: errorResponse('The draft ETag was not supplied in `If-Match`.'),
                }
              : {}),
          }),
    },
  }
}

const seoEvidenceParameters: OpenApiParameter[] = [
  { name: 'profileId', in: 'query', description: 'Exact saved profile. Required when multiple profiles exist.', schema: stringSchema },
  { name: 'runId', in: 'query', description: 'Exact historical refresh. Omit for latest saved evidence for the selected profile.', schema: stringSchema },
  { name: 'limit', in: 'query', description: 'Page size only. Never changes the evidence scope or denominator.', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
  { name: 'offset', in: 'query', description: 'Evidence page offset.', schema: { type: 'integer', minimum: 0, default: 0 } },
]

const routeCatalog: OpenApiOperation[] = [
  {
    method: 'get', path: '/api/v1/seo/operator/tasks/{id}',
    summary: 'Inspect a private SEO task receipt', tags: ['seo'],
    description: 'Host operator only: requires a direct unscoped bearer key ID on CANONRY_OPERATOR_KEY_IDS. Customer administrators, browser sessions and delegated credentials cannot read financial receipts.',
    parameters: [{ name: 'id', in: 'path', required: true, description: 'Exact SEO task ID.', schema: stringSchema }],
    responses: { 200: jsonResponse('Private receipt.', 'SeoOperatorTask'), 403: errorResponse('Host operator authority required.'), 404: errorResponse('Task not found.') },
  },
  {
    method: 'post', path: '/api/v1/seo/operator/tasks/{id}/reconcile',
    summary: 'Reconcile an unknown SEO receipt', tags: ['seo'],
    description: 'Host operator and seo.run only. Record an independently verified upstream receipt, actual cost, outcome and verification note. Never calls the provider or resubmits the request. Exact replay is idempotent; conflicting settlement is refused.',
    parameters: [{ name: 'id', in: 'path', required: true, description: 'Exact SEO task ID.', schema: stringSchema }],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SeoReconcileInput' } } } },
    responses: { 200: jsonResponse('Receipt reconciled.', 'SeoReconcileResult'), 400: errorResponse('Invalid receipt.'), 403: errorResponse('Host operator authority and seo.run required.'), 404: errorResponse('Task not found.'), 409: errorResponse('Receipt already reconciled differently.') },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/context',
    summary: 'Inspect SEO connections, scope support and permissions', tags: ['seo'],
    description: "Stored evidence only; never calls a provider. Preserves the selected profile, target, locale and measurement scope.",
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('SEO response.', 'SeoContext'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/status',
    summary: 'Inspect stored SEO readiness and latest run', tags: ['seo'],
    description: "Stored evidence only; never calls a provider. Preserves the selected profile, target, locale and measurement scope.",
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('SEO response.', 'SeoStatus'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/profiles',
    summary: 'List SEO profiles', tags: ['seo'],
    description: "Stored evidence only; never calls a provider. Preserves the selected profile, target, locale and measurement scope.",
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('SEO response.', 'SeoProfileList'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/profiles/{id}',
    summary: 'Read an SEO profile', tags: ['seo'],
    description: "Stored evidence only; never calls a provider. Preserves the selected profile, target, locale and measurement scope.",
    parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Exact project-scoped identifier.', schema: stringSchema }],
    responses: {
      200: jsonResponse('SEO response.', 'SeoProfile'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/runs',
    summary: 'List stored SEO refreshes', tags: ['seo'],
    description: "Stored evidence only; never calls a provider. Preserves the selected profile, target, locale and measurement scope.",
    parameters: [nameParameter, { name: 'profileId', in: 'query', description: 'Restrict history to this profile.', schema: stringSchema }],
    responses: {
      200: jsonResponse('SEO response.', 'SeoRunList'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/runs/{id}',
    summary: 'Read stored SEO run details', tags: ['seo'],
    description: "Stored evidence only; never calls a provider. Preserves the selected profile, target, locale and measurement scope.",
    parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Exact project-scoped identifier.', schema: stringSchema }],
    responses: {
      200: jsonResponse('SEO response.', 'SeoRunDetail'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/overview',
    summary: 'Read the saved SEO overview', tags: ['seo'],
    description: "Stored evidence only; never calls a provider. Preserves the selected profile, target, locale and measurement scope.",
    parameters: [nameParameter, ...seoEvidenceParameters],
    responses: {
      200: jsonResponse('SEO response.', 'SeoOverview'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/trends',
    summary: 'Read trends from saved SEO refreshes',
    tags: ['seo'],
    description: 'Stored evidence only. Trends compare compatible domain estimates, tracked market rankings or organic positions for one saved search. The window ends at the latest observation.',
    parameters: [
      nameParameter,
      { name: 'profileId', in: 'query', required: true, description: 'Exact project-scoped SEO profile identifier.', schema: stringSchema },
      { name: 'days', in: 'query', description: 'Inclusive window in UTC calendar days, ending on the latest comparable refresh observation.', schema: { type: 'integer', enum: [...seoTrendDaysSchema.values], default: SEO_TREND_DEFAULT_DAYS } },
      { name: 'keyword', in: 'query', description: 'Select a search for a ranked-keywords trend. Omit to use the default saved search.', schema: { type: 'string', minLength: 1, maxLength: 512 } },
    ],
    responses: {
      200: jsonResponse('Comparable SEO observations and their changes.', 'SeoTrends'),
      400: errorResponse('Invalid SEO trend selection.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected profile not found.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/keyword-metrics',
    summary: 'Read stored keyword metrics', tags: ['seo'],
    description: "Stored evidence only; never calls a provider. Preserves the selected profile, target, locale and measurement scope. `monthlyDemand` adds up the monthly volume of every saved search that has a figure for each charted month, over the whole update and not only this page. It is absent when the source supplied no comparable months.",
    parameters: [nameParameter, ...seoEvidenceParameters],
    responses: {
      200: jsonResponse('SEO response.', 'SeoKeywordMetricsList'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/domain-intelligence',
    summary: 'Read stored domain intelligence', tags: ['seo'],
    description: "Stored evidence only; never calls a provider. Preserves the selected profile, target, locale and measurement scope.",
    parameters: [nameParameter, ...seoEvidenceParameters],
    responses: {
      200: jsonResponse('SEO response.', 'SeoDomainIntelligenceList'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/ranked-keywords',
    summary: 'Read stored ranked keywords', tags: ['seo'],
    description: "Stored evidence only; never calls a provider. Returns Google searches the target ranks for in the SEO provider's organic database (independent of AI Visibility tracked queries; each row sets trackedInAiVisibility when it matches a tracked query in scope). `previousRank` is the position in the `comparedWith` update, the one before from the same source with the same settings. It is null when that update did not hold the search. Supports filtering by search text (`q`), organic rank band (`band`) and move (`move`), sorting (`sort`), and optional per-URL roll-up (`includePages=true`).",
    parameters: [
      nameParameter, ...seoEvidenceParameters,
      { name: 'q', in: 'query', description: 'Only rows whose search term or ranking URL contains this text, ignoring case.', schema: { type: 'string', minLength: 1, maxLength: 200 } },
      { name: 'band', in: 'query', description: 'Only rows in this organic position band.', schema: { type: 'string', enum: [...seoRankedKeywordBandSchema.options] } },
      { name: 'move', in: 'query', description: 'Only searches whose position moved this way since the update before, from the same source with the same settings. Empty when no earlier update compares.', schema: { type: 'string', enum: [...seoRankedKeywordMoveSchema.options] } },
      { name: 'sort', in: 'query', description: 'Sort after filtering and before pagination: keyword, rank, volume, traffic or difficulty. Prefix with - for descending. Missing values stay last in either direction. Omitted preserves stored order.', schema: { type: 'string', enum: [...seoRankedKeywordSortSchema.options] } },
      { name: 'includePages', in: 'query', description: 'Include server-aggregated per-URL roll-up (`pages`, `totalPages`) over matching rows.', schema: { type: 'boolean' } },
      { name: 'includeSearchConsole', in: 'query', description: 'Add `searchConsole` to each row: the clicks and impressions Google Search Console counted for that exact query over its last 30 published days, named by `searchConsoleWindow`. Null when it reported none.', schema: { type: 'boolean' } },
    ],
    responses: {
      200: jsonResponse('SEO response.', 'SeoRankedKeywordList'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/competitors',
    summary: 'Read stored organic search competitors', tags: ['seo'],
    description: 'Stored whole-domain organic competitor discovery only; never calls a provider. Available for Simple and Advanced project profiles. Each row names its target and source locale. Results are bounded provider database observations, not an exhaustive competitor inventory or a market/Property measurement.',
    parameters: [nameParameter, ...seoEvidenceParameters, { name: 'sort', in: 'query', description: 'Sort the complete saved result before pagination: domain, shared searches, average position or estimated traffic. Prefix with - for descending. Missing values stay last in both directions. Omitted preserves stored order.', schema: { type: 'string', enum: [...seoCompetitorSortSchema.options] } }],
    responses: {
      200: jsonResponse('Saved organic competitor evidence.', 'SeoCompetitorList'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/keyword-gaps',
    summary: 'Read stored organic keyword comparisons', tags: ['seo'],
    description: 'Stored whole-domain comparisons only; never calls a provider. Missing means the source database has a competitor ranking and no target ranking, not absence from Google. Shared includes outranked searches where both domains rank; outranked selects only those with the competitor ahead. Filters apply before pagination; total counts saved rows, not the full provider keyword universe. A signed rankGap is target position minus competitor position and is null when the target is missing.',
    parameters: [nameParameter, ...seoEvidenceParameters, { name: 'kind', in: 'query', description: 'shared includes outranked; missing and outranked select that exact kind. Omitted returns all saved comparisons.', schema: { type: 'string', enum: [...seoKeywordGapKindSchema.options] } }, { name: 'q', in: 'query', description: 'Only rows whose search term or comparison competitor domain contains this text, ignoring case.', schema: { type: 'string', minLength: 1, maxLength: 200 } }, { name: 'sort', in: 'query', description: 'Sort after filtering and before pagination: keyword, kind, target rank, competitor rank, rank gap or monthly search volume. Prefix with - for descending. Missing values stay last in both directions. Omitted preserves stored order.', schema: { type: 'string', enum: [...seoKeywordGapSortSchema.options] } }],
    responses: {
      200: jsonResponse('Saved keyword comparison evidence.', 'SeoKeywordGapList'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/market-rankings',
    summary: 'Read stored market rankings', tags: ['seo'],
    description: "Stored evidence only; never calls a provider. The project's position for each tracked non-brand query, searched on Google from its market's location. searchStatus says how each search ended: in a completed or partial row a null rank means the site was not in the checked results (depth, which is lower when only part of the results came back); a failed or cancelled search keeps its rows with no rank. outcome says where each row landed (a partial search without the site is partly-checked, never not-ranked) and rivalAhead whether a tracked competitor ranks above the site. topCompetitor is the best tracked rival, and rankGap is the target position minus that rival position, null when either rank is unavailable.",
    parameters: [
      nameParameter, ...seoEvidenceParameters,
      { name: 'marketKey', in: 'query', description: 'Only rows for this market (an Advanced market key or a Simple location label).', schema: stringSchema },
      { name: 'regionKey', in: 'query', description: "Only rows whose market sits under this top-level group.", schema: stringSchema },
      { name: 'outcome', in: 'query', description: 'Only rows with this outcome. `lower` is ranks 11 and deeper (`ranks-11-20` or `ranks-21-plus`); `partly-checked` is a partial search that did not reach the site, so ranks past its depth are unknown; `needs-work` is ranks 11 and deeper, not ranked or partly checked; `rival-ahead` is rows where a tracked competitor ranks above the site.', schema: { type: 'string', enum: [...seoMarketRankingFilterSchema.options] } },
      { name: 'q', in: 'query', description: 'Only rows whose query, searched text or market label contains this text, ignoring case.', schema: { type: 'string', minLength: 1, maxLength: 200 } },
      { name: 'sort', in: 'query', description: '`market` (default): region, market, search text. `rank`: best rank first, then partly checked rows, then rows not in the results with the strongest rival first, then searches with no result. `-rank`: rows not in the results first, then partly checked rows, then the worst rank. `query` / `-query`: by query text.', schema: { type: 'string', enum: [...seoMarketRankingSortSchema.options], default: 'market' } },
    ],
    responses: {
      200: jsonResponse('SEO response.', 'SeoMarketRankingList'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/seo/market-rankings/summary',
    summary: 'Summarize stored market rankings by outcome', tags: ['seo'],
    description: 'Stored evidence only; never calls a provider. Outcome counts for the selected scope (the whole profile, one region or one market) and for the groups under it: regions for the whole profile, markets within one region, none within one market. Groups come in needs-work order: most ranks 11-20, then most ranks 21 and deeper.',
    parameters: [
      nameParameter,
      { name: 'profileId', in: 'query', description: 'Exact saved profile. Required when multiple profiles exist.', schema: stringSchema },
      { name: 'runId', in: 'query', description: 'Exact historical refresh. Omit for latest saved evidence for the selected profile.', schema: stringSchema },
      { name: 'marketKey', in: 'query', description: 'Summarize one market (an Advanced market key or a Simple location label).', schema: stringSchema },
      { name: 'regionKey', in: 'query', description: 'Summarize one top-level group and the markets under it.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('SEO response.', 'SeoMarketRankingSummary'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'put', path: '/api/v1/projects/{name}/seo/profiles/{id}',
    summary: 'Save an SEO profile', tags: ['seo'],
    description: "Requires seo.write and an administrator session. Send profile and expectedRevision to check a save against the last read (0 for creation). A bare profile is an unconditional replacement. Saving never starts provider work. Scope, locale, targets, comparison competitors, capabilities, keywords and row limit are identity parameters. Keyword gaps requires one to five explicit competitor root domains; shared and missing datasets are reserved separately for each target/competitor pair. Competitor discovery and keyword gaps support project scope with whole-domain targets only, including Advanced projects.",
    parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Exact project-scoped identifier.', schema: stringSchema }],
    requestBody: { required: true, content: { 'application/json': { schema: {
      oneOf: [
        { $ref: '#/components/schemas/SeoProfileInput' },
        {
          type: 'object', additionalProperties: false, required: ['profile', 'expectedRevision'],
          properties: {
            profile: { $ref: '#/components/schemas/SeoProfileInput' },
            expectedRevision: { type: 'integer', minimum: 0, description: 'Last read profile revision. Zero creates only. A stale edit returns CONFLICT unless identical.' },
          },
        },
      ],
    } } } },
    responses: {
      200: jsonResponse('SEO response.', 'SeoProfile'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'post', path: '/api/v1/projects/{name}/seo/refresh-intents',
    summary: 'Prepare an SEO refresh intent', tags: ['seo'],
    description: "Pure local preview. Does not reserve funds or call a provider. The opaque expiring intent binds the profile revision, scope, adapter catalog and private policy without exposing financial data.",
    parameters: [nameParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SeoRefreshIntentInput' } } } },
    responses: {
      200: jsonResponse('SEO response.', 'SeoQuote'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'post', path: '/api/v1/projects/{name}/seo/sync',
    summary: 'Start an explicit SEO refresh', tags: ['seo'],
    description: "Requires seo.run and an administrator session. The intent token is the complete execution identity. The caller idempotencyKey must be reused for a retry; reusing it for another identity conflicts. All tasks reserve private host policy before dispatch. No implicit refresh occurs on reads.",
    parameters: [nameParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SeoSyncInput' } } } },
    responses: {
      200: jsonResponse('SEO response.', 'SeoRun'),
      202: jsonResponse('SEO refresh accepted.', 'SeoRun'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'post', path: '/api/v1/projects/{name}/seo/runs/{id}/cancel',
    summary: 'Cancel an SEO refresh', tags: ['seo'],
    description: "Requires seo.run and an administrator session. Stops undispatched tasks; already submitted tasks retain their evidence and unresolved liabilities.",
    parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Exact project-scoped identifier.', schema: stringSchema }],
    responses: {
      200: jsonResponse('SEO response.', 'SeoRun'),
      400: errorResponse('Invalid scope or input.'),
      403: errorResponse('Insufficient authority.'),
      404: errorResponse('Project or selected evidence not found.'),
      409: errorResponse('Selection, intent or execution identity changed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/openapi.json',
    summary: 'Get the OpenAPI document',
    description: 'Machine-readable description of the Canonry API surface.',
    tags: ['meta'],
    auth: false,
    responses: {
      200: rawJsonResponse('OpenAPI document.', looseObjectSchema),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/google/gsc/sitemaps/submit',
    summary: 'Submit GSC sitemaps',
    description: "Submits sitemap URLs to Google Search Console sequentially. An accepted result means Google accepted the submit/refetch request; it does not indicate indexing. Answers 200 when some sitemaps fail. A failed item carries `code`: VALIDATION_ERROR, NOT_FOUND or FORBIDDEN is the caller's to fix; PROVIDER_ERROR (rate limited, an upstream 5xx, or no answer) is worth retrying later.",
    tags: ['google'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['sitemapUrls'],
            additionalProperties: false,
            properties: {
              sitemapUrls: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string', format: 'uri', pattern: '^https?://' } },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Per-sitemap submission results returned.', 'GscSubmitSitemapsResponseDto'),
      400: errorResponse('Invalid sitemap request, property ownership, or OAuth scope.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects',
    summary: 'Create a project',
    description:
      'Creates a new project with create-only semantics for the domain-first launchpad. The server normalizes the project name and canonical domain; a normalized-name collision returns 409 and never updates the existing project.',
    tags: ['projects'],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectCreateRequest' },
        },
      },
    },
    responses: {
      201: jsonResponse('Project created.', 'ProjectDto'),
      400: errorResponse('Invalid project payload, normalized name, or canonical domain.'),
      403: errorResponse('The caller lacks broad projects.write authority.'),
      409: errorResponse('A project with the normalized name already exists.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}',
    summary: 'Create or update a project',
    tags: ['projects'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectUpsertRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Project updated.', 'ProjectDto'),
      201: jsonResponse('Project created.', 'ProjectDto'),
    },
  },
  {
    method: 'patch',
    path: '/api/v1/projects/{name}',
    summary: 'Update named project fields',
    description: 'Updates only the named project fields. Omitted fields keep their stored values, measurement lists merge one level, and expectedConfigRevision provides compare-and-swap protection.',
    tags: ['projects'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectPatchRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Project updated.', 'ProjectDto'),
      400: errorResponse('Invalid project patch.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('The project revision is stale.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/measurement-discovery',
    summary: 'Discover measurement Targets from a sitemap',
    description: 'Fetches a public sitemap under bounded network policy, lists its folders of project-owned pages, and applies the supplied deterministic route rule. With a rule, every accepted URL is classified as proposed, alias, shared, unmatched, or excluded. Without one, only the folders are listed, so a rule can be chosen from them. No plan is published.',
    tags: ['measurement-plans'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/MeasurementDiscoveryRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Deterministic sitemap classification returned.', 'MeasurementDiscoveryResponse'),
      400: errorResponse('The sitemap URL or discovery rule is invalid.'),
      403: errorResponse('The API key lacks measurement-plan.write.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('The sitemap could not be fetched safely.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-plan',
    summary: 'Get the active measurement plan',
    description: 'Returns the active immutable measurement-plan revision, or an explicit null active state for a planless project.',
    tags: ['measurement-plans'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Active measurement plan returned.', 'MeasurementPlanResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/measurement-plan',
    summary: 'Publish a measurement-plan revision (legacy schema v1)',
    description: 'Legacy schema-v1 publish. Compares the caller-observed active revision, then validates and canonicalizes the plan against current project domains, locations, and tracked queries. Identical active content is idempotent; restoring older content creates a new immutable revision. Refuses when the active revision is schema v2 rather than downgrade it; publish v2 plans through the draft flow (POST .../measurement-plan/draft/actions/publish).',
    tags: ['measurement-plans'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/MeasurementPlanPublishRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('The identical active revision was returned.', 'MeasurementPlanResponse'),
      201: jsonResponse('A new immutable revision was published.', 'MeasurementPlanResponse'),
      400: errorResponse('The measurement plan or publish request is invalid.'),
      409: errorResponse('The active measurement-plan revision changed after the caller loaded it.'),
      403: errorResponse('The API key lacks measurement-plan.write.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/measurement-plan/compile-preview',
    summary: 'Compile a measurement plan without publishing',
    description: 'Validates and compiles a candidate Target/group plan without writing state. Invalid authoring returns HTTP 200 with ok=false and typed checks; valid authoring returns frozen execution counts, expected snapshot slots, deduplication savings, and warnings.',
    tags: ['measurement-plans'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/MeasurementPlanInput' },
        },
      },
    },
    responses: {
      200: jsonResponse('Compiled measurement-plan preview returned.', 'MeasurementPlanCompilePreviewResponse'),
      403: errorResponse('The API key lacks measurement-plan.write.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/measurement-plan/diff-preview',
    summary: 'Preview a measurement-plan change',
    description: 'Compiles a candidate plan and compares its Targets, groups, query selections, and execution graph with the active immutable revision without writing state. Invalid authoring returns HTTP 200 with ok=false, typed checks, and a null diff.',
    tags: ['measurement-plans'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/MeasurementPlanInput' },
        },
      },
    },
    responses: {
      200: jsonResponse('Semantic measurement-plan diff returned.', 'MeasurementPlanDiffPreviewResponse'),
      403: errorResponse('The API key lacks measurement-plan.write.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-plan/versions',
    summary: 'List measurement-plan revisions',
    tags: ['measurement-plans'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Measurement-plan revision metadata returned.', 'MeasurementPlanVersionsResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/measurement-plan/segments/{stableKey}/retire',
    summary: 'Permanently retire a measurement segment key',
    description: 'Retires an inactive stable Target or group key so it cannot be reused. Idempotent. First publish a revision without the segment; retirement does not unretire.',
    tags: ['measurement-plans'],
    parameters: [nameParameter, { name: 'stableKey', in: 'path', required: true, description: 'Stable Target or group key to retire.', schema: stringSchema }],
    responses: {
      200: jsonResponse('Segment retirement state returned.', 'MeasurementSegmentRetirementResponse'),
      400: errorResponse('The segment remains in the active measurement-plan revision.'),
      403: errorResponse('The API key lacks measurement-plan.write.'),
      404: errorResponse('Project or measurement segment not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-plan/versions/{revision}',
    summary: 'Get a measurement-plan revision',
    tags: ['measurement-plans'],
    parameters: [nameParameter, measurementPlanRevisionParameter],
    responses: {
      200: jsonResponse('Immutable measurement-plan revision returned.', 'MeasurementPlanVersionResponse'),
      404: errorResponse('Project or revision not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-report',
    summary: 'Get a revision-pinned measurement report',
    description: 'Builds the Target, group, and evidence report from the immutable plan revision and either its latest eligible stored run or the exact eligible runId supplied by the caller. On a schema v2 revision every rate is taken over one query class, non-brand unless queryClass names another; the response echoes the class it served. Missing run population remains explicit and never triggers live provider execution.',
    tags: ['measurement-plans'],
    parameters: [nameParameter, measurementReportRevisionParameter, measurementReportRunParameter, measurementReportQueryClassParameter],
    responses: {
      200: jsonResponse('Revision-pinned measurement report returned.', 'MeasurementReportResponse'),
      400: errorResponse('The revision or queryClass parameter is invalid, or a class was requested for a schema v1 revision.'),
      404: errorResponse('Project, measurement-plan revision, or requested run not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-setup',
    summary: 'Get the measurement setup state',
    description: 'Returns exactly one state, evaluated in a fixed precedence: republish_required, setup_in_progress, awaiting_first_run, operational, simple. A draft over an active v1 plan is republish_required, because republishing is the blocking action.',
    tags: ['measurement-plans'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Setup state and its next action returned.', 'MeasurementSetupResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-plan/draft',
    summary: 'Get the server-side setup draft',
    description: 'Returns the single draft for the project, or an explicit null for a project with none. The response ETag is required on every subsequent mutation.',
    tags: ['measurement-plans'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Draft and its ETag returned.', 'MeasurementDraftResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-plan/draft/targets',
    summary: 'Page the draft Targets',
    description: 'Cursor-paginated and deterministically ordered by normalized label then stable key. Serves a thousand Targets without client-side truncation.',
    tags: ['measurement-plans'],
    parameters: measurementDraftCollectionParameters,
    responses: {
      200: jsonResponse('Draft Target page returned.', 'MeasurementDraftTargetPage'),
      404: errorResponse('Project or draft not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-plan/draft/assignments',
    summary: 'Page the draft assignments',
    description: 'Cursor-paginated Target-owned query assignments, each carrying its class and where that class came from.',
    tags: ['measurement-plans'],
    parameters: measurementDraftCollectionParameters,
    responses: {
      200: jsonResponse('Draft assignment page returned.', 'MeasurementDraftAssignmentPage'),
      404: errorResponse('Project or draft not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-plan/draft/groups',
    summary: 'Page the draft groups',
    description: 'Cursor-paginated reporting groups and their confirmed competitors. Groups never hold queries or execution context.',
    tags: ['measurement-plans'],
    parameters: measurementDraftCollectionParameters,
    responses: {
      200: jsonResponse('Draft group page returned.', 'MeasurementDraftGroupPage'),
      404: errorResponse('Project or draft not found.'),
    },
  },
  measurementDraftAction({
    action: 'create',
    summary: 'Start a setup draft',
    description: 'Creates the single draft for the project, recording the active revision it was created from. A draft never changes the active mode.',
    request: 'MeasurementDraftCreateRequest',
    requiresDraftEtag: false,
  }),
  measurementDraftAction({
    action: 'import-sitemap',
    summary: 'Import a sitemap into the draft',
    description: 'Fetches an operator-supplied sitemap under strict egress policy and records the deterministic discovery inputs on the draft. It proposes Targets for review; it never publishes a plan or starts a run. A page name that includes a project brand name counts as a mention. Any other page name does not, and comes back as a `target-name-without-brand` warning: confirm it with `confirm-target-names`, or give the Target other names.',
    request: 'MeasurementDraftImportSitemapRequest',
  }),
  measurementDraftAction({
    action: 'apply-sitemap-selection',
    summary: 'Apply the operator selection from discovery',
    description: 'Turns reviewed discovery proposals into new or rebound Targets. An optional complete Property selection also applies inclusion, assignment cleanup and group cleanup in the same ETag-guarded commit. Ambiguity is never resolved automatically.',
    request: 'MeasurementDraftApplySitemapSelectionRequest',
  }),
  measurementDraftAction({
    action: 'upsert-target',
    summary: 'Add or update a draft Target',
    request: 'MeasurementDraftUpsertTargetRequest',
  }),
  measurementDraftAction({
    action: 'rename-target',
    summary: 'Rename a draft Target',
    description: 'Changes the label. A Target without mention names also gets the new label as its first one when that includes a project brand name. The stable key, its assignments and its group membership are untouched.',
    request: 'MeasurementDraftRenameTargetRequest',
  }),
  measurementDraftAction({
    action: 'confirm-target-names',
    summary: 'Count draft Target names as mentions',
    description: 'Adds each Target\'s own name to the names that count as a mention. Sitemap import leaves a name without the brand out, because an answer about another business can use it too. A name under the length floor stays out and comes back as a warning. The first name of an imported Target also makes queries with that name branded for it; a class an operator chose stays.',
    request: 'MeasurementDraftConfirmTargetNamesRequest',
  }),
  measurementDraftAction({
    action: 'merge-targets',
    summary: 'Merge draft Targets into one',
    description: 'The survivor keeps its stable key, and the merged Targets contribute their assignments and group membership.',
    request: 'MeasurementDraftMergeTargetsRequest',
  }),
  measurementDraftAction({
    action: 'exclude-target',
    summary: 'Exclude a draft Target',
    description: 'Excluded Targets stay in the draft for review but never compile. The optional `assignments-and-group-memberships` cleanup removes that Target\'s query assignments and every group membership in the same ETag-guarded mutation; omitting it preserves the reversible legacy behavior.',
    request: 'MeasurementDraftExcludeTargetRequest',
  }),
  measurementDraftAction({
    action: 'rebind-target',
    summary: 'Rebind a draft Target to a new discovered URL',
    description: 'Preserves the stable key, the assignments and the group membership, so history follows the Target across a site restructure.',
    request: 'MeasurementDraftRebindTargetRequest',
  }),
  measurementDraftAction({
    action: 'apply-assignments',
    summary: 'Assign project queries to draft Targets',
    description: 'Accepts the compatible singular `targetKey` or a bulk audience of `targetKeys` and `groupKeys`. Groups resolve server-side to included Properties; the server validates the full cross product and writes one canonical draft mutation.',
    request: 'MeasurementDraftApplyAssignmentsRequest',
  }),
  measurementDraftAction({
    action: 'preview-assignments',
    summary: 'Preview audience assignment impact',
    description: 'Resolves the selected Properties and groups, then returns exact new assignment and provider-call impact without changing the draft or starting provider work.',
    request: 'MeasurementDraftPreviewAssignmentsRequest',
    response: 'MeasurementDraftPreviewAssignmentsResponse',
    responseDescription: 'Resolved audience and assignment execution impact returned.',
    readOnly: true,
    rateLimited: true,
  }),
  measurementDraftAction({
    action: 'replace-assignments',
    summary: 'Replace the audience for project queries',
    description: 'Atomically removes every prior Property assignment for the named questions and writes the exact resolved audience. Other questions are untouched.',
    request: 'MeasurementDraftReplaceAssignmentsRequest',
  }),
  measurementDraftAction({
    action: 'apply-paired-assignments',
    summary: 'Assign each query to the one Target it names',
    description: 'Takes explicit (targetKey, queryId) pairs, so N pairs create at most N assignments. Use it when each question names its own Property; `apply-assignments` is a cross product and would multiply the two lists together.',
    request: 'MeasurementDraftApplyPairedAssignmentsRequest',
  }),
  measurementDraftAction({
    action: 'preview-route-markets',
    summary: 'Preview exact market engine routing',
    description: 'Previews provider and model changes for exact edges in the selected markets. Frozen locations and unrelated or shared market edges are preserved.',
    request: 'MeasurementDraftRouteMarketsRequest',
    response: 'MeasurementDraftPreviewMarketRoutingResponse',
    responseDescription: 'Matched market edges and execution impact returned.',
    readOnly: true,
    rateLimited: true,
  }),
  measurementDraftAction({
    action: 'route-markets',
    summary: 'Route selected market edges through an engine',
    description: 'Changes provider and model identity only for exact edges in the selected markets. It preserves every frozen location and clones contexts shared with an unselected market.',
    request: 'MeasurementDraftRouteMarketsRequest',
  }),
  measurementDraftAction({
    action: 'remove-assignment',
    summary: 'Remove one query assignment from draft Targets',
    description: 'Accepts the compatible singular `targetKey` or a bulk `targetKeys` selection. It removes assignments only; the project query behind them is never deleted.',
    request: 'MeasurementDraftRemoveAssignmentRequest',
  }),
  measurementDraftAction({
    action: 'clear-assignments',
    summary: 'Clear every assignment on a draft Target',
    request: 'MeasurementDraftClearAssignmentsRequest',
  }),
  measurementDraftAction({
    action: 'classify-assignments',
    summary: 'Classify assignments as Branded or Non-brand',
    description: 'Always records the class as operator-sourced, so a later rule proposal cannot overwrite it. The class belongs to the assignment, so one query can be Branded for one Target and Non-brand for another.',
    request: 'MeasurementDraftClassifyAssignmentsRequest',
  }),
  measurementDraftAction({
    action: 'upsert-group',
    summary: 'Add or update a draft group',
    description: 'Reporting membership only. When `competitors` is present it replaces the complete competitor list atomically; omission preserves the existing list for backward compatibility. A payload carrying queries, providers, locations or models is rejected.',
    request: 'MeasurementDraftUpsertGroupRequest',
  }),
  measurementDraftAction({
    action: 'upsert-market',
    summary: 'Configure an explicit market name and frozen membership',
    description: 'Adds or updates a reporting market using existing frozen assignment edges. It never infers geography from groups or creates query executions. Requires draft review and publication before Research can select it.',
    request: 'MeasurementDraftUpsertMarketRequest',
  }),
  measurementDraftAction({
    action: 'remove-group',
    summary: 'Remove a draft group',
    request: 'MeasurementDraftRemoveGroupRequest',
  }),
  measurementDraftAction({
    action: 'preview-group-membership',
    summary: 'Preview group membership CSV',
    description: 'Parses and resolves a bounded CSV against the current draft, returning deterministic row outcomes and checksums. It writes nothing.',
    request: 'MeasurementDraftPreviewGroupMembershipRequest',
    response: 'MeasurementDraftPreviewGroupMembershipResponse',
    responseDescription: 'CSV row outcomes and proposed group changes returned.',
    readOnly: true,
    payloadTooLarge: true,
    rateLimited: true,
  }),
  measurementDraftAction({
    action: 'apply-group-membership',
    summary: 'Apply reviewed group membership CSV rows',
    description: 'Reparses the CSV under the previewed draft ETag, verifies both checksums, and atomically applies only the explicitly accepted matched rows.',
    request: 'MeasurementDraftApplyGroupMembershipRequest',
    response: 'MeasurementDraftApplyGroupMembershipResponse',
    responseDescription: 'Reviewed group memberships applied.',
    payloadTooLarge: true,
  }),
  measurementDraftAction({
    action: 'upsert-competitor',
    summary: 'Add or update a group competitor',
    request: 'MeasurementDraftUpsertCompetitorRequest',
  }),
  measurementDraftAction({
    action: 'pin-competitor',
    summary: 'Pin an observed Advanced Measurement competitor',
    description: 'Atomically upserts one competitor into a pending market draft and returns the recomputed draft state. It is guarded by the active published revision, leaves that frozen revision unchanged, and is safe to retry with the same idempotency key. `aliases` replaces the names saved for the competitor; `addAliases` adds to them. A pin is counted next to the tracked competitors, so one that answers to a tracked competitor\'s curated alias (reason `claimed-by-alias`), or whose label or alias overlaps a tracked competitor\'s own domain label or host (reason `other-competitor`), is rejected (400, `rejectedAliases`); upsert-competitor, upsert-group and publish refuse the same new pins and new pin names.',
    request: 'MeasurementDraftPinCompetitorRequest',
    response: 'MeasurementDraftPinCompetitorResponse',
    responseDescription: 'Pending draft competitor pinned; the active published revision is unchanged.',
    requiresDraftEtag: false,
  }),
  measurementDraftAction({
    action: 'remove-competitor',
    summary: 'Remove a group competitor',
    request: 'MeasurementDraftRemoveCompetitorRequest',
  }),
  measurementDraftAction({
    action: 'compile-preview',
    summary: 'Compile the draft without publishing',
    description: 'Compiles the stored draft and returns the compiled checksum the publish guard expects. Writes nothing, so a view-only account can call it.',
    response: 'MeasurementDraftCompilePreviewResponse',
    responseDescription: 'Compiled draft preview returned. Invalid authoring returns ok=false with typed checks.',
    readOnly: true,
  }),
  measurementDraftAction({
    action: 'diff-preview',
    summary: 'Compare the draft with the active revision',
    description: 'Compiles the stored draft and reports the keys that changed against the active revision. Writes nothing.',
    response: 'MeasurementDraftDiffPreviewResponse',
    responseDescription: 'Draft diff returned. Invalid authoring returns ok=false with a null diff.',
    readOnly: true,
  }),
  measurementDraftAction({
    action: 'publish',
    summary: 'Publish the draft as a new revision',
    description: 'Recompiles server-side and refuses content that changed after review. Content identical to the active revision is a no-op returning it; content identical to an older revision publishes as a new revision, so a revert is a first-class operation. Publishing never starts a run.',
    request: 'MeasurementDraftPublishRequest',
    response: 'MeasurementPlanV2PublishResponse',
    responseDescription: 'The published revision, or the unchanged active revision when the content was identical to it.',
  }),
  measurementDraftAction({
    action: 'discard',
    summary: 'Discard the draft',
    response: 'MeasurementDraftDiscardResponse',
    responseDescription: 'Draft discarded.',
  }),
  {
    method: 'post',
    path: '/api/v1/projects/{name}/measurement-plan/actions/deactivate',
    summary: 'Deactivate the active measurement plan',
    description: 'Deletes the active-plan pointer and nothing else. Schedules, runs, queries, versions and evidence are untouched, and the revisions stay readable.',
    tags: ['measurement-plans'],
    parameters: [nameParameter, measurementIdempotencyKeyParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': { schema: { $ref: '#/components/schemas/MeasurementPlanDeactivateRequest' } },
      },
    },
    responses: {
      200: jsonResponse('The plan pointer was removed.', 'MeasurementPlanDeactivateResponse'),
      403: errorResponse('The caller may read the plan but not deactivate it.'),
      404: errorResponse('Project or active plan not found.'),
      409: errorResponse('The active revision changed after the caller loaded it.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-overview',
    summary: 'Get the scoped measurement overview',
    description: 'Aggregates one revision-pinned run snapshot for All Properties, a group, a market, or a single Property. A group reads every query its Properties are assigned; a market reads only its own frozen queries, the population the dashboard\'s market view reads, and the response scope names which kind was read. Rates are taken over one query class, non-brand unless queryClass names another; all pools branded with non-brand and is served only when asked for. This is snapshot ranking only: it never infers a trend or compares evidence across revisions. Without runId the most recent completed run pinned to the active revision is used; once paging begins, the cursor pins that revision, displayed run, evidence snapshot, and result filters. A run pinned to another revision is refused rather than joined, and appended evidence on a mutable named run invalidates its cursor. On a schema v2 plan every Property row carries its metro (the top-level group holding it, or null) and, when it sits in several top-level groups, otherMetros. Metrics are computed before search is applied, and a metric with no evidence is unavailable rather than zero. For coverage sorts, unavailable rows form the first bucket in either direction before available numeric rates follow the requested direction.',
    tags: ['measurement-plans'],
    parameters: [
      nameParameter,
      { name: 'compact', in: 'query', description: 'Return whole rows within 18,000 UTF-16 code units of formatted JSON. Metadata identifies omitted details. Default false for compatibility.', schema: { type: 'boolean' } },
      { name: 'scope', in: 'query', required: true, description: 'Reporting scope. group is every query of the group\'s Properties; market is only the market\'s own queries.', schema: { type: 'string', enum: ['all', 'group', 'market', 'property'] } },
      { name: 'groupKey', in: 'query', description: 'Group stable key, required when scope is "group".', schema: stringSchema },
      { name: 'marketKey', in: 'query', description: 'Market stable key (a frozen reporting scope), required when scope is "market" and refused (400) with any other scope.', schema: stringSchema },
      { name: 'targetKey', in: 'query', description: 'Target stable key, required when scope is "property".', schema: stringSchema },
      { name: 'queryClass', in: 'query', description: 'Query class the rates are taken over. Defaults to non-brand; read branded as a separate request. all pools branded and non-brand into one rate.', schema: { type: 'string', enum: ['non-brand', 'branded', 'all'], default: 'non-brand' } },
      { name: 'provider', in: 'query', description: 'Restrict to one answer provider.', schema: stringSchema },
      { name: 'location', in: 'query', description: 'Restrict to one execution location label.', schema: stringSchema },
      { name: 'from', in: 'query', description: 'Inclusive start of the window (YYYY-MM-DD).', schema: stringSchema },
      { name: 'to', in: 'query', description: 'Inclusive end of the window (YYYY-MM-DD).', schema: stringSchema },
      { name: 'runId', in: 'query', description: 'Display this run. It must be pinned to the active revision. This is also the only way to display a scoped spot check.', schema: stringSchema },
      measurementSearchParameter,
      measurementOverviewSortParameter,
      measurementOverviewCursorParameter,
      measurementLimitParameter,
    ],
    responses: {
      200: jsonResponse('Scoped measurement overview returned.', 'MeasurementOverviewResponse'),
      400: errorResponse('The scope or its required key is invalid.'),
      404: errorResponse('Project not found.'),
      422: errorResponse('The named run is pinned to a different plan revision.'),
    },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/sentiment/settings', summary: 'Read sentiment configuration and readiness', tags: ['sentiment'], parameters: [nameParameter],
    responses: { 200: jsonResponse('Secret-free configuration and effective permissions.', 'SentimentSettings'), 404: errorResponse('Project not found.') },
  },
  {
    method: 'put', path: '/api/v1/projects/{name}/sentiment/settings', summary: 'Configure project sentiment', tags: ['sentiment'], parameters: [nameParameter],
    description: 'Install administrators only. Enabling processes future eligible completions; historical backfill is explicit. Stance-only evaluator definitions are immutable and comparisons preserve their identity. TypeSafe credentials remain local install configuration.',
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SentimentSettingsUpdate' } } } },
    responses: { 200: jsonResponse('Updated project configuration.', 'SentimentSettings'), 400: errorResponse('Invalid configuration or install unavailable.'), 403: errorResponse('Install administrator required.'), 404: errorResponse('Project not found.') },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/sentiment', summary: 'Read stored class-separated sentiment and coverage', tags: ['sentiment'],
    parameters: [nameParameter, ...sentimentSelectionParameters,
      { name: 'include', in: 'query', description: 'Opt-in per-query detail, repeated or comma-separated. Omitted, query rows are compact unless queryId names one query. Tuning, not identity.', style: 'form', explode: true, schema: { type: 'array', items: { type: 'string', enum: ['assessments', 'locations'] }, maxItems: 2 } },
      { name: 'queryLimit', in: 'query', description: 'Query rows per page; tuning.', schema: { type: 'integer', minimum: 1, maximum: 500, default: 25 } },
      { name: 'queryCursor', in: 'query', description: 'Opaque queryPage.nextCursor bound to the resolved selection.', schema: stringSchema }],
    description: 'Stored reads never call TypeSafe. Favorable rate is favorable divided by favorable plus mixed plus unfavorable. All scope filters are identity-bearing; overlapping usage edges count each answer-subject assessment once. Incomplete source sweeps and probes cannot supply the headline. Query rows are sorted by query text, paged by queryLimit, and are per Advanced execution node; per-engine assessments and per-location aggregates are opt-in through include.',
    responses: { 200: jsonResponse('Stored scores, exclusions, coverage, and a page of frozen query aggregates, with per-engine subject assessments and location aggregates when included.', 'SentimentSummary'), 400: errorResponse('Invalid selection.'), 404: errorResponse('Project or selected source not found.') },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/sentiment/evidence', summary: 'Read verbatim sentiment evidence', tags: ['sentiment'],
    parameters: [nameParameter, ...sentimentSelectionParameters, { name: 'assessmentId', in: 'query', description: 'Exact stored assessment within the authorized source, subject, scope, and evaluator selection. Does not widen access.', schema: stringSchema }, { name: 'outcome', in: 'query', description: 'Outcomes to keep, repeated or comma-separated (for example mixed,unfavorable). Narrows the page to assessments with these outcomes; never changes how they were scored.', style: 'form', explode: true, schema: { type: 'array', items: { type: 'string', enum: [...sentimentOutcomeSchema.options] }, minItems: 1 } }, { name: 'cursor', in: 'query', description: 'Opaque cursor bound to every selection field and resolved evaluator ID.', schema: stringSchema }, { name: 'limit', in: 'query', description: 'Page size only; does not change assessment identity.', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } }],
    responses: { 200: jsonResponse('Stored answer-subject evidence page.', 'SentimentEvidencePage'), 400: errorResponse('Invalid cursor or selection.'), 404: errorResponse('Project or selected source not found.') },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/sentiment/compare', summary: 'Compare compatible stored sentiment periods', tags: ['sentiment'],
    parameters: [nameParameter, ...sentimentSelectionParameters, ...['fromRunId', 'toRunId'].map(name => ({ name, in: 'query' as const, required: true, description: name === 'fromRunId' ? 'Exact source run or previous-rated to resolve the preceding rated run in this scope. Identical run IDs are refused.' : 'Exact target run for this period.', schema: stringSchema }))],
    responses: { 200: jsonResponse('Matched units, exclusions, and conservative comparison or refusal reasons.', 'SentimentComparison'), 400: errorResponse('Invalid comparison selection.'), 404: errorResponse('Project or selected source not found.') },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/sentiment/backfill-preview', summary: 'Preview a bounded stored sentiment backfill', tags: ['sentiment'],
    description: 'No provider calls. Explicit run IDs or a bounded date range are required. All selection and evaluator fields are identity-bearing. Submission pins this preview; changed selection requires a fresh preview.',
    parameters: [nameParameter, ...sentimentSelectionParameters, ...['from', 'to'].map(name => ({ name, in: 'query' as const, description: 'Inclusive ISO date-time bound.', schema: { type: 'string', format: 'date-time' } }))],
    responses: { 200: jsonResponse('Frozen selection, skipped work, and labeled estimates.', 'SentimentBackfillPreview'), 400: errorResponse('Invalid or unbounded selection.'), 404: errorResponse('Project or selected source not found.') },
  },
  {
    method: 'post', path: '/api/v1/projects/{name}/sentiment/backfills', summary: 'Submit an explicit sentiment backfill', tags: ['sentiment'], parameters: [nameParameter],
    description: 'Install administrator required. The idempotency key is scoped to project and action. Identical authorized replays return their original receipt even after preview expiry or disablement; changed payloads conflict.',
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SentimentBackfillRequest' } } } },
    responses: { 200: jsonResponse('Durable job receipt.', 'SentimentJob'), 400: errorResponse('Expired or changed preview, or sentiment unavailable.'), 403: errorResponse('Install administrator required.'), 404: errorResponse('Project not found.'), 409: errorResponse('Idempotency key payload conflict.') },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/sentiment/jobs', summary: 'List automatic and backfill sentiment jobs', tags: ['sentiment'], parameters: [nameParameter],
    responses: { 200: jsonResponse('Newest 100 job summaries with SQL-counted outcomes and attemptCount; attempt receipts are paged on the job read.', 'SentimentJobs'), 404: errorResponse('Project not found.') },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/sentiment/jobs/{jobId}', summary: 'Read a sentiment job and attempt receipts', tags: ['sentiment'],
    parameters: [nameParameter, { name: 'jobId', in: 'path', required: true, description: 'Project-owned job identity.', schema: stringSchema },
      { name: 'attemptLimit', in: 'query', description: 'Attempt receipts per page, newest first; tuning.', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
      { name: 'attemptCursor', in: 'query', description: 'Opaque nextAttemptCursor bound to this job.', schema: stringSchema }],
    responses: { 200: jsonResponse('Coverage, cancellation, attemptCount, and one page of attempt receipts with reported or unknown usage.', 'SentimentJob'), 404: errorResponse('Project or job not found.') },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/visibility-report',
    summary: 'Read a consistently scoped AI visibility report',
    description: 'Stored official evidence only. Summary, trend, queries and competitor metrics use one selection and server-owned denominators. With queryClass=all, a selected Simple sweep also returns engine coverage across all queries in allQueryProviders. Market scopes select frozen execution edges. Groups remain property collections. Research and probe answers are excluded. Material plan changes retain the prior measured definition until a new sweep.',
    tags: ['measurement-plans'],
    parameters: [
      nameParameter,
      { name: 'mode', in: 'query', description: 'Auto selects the current project measurement mode.', schema: { type: 'string', enum: ['auto', 'simple', 'advanced'], default: 'auto' } },
      { name: 'scope', in: 'query', description: 'A project, property collection, frozen market edge set, or property.', schema: { type: 'string', enum: ['project', 'group', 'market', 'property'], default: 'project' } },
      { name: 'scopeKey', in: 'query', description: 'Stable scope key. Required for non-project scopes.', schema: stringSchema },
      { name: 'marketKey', in: 'query', description: 'Limit project, group, or property results to the exact frozen market edges. Omit when scope is market.', schema: stringSchema },
      { name: 'queryClass', in: 'query', description: 'All returns separate populations and, for a selected Simple sweep, engine totals across all queries.', schema: { type: 'string', enum: ['non-brand', 'branded', 'unknown', 'all'], default: 'non-brand' } },
      ...Object.entries({ provider: 'Exact answer engine.', model: 'Exact observed model.', location: 'Exact location label, or none for no location.', from: 'Inclusive ISO start time.', to: 'Inclusive ISO end time.', runId: 'Exact official measured run, independent of browser drawer state.', queryKey: 'Exact query-context key for answer detail.', queryId: 'Tracked query identity for answer detail; mutually exclusive with queryKey.', cursor: 'Opaque page cursor. Reuse with the identical selection.', search: 'Query list search only. Does not change summary or trend denominators.' }).map(([name, description]) => ({ name, in: 'query' as const, description, schema: stringSchema })),
      { name: 'change', in: 'query', description: 'Query list only: the queries with an answer that lost, or gained, a mention or a citation since the sweep in comparison. Empty when that comparison is unavailable.', schema: { type: 'string', enum: ['lost', 'gained'] } },
      { name: 'revision', in: 'query', description: 'Exact frozen measurement revision.', schema: { type: 'integer', minimum: 1 } },
      { name: 'limit', in: 'query', description: 'Maximum query or answer rows per page.', schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 } },
    ],
    responses: {
      200: jsonResponse('Scoped report and frozen provenance.', 'VisibilityReportResponse'),
      400: errorResponse('Invalid selection. mode=simple without runId on a project with an active v2 plan is 400; use mode advanced or omit mode.'),
      404: errorResponse('Project, scope, revision, or run not found.'),
      409: errorResponse('The evidence changed while paging.'),
      429: errorResponse('The large visibility report queue is full. Retry shortly.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-property-evidence',
    summary: 'Page one Property\'s evidence',
    description: 'Returns the evidence rows for exactly one Property out of one revision-pinned run, optionally narrowed to a question class, provider, or location. shape chooses what a row is: sources (the default) is one row per cited URL, answers is one row per measured answer with its cited URLs nested inside, other-queries is one row per answer to a query not assigned to this Property that cited its pages (outside its rates). Prefer answers to explain a gap — an answer that mentioned the Property without linking it, or that named nobody, has no URL to hang a source row on and is invisible in the default shape. Run selection matches the overview: the most recent completed run pinned to the active revision unless runId names another. Use this rather than GET /measurement-report when you want one Property — the report reconstructs every group and Target for a revision and does not paginate. Not available for a schema v1 revision, which records no question class to scope by. An empty page under measurement.state = not_measured means the Property has not been measured, which is not the same statement as a measured Property with no evidence.',
    tags: ['measurement-plans'],
    parameters: [
      nameParameter,
      { name: 'targetKey', in: 'query', required: true, description: 'Target stable key of the Property to read.', schema: stringSchema },
      { name: 'queryClass', in: 'query', description: 'Restrict to one question class. Never pooled across classes.', schema: { type: 'string', enum: ['all', 'branded', 'non-brand'] } },
      { name: 'provider', in: 'query', description: 'Restrict to one answer provider.', schema: stringSchema },
      { name: 'location', in: 'query', description: 'Restrict to one execution location label.', schema: stringSchema },
      { name: 'runId', in: 'query', description: 'Display this run. It must be pinned to the active revision.', schema: stringSchema },
      measurementPropertyEvidenceShapeParameter,
      measurementPropertyEvidenceCursorParameter,
      measurementLimitParameter,
    ],
    responses: {
      200: jsonResponse('One Property\'s evidence page returned.', 'MeasurementPropertyEvidenceResponse'),
      400: errorResponse('The Property key, cursor, or revision schema version is invalid.'),
      404: errorResponse('Project, active measurement plan, or requested run not found.'),
      422: errorResponse('The named run is pinned to a different plan revision.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-portfolio-summary',
    summary: 'Get the weakest measured Properties',
    description: 'Returns a compact, revision-pinned portfolio ranking from stored results, plus a worst-first market roll-up. It defaults to non-brand queries, ranks measured mention coverage before citation coverage, and keeps unavailable rows separate from measured weakness. Every Property row carries its metro, submarkets and query count; weakest rows also carry namedInsteadInAnswerText (names written in the answer text of answers that neither named nor cited the Property, counted by answer, a tracked competitor once under the name the dashboard gives it) and citedDomains (domains cited by the Property\'s answers, counted by answer, every engine included). tiedAtWeakest reports Properties sharing the weakest rates; over the whole tie, not just the returned rows, byMetro counts the tied Properties per metro label (a Property in two metros counts in both) and namedInstead ranks the names written in the answer text of the tie\'s answers that neither named nor cited the Property (distinct answers, never citations). weakestAnswerSources ranks the domains cited across the weakest and tied Properties, each answer once. markets holds one level by default (top-level markets, or direct children of the selected group), worst-first; raw reads return all markets and compact reads return bounded summaries or list=markets pages. includeNestedMarkets selects every level. propertiesNeverMentioned counts zero mentions even if a Property was cited. tiedAtWeakest requires both zero mentions and zero citations. Compact nextCursor advances only pageList, default weakest-properties. Other default first-page lists are bounded summaries and later pages omit their row bodies. list selects one complete ranking, market or evidence list without repeating sibling rows; totals stay complete. List, filters, revision, run and evidence are bound to the cursor; limit may change. Every market is scoped to the displayed run, so a market row matches that market read with groupKey; markets may share Properties and never sum to the portfolio totals. It never starts provider work.',
    tags: ['measurement-plans'],
    parameters: [
      nameParameter,
      { name: 'compact', in: 'query', description: 'Return whole rows of pageList (default weakest-properties) within 18,000 UTF-16 code units of formatted JSON. Other initial lists are bounded summaries. Default false for compatibility.', schema: { type: 'boolean' } },
      { name: 'cursor', in: 'query', description: 'nextCursor from the preceding compact page; keep every selection unchanged.', schema: stringSchema },
      { name: 'list', in: 'query', description: 'Compact page selection identity; enumerate this list only and omit sibling row lists. observed-names and cited-domains require answers=not-mentioned. Keep unchanged across cursors.', schema: { type: 'string', enum: ['weakest-properties', 'strongest-mentions', 'weakest-mentions', 'excluded-mentions', 'markets', 'observed-names', 'cited-domains'] } },
      { name: 'answers', in: 'query', description: 'Competitor evidence population. not-mentioned excludes every answer naming any targeted Property.', schema: { type: 'string', enum: ['all', 'not-mentioned'] } },
      { name: 'groupKey', in: 'query', description: 'Optional reporting group stable key.', schema: stringSchema },
      { name: 'queryClass', in: 'query', description: 'Question class. Defaults to non-brand.', schema: { type: 'string', enum: ['all', 'branded', 'non-brand'], default: 'non-brand' } },
      { name: 'provider', in: 'query', description: 'Restrict to one answer provider.', schema: stringSchema },
      { name: 'location', in: 'query', description: 'Restrict to one execution location label.', schema: stringSchema },
      { name: 'runId', in: 'query', description: 'Read this completed or partial active-revision run, including a named spot check.', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Compact selected-list page size: auto-sized up to 50 by default; the formatted JSON limit may reduce the number of whole rows. Raw reads default to 4 Property rows and never cap markets.', schema: { type: 'integer', minimum: 1, maximum: 50 } },
      { name: 'includeNestedMarkets', in: 'query', description: 'Return every market in scope at every level. Defaults to false: one level (every top-level market, or every direct child of the selected group).', schema: { type: 'boolean' } },
    ],
    responses: {
      200: jsonResponse('Compact portfolio summary returned.', 'MeasurementPortfolioSummaryResponse'),
      400: errorResponse('The filters, group, or active plan schema are invalid.'),
      404: errorResponse('Project, active measurement plan, or requested run not found.'),
      422: errorResponse('The named run is pinned to a different plan revision.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-property-questions',
    summary: 'List one Property’s measured questions',
    description: 'Returns compact provider-expanded question rows from one immutable plan and stored run. Missing answers and incomplete citation capture remain null rather than false. Full answer text and sources are deliberately omitted; use the returned resultId with the question-result read. It never starts provider work.',
    tags: ['measurement-plans'],
    parameters: [
      nameParameter,
      { name: 'targetKey', in: 'query', required: true, description: 'Property stable key.', schema: stringSchema },
      { name: 'queryClass', in: 'query', description: 'Restrict to one question class.', schema: { type: 'string', enum: ['all', 'branded', 'non-brand'] } },
      { name: 'provider', in: 'query', description: 'Restrict to one answer provider.', schema: stringSchema },
      { name: 'location', in: 'query', description: 'Restrict to one execution location label.', schema: stringSchema },
      { name: 'runId', in: 'query', description: 'Read this completed or partial active-revision run, including a named spot check.', schema: stringSchema },
      { name: 'offset', in: 'query', description: 'Zero-based row offset for paging through the full question population.', schema: { type: 'integer', minimum: 0 } },
      measurementLimitParameter,
    ],
    responses: {
      200: jsonResponse('Compact Property question rows returned.', 'MeasurementPropertyQuestionsResponse'),
      400: errorResponse('The Property, filters, run status, or active plan schema are invalid.'),
      404: errorResponse('Project, active measurement plan, or requested run not found.'),
      422: errorResponse('The named run is pinned to a different plan revision.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-question-result',
    summary: 'Get one full stored question result',
    description: 'Expands one resultId returned by the Property-question read into the full stored answer and source attribution for that Property. Raw provider payloads are never returned. It never starts provider work.',
    tags: ['measurement-plans'],
    parameters: [
      nameParameter,
      { name: 'targetKey', in: 'query', required: true, description: 'Property stable key used for mention and citation attribution.', schema: stringSchema },
      { name: 'resultId', in: 'query', required: true, description: 'Stored result ID returned by measurement-property-questions.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Full stored question result returned.', 'MeasurementQuestionResultResponse'),
      400: errorResponse('The Property, result, run status, or active plan schema are invalid.'),
      404: errorResponse('Project, active plan, Property assignment, or result not found.'),
      422: errorResponse('The result belongs to a run pinned to a different plan revision.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-property-competitors',
    summary: 'Get repeated replacements for one Property',
    description: 'Counts stored recommended names only for answered slots where the Property was neither mentioned nor assigned a complete citation. A tracked competitor has one row, under the name the dashboard gives it, however answers write it. citedDomains, citedDomainsTotal and citedDomainsAnswers are the domains cited by the Property\'s own measured answers in the requested run, class and filters, counted by answer; they are sources, never names written instead, and are left out when nothing was measured. It never reparses an answer or starts provider work.',
    tags: ['measurement-plans'],
    parameters: [
      nameParameter,
      { name: 'targetKey', in: 'query', required: true, description: 'Property stable key.', schema: stringSchema },
      { name: 'queryClass', in: 'query', description: 'Restrict to one question class.', schema: { type: 'string', enum: ['all', 'branded', 'non-brand'] } },
      { name: 'provider', in: 'query', description: 'Restrict to one answer provider.', schema: stringSchema },
      { name: 'location', in: 'query', description: 'Restrict to one execution location label.', schema: stringSchema },
      { name: 'runId', in: 'query', description: 'Read this completed or partial active-revision run, including a named spot check.', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Maximum competitor rows. Defaults to 10, maximum 50.', schema: { type: 'integer', minimum: 1, maximum: 50 } },
    ],
    responses: {
      200: jsonResponse('Repeated Property replacements returned.', 'MeasurementPropertyCompetitorsResponse'),
      400: errorResponse('The Property, filters, run status, or active plan schema are invalid.'),
      404: errorResponse('Project, active measurement plan, or requested run not found.'),
      422: errorResponse('The named run is pinned to a different plan revision.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-changes',
    summary: 'Compare the latest two comparable measurements',
    description: 'Compares stored runs only when plan revision, execution identity, and full-or-spot-check scope agree. Deltas are current minus previous; it never crosses a revision or silently joins an engine/model change. changedProperties is ordered by the size of each move unless sort=label, and each row carries signed answer-count deltas, denominatorChanged (a metric was taken over a different number of answers, so its delta is not like for like) and withinNoise (every move is at most 2 answers). A move is the rate change times the larger of the two answer counts, the answer-count delta whenever the denominator held, so a falling rate never reads as a gain and a collapse never reads as noise. distribution buckets every Property in scope, not just the returned rows. Rates are taken over non-brand queries unless queryClass names another class. With queryClass all, the metrics, rows and distribution pool branded with non-brand, and metricsByClass reports each class beside them.',
    tags: ['measurement-plans'],
    parameters: [
      nameParameter,
      { name: 'scope', in: 'query', description: 'Reporting scope. Defaults to all.', schema: { type: 'string', enum: ['all', 'group', 'property'], default: 'all' } },
      { name: 'groupKey', in: 'query', description: 'Required for group scope.', schema: stringSchema },
      { name: 'targetKey', in: 'query', description: 'Required for Property scope.', schema: stringSchema },
      { name: 'queryClass', in: 'query', description: 'Query class. Defaults to non-brand; read branded as a separate request. all pools both classes.', schema: { type: 'string', enum: ['non-brand', 'branded', 'all'], default: 'non-brand' } },
      { name: 'provider', in: 'query', description: 'Restrict both runs to one answer provider.', schema: stringSchema },
      { name: 'location', in: 'query', description: 'Restrict both runs to one execution location label.', schema: stringSchema },
      { name: 'runId', in: 'query', description: 'Use this completed or partial run as the current side.', schema: stringSchema },
      { name: 'sort', in: 'query', description: 'Changed-row order. magnitude (default): moves beyond noise first, then the larger of the mention and citation moves in answers (rate change times the larger answer count), then the other, then label. label: alphabetical.', schema: { type: 'string', enum: ['magnitude', 'label'], default: 'magnitude' } },
      { name: 'limit', in: 'query', description: 'Maximum changed Property rows. Defaults to 10, maximum 50.', schema: { type: 'integer', minimum: 1, maximum: 50 } },
    ],
    responses: {
      200: jsonResponse('Comparable change summary, or an explicit unavailable reason, returned.', 'MeasurementChangesResponse'),
      400: errorResponse('The scope, filters, run status, or active plan schema are invalid.'),
      404: errorResponse('Project, active measurement plan, or requested run not found.'),
      422: errorResponse('The named run is pinned to a different plan revision.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-data-quality',
    summary: 'Inspect measurement completeness and comparability',
    description: 'Returns exact expected, executed, answer, citation-capture, and retrieval counts plus full-versus-spot-check scope and same-series predecessor availability. unattributedByClass counts, per question class, the answers the mention rates leave out because they name the Property only ambiguously; latestFill describes the newest in-place fill of the run, whose answers are already counted. It invents no statistical sample threshold and never starts provider work.',
    tags: ['measurement-plans'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Inspect this completed or partial active-revision run. Omit for the latest completed full run.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Measurement data quality returned.', 'MeasurementDataQualityResponse'),
      400: errorResponse('The run status or active plan schema is invalid.'),
      404: errorResponse('Project, active measurement plan, or requested run not found.'),
      422: errorResponse('The named run is pinned to a different plan revision.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-query-sets',
    summary: 'List measurement query sets',
    tags: ['measurement-plans'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Query sets returned.', 'MeasurementQuerySetListResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-query-sets/{setId}',
    summary: 'Get a measurement query set',
    tags: ['measurement-plans'],
    parameters: [nameParameter, measurementQuerySetIdParameter],
    responses: {
      200: jsonResponse('Query set and its ordered members returned.', 'MeasurementQuerySetDetail'),
      404: errorResponse('Project or query set not found.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/measurement-query-sets/{setId}',
    summary: 'Create or replace a measurement query set',
    description: 'A set holds ordered references to project query IDs. Membership changes never create or delete a query.',
    tags: ['measurement-plans'],
    parameters: [nameParameter, measurementQuerySetIdParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': { schema: { $ref: '#/components/schemas/MeasurementQuerySetUpsertRequest' } },
      },
    },
    responses: {
      200: jsonResponse('Query set replaced.', 'MeasurementQuerySetDetail'),
      201: jsonResponse('Query set created.', 'MeasurementQuerySetDetail'),
      400: errorResponse('The query set payload is invalid.'),
      403: errorResponse('The caller may read query assets but not manage them.'),
      404: errorResponse('Project or referenced query not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/measurement-query-sets/{setId}',
    summary: 'Delete a measurement query set',
    description: 'Deletes the set and its membership rows. It never deletes a query or a published snapshot.',
    tags: ['measurement-plans'],
    parameters: [nameParameter, measurementQuerySetIdParameter],
    responses: {
      204: { description: 'Query set deleted.' },
      403: errorResponse('The caller may read query assets but not manage them.'),
      404: errorResponse('Project or query set not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/measurement-query-templates',
    summary: 'List measurement query templates',
    tags: ['measurement-plans'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Query templates returned.', 'MeasurementQueryTemplateListResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/measurement-query-templates/{templateId}',
    summary: 'Create or replace a measurement query template',
    description: 'Templates are authoring assets. A published plan contains only the immutable snapshots an expansion produced.',
    tags: ['measurement-plans'],
    parameters: [nameParameter, measurementQueryTemplateIdParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': { schema: { $ref: '#/components/schemas/MeasurementQueryTemplateUpsertRequest' } },
      },
    },
    responses: {
      200: jsonResponse('Query template replaced.', 'MeasurementQueryTemplateDto'),
      201: jsonResponse('Query template created.', 'MeasurementQueryTemplateDto'),
      400: errorResponse('The template payload is invalid.'),
      403: errorResponse('The caller may read query assets but not manage them.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/measurement-query-templates/{templateId}',
    summary: 'Delete a measurement query template',
    description: 'Deletes the authoring template. Queries it already expanded, and every published snapshot of them, are untouched.',
    tags: ['measurement-plans'],
    parameters: [nameParameter, measurementQueryTemplateIdParameter],
    responses: {
      204: { description: 'Query template deleted.' },
      403: errorResponse('The caller may read query assets but not manage them.'),
      404: errorResponse('Project or query template not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/measurement-query-templates/{templateId}/apply',
    summary: 'Expand a query template into project queries',
    description: 'Expands one binding per concrete query. Expansion is additive: a query that already exists is reported rather than duplicated.',
    tags: ['measurement-plans'],
    parameters: [nameParameter, measurementQueryTemplateIdParameter, measurementIdempotencyKeyParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': { schema: { $ref: '#/components/schemas/MeasurementQueryTemplateApplyRequest' } },
      },
    },
    responses: {
      200: jsonResponse('Expansion result returned.', 'MeasurementQueryTemplateApplyResponse'),
      400: errorResponse('A binding does not satisfy the template variables.'),
      403: errorResponse('The caller may read query assets but not manage them.'),
      404: errorResponse('Project or query template not found.'),
      409: errorResponse('The idempotency key was already used with a different request body.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects',
    summary: 'List projects',
    tags: ['projects'],
    responses: {
      200: jsonArrayResponse('Projects returned.', 'ProjectDto'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}',
    summary: 'Get a project',
    tags: ['projects'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Project returned.', 'ProjectDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}',
    summary: 'Delete a project',
    tags: ['projects'],
    parameters: [nameParameter],
    responses: {
      204: { description: 'Project deleted.' },
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/delete-preview',
    summary: 'Preview the cascade impact of deleting a project',
    description: 'Read-only impact summary backing `canonry project delete --dry-run`. Returns counts of rows that would cascade-delete (queries, competitors, runs, snapshots, insights) and rows that would be detached (audit_log — `project_id` set to NULL).',
    tags: ['projects'],
    parameters: [nameParameter],
    responses: {
      // TODO: Define `ProjectDeletePreviewDto` Zod schema in contracts and reference here.
      200: rawJsonResponse('Preview of cascade impact.', looseObjectSchema),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/research/runs',
    summary: 'Start an isolated research query batch',
    description: 'Runs one to fifty ad-hoc queries through one API provider and saves the answer evidence. An optional published Advanced Measurement market or property scope and optional template provenance are frozen with the batch. The provider receives the exact submitted editor question; scope never infers geographic provider location. Research never creates tracked queries, shared runs, snapshots, insights, or notifications. Administrators are always allowed; signed-in viewers require the deployment opt-in and a per-project daily allowance. Read-only and narrowly scoped API keys are refused.',
    tags: ['research'], parameters: [nameParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/ResearchRunCreate' } } } },
    responses: { 200: jsonResponse('Idempotent request returned its existing research run.', 'ResearchRunDetailDto'), 202: jsonResponse('Research batch queued.', 'ResearchRunDetailDto'), 400: errorResponse('Invalid provider, model, location, or request.'), 403: errorResponse('Paid research was not granted to this principal.'), 404: errorResponse('Project not found.'), 409: errorResponse('Idempotency key was reused with a different payload.'), 422: errorResponse('Research executor is unavailable on this deployment.'), 429: errorResponse('The viewer reached the per-project UTC-day research limit.') },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/research/batches',
    summary: 'Start bounded explicit research destinations',
    description: 'Queues one to twenty saved research runs atomically, with no more than fifty exact editor questions in total. Every destination explicitly pins its configured API provider, model, and configured location (or null); a scoped destination also pins the published plan revision. The root idempotency key covers the complete ordered destination list: a retry returns the same saved runs even if plans, templates, or provider defaults later change. A changed, reordered, added, or removed destination conflicts. Research never creates tracked queries, shared runs, snapshots, insights, or notifications.',
    tags: ['research'], parameters: [nameParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/ResearchBatchCreate' } } } },
    responses: { 200: jsonResponse('Idempotent request returned its existing saved runs.', 'ResearchBatchDto'), 202: jsonResponse('All research destinations were queued.', 'ResearchBatchDto'), 400: errorResponse('Each destination must explicitly supply a configured provider, model, location or null, and expected plan revision when scoped. The request permits at most 20 destinations and 50 total concrete queries.'), 403: errorResponse('Paid research was not granted to this principal.'), 404: errorResponse('Project not found.'), 409: errorResponse('The root idempotency key was reused with different ordered destinations.'), 422: errorResponse('Research execution is not available on this deployment.'), 429: errorResponse('The viewer reached the per-project UTC-day research limit.') },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/query-tracking', summary: 'Read tracked queries and their assignments', tags: ['queries'],
    parameters: [nameParameter],
    responses: { 200: jsonResponse('Query workspace with exact assignments and frozen contexts.', 'QueryTrackingWorkspaceResponse'), 404: errorResponse('Project not found.') },
  },
  {
    method: 'post', path: '/api/v1/projects/{name}/query-tracking/preview', summary: 'Preview query and template assignment changes', tags: ['queries'],
    description: 'Resolves normalized query identities, expands templates, checks classification and computes the next sweep workload. Makes no provider calls. The preview token binds the exact mutation and current workspace.',
    parameters: [nameParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/QueryTrackingPreviewRequest' } } } },
    responses: { 200: jsonResponse('Assignment impact and review token.', 'QueryTrackingPreviewResponse'), 400: errorResponse('Invalid assignments or source.'), 403: errorResponse('Write access required.'), 404: errorResponse('Project or source not found.'), 409: errorResponse('Workspace changed; refresh and preview again.') },
  },
  {
    method: 'post', path: '/api/v1/projects/{name}/query-tracking/commit', summary: 'Publish a reviewed query assignment change', tags: ['queries'],
    description: 'Atomically commits only the reviewed mutation. An exact no-op creates no revision. No sweep or provider call starts. Research answers never become official observations.',
    parameters: [nameParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/QueryTrackingCommitRequest' } } } },
    responses: { 200: jsonResponse('Actual committed revision, or unchanged no-op.', 'QueryTrackingCommitResponse'), 400: errorResponse('Invalid mutation or review token.'), 403: errorResponse('Write access required.'), 404: errorResponse('Project or source not found.'), 409: errorResponse('Workspace changed or a sweep is using the live query catalog.') },
  },
  {
    method: 'post', path: '/api/v1/projects/{name}/results/clear', summary: 'Preview or clear selected saved visibility and research results', tags: ['runs'],
    description: 'Administrator or runs.write key only. Exact run IDs are required; confirm defaults to false for a non-mutating preview. Refuses active visibility or research work and any selected non-visibility run. Keeps queries, measurement plans, Agent Readiness audit scans, backlinks, schedules, audit history, and usage accounting. Back up stored evidence before confirming deletion.',
    parameters: [nameParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/ResultsClearRequest' } } } },
    responses: { 200: jsonResponse('Selected history previewed or cleared.', 'ResultsClearResponse'), 400: errorResponse('Invalid selection or unsupported run kind.'), 403: errorResponse('Administrator or runs.write scope required.'), 404: errorResponse('Project or selected run not found.'), 409: errorResponse('Visibility or research work is active.') },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/research/runs', summary: 'List saved research query batches', tags: ['research'],
    parameters: [nameParameter, { name: 'limit', in: 'query', description: 'Max runs, default 20 and maximum 100.', schema: integerSchema }, { name: 'cursor', in: 'query', description: 'Opaque cursor from the previous page.', schema: stringSchema }],
    responses: { 200: jsonResponse('Research runs returned newest first.', 'ResearchRunListDto'), 404: errorResponse('Project not found.') },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/research/runs/{runId}', summary: 'Get a research query batch and saved answers', tags: ['research'],
    parameters: [nameParameter, { name: 'runId', in: 'path', required: true, description: 'Research run ID.', schema: stringSchema }],
    responses: { 200: jsonResponse('Research run detail returned.', 'ResearchRunDetailDto'), 404: errorResponse('Project or research run not found.') },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/locations',
    summary: 'Add a project location',
    tags: ['projects'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: locationSchema,
        },
      },
    },
    responses: {
      201: jsonResponse('Location created.', 'LocationContext'),
      400: errorResponse('Invalid location.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/locations',
    summary: 'List project locations',
    tags: ['projects'],
    parameters: [nameParameter],
    responses: {
      // TODO: Define `ProjectLocationsResponse` Zod schema (`{ locations: LocationContext[]; defaultLocation: string | null }`) in contracts.
      200: rawJsonResponse('Locations returned.', looseObjectSchema),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/locations/{label}',
    summary: 'Remove a project location',
    tags: ['projects'],
    parameters: [nameParameter, locationLabelParameter],
    responses: {
      204: { description: 'Location removed.' },
      400: errorResponse('Invalid location.'),
      404: errorResponse('Project or location not found.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/locations/default',
    summary: 'Set the default project location',
    tags: ['projects'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['label'],
            properties: {
              label: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Default location updated.', 'ProjectDefaultLocationResponse'),
      400: errorResponse('Invalid location.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/export',
    summary: 'Export a project as config',
    tags: ['projects'],
    parameters: [nameParameter, {
      name: 'includeSecrets',
      in: 'query',
      description: 'Include webhook URLs. Requires administrator authority or a wildcard API key.',
      schema: booleanSchema,
    }],
    responses: {
      200: jsonResponse('Project configuration returned.', 'ProjectConfigExport'),
      403: errorResponse('Webhook URLs require administrator authority.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/results/export',
    summary: 'Download historical answer-engine results',
    tags: ['exports'],
    description:
      'Downloads one record per persisted answer-visibility query × provider observation. Citation and mention stay independent: `citationState` describes source-list attribution, while nullable `answerMentioned` describes answer-text presence. On a Simple project, `answerMentioned` already leaves out an answer that sentiment judged `wrong-subject` (about another subject with the same name), and `mentionIdentity` marks it. On an Advanced portfolio answer, `answerMentioned` is the portfolio brand, which no Property verdict changes, and `wrongSubjectTargetKeys` lists the Properties judged `wrong-subject`. `citationState: not-measured` (with `cited` null, an empty CSV cell) marks an answer whose engine returns no sources, never a miss. Excludes probe runs by default. JSON is a versioned portable artifact; CSV is its flat spreadsheet representation. Raw provider payloads, credentials, and local paths are never included.',
    parameters: [
      nameParameter,
      {
        name: 'format',
        in: 'query',
        description: 'Download format. Defaults to `json`.',
        schema: { type: 'string', enum: ['json', 'csv'], default: 'json' },
      },
      {
        name: 'since',
        in: 'query',
        description: 'Inclusive ISO 8601 lower bound on run creation time.',
        schema: stringSchema,
      },
      {
        name: 'until',
        in: 'query',
        description: 'Inclusive ISO 8601 upper bound on run creation time. A date-only value includes that whole UTC day.',
        schema: stringSchema,
      },
      {
        name: 'includeProbes',
        in: 'query',
        description: 'Include operator/agent probe runs. Defaults to `false`.',
        schema: booleanSchema,
      },
      {
        name: 'queryClass',
        in: 'query',
        description: 'Restrict exported observations to branded or non-brand queries (default unfiltered / all). Active v2 measurement plans use frozen assignment classes; Simple projects use compileQueryClassifier over project brand names.',
        schema: { type: 'string', enum: ['all', 'branded', 'non-brand'] },
      },
    ],
    responses: {
      200: {
        description: 'Results attachment returned.',
        content: {
          // The query-selected attachment can be JSON or CSV. OpenAPI cannot
          // express that the `format` parameter selects a media type, so keep
          // the generated SDK honest with a union rather than promising JSON
          // to a caller that requested CSV.
          'application/json': {
            schema: {
              oneOf: [
                { $ref: '#/components/schemas/ResultsExportDto' },
                { type: 'string' },
              ],
            },
          },
          'text/csv': { schema: { type: 'string' } },
        },
      },
      400: errorResponse('Invalid export filters.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/queries',
    summary: 'List queries',
    tags: ['queries'],
    parameters: [nameParameter],
    responses: {
      200: jsonArrayResponse('Queries returned.', 'QueryDto'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/queries',
    summary: 'Replace queries',
    description: 'Send queries for an unconditional replacement. For a checked save, send replacement and expectedQueries. Saved texts must match exactly in any order. An empty expected list requires an empty saved list.',
    tags: ['queries'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            oneOf: [
              { type: 'object', required: ['queries'], properties: { queries: stringArraySchema } },
              {
                type: 'object',
                required: ['replacement', 'expectedQueries'],
                properties: { replacement: stringArraySchema, expectedQueries: stringArraySchema },
              },
            ],
          },
        },
      },
    },
    responses: {
      200: jsonArrayResponse('Queries replaced.', 'QueryDto'),
      409: errorResponse('The saved query list changed or a tracked assignment prevents replacement.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/queries',
    summary: 'Delete specific queries',
    tags: ['queries'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['queries'],
            properties: {
              queries: stringArraySchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonArrayResponse('Remaining queries returned.', 'QueryDto'),
      400: errorResponse('Invalid query delete request.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/queries/{id}',
    summary: 'Delete one query by ID',
    tags: ['queries'],
    parameters: [nameParameter, queryIdParameter],
    responses: {
      204: { description: 'Query deleted.' },
      404: errorResponse('Project or query not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/queries',
    summary: 'Append queries',
    tags: ['queries'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['queries'],
            properties: {
              queries: stringArraySchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonArrayResponse('Queries appended.', 'QueryDto'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/queries/replace-preview',
    summary: 'Preview the impact of replacing tracked queries',
    description: 'Read-only impact summary backing `canonry query replace --dry-run`. Returns current vs proposed query sets, the added/removed/unchanged diff, the stored queries that differ from a kept one only in case or spaces and merge into it with their snapshots (`merged`), the kept queries stored in the spelling sent (`respelled`), and the count of snapshots that would detach (queryId → NULL; queryText preserved).',
    tags: ['queries'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['queries'],
            properties: {
              queries: stringArraySchema,
            },
          },
        },
      },
    },
    responses: {
      // TODO: Add `QueriesReplacePreviewDto` Zod schema in contracts.
      200: rawJsonResponse('Replace preview returned.', looseObjectSchema),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/queries/generate',
    summary: 'Generate query suggestions',
    tags: ['queries'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['provider'],
            properties: {
              provider: queryGenerationProviderSchema,
              count: integerSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Query suggestions returned.', 'QueryGenerateResponse'),
      400: errorResponse('Invalid request, an unknown provider, or a provider that is not configured. The message names the command that adds one.'),
      501: errorResponse('Query generation is not available.'),
      502: errorResponse('The answer provider failed, could not be reached, or rate-limited the request (error.details.reason is provider-rate-limited).'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/keywords',
    summary: 'List keywords (legacy alias for queries)',
    tags: ['queries'],
    parameters: [nameParameter],
    responses: {
      200: jsonArrayResponse('Legacy keyword-shaped queries returned.', 'KeywordDto'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/keywords',
    summary: 'Replace keywords (legacy alias for queries)',
    tags: ['queries'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['keywords'],
            properties: {
              keywords: stringArraySchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonArrayResponse('Legacy keyword-shaped queries replaced.', 'KeywordDto'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/keywords',
    summary: 'Delete keywords (legacy alias for queries)',
    tags: ['queries'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['keywords'],
            properties: {
              keywords: stringArraySchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonArrayResponse('Remaining legacy keyword-shaped queries returned.', 'KeywordDto'),
      400: errorResponse('Invalid legacy keyword delete request.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/keywords',
    summary: 'Append keywords (legacy alias for queries)',
    tags: ['queries'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['keywords'],
            properties: {
              keywords: stringArraySchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonArrayResponse('Legacy keyword-shaped queries appended.', 'KeywordDto'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/keywords/generate',
    summary: 'Generate keyword suggestions (legacy alias for queries)',
    tags: ['queries'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['provider'],
            properties: {
              provider: queryGenerationProviderSchema,
              count: integerSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Legacy keyword suggestions returned.', 'KeywordGenerateResponse'),
      501: errorResponse('Legacy keyword generation is not available.'),
      502: errorResponse('The answer provider failed, could not be reached, or rate-limited the request (error.details.reason is provider-rate-limited).'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/topics',
    summary: 'List query topics',
    description: 'The project\'s query topics in display order, each with the tracked queries in it now, plus the tracked queries with no topic (`unassigned`). A query belongs to at most one topic; membership is keyed by normalized query text, so a query removed and added again keeps its topic.',
    tags: ['queries'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Query topics returned.', 'QueryTopicListDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/topics',
    summary: 'Create a query topic',
    description: 'Creates one topic, placed after the existing ones. Names are unique per project with case and spacing ignored; "Unassigned" is reserved. Topics are manual and start empty: set queries with PUT /projects/{name}/topic-assignments. Simple projects only: refused (400) on a project with a published Advanced plan.',
    tags: ['queries'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/QueryTopicCreateRequest' } } },
    },
    responses: {
      201: jsonResponse('Query topic created.', 'QueryTopicDto'),
      400: errorResponse('Invalid topic, or an Advanced portfolio.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('A topic with that name already exists.'),
    },
  },
  {
    method: 'patch',
    path: '/api/v1/projects/{name}/topics/{topic}',
    summary: 'Update a query topic',
    description: 'Renames, describes (`null` or blank clears) or reorders one topic. Its queries and their history are untouched. Idempotent: an unchanged topic writes nothing. Simple projects only.',
    tags: ['queries'],
    parameters: [nameParameter, queryTopicParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/QueryTopicUpdateRequest' } } },
    },
    responses: {
      200: jsonResponse('Query topic updated.', 'QueryTopicDto'),
      400: errorResponse('Invalid topic update, or an Advanced portfolio.'),
      404: errorResponse('Project or topic not found.'),
      409: errorResponse('Another topic already has that name.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/topics/{topic}',
    summary: 'Delete a query topic',
    description: 'Deletes one topic. Its queries return to Unassigned; no query, answer or history is touched. Allowed on an Advanced portfolio too, to clear topics kept from before its plan was published.',
    tags: ['queries'],
    parameters: [nameParameter, queryTopicParameter],
    responses: {
      200: jsonResponse('Query topic deleted.', 'QueryTopicDeleteResultDto'),
      404: errorResponse('Project or topic not found.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/topic-assignments',
    summary: 'Set the topic of tracked queries',
    description: 'Puts tracked queries (matched by text, case and surrounding whitespace ignored) into one topic (its id or name), or back to Unassigned with `topic: null`. A query already in another topic moves, since a query belongs to at most one. Idempotent: a query already where the request puts it is reported as unchanged. A query that is not tracked is refused (400). Never touches a query row. Simple projects only.',
    tags: ['queries'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/QueryTopicAssignmentsRequest' } } },
    },
    responses: {
      200: jsonResponse('Topic assignments set.', 'QueryTopicAssignmentsResultDto'),
      400: errorResponse('Invalid request, an untracked query, or an Advanced portfolio.'),
      404: errorResponse('Project or topic not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/competitors',
    summary: 'List competitors',
    tags: ['competitors'],
    parameters: [nameParameter],
    responses: {
      200: jsonArrayResponse('Competitors returned.', 'CompetitorDto'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/competitors',
    summary: 'Replace competitors',
    description: 'Replaces the tracked competitor domain set. A domain that stays keeps its row and its curated aliases; use PUT /projects/{name}/competitors/{domain}/aliases to change aliases. A new domain whose name overlaps another competitor\'s curated alias (one brand key contains the other, so the alias "Tune" claims `tunespoke.example`; a label shorter than 4 letters or digits is claimed only by an alias whose written words spell it, so "COS Partners" claims `cos.example` and "Costa Coffee" does not), or the label or a curated alias of a competitor an Advanced market pins (active revision, pending draft, or a superseded revision the project\'s runs were measured under; the rejection carries `markets` and, for a superseded revision, `supersededRevision`), is rejected (400, reason `claimed-by-alias`) until that name is removed, and a new domain that is the project\'s own site, a subdomain of it or a parent of an owned domain is rejected (400).',
    tags: ['competitors'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['competitors'],
            properties: {
              competitors: stringArraySchema,
              acknowledgeBulkAdd: { type: 'boolean', description: 'Acknowledge a measured project bulk-add guard when the trailing 24-hour growth exceeds the contract threshold.' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonArrayResponse('Competitors replaced.', 'CompetitorDto'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/competitors',
    summary: 'Append competitors',
    description: 'Adds competitors not already tracked. Each entry is a domain or `{ domain, aliases }`; stated aliases are added to that competitor\'s curated alias list (also for an already-tracked domain) and must pass the alias rules (at most 10 per competitor, 80 characters each, at least 3 letters or digits, and no brand key that contains, or sits inside, one of the project\'s own names or hosts or another competitor\'s name, because answers may split or join the words: "Tune" cannot belong to one competitor while another answers to "Tune Spoke", "TuneSpoke" or `tunespoke.example`; a domain label shorter than 4 letters or digits, or a project name shorter than 3, conflicts only where the alias\'s whole written words (split at spaces and punctuation) spell it however an answer joins them, so `cos.example` refuses "COS Partners" and `att.example` refuses "AT & T Fiber", while "Costa Coffee" passes and so does one written word such as "COSPartners"). A competitor an Advanced market pins (active revision, pending draft, or a superseded revision the project\'s runs were measured under, named in `supersededRevision`) counts as another competitor: an alias overlapping its label, aliases, domain label or host is rejected with reason `market-competitor` and the pinning group keys in `markets`, and a stored alias that already overlaps one is dropped and audited. A bare domain leaves stored aliases unchanged. A new domain whose name overlaps another competitor\'s curated alias, or a pin\'s label or curated alias, that way is rejected (400, reason `claimed-by-alias`) until that name is removed, and a new domain that is the project\'s own site, a subdomain of it or a parent of an owned domain is rejected (400).',
    tags: ['competitors'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/CompetitorAppendRequest' },
        },
      },
    },
    responses: {
      200: jsonArrayResponse('Competitors appended.', 'CompetitorDto'),
      400: errorResponse('Invalid competitor append request or competitor aliases.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/competitors/{domain}/aliases',
    summary: 'Set competitor aliases',
    description: 'Sets one tracked competitor\'s operator-curated aliases exactly (`[]` clears): the names it goes by in answer text when they differ from its domain. Every competitor mention matcher (mention share, competitor landscape, mention gaps, run and history signals) layers them onto the domain label at read time; stored per-snapshot competitor columns are recomputed (after the response on local serve, inside the request on Cloud), and frozen Simple run definitions and Advanced plan revisions keep the identity they were measured with. Names detected automatically from the project\'s stored answers (`autoAliases`) are matched the same way; a curated alias always wins, so an auto name the new list overlaps is dropped, never the write. Aliases are trimmed and deduplicated case-insensitively; at most 10, each 80 characters or fewer with at least 3 letters or digits, and no brand key (letters and digits, case and punctuation folded) that contains, or sits inside, one of the project\'s own names or hosts or a name another tracked competitor answers to (its aliases, domain label or written host), because answers may split or join the words: "Tune" cannot belong to one competitor while another answers to "Tune Spoke", "TuneSpoke" or `tunespoke.example`, and joined-word lookalikes ("Tune" and "Tuner") are refused too. The exception: a domain label shorter than 4 letters or digits, or a project name shorter than 3, conflicts only where the alias\'s whole written words (split at spaces and punctuation) spell it however an answer joins them, so `cos.example` refuses "COS Partners" and `att.example` refuses "AT & T Fiber", while "Costa Coffee" passes and so does one written word such as "COSPartners". A competitor an Advanced market pins (active revision, pending draft, or a superseded revision the project\'s runs were measured under, named in `supersededRevision`, since those runs are still scored with it) counts as another competitor: an overlap with its label, aliases, domain label or host is rejected with reason `market-competitor` and the pinning group keys in `markets`, and another competitor\'s stored alias that already overlaps one is dropped and audited. Idempotent: an unchanged list writes nothing.',
    tags: ['competitors'],
    parameters: [nameParameter, competitorDomainParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/CompetitorAliasesRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Competitor with its updated aliases returned.', 'CompetitorDto'),
      400: errorResponse('Invalid competitor aliases.'),
      404: errorResponse('Project or competitor not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/competitor-auto-aliases',
    summary: 'Preview answer-derived competitor aliases',
    description: 'Dry run of automatic competitor alias detection. Reads only the project\'s stored answers (the newest 60 completed or partial answer-visibility runs and at most 6000 snapshots, stopping inside a run when the cap falls there; probe runs excluded): never a provider, never a competitor\'s website. A name is paired with a competitor when the answer ties it to that competitor\'s site (a provider citation anchoring the name to a page on the domain, a named link `[Name](https://competitor.example/...)`, or `Name (competitor.example)`). An answer names a candidate only where it writes it outside the competitor\'s longer names (its domain label, a curated alias, a longer stored name, and for a competitor only an Advanced market pins its plan label and aliases), so a truncation of the brand never borrows the brand\'s evidence. A name is applied when it is paired in at least 2 answers from at least 2 sweeps (runs started together, one multi-location sweep, count once), at least 3 answers name it, at least 10% of those answers cite the competitor (precision), the competitor is cited at least 3 times as often in answers naming it as in answers that do not (lift, which is what rejects a generic phrase a much-cited competitor sits next to), at least 75% of those answers write it capitalized as a name, it reads as a business name and not as a place ("Larkfield, CO", "Larkfield, Colorado", "Oakvale County", "Metro Larkfield", "West LA"), its brand key has at least 4 letters or digits, this competitor holds at least twice the pairings of any other tracked competitor, and the name visibly belongs to the domain (label affinity: consecutive whole words of it spell the domain label; a name of two or more words opens the label whole, at its start or right after a lead word such as "my" or "get", and covers at least half of it; two or more of its words sit back to back in the label from that opening and cover at least half of it, one of them 4 or more letters long and inside fewer than two tracked identity labels, the project\'s and every competitor\'s; or a name of two or more words is an in-order abbreviation of the label that opens like it, with the same first 4 letters or a first word of 3 or more letters the label starts with. One shared word is never affinity unless it is the whole label). New names fill the cap of 10 per competitor strongest evidence first; a name the competitor\'s domain label, curated aliases, kept auto names or its own active or draft market pin already cover is not learned (`already-matched`), and a name built on an accepted shorter one is `subsumed`. Candidates that pass everything but label affinity (`no-label-affinity`) or the 4-character floor (`needs-approval`) are listed as `review` only, for an operator to verify and add as curated aliases. Review names are checked at the 3-character floor against the project\'s names and hosts, other competitors\' domain labels, hosts and curated aliases, market pins of another domain, blocks, and the competitor\'s own names and planned auto names; unlike applied names, they are not checked against other competitors\' auto-detected names. Applied names pass the same identity rules as curated aliases; curated aliases and blocked names always win. Stored names are re-checked against the scanned answers on every pass (see the POST). Concurrent dry runs of one project share one scan. Writes nothing, in every `competitorAutoAliases` mode.',
    tags: ['competitors'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('What detection would store, per competitor, with evidence.', 'CompetitorAutoAliasDetectionDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/competitor-auto-aliases',
    summary: 'Detect and apply answer-derived competitor aliases',
    description: 'Runs the detection `GET /projects/{name}/competitor-auto-aliases` previews and stores the result, in every `competitorAutoAliases` mode: a one-off apply. The server\'s own unattended pass (queued after every completed or partial non-probe answer-visibility run, a competitor add, an unblock and a market pin write that changes the pins; never after a curated alias edit, a removal, a block or a project edit) stores names only for a project in `apply` mode; in `preview` (every project\'s default) it logs what it would add or remove and stores nothing, and in `off` it does not run. A storing pass and this request share one per-project queue, so they never run side by side, and this returns the result of a pass that started after the request. Stored names are sticky: one is removed only when blocked; claimed by identity (the competitor\'s own curated aliases or domain label already cover it; it overlaps the project\'s names or hosts, `project-brand`; or it overlaps another competitor\'s domain label, host or curated alias, a market pin of another domain, or, after an identity change, another competitor\'s stored auto name that resolves first (tracked competitors before market-only ones, each in domain order), `other-competitor`); replaced by an accepted shorter name it is built on (`subsumed`); or contradicted by the scanned answers: named in at least 3, and cited in under 5% of them, a lift under 1.5, or written as a name in under half; another tracked competitor now pairing it in at least 2 answers and at least twice as often (`other-competitor-dominates`); or no label affinity left, judged on the stored spelling (`no-label-affinity`). A tracked competitor\'s own market pin never removes a stored name; a market-only competitor\'s active pin names are its curated names and do (`already-matched`). Idempotent: unchanged answers write nothing. A change to the names is audited twice: the pass as `competitors.auto-aliases-updated` (actor `system`) and this request as `competitors.auto-aliases-apply-requested` with the caller\'s principal. It recomputes the stored per-snapshot competitor columns in the background and restates every period\'s competitor counts and, for a tracked competitor, share of voice: `competitorIdentityChangedAt` on the competitor landscape, project-frame `visibility-compare` and the analytics metrics marks when. Competitor names do not break comparison with the previous sweep: the Simple definition identity that gates it leaves them out.',
    tags: ['competitors'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('What detection stored, per competitor, with evidence.', 'CompetitorAutoAliasDetectionDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/competitors/{domain}/aliases/block',
    summary: 'Block competitor auto-aliases',
    description: 'Blocks names from answer-derived auto-detection for one competitor: a tracked competitor, else a competitor the active Advanced plan pins without tracking it, else a domain with stored `market_competitor_names` (names learned for a pin a later revision dropped, or the blocked names a removed competitor left). A blocked name is never auto-applied again until unblocked, and a stored auto name among them is removed now (the stored competitor columns are then recomputed in the background). Blocks survive removing the competitor: a later add of the same domain, or promotion of a market-only pin, starts with them. Names compare by brand key, so case, spacing and punctuation variants are one name. A curated alias cannot be blocked (400); remove it with `PUT /projects/{name}/competitors/{domain}/aliases`. Nor can the competitor\'s own domain name, its domain label at 3 or more letters or digits or its written host (400, details `{ domain, domainNames }`): an answer that writes it still names the competitor, because blocking only stops auto-detection. A name the measurement plan\'s own pin of that competitor carries (active revision or pending draft) cannot be blocked either (400, details `{ domain, pinned, marketKeys }`): the pin keeps counting it, so change the pin\'s names in a measurement draft. At most 50 blocked names per competitor. Idempotent.',
    tags: ['competitors'],
    parameters: [nameParameter, competitorDomainParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/CompetitorAliasBlockRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Competitor with its updated blocked and auto-detected names returned.', 'CompetitorDto'),
      400: errorResponse('Invalid names, more than 50 blocked names, or a name is a curated alias, the competitor\'s own domain name, or a name of the plan\'s own pin of this competitor.'),
      404: errorResponse('Project not found, or the domain is not a tracked competitor, an active market pin, or a domain with stored market competitor names.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/competitors/{domain}/aliases/unblock',
    summary: 'Unblock competitor auto-aliases',
    description: 'Releases blocked names back to answer-derived auto-detection for one competitor (the same targets as the block). The unblock stores nothing new: a detection pass is requested, and it stores a name only for a project in `apply` mode and only if the stored answers still support it (in `preview` it logs, in `off` it does not run; `POST /projects/{name}/competitor-auto-aliases` stores now). A learned name still stored for a market-only competitor counts again at once. Idempotent.',
    tags: ['competitors'],
    parameters: [nameParameter, competitorDomainParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/CompetitorAliasBlockRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Competitor with its updated blocked names returned.', 'CompetitorDto'),
      400: errorResponse('Invalid names.'),
      404: errorResponse('Project not found, or the domain is not a tracked competitor, an active market pin, or a domain with stored market competitor names.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/competitors',
    summary: 'Delete specific competitors',
    description: 'Removes every stored row that is one of the listed competitors in any spelling (`www.`, a subdomain, or a row stored as a subdomain), and records their curated, auto-detected and blocked names on the audit row.',
    tags: ['competitors'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['competitors'],
            properties: {
              competitors: stringArraySchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonArrayResponse('Remaining competitors returned.', 'CompetitorDto'),
      400: errorResponse('Invalid competitor delete request.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/competitors/{id}',
    summary: 'Delete competitor',
    tags: ['competitors'],
    parameters: [nameParameter, competitorIdParameter],
    responses: {
      204: { description: 'Competitor deleted.' },
      404: errorResponse('Project or competitor not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/analytics/competitors',
    summary: 'Get the stored competitor landscape',
    description: 'Returns project pins first, then stored-discovery direct competitors and non-competitive cited sources. Mention share uses answer text only; citations remain a separate source-list signal. This is a stored-evidence read: it never calls a provider or classifier. Probe and non-terminal observations are excluded and counted explicitly. A groupKey scopes an Advanced Measurement market to its frozen v2 execution nodes and usage edges. Optional model filtering and groupBy=model apply to project, selected-market, and all-markets scopes; frozen competitor identities stay bound to their historical runs. The default response remains the combined landscape. runCount and runIds name the runs whose answers are counted, and latestCheck names the newest check among them; countUnits marks observedNamesTotal as distinct names, not answers.',
    tags: ['analytics', 'competitors'],
    parameters: [
      nameParameter,
      { name: 'answers', in: 'query', description: 'not-mentioned selects only answers where none of their targeted subjects was named. all or omitted keeps the full population; answerSelection reports population and selected counts.', schema: { type: 'string', enum: ['all', 'not-mentioned'] } },
      analyticsWindowParameter,
      competitorLandscapeFromParameter,
      competitorLandscapeToParameter,
      competitorLandscapeGroupKeyParameter,
      competitorLandscapeScopeParameter,
      competitorLandscapeProviderParameter,
      competitorLandscapeModelParameter,
      competitorLandscapeGroupByParameter,
      competitorLandscapeQueryClassParameter,
      competitorLandscapeLocationParameter,
      competitorLandscapeRunIdParameter,
      competitorLandscapeNamedInsteadParameter,
    ],
    responses: {
      200: jsonResponse('Stored competitor landscape returned.', 'CompetitorLandscapeResponse'),
      400: errorResponse('The landscape filters or Advanced Measurement group are invalid.'),
      404: errorResponse('Project, run or named competitor not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/answer-mentions',
    summary: 'Count stored answers naming each brand by query and provider',
    description: 'Counts nonblank answers in completed and partial runs, excluding probes. Each identity counts once per answer. Totals include every matching row across pages. Observed names are heuristic and can overlap tracked brands.',
    tags: ['analytics'],
    parameters: [
      nameParameter,
      analyticsWindowParameter,
      { name: 'queryClass', in: 'query', description: 'Defaults to non-brand or pooled if Simple classification is unavailable.', schema: { type: 'string', enum: ['non-brand', 'branded'] } },
      { name: 'queryContains', in: 'query', description: 'Case-insensitive literal substring of the query.', schema: { type: 'string' } },
      { name: 'brand', in: 'query', description: 'Additional name to match in answer prose.', schema: { type: 'string', maxLength: 200 } },
      competitorLandscapeProviderParameter,
      { name: 'targetKey', in: 'query', description: 'Advanced Property key.', schema: { type: 'string' } },
      { name: 'marketKey', in: 'query', description: 'Advanced reporting market key.', schema: { type: 'string' } },
      { name: 'limit', in: 'query', description: 'Query/provider rows per page, default 100.', schema: { type: 'integer', minimum: 1, maximum: 200 } },
      { name: 'offset', in: 'query', description: 'Start of the detail page.', schema: { type: 'integer', minimum: 0 } },
    ],
    responses: {
      200: jsonResponse('Stored answer mention counts returned.', 'AnswerMentionsResponse'),
      400: errorResponse('Invalid filters or unavailable query class.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/competitor-suggestions',
    summary: 'Suggest competitors from stored evidence',
    description: 'Returns competitor candidates backed by saved answers and sources. Simple projects also return mostMentioned, ranked by distinct answers before the limit. A name can appear without a known site, in which case domain and citingAnswers are null. mentionTotals counts the project and all detected competitors once per brand per answer before limit and minAnswers. The tracked comparison stays separate. No provider calls or writes. The default query class is non-brand for Advanced frozen assignments or a usable Simple project brand alias, and pooled all otherwise. Advanced scope defaults to all markets. Use groupKey to select one market.',
    tags: ['competitors'],
    parameters: [
      nameParameter,
      analyticsWindowParameter,
      { name: 'minAnswers', in: 'query', description: 'Minimum answer count for a suggested candidate. Defaults to 3.', schema: { type: 'integer', minimum: 1, maximum: 1000 } },
      { name: 'queryClass', in: 'query', description: 'One query population. Defaults to non-brand when the project can classify queries, otherwise all pooled.', schema: { type: 'string', enum: ['non-brand', 'branded', 'all'] } },
      { ...competitorLandscapeGroupKeyParameter, description: 'Select one Advanced market by group key. Omit for all markets; Simple projects use project scope.' },
      { name: 'limit', in: 'query', description: 'Maximum candidate rows returned. Defaults to 25 and is capped at 100.', schema: { type: 'integer', minimum: 1, maximum: 100 } },
    ],
    responses: {
      200: jsonResponse('Stored-evidence competitor suggestions returned.', 'CompetitorSuggestionsResponse'),
      400: errorResponse('Invalid suggestion filters or query class.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/competitor-changes/preview',
    summary: 'Preview competitor identity impact',
    description: 'Read-only preview of the stored competitor identity and the resulting latest-sweep competitor landscape share. It performs no write, audit, provider, or discovery operation.',
    tags: ['competitors'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/CompetitorChangePreviewRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Competitor change preview returned.', 'CompetitorChangePreviewResponse'),
      400: errorResponse('Invalid competitor change or stored identity plan.'),
      404: errorResponse('Project or competitor not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/runs',
    summary: 'Trigger a project run',
    tags: ['runs'],
    parameters: [nameParameter],
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              kind: stringSchema,
              trigger: stringSchema,
              providers: stringArraySchema,
              queries: stringArraySchema,
              measurementScope: {
                type: 'object',
                description: 'Spot-check a slice of the published measurement plan. Groups expand to their member targets.',
                properties: {
                  groups: stringArraySchema,
                  targets: stringArraySchema,
                },
              },
              location: stringSchema,
              previewToken: { ...stringSchema, description: 'For a default manual check only. Send the token returned by run-preview to reject a changed workload before queueing.' },
              allLocations: booleanSchema,
              noLocation: booleanSchema,
              dispatchMode: dispatchModeRequestSchema,
              force: {
                type: 'boolean',
                description: 'Call every provider: queue the run even when it would be refused with PROVIDERS_FAILING, and skip no provider '
                  + 'that keeps failing on its account. Admission only; never stored.',
              },
            },
          },
        },
      },
    },
    responses: {
      201: jsonResponse(
        'Run queued. `skippedProviders` names each provider it will not call because that provider failed on its account '
        + `in each of its last ${PROVIDER_ACCOUNT_FAILURE_STREAK} runs (until its \`retryAfter\`); the run calls the rest and ends partial.`,
        'RunDto',
      ),
      400: errorResponse(
        'Invalid request: an untracked query, a measurement scope naming a group/target/question the published plan does not contain, '
        + 'a scope combined with a query list, a per-run location on a plan project, a provider roster the plan was not published for, '
        + 'or `dispatchMode: "batch"` when no provider of the run can batch (`details.ineligible` names each provider\'s reason).',
      ),
      422: errorResponse(
        'NO_QUERIES: the project has no tracked queries. PROVIDERS_FAILING: every provider the run would call failed on its '
        + `account (rejected key, denied access, no credit) in each of its last ${PROVIDER_ACCOUNT_FAILURE_STREAK} runs. `
        + '`details.providers` names each provider\'s code and `details.retryAfter` when one run is let through again '
        + `(${PROVIDER_ACCOUNT_RETRY_HOURS}h after a provider's newest failure; the run then calls only the providers due a retry). `
        + 'Saving a new key, model or endpoint in a provider\'s settings lets the next run through at once, a probe is never '
        + 'refused, and `force: true` overrides. When only some providers keep failing, the run is queued without them instead.',
      ),
      409: errorResponse('Run already in progress or the reviewed workload changed.'),
      503: errorResponse('No runnable answer provider is configured.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/runs',
    summary: 'List project runs',
    tags: ['runs'],
    parameters: [nameParameter, limitQueryParameter, runsListKindQueryParameter, runsListExcludeKindQueryParameter, runsListExcludeKindsQueryParameter, runsListStatusQueryParameter, projectRunsSinceQueryParameter, projectRunsUntilQueryParameter, projectRunsIncludeProbeQueryParameter],
    responses: {
      200: jsonArrayResponse('Runs returned.', 'RunDto'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/runs/latest',
    summary: 'Get the latest project run',
    description: 'The newest non-probe run, the run count, and `admission`: whether the next full sweep would be refused '
      + '(PROVIDERS_FAILING) and which providers it would skip because each keeps failing on its account, with their codes '
      + 'and `retryAfter`. `admission` uses the scheduled roster; `manualAdmission` describes an unfiltered manual launch. '
      + 'A scheduled sweep that is refused leaves no run, so read `admission`, not the latest run, to tell.',
    tags: ['runs'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Latest run returned.', 'LatestProjectRunDto'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/run-preview',
    summary: 'Preview the next full manual sweep without spending',
    description: 'Projects the default POST /projects/{name}/runs request from the same queue preparation and admission. '
      + 'Simple uses the saved default location and configured engines; Advanced uses its published revision and deduplicated execution slots. '
      + 'expectedRequestCount includes every planned answer slot; requestCount excludes unavailable engines and held provider accounts. '
      + 'Query-class counts remain independent: one Advanced query can have assignments in more than one class. '
      + 'No writes, reservations or provider calls. The launch rechecks current configuration and admission; this preview is not a price quote or a reservation.',
    tags: ['runs'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Full manual sweep workload and admission returned.', 'RunPreviewDto'),
      400: errorResponse('Published plan or saved location is invalid.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/setup',
    summary: 'Get the project setup status',
    description: 'The first-run setup tracker for one project, read from stored state only: no provider calls, crawls or writes. '
      + 'Each track is the status of the latest non-probe run of its kind (`site-audit` for the Agent Readiness audit scan, '
      + '`answer-visibility` for the AI Visibility check), or `not_started` when there is none; neither track gates the other. '
      + 'A track reports stored progress while queued or running, its result once completed or partial, and its reason when failed. '
      + 'AI Visibility `blockedBy` is the run preview\'s readiness (Simple and Advanced): `no_engine`, `no_queries`, `plan_unpublished` or `engines_failing`. '
      + 'Its result keeps non-brand and branded query counts apart, exactly as the run detail reports them. '
      + '`nextAction` is the server\'s suggested step, in row order: the audit scan, then the AI Visibility check, then `wait` while work is in progress, then `open_project`.',
    tags: ['projects'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Setup status returned.', 'ProjectSetupDto'),
      400: errorResponse('Published plan or saved location is invalid.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/run-admission',
    summary: 'Get whether the next sweep would be admitted',
    description: 'The `admission` or `manualAdmission` of `/projects/{name}/runs/latest` without the latest run: whether the next full sweep would '
      + 'be refused (PROVIDERS_FAILING) and which providers it would skip because each failed on its account in each of its '
      + `last ${PROVIDER_ACCOUNT_FAILURE_STREAK} runs, with each provider's code and \`retryAfter\`.`,
    tags: ['runs'],
    parameters: [
      nameParameter,
      {
        name: 'selection',
        in: 'query',
        description: 'Read-selection identity: scheduled (default) uses the enabled schedule\'s providers; manual uses the '
          + 'unfiltered manual launch\'s project or instance providers. Both use an Advanced revision\'s frozen engines.',
        schema: { type: 'string', enum: ['manual', 'scheduled'], default: 'scheduled' },
      },
    ],
    responses: {
      200: jsonResponse('Run admission returned.', 'RunAdmissionDto'),
      400: errorResponse('Invalid admission selection.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/runs',
    summary: 'List all runs',
    tags: ['runs'],
    parameters: [
      limitQueryParameter,
      runsListSinceQueryParameter,
      runsListIncludeProbeQueryParameter,
      runsListKindQueryParameter,
      runsListExcludeKindQueryParameter,
      runsListExcludeKindsQueryParameter,
      runsListStatusQueryParameter,
    ],
    responses: {
      200: jsonArrayResponse('Runs returned.', 'RunDto'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/runs/attention',
    summary: 'List the jobs that need attention',
    description: "Overview's Activity across the projects the key can see: each job's latest run, kept when it failed, finished partly, "
      + 'was cancelled, or is still queued or running, newest first, with its project. A job is one project, run kind, location and source, '
      + 'with spot checks apart from full sweeps, so a run elsewhere never hides a failure. Probes and per-URL inspections are left out. '
      + '`since` bounds the runs read (default 30 days ago); a job with no run since then is not listed. Runs come without their '
      + 'measurement manifests. Stored read: no provider calls.',
    tags: ['runs'],
    parameters: [{
      name: 'since',
      in: 'query',
      description: 'Read runs created at or after this ISO 8601 timestamp. Defaults to 30 days ago.',
      schema: stringSchema,
    }],
    responses: {
      200: jsonResponse('Jobs that need attention returned.', 'RunsAttentionDto'),
      400: errorResponse('`since` is not a valid timestamp.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/runs',
    summary: 'Trigger runs for all projects',
    tags: ['runs'],
    description: 'Queue one sweep at each authorized project’s default location. Force overrides the provider failure hold for this launch only.',
    requestBody: {
      content: { 'application/json': { schema: { $ref: '#/components/schemas/TriggerAllRunsRequest' } } },
    },
    responses: {
      207: jsonResponse(
        'One row per project. Keep each queued run ID and handle individual errors and conflicts without retrying successful launches.',
        'TriggerAllRunsResponse',
      ),
      400: errorResponse('Invalid request: an unknown provider name, or an unsupported run kind.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/runs/{id}',
    summary: 'Get a run and its snapshots',
    description: 'Includes independent citation and mention counts over distinct observed query IDs in this exact run. queryCounts is null when any snapshot lacks query identity; these counts are not planned-slot completeness.',
    tags: ['runs'],
    parameters: [runIdParameter],
    responses: {
      200: jsonResponse('Run returned.', 'RunDetailDto'),
      404: errorResponse('Run not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/runs/{id}/cancel',
    summary: 'Cancel a queued or running run',
    tags: ['runs'],
    parameters: [runIdParameter],
    responses: {
      200: jsonResponse('Run cancelled.', 'RunDto'),
      404: errorResponse('Run not found.'),
      409: errorResponse('Run is not cancellable.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/runs/{id}/fill',
    summary: 'Fill a partial run\'s missing answers in place',
    description: 'Executes only the expected measurement slots a partial plan run never recorded, under the same run id, so the run keeps one identity and one denominator and every report counts the new answers. Refused (409 RUN_FILL_REFUSED, with `details.refusal`) when the plan was republished, the run is over 24 hours old, a newer sweep exists, or a missing slot has no frozen model. `dryRun` evaluates every rule without queueing. Returns 202 with the queued fill, or 200 for a dry run or an already-complete run.',
    tags: ['runs'],
    parameters: [runIdParameter],
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              providers: { ...stringArraySchema, description: 'Fill only these providers. Omit for every provider with missing answers.' },
              dryRun: { ...booleanSchema, description: 'Evaluate every rule and report what would run, without queueing.' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Dry run, or the run was already complete.', 'RunFillResponseDto'),
      202: jsonResponse('Fill queued.', 'RunFillResponseDto'),
      400: errorResponse('Invalid request.'),
      404: errorResponse('Run not found.'),
      409: errorResponse('The run cannot be filled, a sweep is running, or another fill is in progress.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/runs/{id}/completeness',
    summary: 'Get a run\'s answered and missing measurement slots, and its capture status counts',
    description: 'Expected, executed and missing slots per provider for a plan run, whether a fill would be admitted now and why not, and the latest fill. For any run, planned or not, `capture` counts the stored answers per provider by the capture status of their cited pages (`complete`, `partial`, `failed`, `unsupported`, and `notRecorded` for answers stored before capture status existed).',
    tags: ['runs'],
    parameters: [runIdParameter],
    responses: {
      200: jsonResponse('Run completeness.', 'RunCompletenessDto'),
      404: errorResponse('Run not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/apply',
    summary: 'Apply a Canonry config document',
    tags: ['config'],
    requestBody: {
      required: true,
      description: 'Canonry project configuration as JSON.',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectConfig' },
        },
      },
    },
    responses: {
      // TODO: Add `ApplyResultDto` Zod schema in contracts (single-doc apply result).
      200: jsonResponse('Config applied.', 'ProjectDto'),
      400: errorResponse('Invalid config.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/apply/preview',
    summary: 'Preview a Canonry config document',
    description: 'Validate and simulate a config apply. The transaction is rolled back before the response and no audit rows, callbacks, or database writes persist. Webhook validation still resolves DNS to preserve the real apply verdict.',
    tags: ['config'],
    requestBody: {
      required: true,
      description: 'Canonry project configuration as JSON.',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectConfig' },
        },
      },
    },
    responses: {
      200: jsonResponse('Apply preview.', 'ApplyPreviewDto'),
      400: errorResponse('Invalid config.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/history',
    summary: 'Get project audit history',
    tags: ['history'],
    parameters: [
      nameParameter,
      limitQueryParameter,
      offsetQueryParameter,
      { name: 'since', in: 'query', description: 'Inclusive ISO 8601 lower bound, normalized to UTC.', schema: stringSchema },
      { name: 'until', in: 'query', description: 'Inclusive ISO 8601 upper bound, normalized to UTC.', schema: stringSchema },
      { name: 'actionPrefix', in: 'query', description: 'Literal audit action prefix.', schema: stringSchema },
      { name: 'entityId', in: 'query', description: 'Exact entity identity filter.', schema: stringSchema },
      { name: 'excludeEntityTypes', in: 'query', description: 'Exclude entity types before paging; repeated or comma-separated.', style: 'form', explode: true, schema: { type: 'array', items: stringSchema } },
      { name: 'action', in: 'query', description: 'Exact audit action filter.', schema: stringSchema },
      { name: 'actor', in: 'query', description: 'Exact actor, or api for legacy API, API-key, and user actors.', schema: stringSchema },
      { name: 'entityType', in: 'query', description: 'Exact entity type filter.', schema: stringSchema },
      { name: 'actorClass', in: 'query', description: 'Filter audit entries by origin class: person, automatic, or all (default).', schema: { type: 'string', enum: ['person', 'automatic', 'all'] } },
    ],
    responses: {
      200: jsonArrayResponse('Audit history returned.', 'AuditLogEntry'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/history',
    summary: 'Get global audit history',
    tags: ['history'],
    parameters: [
      limitQueryParameter,
      offsetQueryParameter,
      { name: 'since', in: 'query', description: 'Inclusive ISO 8601 lower bound, normalized to UTC.', schema: stringSchema },
      { name: 'until', in: 'query', description: 'Inclusive ISO 8601 upper bound, normalized to UTC.', schema: stringSchema },
      { name: 'actionPrefix', in: 'query', description: 'Literal audit action prefix.', schema: stringSchema },
      { name: 'entityId', in: 'query', description: 'Exact entity identity filter.', schema: stringSchema },
      { name: 'excludeEntityTypes', in: 'query', description: 'Exclude entity types before paging; repeated or comma-separated.', style: 'form', explode: true, schema: { type: 'array', items: stringSchema } },
      { name: 'action', in: 'query', description: 'Exact audit action filter.', schema: stringSchema },
      { name: 'actor', in: 'query', description: 'Exact actor, or api for legacy API, API-key, and user actors.', schema: stringSchema },
      { name: 'entityType', in: 'query', description: 'Exact entity type filter.', schema: stringSchema },
      { name: 'actorClass', in: 'query', description: 'Filter audit entries by origin class: person, automatic, or all (default).', schema: { type: 'string', enum: ['person', 'automatic', 'all'] } },
    ],
    responses: {
      200: jsonArrayResponse('Audit history returned.', 'AuditLogEntry'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/history/summary',
    summary: 'Summarize project audit history and team notes',
    tags: ['history'],
    parameters: [
      nameParameter,
      { name: 'since', in: 'query', description: 'Inclusive ISO 8601 lower bound.', schema: stringSchema },
      { name: 'until', in: 'query', description: 'Inclusive ISO 8601 upper bound.', schema: stringSchema },
      { name: 'actionPrefix', in: 'query', description: 'Literal audit action prefix.', schema: stringSchema },
      { name: 'entityId', in: 'query', description: 'Exact entity identity filter.', schema: stringSchema },
      { name: 'excludeEntityTypes', in: 'query', description: 'Exclude entity types; repeated or comma-separated.', style: 'form', explode: true, schema: { type: 'array', items: stringSchema } },
      { name: 'action', in: 'query', description: 'Exact audit action filter.', schema: stringSchema },
      { name: 'actor', in: 'query', description: 'Exact actor, or api for legacy API, API-key, and user actors.', schema: stringSchema },
      { name: 'entityType', in: 'query', description: 'Exact entity type filter.', schema: stringSchema },
      { name: 'tz', in: 'query', description: 'IANA time zone for per-day automatic grouping (default UTC).', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Project history summary returned.', 'ProjectHistorySummaryDto'),
      400: errorResponse('Invalid filters or time zone.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/history/summary',
    summary: 'Summarize global audit history',
    tags: ['history'],
    parameters: [
      { name: 'since', in: 'query', description: 'Inclusive ISO 8601 lower bound.', schema: stringSchema },
      { name: 'until', in: 'query', description: 'Inclusive ISO 8601 upper bound.', schema: stringSchema },
      { name: 'actionPrefix', in: 'query', description: 'Literal audit action prefix.', schema: stringSchema },
      { name: 'entityId', in: 'query', description: 'Exact entity identity filter.', schema: stringSchema },
      { name: 'excludeEntityTypes', in: 'query', description: 'Exclude entity types; repeated or comma-separated.', style: 'form', explode: true, schema: { type: 'array', items: stringSchema } },
      { name: 'action', in: 'query', description: 'Exact audit action filter.', schema: stringSchema },
      { name: 'actor', in: 'query', description: 'Exact actor, or api for legacy API, API-key, and user actors.', schema: stringSchema },
      { name: 'entityType', in: 'query', description: 'Exact entity type filter.', schema: stringSchema },
      { name: 'tz', in: 'query', description: 'IANA time zone for per-day automatic grouping (default UTC).', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Workspace history summary returned.', 'HistorySummaryDto'),
      400: errorResponse('Invalid filters or time zone.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/notes',
    summary: 'List project notes',
    tags: ['history'],
    parameters: [
      nameParameter,
      { name: 'from', in: 'query', description: 'Inclusive YYYY-MM-DD lower bound on occurredOn.', schema: stringSchema },
      { name: 'to', in: 'query', description: 'Inclusive YYYY-MM-DD upper bound on occurredOn.', schema: stringSchema },
      { name: 'since', in: 'query', description: 'Alias for from (inclusive YYYY-MM-DD lower bound).', schema: stringSchema },
      { name: 'until', in: 'query', description: 'Alias for to (inclusive YYYY-MM-DD upper bound).', schema: stringSchema },
      { name: 'clientVisible', in: 'query', description: 'Filter by client visibility (ignored on embed surfaces, which always force true).', schema: { type: 'string', enum: ['true', 'false'] } },
    ],
    responses: {
      200: jsonResponse('Project notes returned.', 'ProjectNotesResponse'),
      400: errorResponse('Invalid query parameters.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/notes',
    summary: 'Create a project note',
    tags: ['history'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ProjectNoteCreateRequest' } } },
    },
    responses: {
      201: jsonResponse('Project note created.', 'ProjectNoteDto'),
      400: errorResponse('Invalid note payload.'),
      403: errorResponse('Requires admin session and projects.write scope.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'patch',
    path: '/api/v1/projects/{name}/notes/{noteId}',
    summary: 'Update a project note',
    tags: ['history'],
    parameters: [
      nameParameter,
      { name: 'noteId', in: 'path', required: true, description: 'Project note ID.', schema: stringSchema },
    ],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ProjectNoteUpdateRequest' } } },
    },
    responses: {
      200: jsonResponse('Project note updated.', 'ProjectNoteDto'),
      400: errorResponse('Invalid note update payload.'),
      403: errorResponse('Requires admin session and projects.write scope.'),
      404: errorResponse('Project or note not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/notes/{noteId}',
    summary: 'Delete a project note',
    tags: ['history'],
    parameters: [
      nameParameter,
      { name: 'noteId', in: 'path', required: true, description: 'Project note ID.', schema: stringSchema },
    ],
    responses: {
      204: { description: 'Project note deleted.' },
      403: errorResponse('Requires admin session and projects.write scope.'),
      404: errorResponse('Project or note not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/snapshots',
    summary: 'List query snapshots',
    tags: ['history'],
    parameters: [
      nameParameter,
      limitQueryParameter,
      offsetQueryParameter,
      locationQueryParameter,
    ],
    responses: {
      200: jsonResponse('Snapshots returned.', 'SnapshotListResponse'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/timeline',
    summary: 'Get query timeline',
    tags: ['history'],
    parameters: [
      nameParameter,
      locationQueryParameter,
      { name: 'limit', in: 'query', description: 'Restrict each query timeline to snapshots from the most recent N project runs. Omit for full history.', schema: { ...integerSchema, minimum: 1, maximum: 100 } },
    ],
    responses: {
      // TODO: Add `ProjectTimelineDto` Zod schema in contracts.
      200: rawJsonResponse('Timeline returned.', looseObjectSchema),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/analytics/report',
    summary: 'Read metrics, gaps and sources in one request',
    description: 'Window applies to the entire report, query class to metrics and sources, topic to metrics, and paging to source rankings.',
    tags: ['analytics'],
    parameters: [nameParameter, analyticsWindowParameter, metricsQueryClassParameter, metricsTopicQueryParameter,
      limitQueryParameter, offsetQueryParameter, sourcesIncludeByQueryParameter],
    responses: {
      200: jsonResponse('Combined analytics report.', 'AnalyticsReport'),
      400: errorResponse('Invalid selection.'),
      404: errorResponse('Project or topic not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/analytics/metrics',
    summary: 'Get citation trend analytics',
    description:
      'Citation and mention rates over time, overall and per provider. Mention reads every answer (total). Citation reads only the answers whose sources were checked: an answer from an engine that returns no sources (a local model) is counted in citationNotMeasured and left out, citedTotal carries that base (the answers whose sources were checked), and citationRate is null where no answer had sources, never 0.',
    tags: ['analytics'],
    parameters: [nameParameter, analyticsWindowParameter, metricsQueryClassParameter, metricsTopicQueryParameter],
    responses: {
      200: jsonResponse('Citation metrics returned.', 'BrandMetricsDto'),
      400: errorResponse('Invalid query parameters.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/analytics/gaps',
    summary: 'Get brand gap analysis',
    tags: ['analytics'],
    parameters: [nameParameter, analyticsWindowParameter],
    responses: {
      200: jsonResponse('Gap analysis returned.', 'GapAnalysisDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/analytics/sources',
    summary: 'Get source origin analytics',
    description:
      'Cited domains ranked by how many answers cite them, read from each answer\'s stored source list (citedDomains plus citedUrls), so every provider is counted, Gemini included. A domain counts at most once per answer. Without runId the response pools every run in the window (runCount says how many); without queryClass it pools branded and non-brand answers. pooledAcrossRuns and runIds name the pooled runs; runId is the latest run in the window, not the scope of a pooled read. countUnits says which counts are answers, distinct domains or answer-domain pairs. byCategory, on ranked and on every byProvider list, is the category mix in answers: how many answers cite at least one domain of each category, with answerShare over that list\'s answerTotal. An answer counts once per category it cites, so the rows do not sum to answerTotal. lastSweeps pools only the newest N sweeps. Answers from an engine that returns no sources (a local model) cannot cite any domain, so they are excluded from every count, including answerTotal, and reported as citationNotMeasuredAnswers and providersCitationNotMeasured.',
    tags: ['analytics'],
    parameters: [
      nameParameter,
      analyticsWindowParameter,
      limitQueryParameter,
      { ...offsetQueryParameter, description: 'Skip rows in each ranked list. Ranks, shares and totals span the full selection. Continue with nextOffset until null.' },
      sourcesRunIdParameter,
      sourcesQueryClassParameter,
      sourcesIncludeByQueryParameter,
      sourcesLastSweepsParameter,
    ],
    responses: {
      200: jsonResponse('Source breakdown returned.', 'SourceBreakdownDto'),
      400: errorResponse('Invalid query parameters.'),
      404: errorResponse('Project or run not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/visibility-stats',
    summary: 'Get aggregated mention/citation stats per query',
    description:
      'Per-query mention (answer-text) and citation (source-list) counts with a sample size, pooled across many answer-visibility runs (probe-excluded). Tri-state aware: `checked` counts only snapshots where answerMentioned was recorded (null = not checked is excluded). `citationNotMeasured` counts snapshots from an engine that returns no sources (a local model); `citedRate` is cited over `total - citationNotMeasured` and null when nothing was measured. Lets a consumer compute confidence-aware (e.g. Wilson) proportions without N+1 run fetches. With no since/until/lastRuns, EVERY completed/partial answer-visibility run is pooled — `window.runCount` reports how many; bound the window with lastRuns, since/until, or month=YYYY-MM for a recent sample. Set groupBy=provider for a per-provider breakdown whose counts sum to the pooled counts, or shareOfVoice=1 to add share of voice vs tracked competitors (non-brand queries by default; set queryClass=branded for brand recall). `totals` pools branded and non-brand queries; `byQueryClass` splits the same counts by each query\'s class (as the query list reports it), and each query carries `queryClass`. The `queryClass` parameter scopes share of voice and `byTopic` only. Set groupBy=topic for `byTopic`: one row per query topic plus an Unassigned row, read through CURRENT membership (`membership: "current"`: a topic\'s history is how the queries in it now performed), in one query class (non-brand by default, `pooled` when the project has no usable brand name), each row with its query count, answers (`total`), `mentioned`/`checked`, `cited`/`citationMeasured` and per-engine counts; the rows sum to `byQueryClass` for that class. `topic` narrows the whole read to one topic. Topics are for Simple projects: on a project with a published Advanced plan, groupBy=topic and topic are refused (400).',
    tags: ['analytics'],
    parameters: [
      nameParameter,
      sinceQueryParameter,
      untilQueryParameter,
      lastRunsQueryParameter,
      groupByProviderQueryParameter,
      monthQueryParameter,
      shareOfVoiceQueryParameter,
      shareOfVoiceQueryClassParameter,
      visibilityTopicQueryParameter,
    ],
    responses: {
      200: jsonResponse('Aggregated visibility stats returned.', 'VisibilityStatsDto'),
      400: errorResponse('Invalid query parameters, or a topic read on an Advanced portfolio.'),
      404: errorResponse('Project or topic not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/visibility-compare',
    summary: 'Compare AEO visibility month over month',
    description:
      'Statistically honest month-over-month AEO comparison in one call. PRIMARY metric is share of voice (brand vs competitor mentions in the same answers), which is less exposed to broad model-wide naming propensity than an absolute rate but never bypasses model continuity. Rates are pooled per-snapshot over each month (invariant to sweep count), restricted to query/provider pairs present in BOTH months, and then restricted again to providers with exactly one known, identical configured model id in both months. `continuity` reports every provider and its model evidence; changed, mixed mid-month, or legacy-unknown models are excluded. When no provider remains, metrics return a continuity-blocked verdict rather than a directional call. `from` must be a month strictly before `to`. Both share-of-voice metrics (named and cited) read non-brand queries only, and are pooled (queryClass pooled) only when the project has no brand name to split on. mention-rate and cited-rate (queryClass all) pool branded and non-brand queries on purpose, kept for compatibility; separate branded/non-brand mention and cited rates carry the split, with classification-unavailable rather than pooled fallback. Advanced class metrics read frozen Property/market/execution assignments and reuse each answer once per class. Without a scope or marketKey the four original metrics keep the project frame (provider/location narrow it the same way for Simple and Advanced) and Advanced class metrics carry their own `classComparison` cohort. A scope or marketKey answers entirely from the frozen frame and is refused when either month holds runs whose plan cannot be reconstructed (schema v1). On frozen frames, answers with incomplete source capture leave every citation figure and are counted in `excludedUnknown`. An answer the provider wrote with no retrieval step at all (retrievalStatus of not-used) cites nothing by construction, so on frozen frames it also leaves the cited denominator and is counted in `excludedNoRetrieval`; the project frame does not apply this exclusion and counts it as a miss. Either way it stays in the mention denominator, since brand recall does not need search. An answer from an engine that returns no sources at all (citationState not-measured, a local model) leaves every cited figure, cited share of voice included, and is counted in `excludedNotMeasured`, never as unknown; it too stays in the mention denominator. A silent upstream version bump under an unchanged configured id remains undetectable. competitorIdentityChangedAt is when the project\'s competitor names last changed (a tracked competitor\'s curated or stored auto-detected names (a block counts only when it removes a stored name), a detection pass or a write that moved a market-only competitor\'s learned names, or a published revision that renames a market pin). Share of voice reads both months with the tracked competitors\' current names only, so a comparison quoted before a change to those names was restated; a market pin or learned-name change moves the time without changing share of voice. A scoped comparison (a group, market or property scope, or a marketKey) reads frozen plan history and carries no competitorIdentityChangedAt.',
    tags: ['analytics'],
    parameters: [
      nameParameter, compareFromQueryParameter, compareToQueryParameter,
      { name: 'scope', in: 'query', description: 'Advanced frozen population scope; default project.', schema: { type: 'string', enum: ['project', 'group', 'market', 'property'] } },
      { name: 'scopeKey', in: 'query', description: 'Stable Property Target, group, or market key; required for non-project scope.', schema: stringSchema },
      { name: 'marketKey', in: 'query', description: 'Intersect project/group/property selection with exact frozen market edges.', schema: stringSchema },
      { name: 'provider', in: 'query', description: 'Restrict both frames to one provider (case-insensitive).', schema: stringSchema },
      { name: 'location', in: 'query', description: 'Execution location label (case-insensitive), or none for no location.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Month-over-month visibility comparison returned.', 'VisibilityCompareDto'),
      400: errorResponse('Invalid or missing from/to months.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/snapshots/diff',
    summary: 'Compare two runs',
    tags: ['history'],
    parameters: [
      nameParameter,
      {
        name: 'run1',
        in: 'query',
        required: true,
        description: 'First run ID.',
        schema: stringSchema,
      },
      {
        name: 'run2',
        in: 'query',
        required: true,
        description: 'Second run ID.',
        schema: stringSchema,
      },
    ],
    responses: {
      200: jsonResponse('Diff returned.', 'SnapshotDiffResponse'),
      400: errorResponse('Missing run IDs.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/settings',
    summary: 'Get provider settings summary',
    description: 'Install administrators also receive providerConnections, the credential-free connection list with project usage. When the host cannot build that list (for example config.yaml cannot be read), the response omits it and carries providerConnectionsUnavailable with a typed reason and message instead; provider status, the catalog, Google and Bing are still returned. A project whose saved measurement plan or draft cannot be read is reported under each connection\'s usage.unknown.',
    tags: ['settings'],
    responses: {
      200: jsonResponse('Settings returned.', 'SettingsDto'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/settings/providers/{name}',
    summary: 'Inspect saved provider connection settings and usage',
    description: 'Requires install administrator authority. Returns credential-free current settings, inherited defaults, host-managed options, mutation capabilities and saved Simple/Advanced project references. A stored-only read: no model discovery, provider check or spend. impactRevision guards a subsequent disconnect against changed configuration or references. usage.unknown lists projects whose saved measurement plan or draft could not be read, so their references are unknown.',
    tags: ['settings'],
    parameters: [providerNameParameter],
    responses: {
      200: jsonResponse('Provider connection settings and usage returned.', 'ProviderConnectionSettingsDto'),
      400: errorResponse('The host could not read its saved provider configuration (error.details.reason config-unreadable).'),
      403: errorResponse('Install administrator authority is required.'),
      404: errorResponse('Unknown provider connection.'),
      501: errorResponse('Provider connection details are not supported.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/settings/providers/{name}',
    summary: 'Disconnect a provider while retaining project references and history',
    description: 'Requires settings.write and install administrator authority. Removes the saved connection without deleting project selections, schedules, Advanced plans/drafts, or historical answers. Optional expectedImpactRevision is a concurrency precondition from the connection read (not execution tuning): a changed connection or saved dependency is refused. Outstanding provider batches and host-managed configuration can block removal.',
    tags: ['settings'],
    parameters: [providerNameParameter],
    requestBody: { required: false, content: { 'application/json': { schema: { $ref: '#/components/schemas/ProviderDisconnectRequest' } } } },
    responses: {
      200: jsonResponse('Provider disconnected; saved references and history retained.', 'ProviderConnectionSettingsDto'),
      400: errorResponse('Invalid disconnect request.'),
      403: errorResponse('Install administrator authority and settings.write are required.'),
      404: errorResponse('Unknown provider connection.'),
      409: errorResponse('Provider configuration, usage, or outstanding work prevents disconnection.'),
      501: errorResponse('Provider disconnection is not supported.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/settings/providers/{name}',
    summary: 'Update provider settings',
    description: 'Requires settings.write. Already configured providers accept model or quota changes without resubmitting credentials. Omitted values preserve saved settings. reset removes a model, defaultable endpoint or quota override, or the optional local API key, and additionally requires install administrator authority. A field cannot be set and reset together. Browser endpoints keep using PUT /settings/cdp; browser quotas can be updated here when the host supports it. expectedRevision is an optional concurrency precondition from the connection read, not execution tuning. An unconfigured API provider still requires its connection credentials.',
    tags: ['settings'],
    parameters: [providerNameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProviderSettingsUpdateRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Provider updated.', 'ProviderSummaryEntryDto'),
      400: errorResponse('Invalid provider settings.'),
      403: errorResponse('The credential lacks settings.write.'),
      409: errorResponse('Provider configuration changed or outstanding work prevents this update.'),
      501: errorResponse('Provider updates are not supported.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/settings/providers/reload',
    summary: 'Reload saved provider configuration',
    description: 'Requires settings.write and install administrator authority. Reloads only the execution host\'s own saved provider configuration, including credentials, models, quotas and batch settings. Returns credential-free provider status. Optional configPath and databasePath are an identity pair: supply both or neither. They must match the host\'s captured paths and never select an arbitrary file; a pair naming another install returns VALIDATION_ERROR with error.details.reason install-identity-mismatch. A config the host boots with also reloads, with the same registrations. No provider calls are made. Unsupported hosts return NOT_IMPLEMENTED.',
    tags: ['settings'],
    requestBody: { required: false, content: { 'application/json': { schema: { $ref: '#/components/schemas/ProviderReloadRequest' } } } },
    responses: {
      200: jsonResponse('Saved provider configuration is active.', 'ProviderReloadResponseDto'),
      400: errorResponse('Invalid reload request, unloadable config, or install identity mismatch (error.details.reason install-identity-mismatch).'),
      403: errorResponse('Install administrator authority is required.'),
      409: errorResponse('Outstanding provider batch work requires the current registration. Quota-only changes remain available.'),
      501: errorResponse('Provider reload is not supported.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/settings/providers/{name}/test',
    summary: 'Test a saved provider connection',
    description: 'Requires settings.write and install administrator authority (an administrator account, or the install\'s full-access key; a key confined to a project or narrower than the wildcard is refused). Runs the saved connection\'s own healthcheck now: most answer engines answer one tiny prompt on the provider account, Local lists its models, OpenRouter reads its key, a browser connection reaches Chrome, and a search answer service with no free key check makes no request. Accepts no body or credentials and changes no saved settings. status connected means a live request succeeded with the saved settings; failed carries the provider\'s reason with credentials redacted, including a check that does not finish within 30 seconds; not-verified means the settings stay unproven until the first real request. ok is false exactly when status is failed. A check that stops waiting also stops retrying. A known connection that is not configured returns VALIDATION_ERROR with error.details.reason provider-not-configured. A test of a connection whose previous test is still running on this server returns OPERATION_IN_PROGRESS with error.details.reason provider-test-in-progress; wait for that result instead. Unsupported hosts return NOT_IMPLEMENTED.',
    tags: ['settings'],
    parameters: [providerNameParameter],
    responses: {
      200: jsonResponse('Connection test result, including a failed test.', 'ProviderConnectionTestResultDto'),
      400: errorResponse('Unknown provider connection (error.details.validProviders), or one that is not configured (error.details.reason provider-not-configured).'),
      403: errorResponse('Install administrator authority and settings.write are required.'),
      409: errorResponse('A test of this connection is already running (error.details.reason provider-test-in-progress).'),
      501: errorResponse('Provider connection tests are not supported.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/settings/seo',
    summary: 'Read SEO accounts and spending limits',
    description: 'Requires install administrator authority. Returns the accounts SEO data can be read from, what each supplies, how many projects use it, the spending limits, and the vendors an account can be added for with the fields each one needs. Credentials are never returned; savedFields only names the ones that are saved. A stored-only read. A hosted install shows its accounts and limits only to an operator key or an account its host listed; for anyone else editable is false and both are left out.',
    tags: ['settings'],
    responses: {
      200: jsonResponse('SEO accounts and limits returned.', 'SeoSettingsDto'),
      400: errorResponse('The host could not read its saved configuration (error.details.reason config-unreadable).'),
      403: errorResponse('Install administrator authority is required.'),
      501: errorResponse('SEO accounts are not managed in this deployment.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/settings/seo',
    summary: 'Change SEO accounts and spending limits',
    description: 'Requires settings.write and install administrator authority. Saves one change to the host\'s own configuration, whole or not at all; what the request leaves out stays. The four limits must be set before the first account, in the same request or an earlier one. An account without credentials of its own runs on the key saved for AI answers from the same vendor. aiAnswers lets AI answers run on the account\'s own credentials, and that spending is outside the limits. No provider call is made and no update starts. Removing an account keeps its saved results. A credential change, a disabled account or a removal is refused while an update of that account is queued or running. expectedRevision is an optional concurrency precondition from the read, not execution tuning.',
    tags: ['settings'],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SeoSettingsUpdate' } } } },
    responses: {
      200: jsonResponse('SEO accounts and limits saved.', 'SeoSettingsDto'),
      400: errorResponse('Invalid account, field or limit.'),
      403: errorResponse('Install administrator authority and settings.write are required. A hosted install also requires an operator key or an account its host listed.'),
      409: errorResponse('The settings changed, an update of the account is active, or outstanding batches need the current registration.'),
      501: errorResponse('SEO accounts are not managed in this deployment.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/settings/google',
    summary: 'Update Google OAuth settings',
    tags: ['settings'],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['clientId', 'clientSecret'],
            properties: {
              clientId: stringSchema,
              clientSecret: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Google settings updated.', 'GoogleSettingsSummaryDto'),
      400: errorResponse('Invalid Google settings.'),
      501: errorResponse('Google settings updates are not supported.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/keys',
    summary: 'List API keys',
    description:
      'Returns every API key on the instance, newest first, as SAFE metadata only — id, name, key prefix, scopes, created / last-used / revoked timestamps. The stored hash and the plaintext token are NEVER returned here; the raw token is shown exactly once at creation. Ungated: any valid bearer can list.',
    tags: ['keys'],
    responses: {
      200: jsonResponse('Keys returned.', 'ApiKeyListDto'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/keys/self',
    summary: 'Introspect the current API key',
    description:
      'Returns SAFE metadata for the key that authenticated this request, including the derived `readOnly` flag. Lets a caller (or the MCP adapter at startup) discover whether its configured key is read-only without listing every key on the instance. Ungated read — a read-only key can call it.',
    tags: ['keys'],
    responses: {
      200: jsonResponse('Current key returned.', 'ApiKeyDto'),
      404: errorResponse('No key on the request (auth skipped).'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/keys',
    summary: 'Create an API key',
    description:
      'Mints a new `cnry_…` API key. Requires the `keys.write` scope (the default `*` key satisfies it). The response includes the plaintext `key` field exactly ONCE — it is stored only as a sha256 hash and cannot be recovered later, so persist it on receipt. Omit `scopes` to default to `["*"]`.',
    tags: ['keys'],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/CreateApiKeyRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Key created. Includes the one-time plaintext `key`.', 'CreatedApiKeyDto'),
      400: errorResponse('Invalid request body.'),
      403: errorResponse('Missing the keys.write scope.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/keys/{id}/revoke',
    summary: 'Revoke an API key',
    description:
      'Revokes the key by id. Requires the `keys.write` scope. Revocation is immediate — the auth layer rejects a revoked key on the next request. Idempotent: revoking an already-revoked key returns it unchanged. Refuses to revoke the key the caller is currently authenticating with (use a different key).',
    tags: ['keys'],
    parameters: [keyIdParameter],
    responses: {
      200: jsonResponse('Key revoked (or already revoked).', 'ApiKeyDto'),
      400: errorResponse('Cannot revoke the currently-authenticating key.'),
      403: errorResponse('Missing the keys.write scope.'),
      404: errorResponse('Key not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/auth/session',
    summary: 'Check whether this install requires a sign-in',
    description:
      'Answers two things at once: whether this install has any accounts (`authRequired`), and who is signed in right now (`user`). An install with no accounts always answers `{ authRequired: false, user: null }` and never asks anyone to sign in — that is the historical behavior and it is preserved exactly. Public: the sign-in screen has to be able to ask this before it holds any credential.',
    tags: ['auth'],
    auth: false,
    responses: {
      200: jsonResponse('Sign-in state returned.', 'AuthSessionDto'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/auth/login',
    summary: 'Sign in with an account name and password',
    description:
      'Signs in and sets an HttpOnly, SameSite=Lax session cookie. Every failure — unknown name, wrong password — returns the same message, so the form never reveals which names exist. Repeated failures for one name are paused for a few minutes.',
    tags: ['auth'],
    auth: false,
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/LoginRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Signed in. The session cookie is set on this response.', 'AuthSessionDto'),
      400: errorResponse('Name or password missing.'),
      401: errorResponse('Incorrect name or password.'),
      429: errorResponse('Too many failed attempts for this name.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/auth/logout',
    summary: 'Sign out',
    description:
      'Ends the session on the server and clears the cookie. Always succeeds, including when the session had already expired — the point is that the browser ends up holding nothing.',
    tags: ['auth'],
    auth: false,
    responses: {
      204: { description: 'Signed out.' },
    },
  },
  {
    method: 'get',
    path: '/api/v1/auth/sessions',
    summary: 'See where you are signed in',
    description:
      'Lists the caller\'s OWN live sessions — when each began and when it expires. Never returns the session token or its digest, so this list cannot itself become a way in. An administrator cannot enumerate somebody else\'s sessions from here.',
    tags: ['auth'],
    auth: false,
    responses: {
      200: rawJsonResponse('Your sessions.', looseObjectSchema),
      401: errorResponse('Not signed in.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/auth/sessions',
    summary: 'End every session on this account',
    description:
      'Ends all of the caller\'s sessions, including the one making the request — the answer to "my laptop was stolen". Without it, a leaked cookie could only be ended by deleting the whole account with a root key. Signing out just this browser is `POST /auth/logout`.',
    tags: ['auth'],
    auth: false,
    responses: {
      204: { description: 'Every session ended.' },
      401: errorResponse('Not signed in.'),
      403: errorResponse('The request did not come from the dashboard.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/users',
    summary: 'List accounts',
    description:
      'Returns every account, oldest first, as safe metadata only — name, role, created and last-signed-in timestamps. The stored password digest is never returned. Administrators only.',
    tags: ['users'],
    responses: {
      200: jsonResponse('Accounts returned.', 'UserListDto'),
      403: errorResponse('View-only accounts cannot list accounts.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/users',
    summary: 'Create an account',
    description:
      'Creates a named account. Creating the FIRST account is what turns sign-in on for the whole install: from that point on the dashboard asks for a name and password, and API keys keep working exactly as before. Requires the `users.write` scope (the default `*` key satisfies it) and, once accounts exist, an administrator.',
    tags: ['users'],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/CreateUserRequest' },
        },
      },
    },
    responses: {
      201: jsonResponse('Account created.', 'UserDto'),
      400: errorResponse('Invalid name, password, or role.'),
      403: errorResponse('Not permitted to create accounts.'),
      409: errorResponse('That name is already taken.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/users/{name}',
    summary: 'Delete an account',
    description:
      'Deletes the account and ends its sessions immediately. Refuses to delete the last administrator, which would leave an install nobody can administer from the dashboard.',
    tags: ['users'],
    parameters: [userNameParameter],
    responses: {
      200: rawJsonResponse('Account deleted.', looseObjectSchema),
      400: errorResponse('This is the only administrator account.'),
      403: errorResponse('Not permitted to delete accounts.'),
      404: errorResponse('Account not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/users/invitations',
    summary: 'List ChatGPT sign-in invitations',
    description:
      'Every invitation, newest first, with its status (`pending`, `accepted`, `revoked`, `expired`) and, once accepted, the account it created. Administrators only.',
    tags: ['users'],
    responses: {
      200: jsonResponse('Invitations returned.', 'UserInvitationListDto'),
      403: errorResponse('Not permitted to list invitations.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/users/invitations',
    summary: 'Invite an email address to sign in with ChatGPT',
    description:
      'Lets the person whose ChatGPT account has this VERIFIED email address sign in with ChatGPT; their first sign-in creates their account with this role. Nothing is sent: tell them to open the dashboard and choose Continue with ChatGPT. Inviting the same address again replaces the pending invitation. Expires after 14 days. Never attaches to an existing account. Same authority as creating an account.',
    tags: ['users'],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/CreateUserInvitationRequest' },
        },
      },
    },
    responses: {
      201: jsonResponse('Invitation created.', 'UserInvitationDto'),
      400: errorResponse('Invalid email or role, or a view-only first account.'),
      403: errorResponse('Not permitted to invite.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/users/invitations/{id}',
    summary: 'Revoke a pending invitation',
    tags: ['users'],
    parameters: [{ name: 'id', in: 'path', required: true, description: 'Invitation ID.', schema: stringSchema }],
    responses: {
      200: jsonResponse('Invitation revoked.', 'UserInvitationDto'),
      400: errorResponse('The invitation is no longer pending.'),
      403: errorResponse('Not permitted to revoke invitations.'),
      404: errorResponse('Invitation not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/auth/chatgpt/status',
    summary: 'Sign in with ChatGPT: what is on, and your connection',
    description:
      'Whether this install offers Sign in with ChatGPT and ChatGPT plan usage, and for the signed-in person whether a ChatGPT account is linked and their plan connected. Public; `account` is null when nobody is signed in.',
    tags: ['auth'],
    auth: false,
    responses: {
      200: jsonResponse('Status returned.', 'ChatGptStatusDto'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/auth/chatgpt/start',
    summary: 'Start Sign in with ChatGPT',
    description:
      'A browser navigation, not an API call: redirects to OpenAI. `intent=login` signs in an invited or already-linked person; `intent=connect` links the signed-in person\'s ChatGPT account and, where plan usage is on, asks to use their plan for Aero. Sets a short-lived HttpOnly cookie that only the browser which started the sign-in can return with.',
    tags: ['auth'],
    auth: false,
    parameters: [
      { name: 'intent', in: 'query', description: '`login` (default) or `connect`.', schema: stringSchema },
      { name: 'returnTo', in: 'query', description: 'Dashboard path to return to afterwards. Anything outside the dashboard is ignored.', schema: stringSchema },
    ],
    responses: {
      302: { description: 'Redirect to OpenAI, or back to the dashboard with `chatgpt_error` when it cannot start.' },
      429: errorResponse('Too many sign-ins started from this address.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/auth/chatgpt/callback',
    summary: 'Finish Sign in with ChatGPT',
    description:
      'OpenAI\'s redirect back. Verifies the sign-in belongs to this browser, exchanges the code, verifies the ID token, then signs in or connects and redirects to the dashboard. On failure redirects with `chatgpt_error` set to one of: disabled, not-invited, denied, expired, already-linked, unverified-email, failed.',
    tags: ['auth'],
    auth: false,
    parameters: [
      { name: 'code', in: 'query', description: 'OAuth authorization code.', schema: stringSchema },
      { name: 'state', in: 'query', description: 'OAuth state.', schema: stringSchema },
      { name: 'error', in: 'query', description: 'OAuth error code.', schema: stringSchema },
    ],
    responses: {
      302: { description: 'Redirect to the dashboard.' },
      429: errorResponse('Too many sign-in callbacks from this address.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/auth/chatgpt/disconnect',
    summary: 'Stop using your ChatGPT plan for Aero',
    description:
      'Deletes the signed-in person\'s stored plan grant, then revokes it at OpenAI. `revoked` is false when OpenAI could not confirm the revocation; the grant is gone here either way, and it can also be removed in ChatGPT settings. The ChatGPT link stays, so sign-in with ChatGPT keeps working.',
    tags: ['auth'],
    auth: false,
    responses: {
      200: rawJsonResponse('Disconnected.', looseObjectSchema),
      401: errorResponse('Not signed in.'),
      403: errorResponse('The request did not come from the dashboard.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/auth/chatgpt/models',
    summary: 'Models your ChatGPT plan offers',
    description:
      'Reads the models the signed-in person\'s ChatGPT plan can use, in OpenAI\'s order, and which one Aero uses. Calls OpenAI with that person\'s plan token, refreshing it when needed.',
    tags: ['auth'],
    auth: false,
    responses: {
      200: jsonResponse('Models returned.', 'ChatGptModelListDto'),
      401: errorResponse('Not signed in.'),
      409: errorResponse('No plan connected, or it needs connecting again.'),
      503: errorResponse('OpenAI did not answer.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/auth/chatgpt/model',
    summary: 'Choose the model Aero uses on your ChatGPT plan',
    tags: ['auth'],
    auth: false,
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ChatGptModelSelectionRequest' },
        },
      },
    },
    responses: {
      200: rawJsonResponse('Model chosen.', looseObjectSchema),
      401: errorResponse('Not signed in.'),
      403: errorResponse('Your plan does not offer that model, or the request did not come from the dashboard.'),
      409: errorResponse('No plan connected, or it needs connecting again.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/snapshot',
    summary: 'Generate a one-shot AI perception snapshot',
    description: 'Runs configured providers without creating a project. Optional providers and providerMode constrain both answer queries and analysis; omitted selection uses all configured providers. Browser-only selection requires manual queries. Spends provider quota.',
    tags: ['snapshot'],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/SnapshotRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Snapshot report returned.', 'SnapshotReportDto'),
      400: errorResponse('Invalid snapshot input.'),
      501: errorResponse('Snapshot reporting is not supported.'),
      503: errorResponse('No answer provider that runs snapshots is configured. The message names the command that adds one.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/settings/bing',
    summary: 'Update Bing settings',
    description: 'Save an API key, the OAuth client that people sign in through, or both. What the request leaves out stays.',
    tags: ['settings'],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/BingSettingsUpdateRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Bing settings updated.', 'BingSettingsSummaryDto'),
      400: errorResponse('Invalid Bing settings.'),
      501: errorResponse('Bing settings updates are not supported.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/settings/cdp',
    summary: 'Update CDP endpoint settings',
    tags: ['settings', 'cdp'],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['host'],
            properties: {
              host: stringSchema,
              port: integerSchema,
            },
          },
        },
      },
    },
    responses: {
      // TODO: Add `CdpEndpointConfigDto` Zod schema in contracts.
      200: rawJsonResponse('CDP endpoint updated.', looseObjectSchema),
      400: errorResponse('Invalid CDP settings.'),
      501: errorResponse('CDP updates are not supported.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/schedule/preview',
    summary: 'Preview schedule timing without enabling recurrence',
    description: 'Computes the next run from the same timing validation as a saved schedule. Changes no configuration and performs no provider work. Timing and timezone are identity inputs; no work is reused.',
    tags: ['schedules'],
    parameters: [nameParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/SchedulePreviewRequest' } } } },
    responses: {
      200: jsonResponse('Next occurrence returned.', 'SchedulePreviewDto'),
      400: errorResponse('Invalid schedule timing.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/schedule',
    summary: 'Create or update a schedule',
    description: 'Provide exactly one of preset, cron, or recurrence. Calendar recurrence repeats every N local calendar days from startDate at time in the IANA timezone; it retains the anchor across daylight-saving changes. Omit enabled to keep the state of an existing refresh. A new integration schedule takes over its job from data-refresh while enabled. Pre-upgrade GBP and ChatGPT Ads pairs keep both times.',
    tags: ['schedules'],
    parameters: [
      nameParameter, scheduleKindQueryParameter,
      {
        name: INTEGRATION_SCHEDULES_HEADER, in: 'header', required: false, schema: stringSchema,
        description: 'MCP adapters that preserve explicit schedule enablement send "true" to support resuming a paused refresh.',
      },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              kind: { $ref: '#/components/schemas/SchedulableRunKind' },
              preset: stringSchema,
              cron: stringSchema,
              recurrence: { $ref: '#/components/schemas/CalendarRecurrence' },
              timezone: stringSchema,
              providers: stringArraySchema,
              enabled: booleanSchema,
              sourceId: stringSchema,
              siteAudit: {
                type: 'object',
                nullable: true,
                additionalProperties: false,
                description: 'kind=site-audit only. What each scheduled scan checks; unset fields take the defaults (checkDeadLinks false, includeGeo false, includeAgentSkills true). Omit to keep the current checks; null resets them to the defaults.',
                properties: {
                  checkDeadLinks: booleanSchema,
                  includeGeo: booleanSchema,
                  includeAgentSkills: booleanSchema,
                },
              },
              expectedUpdatedAt: {
                type: 'string',
                format: 'date-time',
                nullable: true,
                description: 'Update only this exact version; null creates only while absent. Omit for legacy unconditional behavior.',
              },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Schedule updated.', 'ScheduleDto'),
      201: jsonResponse('Schedule created.', 'ScheduleDto'),
      400: errorResponse('Invalid payload (e.g. sourceId missing for kind=traffic-sync, providers set for kind=traffic-sync, or siteAudit set for a kind other than site-audit).'),
      409: errorResponse('The schedule changed since it was loaded or a legacy MCP adapter tried to resume a paused refresh.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/schedules',
    summary: 'List schedules',
    tags: ['schedules'],
    parameters: [
      nameParameter,
      {
        name: INTEGRATION_SCHEDULES_HEADER, in: 'header', required: false, schema: { type: 'string' },
        description: 'Set to true to include the seven independent integration kinds added in 7.200.0. By default the list contains only kinds supported by 7.172.0.',
      },
      {
        name: SCHEDULE_KINDS_HEADER, in: 'header', required: false, schema: { type: 'string' },
        description: 'Comma-separated schedule kinds the client knows. Integration kinds added after 7.200.0, such as social-stats-sync, are listed only when named here.',
      },
    ],
    responses: {
      200: jsonArrayResponse('Schedules returned.', 'ScheduleDto'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/schedule',
    summary: 'Get a schedule',
    tags: ['schedules'],
    parameters: [nameParameter, scheduleKindQueryParameter],
    responses: {
      200: jsonResponse('Schedule returned.', 'ScheduleDto'),
      404: errorResponse('Schedule not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/schedule',
    summary: 'Delete a schedule',
    tags: ['schedules'],
    parameters: [nameParameter, scheduleKindQueryParameter, scheduleExpectedUpdatedAtQueryParameter],
    responses: {
      204: { description: 'Schedule deleted.' },
      404: errorResponse('Schedule not found.'),
      409: errorResponse('The schedule changed since the caller loaded it.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/notifications/events',
    summary: 'List notification event types',
    tags: ['notifications'],
    responses: {
      200: rawJsonResponse('Events returned.', { type: 'array', items: stringSchema }),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/notifications',
    summary: 'Create a notification',
    tags: ['notifications'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['channel', 'url', 'events'],
            properties: {
              channel: stringSchema,
              url: stringSchema,
              events: stringArraySchema,
            },
          },
        },
      },
    },
    responses: {
      201: jsonResponse('Notification created.', 'NotificationDto'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/notifications',
    summary: 'List notifications',
    tags: ['notifications'],
    parameters: [nameParameter],
    responses: {
      200: jsonArrayResponse('Notifications returned.', 'NotificationDto'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/notifications/{id}',
    summary: 'Delete a notification',
    tags: ['notifications'],
    parameters: [nameParameter, notificationIdParameter],
    responses: {
      204: { description: 'Notification deleted.' },
      404: errorResponse('Notification not found.'),
    },
  },
  {
    method: 'patch',
    path: '/api/v1/projects/{name}/notifications/{id}',
    summary: 'Update a notification',
    description: 'Changes an existing webhook in place: replaces its event list and/or turns it on or off. The URL and signing secret stay as they are; to send somewhere else, add a new webhook. Name at least one field.',
    tags: ['notifications'],
    parameters: [nameParameter, notificationIdParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/NotificationUpdateRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Notification updated.', 'NotificationDto'),
      400: errorResponse('Invalid notification update.'),
      404: errorResponse('Notification not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/notifications/{id}/test',
    summary: 'Send a test notification',
    tags: ['notifications'],
    parameters: [nameParameter, notificationIdParameter],
    responses: {
      // TODO: Add `NotificationTestResult` Zod schema in contracts.
      200: rawJsonResponse('Test notification sent.', looseObjectSchema),
      400: errorResponse('Stored notification config is invalid.'),
      404: errorResponse('Notification not found.'),
      502: errorResponse('Notification delivery failed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/operations/logs',
    summary: 'Read bounded, redacted runtime logs',
    description: 'Requires a direct bearer API key approved in the host CANONRY_OPERATOR_KEY_IDS allowlist, plus logs.read (or wildcard). Customer admin roles, scopes alone, browser sessions, OAuth/delegated keys, and project-scoped keys cannot grant access. Includes application and HTTP diagnostics, separate from audit history. File-backed hosts retain logs across restarts; inspect retention, retentionPolicy, dropped, and captureErrors. Filters apply before pagination and must remain unchanged when resuming a cursor. Cursors expire on retention eviction.',
    tags: ['operations'],
    parameters: [
      { name: 'limit', in: 'query', required: false, description: 'Maximum entries (default 100).', schema: { type: 'integer', minimum: 1, maximum: 200, default: 100 } },
      { name: 'cursor', in: 'query', required: false, description: 'Opaque cursor bound to the log store and query filters.', schema: { type: 'string', minLength: 1, maxLength: 512 } },
      { name: 'level', in: 'query', required: false, description: 'Exact log level.', schema: { type: 'string', enum: ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] } },
      ...['module', 'runId', 'projectId', 'actor', 'requestId'].map(name => ({ name, in: 'query' as const, required: false, description: `Exact ${name} filter (does not grant project-scoped log access).`, schema: { type: 'string', minLength: 1, maxLength: name === 'actor' ? 512 : 256 } })),
      ...['since', 'until'].map(name => ({ name, in: 'query' as const, required: false, description: `Inclusive ${name} event timestamp.`, schema: { type: 'string', format: 'date-time' } })),
      { name: OPERATIONAL_LOG_FIELDS_HEADER, in: 'header', required: false, description: 'Comma-separated opt-in context fields to return. `provider` adds `context.provider`, the answer engine an entry came from. Unknown names are ignored. Without this header, entries omit opt-in fields, so a client built before a field existed can still read the page with its strict schema.', schema: { type: 'string' } },
    ],
    responses: {
      200: jsonResponse('Runtime log page with retention and capture-loss metadata.', 'OperationalLogListDto'),
      400: errorResponse('Invalid filters or expired cursor.'),
      401: errorResponse('Authentication required.'),
      403: errorResponse('Host-approved operator authority and instance logs.read permission required.'),
      501: errorResponse('This deployment does not provide operational logs.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/telemetry',
    summary: 'Get telemetry status',
    description: 'Internal surface. Requires a direct bearer API key approved in the host CANONRY_OPERATOR_KEY_IDS allowlist; customer admin roles and wildcard scopes alone are insufficient.',
    tags: ['telemetry'],
    responses: {
      200: jsonResponse('Telemetry status returned.', 'TelemetryStatusDto'),
      403: errorResponse('Host-approved operator authority required.'),
      501: errorResponse('Telemetry status is not available.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/telemetry',
    summary: 'Update telemetry status',
    description: 'Requires host-approved direct-bearer operator authority and settings.write. The response reports the configured preference and effective state; deployment/environment opt-outs take precedence.',
    tags: ['telemetry'],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['enabled'],
            properties: {
              enabled: booleanSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Telemetry updated.', 'TelemetryStatusDto'),
      400: errorResponse('Invalid telemetry request.'),
      403: errorResponse('The credential lacks host-approved operator authority or settings.write.'),
      501: errorResponse('Telemetry configuration is not available.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/telemetry/onboarding',
    summary: 'Record a privacy-safe onboarding milestone',
    tags: ['telemetry'],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/OnboardingTelemetryEvent' },
        },
      },
    },
    responses: {
      202: jsonResponse('Onboarding milestone accepted.', 'TelemetryEventAcceptedDto'),
      400: errorResponse('Invalid onboarding telemetry event.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/telemetry/ui',
    summary: 'Record a privacy-safe dashboard usage event',
    description: 'Page views (route patterns), allowlisted feature actions, UI errors (class names and route templates only), and web vitals ratings from the dashboard. Forwarded through the opt-in anonymous telemetry path; accepted:false when this host does not collect telemetry.',
    tags: ['telemetry'],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/UiTelemetryEvent' },
        },
      },
    },
    responses: {
      202: jsonResponse('UI event accepted.', 'TelemetryEventAcceptedDto'),
      400: errorResponse('Invalid UI telemetry event.'),
      429: errorResponse('UI telemetry rate limit reached; try again later.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/feedback',
    summary: 'Send product feedback about Canonry',
    description: 'Forwards a struggle, bug, improvement, or other note about Canonry itself to the Canonry team (canonry.ai). Free text is redacted for credentials before it leaves the machine; never include customer data. The server adds version, OS, and the calling surface and agent; the anonymous install id is attached only while telemetry is enabled.',
    tags: ['feedback'],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/FeedbackSubmission' },
        },
      },
    },
    responses: {
      202: jsonResponse('Feedback accepted by the collector.', 'FeedbackAcceptedDto'),
      400: errorResponse('Invalid feedback.'),
      429: errorResponse('Feedback rate limit reached; try again later.'),
      501: errorResponse('Feedback is not available in this deployment.'),
      502: errorResponse('The feedback collector could not be reached or rejected the submission.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/screenshots/{snapshotId}',
    summary: 'Fetch a stored browser screenshot',
    tags: ['cdp'],
    parameters: [snapshotIdParameter],
    responses: {
      // Returns image bytes, not JSON. Codegen consumers should treat this as a binary stream.
      200: { description: 'Screenshot returned.', content: { 'image/png': { schema: { type: 'string', format: 'binary' } } } },
      404: errorResponse('Screenshot not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/cdp/status',
    summary: 'Get CDP connection status',
    tags: ['cdp'],
    responses: {
      200: jsonResponse('CDP status returned.', 'CdpStatusDto'),
      501: errorResponse('CDP is not configured.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/cdp/screenshot',
    summary: 'Run a one-off ChatGPT browser query and capture its screenshot',
    tags: ['cdp'],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/CdpScreenshotRequest' } } },
    },
    responses: {
      200: jsonResponse('CDP screenshot results returned.', 'CdpScreenshotResultDto'),
      400: errorResponse('Invalid CDP screenshot request, or Chrome is not connected. The message names how to connect it.'),
      409: errorResponse('The browser registration changed before dispatch. Review the connection before trying again.'),
      429: errorResponse('The instance has reached its daily one-off browser query limit.'),
      501: errorResponse('CDP screenshot support is not available.'),
      502: errorResponse('The browser result did not match the requested provider.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/runs/{runId}/browser-diff',
    summary: 'Compare API and browser provider results for a run',
    tags: ['cdp', 'runs'],
    parameters: [nameParameter, projectRunIdParameter],
    responses: {
      // TODO: Add `BrowserDiffDto` Zod schema in contracts.
      200: rawJsonResponse('Browser diff returned.', looseObjectSchema),
      404: errorResponse('Project or run not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/google/callback',
    summary: 'Handle the shared Google OAuth callback',
    tags: ['google'],
    auth: false,
    parameters: [
      { name: 'code', in: 'query', description: 'OAuth authorization code.', schema: stringSchema },
      { name: 'state', in: 'query', description: 'Signed OAuth state payload.', schema: stringSchema },
      { name: 'error', in: 'query', description: 'OAuth error code.', schema: stringSchema },
    ],
    responses: {
      200: rawJsonResponse('OAuth callback handled.', { type: 'object', properties: { status: { type: 'string' } } }),
      400: errorResponse('Invalid callback request.'),
      500: errorResponse('OAuth configuration is incomplete.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/callback',
    summary: 'Handle the legacy project-scoped Google OAuth callback',
    tags: ['google'],
    auth: false,
    parameters: [
      nameParameter,
      { name: 'code', in: 'query', description: 'OAuth authorization code.', schema: stringSchema },
      { name: 'state', in: 'query', description: 'Signed OAuth state payload.', schema: stringSchema },
      { name: 'error', in: 'query', description: 'OAuth error code.', schema: stringSchema },
    ],
    responses: {
      200: rawJsonResponse('OAuth callback handled.', { type: 'object', properties: { status: { type: 'string' } } }),
      400: errorResponse('Invalid callback request.'),
      500: errorResponse('OAuth configuration is incomplete.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/bing/callback',
    summary: 'Handle the Bing OAuth callback',
    description: 'Bing sends the browser here after a sign-in. The page says what happened.',
    tags: ['bing'],
    auth: false,
    parameters: [
      { name: 'code', in: 'query', description: 'OAuth authorization code.', schema: stringSchema },
      { name: 'state', in: 'query', description: 'Signed OAuth state payload.', schema: stringSchema },
      { name: 'error', in: 'query', description: 'OAuth error code.', schema: stringSchema },
    ],
    responses: {
      200: { description: 'The sign-in was saved, or the person cancelled it.', content: { 'text/html': { schema: stringSchema } } },
      400: { description: 'The sign-in is invalid, expired, replaced or refused, its account does not have the selected site, or no Bing OAuth client is saved.', content: { 'text/html': { schema: stringSchema } } },
      403: { description: 'The sign-in may not change this connection.', content: { 'text/html': { schema: stringSchema } } },
      409: { description: 'A Bing sync or page inspection of the domain is in progress.', content: { 'text/html': { schema: stringSchema } } },
      500: { description: 'Canonry could not save the sign-in.', content: { 'text/html': { schema: stringSchema } } },
      502: { description: 'Bing could not be reached or was too busy.', content: { 'text/html': { schema: stringSchema } } },
    },
  },
  // Google Ads + Tag Manager are a separate, read-only product surface from
  // OpenAI Ads. Every live discovery/sync call requires an administrator user
  // or explicitly scoped API key with `google-marketing.read-live`; mutations
  // require `google-marketing.write` and never mutate a provider resource.
  {
    method: 'get',
    path: '/api/v1/google-marketing/callback',
    summary: 'Handle the shared Google Ads or GTM OAuth callback',
    tags: ['google-marketing'],
    auth: false,
    parameters: [
      { name: 'code', in: 'query', description: 'OAuth authorization code.', schema: stringSchema },
      { name: 'state', in: 'query', description: 'Short-lived signed OAuth state.', schema: stringSchema },
      { name: 'error', in: 'query', description: 'OAuth provider error code.', schema: stringSchema },
    ],
    responses: {
      200: { description: 'OAuth code exchanged; explicit same-browser confirmation requested.', content: { 'text/html': { schema: stringSchema } } },
      400: { description: 'Invalid, expired, or rejected callback.', content: { 'text/html': { schema: stringSchema } } },
      500: { description: 'OAuth host configuration is incomplete.', content: { 'text/html': { schema: stringSchema } } },
      502: { description: 'OAuth code exchange failed.', content: { 'text/html': { schema: stringSchema } } },
      503: { description: 'Too many pending OAuth confirmations.', content: { 'text/html': { schema: stringSchema } } },
    },
  },
  {
    method: 'post',
    path: '/api/v1/google-marketing/callback/confirm/{confirmationId}',
    summary: 'Explicitly confirm a Google Ads or GTM OAuth connection',
    tags: ['google-marketing'],
    description: 'Same-browser form endpoint. It requires the cookie-carried administrator who started OAuth and persists the exchanged credential only after this explicit confirmation.',
    parameters: [{
      name: 'confirmationId',
      in: 'path',
      required: true,
      description: 'Short-lived, single-use OAuth confirmation identifier.',
      schema: stringSchema,
    }],
    responses: {
      200: { description: 'OAuth connection confirmed.', content: { 'text/html': { schema: stringSchema } } },
      400: { description: 'Confirmation is invalid, expired, replaced, or already used.', content: { 'text/html': { schema: stringSchema } } },
      403: errorResponse('The original signed-in browser is required.'),
      500: { description: 'OAuth host configuration is incomplete.', content: { 'text/html': { schema: stringSchema } } },
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google-ads/status',
    summary: 'Get stored Google Ads connection status',
    tags: ['google-ads'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Google Ads connection status returned.', 'GoogleAdsConnectionStatusDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/google-ads/oauth/connect',
    summary: 'Start a Google Ads OAuth flow',
    tags: ['google-ads'],
    description: 'Requires a signed-in browser with `google-marketing.write`; completion requires an explicit same-browser confirmation. The Google Ads developer token is accepted only by the host credential store and is never returned.',
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/GoogleMarketingOAuthConnectRequest' } } },
    },
    responses: {
      200: jsonResponse('Safe OAuth browser hand-off returned.', 'GoogleMarketingOAuthConnectResponse'),
      400: errorResponse('Invalid OAuth request or missing developer token.'),
      403: errorResponse('OAuth must start from a signed-in browser.'),
      429: errorResponse('Too many pending OAuth starts.'),
      501: errorResponse('OAuth is not configured.'),
      502: errorResponse('OAuth authorization URL could not be built.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google-ads/customers',
    summary: 'Discover accessible Google Ads customers',
    tags: ['google-ads'],
    description: 'Live read-only discovery. Requires an administrator user or full-instance API key with `google-marketing.read-live`; project-scoped keys are refused because the response spans every customer visible to the connected Google principal.',
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Accessible Google Ads customers returned.', 'GoogleAdsAccessibleCustomersResponse'),
      400: errorResponse('Google Ads is not connected.'),
      403: errorResponse('Live-read authority is required.'),
      501: errorResponse('Live discovery is not configured.'),
      502: errorResponse('Google Ads discovery failed.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/google-ads/selection',
    summary: 'Select a Google Ads customer context',
    tags: ['google-ads'],
    description: 'Requires `google-marketing.write`. This changes Canonry selection metadata only; it never changes a Google Ads account.',
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/GoogleAdsCustomerSelectionRequest' } } },
    },
    responses: {
      200: jsonResponse('Google Ads selection updated.', 'GoogleAdsConnectionStatusDto'),
      400: errorResponse('Google Ads is not connected or the selection is invalid.'),
      403: errorResponse('Write authority is required.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/google-ads/sync',
    summary: 'Queue a read-only Google Ads evidence sync',
    tags: ['google-ads'],
    description: 'Requires an administrator user or explicitly scoped API key with `google-marketing.read-live` and `google-marketing.write`. The host performs bounded read-only queries, including Google Ads SearchStream POSTs, and writes sanitized append-only snapshots.',
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Google Ads sync run queued.', 'RunDto'),
      400: errorResponse('Google Ads is not connected.'),
      403: errorResponse('Live-read and write authority are required.'),
      501: errorResponse('Google Ads sync is not configured.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google-ads/performance',
    summary: 'Read computed Google Ads performance from the stored snapshot',
    tags: ['google-ads'],
    parameters: [nameParameter, googleAdsMetricsWindowParameter],
    responses: {
      200: jsonResponse('Google Ads performance returned.', 'GoogleAdsPerformanceDto'),
      400: errorResponse('Invalid window.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google-ads/snapshots',
    summary: 'List sanitized Google Ads snapshots',
    tags: ['google-ads'],
    parameters: [nameParameter, ...googleMarketingSnapshotParameters],
    responses: {
      200: jsonResponse('Google Ads snapshot page returned.', 'GoogleAdsStoredSnapshotPage'),
      400: errorResponse('Invalid snapshot cursor or limit.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google-ads/snapshots/{snapshotId}',
    summary: 'Read one sanitized Google Ads snapshot',
    tags: ['google-ads'],
    parameters: [nameParameter, snapshotIdParameter],
    responses: {
      200: jsonResponse('Google Ads snapshot returned.', 'GoogleAdsStoredSnapshotReadEnvelope'),
      404: errorResponse('Project or snapshot not found.'),
      502: errorResponse('Stored snapshot is invalid.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/google-ads/connection',
    summary: 'Disconnect Google Ads from a project',
    tags: ['google-ads'],
    description: 'Requires `google-marketing.write`. Removes the private credential and selection metadata; retained sanitized evidence remains append-only.',
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Google Ads disconnect completed.', 'GoogleMarketingDisconnectResponse'),
      403: errorResponse('Write authority is required.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gtm/status',
    summary: 'Get stored GTM connection status',
    tags: ['gtm'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('GTM connection status returned.', 'GtmConnectionStatusDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/gtm/oauth/connect',
    summary: 'Start a GTM OAuth flow',
    tags: ['gtm'],
    description: 'Requires a signed-in browser with `google-marketing.write`; completion requires an explicit same-browser confirmation.',
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/GoogleMarketingOAuthConnectRequest' } } },
    },
    responses: {
      200: jsonResponse('Safe OAuth browser hand-off returned.', 'GoogleMarketingOAuthConnectResponse'),
      400: errorResponse('Invalid OAuth request.'),
      403: errorResponse('OAuth must start from a signed-in browser.'),
      429: errorResponse('Too many pending OAuth starts.'),
      501: errorResponse('OAuth is not configured.'),
      502: errorResponse('OAuth authorization URL could not be built.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gtm/accounts',
    summary: 'Discover accessible GTM accounts',
    tags: ['gtm'],
    description: 'Live GET-only discovery. Requires an administrator user or full-instance API key with `google-marketing.read-live`; project-scoped keys are refused because the response spans every account visible to the connected Google principal.',
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('GTM accounts returned.', 'GtmAccountsResponse'),
      400: errorResponse('GTM is not connected.'),
      403: errorResponse('Live-read authority is required.'),
      501: errorResponse('Live discovery is not configured.'),
      502: errorResponse('GTM discovery failed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gtm/accounts/{accountId}/containers',
    summary: 'Discover containers in a GTM account',
    tags: ['gtm'],
    description: 'Live GET-only discovery. Requires an administrator user or full-instance API key with `google-marketing.read-live`; project-scoped keys are refused because the response spans the connected Google principal\'s account tree.',
    parameters: [nameParameter, googleMarketingAccountIdParameter],
    responses: {
      200: jsonResponse('GTM containers returned.', 'GtmContainerListResponse'),
      400: errorResponse('GTM is not connected.'),
      403: errorResponse('Live-read authority is required.'),
      501: errorResponse('Live discovery is not configured.'),
      502: errorResponse('GTM discovery failed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gtm/accounts/{accountId}/containers/{containerId}/workspaces',
    summary: 'Discover workspaces in a GTM container',
    tags: ['gtm'],
    description: 'Live GET-only discovery. Requires an administrator user or full-instance API key with `google-marketing.read-live`; project-scoped keys are refused because the response spans the connected Google principal\'s account tree.',
    parameters: [nameParameter, googleMarketingAccountIdParameter, googleMarketingContainerIdParameter],
    responses: {
      200: jsonResponse('GTM workspaces returned.', 'GtmWorkspaceListResponse'),
      400: errorResponse('GTM is not connected.'),
      403: errorResponse('Live-read authority is required.'),
      501: errorResponse('Live discovery is not configured.'),
      502: errorResponse('GTM discovery failed.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/gtm/selection',
    summary: 'Select GTM account, container, and workspace',
    tags: ['gtm'],
    description: 'Requires `google-marketing.write`. This changes Canonry selection metadata only; no GTM workspace is edited or published.',
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/GtmResourceSelectionRequest' } } },
    },
    responses: {
      200: jsonResponse('GTM selection updated.', 'GtmConnectionStatusDto'),
      400: errorResponse('GTM is not connected or the selection is invalid.'),
      403: errorResponse('Write authority is required.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/gtm/sync',
    summary: 'Queue a read-only GTM evidence sync',
    tags: ['gtm'],
    description: 'Requires an administrator user or explicitly scoped API key with `google-marketing.read-live` and `google-marketing.write`. The host reads configuration only; there is no GTM edit, version, or publish operation.',
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('GTM sync run queued.', 'RunDto'),
      400: errorResponse('GTM is not connected.'),
      403: errorResponse('Live-read and write authority are required.'),
      501: errorResponse('GTM sync is not configured.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gtm/snapshots',
    summary: 'List sanitized GTM snapshots',
    tags: ['gtm'],
    parameters: [nameParameter, ...googleMarketingSnapshotParameters],
    responses: {
      200: jsonResponse('GTM snapshot page returned.', 'GtmStoredSnapshotPage'),
      400: errorResponse('Invalid snapshot cursor or limit.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gtm/snapshots/{snapshotId}',
    summary: 'Read one sanitized GTM snapshot',
    tags: ['gtm'],
    parameters: [nameParameter, snapshotIdParameter],
    responses: {
      200: jsonResponse('GTM snapshot returned.', 'GtmStoredSnapshotReadEnvelope'),
      404: errorResponse('Project or snapshot not found.'),
      502: errorResponse('Stored snapshot is invalid.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/gtm/connection',
    summary: 'Disconnect GTM from a project',
    tags: ['gtm'],
    description: 'Requires `google-marketing.write`. Removes the private credential and selection metadata; retained sanitized evidence remains append-only.',
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('GTM disconnect completed.', 'GoogleMarketingDisconnectResponse'),
      403: errorResponse('Write authority is required.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/conversion-tracking/options',
    summary: 'Selectable Google Ads conversion actions and GTM tags from stored snapshots',
    tags: ['conversion-tracking'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Conversion tracking options returned.', 'ConversionTrackingOptionsDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/conversion-tracking/contracts',
    summary: 'List project conversion tracking contracts',
    tags: ['conversion-tracking'],
    parameters: [nameParameter],
    responses: {
      200: jsonArrayResponse('Conversion tracking contracts returned.', 'ConversionTrackingContract'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/conversion-tracking/contracts',
    summary: 'Create a project conversion tracking contract',
    tags: ['conversion-tracking'],
    description: 'Requires `google-marketing.write`. Identity, project ownership, and timestamps are server-owned.',
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ConversionTrackingContractWriteRequest' } } },
    },
    responses: {
      200: jsonResponse('Conversion tracking contract created.', 'ConversionTrackingContract'),
      400: errorResponse('Invalid contract request.'),
      403: errorResponse('Write authority is required.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('A contract with that name already exists.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/conversion-tracking/contracts/{contractId}',
    summary: 'Read a conversion tracking contract',
    tags: ['conversion-tracking'],
    parameters: [nameParameter, conversionTrackingContractIdParameter],
    responses: {
      200: jsonResponse('Conversion tracking contract returned.', 'ConversionTrackingContract'),
      404: errorResponse('Project or contract not found.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/conversion-tracking/contracts/{contractId}',
    summary: 'Replace a conversion tracking contract',
    tags: ['conversion-tracking'],
    description: 'Requires `google-marketing.write`. Identity, project ownership, and creation time remain server-owned.',
    parameters: [nameParameter, conversionTrackingContractIdParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ConversionTrackingContractWriteRequest' } } },
    },
    responses: {
      200: jsonResponse('Conversion tracking contract updated.', 'ConversionTrackingContract'),
      400: errorResponse('Invalid contract request.'),
      403: errorResponse('Write authority is required.'),
      404: errorResponse('Project or contract not found.'),
      409: errorResponse('A contract with that name already exists.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/conversion-tracking/contracts/{contractId}',
    summary: 'Delete a conversion tracking contract',
    tags: ['conversion-tracking'],
    description: 'Requires `google-marketing.write`.',
    parameters: [nameParameter, conversionTrackingContractIdParameter],
    responses: {
      204: { description: 'Conversion tracking contract deleted.' },
      403: errorResponse('Write authority is required.'),
      404: errorResponse('Project or contract not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/conversion-tracking/contracts/{contractId}/integrity',
    summary: 'Assess stored conversion tracking integrity',
    tags: ['conversion-tracking'],
    description: 'Evaluates the declared contract against sanitized stored Google Ads/GTM evidence. It does not initiate provider reads.',
    parameters: [nameParameter, conversionTrackingContractIdParameter],
    responses: {
      200: jsonResponse('Conversion tracking integrity returned.', 'ConversionTrackingIntegrityReadEnvelope'),
      404: errorResponse('Project or contract not found.'),
      501: errorResponse('Integrity assessment is not configured.'),
      502: errorResponse('Integrity assessment failed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/connections',
    summary: 'List Google connections for a project',
    tags: ['google'],
    parameters: [nameParameter],
    responses: {
      200: jsonArrayResponse('Google connections returned.', 'GoogleConnectionDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/google/connect',
    summary: 'Start a Google OAuth connection flow',
    tags: ['google'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['type'],
            properties: {
              type: googleConnectionTypeSchema,
              propertyId: stringSchema,
              publicUrl: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Google auth URL returned.', 'GoogleOAuthStartResponse'),
      400: errorResponse('Invalid Google connection request, or another project with the same domain made the connection.'),
      403: errorResponse('Selecting a Search Console or GA4 property, or authorizing a connection that another project uses or a deleted or moved project left, requires an instance administrator.'),
      429: errorResponse('Too many pending OAuth starts.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/connections/{type}/sign-ins',
    summary: 'List Google sign-ins of other websites that this project can use',
    description: 'Search Console (`gsc`) and Analytics (`ga4`) only. Reads saved connections and never calls Google. No email address is stored, so each sign-in is named by the websites that use it.',
    tags: ['google'],
    parameters: [nameParameter, googleTypeParameter],
    responses: {
      200: jsonResponse('Google sign-ins returned.', 'GoogleReusableSignInList'),
      400: errorResponse('The source is not gsc or ga4.'),
      403: errorResponse('Requires an instance administrator.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/google/connections/{type}/reuse',
    summary: 'Connect with the Google sign-in of another project',
    description: 'Search Console (`gsc`) and Analytics (`ga4`) only. Gives this website its own connection with the Google account that `fromProject` uses. Then choose its property. Disconnecting one website leaves the other connected.',
    tags: ['google'],
    parameters: [nameParameter, googleTypeParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { type: 'object', required: ['fromProject'], properties: { fromProject: stringSchema } } } },
    },
    responses: {
      200: jsonResponse('Google connection saved.', 'GoogleConnectionDto'),
      400: errorResponse('The other project has no Google sign-in for this source or is the same website, or another project made this connection.'),
      403: errorResponse('Requires an instance administrator, or Google ended the other sign-in.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('A Google connection changed meanwhile, or a Search Console sync or inspection is in progress.'),
      502: errorResponse('Google could not renew the sign-in.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/google/connections/{type}',
    summary: 'Delete a Google connection',
    tags: ['google'],
    parameters: [nameParameter, googleTypeParameter, confirmSharedGbpParameter],
    responses: {
      204: { description: 'Google connection deleted.' },
      400: errorResponse('The connection belongs to another project or shared Business Profile deletion needs confirmation.'),
      403: errorResponse('Removing a connection that another project uses, or that a deleted or moved project left, requires an instance administrator.'),
      404: errorResponse('Project or connection not found.'),
      409: errorResponse('A Search Console sync or inspection is in progress.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/report',
    summary: 'Read live Search Console performance for a website or platform profile',
    description: 'Requires an instance administrator or full-instance wildcard key. Uses finalized Google data. Overall includes generative AI. AI reports have no query breakdown or average position. Set view=dashboard to include full-window totals, daily readings and AI shares using up to four Google queries. No data is saved. For the connected website, read GET /google/gsc/ai-performance first: every sync saves the same figures there.',
    tags: ['google'],
    parameters: [nameParameter, ...schemaQueryParameters(gscReportParamsSchema, 'Search Console')],
    responses: {
      200: jsonResponse('One page of Google Search Analytics results with the optional dashboard.', 'GscReportDto'),
      400: errorResponse('Invalid report request or Google connection.'),
      403: errorResponse('Insufficient authority or Google property access.'),
      404: errorResponse('Project or Google connection not found.'),
      409: errorResponse('The Google connection changed during token refresh.'),
      502: errorResponse('Google could not return the report.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/ai-performance',
    summary: 'Get how the website does in Google\'s AI features',
    description: 'Clicks, impressions and CTR from AI Overviews and AI Mode (type web), multimodal Search or Discover, as every Search Console sync saves them day by day since May 18, 2026 (no call to Google). Rows are the pages, countries or devices of the window, most clicks first, or its days, oldest first; `dashboard` has the totals, every day and the share of all traffic. scope=overall returns all traffic of the same type, which already includes the AI part, so never add the two. startDate and endDate are the days this answer really covers. saved is null until a sync has read the report. Queries exist only for overall web traffic: Google never says which searches led to its AI features. Social and video accounts and other search types are only in GET /google/gsc/report.',
    tags: ['google'],
    parameters: [nameParameter, ...schemaQueryParameters(gscAiPerformanceParamsSchema, 'Search Console')],
    responses: {
      200: jsonResponse('One page of the saved report.', 'GscAiPerformanceDto'),
      400: errorResponse('Invalid window, dates, search type or breakdown.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/properties',
    summary: 'List available Google Search Console properties',
    tags: ['google'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Google properties returned.', 'GscSiteListResponseDto'),
      400: errorResponse('Google OAuth is not configured.'),
      403: errorResponse('Listing all properties for the connected Google account requires an instance administrator. Google may also deny property discovery.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/google/connections/{type}/property',
    summary: 'Set the property for a Google connection',
    tags: ['google'],
    parameters: [nameParameter, googleTypeParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['propertyId'],
            properties: {
              propertyId: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Google property updated.', 'GoogleConnectionDto'),
      400: errorResponse('Invalid property request.'),
      403: errorResponse('Selecting a Search Console or GA4 property on a shared OAuth connection requires an instance administrator.'),
      404: errorResponse('Project or connection not found.'),
      409: errorResponse('A Search Console sync or inspection is in progress.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/google/connections/{type}/sitemap',
    summary: 'Set the sitemap URL for a Google connection',
    tags: ['google'],
    parameters: [nameParameter, googleTypeParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['sitemapUrl'],
            properties: {
              sitemapUrl: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Google sitemap updated.', 'GoogleConnectionDto'),
      400: errorResponse('Invalid sitemap request.'),
      403: errorResponse('Changing a connection that another project made or uses requires an instance administrator.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/google/gsc/sync',
    summary: 'Queue a GSC sync run',
    tags: ['google'],
    parameters: [nameParameter],
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              days: integerSchema,
              full: booleanSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('GSC sync run returned.', 'RunDto'),
      400: errorResponse('Invalid GSC sync request.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/performance',
    summary: 'Get GSC search performance data',
    tags: ['google'],
    parameters: [
      nameParameter,
      { name: 'startDate', in: 'query', description: 'Filter by start date.', schema: stringSchema },
      { name: 'endDate', in: 'query', description: 'Filter by end date.', schema: stringSchema },
      {
        name: 'days',
        in: 'query',
        description:
          'Inclusive span ending at endDate or the last published GSC date. An explicit startDate overrides days. '
          + 'Prefer this over client-computed start/end dates: those bypass the published-day '
          + 'anchoring and are pinned to the caller\'s clock rather than Google\'s Pacific calendar.',
        schema: stringSchema,
      },
      { name: 'query', in: 'query', description: 'Filter by search query.', schema: stringSchema },
      { name: 'page', in: 'query', description: 'Filter by page URL.', schema: stringSchema },
      {
        name: 'orderBy',
        in: 'query',
        description: 'Row ordering, always descending. Defaults to clicks. Use date for time-series reads.',
        schema: { type: 'string', enum: ['clicks', 'impressions', 'date'] },
      },
      limitQueryParameter,
      offsetQueryParameter,
      analyticsWindowParameter,
    ],
    responses: {
      // Envelope, not a bare array: `totalMatching` / `truncated` are how a
      // caller tells a page from a complete answer, and `latestAvailableDate`
      // is how it tells "no data" from "asked past the GSC reporting lag".
      200: jsonResponse('GSC performance page plus match count and data freshness.', 'GscPerformanceResponseDto'),
      400: errorResponse('Invalid orderBy value.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/performance/daily',
    summary: 'Get GSC performance aggregated by day with window totals',
    description: 'Read from stored sync data (no call to Google). `generativeAi` holds the part of `totals` and `daily` that came from Google\'s generative AI features (AI Overviews and AI Mode in web search, from May 18, 2026), so never add the two. It has a row for every day read, zeros included, and is null when the window has none. A day without a row is not a zero: no sync has read it, or it is from before the project\'s first stored search day.',
    tags: ['google'],
    parameters: [
      nameParameter,
      { name: 'startDate', in: 'query', description: 'Filter by start date.', schema: stringSchema },
      { name: 'endDate', in: 'query', description: 'Filter by end date.', schema: stringSchema },
      analyticsWindowParameter,
    ],
    responses: {
      200: jsonResponse('Daily aggregate (date → clicks/impressions/ctr) plus window totals.', 'GscPerformanceDailyDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/surfaces',
    summary: 'Get stored Google AI, Discover, News, image and video impressions per day and month',
    description: 'Clicks and impressions the Search Console sync stored for the reports beside web results (no call to Google, no writes). Scope generativeAi covers Google AI on web (AI Overviews and AI Mode together), webMultimodal and discover. Scope overall covers webMultimodal, discover, googleNews, news, image and video, AI included. `months` adds the days up per calendar month, with `complete` and a per-day average that compares months of different length. Google leaves out days without impressions: a day inside `coverage` without a row had none, and a day outside it is unknown, never zero. Overall web results are not here: read them from gsc/performance/daily. Stored days are kept after Google drops them at 16 months. AI data starts on May 18, 2026.',
    tags: ['google'],
    parameters: [
      nameParameter,
      { name: 'startDate', in: 'query', description: 'Inclusive first day (YYYY-MM-DD, Pacific time). Omit for the first stored day.', schema: stringSchema },
      { name: 'endDate', in: 'query', description: 'Inclusive last day (YYYY-MM-DD, Pacific time). Omit for the last stored day.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Stored impressions and clicks per report.', 'GscSurfacesDto'),
      400: errorResponse('Invalid date or range.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/ai-pages',
    summary: 'Get stored Google AI impressions per page and month',
    description: 'Google AI clicks and impressions of each page in one calendar month beside the month before, as the Search Console sync stored them (no call to Google, no writes). A page that had impressions in only one of the two months has zero in the other. `month` and `previousMonth` say which days were added up: compare impressionsPerDay, or its change, when either is incomplete. A null range means that month was not read, never zero. sort=lost puts the pages that lost the most impressions per day first.',
    tags: ['google'],
    parameters: [
      nameParameter,
      { name: 'type', in: 'query', description: 'web (AI Overviews and AI Mode, the default), webMultimodal or discover.', schema: { type: 'string', enum: ['web', 'webMultimodal', 'discover'] } },
      { name: 'month', in: 'query', description: 'YYYY-MM. Omit for the latest stored month.', schema: stringSchema },
      { name: 'sort', in: 'query', description: 'impressions (default) or lost.', schema: { type: 'string', enum: ['impressions', 'lost'] } },
      { name: 'limit', in: 'query', description: 'Rows, 1 to 1000, default 100.', schema: stringSchema },
      { name: 'offset', in: 'query', description: 'Zero-based row offset.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Stored AI impressions per page.', 'GscAiPagesDto'),
      400: errorResponse('Invalid type, month, sort, limit or offset.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/top-pages',
    summary: 'Get top GSC pages ranked by clicks',
    description: 'One row per page, aggregated in SQL and ranked by summed clicks descending. The rows are a RANKING built from the dimensioned search-data table; `totals` is NOT their sum. Google withholds rare queries (summed clicks under-count) and fans one impression across every query/page/country/device combination (summed impressions over-count), so `totals` is read from the un-dimensioned property-level daily table and labelled `totalsSource: property-daily`. It is null when that table has no rows in the window.',
    tags: ['google'],
    parameters: [
      nameParameter,
      { name: 'startDate', in: 'query', description: 'Filter by start date.', schema: stringSchema },
      { name: 'endDate', in: 'query', description: 'Filter by end date.', schema: stringSchema },
      limitQueryParameter,
      analyticsWindowParameter,
    ],
    responses: {
      200: jsonResponse('Ranked pages plus the property-level window total.', 'GscTopPagesDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/query-totals',
    summary: 'Get GSC totals per query for a date window',
    description: 'One row per search query over the window, read from stored sync data (no call to Google, no writes): clicks, impressions, CTR, impression-weighted average position (sum(position*impressions)/sum(impressions)) and the number of days the query appeared. Rows are ordered by clicks desc, impressions desc, then query ascending by code point, and paged with `limit` / `offset`; `totalMatching` counts every query and `truncated` says more rows follow. The rows cover the queries Google names only: Google leaves rare and anonymised queries out of per-query data, so their sum is below the property total (read `/google/gsc/performance/daily` for that). Each row carries `source`: `google` when every day came from Google\'s per-query fetch, `page-summed` when every day came from the legacy page-dimensioned table (impressions over-count), `mixed` when the window spans both. `window.earliestDataDate` is the first stored per-query date (null with none): a window that starts before it is only partly covered, so its missing days were never synced rather than zero traffic.',
    tags: ['google'],
    parameters: [
      nameParameter,
      { name: 'startDate', in: 'query', description: 'Inclusive start date (YYYY-MM-DD). Replaces the window\'s lower bound; the window still ends on the last published day unless endDate is given.', schema: stringSchema },
      { name: 'endDate', in: 'query', description: 'Inclusive end date (YYYY-MM-DD). With a window and no startDate, the window\'s span ends on this date (window=30d&endDate=2026-06-30 reads 2026-06-01 to 2026-06-30). The response `window` is the range read.', schema: stringSchema },
      limitQueryParameter,
      offsetQueryParameter,
      analyticsWindowParameter,
    ],
    responses: {
      200: jsonResponse('Per-query Search Console totals for the window.', 'GscQueryTotalsDto'),
      400: errorResponse('Invalid date, range or window.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/query-pages',
    summary: 'Get GSC totals per query and page for a date window',
    description: 'One row per query and page over the window, read from stored sync data (no call to Google): which page Google showed for which search, with clicks, impressions, CTR, impression-weighted average position and the number of days it appeared. Ordered by clicks desc, impressions desc, then query and page, and paged with `limit` / `offset`. A search that showed two pages is in both rows, and Google leaves rare queries out, so never add the rows up: read `/google/gsc/query-totals` for a query and `/google/gsc/performance/daily` for the property.',
    tags: ['google'],
    parameters: [
      nameParameter,
      { name: 'startDate', in: 'query', description: 'Inclusive start date (YYYY-MM-DD). Replaces the window\'s lower bound.', schema: stringSchema },
      { name: 'endDate', in: 'query', description: 'Inclusive end date (YYYY-MM-DD). With a window and no startDate, the window\'s span ends on this date.', schema: stringSchema },
      { name: 'query', in: 'query', description: 'Only queries containing this text.', schema: stringSchema },
      { name: 'page', in: 'query', description: 'Only page addresses containing this text.', schema: stringSchema },
      { name: 'position', in: 'query', description: 'Only pairs whose average position is up to 3, up to 10, or past 10.', schema: { type: 'string', enum: ['top-3', 'top-10', 'beyond-10'] } },
      limitQueryParameter,
      offsetQueryParameter,
      analyticsWindowParameter,
    ],
    responses: {
      200: jsonResponse('Search Console totals per query and page for the window.', 'GscQueryPagesDto'),
      400: errorResponse('Invalid date, range, window or position.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/google/gsc/inspect',
    summary: 'Inspect a URL through Google Search Console',
    tags: ['google'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['url'],
            properties: {
              url: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('GSC inspection result returned.', 'GscUrlInspectionDto'),
      400: errorResponse('Invalid inspection request.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/inspections',
    summary: 'List GSC URL inspections',
    tags: ['google'],
    parameters: [nameParameter, { name: 'url', in: 'query', description: 'Filter by URL.', schema: stringSchema }, limitQueryParameter],
    responses: {
      200: jsonArrayResponse('GSC inspections returned.', 'GscUrlInspectionDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/rich-result-issues',
    summary: 'List rich result problems',
    description: "The rich result (structured data) problems each page last had, from its saved URL inspections, one entry per problem with the pages it affects. Reads stored inspections and never calls Google. `pagesUnknown` counts pages whose latest inspection does not say: the problems they last had stay listed, under the older `inspectedAt`.",
    tags: ['google'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Rich result problems returned.', 'GscRichResultIssuesDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/deindexed',
    summary: 'List GSC deindexed pages',
    tags: ['google'],
    parameters: [nameParameter],
    responses: {
      200: jsonArrayResponse('Deindexed pages returned.', 'GscDeindexedRowDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/coverage',
    summary: 'Get GSC coverage summary',
    tags: ['google'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('GSC coverage returned.', 'GscCoverageSummaryDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/coverage/history',
    summary: 'Get GSC coverage history',
    tags: ['google'],
    parameters: [nameParameter, limitQueryParameter],
    responses: {
      200: jsonArrayResponse('GSC coverage history returned.', 'GscCoverageSnapshotDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/google/gsc/sitemaps',
    summary: 'List GSC sitemaps',
    tags: ['google'],
    parameters: [
      nameParameter,
      {
        name: 'sitemapIndex',
        in: 'query',
        description: 'Optional owned sitemap-index URL. When present, returns that index\'s child entries.',
        schema: { type: 'string', format: 'uri', pattern: '^https?://' },
      },
    ],
    responses: {
      200: jsonResponse('GSC sitemaps returned.', 'GscSitemapListResponseDto'),
      400: errorResponse('Invalid sitemap request.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/google/gsc/discover-sitemaps',
    summary: 'Discover sitemaps and queue sitemap inspection',
    tags: ['google'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Discovered sitemaps and queued run returned.', 'GscDiscoverSitemapsResponseDto'),
      400: errorResponse('Invalid sitemap discovery request.'),
      403: errorResponse('Changing a connection that another project made or uses requires an instance administrator.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/google/gsc/inspect-sitemap',
    summary: 'Queue a sitemap inspection run',
    tags: ['google'],
    parameters: [nameParameter],
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              sitemapUrl: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Sitemap inspection run returned.', 'RunDto'),
      400: errorResponse('Invalid sitemap inspection request.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/google/indexing/request',
    summary: 'Request Google indexing notifications',
    description: "Publishes a URL_UPDATED notification for each URL through the Google Indexing API. Answers 200 when some URLs fail. A failed item carries `code`: VALIDATION_ERROR, NOT_FOUND or FORBIDDEN is the caller's to fix; PROVIDER_ERROR (rate limited, an upstream 5xx, or no answer) is worth retrying later. Every item carries `sent`: false only when Google turned the request away as a rate limit, which it does before acting, so asking for that URL again cannot submit it twice; true on success, on a refusal, and on an upstream 5xx or no answer, which Google may have acted on.",
    tags: ['google'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              urls: stringArraySchema,
              allUnindexed: booleanSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Indexing request results returned.', 'IndexingRequestResponseDto'),
      400: errorResponse('Invalid indexing request.'),
      403: errorResponse('The Google sign-in ended, or Google refuses the Google app: details.reason is gsc-reconnect and details.remediation says how to repair it.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/gbp/locations/discover',
    summary: 'Discover Google Business Profile locations and persist selection state',
    tags: ['gbp'],
    parameters: [nameParameter],
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              selectAllNew: booleanSchema,
              accountName: stringSchema,
              switchAccount: booleanSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('List of discovered locations and selection summary returned.', 'GbpLocationListResponse'),
      400: errorResponse('Invalid discover request, unknown account, account-switch not opted into, or scope/API problem.'),
      409: errorResponse('The project, connection or account changed during discovery.'),
      403: errorResponse('The Google connection was rejected; reconnect Google Business Profile.'),
      404: errorResponse('Project not found.'),
      429: errorResponse('Google has not approved the Business Profile API access form for this Google Cloud project yet (a quota of 0 requests a minute).'),
      502: errorResponse('Google rate-limited the request after retries (error.details.reason is provider-rate-limited), or the Business Profile API is not enabled.'),
    },
  },
  { method: 'get', path: '/api/v1/projects/{name}/gbp/local-posts', summary: 'Read one bounded page of Local Posts', tags: ['gbp'], parameters: [nameParameter, { name: 'accountName', in: 'query', required: true, description: 'Exact selected Google account resource.', schema: { type: 'string' } }, { name: 'locationName', in: 'query', required: true, description: 'Exact selected Google location resource.', schema: { type: 'string' } }, { name: 'pageToken', in: 'query', required: false, description: 'Opaque next-page token; omission starts the scan.', schema: { type: 'string' } }], responses: { 200: jsonResponse('Live Google read returned.', 'GbpLocalPostList'), 400: errorResponse('Invalid scope.'), 403: errorResponse('Live GBP read not authorized.'), 502: errorResponse('Provider result unavailable or incomplete.') } },
  { method: 'get', path: '/api/v1/projects/{name}/gbp/local-post', summary: 'Read one exact Local Post', tags: ['gbp'], parameters: [nameParameter, { name: 'postName', in: 'query', required: true, description: 'Exact existing Google post resource.', schema: { type: 'string' } }], responses: { 200: jsonResponse('Live Google read returned.', 'GbpLocalPost'), 400: errorResponse('Invalid scope.'), 403: errorResponse('Live GBP read not authorized.'), 502: errorResponse('Provider result unavailable or incomplete.') } },
  { method: 'get', path: '/api/v1/projects/{name}/gbp/reviews/live', summary: 'Read a complete bounded review baseline without changing it', tags: ['gbp'], parameters: [nameParameter, { name: 'accountName', in: 'query', required: true, description: 'Exact selected Google account resource.', schema: { type: 'string' } }, { name: 'locationName', in: 'query', required: true, description: 'Exact selected Google location resource.', schema: { type: 'string' } }, { name: GBP_REVIEWER_MATCH_HEADER, in: 'header', required: false, description: 'Send true to request confirmation that replies support expectedReviewerName.', schema: { type: 'string' } }], responses: { 200: jsonResponse('Live Google read returned.', 'GbpLiveReviews'), 400: errorResponse('Invalid scope.'), 403: errorResponse('Live GBP read not authorized.'), 502: errorResponse('Provider result unavailable or incomplete.') } },
  {
    method: 'get', path: '/api/v1/projects/{name}/gbp/reviews/attempt',
    summary: 'Read one saved Google review reply attempt without contacting Google',
    tags: ['gbp'], parameters: [
      nameParameter,
      { name: 'attemptId', in: 'query', required: true, description: 'Exact attempt UUID.', schema: { type: 'string' } },
      { name: 'reviewName', in: 'query', required: true, description: 'Exact Google review resource.', schema: { type: 'string' } },
      { name: 'commentDigest', in: 'query', required: true, description: 'Lowercase SHA-256 hex digest of the exact UTF-8 reply.', schema: { type: 'string' } },
    ],
    responses: {
      200: jsonResponse('Saved attempt status. Never resend an uncertain attempt.', 'GbpReviewReplyAttempt'),
      400: errorResponse('No matching reply attempt.'),
      403: errorResponse('GBP read not authorized.'),
    },
  },
  {
    method: 'post', path: '/api/v1/projects/{name}/gbp/reviews/reply',
    summary: 'Reply once to an unchanged, unanswered Google review',
    tags: ['gbp'], parameters: [nameParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/GbpReviewReplyRequest' } } } },
    responses: {
      200: jsonResponse('Google accepted the exact reply. Public visibility depends on moderation.', 'GbpReviewReplyReceipt'),
      400: errorResponse('Invalid review, reply or attempt.'),
      403: errorResponse('Review reply not authorized or target unavailable.'),
      409: errorResponse('Review changed, already answered or already claimed.'),
      502: errorResponse('Google preflight failed or reply could not be confirmed. Do not resubmit an uncertain reply.'),
    },
  },
  {method:'get',path:'/api/v1/projects/{name}/gbp/local-post-attempt',summary:'Read the saved attempt without another Google POST',tags:['gbp'],parameters:[nameParameter,{name:'attemptId',in:'query',required:true,description:'Exact saved UUID.',schema:{type:'string'}},{name:'packageId',in:'query',required:true,description:'Exact approved package digest.',schema:{type:'string'}}],responses:{200:jsonResponse('Saved accepted, rejected or uncertain result.','GbpLocalPostAttempt'),400:errorResponse('No matching saved attempt.'),403:errorResponse('Not authorized.')}},
  { method: 'post', path: '/api/v1/projects/{name}/gbp/local-posts', summary: 'Create one already-approved STANDARD article post; replay never sends again', tags: ['gbp'], parameters: [nameParameter], requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/GbpLocalPostCreate' } } } }, responses: { 200: jsonResponse('Durable attempt state; accepted is not independent verification.', 'GbpLocalPostAttempt'), 400: errorResponse('Invalid or conflicting attempt.'), 403: errorResponse('GBP write not authorized or target unavailable.') } },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gbp/accounts',
    summary: 'List Google Business Profile accounts the connected user can access',
    tags: ['gbp'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Accounts the OAuth user manages or owns.', 'GbpAccountListResponse'),
      400: errorResponse('No GBP connection or scope/API problem.'),
      403: errorResponse('The Google connection was rejected; reconnect Google Business Profile.'),
      404: errorResponse('Project not found.'),
      429: errorResponse('Google has not approved the Business Profile API access form for this Google Cloud project yet (a quota of 0 requests a minute).'),
      502: errorResponse('Google rate-limited the request after retries (error.details.reason is provider-rate-limited), or the Business Profile API is not enabled.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gbp/locations',
    summary: 'List Google Business Profile locations + selection state',
    tags: ['gbp'],
    parameters: [
      nameParameter,
      { in: 'query', name: 'selected', required: false, description: 'Filter to selected=true or selected=false', schema: { type: 'string', enum: ['true', 'false'] } },
    ],
    responses: {
      200: jsonResponse('List of locations returned.', 'GbpLocationListResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/gbp/locations/{locationName}/selection',
    summary: 'Toggle a Google Business Profile location\'s sync selection',
    tags: ['gbp'],
    parameters: [
      nameParameter,
      { in: 'path', name: 'locationName', required: true, schema: stringSchema, description: 'URL-encoded "locations/{n}" resource name' },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['selected'],
            properties: { selected: booleanSchema },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Updated location returned.', 'GbpLocationDto'),
      400: errorResponse('Invalid selection request.'),
      404: errorResponse('Project or location not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/gbp/connection',
    summary: 'Disconnect Google Business Profile and clear synced data for the affected projects',
    tags: ['gbp'],
    parameters: [nameParameter, confirmSharedGbpParameter],
    responses: {
      204: { description: 'Disconnected.' },
      400: errorResponse('The connection belongs to another project or shared Business Profile deletion needs confirmation.'),
      403: errorResponse('Removing a connection that another project uses, or that a deleted or moved project left, requires an instance administrator.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/gbp/sync',
    summary: 'Trigger a Google Business Profile performance sync (daily metrics + monthly keywords)',
    tags: ['gbp'],
    parameters: [nameParameter],
    requestBody: {
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              locationNames: stringArraySchema,
              daysOfMetrics: integerSchema,
              monthsOfKeywords: integerSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Sync run queued.', 'GbpSyncResponse'),
      400: errorResponse('Invalid sync request or no GBP connection.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gbp/metrics',
    summary: 'List stored Google Business Profile daily performance metrics',
    tags: ['gbp'],
    parameters: [
      nameParameter,
      { in: 'query', name: 'locationName', required: false, description: 'Filter to one location resource name', schema: stringSchema },
      { in: 'query', name: 'metric', required: false, description: 'Filter to one DailyMetric', schema: stringSchema },
      { in: 'query', name: 'days', required: false, description: 'Span in days ending at the newest stored day. Default 30, maximum 3660.', schema: integerSchema },
    ],
    responses: {
      200: jsonResponse('Daily metrics returned.', 'GbpDailyMetricListResponse'),
      400: errorResponse('Invalid days.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gbp/keywords',
    summary: 'List stored Google Business Profile monthly keyword impressions',
    tags: ['gbp'],
    parameters: [
      nameParameter,
      { in: 'query', name: 'locationName', required: false, description: 'Filter to one location resource name', schema: stringSchema },
      { in: 'query', name: 'month', required: false, description: 'Filter to one YYYY-MM month', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Keyword impressions returned.', 'GbpKeywordImpressionListResponse'),
      400: errorResponse('Invalid calendar month.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gbp/place-actions',
    summary: 'List stored Google Business Profile place action links (booking CTAs)',
    tags: ['gbp'],
    parameters: [
      nameParameter,
      { in: 'query', name: 'locationName', required: false, description: 'Filter to one location resource name', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Place actions returned.', 'GbpPlaceActionListResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gbp/lodging',
    summary: 'List latest Google Business Profile lodging snapshots per location',
    tags: ['gbp'],
    parameters: [
      nameParameter,
      { in: 'query', name: 'locationName', required: false, description: 'Filter to one location resource name', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Lodging snapshots returned.', 'GbpLodgingListResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gbp/attributes',
    summary: 'List latest Google Business Profile owner-set attribute snapshots per location',
    tags: ['gbp'],
    parameters: [
      nameParameter,
      { in: 'query', name: 'locationName', required: false, description: 'Filter to one location resource name', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Attribute snapshots returned.', 'GbpAttributesListResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gbp/places',
    summary: 'List latest Google Places rendered-listing snapshots per location',
    tags: ['gbp'],
    parameters: [
      nameParameter,
      { in: 'query', name: 'locationName', required: false, description: 'Filter to one location resource name', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Place Details snapshots returned.', 'GbpPlaceDetailsListResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gbp/reviews',
    summary: 'List stored Google Business Profile reviews and each location\'s review access and rating',
    tags: ['gbp'],
    parameters: [
      nameParameter,
      { in: 'query', name: 'locationName', required: false, description: 'Filter to one location resource name', schema: stringSchema },
      { in: 'query', name: 'negative', required: false, description: 'Only reviews at or below the project negative-review threshold (negativeReviewMaxStars, 3 stars by default), the one the review.negative webhook uses', schema: booleanSchema },
      { in: 'query', name: 'limit', required: false, description: 'Max reviews, newest first. Default 50, maximum 500.', schema: integerSchema },
    ],
    responses: {
      200: jsonResponse('Reviews returned.', 'GbpReviewListResponse'),
      400: errorResponse('Invalid negative or limit.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/gbp/summary',
    summary: 'Composite Google Business Profile local-AEO summary (all derived metrics). Performance covers the 30 days up to the newest stored day',
    tags: ['gbp'],
    parameters: [
      nameParameter,
      { in: 'query', name: 'locationName', required: false, description: 'Scope to one location (omit = aggregate across selected)', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Summary returned.', 'GbpSummaryDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/connect',
    summary: 'Connect an OpenAI ad account (ChatGPT ads) with an Ads Manager SDK key',
    tags: ['ads'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['apiKey'],
            properties: {
              apiKey: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Connected; key validated against the upstream ad account.', 'AdsConnectionStatusDto'),
      400: errorResponse('Missing/invalid key or credential storage unavailable.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/ads/connection',
    summary: 'Disconnect the OpenAI ad account (removes the stored credential)',
    tags: ['ads'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Disconnected (idempotent).', 'AdsDisconnectResponse'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ads/status',
    summary: 'OpenAI ads connection status and last sync time',
    tags: ['ads'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Connection status.', 'AdsConnectionStatusDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ads/account',
    summary: 'Read the connected OpenAI ad account and live review state',
    description:
      'Calls the OpenAI Ads API right now with the stored connection. Because it spends on the operator\'s ad account rather than returning stored data, it requires a credential granted ads authority (the wildcard key, or one of ads.write / ads.approve / ads.activate) and is refused to a view-only account. A read-only or unrelated-scope key is refused.',
    tags: ['ads'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Live ad-account metadata and review state.', 'AdsAccountDto'),
      400: errorResponse('Ads connection or live reader unavailable.'),
      403: errorResponse('The credential was not granted OpenAI Ads paid reads.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('OpenAI Ads API read failed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ads/geo/search',
    summary: 'Search OpenAI Ads targetable geographic locations',
    description:
      'Searches the provider geo catalog live. Because it spends on the operator\'s ad account rather than returning stored data, it requires a credential granted ads authority (the wildcard key, or one of ads.write / ads.approve / ads.activate) and is refused to a view-only account. A read-only or unrelated-scope key is refused.',
    tags: ['ads'],
    parameters: [
      nameParameter,
      { in: 'query', name: 'q', required: true, description: 'Location name or code.', schema: { type: 'string', minLength: 1, maxLength: 200 } },
      { in: 'query', name: 'limit', required: false, description: 'Maximum results.', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
    ],
    responses: {
      200: jsonResponse('Targetable geographic locations.', 'AdsGeoSearchResponse'),
      400: errorResponse('Invalid query or ads connection unavailable.'),
      403: errorResponse('The credential was not granted OpenAI Ads paid reads.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('OpenAI Ads API read failed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ads/conversions/pixels',
    summary: 'List OpenAI Ads conversion pixels',
    description:
      'Lists conversion pixels live from the provider, auto-paginating up to 100 pages. Because it spends on the operator\'s ad account rather than returning stored data, it requires a credential granted ads authority (the wildcard key, or one of ads.write / ads.approve / ads.activate) and is refused to a view-only account. A read-only or unrelated-scope key is refused.',
    tags: ['ads'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Conversion pixels.', 'AdsConversionPixelListResponse'),
      400: errorResponse('Ads connection or live reader unavailable.'),
      403: errorResponse('The credential was not granted OpenAI Ads paid reads.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('OpenAI Ads API read failed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ads/conversions/event-settings',
    summary: 'List OpenAI Ads conversion event settings',
    description:
      'Lists conversion event settings live from the provider, auto-paginating up to 100 pages. Because it spends on the operator\'s ad account rather than returning stored data, it requires a credential granted ads authority (the wildcard key, or one of ads.write / ads.approve / ads.activate) and is refused to a view-only account. A read-only or unrelated-scope key is refused.',
    tags: ['ads'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Conversion event settings.', 'AdsConversionEventSettingListResponse'),
      400: errorResponse('Ads connection or live reader unavailable.'),
      403: errorResponse('The credential was not granted OpenAI Ads paid reads.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('OpenAI Ads API read failed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ads/operations',
    summary: 'List unresolved OpenAI Ads mutation receipts',
    description:
      'Lists bounded pending, unknown, or actively reconciling receipts for operator recovery in stable creation order. The state filter is a comma-separated set and defaults to every unresolved state. Pass nextCursor back unchanged to advance beyond permanently unresolved rows. A cursor is bound to its project and state filter. This read never retries the original mutation.',
    tags: ['ads'],
    parameters: [
      nameParameter,
      {
        name: 'state',
        in: 'query',
        description: 'Comma-separated unresolved states.',
        schema: {
          type: 'string',
          default: [
            AdsOperationStates.pending,
            AdsOperationStates.unknown,
            AdsOperationStates.reconciling,
          ].join(','),
        },
      },
      {
        name: 'limit',
        in: 'query',
        description: 'Maximum receipts to return.',
        schema: { type: 'integer', minimum: 1, maximum: 200, default: 100 },
      },
      {
        name: 'cursor',
        in: 'query',
        description: 'Opaque keyset cursor returned as nextCursor by the previous page.',
        schema: { type: 'string', minLength: 1, maxLength: 1000 },
      },
    ],
    responses: {
      200: jsonResponse('Unresolved operation receipts.', 'AdsUnresolvedOperationListResponse'),
      400: errorResponse('Invalid unresolved-state filter.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ads/operations/{operationKey}',
    summary: 'Read a durable OpenAI Ads mutation receipt by operation key',
    tags: ['ads'],
    parameters: [
      nameParameter,
      { name: 'operationKey', in: 'path', required: true, description: 'Caller-supplied idempotency key.', schema: adsOperationKeySchema },
    ],
    responses: {
      200: jsonResponse('Operation receipt.', 'AdsOperationResponse'),
      404: errorResponse('Project or operation not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/operations/{operationKey}/reconcile',
    summary: 'Reconcile an unresolved OpenAI Ads mutation receipt',
    description:
      'Verifies a checkpointed provider entity against the receipt-bound ad account without retrying the mutation. A fresh pending receipt is rejected for the configured minimum idle window because the original mutation may still be in flight. Automatic inspections use bounded exponential backoff and every inspection path is quarantined after the configured attempt cap. An uncheckpointed create remains unresolved because mutable-field matching cannot prove provenance; if another lease already owns reconciliation, the canonical reconciling receipt is returned with resolved=false. Campaign-tree activation receipts are rejected here and must use resume-activation so their approval grant, exact executor, and ordered step ledger remain authoritative.',
    tags: ['ads'],
    parameters: [
      nameParameter,
      {
        name: 'operationKey',
        in: 'path',
        required: true,
        description: 'Caller-supplied idempotency key.',
        schema: adsOperationKeySchema,
      },
    ],
    responses: {
      200: jsonResponse('Reconciliation result and updated receipt.', 'AdsOperationReconcileResponse'),
      400: errorResponse('Receipt is not reconcilable.'),
      409: errorResponse('The original mutation may still be in flight.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project or operation not found.'),
      502: errorResponse('OpenAI Ads state verification failed.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/operations/{operationKey}/resume-activation',
    summary: 'Resume recovery for an approval-bound OpenAI Ads activation',
    description:
      'Bodyless recovery surface for an existing campaign_tree_activate receipt. Requires ads.activate on the exact executor key already bound to the approval grant. Canonry resumes from the durable ordered step ledger and current provider state; it cannot select a different grant, manifest, campaign, account, or operation, and it never blindly resends an ambiguous activation mutation.',
    tags: ['ads'],
    parameters: [
      nameParameter,
      {
        name: 'operationKey',
        in: 'path',
        required: true,
        description: 'Operation key of the existing campaign-tree activation receipt.',
        schema: adsOperationKeySchema,
      },
    ],
    responses: {
      200: jsonResponse('Canonical activation grant, receipt, and ordered step ledger.', 'AdsActivateTreeResponse'),
      400: errorResponse('A request body was supplied or activation recovery is not configured.'),
      403: errorResponse('The key lacks ads.activate or is not the grant-bound executor.'),
      404: errorResponse('Project, activation operation, or bound grant not found.'),
      409: errorResponse('The grant expired, its account/manifest binding changed, or its receipt conflicts.'),
      500: errorResponse('The activation receipt and approval grant binding is invalid.'),
      502: errorResponse('Activation or rollback recovery failed closed.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/activation-grants',
    summary: 'Approve one exact paused OpenAI Ads campaign tree for activation',
    description:
      'Human-only approval surface. The authenticated ads.approve key is recorded as approver and must differ from the named executor key. Canonry verifies account eligibility, exact parent-child membership, paused state, upstream timestamps, and ad review approval before issuing a short-lived single-use grant. New grants are refused when the manifest exceeds the deployment\'s operational entity cap (default 100, tunable via CANONRY_ADS_ACTIVATION_MAX_ENTITIES to a whole number between 1 and the structural ceiling of 1000; a set-but-invalid value fails closed and refuses new grants until fixed).',
    tags: ['ads'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            additionalProperties: false,
            required: ['manifest', 'executorApiKeyId', 'expiresAt'],
            properties: {
              manifest: adsActivationManifestSchema,
              executorApiKeyId: adsEntityIdSchema,
              expiresAt: { type: 'string', format: 'date-time' },
              versionPolicy: {
                type: 'string',
                enum: ['exact', 'refresh_semantically_unchanged'],
                default: 'exact',
                description:
                  'Exact rejects any provider version drift. refresh_semantically_unchanged rebinds versions only when the live paused tree still matches its durable create receipts field-for-field.',
              },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Approval grant created.', 'AdsActivationGrantResponse'),
      400: errorResponse('Invalid, stale, ineligible, or non-paused campaign tree.'),
      403: errorResponse('The key lacks ads.approve.'),
      404: errorResponse('Project or executor API key not found.'),
      502: errorResponse('OpenAI Ads preflight read failed.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/activation-grants/{grantId}/revoke',
    summary: 'Revoke or cancel an OpenAI Ads activation grant',
    description: 'Human-only kill switch. Before execution, the grant becomes revoked. After execution starts, or while an activation outcome is unknown, revocationRequestedAt is recorded atomically. Subsequent activation steps are blocked, and the recovery worker rolls back confirmed active entities. Unknown outcomes remain explicitly unknown unless revocation was requested, the provider settlement window elapsed, and the watchdog can enumerate the complete provider tree and verify every entity paused. A provider request already authorized or in flight may still settle before containment. Verified rollback leaves the single-use grant consumed and the operation failed.',
    tags: ['ads'],
    parameters: [
      nameParameter,
      { name: 'grantId', in: 'path', required: true, description: 'Activation grant ID.', schema: adsEntityIdSchema },
    ],
    responses: {
      200: jsonResponse('Grant revoked, cancellation requested, or prior cancellation replayed.', 'AdsActivationGrantResponse'),
      400: errorResponse('A completed grant cannot accept a new cancellation request.'),
      403: errorResponse('The key lacks ads.approve.'),
      404: errorResponse('Project or activation grant not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/campaigns/{id}/activate-tree',
    summary: 'Execute a grant-bound OpenAI Ads campaign-tree activation',
    description:
      'Requires ads.activate and a nonexpired single-use grant bound to the exact executor key, project, advertiser account, manifest hash, campaign, entity IDs, and upstream timestamps. Canonry activates ads first, then ad groups, then the campaign; every step is durably checkpointed and verified. Failure rolls back the campaign before children and ambiguous outcomes fail closed as unknown. New executions are refused when the manifest exceeds the deployment\'s operational entity cap (default 100, tunable via CANONRY_ADS_ACTIVATION_MAX_ENTITIES to a whole number between 1 and the structural ceiling of 1000; a set-but-invalid value fails closed and refuses new executions until fixed); stored receipts replay and reconcile regardless.',
    tags: ['ads'],
    parameters: [
      nameParameter,
      { name: 'id', in: 'path', required: true, description: 'Approved campaign ID.', schema: adsEntityIdSchema },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            additionalProperties: false,
            required: ['operationKey', 'grantId', 'manifestHash'],
            properties: {
              operationKey: adsOperationKeySchema,
              grantId: adsEntityIdSchema,
              manifestHash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Canonical activation grant, receipt, and ordered step ledger.', 'AdsActivateTreeResponse'),
      400: errorResponse('Malformed request or campaign path mismatch.'),
      403: errorResponse('The key lacks ads.activate or is not the grant-bound executor.'),
      404: errorResponse('Project, campaign, or activation grant not found.'),
      409: errorResponse('Grant expired, account/manifest/entity state changed, operation key conflicted, or the grant was already used.'),
      502: errorResponse('Activation or rollback outcome failed closed.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/files',
    summary: 'Upload an OpenAI Ads image from a public HTTPS URL',
    tags: ['ads'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: {
        type: 'object',
        required: ['operationKey', 'imageUrl'],
        properties: { operationKey: adsOperationKeySchema, imageUrl: { type: 'string', format: 'uri' } },
      } } },
    },
    responses: {
      200: jsonResponse('Upload receipt.', 'AdsOperationResponse'),
      400: errorResponse('Invalid request or ads connection unavailable.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Operation key was already used for a different request.'),
      502: errorResponse('Upstream outcome failed or is unknown.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/campaigns',
    summary: 'Create a paused OpenAI Ads campaign',
    description: 'The server always creates the campaign paused. biddingType is what the account is billed for and is immutable after creation; conversionEventSettingIds is the independent, optional optimization target, so click bidding may carry none. Omit both bidding fields for legacy impressions mode. Status is not accepted from the caller.',
    tags: ['ads'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: {
        type: 'object',
        required: ['operationKey', 'name', 'lifetimeSpendLimitMicros', 'locationIds'],
        properties: {
          operationKey: adsOperationKeySchema,
          name: { type: 'string', minLength: 3, maxLength: 1000 },
          description: stringSchema,
          startTime: integerSchema,
          endTime: integerSchema,
          lifetimeSpendLimitMicros: { type: 'integer', minimum: 1000000 },
          locationIds: { type: 'array', minItems: 1, maxItems: 100, items: stringSchema },
          biddingType: { type: 'string', enum: Object.values(AdsCampaignBiddingTypes) },
          conversionEventSettingIds: {
            type: 'array',
            uniqueItems: true,
            items: stringSchema,
            description: 'Optional conversion events to optimize delivery toward. Independent of biddingType: a clicks campaign may omit these.',
          },
          landingPageQueryStringTemplate: { type: 'string', minLength: 1, maxLength: 1000, description: 'Tracking parameters appended to click URLs under this entity, as a bare query string (utm_source=chatgpt&utm_medium=cpc). Supports the {campaign_id}, {ad_group_id}, {ad_id}, {ad_account_id} and {oppref} macros. Levels combine; on a duplicate key the destination URL wins, then ad, ad group, campaign.' },
        },
      } } },
    },
    responses: {
      200: jsonResponse('Paused campaign creation receipt.', 'AdsOperationResponse'),
      400: errorResponse('Invalid request or ads connection unavailable.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Operation key was already used for a different request.'),
      502: errorResponse('Upstream outcome failed or is unknown.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/ad-groups',
    summary: 'Create a paused OpenAI Ads ad group',
    description: 'The server always creates the ad group paused and verifies its billing event against the live parent campaign before mutation. Omit billingEventType for legacy impression billing.',
    tags: ['ads'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: {
        type: 'object',
        required: ['operationKey', 'campaignId', 'name', 'contextHints', 'maxBidMicros'],
        properties: {
          operationKey: adsOperationKeySchema,
          campaignId: stringSchema,
          name: { type: 'string', minLength: 3, maxLength: 1000 },
          description: stringSchema,
          contextHints: { type: 'array', minItems: 1, maxItems: 100, items: stringSchema },
          maxBidMicros: { type: 'integer', minimum: 1, maximum: 100000000 },
          billingEventType: { type: 'string', enum: Object.values(AdsAdGroupBillingEventTypes) },
          landingPageQueryStringTemplate: { type: 'string', minLength: 1, maxLength: 1000, description: 'Tracking parameters appended to click URLs under this entity, as a bare query string (utm_source=chatgpt&utm_medium=cpc). Supports the {campaign_id}, {ad_group_id}, {ad_id}, {ad_account_id} and {oppref} macros. Levels combine; on a duplicate key the destination URL wins, then ad, ad group, campaign.' },
        },
      } } },
    },
    responses: {
      200: jsonResponse('Paused ad-group creation receipt.', 'AdsOperationResponse'),
      400: errorResponse('Invalid request or ads connection unavailable.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Operation key was already used for a different request.'),
      502: errorResponse('Upstream outcome failed or is unknown.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/ads',
    summary: 'Create a paused OpenAI Ads chat-card ad',
    description: 'The server always creates the ad paused and fixes creative.type to chat_card.',
    tags: ['ads'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: {
        type: 'object',
        required: ['operationKey', 'adGroupId', 'name', 'creative'],
        properties: {
          operationKey: adsOperationKeySchema,
          adGroupId: stringSchema,
          name: { type: 'string', minLength: 3, maxLength: 1000 },
          creative: adsCreativeRequestSchema,
          landingPageQueryStringTemplate: { type: 'string', minLength: 1, maxLength: 1000, description: 'Tracking parameters appended to click URLs under this entity, as a bare query string (utm_source=chatgpt&utm_medium=cpc). Supports the {campaign_id}, {ad_group_id}, {ad_id}, {ad_account_id} and {oppref} macros. Levels combine; on a duplicate key the destination URL wins, then ad, ad group, campaign.' },
        },
      } } },
    },
    responses: {
      200: jsonResponse('Paused ad creation receipt.', 'AdsOperationResponse'),
      400: errorResponse('Invalid request or ads connection unavailable.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Operation key was already used for a different request.'),
      502: errorResponse('Upstream outcome failed or is unknown.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/campaigns/{id}',
    summary: 'Update an OpenAI Ads campaign with optimistic concurrency',
    description: 'The campaign must already be paused. Pause and sync first, then pass the refreshed upstreamUpdatedAt. Activation remains human-only.',
    tags: ['ads'],
    parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Campaign ID.', schema: stringSchema }],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: {
        type: 'object',
        required: ['operationKey', 'expectedUpdatedAt'],
        properties: {
          operationKey: adsOperationKeySchema,
          expectedUpdatedAt: integerSchema,
          name: { type: 'string', minLength: 3, maxLength: 1000 },
          description: { type: 'string', nullable: true },
          startTime: { type: 'integer', nullable: true },
          endTime: { type: 'integer', nullable: true },
          lifetimeSpendLimitMicros: { type: 'integer', minimum: 1000000 },
          locationIds: { type: 'array', minItems: 1, maxItems: 100, items: stringSchema },
          landingPageQueryStringTemplate: { type: 'string', minLength: 1, maxLength: 1000, nullable: true, description: 'Tracking parameters appended to click URLs under this entity, as a bare query string. Null clears them.' },
        },
      } } },
    },
    responses: {
      200: jsonResponse('Campaign update receipt.', 'AdsOperationResponse'),
      400: errorResponse('Invalid request, active entity, or stale expectedUpdatedAt.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Operation key was already used for a different request.'),
      502: errorResponse('Upstream outcome failed or is unknown.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/ad-groups/{id}',
    summary: 'Update an OpenAI Ads ad group with optimistic concurrency',
    description: 'The ad group must already be paused. Pause and sync first, then pass the refreshed upstreamUpdatedAt. Activation remains human-only.',
    tags: ['ads'],
    parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Ad group ID.', schema: stringSchema }],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: {
        type: 'object',
        required: ['operationKey', 'expectedUpdatedAt'],
        properties: {
          operationKey: adsOperationKeySchema,
          expectedUpdatedAt: integerSchema,
          name: { type: 'string', minLength: 3, maxLength: 1000 },
          description: { type: 'string', nullable: true },
          contextHints: { type: 'array', minItems: 1, maxItems: 100, items: stringSchema },
          maxBidMicros: { type: 'integer', minimum: 1, maximum: 100000000 },
          landingPageQueryStringTemplate: { type: 'string', minLength: 1, maxLength: 1000, nullable: true, description: 'Tracking parameters appended to click URLs under this entity, as a bare query string. Null clears them.' },
        },
      } } },
    },
    responses: {
      200: jsonResponse('Ad-group update receipt.', 'AdsOperationResponse'),
      400: errorResponse('Invalid request, active entity, or stale expectedUpdatedAt.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Operation key was already used for a different request.'),
      502: errorResponse('Upstream outcome failed or is unknown.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/ads/{id}',
    summary: 'Update an OpenAI Ads chat-card ad with optimistic concurrency',
    description: 'The ad must already be paused. Pause and sync first, then pass the refreshed upstreamUpdatedAt. Activation remains human-only.',
    tags: ['ads'],
    parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Ad ID.', schema: stringSchema }],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: {
        type: 'object',
        required: ['operationKey', 'expectedUpdatedAt'],
        properties: {
          operationKey: adsOperationKeySchema,
          expectedUpdatedAt: integerSchema,
          name: { type: 'string', minLength: 3, maxLength: 1000 },
          creative: adsCreativeRequestSchema,
          landingPageQueryStringTemplate: { type: 'string', minLength: 1, maxLength: 1000, nullable: true, description: 'Tracking parameters appended to click URLs under this entity, as a bare query string. Null clears them.' },
        },
      } } },
    },
    responses: {
      200: jsonResponse('Ad update receipt.', 'AdsOperationResponse'),
      400: errorResponse('Invalid request, active entity, or stale expectedUpdatedAt.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Operation key was already used for a different request.'),
      502: errorResponse('Upstream outcome failed or is unknown.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/campaigns/{id}/pause',
    summary: 'Pause an OpenAI Ads campaign',
    tags: ['ads'],
    parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Campaign ID.', schema: stringSchema }],
    requestBody: { required: true, content: { 'application/json': { schema: {
      type: 'object', required: ['operationKey'], properties: { operationKey: adsOperationKeySchema },
    } } } },
    responses: {
      200: jsonResponse('Campaign pause receipt.', 'AdsOperationResponse'),
      400: errorResponse('Invalid request or ads connection unavailable.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Operation key was already used for a different request.'),
      502: errorResponse('Upstream outcome failed or is unknown.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/ad-groups/{id}/pause',
    summary: 'Pause an OpenAI Ads ad group',
    tags: ['ads'],
    parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Ad group ID.', schema: stringSchema }],
    requestBody: { required: true, content: { 'application/json': { schema: {
      type: 'object', required: ['operationKey'], properties: { operationKey: adsOperationKeySchema },
    } } } },
    responses: {
      200: jsonResponse('Ad-group pause receipt.', 'AdsOperationResponse'),
      400: errorResponse('Invalid request or ads connection unavailable.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Operation key was already used for a different request.'),
      502: errorResponse('Upstream outcome failed or is unknown.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/ads/{id}/pause',
    summary: 'Pause an OpenAI Ads ad',
    tags: ['ads'],
    parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Ad ID.', schema: stringSchema }],
    requestBody: { required: true, content: { 'application/json': { schema: {
      type: 'object', required: ['operationKey'], properties: { operationKey: adsOperationKeySchema },
    } } } },
    responses: {
      200: jsonResponse('Ad pause receipt.', 'AdsOperationResponse'),
      400: errorResponse('Invalid request or ads connection unavailable.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Operation key was already used for a different request.'),
      502: errorResponse('Upstream outcome failed or is unknown.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/campaigns/{id}/archive',
    summary: 'Archive an OpenAI Ads campaign (irreversible)',
    description: 'IRREVERSIBLE. The entity must already be paused, and expectedUpdatedAt must match the live upstream revision, so an active entity is refused and a stale version is refused. There is no remediation: an unconfirmed archived state leaves the receipt unknown for reconciliation. The upstream archive path and its archived status transition were verified live against a Canonry-owned test advertiser account on 2026-09-02. The provider list endpoints are eventually consistent and can still report a freshly archived entity as paused, so the archived state is confirmed by a direct single-entity read, never by a list.',
    tags: ['ads'],
    parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Campaign ID.', schema: stringSchema }],
    requestBody: { required: true, content: { 'application/json': { schema: {
      type: 'object',
      required: ['operationKey', 'expectedUpdatedAt'],
      properties: { operationKey: adsOperationKeySchema, expectedUpdatedAt: integerSchema },
    } } } },
    responses: {
      200: jsonResponse('Campaign archive receipt.', 'AdsOperationResponse'),
      400: errorResponse('Invalid request, active entity, stale expectedUpdatedAt, or ads connection unavailable.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Operation key was already used for a different request.'),
      502: errorResponse('Upstream outcome failed or is unknown.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/ad-groups/{id}/archive',
    summary: 'Archive an OpenAI Ads ad group (irreversible)',
    description: 'IRREVERSIBLE. The entity must already be paused, and expectedUpdatedAt must match the live upstream revision, so an active entity is refused and a stale version is refused. There is no remediation: an unconfirmed archived state leaves the receipt unknown for reconciliation. The upstream archive path and its archived status transition were verified live against a Canonry-owned test advertiser account on 2026-09-02. The provider list endpoints are eventually consistent and can still report a freshly archived entity as paused, so the archived state is confirmed by a direct single-entity read, never by a list.',
    tags: ['ads'],
    parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Ad group ID.', schema: stringSchema }],
    requestBody: { required: true, content: { 'application/json': { schema: {
      type: 'object',
      required: ['operationKey', 'expectedUpdatedAt'],
      properties: { operationKey: adsOperationKeySchema, expectedUpdatedAt: integerSchema },
    } } } },
    responses: {
      200: jsonResponse('Ad-group archive receipt.', 'AdsOperationResponse'),
      400: errorResponse('Invalid request, active entity, stale expectedUpdatedAt, or ads connection unavailable.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Operation key was already used for a different request.'),
      502: errorResponse('Upstream outcome failed or is unknown.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/ads/{id}/archive',
    summary: 'Archive an OpenAI Ads ad (irreversible)',
    description: 'IRREVERSIBLE. The entity must already be paused, and expectedUpdatedAt must match the live upstream revision, so an active entity is refused and a stale version is refused. There is no remediation: an unconfirmed archived state leaves the receipt unknown for reconciliation. The upstream archive path and its archived status transition were verified live against a Canonry-owned test advertiser account on 2026-09-02. The provider list endpoints are eventually consistent and can still report a freshly archived entity as paused, so the archived state is confirmed by a direct single-entity read, never by a list.',
    tags: ['ads'],
    parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Ad ID.', schema: stringSchema }],
    requestBody: { required: true, content: { 'application/json': { schema: {
      type: 'object',
      required: ['operationKey', 'expectedUpdatedAt'],
      properties: { operationKey: adsOperationKeySchema, expectedUpdatedAt: integerSchema },
    } } } },
    responses: {
      200: jsonResponse('Ad archive receipt.', 'AdsOperationResponse'),
      400: errorResponse('Invalid request, active entity, stale expectedUpdatedAt, or ads connection unavailable.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Operation key was already used for a different request.'),
      502: errorResponse('Upstream outcome failed or is unknown.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ads/sync',
    summary: 'Trigger an ads-sync run (entity snapshots + daily paid-performance rollups)',
    tags: ['ads'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Sync run queued.', 'AdsSyncResponse'),
      400: errorResponse('No ads connection for this project.'),
      403: errorResponse('The key lacks ads.write.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ads/campaigns',
    summary: 'Synced campaign snapshots with lifecycle timestamps, targeting, nested ad groups, and ads',
    tags: ['ads'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Campaign snapshots.', 'AdsCampaignListResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ads/insights',
    summary: 'Daily paid-performance rollups (spend in integer micros; ctr/cpc derived server-side)',
    tags: ['ads'],
    parameters: [
      nameParameter,
      { in: 'query', name: 'level', required: false, description: 'campaign | ad_group', schema: stringSchema },
      { in: 'query', name: 'entityId', required: false, description: 'Scope to one upstream entity id', schema: stringSchema },
      { in: 'query', name: 'from', required: false, description: 'Inclusive start date (YYYY-MM-DD)', schema: stringSchema },
      { in: 'query', name: 'to', required: false, description: 'Inclusive end date (YYYY-MM-DD)', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Daily rollup rows.', 'AdsInsightsResponse'),
      400: errorResponse('Invalid level filter.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ads/summary',
    summary: 'Composite paid-performance summary (campaign-level totals; all derived metrics)',
    tags: ['ads'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Summary returned.', 'AdsSummaryDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ads/delivery-diagnostics',
    summary: 'Stored ads snapshot provenance, configuration facts, and historical campaign activity',
    description: 'Read-only local evidence. It does not call OpenAI and never determines provider eligibility or serving.',
    tags: ['ads'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Stored diagnostics returned.', 'AdsDeliveryDiagnosticsDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ads/live-delivery',
    summary: 'Live provider read of ads status and metrics, with the local snapshot delta',
    description: 'Calls the OpenAI Ads API right now with the stored connection and returns the provider\'s current status and metrics unaggregated, alongside the corresponding local snapshot values and an explicit per-entity delta. Dates on both sides are the ad account\'s local calendar dates. The first day of the window is measured from 00:00 in the account timezone on both sides, so it is a whole day either way and a difference on it is real; the current local day is in progress on both sides, so a difference there is snapshot staleness. Read-only: it never creates, updates, pauses, or activates anything, and it never waits for a sync run. The window counts calendar days in the account timezone, not fixed 24-hour periods, so a daylight-saving transition cannot move the first day. The walk is bounded by per-level caps and a budget of 40 reader calls (see bounds). Admission has two rules: a project may have only one live read running at a time (a second request is refused for as long as the first is actually walking, which can exceed any interval), and consecutive reads are spaced by at least one minute. The interval is counted as soon as the provider is called, so a read that fails upstream still holds it; only a read rejected before the provider was called leaves the next one free. A reader call is not one HTTP request: each list or insight read auto-paginates up to 100 pages, so the worst-case upstream cost of a single request is about 4000 HTTP requests, reported as bounds.maxUpstreamHttpRequests.',
    tags: ['ads'],
    parameters: [
      nameParameter,
      {
        name: 'campaignId',
        in: 'query',
        description: 'Scope the walk to a single campaign.',
        schema: stringSchema,
      },
      {
        name: 'lookbackDays',
        in: 'query',
        description: 'Metrics window in calendar days of the ad account timezone (1-30, default 7).',
        schema: integerSchema,
      },
    ],
    responses: {
      200: jsonResponse('Live provider state and snapshot delta returned.', 'AdsLiveDeliveryDto'),
      400: errorResponse('Invalid query, or no ads connection for this project.'),
      403: errorResponse('The credential was not granted OpenAI Ads paid reads.'),
      404: errorResponse('Project not found.'),
      429: errorResponse('Another live read for this project is still running, or the minimum interval since the last provider read has not elapsed. error.details.reason says which.'),
      502: errorResponse('The OpenAI Ads API read failed.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/bing/connect',
    summary: 'Connect Bing Webmaster Tools',
    description: 'Supply an API key or, as an install administrator, use the Bing key saved in Settings. Returns the sites available for selection.',
    tags: ['bing'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/BingConnectRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Bing connection returned.', 'BingConnectResponseDto'),
      400: errorResponse('Invalid Bing connection request.'),
      403: errorResponse('Using the saved Bing key or authorizing a shared Bing connection requires an install administrator.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('The project changed during credential verification.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/bing/oauth/connect',
    summary: 'Start a sign-in to Bing Webmaster Tools',
    description: 'Returns the address where a person signs in to Bing. Bing then sends the browser to the callback, which saves the connection. Without your own OAuth client, the built-in read-only one signs in at an https address or http://localhost.',
    tags: ['bing'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Bing sign-in address returned.', 'BingOAuthStartResponse'),
      400: errorResponse('Signing in to Bing is not set up, or another project owns this connection.'),
      403: errorResponse('Authorizing a shared Bing connection requires an install administrator.'),
      404: errorResponse('Project not found.'),
      429: errorResponse('Too many pending OAuth starts.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/bing/disconnect',
    summary: 'Disconnect Bing Webmaster Tools',
    tags: ['bing'],
    parameters: [nameParameter],
    responses: {
      204: { description: 'Bing connection deleted.' },
      403: errorResponse('Removing a shared Bing connection requires an instance administrator.'),
      404: errorResponse('Project or connection not found.'),
      409: errorResponse('A Bing sync or inspection is in progress.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/status',
    summary: 'Get Bing connection status',
    tags: ['bing'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Bing status returned.', 'BingStatusDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/sites',
    summary: 'List Bing sites for the current connection',
    description: 'Lists sites across the Bing account. Requires install administrator authority.',
    tags: ['bing'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Bing sites returned.', 'BingSitesResponseDto'),
      400: errorResponse('Bing is not configured for this project.'),
      403: errorResponse('Listing account sites requires an install administrator.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/bing/set-site',
    summary: 'Set the active Bing site',
    description: 'Select a Bing site for the owning project. A project writer may select its exclusive canonical site with the exact scheme, host, port and path. Changing the site retires the previous site’s measurements.',
    tags: ['bing'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['siteUrl'],
            properties: {
              siteUrl: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Active Bing site updated.', 'BingSetSiteResponseDto'),
      403: errorResponse('The credential cannot change this connection or select this domain.'),
      400: errorResponse('Invalid Bing site request.'),
      404: errorResponse('Project or connection not found.'),
      409: errorResponse('A Bing sync or inspection is in progress.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/coverage',
    summary: 'Get Bing index coverage',
    tags: ['bing'],
    parameters: [nameParameter],
    responses: {
      // Was incorrectly mapped to `BingCoverageSnapshotDto` (the daily
      // history snapshot — 4 fields). The /coverage handler actually
      // returns the nested summary shape with indexed/notIndexed/unknown
      // arrays. `BingCoverageSummaryDto` is the right ref.
      200: jsonResponse('Bing coverage returned.', 'BingCoverageSummaryDto'),
      400: errorResponse('Bing is not configured for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/coverage/history',
    summary: 'Get Bing coverage history snapshots',
    tags: ['bing'],
    parameters: [nameParameter, limitQueryParameter],
    responses: {
      200: jsonArrayResponse('Bing coverage history returned.', 'BingCoverageSnapshotDto'),
      400: errorResponse('Bing is not configured for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/inspections',
    summary: 'List Bing URL inspections',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'url', in: 'query', description: 'Filter by URL.', schema: stringSchema }, limitQueryParameter],
    responses: {
      200: jsonArrayResponse('Bing inspections returned.', 'BingUrlInspectionDto'),
      400: errorResponse('Bing is not configured for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/bing/inspect-url',
    summary: 'Inspect a URL through Bing Webmaster Tools',
    tags: ['bing'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['url'],
            properties: {
              url: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Bing inspection result returned.', 'BingUrlInspectionDto'),
      400: errorResponse('Invalid inspection request.'),
      404: errorResponse('Project or connection not found.'),
      409: errorResponse('RUN_CANCELLED: the inspection was cancelled before Bing answered (details.reason cancelled, details.runId). Nothing was stored.'),
      502: errorResponse('Bing throttled the inspection or failed on its own side; it may pass on a retry.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/bing/inspect-sitemap',
    summary: 'Inspect every URL in a sitemap through Bing Webmaster Tools',
    tags: ['bing'],
    parameters: [nameParameter],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              sitemapUrl: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Sitemap inspection run queued.', 'RunDto'),
      400: errorResponse('Bing is not configured for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/bing/request-indexing',
    summary: 'Submit URLs to Bing for indexing',
    description: "Submits URLs to Bing Webmaster Tools. URLs past the site's remaining Bing allowance are returned as failed without being sent. Answers 200 when some URLs fail. A failed item carries `code`: VALIDATION_ERROR, NOT_FOUND or FORBIDDEN is the caller's to fix; PROVIDER_ERROR (rate limited, an upstream 5xx, or no answer) is worth retrying later. A Bing throttle, including Bing's 400 ThrottleHost answer, and spent allowance are PROVIDER_ERROR. Every item carries `sent`: false when the URL never reached Bing (held back past the allowance or during a throttle cooldown) or Bing throttled it, which it does before acting, so asking for that URL again cannot submit it twice; true on success, on a refusal, and on an upstream 5xx or no answer, which Bing may have acted on.",
    tags: ['bing'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              urls: stringArraySchema,
              allUnindexed: booleanSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Bing indexing request results returned.', 'BingIndexingRequestResponseDto'),
      400: errorResponse('Invalid indexing request.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/indexnow',
    summary: 'Get the project\'s IndexNow key status',
    description: 'Whether an IndexNow key is saved, where its key file is expected, and the last request sent to IndexNow. Never returns the key: it shows the first and last characters, and key file URLs show the key the same way. Reads stored state only; the key file is checked by a submission (dryRun included) and by the `indexnow.key-file` doctor check.',
    tags: ['indexnow'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('IndexNow status returned.', 'IndexNowStatusDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/indexnow',
    summary: 'Save the project\'s IndexNow key',
    description: 'Saves the key (8 to 128 letters, digits or dashes) in the server\'s config.yaml, replacing any earlier key. The site must serve the key as a plain text file at https://<host>/<key>.txt, or at keyLocation, which must be on one of the project\'s domains. Does not fetch the key file.',
    tags: ['indexnow'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/IndexNowKeySetRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('IndexNow key saved.', 'IndexNowStatusDto'),
      400: errorResponse('Invalid key or keyLocation, or no key storage on this deployment.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/indexnow',
    summary: 'Remove the project\'s IndexNow key',
    description: 'Removes the saved key. Recorded submissions stay.',
    tags: ['indexnow'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('IndexNow key removed, or there was none.', 'IndexNowKeyRemoveResponseDto'),
      400: errorResponse('No key storage on this deployment.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/indexnow/submissions',
    summary: 'List the requests sent to IndexNow',
    description: 'Recorded requests to IndexNow, newest first: when, for which host, the URLs, and IndexNow\'s HTTP status and outcome. Dry runs and submissions stopped by a failed key file are not recorded. limit defaults to 20, at most 200.',
    tags: ['indexnow'],
    parameters: [nameParameter, limitQueryParameter],
    responses: {
      200: jsonResponse('IndexNow submissions returned.', 'IndexNowSubmissionsResponseDto'),
      400: errorResponse('Invalid limit.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/indexnow/submit',
    summary: 'Submit new and changed pages to IndexNow',
    description: 'Tells the IndexNow search engines (Bing, Yandex, Naver, Seznam, Yep) about pages: the urls given, or the pages in a sitemap, optionally only those whose <lastmod> is on or after since. Only URLs on the project\'s domains are sent; others come back in rejected. For each host the key file is checked first, and nothing is sent for a host whose key file is missing or wrong. URLs go in requests of up to 10,000, each recorded with IndexNow\'s HTTP status: 200 accepted, 202 received with the key not yet checked, 400, 403 or 422 rejected, 429 rate limited. Answers 200 with the outcome per host whatever IndexNow said. dryRun checks the key file and lists the URLs without sending or recording anything. After reviewing the full list, repeat the sitemap selection with its approvalDigest to send. A changed selection requires another preview.',
    tags: ['indexnow'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/IndexNowSubmitRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('IndexNow submission results returned.', 'IndexNowSubmitResponseDto'),
      400: errorResponse('Invalid submission, missing or stale approval, no key saved, or the sitemap could not be read.'),
      413: errorResponse('Request body exceeds 8 MiB.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/performance',
    summary: 'Get stored Bing query rows, one per query per week (prefer /bing/queries for window totals)',
    tags: ['bing'],
    parameters: [nameParameter, limitQueryParameter],
    responses: {
      200: jsonArrayResponse('Bing performance returned.', 'BingKeywordStatsDto'),
      400: errorResponse('Bing is not configured for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/bing/sync',
    summary: 'Queue a full Bing data sync (search performance, crawl stats, sitemaps, site settings, keyword demand)',
    tags: ['bing'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Bing sync run queued.', 'RunDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/bing/sitemaps',
    summary: 'Ask Bing to read a sitemap (adds a new one, rereads a listed one)',
    description: 'Calls Bing `SubmitFeed` for the selected site. Bing lists a new sitemap once it has read it, so it shows in `/bing/sitemaps` and `/sitemaps` after the next `bing-sync`.',
    tags: ['bing'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { type: 'object', required: ['sitemapUrl'], properties: { sitemapUrl: stringSchema } } } },
    },
    responses: {
      200: jsonResponse('Bing accepted the sitemap.', 'BingSubmitSitemapResponseDto'),
      400: errorResponse('Invalid sitemap URL, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('Bing refused the sitemap, or is throttling this account (error.details.reason is provider-rate-limited).'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/sitemaps',
    summary: 'Compare the site\'s sitemaps with what Google and Bing list',
    description: 'Stored data only. `site.sitemaps` are the sitemap files the latest Agent Readiness audit scan read pages from. `google` and `bing` hold each engine\'s stored list (null when the engine is not connected or its list was never read) and `missing`: sitemaps the site declares, or someone submitted to the other engine, that this engine lacks. A file inside a missing index is left out; Google lists only sitemaps inside the connected property.',
    tags: ['sitemaps'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Sitemap coverage returned.', 'SitemapCoverageResponseDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/traffic',
    summary: 'Get stored daily Bing site clicks and impressions, with trend fits and a period comparison',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'startDate', in: 'query', description: 'First day (YYYY-MM-DD). Wins over days.', schema: stringSchema }, { name: 'endDate', in: 'query', description: 'Last day (YYYY-MM-DD).', schema: stringSchema }, { name: 'days', in: 'query', description: 'Span in days ending at endDate, or at the newest stored day (default 28).', schema: stringSchema }, { name: 'window', in: 'query', description: 'Window ending at endDate or the newest stored day: 7d, 30d, 90d or all. Not allowed with startDate or days.', schema: { type: 'string', enum: ['7d', '30d', '90d', 'all'] } }],
    responses: {
      200: jsonResponse('Stored Bing traffic returned.', 'BingTrafficResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/queries',
    summary: 'Get stored Bing query stats (weekly buckets summed over the window)',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'startDate', in: 'query', description: 'First day (YYYY-MM-DD). Wins over days.', schema: stringSchema }, { name: 'endDate', in: 'query', description: 'Last day (YYYY-MM-DD).', schema: stringSchema }, { name: 'days', in: 'query', description: 'Span in days ending at endDate, or at the newest stored day (default 28).', schema: stringSchema }, { name: 'window', in: 'query', description: 'Window ending at endDate or the newest stored day: 7d, 30d, 90d or all. Not allowed with startDate or days.', schema: { type: 'string', enum: ['7d', '30d', '90d', 'all'] } }, { name: 'query', in: 'query', description: 'Filter on the query: a substring, or the whole query with match=exact.', schema: stringSchema }, { name: 'match', in: 'query', description: 'contains (default) or exact.', schema: { type: 'string', enum: ['contains', 'exact'] } }, { name: 'groupBy', in: 'query', description: 'query (default) or week.', schema: stringSchema }, limitQueryParameter, offsetQueryParameter],
    responses: {
      200: jsonResponse('Stored Bing query stats returned.', 'BingQueryTotalsResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/pages',
    summary: 'Get stored Bing page stats (weekly buckets summed over the window)',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'startDate', in: 'query', description: 'First day (YYYY-MM-DD). Wins over days.', schema: stringSchema }, { name: 'endDate', in: 'query', description: 'Last day (YYYY-MM-DD).', schema: stringSchema }, { name: 'days', in: 'query', description: 'Span in days ending at endDate, or at the newest stored day (default 28).', schema: stringSchema }, { name: 'window', in: 'query', description: 'Window ending at endDate or the newest stored day: 7d, 30d, 90d or all. Not allowed with startDate or days.', schema: { type: 'string', enum: ['7d', '30d', '90d', 'all'] } }, { name: 'page', in: 'query', description: 'Filter on the page URL: a substring, or the whole URL with match=exact.', schema: stringSchema }, { name: 'match', in: 'query', description: 'contains (default) or exact.', schema: { type: 'string', enum: ['contains', 'exact'] } }, { name: 'groupBy', in: 'query', description: 'page (default) or week.', schema: stringSchema }, limitQueryParameter, offsetQueryParameter],
    responses: {
      200: jsonResponse('Stored Bing page stats returned.', 'BingPageTotalsResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/crawl-stats',
    summary: 'Get stored daily Bingbot crawl stats',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'startDate', in: 'query', description: 'First day (YYYY-MM-DD). Wins over days.', schema: stringSchema }, { name: 'endDate', in: 'query', description: 'Last day (YYYY-MM-DD).', schema: stringSchema }, { name: 'days', in: 'query', description: 'Span in days ending at endDate, or at the newest stored day (default 28).', schema: stringSchema }],
    responses: {
      200: jsonResponse('Stored Bing crawl stats returned.', 'BingCrawlStatsResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/sitemaps',
    summary: 'Get stored Bing sitemap status',
    tags: ['bing'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Stored Bing sitemaps returned.', 'BingSitemapsResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/site',
    summary: 'Get stored Bing site settings (quotas, crawl settings, blocks, parameters, geo-targeting, fetches, roles)',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'kind', in: 'query', description: 'One setting kind; all kinds when omitted.', schema: stringSchema }],
    responses: {
      200: jsonResponse('Stored Bing site settings returned.', 'BingSiteResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/keyword-demand',
    summary: 'Get stored weekly Bing search volume for the tracked queries',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'query', in: 'query', description: 'A tracked query whose weekly history to include.', schema: stringSchema }],
    responses: {
      200: jsonResponse('Stored Bing keyword demand returned.', 'BingKeywordDemandResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/query-pages',
    summary: 'Read live from Bing: the pages that showed for one query',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'query', in: 'query', description: 'The search query.', schema: stringSchema }],
    responses: {
      200: jsonResponse('Pages for the query returned.', 'BingQueryPagesResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('Bing refused or failed the read, or is throttling this account (error.details.reason is provider-rate-limited).'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/page-queries',
    summary: 'Read live from Bing: the queries one page showed for',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'page', in: 'query', description: 'The page URL.', schema: stringSchema }],
    responses: {
      200: jsonResponse('Queries for the page returned.', 'BingPageQueriesResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('Bing refused or failed the read, or is throttling this account (error.details.reason is provider-rate-limited).'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/query-history',
    summary: 'Read live from Bing: one query per day, or per week on one page',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'query', in: 'query', description: 'The search query.', schema: stringSchema }, { name: 'page', in: 'query', description: 'Optional page URL; switches to weekly rows with position.', schema: stringSchema }],
    responses: {
      200: jsonResponse('Query history returned.', 'BingQueryHistoryResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('Bing refused or failed the read, or is throttling this account (error.details.reason is provider-rate-limited).'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/url-traffic',
    summary: 'Read live from Bing: clicks and impressions for a URL, optionally its children',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'url', in: 'query', description: 'The URL.', schema: stringSchema }, { name: 'children', in: 'query', description: 'true to include the URLs under it.', schema: stringSchema }, { name: 'page', in: 'query', description: '0-indexed page of children.', schema: stringSchema }],
    responses: {
      200: jsonResponse('URL traffic returned.', 'BingUrlTrafficResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('Bing refused or failed the read, or is throttling this account (error.details.reason is provider-rate-limited).'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/url-children',
    summary: 'Read live from Bing: index details for the URLs under a directory',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'url', in: 'query', description: 'The directory URL.', schema: stringSchema }, { name: 'page', in: 'query', description: '0-indexed page.', schema: stringSchema }],
    responses: {
      200: jsonResponse('Child URL details returned.', 'BingUrlChildrenResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('Bing refused or failed the read, or is throttling this account (error.details.reason is provider-rate-limited).'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/links',
    summary: 'Read live from Bing: pages with inbound links, or the links to one URL',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'url', in: 'query', description: 'Optional page URL; lists the external pages linking to it.', schema: stringSchema }, { name: 'page', in: 'query', description: '0-indexed page.', schema: stringSchema }],
    responses: {
      200: jsonResponse('Inbound links returned.', 'BingLinksResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('Bing refused or failed the read, or is throttling this account (error.details.reason is provider-rate-limited).'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/link-history',
    summary: 'Get stored links to the site, with when each appeared and was lost',
    description: 'Links from other sites as each Bing sync saw them (no call to Bing, no writes). Bing itself shows only today\'s list. A link that left the list has `lostAt`, the first read without it, and loses that again if it returns. A null `firstSeenAt` means the link was already there on the first read. Bing lists a sample and often none for smaller sites, so check the linking page before acting on a lost link. A null `syncedAt` means the list was never read, not that there are no links.',
    tags: ['bing'],
    parameters: [
      nameParameter,
      { name: 'status', in: 'query', description: 'live or lost. Omit for both.', schema: { type: 'string', enum: ['live', 'lost'] } },
      { name: 'since', in: 'query', description: 'Only links that appeared or were lost on or after this day (YYYY-MM-DD, UTC).', schema: stringSchema },
      { name: 'url', in: 'query', description: 'Only links to this page of the site.', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Rows.', schema: stringSchema },
      { name: 'offset', in: 'query', description: 'Zero-based row offset.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Stored links returned.', 'BingLinkHistoryDto'),
      400: errorResponse('Invalid status, since, limit or offset.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/fetched-urls',
    summary: 'Read live from Bing: Fetch as Bingbot history, or one result',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'url', in: 'query', description: 'Optional URL; returns what Bingbot received for it.', schema: stringSchema }],
    responses: {
      200: jsonResponse('Fetch as Bingbot results returned.', 'BingFetchedUrlsResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('Bing refused or failed the read, or is throttling this account (error.details.reason is provider-rate-limited).'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/bing/keywords',
    summary: 'Read live from Bing: search volume, weekly history and related keywords for any keyword',
    tags: ['bing'],
    parameters: [nameParameter, { name: 'keyword', in: 'query', description: 'The keyword to research.', schema: stringSchema }, { name: 'country', in: 'query', description: 'Market country (default: the project country).', schema: stringSchema }, { name: 'language', in: 'query', description: 'Market language tag such as en-US (default: from the project).', schema: stringSchema }, { name: 'startDate', in: 'query', description: 'Volume window start (YYYY-MM-DD).', schema: stringSchema }, { name: 'endDate', in: 'query', description: 'Volume window end (YYYY-MM-DD, default today).', schema: stringSchema }],
    responses: {
      200: jsonResponse('Keyword research returned.', 'BingKeywordResearchResponseDto'),
      400: errorResponse('Invalid request, or Bing is not connected or has no site selected for this project.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('Bing refused or failed the read, or is throttling this account (error.details.reason is provider-rate-limited).'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/webflow/connect',
    summary: 'Connect a Webflow site with a site token',
    description: 'Requires webflow.write or an unrestricted key. Checks Webflow site and collection read access before storing the credential.',
    tags: ['webflow'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/WebflowConnectRequest' } } },
    },
    responses: {
      200: jsonResponse('Webflow connection verified and stored.', 'WebflowStatusDto'),
      400: errorResponse('Invalid request or connection storage is unavailable.'),
      403: errorResponse('The caller lacks authority or the Webflow token lacks a required read scope.'),
      404: errorResponse('Project or Webflow site not found.'),
      409: errorResponse('The connection changed during verification.'),
      502: errorResponse('Webflow refused the credential, throttled, or failed the connection check.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/webflow/page-meta/preview',
    summary: 'Preview Webflow page metadata changes with a live read',
    tags: ['webflow'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/WebflowMetaRequest' } } },
    },
    responses: {
      200: jsonResponse('Per-page configured metadata and publication evidence.', 'WebflowMetaDto'),
      400: errorResponse('Invalid request or the project has no connection.'),
      403: errorResponse('The caller lacks access to this Webflow operation.'),
      409: errorResponse('The Webflow connection changed or a write is already active.'),
      502: errorResponse('The initial Webflow site read failed.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/webflow/page-meta',
    summary: 'Update Webflow page metadata and verify configured values',
    tags: ['webflow'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/WebflowMetaRequest' } } },
    },
    responses: {
      200: jsonResponse('Per-page configured metadata and publication evidence.', 'WebflowMetaDto'),
      400: errorResponse('Invalid request or the project has no connection.'),
      403: errorResponse('The caller lacks access to this Webflow operation.'),
      409: errorResponse('The Webflow connection changed or a write is already active.'),
      502: errorResponse('The initial Webflow site read failed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/status',
    summary: 'Read live Webflow connection status and SEO discovery metadata',
    description: 'Requires webflow.read-live, webflow.write, or an unrestricted key. Publication and domain metadata do not establish public delivery.',
    tags: ['webflow'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Webflow status and verified read capabilities returned.', 'WebflowStatusDto'),
      403: errorResponse('The caller lacks live read authority or the Webflow token lacks a required read scope.'),
      404: errorResponse('Project or Webflow site not found.'),
      409: errorResponse('The connection changed during verification.'),
      502: errorResponse('Webflow refused the credential, throttled, or failed the connection check.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/onboard',
    summary: 'Preview a Webflow blog collection mapping',
    description: 'Requires webflow.read-live, webflow.write, or an unrestricted key. Reads the selected CMS schema and estimates which Canonry fields would be added without changing Webflow or saving a mapping.',
    tags: ['webflow'],
    parameters: [
      nameParameter,
      { name: 'collection', in: 'query', description: 'Exact collection ID or slug within the connected site.', schema: stringSchema },
      { name: 'map', in: 'query', description: 'Repeated explicit Canonry field=Webflow field slug overrides.', style: 'form', explode: true, schema: { type: 'array', items: stringSchema } },
      { name: 'structuredData', in: 'query', description: 'Include an optional Canonry structured data field in the plan.', schema: { type: 'boolean' } },
    ],
    responses: {
      200: jsonResponse('Collection field inventory and plan with its readiness and mapping evidence.', 'WebflowOnboardDto'),
      400: errorResponse('Invalid options, incompatible field mapping, or no connected Webflow site.'),
      403: errorResponse('Live read authority is required.'),
      404: errorResponse('The project or selected collection was not found.'),
      409: errorResponse('The connected credential or project changed during the read.'),
      502: errorResponse('The Webflow read failed.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/webflow/onboard',
    summary: 'Apply a Webflow blog collection mapping',
    description: 'Requires webflow.write or an unrestricted key and an explicit apply: true. Refreshes the collection, verifies each permitted field addition, and saves the compatible mapping.',
    tags: ['webflow'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/WebflowOnboardApplyRequest' } } },
    },
    responses: {
      200: jsonResponse('The latest plan, including whether it was applied and which fields were actually created.', 'WebflowOnboardDto'),
      400: errorResponse('Invalid options, incompatible field mapping, or no connected Webflow site.'),
      403: errorResponse('The caller or the Webflow token lacks the authority required to apply the plan.'),
      404: errorResponse('The project or selected collection was not found.'),
      409: errorResponse('The connected credential, project, or collection changed during apply.'),
      502: errorResponse('The Webflow operation failed or reported an unknown write outcome.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/webflow/items/{itemId}/publish',
    summary: 'Publish one reviewed Webflow CMS item',
    description: 'Requires webflow.publish or an unrestricted key. Checks the staged revision, confirms the new live revision and checks the public URL separately.',
    tags: ['webflow'],
    parameters: [nameParameter, { name: 'itemId', in: 'path', required: true, description: 'Webflow CMS item ID.', schema: stringSchema }],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/WebflowPublishItemRequest' } } },
    },
    responses: {
      200: jsonResponse('The item release receipt and independent read-back observations.', 'WebflowPublishItemDto'),
      400: errorResponse('Invalid Webflow item selection or release options.'),
      403: errorResponse('The caller or Webflow site token lacks release authority.'),
      404: errorResponse('Project or mapped Webflow collection not found.'),
      409: errorResponse('The staged item, project, connection, or mapping changed, or the staged item is archived.'),
      502: errorResponse('The Webflow operation failed.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/webflow/items/{itemId}/unpublish',
    summary: 'Withdraw one live Webflow CMS item',
    description: 'Requires webflow.publish or an unrestricted key. Withdraws the selected live locale and verifies that the staged item remains available.',
    tags: ['webflow'],
    parameters: [nameParameter, { name: 'itemId', in: 'path', required: true, description: 'Webflow CMS item ID.', schema: stringSchema }],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/WebflowUnpublishItemRequest' } } },
    },
    responses: {
      200: jsonResponse('The item release receipt and independent read-back observations.', 'WebflowUnpublishItemDto'),
      400: errorResponse('Invalid Webflow item selection or release options.'),
      403: errorResponse('The caller or Webflow site token lacks release authority.'),
      404: errorResponse('Project or mapped Webflow collection not found.'),
      409: errorResponse('The staged item, project, connection, or mapping changed, or the staged item is archived.'),
      502: errorResponse('The Webflow operation failed.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/webflow/disconnect',
    summary: 'Remove the project’s Webflow site credential',
    description: 'Requires webflow.write or an unrestricted key.',
    tags: ['webflow'],
    parameters: [nameParameter],
    responses: {
      204: { description: 'The project has no Webflow connection.' },
      400: errorResponse('Connection storage is unavailable.'),
      403: errorResponse('The caller lacks write authority.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/pages',
    summary: 'List Webflow pages and their SEO metadata',
    tags: ['webflow'],
    parameters: [nameParameter, ...webflowQueryParameters(webflowPagesQuerySchema)],
    responses: {
      200: jsonResponse('Webflow data returned with coverage and provenance.', 'WebflowPagesDto'),
      400: errorResponse('Invalid selection or cursor, or Webflow is not connected.'),
      403: errorResponse('Live Webflow access is required.'),
      404: errorResponse('Project or Webflow resource not found.'),
      409: errorResponse('The connection or selected content changed during the read.'),
      502: errorResponse('Webflow refused, throttled, or failed the read.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/pages/{pageId}',
    summary: 'Read the ordered DOM and metadata for a Webflow page',
    tags: ['webflow'],
    parameters: [nameParameter, { name: 'pageId', in: 'path', required: true, description: 'Page ID or its inventory identity.', schema: stringSchema }, ...webflowQueryParameters(webflowPageDetailQuerySchema)],
    responses: {
      200: jsonResponse('Webflow data returned with coverage and provenance.', 'WebflowPageDetailDto'),
      400: errorResponse('Invalid selection or cursor, or Webflow is not connected.'),
      403: errorResponse('Live Webflow access is required.'),
      404: errorResponse('Project or Webflow resource not found.'),
      409: errorResponse('The connection or selected content changed during the read.'),
      502: errorResponse('Webflow refused, throttled, or failed the read.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/collections',
    summary: 'List Webflow collections with their field schemas',
    tags: ['webflow'],
    parameters: [nameParameter, ...webflowQueryParameters(webflowCollectionsQuerySchema)],
    responses: {
      200: jsonResponse('Webflow data returned with coverage and provenance.', 'WebflowCollectionsDto'),
      400: errorResponse('Invalid selection or cursor, or Webflow is not connected.'),
      403: errorResponse('Live Webflow access is required.'),
      404: errorResponse('Project or Webflow resource not found.'),
      409: errorResponse('The connection or selected content changed during the read.'),
      502: errorResponse('Webflow refused, throttled, or failed the read.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/items',
    summary: 'List staged or live Webflow CMS items',
    tags: ['webflow'],
    parameters: [nameParameter, ...webflowQueryParameters(webflowItemsQuerySchema)],
    responses: {
      200: jsonResponse('Webflow data returned with coverage and provenance.', 'WebflowItemsDto'),
      400: errorResponse('Invalid selection or cursor, or Webflow is not connected.'),
      403: errorResponse('Live Webflow access is required.'),
      404: errorResponse('Project or Webflow resource not found.'),
      409: errorResponse('The connection or selected content changed during the read.'),
      502: errorResponse('Webflow refused, throttled, or failed the read.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/items/{itemId}',
    summary: 'Read staged and live versions of a Webflow CMS item',
    tags: ['webflow'],
    parameters: [nameParameter, { name: 'itemId', in: 'path', required: true, description: 'Item ID or its inventory identity.', schema: stringSchema }, ...webflowQueryParameters(webflowItemDetailQuerySchema)],
    responses: {
      200: jsonResponse('Webflow data returned with coverage and provenance.', 'WebflowItemDetailDto'),
      400: errorResponse('Invalid selection or cursor, or Webflow is not connected.'),
      403: errorResponse('Live Webflow access is required.'),
      404: errorResponse('Project or Webflow resource not found.'),
      409: errorResponse('The connection or selected content changed during the read.'),
      502: errorResponse('Webflow refused, throttled, or failed the read.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/webflow/items',
    summary: 'Create or adopt a staged Webflow draft',
    tags: ['webflow'],
    parameters: [nameParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/WebflowCreateDraft' } } } },
    responses: {
      200: jsonResponse('Returns verified staged item evidence.', 'WebflowDraftReceipt'),
      400: errorResponse('Invalid request, missing mapping, or unsupported field content.'),
      403: errorResponse('The caller or Webflow token lacks the required authority.'),
      404: errorResponse('The project or Webflow item was not found.'),
      409: errorResponse('The staged revision, slug or reference conflicts with the current item.'),
      502: errorResponse('Webflow failed or the result could not be confirmed.'),
    },
  },
  {
    method: 'patch',
    path: '/api/v1/projects/{name}/webflow/items/{itemId}',
    summary: 'Update one staged Webflow item',
    tags: ['webflow'],
    parameters: [nameParameter, { name: 'itemId', in: 'path', required: true, description: 'Stable Webflow CMS item ID.', schema: stringSchema }],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/WebflowUpdateDraft' } } } },
    responses: {
      200: jsonResponse('Returns verified staged item evidence.', 'WebflowDraftReceipt'),
      400: errorResponse('Invalid request, missing mapping, or unsupported field content.'),
      403: errorResponse('The caller or Webflow token lacks the required authority.'),
      404: errorResponse('The project or Webflow item was not found.'),
      409: errorResponse('The staged revision, slug or reference conflicts with the current item.'),
      502: errorResponse('Webflow failed or the result could not be confirmed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/items/{itemId}/preview',
    summary: 'Preview one staged Webflow item',
    tags: ['webflow'],
    parameters: [nameParameter, { name: 'itemId', in: 'path', required: true, description: 'Stable Webflow CMS item ID.', schema: stringSchema }, ...webflowQueryParameters(webflowDraftPreviewQuerySchema)],
    responses: {
      200: jsonResponse('Returns verified staged item evidence.', 'WebflowDraftPreview'),
      400: errorResponse('Invalid request, missing mapping, or unsupported field content.'),
      403: errorResponse('The caller or Webflow token lacks the required authority.'),
      404: errorResponse('The project or Webflow item was not found.'),
      409: errorResponse('The staged revision, slug or reference conflicts with the current item.'),
      502: errorResponse('Webflow failed or the result could not be confirmed.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/webflow/assets/upload',
    summary: 'Upload and verify a bounded Webflow image asset',
    tags: ['webflow'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/WebflowUploadAssetRequest' } } },
    },
    responses: {
      200: jsonResponse('Verified public asset with its library alt, metadata, and content hash.', 'WebflowUploadedAsset'),
      400: errorResponse('Invalid image, filename, or upload options.'),
      403: errorResponse('The Canonry caller or Webflow site token lacks the required scope.'),
      409: errorResponse('The connection changed or an upload is already active.'),
      502: errorResponse('Webflow or storage failed, or downloaded bytes did not match.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/items/{itemId}/schema-check',
    summary: 'Compare CMS structured data with public JSON-LD',
    tags: ['webflow'],
    parameters: [nameParameter, { name: 'itemId', in: 'path', required: true, description: 'Stable Webflow CMS item ID.', schema: stringSchema }, ...webflowQueryParameters(webflowSchemaCheckQuerySchema)],
    responses: {
      200: jsonResponse('Staged, live and public schema observations with per-field differences.', 'WebflowSchemaCheckDto'),
      400: errorResponse('Invalid request, missing mapping, or unsupported field content.'),
      403: errorResponse('The caller or Webflow token lacks the required authority.'),
      404: errorResponse('The project or Webflow item was not found.'),
      409: errorResponse('The Webflow connection or mapping changed during this read.'),
      502: errorResponse('Webflow failed or the result could not be confirmed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/assets',
    summary: 'List Webflow assets and image metadata',
    tags: ['webflow'],
    parameters: [nameParameter, ...webflowQueryParameters(webflowAssetsQuerySchema)],
    responses: {
      200: jsonResponse('Webflow data returned with coverage and provenance.', 'WebflowAssetsDto'),
      400: errorResponse('Invalid selection or cursor, or Webflow is not connected.'),
      403: errorResponse('Live Webflow access is required.'),
      404: errorResponse('Project or Webflow resource not found.'),
      409: errorResponse('The connection or selected content changed during the read.'),
      502: errorResponse('Webflow refused, throttled, or failed the read.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/seo-page',
    summary: 'Compare one Webflow page with its live CMS, server HTML and stored crawl evidence',
    description: 'Supply a site URL or stable identity. Include public, metadata, content, links, images or schema to request a guarded public read. Source and crawl alone do not fetch public HTML.',
    tags: ['webflow'],
    parameters: [nameParameter, ...webflowQueryParameters(webflowSeoPageQuerySchema)],
    responses: {
      200: jsonResponse('Webflow page evidence with coverage and source attribution.', 'WebflowSeoPageDto'),
      400: errorResponse('Invalid selection or cursor, or Webflow is not connected.'),
      403: errorResponse('Live Webflow access is required.'),
      404: errorResponse('Project or Webflow resource not found.'),
      409: errorResponse('The connection or selected content changed during the read.'),
      502: errorResponse('Webflow refused, throttled, or failed the read.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/inventory',
    summary: 'Inventory Webflow URL candidates and resource summaries',
    tags: ['webflow'],
    parameters: [nameParameter, ...webflowQueryParameters(webflowInventoryQuerySchema)],
    responses: {
      200: jsonResponse('Webflow data returned with coverage and provenance.', 'WebflowInventoryDto'),
      400: errorResponse('Invalid selection or cursor, or Webflow is not connected.'),
      403: errorResponse('Live Webflow access is required.'),
      404: errorResponse('Project or Webflow resource not found.'),
      409: errorResponse('The connection or selected content changed during the read.'),
      502: errorResponse('Webflow refused, throttled, or failed the read.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/webflow/sync',
    summary: 'Collect one bounded batch of public Webflow snapshot evidence',
    description: 'Requires webflow.sync or an unrestricted key. Repeat with the returned resume cursor to continue the same snapshot.',
    tags: ['webflow'],
    parameters: [nameParameter],
    requestBody: { required: false, content: { 'application/json': { schema: { $ref: '#/components/schemas/WebflowSyncRequest' } } } },
    responses: {
      200: jsonResponse('Snapshot checkpoint returned.', 'WebflowSyncDto'),
      400: errorResponse('Invalid or expired cursor, invalid input or missing Webflow connection.'),
      403: errorResponse('The caller lacks snapshot collection authority or the site token lacks read access.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('A sync is active, paused until its retry time or the connection changed.'),
      502: errorResponse('Webflow refused the site token or failed a provider request.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/seo-context',
    summary: 'Read saved public Webflow evidence and pinned SEO observations',
    tags: ['webflow'],
    parameters: [nameParameter, ...webflowQueryParameters(webflowSeoContextQuerySchema)],
    responses: {
      200: jsonResponse('Stored Webflow context or a missing evidence result.', 'WebflowSeoContextDto'),
      400: errorResponse('Invalid dates, scope or cursor, or Webflow is not connected.'),
      404: errorResponse('Project or snapshot not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/webflow/changes',
    summary: 'Compare saved Webflow snapshots by stable resource identity',
    tags: ['webflow'],
    parameters: [nameParameter, ...webflowQueryParameters(webflowChangesQuerySchema)],
    responses: {
      200: jsonResponse('Stored Webflow changes and removal coverage.', 'WebflowChangesDto'),
      400: errorResponse('Invalid cursor or comparison, or Webflow is not connected.'),
      404: errorResponse('Project or comparable snapshot not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/wordpress/connect',
    summary: 'Connect WordPress REST access',
    tags: ['wordpress'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['url', 'username', 'appPassword'],
            properties: {
              url: stringSchema,
              stagingUrl: stringSchema,
              username: stringSchema,
              appPassword: stringSchema,
              defaultEnv: { type: 'string', enum: ['live', 'staging'] },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('WordPress connection status returned.', 'WordpressStatusDto'),
      400: errorResponse('Invalid WordPress connection request.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/wordpress/disconnect',
    summary: 'Disconnect WordPress',
    tags: ['wordpress'],
    parameters: [nameParameter],
    responses: {
      204: { description: 'WordPress connection deleted.' },
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/wordpress/status',
    summary: 'Get WordPress connection status',
    tags: ['wordpress'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('WordPress status returned.', 'WordpressStatusDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/wordpress/pages',
    summary: 'List WordPress pages',
    tags: ['wordpress'],
    parameters: [nameParameter, wordpressEnvQueryParameter],
    responses: {
      200: jsonResponse('WordPress pages returned.', 'WordpressPageListDto'),
      400: errorResponse('Invalid environment or missing connection.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/wordpress/page',
    summary: 'Get a WordPress page by slug',
    tags: ['wordpress'],
    parameters: [nameParameter, wordpressSlugQueryParameter, wordpressEnvQueryParameter],
    responses: {
      200: jsonResponse('WordPress page returned.', 'WordpressPageDetailDto'),
      400: errorResponse('Invalid slug or environment.'),
      404: errorResponse('Project, connection, or page not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/wordpress/posts',
    summary: 'List WordPress posts',
    description: 'Pass the returned nextCursor with the same environment and filters to continue.',
    tags: ['wordpress'],
    parameters: [
      nameParameter,
      wordpressEnvQueryParameter,
      {
        name: 'status',
        in: 'query',
        description: 'Filter by post status.',
        schema: { type: 'string', enum: wordpressPostStatusFilterSchema.options },
      },
      {
        name: 'reference',
        in: 'query',
        description: 'Filter by the exact caller reference.',
        schema: stringSchema,
      },
      {
        name: 'cursor',
        in: 'query',
        description: 'Opaque cursor returned by the preceding result.',
        schema: stringSchema,
      },
    ],
    responses: {
      200: jsonResponse('WordPress posts returned.', 'WordpressPostListDto'),
      400: errorResponse('Invalid filters, cursor, environment, or missing connection.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('WordPress read failed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/wordpress/posts/{id}',
    summary: 'Get a WordPress post by ID',
    tags: ['wordpress'],
    parameters: [nameParameter, wordpressPostIdParameter, wordpressEnvQueryParameter],
    responses: {
      200: jsonResponse('WordPress post returned.', 'WordpressPostDetailDto'),
      400: errorResponse('Invalid post ID, environment, or missing connection.'),
      404: errorResponse('Project or post not found.'),
      502: errorResponse('WordPress read failed.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/wordpress/posts',
    summary: 'Create a WordPress draft post',
    description: 'The selected WordPress site and caller reference identify a draft creation. ' +
      'If the reference already identifies a post, returns that post with adopted set to true and preserves its fields. ' +
      'Otherwise creates and verifies a new draft. Provide either reference or noReference (true).',
    tags: ['wordpress'],
    parameters: [nameParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/WordpressCreatePostRequest' } } } },
    responses: {
      200: jsonResponse('WordPress draft created or existing post adopted.', 'WordpressPostCreateDto'),
      400: errorResponse('Invalid draft request, missing connection, or caller reference meta unavailable.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('The requested slug is already taken or the caller reference is ambiguous.'),
      502: errorResponse('WordPress write or verification failed. For UNKNOWN_OUTCOME, inspect WordPress before attempting another write.'),
    },
  },
  {
    method: 'patch',
    path: '/api/v1/projects/{name}/wordpress/posts/{id}',
    summary: 'Update a WordPress post',
    description: 'The site must support guarded draft updates. Supply the expectedRevision from the reviewed post. Updates the supplied fields and verifies the result. ' +
      'The post keeps its status and caller reference.',
    tags: ['wordpress'],
    parameters: [nameParameter, wordpressPostIdParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/WordpressUpdatePostRequest' } } } },
    responses: {
      200: jsonResponse('WordPress post updated.', 'WordpressPostDetailDto'),
      400: errorResponse('Invalid post update, environment, or missing connection.'),
      404: errorResponse('Project or post not found.'),
      409: errorResponse('The post changed since it was read or the requested slug is already taken.'),
      502: errorResponse('WordPress write or verification failed. For UNKNOWN_OUTCOME, inspect WordPress before attempting another write.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/wordpress/media',
    summary: 'Upload an image to the WordPress media library',
    tags: ['wordpress'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['filename', 'mimeType', 'dataBase64'],
            properties: {
              env: { type: 'string', enum: ['live', 'staging'] },
              filename: stringSchema,
              mimeType: { type: 'string', enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
              dataBase64: stringSchema,
              title: stringSchema,
              altText: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('WordPress media uploaded.', 'WordpressMediaDto'),
      400: errorResponse('Invalid media upload request.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/wordpress/pages',
    summary: 'Create a WordPress page',
    tags: ['wordpress'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['title', 'slug', 'content'],
            properties: {
              title: stringSchema,
              slug: stringSchema,
              content: stringSchema,
              status: stringSchema,
              featuredMedia: { type: 'integer', minimum: 0 },
              env: { type: 'string', enum: ['live', 'staging'] },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('WordPress page created.', 'WordpressPageDetailDto'),
      400: errorResponse('Invalid page creation request.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/wordpress/page',
    summary: 'Update a WordPress page by slug',
    tags: ['wordpress'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['currentSlug'],
            properties: {
              currentSlug: stringSchema,
              title: stringSchema,
              slug: stringSchema,
              content: stringSchema,
              status: stringSchema,
              featuredMedia: { type: 'integer', minimum: 0 },
              env: { type: 'string', enum: ['live', 'staging'] },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('WordPress page updated.', 'WordpressPageDetailDto'),
      400: errorResponse('Invalid page update request.'),
      404: errorResponse('Project, connection, or page not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/wordpress/page/meta',
    summary: 'Update REST-exposed WordPress SEO meta',
    tags: ['wordpress'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['slug'],
            properties: {
              slug: stringSchema,
              title: stringSchema,
              description: stringSchema,
              noindex: booleanSchema,
              env: { type: 'string', enum: ['live', 'staging'] },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('WordPress SEO meta updated.', 'WordpressPageDetailDto'),
      400: errorResponse('SEO meta is unsupported or the request is invalid.'),
      404: errorResponse('Project, connection, or page not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/wordpress/pages/meta/bulk',
    summary: 'Bulk update SEO meta for multiple pages',
    tags: ['wordpress'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['entries'],
            properties: {
              entries: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['slug'],
                  properties: {
                    slug: stringSchema,
                    title: stringSchema,
                    description: stringSchema,
                    noindex: booleanSchema,
                  },
                },
              },
              env: { type: 'string', enum: ['live', 'staging'] },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Bulk SEO meta update results returned.', 'WordpressBulkMetaResultDto'),
      400: errorResponse('Invalid entries or environment.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/wordpress/schema',
    summary: 'Read rendered JSON-LD schema for a page',
    tags: ['wordpress'],
    parameters: [nameParameter, wordpressSlugQueryParameter, wordpressEnvQueryParameter],
    responses: {
      // Preserve the SDK's named block type inside the page envelope.
      200: rawJsonResponse('WordPress schema blocks returned.', {
        type: 'object',
        required: ['env', 'slug', 'blocks'],
        properties: {
          env: wordpressEnvQueryParameter.schema,
          slug: stringSchema,
          blocks: { type: 'array', items: { $ref: '#/components/schemas/WordpressSchemaBlockDto' } },
        },
      }),
      400: errorResponse('Invalid slug or environment.'),
      404: errorResponse('Project, connection, or page not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/wordpress/schema/manual',
    summary: 'Generate a manual schema update payload',
    tags: ['wordpress'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['slug', 'json'],
            properties: {
              slug: stringSchema,
              type: stringSchema,
              json: stringSchema,
              env: { type: 'string', enum: ['live', 'staging'] },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Manual schema instructions returned.', 'WordpressManualAssistDto'),
      400: errorResponse('Invalid schema request.'),
      404: errorResponse('Project, connection, or page not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/wordpress/schema/deploy',
    summary: 'Deploy JSON-LD schema to WordPress pages',
    description: "Answers 200 when some pages are not deployed. Every page that is not deployed carries `code`: FORBIDDEN when WordPress stripped the schema or refused the credentials, NOT_FOUND when the page does not exist, VALIDATION_ERROR for an unsupported schema type or another rejected write; PROVIDER_ERROR (rate limited, a WordPress 5xx, or no answer) is worth retrying later.",
    tags: ['wordpress'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['profile'],
            properties: {
              profile: {
                type: 'object',
                description: 'Business profile and per-slug schema mapping',
              },
              env: { type: 'string', enum: ['live', 'staging'] },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Schema deployment results returned.', 'WordpressSchemaDeployResultDto'),
      400: errorResponse('Invalid profile or environment.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/wordpress/schema/status',
    summary: 'Get JSON-LD schema status for all pages',
    tags: ['wordpress'],
    parameters: [nameParameter, wordpressEnvQueryParameter],
    responses: {
      200: jsonResponse('Schema status per page returned.', 'WordpressSchemaStatusResultDto'),
      400: errorResponse('Invalid environment.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/wordpress/llms-txt',
    summary: 'Read /llms.txt for a WordPress environment',
    tags: ['wordpress'],
    parameters: [nameParameter, wordpressEnvQueryParameter],
    responses: {
      200: jsonResponse('llms.txt returned.', 'WordpressLlmsTxtDto'),
      400: errorResponse('Invalid environment or missing connection.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/wordpress/llms-txt/manual',
    summary: 'Generate a manual llms.txt update payload',
    tags: ['wordpress'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['content'],
            properties: {
              content: stringSchema,
              env: { type: 'string', enum: ['live', 'staging'] },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Manual llms.txt instructions returned.', 'WordpressManualAssistDto'),
      400: errorResponse('Invalid llms.txt request.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/wordpress/audit',
    summary: 'Audit WordPress pages for SEO and content issues',
    tags: ['wordpress'],
    parameters: [nameParameter, wordpressEnvQueryParameter],
    responses: {
      200: jsonResponse('WordPress audit returned.', 'WordpressAuditDto'),
      400: errorResponse('Invalid environment or missing connection.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/wordpress/diff',
    summary: 'Compare live and staging versions of a WordPress page',
    tags: ['wordpress'],
    parameters: [nameParameter, wordpressSlugQueryParameter],
    responses: {
      200: jsonResponse('WordPress diff returned.', 'WordpressDiffDto'),
      400: errorResponse('Invalid slug or missing staging configuration.'),
      404: errorResponse('Project, connection, or page not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/wordpress/staging/status',
    summary: 'Get WordPress staging configuration status',
    tags: ['wordpress'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('WordPress staging status returned.', 'WordpressStagingStatusDto'),
      400: errorResponse('WordPress is not configured for this project.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/wordpress/staging/push',
    summary: 'Generate a manual staging push handoff',
    tags: ['wordpress'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Manual staging push instructions returned.', 'WordpressManualAssistDto'),
      400: errorResponse('Missing staging configuration.'),
      404: errorResponse('Project or connection not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/wordpress/onboard',
    summary: 'Full WordPress onboarding workflow',
    tags: ['wordpress'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['url', 'username', 'appPassword'],
            properties: {
              url: stringSchema,
              stagingUrl: stringSchema,
              username: stringSchema,
              appPassword: stringSchema,
              defaultEnv: { type: 'string', enum: ['live', 'staging'] },
              profile: objectSchema,
              skipSchema: booleanSchema,
              skipSubmit: booleanSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Onboarding result with step-by-step status.', 'WordpressOnboardResultDto'),
      400: errorResponse('Invalid onboarding request.'),
      404: errorResponse('Project not found.'),
    },
  },
  // GA4 routes
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ga/connect',
    summary: 'Connect Google Analytics 4 (service account or existing OAuth connection)',
    tags: ['ga4'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['propertyId'],
            properties: {
              propertyId: stringSchema,
              // Optional: omit it to select a property on an existing OAuth
              // connection (canonry google connect --type ga4). Required only
              // for service-account auth.
              keyJson: stringSchema,
              expectedRevision: { type: 'string', minLength: 1, description: 'Opaque revision from GA4 status, including a disconnected state.' },
            },
          },
        },
      },
    },
    responses: {
      // TODO: Add `GaConnectResponse` Zod schema in contracts.
      200: rawJsonResponse('GA4 connection established.', looseObjectSchema),
      400: errorResponse('Invalid GA4 connection request. details.reason is ga4-reconnect when the Google sign-in ended or Google refuses the Google app.'),
      403: errorResponse('Selecting a property on the saved OAuth grant requires an instance administrator. If Google refused the property, details.reason is ga4-permission-missing and details.nextCheckAt gives the next check time. If the Google Analytics Data API is off, it is ga4-api-disabled and details.enableUrl opens the page that enables it.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('The reviewed GA4 connection changed.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/ga/disconnect',
    summary: 'Disconnect Google Analytics 4',
    description: 'Removes the service account of the project and the Google sign-in of its domain. A sign-in that another project with the same domain made stays: disconnect it from that project. A sign-in that the caller may not remove stays too. GET /api/v1/projects/{name}/ga/status shows the property that the project still reads, if any.',
    tags: ['ga4'],
    parameters: [nameParameter, { name: 'expectedRevision', in: 'query', description: 'Revision returned by GA4 status.', schema: { type: 'string', minLength: 1 } }],
    responses: {
      204: { description: 'Everything that the caller may remove is gone. A shared Google sign-in can stay.' },
      400: errorResponse('The project has no connection of its own. Another project with the same domain made the Google sign-in.'),
      403: errorResponse('Only a Google sign-in is left, and another project uses it or a deleted or moved project left it. Removing it requires an instance administrator.'),
      404: errorResponse('Project or connection not found.'),
      409: errorResponse('The reviewed GA4 connection changed.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/status',
    summary: 'Get GA4 connection status',
    tags: ['ga4'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('GA4 status returned.', 'GA4StatusDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/properties',
    summary: 'List GA4 properties the connected account can read',
    description:
      'Lists every GA4 property visible to the connected Google account, with numeric IDs for ga/connect. Requires an instance administrator and a GA4 OAuth connection. Service-account connections already specify a property ID.',
    tags: ['ga4'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('GA4 properties returned.', 'GA4PropertiesDto'),
      400: errorResponse('No OAuth GA4 connection for this project.'),
      403: errorResponse('Listing all properties for the connected Google account requires an instance administrator. Google may also deny property discovery: details.reason is ga4-api-disabled when the Google Analytics Admin API is off (details.enableUrl opens the page that enables it) and ga4-reconnect when the Google sign-in ended or Google refuses the Google app.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/acquisition',
    summary: 'Read stored GA4 acquisition sessions with grouping and paging',
    description: 'Stored GA4 reported sessions only; no Google call. Default grain is date, channel, source, medium, host and normalized landing page. Only tracking query variants merge; meaningful query parameters remain. totalSessions covers the full filtered set, independent of grouping and pagination. Rows lack property identity, so older property data cannot be separated after a connection change. Project-only for Simple and Advanced portfolios. GA4 may threshold or fold long tails into (other); no reconciliation against other GA totals is implied.',
    tags: ['ga4'],
    parameters: [
      nameParameter,
      { name: 'window', in: 'query', description: 'Rolling window, default all; explicit dates take precedence.', schema: { type: 'string', enum: ['7d', '30d', '90d', 'all'] } },
      { name: 'startDate', in: 'query', description: 'Inclusive calendar date.', schema: stringSchema },
      { name: 'endDate', in: 'query', description: 'Inclusive calendar date.', schema: stringSchema },
      { name: 'channel', in: 'query', description: 'Case-insensitive exact channel group.', schema: stringSchema },
      { name: 'source', in: 'query', description: 'Exact source.', schema: stringSchema },
      { name: 'medium', in: 'query', description: 'Exact medium.', schema: stringSchema },
      { name: 'hostName', in: 'query', description: 'Case-insensitive exact hostname.', schema: stringSchema },
      { name: 'landingPage', in: 'query', description: 'Exact stored normalized page, including meaningful query parameters.', schema: stringSchema },
      { name: 'pathPrefix', in: 'query', description: 'Literal boundary-safe normalized path prefix; page query parameters do not affect this filter.', schema: stringSchema },
      { name: 'groupBy', in: 'query', description: 'Comma list: date,channelGroup,source,medium,hostName,landingPage. Default all six.', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Page size, default 100.', schema: { type: 'integer', minimum: 1, maximum: 1000 } },
      { name: 'offset', in: 'query', description: 'Rows to skip, default 0.', schema: { type: 'integer', minimum: 0 } },
    ],
    responses: { 200: jsonResponse('Stored grouped acquisition rows and filtered totals.', 'GaAcquisitionResponse'), 400: errorResponse('Invalid selection.'), 404: errorResponse('Project not found.') },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/measurement-analysis',
    summary: 'Get GA4 measurement analysis',
    tags: ['ga4'],
    parameters: [
      nameParameter,
      {
        name: 'window',
        in: 'query',
        description: '30-day cohorts to return.',
        schema: { type: 'string', enum: ['30d', '60d', '90d'], default: '90d' },
      },
      {
        name: 'hostScope',
        in: 'query',
        description: 'Configured marketing hosts or every observed host.',
        schema: { type: 'string', enum: ['marketing', 'all'], default: 'marketing' },
      },
      {
        name: 'pathPrefix',
        in: 'query',
        description: 'Optional boundary-safe normalized landing-page prefix.',
        schema: stringSchema,
      },
      {
        name: 'limit',
        in: 'query',
        description: 'Maximum page and query detail rows. Native channels are never truncated.',
        schema: { type: 'integer', minimum: 1, maximum: 100, default: 100 },
      },
    ],
    responses: {
      200: jsonResponse(
        'GA4 measurement analysis returned.',
        'GA4MeasurementAnalysisDto',
      ),
      400: errorResponse('Invalid measurement analysis filters.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/search-landing-pages',
    summary: 'Get GA4 Google organic search traffic by landing page',
    description: 'GA4\'s "Google organic search traffic: Landing page + query string" report (Search Console link), as stored by the last GA sync for one window ending yesterday in the property time zone: clicks, impressions, CTR, average position and active users per landing page. `total` is GA4\'s own Total row, never a sum of `rows`. Stored data only: no Google call. Only a snapshot of the GA4 property the project resolves to now (service account first, then OAuth) is shown: a project that never synced, has no GA connection, or was pointed at another property since its snapshot was stored reads `never-synced` with no `total` and no rows. A failed or `unavailable` refresh keeps the previous snapshot, whose `windowStart` / `windowEnd` say what it covers. No custom date range: every figure is GA4-computed for the stored window.',
    tags: ['ga4'],
    parameters: [
      nameParameter,
      {
        name: 'window',
        in: 'query',
        description: 'Stored 7, 28, 90 or 180-day window, ending yesterday in the GA4 property time zone. 28d matches GA4\'s default "Last 28 days".',
        schema: { type: 'string', enum: [...gaSearchLandingWindowSchema.options], default: '28d' },
      },
      {
        name: 'limit',
        in: 'query',
        description: 'Landing-page rows per page, ordered by clicks then impressions (descending), then landing page.',
        schema: { type: 'integer', minimum: 1, maximum: 1000, default: 50 },
      },
      {
        name: 'offset',
        in: 'query',
        description: 'Rows to skip before the page starts.',
        schema: { type: 'integer', minimum: 0, default: 0 },
      },
    ],
    responses: {
      200: jsonResponse('GA4 Search Console landing pages returned.', 'GaSearchLandingPagesResponse'),
      400: errorResponse('Invalid window, limit or offset.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/pages',
    summary: 'Get stored GA4 per-page metrics for an overview window',
    tags: ['ga4'],
    parameters: [
      nameParameter,
      { name: 'days', in: 'query', description: 'Window days: 7, 30, 90, or 180.', schema: { type: 'string', enum: ['7', '30', '90', '180'], default: '30' } },
      { name: 'window', in: 'query', description: 'Window key: 7d, 30d, 90d, or 180d.', schema: { type: 'string', enum: ['7d', '30d', '90d', '180d'], default: '30d' } },
      { name: 'targetKey', in: 'query', description: 'Optional target key (echoed in scope; GA4 page metrics are project-only).', schema: stringSchema },
      { name: 'sort', in: 'query', description: 'Sort column.', schema: { type: 'string', enum: ['views', 'sessions', 'activeUsers', 'averageEngagementSeconds', 'pagesPerSession', 'pagePath'], default: 'views' } },
      { name: 'q', in: 'query', description: 'Case-insensitive page path substring filter.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Stored GA4 per-page metrics returned.', 'GaPagesResponse'),
      400: errorResponse('Invalid query parameters.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/ga/sync',
    summary: 'Sync GA4 traffic and AI referral data',
    description: 'Syncs a window of GA4 history. `days` is bounded to GA4\'s supported sync range (1-90); a request outside it is clamped rather than rejected. The response reports the window ACTUALLY written as `days`, the unbounded request as `requestedDays`, and sets `clamped` when the two differ.',
    tags: ['ga4'],
    parameters: [nameParameter],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              days: { ...integerSchema, description: 'Days of history to sync. Clamped to 1-90; check `clamped` in the response to detect truncation. Defaults to 30.' },
              only: { type: 'string', enum: [...gaSyncOnlySchema.options], description: 'Refresh the foundation (traffic snapshots and summaries) plus at most one slice: traffic (foundation only), ai, social or search-landing (the GA4 Search Console landing-page snapshot). Omit for every slice.' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('GA4 sync completed.', 'GA4SyncResponseDto'),
      400: errorResponse('GA4 is not connected.'),
      403: errorResponse('Google refused the sync. details.reason is ga4-api-disabled when the Google Analytics Data API is off (details.enableUrl opens the page that enables it), ga4-reconnect when the Google sign-in ended or Google refuses the Google app, and ga4-upstream-auth when Google rejected the credential. With a reason, details.runId is the failed run.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('RUN_CANCELLED: the run was cancelled during the sync (details.reason cancelled, details.runId). Data it saved before then stays saved.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/traffic',
    summary: 'Get GA4 landing page traffic, channel breakdown, and AI referral landing pages',
    description: 'Every figure is measured over one window (windowStart to windowEnd). Each AI and social referral row carries share, its fraction of that table\'s sessions, so a table\'s shares add up to 1; each top page carries organicShare, its organic sessions over its own sessions.',
    tags: ['ga4'],
    parameters: [nameParameter, limitQueryParameter, gaTrafficWindowParameter, analyticsStartDateParameter, analyticsEndDateParameter],
    responses: {
      200: jsonResponse('GA4 traffic data returned.', 'GaTrafficResponse'),
      400: errorResponse('GA4 is not connected.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/ai-referral-history',
    summary: 'Get raw AI referral detail rows per day, landing page, and attribution dimension',
    description: 'Detail rows, not totals. One row per landing page per attribution dimension, so a single day of one source is many rows and each is commonly worth one session. Use /ga/ai-referral-daily for per-date or per-source session counts.',
    tags: ['ga4'],
    parameters: [nameParameter, gaTrafficWindowParameter, analyticsStartDateParameter, analyticsEndDateParameter],
    responses: {
      200: jsonArrayResponse('AI referral history returned.', 'GA4AiReferralHistoryEntry'),
      400: errorResponse('GA4 is not connected.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/ai-referral-daily',
    summary: 'Get AI referral sessions per day and per source',
    description: 'Sums landing pages within one attribution dimension and never across dimensions, so totalSessions equals the aiSessionsDeduped reported by /ga/traffic for the same window. Sessions only: GA counts users as a distinct count at the grain requested, so an AI-referral user total cannot be summed from these rows and no un-dimensioned AI-referral fetch exists to supply one.',
    tags: ['ga4'],
    parameters: [nameParameter, gaTrafficWindowParameter, analyticsStartDateParameter, analyticsEndDateParameter],
    responses: {
      200: jsonResponse('AI referral daily series returned.', 'GA4AiReferralDailyDto'),
      400: errorResponse('GA4 is not connected.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/social-referral-history',
    summary: 'Get social media referral sessions per day grouped by source',
    tags: ['ga4'],
    parameters: [nameParameter, gaTrafficWindowParameter, analyticsStartDateParameter, analyticsEndDateParameter],
    responses: {
      200: jsonArrayResponse('Social referral history returned.', 'GA4SocialReferralHistoryEntry'),
      400: errorResponse('GA4 is not connected.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/social-referral-trend',
    summary: 'Get social referral trend (7d/30d) with biggest mover',
    description: GA_MOVER_DESCRIPTION,
    tags: ['ga4'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Social referral trend returned.', 'GaSocialReferralTrendResponse'),
      400: errorResponse('GA4 is not connected.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/attribution-trend',
    summary: 'Get per-channel attribution trends (7d/30d) for organic, AI, and social',
    description: GA_MOVER_DESCRIPTION,
    tags: ['ga4'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Attribution trend returned.', 'GaAttributionTrendResponse'),
      400: errorResponse('GA4 is not connected.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/overview',
    summary: 'Get the GA4 overview: totals, change against the previous period, and both periods by day',
    tags: ['ga4'],
    parameters: [nameParameter, gaOverviewWindowParameter],
    responses: {
      200: jsonResponse('GA4 overview returned.', 'GaOverviewResponse'),
      400: errorResponse('GA4 is not connected, or the window is not 7d, 30d, 90d or 180d.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/session-history',
    summary: 'Get total sessions per day for the project',
    tags: ['ga4'],
    parameters: [nameParameter, gaTrafficWindowParameter, analyticsStartDateParameter, analyticsEndDateParameter],
    responses: {
      200: jsonArrayResponse('Session history returned.', 'GA4SessionHistoryEntry'),
      400: errorResponse('GA4 is not connected.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/ga/coverage',
    summary: 'Get GA4 page coverage with traffic overlay',
    tags: ['ga4'],
    parameters: [nameParameter],
    responses: {
      // TODO: Add `GaCoverageResponse` Zod schema in contracts.
      200: rawJsonResponse('GA4 coverage data returned.', looseObjectSchema),
      400: errorResponse('GA4 is not connected.'),
      404: errorResponse('Project not found.'),
    },
  },

  // Web analytics providers (Amplitude first): one shared layer, providers as adapters.
  {
    method: 'get',
    path: '/api/v1/web-analytics/providers',
    summary: 'List web analytics providers and the fields each takes on connect',
    description: 'Every provider this install serves, with its count unit, credential fields (secret, never returned) and setting fields (with defaults). Stored data only: no provider call.',
    tags: ['web-analytics'],
    responses: {
      200: jsonResponse('Providers returned.', 'WebAnalyticsProvidersResponse'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/web-analytics/connect',
    summary: 'Connect a web analytics provider to a project',
    description: 'Checks the credentials with one cheap provider read, then stores them in the host\'s config.yaml (never the database). Settings left out take their defaults. targetKey binds the connection to one Property of the current measurement plan, beside the other Properties\' connections; without it the connection is project-wide. Reconnecting with a different data source (a field the provider marks identifiesSource) deletes that connection\'s stored counts; rotating a secret keeps them. One data source is connected once: connecting it under a second targetKey is refused.',
    tags: ['web-analytics'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['provider', 'credentials'],
            additionalProperties: false,
            properties: {
              provider: { type: 'string', description: 'Provider id from GET /web-analytics/providers.' },
              expectedRevision: { type: 'string', minLength: 1, description: 'Revision from web analytics status, or "absent" to require a new connection. Checked before and after verification.' },
              targetKey: { type: 'string', description: 'Stable key of the Property this connection belongs to. Omit for the project-wide connection.' },
              credentials: { type: 'object', additionalProperties: stringSchema, description: 'Secret fields by the provider\'s credential keys.' },
              settings: { type: 'object', additionalProperties: stringSchema, description: 'Non-secret fields by the provider\'s setting keys.' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Connected; credentials verified with the provider.', 'WebAnalyticsConnectResponse'),
      400: errorResponse('Invalid request, unknown provider or Property, missing credential, refused credentials, a data source already connected under another targetKey, or credential storage unavailable.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('The connection or its sync state changed. Refresh status and review the connection again.'),
      429: errorResponse('The provider rate limit held through every retry.'),
      502: errorResponse('The provider could not be reached or answered with an error.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/web-analytics/connections/{provider}',
    summary: 'Disconnect a web analytics provider from a project',
    description: 'Removes one connection\'s stored credentials and deletes its stored counts: the project-wide connection, or with targetKey the Property\'s. Other connections keep theirs. Idempotent: disconnected is false when nothing was connected.',
    tags: ['web-analytics'],
    parameters: [
      nameParameter,
      { name: 'provider', in: 'path', required: true, description: 'Provider id.', schema: stringSchema },
      { name: 'targetKey', in: 'query', description: 'Stable key of the Property whose connection to remove. Omit for the project-wide connection.', schema: stringSchema },
      { name: 'expectedRevision', in: 'query', description: 'Revision from web analytics status, or "absent" to require no connection.', schema: { type: 'string', minLength: 1 } },
    ],
    responses: {
      200: jsonResponse('Disconnected.', 'WebAnalyticsDisconnectResponse'),
      400: errorResponse('Invalid Property key or revision.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('The connection or its sync state changed. Refresh status and review the connection again.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/web-analytics/status',
    summary: 'Web analytics connections, settings, last sync and stored date span',
    description: 'One entry per connection: per provider, and per Property for connections bound to one (targetKey). Secrets are never returned. Stored data only.',
    tags: ['web-analytics'],
    parameters: [
      nameParameter,
      { name: 'includeConflicts', in: 'query', schema: { type: 'boolean' }, description: 'Return changed sources for recovery with reconnectRequired and no saved data or sync details.' },
    ],
    responses: {
      200: jsonResponse('Connections returned.', 'WebAnalyticsStatusResponse'),
      404: errorResponse('Project not found.'),
      409: errorResponse('The source changed or the host must reload configuration.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/web-analytics/sync',
    summary: 'Sync aggregate AI-referral counts from web analytics providers',
    description: 'Runs one web-analytics-sync run per connection and waits for it: aggregate counts by day, AI source and page, plus each day\'s site total, replacing that connection\'s rows in the window. Omit provider and targetKey to sync every connection. days is clamped to 1 and the provider\'s maxSyncDays; the response reports the effective days, the request and clamped. Not connected answers INTEGRATION_NOT_CONNECTED. A failure carries the failed run id in details.runId.',
    tags: ['web-analytics'],
    parameters: [nameParameter],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              provider: { type: 'string', description: 'Provider id. Omit for every connected provider.' },
              targetKey: { type: 'string', description: 'Sync only the connection bound to this Property.' },
              days: { ...integerSchema, description: 'Days to refresh, ending today. Defaults to 30.' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Sync completed for every provider asked.', 'WebAnalyticsSyncResponse'),
      400: errorResponse('Invalid request, unknown provider, no connection to sync, or refused credentials.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('RUN_CANCELLED: a run was cancelled during the sync (details.reason cancelled), or a newer sync of its connection started (details.reason superseded, details.supersededBy). That run, details.runId, stored nothing. CONFLICT: a stored connection no longer matches its source (details.reason web-analytics-connection-changed); reconnect it. The server\'s own scheduled refresh also gets CONFLICT, with no details.reason, when it is no longer current before its next connection starts. details.completed lists the connections that synced.'),
      429: errorResponse('The provider rate limit held through every retry.'),
      502: errorResponse('The provider could not be reached or answered with an error.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/web-analytics/ai-referrals',
    summary: 'Read stored AI-referral counts from a web analytics provider',
    description: 'Stored data only: no provider call. Totals, engines, sources, every calendar day of the range and landing pages, all computed here, in the provider\'s countUnit. A day is measured when a sync stored its site total; an unmeasured day reads null, never zero. Landing pages are a host and a path without query string, so one path on two sites stays two pages; (other) holds counts the provider could not break down by page. targetKey reads one Property of an Advanced portfolio: its own connection when it has one (attribution connection), else the project-wide connection\'s counts whose page the current plan\'s URL matchers attribute to it (attribution url-matchers: no site total or share, and unattributedAiReferrals counts what may be the Property\'s but no matcher can attribute: a page with no host, (other), (not set), or a tie between Properties).',
    tags: ['web-analytics'],
    parameters: [
      nameParameter,
      { name: 'provider', in: 'query', description: 'Provider id. Optional when the project has one provider.', schema: stringSchema },
      { name: 'targetKey', in: 'query', description: 'Stable key of the Property to read. Without it: the project-wide connection, or the only connection there is.', schema: stringSchema },
      { name: 'window', in: 'query', description: 'The N days ending on endDate, default 30d; all starts at the first stored day. startDate wins over it. At most 3,660 days.', schema: { type: 'string', enum: ['7d', '30d', '90d', '180d', 'all'] } },
      { name: 'startDate', in: 'query', description: 'Inclusive calendar date (YYYY-MM-DD).', schema: stringSchema },
      { name: 'endDate', in: 'query', description: 'Inclusive calendar date (YYYY-MM-DD). Defaults to today (UTC).', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Landing pages returned, default 50. landingPagesTotal counts them all.', schema: { type: 'integer', minimum: 1, maximum: 1000 } },
    ],
    responses: {
      200: jsonResponse('Stored AI-referral counts returned.', 'WebAnalyticsAiReferralsResponse'),
      400: errorResponse('Invalid range, limit, provider or Property; no provider connected; several providers or Property connections and none named; or no connection covers the Property.'),
      404: errorResponse('Project not found.'),
    },
  },

  // Social stats: the project's own posts and their numbers (Facebook first).
  {
    method: 'post',
    path: '/api/v1/projects/{name}/social-stats/connect',
    summary: 'Connect a social account whose own posts a project tracks',
    description: 'Checks that the key works and belongs to accountId, then stores it in the host\'s config.yaml (never the database). Nothing is published: Canonry only reads. A project can connect several accounts. Connecting the same account again replaces its key and Property and keeps its posts. Facebook takes a Page access token with read_insights and pages_read_engagement as accessToken, and appSecret when the Meta app requires proof of it.',
    tags: ['social-stats'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['platform', 'accountId', 'credentials'],
            additionalProperties: false,
            properties: {
              platform: { type: 'string', description: 'The platform the account is on. Only facebook for now.' },
              accountId: { type: 'string', description: 'The platform\'s id for the account: a Facebook Page id.' },
              targetKey: { type: 'string', description: 'Stable key of the Property the account belongs to. Omit for the whole project.' },
              credentials: { type: 'object', additionalProperties: stringSchema, description: 'Secrets by name. Facebook: accessToken, and optionally appSecret.' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Connected; the key was checked with the platform.', 'SocialStatsConnectResponse'),
      400: errorResponse('Invalid request, a platform Canonry cannot read, unknown Property, wrong or missing credential names, a refused key or one of another account, or credential storage unavailable.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('The accounts in config.yaml cannot be read (details.reason social-stats-config-invalid).'),
      429: errorResponse('The platform\'s rate limit is used up.'),
      502: errorResponse('The platform could not be reached or answered with an error.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/social-stats/connections/{platform}/{accountId}',
    summary: 'Disconnect a social account from a project',
    description: 'Removes the account\'s stored key. Its posts and readings stay, because platforms give no past numbers back; deleting the project deletes them. Idempotent: disconnected is false when the account was not connected.',
    tags: ['social-stats'],
    parameters: [
      nameParameter,
      { name: 'platform', in: 'path', required: true, description: 'The platform the account is on.', schema: stringSchema },
      { name: 'accountId', in: 'path', required: true, description: 'The platform\'s id for the account.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Disconnected.', 'SocialStatsDisconnectResponse'),
      400: errorResponse('Unknown platform.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('The accounts in config.yaml cannot be read (details.reason social-stats-config-invalid).'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/social-stats/status',
    summary: 'Connected social accounts, last sync and stored posts',
    description: 'One entry per connected account. Secrets are never returned. Stored data only.',
    tags: ['social-stats'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Accounts returned.', 'SocialStatsStatusResponse'),
      404: errorResponse('Project not found.'),
      409: errorResponse('The accounts in config.yaml cannot be read (details.reason social-stats-config-invalid).'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/social-stats/sync',
    summary: 'Read connected social accounts\' posts and their numbers',
    description: 'Runs one social-stats-sync run per account and waits for it. Every post in the window is stored with its totals as that UTC day\'s reading; a second sync on the same day replaces the day\'s reading, except for a number the platform left out. Without days, an account\'s first sync reads posts of the last 365 days and later ones the last 90, or back to the newest stored post when that is older. Omit platform and accountId to sync every account. A failure carries the failed run id in details.runId and the accounts that synced in details.completed.',
    tags: ['social-stats'],
    parameters: [nameParameter],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              platform: { type: 'string', description: 'Sync only this platform\'s accounts.' },
              accountId: { type: 'string', description: 'Sync only this account.' },
              days: { type: 'integer', minimum: 1, maximum: 730, description: 'Read posts published in the last N days.' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Every account asked for synced.', 'SocialStatsSyncResponse'),
      400: errorResponse('Invalid request, no connected account matches, or a refused key (details.reason social-stats-reconnect or social-stats-permission).'),
      404: errorResponse('Project not found.'),
      409: errorResponse('RUN_CANCELLED: the run was cancelled, or its account disconnected, during the sync (details.reason); it stored nothing. CONFLICT: the accounts in config.yaml cannot be read, or a scheduled refresh is no longer current.'),
      429: errorResponse('The platform\'s rate limit is used up.'),
      502: errorResponse('The platform could not be reached or answered with an error.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/social-stats/posts',
    summary: 'Read stored social posts and their numbers',
    description: 'Stored data only: no platform call. Newest post first, each with its latest reading; history=true adds one reading per synced UTC day. Counts are totals since the post went out, so the growth between two days is the difference between their readings. null is a number the platform did not give, never zero. Posts of an account that was disconnected are included unless targetKey is set.',
    tags: ['social-stats'],
    parameters: [
      nameParameter,
      { name: 'platform', in: 'query', description: 'Only this platform.', schema: stringSchema },
      { name: 'accountId', in: 'query', description: 'Only this account.', schema: stringSchema },
      { name: 'targetKey', in: 'query', description: 'Only the accounts connected for this Property.', schema: stringSchema },
      { name: 'startDate', in: 'query', description: 'Inclusive UTC publish date (YYYY-MM-DD).', schema: stringSchema },
      { name: 'endDate', in: 'query', description: 'Inclusive UTC publish date (YYYY-MM-DD).', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Posts returned, default 100. total counts them all.', schema: { type: 'integer', minimum: 1, maximum: 1000 } },
      { name: 'history', in: 'query', description: 'true adds every stored reading of each post.', schema: { type: 'string', enum: ['true', 'false'] } },
    ],
    responses: {
      200: jsonResponse('Stored posts returned.', 'SocialStatsPostsResponse'),
      400: errorResponse('Invalid query, unknown Property, or no account connected and no post stored.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('The accounts in config.yaml cannot be read (details.reason social-stats-config-invalid).'),
    },
  },

  // Intelligence
  {
    method: 'get',
    path: '/api/v1/projects/{name}/insights',
    summary: 'List intelligence insights for a project',
    tags: ['intelligence'],
    parameters: [
      nameParameter,
      { name: 'dismissed', in: 'query', description: 'Include dismissed insights (true/false).', schema: stringSchema },
      { name: 'runId', in: 'query', description: 'Filter by run ID.', schema: stringSchema },
      { name: 'type', in: 'query', description: 'Filter by insight type. Exact match, or a trailing `*` for a prefix (e.g. `gbp-*`).', schema: stringSchema },
      { name: 'severity', in: 'query', description: 'Minimum severity (low|medium|high|critical); e.g. `high` returns high + critical.', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Keep the first N insights. Order: newest analysis first; within one analysis, insights that need action before wins, then most severe first.', schema: stringSchema },
    ],
    responses: {
      // TODO: Add `InsightDto` Zod schema in contracts.
      200: rawJsonResponse('Insights returned.', { type: 'array', items: looseObjectSchema }),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/insights/{id}',
    summary: 'Get a single insight',
    tags: ['intelligence'],
    parameters: [
      nameParameter,
      { name: 'id', in: 'path', required: true, description: 'Insight ID.', schema: stringSchema },
    ],
    responses: {
      // TODO: Add `InsightDto` Zod schema in contracts.
      200: rawJsonResponse('Insight returned.', looseObjectSchema),
      404: errorResponse('Insight not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/insights/{id}/dismiss',
    summary: 'Dismiss an insight',
    tags: ['intelligence'],
    parameters: [
      nameParameter,
      { name: 'id', in: 'path', required: true, description: 'Insight ID.', schema: stringSchema },
    ],
    responses: {
      // TODO: Add `InsightDto` Zod schema in contracts.
      200: rawJsonResponse('Insight dismissed.', looseObjectSchema),
      404: errorResponse('Insight not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/organic-evidence',
    summary: 'Reconciled organic and AI evidence',
    tags: ['analytics'],
    description:
      'Returns a decision-ready evidence ladder across GSC visibility, native GA4 channels and lead events, server-observed AI crawling/user fetches/referrals, and the latest answer-visibility sweep. Sources retain native units and source-specific cohort dates; URL-agnostic page evidence is reported separately. Sync, coverage, attribution-scope, and causality caveats are machine-readable.',
    parameters: [nameParameter, organicEvidencePeriodQueryParameter],
    responses: {
      200: jsonResponse('Organic evidence returned.', 'OrganicEvidenceDto'),
      400: errorResponse('Invalid evidence period.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/traffic/analytics',
    summary: 'Full-window server traffic analytics',
    tags: ['traffic'],
    description:
      'Aggregates stored crawler, AI user-fetch, and countable referral evidence across the entire selected window, independently of the traffic events detail limit. Includes operator, path and referring-product breakdowns, daily history and the equal-length prior window. Preserves verified/unverified and paid/organic/unclassified counts. coverageStart is the earliest stored project observation; priorWindowComplete states whether recording began by the prior window start, not whether ingestion was uninterrupted. All deltas are null when that prior window is incomplete. Zero counts and hasData do not certify source health or measurement coverage. No provider calls or writes. Activity is null when no non-archived traffic source is connected. Replaces the retired Report serverActivity section.',
    parameters: [nameParameter, {
      name: 'period',
      in: 'query',
      description: 'Window in days: 7, 14, 30, 90 or 180. Defaults to 30. Selects stored evidence only.',
      schema: { type: 'integer', enum: [7, 14, 30, 90, 180] },
    }],
    responses: {
      200: jsonResponse('Traffic analytics returned.', 'TrafficAnalyticsResponse'),
      400: errorResponse('Invalid analytics period.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/health/latest',
    summary: 'Get latest health snapshot',
    description:
      'Returns the latest health snapshot. Always 200 once the project exists: when no snapshot exists yet (newly-created project, or only failed runs), the response carries `status: "no-data"` with `reason: "no-runs-yet"` and zeroed metrics. Real snapshots carry `status: "ready"`. Cited rates are out of the pairs whose sources were checked (`totalPairs` minus `citationNotMeasuredPairs`: answers of an engine that returns no sources, such as a local model) and are null when none was. Snapshots stored before that count existed read as stored.',
    tags: ['intelligence'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Health snapshot or no-data sentinel returned.', 'HealthSnapshotDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/health/history',
    summary: 'Get health trend over time',
    tags: ['intelligence'],
    parameters: [
      nameParameter,
      { name: 'limit', in: 'query', description: 'Max results.', schema: { ...integerSchema, minimum: 1, maximum: 100 } },
    ],
    responses: {
      200: jsonArrayResponse('Health history returned.', 'HealthSnapshotDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/citations/visibility',
    summary: 'Citation visibility headline (citation + answer-mention, by engine + query)',
    description:
      'Single-call read for the AI citation surface. Returns two parallel headline metrics (`providersCiting` = engines that cite the project in their grounding/source list, `providersMentioning` = engines that name the project in answer prose), per-query cross-tab buckets (`queriesCitedAndMentioned` / `queriesCitedOnly` / `queriesMentionedOnly` / `queriesInvisible` / `queriesCitationNotMeasured` — mutually exclusive over queries that have at least one snapshot), per-query engine coverage rows from the latest snapshot per (query × provider) with both `cited` and `mentioned` flags, and a competitor-gap list (queries where the project is not cited but a configured competitor is). An engine that returns no sources (a local model) has `citationState: "not-measured"` and `cited: null`: it is never counted as not cited, is left out of `providersCiting`, and is counted in `providersCitationNotMeasured`; a query none of whose answers carries sources lands in `queriesCitationNotMeasured`. Status `no-data` with `reason: "no-runs-yet"` or `"no-queries"` when the project lacks the inputs.',
    tags: ['intelligence'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Citation visibility report or no-data sentinel returned.', 'CitationVisibilityResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/citations/urls',
    summary: 'Cited pages, one row per page, with first and last sweep',
    description:
      'Every page the stored answers cite, grouped across the sweeps in scope (completed or partial, never probes, inside the window). Each row carries the answers citing it, how many mention the brand, the engines and queries behind it, its first and last sweep, and `newInLatest` when only the latest sweep cites it and an earlier sweep captured pages. Answers stored before page capture are left out (`answersPagesNotCaptured`). Filter by `domain` (host or subdomain), `category` (for example forum,social,video for discussion threads), `provider`, `queryClass` and `query` (one query by its exact text; every count is then that query\'s own, and a text that matches no query is refused); `newInLatest=true` keeps only pages the latest sweep cited for the first time. Links are compared one way: https, no `www.`, no tracking parameters, and a Reddit thread by its id. "First" means within the window, so read `window=all` for all history.',
    tags: ['intelligence'],
    parameters: [
      nameParameter,
      { name: 'window', in: 'query', description: 'Sweeps in scope: 7d, 30d, 90d or all (default).', schema: { type: 'string', enum: ['7d', '30d', '90d', 'all'] } },
      { name: 'domain', in: 'query', description: 'Only pages on this host or its subdomains, e.g. reddit.com.', schema: stringSchema },
      { name: 'category', in: 'query', description: 'Comma-separated source categories, e.g. forum,social,video.', schema: stringSchema },
      { name: 'provider', in: 'query', description: 'Only answers from this engine, e.g. gemini or openai.', schema: stringSchema },
      { name: 'queryClass', in: 'query', description: 'all (default), branded or non-brand, classified as the sources read does.', schema: { type: 'string', enum: ['all', 'branded', 'non-brand'] } },
      { name: 'query', in: 'query', description: 'Only answers to this query: its exact text, whatever the case. Refused when it matches no tracked query and no stored answer in the window.', schema: stringSchema },
      { name: 'newInLatest', in: 'query', description: 'true keeps only pages the latest sweep cited and no earlier sweep in scope did.', schema: { type: 'string', enum: ['true', 'false'] } },
      { name: 'sort', in: 'query', description: 'answers (default): most citing answers first. newest: most recent first citation first.', schema: { type: 'string', enum: ['answers', 'newest'] } },
      { name: 'limit', in: 'query', description: 'Pages per response, 1 to 1000 (default 100).', schema: stringSchema },
      { name: 'cursor', in: 'query', description: 'The previous response\'s nextCursor; repeat the same filters.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Cited pages returned.', 'CitationUrlsResponse'),
      400: errorResponse('Invalid query parameters.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/citations/social',
    summary: 'Cited social posts, one row per thread, video or post, with who owns each',
    description:
      'The social links the stored answers cite (Reddit, YouTube, TikTok, X, LinkedIn, Facebook, Instagram, Threads and the other platforms in the shared platform list), one row per link across the sweeps in scope. The run selection, capture rules and counts match the cited pages read (`/citations/urls`). A YouTube video is one row however it was linked (watch page, youtu.be, Shorts, embed). Each row carries its platform and kind, a title (`titleSource` says where it came from), the community (a subreddit) or account (a channel or handle), and `owner`: `own`, `competitor` (with `ownerCompetitor`), `other` (the link names its community or account and no source owner covers it) or `unknown` (nothing on record says whose it is). Owners come from the project\'s source owners (`/source-owners`). A YouTube video\'s channel is in no stored answer, so it reads `unknown` until the lookup (`POST /citations/social/lookup`) stores it; `lookupPending` counts those videos, `lookupUnavailable` the videos the lookup found no public record for, and `ownerUnknown` every unplaced row, all before the `owner` filter. `competitorsWithoutSourceOwner` lists the tracked competitors with no source owner in force: an `owner=competitor` read cannot include their posts until one is set. `staleSourceOwners` counts source owners left out because their competitor is no longer tracked. `byPlatform`, `byOwner` and `groups` roll the matching rows up against `answerTotal`, counting an answer once per entry, so their `answers` can add up to more than `answersCitingSocial`. `query` reads one query by its exact text: every count is then that query\'s own, and a text that matches no query is refused. A `t.co` or `lnkd.in` short link redirects to another site, so it is a cited page and never a post here.',
    tags: ['intelligence'],
    parameters: [
      nameParameter,
      { name: 'window', in: 'query', description: 'Sweeps in scope: 7d, 30d, 90d or all (default).', schema: { type: 'string', enum: ['7d', '30d', '90d', 'all'] } },
      { name: 'platform', in: 'query', description: 'Comma-separated platforms, e.g. youtube,reddit.', schema: stringSchema },
      { name: 'owner', in: 'query', description: 'Comma-separated owners: own, competitor, other, unknown.', schema: stringSchema },
      { name: 'competitor', in: 'query', description: 'Only rows owned by this tracked competitor\'s domain. Implies owner=competitor.', schema: stringSchema },
      { name: 'provider', in: 'query', description: 'Only answers from this engine, e.g. gemini or openai.', schema: stringSchema },
      { name: 'queryClass', in: 'query', description: 'all (default), branded or non-brand, classified as the sources read does.', schema: { type: 'string', enum: ['all', 'branded', 'non-brand'] } },
      { name: 'query', in: 'query', description: 'Only answers to this query: its exact text, whatever the case. Refused when it matches no tracked query and no stored answer in the window.', schema: stringSchema },
      { name: 'newInLatest', in: 'query', description: 'true keeps only rows the latest sweep cited and no earlier sweep in scope did.', schema: { type: 'string', enum: ['true', 'false'] } },
      { name: 'sort', in: 'query', description: 'answers (default): most citing answers first. newest: most recent first citation first.', schema: { type: 'string', enum: ['answers', 'newest'] } },
      { name: 'limit', in: 'query', description: 'Rows per response, 1 to 1000 (default 100).', schema: stringSchema },
      { name: 'cursor', in: 'query', description: 'The previous response\'s nextCursor; repeat the same filters.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Cited social posts returned.', 'CitedSocialResponse'),
      400: errorResponse('Invalid query parameters.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/citations/social/lookup',
    summary: 'Look up the title and channel of cited YouTube videos',
    description:
      'Stores the title and channel of cited YouTube videos that have no record yet, so the cited social read can say who owns them. Makes one request per video to YouTube\'s public oEmbed endpoint (no key), most cited first, at most `limit` per call (default 50, up to 200). A video YouTube has no public record for (removed, private, embedding turned off) is stored as unavailable and not asked again unless `retryUnavailable` is true: those videos then follow the ones with no record, least recently asked first, and `retried` counts them. A failed request stores nothing and the video is asked again next time. The same holds for a 401 or 403 that refuses the request itself (any body other than the bare status text YouTube sends for one video), because it says nothing about the video. A call stops early once every request in a group of four fails or after a minute, so `attempted` can be below `limit`. Returns the counts, `storedUnavailable` (videos stored as unavailable before the call) and how many videos remain without a record.',
    tags: ['intelligence'],
    parameters: [nameParameter],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              limit: { type: 'integer', minimum: 1, maximum: 200 },
              retryUnavailable: { type: 'boolean', description: 'Also ask again about videos stored as unavailable, after the videos with no record.' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Lookup finished.', 'CitedSocialLookupResponse'),
      400: errorResponse('Invalid request body.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/source-owners',
    summary: 'List the project\'s source owners',
    description:
      'Who owns which cited social channel, community, profile or post, as recorded for this project. Each entry is a `pattern` (a lowercase link on a social platform with no scheme, such as `youtube.com/@northwind` or `reddit.com/r/northwind`) assigned to the project\'s own brand or to a tracked competitor. A pattern covers that link and every path under it; the longest matching pattern wins. A pattern for one video keeps the case of its id (`youtube.com/watch?v=<id>`), because two ids can differ only by case. The cited social read uses them to set each row\'s `owner`. `stale` is true for a competitor\'s source owner whose competitor the project no longer tracks: it stays on record, decides nothing, and applies again once the competitor is tracked again.',
    tags: ['intelligence'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Source owners returned.', 'SourceOwnersResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/source-owners',
    summary: 'Set who owns a cited social channel, community, profile or post',
    description:
      'Assigns one pattern to the project\'s own brand (`owner: own`) or to a tracked competitor (`owner: competitor` with `competitor`, the competitor\'s domain). The pattern may be pasted as a link: the scheme, `www.`, tracking parameters and a trailing slash are dropped. Idempotent: setting the same pattern again replaces its owner. Only links on a social platform are accepted (a site\'s own domain already belongs to the project or to a competitor), and a whole platform (`youtube.com`) is refused: name the channel, community or profile. Reads apply the change at once; no stored answer is rewritten.',
    tags: ['intelligence'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['pattern', 'owner'],
            properties: {
              pattern: stringSchema,
              owner: { type: 'string', enum: ['own', 'competitor'] },
              competitor: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Source owner saved.', 'SourceOwnerDto'),
      400: errorResponse('Invalid request body.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/source-owners',
    summary: 'Remove a source owner',
    description:
      'Removes the source owner for one pattern. Rows it covered read as `other` or `unknown` again, or take the owner of a shorter pattern that still covers them. 404 when the project has no source owner for that pattern.',
    tags: ['intelligence'],
    parameters: [
      nameParameter,
      { name: 'pattern', in: 'query', required: true, description: 'The pattern to remove, as listed or as a link.', schema: stringSchema },
    ],
    responses: {
      204: { description: 'Source owner removed.' },
      400: errorResponse('Invalid query parameters.'),
      404: errorResponse('Project or source owner not found.'),
    },
  },

  // Content opportunity engine
  {
    method: 'get',
    path: '/api/v1/projects/{name}/content/targets',
    summary: 'Ranked, action-typed content opportunities',
    description:
      'Returns the canonical opportunity list. Each row is `{query, action, ourBestPage?, winningCompetitor?, score, scoreBreakdown, drivers[], demandSource, actionConfidence, existingAction?, winnabilityClass, winnability?}`. `winnabilityClass` is the deterministic winnability gate (`ownable` worth a brief, `ceded` an aggregator/editorial head term to skip). Ownable rows sort first. Hides rows with in-progress actions by default; pass `?include-in-progress=true` to include them annotated.',
    tags: ['content'],
    parameters: [
      nameParameter,
      { name: 'limit', in: 'query', description: 'Max rows returned.', schema: stringSchema },
      { name: 'include-in-progress', in: 'query', description: 'Include rows with in-flight tracked actions.', schema: stringSchema },
      { name: 'winnability-class', in: 'query', description: 'Filter by winnability: "ownable" or "ceded".', schema: stringSchema },
      { name: 'ownable', in: 'query', description: 'Convenience alias for winnability-class=ownable when "true".', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Targets returned.', 'ContentTargetsResponseDto'),
      400: errorResponse('Invalid limit or winnability-class.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/content/dismissals',
    summary: 'List content-target dismissals for a project',
    description:
      'Returns every persisted "mark addressed" record for the project. Each row is `{targetRef, addressedUrl?, note?, dismissedAt}`. Content reads filter out any opportunity whose `targetRef` appears here; un-dismiss via `DELETE`.',
    tags: ['content'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Dismissals returned.', 'ContentTargetDismissalsResponseDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/content/dismissals',
    summary: 'Mark a content opportunity as addressed',
    description:
      'Persists a dismissal for one content recommendation, identified by its stable `targetRef` (the value `ContentTargetRowDto.targetRef` exposes — hashed from project + query + action + targetPage by `computeTargetRef`). Idempotent upsert: re-dismissing the same ref overwrites `addressedUrl`/`note` and refreshes `dismissedAt`. The row drops off the content endpoints on the next read.',
    tags: ['content'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['targetRef'],
            properties: {
              targetRef: stringSchema,
              addressedUrl: stringSchema,
              note: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Dismissal saved.', 'ContentTargetDismissalDto'),
      400: errorResponse('Invalid request body.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/content/dismissals/{targetRef}',
    summary: 'Un-dismiss a content opportunity',
    description:
      'Removes a persisted dismissal. The recommendation reappears in content reads if the orchestrator still surfaces it. 404 if no dismissal exists for that `(project, targetRef)`.',
    tags: ['content'],
    parameters: [
      nameParameter,
      { name: 'targetRef', in: 'path', required: true, description: 'Stable hash from ContentTargetRowDto.targetRef.', schema: stringSchema },
    ],
    responses: {
      204: { description: 'Dismissal removed.' },
      404: errorResponse('Project or dismissal not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/content/recommendations/{targetRef}/analysis',
    summary: 'Get cached LLM explanation for a content recommendation',
    description:
      'Returns the most recent cached LLM-generated rationale + recommended next steps for one content recommendation, or 404 if none exists. Use this to read an already-analyzed recommendation without repeating the LLM call. Use `POST /analyze` to generate one (idempotent — POST returns the cached row if present).',
    tags: ['content'],
    parameters: [
      nameParameter,
      { name: 'targetRef', in: 'path', required: true, description: 'Stable hash from ContentTargetRowDto.targetRef.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Cached explanation.', 'RecommendationExplanationDto'),
      404: errorResponse('No cached explanation for this targetRef yet.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/content/recommendations/{targetRef}/analyze',
    summary: 'Generate (or fetch cached) LLM explanation for a recommendation',
    description:
      'Returns an LLM-generated rationale + recommended next steps for one content recommendation. Cached per (project, targetRef, promptVersion) — repeat calls without `forceRefresh` return the cached row free. Uses the `analyze` capability tier on the project\'s configured agent provider (Claude → sonnet, OpenAI → mini, Gemini → flash, Zai → turbo). Pass `provider` to force a specific one; pass `model` to override the tier\'s default within that provider.',
    tags: ['content'],
    parameters: [
      nameParameter,
      { name: 'targetRef', in: 'path', required: true, description: 'Stable hash from ContentTargetRowDto.targetRef.', schema: stringSchema },
    ],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              provider: stringSchema,
              model: stringSchema,
              forceRefresh: { type: 'boolean' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Explanation generated or returned from cache.', 'RecommendationExplanationDto'),
      400: errorResponse('Invalid request body or unknown provider.'),
      404: errorResponse('Project not found or targetRef does not match any current recommendation.'),
      503: errorResponse('No AI provider configured for this project.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/content/recommendations/{targetRef}/brief',
    summary: 'Get cached structured content brief for a recommendation',
    description:
      'Returns the cached structured brief (`{targetQuery, winnabilityClass, angle, whyWinnable, schemaHookup, controllableSurfaceRationale}`) for one content recommendation at the current prompt version, or 404 if none exists. Cache-only read from the dedicated recommendation_briefs table — never collides with the prose explanation. Use `POST /brief` to synthesize one.',
    tags: ['content'],
    parameters: [
      nameParameter,
      { name: 'targetRef', in: 'path', required: true, description: 'Stable hash from ContentTargetRowDto.targetRef.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Cached brief.', 'RecommendationBriefDto'),
      404: errorResponse('No cached brief for this targetRef yet.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/content/recommendations/{targetRef}/brief',
    summary: 'Synthesize (or fetch cached) a structured content brief',
    description:
      'Synthesizes a STRUCTURED content brief for one recommendation, reusing the `analyze` capability tier. GATED to `ownable` targets — a `ceded` head term (cited surface dominated by aggregators/editorial) is rejected with 400 before any LLM call. Cached per (project, targetRef, promptVersion) in a dedicated table; repeat calls without `forceRefresh` return the cached row free. Pass `provider`/`model` to override.',
    tags: ['content'],
    parameters: [
      nameParameter,
      { name: 'targetRef', in: 'path', required: true, description: 'Stable hash from ContentTargetRowDto.targetRef.', schema: stringSchema },
    ],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              provider: stringSchema,
              model: stringSchema,
              forceRefresh: { type: 'boolean' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Brief synthesized or returned from cache.', 'RecommendationBriefDto'),
      400: errorResponse('Invalid request body, unknown provider, or target is ceded (not winnable).'),
      404: errorResponse('Project not found or targetRef does not match any current recommendation.'),
      503: errorResponse('No AI provider configured for this project.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/content/domain-classifications',
    summary: 'List per-domain cited-surface classifications',
    description:
      'Returns every cited-surface domain classification discovery has produced for the project (`{domain, competitorType, hits, updatedAt}`), ranked by recurrence. This is the read surface behind the winnabilityClass winnability gate; running discovery improves coverage.',
    tags: ['content'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Classifications returned.', 'DomainClassificationsResponseDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/content/sources',
    summary: 'URL-level competitive grounding-source map per query',
    description:
      'Returns one row per blog-shaped query containing the grounding URLs the LLM cited. Distinguishes our domain (isOurDomain) from competitor URLs (isCompetitor). Pure DB read — canonry surfaces URLs but never fetches them.',
    tags: ['content'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Sources returned.', 'ContentSourcesResponseDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/content/gaps',
    summary: 'Queries where competitors are cited but you are not',
    description:
      'Returns gap rows ranked by miss rate then by competitor count. Excludes queries with no competitor citations and queries where our cited rate is 100%.',
    tags: ['content'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Gaps returned.', 'ContentGapsResponseDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/project-overviews',
    summary: 'Read overviews in project-list order for all projects visible to this credential',
    tags: ['intelligence'],
    parameters: [
      { name: 'location', in: 'query', description: 'Location label to include.', schema: stringSchema },
      { name: 'since', in: 'query', description: 'Include runs at or after this ISO timestamp.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Project overviews with a named error for each failed project.', 'ProjectOverviews'),
      400: errorResponse('Invalid time filter.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/overview-summary',
    summary: 'Get stored portfolio metrics and changes for one project',
    description:
      'Returns the same class-separated mention and citation coverage, competitor pressure, provider coverage, sentiment and What changed as the full overview. Includes the citation status used in the project list. Omits project-detail evidence, history, integration scores and suggestions. Reads stored data only for Simple and Advanced projects.',
    tags: ['intelligence'],
    parameters: [
      nameParameter,
      { name: 'location', in: 'query', description: 'Location label to include.', schema: stringSchema },
      { name: 'since', in: 'query', description: 'Include runs at or after this ISO timestamp.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Overview summary returned.', 'ProjectOverviewSummaryDto'),
      400: errorResponse('Invalid time filter.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/overview',
    summary: 'Get a composite overview of project health',
    description:
      'Bundles project info, latest run, top undismissed insights, health, independent mention and citation coverage, query-basket comparability, and separate mention/citation movement over the shared query cohort. queryClassScope labels queryCounts, scores (except mentionShare), transitions and the movement fields as pooling branded and non-brand. Answers from an engine that returns no sources (a local model) are not measured for citation: every cited figure leaves them out of numerator and denominator and reports them in `citationNotMeasured` / `citationNotMeasuredQueries`, and a cited rate with nothing measured is null. whatChanged is the dashboard\'s "What changed": the queries that lost or gained a mention and those that lost or gained a citation in the latest check (each query once per direction, the two signals counted apart; a query can lose on one engine and gain on another), the AI Visibility runs in progress (probes excluded), and the rows the dashboard lists. Simple projects compare each engine\'s answer with its previous check of the same query and location; Advanced projects compare each Property\'s answer with the comparable previous sweep. competitorNames is what every dashboard page calls each competitor: the name someone saved, else the one AI answers use, else its full address. Designed for the "how is project X doing?" question so agents can answer in one call.',
    tags: ['intelligence'],
    parameters: [
      nameParameter,
      { name: 'location', in: 'query', description: 'Location label to include.', schema: stringSchema },
      { name: 'since', in: 'query', description: 'Include runs at or after this ISO timestamp.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Overview returned.', 'ProjectOverviewDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/search',
    summary: 'Full-text search across project evidence',
    description:
      'SQLite FTS5 full-text search (BM25-ranked) across query snapshots (Simple and Custom portfolios with per-Property attribution), intelligence insights, ad-hoc research queries, social mentions, and deduplicated Google Business Profile reviews. Defaults to `snapshot,insight` when `kinds` is omitted for compatibility with existing clients; pass `kinds=all` or a comma-separated list to include `research`, `social`, and `review`. Supports Custom-portfolio scoping via `targetKey`, `marketKey`, `provider`, and `queryClass`. Answers from probe runs are returned too, each with `probe: true`: no tracked figure counts a probe, so leave those hits out before counting answers.',
    tags: ['intelligence'],
    parameters: [
      nameParameter,
      { name: 'q', in: 'query', required: true, description: 'Search query (>= 2 chars; supports multi-word, stemming, diacritics, and "quoted phrases").', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Max combined hits (1-50, default 25).', schema: stringSchema },
      { name: 'kinds', in: 'query', description: 'Optional comma-separated hit kinds (`snapshot,insight,research,social,review` or `all`). Defaults to `snapshot,insight` when omitted.', schema: stringSchema },
      { name: 'targetKey', in: 'query', description: 'Optional Custom-portfolio Property/Target key to scope hits and attribute snapshot citationState to that Property.', schema: stringSchema },
      { name: 'marketKey', in: 'query', description: 'Optional Custom-portfolio reporting-scope market key.', schema: stringSchema },
      { name: 'provider', in: 'query', description: 'Optional provider filter (e.g. openai, gemini, claude, perplexity).', schema: stringSchema },
      { name: 'queryClass', in: 'query', description: 'Optional query class filter (`branded` or `non-brand`).', schema: { type: 'string', enum: ['branded', 'non-brand'] } },
    ],
    responses: {
      200: jsonResponse('Search hits returned.', 'ProjectSearchResponseDto'),
      400: errorResponse('Query string missing/too short, repeated parameter, or invalid filter.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/doctor',
    summary: 'Run global health checks',
    description:
      'Runs all global-scope checks (provider keys, etc.). Use ?check=<id> or ?check=<prefix>* (comma-separated) to filter. Returns a structured DoctorReport with per-check status, code, summary, remediation, and details.',
    tags: ['doctor'],
    parameters: [
      {
        name: 'reportMonth',
        in: 'query',
        description: 'Report month YYYY-MM (not future). Omit for this month plus the previous month through UTC day 3. Read selection only; no writes or provider calls by report checks.',
        schema: { type: 'string', pattern: '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$' },
      },
      {
        name: 'check',
        in: 'query',
        description: 'Optional comma-separated list of check IDs or wildcard prefixes (e.g. "config.*").',
        schema: stringSchema,
      },
    ],
    responses: {
      200: jsonResponse('Doctor report returned.', 'DoctorReportDto'),
      400: errorResponse('Invalid report month.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/mcp/profile',
    summary: 'Read the authenticated MCP connection profile',
    description: 'Identifies the named account within this configured MCP resource and its effective instance-wide read scope. Accepts MCP-audience OAuth tokens without granting access to other REST routes. Direct API keys without a named account are refused.',
    tags: ['mcp'],
    responses: {
      200: jsonResponse('Authenticated MCP connection profile.', 'McpProfileDto'),
      401: errorResponse('Authentication required or invalid.'),
      403: errorResponse('An instance-wide named account with read scope is required.'),
      501: errorResponse('MCP OAuth resource is not configured.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/status',
    summary: 'Read stored integration status',
    description: 'Reads stored synchronization state for every visible project. This endpoint performs no provider calls and does not run or write doctor checks.',
    tags: ['status'],
    parameters: [
      { name: 'project', in: 'query', description: 'Optional project name.', schema: stringSchema },
      { name: 'problems', in: 'query', description: 'When true, return only projects and integrations with a problem.', schema: booleanSchema },
    ],
    responses: {
      200: jsonResponse('Stored status returned.', 'InstanceStatusDto'),
      403: errorResponse('Project is outside the API key scope.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/answerability',
    summary: 'Check which stored evidence can answer a question',
    description: 'Lists each evidence signal Canonry can hold for the project (AI answers, sentiment, Search Console, GA4, Bing, server-side traffic, Business Profile, Agent Readiness, SEO estimates, backlinks, ChatGPT ads, Google Ads, Tag Manager) with what it answers, whether it is set up and current (`ready`, `stale`, `failing`, `empty`, `not-set-up`), the dates it holds, the MCP tools that read it, and the next step when it is not ready. With `from` and `to`, each signal also says how much of that period it covers: a daily series names the missing days, a series of checks counts the checks inside it. Read from stored data only: no provider call, doctor check or write. Connection and sync state come from the same readers as `GET /status`. A question no listed signal covers has no Canonry data.',
    tags: ['status'],
    parameters: [
      nameParameter,
      { name: 'from', in: 'query', description: 'First day of the period, YYYY-MM-DD, inclusive. Requires `to`.', schema: stringSchema },
      { name: 'to', in: 'query', description: 'Last day of the period, YYYY-MM-DD, inclusive. Requires `from`.', schema: stringSchema },
      { name: 'signals', in: 'query', description: 'Comma-separated signal ids to return; every signal when omitted.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Answerability returned.', 'AnswerabilityDto'),
      400: errorResponse('Invalid period or unknown signal.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/doctor',
    summary: 'Run project health checks',
    description:
      'Runs project-scoped checks (Google auth, GA auth, etc.). Use ?check=<id> or ?check=<prefix>* (comma-separated) to filter — e.g. ?check=google.* for just Google auth checks. Returns a structured DoctorReport.',
    tags: ['doctor'],
    parameters: [
      nameParameter,
      {
        name: 'reportMonth',
        in: 'query',
        description: 'Report month YYYY-MM (not future). Omit for this month plus the previous month through UTC day 3. Read selection only; no writes or provider calls by report checks.',
        schema: { type: 'string', pattern: '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$' },
      },
      {
        name: 'check',
        in: 'query',
        description: 'Optional comma-separated list of check IDs or wildcard prefixes (e.g. "google.auth.*").',
        schema: stringSchema,
      },
    ],
    responses: {
      200: jsonResponse('Doctor report returned.', 'DoctorReportDto'),
      400: errorResponse('Invalid report month.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/backlinks/status',
    summary: 'Get the Common Crawl DuckDB plugin install status',
    description:
      'Reports whether @duckdb/node-api is installed in the local plugin dir. Returns MISSING_DEPENDENCY (422) on deployments that cannot host the plugin (e.g. the cloud API).',
    tags: ['backlinks'],
    responses: {
      200: jsonResponse('Install status returned.', 'BacklinksInstallStatusDto'),
      422: errorResponse('Backlinks feature is not available on this deployment.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/backlinks/install',
    summary: 'Install the @duckdb/node-api plugin',
    description:
      'Idempotently installs DuckDB into the canonry plugin dir. Returns MISSING_DEPENDENCY (422) when the host cannot perform the install.',
    tags: ['backlinks'],
    responses: {
      200: jsonResponse('Installed (or already present).', 'BacklinksInstallResultDto'),
      422: errorResponse('Backlinks feature is not available on this deployment.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/backlinks/syncs',
    summary: 'Queue a workspace-wide Common Crawl release sync',
    description:
      'Creates a `cc_release_syncs` row and fires the sync callback. Idempotent: an existing in-flight row for the same release is returned. When `release` is omitted, the server auto-discovers the latest available Common Crawl release.',
    tags: ['backlinks'],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              release: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Existing in-flight sync returned.', 'CcReleaseSyncDto'),
      201: jsonResponse('Sync queued.', 'CcReleaseSyncDto'),
      400: errorResponse('Invalid release id.'),
      422: errorResponse('Backlinks feature is not available on this deployment.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/backlinks/syncs',
    summary: 'List Common Crawl release syncs',
    description: 'Returns syncs ordered by updatedAt DESC — re-queued rows surface ahead of untouched newer rows.',
    tags: ['backlinks'],
    responses: {
      200: jsonArrayResponse('Sync history returned.', 'CcReleaseSyncDto'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/backlinks/syncs/latest',
    summary: 'Get the most recently-updated Common Crawl release sync',
    tags: ['backlinks'],
    responses: {
      // Returns CcReleaseSyncDto | null
      200: rawJsonResponse('Latest sync returned, or null when no sync exists.', {
        oneOf: [{ $ref: '#/components/schemas/CcReleaseSyncDto' }, { type: 'null' }],
      }),
    },
  },
  {
    method: 'get',
    path: '/api/v1/backlinks/releases',
    summary: 'List cached Common Crawl releases on the local filesystem',
    tags: ['backlinks'],
    responses: {
      200: jsonArrayResponse('Cached release metadata returned.', 'CcCachedRelease'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/backlinks/latest-release',
    summary: 'Auto-discover the latest available Common Crawl hyperlinkgraph release',
    description:
      'Probes Common Crawl by HEAD-checking quarterly release slugs and returns the newest one published. The local server caches the result for ~5 minutes so repeated calls do not hammer Common Crawl.',
    tags: ['backlinks'],
    responses: {
      200: rawJsonResponse('Latest available release, or null when no candidate slug responded.', {
        oneOf: [{ $ref: '#/components/schemas/CcAvailableRelease' }, { type: 'null' }],
      }),
      422: errorResponse('Backlinks feature is not available on this deployment.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/backlinks/cache/{release}',
    summary: 'Prune a cached Common Crawl release',
    tags: ['backlinks'],
    parameters: [
      {
        name: 'release',
        in: 'path',
        required: true,
        description: 'Release id (e.g. cc-main-2026-jan-feb-mar).',
        schema: stringSchema,
      },
    ],
    responses: {
      // TODO: Add `BacklinksCachePruneResultDto` Zod schema in contracts.
      200: rawJsonResponse('Cache pruned.', looseObjectSchema),
      400: errorResponse('Invalid release id.'),
      422: errorResponse('Backlinks feature is not available on this deployment.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/backlinks/extract',
    summary: 'Extract backlinks for a single project from a cached release',
    description:
      'Creates a `runs` row with kind="backlink-extract" and fires the extract callback. Defaults to the most recent ready release when `release` is omitted.',
    tags: ['backlinks'],
    parameters: [nameParameter],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              release: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      201: jsonResponse('Extract run queued.', 'RunDto'),
      400: errorResponse('Invalid release id.'),
      404: errorResponse('Project not found.'),
      422: errorResponse('Backlinks feature is not available on this deployment.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/backlinks/summary',
    summary: 'Get the latest backlink summary for a project',
    tags: ['backlinks'],
    parameters: [
      nameParameter,
      excludeBacklinkCrawlersParameter,
      { name: 'release', in: 'query', description: 'Release id filter.', schema: stringSchema },
      { name: 'source', in: 'query', description: 'Stored source. Common Crawl is active; bing-webmaster is historical-only.', schema: stringSchema },
    ],
    responses: {
      200: rawJsonResponse('Summary returned, or null when no backlinks exist.', {
        oneOf: [{ $ref: '#/components/schemas/BacklinkSummaryDto' }, { type: 'null' }],
      }),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/backlinks/domains',
    summary: 'Paginate backlink domains for a project',
    tags: ['backlinks'],
    parameters: [
      nameParameter,
      excludeBacklinkCrawlersParameter,
      { name: 'release', in: 'query', description: 'Release id filter.', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Max results (1-500).', schema: stringSchema },
      { name: 'offset', in: 'query', description: 'Pagination offset.', schema: stringSchema },
      { name: 'source', in: 'query', description: 'Stored source. Common Crawl is active; bing-webmaster is historical-only.', schema: stringSchema },
      { name: 'q', in: 'query', description: 'Case-insensitive substring filter on linkingDomain.', schema: stringSchema },
      { name: 'change', in: 'query', description: 'Diff against the previous release of the same source (returns empty when no previous release exists).', schema: { type: 'string', enum: ['all', 'new', 'gone'] } },
    ],
    responses: {
      200: jsonResponse('Domain list returned.', 'BacklinkListResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/backlinks/history',
    summary: 'Get per-release backlink summaries for a project',
    tags: ['backlinks'],
    parameters: [
      nameParameter,
      { name: 'source', in: 'query', description: 'Stored source. Common Crawl is active; bing-webmaster is historical-only.', schema: stringSchema },
    ],
    responses: {
      200: jsonArrayResponse('History returned oldest-first by queriedAt.', 'BacklinkHistoryEntry'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/backlinks/sources',
    summary: 'Report per-source backlink availability for a project',
    description:
      'Returns Common Crawl readiness plus any inert historical source data retained from older Canonry versions.',
    tags: ['backlinks'],
    parameters: [
      nameParameter,
      excludeBacklinkCrawlersParameter,
    ],
    responses: {
      200: jsonResponse('Per-source availability returned.', 'BacklinkSourcesResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/traffic/connect/cloud-run',
    summary: 'Connect a Cloud Run traffic source',
    description:
      'Connects Cloud Run logs with the credential saved for this project and target. When a key is needed, the error includes the dashboard setup path and a link when the public origin is known. Set startFromNow to collect only new logs. The same target keeps its sync position. Changing targets archives the old source and starts a separate history.',
    tags: ['traffic'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/TrafficConnectCloudRunRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Traffic source DTO returned.', 'TrafficSourceDto'),
      400: errorResponse('Invalid Cloud Run connection request.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/traffic/connect/wordpress',
    summary: 'Connect a WordPress traffic-logger source',
    description:
      'Probes the WordPress traffic-logger plugin endpoint with the supplied Application Password (single page, `limit=1`) before persisting. On success, stores the credential in `~/.canonry/config.yaml` and creates / updates the project\'s active WordPress `traffic_sources` row. Changing `baseUrl` archives the old source lineage and creates a fresh source so historical rollups cannot mix across endpoints. A probe failure (HTTP 4xx/5xx, network error) surfaces as 502 with the upstream status in the message so the caller learns about a bad credential up front instead of at the first sync.',
    tags: ['traffic'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['baseUrl', 'username', 'applicationPassword'],
            properties: {
              baseUrl: { ...stringSchema, description: 'Absolute base URL of the WordPress site (e.g. `https://example.com`).' },
              username: { ...stringSchema, description: 'WordPress username paired with the Application Password.' },
              applicationPassword: { ...stringSchema, description: 'WordPress Application Password (raw; the server base64-encodes it for Basic auth).' },
              displayName: stringSchema,
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Traffic source DTO returned.', 'TrafficSourceDto'),
      400: errorResponse('Invalid WordPress connection request.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('WordPress plugin endpoint probe failed (bad credentials, unreachable host, etc.).'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/traffic/connect/vercel',
    summary: 'Connect a Vercel traffic source',
    description:
      'Probes Vercel\'s internal `request-logs` endpoint with the supplied personal access token (single page, 60-minute window) before persisting. On success, stores the token in `~/.canonry/config.yaml` and creates / updates the project\'s active Vercel `traffic_sources` row. A probe failure (bad token, wrong project / team id, unreachable host) surfaces as 502 with the upstream status in the message so the caller learns about it up front instead of at the first sync. The project id, team id, and environment are stored as non-secret config on the row; only the personal access token lives in the credential file.',
    tags: ['traffic'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['projectId', 'teamId', 'token'],
            properties: {
              projectId: { ...stringSchema, description: 'Vercel project id (e.g. `prj_...`) — from the Vercel dashboard or `.vercel/project.json`.' },
              teamId: { ...stringSchema, description: 'Vercel team or account id: the org that owns the project (`orgId` in `.vercel/project.json`).' },
              token: { ...stringSchema, description: 'Vercel personal access token. Stored in `~/.canonry/config.yaml`, never the DB or response.' },
              environment: { type: 'string', enum: ['production', 'preview'], description: 'Which deployment environment\'s request logs to pull. Default: `production`.' },
              displayName: stringSchema,
              privatePaths: { type: 'array', maxItems: 50, items: stringSchema, description: 'Path prefixes whose detail is never stored, such as `/checkout`: a request below one is kept as `/checkout/*`, with only `utm_*` left of its query. The longest prefix wins. Omitted on a reconnect, the stored list stays; an empty list clears it. Applies to requests pulled from then on.' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Traffic source DTO returned.', 'TrafficSourceDto'),
      400: errorResponse('Invalid Vercel connection request.'),
      404: errorResponse('Project not found.'),
      502: errorResponse('Vercel request-logs endpoint probe failed (bad token, wrong project / team id, unreachable host, etc.).'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/traffic/connect/cloudflare',
    summary: 'Connect a Cloudflare Worker traffic source',
    description:
      'Creates or updates a Cloudflare `direct-push` or `queue-pull` traffic source and returns a secret-free ES-module Worker plus Wrangler configuration. The Worker verifies Web Bot Auth for supported agents without changing site access. Regenerate and redeploy existing Workers to enable it. Direct bearer/HMAC credentials and the Queue API token remain in Canonry\'s local credential store; none appears in source, TOML, DB config, response, or MCP output. Reconnect is idempotent by source mode. A different mode is staged paused when another project traffic source is active, and requires the explicit activation operation after deployment. Wrangler deploys the Worker without a route; the operator attaches the exact site route manually with Request limit failure mode set to Fail open.',
    tags: ['traffic'],
    parameters: [nameParameter],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/TrafficConnectCloudflareRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Connect response with generated Worker script.', 'TrafficConnectCloudflareResponse'),
      400: errorResponse('Invalid Cloudflare connection request or credential storage not configured.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/traffic/cloudflare/ingest',
    summary: 'Ingest a batch of Cloudflare Worker events',
    description:
      'Direct-push protocol endpoint. The customer Worker sends selected edge-event batches authenticated by a per-source bearer and HMAC-SHA256 over `${timestamp}.${canonicalJson(payload)}`; object keys are sorted recursively before signing. Optional webBotAuth records the signing origin and key thumbprint verified by the Worker. The global cnry_* bearer does not apply. Headers: `Authorization: Bearer <per-source-token>`, `X-Canonry-Timestamp` (unix seconds), `X-Canonry-Signature` (hex HMAC), `X-Canonry-Source-Id`, and `X-Canonry-Worker-Version`. Authentication completes before project resolution and every auth/path/source mismatch returns the same 401. Accepted event ids are claimed durably in the same transaction as shared crawler, user-fetch, and paid/organic referral rollups.',
    tags: ['traffic'],
    auth: false,
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/CloudflareWorkerIngestRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse(
        'Ingest acknowledged; droppedEvents includes normalization failures, durable-receipt duplicates and requests inside a span an access-log import of the project already read. aiUserFetchBrowserNonPageHits counts browser-agent requests other than page loads, which no bucket holds.',
        'CloudflareWorkerIngestResponse',
      ),
      400: errorResponse('Invalid ingest payload.'),
      401: errorResponse('Authentication failed (bearer, signature, timestamp, or source id mismatch).'),
      413: errorResponse('The ingest payload exceeds 256 KiB.'),
      429: errorResponse('The per-IP or authenticated-source ingest request budget was exceeded.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/traffic/import',
    summary: 'Import AI traffic from web server access-log lines',
    description:
      'Reads raw access-log lines in nginx `combined` / Apache Combined Log Format into the project\'s `generic-log` traffic source, created on the first import (staged when another source records the project\'s traffic, connected or in error after a failed sync; activate it to import). Every parsed line goes through the shared classifier and IP verification. Access logs lack the signed request data needed for Web Bot Auth. Lines with AI evidence (crawlers, AI user fetches, AI referrals, unrecognized agents) are stored in the same hourly rollups; Canonry self traffic and lines without AI evidence are counted in no rollup, though the pages a visitor sees after arriving from an AI engine are kept in their journey, as a live source keeps them. Each line\'s fingerprint is claimed in the project\'s import ledger in the same transaction, so importing a file again, or an overlapping rotated file, never counts a request twice (`linesDuplicate`). Requests another of the project\'s sources (not a log import) already counted, in a UTC hour it has rollups for and at or before its `lastSyncedAt`, are left to that source (`linesCoveredByOtherSource`); in turn, a pulled source that later syncs or backfills over the span of an hour the log read leaves those requests to the log. A request that reads no line creates no source (`sourceId` null when the project has none). Lines that cannot be read are counted by reason (`issueCounts`) and skipped, never failing the request. At most 5,000 lines and 1 MiB of text per request; send a longer file in parts, keeping lines that share a timestamp in one request so identical lines keep their fingerprints. The source\'s `lastSyncedAt` becomes the newest request time read, never later than the import (`recordedThrough`); a line timed more than a day ahead is skipped (`future-timestamp`).',
    tags: ['traffic'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/TrafficLogImportRequest' },
        },
      },
    },
    responses: {
      200: jsonResponse('Lines read; counts of imported, duplicate and skipped lines returned.', 'TrafficLogImportResponse'),
      400: errorResponse('Invalid request, more than 5,000 lines or 1 MiB of text (`traffic-log-import-too-large`), a project domain with no host (`project-domain-has-no-host`), or the project\'s access-log source is staged (`traffic-log-source-staged`): another source records the project\'s traffic, or the log source is paused.'),
      404: errorResponse('Project not found.'),
      413: errorResponse('The request body exceeds 7 MiB.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/traffic/sources/{id}/activate',
    summary: 'Activate a staged traffic source',
    description:
      'Explicit single-team cutover. Atomically pauses every sibling project traffic source and connects the selected Cloudflare, Cloud Run, WordPress, or Vercel source after validating its local credential. Pull delivery creates or repoints the one project traffic-sync schedule; Cloudflare direct push removes it. Deployment and provider-side routing remain separate operator actions.',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'id', in: 'path', required: true, description: 'Staged traffic source ID.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Activated traffic source DTO returned.', 'TrafficSourceDto'),
      400: errorResponse('Source is archived, unsupported, or cannot be activated.'),
      404: errorResponse('Project or traffic source not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/traffic/sources/{id}/sync',
    summary: 'Trigger a sync run for a traffic source',
    description:
      'Pulls from the selected Cloud Run, WordPress, Vercel, or Cloudflare Queue source, classifies crawler hits / user fetches / AI-referral sessions, and commits hourly buckets plus a bounded sample tail. WordPress uses a fixed half-open `[since, until)` window and a source lease; its first or idle sync defaults to the plugin maximum retention horizon (365d) unless `sinceMinutes` is supplied. Queue pull also uses a durable source lease and acknowledges each Cloudflare message only after its event receipts and rollups commit.',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'id', in: 'path', required: true, description: 'Traffic source ID.', schema: stringSchema },
    ],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              sinceMinutes: { ...integerSchema, description: 'Optional lookback for time-window sources. Defaults are adapter-specific; a new or idle WordPress source uses 365d to cover the plugin’s maximum configurable retention. Cloudflare Queue pull ignores it.' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Sync summary returned.', 'TrafficSyncResponse'),
      400: errorResponse('Invalid sync request or missing credentials.'),
      409: errorResponse('Another WordPress or Queue sync currently owns the source lease.'),
      404: errorResponse('Project or traffic source not found.'),
      502: errorResponse('Upstream pull, acknowledgement, or credential resolution failed.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/traffic/sources/{id}/backfill',
    summary: 'Reclassify historical traffic-source logs',
    description:
      'Async one-shot reclassification: pulls the last `days` of events, classifies them with current rules, and replaces hourly rollup buckets plus the sample slice in that window inside one transaction. Adapter limits apply (Cloud Logging `_Default` is typically 30d; request payloads are capped at 90d). Generic replace backfill supports `cloud-run` and `vercel`. WordPress is always rejected because its retained event feed cannot prove it covers every bucket; use a retention-aware repair that explicitly declares any unrecoverable span. Returns immediately with `{ runId, status: "running" }`; poll `GET /runs/{id}` for completion. lastSyncedAt only advances forward.',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'id', in: 'path', required: true, description: 'Traffic source ID.', schema: stringSchema },
    ],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              days: { ...integerSchema, description: 'Lookback window in days (default 30, capped by the adapter; generic WordPress replace backfill is unavailable).' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Backfill submitted; poll the returned runId for completion.', 'TrafficBackfillResponse'),
      400: errorResponse('Invalid backfill request or missing credentials.'),
      404: errorResponse('Project or traffic source not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/traffic/sources/{id}/reset',
    summary: 'Advance lastSyncedAt to NOW and clear the error state',
    description:
      'Operator recovery: advances `lastSyncedAt` to NOW, sets `status` back to `connected`, and clears `last_error`. WordPress resets also clear `last_cursor` and the pending-window marker, then record an unrecovered skip through the reset instant so the next drain cannot combine an old cursor with a new window. That prevents replay but is not a historical repair. Generic WordPress replace-mode backfill is unavailable because the plugin feed cannot prove retained coverage; record the skipped span with `POST /traffic/sources/{id}/declare-gap` once it cannot be recovered. Common trigger: an idle Vercel/Cloud Run source whose `lastSyncedAt` has aged past upstream retention (`request-logs` ~14d, Cloud Logging 30d) and now throws on every sync. `advanceToNow: true` is required (no implicit reset). Archived sources are rejected with 400 — re-connect them via the appropriate `traffic/connect/*` endpoint instead.',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'id', in: 'path', required: true, description: 'Traffic source ID.', schema: stringSchema },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['advanceToNow'],
            properties: {
              advanceToNow: { type: 'boolean', enum: [true], description: 'Must be `true` — explicit gate against accidental resets.' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Source reset; lastSyncedAt advanced to NOW.', 'TrafficSourceDetailDto'),
      400: errorResponse('Missing or invalid `advanceToNow` flag, or the source is archived.'),
      404: errorResponse('Project or traffic source not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/traffic/sources/{id}/declare-gap',
    summary: 'Record a source\'s unrecovered skip as lost and clear it',
    description:
      'Records the span a source skipped, through `skippedThroughAt`, as data that cannot be recovered, clears the marker so the `traffic.sync-lag.unrecovered-skip` doctor check passes, and writes a `traffic.source.gap-declared` audit entry with the span. Rollups are untouched. Meant for WordPress, whose plugin feed cannot prove a historical repair, and for any source whose provider no longer retains the span; a recoverable gap should be backfilled instead. `skippedThroughAt` must repeat the current marker exactly, so a newer skip recorded since the operator looked is refused, not cleared.',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'id', in: 'path', required: true, description: 'Traffic source ID.', schema: stringSchema },
    ],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['skippedThroughAt'],
            properties: {
              skippedThroughAt: { type: 'string', description: 'The source\'s current `skippedThroughAt`, exactly as read.' },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Gap recorded; the source no longer reports an unrecovered skip.', 'TrafficSourceDetailDto'),
      400: errorResponse('No gap is recorded, or `skippedThroughAt` does not match the current one.'),
      404: errorResponse('Project or traffic source not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/traffic/sources',
    summary: 'List non-archived traffic sources for a project',
    tags: ['traffic'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Source list returned.', 'TrafficSourceListResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/traffic/status',
    summary: 'List non-archived traffic sources with last-24h totals and the latest sync run for each',
    description:
      'Single-call composite for the `canonry traffic status` view: same shape as `GET /traffic/sources/{id}` but returned as `{ sources: TrafficSourceDetailDto[] }` for every non-archived source. Lets agents and the dashboard avoid an N+1 fan-out.',
    tags: ['traffic'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Status returned.', 'TrafficStatusResponse'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/traffic/sources/{id}',
    summary: 'Get a single traffic source with last-24h totals and the latest sync run',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'id', in: 'path', required: true, description: 'Traffic source ID.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Source detail returned.', 'TrafficSourceDetailDto'),
      404: errorResponse('Project or source not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/traffic/referral-assessment',
    summary: 'Assess stored AI-referral bursts without changing headline counts',
    description: 'DB-only project/source assessment for Simple and Advanced portfolios. No Property, Target or market attribution exists in these traffic rows. Groups countable stored hits by source, product, normalized path and UTC hour. Threshold-qualified hits remain suspected, never confirmed automation. The adjusted estimate is separate from raw totals. The observed GA quotient is descriptive and rounded to 2 decimals; complete matching coverage and GA timezone are unavailable. GA reads observed-zero only when the window lies inside the latest GA sync window and that sync stored no AI referral row for it; otherwise absent GA rows are missing. Window/source are selection identity; thresholds and evidence limit are read-time tuning with no saved result or reuse.',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'startDate', in: 'query', required: true, description: 'Inclusive UTC calendar date, YYYY-MM-DD.', schema: stringSchema },
      { name: 'endDate', in: 'query', required: true, description: 'Inclusive UTC calendar date; window must be 1 to 366 days.', schema: stringSchema },
      { name: 'sourceId', in: 'query', description: 'Project-owned traffic source ID.', schema: stringSchema },
      { name: 'burstThreshold', in: 'query', description: 'Minimum countable stored hits in one grouped hour, default 100 (uncalibrated review trigger).', schema: { type: 'integer', minimum: 1, maximum: 1000000 } },
      { name: 'ratioThreshold', in: 'query', description: 'Descriptive observed-quotient threshold, default 3; never asserts comparable coverage.', schema: { type: 'number', minimum: 1, maximum: 1000 } },
      { name: 'limit', in: 'query', description: 'Maximum candidate group details (one source, product, normalized path and UTC hour each), default 100; full totals are never truncated.', schema: { type: 'integer', minimum: 1, maximum: 500 } },
    ],
    responses: {
      200: jsonResponse('Referral assessment with raw totals, candidate evidence, adjusted estimate and coverage limits.', 'ReferralAssessment'),
      400: errorResponse('Invalid or unsupported selection.'),
      404: errorResponse('Project or source not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/traffic/samples',
    summary: 'Read a stored sampled tail of server-side traffic evidence',
    description: 'Stored rows only, with 30-day retention. Samples are not visits or sessions. Default kind excludes unknown traffic. A browser agent\'s AI user fetch sample carries classifier.aiUserFetch.requestKind: unless it is likely fake, only a page sample was counted as an AI user fetch. Project/source attribution only for Simple and Advanced projects. Signed-in viewers and embedded dashboards cannot read samples. API read keys retain normal project scope. No provider calls or writes.',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'kind', in: 'query', description: 'Default all includes classified samples only.', schema: { type: 'string', enum: ['crawler', 'ai-user-fetch', 'ai-referral', 'unknown', 'all'] } },
      { name: 'sourceId', in: 'query', description: 'Restrict to a traffic source in this project.', schema: stringSchema },
      { name: 'since', in: 'query', description: 'Inclusive ISO timestamp, default 24 hours before until.', schema: stringSchema },
      { name: 'until', in: 'query', description: 'Inclusive ISO timestamp, default now.', schema: stringSchema },
      { name: 'path', in: 'query', description: 'Literal normalized path prefix.', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Page size, default 100.', schema: { type: 'integer', minimum: 1, maximum: 500 } },
      { name: 'offset', in: 'query', description: 'Rows to skip, default 0.', schema: { type: 'integer', minimum: 0 } },
    ],
    responses: { 200: jsonResponse('Stored sample page and sampling limits.', 'TrafficSamplesResponse'), 400: errorResponse('Invalid selection.'), 403: errorResponse('Samples are unavailable to this principal.'), 404: errorResponse('Project not found.') },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/traffic/agent-journeys',
    summary: 'List observed agent request sequences',
    description: 'Stored user-triggered agent requests only. Correlation requires a source-local IP and user agent. Requests missing either stay unlinked, even with a verified signature. Thirty-minute idle gaps split sequences. Each request carries a trust level (verified, likely_real or unknown) with its reasons, independent of correlation; likely fake requests are never listed and coverage.likelyFakeRequests counts them (null with a Property selector). Both portfolio modes work; Advanced attribution uses the current plan and retained URLs. Bounds and selectors are read identity; pagination is tuning. Refuses selections exceeding 20,000 requests before Property/trust filtering. No provider calls or writes; requires administrator session authority and excludes embeds.',
    tags: ['traffic'],
    parameters: agentJourneyParameters,
    responses: { 200: jsonResponse('Agent request sequences with scope and capture limits.', 'AgentJourneysResponse'), 400: errorResponse('Invalid or oversized selection.'), 403: errorResponse('Agent journeys are unavailable to this principal.'), 404: errorResponse('Project or source not found.') },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/traffic/agent-journeys/{journeyId}',
    summary: 'Read an observed agent request timeline',
    description: 'Use the list window and selectors to keep the same scope. The ID anchors a stored event and remains resolvable after late arrivals change the head of its sequence. Events are sorted by timestamp and then event ID. For a verified Web Bot Auth signature, verificationManifest.source holds the signing origin and version holds the key thumbprint. Property and trust selectors retain matching requests only. HTTP outcomes do not establish business success. Same authority, read limit, retention and coverage as the list.',
    tags: ['traffic'],
    parameters: [...agentJourneyParameters, { name: 'journeyId', in: 'path', required: true, description: 'Event anchor from the agent journey list.', schema: stringSchema }],
    responses: { 200: jsonResponse('Chronological retained requests and source limitations.', 'AgentJourneyDetailResponse'), 400: errorResponse('Invalid or oversized selection.'), 403: errorResponse('Agent journeys are unavailable to this principal.'), 404: errorResponse('Project, source, or journey not found in this selection.') },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/traffic/unrecognized-agents',
    summary: 'List bots and agents no classifier rule recognizes',
    description: 'Server-side traffic from self-identified bots and agents that no rule names yet, summed by the name in their user agent, busiest first. Browsers, generic HTTP tools (curl, python-requests and the like), static files and writes are left out. Stored hourly rows only. Signed-in viewers and embedded dashboards cannot read it. No provider calls or writes.',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'sourceId', in: 'query', description: 'Restrict to a traffic source in this project.', schema: stringSchema },
      { name: 'since', in: 'query', description: 'Inclusive ISO timestamp or date, default 30 days before until.', schema: stringSchema },
      { name: 'until', in: 'query', description: 'Inclusive ISO timestamp or date, default now.', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Most names returned, busiest first, default 100.', schema: { type: 'integer', minimum: 1, maximum: 500 } },
    ],
    responses: { 200: jsonResponse('Unrecognized bots and agents in the window.', 'TrafficUnrecognizedAgentsResponse'), 400: errorResponse('Invalid selection.'), 403: errorResponse('Unavailable to this principal.'), 404: errorResponse('Project not found.') },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/journeys/summary',
    summary: 'Summarize stored AI visitor journeys',
    description: 'Visitors whose first AI-referred visit started in the window (default the last 30 days): how many came back in a later visit, through which channel (search, direct, social, paid, referral, another AI visit), and how long after. Built from server-side traffic with no site code. A visitor is a keyed hash of IP and user agent (user agent alone where the provider reports no IP); keyBasis counts each kind. `partialSources` names project sources whose logs miss later visits (the Cloudflare Worker forwards only AI and bot requests). Stored rows only, 180-day retention. No provider calls or writes.',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'since', in: 'query', description: 'Inclusive ISO timestamp or date, default 30 days before until.', schema: stringSchema },
      { name: 'until', in: 'query', description: 'Inclusive ISO timestamp or date, default now.', schema: stringSchema },
    ],
    responses: { 200: jsonResponse('Journey summary for the window.', 'JourneySummaryResponse'), 400: errorResponse('Invalid selection.'), 403: errorResponse('Journeys are unavailable to this principal.'), 404: errorResponse('Project not found.') },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/journeys',
    summary: 'List stored AI visitor journeys',
    description: 'AI-touched visitors whose first AI-referred visit started in the window, newest first, each with up to 20 visits from its first AI visit on, all within 30 days after an AI visit (entry channel, landing page, page count; `visitCount` is the total). `device` is a short label; `userAgent` is the full string. `cappedDays` counts the days a key reached the 300-requests-per-day cap, a sign of a user agent many people share. `partialSources` names sources whose logs miss later visits. Stored rows only, 180-day retention. No provider calls or writes.',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'since', in: 'query', description: 'Inclusive ISO timestamp or date, default 30 days before until.', schema: stringSchema },
      { name: 'until', in: 'query', description: 'Inclusive ISO timestamp or date, default now.', schema: stringSchema },
      { name: 'engine', in: 'query', description: 'First AI engine, e.g. ChatGPT (case-insensitive).', schema: stringSchema },
      { name: 'returned', in: 'query', description: 'true: only visitors who came back later; false: only those who did not.', schema: { type: 'string', enum: ['true', 'false'] } },
      { name: 'limit', in: 'query', description: 'Page size, default 50.', schema: { type: 'integer', minimum: 1, maximum: 200 } },
      { name: 'offset', in: 'query', description: 'Visitors to skip, default 0.', schema: { type: 'integer', minimum: 0 } },
    ],
    responses: { 200: jsonResponse('Journey page.', 'JourneysResponse'), 400: errorResponse('Invalid selection.'), 403: errorResponse('Journeys are unavailable to this principal.'), 404: errorResponse('Project not found.') },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/journeys/{visitorKey}',
    summary: 'Read one stored AI visitor journey',
    description: 'One visitor and a page of its stored visits in time order, each with its requests (path with secret-like segments masked and utm parameters only, status, page or data request). Stored rows only. No provider calls or writes.',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'visitorKey', in: 'path', required: true, description: 'Visitor key from the journey list.', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Visits per page, default 100.', schema: { type: 'integer', minimum: 1, maximum: 500 } },
      { name: 'offset', in: 'query', description: 'Visits to skip, default 0.', schema: { type: 'integer', minimum: 0 } },
      { name: 'events', in: 'query', description: 'Requests per visit: all (default) or pages, which keeps page requests plus every request that is not GET or HEAD. A visit keeps its stored requestCount either way.', schema: { type: 'string', enum: ['all', 'pages'] } },
    ],
    responses: { 200: jsonResponse('Journey detail.', 'JourneyDetailResponse'), 400: errorResponse('Invalid selection.'), 403: errorResponse('Journeys are unavailable to this principal.'), 404: errorResponse('Project or journey not found.') },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/traffic/events',
    summary: 'List rolled-up crawler hits, AI user-fetch hits, AI-referral sessions, and social-referral sessions within a window',
    description:
      'Returns full-window hourly or daily chart series plus newest-first detail rows from `crawler_events_hourly`, `ai_user_fetch_events_hourly`, `ai_referral_events_hourly`, and `social_referral_events_hourly`. Defaults to the last 24h. Totals and `series.points` reflect the full window; only the `events` array is capped by `limit` (default 500, max 5000). `eventRows` reports the true row count, and `eventRows.nextCursor` reads the next page. `path` and `agent` narrow totals, series, rows and groups alike. `groupBy` adds totals per agent, operator, path, status, source or verification over the whole filtered window, so one call can answer which bots or platforms read a page.',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'since', in: 'query', description: 'ISO-8601 window start (defaults to 24h ago).', schema: stringSchema },
      { name: 'until', in: 'query', description: 'ISO-8601 window end (defaults to now).', schema: stringSchema },
      { name: 'kind', in: 'query', description: 'Filter to "crawler", "ai-user-fetch", "ai-referral", "social-referral", a comma-separated list of them (e.g. "ai-referral,social-referral"), or "all" (default). Rows, totals and series cover only the kinds asked for.', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Max newest combined detail rows in the events array (default 500, max 5000).', schema: stringSchema },
      { name: 'sourceId', in: 'query', description: 'Restrict to a single traffic source.', schema: stringSchema },
      { name: 'granularity', in: 'query', description: 'Full-window series bucket size: "hour" (default), "day" or "month" (UTC calendar months).', schema: { type: 'string', enum: ['hour', 'day', 'month'] } },
      { name: 'path', in: 'query', description: 'A page and the pages under it: `/faq` matches `/faq` and `/faq/x`, never `/faqs`; case counts. The fetched path, or the landing path on AI-referral and social-referral rows. Totals, series, rows and groups all honor it.', schema: stringSchema },
      { name: 'agent', in: 'query', description: 'Exact bot ID (for example openai-searchbot), AI product on AI-referral rows, or social platform ID on social-referral rows. Totals, series, rows and groups all honor it.', schema: stringSchema },
      { name: 'pathClass', in: 'query', description: '`all` or a comma-separated list of path classes: content, sitemap, robots, asset, other. Totals, series, rows and groups all honor it.', schema: stringSchema },
      { name: 'status', in: 'query', description: 'Comma-separated HTTP status codes (integers 0-599, where 0 is unobserved), for example `404,410`. Totals, series, rows and groups all honor it.', schema: stringSchema },
      { name: 'operator', in: 'query', description: 'Exact company name as the rows carry it (for example OpenAI), or the social platform label on social-referral rows. Totals, series, rows and groups all honor it.', schema: stringSchema },
      { name: 'verification', in: 'query', description: 'Comma-separated verification states: verified (its signature is valid, or its address is on the list the company publishes), claimed_unverified (only the user agent says so), unknown_ai_like. Referral rows carry no state, so any value leaves them out. Totals, series, rows and groups all honor it.', schema: stringSchema },
      { name: 'cursor', in: 'query', description: 'The previous page\'s `eventRows.nextCursor`. Repeat the first page\'s kind, sourceId, path, agent, pathClass (other than `all`), status, operator and verification; the cursor keeps the first page\'s window.', schema: stringSchema },
      { name: 'groupBy', in: 'query', description: 'Comma-separated totals over the whole filtered window: agent, operator, path, status, source, verification. Groups are always split by kind, sorted most hits first and capped by `limit`. `ai-referral` and `social-referral` groups also carry `landedHits` and `redirectedHits`.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Events returned with windowed totals.', 'TrafficEventsResponse'),
      400: errorResponse('Invalid query parameters.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/traffic/pages',
    summary: 'Per page: AI crawler hits, AI user fetches, AI referral arrivals and cited answers',
    description:
      'One row per page path of the project\'s own sites over one window: AI crawler hits (verified ones apart), classic search-engine crawler hits (counted apart, never as AI crawling), AI user fetches, AI referral arrivals split into organic, paid (ad clicks) and unknown, Location-redirect hops per kind (never in the figures beside them), and the answers that cite the page, split into non-brand, branded and unclassified. Both halves read the same whole UTC hours (`window`, `until` exclusive): the hourly rollups of those hours, and the completed or partial sweeps created in them, never probes or spot checks. A cited link and a stored path join on one page key: no host, query or fragment, number, long hex and UUID segments as `:id`, no trailing slash, escaped one way however a link or log wrote it (`/café` and `/cafe%CC%81` are `/caf%C3%A9`, `/%7Eteam` is `/~team`). A cited link joins when its host was the project\'s own for the sweep that answered: the sites a published plan froze for its sweeps, the project\'s domains now for any other sweep. Mentions are a separate signal and are not in this read. Traffic rows keep no host, so an Advanced portfolio\'s Property, Target and market cannot be split here (`scope.unavailableDimensions`). Cited answers count every location\'s answers together. `engine` narrows both halves to one answer engine. For signature-only figures, `traffic.webBotAuthCoverage` describes the observed window. Partial or unmeasured windows keep empty counts null. Even full coverage can miss unsigned visits. Stored rows only: no provider calls or writes.',
    tags: ['traffic'],
    parameters: [
      nameParameter,
      { name: 'since', in: 'query', description: 'ISO-8601 window start: a date (2026-10-01) or a timestamp with seconds and a zone (2026-10-01T05:00:00Z, or an offset such as +02:00). The read starts at the first whole UTC hour at or after it (default: 30 days of whole hours before the window end).', schema: stringSchema },
      { name: 'until', in: 'query', description: 'ISO-8601 window end, inclusive (default: now): a date or a timestamp with seconds and a zone, as for `since`. The read runs through the end of the UTC hour that holds it; a date-only value reads through the end of that day. The window must hold at least one whole hour (05:10 to 05:50 holds none and is refused) and lie inside the years 0000 to 9999. The response\'s `window.until` is exclusive: sent back here it reads one hour more.', schema: stringSchema },
      { name: 'sourceId', in: 'query', description: 'Traffic from this traffic source only. Cited answers are not split by source. An unknown source is a 404.', schema: stringSchema },
      { name: 'domain', in: 'query', description: 'Cited pages on this own host or its subdomains only. Traffic rows keep no host, so traffic is not narrowed. A host that is neither one of the project\'s domains nor a site the plan of a sweep in the window froze as its own is a 400 with `details.reason: not-own-domain`.', schema: stringSchema },
      { name: 'path', in: 'query', description: 'A page and the pages under it: `/faq` matches `/faq` and `/faq/x`, never `/faqs`; case counts. Written as row paths are (`/blog/2024` reads as `/blog/:id`, `/café` as `/caf%C3%A9`).', schema: stringSchema },
      { name: 'pathClass', in: 'query', description: '`all` (default) or a comma-separated list of path classes: content, sitemap, robots, asset, other.', schema: stringSchema },
      { name: 'sort', in: 'query', description: 'Row order, largest first: cited (default; non-brand cited answers first), arrivals (organic arrivals; paid clicks never move a page up), user-fetches or crawls. Ties by path.', schema: { type: 'string', enum: ['cited', 'arrivals', 'user-fetches', 'crawls'] } },
      { name: 'engine', in: 'query', description: 'Both halves narrowed to one answer engine. Traffic counts the rows of its operator, the company the traffic rules name for each bot and referrer (OpenAI for chatgpt), each in the figure it is in without `engine` (Googlebot stays a search-engine crawler under gemini); a figure the operator runs nothing of is null, never 0. Cited answers count the answers of its sweep providers (chatgpt: openai, cdp:chatgpt, cloro:chatgpt and dataforseo:chatgpt; gemini: gemini, cloro:gemini and dataforseo:gemini; perplexity and claude: the provider of that name; meta-ai: muse), in the sweeps that hold one. An engine no sweep provider answers as (copilot, grok, deepseek, phind, you-com) has no sweep in scope, and every `citedAnswers` is null. `scope.engine` names the operator and providers. Part of the cursor: a cursor pages only reads with the same engine.', schema: { type: 'string', enum: [...aiReferralEngineSchema.options] } },
      { name: 'limit', in: 'query', description: 'Rows per page (default 100, max 1000). Tuning only: the cursor does not depend on it.', schema: { type: 'integer', minimum: 1, maximum: 1000 } },
      { name: 'cursor', in: 'query', description: 'The previous page\'s `nextCursor`, with the same filters. It keeps the first page\'s window; `since` and `until` may be left out. Once the traffic or sweeps in the window change, its answers would be classed another way, or a change to the project\'s own sites moves a cited page, a later page is a 400 with `details.reason: evidence-changed`: read the first page again. To page while sources sync, read the first page again with `since` set to `window.since` and `until` set to `pagingUntil`.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Pages returned with window totals.', 'TrafficPagesResponse'),
      400: errorResponse('Invalid query parameters.'),
      404: errorResponse('Project or traffic source not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/discover/run',
    summary: 'Start a tracked-basket discovery session',
    description:
      'Kicks off a discovery session for the project. The pipeline: ICP description → Gemini grounded seed prompt → embed + cluster (cosine ≥ 0.95 by default) → pick canonical representatives → probe each canonical via Gemini grounding → classify into cited / aspirational / wasted-surface → aggregate competitor map. Returns immediately with `{ runId, sessionId, status: "running", consolidated }`; the actual work runs in the background. Poll `GET /projects/{name}/discover/sessions/{id}` until `status` is `completed` or `failed`. Concurrent/duplicate requests for the same (project, ICP) are consolidated onto a single in-flight session: the response carries `consolidated: true` and `200 OK` instead of `201`, and the request\'s `dedupThreshold` / `maxProbes` / `probeConcurrency` are ignored (the in-flight session keeps its original config).',
    tags: ['discovery'],
    parameters: [nameParameter],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              icpDescription: { type: 'string', description: 'Free-text ICP. Required if the project does not have spec.icpDescription stored.' },
              buyerDescription: { type: 'string', description: 'Who evaluates or buys the offering, separate from the ICP. When present, every generated seed query is anchored on this buyer and the seed prompt enforces buyer-fit.' },
              seedProviders: { type: 'array', items: { type: 'string', enum: ['gemini', 'openai'] }, minItems: 1, description: 'Which providers generate seed candidates. Omit for the Gemini-only default. Canonicalized (deduped + sorted); part of the session consolidation identity.' },
              dedupThreshold: { type: 'number', description: 'Cosine similarity threshold for clustering. Defaults to 0.95.' },
              maxProbes: { type: 'integer', description: 'Max canonical queries to probe in this session. Default 100, hard cap 500.' },
              probeConcurrency: {
                type: 'integer',
                minimum: 1,
                maximum: 8,
                description: 'How many probes may run in parallel. Default 1 (strictly serial — the historical behaviour), hard cap 8. Probe rows are persisted in canonical order regardless of concurrency, so this only shortens wall-clock time.',
              },
              locations: {
                type: 'array',
                items: { type: 'string' },
                description: 'Optional override of the project location labels used to geo-constrain seed generation. Each label must match a configured project location; an unknown label is a 400. Omit to use every project location.',
              },
            },
          },
        },
      },
    },
    responses: {
      // TODO: Add `DiscoveryRunResponse` Zod schema in contracts (`{ runId, sessionId, status, consolidated }`).
      200: rawJsonResponse('An in-flight session with the same project + ICP was reused; returns { runId, sessionId, status, consolidated: true }. The request\'s dedupThreshold / maxProbes are ignored.', looseObjectSchema),
      201: rawJsonResponse('New discovery session enqueued; returns { runId, sessionId, status, consolidated: false }.', looseObjectSchema),
      400: errorResponse('Missing or invalid ICP / parameters.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/discover/sessions',
    summary: 'List discovery sessions for a project',
    description: 'Returns sessions newest-first. Each row carries seed counts, bucket counts, the competitor map, and timing fields. Drill into `GET /projects/{name}/discover/sessions/{id}` for per-query probe rows.',
    tags: ['discovery'],
    parameters: [
      nameParameter,
      { name: 'limit', in: 'query', description: 'Max sessions returned. Default 50.', schema: stringSchema },
    ],
    responses: {
      200: jsonArrayResponse('Sessions returned.', 'DiscoverySessionDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/discover/sessions/{id}',
    summary: 'Get a discovery session with its probe list',
    description: 'Returns one discovery session plus the full list of per-canonical probes (query, bucket, cited domains, citation state). Use this to answer "what did discovery find for project X?" in a single call.',
    tags: ['discovery'],
    parameters: [
      nameParameter,
      { name: 'id', in: 'path', required: true, description: 'Discovery session ID.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Session detail returned.', 'DiscoverySessionDetailDto'),
      404: errorResponse('Project or session not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/discover/sessions/{id}/harvest',
    summary: 'Harvest issued search queries (grounding fan-out) from a session',
    description: 'Ranks search queries from stored probe results by how many probes issued each query. The novelty check can send candidate and tracked query text to the configured embedding provider. Requires a signed-in administrator or wildcard (*) API key, subject to project access. `semanticNoveltyApplied` reports whether the embedding check ran. If embeddings are unavailable, novelty uses exact matches. Issued search queries are retrieval evidence, separate from mentions and citations. The route returns candidates for review without tracking or promoting them.',
    tags: ['discovery'],
    parameters: [
      nameParameter,
      { name: 'id', in: 'path', required: true, description: 'Discovery session ID.', schema: stringSchema },
      { name: 'minProbeHits', in: 'query', required: false, description: 'Minimum number of distinct probes a candidate must appear in to be admitted (recurrence floor). Default 1.', schema: stringSchema },
      { name: 'anchor', in: 'query', required: false, description: 'Set to "false" to disable the subject-anchor filter. Default applies it (when the subject corpus is rich enough).', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Harvested candidate seeds + gate stats returned.', 'DiscoveryHarvestDto'),
      403: errorResponse('Administrator access or wildcard API key scope is required.'),
      404: errorResponse('Project or session not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/discover/sessions/{id}/promote',
    summary: 'Preview a discovery promotion plan (read-only)',
    description: 'Returns available promotion candidates: queries grouped by bucket; the recurring competitors of every classified type a promote could add (`suggestedCompetitors`, each stored as its registrable domain, with the cited hosts merged into it as `sources`); and the eligible competitors a promote leaves out (`skippedCompetitors`: already tracked, the project\'s own site, cited as two or more different subdomains of one possibly shared host, or claimed by another competitor\'s curated alias), each with a reason and a message. Read-only; use the POST to adopt the default subset or an explicit bucket subset.',
    tags: ['discovery'],
    parameters: [
      nameParameter,
      { name: 'id', in: 'path', required: true, description: 'Discovery session ID.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Promote preview returned.', 'DiscoveryPromotePreview'),
      404: errorResponse('Project or session not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/discover/sessions/{id}/promote',
    summary: 'Promote a discovery session into the tracked basket',
    description:
      "Adopts a completed session's bucketed queries into the project's tracked basket, tagged with `provenance=\"discovery:<sessionId>\"`. By default, only `cited` and `aspirational` queries are promoted; include `wasted-surface` explicitly when off-ICP competitor gaps should also be tracked. Recurring discovered competitors with a host classified as `direct-competitor` are also merged by default; pass `competitorTypes` to adopt other classified types or to recover legacy `unknown` entries. Cited hosts are grouped into the registrable domain every competitor write stores (`offers.rival.example` promotes as `rival.example`) before the hit floor and the cap apply, counting each probe once. Eligible competitors that are already tracked, the project's own site, cited as two or more different subdomains of one possibly shared host, or claimed by another competitor's curated alias are left out and listed under `skipped.competitors`, with the reason and the merged hosts in `competitorDetails`; the rest of the promote proceeds. Add-only and idempotent: queries/domains already tracked are returned under `skipped` rather than inserted twice. Only sessions with `status: \"completed\"` can be promoted.",
    tags: ['discovery'],
    parameters: [
      nameParameter,
      { name: 'id', in: 'path', required: true, description: 'Discovery session ID.', schema: stringSchema },
    ],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              buckets: {
                type: 'array',
                items: { type: 'string', enum: ['cited', 'aspirational', 'wasted-surface'] },
                description: 'Which probe buckets to promote. Omitted means cited + aspirational.',
              },
              includeCompetitors: {
                type: 'boolean',
                description: 'Whether to also merge recurring discovered competitor domains. Defaults to true.',
              },
              competitorTypes: {
                type: 'array',
                items: {
                  type: 'string',
                  enum: ['direct-competitor', 'ota-aggregator', 'editorial-media', 'other', 'unknown'],
                },
                description:
                  'Which classified competitor types to merge. Omitted means direct-competitor only. Ignored when includeCompetitors is false.',
              },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Promotion applied; returns promoted + skipped query/competitor lists.', 'DiscoveryPromoteResult'),
      400: errorResponse('Session is not completed, or invalid request body.'),
      404: errorResponse('Project or session not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness',
    summary: 'Get the Agent Readiness scorecard for a project',
    description:
      'runSelection selects a complete run on the latest UTC scan date, otherwise the largest page sample, then newest; it flags same-date candidates. Factor pagesFailing and pagesPartial are separate; a factor with failing pages is fail. Returns the latest completed/partial site-audit, or the historical audit selected by `runId`: aggregate 0–100 score, page counts, the full per-factor scorecard (site-level averages with pass/partial/fail distribution), cross-cutting issues, prioritized fixes, and the delta vs the scan a default read returned just before this one was recorded. A default read whose preferred crawl audited no page falls back to the preferred scored crawl. When the project has never been audited, `hasData` is false and the numeric fields are zeroed — render an onboarding state.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Historical site-audit run ID. Omit for the latest audit.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Agent Readiness scorecard returned.', 'SiteAuditScoreDto'),
      404: errorResponse('Project or site-audit run not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/pages',
    summary: 'List audited pages from a site-audit run',
    description:
      'Returns the per-page breakdown of the latest completed/partial site-audit run, or the historical audit selected by `runId` (paginated). Filter to `status=error` to surface unreachable pages; sort `score-asc` (default) to surface the worst-scoring pages first.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Historical site-audit run ID. Omit for the latest audit.', schema: stringSchema },
      { name: 'status', in: 'query', description: 'Filter by page audit status: `success` or `error`.', schema: { type: 'string', enum: ['success', 'error'] } },
      { name: 'sort', in: 'query', description: 'Sort order: `score-asc` (default), `score-desc`, or `url`.', schema: { type: 'string', enum: ['score-asc', 'score-desc', 'url'] } },
      limitQueryParameter,
      offsetQueryParameter,
    ],
    responses: {
      200: jsonResponse('Audited pages returned.', 'SiteAuditPagesResponseDto'),
      404: errorResponse('Project or site-audit run not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/trend',
    summary: 'Get the Agent Readiness score trend',
    description: 'Returns historical aggregate scores across completed/partial site-audit runs, oldest-first, for the trend chart.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'limit', in: 'query', description: 'Max data points returned (most recent runs). Default 30.', schema: integerSchema },
    ],
    responses: {
      200: jsonResponse('Agent Readiness trend returned.', 'SiteAuditTrendResponseDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/trends',
    summary: 'Get a dashboard trend card: figures, their readings over a window, and each change',
    description: 'Stored readings only; nothing calls a provider. `index-coverage` returns Google and Bing indexed and not-indexed pages, `site-health` the site score and pages checked per scan, `backlinks` referring domains, total linking hosts and top-10 concentration per Common Crawl release, with crawler and proxy hosts left out as on the Backlinks tab. Every figure is a level: its value is the latest reading in the window and its change runs from the first reading in the window (`change.basis`). The window ends on the surface\'s latest reading; pass `startDate`/`endDate` instead to read your own calendar range. A Common Crawl release reads at its window\'s last month, in crawl order, and carries its window as `label`. Readings before a figure\'s `recordedFrom` were never recorded. Groups never recorded (for example Bing not connected) are left out.',
    tags: ['trends'],
    parameters: [
      nameParameter,
      { name: 'surface', in: 'query', required: true, description: 'Which card to read.', schema: { type: 'string', enum: ['index-coverage', 'site-health', 'backlinks'] } },
      { name: 'window', in: 'query', description: 'Window ending on the latest reading. Defaults to 90d for index-coverage and all for site-health and backlinks. Any other value is rejected with 400. Not allowed with startDate or endDate.', schema: { type: 'string', enum: ['7d', '30d', '90d', 'all'] } },
      { name: 'startDate', in: 'query', description: 'First calendar day (YYYY-MM-DD) of your own range instead of a window. Left out, the range starts at the earliest reading.', schema: { type: 'string', format: 'date' } },
      { name: 'endDate', in: 'query', description: 'Last calendar day (YYYY-MM-DD) of your own range instead of a window. Left out, the range ends at the latest reading.', schema: { type: 'string', format: 'date' } },
    ],
    responses: {
      200: jsonResponse('Trend card returned. `window` is null for a date range.', 'TrendsResponseDto'),
      400: errorResponse('Missing or unknown surface, an unknown window, an invalid date, a start after the end, or a window and a date range together.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/crawl',
    summary: 'Get persisted Agent Readiness crawl metadata',
    description: 'Returns a non-probe site-audit crawl on the requested UTC date, the selected run, or the latest scan date. Prefer complete scans, then the largest page sample, then the latest scan on that date. runSelection records same-date ambiguity; inventorySummary reports exact whole-snapshot eligibility and disjoint excluded reasons. `complete` and `termination` qualify budget-limited evidence. `hasCrawlData=false` never synthesizes a graph from legacy scorecard rows; dated no-data reads expose bounded `availableScanDates` with full distinct-date totals and matching month/day candidates to resolve an omitted year; `legacyAuditAvailable` says that the old score/pages/trend data can still be read separately.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Historical site-audit run ID. Omit for the latest crawl.', schema: stringSchema },
      { name: 'date', in: 'query', description: 'UTC scan date YYYY-MM-DD, mutually exclusive with runId. Prefer complete, then largest, then latest scans on that exact date; missing data never falls back to another date.', schema: { type: 'string', format: 'date' } },
    ],
    responses: {
      400: errorResponse('Invalid date, conflicting runId/date, or invalid cursor identity.'),
      200: jsonResponse('Persisted crawl summary returned.', 'SiteCrawlSummaryDto'),
      404: errorResponse('Project or site-audit run not found. A known run that published no crawl returns 200 with the no-crawl state instead.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/graph',
    summary: 'Get a persisted Agent Readiness graph projection',
    description: 'Returns the deterministic graph projection computed once when the latest or selected historical crawl was published. ForceAtlas2 positions and the exact internal-anchor edge sample are persisted, so reads run no layout physics and never rescan the crawl edge table. Nav, header, and footer links are excluded from the layout physics but retained in the sample and tagged `isTemplate`, so a viewer can draw them without a refetch and without any node moving. The response is bounded to 20,000 nodes / 50,000 edges; `layout`, `omittedNodes`, `omittedEdges`, and `sampled` disclose legacy/unavailable layouts and intentional truncation, and `templateDetection` says whether template links could be told apart at all and by which rule.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Historical site-audit run ID. Omit for the latest crawl.', schema: stringSchema },
      { name: 'maxNodes', in: 'query', description: 'Maximum graph nodes. Defaults to and is capped at 20,000.', schema: { type: 'integer', minimum: 1, maximum: 20_000 } },
      { name: 'maxEdges', in: 'query', description: 'Maximum graph edges. Defaults to and is capped at 50,000.', schema: { type: 'integer', minimum: 1, maximum: 50_000 } },
      linkKindParameter,
    ],
    responses: {
      200: jsonResponse('Bounded Agent Readiness graph projection returned.', 'SiteCrawlGraphResponseDto'),
      404: errorResponse('Project or site-audit run not found. A known run that published no crawl returns 200 with the no-crawl state instead.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/subgraph',
    summary: 'Get a bounded canonical Agent Readiness neighborhood',
    description: 'Agent-oriented canonical crawl neighborhood around one page. Reads full crawl page/link rows rather than the sampled visualization, excludes layout coordinates, and returns snapshot completeness/termination. When a hard bound is reached, countAccuracy=lower-bound makes totalNodes, totalEdges, omittedNodes, and omittedEdges explicit minimums rather than false exact totals.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Historical site-audit run ID. Omit for the latest crawl.', schema: stringSchema },
      { name: 'nodeKey', in: 'query', description: 'Focus page canonical node key. Omit nodeKey and url to use the crawl root.', schema: stringSchema },
      { name: 'url', in: 'query', description: 'Focus page canonical URL. Omit nodeKey and url to use the crawl root.', schema: stringSchema },
      { name: 'hops', in: 'query', description: 'Undirected neighborhood radius. Defaults to 1; maximum 3.', schema: { type: 'integer', minimum: 0, maximum: 3 } },
      { name: 'maxNodes', in: 'query', description: 'Maximum canonical nodes. Defaults to 25; maximum 200.', schema: { type: 'integer', minimum: 1, maximum: 200 } },
      { name: 'maxEdges', in: 'query', description: 'Maximum canonical edges. Defaults to 50; maximum 500.', schema: { type: 'integer', minimum: 1, maximum: 500 } },
    ],
    responses: {
      200: jsonResponse('Bounded canonical Agent Readiness neighborhood returned.', 'SiteHealthSubgraphResponseDto'),
      404: errorResponse('Project, crawl-bearing run, or focus page not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/path',
    summary: 'Find a directed internal-link path between pages',
    description: 'Returns the shortest directed path over followable internal anchor links. The source defaults to the crawl root; the target must be identified by toNodeKey or toUrl. Exploration is bounded to 5,000 nodes and returns an explicit unreachable or truncated state. Snapshot complete and termination provenance prevents an unreachable result from a selected partial crawl being mistaken for a site-wide claim.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Historical site-audit run ID. Omit for the latest crawl.', schema: stringSchema },
      { name: 'fromNodeKey', in: 'query', description: 'Source canonical node key. Omit both source selectors to start at the crawl root.', schema: stringSchema },
      { name: 'fromUrl', in: 'query', description: 'Source canonical URL. Omit both source selectors to start at the crawl root.', schema: stringSchema },
      { name: 'toNodeKey', in: 'query', description: 'Target canonical node key. Required when toUrl is omitted.', schema: stringSchema },
      { name: 'toUrl', in: 'query', description: 'Target canonical URL. Required when toNodeKey is omitted.', schema: stringSchema },
      { name: 'maxDepth', in: 'query', description: 'Maximum directed link depth. Defaults to 12; maximum 24.', schema: { type: 'integer', minimum: 1, maximum: 24 } },
    ],
    responses: {
      200: jsonResponse('Directed internal-link path result returned.', 'SiteHealthPathResponseDto'),
      400: errorResponse('A target selector is required.'),
      404: errorResponse('Project, crawl-bearing run, source page, or target page not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/changes',
    summary: 'Compare canonical Agent Readiness snapshots',
    description: 'Returns exact page and internal-link additions, removals, and semantic field changes between immutable complete crawl snapshots. Omitted toRunId selects the latest complete crawl; omitted fromRunId selects the complete crawl immediately before the target. A crawl stopped at its budget is never compared: when every crawl is partial, the result is `partial-not-comparable` with the newest crawl as `toRunId`, and `no-crawl` means no scan published a crawl. ForceAtlas2 positions are presentation data and never count as a change. The first page includes exact post-filter summary counts; cursor pages set summary and total to null so they never repeat full snapshot joins or trust caller-carried counts. Results use a snapshot- and filter-bound keyset cursor.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'fromRunId', in: 'query', description: 'Baseline complete crawl. Omit for the complete crawl immediately before the target.', schema: stringSchema },
      { name: 'toRunId', in: 'query', description: 'Target complete crawl. Omit for the latest complete crawl.', schema: stringSchema },
      { name: 'scope', in: 'query', description: 'Restrict records and first-page summary counts to pages, links, or both.', schema: { type: 'string', enum: ['all', 'pages', 'links'], default: 'all' } },
      { name: 'change', in: 'query', description: 'Restrict records and first-page summary counts to one change kind.', schema: { type: 'string', enum: ['all', 'added', 'removed', 'changed'], default: 'all' } },
      { name: 'cursor', in: 'query', description: 'Opaque keyset cursor bound to both run IDs and the selected filters.', schema: stringSchema },
      { name: 'limit', in: 'query', description: 'Maximum change records. Defaults to 25; maximum 100.', schema: { type: 'integer', minimum: 1, maximum: 100 } },
    ],
    responses: {
      200: jsonResponse('Canonical Agent Readiness snapshot comparison returned.', 'SiteHealthChangesResponseDto'),
      400: errorResponse('Invalid filters, run direction, or cursor context.'),
      404: errorResponse('Project or selected crawl-bearing run not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/issues',
    summary: 'List stored audit issue groups and representative URLs',
    description: 'Read-only retained evidence, without provider calls. Includes coded findings and independent critical defects at every page score and retained cross-page groups; mirrored duplicate annotations appear once. Returns stored run/date/attempt, crawl completeness, and separate page-finding/cross-page coverage so legacy absence and malformed evidence cannot imply a clean site. Disposition is a prioritization hint, not permission to edit or proof of score impact. Recommendations distinguish whole-factor guidance from independently issue-scoped critical-defect guidance. Page-finding identities use factor/code/type; duplicate metadata identities use the full exact metadata value. Unknown cross-page identities are run-local. Reads fail explicitly above 512 MiB evidence or 4096 groups; they never sample an apparently complete total.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Stored non-probe audit run. Omit for the standard latest crawl selection.', schema: stringSchema },
      { name: 'cursor', in: 'query', description: 'Opaque continuation bound to project, run, published attempt, issue, and exact retained evidence.', schema: { type: 'string', maxLength: 2048 } },
      { name: 'limit', in: 'query', description: 'Maximum rows; the 16 KiB serialized response budget may return fewer. Follow nextCursor until null.', schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 } },
      { name: 'site', in: 'query', description: 'Limit the result to one site the scan covered: the main domain or an owned domain the scan included (any form, such as `www.example.com` or `https://shop.example.com/`). A site the scan did not cover is a 400 that names the sites it did. The crawl summary lists them in `sites`.', schema: { type: 'string', maxLength: 253 } },
    ],
    responses: {
      200: jsonResponse('Stored issue groups and coverage returned.', 'SiteAuditIssuesResponseDto'),
      400: errorResponse('Invalid query/cursor or evidence/response read budget exceeded.'),
      404: errorResponse('Project or explicitly selected non-probe audit run not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/issues/{issueId}/pages',
    summary: 'List affected URLs for one stored audit issue',
    description: 'Read-only bounded membership of one issue in the selected published audit attempt. Preserve runId from the issue list when following historical evidence. Messages and factor-scoped recommendations expose explicit truncation; URLs are preserved. Missing legacy evidence remains unavailable, never a measured empty result.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Stored non-probe audit run. Omit for the standard latest crawl selection.', schema: stringSchema },
      { name: 'cursor', in: 'query', description: 'Opaque continuation bound to project, run, published attempt, issue, and exact retained evidence.', schema: { type: 'string', maxLength: 2048 } },
      { name: 'limit', in: 'query', description: 'Maximum rows; the 16 KiB serialized response budget may return fewer. Follow nextCursor until null.', schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 } },
      { name: 'issueId', in: 'path', required: true, description: 'Exact issue ID from the stored issue list.', schema: stringSchema },
      { name: 'site', in: 'query', description: 'Limit the result to one site the scan covered: the main domain or an owned domain the scan included (any form, such as `www.example.com` or `https://shop.example.com/`). A site the scan did not cover is a 400 that names the sites it did. The crawl summary lists them in `sites`.', schema: { type: 'string', maxLength: 253 } },
    ],
    responses: {
      200: jsonResponse('Stored affected page evidence and coverage returned.', 'SiteAuditIssuePagesResponseDto'),
      400: errorResponse('Invalid query/cursor or evidence/response read budget exceeded.'),
      404: errorResponse('Project, selected non-probe audit run, or issue not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/crawl/pages/audit',
    summary: 'Get exact audit evidence for one persisted crawl page',
    description: 'Returns one page score with the exact weighted-factor findings, recommendations, applicability, and independent critical defects persisted for the selected crawl. Exactly one of nodeKey or url is required. The discriminated state preserves crawl completeness and termination provenance, distinguishes a page that was not audited from one that was not found, and marks legacy score-only rows without fabricating missing evidence. This one-page read keeps verbose evidence out of the bounded interactive graph projection.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Historical site-audit run ID. Omit for the latest crawl.', schema: stringSchema },
      { name: 'nodeKey', in: 'query', description: 'Exact canonical crawl node key. Required when url is omitted.', schema: stringSchema },
      { name: 'url', in: 'query', description: 'Exact persisted crawl URL. Required when nodeKey is omitted.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Page audit evidence state returned.', 'SiteCrawlPageAuditDto'),
      400: errorResponse('Exactly one page selector is required.'),
      404: errorResponse('Project or explicitly selected crawl-bearing run not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/crawl/pages',
    summary: 'List persisted Agent Readiness crawl pages',
    description: 'Cursor-paged canonical crawl nodes for the requested UTC date, latest scan date, or selected crawl. inventorySummary gives whole-snapshot eligibility and excluded reasons independent of paging and filters; healthReasonCounts sums the filtered list before paging. Dated no-data reads expose `availableScanDates` for an explicit retry on a known date, never an automatic fallback. Unknown indexability never means canonical-away. `inventoryEligible` is Canonry technical-inventory eligibility, not a statement about actual Google index state.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Historical site-audit run ID. Omit for the latest crawl.', schema: stringSchema },
      { name: 'date', in: 'query', description: 'UTC scan date YYYY-MM-DD, mutually exclusive with runId. Prefer complete, then largest, then latest scans on that exact date; missing data never falls back to another date.', schema: { type: 'string', format: 'date' } },
      { name: 'inventoryEligible', in: 'query', description: 'Filter Canonry technical inventory eligibility (`true` or `false`).', schema: booleanSchema },
      { name: 'fetchState', in: 'query', description: 'Filter by persisted fetch state.', schema: stringSchema },
      { name: 'indexabilityState', in: 'query', description: 'Filter by crawler-derived indexability state; this is not Google index coverage.', schema: stringSchema },
      { name: 'nodeKey', in: 'query', description: 'Return only the page with this node key. Combined with a filter it answers whether that exact page is in the filtered set, without paging through the list.', schema: stringSchema },
      { name: 'healthState', in: 'query', description: 'Filter by the derived page state shared with the dashboard and agents. Unlike `indexabilityState` this folds fetch state, canonical identity, and the crawler reasons into one decision. `hidden` means the SITE told answer engines not to index the page (noindex, canonical-away, robots.txt); a non-HTML file is `resource` and a redirect is `redirect`, because neither is suppressed. Values: `eligible`, `hidden`, `resource`, `redirect`, `failed`, `unchecked`.', schema: { type: 'string', enum: ['eligible', 'hidden', 'resource', 'redirect', 'failed', 'unchecked'] } },
      { name: 'auditState', in: 'query', description: 'Filter by audit state. A URL version has `url-version`: it was fetched and classified but not scored.', schema: stringSchema },
      { name: 'urlVersions', in: 'query', description: 'URL versions are parameter addresses (filters, views, cache settings) whose canonical names the same path, so the site marks them as copies of that page. The audit does not score them or count them in fixes, and `inventorySummary.urlVersions` counts them. `include` (default) keeps every crawled address, `exclude` lists pages only, as the dashboard does, and `only` lists the URL versions, each with `urlVersionOf`. Once a few addresses with the same parameter pattern prove to be copies, the crawl stops fetching that pattern: those have no rows and `inventorySummary.urlVersionsNotFetched` counts them. Scans made before URL versions were set aside have none.', schema: { type: 'string', enum: ['include', 'exclude', 'only'] } },
      { name: 'sort', in: 'query', description: 'Sort order. Defaults to `url`.', schema: { type: 'string', enum: ['url', 'path', 'score-asc', 'score-desc'] } },
      { name: 'site', in: 'query', description: 'Limit the result to one site the scan covered: the main domain or an owned domain the scan included (any form, such as `www.example.com` or `https://shop.example.com/`). A site the scan did not cover is a 400 that names the sites it did. The crawl summary lists them in `sites`.', schema: { type: 'string', maxLength: 253 } },
      crawlCursorParameter,
      crawlLimitParameter,
    ],
    responses: {
      400: errorResponse('Invalid date, conflicting runId/date, invalid urlVersions, a site the scan did not cover, or invalid cursor identity.'),
      200: jsonResponse('Crawl pages returned.', 'SiteCrawlPagesResponseDto'),
      404: errorResponse('Project or site-audit run not found. A known run that published no crawl returns 200 with the no-crawl state instead.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/structure',
    summary: 'List one level of Agent Readiness crawl structure',
    description: 'Returns immediate children under `parentPath` only. It is deliberately bounded and never emits a full site tree. Paths never include a host, so one read covers one site: the main domain unless `site` names another site the scan covered; `site` in the response says which.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Historical site-audit run ID. Omit for the latest crawl.', schema: stringSchema },
      { name: 'site', in: 'query', description: 'The site whose folders to list: an owned domain the scan included, or the main domain (the default). A site the scan did not cover is a 400 that names the sites it did.', schema: { type: 'string', maxLength: 253 } },
      { name: 'parentPath', in: 'query', description: 'Parent URL path. Defaults to `/`.', schema: stringSchema },
      crawlCursorParameter,
      { name: 'limit', in: 'query', description: 'Maximum immediate children. Defaults to 50; maximum 100.', schema: { type: 'integer', minimum: 1, maximum: 100 } },
    ],
    responses: {
      200: jsonResponse('Immediate crawl children returned.', 'SiteCrawlStructureResponseDto'),
      400: errorResponse('A site the scan did not cover.'),
      404: errorResponse('Project or site-audit run not found. A known run that published no crawl returns 200 with the no-crawl state instead.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/internal-links',
    summary: 'List persisted internal crawl links',
    description: 'Cursor-paged internal edges for the latest or selected crawl. Optional source/target/followability/link-kind filters remain project-, run-, and attempt-scoped. `total` counts exactly what the requested filters match, `templateDetection` says whether nav and footer links could be told apart for this scan and by which rule, and the `templateSource` plus `placementOccurrences` on each edge show the evidence behind its own classification.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Historical site-audit run ID. Omit for the latest crawl.', schema: stringSchema },
      { name: 'sourceUrl', in: 'query', description: 'Restrict to a source URL.', schema: stringSchema },
      { name: 'targetUrl', in: 'query', description: 'Restrict to a target URL.', schema: stringSchema },
      { name: 'followable', in: 'query', description: 'Restrict to followable or nofollow link observations.', schema: booleanSchema },
      linkKindParameter,
      crawlCursorParameter,
      crawlLimitParameter,
    ],
    responses: {
      200: jsonResponse('Internal crawl links returned.', 'SiteCrawlInternalLinksResponseDto'),
      404: errorResponse('Project or site-audit run not found. A known run that published no crawl returns 200 with the no-crawl state instead.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/internal-links/neighbors',
    summary: 'Get a bounded internal-link neighborhood',
    description: 'Returns bounded inbound and outbound internal edges for one `nodeKey` or URL; this is not a full graph traversal.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Historical site-audit run ID. Omit for the latest crawl.', schema: stringSchema },
      { name: 'nodeKey', in: 'query', description: 'Canonical crawl node key.', schema: stringSchema },
      { name: 'url', in: 'query', description: 'Canonical crawl URL.', schema: stringSchema },
      linkKindParameter,
      { name: 'limit', in: 'query', description: 'Maximum inbound and outbound edges independently. Defaults to 50; maximum 100.', schema: { type: 'integer', minimum: 1, maximum: 100 } },
    ],
    responses: {
      200: jsonResponse('Bounded internal-link neighborhood returned.', 'SiteCrawlNeighborsResponseDto'),
      400: errorResponse('A nodeKey or URL is required.'),
      404: errorResponse('Project or site-audit run not found. A known run that published no crawl returns 200 with the no-crawl state instead.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/dead-links',
    summary: 'List dead-link findings when checks were enabled',
    description: 'Returns a discriminated `disabled`, `complete`, `partial`, or `unavailable` state. A disabled check is never returned as an empty zero-result list.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'query', description: 'Historical site-audit run ID. Omit for the latest crawl.', schema: stringSchema },
      crawlCursorParameter,
      crawlLimitParameter,
    ],
    responses: {
      200: jsonResponse('Dead-link status and findings returned.', 'SiteCrawlDeadLinksResponseDto'),
      404: errorResponse('Project or site-audit run not found. A known run that published no crawl returns 200 with the no-crawl state instead.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/runs',
    summary: 'List Agent Readiness audit scan history',
    description: 'Returns every non-probe `site-audit` run for the project, newest first, including runs still queued or running and runs that failed. `hasCrawlData` says whether that scan published a page and internal-link crawl: a legacy score-only scan is listed with `hasCrawlData=false` rather than hidden, and the crawl-scoped reads answer it with their no-crawl state instead of a 404. `preferredRunId` identifies the default persisted scan shared by score/crawl reads, independently of the history page limit; an explicit selected run stays authoritative.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'limit', in: 'query', description: 'Max scans returned (most recent first). Defaults to 20; max 100.', schema: { type: 'integer', minimum: 1, maximum: 100 } },
    ],
    responses: {
      200: jsonResponse('Agent Readiness audit scan history returned.', 'SiteHealthScansResponseDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/runs/{runId}/progress',
    summary: 'Get exact stored Agent Readiness audit scan progress',
    description:
      'Returns durable run, crawl-attempt, and terminal graph-layout state for one exact non-probe site-audit run. It performs no network work and intentionally returns raw counters instead of a completion percentage.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'path', required: true, description: 'Exact site-audit run ID.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Exact stored Agent Readiness audit scan progress returned.', 'SiteAuditRunProgressDto'),
      404: errorResponse('Project or non-probe site-audit run not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent-readiness/runs/{runId}/page-health-preview',
    summary: 'Get a bounded, provisional Agent Readiness score preview',
    description:
      'Returns a small durable, provisional preview for one exact non-probe site-audit run while it is running: the count of audited pages plus at most 12 actionable low-score examples without finding prose. Queued scans return waiting. Terminal scans return no examples so callers use the immutable Agent Readiness results instead. It performs no network work.',
    tags: ['agent-readiness'],
    parameters: [
      nameParameter,
      { name: 'runId', in: 'path', required: true, description: 'Exact site-audit run ID.', schema: stringSchema },
    ],
    responses: {
      200: jsonResponse('Bounded provisional Agent Readiness score preview returned.', 'SiteAuditLivePageHealthDto'),
      404: errorResponse('Project or non-probe site-audit run not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/agent-readiness/runs',
    summary: 'Start an Agent Readiness audit scan (a site-audit run)',
    description:
      'Queues a `site-audit` run. The run discovers pages from the root, recursive sitemaps, and internal links, on the main domain and on each owned domain the scan includes (`sites`, else the project\'s saved `siteAuditDomains`). An active run is reused only when its persisted effective sitemap, budgets, depth, dead-link option, sites, and optional factor selections match exactly; a semantic mismatch returns 409.',
    tags: ['agent-readiness'],
    parameters: [nameParameter],
    requestBody: {
      required: false,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              expectedMainDomain: { ...stringSchema, description: 'Require the exact reviewed canonicalDomain. The resolved main domain is part of scan identity, even when this check is omitted.' },
              sitemapUrl: { ...stringSchema, description: 'Deprecated compatibility alias for the sitemap override.' },
              limit: { ...integerSchema, minimum: 1, maximum: 2_000, description: 'Deprecated compatibility alias for maxPages. Max 2000.' },
              maxPages: { ...integerSchema, minimum: 1, maximum: 50_000, description: 'Crawl page budget. When omitted, the project\'s saved budget (siteAuditMaxPages) applies, else the full site; max 50000.' },
              maxEdges: { ...integerSchema, minimum: 1, maximum: 1_000_000, description: 'Internal-link observation budget. When omitted the crawl engine derives it from the page count; max 1000000.' },
              maxDepth: { ...integerSchema, minimum: 0, maximum: 100, description: 'Maximum crawl depth from the root. Max 100.' },
              checkDeadLinks: { ...booleanSchema, default: false, description: 'Enable dead-link checking. Defaults to false.' },
              includeGeo: { ...booleanSchema, default: false, description: 'Opt in to geographic signals for location and service-area businesses. Part of scan identity.' },
              includeAgentSkills: { ...booleanSchema, default: true, description: 'Check discoverable actions, forms, and agent integrations by default. Set false to disable. Part of scan identity.' },
              sites: {
                type: 'array',
                maxItems: 21,
                items: { type: 'string', minLength: 1, maxLength: 253 },
                description: 'Owned domains this scan covers besides the main domain, which every scan covers. Each must be one of the project\'s owned domains; naming the main domain changes nothing. When omitted, the project\'s saved siteAuditDomains apply; [] scans the main domain only. The page budget is shared across every site. Part of scan identity.',
              },
            },
          },
        },
      },
    },
    responses: {
      200: jsonResponse('Site-audit run queued (or the in-flight run returned).', 'SiteAuditRunResponseDto'),
      400: errorResponse('Invalid site-audit request, or a site that is not one of the project\'s owned domains.'),
      409: errorResponse('The main domain changed or a crawl with different effective options is already queued or running.'),
      422: errorResponse('The site-audit executor is unavailable on this deployment.'),
      404: errorResponse('Project not found.'),
    },
  },
]

/**
 * Canonry-local routes not shipped by the shared api-routes package — added
 * at server startup through `ApiRoutesOptions.registerAuthenticatedRoutes`.
 * Surfaced here so the OpenAPI spec lists them. Consumers embedding api-routes
 * without the local Aero plugin will see `registerAuthenticatedRoutes` as
 * undefined and these entries will still appear in the spec, reflecting the
 * canonical canonry deployment contract.
 */
/**
 * Routes registered by canonry itself (the Aero agent layer in
 * `packages/canonry/src/agent/agent-routes.ts`) rather than this shared
 * api-routes plugin. Surfaced here so the OpenAPI spec emitted by
 * `canonry serve` (and consumed by the SDK codegen) lists them, but the
 * api-routes test app does NOT register the underlying handlers. Tests
 * that compare observed-routes-vs-spec-routes use this list to subtract
 * the canonry-local paths before asserting equality.
 */
export const canonryLocalRouteCatalog: OpenApiOperation[] = [
  {
    method: 'get', path: '/api/v1/projects/{name}/agent/conversations',
    summary: 'List or search Aero conversation history',
    description: 'Instance administrators only. Shared project notes survive conversation changes. Pass optional `q` (>= 2 chars) to FTS5 full-text search conversation titles and user/assistant message text across active and archived conversations (BM25-ranked). A caller-supplied UUID identifies a create request; retries return that conversation without changing the active one again. Mutations of an active conversation are refused while Aero is busy.',
    tags: ['agent'], parameters: [nameParameter, { name: 'offset', in: 'query', description: 'Conversations to skip.', schema: { type: 'integer', minimum: 0 } }, { name: 'limit', in: 'query', description: 'Page size (1–100, default 50).', schema: { type: 'integer', minimum: 1, maximum: 100 } }, { name: 'q', in: 'query', description: 'Optional full-text search query (>= 2 chars) over conversation titles and message text.', schema: { type: 'string', minLength: 2 } }],
    responses: { 200: jsonResponse('Conversation result.', 'AgentConversationList'), 400: errorResponse('Invalid request.'), 403: errorResponse('Instance administrator required.'), 404: errorResponse('Project or conversation not found.'), 409: errorResponse('Aero is busy or the ID is already in use.') },
  },
  {
    method: 'post', path: '/api/v1/projects/{name}/agent/conversations',
    summary: 'Start a new Aero conversation and preserve the previous one',
    description: 'Instance administrators only. Shared project notes survive conversation changes. A caller-supplied UUID identifies a create request; retries return that conversation without changing the active one again. Mutations of an active conversation are refused while Aero is busy.',
    tags: ['agent'], parameters: [nameParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/AgentConversationCreate' } } } },
    responses: { 200: jsonResponse('Conversation result.', 'AgentConversation'), 400: errorResponse('Invalid request.'), 403: errorResponse('Instance administrator required.'), 404: errorResponse('Project or conversation not found.'), 409: errorResponse('Aero is busy or the ID is already in use.') },
  },
  {
    method: 'get', path: '/api/v1/projects/{name}/agent/conversations/{id}',
    summary: 'Read an Aero conversation',
    description: 'Instance administrators only. Shared project notes survive conversation changes. A caller-supplied UUID identifies a create request; retries return that conversation without changing the active one again. Mutations of an active conversation are refused while Aero is busy.',
    tags: ['agent'], parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Project-owned conversation ID.', schema: stringSchema }],
    responses: { 200: jsonResponse('Conversation result.', 'AgentConversation'), 400: errorResponse('Invalid request.'), 403: errorResponse('Instance administrator required.'), 404: errorResponse('Project or conversation not found.'), 409: errorResponse('Aero is busy or the ID is already in use.') },
  },
  {
    method: 'post', path: '/api/v1/projects/{name}/agent/conversations/{id}/resume',
    summary: 'Resume an Aero conversation',
    description: 'Instance administrators only. Shared project notes survive conversation changes. A caller-supplied UUID identifies a create request; retries return that conversation without changing the active one again. Mutations of an active conversation are refused while Aero is busy.',
    tags: ['agent'], parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Project-owned conversation ID.', schema: stringSchema }],
    responses: { 200: jsonResponse('Conversation result.', 'AgentConversation'), 400: errorResponse('Invalid request.'), 403: errorResponse('Instance administrator required.'), 404: errorResponse('Project or conversation not found.'), 409: errorResponse('Aero is busy or the ID is already in use.') },
  },
  {
    method: 'delete', path: '/api/v1/projects/{name}/agent/conversations/{id}',
    summary: 'Delete an Aero conversation and its compaction summaries',
    description: 'Instance administrators only. Shared project notes survive conversation changes. A caller-supplied UUID identifies a create request; retries return that conversation without changing the active one again. Mutations of an active conversation are refused while Aero is busy.',
    tags: ['agent'], parameters: [nameParameter, { name: 'id', in: 'path', required: true, description: 'Project-owned conversation ID.', schema: stringSchema }],
    responses: { 200: jsonResponse('Conversation result.', 'AgentConversationDelete'), 400: errorResponse('Invalid request.'), 403: errorResponse('Instance administrator required.'), 404: errorResponse('Project or conversation not found.'), 409: errorResponse('Aero is busy or the ID is already in use.') },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent/transcript',
    summary: 'Get the rolling Aero transcript for this project',
    description:
      'Returns the full message history of the project-scoped Aero session plus the persisted model provider/id, `nextTurn` (the provider and model a turn that names neither would run on: the conversation\'s own model unless the `agent.provider` pin overrides it; null when no provider can run) and last-updated timestamp. Empty messages array when the project has no session yet. Administrator-only: a signed-in viewer, and any API key narrower than the install (read-only, or scoped to a single project), are refused with 403. There is one Aero session per project, so this is the operator conversation rather than metadata about it.',
    tags: ['agent'],
    parameters: [nameParameter],
    responses: {
      // TODO: Add `AgentTranscriptDto` Zod schema in contracts.
      200: rawJsonResponse('Transcript returned.', looseObjectSchema),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/agent/transcript',
    summary: 'Reset the Aero transcript + queued follow-ups',
    description:
      'Evicts any live Agent instance, clears the persisted messages and follow_up_queue. A subsequent prompt starts a fresh session. Administrator-only: a signed-in viewer, and any API key narrower than the install, are refused with 403.',
    tags: ['agent'],
    parameters: [nameParameter],
    responses: {
      // Returns { status: 'reset' } sentinel.
      200: rawJsonResponse('Session reset.', { type: 'object', properties: { status: { type: 'string', enum: ['reset'] } } }),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent/memory',
    summary: 'List or search durable Aero memory entries for a project',
    description:
      'Returns the project-scoped agent_memory rows newest-first, or BM25-ranked FTS5 matches when optional `q` (>= 2 chars) is provided. Includes both operator-authored notes (source `user`/`aero`) and LLM-authored compaction summaries (source `compaction`, key prefix `compaction:`). The N most-recent rows are also injected into the system prompt at every new session start. Administrator-only: a signed-in viewer, and any API key narrower than the install, are refused with 403.',
    tags: ['agent'],
    parameters: [
      nameParameter,
      { name: 'q', in: 'query', description: 'Optional full-text search query (>= 2 chars) over note keys and values.', schema: { type: 'string', minLength: 2 } },
      { name: 'limit', in: 'query', description: 'Optional maximum entries to return (1–100).', schema: { type: 'integer', minimum: 1, maximum: 100 } },
    ],
    responses: {
      // TODO: Add `AgentMemoryListResponse` Zod schema in contracts.
      200: rawJsonResponse('Memory entries returned.', looseObjectSchema),
      400: errorResponse('Invalid query parameter.'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'put',
    path: '/api/v1/projects/{name}/agent/memory',
    summary: 'Upsert a durable Aero memory entry',
    description:
      'Creates or replaces a project-scoped note (max 2 KB, max 128-char key). Same key replaces the prior value. Keys with the reserved `compaction:` prefix are rejected — that namespace is owned by transcript compaction. Administrator-only: a signed-in viewer, and any API key narrower than the install, are refused with 403.',
    tags: ['agent'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['key', 'value'],
            properties: {
              key: { type: 'string', description: 'Stable identifier for this note (max 128 chars).' },
              value: { type: 'string', description: 'Plain-text note body (max 2 KB).' },
            },
          },
        },
      },
    },
    responses: {
      // TODO: Add `AgentMemoryEntryDto` Zod schema in contracts.
      200: rawJsonResponse('Entry upserted.', looseObjectSchema),
      400: errorResponse('Validation failed (key length, value size, reserved prefix).'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'delete',
    path: '/api/v1/projects/{name}/agent/memory',
    summary: 'Delete a durable Aero memory entry',
    description:
      'Removes a single project-scoped note by key. Returns `status: missing` (non-error) when the key never existed. Keys with the reserved `compaction:` prefix are rejected — those notes are pruned automatically. Administrator-only: a signed-in viewer, and any API key narrower than the install, are refused with 403.',
    tags: ['agent'],
    parameters: [nameParameter],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            required: ['key'],
            properties: {
              key: { type: 'string', description: 'Exact key of the note to remove.' },
            },
          },
        },
      },
    },
    responses: {
      // Returns { status: 'removed' | 'missing' } sentinel.
      200: rawJsonResponse('Entry removed or already absent.', { type: 'object', properties: { status: { type: 'string', enum: ['removed', 'missing'] } } }),
      400: errorResponse('Validation failed (reserved prefix).'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'get',
    path: '/api/v1/projects/{name}/agent/providers',
    summary: 'List the LLM providers Aero can route to',
    description:
      'Returns every provider Aero knows about with its default model, whether a usable API key is configured, and where the key resolved from (`config` | `env`). `defaultProvider` is the provider a new session uses when a caller omits `provider` on the prompt endpoint: the `agent.provider` pin when one is set (even without a key), otherwise the first configured provider by priority. Path is project-scoped for auth symmetry; the response does not vary per project today. Administrator-only: a signed-in viewer, and any API key narrower than the install, are refused with 403, because each entry names a default model and which providers are configured is itself administrator knowledge.',
    tags: ['agent'],
    parameters: [nameParameter],
    responses: {
      200: jsonResponse('Providers returned.', 'AgentProvidersResponseDto'),
      404: errorResponse('Project not found.'),
    },
  },
  {
    method: 'post',
    path: '/api/v1/projects/{name}/agent/prompt',
    summary: 'Send a prompt to Aero and stream events back as SSE',
    description:
      'Posts a prompt into the project\'s Aero session and streams `AgentEvent` frames as `text/event-stream`. Each frame is `data: <JSON>\\n\\n`. The server brackets the stream with `{"type":"stream_open"}` and `{"type":"stream_close"}` control frames; `{"type":"error","message":"..."}` surfaces in-stream failures without collapsing the stream. Returns 409 `AGENT_BUSY` if another turn is already in flight for this project. Body field `scope` accepts "all" | "read-only"; omitted defaults to "read-only" (safe dashboard surface). Body field `profile` accepts "default" | "ads-operator"; omitted keeps the default Canonry operator surface with progressive toolkit loading. Optional context carries the displayed view and is resolved through project-scoped stored reads before generation. Optional limits lower or raise bounded tool-call/time limits (defaults 30 calls/180 seconds, maxima 100/600 seconds). The aero_turn_status event reports terminal reason and call counts. Disconnecting cancels generation; an already-dispatched operation may still settle. The CLI passes "all" to keep write tools available. Administrator-only: a signed-in viewer, and any API key narrower than the install, are refused with 403. Tools execute with the install root key, so this route is an operator surface regardless of the scope requested.',
    tags: ['agent'],
    parameters: [nameParameter],
    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/AgentPromptRequest' } } } },
    responses: {
      // Returns text/event-stream — codegen consumers should treat as a stream.
      200: { description: 'SSE stream of AgentEvent frames.', content: { 'text/event-stream': { schema: { type: 'string' } } } },
      400: errorResponse('Missing or empty prompt.'),
      404: errorResponse('Project not found.'),
      409: errorResponse('Another Aero turn is already in flight.'),
      422: errorResponse('No agent LLM provider has a key. The message names where to add one.'),
    },
  },
]

export function buildOpenApiDocument(info: OpenApiInfo = {}) {
  const BASE_PREFIX = '/api/v1'
  const prefix = info.routePrefix ?? BASE_PREFIX
  // Merge canonry-local routes (Aero) into the spec iff the caller opts in.
  // Api-routes' shared contract test builds the app without the local Aero
  // plugin, so we don't want to surface those entries in that path. canonry's
  // real `buildOpenApiDocument` call passes `includeCanonryLocal: true`.
  const fullCatalog = withLegacyAgentReadinessOperations(info.includeCanonryLocal
    ? [...routeCatalog, ...canonryLocalRouteCatalog]
    : routeCatalog)
  const paths = fullCatalog.reduce<Record<string, Record<string, unknown>>>((acc, route) => {
    // Strip the hardcoded prefix from the route path, then prepend the configured prefix
    const subpath = route.path.startsWith(BASE_PREFIX) ? route.path.slice(BASE_PREFIX.length) : route.path
    const fullPath = prefix + subpath
    const operation: Record<string, unknown> = {
      summary: route.summary,
      tags: route.tags,
      responses: route.responses,
      operationId: buildOperationId(route.method, route.path),
      'x-canonry-access': operationAccess(route.method, route.path),
    }

    if (route.description) operation.description = route.description
    if (route.parameters) operation.parameters = route.parameters
    if (route.requestBody) operation.requestBody = route.requestBody
    if (route.auth === false) operation.security = []
    if (route.deprecated) operation.deprecated = true

    const pathItem = acc[fullPath] ?? {}
    pathItem[route.method] = operation
    acc[fullPath] = pathItem
    return acc
  }, {})

  // Emit every registered Zod response schema as `components.schemas`.
  // Routes reference them via `$ref` so the spec stays DRY and codegen tools
  // can produce one TS type per schema. Conversion uses Zod v4's built-in
  // `z.toJSONSchema` — no third-party converter required.
  const schemas = buildComponentSchemas()

  return {
    // OpenAPI 3.0 (not 3.1) so `nullable: true` on emitted schemas is the
    // canonical nullability marker. `z.toJSONSchema(..., { target: 'openapi-3.0' })`
    // outputs `nullable: true`; declaring 3.1 would tell consumers (and the
    // hey-api codegen) to expect 3.1-style `type: ["string", "null"]` instead,
    // and they'd silently strip the `null` from optional fields.
    openapi: '3.0.0',
    info: {
      title: info.title ?? 'Canonry API',
      version: info.version ?? '0.0.0',
      description: info.description ?? 'REST API for Canonry projects, runs, analytics, integrations, and operator workflows.',
    },
    servers: [
      {
        url: '/',
      },
    ],
    security: [{ bearerAuth: [] }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'API key',
        },
      },
      schemas,
    },
    paths,
  }
}

/**
 * Every Agent Readiness route also answers at its earlier `technical-aeo`
 * path. The spec lists that path as a deprecated twin of the canonical
 * operation, with the same parameters and response, so generated clients and
 * agents move to the canonical name while existing callers keep working.
 */
function withLegacyAgentReadinessOperations(catalog: readonly OpenApiOperation[]): OpenApiOperation[] {
  return catalog.flatMap((route) => {
    const legacyPath = legacyAgentReadinessPath(route.path)
    if (!legacyPath) return [route]
    return [route, {
      ...route,
      path: legacyPath,
      deprecated: true,
      summary: `${route.summary} (deprecated path)`,
      description: `Deprecated alias of \`${route.method.toUpperCase()} ${route.path}\`, with the same parameters and response. Use the canonical path.`,
    }]
  })
}

export async function openApiRoutes(app: FastifyInstance, opts: OpenApiInfo = {}) {
  app.get('/openapi.json', { config: { skipInstanceAuth: true } }, async (_request, reply) => {
    return reply.type('application/json').send(buildOpenApiDocument(opts))
  })
}

function buildOperationId(method: HttpMethod, path: string): string {
  const parts = path
    .split('/')
    .filter(Boolean)
    .map((part) => {
      if (part.startsWith('{') && part.endsWith('}')) {
        return `by-${part.slice(1, -1)}`
      }
      return part
    })

  return [method, ...parts]
    .join('-')
    .replace(/[^a-z0-9]+(.)/gi, (_match, char: string) => char.toUpperCase())
    .replace(/^[^a-z]+/i, '')
}
