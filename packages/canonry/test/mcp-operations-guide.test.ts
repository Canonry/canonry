import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { OperationAccesses } from '@canonry/canonry-contracts'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { resolveAeroSkillDir } from '../src/agent/skill-paths.js'
import type { ApiClient } from '../src/client.js'
import { createCanonryMcpServerWithCatalog, getCanonryMcpTools, type CanonryMcpServerOptions } from '../src/mcp/server.js'
import { OPERATIONS_GUIDE } from '../src/mcp/operations-guide.generated.js'
import { operationsHelp } from '../src/mcp/operations-guide.js'
import { availablePlaybooks } from '../src/mcp/playbooks.js'
import { canonryMcpTools, toolOperationAccess } from '../src/mcp/tool-registry.js'
import { CANONRY_MCP_TIERS } from '../src/mcp/toolkits.js'
import { operatorQuestions } from './fixtures/mcp-operator-questions.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(close => close())) })

async function connect(options: CanonryMcpServerOptions = {}) {
  const listProjects = vi.fn().mockResolvedValue([{ name: 'demo' }])
  const getProjectOverview = vi.fn().mockResolvedValue({ project: 'demo', evidence: null })
  const getSettings = vi.fn().mockResolvedValue({ providers: [] })
  const createSnapshot = vi.fn().mockResolvedValue({ companyName: 'Acme' })
  const { server, catalog } = createCanonryMcpServerWithCatalog({
    clientFactory: () => ({ listProjects, getProjectOverview, getSettings, createSnapshot }) as unknown as ApiClient,
    ...options,
  })
  const client = new Client({ name: 'guide-test', version: '1' }, { capabilities: {} })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  cleanups.push(async () => { await client.close(); await server.close() })
  return { client, catalog, listProjects, getProjectOverview, getSettings, createSnapshot }
}

describe('universal MCP operations guidance', () => {
  it.each(['hosted', 'progressive'])('puts the requested stored read one call away for 50 operator questions on %s MCP', async mode => {
    const { client, listProjects, getProjectOverview } = await connect({
      scope: 'stored-only', credentialScopes: ['read'],
      ...(mode === 'hosted' ? { tiers: CANONRY_MCP_TIERS } : {}),
    })
    const offered = async () => new Set((await client.listTools()).tools.map(tool => tool.name))
    let available = await offered()
    for (const [intent, expected] of operatorQuestions) {
      const response = await client.callTool({ name: 'canonry_help', arguments: { intent, load: true } })
      expect(response.isError, intent).not.toBe(true)
      const help = response.structuredContent!
      expect(help.preferredTool, intent).toBe(expected)
      expect((help.next as string[])[0], intent).toBe(expected)
      expect(help, intent).not.toHaveProperty('loadToolkits')
      if (!available.has(expected)) available = await offered()
      expect(available.has(expected), intent).toBe(true)
    }
    expect(listProjects).not.toHaveBeenCalled()
    expect(getProjectOverview).not.toHaveBeenCalled()
  })

  it('keeps focused help passive by default and refuses to suggest a missing specialist toolkit', async () => {
    const intent = 'What are my top pages in Search Console?'
    const progressive = await connect({ scope: 'stored-only' })
    const before = await progressive.client.callTool({ name: 'canonry_help', arguments: { intent } })
    expect(before.structuredContent).toMatchObject({ preferredTool: 'canonry_gsc_top_pages', loadToolkits: ['gsc'] })
    expect(before.structuredContent?.next).not.toContain('canonry_gsc_top_pages')
    expect((await progressive.client.listTools()).tools.map(tool => tool.name)).not.toContain('canonry_gsc_top_pages')
    const specialist = await connect({ tiers: ['core', 'bing'], scope: 'stored-only' })
    const limited = await specialist.client.callTool({ name: 'canonry_help', arguments: { intent, load: true } })
    expect(limited.isError).not.toBe(true)
    expect(limited.structuredContent).not.toHaveProperty('preferredTool')
    expect(limited.structuredContent).not.toHaveProperty('loadToolkits')
    expect(limited.structuredContent?.next).toEqual(['canonry_projects_list'])
    expect(limited.structuredContent?.guidance).toMatch(/unavailable/i)
  })

  it('navigates initialize → help → stored reads without skills or resources', async () => {
    const { client, listProjects, getProjectOverview } = await connect({ tiers: CANONRY_MCP_TIERS, scope: 'read-only' })
    expect(client.getInstructions()).toBe(OPERATIONS_GUIDE.initialize)
    const response = await client.callTool({ name: 'canonry_help', arguments: { intent: 'status' } })
    expect(response.isError).not.toBe(true)
    const help = response.structuredContent!
    expect(help).toMatchObject({ guideVersion: 'v1', mode: 'hosted-fixed-catalog', next: ['canonry_status', 'canonry_answerability', 'canonry_projects_list', 'canonry_project_overview'] })
    expect(help).not.toHaveProperty('loadToolkits')
    expect(help).not.toHaveProperty('toolkits')
    // The approval list must grow with the live catalog. Bound the guidance independently.
    const { liveTools, ...guidance } = help
    const offered = new Set((await client.listTools()).tools.map(tool => tool.name))
    expect(liveTools).toEqual(canonryMcpTools
      .filter(tool => offered.has(tool.name) && toolOperationAccess(tool) === OperationAccesses.live)
      .map(tool => tool.name).sort())
    expect(JSON.stringify(guidance).length).toBeLessThan(1500)
    expect(JSON.parse((response.content as Array<{ text: string }>)[0]!.text)).toEqual(help)
    expect(listProjects).not.toHaveBeenCalled()
    expect(getProjectOverview).not.toHaveBeenCalled()
    await client.callTool({ name: 'canonry_projects_list', arguments: {} })
    await client.callTool({ name: 'canonry_project_overview', arguments: { project: 'demo' } })
    expect(listProjects).toHaveBeenCalledOnce()
    expect(getProjectOverview).toHaveBeenCalledOnce()
  })

  async function expectSnapshotAction({ client, createSnapshot }: Awaited<ReturnType<typeof connect>>) {
    const response = await client.callTool({ name: 'canonry_help', arguments: { intent: 'prospect snapshot' } })
    expect(response.structuredContent).toMatchObject({ next: ['canonry_settings_get'], actions: ['canonry_snapshot'] })
    expect(response.structuredContent).not.toHaveProperty('loadToolkits')
    expect(createSnapshot).not.toHaveBeenCalled()
  }

  it('preserves the complete live tool list when includeCatalog expands help', async () => {
    const hosted = await connect({ tiers: CANONRY_MCP_TIERS })
    await expectSnapshotAction(hosted)
    const { client } = hosted
    const compact = await client.callTool({ name: 'canonry_help', arguments: { intent: 'status' } })
    const expanded = await client.callTool({ name: 'canonry_help', arguments: { intent: 'status', includeCatalog: true } })
    const compactLive = compact.structuredContent?.liveTools as string[]
    const expandedLive = expanded.structuredContent?.liveTools as string[]
    const billedTools = [
      'canonry_ads_account',
      'canonry_ads_geo_search',
      'canonry_ads_live_delivery',
      'canonry_ads_conversion_pixels',
      'canonry_ads_conversion_event_settings',
    ]
    const googleMarketingDiscoveryTools = [
      'canonry_google_ads_customers',
      'canonry_gtm_accounts',
      'canonry_gtm_containers',
      'canonry_gtm_workspaces',
    ]
    expect(expandedLive).toEqual(compactLive)
    expect(expandedLive).toContain('canonry_ga_properties')
    expect(compactLive).toEqual(expect.arrayContaining([...billedTools, ...googleMarketingDiscoveryTools]))
  })

  it('routes every hosted specialist workflow to an offered stored read', async () => {
    // A hosted catalog is fixed. Use one real registration to get the tool
    // inventory, then check each tier against the server's permission filter.
    const { client, catalog } = await connect({ tiers: CANONRY_MCP_TIERS, scope: 'read-only' })
    const listed = new Set((await client.listTools()).tools.map(tool => tool.name))
    expect(listed.has('canonry_load_toolkit')).toBe(false)
    const expanded = await client.callTool({ name: 'canonry_help', arguments: { includeCatalog: true } })
    const snapshot = catalog.helpResult()
    expect(expanded.structuredContent).toMatchObject({ mode: 'hosted-fixed-catalog', toolkits: snapshot.toolkits })
    expect(expanded.structuredContent?.usage).not.toContain('canonry_load_toolkit')

    const playbooks = availablePlaybooks()
    for (const tier of CANONRY_MCP_TIERS) {
      const toolkits = snapshot.toolkits.filter(toolkit => toolkit.name === tier)
      const profile = { ...snapshot, toolkits, loadedToolkits: toolkits.map(toolkit => toolkit.name) }
      const offered = new Set(getCanonryMcpTools('read-only', ['core', tier])
        .filter(tool => toolOperationAccess(tool) === OperationAccesses.stored && listed.has(tool.name))
        .map(tool => tool.name))
      for (const intent of Object.keys(OPERATIONS_GUIDE.workflows)) {
        const help = operationsHelp(profile, 'hosted-fixed-catalog', intent, false, playbooks)
        const label = tier + '/' + intent
        expect(help, label).not.toHaveProperty('loadToolkits')
        expect(help.next.length, label).toBeGreaterThan(0)
        for (const name of help.next) expect(offered.has(name), label + '/' + name).toBe(true)
        expect(JSON.stringify(help).length, label).toBeLessThan(2000)
      }
    }
  })

  it('offers progressive discovery only for registered, not-yet-loaded tools', async () => {
    const { client } = await connect({ scope: 'read-only' })
    const before = await client.callTool({ name: 'canonry_help', arguments: { intent: 'reports' } })
    expect(before.structuredContent).toMatchObject({ mode: 'stdio-progressive', loadToolkits: ['monitoring'] })
    expect(before.structuredContent?.next).not.toContain('canonry_organic_evidence')
    await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'monitoring' } })
    const after = await client.callTool({ name: 'canonry_help', arguments: { intent: 'reports' } })
    expect(after.structuredContent?.next).toContain('canonry_organic_evidence')
    expect(after.structuredContent).not.toHaveProperty('loadToolkits')
  })

  it('discovers project connection actions on progressive stdio and respects hosted catalog limits', async () => {
    const intent = 'connect Search Console, GA4, Bing and Cloud Run logs to a project'
    const help = { name: 'canonry_help', arguments: { intent } }
    const progressive = await connect()
    const before = await progressive.client.callTool(help)
    expect(before.structuredContent).toMatchObject({ workflow: 'connections', loadToolkits: ['gsc', 'bing', 'ga', 'traffic'] })
    expect(before.structuredContent).not.toHaveProperty('actions')
    await progressive.client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'traffic' } })
    expect((await progressive.client.callTool(help)).structuredContent?.actions).toEqual(['canonry_traffic_connect_cloud_run'])

    const specialist = await connect({ tiers: ['core', 'ga'] })
    expect((await specialist.client.callTool(help)).structuredContent?.actions).toEqual(['canonry_ga_oauth_start', 'canonry_ga_connect'])
    const restricted = await connect({ tiers: CANONRY_MCP_TIERS, scope: 'stored-only' })
    expect((await restricted.client.callTool(help)).structuredContent).not.toHaveProperty('actions')
  })

  it('routes IndexNow intents to the IndexNow tools and offers sending only to a key that can write', async () => {
    const help = { name: 'canonry_help', arguments: { intent: 'submit changed pages to IndexNow' } }
    const progressive = await connect()
    const before = await progressive.client.callTool(help)
    expect(before.structuredContent).toMatchObject({ workflow: 'indexnow', next: ['canonry_projects_list', 'canonry_project_overview'], loadToolkits: ['bing'] })
    expect(before.structuredContent).not.toHaveProperty('actions')
    await progressive.client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'bing' } })
    const after = await progressive.client.callTool(help)
    expect(after.structuredContent).toMatchObject({
      workflow: 'indexnow',
      next: ['canonry_projects_list', 'canonry_indexnow_status', 'canonry_indexnow_submissions'],
      actions: ['canonry_indexnow_submit', 'canonry_indexnow_set_key'],
    })
    expect(after.structuredContent).not.toHaveProperty('loadToolkits')

    const readOnly = await connect({ tiers: CANONRY_MCP_TIERS, scope: 'read-only' })
    const reads = (await readOnly.client.callTool(help)).structuredContent
    expect(reads).toMatchObject({ workflow: 'indexnow', next: ['canonry_projects_list', 'canonry_indexnow_status', 'canonry_indexnow_submissions'] })
    expect(reads).not.toHaveProperty('actions')
    // The generic status route comes after this one, so "status" does not take an IndexNow question.
    expect((await readOnly.client.callTool({ name: 'canonry_help', arguments: { intent: 'indexnow status' } })).structuredContent?.workflow).toBe('indexnow')
  })

  it('discovers snapshot execution across prospect aliases without starting provider work', async () => {
    const intents = ['prospect', 'prospecting', 'snapshot', 'generate a prospect snapshot', 'prospect report with manual queries']
    const { client, listProjects, getSettings, createSnapshot } = await connect()
    expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('canonry_snapshot')
    for (const intent of intents) {
      const before = await client.callTool({ name: 'canonry_help', arguments: { intent } })
      expect(before.structuredContent, intent).toMatchObject({
        workflow: 'prospecting', next: ['canonry_settings_get'], loadToolkits: ['discovery'],
      })
      expect(before.structuredContent, intent).not.toHaveProperty('actions')
    }
    expect(getSettings).not.toHaveBeenCalled()
    expect(createSnapshot).not.toHaveBeenCalled()
    await client.callTool({ name: 'canonry_settings_get', arguments: {} })
    await client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'discovery' } })
    for (const intent of intents) {
      const after = await client.callTool({ name: 'canonry_help', arguments: { intent } })
      expect(after.structuredContent, intent).toMatchObject({ next: ['canonry_settings_get'], actions: ['canonry_snapshot'] })
      expect(after.structuredContent, intent).not.toHaveProperty('loadToolkits')
    }
    expect((await client.listTools()).tools.map(tool => tool.name)).toContain('canonry_snapshot')
    expect(listProjects).not.toHaveBeenCalled()
    expect(createSnapshot).not.toHaveBeenCalled()
    const input = { companyName: 'Acme', domain: 'acme.example', providers: ['gemini'] }
    const result = await client.callTool({ name: 'canonry_snapshot', arguments: input })
    expect(result.isError).not.toBe(true)
    expect(createSnapshot).toHaveBeenCalledExactlyOnceWith(input)
  })

  it.each<CanonryMcpServerOptions>([
    { scope: 'read-only' },
    { credentialScopes: ['read'] },
    { credentialScopes: ['read', 'research.run'] },
    { credentialScopes: ['ads.write'] },
    { tiers: ['core', 'monitoring'] },
    { tiers: CANONRY_MCP_TIERS, scope: 'read-only' },
    { tiers: CANONRY_MCP_TIERS, credentialScopes: ['research.run'] },
  ])('does not offer excluded snapshot actions or their toolkit: %j', async options => {
    const { client, createSnapshot } = await connect(options)
    const response = await client.callTool({ name: 'canonry_help', arguments: { intent: 'prospect snapshot' } })
    expect(response.structuredContent).toMatchObject({ workflow: 'prospecting', next: ['canonry_settings_get'] })
    expect(response.structuredContent).not.toHaveProperty('actions')
    expect(response.structuredContent).not.toHaveProperty('loadToolkits')
    expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('canonry_snapshot')
    expect(createSnapshot).not.toHaveBeenCalled()
  })

  it.each(['all', 'read-only'] as const)('keeps research guidance inside the %s credential-filtered catalog', async scope => {
    const { client } = await connect({ tiers: ['core', 'discovery'], scope, credentialScopes: ['read', 'research.run'] })
    const tools = (await client.listTools()).tools
    const names = tools.map(tool => tool.name)
    expect(names.includes('canonry_research_run_start')).toBe(scope === 'all')
    expect(names.includes('canonry_research_batch_start')).toBe(scope === 'all')
    expect(names).not.toContain('canonry_run_trigger')
    expect(names).not.toContain('canonry_load_toolkit')
    const result = await client.callTool({ name: 'canonry_help', arguments: { intent: 'research' } })
    expect(result.structuredContent).toMatchObject({
      scope, workflow: 'measurement', next: ['canonry_projects_list', 'canonry_research_runs_list'],
      approvalBoundary: ['provider reads', 'sweeps', 'writes'],
    })
    expect(result.structuredContent?.next).not.toContain('canonry_research_run_start')
  })

  it('routes a new user to first-run setup and the getting-started playbook without stealing other intents', async () => {
    // Progressive stdio: the setup toolkit is not loaded yet, so help offers it.
    const progressive = await connect({ scope: 'read-only' })
    const offered = await progressive.client.callTool({ name: 'canonry_help', arguments: { intent: 'start' } })
    expect(offered.structuredContent).toMatchObject({ workflow: 'start', loadToolkits: expect.arrayContaining(['setup']) })

    const { client } = await connect({ scope: 'read-only', eager: true })
    for (const intent of ['start', 'getting started', 'where do I start?', 'onboarding', 'what should I ask?', 'I just installed this', 'what should I do next']) {
      const result = await client.callTool({ name: 'canonry_help', arguments: { intent } })
      expect(result.structuredContent, intent).toMatchObject({
        workflow: 'start',
        next: expect.arrayContaining(['canonry_projects_list', 'canonry_project_setup']),
        playbooks: ['getting-started'],
      })
    }
    // Earlier routes keep their keywords: start is matched only when nothing else is.
    const routes: Array<[string, string]> = [
      ['setup gsc', 'integrations'],
      ['measurement setup', 'measurement'],
      ['start a report', 'reports'],
      ['diagnose where to start', 'diagnose'],
      ['unknown', 'status'],
    ]
    for (const [intent, workflow] of routes) {
      const result = await client.callTool({ name: 'canonry_help', arguments: { intent } })
      expect(result.structuredContent?.workflow, intent).toBe(workflow)
    }
    const playbook = await client.callTool({ name: 'canonry_help', arguments: { playbook: 'getting-started' } })
    expect(playbook.isError).not.toBe(true)
    const text = (playbook.content as Array<{ text: string }>)[0]!.text
    expect(text.startsWith('Playbook: getting-started\n')).toBe(true)
    expect(text).toContain('canonry_project_setup')
  })

  it('routes a question about what the answers cite to the cited-source reads, keeping rate and traffic intents on their own routes', async () => {
    const intent = 'which YouTube videos do AI answers cite, own vs competitor'
    const help = { name: 'canonry_help', arguments: { intent } }
    // A question about stored ownership does not require the owner setup toolkit.
    const progressive = await connect()
    const before = await progressive.client.callTool(help)
    expect(before.structuredContent).toMatchObject({
      workflow: 'citations', preferredTool: 'canonry_citation_social', next: ['canonry_citation_social', 'canonry_projects_list'],
    })
    expect(before.structuredContent).not.toHaveProperty('actions')
    expect(before.structuredContent).not.toHaveProperty('loadToolkits')
    const broad = { name: 'canonry_help', arguments: { intent: 'citations' } }
    expect((await progressive.client.callTool(broad)).structuredContent).toMatchObject({ loadToolkits: ['monitoring'] })
    await progressive.client.callTool({ name: 'canonry_load_toolkit', arguments: { name: 'monitoring' } })
    const after = await progressive.client.callTool(broad)
    expect(after.structuredContent).toMatchObject({
      next: ['canonry_projects_list', 'canonry_citation_social', 'canonry_citation_urls', 'canonry_source_owners_list'],
      actions: ['canonry_citation_social_lookup', 'canonry_source_owner_set'],
    })
    expect(after.structuredContent).not.toHaveProperty('loadToolkits')

    // A hosted read-only catalog gets the same reads at once and neither approval-bound action.
    const { client } = await connect({ tiers: CANONRY_MCP_TIERS, scope: 'read-only' })
    const hosted = await client.callTool(broad)
    expect(hosted.structuredContent).toMatchObject({
      workflow: 'citations',
      next: ['canonry_projects_list', 'canonry_citation_social', 'canonry_citation_urls', 'canonry_source_owners_list'],
    })
    expect(hosted.structuredContent).not.toHaveProperty('actions')
    expect(hosted.structuredContent).not.toHaveProperty('loadToolkits')

    const routes: Array<[string, string]> = [
      ['which companies are named in mental health queries about insurance?', 'mentions'],
      ['citations', 'citations'],
      ['youtube video citations', 'citations'],
      ['who owns the cited channels', 'citations'],
      // Named for what is cited, so it outranks the later routes these words belong to.
      ['which queries cite a competitor video', 'citations'],
      ['weekly report of what got cited', 'citations'],
      // Status and diagnose come first and keep their keywords.
      ['overview of cited pages', 'status'],
      ['why did mentions change', 'diagnose'],
      ['why did citations change', 'diagnose'],
      // A rate is not a cited source, and a platform name alone is not a citation question.
      ['monthly report with mention and citation rates', 'reports'],
      ['traffic from youtube', 'integrations'],
      ['citation rate', 'status'],
    ]
    for (const [phrase, workflow] of routes) {
      const result = await client.callTool({ name: 'canonry_help', arguments: { intent: phrase } })
      expect(result.structuredContent?.workflow, phrase).toBe(workflow)
    }
  })

  it('keeps eager stdio distinct from hosted mode and validates intents', async () => {
    const eagerSession = await connect({ eager: true })
    await expectSnapshotAction(eagerSession)
    const { client, catalog } = eagerSession
    expect(operationsHelp(catalog.helpResult(), 'stdio-fixed-catalog', 'unknown').workflow).toBe('status')
    const eager = await client.callTool({ name: 'canonry_help', arguments: { intent: 'diagnose a regression' } })
    expect(eager.structuredContent).toMatchObject({ mode: 'stdio-fixed-catalog', workflow: 'diagnose' })
    expect(eager.structuredContent).not.toHaveProperty('loadToolkits')
    const invalid = await client.callTool({ name: 'canonry_help', arguments: { intent: 'x'.repeat(201) } })
    expect(invalid.isError).toBe(true)
    expect(JSON.stringify(invalid)).toContain('VALIDATION_ERROR')
  })

  it('exposes the same guide as an optional resource without reading project data', async () => {
    const { client, listProjects } = await connect()
    const resources = await client.listResources()
    expect(resources.resources.map(resource => resource.uri)).toContain(OPERATIONS_GUIDE.resourceUri)
    const result = await client.readResource({ uri: OPERATIONS_GUIDE.resourceUri })
    expect(result.contents).toEqual([{ uri: OPERATIONS_GUIDE.resourceUri, mimeType: 'text/markdown', text: OPERATIONS_GUIDE.markdown }])
    expect(listProjects).not.toHaveBeenCalled()
  })

  it('names analyst playbooks on analysis routes and serves each in full to a hosted read-only client', async () => {
    const { client, listProjects } = await connect({ tiers: CANONRY_MCP_TIERS, scope: 'read-only' })
    const skillDir = resolveAeroSkillDir()
    const bundled = (slug: string) => fs.readFileSync(
      path.join(skillDir, slug === 'aero' ? 'SKILL.md' : path.join('references', `${slug}.md`)),
      'utf8',
    )
    const route = await client.callTool({ name: 'canonry_help', arguments: { intent: 'diagnose a regression' } })
    expect(route.structuredContent).toMatchObject({
      workflow: 'diagnose',
      playbooks: ['aero', 'regression-playbook'],
      playbookRule: OPERATIONS_GUIDE.playbookRule,
    })
    const read = async (playbook: string) => {
      const result = await client.callTool({ name: 'canonry_help', arguments: { playbook } })
      expect(result.isError, playbook).not.toBe(true)
      // One plain-text copy: ChatGPT shows the model structuredContent and content both.
      expect(result.structuredContent, playbook).toBeUndefined()
      expect(result.content, playbook).toHaveLength(1)
      return (result.content as Array<{ text: string }>)[0]!.text
    }
    for (const slug of route.structuredContent!.playbooks as string[]) {
      const text = await read(slug)
      expect(text.startsWith(`Playbook: ${slug}\nNote: ${OPERATIONS_GUIDE.playbookNote}\n`)).toBe(true)
      expect(text.endsWith(`\n\n${bundled(slug)}`)).toBe(true)
      expect(/^Available: (.+)$/m.exec(text)?.[1]?.split(', ')).toEqual(expect.arrayContaining(['aero', 'agent-operations', 'regression-playbook', 'reporting']))
    }
    // Aero's copy of the guide tells the built-in agent it has no canonry_help.
    expect(bundled('agent-operations')).not.toBe(OPERATIONS_GUIDE.markdown)
    expect((await read('agent-operations')).endsWith(`\n\n${OPERATIONS_GUIDE.markdown}`)).toBe(true)
    expect(listProjects).not.toHaveBeenCalled()

    // soul.md sits beside SKILL.md in the skill folder but is Aero's persona, not a playbook.
    const unknown = await client.callTool({ name: 'canonry_help', arguments: { playbook: 'soul' } })
    expect(unknown.isError).toBe(true)
    expect(unknown.structuredContent).toMatchObject({
      error: { code: 'NOT_FOUND', details: { availablePlaybooks: expect.arrayContaining(['aero', 'regression-playbook']) } },
    })
    for (const playbook of ['../SKILL', 'references/reporting', 'Reporting']) {
      const invalid = await client.callTool({ name: 'canonry_help', arguments: { playbook } })
      expect(invalid.isError, playbook).toBe(true)
      expect(JSON.stringify(invalid)).toContain('VALIDATION_ERROR')
    }
  })

  it('keeps the public guide in sync with available stored reads and playbooks', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
    const source = fs.readFileSync(path.join(root, 'docs/agent-operations/v1.md'), 'utf8')
    const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source)!
    const data = parse(match[1]!) as Record<string, unknown>
    const { skill: _skill, nativeReferences: _native, ...runtime } = data
    expect(OPERATIONS_GUIDE).toEqual({ ...runtime, markdown: match[2]!.trim() + '\n' })
    const skill = fs.readFileSync(path.join(root, 'skills/canonry/SKILL.md'), 'utf8')
    expect(skill).toContain(OPERATIONS_GUIDE.markdown)
    for (const route of OPERATIONS_GUIDE.readRoutes) {
      for (const name of Object.keys(route.reads)) {
        const tool = canonryMcpTools.find(candidate => candidate.name === name)!
        expect(tool, name).toBeDefined()
        expect(toolOperationAccess(tool), name).toBe(OperationAccesses.stored)
      }
    }
    for (const workflow of Object.values(OPERATIONS_GUIDE.workflows)) {
      for (const name of workflow.next) {
        const tool = canonryMcpTools.find(candidate => candidate.name === name)!
        expect(tool, name).toBeDefined()
        expect(tool.access).toBe('read')
        // These are curated stored-evidence starts, never provider-discovery,
        // refresh, spend, or mutation tools despite their read-only hints.
        expect(name).not.toMatch(/_(sync|run_start|trigger|customers|accounts|live_delivery)$/)
      }
      // Help names only playbooks the install serves, so a renamed one would vanish silently.
      for (const slug of 'playbooks' in workflow ? workflow.playbooks : []) {
        const file = slug === 'aero' ? 'SKILL.md' : `references/${slug}.md`
        expect(fs.existsSync(path.join(root, 'skills/aero', file)), slug).toBe(true)
      }
    }
  })
})
