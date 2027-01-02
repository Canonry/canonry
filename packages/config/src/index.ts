import { agentProviderIdSchema, DEFAULT_VIEWER_RESEARCH_DAILY_RUN_LIMIT, isIndependentRefreshKind, providerQuotaPolicySchema, resolveProviderModel, schedulableRunKindSchema, type ProviderQuotaPolicy } from '@canonry/canonry-contracts'
import { z } from 'zod'

/** Presentation only. A missing or blank YAML value leaves the opt-in unset. */
export const dashboardManagedSweepsSchema = z.boolean().nullish()
export const researchAllowViewersSchema = z.boolean().nullish()
/** Lets signed-in viewer accounts use Aero, in their own read-only lane. Blank leaves it off. */
export const agentAllowViewersSchema = z.boolean().nullish()
/** Reasoning levels Aero can ask a model for, lowest to highest (pi-agent-core's `ThinkingLevel`). */
export const AGENT_REASONING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type AgentReasoningLevel = (typeof AGENT_REASONING_LEVELS)[number]
export const agentReasoningSchema = z.enum(AGENT_REASONING_LEVELS).nullish()
export const researchViewerDailyRunLimitSchema = z.number().int().positive().nullish()
export const dashboardManagedRunKindsSchema = z.array(schedulableRunKindSchema).nullish()
export const dashboardManagedIntegrationKindsSchema = z.array(schedulableRunKindSchema.refine(isIndependentRefreshKind)).nullish()

/**
 * Which LLM provider Aero reasons with, and the model id for it. Blank leaves
 * Aero on auto-detection, which is the historical behaviour.
 */
export const agentProviderSchema = agentProviderIdSchema.nullish()
export const agentModelSchema = z.string().trim().min(1).nullish()

/**
 * The shared MCP gateway an operator registered this instance with, so Agent
 * setup can show Canonry plugin instructions for this workspace. `workspace`
 * is what a user enters at the gateway; blank uses this instance's public host.
 * `clientId` is the OAuth client the gateway registered here, which the consent
 * page then shows as the operator's rather than as self-registered.
 */
export const mcpGatewayConfigSchema = z.object({
  url: z.url().refine(value => {
    try {
      const parsed = new URL(value)
      return parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search && !parsed.hash
    } catch {
      return false
    }
  }),
  workspace: z.string().trim().min(1).max(253).nullish(),
  clientId: z.string().regex(/^[\w-]{1,256}$/).nullish(),
}).strict().nullish()
export type McpGatewayConfig = NonNullable<z.infer<typeof mcpGatewayConfigSchema>>

/** Host-only trust anchor. No API, account role, or key scope can modify it. */
export function resolveOperatorApiKeyIds(source: NodeJS.ProcessEnv): string[] {
  const raw = source.CANONRY_OPERATOR_KEY_IDS?.trim()
  if (!raw) return []
  const parsed = z.array(z.string().regex(/^[\w-]{1,256}$/)).max(100)
    .safeParse(raw.split(',').map(id => id.trim()))
  if (!parsed.success) throw new Error('CANONRY_OPERATOR_KEY_IDS must contain at most 100 comma-separated API key IDs (letters, digits, underscores, hyphens; no wildcards).')
  return [...new Set(parsed.data)]
}

const envSchema = z.object({
  DATABASE_URL: z.string().default('postgresql://aeo:aeo@postgres:5432/aeo_platform'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  WEB_PORT: z.coerce.number().int().positive().default(4173),
  BOOTSTRAP_SECRET: z.string().default('change-me'),
  CANONRY_BASE_PATH: z.string().default('/'),
  // Gemini
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().optional(),
  GEMINI_BASE_URL: z.string().optional(),
  GEMINI_MAX_CONCURRENCY: z.coerce.number().int().positive().default(2),
  GEMINI_MAX_REQUESTS_PER_MINUTE: z.coerce.number().int().positive().default(10),
  GEMINI_MAX_REQUESTS_PER_DAY: z.coerce.number().int().positive().default(1000),
  // Gemini Vertex AI (alternative to API key auth)
  GEMINI_VERTEX_PROJECT: z.string().optional(),
  GEMINI_VERTEX_REGION: z.string().optional(),
  GEMINI_VERTEX_CREDENTIALS: z.string().optional(),
  // OpenAI
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().optional(),
  OPENAI_BASE_URL: z.string().optional(),
  OPENAI_MAX_CONCURRENCY: z.coerce.number().int().positive().default(2),
  OPENAI_MAX_REQUESTS_PER_MINUTE: z.coerce.number().int().positive().default(10),
  OPENAI_MAX_REQUESTS_PER_DAY: z.coerce.number().int().positive().default(1000),
  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_MODEL: z.string().optional(),
  OPENROUTER_MAX_CONCURRENCY: z.coerce.number().int().positive().default(2),
  OPENROUTER_MAX_REQUESTS_PER_MINUTE: z.coerce.number().int().positive().default(10),
  OPENROUTER_MAX_REQUESTS_PER_DAY: z.coerce.number().int().positive().default(1000),
  // Anthropic / Claude
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().optional(),
  ANTHROPIC_MAX_CONCURRENCY: z.coerce.number().int().positive().default(2),
  ANTHROPIC_MAX_REQUESTS_PER_MINUTE: z.coerce.number().int().positive().default(10),
  ANTHROPIC_MAX_REQUESTS_PER_DAY: z.coerce.number().int().positive().default(1000),
  // Perplexity
  PERPLEXITY_API_KEY: z.string().optional(),
  PERPLEXITY_MODEL: z.string().optional(),
  PERPLEXITY_MAX_CONCURRENCY: z.coerce.number().int().positive().default(2),
  PERPLEXITY_MAX_REQUESTS_PER_MINUTE: z.coerce.number().int().positive().default(10),
  PERPLEXITY_MAX_REQUESTS_PER_DAY: z.coerce.number().int().positive().default(1000),
  // Meta Muse
  MUSE_API_KEY: z.string().optional(),
  MUSE_MODEL: z.string().optional(),
  MUSE_BASE_URL: z.string().optional(),
  MUSE_MAX_CONCURRENCY: z.coerce.number().int().positive().default(2),
  MUSE_MAX_REQUESTS_PER_MINUTE: z.coerce.number().int().positive().default(10),
  MUSE_MAX_REQUESTS_PER_DAY: z.coerce.number().int().positive().default(1000),
  // Secret for HMAC-signing Google OAuth state parameters. Required for
  // cloud deployments that mount googleRoutes; the plugin refuses to register
  // without it (see packages/api-routes/src/google.ts).
  GOOGLE_STATE_SECRET: z.string().optional(),
  CANONRY_RESEARCH_ALLOW_VIEWERS: z.string().optional(),
  CANONRY_RESEARCH_VIEWER_DAILY_RUN_LIMIT: z.coerce.number().int().positive().default(DEFAULT_VIEWER_RESEARCH_DAILY_RUN_LIMIT),
})

export interface ProviderEnvConfig {
  apiKey: string
  model?: string
  /**
   * Custom API endpoint (e.g. a proxy in front of the provider API). Sourced
   * from `GEMINI_BASE_URL` / `OPENAI_BASE_URL`; threaded into the adapter's
   * SDK client. Undefined when unset — the SDK uses its default endpoint.
   */
  baseUrl?: string
  quota: ProviderQuotaPolicy
  vertexProject?: string
  vertexRegion?: string
  vertexCredentials?: string
}

/**
 * A provider entry as `bootstrap` / `init` read it from the environment.
 * `model` is set only by its env var, and `quota` never is: an unset field
 * stays undefined so a saved value survives a rerun. A new entry gets the
 * setup defaults from `withBootstrapProviderDefaults`.
 */
export interface BootstrapProviderEnvConfig {
  apiKey: string
  model?: string
  baseUrl?: string
  quota?: ProviderQuotaPolicy
  vertexProject?: string
  vertexRegion?: string
  vertexCredentials?: string
}

export interface LocalBootstrapProviderConfig {
  apiKey?: string
  baseUrl: string
  model?: string
  quota?: ProviderQuotaPolicy
}

export interface BootstrapEnv {
  apiKey?: string
  apiUrl?: string
  databasePath?: string
  googleClientId?: string
  googleClientSecret?: string
  providers: {
    gemini?: BootstrapProviderEnvConfig
    openai?: BootstrapProviderEnvConfig
    claude?: BootstrapProviderEnvConfig
    perplexity?: BootstrapProviderEnvConfig
    muse?: BootstrapProviderEnvConfig
    local?: LocalBootstrapProviderConfig
    openrouter?: BootstrapProviderEnvConfig
  }
}

export type BootstrapProviderName = keyof BootstrapEnv['providers']

/** The model a provider entry starts with when setup creates it and no model env var is set. */
export const BOOTSTRAP_PROVIDER_DEFAULT_MODELS: Readonly<Record<BootstrapProviderName, string>> = {
  gemini: 'gemini-flash-latest',
  openai: 'gpt-5.4',
  claude: 'claude-sonnet-4-6',
  perplexity: resolveProviderModel('perplexity', 'fast'),
  muse: 'muse-spark-1.3',
  local: 'llama3',
  openrouter: 'google/gemini-3.8-flash',
}

/** The quota a provider entry starts with when setup creates it. Bootstrap reads no quota env vars. */
export const BOOTSTRAP_PROVIDER_DEFAULT_QUOTA: Readonly<ProviderQuotaPolicy> = {
  maxConcurrency: 2,
  maxRequestsPerMinute: 10,
  maxRequestsPerDay: 500,
}

/**
 * Fill the setup defaults into a provider entry's gaps: a missing (or blank
 * YAML) model or quota. Any value already present, from the environment or
 * from a saved entry, is kept.
 */
export function withBootstrapProviderDefaults<T extends { model?: string | null; quota?: Partial<ProviderQuotaPolicy> | null }>(
  name: BootstrapProviderName,
  entry: T,
): T & { model: string; quota: Partial<ProviderQuotaPolicy> } {
  return {
    ...entry,
    model: entry.model ?? BOOTSTRAP_PROVIDER_DEFAULT_MODELS[name],
    quota: entry.quota ?? { ...BOOTSTRAP_PROVIDER_DEFAULT_QUOTA },
  }
}

export interface PlatformEnv {
  databaseUrl: string
  apiPort: number
  webPort: number
  basePath: string
  bootstrapSecret: string
  /**
   * Required for cloud deployments that expose Google OAuth routes. Sourced
   * from `GOOGLE_STATE_SECRET`. Undefined when unset — the api-routes plugin
   * will refuse to register googleRoutes in that case, which is the secure
   * default.
   */
  googleStateSecret?: string
  research: {
    allowViewers: boolean
    viewerDailyRunLimit: number
  }
  providers: {
    gemini?: ProviderEnvConfig
    openai?: ProviderEnvConfig
    claude?: ProviderEnvConfig
    perplexity?: ProviderEnvConfig
    muse?: ProviderEnvConfig
    openrouter?: ProviderEnvConfig
  }
}

// A reverse proxy's URL can include a base path. Never store credentials,
// queries or fragments in the address used for browser and OAuth redirects.
const bootstrapPublicUrl = z.url({ protocol: /^https?$/, normalize: true })
  .pipe(z.string().refine(value => {
    const url = new URL(value)
    return value === url.origin + url.pathname
  }, 'Use a public HTTP(S) URL without credentials, query or fragment'))

export const bootstrapPublicUrlEnvSchema = z.object({
  CANONRY_PUBLIC_URL: z.string().optional()
    .transform(value => value?.trim() || undefined)
    .pipe(bootstrapPublicUrl.optional()),
})

const bootstrapEnvSchema = z.object({
  CANONRY_API_KEY: z.string().optional(),
  CANONRY_API_URL: z.string().optional(),
  CANONRY_DATABASE_PATH: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().optional(),
  GEMINI_BASE_URL: z.string().optional(),
  GEMINI_VERTEX_PROJECT: z.string().optional(),
  GEMINI_VERTEX_REGION: z.string().optional(),
  GEMINI_VERTEX_CREDENTIALS: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().optional(),
  OPENAI_BASE_URL: z.string().optional(),
  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_MODEL: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().optional(),
  PERPLEXITY_API_KEY: z.string().optional(),
  PERPLEXITY_MODEL: z.string().optional(),
  MUSE_API_KEY: z.string().optional(),
  MUSE_MODEL: z.string().optional(),
  MUSE_BASE_URL: z.string().optional(),
  LOCAL_BASE_URL: z.string().optional(),
  LOCAL_API_KEY: z.string().optional(),
  LOCAL_MODEL: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
})

export function getPlatformEnv(source: NodeJS.ProcessEnv): PlatformEnv {
  const parsed = envSchema.parse(source)

  const providers: PlatformEnv['providers'] = {}
  if (parsed.OPENROUTER_API_KEY?.trim()) {
    providers.openrouter = {
      apiKey: parsed.OPENROUTER_API_KEY.trim(), model: parsed.OPENROUTER_MODEL?.trim() || undefined,
      quota: providerQuotaPolicySchema.parse({ maxConcurrency: parsed.OPENROUTER_MAX_CONCURRENCY, maxRequestsPerMinute: parsed.OPENROUTER_MAX_REQUESTS_PER_MINUTE, maxRequestsPerDay: parsed.OPENROUTER_MAX_REQUESTS_PER_DAY }),
    }
  }

  if (parsed.GEMINI_API_KEY || parsed.GEMINI_VERTEX_PROJECT) {
    providers.gemini = {
      apiKey: parsed.GEMINI_API_KEY ?? '',
      model: parsed.GEMINI_MODEL,
      baseUrl: parsed.GEMINI_BASE_URL,
      quota: providerQuotaPolicySchema.parse({
        maxConcurrency: parsed.GEMINI_MAX_CONCURRENCY,
        maxRequestsPerMinute: parsed.GEMINI_MAX_REQUESTS_PER_MINUTE,
        maxRequestsPerDay: parsed.GEMINI_MAX_REQUESTS_PER_DAY,
      }),
      vertexProject: parsed.GEMINI_VERTEX_PROJECT,
      vertexRegion: parsed.GEMINI_VERTEX_REGION,
      vertexCredentials: parsed.GEMINI_VERTEX_CREDENTIALS,
    }
  }

  if (parsed.OPENAI_API_KEY) {
    providers.openai = {
      apiKey: parsed.OPENAI_API_KEY,
      model: parsed.OPENAI_MODEL,
      baseUrl: parsed.OPENAI_BASE_URL,
      quota: providerQuotaPolicySchema.parse({
        maxConcurrency: parsed.OPENAI_MAX_CONCURRENCY,
        maxRequestsPerMinute: parsed.OPENAI_MAX_REQUESTS_PER_MINUTE,
        maxRequestsPerDay: parsed.OPENAI_MAX_REQUESTS_PER_DAY,
      }),
    }
  }

  if (parsed.ANTHROPIC_API_KEY) {
    providers.claude = {
      apiKey: parsed.ANTHROPIC_API_KEY,
      model: parsed.ANTHROPIC_MODEL,
      quota: providerQuotaPolicySchema.parse({
        maxConcurrency: parsed.ANTHROPIC_MAX_CONCURRENCY,
        maxRequestsPerMinute: parsed.ANTHROPIC_MAX_REQUESTS_PER_MINUTE,
        maxRequestsPerDay: parsed.ANTHROPIC_MAX_REQUESTS_PER_DAY,
      }),
    }
  }

  if (parsed.PERPLEXITY_API_KEY) {
    providers.perplexity = {
      apiKey: parsed.PERPLEXITY_API_KEY,
      // A retired Sonar name resolves to the Agent API preset that now answers.
      model: parsed.PERPLEXITY_MODEL === undefined ? undefined : resolveProviderModel('perplexity', parsed.PERPLEXITY_MODEL),
      quota: providerQuotaPolicySchema.parse({
        maxConcurrency: parsed.PERPLEXITY_MAX_CONCURRENCY,
        maxRequestsPerMinute: parsed.PERPLEXITY_MAX_REQUESTS_PER_MINUTE,
        maxRequestsPerDay: parsed.PERPLEXITY_MAX_REQUESTS_PER_DAY,
      }),
    }
  }

  const museKey = parsed.MUSE_API_KEY?.trim()
  if (museKey) {
    providers.muse = {
      apiKey: museKey,
      model: parsed.MUSE_MODEL?.trim() || undefined,
      baseUrl: parsed.MUSE_BASE_URL?.trim() || undefined,
      quota: providerQuotaPolicySchema.parse({
        maxConcurrency: parsed.MUSE_MAX_CONCURRENCY,
        maxRequestsPerMinute: parsed.MUSE_MAX_REQUESTS_PER_MINUTE,
        maxRequestsPerDay: parsed.MUSE_MAX_REQUESTS_PER_DAY,
      }),
    }
  }

  return {
    databaseUrl: parsed.DATABASE_URL,
    apiPort: parsed.API_PORT,
    webPort: parsed.WEB_PORT,
    basePath: parsed.CANONRY_BASE_PATH,
    bootstrapSecret: parsed.BOOTSTRAP_SECRET,
    googleStateSecret: parsed.GOOGLE_STATE_SECRET,
    research: {
      allowViewers: parseBooleanEnv(parsed.CANONRY_RESEARCH_ALLOW_VIEWERS) ?? false,
      viewerDailyRunLimit: parsed.CANONRY_RESEARCH_VIEWER_DAILY_RUN_LIMIT,
    },
    providers,
  }
}

function parseBooleanEnv(value: string | undefined): boolean | undefined {
  const normalized = value?.trim().toLowerCase()
  if (!normalized) return undefined
  if (normalized === '1' || normalized === 'true' || normalized === 'yes') return true
  if (normalized === '0' || normalized === 'false' || normalized === 'no') return false
  return undefined
}

export function getBootstrapEnv(
  source: NodeJS.ProcessEnv,
  overrides?: Partial<Record<string, string | undefined>>,
): BootstrapEnv {
  const filtered = overrides
    ? Object.fromEntries(Object.entries(overrides).filter(([, v]) => v != null))
    : {}
  const parsed = bootstrapEnvSchema.parse({ ...source, ...filtered })
  const providers: BootstrapEnv['providers'] = {}
  if (parsed.OPENROUTER_API_KEY?.trim()) {
    providers.openrouter = { apiKey: parsed.OPENROUTER_API_KEY.trim(), model: parsed.OPENROUTER_MODEL?.trim() || undefined, quota: undefined }
  }

  // `model` comes only from its env var and `quota` from none: both stay
  // undefined here (in the key positions a written entry keeps) so a rerun
  // never replaces a saved value with a default.
  if (parsed.GEMINI_API_KEY || parsed.GEMINI_VERTEX_PROJECT) {
    providers.gemini = {
      apiKey: parsed.GEMINI_API_KEY ?? '',
      model: parsed.GEMINI_MODEL || undefined,
      baseUrl: parsed.GEMINI_BASE_URL,
      quota: undefined,
      vertexProject: parsed.GEMINI_VERTEX_PROJECT,
      vertexRegion: parsed.GEMINI_VERTEX_REGION,
      vertexCredentials: parsed.GEMINI_VERTEX_CREDENTIALS,
    }
  }

  if (parsed.OPENAI_API_KEY) {
    providers.openai = {
      apiKey: parsed.OPENAI_API_KEY,
      model: parsed.OPENAI_MODEL || undefined,
      baseUrl: parsed.OPENAI_BASE_URL,
      quota: undefined,
    }
  }

  if (parsed.ANTHROPIC_API_KEY) {
    providers.claude = {
      apiKey: parsed.ANTHROPIC_API_KEY,
      model: parsed.ANTHROPIC_MODEL || undefined,
      quota: undefined,
    }
  }

  if (parsed.PERPLEXITY_API_KEY) {
    providers.perplexity = {
      apiKey: parsed.PERPLEXITY_API_KEY,
      // A retired Sonar name resolves to the Agent API preset that now answers.
      model: parsed.PERPLEXITY_MODEL ? resolveProviderModel('perplexity', parsed.PERPLEXITY_MODEL) : undefined,
      quota: undefined,
    }
  }

  const museKey = parsed.MUSE_API_KEY?.trim()
  if (museKey) {
    providers.muse = {
      apiKey: museKey,
      model: parsed.MUSE_MODEL?.trim() || undefined,
      baseUrl: parsed.MUSE_BASE_URL?.trim() || undefined,
      quota: undefined,
    }
  }

  if (parsed.LOCAL_BASE_URL) {
    providers.local = {
      baseUrl: parsed.LOCAL_BASE_URL,
      apiKey: parsed.LOCAL_API_KEY,
      model: parsed.LOCAL_MODEL || undefined,
      quota: undefined,
    }
  }

  return {
    apiKey: parsed.CANONRY_API_KEY,
    apiUrl: parsed.CANONRY_API_URL,
    databasePath: parsed.CANONRY_DATABASE_PATH,
    googleClientId: parsed.GOOGLE_CLIENT_ID,
    googleClientSecret: parsed.GOOGLE_CLIENT_SECRET,
    providers,
  }
}

export { sentimentInstallConfigSchema, resolveSentimentInstallConfig, sentimentInstallReadiness } from './sentiment.js'
export { classificationConfigSchema } from './classification.js'
export type { ClassificationConfig } from './classification.js'
export type { SentimentInstallConfig, SentimentInstallConfigInput } from './sentiment.js'

/** The part of an answer-service descriptor bootstrap reads: its id and credential env variables. */
export interface AnswerServiceEnvDescriptor {
  id: string
  settings: { fields: ReadonlyArray<{ key: 'apiKey'; env: string | null }> }
}

/**
 * Credentials for hosted answer services, read generically from each
 * descriptor's declared env variables, so a new service needs no edit here.
 * Only a non-blank key creates an entry; a service whose variable is unset is
 * left out entirely (never an empty or default entry).
 */
export function getAnswerServiceEnv(
  source: NodeJS.ProcessEnv,
  services: readonly AnswerServiceEnvDescriptor[],
): Record<string, { apiKey: string }> {
  const providers: Record<string, { apiKey: string }> = {}
  for (const service of services) {
    for (const field of service.settings.fields) {
      if (field.key !== 'apiKey' || !field.env) continue
      const value = source[field.env]?.trim()
      if (value) providers[service.id] = { apiKey: value }
    }
  }
  return providers
}
export * from './seo.js'
export * from './connect.js'
export * from './mcp-gateway.js'
