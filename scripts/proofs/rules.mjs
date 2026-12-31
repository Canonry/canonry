// How to add a proof: docs/testing.md#formal-verification.
// The expected bands are the product contract. Write them as literals, never from the implementation.
import { parseSignature } from './translate.mjs'
import { metricsRules } from './metrics.mjs'
import { locationHistoryRules } from './location-history.mjs'
import { timelineRules } from './timeline.mjs'
import { citationPolicyRules } from './citation-policy.mjs'
import { integrationsRules } from './integrations.mjs'
import { marketingRules } from './marketing.mjs'
import { providersRules } from './providers.mjs'
import { paginationRules } from './pagination.mjs'
import { cliRules } from './cli.mjs'
import { contractsRules } from './contracts.mjs'
import { intelligenceRules } from './intelligence.mjs'
import { databaseRules } from './database.mjs'
import { databaseSqlRules } from './database-sql.mjs'
import { dashboardRules } from './dashboard.mjs'
import { httpRules } from './http.mjs'

function rule(file, signature, ensures, options = {}) {
  return { file, ...parseSignature(signature), ensures, ...options }
}

function bands(value, high, medium, labels = ['positive', 'caution', 'negative']) {
  return [
    `(outcome === "${labels[0]}") === (${value} >= ${high})`,
    `(outcome === "${labels[1]}") === (${value} >= ${medium} && ${value} < ${high})`,
    `(outcome === "${labels[2]}") === (${value} < ${medium})`,
  ]
}

const unknown = '(signals.gscImpressions === undefined && signals.recurrenceCount === undefined)'
const traffic = n => `(signals.gscImpressions !== undefined && signals.gscImpressions >= ${n})`
const recurring = '(signals.recurrenceCount !== undefined && signals.recurrenceCount >= 2)'
const intelligence = 'packages/intelligence/src/'
const contracts = 'packages/contracts/src/'
const routes = 'packages/api-routes/src/'
const cli = 'packages/canonry/src/'
const web = 'apps/web/src/'
const siteHealth = web + 'components/project/SiteHealthSection.tsx'
const factorBands = bands('score', 70, 40, ['pass', 'partial', 'fail'])

export const rules = [
  ...timelineRules,
  ...citationPolicyRules,
  ...integrationsRules,
  ...marketingRules,
  ...providersRules,
  ...paginationRules,
  ...cliRules,
  ...contractsRules,
  ...locationHistoryRules,
  ...metricsRules,
  ...intelligenceRules,
  ...databaseRules,
  ...databaseSqlRules,
  ...dashboardRules,
  ...httpRules,
  rule(intelligence + 'content-confidence.ts', 'calculateActionConfidence(input)', [
    '(outcome === "high") === (input.hasGsc && input.gscImpressions >= 100 && input.runsOfHistory >= 3)',
    '(outcome === "low") === (!input.hasGsc && !input.hasInventoryMatch)',
    'outcome === "low" || outcome === "medium" || outcome === "high"',
  ]),
  rule(intelligence + 'insight-severity.ts', 'classifyRegressionSeverity(signals)', [
    `(outcome === "critical") === (${traffic(100)} && ${recurring})`,
    `(outcome === "high" || outcome === "critical") === (${unknown} || ${traffic(100)} || ${recurring})`,
    `(outcome !== "low") === (${unknown} || ${traffic(10)} || ${recurring})`,
    'outcome === "low" || outcome === "medium" || outcome === "high" || outcome === "critical"',
  ]),
  rule(intelligence + 'content-scorer.ts', 'classifyDemandSource(gscImpressions, competitorCount)', [
    '(outcome === "both") === (gscImpressions > 0 && competitorCount > 0)',
    '(outcome === "competitor-evidence") === (gscImpressions <= 0 && competitorCount > 0)',
    '(outcome === "gsc") === (competitorCount <= 0)',
  ]),
  rule(intelligence + 'movement-summary.ts', 'movementTone(gained, lost)', [
    '(outcome === "positive") === (gained > lost)',
    '(outcome === "negative") === (lost > gained)',
    '(outcome === "neutral") === (gained === lost)',
  ]),
  rule(intelligence + 'score-tones.ts', 'scoreTone(score)', bands('score', 70, 40)),
  rule(intelligence + 'score-tones.ts', 'pressureTone(label)', [
    '(outcome === "negative") === (label === "High")',
    '(outcome === "caution") === (label === "Moderate")',
    '(outcome === "neutral") === (label !== "High" && label !== "Moderate")',
  ]),
  rule(intelligence + 'mention-share.ts', 'mentionShareTone(score)', bands('score', 50, 25)),

  rule(intelligence + 'snapshot-key.ts', 'either(left, right)', [
    '(outcome === true) === (left === true || right === true)',
    '(outcome === false) === (left !== true && right !== true && (left === false || right === false))',
    '(outcome === null) === ((left === null || left === undefined) && right === null)',
  ], { output: 'boolean | null | undefined' }),

  rule(routes + 'ads.ts', 'inProgressWindowDate(newestDate, accountToday)', [
    '(outcome === null) === (newestDate !== accountToday)',
    'outcome === null || outcome === accountToday',
  ], { output: 'string | null' }),
  rule(routes + 'gsc-period-comparison.ts', 'difference(trailing, prior)', [
    '(outcome === null) === (trailing === null || prior === null)',
    // CTR and position are fractional. Adding prior back may lose bits.
    'trailing !== null && prior !== null ? outcome === trailing - prior : true',
    'trailing !== null && prior !== null ? (outcome > 0) === (trailing > prior) : true',
    'trailing !== null && prior !== null ? (outcome === 0) === (trailing === prior) : true',
  ], { id: 'gscPeriodDifference', output: 'number | null' }),
  // A day nobody read is not a zero, and Google answers for the days before a property existed as if they were.
  rule(routes + 'gsc-generative-ai.ts', 'comparesAiPeriods(unreadDays, hadData)', [
    'unreadDays !== 0 ==> !outcome',
    '!hadData ==> !outcome',
    'unreadDays === 0 && hadData ==> outcome',
  ]),
  // Google counts a site once per search, or each of its pages. A share across the two would be made up.
  rule(routes + 'gsc-generative-ai.ts', 'isPartOfTraffic(ai, overall, countedAlike)', [
    '!countedAlike ==> !outcome',
    'overall <= 0 || ai > overall ==> !outcome',
    'countedAlike && overall > 0 && ai <= overall ==> outcome',
  ]),
  rule(routes + 'analytics.ts', 'bucketSizeForSpan(spanDays)', [
    '(outcome === 1) === (spanDays <= 14)',
    '(outcome === 7) === (spanDays > 14 && spanDays <= 60)',
    '(outcome === 14) === (spanDays > 60 && spanDays <= 180)',
    '(outcome === 30) === (spanDays > 180)',
  ]),
  rule(routes + 'ga-source-mover.ts', 'moverChangeBasis(prior)', [
    '(outcome === "new") === (prior <= 0)',
    '(outcome === "small-base") === (prior > 0 && prior < 30)',
    '(outcome === "percent") === (prior >= 30)',
  ]),
  rule(routes + 'visibility-report-reader.ts', 'signalChange(before, now)', [
    '(outcome === "gained") === (before === false && now === true)',
    '(outcome === "lost") === (before === true && now === false)',
    '(outcome === null) === (before === null || now === null || before === now)',
  ], { output: 'string | null' }),
  rule(routes + 'status.ts', 'receivedTrafficState(newestAgeDays)', [
    '(outcome === "never-synced") === (newestAgeDays === null)',
    '(outcome === "stale") === (newestAgeDays !== null && newestAgeDays >= 7)',
    '(outcome === "ok") === (newestAgeDays !== null && newestAgeDays < 7)',
  ]),
  rule(routes + 'results-export.ts', 'recordMentionState(answerMentioned)', [
    '(outcome === null) === (answerMentioned === null)',
    '(outcome === "mentioned") === (answerMentioned === true)',
    '(outcome === "not-mentioned") === (answerMentioned === false)',
  ], { output: 'string | null' }),

  // One proven block is enough. "Not blocked" needs all three signals read.
  rule(contracts + 'discoverability.ts', 'localBlockState(robotsDisallowed, metaNoindex, headerNoindex)', [
    '(outcome === true) === (robotsDisallowed === true || metaNoindex === true || headerNoindex === true)',
    '(outcome === false) === (robotsDisallowed === false && metaNoindex === false && headerNoindex === false)',
  ], { output: 'boolean | null' }),
  rule(contracts + 'discoverability.ts', 'strongestLocalBlock(robotsDisallowed, metaNoindex, headerNoindex)', [
    '(outcome === "robots-disallow") === (robotsDisallowed === true)',
    '(outcome === "meta-noindex") === (robotsDisallowed !== true && metaNoindex === true)',
    '(outcome === "x-robots-tag-noindex") === (robotsDisallowed !== true && metaNoindex !== true && headerNoindex === true)',
    '(outcome === null) === (robotsDisallowed !== true && metaNoindex !== true && headerNoindex !== true)',
  ], { strings: ['LocalBlockReason'], output: 'string | null' }),
  // An error outranks a warning, and either outranks a severity Google did not send.
  rule(contracts + 'gsc-rich-results.ts', 'richResultSeverityRank(severity)', [
    '(outcome === 2) === (severity === "ERROR")',
    '(outcome === 1) === (severity === "WARNING")',
    '(outcome === 0) === (severity !== "ERROR" && severity !== "WARNING")',
  ], { strings: ['GscRichResultSeverity'] }),
  rule(contracts + 'gsc-rich-results.ts', 'worseRichResultSeverity(a, b)', [
    '(a === "ERROR" || b === "ERROR") ==> outcome === "ERROR"',
    '(a !== "ERROR" && b !== "ERROR" && (a === "WARNING" || b === "WARNING")) ==> outcome === "WARNING"',
    '(a !== "ERROR" && b !== "ERROR" && a !== "WARNING" && b !== "WARNING") ==> outcome === a',
  ], { strings: ['GscRichResultSeverity'], output: 'string | null' }),
  rule(contracts + 'discoverability.ts', 'localBlockLabel(blocked, reason)', [
    '(outcome === "?") === (blocked === null)',
    '(outcome === "No") === (blocked === false)',
    '(outcome === "robots") === (blocked === true && reason === "robots-disallow")',
    '(outcome === "meta") === (blocked === true && reason === "meta-noindex")',
    '(outcome === "header") === (blocked === true && reason === "x-robots-tag-noindex")',
    '(outcome === "Yes") === (blocked === true && reason !== "robots-disallow" && reason !== "meta-noindex" && reason !== "x-robots-tag-noindex")',
  ], { strings: ['LocalBlockReason'] }),
  rule(contracts + 'gbp.ts', 'businessProfileReviewsCover(access, v4HasWorked)', [
    'v4HasWorked ? outcome === (access === "ok" || access === "error") : outcome === (access === "ok")',
  ], { strings: ['GbpReviewsAccess'] }),
  rule(contracts + 'gbp.ts', 'resolveNegativeReviewMaxStars(setting)', [
    'setting === null || setting === undefined ? outcome === 3 : outcome === setting',
  ]),
  rule(contracts + 'gbp.ts', 'isNegativeReviewRating(starRating, maxStars)', [
    'starRating === null ? !outcome : !outcome === (starRating <= 0 || starRating > maxStars)',
  ], { defaults: { maxStars: 'GBP_NEGATIVE_REVIEW_MAX_STARS' } }),
  rule(contracts + 'provider.ts', 'providerSupportsLocationContext(adapter)', [
    '!outcome === (adapter.supportsLocationContext === false || adapter.supportsLocationContext === undefined)',
  ]),
  rule(contracts + 'provider.ts', 'isCitationMeasurable(result)', [
    'outcome === (result.citationMeasurable === true || result.citationMeasurable === undefined)',
  ]),
  rule(contracts + 'provider-errors.ts', 'isProviderAccountFailure(code)', [
    'outcome === (code === "PROVIDER_BILLING" || code === "PROVIDER_AUTH")',
  ], { strings: ['ProviderErrorCode'] }),
  rule(contracts + 'outcome-telemetry.ts', 'statusClassOf(status)', [
    '(outcome === "network") === (status === undefined || status === null || status === 0)',
    'status === undefined || status === null || status === 0 ? true : (outcome === "2xx") === (status < 300)',
    'status === undefined || status === null ? true : (outcome === "3xx") === (status >= 300 && status < 400)',
    'status === undefined || status === null ? true : (outcome === "4xx") === (status >= 400 && status < 500)',
    'status === undefined || status === null ? true : (outcome === "5xx") === (status >= 500)',
  ]),
  rule(contracts + 'technical-aeo.ts', 'factorStatusFromScore(score)', factorBands),
  rule(contracts + 'technical-aeo.ts', 'factorStatusFromDistribution(input)', [
    '(outcome === "fail") === (input.pagesFailing > 0)',
    '(outcome === "partial") === (input.pagesFailing <= 0 && input.pagesPartial > 0)',
    '(outcome === "pass") === (input.pagesFailing <= 0 && input.pagesPartial <= 0)',
  ]),
  rule(contracts + 'formatting.ts', 'deltaTone(deltaPct)', [
    '(outcome === "neutral") === (deltaPct === null || deltaPct === 0)',
    '(outcome === "positive") === (deltaPct !== null && deltaPct > 0)',
    '(outcome === "negative") === (deltaPct !== null && deltaPct < 0)',
  ]),
  rule(contracts + 'trends.ts', 'toneFor(better, difference)', [
    '(outcome === "neutral") === (difference === 0 || better === "neither")',
    '(outcome === "better") === ((better === "higher" && difference > 0) || (better !== "higher" && better !== "neither" && difference < 0))',
    'outcome === "better" || outcome === "worse" || outcome === "neutral"',
  ], { strings: ['TrendBetter'] }),
  rule(contracts + 'traffic-path.ts', 'sumInfraHits(segments)', [
    'outcome - segments.sitemap - segments.robots === segments.asset',
  ]),
  rule(contracts + 'what-changed.ts', 'countsTotal(counts)', [
    'outcome - counts.activeRuns === (counts.lostMentionQueries + counts.gainedMentionQueries) + (counts.lostCitationQueries + counts.gainedCitationQueries)',
  ]),
  // Sorting reads only the sign. Nulls go last in both directions.
  ...[['compareNullableAsc(a, b)', '<'], ['compareNullableDesc(a, b)', '>']].map(([signature, before]) => rule(contracts + 'seo-research-sort.ts', signature, [
    '(a === null && b !== null) ? outcome > 0 : true',
    '(a !== null && b === null) ? outcome < 0 : true',
    '(outcome === 0) === (a === b)',
    `(a !== null && b !== null) ? ((outcome < 0) === (a ${before} b)) : true`,
  ], { unique: 'sign' })),
  rule(contracts + 'skills.ts', 'classifySkillFile(params)', [
    '(outcome === "missing") === (params.installedHash === null || params.installedHash === undefined)',
    '(outcome === "unchanged") === (params.installedHash === params.bundledHash)',
    '(outcome === "stale") === (params.installedHash !== undefined && params.installedHash !== null && params.installedHash !== params.bundledHash && params.installedHash === params.manifestHash)',
    'outcome === "missing" || outcome === "unchanged" || outcome === "stale" || outcome === "edited"',
  ]),

  rule(cli + 'review-webhook-delivery.ts', 'permanentlyRefused(status)', [
    '!outcome === (status < 400 || status >= 500 || status === 408 || status === 425 || status === 429)',
  ]),
  rule(cli + 'site-audit-root.ts', 'isRedirect(status)', ['outcome === (status >= 300 && status <= 399)']),
  rule(cli + 'run-telemetry.ts', 'runFailureSite(providerCallStart, providerCallEnd)', [
    '(outcome === "setup") === (providerCallStart === undefined)',
    '(outcome === "provider_call") === (providerCallStart !== undefined && providerCallEnd === undefined)',
    '(outcome === "finalize") === (providerCallStart !== undefined && providerCallEnd !== undefined)',
  ]),
  rule(cli + 'notifier.ts', 'healthRank(status)', [
    '(outcome === 2) === (status === "fail")',
    '(outcome === 1) === (status === "warn")',
    'outcome === 0 || outcome === 1 || outcome === 2',
  ]),
  rule(cli + 'provider-execution-gate.ts', 'sharedConcurrency(connection, configured)', [
    'connection === "cdp:chatgpt" ? outcome === 1 : outcome === configured',
  ]),
  rule(cli + 'usage-telemetry.ts', 'statusClass(statusCode)', [
    '(outcome === "5xx") === (statusCode >= 500)',
    '(outcome === "4xx") === (statusCode >= 400 && statusCode < 500)',
    '(outcome === "3xx") === (statusCode >= 300 && statusCode < 400)',
    '(outcome === "2xx") === (statusCode < 300)',
  ]),
  rule(cli + 'cli-error.ts', 'isMachineFormat(format)', [
    'outcome === (format === "json" || format === "jsonl")',
  ]),
  rule(cli + 'snapshot-cell.ts', 'citedBase(total, notMeasured)', [
    'notMeasured === undefined ? outcome === total : outcome + notMeasured === total',
  ]),
  rule(cli + 'site-crawl-graph-layout.ts', 'adaptiveForceAtlasIterations(nodeCount, edgeCount)', [
    'outcome === 100 || outcome === 70 || outcome === 40 || outcome === 24 || outcome === 12 || outcome === 6',
    ...[[100, 100, 500], [70, 500, 2500], [40, 2000, 10000], [24, 5000, 20000], [12, 10000, 35000]]
      .map(([iterations, nodes, edges]) => `(outcome >= ${iterations}) === (nodeCount <= ${nodes} && edgeCount <= ${edges})`),
  ]),

  // Live v8 Agent Readiness scan progress, 6-state map styling, URL version counts, run status, and GBP reply copy.
  rule(siteHealth, 'scanPhaseCopy(phase)', [
    '(outcome === "Discovering pages") === (phase === "discovering")',
    '(outcome === "Checking pages") === (phase === "checking")',
    '(outcome === "Arranging map") === (phase === "arranging-map")',
    '(outcome === "Waiting to start") === (phase === "queued")',
    '(outcome === "Preparing scan") === (phase !== "discovering" && phase !== "checking" && phase !== "arranging-map" && phase !== "queued")',
  ], { strings: ["SiteAuditProgressSnapshot['phase']"] }),
  rule(siteHealth, 'isStrokedMapState(state)', [
    'outcome === (state === "redirect" || state === "unchecked")',
  ], { strings: ['SiteGraphVisualState'] }),
  rule(web + 'pages/RunsPage.tsx', 'formatTriggerOrigin(trigger)', [
    '(outcome === "On schedule") === (trigger === "scheduled")',
    '(outcome === "By hand") === (trigger !== "scheduled")',
  ]),
  rule(siteHealth, 'urlVersionsFound(summary)', [
    '(outcome === null) === (summary === null || summary === undefined)',
    'summary !== null && summary !== undefined ? (summary.urlVersionsNotFetched === undefined ? outcome === summary.urlVersions : outcome === summary.urlVersions + summary.urlVersionsNotFetched) : true',
  ], { output: 'number | null' }),
  rule(web + 'pages/RunsPage.tsx', 'isActiveStatus(status)', [
    'outcome === (status === "queued" || status === "running")',
  ], { strings: ['RunStatus'] }),
  rule(web + 'lib/tone-helpers.ts', 'mentionShareTone(percent)', bands('percent', 50, 25), { id: 'webMentionShareTone' }),
  rule(web + 'components/shared/SentimentOverviewMetric.tsx', 'showsFavorableShare(judged)', ['outcome === (judged >= 10)']),
  rule(web + 'lib/project-scope.ts', 'effectiveQueryWorkspace(requested, canUseResearch)', [
    'canUseResearch ? outcome === requested : outcome !== "research"',
    'requested !== "research" ? outcome === requested : (canUseResearch || outcome === "tracked")',
  ], { strings: ['QueryWorkspace'] }),
  rule(web + 'pages/RunsPage.tsx', 'viewFromRunKind(kind)', [
    '(outcome === "scans") === (kind === "site-audit")',
    '(outcome === "checks") === (kind === "answer-visibility" || kind === "aeo-discover-seed" || kind === "aeo-discover-probe")',
    '(outcome === "updates") === (kind !== "site-audit" && kind !== "answer-visibility" && kind !== "aeo-discover-seed" && kind !== "aeo-discover-probe")',
  ], { strings: ['RunKind'] }),
  rule(web + 'pages/SetupPage.tsx', 'isSuccessfulSetupRun(status, snapshotCount)', [
    'outcome === (snapshotCount >= 1 && (status === "completed" || status === "partial"))',
  ], { strings: ["RunListItemVm['status']"] }),
  rule(web + 'pages/SetupPage.tsx', 'deriveSetupStep(input)', [
    '(outcome === 0) === !input.launchReady',
    '(outcome > 1) === (input.launchReady && input.hasProject)',
    '(outcome > 2) === (input.launchReady && input.hasProject && input.queryCount !== 0)',
    '(outcome === 4) === (input.launchReady && input.hasProject && input.queryCount !== 0 && (input.competitorCount !== 0 || input.hasRunAttempt))',
    'outcome >= 0',
    'outcome <= 4',
  ], { output: 'number' }),
]
