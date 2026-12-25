import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { expect, test } from 'vitest'
import { ADS_ACTIVATE_SCOPE, ADS_APPROVE_SCOPE, ADS_WRITE_SCOPE } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, apiKeys, notifications, projects, queries, runs, measurementPlanDrafts } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import type { ApiRoutesOptions } from '../src/index.js'

function buildApp(opts: Partial<Omit<ApiRoutesOptions, 'db'>> = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-security-test-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)

  const app = Fastify()
  // Google routes register only when a state secret is configured; the
  // public-route exception test below covers /google/callback, so seed a
  // dummy secret to keep that surface mounted under test.
  app.register(apiRoutes, { db, skipAuth: false, googleStateSecret: 'test-only-google-state-secret-32b', ...opts })

  return { app, db, tmpDir }
}

function insertApiKey(db: ReturnType<typeof createClient>, rawKey = `cnry_${crypto.randomBytes(16).toString('hex')}`) {
  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name: 'test',
    keyHash: crypto.createHash('sha256').update(rawKey).digest('hex'),
    keyPrefix: rawKey.slice(0, 9),
    scopes: ['*'],
    createdAt: new Date().toISOString(),
  }).run()

  return rawKey
}

test.each(['/api/v1', '/projects/team/api/v1'])('auth distinguishes registered routes under %s', async (prefix) => {
  const { app, tmpDir } = buildApp({
    routePrefix: prefix,
    getGoogleAuthConfig: () => ({ clientId: 'google-client-id', clientSecret: 'google-client-secret' }),
    googleConnectionStore: {
      listConnections: () => [],
      getConnection: () => undefined,
      upsertConnection: (connection) => connection,
      updateConnection: () => undefined,
      deleteConnection: () => false,
    },
  })
  await app.ready()

  try {
    const listRes = await app.inject({ method: 'GET', url: `${prefix}/projects` })
    expect(listRes.statusCode).toBe(401)
    expect(JSON.parse(listRes.body).error.code).toBe('AUTH_REQUIRED')

    const runRes = await app.inject({
      method: 'POST',
      url: `${prefix}/projects/probe/runs`,
      payload: {},
    })
    expect(runRes.statusCode).toBe(401)

    // The ingest handler checks a source credential itself.
    const ingest = await app.inject({
      method: 'POST', url: `${prefix}/projects/probe/traffic/cloudflare/ingest`,
      headers: { authorization: 'Bearer unknown-source-credential' }, payload: {},
    })
    expect(ingest.statusCode).toBe(401)
    expect(ingest.json().error.code).toBe('AUTH_REQUIRED')

    const openApiRes = await app.inject({ method: 'GET', url: `${prefix}/openapi.json` })
    expect(openApiRes.statusCode).toBe(200)

    const callbackRes = await app.inject({ method: 'GET', url: `${prefix}/google/callback` })
    expect(callbackRes.statusCode).toBe(400)

    // The Google Ads / GTM callback is also public ONLY at its exact signed
    // callback endpoint; a missing state reaches its verifier (400), not the
    // auth middleware (401).
    const marketingCallbackRes = await app.inject({ method: 'GET', url: `${prefix}/google-marketing/callback` })
    expect(marketingCallbackRes.statusCode).toBe(400)

    const confirmation = await app.inject({ method: 'POST', url: `${prefix}/google-marketing/callback/confirm/pending` })
    expect(confirmation.statusCode).toBe(401)
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('bearer auth reaches protected routes and updates key usage', async () => {
  const { app, db, tmpDir } = buildApp()
  const rawKey = insertApiKey(db)
  await app.ready()

  try {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${rawKey}` },
    })

    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.body)).toEqual([])
    expect(db.select().from(apiKeys).all()[0]?.lastUsedAt).toBeTruthy()
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('settings routes refuse keys that lack the settings.write scope', async () => {
  // Provider key updates can replace the operator's OpenAI / Anthropic /
  // Google / Bing credentials. Without scope gating, any bearer holder
  // could swap them. The gate accepts wildcard `'*'` (the default `canonry
  // init` key) and a future `settings.write` scope. A read-only key (any
  // scope set that doesn't include either) is forbidden.
  const { app, db, tmpDir } = buildApp({
    googleSettingsSummary: { configured: false },
    onGoogleSettingsUpdate: () => ({ configured: true }),
  })

  // Read-only key — explicit, narrow scope list.
  const readOnlyRaw = `cnry_${crypto.randomBytes(16).toString('hex')}`
  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name: 'read-only',
    keyHash: crypto.createHash('sha256').update(readOnlyRaw).digest('hex'),
    keyPrefix: readOnlyRaw.slice(0, 9),
    scopes: ['read'],
    createdAt: new Date().toISOString(),
  }).run()

  // Admin key — wildcard. Mirrors what `canonry init` writes for the
  // install's primary key.
  const adminRaw = insertApiKey(db)

  await app.ready()
  try {
    // Read-only key is forbidden.
    const forbidden = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/google',
      headers: { authorization: `Bearer ${readOnlyRaw}` },
      payload: { clientId: 'g', clientSecret: 's' },
    })
    expect(forbidden.statusCode).toBe(403)
    expect(JSON.parse(forbidden.body).error.code).toBe('FORBIDDEN')

    // Wildcard key works.
    const allowed = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/google',
      headers: { authorization: `Bearer ${adminRaw}` },
      payload: { clientId: 'g', clientSecret: 's' },
    })
    expect(allowed.statusCode).toBe(200)

    // A key that explicitly carries 'settings.write' (no wildcard) works.
    const scopedRaw = `cnry_${crypto.randomBytes(16).toString('hex')}`
    db.insert(apiKeys).values({
      id: crypto.randomUUID(),
      name: 'settings-only',
      keyHash: crypto.createHash('sha256').update(scopedRaw).digest('hex'),
      keyPrefix: scopedRaw.slice(0, 9),
      scopes: ['settings.write'],
      createdAt: new Date().toISOString(),
    }).run()
    const scoped = await app.inject({
      method: 'PUT',
      url: '/api/v1/settings/google',
      headers: { authorization: `Bearer ${scopedRaw}` },
      payload: { clientId: 'g', clientSecret: 's' },
    })
    expect(scoped.statusCode).toBe(200)
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('a read-only key is blocked on every write method but passes reads', async () => {
  // The global read-only gate lives in the auth plugin and keys off the HTTP
  // method — NOT on per-route `requireScope` calls. Prove it by hitting a write
  // route that has no `requireScope` of its own (`POST .../runs`, `PUT
  // /projects/:name`): a `['read']` key must still be forbidden there.
  const { app, db, tmpDir } = buildApp()

  const readOnlyRaw = `cnry_${crypto.randomBytes(16).toString('hex')}`
  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name: 'reader',
    keyHash: crypto.createHash('sha256').update(readOnlyRaw).digest('hex'),
    keyPrefix: readOnlyRaw.slice(0, 9),
    scopes: ['read'],
    createdAt: new Date().toISOString(),
  }).run()

  const wildcardRaw = insertApiKey(db)
  await app.ready()

  try {
    const readHeaders = { authorization: `Bearer ${readOnlyRaw}` }

    // Reads pass.
    const list = await app.inject({ method: 'GET', url: '/api/v1/projects', headers: readHeaders })
    expect(list.statusCode).toBe(200)

    // A wildcard key seeds a project so the write routes below resolve a real
    // target rather than 404-ing before the gate is exercised.
    const seed = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/gate-test',
      headers: { authorization: `Bearer ${wildcardRaw}` },
      payload: { displayName: 'Gate Test', canonicalDomain: 'example.com', country: 'US', language: 'en' },
    })
    expect(seed.statusCode).toBe(201)

    // Writes are forbidden — across a route with no requireScope (runs) AND a
    // create/update route (PUT project), AND a DELETE.
    for (const req of [
      { method: 'POST' as const, url: '/api/v1/projects/gate-test/runs', payload: {} },
      { method: 'PUT' as const, url: '/api/v1/projects/gate-test', payload: { displayName: 'x', canonicalDomain: 'example.com', country: 'US', language: 'en' } },
      { method: 'DELETE' as const, url: '/api/v1/projects/gate-test' },
    ]) {
      const res = await app.inject({ ...req, headers: readHeaders })
      expect(res.statusCode).toBe(403)
      expect(JSON.parse(res.body).error.code).toBe('FORBIDDEN')
    }

    // The wildcard key is unaffected — it can still write (delete the project).
    const wildcardDelete = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/gate-test',
      headers: { authorization: `Bearer ${wildcardRaw}` },
    })
    expect(wildcardDelete.statusCode).toBe(204)
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('scoped keys may reuse saved OpenRouter routes but need settings.write to introduce a model', async () => {
  const route = 'openrouter:google/gemini-2.5-flash'
  const { app, db, tmpDir } = buildApp({
    providerAdapters: ['openai', 'openrouter'].map(name => ({
      name, displayName: name, mode: 'api' as const, modelConfigurable: true,
      defaultModel: name === 'openai' ? 'gpt-5.4' : '', knownModels: [],
      modelValidationPattern: /.+/, modelValidationHint: 'valid model',
    })),
    getRunnableProviderNames: () => ['openai', 'openrouter'],
    getEffectiveProviderModels: () => ({ openai: 'gpt-5.4' }),
    onRunCreated: () => {},
    onGenerateQueries: async () => ['recommended widget store'],
    onResearchRunRequested: () => {},
  })
  const rootHeaders = { authorization: `Bearer ${insertApiKey(db)}` }
  const projectBody = { displayName: 'Route Authority', canonicalDomain: 'example.com', country: 'US', language: 'en', providers: ['openai'] }
  await app.ready()
  try {
    const created = await app.inject({ method: 'PUT', url: '/api/v1/projects/route-authority', headers: rootHeaders, payload: projectBody })
    expect(created.statusCode, created.body).toBe(201)
    const projectId = created.json().id as string
    const headersFor = (name: string, settings: boolean) => {
      const token = `cnry_${crypto.randomBytes(16).toString('hex')}`
      db.insert(apiKeys).values({
        id: crypto.randomUUID(), name, keyHash: crypto.createHash('sha256').update(token).digest('hex'),
        keyPrefix: token.slice(0, 9), projectId,
        scopes: ['read', 'write', 'projects.write', 'measurement-plan.write', 'research.run', ...(settings ? ['settings.write'] : [])],
        createdAt: new Date().toISOString(),
      }).run()
      return { authorization: `Bearer ${token}` }
    }
    const writerHeaders = headersFor('route-writer', false)
    const settingsHeaders = headersFor('route-settings', true)
    const added = await app.inject({ method: 'POST', url: '/api/v1/projects/route-authority/queries', headers: writerHeaders, payload: { queries: ['best widget store'] } })
    expect(added.statusCode, added.body).toBe(200)
    const attempts = [
      { method: 'PUT' as const, url: '/api/v1/projects/route-authority', payload: { ...projectBody, providers: [route] } },
      { method: 'PATCH' as const, url: '/api/v1/projects/route-authority', payload: { providers: [route] } },
      { method: 'POST' as const, url: '/api/v1/apply', payload: { apiVersion: 'canonry/v1', kind: 'Project', metadata: { name: 'route-authority' }, spec: { ...projectBody, providers: [route] } } },
      { method: 'POST' as const, url: '/api/v1/projects/route-authority/runs', payload: { providers: [route] } },
      { method: 'PUT' as const, url: '/api/v1/projects/route-authority/schedule', payload: { cron: '0 8 * * *', timezone: 'UTC', providers: [route] } },
      { method: 'POST' as const, url: '/api/v1/projects/route-authority/queries/generate', payload: { provider: route } },
      { method: 'POST' as const, url: '/api/v1/projects/route-authority/research/runs', payload: { queries: ['best widget store'], provider: route } },
    ]
    for (const attempt of attempts) {
      const denied = await app.inject({ ...attempt, headers: writerHeaders })
      expect(denied.statusCode, `${attempt.url}: ${denied.body}`).toBe(403)
      expect(denied.json().error).toMatchObject({ code: 'FORBIDDEN', message: expect.stringContaining('settings.write') })
    }
    const batchDenied = await app.inject({ method: 'POST', url: '/api/v1/runs', headers: writerHeaders, payload: { providers: [route] } })
    expect(batchDenied.statusCode, batchDenied.body).toBe(207)
    expect(batchDenied.json()).toEqual([expect.objectContaining({ projectId, errorCode: 'FORBIDDEN' })])
    expect(db.select().from(runs).all()).toEqual([])
    expect(db.select().from(projects).get()!.providers).toEqual(['openai'])

    const draft = await app.inject({ method: 'POST', url: '/api/v1/projects/route-authority/measurement-plan/draft/actions/create', headers: { ...writerHeaders, 'idempotency-key': 'route-draft' }, payload: { expectedActiveRevision: null } })
    expect(draft.statusCode, draft.body).toBe(200)
    const target = await app.inject({ method: 'POST', url: '/api/v1/projects/route-authority/measurement-plan/draft/actions/upsert-target', headers: { ...writerHeaders, 'idempotency-key': 'route-target', 'if-match': draft.json().etag as string }, payload: {
      target: { stableKey: 'widgets', label: 'Widgets', status: 'included', aliases: ['Route Authority Widgets'], urlMatchers: ['https://example.com/widgets/*'], source: 'manual' },
    } })
    expect(target.statusCode, target.body).toBe(200)
    const assignment = { targetKeys: ['widgets'], queryIds: [db.select().from(queries).get()!.id], contextOverride: { providers: [route] } }
    const assignDenied = await app.inject({ method: 'POST', url: '/api/v1/projects/route-authority/measurement-plan/draft/actions/apply-assignments', headers: { ...writerHeaders, 'idempotency-key': 'route-assign-denied', 'if-match': target.json().etag as string }, payload: assignment })
    expect(assignDenied.statusCode, assignDenied.body).toBe(403)
    expect(assignDenied.json().error.message).toContain('settings.write')
    expect(JSON.parse(db.select().from(measurementPlanDrafts).get()!.authoringJson).assignments).toEqual([])

    const configured = await app.inject({ method: 'PATCH', url: '/api/v1/projects/route-authority', headers: settingsHeaders, payload: { providers: ['openai', route] } })
    expect(configured.statusCode, configured.body).toBe(200)
    const assignSaved = await app.inject({ method: 'POST', url: '/api/v1/projects/route-authority/measurement-plan/draft/actions/apply-assignments', headers: { ...writerHeaders, 'idempotency-key': 'route-assign-saved', 'if-match': target.json().etag as string }, payload: assignment })
    expect(assignSaved.statusCode, assignSaved.body).toBe(200)

    const compile = async () => app.inject({
      method: 'POST',
      url: '/api/v1/projects/route-authority/measurement-plan/draft/actions/compile-preview',
      headers: writerHeaders,
      payload: {},
    })
    const firstCompiled = await compile()
    expect(firstCompiled.statusCode, firstCompiled.body).toBe(200)
    const firstPublish = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/route-authority/measurement-plan/draft/actions/publish',
      headers: { ...settingsHeaders, 'idempotency-key': 'route-publish-first', 'if-match': assignSaved.json().etag as string },
      payload: { expectedActiveRevision: null, expectedCompiledChecksum: firstCompiled.json().compiledChecksum },
    })
    expect(firstPublish.statusCode, firstPublish.body).toBe(200)
    expect(firstPublish.json()).toMatchObject({ published: true, active: { revision: 1 } })

    const savedRun = await app.inject({ method: 'POST', url: '/api/v1/projects/route-authority/runs', headers: writerHeaders, payload: { providers: [route] } })
    expect(savedRun.statusCode, savedRun.body).toBe(201)
    expect(db.select().from(runs).all()).toHaveLength(1)
    db.update(runs).set({ status: 'completed', finishedAt: new Date().toISOString() }).run()

    const narrowed = await app.inject({
      method: 'PATCH',
      url: '/api/v1/projects/route-authority',
      headers: writerHeaders,
      payload: { providers: ['openai'] },
    })
    expect(narrowed.statusCode, narrowed.body).toBe(200)

    const researchCatalog = await app.inject({
      method: 'GET', url: '/api/v1/projects/route-authority/research/runs', headers: writerHeaders,
    })
    expect(researchCatalog.statusCode, researchCatalog.body).toBe(200)
    expect(researchCatalog.json().providers).toContainEqual(expect.objectContaining({
      name: route,
      defaultModel: 'google/gemini-2.5-flash',
    }))
    const activeRouteResearch = await app.inject({
      method: 'POST', url: '/api/v1/projects/route-authority/research/runs', headers: writerHeaders,
      payload: { queries: ['active route research'], provider: route },
    })
    expect(activeRouteResearch.statusCode, activeRouteResearch.body).toBe(202)
    expect(activeRouteResearch.json()).toMatchObject({ provider: route, resolvedModel: 'google/gemini-2.5-flash' })
    const activeRouteBatch = await app.inject({
      method: 'POST', url: '/api/v1/projects/route-authority/research/batches', headers: writerHeaders,
      payload: {
        idempotencyKey: 'active-route-batch',
        runs: [{ queries: ['active route batch research'], provider: route, model: 'google/gemini-2.5-flash', location: null }],
      },
    })
    expect(activeRouteBatch.statusCode, activeRouteBatch.body).toBe(202)

    const unchangedDraft = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/route-authority/measurement-plan/draft/actions/create',
      headers: { ...writerHeaders, 'idempotency-key': 'route-republish-draft' },
      payload: { expectedActiveRevision: 1 },
    })
    expect(unchangedDraft.statusCode, unchangedDraft.body).toBe(200)
    const unchangedCompiled = await compile()
    expect(unchangedCompiled.statusCode, unchangedCompiled.body).toBe(200)
    const republished = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/route-authority/measurement-plan/draft/actions/publish',
      headers: { ...writerHeaders, 'idempotency-key': 'route-republish', 'if-match': unchangedDraft.json().etag as string },
      payload: { expectedActiveRevision: 1, expectedCompiledChecksum: unchangedCompiled.json().compiledChecksum },
    })
    expect(republished.statusCode, republished.body).toBe(200)
    expect(republished.json()).toMatchObject({ published: false, active: { revision: 1 } })

    const nextRoute = 'openrouter:anthropic/claude-sonnet-4.6'
    const unsavedResearch = await app.inject({
      method: 'POST', url: '/api/v1/projects/route-authority/research/runs', headers: writerHeaders,
      payload: { queries: ['unsaved route research'], provider: nextRoute },
    })
    expect(unsavedResearch.statusCode, unsavedResearch.body).toBe(403)
    expect(unsavedResearch.json().error.message).toContain('settings.write')
    const unsavedResearchBatch = await app.inject({
      method: 'POST', url: '/api/v1/projects/route-authority/research/batches', headers: writerHeaders,
      payload: {
        idempotencyKey: 'unsaved-route-batch',
        runs: [{ queries: ['unsaved route batch research'], provider: nextRoute, model: 'anthropic/claude-sonnet-4.6', location: null }],
      },
    })
    expect(unsavedResearchBatch.statusCode, unsavedResearchBatch.body).toBe(403)
    expect(unsavedResearchBatch.json().error.message).toContain('settings.write')
    const changedDraft = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/route-authority/measurement-plan/draft/actions/create',
      headers: { ...writerHeaders, 'idempotency-key': 'route-change-draft' },
      payload: { expectedActiveRevision: 1 },
    })
    expect(changedDraft.statusCode, changedDraft.body).toBe(200)
    const changedAssignment = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/route-authority/measurement-plan/draft/actions/apply-assignments',
      headers: { ...settingsHeaders, 'idempotency-key': 'route-change-assignment', 'if-match': changedDraft.json().etag as string },
      payload: { ...assignment, contextOverride: { providers: [nextRoute] } },
    })
    expect(changedAssignment.statusCode, changedAssignment.body).toBe(200)
    const changedCompiled = await compile()
    expect(changedCompiled.statusCode, changedCompiled.body).toBe(200)
    const changedPublish = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/route-authority/measurement-plan/draft/actions/publish',
      headers: { ...writerHeaders, 'idempotency-key': 'route-change-publish', 'if-match': changedAssignment.json().etag as string },
      payload: { expectedActiveRevision: 1, expectedCompiledChecksum: changedCompiled.json().compiledChecksum },
    })
    expect(changedPublish.statusCode, changedPublish.body).toBe(403)
    expect(changedPublish.json().error).toMatchObject({ code: 'FORBIDDEN', message: expect.stringContaining('settings.write') })
  } finally {
    await app.close()
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('per-project model overrides need settings.write, but ordinary project writes do not', async () => {
  // Choosing the execution model is an instance-level capability — `PUT
  // /settings/providers/:name` is gated on `settings.write` for that reason.
  // The per-project override is the same capability at a finer grain, so a
  // delegate key with plain `write` (a shape keys.ts explicitly supports: it
  // must opt into `settings.write`) must not pick the model. The gate keys off
  // the selection CHANGING, so a rename or an echo of the current overrides
  // stays ungated.
  const { app, db, tmpDir } = buildApp({
    providerAdapters: [
      {
        name: 'openai', displayName: 'OpenAI', mode: 'api', modelConfigurable: true,
        defaultModel: 'gpt-5.4', knownModels: [],
        modelValidationPattern: /./, modelValidationHint: 'any valid OpenAI model name',
      },
      {
        name: 'gemini', displayName: 'Gemini', mode: 'api', modelConfigurable: true,
        defaultModel: 'gemini-2.5-flash', knownModels: [],
        modelValidationPattern: /./, modelValidationHint: 'any valid Gemini model name',
      },
    ],
  })

  function seedKey(name: string, scopes: string[]): string {
    const raw = `cnry_${crypto.randomBytes(16).toString('hex')}`
    db.insert(apiKeys).values({
      id: crypto.randomUUID(),
      name,
      keyHash: crypto.createHash('sha256').update(raw).digest('hex'),
      keyPrefix: raw.slice(0, 9),
      scopes,
      createdAt: new Date().toISOString(),
    }).run()
    return raw
  }

  const writeRaw = seedKey('delegate-write', ['read', 'write'])
  const settingsRaw = seedKey('delegate-settings', ['read', 'write', 'settings.write'])
  const creatorRaw = seedKey('delegate-creator', ['read', 'write', 'projects.write'])
  const writeHeaders = { authorization: `Bearer ${writeRaw}` }
  const settingsHeaders = { authorization: `Bearer ${settingsRaw}` }
  const baseProject = { displayName: 'Model Gate', canonicalDomain: 'example.com', country: 'US', language: 'en' }

  await app.ready()
  try {
    // Creating a project takes projects.write, never settings.write: with no
    // overrides nothing else is asked. A plain write key may not create.
    const refusedCreate = await app.inject({
      method: 'PUT', url: '/api/v1/projects/model-gate', headers: writeHeaders, payload: baseProject,
    })
    expect(refusedCreate.statusCode).toBe(403)
    const created = await app.inject({
      method: 'PUT', url: '/api/v1/projects/model-gate', headers: { authorization: `Bearer ${creatorRaw}` }, payload: baseProject,
    })
    expect(created.statusCode).toBe(201)
    expect(created.json().providerModels).toEqual({})

    // Choosing a model is not.
    const blocked = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/model-gate',
      headers: writeHeaders,
      payload: { ...baseProject, providerModels: { openai: 'gpt-5-nano' } },
    })
    expect(blocked.statusCode).toBe(403)
    expect(JSON.parse(blocked.body).error.code).toBe('FORBIDDEN')
    expect(JSON.parse(blocked.body).error.message).toContain('settings.write')

    // …and the same key can still do ordinary project work (a rename).
    const renamed = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/model-gate',
      headers: writeHeaders,
      payload: { ...baseProject, displayName: 'Renamed' },
    })
    expect(renamed.statusCode).toBe(200)
    expect(renamed.json().displayName).toBe('Renamed')

    // A settings.write key may choose the model.
    const allowed = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/model-gate',
      headers: settingsHeaders,
      payload: { ...baseProject, providerModels: { openai: 'gpt-5-nano' } },
    })
    expect(allowed.statusCode).toBe(200)
    expect(allowed.json().providerModels).toEqual({ openai: 'gpt-5-nano' })

    // Echoing the stored overrides back is not a change — still ungated.
    const echoed = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/model-gate',
      headers: writeHeaders,
      payload: { ...baseProject, displayName: 'Echoed', providerModels: { openai: ' gpt-5-nano ' } },
    })
    expect(echoed.statusCode).toBe(200)
    expect(echoed.json().providerModels).toEqual({ openai: 'gpt-5-nano' })

    // POST /apply is the same capability through another door — blocked when it
    // would change the selection (here: clear it), allowed when it echoes.
    const applyBody = (providerModels?: Record<string, string>) => ({
      apiVersion: 'canonry/v1',
      kind: 'Project',
      metadata: { name: 'model-gate' },
      spec: { ...baseProject, ...(providerModels ? { providerModels } : {}) },
    })

    const applyBlocked = await app.inject({
      method: 'POST', url: '/api/v1/apply', headers: writeHeaders, payload: applyBody(),
    })
    expect(applyBlocked.statusCode).toBe(403)
    expect(JSON.parse(applyBlocked.body).error.code).toBe('FORBIDDEN')

    const applyEchoed = await app.inject({
      method: 'POST', url: '/api/v1/apply', headers: writeHeaders, payload: applyBody({ openai: 'gpt-5-nano' }),
    })
    expect(applyEchoed.statusCode).toBe(200)

    const applyAllowed = await app.inject({
      method: 'POST', url: '/api/v1/apply', headers: settingsHeaders, payload: applyBody({ openai: 'gpt-5-mini' }),
    })
    expect(applyAllowed.statusCode).toBe(200)

    const stored = await app.inject({
      method: 'GET', url: '/api/v1/projects/model-gate', headers: writeHeaders,
    })
    expect(stored.json().providerModels).toEqual({ openai: 'gpt-5-mini' })
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test.each([ADS_WRITE_SCOPE, ADS_APPROVE_SCOPE, ADS_ACTIVATE_SCOPE])(
  'a project-scoped %s key cannot mutate non-ads state',
  async (adsScope) => {
  const { app, db, tmpDir } = buildApp()
  const rootKey = insertApiKey(db)
  await app.ready()

  try {
    const seed = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/ads-delegate-test',
      headers: { authorization: `Bearer ${rootKey}` },
      payload: {
        displayName: 'Ads Delegate Test',
        canonicalDomain: 'example.com',
        country: 'US',
        language: 'en',
      },
    })
    expect(seed.statusCode).toBe(201)
    const project = db.select().from(projects).all()
      .find((row) => row.name === 'ads-delegate-test')!

    const adsKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
    db.insert(apiKeys).values({
      id: crypto.randomUUID(),
      name: 'ads-delegate',
      keyHash: crypto.createHash('sha256').update(adsKey).digest('hex'),
      keyPrefix: adsKey.slice(0, 9),
      scopes: ['read', adsScope],
      projectId: project.id,
      createdAt: new Date().toISOString(),
    }).run()
    const headers = { authorization: `Bearer ${adsKey}` }

    const unrelated = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/ads-delegate-test/runs',
      headers,
      payload: {},
    })
    expect(unrelated.statusCode).toBe(403)
    expect(JSON.parse(unrelated.body).error).toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining(`This credential holds only "${adsScope}", which does not cover this operation.`),
      details: { reason: 'scope-not-granted', grantedScopes: [adsScope], requiredScope: null },
    })

    // No key bound to a project may create one, so this key is told that rather than to get
    // projects.write: a key bound to this project that holds projects.write is refused too.
    const create = await app.inject({ method: 'POST', url: '/api/v1/projects', headers, payload: { name: 'another', canonicalDomain: 'another.example', country: 'US', language: 'en' } })
    expect(create.statusCode).toBe(403)
    expect(JSON.parse(create.body).error).toEqual({
      code: 'FORBIDDEN',
      message: 'This API key is limited to one project, and cannot create projects for this install.',
    })

    const adsWrite = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/ads-delegate-test/ads/sync',
      headers,
    })
    if (adsScope === ADS_WRITE_SCOPE) {
      expect(adsWrite.statusCode).toBe(400)
      expect(JSON.parse(adsWrite.body).error.code).toBe('INTEGRATION_NOT_CONNECTED')
    } else {
      expect(adsWrite.statusCode).toBe(403)
      expect(JSON.parse(adsWrite.body).error.code).toBe('FORBIDDEN')
    }
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('notification APIs and history redact webhook secrets while keeping stored delivery config intact', async () => {
  const { app, db, tmpDir } = buildApp()
  const rawKey = insertApiKey(db)
  const authHeaders = { authorization: `Bearer ${rawKey}` }
  const secretUrl = 'https://8.8.8.8/hooks/secret-token?api_key=super-secret'
  await app.ready()

  try {
    const projectRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/secure-project',
      headers: authHeaders,
      payload: {
        displayName: 'Secure Project',
        canonicalDomain: 'example.com',
        country: 'US',
        language: 'en',
      },
    })
    expect(projectRes.statusCode).toBe(201)

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/secure-project/notifications',
      headers: authHeaders,
      payload: {
        channel: 'webhook',
        url: secretUrl,
        events: ['run.completed'],
      },
    })
    expect(createRes.statusCode).toBe(201)

    const created = JSON.parse(createRes.body) as {
      url: string
      urlDisplay: string
      urlHost: string
      webhookSecret?: string
    }
    expect(created.url).toBe('https://8.8.8.8/redacted')
    expect(created.urlDisplay).toBe('8.8.8.8/redacted')
    expect(created.urlHost).toBe('8.8.8.8')
    expect(created.url).not.toContain('secret-token')
    expect(created.urlDisplay).not.toContain('super-secret')
    expect(created.webhookSecret).toBeTruthy()

    const stored = db.select().from(notifications).all()[0]
    expect(stored).toBeDefined()
    expect(stored!.config).toEqual({
      url: secretUrl,
      events: ['run.completed'],
    })

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/secure-project/notifications',
      headers: authHeaders,
    })
    expect(listRes.statusCode).toBe(200)
    expect(listRes.body).not.toContain('secret-token')
    expect(listRes.body).not.toContain('super-secret')

    const historyRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/secure-project/history',
      headers: authHeaders,
    })
    expect(historyRes.statusCode).toBe(200)
    expect(historyRes.body).not.toContain('secret-token')
    expect(historyRes.body).not.toContain('super-secret')
    expect(historyRes.body).toContain('8.8.8.8/redacted')
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('PATCH project authority uses real read, project scope, and settings.write gates', async () => {
  const { app, db, tmpDir } = buildApp({
    providerAdapters: [{
      name: 'openai', displayName: 'OpenAI', mode: 'api', modelConfigurable: true,
      defaultModel: 'gpt-test', knownModels: [], modelValidationPattern: /./, modelValidationHint: 'any model',
    }],
  })
  const rootRaw = insertApiKey(db)
  await app.ready()
  try {
    const created = await app.inject({
      method: 'PUT', url: '/api/v1/projects/patch-auth-a', headers: { authorization: `Bearer ${rootRaw}` },
      payload: { displayName: 'Patch Auth A', canonicalDomain: 'patch-auth-a.example', country: 'US', language: 'en', providers: ['openai'] },
    })
    expect(created.statusCode).toBe(201)
    const projectA = db.select().from(projects).where(eq(projects.name, 'patch-auth-a')).get()!
    await app.inject({
      method: 'PUT', url: '/api/v1/projects/patch-auth-b', headers: { authorization: `Bearer ${rootRaw}` },
      payload: { displayName: 'Patch Auth B', canonicalDomain: 'patch-auth-b.example', country: 'US', language: 'en', providers: ['openai'] },
    })
    const projectB = db.select().from(projects).where(eq(projects.name, 'patch-auth-b')).get()!

    function scopedKey(name: string, scopes: string[], projectId: string): string {
      const raw = `cnry_${crypto.randomBytes(16).toString('hex')}`
      db.insert(apiKeys).values({
        id: crypto.randomUUID(), name, keyHash: crypto.createHash('sha256').update(raw).digest('hex'),
        keyPrefix: raw.slice(0, 9), scopes, projectId, createdAt: new Date().toISOString(),
      }).run()
      return raw
    }

    const readA = scopedKey('patch-read-a', ['read'], projectA.id)
    const writeA = scopedKey('patch-write-a', ['read', 'write'], projectA.id)
    const settingsA = scopedKey('patch-settings-a', ['read', 'write', 'settings.write'], projectA.id)
    const readB = scopedKey('patch-read-b', ['read'], projectB.id)
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` })

    expect((await app.inject({ method: 'GET', url: '/api/v1/projects/patch-auth-a', headers: bearer(readA) })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/api/v1/projects/patch-auth-b', headers: bearer(readA) })).statusCode).toBe(403)

    const readDenied = await app.inject({
      method: 'PATCH', url: '/api/v1/projects/patch-auth-a', headers: bearer(readA), payload: { displayName: 'Read Denied' },
    })
    expect(readDenied.statusCode).toBe(403)

    const settingsDenied = await app.inject({
      method: 'PATCH', url: '/api/v1/projects/patch-auth-a', headers: bearer(writeA), payload: { providerModels: { openai: 'gpt-next' } },
    })
    expect(settingsDenied.statusCode).toBe(403)
    expect(JSON.parse(settingsDenied.body).error.message).toContain('settings.write')

    const scopeDenied = await app.inject({
      method: 'PATCH', url: '/api/v1/projects/patch-auth-a', headers: bearer(readB), payload: { displayName: 'Foreign' },
    })
    expect(scopeDenied.statusCode).toBe(403)

    const allowed = await app.inject({
      method: 'PATCH', url: '/api/v1/projects/patch-auth-a', headers: bearer(settingsA), payload: { providerModels: { openai: 'gpt-next' } },
    })
    expect(allowed.statusCode).toBe(200)
    expect(allowed.json().providerModels).toEqual({ openai: 'gpt-next' })
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('a plain write key can narrow the engine set on a project carrying an override for the dropped engine', async () => {
  // Regression for the deadlock the two #818 guards created between them: the
  // boundary check 400'd an echoed override for a deselected engine and told
  // the caller to drop it, and dropping it tripped the settings.write gate —
  // so a plain `write` key could not narrow engines at all on such a project.
  // The semantics now: deselecting an engine REMOVES its override (removing a
  // choice, not making one) and rides plain `write`; the server prunes and the
  // response states the result.
  const { app, db, tmpDir } = buildApp({
    providerAdapters: [
      {
        name: 'openai', displayName: 'OpenAI', mode: 'api', modelConfigurable: true,
        defaultModel: 'gpt-5.4', knownModels: [],
        modelValidationPattern: /./, modelValidationHint: 'any valid OpenAI model name',
      },
      {
        name: 'gemini', displayName: 'Gemini', mode: 'api', modelConfigurable: true,
        defaultModel: 'gemini-2.5-flash', knownModels: [],
        modelValidationPattern: /./, modelValidationHint: 'any valid Gemini model name',
      },
    ],
  })

  function seedKey(name: string, scopes: string[]): string {
    const raw = `cnry_${crypto.randomBytes(16).toString('hex')}`
    db.insert(apiKeys).values({
      id: crypto.randomUUID(),
      name,
      keyHash: crypto.createHash('sha256').update(raw).digest('hex'),
      keyPrefix: raw.slice(0, 9),
      scopes,
      createdAt: new Date().toISOString(),
    }).run()
    return raw
  }

  const writeHeaders = { authorization: `Bearer ${seedKey('delegate-write', ['read', 'write'])}` }
  // It creates the project too, so it also holds projects.write.
  const settingsHeaders = { authorization: `Bearer ${seedKey('delegate-settings', ['read', 'write', 'settings.write', 'projects.write'])}` }
  const base = { displayName: 'Narrow', canonicalDomain: 'example.com', country: 'US', language: 'en' }

  await app.ready()
  try {
    // A settings.write key sets up the project: two engines, a gemini override.
    const seeded = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/narrow-gate',
      headers: settingsHeaders,
      payload: { ...base, providers: ['openai', 'gemini'], providerModels: { gemini: 'gemini-2.5-pro' } },
    })
    expect(seeded.statusCode).toBe(201)
    expect(seeded.json().providerModels).toEqual({ gemini: 'gemini-2.5-pro' })

    // Arm 1 of the old deadlock: echo the override while narrowing to openai.
    // Used to be 400 "Add them to providers or drop the override."
    const echoed = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/narrow-gate',
      headers: writeHeaders,
      payload: { ...base, providers: ['openai'], providerModels: { gemini: 'gemini-2.5-pro' } },
    })
    expect(echoed.statusCode).toBe(200)
    expect(echoed.json().providers).toEqual(['openai'])
    expect(echoed.json().providerModels).toEqual({})

    // Arm 2 of the old deadlock: follow that advice and drop the override.
    // Used to be 403 "requires the settings.write scope."
    const restored = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/narrow-gate',
      headers: settingsHeaders,
      payload: { ...base, providers: ['openai', 'gemini'], providerModels: { gemini: 'gemini-2.5-pro' } },
    })
    expect(restored.json().providerModels).toEqual({ gemini: 'gemini-2.5-pro' })

    const dropped = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/narrow-gate',
      headers: writeHeaders,
      payload: { ...base, providers: ['openai'] },
    })
    expect(dropped.statusCode).toBe(200)
    expect(dropped.json().providerModels).toEqual({})

    // The gate is NOT weakened: narrowing while also setting a value for an
    // engine that survives still requires settings.write.
    const settingWhileNarrowing = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/narrow-gate',
      headers: writeHeaders,
      payload: { ...base, providers: ['openai'], providerModels: { openai: 'gpt-5-nano' } },
    })
    expect(settingWhileNarrowing.statusCode).toBe(403)
    expect(JSON.parse(settingWhileNarrowing.body).error.message).toContain('settings.write')

    // …nor may a write key resurrect a pruned override by re-adding the engine
    // with a value. The prune already removed it, so this is SETTING a value.
    const resurrect = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/narrow-gate',
      headers: writeHeaders,
      payload: { ...base, providers: ['openai', 'gemini'], providerModels: { gemini: 'gemini-2.5-pro' } },
    })
    expect(resurrect.statusCode).toBe(403)

    // apply is the same door and behaves identically.
    const applied = await app.inject({
      method: 'POST',
      url: '/api/v1/apply',
      headers: writeHeaders,
      payload: {
        apiVersion: 'canonry/v1',
        kind: 'Project',
        metadata: { name: 'narrow-gate' },
        spec: { ...base, providers: ['openai'], providerModels: { gemini: 'gemini-2.5-pro' } },
      },
    })
    expect(applied.statusCode).toBe(200)
    const afterApply = await app.inject({ method: 'GET', url: '/api/v1/projects/narrow-gate', headers: writeHeaders })
    expect(afterApply.json().providerModels).toEqual({})
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('a pre-existing row whose stored overrides name an unselected engine stays updatable', async () => {
  // Rows written before the override/provider rule existed can legally carry an
  // override for an engine they do not run. There is no migration, so an
  // ordinary edit on such a row must not 400, must not 403, and must normalize
  // the row on the way through.
  const { app, db, tmpDir } = buildApp({
    providerAdapters: [
      {
        name: 'openai', displayName: 'OpenAI', mode: 'api', modelConfigurable: true,
        defaultModel: 'gpt-5.4', knownModels: [],
        modelValidationPattern: /./, modelValidationHint: 'any valid OpenAI model name',
      },
      {
        name: 'gemini', displayName: 'Gemini', mode: 'api', modelConfigurable: true,
        defaultModel: 'gemini-2.5-flash', knownModels: [],
        modelValidationPattern: /./, modelValidationHint: 'any valid Gemini model name',
      },
    ],
  })

  const raw = `cnry_${crypto.randomBytes(16).toString('hex')}`
  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name: 'delegate-write',
    keyHash: crypto.createHash('sha256').update(raw).digest('hex'),
    keyPrefix: raw.slice(0, 9),
    scopes: ['read', 'write'],
    createdAt: new Date().toISOString(),
  }).run()
  const writeHeaders = { authorization: `Bearer ${raw}` }

  const now = new Date().toISOString()
  db.insert(projects).values({
    id: crypto.randomUUID(),
    name: 'legacy',
    displayName: 'Legacy',
    canonicalDomain: 'legacy.example',
    country: 'US',
    language: 'en',
    providers: ['openai'],
    // Legal data before this change: an override for an engine not selected.
    providerModels: { gemini: 'gemini-2.5-pro' },
    createdAt: now,
    updatedAt: now,
  }).run()

  const base = { displayName: 'Legacy', canonicalDomain: 'legacy.example', country: 'US', language: 'en' }

  await app.ready()
  try {
    // A rename that echoes the stored (orphaned) map back.
    const renamed = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/legacy',
      headers: writeHeaders,
      payload: { ...base, displayName: 'Legacy Renamed', providers: ['openai'], providerModels: { gemini: 'gemini-2.5-pro' } },
    })
    expect(renamed.statusCode).toBe(200)
    expect(renamed.json().displayName).toBe('Legacy Renamed')
    // The orphan is normalized away rather than carried forward.
    expect(renamed.json().providerModels).toEqual({})

    // And a plain write key may still set a value only with settings.write.
    const blocked = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/legacy',
      headers: writeHeaders,
      payload: { ...base, providers: ['openai'], providerModels: { openai: 'gpt-5-nano' } },
    })
    expect(blocked.statusCode).toBe(403)
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('a project whose name ends in an auth-skip suffix still requires authentication', async () => {
  const { app, db, tmpDir } = buildApp()
  const rawKey = insertApiKey(db)
  await app.ready()

  try {
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${rawKey}` },
      payload: { name: 'session', displayName: 'Session', canonicalDomain: 'example.com', country: 'US', language: 'en' },
    })
    expect(created.statusCode).toBe(201)

    // No credential: every detail-route verb must still answer 401.
    const getRes = await app.inject({ method: 'GET', url: '/api/v1/projects/session' })
    expect(getRes.statusCode).toBe(401)

    const putRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/session',
      payload: { name: 'session', displayName: 'Hijacked', canonicalDomain: 'example.com', country: 'US', language: 'en' },
    })
    expect(putRes.statusCode).toBe(401)

    const patchRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/projects/session',
      payload: { displayName: 'Hijacked' },
    })
    expect(patchRes.statusCode).toBe(401)

    const deleteRes = await app.inject({ method: 'DELETE', url: '/api/v1/projects/session' })
    expect(deleteRes.statusCode).toBe(401)
    expect(deleteRes.body.toLowerCase()).not.toContain('example.com')

    // Encoded static segment and the openapi.json name both still route to
    // the detail handler and must not inherit the public suffix.
    expect((await app.inject({ method: 'GET', url: '/api/v1/%70rojects/session' })).statusCode).toBe(401)
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/%70rojects/session' })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/api/v1/projects/openapi.json' })).statusCode).toBe(401)
  } finally {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
