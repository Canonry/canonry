import { z } from 'zod'
import { conflict, isIndependentRefreshKind, wordpressConnectionDtoSchema } from '@canonry/canonry-contracts'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { parse, stringify } from 'yaml'
import { AGENT_REASONING_LEVELS, agentAllowViewersSchema, agentModelSchema, agentProviderSchema, agentReasoningSchema, classificationConfigSchema, dashboardManagedIntegrationKindsSchema, dashboardManagedRunKindsSchema, dashboardManagedSweepsSchema, mcpGatewayConfigSchema, researchAllowViewersSchema, researchViewerDailyRunLimitSchema } from '@canonry/canonry-config'
import type { AgentReasoningLevel, SentimentInstallConfigInput } from '@canonry/canonry-config'
import { isChatGptTokenKey, AGENT_PROVIDER_IDS, ProviderNames, isRetiredAgentProviderId } from '@canonry/canonry-contracts'
import { seoInstallConfigSchema, type SeoInstallConfig } from '@canonry/canonry-config'
import type { AgentProviderId, EmbedConfigEntry, GoogleApp, ProviderBatchConfig, ProviderPricing, ProviderQuotaPolicy, SchedulableRunKind, SocialPlatform, WebflowConnectionRecord } from '@canonry/canonry-contracts'
import type { BingGrant } from '@canonry/canonry-integration-bing'
import { isAgentModelAccepted } from './agent/providers.js'
import { CliError } from './cli-error.js'
import { normalizeProviderBatchSettings } from './provider-batch-config.js'

export type GoogleConnectionType = 'gsc' | 'ga4' | 'gbp'

export interface ProviderConfigEntry {
  apiKey?: string
  baseUrl?: string
  model?: string
  quota?: Partial<ProviderQuotaPolicy>
  /** Vertex AI GCP project ID (Gemini provider only) */
  vertexProject?: string
  /** Vertex AI region, e.g. "us-central1" (Gemini provider only) */
  vertexRegion?: string
  /** Path to service account JSON for Vertex AI auth (falls back to ADC) */
  vertexCredentials?: string
  /**
   * Batch dispatch for scheduled sweeps (`docs/batch-mode.md`). Off unless
   * `enabled: true`, and only for a provider whose adapter has a batch API.
   * Anthropic batches are not zero-data-retention eligible.
   */
  batch?: ProviderBatchConfig
  /** Price overrides (USD) per model id, winning over the built-in table. */
  pricing?: ProviderPricing
}

export interface CdpConfigEntry {
  host?: string
  port?: number
  quota?: ProviderQuotaPolicy
}

export interface GoogleConnectionConfigEntry {
  /** Rotated on OAuth consent, including a reconnect that reuses the refresh token. */
  grantId?: string
  domain: string
  connectionType: GoogleConnectionType
  propertyId?: string | null
  sitemapUrl?: string | null
  accessToken?: string
  refreshToken?: string | null
  tokenExpiresAt?: string | null
  /** The Google app that signed in, and the only one that can refresh the token. Absent: the app saved in `google`. */
  googleApp?: GoogleApp
  scopes?: string[]
  /**
   * Project ID that first established this connection. Mirrors the
   * `google_connections.created_by_project_id` DB column — written when the
   * OAuth callback completes from a known project. Null/undefined for legacy
   * connections written before the column existed; the API treats those as
   * unowned (claimable by any project's next connect).
   */
  createdByProjectId?: string | null
  // Remembered account name (e.g. "accounts/12345") for GBP connections so
  // we don't re-discover the account on every sync. Unused for gsc/ga4.
  gbpAccountName?: string | null
  createdAt: string
  updatedAt: string
}

export interface GoogleConfigEntry {
  clientId?: string
  clientSecret?: string
  connections?: GoogleConnectionConfigEntry[]
}

/** Connected with an API key or with a sign-in, never both: each replaces the other. */
export interface BingConnectionConfigEntry {
  domain: string
  apiKey?: string
  oauth?: BingGrant
  siteUrl?: string | null
  /**
   * Project ID that first established this connection. Mirrors the
   * `bing_connections.created_by_project_id` DB column.
   */
  createdByProjectId?: string | null
  createdAt: string
  updatedAt: string
}

export interface BingConfigEntry {
  /** The key saved in Settings for `useSavedKey` connects. */
  apiKey?: string
  /** The OAuth client registered in Bing Webmaster Tools, which people sign in through. */
  clientId?: string
  clientSecret?: string
  connections?: BingConnectionConfigEntry[]
}

/**
 * A project's IndexNow key. Bound to the immutable `projects.id`, and removed
 * when the project is deleted. The key is also published on the site as its
 * key file, but it is what lets anyone submit URLs for the host, so it is kept
 * here with the other credentials and never in the database or the logs.
 */
export interface IndexNowKeyConfigEntry {
  projectId: string
  key: string
  /** The key file's URL when it is not https://<host>/<key>.txt. */
  keyLocation?: string | null
  createdAt: string
  updatedAt: string
}

export interface IndexNowConfigEntry {
  keys?: IndexNowKeyConfigEntry[]
}

export interface Ga4ConnectionConfigEntry {
  projectName: string
  propertyId: string
  clientEmail: string
  privateKey: string
  createdAt: string
  updatedAt: string
}

export interface Ga4ConfigEntry {
  connections?: Ga4ConnectionConfigEntry[]
}

/**
 * One web analytics provider (Amplitude first) connection of a project. Bound
 * to the immutable `projects.id`; `projectName` is descriptive only and never
 * used for lookup. `targetKey` binds it to one Property of an Advanced
 * portfolio (absent: the project-wide connection), so each Property keeps its
 * own. `credentials` holds the provider's secret fields and never leaves
 * config.yaml; `settings` holds its non-secret fields.
 */
export interface WebAnalyticsConnectionConfigEntry {
  projectId: string
  projectName: string
  provider: string
  targetKey?: string
  credentials: Record<string, string>
  settings: Record<string, string>
  /** Opaque source revision, absent on connections saved before revision tracking. */
  revision?: string
  /** When the current data source was connected; reset when it changes. */
  connectedAt: string
  updatedAt: string
}

export interface WebAnalyticsConfigEntry {
  connections?: WebAnalyticsConnectionConfigEntry[]
}

/**
 * One social account whose own posts a project reads. Bound to the immutable
 * `projects.id`; `projectName` is descriptive only. `credentials` holds the
 * platform's secrets and never leaves config.yaml.
 */
export interface SocialStatsConnectionConfigEntry {
  projectId: string
  projectName: string
  platform: SocialPlatform
  accountId: string
  accountName: string
  /** The Property of an Advanced portfolio the account belongs to. */
  targetKey?: string
  credentials: Record<string, string>
  connectedAt: string
  updatedAt: string
}

export interface SocialStatsConfigEntry {
  connections?: SocialStatsConnectionConfigEntry[]
}

export type CloudRunAuthMode = 'oauth' | 'service-account'

export interface CloudRunConnectionConfigEntry {
  projectName: string
  projectId?: string
  gcpProjectId: string
  serviceName?: string
  location?: string
  authMode: CloudRunAuthMode
  // service-account fields
  clientEmail?: string
  privateKey?: string
  // oauth fields
  refreshToken?: string
  tokenExpiresAt?: string
  scopes?: string[]
  createdAt: string
  updatedAt: string
}

export interface CloudRunConfigEntry {
  connections?: CloudRunConnectionConfigEntry[]
}

/**
 * Per-project OpenAI Advertiser API (ChatGPT ads) connection. The "SDK key"
 * is minted in OpenAI Ads Manager and scoped to one ad account; ad accounts
 * are not domain-bound, so the connection keys on the project name. The
 * `ads_connections` DB row holds metadata only — the key lives here.
 */
export interface OpenAiAdsConnectionConfigEntry {
  projectName: string
  apiKey: string
  adAccountId?: string | null
  createdAt: string
  updatedAt: string
}

export interface OpenAiAdsConfigEntry {
  connections?: OpenAiAdsConnectionConfigEntry[]
}

/**
 * Private OAuth credentials are bound to the immutable `projects.id`.
 * `projectName` is descriptive only and must never be used for lookup.
 */
export interface GoogleAdsConnectionConfigEntry {
  projectId: string
  projectName: string
  /**
   * Opaque, secret-free nonce minted on every OAuth connect/reconnect.
   * Refresh uses it as a compare-and-swap generation so an in-flight token
   * refresh can never restore an older Google principal.
   */
  credentialGeneration?: string
  accessToken?: string
  refreshToken?: string | null
  tokenExpiresAt?: string | null
  scopes?: string[]
  createdAt: string
  updatedAt: string
}

export interface GoogleAdsConfigEntry {
  developerToken?: string
  /** Optional dedicated OAuth app. Falls back to the shared `google` app. */
  clientId?: string
  clientSecret?: string
  connections?: GoogleAdsConnectionConfigEntry[]
}

/**
 * Private OAuth credentials are bound to the immutable `projects.id`.
 * `projectName` is descriptive only and must never be used for lookup.
 */
export interface GtmConnectionConfigEntry {
  projectId: string
  projectName: string
  /** See GoogleAdsConnectionConfigEntry.credentialGeneration. */
  credentialGeneration?: string
  accessToken?: string
  refreshToken?: string | null
  tokenExpiresAt?: string | null
  scopes?: string[]
  createdAt: string
  updatedAt: string
}

export interface GtmConfigEntry {
  /** Optional dedicated OAuth app. Falls back to the shared `google` app. */
  clientId?: string
  clientSecret?: string
  connections?: GtmConnectionConfigEntry[]
}

export interface WebflowConnectionConfigEntry extends WebflowConnectionRecord {
  projectName: string
}

export interface WebflowConfigEntry {
  connections?: WebflowConnectionConfigEntry[]
}

export type WordpressEnv = 'live' | 'staging'

export interface WordpressConnectionConfigEntry {
  projectName: string
  url: string
  stagingUrl?: string
  username: string
  appPassword: string
  defaultEnv: WordpressEnv
  createdAt: string
  updatedAt: string
}

export interface WordpressConfigEntry {
  connections?: WordpressConnectionConfigEntry[]
}

/**
 * Per-project WordPress traffic-logger connection. Separate from `wordpress.connections`,
 * which is the content-publishing client. Authenticates against the WP traffic plugin's
 * REST endpoint using a WordPress Application Password.
 */
export interface WordpressTrafficConnectionConfigEntry {
  projectName: string
  baseUrl: string
  username: string
  applicationPassword: string
  createdAt: string
  updatedAt: string
}

export interface WordpressTrafficConfigEntry {
  connections?: WordpressTrafficConnectionConfigEntry[]
}

export type VercelTrafficEnvironment = 'production' | 'preview'

/**
 * Per-project Vercel traffic connection. Authenticates against Vercel's
 * internal `request-logs` endpoint using a Vercel API token. The project id,
 * team id, and environment are non-secret and also mirrored onto the
 * `traffic_sources` row; the token lives only here.
 */
export interface VercelTrafficConnectionConfigEntry {
  projectName: string
  projectId: string
  teamId: string
  token: string
  environment: VercelTrafficEnvironment
  createdAt: string
  updatedAt: string
}

export interface VercelTrafficConfigEntry {
  connections?: VercelTrafficConnectionConfigEntry[]
}

interface CloudflareTrafficConnectionConfigBase {
  projectName: string
  /** `traffic_sources.id` for this connection — pairs the credential row with the DB row. */
  sourceId: string
  /** Semver of the Worker script bundle that was generated at connect/rotate time. */
  workerVersion: string
  /** Identifier of the bot/referer keyword set baked into the deployed Worker. */
  expectedBotListVersion: string
  /** Target zone retained for manual route instructions. Wrangler does not attach the route. */
  zoneId: string | null
  /** Optional Cloudflare account id emitted as top-level Wrangler configuration. */
  accountId: string | null
  createdAt: string
  updatedAt: string
}

/**
 * Direct-push credentials. The Worker reads both values from secret bindings;
 * generated source and Wrangler configuration never contain either cleartext
 * value. The DB stores only the bearer hash.
 */
export interface CloudflareDirectPushConnectionConfigEntry extends CloudflareTrafficConnectionConfigBase {
  /** Explicit transport discriminator. Missing legacy values normalize to direct-push. */
  deliveryMode: 'direct-push'
  /** Bearer token authenticating ingest requests. Verified server-side via sha256(bearer) === ingestTokenHash. */
  bearerToken: string
  /** HMAC-SHA256 shared secret. Worker signs `timestamp + "." + body` with it; server verifies. */
  hmacSecret: string
}

/**
 * Queue-pull credentials. The account-scoped token is used only by the local
 * Canonry server to pull and acknowledge Queue messages. It never enters the
 * traffic source row, generated Worker artifacts, CLI argv, or MCP output.
 */
export interface CloudflareQueuePullConnectionConfigEntry extends CloudflareTrafficConnectionConfigBase {
  deliveryMode: 'queue-pull'
  apiToken: string
  accountId: string
  queueId: string
  queueName: string
  retentionSeconds: number
}

export type CloudflareTrafficConnectionConfigEntry =
  | CloudflareDirectPushConnectionConfigEntry
  | CloudflareQueuePullConnectionConfigEntry

export interface CloudflareTrafficConfigEntry {
  connections?: CloudflareTrafficConnectionConfigEntry[]
}

/**
 * One injected remote MCP server Aero loads read-only tools from (OSS-A).
 * Generic shape: `{ url, token, label? }`. The transport is bearer-gated MCP
 * Streamable HTTP (the contract is frozen in `agent/remote-mcp.ts`). The
 * server is remote, never co-located in the OSS container; per-tenant
 * isolation is the token's responsibility, not the container boundary.
 */
export interface ExternalMcpServerConfig {
  /** Streamable HTTP endpoint of the remote MCP server. */
  url: string
  /** Bearer token sent as `Authorization: Bearer <token>`. */
  token: string
  /** Optional human label used in logs. Defaults to `url`. */
  label?: string
}

export interface AgentConfigEntry {
  /**
   * Agent mode. Three states, held on ONE field so they stay mutually
   * exclusive: there is no way to write down "off, but still waking itself".
   *
   *  - `'disabled'` turns the built-in Aero agent OFF entirely — the proactive
   *    auto-wake on run completion does not fire, the `SessionRegistry` is not
   *    constructed, and the interactive agent routes (`/projects/:name/agent/*`)
   *    plus the `canonry agent ask` CLI (a thin client of those routes) are not
   *    served. Resolved, with the `CANONRY_AGENT_DISABLED` env override, by
   *    `resolveAgentEnabled`.
   *  - `'prompt-only'` keeps every interactive surface and removes ONLY the
   *    proactive wake: Aero answers when asked and never starts a turn by
   *    itself, so it costs nothing while nobody is talking to it and never
   *    writes into the transcript unattended. Resolved, with the
   *    `CANONRY_AGENT_PROMPT_ONLY` env override, by
   *    `resolveAgentProactiveEnabled`.
   *  - absent (the default) leaves Aero enabled AND proactive, which is the
   *    behaviour every existing install already has.
   *
   * Both resolvers live in agent-config.ts.
   */
  mode?: 'disabled' | 'prompt-only'
  /**
   * Pin the LLM provider Aero reasons with.
   *
   * Absent (the default) keeps the historical behaviour: the first provider
   * holding a usable key wins, by `autoDetectPriority`. That default is an
   * accident of which ANSWER-ENGINE keys the install happens to hold -- an
   * install that sweeps with Claude silently gets Claude for Aero too, at that
   * provider's agent-tier pricing -- so any deployment that cares which model
   * answers has to say so here rather than rely on detection order.
   *
   * Ranked by `resolveSessionProviderAndModel`: an explicit per-request
   * provider beats this pin, and this pin beats both the persisted session row
   * and auto-detection. Because it outranks the row, a pin survives the
   * conversation-delete path that drops that row entirely. An explicit request
   * lasts one turn: the next turn that names no provider returns to the pin.
   *
   * Removing the pin does not move an existing session back to detection:
   * without a pin a session keeps its stored provider, as it always has, until
   * its conversation is deleted. Starting a new conversation keeps it too.
   */
  provider?: AgentProviderId
  /**
   * Model id for `provider`. Ignored unless `provider` is set: a model slug is
   * only meaningful against the provider that serves it. Absent uses that
   * provider's agent-tier default.
   */
  model?: string
  /**
   * Let signed-in viewer accounts use Aero. Off by default. A viewer gets their
   * own in-memory conversation, never the operator's, and every tool call runs
   * with the viewer's own read-only authority. `CANONRY_AGENT_ALLOW_VIEWERS`
   * overrides it; resolved by `resolveAgentAllowViewers`.
   */
  allowViewers?: boolean | null
  /**
   * How hard Aero asks the model to reason on every turn, one of
   * `AGENT_REASONING_LEVELS`. Absent uses the provider's default
   * (`PROVIDER_DEFAULT_REASONING`: `low` for OpenAI, `off` elsewhere; an
   * OpenRouter model takes its direct provider's level). The model
   * clamps a level it does not support. `CANONRY_AGENT_REASONING` overrides it;
   * resolved by `resolveAgentReasoning`.
   */
  reasoning?: AgentReasoningLevel | null
}

export interface DashboardConfigEntry {
  /**
   * First-open dashboard experience. `legacy` preserves the existing setup
   * wizard, `platform` enables the domain-first Agent Readiness launchpad, and
   * `auto` enables the launchpad only when the authoritative project list is
   * empty. Omitted defaults to `auto`: fresh installs use the launchpad after
   * an authoritative empty project-list response, while existing installs
   * retain the legacy wizard.
   */
  onboardingMode?: 'legacy' | 'platform' | 'auto'

  /**
   * Whether the browser dashboard requires Canonry's built-in password/session
   * gate. Defaults to true. Set false only when an upstream layer enforces auth
   * and the engine is not directly internet-reachable.
   */
  requirePassword?: boolean

  /**
   * Whether the dashboard shows footer links, repository guides on Agent
   * Setup, and community invitations in release highlights. Defaults to true.
   */
  showResourceLinks?: boolean

  /**
   * Whether the dashboard points people to product feedback, such as the
   * What's new note about `canonry feedback`. Defaults to true. The dashboard
   * has no feedback form; feedback goes through the CLI and MCP.
   */
  showFeedback?: boolean | null

  /**
   * Whether agent onboarding includes local plugins, CLI, and canonry-mcp
   * instructions. Defaults to true. Presentation only; does not change access
   * or hosted connector readiness.
   */
  showLocalAgentSetup?: boolean

  /**
   * Whether the top bar shows available updates and the What’s new control.
   * Defaults to true. Disable without turning off the underlying update check
   * or CLI update notice.
   */
  showUpdateNotification?: boolean

  /** Show installed release notes without inviting the operator to upgrade. Always enabled on managed runtimes. */
  whatsNewOnly?: boolean | null

  /**
   * The Canonry mark in the browser tab, sidebar, and dashboard sign-in:
   * `mascot` (default) or `icon`, the plugin icon's canary on a white tile,
   * for client deployments. Presentation only.
   */
  brandMark?: 'mascot' | 'icon'

  /** Legacy alias for managedRunKinds: ['answer-visibility']. */
  managedSweeps?: boolean | null
  /** Presentation only. Managed sweeps hide all launches; managed scans hide viewer launches. */
  managedRunKinds?: SchedulableRunKind[] | null
  /** Stored separately because older clients reject new kinds in managedRunKinds. */
  managedIntegrationKinds?: SchedulableRunKind[] | null
}

export interface ResearchConfigEntry {
  /** Allow signed-in viewers to run paid research queries. Defaults to false. */
  allowViewers?: boolean | null
  /** Viewer-created research runs allowed per project and UTC day. Defaults to 20. */
  viewerDailyRunLimit?: number | null
}

/**
 * Google Places API config — supplemental rendered-listing data for GBP
 * lodging locations (#648). The API key authenticates Place Details calls
 * (`X-Goog-Api-Key`); it is NOT OAuth and is unrelated to `google.clientId`.
 *   - `tier`: 'atmosphere' (default; amenity booleans for the cross-reference,
 *     1k free calls/month) | 'pro' (cheaper, accessibility-only) | 'off'.
 *   - `refreshIntervalDays`: minimum age before a location's Place Details is
 *     re-fetched during gbp-sync (default 7) — the cost lever, since amenities
 *     change rarely.
 */
export interface PlacesConfigEntry {
  apiKey?: string
  tier?: 'atmosphere' | 'pro' | 'off'
  refreshIntervalDays?: number
}

/**
 * Sign in with ChatGPT (see docs/chatgpt-sign-in.md). Off unless `clientId` is
 * set and `signIn` or `planUsage` is true, and only on an install with an
 * HTTPS `publicUrl`: OpenAI redirects back to
 * `<publicUrl>/api/v1/auth/chatgpt/callback`, which must be registered with
 * OpenAI exactly.
 */
export interface ChatGptConfigEntry {
  /** The OAuth client OpenAI registered for this install. */
  clientId?: string
  /** Only for a confidential client. */
  clientSecret?: string
  /** Offer "Continue with ChatGPT" on the sign-in screen to invited people. */
  signIn?: boolean
  /** Run each signed-in viewer's Aero on their own ChatGPT plan. Needs OpenAI's plan approval and `tokenKey`. */
  planUsage?: boolean
  /**
   * Viewers must connect their own ChatGPT plan to use Aero, so the install's
   * provider key never pays for viewer Aero. Needs `planUsage`.
   */
  requirePlan?: boolean
  /**
   * 64 hex characters (`openssl rand -hex 32`) that encrypt plan tokens at
   * rest. `CANONRY_CHATGPT_TOKEN_KEY` overrides it. Changing it asks every
   * connected person to connect again.
   */
  tokenKey?: string
}

export interface CanonryConfig {
  /** Sign in with ChatGPT and ChatGPT plan usage for Aero. */
  chatgpt?: ChatGptConfigEntry
  /** DataForSEO credentials and operator-set funding policy; config.yaml only. */
  seo?: SeoInstallConfig
  /** Model for domain classification, separate from the measured sweep engines and Aero. */
  classification?: import('@canonry/canonry-config').ClassificationConfig
  /**
   * Private opt-in TypeSafe classifier credentials and limits. Reloaded from
   * config.yaml before dispatch; the in-memory copy is a startup snapshot that
   * `saveConfigPatch` never writes back.
   */
  sentiment?: SentimentInstallConfigInput
  apiUrl: string
  publicUrl?: string
  /**
   * Shared MCP gateway this instance is registered with (the Canonry plugin).
   * Operator-set when onboarding the instance; Agent setup then shows plugin
   * instructions with this workspace. Blank `workspace` uses the public host.
   */
  mcpGateway?: import('@canonry/canonry-config').McpGatewayConfig | null
  /** Sub-path prefix when canonry is served behind a reverse proxy (e.g. "/canonry/"). */
  basePath?: string
  database: string
  apiKey: string
  port?: number
  // Legacy single-provider fields (backward compat)
  geminiApiKey?: string
  geminiModel?: string
  geminiQuota?: ProviderQuotaPolicy
  // Multi-provider config (API providers) — keyed by adapter name
  providers?: Record<string, ProviderConfigEntry>
  // CDP browser provider config (separate from API providers)
  cdp?: CdpConfigEntry
  google?: GoogleConfigEntry
  bing?: BingConfigEntry
  indexnow?: IndexNowConfigEntry
  ga4?: Ga4ConfigEntry
  /** Web analytics providers (Amplitude first), per project. Secrets stay here, never in the database. */
  webAnalytics?: WebAnalyticsConfigEntry
  socialStats?: SocialStatsConfigEntry
  cloudRun?: CloudRunConfigEntry
  wordpress?: WordpressConfigEntry
  webflow?: WebflowConfigEntry
  wordpressTraffic?: WordpressTrafficConfigEntry
  vercelTraffic?: VercelTrafficConfigEntry
  /**
   * AI visitor journeys. `visitorKeySecret` keys the per-visitor hash (HMAC).
   * It is generated on the first server start when absent and kept here, apart
   * from the database whose hashes it protects. `CANONRY_JOURNEY_KEY_SECRET`
   * overrides it. Changing it starts new visitor keys: stored journeys remain
   * but later visits no longer join them.
   */
  journeys?: { visitorKeySecret?: string | null } | null
  cloudflareTraffic?: CloudflareTrafficConfigEntry
  openaiAds?: OpenAiAdsConfigEntry
  googleAds?: GoogleAdsConfigEntry
  gtm?: GtmConfigEntry
  // Dashboard password hash (SHA-256 hex) — set during first dashboard visit
  dashboardPasswordHash?: string
  // Browser dashboard auth gate. `dashboard.requirePassword=false` trusts an
  // upstream auth layer while keeping API bearer-key auth intact.
  dashboard?: DashboardConfigEntry
  /** Paid research access and budget controls. */
  research?: ResearchConfigEntry
  // Telemetry (opt-out: undefined/true = enabled, false = disabled)
  telemetry?: boolean
  anonymousId?: string
  /** First-touch campaign tag (`--ref` / `CANONRY_REF`), kept once and sent with install telemetry. */
  installRef?: string
  // Last canonry CLI version observed by this install — used to fire a
  // single `cli.upgraded` event when the running binary version changes.
  lastSeenVersion?: string
  /**
   * The engine version the installed skill trees were last synced against.
   *
   * Deliberately separate from `lastSeenVersion`, which telemetry owns. Both
   * fields answer "have we seen this build before?", but they are consumed by
   * different subsystems and whichever writes first silences the other:
   * `detectAndTrackUpgrade` returns early on `lastSeenVersion === VERSION`, so
   * when auto-sync shared that field it permanently suppressed `cli.upgraded`.
   */
  lastSkillsSyncedVersion?: string
  /**
   * When the installed skill trees were last verified against the bundled
   * copies. Drives the interval half of the skills auto-sync: a version bump
   * is not the only way an installed copy goes wrong (hand-deleted files, a
   * partial install, a `$HOME` shared across machines), so the check also runs
   * on a timer. The comparison is local hash vs local hash, so it costs no
   * network. See `skills-autosync.ts`.
   */
  lastSkillsVerifiedAt?: string
  /** Set once when the first-activation notice has been shown; never unset. */
  activationNoticeShown?: boolean
  // Update-check opt-out — `false` disables the daily npm-registry probe.
  updateCheck?: boolean
  // Set by the CLI's daily npm-registry probe; cached for TTL gating.
  lastUpdateCheckAt?: string
  lastKnownLatestVersion?: string
  // Agent layer configuration (reserved — native loop TBD)
  agent?: AgentConfigEntry
  // Injected remote MCP servers Aero loads read-only tools from (OSS-A).
  // Parsed from config.yaml or the CANONRY_EXTERNAL_MCP env var (JSON array).
  // Generic capability: no host names or ads logic baked in.
  externalMcpServers?: ExternalMcpServerConfig[]
  // Google Places API config (supplemental GBP lodging data — #648)
  places?: PlacesConfigEntry
  // Read-only embed mode (#716) — opt-in chromeless render + frame-ancestors
  // framing contract. Off/absent keeps the default serve byte-for-byte
  // unchanged. Resolved (with env overrides) by resolveEmbedConfig in embed.ts.
  embed?: EmbedConfigEntry
}

function normalizeGoogleConfig(config: CanonryConfig): void {
  if (!config.google) return
  config.google.connections = (config.google.connections ?? []).map((connection) => ({
    ...connection,
    propertyId: connection.propertyId ?? null,
    refreshToken: connection.refreshToken ?? null,
    tokenExpiresAt: connection.tokenExpiresAt ?? null,
    scopes: connection.scopes ?? [],
  }))
}

function normalizeGoogleMarketingConfig(config: CanonryConfig): void {
  if (config.googleAds) {
    config.googleAds.connections = (config.googleAds.connections ?? []).map((connection) => ({
      ...connection,
      refreshToken: connection.refreshToken ?? null,
      tokenExpiresAt: connection.tokenExpiresAt ?? null,
      scopes: connection.scopes ?? [],
    }))
  }
  if (config.gtm) {
    config.gtm.connections = (config.gtm.connections ?? []).map((connection) => ({
      ...connection,
      refreshToken: connection.refreshToken ?? null,
      tokenExpiresAt: connection.tokenExpiresAt ?? null,
      scopes: connection.scopes ?? [],
    }))
  }
}

const savedWordpress = z.object({
  wordpress: z.object({
    connections: z.array(wordpressConnectionDtoSchema.extend({
      appPassword: z.string(),
      defaultEnv: wordpressConnectionDtoSchema.shape.defaultEnv.optional(),
    })).optional(),
  }).optional(),
})

/** Apply one synchronous edit to the latest settings. Publish to the server only after rename. */
export function editWordpressConnection<T>(
  runtime: CanonryConfig,
  configPath: string | undefined,
  projectName: string,
  edit: (config: CanonryConfig) => T,
): T {
  if (!configPath) return edit(runtime)
  const disk = loadConfigRaw(configPath)
  const connections = disk?.wordpress?.connections ?? []
  if (!disk || !savedWordpress.safeParse(disk).success ||
      new Set(connections.map(c => c.projectName)).size !== connections.length) {
    throw conflict('Cannot read WordPress settings. Check the server configuration before retrying.', {
      reason: 'wordpress-config-invalid',
    })
  }
  const current = (config: CanonryConfig) => {
    const entry = config.wordpress?.connections?.find(c => c.projectName === projectName)
    return entry && normalizeWordpressEntry(entry)
  }
  if (!isDeepStrictEqual(current(disk), current(runtime))) {
    throw conflict('The WordPress connection changed. Reload the settings before retrying.', {
      reason: 'wordpress-connection-changed',
    })
  }
  const result = edit(disk)
  if (result) {
    writeConfigAtomically(configPath, serializeConfig(disk))
    normalizeWordpressConfig(disk)
    if (disk.wordpress) runtime.wordpress = disk.wordpress
    else delete runtime.wordpress
  }
  return result
}

function normalizeWordpressEntry(connection: WordpressConnectionConfigEntry): WordpressConnectionConfigEntry {
  return {
    ...connection,
    url: connection.url.replace(/\/$/, ''),
    stagingUrl: connection.stagingUrl?.replace(/\/$/, ''),
    defaultEnv: connection.defaultEnv ?? 'live',
  }
}

function normalizeWordpressConfig(config: CanonryConfig): void {
  if (!config.wordpress) return
  config.wordpress.connections = (config.wordpress.connections ?? []).map(normalizeWordpressEntry)
}

function normalizeCloudflareTrafficConfig(config: CanonryConfig): void {
  for (const connection of config.cloudflareTraffic?.connections ?? []) {
    const legacy = connection as unknown as { deliveryMode?: unknown }
    if (legacy.deliveryMode === undefined) {
      legacy.deliveryMode = 'direct-push'
    }
  }
}

export function getConfigDir(): string {
  const override = process.env.CANONRY_CONFIG_DIR?.trim()
  if (override) {
    return override
  }

  return path.join(os.homedir(), '.canonry')
}

export function getConfigPath(): string {
  return path.join(getConfigDir(), 'config.yaml')
}

// The file each config `loadConfig` returns was read from. A server started
// with that config writes its changes back there (`createServer`'s
// `configPath`); a config built in memory has no entry.
const loadedConfigPaths = new WeakMap<CanonryConfig, string>()

/** The file `loadConfig` read this config from; undefined for a config built in memory. */
export function loadedConfigPath(config: CanonryConfig): string | undefined {
  return loadedConfigPaths.get(config)
}

/** Reject a `chatgpt` block that cannot work, with a message that says how to fix it. */
function validateChatGptConfig(value: unknown, configPath: string): void {
  if (value === undefined || value === null) return
  const invalid = (detail: string) => new CliError({
    code: 'CONFIG_INVALID',
    message: `Invalid config at ${configPath}: ${detail}`,
  })
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid('chatgpt must be a mapping.')
  const entry = value as Record<string, unknown>
  for (const key of ['clientId', 'clientSecret', 'tokenKey'] as const) {
    if (entry[key] !== undefined && entry[key] !== null && typeof entry[key] !== 'string') throw invalid(`chatgpt.${key} must be a string.`)
  }
  for (const key of ['signIn', 'planUsage', 'requirePlan'] as const) {
    if (entry[key] !== undefined && entry[key] !== null && typeof entry[key] !== 'boolean') throw invalid(`chatgpt.${key} must be true, false, or left blank.`)
  }
  const on = entry.signIn === true || entry.planUsage === true
  if (on && !(typeof entry.clientId === 'string' && entry.clientId.trim())) {
    throw invalid('chatgpt.clientId is required when chatgpt.signIn or chatgpt.planUsage is on.')
  }
  if (entry.requirePlan === true && entry.planUsage !== true) {
    throw invalid('chatgpt.requirePlan needs chatgpt.planUsage: true.')
  }
  if (entry.planUsage === true) {
    if (!isChatGptTokenKey(process.env.CANONRY_CHATGPT_TOKEN_KEY ?? entry.tokenKey)) {
      throw invalid('chatgpt.planUsage needs chatgpt.tokenKey (or CANONRY_CHATGPT_TOKEN_KEY): 64 hex characters, e.g. from `openssl rand -hex 32`.')
    }
  }
}

export function loadConfig(configPath = getConfigPath()): CanonryConfig {
  if (!fs.existsSync(configPath)) {
    // A missing config is a setup step for the operator, not a failure to
    // retry: exit 1 with the code the other config-less commands use.
    const message = `Config not found at ${configPath}.\n` +
      'Run "canonry bootstrap" to create the local Agent Readiness runtime; provider credentials are optional.\n' +
      'Use "canonry init" instead only when you want interactive provider/OAuth provisioning.'
    throw new CliError({ code: 'CONFIG_REQUIRED', message, displayMessage: message, details: { configPath } })
  }
  const raw = fs.readFileSync(configPath, 'utf-8')
  const parsed = parse(raw) as CanonryConfig
  if (!parsed.apiUrl || !parsed.database || !parsed.apiKey) {
    const missing = [
      !parsed.apiUrl && 'apiUrl',
      !parsed.database && 'database',
      !parsed.apiKey && 'apiKey',
    ].filter(Boolean).join(', ')
    throw new Error(
      `Invalid config at ${configPath} — missing: ${missing}.\n` +
      'Back up this config privately before you repair it.\n' +
      'Restore the missing values from a known-good backup. If none exists, recover the original values before you retry.\n' +
      'Keep the original API key and database path. Do not share secrets.\n' +
      'Do not use "canonry init --force" for recovery. It replaces credentials without a backup.',
    )
  }

  // Validate only the managed fields, without cloning/reordering the dashboard or
  // tightening validation of legacy fields (including blank YAML values).
  if (parsed.seo !== undefined && !seoInstallConfigSchema.safeParse(parsed.seo).success) {
    throw new CliError({ code: 'CONFIG_INVALID', message: `Invalid config at ${configPath}: seo requires an explicit funding mode, positive integer budget caps, and connection credentials.` })
  }
  if (!mcpGatewayConfigSchema.safeParse(parsed.mcpGateway).success) {
    throw new CliError({
      code: 'CONFIG_INVALID',
      message: `Invalid config at ${configPath}: mcpGateway needs an HTTPS url without credentials, query or fragment, an optional non-empty workspace, and an optional clientId of letters, digits, underscores or hyphens.`,
    })
  }
  if (!dashboardManagedSweepsSchema.safeParse(parsed.dashboard?.managedSweeps).success) {
    throw new CliError({
      code: 'CONFIG_INVALID',
      message: `Invalid config at ${configPath}: dashboard.managedSweeps must be true, false, or left blank.`,
    })
  }
  for (const key of ['whatsNewOnly', 'showFeedback'] as const) {
    const value = parsed.dashboard?.[key]
    if (value != null && typeof value !== 'boolean') {
      throw new CliError({
        code: 'CONFIG_INVALID',
        message: `Invalid config at ${configPath}: dashboard.${key} must be true, false, or left blank.`,
      })
    }
  }
  if (!researchAllowViewersSchema.safeParse(parsed.research?.allowViewers).success) {
    throw new CliError({
      code: 'CONFIG_INVALID',
      message: `Invalid config at ${configPath}: research.allowViewers must be true, false, or left blank.`,
    })
  }
  if (!dashboardManagedRunKindsSchema.safeParse(parsed.dashboard?.managedRunKinds).success) {
    throw new CliError({
      code: 'CONFIG_INVALID',
      message: `Invalid config at ${configPath}: dashboard.managedRunKinds must be a list of schedulable run kinds.`,
    })
  }
  if (!dashboardManagedIntegrationKindsSchema.safeParse(parsed.dashboard?.managedIntegrationKinds).success) {
    throw new CliError({ code: 'CONFIG_INVALID', message: `Invalid config at ${configPath}: dashboard.managedIntegrationKinds must list independent integration kinds.` })
  }
  if (!researchViewerDailyRunLimitSchema.safeParse(parsed.research?.viewerDailyRunLimit).success) {
    throw new CliError({
      code: 'CONFIG_INVALID',
      message: `Invalid config at ${configPath}: research.viewerDailyRunLimit must be a positive integer or left blank.`,
    })
  }
  if (!agentProviderSchema.safeParse(parsed.agent?.provider).success) {
    const pinned: unknown = parsed.agent?.provider
    const retired = typeof pinned === 'string' && isRetiredAgentProviderId(pinned)
    throw new CliError({
      code: 'CONFIG_INVALID',
      message: retired
        ? `Invalid config at ${configPath}: agent.provider ${pinned} was removed. `
          + `Pin one of ${AGENT_PROVIDER_IDS.join(', ')} (with a key under providers.<name>.apiKey), or leave it blank.`
        : `Invalid config at ${configPath}: agent.provider must be one of ${AGENT_PROVIDER_IDS.join(', ')}, or left blank.`,
    })
  }
  if (!agentModelSchema.safeParse(parsed.agent?.model).success) {
    throw new CliError({
      code: 'CONFIG_INVALID',
      message: `Invalid config at ${configPath}: agent.model must be a non-empty string or left blank.`,
    })
  }
  const journeySecret = parsed.journeys?.visitorKeySecret
  // Blank (absent, null, or an empty string) means generate one.
  if (journeySecret !== undefined && journeySecret !== null && (typeof journeySecret !== 'string' || (journeySecret.trim().length > 0 && journeySecret.trim().length < 32))) {
    throw new CliError({
      code: 'CONFIG_INVALID',
      message: `Invalid config at ${configPath}: journeys.visitorKeySecret must be a string of at least 32 characters, or left blank to generate one.`,
    })
  }
  validateChatGptConfig(parsed.chatgpt, configPath)
  if (!agentAllowViewersSchema.safeParse(parsed.agent?.allowViewers).success) {
    throw new CliError({
      code: 'CONFIG_INVALID',
      message: `Invalid config at ${configPath}: agent.allowViewers must be true, false, or left blank.`,
    })
  }
  if (!agentReasoningSchema.safeParse(parsed.agent?.reasoning).success) {
    throw new CliError({
      code: 'CONFIG_INVALID',
      message: `Invalid config at ${configPath}: agent.reasoning must be one of ${AGENT_REASONING_LEVELS.join(', ')}, or left blank.`,
    })
  }
  if (parsed.classification !== undefined) {
    const classification = classificationConfigSchema.safeParse(parsed.classification)
    if (!classification.success || (classification.data.model && !isAgentModelAccepted(classification.data.provider, classification.data.model))) {
      throw new CliError({
        code: 'CONFIG_INVALID',
        message: `Invalid config at ${configPath}: classification requires a supported provider and an available non-empty model.`,
      })
    }
    parsed.classification = classification.data
  }
  // A model without a provider is silently ignored at resolution time, which
  // is exactly the invisible-configuration failure this pin exists to remove.
  if (parsed.agent?.model && !parsed.agent?.provider) {
    throw new CliError({
      code: 'CONFIG_INVALID',
      message: `Invalid config at ${configPath}: agent.model requires agent.provider — a model id is only meaningful against the provider that serves it.`,
    })
  }

  // Migrate legacy geminiApiKey to providers map
  if (parsed.geminiApiKey && !parsed.providers?.gemini) {
    parsed.providers = {
      ...parsed.providers,
      gemini: {
        apiKey: parsed.geminiApiKey,
        model: parsed.geminiModel,
        quota: parsed.geminiQuota,
      },
    }
  }

  normalizeProviderBatchSettings(parsed.providers, configPath)
  normalizeGoogleConfig(parsed)
  normalizeGoogleMarketingConfig(parsed)
  normalizeWordpressConfig(parsed)
  normalizeCloudflareTrafficConfig(parsed)

  // Honor CANONRY_PORT env var — overrides apiUrl port so that CLI client
  // commands (status, run, etc.) connect to the same port as `canonry serve --port`.
  const portOverride = process.env.CANONRY_PORT?.trim()
  if (portOverride) {
    try {
      const url = new URL(parsed.apiUrl)
      url.port = portOverride
      parsed.apiUrl = url.origin
    } catch {
      // invalid URL in config, leave as-is
    }
  }

  // Honor CANONRY_BASE_PATH env var — overrides basePath from config so that CLI
  // client commands route to the correct sub-path when behind a reverse proxy.
  // Check presence (not truthiness) so that CANONRY_BASE_PATH='' explicitly
  // clears a basePath set in config.yaml, matching the server's normalization
  // which treats empty as "no prefix".
  if ('CANONRY_BASE_PATH' in process.env) {
    const val = process.env.CANONRY_BASE_PATH!.trim()
    parsed.basePath = val || undefined
  }

  // If basePath is configured (from config.yaml or CANONRY_BASE_PATH env var),
  // ensure apiUrl includes it so the CLI client constructs correct paths when
  // canonry runs behind a reverse proxy.
  // e.g. apiUrl: http://localhost:4100 + basePath: /canonry/ → effective apiUrl: http://localhost:4100/canonry
  // Safe to re-run: if apiUrl already contains the base path, it is left unchanged.
  if (parsed.basePath) {
    const normalizedBase = '/' + parsed.basePath.replace(/^\/|\/$/g, '')
    try {
      const url = new URL(parsed.apiUrl)
      if (normalizedBase !== '/' && !url.pathname.startsWith(normalizedBase)) {
        parsed.apiUrl = url.origin + normalizedBase
      }
    } catch {
      // invalid URL in config, leave as-is
    }
  }

  // Honor CANONRY_EXTERNAL_MCP, a JSON array of injected remote MCP servers
  // Aero loads read-only tools from (OSS-A). Env wins over config.yaml so a
  // container can inject servers without a config file. Malformed JSON or a
  // non-array value is ignored (logged-free, fail-soft) so a bad env var never
  // blocks startup.
  const parsedExternalMcp = parseExternalMcpEnv(process.env.CANONRY_EXTERNAL_MCP)
  if (parsedExternalMcp) {
    parsed.externalMcpServers = parsedExternalMcp
  }

  loadedConfigPaths.set(parsed, path.resolve(configPath))
  return parsed
}

/**
 * Parse the `CANONRY_EXTERNAL_MCP` env var into a validated list of remote MCP
 * server configs. Accepts a JSON array of `{ url, token, label? }`. Returns
 * undefined when the value is absent, empty, malformed, or carries no entry
 * with both a `url` and a `token`, the caller leaves `config.externalMcpServers`
 * untouched in that case.
 */
export function parseExternalMcpEnv(raw: string | undefined): ExternalMcpServerConfig[] | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  let value: unknown
  try {
    value = JSON.parse(trimmed)
  } catch {
    return undefined
  }
  if (!Array.isArray(value)) return undefined
  const servers: ExternalMcpServerConfig[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const candidate = entry as Record<string, unknown>
    const url = typeof candidate.url === 'string' ? candidate.url.trim() : ''
    const token = typeof candidate.token === 'string' ? candidate.token : ''
    if (!url || !token) continue
    const label = typeof candidate.label === 'string' ? candidate.label : undefined
    servers.push({ url, token, ...(label ? { label } : {}) })
  }
  return servers.length > 0 ? servers : undefined
}

/**
 * Read the raw on-disk config without applying any runtime transformations
 * (env-var overrides, legacy migrations, etc.).  Returns null when the
 * file does not exist or cannot be parsed.
 */
export function loadConfigRaw(configPath = getConfigPath()): CanonryConfig | null {
  if (!fs.existsSync(configPath)) return null
  try {
    return (parse(fs.readFileSync(configPath, 'utf-8')) as CanonryConfig) ?? null
  } catch {
    return null
  }
}

// Keep the original list readable by 7.172.0, including an explicit empty
// list when it overrides managedSweeps. Never mutate a running server's config.
function serializeConfig(config: Partial<CanonryConfig>): string {
  const dashboard = config.dashboard
  const kinds = dashboardManagedRunKindsSchema.safeParse(dashboard?.managedRunKinds).data
  if (!kinds?.some(isIndependentRefreshKind) || !dashboardManagedIntegrationKindsSchema.safeParse(dashboard?.managedIntegrationKinds).success) return stringify(config)
  return stringify({ ...config, dashboard: {
    ...dashboard,
    managedRunKinds: kinds.filter(kind => !isIndependentRefreshKind(kind)),
    managedIntegrationKinds: [...new Set([...(dashboard?.managedIntegrationKinds ?? []), ...kinds.filter(isIndependentRefreshKind)])],
  } })
}

/**
 * Replace the config as one same-directory rename. A failed write must leave
 * the previous config readable: OAuth/token lifecycle callers use that fact
 * to safely restore their in-memory state and let the operator retry.
 */
function writeConfigAtomically(configPath: string, contents: string): void {
  const directory = path.dirname(configPath)
  const temporaryPath = path.join(
    directory,
    `.${path.basename(configPath)}.${process.pid}.${crypto.randomUUID()}.tmp`,
  )
  let descriptor: number | undefined
  try {
    descriptor = fs.openSync(temporaryPath, 'wx', 0o600)
    // Explicitly set this after creation as well: umask can only make the
    // initial mode stricter, but config credentials must consistently remain
    // owner-readable/writable when an existing file is replaced.
    fs.fchmodSync(descriptor, 0o600)
    fs.writeFileSync(descriptor, contents, { encoding: 'utf-8' })
    fs.fsyncSync(descriptor)
    fs.closeSync(descriptor)
    descriptor = undefined
    // `rename` is atomic when both paths are in this directory/filesystem.
    fs.renameSync(temporaryPath, configPath)
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor)
      } catch {
        // Preserve the write error; best-effort cleanup follows.
      }
    }
    try {
      fs.unlinkSync(temporaryPath)
    } catch {
      // The original write error is actionable; do not mask it with a
      // secondary cleanup failure.
    }
    throw error
  }
}

export function unreadableSocialStats() {
  return conflict('Cannot read the social accounts in the server configuration. Check it before retrying.', { reason: 'social-stats-config-invalid' })
}

/**
 * Persist config to disk using a **read-modify-write** strategy.
 *
 * Instead of blindly overwriting the file with the full in-memory config,
 * we re-read the current on-disk state and merge the incoming config on
 * top. This prevents:
 *
 * 1. **Env-var override leakage** — `loadConfig()` mutates `apiUrl` and
 *    `basePath` based on `CANONRY_PORT` / `CANONRY_BASE_PATH`. A naïve
 *    save would persist those runtime-only values back to disk.
 *
 * 2. **Cross-session clobbering** — when `CANONRY_CONFIG_DIR` points to a
 *    test session directory, the in-memory config contains test-specific
 *    values (e.g. a temp `database` path). If another process later calls
 *    `saveConfig` for a targeted change, it should not overwrite unrelated
 *    fields that were loaded from a different session.
 */
export function saveConfig(config: CanonryConfig, configPath = getConfigPath()): void {
  const configDir = path.dirname(configPath)
  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 })
  }

  const onDisk = loadConfigRaw(configPath)
  // A password migration may finish while an operator is editing the file.
  // A new install has no file yet and may create its first connection.
  if (config.webAnalytics && fs.existsSync(configPath) &&
      (!onDisk || typeof onDisk !== 'object' || Array.isArray(onDisk))) {
    throw conflict('Cannot read web analytics settings. Check the server configuration before retrying.', {
      reason: 'web-analytics-config-invalid',
    })
  }

  if (config.socialStats && fs.existsSync(configPath) &&
      (!onDisk || typeof onDisk !== 'object' || Array.isArray(onDisk))) {
    throw unreadableSocialStats()
  }

  // Start with on-disk state as the base so that fields untouched by the
  // caller are preserved exactly as they were on disk.
  const merged: Record<string, unknown> = onDisk
    ? { ...(onDisk as unknown as Record<string, unknown>) }
    : {}

  // Overlay every field from the incoming config.
  for (const [key, value] of Object.entries(config)) {
    // A password migration can finish after a disconnect. Only the targeted
    // connection editor owns this section once the file exists.
    if (onDisk && (key === 'wordpress' || key === 'indexnow')) continue
    if (value !== undefined) {
      merged[key] = value
    }
  }

  // Restore on-disk values for fields that `loadConfig()` may have mutated
  // via env-var overrides — these are runtime-only and must not leak to disk.
  if (onDisk) {
    if (onDisk.webAnalytics) merged.webAnalytics = onDisk.webAnalytics
    else delete merged.webAnalytics
    if (onDisk.socialStats) merged.socialStats = onDisk.socialStats
    else delete merged.socialStats
    if (process.env.CANONRY_PORT?.trim() || onDisk.basePath) {
      merged.apiUrl = onDisk.apiUrl
    }
    if ('CANONRY_BASE_PATH' in process.env) {
      if (onDisk.basePath !== undefined) {
        merged.basePath = onDisk.basePath
      } else {
        delete merged.basePath
      }
    }
  }

  writeConfigAtomically(configPath, serializeConfig(merged))
}

/**
 * Perform a targeted (partial) save: read the on-disk config, apply only the
 * specified keys from `patch`, and write back.  Use this for runtime updates
 * (provider settings, connection tokens, etc.) to prevent a server started
 * with a temporary CANONRY_CONFIG_DIR from clobbering production values like
 * `database`, `apiKey`, and `anonymousId`. The `sentiment` block is never
 * written: it always keeps its on-disk value. So does `dashboardPasswordHash`,
 * which only `options.setDashboardPasswordHash` can add. `options.configPath`
 * names the file to patch; it defaults to `getConfigPath()`.
 */
export function saveConfigPatch(
  patch: Partial<CanonryConfig>,
  options: {
    setDashboardPasswordHash?: string
    configPath?: string
    /** Only the key editor and project removal supply their just-read section. */
    expectedIndexNow?: Pick<CanonryConfig, 'indexnow'>
    /** Only the scoped web analytics editor supplies its just-read disk section. */
    expectedWebAnalytics?: Pick<CanonryConfig, 'webAnalytics'>
    /** Only the social account editor, which has just read the section from disk, may change it. */
    editsSocialStats?: boolean
    /** Exact replacement for one connection; null removes it, including legacy Gemini credentials. */
    providerReplacement?: { name: string; entry: ProviderConfigEntry | null }
  } = {},
): void {
  const configPath = options.configPath ?? getConfigPath()
  const configDir = path.dirname(configPath)
  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 })
  }

  let base: Partial<CanonryConfig> = {}
  // Whether config.yaml was read as settings. Only then does a password
  // missing from it mean "no password": an absent, empty, or unreadable file
  // says nothing, and the patch stands.
  let baseRead = false
  const fileExists = fs.existsSync(configPath)
  if (fileExists) {
    const raw = fs.readFileSync(configPath, 'utf-8')
    try {
      const parsed: unknown = parse(raw)
      base = (parsed as Partial<CanonryConfig> | null) ?? {}
      baseRead = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    } catch {
      base = {}
    }
  }

  const merged = { ...base, ...patch }
  // Unrelated server writes may include a stale dashboard from startup.
  if (baseRead && options.configPath !== undefined && patch.apiKey && patch.database) {
    if (base.dashboard) merged.dashboard = base.dashboard
    else delete merged.dashboard
  }
  if (!baseRead && (patch.indexnow || options.expectedIndexNow)) {
    throw conflict('Cannot read IndexNow settings. Check the server configuration before retrying.', {
      reason: 'indexnow-config-invalid',
    })
  }
  if (options.expectedIndexNow) {
    if (!isDeepStrictEqual(base.indexnow, options.expectedIndexNow.indexnow)) {
      throw conflict('Cannot update IndexNow settings. Reload the server configuration and retry.', {
        reason: 'indexnow-config-changed',
      })
    }
  } else if (baseRead) {
    // Unrelated server patches can contain a startup snapshot of all keys.
    if (base.indexnow) merged.indexnow = base.indexnow
    else delete merged.indexnow
  }
  if (!baseRead && (patch.webAnalytics || options.expectedWebAnalytics)) {
    throw conflict('Cannot read web analytics settings. Check the server configuration before retrying.', {
      reason: 'web-analytics-config-invalid',
    })
  }
  if (options.expectedWebAnalytics) {
    if (!isDeepStrictEqual(base.webAnalytics, options.expectedWebAnalytics.webAnalytics)) {
      throw conflict('The web analytics settings changed before saving. Reload and retry.', {
        reason: 'web-analytics-connection-changed',
      })
    }
  } else if (baseRead) {
    // An unrelated server patch can carry a stale startup snapshot.
    if (base.webAnalytics) merged.webAnalytics = base.webAnalytics
    else delete merged.webAnalytics
  }
  if (!baseRead && (patch.socialStats || options.editsSocialStats)) throw unreadableSocialStats()
  if (baseRead && !options.editsSocialStats) {
    // An unrelated server patch can carry a stale startup snapshot.
    if (base.socialStats) merged.socialStats = base.socialStats
    else delete merged.socialStats
  }

  // A full startup snapshot can restore a damaged file. Only first-time
  // setup without a server-bound path may create a file from a partial patch.
  const incompleteServerConfig = options.configPath !== undefined && (!base.apiUrl || !base.database || !base.apiKey)
  if (((fileExists && !baseRead) || incompleteServerConfig) && (!patch.apiUrl || !patch.database || !patch.apiKey)) {
    throw conflict('Cannot read the server configuration. Repair the file and retry.', { reason: 'config-invalid' })
  }

  // Always preserve these critical production settings if they exist on disk.
  // This prevents a server started with a temporary CANONRY_CONFIG_DIR from
  // overwriting the production config file with its session-specific defaults.
  if (base.database) merged.database = base.database
  if (base.apiKey) merged.apiKey = base.apiKey
  if (base.anonymousId) merged.anonymousId = base.anonymousId

  // config.yaml is the only source of the dashboard password. Callers pass a
  // startup snapshot, and writing its hash back would undo a `canonry dashboard
  // reset-password` run while the server is up. Keep what a readable file
  // holds, including its absence: only first-run setup names a new hash, and
  // never over a saved one.
  if (base.dashboardPasswordHash) merged.dashboardPasswordHash = base.dashboardPasswordHash
  else if (options.setDashboardPasswordHash) merged.dashboardPasswordHash = options.setDashboardPasswordHash
  else if (baseRead) delete merged.dashboardPasswordHash

  // config.yaml is the only source of the sentiment block: the worker rereads
  // it before every dispatch, and callers pass a startup snapshot. Writing that
  // snapshot back would undo a live install disable, removal or key rotation,
  // so keep exactly what is on disk, including its absence.
  if (base.sentiment === undefined) delete merged.sentiment
  else merged.sentiment = base.sentiment

  // Only editWordpressConnection owns the project list. Other writes can carry
  // a startup snapshot from before a sibling connected or disconnected.
  if (baseRead) {
    if (base.wordpress) merged.wordpress = base.wordpress
    else delete merged.wordpress
  }

  // Deep-merge providers: for each provider, preserve keys that exist on disk
  // but are absent or null in the patch (e.g. vertexProject, vertexRegion,
  // vertexCredentials set manually on prod but unknown to a test session).
  if (base.providers && patch.providers) {
    merged.providers = { ...base.providers }
    for (const [key, patchEntry] of Object.entries(patch.providers)) {
      const baseEntry = base.providers[key] ?? {}
      merged.providers[key] = { ...baseEntry, ...patchEntry }
    }
  }

  // A lifecycle reset removes fields. Ordinary deep merge deliberately keeps
  // omitted fields, so it cannot implement a reset or disconnect.
  if (options.providerReplacement) {
    const { name, entry } = options.providerReplacement
    merged.providers = { ...merged.providers }
    if (entry === null) delete merged.providers[name]
    else merged.providers[name] = entry
    // Otherwise loadConfig would promote the old credential on restart.
    if (name === ProviderNames.gemini) {
      delete merged.geminiApiKey
      delete merged.geminiModel
      delete merged.geminiQuota
    }
  }

  writeConfigAtomically(configPath, serializeConfig(merged))
}

/**
 * Take the dashboard password off config.yaml. `saveConfigPatch` never removes
 * it, so the reset rewrites the file itself. A running server keeps the
 * password it started with until it restarts, and its later config writes
 * cannot put the hash back (see `saveConfigPatch`). Returns whether a
 * password was set.
 */
export function clearDashboardPassword(): { cleared: boolean, configPath: string } {
  const configPath = getConfigPath()
  // A missing file usually means the server runs from another config
  // directory. Reporting "nothing to reset" there would look like success.
  if (!fs.existsSync(configPath)) {
    throw new CliError({
      code: 'CONFIG_REQUIRED',
      message: `No config found at ${configPath}. If the server uses another config directory, set CANONRY_CONFIG_DIR to it and retry.`,
    })
  }

  const raw = fs.readFileSync(configPath, 'utf-8')
  let parsed: unknown
  try {
    parsed = parse(raw) ?? {}
  } catch {
    // YAML parser errors can include the secret-bearing source line.
    parsed = undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new CliError({
      code: 'CONFIG_INVALID',
      message: `Invalid config at ${configPath}: it could not be read as YAML settings. Repair the file and retry.`,
    })
  }

  // The server reads any falsy value as "no password", so this does too.
  const config = parsed as Record<string, unknown>
  if (!config.dashboardPasswordHash) {
    return { cleared: false, configPath }
  }

  delete config.dashboardPasswordHash
  writeConfigAtomically(configPath, serializeConfig(config))
  return { cleared: true, configPath }
}

export function configExists(): boolean {
  return fs.existsSync(getConfigPath())
}
