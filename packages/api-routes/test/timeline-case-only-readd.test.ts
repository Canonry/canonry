import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { createClient, migrate, projects, queries as queriesTable, querySnapshots, runs } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import { buildQueryAttribution, resolveCurrentQuery } from '../src/visibility-attribution.js'

/**
 * A query removed and added back in another case is the same query: the
 * catalog dedups by `normalizeQueryText`, and topic membership is keyed on
 * it. The answers asked before the removal lost their `query_id` with the old
 * row and keep the old spelling; every history read must still attribute
 * them to the current query.
 */

describe('resolveCurrentQuery', () => {
  const current = [{ id: 'q-new', query: 'annual physical cost' }, { id: 'q-other', query: 'urgent care open now' }]
  const attribution = buildQueryAttribution(current)

  it('re-attaches an answer with no query_id by the normalized text of a tracked query', () => {
    expect(resolveCurrentQuery(attribution, { queryId: null, queryText: 'Annual Physical Cost' })?.id).toBe('q-new')
    expect(resolveCurrentQuery(attribution, { queryId: null, queryText: '  annual physical cost ' })?.id).toBe('q-new')
  })

  it('still prefers the query_id, and attributes nothing to a text no tracked query has', () => {
    expect(resolveCurrentQuery(attribution, { queryId: 'q-other', queryText: 'Annual Physical Cost' })?.id).toBe('q-other')
    expect(resolveCurrentQuery(attribution, { queryId: null, queryText: 'annual physical costs' })).toBeUndefined()
    expect(resolveCurrentQuery(attribution, { queryId: null, queryText: null })).toBeUndefined()
  })
})

describe('GET /projects/:name/timeline after a case-only re-add', () => {
  const dirs: string[] = []
  afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

  it('keeps the answers stored under the old spelling on the current query', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-timeline-case-'))
    dirs.push(tmpDir)
    const db = createClient(path.join(tmpDir, 'test.db'))
    migrate(db)
    const app = Fastify()
    app.register(apiRoutes, { db, skipAuth: true })
    const projectId = crypto.randomUUID()
    db.insert(projects).values({ id: projectId, name: 'case-readd', displayName: 'Case Readd', canonicalDomain: 'example.com', country: 'US', language: 'en', providers: ['openai'], locations: [], createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' }).run()
    // The current row, added back in lower case.
    const queryId = crypto.randomUUID()
    db.insert(queriesTable).values({ id: queryId, projectId, query: 'annual physical cost', createdAt: '2026-06-05T00:00:00.000Z' }).run()

    const snapshot = (runId: string, createdAt: string, ownQueryId: string | null, text: string) => db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId, queryId: ownQueryId, queryText: text, provider: 'openai', citationState: 'cited', answerMentioned: true,
      citedDomains: ['example.com'], competitorOverlap: [], recommendedCompetitors: [], answerText: 'An answer.', rawResponse: '{}', createdAt,
    }).run()
    const run = (createdAt: string) => {
      const id = crypto.randomUUID()
      db.insert(runs).values({ id, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt, finishedAt: createdAt }).run()
      return id
    }
    // Asked before the removal: no query_id, the old spelling.
    const before = run('2026-06-01T10:00:00.000Z')
    snapshot(before, '2026-06-01T10:05:00.000Z', null, 'Annual Physical Cost')
    const after = run('2026-06-08T10:00:00.000Z')
    snapshot(after, '2026-06-08T10:05:00.000Z', queryId, 'annual physical cost')

    const res = await app.inject({ method: 'GET', url: '/api/v1/projects/case-readd/timeline' })
    expect(res.statusCode).toBe(200)
    const body = res.json() as Array<{ query: string; runs: Array<{ runId: string }> }>
    expect(body).toHaveLength(1)
    expect(body[0]!.query).toBe('annual physical cost')
    expect(body[0]!.runs.map(entry => entry.runId).sort()).toEqual([before, after].sort())
    await app.close()
  })
})
