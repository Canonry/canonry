import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, auditLog, competitors, projects, queries, querySnapshots, runs, type DatabaseClient } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'
import { selectLandscapePopulation } from '../src/competitor-landscape.js'

const NOW = '2026-08-20T12:00:00.000Z'
let tempDir: string
let db: DatabaseClient
let app: ReturnType<typeof Fastify>

beforeEach(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-competitor-suggestions-'))
  db = createTestDatabase(path.join(tempDir, 'test.db'))
  db.insert(projects).values({
    id: 'project_demo', name: 'demo', displayName: 'Demo', canonicalDomain: 'demo.example', ownedDomains: [],
    country: 'US', language: 'en', providers: ['openai'], locations: [], createdAt: NOW, updatedAt: NOW,
  }).run()
  db.insert(queries).values({ id: 'query_demo', projectId: 'project_demo', query: 'best options', createdAt: NOW }).run()
  db.insert(runs).values([
    { id: 'run_complete', projectId: 'project_demo', kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: null, createdAt: NOW },
    { id: 'run_probe', projectId: 'project_demo', kind: 'answer-visibility', status: 'completed', trigger: 'probe', location: null, createdAt: NOW },
    { id: 'run_partial', projectId: 'project_demo', kind: 'answer-visibility', status: 'partial', trigger: 'manual', location: null, createdAt: NOW },
    { id: 'run_failed', projectId: 'project_demo', kind: 'answer-visibility', status: 'failed', trigger: 'manual', location: null, createdAt: NOW },
  ]).run()
  db.insert(querySnapshots).values([
    ...['a', 'b', 'c'].map((suffix, index) => ({
      id: `snapshot_${suffix}`, runId: 'run_complete', queryId: 'query_demo', provider: 'openai', citationState: 'not-cited',
      answerMentioned: false, answerText: `Rival House is a useful choice ${index}.`, citedDomains: ['rival.example'], citedUrls: [`https://rival.example/page-${suffix}`],
      captureStatus: 'complete', competitorOverlap: [], location: null, createdAt: NOW,
    })),
    { id: 'snapshot_probe', runId: 'run_probe', queryId: 'query_demo', provider: 'openai', citationState: 'not-cited', answerMentioned: false, answerText: 'Rival House probe', citedDomains: ['rival.example'], citedUrls: null, captureStatus: 'complete', competitorOverlap: [], location: null, createdAt: NOW },
    { id: 'snapshot_partial', runId: 'run_partial', queryId: 'query_demo', provider: 'openai', citationState: 'not-cited', answerMentioned: false, answerText: 'Rival House partial', citedDomains: ['rival.example'], citedUrls: null, captureStatus: 'complete', competitorOverlap: [], location: null, createdAt: NOW },
    { id: 'snapshot_failed', runId: 'run_failed', queryId: 'query_demo', provider: 'openai', citationState: 'not-cited', answerMentioned: false, answerText: 'Rival House failed', citedDomains: ['rival.example'], citedUrls: null, captureStatus: 'complete', competitorOverlap: [], location: null, createdAt: NOW },
  ]).run()
  app = Fastify()
  app.get('/health', async () => ({ ok: true }))
  app.register(apiRoutes, { db, skipAuth: true })
  await app.ready()
})

afterEach(async () => {
  await app.close()
  fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('GET competitor suggestions', () => {
  it('ranks uncited alternatives by distinct eligible answers before applying the row limit', async () => {
    db.update(projects).set({ aliases: ['City Dental'] }).where(eq(projects.id, 'project_demo')).run()
    const detail = [
      'Choosing a scheduler depends on how many clinics share your calendar and whether patients book online.',
      'Check availability with [LocalClinic](https://demo.example/book) and your insurance carrier.',
      'City Dental offers the following services.',
      '- **Dental Implants**: $1,000 to $3,000 per tooth.',
      '- **Teeth Whitening**: $500 for an in-office visit.',
      '- **Root Canal**: $750 to $1,500 depending on the tooth.',
      '- **Emergency Care**: $400 for an initial consultation.',
      '- **Insurance Coverage**: Check your plan before choosing a practice.',
      '- **Hours**: Call for the next available slot.',
      '- Address: Visit our downtown office for weekend visits.',
      'Select [Book Online](https://rival.example/booking) to see the appointment calendar.',
      '- **Patient Reviews**: Look for feedback about follow-up visits.',
      '- **Next Steps**: Get an itemized quote and compare follow-up costs.',
      '### Quick Comparison',
      '- **Free Estimates:** Request one before booking.',
      '- **Cost-saving:** Compare annual plans.',
      '### Comparison Table',
      '- **Customer Support:** Contact the vendor by phone.',
      '- **Payment Processing:** Ask about fees.',
      '### Essential Measurement Add-Ons',
      '1. **Multi-option quoting:** Does the estimate include multiple prices?',
      '2. **Built-in financing:** Can a customer see their monthly costs?',
      '- **Sales-first teams:** Ask for a same-day estimate.',
      '- **Flat-rate pricing:** Explain what the estimate includes.',
      '- **Trade-off:** The free edition omits reminders.',
      '- **Supplier Integrations:** Live inventory depends on your region.',
      '- **Bookkeeping Sync:** Copy the estimate to your ledger.',
      '### 1. Best for multi-location practices: **City Dental**',
      '* **Best For:** A practice with several locations, shared intake forms and a central reception team.',
      '* **Standout Features:** Patients can confirm or move a visit from their phone without calling.',
      '* **The Tradeoff:** It takes time to configure the insurance and recall workflows correctly.',
      '### 2. Best for independent offices: **Rival Dental Care**',
      'Rival can send appointment reminders and handle patient intake. **Choose Rival** for simple bookings.',
    ].join('\n')
    for (const [id, recommendation] of Object.entries({
      snapshot_a: '1. **BrightDesk**: BrightDesk has a waitlist. I recommend **BrightDesk** for cancellations.',
      snapshot_b: 'For practices that call patients from a waitlist, Bright Desk can fill open slots.',
      snapshot_c: '### 3. **BrightDesk**\nIt also handles online appointment requests.',
      snapshot_partial: 'Use BrightDesk if your staff work across time zones.\n```json\n{"sources":[{"title":"City Dental and Rival"}]}\n```\nMetadata: {"sources":[{"title":"City Dental"}]}\n**Sources (click to verify)**:\n- [City Dental](https://demo.example)',
      snapshot_failed: '### **FalseLeader**',
      snapshot_probe: '### **FalseLeader**',
    })) {
      db.update(querySnapshots).set({
        ...(id === 'snapshot_c' ? { provider: 'gemini', mentionIdentity: 'wrong-subject' as const } : {}),
        answerText: id === 'snapshot_partial' ? recommendation : detail + '\n' + recommendation,
        citedDomains: ['rival.example'], citedUrls: ['https://rival.example/scheduling'],
      }).where(eq(querySnapshots.id, id)).run()
    }
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all&minAnswers=1&limit=10' })
    expect(response.statusCode).toBe(200)
    expect(response.json().mostMentioned).toEqual([
      { name: 'BrightDesk', answerCount: 4, domain: null, citingAnswers: null },
      { name: 'Rival', answerCount: 3, domain: 'rival.example', citingAnswers: 4 },
    ])
    expect(response.json().candidates.map((row: { domain: string }) => row.domain)).toEqual(['rival.example'])
    const top = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all&minAnswers=1&limit=1' })
    expect(top.json().mostMentioned).toEqual([response.json().mostMentioned[0]])
    // Four answers contain nine brand mentions across three brands. Even with
    // just the leader visible, the other brand and the project still count.
    expect(top.json().mentionTotals).toEqual({ projectMentions: 2, totalMentions: 9, competitorCount: 2 })
    db.insert(competitors).values({ id: 'tracked', projectId: 'project_demo', domain: 'rival.example', aliases: ['Harbor Dental'], provenance: 'manual', createdAt: NOW }).run()
    db.update(querySnapshots).set({ answerText: 'Try [Harbor Dental](https://rival.example/), also known as Rival.\n## Sources\n- [BrightDesk](https://reference.example)' })
      .where(eq(querySnapshots.id, 'snapshot_partial')).run()
    const pinned = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all&minAnswers=1' })
    expect(pinned.json().mostMentioned).toEqual([
      { name: 'Rival', answerCount: 4, domain: 'rival.example', citingAnswers: 4 },
      { name: 'BrightDesk', answerCount: 3, domain: null, citingAnswers: null },
    ])
    // A source-only snapshot can still credit the site, never dilute the name counts.
    db.update(querySnapshots).set({ answerText: '  \n ' }).where(eq(querySnapshots.id, 'snapshot_partial')).run()
    const partial = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all&minAnswers=1' })
    expect(partial.json().evidence).toMatchObject({ answeredResults: 3, sourceResults: 4 })
  })

  it('does not rediscover a rejected competitor alias from links or formatted recommendations', async () => {
    db.insert(competitors).values({
      id: 'tracked', projectId: 'project_demo', domain: 'parkdentaloffice.example',
      aliases: ['Park Dental Group'], blockedAliases: ['Park Dental'], provenance: 'manual', createdAt: NOW,
    }).run()
    db.update(querySnapshots).set({
      answerText: 'I recommend **Park Dental** for evening visits. Confirm hours with the office before booking.',
      citedDomains: [], citedUrls: [],
    }).run()
    db.update(querySnapshots).set({
      answerText: 'Try [Park Dental](https://parkdentaloffice.example/) for weekend appointments.',
      citedDomains: ['parkdentaloffice.example'], citedUrls: ['https://parkdentaloffice.example/'],
    }).where(eq(querySnapshots.id, 'snapshot_a')).run()
    db.update(querySnapshots).set({ answerText: 'Park Dental Group is another option that takes walk-ins.' })
      .where(eq(querySnapshots.id, 'snapshot_partial')).run()
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all&minAnswers=1' })
    expect(response.statusCode).toBe(200)
    expect(response.json().mostMentioned).toEqual([
      { name: 'Park Dental Group', answerCount: 1, domain: 'parkdentaloffice.example', citingAnswers: 1 },
    ])
  })

  it('recovers owned pages and same-host siblings for both competitor reads when capture is incomplete', async () => {
    const repo = 'https://github.com/Demo/catalog'
    const fork = repo + '-fork'
    db.update(projects).set({ ownedUrlPrefixes: ['github.com/Demo/catalog'] }).where(eq(projects.id, 'project_demo')).run()
    const evidence = {
      answerText: 'GitHub hosts the catalog and its release notes.',
      citedDomains: ['github.com'],
      rawResponse: JSON.stringify({ groundingSources: [{ uri: repo, title: 'Demo catalog' }] }),
    }
    db.update(querySnapshots).set({ ...evidence, citedUrls: null, captureStatus: 'unsupported' })
      .where(eq(querySnapshots.id, 'snapshot_a')).run()
    db.update(querySnapshots).set({
      ...evidence, citedUrls: [repo], captureStatus: 'partial',
      rawResponse: JSON.stringify({ groundingSources: [{ uri: fork, title: 'Another catalog' }] }),
    }).where(eq(querySnapshots.id, 'snapshot_b')).run()

    const landscape = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/analytics/competitors?window=all&queryClass=non-brand' })
    expect(landscape.statusCode, landscape.body).toBe(200)
    expect(landscape.json().project).toMatchObject({ citationCount: 2, sampleUrls: [repo] })
    expect(landscape.json().otherSources).toContainEqual(expect.objectContaining({
      domain: 'github.com', citationCount: 1, sampleUrls: [fork],
    }))
    const suggestions = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all&minAnswers=1' })
    expect(suggestions.statusCode, suggestions.body).toBe(200)
    expect(suggestions.json().candidates).toContainEqual(expect.objectContaining({
      domain: 'github.com', citingAnswers: 1, pairedAnswers: 1, sampleUrls: [fork],
    }))
  })

  it('normalizes bare day windows and rejects unsupported windows with allowed choices', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=90' })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json().window).toBe('90d')
    const rejected = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=60' })
    expect(rejected.statusCode).toBe(400)
    expect(rejected.json().error.message).toContain('7d, 30d, 90d, all')
  })

  it('uses the canonical matcher and excludes probe and non-completed evidence', async () => {
    const before = { competitors: db.select().from(competitors).all().length, audit: db.select().from(auditLog).all().length }
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all&minAnswers=2' })
    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body.candidates, JSON.stringify(body)).toBeDefined()
    expect(body.filters).toMatchObject({ queryClass: 'non-brand', minAnswers: 2, limit: 25 })
    expect(body.candidates[0]).toMatchObject({
      domain: 'rival.example', namingAnswers: 4, citingAnswers: 4, bothAnswers: 4, pairedAnswers: 4,
    })
    expect(body.candidates[0].names[0]).toMatchObject({ name: 'Rival', answerCount: 4, pairedAnswers: 4 })
    expect(body.evidence).toMatchObject({ answeredResults: 4, sourceResults: 4, excludedProbeResults: 1, excludedNonCompletedResults: 1 })
    expect(body.runIds).toEqual(['run_complete', 'run_partial'])
    expect({ competitors: db.select().from(competitors).all().length, audit: db.select().from(auditLog).all().length }).toEqual(before)
  })

  it('falls back to pooled query classes when the project has no brand identity', async () => {
    db.update(projects).set({ displayName: '', canonicalDomain: '' }).where(eq(projects.id, 'project_demo')).run()
    const pooled = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all' })
    expect(pooled.statusCode).toBe(200)
    expect(pooled.json().filters.queryClass).toBe('all')
    const explicit = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?queryClass=branded' })
    expect(explicit.statusCode).toBe(400)
  })

  it('ranks suggestions before exclusions when the result is limited', async () => {
    db.insert(querySnapshots).values([
      { id: 'snapshot_other_a', runId: 'run_complete', queryId: 'query_demo', provider: 'openai', citationState: 'not-cited', answerMentioned: false, answerText: 'A source list only.', citedDomains: ['other.example'], citedUrls: null, captureStatus: 'complete', competitorOverlap: [], location: null, createdAt: NOW },
      { id: 'snapshot_other_b', runId: 'run_partial', queryId: 'query_demo', provider: 'openai', citationState: 'not-cited', answerMentioned: false, answerText: 'A source list only.', citedDomains: ['other.example'], citedUrls: null, captureStatus: 'complete', competitorOverlap: [], location: null, createdAt: NOW },
    ]).run()
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all&minAnswers=4&limit=1' })
    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body.candidatesTotal).toBeGreaterThan(1)
    expect(body.candidates[0]).toMatchObject({ domain: 'rival.example', status: 'suggested' })
    expect(body.truncated).toBe(true)
    expect(body.excludedCounts['not-named']).toBeGreaterThan(0)
  })

  it('allows a read-only key on its project and refuses a foreign project', async () => {
    const key = 'cnry_suggestions_reader'
    db.insert(projects).values({
      id: 'project_foreign', name: 'foreign', displayName: 'Foreign', canonicalDomain: 'foreign.example', ownedDomains: [],
      country: 'US', language: 'en', providers: ['openai'], locations: [], createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(apiKeys).values({
      id: 'suggestions-reader', name: 'Suggestions reader', keyHash: hashApiKey(key), keyPrefix: key.slice(0, 9),
      scopes: ['read'], projectId: 'project_demo', createdAt: NOW,
    }).run()
    await app.close()
    app = Fastify()
    app.register(apiRoutes, { db })
    await app.ready()
    const headers = { authorization: `Bearer ${key}` }
    const own = await app.inject({ method: 'GET', headers, url: '/api/v1/projects/demo/competitor-suggestions?window=all' })
    expect(own.statusCode, own.body).toBe(200)
    const foreign = await app.inject({ method: 'GET', headers, url: '/api/v1/projects/foreign/competitor-suggestions?window=all' })
    expect(foreign.statusCode, foreign.body).toBe(403)
  })

  it('keeps minAnswers=4 metrics byte-equivalent when a bare competitor is tracked', async () => {
    const before = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all&minAnswers=4' })
    expect(before.statusCode, before.body).toBe(200)
    const beforeCandidate = before.json().candidates.find((candidate: { domain: string }) => candidate.domain === 'rival.example')
    expect(beforeCandidate).toMatchObject({ namingAnswers: 4, citingAnswers: 4, bothAnswers: 4, pairedAnswers: 4 })
    db.insert(competitors).values({ id: 'bare-rival', projectId: 'project_demo', domain: 'rival.example', aliases: [], provenance: 'manual', createdAt: NOW }).run()
    const after = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all&minAnswers=4' })
    expect(after.statusCode, after.body).toBe(200)
    const afterCandidate = after.json().candidates.find((candidate: { domain: string }) => candidate.domain === 'rival.example')
    const comparable = (candidate: Record<string, unknown>) => {
      const { tracked: _tracked, status: _status, ...metrics } = candidate
      return metrics
    }
    expect(comparable(afterCandidate)).toEqual(comparable(beforeCandidate))
    expect(afterCandidate.tracked).toBe(true)
    const landscape = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/analytics/competitors?window=all&queryClass=non-brand' })
    expect(landscape.statusCode, landscape.body).toBe(200)
    expect(landscape.json().pinned.find((row: { domain: string }) => row.domain === 'rival.example').mentionCount).toBe(beforeCandidate.namingAnswers)
  })

  it('keeps health responsive during a wide stored suggestion read', async () => {
    const domains = Array.from({ length: 505 }, (_, index) => `wide-rival-${index}.example`)
    const rows = Array.from({ length: 96 }, (_, index) => ({
      id: `wide-snapshot-${index}`,
      runId: 'run_complete',
      queryId: 'query_demo',
      provider: 'openai',
      citationState: 'not-cited' as const,
      answerMentioned: false,
      answerText: 'Stored answer prose discusses product choices, local service, pricing, and support. '.repeat(75),
      citedDomains: domains,
      citedUrls: null,
      captureStatus: 'complete' as const,
      competitorOverlap: [],
      location: null,
      createdAt: NOW,
    }))
    for (let offset = 0; offset < rows.length; offset += 24) db.insert(querySnapshots).values(rows.slice(offset, offset + 24)).run()

    const started = performance.now()
    let healthFinishedAt = Number.POSITIVE_INFINITY
    let suggestionsFinishedAt = Number.POSITIVE_INFINITY
    const suggestionPromise = app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all&minAnswers=2&limit=1' }).then(response => {
      suggestionsFinishedAt = performance.now()
      return response
    })
    // Let the suggestion handler enter its bounded async scan before the
    // liveness request starts. A synchronous scan makes health wait behind it.
    await new Promise<void>(resolve => setImmediate(resolve))
    const healthPromise = app.inject({ method: 'GET', url: '/health' }).then(response => {
      healthFinishedAt = performance.now()
      return response
    })
    const suggestions = await suggestionPromise
    const health = await healthPromise
    expect(suggestions.statusCode, suggestions.body).toBe(200)
    expect(health.statusCode, health.body).toBe(200)
    expect(healthFinishedAt).toBeLessThan(suggestionsFinishedAt)
    expect(healthFinishedAt - started).toBeLessThan(5_000)
  }, 30_000)

  it('refuses oversized stored prose before an exact scan with narrowing guidance', async () => {
    db.update(querySnapshots).set({ answerText: 'x'.repeat(200_001) }).where(eq(querySnapshots.id, 'snapshot_a')).run()
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all' })
    expect(response.statusCode, response.body).toBe(400)
    expect(response.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { reason: 'competitor-suggestions-work-limit', maxAnswerCharacters: 200_000 },
    })
    expect(response.json().error.message).toContain('Narrow the window')
  })

  it('refuses an exact suggestion read above the answer-text cap with narrowing guidance', async () => {
    db.update(projects).set({ ownedUrlPrefixes: ['github.com/Demo/catalog'] }).where(eq(projects.id, 'project_demo')).run()
    const rows = Array.from({ length: 10_001 }, (_, index) => ({
      id: `snapshot_cap_${index}`,
      runId: 'run_complete',
      queryId: 'query_demo',
      provider: 'openai',
      citationState: 'not-cited' as const,
      answerMentioned: false,
      answerText: 'Rival House is a useful choice.',
      rawResponse: 'raw provider response must not be hydrated for the refused read',
      citedDomains: ['rival.example'],
      citedUrls: null,
      captureStatus: 'unsupported' as const,
      competitorOverlap: [],
      location: null,
      createdAt: NOW,
    }))
    for (let offset = 0; offset < rows.length; offset += 500) db.insert(querySnapshots).values(rows.slice(offset, offset + 500)).run()

    const prepareSpy = vi.spyOn(db.$client, 'prepare')
    try {
      const response = await app.inject({ method: 'GET', url: '/api/v1/projects/demo/competitor-suggestions?window=all&minAnswers=2' })
      expect(response.statusCode).toBe(400)
      expect(response.json()).toMatchObject({
        error: {
          code: 'VALIDATION_ERROR',
          details: {
            reason: 'competitor-suggestions-answer-cap',
            eligibleAnswers: 10_005,
            maxAnswers: 10_000,
            window: 'all',
            groupKey: null,
          },
        },
      })
      expect(response.body).not.toContain('raw provider response')
      const snapshotReads = prepareSpy.mock.calls
        .map(([sql]) => sql)
        .filter(sql => /from\s+["`]query_snapshots["`]/i.test(sql))
      expect(snapshotReads.length).toBeGreaterThan(0)
      expect(snapshotReads.every(sql => !/\banswer_text\b/i.test(sql))).toBe(true)
      expect(snapshotReads.every(sql => !/\braw_response\b/i.test(sql))).toBe(true)
    } finally {
      prepareSpy.mockRestore()
    }
  })

  it('hydrates only eligible rows after filtering and preserves exact within-cap counts', () => {
    const population = selectLandscapePopulation({ db }, 'demo', { window: 'all', queryClass: 'all' }, {
      runIds: ['run_complete', 'run_probe', 'run_partial', 'run_failed'],
      answerTextCap: 4,
    })
    expect(population.eligibleSnapshots).toHaveLength(4)
    expect(population.excludedProbeResults).toBe(1)
    expect(population.excludedNonCompletedResults).toBe(1)
    expect(population.eligibleSnapshots.every(snapshot => snapshot.answerText !== null)).toBe(true)
    expect(population.inScope.filter(snapshot => snapshot.runId === 'run_probe' || snapshot.runId === 'run_failed').every(snapshot => snapshot.answerText === null)).toBe(true)
    expect(population.eligibleSnapshots.every(snapshot => snapshot.rawResponse === null)).toBe(true)
  })
})
