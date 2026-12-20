// Decisions made by the actual request handlers after transport decoding.
// Include every refusal and default, even when the input arrays are empty.
import { WinnabilityClasses } from '../../packages/contracts/src/content.ts'
import { SetupTrackStates } from '../../packages/contracts/src/project-setup.ts'
import { RunStatuses } from '../../packages/contracts/src/run.ts'
import {
  ADS_ACTIVATE_SCOPE,
  ADS_APPROVE_SCOPE,
  ADS_WRITE_SCOPE,
  RESEARCH_RUN_SCOPE,
  USERS_READ_SCOPE,
  WILDCARD_SCOPE,
} from '../../packages/contracts/src/scopes.ts'
import { AiReferralTrafficClasses } from '../../packages/contracts/src/traffic-class.ts'
import { UserRoles } from '../../packages/contracts/src/users.ts'

function route(file, name, ensures, options = {}) {
  return { file: 'packages/api-routes/src/' + file, name, ensures, ...options }
}

const queryFlag = [
  '(outcome === true) === (value === "1" || value === "true")',
  '(outcome === false) === (value === undefined || value === "" || value === "0" || value === "false")',
]

const declaredGrant = '(declared !== undefined && declared !== "" && declared in scopes)'
const operatorAllowed = '(!operatorOnly || operatorAccess)'
const adsGrant = '("ads.activate" in scopes || "ads.approve" in scopes || "ads.write" in scopes)'
const sitemapErrors = '(row.errors !== null && row.errors > 0)'
const sitemapWarnings = '(row.warnings !== null && row.warnings > 0)'

export const httpRules = [
  route('measurement-run-completeness.ts', 'isCompleteMeasurement', [
    '!planned ==> outcome',
    'planned && (!readable || hasUnboundSnapshot || missingSlots !== 0) ==> !outcome',
    'planned && readable && !hasUnboundSnapshot && missingSlots === 0 ==> outcome',
  ]),
  route('same-origin.ts', 'isWriteMethod', [
    'outcome === (method in ["DELETE", "PATCH", "POST", "PUT"])',
  ]),
  route('auth.ts', 'isOverviewRead', [
    'outcome === (rest !== null && rest in ["overview", "overview-summary", "visibility-report", "queries", "timeline", "competitors", "competitor-suggestions", "analytics/competitors", "analytics/metrics", "insights", "citations/visibility", "google/gsc/coverage", "bing/coverage"])',
  ]),
  route('auth.ts', 'instanceAccess', [
    '(outcome === "viewer") === (role !== undefined && role !== "admin")',
    '(outcome === "admin") === ((role === undefined || role === "admin") && !projectBound && "*" in scopes)',
    'outcome === "admin" || outcome === "viewer" || outcome === "narrow"',
  ], { strings: ['UserRole'], bindings: { UserRoles, WILDCARD_SCOPE } }),
  route('auth.ts', 'operatorKeyAllowed', [
    '!outcome === (viaCookie || projectBound || delegated || !approved)',
  ]),
  route('auth.ts', 'grantsPaidRead', [
    'outcome === ("*" in scopes || exists(s:string, s in allowedScopes && s in scopes))',
  ], { bindings: { WILDCARD_SCOPE } }),
  route('auth.ts', 'grantsAccountAccess', [
    'outcome === ("*" in scopes || "users.read" in scopes || "users.write" in scopes)',
  ], { constants: ['USERS_WRITE_SCOPE'], bindings: { USERS_READ_SCOPE, WILDCARD_SCOPE } }),
  route('auth.ts', 'restrictedWriteDecision', [
    '(outcome === "operator-required") === (operatorOnly && !operatorAccess)',
    `(outcome === "declared") === (${operatorAllowed} && ${declaredGrant})`,
    `(outcome === "check-ads-route") === (${operatorAllowed} && !${declaredGrant} && ${adsGrant})`,
    `(outcome === "denied") === (${operatorAllowed} && !${declaredGrant} && !${adsGrant})`,
  ], { bindings: { ADS_ACTIVATE_SCOPE, ADS_APPROVE_SCOPE, ADS_WRITE_SCOPE } }),
  route('auth.ts', 'researchAccess', [
    '(outcome === "viewer-disabled") === (viewerSession && !allowViewers)',
    '(outcome === "allowed") === ((!viewerSession || allowViewers) && ("*" in scopes || "research.run" in scopes))',
    'outcome === "allowed" || outcome === "viewer-disabled" || outcome === "missing-grant"',
  ], { bindings: { RESEARCH_RUN_SCOPE, WILDCARD_SCOPE } }),
  route('keys.ts', 'keyProjectAllowed', [
    'bound !== null ? (outcome === (target === bound)) : outcome',
  ]),
  route('keys.ts', 'keyScopeDecision', [
    // A narrow issuer may never default to wildcard. An already empty target can be revoked.
    '(outcome === "explicit-scopes-required") === (issuing && target.length === 0 && !("*" in held))',
    '(outcome === "broader") === (!("*" in held) && exists(s:string, s in target && !(s in held)))',
    '(outcome === "allowed") === ("*" in held || ((!issuing || target.length > 0) && forall(s:string, s in target ==> s in held)))',
  ], { bindings: { WILDCARD_SCOPE } }),

  route('error-response.ts', 'clientErrorCode', [
    '(outcome === null) === (status < 400 || status >= 500)',
    '(outcome === "AUTH_INVALID") === (status === 401)',
    '(outcome === "FORBIDDEN") === (status === 403)',
    '(outcome === "NOT_FOUND") === (status === 404)',
    '(outcome === "QUOTA_EXCEEDED") === (status === 429)',
    '(outcome === "VALIDATION_ERROR") === (status >= 400 && status < 500 && !(status in [401, 403, 404, 429]))',
  ], { output: 'string | null' }),
  route('connection-telemetry.ts', 'webhookResponseReason', [
    '(outcome === undefined) === (result.status >= 200 && result.status < 300)',
    '(outcome === "TIMEOUT") === (result.status === 0 && result.timedOut === true)',
    '(outcome === "NETWORK") === (result.status === 0 && result.timedOut !== true)',
    '(outcome === "HTTP_4XX") === (result.status >= 400 && result.status < 500)',
    '(outcome === "HTTP_5XX") === (result.status >= 500)',
    '(outcome === "UNSUPPORTED") === ((result.status !== 0 && result.status < 200) || (result.status >= 300 && result.status < 400))',
  ], { output: 'string | undefined' }),
  route('runs.ts', 'runListLimit', [
    '(outcome === null) === (parsed === null || (parsed !== undefined && parsed !== null && parsed <= 0))',
    'parsed === undefined ? outcome === 500 : true',
    'parsed !== undefined && parsed !== null && parsed > 0 ? (parsed >= 5000 ? outcome === 5000 : outcome === parsed) : true',
  ], { output: 'number | null' }),
  route('results-export.ts', 'parseFormat', [
    '(outcome === "json") === (value === undefined || value === "" || value === "json")',
    '(outcome === "csv") === (value === "csv")',
    'outcome === null || outcome === "json" || outcome === "csv"',
  ], { id: 'exportFormat', output: 'string | null' }),
  route('results-export.ts', 'parseIncludeProbes', queryFlag, { output: 'boolean | null' }),
  route('google.ts', 'parseReviewNegativeFlag', queryFlag, { output: 'boolean | null' }),

  route('sitemap-coverage.ts', 'googleSitemapState', [
    '(outcome.state === "pending" && outcome.statusLabel === "Processing") === row.isPending',
    `(outcome.state === "errors" && outcome.statusLabel === "Errors") === (!row.isPending && ${sitemapErrors})`,
    `(outcome.state === "warnings" && outcome.statusLabel === "Warnings") === (!row.isPending && !${sitemapErrors} && ${sitemapWarnings})`,
    `(outcome.state === "ok" && outcome.statusLabel === "Success") === (!row.isPending && !${sitemapErrors} && !${sitemapWarnings})`,
  ], { output: 'SitemapVerdict', strings: ['SitemapState'] }),
  route('measurement-overview.ts', 'displayedState', [
    '(outcome === "complete") === (status === "completed")',
    '(outcome === "partial") === (status === "partial")',
    '(outcome === "running") === (status === "running")',
    '(outcome === "queued") === (status === "queued")',
    '(outcome === "failed") === !(status in ["completed", "partial", "running", "queued"])',
  ], { bindings: { RunStatuses } }),
  route('measurement-portfolio-reads.ts', 'metricReason', [
    '(outcome === "identity_ambiguous") === (reason === "identity-ambiguous")',
    '(outcome === "no_population") === (reason === "no-population")',
    '(outcome === "not_applicable") === (reason in ["aliasless", "no-competitors", "no-project-aliases"])',
    '(outcome === "citation_not_measured") === (reason === "citation-not-measured")',
    '(outcome === "evidence_incomplete") === !(reason in ["identity-ambiguous", "no-population", "aliasless", "no-competitors", "no-project-aliases", "citation-not-measured"])',
  ], { id: 'portfolioMetricReason', strings: ['MeasurementMetricReason'] }),
  route('analytics.ts', 'rateBase', [
    'rateKey === "citationRate" ? outcome + citationNotMeasured === total : outcome === total',
  ]),
  route('project-setup.ts', 'isActive', [
    'outcome === (state in ["running", "queued"])',
  ], { id: 'setupIsActive', strings: ['SetupTrackState'], bindings: { SetupTrackStates } }),
  route('project-setup.ts', 'hasResult', [
    'outcome === (state in ["partial", "completed"])',
  ], { id: 'setupHasResult', strings: ['SetupTrackState'], bindings: { SetupTrackStates } }),
  route('ga-ai-referral-aggregation.ts', 'normalizeAiTrafficClass', [
    '(outcome === "organic") === (value !== "paid")',
    '(outcome === "paid") === (value === "paid")',
  ], { bindings: { AiReferralTrafficClasses } }),
  route('ga-ai-referral-aggregation.ts', 'pickWinningAttributionDimension', [
    '(outcome === "session") === ("session" in sessionsByDimension)',
    '(outcome === undefined) === !("session" in sessionsByDimension)',
  ], { constants: ['AI_ATTRIBUTION_PREFERRED_DIMENSION'], output: 'string | undefined' }),
  route('ga-referral-groups.ts', 'isPaidSocialChannel', [
    'outcome === (channelGroup === "Paid Social")',
  ], { constants: ['PAID_SOCIAL_CHANNEL_GROUP'] }),
  route('ga-source-mover.ts', 'moverOutranks', [
    // A candidate must clear both ends of the incumbent's interval, in either direction.
    'incumbent === null ? (outcome === (current !== prior)) : (outcome === ((current > prior + incumbent && current > prior - incumbent) || (current < prior + incumbent && current < prior - incumbent)))',
  ]),
  route('ga-measurement-analysis.ts', 'windowDays', [
    '(outcome === 30) === (window === "30d")',
    '(outcome === 60) === (window === "60d")',
    'outcome === 30 || outcome === 60 || outcome === 90',
  ], { id: 'gaMeasurementWindowDays', strings: ['GaMeasurementAnalysisWindow'], output: 'number' }),
  route('content.ts', 'winnabilityClassRank', [
    'winnabilityClass !== "ownable" ? outcome === 1 : outcome === 0',
  ], { strings: ['WinnabilityClass'], bindings: { WinnabilityClasses }, output: 'number' }),
]
