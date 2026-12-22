import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { fauxAssistantMessage } from '@earendil-works/pi-ai'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import { registerAeroFaux } from './helpers/aero-faux.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys,
  backlinkDomains,
  ccReleaseSyncs,
  createClient,
  projects,
  runs,
} from '@canonry/canonry-db'
import { CcReleaseSyncStatuses, RunKinds, RunStatuses } from '@canonry/canonry-contracts'
import { createServer, waitForServerRuntimeStartup } from '../src/server.js'
import { loadConfigRaw, saveConfig } from '../src/config.js'
import { fetchAndParseSitemap } from '../src/sitemap-parser.js'
import { executeBacklinkExtract } from '../src/backlink-extract.js'
import { SessionRegistry } from '../src/agent/session-registry.js'
import { AeroToolScopes } from '../src/agent/tools.js'
import { AERO_EXCLUDED_MCP_TOOLS } from '../src/agent/mcp-to-agent-tool.js'
import { canonryMcpTools } from '../src/mcp/tool-registry.js'
import type { ApiClient } from '../src/client.js'

const tempDirs: string[] = []
const servers: http.Server[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!
    await new Promise<void>(resolve => srv.close(() => resolve()))
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('P0 security and scalability regressions (canonry + db)', () => {
  it('P2/P6: createClient rejects postgresql:// URLs and configures SQLite WAL/NORMAL pragmas', () => {
    expect(() => createClient('postgresql://aeo:aeo@postgres:5432/aeo_platform')).toThrow(/PostgreSQL/i)
    expect(() => createClient('postgres://user:pass@host/db')).toThrow(/PostgreSQL/i)

    const dir = makeTempDir('canonry-p0-db-')
    const dbPath = path.join(dir, 'data.db')
    const db = createClient(dbPath)
    try {
      expect(db.$client.pragma('journal_mode', { simple: true })).toBe('wal')
      expect(db.$client.pragma('synchronous', { simple: true })).toBe(1) // NORMAL
      expect(db.$client.pragma('temp_store', { simple: true })).toBe(2) // MEMORY
      expect(db.$client.pragma('cache_size', { simple: true })).toBe(-64000)
      expect(db.$client.pragma('mmap_size', { simple: true })).toBe(268435456)
      const mode = fs.statSync(dbPath).mode & 0o777
      expect(mode).toBe(0o600)
    } finally {
      db.$client.close()
    }
  })

  it('S10: DELETE /session requires same-origin, POST /session rate-limits failures, and legacy SHA-256 rehash persists on disk', async () => {
    const dir = makeTempDir('canonry-p0-s10-')
    const dbPath = path.join(dir, 'data.db')
    const configPath = path.join(dir, 'config.yaml')
    const db = createTestDatabase(dbPath)

    const rootRaw = `cnry_${crypto.randomBytes(16).toString('hex')}`
    db.insert(apiKeys).values({
      id: crypto.randomUUID(),
      name: 'default',
      keyHash: crypto.createHash('sha256').update(rootRaw).digest('hex'),
      keyPrefix: rootRaw.slice(0, 9),
      scopes: ['*'],
      createdAt: new Date().toISOString(),
    }).run()

    const password = 'legacy-secret-password'
    const legacySha256 = crypto.createHash('sha256').update(password).digest('hex')
    const config = {
      apiUrl: 'http://127.0.0.1:4100',
      database: dbPath,
      apiKey: rootRaw,
      dashboardPasswordHash: legacySha256,
      providers: {},
    }
    saveConfig(config, configPath)

    const app = await createServer({
      config: config as Parameters<typeof createServer>[0]['config'],
      db,
      logger: false,
      configPath,
    })

    try {
      // 1. Legacy SHA-256 login transparently rehashes asynchronously and writes scrypt to disk.
      const loginOk = await app.inject({
        method: 'POST',
        url: '/api/v1/session',
        payload: { password },
      })
      expect(loginOk.statusCode).toBe(200)
      const cookie = String(loginOk.headers['set-cookie']).split(';')[0]!
      const persisted = loadConfigRaw(configPath)
      expect(persisted?.dashboardPasswordHash).toMatch(/^scrypt\$1\$/)

      // 2. DELETE /session rejects missing or foreign Origin (CSRF defense) and accepts same-origin.
      const logoutNoOrigin = await app.inject({
        method: 'DELETE',
        url: '/api/v1/session',
        headers: { cookie },
      })
      expect(logoutNoOrigin.statusCode).toBe(403)

      const logoutEvilOrigin = await app.inject({
        method: 'DELETE',
        url: '/api/v1/session',
        headers: { cookie, host: 'localhost:4100', origin: 'https://evil.example' },
      })
      expect(logoutEvilOrigin.statusCode).toBe(403)

      const logoutSameOrigin = await app.inject({
        method: 'DELETE',
        url: '/api/v1/session',
        headers: { cookie, host: 'localhost:4100', origin: 'http://localhost:4100' },
      })
      expect(logoutSameOrigin.statusCode).toBe(204)

      // 3. Repeated bad logins trigger 429 rate limiting after 10 failures.
      for (let i = 0; i < 10; i++) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/session',
          payload: { password: 'wrong-password' },
        })
        expect(res.statusCode).toBe(401)
      }
      const blocked = await app.inject({
        method: 'POST',
        url: '/api/v1/session',
        payload: { password },
      })
      expect(blocked.statusCode).toBe(429)
      expect(blocked.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } })
    } finally {
      await app.close()
      db.$client.close()
    }
  })

  it('S4: Aero drainNow forces read-only scope even after a prior interactive session used scope all', async () => {
    const dir = makeTempDir('canonry-p0-aero-')
    const db = createTestDatabase(path.join(dir, 'data.db'))
    const now = new Date().toISOString()
    const projectId = crypto.randomUUID()
    db.insert(projects).values({
      id: projectId,
      name: 'demo',
      displayName: 'Demo',
      canonicalDomain: 'demo.example',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()

    const faux = registerAeroFaux({ api: 'p0-drain-faux', models: [{ id: 'faux-model' }] })
    const stubClient = {} as unknown as ApiClient
    const registry = new SessionRegistry({
      db,
      client: stubClient,
      config: {
        apiUrl: 'http://localhost:4100',
        database: path.join(dir, 'data.db'),
        apiKey: 'cnry_root',
        providers: { openai: { apiKey: 'test-key' } },
      },
      proactive: true,
    })

    try {
      // Simulate an administrator having previously run an interactive 'all' turn.
      const agent = registry.getOrCreate('demo', { toolScope: AeroToolScopes.all })
      agent.state.model = faux.getModel()
      faux.setResponses([fauxAssistantMessage('Done.')])

      // Queue an unattended proactive follow-up and drain it: must downgrade to read-only.
      registry.queueFollowUp('demo', {
        role: 'user',
        content: '[system] run.completed',
        timestamp: Date.now(),
      } as unknown as AgentMessage)
      await registry.drainNow('demo')

      const writeTools = new Set(
        canonryMcpTools
          .filter(t => t.access === 'write' && !AERO_EXCLUDED_MCP_TOOLS.has(t.name))
          .map(t => t.name),
      )
      const activeWriteTools = agent.state.tools.filter(t => writeTools.has(t.name))
      expect(activeWriteTools).toEqual([])
    } finally {
      faux.unregister()
      db.$client.close()
    }
  })

  it('S8: sitemap-parser rejects gzip bombs exceeding the 10 MiB decompressed cap', async () => {
    const srv = http.createServer((req, res) => {
      if (req.url === '/gzip-bomb.xml.gz') {
        const bomb = gzipSync(Buffer.alloc(12 * 1024 * 1024, 'a'))
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
        res.end(bomb)
        return
      }
      res.writeHead(404)
      res.end()
    })
    servers.push(srv)
    const port = await new Promise<number>(resolve => {
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        resolve(typeof addr === 'object' && addr ? addr.port : 0)
      })
    })

    await expect(fetchAndParseSitemap(`http://127.0.0.1:${port}/gzip-bomb.xml.gz`, `http://127.0.0.1:${port}`)).rejects.toThrow(/length|limit|buffer/i)
  })

  it('P1: executeBacklinkExtract chunks >4,500 linking domains without hitting SQLITE_MAX_VARIABLE_NUMBER', async () => {
    const dir = makeTempDir('canonry-p0-backlinks-')
    const db = createTestDatabase(path.join(dir, 'data.db'))
    const now = new Date().toISOString()

    const projectId = crypto.randomUUID()
    const syncId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const vertexPath = path.join(dir, 'v.txt.gz')
    const edgesPath = path.join(dir, 'e.txt.gz')
    fs.writeFileSync(vertexPath, '')
    fs.writeFileSync(edgesPath, '')

    db.insert(projects).values({
      id: projectId,
      name: 'big-backlinks',
      displayName: 'Big Backlinks',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()
    db.insert(ccReleaseSyncs).values({
      id: syncId,
      release: 'cc-main-2026-jan-feb-mar',
      status: CcReleaseSyncStatuses.ready,
      vertexPath,
      edgesPath,
      createdAt: now,
      updatedAt: now,
    }).run()
    db.insert(runs).values({
      id: runId,
      projectId,
      kind: RunKinds['backlinks-sync'],
      status: RunStatuses.running,
      trigger: 'manual',
      startedAt: now,
      createdAt: now,
    }).run()

    const largeRowSet = Array.from({ length: 4_500 }, (_, i) => ({
      targetDomain: 'example.com',
      linkingDomain: `referrer-${i}.example`,
      numHosts: (i % 5) + 1,
    }))

    try {
      await executeBacklinkExtract(db, runId, projectId, {
        release: 'cc-main-2026-jan-feb-mar',
        deps: {
          queryBacklinks: vi.fn(async () => largeRowSet),
          loadDuckdb: () => ({} as never),
        },
      })
      const persisted = db.select().from(backlinkDomains).where(eq(backlinkDomains.projectId, projectId)).all()
      expect(persisted).toHaveLength(4_500)
    } finally {
      db.$client.close()
    }
  })

  it('P7: recoverStaleRuns does not fail active runs when a second server fails to bind with EADDRINUSE', async () => {
    const dir = makeTempDir('canonry-p0-p7-')
    const dbPath = path.join(dir, 'data.db')
    const db = createTestDatabase(dbPath)
    const now = new Date().toISOString()

    const projectId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    db.insert(projects).values({
      id: projectId,
      name: 'live-proj',
      displayName: 'Live Proj',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()

    const app1 = await createServer({
      config: { apiUrl: 'http://127.0.0.1:0', database: dbPath, providers: {} } as Parameters<typeof createServer>[0]['config'],
      db,
      logger: false,
    })
    await app1.listen({ host: '127.0.0.1', port: 0 })
    await waitForServerRuntimeStartup(app1)
    const addr = app1.server.address()
    const boundPort = typeof addr === 'object' && addr ? addr.port : 0

    // Simulate an active run in progress on the live server.
    db.insert(runs).values({
      id: runId,
      projectId,
      kind: RunKinds['answer-visibility'],
      status: RunStatuses.running,
      trigger: 'manual',
      startedAt: now,
      createdAt: now,
    }).run()

    const app2 = await createServer({
      config: { apiUrl: `http://127.0.0.1:${boundPort}`, database: dbPath, providers: {} } as Parameters<typeof createServer>[0]['config'],
      db,
      logger: false,
    })

    try {
      await expect(app2.listen({ host: '127.0.0.1', port: boundPort })).rejects.toThrow(/EADDRINUSE/)
      // The live server's active run must remain running!
      const liveRun = db.select().from(runs).where(eq(runs.id, runId)).get()
      expect(liveRun?.status).toBe(RunStatuses.running)
    } finally {
      await app2.close()
      await app1.close()
      db.$client.close()
    }
  })
})
