import { test, expect, onTestFinished, beforeEach, afterEach, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { getPlatformEnv } from '@canonry/canonry-config'
import { isSweepProvider, PROVIDER_NAMES, URL_PATH_NORMALIZATION_VERSION } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../../packages/db/test/fixture.js'
import { createClient, dataRepairCompletions, landingPathRepairNames, migrate, MIGRATION_VERSIONS, apiKeys, queries, runs } from '@canonry/canonry-db'

import { buildApp } from '../src/app.js'
import { loadApiEnv } from '../src/plugins/env.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.join(__dirname, '..', '..', '..')

const ORIGINAL_CANONRY_TRUST_PROXY = process.env.CANONRY_TRUST_PROXY

beforeEach(() => {
  // Every test below exercises `buildApp` over `.inject()`, which never
  // touches a real socket — declare this deployment has nothing in front of
  // it so those tests stay about what they say they're about. The one test
  // that IS about this requirement removes it again itself.
  process.env.CANONRY_TRUST_PROXY = 'false'
})

afterEach(() => {
  vi.unstubAllEnvs()
  if (ORIGINAL_CANONRY_TRUST_PROXY === undefined) delete process.env.CANONRY_TRUST_PROXY
  else process.env.CANONRY_TRUST_PROXY = ORIGINAL_CANONRY_TRUST_PROXY
})

/**
 * The provider names in `API_ADAPTERS` + `BROWSER_ADAPTERS`
 * (`packages/canonry/src/server.ts`) — the registry local `canonry serve`
 * validates writes against — read from source rather than imported.
 *
 * apps/api deliberately does not depend on `@canonry/canonry`: importing
 * `server.ts` pulls every provider SDK graph, which is the whole reason the
 * cloud catalog in `src/app.ts` is hand-mirrored in the first place. A
 * test-only workspace dependency would drag the same graphs into CI. So the
 * registry is parsed as text, the same technique as
 * `packages/api-routes/test/no-new-loose-routes.test.ts`.
 *
 * Every step asserts it matched, so a refactor that moves or reshapes the
 * registry fails this test loudly instead of silently pinning nothing.
 */
function registeredAdapterNames(): string[] {
  const server = fs.readFileSync(
    path.join(REPO_ROOT, 'packages', 'canonry', 'src', 'server.ts'),
    'utf8',
  )

  const identifiers: string[] = []
  for (const arrayName of ['API_ADAPTERS', 'BROWSER_ADAPTERS']) {
    const declaration = server.match(
      new RegExp(`const ${arrayName}: ProviderAdapter\\[\\] = \\[([^\\]]*)\\]`),
    )
    expect(
      declaration,
      `${arrayName} was not found in packages/canonry/src/server.ts — the adapter registry moved, update this pin`,
    ).not.toBeNull()
    identifiers.push(
      ...declaration![1]!.split(',').map(entry => entry.trim()).filter(Boolean)
        // Search answer services register as a spread from their own package.
        // They run on local serve only; the cloud catalog does not offer them yet.
        .filter(entry => entry !== '...answerServiceAdapters'),
    )
  }
  expect(identifiers.length).toBeGreaterThan(0)

  return identifiers.map(identifier => {
    // e.g. `import { openaiAdapter } from "@canonry/canonry-provider-openai";`
    // (the gemini import is a multi-name block, hence the `[^}]*` on both sides).
    const importSite = server.match(
      new RegExp(
        `import\\s*\\{[^}]*\\b${identifier}\\b[^}]*\\}\\s*from\\s*["']@canonry/canonry-provider-([\\w-]+)["']`,
      ),
    )
    expect(
      importSite,
      `could not resolve which provider package ${identifier} comes from`,
    ).not.toBeNull()
    const packageDir = `provider-${importSite![1]!}`
    const adapter = fs.readFileSync(
      path.join(REPO_ROOT, 'packages', packageDir, 'src', 'adapter.ts'),
      'utf8',
    )
    const name = adapter.match(/^ {0,4}name: '([^']+)',$/m)
    expect(name, `no adapter name literal in packages/${packageDir}/src/adapter.ts`).not.toBeNull()
    return name![1]!
  })
}

test('buildApp refuses to start when CANONRY_TRUST_PROXY is not set', async () => {
  // A cloud deployment always sits behind at least one load balancer, so
  // leaving this unset does not mean "no proxy" — it means every caller
  // resolves to the load balancer's own address and every per-caller
  // rate-limit / login budget collapses into one shared bucket. That must be
  // an explicit operator decision, not a silent default.
  delete process.env.CANONRY_TRUST_PROXY
  const env = getPlatformEnv({})
  await expect(buildApp(env)).rejects.toThrow(/CANONRY_TRUST_PROXY/)
})

test('cloud REST host exposes durable redacted runtime logs without weakening access control', async () => {
  vi.stubEnv('CANONRY_OPERATOR_KEY_IDS', 'runtime-key')
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-runtime-logs-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)
  const token = 'cnry_cloud_runtime_fixture'
  db.insert(apiKeys).values({
    id: 'runtime-key', name: 'runtime-fixture', keyHash: crypto.createHash('sha256').update(token).digest('hex'),
    keyPrefix: token.slice(0, 9), scopes: ['read', 'logs.read'], createdAt: new Date().toISOString(),
  }).run()
  db.$client.close()
  const env = getPlatformEnv({ DATABASE_URL: dbPath, API_PORT: '3000', GOOGLE_STATE_SECRET: 'test-only-google-state-secret-32b' })
  const { app } = await buildApp(env)
  onTestFinished(async () => { await app.close(); fs.rmSync(tmpDir, { recursive: true, force: true }) })
  await app.ready()
  app.log.error({ runId: 'cloud-runtime-fixture', password: 'never-expose-this' }, 'Cloud worker failed')
  const denied = await app.inject({ url: '/api/v1/operations/logs' })
  expect(denied.statusCode).toBe(401)
  const result = await app.inject({ url: '/api/v1/operations/logs?runId=cloud-runtime-fixture', headers: { authorization: `Bearer ${token}` } })
  expect(result.statusCode, result.body).toBe(200)
  expect(result.headers['x-request-id']).toMatch(/^[\da-f-]{36}$/)
  expect(result.json()).toMatchObject({ retention: 'durable', entries: [expect.objectContaining({ message: 'Cloud worker failed' })] })
  expect(result.body).not.toContain('never-expose-this')
})

test.each(['fresh', 'upgrade'] as const)('cloud boot prepares runtime storage on a %s database', async kind => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-runtime-migration-'))
  const dbPath = path.join(tmpDir, 'test.db')
  if (kind === 'upgrade') {
    const previous = createClient(dbPath)
    migrate(previous, MIGRATION_VERSIONS.filter(migration => migration.version < 155))
    previous.$client.close()
  }
  const env = getPlatformEnv({ DATABASE_URL: dbPath, API_PORT: '3000', GOOGLE_STATE_SECRET: 'test-only-google-state-secret-32b' })
  const { app } = await buildApp(env)
  onTestFinished(async () => { await app.close(); fs.rmSync(tmpDir, { recursive: true, force: true }) })
  const verified = createClient(dbPath)
  try {
    // Repairs must finish before Fastify starts its plugin timeout.
    const versions = new Map(verified.select().from(dataRepairCompletions).all().map(row => [row.name, row.version]))
    for (const table of landingPathRepairNames) expect(versions.get(table)).toBe(URL_PATH_NORMALIZATION_VERSION)
    await app.ready()
    expect(verified.$client.prepare("SELECT name FROM sqlite_master WHERE name = 'runtime_logs'").get()).toEqual({ name: 'runtime_logs' })
    expect(verified.$client.prepare('PRAGMA table_info(audit_log)').all()).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'credential_id' })]))
  } finally { verified.$client.close() }
})

test('buildApp registers health and API routes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-test-'))
  const dbPath = path.join(tmpDir, 'test.db')

  onTestFinished(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  // Pre-create and migrate the database
  createTestDatabase(dbPath).$client.close()

  const env = getPlatformEnv({
    DATABASE_URL: dbPath,
    API_PORT: '3000',
    GOOGLE_STATE_SECRET: 'test-only-google-state-secret-32b',
  })
  const { app } = await buildApp(env)

  onTestFinished(async () => {
    await app.close()
  })

  const healthResponse = await app.inject({
    method: 'GET',
    url: '/health',
  })
  expect(healthResponse.statusCode).toBe(200)
  expect(healthResponse.json()).toMatchObject({
    service: 'canonry',
    status: 'ok',
    version: '0.1.0',
    port: 3000,
    basePath: '/',
    databaseUrlConfigured: true,
    mcp: { status: 'not-supported' },
  })
  expect(healthResponse.json().lastHeartbeatAt).toBeDefined()

  // API routes are registered — projects endpoint is available
  const projectsResponse = await app.inject({
    method: 'GET',
    url: '/api/v1/projects',
  })
  // Auth or success — either way, the route exists (not 404)
  expect(
    [200, 401].includes(projectsResponse.statusCode),
  ).toBeTruthy()

  const openApiResponse = await app.inject({
    method: 'GET',
    url: '/api/v1/openapi.json',
  })
  expect(openApiResponse.statusCode).toBe(200)
  expect(openApiResponse.json().info.version).toBe('0.1.0')
})

test('PROVIDER_NAMES enumerates exactly the registered execution adapters', () => {
  // The missing hop. `cloud accepts every registered provider name` (below)
  // pins the cloud catalog against `PROVIDER_NAMES`; without this test
  // `PROVIDER_NAMES` itself was pinned against nothing, so adding an adapter
  // to `API_ADAPTERS` / `BROWSER_ADAPTERS` and forgetting the contract would
  // leave the whole chain green while Cloud rejected the new provider. The two
  // tests together are what makes "the cloud list names every registered
  // adapter" an enforced invariant rather than a comment.
  expect([...registeredAdapterNames()].sort()).toEqual([...PROVIDER_NAMES].sort())
})

test('cloud accepts every registered provider name', async () => {
  // The cloud provider catalog is hand-mirrored (apps/api must not pull the
  // provider SDK graphs), and `apiRoutes` turns its NAMES into the allowlist
  // enforced on project / query / run / apply / schedule writes. A name missing
  // here silently makes that provider unwritable on Cloud while local `canonry
  // serve` — which validates against all registered adapters — still accepts
  // it. Pin the catalog against `PROVIDER_NAMES` so a future hand-edit cannot
  // reintroduce the drift; the test above pins `PROVIDER_NAMES` against the
  // adapter registry, which is what closes the chain back to `canonry serve`.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-providers-test-'))
  const dbPath = path.join(tmpDir, 'test.db')

  onTestFinished(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  const db = createTestDatabase(dbPath)

  const rawKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name: 'test',
    keyHash: crypto.createHash('sha256').update(rawKey).digest('hex'),
    keyPrefix: rawKey.slice(0, 9),
    scopes: ['*'],
    createdAt: new Date().toISOString(),
  }).run()

  const { app } = await buildApp(getPlatformEnv({
    DATABASE_URL: dbPath,
    API_PORT: '3000',
    GOOGLE_STATE_SECRET: 'test-only-google-state-secret-32b',
  }))

  onTestFinished(async () => {
    await app.close()
  })

  const settings = await app.inject({
    method: 'GET',
    url: '/api/v1/settings',
    headers: { authorization: `Bearer ${rawKey}` },
  })
  expect(settings.statusCode).toBe(200)
  const catalogNames = settings.json().providerCatalog.map((entry: { name: string }) => entry.name)
  expect([...catalogNames].sort()).toEqual([...PROVIDER_NAMES].sort())
  expect(settings.json().providerCatalog).toContainEqual(expect.objectContaining({
    name: 'muse', displayName: 'Muse', defaultModel: 'muse-spark-1.3',
  }))

  // The allowlist is what actually 400s a write, so exercise it end to end.
  const sweepProviders = [...PROVIDER_NAMES.filter(name => isSweepProvider(name)), 'openrouter:google/gemini-3.1-flash-lite', 'openrouter:anthropic/claude-sonnet-4.6']
  const upsert = await app.inject({
    method: 'PUT',
    url: '/api/v1/projects/acme',
    headers: { authorization: `Bearer ${rawKey}` },
    payload: {
      displayName: 'Acme',
      canonicalDomain: 'acme.example',
      country: 'US',
      language: 'en',
      providers: sweepProviders,
    },
  })
  expect(upsert.statusCode).toBe(201)
  expect(upsert.json().providers).toEqual(sweepProviders)

  // The mirrored Perplexity pattern still accepts a retired Sonar id, and the
  // override is stored as the Agent API preset that answers for it.
  const projectBody = {
    displayName: 'Acme',
    canonicalDomain: 'acme.example',
    country: 'US',
    language: 'en',
    providers: sweepProviders,
  }
  const legacy = await app.inject({
    method: 'PUT',
    url: '/api/v1/projects/acme',
    headers: { authorization: `Bearer ${rawKey}` },
    payload: { ...projectBody, providerModels: { perplexity: 'sonar-pro' } },
  })
  expect(legacy.statusCode).toBe(200)
  expect(legacy.json().providerModels).toEqual({ perplexity: 'low' })
  const invalid = await app.inject({
    method: 'PUT',
    url: '/api/v1/projects/acme',
    headers: { authorization: `Bearer ${rawKey}` },
    payload: { ...projectBody, providerModels: { perplexity: 'gpt-4o' } },
  })
  expect(invalid.statusCode).toBe(400)
})

test('loadApiEnv delegates to shared platform config', () => {
  const env = loadApiEnv({
    DATABASE_URL: 'postgresql://aeo:aeo@localhost:5432/aeo_platform',
    API_PORT: '4100',
    WEB_PORT: '4173',
    CANONRY_BASE_PATH: '/canonry',
    BOOTSTRAP_SECRET: 'secret',
    GEMINI_API_KEY: 'gemini-key',
    GEMINI_MAX_CONCURRENCY: '4',
    GEMINI_MAX_REQUESTS_PER_MINUTE: '15',
    GEMINI_MAX_REQUESTS_PER_DAY: '500',
    MUSE_API_KEY: 'muse-key',
    MUSE_MAX_REQUESTS_PER_DAY: '250',
    OPENROUTER_API_KEY: 'router-key',
    OPENROUTER_MAX_REQUESTS_PER_DAY: '300',
  })

  expect(env.apiPort).toBe(4100)
  expect(env.basePath).toBe('/canonry')
  expect(env.bootstrapSecret).toBe('secret')
  expect(env.providers.gemini).toBeTruthy()
  expect(env.providers.gemini!.quota).toEqual({
    maxConcurrency: 4,
    maxRequestsPerMinute: 15,
    maxRequestsPerDay: 500,
  })
  expect(env.providers.muse).toMatchObject({
    apiKey: 'muse-key', quota: { maxRequestsPerDay: 250 },
  })
  expect(env.providers.openrouter).toMatchObject({ apiKey: 'router-key', quota: { maxRequestsPerDay: 300 } })
})

test('a plan-pinned run queued on Cloud freezes the inherited provider model into its execution identity', async () => {
  // No GEMINI_MODEL is set here — gemini is configured only via its API key,
  // so the model that will actually answer is the adapter's own inherited
  // default. That inherited value is exactly what `getEffectiveProviderModels`
  // exists to surface at queue time; if the callback is never wired up, the
  // model half of the run's execution identity comes back empty on Cloud
  // even though the provider roster half is populated.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-identity-test-'))
  const dbPath = path.join(tmpDir, 'test.db')

  onTestFinished(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  const db = createTestDatabase(dbPath)

  const rawKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name: 'test',
    keyHash: crypto.createHash('sha256').update(rawKey).digest('hex'),
    keyPrefix: rawKey.slice(0, 9),
    scopes: ['*'],
    createdAt: new Date().toISOString(),
  }).run()

  const { app } = await buildApp(getPlatformEnv({
    DATABASE_URL: dbPath,
    API_PORT: '3000',
    GOOGLE_STATE_SECRET: 'test-only-google-state-secret-32b',
    GEMINI_API_KEY: 'gemini-test-key',
  }))

  onTestFinished(async () => {
    await app.close()
  })

  const auth = { authorization: `Bearer ${rawKey}` }

  const upsert = await app.inject({
    method: 'PUT',
    url: '/api/v1/projects/cloud-identity',
    headers: auth,
    payload: {
      displayName: 'Location 001',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      providers: ['gemini'],
    },
  })
  expect(upsert.statusCode).toBe(201)

  const trackedQuery = await app.inject({
    method: 'POST',
    url: '/api/v1/projects/cloud-identity/queries',
    headers: auth,
    payload: { queries: ['widget pricing'] },
  })
  expect(trackedQuery.statusCode).toBe(200)
  const queryId = db.select({ id: queries.id }).from(queries).all()[0]!.id

  const published = await app.inject({
    method: 'PUT',
    url: '/api/v1/projects/cloud-identity/measurement-plan',
    headers: auth,
    payload: {
      expectedActiveRevision: null,
      plan: {
        schemaVersion: 1,
        targets: [{
          stableKey: 'main',
          label: 'Main',
          urls: [{ kind: 'prefix', host: 'example.com', pathPrefix: '/', pathCase: 'insensitive' }],
          aliases: ['Main Branch'],
        }],
        groups: [{ stableKey: 'all', label: 'All', targetKeys: ['main'] }],
        targetQuerySelections: [{ targetKey: 'main', queryIds: [queryId] }],
      },
    },
  })
  expect(published.statusCode).toBe(201)

  const triggered = await app.inject({
    method: 'POST',
    url: '/api/v1/projects/cloud-identity/runs',
    headers: auth,
  })
  expect(triggered.statusCode).toBe(201)
  const runId = (triggered.json() as { id: string }).id

  const run = db.select().from(runs).all().find(row => row.id === runId)!
  expect(run.measurementExecutionIdentity).not.toBeNull()
  expect(run.measurementExecutionIdentity!.providers).toEqual(['gemini'])
  // The inherited default, not an empty object — this is the assertion that
  // fails when apps/api omits `getEffectiveProviderModels`.
  expect(run.measurementExecutionIdentity!.models).toEqual({ gemini: 'gemini-flash-latest' })
})
