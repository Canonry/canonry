// Zod 4 enum/literal parsers test membership in _zod.values. Project only
// the string field, never the surrounding object's refinements, optionality
// or transport. Reject transformations and checks we cannot represent.
import assert from 'node:assert/strict'
import * as c from '../../packages/contracts/src/index.ts'

function values(field) {
  let schema = field
  while (['default', 'optional', 'nullable'].includes(schema.type)) {
    assert.ok(!schema.def.checks?.length)
    schema = schema.unwrap()
  }
  assert.ok(['enum', 'literal'].includes(schema.type), 'Unsupported vocabulary ' + schema.type)
  assert.ok(!schema.def.checks?.length)
  const result = [...schema._zod.values]
  assert.ok(result.length)
  for (const value of result) {
    assert.match(value, /^[\w.+:/-]+$/)
    assert.equal(field.parse(value), value)
  }
  return result
}

// Check exported lookup keys as well as values: a transposition preserves
// the set of accepted spellings but changes what callers write.
function vocabulary(schema, constants, ...fields) {
  const words = values(schema)
  assert.deepEqual(constants, Object.fromEntries(words.map(word => [word, word])))
  for (const field of fields) assert.deepEqual(new Set(values(field)), new Set(words))
  return words
}

function tags(union, key) {
  assert.equal(union.type, 'union')
  assert.equal(union.def.discriminator, key)
  return union.options.flatMap(branch => {
    const tag = branch.shape[key]
    assert.equal(tag.type, 'literal')
    return values(tag)
  })
}

// Each side is a disjoint union. Equality also excludes arbitrary strings
// outside the declared vocabulary. Overlap is an extraction error even if
// removing the duplicate would give the same set.
function member(name, parts) {
  const words = parts.flatMap(part => Array.isArray(part) ? part : values(part))
  assert.ok(words.length, name)
  assert.equal(new Set(words).size, words.length, 'Overlapping alternatives in ' + name)
  const terms = words.map(word => {
    assert.match(word, /^[\w.+:/-]+$/)
    return '(= token "' + word + '")'
  })
  return terms.length === 1 ? terms[0] : '(or ' + terms.join(' ') + ')'
}

export function domainClaims() {
  const claims = []
  function partition(name, whole, ...parts) {
    claims.push({ name: 'domains.' + name, variables: { token: 'String' },
      actual: member(name, [whole]), expected: member(name, parts) })
  }

  // Bundle, workspace and health timers do not create runs of their
  // own kind. Conversely on-demand runs must stay out of timer inputs.
  const run = c.runDtoSchema.shape
  const filter = c.runListFilterQuerySchema.shape
  const kinds = vocabulary(c.runKindSchema, c.RunKinds, run.kind, filter.kind, filter.excludeKind)
  const timers = vocabulary(c.schedulableRunKindSchema, c.SchedulableRunKinds,
    c.scheduleUpsertRequestSchema.shape.kind, c.scheduleDtoSchema.shape.kind)
  const recurring = [...c.refreshKinds, 'answer-visibility', 'site-audit', 'traffic-sync', 'seo-sync']
  partition('scheduled jobs', timers, recurring, ['data-refresh', 'backlinks-sync', 'doctor'])
  partition('recorded jobs', kinds, recurring,
    ['inspect-sitemap', 'bing-inspect', 'backlink-extract', 'aeo-discover-seed', 'aeo-discover-probe', 'social-monitor'])
  const launch = c.runTriggerRequestSchema.shape
  partition('operator run kind', launch.kind, ['answer-visibility'])
  partition('operator triggers', launch.trigger, ['manual', 'probe'])
  partition('internal triggers', vocabulary(c.runTriggerSchema, c.RunTriggers, run.trigger),
    launch.trigger, ['scheduled', 'config-apply', 'backfill'])
  assert.equal(run.trigger.parse(undefined), 'manual')
  partition('sparse dispatch map', launch.dispatchMode, c.runDispatchModesSchema.valueType, ['sync'])
  partition('batch pricing', c.pricingTierSchema, c.runDispatchModesSchema.valueType, ['standard'])

  const statuses = vocabulary(c.runStatusSchema, c.RunStatuses, run.status, filter.status)
  partition('setup before first run', c.setupTrackStateSchema, statuses, ['not_started'])
  partition('fill cannot cancel', statuses, c.runFillStatusSchema, ['cancelled'])
  partition('SEO recovery', c.seoRunSchema.shape.status, statuses, ['reconciliation-required'])
  partition('terminal searches', statuses, c.seoMarketRankingSearchStatusSchema, ['queued', 'running'])
  partition('audit phases', c.siteAuditRunPhaseSchema, c.seoMarketRankingSearchStatusSchema,
    ['queued', 'discovering', 'checking', 'arranging-map'])
  partition('partial research is run level', c.researchRunStatusSchema, c.researchQueryStatusSchema, ['partial'])

  // A query has a class. Only selectors can request all classes. Legacy
  // unknown, pooled estimates and unclassified drafts are separate domains.
  const classes = vocabulary(c.queryClassSchema, c.QueryClasses,
    c.measurementV2AssignmentSchema.shape.queryClass, c.queryTrackingAdditionSchema.shape.queryClass,
    c.seoMarketRankingRowSchema.shape.queryClass, c.sentimentSelectionSchema.shape.queryClass,
    c.sentimentResolvedSelectionSchema.shape.queryClass)
  const report = c.visibilityReportRequestSchema.shape
  const selection = c.visibilityReportSelectionSchema.shape
  partition('query filters', c.queryClassFilterSchema, classes, ['all'])
  partition('landscape filters', c.competitorLandscapeQuerySchema.shape.queryClass, classes, ['all'])
  partition('draft assignments', c.measurementDraftAssignmentSchema.shape.queryClass, classes, ['unclassified'])
  partition('report population', c.visibilityReportPopulationSchema.shape.queryClass, classes, ['unknown'])
  partition('report filters', report.queryClass, c.visibilityReportPopulationClassSchema, ['all'])
  partition('reported selection', selection.queryClass, c.queryClassFilterSchema, ['unknown'])
  partition('topic statistics', c.visibilityStatsByTopicSchema.shape.queryClass, classes, ['pooled'])
  partition('comparison classes', c.visibilityCompareMetricSchema.shape.queryClass, c.queryClassFilterSchema, ['pooled'])
  for (const field of [report, c.measurementPortfolioSummaryQuerySchema.shape, c.measurementChangesQuerySchema.shape]) {
    assert.equal(field.queryClass.parse(undefined), 'non-brand')
  }
  assert.equal(c.sentimentSelectionSchema.shape.queryClass.parse(undefined), 'branded')

  const modes = vocabulary(c.trafficPagesScopeModeSchema, c.TrafficPagesScopeModes,
    c.trafficPagesResponseSchema.shape.scope.shape.mode, c.queryTrackingWorkspaceResponseSchema.shape.mode,
    c.sentimentResolvedSelectionSchema.shape.mode, selection.mode)
  partition('report mode inference', report.mode, modes, ['auto'])
  partition('sentiment mode inference', c.sentimentSelectionSchema.shape.mode, modes, ['auto'])
  const scopes = vocabulary(c.seoScopeKindSchema, c.SeoScopeKinds, c.seoProfileInputSchema.shape.scope.shape.kind,
    c.sentimentSelectionSchema.shape.scope, report.scope, selection.scope.shape.kind)
  const retirableScopes = c.visibilityReportScopeErrorDetailsSchema.shape.kind
  partition('project cannot retire', scopes, retirableScopes, ['project'])
  partition('portfolio scopes', c.measurementOverviewResponseSchema.shape.scope.shape.kind, retirableScopes, ['all'])
  partition('market overview', c.measurementOverviewQuerySchema.shape.scope,
    c.measurementChangesQuerySchema.shape.scope, ['market'])
  partition('tracking provenance', c.measurementV2QueryProvenanceSchema.shape.source,
    tags(c.queryTrackingAdditionSchema.shape.input, 'source'), ['query-set'])
  partition('stored URL matchers', tags(c.measurementV2UrlMatcherSchema, 'kind'),
    tags(c.measurementTargetUrlMatcherSchema, 'kind'))

  // A steady state and a cross-run change are disjoint. Only source
  // measurements can lack instrumentation.
  const changes = ['new', 'emerging', 'lost']
  partition('citation transitions', c.computedTransitionSchema, c.citationStateSchema, changes)
  partition('mention transitions', c.mentionTransitionSchema, c.mentionStateSchema, changes)
  partition('uninspected targets', c.projectSearchTargetCitationStateSchema, c.citationStateSchema, ['unchecked'])
  partition('source evidence', c.answerSourceSchema.shape.relationship,
    c.CITATION_ELIGIBLE_RELATIONSHIPS, ['search-result', 'page-read'])
  partition('citation attribution', c.citationBasisSchema, c.CITATION_ELIGIBLE_RELATIONSHIPS, ['none', 'mixed'])
  const rates = ['mention-rate', 'cited-rate']
  partition('comparison metric keys', c.visibilityCompareMetricSchema.shape.key,
    ['mention-share-of-voice', 'cited-share-of-voice'], rates,
    rates.flatMap(rate => classes.map(group => rate + '-' + group)))
  partition('landscape includes subject', c.competitorLandscapeSurfaceClassSchema, c.discoveryCompetitorTypeSchema, ['own'])
  partition('landscape includes unclassified', c.competitorLandscapeSurfaceClassSchema, c.surfaceClassSchema, ['unknown'])

  // Only Common Crawl still ingests. A retired source must remain readable
  // through every historical projection.
  const origins = vocabulary(c.backlinkSourceSchema, c.BacklinkSources, c.backlinkDomainDtoSchema.shape.source,
    c.backlinkSummaryDtoSchema.shape.source, c.backlinkListResponseSchema.shape.source,
    c.backlinkHistoryEntrySchema.shape.source, c.backlinkSourcesResponseSchema.shape.sources.element.shape.source)
  partition('backlink sources', origins, ['commoncrawl'], ['bing-webmaster'])
  partition('sitemap origins', c.sitemapSourceSchema, c.sitemapEngineSchema, ['site'])
  const monitors = vocabulary(c.socialMonitorPlatformSchema, c.SocialMonitorPlatforms,
    c.socialMentionResultSchema.shape.platform, c.socialMonitorPlatformListSchema.element,
    c.socialMonitorProjectConfigSchema.keyType)
  claims.push({ name: 'domains.monitored referral IDs', variables: { token: 'String' },
    actual: '(=> ' + member('monitor', [monitors]) + ' ' + member('referral', [c.socialPlatformSchema]) + ')',
    expected: 'true' })
  const journeys = c.agentJourneyEventSchema.shape.trust
  partition('journeys exclude suspected fakes', c.agentTrustSchema, journeys, ['likely_fake'])
  partition('journey filters', c.agentTrustSchema, c.agentJourneysQuerySchema.shape.trust, ['likely_fake'])
  partition('market ranking filters', c.seoMarketRankingFilterSchema, c.seoMarketRankingOutcomeSchema,
    ['needs-work', 'lower', 'rival-ahead'])
  partition('keyword gap results', c.seoKeywordGapKindSchema, c.seoKeywordGapModeSchema, ['outranked'])

  const live = vocabulary(c.adsLiveEntityTypeSchema, c.AdsLiveEntityTypes, c.adsActivationEntityTypeSchema)
  partition('ad files cannot activate', c.adsEntityTypeSchema, live, ['file'])
  partition('ad insights', live, c.adsInsightLevelSchema, ['ad'])
  partition('ad operations', c.adsOperationDtoSchema.shape.kind, ['image_upload', 'campaign_tree_activate'],
    live.flatMap(entity => ['create', 'update', 'pause', 'archive'].map(action => entity + '_' + action)))
  const pending = c.adsUnresolvedOperationListQuerySchema.shape.state
  partition('ad reconciliation', c.adsOperationDtoSchema.shape.state, pending.out.element, ['succeeded', 'failed'])
  partition('default unresolved states', pending.parse(undefined), c.adsUnresolvedOperationStateSchema)
  partition('GTM snapshot types', c.gtmSnapshotKindSchema, c.gtmGraphSourceSchema, ['accounts', 'container'])
  const mapping = c.gtmGoogleAdsTagAssessmentDtoSchema.shape
  partition('transaction IDs cannot be constants', c.gtmGoogleAdsTagMappingSourceSchema,
    tags(mapping.transactionId, 'source'), ['literal'])

  // Every advertised state has exactly one wire variant, including recovery
  // states. For a preprocess pipeline this checks only the output union.
  for (const [name, schema, key, domain] of [
    ['ad grants', c.adsActivateTreeResponseSchema.shape.grant, 'state', c.adsActivationGrantStateSchema],
    ['ad steps', c.adsActivateTreeResponseSchema.shape.steps.element, 'state', c.adsOperationStepStateSchema],
    ['Google Ads connection', c.googleAdsConnectionStatusDtoSchema, 'status', c.googleAdsConnectionStateSchema],
    ['Google Ads snapshot', c.googleAdsRawSnapshotDtoSchema.shape.payload, 'kind', c.googleAdsSnapshotKindSchema],
    ['GTM connection', c.gtmConnectionStatusDtoSchema, 'status', c.gtmConnectionStateSchema],
    ['GTM snapshot', c.gtmRawSnapshotDtoSchema.shape.payload, 'kind', c.gtmSnapshotKindSchema],
    ['competitor changes', c.competitorChangePreviewRequestSchema, 'change', c.competitorChangeKindSchema],
    ['hosted MCP health', c.hostedMcpHealthSchema, 'status', c.hostedMcpStatusSchema],
    ['membership import', c.measurementDraftGroupMembershipRowSchema, 'status', c.measurementDraftGroupMembershipRowStatusSchema],
    ['property queries', c.measurementPropertyQuestionRowSchema, 'status', c.measurementQuestionStatusSchema],
    ['usage edges', c.measurementUsageEdgeSchema, 'kind', c.measurementUsageEdgeTypeSchema],
    ['search hits', c.projectSearchHitSchema, 'kind', c.searchHitKindSchema],
    ['dead link details', c.siteCrawlDeadLinksResponseSchema, 'state', c.siteCrawlDeadLinkStateSchema],
    ['dead link summary', c.siteCrawlSummarySchema.shape.deadLinks, 'state', c.siteCrawlDeadLinkStateSchema],
    ['traffic events', c.trafficEventEntrySchema, 'kind', c.trafficEventKindSchema],
    ['Cloudflare config', c.cloudflareTrafficSourceConfigSchema.out, 'deliveryMode', c.cloudflareTrafficDeliveryModeSchema],
    ['Cloudflare request', c.trafficConnectCloudflareRequestSchema.out, 'deliveryMode', c.cloudflareTrafficDeliveryModeSchema],
    ['Cloudflare response', c.trafficConnectCloudflareResponseSchema, 'deliveryMode', c.cloudflareTrafficDeliveryModeSchema],
  ]) partition(name, tags(schema, key), domain)
  for (const field of ['conversionId', 'conversionLabel', 'value', 'currency']) {
    partition('GTM mapping ' + field, tags(mapping[field], 'source'), c.gtmGoogleAdsTagMappingSourceSchema)
  }
  return claims
}
