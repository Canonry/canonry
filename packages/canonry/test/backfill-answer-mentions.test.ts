import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  competitors,
  createClient,
  queries,
  projects,
  querySnapshots,
  runs,
} from '@canonry/canonry-db'
import { eq } from 'drizzle-orm'
import { RunKinds } from '@canonry/canonry-contracts'
import { backfillAnswerMentionsCommand } from '../src/commands/backfill.js'

describe('backfill answer-mentions', () => {
  let tmpDir: string
  let configDir: string
  let dbPath: string
  let db: ReturnType<typeof createClient>
  let originalConfigDir: string | undefined

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-backfill-mentions-'))
    configDir = path.join(tmpDir, 'config')
    fs.mkdirSync(configDir, { recursive: true })
    dbPath = path.join(tmpDir, 'canonry.db')
    db = createTestDatabase(dbPath)

    originalConfigDir = process.env.CANONRY_CONFIG_DIR
    process.env.CANONRY_CONFIG_DIR = configDir
    fs.writeFileSync(
      path.join(configDir, 'config.yaml'),
      JSON.stringify({
        apiUrl: 'http://localhost:4100',
        database: dbPath,
        apiKey: 'cnry_test_key',
        providers: {},
      }),
      'utf-8',
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (originalConfigDir === undefined) {
      delete process.env.CANONRY_CONFIG_DIR
    } else {
      process.env.CANONRY_CONFIG_DIR = originalConfigDir
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function seedAnswerVisibilityRun(opts: {
    projectName: string
    competitorDomains: string[]
  }): { projectId: string; runId: string; queryId: string } {
    const projectId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const queryId = crypto.randomUUID()
    const now = new Date().toISOString()

    db.insert(projects).values({
      id: projectId,
      name: opts.projectName,
      displayName: 'Acme IQ',
      canonicalDomain: 'acme-iq.example.com',
      ownedDomains: '[]',
      country: 'US',
      language: 'en',
      providers: '["openai"]',
      createdAt: now,
      updatedAt: now,
    }).run()

    for (const domain of opts.competitorDomains) {
      db.insert(competitors).values({
        id: crypto.randomUUID(),
        projectId,
        domain,
        createdAt: now,
      }).run()
    }

    db.insert(runs).values({
      id: runId,
      projectId,
      kind: RunKinds['answer-visibility'],
      status: 'completed',
      trigger: 'manual',
      createdAt: now,
    }).run()

    db.insert(queries).values({
      id: queryId,
      projectId,
      query: 'instant roof estimate',
      createdAt: now,
    }).run()

    return { projectId, runId, queryId }
  }

  it('clears stale competitorOverlap when a stored subdomained competitor caused a brand-token false match', async () => {
    // Pre-fix data: stored competitor `offers.quotebird.test`, the original code
    // pulled `offers` as the brand label and word-boundary matched it against
    // the prose word "offers", marking the snapshot as having competitor
    // overlap when in fact Quotebird isn't mentioned at all.
    const { runId, queryId } = seedAnswerVisibilityRun({
      projectName: 'acme-iq',
      competitorDomains: ['offers.quotebird.test'],
    })
    const now = new Date().toISOString()

    const snapshotId = crypto.randomUUID()
    db.insert(querySnapshots).values({
      id: snapshotId,
      runId,
      queryId,
      provider: 'openai',
      model: 'gpt-5',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: 'Northwind Solar Systems offers a white-label lead generation tool. Acme IQ uses AI-driven estimates.',
      citedDomains: [],
      competitorOverlap: ['offers.quotebird.test'],
      recommendedCompetitors: [],
      rawResponse: JSON.stringify({ groundingSources: [], searchQueries: [] }),
      createdAt: now,
    }).run()

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerMentionsCommand({ project: 'acme-iq', format: 'json' })
    const result = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0] ?? '{}'))

    expect(result.examined).toBe(1)
    expect(result.updated).toBe(1)

    const snapshot = db
      .select()
      .from(querySnapshots)
      .where(eq(querySnapshots.id, snapshotId))
      .get()
    expect(snapshot!.competitorOverlap).toEqual([])
    expect(snapshot!.answerMentioned).toBe(true)
  })

  it('recomputes a stored mention that came only from citation chips to not mentioned', async () => {
    // Shape of an OpenAI web-search answer: the brand is only in the inline
    // source chips. Rows written before the prose rule stored `true`.
    const { runId, queryId } = seedAnswerVisibilityRun({ projectName: 'acme-iq-chips', competitorDomains: [] })
    const now = new Date().toISOString()
    const chipsOnlyId = crypto.randomUUID()
    const proseId = crypto.randomUUID()
    const chips = '([acme-iq.example.com](https://acme-iq.example.com/estimates?utm_source=chatgpt.com), [Acme IQ](https://acme-iq.example.com/about?utm_source=chatgpt.com))'
    for (const [id, answerText] of [
      [chipsOnlyId, `Instant roof estimates usually come from satellite measurements. ${chips}`],
      [proseId, `Acme IQ gives instant roof estimates from satellite measurements. ${chips}`],
    ] as const) {
      db.insert(querySnapshots).values({
        id,
        runId,
        queryId,
        provider: 'openai',
        model: 'gpt-5',
        citationState: 'cited',
        answerMentioned: true,
        answerText,
        citedDomains: ['acme-iq.example.com'],
        competitorOverlap: [],
        recommendedCompetitors: [],
        rawResponse: JSON.stringify({ groundingSources: [], searchQueries: [] }),
        createdAt: now,
      }).run()
    }

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerMentionsCommand({ project: 'acme-iq-chips', format: 'json' })
    const result = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0] ?? '{}'))

    expect(result).toMatchObject({ examined: 2, updated: 1, mentioned: 1 })
    const stored = (id: string) => db.select().from(querySnapshots).where(eq(querySnapshots.id, id)).get()!
    expect(stored(chipsOnlyId).answerMentioned).toBe(false)
    expect(stored(chipsOnlyId).citationState).toBe('cited')
    expect(stored(proseId).answerMentioned).toBe(true)
  })

  it('still flags overlap when the answer text mentions the registrable brand', async () => {
    const { runId, queryId } = seedAnswerVisibilityRun({
      projectName: 'acme-iq-positive',
      competitorDomains: ['offers.quotebird.test'],
    })
    const now = new Date().toISOString()

    const snapshotId = crypto.randomUUID()
    db.insert(querySnapshots).values({
      id: snapshotId,
      runId,
      queryId,
      provider: 'openai',
      model: 'gpt-5',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: 'Brokers turn to Quotebird when they need quick install quotes.',
      citedDomains: [],
      competitorOverlap: [],
      recommendedCompetitors: [],
      rawResponse: JSON.stringify({ groundingSources: [], searchQueries: [] }),
      createdAt: now,
    }).run()

    vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerMentionsCommand({ project: 'acme-iq-positive', format: 'json' })

    const snapshot = db
      .select()
      .from(querySnapshots)
      .where(eq(querySnapshots.id, snapshotId))
      .get()
    expect(snapshot!.competitorOverlap).toEqual(['offers.quotebird.test'])
  })

  it('updates snapshots from providers without a reparse adapter (covers the gap left by answer-visibility backfill)', async () => {
    // CDP/local providers don't have a reparse adapter, so the existing
    // `backfill answer-visibility` command would skip recomputing
    // competitorOverlap/recommendedCompetitors for them. This lighter
    // backfill works off stored data and patches that gap.
    const { runId, queryId } = seedAnswerVisibilityRun({
      projectName: 'cdp-project',
      competitorDomains: ['offers.quotebird.test'],
    })
    const now = new Date().toISOString()

    const snapshotId = crypto.randomUUID()
    db.insert(querySnapshots).values({
      id: snapshotId,
      runId,
      queryId,
      provider: 'cdp',
      model: 'chrome',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: 'Northwind Solar Systems offers a white-label lead generation tool.',
      citedDomains: [],
      competitorOverlap: ['offers.quotebird.test'],
      recommendedCompetitors: [],
      rawResponse: '{}',
      createdAt: now,
    }).run()

    vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerMentionsCommand({ project: 'cdp-project', format: 'json' })

    const snapshot = db
      .select()
      .from(querySnapshots)
      .where(eq(querySnapshots.id, snapshotId))
      .get()
    expect(snapshot!.competitorOverlap).toEqual([])
    // answerMentioned remains false — the answer doesn't mention Acme IQ.
    expect(snapshot!.answerMentioned).toBe(false)
  })

  it('is idempotent — a second run reports zero updates', async () => {
    const { runId, queryId } = seedAnswerVisibilityRun({
      projectName: 'idempotent-project',
      competitorDomains: ['offers.quotebird.test'],
    })
    const now = new Date().toISOString()

    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId,
      queryId,
      provider: 'openai',
      model: 'gpt-5',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: 'Northwind Solar Systems offers a white-label lead generation tool. Acme IQ uses AI-driven estimates.',
      citedDomains: [],
      competitorOverlap: ['offers.quotebird.test'],
      recommendedCompetitors: [],
      rawResponse: JSON.stringify({ groundingSources: [], searchQueries: [] }),
      createdAt: now,
    }).run()

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await backfillAnswerMentionsCommand({ project: 'idempotent-project', format: 'json' })
    const first = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0] ?? '{}'))
    expect(first.updated).toBe(1)

    await backfillAnswerMentionsCommand({ project: 'idempotent-project', format: 'json' })
    const second = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0] ?? '{}'))
    expect(second.examined).toBe(1)
    expect(second.updated).toBe(0)
  })

  it('does not touch citationState, citedDomains, or rawResponse', async () => {
    // The PR fixed only brand-token matching; the citation path is unchanged.
    // This backfill must not modify those columns even if it could.
    const { runId, queryId } = seedAnswerVisibilityRun({
      projectName: 'preserves-citation-state',
      competitorDomains: ['offers.quotebird.test'],
    })
    const now = new Date().toISOString()

    const snapshotId = crypto.randomUUID()
    const originalRawResponse = JSON.stringify({
      groundingSources: [{ uri: 'https://acme-iq.example.com/docs', title: 'Acme IQ Docs' }],
      searchQueries: ['instant roof estimate'],
      apiResponse: { foo: 'bar' },
    })
    db.insert(querySnapshots).values({
      id: snapshotId,
      runId,
      queryId,
      provider: 'openai',
      model: 'gpt-5',
      citationState: 'cited',
      answerMentioned: false,
      answerText: 'Northwind Solar Systems offers a white-label lead generation tool.',
      citedDomains: ['acme-iq.example.com'],
      competitorOverlap: ['offers.quotebird.test'],
      recommendedCompetitors: [],
      rawResponse: originalRawResponse,
      createdAt: now,
    }).run()

    vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerMentionsCommand({ project: 'preserves-citation-state', format: 'json' })

    const snapshot = db
      .select()
      .from(querySnapshots)
      .where(eq(querySnapshots.id, snapshotId))
      .get()
    expect(snapshot!.citationState).toBe('cited')
    expect(snapshot!.citedDomains).toEqual(['acme-iq.example.com'])
    expect(snapshot!.rawResponse).toBe(originalRawResponse)
  })

  it('only processes answer-visibility runs', async () => {
    const { projectId, queryId } = seedAnswerVisibilityRun({
      projectName: 'mixed-runs',
      competitorDomains: ['offers.quotebird.test'],
    })
    const now = new Date().toISOString()

    const auditRunId = crypto.randomUUID()
    db.insert(runs).values({
      id: auditRunId,
      projectId,
      kind: RunKinds['site-audit'],
      status: 'completed',
      trigger: 'manual',
      createdAt: now,
    }).run()

    const auditSnapshotId = crypto.randomUUID()
    db.insert(querySnapshots).values({
      id: auditSnapshotId,
      runId: auditRunId,
      queryId,
      provider: 'openai',
      model: 'gpt-5',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: 'Northwind Solar Systems offers a white-label lead generation tool.',
      citedDomains: [],
      competitorOverlap: ['offers.quotebird.test'],
      recommendedCompetitors: [],
      rawResponse: '{}',
      createdAt: now,
    }).run()

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerMentionsCommand({ project: 'mixed-runs', format: 'json' })
    const result = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0] ?? '{}'))

    // The site-audit snapshot was not touched.
    expect(result.examined).toBe(0)

    const auditSnapshot = db
      .select()
      .from(querySnapshots)
      .where(eq(querySnapshots.id, auditSnapshotId))
      .get()
    expect(auditSnapshot!.competitorOverlap).toEqual(['offers.quotebird.test'])
  })

  it('--dry-run reports would-update count without writing to the DB', async () => {
    const { runId, queryId } = seedAnswerVisibilityRun({
      projectName: 'dry-run-project',
      competitorDomains: ['offers.quotebird.test'],
    })
    const now = new Date().toISOString()

    const snapshotId = crypto.randomUUID()
    const originalCompetitorOverlap = '["offers.quotebird.test"]'
    db.insert(querySnapshots).values({
      id: snapshotId,
      runId,
      queryId,
      provider: 'openai',
      model: 'gpt-5',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: 'Northwind Solar Systems offers a white-label lead generation tool.',
      citedDomains: [],
      competitorOverlap: originalCompetitorOverlap,
      recommendedCompetitors: [],
      rawResponse: JSON.stringify({ groundingSources: [], searchQueries: [] }),
      createdAt: now,
    }).run()

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await backfillAnswerMentionsCommand({ project: 'dry-run-project', dryRun: true, format: 'json' })
    const result = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0] ?? '{}'))

    expect(result.dryRun).toBe(true)
    expect(result.examined).toBe(1)
    expect(result.updated).toBe(0)
    expect(result.wouldUpdate).toBe(1)

    // Snapshot must be untouched
    const snapshot = db
      .select()
      .from(querySnapshots)
      .where(eq(querySnapshots.id, snapshotId))
      .get()
    expect(snapshot!.competitorOverlap).toBe(originalCompetitorOverlap)
  })
})
