import { z } from 'zod'
import { withLegacyAgentReadinessPaths } from './technical-aeo.js'

export const operationAccessSchema = z.enum(['stored', 'live', 'write'])
export type OperationAccess = z.infer<typeof operationAccessSchema>
export const OperationAccesses = Object.freeze(operationAccessSchema.enum)

export const OPERATION_ACCESS_HEADER = 'x-canonry-access'
export const STORED_ONLY_HEADER = 'x-canonry-stored-only'

/** Provider reads and diagnostics whose result is not satisfied by stored data. */
export const LIVE_READ_OPERATIONS: ReadonlySet<string> = new Set([
  'POST /api/v1/projects/{name}/webflow/page-meta/preview',
  'GET /api/v1/projects/{name}/google/properties',
  'GET /api/v1/projects/{name}/google/gsc/report',
  'GET /api/v1/projects/{name}/google/gsc/sitemaps',
  'GET /api/v1/projects/{name}/gbp/accounts',
  'GET /api/v1/projects/{name}/gbp/local-posts',
  'GET /api/v1/projects/{name}/gbp/local-post',
  'GET /api/v1/projects/{name}/gbp/reviews/live',
  'GET /api/v1/projects/{name}/ga/properties',
  'GET /api/v1/projects/{name}/bing/sites',
  // Bing drill-downs and keyword research: one call to Bing per request.
  'GET /api/v1/projects/{name}/bing/query-pages',
  'GET /api/v1/projects/{name}/bing/page-queries',
  'GET /api/v1/projects/{name}/bing/query-history',
  'GET /api/v1/projects/{name}/bing/url-traffic',
  'GET /api/v1/projects/{name}/bing/url-children',
  'GET /api/v1/projects/{name}/bing/links',
  'GET /api/v1/projects/{name}/bing/fetched-urls',
  'GET /api/v1/projects/{name}/bing/keywords',
  'GET /api/v1/projects/{name}/doctor',
  'GET /api/v1/doctor',
  'GET /api/v1/backlinks/latest-release',
  'GET /api/v1/projects/{name}/google-ads/customers',
  'GET /api/v1/projects/{name}/gtm/accounts',
  'GET /api/v1/projects/{name}/gtm/accounts/{accountId}/containers',
  'GET /api/v1/projects/{name}/gtm/accounts/{accountId}/containers/{containerId}/workspaces',
  'GET /api/v1/projects/{name}/ads/account',
  'GET /api/v1/projects/{name}/ads/geo/search',
  'GET /api/v1/projects/{name}/ads/conversions/pixels',
  'GET /api/v1/projects/{name}/ads/conversions/event-settings',
  'GET /api/v1/projects/{name}/ads/live-delivery',
  'GET /api/v1/projects/{name}/webflow/status',
  'GET /api/v1/projects/{name}/webflow/onboard',
  'GET /api/v1/projects/{name}/webflow/pages',
  'GET /api/v1/projects/{name}/webflow/pages/{pageId}',
  'GET /api/v1/projects/{name}/webflow/collections',
  'GET /api/v1/projects/{name}/webflow/items',
  'GET /api/v1/projects/{name}/webflow/items/{itemId}',
  'GET /api/v1/projects/{name}/webflow/items/{itemId}/preview',
  'GET /api/v1/projects/{name}/webflow/items/{itemId}/schema-check',
  'GET /api/v1/projects/{name}/webflow/assets',
  'GET /api/v1/projects/{name}/webflow/inventory',
  'GET /api/v1/projects/{name}/webflow/seo-page',
  'GET /api/v1/projects/{name}/wordpress/status',
  'GET /api/v1/projects/{name}/wordpress/pages',
  'GET /api/v1/projects/{name}/wordpress/page',
  'GET /api/v1/projects/{name}/wordpress/posts',
  'GET /api/v1/projects/{name}/wordpress/posts/{id}',
  'GET /api/v1/projects/{name}/wordpress/schema',
  'GET /api/v1/projects/{name}/wordpress/schema/status',
  'GET /api/v1/projects/{name}/wordpress/llms-txt',
  'GET /api/v1/projects/{name}/wordpress/audit',
  'GET /api/v1/projects/{name}/wordpress/diff',
  'GET /api/v1/projects/{name}/wordpress/staging/status',
  'GET /api/v1/projects/{name}/discover/sessions/{id}/harvest',
  'GET /api/v1/cdp/status',
  'POST /api/v1/apply/preview',
  'POST /api/v1/projects/{name}/measurement-discovery',
  // Runs the saved connection's healthcheck: usually one small request on the provider account.
  'POST /api/v1/settings/providers/{name}/test',
])

/** POST previews that calculate from supplied or draft data without persistence. */
export const READ_SEMANTIC_OPERATIONS: ReadonlySet<string> = new Set([
  'POST /api/v1/projects/{name}/schedule/preview',
  'POST /api/v1/projects/{name}/seo/refresh-intents',
  'POST /api/v1/projects/{name}/measurement-plan/compile-preview',
  'POST /api/v1/projects/{name}/measurement-plan/diff-preview',
  'POST /api/v1/projects/{name}/measurement-plan/draft/actions/preview-assignments',
  'POST /api/v1/projects/{name}/measurement-plan/draft/actions/preview-group-membership',
  'POST /api/v1/projects/{name}/measurement-plan/draft/actions/preview-route-markets',
  'POST /api/v1/projects/{name}/measurement-plan/draft/actions/compile-preview',
  'POST /api/v1/projects/{name}/measurement-plan/draft/actions/diff-preview',
])

/** The methods the server's read-only key gate refuses, except for the previews in READ_SEMANTIC_OPERATIONS. */
const READ_ONLY_KEY_REFUSED_METHODS: ReadonlySet<string> = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/**
 * Whether a read-only key (`['read']`) may send an operation such as
 * `POST /api/v1/projects/{name}/schedule/preview`. The server's read-only gate
 * refuses every POST, PUT, PATCH and DELETE except the pure previews in
 * READ_SEMANTIC_OPERATIONS, whatever the operation's access class, so a
 * stored preview that keeps write-scope authorization is refused. A catalog
 * built for a read-only key lists only tools whose operations all pass. Other
 * gates (scopes, paid reads, project scope) still apply. The method may be in
 * any case, as in `operationAccess`.
 */
export function readOnlyKeyMaySend(operation: string): boolean {
  const separator = operation.indexOf(' ')
  if (separator < 0) return !READ_ONLY_KEY_REFUSED_METHODS.has(operation.toUpperCase())
  const method = operation.slice(0, separator).toUpperCase()
  return !READ_ONLY_KEY_REFUSED_METHODS.has(method) || READ_SEMANTIC_OPERATIONS.has(`${method} ${operation.slice(separator + 1)}`)
}

/** GET callbacks and provider-backed reads that have write side effects. */
export const WRITE_OPERATIONS: ReadonlySet<string> = new Set([
  'GET /api/v1/session',
  'GET /api/v1/auth/session',
  'GET /api/v1/auth/sessions',
  // Sign in with ChatGPT: each renews the sign-in session, and start,
  // callback and models also write sign-in state or refresh a plan token.
  'GET /api/v1/auth/chatgpt/status',
  'GET /api/v1/auth/chatgpt/start',
  'GET /api/v1/auth/chatgpt/callback',
  'GET /api/v1/auth/chatgpt/models',
  'GET /api/v1/google/callback',
  'GET /api/v1/projects/{name}/google/callback',
  'GET /api/v1/google-marketing/callback',
  'GET /api/v1/bing/callback',
  'GET /api/v1/projects/{name}/bing/coverage',
])

/** Stored reads and pure previews that retain write-scope authorization. */
export const STORED_READ_OPERATIONS: ReadonlySet<string> = new Set(withLegacyAgentReadinessPaths([
  'GET /api/v1/projects/{name}/webflow/seo-context',
  'GET /api/v1/projects/{name}/webflow/changes',
  'GET /api/v1/seo/operator/tasks/{id}',
  'GET /api/v1/projects/{name}/seo/context',
  'GET /api/v1/projects/{name}/seo/status',
  'GET /api/v1/projects/{name}/seo/profiles',
  'GET /api/v1/projects/{name}/seo/profiles/{id}',
  'GET /api/v1/projects/{name}/seo/runs',
  'GET /api/v1/projects/{name}/seo/runs/{id}',
  'GET /api/v1/projects/{name}/seo/overview',
  'GET /api/v1/projects/{name}/seo/trends',
  'GET /api/v1/projects/{name}/seo/keyword-metrics',
  'GET /api/v1/projects/{name}/seo/domain-intelligence',
  'GET /api/v1/projects/{name}/seo/ranked-keywords',
  'GET /api/v1/projects/{name}/seo/competitors',
  'GET /api/v1/projects/{name}/seo/keyword-gaps',
  'GET /api/v1/projects/{name}/seo/market-rankings',
  'GET /api/v1/projects/{name}/seo/market-rankings/summary',
  'GET /api/v1/projects/{name}/gbp/local-post-attempt',
  'GET /api/v1/projects/{name}/gbp/reviews/attempt',
  'GET /api/v1/openapi.json',
  'GET /api/v1/screenshots/{snapshotId}',
  'GET /api/v1/projects/{name}/agent-readiness/runs/{runId}/page-health-preview',
  'POST /api/v1/projects/{name}/competitor-changes/preview',
  'POST /api/v1/projects/{name}/queries/replace-preview',
  // Builds the change and a review token from the stored workspace; only the commit writes.
  'POST /api/v1/projects/{name}/query-tracking/preview',
  'GET /api/v1/projects/{name}/ga/acquisition',
  'GET /api/v1/projects/{name}/traffic/referral-assessment',
  'GET /api/v1/projects/{name}/traffic/samples',
  'GET /api/v1/projects/{name}/traffic/agent-journeys',
  'GET /api/v1/projects/{name}/traffic/agent-journeys/{journeyId}',
  'GET /api/v1/projects/{name}/traffic/unrecognized-agents',
  'GET /api/v1/projects/{name}/journeys/summary',
  'GET /api/v1/projects/{name}/journeys',
  'GET /api/v1/projects/{name}/journeys/{visitorKey}',
  'GET /api/v1/projects/{name}/sentiment/settings',
  'GET /api/v1/projects/{name}/sentiment',
  'GET /api/v1/projects/{name}/sentiment/evidence',
  'GET /api/v1/projects/{name}/sentiment/compare',
  'GET /api/v1/projects/{name}/sentiment/backfill-preview',
  'GET /api/v1/projects/{name}/sentiment/jobs',
  'GET /api/v1/projects/{name}/sentiment/jobs/{jobId}',
  'GET /api/v1/operations/logs',
  'GET /api/v1/projects',
  'GET /api/v1/projects/{name}',
  'GET /api/v1/projects/{name}/delete-preview',
  'GET /api/v1/projects/{name}/locations',
  'GET /api/v1/projects/{name}/export',
  'GET /api/v1/projects/{name}/results/export',
  'GET /api/v1/projects/{name}/queries',
  'GET /api/v1/projects/{name}/keywords',
  'GET /api/v1/projects/{name}/topics',
  'GET /api/v1/projects/{name}/competitors',
  'GET /api/v1/projects/{name}/answer-mentions',
  'GET /api/v1/projects/{name}/competitor-suggestions',
  'GET /api/v1/projects/{name}/analytics/competitors',
  'GET /api/v1/projects/{name}/competitor-auto-aliases',
  'GET /api/v1/projects/{name}/measurement-plan',
  'GET /api/v1/projects/{name}/measurement-plan/versions',
  'GET /api/v1/projects/{name}/measurement-plan/versions/{revision}',
  'GET /api/v1/projects/{name}/measurement-report',
  'GET /api/v1/projects/{name}/measurement-setup',
  'GET /api/v1/projects/{name}/measurement-plan/draft',
  'GET /api/v1/projects/{name}/measurement-plan/draft/targets',
  'GET /api/v1/projects/{name}/measurement-plan/draft/assignments',
  'GET /api/v1/projects/{name}/measurement-plan/draft/groups',
  'GET /api/v1/projects/{name}/measurement-overview',
  'GET /api/v1/projects/{name}/visibility-report',
  'GET /api/v1/projects/{name}/query-tracking',
  'GET /api/v1/projects/{name}/measurement-property-evidence',
  'GET /api/v1/projects/{name}/measurement-portfolio-summary',
  'GET /api/v1/projects/{name}/measurement-property-questions',
  'GET /api/v1/projects/{name}/measurement-question-result',
  'GET /api/v1/projects/{name}/measurement-property-competitors',
  'GET /api/v1/projects/{name}/measurement-changes',
  'GET /api/v1/projects/{name}/measurement-data-quality',
  'GET /api/v1/projects/{name}/measurement-query-sets',
  'GET /api/v1/projects/{name}/measurement-query-sets/{setId}',
  'GET /api/v1/projects/{name}/measurement-query-templates',
  'GET /api/v1/projects/{name}/research/runs',
  'GET /api/v1/projects/{name}/research/runs/{runId}',
  'GET /api/v1/projects/{name}/organic-evidence',
  'GET /api/v1/projects/{name}/runs',
  'GET /api/v1/projects/{name}/runs/latest',
  'GET /api/v1/projects/{name}/run-admission',
  'GET /api/v1/projects/{name}/run-preview',
  'GET /api/v1/projects/{name}/setup',
  'GET /api/v1/runs',
  'GET /api/v1/runs/attention',
  'GET /api/v1/runs/{id}',
  'GET /api/v1/runs/{id}/completeness',
  'GET /api/v1/projects/{name}/history',
  'GET /api/v1/history',
  'GET /api/v1/projects/{name}/snapshots',
  'GET /api/v1/projects/{name}/timeline',
  'GET /api/v1/project-overviews',
  'GET /api/v1/projects/{name}/analytics/report',
  'GET /api/v1/projects/{name}/analytics/metrics',
  'GET /api/v1/projects/{name}/analytics/gaps',
  'GET /api/v1/projects/{name}/analytics/sources',
  'GET /api/v1/projects/{name}/visibility-stats',
  'GET /api/v1/projects/{name}/visibility-compare',
  'GET /api/v1/projects/{name}/snapshots/diff',
  'GET /api/v1/settings',
  'GET /api/v1/settings/providers/{name}',
  'GET /api/v1/settings/seo',
  'GET /api/v1/keys',
  'GET /api/v1/keys/self',
  'GET /api/v1/users',
  'GET /api/v1/users/invitations',
  'GET /api/v1/projects/{name}/schedules',
  'GET /api/v1/projects/{name}/schedule',
  'GET /api/v1/notifications/events',
  'GET /api/v1/projects/{name}/notifications',
  'GET /api/v1/telemetry',
  'GET /api/v1/projects/{name}/runs/{runId}/browser-diff',
  'GET /api/v1/projects/{name}/google/connections',
  'GET /api/v1/projects/{name}/google/gsc/ai-performance',
  'GET /api/v1/projects/{name}/google/connections/{type}/sign-ins',
  'GET /api/v1/projects/{name}/google/gsc/performance',
  'GET /api/v1/projects/{name}/google/gsc/surfaces',
  'GET /api/v1/projects/{name}/google/gsc/ai-pages',
  'GET /api/v1/projects/{name}/google/gsc/performance/daily',
  'GET /api/v1/projects/{name}/google/gsc/top-pages',
  'GET /api/v1/projects/{name}/google/gsc/query-totals',
  'GET /api/v1/projects/{name}/google/gsc/query-pages',
  'GET /api/v1/projects/{name}/google/gsc/inspections',
  'GET /api/v1/projects/{name}/google/gsc/rich-result-issues',
  'GET /api/v1/projects/{name}/google/gsc/deindexed',
  'GET /api/v1/projects/{name}/google/gsc/coverage',
  'GET /api/v1/projects/{name}/google/gsc/coverage/history',
  'GET /api/v1/projects/{name}/gbp/locations',
  'GET /api/v1/projects/{name}/ads/status',
  'GET /api/v1/projects/{name}/ads/operations',
  'GET /api/v1/projects/{name}/ads/operations/{operationKey}',
  'GET /api/v1/projects/{name}/ads/campaigns',
  'GET /api/v1/projects/{name}/ads/insights',
  'GET /api/v1/projects/{name}/ads/summary',
  'GET /api/v1/projects/{name}/ads/delivery-diagnostics',
  'GET /api/v1/projects/{name}/gbp/metrics',
  'GET /api/v1/projects/{name}/gbp/keywords',
  'GET /api/v1/projects/{name}/gbp/place-actions',
  'GET /api/v1/projects/{name}/gbp/lodging',
  'GET /api/v1/projects/{name}/gbp/attributes',
  'GET /api/v1/projects/{name}/gbp/places',
  'GET /api/v1/projects/{name}/gbp/reviews',
  'GET /api/v1/projects/{name}/gbp/summary',
  'GET /api/v1/projects/{name}/google-ads/status',
  'GET /api/v1/projects/{name}/gtm/status',
  'GET /api/v1/projects/{name}/conversion-tracking/options',
  'GET /api/v1/projects/{name}/google-ads/performance',
  'GET /api/v1/projects/{name}/google-ads/snapshots',
  'GET /api/v1/projects/{name}/google-ads/snapshots/{snapshotId}',
  'GET /api/v1/projects/{name}/gtm/snapshots',
  'GET /api/v1/projects/{name}/gtm/snapshots/{snapshotId}',
  'GET /api/v1/projects/{name}/conversion-tracking/contracts',
  'GET /api/v1/projects/{name}/conversion-tracking/contracts/{contractId}',
  'GET /api/v1/projects/{name}/conversion-tracking/contracts/{contractId}/integrity',
  'GET /api/v1/projects/{name}/bing/status',
  'GET /api/v1/projects/{name}/bing/coverage/history',
  'GET /api/v1/projects/{name}/bing/inspections',
  'GET /api/v1/projects/{name}/bing/performance',
  'GET /api/v1/projects/{name}/bing/traffic',
  'GET /api/v1/projects/{name}/bing/queries',
  'GET /api/v1/projects/{name}/bing/pages',
  'GET /api/v1/projects/{name}/bing/crawl-stats',
  'GET /api/v1/projects/{name}/bing/sitemaps',
  'GET /api/v1/projects/{name}/bing/site',
  'GET /api/v1/projects/{name}/indexnow',
  'GET /api/v1/projects/{name}/indexnow/submissions',
  'GET /api/v1/projects/{name}/bing/keyword-demand',
  'GET /api/v1/projects/{name}/bing/link-history',
  'GET /api/v1/projects/{name}/sitemaps',
  'GET /api/v1/projects/{name}/traffic/sources',
  'GET /api/v1/projects/{name}/traffic/status',
  'GET /api/v1/projects/{name}/traffic/analytics',
  'GET /api/v1/projects/{name}/traffic/sources/{id}',
  'GET /api/v1/projects/{name}/traffic/events',
  'GET /api/v1/projects/{name}/traffic/pages',
  'GET /api/v1/projects/{name}/ga/status',
  'GET /api/v1/projects/{name}/ga/measurement-analysis',
  'GET /api/v1/projects/{name}/ga/search-landing-pages',
  'GET /api/v1/projects/{name}/ga/pages',
  'GET /api/v1/projects/{name}/history/summary',
  'GET /api/v1/history/summary',
  'GET /api/v1/projects/{name}/notes',
  'GET /api/v1/projects/{name}/ga/traffic',
  'GET /api/v1/projects/{name}/ga/ai-referral-history',
  'GET /api/v1/projects/{name}/ga/ai-referral-daily',
  'GET /api/v1/projects/{name}/ga/social-referral-history',
  'GET /api/v1/projects/{name}/ga/social-referral-trend',
  'GET /api/v1/projects/{name}/ga/attribution-trend',
  'GET /api/v1/projects/{name}/ga/overview',
  'GET /api/v1/projects/{name}/ga/session-history',
  'GET /api/v1/projects/{name}/ga/coverage',
  'GET /api/v1/web-analytics/providers',
  'GET /api/v1/projects/{name}/web-analytics/status',
  'GET /api/v1/projects/{name}/web-analytics/ai-referrals',
  'GET /api/v1/projects/{name}/social-stats/status',
  'GET /api/v1/projects/{name}/social-stats/posts',
  'GET /api/v1/projects/{name}/content/targets',
  'GET /api/v1/projects/{name}/content/sources',
  'GET /api/v1/projects/{name}/content/gaps',
  'GET /api/v1/projects/{name}/content/domain-classifications',
  'GET /api/v1/projects/{name}/content/recommendations/{targetRef}/brief',
  'GET /api/v1/projects/{name}/content/dismissals',
  'GET /api/v1/projects/{name}/content/recommendations/{targetRef}/analysis',
  'GET /api/v1/projects/{name}/insights',
  'GET /api/v1/projects/{name}/insights/{id}',
  'GET /api/v1/projects/{name}/health/latest',
  'GET /api/v1/projects/{name}/health/history',
  'GET /api/v1/projects/{name}/citations/visibility',
  'GET /api/v1/projects/{name}/citations/urls',
  'GET /api/v1/projects/{name}/citations/social',
  'GET /api/v1/projects/{name}/source-owners',
  'GET /api/v1/projects/{name}/overview',
  'GET /api/v1/projects/{name}/overview-summary',
  'GET /api/v1/projects/{name}/search',
  'GET /api/v1/mcp/profile',
  'GET /api/v1/status',
  'GET /api/v1/projects/{name}/answerability',
  'GET /api/v1/backlinks/status',
  'GET /api/v1/backlinks/syncs',
  'GET /api/v1/backlinks/syncs/latest',
  'GET /api/v1/backlinks/releases',
  'GET /api/v1/projects/{name}/backlinks/summary',
  'GET /api/v1/projects/{name}/backlinks/domains',
  'GET /api/v1/projects/{name}/backlinks/sources',
  'GET /api/v1/projects/{name}/backlinks/history',
  'GET /api/v1/projects/{name}/agent/conversations',
  'GET /api/v1/projects/{name}/agent/conversations/{id}',
  'GET /api/v1/projects/{name}/agent/transcript',
  'GET /api/v1/projects/{name}/agent/memory',
  'GET /api/v1/projects/{name}/agent/providers',
  'GET /api/v1/projects/{name}/discover/sessions',
  'GET /api/v1/projects/{name}/discover/sessions/{id}',
  'GET /api/v1/projects/{name}/discover/sessions/{id}/promote',
  'GET /api/v1/projects/{name}/agent-readiness',
  'GET /api/v1/projects/{name}/agent-readiness/pages',
  'GET /api/v1/projects/{name}/agent-readiness/trend',
  'GET /api/v1/projects/{name}/trends',
  'GET /api/v1/projects/{name}/agent-readiness/crawl',
  'GET /api/v1/projects/{name}/agent-readiness/subgraph',
  'GET /api/v1/projects/{name}/agent-readiness/path',
  'GET /api/v1/projects/{name}/agent-readiness/changes',
  'GET /api/v1/projects/{name}/agent-readiness/graph',
  'GET /api/v1/projects/{name}/agent-readiness/crawl/pages',
  'GET /api/v1/projects/{name}/agent-readiness/crawl/pages/audit',
  'GET /api/v1/projects/{name}/agent-readiness/issues',
  'GET /api/v1/projects/{name}/agent-readiness/issues/{issueId}/pages',
  'GET /api/v1/projects/{name}/agent-readiness/structure',
  'GET /api/v1/projects/{name}/agent-readiness/internal-links',
  'GET /api/v1/projects/{name}/agent-readiness/internal-links/neighbors',
  'GET /api/v1/projects/{name}/agent-readiness/dead-links',
  'GET /api/v1/projects/{name}/agent-readiness/runs',
  'GET /api/v1/projects/{name}/agent-readiness/runs/{runId}/progress',
]))

/**
 * Classify an operation. Unknown GETs fail closed as live provider work so a
 * newly added route cannot quietly become a free stored read. Callers with a
 * complete local catalog may provide a different fallback explicitly.
 */
export function operationAccess(method: string, pathTemplate: string, unknownGetAccess: OperationAccess = OperationAccesses.live): OperationAccess {
  const verb = method.toUpperCase()
  const operation = `${verb} ${pathTemplate}`
  return classifyOperation(verb, {
    write: WRITE_OPERATIONS.has(operation),
    preview: READ_SEMANTIC_OPERATIONS.has(operation),
    stored: STORED_READ_OPERATIONS.has(operation),
    live: LIVE_READ_OPERATIONS.has(operation),
  }, unknownGetAccess)
}

function classifyOperation(
  method: string,
  listed: { write: boolean; preview: boolean; stored: boolean; live: boolean },
  fallback: OperationAccess,
): OperationAccess {
  if (listed.write) return OperationAccesses.write
  if (listed.stored || (method !== 'GET' && listed.preview)) return OperationAccesses.stored
  if (listed.live) return OperationAccesses.live
  return method === 'GET' ? fallback : OperationAccesses.write
}

export function maxOperationAccess(accesses: readonly OperationAccess[]): OperationAccess {
  if (accesses.includes(OperationAccesses.write)) return OperationAccesses.write
  if (accesses.includes(OperationAccesses.live)) return OperationAccesses.live
  return OperationAccesses.stored
}

function apiPath(pathname: string): string {
  try {
    pathname = new URL(pathname, 'http://canonry.invalid').pathname
  } catch {
    pathname = pathname.split('?', 1)[0] ?? pathname
  }
  const marker = pathname.indexOf('/api/v1')
  const path = marker >= 0 ? `/api/v1${pathname.slice(marker + '/api/v1'.length)}` : pathname
  // Fastify exposes registered routes as /projects/:name/... while the
  // operation catalog uses {name} placeholders. Normalize both forms before
  // matching so guards classify the route before its handler runs.
  return path.replace(/:(\w+)/g, '{$1}')
}

function templateMatches(template: string, pathname: string): boolean {
  const templateParts = template.split('/').filter(Boolean)
  const pathParts = pathname.split('/').filter(Boolean)
  return templateParts.length === pathParts.length && templateParts.every((part, index) => (part.startsWith('{') && part.endsWith('}')) || part === pathParts[index])
}

/** Return the registered operation key for a URL, or a concrete fallback key. */
export function matchOperationTemplate(method: string, pathname: string): string {
  const path = apiPath(pathname)
  const operationMethod = method.toUpperCase()
  const known = [...WRITE_OPERATIONS, ...LIVE_READ_OPERATIONS, ...READ_SEMANTIC_OPERATIONS, ...STORED_READ_OPERATIONS]
    .find(operation => operation.startsWith(`${operationMethod} `) && templateMatches(operation.slice(operationMethod.length + 1), path))
  return known ?? `${operationMethod} ${path}`
}
