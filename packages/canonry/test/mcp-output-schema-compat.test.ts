import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv'
import { McpServer } from '@modelcontextprotocol/server'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { googleConnectionTypeSchema } from '@canonry/canonry-contracts'
import type { ApiClient } from '../src/client.js'
import { createCanonryMcpServer } from '../src/mcp/server.js'
import { mcpOutputSchema } from '../src/mcp/schema.js'

// A stdio MCP server lives as long as the agent session, often for days, while
// the engine it calls is upgraded underneath it. Tool results pass through as
// the API sent them, and the client checks them against the output schema the
// server advertised when it started. A field added by a newer engine must not
// turn a call that worked, writes included, into a client-side failure.

/** The client's exact message for a response that fits neither the success shape nor the error envelope. */
function mismatch(successError: string, topLevelKeys: number): string {
  const envelope = ['data must have required property \'error\'', ...Array<string>(topLevelKeys).fill('data must NOT have additional properties')]
  return [successError, ...envelope, 'data must match a schema in anyOf'].join(', ')
}

const HAND_OFF = {
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture-client&state=fixture-state',
  redirectUri: 'https://canonry.example/api/v1/google/callback',
}

const CONNECTION = {
  id: 'harborline.example:gsc',
  domain: 'harborline.example',
  connectionType: 'gsc',
  propertyId: 'sc-domain:harborline.example',
  sitemapUrl: null,
  grantId: '4f1c2b8e-6a0d-4c3e-9b7a-2d5e8f1a3c6b',
  scopes: ['https://www.googleapis.com/auth/indexing', 'https://www.googleapis.com/auth/webmasters'],
  createdAt: '2026-12-10T02:19:45.240Z',
  updatedAt: '2026-12-10T02:45:12.031Z',
}

// Google lists domain and URL-prefix properties, and creator profiles with
// the platform and handle Canonry reads from them.
const SITES = [
  { siteUrl: 'https://www.harborline.example/', permissionLevel: 'siteFullUser' },
  { siteUrl: 'sc-creator-profile:twitter.com/harborline', permissionLevel: 'siteOwner', platformProperty: { platform: 'x', handle: 'harborline' } },
  { siteUrl: 'sc-domain:harborline.example', permissionLevel: 'siteOwner' },
  { siteUrl: 'sc-domain:harborline-archive.example', permissionLevel: 'siteRestrictedUser' },
]

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  await Promise.allSettled(cleanups.splice(0).map(close => close()))
})

async function connect(server: McpServer): Promise<Client> {
  const client = new Client({ name: 'output-schema-compat', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  cleanups.push(() => client.close(), () => server.close())
  await client.listTools()
  return client
}

/** The real Canonry server and tool registry over a stub API that answers as a newer engine would. */
async function canonry(responses: { properties?: unknown; setProperty?: unknown; connect?: unknown }): Promise<Client> {
  const api = {
    googleProperties: async () => responses.properties,
    googleSetProperty: async () => responses.setProperty,
    googleConnect: async () => responses.connect,
  } as unknown as ApiClient
  return connect(createCanonryMcpServer({ eager: true, clientFactory: () => api }))
}

describe('advertised MCP output schemas and newer engines', () => {
  it('accepts a field the release does not declare, on a read and on a write', async () => {
    const sites = [...SITES.slice(0, 3), { ...SITES[3], ownershipVerifiedAt: '2026-12-09T18:00:00.000Z' }]
    const connection = { ...CONNECTION, lastSyncedAt: null }
    const client = await canonry({ properties: { sites }, setProperty: connection })

    const listed = await client.callTool({ name: 'canonry_gsc_properties', arguments: { project: 'harborline' } })
    const saved = await client.callTool({ name: 'canonry_gsc_set_property', arguments: { project: 'harborline', siteUrl: 'sc-domain:harborline.example' } })

    expect(listed.isError).not.toBe(true)
    expect(listed.structuredContent).toEqual({ sites })
    expect(saved.isError).not.toBe(true)
    expect(saved.structuredContent).toEqual(connection)
  })

  it('accepts a write result without a defaulted field, as an older engine sends it', async () => {
    // The output form requires `scopes` because it has a default; an older engine may omit it.
    const { scopes: _scopes, ...connection } = CONNECTION
    const client = await canonry({ setProperty: connection })

    const saved = await client.callTool({ name: 'canonry_gsc_set_property', arguments: { project: 'harborline', siteUrl: 'sc-domain:harborline.example' } })

    expect(saved.isError).not.toBe(true)
    expect(saved.structuredContent).toEqual(connection)
  })

  it('replays 9 December: a server built with the 6 December schemas accepts grantId and platformProperty', async () => {
    // Verbatim from the release before #1683, which added both fields.
    const connectionBefore = z.object({
      id: z.string(),
      domain: z.string(),
      connectionType: googleConnectionTypeSchema,
      propertyId: z.string().nullable().optional(),
      sitemapUrl: z.string().nullable().optional(),
      scopes: z.array(z.string()).default([]),
      createdAt: z.string(),
      updatedAt: z.string(),
    })
    const sitesBefore = z.object({ sites: z.array(z.object({ siteUrl: z.string(), permissionLevel: z.string() })).default([]) })
    const server = new McpServer({ name: 'canonry', version: '7.138.0' })
    server.registerTool('set_property', { inputSchema: z.object({}), outputSchema: mcpOutputSchema(connectionBefore) },
      async () => ({ content: [{ type: 'text', text: JSON.stringify(CONNECTION) }], structuredContent: CONNECTION }))
    server.registerTool('properties', { inputSchema: z.object({}), outputSchema: mcpOutputSchema(sitesBefore) },
      async () => ({ content: [{ type: 'text', text: JSON.stringify({ sites: SITES }) }], structuredContent: { sites: SITES } }))
    const client = await connect(server)

    expect((await client.callTool({ name: 'set_property', arguments: {} })).structuredContent).toEqual(CONNECTION)
    expect((await client.callTool({ name: 'properties', arguments: {} })).structuredContent).toEqual({ sites: SITES })
  })

  it('advertises schemas that admit new fields, still type declared ones and keep strict responses closed', async () => {
    const { tools } = await (await canonry({})).listTools()
    // The validator the client itself runs on structured content.
    const advertised = (name: string) => new AjvJsonSchemaValidator().getValidator(tools.find(tool => tool.name === name)!.outputSchema!)
    const properties = advertised('canonry_gsc_properties')
    const handOff = advertised('canonry_gsc_connect')

    expect(properties({ sites: [...SITES, { ...SITES[2], ownershipVerifiedAt: '2026-12-09T18:00:00.000Z' }] }).valid).toBe(true)
    expect(properties({ sites: SITES.map((site, index) => index === 2 ? { ...site, permissionLevel: 7 } : site) }).errorMessage)
      .toBe(mismatch('data/sites/2/permissionLevel must be string', 1))
    expect(handOff(HAND_OFF).valid).toBe(true)
    expect(handOff({ ...HAND_OFF, accessToken: 'ya29.fixture-only' }).errorMessage)
      .toBe(mismatch('data must NOT have additional properties', 3))
  })

  it('still refuses, on the server, a strict response with an extra key', async () => {
    const control = await canonry({ connect: HAND_OFF })
    expect((await control.callTool({ name: 'canonry_gsc_connect', arguments: { project: 'harborline' } })).structuredContent).toEqual(HAND_OFF)

    const leaky = await canonry({ connect: { ...HAND_OFF, accessToken: 'ya29.fixture-only' } })
    expect(await leaky.callTool({ name: 'canonry_gsc_connect', arguments: { project: 'harborline' } })).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'Output validation error: Invalid structured content for tool canonry_gsc_connect: Expected the declared success response or a Canonry error envelope.' }],
    })
  })
})
