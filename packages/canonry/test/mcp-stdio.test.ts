import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { Client, type JSONRPCMessage } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { providerSettingsFixture } from './fixtures/provider-connection.js'
import { canonryMcpTools } from '../src/mcp/tool-registry.js'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const repoRoot = path.resolve(packageRoot, '..', '..')
const tsxCli = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs')
const mcpCli = path.join(packageRoot, 'src', 'mcp', 'cli.ts')

/**
 * Successful MCP requests produce no stderr diagnostics. Transport failures
 * belong on stderr; stdout carries MCP frames only.
 *
 * One Node-generated line would otherwise break it: the subprocess is
 * `node <tsx>/cli.mjs src/mcp/cli.ts`, and tsx's ESM loader calls
 * `module.register()`, deprecated in Node 26 (DEP0205). That is a dev-only
 * transpiler emitting it, not canonry, and it says nothing about the MCP
 * contract.
 *
 * It is silenced at the SOURCE — `--disable-warning=DEP0205` via NODE_OPTIONS
 * on the child, see `startMcpClient` below — rather than by filtering the
 * stream afterwards. A
 * filter is the wrong instrument here: any pattern broad enough to catch
 * Node's `(node:<pid>) ...` prefix also catches `MaxListenersExceededWarning`
 * and `UnhandledPromiseRejectionWarning`, which are exactly the signals this
 * assertion exists to surface. Disabling one warning code by name keeps every
 * other diagnostic — and every byte canonry writes — a test failure.
 *
 * `--disable-warning` landed in Node 21.3, so it is available on every major
 * in this repo's supported range.
 */

/**
 * Budget for spawn through the `initialize` response, which is where the two
 * subprocess cases below spend nearly all of their time. Each one starts
 * `node tsx src/mcp/cli.ts`, and that child transpiles the whole CLI import
 * graph — the API client plus the 188-entry tool registry — before it can write
 * its first frame. Measured: ~1.2-1.9s of handshake on an idle 12-core box,
 * ~10s at 7x CPU oversubscription, against tens of milliseconds for every
 * assertion that follows.
 *
 * That fits inside vitest's 5000ms default only while the machine is idle. Run
 * as part of `pnpm run test` (658 files, one worker per core) both cases timed
 * out in roughly 1 run in 3 — always at the handshake, never with an assertion
 * diff, which is why the failures read as "no output" rather than as a bug.
 *
 * So the ceiling is raised where the cost actually is. There is no sleep to
 * tune: `startMcpClient` waits on the `initialize` response itself, and this
 * budget exists only so a child that never answers reports why.
 */
const HANDSHAKE_TIMEOUT_MS = 30_000

/**
 * Per-case ceiling. Deliberately above `HANDSHAKE_TIMEOUT_MS` so a subprocess
 * that hangs loses the race to the handshake's own error — which names the
 * phase and carries the child's stderr — instead of to vitest's generic "Test
 * timed out" pointing at the `it()`.
 */
const SUBPROCESS_CASE_TIMEOUT_MS = 45_000

describe('canonry-mcp stdio', () => {
  const clients: Client[] = []
  const servers: Array<{ close: () => Promise<void> }> = []

  // Same contention applies to teardown: killing the child and awaiting its
  // exit is fast, but not against the default 10s hook budget on a loaded box.
  afterEach(async () => {
    await Promise.all(clients.splice(0).map(client => client.close()))
    await Promise.all(servers.splice(0).map(server => server.close()))
  }, HANDSHAKE_TIMEOUT_MS)

  it.each([
    { era: 'legacy', profile: false }, { era: 'modern', profile: false },
    { era: 'legacy', profile: true }, { era: 'modern', profile: true },
  ] as const)('lists and calls tools through $era stdio frames (named profile: $profile)', async ({ era, profile }) => {
    const runRequests: unknown[] = []
    const api = await startStubApi(body => runRequests.push(body), undefined, profile)
    servers.push(api)

    const onToolsChanged = vi.fn()
    const { client, transport, stderr } = await startMcpClient({
      apiOrigin: api.origin,
      configPrefix: 'canonry-mcp-stdio-',
      database: '/tmp/canonry-mcp-stdio.sqlite',
      clientName: 'canonry-mcp-test',
      era, onToolsChanged,
    })
    clients.push(client)
    const protocolErrors = vi.fn()
    client.onerror = protocolErrors
    expect(client.getProtocolEra()).toBe(era)
    expect(Boolean(client.autoOpenedSubscription)).toBe(era === 'modern')

    const list = await client.listTools()
    expect(list.tools).toHaveLength(profile ? 18 : 17)
    const listedNames = list.tools.map(tool => tool.name)
    if (profile) {
      expect(listedNames).toContain('canonry_mcp_profile')
      const identity = await client.callTool({ name: 'canonry_mcp_profile', arguments: {} })
      expect(identity.structuredContent).toMatchObject({ userId: 'named-reader', scopes: ['read'] })
    } else {
      expect(listedNames).not.toContain('canonry_mcp_profile')
      await expect(client.callTool({ name: 'canonry_mcp_profile', arguments: {} })).rejects.toThrow('Tool canonry_mcp_profile not found')
    }
    expect(listedNames).toContain('canonry_projects_list')
    expect(listedNames).toContain('canonry_project_overview')
    expect(listedNames).toContain('canonry_search')
    expect(listedNames).toContain('canonry_doctor')
    expect(listedNames).toContain('canonry_status')
    expect(listedNames).toContain('canonry_answerability')
    expect(listedNames).toContain('canonry_apply_config_preview')
    expect(listedNames).toContain('canonry_key_self')
    expect(listedNames).toContain('canonry_help')
    expect(listedNames).toContain('canonry_load_toolkit')
    expect(listedNames).not.toContain('canonry_insights_list')

    const help = await client.callTool({ name: 'canonry_help', arguments: { includeCatalog: true } })
    expect(help.isError).not.toBe(true)
    const helpPayload = jsonText(help) as { toolkits: Array<{ name: string; toolCount: number }> }
    expect(helpPayload.toolkits.map(t => t.name)).toEqual(['seo', 'monitoring', 'setup', 'gsc', 'bing', 'ga', 'gbp', 'ads', 'google-ads', 'gtm', 'conversion-tracking', 'traffic', 'wordpress', 'agent', 'discovery'])

    const projects = await client.callTool({ name: 'canonry_projects_list', arguments: {} })
    expect(projects.isError).not.toBe(true)
    expect(jsonText(projects)).toEqual([{ name: 'acme', canonicalDomain: 'acme.example.com', country: 'US', language: 'en' }])

    const museRun = await client.callTool({
      name: 'canonry_run_trigger',
      arguments: { project: 'acme', request: { providers: ['muse'], trigger: 'probe' } },
    })
    expect(museRun.isError).not.toBe(true)
    expect(jsonText(museRun)).toMatchObject({ id: 'run-muse-1' })
    expect(runRequests).toEqual([{ providers: ['muse'], trigger: 'probe' }])

    // The pipelining caveat documented on canonry_load_toolkit and in docs/mcp.md must match
    // the error wording the MCP SDK actually emits. If the SDK changes its message, both the
    // tool description and the docs need to be updated together.
    await expect(client.callTool({ name: 'canonry_insights_list', arguments: { project: 'acme' } })).rejects.toMatchObject({
      name: 'ProtocolError', code: -32602, message: 'Tool canonry_insights_list disabled',
    })
    const loadToolkitTool = list.tools.find(tool => tool.name === 'canonry_load_toolkit')
    expect(loadToolkitTool?.description ?? '').toContain('Tool ... disabled')

    const loaded = await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'monitoring' } })
    expect(loaded.isError).not.toBe(true)
    expect(jsonText(loaded)).toMatchObject({ status: 'loaded', name: 'monitoring' })
    await vi.waitFor(() => expect(onToolsChanged).toHaveBeenCalledTimes(1))

    const expandedList = await client.listTools()
    expect(expandedList.tools.map(tool => tool.name)).toContain('canonry_insights_list')

    const insights = await client.callTool({ name: 'canonry_insights_list', arguments: { project: 'acme' } })
    expect(insights.isError).not.toBe(true)
    expect(jsonText(insights)).toEqual([])

    const setupLoad = await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'setup' } })
    expect(setupLoad.isError).not.toBe(true)
    await vi.waitFor(() => expect(onToolsChanged).toHaveBeenCalledTimes(2))

    const reload = await client.callTool({ name: 'canonry_providers_reload', arguments: {} })
    expect(reload.isError).not.toBe(true)
    expect(jsonText(reload)).toEqual({ reloaded: true, providers: [{ name: 'gemini', configured: true }] })
    const provider = await client.callTool({ name: 'canonry_provider_settings_get', arguments: { provider: 'openai' } })
    expect(provider.isError).not.toBe(true)
    expect(jsonText(provider)).toEqual(providerSettingsFixture)
    const reset = await client.callTool({ name: 'canonry_provider_settings_update', arguments: { provider: 'openai', reset: { model: true, quota: ['maxRequestsPerDay'] }, expectedRevision: 'connection-v1' } })
    expect(reset.isError).not.toBe(true)
    expect(jsonText(reset)).toEqual({ name: 'openai', configured: true })
    const missingImpact = await client.callTool({ name: 'canonry_provider_disconnect', arguments: { provider: 'openai' } })
    expect(missingImpact.isError).toBe(true)
    const disconnected = await client.callTool({ name: 'canonry_provider_disconnect', arguments: { provider: 'openai', expectedImpactRevision: 'impact-v1' } })
    expect(disconnected.isError).not.toBe(true)
    expect(jsonText(disconnected)).toEqual({ ...providerSettingsFixture, configured: false, apiKeyConfigured: false })


    const addQueries = await client.callTool({
      name: 'canonry_queries_add',
      arguments: { project: 'acme', request: { queries: ['alpha', 'alpha'] } },
    })
    expect(addQueries.isError).not.toBe(true)
    // The class is the API's, read back from the rows the append returns; the
    // repeated query is reported once.
    expect(jsonText(addQueries)).toEqual({ ok: true, queryClasses: [{ query: 'alpha', queryClass: 'non-brand' }] })

    const invalid = await client.callTool({
      name: 'canonry_queries_add',
      arguments: { project: 'acme', request: { queries: [] } },
    })
    expect(invalid.isError).toBe(true)
    const text = invalid.content?.[0]
    expect(text && text.type === 'text').toBe(true)
    expect((text as { text: string }).text).not.toContain('MCP error -32602')
    const envelope = JSON.parse((text as { text: string }).text) as {
      error: { code: string; message: string; details?: { issues?: unknown[] } }
    }
    expect(envelope.error.code).toBe('VALIDATION_ERROR')
    expect(envelope.error.details?.issues).toBeTruthy()

    await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'wordpress' } })
    const posts = await client.callTool({
      name: 'canonry_wordpress_posts',
      arguments: { project: 'acme', env: 'staging', status: 'draft', reference: 'r-1' },
    })
    expect(posts.structuredContent).toEqual({ env: 'staging', posts: [], nextCursor: null })

    const trafficLoad = await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'traffic' } })
    expect(trafficLoad.isError).not.toBe(true)

    const trafficSources = await client.callTool({
      name: 'canonry_traffic_sources_list',
      arguments: { project: 'acme' },
    })
    expect(trafficSources.isError).not.toBe(true)
    expect(jsonText(trafficSources)).toEqual({ sources: [] })

    const trafficSync = await client.callTool({
      name: 'canonry_traffic_sync',
      arguments: { project: 'acme', sourceId: 'src-1', sinceMinutes: 30 },
    })
    expect(trafficSync.isError).not.toBe(true)
    expect(jsonText(trafficSync)).toMatchObject({ runId: 'run-traffic-1', sourceId: 'src-1' })

    expect(stderr()).toBe('')
    // Malformed wire data reaches the real SDK transport diagnostic callback.
    await transport.send({ jsonrpc: '1.0', id: 'invalid-frame', method: 'tools/list' } as unknown as JSONRPCMessage)
    await vi.waitFor(() => expect(stderr()).toContain('canonry-mcp: '))
    expect(stderr()).toContain('jsonrpc')
    expect((await client.listTools()).tools.map(tool => tool.name)).toContain('canonry_projects_list')
    expect(protocolErrors).not.toHaveBeenCalled()
  }, SUBPROCESS_CASE_TIMEOUT_MS)

  it('docs/mcp.md documents the same pipelining error wording the SDK emits', () => {
    const docsPath = path.resolve(repoRoot, 'docs', 'mcp.md')
    const docs = fs.readFileSync(docsPath, 'utf8')
    expect(docs).toContain('Tool ... disabled')
  })

  it('loads every permitted toolkit with --eager without granting unknown operator authority', async () => {
    const api = await startStubApi()
    servers.push(api)

    const { client } = await startMcpClient({
      apiOrigin: api.origin,
      configPrefix: 'canonry-mcp-eager-',
      database: '/tmp/canonry-mcp-eager.sqlite',
      clientName: 'canonry-mcp-eager-test',
      args: ['--eager'],
    })
    clients.push(client)

    const list = await client.listTools()
    // This older host has no /keys/self: internal tools must fail closed.
    const permitted = canonryMcpTools.filter(tool => !tool.requiresOperator && !tool.requiresConnectionProfile)
    expect(list.tools).toHaveLength(permitted.length + 2)
    const names = list.tools.map(tool => tool.name)
    expect(names).toEqual(expect.arrayContaining(permitted.map(tool => tool.name)))
    for (const name of ['canonry_logs_list', 'canonry_telemetry_get', 'canonry_telemetry_update']) {
      expect(names).not.toContain(name)
      await expect(client.callTool({ name, arguments: {} })).rejects.toMatchObject({
        name: 'ProtocolError', code: -32602, message: `Tool ${name} not found`,
      })
    }
    expect(list.tools.find(tool => tool.name === 'canonry_results_clear')?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
    expect(names).toContain('canonry_insights_list')
    expect(names).toContain('canonry_project_overview')
    expect(names).not.toContain('canonry_report')
    expect(names).toContain('canonry_traffic_analytics')
    expect(names).toContain('canonry_history_global')
    expect(names).toContain('canonry_search')
    expect(names).toContain('canonry_competitor_landscape')
    expect(names).toContain('canonry_competitors_suggest')
    expect(names).toContain('canonry_competitors_change_preview')
    expect(names).toContain('canonry_backlinks_latest_release')
    expect(names).toContain('canonry_traffic_connect_vercel')
    expect(names).toContain('canonry_traffic_referral_assessment')
    expect(names).toContain('canonry_ads_operation_resume_activation')
    expect(names).toContain('canonry_google_ads_sync')
    expect(names).toContain('canonry_gtm_sync')
    expect(names).toContain('canonry_conversion_tracking_integrity')
    expect(names).toContain('canonry_gsc_sitemaps_submit')
    expect(names).toContain('canonry_query_tracking_workspace')
    expect(names).toContain('canonry_query_tracking_preview')
    expect(names).toContain('canonry_query_tracking_commit')
    expect(names).toContain('canonry_research_batch_start')
    expect(names).toContain('canonry_snapshot')
    expect(names).toContain('canonry_help')

    const draftAction = list.tools.find(tool => tool.name === 'canonry_measurement_draft_action')
    expect(draftAction?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        project: { type: 'string' },
        operation: {},
      },
      required: expect.arrayContaining(['project', 'operation']),
    })

    const draftInput = draftAction?.inputSchema as {
      properties?: {
        operation?: {
          anyOf?: OperationBranch[]
          oneOf?: OperationBranch[]
        }
      }
    }
    type RequestBranch = { properties?: Record<string, unknown> }
    type OperationBranch = {
      properties?: Record<string, {
        const?: unknown
        properties?: Record<string, unknown>
        anyOf?: RequestBranch[]
        oneOf?: RequestBranch[]
      }>
    }
    const operationSchema = draftInput.properties?.operation
    const operationBranches = operationSchema?.oneOf ?? operationSchema?.anyOf ?? []
    const requestFieldsByAction = [
      ['create', 'expectedActiveRevision'],
      ['import-sitemap', 'sitemapUrl'],
      ['apply-sitemap-selection', 'selections'],
      ['upsert-target', 'target'],
      ['rename-target', 'label'],
      ['merge-targets', 'mergedKeys'],
      ['exclude-target', 'targetKey'],
      ['rebind-target', 'discoveredUrl'],
      ['apply-assignments', 'queryIds'],
      ['remove-assignment', 'queryId'],
      ['clear-assignments', 'targetKey'],
      ['classify-assignments', 'assignments'],
      ['upsert-group', 'group'],
      ['upsert-market', 'market'],
      ['remove-group', 'groupKey'],
      ['upsert-competitor', 'competitor'],
      ['remove-competitor', 'competitorKey'],
      ['publish', 'expectedCompiledChecksum'],
    ] as const
    for (const [action, field] of requestFieldsByAction) {
      const branch = operationBranches.find(candidate => candidate.properties?.action?.const === action)
      const request = branch?.properties?.request
      const requestBranches = request?.oneOf ?? request?.anyOf ?? [request]
      expect(
        requestBranches.some(candidate => candidate?.properties && field in candidate.properties),
        `${action}.${field}`,
      ).toBe(true)
    }

    const draftTarget = {
      stableKey: 'target-a',
      label: 'Target A',
      status: 'included',
      aliases: ['Target A'],
      urlMatchers: ['https://acme.example.com/target-a'],
      source: 'manual',
    }
    const missingEtag = await client.callTool({
      name: 'canonry_measurement_draft_action',
      arguments: {
        project: 'acme',
        operation: {
          action: 'upsert-target',
          request: { target: draftTarget },
          idempotencyKey: 'request-missing-etag',
        },
      },
    })
    expect(missingEtag.isError).toBe(true)
    expect(jsonText(missingEtag)).toMatchObject({
      error: {
        code: 'MEASUREMENT_DRAFT_ETAG_REQUIRED',
        details: { httpStatus: 428 },
      },
    })

    const staleEtag = await client.callTool({
      name: 'canonry_measurement_draft_action',
      arguments: {
        project: 'acme',
        operation: {
          action: 'upsert-target',
          request: { target: draftTarget },
          etag: '"mpd_stale"',
          idempotencyKey: 'request-stale-etag',
        },
      },
    })
    expect(staleEtag.isError).toBe(true)
    expect(jsonText(staleEtag)).toMatchObject({
      error: {
        code: 'MEASUREMENT_DRAFT_ETAG_STALE',
        details: { httpStatus: 412 },
      },
    })
  }, SUBPROCESS_CASE_TIMEOUT_MS)

  it('round-trips the WordPress publishing API inputs and results through authenticated stdio', async () => {
    const requests: string[] = []
    const api = await startStubApi(undefined, request => {
      if (request.url?.startsWith('/api/v1/projects/acme/wordpress/')) requests.push(request.url)
    })
    servers.push(api)
    const { client } = await startMcpClient({
      apiOrigin: api.origin,
      configPrefix: 'canonry-mcp-wordpress-',
      database: '/tmp/canonry-mcp-wordpress.sqlite',
      clientName: 'canonry-mcp-wordpress-test',
    })
    clients.push(client)
    const toolkit = await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'wordpress' } })
    expect(toolkit.structuredContent).toMatchObject({ status: 'loaded', name: 'wordpress' })

    for (const example of wordpressCases) {
      const result = await client.callTool({
        name: `canonry_wordpress_${example.name}`,
        arguments: { project: 'acme', ...example.input },
      })
      expect(result.isError, example.name).not.toBe(true)
      expect(result.structuredContent, example.name).toEqual(example.output ?? { ok: true })
      expect(jsonText(result), example.name).toEqual(example.output ?? { ok: true })
    }
    const sent = requests.length
    const credentials = await client.callTool({
      name: 'canonry_wordpress_status',
      arguments: { project: 'acme', appPassword: 'fixture credential' },
    })
    expect(credentials.isError).toBe(true)
    expect(credentials.structuredContent).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    expect(requests).toHaveLength(sent)
  }, SUBPROCESS_CASE_TIMEOUT_MS)

  it('keeps stdio stored-only startup and a stored tool request on the marked read boundary', async () => {
    const requests: Array<{ method: string; path: string; query: string; storedOnly: string | undefined }> = []
    const api = await startStubApi(undefined, request => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      requests.push({ method: request.method ?? '', path: url.pathname, query: url.search, storedOnly: request.headers['x-canonry-stored-only'] as string | undefined })
    })
    servers.push(api)
    const { client } = await startMcpClient({
      apiOrigin: api.origin,
      configPrefix: 'canonry-mcp-stored-only-',
      database: '/tmp/canonry-mcp-stored-only.sqlite',
      clientName: 'canonry-mcp-stored-only-test',
      args: ['--stored-only'],
    })
    clients.push(client)
    const tools = await client.listTools()
    expect(tools.tools.some(tool => tool.name === 'canonry_projects_list')).toBe(true)
    expect(tools.tools.some(tool => tool.name === 'canonry_run_trigger')).toBe(false)
    const projects = await client.callTool({ name: 'canonry_projects_list', arguments: {} })
    expect(projects.isError).not.toBe(true)
    expect(requests.find(request => request.path === '/api/v1/projects')?.storedOnly).toBe('1')

    const seo = await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'seo' } })
    expect(seo.isError).not.toBe(true)
    const trends = await client.callTool({ name: 'canonry_seo_trends', arguments: { project: 'acme', profileId: 'us', days: 90 } })
    expect(trends.isError).not.toBe(true)
    expect(trends.structuredContent).toMatchObject({ profileId: 'us', days: 90, points: [] })
    const read = requests.find(request => request.path === '/api/v1/projects/acme/seo/trends')
    expect(read).toMatchObject({ method: 'GET', storedOnly: '1' })
    expect(Object.fromEntries(new URLSearchParams(read?.query))).toEqual({ profileId: 'us', days: '90' })

    await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'wordpress' } })
    await expect(client.callTool({ name: 'canonry_wordpress_status', arguments: { project: 'acme' } })).rejects.toThrow()
    await expect(client.callTool({ name: 'canonry_wordpress_disconnect', arguments: { project: 'acme' } })).rejects.toThrow()
    expect(requests.filter(request => request.path.includes('/wordpress/'))).toEqual([])
  }, SUBPROCESS_CASE_TIMEOUT_MS)
})

/**
 * Spawn the `canonry-mcp` stdio adapter and return a client that has completed
 * the MCP handshake.
 *
 * The wait is on the `initialize` response — `client.connect()` resolves on that
 * frame, so readiness is observed rather than guessed at with a sleep. The race
 * against `HANDSHAKE_TIMEOUT_MS` only bounds a child that never answers, and
 * reports the phase plus whatever the child wrote to stderr; without it, a
 * subprocess that dies during startup surfaces as a bare protocol error with the
 * reason discarded.
 */
async function startMcpClient(options: {
  apiOrigin: string
  configPrefix: string
  database: string
  clientName: string
  args?: readonly string[]
  era?: 'legacy' | 'modern'
  onToolsChanged?: () => void
}): Promise<{ client: Client; transport: StdioClientTransport; stderr: () => string }> {
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), options.configPrefix))
  fs.writeFileSync(path.join(configDir, 'config.yaml'), [
    `apiUrl: ${options.apiOrigin}`,
    `database: ${options.database}`,
    'apiKey: cnry_test',
    '',
  ].join('\n'))

  const stderrChunks: string[] = []
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [tsxCli, mcpCli, ...(options.args ?? [])],
    cwd: packageRoot,
    env: {
      ...stringEnv(),
      // NODE_OPTIONS, not a CLI flag: tsx re-execs node with an execArgv of its
      // own (--require preflight.cjs --import loader.mjs) and drops whatever
      // was passed on the original command line, so `node
      // --disable-warning=... tsx cli.ts` never reaches the process that emits
      // the warning. NODE_OPTIONS survives the re-exec. Verified both ways on
      // this repo's tsx; the CLI-flag form shipped green on Node 22 and failed
      // only on the Node 26 lane, which is the whole reason that lane exists.
      NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=DEP0205']
        .filter(Boolean)
        .join(' '),
      CANONRY_CONFIG_DIR: configDir,
      CANONRY_BASE_PATH: '',
    },
    stderr: 'pipe',
  })
  // Drain stderr on both paths: it is an assertion in the first case, the only
  // diagnostic in a failed handshake, and an unread pipe the child can block on.
  transport.stderr?.on('data', chunk => stderrChunks.push(String(chunk)))

  const client = new Client({ name: options.clientName, version: '0.0.0' }, {
    versionNegotiation: { mode: options.era === 'modern' ? { pin: '2026-07-28' } : 'legacy' },
    ...(options.onToolsChanged ? { listChanged: { tools: { autoRefresh: false, debounceMs: 0, onChanged: options.onToolsChanged } } } : {}),
  })
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      client.connect(transport),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          const stderr = stderrChunks.join('').trim()
          reject(new Error(
            `canonry-mcp did not complete protocol negotiation within ${HANDSHAKE_TIMEOUT_MS}ms`
            + `${stderr ? `; stderr: ${stderr}` : ' (no stderr output)'}`,
          ))
        }, HANDSHAKE_TIMEOUT_MS)
      }),
    ])
  } catch (error) {
    // The caller never received the client, so nothing else can reap the child.
    await client.close().catch(() => {})
    const stderr = stderrChunks.join('').trim()
    if (error instanceof Error && stderr && !error.message.includes(stderr)) {
      error.message = `${error.message}; canonry-mcp stderr: ${stderr}`
    }
    throw error
  } finally {
    clearTimeout(timer)
  }

  return { client, transport, stderr: () => stderrChunks.join('') }
}

async function startStubApi(onRunRequest?: (body: unknown) => void, onRequest?: (request: IncomingMessage) => void, profile = false): Promise<{ origin: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    onRequest?.(request)
    if (profile && request.method === 'GET' && request.url === '/api/v1/mcp/profile') {
      send(response, { userId: 'named-reader', displayName: 'Reader', instance: { issuer: 'https://named.example', resource: 'https://named.example/api/v1/mcp' }, scopes: ['read'] })
      return
    }
    handleRequest(request, response, onRunRequest)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Failed to start stub API')
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise(resolve => server.close(() => resolve())),
  }
}

interface WordpressCase {
  name: string
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  path: string
  input?: Record<string, unknown>
  output?: object
}

const wordpressPage = {
  id: 7, slug: 'about', title: 'About', status: 'draft', env: 'staging', content: '<p>About us</p>',
  seo: { title: 'A title', description: null, noindex: false, writable: true, writeTargets: [] },
  schemaBlocks: [],
}
const wordpressManual = {
  manualRequired: true, targetUrl: 'https://example.test/about', adminUrl: 'https://example.test/wp-admin/',
  content: '{}', nextSteps: ['Open the editor'],
}
const wordpressStatus = {
  connected: false, projectName: 'acme', defaultEnv: 'live', live: null, staging: null, adminUrl: null,
}
const wordpressDiffPage = { ...wordpressPage, contentHash: 'test-hash', contentSnippet: 'About us' }
const wordpressCases: readonly WordpressCase[] = [
  { name: 'status', method: 'GET', path: 'status', output: wordpressStatus },
  { name: 'pages', method: 'GET', path: 'pages', input: { env: 'staging' }, output: { env: 'staging', pages: [{ id: 7, slug: 'about', title: 'About', status: 'draft' }] } },
  { name: 'page', method: 'GET', path: 'page', input: { slug: 'about', env: 'staging' }, output: wordpressPage },
  {
    name: 'create_page', method: 'POST', path: 'pages',
    input: { title: 'About', slug: 'about', content: '<p>About us</p>', status: 'draft', featuredMedia: 11, env: 'staging' },
    output: { ...wordpressPage, featuredMedia: 11 },
  },
  {
    name: 'update_page', method: 'PUT', path: 'page',
    input: { currentSlug: 'about-us', slug: 'about', featuredMedia: 0, env: 'staging' },
    output: { ...wordpressPage, featuredMedia: 0 },
  },
  {
    name: 'upload_media', method: 'POST', path: 'media',
    input: { filename: 'banner.png', mimeType: 'image/png', dataBase64: 'aW1hZ2U=', altText: 'Banner', env: 'staging' },
    output: { id: 11, sourceUrl: 'https://example.test/wp-content/banner.png', mimeType: 'image/png', altText: 'Banner' },
  },
  {
    name: 'set_meta', method: 'POST', path: 'page/meta',
    input: { slug: 'about', title: 'A title', noindex: false, env: 'staging' },
    output: wordpressPage,
  },
  {
    name: 'bulk_set_meta', method: 'POST', path: 'pages/meta/bulk',
    input: { entries: [{ slug: 'about', description: 'About us', noindex: false }], env: 'staging' },
    output: { env: 'staging', strategy: 'plugin', results: [{ slug: 'about', status: 'applied' }] },
  },
  {
    name: 'schema_status', method: 'GET', path: 'schema/status', input: { env: 'staging' },
    output: { env: 'staging', pages: [{ slug: 'about', title: 'About', canonrySchemas: ['Organization'], thirdPartySchemas: [], hasCanonrySchema: true }] },
  },
  {
    name: 'schema', method: 'GET', path: 'schema', input: { slug: 'about', env: 'staging' },
    output: { env: 'staging', slug: 'about', blocks: [{ type: 'Organization', json: { '@type': 'Organization', name: 'Acme' } }] },
  },
  {
    name: 'schema_deploy', method: 'POST', path: 'schema/deploy',
    input: { profile: { business: { name: 'Acme', address: { city: 'Detroit' } }, pages: { about: ['Organization'] } }, env: 'staging' },
    output: { env: 'staging', results: [{ slug: 'about', status: 'failed', code: 'FORBIDDEN', error: 'WordPress removed the script' }] },
  },
  {
    name: 'set_schema', method: 'POST', path: 'schema/manual',
    input: { slug: 'about', type: 'Organization', json: '{}', env: 'staging' }, output: wordpressManual,
  },
  {
    name: 'llms_txt', method: 'GET', path: 'llms-txt', input: { env: 'staging' },
    output: { env: 'staging', url: 'https://example.test/llms.txt', content: '# Acme' },
  },
  {
    name: 'set_llms_txt', method: 'POST', path: 'llms-txt/manual', input: { env: 'staging', content: '# Acme' },
    output: { ...wordpressManual, targetUrl: 'https://example.test/llms.txt', content: '# Acme' },
  },
  { name: 'audit', method: 'GET', path: 'audit', input: { env: 'staging' }, output: { env: 'staging', pages: [], issues: [] } },
  {
    name: 'diff', method: 'GET', path: 'diff', input: { slug: 'about' },
    output: {
      slug: 'about', live: { ...wordpressDiffPage, env: 'live' }, staging: wordpressDiffPage, hasDifferences: false,
      differences: { title: false, slug: false, content: false, seoTitle: false, seoDescription: false, noindex: false, schema: false },
    },
  },
  {
    name: 'staging_status', method: 'GET', path: 'staging/status',
    output: { stagingConfigured: true, stagingUrl: 'https://staging.example.test', wpStagingActive: true, adminUrl: wordpressManual.adminUrl },
  },
  { name: 'staging_push', method: 'POST', path: 'staging/push', output: wordpressManual },
  { name: 'disconnect', method: 'DELETE', path: 'disconnect' },
]

function serveWordpressFixture(url: URL, request: IncomingMessage, response: ServerResponse): boolean {
  const prefix = '/api/v1/projects/acme/wordpress/'
  if (!url.pathname.startsWith(prefix)) return false
  const match = wordpressCases.find(example => request.method === example.method && url.pathname === prefix + example.path)
  if (!match) return false
  if (request.headers.authorization !== 'Bearer cnry_test') {
    send(response, { error: { code: 'AUTH_REQUIRED', message: 'Use the saved Canonry API key' } }, 401)
    return true
  }
  const respond = (input: unknown) => {
    if (!isDeepStrictEqual(input, match.input ?? {})) {
      send(response, { error: { code: 'VALIDATION_ERROR', message: 'Unexpected WordPress wire request' } }, 400)
    } else if (match.output === undefined) {
      response.writeHead(204).end()
    } else {
      send(response, match.output)
    }
  }
  if (request.method === 'GET') {
    respond(Object.fromEntries(url.searchParams))
  } else {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => respond(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}))
  }
  return true
}

function handleRequest(request: IncomingMessage, response: ServerResponse, onRunRequest?: (body: unknown) => void): void {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  if (serveWordpressFixture(url, request, response)) return
  if (request.method === 'GET' && url.pathname === '/api/v1/projects/acme/wordpress/posts'
    && url.searchParams.get('reference') === 'r-1' && url.searchParams.get('status') === 'draft'
    && url.searchParams.get('env') === 'staging') {
    send(response, { env: 'staging', posts: [], nextCursor: null })
    return
  }
  if (url.pathname === '/api/v1/settings/providers/openai') {
    if (request.method === 'GET') { send(response, providerSettingsFixture); return }
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (request.method === 'DELETE' && JSON.stringify(body) === JSON.stringify({ expectedImpactRevision: 'impact-v1' })) {
        send(response, { ...providerSettingsFixture, configured: false, apiKeyConfigured: false })
      } else if (request.method === 'PUT' && JSON.stringify(body) === JSON.stringify({ reset: { model: true, quota: ['maxRequestsPerDay'] }, expectedRevision: 'connection-v1' })) {
        send(response, { name: 'openai', configured: true })
      } else send(response, { error: { code: 'VALIDATION_ERROR', message: 'Unexpected lifecycle wire request' } }, 400)
    })
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/v1/projects/acme/seo/trends') {
    send(response, {
      kind: 'domain', profileId: 'us', profileRevision: 1, target: { kind: 'domain', value: 'acme.example.com', includeSubdomains: true },
      scope: { kind: 'project' }, days: 90, languageCode: 'en', locationCode: 2840,
      marketQueryCount: null, points: [], changes: { organicKeywords: null, inTop10: null, estimatedOrganicTraffic: null, page1: null },
    })
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/v1/settings/providers/reload') {
    request.resume()
    send(response, { reloaded: true, providers: [{ name: 'gemini', configured: true }] })
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/v1/projects/acme/runs') {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      onRunRequest?.(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      send(response, { id: 'run-muse-1', status: 'queued', kind: 'answer-visibility' }, 201)
    })
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/v1/projects') {
    send(response, [{ name: 'acme', canonicalDomain: 'acme.example.com', country: 'US', language: 'en' }])
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/v1/projects/acme/insights') {
    send(response, [])
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/v1/projects/acme/queries') {
    request.resume()
    send(response, [{ id: 'k1', query: 'alpha', createdAt: '2026-04-27T00:00:00Z', queryClass: 'non-brand' }])
    return
  }
  if (request.method === 'GET' && url.pathname === '/api/v1/projects/acme/traffic/sources') {
    send(response, { sources: [] })
    return
  }
  if (request.method === 'POST' && url.pathname === '/api/v1/projects/acme/traffic/sources/src-1/sync') {
    request.resume()
    send(response, {
      sourceId: 'src-1',
      runId: 'run-traffic-1',
      syncedAt: '2026-05-08T00:00:00Z',
      pulledEvents: 0,
      crawlerHits: 0,
      aiReferralHits: 0,
      unknownHits: 0,
      crawlerBucketRows: 0,
      aiReferralBucketRows: 0,
      sampleRows: 0,
      windowStart: '2026-05-07T23:30:00Z',
      windowEnd: '2026-05-08T00:00:00Z',
    })
    return
  }
  if (
    request.method === 'POST'
    && url.pathname === '/api/v1/projects/acme/measurement-plan/draft/actions/upsert-target'
  ) {
    request.resume()
    if (request.headers['if-match'] === undefined) {
      send(response, {
        error: {
          code: 'MEASUREMENT_DRAFT_ETAG_REQUIRED',
          message: 'Draft ETag is required.',
        },
      }, 428)
      return
    }
    send(response, {
      error: {
        code: 'MEASUREMENT_DRAFT_ETAG_STALE',
        message: 'Draft ETag is stale.',
      },
    }, 412)
    return
  }
  send(response, { error: { code: 'NOT_FOUND', message: `${request.method} ${url.pathname}` } }, 404)
}

function send(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(value))
}

function stringEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )
}

function jsonText(result: Awaited<ReturnType<Client['callTool']>>): unknown {
  const item = result.content[0]
  if (!item || item.type !== 'text') throw new Error('Expected text tool result')
  return JSON.parse(item.text)
}
