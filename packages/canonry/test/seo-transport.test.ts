import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SeoRepository, projects, queries } from '@canonry/canonry-db'
import { SeoAdapterOutcomes, SeoCapabilities, SeoCompetitorSorts, SeoProviders, SeoKeywordGapKinds, SeoKeywordGapModes, SeoKeywordGapSorts, agentViewContextSchema, emptySeoResults, seoCompetitorListSchema, seoKeywordGapListSchema, seoKeywordMetricsListSchema, seoQuoteSchema, seoRunSchema, seoTrendsSchema, type SeoAdapter, type SeoMarketRanking, type SeoSettingsDto, type SeoSettingsUpdate } from '@canonry/canonry-contracts'
import { eq } from 'drizzle-orm'
import type { ApiRoutesOptions } from '@canonry/canonry-api-routes'
import { createSeoHarness, seedSeoEvidence, seedSeoKey, seoProfileFixture } from '../../api-routes/test/seo-fixture.js'
import { ApiClient } from '../src/client.js'
import { SEO_CLI_COMMANDS } from '../src/cli-commands/seo.js'
import { SETTINGS_CLI_COMMANDS } from '../src/cli-commands/settings.js'
import { dispatchRegisteredCommand } from '../src/cli-dispatch.js'
import { createCanonryMcpServer, type CanonryMcpScope } from '../src/mcp/server.js'
import { readAeroViewEvidence } from '../src/agent/view-context.js'

const cleanup: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function fixture(options: Partial<ApiRoutesOptions> = {}) {
  const h = createSeoHarness({ skipAuth: false, routePrefix: '/canonry/api/v1', ...options })
  cleanup.push(h.close)
  const root = seedSeoKey(h.db, 'root', ['*'])
  const runner = seedSeoKey(h.db, 'runner', ['read', 'seo.run'], 'alpha')
  const reader = seedSeoKey(h.db, 'reader', ['read'], 'alpha')
  await h.app.listen({ host: '127.0.0.1', port: 0 })
  const address = h.app.server.address()
  if (!address || typeof address === 'string') throw new Error('Missing listener')
  const url = `http://127.0.0.1:${address.port}/canonry`
  const api = (token: string) => new ApiClient(url, token, { skipProbe: true })
  await api(root).putSeoProfile('alpha', 'us', seoProfileFixture)
  async function mcp(token: string, credentialScopes: string[], scope: CanonryMcpScope = 'all') {
    const server = createCanonryMcpServer({ tiers: ['core', 'seo'], credentialScopes, scope, clientFactory: () => api(token) })
    const client = new Client({ name: 'seo-transport', version: '1' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    cleanup.push(async () => { await client.close(); await server.close() })
    return client
  }
  return { ...h, root, runner, reader, url, api, mcp }
}

function configureCli(url: string, apiKey: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seo-cli-'))
  cleanup.push(async () => { fs.rmSync(dir, { recursive: true, force: true }) })
  fs.writeFileSync(path.join(dir, 'config.yaml'), JSON.stringify({ apiUrl: url, apiKey, basePath: '/canonry/', database: path.join(dir, 'unused.db'), providers: {} }))
  vi.stubEnv('CANONRY_CONFIG_DIR', dir)
  vi.stubEnv('CANONRY_BASE_PATH', '/canonry/')
  return vi.spyOn(console, 'log').mockImplementation(() => {})
}

describe('SEO public transport parity', () => {
  it('preserves the first editor’s SEO changes across a stale CLI and MCP pair, including retry after a lost response', async () => {
    const h = await fixture()
    const output = configureCli(h.url, h.root)
    const mcp = await h.mcp(h.root, ['*'])
    const file = path.join(process.env.CANONRY_CONFIG_DIR!, 'search.json')
    const desktop = { ...seoProfileFixture, limit: 50 }
    fs.writeFileSync(file, JSON.stringify(desktop))
    const args = ['seo', 'profile', 'set', 'alpha', 'us', '--file', file, '--expect-revision', '1', '--format', 'json']
    await dispatchRegisteredCommand(args, 'json', SEO_CLI_COMMANDS)
    expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toMatchObject({ limit: 50, revision: 2 })
    const write = (profile: typeof seoProfileFixture, expectedRevision: number) => mcp.callTool({
      name: 'canonry_seo_profile_set', arguments: { project: 'alpha', id: 'us', profile: { profile, expectedRevision } },
    })
    expect((await write(desktop, 1)).structuredContent).toMatchObject({ revision: 2, limit: 50 })
    const rename = { ...seoProfileFixture, name: 'Northstar US rankings' }
    expect((await write(rename, 1)).structuredContent).toMatchObject({ error: { code: 'CONFLICT' } })
    expect(await h.api(h.root).getSeoProfile('alpha', 'us')).toMatchObject({ name: seoProfileFixture.name, limit: 50, revision: 2 })
    expect((await write({ ...rename, limit: 50 }, 2)).structuredContent).toMatchObject({ revision: 3, name: rename.name, limit: 50 })
    expect(h.requested).toEqual([])
  })

  it('moves a saved profile to another source from the CLI, and refuses one that cannot supply it', async () => {
    const adapter: SeoAdapter = {
      provider: 'dataforseo', accountKey: 'account', capabilities: ['keyword-metrics'], estimate: () => ({ maxCostMicros: 1, catalogRevision: 'one' }),
      execute: async () => { throw new Error('Unexpected live request') },
    }
    const policy = { maxRunCostMicros: 1000, accountDailyLimitMicros: 1000, accountMonthlyLimitMicros: 1000, projectMonthlyLimitMicros: 1000 }
    const h = await fixture({ getSeoRuntime: () => ({ policy, connections: [
      { id: 'primary', label: 'Search data', adapter }, { id: 'second', label: 'Second account', adapter },
      { id: 'rankings', label: 'Rankings only', adapter: { ...adapter, capabilities: ['market-rankings'], maxRankingDepth: 30 } },
    ] }) })
    const output = configureCli(h.url, h.root)
    const move = (connection: string, ...rest: string[]) => dispatchRegisteredCommand(['seo', 'profile', 'set', 'alpha', 'us', '--connection', connection, ...rest], 'text', SEO_CLI_COMMANDS)
    await expect(move('rankings')).rejects.toThrow('cannot supply every report')
    await expect(move('missing')).rejects.toThrow('Available: primary, second, rankings')
    await expect(move('second', '--expect-revision', '1')).rejects.toThrow('on its own')
    await move('second')
    expect(output.mock.calls.at(-1)?.[0]).toBe('US organic search (us) now uses Second account · revision 2. No refresh started.')
    expect(await h.api(h.root).getSeoProfile('alpha', 'us')).toMatchObject({ ...seoProfileFixture, connectionId: 'second', revision: 2 })
    expect((await h.api(h.root).getSeoContext('alpha')).connections.map(item => item.maxRankingDepth)).toEqual([undefined, undefined, 30])
    expect(h.requested).toEqual([])
  })

  it('changes SEO limits and accounts from the CLI in dollars, and keeps credentials out of MCP', async () => {
    const saved: SeoSettingsUpdate[] = []
    const settings: SeoSettingsDto = {
      enabled: true, editable: true, notEditableReason: null, aiAnswersAllowed: true, revision: 'one',
      limits: { maxRunCostMicros: 5_000_000, accountDailyLimitMicros: 10_000_000, accountMonthlyLimitMicros: 50_000_000, projectMonthlyLimitMicros: 25_500_000 },
      accounts: [{ id: 'rankings', provider: 'cloro', label: 'Rankings', enabled: true, source: 'own', aiAnswers: false, aiAnswerProjectCount: 0, savedFields: ['apiKey', 'creditMicros'], prices: { creditMicros: 800 }, reports: ['market-rankings'], projectCount: 2 }],
      providers: [{ id: 'cloro', displayName: 'cloro', keyUrl: 'https://example.test', reports: ['market-rankings'], keySavedForAiAnswers: false, fields: [{ key: 'apiKey', label: 'API key', kind: 'secret' }, { key: 'creditMicros', label: 'Price', kind: 'usd-micros' }] }],
    }
    const h = await fixture({ getSeoSettings: () => settings, onSeoSettingsUpdate: input => { saved.push(input); return settings } })
    const output = configureCli(h.url, h.root)
    const run = (...args: string[]) => dispatchRegisteredCommand(['settings', 'seo', ...args], 'text', SETTINGS_CLI_COMMANDS)
    await run()
    const shown = output.mock.calls.map(call => String(call[0])).join('\n')
    expect(shown).toContain('$5 per update · $10 per account a day · $50 per account a month · $25.5 per project a month')
    expect(shown).toContain('Rankings (rankings, cloro): on · own credentials')
    await run('limits', '--per-update', '2.5', '--if-revision', 'one')
    await run('account', 'rankings', '--set', 'creditMicros=0.0009', '--set', 'apiKey=a=b', '--ai-answers', 'on')
    await run('remove-account', 'rankings', '--end-ai-answers')
    expect(saved.splice(0)).toEqual([
      { limits: { maxRunCostMicros: 2_500_000 }, expectedRevision: 'one' },
      { accounts: { rankings: { aiAnswers: true, values: { creditMicros: 900, apiKey: 'a=b' } } } },
      { accounts: { rankings: null }, endAiAnswers: true },
    ])
    for (const args of [['limits'], ['limits', '--per-day', '0'], ['account', 'rankings', '--set', 'apiKey'], ['account', 'rankings', '--ai-answers', 'yes'], ['account', 'rankings', '--enable', '--disable']]) await expect(run(...args)).rejects.toThrow()

    const server = createCanonryMcpServer({ tiers: ['core', 'setup'], credentialScopes: ['*'], scope: 'all', clientFactory: () => h.api(h.root) })
    const client = new Client({ name: 'seo-settings', version: '1' })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    cleanup.push(async () => { await client.close(); await server.close() })
    expect((await client.callTool({ name: 'canonry_seo_settings_get', arguments: {} })).structuredContent).toEqual(settings)
    const refused = await client.callTool({ name: 'canonry_seo_settings_update', arguments: { accounts: { rankings: { values: { apiKey: 'secret' } } } } })
    expect(refused.isError).toBe(true)
    expect(saved).toEqual([])
    // A price is no credential, and cloro cannot be added without one.
    const accounts = { ranks: { provider: 'cloro', values: { creditMicros: 800 } } }
    await client.callTool({ name: 'canonry_seo_settings_update', arguments: { accounts } })
    expect(saved.splice(0)).toEqual([{ accounts }])
    // A key that only reads or writes one project cannot see or change them.
    await expect(h.api(h.reader).getSeoSettings()).rejects.toThrow()
    await expect(h.api(h.runner).updateSeoSettings({ enabled: false })).rejects.toThrow()
  })

  it('runs an exact narrow-grant refresh through MCP without widening authority', async () => {
    const h = await fixture()
    const client = await h.mcp(h.runner, ['read', 'seo.run'])
    const tools = (await client.listTools()).tools.map(tool => tool.name)
    expect(tools).toContain('canonry_seo_sync')
    expect(tools).not.toContain('canonry_seo_profile_set')
    expect(tools).not.toContain('canonry_seo_operator_task')
    const intent = await client.callTool({ name: 'canonry_seo_refresh_intent', arguments: { project: 'alpha', profileId: 'us' } })
    expect(intent.isError).not.toBe(true)
    const quote = seoQuoteSchema.parse(intent.structuredContent)
    const request = { project: 'alpha', quoteToken: quote.token, idempotencyKey: 'mcp-exact-retry' }
    const first = await client.callTool({ name: 'canonry_seo_sync', arguments: request })
    const run = seoRunSchema.parse(first.structuredContent)
    expect((await client.callTool({ name: 'canonry_seo_sync', arguments: request })).structuredContent).toEqual(first.structuredContent)
    expect(h.requested).toEqual([run.id])
    const denied = await client.callTool({ name: 'canonry_seo_context', arguments: { project: 'beta' } })
    expect(denied.isError).toBe(true)
    expect(denied.structuredContent).toMatchObject({ error: { code: 'FORBIDDEN' } })
    await expect(h.api(h.runner).putSeoProfile('alpha', 'forbidden', seoProfileFixture)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(h.state.executions).toBe(0)
    expect(JSON.stringify(first.structuredContent)).not.toMatch(/reserved|actualCost|Micros|accountKey|budget/i)
  })

  it('returns the same saved null/zero values and scope through API, CLI, MCP and Aero', async () => {
    const h = await fixture()
    const api = h.api(h.root)
    const intent = await api.createSeoRefreshIntent('alpha', { profileId: 'us' })
    const run = await api.syncSeo('alpha', { quoteToken: intent.token, idempotencyKey: 'saved-evidence' })
    const repository = new SeoRepository(h.db)
    const task = repository.claim(run.id, { ...h.state.policy, accountKey: h.state.accountKey })!
    repository.settle(task.id, {
      outcome: SeoAdapterOutcomes.completed, error: null, fetchedAt: '2026-10-22T12:00:00.000Z',
      tasks: [{ remoteTaskId: 'upstream-receipt', statusCode: 20000, costMicros: 50 }],
      results: { ...emptySeoResults(), keywordMetrics: [{
        keyword: 'solar installer', searchVolume: 0, cpcUsd: null, adCompetition: null, keywordDifficulty: 37,
        searchIntent: null, monthlySearches: [], coreKeyword: null,
        provenance: { provider: 'dataforseo', dataset: 'keyword-overview', engine: 'google', locationCode: 2840, languageCode: 'en', device: 'unspecified', collectedAt: '2026-10-22T12:00:00.000Z', sourceUpdatedAt: null },
      }] },
    }, task.leaseOwner!)
    const query = { profileId: 'us', runId: run.id, limit: 1, offset: 0 }
    const expected = await h.api(h.reader).getSeoKeywordMetrics('alpha', query)
    expect(seoKeywordMetricsListSchema.parse(expected).items[0]).toMatchObject({ searchVolume: 0, cpcUsd: null, keywordDifficulty: 37 })
    const client = await h.mcp(h.reader, ['read'])
    expect((await client.callTool({ name: 'canonry_seo_keyword_metrics', arguments: { project: 'alpha', ...query } })).structuredContent).toEqual(expected)
    const output = configureCli(h.url, h.reader)
    await dispatchRegisteredCommand(['seo', 'keyword-metrics', 'alpha', '--profile-id', 'us', '--run-id', run.id, '--limit', '1', '--offset', '0', '--format', 'json'], 'json', SEO_CLI_COMMANDS)
    expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toEqual(expected)
    const overview = await api.getSeoOverview('alpha', { profileId: 'us' })
    expect(await readAeroViewEvidence({ client: h.api(h.reader), projectName: 'alpha', basePath: '/canonry/', context: { view: 'seo', seoProfileId: 'us' } })).toMatchObject({ overview, source: { href: '/canonry/projects/alpha/seo-data?seoProfileId=us' } })
    const readIntent = await h.api(h.reader).createSeoRefreshIntent('alpha', { profileId: 'us' })
    await expect(h.api(h.reader).syncSeo('alpha', { quoteToken: readIntent.token, idempotencyKey: 'denied' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(h.requested).toEqual([run.id])
    expect(h.state.executions).toBe(0)
  })

  it('reads the same saved SEO observations through scoped stored-only HTTP, CLI, MCP and Aero', async () => {
    const h = await fixture()
    const api = h.api(h.root)
    const profileId = 'site'
    const target = { kind: 'domain', value: 'alpha.com', includeSubdomains: true } as const
    await api.putSeoProfile('alpha', profileId, { ...seoProfileFixture, capabilities: [SeoCapabilities['domain-intelligence']], targets: [target], keywords: [] })
    const repository = new SeoRepository(h.db)
    const now = Date.now()
    const saveObservation = async (daysAgo: number, organicKeywords: number) => {
      const observedAt = new Date(now - daysAgo * 86_400_000).toISOString()
      const intent = await api.createSeoRefreshIntent('alpha', { profileId })
      const run = await api.syncSeo('alpha', { quoteToken: intent.token, idempotencyKey: `observed-domain-trend-${daysAgo}` })
      const task = repository.claim(run.id, { ...h.state.policy, accountKey: h.state.accountKey })!
      repository.settle(task.id, {
        outcome: SeoAdapterOutcomes.completed, error: null, fetchedAt: observedAt,
        tasks: [{ remoteTaskId: `domain-report-${daysAgo}`, statusCode: 20000, costMicros: 50 }],
        results: { ...emptySeoResults(), domainIntelligence: [{
          target, organicKeywords, top1: 0, top2To3: 0, top4To10: 0, top11To20: 0,
          estimatedOrganicTraffic: null, estimatedOrganicTrafficValueUsd: null,
          provenance: { provider: SeoProviders.dataforseo, dataset: 'google-organic-domain', engine: 'google', locationCode: 2840, languageCode: 'en', device: 'unspecified', collectedAt: observedAt, sourceUpdatedAt: null },
        }] },
      }, task.leaseOwner!)
      return { run, observedAt }
    }
    const older = await saveObservation(45, 3)
    const { run, observedAt } = await saveObservation(1, 8)

    const headers = { authorization: `Bearer ${h.reader}`, 'x-canonry-stored-only': '1' }
    const response = await fetch(`${h.url}/api/v1/projects/alpha/seo/trends?profileId=${profileId}&days=30`, { headers })
    expect(response.status).toBe(200)
    expect(response.headers.get('x-canonry-access')).toBe('stored')
    const expected = seoTrendsSchema.parse(await response.json())
    expect(expected).toMatchObject({ kind: 'domain', profileId, target, days: 30,
      points: [{ runId: run.id, observedAt, organicKeywords: 8, inTop10: 0, estimatedOrganicTraffic: null }],
      changes: { organicKeywords: null, inTop10: null, estimatedOrganicTraffic: null },
    })
    const mcp = await h.mcp(h.reader, ['read'], 'stored-only')
    expect((await mcp.callTool({ name: 'canonry_seo_trends', arguments: { project: 'alpha', profileId, days: 30 } })).structuredContent).toEqual(expected)
    const denied = await mcp.callTool({ name: 'canonry_seo_trends', arguments: { project: 'beta', profileId, days: 30 } })
    expect(denied.structuredContent).toMatchObject({ error: { code: 'FORBIDDEN' } })
    vi.stubEnv('CANONRY_STORED_ONLY', '1')
    const output = configureCli(h.url, h.reader)
    const args = ['seo', 'trends', 'alpha', '--profile-id', profileId, '--days', '30']
    await dispatchRegisteredCommand([...args, '--format', 'json'], 'json', SEO_CLI_COMMANDS)
    expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toEqual(expected)
    await dispatchRegisteredCommand(args, 'text', SEO_CLI_COMMANDS)
    expect(output.mock.calls.at(-1)?.[0]).toBe(`${observedAt}\t${run.id}\t8\t0\tUnavailable\t0\t0\t0\t8`)
    const context = agentViewContextSchema.parse({ view: 'seo', seoProfileId: profileId, seoTrend: { days: 30, metric: 'organicKeywords' } })
    expect(await readAeroViewEvidence({ client: h.api(h.reader), projectName: 'alpha', basePath: '/canonry/', context })).toMatchObject({
      trend: {
        kind: 'domain', profileId, target, days: 30, metric: 'organicKeywords', change: null,
        points: [{ runId: run.id, observedAt, value: 8 }],
      },
      source: { href: '/canonry/projects/alpha/seo-data?seoProfileId=%22site%22&seoTrendDays=30&seoTrendMetric=organicKeywords' },
    })
    expect(h.requested).toEqual([older.run.id, run.id])
    expect(h.state.executions).toBe(0)
  })

  it('says in the CLI that visits are left out when the provider contradicts itself', async () => {
    const h = await fixture()
    const target = { kind: 'domain', value: 'alpha.com', includeSubdomains: true } as const
    const capabilities = [SeoCapabilities['domain-intelligence'], SeoCapabilities['ranked-keywords']]
    const profile = { ...seoProfileFixture, capabilities, targets: [target], keywords: [] }
    await h.api(h.root).putSeoProfile('alpha', 'site', profile)
    const observedAt = new Date(Date.now() - 86_400_000).toISOString()
    const provenance = { provider: SeoProviders.dataforseo, dataset: 'google-labs', engine: 'google' as const, locationCode: profile.locationCode, languageCode: profile.languageCode, device: 'unspecified' as const, collectedAt: observedAt, sourceUpdatedAt: null }
    seedSeoEvidence(h.db, {
      id: 'disagrees', projectId: 'alpha', profileId: 'site', profile, createdAt: observedAt, finishedAt: observedAt, status: 'completed',
      tasks: capabilities.map(capability => ({
        request: { capability, target, keywords: [], locationCode: profile.locationCode, languageCode: profile.languageCode, limit: profile.limit, tag: capability },
        results: capability === SeoCapabilities['ranked-keywords']
          ? { ...emptySeoResults(), rankedKeywords: [{ target, keyword: 'solar panels', url: null, rankOrganic: 2, rankAbsolute: null, searchVolume: null, estimatedTraffic: 90, cpcUsd: null, keywordDifficulty: null, serpFeatures: [], provenance }] }
          : { ...emptySeoResults(), domainIntelligence: [{ target, organicKeywords: 8, estimatedOrganicTraffic: 30, estimatedOrganicTrafficValueUsd: 12, top1: 0, top2To3: 1, top4To10: 0, top11To20: 0, provenance }] },
      })),
    })
    const output = configureCli(h.url, h.reader)
    const reason = "Estimated traffic is left out where the provider's site total is below the sum of its own listed searches."
    for (const [view, line] of [
      ['trends', `${observedAt}\tdisagrees\t8\t1\tLeft out\t1\t0\t0\t7`],
      ['overview', 'alpha.com: 8 organic keywords · 1 in top 10 · Unavailable estimated monthly traffic · Unavailable a month as ads'],
    ]) {
      output.mockClear()
      await dispatchRegisteredCommand(['seo', view!, 'alpha', '--profile-id', 'site'], 'text', SEO_CLI_COMMANDS)
      expect(output.mock.calls.map(([text]) => text)).toEqual(expect.arrayContaining([line, reason]))
    }
  })

  it('selects the same saved search through ranked trend HTTP, CLI and MCP reads', async () => {
    const h = await fixture()
    const profileId = 'default-ranks'
    const target = { kind: 'domain', value: 'alpha.com', includeSubdomains: true } as const
    const capability = SeoCapabilities['ranked-keywords']
    const profile = { ...seoProfileFixture, capabilities: [capability], targets: [target], keywords: [] }
    await h.api(h.root).putSeoProfile('alpha', profileId, profile)
    const keyword = 'solar installers near me'
    for (const [day, rank] of [[4, 19], [1, 7]] as const) {
      const observedAt = new Date(Date.now() - day * 86_400_000).toISOString()
      const id = `ranked-${day}`
      seedSeoEvidence(h.db, {
        id, projectId: 'alpha', profileId, profile, createdAt: observedAt, finishedAt: observedAt, status: 'completed',
        tasks: [{
          request: { capability, target, keywords: [], locationCode: profile.locationCode, languageCode: profile.languageCode, limit: profile.limit, tag: id },
          results: { ...emptySeoResults(), rankedKeywords: [keyword, 'solar panel maintenance'].map((search, index) => ({
            target, keyword: search, url: null, rankOrganic: rank + index, rankAbsolute: null, searchVolume: null,
            estimatedTraffic: null, cpcUsd: null, keywordDifficulty: null, serpFeatures: [],
            provenance: { provider: SeoProviders.dataforseo, dataset: 'google-ranked-keywords', engine: 'google', locationCode: profile.locationCode, languageCode: profile.languageCode, device: 'unspecified', collectedAt: observedAt, sourceUpdatedAt: null },
          })) },
        }],
      })
    }

    const query = { profileId, days: 30, keyword: 'solar panel maintenance' } as const
    const result = await h.api(h.reader).getSeoTrends('alpha', query)
    expect(result).toMatchObject({ kind: 'ranked', keyword: query.keyword, points: [{ rankOrganic: 20 }, { rankOrganic: 8 }], changes: { rankOrganic: { difference: -12, tone: 'better' } } })
    const mcp = await h.mcp(h.reader, ['read'], 'stored-only')
    expect((await mcp.callTool({ name: 'canonry_seo_trends', arguments: { project: 'alpha', ...query } })).structuredContent).toEqual(result)
    vi.stubEnv('CANONRY_STORED_ONLY', '1')
    const output = configureCli(h.url, h.reader)
    const args = ['seo', 'trends', 'alpha', '--profile-id', profileId, '--days', '30', '--keyword', query.keyword]
    await dispatchRegisteredCommand([...args, '--format', 'json'], 'json', SEO_CLI_COMMANDS)
    expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toEqual(result)
    await dispatchRegisteredCommand(args, 'text', SEO_CLI_COMMANDS)
    expect(output.mock.calls.map(([line]) => line)).toContain(`Search: ${query.keyword}`)
    expect(output.mock.calls.at(-1)?.[0]).toBe(`${result.points.at(-1)?.observedAt}\tranked-1\t8`)
    expect(h.state.executions).toBe(0)
  })

  it('preserves scoped competitor evidence and gap filters across stored-only HTTP, CLI and MCP reads', async () => {
    const policy = { maxRunCostMicros: 1_000_000, accountDailyLimitMicros: 1_000_000, accountMonthlyLimitMicros: 1_000_000, projectMonthlyLimitMicros: 1_000_000 }
    const execute = vi.fn<SeoAdapter['execute']>().mockRejectedValue(new Error('Stored reads must not spend'))
    const adapter: SeoAdapter = {
      provider: SeoProviders.dataforseo, accountKey: 'account-a',
      capabilities: [SeoCapabilities['keyword-metrics'], SeoCapabilities['competitor-discovery'], SeoCapabilities['keyword-gaps']],
      estimate: () => ({ maxCostMicros: 10_000, catalogRevision: 'prices-1' }), execute,
    }
    const h = await fixture({ getSeoRuntime: () => ({ connections: [{ id: 'primary', label: 'Search data', adapter }], policy }) })
    const api = h.api(h.root)
    const target = { kind: 'domain', value: 'alpha.com', includeSubdomains: true } as const
    const competitor = { kind: 'domain', value: 'rival.com', includeSubdomains: true } as const
    await api.putSeoProfile('alpha', 'competition', {
      ...seoProfileFixture, name: 'Organic competitors', capabilities: [SeoCapabilities['competitor-discovery'], SeoCapabilities['keyword-gaps']],
      targets: [target], competitors: [competitor], keywords: [],
    })
    const intent = await api.createSeoRefreshIntent('alpha', { profileId: 'competition' })
    const run = await api.syncSeo('alpha', { quoteToken: intent.token, idempotencyKey: 'competitor-transport' })
    const repository = new SeoRepository(h.db)
    const provenance = { provider: SeoProviders.dataforseo, dataset: 'dataforseo-labs/google/domain-intersection', engine: 'google', locationCode: 2840, languageCode: 'en', device: 'unspecified', collectedAt: '2026-10-27T12:00:00.000Z', sourceUpdatedAt: null } as const
    for (let task = repository.claim(run.id, { ...policy, accountKey: 'account-a' }); task; task = repository.claim(run.id, { ...policy, accountKey: 'account-a' })) {
      const results = emptySeoResults()
      if (task.request.capability === SeoCapabilities['competitor-discovery']) {
        results.competitors = [
          { target, domain: competitor.value, sharedKeywords: 7, averagePosition: 3.5, organicKeywords: 0, estimatedOrganicTraffic: null, provenance },
          { target, domain: 'bright.com', sharedKeywords: 20, averagePosition: 2, organicKeywords: 100, estimatedOrganicTraffic: 150, provenance },
          { target, domain: 'unknown.com', sharedKeywords: null, averagePosition: null, organicKeywords: null, estimatedOrganicTraffic: null, provenance },
        ]
      } else if (task.request.comparison?.mode === SeoKeywordGapModes.shared) {
        results.keywordGaps = [
          { target, competitor, keyword: 'solar installer', targetRankOrganic: 8, competitorRankOrganic: 3, targetUrl: 'https://alpha.com/solar', competitorUrl: 'https://rival.com/solar', searchVolume: 0, keywordDifficulty: null, cpcUsd: null, kind: SeoKeywordGapKinds.outranked, rankGap: 5, provenance },
          { target, competitor, keyword: 'roof panels', targetRankOrganic: 2, competitorRankOrganic: 6, targetUrl: 'https://alpha.com/roof', competitorUrl: 'https://rival.com/roof', searchVolume: 100, keywordDifficulty: 10, cpcUsd: 2, kind: SeoKeywordGapKinds.shared, rankGap: -4, provenance },
        ]
      } else {
        results.keywordGaps = [{ target, competitor, keyword: 'solar battery', targetRankOrganic: null, competitorRankOrganic: 2, targetUrl: null, competitorUrl: 'https://rival.com/battery', searchVolume: null, keywordDifficulty: 40, cpcUsd: null, kind: SeoKeywordGapKinds.missing, rankGap: null, provenance }]
      }
      repository.settle(task.id, { outcome: SeoAdapterOutcomes.completed, error: null, fetchedAt: provenance.collectedAt, tasks: [{ remoteTaskId: task.id, statusCode: 20000, costMicros: 100 }], results }, task.leaseOwner!)
    }
    vi.stubEnv('CANONRY_STORED_ONLY', '1')
    const selection = { profileId: 'competition', runId: run.id, limit: 1, offset: 0 }
    const reader = h.api(h.reader)
    const client = await h.mcp(h.reader, ['read'], 'stored-only')
    const output = configureCli(h.url, h.reader)
    await dispatchRegisteredCommand(['seo', 'run', 'show', 'alpha', run.id], 'text', SEO_CLI_COMMANDS)
    expect(output.mock.calls.map(call => call[0])).toEqual(expect.arrayContaining([
      '  keyword-gaps · alpha.com vs rival.com · shared: completed',
      '  keyword-gaps · alpha.com vs rival.com · missing: completed',
    ]))
    const headers = { authorization: `Bearer ${h.reader}`, 'x-canonry-stored-only': '1' }
    const query = new URLSearchParams({ profileId: 'competition', runId: run.id, limit: '1', offset: '0' })
    const competitorResponse = await fetch(`${h.url}/api/v1/projects/alpha/seo/competitors?${query}`, { headers })
    expect(competitorResponse.status).toBe(200)
    expect(competitorResponse.headers.get('x-canonry-access')).toBe('stored')
    const competitors = seoCompetitorListSchema.parse(await competitorResponse.json())
    expect(competitors).toMatchObject({ total: 3, items: [{ domain: 'rival.com', organicKeywords: 0, estimatedOrganicTraffic: null, target, provenance }] })
    expect((await client.callTool({ name: 'canonry_seo_competitors', arguments: { project: 'alpha', ...selection } })).structuredContent).toEqual(competitors)
    await dispatchRegisteredCommand(['seo', 'competitors', 'alpha', '--profile-id', 'competition', '--run-id', run.id, '--limit', '1', '--offset', '0', '--format', 'json'], 'json', SEO_CLI_COMMANDS)
    expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toEqual(competitors)

    const selected = { ...selection, kind: SeoKeywordGapKinds.shared }
    const gapResponse = await fetch(`${h.url}/api/v1/projects/alpha/seo/keyword-gaps?${query}&kind=shared`, { headers })
    expect(gapResponse.status).toBe(200)
    expect(gapResponse.headers.get('x-canonry-access')).toBe('stored')
    const gaps = seoKeywordGapListSchema.parse(await gapResponse.json())
    expect(gaps).toMatchObject({ total: 2, items: [{ keyword: 'solar installer', kind: SeoKeywordGapKinds.outranked, rankGap: 5, searchVolume: 0, keywordDifficulty: null, competitor, provenance }] })
    expect((await client.callTool({ name: 'canonry_seo_keyword_gaps', arguments: { project: 'alpha', ...selected } })).structuredContent).toEqual(gaps)
    await dispatchRegisteredCommand(['seo', 'keyword-gaps', 'alpha', '--profile-id', 'competition', '--run-id', run.id, '--kind', 'shared', '--limit', '1', '--offset', '0', '--format', 'json'], 'json', SEO_CLI_COMMANDS)
    expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toEqual(gaps)
    await dispatchRegisteredCommand(['seo', 'keyword-gaps', 'alpha', '--profile-id', 'competition', '--kind', 'missing'], 'text', SEO_CLI_COMMANDS)
    expect(String(output.mock.calls.at(-1)?.[0])).toContain('solar battery\talpha.com Not found\trival.com #2\tmissing\tRank gap Unavailable\tVolume Not available')

    const sortedCompetitorSelection = { ...selection, sort: SeoCompetitorSorts['-shared'], offset: 1 }
    const sortedCompetitors = await reader.getSeoCompetitors('alpha', sortedCompetitorSelection)
    expect(sortedCompetitors).toMatchObject({ runId: run.id, total: 3, limit: 1, offset: 1, items: [{ domain: 'rival.com', sharedKeywords: 7 }] })
    expect((await client.callTool({ name: 'canonry_seo_competitors', arguments: { project: 'alpha', ...sortedCompetitorSelection } })).structuredContent).toEqual(sortedCompetitors)
    await dispatchRegisteredCommand(['seo', 'competitors', 'alpha', '--profile-id', 'competition', '--run-id', run.id, '--sort=-shared', '--limit', '1', '--offset', '1', '--format', 'json'], 'json', SEO_CLI_COMMANDS)
    expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toEqual(sortedCompetitors)

    const sortedGapSelection = { ...selected, sort: SeoKeywordGapSorts['-volume'], offset: 1 }
    const sortedGaps = await reader.getSeoKeywordGaps('alpha', sortedGapSelection)
    expect(sortedGaps).toMatchObject({ runId: run.id, total: 2, limit: 1, offset: 1, items: [{ keyword: 'solar installer', searchVolume: 0 }] })
    expect((await client.callTool({ name: 'canonry_seo_keyword_gaps', arguments: { project: 'alpha', ...sortedGapSelection } })).structuredContent).toEqual(sortedGaps)
    await dispatchRegisteredCommand(['seo', 'keyword-gaps', 'alpha', '--profile-id', 'competition', '--run-id', run.id, '--kind', 'shared', '--sort=-volume', '--limit', '1', '--offset', '1', '--format', 'json'], 'json', SEO_CLI_COMMANDS)
    expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toEqual(sortedGaps)

    const next = { ...sortedGapSelection, offset: 2 }
    const empty = await reader.getSeoKeywordGaps('alpha', next)
    expect(empty).toEqual({ runId: run.id, total: 2, items: [], limit: 1, offset: 2 })
    expect((await client.callTool({ name: 'canonry_seo_keyword_gaps', arguments: { project: 'alpha', ...next } })).structuredContent).toEqual(empty)
    await expect(reader.getSeoCompetitors('beta', selection)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await client.callTool({ name: 'canonry_seo_keyword_gaps', arguments: { project: 'beta', ...selected } })).structuredContent).toMatchObject({ error: { code: 'FORBIDDEN' } })
    await expect(dispatchRegisteredCommand(['seo', 'keyword-gaps', 'alpha', '--kind', 'paid'], 'text', SEO_CLI_COMMANDS)).rejects.toMatchObject({ exitCode: 1 })
    await expect(dispatchRegisteredCommand(['seo', 'competitors', 'alpha', '--sort=volume'], 'text', SEO_CLI_COMMANDS)).rejects.toMatchObject({ exitCode: 1 })
    await expect(dispatchRegisteredCommand(['seo', 'keyword-gaps', 'alpha', '--sort=traffic'], 'text', SEO_CLI_COMMANDS)).rejects.toMatchObject({ exitCode: 1 })
    expect(execute).not.toHaveBeenCalled()
  })

  it('filters saved market rankings identically through API, CLI and MCP', async () => {
    const policy = { maxRunCostMicros: 1_000_000, accountDailyLimitMicros: 1_000_000, accountMonthlyLimitMicros: 1_000_000, projectMonthlyLimitMicros: 1_000_000 }
    const adapter: SeoAdapter = {
      provider: SeoProviders.dataforseo, accountKey: 'account-a', capabilities: [SeoCapabilities['keyword-metrics'], SeoCapabilities['market-rankings']],
      estimate: () => ({ maxCostMicros: 10_000, catalogRevision: 'prices-1' }), execute: () => Promise.reject(new Error('Unexpected live request')),
    }
    const h = await fixture({ getSeoRuntime: () => ({ connections: [{ id: 'primary', label: 'Search data', adapter }], policy }) })
    h.db.insert(queries).values({ id: 'q1', projectId: 'alpha', query: 'best solar installer', createdAt: new Date().toISOString() }).run()
    h.db.update(projects).set({ locations: [{ label: 'Phoenix', city: 'Phoenix', region: 'AZ', country: 'US' }, { label: 'Tucson', city: 'Tucson', region: 'AZ', country: 'US' }] }).where(eq(projects.id, 'alpha')).run()
    const api = h.api(h.root)
    await api.putSeoProfile('alpha', 'markets', {
      ...seoProfileFixture, name: 'Market rankings', capabilities: [SeoCapabilities['market-rankings']], keywords: [], targets: [{ kind: 'domain', value: 'alpha.com', includeSubdomains: true }],
      rankings: { locations: [{ key: 'Phoenix', locationCode: 1013462, label: 'Phoenix, AZ' }, { key: 'Tucson', locationCode: 1013463, label: 'Tucson, AZ' }], depth: 50, device: 'mobile', searchText: 'query' },
    })
    const intent = await api.createSeoRefreshIntent('alpha', { profileId: 'markets' })
    const run = await api.syncSeo('alpha', { quoteToken: intent.token, idempotencyKey: 'market-rankings' })
    const repository = new SeoRepository(h.db)
    for (let task = repository.claim(run.id, { ...policy, accountKey: 'account-a' }); task; task = repository.claim(run.id, { ...policy, accountKey: 'account-a' })) {
      const search = task.request.search!
      // Phoenix's search ranks the site; Tucson's fails and stores nothing.
      const failed = search.markets.some(({ context }) => context.marketKey === 'Tucson')
      const rows: SeoMarketRanking[] = failed ? [] : search.markets.map(({ context }) => ({
        ...context, searchText: task.request.keywords[0]!, locationLabel: search.locationLabel, target: { kind: 'domain', value: 'alpha.com', includeSubdomains: true },
        searchStatus: 'completed', rankOrganic: 3, rankAbsolute: null, url: 'https://alpha.com/solar', depth: 50, competitors: [{ domain: 'rival.com', rankOrganic: 1 }],
        provenance: { provider: 'dataforseo', dataset: 'dataforseo-serp/google/market-rankings', engine: 'google', locationCode: task.request.locationCode, languageCode: 'en', device: 'mobile', collectedAt: '2026-10-25T12:00:00.000Z', sourceUpdatedAt: null },
      }))
      repository.settle(task.id, { outcome: failed ? SeoAdapterOutcomes.failed : SeoAdapterOutcomes.completed, error: null, fetchedAt: '2026-10-25T12:00:00.000Z', tasks: [{ remoteTaskId: task.id, statusCode: failed ? 40101 : 20000, costMicros: 10_000 }], results: { ...emptySeoResults(), marketRankings: rows } }, task.leaseOwner!)
    }
    const query = { profileId: 'markets', marketKey: 'Tucson' }
    const expected = await h.api(h.reader).getSeoMarketRankings('alpha', query)
    // The failed search still answers its market, with nothing checked and no source.
    expect(expected).toMatchObject({ runId: run.id, total: 1, items: [{ marketKey: 'Tucson', queryText: 'best solar installer', searchText: 'best solar installer', searchStatus: 'failed', rankOrganic: null, depth: 0, provenance: null, locationLabel: 'Tucson, AZ' }] })
    const client = await h.mcp(h.reader, ['read'])
    expect((await client.callTool({ name: 'canonry_seo_market_rankings', arguments: { project: 'alpha', ...query } })).structuredContent).toEqual(expected)
    const output = configureCli(h.url, h.reader)
    await dispatchRegisteredCommand(['seo', 'market-rankings', 'alpha', '--profile-id', 'markets', '--market', 'Tucson', '--format', 'json'], 'json', SEO_CLI_COMMANDS)
    expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toEqual(expected)
    await dispatchRegisteredCommand(['seo', 'market-rankings', 'alpha', '--profile-id', 'markets', '--market', 'Tucson'], 'text', SEO_CLI_COMMANDS)
    expect(String(output.mock.calls.at(-1)?.[0])).toBe('Tucson\tbest solar installer\tSearch failed\tNo ranking page\tNo result\tSearched as "best solar installer" from Tucson, AZ')
    await dispatchRegisteredCommand(['seo', 'market-rankings', 'alpha', '--profile-id', 'markets', '--market', 'Phoenix'], 'text', SEO_CLI_COMMANDS)
    expect(String(output.mock.calls.at(-1)?.[0])).toBe('Phoenix\tbest solar installer\tGoogle rank 3\thttps://alpha.com/solar\tTop rival rival.com #1 (ahead) · rank gap 2\tSearched as "best solar installer" from Phoenix, AZ · mobile · 2026-10-25T12:00:00.000Z')

    // Outcome, text and order filters, and the outcome summary, read the same through every surface.
    const filtered = { profileId: 'markets', outcome: 'failed' as const, q: 'SOLAR', sort: '-rank' as const }
    const expectedFiltered = await h.api(h.reader).getSeoMarketRankings('alpha', filtered)
    expect(expectedFiltered.items.map(row => [row.marketKey, row.outcome, row.rivalAhead])).toEqual([['Tucson', 'failed', false]])
    expect((await client.callTool({ name: 'canonry_seo_market_rankings', arguments: { project: 'alpha', ...filtered } })).structuredContent).toEqual(expectedFiltered)
    await dispatchRegisteredCommand(['seo', 'market-rankings', 'alpha', '--profile-id', 'markets', '--outcome', 'failed', '--search', 'SOLAR', '--sort=-rank', '--format', 'json'], 'json', SEO_CLI_COMMANDS)
    expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toEqual(expectedFiltered)
    const summary = await h.api(h.reader).getSeoMarketRankingSummary('alpha', { profileId: 'markets' })
    // The failed search is counted as failed, never as a query that does not rank.
    expect(summary).toMatchObject({
      runId: run.id, depth: 50, totals: { queries: 2, page1: 1, notRanked: 0, failed: 1, needsWork: 0, rivalAhead: 1 },
      groups: [{ key: 'Phoenix', kind: 'market', counts: { queries: 1, page1: 1 } }, { key: 'Tucson', kind: 'market', counts: { queries: 1, notRanked: 0, failed: 1 } }],
    })
    expect((await client.callTool({ name: 'canonry_seo_market_summary', arguments: { project: 'alpha', profileId: 'markets' } })).structuredContent).toEqual(summary)
    await dispatchRegisteredCommand(['seo', 'market-summary', 'alpha', '--profile-id', 'markets', '--format', 'json'], 'json', SEO_CLI_COMMANDS)
    expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toEqual(summary)
    output.mockClear()
    await dispatchRegisteredCommand(['seo', 'market-summary', 'alpha', '--profile-id', 'markets', '--market', 'Tucson'], 'text', SEO_CLI_COMMANDS)
    expect(output.mock.calls.map(call => String(call[0]))).toEqual([
      `Market rankings summary · run ${run.id} · market Tucson · 1 query`,
      'Page 1 0 · 11-20 0 · 21-50 0 · Not in top 50 0 · Partly checked 0 · Failed 1 · Not searched 0 · Needs work 0 · Rival ahead 0',
    ])
    // Aero reads the same summary for the market on screen, and links back to it.
    const tucson = await h.api(h.reader).getSeoMarketRankingSummary('alpha', { profileId: 'markets', runId: run.id, marketKey: 'Tucson' })
    expect(await readAeroViewEvidence({ client: h.api(h.reader), projectName: 'alpha', basePath: '/canonry/', context: { view: 'seo', seoProfileId: 'markets', seoMarketKey: 'Tucson' } })).toMatchObject({
      marketRankings: tucson, source: { href: '/canonry/projects/alpha/seo-data?seoProfileId=markets&seoMarket=Tucson' },
    })
  })
})
