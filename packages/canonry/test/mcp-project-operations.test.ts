import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { apiRoutes, hashApiKey } from '@canonry/canonry-api-routes'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, projects, queries, runs } from '@canonry/canonry-db'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createCanonryMcpServer } from '../src/mcp/server.js'
import { invokeCli } from './cli-test-utils.js'

async function startProjectApi() {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'canonry-project-tools-'))
  const database = path.join(directory, 'projects.db')
  const db = createTestDatabase(database)
  const app = Fastify()
  onTestFinished(async () => {
    await app.close()
    db.$client.close()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  })
  const apiKey = 'cnry_project_parity'
  const createdAt = '2026-10-01T00:00:00.000Z'
  db.insert(apiKeys).values({
    id: 'owner', name: 'Owner', keyHash: hashApiKey(apiKey), keyPrefix: apiKey.slice(0, 8), scopes: ['*'], createdAt,
  }).run()
  for (const name of ['acme', 'sibling']) {
    db.insert(projects).values({
      id: name, name, displayName: name, canonicalDomain: name + '.example', providers: ['gemini'],
      country: 'US', language: 'en', createdAt, updatedAt: createdAt,
    }).run()
    db.insert(queries).values({ id: name + '-query', projectId: name, query: 'Which payroll systems support contractors?', createdAt }).run()
  }
  app.register(apiRoutes, { db, routePrefix: '/canonry/api/v1' })
  const apiUrl = await app.listen({ host: '127.0.0.1', port: 0 })
  writeFileSync(path.join(directory, 'config.yaml'), JSON.stringify({ apiUrl, apiKey, database, providers: {}, basePath: '/canonry/' }))
  vi.stubEnv('CANONRY_CONFIG_DIR', directory)
  vi.stubEnv('CANONRY_BASE_PATH', '/canonry/')
  vi.stubEnv('CANONRY_PORT', '')
  vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')
  vi.stubEnv('CANONRY_DISABLE_UPDATE_CHECK', '1')
  const server = createCanonryMcpServer({ eager: true, credentialScopes: ['*'] })
  const mcp = new Client({ name: 'project-operations', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  onTestFinished(async () => { await mcp.close(); await server.close() })
  await server.connect(serverTransport)
  await mcp.connect(clientTransport)
  return {
    db,
    call: async (name: string, args: Record<string, unknown>) => (await mcp.callTool({ name, arguments: args })).structuredContent,
    cli: (...args: string[]) => invokeCli([...args, '--format', 'json']),
  }
}

it('preserves project identity on create-only collisions and rejects unconfirmed or misdirected deletes', async () => {
  const { db, call, cli } = await startProjectApi()
  const request = { name: 'Third', displayName: 'Third', canonicalDomain: 'third.example', country: 'US', language: 'en' }
  expect(await call('canonry_project_create', { request })).toMatchObject({ name: 'third' })
  const collision = await cli('project', 'create', 'third', '--domain', 'different.example', '--create-only')
  expect(JSON.parse(collision.stderr).error.code).toBe('ALREADY_EXISTS')
  expect(await call('canonry_project_create', { request })).toMatchObject({ error: { code: 'ALREADY_EXISTS' } })
  expect(await call('canonry_project_delete', { project: 'third', confirmProject: 'acme' })).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  expect(await call('canonry_query_remove_by_id', { project: 'acme', id: '..' })).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  expect(await call('canonry_query_remove_by_id', { project: 'acme', id: 'sibling-query' })).toMatchObject({ error: { code: 'NOT_FOUND' } })
  expect(await call('canonry_query_remove_by_id', { project: 'acme', id: 'acme-query' })).toEqual({ ok: true })
  expect(db.select().from(queries).all().map(row => row.id)).toEqual(['sibling-query'])
  expect(db.select().from(projects).all().find(row => row.name === 'third')?.canonicalDomain).toBe('third.example')
  expect(await call('canonry_project_delete', { project: 'third', confirmProject: 'third' })).toEqual({ ok: true })
  expect(db.select().from(projects).all().map(row => row.name).sort()).toEqual(['acme', 'sibling'])
})

it('requires explicit batch approval and retains mixed launch outcomes without duplicating active runs', async () => {
  const { db, call, cli } = await startProjectApi()
  const missing = await cli('run', 'trigger-all')
  expect(JSON.parse(missing.stderr).error.code).toBe('CLI_USAGE_ERROR')
  expect(await call('canonry_runs_trigger_all', {})).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  for (const providers of [[], ['  '], ['gemini', ' ']]) {
    expect(await call('canonry_runs_trigger_all', { confirm: true, request: { providers } }))
      .toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  }
  expect(db.select().from(runs).all()).toEqual([])
  db.insert(runs).values({
    id: 'busy', projectId: 'sibling', kind: 'answer-visibility', trigger: 'manual', status: 'running', createdAt: new Date().toISOString(),
  }).run()
  const admission = await cli('run', 'admission', 'acme', '--selection', 'manual')
  expect(admission.exitCode, admission.stderr).toBeUndefined()
  expect(await call('canonry_run_admission', { project: 'acme', selection: 'manual' })).toEqual(JSON.parse(admission.stdout))
  const launch = await call('canonry_runs_trigger_all', { confirm: true, request: { providers: ['gemini'] } })
  expect(launch?.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ projectName: 'sibling', status: 'conflict', error: 'run_in_progress' }),
    expect.objectContaining({ projectName: 'acme', status: 'queued', id: expect.any(String) }),
  ]))
  const repeated = await cli('run', 'trigger-all', '--confirm')
  expect(JSON.parse(repeated.stderr).error.code).toBe('RUNS_NOT_STARTED')
  expect(JSON.parse(repeated.stdout)).toEqual([
    expect.objectContaining({ status: 'conflict' }), expect.objectContaining({ status: 'conflict' }),
  ])
  expect(db.select().from(runs).all().map(row => row.projectId).sort()).toEqual(['acme', 'sibling'])
})
