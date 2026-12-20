// Business decisions on persisted observations and validated request fields.
// These rules use the source schema for object inputs and check its scalar
// projections over every value, including missing legacy data where allowed.
import {
  answerEvidenceSchema,
  CitationBases,
  CompletionStatuses,
  CITATION_ELIGIBLE_RELATIONSHIPS,
  SourceRelationships,
} from '../../packages/contracts/src/answer-evidence.ts'
import {
  conversionTrackingIntegrityEvidenceSchema,
  ConversionTrackingIntegrityStatuses,
  ConversionTrackingRuntimeObservations,
  ConversionTrackingStaticCheckStates,
} from '../../packages/contracts/src/conversion-tracking.ts'
import { gaSearchLandingMetricsSchema } from '../../packages/contracts/src/ga.ts'
import { GscReportDimensions, GscReportScopes, GscReportTypes } from '../../packages/contracts/src/google.ts'
import { LOCATION_REDIRECT_STATUSES } from '../../packages/contracts/src/http-status.ts'
import { IndexNowSubmissionOutcomes } from '../../packages/contracts/src/indexnow.ts'
import { measurementConfigSchema } from '../../packages/contracts/src/measurement.ts'
import { MentionIdentities } from '../../packages/contracts/src/mention-identity.ts'
import { OperationAccesses } from '../../packages/contracts/src/operation-access.ts'
import { ProviderNames } from '../../packages/contracts/src/provider.ts'
import { RetrievalStatuses } from '../../packages/contracts/src/retrieval.ts'
import { CitationStates, RunKinds, RunStatuses, RunTriggers } from '../../packages/contracts/src/run.ts'
import { refreshKinds, SchedulableRunKinds } from '../../packages/contracts/src/schedule.ts'
import {
  SiteCrawlEdgeRelations,
  SiteCrawlLinkPlacements,
  siteCrawlPlacementOccurrencesSchema,
  SiteHealthTemplateDetections,
} from '../../packages/contracts/src/technical-aeo.ts'

function contract(file, name, ensures, options = {}) {
  return { file: 'packages/contracts/src/' + file, name, ensures, ...options }
}

const explicit = '("explicit-citation" in relationships)'
const support = '("answer-support" in relationships)'
const consistent = '(evidence.staticCheck === "consistent")'
const present = '(occurrences !== null && occurrences !== undefined)'

const used = '(sourceCount > 0 || searchEventCount > 0 || (reportedSearchCount !== null && reportedSearchCount > 0))'
const observable = '(observability === "events" && completion === "complete")'
const batchFinish = '(opts.hadProviderBatch && run.finishedAt !== null && run.finishedAt !== "")'
const invalidScope = '(input.scope === "generativeAi" && !(input.type in ["web", "webMultimodal", "discover"]))'
const invalidQuery = '(input.dimension === "query" && (input.scope === "generativeAi" || input.type in ["googleNews", "webMultimodal", "discover"]))'
const invalidDevice = '(input.dimension === "device" && input.type === "discover")'

export const contractsRules = [
  contract('formatting.ts', 'calendarSpan', [
    '(outcome === null) === (first === null || last === null || first > last)',
    'first !== null && last !== null && first <= last ==> outcome === last - first + 1',
  ], { output: 'number | null' }),
  contract('formatting.ts', 'shiftedDay', [
    'outcome >= 0',
    'outcome <= 3652424',
    'day + delta < 0 ==> outcome === 0',
    'day + delta > 3652424 ==> outcome === 3652424',
    'day + delta >= 0 && day + delta <= 3652424 ==> outcome === day + delta',
  ], { constants: ['LAST_DAY'] }),
  contract('operation-access.ts', 'classifyOperation', [
    'listed.write ==> outcome === "write"',
    '!listed.write && (listed.stored || (method !== "GET" && listed.preview)) ==> outcome === "stored"',
    '!listed.write && !listed.stored && (method === "GET" || !listed.preview) && listed.live ==> outcome === "live"',
    '!listed.write && !listed.stored && !listed.live && method === "GET" ==> outcome === fallback',
    '!listed.stored && !listed.live && !listed.preview && method !== "GET" ==> outcome === "write"',
  ], { bindings: { OperationAccesses }, strings: ['OperationAccess'] }),
  contract('operation-access.ts', 'maxOperationAccess', [
    '(outcome === "write") === ("write" in accesses)',
    '(outcome === "stored") === (!("live" in accesses) && !("write" in accesses))',
    '(outcome === "live") === ("live" in accesses && !("write" in accesses))',
  ], { bindings: { OperationAccesses }, strings: ['OperationAccess'] }),
  contract('answer-evidence.ts', 'isCitationEligibleRelationship', [
    'outcome === (relationship in ["explicit-citation", "answer-support"])',
  ], { strings: ['SourceRelationship'], bindings: { CITATION_ELIGIBLE_RELATIONSHIPS } }),
  contract('answer-evidence.ts', 'citationBasisFor', [
    `(outcome === "none") === (!${explicit} && !${support})`,
    `(outcome === "explicit-citation") === (${explicit} && !${support})`,
    `(outcome === "answer-support") === (!${explicit} && ${support})`,
    `(outcome === "mixed") === (${explicit} && ${support})`,
  ], { strings: ['SourceRelationship'], bindings: { CitationBases, SourceRelationships } }),
  contract('answer-evidence.ts', 'hasDirectCitedUrls', [
    '!outcome === (!evidence.citationMeasurable || !evidence.directSourceUrls)',
  ], { schemas: { answerEvidenceSchema } }),
  contract('answer-evidence.ts', 'retrievalFromEvidence', [
    `(outcome === "used") === ${used}`,
    `(outcome === "not-used") === (!${used} && ${observable})`,
    `(outcome === "unknown") === (!${used} && !${observable})`,
  ], { strings: ['RetrievalObservability', 'CompletionStatus'], bindings: { CompletionStatuses, RetrievalStatuses } }),
  contract('citation-measurement.ts', 'engineReturnsSources', [
    '!outcome === (provider === "local")',
  ], { bindings: { ProviderNames } }),
  contract('citation-measurement.ts', 'readCitationState', [
    '(outcome === "not-measured") === (row.provider === "local" || row.citationState === "not-measured" || (row.retrievalStatus === "not-applicable" && row.citationState === "not-cited"))',
    'outcome === "not-measured" || outcome === row.citationState',
  ], { strings: ['CitationState', 'RetrievalStatus'], bindings: { CitationStates, RetrievalStatuses } }),
  contract('citation-measurement.ts', 'isCitationStateMeasured', [
    '!outcome === (state === "not-measured")',
  ], { strings: ['CitationState'], bindings: { CitationStates } }),
  contract('citations.ts', 'citationStateToCited', [
    '(outcome === null) === (state === "not-measured")',
    '(outcome === true) === (state === "cited")',
    '(outcome === false) === !(state in ["cited", "not-measured"])',
  ], { strings: ['CitationState'], bindings: { CitationStates }, output: 'boolean | null' }),
  contract('mention-identity.ts', 'countsAsMention', [
    '!outcome === (!nameMatched || identity === "wrong-subject")',
  ], { strings: ['MentionIdentity'], bindings: { MentionIdentities } }),
  contract('answer-visibility.ts', 'visibilityStateFromAnswerMentioned', [
    'answerMentioned === true ? outcome === "visible" : outcome === "not-visible"',
  ]),
  contract('answer-visibility.ts', 'mentionStateFromAnswerMentioned', [
    'answerMentioned === true ? outcome === "mentioned" : outcome === "not-mentioned"',
  ]),
  contract('visibility-stats.ts', 'isVisibilityCompareClassMetric', [
    'outcome === (key in ["mention-rate-branded", "cited-rate-branded", "mention-rate-non-brand", "cited-rate-non-brand"])',
  ], { strings: ['VisibilityCompareMetricKey'], constants: ['VISIBILITY_COMPARE_CLASS_METRIC_KEYS'] }),
  contract('what-changed.ts', 'isWhatChangedActiveRun', [
    'outcome === (run.trigger !== "probe" && run.status in ["running", "queued"] && run.kind === "answer-visibility")',
  ], { bindings: { RunKinds, RunStatuses, RunTriggers } }),

  contract('conversion-tracking.ts', 'deriveConversionTrackingIntegrityStatus', [
    `(outcome === "configured") === !${consistent}`,
    `(outcome === "statically-consistent") === (${consistent} && !evidence.runtimeVerificationRequired)`,
    `(outcome === "observed") === (${consistent} && evidence.runtimeVerificationRequired && evidence.runtimeObservation === "observed")`,
    `(outcome === "runtime-unverified") === (${consistent} && evidence.runtimeVerificationRequired && evidence.runtimeObservation !== "observed")`,
  ], {
    schemas: { conversionTrackingIntegrityEvidenceSchema },
    bindings: { ConversionTrackingStaticCheckStates, ConversionTrackingIntegrityStatuses, ConversionTrackingRuntimeObservations },
  }),
  contract('measurement.ts', 'countsKeyEvents', [
    '!outcome === (config.countKeyEvents === false)',
  ], { schemas: { measurementConfigSchema } }),
  contract('google.ts', 'gscReportValidationError', [
    `(outcome === null) === (!${invalidScope} && !${invalidQuery} && !${invalidDevice})`,
    `(outcome === "Generative AI performance is available for web, webMultimodal and discover only.") === ${invalidScope}`,
    `(outcome === "Google does not report queries for generative AI, multimodal Search, Discover or Google News.") === (!${invalidScope} && ${invalidQuery})`,
    `(outcome === "Discover does not support a device breakdown.") === ${invalidDevice}`,
  ], {
    strings: ['GscReportScope', 'GscReportDimension', 'GscReportType'],
    bindings: { GscReportScopes, GscReportDimensions, GscReportTypes },
    output: 'string | null',
  }),
  contract('ga.ts', 'gaSearchLandingHasSearchData', [
    '!outcome === (total.organicGoogleSearchClicks <= 0 && total.organicGoogleSearchImpressions <= 0)',
  ], { schemas: { gaSearchLandingMetricsSchema } }),
  contract('traffic-class.ts', 'aiReferralClassCounts', [
    'outcome.total === total',
    'outcome.organic === organic',
    'outcome.paid === paid',
    'total >= organic + paid ? outcome.unknown + organic + paid === total : outcome.unknown === 0',
  ], { output: 'AiReferralClassCounts' }),
  contract('http-status.ts', 'isLocationRedirectStatus', [
    'outcome === (status in [301, 302, 303, 307, 308])',
  ], { bindings: { LOCATION_REDIRECT_STATUSES } }),
  contract('indexnow.ts', 'indexNowOutcomeTookUrls', [
    'outcome === (submission in ["accepted", "pending-key-validation"])',
  ], { strings: ['IndexNowSubmissionOutcome'], bindings: { IndexNowSubmissionOutcomes } }),
  contract('indexnow.ts', 'indexNowSubmissionOutcome', [
    '(outcome === "pending-key-validation") === (httpStatus === 202)',
    '(outcome === "accepted") === (httpStatus !== null && httpStatus >= 200 && httpStatus < 300 && httpStatus !== 202)',
    '(outcome === "rate-limited") === (httpStatus === 429)',
    '(outcome === "rejected") === (httpStatus !== null && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 429)',
    '(outcome === "failed") === (httpStatus === null || httpStatus < 200 || (httpStatus >= 300 && httpStatus < 400) || httpStatus >= 500)',
  ], { bindings: { IndexNowSubmissionOutcomes } }),

  contract('run-fill.ts', 'runFillAgeAnchor', [
    `${batchFinish} ? outcome.basis === "finished" : outcome.basis === "started"`,
    `${batchFinish} ? outcome.anchor === run.finishedAt : (run.startedAt !== null ? outcome.anchor === run.startedAt : outcome.anchor === run.createdAt)`,
  ], { output: 'RunFillAgeAnchor', strings: ["'started' | 'finished'"] }),
  contract('schedule-timing.ts', 'oneTimingSelected', [
    'outcome === ((preset ? 1 : 0) + (cron ? 1 : 0) + (recurrence ? 1 : 0) === 1)',
  ]),
  contract('schedule.ts', 'advanceScheduleTime', [
    'outcome > previousMs',
    'nowMs > previousMs ? outcome === nowMs : outcome === previousMs + 1',
  ]),
  contract('schedule.ts', 'isLegacyRefreshSchedule', [
    'outcome === (kind !== undefined && kind in ["gbp-sync", "ads-sync", "data-refresh"])',
  ], { bindings: { SchedulableRunKinds } }),
  contract('schedule.ts', 'isRefreshKind', [
    'outcome === (kind in ["gsc-sync", "bing-sync", "bing-inspect-sitemap", "ga-sync", "gbp-sync", "ads-sync", "google-ads-sync", "gtm-sync", "web-analytics-sync"])',
  ], { bindings: { refreshKinds }, output: 'boolean' }),
  contract('schedule.ts', 'isIndependentRefreshKind', [
    'outcome === (isRefreshKind(kind) && !(kind in ["gbp-sync", "ads-sync"]))',
  ], { output: 'boolean' }),
  contract('schedule.ts', 'isScheduleEnabled', [
    'isIndependentRefreshKind(row.kind) ? outcome === (row.integrationEnabled === true) : outcome === row.enabled',
  ]),
  contract('schedule.ts', 'scheduleEnabledAt', [
    'enabled ? true : outcome === null',
    'enabled && (previous === undefined || !previous.enabled) ? outcome === now : true',
    'enabled && previous !== undefined && previous.enabled ? outcome === previous.enabledAt : true',
  ], { output: 'string | null' }),

  contract('technical-aeo.ts', 'isAnchorLinkRelation', [
    'outcome === (relation === "anchor")',
  ], { bindings: { SiteCrawlEdgeRelations } }),
  contract('technical-aeo.ts', 'templateLinkDetection', [
    '(outcome === "unavailable-too-few-pages") === (!input.placementAvailable && !input.ubiquityAvailable)',
    '(outcome === "applied") === (!input.placementAvailable && input.ubiquityAvailable)',
    '(outcome === "applied-placement-with-ubiquity") === (input.placementAvailable && input.tally.usedUbiquityFallback)',
    '(outcome === "applied-placement-partial") === (input.placementAvailable && !input.tally.usedUbiquityFallback && input.tally.leftUnmeasuredAnchor)',
    '(outcome === "applied-placement") === (input.placementAvailable && !input.tally.usedUbiquityFallback && !input.tally.leftUnmeasuredAnchor)',
  ], { bindings: { SiteHealthTemplateDetections } }),
  contract('technical-aeo.ts', 'placementLinkDecision', [
    `(outcome === "content") === (${present} && occurrences.content > 0)`,
    `(outcome === "navigation") === (${present} && occurrences.content <= 0 && occurrences.navigation > 0)`,
    'outcome === null || outcome === "content" || outcome === "navigation"',
  ], { bindings: { SiteCrawlLinkPlacements }, schemas: { siteCrawlPlacementOccurrencesSchema }, output: 'string | null' }),
  contract('webflow-assets.ts', 'webflowAltState', [
    '(outcome === "missing") === (value === null || value === undefined)',
    '(outcome === "empty") === (value === "")',
    'outcome === "empty" || outcome === "missing" || outcome === "text"',
  ]),
]
