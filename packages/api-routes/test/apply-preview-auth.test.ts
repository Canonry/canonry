import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, gscDailyTotals, projects, runs } from '@canonry/canonry-db'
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
  save: (connection: GoogleConnectionRecord, patch: Partial<GoogleConnectionRecord>) => GoogleConnectionRecord | undefined = Object.assign,
) {
  const db = createTestDatabase()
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
    for (const value of [
      '', 'not-a-property', 'sc-domain:owner.example/path', 'https:///owner.example/', 'https://owner.example/?debug',
      'https://owner.example/store/%zz/', 'https://owner.example/store/offer%',
    ]) {
      for (const path of ['/preview', '']) {
        const response = await apply(path, value)
        expect(response.statusCode, response.body).toBe(400)
        expect(response.json().error.code).toBe('VALIDATION_ERROR')
      }
    }
    expect(connection.propertyId).toBe(website)
    expect(owner()).toEqual(before)
    expect(evidence()).toEqual(['owner', 'sibling', 'unrelated'])
    for (const site of ['sc-domain:owner.example', '364127269', 'https://www.owner.example/store/Ret%61il%2fshop/']) {
      const response = await apply('', site)
      expect(response.statusCode, response.body).toBe(200)
      expect(connection.propertyId).toBe(site)
    }
    expect(evidence()).toEqual(['unrelated'])
  } finally {
    await close()
  }
})

test('a failed SQLite commit keeps the Search Console property and its history together on retry', async () => {
  // The project commits first. Then its history moves and the website is saved, in a second transaction.
  const history = 'INSERT ON archived_connection_history'
  for (const [fault, displayName, putBackFails] of [['UPDATE OF display_name ON projects', 'owner', false], [history, 'Renamed', false], [history, 'Renamed', true]] as const) {
    const { apply, close, connection, db, evidence, owner, website, next } = googleApplyFixture((record, patch) => {
      if (putBackFails && patch.propertyId === website) throw new Error('config write failed')
      return Object.assign(record, patch)
    })
    try {
      // Deferred constraints fail at COMMIT, after every statement in apply succeeds.
      db.$client.exec(`
        CREATE TABLE apply_commit_fault (project_id TEXT REFERENCES projects(id) DEFERRABLE INITIALLY DEFERRED);
        CREATE TRIGGER fail_apply_commit AFTER ${fault}
        BEGIN INSERT INTO apply_commit_fault (project_id) VALUES ('missing'); END;
      `)
      const failed = await apply('', next)
      expect(failed.statusCode, failed.body).toBe(500)
      expect(failed.json().error.code).toBe('INTERNAL_ERROR')
      if (putBackFails) {
        // Retrying alone changes nothing now, so the answer names the website to set back by hand.
        expect(failed.json().error).toMatchObject({ message: expect.stringContaining(`back to ${website},`), details: { reason: 'gsc-property-save-failed' } })
        Object.assign(connection, { propertyId: website, sitemapUrl: website + 'sitemap.xml' })
      }
      expect(owner().displayName, fault).toBe(displayName)
      expect(evidence(), fault).toEqual(['owner', 'sibling', 'unrelated'])
      expect(connection, fault).toMatchObject({ propertyId: website, sitemapUrl: website + 'sitemap.xml' })

      db.$client.exec('DROP TRIGGER fail_apply_commit')
      const retried = await apply('', next)
      expect(retried.statusCode, retried.body).toBe(200)
      expect(connection.propertyId).toBe(next)
      expect(owner().displayName).toBe('Renamed')
      expect(evidence()).toEqual(['unrelated'])
    } finally {
      await close()
    }
  }
})

test('apply keeps the old site and its history on a config write failure, and moves both on retry', async () => {
  let config: 'unwritable' | 'missing the connection' | 'writable' = 'unwritable'
  const { apply, close, connection, db, evidence, now, owner, website, next } = googleApplyFixture((record, patch) => {
    if (config === 'unwritable') throw new Error('config write failed')
    return config === 'writable' ? Object.assign(record, patch) : undefined
  })
  try {
    for (config of ['unwritable', 'missing the connection'] as const) {
      const failed = await apply('', next)
      expect(failed.statusCode, failed.body).toBe(500)
      expect(failed.json().error).toMatchObject({
        code: 'INTERNAL_ERROR',
        details: { reason: 'gsc-property-save-failed', projectApplied: true },
      })
      expect(owner().displayName).toBe('Renamed')
      expect(connection.propertyId).toBe(website)
      expect(evidence(), config).toEqual(['owner', 'sibling', 'unrelated'])
    }

    db.insert(gscDailyTotals).values({ id: 'old-site-resync', projectId: 'sibling', date: '2026-11-02',
      clicks: 9, impressions: 49, position: '2.5', createdAt: now }).run()
    config = 'writable'
    const retried = await apply('', next)
    expect(retried.statusCode, retried.body).toBe(200)
    expect(connection.propertyId).toBe(next)
    expect(evidence()).toEqual(['unrelated'])
    // Both the first reading and the one after the failure belong to the old site.
    expect((await apply('', website)).statusCode).toBe(200)
    expect(evidence()).toEqual(['owner', 'sibling', 'sibling', 'unrelated'])
  } finally {
    await close()
  }
})

test('apply preview enforces project scoped read, named, foreign and create boundaries', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-apply-preview-auth-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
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
