import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { parse, stringify } from 'yaml'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  auditLog, measurementPlans, measurementPlanVersions,
  projects, providerBatches, querySnapshots, runs, seoJobs, type DatabaseClient,
} from '@canonry/canonry-db'
import {
  CitationStates, ProviderBatchStatuses, ProviderConnectionsUnavailableReasons, RunKinds, RunStatuses,
  type ProviderConnectionSettingsDto, type SeoContext, type SeoSettingsDto, type SettingsDto,
} from '@canonry/canonry-contracts'
import { createServer } from '../src/server.js'
import { loadConfig, type CanonryConfig } from '../src/config.js'
import { seedSeoEvidence, seoProfileFixture } from '../../api-routes/test/seo-fixture.js'
import { seedPlannedProject } from './provider-batch-harness.js'

let directory: string
let configPath: string
let config: CanonryConfig
let db: DatabaseClient
let app: Awaited<ReturnType<typeof createServer>> | undefined

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-provider-settings-'))
  configPath = path.join(directory, 'config.yaml')
  vi.stubEnv('CANONRY_CONFIG_DIR', directory)
  vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')
  vi.stubEnv('CANONRY_DISABLE_UPDATE_CHECK', '1')
  for (const name of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENROUTER_API_KEY', 'CANONRY_BASE_PATH', 'CANONRY_PORT']) vi.stubEnv(name, undefined)
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected provider request')))
  config = {
    apiUrl: 'http://localhost:4100', apiKey: 'cnry_provider_settings_fixture',
    database: path.join(directory, 'data.db'), agent: { mode: 'disabled' },
    providers: { local: {
      apiKey: 'private-local-key', baseUrl: 'http://localhost:11434/v1', model: 'local-custom',
      quota: { maxConcurrency: 3, maxRequestsPerDay: 50 },
    } },
  }
  db = createTestDatabase(config.database)
})

afterEach(async () => {
  await app?.close()
  app = undefined
  db.$client.close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  fs.rmSync(directory, { recursive: true, force: true })
})

async function start() {
  fs.writeFileSync(configPath, stringify(config))
  config = loadConfig(configPath)
  app = await createServer({ config, configPath, db, logger: false })
}

function request(method: 'GET' | 'PUT' | 'DELETE', name: string, payload?: unknown) {
  return app!.inject({ method, url: `/api/v1/settings/providers/${name}`, headers: { authorization: `Bearer ${config.apiKey}` }, ...(payload === undefined ? {} : { payload }) })
}

async function connection(name: string): Promise<ProviderConnectionSettingsDto> {
  const response = await request('GET', name)
  expect(response.statusCode).toBe(200)
  return response.json<ProviderConnectionSettingsDto>()
}

describe('provider settings lifecycle through the running host', () => {
  it('prefills safe settings and actually removes model, optional key and quota overrides across restart', async () => {
    await start()
    const initial = await connection('local')
    expect(initial).toMatchObject({
      apiKeyConfigured: true, baseUrl: 'http://localhost:11434/v1', model: 'local-custom', effectiveModel: 'local-custom',
      quota: { defaults: { maxConcurrency: 2, maxRequestsPerMinute: 10, maxRequestsPerDay: 1000 }, overrides: { maxConcurrency: 3, maxRequestsPerDay: 50 }, effective: { maxConcurrency: 3, maxRequestsPerMinute: 10, maxRequestsPerDay: 50 } },
    })
    expect(JSON.stringify(initial)).not.toContain('private-local-key')
    const reset = await request('PUT', 'local', { expectedRevision: initial.revision, reset: { model: true, apiKey: true, quota: ['maxConcurrency'] } })
    expect(reset.statusCode).toBe(200)
    expect(loadConfig(configPath).providers?.local).toEqual({ baseUrl: 'http://localhost:11434/v1', quota: { maxRequestsPerDay: 50 } })
    expect(await connection('local')).toMatchObject({ configured: true, apiKeyConfigured: false, model: null, effectiveModel: 'llama3', quota: { overrides: { maxRequestsPerDay: 50 }, effective: { maxConcurrency: 2, maxRequestsPerMinute: 10, maxRequestsPerDay: 50 } } })
    await app!.close()
    config = loadConfig(configPath)
    app = await createServer({ config, configPath, db, logger: false })
    expect(await connection('local')).toMatchObject({ configured: true, apiKeyConfigured: false, model: null, effectiveModel: 'llama3' })
    expect((await request('PUT', 'local', { reset: { quota: ['maxRequestsPerDay'] } })).statusCode).toBe(200)
    expect(loadConfig(configPath).providers?.local).toEqual({ baseUrl: 'http://localhost:11434/v1' })
    expect(fetch).not.toHaveBeenCalled()
    expect(JSON.stringify(db.select().from(auditLog).all())).not.toContain('private-local-key')
  })

  it('disconnects without rewriting Simple or Advanced references, contexts, plans or stored observations', async () => {
    for (const schema of [1, 2] as const) {
      const { projectId } = seedPlannedProject({ db, count: 1, providers: ['local'], schema })
      db.insert(runs).values({ id: `run-${schema}`, projectId, kind: RunKinds['answer-visibility'], status: RunStatuses.completed, createdAt: '2026-11-05T00:00:00.000Z' }).run()
      db.insert(querySnapshots).values({ id: `answer-${schema}`, runId: `run-${schema}`, provider: 'local', queryText: 'A stored query', answerText: 'A stored answer', citationState: CitationStates.cited, answerMentioned: true, createdAt: '2026-11-05T00:00:00.000Z' }).run()
    }
    await start()
    const before = { projects: db.select().from(projects).all(), plans: db.select().from(measurementPlans).all(), revisions: db.select().from(measurementPlanVersions).all(), runs: db.select().from(runs).all(), answers: db.select().from(querySnapshots).all() }
    const current = await connection('local')
    expect(current.usage.projectCount).toBe(2)
    const response = await request('DELETE', 'local', { expectedImpactRevision: current.impactRevision })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ configured: false, apiKeyConfigured: false, usage: { projectCount: 2 } })
    expect(loadConfig(configPath).providers?.local).toBeUndefined()
    expect({ projects: db.select().from(projects).all(), plans: db.select().from(measurementPlans).all(), revisions: db.select().from(measurementPlanVersions).all(), runs: db.select().from(runs).all(), answers: db.select().from(querySnapshots).all() }).toEqual(before)
    await app!.close()
    config = loadConfig(configPath)
    app = await createServer({ config, configPath, db, logger: false })
    expect(await connection('local')).toMatchObject({ configured: false })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('runs AI answers and SEO data on one saved account, wherever it was saved', async () => {
    const policy = { maxRunCostMicros: 1, accountDailyLimitMicros: 1, accountMonthlyLimitMicros: 1, projectMonthlyLimitMicros: 1 }
    config.seo = { enabled: true, fundingMode: 'self-hosted', policy, connections: {
      search: { provider: 'dataforseo', label: 'Search data', enabled: true, login: 'ops@example.test', password: 'private:seo-password' },
      rankings: { provider: 'cloro', label: 'Rankings', enabled: true, creditMicros: 800 },
    } }
    await start()
    // Lending spends outside the SEO limits, so it waits for the operator's word.
    expect(await connection('dataforseo')).toMatchObject({ configured: false, sharedAccount: null })
    await app!.close()
    config.seo.connections.search!.aiAnswers = true
    await start()
    const sources = async () => (await app!.inject({ url: '/api/v1/projects/shared/seo/context', headers: { authorization: `Bearer ${config.apiKey}` } })).json<SeoContext>().connections.map(item => item.id)
    db.insert(projects).values({ id: 'shared', name: 'shared', displayName: 'Shared', canonicalDomain: 'shared.example', country: 'US', language: 'en', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' }).run()

    // The SEO connection's account runs AI answers too, and nothing copies it.
    const borrowed = await connection('dataforseo')
    expect(borrowed).toMatchObject({ configured: true, apiKeyConfigured: false, sharedAccount: 'Search data', capabilities: { disconnect: false } })
    expect(JSON.stringify(borrowed)).not.toContain('private:seo-password')
    expect(await sources()).toEqual(['search'])
    // A key saved for AI answers completes the SEO connection that names none.
    expect((await request('PUT', 'cloro', { apiKey: 'private-cloro-key' })).statusCode).toBe(200)
    expect(await sources()).toEqual(['search', 'rankings'])
    expect(await connection('cloro')).toMatchObject({ apiKeyConfigured: true, sharedAccount: null, hostUses: ['SEO data'] })

    // A limit can change without a key; a key of its own then takes over, for AI answers only.
    expect((await request('PUT', 'dataforseo', { quota: { maxConcurrency: 1 } })).statusCode).toBe(200)
    expect(await connection('dataforseo')).toMatchObject({ configured: true, apiKeyConfigured: false, sharedAccount: 'Search data' })
    expect((await request('PUT', 'dataforseo', { apiKey: 'no-login' })).json()).toMatchObject({ error: { message: 'DataForSEO needs its API login and password as login:password' } })
    expect((await request('PUT', 'dataforseo', { apiKey: 'answers@example.test:private-own' })).statusCode).toBe(200)
    expect(await connection('dataforseo')).toMatchObject({ apiKeyConfigured: true, sharedAccount: null, hostUses: [] })
    expect(loadConfig(configPath).seo).toEqual(config.seo)
    expect(fetch).not.toHaveBeenCalled()

    // An SEO connection that names no account has nothing to lend, and runs on the key saved here.
    await app!.close()
    const { login, password, ...unfunded } = config.seo.connections.search as { provider: 'dataforseo'; label: string; enabled: boolean; login?: string; password?: string }
    config.seo.connections.search = unfunded
    await start()
    expect(await connection('dataforseo')).toMatchObject({ apiKeyConfigured: true, sharedAccount: null, hostUses: ['SEO data'] })
    await app!.close()
    delete config.providers!.dataforseo
    await start()
    expect(await connection('dataforseo')).toMatchObject({ configured: false, sharedAccount: null })
    config.seo.connections.search = { ...unfunded, login, password }

    // A hosted install pays for its customers' SEO data, so that account is never lent.
    await app!.close()
    delete config.providers!.dataforseo
    config.seo.fundingMode = 'hosted'
    await start()
    expect(await connection('dataforseo')).toMatchObject({ configured: false, sharedAccount: null })
  })

  it('adds, changes and removes SEO accounts and their limits without a restart, and returns no credential', async () => {
    await start()
    const seo = (method: 'GET' | 'PUT', payload?: unknown) => app!.inject({ method, url: '/api/v1/settings/seo', headers: { authorization: `Bearer ${config.apiKey}` }, ...(payload === undefined ? {} : { payload }) })
    const read = async () => (await seo('GET')).json<SeoSettingsDto>()
    const limits = { maxRunCostMicros: 5_000_000, accountDailyLimitMicros: 10_000_000, accountMonthlyLimitMicros: 50_000_000, projectMonthlyLimitMicros: 25_000_000 }
    const own = { provider: 'dataforseo', label: 'Search data', values: { login: 'ops@example.test', password: 'private-seo-password' } }
    const first = await read()
    expect(first).toMatchObject({ enabled: false, editable: true, limits: null, accounts: [] })

    // Nothing may spend before someone has set all four limits.
    for (const body of [{ accounts: { search: own } }, { accounts: { search: own }, limits: { maxRunCostMicros: 1 } }]) {
      expect((await seo('PUT', body)).json()).toMatchObject({ error: { message: 'Set all four spending limits before the first account.' } })
    }
    const added = await seo('PUT', { limits, accounts: { search: own }, expectedRevision: first.revision })
    expect(added.json()).toMatchObject({ enabled: true, limits, accounts: [{ id: 'search', source: 'own', aiAnswers: false, savedFields: ['login', 'password'], projectCount: 0 }] })
    expect((await seo('PUT', { enabled: false, expectedRevision: first.revision })).statusCode).toBe(409)
    expect(loadConfig(configPath).seo).toEqual({ enabled: true, fundingMode: 'self-hosted', policy: limits, connections: { search: { provider: 'dataforseo', label: 'Search data', enabled: true, login: 'ops@example.test', password: 'private-seo-password' } } })

    // Projects read from it at once. AI answers join only when the switch is on, and leave with it.
    db.insert(projects).values({ id: 'shared', name: 'shared', displayName: 'Shared', canonicalDomain: 'shared.example', country: 'US', language: 'en', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' }).run()
    const context = await app!.inject({ url: '/api/v1/projects/shared/seo/context', headers: { authorization: `Bearer ${config.apiKey}` } })
    expect(context.json<SeoContext>().connections.map(item => item.label)).toEqual(['Search data'])
    expect((await connection('dataforseo')).configured).toBe(false)
    expect((await seo('PUT', { accounts: { search: { aiAnswers: true } } })).statusCode).toBe(200)
    expect(await connection('dataforseo')).toMatchObject({ configured: true, sharedAccount: 'Search data' })
    // A project now checks through it, so ending that needs a second yes.
    db.update(projects).set({ providers: ['dataforseo:chatgpt'] }).run()
    expect(await read()).toMatchObject({ accounts: [{ aiAnswerProjectCount: 1, projectCount: 0 }] })
    for (const search of [null, { aiAnswers: false }, { enabled: false }]) {
      expect((await seo('PUT', { accounts: { search } })).json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', details: { reason: 'ai-answers-in-use', projectCount: 1 } } })
    }
    expect((await seo('PUT', { accounts: { search: { aiAnswers: false } }, endAiAnswers: true })).statusCode).toBe(200)
    expect((await connection('dataforseo')).configured).toBe(false)

    // A refused change saves nothing.
    const saved = fs.readFileSync(configPath, 'utf8')
    for (const [body, message] of [
      [{ accounts: { search: { provider: 'cloro' } } }, 'Add another account for a different provider'],
      [{ accounts: { search: { values: { apiKey: 'private-wrong-field' } } } }, 'has no field "apiKey"'],
      [{ accounts: { search: { values: { password: null } } } }, 'Set both login and password, or neither'],
      [{ accounts: { ranks: { provider: 'cloro', values: { apiKey: 'private-cloro-key' } } }, limits: { maxRunCostMicros: 1 } }, 'creditMicros'],
      [{ accounts: { unknown: null } }, 'not found'],
      [{ accounts: { 'two words': own } }, 'Use letters, digits'],
    ] as const) {
      const response = await seo('PUT', body)
      expect(response.json<{ error: { message: string } }>().error.message).toContain(message)
      expect(response.body).not.toContain('private-')
    }
    expect(fs.readFileSync(configPath, 'utf8')).toBe(saved)

    // Accepted work keeps its account: no new login, removal or switch-off until it ends. A name can change.
    seedSeoEvidence(db, { id: 'refresh', projectId: 'shared', profileId: 'us', profile: { ...seoProfileFixture, connectionId: 'search' }, createdAt: '2026-12-01T00:00:00.000Z', finishedAt: '2026-12-01T00:00:00.000Z', status: 'completed', tasks: [] })
    db.update(seoJobs).set({ status: 'running' }).run()
    for (const body of [{ accounts: { search: null } }, { accounts: { search: { values: { password: 'private-next' } } } }, { accounts: { search: { enabled: false } } }, { enabled: false }]) {
      expect((await seo('PUT', body)).json()).toMatchObject({ error: { code: 'OPERATION_IN_PROGRESS', details: { reason: 'seo-update-active' } } })
    }
    expect((await seo('PUT', { accounts: { search: { label: 'Main account' } } })).json()).toMatchObject({ accounts: [{ label: 'Main account' }] })
    db.update(seoJobs).set({ status: 'completed' }).run()
    expect((await seo('PUT', { accounts: { search: null } })).json()).toMatchObject({ limits, accounts: [] })

    // An account can also run on the key saved for AI answers, which then waits for its updates too.
    expect((await request('PUT', 'cloro', { apiKey: 'private-cloro-key' })).statusCode).toBe(200)
    expect((await seo('PUT', { accounts: { search: { provider: 'cloro', values: { creditMicros: 800 } } } })).json()).toMatchObject({ accounts: [{ source: 'ai-answers', prices: { creditMicros: 800 } }] })
    db.update(seoJobs).set({ status: 'queued' }).run()
    expect((await request('PUT', 'cloro', { apiKey: 'private-rotated-key' })).statusCode).toBe(409)
    // One update is never counted at two prices.
    expect((await seo('PUT', { accounts: { search: { values: { creditMicros: 900 } } } })).statusCode).toBe(409)
    expect((await request('PUT', 'cloro', { quota: { maxConcurrency: 1 } })).statusCode).toBe(200)

    expect(JSON.stringify([await read(), db.select().from(auditLog).all()])).not.toMatch(/private-|ops@example/)
    expect(fetch).not.toHaveBeenCalled()

  })

  it('lets only the accounts a host listed read and change a hosted install\'s SEO accounts', async () => {
    const policy = { maxRunCostMicros: 5_000_000, accountDailyLimitMicros: 10_000_000, accountMonthlyLimitMicros: 50_000_000, projectMonthlyLimitMicros: 25_000_000 }
    config.seo = { enabled: true, fundingMode: 'hosted', policy, connections: { search: { provider: 'cloro', label: 'House account', enabled: true, apiKey: 'private-cloro-key', creditMicros: 800, aiAnswers: true } } }
    await start()
    const root = { authorization: `Bearer ${config.apiKey}` }
    const password = 'a-long-enough-password'
    const account = async (name: string, role = 'admin') => (await app!.inject({ method: 'POST', url: '/api/v1/users', headers: root, payload: { name, password, role } })).json<{ id: string }>().id
    const signIn = async (name: string) => {
      const response = await app!.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { name, password } })
      return { cookie: String(response.headers['set-cookie']).split(';')[0]!, origin: 'http://localhost:4100', host: 'localhost:4100' }
    }
    const seo = (headers: Record<string, string>, payload?: unknown) => app!.inject({ method: payload ? 'PUT' : 'GET', url: '/api/v1/settings/seo', headers, ...(payload ? { payload } : {}) })
    const ours = await account('Ours')
    await account('Customer')
    const viewer = await account('Reader', 'viewer')
    config.seo.managers = [ours, viewer]
    fs.writeFileSync(configPath, stringify(config))
    const [us, customer, reader] = [await signIn('Ours'), await signIn('Customer'), await signIn('Reader')]

    // A customer who administers the install, and the install's own key, learn neither account nor amount.
    for (const headers of [customer, root]) {
      expect((await seo(headers)).json()).toEqual({
        enabled: true, editable: false, notEditableReason: 'This hosted install manages its own search data accounts.',
        aiAnswersAllowed: false, revision: expect.any(String), limits: null, accounts: [], providers: [],
      })
      expect((await seo(headers, { limits: { maxRunCostMicros: 9_000_000 } })).json()).toMatchObject({ error: { code: 'FORBIDDEN', message: 'This hosted install manages its own search data accounts.' } })
    }
    // Being listed never makes an administrator of a view-only account.
    expect((await seo(reader)).statusCode).toBe(403)

    expect((await seo(us)).json()).toMatchObject({ editable: true, aiAnswersAllowed: false, limits: policy, accounts: [{ label: 'House account', aiAnswers: false, prices: { creditMicros: 800 } }] })
    const saved = await seo(us, { limits: { maxRunCostMicros: 7_654_321 }, accounts: { search: { label: 'Renamed account' } } })
    expect(saved.json()).toMatchObject({ limits: { maxRunCostMicros: 7_654_321 }, accounts: [{ label: 'Renamed account' }] })
    expect(loadConfig(configPath).seo).toMatchObject({ fundingMode: 'hosted', managers: [ours, viewer], policy: { maxRunCostMicros: 7_654_321 } })
    expect((await seo(us, { accounts: { search: { aiAnswers: true } } })).statusCode).toBe(400)
    expect((await seo(us, { managers: [] })).statusCode).toBe(400)

    // The history names who changed it, and nothing a customer should not read.
    const history = await app!.inject({ url: '/api/v1/history?action=seo.settings.updated', headers: customer })
    expect(history.json()).toMatchObject([{ actor: `user:${ours}`, diff: { detailsWithheld: true } }])
    expect(history.body).not.toMatch(/7654321|Renamed account/)

    // Taking the name of a deleted manager gives nothing, because the list holds ids.
    expect((await app!.inject({ method: 'DELETE', url: '/api/v1/users/Ours', headers: root })).statusCode).toBe(200)
    await account('Ours')
    expect((await seo(await signIn('Ours'))).json()).toMatchObject({ editable: false, accounts: [] })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('lets a host-approved operator key manage a hosted install\'s SEO accounts', async () => {
    const limits = { maxRunCostMicros: 1, accountDailyLimitMicros: 1, accountMonthlyLimitMicros: 1, projectMonthlyLimitMicros: 1 }
    config.seo = { enabled: true, fundingMode: 'hosted', policy: limits, connections: {} }
    await start()
    const headers = { authorization: `Bearer ${config.apiKey}` }
    const own = (await app!.inject({ url: '/api/v1/keys/self', headers })).json<{ id: string }>().id
    await app!.close()
    vi.stubEnv('CANONRY_OPERATOR_KEY_IDS', own)
    onTestFinished(() => { vi.unstubAllEnvs() })
    await start()
    expect((await app!.inject({ url: '/api/v1/settings/seo', headers })).json()).toMatchObject({ editable: true, limits })
    expect((await app!.inject({ method: 'PUT', url: '/api/v1/settings/seo', headers, payload: { limits: { maxRunCostMicros: 2 } } })).json()).toMatchObject({ limits: { maxRunCostMicros: 2 } })
  })

  it('removes legacy Gemini credentials so a restart cannot reconnect the provider', async () => {
    config.providers = {}
    config.geminiApiKey = 'private-legacy-gemini-key'
    config.geminiModel = 'gemini-2.5-flash'
    await start()
    expect((await connection('gemini')).configured).toBe(true)
    expect((await request('DELETE', 'gemini', {})).statusCode).toBe(200)
    const saved = loadConfig(configPath)
    expect(saved.providers?.gemini).toBeUndefined()
    expect(saved.geminiApiKey).toBeUndefined()
    expect(saved.geminiModel).toBeUndefined()
    expect((await connection('gemini')).configured).toBe(false)
  })

  it('restores a direct provider endpoint default without removing its key or accepting a Local endpoint reset', async () => {
    config.providers!.openai = { apiKey: 'private-openai-key', baseUrl: 'https://proxy.example/v1', model: 'gpt-4.1' }
    await start()
    expect((await request('PUT', 'openai', { reset: { baseUrl: true } })).statusCode).toBe(200)
    expect(loadConfig(configPath).providers?.openai).toEqual({ apiKey: 'private-openai-key', model: 'gpt-4.1' })
    expect(await connection('openai')).toMatchObject({ configured: true, apiKeyConfigured: true, baseUrl: null })
    expect((await request('PUT', 'local', { reset: { baseUrl: true } })).statusCode).toBe(400)
    expect(loadConfig(configPath).providers?.local?.baseUrl).toBe('http://localhost:11434/v1')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects stale edits and preserves unrelated external config changes on a fresh edit', async () => {
    await start()
    const initial = await connection('local')
    fs.writeFileSync(configPath, stringify({ ...config, dashboard: { showResourceLinks: false }, providers: { ...config.providers, local: { ...config.providers!.local, apiKey: 'externally-rotated-key' }, openai: { apiKey: 'external-openai-key' } } }))
    const rejected = await request('PUT', 'local', { expectedRevision: initial.revision, model: 'next-model' })
    expect(rejected.statusCode).toBe(409)
    expect(config.providers?.local?.model).toBe('local-custom')
    const fresh = await connection('local')
    expect((await request('PUT', 'local', { expectedRevision: fresh.revision, reset: { model: true } })).statusCode).toBe(200)
    const saved = parse(fs.readFileSync(configPath, 'utf8')) as CanonryConfig
    expect(saved).toMatchObject({ dashboard: { showResourceLinks: false }, providers: { local: { apiKey: 'externally-rotated-key' }, openai: { apiKey: 'external-openai-key' } } })
    expect(saved.providers?.local?.model).toBeUndefined()
  })

  it('keeps runtime, file and audit history unchanged when persistence fails', async () => {
    await start()
    const before = await connection('local')
    const disk = fs.readFileSync(configPath, 'utf8')
    const audit = db.select().from(auditLog).all()
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('fixture write failure') })
    const response = await request('PUT', 'local', { model: 'next-model' })
    expect(response.statusCode).toBe(500)
    expect(await connection('local')).toEqual(before)
    expect(fs.readFileSync(configPath, 'utf8')).toBe(disk)
    expect(db.select().from(auditLog).all()).toEqual(audit)
    expect((await request('PUT', 'openai', { apiKey: 'fixture-openai-key' })).statusCode).toBe(200)
    expect((await connection('local')).effectiveModel).toBe('local-custom')
  })

  it('keeps settings readable with a typed reason while config.yaml cannot be read, then lists connections once repaired', async () => {
    await start()
    const settings = () => app!.inject({ method: 'GET', url: '/api/v1/settings', headers: { authorization: `Bearer ${config.apiKey}` } })
    const unreadable = {
      reason: ProviderConnectionsUnavailableReasons['config-unreadable'],
      message: 'Saved provider settings could not be read from config.yaml. Repair the file on the host, then reload provider connections.',
    }
    for (const contents of [
      // A hand edit that breaks the YAML on a credential-bearing line.
      `${stringify(config)}broken: { apiKey: private-local-key\n`,
      // Valid YAML the loader refuses, with the file's path in its message.
      stringify({ ...config, dashboard: { managedSweeps: 'sometimes' } }),
    ]) {
      fs.writeFileSync(configPath, contents)
      const response = await settings()
      expect(response.statusCode).toBe(200)
      expect(response.body).not.toContain('private-local-key')
      expect(response.body).not.toContain(directory)
      const body = response.json<SettingsDto>()
      expect(body.providerConnections).toBeUndefined()
      expect(body.providerConnectionsUnavailable).toEqual(unreadable)
      expect(body.providers.find(provider => provider.name === 'local')).toMatchObject({ configured: true, model: 'local-custom' })
      expect(body.providerCatalog.some(entry => entry.name === 'local')).toBe(true)
      expect(body.google).toEqual({ configured: false, builtInSources: ['gsc', 'ga4'] })
      expect(body.bing).toEqual({ configured: false, sharedKey: false, oauth: { configured: false, oneClick: 'ready', redirectUri: expect.any(String) } })
      // The editor's own read refuses with the same typed reason.
      const single = await request('GET', 'local')
      expect(single.statusCode).toBe(400)
      expect(single.json()).toEqual({ error: { code: 'VALIDATION_ERROR', message: unreadable.message, details: { reason: unreadable.reason } } })
    }
    fs.writeFileSync(configPath, stringify(config))
    const repaired = (await settings()).json<SettingsDto>()
    expect(repaired.providerConnectionsUnavailable).toBeUndefined()
    expect(repaired.providerConnections?.find(connection => connection.name === 'local')).toMatchObject({ configured: true, apiKeyConfigured: true, model: 'local-custom' })
  })

  it('tells the shared Bing key from a project that connected itself', async () => {
    const at = '2026-12-31T00:00:00.000Z'
    config.bing = { connections: [{ domain: 'example.test', apiKey: 'private-project-key', createdAt: at, updatedAt: at }] }
    await start()
    const headers = { authorization: `Bearer ${config.apiKey}` }
    const settings = () => app!.inject({ method: 'GET', url: '/api/v1/settings', headers })
    expect((await settings()).json<SettingsDto>().bing).toMatchObject({ configured: true, sharedKey: false })
    expect((await app!.inject({ method: 'PUT', url: '/api/v1/settings/bing', headers, payload: { apiKey: 'private-shared-key' } })).statusCode).toBe(200)
    const saved = await settings()
    expect(saved.json<SettingsDto>().bing).toMatchObject({ configured: true, sharedKey: true })
    expect(saved.body).not.toMatch(/private-(project|shared)-key/)
  })

  it('protects host-managed credentials and hides private endpoint and credential-file values', async () => {
    config.providers = {
      gemini: { vertexProject: 'host-project', vertexRegion: 'us-central1', vertexCredentials: '/private/service-account.json' },
      local: { baseUrl: 'https://user:private-password@local.example/v1?token=private-token' },
      openai: { apiKey: 'saved-openai-key' },
    }
    vi.stubEnv('OPENAI_API_KEY', 'environment-openai-key')
    await start()
    const vertex = await connection('gemini')
    expect(vertex).toMatchObject({ configured: true, capabilities: { apiKey: false, model: true, quota: true, disconnect: false }, hostManaged: { vertex: { project: 'host-project', region: 'us-central1', credentialsConfigured: true } } })
    expect(JSON.stringify(vertex)).not.toContain('/private/service-account.json')
    expect((await request('PUT', 'gemini', { apiKey: 'replacement-key' })).statusCode).toBe(403)
    expect((await request('DELETE', 'gemini', {})).statusCode).toBe(501)
    expect(await connection('openai')).toMatchObject({ capabilities: { apiKey: true, disconnect: false }, blockers: expect.arrayContaining([expect.objectContaining({ code: 'environment-credential' })]) })
    const local = await connection('local')
    expect(local.baseUrl).toBeNull()
    expect(JSON.stringify(local)).not.toContain('private-password')
    expect(JSON.stringify(local)).not.toContain('private-token')
    expect((await request('PUT', 'local', { model: 'next-model' })).statusCode).toBe(200)
    const audit = JSON.stringify(db.select().from(auditLog).all())
    expect(audit).not.toContain('private-password')
    expect(audit).not.toContain('private-token')
    expect(audit).toContain('https://local.example/v1')
    fs.chmodSync(configPath, 0o400)
    expect(await connection('local')).toMatchObject({ capabilities: { apiKey: false, model: false, quota: false, disconnect: false } })
    expect((await request('PUT', 'local', { model: 'next-model' })).statusCode).toBe(403)
  })

  it('blocks credential, model and disconnect changes for pending batches while allowing quota reset', async () => {
    config.providers = { claude: { apiKey: 'private-batch-key', model: 'claude-sonnet-4-6', quota: { maxConcurrency: 4 }, batch: { enabled: true } } }
    const { projectId } = seedPlannedProject({ db, count: 1, providers: ['claude'] })
    const now = new Date().toISOString()
    db.insert(runs).values({ id: 'pending-run', projectId, kind: RunKinds['answer-visibility'], status: RunStatuses.running, createdAt: now }).run()
    db.insert(providerBatches).values({ id: 'pending-batch', projectId, runId: 'pending-run', provider: 'claude', model: 'claude-sonnet-4-6', providerBatchId: 'upstream-batch', status: ProviderBatchStatuses.submitted, requestCount: 1, quotaScope: 'claude', quotaPeriod: now.slice(0, 10), quotaReserved: 1, deadlineAt: new Date(Date.now() + 86_400_000).toISOString(), createdAt: now, updatedAt: now }).run()
    await start()
    const disk = fs.readFileSync(configPath, 'utf8')
    const audit = db.select().from(auditLog).all()
    expect(await connection('claude')).toMatchObject({ blockers: expect.arrayContaining([expect.objectContaining({ code: 'outstanding-batches', batchIds: ['pending-batch'], runIds: ['pending-run'] })]) })
    for (const payload of [{ apiKey: 'replacement-key' }, { model: 'claude-opus-4-6' }, { reset: { model: true } }]) {
      expect((await request('PUT', 'claude', payload)).statusCode).toBe(409)
    }
    expect((await request('DELETE', 'claude', {})).statusCode).toBe(409)
    expect(fs.readFileSync(configPath, 'utf8')).toBe(disk)
    expect(db.select().from(auditLog).all()).toEqual(audit)
    const reset = await request('PUT', 'claude', { reset: { quota: ['maxConcurrency'] } })
    expect(reset.statusCode).toBe(200)
    expect(loadConfig(configPath).providers?.claude?.quota).toBeUndefined()
    expect(await connection('claude')).toMatchObject({ quota: { overrides: {}, effective: { maxConcurrency: 2 } } })
    expect(fetch).not.toHaveBeenCalled()
  })
})
