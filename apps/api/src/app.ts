import Fastify from 'fastify'
import { randomUUID } from 'node:crypto'

import type { PlatformEnv } from '@canonry/canonry-config'
import { resolveOperatorApiKeyIds } from '@canonry/canonry-config'
import { OPENROUTER_MODEL_PATTERN } from '@canonry/canonry-contracts'
import { createClient, landingPathRepairNames, migrate, OperationalLogStore, repairLandingPathsOnStartup } from '@canonry/canonry-db'
import { apiRoutes, backfillProjectAnswerMentions, registerResponseCompression, resolveTrustProxy } from '@canonry/canonry-api-routes'
import { addLogListener, createFastifyLogger } from '@canonry/canonry-api-routes/runtime-logger'

import { registerHealthRoutes } from './routes/health.js'
import { registerTelemetryCollectorRoutes } from './routes/telemetry-collector.js'

export async function buildApp(env: PlatformEnv) {
  const operatorApiKeyIds = resolveOperatorApiKeyIds(process.env)
  // A cloud deployment is always behind at least one load balancer, so the
  // socket's peer is never the caller. Anything keyed on `request.ip` — the
  // sign-in budget in particular — is meaningless until this says which hops
  // to believe. See `resolveTrustProxy`.
  //
  // Leaving CANONRY_TRUST_PROXY unset does NOT mean "no proxy" here the way it
  // safely does for a standalone `canonry serve` — this app only ever runs
  // behind a load balancer, so an unset value silently makes every caller
  // resolve to that load balancer's own address, and every per-caller
  // rate-limit / login budget collapses into one shared bucket that punishes
  // every real caller for one attacker. That degradation must be an explicit
  // operator decision, not a silent default, so refuse to start instead.
  const rawTrustProxy = process.env.CANONRY_TRUST_PROXY
  if (rawTrustProxy === undefined) {
    throw new Error(
      'CANONRY_TRUST_PROXY is not set. This deployment always sits behind a load balancer, so '
      + 'leaving it unset makes every caller resolve to the load balancer\'s own address and '
      + 'collapses every per-caller rate limit / login budget into one shared bucket. Set it to the '
      + 'comma-separated list of trusted proxy addresses or CIDRs, or explicitly to "false" '
      + 'only if this deployment is truly reachable directly with nothing in front of it.',
    )
  }
  const trustProxy = resolveTrustProxy(rawTrustProxy)
  const app = Fastify({
    loggerInstance: createFastifyLogger({ module: 'CloudApi' }),
    genReqId: () => randomUUID(),
    trustProxy,
  })
  registerResponseCompression(app)

  // Connect to database and register shared API routes
  const db = createClient(env.databaseUrl)
  // Runtime capture needs the new tables before the first log event. Apply
  // additive migrations on fresh installs and upgrades, just like local serve.
  try { migrate(db) } catch (error) { db.$client.close(); throw error }
  // A large upgrade can exceed Fastify's ready-hook deadline. Complete
  // repairs before starting that timer, without relaxing plugin deadlines.
  for (const name of landingPathRepairNames) {
    try {
      await repairLandingPathsOnStartup(db, name)
    } catch (err) {
      app.log.warn({ err, name }, 'Landing-page repair will retry on next startup')
    }
  }
  const operationalLogs = new OperationalLogStore(db, {
    retention: env.databaseUrl === ':memory:' ? 'process' : 'durable',
  })

  const providerSummary = (['gemini', 'openai', 'claude', 'perplexity', 'muse', 'openrouter'] as const).map(name => ({
    name,
    model: env.providers[name]?.model,
    configured: !!env.providers[name],
    quota: env.providers[name]?.quota,
  }))
  // Cloud validates the same public model-id conventions as local serve
  // without importing execution adapters (and their provider SDK graphs).
  //
  // This list is not only a catalog: `apiRoutes` fans its NAMES out as the
  // provider allowlist for project, query, run, apply, and schedule writes. A
  // missing entry is therefore not a cosmetic gap — the provider stops being
  // writable on Cloud while local `canonry serve` still accepts it. It must
  // name EVERY registered adapter (`API_ADAPTERS` + `BROWSER_ADAPTERS` in
  // packages/canonry/src/server.ts), which is what `PROVIDER_NAMES` in
  // contracts enumerates; `app.test.ts` pins that invariant.
  //
  // KEEP IN SYNC with each adapter's `modelRegistry` in
  // packages/provider-*/src/adapter.ts (defaultModel / knownModels /
  // validationPattern / validationHint). This is a deliberate hand-mirrored copy
  // because apps/api must not pull the provider SDK graphs; a stale copy makes
  // the cloud /settings catalog advertise a wrong "inherited default" and a
  // truncated model list versus what `canonry serve` actually runs. Durable fix
  // (deferred): move each registry into an SDK-free module shared by the adapter
  // and this list so they cannot drift.
  const providerAdapters = [
    {
      name: 'openrouter', displayName: 'OpenRouter', mode: 'api' as const, modelConfigurable: true,
      defaultModel: '', knownModels: [], modelValidationPattern: OPENROUTER_MODEL_PATTERN,
      modelValidationHint: 'a concrete model ID (publisher/model)',
    },
    {
      name: 'gemini', displayName: 'Gemini', mode: 'api' as const, modelConfigurable: true,
      defaultModel: 'gemini-flash-latest',
      knownModels: [
        { id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', tier: 'flagship' as const },
        { id: 'gemini-flash-latest', displayName: 'Gemini Flash (latest)', tier: 'standard' as const },
        { id: 'gemini-flash-lite-latest', displayName: 'Gemini Flash-Lite (latest)', tier: 'economy' as const },
        { id: 'gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', tier: 'standard' as const },
        { id: 'gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash-Lite', tier: 'economy' as const },
        { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', tier: 'standard' as const },
        { id: 'gemini-2.5-flash-lite', displayName: 'Gemini 2.5 Flash-Lite', tier: 'economy' as const },
        { id: 'gemini-2.0-flash', displayName: 'Gemini 2.0 Flash', tier: 'standard' as const },
      ],
      modelValidationPattern: /./,
      modelValidationHint: 'any valid Google model name (e.g. gemini-flash-latest, gemini-3.8-flash)',
    },
    {
      name: 'openai', displayName: 'OpenAI', mode: 'api' as const, modelConfigurable: true,
      defaultModel: 'gpt-5.4',
      knownModels: [
        { id: 'gpt-5.4', displayName: 'GPT-5.4', tier: 'flagship' as const },
        { id: 'gpt-5.4-pro', displayName: 'GPT-5.4 Pro', tier: 'flagship' as const },
        { id: 'gpt-5-mini', displayName: 'GPT-5 Mini', tier: 'fast' as const },
        { id: 'gpt-5-nano', displayName: 'GPT-5 Nano', tier: 'economy' as const },
        { id: 'gpt-5', displayName: 'GPT-5', tier: 'standard' as const },
        { id: 'gpt-4.1', displayName: 'GPT-4.1', tier: 'standard' as const },
      ],
      modelValidationPattern: /./,
      modelValidationHint: 'any valid OpenAI model name (e.g. gpt-5.4, o3, chatgpt-4o-latest)',
    },
    {
      name: 'claude', displayName: 'Claude', mode: 'api' as const, modelConfigurable: true,
      defaultModel: 'claude-sonnet-4-6',
      knownModels: [
        { id: 'claude-opus-4-6', displayName: 'Claude Opus 4.6', tier: 'flagship' as const },
        { id: 'claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6', tier: 'standard' as const },
        { id: 'claude-haiku-4-5', displayName: 'Claude Haiku 4.5', tier: 'fast' as const },
      ],
      modelValidationPattern: /^claude-/,
      modelValidationHint: 'model name must start with "claude-" (e.g. claude-sonnet-4-6)',
    },
    {
      name: 'perplexity', displayName: 'Perplexity', mode: 'api' as const, modelConfigurable: true,
      defaultModel: 'fast',
      knownModels: [
        { id: 'fast', displayName: 'Fast preset', tier: 'standard' as const },
        { id: 'low', displayName: 'Low preset (pro search)', tier: 'flagship' as const },
        { id: 'medium', displayName: 'Medium preset (deep research)', tier: 'flagship' as const },
        { id: 'perplexity/sonar', displayName: 'Sonar model + web search', tier: 'fast' as const },
      ],
      modelValidationPattern: /^(?:fast|low|medium|high|xhigh|fast-search|pro-search|deep-research|advanced-deep-research|sonar(?:-pro|-reasoning|-reasoning-pro|-deep-research)?|[a-z0-9][a-z0-9-]*\/[A-Za-z0-9][\w.:-]*)$/,
      modelValidationHint: 'expected an Agent API preset (fast, low, medium, high, xhigh) or a provider/model slug (e.g. perplexity/sonar)',
    },
    {
      name: 'muse', displayName: 'Muse', mode: 'api' as const, modelConfigurable: true,
      defaultModel: 'muse-spark-1.3',
      knownModels: [
        { id: 'muse-spark-1.3', displayName: 'Muse Spark 1.3', tier: 'standard' as const },
        { id: 'muse-spark-1.2', displayName: 'Muse Spark 1.2', tier: 'standard' as const },
        { id: 'muse-spark-1.1', displayName: 'Muse Spark 1.1', tier: 'standard' as const },
      ],
      modelValidationPattern: /^muse-spark-[a-z0-9]+(?:[.-][a-z0-9]+)*$/,
      modelValidationHint: 'a Muse Spark text model (e.g. muse-spark-1.3)',
    },
    {
      name: 'local', displayName: 'Local', mode: 'api' as const, modelConfigurable: true,
      defaultModel: 'llama3',
      knownModels: [
        { id: 'llama3', displayName: 'Llama 3', tier: 'standard' as const },
      ],
      modelValidationPattern: /./,
      modelValidationHint: 'any model name accepted',
    },
    {
      // Browser adapter — the model is detected from the ChatGPT web UI, so it
      // is visible in the catalog but not project-overridable (mode !== 'api').
      name: 'cdp:chatgpt', displayName: 'ChatGPT (Browser)', mode: 'browser' as const, modelConfigurable: false,
      defaultModel: 'chatgpt-web',
      knownModels: [
        { id: 'chatgpt-web', displayName: 'ChatGPT (Web UI)', tier: 'standard' as const },
      ],
      modelValidationPattern: /./,
      modelValidationHint: 'model is detected from the ChatGPT web UI',
    },
  ]

  // The model each configured provider will actually answer with: its
  // explicit env override if set, else the hand-mirrored catalog's own
  // default (KEEP IN SYNC comment above). A plan-pinned run freezes this at
  // queue time via `getEffectiveProviderModels`, so an inherited default that
  // is empty here silently drops the model half of that run's execution
  // identity on Cloud while local `canonry serve` still records it.
  const effectiveProviderModels = (): Record<string, string> => {
    const models: Record<string, string> = {}
    for (const provider of providerSummary) {
      if (!provider.configured) continue
      const defaultModel = providerAdapters.find(adapter => adapter.name === provider.name)?.defaultModel
      const model = provider.model ?? defaultModel
      if (model) models[provider.name] = model
    }
    return models
  }

  app.register(apiRoutes, {
    db,
    skipAuth: false,
    routePrefix: env.basePath === '/' ? '/api/v1' : `${env.basePath.replace(/\/$/, '')}/api/v1`,
    openApiInfo: {
      title: 'Canonry API',
      version: '0.1.0',
    },
    providerSummary,
    providerAdapters,
    getRunnableProviderNames: () =>
      providerSummary.filter(provider => provider.configured).map(provider => provider.name),
    getEffectiveProviderModels: effectiveProviderModels,
    operatorApiKeyIds,
    listOperationalLogs: query => operationalLogs.list(query),
    googleStateSecret: env.googleStateSecret,
    trustProxyConfigured: trustProxy !== false,
    researchAllowViewers: env.research.allowViewers,
    researchViewerDailyRunLimit: env.research.viewerDailyRunLimit,
    // A project alias change rescores stored answers in full, as local serve
    // does: `answer_mentioned` and the competitor columns, which also covers a
    // competitor alias the new project alias took over (that write fires only
    // this hook). Inline for the same Cloud Run reason as the hook below.
    onAliasesChanged: (projectId, projectName) => {
      try {
        const result = backfillProjectAnswerMentions(db, projectId)
        app.log.info({ projectId, projectName, ...result }, 'aliases changed: recomputed mention fields on historical snapshots')
      } catch (err) {
        app.log.error({ err, projectId, projectName }, 'alias-triggered backfill failed')
      }
    },
    // A competitor alias write refreshes the stored per-snapshot competitor
    // columns (`competitor_overlap`, `recommended_competitors`) from stored
    // answers, as local serve does; `answer_mentioned` is left alone. It runs
    // inside the request, not after the response, because Cloud Run may
    // throttle an instance once the response is sent. The write has already
    // committed, so a failed refresh is logged and never fails the request.
    onCompetitorAliasesChanged: (projectId, projectName) => {
      try {
        const result = backfillProjectAnswerMentions(db, projectId, { competitorFieldsOnly: true })
        app.log.info(
          { projectId, projectName, ...result },
          'competitor aliases changed: recomputed competitor fields on historical snapshots',
        )
      } catch (err) {
        app.log.error({ err, projectId, projectName }, 'competitor-alias-triggered backfill failed')
      }
    },
  })

  // NO MCP TRANSPORT AND NO OAUTH HERE, deliberately.
  //
  // The MCP server lives in the engine package (@canonry/canonry) and this app
  // depends only on api-routes/config/contracts/db. Wiring it would mean taking
  // a dependency on the whole engine — providers, browser automation, the run
  // coordinator — inside a deployable that exists precisely to stay light.
  //
  // Nothing is lost: `canonry serve` is what runs on every self-hosted install
  // and every fleet tenant, and it registers the transport and the
  // authorization server. This app is the stateless REST surface, and an OAuth
  // server with no MCP resource behind it would authorize access to nothing.
  //
  // If that changes, both must move together: the metadata documents advertise
  // absolute URLs, so a host that publishes them without serving the resource
  // sends clients somewhere that 404s.
  registerTelemetryCollectorRoutes(app)
  registerHealthRoutes(app, env)

  const stopLogCapture = addLogListener(entry => operationalLogs.append(entry))
  app.addHook('onClose', async () => {
    stopLogCapture()
    db.$client.close()
  })

  // Fastify instances are thenable. Keep readiness under the caller's
  // control so startup errors reach the listen handler.
  return { app }
}
