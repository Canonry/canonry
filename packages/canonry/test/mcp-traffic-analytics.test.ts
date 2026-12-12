import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TRAFFIC_ANALYTICS_PERIOD_OPTIONS } from '@canonry/canonry-contracts'
import { ApiClient } from '../src/client.js'
import { createCanonryMcpServer } from '../src/mcp/server.js'
import { CANONRY_MCP_TOOLKITS } from '../src/mcp/toolkits.js'
import { TRAFFIC_ANALYTICS_FIXTURE } from './traffic-analytics-fixture.js'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(close => close()))
  vi.unstubAllGlobals()
})

async function connect(value: unknown = TRAFFIC_ANALYTICS_FIXTURE) {
  const requests: Request[] = []
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(input instanceof Request ? input : new Request(input, init))
    return new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetch)
  const server = createCanonryMcpServer({
    scope: 'read-only',
    tiers: ['core', 'traffic'],
    clientFactory: () => new ApiClient('https://canonry.test/canonry', 'cnry_read', { skipProbe: true }),
  })
  const client = new Client({ name: 'traffic-analytics-test', version: '1' }, { capabilities: {} })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  cleanups.push(async () => { await client.close(); await server.close() })
  return { client, requests, fetch }
}

describe('traffic analytics MCP transport', () => {
  it.each([undefined, 14] as const)('preserves complete API evidence over the read-only traffic catalog with period %s', async period => {
    const { client, requests } = await connect()
    const result = await client.callTool({ name: 'canonry_traffic_analytics', arguments: { project: 'advanced', ...(period !== undefined && { period }) } })
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toEqual(TRAFFIC_ANALYTICS_FIXTURE)
    const text = result.content.find(content => content.type === 'text')
    expect(JSON.parse(text!.text)).toEqual(TRAFFIC_ANALYTICS_FIXTURE)
    expect(requests).toHaveLength(1)
    const request = requests[0]!
    const url = new URL(request.url)
    expect(url.pathname).toBe('/canonry/api/v1/projects/advanced/traffic/analytics')
    expect(url.searchParams.get('period')).toBe(period === undefined ? null : String(period))
    expect(request.headers.get('authorization')).toBe('Bearer cnry_read')
    expect((await client.listTools()).tools.map(tool => tool.name)).not.toContain('canonry_report')
  })

  it('returns missing-source evidence unchanged', async () => {
    const { client } = await connect({ activity: null })
    const result = await client.callTool({ name: 'canonry_traffic_analytics', arguments: { project: 'simple' } })
    expect(result.structuredContent).toEqual({ activity: null })
  })

  it('rejects unsupported periods before any API request', async () => {
    const { client, fetch } = await connect()
    const result = await client.callTool({ name: 'canonry_traffic_analytics', arguments: { project: 'simple', period: 6 } })
    expect(result.isError).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('traffic analytics window wording', () => {
  /** The first list of two or more numbers in a description: "7, 14, or 30" or "7/14/30". */
  function listedWindows(text: string | undefined): number[] {
    const list = /\d+(?:(?:,\s*(?:or\s+)?|\s+or\s+|\/)\d+)+/.exec(text ?? '')
    return list ? list[0].split(/\D+/).map(Number) : []
  }

  // These descriptions are written by hand, so each is pinned to the window set
  // the route accepts: a new window has to reach every one of them.
  it('names exactly the windows the route accepts in every description an agent reads', async () => {
    const { client } = await connect()
    const tool = (await client.listTools()).tools.find(entry => entry.name === 'canonry_traffic_analytics')
    const period = (tool?.inputSchema.properties as Record<string, { description?: string }> | undefined)?.period
    const toolkit = CANONRY_MCP_TOOLKITS.find(entry => entry.name === 'traffic')
    const windows = [...TRAFFIC_ANALYTICS_PERIOD_OPTIONS]
    expect(listedWindows(tool?.description)).toEqual(windows)
    expect(listedWindows(period?.description)).toEqual(windows)
    expect(listedWindows(toolkit?.description)).toEqual(windows)
  })
})

describe('traffic events MCP kind filter', () => {
  it('passes a comma-separated kind list through to the API', async () => {
    const { client, requests } = await connect({ events: [] })
    const result = await client.callTool({ name: 'canonry_traffic_events', arguments: { project: 'simple', kind: 'ai-user-fetch,ai-referral,social-referral' } })
    expect(result.isError).not.toBe(true)
    expect(requests).toHaveLength(1)
    const url = new URL(requests[0]!.url)
    expect(url.pathname).toBe('/canonry/api/v1/projects/simple/traffic/events')
    expect(url.searchParams.get('kind')).toBe('ai-user-fetch,ai-referral,social-referral')
  })

  it('rejects a kind list with an unknown member before any API request', async () => {
    const { client, fetch } = await connect()
    const result = await client.callTool({ name: 'canonry_traffic_events', arguments: { project: 'simple', kind: 'crawler,bogus' } })
    expect(result.isError).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
  })
})
