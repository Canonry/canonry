import type {
  CompetitorReplaceRequest, MeasurementDraftPinCompetitorRequest, MeasurementDraftPinCompetitorResponse,
  ProjectCreateRequest, RecommendationExplainRequest, RunAdmissionDto, SiteHealthScansResponseDto,
  TriggerAllRunsRequest, TriggerAllRunsResponse,
} from '@canonry/canonry-contracts'
import {
  deleteApiV1ProjectsByNameCompetitorsById, deleteApiV1ProjectsByNameQueriesById,
  getApiV1ProjectsByNameAgentReadinessRuns, getApiV1ProjectsByNameRunAdmission,
  postApiV1Projects, postApiV1ProjectsByNameContentRecommendationsByTargetRefAnalyze,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsPinCompetitor, postApiV1Runs,
  putApiV1ProjectsByNameCompetitors,
} from '@canonry/canonry-api-client'
import { RunStatuses, type AnswerabilityDto, type AnswerabilityQuery } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameAnswerability } from '@canonry/canonry-api-client'
import { getApiV1ProjectsByNameRunPreview, getApiV1ProjectsByNameSetup } from '@canonry/canonry-api-client'
import { postApiV1ProjectsByNameSchedulePreview } from '@canonry/canonry-api-client'
import type { BingSubmitSitemapResponseDto, SitemapCoverageResponseDto, BingCrawlStatsResponseDto, BingFetchedUrlsResponseDto, BingKeywordDemandResponseDto, BingKeywordResearchResponseDto, BingLinksResponseDto, BingPageQueriesResponseDto, BingPageTotalsResponseDto, BingQueryHistoryResponseDto, BingQueryPagesResponseDto, BingQueryTotalsResponseDto, BingSiteResponseDto, BingSitemapsResponseDto, BingTrafficResponseDto, BingUrlChildrenResponseDto, BingUrlTrafficResponseDto } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameBingCrawlStats, getApiV1ProjectsByNameBingFetchedUrls, getApiV1ProjectsByNameBingKeywordDemand, getApiV1ProjectsByNameBingKeywords, getApiV1ProjectsByNameBingLinks, getApiV1ProjectsByNameBingPageQueries, getApiV1ProjectsByNameBingPages, getApiV1ProjectsByNameBingQueries, getApiV1ProjectsByNameBingQueryHistory, getApiV1ProjectsByNameBingQueryPages, getApiV1ProjectsByNameBingSite, getApiV1ProjectsByNameBingSitemaps, getApiV1ProjectsByNameBingTraffic, getApiV1ProjectsByNameBingUrlChildren, getApiV1ProjectsByNameBingUrlTraffic, getApiV1ProjectsByNameSitemaps, postApiV1ProjectsByNameBingSitemaps, postApiV1ProjectsByNameBingSync } from '@canonry/canonry-api-client'
import { cdpScreenshotRequestSchema, emptyGapAnalysis, metricsWindowSchema } from '@canonry/canonry-contracts'
import type { CdpScreenshotResultDto, CdpStatusDto, CitationState, ComputedTransition, McpProfileDto } from '@canonry/canonry-contracts'
import { getApiV1McpProfile } from '@canonry/canonry-api-client'
import type { IndexNowKeyRemoveResponseDto, IndexNowKeySetRequest, IndexNowStatusDto, IndexNowSubmissionsResponseDto, IndexNowSubmitRequest, IndexNowSubmitResponseDto } from '@canonry/canonry-contracts'
import { deleteApiV1ProjectsByNameIndexnow, getApiV1ProjectsByNameIndexnow, getApiV1ProjectsByNameIndexnowSubmissions, postApiV1ProjectsByNameIndexnowSubmit, putApiV1ProjectsByNameIndexnow } from '@canonry/canonry-api-client'
import type { WebAnalyticsAiReferralsResponse, WebAnalyticsConnectRequest, WebAnalyticsConnectResponse, WebAnalyticsDisconnectResponse, WebAnalyticsProvidersResponse, WebAnalyticsStatusResponse, WebAnalyticsSyncRequest, SocialStatsConnectRequest, SocialStatsConnectResponse, SocialStatsDisconnectResponse, SocialStatsPostsResponse, SocialStatsStatusResponse, SocialStatsSyncRequest, SocialStatsSyncResponse, WebAnalyticsSyncResponse } from '@canonry/canonry-contracts'
import { deleteApiV1ProjectsByNameWebAnalyticsConnectionsByProvider, getApiV1ProjectsByNameWebAnalyticsAiReferrals, getApiV1ProjectsByNameWebAnalyticsStatus, getApiV1WebAnalyticsProviders, deleteApiV1ProjectsByNameSocialStatsConnectionsByPlatformByAccountId, getApiV1ProjectsByNameSocialStatsPosts, getApiV1ProjectsByNameSocialStatsStatus, postApiV1ProjectsByNameSocialStatsConnect, postApiV1ProjectsByNameSocialStatsSync, postApiV1ProjectsByNameWebAnalyticsConnect, postApiV1ProjectsByNameWebAnalyticsSync } from '@canonry/canonry-api-client'
import type { MetricsWindow, TrendSurface, TrendsResponse } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameTrends } from '@canonry/canonry-api-client'
import type { AgentJourneyDetailResponse, AgentJourneysQuery, AgentJourneysResponse, JourneyDetailQuery, JourneyDetailResponse, JourneySummaryQuery, JourneySummaryResponse, JourneysQuery, JourneysResponse } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameTrafficAgentJourneys, getApiV1ProjectsByNameTrafficAgentJourneysByJourneyId, getApiV1ProjectsByNameJourneys, getApiV1ProjectsByNameJourneysByVisitorKey, getApiV1ProjectsByNameJourneysSummary } from '@canonry/canonry-api-client'

import { GBP_REVIEWER_MATCH_HEADER, gbpReviewReplyAttemptSchema, type GbpReviewReplyAttempt, type GbpReviewReplyLookup, gbpReviewReplyReceiptSchema, type GbpReviewReplyRequest, type GbpReviewReplyReceipt } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameGbpLocalPostAttempt, getApiV1ProjectsByNameGbpReviewsAttempt, postApiV1ProjectsByNameGbpReviewsReply } from '@canonry/canonry-api-client'
import type { GbpLocalPostList, GbpLocalPostDto, GbpLocalPostCreate, GbpLocalPostAttempt, GbpLiveReviews } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameGbpLocalPosts, getApiV1ProjectsByNameGbpLocalPost, getApiV1ProjectsByNameGbpReviewsLive, postApiV1ProjectsByNameGbpLocalPosts } from '@canonry/canonry-api-client'
import type { TrafficSamplesQuery, TrafficSamplesResponse, TrafficUnrecognizedAgentsQuery, TrafficUnrecognizedAgentsResponse } from '@canonry/canonry-contracts'
import type { SeoOperatorTask, SeoReconcileInput, SeoReconcileResult } from '@canonry/canonry-contracts'
import { getApiV1SeoOperatorTasksById, postApiV1SeoOperatorTasksByIdReconcile } from '@canonry/canonry-api-client'
import type { SeoContext, SeoStatus, SeoProfileList, SeoProfile, SeoQuote, SeoRun, SeoRunList, SeoRunDetail, SeoOverview, SeoKeywordMetricsList, SeoDomainIntelligenceList, SeoRankedKeywordList, SeoRankedKeywordQuery, SeoCompetitorList, SeoCompetitorQuery, SeoKeywordGapList, SeoKeywordGapQuery, SeoMarketRankingList, SeoMarketRankingQuery, SeoMarketRankingSummary, SeoMarketRankingSummaryQuery, SeoProfileWrite, SeoRefreshIntentInput, SeoSyncInput, SeoEvidenceQuery } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameSeoContext, getApiV1ProjectsByNameSeoStatus, getApiV1ProjectsByNameSeoProfiles, getApiV1ProjectsByNameSeoProfilesById, putApiV1ProjectsByNameSeoProfilesById, postApiV1ProjectsByNameSeoRefreshIntents, postApiV1ProjectsByNameSeoSync, getApiV1ProjectsByNameSeoRuns, getApiV1ProjectsByNameSeoRunsById, postApiV1ProjectsByNameSeoRunsByIdCancel, getApiV1ProjectsByNameSeoOverview, getApiV1ProjectsByNameSeoKeywordMetrics, getApiV1ProjectsByNameSeoDomainIntelligence, getApiV1ProjectsByNameSeoRankedKeywords, getApiV1ProjectsByNameSeoCompetitors, getApiV1ProjectsByNameSeoKeywordGaps, getApiV1ProjectsByNameSeoMarketRankings, getApiV1ProjectsByNameSeoMarketRankingsSummary } from '@canonry/canonry-api-client'
import type { SeoTrends, SeoTrendsQuery } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameSeoTrends } from '@canonry/canonry-api-client'
import { getApiV1ProjectsByNameTrafficSamples, getApiV1ProjectsByNameTrafficUnrecognizedAgents } from '@canonry/canonry-api-client'

import type { GaAcquisitionQuery, GaAcquisitionResponse } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameGaAcquisition } from '@canonry/canonry-api-client'
import type { AuditHistoryOptions } from '@canonry/canonry-contracts'
import type { ReferralAssessment, ReferralAssessmentQuery } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameTrafficReferralAssessment } from '@canonry/canonry-api-client'
import { getApiV1ProjectsByNameAnswerMentions } from '@canonry/canonry-api-client'
import { getApiV1ProjectsByNameCompetitorSuggestions } from '@canonry/canonry-api-client'
import { postApiV1ProjectsByNameCompetitorChangesPreview } from '@canonry/canonry-api-client'

import type { z } from 'zod'
import type {
  SentimentBackfillSelection, sentimentSettingsUpdateSchema, sentimentEvidenceRequestSchema, sentimentSummaryRequestSchema,
  sentimentCompareRequestSchema, sentimentBackfillRequestSchema, sentimentJobRequestSchema, SentimentSummaryRead, SentimentSettingsRead,
  SentimentEvidencePageRead, SentimentComparisonRead, SentimentBackfillPreviewRead, SentimentJobRead, SentimentJobsRead,
} from '@canonry/canonry-contracts'
import {
  sentimentSummaryReadSchema, sentimentSettingsReadSchema, sentimentEvidencePageReadSchema, sentimentComparisonReadSchema,
  sentimentBackfillPreviewReadSchema, sentimentJobReadSchema, sentimentJobsReadSchema,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameSentiment, getApiV1ProjectsByNameSentimentSettings, putApiV1ProjectsByNameSentimentSettings,
  getApiV1ProjectsByNameSentimentEvidence, getApiV1ProjectsByNameSentimentCompare, getApiV1ProjectsByNameSentimentBackfillPreview,
  postApiV1ProjectsByNameSentimentBackfills, getApiV1ProjectsByNameSentimentJobs, getApiV1ProjectsByNameSentimentJobsByJobId,
} from '@canonry/canonry-api-client'
import type { AgentConversation, AgentConversationList, AgentConversationDelete } from '@canonry/canonry-contracts'
import type { ProjectSetupDto, RunCompletenessDto, RunFillRequest, RunFillResponseDto, RunPreviewDto } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameAgentConversations, getApiV1ProjectsByNameAgentConversationsById, postApiV1ProjectsByNameAgentConversations, postApiV1ProjectsByNameAgentConversationsByIdResume, deleteApiV1ProjectsByNameAgentConversationsById } from '@canonry/canonry-api-client'
import { AsyncLocalStorage } from 'node:async_hooks'
import { detectAgentRuntime, normalizeAgentSlug, USAGE_TELEMETRY_HEADERS, type OutcomeSurface } from '@canonry/canonry-contracts'
import { CliError, EXIT_SYSTEM_ERROR, EXIT_USER_ERROR, httpExitCode, parseCliInput } from './cli-error.js'
import { loadConfig } from './config.js'
import { connectionFailureMessage, httpErrorDetails, isConnectionFailure, redactRequestTarget } from './client-reliability.js'
import type { FailedRunSummary } from './data-refresh.js'
import { PACKAGE_VERSION } from './package-version.js'
import { getApiV1ProjectsByNameSchedules, getApiV1NotificationsEvents } from '@canonry/canonry-api-client'
import { INTEGRATION_SCHEDULES_HEADER, KNOWN_SCHEDULE_KINDS, SCHEDULE_KINDS_HEADER } from '@canonry/canonry-contracts'
import type { LogQuery, OperationalLogListDto, NotificationEvent } from '@canonry/canonry-contracts'
import { normalizeTelemetryStatus, type FeedbackAcceptedDto, type FeedbackSubmission, type TelemetryStatusInput } from '@canonry/canonry-contracts'
import { OPERATIONAL_LOG_FIELDS_HEADER, OPERATIONAL_LOG_OPT_IN_CONTEXT_FIELDS, OPERATION_ACCESS_HEADER, STORED_ONLY_HEADER, OperationAccesses, matchOperationTemplate, operationAccess, operationalLogListReadSchema } from '@canonry/canonry-contracts'
import { getApiV1OperationsLogs } from '@canonry/canonry-api-client'
import type {
  VisibilityReportRequest, VisibilityReportResponse,
  QueryTrackingWorkspaceResponse, QueryTrackingPreviewRequest, QueryTrackingPreviewResponse,
  QueryTrackingCommitRequest, QueryTrackingCommitResponse,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameVisibilityReport, getApiV1ProjectsByNameQueryTracking,
  postApiV1ProjectsByNameQueryTrackingPreview, postApiV1ProjectsByNameQueryTrackingCommit,
} from '@canonry/canonry-api-client'
import type {
  ProjectDto,
  ProjectConfig,
  ProjectConfigExport,
  KeywordGenerateResponse,
  QueryGenerateResponse,
  ProjectUpsertRequest,
  ProjectPatchRequest,
  RunDto,
  RunKind,
  RunsAttentionDto,
  RunDetailDto,
  MeasurementPlanInput,
  MeasurementPlanCompilePreviewResponse,
  MeasurementPlanDiffPreviewResponse,
  MeasurementPlanPublishRequest,
  MeasurementPlanResponse,
  MeasurementPlanVersionsResponse,
  MeasurementPlanVersionResponse,
  MeasurementSegmentRetirementResponse,
  MeasurementDiscoveryRequest,
  MeasurementDiscoveryResponse,
  MeasurementQueryClassFilter,
  MeasurementReportResponse,
  MeasurementSetupResponse,
  MeasurementOverviewQuery,
  MeasurementOverviewResponse,
  MeasurementPropertyEvidenceQuery,
  MeasurementPropertyEvidenceResponse,
  MeasurementPortfolioSummaryQuery,
  MeasurementPortfolioSummaryResponse,
  MeasurementPropertyQuestionsQuery,
  MeasurementPropertyQuestionsResponse,
  MeasurementQuestionResultQuery,
  MeasurementQuestionResultResponse,
  MeasurementPropertyCompetitorsQuery,
  MeasurementPropertyCompetitorsResponse,
  MeasurementChangesQuery,
  MeasurementChangesResponse,
  MeasurementDataQualityQuery,
  MeasurementDataQualityResponse,
  MeasurementDraftCollectionQuery,
  MeasurementDraftResponse,
  DraftMutationResponse,
  MeasurementDraftApplyGroupMembershipRequest,
  MeasurementDraftApplyGroupMembershipResponse,
  MeasurementDraftCompilePreviewResponse,
  MeasurementDraftDiffPreviewResponse,
  MeasurementDraftPreviewAssignmentsRequest,
  MeasurementDraftPreviewAssignmentsResponse,
  MeasurementDraftPreviewMarketRoutingResponse,
  MeasurementDraftPreviewGroupMembershipRequest,
  MeasurementDraftPreviewGroupMembershipResponse,
  MeasurementDraftRouteMarketsRequest,
  MeasurementDraftReplaceAssignmentsRequest,
  MeasurementPlanV2PublishResponse,
  MeasurementQuerySetDetail,
  MeasurementQueryTemplate,
  MeasurementQueryTemplateApplyResponse,
  LatestProjectRunDto,
  SiteAuditScoreDto,
  SiteAuditPagesResponseDto,
  SiteAuditIssuesResponseDto,
  SiteAuditIssuePagesResponseDto,
  SiteAuditTrendResponseDto,
  SiteAuditRunResponseDto,
  SiteAuditRunRequest,
  SiteAuditRunProgressDto,
  SiteCrawlSummaryDto,
  SiteCrawlPagesResponseDto,
  SiteCrawlPageAuditDto,
  SiteCrawlStructureResponseDto,
  SiteCrawlInternalLinksResponseDto,
  SiteCrawlNeighborsResponseDto,
  SiteCrawlDeadLinksResponseDto,
  SiteHealthChangesResponseDto,
  CrawlGraphSelection,
  SiteHealthPathResponseDto,
  SiteHealthSubgraphResponseDto,
  SnapshotDiffResponse,
  SnapshotListResponse,
  ScheduleDto,
  SchedulePreviewDto,
  SchedulePreviewRequest,
  NotificationDto,
  NotificationUpdateRequest,
  SnapshotReportDto,
  SnapshotRequestInput,
  BrandMetricsDto,
  CompetitorLandscapeQuery,
  CompetitorLandscapeResponse,
  AnswerMentionsQuery,
  AnswerMentionsResponse,
  CompetitorSuggestionsQuery,
  CompetitorSuggestionsResponse,
  CompetitorChangePreviewRequest,
  CompetitorChangePreviewResponse,
  GapAnalysisDto,
  SourceBreakdownDto,
  VisibilityStatsDto,
  QueryTopicListDto,
  QueryTopicDto,
  QueryTopicCreateRequest,
  QueryTopicUpdateRequest,
  QueryTopicDeleteResultDto,
  QueryTopicAssignmentsResultDto,
  VisibilityCompareDto,
  VisibilityCompareSelection,
  LocationContext,
  WordpressAuditDto,
  WordpressBulkMetaResultDto,
  WordpressCreatePostInput,
  WordpressDiffDto,
  WordpressEnv,
  WordpressListPostsInput,
  WordpressLlmsTxtDto,
  WordpressManualAssistDto,
  WordpressMediaDto,
  WordpressMediaMimeType,
  WordpressOnboardResultDto,
  WordpressPageDetailDto,
  WordpressPageListDto,
  WordpressPageSchemaDto,
  WordpressStagingStatusDto,
  WordpressPostCreateDto,
  WordpressPostDetailDto,
  WordpressPostListDto,
  WordpressSchemaDeployResultDto,
  WordpressSchemaStatusResultDto,
  WebflowConnectRequest,
  WebflowOnboardDto,
  WebflowCreateDraft,
  WebflowUpdateDraft,
  WebflowDraftReceipt,
  WebflowDraftPreview,
  WebflowDraftPreviewQuery,
  WebflowSchemaCheckQuery,
  WebflowSchemaCheckDto,
  WebflowOnboardOptions,
  WebflowAssetsQuery,
  WebflowAssetsDto,
  WebflowCollectionsQuery,
  WebflowCollectionsDto,
  WebflowInventoryQuery,
  WebflowInventoryDto,
  WebflowItemDetailQuery,
  WebflowItemDetailDto,
  WebflowItemsQuery,
  WebflowItemsDto,
  WebflowPageDetailQuery,
  WebflowPageDetailDto,
  WebflowPagesQuery,
  WebflowPagesDto,
  WebflowStatusDto,
  WebflowChangesDto,
  WebflowChangesQuery,
  WebflowSeoContextDto,
  WebflowSeoContextQuery,
  WebflowSyncDto,
  WebflowSyncRequest,
  WebflowMetaDto,
  WebflowMetaRequest,
  WebflowSeoPageDto,
  WebflowSeoPageQuery,
  WebflowPublishItemDto,
  WebflowPublishItemRequest,
  WebflowUnpublishItemDto,
  WebflowUnpublishItemRequest,
  WebflowUploadAssetRequest,
  WebflowUploadedAsset,
  WordpressStatusDto,
  WordpressUpdatePostInput,
  GaConnectResponse,
  GA4PropertiesDto,
  GaStatusResponse,
  GaSyncResponse,
  GaTrafficResponse,
  GaCoverageResponse,
  GaMeasurementAnalysisDto,
  GaSearchLandingPagesResponse,
  GaSocialReferralTrendResponse,
  GaAttributionTrendResponse,
  GA4AiReferralDailyDto,
  GA4AiReferralHistoryEntry,
  GA4SocialReferralHistoryEntry,
  GA4SessionHistoryEntry,
  GaOverviewResponse,
  GaOverviewWindow,
  AuditLogEntry,
  GoogleConnectionDto,
  GoogleOAuthStartResponse,
  GoogleReusableSignInList,
  GoogleAdsAccessibleCustomersResponse,
  GoogleAdsConnectionStatusDto,
  GoogleAdsCustomerSelectionRequest,
  GoogleAdsMetricsWindow,
  ConversionTrackingOptionsDto,
  GoogleAdsPerformanceDto,
  GoogleAdsStoredSnapshotPage,
  GoogleAdsStoredSnapshotReadEnvelope,
  GoogleMarketingDisconnectResponse,
  GoogleMarketingOAuthConnectRequest,
  GoogleMarketingOAuthConnectResponse,
  GtmAccountsResponse,
  GtmConnectionStatusDto,
  GtmContainerListResponse,
  GtmResourceSelectionRequest,
  GtmStoredSnapshotPage,
  GtmStoredSnapshotReadEnvelope,
  GtmWorkspaceListResponse,
  ConversionTrackingContract,
  ConversionTrackingContractWriteRequest,
  ConversionTrackingIntegrityReadEnvelope,
  GbpAccountListResponse,
  GbpLocationDto,
  GbpLocationListResponse,
  AdsAccountDto,
  AdsGeoSearchQuery,
  AdsGeoSearchResponse,
  AdsConversionPixelListResponse,
  AdsConversionEventSettingListResponse,
  AdsConnectionStatusDto,
  AdsDisconnectResponse,
  AdsActivationGrantCreateRequest,
  AdsActivationGrantResponse,
  AdsActivateTreeRequest,
  AdsActivateTreeResponse,
  AdsSyncResponse,
  AdsCampaignListResponse,
  AdsInsightsResponse,
  AdsOperationReconcileResponse,
  AdsOperationResponse,
  AdsUnresolvedOperationListQuery,
  AdsUnresolvedOperationListResponse,
  AdsImageUploadRequest,
  AdsCampaignCreateRequest,
  AdsCampaignUpdateRequest,
  AdsAdGroupCreateRequest,
  AdsAdGroupUpdateRequest,
  AdsAdCreateRequest,
  AdsAdUpdateRequest,
  AdsPauseRequest,
  AdsSummaryDto,
  AdsDeliveryDiagnosticsDto,
  AdsLiveDeliveryDto,
  GbpSyncResponse,
  GbpDailyMetricListResponse,
  GbpKeywordImpressionListResponse,
  GbpPlaceActionListResponse,
  GbpLodgingListResponse,
  GbpAttributesListResponse,
  GbpPlaceDetailsListResponse,
  GbpReviewListResponse,
  GbpSummaryDto,
  GscAiPerformanceDto,
  GscAiPerformanceParams,
  GscReportDto,
  GscReportParams,
  GscSiteListResponseDto,
  GscPerformanceResponseDto,
  GscPerformanceDailyDto,
  GscTopPagesDto,
  BingLinkHistoryDto,
  GscAiPagesDto,
  GscSurfacesDto,
  GscQueryTotalsDto,
  GscQueryPagesDto,
  GscRichResultIssuesDto,
  GscUrlInspectionDto,
  GscCoverageSummaryDto,
  GscCoverageSnapshotDto,
  GscDiscoverSitemapsResponseDto,
  GscSitemapListResponseDto,
  GscSubmitSitemapsRequestDto,
  GscSubmitSitemapsResponseDto,
  IndexingRequestResponseDto,
  BingIndexingRequestResponseDto,
  InsightDto,
  HealthSnapshotDto,
  CitationVisibilityResponse,
  CitationUrlsResponse,
  CitedSocialLookupRequest,
  CitedSocialLookupResponse,
  CitedSocialResponse,
  SourceOwnerDto,
  SourceOwnerSetRequest,
  SourceOwnersResponse,
  BingConnectRequest,
  BingConnectResponseDto,
  BingOAuthStartResponse,
  BingSettingsSummaryDto,
  BingSettingsUpdateRequest,
  BingStatusDto,
  BingSitesResponseDto,
  BingSetSiteResponseDto,
  BingCoverageSummaryDto,
  BingCoverageSnapshotDto,
  AgentProvidersResponse,
  BacklinkHistoryEntry,
  BacklinkListResponse,
  BacklinkSource,
  BacklinkSourcesResponseDto,
  BacklinkSummaryDto,
  BacklinksInstallResultDto,
  BacklinksInstallStatusDto,
  CcAvailableRelease,
  CcCachedRelease,
  CcReleaseSyncDto,
  AgentMemoryEntryDto,
  AgentMemoryListResponse,
  AgentMemoryUpsertRequest,
  ContentTargetsResponseDto,
  ContentSourcesResponseDto,
  ContentGapsResponseDto,
  ContentTargetDismissalDto,
  CreateProjectNoteBody,
  ProjectNote,
  ProjectNotesListResponse,
  UpdateProjectNoteBody,
  ContentTargetDismissalsResponseDto,
  ContentTargetDismissRequest,
  DomainClassificationsResponseDto,
  RecommendationExplanationDto,
  RecommendationBriefDto,
  WinnabilityClass,
  CompetitorDto,
  CompetitorAutoAliasDetectionDto,
  CompetitorEntry,
  KeywordDto,
  QueryDto,
  AnalyticsReport,
  ProjectOverviews,
  SiteCrawlGraphResponseDto,
  SiteHealthLinkKind,
  ProjectOverviewDto,
  ProjectOverviewSummaryDto,
  ProjectSearchResponseDto,
  QueryClass,
  SearchHitKind,
  DoctorReportDto,
  InstanceStatusDto,
  TrafficAnalyticsResponse,
  TrafficAnalyticsPeriodDays,
  OrganicEvidenceDto,
  OrganicEvidencePeriodDays,
  TrafficSourceDto,
  TrafficSourceDetailDto,
  TrafficSourceListResponse,
  TrafficStatusResponse,
  TrafficEventsResponse,
  TrafficPagesResponse,
  TrafficPagesSort,
  AiReferralEngine,
  TrafficSeriesGranularity,
  TrafficConnectCloudRunRequest,
  TrafficConnectWordpressRequest,
  TrafficConnectVercelRequest,
  TrafficConnectCloudflareRequest,
  TrafficConnectCloudflareResponse,
  TrafficSyncResponse,
  TrafficBackfillResponse,
  TrafficLogImportRequest,
  TrafficLogImportResponse,
  DiscoverySessionDto,
  DiscoverySessionDetailDto,
  DiscoveryHarvestDto,
  DiscoveryPromotePreview,
  DiscoveryPromoteRequest,
  DiscoveryPromoteResult,
  ResultsClearRequest,
  ResultsClearResponse,
  ResearchRunCreate,
  ResearchBatchCreate,
  ResearchBatchDto,
  ResearchRunDetailDto,
  ResearchRunListDto,
  ApiKeyDto,
  ApiKeyListDto,
  CreateApiKeyRequest,
  CreatedApiKeyDto,
  CreateUserRequest,
  UserDto,
  UserListDto,
  CreateUserInvitationRequest,
  UserInvitationDto,
  UserInvitationListDto,
  ResultsExportFormat,
  IntegrationSettingsSummaryDto,
  ProviderSummaryEntryDto,
  ProviderConnectionSettingsDto,
  ProviderSettingsUpdateRequest,
  ProviderDisconnectRequest,
  SeoSettingsDto,
  SeoSettingsUpdate,
  ProviderReloadRequest,
  ProviderReloadResponseDto,
  ProviderConnectionTestResultDto,
  TelemetryStatusDto,
} from '@canonry/canonry-contracts'
import {
  createClient as createHeyClient,
  InvalidPathParameterError,
  type Client,
  // Agent (canonry-local routes — included in SDK since codegen was set to
  // `includeCanonryLocal: true` in v4.50.0; previously called via raw fetch).
  deleteApiV1ProjectsByNameAgentMemory,
  deleteApiV1ProjectsByNameAgentTranscript,
  getApiV1ProjectsByNameAgentMemory,
  getApiV1ProjectsByNameAgentProviders,
  getApiV1ProjectsByNameAgentTranscript,
  putApiV1ProjectsByNameAgentMemory,
  // Projects
  getApiV1Projects,
  getApiV1ProjectsByName,
  getApiV1OpenapiJson,
  getApiV1Status,
  putApiV1ProjectsByName,
  patchApiV1ProjectsByName,
  deleteApiV1ProjectsByName,
  getApiV1ProjectsByNameDeletePreview,
  getApiV1ProjectsByNameExport,
  getApiV1ProjectOverviews,
  getApiV1ProjectsByNameAnalyticsReport,
  getApiV1ProjectsByNameAgentReadinessGraph,
  getApiV1ProjectsByNameOverview,
  getApiV1ProjectsByNameOverviewSummary,
  getApiV1ProjectsByNameSearch,
  getApiV1ProjectsByNameTrafficAnalytics,
  getApiV1ProjectsByNameOrganicEvidence,
  postApiV1Apply,
  postApiV1ApplyPreview,
  // Queries / keywords / competitors
  getApiV1ProjectsByNameQueries,
  putApiV1ProjectsByNameQueries,
  postApiV1ProjectsByNameQueries,
  deleteApiV1ProjectsByNameQueries,
  postApiV1ProjectsByNameQueriesReplacePreview,
  postApiV1ProjectsByNameQueriesGenerate,
  getApiV1ProjectsByNameKeywords,
  putApiV1ProjectsByNameKeywords,
  postApiV1ProjectsByNameKeywords,
  deleteApiV1ProjectsByNameKeywords,
  postApiV1ProjectsByNameKeywordsGenerate,
  getApiV1ProjectsByNameCompetitors,
  getApiV1ProjectsByNameNotes,
  postApiV1ProjectsByNameNotes,
  patchApiV1ProjectsByNameNotesByNoteId,
  deleteApiV1ProjectsByNameNotesByNoteId,
  getApiV1ProjectsByNameTopics,
  postApiV1ProjectsByNameTopics,
  patchApiV1ProjectsByNameTopicsByTopic,
  deleteApiV1ProjectsByNameTopicsByTopic,
  putApiV1ProjectsByNameTopicAssignments,
  postApiV1ProjectsByNameCompetitors,
  putApiV1ProjectsByNameCompetitorsByDomainAliases,
  getApiV1ProjectsByNameCompetitorAutoAliases,
  postApiV1ProjectsByNameCompetitorAutoAliases,
  postApiV1ProjectsByNameCompetitorsByDomainAliasesBlock,
  postApiV1ProjectsByNameCompetitorsByDomainAliasesUnblock,
  deleteApiV1ProjectsByNameCompetitors,
  // Runs / timeline / history / snapshots
  getApiV1ProjectsByNameRuns,
  type GetApiV1ProjectsByNameRunsData,
  postApiV1ProjectsByNameResultsClear,
  postApiV1ProjectsByNameRuns,
  getApiV1ProjectsByNameRunsLatest,
  getApiV1Runs,
  type GetApiV1RunsData,
  getApiV1RunsAttention,
  getApiV1RunsById,
  postApiV1RunsByIdCancel,
  postApiV1RunsByIdFill,
  getApiV1RunsByIdCompleteness,
  getApiV1ProjectsByNameTimeline,
  getApiV1ProjectsByNameHistory,
  getApiV1History,
  getApiV1ProjectsByNameSnapshots,
  getApiV1ProjectsByNameSnapshotsDiff,
  // Analytics
  getApiV1ProjectsByNameAnalyticsMetrics,
  getApiV1ProjectsByNameAnalyticsCompetitors,
  getApiV1ProjectsByNameAnalyticsGaps,
  getApiV1ProjectsByNameAnalyticsSources,
  // Settings / snapshot / telemetry
  getApiV1Settings,
  putApiV1SettingsBing,
  putApiV1SettingsGoogle,
  getApiV1SettingsSeo,
  putApiV1SettingsSeo,
  putApiV1SettingsProvidersByName,
  getApiV1SettingsProvidersByName,
  deleteApiV1SettingsProvidersByName,
  postApiV1SettingsProvidersReload,
  postApiV1SettingsProvidersByNameTest,
  postApiV1Snapshot,
  getApiV1Telemetry,
  putApiV1Telemetry,
  postApiV1Feedback,
  // API key management
  getApiV1Keys,
  getApiV1KeysSelf,
  postApiV1Keys,
  postApiV1KeysByIdRevoke,
  // Account management
  getApiV1Users,
  postApiV1Users,
  deleteApiV1UsersByName,
  getApiV1UsersInvitations,
  postApiV1UsersInvitations,
  deleteApiV1UsersInvitationsById,
  // Schedules / notifications
  getApiV1ProjectsByNameSchedule,
  putApiV1ProjectsByNameSchedule,
  deleteApiV1ProjectsByNameSchedule,
  getApiV1ProjectsByNameNotifications,
  postApiV1ProjectsByNameNotifications,
  deleteApiV1ProjectsByNameNotificationsById,
  patchApiV1ProjectsByNameNotificationsById,
  postApiV1ProjectsByNameNotificationsByIdTest,
  // Locations
  getApiV1ProjectsByNameLocations,
  postApiV1ProjectsByNameLocations,
  deleteApiV1ProjectsByNameLocationsByLabel,
  putApiV1ProjectsByNameLocationsDefault,
  // Google connections
  postApiV1ProjectsByNameGoogleConnect,
  getApiV1ProjectsByNameGoogleConnections,
  deleteApiV1ProjectsByNameGoogleConnectionsByType,
  getApiV1ProjectsByNameGoogleConnectionsByTypeSignIns,
  postApiV1ProjectsByNameGoogleConnectionsByTypeReuse,
  getApiV1ProjectsByNameGoogleProperties,
  putApiV1ProjectsByNameGoogleConnectionsByTypeProperty,
  putApiV1ProjectsByNameGoogleConnectionsByTypeSitemap,
  // Google Marketing (Google Ads + Google Tag Manager)
  getApiV1ProjectsByNameGoogleAdsStatus,
  postApiV1ProjectsByNameGoogleAdsOauthConnect,
  getApiV1ProjectsByNameGoogleAdsCustomers,
  putApiV1ProjectsByNameGoogleAdsSelection,
  postApiV1ProjectsByNameGoogleAdsSync,
  getApiV1ProjectsByNameConversionTrackingOptions,
  getApiV1ProjectsByNameGoogleAdsPerformance,
  getApiV1ProjectsByNameGoogleAdsSnapshots,
  getApiV1ProjectsByNameGoogleAdsSnapshotsBySnapshotId,
  deleteApiV1ProjectsByNameGoogleAdsConnection,
  getApiV1ProjectsByNameGtmStatus,
  postApiV1ProjectsByNameGtmOauthConnect,
  getApiV1ProjectsByNameGtmAccounts,
  getApiV1ProjectsByNameGtmAccountsByAccountIdContainers,
  getApiV1ProjectsByNameGtmAccountsByAccountIdContainersByContainerIdWorkspaces,
  putApiV1ProjectsByNameGtmSelection,
  postApiV1ProjectsByNameGtmSync,
  getApiV1ProjectsByNameGtmSnapshots,
  getApiV1ProjectsByNameGtmSnapshotsBySnapshotId,
  deleteApiV1ProjectsByNameGtmConnection,
  getApiV1ProjectsByNameConversionTrackingContracts,
  postApiV1ProjectsByNameConversionTrackingContracts,
  getApiV1ProjectsByNameConversionTrackingContractsByContractId,
  putApiV1ProjectsByNameConversionTrackingContractsByContractId,
  deleteApiV1ProjectsByNameConversionTrackingContractsByContractId,
  getApiV1ProjectsByNameConversionTrackingContractsByContractIdIntegrity,
  // Google Business Profile
  getApiV1ProjectsByNameGbpAccounts,
  postApiV1ProjectsByNameGbpLocationsDiscover,
  getApiV1ProjectsByNameGbpLocations,
  putApiV1ProjectsByNameGbpLocationsByLocationNameSelection,
  deleteApiV1ProjectsByNameGbpConnection,
  postApiV1ProjectsByNameAdsConnect,
  postApiV1ProjectsByNameAdsSync,
  deleteApiV1ProjectsByNameAdsConnection,
  getApiV1ProjectsByNameAdsStatus,
  getApiV1ProjectsByNameAdsAccount,
  getApiV1ProjectsByNameAdsGeoSearch,
  getApiV1ProjectsByNameAdsConversionsPixels,
  getApiV1ProjectsByNameAdsConversionsEventSettings,
  getApiV1ProjectsByNameAdsCampaigns,
  getApiV1ProjectsByNameAdsInsights,
  getApiV1ProjectsByNameAdsSummary,
  getApiV1ProjectsByNameAdsDeliveryDiagnostics,
  getApiV1ProjectsByNameAdsLiveDelivery,
  getApiV1ProjectsByNameAdsOperations,
  getApiV1ProjectsByNameAdsOperationsByOperationKey,
  postApiV1ProjectsByNameAdsOperationsByOperationKeyReconcile,
  postApiV1ProjectsByNameAdsOperationsByOperationKeyResumeActivation,
  postApiV1ProjectsByNameAdsActivationGrants,
  postApiV1ProjectsByNameAdsActivationGrantsByGrantIdRevoke,
  postApiV1ProjectsByNameAdsFiles,
  postApiV1ProjectsByNameAdsCampaigns,
  postApiV1ProjectsByNameAdsCampaignsById,
  postApiV1ProjectsByNameAdsCampaignsByIdActivateTree,
  postApiV1ProjectsByNameAdsCampaignsByIdPause,
  postApiV1ProjectsByNameAdsAdGroups,
  postApiV1ProjectsByNameAdsAdGroupsById,
  postApiV1ProjectsByNameAdsAdGroupsByIdPause,
  postApiV1ProjectsByNameAdsAds,
  postApiV1ProjectsByNameAdsAdsById,
  postApiV1ProjectsByNameAdsAdsByIdPause,
  postApiV1ProjectsByNameGbpSync,
  getApiV1ProjectsByNameGbpMetrics,
  getApiV1ProjectsByNameGbpKeywords,
  getApiV1ProjectsByNameGbpPlaceActions,
  getApiV1ProjectsByNameGbpLodging,
  getApiV1ProjectsByNameGbpAttributes,
  getApiV1ProjectsByNameGbpPlaces,
  getApiV1ProjectsByNameGbpReviews,
  getApiV1ProjectsByNameGbpSummary,
  // GSC
  postApiV1ProjectsByNameGoogleGscSync,
  getApiV1ProjectsByNameGoogleGscAiPerformance,
  getApiV1ProjectsByNameGoogleGscReport,
  getApiV1ProjectsByNameGoogleGscPerformance,
  getApiV1ProjectsByNameGoogleGscPerformanceDaily,
  getApiV1ProjectsByNameGoogleGscTopPages,
  getApiV1ProjectsByNameBingLinkHistory,
  getApiV1ProjectsByNameGoogleGscAiPages,
  getApiV1ProjectsByNameGoogleGscSurfaces,
  getApiV1ProjectsByNameGoogleGscQueryTotals,
  getApiV1ProjectsByNameGoogleGscQueryPages,
  postApiV1ProjectsByNameGoogleGscInspect,
  getApiV1ProjectsByNameGoogleGscInspections,
  getApiV1ProjectsByNameGoogleGscRichResultIssues,
  getApiV1ProjectsByNameGoogleGscDeindexed,
  getApiV1ProjectsByNameGoogleGscCoverage,
  getApiV1ProjectsByNameGoogleGscCoverageHistory,
  postApiV1ProjectsByNameGoogleGscInspectSitemap,
  getApiV1ProjectsByNameGoogleGscSitemaps,
  postApiV1ProjectsByNameGoogleGscDiscoverSitemaps,
  postApiV1ProjectsByNameGoogleGscSitemapsSubmit,
  // Google Indexing
  postApiV1ProjectsByNameGoogleIndexingRequest,
  // Bing
  postApiV1ProjectsByNameBingConnect,
  postApiV1ProjectsByNameBingOauthConnect,
  deleteApiV1ProjectsByNameBingDisconnect,
  getApiV1ProjectsByNameBingStatus,
  getApiV1ProjectsByNameBingSites,
  postApiV1ProjectsByNameBingSetSite,
  getApiV1ProjectsByNameBingCoverage,
  getApiV1ProjectsByNameBingCoverageHistory,
  getApiV1ProjectsByNameBingInspections,
  postApiV1ProjectsByNameBingInspectUrl,
  postApiV1ProjectsByNameBingInspectSitemap,
  postApiV1ProjectsByNameBingRequestIndexing,
  getApiV1ProjectsByNameBingPerformance,
  // CDP
  getApiV1CdpStatus,
  postApiV1CdpScreenshot,
  getApiV1ProjectsByNameRunsByRunIdBrowserDiff,
  // GA4
  postApiV1ProjectsByNameGaConnect,
  deleteApiV1ProjectsByNameGaDisconnect,
  getApiV1ProjectsByNameGaProperties,
  getApiV1ProjectsByNameGaStatus,
  getApiV1ProjectsByNameGaMeasurementAnalysis,
  getApiV1ProjectsByNameGaSearchLandingPages,
  postApiV1ProjectsByNameGaSync,
  getApiV1ProjectsByNameGaTraffic,
  getApiV1ProjectsByNameGaCoverage,
  getApiV1ProjectsByNameGaAiReferralHistory,
  getApiV1ProjectsByNameGaAiReferralDaily,
  getApiV1ProjectsByNameGaSocialReferralHistory,
  getApiV1ProjectsByNameGaSocialReferralTrend,
  getApiV1ProjectsByNameGaAttributionTrend,
  getApiV1ProjectsByNameGaSessionHistory,
  getApiV1ProjectsByNameGaOverview,
  // Traffic
  postApiV1ProjectsByNameTrafficConnectCloudRun,
  postApiV1ProjectsByNameTrafficConnectWordpress,
  postApiV1ProjectsByNameTrafficConnectVercel,
  postApiV1ProjectsByNameTrafficConnectCloudflare,
  postApiV1ProjectsByNameTrafficSourcesByIdActivate,
  postApiV1ProjectsByNameTrafficSourcesByIdSync,
  postApiV1ProjectsByNameTrafficSourcesByIdBackfill,
  postApiV1ProjectsByNameTrafficSourcesByIdReset,
  postApiV1ProjectsByNameTrafficSourcesByIdDeclareGap,
  postApiV1ProjectsByNameTrafficImport,
  getApiV1ProjectsByNameTrafficSources,
  getApiV1ProjectsByNameTrafficStatus,
  getApiV1ProjectsByNameTrafficSourcesById,
  getApiV1ProjectsByNameTrafficEvents,
  getApiV1ProjectsByNameTrafficPages,
  // Discovery
  postApiV1ProjectsByNameDiscoverRun,
  getApiV1ProjectsByNameDiscoverSessions,
  getApiV1ProjectsByNameDiscoverSessionsById,
  getApiV1ProjectsByNameDiscoverSessionsByIdHarvest,
  getApiV1ProjectsByNameDiscoverSessionsByIdPromote,
  postApiV1ProjectsByNameResearchRuns,
  postApiV1ProjectsByNameResearchBatches,
  getApiV1ProjectsByNameResearchRuns,
  getApiV1ProjectsByNameResearchRunsByRunId,
  postApiV1ProjectsByNameDiscoverSessionsByIdPromote,
  // Agent Readiness (site-audit)
  getApiV1ProjectsByNameAgentReadiness,
  getApiV1ProjectsByNameAgentReadinessPages,
  getApiV1ProjectsByNameAgentReadinessIssues,
  getApiV1ProjectsByNameAgentReadinessIssuesByIssueIdPages,
  getApiV1ProjectsByNameAgentReadinessTrend,
  getApiV1ProjectsByNameAgentReadinessCrawl,
  getApiV1ProjectsByNameAgentReadinessChanges,
  getApiV1ProjectsByNameAgentReadinessCrawlPages,
  getApiV1ProjectsByNameAgentReadinessCrawlPagesAudit,
  getApiV1ProjectsByNameAgentReadinessStructure,
  getApiV1ProjectsByNameAgentReadinessPath,
  getApiV1ProjectsByNameAgentReadinessSubgraph,
  getApiV1ProjectsByNameAgentReadinessInternalLinks,
  getApiV1ProjectsByNameAgentReadinessInternalLinksNeighbors,
  getApiV1ProjectsByNameAgentReadinessDeadLinks,
  getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgress,
  postApiV1ProjectsByNameAgentReadinessRuns,
  // Webflow
  deleteApiV1ProjectsByNameWebflowDisconnect,
  getApiV1ProjectsByNameWebflowStatus,
  getApiV1ProjectsByNameWebflowOnboard,
  postApiV1ProjectsByNameWebflowConnect,
  postApiV1ProjectsByNameWebflowItemsByItemIdPublish,
  postApiV1ProjectsByNameWebflowItemsByItemIdUnpublish,
  postApiV1ProjectsByNameWebflowAssetsUpload,
  postApiV1ProjectsByNameWebflowOnboard,
  getApiV1ProjectsByNameWebflowChanges,
  getApiV1ProjectsByNameWebflowSeoContext,
  postApiV1ProjectsByNameWebflowSync,
  getApiV1ProjectsByNameWebflowSeoPage,
  getApiV1ProjectsByNameWebflowAssets,
  getApiV1ProjectsByNameWebflowCollections,
  getApiV1ProjectsByNameWebflowInventory,
  getApiV1ProjectsByNameWebflowItems,
  getApiV1ProjectsByNameWebflowItemsByItemId,
  postApiV1ProjectsByNameWebflowItems,
  patchApiV1ProjectsByNameWebflowItemsByItemId,
  getApiV1ProjectsByNameWebflowItemsByItemIdPreview,
  getApiV1ProjectsByNameWebflowItemsByItemIdSchemaCheck,
  getApiV1ProjectsByNameWebflowPages,
  getApiV1ProjectsByNameWebflowPagesByPageId,
  postApiV1ProjectsByNameWebflowPageMeta,
  postApiV1ProjectsByNameWebflowPageMetaPreview,
  // WordPress
  postApiV1ProjectsByNameWordpressConnect,
  deleteApiV1ProjectsByNameWordpressDisconnect,
  getApiV1ProjectsByNameWordpressStatus,
  getApiV1ProjectsByNameWordpressPages,
  getApiV1ProjectsByNameWordpressPage,
  getApiV1ProjectsByNameWordpressPosts,
  getApiV1ProjectsByNameWordpressPostsById,
  postApiV1ProjectsByNameWordpressPosts,
  patchApiV1ProjectsByNameWordpressPostsById,
  postApiV1ProjectsByNameWordpressMedia,
  postApiV1ProjectsByNameWordpressPages,
  putApiV1ProjectsByNameWordpressPage,
  postApiV1ProjectsByNameWordpressPageMeta,
  postApiV1ProjectsByNameWordpressPagesMetaBulk,
  getApiV1ProjectsByNameWordpressSchema,
  postApiV1ProjectsByNameWordpressSchemaManual,
  postApiV1ProjectsByNameWordpressSchemaDeploy,
  getApiV1ProjectsByNameWordpressSchemaStatus,
  postApiV1ProjectsByNameWordpressOnboard,
  getApiV1ProjectsByNameWordpressLlmsTxt,
  postApiV1ProjectsByNameWordpressLlmsTxtManual,
  getApiV1ProjectsByNameWordpressAudit,
  getApiV1ProjectsByNameWordpressDiff,
  getApiV1ProjectsByNameWordpressStagingStatus,
  postApiV1ProjectsByNameWordpressStagingPush,
  // Insights
  getApiV1ProjectsByNameInsights,
  getApiV1ProjectsByNameInsightsById,
  postApiV1ProjectsByNameInsightsByIdDismiss,
  // Content / health / search / doctor / citation visibility
  getApiV1ProjectsByNameContentTargets,
  getApiV1ProjectsByNameContentSources,
  getApiV1ProjectsByNameContentGaps,
  getApiV1ProjectsByNameContentDismissals,
  postApiV1ProjectsByNameContentDismissals,
  deleteApiV1ProjectsByNameContentDismissalsByTargetRef,
  getApiV1ProjectsByNameContentDomainClassifications,
  getApiV1ProjectsByNameContentRecommendationsByTargetRefAnalysis,
  getApiV1ProjectsByNameContentRecommendationsByTargetRefBrief,
  postApiV1ProjectsByNameContentRecommendationsByTargetRefBrief,
  getApiV1ProjectsByNameHealthLatest,
  getApiV1ProjectsByNameHealthHistory,
  getApiV1ProjectsByNameCitationsVisibility,
  getApiV1ProjectsByNameCitationsUrls,
  getApiV1ProjectsByNameCitationsSocial,
  postApiV1ProjectsByNameCitationsSocialLookup,
  getApiV1ProjectsByNameSourceOwners,
  postApiV1ProjectsByNameSourceOwners,
  deleteApiV1ProjectsByNameSourceOwners,
  getApiV1ProjectsByNameVisibilityStats,
  getApiV1ProjectsByNameVisibilityCompare,
  getApiV1Doctor,
  getApiV1ProjectsByNameDoctor,
  // Backlinks
  getApiV1BacklinksStatus,
  postApiV1BacklinksInstall,
  postApiV1BacklinksSyncs,
  getApiV1BacklinksLatestRelease,
  getApiV1BacklinksSyncsLatest,
  getApiV1BacklinksSyncs,
  getApiV1BacklinksReleases,
  deleteApiV1BacklinksCacheByRelease,
  postApiV1ProjectsByNameBacklinksExtract,
  getApiV1ProjectsByNameBacklinksSummary,
  getApiV1ProjectsByNameBacklinksDomains,
  getApiV1ProjectsByNameBacklinksHistory,
  getApiV1ProjectsByNameBacklinksSources,
  getApiV1ProjectsByNameMeasurementPlan,
  postApiV1ProjectsByNameMeasurementPlanCompilePreview,
  postApiV1ProjectsByNameMeasurementPlanDiffPreview,
  postApiV1ProjectsByNameMeasurementPlanSegmentsByStableKeyRetire,
  putApiV1ProjectsByNameMeasurementPlan,
  getApiV1ProjectsByNameMeasurementPlanVersions,
  getApiV1ProjectsByNameMeasurementPlanVersionsByRevision,
  postApiV1ProjectsByNameMeasurementDiscovery,
  getApiV1ProjectsByNameMeasurementReport,
  getApiV1ProjectsByNameMeasurementSetup,
  getApiV1ProjectsByNameMeasurementPropertyEvidence,
  getApiV1ProjectsByNameMeasurementPortfolioSummary,
  getApiV1ProjectsByNameMeasurementPropertyQuestions,
  getApiV1ProjectsByNameMeasurementQuestionResult,
  getApiV1ProjectsByNameMeasurementPropertyCompetitors,
  getApiV1ProjectsByNameMeasurementChanges,
  getApiV1ProjectsByNameMeasurementDataQuality,
  getApiV1ProjectsByNameMeasurementPlanDraft,
  getApiV1ProjectsByNameMeasurementPlanDraftTargets,
  getApiV1ProjectsByNameMeasurementPlanDraftAssignments,
  getApiV1ProjectsByNameMeasurementPlanDraftGroups,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsCreate,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsImportSitemap,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsApplySitemapSelection,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertTarget,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsRenameTarget,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsConfirmTargetNames,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsMergeTargets,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsExcludeTarget,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsRebindTarget,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyAssignments,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsPreviewAssignments,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsReplaceAssignments,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyPairedAssignments,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsPreviewRouteMarkets,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsRouteMarkets,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveAssignment,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsClearAssignments,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsClassifyAssignments,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertGroup,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertMarket,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveGroup,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsPreviewGroupMembership,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyGroupMembership,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertCompetitor,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveCompetitor,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsCompilePreview,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsDiffPreview,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsPublish,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsDiscard,
  postApiV1ProjectsByNameMeasurementPlanActionsDeactivate,
  getApiV1ProjectsByNameMeasurementOverview,
  getApiV1ProjectsByNameMeasurementQuerySets,
  getApiV1ProjectsByNameMeasurementQuerySetsBySetId,
  putApiV1ProjectsByNameMeasurementQuerySetsBySetId,
  deleteApiV1ProjectsByNameMeasurementQuerySetsBySetId,
  getApiV1ProjectsByNameMeasurementQueryTemplates,
  putApiV1ProjectsByNameMeasurementQueryTemplatesByTemplateId,
  deleteApiV1ProjectsByNameMeasurementQueryTemplatesByTemplateId,
  postApiV1ProjectsByNameMeasurementQueryTemplatesByTemplateIdApply,
  type GetApiV1ProjectsByNameMeasurementPlanDraftTargetsResponse,
  type GetApiV1ProjectsByNameMeasurementPlanDraftAssignmentsResponse,
  type GetApiV1ProjectsByNameMeasurementPlanDraftGroupsResponse,
  type GetApiV1ProjectsByNameMeasurementQuerySetsResponse,
  type GetApiV1ProjectsByNameMeasurementQueryTemplatesResponse,
  type PostApiV1ProjectsByNameMeasurementPlanDraftActionsDiscardResponse,
  type PostApiV1ProjectsByNameMeasurementPlanActionsDeactivateResponse,
} from '@canonry/canonry-api-client'
import {
  CANONRY_NPM_PACKAGE_URL,
  compareSemver,
  describeError,
  isInstallMethod,
  isStrictSemver,
  upgradeCommandFor,
  type InstallMethod,
} from '@canonry/canonry-contracts'

/** A newer published canonry, as the connected server reports it on `/health`. */
export interface ServerUpdateAvailable {
  current: string
  latest: string
  installMethod: InstallMethod
  /** Built locally from `installMethod`; never the server's text. */
  upgradeCommand: string
  url: string
}

/**
 * Validate `/health`'s `updateAvailable`. Only the two versions (strict semver)
 * and the install method (closed enum) are taken from the server; the upgrade
 * command and URL are rebuilt locally. `canonry-mcp` places this notice in its
 * initialize instructions, which clients load into the system prompt, so a
 * server must not be able to put free text, such as a shell command, there.
 * A missing `installMethod` (older servers) means npm.
 */
export function parseServerUpdateAvailable(value: unknown): ServerUpdateAvailable | null {
  if (!value || typeof value !== 'object') return null
  const { current, latest, installMethod } = value as Record<string, unknown>
  // 32 chars covers any real release; the cap keeps the MCP instructions,
  // which append this notice last, under the 2KB clients truncate at.
  if (typeof current !== 'string' || current.length > 32 || !isStrictSemver(current)) return null
  if (typeof latest !== 'string' || latest.length > 32 || !isStrictSemver(latest)) return null
  if (compareSemver(latest, current) <= 0) return null
  const method = installMethod === undefined ? 'npm' : installMethod
  if (!isInstallMethod(method)) return null
  return { current, latest, installMethod: method, upgradeCommand: upgradeCommandFor(method), url: CANONRY_NPM_PACKAGE_URL }
}

export type { BrandMetricsDto, GapAnalysisDto, SourceBreakdownDto, AuditLogEntry, CompetitorDto, KeywordDto, QueryDto }

/** Settings response from GET /settings. */
export type SettingsDto = import('@canonry/canonry-contracts').SettingsDto

/** Apply response */
export type ApplyResultDto = ProjectDto
export type ApplyPreviewDto = import('@canonry/canonry-contracts').ApplyPreviewDto

export interface ProjectDeletePreviewDto {
  project: { id: string; name: string }
  cascadeRows: {
    queries: number
    competitors: number
    runs: number
    snapshots: number
    insights: number
  }
  detachedRows: {
    auditLog: number
  }
}

export interface QueriesReplacePreviewDto {
  project: { id: string; name: string }
  current: string[]
  proposed: string[]
  /**
   * `merged`: stored queries that differ from a kept one only in case or
   * spaces, which the replace folds into it with their snapshots.
   * `respelled`: kept queries stored in the spelling sent. Both absent from
   * an older server.
   */
  diff: {
    added: string[]
    removed: string[]
    unchanged: string[]
    merged?: Array<{ query: string; into: string }>
    respelled?: Array<{ from: string; to: string }>
  }
  snapshotImpact: { affectedQueries: number; snapshotsDetached: number }
}

/** @deprecated Use `TelemetryStatusDto` from `@canonry/canonry-contracts`. */
export type TelemetryDto = TelemetryStatusDto

/** Aero transcript response from GET /projects/{name}/agent/transcript. Loose shape — messages are pi-agent-core `AgentMessage` union types which we don't re-export here. */
export interface AgentTranscriptDto {
  conversationId?: string | null
  isStreaming?: boolean
  messages: Array<{ role: string; content: unknown; timestamp?: number; [k: string]: unknown }>
  modelProvider: string | null
  modelId: string | null
  updatedAt: string | null
}

export interface TimelineDto {
  query: string
  runs: {
    runId: string
    createdAt: string
    /** The query's state across the run's answers; `not-measured` only when none carries sources. */
    citationState: CitationState
    /** `not-measured` for such a run; `lost`/`emerging` compare measured runs only. */
    transition: ComputedTransition
  }[]
}

/** Export DTO */
export interface ExportDto extends ProjectConfigExport {
  results?: unknown
}

export type { CdpScreenshotResultDto, CdpStatusDto } from '@canonry/canonry-contracts'

/** Response shape of POST /projects/:name/discover/run */
export interface DiscoveryRunStartResponse {
  runId: string
  sessionId: string
  status: 'running'
  /**
   * True when the request landed on an already-in-flight session for the same
   * project + ICP. Returned IDs point at the existing session; no new
   * orchestrator run was kicked off and the caller's `dedupThreshold` /
   * `maxProbes` were ignored. Issue #498.
   */
  consolidated: boolean
}

/**
 * Create an ApiClient using the loaded config.
 * This is the canonical way to get a client — it ensures basePath and env var
 * overrides (CANONRY_PORT, CANONRY_BASE_PATH) are always incorporated.
 *
 * When no basePath is configured locally (config.yaml or CANONRY_BASE_PATH env),
 * the client will auto-discover it from the server's /health endpoint on the
 * first API call.
 */
export interface ApiClientOptions {
  /**
   * Send every request this client makes through this fetch: the generated
   * SDK's calls and its own (the base-path probe, streams, exports and the
   * update check). For authenticated in-process requests.
   */
  fetch?: typeof fetch
  skipProbe?: boolean
  /** Enforce stored evidence only for this client, independently of process flags. */
  storedOnly?: boolean
  /** Cancel every request when the owning serving unit ends. */
  signal?: AbortSignal
  /** A short, token-safe client identity (for example, `canonry-mcp`). */
  clientName?: string
  /** A bounded opaque operator/session correlation value. */
  actorSession?: string
  /** Usage-telemetry label for the interface this client serves. Defaults to `cli`; `system` is the server's scheduler. Never identity. */
  surface?: OutcomeSurface
}

/** Per-call usage labels, e.g. the MCP tool that issued the requests. */
export interface UsageTags {
  /** Cancellation belongs to this call, including clients reused by legacy sessions. */
  signal?: AbortSignal
  mcpTool?: string
  mcpCall?: string
  mcpClient?: string
}

const usageTagStore = new AsyncLocalStorage<UsageTags>()

/**
 * Run `fn` with usage labels attached to every API request it makes through an
 * `ApiClient`. Scoped by AsyncLocalStorage, so concurrent tool calls never
 * borrow each other's labels. A client without tagging support (a test double)
 * just runs `fn`.
 */
export function runWithUsageTags<T>(client: unknown, tags: UsageTags, fn: () => Promise<T>): Promise<T> {
  if (!(client instanceof ApiClient)) return fn()
  return usageTagStore.run(tags, fn)
}

/** Classify a request before the HTTP client can open a socket. */
export function classifyStoredOnlyRequest(method: string, url: string): { operation: string; access: ReturnType<typeof operationAccess> } {
  const operation = matchOperationTemplate(method, url)
  const separator = operation.indexOf(' ')
  return {
    operation,
    access: operationAccess(operation.slice(0, separator), operation.slice(separator + 1), OperationAccesses.live),
  }
}

function storedOnlyRequestHeaders(method: string, url: string, storedOnly = false): Record<string, string> {
  if (!storedOnly && !['1', 'true'].includes((process.env.CANONRY_STORED_ONLY ?? '').toLowerCase())) return {}
  const { operation, access } = classifyStoredOnlyRequest(method, url)
  if (access !== OperationAccesses.stored) {
    throw new CliError({
      code: 'STORED_ONLY_REFUSED',
      message: `Stored-only mode refuses ${access} operation ${operation}`,
      details: { operation, access },
      exitCode: EXIT_USER_ERROR,
    })
  }
  return { [STORED_ONLY_HEADER]: '1' }
}

function storedOnlyProbeHeaders(storedOnly = false): Record<string, string> {
  return storedOnly || ['1', 'true'].includes((process.env.CANONRY_STORED_ONLY ?? '').toLowerCase())
    ? { [STORED_ONLY_HEADER]: '1' }
    : {}
}

const SAFE_CLIENT_NAME = /^\w[\w./-]{0,127}$/
const SAFE_ACTOR_SESSION = /^\w[\w.:-]{0,127}$/

function safeClientName(value: string | undefined): string {
  return value && SAFE_CLIENT_NAME.test(value) ? value : `canonry-cli/${PACKAGE_VERSION}`
}

function safeActorSession(value: string | undefined): string | undefined {
  return value && SAFE_ACTOR_SESSION.test(value) ? value : undefined
}

export function createApiClient(opts: ApiClientOptions = {}): ApiClient {
  const config = loadConfig()
  // basePath is already resolved if configured in config.yaml or env var.
  // Also treat an explicitly-set CANONRY_BASE_PATH (even empty) as resolved,
  // since the user is deliberately controlling the value.
  const basePathResolved = !!config.basePath || 'CANONRY_BASE_PATH' in process.env
  return new ApiClient(config.apiUrl, config.apiKey, { ...opts, skipProbe: basePathResolved || opts.skipProbe })
}

/**
 * Shape returned by the generated SDK operations. The SDK never throws on
 * non-2xx responses — it returns `{ data, error, request, response }` and lets
 * the caller decide. `invoke()` consumes this shape and throws `CliError`.
 *
 * `data` is typed `unknown` deliberately: routes whose spec used
 * `looseObjectSchema` or `rawJsonResponse` generate `{ [k: string]: unknown }`
 * data types, which don't match the hand-written DTOs every ApiClient method
 * declares. The `as TData` cast inside `invoke()` widens that back. Once the
 * spec registers proper schemas for every route, this can tighten back to
 * `data?: TData`.
 */
type SdkResult = {
  data?: unknown
  error?: unknown
  request?: Request
  response?: Response
}

type MeasurementPlanDraftCreateRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsCreate>[0]['body']
type MeasurementPlanDraftImportSitemapRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsImportSitemap>[0]['body']
type MeasurementPlanDraftApplySitemapSelectionRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsApplySitemapSelection>[0]['body']
type MeasurementPlanDraftUpsertTargetRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertTarget>[0]['body']
type MeasurementPlanDraftRenameTargetRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsRenameTarget>[0]['body']
type MeasurementPlanDraftConfirmTargetNamesRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsConfirmTargetNames>[0]['body']
type MeasurementPlanDraftMergeTargetsRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsMergeTargets>[0]['body']
type MeasurementPlanDraftExcludeTargetRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsExcludeTarget>[0]['body']
type MeasurementPlanDraftRebindTargetRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsRebindTarget>[0]['body']
type MeasurementPlanDraftApplyAssignmentsRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyAssignments>[0]['body']
type MeasurementPlanDraftApplyPairedAssignmentsRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyPairedAssignments>[0]['body']
type MeasurementPlanDraftRemoveAssignmentRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveAssignment>[0]['body']
type MeasurementPlanDraftClearAssignmentsRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsClearAssignments>[0]['body']
type MeasurementPlanDraftClassifyAssignmentsRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsClassifyAssignments>[0]['body']
type MeasurementPlanDraftUpsertGroupRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertGroup>[0]['body']
type MeasurementPlanDraftUpsertMarketRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertMarket>[0]['body']
type MeasurementPlanDraftRemoveGroupRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveGroup>[0]['body']
type MeasurementPlanDraftUpsertCompetitorRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertCompetitor>[0]['body']
type MeasurementPlanDraftRemoveCompetitorRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveCompetitor>[0]['body']
type MeasurementPlanDraftPublishRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanDraftActionsPublish>[0]['body']
type MeasurementPlanDeactivateRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementPlanActionsDeactivate>[0]['body']
type MeasurementQuerySetUpsertRequest = Parameters<typeof putApiV1ProjectsByNameMeasurementQuerySetsBySetId>[0]['body']
type MeasurementQueryTemplateUpsertRequest = Parameters<typeof putApiV1ProjectsByNameMeasurementQueryTemplatesByTemplateId>[0]['body']
type MeasurementQueryTemplateApplyRequest = Parameters<typeof postApiV1ProjectsByNameMeasurementQueryTemplatesByTemplateIdApply>[0]['body']

export class ApiClient {
  // Sentiment responses are read with the tolerant readers from contracts, so
  // a field, state or outcome added by a newer server is dropped or read
  // through instead of rejecting the response (see `sentiment-read.ts`).
  /** One page of query rows; follow `queryPage.nextCursor` as `queryCursor`. */
  async getSentiment(name: string, query: Partial<z.infer<typeof sentimentSummaryRequestSchema>> = {}): Promise<SentimentSummaryRead> {
    return sentimentSummaryReadSchema.parse(await this.invoke<unknown>(() => getApiV1ProjectsByNameSentiment({ client: this.heyClient, path: { name }, query })))
  }

  async getSentimentSettings(name: string): Promise<SentimentSettingsRead> {
    return sentimentSettingsReadSchema.parse(await this.invoke<unknown>(() => getApiV1ProjectsByNameSentimentSettings({ client: this.heyClient, path: { name } })))
  }

  async configureSentiment(name: string, body: z.infer<typeof sentimentSettingsUpdateSchema>): Promise<SentimentSettingsRead> {
    return sentimentSettingsReadSchema.parse(await this.invoke<unknown>(() => putApiV1ProjectsByNameSentimentSettings({ client: this.heyClient, path: { name }, body })))
  }

  async getSentimentEvidence(name: string, query: Partial<z.infer<typeof sentimentEvidenceRequestSchema>> = {}): Promise<SentimentEvidencePageRead> {
    return sentimentEvidencePageReadSchema.parse(await this.invoke<unknown>(() => getApiV1ProjectsByNameSentimentEvidence({ client: this.heyClient, path: { name }, query })))
  }

  async compareSentiment(name: string, query: z.infer<typeof sentimentCompareRequestSchema>): Promise<SentimentComparisonRead> {
    return sentimentComparisonReadSchema.parse(await this.invoke<unknown>(() => getApiV1ProjectsByNameSentimentCompare({ client: this.heyClient, path: { name }, query })))
  }

  async previewSentimentBackfill(name: string, query: SentimentBackfillSelection): Promise<SentimentBackfillPreviewRead> {
    return sentimentBackfillPreviewReadSchema.parse(await this.invoke<unknown>(() => getApiV1ProjectsByNameSentimentBackfillPreview({ client: this.heyClient, path: { name }, query })))
  }

  async submitSentimentBackfill(name: string, body: z.infer<typeof sentimentBackfillRequestSchema>): Promise<SentimentJobRead> {
    return sentimentJobReadSchema.parse(await this.invoke<unknown>(() => postApiV1ProjectsByNameSentimentBackfills({ client: this.heyClient, path: { name }, body })))
  }

  async listSentimentJobs(name: string): Promise<SentimentJobsRead> {
    return sentimentJobsReadSchema.parse(await this.invoke<unknown>(() => getApiV1ProjectsByNameSentimentJobs({ client: this.heyClient, path: { name } })))
  }

  /** One page of attempt receipts, newest first; follow `nextAttemptCursor` as `attemptCursor`. */
  async getSentimentJob(name: string, jobId: string, query: Partial<z.infer<typeof sentimentJobRequestSchema>> = {}): Promise<SentimentJobRead> {
    return sentimentJobReadSchema.parse(await this.invoke<unknown>(() => getApiV1ProjectsByNameSentimentJobsByJobId({ client: this.heyClient, path: { name, jobId }, query })))
  }

  private originUrl: string
  private apiKey: string
  private probePromise: Promise<void> | null = null
  private probeSkipped: boolean
  private readonly storedOnly: boolean
  private readonly signal?: AbortSignal
  private heyClient: Client
  /** Every request goes through this: the injected fetch, or the global one at call time. */
  private readonly transport: typeof fetch
  private readonly requestHeaders: Record<string, string>
  /** Tracks the base URL most recently applied to `heyClient` so probe-driven updates only re-configure when something actually changed. */
  private heyClientBaseUrl: string

  constructor(baseUrl: string, apiKey: string, opts?: ApiClientOptions) {
    this.originUrl = baseUrl.replace(/\/$/, '')
    this.apiKey = apiKey
    this.probeSkipped = opts?.skipProbe ?? false
    this.transport = opts?.fetch ?? ((input, init) => fetch(input, init))
    this.storedOnly = opts?.storedOnly === true
    this.signal = opts?.signal
    this.heyClientBaseUrl = this.originUrl
    const actorSession = safeActorSession(opts?.actorSession)
    const surface = opts?.surface ?? 'cli'
    // A client the server builds for itself (hosted MCP, Aero) runs in the
    // server's environment: whichever agent launched `canonry serve` is not the
    // agent issuing these requests, so no env-detected agent is claimed.
    const serverHosted = surface === 'mcp-http' || surface === 'aero'
    this.requestHeaders = {
      authorization: `Bearer ${this.apiKey}`,
      'user-agent': safeClientName(opts?.clientName),
      ...(actorSession ? { 'x-canonry-actor-session': actorSession } : {}),
      [USAGE_TELEMETRY_HEADERS.surface]: surface,
      ...(serverHosted ? {} : { [USAGE_TELEMETRY_HEADERS.agent]: detectAgentRuntime(process.env) }),
    }
    this.heyClient = createHeyClient({ baseUrl: this.originUrl, apiKey: this.apiKey, headers: this.requestHeaders, fetch: opts?.fetch })
    this.heyClient.interceptors.request.use((request) => {
      for (const [key, value] of Object.entries(storedOnlyRequestHeaders(request.method, request.url.toString(), this.storedOnly))) request.headers.set(key, value)
      const tags = usageTagStore.getStore()
      if (tags?.mcpTool) request.headers.set(USAGE_TELEMETRY_HEADERS.mcpTool, tags.mcpTool)
      if (tags?.mcpCall) request.headers.set(USAGE_TELEMETRY_HEADERS.mcpCall, tags.mcpCall)
      // clientInfo.name is free text from the MCP client. A non-Latin-1 or
      // control character would make Headers.set throw and fail the tool call.
      const mcpClient = normalizeAgentSlug(tags?.mcpClient)
      if (mcpClient) request.headers.set(USAGE_TELEMETRY_HEADERS.mcpClient, mcpClient)
      return this.signal || tags?.signal ? new Request(request, { signal: this.requestSignal(request.signal) }) : request
    })
  }

  /** Stop client-side polling promptly when the caller disconnects. */
  get activeSignal(): AbortSignal | undefined {
    return this.requestSignal()
  }

  private requestSignal(signal?: AbortSignal): AbortSignal | undefined {
    const signals = [this.signal, usageTagStore.getStore()?.signal, signal]
      .filter((entry): entry is AbortSignal => entry !== undefined)
    return signals.length > 1 ? AbortSignal.any(signals) : signals[0]
  }

  /**
   * On first API call, probe /health to auto-discover basePath when the user
   * hasn't configured one locally. This lets `canonry run` in a separate shell
   * discover that the server is running at e.g. /canonry/ without requiring
   * config.yaml edits or CANONRY_BASE_PATH in every shell.
   */
  private probeBasePath(): Promise<void> {
    if (this.probeSkipped) return Promise.resolve()
    if (!this.probePromise) {
      this.probePromise = (async () => {
        try {
          const origin = new URL(this.originUrl).origin
          const res = await this.transport(`${origin}/health`, {
            headers: storedOnlyProbeHeaders(this.storedOnly),
            signal: this.requestSignal(AbortSignal.timeout(2000)),
          })
          if (res.ok) {
            const body = (await res.json()) as { basePath?: string }
            if (body.basePath && typeof body.basePath === 'string') {
              const normalized = '/' + body.basePath.replace(/^\/|\/$/g, '')
              if (normalized !== '/') {
                this.originUrl = origin + normalized
              }
            }
          }
        } catch {
          // Health probe failed (server not reachable, timeout, etc.) —
          // proceed with the locally-configured URL. The actual API call
          // will surface its own connection error.
        }
      })()
    }
    return this.probePromise
  }

  /** Apply the probe's discovered base URL to `heyClient` if it changed since last call. */
  private refreshHeyClientBaseUrl(): void {
    if (this.originUrl !== this.heyClientBaseUrl) {
      this.heyClient.setConfig({ baseUrl: this.originUrl, headers: this.requestHeaders })
      this.heyClientBaseUrl = this.originUrl
    }
  }

  /**
   * Wrap a generated SDK call with probe, tracing, and CliError mapping.
   * The SDK returns `{ data?, error?, request, response }` — this turns that
   * into either the unwrapped data (success) or a thrown CliError.
   */
  private async invoke<TData>(call: () => Promise<SdkResult>): Promise<TData> {
    await this.probeBasePath()
    this.refreshHeyClientBaseUrl()

    const traceEnabled = process.env.CANONRY_TRACE === '1'
    const traceStart = traceEnabled ? Date.now() : 0

    let result: SdkResult & { request: Request; response: Response }
    try {
      const received = await call()
      if (!received.request || !received.response || received.error instanceof Error) {
        throw received.error ?? new Error('API request failed before receiving a response')
      }
      result = { ...received, request: received.request, response: received.response }
    } catch (err) {
      if (err instanceof CliError) throw err
      if (err instanceof InvalidPathParameterError) throw new CliError({ code: err.code, message: err.message })
      const msg = describeError(err)
      if (traceEnabled) {
        process.stderr.write(`[trace] (sdk-call) → ERROR (${Date.now() - traceStart}ms): ${msg}\n`)
      }
      if (isConnectionFailure(msg)) {
        throw new CliError({
          code: 'CONNECTION_ERROR',
          message: connectionFailureMessage(this.originUrl),
          exitCode: EXIT_SYSTEM_ERROR,
          details: { connectionUnavailable: true },
        })
      }
      throw new CliError({ code: 'CONNECTION_ERROR', message: msg, exitCode: EXIT_SYSTEM_ERROR })
    }

    if (traceEnabled) {
      const durMs = Date.now() - traceStart
      process.stderr.write(
        `[trace] ${result.request.method} ${redactRequestTarget(result.request.url)} → ${result.response.status} (${durMs}ms) access=${result.response.headers.get(OPERATION_ACCESS_HEADER) ?? 'unknown'}\n`,
      )
    }

    // Every operation routed through ApiClient is a JSON API operation. A
    // successful HTML document means a reverse-proxy or base-path miss fell
    // through to the dashboard SPA; don't let that masquerade as a connection
    // failure later when a command tries to read it as a DTO.
    const contentType = result.response.headers.get('content-type')
    if (result.response.ok && contentType?.toLowerCase().startsWith('text/html')) {
      throw new CliError({
        code: 'UNEXPECTED_RESPONSE_FORMAT',
        message:
          `Expected a JSON response from the canonry API at ${redactRequestTarget(result.request.url)}, ` +
          `but received ${contentType} (HTTP ${result.response.status}). ` +
          'Check the server URL and base path.',
        exitCode: EXIT_SYSTEM_ERROR,
        details: {
          requestUrl: redactRequestTarget(result.request.url),
          contentType,
          httpStatus: result.response.status,
        },
      })
    }

    if (result.error !== undefined && result.error !== null) {
      const errorObj =
        typeof result.error === 'object' &&
        'error' in result.error &&
        typeof (result.error as { error?: unknown }).error === 'object' &&
        (result.error as { error?: unknown }).error !== null
          ? (result.error as { error: { code?: string; message?: string; details?: Record<string, unknown> } }).error
          : null
      const msg = errorObj?.message
        ? String(errorObj.message)
        : `HTTP ${result.response.status}: ${result.response.statusText}`
      const code = errorObj?.code ? String(errorObj.code) : 'API_ERROR'
      throw new CliError({
        code,
        message: msg,
        exitCode: httpExitCode(result.response.status),
        details: httpErrorDetails(errorObj?.details, result.response),
      })
    }

    return result.data as TData
  }

  private measurementDraftMutationHeaders(idempotencyKey: string, etag?: string): {
    'Idempotency-Key': string
    'If-Match'?: string
  } {
    return {
      'Idempotency-Key': idempotencyKey,
      ...(etag === undefined ? {} : { 'If-Match': etag }),
    }
  }

  // ── Agent (canonry-local routes — SDK-typed since v4.50.0) ─────────────
  //
  // These endpoints live in `packages/canonry/src/agent/agent-routes.ts` and
  // are registered through `apiRoutes.registerAuthenticatedRoutes`, not the
  // shared `routeCatalog`. They appear in the OpenAPI spec only when the
  // caller passes `includeCanonryLocal: true` to `buildOpenApiDocument` —
  // which canonry's own server and the codegen both do, so they're in the
  // generated SDK and we route them through `invoke()` like every other
  // endpoint. The SSE `POST /agent/prompt` is intentionally not here — it
  // stays on `streamPost()` below since the SDK can't represent SSE cleanly.

  async listAgentConversations(project: string, query?: { offset?: number; limit?: number; q?: string }): Promise<AgentConversationList> {
    return this.invoke<AgentConversationList>(() => getApiV1ProjectsByNameAgentConversations({ client: this.heyClient, path: { name: project }, query }))
  }

  async getAgentConversation(project: string, id: string): Promise<AgentConversation> {
    return this.invoke<AgentConversation>(() => getApiV1ProjectsByNameAgentConversationsById({ client: this.heyClient, path: { name: project, id } }))
  }

  async createAgentConversation(project: string, id: string): Promise<AgentConversation> {
    return this.invoke<AgentConversation>(() => postApiV1ProjectsByNameAgentConversations({ client: this.heyClient, path: { name: project }, body: { id } }))
  }

  async resumeAgentConversation(project: string, id: string): Promise<AgentConversation> {
    return this.invoke<AgentConversation>(() => postApiV1ProjectsByNameAgentConversationsByIdResume({ client: this.heyClient, path: { name: project, id } }))
  }

  async deleteAgentConversation(project: string, id: string): Promise<AgentConversationDelete> {
    return this.invoke<AgentConversationDelete>(() => deleteApiV1ProjectsByNameAgentConversationsById({ client: this.heyClient, path: { name: project, id } }))
  }

  async getAgentTranscript(project: string): Promise<AgentTranscriptDto> {
    return this.invoke<AgentTranscriptDto>(() =>
      getApiV1ProjectsByNameAgentTranscript({ client: this.heyClient, path: { name: project } }),
    )
  }

  async resetAgentTranscript(project: string): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameAgentTranscript({ client: this.heyClient, path: { name: project } }),
    )
  }

  async listAgentProviders(project: string): Promise<AgentProvidersResponse> {
    return this.invoke<AgentProvidersResponse>(() =>
      getApiV1ProjectsByNameAgentProviders({ client: this.heyClient, path: { name: project } }),
    )
  }

  async listAgentMemory(project: string, opts?: { q?: string; limit?: number }): Promise<AgentMemoryListResponse> {
    const query = opts && (opts.q !== undefined || opts.limit !== undefined)
      ? { ...(opts.q !== undefined ? { q: opts.q } : {}), ...(opts.limit !== undefined ? { limit: opts.limit } : {}) }
      : undefined
    return this.invoke<AgentMemoryListResponse>(() =>
      getApiV1ProjectsByNameAgentMemory({ client: this.heyClient, path: { name: project }, ...(query ? { query } : {}) }),
    )
  }

  async setAgentMemory(
    project: string,
    body: AgentMemoryUpsertRequest,
  ): Promise<{ status: 'ok'; entry: AgentMemoryEntryDto }> {
    return this.invoke<{ status: 'ok'; entry: AgentMemoryEntryDto }>(() =>
      putApiV1ProjectsByNameAgentMemory({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async forgetAgentMemory(project: string, key: string): Promise<{ status: 'forgotten' | 'missing'; key: string }> {
    return this.invoke<{ status: 'forgotten' | 'missing'; key: string }>(() =>
      deleteApiV1ProjectsByNameAgentMemory({
        client: this.heyClient,
        path: { name: project },
        body: { key },
      }),
    )
  }

  /**
   * POST a request whose response body the caller intends to consume as a
   * stream (e.g. the Aero agent SSE endpoint). Shares the probe + auth +
   * structured-error behavior of `request()`; the caller reads `res.body`
   * and releases the response when done.
   */
  async streamPost(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    const candidateUrl = `${this.originUrl}/api/v1${path}`
    const storedOnlyHeaders = storedOnlyRequestHeaders('POST', candidateUrl, this.storedOnly)
    await this.probeBasePath()
    const url = `${this.originUrl}/api/v1${path}`
    const headers: Record<string, string> = {
      ...this.requestHeaders,
      ...storedOnlyHeaders,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    }

    let res: Response
    try {
      res = await this.transport(url, { method: 'POST', headers, body: JSON.stringify(body ?? {}),
        signal: this.requestSignal(signal) })
    } catch (err) {
      if (err instanceof CliError) throw err
      const msg = describeError(err)
      if (isConnectionFailure(msg)) {
        throw new CliError({
          code: 'CONNECTION_ERROR',
          message: connectionFailureMessage(this.originUrl),
          exitCode: EXIT_SYSTEM_ERROR,
        })
      }
      throw new CliError({ code: 'CONNECTION_ERROR', message: msg, exitCode: EXIT_SYSTEM_ERROR })
    }

    if (!res.ok || !res.body) {
      let errorBody: unknown
      try {
        errorBody = await res.json()
      } catch {
        errorBody = { error: { code: 'UNKNOWN', message: res.statusText } }
      }
      const errorObj =
        errorBody && typeof errorBody === 'object' && 'error' in errorBody && errorBody.error
          ? (errorBody.error as { code?: string; message?: string; details?: Record<string, unknown> })
          : null
      const msg = errorObj?.message ? String(errorObj.message) : `HTTP ${res.status}: ${res.statusText}`
      const code = errorObj?.code ? String(errorObj.code) : 'API_ERROR'
      throw new CliError({ code, message: msg, exitCode: httpExitCode(res.status), details: httpErrorDetails(errorObj?.details, res) })
    }

    return res
  }

  // ── Projects ────────────────────────────────────────────────────────────

  async createProject(body: ProjectCreateRequest): Promise<ProjectDto> {
    return this.invoke<ProjectDto>(() => postApiV1Projects({ client: this.heyClient, body }))
  }

  async putProject(name: string, body: ProjectUpsertRequest): Promise<ProjectDto> {
    return this.invoke<ProjectDto>(() =>
      putApiV1ProjectsByName({ client: this.heyClient, path: { name }, body: body as never }),
    )
  }

  async patchProject(name: string, body: ProjectPatchRequest): Promise<ProjectDto> {
    return this.invoke<ProjectDto>(() =>
      patchApiV1ProjectsByName({ client: this.heyClient, path: { name }, body: body as never }),
    )
  }

  async listProjects(): Promise<ProjectDto[]> {
    return this.invoke<ProjectDto[]>(() => getApiV1Projects({ client: this.heyClient }))
  }

  async getProject(name: string): Promise<ProjectDto> {
    return this.invoke<ProjectDto>(() => getApiV1ProjectsByName({ client: this.heyClient, path: { name } }))
  }

  /** The project's first-run setup status: both tracks and the server's next action. Stored reads only. */
  async getProjectSetup(name: string): Promise<ProjectSetupDto> {
    return this.invoke<ProjectSetupDto>(() => getApiV1ProjectsByNameSetup({ client: this.heyClient, path: { name } }))
  }

  async deleteProject(name: string): Promise<void> {
    await this.invoke<unknown>(() => deleteApiV1ProjectsByName({ client: this.heyClient, path: { name } }))
  }

  async previewProjectDelete(name: string): Promise<ProjectDeletePreviewDto> {
    return this.invoke<ProjectDeletePreviewDto>(() =>
      getApiV1ProjectsByNameDeletePreview({ client: this.heyClient, path: { name } }),
    )
  }

  async getMcpProfile(): Promise<McpProfileDto> {
    return this.invoke<McpProfileDto>(() => getApiV1McpProfile({ client: this.heyClient }))
  }

  /** Which stored evidence can answer a question about the project, for which dates. */
  async getAnswerability(project: string, query: AnswerabilityQuery = {}): Promise<AnswerabilityDto> {
    return this.invoke<AnswerabilityDto>(() => getApiV1ProjectsByNameAnswerability({
      client: this.heyClient,
      path: { name: project },
      query: { from: query.from, to: query.to, signals: query.signals?.join(',') },
    }))
  }

  async getStatus(opts?: { project?: string; problems?: boolean }): Promise<InstanceStatusDto> {
    return this.invoke<InstanceStatusDto>(() =>
      getApiV1Status({ client: this.heyClient, query: { project: opts?.project, problems: opts?.problems } }),
    )
  }

  async getExport(project: string, opts?: { includeSecrets?: boolean }): Promise<ExportDto> {
    return this.invoke<ExportDto>(() =>
      getApiV1ProjectsByNameExport({
        client: this.heyClient,
        path: { name: project },
        query: { includeSecrets: opts?.includeSecrets },
      }),
    )
  }

  async apply(config: ProjectConfig): Promise<ApplyResultDto> {
    return this.invoke<ApplyResultDto>(() => postApiV1Apply({ client: this.heyClient, body: config as never }))
  }

  async previewApply(config: ProjectConfig): Promise<ApplyPreviewDto> {
    return this.invoke<ApplyPreviewDto>(() => postApiV1ApplyPreview({ client: this.heyClient, body: config as never }))
  }

  async getProjectOverviews({ location, since }: { location?: string; since?: string }): Promise<ProjectOverviews> {
    return this.invoke<ProjectOverviews>(() =>
      getApiV1ProjectOverviews({ client: this.heyClient, query: { location, since } }))
  }

  async getProjectOverview(
    project: string,
    opts?: { location?: string; since?: string },
  ): Promise<ProjectOverviewDto> {
    return this.invoke<ProjectOverviewDto>(() =>
      getApiV1ProjectsByNameOverview({
        client: this.heyClient,
        path: { name: project },
        query: { location: opts?.location, since: opts?.since },
      }),
    )
  }

  async getProjectOverviewSummary(
    project: string,
    opts?: { location?: string; since?: string },
  ): Promise<ProjectOverviewSummaryDto> {
    return this.invoke<ProjectOverviewSummaryDto>(() =>
      getApiV1ProjectsByNameOverviewSummary({
        client: this.heyClient,
        path: { name: project },
        query: { location: opts?.location, since: opts?.since },
      }),
    )
  }

  async searchProject(
    project: string,
    opts: {
      q: string
      limit?: number
      kinds?: readonly SearchHitKind[]
      targetKey?: string
      marketKey?: string
      provider?: string
      queryClass?: QueryClass
    },
  ): Promise<ProjectSearchResponseDto> {
    const kinds = opts.kinds && opts.kinds.length > 0 ? opts.kinds.join(',') : undefined
    return this.invoke<ProjectSearchResponseDto>(() =>
      getApiV1ProjectsByNameSearch({
        client: this.heyClient,
        path: { name: project },
        query: {
          q: opts.q,
          ...(opts.limit !== undefined ? { limit: String(opts.limit) } : {}),
          ...(kinds !== undefined ? { kinds } : {}),
          ...(opts.targetKey !== undefined ? { targetKey: opts.targetKey } : {}),
          ...(opts.marketKey !== undefined ? { marketKey: opts.marketKey } : {}),
          ...(opts.provider !== undefined ? { provider: opts.provider } : {}),
          ...(opts.queryClass !== undefined ? { queryClass: opts.queryClass } : {}),
        },
      }),
    )
  }

  async getOrganicEvidence(
    project: string,
    period?: OrganicEvidencePeriodDays,
  ): Promise<OrganicEvidenceDto> {
    return this.invoke<OrganicEvidenceDto>(() =>
      getApiV1ProjectsByNameOrganicEvidence({
        client: this.heyClient,
        path: { name: project },
        ...(period !== undefined && { query: { period } }),
      }),
    )
  }

  /** Download the versioned historical answer-engine results attachment. */
  async downloadResultsExport(
    project: string,
    opts: { format: ResultsExportFormat; since?: string; until?: string; includeProbes?: boolean },
  ): Promise<{ content: string; filename: string }> {
    await this.probeBasePath()
    const params = new URLSearchParams({ format: opts.format })
    if (opts.since) params.set('since', opts.since)
    if (opts.until) params.set('until', opts.until)
    if (opts.includeProbes) params.set('includeProbes', 'true')
    const url = `${this.originUrl}/api/v1/projects/${encodeURIComponent(project)}/results/export?${params.toString()}`
    const storedOnlyHeaders = storedOnlyRequestHeaders('GET', url, this.storedOnly)

    let res: Response
    try {
      // The shared headers carry the surface label; without them a CLI export
      // is indistinguishable from a raw API caller in usage telemetry.
      res = await this.transport(url, {
        headers: { ...this.requestHeaders, ...storedOnlyHeaders },
        signal: this.requestSignal(),
      })
    } catch (err) {
      const message = describeError(err)
      if (message.includes('fetch failed') || message.includes('ECONNREFUSED') || message.includes('connect ECONNREFUSED')) {
        throw new CliError({
          code: 'CONNECTION_ERROR',
          message: `Could not connect to canonry server at ${this.originUrl}. Start it with "canonry serve".`,
          exitCode: EXIT_SYSTEM_ERROR,
        })
      }
      throw new CliError({ code: 'CONNECTION_ERROR', message, exitCode: EXIT_SYSTEM_ERROR })
    }

    if (!res.ok) {
      let body: unknown = null
      try {
        body = await res.json()
      } catch {
        // The status text below is a suitable fallback for non-JSON errors.
      }
      const error = body && typeof body === 'object' && 'error' in body
        ? (body as { error?: { code?: string; message?: string; details?: Record<string, unknown> } }).error
        : undefined
      throw new CliError({
        code: error?.code ?? 'API_ERROR',
        message: error?.message ?? `HTTP ${res.status}: ${res.statusText}`,
        exitCode: httpExitCode(res.status),
        details: httpErrorDetails(error?.details, res),
      })
    }

    const filename = /filename\s*=\s*"?([^";]+)"?/i.exec(res.headers.get('content-disposition') ?? '')?.[1]
      ?? `canonry-results-${project}.${opts.format}`
    return { content: await res.text(), filename }
  }

  // ── Queries / keywords / competitors ────────────────────────────────────

  async putQueries(project: string, queries: string[], expectedQueries?: string[]): Promise<void> {
    await this.invoke<unknown>(() =>
      putApiV1ProjectsByNameQueries({ client: this.heyClient, path: { name: project }, body: expectedQueries === undefined ? { queries } : { replacement: queries, expectedQueries } }),
    )
  }

  async previewReplaceQueries(project: string, queries: string[]): Promise<QueriesReplacePreviewDto> {
    return this.invoke<QueriesReplacePreviewDto>(() =>
      postApiV1ProjectsByNameQueriesReplacePreview({
        client: this.heyClient,
        path: { name: project },
        body: { queries },
      }),
    )
  }

  async listQueries(project: string): Promise<QueryDto[]> {
    return this.invoke<QueryDto[]>(() =>
      getApiV1ProjectsByNameQueries({ client: this.heyClient, path: { name: project } }),
    )
  }

  async deleteQueryById(project: string, id: string): Promise<void> {
    await this.invoke<unknown>(() => deleteApiV1ProjectsByNameQueriesById({ client: this.heyClient, path: { name: project, id } }))
  }

  async deleteQueries(project: string, queries: string[]): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameQueries({ client: this.heyClient, path: { name: project }, body: { queries } }),
    )
  }

  /** Appends (existing texts are skipped) and returns the project's full query list, each row with its `queryClass`. */
  async appendQueries(project: string, queries: string[]): Promise<QueryDto[]> {
    return this.invoke<QueryDto[]>(() =>
      postApiV1ProjectsByNameQueries({ client: this.heyClient, path: { name: project }, body: { queries } }),
    )
  }

  async generateQueries(project: string, provider: string, count?: number): Promise<QueryGenerateResponse> {
    return this.invoke<QueryGenerateResponse>(() =>
      postApiV1ProjectsByNameQueriesGenerate({
        client: this.heyClient,
        path: { name: project },
        body: { provider, count },
      }),
    )
  }

  async putKeywords(project: string, keywords: string[]): Promise<void> {
    await this.invoke<unknown>(() =>
      putApiV1ProjectsByNameKeywords({ client: this.heyClient, path: { name: project }, body: { keywords } }),
    )
  }

  async listKeywords(project: string): Promise<KeywordDto[]> {
    return this.invoke<KeywordDto[]>(() =>
      getApiV1ProjectsByNameKeywords({ client: this.heyClient, path: { name: project } }),
    )
  }

  async deleteKeywords(project: string, keywords: string[]): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameKeywords({ client: this.heyClient, path: { name: project }, body: { keywords } }),
    )
  }

  async appendKeywords(project: string, keywords: string[]): Promise<void> {
    await this.invoke<unknown>(() =>
      postApiV1ProjectsByNameKeywords({ client: this.heyClient, path: { name: project }, body: { keywords } }),
    )
  }

  async generateKeywords(project: string, provider: string, count?: number): Promise<KeywordGenerateResponse> {
    return this.invoke<KeywordGenerateResponse>(() =>
      postApiV1ProjectsByNameKeywordsGenerate({
        client: this.heyClient,
        path: { name: project },
        body: { provider, count },
      }),
    )
  }

  async listQueryTopics(project: string): Promise<QueryTopicListDto> {
    return this.invoke<QueryTopicListDto>(() =>
      getApiV1ProjectsByNameTopics({ client: this.heyClient, path: { name: project } }),
    )
  }

  async createQueryTopic(project: string, body: QueryTopicCreateRequest): Promise<QueryTopicDto> {
    return this.invoke<QueryTopicDto>(() =>
      postApiV1ProjectsByNameTopics({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  /** `topic` is the topic's id or name. */
  async updateQueryTopic(project: string, topic: string, body: QueryTopicUpdateRequest): Promise<QueryTopicDto> {
    return this.invoke<QueryTopicDto>(() =>
      patchApiV1ProjectsByNameTopicsByTopic({ client: this.heyClient, path: { name: project, topic }, body }),
    )
  }

  /** `topic` is the topic's id or name. Its queries return to Unassigned. */
  async deleteQueryTopic(project: string, topic: string): Promise<QueryTopicDeleteResultDto> {
    return this.invoke<QueryTopicDeleteResultDto>(() =>
      deleteApiV1ProjectsByNameTopicsByTopic({ client: this.heyClient, path: { name: project, topic } }),
    )
  }

  /** Put tracked queries into `topic` (id or name), or back to Unassigned with `null`. */
  async setQueryTopicAssignments(project: string, topic: string | null, queries: string[]): Promise<QueryTopicAssignmentsResultDto> {
    return this.invoke<QueryTopicAssignmentsResultDto>(() =>
      putApiV1ProjectsByNameTopicAssignments({ client: this.heyClient, path: { name: project }, body: { topic, queries } }),
    )
  }

  /** Team notes, newest date first. `since` and `until` are inclusive YYYY-MM-DD dates. */
  async listProjectNotes(project: string, query: { from?: string; to?: string; since?: string; until?: string; clientVisible?: 'true' | 'false' } = {}): Promise<ProjectNotesListResponse> {
    return this.invoke<ProjectNotesListResponse>(() =>
      getApiV1ProjectsByNameNotes({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async createProjectNote(project: string, body: CreateProjectNoteBody): Promise<ProjectNote> {
    return this.invoke<ProjectNote>(() =>
      postApiV1ProjectsByNameNotes({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async updateProjectNote(project: string, noteId: string, body: UpdateProjectNoteBody): Promise<ProjectNote> {
    return this.invoke<ProjectNote>(() =>
      patchApiV1ProjectsByNameNotesByNoteId({ client: this.heyClient, path: { name: project, noteId }, body }),
    )
  }

  async deleteProjectNote(project: string, noteId: string): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameNotesByNoteId({ client: this.heyClient, path: { name: project, noteId } }),
    )
  }

  async deleteCompetitorById(project: string, id: string): Promise<void> {
    await this.invoke<unknown>(() => deleteApiV1ProjectsByNameCompetitorsById({ client: this.heyClient, path: { name: project, id } }))
  }

  async replaceCompetitors(project: string, body: CompetitorReplaceRequest): Promise<CompetitorDto[]> {
    return this.invoke<CompetitorDto[]>(() => putApiV1ProjectsByNameCompetitors({ client: this.heyClient, path: { name: project }, body }))
  }

  async listCompetitors(project: string): Promise<CompetitorDto[]> {
    return this.invoke<CompetitorDto[]>(() =>
      getApiV1ProjectsByNameCompetitors({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getAnswerMentions(project: string, query: AnswerMentionsQuery = {}): Promise<AnswerMentionsResponse> {
    return this.invoke<AnswerMentionsResponse>(() =>
      getApiV1ProjectsByNameAnswerMentions({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async suggestCompetitors(project: string, query: CompetitorSuggestionsQuery = {}): Promise<CompetitorSuggestionsResponse> {
    return this.invoke<CompetitorSuggestionsResponse>(() =>
      getApiV1ProjectsByNameCompetitorSuggestions({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async previewCompetitorChange(project: string, request: CompetitorChangePreviewRequest): Promise<CompetitorChangePreviewResponse> {
    return this.invoke<CompetitorChangePreviewResponse>(() =>
      postApiV1ProjectsByNameCompetitorChangesPreview({ client: this.heyClient, path: { name: project }, body: request }),
    )
  }

  /** Each entry is a domain or `{ domain, aliases }`; stated aliases are added to that competitor's list. */
  async appendCompetitors(project: string, competitors: CompetitorEntry[], options?: { acknowledgeBulkAdd?: boolean }): Promise<CompetitorDto[]> {
    return this.invoke<CompetitorDto[]>(() =>
      postApiV1ProjectsByNameCompetitors({
        client: this.heyClient,
        path: { name: project },
        body: { competitors, ...(options?.acknowledgeBulkAdd !== undefined ? { acknowledgeBulkAdd: options.acknowledgeBulkAdd } : {}) },
      }),
    )
  }

  /** Set one competitor's curated aliases exactly (`[]` clears). Returns that competitor. */
  async setCompetitorAliases(project: string, domain: string, aliases: string[]): Promise<CompetitorDto> {
    return this.invoke<CompetitorDto>(() =>
      putApiV1ProjectsByNameCompetitorsByDomainAliases({
        client: this.heyClient,
        path: { name: project, domain },
        body: { aliases },
      }),
    )
  }

  /** Dry run of answer-derived competitor alias detection over stored answers. Writes nothing. */
  async previewCompetitorAutoAliases(project: string): Promise<CompetitorAutoAliasDetectionDto> {
    return this.invoke<CompetitorAutoAliasDetectionDto>(() =>
      getApiV1ProjectsByNameCompetitorAutoAliases({ client: this.heyClient, path: { name: project } }),
    )
  }

  /** Run answer-derived competitor alias detection now and store the result. */
  async applyCompetitorAutoAliases(project: string): Promise<CompetitorAutoAliasDetectionDto> {
    return this.invoke<CompetitorAutoAliasDetectionDto>(() =>
      postApiV1ProjectsByNameCompetitorAutoAliases({ client: this.heyClient, path: { name: project } }),
    )
  }

  /** Block names from auto-detection for one competitor (a stored auto name among them is removed). */
  async blockCompetitorAliases(project: string, domain: string, aliases: string[]): Promise<CompetitorDto> {
    return this.invoke<CompetitorDto>(() =>
      postApiV1ProjectsByNameCompetitorsByDomainAliasesBlock({
        client: this.heyClient,
        path: { name: project, domain },
        body: { aliases },
      }),
    )
  }

  /** Release blocked names back to auto-detection for one competitor. */
  async unblockCompetitorAliases(project: string, domain: string, aliases: string[]): Promise<CompetitorDto> {
    return this.invoke<CompetitorDto>(() =>
      postApiV1ProjectsByNameCompetitorsByDomainAliasesUnblock({
        client: this.heyClient,
        path: { name: project, domain },
        body: { aliases },
      }),
    )
  }

  async deleteCompetitors(project: string, competitors: string[]): Promise<CompetitorDto[]> {
    return this.invoke<CompetitorDto[]>(() =>
      deleteApiV1ProjectsByNameCompetitors({
        client: this.heyClient,
        path: { name: project },
        body: { competitors },
      }),
    )
  }

  // ── Runs / timeline / history / snapshots ───────────────────────────────

  async runAdmission(project: string, selection?: 'manual' | 'scheduled'): Promise<RunAdmissionDto> {
    return this.invoke<RunAdmissionDto>(() => getApiV1ProjectsByNameRunAdmission({
      client: this.heyClient, path: { name: project }, query: { selection },
    }))
  }

  async triggerAllRuns(body: TriggerAllRunsRequest): Promise<TriggerAllRunsResponse> {
    return this.invoke<TriggerAllRunsResponse>(() => postApiV1Runs({ client: this.heyClient, body }))
  }

  // Old servers strip unknown POST fields. Never let a reviewed write become an
  // unguarded one. Match the route suffix because proxies can set a base path.
  private async requireReviewField(field: 'previewToken' | 'expectedMainDomain'): Promise<void> {
    const suffix = field === 'previewToken' ? '/projects/{name}/runs' : '/projects/{name}/agent-readiness/runs'
    type Media = { schema?: { properties?: Record<string, unknown> } }
    type Route = { post?: { requestBody?: { content?: Record<string, Media> } } }
    const spec = await this.invoke<{ paths?: Record<string, Route> }>(() => getApiV1OpenapiJson({ client: this.heyClient }))
    const route = Object.entries(spec.paths ?? {}).find(([path]) => path.endsWith(suffix))?.[1]
    const properties = route?.post?.requestBody?.content?.['application/json']?.schema?.properties
    if (!properties?.[field]) {
      throw new CliError({ code: 'NOT_IMPLEMENTED', message: `Upgrade Canonry before submitting a request with ${field}.` })
    }
  }

  async triggerRun(project: string, body?: Record<string, unknown>): Promise<RunDto | RunDto[]> {
    if (body?.previewToken !== undefined) await this.requireReviewField('previewToken')
    return this.invoke<RunDto | RunDto[]>(() =>
      postApiV1ProjectsByNameRuns({
        client: this.heyClient,
        path: { name: project },
        body: (body ?? {}) as never,
      }),
    )
  }

  async getMeasurementPlan(project: string): Promise<MeasurementPlanResponse> {
    return this.invoke<MeasurementPlanResponse>(() =>
      getApiV1ProjectsByNameMeasurementPlan({ client: this.heyClient, path: { name: project } }),
    )
  }

  async listMeasurementPlanVersions(project: string): Promise<MeasurementPlanVersionsResponse> {
    return this.invoke<MeasurementPlanVersionsResponse>(() =>
      getApiV1ProjectsByNameMeasurementPlanVersions({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getMeasurementPlanVersion(project: string, revision: number): Promise<MeasurementPlanVersionResponse> {
    return this.invoke<MeasurementPlanVersionResponse>(() =>
      getApiV1ProjectsByNameMeasurementPlanVersionsByRevision({
        client: this.heyClient,
        path: { name: project, revision },
      }),
    )
  }

  async compileMeasurementPlanPreview(project: string, plan: MeasurementPlanInput): Promise<MeasurementPlanCompilePreviewResponse> {
    return this.invoke<MeasurementPlanCompilePreviewResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanCompilePreview({
        client: this.heyClient,
        path: { name: project },
        body: plan,
      }),
    )
  }

  async diffMeasurementPlanPreview(project: string, plan: MeasurementPlanInput): Promise<MeasurementPlanDiffPreviewResponse> {
    return this.invoke<MeasurementPlanDiffPreviewResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDiffPreview({
        client: this.heyClient,
        path: { name: project },
        body: plan,
      }),
    )
  }

  async publishMeasurementPlan(project: string, request: MeasurementPlanPublishRequest): Promise<MeasurementPlanResponse> {
    return this.invoke<MeasurementPlanResponse>(() =>
      putApiV1ProjectsByNameMeasurementPlan({
        client: this.heyClient,
        path: { name: project },
        body: request,
      }),
    )
  }

  async retireMeasurementPlanSegment(project: string, stableKey: string): Promise<MeasurementSegmentRetirementResponse> {
    return this.invoke<MeasurementSegmentRetirementResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanSegmentsByStableKeyRetire({
        client: this.heyClient,
        path: { name: project, stableKey },
      }),
    )
  }

  async discoverMeasurementTargets(
    project: string,
    request: MeasurementDiscoveryRequest,
  ): Promise<MeasurementDiscoveryResponse> {
    return this.invoke<MeasurementDiscoveryResponse>(() =>
      postApiV1ProjectsByNameMeasurementDiscovery({
        client: this.heyClient,
        path: { name: project },
        body: request,
      }),
    )
  }

  async getMeasurementReport(
    project: string,
    revision: number,
    runId?: string,
    queryClass?: MeasurementQueryClassFilter,
  ): Promise<MeasurementReportResponse> {
    return this.invoke<MeasurementReportResponse>(() =>
      getApiV1ProjectsByNameMeasurementReport({
        client: this.heyClient,
        path: { name: project },
        query: { revision, runId, ...(queryClass === undefined ? {} : { queryClass }) },
      }),
    )
  }

  // ── Advanced Measurement v2 ───────────────────────────────────────────

  async getMeasurementSetup(project: string): Promise<MeasurementSetupResponse> {
    return this.invoke<MeasurementSetupResponse>(() =>
      getApiV1ProjectsByNameMeasurementSetup({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getMeasurementOverview(project: string, query: MeasurementOverviewQuery): Promise<MeasurementOverviewResponse> {
    return this.invoke<MeasurementOverviewResponse>(() =>
      getApiV1ProjectsByNameMeasurementOverview({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async getMeasurementPropertyEvidence(
    project: string,
    query: MeasurementPropertyEvidenceQuery,
  ): Promise<MeasurementPropertyEvidenceResponse> {
    return this.invoke<MeasurementPropertyEvidenceResponse>(() =>
      getApiV1ProjectsByNameMeasurementPropertyEvidence({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async getMeasurementPortfolioSummary(
    project: string,
    query: MeasurementPortfolioSummaryQuery,
  ): Promise<MeasurementPortfolioSummaryResponse> {
    return this.invoke<MeasurementPortfolioSummaryResponse>(() =>
      getApiV1ProjectsByNameMeasurementPortfolioSummary({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async getMeasurementPropertyQuestions(
    project: string,
    query: MeasurementPropertyQuestionsQuery,
  ): Promise<MeasurementPropertyQuestionsResponse> {
    return this.invoke<MeasurementPropertyQuestionsResponse>(() =>
      getApiV1ProjectsByNameMeasurementPropertyQuestions({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async getMeasurementQuestionResult(
    project: string,
    query: MeasurementQuestionResultQuery,
  ): Promise<MeasurementQuestionResultResponse> {
    return this.invoke<MeasurementQuestionResultResponse>(() =>
      getApiV1ProjectsByNameMeasurementQuestionResult({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async getMeasurementPropertyCompetitors(
    project: string,
    query: MeasurementPropertyCompetitorsQuery,
  ): Promise<MeasurementPropertyCompetitorsResponse> {
    return this.invoke<MeasurementPropertyCompetitorsResponse>(() =>
      getApiV1ProjectsByNameMeasurementPropertyCompetitors({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async getMeasurementChanges(
    project: string,
    query: MeasurementChangesQuery,
  ): Promise<MeasurementChangesResponse> {
    return this.invoke<MeasurementChangesResponse>(() =>
      getApiV1ProjectsByNameMeasurementChanges({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async getMeasurementDataQuality(
    project: string,
    query: MeasurementDataQualityQuery,
  ): Promise<MeasurementDataQualityResponse> {
    return this.invoke<MeasurementDataQualityResponse>(() =>
      getApiV1ProjectsByNameMeasurementDataQuality({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async getMeasurementPlanDraft(project: string): Promise<MeasurementDraftResponse> {
    return this.invoke<MeasurementDraftResponse>(() =>
      getApiV1ProjectsByNameMeasurementPlanDraft({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getMeasurementDraftTargets(
    project: string,
    query?: MeasurementDraftCollectionQuery,
  ): Promise<GetApiV1ProjectsByNameMeasurementPlanDraftTargetsResponse> {
    return this.invoke<GetApiV1ProjectsByNameMeasurementPlanDraftTargetsResponse>(() =>
      getApiV1ProjectsByNameMeasurementPlanDraftTargets({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async getMeasurementDraftAssignments(
    project: string,
    query?: MeasurementDraftCollectionQuery,
  ): Promise<GetApiV1ProjectsByNameMeasurementPlanDraftAssignmentsResponse> {
    return this.invoke<GetApiV1ProjectsByNameMeasurementPlanDraftAssignmentsResponse>(() =>
      getApiV1ProjectsByNameMeasurementPlanDraftAssignments({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async getMeasurementDraftGroups(
    project: string,
    query?: MeasurementDraftCollectionQuery,
  ): Promise<GetApiV1ProjectsByNameMeasurementPlanDraftGroupsResponse> {
    return this.invoke<GetApiV1ProjectsByNameMeasurementPlanDraftGroupsResponse>(() =>
      getApiV1ProjectsByNameMeasurementPlanDraftGroups({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async createMeasurementPlanDraft(
    project: string,
    request: MeasurementPlanDraftCreateRequest,
    idempotencyKey: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsCreate({
        client: this.heyClient,
        path: { name: project },
        body: request,
        // No draft exists yet, so create has no ETag to match.
        headers: this.measurementDraftMutationHeaders(idempotencyKey),
      }),
    )
  }

  async importMeasurementDraftSitemap(
    project: string,
    request: MeasurementPlanDraftImportSitemapRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsImportSitemap({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async applyMeasurementDraftSitemapSelection(
    project: string,
    request: MeasurementPlanDraftApplySitemapSelectionRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsApplySitemapSelection({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async upsertMeasurementDraftTarget(
    project: string,
    request: MeasurementPlanDraftUpsertTargetRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertTarget({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async renameMeasurementDraftTarget(
    project: string,
    request: MeasurementPlanDraftRenameTargetRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsRenameTarget({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async confirmMeasurementDraftTargetNames(
    project: string,
    request: MeasurementPlanDraftConfirmTargetNamesRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsConfirmTargetNames({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async mergeMeasurementDraftTargets(
    project: string,
    request: MeasurementPlanDraftMergeTargetsRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsMergeTargets({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async excludeMeasurementDraftTarget(
    project: string,
    request: MeasurementPlanDraftExcludeTargetRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsExcludeTarget({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async rebindMeasurementDraftTarget(
    project: string,
    request: MeasurementPlanDraftRebindTargetRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsRebindTarget({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async applyMeasurementDraftAssignments(
    project: string,
    request: MeasurementPlanDraftApplyAssignmentsRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyAssignments({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async previewMeasurementDraftAssignments(
    project: string,
    request: MeasurementDraftPreviewAssignmentsRequest,
  ): Promise<MeasurementDraftPreviewAssignmentsResponse> {
    return this.invoke<MeasurementDraftPreviewAssignmentsResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsPreviewAssignments({
        client: this.heyClient,
        path: { name: project },
        body: request,
      }),
    )
  }

  async replaceMeasurementDraftAssignments(
    project: string,
    request: MeasurementDraftReplaceAssignmentsRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsReplaceAssignments({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async applyPairedMeasurementDraftAssignments(
    project: string,
    request: MeasurementPlanDraftApplyPairedAssignmentsRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyPairedAssignments({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async previewMeasurementDraftMarketRouting(
    project: string,
    request: MeasurementDraftRouteMarketsRequest,
  ): Promise<MeasurementDraftPreviewMarketRoutingResponse> {
    return this.invoke<MeasurementDraftPreviewMarketRoutingResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsPreviewRouteMarkets({
        client: this.heyClient,
        path: { name: project },
        body: request,
      }),
    )
  }

  async routeMeasurementDraftMarkets(
    project: string,
    request: MeasurementDraftRouteMarketsRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsRouteMarkets({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async removeMeasurementDraftAssignment(
    project: string,
    request: MeasurementPlanDraftRemoveAssignmentRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveAssignment({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async clearMeasurementDraftAssignments(
    project: string,
    request: MeasurementPlanDraftClearAssignmentsRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsClearAssignments({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async classifyMeasurementDraftAssignments(
    project: string,
    request: MeasurementPlanDraftClassifyAssignmentsRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsClassifyAssignments({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async upsertMeasurementDraftGroup(
    project: string,
    request: MeasurementPlanDraftUpsertGroupRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertGroup({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async upsertMeasurementDraftMarket(
    project: string,
    request: MeasurementPlanDraftUpsertMarketRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertMarket({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async removeMeasurementDraftGroup(
    project: string,
    request: MeasurementPlanDraftRemoveGroupRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveGroup({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async previewMeasurementDraftGroupMembership(
    project: string,
    request: MeasurementDraftPreviewGroupMembershipRequest,
  ): Promise<MeasurementDraftPreviewGroupMembershipResponse> {
    return this.invoke<MeasurementDraftPreviewGroupMembershipResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsPreviewGroupMembership({
        client: this.heyClient,
        path: { name: project },
        body: request,
      }),
    )
  }

  async applyMeasurementDraftGroupMembership(
    project: string,
    request: MeasurementDraftApplyGroupMembershipRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<MeasurementDraftApplyGroupMembershipResponse> {
    return this.invoke<MeasurementDraftApplyGroupMembershipResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyGroupMembership({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async pinMeasurementDraftCompetitor(
    project: string,
    request: MeasurementDraftPinCompetitorRequest,
    idempotencyKey: string,
  ): Promise<MeasurementDraftPinCompetitorResponse> {
    return this.invoke<MeasurementDraftPinCompetitorResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsPinCompetitor({
        client: this.heyClient, path: { name: project }, body: request,
        headers: { 'Idempotency-Key': idempotencyKey },
      }),
    )
  }

  async upsertMeasurementDraftCompetitor(
    project: string,
    request: MeasurementPlanDraftUpsertCompetitorRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertCompetitor({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async removeMeasurementDraftCompetitor(
    project: string,
    request: MeasurementPlanDraftRemoveCompetitorRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<DraftMutationResponse> {
    return this.invoke<DraftMutationResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveCompetitor({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async compileMeasurementDraftPreview(project: string): Promise<MeasurementDraftCompilePreviewResponse> {
    return this.invoke<MeasurementDraftCompilePreviewResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsCompilePreview({
        client: this.heyClient,
        path: { name: project },
      }),
    )
  }

  async diffMeasurementDraftPreview(project: string): Promise<MeasurementDraftDiffPreviewResponse> {
    return this.invoke<MeasurementDraftDiffPreviewResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsDiffPreview({
        client: this.heyClient,
        path: { name: project },
      }),
    )
  }

  async publishMeasurementDraft(
    project: string,
    request: MeasurementPlanDraftPublishRequest,
    idempotencyKey: string,
    etag?: string,
  ): Promise<MeasurementPlanV2PublishResponse> {
    return this.invoke<MeasurementPlanV2PublishResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsPublish({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async discardMeasurementDraft(
    project: string,
    idempotencyKey: string,
    etag?: string,
  ): Promise<PostApiV1ProjectsByNameMeasurementPlanDraftActionsDiscardResponse> {
    return this.invoke<PostApiV1ProjectsByNameMeasurementPlanDraftActionsDiscardResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanDraftActionsDiscard({
        client: this.heyClient,
        path: { name: project },
        headers: this.measurementDraftMutationHeaders(idempotencyKey, etag) as never,
      }),
    )
  }

  async deactivateMeasurementPlan(
    project: string,
    request: MeasurementPlanDeactivateRequest,
    idempotencyKey: string,
  ): Promise<PostApiV1ProjectsByNameMeasurementPlanActionsDeactivateResponse> {
    return this.invoke<PostApiV1ProjectsByNameMeasurementPlanActionsDeactivateResponse>(() =>
      postApiV1ProjectsByNameMeasurementPlanActionsDeactivate({
        client: this.heyClient,
        path: { name: project },
        body: request,
        headers: { 'Idempotency-Key': idempotencyKey },
      }),
    )
  }

  async listMeasurementQuerySets(project: string): Promise<GetApiV1ProjectsByNameMeasurementQuerySetsResponse> {
    return this.invoke<GetApiV1ProjectsByNameMeasurementQuerySetsResponse>(() =>
      getApiV1ProjectsByNameMeasurementQuerySets({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getMeasurementQuerySet(project: string, setId: string): Promise<MeasurementQuerySetDetail> {
    return this.invoke<MeasurementQuerySetDetail>(() =>
      getApiV1ProjectsByNameMeasurementQuerySetsBySetId({
        client: this.heyClient,
        path: { name: project, setId },
      }),
    )
  }

  async upsertMeasurementQuerySet(
    project: string,
    setId: string,
    request: MeasurementQuerySetUpsertRequest,
  ): Promise<MeasurementQuerySetDetail> {
    return this.invoke<MeasurementQuerySetDetail>(() =>
      putApiV1ProjectsByNameMeasurementQuerySetsBySetId({
        client: this.heyClient,
        path: { name: project, setId },
        body: request,
      }),
    )
  }

  async deleteMeasurementQuerySet(project: string, setId: string): Promise<void> {
    return this.invoke<void>(() =>
      deleteApiV1ProjectsByNameMeasurementQuerySetsBySetId({
        client: this.heyClient,
        path: { name: project, setId },
      }),
    )
  }

  async listMeasurementQueryTemplates(project: string): Promise<GetApiV1ProjectsByNameMeasurementQueryTemplatesResponse> {
    return this.invoke<GetApiV1ProjectsByNameMeasurementQueryTemplatesResponse>(() =>
      getApiV1ProjectsByNameMeasurementQueryTemplates({ client: this.heyClient, path: { name: project } }),
    )
  }

  async upsertMeasurementQueryTemplate(
    project: string,
    templateId: string,
    request: MeasurementQueryTemplateUpsertRequest,
  ): Promise<MeasurementQueryTemplate> {
    return this.invoke<MeasurementQueryTemplate>(() =>
      putApiV1ProjectsByNameMeasurementQueryTemplatesByTemplateId({
        client: this.heyClient,
        path: { name: project, templateId },
        body: request,
      }),
    )
  }

  async deleteMeasurementQueryTemplate(project: string, templateId: string): Promise<void> {
    return this.invoke<void>(() =>
      deleteApiV1ProjectsByNameMeasurementQueryTemplatesByTemplateId({
        client: this.heyClient,
        path: { name: project, templateId },
      }),
    )
  }

  async applyMeasurementQueryTemplate(
    project: string,
    templateId: string,
    request: MeasurementQueryTemplateApplyRequest,
    idempotencyKey: string,
  ): Promise<MeasurementQueryTemplateApplyResponse> {
    return this.invoke<MeasurementQueryTemplateApplyResponse>(() =>
      postApiV1ProjectsByNameMeasurementQueryTemplatesByTemplateIdApply({
        client: this.heyClient,
        path: { name: project, templateId },
        body: request,
        headers: { 'Idempotency-Key': idempotencyKey },
      }),
    )
  }

  async listRuns(project: string, limit?: number, kind?: string, status?: string, excludeKind?: string, excludeKinds?: string[], since?: string, until?: string, includeProbe?: boolean): Promise<RunDto[]> {
    return this.invoke<RunDto[]>(() =>
      getApiV1ProjectsByNameRuns({
        client: this.heyClient,
        path: { name: project },
        // Filters arrive as free CLI strings; the server validates them against the enums.
        query: { limit, kind, status, excludeKind, excludeKinds, since, until, includeProbe: includeProbe === undefined ? undefined : includeProbe ? '1' : '0' } as GetApiV1ProjectsByNameRunsData['query'],
      }),
    )
  }

  async listAllRuns(opts: {
    limit?: number; since?: string; includeProbe?: boolean
    kind?: string; status?: string; excludeKind?: string; excludeKinds?: string[]
  } = {}): Promise<RunDto[]> {
    const { includeProbe, ...filters } = opts
    return this.invoke<RunDto[]>(() => getApiV1Runs({
      client: this.heyClient,
      // The API validates free-form CLI filters against the same enums as the project list.
      query: { ...filters, includeProbe: includeProbe ? '1' : undefined } as GetApiV1RunsData['query'],
    }))
  }

  /** Read a response's exact failed run without substituting concurrent work. */
  async failedRun(project: string, kind: RunKind, runId: string): Promise<FailedRunSummary | null> {
    const [expectedProject, run] = await Promise.all([this.getProject(project), this.getRun(runId)])
    if (run.id !== runId || run.projectId !== expectedProject.id || run.kind !== kind || run.status !== RunStatuses.failed) return null
    return { id: run.id, error: run.error ?? null, createdAt: run.createdAt }
  }

  /**
   * Overview's Activity (`GET /runs/attention`): each job's latest run that
   * failed, finished partly, was cancelled, or is still queued or running,
   * across the projects the key can see. `since` defaults to 30 days ago.
   */
  async getRunsAttention(query: { since?: string } = {}): Promise<RunsAttentionDto> {
    return this.invoke<RunsAttentionDto>(() => getApiV1RunsAttention({ client: this.heyClient, query: { since: query.since } }))
  }

  async previewRun(project: string): Promise<RunPreviewDto> {
    return this.invoke<RunPreviewDto>(() => getApiV1ProjectsByNameRunPreview({ client: this.heyClient, path: { name: project } }))
  }

  async getLatestRun(project: string): Promise<LatestProjectRunDto> {
    return this.invoke<LatestProjectRunDto>(() =>
      getApiV1ProjectsByNameRunsLatest({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getRun(id: string): Promise<RunDetailDto> {
    return this.invoke<RunDetailDto>(() => getApiV1RunsById({ client: this.heyClient, path: { id } }))
  }

  async cancelRun(id: string): Promise<RunDto> {
    return this.invoke<RunDto>(() => postApiV1RunsByIdCancel({ client: this.heyClient, path: { id } }))
  }

  async fillRun(id: string, body: RunFillRequest = {}): Promise<RunFillResponseDto> {
    return this.invoke<RunFillResponseDto>(() => postApiV1RunsByIdFill({ client: this.heyClient, path: { id }, body }))
  }

  async getRunCompleteness(id: string): Promise<RunCompletenessDto> {
    return this.invoke<RunCompletenessDto>(() => getApiV1RunsByIdCompleteness({ client: this.heyClient, path: { id } }))
  }

  async getTimeline(project: string, location?: string, limit?: number): Promise<TimelineDto[]> {
    return this.invoke<TimelineDto[]>(() =>
      getApiV1ProjectsByNameTimeline({ client: this.heyClient, path: { name: project }, query: { location, limit } }),
    )
  }

  async getHistory(
    project: string,
    opts?: AuditHistoryOptions,
  ): Promise<AuditLogEntry[]> {
    return this.invoke<AuditLogEntry[]>(() =>
      getApiV1ProjectsByNameHistory({ client: this.heyClient, path: { name: project }, query: opts }),
    )
  }

  async getGlobalHistory(
    opts?: AuditHistoryOptions,
  ): Promise<AuditLogEntry[]> {
    return this.invoke<AuditLogEntry[]>(() =>
      getApiV1History({ client: this.heyClient, query: opts }),
    )
  }

  async getSnapshots(
    project: string,
    opts?: { limit?: number; offset?: number; location?: string },
  ): Promise<SnapshotListResponse> {
    return this.invoke<SnapshotListResponse>(() =>
      getApiV1ProjectsByNameSnapshots({
        client: this.heyClient,
        path: { name: project },
        query: { limit: opts?.limit, offset: opts?.offset, location: opts?.location },
      }),
    )
  }

  async getSnapshotDiff(project: string, run1: string, run2: string): Promise<SnapshotDiffResponse> {
    return this.invoke<SnapshotDiffResponse>(() =>
      getApiV1ProjectsByNameSnapshotsDiff({
        client: this.heyClient,
        path: { name: project },
        query: { run1, run2 },
      }),
    )
  }

  // ── Analytics ───────────────────────────────────────────────────────────

  /** `queryClass` reads branded or non-brand answers only; omitted pools both (server default). `topic` narrows to one topic's queries. */
  async getAnalyticsMetrics(project: string, window?: string, queryClass?: 'all' | 'branded' | 'non-brand', topic?: string): Promise<BrandMetricsDto> {
    return this.invoke<BrandMetricsDto>(() =>
      getApiV1ProjectsByNameAnalyticsMetrics({
        client: this.heyClient,
        path: { name: project },
        query: { window, queryClass, topic } as never,
      }),
    )
  }

  /** Stored competitor SOV, optionally grouped or filtered by requested model; never starts provider work. */
  async getCompetitorLandscape(
    project: string,
    opts: CompetitorLandscapeQuery = {},
  ): Promise<CompetitorLandscapeResponse> {
    return this.invoke<CompetitorLandscapeResponse>(() =>
      getApiV1ProjectsByNameAnalyticsCompetitors({
        client: this.heyClient,
        path: { name: project },
        query: opts,
      }),
    )
  }

  async getAnalyticsReport(
    project: string,
    options: { window?: string; topic?: string; limit?: number; offset?: number; includeByQuery?: boolean; queryClass?: 'all' | 'branded' | 'non-brand' },
  ): Promise<AnalyticsReport> {
    const { window, queryClass, topic, limit, offset, includeByQuery } = options
    try {
      return await this.invoke<AnalyticsReport>(() =>
        getApiV1ProjectsByNameAnalyticsReport({
          client: this.heyClient, path: { name: project },
          query: {
            window: parseCliInput(metricsWindowSchema.optional(), window, 'Analytics window'),
            queryClass, topic, limit, offset,
            includeByQuery: includeByQuery === undefined ? undefined : includeByQuery ? 'true' : 'false',
          },
        }))
    } catch (error) {
      // A newer CLI can point to an engine that predates the composite.
      if (!(error instanceof CliError) || error.details?.httpStatus !== 404) throw error
      // The bundled SPA host names missing API routes. Preserve domain 404s
      // (for example a missing project or topic) without three more requests.
      const missingRoute = error.code === 'NOT_FOUND' && error.message.startsWith("API route '")
      if (error.code !== 'API_ERROR' && !missingRoute) throw error
      const [metrics, gaps, sources] = await Promise.all([
        this.getAnalyticsMetrics(project, window, queryClass, topic),
        this.getAnalyticsGaps(project, window),
        this.getAnalyticsSources(project, options),
      ])
      // Older gap endpoints classify the latest sweep even outside the
      // requested window. The sources run count is measured before filtering.
      return { metrics, gaps: sources.runCount === 0 ? emptyGapAnalysis(gaps.window) : gaps, sources }
    }
  }

  async getAnalyticsGaps(project: string, window?: string): Promise<GapAnalysisDto> {
    return this.invoke<GapAnalysisDto>(() =>
      getApiV1ProjectsByNameAnalyticsGaps({
        client: this.heyClient,
        path: { name: project },
        query: { window } as never,
      }),
    )
  }

  async getAnalyticsSources(
    project: string,
    opts: {
      window?: string
      limit?: number
      offset?: number
      runId?: string
      queryClass?: 'all' | 'branded' | 'non-brand'
      /** Omit to keep the server default (byQuery included). */
      includeByQuery?: boolean
      /** Pool only the newest N sweeps in the window. */
      lastSweeps?: number
    } = {},
  ): Promise<SourceBreakdownDto> {
    const result = await this.invoke<SourceBreakdownDto>(() =>
      getApiV1ProjectsByNameAnalyticsSources({
        client: this.heyClient,
        path: { name: project },
        query: {
          window: opts.window,
          limit: opts.limit,
          offset: opts.offset,
          runId: opts.runId,
          queryClass: opts.queryClass,
          ...(opts.includeByQuery === undefined ? {} : { includeByQuery: opts.includeByQuery ? 'true' : 'false' }),
          ...(opts.lastSweeps === undefined ? {} : { lastSweeps: opts.lastSweeps }),
        } as never,
      }),
    )
    if (opts.offset && result.offset !== opts.offset) {
      throw new CliError({
        code: 'NOT_IMPLEMENTED',
        message: 'This server did not apply the source offset. Upgrade the server or omit the offset.',
      })
    }
    return result
  }

  // ── Settings / providers / snapshot / telemetry ─────────────────────────

  async getSettings(): Promise<SettingsDto> {
    return this.invoke<SettingsDto>(() => getApiV1Settings({ client: this.heyClient }))
  }

  // ── API key management ──────────────────────────────────────────────────

  async listApiKeys(): Promise<ApiKeyListDto> {
    return this.invoke<ApiKeyListDto>(() => getApiV1Keys({ client: this.heyClient }))
  }

  /** Introspect the CURRENT key (the one this client authenticates with). */
  async getApiKeySelf(): Promise<ApiKeyDto> {
    return this.invoke<ApiKeyDto>(() => getApiV1KeysSelf({ client: this.heyClient }))
  }

  /**
   * The connected server's update notice from `/health`, or null. Best-effort
   * and bounded (2s), never throws: `canonry-mcp` uses it to tell agents that
   * never run the CLI about a newer release.
   */
  async getServerUpdateAvailable(): Promise<ServerUpdateAvailable | null> {
    if (storedOnlyProbeHeaders(this.storedOnly)[STORED_ONLY_HEADER]) return null
    try {
      await this.probeBasePath()
      const res = await this.transport(`${this.originUrl}/health`, { signal: this.requestSignal(AbortSignal.timeout(2000)) })
      if (!res.ok) return null
      const body = (await res.json()) as { updateAvailable?: unknown }
      return parseServerUpdateAvailable(body?.updateAvailable)
    } catch {
      return null
    }
  }

  async createApiKey(body: CreateApiKeyRequest): Promise<CreatedApiKeyDto> {
    return this.invoke<CreatedApiKeyDto>(() => postApiV1Keys({ client: this.heyClient, body }))
  }

  async revokeApiKey(id: string): Promise<ApiKeyDto> {
    return this.invoke<ApiKeyDto>(() =>
      postApiV1KeysByIdRevoke({ client: this.heyClient, path: { id } }),
    )
  }

  // ── Account management ──────────────────────────────────────────────────

  async listUsers(): Promise<UserListDto> {
    return this.invoke<UserListDto>(() => getApiV1Users({ client: this.heyClient }))
  }

  async createUser(body: CreateUserRequest): Promise<UserDto> {
    return this.invoke<UserDto>(() => postApiV1Users({ client: this.heyClient, body }))
  }

  async deleteUser(name: string): Promise<{ deleted: boolean; name: string }> {
    return this.invoke<{ deleted: boolean; name: string }>(() =>
      deleteApiV1UsersByName({ client: this.heyClient, path: { name } }),
    )
  }

  async listUserInvitations(): Promise<UserInvitationListDto> {
    return this.invoke<UserInvitationListDto>(() => getApiV1UsersInvitations({ client: this.heyClient }))
  }

  async createUserInvitation(body: CreateUserInvitationRequest): Promise<UserInvitationDto> {
    return this.invoke<UserInvitationDto>(() => postApiV1UsersInvitations({ client: this.heyClient, body }))
  }

  async revokeUserInvitation(id: string): Promise<UserInvitationDto> {
    return this.invoke<UserInvitationDto>(() =>
      deleteApiV1UsersInvitationsById({ client: this.heyClient, path: { id } }),
    )
  }

  async updateProvider(
    name: string,
    body: ProviderSettingsUpdateRequest,
  ): Promise<ProviderSummaryEntryDto> {
    return this.invoke<ProviderSummaryEntryDto>(() =>
      putApiV1SettingsProvidersByName({ client: this.heyClient, path: { name }, body }),
    )
  }

  async getProviderSettings(name: string): Promise<ProviderConnectionSettingsDto> {
    return this.invoke<ProviderConnectionSettingsDto>(() =>
      getApiV1SettingsProvidersByName({ client: this.heyClient, path: { name } }),
    )
  }

  async disconnectProvider(name: string, body: ProviderDisconnectRequest): Promise<ProviderConnectionSettingsDto> {
    return this.invoke<ProviderConnectionSettingsDto>(() =>
      deleteApiV1SettingsProvidersByName({ client: this.heyClient, path: { name }, body }),
    )
  }

  async getSeoSettings(): Promise<SeoSettingsDto> {
    return this.invoke<SeoSettingsDto>(() => getApiV1SettingsSeo({ client: this.heyClient }))
  }

  async updateSeoSettings(body: SeoSettingsUpdate): Promise<SeoSettingsDto> {
    return this.invoke<SeoSettingsDto>(() => putApiV1SettingsSeo({ client: this.heyClient, body }))
  }

  async updateGoogleSettings(body: { clientId: string; clientSecret: string }): Promise<IntegrationSettingsSummaryDto> {
    return this.invoke<IntegrationSettingsSummaryDto>(() =>
      putApiV1SettingsGoogle({ client: this.heyClient, body }),
    )
  }

  async updateBingSettings(body: BingSettingsUpdateRequest): Promise<BingSettingsSummaryDto> {
    return this.invoke<BingSettingsSummaryDto>(() =>
      putApiV1SettingsBing({ client: this.heyClient, body }),
    )
  }

  async reloadProviders(body: ProviderReloadRequest = {}, signal?: AbortSignal): Promise<ProviderReloadResponseDto> {
    return this.invoke<ProviderReloadResponseDto>(() =>
      postApiV1SettingsProvidersReload({ client: this.heyClient, body, signal }),
    )
  }

  /** Run one saved connection's healthcheck now. A failed check is a result (`ok: false`), not an error. */
  async testProvider(name: string): Promise<ProviderConnectionTestResultDto> {
    return this.invoke<ProviderConnectionTestResultDto>(() =>
      postApiV1SettingsProvidersByNameTest({ client: this.heyClient, path: { name } }),
    )
  }

  async createSnapshot(body: SnapshotRequestInput): Promise<SnapshotReportDto> {
    return this.invoke<SnapshotReportDto>(() => postApiV1Snapshot({ client: this.heyClient, body }))
  }

  async getTelemetry(): Promise<TelemetryDto> {
    return normalizeTelemetryStatus(await this.invoke<TelemetryStatusInput>(() => getApiV1Telemetry({ client: this.heyClient })))
  }

  /**
   * Asks for every opt-in context field this build can read (older servers
   * ignore the header), then reads the page with the tolerant schema, so a
   * field added by a newer server is dropped rather than rejecting the page.
   */
  async listOperationalLogs(query: Partial<LogQuery> = {}): Promise<OperationalLogListDto> {
    const page = await this.invoke<unknown>(() => getApiV1OperationsLogs({
      client: this.heyClient,
      query,
      headers: { [OPERATIONAL_LOG_FIELDS_HEADER]: OPERATIONAL_LOG_OPT_IN_CONTEXT_FIELDS.join(',') },
    }))
    return operationalLogListReadSchema.parse(page)
  }

  async updateTelemetry(enabled: boolean): Promise<TelemetryDto> {
    return normalizeTelemetryStatus(await this.invoke<TelemetryStatusInput>(() => putApiV1Telemetry({ client: this.heyClient, body: { enabled } })))
  }

  /** Forward product feedback about Canonry to canonry.ai through the server. */
  async sendFeedback(body: FeedbackSubmission): Promise<FeedbackAcceptedDto> {
    return this.invoke<FeedbackAcceptedDto>(() => postApiV1Feedback({ client: this.heyClient, body }))
  }

  // ── Schedules / notifications / locations ───────────────────────────────

  async previewSchedule(project: string, body: SchedulePreviewRequest): Promise<SchedulePreviewDto> {
    return this.invoke<SchedulePreviewDto>(() => postApiV1ProjectsByNameSchedulePreview({ client: this.heyClient, path: { name: project }, body }))
  }

  async listSchedules(project: string): Promise<ScheduleDto[]> {
    return this.invoke<ScheduleDto[]>(() =>
      getApiV1ProjectsByNameSchedules({
        client: this.heyClient, path: { name: project },
        headers: { [INTEGRATION_SCHEDULES_HEADER]: 'true', [SCHEDULE_KINDS_HEADER]: KNOWN_SCHEDULE_KINDS },
      }),
    )
  }

  async listNotificationEvents(): Promise<NotificationEvent[]> {
    return this.invoke<NotificationEvent[]>(() => getApiV1NotificationsEvents({ client: this.heyClient }))
  }

  async putSchedule(project: string, body: object): Promise<ScheduleDto> {
    return this.invoke<ScheduleDto>(() =>
      putApiV1ProjectsByNameSchedule({
        client: this.heyClient,
        path: { name: project },
        headers: { [INTEGRATION_SCHEDULES_HEADER]: 'true' },
        body: body as never,
      }),
    )
  }

  async getSchedule(project: string, kind?: string): Promise<ScheduleDto> {
    return this.invoke<ScheduleDto>(() =>
      getApiV1ProjectsByNameSchedule({
        client: this.heyClient,
        path: { name: project },
        query: kind ? ({ kind } as never) : undefined,
      }),
    )
  }

  async deleteSchedule(project: string, kind?: string, expectedUpdatedAt?: string): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameSchedule({
        client: this.heyClient,
        path: { name: project },
        query: { kind, expectedUpdatedAt } as never,
      }),
    )
  }

  async createNotification(project: string, body: object): Promise<NotificationDto> {
    return this.invoke<NotificationDto>(() =>
      postApiV1ProjectsByNameNotifications({
        client: this.heyClient,
        path: { name: project },
        body: body as never,
      }),
    )
  }

  async listNotifications(project: string): Promise<NotificationDto[]> {
    return this.invoke<NotificationDto[]>(() =>
      getApiV1ProjectsByNameNotifications({ client: this.heyClient, path: { name: project } }),
    )
  }

  async deleteNotification(project: string, id: string): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameNotificationsById({ client: this.heyClient, path: { name: project, id } }),
    )
  }

  async updateNotification(project: string, id: string, body: NotificationUpdateRequest): Promise<NotificationDto> {
    return this.invoke<NotificationDto>(() =>
      patchApiV1ProjectsByNameNotificationsById({ client: this.heyClient, path: { name: project, id }, body }),
    )
  }

  async testNotification(project: string, id: string): Promise<{ status: number; ok: boolean }> {
    return this.invoke<{ status: number; ok: boolean }>(() =>
      postApiV1ProjectsByNameNotificationsByIdTest({ client: this.heyClient, path: { name: project, id } }),
    )
  }

  async addLocation(project: string, body: LocationContext): Promise<LocationContext> {
    return this.invoke<LocationContext>(() =>
      postApiV1ProjectsByNameLocations({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async listLocations(project: string): Promise<{ locations: LocationContext[]; defaultLocation: string | null }> {
    return this.invoke<{ locations: LocationContext[]; defaultLocation: string | null }>(() =>
      getApiV1ProjectsByNameLocations({ client: this.heyClient, path: { name: project } }),
    )
  }

  async removeLocation(project: string, label: string): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameLocationsByLabel({
        client: this.heyClient,
        path: { name: project, label },
      }),
    )
  }

  async setDefaultLocation(project: string, label: string): Promise<{ defaultLocation: string }> {
    return this.invoke<{ defaultLocation: string }>(() =>
      putApiV1ProjectsByNameLocationsDefault({
        client: this.heyClient,
        path: { name: project },
        body: { label },
      }),
    )
  }

  // ── Google connections + GSC ───────────────────────────────────────────

  async googleConnect(
    project: string,
    body: { type: string; propertyId?: string; publicUrl?: string },
  ): Promise<GoogleOAuthStartResponse> {
    return this.invoke<GoogleOAuthStartResponse>(() =>
      postApiV1ProjectsByNameGoogleConnect({
        client: this.heyClient,
        path: { name: project },
        body: body as never,
      }),
    )
  }

  async googleConnections(project: string): Promise<GoogleConnectionDto[]> {
    return this.invoke<GoogleConnectionDto[]>(() =>
      getApiV1ProjectsByNameGoogleConnections({ client: this.heyClient, path: { name: project } }),
    )
  }

  async googleSignIns(project: string, type: string): Promise<GoogleReusableSignInList> {
    return this.invoke<GoogleReusableSignInList>(() =>
      getApiV1ProjectsByNameGoogleConnectionsByTypeSignIns({
        client: this.heyClient,
        path: { name: project, type } as never,
      }),
    )
  }

  async googleReuseSignIn(project: string, type: string, fromProject: string): Promise<GoogleConnectionDto> {
    return this.invoke<GoogleConnectionDto>(() =>
      postApiV1ProjectsByNameGoogleConnectionsByTypeReuse({
        client: this.heyClient,
        path: { name: project, type } as never,
        body: { fromProject },
      }),
    )
  }

  async googleDisconnect(project: string, type: string, confirmShared?: string): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameGoogleConnectionsByType({
        client: this.heyClient,
        query: { confirmShared },
        path: { name: project, type } as never,
      }),
    )
  }

  async googleProperties(project: string): Promise<GscSiteListResponseDto> {
    return this.invoke<GscSiteListResponseDto>(() =>
      getApiV1ProjectsByNameGoogleProperties({ client: this.heyClient, path: { name: project } }),
    )
  }

  async googleSetProperty(project: string, type: string, propertyId: string): Promise<GoogleConnectionDto> {
    return this.invoke<GoogleConnectionDto>(() =>
      putApiV1ProjectsByNameGoogleConnectionsByTypeProperty({
        client: this.heyClient,
        path: { name: project, type } as never,
        body: { propertyId },
      }),
    )
  }

  async googleSetSitemap(project: string, type: string, sitemapUrl: string): Promise<GoogleConnectionDto> {
    return this.invoke<GoogleConnectionDto>(() =>
      putApiV1ProjectsByNameGoogleConnectionsByTypeSitemap({
        client: this.heyClient,
        path: { name: project, type } as never,
        body: { sitemapUrl },
      }),
    )
  }

  // ── Google Marketing: Google Ads + Google Tag Manager ──────────────────

  async connectGoogleAds(
    project: string,
    request: GoogleMarketingOAuthConnectRequest,
  ): Promise<GoogleMarketingOAuthConnectResponse> {
    return this.invoke<GoogleMarketingOAuthConnectResponse>(() =>
      postApiV1ProjectsByNameGoogleAdsOauthConnect({
        client: this.heyClient,
        path: { name: project },
        body: request,
      }),
    )
  }

  async connectGtm(
    project: string,
    request: GoogleMarketingOAuthConnectRequest,
  ): Promise<GoogleMarketingOAuthConnectResponse> {
    return this.invoke<GoogleMarketingOAuthConnectResponse>(() =>
      postApiV1ProjectsByNameGtmOauthConnect({
        client: this.heyClient,
        path: { name: project },
        body: request,
      }),
    )
  }

  async disconnectGoogleAds(project: string): Promise<GoogleMarketingDisconnectResponse> {
    return this.invoke<GoogleMarketingDisconnectResponse>(() =>
      deleteApiV1ProjectsByNameGoogleAdsConnection({
        client: this.heyClient,
        path: { name: project },
      }),
    )
  }

  async disconnectGtm(project: string): Promise<GoogleMarketingDisconnectResponse> {
    return this.invoke<GoogleMarketingDisconnectResponse>(() =>
      deleteApiV1ProjectsByNameGtmConnection({
        client: this.heyClient,
        path: { name: project },
      }),
    )
  }

  async getGoogleAdsStatus(project: string): Promise<GoogleAdsConnectionStatusDto> {
    return this.invoke<GoogleAdsConnectionStatusDto>(() =>
      getApiV1ProjectsByNameGoogleAdsStatus({
        client: this.heyClient,
        path: { name: project },
      }),
    )
  }

  async listGoogleAdsCustomers(project: string): Promise<GoogleAdsAccessibleCustomersResponse> {
    return this.invoke<GoogleAdsAccessibleCustomersResponse>(() =>
      getApiV1ProjectsByNameGoogleAdsCustomers({
        client: this.heyClient,
        path: { name: project },
      }),
    )
  }

  async setGoogleAdsSelection(
    project: string,
    request: GoogleAdsCustomerSelectionRequest,
  ): Promise<GoogleAdsConnectionStatusDto> {
    return this.invoke<GoogleAdsConnectionStatusDto>(() =>
      putApiV1ProjectsByNameGoogleAdsSelection({
        client: this.heyClient,
        path: { name: project },
        body: request,
      }),
    )
  }

  async triggerGoogleAdsSync(project: string): Promise<RunDto> {
    return this.invoke<RunDto>(() =>
      postApiV1ProjectsByNameGoogleAdsSync({
        client: this.heyClient,
        path: { name: project },
      }),
    )
  }

  async getConversionTrackingOptions(project: string): Promise<ConversionTrackingOptionsDto> {
    return this.invoke<ConversionTrackingOptionsDto>(() =>
      getApiV1ProjectsByNameConversionTrackingOptions({
        client: this.heyClient,
        path: { name: project },
      }),
    )
  }

  async getGoogleAdsPerformance(
    project: string,
    query?: { window?: GoogleAdsMetricsWindow },
  ): Promise<GoogleAdsPerformanceDto> {
    return this.invoke<GoogleAdsPerformanceDto>(() =>
      getApiV1ProjectsByNameGoogleAdsPerformance({
        client: this.heyClient,
        path: { name: project },
        ...(query?.window ? { query: { window: query.window } } : {}),
      }),
    )
  }

  async listGoogleAdsSnapshots(
    project: string,
    query?: { limit?: number; cursor?: string },
  ): Promise<GoogleAdsStoredSnapshotPage> {
    return this.invoke<GoogleAdsStoredSnapshotPage>(() =>
      getApiV1ProjectsByNameGoogleAdsSnapshots({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async getGoogleAdsSnapshot(project: string, snapshotId: string): Promise<GoogleAdsStoredSnapshotReadEnvelope> {
    return this.invoke<GoogleAdsStoredSnapshotReadEnvelope>(() =>
      getApiV1ProjectsByNameGoogleAdsSnapshotsBySnapshotId({
        client: this.heyClient,
        path: { name: project, snapshotId },
      }),
    )
  }

  async getGtmStatus(project: string): Promise<GtmConnectionStatusDto> {
    return this.invoke<GtmConnectionStatusDto>(() =>
      getApiV1ProjectsByNameGtmStatus({
        client: this.heyClient,
        path: { name: project },
      }),
    )
  }

  async listGtmAccounts(project: string): Promise<GtmAccountsResponse> {
    return this.invoke<GtmAccountsResponse>(() =>
      getApiV1ProjectsByNameGtmAccounts({
        client: this.heyClient,
        path: { name: project },
      }),
    )
  }

  async listGtmContainers(project: string, accountId: string): Promise<GtmContainerListResponse> {
    return this.invoke<GtmContainerListResponse>(() =>
      getApiV1ProjectsByNameGtmAccountsByAccountIdContainers({
        client: this.heyClient,
        path: { name: project, accountId },
      }),
    )
  }

  async listGtmWorkspaces(
    project: string,
    accountId: string,
    containerId: string,
  ): Promise<GtmWorkspaceListResponse> {
    return this.invoke<GtmWorkspaceListResponse>(() =>
      getApiV1ProjectsByNameGtmAccountsByAccountIdContainersByContainerIdWorkspaces({
        client: this.heyClient,
        path: { name: project, accountId, containerId },
      }),
    )
  }

  async setGtmSelection(
    project: string,
    request: GtmResourceSelectionRequest,
  ): Promise<GtmConnectionStatusDto> {
    return this.invoke<GtmConnectionStatusDto>(() =>
      putApiV1ProjectsByNameGtmSelection({
        client: this.heyClient,
        path: { name: project },
        body: request,
      }),
    )
  }

  async triggerGtmSync(project: string): Promise<RunDto> {
    return this.invoke<RunDto>(() =>
      postApiV1ProjectsByNameGtmSync({
        client: this.heyClient,
        path: { name: project },
      }),
    )
  }

  async listGtmSnapshots(
    project: string,
    query?: { limit?: number; cursor?: string },
  ): Promise<GtmStoredSnapshotPage> {
    return this.invoke<GtmStoredSnapshotPage>(() =>
      getApiV1ProjectsByNameGtmSnapshots({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async getGtmSnapshot(project: string, snapshotId: string): Promise<GtmStoredSnapshotReadEnvelope> {
    return this.invoke<GtmStoredSnapshotReadEnvelope>(() =>
      getApiV1ProjectsByNameGtmSnapshotsBySnapshotId({
        client: this.heyClient,
        path: { name: project, snapshotId },
      }),
    )
  }

  async listConversionTrackingContracts(project: string): Promise<ConversionTrackingContract[]> {
    return this.invoke<ConversionTrackingContract[]>(() =>
      getApiV1ProjectsByNameConversionTrackingContracts({
        client: this.heyClient,
        path: { name: project },
      }),
    )
  }

  async getConversionTrackingContract(project: string, contractId: string): Promise<ConversionTrackingContract> {
    return this.invoke<ConversionTrackingContract>(() =>
      getApiV1ProjectsByNameConversionTrackingContractsByContractId({
        client: this.heyClient,
        path: { name: project, contractId },
      }),
    )
  }

  async createConversionTrackingContract(
    project: string,
    request: ConversionTrackingContractWriteRequest,
  ): Promise<ConversionTrackingContract> {
    return this.invoke<ConversionTrackingContract>(() =>
      postApiV1ProjectsByNameConversionTrackingContracts({
        client: this.heyClient,
        path: { name: project },
        body: request,
      }),
    )
  }

  async updateConversionTrackingContract(
    project: string,
    contractId: string,
    request: ConversionTrackingContractWriteRequest,
  ): Promise<ConversionTrackingContract> {
    return this.invoke<ConversionTrackingContract>(() =>
      putApiV1ProjectsByNameConversionTrackingContractsByContractId({
        client: this.heyClient,
        path: { name: project, contractId },
        body: request,
      }),
    )
  }

  async deleteConversionTrackingContract(project: string, contractId: string): Promise<void> {
    await this.invoke<void>(() =>
      deleteApiV1ProjectsByNameConversionTrackingContractsByContractId({
        client: this.heyClient,
        path: { name: project, contractId },
      }),
    )
  }

  async getConversionTrackingIntegrity(
    project: string,
    contractId: string,
  ): Promise<ConversionTrackingIntegrityReadEnvelope> {
    return this.invoke<ConversionTrackingIntegrityReadEnvelope>(() =>
      getApiV1ProjectsByNameConversionTrackingContractsByContractIdIntegrity({
        client: this.heyClient,
        path: { name: project, contractId },
      }),
    )
  }

  // Google Business Profile (Phase 1: auth + discovery)
  async listGbpLocalPosts(project: string, query: {accountName:string;locationName:string;pageToken?:string}): Promise<GbpLocalPostList> {
    return this.invoke<GbpLocalPostList>(() => getApiV1ProjectsByNameGbpLocalPosts({client:this.heyClient,path:{name:project},query}))
  }
  async getGbpLocalPost(project: string, postName: string): Promise<GbpLocalPostDto> {
    return this.invoke<GbpLocalPostDto>(() => getApiV1ProjectsByNameGbpLocalPost({client:this.heyClient,path:{name:project},query:{postName}}))
  }
  async getGbpLocalPostAttempt(project:string,attemptId:string,packageId:string):Promise<GbpLocalPostAttempt>{
    return this.invoke<GbpLocalPostAttempt>(()=>getApiV1ProjectsByNameGbpLocalPostAttempt({client:this.heyClient,path:{name:project},query:{attemptId,packageId}}))
  }
  async createGbpLocalPost(project: string, body: GbpLocalPostCreate): Promise<GbpLocalPostAttempt> {
    return this.invoke<GbpLocalPostAttempt>(() => postApiV1ProjectsByNameGbpLocalPosts({client:this.heyClient,path:{name:project},body}))
  }
  async readGbpReviewsLive(project: string, query: {accountName:string;locationName:string}): Promise<GbpLiveReviews> {
    return this.invoke<GbpLiveReviews>(() => getApiV1ProjectsByNameGbpReviewsLive({
      client: this.heyClient, path: { name: project }, query, headers: { [GBP_REVIEWER_MATCH_HEADER]: 'true' },
    }))
  }
  async getGbpReviewReplyAttempt(project: string, query: GbpReviewReplyLookup): Promise<GbpReviewReplyAttempt> {
    const result = await this.invoke<unknown>(() =>
      getApiV1ProjectsByNameGbpReviewsAttempt({ client: this.heyClient, path: { name: project }, query, redirect: 'error' }),
    )
    const receipt = gbpReviewReplyAttemptSchema.safeParse(result)
    if (!receipt.success || receipt.data.attemptId !== query.attemptId ||
        receipt.data.reviewName !== query.reviewName || receipt.data.commentDigest !== query.commentDigest) {
      throw new CliError({
        code: 'UNKNOWN_OUTCOME',
        message: 'The saved attempt does not match the requested reply. Check Google and do not resend.',
        details: { reason: 'gbp-reply-uncertain' },
        exitCode: EXIT_SYSTEM_ERROR,
      })
    }
    return receipt.data
  }
  async replyToGbpReview(project: string, body: GbpReviewReplyRequest): Promise<GbpReviewReplyReceipt> {
    const uncertain = () => new CliError({
      code: 'UNKNOWN_OUTCOME',
      message: 'The reply could not be confirmed. Check the live review before taking further action. Do not resend.',
      details: { reason: 'gbp-reply-uncertain' },
      exitCode: EXIT_SYSTEM_ERROR,
    })
    let result: unknown
    try {
      result = await this.invoke<unknown>(() =>
        postApiV1ProjectsByNameGbpReviewsReply({ client: this.heyClient, path: { name: project }, body, redirect: 'error' }),
      )
    } catch (error) {
      // A server error can follow Google's acceptance if the receipt write failed.
      if (error instanceof CliError) {
        const reason = error.details?.reason
        const refused = error.code === 'PROVIDER_ERROR' &&
          (reason === 'gbp-reply-preflight' || reason === 'gbp-reply-rejected')
        if (refused || (error.exitCode === EXIT_USER_ERROR && error.code !== 'API_ERROR')) throw error
      }
      throw uncertain()
    }
    const receipt = gbpReviewReplyReceiptSchema.safeParse(result)
    if (!receipt.success || receipt.data.attemptId !== body.attemptId ||
        receipt.data.reviewName !== body.reviewName || receipt.data.comment !== body.comment) throw uncertain()
    return receipt.data
  }
  async listGbpAccounts(project: string): Promise<GbpAccountListResponse> {
    return this.invoke<GbpAccountListResponse>(() =>
      getApiV1ProjectsByNameGbpAccounts({
        client: this.heyClient,
        path: { name: project },
      }),
    )
  }

  async discoverGbpLocations(project: string, body?: { selectAllNew?: boolean; accountName?: string; switchAccount?: boolean }): Promise<GbpLocationListResponse> {
    return this.invoke<GbpLocationListResponse>(() =>
      postApiV1ProjectsByNameGbpLocationsDiscover({
        client: this.heyClient,
        path: { name: project },
        body: body ?? {},
      }),
    )
  }

  async listGbpLocations(project: string, opts?: { selected?: boolean }): Promise<GbpLocationListResponse> {
    return this.invoke<GbpLocationListResponse>(() =>
      getApiV1ProjectsByNameGbpLocations({
        client: this.heyClient,
        path: { name: project },
        query: opts?.selected === undefined ? undefined : { selected: String(opts.selected) } as never,
      }),
    )
  }

  async setGbpLocationSelection(project: string, locationName: string, selected: boolean): Promise<GbpLocationDto> {
    return this.invoke<GbpLocationDto>(() =>
      putApiV1ProjectsByNameGbpLocationsByLocationNameSelection({
        client: this.heyClient,
        path: { name: project, locationName } as never,
        body: { selected },
      }),
    )
  }

  async disconnectGbp(project: string, confirmShared?: string): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameGbpConnection({
        client: this.heyClient,
        query: { confirmShared },
        path: { name: project },
      }),
    )
  }

  async triggerGbpSync(
    project: string,
    body?: { locationNames?: string[]; daysOfMetrics?: number; monthsOfKeywords?: number },
  ): Promise<GbpSyncResponse> {
    return this.invoke<GbpSyncResponse>(() =>
      postApiV1ProjectsByNameGbpSync({
        client: this.heyClient,
        path: { name: project },
        body: body ?? {},
      }),
    )
  }

  async adsConnect(project: string, body: { apiKey: string }): Promise<AdsConnectionStatusDto> {
    return this.invoke<AdsConnectionStatusDto>(() =>
      postApiV1ProjectsByNameAdsConnect({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async adsDisconnect(project: string): Promise<AdsDisconnectResponse> {
    return this.invoke<AdsDisconnectResponse>(() =>
      deleteApiV1ProjectsByNameAdsConnection({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getAdsStatus(project: string): Promise<AdsConnectionStatusDto> {
    return this.invoke<AdsConnectionStatusDto>(() =>
      getApiV1ProjectsByNameAdsStatus({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getAdsAccount(project: string): Promise<AdsAccountDto> {
    return this.invoke<AdsAccountDto>(() =>
      getApiV1ProjectsByNameAdsAccount({ client: this.heyClient, path: { name: project } }),
    )
  }

  async searchAdsGeo(project: string, query: AdsGeoSearchQuery): Promise<AdsGeoSearchResponse> {
    return this.invoke<AdsGeoSearchResponse>(() =>
      getApiV1ProjectsByNameAdsGeoSearch({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async getAdsConversionPixels(project: string): Promise<AdsConversionPixelListResponse> {
    return this.invoke<AdsConversionPixelListResponse>(() =>
      getApiV1ProjectsByNameAdsConversionsPixels({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getAdsConversionEventSettings(project: string): Promise<AdsConversionEventSettingListResponse> {
    return this.invoke<AdsConversionEventSettingListResponse>(() =>
      getApiV1ProjectsByNameAdsConversionsEventSettings({ client: this.heyClient, path: { name: project } }),
    )
  }

  async triggerAdsSync(project: string): Promise<AdsSyncResponse> {
    return this.invoke<AdsSyncResponse>(() =>
      postApiV1ProjectsByNameAdsSync({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getAdsCampaigns(project: string): Promise<AdsCampaignListResponse> {
    return this.invoke<AdsCampaignListResponse>(() =>
      getApiV1ProjectsByNameAdsCampaigns({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getAdsInsights(
    project: string,
    query?: { level?: string; entityId?: string; from?: string; to?: string },
  ): Promise<AdsInsightsResponse> {
    return this.invoke<AdsInsightsResponse>(() =>
      getApiV1ProjectsByNameAdsInsights({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async getAdsSummary(project: string): Promise<AdsSummaryDto> {
    return this.invoke<AdsSummaryDto>(() =>
      getApiV1ProjectsByNameAdsSummary({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getAdsDeliveryDiagnostics(project: string): Promise<AdsDeliveryDiagnosticsDto> {
    return this.invoke<AdsDeliveryDiagnosticsDto>(() =>
      getApiV1ProjectsByNameAdsDeliveryDiagnostics({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getAdsLiveDelivery(
    project: string,
    opts?: { campaignId?: string; lookbackDays?: number },
  ): Promise<AdsLiveDeliveryDto> {
    return this.invoke<AdsLiveDeliveryDto>(() =>
      getApiV1ProjectsByNameAdsLiveDelivery({
        client: this.heyClient,
        path: { name: project },
        query: {
          ...(opts?.campaignId === undefined ? {} : { campaignId: opts.campaignId }),
          ...(opts?.lookbackDays === undefined ? {} : { lookbackDays: opts.lookbackDays }),
        },
      }),
    )
  }

  async getAdsOperation(project: string, operationKey: string): Promise<AdsOperationResponse> {
    return this.invoke<AdsOperationResponse>(() =>
      getApiV1ProjectsByNameAdsOperationsByOperationKey({
        client: this.heyClient,
        path: { name: project, operationKey },
      }),
    )
  }

  async getUnresolvedAdsOperations(
    project: string,
    query?: Partial<AdsUnresolvedOperationListQuery>,
  ): Promise<AdsUnresolvedOperationListResponse> {
    return this.invoke<AdsUnresolvedOperationListResponse>(() =>
      getApiV1ProjectsByNameAdsOperations({
        client: this.heyClient,
        path: { name: project },
        query: query
          ? {
              state: query.state?.join(','),
              limit: query.limit,
              cursor: query.cursor,
            }
          : undefined,
      }),
    )
  }

  async reconcileAdsOperation(
    project: string,
    operationKey: string,
  ): Promise<AdsOperationReconcileResponse> {
    return this.invoke<AdsOperationReconcileResponse>(() =>
      postApiV1ProjectsByNameAdsOperationsByOperationKeyReconcile({
        client: this.heyClient,
        path: { name: project, operationKey },
      }),
    )
  }

  async resumeAdsActivation(
    project: string,
    operationKey: string,
  ): Promise<AdsActivateTreeResponse> {
    return this.invoke<AdsActivateTreeResponse>(() =>
      postApiV1ProjectsByNameAdsOperationsByOperationKeyResumeActivation({
        client: this.heyClient,
        path: { name: project, operationKey },
      }),
    )
  }

  async createAdsActivationGrant(
    project: string,
    body: AdsActivationGrantCreateRequest,
  ): Promise<AdsActivationGrantResponse> {
    return this.invoke<AdsActivationGrantResponse>(() =>
      postApiV1ProjectsByNameAdsActivationGrants({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async revokeAdsActivationGrant(
    project: string,
    grantId: string,
  ): Promise<AdsActivationGrantResponse> {
    return this.invoke<AdsActivationGrantResponse>(() =>
      postApiV1ProjectsByNameAdsActivationGrantsByGrantIdRevoke({
        client: this.heyClient,
        path: { name: project, grantId },
      }),
    )
  }

  async uploadAdsImage(project: string, body: AdsImageUploadRequest): Promise<AdsOperationResponse> {
    return this.invoke<AdsOperationResponse>(() =>
      postApiV1ProjectsByNameAdsFiles({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async createAdsCampaign(project: string, body: AdsCampaignCreateRequest): Promise<AdsOperationResponse> {
    return this.invoke<AdsOperationResponse>(() =>
      postApiV1ProjectsByNameAdsCampaigns({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async updateAdsCampaign(
    project: string,
    campaignId: string,
    body: AdsCampaignUpdateRequest,
  ): Promise<AdsOperationResponse> {
    return this.invoke<AdsOperationResponse>(() =>
      postApiV1ProjectsByNameAdsCampaignsById({
        client: this.heyClient,
        path: { name: project, id: campaignId },
        body,
      }),
    )
  }

  async pauseAdsCampaign(
    project: string,
    campaignId: string,
    body: AdsPauseRequest,
  ): Promise<AdsOperationResponse> {
    return this.invoke<AdsOperationResponse>(() =>
      postApiV1ProjectsByNameAdsCampaignsByIdPause({
        client: this.heyClient,
        path: { name: project, id: campaignId },
        body,
      }),
    )
  }

  async activateAdsCampaignTree(
    project: string,
    campaignId: string,
    body: AdsActivateTreeRequest,
  ): Promise<AdsActivateTreeResponse> {
    return this.invoke<AdsActivateTreeResponse>(() =>
      postApiV1ProjectsByNameAdsCampaignsByIdActivateTree({
        client: this.heyClient,
        path: { name: project, id: campaignId },
        body,
      }),
    )
  }

  async createAdsAdGroup(project: string, body: AdsAdGroupCreateRequest): Promise<AdsOperationResponse> {
    return this.invoke<AdsOperationResponse>(() =>
      postApiV1ProjectsByNameAdsAdGroups({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async updateAdsAdGroup(
    project: string,
    adGroupId: string,
    body: AdsAdGroupUpdateRequest,
  ): Promise<AdsOperationResponse> {
    return this.invoke<AdsOperationResponse>(() =>
      postApiV1ProjectsByNameAdsAdGroupsById({
        client: this.heyClient,
        path: { name: project, id: adGroupId },
        body,
      }),
    )
  }

  async pauseAdsAdGroup(
    project: string,
    adGroupId: string,
    body: AdsPauseRequest,
  ): Promise<AdsOperationResponse> {
    return this.invoke<AdsOperationResponse>(() =>
      postApiV1ProjectsByNameAdsAdGroupsByIdPause({
        client: this.heyClient,
        path: { name: project, id: adGroupId },
        body,
      }),
    )
  }

  async createAdsAd(project: string, body: AdsAdCreateRequest): Promise<AdsOperationResponse> {
    return this.invoke<AdsOperationResponse>(() =>
      postApiV1ProjectsByNameAdsAds({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async updateAdsAd(
    project: string,
    adId: string,
    body: AdsAdUpdateRequest,
  ): Promise<AdsOperationResponse> {
    return this.invoke<AdsOperationResponse>(() =>
      postApiV1ProjectsByNameAdsAdsById({
        client: this.heyClient,
        path: { name: project, id: adId },
        body,
      }),
    )
  }

  async pauseAdsAd(project: string, adId: string, body: AdsPauseRequest): Promise<AdsOperationResponse> {
    return this.invoke<AdsOperationResponse>(() =>
      postApiV1ProjectsByNameAdsAdsByIdPause({
        client: this.heyClient,
        path: { name: project, id: adId },
        body,
      }),
    )
  }

  async listGbpMetrics(
    project: string,
    opts?: { locationName?: string; metric?: string; days?: number | string },
  ): Promise<GbpDailyMetricListResponse> {
    const query: Record<string, string> = {}
    if (opts?.locationName) query.locationName = opts.locationName
    if (opts?.metric) query.metric = opts.metric
    if (opts?.days !== undefined) query.days = String(opts.days)
    return this.invoke<GbpDailyMetricListResponse>(() =>
      getApiV1ProjectsByNameGbpMetrics({
        client: this.heyClient,
        path: { name: project },
        query: Object.keys(query).length > 0 ? query as never : undefined,
      }),
    )
  }

  async listGbpKeywords(project: string, opts?: { locationName?: string; month?: string }): Promise<GbpKeywordImpressionListResponse> {
    return this.invoke<GbpKeywordImpressionListResponse>(() =>
      getApiV1ProjectsByNameGbpKeywords({
        client: this.heyClient,
        path: { name: project },
        query: opts,
      }),
    )
  }

  async listGbpPlaceActions(project: string, opts?: { locationName?: string }): Promise<GbpPlaceActionListResponse> {
    return this.invoke<GbpPlaceActionListResponse>(() =>
      getApiV1ProjectsByNameGbpPlaceActions({
        client: this.heyClient,
        path: { name: project },
        query: opts?.locationName ? { locationName: opts.locationName } as never : undefined,
      }),
    )
  }

  async listGbpLodging(project: string, opts?: { locationName?: string }): Promise<GbpLodgingListResponse> {
    return this.invoke<GbpLodgingListResponse>(() =>
      getApiV1ProjectsByNameGbpLodging({
        client: this.heyClient,
        path: { name: project },
        query: opts?.locationName ? { locationName: opts.locationName } as never : undefined,
      }),
    )
  }

  async listGbpAttributes(project: string, opts?: { locationName?: string }): Promise<GbpAttributesListResponse> {
    return this.invoke<GbpAttributesListResponse>(() =>
      getApiV1ProjectsByNameGbpAttributes({
        client: this.heyClient,
        path: { name: project },
        query: opts?.locationName ? { locationName: opts.locationName } as never : undefined,
      }),
    )
  }

  async listGbpPlaces(project: string, opts?: { locationName?: string }): Promise<GbpPlaceDetailsListResponse> {
    return this.invoke<GbpPlaceDetailsListResponse>(() =>
      getApiV1ProjectsByNameGbpPlaces({
        client: this.heyClient,
        path: { name: project },
        query: opts?.locationName ? { locationName: opts.locationName } as never : undefined,
      }),
    )
  }

  async listGbpReviews(
    project: string,
    opts?: { locationName?: string; negative?: boolean | string; limit?: number | string },
  ): Promise<GbpReviewListResponse> {
    const query: Record<string, string> = {}
    if (opts?.locationName) query.locationName = opts.locationName
    if (opts?.negative !== undefined) query.negative = String(opts.negative)
    if (opts?.limit !== undefined) query.limit = String(opts.limit)
    return this.invoke<GbpReviewListResponse>(() =>
      getApiV1ProjectsByNameGbpReviews({
        client: this.heyClient,
        path: { name: project },
        query: Object.keys(query).length > 0 ? query as never : undefined,
      }),
    )
  }

  async getGbpSummary(project: string, opts?: { locationName?: string }): Promise<GbpSummaryDto> {
    return this.invoke<GbpSummaryDto>(() =>
      getApiV1ProjectsByNameGbpSummary({
        client: this.heyClient,
        path: { name: project },
        query: opts?.locationName ? { locationName: opts.locationName } as never : undefined,
      }),
    )
  }

  // GSC data
  async gscSync(project: string, body?: { days?: number; full?: boolean }): Promise<RunDto> {
    return this.invoke<RunDto>(() =>
      postApiV1ProjectsByNameGoogleGscSync({
        client: this.heyClient,
        path: { name: project },
        body: body ?? {},
      }),
    )
  }

  async gscReport(project: string, params: GscReportParams): Promise<GscReportDto> {
    return this.invoke<GscReportDto>(() =>
      getApiV1ProjectsByNameGoogleGscReport({ client: this.heyClient, path: { name: project }, query: params }),
    )
  }

  async gscAiPerformance(project: string, params?: GscAiPerformanceParams): Promise<GscAiPerformanceDto> {
    return this.invoke<GscAiPerformanceDto>(() =>
      getApiV1ProjectsByNameGoogleGscAiPerformance({ client: this.heyClient, path: { name: project }, query: params }),
    )
  }

  async gscPerformance(project: string, params?: Record<string, string>): Promise<GscPerformanceResponseDto> {
    return this.invoke<GscPerformanceResponseDto>(() =>
      getApiV1ProjectsByNameGoogleGscPerformance({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  async gscPerformanceDaily(project: string, params?: Record<string, string>): Promise<GscPerformanceDailyDto> {
    return this.invoke<GscPerformanceDailyDto>(() =>
      getApiV1ProjectsByNameGoogleGscPerformanceDaily({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  async gscAiPages(project: string, params?: Record<string, string>): Promise<GscAiPagesDto> {
    return this.invoke<GscAiPagesDto>(() =>
      getApiV1ProjectsByNameGoogleGscAiPages({ client: this.heyClient, path: { name: project }, query: params as never }),
    )
  }

  async gscSurfaces(project: string, params?: Record<string, string>): Promise<GscSurfacesDto> {
    return this.invoke<GscSurfacesDto>(() =>
      getApiV1ProjectsByNameGoogleGscSurfaces({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  async gscTopPages(project: string, params?: Record<string, string>): Promise<GscTopPagesDto> {
    return this.invoke<GscTopPagesDto>(() =>
      getApiV1ProjectsByNameGoogleGscTopPages({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  async gscQueryPages(project: string, params?: Record<string, string>): Promise<GscQueryPagesDto> {
    return this.invoke<GscQueryPagesDto>(() =>
      getApiV1ProjectsByNameGoogleGscQueryPages({ client: this.heyClient, path: { name: project }, query: params as never }),
    )
  }

  async gscQueryTotals(project: string, params?: Record<string, string>): Promise<GscQueryTotalsDto> {
    return this.invoke<GscQueryTotalsDto>(() =>
      getApiV1ProjectsByNameGoogleGscQueryTotals({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  async gscInspect(project: string, url: string): Promise<GscUrlInspectionDto> {
    return this.invoke<GscUrlInspectionDto>(() =>
      postApiV1ProjectsByNameGoogleGscInspect({
        client: this.heyClient,
        path: { name: project },
        body: { url },
      }),
    )
  }

  async gscInspections(project: string, params?: Record<string, string>): Promise<GscUrlInspectionDto[]> {
    return this.invoke<GscUrlInspectionDto[]>(() =>
      getApiV1ProjectsByNameGoogleGscInspections({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  async gscRichResultIssues(project: string): Promise<GscRichResultIssuesDto> {
    return this.invoke<GscRichResultIssuesDto>(() =>
      getApiV1ProjectsByNameGoogleGscRichResultIssues({ client: this.heyClient, path: { name: project } }),
    )
  }

  async gscDeindexed(project: string): Promise<object[]> {
    return this.invoke<object[]>(() =>
      getApiV1ProjectsByNameGoogleGscDeindexed({ client: this.heyClient, path: { name: project } }),
    )
  }

  async gscCoverage(project: string): Promise<GscCoverageSummaryDto> {
    return this.invoke<GscCoverageSummaryDto>(() =>
      getApiV1ProjectsByNameGoogleGscCoverage({ client: this.heyClient, path: { name: project } }),
    )
  }

  async gscCoverageHistory(project: string, params?: { limit?: number }): Promise<GscCoverageSnapshotDto[]> {
    return this.invoke<GscCoverageSnapshotDto[]>(() =>
      getApiV1ProjectsByNameGoogleGscCoverageHistory({
        client: this.heyClient,
        path: { name: project },
        query: { limit: params?.limit },
      }),
    )
  }

  async gscInspectSitemap(project: string, body?: { sitemapUrl?: string }): Promise<object> {
    return this.invoke<object>(() =>
      postApiV1ProjectsByNameGoogleGscInspectSitemap({
        client: this.heyClient,
        path: { name: project },
        body: body ?? {},
      }),
    )
  }

  async gscSitemaps(project: string, params?: { sitemapIndex?: string }): Promise<GscSitemapListResponseDto> {
    return this.invoke<GscSitemapListResponseDto>(() =>
      getApiV1ProjectsByNameGoogleGscSitemaps({
        client: this.heyClient,
        path: { name: project },
        query: { sitemapIndex: params?.sitemapIndex },
      }),
    )
  }

  async gscSubmitSitemaps(project: string, body: GscSubmitSitemapsRequestDto): Promise<GscSubmitSitemapsResponseDto> {
    return this.invoke<GscSubmitSitemapsResponseDto>(() =>
      postApiV1ProjectsByNameGoogleGscSitemapsSubmit({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async gscDiscoverSitemaps(project: string): Promise<GscDiscoverSitemapsResponseDto> {
    return this.invoke<GscDiscoverSitemapsResponseDto>(() =>
      postApiV1ProjectsByNameGoogleGscDiscoverSitemaps({ client: this.heyClient, path: { name: project } }),
    )
  }

  // ── Google Indexing API ────────────────────────────────────────────────

  async googleRequestIndexing(project: string, body: { urls: string[]; allUnindexed?: boolean }): Promise<IndexingRequestResponseDto> {
    return this.invoke<IndexingRequestResponseDto>(() =>
      postApiV1ProjectsByNameGoogleIndexingRequest({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  // ── Bing Webmaster Tools ───────────────────────────────────────────────

  async bingConnect(project: string, body: BingConnectRequest): Promise<BingConnectResponseDto> {
    return this.invoke<BingConnectResponseDto>(() =>
      postApiV1ProjectsByNameBingConnect({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async bingSignIn(project: string): Promise<BingOAuthStartResponse> {
    return this.invoke<BingOAuthStartResponse>(() =>
      postApiV1ProjectsByNameBingOauthConnect({ client: this.heyClient, path: { name: project } }),
    )
  }

  async bingDisconnect(project: string): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameBingDisconnect({ client: this.heyClient, path: { name: project } }),
    )
  }

  async bingStatus(project: string): Promise<BingStatusDto> {
    return this.invoke<BingStatusDto>(() =>
      getApiV1ProjectsByNameBingStatus({ client: this.heyClient, path: { name: project } }),
    )
  }

  async bingSites(project: string): Promise<BingSitesResponseDto> {
    return this.invoke<BingSitesResponseDto>(() =>
      getApiV1ProjectsByNameBingSites({ client: this.heyClient, path: { name: project } }),
    )
  }

  async bingSetSite(project: string, siteUrl: string): Promise<BingSetSiteResponseDto> {
    return this.invoke<BingSetSiteResponseDto>(() =>
      postApiV1ProjectsByNameBingSetSite({
        client: this.heyClient,
        path: { name: project },
        body: { siteUrl },
      }),
    )
  }

  async bingCoverage(project: string): Promise<BingCoverageSummaryDto> {
    return this.invoke<BingCoverageSummaryDto>(() =>
      getApiV1ProjectsByNameBingCoverage({ client: this.heyClient, path: { name: project } }),
    )
  }

  async bingCoverageHistory(project: string, params?: { limit?: number }): Promise<BingCoverageSnapshotDto[]> {
    return this.invoke<BingCoverageSnapshotDto[]>(() =>
      getApiV1ProjectsByNameBingCoverageHistory({
        client: this.heyClient,
        path: { name: project },
        query: { limit: params?.limit },
      }),
    )
  }

  async bingInspections(project: string, params?: Record<string, string>): Promise<object[]> {
    return this.invoke<object[]>(() =>
      getApiV1ProjectsByNameBingInspections({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  async bingInspectUrl(project: string, url: string): Promise<object> {
    return this.invoke<object>(() =>
      postApiV1ProjectsByNameBingInspectUrl({
        client: this.heyClient,
        path: { name: project },
        body: { url },
      }),
    )
  }

  async bingInspectSitemap(project: string, body?: { sitemapUrl?: string }): Promise<object> {
    return this.invoke<object>(() =>
      postApiV1ProjectsByNameBingInspectSitemap({
        client: this.heyClient,
        path: { name: project },
        body: body ?? {},
      }),
    )
  }

  async bingRequestIndexing(project: string, body: { urls?: string[]; allUnindexed?: boolean }): Promise<BingIndexingRequestResponseDto> {
    return this.invoke<BingIndexingRequestResponseDto>(() =>
      postApiV1ProjectsByNameBingRequestIndexing({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async bingPerformance(project: string, params?: Record<string, string>): Promise<object[]> {
    return this.invoke<object[]>(() =>
      getApiV1ProjectsByNameBingPerformance({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  /** The site's sitemaps against what Google and Bing list, with what each engine is missing (stored). */
  async sitemaps(project: string): Promise<SitemapCoverageResponseDto> {
    return this.invoke<SitemapCoverageResponseDto>(() =>
      getApiV1ProjectsByNameSitemaps({ client: this.heyClient, path: { name: project } }),
    )
  }

  /** Ask Bing to read a sitemap: adds a new one, rereads a listed one. */
  async bingSubmitSitemap(project: string, sitemapUrl: string): Promise<BingSubmitSitemapResponseDto> {
    return this.invoke<BingSubmitSitemapResponseDto>(() =>
      postApiV1ProjectsByNameBingSitemaps({ client: this.heyClient, path: { name: project }, body: { sitemapUrl } }),
    )
  }

  /** The project's IndexNow key (masked), key file address and last submission. */
  async indexNowStatus(project: string): Promise<IndexNowStatusDto> {
    return this.invoke<IndexNowStatusDto>(() =>
      getApiV1ProjectsByNameIndexnow({ client: this.heyClient, path: { name: project } }),
    )
  }

  /** Save or replace the project's IndexNow key. The answer masks the key. */
  async indexNowSetKey(project: string, body: IndexNowKeySetRequest): Promise<IndexNowStatusDto> {
    return this.invoke<IndexNowStatusDto>(() =>
      putApiV1ProjectsByNameIndexnow({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async indexNowRemoveKey(project: string): Promise<IndexNowKeyRemoveResponseDto> {
    return this.invoke<IndexNowKeyRemoveResponseDto>(() =>
      deleteApiV1ProjectsByNameIndexnow({ client: this.heyClient, path: { name: project } }),
    )
  }

  /** Recorded IndexNow submissions, newest first. */
  async indexNowSubmissions(project: string, query?: { limit?: number }): Promise<IndexNowSubmissionsResponseDto> {
    return this.invoke<IndexNowSubmissionsResponseDto>(() =>
      getApiV1ProjectsByNameIndexnowSubmissions({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  /** Send URLs to IndexNow, or preview them with `dryRun`. */
  async indexNowSubmit(project: string, body: IndexNowSubmitRequest): Promise<IndexNowSubmitResponseDto> {
    return this.invoke<IndexNowSubmitResponseDto>(() =>
      postApiV1ProjectsByNameIndexnowSubmit({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async bingSync(project: string): Promise<RunDto> {
    return this.invoke<RunDto>(() =>
      postApiV1ProjectsByNameBingSync({ client: this.heyClient, path: { name: project } }),
    )
  }

  async bingTraffic(project: string, query?: { startDate?: string; endDate?: string; days?: string; window?: '7d' | '30d' | '90d' | 'all' }): Promise<BingTrafficResponseDto> {
    return this.invoke<BingTrafficResponseDto>(() =>
      getApiV1ProjectsByNameBingTraffic({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async bingQueries(
    project: string,
    query?: { startDate?: string; endDate?: string; days?: string; window?: '7d' | '30d' | '90d' | 'all'; query?: string; match?: 'contains' | 'exact'; groupBy?: string; limit?: number; offset?: number },
  ): Promise<BingQueryTotalsResponseDto> {
    return this.invoke<BingQueryTotalsResponseDto>(() =>
      getApiV1ProjectsByNameBingQueries({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async bingPages(
    project: string,
    query?: { startDate?: string; endDate?: string; days?: string; window?: '7d' | '30d' | '90d' | 'all'; page?: string; match?: 'contains' | 'exact'; groupBy?: string; limit?: number; offset?: number },
  ): Promise<BingPageTotalsResponseDto> {
    return this.invoke<BingPageTotalsResponseDto>(() =>
      getApiV1ProjectsByNameBingPages({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async bingCrawlStats(project: string, query?: { startDate?: string; endDate?: string; days?: string }): Promise<BingCrawlStatsResponseDto> {
    return this.invoke<BingCrawlStatsResponseDto>(() =>
      getApiV1ProjectsByNameBingCrawlStats({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async bingSitemaps(project: string): Promise<BingSitemapsResponseDto> {
    return this.invoke<BingSitemapsResponseDto>(() =>
      getApiV1ProjectsByNameBingSitemaps({ client: this.heyClient, path: { name: project } }),
    )
  }

  async bingSite(project: string, query?: { kind?: string }): Promise<BingSiteResponseDto> {
    return this.invoke<BingSiteResponseDto>(() =>
      getApiV1ProjectsByNameBingSite({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async bingKeywordDemand(project: string, query?: { query?: string }): Promise<BingKeywordDemandResponseDto> {
    return this.invoke<BingKeywordDemandResponseDto>(() =>
      getApiV1ProjectsByNameBingKeywordDemand({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async bingQueryPages(project: string, searchQuery: string): Promise<BingQueryPagesResponseDto> {
    return this.invoke<BingQueryPagesResponseDto>(() =>
      getApiV1ProjectsByNameBingQueryPages({ client: this.heyClient, path: { name: project }, query: { query: searchQuery } }),
    )
  }

  async bingPageQueries(project: string, page: string): Promise<BingPageQueriesResponseDto> {
    return this.invoke<BingPageQueriesResponseDto>(() =>
      getApiV1ProjectsByNameBingPageQueries({ client: this.heyClient, path: { name: project }, query: { page } }),
    )
  }

  async bingQueryHistory(project: string, query: { query: string; page?: string }): Promise<BingQueryHistoryResponseDto> {
    return this.invoke<BingQueryHistoryResponseDto>(() =>
      getApiV1ProjectsByNameBingQueryHistory({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async bingUrlTraffic(project: string, query: { url: string; children?: string; page?: string }): Promise<BingUrlTrafficResponseDto> {
    return this.invoke<BingUrlTrafficResponseDto>(() =>
      getApiV1ProjectsByNameBingUrlTraffic({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async bingUrlChildren(project: string, query: { url: string; page?: string }): Promise<BingUrlChildrenResponseDto> {
    return this.invoke<BingUrlChildrenResponseDto>(() =>
      getApiV1ProjectsByNameBingUrlChildren({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async bingLinks(project: string, query?: { url?: string; page?: string }): Promise<BingLinksResponseDto> {
    return this.invoke<BingLinksResponseDto>(() =>
      getApiV1ProjectsByNameBingLinks({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async bingLinkHistory(project: string, query?: Record<string, string>): Promise<BingLinkHistoryDto> {
    return this.invoke<BingLinkHistoryDto>(() =>
      getApiV1ProjectsByNameBingLinkHistory({ client: this.heyClient, path: { name: project }, query: query as never }),
    )
  }

  async bingFetchedUrls(project: string, query?: { url?: string }): Promise<BingFetchedUrlsResponseDto> {
    return this.invoke<BingFetchedUrlsResponseDto>(() =>
      getApiV1ProjectsByNameBingFetchedUrls({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async bingKeywords(
    project: string,
    query: { keyword: string; country?: string; language?: string; startDate?: string; endDate?: string },
  ): Promise<BingKeywordResearchResponseDto> {
    return this.invoke<BingKeywordResearchResponseDto>(() =>
      getApiV1ProjectsByNameBingKeywords({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  // ── CDP browser provider ───────────────────────────────────────────────

  async getCdpStatus(): Promise<CdpStatusDto> {
    return this.invoke<CdpStatusDto>(() => getApiV1CdpStatus({ client: this.heyClient }))
  }

  async cdpScreenshot(query: string, targets?: string[]): Promise<CdpScreenshotResultDto> {
    const body = parseCliInput(cdpScreenshotRequestSchema, { query, targets }, 'The browser query')
    // Older hosts echo the input label. Send the canonical short name so
    // requesting the provider ID also yields a valid result on those hosts.
    return this.invoke<CdpScreenshotResultDto>(() =>
      postApiV1CdpScreenshot({ client: this.heyClient, body: { query: body.query, targets: body.targets ? ['chatgpt'] : undefined } }),
    )
  }

  async getBrowserDiff(project: string, runId: string): Promise<object> {
    return this.invoke<object>(() =>
      getApiV1ProjectsByNameRunsByRunIdBrowserDiff({
        client: this.heyClient,
        path: { name: project, runId },
      }),
    )
  }

  // ── Google Analytics 4 ─────────────────────────────────────────────────

  private async requireGaRevisionSupport(project: string): Promise<void> {
    // Older servers silently ignore unknown request fields, including DELETE query parameters.
    if (!(await this.gaStatus(project)).revision) {
      throw new CliError({ code: 'NOT_IMPLEMENTED', message: 'Upgrade Canonry to verify the GA4 connection revision before changing it.' })
    }
  }

  async gaConnect(project: string, body: { propertyId: string; keyJson?: string; expectedRevision?: string }): Promise<GaConnectResponse> {
    if (body.expectedRevision !== undefined) await this.requireGaRevisionSupport(project)
    return this.invoke<GaConnectResponse>(() =>
      postApiV1ProjectsByNameGaConnect({ client: this.heyClient, path: { name: project }, body: body as never }),
    )
  }

  async gaDisconnect(project: string, expectedRevision?: string): Promise<void> {
    if (expectedRevision !== undefined) await this.requireGaRevisionSupport(project)
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameGaDisconnect({ client: this.heyClient, path: { name: project }, query: { expectedRevision } }),
    )
  }

  async gaStatus(project: string): Promise<GaStatusResponse> {
    return this.invoke<GaStatusResponse>(() =>
      getApiV1ProjectsByNameGaStatus({ client: this.heyClient, path: { name: project } }),
    )
  }

  async gaProperties(project: string): Promise<GA4PropertiesDto> {
    return this.invoke<GA4PropertiesDto>(() =>
      getApiV1ProjectsByNameGaProperties({ client: this.heyClient, path: { name: project } }),
    )
  }

  async gaAcquisition(project: string, query?: GaAcquisitionQuery): Promise<GaAcquisitionResponse> {
    return this.invoke<GaAcquisitionResponse>(() => getApiV1ProjectsByNameGaAcquisition({ client: this.heyClient, path: { name: project }, query }))
  }

  async gaMeasurementAnalysis(
    project: string,
    params?: Record<string, string>,
  ): Promise<GaMeasurementAnalysisDto> {
    return this.invoke<GaMeasurementAnalysisDto>(() =>
      getApiV1ProjectsByNameGaMeasurementAnalysis({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  /**
   * One stored window of GA4's Search Console landing-page report
   * (`window`, `limit`, `offset`). Its `total` is GA4's own Total row.
   */
  async gaSearchLandingPages(
    project: string,
    params?: Record<string, string>,
  ): Promise<GaSearchLandingPagesResponse> {
    return this.invoke<GaSearchLandingPagesResponse>(() =>
      getApiV1ProjectsByNameGaSearchLandingPages({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  async gaSync(project: string, body?: { days?: number; only?: string }): Promise<GaSyncResponse> {
    return this.invoke<GaSyncResponse>(() =>
      postApiV1ProjectsByNameGaSync({
        client: this.heyClient,
        path: { name: project },
        // `--only` is forwarded verbatim: the server validates it against
        // `gaSyncOnlySchema` and names the accepted values in its 400.
        body: (body ?? {}) as never,
      }),
    )
  }

  async webAnalyticsProviders(): Promise<WebAnalyticsProvidersResponse> {
    return this.invoke<WebAnalyticsProvidersResponse>(() =>
      getApiV1WebAnalyticsProviders({ client: this.heyClient }),
    )
  }

  async webAnalyticsConnect(project: string, body: WebAnalyticsConnectRequest): Promise<WebAnalyticsConnectResponse> {
    return this.invoke<WebAnalyticsConnectResponse>(() =>
      postApiV1ProjectsByNameWebAnalyticsConnect({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async webAnalyticsDisconnect(project: string, provider: string, targetKey?: string, expectedRevision?: string): Promise<WebAnalyticsDisconnectResponse> {
    // Older servers ignore unknown DELETE query parameters. Verify support on
    // the exact binding first. The server still checks the pin at write time.
    if (expectedRevision !== undefined) {
      const scope = targetKey ?? null
      const status = await this.webAnalyticsStatus(project, true)
      const current = status.connections.find(item => item.provider === provider && item.targetKey === scope)
      if (!current) {
        if (expectedRevision === 'absent') return { provider, targetKey: scope, disconnected: false }
        throw new CliError({
          code: 'CONFLICT',
          message: 'This web analytics connection no longer exists. Refresh its status and review it again.',
          details: { reason: 'web-analytics-connection-changed' },
        })
      }
      if (!current.revision) {
        throw new CliError({
          code: 'NOT_IMPLEMENTED',
          message: 'This server cannot verify a connection revision. Upgrade Canonry before disconnecting.',
        })
      }
    }
    return this.invoke<WebAnalyticsDisconnectResponse>(() =>
      deleteApiV1ProjectsByNameWebAnalyticsConnectionsByProvider({
        client: this.heyClient,
        path: { name: project, provider },
        query: { targetKey, expectedRevision },
      }),
    )
  }

  async webAnalyticsStatus(project: string, includeConflicts = false): Promise<WebAnalyticsStatusResponse> {
    return this.invoke<WebAnalyticsStatusResponse>(() =>
      getApiV1ProjectsByNameWebAnalyticsStatus({ client: this.heyClient, path: { name: project }, query: includeConflicts ? { includeConflicts } : undefined }),
    )
  }

  async webAnalyticsSync(project: string, body: WebAnalyticsSyncRequest = {}): Promise<WebAnalyticsSyncResponse> {
    return this.invoke<WebAnalyticsSyncResponse>(() =>
      postApiV1ProjectsByNameWebAnalyticsSync({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async socialStatsConnect(project: string, body: SocialStatsConnectRequest): Promise<SocialStatsConnectResponse> {
    return this.invoke<SocialStatsConnectResponse>(() =>
      postApiV1ProjectsByNameSocialStatsConnect({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async socialStatsDisconnect(project: string, platform: string, accountId: string): Promise<SocialStatsDisconnectResponse> {
    return this.invoke<SocialStatsDisconnectResponse>(() =>
      deleteApiV1ProjectsByNameSocialStatsConnectionsByPlatformByAccountId({ client: this.heyClient, path: { name: project, platform, accountId } }),
    )
  }

  async socialStatsStatus(project: string): Promise<SocialStatsStatusResponse> {
    return this.invoke<SocialStatsStatusResponse>(() =>
      getApiV1ProjectsByNameSocialStatsStatus({ client: this.heyClient, path: { name: project } }),
    )
  }

  async socialStatsPosts(project: string, params?: Record<string, string>): Promise<SocialStatsPostsResponse> {
    return this.invoke<SocialStatsPostsResponse>(() =>
      getApiV1ProjectsByNameSocialStatsPosts({
        client: this.heyClient,
        path: { name: project },
        // Forwarded verbatim: the server validates the platform, dates, limit and Property.
        query: params as never,
      }),
    )
  }

  async socialStatsSync(project: string, body: SocialStatsSyncRequest = {}): Promise<SocialStatsSyncResponse> {
    return this.invoke<SocialStatsSyncResponse>(() =>
      postApiV1ProjectsByNameSocialStatsSync({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async webAnalyticsAiReferrals(project: string, params?: Record<string, string>): Promise<WebAnalyticsAiReferralsResponse> {
    return this.invoke<WebAnalyticsAiReferralsResponse>(() =>
      getApiV1ProjectsByNameWebAnalyticsAiReferrals({
        client: this.heyClient,
        path: { name: project },
        // Forwarded verbatim: the server validates the window, dates, limit and provider.
        query: params as never,
      }),
    )
  }

  async gaTraffic(project: string, params?: Record<string, string>): Promise<GaTrafficResponse> {
    return this.invoke<GaTrafficResponse>(() =>
      getApiV1ProjectsByNameGaTraffic({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  async gaCoverage(project: string): Promise<GaCoverageResponse> {
    return this.invoke<GaCoverageResponse>(() =>
      getApiV1ProjectsByNameGaCoverage({ client: this.heyClient, path: { name: project } }),
    )
  }

  async gaAiReferralHistory(project: string, params?: Record<string, string>): Promise<GA4AiReferralHistoryEntry[]> {
    return this.invoke<GA4AiReferralHistoryEntry[]>(() =>
      getApiV1ProjectsByNameGaAiReferralHistory({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  async gaAiReferralDaily(project: string, params?: Record<string, string>): Promise<GA4AiReferralDailyDto> {
    return this.invoke<GA4AiReferralDailyDto>(() =>
      getApiV1ProjectsByNameGaAiReferralDaily({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  async gaSocialReferralHistory(project: string, params?: Record<string, string>): Promise<GA4SocialReferralHistoryEntry[]> {
    return this.invoke<GA4SocialReferralHistoryEntry[]>(() =>
      getApiV1ProjectsByNameGaSocialReferralHistory({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  async gaSocialReferralTrend(project: string): Promise<GaSocialReferralTrendResponse> {
    return this.invoke<GaSocialReferralTrendResponse>(() =>
      getApiV1ProjectsByNameGaSocialReferralTrend({ client: this.heyClient, path: { name: project } }),
    )
  }

  async gaAttributionTrend(project: string): Promise<GaAttributionTrendResponse> {
    return this.invoke<GaAttributionTrendResponse>(() =>
      getApiV1ProjectsByNameGaAttributionTrend({ client: this.heyClient, path: { name: project } }),
    )
  }

  async gaOverview(project: string, window?: GaOverviewWindow): Promise<GaOverviewResponse> {
    return this.invoke<GaOverviewResponse>(() =>
      getApiV1ProjectsByNameGaOverview({
        client: this.heyClient,
        path: { name: project },
        query: window ? { window } : undefined,
      }),
    )
  }

  async gaSessionHistory(project: string, params?: Record<string, string>): Promise<GA4SessionHistoryEntry[]> {
    return this.invoke<GA4SessionHistoryEntry[]>(() =>
      getApiV1ProjectsByNameGaSessionHistory({
        client: this.heyClient,
        path: { name: project },
        query: params as never,
      }),
    )
  }

  // ── Traffic — server-side ingestion ────────────────────────────────────

  async trafficConnectCloudRun(project: string, body: TrafficConnectCloudRunRequest): Promise<TrafficSourceDto> {
    return this.invoke<TrafficSourceDto>(() =>
      postApiV1ProjectsByNameTrafficConnectCloudRun({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async trafficConnectWordpress(project: string, body: TrafficConnectWordpressRequest): Promise<TrafficSourceDto> {
    return this.invoke<TrafficSourceDto>(() =>
      postApiV1ProjectsByNameTrafficConnectWordpress({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async trafficConnectVercel(project: string, body: TrafficConnectVercelRequest): Promise<TrafficSourceDto> {
    return this.invoke<TrafficSourceDto>(() =>
      postApiV1ProjectsByNameTrafficConnectVercel({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async trafficConnectCloudflare(
    project: string,
    body: TrafficConnectCloudflareRequest,
  ): Promise<TrafficConnectCloudflareResponse> {
    return this.invoke<TrafficConnectCloudflareResponse>(() =>
      postApiV1ProjectsByNameTrafficConnectCloudflare({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async trafficActivate(project: string, sourceId: string): Promise<TrafficSourceDto> {
    return this.invoke<TrafficSourceDto>(() =>
      postApiV1ProjectsByNameTrafficSourcesByIdActivate({
        client: this.heyClient,
        path: { name: project, id: sourceId },
      }),
    )
  }

  async trafficSync(
    project: string,
    sourceId: string,
    body?: { sinceMinutes?: number },
  ): Promise<TrafficSyncResponse> {
    return this.invoke<TrafficSyncResponse>(() =>
      postApiV1ProjectsByNameTrafficSourcesByIdSync({
        client: this.heyClient,
        path: { name: project, id: sourceId },
        body: body ?? {},
      }),
    )
  }

  async trafficBackfill(
    project: string,
    sourceId: string,
    body?: { days?: number },
  ): Promise<TrafficBackfillResponse> {
    return this.invoke<TrafficBackfillResponse>(() =>
      postApiV1ProjectsByNameTrafficSourcesByIdBackfill({
        client: this.heyClient,
        path: { name: project, id: sourceId },
        body: body ?? {},
      }),
    )
  }

  async trafficListSources(project: string): Promise<TrafficSourceListResponse> {
    return this.invoke<TrafficSourceListResponse>(() =>
      getApiV1ProjectsByNameTrafficSources({ client: this.heyClient, path: { name: project } }),
    )
  }

  async trafficReset(project: string, sourceId: string): Promise<TrafficSourceDetailDto> {
    return this.invoke<TrafficSourceDetailDto>(() =>
      postApiV1ProjectsByNameTrafficSourcesByIdReset({
        client: this.heyClient,
        path: { name: project, id: sourceId },
        body: { advanceToNow: true },
      }),
    )
  }

  async trafficDeclareGap(project: string, sourceId: string, skippedThroughAt: string): Promise<TrafficSourceDetailDto> {
    return this.invoke<TrafficSourceDetailDto>(() =>
      postApiV1ProjectsByNameTrafficSourcesByIdDeclareGap({
        client: this.heyClient,
        path: { name: project, id: sourceId },
        body: { skippedThroughAt },
      }),
    )
  }

  async trafficImport(project: string, body: TrafficLogImportRequest): Promise<TrafficLogImportResponse> {
    return this.invoke<TrafficLogImportResponse>(() =>
      postApiV1ProjectsByNameTrafficImport({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async trafficStatus(project: string): Promise<TrafficStatusResponse> {
    return this.invoke<TrafficStatusResponse>(() =>
      getApiV1ProjectsByNameTrafficStatus({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getTrafficAnalytics(project: string, period?: TrafficAnalyticsPeriodDays): Promise<TrafficAnalyticsResponse> {
    return this.invoke<TrafficAnalyticsResponse>(() =>
      getApiV1ProjectsByNameTrafficAnalytics({
        client: this.heyClient,
        path: { name: project },
        ...(period !== undefined && { query: { period } }),
      }),
    )
  }

  async trafficGetSource(project: string, sourceId: string): Promise<TrafficSourceDetailDto> {
    return this.invoke<TrafficSourceDetailDto>(() =>
      getApiV1ProjectsByNameTrafficSourcesById({
        client: this.heyClient,
        path: { name: project, id: sourceId },
      }),
    )
  }

  async trafficReferralAssessment(project: string, query: ReferralAssessmentQuery): Promise<ReferralAssessment> {
    return this.invoke<ReferralAssessment>(() => getApiV1ProjectsByNameTrafficReferralAssessment({
      client: this.heyClient, path: { name: project }, query,
    }))
  }

  async trafficListSamples(project: string, query?: TrafficSamplesQuery): Promise<TrafficSamplesResponse> {
    return this.invoke<TrafficSamplesResponse>(() => getApiV1ProjectsByNameTrafficSamples({ client: this.heyClient, path: { name: project }, query }))
  }

  async trafficAgentJourneys(project: string, query?: AgentJourneysQuery): Promise<AgentJourneysResponse> {
    return this.invoke<AgentJourneysResponse>(() => getApiV1ProjectsByNameTrafficAgentJourneys({ client: this.heyClient, path: { name: project }, query }))
  }

  async trafficAgentJourney(project: string, journeyId: string, query?: AgentJourneysQuery): Promise<AgentJourneyDetailResponse> {
    return this.invoke<AgentJourneyDetailResponse>(() => getApiV1ProjectsByNameTrafficAgentJourneysByJourneyId({ client: this.heyClient, path: { name: project, journeyId }, query }))
  }

  async trafficUnrecognizedAgents(project: string, query?: TrafficUnrecognizedAgentsQuery): Promise<TrafficUnrecognizedAgentsResponse> {
    return this.invoke<TrafficUnrecognizedAgentsResponse>(() => getApiV1ProjectsByNameTrafficUnrecognizedAgents({ client: this.heyClient, path: { name: project }, query }))
  }

  async journeysSummary(project: string, query?: JourneySummaryQuery): Promise<JourneySummaryResponse> {
    return this.invoke<JourneySummaryResponse>(() => getApiV1ProjectsByNameJourneysSummary({ client: this.heyClient, path: { name: project }, query }))
  }

  async journeysList(project: string, query?: JourneysQuery): Promise<JourneysResponse> {
    return this.invoke<JourneysResponse>(() => getApiV1ProjectsByNameJourneys({ client: this.heyClient, path: { name: project }, query }))
  }

  async journeyGet(project: string, visitorKey: string, query?: JourneyDetailQuery): Promise<JourneyDetailResponse> {
    return this.invoke<JourneyDetailResponse>(() => getApiV1ProjectsByNameJourneysByVisitorKey({ client: this.heyClient, path: { name: project, visitorKey }, query }))
  }

  async trafficListEvents(
    project: string,
    params?: {
      since?: string; until?: string; kind?: string; limit?: number; sourceId?: string; granularity?: TrafficSeriesGranularity
      path?: string; agent?: string; pathClass?: string; status?: string; operator?: string; verification?: string; cursor?: string; groupBy?: string
    },
  ): Promise<TrafficEventsResponse> {
    return this.invoke<TrafficEventsResponse>(() =>
      getApiV1ProjectsByNameTrafficEvents({
        client: this.heyClient,
        path: { name: project },
        query: {
          since: params?.since,
          until: params?.until,
          kind: params?.kind,
          limit: params?.limit !== undefined ? String(params.limit) : undefined,
          sourceId: params?.sourceId,
          granularity: params?.granularity,
          path: params?.path,
          agent: params?.agent,
          pathClass: params?.pathClass,
          status: params?.status,
          operator: params?.operator,
          verification: params?.verification,
          cursor: params?.cursor,
          groupBy: params?.groupBy,
        } as never,
      }),
    )
  }

  /** Per page: AI crawler hits, AI user fetches, AI referral arrivals and cited answers, over one window. */
  async trafficPages(
    project: string,
    params: {
      since?: string; until?: string; sourceId?: string; domain?: string; path?: string; pathClass?: string
      sort?: TrafficPagesSort; engine?: AiReferralEngine; limit?: number; cursor?: string
    } = {},
  ): Promise<TrafficPagesResponse> {
    return this.invoke<TrafficPagesResponse>(() =>
      getApiV1ProjectsByNameTrafficPages({
        client: this.heyClient,
        path: { name: project },
        query: {
          since: params.since,
          until: params.until,
          sourceId: params.sourceId,
          domain: params.domain,
          path: params.path,
          pathClass: params.pathClass,
          sort: params.sort,
          engine: params.engine,
          limit: params.limit,
          cursor: params.cursor,
        },
      }),
    )
  }

  // ── Discovery ──────────────────────────────────────────────────────────

  async triggerDiscoveryRun(
    project: string,
    body?: { icpDescription?: string; buyerDescription?: string; seedProviders?: Array<'gemini' | 'openai'>; dedupThreshold?: number; maxProbes?: number; probeConcurrency?: number; locations?: string[] },
  ): Promise<DiscoveryRunStartResponse> {
    return this.invoke<DiscoveryRunStartResponse>(() =>
      postApiV1ProjectsByNameDiscoverRun({
        client: this.heyClient,
        path: { name: project },
        body: body ?? {},
      }),
    )
  }

  async listDiscoverySessions(project: string, opts?: { limit?: number }): Promise<DiscoverySessionDto[]> {
    return this.invoke<DiscoverySessionDto[]>(() =>
      getApiV1ProjectsByNameDiscoverSessions({
        client: this.heyClient,
        path: { name: project },
        query: { limit: opts?.limit !== undefined ? String(opts.limit) : undefined } as never,
      }),
    )
  }

  async getDiscoverySession(project: string, sessionId: string): Promise<DiscoverySessionDetailDto> {
    return this.invoke<DiscoverySessionDetailDto>(() =>
      getApiV1ProjectsByNameDiscoverSessionsById({
        client: this.heyClient,
        path: { name: project, id: sessionId },
      }),
    )
  }

  // ── Research query runs ────────────────────────────────────────────────

  /** Preview or clear exact saved visibility/research run IDs. */
  async clearResults(project: string, request: ResultsClearRequest): Promise<ResultsClearResponse> {
    return this.invoke<ResultsClearResponse>(() => postApiV1ProjectsByNameResultsClear({
      client: this.heyClient, path: { name: project }, body: request,
    }))
  }

  /**
   * Start one saved research batch. Research results are deliberately kept
   * outside the tracked-query basket and visibility-run history.
   */
  async startResearchRun(project: string, request: ResearchRunCreate): Promise<ResearchRunDetailDto> {
    return this.invoke<ResearchRunDetailDto>(() =>
      postApiV1ProjectsByNameResearchRuns({
        client: this.heyClient,
        path: { name: project },
        body: request,
      }),
    )
  }

  /** Atomically accept reviewed destinations with a shared retry identity. */
  async startResearchBatch(project: string, request: ResearchBatchCreate): Promise<ResearchBatchDto> {
    return this.invoke<ResearchBatchDto>(() => postApiV1ProjectsByNameResearchBatches({
      client: this.heyClient, path: { name: project }, body: request,
    }))
  }

  async listResearchRuns(project: string, opts?: { limit?: number; cursor?: string }): Promise<ResearchRunListDto> {
    return this.invoke<ResearchRunListDto>(() =>
      getApiV1ProjectsByNameResearchRuns({
        client: this.heyClient,
        path: { name: project },
        query: { limit: opts?.limit !== undefined ? String(opts.limit) : undefined, cursor: opts?.cursor } as never,
      }),
    )
  }

  async getSeoContext(project: string): Promise<SeoContext> {
    return this.invoke<SeoContext>(() => getApiV1ProjectsByNameSeoContext({
      client: this.heyClient, path: { name: project },
    }))
  }

  async getSeoOperatorTask(id: string): Promise<SeoOperatorTask> {
    return this.invoke<SeoOperatorTask>(() => getApiV1SeoOperatorTasksById({ client: this.heyClient, path: { id } }))
  }

  async reconcileSeoTask(id: string, request: SeoReconcileInput): Promise<SeoReconcileResult> {
    return this.invoke<SeoReconcileResult>(() => postApiV1SeoOperatorTasksByIdReconcile({ client: this.heyClient, path: { id }, body: request }))
  }

  async getSeoStatus(project: string): Promise<SeoStatus> {
    return this.invoke<SeoStatus>(() => getApiV1ProjectsByNameSeoStatus({
      client: this.heyClient, path: { name: project },
    }))
  }

  async listSeoProfiles(project: string): Promise<SeoProfileList> {
    return this.invoke<SeoProfileList>(() => getApiV1ProjectsByNameSeoProfiles({
      client: this.heyClient, path: { name: project },
    }))
  }

  async getSeoProfile(project: string, id: string): Promise<SeoProfile> {
    return this.invoke<SeoProfile>(() => getApiV1ProjectsByNameSeoProfilesById({
      client: this.heyClient, path: { name: project, id },
    }))
  }

  async putSeoProfile(project: string, id: string, request: SeoProfileWrite): Promise<SeoProfile> {
    return this.invoke<SeoProfile>(() => putApiV1ProjectsByNameSeoProfilesById({
      client: this.heyClient, path: { name: project, id }, body: request,
    }))
  }

  async createSeoRefreshIntent(project: string, request: SeoRefreshIntentInput): Promise<SeoQuote> {
    return this.invoke<SeoQuote>(() => postApiV1ProjectsByNameSeoRefreshIntents({
      client: this.heyClient, path: { name: project }, body: request,
    }))
  }

  async syncSeo(project: string, request: SeoSyncInput): Promise<SeoRun> {
    return this.invoke<SeoRun>(() => postApiV1ProjectsByNameSeoSync({
      client: this.heyClient, path: { name: project }, body: request,
    }))
  }

  async listSeoRuns(project: string, query?: { profileId?: string }): Promise<SeoRunList> {
    return this.invoke<SeoRunList>(() => getApiV1ProjectsByNameSeoRuns({
      client: this.heyClient, path: { name: project }, query,
    }))
  }

  async getSeoRun(project: string, id: string): Promise<SeoRunDetail> {
    return this.invoke<SeoRunDetail>(() => getApiV1ProjectsByNameSeoRunsById({
      client: this.heyClient, path: { name: project, id },
    }))
  }

  async cancelSeoRun(project: string, id: string): Promise<SeoRun> {
    return this.invoke<SeoRun>(() => postApiV1ProjectsByNameSeoRunsByIdCancel({
      client: this.heyClient, path: { name: project, id },
    }))
  }

  async getSeoOverview(project: string, query?: SeoEvidenceQuery): Promise<SeoOverview> {
    return this.invoke<SeoOverview>(() => getApiV1ProjectsByNameSeoOverview({
      client: this.heyClient, path: { name: project }, query,
    }))
  }

  async getSeoTrends(project: string, query: SeoTrendsQuery): Promise<SeoTrends> {
    return this.invoke<SeoTrends>(() => getApiV1ProjectsByNameSeoTrends({
      client: this.heyClient, path: { name: project }, query,
    }))
  }

  async getSeoKeywordMetrics(project: string, query?: SeoEvidenceQuery): Promise<SeoKeywordMetricsList> {
    return this.invoke<SeoKeywordMetricsList>(() => getApiV1ProjectsByNameSeoKeywordMetrics({
      client: this.heyClient, path: { name: project }, query,
    }))
  }

  async getSeoDomainIntelligence(project: string, query?: SeoEvidenceQuery): Promise<SeoDomainIntelligenceList> {
    return this.invoke<SeoDomainIntelligenceList>(() => getApiV1ProjectsByNameSeoDomainIntelligence({
      client: this.heyClient, path: { name: project }, query,
    }))
  }

  async getSeoRankedKeywords(project: string, query?: SeoRankedKeywordQuery): Promise<SeoRankedKeywordList> {
    return this.invoke<SeoRankedKeywordList>(() => getApiV1ProjectsByNameSeoRankedKeywords({
      client: this.heyClient, path: { name: project }, query,
    }))
  }

  async getSeoCompetitors(project: string, query?: SeoCompetitorQuery): Promise<SeoCompetitorList> {
    return this.invoke<SeoCompetitorList>(() => getApiV1ProjectsByNameSeoCompetitors({
      client: this.heyClient, path: { name: project }, query,
    }))
  }

  async getSeoKeywordGaps(project: string, query?: SeoKeywordGapQuery): Promise<SeoKeywordGapList> {
    return this.invoke<SeoKeywordGapList>(() => getApiV1ProjectsByNameSeoKeywordGaps({
      client: this.heyClient, path: { name: project }, query,
    }))
  }

  async getSeoMarketRankings(project: string, query?: SeoMarketRankingQuery): Promise<SeoMarketRankingList> {
    return this.invoke<SeoMarketRankingList>(() => getApiV1ProjectsByNameSeoMarketRankings({
      client: this.heyClient, path: { name: project }, query,
    }))
  }

  async getSeoMarketRankingSummary(project: string, query?: SeoMarketRankingSummaryQuery): Promise<SeoMarketRankingSummary> {
    return this.invoke<SeoMarketRankingSummary>(() => getApiV1ProjectsByNameSeoMarketRankingsSummary({
      client: this.heyClient, path: { name: project }, query,
    }))
  }

  async getResearchRun(project: string, runId: string): Promise<ResearchRunDetailDto> {
    return this.invoke<ResearchRunDetailDto>(() =>
      getApiV1ProjectsByNameResearchRunsByRunId({
        client: this.heyClient,
        path: { name: project, runId },
      }),
    )
  }

  async getVisibilityReport(project: string, request: VisibilityReportRequest): Promise<VisibilityReportResponse> {
    return this.invoke<VisibilityReportResponse>(() => getApiV1ProjectsByNameVisibilityReport({
      client: this.heyClient, path: { name: project }, query: request,
    }))
  }

  async getQueryTrackingWorkspace(project: string): Promise<QueryTrackingWorkspaceResponse> {
    return this.invoke<QueryTrackingWorkspaceResponse>(() => getApiV1ProjectsByNameQueryTracking({
      client: this.heyClient, path: { name: project },
    }))
  }

  async previewQueryTracking(project: string, request: QueryTrackingPreviewRequest): Promise<QueryTrackingPreviewResponse> {
    return this.invoke<QueryTrackingPreviewResponse>(() => postApiV1ProjectsByNameQueryTrackingPreview({
      client: this.heyClient, path: { name: project }, body: request,
    }))
  }

  async commitQueryTracking(project: string, request: QueryTrackingCommitRequest): Promise<QueryTrackingCommitResponse> {
    return this.invoke<QueryTrackingCommitResponse>(() => postApiV1ProjectsByNameQueryTrackingCommit({
      client: this.heyClient, path: { name: project }, body: request,
    }))
  }

  async getDiscoveryHarvest(
    project: string,
    sessionId: string,
    opts?: { minProbeHits?: number; anchor?: boolean },
  ): Promise<DiscoveryHarvestDto> {
    return this.invoke<DiscoveryHarvestDto>(() =>
      getApiV1ProjectsByNameDiscoverSessionsByIdHarvest({
        client: this.heyClient,
        path: { name: project, id: sessionId },
        query: {
          minProbeHits: opts?.minProbeHits !== undefined ? String(opts.minProbeHits) : undefined,
          // The server treats anchor=false as "disable"; omit otherwise.
          anchor: opts?.anchor === false ? 'false' : undefined,
        } as never,
      }),
    )
  }

  async previewDiscoveryPromote(project: string, sessionId: string): Promise<DiscoveryPromotePreview> {
    return this.invoke<DiscoveryPromotePreview>(() =>
      getApiV1ProjectsByNameDiscoverSessionsByIdPromote({
        client: this.heyClient,
        path: { name: project, id: sessionId },
      }),
    )
  }

  async promoteDiscovery(
    project: string,
    sessionId: string,
    body?: DiscoveryPromoteRequest,
  ): Promise<DiscoveryPromoteResult> {
    return this.invoke<DiscoveryPromoteResult>(() =>
      postApiV1ProjectsByNameDiscoverSessionsByIdPromote({
        client: this.heyClient,
        path: { name: project, id: sessionId },
        body: body ?? {},
      }),
    )
  }

  // ── Agent Readiness (site-audit) ────────────────────────────────────────

  async getTechnicalAeoScore(project: string, opts?: { runId?: string }): Promise<SiteAuditScoreDto> {
    return this.invoke<SiteAuditScoreDto>(() =>
      getApiV1ProjectsByNameAgentReadiness({ client: this.heyClient, path: { name: project }, query: { runId: opts?.runId } }),
    )
  }

  async getTechnicalAeoPages(
    project: string,
    opts?: { runId?: string; status?: 'success' | 'error'; sort?: string; limit?: number; offset?: number },
  ): Promise<SiteAuditPagesResponseDto> {
    return this.invoke<SiteAuditPagesResponseDto>(() =>
      getApiV1ProjectsByNameAgentReadinessPages({
        client: this.heyClient,
        path: { name: project },
        query: {
          runId: opts?.runId,
          status: opts?.status,
          sort: opts?.sort,
          limit: opts?.limit !== undefined ? String(opts.limit) : undefined,
          offset: opts?.offset !== undefined ? String(opts.offset) : undefined,
        } as never,
      }),
    )
  }

  /** One dashboard trend card: figures, their readings over the window, and each change. */
  async getTrends(project: string, opts: { surface: TrendSurface; window?: MetricsWindow; startDate?: string; endDate?: string }): Promise<TrendsResponse> {
    return this.invoke<TrendsResponse>(() =>
      getApiV1ProjectsByNameTrends({
        client: this.heyClient,
        path: { name: project },
        query: {
          surface: opts.surface,
          ...(opts.window ? { window: opts.window } : {}),
          ...(opts.startDate ? { startDate: opts.startDate } : {}),
          ...(opts.endDate ? { endDate: opts.endDate } : {}),
        },
      }),
    )
  }

  async getTechnicalAeoTrend(project: string, opts?: { limit?: number }): Promise<SiteAuditTrendResponseDto> {
    return this.invoke<SiteAuditTrendResponseDto>(() =>
      getApiV1ProjectsByNameAgentReadinessTrend({
        client: this.heyClient,
        path: { name: project },
        query: { limit: opts?.limit !== undefined ? String(opts.limit) : undefined } as never,
      }),
    )
  }

  /** Exact durable counters and lifecycle state for one non-probe site-audit run. */
  async listAgentReadinessRuns(project: string, limit?: number): Promise<SiteHealthScansResponseDto> {
    return this.invoke<SiteHealthScansResponseDto>(() => getApiV1ProjectsByNameAgentReadinessRuns({
      client: this.heyClient, path: { name: project }, query: { limit },
    }))
  }

  async getTechnicalAeoProgress(project: string, runId: string): Promise<SiteAuditRunProgressDto> {
    return this.invoke<SiteAuditRunProgressDto>(() =>
      getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgress({
        client: this.heyClient,
        path: { name: project, runId },
      }),
    )
  }

  /** Persisted full-crawl metadata. This never synthesizes a graph from legacy audit rows. */
  async getTechnicalAeoCrawl(project: string, opts?: { runId?: string; date?: string }): Promise<SiteCrawlSummaryDto> {
    return this.invoke<SiteCrawlSummaryDto>(() =>
      getApiV1ProjectsByNameAgentReadinessCrawl({
        client: this.heyClient,
        path: { name: project },
        query: { runId: opts?.runId, date: opts?.date },
      }),
    )
  }

  /** Stored findings across audited pages, including score-independent duplicate groups. */
  async getSiteAuditIssues(
    project: string,
    opts?: { runId?: string; cursor?: string; limit?: number; site?: string },
  ): Promise<SiteAuditIssuesResponseDto> {
    return this.invoke<SiteAuditIssuesResponseDto>(() =>
      getApiV1ProjectsByNameAgentReadinessIssues({
        client: this.heyClient,
        path: { name: project },
        query: { runId: opts?.runId, cursor: opts?.cursor, limit: opts?.limit, site: opts?.site },
      }),
    )
  }

  /** Page evidence for one stored audit issue; continuation stays pinned to its crawl. */
  async getSiteAuditIssuePages(
    project: string,
    issueId: string,
    opts?: { runId?: string; cursor?: string; limit?: number; site?: string },
  ): Promise<SiteAuditIssuePagesResponseDto> {
    return this.invoke<SiteAuditIssuePagesResponseDto>(() =>
      getApiV1ProjectsByNameAgentReadinessIssuesByIssueIdPages({
        client: this.heyClient,
        path: { name: project, issueId },
        query: { runId: opts?.runId, cursor: opts?.cursor, limit: opts?.limit, site: opts?.site },
      }),
    )
  }

  /** Bounded semantic Agent Readiness neighborhood; this never returns visualization layout. */
  async getSiteHealthGraph(
    project: string,
    { runId, linkKind, maxNodes = 25, maxEdges = 50 }: CrawlGraphSelection,
  ): Promise<SiteCrawlGraphResponseDto> {
    return this.invoke<SiteCrawlGraphResponseDto>(() =>
      getApiV1ProjectsByNameAgentReadinessGraph({ client: this.heyClient, path: { name: project }, query: { runId, linkKind, maxNodes, maxEdges } }))
  }

  async getSiteHealthSubgraph(
    project: string,
    opts?: { runId?: string; nodeKey?: string; url?: string; hops?: number; maxNodes?: number; maxEdges?: number },
  ): Promise<SiteHealthSubgraphResponseDto> {
    return this.invoke<SiteHealthSubgraphResponseDto>(() =>
      getApiV1ProjectsByNameAgentReadinessSubgraph({
        client: this.heyClient,
        path: { name: project },
        query: {
          runId: opts?.runId,
          nodeKey: opts?.nodeKey,
          url: opts?.url,
          hops: opts?.hops,
          maxNodes: opts?.maxNodes,
          maxEdges: opts?.maxEdges,
        },
      }),
    )
  }

  /** Directed shortest path over persisted, followable internal links. */
  async getSiteHealthPath(
    project: string,
    opts: { runId?: string; fromNodeKey?: string; fromUrl?: string; toNodeKey?: string; toUrl?: string; maxDepth?: number },
  ): Promise<SiteHealthPathResponseDto> {
    return this.invoke<SiteHealthPathResponseDto>(() =>
      getApiV1ProjectsByNameAgentReadinessPath({
        client: this.heyClient,
        path: { name: project },
        query: {
          runId: opts.runId,
          fromNodeKey: opts.fromNodeKey,
          fromUrl: opts.fromUrl,
          toNodeKey: opts.toNodeKey,
          toUrl: opts.toUrl,
          maxDepth: opts.maxDepth,
        },
      }),
    )
  }

  /** Cursor-paged canonical page/link changes between immutable complete crawls. */
  async getSiteHealthChanges(
    project: string,
    opts?: { fromRunId?: string; toRunId?: string; scope?: 'all' | 'pages' | 'links'; change?: 'all' | 'added' | 'removed' | 'changed'; cursor?: string; limit?: number },
  ): Promise<SiteHealthChangesResponseDto> {
    return this.invoke<SiteHealthChangesResponseDto>(() =>
      getApiV1ProjectsByNameAgentReadinessChanges({
        client: this.heyClient,
        path: { name: project },
        query: {
          fromRunId: opts?.fromRunId,
          toRunId: opts?.toRunId,
          scope: opts?.scope,
          change: opts?.change,
          cursor: opts?.cursor,
          limit: opts?.limit,
        },
      }),
    )
  }

  /** Bounded, cursor-paged crawl nodes. */
  async getTechnicalAeoCrawlPages(
    project: string,
    opts?: {
      runId?: string
      date?: string
      nodeKey?: string
      healthState?: string
      inventoryEligible?: boolean
      fetchState?: string
      indexabilityState?: string
      auditState?: string
      urlVersions?: 'include' | 'exclude' | 'only'
      sort?: 'url' | 'path' | 'score-asc' | 'score-desc'
      cursor?: string
      limit?: number
      site?: string
    },
  ): Promise<SiteCrawlPagesResponseDto> {
    return this.invoke<SiteCrawlPagesResponseDto>(() =>
      getApiV1ProjectsByNameAgentReadinessCrawlPages({
        client: this.heyClient,
        path: { name: project },
        query: {
          runId: opts?.runId,
          date: opts?.date,
          nodeKey: opts?.nodeKey,
          healthState: opts?.healthState,
          inventoryEligible: opts?.inventoryEligible,
          fetchState: opts?.fetchState,
          indexabilityState: opts?.indexabilityState,
          auditState: opts?.auditState,
          urlVersions: opts?.urlVersions,
          sort: opts?.sort,
          cursor: opts?.cursor,
          limit: opts?.limit !== undefined ? String(opts.limit) : undefined,
          site: opts?.site,
        } as never,
      }),
    )
  }

  /** Exact page-scoped audit evidence tied to a persisted crawl node. */
  async getTechnicalAeoPageAudit(
    project: string,
    opts: { runId?: string; nodeKey?: string; url?: string },
  ): Promise<SiteCrawlPageAuditDto> {
    return this.invoke<SiteCrawlPageAuditDto>(() =>
      getApiV1ProjectsByNameAgentReadinessCrawlPagesAudit({
        client: this.heyClient,
        path: { name: project },
        query: {
          runId: opts.runId,
          nodeKey: opts.nodeKey,
          url: opts.url,
        },
      }),
    )
  }

  /** One bounded path level from a persisted crawl. */
  async getTechnicalAeoStructure(
    project: string,
    opts?: { runId?: string; parentPath?: string; cursor?: string; limit?: number; site?: string },
  ): Promise<SiteCrawlStructureResponseDto> {
    return this.invoke<SiteCrawlStructureResponseDto>(() =>
      getApiV1ProjectsByNameAgentReadinessStructure({
        client: this.heyClient,
        path: { name: project },
        query: {
          runId: opts?.runId,
          parentPath: opts?.parentPath,
          cursor: opts?.cursor,
          limit: opts?.limit !== undefined ? String(opts.limit) : undefined,
          site: opts?.site,
        } as never,
      }),
    )
  }

  /** Bounded, cursor-paged internal crawl edges. */
  async getTechnicalAeoInternalLinks(
    project: string,
    opts?: {
      runId?: string
      sourceUrl?: string
      targetUrl?: string
      followable?: boolean
      linkKind?: SiteHealthLinkKind
      cursor?: string
      limit?: number
    },
  ): Promise<SiteCrawlInternalLinksResponseDto> {
    return this.invoke<SiteCrawlInternalLinksResponseDto>(() =>
      getApiV1ProjectsByNameAgentReadinessInternalLinks({
        client: this.heyClient,
        path: { name: project },
        query: {
          runId: opts?.runId,
          sourceUrl: opts?.sourceUrl,
          targetUrl: opts?.targetUrl,
          followable: opts?.followable,
          linkKind: opts?.linkKind,
          cursor: opts?.cursor,
          limit: opts?.limit !== undefined ? String(opts.limit) : undefined,
        } as never,
      }),
    )
  }

  /** Bounded inbound/outbound internal edges for one crawl node. */
  async getTechnicalAeoInternalLinkNeighbors(
    project: string,
    opts: { runId?: string; nodeKey?: string; url?: string; linkKind?: SiteHealthLinkKind; limit?: number },
  ): Promise<SiteCrawlNeighborsResponseDto> {
    return this.invoke<SiteCrawlNeighborsResponseDto>(() =>
      getApiV1ProjectsByNameAgentReadinessInternalLinksNeighbors({
        client: this.heyClient,
        path: { name: project },
        query: {
          runId: opts.runId,
          nodeKey: opts.nodeKey,
          url: opts.url,
          linkKind: opts.linkKind,
          limit: opts.limit !== undefined ? String(opts.limit) : undefined,
        } as never,
      }),
    )
  }

  /** Dead-link state/findings; `disabled` means the crawl did not opt in. */
  async getTechnicalAeoDeadLinks(
    project: string,
    opts?: { runId?: string; cursor?: string; limit?: number },
  ): Promise<SiteCrawlDeadLinksResponseDto> {
    return this.invoke<SiteCrawlDeadLinksResponseDto>(() =>
      getApiV1ProjectsByNameAgentReadinessDeadLinks({
        client: this.heyClient,
        path: { name: project },
        query: {
          runId: opts?.runId,
          cursor: opts?.cursor,
          limit: opts?.limit !== undefined ? String(opts.limit) : undefined,
        } as never,
      }),
    )
  }

  async triggerSiteAudit(
    project: string,
    body?: Partial<SiteAuditRunRequest>,
  ): Promise<SiteAuditRunResponseDto> {
    if (body?.expectedMainDomain !== undefined) await this.requireReviewField('expectedMainDomain')
    return this.invoke<SiteAuditRunResponseDto>(() =>
      postApiV1ProjectsByNameAgentReadinessRuns({
        client: this.heyClient,
        path: { name: project },
        body: (body ?? {}) as never,
      }),
    )
  }

  // ── Webflow ────────────────────────────────────────────────────────────

  async connectWebflow(project: string, body: WebflowConnectRequest): Promise<WebflowStatusDto> {
    return this.invoke<WebflowStatusDto>(() =>
      postApiV1ProjectsByNameWebflowConnect({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async getWebflowStatus(project: string): Promise<WebflowStatusDto> {
    return this.invoke<WebflowStatusDto>(() =>
      getApiV1ProjectsByNameWebflowStatus({ client: this.heyClient, path: { name: project } }),
    )
  }

  async previewWebflowOnboarding(project: string, options: WebflowOnboardOptions): Promise<WebflowOnboardDto> {
    return this.invoke<WebflowOnboardDto>(() =>
      getApiV1ProjectsByNameWebflowOnboard({
        client: this.heyClient, path: { name: project },
        query: { ...options, map: options.map?.map(({ field, slug }) => `${field}=${slug}`) },
      }),
    )
  }

  async applyWebflowOnboarding(project: string, options: WebflowOnboardOptions): Promise<WebflowOnboardDto> {
    return this.invoke<WebflowOnboardDto>(() =>
      postApiV1ProjectsByNameWebflowOnboard({
        client: this.heyClient, path: { name: project }, body: { ...options, apply: true },
      }),
    )
  }

  async publishWebflowItem(project: string, itemId: string, body: WebflowPublishItemRequest): Promise<WebflowPublishItemDto> {
    return this.invoke<WebflowPublishItemDto>(() =>
      postApiV1ProjectsByNameWebflowItemsByItemIdPublish({ client: this.heyClient, path: { name: project, itemId }, body }),
    )
  }

  async unpublishWebflowItem(project: string, itemId: string, body: WebflowUnpublishItemRequest): Promise<WebflowUnpublishItemDto> {
    return this.invoke<WebflowUnpublishItemDto>(() =>
      postApiV1ProjectsByNameWebflowItemsByItemIdUnpublish({ client: this.heyClient, path: { name: project, itemId }, body }),
    )
  }

  async disconnectWebflow(project: string): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameWebflowDisconnect({ client: this.heyClient, path: { name: project } }),
    )
  }

  async listWebflowPages(project: string, query: WebflowPagesQuery): Promise<WebflowPagesDto> {
    return this.invoke<WebflowPagesDto>(() =>
      getApiV1ProjectsByNameWebflowPages({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async getWebflowPage(project: string, pageId: string, query: WebflowPageDetailQuery): Promise<WebflowPageDetailDto> {
    return this.invoke<WebflowPageDetailDto>(() =>
      getApiV1ProjectsByNameWebflowPagesByPageId({ client: this.heyClient, path: { name: project, pageId }, query }),
    )
  }

  async listWebflowCollections(project: string, query: WebflowCollectionsQuery): Promise<WebflowCollectionsDto> {
    return this.invoke<WebflowCollectionsDto>(() =>
      getApiV1ProjectsByNameWebflowCollections({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async listWebflowItems(project: string, query: WebflowItemsQuery): Promise<WebflowItemsDto> {
    return this.invoke<WebflowItemsDto>(() =>
      getApiV1ProjectsByNameWebflowItems({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async getWebflowItem(project: string, itemId: string, query: WebflowItemDetailQuery): Promise<WebflowItemDetailDto> {
    return this.invoke<WebflowItemDetailDto>(() =>
      getApiV1ProjectsByNameWebflowItemsByItemId({ client: this.heyClient, path: { name: project, itemId }, query }),
    )
  }

  async createWebflowDraft(project: string, body: WebflowCreateDraft): Promise<WebflowDraftReceipt> {
    return this.invoke<WebflowDraftReceipt>(() =>
      postApiV1ProjectsByNameWebflowItems({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async updateWebflowDraft(project: string, itemId: string, body: WebflowUpdateDraft): Promise<WebflowDraftReceipt> {
    return this.invoke<WebflowDraftReceipt>(() =>
      patchApiV1ProjectsByNameWebflowItemsByItemId({ client: this.heyClient, path: { name: project, itemId }, body }),
    )
  }

  async checkWebflowSchema(project: string, itemId: string, query: WebflowSchemaCheckQuery): Promise<WebflowSchemaCheckDto> {
    return this.invoke<WebflowSchemaCheckDto>(() =>
      getApiV1ProjectsByNameWebflowItemsByItemIdSchemaCheck({ client: this.heyClient, path: { name: project, itemId }, query }),
    )
  }

  async previewWebflowDraft(project: string, itemId: string, query: WebflowDraftPreviewQuery): Promise<WebflowDraftPreview> {
    return this.invoke<WebflowDraftPreview>(() =>
      getApiV1ProjectsByNameWebflowItemsByItemIdPreview({ client: this.heyClient, path: { name: project, itemId }, query }),
    )
  }

  async listWebflowAssets(project: string, query: WebflowAssetsQuery): Promise<WebflowAssetsDto> {
    return this.invoke<WebflowAssetsDto>(() =>
      getApiV1ProjectsByNameWebflowAssets({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async getWebflowInventory(project: string, query: WebflowInventoryQuery): Promise<WebflowInventoryDto> {
    return this.invoke<WebflowInventoryDto>(() =>
      getApiV1ProjectsByNameWebflowInventory({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async getWebflowSeoPage(project: string, query: WebflowSeoPageQuery): Promise<WebflowSeoPageDto> {
    return this.invoke<WebflowSeoPageDto>(() =>
      getApiV1ProjectsByNameWebflowSeoPage({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async syncWebflow(project: string, body: WebflowSyncRequest): Promise<WebflowSyncDto> {
    return this.invoke<WebflowSyncDto>(() =>
      postApiV1ProjectsByNameWebflowSync({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async getWebflowSeoContext(project: string, query: WebflowSeoContextQuery): Promise<WebflowSeoContextDto> {
    return this.invoke<WebflowSeoContextDto>(() =>
      getApiV1ProjectsByNameWebflowSeoContext({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async getWebflowChanges(project: string, query: WebflowChangesQuery): Promise<WebflowChangesDto> {
    return this.invoke<WebflowChangesDto>(() =>
      getApiV1ProjectsByNameWebflowChanges({ client: this.heyClient, path: { name: project }, query }),
    )
  }

  async previewWebflowPageMeta(project: string, body: WebflowMetaRequest): Promise<WebflowMetaDto> {
    return this.invoke<WebflowMetaDto>(() =>
      postApiV1ProjectsByNameWebflowPageMetaPreview({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async setWebflowPageMeta(project: string, body: WebflowMetaRequest): Promise<WebflowMetaDto> {
    return this.invoke<WebflowMetaDto>(() =>
      postApiV1ProjectsByNameWebflowPageMeta({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  async uploadWebflowAsset(project: string, body: WebflowUploadAssetRequest): Promise<WebflowUploadedAsset> {
    return this.invoke<WebflowUploadedAsset>(() =>
      postApiV1ProjectsByNameWebflowAssetsUpload({ client: this.heyClient, path: { name: project }, body }),
    )
  }

  // ── WordPress ──────────────────────────────────────────────────────────

  async wordpressConnect(
    project: string,
    body: {
      url: string
      stagingUrl?: string
      username: string
      appPassword: string
      defaultEnv?: WordpressEnv
    },
  ): Promise<WordpressStatusDto> {
    return this.invoke<WordpressStatusDto>(() =>
      postApiV1ProjectsByNameWordpressConnect({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async wordpressDisconnect(project: string): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameWordpressDisconnect({ client: this.heyClient, path: { name: project } }),
    )
  }

  async wordpressStatus(project: string): Promise<WordpressStatusDto> {
    return this.invoke<WordpressStatusDto>(() =>
      getApiV1ProjectsByNameWordpressStatus({ client: this.heyClient, path: { name: project } }),
    )
  }

  async wordpressPages(
    project: string,
    env?: WordpressEnv,
  ): Promise<WordpressPageListDto> {
    return this.invoke<WordpressPageListDto>(() =>
      getApiV1ProjectsByNameWordpressPages({
        client: this.heyClient,
        path: { name: project },
        query: { env },
      }),
    )
  }

  async wordpressPage(project: string, slug: string, env?: WordpressEnv): Promise<WordpressPageDetailDto> {
    return this.invoke<WordpressPageDetailDto>(() =>
      getApiV1ProjectsByNameWordpressPage({
        client: this.heyClient,
        path: { name: project },
        query: { slug, env },
      }),
    )
  }

  async wordpressListPosts(
    project: string,
    query: WordpressListPostsInput & { env?: WordpressEnv } = {},
  ): Promise<WordpressPostListDto> {
    return this.invoke<WordpressPostListDto>(() =>
      getApiV1ProjectsByNameWordpressPosts({
        client: this.heyClient,
        path: { name: project },
        query,
      }),
    )
  }

  async wordpressGetPost(project: string, id: number, env?: WordpressEnv): Promise<WordpressPostDetailDto> {
    return this.invoke<WordpressPostDetailDto>(() =>
      getApiV1ProjectsByNameWordpressPostsById({
        client: this.heyClient,
        path: { name: project, id },
        query: { env },
      }),
    )
  }

  async wordpressCreatePost(
    project: string,
    body: WordpressCreatePostInput & { env?: WordpressEnv },
  ): Promise<WordpressPostCreateDto> {
    return this.invoke<WordpressPostCreateDto>(() =>
      postApiV1ProjectsByNameWordpressPosts({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async wordpressUpdatePost(
    project: string,
    id: number,
    body: WordpressUpdatePostInput & { env?: WordpressEnv },
  ): Promise<WordpressPostDetailDto> {
    return this.invoke<WordpressPostDetailDto>(() =>
      patchApiV1ProjectsByNameWordpressPostsById({
        client: this.heyClient,
        path: { name: project, id },
        body,
      }),
    )
  }

  async wordpressUploadMedia(
    project: string,
    body: {
      filename: string
      mimeType: WordpressMediaMimeType
      dataBase64: string
      title?: string
      altText?: string
      env?: WordpressEnv
    },
  ): Promise<WordpressMediaDto> {
    return this.invoke<WordpressMediaDto>(() =>
      postApiV1ProjectsByNameWordpressMedia({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async wordpressCreatePage(
    project: string,
    body: { title: string; slug: string; content: string; status?: string; featuredMedia?: number; env?: WordpressEnv },
  ): Promise<WordpressPageDetailDto> {
    return this.invoke<WordpressPageDetailDto>(() =>
      postApiV1ProjectsByNameWordpressPages({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async wordpressUpdatePage(
    project: string,
    body: {
      currentSlug: string
      title?: string
      slug?: string
      content?: string
      status?: string
      featuredMedia?: number
      env?: WordpressEnv
    },
  ): Promise<WordpressPageDetailDto> {
    return this.invoke<WordpressPageDetailDto>(() =>
      putApiV1ProjectsByNameWordpressPage({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async wordpressSetMeta(
    project: string,
    body: { slug: string; title?: string; description?: string; noindex?: boolean; env?: WordpressEnv },
  ): Promise<WordpressPageDetailDto> {
    return this.invoke<WordpressPageDetailDto>(() =>
      postApiV1ProjectsByNameWordpressPageMeta({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async wordpressBulkSetMeta(
    project: string,
    body: {
      entries: Array<{ slug: string; title?: string; description?: string; noindex?: boolean }>
      env?: WordpressEnv
    },
  ): Promise<WordpressBulkMetaResultDto> {
    return this.invoke<WordpressBulkMetaResultDto>(() =>
      postApiV1ProjectsByNameWordpressPagesMetaBulk({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async wordpressSchema(
    project: string,
    slug: string,
    env?: WordpressEnv,
  ): Promise<WordpressPageSchemaDto> {
    return this.invoke<WordpressPageSchemaDto>(() =>
      getApiV1ProjectsByNameWordpressSchema({
        client: this.heyClient,
        path: { name: project },
        query: { slug, env },
      }),
    )
  }

  async wordpressSetSchema(
    project: string,
    body: { slug: string; type?: string; json: string; env?: WordpressEnv },
  ): Promise<WordpressManualAssistDto> {
    return this.invoke<WordpressManualAssistDto>(() =>
      postApiV1ProjectsByNameWordpressSchemaManual({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async wordpressSchemaDeploy(
    project: string,
    body: { profile: unknown; env?: WordpressEnv },
  ): Promise<WordpressSchemaDeployResultDto> {
    return this.invoke<WordpressSchemaDeployResultDto>(() =>
      postApiV1ProjectsByNameWordpressSchemaDeploy({
        client: this.heyClient,
        path: { name: project },
        body: body as never,
      }),
    )
  }

  async wordpressSchemaStatus(project: string, env?: WordpressEnv): Promise<WordpressSchemaStatusResultDto> {
    return this.invoke<WordpressSchemaStatusResultDto>(() =>
      getApiV1ProjectsByNameWordpressSchemaStatus({
        client: this.heyClient,
        path: { name: project },
        query: { env },
      }),
    )
  }

  async wordpressOnboard(
    project: string,
    body: {
      url: string
      username: string
      appPassword: string
      stagingUrl?: string
      defaultEnv?: WordpressEnv
      profile?: unknown
      skipSchema?: boolean
      skipSubmit?: boolean
    },
  ): Promise<WordpressOnboardResultDto> {
    return this.invoke<WordpressOnboardResultDto>(() =>
      postApiV1ProjectsByNameWordpressOnboard({
        client: this.heyClient,
        path: { name: project },
        body: body as never,
      }),
    )
  }

  async wordpressLlmsTxt(project: string, env?: WordpressEnv): Promise<WordpressLlmsTxtDto> {
    return this.invoke<WordpressLlmsTxtDto>(() =>
      getApiV1ProjectsByNameWordpressLlmsTxt({
        client: this.heyClient,
        path: { name: project },
        query: { env },
      }),
    )
  }

  async wordpressSetLlmsTxt(
    project: string,
    body: { content: string; env?: WordpressEnv },
  ): Promise<WordpressManualAssistDto> {
    return this.invoke<WordpressManualAssistDto>(() =>
      postApiV1ProjectsByNameWordpressLlmsTxtManual({
        client: this.heyClient,
        path: { name: project },
        body,
      }),
    )
  }

  async wordpressAudit(project: string, env?: WordpressEnv): Promise<WordpressAuditDto> {
    return this.invoke<WordpressAuditDto>(() =>
      getApiV1ProjectsByNameWordpressAudit({
        client: this.heyClient,
        path: { name: project },
        query: { env },
      }),
    )
  }

  async wordpressDiff(project: string, slug: string): Promise<WordpressDiffDto> {
    return this.invoke<WordpressDiffDto>(() =>
      getApiV1ProjectsByNameWordpressDiff({
        client: this.heyClient,
        path: { name: project },
        query: { slug },
      }),
    )
  }

  async wordpressStagingStatus(project: string): Promise<WordpressStagingStatusDto> {
    return this.invoke<WordpressStagingStatusDto>(() =>
      getApiV1ProjectsByNameWordpressStagingStatus({ client: this.heyClient, path: { name: project } }),
    )
  }

  async wordpressStagingPush(project: string): Promise<WordpressManualAssistDto> {
    return this.invoke<WordpressManualAssistDto>(() =>
      postApiV1ProjectsByNameWordpressStagingPush({ client: this.heyClient, path: { name: project } }),
    )
  }

  // ── Intelligence ────────────────────────────────────────────────────────

  async getInsights(project: string, opts?: { dismissed?: boolean; runId?: string; type?: string; severity?: string; limit?: number }): Promise<InsightDto[]> {
    return this.invoke<InsightDto[]>(() =>
      getApiV1ProjectsByNameInsights({
        client: this.heyClient,
        path: { name: project },
        query: {
          dismissed: opts?.dismissed ? 'true' : undefined,
          runId: opts?.runId,
          type: opts?.type,
          severity: opts?.severity,
          limit: opts?.limit !== undefined ? String(opts.limit) : undefined,
        } as never,
      }),
    )
  }

  async getInsight(project: string, id: string): Promise<InsightDto> {
    return this.invoke<InsightDto>(() =>
      getApiV1ProjectsByNameInsightsById({ client: this.heyClient, path: { name: project, id } }),
    )
  }

  async dismissInsight(project: string, id: string): Promise<{ ok: boolean }> {
    return this.invoke<{ ok: boolean }>(() =>
      postApiV1ProjectsByNameInsightsByIdDismiss({ client: this.heyClient, path: { name: project, id } }),
    )
  }

  // ── Content / health / search / doctor / citation visibility ──

  async getContentTargets(
    project: string,
    opts?: { limit?: number; includeInProgress?: boolean; winnabilityClass?: WinnabilityClass; ownable?: boolean },
  ): Promise<ContentTargetsResponseDto> {
    return this.invoke<ContentTargetsResponseDto>(() =>
      getApiV1ProjectsByNameContentTargets({
        client: this.heyClient,
        path: { name: project },
        query: {
          limit: opts?.limit,
          'include-in-progress': opts?.includeInProgress ? 'true' : undefined,
          'winnability-class': opts?.winnabilityClass,
          ownable: opts?.ownable ? 'true' : undefined,
        } as never,
      }),
    )
  }

  async getContentSources(project: string): Promise<ContentSourcesResponseDto> {
    return this.invoke<ContentSourcesResponseDto>(() =>
      getApiV1ProjectsByNameContentSources({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getContentGaps(project: string): Promise<ContentGapsResponseDto> {
    return this.invoke<ContentGapsResponseDto>(() =>
      getApiV1ProjectsByNameContentGaps({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getContentDismissals(project: string): Promise<ContentTargetDismissalsResponseDto> {
    return this.invoke<ContentTargetDismissalsResponseDto>(() =>
      getApiV1ProjectsByNameContentDismissals({ client: this.heyClient, path: { name: project } }),
    )
  }

  async dismissContentTarget(project: string, request: ContentTargetDismissRequest): Promise<ContentTargetDismissalDto> {
    return this.invoke<ContentTargetDismissalDto>(() =>
      postApiV1ProjectsByNameContentDismissals({ client: this.heyClient, path: { name: project }, body: request }),
    )
  }

  async restoreContentTarget(project: string, targetRef: string): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameContentDismissalsByTargetRef({ client: this.heyClient, path: { name: project, targetRef } }),
    )
  }

  async getDomainClassifications(project: string): Promise<DomainClassificationsResponseDto> {
    return this.invoke<DomainClassificationsResponseDto>(() =>
      getApiV1ProjectsByNameContentDomainClassifications({ client: this.heyClient, path: { name: project } }),
    )
  }

  async analyzeContent(project: string, targetRef: string, body: RecommendationExplainRequest): Promise<RecommendationExplanationDto> {
    return this.invoke<RecommendationExplanationDto>(() =>
      postApiV1ProjectsByNameContentRecommendationsByTargetRefAnalyze({ client: this.heyClient, path: { name: project, targetRef }, body }),
    )
  }

  async getContentAnalysis(project: string, targetRef: string): Promise<RecommendationExplanationDto> {
    return this.invoke<RecommendationExplanationDto>(() =>
      getApiV1ProjectsByNameContentRecommendationsByTargetRefAnalysis({
        client: this.heyClient, path: { name: project, targetRef },
      }),
    )
  }

  async getContentBrief(project: string, targetRef: string): Promise<RecommendationBriefDto> {
    return this.invoke<RecommendationBriefDto>(() =>
      getApiV1ProjectsByNameContentRecommendationsByTargetRefBrief({
        client: this.heyClient,
        path: { name: project, targetRef },
      }),
    )
  }

  async synthesizeContentBrief(
    project: string,
    targetRef: string,
    opts?: { provider?: string; model?: string; forceRefresh?: boolean },
  ): Promise<RecommendationBriefDto> {
    return this.invoke<RecommendationBriefDto>(() =>
      postApiV1ProjectsByNameContentRecommendationsByTargetRefBrief({
        client: this.heyClient,
        path: { name: project, targetRef },
        body: { provider: opts?.provider, model: opts?.model, forceRefresh: opts?.forceRefresh },
      }),
    )
  }

  async getHealth(project: string): Promise<HealthSnapshotDto> {
    return this.invoke<HealthSnapshotDto>(() =>
      getApiV1ProjectsByNameHealthLatest({ client: this.heyClient, path: { name: project } }),
    )
  }

  async runDoctor(opts: { project?: string; checkIds?: string[]; reportMonth?: string } = {}): Promise<DoctorReportDto> {
    const checkQuery = {
      ...(opts.checkIds?.length ? { check: opts.checkIds.join(',') } : {}),
      ...(opts.reportMonth ? { reportMonth: opts.reportMonth } : {}),
    }
    if (opts.project) {
      return this.invoke<DoctorReportDto>(() =>
        getApiV1ProjectsByNameDoctor({
          client: this.heyClient,
          path: { name: opts.project! },
          query: checkQuery,
        }),
      )
    }
    return this.invoke<DoctorReportDto>(() =>
      getApiV1Doctor({ client: this.heyClient, query: checkQuery }),
    )
  }

  async getHealthHistory(project: string, limit?: number): Promise<HealthSnapshotDto[]> {
    return this.invoke<HealthSnapshotDto[]>(() =>
      getApiV1ProjectsByNameHealthHistory({
        client: this.heyClient,
        path: { name: project },
        query: { limit: limit !== undefined ? String(limit) : undefined } as never,
      }),
    )
  }

  async getCitationVisibility(project: string): Promise<CitationVisibilityResponse> {
    return this.invoke<CitationVisibilityResponse>(() =>
      getApiV1ProjectsByNameCitationsVisibility({ client: this.heyClient, path: { name: project } }),
    )
  }

  async getCitationUrls(
    project: string,
    query: {
      window?: string; domain?: string; category?: string; provider?: string; queryClass?: string; query?: string
      newInLatest?: boolean; sort?: string; limit?: number; cursor?: string
    } = {},
  ): Promise<CitationUrlsResponse> {
    return this.invoke<CitationUrlsResponse>(() =>
      getApiV1ProjectsByNameCitationsUrls({
        client: this.heyClient,
        path: { name: project },
        query: {
          window: query.window,
          domain: query.domain,
          category: query.category,
          provider: query.provider,
          queryClass: query.queryClass,
          query: query.query,
          newInLatest: query.newInLatest === undefined ? undefined : String(query.newInLatest),
          sort: query.sort,
          limit: query.limit === undefined ? undefined : String(query.limit),
          cursor: query.cursor,
        } as never,
      }),
    )
  }

  async getCitedSocial(
    project: string,
    query: {
      window?: string; platform?: string; owner?: string; competitor?: string; provider?: string; queryClass?: string
      query?: string; newInLatest?: boolean; sort?: string; limit?: number; cursor?: string
    } = {},
  ): Promise<CitedSocialResponse> {
    return this.invoke<CitedSocialResponse>(() =>
      getApiV1ProjectsByNameCitationsSocial({
        client: this.heyClient,
        path: { name: project },
        query: {
          window: query.window,
          platform: query.platform,
          owner: query.owner,
          competitor: query.competitor,
          provider: query.provider,
          queryClass: query.queryClass,
          query: query.query,
          newInLatest: query.newInLatest === undefined ? undefined : String(query.newInLatest),
          sort: query.sort,
          limit: query.limit === undefined ? undefined : String(query.limit),
          cursor: query.cursor,
        } as never,
      }),
    )
  }

  async lookupCitedSocial(project: string, request: CitedSocialLookupRequest = {}): Promise<CitedSocialLookupResponse> {
    return this.invoke<CitedSocialLookupResponse>(() =>
      postApiV1ProjectsByNameCitationsSocialLookup({ client: this.heyClient, path: { name: project }, body: request }),
    )
  }

  async listSourceOwners(project: string): Promise<SourceOwnersResponse> {
    return this.invoke<SourceOwnersResponse>(() =>
      getApiV1ProjectsByNameSourceOwners({ client: this.heyClient, path: { name: project } }),
    )
  }

  async setSourceOwner(project: string, request: SourceOwnerSetRequest): Promise<SourceOwnerDto> {
    return this.invoke<SourceOwnerDto>(() =>
      postApiV1ProjectsByNameSourceOwners({ client: this.heyClient, path: { name: project }, body: request }),
    )
  }

  async removeSourceOwner(project: string, pattern: string): Promise<void> {
    await this.invoke<unknown>(() =>
      deleteApiV1ProjectsByNameSourceOwners({ client: this.heyClient, path: { name: project }, query: { pattern } }),
    )
  }

  async getVisibilityStats(
    project: string,
    opts: {
      since?: string
      until?: string
      lastRuns?: number
      groupBy?: 'provider' | 'topic'
      month?: string
      shareOfVoice?: boolean
      queryClass?: 'branded' | 'non-brand'
      /** A topic id or name, or "Unassigned": narrows every figure to its current queries. */
      topic?: string
    } = {},
  ): Promise<VisibilityStatsDto> {
    return this.invoke<VisibilityStatsDto>(() =>
      getApiV1ProjectsByNameVisibilityStats({
        client: this.heyClient,
        path: { name: project },
        query: {
          since: opts.since,
          until: opts.until,
          lastRuns: opts.lastRuns,
          groupBy: opts.groupBy,
          month: opts.month,
          shareOfVoice: opts.shareOfVoice ? '1' : undefined,
          queryClass: opts.queryClass,
          topic: opts.topic,
        } as never,
      }),
    )
  }

  async getVisibilityCompare(project: string, from: string, to: string, selection: VisibilityCompareSelection = {}): Promise<VisibilityCompareDto> {
    return this.invoke<VisibilityCompareDto>(() =>
      getApiV1ProjectsByNameVisibilityCompare({
        client: this.heyClient,
        path: { name: project },
        query: { ...selection, from, to },
      }),
    )
  }

  // ── Backlinks — workspace-level ────────────────────────────────────────

  async backlinksStatus(): Promise<BacklinksInstallStatusDto> {
    return this.invoke<BacklinksInstallStatusDto>(() => getApiV1BacklinksStatus({ client: this.heyClient }))
  }

  async backlinksInstall(): Promise<BacklinksInstallResultDto> {
    return this.invoke<BacklinksInstallResultDto>(() => postApiV1BacklinksInstall({ client: this.heyClient }))
  }

  async backlinksTriggerSync(release?: string): Promise<CcReleaseSyncDto> {
    return this.invoke<CcReleaseSyncDto>(() =>
      postApiV1BacklinksSyncs({ client: this.heyClient, body: release ? { release } : undefined }),
    )
  }

  async backlinksLatestRelease(): Promise<CcAvailableRelease | null> {
    return this.invoke<CcAvailableRelease | null>(() => getApiV1BacklinksLatestRelease({ client: this.heyClient }))
  }

  async backlinksLatestSync(): Promise<CcReleaseSyncDto | null> {
    return this.invoke<CcReleaseSyncDto | null>(() => getApiV1BacklinksSyncsLatest({ client: this.heyClient }))
  }

  async backlinksListSyncs(): Promise<CcReleaseSyncDto[]> {
    return this.invoke<CcReleaseSyncDto[]>(() => getApiV1BacklinksSyncs({ client: this.heyClient }))
  }

  async backlinksCachedReleases(): Promise<CcCachedRelease[]> {
    return this.invoke<CcCachedRelease[]>(() => getApiV1BacklinksReleases({ client: this.heyClient }))
  }

  async backlinksPruneCache(release: string): Promise<{ ok: boolean }> {
    return this.invoke<{ ok: boolean }>(() =>
      deleteApiV1BacklinksCacheByRelease({ client: this.heyClient, path: { release } }),
    )
  }

  // ── Backlinks — project-scoped ─────────────────────────────────────────

  async backlinksExtract(project: string, release?: string): Promise<RunDto> {
    return this.invoke<RunDto>(() =>
      postApiV1ProjectsByNameBacklinksExtract({
        client: this.heyClient,
        path: { name: project },
        body: release ? { release } : {},
      }),
    )
  }

  async backlinksSources(
    project: string,
    opts: { excludeCrawlers?: boolean } = {},
  ): Promise<BacklinkSourcesResponseDto> {
    return this.invoke<BacklinkSourcesResponseDto>(() =>
      getApiV1ProjectsByNameBacklinksSources({
        client: this.heyClient,
        path: { name: project },
        query: { excludeCrawlers: opts.excludeCrawlers ? '1' : undefined },
      }),
    )
  }

  async backlinksSummary(
    project: string,
    opts: { release?: string; excludeCrawlers?: boolean; source?: BacklinkSource } = {},
  ): Promise<BacklinkSummaryDto | null> {
    return this.invoke<BacklinkSummaryDto | null>(() =>
      getApiV1ProjectsByNameBacklinksSummary({
        client: this.heyClient,
        path: { name: project },
        query: {
          release: opts.release,
          excludeCrawlers: opts.excludeCrawlers ? '1' : undefined,
          source: opts.source,
        },
      }),
    )
  }

  async backlinksDomains(
    project: string,
    opts: { limit?: number; offset?: number; release?: string; excludeCrawlers?: boolean; source?: BacklinkSource; q?: string; change?: 'all' | 'new' | 'gone' } = {},
  ): Promise<BacklinkListResponse> {
    return this.invoke<BacklinkListResponse>(() =>
      getApiV1ProjectsByNameBacklinksDomains({
        client: this.heyClient,
        path: { name: project },
        query: {
          limit: opts.limit?.toString(),
          offset: opts.offset?.toString(),
          release: opts.release,
          excludeCrawlers: opts.excludeCrawlers ? '1' : undefined,
          source: opts.source,
          q: opts.q,
          change: opts.change,
        },
      }),
    )
  }

  async backlinksHistory(project: string, opts: { source?: BacklinkSource } = {}): Promise<BacklinkHistoryEntry[]> {
    return this.invoke<BacklinkHistoryEntry[]>(() =>
      getApiV1ProjectsByNameBacklinksHistory({
        client: this.heyClient,
        path: { name: project },
        query: { source: opts.source } as never,
      }),
    )
  }
}
