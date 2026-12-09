import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { apiKeys, createClient, gscDailyTotals, migrate, projects, runs } from '@canonry/canonry-db'
import { expect, test } from 'vitest'
import { apiRoutes } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'
import type { GoogleConnectionRecord } from '../src/google.js'

const document = (name: string) => ({
  apiVersion: 'canonry/v1',
  kind: 'Project',
  metadata: { name },
  spec: { displayName: name, canonicalDomain: `${name}.example`, country: 'US', language: 'en' },
})

function googleApplyFixture(
  save: (connection: GoogleConnectionRecord, patch: Partial<GoogleConnectionRecord>) => GoogleConnectionRecord = Object.assign,
) {
  const db = createClient(':memory:')
  migrate(db)
  const now = new Date().toISOString()
  const domain = 'owner.example'
  const website = 'https://owner.example/'
  const next = website + 'store/'
  const connection: GoogleConnectionRecord = {
    domain, connectionType: 'gsc', propertyId: website, sitemapUrl: website + 'sitemap.xml', createdAt: now, updatedAt: now,
  }
  for (const id of ['owner', 'sibling', 'unrelated']) {
    db.insert(projects).values({ id, name: id, displayName: id, canonicalDomain: id === 'unrelated' ? 'other.example' : domain,
      country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
    db.insert(gscDailyTotals).values({ id, projectId: id, date: '2026-11-01', clicks: 14, impressions: 110, position: '3', createdAt: now }).run()
  }
  for (const key of ['admin', 'scoped']) {
    db.insert(apiKeys).values({ id: key, name: key, keyHash: hashApiKey('cnry_' + key), keyPrefix: 'cnry_' + key,
      scopes: ['*'], projectId: key === 'scoped' ? 'owner' : null, createdAt: now }).run()
  }
  const app = Fastify()
  app.register(apiRoutes, {
    db, googleStateSecret: 'apply-google-test-secret',
    googleConnectionStore: {
      getConnection: (host, type) => host === domain && type === 'gsc' ? connection : undefined,
      listConnections: () => [connection], upsertConnection: record => record, deleteConnection: () => false,
      updateConnection: (_host, _type, patch) => save(connection, patch),
    },
  })
  const apply = (path: string, propertyUrl: string, key = 'admin') => {
    const base = document('owner')
    return app.inject({ method: 'POST', url: '/api/v1/apply' + path, headers: { authorization: 'Bearer cnry_' + key },
      payload: { ...base, spec: { ...base.spec, displayName: 'Renamed', google: { gsc: { propertyUrl } } } } })
  }
  const owner = () => db.select().from(projects).where(eq(projects.id, 'owner')).get()!
  const evidence = () => db.select().from(gscDailyTotals).orderBy(gscDailyTotals.projectId).all().map(row => row.projectId)
  const close = async () => {
    await app.close()
    db.$client.close()
  }
  return { apply, close, connection, db, evidence, now, owner, website, next }
}

test('apply fences shared Search Console website changes and previews them without saving', async () => {
  const { apply, close, connection, db, evidence, now, owner, website, next } = googleApplyFixture()
  try {
    const before = owner()
    for (const path of ['/preview', '']) {
      const scoped = await apply(path, next, 'scoped')
      expect(scoped.statusCode, scoped.body).toBe(403)
      expect(scoped.json().error.code).toBe('FORBIDDEN')
      const platform = await apply(path, 'sc-creator-profile:youtube.com/channel/UC38IQsAvIsxxjztdMZQtwHA')
      expect(platform.statusCode, platform.body).toBe(400)
      expect(platform.json().error.code).toBe('VALIDATION_ERROR')
    }
    db.insert(runs).values({ id: 'sync', projectId: 'sibling', kind: RunKinds['gsc-sync'], status: RunStatuses.running,
      trigger: RunTriggers.scheduled, createdAt: now }).run()
    for (const path of ['/preview', '']) {
      const busy = await apply(path, next)
      expect(busy.statusCode, busy.body).toBe(409)
      expect(busy.json().error.code).toBe('OPERATION_IN_PROGRESS')
    }
    db.update(runs).set({ status: RunStatuses.completed }).where(eq(runs.id, 'sync')).run()
    const preview = await apply('/preview', next)
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json().effects).toContain('gsc-property-update')
    expect(owner()).toEqual(before)
    expect(evidence()).toEqual(['owner', 'sibling', 'unrelated'])
    expect(connection).toMatchObject({ propertyId: website, sitemapUrl: website + 'sitemap.xml', updatedAt: now })
    const applied = await apply('', next)
    expect(applied.statusCode, applied.body).toBe(200)
    expect(owner().displayName).toBe('Renamed')
    expect(evidence()).toEqual(['unrelated'])
    expect(connection).toMatchObject({ propertyId: next, sitemapUrl: null })
    db.insert(gscDailyTotals).values({ id: 'new-reading', projectId: 'owner', date: '2026-11-02',
      clicks: 3, impressions: 20, position: '4', createdAt: now }).run()
    const equivalent = 'https://OWNER.example/store/'
    const corrected = await apply('', equivalent)
    expect(corrected.statusCode, corrected.body).toBe(200)
    expect(connection.propertyId).toBe(equivalent)
    expect(evidence()).toEqual(['owner', 'unrelated'])
  } finally {
    await close()
  }
})

test('apply rejects malformed Search Console website IDs before retiring evidence', async () => {
  const { apply, close, connection, evidence, owner, website } = googleApplyFixture()
  try {
    const before = owner()
    for (const value of ['', 'not-a-property', 'sc-domain:owner.example/path', 'https:///owner.example/', 'https://owner.example/?debug']) {
      for (const path of ['/preview', '']) {
        const response = await apply(path, value)
        expect(response.statusCode, response.body).toBe(400)
        expect(response.json().error.code).toBe('VALIDATION_ERROR')
      }
    }
    expect(connection.propertyId).toBe(website)
    expect(owner()).toEqual(before)
    expect(evidence()).toEqual(['owner', 'sibling', 'unrelated'])
    for (const site of ['sc-domain:owner.example', '364127269', 'https://www.owner.example/store/Ret%61il/']) {
      const response = await apply('', site)
      expect(response.statusCode, response.body).toBe(200)
      expect(connection.propertyId).toBe(site)
    }
    expect(evidence()).toEqual(['unrelated'])
  } finally {
    await close()
  }
})

test('apply preview enforces project scoped read, named, foreign and create boundaries', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-apply-preview-auth-'))
  const db = createClient(path.join(tmpDir, 'test.db'))
  migrate(db)
  const now = new Date().toISOString()
  const projectAId = crypto.randomUUID()
  const projectBId = crypto.randomUUID()
  db.insert(projects).values([
    { id: projectAId, name: 'project-a', displayName: 'project-a', canonicalDomain: 'project-a.example', country: 'US', language: 'en', createdAt: now, updatedAt: now },
    { id: projectBId, name: 'project-b', displayName: 'project-b', canonicalDomain: 'project-b.example', country: 'US', language: 'en', createdAt: now, updatedAt: now },
  ]).run()
  const writeToken = 'cnry_preview_write'
  const readToken = 'cnry_preview_read'
  const settingsToken = 'cnry_preview_settings'
  db.insert(apiKeys).values([
    { id: crypto.randomUUID(), name: 'preview-write', keyHash: hashApiKey(writeToken), keyPrefix: writeToken.slice(0, 9), scopes: ['*'], projectId: projectAId, createdAt: now },
    { id: crypto.randomUUID(), name: 'preview-read', keyHash: hashApiKey(readToken), keyPrefix: readToken.slice(0, 9), scopes: ['read'], projectId: projectAId, createdAt: now },
    { id: crypto.randomUUID(), name: 'preview-settings', keyHash: hashApiKey(settingsToken), keyPrefix: settingsToken.slice(0, 9), scopes: ['settings.write'], projectId: projectAId, createdAt: now },
  ]).run()
  const app = Fastify()
  app.register(apiRoutes, {
    db,
    providerAdapters: [{ name: 'openai', displayName: 'OpenAI', mode: 'api', modelConfigurable: true, defaultModel: 'gpt-test', knownModels: [], modelValidationPattern: /^gpt-/, modelValidationHint: 'gpt model' }],
  })
  await app.ready()
  try {
    const own = await app.inject({ method: 'POST', url: '/api/v1/apply/preview', headers: { authorization: `Bearer ${writeToken}` }, payload: document('project-a') })
    expect(own.statusCode).toBe(200)

    const namedBase = document('project-a')
    const namedDocument = { ...namedBase, spec: { ...namedBase.spec, providers: ['openai'], providerModels: { openai: 'gpt-test' } } }
    const named = await app.inject({ method: 'POST', url: '/api/v1/apply/preview', headers: { authorization: `Bearer ${settingsToken}` }, payload: namedDocument })
    expect(named.statusCode).toBe(200)

    const readOnly = await app.inject({ method: 'POST', url: '/api/v1/apply/preview', headers: { authorization: `Bearer ${readToken}` }, payload: document('project-a') })
    expect(readOnly.statusCode).toBe(403)

    for (const name of ['project-b', 'missing-project']) {
      const foreign = await app.inject({ method: 'POST', url: '/api/v1/apply/preview', headers: { authorization: `Bearer ${writeToken}` }, payload: document(name) })
      expect(foreign.statusCode).toBe(403)
      expect(foreign.body).not.toContain(name)
    }
  } finally {
    await app.close()
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
