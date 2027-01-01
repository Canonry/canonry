// Business decisions on persisted observations and validated request fields.
// These rules use the source schema for object inputs and check its scalar
// projections over every value, including missing legacy data where allowed.
import { parseSignature } from './translate.mjs'

function contract(file, name, ensures, options = {}) {
  return { file: 'packages/contracts/src/' + file, ...parseSignature(name), ensures, ...options }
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
  contract('formatting.ts', 'calendarSpan(first, last)', [
    '(outcome === null) === (first === null || last === null || first > last)',
    'first !== null && last !== null && first <= last ==> outcome === last - first + 1',
  ], { output: 'number | null' }),
  contract('formatting.ts', 'shiftedDay(day, delta)', [
    'outcome >= 0',
    'outcome <= 3652424',
    'day + delta < 0 ==> outcome === 0',
    'day + delta > 3652424 ==> outcome === 3652424',
    'day + delta >= 0 && day + delta <= 3652424 ==> outcome === day + delta',
  ]),
  contract('operation-access.ts', 'classifyOperation(method, listed, fallback)', [
    'listed.write ==> outcome === "write"',
    '!listed.write && (listed.stored || (method !== "GET" && listed.preview)) ==> outcome === "stored"',
    '!listed.write && !listed.stored && (method === "GET" || !listed.preview) && listed.live ==> outcome === "live"',
    '!listed.write && !listed.stored && !listed.live && method === "GET" ==> outcome === fallback',
    '!listed.stored && !listed.live && !listed.preview && method !== "GET" ==> outcome === "write"',
  ], { strings: ['OperationAccess'] }),
  contract('operation-access.ts', 'maxOperationAccess(accesses)', [
    '(outcome === "write") === ("write" in accesses)',
    '(outcome === "stored") === (!("live" in accesses) && !("write" in accesses))',
    '(outcome === "live") === ("live" in accesses && !("write" in accesses))',
  ], { strings: ['OperationAccess'] }),
  contract('answer-evidence.ts', 'isCitationEligibleRelationship(relationship)', [
    'outcome === (relationship in ["explicit-citation", "answer-support"])',
  ], { strings: ['SourceRelationship'] }),
  contract('answer-evidence.ts', 'citationBasisFor(relationships)', [
    `(outcome === "none") === (!${explicit} && !${support})`,
    `(outcome === "explicit-citation") === (${explicit} && !${support})`,
    `(outcome === "answer-support") === (!${explicit} && ${support})`,
    `(outcome === "mixed") === (${explicit} && ${support})`,
  ], { strings: ['SourceRelationship'] }),
  contract('answer-evidence.ts', 'hasDirectCitedUrls(evidence)', [
    '!outcome === (!evidence.citationMeasurable || !evidence.directSourceUrls)',
  ]),
  contract('answer-evidence.ts', 'retrievalFromEvidence(sourceCount, searchEventCount, reportedSearchCount, observability, completion)', [
    `(outcome === "used") === ${used}`,
    `(outcome === "not-used") === (!${used} && ${observable})`,
    `(outcome === "unknown") === (!${used} && !${observable})`,
  ], { strings: ['RetrievalObservability', 'CompletionStatus'] }),
  contract('citation-measurement.ts', 'engineReturnsSources(provider)', [
    '!outcome === (provider === "local")',
  ]),
  contract('citation-measurement.ts', 'readCitationState(row)', [
    '(outcome === "not-measured") === (row.provider === "local" || row.citationState === "not-measured" || (row.retrievalStatus === "not-applicable" && row.citationState === "not-cited"))',
    'outcome === "not-measured" || outcome === row.citationState',
  ], { strings: ['CitationState', 'RetrievalStatus'] }),
  contract('citation-measurement.ts', 'isCitationStateMeasured(state)', [
    '!outcome === (state === "not-measured")',
  ], { strings: ['CitationState'] }),
  contract('citations.ts', 'citationStateToCited(state)', [
    '(outcome === null) === (state === "not-measured")',
    '(outcome === true) === (state === "cited")',
    '(outcome === false) === !(state in ["cited", "not-measured"])',
  ], { strings: ['CitationState'], output: 'boolean | null' }),
  contract('mention-identity.ts', 'countsAsMention(nameMatched, identity)', [
    '!outcome === (!nameMatched || identity === "wrong-subject")',
  ], { strings: ['MentionIdentity'] }),
  contract('answer-visibility.ts', 'visibilityStateFromAnswerMentioned(answerMentioned)', [
    'answerMentioned === true ? outcome === "visible" : outcome === "not-visible"',
  ]),
  contract('answer-visibility.ts', 'mentionStateFromAnswerMentioned(answerMentioned)', [
    'answerMentioned === true ? outcome === "mentioned" : outcome === "not-mentioned"',
  ]),
  contract('visibility-stats.ts', 'isVisibilityCompareClassMetric(key)', [
    'outcome === (key in ["mention-rate-branded", "cited-rate-branded", "mention-rate-non-brand", "cited-rate-non-brand"])',
  ], { strings: ['VisibilityCompareMetricKey'] }),
  contract('what-changed.ts', 'isWhatChangedActiveRun(run)', [
    'outcome === (run.trigger !== "probe" && run.status in ["running", "queued"] && run.kind === "answer-visibility")',
  ]),

  contract('conversion-tracking.ts', 'deriveConversionTrackingIntegrityStatus(evidence)', [
    `(outcome === "configured") === !${consistent}`,
    `(outcome === "statically-consistent") === (${consistent} && !evidence.runtimeVerificationRequired)`,
    `(outcome === "observed") === (${consistent} && evidence.runtimeVerificationRequired && evidence.runtimeObservation === "observed")`,
    `(outcome === "runtime-unverified") === (${consistent} && evidence.runtimeVerificationRequired && evidence.runtimeObservation !== "observed")`,
  ]),
  contract('measurement.ts', 'countsKeyEvents(config)', [
    '!outcome === (config.countKeyEvents === false)',
  ]),
  contract('google.ts', 'gscReportValidationError(input)', [
    `(outcome === null) === (!${invalidScope} && !${invalidQuery} && !${invalidDevice})`,
    `(outcome === "Generative AI performance is available for web, webMultimodal and discover only.") === ${invalidScope}`,
    `(outcome === "Google does not report queries for generative AI, multimodal Search, Discover or Google News.") === (!${invalidScope} && ${invalidQuery})`,
    `(outcome === "Discover does not support a device breakdown.") === ${invalidDevice}`,
  ], {
    strings: ['GscReportScope', 'GscReportDimension', 'GscReportType'],
    output: 'string | null',
  }),
  contract('google.ts', 'googleAppForSignIn(ownApp, canonryApp, safeAddress)', [
    '(outcome === "own") === ownApp',
    '(outcome === "canonry") === (!ownApp && canonryApp && safeAddress)',
    '(outcome === "needs-safe-address") === (!ownApp && canonryApp && !safeAddress)',
    '(outcome === "missing") === (!ownApp && !canonryApp)',
  ]),
  contract('bing.ts', 'bingOneClick(hasService, safeAddress)', [
    '(outcome === "off") === !hasService',
    '(outcome === "ready") === (hasService && safeAddress)',
    '(outcome === "needs-safe-address") === (hasService && !safeAddress)',
  ]),
  contract('google.ts', 'googleAppOfConnection(connected, usedApp, ownApp)', [
    '!connected || usedApp === undefined || outcome === usedApp',
    '!connected || usedApp !== undefined || outcome === "own"',
    'connected || outcome === (ownApp ? "own" : "canonry")',
  ], { strings: ['GoogleApp'] }),
  contract('ga.ts', 'gaSearchLandingHasSearchData(total)', [
    '!outcome === (total.organicGoogleSearchClicks <= 0 && total.organicGoogleSearchImpressions <= 0)',
  ]),
  // Nothing pulls a Worker that pushes. A source from before Queues names no mode.
  contract('traffic.ts', 'isDirectPushSource(sourceType, deliveryMode)', [
    '!outcome === (sourceType !== "cloudflare" || (deliveryMode !== undefined && deliveryMode !== "direct-push"))',
  ]),
  contract('traffic-class.ts', 'aiReferralClassCounts(total, paid, organic)', [
    'outcome.total === total',
    'outcome.organic === organic',
    'outcome.paid === paid',
    'total >= organic + paid ? outcome.unknown + organic + paid === total : outcome.unknown === 0',
  ], { output: 'AiReferralClassCounts' }),
  contract('http-status.ts', 'isLocationRedirectStatus(status)', [
    'outcome === (status in [301, 302, 303, 307, 308])',
  ]),
  contract('indexnow.ts', 'indexNowOutcomeTookUrls(submission)', [
    'outcome === (submission in ["accepted", "pending-key-validation"])',
  ], { strings: ['IndexNowSubmissionOutcome'] }),
  contract('bing.ts', 'bingAuthMethod(hasApiKey, hasSignIn)', [
    '(outcome === "api-key") === hasApiKey',
    '(outcome === "oauth") === (!hasApiKey && hasSignIn)',
    'outcome === null || outcome === "api-key" || outcome === "oauth"',
  ], { output: 'string | null' }),
  contract('indexnow.ts', 'indexNowSubmissionOutcome(httpStatus)', [
    '(outcome === "pending-key-validation") === (httpStatus === 202)',
    '(outcome === "accepted") === (httpStatus !== null && httpStatus >= 200 && httpStatus < 300 && httpStatus !== 202)',
    '(outcome === "rate-limited") === (httpStatus === 429)',
    '(outcome === "rejected") === (httpStatus !== null && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 429)',
    '(outcome === "failed") === (httpStatus === null || httpStatus < 200 || (httpStatus >= 300 && httpStatus < 400) || httpStatus >= 500)',
  ]),

  contract('run-fill.ts', 'runFillAgeAnchor(run, opts)', [
    `${batchFinish} ? outcome.basis === "finished" : outcome.basis === "started"`,
    `${batchFinish} ? outcome.anchor === run.finishedAt : (run.startedAt !== null ? outcome.anchor === run.startedAt : outcome.anchor === run.createdAt)`,
  ], { output: 'RunFillAgeAnchor', strings: ["'started' | 'finished'"] }),
  contract('schedule-timing.ts', 'oneTimingSelected(preset, cron, recurrence)', [
    'outcome === ((preset ? 1 : 0) + (cron ? 1 : 0) + (recurrence ? 1 : 0) === 1)',
  ]),
  contract('schedule.ts', 'advanceScheduleTime(previousMs, nowMs)', [
    'outcome > previousMs',
    'nowMs > previousMs ? outcome === nowMs : outcome === previousMs + 1',
  ]),
  contract('schedule.ts', 'isLegacyRefreshSchedule(kind)', [
    'outcome === (kind !== undefined && kind in ["gbp-sync", "ads-sync", "data-refresh"])',
  ]),
  contract('schedule.ts', 'isRefreshKind(kind)', [
    'outcome === (kind in ["gsc-sync", "bing-sync", "bing-inspect-sitemap", "ga-sync", "gbp-sync", "ads-sync", "google-ads-sync", "gtm-sync", "web-analytics-sync", "social-stats-sync"])',
  ], { output: 'boolean' }),
  contract('schedule.ts', 'isIndependentRefreshKind(kind)', [
    'outcome === (isRefreshKind(kind) && !(kind in ["gbp-sync", "ads-sync"]))',
  ], { output: 'boolean' }),
  contract('schedule.ts', 'isScheduleEnabled(row)', [
    'isIndependentRefreshKind(row.kind) ? outcome === (row.integrationEnabled === true) : outcome === row.enabled',
  ]),
  contract('schedule.ts', 'scheduleEnabledAt(previous, enabled, now)', [
    'enabled ? true : outcome === null',
    'enabled && (previous === undefined || !previous.enabled) ? outcome === now : true',
    'enabled && previous !== undefined && previous.enabled ? outcome === previous.enabledAt : true',
  ], { output: 'string | null' }),

  contract('technical-aeo.ts', 'isAnchorLinkRelation(relation)', [
    'outcome === (relation === "anchor")',
  ]),
  contract('technical-aeo.ts', 'templateLinkDetection(input)', [
    '(outcome === "unavailable-too-few-pages") === (!input.placementAvailable && !input.ubiquityAvailable)',
    '(outcome === "applied") === (!input.placementAvailable && input.ubiquityAvailable)',
    '(outcome === "applied-placement-with-ubiquity") === (input.placementAvailable && input.tally.usedUbiquityFallback)',
    '(outcome === "applied-placement-partial") === (input.placementAvailable && !input.tally.usedUbiquityFallback && input.tally.leftUnmeasuredAnchor)',
    '(outcome === "applied-placement") === (input.placementAvailable && !input.tally.usedUbiquityFallback && !input.tally.leftUnmeasuredAnchor)',
  ]),
  contract('technical-aeo.ts', 'placementLinkDecision(occurrences)', [
    `(outcome === "content") === (${present} && occurrences.content > 0)`,
    `(outcome === "navigation") === (${present} && occurrences.content <= 0 && occurrences.navigation > 0)`,
    'outcome === null || outcome === "content" || outcome === "navigation"',
  ], { output: 'string | null' }),
  contract('webflow-assets.ts', 'webflowAltState(value)', [
    '(outcome === "missing") === (value === null || value === undefined)',
    '(outcome === "empty") === (value === "")',
    'outcome === "empty" || outcome === "missing" || outcome === "text"',
  ]),
]
