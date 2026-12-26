import { describe, it, beforeAll, afterAll, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import Fastify from 'fastify'
import { and, eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { auditLog, competitors, createClient, projects, queries, querySnapshots, runs } from '@canonry/canonry-db'
import { keywordGenerateResponseSchema, projectDefaultLocationResponseSchema, queryGenerateResponseSchema } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import type { ApiRoutesOptions } from '../src/index.js'

const providerAdapters: ApiRoutesOptions['providerAdapters'] = [{
  name: 'gemini', displayName: 'Gemini', mode: 'api', modelConfigurable: true,
  defaultModel: 'gemini-2.5-flash', knownModels: [], modelValidationPattern: /^gemini-/, modelValidationHint: 'Gemini model',
}]

function buildApp(opts: Partial<Omit<ApiRoutesOptions, 'db'>> = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-routes-test-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)

  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true, ...opts })

  return { app, db, tmpDir, dbPath }
}

describe('api-routes', () => {
  let app: ReturnType<typeof Fastify>
  let db: ReturnType<typeof createClient>
  let tmpDir: string

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    db = ctx.db
    tmpDir = ctx.tmpDir
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('PUT /api/v1/projects/:name creates a project', async () => {
    const payload = {
      displayName: 'My Site',
      canonicalDomain: 'example.com',
      ownedDomains: ['docs.example.com'],
      country: 'US',
      language: 'en',
    }
    // The CLI reads a name that starts with `-` as an option, so no printed
    // command could name the project. A project stored with one still updates.
    const refused = await app.inject({ method: 'PUT', url: '/api/v1/projects/-my-site', payload })
    expect(refused.statusCode).toBe(400)
    const remediation = 'Choose a name that starts with a letter or number.'
    expect(refused.json()).toMatchObject({ error: {
      code: 'VALIDATION_ERROR',
      message: `A project name cannot start with "-": the CLI reads "-my-site" as an option. ${remediation}`,
      details: { reason: 'name-leading-dash', remediation, name: '-my-site' },
    } })
    expect(db.select().from(projects).all()).toEqual([])
    const now = new Date().toISOString()
    db.insert(projects).values({ id: 'stored-dash', name: '-my-site', displayName: 'Stored', canonicalDomain: 'example.com', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
    const updated = await app.inject({ method: 'PUT', url: '/api/v1/projects/-my-site', payload })
    expect(updated.statusCode, updated.body).toBe(200)
    expect(updated.json()).toMatchObject({ name: '-my-site', displayName: 'My Site' })
    db.delete(projects).where(eq(projects.name, '-my-site')).run()

    const res = await app.inject({ method: 'PUT', url: '/api/v1/projects/my-site', payload })
    expect(res.statusCode).toBe(201)
    const body = JSON.parse(res.payload)
    expect(body.name).toBe('my-site')
    expect(body.displayName).toBe('My Site')
    expect(body.canonicalDomain).toBe('example.com')
    expect(body.ownedDomains).toEqual(['docs.example.com'])
  })

  it('PUT /api/v1/projects/:name rejects an unknown defaultLocation', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/bad-default',
      payload: {
        displayName: 'Bad Default',
        canonicalDomain: 'example.com',
        country: 'US',
        language: 'en',
        locations: [
          { label: 'nyc', city: 'New York', region: 'NY', country: 'US' },
        ],
        defaultLocation: 'sf',
      },
    })

    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.payload)
    expect(body.error.code).toBe('VALIDATION_ERROR')
    expect(body.error.message).toMatch(/defaultLocation/)
  })

  it('GET /api/v1/projects lists projects', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body).toBeInstanceOf(Array)
    expect(body).toHaveLength(1)
    expect(body[0].name).toBe('my-site')
    expect(body[0].ownedDomains).toEqual(['docs.example.com'])
  })

  it('GET /api/v1/projects/:name gets a single project', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/my-site' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.name).toBe('my-site')
    expect(body.ownedDomains).toEqual(['docs.example.com'])
  })

  it('GET /api/v1/projects/:name returns 404 for unknown', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/nope' })
    expect(res.statusCode).toBe(404)
  })

  it('PUT /api/v1/projects/:name/queries sets queries', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/my-site/queries',
      payload: { queries: ['aeo tools', 'answer engine'] },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body).toHaveLength(2)
  })

  it('DELETE /api/v1/projects/:name/queries removes specific queries', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/my-site/queries',
      payload: { queries: ['aeo tools'] },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body).toHaveLength(1)
    expect(body[0].query).toBe('answer engine')
  })

  it('DELETE /api/v1/projects/:name/queries ignores non-existent queries', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/my-site/queries',
      payload: { queries: ['does not exist'] },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body).toHaveLength(1)
  })

  it('DELETE /api/v1/projects/:name/queries rejects empty array', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/my-site/queries',
      payload: { queries: [] },
    })
    expect(res.statusCode).toBe(400)
  })

  it('DELETE /api/v1/projects/:name/queries/:id removes one query by id', async () => {
    const queryId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const snapshotId = crypto.randomUUID()
    const now = new Date().toISOString()
    const project = db.select().from(projects).where(eq(projects.name, 'my-site')).get()
    expect(project).toBeDefined()
    if (!project) throw new Error('Expected my-site project to exist')

    db.insert(queries).values({
      id: queryId,
      projectId: project.id,
      query: 'temporary id delete query',
      createdAt: now,
    }).run()
    db.insert(runs).values({
      id: runId,
      projectId: project.id,
      status: 'completed',
      createdAt: now,
      finishedAt: now,
    }).run()
    db.insert(querySnapshots).values({
      id: snapshotId,
      runId,
      queryId,
      provider: 'gemini',
      citationState: 'not-cited',
      answerText: 'No mention.',
      citedDomains: [],
      competitorOverlap: [],
      recommendedCompetitors: [],
      rawResponse: '{}',
      createdAt: now,
    }).run()

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/my-site/queries/${queryId}`,
    })
    expect(res.statusCode).toBe(204)

    const deleted = db.select().from(queries).where(eq(queries.id, queryId)).get()
    expect(deleted).toBeUndefined()
    const snapshot = db.select().from(querySnapshots).where(eq(querySnapshots.id, snapshotId)).get()
    expect(snapshot?.queryId).toBeNull()
    expect(snapshot?.queryText).toBe('temporary id delete query')

    // Destructive-event attribution: this by-id handler writes a queries.deleted
    // audit row scoped to the deleted row — entityId is the query id (unique to
    // this route vs the bulk body-delete, which sets none) and diff carries the
    // removed text. Assert it so a regression that drops the audit write, the
    // entityId, or the diff payload cannot pass with only the 204 + row-gone checks.
    const auditRow = db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'queries.deleted'), eq(auditLog.entityId, queryId)))
      .get()
    expect(auditRow).toBeDefined()
    expect(auditRow?.entityType).toBe('query')
    expect(auditRow?.actor).toBe('api')
    expect(JSON.parse(auditRow!.diff!)).toEqual({ deleted: ['temporary id delete query'] })
  })

  it('DELETE /api/v1/projects/:name/queries/:id returns 404 for an id outside the project', async () => {
    const queryId = crypto.randomUUID()
    const now = new Date().toISOString()
    const projectId = crypto.randomUUID()

    db.insert(projects).values({
      id: projectId,
      name: 'other-query-project',
      displayName: 'Other Query Project',
      canonicalDomain: 'other-query.example.com',
      country: 'US',
      language: 'en',
      providers: [],
      createdAt: now,
      updatedAt: now,
    }).run()
    db.insert(queries).values({
      id: queryId,
      projectId,
      query: 'belongs elsewhere',
      createdAt: now,
    }).run()

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/my-site/queries/${queryId}`,
    })
    expect(res.statusCode).toBe(404)
    expect(db.select().from(queries).where(eq(queries.id, queryId)).get()).toBeDefined()
  })

  // Re-add queries for subsequent tests
  it('POST /api/v1/projects/:name/queries re-adds queries', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/my-site/queries',
      payload: { queries: ['aeo tools'] },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body).toHaveLength(2)
  })

  it('POST /api/v1/apply accepts legacy spec.keywords as queries', async () => {
    const ctx = buildApp()
    try {
      await ctx.app.ready()

      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/apply',
        payload: {
          apiVersion: 'canonry/v1',
          kind: 'Project',
          metadata: { name: 'legacy-config' },
          spec: {
            displayName: 'Legacy Config',
            canonicalDomain: 'legacy.example.com',
            country: 'US',
            language: 'en',
            keywords: ['answer visibility software', 'ai citation tracking'],
          },
        },
      })

      expect(res.statusCode).toBe(200)
      const queriesRes = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/legacy-config/queries' })
      expect(queriesRes.statusCode).toBe(200)
      expect(JSON.parse(queriesRes.payload).map((row: { query: string }) => row.query).sort()).toEqual([
        'answer visibility software',
        'ai citation tracking',
      ].sort())
    } finally {
      await ctx.app.close()
      fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
    }
  })

  it('legacy /keywords routes alias the canonical query store', async () => {
    const ctx = buildApp({
      providerAdapters,
      onGenerateQueries: async (provider, count, project) => {
        expect(provider).toBe('gemini')
        expect(count).toBe(2)
        expect(project.existingQueries).toEqual(['answer visibility software'])
        return ['ai citation tracking']
      },
    })
    try {
      await ctx.app.ready()
      await ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/projects/legacy-keywords',
        payload: {
          displayName: 'Legacy Keywords',
          canonicalDomain: 'legacy.example.com',
          country: 'US',
          language: 'en',
        },
      })

      const putRes = await ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/projects/legacy-keywords/keywords',
        payload: { keywords: ['answer visibility software'] },
      })
      expect(putRes.statusCode).toBe(200)
      expect(putRes.json()).toMatchObject([{ keyword: 'answer visibility software' }])

      const queriesRes = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/legacy-keywords/queries' })
      expect(queriesRes.statusCode).toBe(200)
      expect(queriesRes.json()).toMatchObject([{ query: 'answer visibility software' }])

      const generatedRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/projects/legacy-keywords/keywords/generate',
        payload: { provider: 'gemini', count: 2 },
      })
      expect(generatedRes.statusCode).toBe(200)
      expect(generatedRes.json()).toEqual({ keywords: ['ai citation tracking'], provider: 'gemini' })
      expect(keywordGenerateResponseSchema.parse(generatedRes.json())).toEqual(generatedRes.json())
    } finally {
      await ctx.app.close()
      fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
    }
  })

  it('POST /api/v1/projects/:name/queries/generate returns provider suggestions', async () => {
    const ctx = buildApp({
      providerAdapters,
      onGenerateQueries: async (provider, count, project) => {
        expect(provider).toBe('gemini')
        expect(count).toBe(3)
        expect(project.domain).toBe('example.com')
        return ['answer visibility software', 'ai citation tracking']
      },
    })
    try {
      await ctx.app.ready()
      await ctx.app.inject({
        method: 'PUT',
        url: '/api/v1/projects/generator',
        payload: {
          displayName: 'Generator',
          canonicalDomain: 'example.com',
          country: 'US',
          language: 'en',
        },
      })

      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/projects/generator/queries/generate',
        payload: { provider: 'gemini', count: 3 },
      })

      expect(res.statusCode).toBe(200)
      expect(JSON.parse(res.payload)).toEqual({
        provider: 'gemini',
        queries: ['answer visibility software', 'ai citation tracking'],
      })
      expect(queryGenerateResponseSchema.parse(JSON.parse(res.payload))).toEqual(JSON.parse(res.payload))
    } finally {
      await ctx.app.close()
      fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
    }
  })

  it('POST /api/v1/projects/:name/competitors appends competitors idempotently', async () => {
    await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/competitor-append',
      payload: {
        displayName: 'Competitor Append',
        canonicalDomain: 'append.example.com',
        country: 'US',
        language: 'en',
      },
    })

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/competitor-append/competitors',
      payload: { competitors: ['rival.com', 'rival.com'] },
    })
    expect(first.statusCode).toBe(200)
    expect(JSON.parse(first.payload).map((row: { domain: string }) => row.domain)).toEqual(['rival.com'])

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/competitor-append/competitors',
      payload: { competitors: ['rival.com', 'other-rival.com'] },
    })
    expect(second.statusCode).toBe(200)
    expect(JSON.parse(second.payload).map((row: { domain: string }) => row.domain).sort()).toEqual([
      'other-rival.com',
      'rival.com',
    ])
  })

  it('POST /api/v1/projects/:name/competitors strips subdomains and dedupes', async () => {
    await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/competitor-normalize',
      payload: {
        displayName: 'Competitor Normalize',
        canonicalDomain: 'normalize.example.com',
        country: 'US',
        language: 'en',
      },
    })

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/competitor-normalize/competitors',
      payload: {
        competitors: [
          'offers.quotebird.test',
          'https://www.Quotebird.test/pricing',
          'app.acme.io',
        ],
      },
    })
    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.payload).map((row: { domain: string }) => row.domain).sort()).toEqual([
      'acme.io',
      'quotebird.test',
    ])
  })

  it('DELETE /api/v1/projects/:name/competitors normalizes the request before matching', async () => {
    await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/competitor-delete-normalized',
      payload: {
        displayName: 'Competitor Delete Normalized',
        canonicalDomain: 'delete-normalized.example.com',
        country: 'US',
        language: 'en',
      },
    })
    await app.inject({
      method: 'POST',
      url: '/api/v1/projects/competitor-delete-normalized/competitors',
      payload: { competitors: ['offers.quotebird.test'] },
    })

    // Caller passes the original subdomain form; server normalizes and finds
    // the stored `quotebird.test` row.
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/competitor-delete-normalized/competitors',
      payload: { competitors: ['offers.quotebird.test'] },
    })

    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.payload)).toEqual([])
  })

  it('DELETE /api/v1/projects/:name/competitors removes specific competitors', async () => {
    await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/competitor-delete',
      payload: {
        displayName: 'Competitor Delete',
        canonicalDomain: 'delete.example.com',
        country: 'US',
        language: 'en',
      },
    })
    await app.inject({
      method: 'POST',
      url: '/api/v1/projects/competitor-delete/competitors',
      payload: { competitors: ['rival.com', 'other-rival.com'] },
    })

    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/competitor-delete/competitors',
      payload: { competitors: ['rival.com', 'missing-rival.com'] },
    })

    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.payload).map((row: { domain: string }) => row.domain)).toEqual(['other-rival.com'])
  })

  it('DELETE /api/v1/projects/:name/competitors/:id removes one competitor by id', async () => {
    await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/competitor-delete-by-id',
      payload: {
        displayName: 'Competitor Delete By ID',
        canonicalDomain: 'delete-by-id.example.com',
        country: 'US',
        language: 'en',
      },
    })
    const append = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/competitor-delete-by-id/competitors',
      payload: { competitors: ['rival.com', 'other-rival.com'] },
    })
    const rows = JSON.parse(append.payload) as Array<{ id: string; domain: string }>
    const rival = rows.find(row => row.domain === 'rival.com')
    expect(rival).toBeDefined()
    if (!rival) throw new Error('Expected rival.com competitor')

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/competitor-delete-by-id/competitors/${rival.id}`,
    })

    expect(res.statusCode).toBe(204)

    const remaining = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/competitor-delete-by-id/competitors',
    })
    expect(JSON.parse(remaining.payload).map((row: { domain: string }) => row.domain)).toEqual(['other-rival.com'])
  })

  it('DELETE /api/v1/projects/:name/competitors/:id returns 404 for an unknown competitor id', async () => {
    await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/competitor-delete-missing-id',
      payload: {
        displayName: 'Competitor Delete Missing ID',
        canonicalDomain: 'delete-missing-id.example.com',
        country: 'US',
        language: 'en',
      },
    })

    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/competitor-delete-missing-id/competitors/${crypto.randomUUID()}`,
    })

    expect(res.statusCode).toBe(404)
  })

  it('POST /api/v1/projects/:name/runs triggers a run', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/my-site/runs',
      payload: {},
    })
    expect(res.statusCode).toBe(201)
    const body = JSON.parse(res.payload)
    expect(body.status).toBe('queued')
    expect(body.kind).toBe('answer-visibility')
  })

  it('POST /api/v1/projects/:name/runs rejects duplicate active run', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/my-site/runs',
      payload: {},
    })
    expect(res.statusCode).toBe(409)
  })

  it('POST /api/v1/projects/:name/runs rejects non-manual trigger metadata', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/my-site/runs',
      payload: { trigger: 'scheduled' },
    })

    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.payload)
    expect(body.error.code).toBe('VALIDATION_ERROR')
    expect(body.error.message).toBe('Invalid run trigger request')
  })

  it('GET /api/v1/projects/:name/runs respects the limit query', async () => {
    const project = db.select().from(projects).all().find(row => row.name === 'my-site')
    expect(project).toBeDefined()

    const olderRunId = crypto.randomUUID()
    const latestRunId = crypto.randomUUID()
    const olderCreatedAt = new Date(Date.now() + 10_000).toISOString()
    const latestCreatedAt = new Date(Date.now() + 20_000).toISOString()

    db.insert(runs).values([
      {
        id: olderRunId,
        projectId: project!.id,
        status: 'completed',
        createdAt: olderCreatedAt,
        finishedAt: olderCreatedAt,
      },
      {
        id: latestRunId,
        projectId: project!.id,
        status: 'completed',
        createdAt: latestCreatedAt,
        finishedAt: latestCreatedAt,
      },
    ]).run()

    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/my-site/runs?limit=2' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload) as Array<{ id: string }>
    expect(body.map(run => run.id)).toEqual([olderRunId, latestRunId])
  })

  it('PUT /api/v1/projects/:name/schedule accepts any provider name string (validated at runtime)', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/my-site/schedule',
      payload: {
        preset: 'daily',
        providers: ['bogus-provider'],
      },
    })

    // Provider names are now validated at runtime against registered adapters,
    // not at schema level, so this should succeed
    expect(res.statusCode).toBe(201)
  })

  it('GET /api/v1/projects/:name/history returns audit log', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/my-site/history' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body).toBeInstanceOf(Array)
    expect(body.length).toBeGreaterThan(0)
    expect(body[0]).toHaveProperty('userAgent')
    expect(body[0]).toHaveProperty('actorSession')

    const limited = await app.inject({ method: 'GET', url: '/api/v1/projects/my-site/history?limit=1' })
    expect(limited.statusCode).toBe(200)
    expect(JSON.parse(limited.payload)).toHaveLength(1)

    const action = body[0]!.action
    const filtered = await app.inject({ method: 'GET', url: `/api/v1/projects/my-site/history?action=${encodeURIComponent(action)}` })
    expect(filtered.statusCode).toBe(200)
    expect((JSON.parse(filtered.payload) as Array<{ action: string }>).every((entry) => entry.action === action)).toBe(true)
  })

  it('run detail and project snapshot history expose separated competitor signals', async () => {
    const projectId = crypto.randomUUID()
    const queryId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const now = new Date(Date.now() + 30_000).toISOString()

    db.insert(projects).values({
      id: projectId,
      name: 'snapshot-history-project',
      displayName: 'Snapshot History Project',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      providers: [],
      createdAt: now,
      updatedAt: now,
    }).run()

    db.insert(queries).values({
      id: queryId,
      projectId,
      query: 'best example software',
      createdAt: now,
    }).run()

    db.insert(competitors).values([
      {
        id: crypto.randomUUID(),
        projectId,
        domain: 'mentioned-rival.com',
        createdAt: now,
      },
      {
        id: crypto.randomUUID(),
        projectId,
        domain: 'cited-rival.com',
        createdAt: now,
      },
    ]).run()

    db.insert(runs).values({
      id: runId,
      projectId,
      status: 'completed',
      createdAt: now,
      finishedAt: now,
    }).run()

    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId,
      queryId,
      provider: 'gemini',
      citationState: 'not-cited',
      answerText: '1. Mentioned Rival - strong reviews',
      citedDomains: [],
      citedUrls: ['https://publisher.example/guides/answer'],
      captureStatus: 'complete',
      sourceCount: 1,
      resolvedCount: 1,
      captureVersion: 1,
      competitorOverlap: ['mentioned-rival.com', 'cited-rival.com'],
      recommendedCompetitors: ['Downtown Smiles'],
      rawResponse: JSON.stringify({
        groundingSources: [{ uri: 'https://cited-rival.com/review' }],
        searchQueries: [],
        retrievedSources: [
          { uri: 'https://read-only.example/listing', title: 'Listing', kind: 'search-result', query: 'best dentist' },
          { uri: 'https://cited-rival.com/review', title: '', kind: 'page-read', query: null },
        ],
      }),
      createdAt: now,
    }).run()

    const runRes = await app.inject({ method: 'GET', url: `/api/v1/runs/${runId}` })
    expect(runRes.statusCode).toBe(200)
    const runBody = JSON.parse(runRes.payload) as {
      snapshots: Array<{
        recommendedCompetitors: string[]
        answerMentioned?: boolean
        visibilityState?: string
        citedUrls?: string[] | null
        captureStatus?: string | null
        sourceCount?: number | null
        resolvedCount?: number | null
        captureVersion?: number | null
        competitorOverlap: string[]
        citedCompetitorDomains: string[]
        mentionedCompetitorDomains: string[]
      }>
    }
    expect(runBody.snapshots[0]?.recommendedCompetitors).toEqual(['Downtown Smiles'])
    // Retrieved pages ride along unchanged and never feed the citation fields.
    expect((runBody.snapshots[0] as { retrievedSources?: unknown }).retrievedSources).toEqual([
      { uri: 'https://read-only.example/listing', title: 'Listing', kind: 'search-result', query: 'best dentist' },
      { uri: 'https://cited-rival.com/review', title: '', kind: 'page-read', query: null },
    ])
    expect(runBody.snapshots[0]?.citedUrls).not.toContain('https://read-only.example/listing')
    expect(runBody.snapshots[0]?.answerMentioned).toBe(false)
    expect(runBody.snapshots[0]?.visibilityState).toBe('not-visible')
    expect(runBody.snapshots[0]?.citedUrls).toEqual(['https://publisher.example/guides/answer'])
    expect(runBody.snapshots[0]?.captureStatus).toBe('complete')
    expect(runBody.snapshots[0]?.sourceCount).toBe(1)
    expect(runBody.snapshots[0]?.resolvedCount).toBe(1)
    expect(runBody.snapshots[0]?.captureVersion).toBe(1)
    expect(runBody.snapshots[0]).toMatchObject({
      competitorOverlap: ['mentioned-rival.com', 'cited-rival.com'],
      citedCompetitorDomains: ['cited-rival.com'],
      mentionedCompetitorDomains: ['mentioned-rival.com'],
    })

    const historyRes = await app.inject({ method: 'GET', url: '/api/v1/projects/snapshot-history-project/snapshots' })
    expect(historyRes.statusCode).toBe(200)
    const historyBody = JSON.parse(historyRes.payload) as {
      snapshots: Array<{
        recommendedCompetitors: string[]
        answerMentioned?: boolean
        visibilityState?: string
        citedUrls?: string[] | null
        captureStatus?: string | null
        sourceCount?: number | null
        resolvedCount?: number | null
        captureVersion?: number | null
        competitorOverlap: string[]
        citedCompetitorDomains: string[]
        mentionedCompetitorDomains: string[]
      }>
    }
    expect(historyBody.snapshots[0]?.recommendedCompetitors).toEqual(['Downtown Smiles'])
    expect(historyBody.snapshots[0]?.answerMentioned).toBe(false)
    expect(historyBody.snapshots[0]?.visibilityState).toBe('not-visible')
    expect(historyBody.snapshots[0]?.citedUrls).toEqual(['https://publisher.example/guides/answer'])
    expect(historyBody.snapshots[0]?.captureStatus).toBe('complete')
    expect(historyBody.snapshots[0]?.sourceCount).toBe(1)
    expect(historyBody.snapshots[0]?.resolvedCount).toBe(1)
    expect(historyBody.snapshots[0]?.captureVersion).toBe(1)
    expect(historyBody.snapshots[0]).toMatchObject({
      competitorOverlap: ['mentioned-rival.com', 'cited-rival.com'],
      citedCompetitorDomains: ['cited-rival.com'],
      mentionedCompetitorDomains: ['mentioned-rival.com'],
    })

    const legacyRunId = crypto.randomUUID()
    db.insert(runs).values({ id: legacyRunId, projectId, status: 'completed', createdAt: now, finishedAt: now }).run()
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId: legacyRunId, queryId, provider: 'gemini', citationState: 'not-cited',
      answerText: 'Legacy snapshot.', citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: now,
    }).run()
    const legacyRes = await app.inject({ method: 'GET', url: `/api/v1/runs/${legacyRunId}` })
    expect(legacyRes.statusCode).toBe(200)
    const legacy = JSON.parse(legacyRes.payload) as { snapshots: Array<{
      citedUrls: string[] | null; captureStatus: string | null; sourceCount: number | null; resolvedCount: number | null; captureVersion: number | null
    }> }
    expect(legacy.snapshots[0]).toMatchObject({
      citedUrls: null, captureStatus: null, sourceCount: null, resolvedCount: null, captureVersion: null,
    })
    const legacyHistory = (await app.inject({ method: 'GET', url: '/api/v1/projects/snapshot-history-project/snapshots' })).json() as {
      snapshots: Array<{ runId: string; citedUrls: string[] | null; captureStatus: string | null; sourceCount: number | null; resolvedCount: number | null; captureVersion: number | null }>
    }
    expect(legacyHistory.snapshots.find((snapshot) => snapshot.runId === legacyRunId)).toMatchObject({
      citedUrls: null, captureStatus: null, sourceCount: null, resolvedCount: null, captureVersion: null,
    })
  })

  it('GET /api/v1/projects/:name/snapshots paginates and filters location in SQL with exact total and deterministic order', async () => {
    const projectId = crypto.randomUUID()
    const queryId = crypto.randomUUID()
    const realRunId = crypto.randomUUID()
    const probeRunId = crypto.randomUUID()
    const t1 = '2026-09-01T00:00:01.000Z'
    const t2 = '2026-09-01T00:00:02.000Z'

    db.insert(projects).values({
      id: projectId, name: 'snapshot-paging-project', displayName: 'Paging Co',
      canonicalDomain: 'paging.example', country: 'US', language: 'en',
      providers: [], createdAt: t1, updatedAt: t1,
    }).run()
    db.insert(queries).values({ id: queryId, projectId, query: 'best paging', createdAt: t1 }).run()
    db.insert(runs).values([
      { id: realRunId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: t1, finishedAt: t1 },
      { id: probeRunId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'probe', createdAt: t2, finishedAt: t2 },
    ]).run()
    db.insert(querySnapshots).values([
      { id: 'snap-a', runId: realRunId, queryId, provider: 'openai', citationState: 'cited', answerMentioned: true, location: 'florida', answerText: 'Paging Co is great.', citedDomains: ['paging.example'], competitorOverlap: [], recommendedCompetitors: [], createdAt: t1 },
      { id: 'snap-b', runId: realRunId, queryId, provider: 'gemini', citationState: 'not-cited', answerMentioned: false, location: 'florida', answerText: 'Other brands.', citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: t2 },
      { id: 'snap-c', runId: realRunId, queryId, provider: 'claude', citationState: 'cited', answerMentioned: true, location: 'florida', answerText: 'Paging Co leads.', citedDomains: ['paging.example'], competitorOverlap: [], recommendedCompetitors: [], createdAt: t2 },
      { id: 'snap-null', runId: realRunId, queryId, provider: 'openai', citationState: 'not-cited', answerMentioned: false, location: null, answerText: 'No location.', citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: t1 },
      { id: 'snap-probe', runId: probeRunId, queryId, provider: 'openai', citationState: 'cited', answerMentioned: true, location: 'florida', answerText: 'Probe row.', citedDomains: ['paging.example'], competitorOverlap: [], recommendedCompetitors: [], createdAt: t2 },
    ]).run()

    const page1 = (await app.inject({ method: 'GET', url: '/api/v1/projects/snapshot-paging-project/snapshots?location=florida&limit=2&offset=0' })).json() as {
      snapshots: Array<{ id: string }>; total: number
    }
    expect(page1.total).toBe(3)
    expect(page1.snapshots.map(s => s.id)).toEqual(['snap-c', 'snap-b'])

    const page2 = (await app.inject({ method: 'GET', url: '/api/v1/projects/snapshot-paging-project/snapshots?location=florida&limit=2&offset=2' })).json() as {
      snapshots: Array<{ id: string }>; total: number
    }
    expect(page2.total).toBe(3)
    expect(page2.snapshots.map(s => s.id)).toEqual(['snap-a'])

    const nullLoc = (await app.inject({ method: 'GET', url: '/api/v1/projects/snapshot-paging-project/snapshots?location=&limit=0.5&offset=1x' })).json() as {
      snapshots: Array<{ id: string; location: string | null }>; total: number
    }
    expect(nullLoc.total).toBe(1)
    expect(nullLoc.snapshots.map(s => s.id)).toEqual(['snap-null'])

    const zeroLimit = (await app.inject({ method: 'GET', url: '/api/v1/projects/snapshot-paging-project/snapshots?limit=0' })).json() as {
      snapshots: Array<{ id: string }>; total: number
    }
    expect(zeroLimit.total).toBe(4)
    expect(zeroLimit.snapshots).toEqual([])
  })

  it('project timeline combines runs by query but compares provider and model answers within each location', async () => {
    const projectId = crypto.randomUUID()
    const queryId = crypto.randomUUID()
    const run1Id = crypto.randomUUID()
    const run2Id = crypto.randomUUID()
    const run1At = '2026-01-01T00:00:00.000Z'
    const run2At = '2026-01-02T00:00:00.000Z'

    db.insert(projects).values({
      id: projectId,
      name: 'timeline-visibility-project',
      displayName: 'Timeline Visibility Project',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      providers: [],
      createdAt: run1At,
      updatedAt: run1At,
    }).run()

    db.insert(queries).values({
      id: queryId,
      projectId,
      query: 'best example tooling',
      createdAt: run1At,
    }).run()

    db.insert(runs).values([
      {
        id: run1Id,
        projectId,
        status: 'completed',
        createdAt: run1At,
        finishedAt: run1At,
      },
      {
        id: run2Id,
        projectId,
        status: 'completed',
        createdAt: run2At,
        finishedAt: run2At,
      },
    ]).run()

    const answer = { queryId, provider: 'gemini', model: 'flash' }
    db.insert(querySnapshots).values([
      {
        ...answer, id: crypto.randomUUID(), runId: run1Id,
        citationState: 'not-cited',
        answerMentioned: false,
        answerText: 'Here are several vendors to consider.',
        citedDomains: [],
        competitorOverlap: [],
        recommendedCompetitors: [],
        rawResponse: '{"groundingSources":[],"searchQueries":[]}',
        // A fill can write an older sweep after the newer sweep has finished.
        createdAt: '2026-01-03T00:00:00.000Z',
      },
      {
        ...answer, id: crypto.randomUUID(), runId: run1Id, location: 'florida',
        citationState: 'not-cited', answerMentioned: false, createdAt: '2026-01-03T00:00:01.000Z',
      },
      {
        ...answer, id: crypto.randomUUID(), runId: run2Id,
        citationState: 'not-cited',
        answerMentioned: true,
        answerText: 'Example.com is one of the vendors to consider.',
        citedDomains: ['example.com'],
        competitorOverlap: [],
        recommendedCompetitors: [],
        rawResponse: '{"groundingSources":[],"searchQueries":[]}',
        createdAt: run2At,
      },
      {
        ...answer, id: crypto.randomUUID(), runId: run2Id, location: 'michigan',
        citationState: 'cited', citedDomains: ['example.com'], answerMentioned: true, createdAt: '2026-01-02T00:00:01.000Z',
      },
      {
        ...answer, id: crypto.randomUUID(), runId: run2Id, location: 'florida',
        citationState: 'not-cited', answerMentioned: false, createdAt: '2026-01-02T00:00:02.000Z',
      },
      {
        id: crypto.randomUUID(), queryId, runId: run1Id, provider: 'cdp:chatgpt', model: null,
        citationState: 'not-cited', answerMentioned: false, createdAt: '2026-01-03T00:00:00.000Z',
      },
      {
        id: crypto.randomUUID(), queryId, runId: run2Id, provider: 'cdp:chatgpt', model: 'unknown',
        citationState: 'not-cited', answerMentioned: false, createdAt: run2At,
      },
    ]).run()

    const url = '/api/v1/projects/timeline-visibility-project/timeline'
    const malformed = await app.inject({ method: 'GET', url: url + '?limit=1x' })
    expect(malformed.statusCode).toBe(400)
    expect(malformed.json().error.code).toBe('VALIDATION_ERROR')
    const res = await app.inject({ method: 'GET', url })
    expect(res.statusCode).toBe(200)
    const named = encodeURIComponent(JSON.stringify(['cdp:chatgpt', 'unknown']))
    const byLocation = [
      { runId: run1Id, location: null, transition: 'new', mentionTransition: 'new' },
      { runId: run1Id, location: 'florida', transition: 'new', mentionTransition: 'new' },
      { runId: run2Id, location: null, transition: 'not-cited', mentionTransition: 'emerging', answerMentioned: true, visibilityState: 'visible', visibilityTransition: 'emerging' },
      { runId: run2Id, location: 'michigan', transition: 'new', mentionTransition: 'new' },
      { runId: run2Id, location: 'florida', transition: 'not-cited', mentionTransition: 'not-mentioned', visibilityTransition: 'not-visible' },
    ]
    expect(res.json()).toMatchObject([{
      runs: [
        { runId: run1Id, answerMentioned: false, visibilityState: 'not-visible', visibilityTransition: 'new', transition: 'new' },
        { runId: run2Id, answerMentioned: true, visibilityState: 'visible', visibilityTransition: 'emerging', transition: 'emerging' },
      ],
      providerRuns: { gemini: byLocation },
      modelRuns: {
        'gemini:flash': byLocation,
        'cdp:chatgpt:unknown': [{ runId: run1Id, transition: 'new' }],
        [named]: [{ runId: run2Id, transition: 'new' }],
      },
      modelRunIdentities: {
        'cdp:chatgpt:unknown': { provider: 'cdp:chatgpt', model: null },
        [named]: { provider: 'cdp:chatgpt', model: 'unknown' },
      },
    }])

    const limitedRes = await app.inject({ method: 'GET', url: '/api/v1/projects/timeline-visibility-project/timeline?limit=1' })
    expect(limitedRes.statusCode).toBe(200)
    const limitedBody = JSON.parse(limitedRes.payload) as Array<{ runs: Array<{ runId: string }> }>
    expect(limitedBody[0]?.runs).toHaveLength(1)
    expect(limitedBody[0]?.runs[0]?.runId).toBe(run2Id)
  })

  it('GET /api/v1/projects/:name/timeline?location=X returns only that location, and an answer that ignored its location is compared at its run\'s location', async () => {
    const projectId = crypto.randomUUID()
    const queryId = crypto.randomUUID()
    const sharedCreatedAt = new Date(Date.now() + 60_000).toISOString()

    db.insert(projects).values({
      id: projectId,
      name: 'timeline-location-project',
      displayName: 'Timeline Location Project',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      providers: [],
      createdAt: sharedCreatedAt,
      updatedAt: sharedCreatedAt,
    }).run()

    db.insert(queries).values({
      id: queryId,
      projectId,
      query: 'polyurea roof coating',
      createdAt: sharedCreatedAt,
    }).run()

    // Three checks of two locations: one run per location, all with the check's
    // time. A run that asked from no location falls between the first two.
    const run = (location: string | null, createdAt: string) => ({
      id: crypto.randomUUID(), projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual',
      location, createdAt, finishedAt: createdAt,
    })
    const checks = ['2026-05-04T00:00:00.000Z', '2026-05-18T00:00:00.000Z', sharedCreatedAt]
    const bay = checks.map(createdAt => run('cobalt-bay', createdAt))
    const ridge = checks.map(createdAt => run('amber-ridge', createdAt))
    const unlocated = run(null, '2026-05-11T00:00:00.000Z')
    db.insert(runs).values([...bay, ...ridge, unlocated]).run()

    const named = { citationState: 'cited', answerMentioned: true, citedDomains: ['example.com'] }
    const absent = { citationState: 'not-cited', answerMentioned: false, citedDomains: [] }
    const answer = (asked: typeof unlocated, provider: string, model: string, signals: typeof named) => ({
      id: crypto.randomUUID(), runId: asked.id, queryId, provider, model, ...signals,
      location: asked.location, rawResponse: '{}', createdAt: asked.createdAt,
    })
    // The runner saves an answer without a location when its engine ignored the one it was asked from.
    const ignored = (asked: typeof unlocated, provider: string, model: string, signals: typeof named) => ({
      ...answer(asked, provider, model, signals), location: null, supportedContext: { status: 'ignored' as const },
    })
    const routed = ['openrouter:acme/scout-1', 'acme/scout-1'] as const
    const searched = ['openai', 'gpt-test'] as const
    db.insert(querySnapshots).values([
      ...bay.flatMap(asked => [answer(asked, 'gemini', 'flash', named), ignored(asked, ...routed, named)]),
      ...ridge.flatMap(asked => [answer(asked, 'gemini', 'flash', absent), ignored(asked, ...routed, absent)]),
      answer(unlocated, ...routed, absent),
      // Two merged spellings leave a run with two answers from one engine, and
      // only one of them used the location. Fixed IDs put the answer naming
      // the project first at one location and last at the other.
      { ...ignored(bay[0]!, ...searched, named), id: 'merged-1' },
      { ...answer(bay[0]!, ...searched, absent), id: 'merged-2' },
      ignored(bay[1]!, ...searched, { ...absent, answerMentioned: true }),
      { ...answer(ridge[0]!, ...searched, absent), id: 'merged-3' },
      { ...ignored(ridge[0]!, ...searched, named), id: 'merged-4' },
      ignored(ridge[1]!, ...searched, named),
    ]).run()

    type Point = { runId: string; location: string | null; transition: string; mentionTransition: string }
    const readTimeline = async (search: string) => {
      const res = await app.inject({ method: 'GET', url: '/api/v1/projects/timeline-location-project/timeline' + search })
      expect(res.statusCode).toBe(200)
      const [entry] = res.json() as Array<{ runs: Point[]; providerRuns: Record<string, Point[]>; modelRuns: Record<string, Point[]> }>
      return entry!
    }

    const filtered = await readTimeline('?location=cobalt-bay')
    expect(filtered.runs.map(point => point.runId)).toEqual(bay.map(asked => asked.id))
    // Every series holds the answers that used that location, and no others.
    const locations = (points: Point[]) => points.map(point => point.location)
    expect(locations(filtered.runs)).toEqual(['cobalt-bay', 'cobalt-bay', 'cobalt-bay'])
    expect(Object.fromEntries(Object.entries(filtered.providerRuns).map(([engine, points]) => [engine, locations(points)])))
      .toEqual({ gemini: ['cobalt-bay', 'cobalt-bay', 'cobalt-bay'], openai: ['cobalt-bay'] })

    const { runs: combined, providerRuns, modelRuns } = await readTimeline('')
    const marks = (points: Point[], asked: Array<{ id: string }>) => points.filter(point => asked.some(({ id }) => id === point.runId))
      .map(point => [point.location, point.transition, point.mentionTransition])
    // Nothing changed at either location, so only its first check is new.
    for (const points of [providerRuns[routed[0]]!, modelRuns[routed.join(':')]!]) {
      expect(marks(points, bay)).toEqual([[null, 'new', 'new'], [null, 'cited', 'mentioned'], [null, 'cited', 'mentioned']])
      expect(marks(points, ridge)).toEqual([[null, 'new', 'new'], [null, 'not-cited', 'not-mentioned'], [null, 'not-cited', 'not-mentioned']])
      expect(marks(points, [unlocated])).toEqual([[null, 'new', 'new']])
    }
    // Each pair is one answer, cited and mentioned at the location one of them used.
    // The next check really loses the citation at one location and keeps it at the other.
    expect(marks(providerRuns.openai!, bay)).toEqual([['cobalt-bay', 'new', 'new'], [null, 'lost', 'mentioned']])
    expect(marks(providerRuns.openai!, ridge)).toEqual([['amber-ridge', 'new', 'new'], [null, 'cited', 'mentioned']])
    // The query itself keeps one history over every run.
    expect(combined.filter(point => point.transition === 'new')).toEqual([combined[0]])
    expect(combined).toHaveLength(7)
  })

  it('GET /api/v1/projects/:name/snapshots/diff includes visibility comparison fields', async () => {
    const projectId = crypto.randomUUID()
    const queryId = crypto.randomUUID()
    const run1Id = crypto.randomUUID()
    const run2Id = crypto.randomUUID()
    const run1At = new Date('2025-02-01T10:00:00.000Z').toISOString()
    const run2At = new Date('2025-02-02T10:00:00.000Z').toISOString()

    db.insert(projects).values({
      id: projectId,
      name: 'diff-visibility-project',
      displayName: 'Example',
      canonicalDomain: 'example.com',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      providers: [],
      createdAt: run1At,
      updatedAt: run1At,
    }).run()

    db.insert(queries).values({
      id: queryId,
      projectId,
      query: 'best example tooling',
      createdAt: run1At,
    }).run()

    db.insert(runs).values([
      {
        id: run1Id,
        projectId,
        status: 'completed',
        createdAt: run1At,
        finishedAt: run1At,
      },
      {
        id: run2Id,
        projectId,
        status: 'completed',
        createdAt: run2At,
        finishedAt: run2At,
      },
    ]).run()

    db.insert(querySnapshots).values([
      {
        id: crypto.randomUUID(),
        runId: run1Id,
        queryId,
        provider: 'gemini',
        citationState: 'not-cited',
        answerMentioned: false,
        answerText: 'Here are several vendors to consider.',
        citedDomains: [],
        competitorOverlap: [],
        recommendedCompetitors: [],
        rawResponse: '{"groundingSources":[],"searchQueries":[]}',
        createdAt: run1At,
      },
      {
        id: crypto.randomUUID(),
        runId: run2Id,
        queryId,
        provider: 'gemini',
        citationState: 'not-cited',
        answerMentioned: true,
        answerText: 'Example.com is one of the vendors to consider.',
        citedDomains: [],
        competitorOverlap: [],
        recommendedCompetitors: [],
        rawResponse: '{"groundingSources":[],"searchQueries":[]}',
        createdAt: run2At,
      },
      {
        id: crypto.randomUUID(),
        runId: run2Id,
        queryId,
        provider: 'openai',
        citationState: 'cited',
        answerMentioned: false,
        answerText: 'Here are several vendors to consider.',
        citedDomains: ['example.com'],
        competitorOverlap: [],
        recommendedCompetitors: [],
        rawResponse: '{"groundingSources":[],"searchQueries":[]}',
        createdAt: run2At,
      },
    ]).run()

    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/diff-visibility-project/snapshots/diff?run1=${run1Id}&run2=${run2Id}`,
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload) as {
      diff: Array<{
        run1State: string | null
        run2State: string | null
        run1AnswerMentioned: boolean | null
        run2AnswerMentioned: boolean | null
        run1VisibilityState: string | null
        run2VisibilityState: string | null
        changed: boolean
        visibilityChanged: boolean
      }>
    }

    expect(body.diff).toEqual([
      expect.objectContaining({
        run1State: 'not-cited',
        run2State: 'cited',
        run1AnswerMentioned: false,
        run2AnswerMentioned: true,
        run1VisibilityState: 'not-visible',
        run2VisibilityState: 'visible',
        changed: true,
        visibilityChanged: true,
      }),
    ])
  })

  it('PUT /api/v1/projects/:name updates project settings', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/my-site',
      payload: {
        displayName: 'Updated Site',
        canonicalDomain: 'updated.com',
        ownedDomains: ['docs.updated.com', 'blog.updated.com'],
        country: 'GB',
        language: 'en-gb',
      },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.name).toBe('my-site')
    expect(body.displayName).toBe('Updated Site')
    expect(body.canonicalDomain).toBe('updated.com')
    expect(body.ownedDomains).toEqual(['docs.updated.com', 'blog.updated.com'])
    expect(body.country).toBe('GB')
    expect(body.language).toBe('en-gb')

    // Verify GET returns updated values
    const getRes = await app.inject({ method: 'GET', url: '/api/v1/projects/my-site' })
    expect(getRes.statusCode).toBe(200)
    const getBody = JSON.parse(getRes.payload)
    expect(getBody.displayName).toBe('Updated Site')
    expect(getBody.canonicalDomain).toBe('updated.com')
    expect(getBody.ownedDomains).toEqual(['docs.updated.com', 'blog.updated.com'])
    expect(getBody.country).toBe('GB')
    expect(getBody.language).toBe('en-gb')
  })

  it('PUT /api/v1/projects/:name with empty ownedDomains clears them', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/my-site',
      payload: {
        displayName: 'Updated Site',
        canonicalDomain: 'updated.com',
        ownedDomains: [],
        country: 'GB',
        language: 'en-gb',
      },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.ownedDomains).toEqual([])
  })

  it('PUT /api/v1/projects/:name without ownedDomains defaults to empty', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/my-site',
      payload: {
        displayName: 'Updated Site',
        canonicalDomain: 'updated.com',
        country: 'GB',
        language: 'en-gb',
      },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.ownedDomains).toEqual([])
  })

  it('PUT /api/v1/projects/:name rejects ownedDomains with empty string elements', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/my-site',
      payload: {
        displayName: 'My Site',
        canonicalDomain: 'example.com',
        ownedDomains: ['docs.example.com', ''],
        country: 'US',
        language: 'en',
      },
    })
    expect(res.statusCode).toBe(400)
  })

  it('PUT /api/v1/projects/:name preserves tags and providers when included', async () => {
    // Seed a project with tags and providers
    const createRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/metadata-test',
      payload: {
        displayName: 'Metadata Test',
        canonicalDomain: 'meta.example.com',
        country: 'US',
        language: 'en',
        tags: ['seo', 'ai'],
        providers: ['gemini', 'openai'],
      },
    })
    expect(createRes.statusCode).toBe(201)

    // Update only ownedDomains, passing tags and providers through (as the client now does)
    const updateRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/metadata-test',
      payload: {
        displayName: 'Metadata Test',
        canonicalDomain: 'meta.example.com',
        ownedDomains: ['docs.meta.example.com'],
        country: 'US',
        language: 'en',
        tags: ['seo', 'ai'],
        providers: ['gemini', 'openai'],
      },
    })
    expect(updateRes.statusCode).toBe(200)
    const body = JSON.parse(updateRes.payload)
    expect(body.ownedDomains).toEqual(['docs.meta.example.com'])
    expect(body.tags).toEqual(['seo', 'ai'])
    expect(body.providers).toEqual(['gemini', 'openai'])
  })

  // --- Location CRUD tests ---

  it('POST /api/v1/projects/:name/locations adds a location', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/my-site/locations',
      payload: {
        label: 'nyc',
        city: 'New York',
        region: 'New York',
        country: 'US',
        timezone: 'America/New_York',
      },
    })
    expect(res.statusCode).toBe(201)
    const body = JSON.parse(res.payload)
    expect(body.label).toBe('nyc')
    expect(body.city).toBe('New York')
    expect(body.timezone).toBe('America/New_York')
  })

  it('POST /api/v1/projects/:name/locations rejects duplicate label', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/my-site/locations',
      payload: {
        label: 'nyc',
        city: 'New York',
        region: 'New York',
        country: 'US',
      },
    })
    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.payload)
    expect(body.error.message).toMatch(/already exists/)
  })

  it('POST /api/v1/projects/:name/locations rejects invalid location data', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/my-site/locations',
      payload: {
        label: 'bad',
        city: 'Berlin',
        region: 'Berlin',
        country: 'DEU', // 3 chars, should be 2
      },
    })
    expect(res.statusCode).toBe(400)
  })

  it('GET /api/v1/projects/:name/locations lists locations and default', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/my-site/locations',
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.locations).toBeInstanceOf(Array)
    expect(body.locations).toHaveLength(1)
    expect(body.locations[0].label).toBe('nyc')
    expect(body.defaultLocation).toBeNull()
  })

  it('PUT /api/v1/projects/:name/locations/default sets the default location', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/my-site/locations/default',
      payload: { label: 'nyc' },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.defaultLocation).toBe('nyc')
    expect(projectDefaultLocationResponseSchema.parse(body)).toEqual(body)

    // Verify via GET locations
    const getRes = await app.inject({ method: 'GET', url: '/api/v1/projects/my-site/locations' })
    const getBody = JSON.parse(getRes.payload)
    expect(getBody.defaultLocation).toBe('nyc')
  })

  it('PUT /api/v1/projects/:name/locations/default rejects unknown label', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/my-site/locations/default',
      payload: { label: 'nonexistent' },
    })
    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.payload)
    expect(body.error.message).toMatch(/not found/)
  })

  it('PUT /api/v1/projects/:name/locations/default rejects missing label', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/my-site/locations/default',
      payload: {},
    })
    expect(res.statusCode).toBe(400)
  })

  it('POST /api/v1/projects/:name/locations adds a second location', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/my-site/locations',
      payload: {
        label: 'london',
        city: 'London',
        region: 'England',
        country: 'GB',
      },
    })
    expect(res.statusCode).toBe(201)
    expect(JSON.parse(res.payload).label).toBe('london')

    // Verify both exist
    const listRes = await app.inject({ method: 'GET', url: '/api/v1/projects/my-site/locations' })
    const listBody = JSON.parse(listRes.payload)
    expect(listBody.locations).toHaveLength(2)
  })

  it('DELETE /api/v1/projects/:name/locations/:label removes a location', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/my-site/locations/london',
    })
    expect(res.statusCode).toBe(204)

    // Verify removed
    const listRes = await app.inject({ method: 'GET', url: '/api/v1/projects/my-site/locations' })
    const listBody = JSON.parse(listRes.payload)
    expect(listBody.locations).toHaveLength(1)
    expect(listBody.locations[0].label).toBe('nyc')
  })

  it('DELETE /api/v1/projects/:name/locations/:label returns 400 for unknown label', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/my-site/locations/nonexistent',
    })
    expect(res.statusCode).toBe(400)
  })

  it('DELETE /api/v1/projects/:name/locations/:label clears default when removing default location', async () => {
    // Default is currently 'nyc' — remove it
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/my-site/locations/nyc',
    })
    expect(res.statusCode).toBe(204)

    // Verify default is cleared
    const listRes = await app.inject({ method: 'GET', url: '/api/v1/projects/my-site/locations' })
    const listBody = JSON.parse(listRes.payload)
    expect(listBody.locations).toHaveLength(0)
    expect(listBody.defaultLocation).toBeNull()
  })

  it('GET /api/v1/projects/:name includes locations in project response', async () => {
    // Add a location back for the project response test
    await app.inject({
      method: 'POST',
      url: '/api/v1/projects/my-site/locations',
      payload: { label: 'sf', city: 'San Francisco', region: 'California', country: 'US' },
    })

    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/my-site' })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload)
    expect(body.locations).toBeInstanceOf(Array)
    expect(body.locations).toHaveLength(1)
    expect(body.locations[0].label).toBe('sf')
  })

  it('POST /api/v1/projects/:name/locations returns 404 for unknown project', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/nonexistent/locations',
      payload: { label: 'test', city: 'Test', region: 'Test', country: 'US' },
    })
    expect(res.statusCode).toBe(404)
  })

  it('GET /api/v1/settings returns provider and google summaries', async () => {
    const settingsCtx = buildApp({
      providerSummary: [{ name: 'gemini', configured: true }],
      googleSettingsSummary: { configured: false },
    })
    const settingsApp = settingsCtx.app
    await settingsApp.ready()

    try {
      const res = await settingsApp.inject({ method: 'GET', url: '/api/v1/settings' })
      expect(res.statusCode).toBe(200)
      const body = JSON.parse(res.payload) as {
        providers: Array<{ name: string; configured: boolean }>
        google: { configured: boolean }
      }
      expect(body.providers).toEqual([{ name: 'gemini', configured: true }])
      expect(body.google).toEqual({ configured: false })
    } finally {
      await settingsApp.close()
      fs.rmSync(settingsCtx.tmpDir, { recursive: true, force: true })
    }
  })

  it('PUT /api/v1/settings/google updates Google OAuth config', async () => {
    let lastUpdate: { clientId: string; clientSecret: string } | null = null
    const settingsCtx = buildApp({
      googleSettingsSummary: { configured: false },
      onGoogleSettingsUpdate: (clientId, clientSecret) => {
        lastUpdate = { clientId, clientSecret }
        return { configured: true }
      },
    })
    const settingsApp = settingsCtx.app
    await settingsApp.ready()

    try {
      const res = await settingsApp.inject({
        method: 'PUT',
        url: '/api/v1/settings/google',
        payload: {
          clientId: 'google-client-id',
          clientSecret: 'google-client-secret',
        },
      })
      expect(res.statusCode).toBe(200)
      expect(lastUpdate).toEqual({
        clientId: 'google-client-id',
        clientSecret: 'google-client-secret',
      })
      expect(JSON.parse(res.payload)).toEqual({ configured: true })
    } finally {
      await settingsApp.close()
      fs.rmSync(settingsCtx.tmpDir, { recursive: true, force: true })
    }
  })

  it('PUT /api/v1/settings/bing takes a key, a whole OAuth client, or both', async () => {
    const saved: unknown[] = []
    const summary = { configured: true, oauth: { configured: true, redirectUri: 'http://canonry.localhost:4100/api/v1/bing/callback' } }
    const settingsCtx = buildApp({
      bingSettingsSummary: summary,
      onBingSettingsUpdate: (update) => {
        saved.push(update)
        return summary
      },
    })
    const put = (payload?: object) => settingsCtx.app.inject({ method: 'PUT', url: '/api/v1/settings/bing', payload })
    try {
      const key = { apiKey: 'bing-key' }
      const client = { clientId: 'bing-client-id', clientSecret: 'bing-client-secret' }
      const accepted = [key, client, { ...key, ...client }]
      for (const payload of accepted) {
        const res = await put(payload)
        expect(res.statusCode).toBe(200)
        expect(res.json()).toEqual(summary)
      }
      // Half a client would leave an instance that nobody can sign in with.
      for (const payload of [undefined, {}, { apiKey: '' }, { clientId: 'bing-client-id' }, { ...key, clientSecret: 'bing-client-secret' }]) {
        const res = await put(payload)
        expect(res.statusCode).toBe(400)
        expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: 'Supply apiKey, or clientId and clientSecret together.' } })
      }
      expect(saved).toEqual(accepted)
      expect((await settingsCtx.app.inject({ method: 'GET', url: '/api/v1/settings' })).json<{ bing: unknown }>().bing).toEqual(summary)
    } finally {
      await settingsCtx.app.close()
      fs.rmSync(settingsCtx.tmpDir, { recursive: true, force: true })
    }
  })
})
