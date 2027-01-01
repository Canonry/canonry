import { mcpProfileRoutes } from './mcp-profile.js'
export { registerAgentConversationRoutes } from './agent-conversations.js'
export { blockedAddressReason, stripIpv6Brackets } from './egress-policy.js'
export { addLikelyFakeAgentHits, clearLikelyFakeAgentHits, type LikelyFakeAgentBucket } from './likely-fake-agent-rollup.js'
export { writeTrafficEventBatch, writeUnrecognizedAgentBuckets } from './traffic-event-ingest.js'
export { cloudflareWorkerVersionFor } from './cloudflare-worker-version.js'
export { correctBackgroundCallJourneys, mergeSplitJourneyVisitors, type BackgroundCallJourneyCorrection, type SplitVisitorMerge } from './journey-corrections.js'
export { recountAiReferralArrivalsFromJourneys, repairAiReferralArrivalsOnStartup, AI_REFERRAL_JOURNEY_RECOUNT_VERSION, type AiReferralSourceRecount } from './ai-referral-recount.js'
import type { FastifyInstance, FastifyError } from 'fastify'
import rateLimit from '@fastify/rate-limit'
import type { DatabaseClient } from '@canonry/canonry-db'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { sentimentRoutes, type SentimentRoutesOptions } from './sentiment.js'
export { ANSWERABILITY_NEXT_STEPS, ANSWERABILITY_SIGNAL_CATALOG, ANSWERABILITY_ADVANCED_AI_READS, readAnswerability } from './answerability.js'
export { SentimentService } from './sentiment-service.js'
export type { SentimentServiceOptions, SentimentInstallState } from './sentiment-service.js'
export { selectSentimentSources } from './sentiment-source.js'
export { sentimentClassifierInput, sentimentHash } from './sentiment-input.js'
export {
  refreshSnapshotMentionIdentity,
  snapshotsWithSentimentResults,
  writeRescoredSnapshots,
  type RescoredSnapshot,
  type SnapshotMentionIdentityRefresh,
} from './sentiment-mention-identity.js'
import { AppError, routeFamiliesOf, runtimeStateMissing, describeError, operationAccess, OperationAccesses, OPERATION_ACCESS_HEADER, STORED_ONLY_HEADER, matchOperationTemplate, storedOnlyRefused } from '@canonry/canonry-contracts'
import { errorResponseFor } from './error-response.js'
import { authPlugin } from './auth.js'
import { registerRequestContext, type RequestContextOptions } from './request-context.js'
import { createOutcomeEmitter, type OutcomeTelemetryEvent, type OutcomeTelemetryInput } from './outcome-telemetry.js'
import { createCredentialChecker, type CredentialChecker } from './user-session.js'
import { resolveOAuthAccessToken } from './oauth.js'
import { projectRoutes } from './projects.js'
import type { SearchSiteLookup } from './search-site-change.js'
import type { ProjectRoutesOptions } from './projects.js'
import { queryRoutes } from './queries.js'
import { queryTopicRoutes } from './query-topics.js'
import type { QueryRoutesOptions } from './queries.js'
import { competitorRoutes, type CompetitorRoutesOptions } from './competitors.js'
import type { AppliedCompetitorAutoAliases, CompetitorAnswerAnchorReader } from './competitor-auto-aliases.js'
import { competitorLandscapeRoutes } from './competitor-landscape.js'
import { answerMentionRoutes } from './answer-mentions.js'
import { competitorSuggestionRoutes } from './competitor-suggestions.js'
import { competitorChangePreviewRoutes } from './competitor-change-preview.js'
import { runRoutes } from './runs.js'
import type { RunRoutesOptions } from './runs.js'
import { projectSetupRoutes } from './project-setup.js'
import type { ProjectSetupRoutesOptions } from './project-setup.js'
import { measurementPlanRoutes } from './measurement-plan.js'
import type { MeasurementPlanRoutesOptions } from './measurement-plan.js'
import { measurementServiceRoutes } from './measurement-service.js'
import type { MeasurementServiceRoutesOptions } from './measurement-service.js'
import { measurementDraftRoutes } from './measurement-draft.js'
import type { MeasurementDraftRoutesOptions } from './measurement-draft.js'
import { measurementDiscoveryV2Routes } from './measurement-discovery-v2.js'
import { measurementOverviewRoutes, type MeasurementOverviewCache } from './measurement-overview.js'
import { measurementPropertyEvidenceRoutes } from './measurement-property-evidence.js'
import { measurementPortfolioReadRoutes } from './measurement-portfolio-reads.js'
import { measurementQuestionReadRoutes } from './measurement-question-reads.js'
import { visibilityReportRoutes } from './visibility-report.js'
import { queryTrackingRoutes } from './query-tracking.js'
import { applyRoutes } from './apply.js'
import type { ApplyRoutesOptions } from './apply.js'
import { historyRoutes } from './history.js'
import { projectNotesRoutes } from './project-notes.js'
import { analyticsRoutes } from './analytics.js'
import { intelligenceRoutes } from './intelligence.js'
import { trafficAnalyticsRoutes } from './traffic-analytics.js'
import { trafficPagesRoutes } from './traffic-pages.js'
import { trafficSamplesRoutes } from './traffic-samples.js'
import { trafficUnrecognizedAgentsRoutes } from './traffic-unrecognized-agents.js'
import { journeyRoutes } from './journeys.js'
import { agentJourneyRoutes } from './agent-journeys.js'
import { referralAssessmentRoutes } from './referral-assessment.js'
import { organicEvidenceRoutes } from './organic-evidence.js'
import { citationRoutes } from './citations.js'
import { citationUrlRoutes } from './citation-urls.js'
import { citationSocialRoutes, type CitationSocialRoutesOptions } from './citation-social.js'
import { visibilityStatsRoutes } from './visibility-stats.js'
import { resultsExportRoutes } from './results-export.js'
import { compositeRoutes } from './composites.js'
import { contentRoutes } from './content.js'
import { openApiRoutes } from './openapi.js'
import type { OpenApiInfo } from './openapi.js'
import { settingsRoutes } from './settings.js'
import type { SettingsRoutesOptions, ProviderSummaryEntry, ProviderAdapterInfo } from './settings.js'
import { keysRoutes } from './keys.js'
import { userRoutes } from './users.js'
import { userSessionRoutes } from './user-session.js'
import { userInvitationRoutes } from './user-invitations.js'
import { chatGptRoutes } from './chatgpt-routes.js'
import type { ChatGptAccounts } from './chatgpt-accounts.js'
import type { UserSessionCookieOptions } from './user-session.js'
import { snapshotRoutes } from './snapshot.js'
import type { SnapshotRoutesOptions } from './snapshot.js'
import { telemetryRoutes } from './telemetry.js'
import { feedbackRoutes } from './feedback.js'
import { operationalLogsRoutes } from './operational-logs.js'
import type { TelemetryRoutesOptions } from './telemetry.js'
import type { FeedbackRoutesOptions } from './feedback.js'
import { scheduleRoutes } from './schedules.js'
import type { ScheduleRoutesOptions } from './schedules.js'
import { notificationRoutes, type NotificationRoutesOptions } from './notifications.js'
import { createPendingGoogleOAuthFlows, googleRoutes } from './google.js'
import type { GoogleRoutesOptions } from './google.js'
import { googleMarketingRoutes } from './google-marketing.js'
import type { GoogleMarketingRoutesOptions } from './google-marketing.js'
import { adsRoutes } from './ads.js'
import type { AdsRoutesOptions } from './ads.js'
import { bingRoutes } from './bing.js'
import { sitemapRoutes, type SitemapRoutesOptions } from './sitemaps.js'
import type { BingRoutesOptions } from './bing.js'
import { indexNowRoutes } from './indexnow.js'
import type { IndexNowRoutesOptions } from './indexnow.js'
import { cdpRoutes } from './cdp.js'
import type { CDPRoutesOptions } from './cdp.js'
import { ga4Routes } from './ga.js'
import type { GA4RoutesOptions, Ga4CredentialStore } from './ga.js'
import { gaMeasurementAnalysisRoutes } from './ga-measurement-analysis.js'
import { gaAcquisitionRoutes } from './ga-acquisition.js'
import { gaSearchLandingPagesRoutes } from './ga-search-landing-pages.js'
import { socialStatsRoutes } from './social-stats.js'
import type { SocialStatsCredentialStore, SocialStatsRoutesOptions } from './social-stats.js'
import { webAnalyticsRoutes } from './web-analytics.js'
import type { WebAnalyticsCredentialStore, WebAnalyticsRoutesOptions } from './web-analytics.js'
import type { GaSearchLandingRoutesOptions } from './ga-search-landing-pages.js'
import { wordpressRoutes } from './wordpress.js'
import type { WordpressRoutesOptions } from './wordpress.js'
import { webflowRoutes, type WebflowConnectionStore } from './webflow.js'
import { webflowDraftRoutes } from './webflow-draft-routes.js'
import { webflowSnapshotRoutes } from './webflow-snapshot-routes.js'
import { webflowReleaseRoutes } from './webflow-release-routes.js'
import { webflowReadRoutes } from './webflow-read-routes.js'
export type { WebflowConnectionStore } from './webflow.js'
import { backlinksRoutes } from './backlinks.js'
import type { BacklinksRoutesOptions } from './backlinks.js'
import {
  trafficRoutes,
  defaultResolveAccessToken,
  hasCloudRunCredentialForSource,
  hashCloudflareBearerToken,
} from './traffic.js'
import type { TrafficRoutesOptions, CloudRunCredentialStore } from './traffic.js'
import {
  listWordpressTrafficEvents,
  WordpressTrafficApiError,
} from '@canonry/canonry-integration-wordpress-traffic'
import { createGuardedFetch } from './guarded-fetch.js'
import {
  listVercelTrafficEvents,
  VercelLogsApiError,
} from '@canonry/canonry-integration-vercel'
import { doctorRoutes, type DoctorRoutesOptions } from './doctor.js'
import { statusRoutes, type StatusRoutesOptions } from './status.js'
import { answerabilityRoutes } from './answerability.js'
import { discoveryRoutes } from './discovery/index.js'
import type { DiscoveryRoutesOptions } from './discovery/index.js'
import { technicalAeoRoutes } from './technical-aeo.js'
export { visibleCrawlFilters } from './technical-aeo.js'
export { webflowCrawlOrder } from './webflow-seo-crawl.js'
import { trendsRoutes } from './trends.js'
import type { TechnicalAeoRoutesOptions } from './technical-aeo.js'
import { researchRoutes } from './research.js'
import { seoRoutes, type SeoRoutesOptions } from './seo.js'
import type { ResearchRoutesOptions } from './research.js'
import { CheckStatuses, TrafficSourceTypes } from '@canonry/canonry-contracts'
import type { ScheduledSyncClaim } from './helpers.js'
import type { AgentPluginState, BundledSkillSnapshot } from '@canonry/canonry-contracts'
import type { CheckOutput, DoctorUpdateStatus, TrafficSourceProbe, TrafficSourceValidator } from './doctor/types.js'

declare module 'fastify' {
  interface FastifyInstance {
    db: DatabaseClient
    /** Report an outcome (`integration.connection`, `feature.completed`) to the host; a no-op without `onOutcome`. */
    emitOutcome: (event: OutcomeTelemetryInput) => void
  }
}

export { registerOAuthRoutes, registerOAuthAdminRoutes, resolveOAuthAccessToken } from './oauth.js'
export { hashApiKey, MCP_DELEGATED_KEY_MAX_AGE_MS } from './auth.js'
export { syncRunClaimKey, syncRunTrigger } from './helpers.js'
export type { ScheduledSyncClaim } from './helpers.js'
export type { SocialStatsCredentialStore, SocialStatsStoredConnection } from './social-stats.js'
export type { WebAnalyticsCredentialStore, WebAnalyticsRoutesOptions, WebAnalyticsStoredConnection } from './web-analytics.js'
export {
  mergeGscQueryTotalsWithFallback,
  readGscQueryDailyRows,
  readLatestGscDataDate,
} from './gsc-totals.js'
export type { OAuthRoutesOptions } from './oauth.js'
export type { CredentialChecker } from './user-session.js'
export type { ApiRequestCompletedInfo, RequestContextOptions } from './request-context.js'
export type { OutcomeAttribution, OutcomeTelemetryEvent, OutcomeTelemetryInput } from './outcome-telemetry.js'
export type { FeedbackRequestContext, FeedbackRoutesOptions } from './feedback.js'
export type { ProviderTestRun } from './settings.js'
export { credentialFailure } from './feature-outcome.js'
export { claimSearchSite } from './search-site-change.js'
export { SITE_REACHABILITY_CHECK_ID, SITE_REACHABILITY_CHECKS } from './doctor/checks/site-reachability.js'
export { runChecks } from './doctor/runner.js'
export type { BingProject } from './bing.js'
export type { IndexNowKeyRecord, IndexNowKeyStore } from './indexnow.js'
export { scheduledHealthCheckIds } from './doctor/registry.js'
export * from './notifications/alert.js'
export * from './notifications/destinations.js'
export { resolveVercelSyncDeadlineMs, resolveCloudflareQueueSyncDeadlineMs, VERCEL_MAX_SYNC_WINDOW_MS, DEFAULT_VERCEL_SYNC_DEADLINE_MS, DEFAULT_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS, TRAFFIC_SOURCE_MAX_CATCHUP_MS } from './traffic-limits.js'
export interface ApiRoutesOptions {
  db: DatabaseClient
  /** Replaces the network for the cited-source lookup (YouTube oEmbed). Injected in tests. */
  citedSourceLookup?: CitationSocialRoutesOptions['citedSourceLookup']
  /** Host-reported MCP prerequisites; never starts a connection or provider probe. */
  getMcpHealth?: StatusRoutesOptions['getMcpHealth']
  /** Consumes a host-owned scheduler claim at a sync run insert. */
  claimScheduledSync?: ScheduledSyncClaim
  canContinueScheduledSync?: WebAnalyticsRoutesOptions['canContinueScheduledSync']
  /** Host-approved direct bearer IDs, never inferred from customer roles or scopes. */
  operatorApiKeyIds?: readonly string[]
  /**
   * Absolute URL of the MCP resource, e.g. https://host/api/v1/mcp. Enables
   * OAuth bearer acceptance and is the audience every token is checked against,
   * so a token minted for another resource cannot be replayed here. Undefined
   * leaves OAuth off entirely.
   */
  oauthResourceUrl?: string
  /**
   * Shared credential checker. When the host also mounts the OAuth consent
   * page it MUST pass the same instance both places, or each sign-in door gets
   * its own full brute-force budget.
   */
  credentials?: CredentialChecker
  openApiInfo?: OpenApiInfo
  /** Skip auth for testing */
  skipAuth?: boolean
  /** Optional cookie-backed browser session support */
  sessionCookieName?: string
  resolveSessionApiKeyId?: (sessionId: string) => string | null | Promise<string | null>
  /**
   * Cookie attributes for named-account sign-in sessions. Point `path` at the
   * install's base path when it is mounted under a sub-path. Leave `secure`
   * unset unless you KNOW the install is https-only: unset means it is decided
   * per request from how that request arrived, which is the only thing that
   * gets a TLS-terminating proxy right.
   */
  userSessionCookie?: UserSessionCookieOptions
  /**
   * Sign in with ChatGPT. Absent: the routes answer that it is off, and the
   * sign-in screen offers only name and password.
   */
  chatgptAccounts?: ChatGptAccounts
  /** Where the dashboard is served (e.g. `/` or `/canonry/`); the ChatGPT callback returns there. */
  dashboardPath?: string
  /** The install's own Aero model, preferred on a ChatGPT plan that lists it. */
  chatgptPreferredModel?: () => string | null
  /**
   * True when this host has declared which proxy hops to believe (its Fastify
   * instance was built with `trustProxy`). Everything that budgets per caller
   * needs this: without it a forwarded header is just a string the caller
   * chose, and treating it as evidence of a proxy lets an attacker opt out of
   * its own rate limit. Defaults to false — say so explicitly when you mean it.
   */
  trustProxyConfigured?: boolean
  /** Effective project-tab allowlist when the host runs the API in embed mode. */
  embedProjectTabs?: readonly string[]

  /** Callback when a run is created (wire up job runner) */
  onRunCreated?: (runId: string, projectId: string, providers?: string[], location?: import('@canonry/canonry-contracts').LocationContext | null) => void
  /** Callback after a run is durably cancelled; local hosts use this to abort active work. */
  onRunCancelled?: RunRoutesOptions['onRunCancelled']
  /** Fired after a run fill is admitted. See `RunRoutesOptions.onRunFillCreated`. */
  onRunFillCreated?: RunRoutesOptions['onRunFillCreated']
  getProviderDailyLimits?: RunRoutesOptions['getProviderDailyLimits']
  /** Returns providers currently registered and runnable by the host worker. */
  getRunnableProviderNames?: () => readonly string[]
  /**
   * Provider → the model this instance currently has it pointed at. A run
   * freezes the model that will actually answer, so an inherited default that
   * moves shows up as a new measurement series instead of silent drift.
   */
  getEffectiveProviderModels?: () => Readonly<Record<string, string>>
  /** Providers the host can dispatch to a batch API. See `RunRoutesOptions.getBatchEligibleProviderNames`. */
  getBatchEligibleProviderNames?: RunRoutesOptions['getBatchEligibleProviderNames']
  /** Optional deterministic sitemap-fetch seam for Target discovery tests/hosts. */
  fetchMeasurementSitemap?: MeasurementServiceRoutesOptions['fetchSitemap']
  /** Bounded read-through cache for a server instance's measurement overview aggregates. */
  measurementOverviewCache?: MeasurementOverviewCache
  /** Provider configuration summary for settings endpoint */
  providerSummary?: ProviderSummaryEntry[]
  /** Resolves agent LLM provider key status for the `config.agent-providers` doctor check. See `DoctorContext.getAgentProviderSummary`. */
  getAgentProviderSummary?: () => import('@canonry/canonry-contracts').AgentProviderOption[]
  /** The `agent.provider` pin for the same check. See `DoctorContext.getAgentPin`. */
  getAgentPin?: DoctorRoutesOptions['getAgentPin']
  /** Offline, secret-free Google Ads/GTM metadata for project Doctor checks. */
  getGoogleMarketingDoctorInput?: DoctorRoutesOptions['getGoogleMarketingDoctorInput']
  probeApiHost?: DoctorRoutesOptions['probeApiHost']
  /** Adapter metadata for provider validation */
  providerAdapters?: ProviderAdapterInfo[]
  getProviderModels?: SettingsRoutesOptions['getProviderModels']
  getCachedProviderModels?: ResearchRoutesOptions['getCachedProviderModels']
  /** Callback when a provider config is updated via API */
  onProviderUpdate?: SettingsRoutesOptions['onProviderUpdate']
  getProviderConnections?: SettingsRoutesOptions['getProviderConnections']
  onProviderSettingsUpdate?: SettingsRoutesOptions['onProviderSettingsUpdate']
  onProviderDisconnect?: SettingsRoutesOptions['onProviderDisconnect']
  getSeoSettings?: SettingsRoutesOptions['getSeoSettings']
  onSeoSettingsUpdate?: SettingsRoutesOptions['onSeoSettingsUpdate']
  /** Reload the execution host's provider configuration without restarting it. */
  onProviderReload?: SettingsRoutesOptions['onProviderReload']
  /** Run a saved provider connection's healthcheck now (a live provider call). Absent: tests answer NOT_IMPLEMENTED. */
  onProviderTest?: SettingsRoutesOptions['onProviderTest']
  providerTestTimeoutMs?: SettingsRoutesOptions['providerTestTimeoutMs']
  /** Google OAuth configuration summary + update callback */
  googleSettingsSummary?: SettingsRoutesOptions['google']
  onGoogleSettingsUpdate?: SettingsRoutesOptions['onGoogleUpdate']
  /** Callback when a schedule is created/updated/deleted. `kind` scopes which run-kind schedule changed. */
  onScheduleUpdated?: (action: 'upsert' | 'delete', projectId: string, kind: import('@canonry/canonry-contracts').SchedulableRunKind) => void
  /** Callback when a project is deleted */
  onProjectDeleted?: (projectId: string) => void
  /** Pre-delete durable cleanup. May throw to abort the database delete. */
  onProjectDeleting?: ProjectRoutesOptions['onProjectDeleting']
  /** Stops a run's provider batches before its project is deleted. See `ProjectRoutesOptions.cancelRunProviderBatches`. */
  cancelRunProviderBatches?: ProjectRoutesOptions['cancelRunProviderBatches']
  /** Callback when a project is created or updated */
  onProjectUpserted?: (projectId: string, projectName: string) => void
  /** Post-commit callback for newly created projects. Errors are logged and isolated by the route. */
  onProjectCreated?: (projectId: string, projectName: string) => void
  /**
   * Callback when a project's normalized alias set changes. Wire this up to
   * trigger a fire-and-forget mention-fields backfill so historical snapshots
   * reflect the new aliases. Skipped when only other fields change.
   */
  onAliasesChanged?: (projectId: string, projectName: string) => void
  /**
   * Callback when a competitor's curated aliases change (alias route, add with
   * aliases, apply, discovery promote, or a project identity change that drops
   * one). Wire it to a competitor-fields-only backfill so the stored
   * per-snapshot competitor columns follow the new names without touching the
   * project's own `answer_mentioned`.
   */
  onCompetitorAliasesChanged?: (projectId: string, projectName: string) => void
  /**
   * Callback asking for an answer-derived competitor alias detection pass
   * off the request path: a competitor was added by any surface (REST,
   * apply, discovery promote), a name was unblocked, or a market pin write
   * changed the pins. The local server queues it, and the project's
   * `competitorAutoAliases` mode decides what the pass does (`apply` stores,
   * `preview` logs only, `off` skips). Without it, detection still runs on
   * `POST /competitor-auto-aliases`, which stores in every mode.
   */
  onCompetitorAutoAliasRescan?: (projectId: string, projectName: string) => void
  /**
   * Reads one stored snapshot's provider citation structure for competitor
   * auto-alias detection (packages/canonry `extractStoredAnswerAnchors`).
   * api-routes has no provider dependency, so the host injects it.
   */
  competitorAnswerAnchors?: CompetitorAnswerAnchorReader
  /**
   * Runs one competitor auto-alias detection pass through the host's
   * per-project queue (`POST /competitor-auto-aliases` awaits it), so an
   * apply-now never races the post-run pass. See `CompetitorRoutesOptions`.
   */
  runCompetitorAutoAliasPass?: (projectId: string) => Promise<AppliedCompetitorAutoAliases | null>
  /** Callback to generate a one-shot AI perception snapshot */
  onSnapshotRequested?: SnapshotRoutesOptions['onSnapshotRequested']
  /** Callback to generate query suggestions using an LLM provider */
  onGenerateQueries?: QueryRoutesOptions['onGenerateQueries']
  /**
   * Optional LLM-backed explainer for content recommendations. When
   * provided, `POST /projects/:name/content/recommendations/:targetRef/analyze`
   * calls it (and caches the response). When omitted, that route returns
   * 503 with `NO_PROVIDER`. Wiring lives in canonry's server.ts where
   * the pi-ai integration + capability-tier model resolution happens —
   * api-routes stays LLM-agnostic.
   */
  explainContentRecommendation?: import('./content.js').ExplainContentRecommendationFn
  /**
   * Optional LLM-backed brief synthesizer for content recommendations. When
   * provided, `POST /projects/:name/content/recommendations/:targetRef/brief`
   * calls it (gated to `ownable` targets, caches the structured result). When
   * omitted, that route returns 503. Same LLM-agnostic wiring story as
   * `explainContentRecommendation`.
   */
  briefContentRecommendation?: import('./content.js').SynthesizeContentBriefFn
  /** Public catalog model check for content outcome telemetry (see ContentRoutesOptions). */
  isPublicTelemetryModel?: import('./content.js').ContentRoutesOptions['isPublicTelemetryModel']
  /** Current brief prompt version — scopes the brief cache lookup (see ContentRoutesOptions). */
  briefPromptVersion?: string
  /** Telemetry status/toggle callbacks */
  getTelemetryStatus?: TelemetryRoutesOptions['getTelemetryStatus']
  sentiment?: SentimentRoutesOptions
  listOperationalLogs?: NonNullable<Parameters<typeof operationalLogsRoutes>[1]>['listOperationalLogs']
  setTelemetryEnabled?: TelemetryRoutesOptions['setTelemetryEnabled']
  /** Privacy-safe dashboard onboarding milestones. */
  recordOnboardingEvent?: TelemetryRoutesOptions['recordOnboardingEvent']
  /** Dashboard usage telemetry (page views, actions, UI errors, web vitals). */
  recordUiEvent?: TelemetryRoutesOptions['recordUiEvent']
  /** Forwards product feedback (CLI, MCP, dashboard) to the canonry.ai collector. */
  submitFeedback?: FeedbackRoutesOptions['submitFeedback']
  /** Per-request usage telemetry hook (route template + usage labels only). The host validates labels and applies rate limits. */
  onRequestCompleted?: RequestContextOptions['onRequestCompleted']
  /** Google auth config and storage */
  getGoogleAuthConfig?: GoogleRoutesOptions['getGoogleAuthConfig']
  googleSignInService?: GoogleRoutesOptions['googleSignInService']
  googleSignInSources?: GoogleRoutesOptions['googleSignInSources']
  /** Resolved Google Places config for the `gbp.places.api-key` doctor check. */
  getPlacesConfig?: () => { apiKey?: string; tier: 'atmosphere' | 'pro' | 'off'; refreshIntervalDays: number }
  googleConnectionStore?: GoogleRoutesOptions['googleConnectionStore']
  /** Secret for signing OAuth state parameters */
  googleStateSecret?: string
  /** Public URL for OAuth redirect URIs (overrides auto-detect from request headers) */
  publicUrl?: string
  onGscSyncRequested?: GoogleRoutesOptions['onGscSyncRequested']
  onInspectSitemapRequested?: GoogleRoutesOptions['onInspectSitemapRequested']
  onGbpSyncRequested?: GoogleRoutesOptions['onGbpSyncRequested']
  /** Private project-scoped Google Ads/GTM OAuth credential storage. */
  googleMarketingCredentialStore?: GoogleMarketingRoutesOptions['googleMarketingCredentialStore']
  /** Provider-agnostic OAuth URL/code-exchange adapter for Google Ads and GTM. */
  googleMarketingOAuth?: GoogleMarketingRoutesOptions['googleMarketingOAuth']
  /** Host-provided OAuth scopes; api-routes deliberately has no provider package dependency. */
  googleMarketingOAuthScopes?: GoogleMarketingRoutesOptions['googleMarketingOAuthScopes']
  /** Bounded read-only Google Ads/GTM discovery adapter. */
  googleMarketingLiveReader?: GoogleMarketingRoutesOptions['googleMarketingLiveReader']
  /** Pure stored-evidence integrity evaluator (keeps api-routes free of runtime cycles). */
  assessConversionTrackingIntegrity?: GoogleMarketingRoutesOptions['assessConversionTrackingIntegrity']
  /** Called after a tracked Google Ads sync run commits. */
  onGoogleAdsSyncRequested?: GoogleMarketingRoutesOptions['onGoogleAdsSyncRequested']
  /** Called after a tracked GTM sync run commits. */
  onGtmSyncRequested?: GoogleMarketingRoutesOptions['onGtmSyncRequested']
  adsCredentialStore?: AdsRoutesOptions['adsCredentialStore']
  verifyAdsAccount?: AdsRoutesOptions['verifyAdsAccount']
  adsReader?: AdsRoutesOptions['adsReader']
  adsLiveDeliveryReader?: AdsRoutesOptions['adsLiveDeliveryReader']
  adsLiveDeliveryMinIntervalMs?: AdsRoutesOptions['adsLiveDeliveryMinIntervalMs']
  adsLiveDeliveryMaxPagesPerReaderCall?: AdsRoutesOptions['adsLiveDeliveryMaxPagesPerReaderCall']
  onAdsSyncRequested?: AdsRoutesOptions['onAdsSyncRequested']
  adsOperator?: AdsRoutesOptions['adsOperator']
  adsReconcileSweepIntervalMs?: AdsRoutesOptions['adsReconcileSweepIntervalMs']
  adsReconcilePendingStaleMs?: AdsRoutesOptions['adsReconcilePendingStaleMs']
  adsReconcileBackoffBaseMs?: AdsRoutesOptions['adsReconcileBackoffBaseMs']
  adsReconcileMaxAttempts?: AdsRoutesOptions['adsReconcileMaxAttempts']
  adsReconcileBatchSize?: AdsRoutesOptions['adsReconcileBatchSize']
  adsReconcileLeaseMs?: AdsRoutesOptions['adsReconcileLeaseMs']
  adsAccountVerificationCacheTtlMs?: AdsRoutesOptions['adsAccountVerificationCacheTtlMs']
  /** Bing Webmaster Tools connection store */
  bingConnectionStore?: BingRoutesOptions['bingConnectionStore']
  /** Lets people sign in to Bing: the instance's Bing app and the address Bing sends them back to */
  bingSignIn?: BingRoutesOptions['bingSignIn']
  /** IndexNow keys, kept in config.yaml by `canonry serve`. */
  indexNowKeyStore?: IndexNowRoutesOptions['indexNowKeyStore']
  /** Bing settings summary for settings endpoint */
  bingSettingsSummary?: SettingsRoutesOptions['bing']
  onBingSettingsUpdate?: SettingsRoutesOptions['onBingUpdate']
  onBingInspectSitemapRequested?: BingRoutesOptions['onInspectSitemapRequested']
  onBingSyncRequested?: BingRoutesOptions['onSyncRequested']
  /** WordPress connection store */
  wordpressConnectionStore?: WordpressRoutesOptions['wordpressConnectionStore']
  webflowConnectionStore?: WebflowConnectionStore
  /** CDP browser provider callbacks */
  getCdpStatus?: CDPRoutesOptions['getCdpStatus']
  onCdpScreenshot?: CDPRoutesOptions['onCdpScreenshot']
  onCdpConfigure?: CDPRoutesOptions['onCdpConfigure']
  /** GA4 credential store — stores service account keys in config, not DB */
  ga4CredentialStore?: Ga4CredentialStore
  /** Web analytics credential store (Amplitude and later providers): secrets in config, not DB */
  webAnalyticsCredentialStore?: WebAnalyticsCredentialStore
  /** Override the web analytics providers or their HTTP (tests) — see `WebAnalyticsRoutesOptions` */
  webAnalyticsProviders?: WebAnalyticsRoutesOptions['webAnalyticsProviders']
  webAnalyticsTransport?: WebAnalyticsRoutesOptions['webAnalyticsTransport']
  /** Accounts whose own social posts are read: secrets in config, not DB */
  socialStatsCredentialStore?: SocialStatsCredentialStore
  /** Override the platforms' HTTP (tests) */
  socialStatsTransport?: SocialStatsRoutesOptions['socialStatsTransport']
  /** Cloud Run credential store — stores SA keys / OAuth tokens in config, not DB */
  cloudRunCredentialStore?: CloudRunCredentialStore
  /** Override Cloud Run pull (tests) — see `TrafficRoutesOptions` */
  pullCloudRunEvents?: TrafficRoutesOptions['pullCloudRunEvents']
  /** Override Cloud Run access-token resolver (tests) — see `TrafficRoutesOptions` */
  resolveCloudRunAccessToken?: TrafficRoutesOptions['resolveCloudRunAccessToken']
  /** WordPress traffic-logger credential store — stores Application Passwords in config, not DB */
  wordpressTrafficCredentialStore?: TrafficRoutesOptions['wordpressTrafficCredentialStore']
  /** Override WordPress traffic pull (tests) — see `TrafficRoutesOptions` */
  pullWordpressTrafficEvents?: TrafficRoutesOptions['pullWordpressTrafficEvents']
  /** WordPress pull page size override (tests/hosts) — see `TrafficRoutesOptions`. */
  defaultWordpressPageSize?: TrafficRoutesOptions['defaultWordpressPageSize']
  /** WordPress pages allowed in one sync invocation (tests/hosts) — see `TrafficRoutesOptions`. */
  defaultWordpressMaxPages?: TrafficRoutesOptions['defaultWordpressMaxPages']
  /** Vercel traffic credential store — stores Vercel API tokens in config, not DB */
  vercelTrafficCredentialStore?: TrafficRoutesOptions['vercelTrafficCredentialStore']
  /** Install secret for AI visitor journey keys. Absent: journeys are not recorded. */
  journeyKeySecret?: TrafficRoutesOptions['journeyKeySecret']
  /** Override Vercel traffic pull (tests) — see `TrafficRoutesOptions` */
  pullVercelTrafficEvents?: TrafficRoutesOptions['pullVercelTrafficEvents']
  /** Wall-clock budget (ms) for a Vercel sync's adaptive drain — see `TrafficRoutesOptions` */
  vercelSyncDeadlineMs?: TrafficRoutesOptions['vercelSyncDeadlineMs']
  trafficBackfillLeaseRenewMs?: TrafficRoutesOptions['trafficBackfillLeaseRenewMs']
  /** Cloudflare Worker traffic credentials — direct-push secrets or Queue API tokens in config, not DB. */
  cloudflareTrafficCredentialStore?: TrafficRoutesOptions['cloudflareTrafficCredentialStore']
  /** Override Cloudflare Queue pull (tests/hosts). */
  pullCloudflareQueueMessages?: TrafficRoutesOptions['pullCloudflareQueueMessages']
  /** Override Cloudflare Queue acknowledgement (tests/hosts). */
  ackCloudflareQueueMessages?: TrafficRoutesOptions['ackCloudflareQueueMessages']
  /** Injectable live Queue retention read for tests; see `TrafficRoutesOptions`. */
  getCloudflareQueueRetentionSeconds?: TrafficRoutesOptions['getCloudflareQueueRetentionSeconds']
  /** Bounded Cloudflare Queue short-poll batches per traffic sync. */
  cloudflareQueueMaxBatches?: TrafficRoutesOptions['cloudflareQueueMaxBatches']
  /** Wall-clock budget for one Cloudflare Queue sync's drain; see `resolveCloudflareQueueSyncDeadlineMs`. */
  cloudflareQueueSyncDeadlineMs?: TrafficRoutesOptions['cloudflareQueueSyncDeadlineMs']
  /** Waits after consecutive empty Cloudflare Queue pulls; see `DEFAULT_CLOUDFLARE_QUEUE_EMPTY_PULL_BACKOFF_MS`. */
  cloudflareQueueEmptyPullBackoffMs?: TrafficRoutesOptions['cloudflareQueueEmptyPullBackoffMs']
  /** Override the canonry ingest URL embedded into generated Worker scripts (tests) */
  cloudflareTrafficIngestUrl?: TrafficRoutesOptions['cloudflareTrafficIngestUrl']
  /** Per-source Cloudflare direct-push request budget per minute (tests/hosts). */
  cloudflareIngestRateLimitMax?: TrafficRoutesOptions['cloudflareIngestRateLimitMax']
  /** Early public Cloudflare ingest request budget per caller IP. */
  cloudflareIngestIpRateLimitMax?: TrafficRoutesOptions['cloudflareIngestIpRateLimitMax']
  /** Raw traffic evidence samples retained per source and observed UTC hour. */
  defaultTrafficSampleLimit?: TrafficRoutesOptions['defaultSampleLimit']
  /** Fired after every traffic sync (success OR failure). Used by canonry to emit `traffic.synced` telemetry. */
  onTrafficSynced?: TrafficRoutesOptions['onTrafficSynced']
  /** Fired after every authenticated traffic push. Used by canonry to emit the sampled `server_traffic` ingest outcome. */
  onTrafficIngested?: TrafficRoutesOptions['onTrafficIngested']
  /** Discovery feature callback — fires after a discovery_sessions row + matching runs row are inserted. */
  onDiscoveryRunRequested?: DiscoveryRoutesOptions['onDiscoveryRunRequested']
  /** Executes an isolated research batch. Never creates a tracked run or query snapshots. */
  onResearchRunRequested?: ResearchRoutesOptions['onResearchRunRequested']
  /** Allow signed-in viewers to run paid research queries. Defaults to false. */
  researchAllowViewers?: boolean
  /** Viewer-created research runs allowed per project and UTC day. Defaults to 20. */
  researchViewerDailyRunLimit?: number
  getSeoRuntime?: SeoRoutesOptions['getSeoRuntime']
  onSeoRunRequested?: SeoRoutesOptions['onSeoRunRequested']
  /** Discovery harvest seam — extracts issued search queries (fan-out) from a stored probe payload, provider-shaped. Wire to the provider adapter's extractor. */
  harvestSearchQueries?: DiscoveryRoutesOptions['harvestSearchQueries']
  /** Discovery harvest embed seam — embeds query strings for the semantic novelty pass. Wire to the Gemini embedder; unset/rejecting degrades novelty to exact-match. */
  embedQueries?: DiscoveryRoutesOptions['embedQueries']
  /** Agent Readiness callback — fires after a `site-audit` run row is created. Wire to `executeSiteAudit`. */
  onSiteAuditRequested?: TechnicalAeoRoutesOptions['onSiteAuditRequested']
  /** Backlinks feature callbacks — see `backlinksRoutes` for details. */
  getBacklinksStatus?: BacklinksRoutesOptions['getBacklinksStatus']
  onInstallBacklinks?: BacklinksRoutesOptions['onInstallBacklinks']
  onReleaseSyncRequested?: BacklinksRoutesOptions['onReleaseSyncRequested']
  onBacklinkExtractRequested?: BacklinksRoutesOptions['onBacklinkExtractRequested']
  onBacklinksPruneCache?: BacklinksRoutesOptions['onBacklinksPruneCache']
  listCachedReleases?: BacklinksRoutesOptions['listCachedReleases']
  discoverLatestRelease?: BacklinksRoutesOptions['discoverLatestRelease']
  /**
   * API route prefix (default: /api/v1).
   * Override when the server is behind a reverse proxy that does NOT strip the
   * base-path prefix before forwarding — e.g. set to '/canonry/api/v1' when
   * Caddy proxies /canonry/* directly to this server without path rewriting.
   */
  routePrefix?: string
  /**
   * Hook for registering additional routes inside the authenticated plugin
   * scope so they share canonry's API-key + session-cookie auth. Used by
   * the local-only Aero agent routes, which are canonry-specific but must
   * not bypass auth. Cloud deployments pass undefined.
   */
  registerAuthenticatedRoutes?: (scope: FastifyInstance) => Promise<void> | void
  /**
   * Allow webhook URLs that resolve to loopback addresses (127.0.0.0/8 and ::1).
   * Defaults to false — loopback is blocked by default so a cloud deployment
   * cannot be coerced into reaching its own host services (metadata proxies,
   * Redis/Vault, sidecar admin endpoints). Local servers can opt in to preserve
   * dev workflows that point webhooks at localhost.
   */
  allowLoopbackWebhooks?: boolean
  /** The running Canonry package version, sent in the webhook User-Agent. Omitted, it sends `Canonry`. */
  appVersion?: string
  /**
   * On-disk paths the daemon depends on at runtime. When wired, a pre-request
   * hook fails non-doctor / non-health requests with HTTP 503
   * `RUNTIME_STATE_MISSING` if either path has been deleted while the daemon
   * is running. Pairs with the `db.file.present` / `config.file.present`
   * doctor checks. Cloud deployments leave this undefined.
   */
  runtimeStatePaths?: { databasePath: string; configPath?: string | null }
  /**
   * Snapshots (version + per-file hashes) of the agent skills bundled into the
   * running build. Wired by `canonry serve` from its bundled assets; powers the
   * `agent.skills.current` doctor check. Cloud deployments leave this undefined
   * and the check `skipped`.
   */
  bundledSkills?: BundledSkillSnapshot[]
  /** Live user-global native Canonry plugin state, when available on a local host. */
  getAgentPluginState?: () => AgentPluginState
  /** Running vs latest published version for the `canonry.version.current` doctor check. */
  getUpdateStatus?: () => DoctorUpdateStatus
  /**
   * Outcome telemetry sink. Route code reports through `app.emitOutcome`; the
   * host validates and sends. Hosts without telemetry (Cloud Run) omit it.
   */
  onOutcome?: (event: OutcomeTelemetryEvent) => void
}

export function canonicalRouteTemplate(route: string, prefix: string): string {
  const trimmedPrefix = prefix.replace(/^\/+|\/+$/g, '')
  const configuredPrefix = trimmedPrefix ? `/${trimmedPrefix}` : '/api/v1'
  const normalizedRoute = route.startsWith('/') ? route : `/${route}`
  const suffix = normalizedRoute === configuredPrefix
    ? ''
    : normalizedRoute.startsWith(`${configuredPrefix}/`)
      ? normalizedRoute.slice(configuredPrefix.length)
      : normalizedRoute === '/api/v1'
        ? ''
        : normalizedRoute.startsWith('/api/v1/')
          ? normalizedRoute.slice('/api/v1'.length)
          : normalizedRoute
  return `/api/v1${suffix}`
}

export async function apiRoutes(app: FastifyInstance, opts: ApiRoutesOptions) {
  // Decorate with db
  app.decorate('db', opts.db)
  // Before any route plugin registers, so every one of them inherits it.
  app.decorate('emitOutcome', createOutcomeEmitter(opts.onOutcome))

  // Global error handler — serializes AppError consistently, prevents stack trace leaks
  app.setErrorHandler((error: FastifyError | AppError, _request, reply) => {
    const response = errorResponseFor(error)
    // Unexpected errors: log full detail, answer a safe message.
    if (response.unexpected) app.log.error(error)
    return reply.status(response.statusCode).send(response.body)
  })

  // Runtime-state guard — fail loud if the DB or config file the daemon
  // depends on was deleted out from under it. SQLite holds the file
  // inode open across `unlink`, so without this hook the daemon would
  // keep serving stale data from an orphaned file and the operator's
  // `rm ~/.canonry/data.db` would silently not take effect. Skips the
  // health and doctor endpoints so operators can still diagnose. Only
  // active when `runtimeStatePaths` is wired — cloud deployments leave
  // this undefined (managed DB, no local config).
  if (opts.runtimeStatePaths) {
    const { databasePath, configPath } = opts.runtimeStatePaths
    // Allow-listed paths bypass the guard so an operator can still
    // diagnose the daemon when the files are gone: `/health` for liveness,
    // `/doctor` (and `/projects/<name>/doctor`) for the actual `db.file.missing`
    // / `config.file.missing` check output. Match `/doctor` either at the
    // end of the URL or immediately followed by `?` so query-stringed
    // doctor calls (`?check=db.*`) still pass.
    const isDiagnosticUrl = (url: string) =>
      url === '/health' || /\/doctor(?:\?|$)/.test(url)
    app.addHook('onRequest', async (request) => {
      if (isDiagnosticUrl(request.url)) return
      const missing: string[] = []
      if (!fs.existsSync(databasePath)) missing.push(`database file \`${databasePath}\``)
      if (configPath && !fs.existsSync(configPath)) missing.push(`config file \`${configPath}\``)
      if (missing.length === 0) return
      throw runtimeStateMissing(
        `Runtime state missing: ${missing.join(' and ')}. Restart \`canonry serve\` so a fresh state is created (the daemon's open file handles still point at the deleted inode, so writes are being lost).`,
        { missing },
      )
    })
  }

  // Register route plugins under the configured prefix (default: /api/v1).
  // When a basePath is set and the reverse proxy does not strip it, pass
  // routePrefix: `${basePath}api/v1` so routes match the full incoming path.
  await app.register(async (api) => {
    // Must be registered before authPlugin so its preHandler sees the
    // authenticated principal while AsyncLocalStorage remains request-local.
    registerRequestContext(api, { onRequestCompleted: opts.onRequestCompleted })
    // Expensive POST-based previews opt in per route. Run after authentication
    // so API keys and named users get independent budgets; unauthenticated test
    // harnesses safely fall back to the caller IP.
    await api.register(rateLimit, {
      global: false,
      hook: 'preHandler',
      keyGenerator: request => request.principal
        ? `${request.principal.kind}:${request.principal.id}`
        : request.ip,
    })

    if (!opts.skipAuth) {
      await authPlugin(api, {
        operatorApiKeyIds: opts.operatorApiKeyIds,
        researchAllowViewers: opts.researchAllowViewers,
        // A bearer that is not an api key is tried as an OAuth access token.
        // Wired unconditionally: the table is empty until an operator registers
        // a client, so an install with no OAuth in use pays one indexed miss.
        resolveOAuthToken: (token) =>
          opts.oauthResourceUrl
            ? resolveOAuthAccessToken(opts.db, token, opts.oauthResourceUrl)
            : null,
        sessionCookieName: opts.sessionCookieName,
        resolveSessionApiKeyId: opts.resolveSessionApiKeyId,
        userSessionCookie: opts.userSessionCookie,
        embedProjectTabs: opts.embedProjectTabs,
      })
    }

    // Make the execution boundary visible to API and CLI callers. Fastify
    // keeps the registered route template, so parameters never enter this
    // classification or the response header.
    api.addHook('onSend', async (request, reply) => {
      const route = request.routeOptions.url
      if (!route) return
      const prefix = opts.routePrefix ?? '/api/v1'
      const routePath = canonicalRouteTemplate(route, prefix)
      const pathTemplate = routePath.replace(/:(\w+)/g, '{$1}').replace(/\*/g, '{wildcard}')
      const operation = matchOperationTemplate(request.method, pathTemplate)
      const separator = operation.indexOf(' ')
      reply.header(OPERATION_ACCESS_HEADER, operationAccess(operation.slice(0, separator), operation.slice(separator + 1)))
    })

    api.addHook('preHandler', async (request) => {
      const header = request.headers[STORED_ONLY_HEADER]
      if (header !== '1' && header !== 'true') return
      const route = request.routeOptions.url ?? request.url
      const prefix = opts.routePrefix ?? '/api/v1'
      const routePath = canonicalRouteTemplate(route, prefix)
      const operation = matchOperationTemplate(request.method, routePath)
      const separator = operation.indexOf(' ')
      const access = operationAccess(operation.slice(0, separator), operation.slice(separator + 1))
      if (access !== OperationAccesses.stored) throw storedOnlyRefused('Stored-only mode refuses this operation', { operation, access })
    })

    // Sign-in surface. Registered inside the authenticated scope so it shares
    // the error handler and prefix. Its handlers resolve their own sessions.
    await api.register(userSessionRoutes, {
      cookie: opts.userSessionCookie,
      trustProxyConfigured: opts.trustProxyConfigured ?? false,
      chatgptSignIn: () => opts.chatgptAccounts?.signInEnabled() ?? false,
      // ONE checker for the whole app. Passed in when the caller supplies it —
      // canonry does, so /auth/login and the OAuth consent page count against
      // the same budgets — and built here otherwise so an embedder that never
      // mounts OAuth still gets the limits.
      credentials: opts.credentials ?? createCredentialChecker({
        db: opts.db,
        trustProxyConfigured: opts.trustProxyConfigured ?? false,
      }),
    })
    await api.register(userRoutes, { chatgptAccounts: opts.chatgptAccounts })
    await api.register(userInvitationRoutes)
    await api.register(chatGptRoutes, {
      accounts: opts.chatgptAccounts,
      cookie: opts.userSessionCookie,
      dashboardPath: opts.dashboardPath,
      routePrefix: opts.routePrefix,
      preferredModel: opts.chatgptPreferredModel,
      trustProxyConfigured: opts.trustProxyConfigured ?? false,
    })

    await api.register(openApiRoutes, { ...opts.openApiInfo, routePrefix: opts.routePrefix })
    // Route families of every adapter this host knows (OpenRouter models,
    // answer-service profiles). Their bare connections never join "all
    // configured", so connecting one never widens an existing project.
    const providerRouteFamilies = routeFamiliesOf(opts.providerAdapters)
    const selectedSearchSite: SearchSiteLookup = (engine, domain) => engine === 'google'
      ? opts.googleConnectionStore?.getConnection(domain, 'gsc')?.propertyId
      : opts.bingConnectionStore?.getConnection(domain)?.siteUrl
    await api.register(projectRoutes, {
      selectedSearchSite,
      onProjectDeleting: opts.onProjectDeleting,
      onProjectDeleted: opts.onProjectDeleted,
      cancelRunProviderBatches: opts.cancelRunProviderBatches,
      onProjectUpserted: opts.onProjectUpserted,
      onProjectCreated: opts.onProjectCreated,
      onAliasesChanged: opts.onAliasesChanged,
      onCompetitorAliasesChanged: opts.onCompetitorAliasesChanged,
      providerAdapters: opts.providerAdapters,
    } satisfies ProjectRoutesOptions)
    await api.register(queryRoutes, {
      onGenerateQueries: opts.onGenerateQueries,
      validProviderNames: opts.providerAdapters?.filter(a => a.mode === 'api').map(a => a.name),
    } satisfies QueryRoutesOptions)
    await api.register(queryTopicRoutes)
    await api.register(competitorRoutes, {
      onCompetitorAliasesChanged: opts.onCompetitorAliasesChanged,
      onCompetitorAutoAliasRescan: opts.onCompetitorAutoAliasRescan,
      competitorAnswerAnchors: opts.competitorAnswerAnchors,
      runCompetitorAutoAliasPass: opts.runCompetitorAutoAliasPass,
    } satisfies CompetitorRoutesOptions)
    await api.register(competitorLandscapeRoutes)
    await api.register(answerMentionRoutes)
    await api.register(competitorSuggestionRoutes)
    await api.register(competitorChangePreviewRoutes)
    await api.register(runRoutes, {
      onRunCreated: opts.onRunCreated,
      onRunCancelled: opts.onRunCancelled,
      onRunFillCreated: opts.onRunFillCreated,
      getProviderDailyLimits: opts.getProviderDailyLimits,
      validProviderNames: opts.providerAdapters?.map(a => a.name),
      getRunnableProviderNames: opts.getRunnableProviderNames,
      getEffectiveProviderModels: opts.getEffectiveProviderModels,
      getBatchEligibleProviderNames: opts.getBatchEligibleProviderNames,
      providerAdapters: opts.providerAdapters,
    } satisfies RunRoutesOptions)
    await api.register(projectSetupRoutes, {
      getRunnableProviderNames: opts.getRunnableProviderNames,
      getEffectiveProviderModels: opts.getEffectiveProviderModels,
      providerAdapters: opts.providerAdapters,
    } satisfies ProjectSetupRoutesOptions)
    await api.register(measurementPlanRoutes, {
      getRunnableProviderNames: opts.getRunnableProviderNames,
      providerRouteFamilies,
      onCompetitorAliasesChanged: opts.onCompetitorAliasesChanged,
      onCompetitorAutoAliasRescan: opts.onCompetitorAutoAliasRescan,
    } satisfies MeasurementPlanRoutesOptions)
    await api.register(measurementServiceRoutes, {
      fetchSitemap: opts.fetchMeasurementSitemap,
    } satisfies MeasurementServiceRoutesOptions)
    // Advanced Measurement v2. Registered here so the slices that fill in the
    // handlers never have to touch this file or `openapi.ts`.
    await api.register(measurementDraftRoutes, {
      getRunnableProviderNames: opts.getRunnableProviderNames,
      providerRouteFamilies,
      providerAdapters: opts.providerAdapters,
      onCompetitorAliasesChanged: opts.onCompetitorAliasesChanged,
      onCompetitorAutoAliasRescan: opts.onCompetitorAutoAliasRescan,
    } satisfies MeasurementDraftRoutesOptions)
    await api.register(measurementDiscoveryV2Routes)
    await api.register(measurementOverviewRoutes, { cache: opts.measurementOverviewCache })
    await api.register(measurementPropertyEvidenceRoutes)
    await api.register(measurementPortfolioReadRoutes)
    await api.register(measurementQuestionReadRoutes)
    await api.register(visibilityReportRoutes)
    await api.register(queryTrackingRoutes, {
      getRunnableProviderNames: opts.getRunnableProviderNames,
      providerRouteFamilies,
      providerSummary: opts.providerSummary,
    })
    await api.register(applyRoutes, {
      selectedSearchSite,
      onScheduleUpdated: opts.onScheduleUpdated,
      onProjectUpserted: opts.onProjectUpserted,
      onProjectCreated: opts.onProjectCreated,
      onAliasesChanged: opts.onAliasesChanged,
      onCompetitorAliasesChanged: opts.onCompetitorAliasesChanged,
      onCompetitorAutoAliasRescan: opts.onCompetitorAutoAliasRescan,
      providerAdapters: opts.providerAdapters,
      allowLoopbackWebhooks: opts.allowLoopbackWebhooks,
      googleConnectionStore: opts.googleConnectionStore,
    } satisfies ApplyRoutesOptions)
    await api.register(historyRoutes)
    await api.register(projectNotesRoutes)
    await api.register(analyticsRoutes)
    await api.register(intelligenceRoutes)
    await api.register(trafficAnalyticsRoutes)
    await api.register(trafficPagesRoutes)
    await api.register(organicEvidenceRoutes)
    await api.register(referralAssessmentRoutes)
    await api.register(trafficSamplesRoutes)
    await api.register(trafficUnrecognizedAgentsRoutes)
    await api.register(journeyRoutes)
    await api.register(agentJourneyRoutes, { journeyKeySecret: opts.journeyKeySecret })
    await api.register(citationRoutes)
    await api.register(citationUrlRoutes)
    await api.register(citationSocialRoutes, { citedSourceLookup: opts.citedSourceLookup } satisfies CitationSocialRoutesOptions)
    await api.register(visibilityStatsRoutes)
    await api.register(resultsExportRoutes)
    await api.register(compositeRoutes, { sentiment: opts.sentiment, getRunnableProviderNames: opts.getRunnableProviderNames, providerRouteFamilies })
    await api.register(contentRoutes, {
      explainContentRecommendation: opts.explainContentRecommendation,
      briefContentRecommendation: opts.briefContentRecommendation,
      isPublicTelemetryModel: opts.isPublicTelemetryModel,
      briefPromptVersion: opts.briefPromptVersion,
    })
    await api.register(settingsRoutes, {
      getProviderModels: opts.getProviderModels,
      providerSummary: opts.providerSummary,
      providerAdapters: opts.providerAdapters,
      onProviderUpdate: opts.onProviderUpdate,
      getProviderConnections: opts.getProviderConnections,
      onProviderSettingsUpdate: opts.onProviderSettingsUpdate,
      onProviderDisconnect: opts.onProviderDisconnect,
      getSeoSettings: opts.getSeoSettings,
      onSeoSettingsUpdate: opts.onSeoSettingsUpdate,
      onProviderReload: opts.onProviderReload,
      onProviderTest: opts.onProviderTest,
      providerTestTimeoutMs: opts.providerTestTimeoutMs,
      google: opts.googleSettingsSummary,
      onGoogleUpdate: opts.onGoogleSettingsUpdate,
      bing: opts.bingSettingsSummary,
      onBingUpdate: opts.onBingSettingsUpdate,
    } satisfies SettingsRoutesOptions)
    await api.register(keysRoutes)
    await api.register(snapshotRoutes, {
      onSnapshotRequested: opts.onSnapshotRequested,
      providerAdapters: opts.providerAdapters,
    } satisfies SnapshotRoutesOptions)
    await api.register(scheduleRoutes, {
      onScheduleUpdated: opts.onScheduleUpdated,
      validProviderNames: opts.providerAdapters?.map(a => a.name),
      providerAdapters: opts.providerAdapters,
    } satisfies ScheduleRoutesOptions)
    await api.register(notificationRoutes, {
      allowLoopbackWebhooks: opts.allowLoopbackWebhooks,
      appVersion: opts.appVersion,
    } satisfies NotificationRoutesOptions)
    await api.register(sentimentRoutes, opts.sentiment ?? { install: () => ({ enabled: false, ready: false, reason: 'install-disabled', model: 'jev-1.13.0' }), previewSecret: randomUUID() })
    await api.register(operationalLogsRoutes, { listOperationalLogs: opts.listOperationalLogs })
    await api.register(telemetryRoutes, {
      getTelemetryStatus: opts.getTelemetryStatus,
      setTelemetryEnabled: opts.setTelemetryEnabled,
      recordOnboardingEvent: opts.recordOnboardingEvent,
      recordUiEvent: opts.recordUiEvent,
    } satisfies TelemetryRoutesOptions)
    await api.register(feedbackRoutes, {
      submitFeedback: opts.submitFeedback,
    } satisfies FeedbackRoutesOptions)
    await api.register(adsRoutes, {
      adsCredentialStore: opts.adsCredentialStore,
      verifyAdsAccount: opts.verifyAdsAccount,
      adsReader: opts.adsReader,
      adsLiveDeliveryReader: opts.adsLiveDeliveryReader,
      adsLiveDeliveryMinIntervalMs: opts.adsLiveDeliveryMinIntervalMs,
      adsLiveDeliveryMaxPagesPerReaderCall: opts.adsLiveDeliveryMaxPagesPerReaderCall,
      onAdsSyncRequested: opts.onAdsSyncRequested,
      claimScheduledSync: opts.claimScheduledSync,
      adsOperator: opts.adsOperator,
      adsReconcileSweepIntervalMs: opts.adsReconcileSweepIntervalMs,
      adsReconcilePendingStaleMs: opts.adsReconcilePendingStaleMs,
      adsReconcileBackoffBaseMs: opts.adsReconcileBackoffBaseMs,
      adsReconcileMaxAttempts: opts.adsReconcileMaxAttempts,
      adsReconcileBatchSize: opts.adsReconcileBatchSize,
      adsReconcileLeaseMs: opts.adsReconcileLeaseMs,
      adsAccountVerificationCacheTtlMs: opts.adsAccountVerificationCacheTtlMs,
    } satisfies AdsRoutesOptions)
    await api.register(bingRoutes, {
      bingConnectionStore: opts.bingConnectionStore,
      onInspectSitemapRequested: opts.onBingInspectSitemapRequested,
      onSyncRequested: opts.onBingSyncRequested,
      claimScheduledSync: opts.claimScheduledSync,
      bingSignIn: opts.bingSignIn,
      oauthStateSecret: opts.googleStateSecret,
      routePrefix: opts.routePrefix,
    } satisfies BingRoutesOptions)
    await api.register(indexNowRoutes, {
      indexNowKeyStore: opts.indexNowKeyStore,
      allowLoopbackWebhooks: opts.allowLoopbackWebhooks,
    } satisfies IndexNowRoutesOptions)
    await api.register(sitemapRoutes, {
      googleConnectionStore: opts.googleConnectionStore,
      bingConnectionStore: opts.bingConnectionStore,
    } satisfies SitemapRoutesOptions)
    const pendingGoogleOAuthFlows = createPendingGoogleOAuthFlows()
    await api.register(googleRoutes, {
      getGoogleAuthConfig: opts.getGoogleAuthConfig,
      googleSignInService: opts.googleSignInService,
      googleSignInSources: opts.googleSignInSources,
      googleConnectionStore: opts.googleConnectionStore,
      ga4CredentialStore: opts.ga4CredentialStore,
      googleStateSecret: opts.googleStateSecret,
      publicUrl: opts.publicUrl,
      routePrefix: opts.routePrefix,
      onGscSyncRequested: opts.onGscSyncRequested,
      onInspectSitemapRequested: opts.onInspectSitemapRequested,
      onGbpSyncRequested: opts.onGbpSyncRequested,
      claimScheduledSync: opts.claimScheduledSync,
      pendingOAuthFlows: pendingGoogleOAuthFlows,
    } satisfies GoogleRoutesOptions)
    await api.register(googleMarketingRoutes, {
      googleMarketingCredentialStore: opts.googleMarketingCredentialStore,
      googleMarketingOAuth: opts.googleMarketingOAuth,
      googleMarketingOAuthScopes: opts.googleMarketingOAuthScopes,
      googleMarketingLiveReader: opts.googleMarketingLiveReader,
      assessConversionTrackingIntegrity: opts.assessConversionTrackingIntegrity,
      onGoogleAdsSyncRequested: opts.onGoogleAdsSyncRequested,
      onGtmSyncRequested: opts.onGtmSyncRequested,
      claimScheduledSync: opts.claimScheduledSync,
      googleStateSecret: opts.googleStateSecret,
      publicUrl: opts.publicUrl,
      routePrefix: opts.routePrefix,
    } satisfies GoogleMarketingRoutesOptions)
    await api.register(webflowRoutes, { webflowConnectionStore: opts.webflowConnectionStore })
    await api.register(webflowSnapshotRoutes, { webflowConnectionStore: opts.webflowConnectionStore })
    await api.register(webflowReadRoutes, { webflowConnectionStore: opts.webflowConnectionStore })
    await api.register(webflowDraftRoutes, { webflowConnectionStore: opts.webflowConnectionStore })
    await api.register(webflowReleaseRoutes, { webflowConnectionStore: opts.webflowConnectionStore })
    await api.register(wordpressRoutes, {
      wordpressConnectionStore: opts.wordpressConnectionStore,
      routePrefix: opts.routePrefix ?? '/api/v1',
      allowLoopbackWebhooks: opts.allowLoopbackWebhooks,
    } satisfies WordpressRoutesOptions)
    await api.register(cdpRoutes, {
      getCdpStatus: opts.getCdpStatus,
      onCdpScreenshot: opts.onCdpScreenshot,
      onCdpConfigure: opts.onCdpConfigure,
      routePrefix: opts.routePrefix,
    } satisfies CDPRoutesOptions)
    await api.register(ga4Routes, {
      googleStateSecret: opts.googleStateSecret,
      ga4CredentialStore: opts.ga4CredentialStore,
      googleConnectionStore: opts.googleConnectionStore,
      getGoogleAuthConfig: opts.getGoogleAuthConfig,
      googleSignInService: opts.googleSignInService,
      claimScheduledSync: opts.claimScheduledSync,
      onGaOAuthDisconnected: domain => pendingGoogleOAuthFlows.revoke(domain, 'ga4'),
    } satisfies GA4RoutesOptions)
    await api.register(gaMeasurementAnalysisRoutes)
    await api.register(gaAcquisitionRoutes)
    await api.register(gaSearchLandingPagesRoutes, {
      ga4CredentialStore: opts.ga4CredentialStore,
      googleConnectionStore: opts.googleConnectionStore,
    } satisfies GaSearchLandingRoutesOptions)
    await api.register(webAnalyticsRoutes, {
      webAnalyticsCredentialStore: opts.webAnalyticsCredentialStore,
      webAnalyticsProviders: opts.webAnalyticsProviders,
      webAnalyticsTransport: opts.webAnalyticsTransport,
      claimScheduledSync: opts.claimScheduledSync,
      canContinueScheduledSync: opts.canContinueScheduledSync,
    } satisfies WebAnalyticsRoutesOptions)
    await api.register(socialStatsRoutes, {
      socialStatsCredentialStore: opts.socialStatsCredentialStore,
      socialStatsTransport: opts.socialStatsTransport,
      claimScheduledSync: opts.claimScheduledSync,
      canContinueScheduledSync: opts.canContinueScheduledSync,
    } satisfies SocialStatsRoutesOptions)
    await api.register(trafficRoutes, {
      dashboardPath: opts.dashboardPath,
      publicUrl: opts.publicUrl,
      journeyKeySecret: opts.journeyKeySecret,
      cloudRunCredentialStore: opts.cloudRunCredentialStore,
      pullCloudRunEvents: opts.pullCloudRunEvents,
      resolveCloudRunAccessToken: opts.resolveCloudRunAccessToken,
      wordpressTrafficCredentialStore: opts.wordpressTrafficCredentialStore,
      pullWordpressTrafficEvents: opts.pullWordpressTrafficEvents,
      defaultWordpressPageSize: opts.defaultWordpressPageSize,
      defaultWordpressMaxPages: opts.defaultWordpressMaxPages,
      vercelTrafficCredentialStore: opts.vercelTrafficCredentialStore,
      pullVercelTrafficEvents: opts.pullVercelTrafficEvents,
      vercelSyncDeadlineMs: opts.vercelSyncDeadlineMs,
      trafficBackfillLeaseRenewMs: opts.trafficBackfillLeaseRenewMs,
      cloudflareTrafficCredentialStore: opts.cloudflareTrafficCredentialStore,
      pullCloudflareQueueMessages: opts.pullCloudflareQueueMessages,
      ackCloudflareQueueMessages: opts.ackCloudflareQueueMessages,
      getCloudflareQueueRetentionSeconds: opts.getCloudflareQueueRetentionSeconds,
      cloudflareQueueMaxBatches: opts.cloudflareQueueMaxBatches,
      cloudflareQueueSyncDeadlineMs: opts.cloudflareQueueSyncDeadlineMs,
      cloudflareQueueEmptyPullBackoffMs: opts.cloudflareQueueEmptyPullBackoffMs,
      cloudflareTrafficIngestUrl: opts.cloudflareTrafficIngestUrl,
      cloudflareIngestRateLimitMax: opts.cloudflareIngestRateLimitMax,
      cloudflareIngestIpRateLimitMax: opts.cloudflareIngestIpRateLimitMax,
      defaultSampleLimit: opts.defaultTrafficSampleLimit,
      onTrafficSynced: opts.onTrafficSynced,
      onTrafficIngested: opts.onTrafficIngested,
      claimScheduledSync: opts.claimScheduledSync,
      onScheduleUpdated: opts.onScheduleUpdated,
      allowLoopbackWebhooks: opts.allowLoopbackWebhooks,
    } satisfies TrafficRoutesOptions)
    // Always mount the backlinks routes so read endpoints (summary, domains,
    // history, sync list) work off the shared DB. Action routes (install,
    // sync, extract, cache prune) throw MISSING_DEPENDENCY when the host
    // doesn't supply the required callback — cloud returns a meaningful
    // error instead of 404.
    await api.register(backlinksRoutes, {
      getBacklinksStatus: opts.getBacklinksStatus,
      onInstallBacklinks: opts.onInstallBacklinks,
      onReleaseSyncRequested: opts.onReleaseSyncRequested,
      onBacklinkExtractRequested: opts.onBacklinkExtractRequested,
      onBacklinksPruneCache: opts.onBacklinksPruneCache,
      listCachedReleases: opts.listCachedReleases,
      discoverLatestRelease: opts.discoverLatestRelease,
    } satisfies BacklinksRoutesOptions)
    await api.register(discoveryRoutes, {
      onDiscoveryRunRequested: opts.onDiscoveryRunRequested,
      harvestSearchQueries: opts.harvestSearchQueries,
      embedQueries: opts.embedQueries,
      onCompetitorAliasesChanged: opts.onCompetitorAliasesChanged,
      onCompetitorAutoAliasRescan: opts.onCompetitorAutoAliasRescan,
    } satisfies DiscoveryRoutesOptions)
    await api.register(seoRoutes, { getSeoRuntime: opts.getSeoRuntime, onSeoRunRequested: opts.onSeoRunRequested } satisfies SeoRoutesOptions)
    await api.register(researchRoutes, {
      getCachedProviderModels: opts.getCachedProviderModels,
      getEffectiveProviderModels: opts.getEffectiveProviderModels,
      providerAdapters: opts.providerAdapters,
      getConfiguredProviderNames: () => opts.getRunnableProviderNames?.()
        ?? opts.providerSummary?.filter(provider => provider.configured).map(provider => provider.name)
        ?? [],
      onResearchRunRequested: opts.onResearchRunRequested,
      allowViewers: opts.researchAllowViewers,
      viewerDailyRunLimit: opts.researchViewerDailyRunLimit,
    } satisfies ResearchRoutesOptions)
    await api.register(technicalAeoRoutes, {
      onSiteAuditRequested: opts.onSiteAuditRequested,
    } satisfies TechnicalAeoRoutesOptions)
    await api.register(trendsRoutes)
    await api.register(doctorRoutes, {
      webflowConnectionStore: opts.webflowConnectionStore,
      googleConnectionStore: opts.googleConnectionStore,
      bingConnectionStore: opts.bingConnectionStore,
      indexNowKeyStore: opts.indexNowKeyStore,
      wordpressConnectionStore: opts.wordpressConnectionStore,
      allowLoopbackWebhooks: opts.allowLoopbackWebhooks,
      ga4CredentialStore: opts.ga4CredentialStore,
      adsCredentialStore: opts.adsCredentialStore,
      webAnalyticsCredentialStore: opts.webAnalyticsCredentialStore,
      socialStatsCredentialStore: opts.socialStatsCredentialStore,
      getGoogleAuthConfig: opts.getGoogleAuthConfig,
      googleSignInService: opts.googleSignInService,
      getPlacesConfig: opts.getPlacesConfig,
      publicUrl: opts.publicUrl,
      providerSummary: opts.providerSummary,
      getRunnableProviderNames: opts.getRunnableProviderNames,
      providerRouteFamilies,
      getAgentProviderSummary: opts.getAgentProviderSummary,
      getAgentPin: opts.getAgentPin,
      trafficSourceValidators: buildTrafficSourceValidators(opts),
      runtimeStatePaths: opts.runtimeStatePaths,
      bundledSkills: opts.bundledSkills,
      getAgentPluginState: opts.getAgentPluginState,
      getUpdateStatus: opts.getUpdateStatus,
      getGoogleMarketingDoctorInput: opts.getGoogleMarketingDoctorInput,
      probeApiHost: opts.probeApiHost,
    })
    await api.register(mcpProfileRoutes, { oauthResourceUrl: opts.oauthResourceUrl })
    await api.register(statusRoutes, {
      db: opts.db,
      getMcpHealth: opts.getMcpHealth,
      googleConnectionStore: opts.googleConnectionStore,
      bingConnectionStore: opts.bingConnectionStore,
      ga4CredentialStore: opts.ga4CredentialStore,
      getGoogleMarketingDoctorInput: opts.getGoogleMarketingDoctorInput,
    })
    await api.register(answerabilityRoutes, {
      db: opts.db,
      googleConnectionStore: opts.googleConnectionStore,
      bingConnectionStore: opts.bingConnectionStore,
      ga4CredentialStore: opts.ga4CredentialStore,
      getGoogleMarketingDoctorInput: opts.getGoogleMarketingDoctorInput,
    })
    // Local-only extension hook: canonry passes the Aero agent routes here
    // so they live inside the authenticated scope. Cloud leaves it undefined.
    if (opts.registerAuthenticatedRoutes) {
      await opts.registerAuthenticatedRoutes(api)
    }
  }, { prefix: opts.routePrefix ?? '/api/v1' })
}

export type { DatabaseClient } from '@canonry/canonry-db'
// Whether this install has named accounts. The host needs the same answer the
// auth layer uses, so it is exported rather than reimplemented.
export {
  accountNameForEmail,
  ChatGptAccounts,
  ChatGptPlanError,
  decryptPlanTokens,
  encryptPlanTokens,
  EXTERNAL_SIGN_IN_PASSWORD_HASH,
  parseChatGptTokenKey,
  pickChatGptPlanModel,
  type ChatGptAccountsOptions,
  type ChatGptPlanAccess,
  type ChatGptSettingsSource,
  type ChatGptSignInSettings,
} from './chatgpt-accounts.js'
export { CHATGPT_SIGN_IN_COOKIE_NAME, safeReturnTo } from './chatgpt-routes.js'
export { registerResponseCompression } from './compression.js'
export { anyUsersExist, cookieIsSecure, createCredentialChecker, createUserSession, hashSessionToken, LoginAttemptLimiter, parseCookieHeader, resolveUserSession, serializeUserSessionCookie, USER_SESSION_COOKIE_NAME, USER_SESSION_TTL_MS } from './user-session.js'
export type { UserSessionCookieOptions } from './user-session.js'
export { narrowKeyRefused, requireAdminSession, requireBroadInstanceKey, requireInstanceAdministrator, isInstanceAdministrator, requirePaidReadScope, requireResearchGrant } from './auth.js'
export type { HostTrust } from './auth.js'
export { assertSameOriginWrite, assertCookieWriteOrigin, FOREIGN_ORIGIN_MESSAGE } from './same-origin.js'
// How a host decides which proxy hops may be believed about who is calling.
export { resolveTrustProxy, resolveCallerKey, hasForwardedHeaders, hasProxyHeaders } from './trust-proxy.js'
// Password storage, exported so a host can seed an account without
// reimplementing the derivation that `auth` verifies against.
export { hashUserPassword, verifyUserPassword } from './user-password.js'
export type { AuthPrincipal } from './auth.js'
export { providerConnectionSettings } from './provider-settings-usage.js'
export { hasActiveMeasurementPlan, queueRunIfProjectIdle } from './run-queue.js'
export { evaluateRunFill, formatRunFill, newerFullSweep, queueRunFill, readRunCompleteness } from './run-fill.js'
export { formatProviderBatchSummary, hasOutstandingProviderBatch, readRunProviderBatches, runHadProviderBatch } from './provider-batches.js'
export { createRunCompetitorResolver, measurementPlanCompetitorDomains, measurementPlanCompetitors, type PlanCompetitor, type RunCompetitors } from './plan-competitors.js'
export {
  applyCompetitorAutoAliases,
  previewCompetitorAutoAliases,
  scanCompetitorAutoAliasEvidence,
  type AppliedCompetitorAutoAliases,
  type CompetitorAnswerAnchorReader,
} from './competitor-auto-aliases.js'
export { competitorIdentityColumns } from './competitor-writes.js'
export { answerIdentityChanged, answerIdentityFrom, readAnswerIdentity, type AnswerIdentity, type AnswerIdentityFingerprint } from './answer-identity.js'
export { readMarketCompetitorNames } from './market-competitor-names.js'
export { createProjectPassQueue, type ProjectPassQueue } from './project-pass-queue.js'
export {
  backfillProjectAnswerMentions,
  backfillProjectAnswerMentionsInChunks,
  readStoredGroundingSources,
  type ProjectAnswerMentionsBackfillOptions,
  type ProjectAnswerMentionsBackfillResult,
} from './snapshot-competitor-refresh.js'
export { captureSimpleMeasurementDefinition } from './simple-measurement-definitions.js'
export { ensureCurrentQueryBasketRevision, latestQueryBasketRevision } from './query-basket.js'
export { reconciledRunAt, nextRunFromCron, nextRunFromRecurrence, nextRunFromSchedule, schedulerRunsCron } from './schedule-utils.js'
export {
  executeDiscovery,
  classifyProbeBucket,
  buildCompetitorMap,
  markSessionFailed,
  pickCanonicals,
} from './discovery/index.js'
export type {
  DiscoveryDeps,
  DiscoveryDomainClassification,
  DiscoveryProjectContext,
  DiscoverySeedResult,
  DiscoveryProbeResult,
  ExecuteDiscoveryOptions,
  ExecuteDiscoveryResult,
  OnDiscoveryRunRequested,
} from './discovery/index.js'
export { deliverWebhook, resolveWebhookTarget, verifyCanonryWebhook, webhookUserAgent } from './webhooks.js'
export type { WebhookDeliveryOptions, WebhookDeliveryResult } from './webhooks.js'
// One classification of a webhook destination and its answer, shared by the test route and deliveries.
export { webhookOutcomeTarget, webhookResponseReason, webhookTargetRefusalReason } from './connection-telemetry.js'
// Audit rows written by a host route, so they carry the same request context.
export { auditFromRequest, notProbeRun, writeAuditLog } from './helpers.js'
// The project that a domain's shared connection can be made again from, for the jobs that store why a sync failed.
export { reconnectProject } from './helpers.js'
// A spot check (a list of queries, or a slice of a plan) is never a whole sweep.
export { isScopedRun, notScopedRun } from './run-scope.js'
// The read-time mention of stored answers, null when never checked, and the place each counts at; the notifier compares two.
export { answerPlace, snapshotMentionObserver } from './helpers.js'
// Per-Property mention and citation changes of one Advanced sweep, read through the overview's rule.
export { readAdvancedSignalTransitions, type AdvancedSignalTransition, type AdvancedSignalTransitions } from './advanced-signal-changes.js'
// The class of each tracked query, as query lists report it.
export { readQueryClasses } from './query-class-read.js'
// Shared public-egress preflight: validates every resolved address class and
// returns the exact address callers must dial to prevent DNS rebinding.
export { resolveMeasurementSitemapTarget as resolvePublicHttpTarget } from './measurement-sitemap-fetch.js'
// A fetch that applies the shared egress policy to every request and redirect
// hop and dials only the addresses it checked, for a URL this instance did not
// choose (the canonry sitemap parser).
export { createGuardedFetch, EgressFailedError, EgressRefusedError } from './guarded-fetch.js'
export { redactNotificationDiff, redactNotificationUrl } from './notification-redaction.js'
export type { SafeWebhookTarget } from './webhooks.js'
export type { TrafficIngestedEvent, TrafficSyncedEvent } from './traffic.js'
export type { RunRoutesOptions } from './runs.js'
export { readGbpDailyMetrics, readGbpDailySpan } from './gbp-daily-metrics.js'
// Pure GBP summary math — reused by the intelligence service to derive
// per-location signals (window deltas, lodging/CTA flags) for gbp-sync insights.
export {
  buildGbpSummary,
  computeMetricTotals,
  computeWindowDelta,
  computeKeywordCoverage,
  summarizePlaceActions,
  summarizeLodging,
} from './gbp-summary.js'
export type {
  GbpSummary,
  GbpSummaryInput,
  DailyMetricInput,
  KeywordInput,
  PlaceActionInput,
  LodgingInput,
  WindowDelta,
  KeywordCoverage,
  PlaceActionSummary,
  LodgingSummary,
} from './gbp-summary.js'
export type {
  ExplainContentRecommendationFn,
  ExplainContentRecommendationInput,
  ExplainContentRecommendationResult,
  SynthesizeContentBriefFn,
  SynthesizeContentBriefInput,
  SynthesizeContentBriefResult,
} from './content.js'
export { buildOpenApiDocument } from './openapi.js'
export type { OpenApiInfo } from './openapi.js'
// Pure Target-model engines. They are intentionally network- and DB-free so
// callers can reuse deterministic discovery and historical attribution
// without implying that a read performs sitemap or provider I/O.
export * from './measurement-discovery.js'
export * from './measurement-report.js'
export * from './measurement-run-completeness.js'
// Additive re-export: the runner package needs the same manifest builder and
// stored-report reader the routes use, and the package exposes only this entry.
export { buildMeasurementRunManifest, buildStoredMeasurementReport } from './measurement-report-adapter.js'

/**
 * Build the per-source-type validator map consumed by the generic
 * `traffic.source.credentials` and `traffic.source.scopes` doctor checks.
 *
 * Today only Cloud Run has an adapter, so this returns at most one entry
 * (`'cloud-run'`). Future adapters (WordPress plugin, others) plug in by
 * adding their own entry here behind the same `TrafficSourceValidator`
 * interface — no doctor-side changes needed.
 */
function buildTrafficSourceValidators(opts: ApiRoutesOptions): Record<string, TrafficSourceValidator> | undefined {
  const validators: Record<string, TrafficSourceValidator> = {}
  if (opts.cloudRunCredentialStore) {
    const store = opts.cloudRunCredentialStore
    const resolveToken = opts.resolveCloudRunAccessToken ?? defaultResolveAccessToken
    validators['cloud-run'] = {
      validateCredentials: async (source: TrafficSourceProbe): Promise<CheckOutput> => {
        const record = store.getConnection(source.projectName)
        if (!hasCloudRunCredentialForSource(record, source.projectName, source)) {
          return {
            status: CheckStatuses.fail,
            code: 'traffic.credentials.missing',
            summary: `No matching Cloud Run credential found in ~/.canonry/config.yaml for source "${source.displayName}".`,
            remediation: 'Re-run `canonry traffic connect cloud-run <project> --gcp-project <id> --service-account-key <path>`.',
          }
        }
        try {
          await resolveToken(record)
          return {
            status: CheckStatuses.ok,
            code: 'traffic.credentials.resolved',
            summary: `Cloud Run access token resolves for "${source.displayName}" (project ${record.gcpProjectId}).`,
          }
        } catch (e) {
          const msg = describeError(e)
          return {
            status: CheckStatuses.fail,
            code: 'traffic.credentials.resolve-failed',
            summary: `Failed to resolve Cloud Run access token: ${msg}.`,
            remediation: 'Verify the service-account key in ~/.canonry/config.yaml is unexpired and well-formed. Re-connect the source if needed.',
          }
        }
      },
      // Cloud Run scopes are implicit in the service-account key — Cloud
      // Logging viewer is the only required scope today, and it's enforced
      // at the IAM layer rather than baked into the token. We surface a
      // skipped result so the framework is uniform without producing a
      // false signal.
      validateScopes: () => null,
    }
  }
  if (opts.wordpressTrafficCredentialStore) {
    const store = opts.wordpressTrafficCredentialStore
    const pullEvents = opts.pullWordpressTrafficEvents ?? listWordpressTrafficEvents
    const wordpressTrafficFetch = createGuardedFetch({ allowLoopback: opts.allowLoopbackWebhooks === true })
    validators[TrafficSourceTypes.wordpress] = {
      validateCredentials: async (source: TrafficSourceProbe): Promise<CheckOutput> => {
        const record = store.getConnection(source.projectName)
        if (!record) {
          return {
            status: CheckStatuses.fail,
            code: 'traffic.credentials.missing',
            summary: `No WordPress traffic credential found in ~/.canonry/config.yaml for project "${source.projectName}".`,
            remediation: 'Re-run `canonry traffic connect wordpress <project> --url <site> --username <user> --app-password <password>`.',
          }
        }
        try {
          await pullEvents({
            baseUrl: record.baseUrl,
            username: record.username,
            applicationPassword: record.applicationPassword,
            pageSize: 1,
            maxPages: 1,
            // The probe carries Basic-auth credentials: check the stored URL
            // and every redirect hop as the sync route does.
            fetchImpl: wordpressTrafficFetch,
          })
          return {
            status: CheckStatuses.ok,
            code: 'traffic.credentials.resolved',
            summary: `WordPress endpoint responds for "${source.displayName}" (${new URL(record.baseUrl).host}).`,
          }
        } catch (e) {
          const httpStatus = e instanceof WordpressTrafficApiError ? e.status : null
          const msg = describeError(e)
          return {
            status: CheckStatuses.fail,
            code: httpStatus === 401 || httpStatus === 403
              ? 'traffic.credentials.unauthorized'
              : 'traffic.credentials.resolve-failed',
            summary: httpStatus
              ? `WordPress endpoint returned HTTP ${httpStatus}: ${msg}.`
              : `WordPress endpoint probe failed: ${msg}.`,
            remediation: 'Verify the site URL is reachable and the Application Password is valid. Re-connect the source if needed.',
          }
        }
      },
      // WordPress Application Passwords have no scope concept — auth is
      // strictly "valid credential or not". Surface a skipped result so the
      // framework is uniform without producing a false signal.
      validateScopes: () => null,
    }
  }
  if (opts.vercelTrafficCredentialStore) {
    const store = opts.vercelTrafficCredentialStore
    const pullEvents = opts.pullVercelTrafficEvents ?? listVercelTrafficEvents
    validators[TrafficSourceTypes.vercel] = {
      validateCredentials: async (source: TrafficSourceProbe): Promise<CheckOutput> => {
        const record = store.getConnection(source.projectName)
        if (!record) {
          return {
            status: CheckStatuses.fail,
            code: 'traffic.credentials.missing',
            summary: `No Vercel credential found in ~/.canonry/config.yaml for project "${source.projectName}".`,
            remediation: 'Re-run `canonry traffic connect vercel <project> --project-id <prj> --team-id <team> --token <token>`.',
          }
        }
        try {
          // Tiny recent window — we only need an HTTP 2xx to confirm the
          // token + project/team ids resolve against `request-logs`.
          const probeEnd = Date.now()
          await pullEvents({
            token: record.token,
            projectId: record.projectId,
            teamId: record.teamId,
            environment: record.environment,
            startDate: probeEnd - 60 * 60_000,
            endDate: probeEnd,
            maxPages: 1,
          })
          return {
            status: CheckStatuses.ok,
            code: 'traffic.credentials.resolved',
            summary: `Vercel request-logs responds for "${source.displayName}" (project ${record.projectId}).`,
          }
        } catch (e) {
          const httpStatus = e instanceof VercelLogsApiError ? e.status : null
          const msg = describeError(e)
          return {
            status: CheckStatuses.fail,
            code: httpStatus === 401 || httpStatus === 403
              ? 'traffic.credentials.unauthorized'
              : 'traffic.credentials.resolve-failed',
            summary: httpStatus
              ? `Vercel request-logs returned HTTP ${httpStatus}: ${msg}.`
              : `Vercel request-logs probe failed: ${msg}.`,
            remediation: 'Verify the Vercel API token is unexpired and the project / team ids are correct. Vercel tokens can expire — re-connect the source with a fresh token if needed.',
          }
        }
      },
      // Vercel API tokens have no granular per-resource scopes — a token
      // inherits the user's team access, so there is no "missing scope"
      // failure mode. Surface a skipped result so the framework stays
      // uniform without producing a false signal.
      validateScopes: () => null,
    }
  }
  if (opts.cloudflareTrafficCredentialStore) {
    const store = opts.cloudflareTrafficCredentialStore
    validators[TrafficSourceTypes.cloudflare] = {
      validateCredentials: (source: TrafficSourceProbe): CheckOutput | null => {
        const sourceMode = source.configJson.deliveryMode
        const deliveryMode = sourceMode === 'queue-pull' ? 'queue-pull' : 'direct-push'

        // A staged pull source and the current direct-push source can coexist
        // for one project. Project-name lookup silently returns the wrong
        // credential in that state, so Doctor always follows the source id.
        const record = store.getConnectionBySourceId(source.id)
        if (!record) {
          const projectRecord = store.getConnection(source.projectName)
          if (projectRecord && projectRecord.sourceId !== source.id) {
            return {
              status: CheckStatuses.fail,
              code: 'traffic.credentials.source-mismatch',
              summary: `The stored Cloudflare credential belongs to a different source than "${source.displayName}".`,
              remediation: 'Reconnect the Cloudflare source to pair the credential and source row.',
            }
          }
          return {
            status: CheckStatuses.fail,
            code: 'traffic.credentials.missing',
            summary: `No Cloudflare ${deliveryMode} credential is stored for source "${source.displayName}".`,
            remediation: 'Re-run `canonry traffic connect cloudflare <project> --zone-id <id>` from the credential-owning host.',
          }
        }
        const recordMode: unknown = record.deliveryMode
        if (recordMode !== deliveryMode) {
          return {
            status: CheckStatuses.fail,
            code: 'traffic.credentials.mode-mismatch',
            summary: `The stored Cloudflare credential mode does not match ${deliveryMode} source "${source.displayName}".`,
            remediation: 'Reconnect the Cloudflare source from the credential-owning host.',
          }
        }
        if (record.sourceId !== source.id) {
          return {
            status: CheckStatuses.fail,
            code: 'traffic.credentials.source-mismatch',
            summary: `The stored Cloudflare credential belongs to a different source than "${source.displayName}".`,
            remediation: 'Reconnect the Cloudflare source to pair the credential and source row.',
          }
        }
        if (record.deliveryMode === 'queue-pull') {
          const queueConfig = source.configJson
          if (
            typeof record.apiToken !== 'string'
            || record.apiToken.length === 0
            || typeof record.accountId !== 'string'
            || record.accountId.length === 0
            || typeof record.queueId !== 'string'
            || record.queueId.length === 0
            || typeof record.queueName !== 'string'
            || record.queueName.length === 0
            || !Number.isInteger(record.retentionSeconds)
            || record.retentionSeconds < 60
            || record.retentionSeconds > 1_209_600
            || queueConfig.accountId !== record.accountId
            || queueConfig.queueId !== record.queueId
            || queueConfig.queueName !== record.queueName
            || queueConfig.retentionSeconds !== record.retentionSeconds
          ) {
            return {
              status: CheckStatuses.fail,
              code: 'traffic.credentials.queue-mismatch',
              summary: `The stored Cloudflare Queue credential does not match source "${source.displayName}".`,
              remediation: 'Reconnect the Cloudflare Queue source from the credential-owning host.',
            }
          }
          return {
            status: CheckStatuses.ok,
            code: 'traffic.credentials.resolved',
            summary: `Cloudflare Queue credentials match source "${source.displayName}".`,
          }
        }

        if (
          typeof record.bearerToken !== 'string'
          || record.bearerToken.length === 0
          || typeof record.hmacSecret !== 'string'
          || record.hmacSecret.length === 0
          || !source.ingestTokenHash
          || hashCloudflareBearerToken(record.bearerToken) !== source.ingestTokenHash
        ) {
          return {
            status: CheckStatuses.fail,
            code: 'traffic.credentials.bearer-mismatch',
            summary: `The stored Cloudflare push credential does not match source "${source.displayName}".`,
            remediation: 'Reconnect the Cloudflare source and redeploy the generated Worker secrets.',
          }
        }
        return {
          status: CheckStatuses.ok,
          code: 'traffic.credentials.resolved',
          summary: `Cloudflare direct-push credentials match source "${source.displayName}".`,
        }
      },
      validateScopes: (source: TrafficSourceProbe): CheckOutput | null => {
        if (source.configJson.deliveryMode !== 'queue-pull') return null
        return {
          status: CheckStatuses.skipped,
          code: 'traffic.scopes.queue-pull-static',
          summary: `Cloudflare Queue token scopes for "${source.displayName}" are not inspected by Doctor.`,
          remediation: `Verify the token has Account Queues Edit permission and run \`wrangler queues consumer http add ${source.configJson.queueName as string}\` for the configured Queue, then re-run the Queue smoke test.`,
        }
      },
    }
  }
  return Object.keys(validators).length > 0 ? validators : undefined
}

export type { SeoRoutesOptions, SeoConnection, SeoPolicy, ScheduledSeoRefreshOutcome } from './seo.js'
export { emitSeoJobOutcome, startScheduledSeoRefreshes } from './seo.js'
export { buildSeoOutcome, claimSeoOutcome, readSeoOutcome, resetSeoOutcomeClaimsForTest, seoFailureReason, type SeoOutcomeInput, type SeoOutcomeJob, type SeoOutcomeRun, type SeoOutcomeTask } from './seo-outcome.js'
