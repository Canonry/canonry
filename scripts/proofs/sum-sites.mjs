// The claim starts at a stable, typed population at the point of reduction.
// A metric binds one destination to one source and column. Neither grouping
// before the fold nor downstream arithmetic and publication follow from it.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { name } from './syntax.mjs'

const scope = prefix => (file, owner, population, outputs) => ({
  file: prefix + file, owner, population, outputs,
})
const api = scope('packages/api-routes/src/')
const cli = scope('packages/canonry/src/')
const db = scope('packages/db/src/')
const contracts = scope('packages/contracts/src/')
const intel = scope('packages/intelligence/src/')
const typesafe = scope('packages/integration-typesafe/src/')
const web = scope('apps/web/src/')

// Plain keys are locals, .keys are object fields, =paths are writes.
// $ denotes a numeric element. Only the declared defaults admit nullish
// elements or fields. An arm or operand suffix identifies the sum's use.
// ^ marks a population captured from the immediately enclosing function.
const registry = [
  // Admission, rollover, reconciliation and telemetry have different bases.
  api('seo.ts', 'planSeoTasks', 'planned', { total: 'reservedMicros' }),
  db('seo-repository.ts', 'SeoRepository.admit.transaction', '^input.tasks', { total: 'reservedMicros' }),
  db('seo-repository.ts', 'SeoRepository.claim.transaction', 'allTasks[status=queued]', { outstanding: 'reservedMicros' }),
  db('seo-repository.ts', 'SeoRepository.settle.transaction', 'costs', { 'actual:then': '$??0' }),
  api('seo.ts', 'runDto', 'counts', { '.taskCount': 'count' }),
  api('seo.ts', 'runDto', 'counts[status=completed|partial]', { '.completedTasks': 'count' }),
  api('seo.ts', 'runDto', 'counts[status=failed]', { '.failedTasks': 'count' }),
  cli('run-telemetry.ts', 'runUsageProps', 'rows', {
    '=usage.inputTokens': 'inputTokens', '=usage.outputTokens': 'outputTokens', '=usage.costMicros': 'estimatedCostMicros??0',
  }),
  cli('install-state-telemetry.ts', 'buildInstallState', 'values(providerCalls)', { 'Usage24h.providerCalls': '$' }),
  cli('install-state-telemetry.ts', 'buildInstallState', 'values(googleByType)', { 'counts.googleConnections:left': '$' }),
  api('ads-activation-routes.ts', 'countManifest', 'manifest.campaign.adGroups', { '.adCount': 'ads.length' }),
  contracts('research.ts', 'researchBatchCreateSchema.superRefine', 'value.runs', { totalQueries: 'queries.length' }),

  // Demand, visits and class-specific attribution.
  api('bing-data.ts', 'bingDataRoutes.get /projects/:name/bing/traffic', 'rows', { clicks: 'clicks', impressions: 'impressions' }),
  api('google.ts', 'googleRoutes.get /projects/:name/google/gsc/performance/daily', 'daily', {
    totalClicks: 'clicks', totalImpressions: 'impressions',
  }),
  api('google.ts', 'googleRoutes.get /projects/:name/google/gsc/top-pages', 'dailyTotals', {
    totalClicks: 'clicks', totalImpressions: 'impressions',
  }),
  api('ga.ts', 'aiReferralMonthlySeries', 'days', { '.sessions:then': 'sessions' }),
  api('ga.ts', 'buildChannelBreakdown', 'values(input.aiSessionsByChannelGroup)', { aiSessions: '$' }),
  api('ga.ts', 'ga4Routes.post /projects/:name/ga/sync.saveAcquisition', '^acquisitionSettled.value', { '.rowCount': 'report.rows.length' }),
  api('ga.ts', 'ga4Routes.post /projects/:name/ga/sync.saveLead', '^leadsSettled.value', { '.rowCount': 'report.rows.length' }),
  api('ga-ai-referral-aggregation.ts', 'buildAiReferralDailySeries.map', 'sources', {
    '.sessions': 'sessions', '.paidSessions': 'paidSessions', '.organicSessions': 'organicSessions',
  }),
  api('ga-measurement-analysis.ts', 'buildAiEngineLeadClass.sum', 'values', { return: '$' }),
  api('ga-measurement-analysis.ts', 'rankEntries.score', 'values', { '.total': '$' }),
  api('ga-measurement-analysis.ts', 'engagementPeriods.map', 'rateDays', { weight: 'sessions' }),
  api('ga-measurement-analysis.ts', 'engagementPeriods.map', 'splitDays', { dailyTotalUsers: 'users', dailyNewUsers: 'newUsers' }),
  api('ga-measurement-analysis.ts', 'engagementPeriods.map', 'inPeriod', { '.sessions': 'sessions' }),
  api('ga-referral-groups.ts', 'paidSocialSummary', 'rows', { total: 'sessions' }),
  api('ga-search-landing-pages.ts', 'persistSearchLandingSnapshot', 'windows', { '.rowCount': 'rowCount' }),
  api('ga-social-platform-performance.ts', 'buildSocialPlatformPerformance', 'ordered', {
    totalSessions: 'sessions', paidSessions: 'paidSessions', 'totalConversions:then': 'conversions',
  }),
  api('organic-evidence.ts', 'summarizeServer', 'referrals', {
    total: 'sessionsOrHits', paid: 'paidSessionsOrHits', organic: 'organicSessionsOrHits',
  }),
  api('organic-evidence.ts', 'buildOrganicEvidence', 'gaWindow', { 'ga4.organicSessions': 'organicSessions' }),
  api('organic-evidence.ts', 'buildOrganicEvidence', 'aiRows[trafficClass=paid]', { 'gaAiReferralSummary.paidSessions': 'sessions' }),
  api('organic-evidence.ts', 'buildOrganicEvidence', 'aiRows[trafficClass=organic]', { 'gaAiReferralSummary.organicSessions': 'sessions' }),
  api('agent-journeys.ts', 'agentJourneyRoutes.get /projects/:name/traffic/agent-journeys', 'groups', { 'AgentJourneysResponse.observedRequests': 'events.length' }),
  api('traffic.ts', 'buildVerificationProvenance', 'verificationManifests', { attributedHits: 'hits' }),
  api('traffic-unrecognized-agents.ts', 'trafficUnrecognizedAgentsRoutes.get /projects/:name/traffic/unrecognized-agents', 'rows', { 'TrafficUnrecognizedAgentsResponse.totalHits': 'hits' }),
  api('web-analytics.ts', 'webAnalyticsRoutes.syncOne', 'report.rows', { aiReferralCount: 'count' }),
  api('webflow-seo-signals.ts', 'pageAnalytics.map', 'day', { '.sessions': 'sessions' }),
  api('webflow-seo-signals.ts', 'pageAnalytics', 'daily', { '.sessions:else': 'sessions' }),
  api('webflow-seo-signals.ts', 'filterWebflowSeoSignals', 'analyticsDaily', { '.analytics.sessions:then': 'sessions' }),
  contracts('stacked-series.ts', 'buildStackedDailySeries', 'folded', { '.sessions': '[1]' }),
  contracts('statistics.ts', 'linearTrend', 'points', { 'meanX:numerator': 'x', 'meanY:numerator': 'y' }),
  contracts('rounding.ts', 'roundPreservingTotal', 'scaled', { 'target:round:cutFloatError': '$' }),
  contracts('rounding.ts', 'roundPreservingTotal', 'floors', { 'remaining:subtrahend': '$' }),

  // Full population vs displayed subset. Competitor answers, mentions,
  // cited slots and source coverage use distinct columns and populations.
  api('analytics.ts', 'buildRankedList', 'all', { totalCitedSlots: 'count' }),
  api('analytics.ts', 'buildRankedList', 'shownEntries', { shownSlots: 'count' }),
  contracts('backlinks.ts', 'computeBacklinkSummaryMetrics', 'sorted', { totalHosts: 'numHosts' }),
  contracts('backlinks.ts', 'computeBacklinkSummaryMetrics', 'sorted[0:10]', { top10Hosts: 'numHosts' }),
  api('backlinks.ts', 'computeFilteredSummary', 'top10Rows', { top10Sum: 'numHosts' }),
  api('content-data.ts', 'sumAiReferralSessions', 'rows', { return: 'sessions' }),
  api('content-data.ts', 'aggregateCandidate', 'values(competitorTally)', { '.competitorCitationCount': '$' }),
  api('content-data.ts', 'aggregateCandidate', 'values(competitorMentionTally)', { '.competitorMentionCount': '$' }),
  api('intelligence.ts', 'citationNotMeasuredPairsOf', 'Object.values(breakdown)', { return: 'citationNotMeasured' }),
  api('intelligence.ts', 'excludedNoRetrievalPairsOf', 'Object.values(breakdown)', { return: 'excludedNoRetrieval' }),
  api('visibility-compare.ts', 'countPeriod', 'perCompetitor', { '.breakdown.competitorMentionSnapshots': 'mentionSnapshots' }),
  intel('most-mentioned-competitors.ts', 'rankMentionedCompetitors', 'all', { '.competitorMentions': 'answerCount' }),
  intel('share-of-voice-frame.ts', 'buildShareOfVoiceFrame', 'selected', { competitorMentions: 'mentions' }),
  api('sentiment-service.ts', 'SentimentService.readSelection', 'sources', {
    'SentimentSourceSelection.sourceCoverage.expected': 'sourceCoverage.expected', 'SentimentSourceSelection.sourceCoverage.completed': 'sourceCoverage.completed',
  }),
  typesafe('classifier.ts', 'parseChoice', 'Object.values(probabilities)', { total: '$' }),
  typesafe('evaluation.ts', 'macroF1', 'counts', { 'return:else:numerator': 'f1' }),

  // Planned and captured answers, provider calls, assignments and reports.
  api('project-setup.ts', 'checkProgress', 'planned', { '.answersPlanned:then': '$' }),
  api('run-fill.ts', 'readRunCapture', 'providers', { '.answers': 'answers' }),
  api('query-tracking.ts', 'workloadDiff.sum', 'spread(values)', { return: '$' }),
  api('query-identity.ts', 'mergeCaseVariantQueriesEverywhere', 'result.merged', { '+=merged': 'merged.length' }),
  api('measurement-draft-repo.ts', 'draftCounts', 'authoring.groups', { '.competitors': 'competitors.length' }),
  api('measurement-draft.ts', 'assignmentExecutionImpact', 'added', { '.addedProviderCalls': 'expectedSnapshots' }),
  api('measurement-draft.ts', 'assignmentExecutionImpact', 'candidate.executionNodes', { '.fullRunProviderCalls': 'expectedSnapshots' }),
  api('measurement-group-import.ts', 'countsFromRows', 'groupChanges', {
    '.membershipsReady': 'targetKeys.length', '.addedMemberships': 'addedTargetKeys.length', '.unchangedMemberships': 'unchangedTargetKeys.length',
  }),
  api('measurement-overview.ts', 'planExpectedSlots', 'plan.executionNodes', { return: 'expectedSnapshots' }),
  api('measurement-portfolio-reads.ts', 'propertyCompetitorsResponse', 'competitors', { recommendationOccurrences: 'occurrences' }),
  api('measurement-report.ts', 'scopeNamedShareOfVoice', 'credited', { denominator: 'credits' }),
  api('measurement-report.ts', 'createMeasurementOverviewEvaluator.evaluate', 'properties', { '.flags': 'flags' }),
  web('components/project/advanced-measurement/AdvancedMeasurementOverview.tsx', 'AdvancedMeasurementOverview', 'report.flaggedResults', { loadedFlaggedCount: 'count??1' }),
  web('components/project/advanced-measurement/AdvancedMeasurementSection.tsx', 'AdvancedMeasurementSection.reviewSetupChanges', 'compile.plan.executionNodes', { '.providerCalls': 'expectedSnapshots' }),
  web('components/project/advanced-measurement/v1-report-adapter.ts', 'adaptVersionOneMeasurementReport', 'plan.executionNodes', { expectedExecutionSlots: 'expectedSnapshots' }),
  web('lib/visibility-trend-helpers.ts', 'whatChangedSummary', 'latestQueries', { added: 'added.length', removed: 'removed.length' }),
  web('components/project/VisibilityTrendSection.tsx', 'WhatChanged', 'groups', { rowCount: 'rows.length' }),
  web('components/project/ActivitySection.tsx', 'SocialPlatformSection', 'platforms', { sourceCount: 'sources.length' }),
  web('components/project/JourneysSection.tsx', 'ReturnSummary', 'shown', { 'more:subtrahend': 'visits' }),

  // Diagnostics, import totals and sync summaries.
  api('doctor/checks/agent.ts', 'skillsCurrentCheck.run', 'behind', { newFiles: 'missing.length', updatedFiles: 'stale.length' }),
  api('doctor/checks/agent.ts', 'skillsTriggerSurfaceCheck.run', 'skills', { totalLength: 'length' }),
  api('doctor/checks/report-daily-data.ts', 'reportDailyDataCheck.run', 'sources', { unknown: 'unknownDays' }),
  api('doctor/checks/traffic-source.ts', 'queueBacklogCheck.gradesSyncedSources traffic.queue-backlog.schedule-off', 'remaining', { total: 'queueBacklogCount' }),
  api('indexnow.ts', 'indexNowRoutes.post /projects/:name/indexnow/submit', 'hosts', { '.summary.selected': 'urls.length' }),
  api('technical-aeo.ts', 'technicalAeoRoutes.inventorySummaryFor', 'groups', { total: 'pages' }),
  cli('bing-sync.ts', 'executeBingSync', 'results', { rows: 'rows' }),
  cli('gbp-sync.ts', 'executeGbpSync.map', 'reviewFetch.observations', { '+=reviewsObserved': 'reviews.length' }),
  cli('commands/apply.ts', 'applyConfigs', 'files', {
    'ApplyDryRunSummary.errorCount': 'errors.length', 'ApplySummary.appliedCount': 'applied.length', 'ApplySummary.errorCount': 'errors.length',
  }),
  cli('commands/discover.ts', 'summarizeAngles', 'sessions', {
    '.totalProbes': 'probeCount??0', '.totalCited': 'citedCount??0', '.totalWasted': 'wastedCount??0', '.totalAspirational': 'aspirationalCount??0',
  }),
  cli('commands/indexnow.ts', 'indexNowSubmitError', 'problems', { affected: 'urlCount' }),
  cli('commands/indexnow.ts', 'indexNowSubmitProblems', 'host.submissions', { 'unsent:subtrahend': 'urlCount' }),
  cli('commands/indexnow.ts', 'printSubmitResult', 'host.submissions', { 'unsent:subtrahend': 'urlCount' }),
  cli('commands/skills.ts', 'buildSummaryMessage', 'results', { totalConflicts: 'conflicts?.length??0' }),
  cli('commands/visibility-stats.ts', 'printByTopic', 'byTopic.rows', { otherClass: 'otherClassQueryCount' }),
  cli('competitor-auto-alias-runner.ts', 'createCompetitorAutoAliasRunner.createProjectPassQueue', 'result.detection.competitors', {
    added: 'added.length', removed: 'removed.length',
  }),
  cli('discovery-run.ts', 'buildDefaultDeps.seed', 'perProvider', { '.fromAnswerCount': 'fromAnswer.length', '.fromGroundingCount': 'fromGrounding.length' }),
  cli('execute-site-audit.ts', 'siteRollups.describe', 'scored', { '.aggregateScore:then:round:numerator': '$' }),
  cli('execute-site-audit.ts', 'executeSiteAudit', 'scoredPages', { 'aggregateScore:then:round:numerator': 'audit.overallScore' }),
  cli('site-audit-factors.ts', 'computeFactorAverages.map', 'rollup.scores', { 'avgScore:round:numerator': '$' }),
  cli('site-crawl-graph-layout.ts', 'siteCrawlGraphExtent', 'positions', { 'centerX:numerator': 'x', 'centerY:numerator': 'y' }),
  cli('site-crawl-graph-layout.ts', 'normalizePositions', 'computed', { 'centerX:fallback:numerator': 'x', 'centerY:fallback:numerator': 'y' }),
  cli('demo/gsc-report.ts', 'aggregate', 'positioned', { positionImpressions: 'impressions' }),
  cli('demo/seed-exploration.ts', 'seedPageAudits', 'pages', { '.aggregateScore:round:numerator': 'overallScore' }),
  cli('demo/seed-site-crawl.ts', 'buildDemoSiteCrawl.map', 'inboundEdges', { '.inboundOccurrences': 'occurrences' }),
  cli('demo/seed-site-crawl.ts', 'buildDemoSiteCrawl.map', 'outboundEdges', { '.outboundOccurrences': 'occurrences' }),
]

function unwrap(node) {
  while (ts.isParenthesizedExpression(node)) node = node.expression
  return node
}

function path(node) {
  node = unwrap(node)
  if (ts.isIdentifier(node)) return name(node)
  assert.ok(ts.isPropertyAccessExpression(node) && !node.questionDotToken)
  return path(node.expression) + '.' + name(node.name)
}

// A source local to a map or transaction must not silently become a capture.
// For example, the GA daily fold shadows a different, window-wide sources.
export function populationPath(node) {
  const input = path(node)
  const [root] = input.split('.')
  function binds(id) {
    if (ts.isIdentifier(id)) return id.text === root
    return ts.isBindingPattern(id) && id.elements.some(e => e.name && binds(e.name))
  }
  let declarations = 0
  let depth = 0
  function local(decl) {
    if (binds(decl.name) && decl.end <= node.pos) declarations++
  }
  for (let p = node.parent; p; p = p.parent) {
    if (ts.isBlock(p)) {
      for (const s of p.statements) if (ts.isVariableStatement(s)) s.declarationList.declarations.forEach(local)
    }
    if ((ts.isForOfStatement(p) || ts.isForInStatement(p) || ts.isForStatement(p))
      && p.initializer && ts.isVariableDeclarationList(p.initializer)) p.initializer.declarations.forEach(local)
    if (ts.isCatchClause(p) && p.variableDeclaration) local(p.variableDeclaration)
    if (ts.isFunctionLikeDeclaration(p)) {
      p.parameters.forEach(local)
      if (declarations) break
      depth++
    }
  }
  assert.equal(declarations, 1, 'Missing or shadowed population ' + input)
  return '^'.repeat(depth) + input
}

// Keep the callback boundaries, including the route. GSC performance and
// top pages both compute totalClicks in the same enclosing declaration.
export function ownerOf(call) {
  const parts = []
  for (let p = call.parent; p; p = p.parent) {
    if (ts.isClassDeclaration(p) || ts.isMethodDeclaration(p) || ts.isFunctionDeclaration(p)) {
      parts.unshift(p.name?.text)
    } else if (ts.isVariableDeclaration(p) && ts.isSourceFile(p.parent.parent.parent)) {
      parts.unshift(p.name.text)
    } else if (ts.isArrowFunction(p) || ts.isFunctionExpression(p)) {
      const outer = p.parent
      if (ts.isCallExpression(outer)) {
        const key = outer.expression.name?.text ?? outer.expression.text
        const first = outer.arguments[0]
        parts.unshift(ts.isStringLiteral(first) ? key + ' ' + first.text : key)
      } else if (ts.isVariableDeclaration(outer) && ts.isSourceFile(outer.parent.parent.parent)) {
        // The module binding is already in the path.
      } else parts.unshift(outer.name?.text)
    }
  }
  return parts.join('.')
}

export function destination(node) {
  const p = node.parent
  if (ts.isParenthesizedExpression(p)) return destination(p)
  if (ts.isReturnStatement(p) || (ts.isArrowFunction(p) && p.body === node)) return 'return'
  if (ts.isVariableDeclaration(p) && p.initializer === node && (p.parent.flags & ts.NodeFlags.BlockScoped)) return name(p.name)
  if (ts.isPropertyAssignment(p) && p.initializer === node) {
    let key = ''
    while (ts.isPropertyAssignment(node.parent)) {
      const prop = node.parent
      const label = name(prop.name)
      node = prop.parent
      for (const later of node.properties.slice(node.properties.indexOf(prop) + 1)) {
        assert.ok(later.name && !ts.isComputedPropertyName(later.name) && later.name.text !== label, 'Can overwrite ' + label)
      }
      key = '.' + label + key
    }
    if (ts.isConditionalExpression(node.parent)) node = node.parent
    const decl = node.parent
    return ts.isVariableDeclaration(decl) ? (decl.type?.typeName?.text ?? name(decl.name)) + key : key
  }
  if (ts.isConditionalExpression(p)) {
    if (p.whenTrue === node && p.whenFalse.kind === ts.SyntaxKind.NullKeyword) return destination(p) + ':then'
    if (p.whenFalse === node && p.whenTrue.kind === ts.SyntaxKind.NullKeyword) return destination(p) + ':else'
  }
  if (ts.isCallExpression(p) && !p.questionDotToken && p.arguments.length === 1 && p.arguments[0] === node) {
    const callee = path(p.expression)
    if (callee === 'Math.round') return destination(p) + ':round'
    if (callee === 'cutFloatError') return destination(p) + ':cutFloatError'
  }
  if (ts.isBinaryExpression(p)) {
    const op = p.operatorToken.kind
    if (p.right === node && op === ts.SyntaxKind.QuestionQuestionToken) return destination(p) + ':fallback'
    if (p.left === node && op === ts.SyntaxKind.PlusToken) return destination(p) + ':left'
    if (p.left === node && op === ts.SyntaxKind.SlashToken) return destination(p) + ':numerator'
    if (p.right === node && op === ts.SyntaxKind.MinusToken) return destination(p) + ':subtrahend'
    if (p.right === node && op === ts.SyntaxKind.EqualsToken) return '=' + path(p.left)
    if (p.right === node && op === ts.SyntaxKind.PlusEqualsToken) return '+=' + path(p.left)
  }
}

export function parameters(fn, count) {
  assert.ok(ts.isArrowFunction(fn) && !fn.modifiers?.length && !fn.typeParameters)
  assert.equal(fn.parameters.length, count)
  return fn.parameters.map(p => {
    assert.ok(!p.dotDotDotToken && !p.initializer && !p.questionToken && !p.modifiers?.length)
    return p.name
  })
}

// A selected subset must use the row's own enum column. In particular a
// completed SEO search can be partial, and only queued tasks transfer holds.
function filterKey(fn, bindings) {
  const [row] = parameters(fn, 1).map(name)
  const columns = new Map([['trafficClass', 'AiReferralTrafficClasses'], ['status', 'SeoRunStatuses']])
  let column
  function values(expr) {
    const node = unwrap(expr)
    assert.ok(ts.isBinaryExpression(node))
    if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken) return [...values(node.left), ...values(node.right)]
    assert.equal(node.operatorToken.kind, ts.SyntaxKind.EqualsEqualsEqualsToken)
    column ??= name(node.left.name)
    const source = columns.get(column)
    assert.ok(source && path(node.left) === row + '.' + column)
    const declarations = bindings.get(source) ?? []
    assert.equal(declarations.length, 1, 'Missing or shadowed ' + source)
    const [spec] = declarations
    assert.ok(ts.isImportSpecifier(spec) && !spec.isTypeOnly && !spec.propertyName && !spec.parent.parent.isTypeOnly)
    assert.equal(spec.parent.parent.parent.moduleSpecifier.text, '@canonry/canonry-contracts')
    const value = name(node.right.name)
    assert.equal(path(node.right), source + '.' + value)
    return [value]
  }
  const accepted = values(fn.body)
  return '[' + column + '=' + accepted.join('|') + ']'
}

function receiver(node, bindings) {
  node = unwrap(node)
  if (ts.isArrayLiteralExpression(node)) {
    assert.equal(node.elements.length, 1)
    const [spread] = node.elements
    assert.ok(ts.isSpreadElement(spread))
    if (ts.isIdentifier(spread.expression)) return 'spread(' + populationPath(spread.expression) + ')'
    node = spread.expression
  } else if (ts.isCallExpression(node)) {
    assert.ok(!node.questionDotToken && ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken)
    const owner = path(node.expression.expression)
    const method = name(node.expression.name)
    if (method === 'slice') {
      assert.ok(node.arguments.length === 2 && node.arguments.every(ts.isNumericLiteral))
      return populationPath(node.expression.expression) + '[' + node.arguments.map(n => n.text).join(':') + ']'
    }
    assert.equal(node.arguments.length, 1)
    const [arg] = node.arguments
    if (method === 'filter') return populationPath(node.expression.expression) + filterKey(arg, bindings)
    assert.equal(bindings.get(owner)?.length ?? 0, 0, 'Shadowed intrinsic ' + owner)
    if (method === 'values' && owner === 'Object') return 'Object.values(' + populationPath(arg) + ')'
    assert.ok(method === 'from' && owner === 'Array')
    node = arg
  } else return populationPath(node)
  assert.ok(ts.isCallExpression(node) && !node.questionDotToken && node.arguments.length === 0)
  assert.ok(ts.isPropertyAccessExpression(node.expression) && !node.expression.questionDotToken)
  assert.equal(name(node.expression.name), 'values')
  return 'values(' + populationPath(node.expression.expression) + ')'
}

// The callback has no free values. The accumulator and element must be
// different bindings, in that order. Tuple extraction assumes array entries.
function projection(call) {
  assert.ok(!call.questionDotToken && !call.expression.questionDotToken && call.arguments.length === 2)
  assert.ok(!call.typeArguments || (call.typeArguments.length === 1 && call.typeArguments[0].kind === ts.SyntaxKind.NumberKeyword))
  const [fn, seed] = call.arguments
  assert.ok(ts.isNumericLiteral(seed) && seed.text === '0')
  const [accumulator, element] = parameters(fn, 2)
  const body = unwrap(fn.body)
  assert.ok(ts.isBinaryExpression(body) && body.operatorToken.kind === ts.SyntaxKind.PlusToken)
  assert.equal(name(unwrap(body.left)), name(accumulator))
  let value = unwrap(body.right)
  let fallback = null
  if (ts.isBinaryExpression(value)) {
    assert.equal(value.operatorToken.kind, ts.SyntaxKind.QuestionQuestionToken)
    assert.ok(ts.isNumericLiteral(value.right) && ['0', '1'].includes(value.right.text))
    fallback = Number(value.right.text)
    value = unwrap(value.left)
  }
  if (ts.isNonNullExpression(value) || (ts.isAsExpression(value) && value.type.kind === ts.SyntaxKind.NumberKeyword)) {
    value = unwrap(value.expression)
  }
  let metric
  if (ts.isArrayBindingPattern(element)) {
    const [skip, second] = element.elements
    assert.ok(element.elements.length === 2 && ts.isBindingElement(skip) && ts.isBindingElement(second))
    assert.ok(!skip.name && !skip.dotDotDotToken && !skip.initializer && !skip.propertyName)
    assert.ok(!second.dotDotDotToken && !second.initializer && !second.propertyName)
    assert.notEqual(name(second.name), name(accumulator))
    assert.equal(name(value), name(second.name))
    metric = '[1]'
  } else {
    const optionalLength = ts.isPropertyAccessExpression(value) && value.questionDotToken
    if (optionalLength) assert.ok(fallback !== null && name(value.name) === 'length')
    const [root, ...keys] = path(optionalLength ? value.expression : value).split('.')
    assert.notEqual(name(element), name(accumulator))
    assert.equal(root, name(element))
    assert.ok(keys.length !== 1 || keys[0] !== '$')
    metric = keys.length ? keys.join('.') : '$'
    if (optionalLength) metric += '?.length'
  }
  return { metric, fallback }
}

function scan(tree) {
  const calls = []
  const bindings = new Map()
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'reduce') {
      calls.push(node)
    }
    if (node.name && ts.isIdentifier(node.name) && !ts.isPropertyAccessExpression(node)
      && ['Array', 'Object', 'SeoRunStatuses', 'AiReferralTrafficClasses'].includes(node.name.text)) {
      const key = node.name.text
      bindings.set(key, [...(bindings.get(key) ?? []), node])
    }
    node.forEachChild(visit)
  }
  visit(tree)
  return { calls, bindings }
}

export function sumSites() {
  const sites = []
  const files = Array.from(Map.groupBy(registry, r => r.file), ([file, rules]) => ({ file, rules }))
  for (const { tree, rule: { file, rules } } of proofSources(files)) {
    const { calls, bindings } = scan(tree)
    const owners = Map.groupBy(rules, r => r.owner)
    const matches = new Map()
    for (const call of calls) {
      const owner = ownerOf(call)
      if (!owners.has(owner)) continue
      const target = destination(call)
      const key = owner + '#' + target
      if (!owners.get(owner).some(r => Object.hasOwn(r.outputs, target))) continue
      assert.ok(!matches.has(key), 'Ambiguous sum in ' + file + '#' + key)
      matches.set(key, call)
    }
    for (const { owner, population, outputs } of rules) {
      for (const [target, expected] of Object.entries(outputs)) {
        const key = owner + '#' + target
        const call = matches.get(key)
        const label = file + '#' + key
        assert.ok(call, 'Missing sum ' + label)
        matches.delete(key)
        try {
          assert.equal(receiver(call.expression.expression, bindings), population)
          const { metric, fallback } = projection(call)
          assert.equal(metric + (fallback === null ? '' : '??' + fallback), expected)
          const start = call.arguments[0].getStart(tree)
          sites.push({ file, start, owner, target, population, metric, fallback })
        } catch (cause) {
          throw new Error('Cannot verify sum ' + label, { cause })
        }
      }
    }
  }
  return sites
}
