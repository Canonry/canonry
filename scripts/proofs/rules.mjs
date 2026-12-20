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
// The expected bands are the product contract. Never infer them from the implementation.
import { databaseRules } from './database.mjs'
import { databaseSqlRules } from './database-sql.mjs'
import { dashboardRules } from './dashboard.mjs'
import { httpRules } from './http.mjs'
import { MIN_PCT_BASE } from '../../packages/contracts/src/formatting.ts'
import { GaMoverChangeBases } from '../../packages/contracts/src/ga.ts'
import { ProviderErrorCodes } from '../../packages/contracts/src/provider-errors.ts'
import { ProviderNames } from '../../packages/contracts/src/provider.ts'
import { SiteAuditFactorStatuses } from '../../packages/contracts/src/technical-aeo.ts'
import { TrendBetter, TrendTones } from '../../packages/contracts/src/trends.ts'
import { SEVERITY_THRESHOLDS } from '../../packages/intelligence/src/insight-severity.ts'

function rule(file, name, ensures, options = {}) {
  return { file, name, ensures, ...options }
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
const audit = web + 'components/project/TechnicalAeoSection.tsx'
const page = web + 'components/project/PageAuditEvidence.tsx'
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
  rule(intelligence + 'content-confidence.ts', 'calculateActionConfidence', [
    '(outcome === "high") === (input.hasGsc && input.gscImpressions >= 100 && input.runsOfHistory >= 3)',
    '(outcome === "low") === (!input.hasGsc && !input.hasInventoryMatch)',
    'outcome === "low" || outcome === "medium" || outcome === "high"',
  ], { constants: ['GSC_DENSE_IMPRESSIONS_THRESHOLD', 'RUN_HISTORY_HIGH_CONFIDENCE_THRESHOLD'] }),
  rule(intelligence + 'insight-severity.ts', 'classifyRegressionSeverity', [
    `(outcome === "critical") === (${traffic(100)} && ${recurring})`,
    `(outcome === "high" || outcome === "critical") === (${unknown} || ${traffic(100)} || ${recurring})`,
    `(outcome !== "low") === (${unknown} || ${traffic(10)} || ${recurring})`,
    'outcome === "low" || outcome === "medium" || outcome === "high" || outcome === "critical"',
  ], { bindings: { SEVERITY_THRESHOLDS } }),
  rule(intelligence + 'content-scorer.ts', 'classifyDemandSource', [
    '(outcome === "both") === (gscImpressions > 0 && competitorCount > 0)',
    '(outcome === "competitor-evidence") === (gscImpressions <= 0 && competitorCount > 0)',
    '(outcome === "gsc") === (competitorCount <= 0)',
  ]),
  rule(intelligence + 'movement-summary.ts', 'movementTone', [
    '(outcome === "positive") === (gained > lost)',
    '(outcome === "negative") === (lost > gained)',
    '(outcome === "neutral") === (gained === lost)',
  ]),
  rule(intelligence + 'score-tones.ts', 'scoreTone', bands('score', 70, 40)),
  rule(intelligence + 'score-tones.ts', 'pressureTone', [
    '(outcome === "negative") === (label === "High")',
    '(outcome === "caution") === (label === "Moderate")',
    '(outcome === "neutral") === (label !== "High" && label !== "Moderate")',
  ]),
  rule(intelligence + 'mention-share.ts', 'mentionShareTone', bands('score', 50, 25)),

  rule(intelligence + 'snapshot-key.ts', 'either', [
    '(outcome === true) === (left === true || right === true)',
    '(outcome === false) === (left !== true && right !== true && (left === false || right === false))',
    '(outcome === null) === ((left === null || left === undefined) && right === null)',
  ], { output: 'boolean | null | undefined' }),

  rule(routes + 'ads.ts', 'inProgressWindowDate', [
    '(outcome === null) === (newestDate !== accountToday)',
    'outcome === null || outcome === accountToday',
  ], { output: 'string | null' }),
  rule(routes + 'gsc-period-comparison.ts', 'difference', [
    '(outcome === null) === (trailing === null || prior === null)',
    // CTR and position are fractional. Adding prior back may lose bits.
    'trailing !== null && prior !== null ? outcome === trailing - prior : true',
    'trailing !== null && prior !== null ? (outcome > 0) === (trailing > prior) : true',
    'trailing !== null && prior !== null ? (outcome === 0) === (trailing === prior) : true',
  ], { id: 'gscPeriodDifference', output: 'number | null' }),
  rule(routes + 'analytics.ts', 'bucketSizeForSpan', [
    '(outcome === 1) === (spanDays <= 14)',
    '(outcome === 7) === (spanDays > 14 && spanDays <= 60)',
    '(outcome === 14) === (spanDays > 60 && spanDays <= 180)',
    '(outcome === 30) === (spanDays > 180)',
  ]),
  rule(routes + 'ga-source-mover.ts', 'moverChangeBasis', [
    '(outcome === "new") === (prior <= 0)',
    '(outcome === "small-base") === (prior > 0 && prior < 30)',
    '(outcome === "percent") === (prior >= 30)',
  ], { bindings: { GaMoverChangeBases, MIN_PCT_BASE } }),
  rule(routes + 'advanced-signal-changes.ts', 'change', [
    '(outcome === "gained") === (before === false && now === true)',
    '(outcome === "lost") === (before === true && now === false)',
    '(outcome === null) === (before === null || now === null || before === now)',
  ], { output: 'string | null' }),
  rule(routes + 'results-export.ts', 'recordMentionState', [
    '(outcome === null) === (answerMentioned === null)',
    '(outcome === "mentioned") === (answerMentioned === true)',
    '(outcome === "not-mentioned") === (answerMentioned === false)',
  ], { output: 'string | null' }),

  rule(contracts + 'gbp.ts', 'businessProfileReviewsCover', [
    'v4HasWorked ? outcome === (access === "ok" || access === "error") : outcome === (access === "ok")',
  ], { strings: ['GbpReviewsAccess'] }),
  rule(contracts + 'gbp.ts', 'resolveNegativeReviewMaxStars', [
    'setting === null || setting === undefined ? outcome === 3 : outcome === setting',
  ], { constants: ['GBP_NEGATIVE_REVIEW_MAX_STARS'] }),
  rule(contracts + 'gbp.ts', 'isNegativeReviewRating', [
    'starRating === null ? !outcome : !outcome === (starRating <= 0 || starRating > maxStars)',
  ], { defaults: { maxStars: 'GBP_NEGATIVE_REVIEW_MAX_STARS' } }),
  rule(contracts + 'provider.ts', 'providerSupportsLocationContext', [
    '!outcome === (adapter.supportsLocationContext === false || adapter.supportsLocationContext === undefined)',
  ]),
  rule(contracts + 'provider.ts', 'isCitationMeasurable', [
    'outcome === (result.citationMeasurable === true || result.citationMeasurable === undefined)',
  ]),
  rule(contracts + 'provider-errors.ts', 'isProviderAccountFailure', [
    'outcome === (code === "PROVIDER_BILLING" || code === "PROVIDER_AUTH")',
  ], { strings: ['ProviderErrorCode'], bindings: { ProviderErrorCodes } }),
  rule(contracts + 'outcome-telemetry.ts', 'statusClassOf', [
    '(outcome === "network") === (status === undefined || status === null || status === 0)',
    'status === undefined || status === null || status === 0 ? true : (outcome === "2xx") === (status < 300)',
    'status === undefined || status === null ? true : (outcome === "3xx") === (status >= 300 && status < 400)',
    'status === undefined || status === null ? true : (outcome === "4xx") === (status >= 400 && status < 500)',
    'status === undefined || status === null ? true : (outcome === "5xx") === (status >= 500)',
  ]),
  rule(contracts + 'technical-aeo.ts', 'factorStatusFromScore', factorBands, { bindings: { SiteAuditFactorStatuses } }),
  rule(contracts + 'technical-aeo.ts', 'factorStatusFromDistribution', [
    '(outcome === "fail") === (input.pagesFailing > 0)',
    '(outcome === "partial") === (input.pagesFailing <= 0 && input.pagesPartial > 0)',
    '(outcome === "pass") === (input.pagesFailing <= 0 && input.pagesPartial <= 0)',
  ], { bindings: { SiteAuditFactorStatuses } }),
  rule(contracts + 'formatting.ts', 'deltaTone', [
    '(outcome === "neutral") === (deltaPct === null || deltaPct === 0)',
    '(outcome === "positive") === (deltaPct !== null && deltaPct > 0)',
    '(outcome === "negative") === (deltaPct !== null && deltaPct < 0)',
  ]),
  rule(contracts + 'trends.ts', 'toneFor', [
    '(outcome === "neutral") === (difference === 0 || better === "neither")',
    '(outcome === "better") === ((better === "higher" && difference > 0) || (better !== "higher" && better !== "neither" && difference < 0))',
    'outcome === "better" || outcome === "worse" || outcome === "neutral"',
  ], { bindings: { TrendBetter, TrendTones }, strings: ['TrendBetter'] }),
  rule(contracts + 'traffic-path.ts', 'sumInfraHits', [
    'outcome - segments.sitemap - segments.robots === segments.asset',
  ]),
  rule(contracts + 'what-changed.ts', 'countsTotal', [
    'outcome - counts.activeRuns === (counts.lostMentionQueries + counts.gainedMentionQueries) + (counts.lostCitationQueries + counts.gainedCitationQueries)',
  ]),
  ...['Asc', 'Desc'].map(order => rule(contracts + 'seo-research-sort.ts', 'compareNullable' + order, [
    '(a === null && b !== null) ? outcome > 0 : true',
    '(a !== null && b === null) ? outcome < 0 : true',
    '(outcome === 0) === (a === b)',
    `(a !== null && b !== null) ? ((outcome < 0) === (a ${order === 'Asc' ? '<' : '>'} b)) : true`,
  ])),
  rule(contracts + 'skills.ts', 'classifySkillFile', [
    '(outcome === "missing") === (params.installedHash === null || params.installedHash === undefined)',
    '(outcome === "unchanged") === (params.installedHash === params.bundledHash)',
    '(outcome === "stale") === (params.installedHash !== undefined && params.installedHash !== null && params.installedHash !== params.bundledHash && params.installedHash === params.manifestHash)',
    'outcome === "missing" || outcome === "unchanged" || outcome === "stale" || outcome === "edited"',
  ]),

  rule(cli + 'review-webhook-delivery.ts', 'permanentlyRefused', [
    '!outcome === (status < 400 || status >= 500 || status === 408 || status === 425 || status === 429)',
  ]),
  rule(cli + 'site-audit-root.ts', 'isRedirect', ['outcome === (status >= 300 && status <= 399)']),
  rule(cli + 'run-telemetry.ts', 'runFailureSite', [
    '(outcome === "setup") === (providerCallStart === undefined)',
    '(outcome === "provider_call") === (providerCallStart !== undefined && providerCallEnd === undefined)',
    '(outcome === "finalize") === (providerCallStart !== undefined && providerCallEnd !== undefined)',
  ]),
  rule(cli + 'notifier.ts', 'healthRank', [
    '(outcome === 2) === (status === "fail")',
    '(outcome === 1) === (status === "warn")',
    'outcome === 0 || outcome === 1 || outcome === 2',
  ]),
  rule(cli + 'provider-execution-gate.ts', 'sharedConcurrency', [
    'connection === "cdp:chatgpt" ? outcome === 1 : outcome === configured',
  ], { bindings: { ProviderNames } }),
  rule(cli + 'usage-telemetry.ts', 'statusClass', [
    '(outcome === "5xx") === (statusCode >= 500)',
    '(outcome === "4xx") === (statusCode >= 400 && statusCode < 500)',
    '(outcome === "3xx") === (statusCode >= 300 && statusCode < 400)',
    '(outcome === "2xx") === (statusCode < 300)',
  ]),
  rule(cli + 'cli-error.ts', 'isMachineFormat', [
    'outcome === (format === "json" || format === "jsonl")',
  ]),
  rule(cli + 'snapshot-cell.ts', 'citedBase', [
    'notMeasured === undefined ? outcome === total : outcome + notMeasured === total',
  ]),
  rule(cli + 'site-crawl-graph-layout.ts', 'adaptiveForceAtlasIterations', [
    'outcome === 100 || outcome === 70 || outcome === 40 || outcome === 24 || outcome === 12 || outcome === 6',
    ...[[100, 100, 500], [70, 500, 2500], [40, 2000, 10000], [24, 5000, 20000], [12, 10000, 35000]]
      .map(([iterations, nodes, edges]) => `(outcome >= ${iterations}) === (nodeCount <= ${nodes} && edgeCount <= ${edges})`),
  ]),

  // The server, drill-down and summary must agree at both score cutoffs.
  rule(page, 'scoreTone', bands('score', 70, 40), { id: 'pageScoreTone' }),
  rule(page, 'scoreStatus', factorBands),
  rule(audit, 'scoreTone', bands('score', 70, 40), { id: 'auditScoreTone' }),
  rule(audit, 'scoreTextClass', bands('score', 70, 40, ['text-positive-400', 'text-caution-400', 'text-negative-400'])),
  rule(audit, 'statusLabel', bands('score', 70, 40, ['Pass', 'Partial', 'Fail'])),
  rule(web + 'lib/tone-helpers.ts', 'mentionShareTone', bands('percent', 50, 25), { id: 'webMentionShareTone' }),
  rule(web + 'components/shared/SentimentOverviewMetric.tsx', 'showsFavorableShare', ['outcome === (judged >= 10)'], { constants: ['SENTIMENT_MIN_RATED'] }),
  rule(web + 'lib/project-scope.ts', 'effectiveQueryWorkspace', [
    'canUseResearch ? outcome === requested : outcome !== "research"',
    'requested !== "research" ? outcome === requested : (canUseResearch || outcome === "tracked")',
  ], { strings: ['QueryWorkspace'] }),
  rule(web + 'components/project/GbpSection.tsx', 'completionTone', [
    'count === total ? outcome === "positive" : (count === 0 ? outcome === emptyTone : outcome === "caution")',
  ]),
  rule(web + 'pages/SetupPage.tsx', 'isSuccessfulSetupRun', [
    'outcome === (snapshotCount >= 1 && (status === "completed" || status === "partial"))',
  ], { strings: ["RunListItemVm['status']"] }),
  rule(web + 'pages/SetupPage.tsx', 'deriveSetupStep', [
    '(outcome === 0) === !input.launchReady',
    '(outcome > 1) === (input.launchReady && input.hasProject)',
    '(outcome > 2) === (input.launchReady && input.hasProject && input.queryCount !== 0)',
    '(outcome === 4) === (input.launchReady && input.hasProject && input.queryCount !== 0 && (input.competitorCount !== 0 || input.hasRunAttempt))',
    'outcome >= 0',
    'outcome <= 4',
  ], { output: 'number' }),
]
