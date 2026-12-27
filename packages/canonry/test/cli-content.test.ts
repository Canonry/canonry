import { describe, it, expect, onTestFinished, vi } from 'vitest'
import crypto from 'node:crypto'
import type { ContentTargetsResponseDto, ContentSourcesResponseDto, ContentGapsResponseDto } from '@canonry/canonry-contracts'
import {
  type DatabaseClient,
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

import type { ApiClient } from '../src/client.js'
import { startServer } from './helpers/cli-server.js'
import { invokeCli, parseJsonOutput } from './cli-test-utils.js'

interface SeededProject {
  projectId: string
  latestRunId: string
}

function seedProject(db: DatabaseClient): SeededProject {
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
  let client: ApiClient
  let db: DatabaseClient
  let seeded: SeededProject

  startServer(context => {
    client = context.client
    db = context.db
    seeded = seedProject(db)
  }, { providers: { gemini: { apiKey: 'test-key' } } })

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

  // Compare stdout with the actual response to this command. A second client
  // read could observe different data or repeat the same serialization bug.
  type Responses = { targets: ContentTargetsResponseDto; sources: ContentSourcesResponseDto; gaps: ContentGapsResponseDto }
  async function readJson<K extends keyof Responses>(kind: K, flags: string[] = []) {
    const forward = globalThis.fetch
    const reads: { url: URL; body: unknown }[] = []
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const response = await forward(input, init)
      const url = new URL(response.url)
      if (url.pathname === `/api/v1/projects/example/content/${kind}`) {
        reads.push({ url, body: await response.clone().json() })
      }
      return response
    })
    const result = await invokeCli(['content', kind, 'example', ...flags, '--format', 'json'])
      .finally(() => spy.mockRestore())
    expect(result.exitCode, result.stderr).toBeUndefined()
    expect(reads).toHaveLength(1)
    const { body, url } = reads[0]!
    expect(JSON.parse(result.stdout)).toEqual(body)
    return { body: body as Responses[K], query: url.searchParams }
  }

  it('preserves the same stored run in targets, sources and gaps across API and CLI', async () => {
    const { body: targets, query } = await readJson('targets')
    expect([...query]).toEqual([])
    const { body: sources } = await readJson('sources')
    const { body: gaps } = await readJson('gaps')
    expect(targets.contextMetrics.latestRunId).toBe(seeded.latestRunId)
    expect(sources.latestRunId).toBe(seeded.latestRunId)
    expect(gaps.latestRunId).toBe(seeded.latestRunId)
    expect(sources.sources.map(row => row.query)).toContain('best crm for saas')
    expect(gaps.gaps.map(row => row.query)).toContain('best crm for saas')
    expect(gaps.gaps.map(row => row.query)).not.toContain('what is mrr') // Mentioned only.

    // With no actions in flight, the full ranking must be identical.
    expect(targets.targets.length).toBeGreaterThan(1)
    const all = await readJson('targets', ['--include-in-progress'])
    expect([...all.query]).toEqual([['include-in-progress', 'true']])
    expect(all.body.targets).toEqual(targets.targets)
    const first = await readJson('targets', ['--limit', '1', '--include-in-progress'])
    expect([...first.query].sort()).toEqual([['include-in-progress', 'true'], ['limit', '1']])
    expect(first.body.targets).toEqual(targets.targets.slice(0, 1))

    const text = await invokeCli(['content', 'targets', 'example'])
    expect(text.exitCode, text.stderr).toBeUndefined()
    expect(text.stdout).toContain(`${targets.targets.length} targets (latestRunId=${seeded.latestRunId})`)
    for (const target of targets.targets) {
      expect(text.stdout).toContain(target.query)
      expect(text.stdout).toContain(`target ref: ${target.targetRef}`)
    }
  })

  it('content targets accepts --winnability-class and filters ceded rows', async () => {
    db.insert(domainClassifications).values({
      id: crypto.randomUUID(),
      projectId: seeded.projectId,
      domain: 'crm-listings.example',
      competitorType: 'ota-aggregator',
      hits: 5,
      sessionId: 'sess_cli',
      updatedAt: new Date().toISOString(),
    }).run()
    const filtered = await readJson('targets', ['--winnability-class', 'ceded'])
    expect(filtered.body.targets).toMatchObject([
      { query: 'best crm for saas', winnabilityClass: 'ceded' },
    ])
  })

  it('content map warns about missing classifications only in human output', async () => {
    const text = await invokeCli(['content', 'map', 'example'])
    expect(text.exitCode, text.stderr).toBeUndefined()
    expect(text.stderr).toContain('Warning: 0 of 1 cited-surface domain')
    expect(text.stderr).toContain('winnability gate is failing open')
    expect(text.stderr).toContain('canonry discover run example --wait')

    const result = await invokeCli(['content', 'map', 'example', '--format', 'json'])
    expect(result.exitCode, result.stderr).toBeUndefined()
    expect(result.stderr).not.toContain('winnability gate')
    const map = JSON.parse(result.stdout) as { classifications: unknown[]; ownable: Array<{ query: string }> }
    expect(map.classifications).toEqual([])
    expect(map.ownable.map(row => row.query)).toContain('best crm for saas')
  })

  it('can list and reverse a dismissal after Report removal, restoring the same content target', async () => {
    const targets = await client.getContentTargets('example')
    const target = targets.targets[0]!
    expect(target).toBeDefined()
    const dismissed = await invokeCli(['content', 'dismiss', 'example', target.targetRef,
      '--addressed-url', 'https://example.com/new-guide', '--note', 'Published the guide', '--format', 'json'])
    expect(dismissed.exitCode).toBeUndefined()
    const row = parseJsonOutput(dismissed.stdout)
    expect(row).toEqual({ targetRef: target.targetRef, addressedUrl: 'https://example.com/new-guide',
      note: 'Published the guide', dismissedAt: expect.any(String), query: target.query, action: target.action })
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
})
