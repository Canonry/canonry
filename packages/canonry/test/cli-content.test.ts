import { describe, it, beforeEach, afterEach, expect, onTestFinished, vi } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  createClient,
  apiKeys,
  projects,
  queries as queriesTable,
  competitors,
  recommendationExplanations,
  domainClassifications,
  runs,
  querySnapshots,
  gscSearchData,
  gaTrafficSnapshots,
  gaAiReferrals,
} from '@canonry/canonry-db'

import { createServer } from '../src/server.js'
import { ApiClient } from '../src/client.js'
import {
  listContentTargets,
  listContentSources,
  listContentGaps,
} from '../src/commands/content.js'
import { invokeCli, parseJsonOutput } from './cli-test-utils.js'

interface SeededProject {
  projectId: string
  latestRunId: string
}

function seedProject(db: ReturnType<typeof createClient>): SeededProject {
  const projectId = crypto.randomUUID()
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: projectId,
    name: 'example',
    displayName: 'Example',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    icpDescription: 'Teams evaluating CRM software',
    createdAt: now,
    updatedAt: now,
  }).run()

  for (const domain of ['competitor-a.com', 'competitor-b.com', 'competitor-c.com']) {
    db.insert(competitors).values({ id: crypto.randomUUID(), projectId, domain, createdAt: now }).run()
  }

  const seedQueries = [
    { key: 'q1_create', query: 'best crm for saas' },
    { key: 'q2_refresh', query: 'best email marketing software' },
    { key: 'q3_expand', query: 'what is mrr' },
    { key: 'q4_skip', query: 'saas billing guide' },
  ] as const

  const queryIds = new Map<string, string>()
  for (const q of seedQueries) {
    const id = crypto.randomUUID()
    queryIds.set(q.key, id)
    db.insert(queriesTable).values({ id, projectId, query: q.query, createdAt: now }).run()
  }

  const latestRunId = crypto.randomUUID()
  db.insert(runs).values({
    id: latestRunId,
    projectId,
    kind: 'answer-visibility',
    status: 'completed',
    trigger: 'manual',
    createdAt: now,
  }).run()

  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId: latestRunId,
    queryId: queryIds.get('q1_create')!,
    provider: 'gemini',
    citationState: 'not-cited',
    // competitor_overlap is DERIVED by the run writer from the evidence below;
    // a row carrying only the mixed column is a shape production never writes.
    // competitor-a is cited, competitor-b/-c are named in the prose only.
    citedDomains: ['competitor-a.com'],
    answerText: 'For CRM, competitor-b and competitor-c are the usual picks.',
    competitorOverlap: ['competitor-a.com', 'competitor-b.com', 'competitor-c.com'],
    rawResponse: JSON.stringify({
      groundingSources: [
        // A generic (non-competitor) cited domain: unrecognized by default so
        // the coverage warning fires, and cedeable when a test classifies it.
        { uri: 'https://crm-listings.example/guides/crm', title: 'CRM Guide' },
      ],
    }),
    createdAt: now,
  }).run()

  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId: latestRunId,
    queryId: queryIds.get('q2_refresh')!,
    provider: 'gemini',
    citationState: 'not-cited',
    citedDomains: ['competitor-a.com'],
    competitorOverlap: ['competitor-a.com'],
    rawResponse: JSON.stringify({ groundingSources: [] }),
    createdAt: now,
  }).run()
  db.insert(gscSearchData).values({
    id: crypto.randomUUID(),
    projectId,
    syncRunId: latestRunId,
    date: '2026-04-01',
    query: 'best email marketing software',
    page: '/blog/email-marketing-comparison',
    impressions: 2400,
    clicks: 95,
    ctr: '0.04',
    position: '4',
    createdAt: now,
  }).run()

  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId: latestRunId,
    queryId: queryIds.get('q3_expand')!,
    provider: 'gemini',
    citationState: 'not-cited',
    // Named in the answer, never linked — competitive presence with zero citations.
    answerText: 'competitor-b is the tool most teams reach for here.',
    competitorOverlap: ['competitor-b.com'],
    rawResponse: JSON.stringify({ groundingSources: [] }),
    createdAt: now,
  }).run()
  db.insert(gscSearchData).values({
    id: crypto.randomUUID(),
    projectId,
    syncRunId: latestRunId,
    date: '2026-04-01',
    query: 'what is mrr',
    page: '/glossary/mrr',
    impressions: 800,
    clicks: 12,
    ctr: '0.015',
    position: '22',
    createdAt: now,
  }).run()

  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId: latestRunId,
    queryId: queryIds.get('q4_skip')!,
    provider: 'gemini',
    citationState: 'cited',
    competitorOverlap: [],
    rawResponse: JSON.stringify({
      groundingSources: [
        { uri: 'https://example.com/blog/saas-billing', title: 'SaaS Billing' },
      ],
    }),
    createdAt: now,
  }).run()

  db.insert(gaAiReferrals).values({
    id: crypto.randomUUID(),
    projectId,
    syncRunId: latestRunId,
    date: '2026-04-01',
    source: 'chat.openai.com',
    medium: 'referral',
    sessions: 142,
    users: 130,
    syncedAt: now,
  }).run()

  db.insert(gaTrafficSnapshots).values({
    id: crypto.randomUUID(),
    projectId,
    syncRunId: latestRunId,
    date: '2026-04-01',
    landingPage: '/blog/email-marketing-comparison',
    sessions: 340,
    organicSessions: 340,
    users: 340,
    syncedAt: now,
  }).run()

  return { projectId, latestRunId }
}

describe('content CLI commands + CLI/API parity', () => {
  let tmpDir: string
  let origConfigDir: string | undefined
  let serverUrl: string
  let close: () => Promise<void>
  let client: ApiClient
  let db: ReturnType<typeof createClient>
  let seeded: SeededProject

  beforeEach(async () => {
    tmpDir = path.join(os.tmpdir(), `canonry-content-test-${crypto.randomUUID()}`)
    fs.mkdirSync(tmpDir, { recursive: true })
    origConfigDir = process.env.CANONRY_CONFIG_DIR
    process.env.CANONRY_CONFIG_DIR = tmpDir

    const dbPath = path.join(tmpDir, 'data.db')
    const configPath = path.join(tmpDir, 'config.yaml')
    db = createTestDatabase(dbPath)

    const apiKeyPlain = `cnry_${crypto.randomBytes(16).toString('hex')}`
    const hashed = crypto.createHash('sha256').update(apiKeyPlain).digest('hex')
    db.insert(apiKeys).values({
      id: crypto.randomUUID(),
      name: 'test',
      keyHash: hashed,
      keyPrefix: apiKeyPlain.slice(0, 8),
      createdAt: new Date().toISOString(),
    }).run()

    const config = {
      apiUrl: 'http://localhost:0',
      database: dbPath,
      apiKey: apiKeyPlain,
      providers: { gemini: { apiKey: 'test-key' } },
    }
    fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8')

    const app = await createServer({
      config: config as Parameters<typeof createServer>[0]['config'],
      db,
      logger: false,
    })
    await app.listen({ host: '127.0.0.1', port: 0 })

    const addr = app.server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    serverUrl = `http://127.0.0.1:${port}`

    config.apiUrl = serverUrl
    fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8')

    close = () => app.close()
    client = new ApiClient(serverUrl, apiKeyPlain)

    seeded = seedProject(db)
  })

  afterEach(async () => {
    await close()
    if (origConfigDir === undefined) {
      delete process.env.CANONRY_CONFIG_DIR
    } else {
      process.env.CANONRY_CONFIG_DIR = origConfigDir
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('reads a saved explanation and never generates a brief on a cache miss in stored-only mode', async () => {
    const saved = {
      targetRef: 'query:crm', promptVersion: 'v1', provider: 'openai', model: 'gpt-5',
      responseText: 'Compare setup times on the CRM pricing page.', generatedAt: '2026-10-10T12:00:00.000Z', costMillicents: 12,
    }
    db.insert(recommendationExplanations).values({ ...saved, id: 'saved', projectId: seeded.projectId }).run()
    vi.stubEnv('CANONRY_STORED_ONLY', '1')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const read = (kind: string) => invokeCli(['content', kind, 'example', saved.targetRef, '--format', 'json'])
    const result = await read('analysis')
    expect(result.exitCode, result.stderr).toBeUndefined()
    expect(parseJsonOutput(result.stdout)).toEqual(saved)
    const missing = await read('saved-brief')
    expect(missing.exitCode).toBe(1)
    expect(JSON.parse(missing.stderr)).toMatchObject({ error: { code: 'NOT_FOUND' } })
  })

  function captureStdout(fn: () => Promise<void>): Promise<string> {
    const logs: string[] = []
    const orig = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    return fn().finally(() => {
      console.log = orig
    }).then(() => logs.join('\n'))
  }

  function classify(domain: string, competitorType: string) {
    db.insert(domainClassifications).values({
      id: crypto.randomUUID(),
      projectId: seeded.projectId,
      domain,
      competitorType,
      hits: 5,
      sessionId: 'sess_cli',
      updatedAt: new Date().toISOString(),
    }).run()
  }

  // ─── Phase K: CLI behavior ─────────────────────────────────────────

  it('content targets --format json outputs valid JSON parsing as ContentTargetsResponseDto', async () => {
    const out = await captureStdout(() => listContentTargets('example', { format: 'json' }))
    const parsed = JSON.parse(out)
    expect(parsed.targets).toBeInstanceOf(Array)
    expect(parsed.contextMetrics).toBeDefined()
    expect(parsed.contextMetrics.latestRunId).toBeTruthy()
  })

  it('content targets without --format renders human-readable table', async () => {
    const out = await captureStdout(() => listContentTargets('example', {}))
    // Either "N targets" with a body or the empty-state line — both are acceptable
    // human output. Just assert it's not JSON.
    expect(() => JSON.parse(out)).toThrow()
  })

  it('content sources --format json outputs valid JSON', async () => {
    const out = await captureStdout(() => listContentSources('example', { format: 'json' }))
    const parsed = JSON.parse(out)
    expect(parsed.sources).toBeInstanceOf(Array)
    expect(parsed.latestRunId).toBeTruthy()
  })

  it('content gaps --format json outputs valid JSON', async () => {
    const out = await captureStdout(() => listContentGaps('example', { format: 'json' }))
    const parsed = JSON.parse(out)
    expect(parsed.gaps).toBeInstanceOf(Array)
    expect(parsed.latestRunId).toBeTruthy()
  })

  it('content targets respects --limit', async () => {
    const out = await captureStdout(() =>
      listContentTargets('example', { limit: 1, format: 'json' }),
    )
    const parsed = JSON.parse(out)
    expect(parsed.targets.length).toBeLessThanOrEqual(1)
  })

  it('content targets respects --include-in-progress (no in-flight rows in fixture, so identical)', async () => {
    const without = JSON.parse(
      await captureStdout(() => listContentTargets('example', { format: 'json' })),
    )
    const withFlag = JSON.parse(
      await captureStdout(() =>
        listContentTargets('example', { includeInProgress: true, format: 'json' }),
      ),
    )
    expect(withFlag.targets).toEqual(without.targets)
  })

  it('content targets accepts --winnability-class and filters ceded rows', async () => {
    classify('crm-listings.example', 'ota-aggregator')
    const result = await invokeCli(['content', 'targets', 'example', '--winnability-class', 'ceded', '--format', 'json'])
    expect(result.exitCode).toBeUndefined()
    const parsed = parseJsonOutput(result.stdout) as { targets: Array<{ query: string; winnabilityClass: string }> }
    expect(parsed.targets.length).toBeGreaterThan(0)
    expect(parsed.targets.every((t) => t.winnabilityClass === 'ceded')).toBe(true)
    expect(parsed.targets.some((t) => t.query === 'best crm for saas')).toBe(true)
  })

  it('API client sends winnability-class when filtering content targets', async () => {
    classify('crm-listings.example', 'ota-aggregator')
    const response = await client.getContentTargets('example', { winnabilityClass: 'ceded' })
    expect(response.targets.length).toBeGreaterThan(0)
    expect(response.targets.every((t) => t.winnabilityClass === 'ceded')).toBe(true)
  })

  it('content map warns when cited-surface classifications are missing', async () => {
    const result = await invokeCli(['content', 'map', 'example'])
    expect(result.exitCode).toBeUndefined()
    expect(result.stderr).toContain('Warning: 0 of 1 cited-surface domain')
    expect(result.stderr).toContain('winnability gate is failing open')
    expect(result.stderr).toContain('canonry discover run example --wait')
  })

  it('content map keeps the winnability coverage warning out of JSON output', async () => {
    const result = await invokeCli(['content', 'map', 'example', '--format', 'json'])
    expect(result.exitCode).toBeUndefined()
    expect(result.stderr).not.toContain('winnability gate')
    const parsed = parseJsonOutput(result.stdout) as { classifications: unknown[]; ownable: unknown[] }
    expect(parsed.classifications).toBeInstanceOf(Array)
    expect(parsed.ownable).toBeInstanceOf(Array)
  })

  // ─── Phase M: CLI/API parity ───────────────────────────────────────

  it('can list and reverse a dismissal after Report removal, restoring the same content target', async () => {
    const targets = await client.getContentTargets('example')
    const target = targets.targets[0]!
    expect(target).toBeDefined()
    const dismissed = await invokeCli(['content', 'dismiss', 'example', target.targetRef,
      '--addressed-url', 'https://example.com/new-guide', '--note', 'Published the guide', '--format', 'json'])
    expect(dismissed.exitCode).toBeUndefined()
    const row = parseJsonOutput(dismissed.stdout)
    expect(row).toEqual({ targetRef: target.targetRef, addressedUrl: 'https://example.com/new-guide',
      note: 'Published the guide', dismissedAt: expect.any(String) })
    expect((await client.getContentTargets('example')).targets.map(item => item.targetRef)).not.toContain(target.targetRef)

    const list = await invokeCli(['content', 'dismissals', 'example', '--format', 'json'])
    expect(list.exitCode).toBeUndefined()
    expect(parseJsonOutput(list.stdout)).toEqual({ dismissals: [row] })

    const restored = await invokeCli(['content', 'restore', 'example', target.targetRef, '--format', 'jsonl'])
    expect(restored.exitCode).toBeUndefined()
    expect(parseJsonOutput(restored.stdout)).toEqual({ targetRef: target.targetRef, restored: true })
    expect((await client.getContentTargets('example')).targets.map(item => item.targetRef)).toContain(target.targetRef)
    const empty = await invokeCli(['content', 'dismissals', 'example', '--format', 'json'])
    expect(parseJsonOutput(empty.stdout)).toEqual({ dismissals: [] })
  })

  it.each([
    ['dismiss'], ['restore'], ['dismiss', 'example'], ['restore', 'example'],
    ['dismiss', 'example', 'target', '--addressed-url', 'invalid'],
    ['dismiss', 'example', 'target', '--note', 'x'.repeat(501)],
  ].map(args => ({ args })))('rejects invalid content dismissal arguments: $args', async ({ args }) => {
    const result = await invokeCli(['content', ...args, '--format', 'json'])
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(JSON.parse(result.stderr).error.code).toBe('CLI_USAGE_ERROR')
  })

  it('parity: content targets CLI matches API byte-for-byte', async () => {
    const apiResponse = await client.getContentTargets('example')
    const cliOut = await captureStdout(() => listContentTargets('example', { format: 'json' }))
    expect(JSON.parse(cliOut)).toEqual(apiResponse)
  })

  it('parity: content sources CLI matches API byte-for-byte', async () => {
    const apiResponse = await client.getContentSources('example')
    const cliOut = await captureStdout(() => listContentSources('example', { format: 'json' }))
    expect(JSON.parse(cliOut)).toEqual(apiResponse)
  })

  it('parity: content gaps CLI matches API byte-for-byte', async () => {
    const apiResponse = await client.getContentGaps('example')
    const cliOut = await captureStdout(() => listContentGaps('example', { format: 'json' }))
    expect(JSON.parse(cliOut)).toEqual(apiResponse)
  })
})
