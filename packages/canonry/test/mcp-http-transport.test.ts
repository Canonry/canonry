import crypto from 'node:crypto'

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiClient } from '../src/client.js'
import * as clientModule from '../src/client.js'
import { dispatchRegisteredCommand } from '../src/cli-dispatch.js'
import { GOOGLE_CLI_COMMANDS } from '../src/cli-commands/google.js'
import { SCHEDULE_CLI_COMMANDS } from '../src/cli-commands/schedule.js'
import { canonryMcpTools, toolOperationAccess, type CanonryMcpTool } from '../src/mcp/tool-registry.js'
import { GscReportDimensions, GscReportScopes, OperationAccesses, WEBFLOW_LIVE_READ_SCOPE } from '@canonry/canonry-contracts'

import { request, INIT, MCP_ACCEPT, mintAccessToken, routeMcpClientToListener, buildServer, initRequest, toolsFor, plainReadTool, type Built } from './mcp-http-fixture.js'

/**
 * MCP over Streamable HTTP. The properties worth pinning are the ones the
 * stdio adapter got for free and this transport does not: that the endpoint is
 * authenticated at all, that a read-only key is not refused by the method-based
 * write gate, and that a session belongs to the credential that opened it.
 */

describe('MCP over Streamable HTTP', () => {
  let built: Built

  beforeEach(async () => {
    built = await buildServer()
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await built.cleanup()
  })

  it('connects Search Console and GA4 through specialist MCP, browser consent and property selection', async () => {
    const project = 'google-project'
    const siteUrl = 'sc-domain:google.example'
    const profile = {
      siteUrl: 'sc-creator-profile:tiktok.com/user/7539021032649156782',
      permissionLevel: 'siteOwner', platformProperty: { platform: 'tiktok', handle: '@harborline' },
    }
    const page = 'https://www.tiktok.com/@harborline/video/7539021032649156783'
    const propertyId = '321'
    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      if (url.origin === built.origin) return realFetch(input, init)
      if (url.origin === 'http://127.0.0.1:4100') {
        const target = built.origin + url.pathname + url.search
        return realFetch(input instanceof Request ? new Request(target, input) : target, init)
      }
      if (url.href === 'https://oauth2.googleapis.com/token') {
        return Promise.resolve(Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600 }))
      }
      if (url.href === 'https://www.googleapis.com/webmasters/v3/sites') {
        return Promise.resolve(Response.json({ siteEntry: [{ siteUrl, permissionLevel: 'siteOwner' }, profile] }))
      }
      if (url.href === `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(profile.siteUrl)}/searchAnalytics/query`) {
        const { dimensions, scope } = JSON.parse(String(init?.body)) as { dimensions: string[]; scope: string }
        if (dimensions.length === 0) {
          const total = scope === GscReportScopes.overall
            ? { clicks: 10_500, impressions: 250_000, ctr: 0.042 }
            : { clicks: 2_100, impressions: 100_000, ctr: 0.021 }
          return Promise.resolve(Response.json({ responseAggregationType: 'byProperty', rows: [total] }))
        }
        if (dimensions[0] === GscReportDimensions.date) {
          return Promise.resolve(Response.json({ responseAggregationType: 'byProperty', rows: [
            { keys: ['2026-11-15'], clicks: 1200, impressions: 60_000, ctr: 0.02 },
            { keys: ['2026-11-16'], clicks: 900, impressions: 40_000, ctr: 0.0225 },
          ] }))
        }
        return Promise.resolve(Response.json({
          responseAggregationType: 'byPage', rows: [{ keys: [page], clicks: 42, impressions: 1250, ctr: 0.0336 }],
        }))
      }
      if (url.origin === 'https://analyticsadmin.googleapis.com' && url.pathname === '/v1beta/accountSummaries') {
        return Promise.resolve(Response.json({ accountSummaries: [{ displayName: 'Test account', propertySummaries: [{ displayName: 'Test property', property: 'properties/321' }] }] }))
      }
      if (url.href === 'https://analyticsdata.googleapis.com/v1beta/properties/321:runReport') {
        return Promise.resolve(Response.json({ rows: [] }))
      }
      throw new Error(`Unexpected provider request: ${url.origin}${url.pathname}`)
    })
    const created = await request(built, { method: 'PUT', url: `/api/v1/projects/${project}`, headers: { authorization: `Bearer ${built.wildcardKey}` }, payload: { displayName: 'Google', canonicalDomain: 'google.example', country: 'US', language: 'en' } })
    expect(created.statusCode).toBeLessThan(300)
    for (const tier of ['gsc', 'ga'] as const) {
      const mcp = new Client({ name: 'connection-test', version: '1' })
      const endpoint = new URL(`${built.origin}/api/v1/mcp/x/${tier}`)
      await mcp.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { authorization: `Bearer ${built.wildcardKey}` } } }))
      try {
        const startTool = tier === 'gsc' ? 'canonry_gsc_connect' : 'canonry_ga_oauth_start'
        const invalid = tier === 'gsc'
          ? { name: startTool, arguments: { project, publicUrl: 'https://elsewhere.example' } }
          : { name: 'canonry_ga_connect', arguments: { project, propertyId, keyJson: '{}' } }
        expect((await mcp.callTool(invalid)).structuredContent).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
        const started = await mcp.callTool({ name: startTool, arguments: { project } })
        expect(started.structuredContent).toMatchObject({ redirectUri: 'https://instance.example.com/api/v1/google/callback', authUrl: expect.any(String) })
        const authUrl = new URL(String(started.structuredContent?.authUrl))
        expect(authUrl.origin).toBe('https://accounts.google.com')
        expect(authUrl.searchParams.get('scope')).toContain(tier === 'gsc' ? '/auth/webmasters' : '/auth/analytics.readonly')
        const callback = new URL(String(started.structuredContent?.redirectUri))
        callback.searchParams.set('state', authUrl.searchParams.get('state')!)
        callback.searchParams.set('code', 'fixture-code')
        expect((await request(built, { method: 'GET', url: callback.pathname + callback.search })).statusCode).toBe(200)
        if (tier === 'gsc') {
          const properties = await mcp.callTool({ name: 'canonry_gsc_properties', arguments: { project } })
          expect(properties.structuredContent).toEqual({ sites: [{ siteUrl, permissionLevel: 'siteOwner' }, profile] })
          const selected = await mcp.callTool({ name: 'canonry_gsc_set_property', arguments: { project, siteUrl } })
          expect(selected.structuredContent).toMatchObject({ connectionType: 'gsc', propertyId: siteUrl })
          const params = {
            startDate: '2026-11-01', endDate: '2026-11-30', siteUrl: profile.siteUrl,
            type: 'webMultimodal', dimension: 'page', limit: 10, offset: 20,
          }
          const report = await mcp.callTool({ name: 'canonry_gsc_report', arguments: { project, ...params, view: 'dashboard' } })
          expect(report.structuredContent).toEqual({
            ...params, scope: 'generativeAi', responseAggregationType: 'byPage', nextOffset: null,
            rows: [{ key: page, clicks: 42, impressions: 1250, ctr: 0.0336, position: null }],
            dashboard: {
              totals: { clicks: 2100, impressions: 100_000, ctr: 0.021, position: null },
              overall: { clicks: 10_500, impressions: 250_000, ctr: 0.042, position: null },
              daily: [
                { date: '2026-11-15', clicks: 1200, impressions: 60_000, ctr: 0.02, position: null },
                { date: '2026-11-16', clicks: 900, impressions: 40_000, ctr: 0.0225, position: null },
              ],
              clickShare: 0.2, impressionShare: 0.4,
            },
          })
          const cli = vi.spyOn(clientModule, 'createApiClient').mockReturnValue(new ApiClient(built.origin, built.wildcardKey, { skipProbe: true }))
          const log = vi.spyOn(console, 'log').mockImplementation(() => {})
          try {
            await dispatchRegisteredCommand([
              'google', 'report', project, '--site-url', params.siteUrl, '--start', params.startDate, '--end', params.endDate,
              '--dashboard', '--scope', 'generativeAi', '--type', 'webMultimodal', '--dimension', 'page', '--limit', '10', '--offset', '20',
            ], 'json', GOOGLE_CLI_COMMANDS)
            expect(log.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([report.structuredContent])
          } finally {
            log.mockRestore()
            cli.mockRestore()
          }
          const status = await mcp.callTool({ name: 'canonry_google_connections_list', arguments: { project } })
          expect(status.structuredContent).toMatchObject({ items: [expect.objectContaining({ propertyId: siteUrl })] })
        } else {
          const properties = await mcp.callTool({ name: 'canonry_ga_properties', arguments: { project } })
          expect(properties.structuredContent).toEqual({ properties: [{ propertyId, displayName: 'Test property', accountName: 'Test account' }] })
          const selected = await mcp.callTool({ name: 'canonry_ga_connect', arguments: { project, propertyId } })
          expect(selected.structuredContent).toEqual({ connected: true, authMethod: 'oauth', propertyId })
          const status = await mcp.callTool({ name: 'canonry_ga_status', arguments: { project } })
          expect(status.structuredContent).toMatchObject({ connected: true, authMethod: 'oauth', propertyId })
        }
      } finally {
        await mcp.close()
      }
    }
    // Both projects use the same domain-wide Google login. The sibling's own
    // wildcard key must not replace either saved property or enumerate the login.
    const root = new ApiClient(built.origin, built.wildcardKey, { skipProbe: true })
    const ownerKey = await root.createApiKey({ name: 'scoped-owner', projectId: created.json<{ id: string }>().id, scopes: ['*'] })
    const owner = new ApiClient(built.origin, ownerKey.key, { skipProbe: true })
    const writerKey = await root.createApiKey({ name: 'instance-writer', scopes: ['write'] })
    const writer = new ApiClient(built.origin, writerKey.key, { skipProbe: true })
    await expect(owner.googleConnect(project, { type: 'ga4', propertyId: '999' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(writer.googleConnect(project, { type: 'gsc', propertyId: 'sc-domain:other.example' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const pending = await writer.googleConnect(project, { type: 'ga4' })
    const sibling = await root.putProject('google-sibling', { displayName: 'Sibling', canonicalDomain: 'google.example', country: 'US', language: 'en' })
    const pendingState = new URL(pending.authUrl).searchParams.get('state')!
    const callback = new URL(pending.redirectUri)
    callback.search = new URLSearchParams({ state: pendingState, code: 'fixture-code' }).toString()
    expect((await request(built, { method: 'GET', url: callback.pathname + callback.search })).statusCode).toBe(403)
    await expect(writer.googleConnect(project, { type: 'ga4' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(owner.googleDisconnect(project, 'gsc')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(writer.gaDisconnect(project)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const siblingKey = await root.createApiKey({ name: 'sibling-admin', scopes: ['*'], projectId: sibling.id })
    const scoped = new ApiClient(built.origin, siblingKey.key, { skipProbe: true })
    await expect(scoped.googleSetProperty(sibling.name, 'gsc', 'sc-domain:sibling.example')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(scoped.gaConnect(sibling.name, { propertyId: '123' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(scoped.googleConnect(sibling.name, { type: 'gsc' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR', message: expect.stringContaining('owned by a different project'),
    })
    const reader = new ApiClient(built.origin, built.readOnlyKey, { skipProbe: true })
    await expect(reader.googleProperties(project)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(reader.gaProperties(project)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await root.googleConnections(project)).toEqual(expect.arrayContaining([
      expect.objectContaining({ connectionType: 'gsc', propertyId: siteUrl }),
      expect.objectContaining({ connectionType: 'ga4', propertyId }),
    ]))
  })

  it('previews schedule timing over authenticated MCP and CLI without enabling recurrence', async () => {
    routeMcpClientToListener(built)
    const created = await request(built, { method: 'PUT', url: '/api/v1/projects/preview-project', headers: { authorization: `Bearer ${built.wildcardKey}` }, payload: { displayName: 'Preview', canonicalDomain: 'preview.example', country: 'US', language: 'en' } })
    expect(created.statusCode).toBeLessThan(300)
    const before = await request(built, { method: 'GET', url: '/api/v1/projects/preview-project/schedules', headers: { authorization: `Bearer ${built.readOnlyKey}` } })
    expect(before.statusCode).toBe(200)
    const timing = { preset: 'daily@9', timezone: 'America/New_York' }
    const api = await request(built, { method: 'POST', url: '/api/v1/projects/preview-project/schedule/preview', headers: { authorization: `Bearer ${built.readOnlyKey}` }, payload: timing })
    expect(api.statusCode).toBe(200)
    const endpoint = '/api/v1/mcp/x/setup'
    const initialized = await request(built, { method: 'POST', url: endpoint, headers: { authorization: `Bearer ${built.readOnlyKey}`, accept: MCP_ACCEPT, 'content-type': 'application/json' }, payload: INIT })
    const mcp = await request(built, { method: 'POST', url: endpoint, headers: { authorization: `Bearer ${built.readOnlyKey}`, accept: MCP_ACCEPT, 'mcp-session-id': initialized.headers['mcp-session-id']! }, payload: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'canonry_schedule_preview', arguments: { project: 'preview-project', timing } } } })
    expect(mcp.statusCode).toBe(200)
    const frame = mcp.body.split('\n').find(line => line.startsWith('data:'))
    const result = JSON.parse((frame ?? mcp.body).replace(/^data:\s*/, '')) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(result.result.isError, JSON.stringify(result.result)).not.toBe(true)
    expect(JSON.parse(result.result.content[0]!.text)).toEqual(api.json())
    const client = new ApiClient(built.origin, built.readOnlyKey, { skipProbe: true })
    vi.spyOn(clientModule, 'createApiClient').mockReturnValue(client)
    const output: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation(value => { output.push(String(value)) })
    await dispatchRegisteredCommand(['schedule', 'preview', 'preview-project', '--preset', timing.preset, '--timezone', timing.timezone], 'json', SCHEDULE_CLI_COMMANDS)
    log.mockRestore()
    expect(output.map(line => JSON.parse(line))).toEqual([api.json()])
    const stored = await request(built, { method: 'GET', url: '/api/v1/projects/preview-project/schedules', headers: { authorization: `Bearer ${built.readOnlyKey}` } })
    expect(stored.statusCode).toBe(200)
    expect(stored.json()).toEqual(before.json())
  })

  it('edits a paused integration schedule through the CLI and reads it back through MCP', async () => {
    routeMcpClientToListener(built)
    const project = 'scheduled-project'
    const headers = { authorization: `Bearer ${built.wildcardKey}` }
    const created = await request(built, { method: 'PUT', url: `/api/v1/projects/${project}`, headers,
      payload: { displayName: 'Scheduled', canonicalDomain: 'scheduled.example', country: 'US', language: 'en' } })
    expect(created.statusCode).toBe(201)
    const mcp = new Client({ name: 'schedule-test', version: '1' })
    await mcp.connect(new StreamableHTTPClientTransport(new URL(built.origin + '/api/v1/mcp/x/setup'), { requestInit: { headers } }))
    try {
      const schedule = { kind: 'ga-sync', enabled: false, preset: 'daily@7', timezone: 'America/Chicago', expectedUpdatedAt: null }
      const result = await mcp.callTool({ name: 'canonry_schedule_set', arguments: { project, schedule } })
      expect(result.structuredContent).toMatchObject({ kind: 'ga-sync', enabled: false, timezone: 'America/Chicago' })
      const stdio = new ApiClient(built.origin, built.wildcardKey, { skipProbe: true, clientName: 'canonry-mcp', surface: 'mcp-stdio' })
      expect(await stdio.listSchedules(project)).toContainEqual(result.structuredContent)

      const client = new ApiClient(built.origin, built.wildcardKey, { skipProbe: true })
      vi.spyOn(clientModule, 'createApiClient').mockReturnValue(client)
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
      await dispatchRegisteredCommand(['schedule', 'set', project, '--kind', 'ga-sync', '--preset', 'weekly@wed@11'], 'json', SCHEDULE_CLI_COMMANDS)
      const saved = await mcp.callTool({ name: 'canonry_schedule_get', arguments: { project, kind: 'ga-sync' } })
      expect(saved.structuredContent).toMatchObject({ kind: 'ga-sync', enabled: false, preset: 'weekly@wed@11', timezone: 'America/Chicago', nextRunAt: null })
      expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toEqual(saved.structuredContent)

      const edited = await mcp.callTool({ name: 'canonry_schedule_set', arguments: { project, schedule: { kind: 'ga-sync', preset: 'daily@8' } } })
      expect(edited.structuredContent).toMatchObject({ kind: 'ga-sync', enabled: false, preset: 'daily@8', nextRunAt: null })
      const resumed = await stdio.putSchedule(project, { kind: 'ga-sync', preset: 'daily@8', enabled: true })
      expect(resumed).toMatchObject({ kind: 'ga-sync', enabled: true, nextRunAt: expect.any(String) })
    } finally { await mcp.close() }
  })

  it('keeps pauses and rejects stale MCP edits when a 7.172.0 server defaults omitted enabled to true', async () => {
    const project = 'legacy-refresh'
    const operator = new ApiClient(built.origin, built.wildcardKey, { skipProbe: true })
    await operator.putProject(project, { displayName: 'Legacy', canonicalDomain: 'legacy.example', country: 'US', language: 'en' })
    const tool = canonryMcpTools.find(candidate => candidate.name === 'canonry_schedule_set')!
    let pauseBeforeSave = false
    const adapter = new ApiClient(built.origin, built.wildcardKey, {
      skipProbe: true, clientName: 'canonry-mcp', surface: 'mcp-stdio',
      fetch: async (input, init) => {
        const req = new Request(input, init)
        if (req.method !== 'PUT') return fetch(req)
        const body = await req.clone().json() as { kind: string }
        if (pauseBeforeSave) await operator.putSchedule(project, { kind: body.kind, preset: 'daily', enabled: false })
        // Recreate only the old request default. The real server applies authorization and revision checks.
        return fetch(req, { body: JSON.stringify({ enabled: true, ...body }) })
      },
    })
    const edit = (kind: string, expectedUpdatedAt?: string) =>
      tool.handler(adapter, tool.inputSchema.parse({ project, schedule: { kind, preset: 'weekly', expectedUpdatedAt } }))
    const conflict = { code: 'SCHEDULE_VERSION_CONFLICT', details: { httpStatus: 409 } }
    for (const kind of ['gbp-sync', 'ads-sync', 'data-refresh']) {
      const paused = await operator.putSchedule(project, { kind, preset: 'daily', enabled: false })
      await expect(edit(kind)).resolves.toMatchObject({ kind, preset: 'weekly', enabled: false, nextRunAt: null })
      await expect(edit(kind, paused.updatedAt)).rejects.toMatchObject(conflict)
    }

    const resumed = await adapter.putSchedule(project, { kind: 'ads-sync', preset: 'daily', enabled: true })
    expect(resumed).toMatchObject({ enabled: true, nextRunAt: expect.any(String) })
    await operator.deleteSchedule(project, 'gbp-sync')
    pauseBeforeSave = true
    for (const kind of ['ads-sync', 'gbp-sync']) {
      await expect(edit(kind)).rejects.toMatchObject(conflict)
      expect(await operator.getSchedule(project, kind)).toMatchObject({ preset: 'daily', enabled: false })
    }
  })

  it('automatically narrows a logs.read-only credential to read tools', async () => {
    const created = await request(built, {
      method: 'POST', url: '/api/v1/keys', headers: { authorization: `Bearer ${built.wildcardKey}` },
      payload: { name: 'log observer', scopes: ['logs.read'] },
    })
    expect(created.statusCode).toBe(200)
    const key = created.json().key as string
    const tools = await toolsFor(built, '/api/v1/mcp', key)
    expect(tools).toEqual([...canonryMcpTools.filter(tool => plainReadTool(tool) && !tool.requiresOperator && !tool.requiresConnectionProfile).map(tool => tool.name), 'canonry_help'])
    expect(tools).not.toContain('canonry_logs_list')
  })

  it('forwards a Webflow live-read grant to the tool call on the hosted endpoint', async () => {
    routeMcpClientToListener(built)
    const project = 'catalog-webflow'
    const rootHeaders = { authorization: `Bearer ${built.wildcardKey}` }
    const created = await request(built, {
      method: 'PUT', url: '/api/v1/projects/' + project, headers: rootHeaders,
      payload: { displayName: 'Webflow', canonicalDomain: 'webflow.example', country: 'US', language: 'en' },
    })
    expect(created.statusCode).toBe(201)
    const issued = await request(built, {
      method: 'POST', url: '/api/v1/keys', headers: rootHeaders,
      payload: { name: 'Webflow live reader', scopes: [WEBFLOW_LIVE_READ_SCOPE] },
    })
    expect(issued.statusCode).toBe(200)
    const { key } = issued.json<{ key: string }>()
    const endpoint = new URL(built.origin + '/api/v1/mcp')
    const client = new Client({ name: 'webflow-scope-test', version: '1' })
    try {
      await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: {
        headers: { authorization: 'Bearer ' + key },
      } }))
      const names = (await client.listTools()).tools.map(tool => tool.name)
      expect(names).toContain('canonry_webflow_status')
      expect(names).toContain('canonry_webflow_seo_context')
      expect(names).not.toContain('canonry_webflow_page_meta_preview')
      const result = await client.callTool({ name: 'canonry_webflow_status', arguments: { project } })
      expect(result.structuredContent).toEqual({ status: 'not_connected', connected: false, projectName: project })
    } finally {
      await client.close()
    }
  })

  it('exposes internal reads only for host-approved bearers, never customer-admin OAuth', async () => {
    const names = ['canonry_logs_list', 'canonry_telemetry_get']
    const operatorTools = await toolsFor(built, '/api/v1/mcp/readonly', built.operatorKey)
    expect(operatorTools).toEqual(expect.arrayContaining(names))
    expect(operatorTools).not.toContain('canonry_telemetry_update')
    const token = await mintAccessToken(built, { role: 'admin', scope: 'read research.run' })
    const customerTools = await toolsFor(built, '/api/v1/mcp', token)
    for (const name of [...names, 'canonry_telemetry_update']) expect(customerTools).not.toContain(name)
  })

  it('refuses a session id belonging to a different credential', async () => {
    // A session is pinned to the key that opened it. Without this, a leaked
    // session id would let any authenticated caller ride another caller's
    // server — and inherit its tool scope, which is the escalation that
    // matters: a read-only caller reusing a wildcard session.
    const first = await initRequest(built, built.wildcardKey)
    const sessionId = first.headers['mcp-session-id'] as string
    expect(typeof sessionId).toBe('string')

    const stolen = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp',
      headers: {
        authorization: `Bearer ${built.readOnlyKey}`,
        accept: MCP_ACCEPT,
        'content-type': 'application/json',
        'mcp-session-id': sessionId,
      },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    })
    expect(stolen.statusCode).toBe(404)
  })

  function expectCatalog(tools: string[], readOnlyKey: boolean, storedOnly: boolean) {
    const readOnly = readOnlyKey || storedOnly
    const expected = canonryMcpTools.filter(tool => !tool.requiresOperator && !tool.requiresConnectionProfile && (storedOnly
      ? toolOperationAccess(tool) === OperationAccesses.stored && (!readOnlyKey || plainReadTool(tool))
      : !readOnly || plainReadTool(tool))).map(tool => tool.name)
    expect(tools).toEqual([...expected, 'canonry_help'])
    expect(tools).toEqual(expect.arrayContaining([
      'canonry_project_overview', 'canonry_visibility_report',
      'canonry_measurement_overview', 'canonry_measurement_property_evidence',
      'canonry_measurement_portfolio_summary', 'canonry_measurement_property_questions',
      'canonry_measurement_question_result', 'canonry_measurement_property_competitors',
      'canonry_measurement_changes', 'canonry_measurement_data_quality',
      'canonry_gsc_performance', 'canonry_ga_status', 'canonry_gbp_locations',
      'canonry_ads_status', 'canonry_traffic_sources_list',
      'canonry_research_runs_list', 'canonry_measurement_setup',
      'canonry_google_ads_status', 'canonry_gtm_status', 'canonry_conversion_tracking_contracts',
    ]))
    expect(tools.includes('canonry_memory_list')).toBe(!readOnlyKey)
    expect(tools.includes('canonry_research_batch_start')).toBe(!readOnly)
    expect(tools).not.toContain('canonry_load_toolkit')
  }

  it('preserves read key limits on both ordinary and stored-only catalogs', async () => {
    expectCatalog(await toolsFor(built, '/api/v1/mcp', built.readOnlyKey), true, false)
    expectCatalog(await toolsFor(built, '/api/v1/mcp/readonly', built.readOnlyKey), true, true)
  })

  it('confines an admin read grant to MCP, including when attempting to mint a REST key', async () => {
    const token = await mintAccessToken(built, { role: 'admin', scope: 'read' })
    for (const route of [
      { method: 'GET', url: '/api/v1/projects' },
      { method: 'POST', url: '/api/v1/keys', payload: { name: 'escalation-attempt' } },
    ]) {
      const denied = await request(built, { ...route, headers: { authorization: `Bearer ${token}` } })
      expect(denied.statusCode, route.url).toBe(401)
      expect(denied.json(), route.url).toMatchObject({ error: { code: 'AUTH_INVALID' } })
      const allowed = await request(built, { ...route, headers: { authorization: `Bearer ${built.wildcardKey}` } })
      expect(allowed.statusCode, route.url).toBe(200)
    }
    const tools = await toolsFor(built, '/api/v1/mcp', token)
    const expected = canonryMcpTools.filter(tool => plainReadTool(tool) && !tool.requiresOperator).map(tool => tool.name)
    expect(tools).toEqual([...expected, 'canonry_help'])
    expect(tools).not.toContain('canonry_measurement_plan_compile_preview')
    expect(tools).not.toContain('canonry_measurement_plan_diff_preview')
  })

  it('narrows even a wildcard key to stored-only tools, one guide resource and no prompts', async () => {
    const full = await toolsFor(built, '/api/v1/mcp', built.wildcardKey)
    expectCatalog(full, false, false)
    const url = '/api/v1/mcp/readonly'
    const initialized = await request(built, { method: 'POST', url,
      headers: { authorization: `Bearer ${built.wildcardKey}`, accept: MCP_ACCEPT }, payload: INIT })
    const headers = { authorization: `Bearer ${built.wildcardKey}`, accept: MCP_ACCEPT,
      'mcp-session-id': initialized.headers['mcp-session-id']! }
    const rpc = async (method: string, params?: Record<string, unknown>) => {
      const response = await request(built, { method: 'POST', url, headers,
        payload: { jsonrpc: '2.0', id: 2, method, ...(params ? { params } : {}) } })
      expect(response.statusCode).toBe(200)
      const frame = response.body.split('\n').find(line => line.startsWith('data:'))
      return JSON.parse((frame ?? response.body).replace(/^data:\s*/, '')) as {
        result?: { isError?: boolean; content?: { type: string; text: string }[]; tools?: { name: string; annotations: Record<string, boolean> }[]; resources?: { uri: string }[]; resourceTemplates?: unknown[]; contents?: { uri: string; mimeType: string; text: string }[] }
        error?: { code: number }
      }
    }
    const tools = (await rpc('tools/list')).result!.tools!
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: true, idempotentHint: true, destructiveHint: false })
      expect(typeof tool.annotations.openWorldHint, tool.name).toBe('boolean')
    }
    const names = tools.map(tool => tool.name)
    expectCatalog(names, false, true)
    expect(names.length).toBeLessThan(full.length)
    for (const name of names) expect(full).toContain(name)
    for (const name of ['canonry_doctor', 'canonry_gbp_accounts', 'canonry_gsc_sitemaps', 'canonry_gsc_properties', 'canonry_gsc_connect', 'canonry_gsc_set_property', 'canonry_ga_oauth_start', 'canonry_ga_connect', 'canonry_research_run_start', 'canonry_providers_reload', 'canonry_provider_settings_update', 'canonry_provider_disconnect', 'canonry_provider_test', 'canonry_load_toolkit']) {
      expect(names).not.toContain(name)
      expect((await rpc('tools/call', { name, arguments: {} })).error).toMatchObject({ code: -32602 })
    }
    expect((await rpc('resources/list')).result!.resources).toEqual([
      expect.objectContaining({ uri: 'canonry://agent-operations/v1' }),
    ])
    expect((await rpc('resources/templates/list')).result!.resourceTemplates).toEqual([])
    const guide = (await rpc('resources/read', { uri: 'canonry://agent-operations/v1' })).result!.contents!
    expect(guide).toEqual([expect.objectContaining({ uri: 'canonry://agent-operations/v1', mimeType: 'text/markdown' })])
    expect(guide[0]!.text).toContain('canonry_help')
    expect((await rpc('prompts/list')).error?.code).toBe(-32601)
  })

  it.each([
    ['live read', (client: ApiClient) => client.runDoctor()],
    ['write', (client: ApiClient) => client.putProject('accidental-write', { canonicalDomain: 'synthetic.example', displayName: 'Synthetic', country: 'US', language: 'en' })],
  ] as const)('refuses a %s from a misclassified stored tool before opening the inner HTTP request', async (_kind, dispatch) => {
    // Fault-inject a handler mistake while preserving its advertised read contract.
    // The actual ApiClient and hosted transport must independently refuse it.
    const tool = canonryMcpTools.find(candidate => candidate.name === 'canonry_projects_list')! as CanonryMcpTool
    vi.spyOn(tool, 'handler').mockImplementation(client => dispatch(client))
    const realFetch = globalThis.fetch
    const attemptedInnerRequests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const target = input instanceof Request ? input.url : String(input)
      if (target.startsWith('http://127.0.0.1:4100/')) {
        attemptedInnerRequests.push(target)
        return Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))
      }
      return realFetch(input, init)
    })
    const url = '/api/v1/mcp/readonly'
    const initialized = await request(built, { method: 'POST', url,
      headers: { authorization: `Bearer ${built.wildcardKey}`, accept: MCP_ACCEPT }, payload: INIT })
    const response = await request(built, { method: 'POST', url,
      headers: { authorization: `Bearer ${built.wildcardKey}`, accept: MCP_ACCEPT, 'mcp-session-id': initialized.headers['mcp-session-id']! },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool.name, arguments: {} } } })
    expect(response.statusCode).toBe(200)
    const frame = response.body.split('\n').find(line => line.startsWith('data:'))
    const result = JSON.parse((frame ?? response.body).replace(/^data:\s*/, '')) as { result: { isError: boolean; structuredContent: { error: { code: string } } } }
    expect(result.result).toMatchObject({ isError: true, structuredContent: { error: { code: 'STORED_ONLY_REFUSED' } } })
    expect(attemptedInnerRequests).toEqual([])
  })

  it('a toolkit endpoint adds that toolkit on top of core', async () => {
    const core = canonryMcpTools.filter(tool => tool.tier === 'core' && !tool.requiresConnectionProfile).map(tool => tool.name)
    const withToolkit = await toolsFor(built, '/api/v1/mcp/x/gsc', built.wildcardKey)
    expect(withToolkit.length).toBeGreaterThan(core.length)
    // core rides along, or the toolkit's tools have no project to aim at
    for (const name of core) expect(withToolkit).toContain(name)
    expect(withToolkit).toContain('canonry_gsc_performance')
    expect(withToolkit).not.toContain('canonry_measurement_portfolio_summary')
  })

  it('refuses a session opened on a different segment', async () => {
    // A session id is bound to the endpoint that minted it. Without this, a
    // session opened on a wide segment could be replayed against a narrow URL
    // — or worse, a /readonly session id reused to reach a writable surface.
    const init = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp/x/gsc',
      headers: { authorization: `Bearer ${built.wildcardKey}`, accept: MCP_ACCEPT, 'content-type': 'application/json' },
      payload: INIT,
    })
    const sessionId = init.headers['mcp-session-id'] as string
    expect(typeof sessionId).toBe('string')

    const replayed = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp/readonly',
      headers: {
        authorization: `Bearer ${built.wildcardKey}`,
        accept: MCP_ACCEPT,
        'content-type': 'application/json',
        'mcp-session-id': sessionId,
      },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    })
    expect(replayed.statusCode).toBe(404)
  })

  it('404s an unknown session id rather than silently opening a new one', async () => {
    // A client whose session was reaped must be told to re-initialize.
    const res = await request(built, {
      method: 'POST',
      url: '/api/v1/mcp',
      headers: {
        authorization: `Bearer ${built.readOnlyKey}`,
        accept: MCP_ACCEPT,
        'content-type': 'application/json',
        'mcp-session-id': crypto.randomUUID(),
      },
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    })
    expect(res.statusCode).toBe(404)
  })
})
