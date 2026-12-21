import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { adsConnections, apiKeys, projects } from '@canonry/canonry-db'
import * as adsSync from '../src/ads-sync.js'
import type { CanonryConfig } from '../src/config.js'
import * as coverage from '../src/coverage-refresh.js'
import * as gscSync from '../src/gsc-sync.js'
import { RunCoordinator } from '../src/run-coordinator.js'
import { createServer } from '../src/server.js'

const API_KEY = 'cnry_synthetic_sync_claim_key'
const DOMAIN = 'example.test'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

/** A server whose GSC and OpenAI Ads syncs are admitted, with workers stubbed. */
async function host() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-sync-claim-server-'))
  const database = path.join(tmp, 'test.db')
  const db = createTestDatabase(database)
  const now = new Date().toISOString()
  db.insert(projects).values({ id: 'project', name: 'example', displayName: 'Example', canonicalDomain: DOMAIN, country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  db.insert(apiKeys).values({ id: 'key', name: 'test', keyHash: crypto.createHash('sha256').update(API_KEY).digest('hex'), keyPrefix: 'cnry_', scopes: ['*'], createdAt: now }).run()
  db.insert(adsConnections).values({ id: 'ads', projectId: 'project', adAccountId: 'acct_1', createdAt: now, updatedAt: now }).run()
  const config: CanonryConfig = {
    apiUrl: 'http://127.0.0.1:1', database, apiKey: API_KEY, providers: {},
    google: {
      clientId: 'client-id', clientSecret: 'client-secret',
      connections: [{ domain: DOMAIN, connectionType: 'gsc', propertyId: `sc-domain:${DOMAIN}`, createdAt: now, updatedAt: now }],
    },
  }
  fs.writeFileSync(path.join(tmp, 'config.yaml'), JSON.stringify(config))
  vi.stubEnv('CANONRY_CONFIG_DIR', tmp); vi.stubEnv('DO_NOT_TRACK', '1'); vi.stubEnv('CANONRY_DISABLE_UPDATE_CHECK', '1'); vi.stubEnv('CANONRY_AGENT_DISABLED', '1')
  const app = await createServer({ config, db, logger: false })
  const post = (url: string) => app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${API_KEY}` }, payload: {} })
  const close = async () => { await app.close(); db.$client.close(); fs.rmSync(tmp, { recursive: true, force: true }) }
  return { post, close }
}

/** Let the worker's promise chain run. */
async function settle() {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
}

it.each([
  ['ran', 1, true],
  ['did not run or was cancelled', 0, false],
] as const)('a GSC sync that %s starts %i coverage sweeps', async (_label, sweeps, ran) => {
  const worker = vi.spyOn(gscSync, 'executeGscSync').mockResolvedValue(ran)
  const sweep = vi.spyOn(coverage, 'maybeRefreshGscCoverage').mockResolvedValue(null)
  const server = await host()
  try {
    const response = await server.post('/api/v1/projects/example/google/gsc/sync')
    expect(response.statusCode, response.body).toBe(200)
    await settle()
    expect(worker).toHaveBeenCalledOnce()
    expect(sweep).toHaveBeenCalledTimes(sweeps)
  } finally { await server.close() }
})

it.each([
  ['ran', 1, true],
  ['did not run or was cancelled', 0, false],
] as const)('an OpenAI Ads sync that %s gets %i post-run passes', async (_label, passes, ran) => {
  const worker = vi.spyOn(adsSync, 'executeAdsSync').mockResolvedValue(ran)
  const postRun = vi.spyOn(RunCoordinator.prototype, 'onRunCompleted').mockResolvedValue(undefined)
  const server = await host()
  try {
    const response = await server.post('/api/v1/projects/example/ads/sync')
    expect(response.statusCode, response.body).toBe(200)
    const { runId } = response.json<{ runId: string }>()
    await settle()
    expect(worker).toHaveBeenCalledWith(expect.anything(), runId, 'project', expect.anything())
    expect(postRun).toHaveBeenCalledTimes(passes)
    if (passes) expect(postRun).toHaveBeenCalledWith(runId, 'project')
  } finally { await server.close() }
})
