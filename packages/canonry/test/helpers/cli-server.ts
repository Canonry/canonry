import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest'
import { apiKeys, type DatabaseClient } from '@canonry/canonry-db'
import { createTestDatabase } from '../../../db/test/fixture.js'
import { ApiClient } from '../../src/client.js'
import type { CanonryConfig } from '../../src/config.js'
import { createServer, waitForServerRuntimeStartup } from '../../src/server.js'

type ServerContext = { db: DatabaseClient; client: ApiClient; dir: string }
type ServerOptions = Pick<CanonryConfig, 'providers' | 'publicUrl' | 'ga4'> & {
  isolated?: boolean
  persistConfig?: boolean
}

/**
 * One real listener per suite. Only for sequential CLI scenarios whose
 * mutable state lives on this connection. Config writes, background jobs
 * and separate readers need independent installations (isolated: true).
 */
export function startServer(
  seed: (context: ServerContext) => void | Promise<void>,
  { isolated = false, persistConfig = false, ...options }: ServerOptions = {},
) {
  const originalEnv = new Map<string, string | undefined>()
  let dir: string
  let db: DatabaseClient
  let app: Awaited<ReturnType<typeof createServer>>

  async function open() {
    for (const key of ['CANONRY_CONFIG_DIR', 'CANONRY_PORT', 'CANONRY_BASE_PATH', 'CANONRY_STORED_ONLY', 'CANONRY_TELEMETRY_DISABLED']) {
      originalEnv.set(key, process.env[key])
      delete process.env[key]
    }
    dir = mkdtempSync(join(tmpdir(), 'canonry-cli-'))
    process.env.CANONRY_CONFIG_DIR = dir
    process.env.CANONRY_TELEMETRY_DISABLED = '1'
    const database = join(dir, 'data.db')
    db = createTestDatabase(database)
    const apiKey = `cnry_${randomBytes(16).toString('hex')}`
    db.insert(apiKeys).values({
      id: randomUUID(), name: 'test', keyHash: createHash('sha256').update(apiKey).digest('hex'),
      keyPrefix: apiKey.slice(0, 8), createdAt: new Date().toISOString(),
    }).run()

    const config = { apiUrl: 'http://127.0.0.1:0', database, apiKey, ...options }
    const file = join(dir, 'config.yaml')
    writeFileSync(file, JSON.stringify(config))
    app = await createServer({ config, configPath: persistConfig ? file : undefined, db, logger: false })
    config.apiUrl = await app.listen({ host: '127.0.0.1', port: 0 })
    await waitForServerRuntimeStartup(app)
    writeFileSync(file, JSON.stringify(config))
    await seed({ db, client: new ApiClient(config.apiUrl, apiKey), dir })
  }

  async function close() {
    try {
      await app?.close()
    } finally {
      db?.$client.close()
      for (const [key, value] of originalEnv) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  }

  if (isolated) {
    beforeEach(open)
    afterEach(close)
  } else {
    beforeAll(open)
    beforeEach(() => { db.$client.exec('SAVEPOINT cli_case') })
    afterEach(() => { db.$client.exec('ROLLBACK TO cli_case; RELEASE cli_case') })
    afterAll(close)
  }
}
