import { describe, it, beforeAll, afterAll, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, runs, queries } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'

function buildApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-run-scoped-test-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  return { app, db, tmpDir }
}

async function clearActiveRuns(db: ReturnType<typeof createClient>) {
  const allRuns = db.select().from(runs).all()
  for (const r of allRuns) {
    if (r.status === 'queued' || r.status === 'running') {
      db.update(runs).set({ status: 'completed' }).where(eq(runs.id, r.id)).run()
    }
  }
}

describe('POST /api/v1/projects/:name/runs — queries scope', () => {
  let app: ReturnType<typeof Fastify>
  let db: ReturnType<typeof createClient>
  let tmpDir: string

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    db = ctx.db
    tmpDir = ctx.tmpDir
    await app.ready()

    await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/scope-proj',
      payload: {
        displayName: 'Scope Project',
        canonicalDomain: 'scope.example.com',
        country: 'US',
        language: 'en',
      },
    })
    await app.inject({
      method: 'POST',
      url: '/api/v1/projects/scope-proj/queries',
      payload: { queries: ['alpha', 'beta', 'gamma'] },
    })
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  // This host omits the optional provider catalog. A blank selector must
  // still be refused before the queue can fall back to the project roster.
  it.each(['/api/v1/runs', '/api/v1/projects/scope-proj/runs'])('rejects blank providers without an adapter catalog at %s', async url => {
    await clearActiveRuns(db)
    const submit = (providers: string[]) => app.inject({ method: 'POST', url, payload: { providers } })
    for (const selection of [['   '], ['openai', ' ']]) {
      const refused = await submit(selection)
      expect(refused.statusCode).toBe(400)
      expect(refused.json().error.code).toBe('VALIDATION_ERROR')
    }
    const accepted = await submit([' OpenAI '])
    expect(accepted.statusCode).toBe(url.endsWith('/scope-proj/runs') ? 201 : 207)
    const body = accepted.json()
    expect(Array.isArray(body) ? body[0] : body).toMatchObject({ status: 'queued' })
    expect(db.select().from(runs).where(eq(runs.status, 'queued')).all()).toHaveLength(1)
  })

  it('persists scope on the run row when a valid subset is provided', async () => {
    await clearActiveRuns(db)

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/scope-proj/runs',
      payload: { queries: ['alpha', 'beta'] },
    })
    expect(res.statusCode).toBe(201)
    const body = JSON.parse(res.payload)
    expect(body.queries).toEqual(['alpha', 'beta'])

    const row = db.select().from(runs).where(eq(runs.id, body.id)).get()
    expect(row).toBeTruthy()
    expect(row!.queries).toEqual(['alpha', 'beta'])
  })

  // A run names a tracked query the way an add does, in any case and with
  // spaces around it. It stores the tracked spelling, which the worker reads.
  it('scopes a query named in another spelling to the spelling it is tracked under', async () => {
    await clearActiveRuns(db)

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/scope-proj/runs',
      payload: { queries: ['ALPHA', ' Beta ', 'alpha'] },
    })
    expect(res.statusCode, res.payload).toBe(201)
    const body = JSON.parse(res.payload)
    expect(body.queries).toEqual(['alpha', 'beta'])

    const row = db.select().from(runs).where(eq(runs.id, body.id)).get()
    expect(row!.queries).toEqual(['alpha', 'beta'])
  })

  it('leaves queries column null for a full sweep (no queries field)', async () => {
    await clearActiveRuns(db)

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/scope-proj/runs',
      payload: {},
    })
    expect(res.statusCode).toBe(201)
    const body = JSON.parse(res.payload)
    expect(body.queries).toBeNull()

    const row = db.select().from(runs).where(eq(runs.id, body.id)).get()
    expect(row!.queries).toBeNull()
  })

  it('rejects queries not tracked on the project with 400 listing the missing values', async () => {
    await clearActiveRuns(db)

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/scope-proj/runs',
      payload: { queries: ['alpha', 'untracked-1', 'untracked-2'] },
    })
    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.payload)
    expect(body.error.code).toBe('VALIDATION_ERROR')
    expect(body.error.message).toContain('untracked-1')
    expect(body.error.message).toContain('untracked-2')
    expect(body.error.details?.missing).toEqual(['untracked-1', 'untracked-2'])

    // No run inserted on rejection
    const projectRuns = db
      .select()
      .from(runs)
      .where(eq(runs.projectId, db.select().from(queries).get()!.projectId))
      .all()
    expect(projectRuns.every((r) => r.status === 'completed')).toBe(true)
  })

  it('rejects an empty queries array (Zod schema enforcement)', async () => {
    await clearActiveRuns(db)

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/scope-proj/runs',
      payload: { queries: [] },
    })
    expect(res.statusCode).toBe(400)
  })

  it('persists scope on every per-location run when combined with allLocations', async () => {
    await clearActiveRuns(db)

    await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/scope-proj',
      payload: {
        displayName: 'Scope Project',
        canonicalDomain: 'scope.example.com',
        country: 'US',
        language: 'en',
        locations: [
          { label: 'east', city: 'New York', region: 'NY', country: 'US' },
          { label: 'west', city: 'San Francisco', region: 'CA', country: 'US' },
        ],
      },
    })

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/scope-proj/runs',
      payload: { queries: ['alpha'], allLocations: true },
    })
    expect(res.statusCode).toBe(207)
    const body = JSON.parse(res.payload)
    expect(body).toHaveLength(2)
    for (const r of body) {
      expect(r.queries).toEqual(['alpha'])
      const row = db.select().from(runs).where(eq(runs.id, r.id)).get()
      expect(row!.queries).toEqual(['alpha'])
    }
  })
})
