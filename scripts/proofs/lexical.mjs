// Lower pure inline Array sort callbacks to the signed rank tuples of
// lexical.dfy. Only the order laws follow. Field choice, intended direction,
// tie breakers and the caller's data population need separate contracts.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'

// Bind by file and outermost named declaration. A number requires *every*
// inline arrow comparator in that owner to lower. In a mixed owner, true
// selects a comparator and false leaves one for a different model. Keep
// sibling counts exact so inserting an earlier callback cannot shift a claim.
const registry = Object.entries({
  'apps/mcp-gateway/src/proxy.ts': { acquire: 1 },
  'apps/web/src/build-dashboard.ts': { projectRunItems: 1, buildDashboard: 1 },
  'apps/web/src/components/project/CitationTimeline.tsx': { mergeProviderHistories: 1 },
  'apps/web/src/components/project/CompetitorLandscape.tsx': { MostMentionedCompetitors: 1 },
  'apps/web/src/components/project/ConversionIntegrityWorkspace.tsx': { ConversionIntegrityWorkspace: 1 },
  'apps/web/src/components/project/DiscoverySection.tsx': { contextKey: 1 },
  'apps/web/src/components/project/JourneysSection.tsx': { VisitorSummary: 1 },
  'apps/web/src/components/project/ProjectEngineSettingsSection.tsx': { sameModels: 2 },
  'apps/web/src/lib/seo-trend-series.ts': { dailyReadings: 1, seoTrendSeries: 1 },
  'apps/web/src/components/project/TechnicalAeoSection.tsx': { TechnicalAeoSection: 1 },
  'apps/web/src/components/project/VisibilityScopePicker.tsx': { VisibilityScopePicker: [false, true] },
  'apps/web/src/components/project/VisibilityTrendSection.tsx': {
    groupVisibilityQueryRows: 1,
    WhatChanged: [false, true, false],
    EmbeddedVisibilityTrendSection: 1,
  },
  'apps/web/src/components/project/advanced-measurement/setup-model.ts': { coverageLabels: 1 },
  'apps/web/src/components/shared/OpenRouterModelPicker.tsx': { OpenRouterModelPicker: 1 },
  'apps/web/src/lib/highlight.ts': { highlightTermsInText: 1 },
  'apps/web/src/lib/visibility-checks.ts': { visibilityChecks: 1 },
  'apps/web/src/lib/visibility-trend-helpers.ts': {
    groupModelAttributionEvents: 2,
    partitionModelAttributionEvents: 1,
    truncatedProviderCounts: 1,
    substitutedModels: 1,
    trackedMembership: 1,
  },
  'apps/web/src/pages/MeasurementPropertyPage.tsx': { MeasurementPropertyPage: 1 },
  'apps/web/src/pages/ProjectPage.tsx': { ProjectPageContent: 1 },
  'apps/web/src/pages/SetupPage.tsx': { ReadySetupPage: 1 },
  'apps/web/src/pages/TrafficSourceDetailPage.tsx': { TrafficSourceDetail: 2 },
  'apps/web/src/queries/competitor-landscape-refresh.ts': { competitorEvidenceRevision: 1 },
  'apps/web/src/queries/use-dashboard-overview.ts': { useDashboardOverview: 1 },
  'packages/api-routes/src/ads-activation.ts': {
    recoverAndPreflight: 1,
    validateActiveDescendants: 1,
    executeClaimedActivation: 1,
  },
  'packages/api-routes/src/advanced-signal-changes.ts': { advancedSignalTransitions: 1 },
  'packages/api-routes/src/agent-journeys.ts': { sequences: 1 },
  'packages/api-routes/src/ai-referral-arrivals.ts': { mergeAiReferralArrivals: 1 },
  'packages/api-routes/src/analytics-model-attribution.ts': { logicalSweeps: 1, buildModelAttribution: 1 },
  'packages/api-routes/src/analytics.ts': {
    analyticsRoutes: 7,
    computeQueryChanges: 1,
    buildRankedList: 3,
    buildCategoryCounts: 2,
  },
  'packages/api-routes/src/answer-identity.ts': { answerIdentityFrom: 2 },
  'packages/api-routes/src/answer-mentions.ts': { result: 2, readMentions: 1 },
  'packages/api-routes/src/bing-data.ts': { statsRows: 1, bingDataRoutes: [false, false, true, true, true, true, true] },
  'packages/api-routes/src/chatgpt-accounts.ts': { settle: 1 },
  'packages/api-routes/src/competitor-writes.ts': { duplicateCompetitorRowsError: 1 },
  'packages/api-routes/src/composites.ts': {
    summarizeFromSnapshots: 1,
    buildSuggestedQueriesFromGsc: 1,
    buildAttentionItems: 1,
  },
  'packages/api-routes/src/discovery/orchestrate.ts': { buildCompetitorMap: 1 },
  'packages/api-routes/src/discovery/routes.ts': { groupCompetitorMap: 1, planCompetitorPromotion: 1 },
  'packages/api-routes/src/ga-ai-referral-aggregation.ts': { buildAiReferralDailySeries: 3 },
  'packages/api-routes/src/ga-referral-groups.ts': { groupSocialPlatforms: 1, groupAiEngines: [false, true] },
  'packages/api-routes/src/ga.ts': { aiReferralMonthlySeries: 1, keepWinningDimensionRows: 1 },
  'packages/api-routes/src/google-marketing.ts': { googleAdsCampaignPerformance: 1 },
  'packages/api-routes/src/google.ts': { googleRoutes: [true, true, false] },
  'packages/api-routes/src/gsc-report.ts': { readGscReport: 1 },
  'packages/api-routes/src/gsc-totals.ts': { mergeGscDailyTotalsWithFallback: 1 },
  'packages/api-routes/src/journeys.ts': { median: 1, journeyRoutes: 1 },
  'packages/api-routes/src/market-competitor-names.ts': { readMarketCompetitorNames: 1 },
  'packages/api-routes/src/measurement-discovery-v2.ts': { proposeMeasurementDiscoveryBindings: 1, canonicalJson: 1 },
  'packages/api-routes/src/measurement-discovery.ts': {
    sitemapFolders: 1,
    classifyMeasurementSitemapUrls: [true, true, true, true, true, false],
  },
  'packages/api-routes/src/measurement-draft-actions.ts': { normalizedModels: 1 },
  'packages/api-routes/src/measurement-draft-compile.ts': { compileMeasurementDraft: 1 },
  'packages/api-routes/src/measurement-draft-repo.ts': { canonicalJsonValue: 1 },
  'packages/api-routes/src/measurement-group-import.ts': {
    canonicalJsonValue: 1,
    groupIdentities: 1,
    groupChangesFromRows: 1,
    resolveRows: 1,
    checksumIdentities: [true, false],
    resolveGroupMembershipPreview: 1,
  },
  'packages/api-routes/src/measurement-portfolio-reads.ts': { domainRows: 1, recommendationRows: 1, tieNamedInstead: 1 },
  'packages/api-routes/src/measurement-question-reads.ts': { questionRows: 1 },
  'packages/api-routes/src/measurement-report-adapter.ts': { manifestFromNodes: 1, attributeSnapshotSlice: 1 },
  'packages/api-routes/src/measurement-report.ts': {
    classifySourceAttribution: 1,
    prepareReport: 4,
    slotsForEdges: 1,
    buildSovForSlots: 1,
    indexedSlotsForEdges: 1,
    buildMeasurementReport: 2,
  },
  'packages/api-routes/src/mention-share-inputs.ts': { observedCompetitorNames: 1, shareOfVoiceFromLandscape: 1 },
  'packages/api-routes/src/overview-what-changed.ts': { keyedLabels: 1 },
  'packages/api-routes/src/plan-competitors.ts': { toList: 1, readScope: 2 },
  'packages/api-routes/src/project-setup.ts': { failedEnginesOf: 1 },
  'packages/api-routes/src/provider-settings-usage.ts': { providerConnectionSettings: 2 },
  'packages/api-routes/src/query-topics.ts': { readTopicRows: 1, readTrackedQueries: 1 },
  'packages/api-routes/src/query-tracking.ts': {
    simpleDispatchEngines: 1,
    workspaceFingerprint: 1,
    simpleExecutionSignature: 1,
    trackedRows: 3,
    changeRows: 1,
    mutationPreviewToken: 1,
  },
  'packages/api-routes/src/run-queue.ts': { materializeV2ExecutionNodes: 1, providerAccountFailures: 1 },
  'packages/api-routes/src/sentiment-service.ts': { aggregate: 1, evidence: 1, newlyUnfavorable: [true, false] },
  'packages/api-routes/src/sentiment-source.ts': { selectSentimentSources: 1 },
  'packages/api-routes/src/seo-trends.ts': { rankedKeywords: 1, trendSeries: 1 },
  'packages/api-routes/src/seo.ts': { marketRankingPlan: 1 },
  'packages/api-routes/src/sitemap-coverage.ts': { missingFor: 1 },
  'packages/api-routes/src/snapshot-evidence-fingerprint.ts': { snapshotEvidenceFingerprint: 1 },
  'packages/api-routes/src/technical-aeo.ts': { technicalAeoRoutes: 5 },
  'packages/api-routes/src/traffic-analytics.ts': { readTrafficActivity: 2 },
  'packages/api-routes/src/traffic-unrecognized-agents.ts': { trafficUnrecognizedAgentsRoutes: 1 },
  'packages/api-routes/src/traffic.ts': { buildVerificationProvenance: 1 },
  'packages/api-routes/src/visibility-compare.ts': { countPeriod: 1, computeVisibilityCompare: 6 },
  'packages/api-routes/src/visibility-report-reader.ts': {
    evidenceRows: 1,
    observedCompetitorRows: 1,
    breakdown: 2,
    filterOptions: 1,
    buildVisibilityReport: 1,
  },
  'packages/api-routes/src/visibility-report.ts': { comparableChainHeads: 1 },
  'packages/api-routes/src/visibility-stats.ts': { providerEntries: 1, computeVisibilityStats: 1 },
  'packages/api-routes/src/web-analytics.ts': { webAnalyticsRoutes: [false, false, true, true, true, true] },
  'packages/api-routes/src/webflow-draft-rich-text.ts': { comparable: 1 },
  'packages/api-routes/src/webflow-read-service.ts': { sortRows: 1 },
  'packages/api-routes/src/webflow-seo-extract.ts': { factHashes: 1 },
  'packages/api-routes/src/webflow-seo-secondary-signals.ts': { readWebflowTrafficSignals: 1 },
  'packages/canonry/src/agent/mcp-to-agent-tool.ts': { boundedProjection: 1 },
  'packages/canonry/src/agent/skill-tools.ts': { scanSkillDocs: 1 },
  'packages/canonry/src/bing-sync.ts': { executeBingSync: 1 },
  'packages/canonry/src/cli-dispatch.ts': { findCommandSpec: 1 },
  'packages/canonry/src/commands/analytics.ts': { printMetrics: 2 },
  'packages/canonry/src/commands/competitor.ts': { competitorAliases: 1 },
  'packages/canonry/src/commands/discover.ts': { printSessionDetail: 1 },
  'packages/canonry/src/commands/ga.ts': { printSocialPlatformRanking: 1 },
  'packages/canonry/src/commands/gbp.ts': { gbpMetrics: 1 },
  'packages/canonry/src/commands/google.ts': { googleCoverageHistory: 1 },
  'packages/canonry/src/commands/journeys.ts': { journeysSummary: 1 },
  'packages/canonry/src/commands/project.ts': { showProject: 1 },
  'packages/canonry/src/commands/run.ts': { admissionDecisionKey: 1, missingSummary: 1 },
  'packages/canonry/src/commands/snapshot.ts': { formatSnapshotMarkdown: 1 },
  'packages/canonry/src/demo/aero-preview.ts': { summitStatus: 1, harborStatus: 1 },
  'packages/canonry/src/demo/gsc-report.ts': { demoGscReport: [false, true] },
  'packages/canonry/src/demo/seed-site-crawl.ts': { buildDemoSiteCrawl: 2 },
  'packages/canonry/src/google-marketing-runtime.ts': { defaultMetricsQuery: 1, listGoogleAdsCustomers: 1 },
  'packages/canonry/src/notifier.ts': { onHealthChecked: [false, true, true], dispatchQueuedReviewAlerts: 1 },
  'packages/canonry/src/run-telemetry.ts': { runUsageProps: 2, providerLatencyProps: 1 },
  'packages/canonry/src/site-audit-factors.ts': { computeFactorAverages: 1 },
  'packages/canonry/src/site-audit-no-score.ts': { describeUnscoredSiteAudit: 1 },
  'packages/canonry/src/site-crawl-graph-layout.ts': {
    seedSiteCrawlGraphNodes: 1,
    siteCrawlGraphComponents: 1,
    packSiteCrawlGraphComponents: 1,
  },
  'packages/canonry/src/site-health-alerts.ts': { newSiteHealthIssues: 1 },
  'packages/canonry/src/snapshot-pdf.ts': { renderAudit: 1 },
  'packages/canonry/src/snapshot-service.ts': { buildSnapshotSummary: 1, buildFallbackRecommendedActions: 1 },
  'packages/canonry/src/traffic-reclassify.ts': { reassessAgentRequests: 1 },
  'packages/canonry/src/unrecognized-agent-alerts.ts': { undecidedUnrecognizedAgents: 1 },
  'packages/contracts/src/backlinks.ts': { computeBacklinkSummaryMetrics: 1 },
  'packages/contracts/src/competitor-aliases.ts': { planCompetitorAutoAliases: 3 },
  'packages/contracts/src/competitor-auto-aliases.ts': { wordsCoverLabel: 1, createAutoAliasAccumulator: 1 },
  'packages/contracts/src/discovery.ts': { gateHarvestedSearchQueries: 1 },
  'packages/contracts/src/google-ads.ts': { sortedUnique: 1, deriveGoogleAdsEffectiveGoalGraph: [true, false, false, true] },
  'packages/contracts/src/log-redaction.ts': { redactKnownSecrets: 1 },
  'packages/contracts/src/measurement-plan-v2.ts': {
    canonicalJsonValue: 1,
    canonicalMeasurementPlanV2: [true, false, true, true, true, true, true, true, true, false],
  },
  'packages/contracts/src/measurement-plan.ts': {
    canonicalMetadata: 1,
    canonicalJsonValue: 1,
    compileMeasurementPlan: [true, true, false, true, true],
  },
  'packages/contracts/src/measurement-rebind.ts': { measurementRebindFinder: 1 },
  'packages/contracts/src/model-pointers.ts': { evaluateModelPointerExposure: 1, buildModelChangeNotice: 1 },
  'packages/contracts/src/rounding.ts': { roundPreservingTotal: 1 },
  'packages/contracts/src/seo-market-rankings.ts': { marketRankingRow: 1, groupMarketRankings: 1 },
  'packages/contracts/src/simple-measurement-definition.ts': { canonicalSimpleMeasurementDefinitionJson: 3 },
  'packages/contracts/src/stacked-series.ts': { buildStackedDailySeries: [false, true] },
  'packages/contracts/src/statistics.ts': { median: 1 },
  'packages/contracts/src/technical-aeo.ts': { classifyTemplateLinks: 1 },
  'packages/contracts/src/url-normalize.ts': { normalizeUrlPath: 1 },
  'packages/integration-commoncrawl/src/cache.ts': { listCachedReleases: 1 },
  'packages/integration-dataforseo/src/normalize.ts': { marketRankings: 1 },
  'packages/integration-google-business-profile/src/attributes-client.ts': { hashAttributes: 1 },
  'packages/integration-google-tag-manager/src/dto-adapter.ts': { toGtmGoogleAdsTagAssessmentDto: 1 },
  'packages/integration-google-tag-manager/src/snapshot.ts': { snapshotEntities: 5 },
  'packages/integration-traffic/src/rollup.ts': { busiestUnrecognizedAgents: 2 },
  'packages/integration-traffic/src/scanner-bursts.ts': { mergeRuns: 1 },
  'packages/integration-typesafe/src/evaluation.ts': { bootstrapMacroInterval: 1 },
  'packages/integration-web-analytics/src/core/report.ts': { normalizeWebAnalyticsReport: 2 },
  'packages/intelligence/src/competitor-suggestions.ts': { candidateDto: 1, buildCompetitorSuggestions: 2 },
  'packages/intelligence/src/content-targets.ts': { buildContentTargetRows: 1, pickTopCompetitor: 1 },
  'packages/intelligence/src/mention-share.ts': { toBreakdown: 1, rankMentionShare: 1 },
  'packages/intelligence/src/most-mentioned-competitors.ts': { rankMentionedCompetitors: 1 },
  'packages/intelligence/src/provider-scores.ts': { buildProviderScores: 1 },
  'packages/intelligence/src/provider-trends.ts': { buildProviderTrends: 2 },
  'packages/intelligence/src/run-history.ts': { buildRunHistory: 2 },
  'packages/intelligence/src/suggested-queries.ts': { buildSuggestedQueries: 1 },
  'packages/provider-openai/src/anchored-spans.ts': { extractAnchoredSpans: 1 },
}).map(([file, owners]) => ({ file, owners }))

function owner(node) {
  let key
  for (let parent = node.parent; parent; parent = parent.parent) {
    if ((ts.isFunctionDeclaration(parent) || ts.isMethodDeclaration(parent) || ts.isVariableDeclaration(parent))
        && parent.name && ts.isIdentifier(parent.name)) key = parent.name.text
  }
  return key
}

function scan(tree) {
  const groups = new Map()
  const names = new Map()
  function visit(node) {
    // Reject shadowing anywhere in the module, including destructuring,
    // catch bindings, import aliases and parameters of containing closures.
    if (node.name && ts.isIdentifier(node.name) && !ts.isPropertyAccessExpression(node)) {
      const key = node.name.text
      if (key === 'compareText' || key === 'brandKeyLength' || key === 'Number' || key === 'ROOT_PATH') {
        names.set(key, [...(names.get(key) ?? []), node])
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
        && ['sort', 'toSorted'].includes(node.expression.name.text)
        && node.arguments.length && ts.isArrowFunction(node.arguments[0])) {
      const key = owner(node)
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(node)
    }
    node.forEachChild(visit)
  }
  visit(tree)
  return { groups, names }
}

function importedFrom(names, symbol) {
  const bindings = names.get(symbol)
  assert.equal(bindings?.length, 1, 'Missing or shadowed ' + symbol)
  const [spec] = bindings
  assert.ok(ts.isImportSpecifier(spec) && !spec.propertyName && !spec.isTypeOnly)
  const clause = spec.parent.parent
  assert.ok(ts.isImportClause(clause) && !clause.isTypeOnly)
  return clause.parent.moduleSpecifier.text
}

// order.mjs separately checks the direct implementation and public re-export.
function checkTextImport(file, names) {
  const from = importedFrom(names, 'compareText')
  assert.ok(from === '@canonry/canonry-contracts'
    || (from === './text-order.js' && file.startsWith('packages/contracts/src/') && file.split('/').length === 4))
}

function variables(callback) {
  assert.equal(callback.parameters.length, 2)
  // Destructuring reads through an iterator. For strings it yields a whole
  // code point where indexed access yields one UTF-16 code unit.
  const [left, right] = callback.parameters
  assert.equal(ts.isArrayBindingPattern(left.name), ts.isArrayBindingPattern(right.name),
    'Both operands must use the same binding form')
  const bindings = new Map()
  function bind(id, side, path) {
    assert.ok(ts.isIdentifier(id) && !bindings.has(id.text))
    bindings.set(id.text, { side, path })
  }
  callback.parameters.forEach((param, side) => {
    assert.ok(!param.initializer && !param.dotDotDotToken && !param.questionToken)
    if (ts.isArrayBindingPattern(param.name)) {
      param.name.elements.forEach((item, index) => {
        assert.ok(ts.isBindingElement(item) && !item.dotDotDotToken && !item.initializer && !item.propertyName)
        bind(item.name, side, [String(index)])
      })
    } else bind(param.name, side, [])
  })
  return bindings
}

// The demo ranks the root first with a projected equality. Number(boolean)
// gives a finite rank in {0,1} and both operands must test the same constant.
function rootRank(node, names) {
  assert.ok(ts.isIdentifier(node.expression) && node.expression.text === 'Number' && !names.has('Number'))
  assert.ok(!node.questionDotToken && node.arguments.length === 1)
  const [test] = node.arguments
  assert.ok(ts.isBinaryExpression(test) && test.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken)
  assert.ok(ts.isIdentifier(test.right) && test.right.text === 'ROOT_PATH')
  const bindings = names.get('ROOT_PATH')
  assert.equal(bindings?.length, 1)
  const [decl] = bindings
  assert.ok(ts.isVariableDeclaration(decl) && (decl.parent.flags & ts.NodeFlags.Const)
    && ts.isSourceFile(decl.parent.parent.parent) && decl.initializer && ts.isStringLiteral(decl.initializer))
  return { input: test.left, equals: decl.initializer.text }
}

// Treat records and tuples as stable ordinary data with the declared field
// types. TypeScript non-null assertions have no runtime effect. A supported
// default belongs to the projection and must agree on both sides.
function projection(node, bindings, kind, names, file) {
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) {
    return projection(node.expression, bindings, kind, names, file)
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
    const fallback = node.right
    if (kind === 'number') assert.ok(ts.isNumericLiteral(fallback) && Number.isFinite(Number(fallback.text)))
    else assert.ok(ts.isStringLiteral(fallback))
    return { ...field(node.left, bindings), fallback: kind === 'number' ? Number(fallback.text) : fallback.text }
  }
  if (kind === 'number' && ts.isCallExpression(node)) {
    if (ts.isIdentifier(node.expression) && node.expression.text === 'brandKeyLength') {
      assert.equal(file, 'packages/contracts/src/competitor-auto-aliases.ts')
      assert.equal(importedFrom(names, 'brandKeyLength'), './brand-matching.js')
      assert.ok(!node.questionDotToken && node.arguments.length === 1)
      return { ...field(node.arguments[0], bindings), measure: 'codePoints' }
    }
    const { input, equals } = rootRank(node, names)
    return { ...field(input, bindings), equals }
  }
  return field(node, bindings)
}

function field(node, bindings) {
  if (ts.isIdentifier(node)) {
    assert.ok(bindings.has(node.text), 'Expected a comparator parameter')
    return bindings.get(node.text)
  }
  assert.ok(!node.questionDotToken)
  let key
  if (ts.isPropertyAccessExpression(node)) {
    assert.ok(ts.isIdentifier(node.name))
    key = node.name.text
  } else {
    assert.ok(ts.isElementAccessExpression(node) && ts.isNumericLiteral(node.argumentExpression))
    const index = Number(node.argumentExpression.text)
    assert.ok(Number.isSafeInteger(index))
    key = String(index)
  }
  const { side, path } = field(node.expression, bindings)
  return { side, path: [...path, key] }
}

// Binary64 subtraction preserves order for finite operands (order.mjs).
// localeCompare supplies a fixed total preorder, so distinct spellings may
// tie. compareText uses UTF-16 order. Only signs matter, including both
// signed zeros as ties. JS || then selects the first nonzero comparison.
function lower(call, file, names) {
  assert.ok(!call.questionDotToken && !call.expression.questionDotToken && call.arguments.length === 1)
  const [callback] = call.arguments
  assert.ok(!callback.modifiers?.length)
  const bindings = variables(callback)
  const keys = []
  function pair(kind, left, right) {
    const { side: a, ...x } = projection(left, bindings, kind, names, file)
    const { side: b, ...y } = projection(right, bindings, kind, names, file)
    assert.notEqual(a, b, 'Expected opposite operands')
    assert.deepEqual(x, y, 'Both operands must project the same key')
    keys.push({ kind, ...x, direction: a === 0 ? 1 : -1 })
  }
  function visit(node) {
    if (ts.isParenthesizedExpression(node)) return visit(node.expression)
    if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
        visit(node.left)
        visit(node.right)
        return
      }
      assert.equal(node.operatorToken.kind, ts.SyntaxKind.MinusToken)
      return pair('number', node.left, node.right)
    }
    assert.ok(ts.isCallExpression(node) && !node.questionDotToken)
    const target = node.expression
    if (ts.isIdentifier(target)) {
      assert.ok(target.text === 'compareText' && node.arguments.length === 2)
      checkTextImport(file, names)
      return pair('text', node.arguments[0], node.arguments[1])
    }
    assert.ok(ts.isPropertyAccessExpression(target) && !target.questionDotToken
      && target.name.text === 'localeCompare' && node.arguments.length === 1)
    pair('locale', target.expression, node.arguments[0])
  }
  visit(callback.body)
  return keys
}

export function lexicalSites() {
  const sites = []
  for (const { rule: { file, owners }, tree } of proofSources(registry)) {
    const { groups, names } = scan(tree)
    for (const [key, expected] of Object.entries(owners)) {
      const calls = groups.get(key) ?? []
      const selected = typeof expected === 'number' ? Array(expected).fill(true) : expected
      const label = file + '#' + key
      assert.equal(calls.length, selected.length, label + ' inline comparator count')
      assert.ok(selected.includes(true) && selected.every(value => typeof value === 'boolean'), label)
      calls.forEach((call, index) => {
        if (!selected[index]) return
        const start = call.arguments[0].getStart(tree)
        try {
          const keys = lower(call, file, names)
          sites.push({ file, start, keys })
        } catch (cause) {
          const line = tree.getLineAndCharacterOfPosition(start).line + 1
          throw new Error(label + ' unsupported comparator at line ' + line, { cause })
        }
      })
    }
  }
  return sites
}
