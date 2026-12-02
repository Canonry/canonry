import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createClient, migrate, apiKeys, projects, runs, type DatabaseClient } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'

/**
 * Embed tab gate: the dashboard runs projection (`GET
 * /projects/:name/runs/dashboard`) must be reachable under the embed tab
 * gate, exactly like the raw runs list it replaces as the project page's
 * runs read (#1556 follow-up). Without it, an embedded overview whose
 * server configures embed tabs gets 403 on its core data read and renders
 * "Could not load this project."
 */
let tmpDir: string
let db: DatabaseClient
let app: ReturnType<typeof Fastify>

const NOW = new Date().toISOString()
const EMBED_KEY = 'cnry_embedtoken'
const FULL_KEY = 'cnry_fulltoken'

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'embed-tabs-runs-dashboard-'))
  db = createClient(path.join(tmpDir, 'test.db'))
  migrate(db)
  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId, name: 'project-a', displayName: 'project-a', canonicalDomain: 'project-a.example',
    country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
  }).run()
  db.insert(runs).values({
    id: crypto.randomUUID(), projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual',
    createdAt: NOW, finishedAt: NOW,
  }).run()
  db.insert(apiKeys).values({
    id: crypto.randomUUID(), name: 'embed', keyHash: hashApiKey(EMBED_KEY), keyPrefix: EMBED_KEY.slice(0, 9),
    scopes: ['embed'], projectId: null, createdAt: NOW,
  }).run()
  db.insert(apiKeys).values({
    id: crypto.randomUUID(), name: 'full', keyHash: hashApiKey(FULL_KEY), keyPrefix: FULL_KEY.slice(0, 9),
    scopes: ['full.read'], projectId: null, createdAt: NOW,
  }).run()
  app = Fastify()
  await app.register(apiRoutes, { db, embedProjectTabs: ['overview'] })
  await app.ready()
})

afterEach(async () => {
  await app.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('embed tab gate: dashboard runs projection (#1556 follow-up)', () => {
  const headers = { authorization: `Bearer ${EMBED_KEY}` }
  const tabHeaders = { ...headers, 'x-canonry-embed-tabs': 'overview' }

  it('allows the dashboard projection as a shell read for kind=answer-visibility', async () => {
    for (const h of [headers, tabHeaders]) {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/project-a/runs/dashboard?kind=answer-visibility', headers: h })
      expect(res.statusCode, res.body).toBe(200)
    }
  })

  it('still allows the raw runs list it replaces, and still refuses the projection without the kind', async () => {
    // The raw list needs full.read, so the embed key is denied by the
    // capability gate before the tab gate; a full-read key reaches it.
    const raw = await app.inject({ method: 'GET', url: '/api/v1/projects/project-a/runs?kind=answer-visibility', headers: { authorization: `Bearer ${FULL_KEY}`, 'x-canonry-embed-tabs': 'overview' } })
    expect(raw.statusCode, raw.body).toBe(200)
    const noKind = await app.inject({ method: 'GET', url: '/api/v1/projects/project-a/runs/dashboard', headers: tabHeaders })
    expect(noKind.statusCode).toBe(403)
  })
})
