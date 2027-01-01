import { beforeEach, afterEach } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, type DatabaseClient } from '@canonry/canonry-db'
import { createServer } from '../src/server.js'
import { PACKAGE_VERSION } from '../src/package-version.js'
import type { CanonryConfig } from '../src/config.js'

const FIXTURE_HTML =
  '<!doctype html><html><head><title>canonry</title></head><body><div id="root"></div></body></html>'
export const FIXTURE_SCRIPT = fs.readFileSync(new URL('../../../apps/web/src/lib/ui-telemetry-install.ts', import.meta.url), 'utf8')

const FIXTURE_BROTLI = brotliCompressSync(FIXTURE_SCRIPT)
const FIXTURE_GZIP = gzipSync(FIXTURE_SCRIPT)

const EMBED_ENV = [
  'CANONRY_EMBED',
  'CANONRY_RUNTIME_MODE',
  'CANONRY_COMMIT',
  'CANONRY_INSTANCE',
  'CANONRY_INSTANCE_ROLE',
  'CANONRY_EMBED_ORIGINS',
  'CANONRY_EMBED_VIEWS',
  'CANONRY_EMBED_PROJECT_TABS',
  'CANONRY_DASHBOARD_REQUIRE_PASSWORD',
  'CANONRY_DASHBOARD_SHOW_RESOURCE_LINKS',
  'CANONRY_DASHBOARD_SHOW_FEEDBACK',
  'CANONRY_DASHBOARD_SHOW_LOCAL_AGENT_SETUP',
  'CANONRY_DASHBOARD_SHOW_UPDATE_NOTIFICATION',
  'CANONRY_DASHBOARD_WHATS_NEW_ONLY',
  'CANONRY_DASHBOARD_MANAGED_SWEEPS',
  'CANONRY_RESEARCH_ALLOW_VIEWERS',
  'CANONRY_RESEARCH_VIEWER_DAILY_RUN_LIMIT',
  'CANONRY_DASHBOARD_MANAGED_RUN_KINDS',
  'CANONRY_ONBOARDING_MODE',
  'CANONRY_DASHBOARD_BRAND_MARK',
] as const

export function injectedConfig(html: string): Record<string, unknown> {
  const script = html.match(/<script>window\.__CANONRY_CONFIG__=(.*?)<\/script>/)?.[1]
  if (!script) throw new Error('Dashboard HTML is missing its bootstrap script')
  return JSON.parse(script) as Record<string, unknown>
}

export const defaultBuild = { version: PACKAGE_VERSION }

interface Built {
  app: Awaited<ReturnType<typeof createServer>>
  apiKey: string
  db: DatabaseClient
  cleanup: () => Promise<void>
}

export async function buildServer(
  embed?: CanonryConfig['embed'],
  withIndexHtml = true,
  configPatch: Partial<CanonryConfig> = {},
  indexHtml = FIXTURE_HTML,
): Promise<Built> {
  const tmpDir = path.join(os.tmpdir(), `canonry-embed-${crypto.randomUUID()}`)
  const assetsDir = path.join(tmpDir, 'assets')
  fs.mkdirSync(assetsDir, { recursive: true })
  if (withIndexHtml) fs.writeFileSync(path.join(assetsDir, 'index.html'), indexHtml)
  // A real static asset so we can assert the framing header is NOT set on it.
  fs.writeFileSync(path.join(assetsDir, 'app.js'), FIXTURE_SCRIPT)
  fs.writeFileSync(path.join(assetsDir, 'app.js.br'), FIXTURE_BROTLI)
  fs.writeFileSync(path.join(assetsDir, 'app.js.gz'), FIXTURE_GZIP)

  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)

  const apiKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
  const config: CanonryConfig = {
    apiUrl: 'http://localhost:4100',
    database: dbPath,
    apiKey,
    ...(embed ? { embed } : {}),
    ...configPatch,
  }

  let app: Built['app']
  try {
    app = await createServer({ config, db, logger: false, assetsDir })
  } catch (error) {
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    throw error
  }
  return {
    app,
    apiKey,
    db,
    cleanup: async () => {
      await app.close()
      db.$client.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    },
  }
}

export function seedProject(db: DatabaseClient, id = 'proj_1', name = 'acme') {
  const now = new Date().toISOString()
  db.insert(projects)
    .values({
      id,
      name,
      displayName: 'Acme',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    })
    .run()
  return { id, name, now }
}

/** Runs every case in the calling block without the embed and dashboard variables of this machine. */
export function useCleanEmbedEnvironment(): void {
  const saved: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const key of EMBED_ENV) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
  })

  afterEach(() => {
    for (const key of EMBED_ENV) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })
}
