import { describe, it, expect } from 'vitest'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { CanonryMcpToolNames, canonryMcpTools } from '../src/mcp/tool-registry.js'
import {
  AERO_EXCLUDED_MCP_TOOLS,
  AERO_MANAGED_SWEEP_MCP_TOOLS,
  MANAGED_SWEEP_CANCEL_REFUSAL,
  SEO_SCHEDULE_REFUSAL,
  buildMcpAgentTools,
  mcpToAgentTool,
} from '../src/agent/mcp-to-agent-tool.js'
import {
  AERO_ADS_OPERATOR_CONTEXT_TOOL_NAME,
  AERO_ADS_OPERATOR_MCP_TOOL_NAMES,
  AeroToolProfiles,
  AeroToolScopes,
  buildAdsOperatorTools,
  buildAllTools,
  buildAeroStateTools,
  buildReadTools,
  type ToolContext,
} from '../src/agent/tools.js'
import type { ApiClient } from '../src/client.js'
import { jsonToolResult } from '../src/mcp/results.js'

interface CallLog {
  method: string
  args: unknown[]
}

function recordingClient(calls: CallLog[]): ApiClient {
  return new Proxy({}, {
    get(_target, property) {
      return (...args: unknown[]) => {
        const method = String(property)
        calls.push({ method, args })
        if (method === 'getProject') return { name: args[0], canonicalDomain: 'demo.example.com' }
        if (method === 'getProjectOverview') {
          return {
            project: { name: args[0], canonicalDomain: 'demo.example.com' },
            latestRun: null,
            health: null,
            scores: {},
            queryCounts: {},
            providers: [],
            citationMovement: {},
            mentionMovement: {},
            movementComparison: {},
            topInsights: [],
            attentionItems: [],
            competitors: [],
            contextLabel: 'All locations',
            dateRangeLabel: 'All time',
          }
        }
        if (method === 'getAdsStatus') return { connected: true, adAccountId: 'acct_1', lastSyncedAt: '2026-06-28T00:00:00Z' }
        if (method === 'getAdsSummary') {
          return {
            connected: true,
            displayName: 'Demo ads',
            currencyCode: 'USD',
            lastSyncedAt: '2026-06-28T00:00:00Z',
            campaignCount: 1,
            adGroupCount: 1,
            adCount: 1,
            window: { from: '2026-06-01', to: '2026-06-28' },
            totals: { impressions: 100, clicks: 10, spendMicros: 1_000_000, conversions: 1, ctr: 0.1, cpcMicros: 100_000 },
          }
        }
        if (method === 'getAdsCampaigns') {
          return {
            campaigns: [{
              id: 'camp_1',
              name: 'High intent',
              status: 'active',
              biddingType: 'cpc',
              dailySpendLimitMicros: 5_000_000,
              lifetimeSpendLimitMicros: null,
              adGroups: [{
                id: 'ag_1',
                campaignId: 'camp_1',
                name: 'Branded alternatives',
                status: 'active',
                billingEventType: 'click',
                maxBidMicros: 250_000,
                contextHints: ['best demo software\ncanonry alternative'],
                ads: [{
                  id: 'ad_1',
                  adGroupId: 'ag_1',
                  name: 'Primary',
                  status: 'active',
                  reviewStatus: 'approved',
                  creative: { title: 'Demo', body: 'Try demo', targetUrl: 'https://demo.example.com' },
                }],
              }],
            }],
          }
        }
        if (method === 'getAdsInsights') {
          const options = args[1] as Parameters<ApiClient['getAdsInsights']>[1]
          return {
            currencyCode: 'USD',
            rows: [{
              level: options?.level ?? 'campaign',
              entityId: 'camp_1',
              date: '2026-06-28',
              impressions: 100,
              clicks: 10,
              spendMicros: 1_000_000,
              conversions: 1,
              ctr: 0.1,
              cpcMicros: 100_000,
            }],
          }
        }
        if (method === 'runDoctor') return { status: 'ok', checks: [] }
        if (method === 'listProjects') return []
        if (method === 'listAgentMemory') return { entries: [] }
        if (method === 'setAgentMemory') return { status: 'ok', entry: { id: 'm1', key: 'pref', value: 'note', source: 'aero', createdAt: '', updatedAt: '' } }
        return { ok: true }
      }
    },
  }) as unknown as ApiClient
}

function ctxFor(client: ApiClient): ToolContext {
  return { client, projectName: 'demo' }
}

function jsonSchemaProperties(tool: AgentTool): Record<string, unknown> | undefined {
  const params = tool.parameters as { properties?: Record<string, unknown> }
  return params?.properties
}

describe('buildAllTools', () => {
  it('exposes every MCP read + write tool minus the Aero exclusion set', () => {
    const calls: CallLog[] = []
    const tools = buildAllTools(ctxFor(recordingClient(calls)))
    const expectedCount = canonryMcpTools.filter((t) => !AERO_EXCLUDED_MCP_TOOLS.has(t.name) && !t.requiresConnectionProfile).length

    expect(tools).toHaveLength(expectedCount)
    expect(tools.map((t) => t.name)).not.toContain(CanonryMcpToolNames.canonry_projects_overview)
    expect(tools.map((t) => t.name)).not.toContain(CanonryMcpToolNames.canonry_agent_clear)
    expect(tools.map((t) => t.name)).not.toContain(CanonryMcpToolNames.canonry_results_clear)
    // A provider connection test spends on the operator's provider account.
    expect(tools.map((t) => t.name)).not.toContain(CanonryMcpToolNames.canonry_provider_test)
    // Only the operator starts the authorization of an account.
    expect(tools.map((t) => t.name)).not.toContain(CanonryMcpToolNames.canonry_bing_sign_in)
    // Account-wide live reports cannot run under Aero's project context.
    expect(tools.map((t) => t.name)).not.toContain(CanonryMcpToolNames.canonry_gsc_report)
    expect(tools.map((t) => t.name)).toContain(CanonryMcpToolNames.canonry_gsc_performance)
    expect(tools.map((t) => t.name)).not.toContain(CanonryMcpToolNames.canonry_mcp_profile)
    // Spot-check that every other tool from the registry is exposed.
    expect(tools.map((t) => t.name)).toContain(CanonryMcpToolNames.canonry_project_overview)
    expect(tools.map((t) => t.name)).toContain(CanonryMcpToolNames.canonry_agent_readiness_overview)
    expect(tools.map((t) => t.name)).toContain(CanonryMcpToolNames.canonry_agent_readiness_page_audit)
    expect(tools.map((t) => t.name)).toContain(CanonryMcpToolNames.canonry_agent_readiness_subgraph)
    expect(tools.map((t) => t.name)).toContain(CanonryMcpToolNames.canonry_agent_readiness_path)
    expect(tools.map((t) => t.name)).toContain(CanonryMcpToolNames.canonry_agent_readiness_changes)
    expect(tools.map((t) => t.name)).toContain(CanonryMcpToolNames.canonry_agent_readiness_run)
    expect(tools.map((t) => t.name)).toContain(CanonryMcpToolNames.canonry_run_trigger)
    expect(tools.map((t) => t.name)).toContain(CanonryMcpToolNames.canonry_memory_list)
    expect(tools.map((t) => t.name)).toContain(CanonryMcpToolNames.canonry_memory_set)
  })
})

describe('buildReadTools', () => {
  it('returns every MCP read tool minus the exclusion set', () => {
    const calls: CallLog[] = []
    const tools = buildReadTools(ctxFor(recordingClient(calls)))
    const expectedReads = canonryMcpTools.filter(
      (t) => t.access === 'read' && !AERO_EXCLUDED_MCP_TOOLS.has(t.name) && !t.requiresConnectionProfile,
    )

    expect(tools).toHaveLength(expectedReads.length)
    expect(tools.every((t) => expectedReads.some((r) => r.name === t.name))).toBe(true)
    expect(tools.map((t) => t.name)).not.toContain(CanonryMcpToolNames.canonry_mcp_profile)
    // Read scope must not include any write-only tool.
    expect(tools.map((t) => t.name)).not.toContain(CanonryMcpToolNames.canonry_run_trigger)
    expect(tools.map((t) => t.name)).not.toContain(CanonryMcpToolNames.canonry_memory_set)
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining([
      CanonryMcpToolNames.canonry_agent_readiness_overview,
      CanonryMcpToolNames.canonry_agent_readiness_page_audit,
      CanonryMcpToolNames.canonry_agent_readiness_subgraph,
      CanonryMcpToolNames.canonry_agent_readiness_path,
      CanonryMcpToolNames.canonry_agent_readiness_changes,
    ]))
  })
})

describe('buildAdsOperatorTools', () => {
  it('adds the one-call context tool and narrows read-only mode to the ads operator allow-list', () => {
    const calls: CallLog[] = []
    const tools = buildAdsOperatorTools(ctxFor(recordingClient(calls)), { scope: AeroToolScopes.readOnly })
    const names = tools.map((t) => t.name)
    const expectedReads = canonryMcpTools.filter(
      (t) =>
        t.access === 'read' &&
        AERO_ADS_OPERATOR_MCP_TOOL_NAMES.has(t.name) &&
        !AERO_EXCLUDED_MCP_TOOLS.has(t.name) && !t.requiresConnectionProfile,
    )

    expect(tools).toHaveLength(expectedReads.length + 1)
    expect(names[0]).toBe(AERO_ADS_OPERATOR_CONTEXT_TOOL_NAME)
    expect(names).toContain(CanonryMcpToolNames.canonry_project_overview)
    expect(names).toContain(CanonryMcpToolNames.canonry_ads_summary)
    expect(names).toContain(CanonryMcpToolNames.canonry_ads_delivery_diagnostics)
    expect(names).toContain(CanonryMcpToolNames.canonry_memory_list)
    expect(names).not.toContain(CanonryMcpToolNames.canonry_ads_sync)
    expect(names).not.toContain(CanonryMcpToolNames.canonry_ads_campaign_create)
    expect(names).not.toContain(CanonryMcpToolNames.canonry_ads_campaign_pause)
    expect(names).not.toContain(CanonryMcpToolNames.canonry_ads_campaign_activate_tree)
    expect(names).not.toContain(CanonryMcpToolNames.canonry_ads_operation_resume_activation)
    expect(names).not.toContain(CanonryMcpToolNames.canonry_run_trigger)
    expect(names).not.toContain(CanonryMcpToolNames.canonry_memory_set)
    expect(names).not.toContain(CanonryMcpToolNames.canonry_queries_replace)
  })

  it('keeps only selected write tools when full scope is requested', () => {
    const calls: CallLog[] = []
    const tools = buildAdsOperatorTools(ctxFor(recordingClient(calls)), { scope: AeroToolScopes.all })
    const names = tools.map((t) => t.name)

    expect(names).toContain(CanonryMcpToolNames.canonry_ads_sync)
    expect(names).toContain(CanonryMcpToolNames.canonry_ads_campaign_create)
    expect(names).toContain(CanonryMcpToolNames.canonry_ads_campaign_update)
    expect(names).toContain(CanonryMcpToolNames.canonry_ads_campaign_pause)
    expect(names).toContain(CanonryMcpToolNames.canonry_ads_campaign_activate_tree)
    expect(names).toContain(CanonryMcpToolNames.canonry_ads_operation_resume_activation)
    expect(names).toContain(CanonryMcpToolNames.canonry_ads_ad_group_create)
    expect(names).toContain(CanonryMcpToolNames.canonry_ads_ad_create)
    expect(names).toContain(CanonryMcpToolNames.canonry_run_trigger)
    expect(names).toContain(CanonryMcpToolNames.canonry_memory_set)
    expect(names).toContain(CanonryMcpToolNames.canonry_memory_forget)
    expect(names).not.toContain(CanonryMcpToolNames.canonry_schedule_set)
    expect(names).not.toContain(CanonryMcpToolNames.canonry_queries_replace)
    expect(names).not.toContain(CanonryMcpToolNames.canonry_traffic_connect_cloud_run)
  })

  it('keeps the full-scope local profile inside the explicit ads operator allow-list', () => {
    const calls: CallLog[] = []
    const tools = buildAdsOperatorTools(ctxFor(recordingClient(calls)), { scope: AeroToolScopes.all })
    const allowedNames = new Set<string>([
      AERO_ADS_OPERATOR_CONTEXT_TOOL_NAME,
      ...AERO_ADS_OPERATOR_MCP_TOOL_NAMES,
    ])

    expect(tools.map((t) => t.name).filter((name) => !allowedNames.has(name))).toEqual([])
  })

  it('executes the context tool as a bounded composite read', async () => {
    const calls: CallLog[] = []
    const tools = buildAdsOperatorTools(ctxFor(recordingClient(calls)), { scope: AeroToolScopes.readOnly })
    const contextTool = tools.find((t) => t.name === AERO_ADS_OPERATOR_CONTEXT_TOOL_NAME)!

    const result = await contextTool.execute('call-1', { windowDays: 14, campaignLimit: 1, insightRowLimit: 1 })

    expect(result.details).toMatchObject({
      project: 'demo',
      window: { days: 14 },
      overview: { status: 'ok' },
      ads: {
        status: { status: 'ok' },
        deliveryDiagnostics: { status: 'ok' },
        summary: { status: 'ok' },
      },
      doctor: { status: 'ok' },
      memory: { status: 'ok' },
    })
    expect(calls.map((c) => c.method)).toEqual([
      'getProjectOverview',
      'getAdsStatus',
      'getAdsDeliveryDiagnostics',
      'getAdsSummary',
      'getAdsCampaigns',
      'getAdsInsights',
      'getAdsInsights',
      'runDoctor',
      'listAgentMemory',
    ])
    expect((result.content[0] as { text: string }).text).toContain('High intent')
  })
})

describe('buildAeroStateTools', () => {
  it('keeps the default profile equivalent to the existing read/full builders', () => {
    const calls: CallLog[] = []
    const ctx = ctxFor(recordingClient(calls))

    expect(buildAeroStateTools(ctx, { scope: AeroToolScopes.readOnly }).map((t) => t.name))
      .toEqual(buildReadTools(ctx).map((t) => t.name))
    expect(buildAeroStateTools(ctx, { scope: AeroToolScopes.all }).map((t) => t.name))
      .toEqual(buildAllTools(ctx).map((t) => t.name))
  })

  it.each([AeroToolScopes.all, AeroToolScopes.readOnly])('offers only saved Webflow evidence in %s Aero', scope => {
    const ctx = ctxFor(recordingClient([]))
    const names = buildAeroStateTools(ctx, { scope }).map(tool => tool.name)
    expect(names.filter(name => name.startsWith('canonry_webflow_')).sort()).toEqual([
      'canonry_webflow_changes', 'canonry_webflow_seo_context',
    ])
  })

  it('withholds sweep and schedule writes in every scope and profile when sweeps are managed', () => {
    const calls: CallLog[] = []
    const ctx = ctxFor(recordingClient(calls))
    const withheld = [...AERO_MANAGED_SWEEP_MCP_TOOLS]

    for (const scope of [AeroToolScopes.all, AeroToolScopes.readOnly]) {
      for (const profile of [AeroToolProfiles.default, AeroToolProfiles.adsOperator]) {
        const names = buildAeroStateTools(ctx, { scope, profile, managedSweeps: true }).map((t) => t.name)
        for (const name of withheld) expect(names).not.toContain(name)
      }
    }
  })

  it('removes only the managed set, leaving reads and other writes in place', () => {
    const calls: CallLog[] = []
    const ctx = ctxFor(recordingClient(calls))
    const unmanaged = buildAeroStateTools(ctx, { scope: AeroToolScopes.all }).map((t) => t.name)
    const managed = buildAeroStateTools(ctx, { scope: AeroToolScopes.all, managedSweeps: true }).map((t) => t.name)

    expect(unmanaged).toEqual(expect.arrayContaining([
      CanonryMcpToolNames.canonry_run_trigger,
      CanonryMcpToolNames.canonry_schedule_set,
    ]))
    expect(unmanaged.filter((name) => !managed.includes(name)).sort())
      .toEqual([...AERO_MANAGED_SWEEP_MCP_TOOLS].sort())
    expect(managed).toContain(CanonryMcpToolNames.canonry_schedule_get)
    expect(managed).toContain(CanonryMcpToolNames.canonry_run_get)
  })
})

describe('run cancel on a managed install', () => {
  function cancelTool(kind: string, managedSweeps: boolean, calls: CallLog[]) {
    const client = new Proxy({}, {
      get(_target, property) {
        return (...args: unknown[]) => {
          calls.push({ method: String(property), args })
          if (property === 'getRun') return { id: args[0], kind }
          return { status: 'cancelled' }
        }
      },
    }) as ApiClient
    const tool = buildAeroStateTools(ctxFor(client), { scope: AeroToolScopes.all, managedSweeps })
      .find((t) => t.name === CanonryMcpToolNames.canonry_run_cancel)
    if (!tool) throw new Error('canonry_run_cancel missing')
    return tool
  }

  it('refuses to cancel an answer-visibility sweep and never calls cancel', async () => {
    const calls: CallLog[] = []
    await expect(cancelTool('answer-visibility', true, calls).execute('call-1', { runId: 'run-1' }))
      .rejects.toThrow(MANAGED_SWEEP_CANCEL_REFUSAL)
    expect(calls.map((c) => c.method)).toEqual(['getRun'])
  })

  it('still cancels runs of other kinds', async () => {
    const calls: CallLog[] = []
    await cancelTool('site-audit', true, calls).execute('call-1', { runId: 'run-2' })
    expect(calls.map((c) => c.method)).toEqual(['getRun', 'cancelRun'])
    expect(calls[1]?.args).toEqual(['run-2'])
  })

  it('cancels a sweep without a lookup when the install does not manage sweeps', async () => {
    const calls: CallLog[] = []
    await cancelTool('answer-visibility', false, calls).execute('call-1', { runId: 'run-3' })
    expect(calls.map((c) => c.method)).toEqual(['cancelRun'])
  })
})

// A successful DELETE returns no body. The tool must still report success.
describe('Aero operations that return no body', () => {
  it('report the success result the MCP adapter reports after the write succeeds', async () => {
    const calls: CallLog[] = []
    const remove = buildAeroStateTools(ctxFor(recordingClient(calls)), { scope: AeroToolScopes.all, managedSweeps: false })
      .find((t) => t.name === CanonryMcpToolNames.canonry_schedule_delete)
    if (!remove) throw new Error('canonry_schedule_delete missing')
    const result = await remove.execute('call-1', { kind: 'data-refresh' })
    expect(calls.map((c) => c.method)).toEqual(['deleteSchedule'])
    expect(result.content).toEqual([{ type: 'text', text: '{"ok":true}' }])
    // MCP answers the same operation with the same text.
    expect(jsonToolResult(undefined).content).toEqual(result.content)
  })
})

// Aero cannot start a paid SEO refresh, so it must not be able to schedule one either.
describe('operator-owned schedules from Aero', () => {
  function scheduleTool(calls: CallLog[]) {
    const tool = buildAeroStateTools(ctxFor(recordingClient(calls)), { scope: AeroToolScopes.all, managedSweeps: false })
      .find((t) => t.name === CanonryMcpToolNames.canonry_schedule_set)
    if (!tool) throw new Error('canonry_schedule_set missing')
    return tool
  }

  it('refuses to create or enable a seo-sync schedule and never calls the API', async () => {
    const calls: CallLog[] = []
    await expect(scheduleTool(calls).execute('call-1', { schedule: { kind: 'seo-sync', cron: '0 7 2 * *' } })).rejects.toThrow(SEO_SCHEDULE_REFUSAL)
    await expect(scheduleTool(calls).execute('call-2', { schedule: { kind: 'seo-sync', cron: '0 7 2 * *', enabled: true } })).rejects.toThrow(SEO_SCHEDULE_REFUSAL)
    expect(calls.map((c) => c.method)).not.toContain('putSchedule')
  })

  it('keeps Bing sitemap schedules with the operator, including combined refreshes and transfers back to the bundle', async () => {
    const calls: CallLog[] = []
    const tools = buildAeroStateTools(ctxFor(recordingClient(calls)), { scope: AeroToolScopes.all, managedSweeps: false })
    const set = tools.find(t => t.name === CanonryMcpToolNames.canonry_schedule_set)!
    const remove = tools.find(t => t.name === CanonryMcpToolNames.canonry_schedule_delete)!
    const denied = { code: 'FORBIDDEN', details: { reason: 'operator-schedule-required' } }
    for (const schedule of [{ kind: 'data-refresh' }, { kind: 'bing-inspect-sitemap' }, { kind: 'bing-inspect-sitemap', enabled: false }]) {
      await expect(set.execute('set', { schedule: { ...schedule, preset: 'daily' } })).rejects.toMatchObject(denied)
    }
    await expect(remove.execute('delete', { kind: 'bing-inspect-sitemap' })).rejects.toMatchObject(denied)
    expect(calls).toEqual([])
    await set.execute('pause', { schedule: { kind: 'data-refresh', enabled: false, preset: 'daily' } })
    const deleted = await remove.execute('delete', { kind: 'data-refresh' })
    expect(deleted.content).toEqual([{ type: 'text', text: '{"ok":true}' }])
    await set.execute('set', { schedule: { kind: 'bing-sync', preset: 'daily' } })
    expect(calls.map(c => c.method)).toEqual(['putSchedule', 'deleteSchedule', 'putSchedule'])
  })

  it('still disables a seo-sync schedule and sets other kinds', async () => {
    const calls: CallLog[] = []
    await scheduleTool(calls).execute('call-1', { schedule: { kind: 'seo-sync', cron: '0 7 2 * *', enabled: false } })
    await scheduleTool(calls).execute('call-2', { schedule: { kind: 'site-audit', preset: 'weekly' } })
    expect(calls.filter((c) => c.method === 'putSchedule')).toHaveLength(2)
  })
})

describe('mcpToAgentTool', () => {
  it('strips the top-level project property from the LLM-visible schema', () => {
    const calls: CallLog[] = []
    const overview = canonryMcpTools.find((t) => t.name === CanonryMcpToolNames.canonry_project_overview)!
    const tool = mcpToAgentTool(overview, { client: recordingClient(calls), projectName: 'demo' })

    const props = jsonSchemaProperties(tool) ?? {}
    expect(props).not.toHaveProperty('project')
    const required = (tool.parameters as { required?: string[] }).required ?? []
    expect(required).not.toContain('project')
  })

  it('injects ctx.projectName into the handler call when the schema had project', async () => {
    const calls: CallLog[] = []
    const overview = canonryMcpTools.find((t) => t.name === CanonryMcpToolNames.canonry_project_overview)!
    const tool = mcpToAgentTool(overview, { client: recordingClient(calls), projectName: 'demo' })

    await tool.execute('call-1', {})
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('getProjectOverview')
    expect(calls[0].args[0]).toBe('demo')
  })

  it('passes through schemas that do not carry a project field', () => {
    const calls: CallLog[] = []
    const projectsList = canonryMcpTools.find((t) => t.name === CanonryMcpToolNames.canonry_projects_list)!
    const tool = mcpToAgentTool(projectsList, { client: recordingClient(calls), projectName: 'demo' })

    // Empty input schema has no `project` to strip; the schema stays unchanged.
    const props = jsonSchemaProperties(tool) ?? {}
    expect(props).not.toHaveProperty('project')
  })

  it('injects projectName for multi-arg tools (memory set)', async () => {
    const calls: CallLog[] = []
    const memorySet = canonryMcpTools.find((t) => t.name === CanonryMcpToolNames.canonry_memory_set)!
    const tool = mcpToAgentTool(memorySet, { client: recordingClient(calls), projectName: 'demo' })

    await tool.execute('call-1', { key: 'pref', value: 'be terse' })
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('setAgentMemory')
    expect(calls[0].args[0]).toBe('demo')
    expect(calls[0].args[1]).toEqual({ key: 'pref', value: 'be terse' })
  })

  it('exposes draft-action arguments and injects the scoped project', async () => {
    const calls: CallLog[] = []
    const draftAction = canonryMcpTools.find((t) => t.name === 'canonry_measurement_draft_action')!
    const tool = mcpToAgentTool(draftAction, { client: recordingClient(calls), projectName: 'demo' })

    const props = jsonSchemaProperties(tool) ?? {}
    expect(props).not.toHaveProperty('project')
    expect(props).toMatchObject({
      operation: {},
    })
    expect((tool.parameters as { required?: string[] }).required).toContain('operation')

    await tool.execute('call-1', { operation: { action: 'compile-preview' } })
    expect(calls).toEqual([{ method: 'compileMeasurementDraftPreview', args: ['demo'] }])
  })

  it('wraps the handler result in an AgentToolResult envelope', async () => {
    const calls: CallLog[] = []
    const memoryList = canonryMcpTools.find((t) => t.name === CanonryMcpToolNames.canonry_memory_list)!
    const tool = mcpToAgentTool(memoryList, { client: recordingClient(calls), projectName: 'demo' })

    const result = await tool.execute('call-1', {})
    expect(result.details).toEqual({ entries: [] })
    expect(result.content[0]).toMatchObject({ type: 'text' })
    expect((result.content[0] as { text: string }).text).toContain('"entries"')
  })
})

describe('buildMcpAgentTools', () => {
  it('respects the readOnly filter', () => {
    const calls: CallLog[] = []
    const reads = buildMcpAgentTools(canonryMcpTools, { client: recordingClient(calls), projectName: 'demo' }, { readOnly: true })

    const expectedReads = canonryMcpTools.filter(
      (t) => t.access === 'read' && !AERO_EXCLUDED_MCP_TOOLS.has(t.name) && !t.requiresConnectionProfile,
    )
    expect(reads).toHaveLength(expectedReads.length)
  })

  it('respects an explicit tool-name allow-list', () => {
    const calls: CallLog[] = []
    const tools = buildMcpAgentTools(
      canonryMcpTools,
      { client: recordingClient(calls), projectName: 'demo' },
      {
        includeNames: new Set([
          CanonryMcpToolNames.canonry_project_overview,
          CanonryMcpToolNames.canonry_ads_sync,
        ]),
      },
    )

    expect(tools.map((t) => t.name)).toEqual([
      CanonryMcpToolNames.canonry_project_overview,
      CanonryMcpToolNames.canonry_ads_sync,
    ])
  })

  it('applies readOnly after the allow-list', () => {
    const calls: CallLog[] = []
    const tools = buildMcpAgentTools(
      canonryMcpTools,
      { client: recordingClient(calls), projectName: 'demo' },
      {
        readOnly: true,
        includeNames: new Set([
          CanonryMcpToolNames.canonry_project_overview,
          CanonryMcpToolNames.canonry_ads_sync,
        ]),
      },
    )

    expect(tools.map((t) => t.name)).toEqual([CanonryMcpToolNames.canonry_project_overview])
  })

  it('excludes Aero-blacklisted tools', () => {
    const calls: CallLog[] = []
    const tools = buildMcpAgentTools(canonryMcpTools, { client: recordingClient(calls), projectName: 'demo' })

    for (const excluded of AERO_EXCLUDED_MCP_TOOLS) {
      expect(tools.map((t) => t.name)).not.toContain(excluded)
    }
  })
})
