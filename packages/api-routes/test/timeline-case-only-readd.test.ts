import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, queries as queriesTable, querySnapshots, runs } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import { buildQueryAttribution, resolveCurrentQuery } from '../src/visibility-attribution.js'

/**
 * A query removed and added back in another case is the same query: topic
 * membership is keyed by `normalizeQueryText`. The answers asked before the
 * removal lost their `query_id` with the old row and keep the old spelling;
 * every history read must still attribute them to the current query.
 *
 * A project can also track two spellings at once ("Root canal" and "root
 * canal": the queries table is unique on the exact text). An answer stored
 * under either keeps to the query with exactly its text, and an answer whose
 * text matches both only with case ignored is attributed to neither.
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

  it('keeps an answer with the query of exactly its text when two tracked queries differ only in case', () => {
    const twoSpellings = buildQueryAttribution([{ id: 'q-upper', query: 'Root canal' }, { id: 'q-lower', query: 'root canal' }])
    expect(resolveCurrentQuery(twoSpellings, { queryId: null, queryText: 'Root canal' })?.id).toBe('q-upper')
    expect(resolveCurrentQuery(twoSpellings, { queryId: null, queryText: 'root canal' })?.id).toBe('q-lower')
    // Matches both with case ignored: neither query takes it.
    expect(resolveCurrentQuery(twoSpellings, { queryId: null, queryText: 'ROOT CANAL' })).toBeUndefined()
    expect(resolveCurrentQuery(twoSpellings, { queryId: null, queryText: ' root canal' })).toBeUndefined()
    // A query_id that is no longer tracked falls back to the text like a missing one.
    expect(resolveCurrentQuery(twoSpellings, { queryId: 'q-gone', queryText: 'root canal' })?.id).toBe('q-lower')
    expect(resolveCurrentQuery(twoSpellings, { queryId: 'q-upper', queryText: 'root canal' })?.id).toBe('q-upper')
  })
})

describe('GET /projects/:name/timeline after a case-only re-add', () => {
  const dirs: string[] = []
  afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }) })

  it('keeps the answers stored under the old spelling on the current query', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-timeline-case-'))
    dirs.push(tmpDir)
    const db = createTestDatabase(path.join(tmpDir, 'test.db'))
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

    // Track a second spelling of another query: each spelling keeps its own
    // detached answers, and one that matches both only by case is in neither.
    const upperId = crypto.randomUUID()
    const lowerId = crypto.randomUUID()
    db.insert(queriesTable).values({ id: upperId, projectId, query: 'Root canal', createdAt: '2026-06-05T00:00:00.000Z' }).run()
    db.insert(queriesTable).values({ id: lowerId, projectId, query: 'root canal', createdAt: '2026-06-05T00:00:00.000Z' }).run()
    const upperRun = run('2026-06-02T10:00:00.000Z')
    snapshot(upperRun, '2026-06-02T10:05:00.000Z', null, 'Root canal')
    const lowerRun = run('2026-06-03T10:00:00.000Z')
    snapshot(lowerRun, '2026-06-03T10:05:00.000Z', null, 'root canal')
    const ambiguousRun = run('2026-06-04T10:00:00.000Z')
    snapshot(ambiguousRun, '2026-06-04T10:05:00.000Z', null, 'ROOT CANAL')

    const both = (await app.inject({ method: 'GET', url: '/api/v1/projects/case-readd/timeline' })).json() as Array<{ query: string; runs: Array<{ runId: string }> }>
    const runsOf = (query: string) => both.find(entry => entry.query === query)!.runs.map(entry => entry.runId)
    expect(both.map(entry => entry.query).sort()).toEqual(['Root canal', 'annual physical cost', 'root canal'].sort())
    expect(runsOf('Root canal')).toEqual([upperRun])
    expect(runsOf('root canal')).toEqual([lowerRun])
    expect(both.flatMap(entry => entry.runs.map(r => r.runId))).not.toContain(ambiguousRun)
    await app.close()
  })
})
