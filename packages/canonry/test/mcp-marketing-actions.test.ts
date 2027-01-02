import Fastify from 'fastify'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import { apiRoutes, hashApiKey } from '@canonry/canonry-api-routes'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, googleAdsConnections, projects } from '@canonry/canonry-db'
import { ApiClient } from '../src/client.js'
import { resolveEffectiveAuthorization } from '../src/mcp/cli.js'
import { createCanonryMcpServer } from '../src/mcp/server.js'

const now = '2026-12-01T12:00:00.000Z'
const project = 'harbor'
const write = 'google-marketing.write'
const live = 'google-marketing.read-live'
const account = {
  resourceName: 'customers/1234567890', customerId: '1234567890', parentCustomerId: null,
  descriptiveName: 'Harbor', currencyCode: 'USD', timeZone: 'America/New_York', manager: false,
  hidden: false, testAccount: true, level: 0, status: 'enabled' as const,
}

async function setup() {
  const db = createTestDatabase()
  const app = Fastify()
  onTestFinished(async () => { await app.close(); db.$client.close() })
  for (const name of [project, 'other']) {
    db.insert(projects).values({
      id: name, name, displayName: name, canonicalDomain: name + '.example',
      country: 'US', language: 'en', providers: ['openai'], createdAt: now, updatedAt: now,
    }).run()
  }
  db.insert(googleAdsConnections).values({ id: 'connection', projectId: project, createdAt: now, updatedAt: now }).run()
  const customers = vi.fn(async () => ({
    customers: [account], totalAccessible: 1, truncated: false,
    selection: { loginCustomerId: null, customerId: null, selectedAt: null }, fetchedAt: now,
  }))
  const sync = vi.fn()
  app.register(apiRoutes, {
    db, routePrefix: '/service/api/v1', onGoogleAdsSyncRequested: sync,
    googleMarketingCredentialStore: {
      get: () => ({ accessToken: 'private', scopes: ['adwords'], createdAt: now, updatedAt: now }),
      upsert: vi.fn(), delete: vi.fn(),
    },
    googleMarketingLiveReader: {
      listGoogleAdsCustomers: customers, listGtmAccounts: vi.fn(), listGtmContainers: vi.fn(), listGtmWorkspaces: vi.fn(),
    },
  })
  const url = await app.listen({ host: '127.0.0.1', port: 0 })
  async function connect(id: string, scopes: string[], projectId: string | null = null) {
    const key = 'cnry_marketing_' + id
    db.insert(apiKeys).values({
      id, name: id, keyHash: hashApiKey(key), keyPrefix: key.slice(0, 8), scopes, projectId, createdAt: now,
    }).run()
    const api = new ApiClient(url + '/service', key, { skipProbe: true })
    const auth = await resolveEffectiveAuthorization(api, 'all')
    expect(auth.credentialScopes).toEqual(scopes)
    const server = createCanonryMcpServer({
      ...auth, tiers: ['google-ads', 'conversion-tracking', 'monitoring'], clientFactory: () => api,
    })
    const client = new Client({ name: 'marketing-scope-test', version: '1' })
    const [local, remote] = InMemoryTransport.createLinkedPair()
    onTestFinished(async () => { await client.close(); await server.close() })
    await server.connect(remote)
    await client.connect(local)
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args })
    const unrelatedWrite = () => app.inject({
      method: 'POST', url: '/service/api/v1/projects/harbor/queries', headers: { authorization: 'Bearer ' + key },
      payload: { queries: ['Who offers same-day delivery?'] },
    })
    return { api, call, unrelatedWrite }
  }
  return { connect, customers, sync }
}

it('keeps project marketing writes separate from account discovery, other projects and general writes', async () => {
  const { connect, customers, sync } = await setup()
  const writer = await connect('writer', [write], project)
  const refused = await writer.unrelatedWrite()
  expect(refused.statusCode).toBe(403)
  expect(refused.json()).toMatchObject({ error: { code: 'FORBIDDEN', details: { reason: 'scope-not-granted' } } })
  const request = {
    name: 'Sale', eventName: 'purchase', googleAds: { customerId: account.customerId, conversionActionId: '231' },
    gtm: { accountId: '12', containerId: '34', tagId: '56' }, runtime: { productionHosts: ['https://Harbor.Example/checkout'] },
  }
  const create = 'canonry_conversion_tracking_contract_create'
  const unconfirmed = await writer.call(create, { project, request })
  expect(unconfirmed.structuredContent).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  const denied = await writer.call(create, { project: 'other', request, confirm: true })
  expect(denied.structuredContent).toMatchObject({ error: { code: 'FORBIDDEN', details: { httpStatus: 403 } } })
  const created = await writer.call(create, { project, request, confirm: true })
  expect(created.structuredContent).toMatchObject({
    id: expect.any(String), projectId: project, runtime: { productionHosts: ['harbor.example'], requireValue: true },
  })
  const contractId = String(created.structuredContent?.id)
  const changed = await writer.call('canonry_conversion_tracking_contract_update', {
    project, contractId, request: { ...request, name: 'Website sale' }, confirm: true,
  })
  expect(changed.structuredContent).toEqual(await writer.api.getConversionTrackingContract(project, contractId))
  expect(changed.structuredContent?.name).toBe('Website sale')
  const deleted = await writer.call('canonry_conversion_tracking_contract_delete', { project, contractId, confirm: true })
  expect(deleted.structuredContent).toEqual({ project, contractId, deleted: true })
  expect(await writer.api.listConversionTrackingContracts(project)).toEqual([])

  const selection = { customerId: '123-456-7890' }
  const selected = await writer.call('canonry_google_ads_select', { project, selection, confirm: true })
  expect(selected.structuredContent).toMatchObject({ connection: { selection: { customerId: account.customerId } } })
  for (const name of ['canonry_google_ads_customers', 'canonry_google_ads_sync']) {
    await expect(writer.call(name, { project })).rejects.toMatchObject({ code: -32602, message: 'Tool ' + name + ' not found' })
  }
  expect(customers).not.toHaveBeenCalled()
  expect(sync).not.toHaveBeenCalled()
  const full = await connect('full', ['*'], project)
  expect((await full.unrelatedWrite()).statusCode).toBe(200)
  const approved = await full.call('canonry_google_ads_select', { project, selection, confirm: true })
  expect(approved.isError).not.toBe(true)
  expect(sync).toHaveBeenCalledTimes(1)
})

it('allows narrow live customer discovery exactly once without granting general write or cross-project authority', async () => {
  const { connect, customers } = await setup()
  const reader = await connect('live', [live])
  const refused = await reader.unrelatedWrite()
  expect(refused.statusCode).toBe(403)
  expect(refused.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
  const response = await reader.call('canonry_google_ads_customers', { project })
  expect(response.structuredContent).toMatchObject({ customers: [account], truncated: false })
  const select = { project, selection: { customerId: account.customerId }, confirm: true }
  await expect(reader.call('canonry_google_ads_select', select)).rejects.toMatchObject({
    code: -32602, message: 'Tool canonry_google_ads_select not found',
  })
  const full = await connect('full', ['*'])
  expect((await full.unrelatedWrite()).statusCode).toBe(200)
  expect((await full.call('canonry_google_ads_select', select)).isError).not.toBe(true)
  const scoped = await connect('limited', [live], project)
  await expect(scoped.call('canonry_google_ads_customers', { project })).rejects.toMatchObject({
    code: -32602, message: 'Tool canonry_google_ads_customers not found',
  })
  await expect(scoped.api.listGoogleAdsCustomers(project)).rejects.toMatchObject({ code: 'FORBIDDEN', details: { httpStatus: 403 } })
  expect(customers).toHaveBeenCalledTimes(1)
})
