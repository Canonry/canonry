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
import { geminiAdapter } from '@canonry/canonry-provider-gemini'
import { IntelligenceService } from '../src/intelligence-service.js'
import { JobRunner } from '../src/job-runner.js'
import { ProviderRegistry } from '../src/provider-registry.js'
import { backfillAnswerVisibilityCommand } from '../src/commands/backfill.js'
import { storeAdvancedRun } from './helpers/advanced-plan.js'
import { claimSentimentAssessment } from './helpers/sentiment-assessment.js'

describe('backfill answer-visibility provider reparsing', () => {
  let tmpDir: string
  let configDir: string
  let dbPath: string
  let db: ReturnType<typeof createClient>
  let originalConfigDir: string | undefined

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-backfill-provider-'))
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
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('scores resolved Gemini pages at dispatch and changes history only on an explicit, repeatable backfill', async () => {
    const now = new Date().toISOString()
    const project = 'canonry-oss'
    const prefix = 'github.com/Canonry/canonry'
    const destination = 'https://github.com/Canonry/canonry?utm_source=openai'
    const redirect = 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ705bb54e'
    const source = { uri: redirect, title: 'github.com' }
    const answer = 'This open-source tool tracks which sources AI search engines cite.'
    db.insert(projects).values({ id: project, name: project, displayName: 'Canonry', canonicalDomain: 'canonry.ai',
      country: 'US', language: 'en', providers: ['gemini'], createdAt: now, updatedAt: now }).run()
    db.insert(queries).values({ id: 'q', projectId: project, query: 'Open source AI search monitoring tools', createdAt: now }).run()
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
      expect(String(url)).toBe(redirect)
      return new Response(null, { status: 302, headers: { Location: destination } })
    })
    const registry = new ProviderRegistry()
    registry.register({
      ...geminiAdapter,
      async executeTrackedQuery() {
        return { provider: 'gemini', model: 'gemini-2.5-flash', groundingSources: [source], searchQueries: [],
          rawResponse: { candidates: [{ content: { parts: [{ text: answer }] }, groundingMetadata: {
            groundingChunks: [{ web: source }], groundingSupports: [{ segment: { text: answer }, groundingChunkIndices: [0] }],
          } }] } }
      },
    }, { provider: 'gemini', apiKey: 'test', quotaPolicy: { maxConcurrency: 1, maxRequestsPerMinute: 6000, maxRequestsPerDay: 100 } })
    const runner = new JobRunner(db, registry)
    async function sweep(id: string) {
      db.insert(runs).values({ id, projectId: project, status: 'queued', createdAt: now }).run()
      await runner.executeRun(id, project)
    }
    const rows = () => db.select().from(querySnapshots).orderBy(querySnapshots.runId).all()
    await sweep('first')
    expect(rows()).toMatchObject([{ citationState: 'not-cited', citedUrls: [destination], answerMentioned: false }])
    db.update(projects).set({ ownedUrlPrefixes: [prefix] }).run()
    await sweep('second')
    expect(rows()).toMatchObject([{ citationState: 'not-cited' }, { citationState: 'cited', answerMentioned: false }])

    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    async function backfill(updated: number) {
      await backfillAnswerVisibilityCommand({ project, format: 'json' })
      expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toMatchObject({ examined: 2, updated, mentioned: 0 })
    }
    await backfill(1)
    expect(rows().map(row => row.citationState)).toEqual(['cited', 'cited'])
    await backfill(0)
    db.update(projects).set({ ownedUrlPrefixes: [] }).run()
    await backfill(2)
    expect(rows().map(row => row.citationState)).toEqual(['not-cited', 'not-cited'])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps the repository credited by a backfill when a different co-cited repository becomes owned', async () => {
    const now = '2026-11-01T10:00:00Z'
    const later = '2026-11-02T10:00:00Z'
    const repo = 'github.com/Canonry/canonry'
    const sibling = 'github.com/Canonry/agent-readiness'
    db.insert(projects).values({ id: 'p', name: 'p', displayName: 'Canonry', canonicalDomain: 'canonry.ai',
      ownedUrlPrefixes: [repo], country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
    db.insert(runs).values({ id: 'first', projectId: 'p', status: 'completed', createdAt: now,
      citationOwnership: { domains: ['canonry.ai'], ownedUrlPrefixes: [] } }).run()
    const answer = { provider: 'cdp:chatgpt', queryText: 'Open source AI search tools', citationState: 'not-cited' as const,
      answerText: 'These projects publish their source code.' }
    db.insert(querySnapshots).values({ ...answer, id: 'a', runId: 'first', createdAt: now, citedDomains: ['github.com'],
      citedUrls: ['https://' + sibling, 'https://' + repo] }).run()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerVisibilityCommand({ project: 'p' })
    db.update(projects).set({ ownedUrlPrefixes: [sibling] }).run()
    db.insert(runs).values({ id: 'second', projectId: 'p', status: 'completed', createdAt: later }).run()
    db.insert(querySnapshots).values({ ...answer, id: 'b', runId: 'second', createdAt: later, citedDomains: [] }).run()
    const result = new IntelligenceService(db).analyzeAndPersist('second', 'p')
    expect(result?.regressions).toMatchObject([{ previousCitationUrl: repo }])
  })

  it('rescores cached browser links without a provider reparser and leaves unmeasured rows alone', async () => {
    const now = new Date().toISOString()
    db.insert(projects).values({ id: 'p', name: 'p', displayName: 'Canonry', canonicalDomain: 'canonry.ai',
      ownedUrlPrefixes: ['github.com/Canonry/canonry'], country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
    db.insert(runs).values({ id: 'run', projectId: 'p', status: 'completed', createdAt: now }).run()
    for (const [id, citationState] of [['a', 'not-cited'], ['b', 'not-measured']] as const) {
      db.insert(querySnapshots).values({ id, runId: 'run', provider: 'cdp:chatgpt', queryText: 'Open source tools',
        citationState, answerText: 'The project publishes its source code.', citedDomains: ['github.com'], createdAt: now,
        rawResponse: JSON.stringify({ groundingSources: [{ uri: 'https://github.com/Canonry/canonry', title: 'GitHub' }] }) }).run()
    }
    vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerVisibilityCommand({ project: 'p' })
    expect(db.select().from(querySnapshots).orderBy(querySnapshots.id).all().map(row => row.citationState)).toEqual(['cited', 'not-measured'])
  })

  it('rebuilds routed mentions and citations from stored OpenRouter annotations while preserving model identity', async () => {
    const projectId = crypto.randomUUID(); const runId = crypto.randomUUID(); const now = new Date().toISOString()
    const route = 'openrouter:google/gemini-3.1-flash-lite'
    db.insert(projects).values({ id: projectId, name: 'router-backfill', displayName: 'Northstar', canonicalDomain: 'example.com', country: 'US', language: 'en', providers: ['gemini', route], createdAt: now, updatedAt: now }).run()
    db.insert(runs).values({ id: runId, projectId, status: 'completed', kind: RunKinds['answer-visibility'], createdAt: now }).run()
    const id = crypto.randomUUID()
    db.insert(querySnapshots).values({ id, runId, provider: route, model: 'google/gemini-3.1-flash-lite', servedModel: 'google/gemini-3.1-flash-lite-served',
      queryText: 'widget suppliers', answerText: 'Stale answer', answerMentioned: true, citationState: 'not-cited', citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: now,
      rawResponse: JSON.stringify({ apiResponse: { model: 'google/gemini-3.1-flash-lite-served', choices: [{ message: {
        content: 'Several widget suppliers exist. https://uncited.example', annotations: [{ type: 'url_citation', url_citation: { url: 'https://example.com/widgets' } }],
      } }] } }),
    }).run()
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerVisibilityCommand({ project: 'router-backfill', format: 'json' })
    expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toMatchObject({ examined: 1, reparsed: 1, updated: 1, mentioned: 0 })
    expect(db.select().from(querySnapshots).where(eq(querySnapshots.id, id)).get()).toMatchObject({
      provider: route, model: 'google/gemini-3.1-flash-lite', servedModel: 'google/gemini-3.1-flash-lite-served',
      answerMentioned: false, citationState: 'cited', citedDomains: ['example.com'], answerText: 'Several widget suppliers exist. https://uncited.example',
    })
  })

  it('reprocesses stored OpenAI, Claude, and Perplexity snapshot payloads', async () => {
    const projectId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const now = new Date().toISOString()
    const projectName = 'provider-backfill'

    db.insert(projects).values({
      id: projectId,
      name: projectName,
      displayName: 'Canonry',
      canonicalDomain: 'canonry.ai',
      ownedDomains: '[]',
      country: 'US',
      language: 'en',
      providers: '["openai","claude","perplexity"]',
      createdAt: now,
      updatedAt: now,
    }).run()

    db.insert(competitors).values({
      id: crypto.randomUUID(),
      projectId,
      domain: 'competitor.com',
      createdAt: now,
    }).run()

    db.insert(runs).values({
      id: runId,
      projectId,
      kind: 'answer-visibility',
      status: 'completed',
      trigger: 'manual',
      createdAt: now,
    }).run()

    const openAiQueryId = crypto.randomUUID()
    const claudeQueryId = crypto.randomUUID()
    const perplexityQueryId = crypto.randomUUID()
    db.insert(queries).values([
      { id: openAiQueryId, projectId, query: 'canonry pricing', createdAt: now },
      { id: claudeQueryId, projectId, query: 'canonry audit workflow', createdAt: now },
      { id: perplexityQueryId, projectId, query: 'canonry alternatives', createdAt: now },
    ]).run()

    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId,
      queryId: openAiQueryId,
      provider: 'openai',
      model: 'gpt-5.4',
      citationState: 'cited',
      answerMentioned: false,
      answerText: 'Old answer text',
      citedDomains: ['canonry.ai'],
      competitorOverlap: [],
      recommendedCompetitors: [],
      rawResponse: JSON.stringify({
        model: 'gpt-5.4',
        groundingSources: [{ uri: 'https://canonry.ai/stale', title: 'Stale source' }],
        searchQueries: [],
        apiResponse: {
          output: [
            {
              type: 'web_search_call',
              action: {
                type: 'search',
                query: 'canonry pricing',
                queries: ['canonry pricing', 'canonry alternatives'],
              },
            },
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: 'Canonry offers pricing guides and implementation support.',
                  annotations: [
                    {
                      type: 'url_citation',
                      url: 'https://canonry.ai/pricing',
                      title: 'Canonry pricing',
                    },
                  ],
                },
              ],
            },
          ],
        },
      }),
      createdAt: now,
    }).run()

    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId,
      queryId: claudeQueryId,
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: '',
      citedDomains: [],
      competitorOverlap: [],
      recommendedCompetitors: [],
      rawResponse: JSON.stringify({
        model: 'claude-sonnet-4-6',
        groundingSources: [{ uri: 'https://competitor.com/review', title: 'Competitor review' }],
        searchQueries: [],
        apiResponse: {
          content: [
            {
              type: 'server_tool_use',
              name: 'web_search',
              input: { query: 'canonry audit workflow' },
            },
            {
              type: 'web_search_tool_result',
              content: [
                { type: 'web_search_result', url: 'https://competitor.com/review', title: 'Competitor review' },
              ],
            },
            {
              type: 'text',
              text: 'Canonry publishes audit workflows for answer visibility teams.',
              citations: [
                {
                  type: 'web_search_result_location',
                  url: 'https://canonry.ai/blog/audit-workflow',
                  title: 'Canonry audit workflow',
                },
              ],
            },
          ],
        },
      }),
      createdAt: now,
    }).run()

    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId,
      queryId: perplexityQueryId,
      provider: 'perplexity',
      model: 'sonar',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: 'Perplexity answer',
      citedDomains: ['competitor.com'],
      competitorOverlap: ['competitor.com'],
      recommendedCompetitors: [],
      rawResponse: JSON.stringify({
        model: 'sonar',
        groundingSources: [{ uri: 'https://competitor.com/alt', title: '' }],
        searchQueries: ['canonry alternatives'],
        apiResponse: {
          choices: [{ message: { content: 'Competitor is often compared with Canonry.' } }],
          citations: ['https://competitor.com/alt'],
        },
      }),
      createdAt: now,
    }).run()

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerVisibilityCommand({ project: projectName, format: 'json' })
    expect(logSpy).toHaveBeenCalled()

    const snapshots = db
      .select()
      .from(querySnapshots)
      .where(eq(querySnapshots.runId, runId))
      .all()

    const openAiSnapshot = snapshots.find(snapshot => snapshot.provider === 'openai')
    expect(openAiSnapshot?.answerMentioned).toBe(true)
    expect(JSON.parse(openAiSnapshot!.rawResponse!)).toMatchObject({
      searchQueries: ['canonry pricing', 'canonry alternatives'],
      groundingSources: [{ uri: 'https://canonry.ai/pricing', title: 'Canonry pricing' }],
    })

    const claudeSnapshot = snapshots.find(snapshot => snapshot.provider === 'claude')
    expect(claudeSnapshot?.citationState).toBe('cited')
    expect(claudeSnapshot?.answerMentioned).toBe(true)
    expect(claudeSnapshot!.citedDomains).toEqual(['canonry.ai'])
    expect(JSON.parse(claudeSnapshot!.rawResponse!)).toMatchObject({
      searchQueries: ['canonry audit workflow'],
      groundingSources: [{ uri: 'https://canonry.ai/blog/audit-workflow', title: 'Canonry audit workflow' }],
    })

    const perplexitySnapshot = snapshots.find(snapshot => snapshot.provider === 'perplexity')
    expect(JSON.parse(perplexitySnapshot!.rawResponse!)).toMatchObject({
      searchQueries: [],
      groundingSources: [{ uri: 'https://competitor.com/alt', title: '' }],
    })
  })

  it('uses Gemini grounding supports during snapshot reprocessing when available', async () => {
    const projectId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const queryId = crypto.randomUUID()
    const now = new Date().toISOString()
    const projectName = 'gemini-backfill'

    db.insert(projects).values({
      id: projectId,
      name: projectName,
      displayName: 'Canonry',
      canonicalDomain: 'canonry.ai',
      ownedDomains: '[]',
      country: 'US',
      language: 'en',
      providers: '["gemini"]',
      createdAt: now,
      updatedAt: now,
    }).run()

    db.insert(runs).values({
      id: runId,
      projectId,
      kind: 'answer-visibility',
      status: 'completed',
      trigger: 'manual',
      createdAt: now,
    }).run()

    db.insert(queries).values({
      id: queryId,
      projectId,
      query: 'answer visibility tools',
      createdAt: now,
    }).run()

    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId,
      queryId,
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      citationState: 'not-cited',
      answerMentioned: false,
      answerText: '',
      citedDomains: ['retrieved-only.example.com', 'canonry.ai'],
      competitorOverlap: [],
      recommendedCompetitors: [],
      rawResponse: JSON.stringify({
        model: 'gemini-2.5-flash',
        groundingSources: [
          { uri: 'https://retrieved-only.example.com/post', title: 'Retrieved only' },
          { uri: 'https://canonry.ai/docs', title: 'Canonry Docs' },
        ],
        searchQueries: ['answer visibility tools'],
        apiResponse: {
          candidates: [
            {
              content: {
                parts: [{ text: 'Canonry is a strong option for answer visibility monitoring.' }],
              },
              groundingMetadata: {
                webSearchQueries: ['answer visibility tools'],
                groundingChunks: [
                  { web: { uri: 'https://retrieved-only.example.com/post', title: 'Retrieved only' } },
                  { web: { uri: 'https://canonry.ai/docs', title: 'Canonry Docs' } },
                ],
                groundingSupports: [{ groundingChunkIndices: [1] }],
              },
            },
          ],
        },
      }),
      createdAt: now,
    }).run()

    vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerVisibilityCommand({ project: projectName, format: 'json' })

    const [snapshot] = db
      .select()
      .from(querySnapshots)
      .where(eq(querySnapshots.runId, runId))
      .all()

    expect(snapshot.citationState).toBe('cited')
    expect(snapshot.citedDomains).toEqual(['canonry.ai'])
    expect(JSON.parse(snapshot.rawResponse!)).toMatchObject({
      groundingSources: [{ uri: 'https://canonry.ai/docs', title: 'Canonry Docs' }],
    })
  })

  it('filters to answer-visibility runs, supports direct raw api responses, and leaves unsupported providers unchanged', async () => {
    const projectId = crypto.randomUUID()
    const answerRunId = crypto.randomUUID()
    const auditRunId = crypto.randomUUID()
    const openAiQueryId = crypto.randomUUID()
    const auditQueryId = crypto.randomUUID()
    const localQueryId = crypto.randomUUID()
    const now = new Date().toISOString()
    const projectName = 'mixed-backfill'

    db.insert(projects).values({
      id: projectId,
      name: projectName,
      displayName: 'Canonry',
      canonicalDomain: 'canonry.ai',
      ownedDomains: '[]',
      country: 'US',
      language: 'en',
      providers: '["openai","local"]',
      createdAt: now,
      updatedAt: now,
    }).run()

    db.insert(runs).values([
      {
        id: answerRunId,
        projectId,
        kind: RunKinds['answer-visibility'],
        status: 'completed',
        trigger: 'manual',
        createdAt: now,
      },
      {
        id: auditRunId,
        projectId,
        kind: RunKinds['site-audit'],
        status: 'completed',
        trigger: 'manual',
        createdAt: now,
      },
    ]).run()

    db.insert(queries).values([
      { id: openAiQueryId, projectId, query: 'canonry pricing', createdAt: now },
      { id: auditQueryId, projectId, query: 'site audit query', createdAt: now },
      { id: localQueryId, projectId, query: 'local visibility', createdAt: now },
    ]).run()

    db.insert(querySnapshots).values([
      {
        id: crypto.randomUUID(),
        runId: answerRunId,
        queryId: openAiQueryId,
        provider: 'openai',
        model: 'gpt-5.4',
        citationState: 'not-cited',
        answerMentioned: false,
        answerText: '',
        citedDomains: [],
        competitorOverlap: [],
        recommendedCompetitors: [],
        rawResponse: JSON.stringify({
          output: [
            {
              type: 'web_search_call',
              action: {
                type: 'search',
                query: 'canonry pricing',
              },
            },
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: 'Canonry publishes pricing guidance.',
                  annotations: [
                    {
                      type: 'url_citation',
                      url: 'https://canonry.ai/pricing',
                      title: 'Canonry pricing',
                    },
                  ],
                },
              ],
            },
          ],
        }),
        createdAt: now,
      },
      {
        id: crypto.randomUUID(),
        runId: answerRunId,
        queryId: localQueryId,
        provider: 'local',
        model: 'llama',
        citationState: 'not-cited',
        answerMentioned: false,
        answerText: 'Local answer without provider envelope',
        citedDomains: [],
        competitorOverlap: [],
        recommendedCompetitors: [],
        rawResponse: JSON.stringify({ foo: 'bar' }),
        createdAt: now,
      },
      {
        id: crypto.randomUUID(),
        runId: auditRunId,
        queryId: auditQueryId,
        provider: 'openai',
        model: 'gpt-5.4',
        citationState: 'not-cited',
        answerMentioned: false,
        answerText: '',
        citedDomains: [],
        competitorOverlap: [],
        recommendedCompetitors: [],
        rawResponse: JSON.stringify({
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: 'This should not be reparsed because the run kind is not answer-visibility.',
                  annotations: [
                    {
                      type: 'url_citation',
                      url: 'https://canonry.ai/should-not-change',
                      title: 'Should not change',
                    },
                  ],
                },
              ],
            },
          ],
        }),
        createdAt: now,
      },
    ]).run()

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerVisibilityCommand({ project: projectName, format: 'json' })
    const output = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0] ?? '{}'))

    expect(output.examined).toBe(2)
    expect(output.reparsed).toBe(1)

    const answerSnapshots = db
      .select()
      .from(querySnapshots)
      .where(eq(querySnapshots.runId, answerRunId))
      .all()
    const auditSnapshots = db
      .select()
      .from(querySnapshots)
      .where(eq(querySnapshots.runId, auditRunId))
      .all()

    const openAiSnapshot = answerSnapshots.find(snapshot => snapshot.provider === 'openai')
    expect(openAiSnapshot?.citationState).toBe('cited')
    expect(JSON.parse(openAiSnapshot!.rawResponse!)).toMatchObject({
      apiResponse: {
        output: [
          { type: 'web_search_call' },
          { type: 'message' },
        ],
      },
      groundingSources: [{ uri: 'https://canonry.ai/pricing', title: 'Canonry pricing' }],
    })

    const localSnapshot = answerSnapshots.find(snapshot => snapshot.provider === 'local')
    expect(localSnapshot?.answerMentioned).toBe(false)
    expect(localSnapshot?.rawResponse).toBe(JSON.stringify({ foo: 'bar' }))

    expect(auditSnapshots[0]?.citationState).toBe('not-cited')
    expect(auditSnapshots[0]?.rawResponse).toContain('should-not-change')
  })

  it('drops a sentiment verdict on text the backfill rewrote, so the rewritten answer counts again', async () => {
    const projectId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const snapshotId = crypto.randomUUID()
    const now = new Date().toISOString()
    const oldText = 'A canonry is the office of a canon in a cathedral chapter.'
    db.insert(projects).values({ id: projectId, name: 'stale-verdict', displayName: 'Canonry', canonicalDomain: 'canonry.ai', ownedDomains: '[]', country: 'US', language: 'en', providers: '["openai"]', createdAt: now, updatedAt: now }).run()
    db.insert(runs).values({ id: runId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: now }).run()
    db.insert(querySnapshots).values({
      id: snapshotId, runId, provider: 'openai', model: 'gpt-5.4', citationState: 'not-cited', answerMentioned: true, answerText: oldText,
      citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: now,
      // The stored payload now parses to a different answer than the stored text.
      rawResponse: JSON.stringify({ model: 'gpt-5.4', groundingSources: [], searchQueries: [], apiResponse: { output: [
        { type: 'message', content: [{ type: 'output_text', text: 'Canonry tracks how answer engines mention a brand.', annotations: [] }] },
      ] } }),
    }).run()
    // The worker's completion of a wrong-subject verdict on the OLD text.
    claimSentimentAssessment(db, { projectId, runId, snapshotId, answerText: oldText, subjectKey: projectId, now })('wrong-subject')
    const stored = () => db.select({ answerText: querySnapshots.answerText, answerMentioned: querySnapshots.answerMentioned, mentionIdentity: querySnapshots.mentionIdentity })
      .from(querySnapshots).where(eq(querySnapshots.id, snapshotId)).get()
    expect(stored()).toEqual({ answerText: oldText, answerMentioned: false, mentionIdentity: 'wrong-subject' })

    vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerVisibilityCommand({ project: 'stale-verdict' })

    expect(stored()).toEqual({ answerText: 'Canonry tracks how answer engines mention a brand.', answerMentioned: true, mentionIdentity: null })
  })

  describe('an answer with no text to rescore', () => {
    const BRAND = 'Canonry tracks how answer engines mention a brand.'
    const responseBody = (text: string) => ({ output: [{ type: 'message', content: [{ type: 'output_text', text, annotations: [] }] }] })
    const openAiPayload = (text: string) => JSON.stringify(responseBody(text))
    /** The envelope a sweep stores, holding nothing a reparse would rewrite. */
    const envelope = (apiResponse: object) => JSON.stringify({ model: 'gpt-5.4', groundingSources: [], searchQueries: [], apiResponse })
    let projectId: string
    let now: string

    beforeEach(() => {
      projectId = crypto.randomUUID()
      now = new Date().toISOString()
      db.insert(projects).values({ id: projectId, name: 'no-text', displayName: 'Canonry', canonicalDomain: 'canonry.ai', ownedDomains: '[]', country: 'US', language: 'en', providers: '["openai"]', createdAt: now, updatedAt: now }).run()
      db.insert(runs).values({ id: 'simple', projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: now }).run()
      storeAdvancedRun(db, { id: 'advanced', projectId, now })
    })

    function storeAnswer(runId: string, id: string, answerText: string | null, answerMentioned: boolean | null, rawResponse: string | null = null) {
      db.insert(querySnapshots).values({
        id, runId, measurementExecutionId: runId === 'advanced' ? 'exec-builders' : null, provider: 'openai', model: 'gpt-5.4',
        citationState: 'not-cited', answerMentioned, answerText, rawResponse, citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: now,
      }).run()
    }

    async function backfill(dryRun = false): Promise<Record<string, unknown>> {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      await backfillAnswerVisibilityCommand({ project: 'no-text', format: 'json', dryRun })
      const output = JSON.parse(String(log.mock.calls.at(-1)?.[0])) as Record<string, unknown>
      log.mockRestore()
      return output
    }

    const stored = (id: string) => db.select({ answerText: querySnapshots.answerText, answerMentioned: querySnapshots.answerMentioned })
      .from(querySnapshots).where(eq(querySnapshots.id, id)).get()

    it('keeps its stored mention when there is no payload to reparse', async () => {
      // Scored at run time from text the rows no longer hold; null was never checked.
      storeAnswer('simple', 'mentioned', null, true)
      storeAnswer('simple', 'not-mentioned', null, false)
      storeAnswer('simple', 'unchecked', null, null)
      storeAnswer('advanced', 'portfolio', null, true)
      // The control: an answer with text is rescored.
      storeAnswer('simple', 'rescored', BRAND, false)
      const mentions = () => ['mentioned', 'not-mentioned', 'unchecked', 'portfolio', 'rescored'].map(id => stored(id)?.answerMentioned)

      expect(await backfill(true)).toMatchObject({ examined: 5, updated: 0, wouldUpdate: 1, mentioned: 3 })
      expect(mentions()).toEqual([true, false, null, true, false])
      expect(await backfill()).toMatchObject({ examined: 5, updated: 1, mentioned: 3 })
      expect(mentions()).toEqual([true, false, null, true, true])
    })

    it('is rescored from a payload that reparses, on Simple and Advanced runs', async () => {
      storeAnswer('simple', 'simple-payload', null, false, openAiPayload(BRAND))
      storeAnswer('advanced', 'portfolio-payload', null, false, openAiPayload(BRAND))

      expect(await backfill(true)).toMatchObject({ examined: 2, updated: 0, wouldUpdate: 2, mentioned: 2, reparsed: 2 })
      expect([stored('simple-payload'), stored('portfolio-payload')]).toEqual([{ answerText: null, answerMentioned: false }, { answerText: null, answerMentioned: false }])
      expect(await backfill()).toMatchObject({ examined: 2, updated: 2, mentioned: 2, reparsed: 2 })
      expect([stored('simple-payload'), stored('portfolio-payload')]).toEqual([{ answerText: BRAND, answerMentioned: true }, { answerText: BRAND, answerMentioned: true }])
    })

    it('keeps its stored text and mention when the payload reparses to no text, on Simple and Advanced runs', async () => {
      // Bodies today's parser reads no answer text from, stored beside the
      // text recorded with the answer: a response cut off while reasoning,
      // and a message that is only a line break.
      const cutOff = envelope({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'reasoning', id: 'rs_1', summary: [] }] })
      storeAnswer('simple', 'simple-cut-off', BRAND, true, cutOff)
      storeAnswer('advanced', 'portfolio-cut-off', BRAND, true, cutOff)
      storeAnswer('simple', 'simple-blank', BRAND, true, envelope(responseBody('\n')))
      // With no stored text either, the mention recorded with the answer stands.
      storeAnswer('simple', 'simple-untexted', null, true, cutOff)
      // The control: a payload that reparses to text replaces the stored text.
      const OTHER = 'Answer engines rank sites by the sources they cite.'
      storeAnswer('simple', 'rewritten', OTHER, false, envelope(responseBody(BRAND)))
      const answers = () => ['simple-cut-off', 'portfolio-cut-off', 'simple-blank', 'simple-untexted', 'rewritten'].map(id => stored(id))
      const kept = [
        { answerText: BRAND, answerMentioned: true },
        { answerText: BRAND, answerMentioned: true },
        { answerText: BRAND, answerMentioned: true },
        { answerText: null, answerMentioned: true },
      ]

      expect(await backfill(true)).toMatchObject({ examined: 5, updated: 0, wouldUpdate: 1, mentioned: 5, reparsed: 5 })
      expect(answers()).toEqual([...kept, { answerText: OTHER, answerMentioned: false }])
      expect(await backfill()).toMatchObject({ examined: 5, updated: 1, mentioned: 5, reparsed: 5 })
      expect(answers()).toEqual([...kept, { answerText: BRAND, answerMentioned: true }])
    })

    it('leaves an answer whose payload text has surrounding whitespace as stored', async () => {
      // The trim only asks whether the payload has text; the text is kept whole.
      const spaced = `\n${BRAND}\n`
      storeAnswer('simple', 'spaced', spaced, true, envelope(responseBody(spaced)))

      expect(await backfill(true)).toMatchObject({ examined: 1, updated: 0, wouldUpdate: 0, mentioned: 1, reparsed: 1 })
      expect(await backfill()).toMatchObject({ examined: 1, updated: 0, mentioned: 1, reparsed: 1 })
      expect(stored('spaced')).toEqual({ answerText: spaced, answerMentioned: true })
    })

    it('keeps its stored sources and competitors when the payload reparses to no text, on Simple and Advanced runs', async () => {
      // Stored with the sources, search and competitors read from the answer
      // when it was recorded; today's parser reads none of it from the body.
      const recorded = { groundingSources: [{ uri: 'https://canonry.ai/pricing', title: 'canonry.ai' }], searchQueries: ['canonry pricing'] }
      const cutOff = JSON.stringify({ model: 'gpt-5.4', ...recorded, apiResponse: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'web_search_call', id: 'ws_1', status: 'completed', action: { type: 'search', query: 'canonry pricing' } }, { type: 'reasoning', id: 'rs_1', summary: [] }] } })
      const storeCited = (runId: string, id: string, answerText: string | null, rawResponse: string) => db.insert(querySnapshots).values({
        id, runId, measurementExecutionId: runId === 'advanced' ? 'exec-builders' : null, provider: 'openai', model: 'gpt-5.4',
        citationState: 'cited', answerMentioned: true, answerText, rawResponse, citedDomains: ['canonry.ai'],
        competitorOverlap: ['rival.example'], recommendedCompetitors: ['Rival'], createdAt: now,
      }).run()
      storeCited('simple', 'simple-cut-off', BRAND, cutOff)
      storeCited('advanced', 'portfolio-cut-off', BRAND, cutOff)
      storeCited('simple', 'simple-untexted', null, cutOff)
      // The control: a body the parser reads, which cites nothing, replaces the stored sources.
      storeCited('simple', 'rewritten', BRAND, JSON.stringify({ model: 'gpt-5.4', ...recorded, apiResponse: responseBody(BRAND) }))
      const row = (id: string) => db.select({
        answerText: querySnapshots.answerText, answerMentioned: querySnapshots.answerMentioned, citationState: querySnapshots.citationState,
        citedDomains: querySnapshots.citedDomains, competitorOverlap: querySnapshots.competitorOverlap,
        recommendedCompetitors: querySnapshots.recommendedCompetitors, rawResponse: querySnapshots.rawResponse,
      }).from(querySnapshots).where(eq(querySnapshots.id, id)).get()
      const keptIds = ['simple-cut-off', 'portfolio-cut-off', 'simple-untexted']
      db.update(querySnapshots).set({ retrievalContract: 'native-auto-v1', retrievalStatus: 'unknown' }).where(eq(querySnapshots.id, 'simple-cut-off')).run()
      const before = keptIds.map(row)

      expect(await backfill(true)).toMatchObject({ examined: 4, updated: 0, wouldUpdate: 2, mentioned: 4, reparsed: 4, retrievalRelabeled: 1 })
      expect(await backfill()).toMatchObject({ examined: 4, updated: 2, mentioned: 4, reparsed: 4, retrievalRelabeled: 1 })
      expect(keptIds.map(row)).toEqual(before)
      expect(db.select({ contract: querySnapshots.retrievalContract, status: querySnapshots.retrievalStatus }).from(querySnapshots).where(eq(querySnapshots.id, 'simple-cut-off')).get()).toEqual({ contract: 'search-required-v1', status: 'used' })
      const rewritten = row('rewritten')
      expect([rewritten?.citationState, rewritten?.citedDomains, JSON.parse(rewritten?.rawResponse ?? '{}').groundingSources]).toEqual(['not-cited', [], []])
    })

    it('repairs Gemini and Perplexity sources when an unfinished payload has no answer prose', async () => {
      const payloads = [
        { provider: 'gemini', model: 'gemini-3.8-flash', apiResponse: {
          candidates: [{ finishReason: 'MAX_TOKENS', content: { role: 'model', parts: [] }, groundingMetadata: {
            webSearchQueries: ['Canonry pricing'], groundingChunks: [{ web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/opaque-source', title: 'canonry.ai' } }],
          } }], usageMetadata: { promptTokenCount: 210, candidatesTokenCount: 0, totalTokenCount: 465, thoughtsTokenCount: 255 },
        } },
        { provider: 'perplexity', model: 'perplexity/sonar', apiResponse: {
          id: 'resp_sources_without_message', status: 'completed', output: [{ type: 'search_results', id: 'search_1', results: [{ id: '1', url: 'https://canonry.ai/pricing', title: 'Canonry pricing', snippet: 'Track brand mentions and grounded citations across answer engines.' }] }],
          usage: { input_tokens: 43, output_tokens: 0, total_tokens: 43 },
        } },
      ]
      for (const runId of ['simple', 'advanced']) {
        for (const payload of payloads) {
          db.insert(querySnapshots).values({
            id: `${runId}-${payload.provider}`, runId, measurementExecutionId: runId === 'advanced' ? 'exec-builders' : null,
            provider: payload.provider, model: payload.model, answerText: null, answerMentioned: true, citationState: 'not-cited',
            citedDomains: ['vertexaisearch.cloud.google.com'], competitorOverlap: [], recommendedCompetitors: [],
            rawResponse: JSON.stringify({ model: payload.model, groundingSources: [], searchQueries: [], apiResponse: payload.apiResponse }), createdAt: now,
          }).run()
        }
      }
      expect(await backfill(true)).toMatchObject({ examined: 4, updated: 0, wouldUpdate: 4, mentioned: 4, reparsed: 4 })
      expect(await backfill()).toMatchObject({ examined: 4, updated: 4, mentioned: 4, reparsed: 4 })
      const rows = db.select().from(querySnapshots).all()
      expect(rows.map(row => ({ text: row.answerText, mentioned: row.answerMentioned, citation: row.citationState, domains: row.citedDomains })))
        .toEqual(Array.from({ length: 4 }, () => ({ text: null, mentioned: true, citation: 'cited', domains: ['canonry.ai'] })))
      expect(rows.every(row => JSON.parse(row.rawResponse ?? '{}').groundingSources.length === 1)).toBe(true)
    })
  })

  it('--dry-run reports would-update counts without writing to the DB', async () => {
    const projectId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const queryId = crypto.randomUUID()
    const snapshotId = crypto.randomUUID()
    const now = new Date().toISOString()
    const projectName = 'dry-run-vis'

    db.insert(projects).values({
      id: projectId, name: projectName, displayName: 'Canonry',
      canonicalDomain: 'canonry.ai', ownedDomains: '[]', country: 'US', language: 'en',
      providers: '["openai"]', createdAt: now, updatedAt: now,
    }).run()
    db.insert(runs).values({
      id: runId, projectId, kind: RunKinds['answer-visibility'],
      status: 'completed', trigger: 'manual', createdAt: now,
    }).run()
    db.insert(queries).values({
      id: queryId, projectId, query: 'canonry pricing', createdAt: now,
    }).run()

    // An OpenAI snapshot that needs an answerMentioned flip (currently false,
    // text mentions canonry → would flip to true on a real backfill).
    const originalRawResponse = JSON.stringify({
      apiResponse: {
        output: [
          { type: 'message', content: [{ type: 'output_text', text: 'Canonry costs $99/mo.' }] },
        ],
      },
    })
    const originalCitationState = 'not-cited'
    db.insert(querySnapshots).values({
      id: snapshotId,
      runId, queryId,
      provider: 'openai', model: 'gpt-5',
      citationState: originalCitationState, answerMentioned: false,
      answerText: 'Canonry costs $99/mo.',
      citedDomains: [], competitorOverlap: [], recommendedCompetitors: [],
      rawResponse: originalRawResponse, createdAt: now,
    }).run()

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    await backfillAnswerVisibilityCommand({ project: projectName, dryRun: true, format: 'json' })
    const output = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0] ?? '{}'))

    expect(output.dryRun).toBe(true)
    expect(output.examined).toBe(1)
    expect(output.updated).toBe(0)
    expect(output.wouldUpdate).toBeGreaterThanOrEqual(1)

    // Confirm the snapshot row is untouched
    const snapshot = db
      .select()
      .from(querySnapshots)
      .where(eq(querySnapshots.id, snapshotId))
      .get()
    expect(snapshot!.answerMentioned).toBe(false)
    expect(snapshot!.citationState).toBe(originalCitationState)
    expect(snapshot!.rawResponse).toBe(originalRawResponse)
  })
})
