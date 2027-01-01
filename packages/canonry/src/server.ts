import { createRequire } from "node:module";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { and, eq, isNotNull, isNull, lte, max, ne, or, sql } from "drizzle-orm";
import { dashboardManagedIntegrationKindsSchema, dashboardManagedRunKindsSchema, resolveOperatorApiKeyIds, sentimentInstallReadiness } from "@canonry/canonry-config";
import { CliError } from "./cli-error.js";
import { isManagedCanonryInstall } from "./support-links.js";
import { SeoRuntime } from "./seo-runtime.js";
import { isLoopbackBindHost } from "./serve-endpoint.js";
import { buildJevSentimentRequest } from "@canonry/canonry-integration-typesafe";
import { createConfiguredSentimentClassifier } from "./sentiment-openrouter.js";
import { SentimentWorker, createSentimentPoller } from "./sentiment-worker.js";
import { loadSentimentInstallConfig } from "./sentiment-config.js";

const _require = createRequire(import.meta.url);
const { version: PKG_VERSION } = _require("../package.json") as {
  version: string;
};
import Fastify from "fastify";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { anyUsersExist, apiRoutes, assertCookieWriteOrigin, auditFromRequest, createProjectPassQueue, hashApiKey, hasProxyHeaders, LoginAttemptLimiter, previewCompetitorAutoAliases, providerConnectionSettings, registerResponseCompression, resolveCallerKey, resolveTrustProxy, resolveCloudflareQueueSyncDeadlineMs, resolveVercelSyncDeadlineMs, runChecks, scheduledHealthCheckIds, SITE_REACHABILITY_CHECK_ID, SITE_REACHABILITY_CHECKS, startScheduledSeoRefreshes, syncRunClaimKey, writeAuditLog, type ApiRoutesOptions, type BingProject } from "@canonry/canonry-api-routes";
import {
  apiKeys,
  auditLog,
  dashboardSessions,
  googleAdsConnections,
  gtmConnections,
  projects,
  researchRuns,
  runs,
  extractLegacyCredentials,
  dropLegacyCredentialColumns,
  type DatabaseClient,
  type LegacyCredentialRows,
  OperationalLogStore,
} from "@canonry/canonry-db";
import os from "node:os";
import {
  embedQueries as embedGeminiQueries,
  extractSearchQueriesFromRaw,
  geminiAdapter,
} from "@canonry/canonry-provider-gemini";
import { openaiAdapter } from "@canonry/canonry-provider-openai";
import { openrouterAdapter } from "@canonry/canonry-provider-openrouter";
import { answerServiceAdapters, answerServiceDescriptors } from "@canonry/canonry-provider-answer-services";
import { claudeAdapter } from "@canonry/canonry-provider-claude";
import { localAdapter } from "@canonry/canonry-provider-local";
import { getSharedProviderExecutionGate } from "./provider-execution-gate.js";
import { getCurrentUsageDay, reserveDailyQueryQuota } from "./usage-quota.js";
import { cdpChatgptAdapter, closeAllCdpConnections } from "@canonry/canonry-provider-cdp";
import { perplexityAdapter } from "@canonry/canonry-provider-perplexity";
import { museAdapter } from "@canonry/canonry-provider-muse";
import {
  AppError,
  authInvalid,
  authRequired,
  forbidden,
  notFound,
  validationError,
  redactKnownSecrets,
  redactUrlPrivateFields,
  embedProjectTabsError,
  embedClientConfigForRequest,
  EMBED_QUERY_LIMIT_HEADER,
  serializeForInlineScript,
  frameAncestorsHeaderValue,
  RunKinds,
  SchedulableRunKinds,
  isIndependentRefreshKind,
  type SchedulableRunKind,
  RunStatuses,
  RunTriggers,
  ProviderNames,
  ProviderReloadErrorReasons,
  ResearchRunStatuses,
  DEFAULT_VIEWER_RESEARCH_DAILY_RUN_LIMIT,
  adsAccountDtoSchema,
  adsGeoSearchResponseSchema,
  adsConversionPixelListResponseSchema,
  adsConversionEventSettingListResponseSchema,
  GoogleMarketingProviders,
  FeatureNames,
  isAgentProviderId,
  OutcomeReasonCodes,
  OutcomeStatuses,
  OutcomeSurfaces,
  OPERATION_ACCESS_HEADER,
  OperationAccesses,
  type AdsCampaignBiddingType,
  type AdsAdGroupBillingEventType,
  bingOneClick,
  isBingSignInReturnAddress,
  type BingSettingsUpdateRequest,
  type ProviderAdapter,
  type ProviderSummaryEntryDto,
  type AgentPluginState,
  describeError,
  OutcomeTriggers,
  STORED_ONLY_HEADER,
  storedOnlyRefused,
  type OutcomeTrigger,
  type RunKind,
  canGenerateText,
  answerServiceCatalogFields,
  routeFamiliesOf,
  cdpChromeLaunchHint,
  providerError,
  conflict,
  quotaExceeded,
  googleOAuthNotConfigured,
  type GoogleApp,
  integrationNotConnected,
  notConnectedRefusal,
  PROVIDER_SETUP_STEPS,
} from "@canonry/canonry-contracts";
import type {
  BingConnectionConfigEntry,
  CanonryConfig,
  CloudRunConnectionConfigEntry,
  CloudflareTrafficConnectionConfigEntry,
} from "./config.js";
import { createProviderSettingsController } from "./provider-settings.js";
import { createSeoSettingsController } from "./seo-settings.js";
import { createProviderConnectionTestStore } from "./provider-connection-tests.js";
import { resolveEmbedConfig, SERVER_ENFORCED_EMBED_PROJECT_TABS, unsupportedEmbedProjectTabs } from "./embed.js";
import { resolveAgentAllowViewers, resolveAgentEnabled, resolveAgentProactiveEnabled } from "./agent-config.js";
import { editWordpressConnection, saveConfig, saveConfigPatch, loadConfig, loadConfigRaw, loadedConfigPath, getConfigPath } from "./config.js";
import { getPlacesConfig } from "./places-config.js";
import { BING_LOCAL_HOST, bingCredentialFor, bingOneClickRedirectUri, bingRedirectUri, getBingConnection, getBingOAuthClient } from "./bing-config.js";
import {
  connectionGoogleClient,
  getGoogleAuthConfig,
  getGoogleConnection,
  listGoogleConnections,
  patchGoogleConnection,
  removeGoogleConnection,
  setGoogleAuthConfig,
  upsertGoogleConnection,
} from "./google-config.js";
import { googleSignInService, googleSignInSources } from "./google-sign-in-service.js";
import { createIndexNowKeyStore, refreshIndexNowKeys, removeIndexNowKey } from "./indexnow-config.js";
import {
  getGoogleAdsAuthConfig,
  getGoogleAdsConnection,
  removeGoogleAdsConnection,
  removeLegacyGoogleAdsConnections,
  removeOrphanedGoogleAdsConnections,
  setGoogleAdsAuthConfig,
  upsertGoogleAdsConnection,
} from "./google-ads-config.js";
import {
  getGtmAuthConfig,
  getGtmConnection,
  removeGtmConnection,
  removeLegacyGtmConnections,
  removeOrphanedGtmConnections,
  upsertGtmConnection,
} from "./gtm-config.js";
import {
  getGa4Connection,
  upsertGa4Connection,
  removeGa4Connection,
} from "./ga4-config.js";
import { createSocialStatsCredentialStore } from "./social-stats-config.js";
import { createWebAnalyticsCredentialStore } from "./web-analytics-config.js";
import {
  getCloudRunConnection,
  upsertCloudRunConnection,
  removeCloudRunConnection,
} from "./cloud-run-config.js";
import {
  getWordpressTrafficConnection,
  upsertWordpressTrafficConnection,
  removeWordpressTrafficConnection,
} from "./wordpress-traffic-config.js";
import {
  getVercelTrafficConnection,
  upsertVercelTrafficConnection,
  removeVercelTrafficConnection,
} from "./vercel-traffic-config.js";
import {
  getCloudflareTrafficConnection,
  getCloudflareTrafficConnectionBySourceId,
  upsertCloudflareTrafficConnection,
  removeCloudflareTrafficConnection,
  removeCloudflareTrafficConnectionBySourceId,
} from "./cloudflare-traffic-config.js";
import { buildCloudflareIngestUrlTemplate } from "./cloudflare-ingest-url.js";
import {
  getWordpressConnection,
  patchWordpressConnection,
  removeWordpressConnection,
  upsertWordpressConnection,
} from "./wordpress-config.js";
import { createWebflowConnectionStore, removeWebflowProjectConnections } from "./webflow-config.js";
import {
  getTelemetryStatus,
  holdAnonymousIdWrites,
  setTelemetryPreference,
  recordDashboardEvent,
} from "./telemetry.js";
import { createApiUsageTelemetry } from "./usage-telemetry.js";
import { sendFeedback } from "./feedback.js";
import { createUiTelemetryGate } from "./ui-telemetry-gate.js";
import { checkLatestVersionForServer, getServerUpdateStatus } from "./update-check.js";
import { resolveBuildCommit, resolveInstanceIdentity } from "./instance-identity.js";
import { JobRunner } from "./job-runner.js";
import { maybeShowActivationNotice } from './activation-notice.js'
import { executeGscSync } from "./gsc-sync.js";
import { executeGbpSync } from "./gbp-sync.js";
import {
  executeAdsSync,
  liveAdsInsightHourRange,
  accountLocalDate,
  readInsightDays,
  CAMPAIGN_INSIGHT_FIELDS,
  AD_GROUP_INSIGHT_FIELDS,
  CAMPAIGN_IN_PROGRESS_INSIGHT_FIELDS,
  AD_GROUP_IN_PROGRESS_INSIGHT_FIELDS,
} from "./ads-sync.js";
import {
  getOpenAiAdsConnection,
  upsertOpenAiAdsConnection,
  removeOpenAiAdsConnection,
} from "./ads-config.js";
import {
  OpenAiAdsCreativeTypes,
  OpenAiAdsWriteStatuses,
  activateAd,
  activateAdGroup,
  activateCampaign,
  archiveAd,
  archiveAdGroup,
  archiveCampaign,
  createAd,
  createAdGroup,
  createCampaign,
  getAd,
  getAdAccount,
  listAds,
  listAdGroups,
  listCampaigns,
  listConversionEventSettings,
  listConversionPixels,
  getAdGroup,
  getAdGroupInsights,
  getCampaign,
  getCampaignInsights,
  searchGeoLocations,
  pauseAd,
  pauseAdGroup,
  pauseCampaign,
  updateAd,
  updateAdGroup,
  updateCampaign,
  uploadImageFromUrl,
  parseLandingPageQueryStringTemplate,
  OPENAI_ADS_MAX_PAGES,
  type OpenAiAdsBiddingConfigRequest,
  type OpenAiAdsInsightRow,
  type OpenAiAdsInsightsOptions,
} from "@canonry/canonry-integration-openai-ads";
import {
  exchangeCode as exchangeGoogleOAuthCode,
  getAuthUrl as getGoogleOAuthUrl,
} from "@canonry/canonry-integration-google";
import { GOOGLE_ADS_OAUTH_SCOPE } from "@canonry/canonry-integration-google-ads";
import { GTM_READONLY_SCOPE } from "@canonry/canonry-integration-google-tag-manager";
import { executeInspectSitemap } from "./gsc-inspect-sitemap.js";
import { executeBingInspectSitemap } from "./bing-inspect-sitemap.js";
import { executeBingSync } from "./bing-sync.js";
import { runBingJob } from "./bing-job-lane.js";
import { maybeRefreshGscCoverage, runWasUserInitiated, type CoverageRefreshDeps } from "./coverage-refresh.js";
import { executeReleaseSync, syncLatestReleaseOnSchedule } from "./commoncrawl-sync.js";
import { createBacklinkExtractQueue, executeBacklinkExtract } from "./backlink-extract.js";
import { executeDiscoveryRun } from "./discovery-run.js";
import { executeSiteAudit, type SiteAuditOptions } from "./execute-site-audit.js";
import { removeOldCrawlLinks } from "./site-crawl-retention.js";
import { createAnswerFieldRecomputeQueue, type AnswerFieldRecomputeRequest } from "./answer-field-recompute.js";
import { createCompetitorAutoAliasRunner } from "./competitor-auto-alias-runner.js";
import { extractStoredAnswerAnchors } from "./stored-answer-anchors.js";
import { getBundledSkillSnapshots } from "./commands/skills.js";
import {
  DUCKDB_SPEC,
  PLUGIN_DIR,
  installDuckdb,
  isDuckdbInstalled,
  listCachedReleases as listCachedReleasesFromDisk,
  probeLatestRelease,
  pruneCachedRelease,
  readInstalledVersion,
} from "@canonry/canonry-integration-commoncrawl";
import {
  ccReleaseSyncs as ccReleaseSyncsTable,
} from "@canonry/canonry-db";
import { ProviderRegistry, type RegisteredProvider } from "./provider-registry.js";
import { batchEligibleProviderNames, providersWithUnsupportedBatch } from "./provider-batch-config.js";
import { handleRouteOutcome, outcomeAttribution, trackFeatureCompleted } from "./outcome-telemetry.js";
import { startInstallStateTelemetry } from "./install-state-telemetry.js";
import { trackTrafficIngested, trackTrafficSynced } from "./traffic-telemetry.js";
import { reportUnstartedRun } from "./sync-outcome.js";
import { registeredProviderNames } from "./provider-registration.js";
import { configuredProviderEntries, DEFAULT_CDP_QUOTA, DEFAULT_PROVIDER_QUOTA, resolveProviderQuotaPolicy } from "./provider-runtime-config.js";
import { assertProviderReloadKeepsPendingBatches } from "./provider-reload-batch-guard.js";
import { createProviderModelCatalog } from "./provider-model-catalog.js";
import { openRouterModels } from "./agent/pi-models.js";
import { SCHEDULE_SPREAD_MS, Scheduler, ensureDefaultHealthSchedule } from "./scheduler.js";
import { startSiteLivenessLoop } from "./site-liveness-loop.js";
import { startReviewDeliveryLoop } from "./review-webhook-delivery.js";
import { startUnrecognizedAgentAlertLoop } from "./unrecognized-agent-alerts.js";
import { startSentimentAlertLoop } from "./sentiment-alerts.js";
import { startTrafficReclassification } from "./traffic-reclassify.js";
import { startProviderBatchPoller } from "./provider-batch-poller.js";
import { refreshIntegration } from "./data-refresh.js";
import { RefreshQueue, type RefreshRevision } from "./refresh-queue.js";
import { refreshRevision } from "./refresh-revision.js";
import { createScheduledRefreshClient, schedulerClientOptions } from "./scheduled-refresh-client.js";
import { Notifier } from "./notifier.js";
import { IntelligenceService } from "./intelligence-service.js";
import { RunCoordinator } from "./run-coordinator.js";
import { SessionRegistry } from "./agent/session-registry.js";
import { ViewerAeroSessions } from "./agent/viewer-sessions.js";
import { buildAgentProvidersResponse, isAgentModelAvailable, resolveApiKeyFor } from "./agent/providers.js";
import { describeAgentPin } from "./agent/session.js";
import { registerMcpHttpRoutes, mcpTransportPaths, mcpHttpHealth } from "./mcp-http.js";
import { ChatGptAccounts } from "@canonry/canonry-api-routes";
import { resolveChatGptSettings } from "./chatgpt-config.js";
import { preferredChatGptModel } from "./agent/chatgpt-plan.js";
import { registerOAuthRoutes, registerOAuthAdminRoutes, cookieIsSecure, createCredentialChecker, hashSessionToken, parseCookieHeader, resolveUserSession, createUserSession, serializeUserSessionCookie, USER_SESSION_COOKIE_NAME } from "@canonry/canonry-api-routes";
import { registerAgentRoutes } from "./agent/agent-routes.js";
import {
  createRecommendationExplainer,
  createRecommendationBriefSynthesizer,
  RECOMMENDATION_BRIEF_PROMPT_VERSION,
} from "./agent/recommendation-explainer.js";
import { ApiClient } from "./client.js";
import { SnapshotService } from "./snapshot-service.js";
import { fetchSiteText } from "./site-fetch.js";
import { addLogListener, createLogger, createFastifyLogger } from "./logger.js";
import { executeResearchRun } from "./research-runner.js";
import { createGoogleMarketingRuntime } from "./google-marketing-runtime.js";
import {
  executeGoogleAdsMarketingSync,
  executeGtmMarketingSync,
} from "./google-marketing-sync.js";
import { assessConversionTrackingIntegrity } from "@canonry/canonry-intelligence";
import { PACKAGE_VERSION } from "./package-version.js";

const log = createLogger("Server");

const runtimeStartupByServer = new WeakMap<FastifyInstance, Promise<void>>();

/**
 * Wait for the scheduler and queued-work recovery that begin only after a
 * successful network bind. Fastify intentionally ignores `onListen` errors,
 * so production startup must await this explicit result before reporting the
 * server as ready.
 */
export function waitForServerRuntimeStartup(app: FastifyInstance): Promise<void> {
  const startup = runtimeStartupByServer.get(app);
  return startup ?? Promise.reject(new Error("Server runtime startup was not registered"));
}

const keylessFirstRunSetupByServer = new WeakMap<FastifyInstance, boolean>();

/**
 * Whether a direct local request may set the first dashboard password on this
 * server without the root API key (see `/session/setup`). `canonry serve`
 * reads it to tell the operator when setup will ask for the key.
 */
export function allowsKeylessFirstRunSetup(app: FastifyInstance): boolean {
  return keylessFirstRunSetupByServer.get(app) ?? false;
}

const firstRunSetupTokenByServer = new WeakMap<FastifyInstance, {
  token: string
  tokenHash: string
  consumed: boolean
}>();

/**
 * The one-time first-run setup token for this server, if one was minted (see
 * `/session/setup-token`). `canonry serve` prints it on the setup URL. Null
 * when no token exists: a password is already configured, named accounts are
 * in use, the password is disabled, or setup needs the root key.
 */
export function getFirstRunSetupToken(app: FastifyInstance): string | null {
  return firstRunSetupTokenByServer.get(app)?.token ?? null;
}

const DEFAULT_QUOTA = DEFAULT_PROVIDER_QUOTA;

const SESSION_COOKIE_NAME = "canonry_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * The model each registered provider will actually answer with: whatever this
 * instance has it configured to, else the adapter's own default. A plan run
 * freezes this, so a default that moves under a project starts a new
 * measurement series instead of quietly changing what its rows mean.
 */
function effectiveProviderModels(registry: ProviderRegistry): Record<string, string> {
  const models = Object.create(null) as Record<string, string>;
  for (const provider of registry.getAll()) {
    const model = provider.config.model ?? provider.adapter.modelRegistry.defaultModel;
    if (model) models[provider.adapter.name] = model;
  }
  return models;
}

function parseBooleanEnv(value: string | undefined): boolean | undefined {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized === "1" || normalized === "true" || normalized === "yes") return true;
  if (normalized === "0" || normalized === "false" || normalized === "no") return false;
  return undefined;
}

function parsePositiveIntegerEnv(value: string | undefined): number | undefined {
  const normalized = value?.trim();
  if (!normalized || !/^\d+$/.test(normalized)) return undefined;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function resolveDashboardRequirePassword(env: NodeJS.ProcessEnv, config: CanonryConfig): boolean {
  return parseBooleanEnv(env.CANONRY_DASHBOARD_REQUIRE_PASSWORD)
    ?? config.dashboard?.requirePassword
    ?? true;
}

function resolveDashboardShowResourceLinks(env: NodeJS.ProcessEnv, config: CanonryConfig): boolean {
  return parseBooleanEnv(env.CANONRY_DASHBOARD_SHOW_RESOURCE_LINKS)
    ?? config.dashboard?.showResourceLinks
    ?? true;
}

function resolveDashboardShowLocalAgentSetup(env: NodeJS.ProcessEnv, config: CanonryConfig): boolean {
  return parseBooleanEnv(env.CANONRY_DASHBOARD_SHOW_LOCAL_AGENT_SETUP)
    ?? config.dashboard?.showLocalAgentSetup
    ?? true;
}

function resolveDashboardManagedRunKinds(env: NodeJS.ProcessEnv, config: CanonryConfig): SchedulableRunKind[] {
  const configured = dashboardManagedRunKindsSchema.safeParse(config.dashboard?.managedRunKinds);
  if (!configured.success) {
    throw new CliError({ code: 'CONFIG_INVALID', message: 'dashboard.managedRunKinds must be a list of schedulable run kinds.' });
  }
  const integrations = dashboardManagedIntegrationKindsSchema.safeParse(config.dashboard?.managedIntegrationKinds);
  if (!integrations.success) {
    throw new CliError({ code: 'CONFIG_INVALID', message: 'dashboard.managedIntegrationKinds must list independent integration kinds.' });
  }
  const envValue = env.CANONRY_DASHBOARD_MANAGED_RUN_KINDS?.trim();
  if (envValue) {
    const parsed = dashboardManagedRunKindsSchema.safeParse(envValue.split(',').map(kind => kind.trim()));
    if (!parsed.success) {
      throw new CliError({ code: 'CONFIG_INVALID', message: 'CANONRY_DASHBOARD_MANAGED_RUN_KINDS must be a comma-separated list of schedulable run kinds.' });
    }
    return [...new Set(parsed.data)];
  }
  // Environment overrides YAML, including the deployed legacy switch. Within
  // each source the explicit list wins; an empty YAML list disables management.
  const legacyEnv = parseBooleanEnv(env.CANONRY_DASHBOARD_MANAGED_SWEEPS);
  if (legacyEnv !== undefined) return legacyEnv ? [SchedulableRunKinds['answer-visibility']] : [];
  const kinds = configured.data ?? (config.dashboard?.managedSweeps ? [SchedulableRunKinds['answer-visibility']] : []);
  return [...new Set([...kinds, ...(integrations.data ?? [])])];
}

function resolveResearchAllowViewers(env: NodeJS.ProcessEnv, config: CanonryConfig): boolean {
  return parseBooleanEnv(env.CANONRY_RESEARCH_ALLOW_VIEWERS)
    ?? config.research?.allowViewers
    ?? false;
}

function resolveResearchViewerDailyRunLimit(env: NodeJS.ProcessEnv, config: CanonryConfig): number {
  return parsePositiveIntegerEnv(env.CANONRY_RESEARCH_VIEWER_DAILY_RUN_LIMIT)
    ?? config.research?.viewerDailyRunLimit
    ?? DEFAULT_VIEWER_RESEARCH_DAILY_RUN_LIMIT;
}

function resolveDashboardShowUpdateNotification(env: NodeJS.ProcessEnv, config: CanonryConfig): boolean {
  return parseBooleanEnv(env.CANONRY_DASHBOARD_SHOW_UPDATE_NOTIFICATION)
    ?? config.dashboard?.showUpdateNotification
    ?? true;
}

type DashboardOnboardingMode = NonNullable<NonNullable<CanonryConfig['dashboard']>['onboardingMode']>;

function parseDashboardOnboardingMode(value: string | undefined): DashboardOnboardingMode | undefined {
  const normalized = value?.trim().toLowerCase();
  return normalized === 'legacy' || normalized === 'platform' || normalized === 'auto'
    ? normalized
    : undefined;
}

function resolveDashboardOnboardingMode(
  env: NodeJS.ProcessEnv,
  config: CanonryConfig,
): DashboardOnboardingMode | undefined {
  return parseDashboardOnboardingMode(env.CANONRY_ONBOARDING_MODE)
    ?? config.dashboard?.onboardingMode;
}

type DashboardBrandMark = NonNullable<NonNullable<CanonryConfig['dashboard']>['brandMark']>;

function parseDashboardBrandMark(value: string | undefined): DashboardBrandMark | undefined {
  const normalized = value?.trim().toLowerCase();
  return normalized === 'mascot' || normalized === 'icon' ? normalized : undefined;
}

function resolveDashboardBrandMark(env: NodeJS.ProcessEnv, config: CanonryConfig): DashboardBrandMark {
  return parseDashboardBrandMark(env.CANONRY_DASHBOARD_BRAND_MARK)
    ?? parseDashboardBrandMark(config.dashboard?.brandMark)
    ?? "mascot";
}

/**
 * Point the document's tab icons at the plugin icon for `brandMark: icon`.
 * Matches both the source (`/favicon.svg`) and Vite-built (`./favicon.svg`) hrefs.
 */
function withIconMarkLinks(html: string): string {
  return html
    .replace(/href="(\.?\/)favicon\.svg"/, 'href="$1canonry-icon-favicon.svg"')
    .replace(/href="(\.?\/)favicon-32\.png"/, 'href="$1canonry-icon-32.png"')
    .replace(/href="(\.?\/)apple-touch-icon\.png"/, 'href="$1canonry-icon-touch.png"');
}

/**
 * All known API adapters. Add new answer engines here. Hosted web-search
 * answer services register once, in
 * packages/provider-answer-services/src/services/index.ts.
 */
const API_ADAPTERS: ProviderAdapter[] = [
  geminiAdapter,
  openaiAdapter,
  claudeAdapter,
  localAdapter,
  perplexityAdapter,
  museAdapter,
  openrouterAdapter,
  ...answerServiceAdapters,
];

/** Route families of every known adapter (OpenRouter models, answer-service profiles). */
const PROVIDER_ROUTE_FAMILIES = routeFamiliesOf(API_ADAPTERS);

/** Settings fields, profiles and key-check behaviour, read from each answer service's descriptor. */
const ANSWER_SERVICE_CATALOG = new Map(answerServiceDescriptors.map((descriptor) => [descriptor.id, answerServiceCatalogFields(descriptor)]));

/** The adapter description api-routes validates against: model registry plus kind, routes and descriptor fields. */
function providerAdapterInfo(adapter: ProviderAdapter) {
  return {
    name: adapter.name,
    displayName: adapter.displayName,
    mode: adapter.mode,
    // An answer service takes a key only; its routes pin their profiles.
    modelConfigurable: adapter.mode === "api" && adapter.kind !== "answer-service",
    defaultModel: adapter.modelRegistry.defaultModel,
    knownModels: adapter.modelRegistry.knownModels,
    modelValidationPattern: adapter.modelRegistry.validationPattern,
    modelValidationHint: adapter.modelRegistry.validationHint,
    ...(adapter.kind ? { kind: adapter.kind } : {}),
    ...(adapter.capabilities ? { capabilities: adapter.capabilities } : {}),
    ...(adapter.routes ? { routes: adapter.routes } : {}),
    ...ANSWER_SERVICE_CATALOG.get(adapter.name),
  };
}

/** All known browser (CDP) adapters */
const BROWSER_ADAPTERS: ProviderAdapter[] = [cdpChatgptAdapter];

const adapterMap = Object.fromEntries(
  API_ADAPTERS.map((a) => [a.name, a]),
) as Record<string, ProviderAdapter>;

function summarizeProviderConfig(provider: RegisteredProvider | undefined) {
  const config = provider?.config;
  return {
    configured: Boolean(config?.apiKey || config?.baseUrl || config?.vertexProject || config?.cdpEndpoint),
    model: config?.model ?? null,
    // baseUrl is surfaced for ALL providers, not just local — gemini/openai now
    // honor a custom endpoint, so repointing one must show in the settings
    // summary AND produce an audit diff. Omitting it for API providers would let
    // an endpoint redirect (a credential-exfiltration vector on a box where the
    // provider key is the carrier) happen with no audit trail.
    baseUrl: redactUrlPrivateFields(config?.baseUrl ?? config?.cdpEndpoint)?.url ?? null,
    quota: { ...(config?.quotaPolicy ?? DEFAULT_QUOTA) },
    vertexProject: config?.vertexProject ?? null,
    vertexRegion: config?.vertexRegion ?? null,
    batch: config?.batch ?? null,
    pricing: config?.pricing ?? null,
  };
}

function providerSummaries(registry: ProviderRegistry, config: CanonryConfig, includeBrowser = false): ProviderSummaryEntryDto[] {
  return [...API_ADAPTERS, ...(includeBrowser ? BROWSER_ADAPTERS : [])].map((adapter) => ({
    name: adapter.name,
    displayName: adapter.displayName,
    keyUrl: adapter.keyUrl,
    // A gateway or answer service has no single default model, and "e.g. "
    // with nothing after it is not a hint.
    ...(adapter.modelRegistry.defaultModel ? { modelHint: `e.g. ${adapter.modelRegistry.defaultModel}` } : {}),
    model: registry.get(adapter.name)?.config.model ?? undefined,
    defaultModel: adapter.modelRegistry.defaultModel,
    configured: Boolean(registry.get(adapter.name)),
    quota: registry.get(adapter.name)?.config.quotaPolicy,
    vertexConfigured: adapter.name === ProviderNames.gemini ? Boolean(config.providers?.gemini?.vertexProject) : undefined,
    ...(adapter.kind ? { kind: adapter.kind } : {}),
  }));
}

/**
 * An install file's identity for the provider reload check: its resolved
 * directory plus its file name. The file itself is not resolved, because the
 * atomic config write replaces a symlinked config.yaml with a regular file and
 * the same install must still match afterwards.
 */
function runtimePathIdentity(runtimePath: string): string {
  if (runtimePath === ':memory:') return runtimePath;
  const resolved = path.resolve(runtimePath);
  let directory = path.dirname(resolved);
  try { directory = fs.realpathSync(directory); } catch { /* a missing directory keeps its lexical path */ }
  return path.join(directory, path.basename(resolved));
}

// Dashboard password storage uses scrypt (salted, slow KDF) — not plain
// SHA-256. Bearer tokens still hash with SHA-256 (`hashApiKey` from
// `@canonry/canonry-api-routes`) because those are 128-bit random `cnry_…`
// tokens (no brute-force exposure on a 64-hex hash). Dashboard passwords are
// user-chosen and may be reused from elsewhere, so a leaked `config.yaml`
// must not be trivially cracked against a wordlist.
//
// Stored format: `scrypt$1$<base64-salt>$<base64-hash>`. The version field
// (`1`) lets future code rotate to a stronger KDF without breaking existing
// installs. Legacy 64-hex SHA-256 hashes are still accepted at login time
// (see `verifyDashboardPassword`); when one matches, the caller writes the
// fresh scrypt-format hash back into the config so the next login no longer
// needs the legacy fallback.
const DASHBOARD_SCRYPT_KEYLEN = 64;
const DASHBOARD_SCRYPT_COST = 1 << 15; // N=32768 — ~80ms on a modern laptop
// Node's default scrypt `maxmem` is 32 MiB which is exactly at the boundary
// for our chosen N (128 * 32768 * 8 ≈ 32 MiB). Bump to 64 MiB to leave
// headroom and keep the derivation comfortably within the limit.
const DASHBOARD_SCRYPT_MAXMEM = 64 * 1024 * 1024;

function scryptAsync(
  password: string,
  salt: Buffer,
  keylen: number,
  options: crypto.ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

async function hashDashboardPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password, salt, DASHBOARD_SCRYPT_KEYLEN, {
    N: DASHBOARD_SCRYPT_COST,
    maxmem: DASHBOARD_SCRYPT_MAXMEM,
  });
  return `scrypt$1$${salt.toString("base64")}$${derived.toString("base64")}`;
}

interface DashboardPasswordVerifyResult {
  ok: boolean;
  needsRehash: boolean;
}

async function verifyDashboardPassword(
  password: string,
  storedHash: string,
): Promise<DashboardPasswordVerifyResult> {
  // New format: scrypt with salt.
  if (storedHash.startsWith("scrypt$1$")) {
    const parts = storedHash.split("$");
    if (parts.length !== 4) return { ok: false, needsRehash: false };
    const saltB64 = parts[2];
    const hashB64 = parts[3];
    if (!saltB64 || !hashB64) return { ok: false, needsRehash: false };
    let salt: Buffer;
    let expected: Buffer;
    try {
      salt = Buffer.from(saltB64, "base64");
      expected = Buffer.from(hashB64, "base64");
    } catch {
      return { ok: false, needsRehash: false };
    }
    const derived = await scryptAsync(password, salt, expected.length, {
      N: DASHBOARD_SCRYPT_COST,
      maxmem: DASHBOARD_SCRYPT_MAXMEM,
    });
    if (derived.length !== expected.length)
      return { ok: false, needsRehash: false };
    return {
      ok: crypto.timingSafeEqual(derived, expected),
      needsRehash: false,
    };
  }

  // Legacy SHA-256 hex format — accept once for migration, then rehash.
  if (/^[a-f0-9]{64}$/i.test(storedHash)) {
    const candidate = Buffer.from(hashApiKey(password), "hex");
    const expected = Buffer.from(storedHash, "hex");
    if (candidate.length !== expected.length)
      return { ok: false, needsRehash: false };
    const ok = crypto.timingSafeEqual(candidate, expected);
    return { ok, needsRehash: ok };
  }

  return { ok: false, needsRehash: false };
}

function serializeSessionCookie(opts: {
  name: string;
  value: string | null;
  path: string;
  secure: boolean;
  ttlMs: number;
}): string {
  const parts = [
    `${opts.name}=${opts.value ? encodeURIComponent(opts.value) : ""}`,
    `Path=${opts.path}`,
    "HttpOnly",
    "SameSite=Lax",
  ];

  if (opts.value) {
    parts.push(`Max-Age=${Math.floor(opts.ttlMs / 1000)}`);
  } else {
    parts.push("Max-Age=0");
  }

  if (opts.secure) {
    parts.push("Secure");
  }

  return parts.join("; ");
}

/**
 * One-time migration: persist Google OAuth tokens and GA4 service account keys
 * extracted from the legacy DB columns into config.yaml. Skips any connection
 * that already exists in config to avoid overwriting refreshed tokens.
 *
 * Pair with `extractLegacyCredentials(db)` + `dropLegacyCredentialColumns(db)`
 * from `@canonry/canonry-db`: extract first, call this, and only drop the columns
 * once this returns — a failed config write must be retryable on next boot.
 */
export function applyLegacyCredentials(
  rows: LegacyCredentialRows,
  config: CanonryConfig,
  persistConfigPatch: (patch: Partial<CanonryConfig>) => void = saveConfigPatch,
): void {
  let migratedGoogle = 0;
  for (const row of rows.google) {
    const existing = getGoogleConnection(
      config,
      row.domain,
      row.connectionType,
    );
    if (existing?.refreshToken) continue;
    upsertGoogleConnection(config, {
      domain: row.domain,
      connectionType: row.connectionType,
      propertyId: row.propertyId,
      sitemapUrl: row.sitemapUrl,
      accessToken: row.accessToken ?? undefined,
      refreshToken: row.refreshToken,
      tokenExpiresAt: row.tokenExpiresAt,
      scopes: row.scopes,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
    migratedGoogle++;
  }
  if (migratedGoogle > 0) {
    persistConfigPatch({ google: config.google });
    log.info("credentials.migrated", { type: "google", count: migratedGoogle });
  }

  let migratedGa4 = 0;
  for (const row of rows.ga4) {
    const existing = getGa4Connection(config, row.projectName);
    if (existing?.privateKey) continue;
    upsertGa4Connection(config, {
      projectName: row.projectName,
      propertyId: row.propertyId,
      clientEmail: row.clientEmail,
      privateKey: row.privateKey,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
    migratedGa4++;
  }
  if (migratedGa4 > 0) {
    persistConfigPatch({ ga4: config.ga4 });
    log.info("credentials.migrated", { type: "ga4", count: migratedGa4 });
  }
}

/**
 * Whether a connection's peer address is loopback. Unlike a bind host, a
 * missing address or a name is never loopback here: this reads what the
 * kernel reported for an accepted socket.
 */
function isLoopbackPeerAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = address
    .toLowerCase()
    .replace(/^::ffff:(?=\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$)/, "");
  return isIP(normalized) !== 0 && isLoopbackBindHost(normalized);
}

/**
 * Whether a request looks like it came straight from a process on this
 * machine: it speaks HTTP/1.1, the socket peer is loopback, no proxy header is
 * present, and Host names this machine (`localhost` or a loopback literal).
 * Reads the raw socket and raw headers, never `request.ip` or
 * `request.hostname`, which a configured `trustProxy` rewrites from headers.
 *
 * nginx talks HTTP/1.0 to its upstream unless `proxy_http_version` says
 * otherwise, and a bare `proxy_pass http://127.0.0.1:4100;` also sets Host to
 * that upstream and adds no forwarding header. Browsers, curl, and Node's
 * fetch speak HTTP/1.1 to a plain-HTTP server, so only HTTP/1.1 counts.
 *
 * The client chooses Host, so this proves nothing about a proxy or TCP
 * forwarder on the same host that speaks HTTP/1.1 and adds no forwarding
 * header: it hands a remote visitor's `Host: localhost` over loopback. Callers
 * also require a loopback bind whose config names no other way in
 * (`configuresExternalAccess`).
 */
function isDirectLocalRequest(request: FastifyRequest): boolean {
  if (request.raw.httpVersion !== "1.1") return false;
  if (!isLoopbackPeerAddress(request.raw.socket.remoteAddress)) return false;
  if (hasProxyHeaders(request)) return false;
  const host = request.headers.host;
  if (!host) return false;
  let hostname: string;
  try {
    hostname = new URL(`http://${host}`).hostname;
  } catch {
    return false;
  }
  return hostname !== "" && isLoopbackBindHost(hostname);
}

/**
 * Whether config declares a way to reach this server other than a direct local
 * connection: a trusted proxy (`CANONRY_TRUST_PROXY`), a base path (a prefix
 * that a reverse proxy forwards), or an `apiUrl` or `publicUrl` whose hostname
 * is not loopback. A URL that does not parse counts as external, so a typo
 * cannot turn keyless setup back on.
 */
function configuresExternalAccess(
  trustProxy: boolean | number | string[],
  basePath: string | undefined,
  ...configuredUrls: (string | undefined)[]
): boolean {
  if (trustProxy !== false || basePath !== undefined) return true;
  return configuredUrls.some((configuredUrl) => {
    const value = configuredUrl?.trim();
    if (!value) return false;
    try {
      const { hostname } = new URL(value);
      return hostname === "" || !isLoopbackBindHost(hostname);
    } catch {
      return true;
    }
  });
}

/**
 * Whether a request Host header value is expected for this server.
 * IP literals cannot be DNS-rebound. DNS names must be explicitly configured.
 */
function isAllowedHost(host: string, allowedHosts: Set<string>): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return allowedHosts.has(normalized) || isIP(normalized) !== 0;
}

/**
 * Build the Host allowlist for DNS rebinding defense (#1177).
 */
function buildAllowedHosts(
  bindHost: string | undefined,
  ...configuredUrls: (string | undefined)[]
): Set<string> {
  const allowed = new Set<string>(["localhost", BING_LOCAL_HOST, "127.0.0.1", "::1"]);
  if (bindHost) {
    const normalized = bindHost.trim().toLowerCase().replace(/^\[|\]$/g, "");
    if (normalized && !isLoopbackBindHost(normalized)) {
      allowed.add(normalized);
    }
  }
  for (const configuredUrl of configuredUrls) {
    if (!configuredUrl) continue;
    try {
      const url = new URL(configuredUrl.trim());
      if (url.hostname) allowed.add(url.hostname.toLowerCase().replace(/^\[|\]$/g, ""));
    } catch {
      // Malformed URLs cannot add an allowed hostname.
    }
  }
  return allowed;
}

export function resolveGooglePublicUrl(
  config: Pick<CanonryConfig, "apiUrl" | "publicUrl" | "port">,
  basePath?: string,
): string | undefined {
  const configured = config.publicUrl?.trim();
  if (configured) return configured;

  try {
    const url = new URL(config.apiUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (!isLoopbackBindHost(url.hostname)) return undefined;

    const port = config.port && config.port > 0 ? String(config.port) : url.port;
    if (port === "0") return undefined;

    const pathFromApiUrl =
      url.pathname && url.pathname !== "/" ? url.pathname.replace(/\/$/, "") : "";
    const pathFromBasePath = basePath ? basePath.replace(/\/$/, "") : "";
    const pathSuffix = pathFromApiUrl || pathFromBasePath;
    const portSuffix = port ? `:${port}` : "";

    return `${url.protocol}//localhost${portSuffix}${pathSuffix}`;
  } catch {
    return undefined;
  }
}

function cloneGoogleAdsConfig(config: CanonryConfig['googleAds']): CanonryConfig['googleAds'] {
  if (!config) return undefined
  return {
    ...config,
    ...(config.connections === undefined
      ? {}
      : {
          connections: config.connections.map(connection => ({
            ...connection,
            ...(connection.scopes === undefined ? {} : { scopes: [...connection.scopes] }),
          })),
        }),
  }
}

function cloneGtmConfig(config: CanonryConfig['gtm']): CanonryConfig['gtm'] {
  if (!config) return undefined
  return {
    ...config,
    ...(config.connections === undefined
      ? {}
      : {
          connections: config.connections.map(connection => ({
            ...connection,
            ...(connection.scopes === undefined ? {} : { scopes: [...connection.scopes] }),
          })),
        }),
  }
}

/**
 * Private OAuth credentials live outside SQLite. Keep a config snapshot around
 * each mutation so a failed config persistence cannot leave the live process
 * believing a connect or disconnect completed when the durable config did not.
 */
export function createGoogleMarketingConfigCredentialStore(input: {
  config: CanonryConfig
  saveConfigPatch?: (patch: Partial<CanonryConfig>) => void
  env?: NodeJS.ProcessEnv
  randomUUID?: () => string
}) {
  const persistConfigPatch = input.saveConfigPatch ?? saveConfigPatch
  const env = input.env ?? process.env
  const randomUUID = input.randomUUID ?? crypto.randomUUID
  const snapshot = () => ({
    googleAds: cloneGoogleAdsConfig(input.config.googleAds),
    gtm: cloneGtmConfig(input.config.gtm),
  })
  const restore = (previous: ReturnType<typeof snapshot>) => {
    input.config.googleAds = previous.googleAds
    input.config.gtm = previous.gtm
  }

  return {
    hasGoogleAdsDeveloperToken: () => Boolean(
      env.GOOGLE_ADS_DEVELOPER_TOKEN?.trim()
      || getGoogleAdsAuthConfig(input.config).developerToken?.trim(),
    ),
    get: (project: { id: string; name: string }, provider: 'google-ads' | 'gtm') => {
      if (provider === GoogleMarketingProviders['google-ads']) {
        const connection = getGoogleAdsConnection(input.config, project.id)
        if (!connection) return undefined
        return {
          accessToken: connection.accessToken ?? null,
          refreshToken: connection.refreshToken ?? null,
          expiresAt: connection.tokenExpiresAt ?? null,
          scopes: connection.scopes ?? [],
          developerToken: getGoogleAdsAuthConfig(input.config).developerToken ?? null,
          createdAt: connection.createdAt,
          updatedAt: connection.updatedAt,
        }
      }
      const connection = getGtmConnection(input.config, project.id)
      if (!connection) return undefined
      return {
        accessToken: connection.accessToken ?? null,
        refreshToken: connection.refreshToken ?? null,
        expiresAt: connection.tokenExpiresAt ?? null,
        scopes: connection.scopes ?? [],
        createdAt: connection.createdAt,
        updatedAt: connection.updatedAt,
      }
    },
    upsert: (
      project: { id: string; name: string },
      provider: 'google-ads' | 'gtm',
      credential: {
        accessToken: string | null
        refreshToken?: string | null
        expiresAt?: string | null
        scopes: string[]
        developerToken?: string | null
        createdAt: string
        updatedAt: string
      },
    ): (() => void) => {
      const previous = snapshot()
      try {
        if (provider === GoogleMarketingProviders['google-ads']) {
          if (credential.developerToken) {
            setGoogleAdsAuthConfig(input.config, { developerToken: credential.developerToken })
          }
          upsertGoogleAdsConnection(input.config, {
            projectId: project.id,
            projectName: project.name,
            credentialGeneration: randomUUID(),
            ...(credential.accessToken ? { accessToken: credential.accessToken } : {}),
            refreshToken: credential.refreshToken ?? null,
            tokenExpiresAt: credential.expiresAt ?? null,
            scopes: credential.scopes,
            createdAt: credential.createdAt,
            updatedAt: credential.updatedAt,
          })
        } else {
          upsertGtmConnection(input.config, {
            projectId: project.id,
            projectName: project.name,
            credentialGeneration: randomUUID(),
            ...(credential.accessToken ? { accessToken: credential.accessToken } : {}),
            refreshToken: credential.refreshToken ?? null,
            tokenExpiresAt: credential.expiresAt ?? null,
            scopes: credential.scopes,
            createdAt: credential.createdAt,
            updatedAt: credential.updatedAt,
          })
        }
        persistConfigPatch(input.config)
      } catch (error) {
        restore(previous)
        throw error
      }

      // OAuth persists this private state before its public metadata row. The
      // route calls this compensator if that following SQLite transaction
      // cannot commit.
      return () => {
        restore(previous)
        persistConfigPatch(input.config)
      }
    },
    delete: (project: { id: string; name: string }, provider: 'google-ads' | 'gtm') => {
      const previous = snapshot()
      const removed = provider === GoogleMarketingProviders['google-ads']
        ? removeGoogleAdsConnection(input.config, project.id)
        : removeGtmConnection(input.config, project.id)
      if (!removed) return false
      try {
        persistConfigPatch(input.config)
      } catch (error) {
        restore(previous)
        throw error
      }
      return true
    },
  }
}

export async function createServer(opts: {
  config: CanonryConfig;
  /**
   * The config.yaml `config` was loaded from. Defaults to the file
   * `loadConfig()` read it from, so `createServer({ config: loadConfig() })`
   * keeps saving there; `canonry serve` also passes it explicitly. Config
   * changes the server makes (credentials, settings, the first-run dashboard
   * password, refreshed tokens) are written there, and provider reloads read
   * it. A config built in memory has no file: the server keeps those changes
   * in memory and never writes a config file, so a test or development server
   * cannot overwrite the operator's config.yaml.
   */
  configPath?: string;
  db: DatabaseClient;
  /**
   * Install secret for AI visitor journey keys, resolved by `canonry serve`
   * (see resolveJourneyKeySecret). Absent: journeys are not recorded.
   */
  journeyKeySecret?: string;
  open?: boolean;
  logger?: boolean;
  /**
   * The network interface the server will bind to (from `canonry serve`).
   * Used to gate the first-run dashboard password setup: only on a loopback
   * bind, and only while config names no other way in
   * (`configuresExternalAccess`), can a direct local request (see
   * `isDirectLocalRequest`) claim the initial password without the root API
   * key. On a non-loopback bind (`0.0.0.0`, a LAN IP) every setup request must
   * present the root key, so a remote first visitor cannot mint a standing
   * full-access credential.
   * Defaults to loopback when unset (programmatic/test callers).
   */
  host?: string;
  /**
   * Override for the directory the pre-built SPA is served from. Defaults to
   * the package's bundled `assets/` (resolved from `import.meta.url`). Exposed
   * so tests can point at a temp dir containing a fixture `index.html` and
   * assert the injected config + framing header on the served document.
   */
  assetsDir?: string;
  /** Live user-global native Canonry plugin state for agent-skills doctor checks. */
  getAgentPluginState?: () => AgentPluginState;
  /**
   * How far scheduled background work may start after its cron minute (see
   * `SCHEDULE_SPREAD_MS`, the default). 0 starts it on the minute, for a host
   * that fires schedules by hand and needs the run to follow at once.
   */
  scheduleSpreadMs?: number;
}): Promise<FastifyInstance> {
  // The file this server's config came from, if any.
  const configSourcePath = opts.configPath ?? loadedConfigPath(opts.config);
  // The config.yaml this server reads back (provider reloads, SEO settings).
  const runtimeConfigPath = path.resolve(configSourcePath ?? getConfigPath());
  const runtimeConfigIdentity = runtimePathIdentity(runtimeConfigPath);
  // Config changes are written only to the file the config came from.
  // `saveConfigPatch` on its own writes `getConfigPath()`, the operator's
  // config.yaml, so every write below goes through `persistConfigPatch`; a
  // config built in memory keeps its changes in memory.
  const persistedConfigPath = configSourcePath === undefined ? undefined : runtimeConfigPath;
  const persistConfigPatch = (
    patch: Partial<CanonryConfig>,
    options: Omit<NonNullable<Parameters<typeof saveConfigPatch>[1]>, "configPath"> = {},
  ): void => {
    if (persistedConfigPath !== undefined) saveConfigPatch(patch, { ...options, configPath: persistedConfigPath });
  };
  // Install-wide preferences (telemetry, the activation notice) live in the
  // default config.yaml, so only a server running from that file changes them.
  const ownsDefaultConfig = persistedConfigPath !== undefined
    && runtimeConfigIdentity === runtimePathIdentity(getConfigPath());
  // The index-coverage refresh that follows a sync can refresh the GSC token too.
  const coverageRefreshDeps: CoverageRefreshDeps = {
    executeInspectSitemap: (db, runId, projectId, inspectOpts) =>
      executeInspectSitemap(db, runId, projectId, { ...inspectOpts, saveConfigPatch: persistConfigPatch }),
  };
  const runtimeDatabasePath = opts.config.database;
  const runtimeDatabaseIdentity = runtimePathIdentity(runtimeDatabasePath);
  const embed = resolveEmbedConfig(process.env, opts.config);
  const operatorApiKeyIds = resolveOperatorApiKeyIds(process.env);
  const dashboardManagedRunKinds = resolveDashboardManagedRunKinds(process.env, opts.config);
  // Split hand-edited lists in the server's own file before older clients connect.
  if (persistedConfigPath && opts.config.dashboard?.managedRunKinds?.some(isIndependentRefreshKind)) {
    try {
      const file = fs.lstatSync(persistedConfigPath, { throwIfNoEntry: false });
      if (file?.isFile() && (file.mode & 0o222) !== 0) persistConfigPatch({});
    } catch (error) {
      log.warn("dashboard.config-migration-failed", {
        msg: "For older clients, move independent timers to dashboard.managedIntegrationKinds.",
        error: describeError(error),
      });
    }
  }
  const operationalLogs = new OperationalLogStore(opts.db, {
    retention: opts.config.database === ':memory:' ? 'process' : 'durable',
  });
  const logger = createFastifyLogger({ enabled: opts.logger !== false, module: 'Server' });

  // Which hops in front of this server may be believed about who is calling.
  // Everything that budgets per caller — the sign-in limiter above all — reads
  // `request.ip`, and behind an unconfigured proxy that is the PROXY for
  // everybody, collapsing every caller into one shared bucket. Unset means
  // trust nothing, which is right for the default localhost bind; an operator
  // behind an edge proxy sets CANONRY_TRUST_PROXY to the
  // proxy's address.
  const trustProxy = resolveTrustProxy(process.env.CANONRY_TRUST_PROXY);
  const app = Fastify({
    loggerInstance: logger,
    genReqId: () => crypto.randomUUID(),
    trustProxy,
  });
  registerResponseCompression(app);
  // Telemetry saves the install ID in the default config.yaml when it first
  // sends an event; a server built from any other config must not.
  if (!ownsDefaultConfig) {
    const releaseAnonymousIdWrites = holdAnonymousIdWrites();
    app.addHook("onClose", async () => { releaseAnonymousIdWrites(); });
  }
  // DNS rebinding defense (#1177). A page the operator visits can make the
  // browser resolve an attacker domain to 127.0.0.1 after TTL expiry, at which
  // point the request is same-origin and CORS is never consulted. The browser
  // always sets Host from the URL, so rejecting unexpected Host values stops
  // the attack. This mirrors webpack-dev-server's allowedHosts.
  const allowedHosts = buildAllowedHosts(opts.host, opts.config.apiUrl, opts.config.publicUrl);
  const embedAllowedOrigins = new Set(
    (embed.allowedOrigins ?? []).map((o) => {
      try {
        return new URL(o).origin;
      } catch {
        return null;
      }
    }).filter((h): h is string => h !== null)
  );
  app.addHook("onRequest", async (req, reply) => {
    const reject = (message: string) => {
      const error = forbidden(message);
      return reply.status(error.statusCode).send(error.toJSON());
    };
    const rawHostHeader = req.headers.host?.toLowerCase() ?? "";
    let requestUrl: URL;
    try {
      requestUrl = new URL(`http://${rawHostHeader}`);
    } catch {
      return reject("Unexpected Host header");
    }
    if (!isAllowedHost(requestUrl.hostname, allowedHosts)) {
      return reject("Unexpected Host header");
    }
    const origin = req.headers.origin;
    if (origin) {
      let originUrl: URL;
      try {
        originUrl = new URL(origin);
      } catch {
        return reject("Invalid Origin header");
      }
      const requestHost = req.headers.host?.toLowerCase() ?? "";
      if (originUrl.host !== requestHost && !embedAllowedOrigins.has(originUrl.origin)) {
        return reject("Cross-origin request refused");
      }
    }
  });

  // Build provider registry from config (with legacy field migration)
  const registry = new ProviderRegistry();
  const providers = opts.config.providers ?? {};

  // Migrate legacy geminiApiKey if providers.gemini is not set
  if (opts.config.geminiApiKey && !providers.gemini) {
    providers.gemini = {
      apiKey: opts.config.geminiApiKey,
      model: opts.config.geminiModel,
      quota: opts.config.geminiQuota,
    };
  }
  opts.config.providers = providers;

  // One-time upgrade for pre-1.45.1 installs. Order is load-bearing: extract
  // into memory, persist to config.yaml, and only then drop the legacy columns.
  // Dropping before a successful config write would lose credentials if the
  // disk write fails. Best-effort — any failure is logged and retried next
  // boot rather than blocking server startup. A server without a config file
  // has nowhere durable to put them, so it leaves the columns alone.
  if (persistedConfigPath !== undefined) {
    try {
      const legacyRows = extractLegacyCredentials(opts.db);
      applyLegacyCredentials(legacyRows, opts.config, persistConfigPatch);
      dropLegacyCredentialColumns(opts.db);
    } catch (err) {
      log.warn("credentials.migration.failed", {
        error: describeError(err),
      });
    }
  }

  log.info("providers.configured", {
    providers: registeredProviderNames({ providers, cdp: opts.config.cdp }),
  });

  registry.replace(configuredProviderEntries(opts.config, API_ADAPTERS, cdpChatgptAdapter));

  // Batch is opt-in per provider and only real where the adapter has a batch
  // API. Say so once at boot rather than silently running sync forever.
  for (const name of providersWithUnsupportedBatch(providers, (provider) => adapterMap[provider])) {
    log.warn("provider.batch.unsupported", {
      provider: name,
      message: `providers.${name}.batch.enabled is true, but the ${name} adapter has no batch API; its sweeps run sync.`,
    });
  }

  const port = opts.config.port ?? 4100;
  const serverUrl = `http://localhost:${port}`;

  const jobRunner = new JobRunner(opts.db, registry, {
    // The one-time first-sweep thank-you. Lives on the serve console because
    // runs execute here, including the foreground serve that init hands off
    // to. TTY-gated inside, so supervised deployments never see it. It marks
    // the default config.yaml, so only the server running from it asks.
    ...(ownsDefaultConfig ? { onFirstActivation: () => maybeShowActivationNotice() } : {}),
  });
  // Stale-run recovery is deferred to the `onListen` hook below so a second
  // instance that fails to bind with EADDRINUSE cannot corrupt runs belonging
  // to the already-listening server.
  const seoRuntime = new SeoRuntime(opts.db, () => loadConfig(runtimeConfigPath), () => {
    const stat = fs.statSync(runtimeConfigPath, { bigint: true });
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  });
  // Local canonry serve runs on the operator's machine, where pointing a
  // webhook at localhost (Discord test container, Pipedream-mock dev server,
  // etc.) is a legitimate workflow. Default to allowing it for the local
  // installer; cloud deployments (apps/api) never set `allowLoopbackWebhooks`
  // and keep the secure default of `false`. Override with
  // CANONRY_ALLOW_LOOPBACK_WEBHOOKS=0. Scheduled delivery (the Notifier) reads
  // the same value as webhook create/test (api-routes), so a hook that was
  // accepted is not refused later when an event fires.
  const allowLoopbackWebhooks = process.env.CANONRY_ALLOW_LOOPBACK_WEBHOOKS !== "0";
  // Read on every use, so a config.yaml change applies without a restart.
  const sentimentInstall = () => { const configuration = loadSentimentInstallConfig(); return { ...sentimentInstallReadiness(configuration), model: configuration.model, provider: configuration.provider }; };
  const notifier = new Notifier(opts.db, serverUrl, { allowLoopbackWebhooks, sentimentInstall });
  const intelligenceService = new IntelligenceService(opts.db);
  // Build the Aero ApiClient from the in-memory server config rather than
  // loadConfig() so tests that set CANONRY_CONFIG_DIR after spawning the
  // server don't fail at construction time.
  const aeroClient = new ApiClient(opts.config.apiUrl, opts.config.apiKey, {
    skipProbe: true,
    surface: "aero",
  });
  // The scheduler callbacks below (data-refresh, traffic, doctor, backlinks)
  // are server automation, not Aero, so they get their own client without the
  // `aero` usage label. Otherwise every scheduled sync would be reported as
  // `api.request` agent traffic and spend the per-process telemetry budget
  // that real agent requests need. Usage telemetry skips them like the CLI;
  // the jobs report through their own events (`traffic.synced`, ...). The
  // `system` label lets outcome telemetry report this work as scheduled.
  const schedulerClient = new ApiClient(opts.config.apiUrl, opts.config.apiKey, schedulerClientOptions);
  const getRefreshRevision: RefreshRevision = (projectId, kind, domain) =>
    refreshRevision(opts.db, projectId, kind, domain, opts.config);
  const refreshQueue: RefreshQueue = new RefreshQueue(opts.db, getRefreshRevision, (name, kind, now) =>
    refreshIntegration(refreshClient, name, kind, now, () => refreshQueue.requeued()), opts.config);
  // Releases the backlinks schedule asked POST /backlinks/syncs for, so the
  // release sync that request starts reports a scheduled trigger.
  const scheduledBacklinkReleases = new Set<string>();
  const scheduledSyncClaims = new Set<string>();
  const claimScheduledSync = (projectName: string, kind: RunKind, sourceId?: string): boolean =>
    kind === RunKinds["traffic-sync"]
      ? scheduledSyncClaims.delete(syncRunClaimKey(projectName, kind, sourceId))
      : refreshQueue.claim(projectName, kind);
  // Built-in Aero agent kill-switch. When disabled (config `agent.mode:
  // 'disabled'` or env CANONRY_AGENT_DISABLED=1) we skip the SessionRegistry,
  // the proactive wake on run completion, and the interactive agent routes —
  // the data/intelligence/notification pipeline is unaffected.
  const agentEnabled = resolveAgentEnabled(process.env, opts.config);
  // Prompt-only Aero (config `agent.mode: 'prompt-only'` or env
  // CANONRY_AGENT_PROMPT_ONLY=1): every interactive surface stays, and only the
  // proactive wake below is removed. Passed to the registry as well as checked
  // here, because a follow-up persisted under an earlier mode would otherwise
  // ride along on the next interactive turn.
  const agentProactive = resolveAgentProactiveEnabled(process.env, opts.config);
  const sessionRegistry = agentEnabled
    ? new SessionRegistry({
        db: opts.db,
        client: aeroClient,
        config: opts.config,
        proactive: agentProactive,
        managedSweeps: dashboardManagedRunKinds.includes(SchedulableRunKinds['answer-visibility']),
      })
    : undefined;
  // Sign in with ChatGPT (config `chatgpt`). One instance for the whole
  // process, shared by the sign-in routes and viewer Aero, so concurrent
  // turns share a single plan-token refresh. Settings are read per call.
  const chatgptAccounts = new ChatGptAccounts({
    db: opts.db,
    settings: () => resolveChatGptSettings(opts.config),
  });
  if (opts.config.chatgpt && (opts.config.chatgpt.signIn || opts.config.chatgpt.planUsage) && !resolveChatGptSettings(opts.config)) {
    log.warn("chatgpt.disabled", {
      reason: "Sign in with ChatGPT needs chatgpt.clientId and an HTTPS publicUrl; it stays off until both are set.",
    });
  }
  // Viewer Aero is its own lane (see viewer-sessions.ts), built only on an
  // explicit opt-in. Absent, the agent routes stay administrator-only.
  const agentAllowViewers = agentEnabled && resolveAgentAllowViewers(process.env, opts.config);
  const viewerAeroSessions = agentAllowViewers
    ? new ViewerAeroSessions({
        db: opts.db,
        config: opts.config,
        selfApiUrl: opts.config.apiUrl,
        managedSweeps: dashboardManagedRunKinds.includes(SchedulableRunKinds['answer-visibility']),
        chatgpt: chatgptAccounts,
      })
    : undefined;

  const runCoordinator = new RunCoordinator(
    opts.db,
    notifier,
    intelligenceService,
    (runId, projectId, result) =>
      notifier.dispatchInsightWebhooks(runId, projectId, result),
    async (ctx) => {
      // Aero kill-switch: never wake the agent on run completion when disabled.
      if (!sessionRegistry) return;
      // Prompt-only: Aero answers when asked and never starts a turn itself.
      // Returning here also avoids composing a message nobody will read.
      if (!agentProactive) return;
      const project = opts.db
        .select({ name: projects.name })
        .from(projects)
        .where(eq(projects.id, ctx.projectId))
        .get();
      if (!project) return;

      let content: string;
      if (ctx.kind === RunKinds["aeo-discover-probe"]) {
        if (ctx.status === "failed") {
          content =
            `[system] Discovery run ${ctx.runId} failed for project ${project.name}: ${ctx.error ?? "unknown error"}. ` +
            `Surface a one-line diagnosis and a suggested next step.`;
        } else {
          const top =
            ctx.topCompetitors
              .map((c) => `${c.domain}(${c.hits})`)
              .join(", ") || "none";
          content =
            `[system] Discovery run ${ctx.runId} completed for project ${project.name} (session ${ctx.sessionId}). ` +
            `Buckets — cited:${ctx.buckets.cited}, wasted-surface:${ctx.buckets["wasted-surface"]}, aspirational:${ctx.buckets.aspirational} ` +
            `(${ctx.probeCount} probes; seed provider: ${ctx.seedProvider ?? "unknown"}). Top recurring competitor domains: ${top}. ` +
            `Use canonry_discover_session_get to pull per-query buckets and call out cited + aspirational findings worth promoting. Keep it tight.`;
        }
      } else {
        content =
          `[system] Run ${ctx.runId} completed for project ${project.name}. ` +
          `${ctx.insightCount} insights generated (${ctx.criticalOrHigh} critical/high). ` +
          `Use canonry_run_get to inspect the run and canonry_insights_list to review new findings. ` +
          `Surface anything notable briefly — skip chit-chat.`;
      }

      sessionRegistry.queueFollowUp(project.name, {
        role: "user",
        content,
        timestamp: Date.now(),
      });
      // Fire-and-forget drain — the registry logs drain errors internally.
      void sessionRegistry.drainNow(project.name);
    },
  );
  jobRunner.onRunCompleted = (runId, projectId, opts) =>
    opts ? runCoordinator.onRunCompleted(runId, projectId, opts) : runCoordinator.onRunCompleted(runId, projectId);
  const snapshotService = new SnapshotService(registry);

  // Google Ads and Tag Manager share one private OAuth/config boundary while
  // remaining separate public integrations. Provider reads are bounded inside
  // this runtime; only its typed, redacted snapshots cross into SQLite.
  const liveProjectIds = new Set(
    opts.db.select({ id: projects.id }).from(projects).all().map((project) => project.id),
  );
  const removedGoogleMarketingCredentials =
    removeLegacyGoogleAdsConnections(opts.config)
    + removeLegacyGtmConnections(opts.config)
    + removeOrphanedGoogleAdsConnections(opts.config, liveProjectIds)
    + removeOrphanedGtmConnections(opts.config, liveProjectIds);
  const removedWebflowCredentials = removeWebflowProjectConnections(opts.config, projectId => !liveProjectIds.has(projectId));
  if (removedGoogleMarketingCredentials > 0 || removedWebflowCredentials) {
    persistConfigPatch({
      ...(removedGoogleMarketingCredentials > 0 ? { googleAds: opts.config.googleAds, gtm: opts.config.gtm } : {}),
      ...(removedWebflowCredentials ? { webflow: opts.config.webflow } : {}),
    });
  }
  const googleMarketingRuntime = createGoogleMarketingRuntime({
    config: opts.config,
    saveConfigPatch: persistConfigPatch,
  });
  const googleMarketingCredentialStore = createGoogleMarketingConfigCredentialStore({
    config: opts.config,
    saveConfigPatch: persistConfigPatch,
  });

  const webAnalyticsCredentialStore = createWebAnalyticsCredentialStore(
    opts.config,
    (patch, expectedWebAnalytics) => persistConfigPatch(patch, { expectedWebAnalytics }),
    persistedConfigPath,
  );
  const socialStatsCredentialStore = createSocialStatsCredentialStore(
    opts.config,
    patch => persistConfigPatch(patch, { editsSocialStats: true }),
    persistedConfigPath,
  );
  const prepareProjectCredentialDelete = (projectId: string): (() => void) | undefined => {
    // Persist removal before deleting the SQLite project. If the transaction
    // fails, restore the credentials; if restoration cannot be saved, keep
    // them out of memory to match the saved config.
    const previousGoogleAdsConnections = opts.config.googleAds?.connections;
    const previousGtmConnections = opts.config.gtm?.connections;
    const previousWebflow = opts.config.webflow;
    if (opts.config.indexnow || (persistedConfigPath && fs.existsSync(persistedConfigPath))) {
      refreshIndexNowKeys(opts.config, persistedConfigPath);
    }
    const previousIndexNow = opts.config.indexnow;
    const undoWebAnalytics = webAnalyticsCredentialStore.prepareProjectDelete(projectId);
    let undoSocialStats: (() => void) | undefined;
    try {
      undoSocialStats = socialStatsCredentialStore.prepareProjectDelete(projectId);
    } catch (error) {
      undoWebAnalytics?.();
      throw error;
    }
    const restoreSources = undoWebAnalytics || undoSocialStats
      ? () => {
          try {
            undoWebAnalytics?.();
          } finally {
            undoSocialStats?.();
          }
        }
      : undefined;
    const restore = () => {
      if (opts.config.googleAds) opts.config.googleAds.connections = previousGoogleAdsConnections;
      if (opts.config.gtm) opts.config.gtm.connections = previousGtmConnections;
      opts.config.webflow = previousWebflow;
      opts.config.indexnow = previousIndexNow;
    };
    const removedGoogleAds = removeGoogleAdsConnection(opts.config, projectId);
    const removedGtm = removeGtmConnection(opts.config, projectId);
    const removedWebflow = removeWebflowProjectConnections(opts.config, id => id === projectId);
    const removedIndexNow = removeIndexNowKey(opts.config, projectId);
    if (!removedGoogleAds && !removedGtm && !removedWebflow && !removedIndexNow) return restoreSources;

    const afterRemoval = opts.config.indexnow;
    const persistCredentials = (expected: CanonryConfig["indexnow"]) => persistConfigPatch({
      ...(removedGoogleAds ? { googleAds: opts.config.googleAds } : {}),
      ...(removedGtm ? { gtm: opts.config.gtm } : {}),
      ...(removedWebflow ? { webflow: opts.config.webflow } : {}),
      ...(removedIndexNow ? { indexnow: opts.config.indexnow } : {}),
    }, removedIndexNow ? { expectedIndexNow: { indexnow: expected } } : {});
    try {
      persistCredentials(previousIndexNow);
    } catch (error) {
      restore();
      restoreSources?.();
      throw error;
    }

    return () => {
      restore();
      try {
        persistCredentials(afterRemoval);
      } catch (error) {
        removeGoogleAdsConnection(opts.config, projectId);
        removeGtmConnection(opts.config, projectId);
        removeWebflowProjectConnections(opts.config, id => id === projectId);
        removeIndexNowKey(opts.config, projectId);
        throw error;
      } finally {
        restoreSources?.();
      }
    };
  };

  const googleMarketingOAuth = {
    authorizationUrl: (input: {
      provider: "google-ads" | "gtm";
      redirectUri: string;
      state: string;
      scopes: readonly string[];
    }) => {
      const auth = input.provider === GoogleMarketingProviders["google-ads"]
        ? getGoogleAdsAuthConfig(opts.config)
        : getGtmAuthConfig(opts.config);
      if (!auth.clientId || !auth.clientSecret) {
        throw googleOAuthNotConfigured(null);
      }
      return getGoogleOAuthUrl(auth.clientId, input.redirectUri, [...input.scopes], input.state);
    },
    exchangeCode: async (input: {
      provider: "google-ads" | "gtm";
      code: string;
      redirectUri: string;
    }) => {
      const auth = input.provider === GoogleMarketingProviders["google-ads"]
        ? getGoogleAdsAuthConfig(opts.config)
        : getGtmAuthConfig(opts.config);
      if (!auth.clientId || !auth.clientSecret) {
        throw googleOAuthNotConfigured(null);
      }
      const tokens = await exchangeGoogleOAuthCode(
        { clientId: auth.clientId, clientSecret: auth.clientSecret },
        input.code,
        input.redirectUri,
      );
      return {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? null,
        expiresAt: Number.isFinite(tokens.expires_in) && tokens.expires_in > 0
          ? new Date(Date.now() + tokens.expires_in * 1_000).toISOString()
          : null,
        scopes: tokens.scope?.split(/\s+/).filter(Boolean)
          ?? [input.provider === GoogleMarketingProviders["google-ads"]
            ? GOOGLE_ADS_OAUTH_SCOPE
            : GTM_READONLY_SCOPE],
      };
    },
  };

  const googleMarketingLiveReader = {
    listGoogleAdsCustomers: (project: { id: string; name: string }) =>
      googleMarketingRuntime.listGoogleAdsCustomers(project),
    listGtmAccounts: (project: { id: string; name: string }) =>
      googleMarketingRuntime.listGtmAccounts(project),
    listGtmContainers: (project: { id: string; name: string }, accountId: string) =>
      googleMarketingRuntime.listGtmContainers(project, accountId),
    listGtmWorkspaces: (
      project: { id: string; name: string },
      accountId: string,
      containerId: string,
    ) => googleMarketingRuntime.listGtmWorkspaces(project, accountId, containerId),
  };

  // A selection change and a cancelled run can share an outcome reason.
  // The run row distinguishes failed work from a user cancellation.
  const marketingRunCancelled = (runId: string) => {
    try {
      return opts.db.select({ status: runs.status }).from(runs).where(eq(runs.id, runId)).get()?.status === RunStatuses.cancelled;
    } catch {
      // Keep the failure visible if the database is already closed.
      return false;
    }
  };
  const runGoogleAdsMarketingSync = (runId: string, projectId: string): void => {
    refreshQueue.track(executeGoogleAdsMarketingSync(opts.db, googleMarketingRuntime, runId, projectId)
      .then(() => runCoordinator.onRunCompleted(runId, projectId))
      .catch(() => {
        if (marketingRunCancelled(runId)) return;
        app.log.error({ runId, projectId }, "Google Ads sync failed");
      }));
  };
  const runGtmMarketingSync = (runId: string, projectId: string): void => {
    refreshQueue.track(executeGtmMarketingSync(opts.db, googleMarketingRuntime, runId, projectId)
      .then(() => runCoordinator.onRunCompleted(runId, projectId))
      .catch(() => {
        if (marketingRunCancelled(runId)) return;
        app.log.error({ runId, projectId }, "GTM sync failed");
      }));
  };

  // OpenClaw gateway was removed in the native-agent-loop rewrite. If the user
  // previously ran `canonry agent setup`, warn once so they know the state dir
  // is orphaned and safe to delete.
  const orphanedOpenClawDir = path.join(os.homedir(), ".openclaw-aero");
  if (fs.existsSync(orphanedOpenClawDir)) {
    app.log.warn(
      { path: orphanedOpenClawDir },
      "OpenClaw gateway is no longer used. Remove ~/.openclaw-aero/ manually to reclaim the directory.",
    );
  }

  // Shared GBP-sync worker entry point. Used by BOTH the manual
  // `POST /gbp/sync` route hook and the scheduled `gbp-sync` kind, so the run
  // row → executeGbpSync → post-run pipeline path is identical for both. The
  // run row is created by the caller (route handler / scheduler); this only
  // runs the sync and hands off to the post-run coordinator on completion.
  const runGbpSync = (
    runId: string,
    projectId: string,
    syncOpts?: {
      locationNames?: string[];
      daysOfMetrics?: number;
      monthsOfKeywords?: number;
    },
  ): void => {
    const { clientId: googleClientId, clientSecret: googleClientSecret } =
      getGoogleAuthConfig(opts.config);
    if (!googleClientId || !googleClientSecret) {
      const message = "GBP sync requested but Google OAuth credentials are not configured in the local config";
      app.log.error(message);
      reportUnstartedRun(opts.db, runId, projectId, RunKinds["gbp-sync"], FeatureNames.gbp, "sync", OutcomeReasonCodes.NOT_CONNECTED, message);
      return;
    }
    refreshQueue.track(executeGbpSync(opts.db, runId, projectId, {
      ...syncOpts,
      config: opts.config,
      saveConfigPatch: persistConfigPatch,
    })
      .then((claimed) => {
        if (claimed) return runCoordinator.onRunCompleted(runId, projectId);
      })
      .catch((err: unknown) => {
        app.log.error({ runId, err }, "GBP sync failed");
        scheduler.failUnstartedSync(runId, projectId, RunKinds["gbp-sync"], err);
      }));
  };

  // Shared ads-sync worker entry point. Used by the scheduled `ads-sync`
  // kind today and the manual ads sync route when it lands; the run row is
  // created by the caller (scheduler / route handler), this only runs the
  // sync and hands off to the post-run coordinator on completion.
  const runAdsSync = (runId: string, projectId: string): void => {
    refreshQueue.track(executeAdsSync(opts.db, runId, projectId, { config: opts.config })
      .then((claimed) => { if (claimed) return runCoordinator.onRunCompleted(runId, projectId); })
      .catch((err: unknown) => {
        app.log.error({ runId, err }, "Ads sync failed");
        scheduler.failUnstartedSync(runId, projectId, RunKinds["ads-sync"], err);
      }));
  };

  // Shared Agent Readiness site-audit worker. Used by BOTH the manual
  // `POST /agent-readiness/runs` route and the scheduled `site-audit` kind. The
  // run row is created by the caller. This runs the full crawl and audit, then
  // hands off to the post-run coordinator on completion.
  //
  // This map deliberately lives only in `canonry serve`: it is the bridge from
  // a durable cancel mutation to the matching in-process fetch controller.
  const siteAuditAbortControllers = new Map<string, AbortController>();
  const runSiteAudit = (
    runId: string,
    projectId: string,
    auditOpts?: SiteAuditOptions,
  ): void => {
    const controller = new AbortController();
    siteAuditAbortControllers.set(runId, controller);
    executeSiteAudit(opts.db, runId, projectId, { ...(auditOpts ?? {}), signal: controller.signal })
      .then(() => runCoordinator.onRunCompleted(runId, projectId))
      .catch((err: unknown) => {
        app.log.error({ runId, err }, "Site audit failed");
      })
      .finally(() => {
        if (siteAuditAbortControllers.get(runId) === controller) {
          siteAuditAbortControllers.delete(runId);
        }
      })
      // After the alerts, so they never wait for it. A cleanup that stops is finished after the next scan.
      .then(() => removeOldCrawlLinks(opts.db, projectId))
      .catch((err: unknown) => {
        app.log.warn({ runId, err }, "Removing old scan links failed");
      });
  };

  // OpenAI ads credential store — stores Ads Manager SDK keys in ~/.canonry/config.yaml
  const adsCredentialStore = {
    getConnection: (projectName: string) => {
      return getOpenAiAdsConnection(opts.config, projectName);
    },
    upsertConnection: (connection: {
      projectName: string;
      apiKey: string;
      adAccountId?: string | null;
      createdAt: string;
      updatedAt: string;
    }) => saveConnections("openaiAds", draft => upsertOpenAiAdsConnection(draft, connection)),
    removeConnection: (projectName: string) =>
      saveConnections("openaiAds", draft => removeOpenAiAdsConnection(draft, projectName)),
  };

  const normalizeAdsAccount = (account: Awaited<ReturnType<typeof getAdAccount>>) =>
    adsAccountDtoSchema.parse({
      id: account.id,
      name: account.name,
      status: account.status,
      currencyCode: account.currency_code ?? null,
      timezone: account.timezone ?? null,
      url: account.url ?? null,
      reviewStatus: account.review?.status ?? null,
      integrityReviewStatus: account.account_integrity_review?.review?.status ?? null,
      integrityDecision: account.account_integrity_review?.details?.decision ?? null,
    });

  // Validates an SDK key by reading its own ad account from the upstream API.
  const verifyAdsAccount = async (apiKey: string) => {
    const account = normalizeAdsAccount(await getAdAccount(apiKey));
    return {
      id: account.id,
      name: account.name,
      status: account.status,
      currencyCode: account.currencyCode,
      timezone: account.timezone,
      reviewStatus: account.reviewStatus,
      integrityReviewStatus: account.integrityReviewStatus,
      integrityDecision: account.integrityDecision,
    };
  };

  const adsReader = {
    getAccount: async (apiKey: string) => normalizeAdsAccount(await getAdAccount(apiKey)),
    searchGeo: async (apiKey: string, input: { q: string; limit: number }) => {
      const response = await searchGeoLocations(apiKey, input.q, input.limit);
      return adsGeoSearchResponseSchema.parse({
        count: response.count,
        query: response.query,
        results: response.results.map((location) => ({
          id: location.id,
          type: location.type,
          canonicalName: location.canonical_name,
          countryCode: location.country_code,
          name: location.name,
          regionCode: location.region_code,
        })),
      });
    },
    listConversionPixels: async (apiKey: string) => {
      const pixels = await listConversionPixels(apiKey);
      return adsConversionPixelListResponseSchema.parse({
        pixels: pixels.map((pixel) => ({
          id: pixel.id,
          clientType: pixel.client_type,
          name: pixel.name,
          pixelId: pixel.pixel_id,
        })),
      });
    },
    listConversionEventSettings: async (apiKey: string) => {
      const eventSettings = await listConversionEventSettings(apiKey);
      return adsConversionEventSettingListResponseSchema.parse({
        eventSettings: eventSettings.map((eventSetting) => ({
          id: eventSetting.id,
          name: eventSetting.name,
          eventType: eventSetting.event_type,
          customEventName: eventSetting.custom_event_name,
          attributionWindowDays: eventSetting.attribution_window_days,
          adAccountId: eventSetting.ad_account_id,
          sourceIds: eventSetting.source_ids,
          sources: eventSetting.sources,
          archived: eventSetting.archived,
          version: eventSetting.version,
        })),
      });
    },
  };

  const adsEntityResult = (entity: {
    id: string;
    name: string;
    status: string;
    updated_at: number;
    review_status?: string;
    creative?: {
      title?: string | null;
      body?: string | null;
      target_url?: string | null;
      file_id?: string | null;
    } | null;
  }) => ({
    id: entity.id,
    name: entity.name,
    status: entity.status,
    updatedAt: entity.updated_at,
    reviewStatus: entity.review_status ?? null,
    creative:
      typeof entity.creative?.title === "string" &&
      typeof entity.creative.body === "string" &&
      typeof entity.creative.target_url === "string" &&
      typeof entity.creative.file_id === "string"
        ? {
            title: entity.creative.title,
            body: entity.creative.body,
            targetUrl: entity.creative.target_url,
            fileId: entity.creative.file_id,
          }
        : null,
  });

  const adsCampaignEntityResult = (entity: Awaited<ReturnType<typeof getCampaign>>) => ({
    ...adsEntityResult(entity),
    description: entity.description,
    startTime: entity.start_time,
    endTime: entity.end_time,
    lifetimeSpendLimitMicros: entity.budget?.lifetime_spend_limit_micros ?? null,
    locationIds: entity.targeting?.locations?.include?.map((location) => location.id) ?? [],
    biddingType: entity.bidding_type,
    conversionEventSettingIds: entity.conversion_event_setting_ids,
    landingPageQueryStringTemplate: parseLandingPageQueryStringTemplate(entity.landing_page_configuration),
  });

  const adsAdGroupEntityResult = (
    entity: Awaited<ReturnType<typeof getAdGroup>>,
    campaignId?: string,
  ) => ({
    ...adsEntityResult(entity),
    description: entity.description,
    campaignId: campaignId ?? null,
    contextHints: entity.context_hints,
    maxBidMicros: entity.bidding_config?.max_bid_micros ?? null,
    billingEventType: entity.bidding_config?.billing_event_type ?? null,
    landingPageQueryStringTemplate: parseLandingPageQueryStringTemplate(entity.landing_page_configuration),
  });

  const adsAdEntityResult = (
    entity: Awaited<ReturnType<typeof getAd>>,
    adGroupId?: string,
  ) => ({
    ...adsEntityResult(entity),
    adGroupId: adGroupId ?? null,
    landingPageQueryStringTemplate: parseLandingPageQueryStringTemplate(entity.landing_page_configuration),
  });

  /** undefined leaves the provider's template alone; null clears it. */
  const landingPageConfigurationUpdate = (template: string | null | undefined) =>
    template === undefined ? undefined : template === null ? null : { query_string_template: template };

  const adsOperator = {
    uploadImage: async (apiKey: string, imageUrl: string) => {
      const result = await uploadImageFromUrl(apiKey, imageUrl);
      return { fileId: result.file_id };
    },
    getCampaign: async (apiKey: string, id: string) => adsCampaignEntityResult(await getCampaign(apiKey, id)),
    listCampaigns: async (apiKey: string) => (await listCampaigns(apiKey)).map(adsCampaignEntityResult),
    createCampaign: async (apiKey: string, input: {
      name: string;
      description?: string;
      startTime?: number;
      endTime?: number;
      lifetimeSpendLimitMicros: number;
      locationIds: string[];
      biddingType: AdsCampaignBiddingType;
      conversionEventSettingIds?: string[];
      landingPageQueryStringTemplate?: string;
    }) => adsCampaignEntityResult(await createCampaign(apiKey, {
      name: input.name,
      description: input.description,
      start_time: input.startTime,
      end_time: input.endTime,
      status: OpenAiAdsWriteStatuses.paused,
      budget: { lifetime_spend_limit_micros: input.lifetimeSpendLimitMicros },
      bidding_type: input.biddingType,
      conversion_event_setting_ids: input.conversionEventSettingIds,
      targeting: { locations: { include: input.locationIds.map((id) => ({ id })) } },
      landing_page_configuration: input.landingPageQueryStringTemplate === undefined
        ? undefined
        : { query_string_template: input.landingPageQueryStringTemplate },
    })),
    updateCampaign: async (apiKey: string, id: string, input: {
      name?: string;
      description?: string | null;
      startTime?: number | null;
      endTime?: number | null;
      lifetimeSpendLimitMicros?: number;
      locationIds?: string[];
      landingPageQueryStringTemplate?: string | null;
    }) => adsCampaignEntityResult(await updateCampaign(apiKey, id, {
      name: input.name,
      description: input.description,
      start_time: input.startTime,
      end_time: input.endTime,
      budget: input.lifetimeSpendLimitMicros === undefined
        ? undefined
        : { lifetime_spend_limit_micros: input.lifetimeSpendLimitMicros },
      targeting: input.locationIds === undefined
        ? undefined
        : { locations: { include: input.locationIds.map((locationId) => ({ id: locationId })) } },
      landing_page_configuration: landingPageConfigurationUpdate(input.landingPageQueryStringTemplate),
    })),
    activateCampaign: async (apiKey: string, id: string) =>
      adsCampaignEntityResult(await activateCampaign(apiKey, id)),
    pauseCampaign: async (apiKey: string, id: string) => adsCampaignEntityResult(await pauseCampaign(apiKey, id)),
    archiveCampaign: async (apiKey: string, id: string) =>
      adsCampaignEntityResult(await archiveCampaign(apiKey, id)),
    getAdGroup: async (apiKey: string, id: string) => adsAdGroupEntityResult(await getAdGroup(apiKey, id)),
    listAdGroups: async (apiKey: string, campaignId: string) =>
      (await listAdGroups(apiKey, campaignId)).map((entity) => adsAdGroupEntityResult(entity, campaignId)),
    createAdGroup: async (apiKey: string, input: {
      campaignId: string;
      name: string;
      description?: string;
      contextHints: string[];
      maxBidMicros: number;
      billingEventType: AdsAdGroupBillingEventType;
      landingPageQueryStringTemplate?: string;
    }) => adsAdGroupEntityResult(await createAdGroup(apiKey, {
      campaign_id: input.campaignId,
      name: input.name,
      description: input.description,
      context_hints: input.contextHints,
      status: OpenAiAdsWriteStatuses.paused,
      bidding_config: {
        billing_event_type: input.billingEventType,
        max_bid_micros: input.maxBidMicros,
      },
      landing_page_configuration: input.landingPageQueryStringTemplate === undefined
        ? undefined
        : { query_string_template: input.landingPageQueryStringTemplate },
    })),
    updateAdGroup: async (apiKey: string, id: string, input: {
      name?: string;
      description?: string | null;
      contextHints?: string[];
      maxBidMicros?: number;
      billingEventType?: AdsAdGroupBillingEventType;
      landingPageQueryStringTemplate?: string | null;
    }) => {
      let biddingConfig: OpenAiAdsBiddingConfigRequest | undefined;
      if (input.maxBidMicros !== undefined) {
        if (input.billingEventType === undefined) {
          throw new Error('Ad group max-bid updates require the current billing event type');
        }
        biddingConfig = {
          billing_event_type: input.billingEventType,
          max_bid_micros: input.maxBidMicros,
        };
      }
      return adsAdGroupEntityResult(await updateAdGroup(apiKey, id, {
        name: input.name,
        description: input.description,
        context_hints: input.contextHints,
        bidding_config: biddingConfig,
        landing_page_configuration: landingPageConfigurationUpdate(input.landingPageQueryStringTemplate),
      }));
    },
    activateAdGroup: async (apiKey: string, id: string) =>
      adsAdGroupEntityResult(await activateAdGroup(apiKey, id)),
    pauseAdGroup: async (apiKey: string, id: string) => adsAdGroupEntityResult(await pauseAdGroup(apiKey, id)),
    archiveAdGroup: async (apiKey: string, id: string) =>
      adsAdGroupEntityResult(await archiveAdGroup(apiKey, id)),
    getAd: async (apiKey: string, id: string) => adsAdEntityResult(await getAd(apiKey, id)),
    listAds: async (apiKey: string, adGroupId: string) =>
      (await listAds(apiKey, adGroupId)).map((entity) => adsAdEntityResult(entity, adGroupId)),
    createAd: async (apiKey: string, input: {
      adGroupId: string;
      name: string;
      creative: { title: string; body: string; targetUrl: string; fileId: string };
      landingPageQueryStringTemplate?: string;
    }) => adsAdEntityResult(await createAd(apiKey, {
      ad_group_id: input.adGroupId,
      name: input.name,
      status: OpenAiAdsWriteStatuses.paused,
      creative: {
        type: OpenAiAdsCreativeTypes.chatCard,
        title: input.creative.title,
        body: input.creative.body,
        target_url: input.creative.targetUrl,
        file_id: input.creative.fileId,
      },
      landing_page_configuration: input.landingPageQueryStringTemplate === undefined
        ? undefined
        : { query_string_template: input.landingPageQueryStringTemplate },
    })),
    updateAd: async (apiKey: string, id: string, input: {
      name?: string;
      creative?: { title: string; body: string; targetUrl: string; fileId: string };
      landingPageQueryStringTemplate?: string | null;
    }) => adsAdEntityResult(await updateAd(apiKey, id, {
      name: input.name,
      creative: input.creative
        ? {
            type: OpenAiAdsCreativeTypes.chatCard,
            title: input.creative.title,
            body: input.creative.body,
            target_url: input.creative.targetUrl,
            file_id: input.creative.fileId,
          }
        : undefined,
      landing_page_configuration: landingPageConfigurationUpdate(input.landingPageQueryStringTemplate),
    })),
    activateAd: async (apiKey: string, id: string) => adsAdEntityResult(await activateAd(apiKey, id)),
    pauseAd: async (apiKey: string, id: string) => adsAdEntityResult(await pauseAd(apiKey, id)),
    archiveAd: async (apiKey: string, id: string) => adsAdEntityResult(await archiveAd(apiKey, id)),
  };

  const adsLiveEntity = (entity: {
    id: string;
    name: string;
    status: string;
    updated_at: number;
  }, extra?: { reviewStatus?: string | null; mode?: string | null }) => ({
    id: entity.id,
    name: entity.name,
    status: entity.status,
    reviewStatus: extra?.reviewStatus ?? null,
    mode: extra?.mode ?? null,
    updatedAt: entity.updated_at,
  });

  const adsLiveMetricRow = (row: Awaited<ReturnType<typeof getCampaignInsights>>[number]) => ({
    date: row.readable_time ?? null,
    startTime: row.start_time ?? null,
    endTime: row.end_time ?? null,
    impressions: row.impressions ?? null,
    clicks: row.clicks ?? null,
    // Provider units: the insights API returns decimal currency for spend.
    spend: row.spend ?? null,
    conversions: row.conversions ?? null,
    ctr: row.ctr ?? null,
    cpc: row.cpc ?? null,
    cpm: row.cpm ?? null,
  });

  // Read-only live-delivery surfaces. It requests the SAME insight fields as
  // ads-sync so a live row and a stored rollup measure the same quantities, and
  // the SAME range for every insight call in one walk: both ends of that range
  // come from the route's request, so this reader never reads the clock.
  //
  // It also reads the day in progress the SAME way ads-sync does, through
  // `readInsightDays`. The stored side carries that day, so a live side that
  // omitted it would report a stored-only day as drift on every read. The
  // date it looks for comes from the route's frozen anchor, never from now.
  const adsLiveInsightDays = (
    read: (options: OpenAiAdsInsightsOptions) => Promise<OpenAiAdsInsightRow[]>,
    request: { startDate: string; fetchedAtMs: number; timezone: string },
    rangedFields: readonly string[],
    inProgressFields: readonly string[],
  ) =>
    readInsightDays({
      read,
      rangedFields,
      inProgressFields,
      timeRanges: [liveAdsInsightHourRange(request)],
      inProgressDate: accountLocalDate(new Date(request.fetchedAtMs), request.timezone),
    });

  const adsLiveMetricRows = (read: {
    closedDays: OpenAiAdsInsightRow[];
    inProgressDay: OpenAiAdsInsightRow | null;
  }) =>
    [...read.closedDays, ...(read.inProgressDay ? [read.inProgressDay] : [])].map(adsLiveMetricRow);

  const adsLiveDeliveryReader = {
    listCampaigns: async (apiKey: string) =>
      (await listCampaigns(apiKey)).map((campaign) => adsLiveEntity(campaign, { mode: campaign.mode })),
    listAdGroups: async (apiKey: string, campaignId: string) =>
      (await listAdGroups(apiKey, campaignId)).map((adGroup) => adsLiveEntity(adGroup)),
    listAds: async (apiKey: string, adGroupId: string) =>
      (await listAds(apiKey, adGroupId)).map((ad) =>
        adsLiveEntity(ad, { reviewStatus: ad.review_status ?? ad.review?.status ?? null }),
      ),
    campaignInsights: async (
      apiKey: string,
      campaignId: string,
      request: { startDate: string; fetchedAtMs: number; timezone: string },
    ) =>
      adsLiveMetricRows(await adsLiveInsightDays(
        (options) => getCampaignInsights(apiKey, campaignId, options),
        request,
        CAMPAIGN_INSIGHT_FIELDS,
        CAMPAIGN_IN_PROGRESS_INSIGHT_FIELDS,
      )),
    adGroupInsights: async (
      apiKey: string,
      adGroupId: string,
      request: { startDate: string; fetchedAtMs: number; timezone: string },
    ) =>
      adsLiveMetricRows(await adsLiveInsightDays(
        (options) => getAdGroupInsights(apiKey, adGroupId, options),
        request,
        AD_GROUP_INSIGHT_FIELDS,
        AD_GROUP_IN_PROGRESS_INSIGHT_FIELDS,
      )),
  };

  let stopSiteLiveness: (() => void) | null = null;
  let stopReviewDeliveries: (() => void) | null = null;
  let stopUnrecognizedAgentAlerts: (() => void) | null = null;
  let stopSentimentAlerts: (() => void) | null = null;
  let stopTrafficReclassification: (() => void) | null = null;
  let stopProviderBatchPoller: (() => void) | null = null;
  let stopInstallState: (() => void) | null = null;

  const scheduler = new Scheduler(opts.db, {
    onRunCreated: (runId, projectId, providers, location) => {
      jobRunner
        .executeRun(runId, projectId, providers, location)
        .catch((err: unknown) => {
          app.log.error({ runId, err }, "Scheduled job runner failed");
        });
    },
    // Same source of truth the HTTP routes use, so a scheduled sweep resolves
    // "all configured providers" exactly as a hand-triggered one does.
    getRunnableProviderNames: () =>
      registry.getAll().map((provider) => provider.adapter.name),
    getProviderRouteFamilies: () => PROVIDER_ROUTE_FAMILIES,
    getEffectiveProviderModels: () => effectiveProviderModels(registry),
    getBatchEligibleProviderNames: () => batchEligibleProviderNames(registry),
    onTrafficSyncRequested: (projectName, sourceId) => {
      // Reuse the in-process scheduler API client. The traffic-sync
      // endpoint owns run-row creation, dedupe, rollup writes, and emits
      // the `traffic.synced` telemetry — the scheduler only triggers it.
      scheduledSyncClaims.add(syncRunClaimKey(projectName, RunKinds['traffic-sync'], sourceId));
      schedulerClient.trafficSync(projectName, sourceId).finally(() => {
        scheduledSyncClaims.delete(syncRunClaimKey(projectName, RunKinds['traffic-sync'], sourceId));
      }).catch((err: unknown) => {
        // Another sync or a backfill holds the source: this tick is skipped,
        // and the next one picks up from the same watermark.
        if (err instanceof CliError && err.code === 'OPERATION_IN_PROGRESS') {
          app.log.info({ projectName, sourceId }, "Scheduled traffic sync skipped: the source is busy");
          return;
        }
        app.log.error(
          {
            projectName,
            sourceId,
            err: describeError(err),
          },
          "Scheduled traffic sync failed",
        );
      });
    },
    getGbpGrantId: (domain) => {
      const { clientId, clientSecret } = getGoogleAuthConfig(opts.config);
      const grant = getGoogleConnection(opts.config, domain, "gbp");
      if (!clientId || !clientSecret || !grant?.refreshToken) return undefined;
      return grant.grantId ?? grant.createdAt;
    },
    onGbpSyncRequested: (runId, projectId) => {
      // The scheduler already created the gbp-sync run row; run the same
      // worker the manual route uses (selected-location sync).
      runGbpSync(runId, projectId);
    },
    onAdsSyncRequested: (runId, projectId) => {
      // The scheduler already created the ads-sync run row; run the worker.
      runAdsSync(runId, projectId);
    },
    onDoctorRequested: (projectName) => {
      // Run the health checks and notify only on a transition. This is the loop
      // that was missing: the checks existed and nothing executed them, so a
      // degraded instrument kept emitting `run.completed` and looked healthy.
      void (async () => {
        try {
          // Only checks that can page: silent report advisories would be
          // computed here and then discarded by the notifier.
          const report = await schedulerClient.runDoctor({ project: projectName, checkIds: scheduledHealthCheckIds() });
          const project = opts.db
            .select()
            .from(projects)
            .where(eq(projects.name, projectName))
            .get();
          if (!project) {
            app.log.warn({ projectName }, "doctor schedule fired for an unknown project");
            return;
          }
          await notifier.onHealthChecked(project.id, {
            checks: report.checks,
            checkedAt: report.generatedAt,
          });
        } catch (err: unknown) {
          // A health check that cannot run must not take the scheduler down,
          // but it also must not look like a clean pass — leaving the stored
          // state untouched means the next successful pass still sees the real
          // previous status and transitions correctly.
          app.log.warn({ projectName, err }, "scheduled doctor pass failed");
        }
      })();
    },
    getRefreshRevision,
    onDataRefreshRequested: refreshQueue.wake,
    onBacklinksSyncRequested: (projectName) => {
      void syncLatestReleaseOnSchedule(projectName, {
        db: opts.db,
        // Probe directly (not the 5-min cache) so each tick sees fresh results.
        probe: () => probeLatestRelease(),
        requestSync: (release) => schedulerClient.backlinksTriggerSync(release),
        scheduledReleases: scheduledBacklinkReleases,
        log: app.log,
      });
    },
    onSiteAuditRequested: (runId, projectId, auditOpts) => {
      // The scheduler already created the site-audit run row; run the same
      // worker the manual POST /agent-readiness/runs route uses, with the
      // scheduler's full-site page budget.
      runSiteAudit(runId, projectId, auditOpts);
    },
    onSeoSyncRequested: ({ scheduleId, projectId, occurrence }) => {
      // Same admission and spending policy as a manual refresh. Each profile
      // that could not start is already recorded as a failed seo-sync run.
      try {
        const outcomes = startScheduledSeoRefreshes(
          opts.db,
          { getSeoRuntime: seoRuntime.getRuntime, onSeoRunRequested: () => seoRuntime.wake() },
          { scheduleId, projectId, occurrence },
        );
        for (const outcome of outcomes) {
          if (outcome.status === "skipped") {
            app.log.warn({ projectId, profileId: outcome.profileId, runId: outcome.runId, reason: outcome.reason, detail: outcome.detail }, "Scheduled SEO refresh did not start");
            trackFeatureCompleted({
              feature: FeatureNames.seo,
              operation: 'sync',
              status: OutcomeStatuses.failed,
              trigger: OutcomeTriggers.scheduled,
              surface: OutcomeSurfaces.system,
              reasonCode: outcome.reasonCode ?? OutcomeReasonCodes.UNKNOWN,
            });
          } else {
            app.log.info({ projectId, profileId: outcome.profileId, runId: outcome.runId, status: outcome.status }, "Scheduled SEO refresh admitted");
          }
        }
      } catch (err: unknown) {
        app.log.error({ projectId, err: describeError(err) }, "Scheduled SEO refresh failed");
      }
    },
  }, { spreadMs: opts.scheduleSpreadMs ?? SCHEDULE_SPREAD_MS });

  // Build provider summary for API routes (dynamic from adapter list)
  const providerSummary = providerSummaries(registry, opts.config);
  // Read from the config each time, because a save changes it.
  const googleSettingsSummary = {
    get configured() {
      return Boolean(opts.config.google?.clientId && opts.config.google?.clientSecret);
    },
    ...(googleSignInService() ? { builtInSources: googleSignInSources() } : {}),
  };
  const signInService = googleSignInService();
  // Read from the config each time, because a save or a sign-in changes it.
  const bingSettingsSummary = {
    // Treat Bing as configured if there is at least one usable connection,
    // OR if a global bing.apiKey is set. The CLI stores keys per-connection
    // (bing.connections[].apiKey), so checking only bing.apiKey missed existing connections.
    get configured() {
      return Boolean(
        opts.config.bing?.apiKey ||
        opts.config.bing?.connections?.some((c) => c.apiKey || c.oauth),
      );
    },
    get sharedKey() {
      return Boolean(opts.config.bing?.apiKey);
    },
    get oauth() {
      return {
        configured: getBingOAuthClient(opts.config) !== undefined,
        redirectUri: bingReturnAddress ?? null,
        oneClick: bingOneClick(signInService !== undefined, bingOneClickAddress !== undefined && isBingSignInReturnAddress(bingOneClickAddress)),
      };
    },
  };

  // Save one section of connections, the file first. If the write fails, the
  // previous connection stays live and a retry still sees it. The patch names
  // the section, so a removed last connection leaves the file too: saving the
  // whole config without that section keeps the saved one.
  function saveConnections<
    K extends "bing" | "cloudflareTraffic" | "ga4" | "google" | "openaiAds" | "vercelTraffic" | "wordpressTraffic",
    T,
  >(
    section: K,
    change: (draft: CanonryConfig) => T,
  ): T {
    const draft = { ...opts.config, [section]: structuredClone(opts.config[section]) };
    const result = change(draft);
    if (result) {
      persistConfigPatch({ [section]: draft[section] });
      if (draft[section]) opts.config[section] = draft[section];
      else delete opts.config[section];
    }
    return result;
  }

  // IndexNow keys, one per project, in ~/.canonry/config.yaml.
  const indexNowKeyStore = createIndexNowKeyStore(opts.config, persistedConfigPath, (patch) =>
    persistConfigPatch(patch, { expectedIndexNow: { indexnow: opts.config.indexnow } }));

  // Bing connection store — stores connections in ~/.canonry/config.yaml
  const bingConnectionStore = {
    getSavedApiKey: () => opts.config.bing?.apiKey,
    getConnection: (domain: string) => getBingConnection(opts.config, domain),
    getCredential: (project: BingProject) => bingCredentialFor(opts.db, opts.config, project, change => saveConnections("bing", change)),
    upsertConnection: (connection: BingConnectionConfigEntry) => saveConnections("bing", (draft) => {
      if (!draft.bing) draft.bing = {};
      if (!draft.bing.connections) draft.bing.connections = [];
      const idx = draft.bing.connections.findIndex(
        (c) => c.domain === connection.domain,
      );
      const normalized = {
        ...connection,
        createdByProjectId: connection.createdByProjectId ?? null,
      };
      if (idx >= 0) {
        draft.bing.connections[idx] = normalized;
      } else {
        draft.bing.connections.push(normalized);
      }
      return normalized;
    }),
    updateConnection: (
      domain: string,
      patch: Partial<Omit<BingConnectionConfigEntry, "domain">>,
    ) => saveConnections("bing", (draft) => {
      const conn = getBingConnection(draft, domain);
      if (!conn) return undefined;
      Object.assign(conn, patch);
      return conn;
    }),
    deleteConnection: (domain: string) => saveConnections("bing", (draft) => {
      if (!draft.bing?.connections) return false;
      const idx = draft.bing.connections.findIndex(
        (c) => c.domain === domain,
      );
      if (idx < 0) return false;
      draft.bing.connections.splice(idx, 1);
      return true;
    }),
  } as const;

  // GA4 credential store — stores service account keys in ~/.canonry/config.yaml
  const ga4CredentialStore = {
    getConnection: (projectName: string) => {
      return getGa4Connection(opts.config, projectName);
    },
    upsertConnection: (connection: {
      projectName: string;
      propertyId: string;
      clientEmail: string;
      privateKey: string;
      createdAt: string;
      updatedAt: string;
    }) => saveConnections("ga4", draft => upsertGa4Connection(draft, connection)),
    deleteConnection: (projectName: string) =>
      saveConnections("ga4", draft => removeGa4Connection(draft, projectName)),
  } as const;

  // Cloud Run credential store — stores SA keys / OAuth tokens in ~/.canonry/config.yaml
  const cloudRunCredentialStore = {
    getConnection: (projectName: string) => {
      return getCloudRunConnection(opts.config, projectName);
    },
    upsertConnection: (record: CloudRunConnectionConfigEntry) => {
      return upsertCloudRunConnection(opts.config, record, persistConfigPatch);
    },
    deleteConnection: (projectName: string) => {
      return removeCloudRunConnection(opts.config, projectName, persistConfigPatch);
    },
  } as const;

  // WordPress traffic-logger credential store — stores Application Passwords
  // in ~/.canonry/config.yaml under `wordpressTraffic.connections`.
  const wordpressTrafficCredentialStore = {
    getConnection: (projectName: string) => {
      return getWordpressTrafficConnection(opts.config, projectName);
    },
    upsertConnection: (record: {
      projectName: string;
      baseUrl: string;
      username: string;
      applicationPassword: string;
      createdAt: string;
      updatedAt: string;
    }) => saveConnections("wordpressTraffic", draft => upsertWordpressTrafficConnection(draft, record)),
    deleteConnection: (projectName: string) =>
      saveConnections("wordpressTraffic", draft => removeWordpressTrafficConnection(draft, projectName)),
  } as const;

  // Vercel traffic credential store — stores Vercel API tokens in
  // ~/.canonry/config.yaml under `vercelTraffic.connections`.
  const vercelTrafficCredentialStore = {
    getConnection: (projectName: string) => {
      return getVercelTrafficConnection(opts.config, projectName);
    },
    upsertConnection: (record: {
      projectName: string;
      projectId: string;
      teamId: string;
      token: string;
      environment: "production" | "preview";
      createdAt: string;
      updatedAt: string;
    }) => saveConnections("vercelTraffic", draft => upsertVercelTrafficConnection(draft, record)),
    deleteConnection: (projectName: string) =>
      saveConnections("vercelTraffic", draft => removeVercelTrafficConnection(draft, projectName)),
  } as const;

  // Cloudflare Worker traffic credential store — stores per-source bearer
  // tokens and HMAC secrets in ~/.canonry/config.yaml under
  // `cloudflareTraffic.connections`. The DB only carries the sha256 of the
  // bearer; cleartext secrets never touch the database.
  const cloudflareTrafficCredentialStore = {
    getConnection: (projectName: string) => {
      return getCloudflareTrafficConnection(opts.config, projectName);
    },
    getConnectionBySourceId: (sourceId: string) => {
      return getCloudflareTrafficConnectionBySourceId(opts.config, sourceId);
    },
    upsertConnection: (record: CloudflareTrafficConnectionConfigEntry) =>
      saveConnections("cloudflareTraffic", draft => upsertCloudflareTrafficConnection(draft, record)),
    deleteConnection: (projectName: string) =>
      saveConnections("cloudflareTraffic", draft => removeCloudflareTrafficConnection(draft, projectName)),
    deleteConnectionBySourceId: (sourceId: string) =>
      saveConnections("cloudflareTraffic", draft => removeCloudflareTrafficConnectionBySourceId(draft, sourceId)),
  } as const;

  const googleStateSecret =
    process.env.GOOGLE_STATE_SECRET ?? crypto.randomBytes(32).toString("hex");

  const projectGoogleConnection = (projectId: string, type: "gsc" | "ga4" | "gbp") => {
    const project = opts.db.select({ domain: projects.canonicalDomain }).from(projects).where(eq(projects.id, projectId)).get();
    return project && getGoogleConnection(opts.config, project.domain, type);
  };

  const googleConnectionStore = {
    listConnections: (domain: string) =>
      listGoogleConnections(opts.config, domain),
    getConnection: (domain: string, connectionType: "gsc" | "ga4" | "gbp") =>
      getGoogleConnection(opts.config, domain, connectionType),
    upsertConnection: (connection: {
      domain: string;
      connectionType: "gsc" | "ga4" | "gbp";
      propertyId?: string | null;
      sitemapUrl?: string | null;
      accessToken?: string;
      refreshToken?: string | null;
      tokenExpiresAt?: string | null;
      googleApp?: GoogleApp;
      scopes?: string[];
      createdByProjectId?: string | null;
      createdAt: string;
      updatedAt: string;
    }) => saveConnections("google", draft => upsertGoogleConnection(draft, connection)),
    updateConnection: (
      domain: string,
      connectionType: "gsc" | "ga4" | "gbp",
      patch: Partial<{
        propertyId?: string | null;
        sitemapUrl?: string | null;
        accessToken?: string;
        refreshToken?: string | null;
        tokenExpiresAt?: string | null;
        scopes?: string[];
        updatedAt: string;
      }>,
    ) => saveConnections("google", draft => patchGoogleConnection(draft, domain, connectionType, patch)),
    deleteConnection: (
      domain: string,
      connectionType: "gsc" | "ga4" | "gbp",
    ) => saveConnections("google", draft => removeGoogleConnection(draft, domain, connectionType)),
  } as const;

  const webflowConnectionStore = createWebflowConnectionStore(
    opts.config,
    (webflow) => persistConfigPatch({ webflow }),
  );
  const wordpressConnectionStore = {
    getConnection: (projectName: string) => {
      return getWordpressConnection(opts.config, projectName);
    },
    upsertConnection: (connection: {
      projectName: string;
      url: string;
      stagingUrl?: string;
      username: string;
      appPassword: string;
      defaultEnv: "live" | "staging";
      createdAt: string;
      updatedAt: string;
    }) => {
      return editWordpressConnection(opts.config, persistedConfigPath, connection.projectName, config =>
        upsertWordpressConnection(config, connection),
      );
    },
    updateConnection: (
      projectName: string,
      patch: Partial<{
        url: string;
        stagingUrl?: string;
        username: string;
        appPassword: string;
        defaultEnv: "live" | "staging";
        updatedAt: string;
      }>,
    ) => {
      return editWordpressConnection(opts.config, persistedConfigPath, projectName, config =>
        patchWordpressConnection(config, projectName, patch),
      );
    },
    deleteConnection: (projectName: string) => {
      return editWordpressConnection(opts.config, persistedConfigPath, projectName, config =>
        removeWordpressConnection(config, projectName),
      );
    },
  } as const;

  // Resolve base path early so API route prefix and SPA handler both use it.
  // Normalize: ensure it starts and ends with '/' (e.g. '/canonry/').
  // A value that normalises to bare '/' is treated as no base path to avoid
  // a duplicate-route error with fastify-static (which also registers '/').
  const rawBasePath = process.env.CANONRY_BASE_PATH ?? opts.config.basePath;
  const normalizedBasePath = rawBasePath && rawBasePath !== "/"
    ? "/" + rawBasePath.replace(/^\//, "").replace(/\/?$/, "/")
    : undefined;
  const basePath: string | undefined =
    normalizedBasePath === "/" ? undefined : normalizedBasePath;
  const refreshClient = createScheduledRefreshClient(app, basePath, opts.config.apiKey);

  // Read-only embed mode (#716). Resolve once at boot (env over config.yaml).
  // When disabled, the injected SPA config stays byte-for-byte unchanged and no
  // framing header is emitted. When enabled, every SPA document gets a
  // fail-closed `Content-Security-Policy: frame-ancestors` header.
  const embedCsp = embed.enabled
    ? frameAncestorsHeaderValue(embed.allowedOrigins)
    : undefined;
  const unsupportedProjectTabs = unsupportedEmbedProjectTabs(embed.projectTabs);
  if (embed.enabled && unsupportedProjectTabs.length > 0) {
    app.log.warn(
      {
        projectTabs: unsupportedProjectTabs,
        supportedProjectTabs: [...SERVER_ENFORCED_EMBED_PROJECT_TABS],
      },
      "Embed project tabs include unsupported values; API reads for those tabs will be blocked",
    );
  }
  const dashboardRequirePassword = resolveDashboardRequirePassword(process.env, opts.config);
  const dashboardShowResourceLinks = resolveDashboardShowResourceLinks(process.env, opts.config);
  const dashboardShowFeedback = parseBooleanEnv(process.env.CANONRY_DASHBOARD_SHOW_FEEDBACK) ?? opts.config.dashboard?.showFeedback ?? true;
  const managedInstall = isManagedCanonryInstall();
  const dashboardShowLocalAgentSetup = resolveDashboardShowLocalAgentSetup(process.env, opts.config);
  const dashboardShowUpdateNotification = resolveDashboardShowUpdateNotification(process.env, opts.config);
  const dashboardWhatsNewOnly = managedInstall || (
    parseBooleanEnv(process.env.CANONRY_DASHBOARD_WHATS_NEW_ONLY) ?? opts.config.dashboard?.whatsNewOnly ?? false
  );
  const dashboardOnboardingMode = resolveDashboardOnboardingMode(process.env, opts.config);
  const dashboardBrandMark = resolveDashboardBrandMark(process.env, opts.config);
  const researchAllowViewers = resolveResearchAllowViewers(process.env, opts.config);
  const researchViewerDailyRunLimit = resolveResearchViewerDailyRunLimit(process.env, opts.config);
  app.log.info(
    { dashboardRequirePassword },
    "Dashboard password gate resolved",
  );

  // Register API routes.
  // When a basePath is set, routes are registered at `${basePath}api/v1` so they
  // match requests forwarded by a reverse proxy that does NOT strip the prefix
  // (e.g. Caddy `reverse_proxy localhost:4100` without `uri strip_prefix`).
  // If the proxy does strip the prefix, set CANONRY_BASE_PATH to empty/unset and
  // let the proxy handle path rewriting instead.
  const apiPrefix = basePath ? `${basePath}api/v1` : "/api/v1";
  const authorizationPath = `${basePath ?? "/"}oauth/authorize`;
  const getMcpHealth = () => mcpHttpHealth(app, apiPrefix, {
    publicUrl: opts.config.publicUrl,
    hasAccounts: anyUsersExist(opts.db),
    authorizationPath,
    plugin: opts.config.mcpGateway,
  });
  // One checker, shared by /auth/login and the OAuth consent page, so the two
  // sign-in doors carry the same brute-force and threadpool budgets.
  const credentialChecker = createCredentialChecker({
    db: opts.db,
    trustProxyConfigured: trustProxy !== false,
  })

  const googlePublicUrl = resolveGooglePublicUrl(opts.config, basePath);
  const bingReturnAddress = bingRedirectUri(googlePublicUrl);
  const bingOneClickAddress = bingOneClickRedirectUri(googlePublicUrl);
  // The OAuth issuer is an ORIGIN, never a base path: RFC 9728 inserts the
  // well-known segment between host and path, so the document lives at the
  // root of the host regardless of where the resource itself is mounted.
  const publicOrigin = (() => {
    if (!googlePublicUrl) return undefined;
    try {
      return new URL(googlePublicUrl).origin;
    } catch {
      return undefined;
    }
  })();
  // Ensure the configured API key exists in the DB — handles upgrades from
  // older versions that stored the key in config.yaml but never inserted it
  // into the api_keys table (or used a different DB file).
  if (opts.config.apiKey) {
    const keyHash = hashApiKey(opts.config.apiKey);
    const existing = opts.db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.keyHash, keyHash))
      .get();
    if (!existing) {
      const prefix = opts.config.apiKey.slice(0, 12);
      opts.db
        .insert(apiKeys)
        .values({
          id: `key_${crypto.randomBytes(8).toString("hex")}`,
          name: "default",
          keyHash,
          keyPrefix: prefix,
          scopes: ["*"],
          createdAt: new Date().toISOString(),
        })
        .run();
    }
  }

  const sessionCookiePath = basePath ?? "/";
  const sessionCookieSecure = Boolean(
    opts.config.publicUrl?.startsWith("https://") ||
    opts.config.apiUrl?.startsWith("https://"),
  );
  const currentPasswordFingerprint = () => hashSessionToken(opts.config.dashboardPasswordHash ?? "");
  opts.db.delete(dashboardSessions).where(or(
    eq(dashboardSessions.apiKeyHash, ""),
    and(
      isNotNull(dashboardSessions.passwordFingerprint),
      ne(dashboardSessions.passwordFingerprint, currentPasswordFingerprint()),
    ),
  )).run();

  // A password taken off config.yaml (`canonry dashboard reset-password`, or a
  // hand edit) never passed through a route, so the first start that finds it
  // gone records it. Without this row the audit trail shows two creations with
  // nothing between them.
  if (!opts.config.dashboardPasswordHash) {
    const lastPasswordEventAt = (action: string) => opts.db
      .select({ at: max(auditLog.createdAt) })
      .from(auditLog)
      .where(and(eq(auditLog.entityType, "dashboard-password"), eq(auditLog.action, action)))
      .get()?.at ?? null;
    const createdAt = lastPasswordEventAt("dashboard-password.created");
    const clearedAt = lastPasswordEventAt("dashboard-password.cleared");
    if (createdAt !== null && (clearedAt === null || clearedAt < createdAt)) {
      writeAuditLog(opts.db, {
        actor: "system",
        action: "dashboard-password.cleared",
        entityType: "dashboard-password",
        diff: { detectedAt: "startup" },
      });
    }
  }

  const createSession = (
    key: Pick<typeof apiKeys.$inferSelect, "id" | "keyHash">,
    passwordBased = false,
    db: Pick<DatabaseClient, "delete" | "insert"> = opts.db,
  ) => {
    const now = new Date();
    db.delete(dashboardSessions).where(lte(dashboardSessions.expiresAt, now.toISOString())).run();
    const sessionId = crypto.randomBytes(32).toString("hex");
    db.insert(dashboardSessions).values({
      tokenHash: hashSessionToken(sessionId),
      apiKeyId: key.id,
      apiKeyHash: key.keyHash,
      passwordFingerprint: passwordBased ? currentPasswordFingerprint() : null,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
    }).run();
    return sessionId;
  };

  const resolveSessionApiKeyId = (sessionId: string) => {
    const tokenHash = hashSessionToken(sessionId);
    const session = opts.db.select({
      apiKeyId: dashboardSessions.apiKeyId,
      apiKeyHash: dashboardSessions.apiKeyHash,
      currentApiKeyHash: apiKeys.keyHash,
      passwordFingerprint: dashboardSessions.passwordFingerprint,
      expiresAt: dashboardSessions.expiresAt,
    })
      .from(dashboardSessions)
      .innerJoin(apiKeys, eq(apiKeys.id, dashboardSessions.apiKeyId))
      .where(and(eq(dashboardSessions.tokenHash, tokenHash), isNull(apiKeys.revokedAt))).get();
    if (!session) return null;
    const expiresAt = Date.parse(session.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()
      || session.apiKeyHash !== session.currentApiKeyHash
      || (session.passwordFingerprint !== null && session.passwordFingerprint !== currentPasswordFingerprint())) {
      opts.db.delete(dashboardSessions).where(eq(dashboardSessions.tokenHash, tokenHash)).run();
      return null;
    }
    return session.apiKeyId;
  };

  const clearSession = (sessionId: string | undefined) => {
    if (sessionId) {
      opts.db.delete(dashboardSessions).where(eq(dashboardSessions.tokenHash, hashSessionToken(sessionId))).run();
    }
  };

  // Resolve the default API key record once — used by password-based sessions
  // to bind the session to the server's configured key.
  const getDefaultApiKey = () => {
    if (!opts.config.apiKey) return undefined;
    return opts.db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.keyHash, hashApiKey(opts.config.apiKey)))
      .get();
  };

  const setSessionCookie = (reply: FastifyReply, sessionId: string) => {
    reply.header(
      "set-cookie",
      serializeSessionCookie({
        name: SESSION_COOKIE_NAME,
        value: sessionId,
        path: sessionCookiePath,
        secure: sessionCookieSecure,
        ttlMs: SESSION_TTL_MS,
      }),
    );
  };

  const createPasswordSession = (reply: FastifyReply) => {
    const key = getDefaultApiKey();
    if (!key || key.revokedAt) return false;

    setSessionCookie(reply, createSession(key, true));
    return true;
  };

  // Whether a direct local request (see `isDirectLocalRequest`) may set the
  // first dashboard password without the root key. Only on a loopback bind,
  // and only while config names no other way in: once an operator sets a
  // non-loopback `apiUrl` / `publicUrl`, a base path, or trusts a proxy,
  // remote visitors reach this server over loopback, and a client-chosen
  // `Host: localhost` through a proxy that adds no forwarding header looks
  // local.
  const keylessLocalSetup = isLoopbackBindHost(opts.host)
    && !configuresExternalAccess(trustProxy, basePath, opts.config.apiUrl, opts.config.publicUrl);
  keylessFirstRunSetupByServer.set(app, keylessLocalSetup);

  // The dashboard password is a standing credential for the install's DEFAULT
  // key: every password sign-in binds to it (`createPasswordSession`), and it
  // holds `*` on every project. Setting the password hands out that authority,
  // so a caller must prove it already holds it by presenting that exact key.
  // Any other key, however valid, is narrower or a different credential, and
  // a password planted with it would outlive that key's revocation.
  // `/session/setup` verifies its own credentials, so this parses the bearer by
  // authPlugin's rule and compares SHA-256 digests in constant time.
  const requestPresentsKey = (
    request: FastifyRequest,
    key: Pick<typeof apiKeys.$inferSelect, "keyHash">,
  ): boolean => {
    const header = request.headers.authorization;
    if (!header) return false;
    const parts = header.split(" ");
    if (parts.length !== 2 || parts[0] !== "Bearer" || !parts[1]) return false;
    const presented = Buffer.from(hashApiKey(parts[1]), "hex");
    const expected = Buffer.from(key.keyHash, "hex");
    return presented.length === expected.length && crypto.timingSafeEqual(presented, expected);
  };

  // Once this install has named accounts, the single shared dashboard password
  // is no longer a way in: it carries the root key's authority and would hand
  // everyone the same access the roles were just created to separate. These
  // three routes therefore step aside and point at the sign-in form instead of
  // half-working.
  const namedAccountsInUse = () => anyUsersExist(opts.db);
  const NAMED_ACCOUNTS_MESSAGE =
    "This install uses named accounts. Sign in with your name and password.";
  // Both password routes answer this when the key a password session binds to
  // (`apiKey` in config.yaml) has no live row.
  const serverApiKeyMissing = () =>
    new AppError("AUTH_INVALID", "Server API key not found — run canonry bootstrap", 401);

  // First-run setup token (#1176): a one-time token, minted once per server
  // start and printed by `canonry serve` on the setup URL. It exists only
  // while a keyless local setup is possible and no password is configured
  // yet: once a password exists the token is void, and a server that needs
  // the root key never mints one. The token lives only in this process — it
  // is never written to disk or config — and dies with the server. Only its
  // SHA-256 digest is kept for comparison, like a session token.
  const firstRunSetupToken = keylessLocalSetup
    && dashboardRequirePassword
    && !opts.config.dashboardPasswordHash
    && !namedAccountsInUse()
    ? crypto.randomBytes(32).toString("hex")
    : null;
  if (firstRunSetupToken !== null) {
    firstRunSetupTokenByServer.set(app, {
      token: firstRunSetupToken,
      tokenHash: hashSessionToken(firstRunSetupToken),
      consumed: false,
    });
  }

  const rejectLegacySessionStoredOnly = async (request: FastifyRequest, reply: FastifyReply) => {
    const header = request.headers[STORED_ONLY_HEADER];
    if (header !== '1' && header !== 'true') return;
    const route = request.routeOptions.url ?? request.url;
    const operation = route.endsWith('/session/setup')
      ? 'POST /api/v1/session/setup'
      : route.endsWith('/session/setup-token')
        ? 'POST /api/v1/session/setup-token'
      : route.endsWith('/session/local')
        ? 'POST /api/v1/session/local'
      : `${request.method.toUpperCase()} /api/v1/session`;
    const error = storedOnlyRefused('Stored-only mode refuses this operation', { operation, access: OperationAccesses.write });
    return reply.status(error.statusCode).send(error.toJSON());
  };
  const legacySessionRouteOptions = {
    onSend: async (_request: FastifyRequest, reply: FastifyReply, payload: unknown) => {
      reply.header(OPERATION_ACCESS_HEADER, OperationAccesses.write);
      return payload;
    },
    preHandler: rejectLegacySessionStoredOnly,
  } as const;

  // While no password is set, a dashboard opened directly on this machine needs
  // none: the same request could already create the password without a key.
  const opensWithoutPassword = (request: FastifyRequest): boolean =>
    dashboardRequirePassword
    && !embed.enabled
    && !opts.config.dashboardPasswordHash
    && keylessLocalSetup
    && isDirectLocalRequest(request);

  app.get(apiPrefix + "/session", legacySessionRouteOptions, async (request, reply) => {
    if (namedAccountsInUse()) {
      return reply.send({ authenticated: false, setupRequired: false });
    }
    if (!dashboardRequirePassword) {
      return reply.send({ authenticated: true, setupRequired: false });
    }
    const sessionId = parseCookieHeader(request.headers.cookie)[SESSION_COOKIE_NAME];
    return reply.send({
      authenticated: Boolean(sessionId && resolveSessionApiKeyId(sessionId)),
      setupRequired: !opts.config.dashboardPasswordHash,
      ...(opensWithoutPassword(request) ? { localAccess: true } : {}),
    });
  });

  // Sign in without a password, for `opensWithoutPassword` requests only. Every
  // other caller gets one answer, whatever the reason, and writes nothing. The
  // origin check then stops another website from signing this browser in.
  app.post(apiPrefix + "/session/local", { ...legacySessionRouteOptions, config: { skipInstanceAuth: true } }, async (request, reply) => {
    if (namedAccountsInUse() || !opensWithoutPassword(request)) {
      const err = authRequired("Sign in to open this dashboard.");
      return reply.status(err.statusCode).send(err.toJSON());
    }
    try {
      assertCookieWriteOrigin(request);
    } catch (err) {
      if (err instanceof AppError) return reply.status(err.statusCode).send(err.toJSON());
      throw err;
    }
    const defaultKey = getDefaultApiKey();
    if (!defaultKey || defaultKey.revokedAt) {
      const err = serverApiKeyMissing();
      return reply.status(err.statusCode).send(err.toJSON());
    }
    const sessionId = opts.db.transaction((tx) => {
      writeAuditLog(tx, auditFromRequest(request, {
        actor: `api-key:${defaultKey.id}`,
        credentialId: null,
        requestId: request.id,
        action: "dashboard-session.created",
        entityType: "dashboard-session",
        diff: { authorizedBy: "local-request" },
      }));
      return createSession(defaultKey, true, tx);
    });
    setSessionCookie(reply, sessionId);
    return reply.send({ authenticated: true });
  });

  // One-time password setup — only works when no password is configured yet.
  app.post<{
    Body: { password?: string };
  }>(apiPrefix + "/session/setup", legacySessionRouteOptions, async (request, reply) => {
    if (namedAccountsInUse()) {
      const err = forbidden(NAMED_ACCOUNTS_MESSAGE);
      return reply.status(err.statusCode).send(err.toJSON());
    }
    if (!dashboardRequirePassword) {
      return reply.send({ authenticated: true, setupRequired: false });
    }
    // The first dashboard password is a standing credential for the default
    // `*` key (see `requestPresentsKey`). Only a request made directly on this
    // machine may set it without that key; anything that reached the server
    // over the network or through a proxy must present the root key itself.
    const found = getDefaultApiKey();
    const defaultKey = found && !found.revokedAt ? found : undefined;
    // Whether the caller holds `apiKey` from config.yaml, live row or not.
    const presentsConfiguredKey = opts.config.apiKey
      ? requestPresentsKey(request, { keyHash: hashApiKey(opts.config.apiKey) })
      : false;
    const presentedRootKey = defaultKey !== undefined && presentsConfiguredKey;
    if (!presentedRootKey && !(keylessLocalSetup && isDirectLocalRequest(request))) {
      // With no live root key, no key can pass. Only the caller who holds the
      // configured key (often revoked but still in config.yaml) is told to
      // rerun bootstrap; telling anyone else would reveal the key's state
      // before authentication.
      const err = presentsConfiguredKey
        ? serverApiKeyMissing()
        : authRequired(
          "Setting the dashboard password requires the root API key (apiKey in config.yaml), unless the request comes directly from this machine to a loopback-bound server that has no external URL, base path, or trusted proxy configured.",
        );
      return reply.status(err.statusCode).send(err.toJSON());
    }

    if (opts.config.dashboardPasswordHash) {
      const err = validationError("Dashboard password is already configured");
      return reply.status(err.statusCode).send(err.toJSON());
    }

    const password = request.body?.password?.trim();
    if (!password || password.length < 8) {
      const err = validationError("Password must be at least 8 characters");
      return reply.status(err.statusCode).send(err.toJSON());
    }

    // Refuse before writing anything: a password saved ahead of this check
    // would stay on disk behind the failed response.
    if (!defaultKey) {
      const err = serverApiKeyMissing();
      return reply.status(err.statusCode).send(err.toJSON());
    }

    // The session binds a digest of the configured password hash, so set it
    // first, and take it back if any write below fails.
    const passwordHash = await hashDashboardPassword(password);
    if (opts.config.dashboardPasswordHash) {
      const err = validationError("Dashboard password is already configured");
      return reply.status(err.statusCode).send(err.toJSON());
    }
    opts.config.dashboardPasswordHash = passwordHash;
    let sessionId: string;
    try {
      sessionId = opts.db.transaction((tx) => {
        // Audit which key the password now signs in to and how the caller was
        // allowed to set it. Never the password, in any form.
        writeAuditLog(tx, auditFromRequest(request, {
          actor: `api-key:${defaultKey.id}`,
          credentialId: presentedRootKey ? defaultKey.id : null,
          requestId: request.id,
          action: "dashboard-password.created",
          entityType: "dashboard-password",
          diff: { authorizedBy: presentedRootKey ? "root-api-key" : "local-request" },
        }));
        const created = createSession(defaultKey, true, tx);
        // config.yaml goes last, inside the transaction: a failed write rolls
        // back the audit row and the session, while `saveConfigPatch` can never
        // take a saved password back off disk if a later step failed. It also
        // never writes the hash from `opts.config`, so name it here.
        persistConfigPatch(opts.config, { setDashboardPasswordHash: passwordHash });
        return created;
      });
    } catch (err) {
      opts.config.dashboardPasswordHash = undefined;
      throw err;
    }

    setSessionCookie(reply, sessionId);
    return reply.send({ authenticated: true });
  });

  // First-run setup with the one-time token `canonry serve` prints on the
  // setup URL (#1176). Clicking the link mints the session without a password
  // to invent or store: the trust is "you can read this terminal", the same
  // trust the config file already assumes. The token is single-use, lives
  // only in this process, and is void once a password is configured — it can
  // never bypass a password that exists. The request must also be direct and
  // local, so a token that leaks to a remote caller still cannot mint.
  app.post<{
    Body: { token?: string };
  }>(apiPrefix + "/session/setup-token", { ...legacySessionRouteOptions, config: { skipInstanceAuth: true } }, async (request, reply) => {
    if (namedAccountsInUse()) {
      const err = forbidden(NAMED_ACCOUNTS_MESSAGE);
      return reply.status(err.statusCode).send(err.toJSON());
    }
    if (!dashboardRequirePassword) {
      return reply.send({ authenticated: true, setupRequired: false });
    }
    if (!(keylessLocalSetup && isDirectLocalRequest(request))) {
      const err = authRequired(
        "Setting up with the first-run token requires a request made directly from this machine to a loopback-bound server that has no external URL, base path, or trusted proxy configured.",
      );
      return reply.status(err.statusCode).send(err.toJSON());
    }
    if (opts.config.dashboardPasswordHash) {
      const err = validationError("Dashboard password is already configured");
      return reply.status(err.statusCode).send(err.toJSON());
    }
    const stored = firstRunSetupTokenByServer.get(app);
    if (stored === undefined || stored.consumed) {
      return reply.status(401).send({
        error: { code: "AUTH_INVALID", message: "Invalid or expired setup token" },
      });
    }
    const presented = request.body?.token?.trim() ?? "";
    const presentedHash = presented ? hashSessionToken(presented) : "";
    // Compare digests in constant time; a wrong-length digest can never match.
    if (presentedHash.length !== stored.tokenHash.length
      || !crypto.timingSafeEqual(Buffer.from(presentedHash, "hex"), Buffer.from(stored.tokenHash, "hex"))) {
      return reply.status(401).send({
        error: { code: "AUTH_INVALID", message: "Invalid or expired setup token" },
      });
    }
    const defaultKey = getDefaultApiKey();
    if (!defaultKey || defaultKey.revokedAt) {
      const err = serverApiKeyMissing();
      return reply.status(err.statusCode).send(err.toJSON());
    }
    const sessionId = opts.db.transaction((tx) => {
      writeAuditLog(tx, auditFromRequest(request, {
        actor: `api-key:${defaultKey.id}`,
        credentialId: null,
        requestId: request.id,
        action: "dashboard-session.created",
        entityType: "dashboard-session",
        diff: { authorizedBy: "setup-token" },
      }));
      return createSession(defaultKey, true, tx);
    });
    // The token is spent only after the session and audit transaction
    // commits: a failed persistence leaves the link usable, so the operator
    // can retry it, and a successful retry leaves exactly one session and
    // one audit event. This stays single-use — nothing awaits between the
    // check above and the spend here, so no second request can interleave.
    stored.consumed = true;
    setSessionCookie(reply, sessionId);
    return reply.send({ authenticated: true });
  });

  // Rate-limit and concurrency-cap legacy dashboard login attempts so an
  // unauthenticated caller cannot brute-force the password or saturate the
  // libuv scrypt threadpool.
  const LEGACY_LOGIN_MAX_FAILURES = 10;
  const LEGACY_LOGIN_WINDOW_MS = 15 * 60_000;
  const LEGACY_LOGIN_MAX_GLOBAL_INFLIGHT = 8;
  const LEGACY_LOGIN_MAX_CALLER_INFLIGHT = 2;
  const legacyLoginLimiter = new LoginAttemptLimiter(LEGACY_LOGIN_MAX_FAILURES, LEGACY_LOGIN_WINDOW_MS);
  const legacyLoginInflightByCaller = new Map<string, number>();
  let legacyLoginGlobalInflight = 0;

  // Login with dashboard password or API key.
  app.post<{
    Body: { password?: string; apiKey?: string };
  }>(apiPrefix + "/session", legacySessionRouteOptions, async (request, reply) => {
    if (namedAccountsInUse()) {
      const err = forbidden(NAMED_ACCOUNTS_MESSAGE);
      return reply.status(err.statusCode).send(err.toJSON());
    }
    if (!dashboardRequirePassword) {
      return reply.send({ authenticated: true, setupRequired: false });
    }
    const password = request.body?.password?.trim();
    const apiKey = request.body?.apiKey?.trim();

    if (password) {
      if (!opts.config.dashboardPasswordHash) {
        const err = validationError(
          "No dashboard password configured — use /session/setup first",
        );
        return reply.status(err.statusCode).send(err.toJSON());
      }
      const callerKey = resolveCallerKey(request, trustProxy !== false) ?? "unidentified";
      const nowMs = Date.now();
      if (legacyLoginLimiter.isBlocked(callerKey, nowMs)) {
        return reply.status(429).send({
          error: { code: "RATE_LIMITED", message: "Too many failed sign-in attempts. Wait before trying again." },
        });
      }
      const callerInflight = legacyLoginInflightByCaller.get(callerKey) ?? 0;
      if (legacyLoginGlobalInflight >= LEGACY_LOGIN_MAX_GLOBAL_INFLIGHT || callerInflight >= LEGACY_LOGIN_MAX_CALLER_INFLIGHT) {
        return reply.status(429).send({
          error: { code: "RATE_LIMITED", message: "Too many concurrent sign-in requests. Try again shortly." },
        });
      }
      legacyLoginGlobalInflight += 1;
      legacyLoginInflightByCaller.set(callerKey, callerInflight + 1);
      const storedHash = opts.config.dashboardPasswordHash;
      let verification: DashboardPasswordVerifyResult;
      try {
        verification = await verifyDashboardPassword(
          password,
          storedHash,
        );
      } finally {
        legacyLoginGlobalInflight -= 1;
        const remaining = (legacyLoginInflightByCaller.get(callerKey) ?? 1) - 1;
        if (remaining <= 0) legacyLoginInflightByCaller.delete(callerKey);
        else legacyLoginInflightByCaller.set(callerKey, remaining);
      }
      const onDisk = verification.ok && verification.needsRehash && persistedConfigPath !== undefined
        ? loadConfigRaw(persistedConfigPath)
        : null;
      if (!verification.ok || (onDisk && onDisk.dashboardPasswordHash !== storedHash)) {
        legacyLoginLimiter.recordFailure(callerKey, Date.now());
        return reply.status(401).send({
          error: { code: "AUTH_INVALID", message: "Incorrect password" },
        });
      }
      legacyLoginLimiter.clear(callerKey);
      // Transparent migration: a successful login against the legacy
      // unsalted SHA-256 hash rewrites the config with a fresh scrypt hash
      // so the next login no longer needs the legacy fallback path. A config
      // built in memory migrates in memory.
      if (verification.needsRehash) {
        if (persistedConfigPath !== undefined && fs.existsSync(persistedConfigPath) && (
          !onDisk || typeof onDisk !== "object" || Array.isArray(onDisk)
          || !onDisk.apiUrl || !onDisk.database || !onDisk.apiKey
        )) {
          throw new Error("Cannot migrate dashboard password: config.yaml is unreadable or invalid");
        }
        const migratedHash = await hashDashboardPassword(password);
        if (persistedConfigPath !== undefined) {
          saveConfig({ ...(onDisk ?? opts.config), dashboardPasswordHash: migratedHash }, persistedConfigPath);
        }
        opts.config.dashboardPasswordHash = migratedHash;
      }
      if (!createPasswordSession(reply)) {
        const err = serverApiKeyMissing();
        return reply.status(err.statusCode).send(err.toJSON());
      }
      return reply.send({ authenticated: true });
    }

    if (apiKey) {
      const callerKey = resolveCallerKey(request, trustProxy !== false) ?? "unidentified";
      if (legacyLoginLimiter.isBlocked(callerKey, Date.now())) {
        return reply.status(429).send({
          error: { code: "RATE_LIMITED", message: "Too many failed sign-in attempts. Wait before trying again." },
        });
      }
      const key = opts.db
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.keyHash, hashApiKey(apiKey)))
        .get();

      if (!key || key.revokedAt) {
        legacyLoginLimiter.recordFailure(callerKey, Date.now());
        const err = authInvalid();
        return reply.status(err.statusCode).send(err.toJSON());
      }
      legacyLoginLimiter.clear(callerKey);

      opts.db
        .update(apiKeys)
        .set({ lastUsedAt: new Date().toISOString() })
        .where(eq(apiKeys.id, key.id))
        .run();

      setSessionCookie(reply, createSession(key));
      return reply.send({ authenticated: true });
    }

    const err = validationError("Either password or apiKey is required");
    return reply.status(err.statusCode).send(err.toJSON());
  });

  app.delete(apiPrefix + "/session", legacySessionRouteOptions, async (request, reply) => {
    try {
      assertCookieWriteOrigin(request);
    } catch (err) {
      if (err instanceof AppError) {
        return reply.status(err.statusCode).send(err.toJSON());
      }
      throw err;
    }
    const sessionId = parseCookieHeader(request.headers.cookie)[SESSION_COOKIE_NAME];
    clearSession(sessionId);
    reply.header(
      "set-cookie",
      serializeSessionCookie({
        name: SESSION_COOKIE_NAME,
        value: null,
        path: sessionCookiePath,
        secure: sessionCookieSecure,
        ttlMs: SESSION_TTL_MS,
      }),
    );
    return reply.status(204).send();
  });

  const LATEST_RELEASE_TTL_MS = 5 * 60 * 1000;
  let latestReleaseCache: {
    value: import("@canonry/canonry-contracts").CcAvailableRelease | null;
    expiresAt: number;
  } | null = null;
  const discoverLatestRelease = async (): Promise<
    import("@canonry/canonry-contracts").CcAvailableRelease | null
  > => {
    const now = Date.now();
    if (latestReleaseCache && latestReleaseCache.expiresAt > now) {
      return latestReleaseCache.value;
    }
    const probed = await probeLatestRelease().catch((err: unknown) => {
      app.log.warn({ err }, "Common Crawl latest-release probe failed");
      return null;
    });
    const value = probed
      ? {
          release: probed.release,
          vertexUrl: probed.vertexUrl,
          edgesUrl: probed.edgesUrl,
          vertexBytes: probed.vertexBytes,
          edgesBytes: probed.edgesBytes,
          lastModified: probed.lastModified,
        }
      : null;
    latestReleaseCache = { value, expiresAt: now + LATEST_RELEASE_TTL_MS };
    return value;
  };

  // LLM-backed "Why this?" explainer for content recommendations. Injected
  // into api-routes so the package stays LLM-agnostic — canonry owns the
  // pi-ai + capability-tier wiring. Falls back to a clean 503 when no
  // provider is configured (handled inside the explainer factory).
  const explainContentRecommendation = createRecommendationExplainer({
    config: opts.config,
  });
  // LLM-backed structured BRIEF synthesizer (brief mode). Same plumbing as the
  // explainer; gated to ownable targets by the route. 503 when no provider.
  const briefContentRecommendation = createRecommendationBriefSynthesizer({
    config: opts.config,
  });

  const dispatchResearchRun = (runId: string, projectId: string, trigger?: OutcomeTrigger) => {
    executeResearchRun(opts.db, registry, runId, projectId, { trigger }).catch((err: unknown) => {
      app.log.error({ runId, err }, 'Research run failed');
    });
  };

  const sentimentWorker = new SentimentWorker(opts.db, {
    configuration: loadSentimentInstallConfig,
    classifier: configuration => createConfiguredSentimentClassifier(configuration, registry, loadSentimentInstallConfig),
    prepare: input => {
      const built = buildJevSentimentRequest(input);
      return built.ok ? { ok: true, estimatedInputTokens: built.estimate.inputTokens } : built;
    },
  });
  const sentimentPoller = createSentimentPoller(
    () => sentimentWorker.tick(),
    () => { log.error("sentiment.worker-failed", { reason: "Stored sentiment worker could not finish its tick." }); },
  );
  const pollSentiment = sentimentPoller.poll;
  let sentimentTimer: ReturnType<typeof setInterval> | undefined;
  runCoordinator.onSentimentCompleted = async () => { pollSentiment(); };

  // Every recompute of the stored per-snapshot answer fields after an
  // identity change goes through one per-project queue
  // (`createAnswerFieldRecomputeQueue`): a project alias change
  // (`answer_mentioned` and the competitor fields) and a competitor names
  // change, curated or auto-detected (`competitor_overlap`,
  // `recommended_competitors` only; a competitor's names say nothing about
  // the project's own mention). Passes run in chunks that yield to the event
  // loop, never interleave for one project, and re-read the identity between
  // chunks, so an older pass never overwrites a newer one. A sweep, fill or
  // batch ingest still recording with an older identity rescores its own run
  // when it finishes (`reconcileRunAnswerFields`).
  const answerFieldRecomputes = createAnswerFieldRecomputeQueue({ db: opts.db });
  // The queue lives in memory, so every request also marks the project
  // (`projects.answer_fields_recompute`: `full` or `competitors`, the wider
  // scope winning). Only the pass that served the project's LATEST request
  // clears the mark, and only once no full recompute is still owed (a failed
  // full pass is not paid by a later competitors-only one). A restart that
  // kills a pass, or the queue before it, leaves the mark, and boot requeues
  // the project (`resumeAnswerFieldRecomputes`), so the stored competitor
  // columns are never left split between two identities.
  const recomputeDebts = new Map<string, { latest: number; latestFull: number }>();
  let recomputeSequence = 0;
  const markAnswerFieldRecompute = (projectId: string, full: boolean): void => {
    opts.db.update(projects)
      .set({ answerFieldsRecompute: full ? "full" : sql`CASE WHEN ${projects.answerFieldsRecompute} = 'full' THEN 'full' ELSE 'competitors' END` })
      .where(eq(projects.id, projectId))
      .run();
  };
  const requestAnswerFieldRecompute = (
    projectId: string,
    projectName: string,
    scope: AnswerFieldRecomputeRequest,
    reason: string,
  ): void => {
    const sequence = ++recomputeSequence;
    const debt = recomputeDebts.get(projectId) ?? { latest: 0, latestFull: 0 };
    debt.latest = sequence;
    if (scope.full) debt.latestFull = sequence;
    recomputeDebts.set(projectId, debt);
    try { markAnswerFieldRecompute(projectId, scope.full === true); }
    catch (err) { app.log.error({ err, projectId }, "could not mark the owed answer field recompute"); }
    answerFieldRecomputes.request(projectId, scope).then(
      (pass) => {
        // A full pass recomputes everything, so it pays every full request
        // made before this one (a later one may still be queued).
        if (pass.full && debt.latestFull <= sequence) debt.latestFull = 0;
        try {
          if (debt.latest === sequence && debt.latestFull === 0) {
            opts.db.update(projects).set({ answerFieldsRecompute: null }).where(eq(projects.id, projectId)).run();
            if (recomputeDebts.get(projectId) === debt) recomputeDebts.delete(projectId);
          } else if (debt.latestFull === 0) {
            opts.db.update(projects).set({ answerFieldsRecompute: "competitors" })
              .where(and(eq(projects.id, projectId), eq(projects.answerFieldsRecompute, "full")))
              .run();
          }
        } catch (err) {
          app.log.error({ err, projectId }, "could not clear the owed answer field recompute");
        }
        app.log.info(
          { projectId, projectName, reason, full: pass.full, ...pass.result },
          "identity changed: recomputed stored answer fields on historical snapshots",
        );
      },
      (err: unknown) => {
        app.log.error(
          { err, projectId, projectName, reason },
          "identity-triggered answer field recompute failed",
        );
      },
    );
  };
  const resumeAnswerFieldRecomputes = (): void => {
    const owed = opts.db.select({ id: projects.id, name: projects.name, scope: projects.answerFieldsRecompute })
      .from(projects)
      .where(isNotNull(projects.answerFieldsRecompute))
      .all();
    for (const project of owed) {
      requestAnswerFieldRecompute(project.id, project.name, { full: project.scope === "full" }, "resume-after-restart");
    }
  };
  const recomputeCompetitorFields = (projectId: string, projectName: string): void => {
    requestAnswerFieldRecompute(projectId, projectName, {}, "competitor-names");
  };
  // Answer-derived competitor aliases: detected from stored answers only
  // (never a competitor's website). The unattended passes (after every
  // completed or partial non-probe sweep, a competitor add, an unblock, a
  // market pin write that changes the pins) follow the project's
  // `competitorAutoAliases` mode, read when the pass starts: `off` runs none,
  // `preview` (every project's default) scores the stored answers and logs
  // what it would add or remove without storing anything, `apply` stores the
  // names. An explicit apply-now
  // (`POST /competitor-auto-aliases`, `canonry competitor aliases detect
  // --apply`) goes straight to the runner and stores in every mode.
  const competitorAutoAliases = createCompetitorAutoAliasRunner({
    db: opts.db,
    readAnchors: extractStoredAnswerAnchors,
    onNamesChanged: recomputeCompetitorFields,
  });
  const competitorAutoAliasReasons = new Map<string, string[]>();
  const competitorAutoAliasPasses = createProjectPassQueue(async (projectId: string): Promise<void> => {
    // Never on the caller's tick: the completion path and the route return first.
    await yieldToEventLoop();
    const reason = (competitorAutoAliasReasons.get(projectId) ?? []).join(",");
    competitorAutoAliasReasons.delete(projectId);
    const project = opts.db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!project || project.competitorAutoAliases === "off") return;
    if (project.competitorAutoAliases === "apply") {
      // The runner logs its own failures.
      await competitorAutoAliases.request(projectId, reason).catch(() => undefined);
      return;
    }
    const detection = await previewCompetitorAutoAliases(opts.db, project, { readAnchors: extractStoredAnswerAnchors });
    const wouldAdd = detection.competitors.flatMap((competitor) => competitor.added.map((name) => `${competitor.domain}: ${name}`));
    const wouldRemove = detection.competitors.flatMap((competitor) => competitor.removed.map((entry) => `${competitor.domain}: ${entry.name}`));
    app.log.info(
      {
        projectId,
        projectName: project.name,
        reason,
        mode: "preview",
        runs: detection.scan.runs,
        snapshots: detection.scan.snapshots,
        wouldAdd: wouldAdd.slice(0, 20),
        wouldAddCount: wouldAdd.length,
        wouldRemove: wouldRemove.slice(0, 20),
        wouldRemoveCount: wouldRemove.length,
      },
      "competitor auto aliases (preview): stored nothing; set the project to apply, or run detect --apply, to store them",
    );
  });
  const scheduleCompetitorAutoAliases = (projectId: string, reason: string): void => {
    competitorAutoAliasReasons.set(projectId, [...(competitorAutoAliasReasons.get(projectId) ?? []), reason]);
    competitorAutoAliasPasses.request(projectId).catch((err: unknown) => {
      app.log.error({ err, projectId, reason }, "competitor auto alias pass failed");
    });
  };
  runCoordinator.onAnswersRecorded = (runId: string, projectId: string) => {
    scheduleCompetitorAutoAliases(projectId, `run:${runId}`);
  };
  app.addHook("onClose", async () => {
    await competitorAutoAliasPasses.settled();
    await competitorAutoAliases.settled();
    await answerFieldRecomputes.settled();
  });
  app.addHook("onReady", async () => { resumeAnswerFieldRecomputes(); });
  app.addHook("onReady", async () => { sentimentTimer = setInterval(pollSentiment, 5_000); sentimentTimer.unref(); pollSentiment(); });
  app.addHook("onClose", async () => { await seoRuntime.stop(); });
  app.addHook("onClose", async () => { clearInterval(sentimentTimer); sentimentPoller.stop(); await sentimentPoller.settled(); });

  const providerModelCatalog = createProviderModelCatalog(registry);
  // Aero, analysis and classification on OpenRouter take their models from
  // this same catalog (one fetch, one cache lifetime) instead of pi-ai's fixed list.
  // Their key may come from OPENROUTER_API_KEY alone, which registers no sweep
  // provider; the catalog is then read with that key, in the same cache entry.
  const aeroOpenRouterCatalog = providerModelCatalog.orUnregistered(() => {
    const apiKey = resolveApiKeyFor(ProviderNames.openrouter, opts.config);
    return apiKey
      ? { adapter: openrouterAdapter, config: { provider: ProviderNames.openrouter, apiKey, quotaPolicy: DEFAULT_PROVIDER_QUOTA } }
      : undefined;
  });
  const disconnectOpenRouterModels = openRouterModels.connect({
    read: () => aeroOpenRouterCatalog.read(ProviderNames.openrouter),
    cached: () => aeroOpenRouterCatalog.cached(ProviderNames.openrouter),
  });
  app.addHook("onClose", async () => { disconnectOpenRouterModels(); });
  const recordProviderChange = (
    name: string,
    before: RegisteredProvider | undefined,
    after: RegisteredProvider | undefined,
    auditContext: Parameters<NonNullable<ApiRoutesOptions['onProviderUpdate']>>[5],
    savedSettingsChanged = false,
  ): void => {
    const beforeConfig = summarizeProviderConfig(before);
    const afterConfig = summarizeProviderConfig(after);
    const apiKeyRotated = Boolean(before) && Boolean(after?.config.apiKey)
      && before?.config.apiKey !== after?.config.apiKey;
    const apiKeyRemoved = Boolean(before?.config.apiKey) && !after?.config.apiKey;
    const credentialsChanged = before?.config.vertexCredentials !== after?.config.vertexCredentials;
    const endpointChanged = before?.config.baseUrl !== after?.config.baseUrl || before?.config.cdpEndpoint !== after?.config.cdpEndpoint;
    if (!savedSettingsChanged && !apiKeyRotated && !apiKeyRemoved && !credentialsChanged && !endpointChanged && JSON.stringify(beforeConfig) === JSON.stringify(afterConfig)) return;
    const affectedProjects = opts.db.select({ id: projects.id, providers: projects.providers }).from(projects).all()
      .filter(project => project.providers.length === 0 || project.providers.includes(name));
    const projectIds = affectedProjects.length ? affectedProjects.map(project => project.id) : [null];
    for (const projectId of projectIds) {
      writeAuditLog(opts.db, {
        projectId,
        actor: auditContext?.actor ?? 'api',
        userAgent: auditContext?.userAgent,
        actorSession: auditContext?.actorSession,
        credentialId: auditContext?.credentialId,
        requestId: auditContext?.requestId,
        action: after ? (before ? 'provider.updated' : 'provider.created') : 'provider.removed',
        entityType: 'provider',
        entityId: name,
        diff: {
          before: before ? beforeConfig : null,
          after: afterConfig,
          ...(apiKeyRotated ? { apiKeyRotated: true } : {}),
          ...(apiKeyRemoved ? { apiKeyRemoved: true } : {}),
          ...(credentialsChanged ? { credentialsChanged: true } : {}),
          ...(endpointChanged ? { endpointChanged: true } : {}),
          ...(savedSettingsChanged ? { savedSettingsChanged: true } : {}),
        },
      });
    }
  };
  // Keyed like the connection revision, with the install's own key.
  const connectionTests = createProviderConnectionTestStore(opts.db, opts.config.apiKey);
  const settingsHost = {
    config: opts.config,
    configPath: persistedConfigPath,
    db: opts.db,
    registry,
    apiAdapters: API_ADAPTERS,
    browserAdapter: cdpChatgptAdapter,
    executingBatches: () => jobRunner.getExecutingBatchRegistrations(),
    refreshSummary: () => { providerSummary.splice(0, providerSummary.length, ...providerSummaries(registry, opts.config)); },
  };
  const seoSettings = createSeoSettingsController({
    ...settingsHost,
    persist: (seo) => persistConfigPatch(persistedConfigPath && fs.existsSync(persistedConfigPath) ? { seo } : { ...opts.config, seo }),
    aiAnswerProjects: (provider) => providerConnectionSettings(opts.db, providerSettings.connections().filter(item => item.name === provider), API_ADAPTERS.map(providerAdapterInfo))[0]?.usage.projectCount ?? 0,
  });
  const providerSettings = createProviderSettingsController({
    ...settingsHost,
    persist: (name, entry) => persistConfigPatch(
      persistedConfigPath && fs.existsSync(persistedConfigPath) ? {} : opts.config,
      { providerReplacement: { name, entry } },
    ),
    recordChange: recordProviderChange,
    connectionTests,
  });
  const backlinkExtractQueue = createBacklinkExtractQueue((runId, projectId, release) =>
    executeBacklinkExtract(opts.db, runId, projectId, { release }),
  );
  await app.register(apiRoutes, {
    // Outcome telemetry reported from route code (`app.emitOutcome`).
    onOutcome: handleRouteOutcome,
    db: opts.db,
    claimScheduledSync,
    canContinueScheduledSync: () => refreshQueue.canStart(),
    sentiment: {
      install: sentimentInstall,
      previewSecret: opts.config.apiKey,
      estimate: input => { const built = buildJevSentimentRequest(input); return built.estimate?.inputTokens ?? 0; },
    },
    routePrefix: apiPrefix,
    // Agent-surface usage (MCP, Aero, raw API). CLI and dashboard requests are
    // measured elsewhere and skipped inside.
    onRequestCompleted: createApiUsageTelemetry(),
    skipAuth: false,
    sessionCookieName: SESSION_COOKIE_NAME,
    resolveSessionApiKeyId,
    // Named-account sessions ride the same cookie path as the older dashboard
    // cookie, so a sub-path mount behaves the same for both. `secure` is only
    // forced ON: the config flag knows an https public URL when there is one,
    // but it cannot see a reverse proxy terminating TLS in front of a
    // plain-http bind. Passing `false` there would mark the cookie insecure on
    // exactly the deployment that needs it most, so an unset flag defers to
    // how the request actually arrived.
    userSessionCookie: {
      path: sessionCookiePath,
      ...(sessionCookieSecure ? { secure: true } : {}),
    },
    chatgptAccounts,
    chatgptPreferredModel: () => preferredChatGptModel(opts.config),
    dashboardPath: basePath ?? "/",
    // Whether an operator has declared which hops to believe. The per-caller
    // sign-in budget depends on this being the truth rather than something
    // inferred from a header the caller controls.
    trustProxyConfigured: trustProxy !== false,
    ...(embed.enabled && embed.projectTabs ? { embedProjectTabs: embed.projectTabs } : {}),
    explainContentRecommendation,
    briefContentRecommendation,
    isPublicTelemetryModel: (provider, model) => isAgentProviderId(provider) && isAgentModelAvailable(provider, model),
    briefPromptVersion: RECOMMENDATION_BRIEF_PROMPT_VERSION,
    // On-disk paths the daemon depends on. The api-routes plugin uses these
    // to fail loud (HTTP 503) when the operator wipes the DB or config out
    // from under a running serve — SQLite holds the inode open across
    // `unlink`, so without this the daemon keeps serving stale data from
    // an orphaned file and `rm ~/.canonry/data.db` silently does nothing.
    //
    // Only attach `configPath` if it actually exists at construction time:
    // production always boots via `serveCommand`, which calls `loadConfig()`
    // and would have thrown if the file were missing; tests that construct
    // `createServer` directly (bypassing `loadConfig`) won't have written
    // a config and shouldn't get 503s from a stub-missing file.
    runtimeStatePaths: {
      databasePath: runtimeDatabasePath,
      configPath: fs.existsSync(runtimeConfigPath) ? runtimeConfigPath : null,
    },
    // Snapshot the bundled skill trees (version + file hashes) so the
    // `agent.skills.current` doctor check can flag a `~/.claude/skills/` install
    // that has drifted behind this build. Best-effort: if the bundled assets
    // can't be resolved the check simply skips rather than failing boot.
    bundledSkills: (() => {
      try {
        return getBundledSkillSnapshots();
      } catch {
        return undefined;
      }
    })(),
    getAgentPluginState: opts.getAgentPluginState,
    // Powers the `canonry.version.current` doctor check. Non-blocking.
    getUpdateStatus: () => getServerUpdateStatus(),
    allowLoopbackWebhooks,
    appVersion: PACKAGE_VERSION,
    // Wall-clock budget for one incremental Vercel drain. This is the only lever
    // that decides whether a source catches up or falls further behind, and it
    // was previously reachable only from tests, so a source losing ground could
    // not be rescued without shipping code. Unset keeps the built-in default.
    vercelSyncDeadlineMs: resolveVercelSyncDeadlineMs(process.env),
    cloudflareQueueSyncDeadlineMs: resolveCloudflareQueueSyncDeadlineMs(process.env),
    researchAllowViewers,
    researchViewerDailyRunLimit,
    // Local-only Aero agent routes. Registered here so they inherit api-routes'
    // auth plugin — bare `registerAgentRoutes(app, ...)` would skip auth.
    credentials: credentialChecker,
    getMcpHealth,
    oauthResourceUrl: publicOrigin
      ? `${publicOrigin}${`${basePath ?? "/"}api/v1/mcp`.replace("//", "/")}`
      : undefined,
    registerAuthenticatedRoutes: async (scope) => {
      // MCP over Streamable HTTP. Registered HERE, not on the root app, so it
      // inherits the api-routes auth hook — the root app has none, and a route
      // mounted there would serve MCP unauthenticated.
      registerMcpHttpRoutes(scope, {
        selfApiUrl: opts.config.apiUrl,
        issuer: publicOrigin,
        db: opts.db,
        // Same non-blocking cache as /health, so hosted agents see the notice too.
        getUpdateAvailable: () => checkLatestVersionForServer(),
      });
      // Operator-only OAuth routes: inside the authenticated scope, behind the
      // api-key auth and the admin gate, while /oauth/* stays public.
      registerOAuthAdminRoutes(scope, { db: opts.db });
      // Aero kill-switch: don't serve the interactive agent routes when disabled.
      if (!sessionRegistry) return;
      registerAgentRoutes(scope, { db: opts.db, sessionRegistry, viewerSessions: viewerAeroSessions });
    },
    getGoogleAuthConfig: () => getGoogleAuthConfig(opts.config),
    googleSignInService: googleSignInService(),
    googleSignInSources: googleSignInSources(),
    getPlacesConfig: () => getPlacesConfig(opts.config),
    // Resolved fresh each call so a key added at runtime (settings API) shows
    // up immediately in the `config.agent-providers` doctor check.
    getAgentProviderSummary: () =>
      buildAgentProvidersResponse(opts.config).providers,
    getAgentPin: () => describeAgentPin(opts.config),
    getGoogleMarketingDoctorInput: (ctx) => {
      if (!ctx.project) return null;
      const googleAds = opts.db.select().from(googleAdsConnections)
        .where(eq(googleAdsConnections.projectId, ctx.project.id)).get();
      const gtm = opts.db.select().from(gtmConnections)
        .where(eq(gtmConnections.projectId, ctx.project.id)).get();
      const googleAdsCredential = getGoogleAdsConnection(opts.config, ctx.project.id);
      const gtmCredential = getGtmConnection(opts.config, ctx.project.id);
      // Disconnect deliberately retains redacted evidence rows while deleting
      // credentials and clearing selection metadata. Doctor must mirror the
      // public status routes: a retained row without an active OAuth access
      // token is not a broken connection.
      const googleAdsConnected = Boolean(googleAdsCredential?.accessToken);
      const gtmConnected = Boolean(gtmCredential?.accessToken);
      return {
        googleAds: googleAds && googleAdsConnected
          ? {
              credentialsPresent: Boolean(
                googleAdsCredential?.accessToken || googleAdsCredential?.refreshToken,
              ),
              grantedScopes: googleAds.scopes,
              selectedLoginCustomerId: googleAds.selectedLoginCustomerId,
              selectedCustomerId: googleAds.selectedCustomerId,
              latestSnapshotAt: [
                googleAds.lastInventorySnapshotAt,
                googleAds.lastMetricsSnapshotAt,
              ].filter((value): value is string => Boolean(value)).sort().at(-1) ?? null,
            }
          : null,
        gtm: gtm && gtmConnected
          ? {
              credentialsPresent: Boolean(gtmCredential?.accessToken || gtmCredential?.refreshToken),
              grantedScopes: gtm.scopes,
              selectedAccountId: gtm.selectedAccountId,
              selectedContainerId: gtm.selectedContainerId,
              selectedWorkspaceId: gtm.selectedWorkspaceId,
              latestSnapshotAt: gtm.lastSnapshotAt,
            }
          : null,
      };
    },
    googleConnectionStore,
    googleStateSecret,
    publicUrl: googlePublicUrl,
    googleMarketingCredentialStore,
    googleMarketingOAuth,
    googleMarketingOAuthScopes: {
      [GoogleMarketingProviders["google-ads"]]: [GOOGLE_ADS_OAUTH_SCOPE],
      [GoogleMarketingProviders.gtm]: [GTM_READONLY_SCOPE],
    },
    googleMarketingLiveReader,
    assessConversionTrackingIntegrity: ({ contract, googleAdsSnapshot, gtmSnapshot }) => {
      const googleAdsInventory = googleAdsSnapshot?.payload.kind === "inventory"
        ? googleAdsSnapshot.payload.data
        : null;
      const gtmLiveGraph = gtmSnapshot?.payload.kind === "container"
        ? gtmSnapshot.payload.data.live
        : gtmSnapshot?.payload.kind === "live"
          ? gtmSnapshot.payload.data
          : null;
      return assessConversionTrackingIntegrity({
        contract,
        googleAdsInventory,
        googleAdsEvidenceId: googleAdsSnapshot?.metadata.id,
        gtmLiveGraph,
        gtmEvidenceId: gtmSnapshot?.metadata.id,
        evaluatedAt: new Date().toISOString(),
      });
    },
    onGoogleAdsSyncRequested: runGoogleAdsMarketingSync,
    onGtmSyncRequested: runGtmMarketingSync,
    onGscSyncRequested: (
      runId: string,
      projectId: string,
      syncOpts?: { days?: number; full?: boolean },
    ) => {
      const connection = projectGoogleConnection(projectId, "gsc");
      if (!connectionGoogleClient(opts.config, connection)) {
        const message = "GSC sync requested but Google OAuth credentials are not configured in the local config";
        app.log.error(message);
        reportUnstartedRun(opts.db, runId, projectId, RunKinds["gsc-sync"], FeatureNames.search_console, "sync", OutcomeReasonCodes.NOT_CONNECTED, message);
        return;
      }
      refreshQueue.track(executeGscSync(opts.db, runId, projectId, {
        ...syncOpts,
        config: opts.config,
        saveConfigPatch: persistConfigPatch,
      })
        // executeGscSync resolves true only when the sync completed, so a full
        // sitemap-coverage refresh chains directly off success. It resolves
        // false for a run it did not claim or that was cancelled. `gsc-sync`
        // itself inspects NO URLs, so this chain is the only thing that can
        // move index coverage — which is why a user-initiated sync is not
        // subject to the hour-long scheduled spacing.
        .then((claimed) => {
          if (!claimed) return;
          refreshQueue.releaseSlot();
          return maybeRefreshGscCoverage(opts.db, opts.config, projectId, coverageRefreshDeps, Date.now(), {
            userInitiated: runWasUserInitiated(opts.db, runId),
          });
        })
        .catch((err: unknown) => {
          app.log.error({ runId, err }, "GSC sync failed");
        }));
    },
    onInspectSitemapRequested: (
      runId: string,
      projectId: string,
      inspectOpts?: { sitemapUrl?: string },
    ) => {
      const connection = projectGoogleConnection(projectId, "gsc");
      if (!connectionGoogleClient(opts.config, connection)) {
        const message = "Inspect sitemap requested but Google OAuth credentials are not configured";
        app.log.error(message);
        reportUnstartedRun(opts.db, runId, projectId, RunKinds["inspect-sitemap"], FeatureNames.search_console, "inspect", OutcomeReasonCodes.NOT_CONNECTED, message);
        return;
      }
      executeInspectSitemap(opts.db, runId, projectId, {
        ...inspectOpts,
        config: opts.config,
        saveConfigPatch: persistConfigPatch,
      }).catch((err: unknown) => {
        app.log.error({ runId, err }, "Inspect sitemap failed");
      });
    },
    onGbpSyncRequested: (
      runId: string,
      projectId: string,
      syncOpts?: {
        locationNames?: string[];
        daysOfMetrics?: number;
        monthsOfKeywords?: number;
      },
    ) => {
      runGbpSync(runId, projectId, syncOpts);
    },
    adsCredentialStore,
    verifyAdsAccount,
    adsReader,
    adsLiveDeliveryReader,
    // Reporting only: lets the route state the true upstream HTTP ceiling
    // (reader-call budget x pages per reader call) instead of implying that a
    // reader call is one request.
    adsLiveDeliveryMaxPagesPerReaderCall: OPENAI_ADS_MAX_PAGES,
    adsOperator,
    onAdsSyncRequested: (runId: string, projectId: string) => {
      runAdsSync(runId, projectId);
    },
    getBacklinksStatus: () => ({
      duckdbInstalled: isDuckdbInstalled(),
      duckdbVersion: readInstalledVersion() ?? undefined,
      duckdbSpec: DUCKDB_SPEC,
      pluginDir: PLUGIN_DIR,
    }),
    onInstallBacklinks: async () => {
      const result = await installDuckdb({
        onLog: (line) => app.log.info({ line }, "duckdb install"),
      });
      return {
        installed: true,
        version: result.version,
        path: result.path,
        alreadyPresent: result.alreadyPresent,
      };
    },
    onReleaseSyncRequested: (syncId: string, release: string) => {
      executeReleaseSync(opts.db, syncId, {
        release,
        trigger: scheduledBacklinkReleases.delete(release) ? OutcomeTriggers.scheduled : OutcomeTriggers.manual,
        deps: {
          enqueueAutoExtract: ({ projectId, release: r }) => {
            const now = new Date().toISOString();
            const runId = crypto.randomUUID();
            opts.db
              .insert(runs)
              .values({
                id: runId,
                projectId,
                kind: RunKinds["backlink-extract"],
                status: RunStatuses.queued,
                trigger: RunTriggers.scheduled,
                createdAt: now,
              })
              .run();
            backlinkExtractQueue.enqueue(runId, projectId, r).catch((err: unknown) => {
              app.log.error(
                { runId, projectId, err },
                "Auto backlink extract failed",
              );
            });
          },
        },
      }).catch((err: unknown) => {
        app.log.error({ syncId, err }, "Common Crawl release sync failed");
      });
    },
    onBacklinkExtractRequested: (
      runId: string,
      projectId: string,
      release?: string,
    ) => {
      backlinkExtractQueue.enqueue(runId, projectId, release).catch(
        (err: unknown) => {
          app.log.error({ runId, err }, "Backlink extract failed");
        },
      );
    },
    onDiscoveryRunRequested: (input) => {
      // Run discovery in the background; the handler captures and persists
      // its own errors, so we only need to log a top-level failure if the
      // handler itself threw before reaching that recovery path.
      executeDiscoveryRun({
        db: opts.db,
        registry,
        getClassifierConfig: () => loadConfig(runtimeConfigPath),
        runId: input.runId,
        sessionId: input.sessionId,
        projectId: input.projectId,
        icpDescription: input.icpDescription,
        buyerDescription: input.buyerDescription,
        seedProviders: input.seedProviders,
        dedupThreshold: input.dedupThreshold,
        maxProbes: input.maxProbes,
        probeConcurrency: input.probeConcurrency,
        locations: input.locations,
      })
        .then(() => runCoordinator.onRunCompleted(input.runId, input.projectId))
        .catch((err: unknown) => {
          app.log.error({ runId: input.runId, err }, "Discovery run failed");
        });
    },
    getSeoRuntime: seoRuntime.getRuntime,
    onSeoRunRequested: () => seoRuntime.wake(),
    onResearchRunRequested: dispatchResearchRun,
    // Read issued search queries (fan-out) back out of a stored probe payload.
    // Discovery is Gemini-only today, so the Gemini extractor handles every
    // probe; the provider arg lets a future multi-provider discovery dispatch.
    harvestSearchQueries: ({ rawResponse }) =>
      extractSearchQueriesFromRaw(rawResponse),
    // Embed seam for the harvest's semantic novelty pass — the same Gemini
    // embedder the discovery seed pipeline uses. Resolved at call time so a
    // provider key set after boot is picked up; rejects (→ route degrades to
    // exact-match novelty) when no Gemini key is configured.
    embedQueries: (queriesToEmbed) => {
      const cfg = registry.get("gemini")?.config;
      if (!cfg?.apiKey) {
        return Promise.reject(
          new Error(
            "Gemini API key not configured; harvest semantic novelty unavailable",
          ),
        );
      }
      return embedGeminiQueries(queriesToEmbed, {
        apiKey: cfg.apiKey,
        baseUrl: cfg.baseUrl,
      });
    },
    onSiteAuditRequested: (
      runId: string,
      projectId: string,
      auditOpts?: SiteAuditOptions,
    ) => {
      // The route already created the site-audit run row; run the shared worker.
      runSiteAudit(runId, projectId, auditOpts);
    },
    onBacklinksPruneCache: (release: string) => {
      try {
        pruneCachedRelease(release);
      } catch (err) {
        app.log.error({ release, err }, "Failed to prune cached release");
      }
    },
    listCachedReleases: () => {
      const cached = listCachedReleasesFromDisk();
      const syncByRelease = new Map<
        string,
        { status: string; updatedAt: string }
      >();
      for (const row of opts.db.select().from(ccReleaseSyncsTable).all()) {
        syncByRelease.set(row.release, {
          status: row.status,
          updatedAt: row.updatedAt,
        });
      }
      return cached.map((entry) => {
        const sync = syncByRelease.get(entry.release);
        return {
          release: entry.release,
          syncStatus: (sync?.status ??
            null) as import("@canonry/canonry-contracts").CcCachedRelease["syncStatus"],
          bytes: entry.bytes,
          lastUsedAt: entry.lastUsedAt,
        };
      });
    },
    discoverLatestRelease,
    openApiInfo: {
      title: "Canonry API",
      version: PKG_VERSION,
      includeCanonryLocal: true,
    },
    providerSummary,
    getProviderModels: providerModelCatalog,
    getCachedProviderModels: providerModelCatalog.cached,
    providerAdapters: [...API_ADAPTERS, ...BROWSER_ADAPTERS].map(providerAdapterInfo),
    googleSettingsSummary,
    bingSettingsSummary,
    bingConnectionStore,
    bingSignIn: {
      client: () => getBingOAuthClient(opts.config),
      redirectUri: bingReturnAddress,
      signInService,
      oneClickRedirectUri: bingOneClickAddress,
    },
    indexNowKeyStore,
    onBingInspectSitemapRequested: (
      runId: string,
      projectId: string,
      inspectOpts?: { sitemapUrl?: string },
    ) => {
      // One Bing job per Bing account at a time, as far as Canonry can tell the accounts apart, syncs first: see bing-job-lane.ts.
      refreshQueue.track(runBingJob(opts.db, opts.config, projectId, "inspect", async () => {
        if (!refreshQueue.canStart(runId)) return false;
        return executeBingInspectSitemap(opts.db, runId, projectId, {
          ...inspectOpts,
          config: opts.config,
          getCredential: bingConnectionStore.getCredential,
        });
      })
        .then((claimed) => {
          if (!claimed) return null;
          // Unlike executeGscSync, the Bing executor resolves even when the run
          // ends `failed` (every URL errored), so gate the cross-engine GSC
          // coverage refresh on the run actually completing. maybeRefreshGscCoverage
          // no-ops when GSC isn't connected, so Bing-only projects are unaffected.
          const finished = opts.db
            .select({ status: runs.status })
            .from(runs)
            .where(eq(runs.id, runId))
            .get();
          if (
            finished?.status === RunStatuses.completed ||
            finished?.status === RunStatuses.partial
          ) {
            refreshQueue.releaseSlot();
            return maybeRefreshGscCoverage(
              opts.db,
              opts.config,
              projectId,
              coverageRefreshDeps,
              Date.now(),
              { userInitiated: runWasUserInitiated(opts.db, runId) },
            );
          }
          return null;
        })
        .catch((err: unknown) => {
          app.log.error({ runId, err }, "Bing inspect sitemap failed");
        }));
    },
    onBingSyncRequested: (runId: string, projectId: string) => {
      refreshQueue.track(runBingJob(opts.db, opts.config, projectId, "sync", async () => {
        if (!refreshQueue.canStart(runId)) return false;
        return executeBingSync(opts.db, runId, projectId, { config: opts.config, getCredential: bingConnectionStore.getCredential });
      }).catch((err: unknown) => {
        app.log.error({ runId, err }, "Bing sync failed");
      }));
    },
    wordpressConnectionStore,
    webflowConnectionStore,
    ga4CredentialStore,
    webAnalyticsCredentialStore,
    socialStatsCredentialStore,
    cloudRunCredentialStore,
    wordpressTrafficCredentialStore,
    vercelTrafficCredentialStore,
    cloudflareTrafficCredentialStore,
    journeyKeySecret: opts.journeyKeySecret,
    cloudflareTrafficIngestUrl: buildCloudflareIngestUrlTemplate(opts.config),
    onTrafficSynced: trackTrafficSynced,
    onTrafficIngested: trackTrafficIngested,
    onRunCreated: (
      runId: string,
      projectId: string,
      providers?: string[],
      location?: import("@canonry/canonry-contracts").LocationContext | null,
    ) => {
      // Fire and forget — run executes in background
      jobRunner
        .executeRun(runId, projectId, providers, location)
        .catch((err: unknown) => {
          app.log.error({ runId, err }, "Job runner failed");
        });
    },
    getProviderDailyLimits: () => Object.fromEntries(
      registry.getAll().map((provider) => [provider.adapter.name, provider.config.quotaPolicy.maxRequestsPerDay]),
    ),
    onRunFillCreated: (fillId: string, runId: string) => {
      jobRunner.executeRunFill(fillId).catch((err: unknown) => {
        app.log.error({ fillId, runId, err: describeError(err) }, "Run fill failed");
      });
    },
    onRunCancelled: (runId: string, projectId: string) => {
      const controller = siteAuditAbortControllers.get(runId);
      if (controller && !controller.signal.aborted) {
        controller.abort(new Error("Cancelled by user"));
      }
      // Stop the run's provider batches (best effort) so nothing is ingested
      // into it; a run already waiting on one has its cancellation reported
      // here, since no sweep is left to report it.
      jobRunner.cancelRunBatches(runId, projectId).catch((err: unknown) => {
        app.log.error({ runId, err: describeError(err) }, "Provider batch cancellation failed");
      });
    },
    getRunnableProviderNames: () =>
      registry.getAll().map((provider) => provider.adapter.name),
    getEffectiveProviderModels: () => effectiveProviderModels(registry),
    getBatchEligibleProviderNames: () => batchEligibleProviderNames(registry),
    // The active registration's own healthcheck: the settings a sweep would
    // use right now. Its result is kept for exactly those settings.
    onProviderTest: (name: string, signal: AbortSignal) => {
      const provider = registry.get(name);
      if (!provider) return undefined;
      // Taken now: settings saved while the check runs are not what it checked.
      const tested = connectionTests.fingerprint(provider.config);
      return {
        // Once the route stops waiting, the check stops retrying and spending.
        // A vendor error can quote the key it was sent; it never leaves in a test result.
        check: provider.adapter.healthcheck(provider.config, signal)
          .then(result => ({ ...result, message: redactKnownSecrets(result.message, [provider.config.apiKey]) })),
        record: result => connectionTests.record(name, tested, result),
      };
    },
    onProviderReload: (input, auditContext) => {
      if (input.configPath !== undefined && (
        runtimePathIdentity(input.configPath) !== runtimeConfigIdentity
        || runtimePathIdentity(input.databasePath!) !== runtimeDatabaseIdentity
      )) {
        throw validationError('Provider reload identity does not match this running server.', {
          reason: ProviderReloadErrorReasons["install-identity-mismatch"],
        });
      }
      // The same loader and registration path as startup: a config this
      // server boots with also reloads, and one startup refuses is refused.
      let loaded: CanonryConfig;
      try {
        loaded = loadConfig(runtimeConfigPath);
      } catch {
        // YAML parser errors can include the secret-bearing source line.
        throw validationError('Provider configuration could not be loaded; repair config.yaml and retry.');
      }
      const next = configuredProviderEntries(loaded, API_ADAPTERS, cdpChatgptAdapter);
      assertProviderReloadKeepsPendingBatches(opts.db, registry.getAll(), next, jobRunner.getExecutingBatchRegistrations());
      const nextByName = new Map(next.map(provider => [provider.adapter.name, provider]));
      const names = new Set([...registry.getAll().map(provider => provider.adapter.name), ...nextByName.keys()]);
      opts.db.transaction(() => {
        for (const name of names) recordProviderChange(name, registry.get(name), nextByName.get(name), auditContext);
      });
      registry.replace(next);
      // Provider settings alone are reloadable. Listener/auth/database/session
      // configuration remains the startup snapshot until an explicit restart.
      opts.config.providers = loaded.providers ?? {};
      opts.config.cdp = loaded.cdp;
      // A provider can run on an SEO connection's account, so both come from the same read.
      opts.config.seo = loaded.seo;
      opts.config.geminiApiKey = loaded.geminiApiKey;
      opts.config.geminiModel = loaded.geminiModel;
      opts.config.geminiQuota = loaded.geminiQuota;
      providerSummary.splice(0, providerSummary.length, ...providerSummaries(registry, opts.config));
      return providerSummaries(registry, opts.config, true);
    },
    getSeoSettings: seoSettings.read,
    onSeoSettingsUpdate: seoSettings.update,
    getProviderConnections: providerSettings.connections,
    onProviderSettingsUpdate: (name, input, auditContext) => {
      providerSettings.update(name, input, auditContext);
      return providerSummary.find(provider => provider.name === name)!;
    },
    onProviderDisconnect: providerSettings.disconnect,
    onGoogleSettingsUpdate: (clientId: string, clientSecret: string) => {
      try {
        setGoogleAuthConfig(opts.config, { clientId, clientSecret });
        persistConfigPatch(opts.config);
        return { ...googleSettingsSummary };
      } catch (err) {
        app.log.error({ err }, "Failed to save Google OAuth config");
        return null;
      }
    },
    onBingSettingsUpdate: (update: BingSettingsUpdateRequest) => {
      try {
        saveConnections("bing", draft => Object.assign(draft.bing ??= {}, update));
        return { ...bingSettingsSummary };
      } catch (err) {
        app.log.error({ err }, "Failed to save the Bing settings");
        return null;
      }
    },
    onScheduleUpdated: (
      action: "upsert" | "delete",
      projectId: string,
      kind: import("@canonry/canonry-contracts").SchedulableRunKind,
    ) => {
      if (action === "upsert") scheduler.upsert(projectId, kind);
      if (action === "delete") scheduler.remove(projectId, kind);
    },
    onProjectCreated: (projectId: string) => {
      if (ensureDefaultHealthSchedule(opts.db, projectId)) {
        scheduler.upsert(projectId, SchedulableRunKinds.doctor);
      }
    },
    onProjectDeleting: prepareProjectCredentialDelete,
    // The delete cascades away the batch rows, so stop each outstanding batch
    // at the provider first, as a run cancel does. Best effort: a provider
    // refusal is logged inside and never blocks the delete.
    cancelRunProviderBatches: (runId: string, projectId: string) =>
      jobRunner.cancelRunBatches(runId, projectId),
    onProjectDeleted: (projectId: string) => {
      scheduler.removeAllForProject(projectId);
      const removedGoogleAds = removeGoogleAdsConnection(opts.config, projectId);
      const removedGtm = removeGtmConnection(opts.config, projectId);
      if (removedGoogleAds || removedGtm) {
        persistConfigPatch({
          googleAds: opts.config.googleAds,
          gtm: opts.config.gtm,
        });
      }
    },
    onAliasesChanged: (projectId: string, projectName: string) => {
      // Aliases feed `extractAnswerMentions` at run-time, but the resulting
      // boolean is frozen on `query_snapshots.answer_mentioned`. Rewrite
      // historical rows so the report + landscape dashboards line up with
      // the new alias set on next refresh, through the same queue as every
      // other recompute so it never interleaves with a competitor names pass.
      requestAnswerFieldRecompute(projectId, projectName, { full: true }, "project-aliases");
    },
    onCompetitorAliasesChanged: recomputeCompetitorFields,
    onCompetitorAutoAliasRescan: (projectId: string) => {
      scheduleCompetitorAutoAliases(projectId, "rescan");
    },
    competitorAnswerAnchors: extractStoredAnswerAnchors,
    runCompetitorAutoAliasPass: (projectId: string) => competitorAutoAliases.request(projectId, "api"),
    operatorApiKeyIds,
    listOperationalLogs: (query) => operationalLogs.list(query),
    getTelemetryStatus,
    // The preference lives in the default config.yaml; a server running from
    // any other config leaves it alone, and the route answers 501.
    setTelemetryEnabled: ownsDefaultConfig ? (enabled, attribution) => {
      // Persists synchronously; an opt-out's `telemetry.disabled` event is
      // delivered in the background, since this process keeps running.
      void setTelemetryPreference(enabled, "api", outcomeAttribution(attribution));
      // Keep in-memory config in sync
      opts.config.telemetry = enabled;
    } : undefined,
    recordOnboardingEvent: (event) => recordDashboardEvent(event),
    // False stops collection when opted out; 429 allows recovery after a rate limit.
    recordUiEvent: createUiTelemetryGate(),
    submitFeedback: (submission, context) => sendFeedback(submission, context),
    onCdpConfigure: async (host: string, port: number) => {
      if (!opts.config.cdp) opts.config.cdp = {};
      opts.config.cdp.host = host;
      opts.config.cdp.port = port;
      try {
        persistConfigPatch(opts.config);
      } catch (err) {
        app.log.error({ err }, "Failed to save CDP config");
        throw err;
      }
      // Re-register CDP adapter with the new endpoint
      registry.register(cdpChatgptAdapter, {
        provider: "cdp:chatgpt",
        cdpEndpoint: `ws://${host}:${port}`,
        quotaPolicy: resolveProviderQuotaPolicy(opts.config.cdp.quota, DEFAULT_CDP_QUOTA),
      });
    },
    getCdpStatus: async () => {
      const conn = registry.get(ProviderNames.cdpChatgpt);
      if (!conn) {
        return {
          connected: false,
          endpoint: opts.config.cdp
            ? `ws://${opts.config.cdp.host ?? "localhost"}:${opts.config.cdp.port ?? 9222}`
            : "",
          targets: [],
        };
      }
      const health = await cdpChatgptAdapter.healthcheck(conn.config);
      return {
        connected: health.ok,
        endpoint: conn.config.cdpEndpoint ?? "",
        version: health.version,
        browserVersion: health.browserVersion,
        targets: health.targets ?? [],
      };
    },
    onCdpScreenshot: async (query, targets, signal) => {
      const target = targets?.[0] ?? "chatgpt";
      const provider = target === "chatgpt" ? ProviderNames.cdpChatgpt : target;
      const conn = registry.get(provider);
      if (!conn) throw notConnectedRefusal(integrationNotConnected, `ChatGPT in Chrome is not connected. ${cdpChromeLaunchHint()}`, "cdp");
      if (conn.adapter.name !== provider || conn.config.provider !== provider) {
        throw providerError("The browser connection does not match the selected provider.");
      }
      const quota = conn.config.quotaPolicy;
      const gate = getSharedProviderExecutionGate(provider, quota.maxConcurrency, quota.maxRequestsPerMinute);
      const result = await gate.run(() => conn.adapter.executeTrackedQuery(
        { query, canonicalDomains: [], competitorDomains: [] },
        conn.config,
      ), signal, () => {
        // Approval binds the exact registration, including the signed-in browser.
        // A reload may have swapped it while another query held the tab.
        if (registry.get(provider) !== conn) {
          throw conflict("The browser connection changed while this query was waiting. Check the connection and approve the query again.", {
            reason: "cdp-registration-changed", provider,
          });
        }
        // One-off captures have no project. Their daily budget belongs to the
        // installation and survives restarts and changes of endpoint.
        const period = getCurrentUsageDay();
        const limit = quota.maxRequestsPerDay;
        const reservation = reserveDailyQueryQuota(opts.db, {
          scope: `instance:cdp-screenshot:${provider}`, period, count: 1, limit,
        });
        if (!reservation.reserved) {
          throw quotaExceeded("CDP screenshots", {
            reason: "cdp-daily-limit", provider, period, limit, used: reservation.used,
          }, "The daily one-off browser query limit has been reached. Try again after midnight UTC.");
        }
      });
      if (result.provider !== provider) {
        throw providerError("The browser returned evidence from a different provider.");
      }
      const normalized = conn.adapter.normalizeResult(result);
      return [{
        target: "chatgpt" as const,
        screenshotPath: result.screenshotPath ?? "",
        answerText: normalized.answerText,
        citations: normalized.groundingSources,
      }];
    },
    onGenerateQueries: async (providerName, count, project) => {
      const provider = registry.get(providerName);
      if (!provider)
        throw validationError(`Provider "${providerName}" is not configured. ${PROVIDER_SETUP_STEPS}`, { reason: 'provider-not-configured', provider: providerName, remediation: PROVIDER_SETUP_STEPS });
      // Query generation is plain text generation, which answer services do not offer.
      if (!canGenerateText(provider.adapter))
        throw validationError(`${provider.adapter.displayName} cannot generate queries. Choose a provider that generates text.`);

      const siteText = await fetchSiteText(project.domain);

      const prompt = buildQueryGenerationPrompt({
        domain: project.domain,
        displayName: project.displayName,
        country: project.country,
        language: project.language,
        existingQueries: project.existingQueries,
        siteText,
        count,
      });

      const raw = await provider.adapter.generateText(prompt, provider.config);
      return parseQueryResponse(raw, count);
    },
    onSnapshotRequested: async (input) => {
      return snapshotService.createReport(input);
    },
  });

  // Resolve once at startup so the dashboard document and /health describe the same build.
  const buildCommit = resolveBuildCommit();
  const build = { version: PKG_VERSION, ...(buildCommit ? { commit: buildCommit } : {}) };

  // Try to serve static SPA assets
  const dirname = path.dirname(fileURLToPath(import.meta.url));
  const assetsDir = opts.assetsDir ?? path.join(dirname, "..", "assets");
  if (fs.existsSync(assetsDir)) {
    const indexPath = path.join(assetsDir, "index.html");

    // basePath is already resolved above. Used here for SPA serving.
    const injectConfig = (
      html: string,
      projectTabsOverride?: string | string[],
      themeOverride?: string | string[],
      renderTokenOverride?: string | string[],
      queryLimitOverride?: string | string[],
    ): string => {
      const clientConfig: Record<string, unknown> = {};
      if (basePath) clientConfig.basePath = basePath;
      if (!embed.enabled) clientConfig.build = build;
      // Only inject the dashboard block when the operator changes dashboard presentation.
      const dashboardConfig: Record<string, boolean | string | string[]> = {};
      if (dashboardOnboardingMode) {
        dashboardConfig.onboardingMode = dashboardOnboardingMode;
      }
      if (managedInstall) {
        dashboardConfig.managedInstance = true;
      }
      if (!dashboardShowResourceLinks) {
        dashboardConfig.showResourceLinks = false;
      }
      if (!dashboardShowFeedback) {
        dashboardConfig.showFeedback = false;
      }
      if (!dashboardShowLocalAgentSetup) {
        dashboardConfig.showLocalAgentSetup = false;
      }
      if (!dashboardShowUpdateNotification) {
        dashboardConfig.showUpdateNotification = false;
      }
      if (dashboardWhatsNewOnly) {
        dashboardConfig.whatsNewOnly = true;
      }
      if (dashboardBrandMark === "icon") {
        dashboardConfig.brandMark = "icon";
      }
      if (dashboardManagedRunKinds.length > 0) {
        dashboardConfig.managedRunKinds = dashboardManagedRunKinds;
      }
      // The agent kill-switch removes the routes; without telling the browser,
      // the command bar still rendered and every request 404'd in front of the
      // operator. The dashboard has to know the capability is gone, not discover
      // it one failed fetch at a time.
      if (!agentEnabled) {
        dashboardConfig.showAgentBar = false;
      }
      if (Object.keys(dashboardConfig).length > 0) {
        clientConfig.dashboard = dashboardConfig;
      }
      // Research is a paid capability for viewers, so advertise only an active
      // opt-in. With the flag absent or false, the injected config remains
      // byte-for-byte identical to earlier releases.
      // Advertise only an active opt-in, so the default injected config is
      // unchanged.
      if (agentAllowViewers) {
        clientConfig.agent = { allowViewers: true };
      }
      if (researchAllowViewers) {
        clientConfig.research = {
          allowViewers: true,
          viewerDailyRunLimit: researchViewerDailyRunLimit,
        };
      }
      // `projectTabs` + `theme` may be overridden PER REQUEST by the
      // X-Canonry-Embed-Tabs / X-Canonry-Embed-Theme headers the Embed v2 /e
      // proxy sets per dashboard. The proxy also sets X-Canonry-Embed-Render-Token
      // for the initial HTML so the SPA can call back through /e/api/v1 without
      // seeing the engine key, and X-Canonry-Embed-Query-Limit when the agency
      // lets the dashboard's clients manage their own queries. The end client
      // cannot reach this loopback engine to set any of these headers; absent
      // headers keep the boot config.
      if (embed.enabled) {
        const embedClient = embedClientConfigForRequest(
          embed,
          projectTabsOverride,
          themeOverride,
          renderTokenOverride,
          queryLimitOverride,
        );
        const projectTabsError = embedProjectTabsError(embedClient?.projectTabs);
        if (projectTabsError) throw validationError(projectTabsError);
        if (embedClient) clientConfig.embed = embedClient;
      }

      // serializeForInlineScript (NOT bare JSON.stringify): escapes < > & and the
      // JS line separators so a value containing </script> can never break out of
      // this inline script. The per-request projectTabs override is the first
      // request-derived value to reach here, so this is a hard requirement.
      const configScript = `<script>window.__CANONRY_CONFIG__=${serializeForInlineScript(clientConfig)}</script>`;
      // Inject <base href> unconditionally so relative asset paths (`./assets/…`)
      // resolve against the mount point instead of the current URL. Without this,
      // deep-links like `/projects/ainyc` request `/projects/assets/…js`, hit the
      // SPA fallback, and receive HTML where the browser expects JS.
      const baseTag = `<base href="${basePath ?? "/"}">`;
      return (dashboardBrandMark === "icon" ? withIconMarkLinks(html) : html)
        .replace("<head>", `<head>${baseTag}`)
        .replace("</head>", () => `${configScript}</head>`);
    };

    // Single chokepoint for every SPA HTML document (root + deep-link
    // fallback): identical Cache-Control, the fail-closed embed framing header
    // when embed is enabled, config injection, and content type. Routing both
    // send sites through here keeps the framing header from drifting onto only
    // one of them (a deep-linked embed is served by the notFound fallback, not
    // serveIndex, so a header on serveIndex alone would leave it framable).
    const sendSpaDocument = (reply: FastifyReply, html: string) => {
      reply.header("Cache-Control", "no-cache, must-revalidate");
      if (embedCsp) reply.header("Content-Security-Policy", embedCsp);
      return reply
        .type("text/html")
        .send(
          injectConfig(
            html,
            reply.request.headers["x-canonry-embed-tabs"],
            reply.request.headers["x-canonry-embed-theme"],
            reply.request.headers["x-canonry-embed-render-token"],
            reply.request.headers[EMBED_QUERY_LIMIT_HEADER],
          ),
        );
    };

    const fastifyStatic = await import("@fastify/static");
    await app.register(fastifyStatic.default, {
      root: assetsDir,
      prefix: basePath ?? "/",
      wildcard: true,
      // Don't serve index.html automatically — we handle it with config injection
      serve: true,
      index: false,
      preCompressed: true,
      // Hashed asset filenames (Vite emits `index-<hash>.js`,
      // `vendor-recharts-<hash>.js`, etc.) are content-addressed: the URL
      // changes whenever the file changes. Safe to cache aggressively —
      // 1 year + immutable tells the browser to never revalidate.
      // Without this, the browser hits the server for every JS chunk on
      // every page load, defeating most of the dashboard's first-paint
      // budget.
      setHeaders: (reply: FastifyReply, path: string) => {
        // Dashboard documents have explicit routes below. Other HTML assets
        // must also revalidate instead of using the hashed asset policy.
        if (path.endsWith(".html")) {
          reply.header("Cache-Control", "no-cache, must-revalidate");
        } else {
          reply.header("Cache-Control", "public, max-age=31536000, immutable");
        }
      },
    });

    // Serve index.html with injected config for the root/base-path route.
    // Register both the trailing-slash form ('/canonry/') and the bare form
    // ('/canonry') so either URL shape hits the handler without a 404.
    //
    // `Cache-Control: no-cache, must-revalidate` is critical here: the
    // HTML references hashed JS bundles (`index-<hash>.js`), so when we
    // deploy a new build the bundle filename changes. If the browser
    // caches the OLD index.html, it keeps loading the OLD bundle
    // filename — which may not exist on the server anymore, or worse,
    // does exist but is now stale code. `no-cache` forces a revalidation
    // request on every page load (typically a fast 304 if unchanged).
    const serveIndex = (_request: FastifyRequest, reply: FastifyReply) => {
      if (fs.existsSync(indexPath)) {
        const html = fs.readFileSync(indexPath, "utf-8");
        return sendSpaDocument(reply, html);
      }
      return reply.status(404).send({ error: "Dashboard not built" });
    };
    const rootRouteTrailing = basePath ?? "/";
    app.get(rootRouteTrailing, serveIndex);
    // index:false disables directory indexes but still allows the literal filename.
    app.get(rootRouteTrailing + "index.html", serveIndex);
    // Also register the no-trailing-slash variant when base path is set
    // (e.g. '/canonry' in addition to '/canonry/') to avoid a 404 on bare navigation.
    if (basePath) {
      const rootRouteBare = basePath.replace(/\/$/, "");
      if (rootRouteBare) app.get(rootRouteBare, serveIndex);
    }

    // SPA fallback: serve index.html for unmatched routes that belong to this app.
    // - With no base path: serve for any non-API path (existing behaviour).
    // - With base path: only serve for paths under basePath to avoid hijacking
    //   other apps co-hosted on the same origin outside the base path.
    app.setNotFoundHandler((request, reply) => {
      const url = request.url.split("?")[0]!;

      // Never serve HTML for API routes — return proper JSON 404.
      // Check both the bare /api/ prefix and the basePath-prefixed form so the
      // SPA catch-all never intercepts API calls regardless of proxy config.
      const isApiRoute =
        url.startsWith("/api/") ||
        (basePath !== undefined && url.startsWith(`${basePath}api/`));
      if (isApiRoute) {
        const error = notFound("API route", url);
        return reply.status(error.statusCode).send(error.toJSON());
      }

      // Machine-facing shapes the SPA does not own. Both currently answer 200
      // with the app shell, which is worse than a 404 in different ways:
      //
      // - `/.well-known/*` carries protocol discovery. Per RFC 9728 s3.1 the
      //   protected-resource document for a resource at `/t/demo/mcp` lives at
      //   `/.well-known/oauth-protected-resource/t/demo/mcp` — the well-known
      //   segment is INSERTED between host and path, it is not appended under
      //   the base path. Either way it lands under a leading dotted segment
      //   here. A client handed index.html with a 200 cannot distinguish "no
      //   metadata here" from "metadata is malformed", so discovery fails in
      //   the most confusing way available. This is a hard prerequisite for
      //   serving MCP over OAuth, not polish.
      // - Dotfile probes (/.env, /.env.local, /.git/config) are scanners, and a
      //   200 tells them the path exists.
      //
      // ONE rule covers both: any dot-prefixed SEGMENT, checked on the raw path
      // AND on its percent-decoded form. Both halves are load-bearing:
      //   - any segment, not just the last, because /.git/config ends in
      //     "config" and the RFC 9728 document above ends in "mcp";
      //   - decoded as well as raw, because `/%2eenv` and `/%2Eenv` otherwise
      //     sail straight through to the SPA. Decoding also collapses `%2F`,
      //     so `/foo%2F.env` cannot smuggle a dotted segment past the split.
      // Decode exactly once and never in a loop: repeated decoding is its own
      // bypass primitive. A malformed escape throws, and falls back to the raw
      // check rather than opening the path.
      //
      // Deliberately NOT a general "does the SPA own this?" heuristic: the
      // dashboard owns arbitrary deep links like /projects/<name>, and those
      // must keep returning the document.
      const hasDotSegment = (candidate: string): boolean =>
        candidate.split("/").some((segment) => segment.startsWith("."));
      let decodedUrl = url;
      try {
        decodedUrl = decodeURIComponent(url);
      } catch {
        // Malformed percent-encoding. Keep the raw check below.
      }
      if (hasDotSegment(url) || hasDotSegment(decodedUrl)) {
        const error = notFound("Route", url);
        return reply.status(error.statusCode).send(error.toJSON());
      }

      // When a base path is configured, only serve the SPA for paths under it.
      if (basePath && !url.startsWith(basePath)) {
        return reply
          .status(404)
          .send({ error: "Not found", path: request.url });
      }

      // A dashboard code file this build does not have. Vite names every file
      // under assets/ by its content hash, and a deploy removes the old ones,
      // so a tab opened before the deploy asks for names that are gone. Answer
      // 404, not the app shell: HTML sent for a module request is a MIME error,
      // not a missing file, and nothing under assets/ is a dashboard route.
      const assetsPrefix = `${basePath ?? "/"}assets/`;
      if (url.startsWith(assetsPrefix) || decodedUrl.startsWith(assetsPrefix)) {
        const error = notFound("Asset", url);
        return reply.status(error.statusCode).send(error.toJSON());
      }

      if (fs.existsSync(indexPath)) {
        const html = fs.readFileSync(indexPath, "utf-8");
        // Same no-cache + embed-framing policy as `serveIndex` — SPA deep
        // links hit this handler and must always pick up the latest index.html
        // that points at the current hashed bundles, and (in embed mode) carry
        // the frame-ancestors header so a deep-linked embed isn't framable by
        // any origin.
        return sendSpaDocument(reply, html);
      }
      return reply.status(404).send({ error: "Not found" });
    });
  }

  // Health endpoint — registered at both /health and <basePath>health when base path is set,
  // so load-balancer probes work regardless of whether the proxy strips the prefix.
  // `updateAvailable` is read from an in-memory TTL cache and is non-blocking:
  // the registry probe runs in the background (stale-while-revalidate), so
  // /health responds in microseconds and never exceeds k8s probe budgets.
  // Opt-out via CANONRY_DISABLE_UPDATE_CHECK=1, DO_NOT_TRACK=1, CI, or
  // updateCheck: false in config.
  // `commit` (build-time stamp, else CANONRY_COMMIT) and `instance`
  // (CANONRY_INSTANCE / CANONRY_INSTANCE_ROLE) make a running engine
  // self-identifying to fleet tooling. Unknown optional fields are omitted.
  const instance = resolveInstanceIdentity();
  const healthHandler = (request: FastifyRequest) => {
    const storedOnly = request.headers[STORED_ONLY_HEADER] === '1' || request.headers[STORED_ONLY_HEADER] === 'true';
    const update = checkLatestVersionForServer({ storedOnly });
    return {
      status: "ok",
      service: "canonry",
      ...build,
      mcp: getMcpHealth(),
      ...(instance ? { instance } : {}),
      ...(basePath ? { basePath: basePath.replace(/\/$/, "") } : {}),
      ...(update ? { updateAvailable: update } : {}),
    };
  };
  // OAuth 2.1, mounted at the ROOT and outside the api-key auth scope: a client
  // with no credential must be able to discover where to get one. Registered
  // only when the instance knows its own public origin, since every URL in the
  // metadata documents has to be absolute and externally reachable.
  if (publicOrigin) {
    // The sign-in and consent pages borrow the dashboard's own Geist file, a
    // content-hashed Vite asset the static handler serves; without a dashboard
    // build they fall back to the system sans.
    const dashboardAssets = path.join(assetsDir, "assets");
    const gateFont = fs.existsSync(dashboardAssets)
      ? fs.readdirSync(dashboardAssets).find((name) => /^geist-latin-wght-normal-[\w-]+\.woff2$/.test(name))
      : undefined;
    // The shared gateway's own client, as the operator named it in config.
    const gateway = opts.config.mcpGateway;
    const gatewayClient = gateway?.clientId && URL.canParse(gateway.url)
      ? { id: gateway.clientId, origin: new URL(gateway.url).origin }
      : undefined;
    registerOAuthRoutes(app, {
      db: opts.db,
      issuer: publicOrigin,
      authorizationPath,
      ...(gateFont ? { fontUrl: `${basePath ?? "/"}assets/${gateFont}` } : {}),
      ...(gatewayClient ? { gatewayClient } : {}),
      resourcePaths: mcpTransportPaths().map((suffix) =>
        `${basePath ?? "/"}api/v1${suffix}`.replace("//", "/"),
      ),
      resolveUser: (request, reply) => {
        const cookies = parseCookieHeader(request.headers.cookie);
        const token = cookies[USER_SESSION_COOKIE_NAME];
        if (!token) return null;
        const resolved = resolveUserSession(opts.db, token);
        if (resolved?.renewedExpiresAt) {
          reply.header("set-cookie", serializeUserSessionCookie({
            value: token,
            path: sessionCookiePath,
            secure: cookieIsSecure(request, sessionCookieSecure ? true : undefined),
          }));
        }
        return resolved ? { id: resolved.user.id, name: resolved.user.name } : null;
      },
      credentials: credentialChecker,
      // A person whose account signs in only with ChatGPT approves MCP
      // clients too: the consent page offers it and comes back to itself.
      chatgptSignInUrl: (returnTo) => chatgptAccounts.signInEnabled()
        ? `${apiPrefix}/auth/chatgpt/start?${new URLSearchParams({ intent: "login", returnTo }).toString()}`
        : null,
      startSession: (userId) => {
        const token = createUserSession(opts.db, userId);
        return serializeUserSessionCookie({
          value: token,
          path: basePath ?? "/",
          secure: sessionCookieSecure,
        });
      },
    });
  }

  app.get("/health", healthHandler);
  if (basePath) {
    app.get(`${basePath}health`, healthHandler);
  }

  // Warm the update-check cache on boot so the first /health response after a
  // restart already includes `updateAvailable` (assuming the npm round-trip
  // completes before the dashboard's first poll, which it almost always does).
  // Fire-and-forget — boot does not wait on this.
  checkLatestVersionForServer();

  let resolveRuntimeStartup!: () => void;
  let rejectRuntimeStartup!: (error: unknown) => void;
  const runtimeStartup = new Promise<void>((resolve, reject) => {
    resolveRuntimeStartup = resolve;
    rejectRuntimeStartup = reject;
  });
  // Direct programmatic callers may choose not to await the production
  // readiness contract. Keep their process free of unhandled-rejection noise;
  // `waitForServerRuntimeStartup` still observes the original rejection.
  void runtimeStartup.catch(() => {});
  runtimeStartupByServer.set(app, runtimeStartup);

  // Background work must begin only after the listener is live. Fastify runs
  // onReady before attempting the bind, so starting there would still mutate
  // schedules/query baskets when listen() later fails with EADDRINUSE.
  let runtimeStartupSettled = false;
  app.addHook("onListen", () => {
    if (runtimeStartupSettled) return;
    try {
      jobRunner.recoverStaleRuns((runId, projectId) => scheduler.resumeGbpSync(runId, projectId));
      seoRuntime.start();
      scheduler.start(() => refreshQueue.recover());
      stopSiteLiveness = startSiteLivenessLoop({
        db: opts.db,
        // In-process, so a pass writes no HTTP request logs, and the check is
        // named explicitly because it is opt-in and never runs in a default pass.
        probe: async (project) => {
          const report = await runChecks({ db: opts.db, project }, SITE_REACHABILITY_CHECKS, {
            checkIds: [SITE_REACHABILITY_CHECK_ID],
          });
          return report.checks[0] ?? null;
        },
        notify: (projectId, result) => notifier.onSiteLivenessChecked(projectId, result),
      });
      // Review alerts whose send failed retry on their own schedule, not only
      // when the next GBP sync dispatches alerts.
      stopReviewDeliveries = startReviewDeliveryLoop(() => notifier.drainDueReviewDeliveries());
      // New bots and agents in traffic alert on their own schedule; every
      // source type writes them, including direct push, which never syncs.
      stopUnrecognizedAgentAlerts = startUnrecognizedAgentAlertLoop(() => notifier.dispatchUnrecognizedAgentAlerts());
      // Sentiment verdicts arrive after a sweep completes, so answers that
      // turned unfavorable alert on their own schedule once a sweep settles.
      stopSentimentAlerts = startSentimentAlertLoop(() => notifier.dispatchSentimentAlerts());
      // When the classification rules changed since the last pass, reclassify
      // stored traffic under them once, shortly after startup.
      stopTrafficReclassification = startTrafficReclassification({ db: opts.db });
      // Resumes every batch a previous process left outstanding, and finalizes
      // the runs boot recovery handed to it.
      stopProviderBatchPoller = startProviderBatchPoller({ db: opts.db, registry, runner: jobRunner });
      // Daily `install.state`; an embedded read-only render reports nothing.
      if (!embed.enabled) {
        stopInstallState = startInstallStateTelemetry({
          db: opts.db,
          config: opts.config,
          agentEnabled,
          isBacklinksInstalled: () => isDuckdbInstalled(),
        });
      }

      // A request can commit its queued row just before a process exits,
      // leaving no in-memory callback to claim it. Re-dispatch every queued
      // batch only after a successful bind; executeResearchRun's queued ->
      // running compare-and-set keeps this safe when a concurrent retry also
      // asks for execution.
      for (const run of opts.db.select({ id: researchRuns.id, projectId: researchRuns.projectId }).from(researchRuns).where(eq(researchRuns.status, ResearchRunStatuses.queued)).all()) {
        dispatchResearchRun(run.id, run.projectId, OutcomeTriggers.startup);
      }
      runtimeStartupSettled = true;
      resolveRuntimeStartup();
    } catch (error) {
      runtimeStartupSettled = true;
      rejectRuntimeStartup(error);
    }
  });

  // Subscribe only after construction succeeds. Both application and Fastify
  // logger events pass through the shared sanitizer before durable capture.
  const stopLogCapture = addLogListener(entry => operationalLogs.append(entry));

  // Graceful shutdown
  app.addHook("onClose", async () => {
    stopLogCapture();
    stopSiteLiveness?.();
    stopSiteLiveness = null;
    stopReviewDeliveries?.();
    stopReviewDeliveries = null;
    stopUnrecognizedAgentAlerts?.();
    stopUnrecognizedAgentAlerts = null;
    stopSentimentAlerts?.();
    stopSentimentAlerts = null;
    stopTrafficReclassification?.();
    stopTrafficReclassification = null;
    stopProviderBatchPoller?.();
    stopProviderBatchPoller = null;
    stopInstallState?.();
    stopInstallState = null;
    scheduler.stop();
    refreshQueue.stop();
    await closeAllCdpConnections();
  });

  return app;
}

function buildQueryGenerationPrompt(ctx: {
  domain: string;
  displayName?: string;
  country: string;
  language: string;
  existingQueries: string[];
  siteText: string;
  count: number;
}): string {
  const lines: string[] = [
    "You are an SEO and AEO (Answer Engine Optimization) expert. Given a website's content, generate search queries that potential users would type into AI answer engines (ChatGPT, Gemini, Claude) to find services, products, or information like what this site offers.",
    "",
    `Website: ${ctx.domain}`,
  ];
  if (ctx.displayName) lines.push(`Business: ${ctx.displayName}`);
  lines.push(`Country: ${ctx.country}`);
  lines.push(`Language: ${ctx.language}`);

  if (ctx.siteText) {
    lines.push(
      "",
      "--- Site Content ---",
      ctx.siteText,
      "--- End Site Content ---",
    );
  }

  if (ctx.existingQueries.length > 0) {
    lines.push(
      "",
      `Already tracking (do NOT duplicate): ${ctx.existingQueries.join(", ")}`,
    );
  }

  lines.push(
    "",
    `Generate exactly ${ctx.count} queries that:`,
    '- Are short and concise (2-5 words each, like "best dentist brooklyn" not "what is the best dentist office in the brooklyn area for families")',
    "- Are natural phrases people would type into AI answer engines",
    "- Cover different intents (informational, transactional, navigational)",
    `- Are relevant to the ${ctx.country} market in ${ctx.language}`,
    "- Reflect the actual services/products/content found on the site",
    "",
    "Return ONLY the queries, one per line, no numbering or bullets.",
  );

  return lines.join("\n");
}

function parseQueryResponse(raw: string, count: number): string[] {
  const seen = new Set<string>();
  const results: string[] = [];

  for (const line of raw.split("\n")) {
    // Strip leading numbering, bullets, dashes
    let cleaned = line.replace(/^\s*(?:\d+[.)]\s*|[-*•]\s*)/, "").trim();
    // Remove surrounding quotes
    cleaned = cleaned.replace(/^["']|["']$/g, "").trim();

    if (!cleaned) continue;
    // Skip meta-text lines
    if (
      /^(?:here are|sure|certainly|of course|i['’]ve|these are|below are)/i.test(
        cleaned,
      )
    )
      continue;
    // Enforce max 8 words
    if (cleaned.split(/\s+/).length > 8) continue;

    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(cleaned);

    if (results.length >= count) break;
  }

  return results;
}
