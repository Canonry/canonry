import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, queries, querySnapshots, runs, type DatabaseClient } from '@canonry/canonry-db'
import { apiRoutes, type OutcomeTelemetryEvent } from '../src/index.js'
import { featureOutcomes } from './feature-outcome-capture.js'
import { parseCsvRecords, resultsExportDtoSchema, type AnswerEvidence } from '@canonry/canonry-contracts'

interface ResultExportResponse {
  schemaVersion: string
  generatedAt: string
  project: { id: string; name: string; displayName: string; canonicalDomain: string }
  filters: { since: string | null; until: string | null; includeProbes: boolean }
  recordCount: number
  records: Array<{
    runId: string
    runStatus: string
    runTrigger: string
    queryId: string | null
    query: string | null
    citationState: string
    cited: boolean
    answerMentioned: boolean | null
    mentionState: string | null
    mentionIdentity: string | null
    wrongSubjectTargetKeys: string[]
    citedUrls: string[] | null
    captureStatus: string | null
    sourceCount: number | null
    resolvedCount: number | null
    captureVersion: number | null
    answerText: string | null
    groundingSources: Array<{ uri: string; title: string }>
    searchQueries: string[]
    answerEvidence?: AnswerEvidence | null
  }>
}

interface Ctx {
  app: ReturnType<typeof Fastify>
  db: DatabaseClient
  tmpDir: string
  projectId: string
  runIds: { completed: string; partial: string; archived: string; probe: string }
  outcomes: OutcomeTelemetryEvent[]
}

function insertRun(
  db: DatabaseClient,
  projectId: string,
  values: { createdAt: string; status?: 'completed' | 'partial' | 'failed'; trigger?: 'manual' | 'probe'; kind?: 'answer-visibility' | 'site-audit' },
): string {
  const id = crypto.randomUUID()
  db.insert(runs).values({
    id,
    projectId,
    kind: values.kind ?? 'answer-visibility',
    status: values.status ?? 'completed',
    trigger: values.trigger ?? 'manual',
    createdAt: values.createdAt,
    startedAt: values.createdAt,
    finishedAt: values.createdAt,
  }).run()
  return id
}

function buildCtx(): Ctx {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-results-export-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId,
    name: 'acme',
    displayName: 'Acme, Inc.',
    canonicalDomain: 'acme.example',
    country: 'US',
    language: 'en',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
  }).run()

  const queryId = crypto.randomUUID()
  db.insert(queries).values({
    id: queryId,
    projectId,
    query: '=SUM(1,1)',
    createdAt: '2026-07-01T00:00:00.000Z',
  }).run()

  const completed = insertRun(db, projectId, { createdAt: '2026-07-01T12:00:00.000Z' })
  const partial = insertRun(db, projectId, { createdAt: '2026-07-02T12:00:00.000Z', status: 'partial' })
  const archived = insertRun(db, projectId, { createdAt: '2026-07-02T13:00:00.000Z', status: 'failed' })
  const probe = insertRun(db, projectId, { createdAt: '2026-07-03T12:00:00.000Z', trigger: 'probe' })
  const siteAudit = insertRun(db, projectId, { createdAt: '2026-07-04T12:00:00.000Z', kind: 'site-audit' })

  db.insert(querySnapshots).values([
    {
      id: crypto.randomUUID(),
      runId: completed,
      queryId,
      queryText: '=SUM(1,1)',
      provider: 'gemini',
      model: 'gemini-2.5-pro',
      citationState: 'cited',
      answerMentioned: true,
      answerText: 'Acme, Inc. is a cited answer.',
      citedDomains: ['acme.example'],
      citedUrls: ['https://acme.example/guide'],
      captureStatus: 'complete',
      sourceCount: 1,
      resolvedCount: 1,
      captureVersion: 1,
      competitorOverlap: ['rival.example'],
      recommendedCompetitors: ['new-rival.example'],
      location: 'new-york',
      rawResponse: JSON.stringify({
        groundingSources: [{ uri: 'https://acme.example/guide', title: 'Acme guide' }],
        searchQueries: ['acme guide'],
        apiResponse: { privateProviderField: 'must not export' },
      }),
      createdAt: '2026-07-01T12:01:00.000Z',
    },
    {
      id: crypto.randomUUID(),
      runId: partial,
      queryId,
      queryText: '=SUM(1,1)',
      provider: 'openai',
      citationState: 'not-cited',
      answerMentioned: null,
      answerText: null,
      citedDomains: [],
      competitorOverlap: [],
      recommendedCompetitors: [],
      location: null,
      rawResponse: null,
      createdAt: '2026-07-02T12:01:00.000Z',
    },
    {
      id: crypto.randomUUID(),
      runId: archived,
      queryId: null,
      queryText: 'archived query',
      provider: 'claude',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: 'Archived query evidence.',
      citedDomains: [],
      competitorOverlap: [],
      recommendedCompetitors: [],
      location: null,
      rawResponse: JSON.stringify({ searchQueries: ['archived query'] }),
      createdAt: '2026-07-02T13:01:00.000Z',
    },
    {
      id: crypto.randomUUID(),
      runId: probe,
      queryId,
      queryText: '=SUM(1,1)',
      provider: 'gemini',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: 'Probe result must be excluded by default.',
      citedDomains: [],
      competitorOverlap: [],
      recommendedCompetitors: [],
      location: null,
      rawResponse: null,
      createdAt: '2026-07-03T12:01:00.000Z',
    },
    {
      id: crypto.randomUUID(),
      runId: siteAudit,
      queryId,
      queryText: '=SUM(1,1)',
      provider: 'gemini',
      citationState: 'cited',
      answerMentioned: true,
      answerText: 'A non-answer-visibility run must not be exported.',
      citedDomains: ['acme.example'],
      competitorOverlap: [],
      recommendedCompetitors: [],
      location: null,
      rawResponse: null,
      createdAt: '2026-07-04T12:01:00.000Z',
    },
  ]).run()

  const outcomes: OutcomeTelemetryEvent[] = []
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true, onOutcome: event => { outcomes.push(event) } })
  return { app, db, tmpDir, projectId, runIds: { completed, partial, archived, probe }, outcomes }
}

let ctx: Ctx

beforeEach(async () => {
  ctx = buildCtx()
  await ctx.app.ready()
})

afterEach(async () => {
  await ctx.app.close()
  fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
})

describe('GET /api/v1/projects/:name/results/export', () => {
  it('downloads historical non-probe answer-engine observations as versioned JSON', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/acme/results/export' })

    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('application/json')
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="canonry-results-acme-\d{4}-\d{2}-\d{2}\.json"/)
    expect(res.headers['cache-control']).toBe('private, no-store')
    expect(res.headers['x-content-type-options']).toBe('nosniff')

    const body = res.json() as ResultExportResponse
    expect(body.schemaVersion).toBe('canonry.results-export/v1')
    expect(body.project).toMatchObject({ id: ctx.projectId, name: 'acme', displayName: 'Acme, Inc.', canonicalDomain: 'acme.example' })
    expect(body.filters).toEqual({ since: null, until: null, includeProbes: false })
    expect(body.recordCount).toBe(3)
    expect(body.records.map(record => record.runId)).toEqual([
      ctx.runIds.completed,
      ctx.runIds.partial,
      ctx.runIds.archived,
    ])
    expect(body.records[0]).toMatchObject({
      query: '=SUM(1,1)',
      citationState: 'cited',
      cited: true,
      answerMentioned: true,
      mentionState: 'mentioned',
      // No sentiment verdict on this answer.
      mentionIdentity: null,
      wrongSubjectTargetKeys: [],
      answerText: 'Acme, Inc. is a cited answer.',
      groundingSources: [{ uri: 'https://acme.example/guide', title: 'Acme guide' }],
      searchQueries: ['acme guide'],
      citedUrls: ['https://acme.example/guide'],
      captureStatus: 'complete',
      sourceCount: 1,
      resolvedCount: 1,
      captureVersion: 1,
    })
    expect(body.records[1]).toMatchObject({
      runStatus: 'partial',
      answerMentioned: null,
      mentionState: null,
      mentionIdentity: null,
      wrongSubjectTargetKeys: [],
      citedUrls: null,
      captureStatus: null,
      sourceCount: null,
      resolvedCount: null,
      captureVersion: null,
    })
    expect(body.records[2]).toMatchObject({
      runStatus: 'failed',
      queryId: null,
      query: 'archived query',
      answerMentioned: false,
      mentionState: 'not-mentioned',
    })
    expect(res.body).not.toContain('privateProviderField')
  })

  it('honors inclusive date filters and only includes probes when explicitly requested', async () => {
    const dated = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/projects/acme/results/export?since=2026-07-02&until=2026-07-02',
    })
    const datedBody = dated.json() as ResultExportResponse
    expect(datedBody.records.map(record => record.runId)).toEqual([ctx.runIds.partial, ctx.runIds.archived])
    expect(datedBody.filters).toEqual({ since: '2026-07-02', until: '2026-07-02', includeProbes: false })

    const includingProbes = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/projects/acme/results/export?includeProbes=true',
    })
    const probeBody = includingProbes.json() as ResultExportResponse
    expect(probeBody.records.map(record => record.runId)).toEqual([
      ctx.runIds.completed,
      ctx.runIds.partial,
      ctx.runIds.archived,
      ctx.runIds.probe,
    ])
  })

  it('serializes the same records as spreadsheet-safe CSV', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/acme/results/export?format=csv' })

    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toContain('text/csv')
    expect(res.headers['content-disposition']).toMatch(/\.csv"/)
    expect(res.body).toContain('export_schema_version,project_id,project_name,project_display_name,canonical_domain')
    expect(res.body.split('\r\n')[0]).toContain('cited_urls_json,capture_status,source_count,resolved_count,capture_version')
    expect(res.body).toContain("'=SUM(1,1)")
    expect(res.body).not.toContain('privateProviderField')
  })

  it('exports a snapshot whose stored rawResponse is corrupt (non-JSON) with empty evidence instead of failing', async () => {
    // The endpoint's job is exporting history AS STORED — a legacy row with a
    // mangled rawResponse must degrade to empty grounding evidence, never 500.
    const corruptRun = insertRun(ctx.db, ctx.projectId, { createdAt: '2026-07-05T12:00:00.000Z' })
    ctx.db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId: corruptRun,
      queryId: null,
      queryText: 'corrupt evidence query',
      provider: 'gemini',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: 'Row with unparseable rawResponse.',
      citedDomains: [],
      competitorOverlap: [],
      recommendedCompetitors: [],
      location: null,
      rawResponse: 'not-json{{{',
      createdAt: '2026-07-05T12:01:00.000Z',
    }).run()

    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/acme/results/export' })
    expect(res.statusCode).toBe(200)
    const body = res.json() as ResultExportResponse
    const corrupt = body.records.find(record => record.query === 'corrupt evidence query')
    expect(corrupt).toMatchObject({
      runId: corruptRun,
      answerText: 'Row with unparseable rawResponse.',
      groundingSources: [],
      searchQueries: [],
    })
  })

  it('carries answer-service evidence in JSON and CSV, and null for engines that record none', async () => {
    // A search answer service whose sources are documented as used for the answer, not explicit citations.
    const evidence: AnswerEvidence = {
      version: 1,
      identity: { connection: 'svc', route: 'svc:standard', service: 'svc', product: 'answer', profile: 'standard', settings: { depth: 'standard' }, requestedServiceModel: 'svc-tier', disclosedModel: null, disclosedModelKind: null, requestPolicy: 'svc-answer-v1', parserVersion: 'svc-parser-1' },
      completion: { status: 'complete', finishReason: null, upstreamStatus: null, upstreamRequestId: 'req-1', upstreamJobId: null, error: null },
      usage: {
        tokens: { input: null, output: null, reasoning: null, basis: 'unknown' }, searches: { count: null, basis: 'unknown' }, pageReads: { count: null, basis: 'unknown' },
        billedUnits: [], cost: { micros: 5000, currency: 'USD', basis: 'estimated', estimatedBy: 'provider' },
      },
      sources: [
        { url: 'https://acme.example/guide', title: 'Acme guide', relationship: 'answer-support', rank: null, publishedAt: null, upstreamId: null },
        { url: 'https://other.example/list', title: 'A list', relationship: 'search-result', rank: 1, publishedAt: null, upstreamId: null },
      ],
      searchQueries: [], retrievalStatus: 'used', citationBasis: 'answer-support', citationMeasurable: true, directSourceUrls: true,
      location: { requested: null, sent: null, strength: null, serviceDefault: null, status: 'not-requested' }, rawTruncated: false,
    }
    const serviceRun = insertRun(ctx.db, ctx.projectId, { createdAt: '2026-07-06T12:00:00.000Z' })
    ctx.db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId: serviceRun, queryId: null, queryText: 'service evidence query', provider: 'svc:standard', model: 'standard',
      citationState: 'cited', answerMentioned: true, answerText: 'Acme is a good choice.', citedDomains: ['acme.example'],
      competitorOverlap: [], recommendedCompetitors: [], location: null, rawResponse: null, answerEvidence: evidence,
      createdAt: '2026-07-06T12:01:00.000Z',
    }).run()

    const json = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/acme/results/export' })
    const body = resultsExportDtoSchema.parse(json.json())
    const service = body.records.find(record => record.query === 'service evidence query')!
    // What `cited` was measured from, the search result it was not, the frozen identity and the cost basis all survive.
    expect(service.answerEvidence).toEqual(evidence)
    expect(body.records.filter(record => record.query !== 'service evidence query').every(record => record.answerEvidence === null)).toBe(true)

    const csv = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/acme/results/export?format=csv' })
    const [header, ...lines] = csv.body.trimEnd().split('\r\n')
    // Columns added later are appended, so every earlier column keeps its position.
    expect(header!.split(',').slice(-3)).toEqual(['answer_evidence_json', 'mention_identity', 'wrong_subject_target_keys_json'])
    const serviceLine = lines.find(line => line.includes('service evidence query'))!
    expect(serviceLine).toContain('""citationBasis"":""answer-support""')
    expect(serviceLine).toContain('""relationship"":""search-result""')
    // Engine rows leave the evidence column empty.
    const [columns, ...rows] = parseCsvRecords(csv.body, (message) => { throw new Error(message) })
    const evidenceColumn = columns!.fields.indexOf('answer_evidence_json')
    const engineRow = rows.find(row => row.fields.includes('Acme, Inc. is a cited answer.'))!
    expect(engineRow.fields[evidenceColumn]).toBe('')
  })

  it('rejects invalid export filters', async () => {
    const invalidDate = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/acme/results/export?since=not-a-date' })
    expect(invalidDate.statusCode).toBe(400)

    const backwards = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/acme/results/export?since=2026-07-03&until=2026-07-02' })
    expect(backwards.statusCode).toBe(400)

    const invalidFormat = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/acme/results/export?format=yaml' })
    expect(invalidFormat.statusCode).toBe(400)
  })

  it('reports each export with its record count and the exact size sent, and a refused filter as failed', async () => {
    const json = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/acme/results/export' })
    const csv = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/acme/results/export?format=csv' })
    const refused = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/acme/results/export?format=yaml' })
    expect([json.statusCode, csv.statusCode, refused.statusCode]).toEqual([200, 200, 400])

    const base = { feature: 'exports', operation: 'export', durationBucket: expect.any(String) }
    expect(featureOutcomes(ctx.outcomes)).toEqual([
      { ...base, status: 'succeeded', counts: { rows: 3, bytes: json.rawPayload.byteLength } },
      { ...base, status: 'succeeded', counts: { rows: 3, bytes: csv.rawPayload.byteLength } },
      { ...base, status: 'failed', reasonCode: 'VALIDATION', errorName: 'AppError' },
    ])
  })

  it('reports a project config export with its query count', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/acme/export' })
    expect(res.statusCode).toBe(200)
    expect(featureOutcomes(ctx.outcomes)).toEqual([{
      feature: 'exports', operation: 'export', durationBucket: expect.any(String),
      status: 'succeeded', counts: { queries: 1 },
    }])
  })
})
