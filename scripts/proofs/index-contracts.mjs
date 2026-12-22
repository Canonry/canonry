// The row identity and field carried by each business index. Ordered as
// [owner, destination, population, key, optional map value]. A star retains
// the entire source row. A caret denotes capture from one outer function.
// :size counts distinct keys. :list preserves the order of first appearance.
export const indexes = {
  'apps/mcp-gateway/src/server.ts': [
    ['createGateway', 'registeredTenantIds', 'config.tenants', 'id'],
  ],
  'apps/web/src/App.tsx': [
    ['RunNotificationObserver.useEffect', 'presentRunIds', 'runs', 'id'],
  ],
  'apps/web/src/build-dashboard.ts': [
    ['buildEvidenceFromTimeline', 'providersFromLatestRun', 'allSnapshots', 'provider'],
    ['buildEvidenceFromTimeline', 'historyByQuery', 'timeline', 'query', '*'],
  ],
  'apps/web/src/components/project/ActivityParts.tsx': [
    ['StackedSeriesChart', 'labels', 'series', 'dataKey', 'label'],
  ],
  'apps/web/src/components/project/AiTrafficHistoryPanel.tsx': [
    ['AiTrafficHistoryPanel.useMemo', 'shown', '^monthRows', 'bucket'],
  ],
  'apps/web/src/components/project/BingSection.tsx': [
    ['BingPerformanceCard', 'byDate', 'data.rows', 'date', '*'],
  ],
  'apps/web/src/components/project/DiscoverySection.tsx': [
    ['TrackedQueriesWorkspace', 'topicNames', 'topics', 'id', 'name'],
    ['assignmentScopeLabel', 'targetLabels', 'workspace.targets', 'stableKey', 'label'],
    ['assignmentScopeLabel', 'groupLabels', 'workspace.groups', 'stableKey', 'label'],
    ['assignmentScopeLabel', 'marketLabels', 'workspace.markets', 'stableKey', 'label'],
    ['assignmentScopeLabel', 'allTargetKeys', 'row.assignments', 'targetKey'],
    ['assignmentScopeLabel', 'relevantTargetKeys', 'relevantAssignments', 'targetKey'],
    ['assignmentRelationships', 'targetLabels', 'workspace.targets', 'stableKey', 'label'],
    ['assignmentRelationships', 'groupLabels', 'workspace.groups', 'stableKey', 'label'],
    ['assignmentRelationships', 'marketLabels', 'workspace.markets', 'stableKey', 'label'],
    ['previewWorkloadLine', 'stillTracked', 'preview.tracked', 'queryId'],
    ['PreviewClassifications', 'propertyCount:size', 'row.assignments', 'targetKey'],
  ],
  'apps/web/src/components/project/GbpSection.tsx': [
    ['GbpSection', 'evidenceLocationNames', 'evidenceLocations', 'locationName'],
    ['GbpSection', 'keywordLocationNames', 'trackedLocations', 'locationName'],
    ['GbpLocationEvidenceTable', 'lodgingByLocation', 'lodging', 'locationName', '*'],
    ['GbpLocationEvidenceTable', 'placeByLocation', 'places', 'locationName', '*'],
  ],
  'apps/web/src/components/project/GscLiveReport.tsx': [
    ['PerformanceChart', 'byDate', 'daily', 'date', '*'],
  ],
  'apps/web/src/components/project/ResearchQueriesSection.tsx': [
    ['ResearchQueriesSection.useMemo', 'catalog', 'catalogEntries', 'name', '*'],
  ],
  'apps/web/src/components/project/SiteGraphSigma.tsx': [
    ['SiteGraphSigma.useMemo', 'return', '^nodes', 'nodeKey', '*'],
  ],
  'apps/web/src/components/project/VisibilityScopePicker.tsx': [
    ['VisibilityScopePicker', 'groupById', 'groups', 'id', '*'],
  ],
  'apps/web/src/components/project/advanced-measurement/AdvancedMeasurementSection.tsx': [
    ['AdvancedMeasurementSection.useMemo', 'projectQueryIds', '^queries', 'id'],
    ['AdvancedMeasurementSection.createAndPairQuestions', 'idByText', 'refreshed', 'query', 'id'],
    ['AdvancedMeasurementSection', '.counts.queries:size', 'viewDraft.authoring.assignments', 'queryId'],
  ],
  'apps/web/src/components/project/advanced-measurement/SetupQueriesGroupsReview.tsx': [
    ['propertyNames', 'labels', 'properties', 'id', 'label'],
    ['audienceOptionLabel', 'known', 'properties', 'id'],
    ['AdvancedMeasurementQueriesStep', 'patternExpansions:list', 'patternPairs', 'text'],
  ],
  'apps/web/src/components/project/advanced-measurement/v1-report-adapter.ts': [
    ['adaptVersionOneMeasurementReport', 'targetConfig', 'plan.targets', 'stableKey', '*'],
    ['adaptVersionOneMeasurementReport', 'queryText', 'plan.querySnapshots', 'queryId', 'queryText'],
    ['adaptVersionOneMeasurementReport', 'propertyById', 'properties', 'id', '*'],
    ['adaptVersionOneMeasurementReport', 'groupConfig', 'plan.groups', 'stableKey', '*'],
  ],
  'apps/web/src/components/project/advanced-measurement/v2-overview-adapter.ts': [
    ['adaptV2MeasurementOverview', 'targetByKey', 'plan.targets', 'stableKey', '*'],
    ['adaptV2MeasurementOverview', 'queryById', 'plan.querySnapshots', 'queryId', 'queryText'],
  ],
  'apps/web/src/components/shared/ChartPrimitives.tsx': [
    ['MultiAxisTrendChart', 'axisIds:list', 'series', 'axisId'],
    ['MultiAxisTrendChart', 'formatters', 'series', 'label', 'formatValue'],
  ],
  'apps/web/src/lib/evidence-slot.ts': [
    ['addEvidenceAnswer', 'links', 'sources', 'uri', 'title'],
  ],
  'apps/web/src/lib/stacked-chart-rows.ts': [
    ['buildStackedChartRows', 'baselineByDate', 'baseline', 'date', 'value'],
  ],
  'apps/web/src/lib/visibility-trend-helpers.ts': [
    ['modelChangeRows', 'configuredAt', 'entry.events', 'observedAt'],
  ],
  'apps/web/src/pages/MeasurementPropertyPage.tsx': [
    ['MeasurementPropertyPage.useMemo', 'textById', '^planV2.querySnapshots', 'queryId', 'queryText'],
  ],
  'apps/web/src/queries/use-dashboard-overview.ts': [
    ['useDashboardOverview.useMemo', 'projectsById', '^projects', 'id', '*'],
  ],
  'packages/api-routes/src/ads.ts': [
    ['adsRoutes.get /projects/:name/ads/live-delivery', 'storedAdGroupIds', 'storedAdGroupRows', 'id'],
    ['adsRoutes.get /projects/:name/ads/live-delivery', 'storedCampaignById', 'storedCampaignRows', 'id', '*'],
    ['adsRoutes.get /projects/:name/ads/live-delivery', 'storedAdGroupById', 'storedAdGroupRows', 'id', '*'],
    ['adsRoutes.get /projects/:name/ads/live-delivery', 'storedAdById', 'storedAdRows', 'id', '*'],
  ],
  'packages/api-routes/src/advanced-signal-changes.ts': [
    ['advancedSignalTransitions', 'targets', 'definition.targets', 'id', '*'],
    ['advancedSignalTransitions', 'currentBySlot', 'current.observations', 'slotId', '*'],
    ['advancedSignalTransitions', 'previousBySlot', 'basis.previous.observations', 'slotId', '*'],
    ['advancedSignalTransitions', 'classes', 'edges', 'queryClass'],
  ],
  'packages/api-routes/src/analytics.ts': [
    ['analyticsRoutes.metrics', 'queryCreatedAt', 'projectQueries', 'id', 'createdAt'],
    ['analyticsRoutes.metrics', 'queryTextById', 'projectQueries', 'id', 'query'],
    ['analyticsRoutes.metrics', 'runCreatedAt', 'projectRuns', 'id', 'createdAt'],
    ['analyticsRoutes.metrics', 'providers', 'allSnapshots', 'provider'],
    ['analyticsRoutes.gaps', 'runIdToCreatedAt', 'windowRuns', 'id', 'createdAt'],
    ['computeBuckets', 'queryCount:size', 'usable', 'basketKey'],
    ['computeBuckets', 'revisions', 'inBucket', 'runBasketRevision'],
  ],
  'packages/api-routes/src/bing-data.ts': [
    ['bingDataRoutes.get /projects/:name/bing/traffic', 'byDate', 'rows', 'date', '*'],
  ],
  'packages/api-routes/src/cdp.ts': [
    ['cdpRoutes.get /projects/:name/runs/:runId/browser-diff', 'queryMap', 'queryRows', 'id', 'query'],
  ],
  'packages/api-routes/src/citation-social.ts': [
    ['citationSocialRoutes.get /projects/:name/citations/social', 'trackedKeys', 'trackedCompetitors', 'key'],
  ],
  'packages/api-routes/src/citations.ts': [
    ['computeCitationVisibility', 'queryById', 'qs', 'id', 'query'],
  ],
  'packages/api-routes/src/cited-pages-scan.ts': [
    ['scanCitedPages', 'runCreatedAt', 'scopeRuns', 'id', 'createdAt'],
  ],
  'packages/api-routes/src/competitor-auto-aliases.ts': [
    ['scanCompetitorAutoAliasEvidence', 'marketDomains', 'market', 'domain'],
  ],
  'packages/api-routes/src/competitor-landscape.ts': [
    ['selectLandscapePopulation', 'runById', 'candidateRuns', 'id', '*'],
    ['readCompetitorLandscape', 'countedRunIds', 'snapshots', 'runId'],
    ['scopeForFrozenPlan', 'queryTextByExecution', 'plan.executionNodes', 'stableKey', 'queryText'],
    ['pendingDraftPins', 'activeGroups', 'activePlan.groups', 'stableKey', '*'],
  ],
  'packages/api-routes/src/competitor-suggestions.ts': [
    ['competitorSuggestionRoutes.get /projects/:name/competitor-suggestions', '.marketKeys', 'pins', 'domain', 'markets'],
    ['competitorSuggestionRoutes.get /projects/:name/competitor-suggestions', 'CompetitorSuggestionsResponse.runCount:size', 'answers', 'runId'],
    ['competitorSuggestionRoutes.get /projects/:name/competitor-suggestions', 'CompetitorSuggestionsResponse.runIds:list', 'answers', 'runId'],
  ],
  'packages/api-routes/src/competitor-writes.ts': [
    ['planCompetitorSet', 'storedByDomain', 'stored', 'domain', '*'],
    ['applyCompetitorSetPlan', 'storedByDomain', 'stored', 'domain', '*'],
    ['applyCompetitorSetPlan', 'aliasesByDomain', 'plan.final', 'domain', 'aliases'],
    ['applyCompetitorSetPlan', 'finalByDomain', 'plan.final', 'domain', '*'],
  ],
  'packages/api-routes/src/composites.ts': [
    ['compositeRoutes.overview', 'queryLookup.byId', 'projectQueries', 'id', 'query'],
    ['compositeRoutes.get /projects/:name/search.scanProjectSearchCandidates', 'snapshotsById', 'snapshotRows', 'id', '*'],
    ['compositeRoutes.get /projects/:name/search.scanProjectSearchCandidates', 'reviewsById', 'reviewRows', 'id', '*'],
  ],
  'packages/api-routes/src/content-data.ts': [
    ['loadOrchestratorInput', '.sweepByRun', 'window', 'id', 'createdAt'],
    ['buildCandidateQueries', 'candidateQueryIds', 'opts.candidates', 'id'],
    ['aggregateGscByQuery', 'accurateByQuery', 'queryTotals', 'query', '*'],
  ],
  'packages/api-routes/src/content.ts': [
    ['loadDismissedTargetRefs', 'return', 'rows', 'targetRef'],
  ],
  'packages/api-routes/src/doctor/checks/report-daily-data.ts': [
    ['dailyCoverage', 'byDate', 'stored', 'date', 'count'],
  ],
  'packages/api-routes/src/doctor/checks/report-sweeps.ts': [
    ['inspectSweep', '.queryClasses:list', 'plan.assignments', 'queryClass'],
  ],
  'packages/api-routes/src/doctor/checks/traffic-source.ts': [
    ['sourceConnectedCheck.run', '.details.sourceTypes:list', 'activeSources', 'sourceType'],
    ['workerVersionCheck.run', 'probeById', 'sources', 'id', '*'],
  ],
  'packages/api-routes/src/ga-overview.ts': [
    ['buildGaOverview', 'byDate', 'input.daily', 'date', '*'],
  ],
  'packages/api-routes/src/ga-session-history.ts': [
    ['buildSessionHistory', 'totalsByDate', 'dailyTotals', 'date', 'users'],
  ],
  'packages/api-routes/src/ga-social-platform-performance.ts': [
    ['buildSocialPlatformPerformance', 'labelByKey', 'rows', 'key', 'label'],
  ],
  'packages/api-routes/src/ga.ts': [
    ['aiReferralDailyTrend', 'sessionsByDate', 'days', 'date', 'sessions'],
    ['aiReferralMonthlySeries', 'labels', 'input.byEngine.series', 'key', 'label'],
  ],
  'packages/api-routes/src/google.ts': [
    ['googleRoutes.get /projects/:name/google/gsc/performance/daily', 'propertyDates', 'dailyTotals', 'date'],
    ['googleRoutes.get /projects/:name/google/gsc/performance/daily', 'byDate', 'daily', 'date', '*'],
  ],
  'packages/api-routes/src/gsc-period-comparison.ts': [
    ['computeGscPeriodComparison', 'byDate', 'daily', 'date', '*'],
  ],
  'packages/api-routes/src/history.ts': [
    ['historyRoutes.get /projects/:name/timeline', 'runCreatedAtById', 'projectRuns', 'id', 'createdAt'],
    ['historyRoutes.get /projects/:name/timeline', 'runLocationById', 'projectRuns', 'id', 'location'],
    ['historyRoutes.get /projects/:name/snapshots/diff', 'runsById', 'runRows', 'id', '*'],
  ],
  'packages/api-routes/src/market-competitor-names.ts': [
    ['readMarketCompetitorNames', 'pinnedDomains', 'market', 'domain'],
  ],
  'packages/api-routes/src/measurement-discovery-v2.ts': [
    ['proposeMeasurementDiscoveryBindings', 'present', 'discovered', 'identity'],
    ['measurementDiscoveryV2Routes.post /projects/:name/measurement-plan/draft/actions/import-sitemap', 'taken', 'draft.authoring.targets', 'stableKey'],
    ['measurementDiscoveryV2Routes.post /projects/:name/measurement-plan/draft/actions/apply-sitemap-selection', 'identities', 'parsed.data.selections', 'discoveryIdentity'],
    ['measurementDiscoveryV2Routes.post /projects/:name/measurement-plan/draft/actions/apply-sitemap-selection', 'known', 'targets', 'stableKey'],
  ],
  'packages/api-routes/src/measurement-draft-actions.ts': [
    ['resolveDraftAudience', 'targetsByKey', 'authoring.targets', 'stableKey', '*'],
    ['applyAssignmentsToAuthoring', 'targetByKey', 'authoring.targets', 'stableKey', '*'],
    ['applyPairedAssignments', 'targetByKey', 'authoring.targets', 'stableKey', '*'],
  ],
  'packages/api-routes/src/measurement-draft-compile.ts': [
    ['compileMeasurementDraft', 'locationsByLabel', 'context.locations', 'label', '*'],
    ['compileMeasurementDraft', 'queriesById', 'context.trackedQueries', 'id', 'query'],
    ['compileMeasurementDraft', 'knownKeys', 'targets', 'stableKey'],
    ['compileMeasurementDraft', 'assignedTargetKeys', 'assignments', 'targetKey'],
    ['compileMeasurementDraftAssignmentExecution', 'queryIds', 'context.trackedQueries', 'id'],
    ['keyedDiff', 'beforeByKey', 'before', 'stableKey', '*'],
    ['keyedDiff', 'afterByKey', 'after', 'stableKey', '*'],
    ['diffCompiledPlans', 'afterNodes', 'candidate.executionNodes', 'stableKey'],
  ],
  'packages/api-routes/src/measurement-draft.ts': [
    ['actionContextFor', '.locationsByLabel', 'project.locations', 'label', '*'],
    ['seedAuthoring', 'nodes', 'active.executionNodes', 'stableKey', '*'],
    ['seedAuthoring', 'provenance', 'active.querySnapshots', 'queryId', 'provenance'],
    ['assertPinLocationsPreserved', 'currentByLabel', 'project.locations', 'label', '*'],
    ['nextCompetitorStableKey', 'used', 'group.competitors', 'stableKey'],
    ['assignmentExecutionImpact', 'beforeKeys', 'before.executionNodes', 'stableKey'],
    ['measurementDraftRoutes.post /projects/:name/measurement-plan/draft/actions/publish.withFeatureOutcome.transaction', 'existingKeys', 'existingSegments', 'stableKey'],
  ],
  'packages/api-routes/src/measurement-group-import.ts': [
    ['groupChangesFromRows', 'identityByLabel', 'identities', 'normalizedGroupLabel', '*'],
    ['resolveRows', 'identityByLabel', 'identities', 'normalizedGroupLabel', '*'],
    ['assertReviewedGroupMembership', 'rowsByNumber', 'preview.rows', 'dataRow', '*'],
    ['applyReviewedGroupMembership', 'rowsByNumber', 'preview.rows', 'dataRow', '*'],
    ['applyReviewedGroupMembership', 'changesByKey', 'preview.groupChanges', 'groupKey', '*'],
    ['applyReviewedGroupMembership', 'groupsByKey', 'next.groups', 'stableKey', '*'],
  ],
  'packages/api-routes/src/measurement-overview.ts': [
    ['resolveMarketScope', 'targetKeys', 'edges', 'targetKey'],
    ['propertyLocations', 'groupsByKey', 'plan.groups', 'stableKey', '*'],
    ['propertyLabels', 'labels', 'plan.targets', 'stableKey', 'label'],
    ['planV2Overview', 'measured', 'overview.properties', 'targetId', '*'],
  ],
  'packages/api-routes/src/measurement-plan.ts': [
    ['keyedDiff', 'beforeByKey', 'before', 'stableKey', '*'],
    ['keyedDiff', 'afterByKey', 'after', 'stableKey', '*'],
    ['diffKeys', 'beforeKeys', 'before', 'stableKey'],
    ['diffKeys', 'afterKeys', 'after', 'stableKey'],
    ['measurementPlanRoutes.put /projects/:name/measurement-plan.transaction', 'existingByKey', 'existing', 'stableKey', '*'],
  ],
  'packages/api-routes/src/measurement-portfolio-reads.ts': [
    ['createTargetAnswerReader', 'questionsById', 'plan.querySnapshots', 'queryId', 'queryText'],
    ['marketRollup', 'groupKeys', 'plan.groups', 'stableKey'],
    ['portfolioResponse', 'measured', 'overview.properties', 'targetId', '*'],
    ['changesResponse', 'currentProperties', 'currentAggregate.properties', 'targetId', '*'],
    ['changesResponse', 'previousProperties', 'previousAggregate.properties', 'targetId', '*'],
    ['qualityResponse', 'expectedExecutions', 'materialized.manifest.expectedSlots', 'executionId'],
  ],
  'packages/api-routes/src/measurement-question-reads.ts': [
    ['selectedQuestionSnapshots', 'executionIds:list', 'manifest.expectedSlots', 'executionId'],
    ['materializeMeasurementQuestionRun', 'snapshotsById', 'snapshots', 'id', '*'],
    ['questionRows', 'queryById', 'plan.querySnapshots', 'queryId', '*'],
  ],
  'packages/api-routes/src/measurement-report-adapter.ts': [
    ['createSnapshotPlanAttributor.loadRunContext', 'targetLabels', 'parsedVersion.plan.targets', 'stableKey', 'label'],
  ],
  'packages/api-routes/src/measurement-report.ts': [
    ['createTargetMentionReader', 'mentionableIds', 'compiledAliases', 'targetId'],
    ['prepareReport', 'mentionableIds', 'mentionAliases', 'targetId'],
    ['slotsForEdges', 'executionIds', 'edges', 'executionId'],
    ['coverageRate', 'edgeIds', 'edges', 'id'],
    ['targetCoverageRate', 'edgeIds', 'edges', 'id'],
    ['scopeMentionRate', 'mentionableIds', 'mentionable', 'id'],
  ],
  'packages/api-routes/src/notification-writes.ts': [
    ['planNotificationSet', 'byId', 'stored', 'id', '*'],
  ],
  'packages/api-routes/src/notifications/alert.ts': [
    ['reviewView', 'origins:list', 'reviews', 'origin'],
  ],
  'packages/api-routes/src/overview-what-changed.ts': [
    ['simpleSignalChanges', 'trackedById', 'tracked', 'id', '*'],
  ],
  'packages/api-routes/src/plan-competitors.ts': [
    ['createRunCompetitorResolver', 'projectDomains:list', 'project', 'domain'],
  ],
  'packages/api-routes/src/queries.ts': [
    ['queryRoutes.post /projects/:name/queries/replace-preview', 'keptText', 'diff.kept', 'id', 'currentText'],
  ],
  'packages/api-routes/src/query-topics.ts': [
    ['readMemberTopicIds', 'return', 'rows', 'queryKey', 'topicId'],
    ['readQueryTopicScope', '.queryIds', 'members', 'id'],
    ['syncConfigTopics', 'existing', 'existingRows', 'nameKey', '*'],
    ['syncConfigTopics', 'topicNameBefore', 'existingRows', 'id', 'name'],
  ],
  'packages/api-routes/src/query-tracking.ts': [
    ['simpleMeasuredAtByQuery', 'currentById', 'queryRows', 'id', '*'],
    ['trackedRows', 'snapshots', 'plan.querySnapshots', 'queryId', '*'],
    ['trackedRows', 'nodes', 'plan.executionNodes', 'stableKey', '*'],
    ['workspaceDto', 'rows', 'state.queryRows', 'id', '*'],
    ['resolveAudience', 'targetByKey', 'plan.targets', 'stableKey', '*'],
    ['resolveAudience', 'groupByKey', 'plan.groups', 'stableKey', '*'],
    ['contextsFromInput', 'locations', 'project.locations', 'label', '*'],
    ['contextsFromMarket', 'nodes', 'plan.executionNodes', 'stableKey', '*'],
    ['templateRecords', 'targets', 'plan.targets', 'stableKey', '*'],
    ['compilerLocations', 'byLabel', 'project.locations', 'label', '*'],
    ['removeAdvancedAssignments', 'usedNodes', 'usageEdges', 'executionNodeKey'],
    ['removeMarketMembership', 'usedNodeKeys', 'usageEdges', 'executionNodeKey'],
    ['candidateDiff', 'beforeRows', 'state.queryRows', 'id', '*'],
    ['addAdvancedSource', 'targets', 'plan.targets', 'stableKey', '*'],
    ['applyAdvancedEdit', 'targets', 'plan.targets', 'stableKey', '*'],
    ['applyAdvancedEdit', 'nodes', 'plan.executionNodes', 'stableKey', '*'],
    ['applyAdvancedEdit', 'selectedTargets', 'selectedEdges', 'targetKey'],
    ['writeAdvancedCandidate', 'currentById', 'current', 'id', '*'],
  ],
  'packages/api-routes/src/run-fill.ts': [
    ['evaluateRunFill', 'planProviders', 'slots.expected', 'provider'],
  ],
  'packages/api-routes/src/run-queue.ts': [
    ['resolveV2RunScope', 'groupsByKey', 'plan.groups', 'stableKey', '*'],
    ['resolveV2RunScope', 'targetKeys', 'plan.targets', 'stableKey'],
    ['previewManualRun.map', '.queryCount:size', 'own', 'queryId'],
  ],
  'packages/api-routes/src/runs.ts': [
    ['runRoutes.get /runs/attention', 'projectIds:list', 'picked', 'projectId'],
  ],
  'packages/api-routes/src/sentiment-service.ts': [
    ['incompatibleSelectionReason', 'modes', 'selections', 'mode'],
    ['incompatibleSelectionReason', 'revisions', 'selections', 'revision'],
    ['scoreAssessments', 'eligibleAnswers:size', 'eligible', 'snapshotId'],
  ],
  'packages/api-routes/src/seo.ts': [
    ['trackedAiVisibilityQueries', 'byId', 'plan.querySnapshots', 'queryId', 'queryText'],
    ['advancedMarketQueries', 'groups', 'plan.groups', 'stableKey', '*'],
    ['advancedMarketQueries', 'queryText', 'plan.querySnapshots', 'queryId', 'queryText'],
    ['marketRankingPlan', 'locations', 'settings.locations', 'key', '*'],
  ],
  'packages/api-routes/src/simple-measurement-definitions.ts': [
    ['captureSimpleMeasurementDefinition.transaction', 'capturedDomains', 'definition.competitors', 'domain'],
  ],
  'packages/api-routes/src/snapshot-competitor-refresh.ts': [
    ['projectAnswerMentionsSteps', 'planVersionByRun', 'runRows', 'id', 'planVersionId'],
  ],
  'packages/api-routes/src/technical-aeo.ts': [
    ['technicalAeoRoutes.get', 'persistedNodeKeys', 'pageRows', 'nodeKey'],
    ['technicalAeoRoutes.get', 'pageByKey', 'pathRows', 'nodeKey', '*'],
  ],
  'packages/api-routes/src/visibility-compare.ts': [
    ['computeVisibilityCompare', 'queryTextById', 'input.queries', 'id', 'query'],
  ],
  'packages/api-routes/src/visibility-report-reader.ts': [
    ['targetMap', 'return', 'definition.targets', 'id', '*'],
    ['uncheckedSourceEvidence.map', 'edgeTargets', 'candidate.edges', 'targetKey'],
    ['visibilityComparisonPopulation.map', 'classes', 'candidate.edges', 'queryClass'],
  ],
  'packages/api-routes/src/visibility-report.ts': [
    ['v2Definition', 'nodes', 'plan.executionNodes', 'stableKey', '*'],
    ['v2Definition', 'manifestExecutions', 'manifest.expectedSlots', 'executionId'],
    ['v2Observations', 'rawById', 'snapshots', 'id', '*'],
    ['frozenSimpleRun', 'slotKeys', 'slots', 'id'],
    ['pendingAssignments', 'measuredNodes', 'measuredPlan.executionNodes', 'stableKey', '*'],
    ['pendingAssignments', 'activeNodes', 'activePlan.executionNodes', 'stableKey', '*'],
    ['advancedReaderInput', 'allVersionRowsById', 'allVersionRows', 'id', '*'],
    ['readVisibilityComparisonRuns', 'rowsById', 'versionRows', 'id', '*'],
    ['readVisibilityComparisonRuns.flatMap', 'models', 'snapshots', 'id', 'model'],
  ],
  'packages/api-routes/src/web-analytics.ts': [
    ['webAnalyticsRoutes.get /projects/:name/web-analytics/ai-referrals', 'totalByDate', 'totals', 'date', 'count'],
  ],
  'packages/api-routes/src/webflow-evidence.ts': [
    ['readWebflowReferences', 'allowed', 'collections', 'id', '*'],
  ],
  'packages/api-routes/src/webflow-read-service.ts': [
    ['createWebflowReadService.readCollections', 'byId', 'summaries', 'id', '*'],
  ],
  'packages/api-routes/src/webflow-seo-findings.ts': [
    ['conflictEvidence', 'return:list', 'conflicts', 'id'],
  ],
  'packages/api-routes/src/webflow-seo-page.ts': [
    ['readWebflowSeoPage', 'ids', 'nodes', 'id'],
  ],
  'packages/api-routes/src/webflow-seo-signals.ts': [
    ['gaReadings', '.windows', 'windows', 'syncRunId', '*'],
  ],
  'packages/api-routes/src/webflow-snapshot-changes.ts': [
    ['diffWebflowSnapshots', 'previousById', 'previous', 'identity', '*'],
    ['diffWebflowSnapshots', 'currentById', 'current', 'identity', '*'],
  ],
  'packages/api-routes/src/webflow.ts': [
    ['statusFor', 'customHosts:list', 'customDomains', 'host'],
  ],
  'packages/canonry/src/agent/openrouter-models.ts': [
    ['installOpenRouterModelCatalog', 'bundledIds', 'bundled', 'id'],
  ],
  'packages/canonry/src/agent/session-registry.ts': [
    ['SessionRegistry.mergeExternalTools', 'present', 'current', 'name'],
  ],
  'packages/canonry/src/bing-inspect-sitemap.ts': [
    ['executeBingInspectSitemap', 'trackedUrls', 'trackedRows', 'url'],
  ],
  'packages/canonry/src/commands/backfill.ts': [
    ['backfillAnswerVisibilityCommand', 'planVersionByRun', 'runRows', 'id', 'planVersionId'],
  ],
  'packages/canonry/src/commands/bing.ts': [
    ['bingRefresh', 'uniqueUrls:list', 'rows', 'url'],
  ],
  'packages/canonry/src/commands/competitor.ts': [
    ['removeCompetitors', 'currentSet', 'current', 'domain'],
  ],
  'packages/canonry/src/commands/gbp.ts': [
    ['gbpReviews', 'names', 'response.locations', 'locationName', 'displayName'],
  ],
  'packages/canonry/src/commands/run.ts': [
    ['triggerRunAll', 'projectCount:size', 'results', 'project'],
  ],
  'packages/canonry/src/commands/skills.ts': [
    ['installSkills', 'knownNames', 'allSkills', 'name'],
  ],
  'packages/canonry/src/demo/aero-preview.ts': [
    ['summitInsights.sharedSource', 'competitorDomains', '^facts.competitors', 'domain'],
    ['harborInsights', 'sweepIds', 'sweeps', 'id'],
  ],
  'packages/canonry/src/demo/seed-seo.ts': [
    ['demoMarketRankings', 'text', 'plan.querySnapshots', 'queryId', 'queryText'],
  ],
  'packages/canonry/src/demo/seed-site-crawl.ts': [
    ['buildDemoSiteCrawl', 'SnapshotRow.deadLinksChecked:size', 'edges', 'targetNodeKey'],
  ],
  'packages/canonry/src/discovery-eval.ts': [
    ['compareToBaseline', 'bySlug', 'scorecards', 'shape', '*'],
  ],
  'packages/canonry/src/execute-site-audit.ts': [
    ['executeSiteAudit', 'deadLinksUnverified:size', 'unverifiedLinks', 'to'],
  ],
  'packages/canonry/src/gbp-sync.ts': [
    ['refreshSelectedLocationProfiles', 'remoteByName', 'remoteLocations', 'name', '*'],
  ],
  'packages/canonry/src/notifier.ts': [
    ['Notifier.onHealthChecked', 'urgentById', 'urgentItems', 'id', '*'],
    ['Notifier.onHealthChecked.map', 'toldIds', 'urgentTold', 'id'],
    ['Notifier.onSiteLivenessChecked.map', 'generalIds', 'generalRecipients', 'id'],
  ],
  'packages/canonry/src/provider-batch-poller.ts': [
    ['ProviderBatchPoller.tick', 'live', 'rows', 'id'],
  ],
  'packages/canonry/src/site-crawl-graph-layout.ts': [
    ['packSiteCrawlGraphComponents', 'byKey', 'positions', 'nodeKey', '*'],
    ['normalizePositions', 'byKey', 'computed', 'nodeKey', '*'],
  ],
  'packages/contracts/src/competitor-auto-aliases.ts': [
    ['resolveCompetitorAutoAliases.map', 'reviewed', 'review', 'key'],
  ],
  'packages/contracts/src/config-diff.ts': [
    ['queryDiff', 'afterIds', 'after.queries', 'id', 'text'],
    ['queryDiff', 'beforeText', 'beforeRows', 'id', 'text'],
    ['competitorDiff', 'afterByDomain', 'after.competitors', 'domain', '*'],
    ['topicDiff', 'beforeById', 'beforeTopics', 'id', '*'],
    ['topicDiff', 'afterById', 'after.topics', 'id', '*'],
    ['notificationDiff', 'afterById', 'after.notifications', 'id', '*'],
  ],
  'packages/contracts/src/google-ads.ts': [
    ['deriveGoogleAdsEffectiveGoalGraph', 'actionsById', 'inventory.conversionActions', 'id', '*'],
    ['deriveGoogleAdsEffectiveGoalGraph', 'customGoalsById', 'inventory.customConversionGoals', 'id', '*'],
  ],
  'packages/contracts/src/measurement-plan-v2.ts': [
    ['measurementPlanV2Schema.superRefine', 'targetKeys', 'plan.targets', 'stableKey'],
  ],
  'packages/contracts/src/measurement-plan.ts': [
    ['measurementPlanAuthoringSchema.superRefine', 'targetKeys', 'plan.targets', 'stableKey'],
    ['measurementPlanAuthoringSchema.superRefine', 'groupKeys', 'groups', 'stableKey'],
    ['resolveMeasurementRunScope', 'groupsByKey', 'plan.groups', 'stableKey', '*'],
    ['resolveMeasurementRunScope', 'targetKeys', 'plan.targets', 'stableKey'],
  ],
  'packages/contracts/src/model-pointers.ts': [
    ['buildModelChangeNotice', 'engines:list', 'entries', 'engine'],
  ],
  'packages/contracts/src/sentiment.ts': [
    ['aggregateSentiment', 'distinctSourceAnswers:size', 'unique', 'sourceSnapshotId'],
  ],
  'packages/integration-traffic/src/rollup.ts': [
    ['findAiReferralFollowOns', 'actors:list', 'candidates', 'actor'],
    ['findSocialReferralFollowOns', 'actors:list', 'candidates', 'actor'],
  ],
  'packages/integration-typesafe/src/classifier.ts': [
    ['createJevSentimentClassifier.classify', 'spans', 'input.sentences', 'id', '*'],
  ],
  'packages/integration-web-analytics/src/core/connection.ts': [
    ['rejectUnknownKeys', 'known', 'fields', 'key'],
  ],
  'packages/integration-webflow/src/components.ts': [
    ['resolveProperties', 'inherited', 'defaults', 'propertyId', '*'],
    ['resolveProperties', 'local', 'overrides', 'propertyId', '*'],
  ],
  'packages/intelligence/src/conversion-tracking-integrity.ts': [
    ['gtmFindings', 'triggerPredicateById', 'assessment.triggerPredicates', 'triggerId', '*'],
  ],
  'packages/intelligence/src/mention-coverage.ts': [
    ['buildMentionCoverage', 'runProviders', 'snapshots', 'provider'],
  ],
  'packages/intelligence/src/most-mentioned-competitors.ts': [
    ['rankMentionedCompetitors', 'byDomain', 'candidates', 'domain', '*'],
  ],
  'packages/intelligence/src/share-of-voice-frame.ts': [
    ['buildShareOfVoiceFrame', 'mentionsOf', 'input.competitors', 'domain', 'mentions'],
  ],
  'packages/intelligence/src/visibility-score.ts': [
    ['buildVisibilityScore', 'runProviders', 'snapshots', 'provider'],
  ],
}
