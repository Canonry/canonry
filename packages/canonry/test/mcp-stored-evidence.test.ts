import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import { apiRoutes, hashApiKey } from '@canonry/canonry-api-routes'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys, gbpKeywordImpressions, gbpKeywordMonthly, citedSourceDetails, competitors, projects, queries,
  querySnapshots, runs, sourceOwners, type DatabaseClient,
} from '@canonry/canonry-db'
import { createCanonryMcpServer } from '../src/mcp/server.js'
import { invokeCli } from './cli-test-utils.js'

const project = 'harbor'
const createdAt = '2026-10-01T12:00:00.000Z'
const insurance = 'which online therapy providers take insurance?'
const branded = 'does Harbor Care accept insurance?'
const unrelated = 'how much does online therapy cost?'
const video = 'https://youtube.com/watch?v=AbC123Def45'
const unknownVideo = 'https://youtube.com/watch?v=JkL456Mno78'
const rival = 'riverbend.example'

function seedSweeps(db: DatabaseClient) {
  const projectId = project
  db.insert(projects).values({
    id: projectId, name: project, displayName: 'Harbor Care', canonicalDomain: 'harborcare.example',
    country: 'US', language: 'en', providers: ['openai', 'gemini'], createdAt, updatedAt: createdAt,
  }).run()
  db.insert(competitors).values({ id: 'rival', projectId, domain: rival, aliases: ['Riverbend Health'], createdAt }).run()
  for (const query of [insurance, branded, unrelated]) {
    db.insert(queries).values({ id: query, projectId, query, createdAt }).run()
  }
  for (const [id, at] of [['first', '2026-10-02T12:00:00.000Z'], ['last', '2026-10-09T12:00:00.000Z']] as const) {
    db.insert(runs).values({ id, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: at, finishedAt: at }).run()
    function answer(query: string, provider: string, answerText: string, answerMentioned: boolean, citedUrls: string[] = [], recommendedCompetitors: string[] = []) {
      db.insert(querySnapshots).values({
        id: `${id}-${query}-${provider}`, runId: id, queryId: query, queryText: query, provider, answerText, answerMentioned,
        citationState: 'not-cited', retrievalStatus: 'used', captureStatus: 'complete', citedUrls,
        citedDomains: citedUrls.map(url => new URL(url).hostname), recommendedCompetitors, createdAt: at,
      }).run()
    }
    if (id === 'first') {
      answer(insurance, 'openai', 'Try Harbor Care or Riverbend Health. Riverbend Health lists accepted plans.', true,
        [video, 'https://www.reddit.com/r/therapy/comments/abc123/coverage/'])
      answer(insurance, 'gemini', 'Bright Fern accepts several plans. Check your network first.', false, [], ['Bright Fern'])
    } else {
      answer(insurance, 'openai', 'Bright Fern and Riverbend Health both publish plan lists.', false,
        ['https://youtu.be/AbC123Def45?t=30', unknownVideo])
      answer(insurance, 'gemini', 'Riverbend Health has a coverage checker.', false)
    }
    answer(branded, 'openai', 'Harbor Care lists accepted insurance plans.', true)
    answer(unrelated, 'gemini', 'Bright Fern lists the price before booking.', false)
  }
  const pattern = 'youtube.com/@riverbendhealth'
  db.insert(sourceOwners).values({ id: 'owner', projectId, pattern, owner: 'competitor', competitorDomain: rival, createdAt, updatedAt: createdAt }).run()
  db.insert(citedSourceDetails).values({
    id: 'video', projectId, url: video, platform: 'youtube', status: 'found', title: 'How to check your coverage',
    accountKey: pattern, accountName: 'Riverbend Health', fetchedAt: '2026-10-10T12:00:00.000Z',
  }).run()
}

const requests = new WeakMap<Client, string[]>()

async function connectEvidence(seed?: (db: DatabaseClient) => void) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-stored-evidence-'))
  const database = path.join(directory, 'test.db')
  const db = createTestDatabase(database)
  const app = Fastify()
  onTestFinished(async () => {
    await app.close()
    db.$client.close()
    vi.unstubAllEnvs()
    fs.rmSync(directory, { recursive: true, force: true })
  })
  seedSweeps(db)
  seed?.(db)
  const apiKey = 'cnry_stored_evidence_reader'
  db.insert(apiKeys).values({
    id: 'reader', name: 'Reader', keyHash: hashApiKey(apiKey), keyPrefix: apiKey.slice(0, 8),
    scopes: ['read'], projectId: project, createdAt,
  }).run()
  const reads: string[] = []
  app.addHook('onRequest', async request => {
    if (request.url.startsWith('/canonry/api/v1/')) reads.push(request.url)
  })
  app.register(apiRoutes, { db, routePrefix: '/canonry/api/v1', googleStateSecret: 'fixture-only-stored-evidence-secret' })
  const apiUrl = await app.listen({ host: '127.0.0.1', port: 0 })
  fs.writeFileSync(path.join(directory, 'config.yaml'), JSON.stringify({ apiUrl, apiKey, database, providers: {}, basePath: '/canonry/' }))
  vi.stubEnv('CANONRY_CONFIG_DIR', directory)
  vi.stubEnv('CANONRY_BASE_PATH', '/canonry/')
  vi.stubEnv('CANONRY_PORT', '')
  vi.stubEnv('CANONRY_STORED_ONLY', '1')
  vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')
  vi.stubEnv('CANONRY_DISABLE_UPDATE_CHECK', '1')

  const server = createCanonryMcpServer({ scope: 'stored-only', credentialScopes: ['read'] })
  const mcp = new Client({ name: 'stored-evidence-smoke', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  onTestFinished(async () => { await mcp.close(); await server.close() })
  await server.connect(serverTransport)
  requests.set(mcp, reads)
  await mcp.connect(clientTransport)
  return mcp
}

/** A fresh progressive session gets at most one toolkit load before the evidence call. */
async function oneCall(
  name: string,
  input: Record<string, unknown>,
  args: string[],
  options: { seed?: (db: DatabaseClient) => void; allProjects?: boolean; toolkit?: string; session?: Client; question?: string } = {},
) {
  const mcp = options.session ?? await connectEvidence(options.seed)
  const reads = requests.get(mcp)!
  const start = reads.length
  if (options.question) {
    const help = await mcp.callTool({ name: 'canonry_help', arguments: { intent: options.question, load: true } })
    expect(help.structuredContent?.preferredTool, options.question).toBe(name)
    expect((help.structuredContent?.next as string[] | undefined)?.[0], options.question).toBe(name)
  } else if (options.toolkit) {
    const loaded = await mcp.callTool({ name: 'canonry_load_toolkit', arguments: { name: options.toolkit } })
    expect(loaded.isError).not.toBe(true)
  }
  if (!options.question) expect((await mcp.listTools()).tools.map(tool => tool.name)).toContain(name)
  const result = await mcp.callTool({ name, arguments: options.allProjects ? input : { project, ...input } })
  expect(result.isError, JSON.stringify(result.structuredContent)).not.toBe(true)
  expect(reads.slice(start), name).toHaveLength(1)
  const cli = await invokeCli([...args, '--format', 'json'])
  expect(cli.exitCode, cli.stderr).toBeUndefined()
  const parsed: unknown = JSON.parse(cli.stdout)
  expect(result.structuredContent).toEqual(Array.isArray(parsed) ? { items: parsed } : parsed)
  return result.structuredContent
}

it('reports no saved graph with the requested link kind and no live crawl', async () => {
  const result = await oneCall('canonry_agent_readiness_graph', { linkKind: 'content' },
    ['agent-readiness', 'graph', project, '--link-kind', 'content'], { toolkit: 'monitoring' })
  expect(result).toMatchObject({
    hasCrawlData: false, linkKind: 'content', layout: { reason: 'no-crawl' }, nodes: [], edges: [],
  })
})

it('reads the requested GBP month without substituting a trailing total or another location', async () => {
  const locationName = 'locations/17'
  const session = await connectEvidence(db => {
    const row = { projectId: project, locationName, keyword: 'therapy', valueCount: 55, valueThreshold: null }
    db.insert(gbpKeywordImpressions).values({ ...row, id: 'year', periodStart: '2025-11', periodEnd: '2026-10' }).run()
    db.insert(gbpKeywordMonthly).values([
      { ...row, id: 'oct', month: '2026-10', valueCount: 7, syncedAt: createdAt },
      { ...row, id: 'sep', month: '2026-09', valueCount: 11, syncedAt: createdAt },
      { ...row, id: 'other', month: '2026-10', locationName: 'locations/18', syncedAt: createdAt },
      { ...row, id: 'hidden', month: '2026-10', keyword: 'counseling', valueCount: null, valueThreshold: 15, syncedAt: createdAt },
    ]).run()
  })
  const read = (month?: string) => oneCall('canonry_gbp_keywords', { locationName, ...(month && { month }) },
    ['gbp', 'keywords', project, '--location', locationName, ...(month ? ['--month', month] : [])], { session, toolkit: 'gbp' })
  expect(await read('2026-10')).toMatchObject({
    total: 2, thresholdedPct: 50, keywords: [
      { periodStart: '2026-10', periodEnd: '2026-10', valueCount: 7 }, { valueCount: null, valueThreshold: 15 },
    ],
  })
  expect(await read('2026-08')).toEqual({ total: 0, thresholdedPct: 0, keywords: [] })
  expect(await read()).toMatchObject({ total: 1, keywords: [{ valueCount: 55, periodStart: '2025-11' }] })
})

it('answers who is named for non-brand insurance queries in one MCP call with CLI counts', async () => {
  const result = await oneCall('canonry_answer_mentions',
    { queryClass: 'non-brand', queryContains: 'insurance', brand: 'Bright Fern' },
    ['answer-mentions', project, '--query-class', 'non-brand', '--query-contains', 'insurance', '--brand', 'Bright Fern'])
  expect(result).toMatchObject({
    queryClass: 'non-brand', answerCount: 4, totalRows: 2, nextOffset: null,
    requestedBrand: { name: 'Bright Fern', mentionCount: 2 },
    observedNames: [{ name: 'Bright Fern', answerCount: 1 }],
    brands: expect.arrayContaining([
      expect.objectContaining({ domain: 'harborcare.example', mentionCount: 1, answerCount: 4 }),
      expect.objectContaining({ domain: rival, mentionCount: 3, answerCount: 4 }),
    ]),
    rows: expect.arrayContaining([
      expect.objectContaining({ query: insurance, provider: 'openai', answerCount: 2,
        brands: expect.arrayContaining([expect.objectContaining({ domain: rival, mentionCount: 2 })]) }),
      expect.objectContaining({ query: insurance, provider: 'gemini', answerCount: 2,
        brands: expect.arrayContaining([expect.objectContaining({ domain: rival, mentionCount: 1 })]) }),
    ]),
  })
})

it('answers which YouTube videos were cited and who owns them in one MCP call with CLI counts', async () => {
  const result = await oneCall('canonry_citation_social', { platform: 'youtube' }, ['citations', 'social', project, '--platform', 'youtube'])
  expect(result).toMatchObject({
    runCount: 2, total: 2, answersCitingSocial: 2, lookupPending: 1, ownerUnknown: 1, nextCursor: null,
    posts: [
      { url: video, answers: 2, account: { name: 'Riverbend Health' }, owner: 'competitor', ownerCompetitor: rival },
      { url: unknownVideo, answers: 1, account: null, owner: 'unknown' },
    ],
  })
})

function addPrivateProject(db: DatabaseClient) {
  db.insert(projects).values({
    id: 'private', name: 'private', displayName: 'Private', canonicalDomain: 'private.example',
    country: 'US', language: 'en', providers: ['gemini'], createdAt, updatedAt: createdAt,
  }).run()
}

it('lists all permitted runs with opt-in probes and keeps run list --all on the read path', async () => {
  const session = await connectEvidence(db => {
    addPrivateProject(db)
    db.insert(runs).values([
      { id: 'other', projectId: 'private', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: '2026-10-15T00:00:00.000Z' },
      { id: 'check', projectId: project, kind: 'answer-visibility', status: 'completed', trigger: 'probe', createdAt: '2026-10-14T00:00:00.000Z' },
      { id: 'sync', projectId: project, kind: 'gsc-sync', status: 'completed', trigger: 'manual', createdAt: '2026-10-13T00:00:00.000Z' },
    ]).run()
  })
  const since = '2026-10-06T00:00:00.000Z'
  const filters = { since, excludeKinds: ['gsc-sync', 'bing-inspect'], limit: 2 }
  const flags = ['--all', '--since', since, '--exclude-kinds', 'gsc-sync,bing-inspect', '--limit', '2']
  const regular = await oneCall('canonry_runs_all', filters, ['runs', ...flags],
    { allProjects: true, session, toolkit: 'monitoring' })
  expect(regular).toMatchObject({ items: [{ id: 'last', projectId: project }] })
  const probes = await oneCall('canonry_runs_all', { ...filters, includeProbe: true },
    ['run', 'list', ...flags, '--include-probes'], { allProjects: true, session })
  expect(probes).toMatchObject({ items: [{ id: 'check', trigger: 'probe' }, { id: 'last' }] })

  for (const args of [['--all', project], ['--all', '--until', since], [project, '--include-probes']]) {
    const error = await invokeCli(['runs', ...args, '--format', 'json'])
    expect(error.exitCode).toBe(1)
    expect(JSON.parse(error.stderr).error.code).toBe('CLI_USAGE_ERROR')
  }
})

it('compares stored browser citations for the requested run without opening a browser', async () => {
  const result = await oneCall('canonry_run_browser_diff', { runId: 'first' },
    ['run', 'browser-diff', project, 'first'], {
      toolkit: 'monitoring',
      seed(db) {
        db.insert(querySnapshots).values({
          id: 'saved-browser', runId: 'first', queryId: insurance, provider: 'cdp:chatgpt',
          citationState: 'cited', citedDomains: ['harborcare.example'], retrievalStatus: 'used',
          screenshotPath: 'private/browser.png', createdAt,
        }).run()
      },
    })
  expect(result).toMatchObject({
    summary: { total: 3, agreed: 0, disagreed: 1, apiOnly: 0, browserOnly: 1 },
    queries: expect.arrayContaining([expect.objectContaining({
      query: insurance, agreement: 'browser-only-cited',
      browser: expect.objectContaining({ screenshotUrl: '/canonry/api/v1/screenshots/saved-browser' }),
    })]),
  })
})

it('reads only accessible projects and respects the overview --all window in one call', async () => {
  const since = '2026-10-06T00:00:00.000Z'
  const result = await oneCall('canonry_projects_overview', { since },
    ['overview', '--all', '--since', since], {
      allProjects: true,
      seed: addPrivateProject,
    })
  expect(result).toMatchObject({
    items: [{ project: { name: project }, latestRun: { totalRuns: 1, run: { id: 'last' } } }],
  })
})

it('pages source rankings beyond row 50 with full-history ties and denominators in MCP and CLI', async () => {
  const result = await oneCall('canonry_analytics_sources', { queryClass: 'non-brand', limit: 2, offset: 50 },
    ['sources', project, '--query-class', 'non-brand', '--limit', '2', '--offset', '50', '--include-by-query', 'false'], {
      toolkit: 'monitoring',
      seed(db) {
        // The leader appears in both sweeps. The other 52 sites tie for second.
        for (const [run, start] of [['first', 0], ['last', 26]] as const) {
          const domains = Array.from({ length: 26 }, (_, i) => `therapy-${String(i + start).padStart(2, '0')}.example`)
          db.update(querySnapshots).set({ citedDomains: [rival, ...domains], citedUrls: [] })
            .where(eq(querySnapshots.id, `${run}-${insurance}-openai`)).run()
        }
      },
    })
  expect(result).toMatchObject({
    offset: 50, nextOffset: 52, runIds: ['last', 'first'], answerTotal: 6,
    ranked: {
      domainTotal: 53, totalCitedSlots: 54, truncatedDomainCount: 51, truncatedCitedSlots: 52,
      entries: [
        { domain: 'therapy-49.example', count: 1, rank: 2, answerShare: 0.16666667 },
        { domain: 'therapy-50.example', count: 1, rank: 2, answerShare: 0.16666667 },
      ],
    },
    byProvider: { openai: { answerTotal: 2, entries: [
      { domain: 'therapy-49.example', rank: 2, answerShare: 0.5 },
      { domain: 'therapy-50.example', rank: 2, answerShare: 0.5 },
    ] } },
  })
})

it('keeps both sweeps in a class-scoped competitor read with the same scope as the CLI', async () => {
  const result = await oneCall('canonry_competitor_landscape', { queryClass: 'non-brand' },
    ['competitor', 'landscape', project, '--query-class', 'non-brand'], { toolkit: 'monitoring' })
  expect(result).toMatchObject({
    filters: { scope: 'project', queryClass: 'non-brand', runId: null },
    runIds: ['last', 'first'], runCount: 2, evidence: { answeredResults: 6 },
    trend: { truncated: false, points: [
      { runId: 'first', mentionCredits: 2, brands: [
        { domain: 'harborcare.example', mentionCount: 1, shareOfVoice: 50 },
        { domain: rival, mentionCount: 1, shareOfVoice: 50 },
      ] },
      { runId: 'last', mentionCredits: 2, brands: [
        { domain: 'harborcare.example', mentionCount: 0, shareOfVoice: 0 },
        { domain: rival, mentionCount: 2, shareOfVoice: 100 },
      ] },
    ] },
  })
})

it('gets the CLI analytics report with a single monitoring call and pages only the source rankings', async () => {
  const result = await oneCall('canonry_analytics', { queryClass: 'non-brand', limit: 10, offset: 1, includeByQuery: false },
    ['analytics', project, '--query-class', 'non-brand', '--limit', '10', '--offset', '1', '--include-by-query', 'false'],
    { toolkit: 'monitoring' })
  expect(result).toMatchObject({
    metrics: { queryClass: 'non-brand' },
    gaps: { runId: 'last' },
    sources: { runCount: 2, answerTotal: 6, offset: 1, nextOffset: null, filters: { includeByQuery: false } },
  })
})

// Each question gets a local help call and one evidence call. The expected
// counts come from the two sweeps above, independently of both presentations.
it('answers 50 stored evidence questions in two MCP calls each with matching CLI JSON', async () => {
  const session = await connectEvidence()
  const read = (name: string, ...command: string[]) =>
    async (question: string, input: Record<string, unknown>, flags: string[], expected: object) => {
      const result = await oneCall(name, input, [...command, project, ...flags], { session, question })
      expect(result, question).toMatchObject(expected)
    }
  const mentions = read('canonry_answer_mentions', 'answer-mentions')
  // Expected answers, then independent counts for our name, a pinned rival and
  // an untracked name. Repeated names in the same answer get only one credit.
  const scopes = [
    ['across non-brand queries', {}, [], 6, [1, 3, 4]],
    ['in branded searches', { queryClass: 'branded' }, ['--query-class', 'branded'], 2, [2, 0, 0]],
    ['on OpenAI for insurance', { provider: 'openai', queryContains: 'insurance' }, ['--provider', 'openai', '--query-contains', 'insurance'], 2, [1, 2, 1]],
    ['on Gemini for insurance', { provider: 'gemini', queryContains: 'INSURANCE' }, ['--provider', 'gemini', '--query-contains', 'INSURANCE'], 2, [0, 1, 1]],
    ['on cost queries', { queryContains: 'cost' }, ['--query-contains', 'cost'], 2, [0, 0, 2]],
    ['across all Gemini responses', { provider: 'gemini' }, ['--provider', 'gemini'], 4, [0, 1, 3]],
  ] as const
  for (const [scope, input, flags, answerCount, counts] of scopes) {
    for (const [i, brand] of ['Harbor Care', 'Riverbend Health', 'Bright Fern'].entries()) {
      await mentions(`How many answers mention ${brand} ${scope}?`, { ...input, brand }, [...flags, '--brand', brand],
        { answerCount, requestedBrand: { name: brand, mentionCount: counts[i] } })
    }
  }
  await mentions('Which brands appear on the second page of mention counts?', { limit: 1, offset: 1 }, ['--limit', '1', '--offset', '1'],
    { totalRows: 3, answerCount: 6, nextOffset: 2, rows: [{ query: insurance, provider: 'gemini', answerCount: 2 }] })
  await mentions('Which brands appear on the last page of mention counts?', { limit: 1, offset: 2 }, ['--limit', '1', '--offset', '2'],
    { totalRows: 3, answerCount: 6, nextOffset: null, rows: [{ query: insurance, provider: 'openai', answerCount: 2 }] })

  const urls = read('canonry_citation_urls', 'citations', 'urls')
  await urls('Which pages were cited across both sweeps for this site?', { domain: 'youtube.com' }, ['--domain', 'youtube.com'],
    { total: 2, urls: [{ url: video, answers: 2, answersMentioned: 1 }, { url: unknownVideo, answers: 1, answersMentioned: 0 }] })
  await urls('Which forum links did answers cite?', { category: 'forum' }, ['--category', 'forum'],
    { total: 1, urls: [{ url: 'https://reddit.com/r/therapy/comments/abc123', answers: 1, citedInLatest: false }] })
  await urls('What pages were first cited in the latest sweep?', { newInLatest: true }, ['--new-in-latest'],
    { total: 1, urls: [{ url: unknownVideo, newInLatest: true }] })
  await urls('Which pages did Gemini cite?', { provider: 'gemini' }, ['--provider', 'gemini'],
    { answerTotal: 4, total: 0, urls: [] })
  await urls('Which URLs were cited for the insurance query?', { query: insurance }, ['--query', insurance],
    { answerTotal: 4, total: 3, returned: 3 })
  await urls('Which URLs were cited for branded queries?', { queryClass: 'branded' }, ['--query-class', 'branded'],
    { answerTotal: 2, total: 0 })
  await urls('Which of the cited pages was newest?', { sort: 'newest', limit: 1 }, ['--sort', 'newest', '--limit', '1'],
    { total: 3, returned: 1, truncated: true, urls: [{ url: unknownVideo }] })
  await urls('Which page leads the list of cited URLs?', { limit: 1 }, ['--limit', '1'],
    { total: 3, nextCursor: expect.any(String), urls: [{ url: video, answers: 2, sweeps: 2 }] })

  const social = read('canonry_citation_social', 'citations', 'social')
  await social('Which Reddit threads do the answers cite?', { platform: 'reddit' }, ['--platform', 'reddit'],
    { total: 1, answersCitingSocial: 1, posts: [{ platform: 'reddit', answers: 1 }] })
  await social('Which cited videos belong to Riverbend?', { competitor: rival }, ['--competitor', rival],
    { total: 1, answersCitingSocial: 2, posts: [{ url: video, ownerCompetitor: rival }] })
  await social('Which cited YouTube videos have an unknown channel?', { platform: 'youtube', owner: 'unknown' }, ['--platform', 'youtube', '--owner', 'unknown'],
    { total: 1, lookupPending: 1, posts: [{ url: unknownVideo }] })
  await social('Which cited YouTube videos belong to Harbor Care?', { platform: 'youtube', owner: 'own' }, ['--platform', 'youtube', '--owner', 'own'],
    { total: 0, ownerUnknown: 1, lookupPending: 1 })
  await social('Which posts did OpenAI cite across platforms?', { provider: 'openai' }, ['--provider', 'openai'],
    { total: 3, answerTotal: 4, answersCitingSocial: 2 })
  await social('Which posts were cited in answers about cost?', { query: unrelated }, ['--query', unrelated],
    { answerTotal: 2, answersCitingSocial: 0, total: 0 })
  await social('Which cited posts first appeared in the last sweep?', { newInLatest: true }, ['--new-in-latest'],
    { total: 1, posts: [{ url: unknownVideo, answers: 1 }] })
  await social('What are the most frequently cited YouTube and Reddit posts?', { platform: 'youtube,reddit', limit: 1 }, ['--platform', 'youtube,reddit', '--limit', '1'],
    { total: 3, nextCursor: expect.any(String), posts: [{ url: video, answers: 2 }] })

  const sources = read('canonry_analytics_sources', 'sources')
  const compact = ['--limit', '10', '--include-by-query', 'false']
  await sources('Which domains are cited most for non-brand queries?', { queryClass: 'non-brand' }, [...compact, '--query-class', 'non-brand'],
    { runIds: ['last', 'first'], answerTotal: 6, ranked: { answersWithSources: 2 } })
  await sources('Which domains did branded answers cite?', { queryClass: 'branded' }, [...compact, '--query-class', 'branded'],
    { runCount: 2, answerTotal: 2, ranked: { domainTotal: 0, entries: [] } })
  await sources('Which domains were cited in the latest run?', { runId: 'latest' }, [...compact, '--run-id', 'latest'],
    { runIds: ['last'], answerTotal: 4, ranked: { answersWithSources: 1 } })
  await sources('Which domains were cited in the first run?', { runId: 'first' }, [...compact, '--run-id', 'first'],
    { runIds: ['first'], answerTotal: 4, ranked: { domainTotal: 2 } })
  await sources('Which domains did we cite across the last two sweeps, by query?', { lastSweeps: 2, includeByQuery: true }, ['--last-sweeps', '2', '--limit', '10', '--include-by-query', 'true'],
    { sweepCount: 2, answerTotal: 8, byQuery: { [insurance]: expect.any(Array) } })
  await sources('Which domain ranks first for cited sources?', { limit: 1 }, ['--limit', '1', '--include-by-query', 'false'],
    { nextOffset: 1, ranked: { entries: [{ domain: 'youtube.com', rank: 1, count: 2 }] } })

  const landscape = read('canonry_competitor_landscape', 'competitor', 'landscape')
  await landscape('How much mention share did Riverbend earn in OpenAI non-brand answers?', { provider: 'openai', queryClass: 'non-brand' },
    ['--provider', 'openai', '--query-class', 'non-brand'], { evidence: { answeredResults: 2 }, pinned: [{ domain: rival, mentionCount: 2, citationCount: 0 }] })
  await landscape('What is the competitor landscape on Gemini?', { provider: 'gemini' }, ['--provider', 'gemini'],
    { evidence: { answeredResults: 4 }, pinned: [{ domain: rival, mentionCount: 1, shareOfVoice: null }] })
  await landscape('What does the competitor landscape show for branded answers?', { queryClass: 'branded' }, ['--query-class', 'branded'],
    { project: { mentionCount: 2 }, pinned: [{ domain: rival, mentionCount: 0 }] })
  await landscape('Who leads share of voice for the latest non-brand sweep?', { queryClass: 'non-brand', runId: 'latest' },
    ['--query-class', 'non-brand', '--run-id', 'latest'], { runIds: ['last'], evidence: { answeredResults: 3 }, pinned: [{ mentionCount: 2, shareOfVoice: 100 }] })
  await landscape('What is the competitor landscape when Harbor Care was not mentioned in non-brand answers?', { answers: 'not-mentioned', queryClass: 'non-brand' },
    ['--answers', 'not-mentioned', '--query-class', 'non-brand'], { answerSelection: { populationSize: 6, answerCount: 5 }, pinned: [{ mentionCount: 2, shareOfVoice: null }] })

  const analytics = read('canonry_analytics', 'analytics')
  for (const [queryClass, total, mentionedCount] of [['all', 8, 3], ['non-brand', 6, 1], ['branded', 2, 2]] as const) {
    await analytics(`Show the complete analytics report for ${queryClass} queries.`, { queryClass }, ['--query-class', queryClass],
      { metrics: { queryClass, overall: { total, mentionedCount, cited: 0 } }, gaps: { runId: 'last' }, sources: { answerTotal: total, runCount: 2 } })
  }
})
