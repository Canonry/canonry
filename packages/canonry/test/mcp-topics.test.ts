import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canonicalMeasurementPlanV2Json, QUERY_TOPIC_SORT_ORDER_MAX } from '@canonry/canonry-contracts'
import { apiRoutes } from '@canonry/canonry-api-routes'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, measurementPlans, measurementPlanVersions, projects, queries, querySnapshots, runs } from '@canonry/canonry-db'
import { measurementPlanV2Fixture } from '../../api-routes/test/measurement-plan-v2-fixture.js'
import { ApiClient } from '../src/client.js'
import { createCanonryMcpServer } from '../src/mcp/server.js'

// The topic tools, and the topic parameters of the two topic reads, run
// through the MCP server against a real API: each returns what the API
// returns, and refuses what the API refuses.

const NOW = '2026-10-05T12:00:00.000Z'
const WHITENING = 'teeth whitening cost'
const EMERGENCY = 'emergency dentist'
const cleanups: Array<() => Promise<void>> = []
let directory: string
let origin: string
let keys: Record<'root' | 'reader', string>

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-mcp-topics-'))
  vi.stubEnv('CANONRY_CONFIG_DIR', directory)
  vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')
  const db = createTestDatabase(path.join(directory, 'test.db'))
  for (const name of ['simple', 'advanced']) {
    db.insert(projects).values({ id: name, name, displayName: 'Harbor Dental', canonicalDomain: 'harbor-dental.example',
      country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW }).run()
  }
  for (const query of [WHITENING, EMERGENCY]) {
    db.insert(queries).values({ id: query, projectId: 'simple', query, createdAt: NOW }).run()
  }
  // One sweep: the whitening answer names the brand and cites it; the emergency one does neither.
  db.insert(runs).values({ id: 'sweep', projectId: 'simple', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW, finishedAt: NOW }).run()
  db.insert(querySnapshots).values([
    { id: 'a-whitening', runId: 'sweep', queryId: WHITENING, queryText: WHITENING, provider: 'openai', citationState: 'cited',
      answerMentioned: true, answerText: 'Harbor Dental lists its whitening prices.', citedDomains: ['harbor-dental.example'], createdAt: NOW },
    { id: 'a-emergency', runId: 'sweep', queryId: EMERGENCY, queryText: EMERGENCY, provider: 'openai', citationState: 'not-cited',
      answerMentioned: false, answerText: 'Call the nearest clinic.', citedDomains: [], createdAt: NOW },
  ]).run()
  const plan = measurementPlanV2Fixture()
  db.insert(measurementPlanVersions).values({ id: 'advanced-version', projectId: 'advanced', revision: 1,
    canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum: '1'.repeat(64), schemaVersion: 2,
    compiledChecksum: plan.compiledChecksum, createdAt: NOW }).run()
  db.insert(measurementPlans).values({ projectId: 'advanced', activeVersionId: 'advanced-version', createdAt: NOW, updatedAt: NOW }).run()
  keys = { root: '', reader: '' }
  for (const [name, scopes] of [['root', ['*']], ['reader', ['read']]] as const) {
    const key = `cnry_${crypto.randomBytes(16).toString('hex')}`
    keys[name] = key
    db.insert(apiKeys).values({ id: name, name, keyHash: crypto.createHash('sha256').update(key).digest('hex'),
      keyPrefix: key.slice(0, 9), scopes: [...scopes], createdAt: NOW }).run()
  }
  const app = Fastify()
  app.register(apiRoutes, { db })
  cleanups.push(async () => { await app.close(); db.$client.close() })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const address = app.server.address()
  if (!address || typeof address === 'string') throw new Error('Expected a loopback listener')
  origin = `http://127.0.0.1:${address.port}`
})

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close()
  vi.unstubAllEnvs()
  if (directory) fs.rmSync(directory, { recursive: true, force: true })
})

const api = (key = keys.root) => new ApiClient(origin, key, { skipProbe: true })

async function connect(key: string, scope: 'read-write' | 'read-only' = 'read-write') {
  const server = createCanonryMcpServer({ scope, tiers: ['core', 'setup', 'monitoring'], clientFactory: () => api(key) })
  const client = new Client({ name: 'mcp-topics-test', version: '1' }, { capabilities: {} })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  cleanups.push(async () => { await client.close(); await server.close() })
  return client
}

async function call(mcp: Client, name: string, args: Record<string, unknown>) {
  const result = await mcp.callTool({ name, arguments: args })
  return { isError: result.isError === true, content: result.structuredContent as Record<string, unknown> }
}

describe('topic MCP tools at runtime', () => {
  it('creates, assigns, reorders, reads by topic and deletes, each returning what the API returns', async () => {
    const mcp = await connect(keys.root)
    const created = await call(mcp, 'canonry_topics_create', { project: 'simple', name: 'Cosmetic', description: 'Whitening and veneers' })
    expect(created.isError).toBe(false)
    expect(created.content).toMatchObject({ name: 'Cosmetic', description: 'Whitening and veneers', sortOrder: 0, queries: [] })

    // Matched by text, case ignored; the second call finds it already there.
    const assigned = await call(mcp, 'canonry_topics_assign', { project: 'simple', topic: 'cosmetic', queries: ['Teeth Whitening Cost'] })
    expect(assigned.content).toEqual({ project: 'simple', topic: { id: created.content.id, name: 'Cosmetic' }, changed: [{ query: WHITENING, from: null }], unchanged: [] })
    const again = await call(mcp, 'canonry_topics_assign', { project: 'simple', topic: 'Cosmetic', queries: [WHITENING] })
    expect(again.content).toMatchObject({ changed: [], unchanged: [WHITENING] })

    const updated = await call(mcp, 'canonry_topics_update', { project: 'simple', topic: 'Cosmetic', sortOrder: 4 })
    expect(updated.content).toMatchObject({ name: 'Cosmetic', sortOrder: 4, queries: [WHITENING] })

    const listed = await call(mcp, 'canonry_topics_list', { project: 'simple' })
    expect(listed.content).toEqual(await api().listQueryTopics('simple'))
    expect(listed.content).toMatchObject({ topics: [{ name: 'Cosmetic', queries: [WHITENING] }], unassigned: [EMERGENCY] })

    const stats = await call(mcp, 'canonry_visibility_stats', { project: 'simple', groupBy: 'topic' })
    expect(stats.content).toEqual(await api().getVisibilityStats('simple', { groupBy: 'topic' }))
    const rows = (stats.content.byTopic as { rows: Array<Record<string, unknown>> }).rows
    expect(rows.map(row => [row.name, row.total, row.mentioned, row.cited])).toEqual([['Cosmetic', 1, 1, 1], ['Unassigned', 1, 0, 0]])

    const trend = await call(mcp, 'canonry_analytics_metrics', { project: 'simple', topic: 'Cosmetic' })
    expect(trend.content).toEqual(await api().getAnalyticsMetrics('simple', undefined, undefined, 'Cosmetic'))
    expect(trend.content).toMatchObject({ topic: { name: 'Cosmetic', membership: 'current' }, overall: { total: 1, mentionedCount: 1, cited: 1 } })

    const deleted = await call(mcp, 'canonry_topics_delete', { project: 'simple', topic: 'Cosmetic' })
    expect(deleted.content).toEqual({ project: 'simple', deleted: { id: created.content.id, name: 'Cosmetic' }, unassigned: [WHITENING] })
    expect(await api().listQueryTopics('simple')).toMatchObject({ topics: [], unassigned: [EMERGENCY, WHITENING] })
  })

  it('refuses what the API refuses, and changes nothing', async () => {
    const mcp = await connect(keys.root)
    await call(mcp, 'canonry_topics_create', { project: 'simple', name: 'Cosmetic' })
    const before = await api().listQueryTopics('simple')

    expect((await call(mcp, 'canonry_topics_update', { project: 'simple', topic: 'Cosmetic', sortOrder: QUERY_TOPIC_SORT_ORDER_MAX + 1 })).isError).toBe(true)
    const untracked = await call(mcp, 'canonry_topics_assign', { project: 'simple', topic: 'Cosmetic', queries: ['dental implants price'] })
    expect(untracked).toMatchObject({ isError: true, content: { error: { code: 'VALIDATION_ERROR' } } })
    const missing = await call(mcp, 'canonry_visibility_stats', { project: 'simple', topic: 'Orthodontics' })
    expect(missing).toMatchObject({ isError: true, content: { error: { code: 'NOT_FOUND' } } })
    expect(await api().listQueryTopics('simple')).toEqual(before)
  })

  it('lists and deletes on an Advanced portfolio, and refuses the Simple-only writes and reads there', async () => {
    const mcp = await connect(keys.root)
    const listed = await call(mcp, 'canonry_topics_list', { project: 'advanced' })
    expect(listed.isError).toBe(false)
    expect(listed.content).toEqual(await api().listQueryTopics('advanced'))
    expect(listed.content).toMatchObject({ project: 'advanced', topics: [] })
    for (const [name, args] of [
      ['canonry_topics_create', { name: 'Cosmetic' }],
      ['canonry_visibility_stats', { groupBy: 'topic' }],
      ['canonry_analytics_metrics', { topic: 'Unassigned' }],
    ] as const) {
      const refused = await call(mcp, name, { project: 'advanced', ...args })
      expect(refused, name).toMatchObject({ isError: true, content: { error: { code: 'VALIDATION_ERROR' } } })
    }
  })

  it('gives a read-only key the topic reads and none of the writes', async () => {
    const mcp = await connect(keys.reader, 'read-only')
    const names = (await mcp.listTools()).tools.map(tool => tool.name)
    expect(names).toEqual(expect.arrayContaining(['canonry_topics_list', 'canonry_visibility_stats', 'canonry_analytics_metrics']))
    for (const write of ['canonry_topics_create', 'canonry_topics_update', 'canonry_topics_delete', 'canonry_topics_assign']) {
      expect(names).not.toContain(write)
    }
    expect((await call(mcp, 'canonry_topics_list', { project: 'simple' })).content).toEqual(await api().listQueryTopics('simple'))
    await expect(api(keys.reader).createQueryTopic('simple', { name: 'Cosmetic' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })
})
