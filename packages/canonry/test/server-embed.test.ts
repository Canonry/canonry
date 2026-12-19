import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { brotliCompressSync, brotliDecompressSync, gzipSync, gunzipSync } from 'node:zlib'
import { createClient, migrate, apiKeys, projects, runs, users, type DatabaseClient } from '@canonry/canonry-db'
import { hashUserPassword } from '@canonry/canonry-api-routes'
import { RunKinds } from '@canonry/canonry-contracts'
import { createServer } from '../src/server.js'
import { PACKAGE_VERSION } from '../src/package-version.js'
import type { CanonryConfig } from '../src/config.js'

const FIXTURE_HTML =
  '<!doctype html><html><head><title>canonry</title></head><body><div id="root"></div></body></html>'
const FIXTURE_SCRIPT = fs.readFileSync(new URL('../../../apps/web/src/lib/ui-telemetry-install.ts', import.meta.url), 'utf8')

const EMBED_ENV = [
  'CANONRY_EMBED',
  'CANONRY_RUNTIME_MODE',
  'CANONRY_COMMIT',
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

function injectedConfig(html: string): Record<string, unknown> {
  const script = html.match(/<script>window\.__CANONRY_CONFIG__=(.*?)<\/script>/)?.[1]
  if (!script) throw new Error('Dashboard HTML is missing its bootstrap script')
  return JSON.parse(script) as Record<string, unknown>
}

const defaultBuild = { version: PACKAGE_VERSION }

interface Built {
  app: Awaited<ReturnType<typeof createServer>>
  apiKey: string
  db: DatabaseClient
  cleanup: () => Promise<void>
}

async function buildServer(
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
  fs.writeFileSync(path.join(assetsDir, 'app.js.br'), brotliCompressSync(FIXTURE_SCRIPT))
  fs.writeFileSync(path.join(assetsDir, 'app.js.gz'), gzipSync(FIXTURE_SCRIPT))

  const dbPath = path.join(tmpDir, 'test.db')
  const db = createClient(dbPath)
  migrate(db)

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
    fs.rmSync(tmpDir, { recursive: true, force: true })
    throw error
  }
  return {
    app,
    apiKey,
    db,
    cleanup: async () => {
      await app.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    },
  }
}

function seedProject(db: DatabaseClient, id = 'proj_1', name = 'acme') {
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

describe('server embed mode (#716)', () => {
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

  it.each([
    { projectTabs: ['report'] },
    { projectTabs: ['report', 'overview'] },
    { projectTabs: ['technical-aeo', 'report'], basePath: '/canonry/' },
  ])('refuses to boot a retired Report embed instead of silently granting overview: %j', async ({ projectTabs, basePath }) => {
    await expect(buildServer({ enabled: true, projectTabs }, true, { basePath }))
      .rejects.toThrow('The report embed tab has been retired')
  })

  it('refuses legacy Report tabs configured through the environment', async () => {
    process.env.CANONRY_EMBED = 'true'
    process.env.CANONRY_EMBED_PROJECT_TABS = 'REPORT,technical-aeo'
    await expect(buildServer()).rejects.toThrow('The report embed tab has been retired')
  })

  it('rejects retired Report request overrides on root and base-path project documents', async () => {
    const { app, apiKey, db, cleanup } = await buildServer({
      enabled: true,
      projectTabs: ['overview', 'technical-aeo'],
    }, true, { basePath: '/canonry/' })
    try {
      const { name } = seedProject(db)
      for (const projectTabs of ['report', 'report,overview', 'technical-aeo,REPORT']) {
        for (const url of ['/canonry/', `/canonry/projects/${name}/report`]) {
          const response = await app.inject({ method: 'GET', url, headers: { 'x-canonry-embed-tabs': projectTabs } })
          expect(response.statusCode, `${url}: ${projectTabs}`).toBe(400)
          expect(response.json()).toMatchObject({ statusCode: 400, code: 'VALIDATION_ERROR' })
          expect(response.body).toContain('The report embed tab has been retired')
          expect(response.body).not.toContain('id="root"')
        }
      }
      const denied = await app.inject({
        method: 'GET',
        url: `/canonry/api/v1/projects/${name}/overview`,
        headers: { authorization: `Bearer ${apiKey}`, 'x-canonry-embed-tabs': 'report' },
      })
      expect(denied.statusCode).toBe(403)
      const notWidened = await app.inject({
        method: 'GET',
        url: `/canonry/api/v1/projects/${name}/technical-aeo`,
        headers: { authorization: `Bearer ${apiKey}`, 'x-canonry-embed-tabs': 'report,overview' },
      })
      expect(notWidened.statusCode).toBe(403)
    } finally {
      await cleanup()
    }
  })

  it('serves dynamically injected HTML and correctly encoded static JavaScript', async () => {
    const { app, cleanup } = await buildServer(undefined, true, { basePath: '/canonry' })
    try {
      const res = await app.inject({ method: 'GET', url: '/canonry/' })
      expect(res.statusCode).toBe(200)
      expect(res.headers['content-type']).toContain('text/html')
      expect(res.body).toContain('id="root"')
      expect(injectedConfig(res.body).basePath).toBe('/canonry/')
      expect(res.headers['cache-control']).toBe('no-cache, must-revalidate')
      for (const encoding of ['br', 'gzip', 'identity']) {
        const asset = await app.inject({ method: 'GET', url: '/canonry/app.js', headers: { 'accept-encoding': encoding } })
        expect(asset.statusCode).toBe(200)
        expect(asset.headers['content-type']).toContain('javascript')
        expect(asset.headers['vary']).toMatch(/\baccept-encoding\b/i)
        expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable')
        expect(asset.headers['content-encoding']).toBe(encoding === 'identity' ? undefined : encoding)
        const decoded = encoding === 'br' ? brotliDecompressSync(asset.rawPayload)
          : encoding === 'gzip' ? gunzipSync(asset.rawPayload) : asset.rawPayload
        expect(decoded.toString()).toBe(FIXTURE_SCRIPT)
      }
    } finally {
      await cleanup()
    }
  })

  it.each([
    { basePath: undefined, commit: undefined },
    { basePath: '/console', commit: "build<&>-$'" },
  ])('bootstraps the running build on dashboard documents at $basePath', async ({ basePath, commit }) => {
    if (commit) process.env.CANONRY_COMMIT = commit
    const { app, cleanup } = await buildServer(undefined, true, { basePath })
    try {
      const expectedBuild = { version: PACKAGE_VERSION, ...(commit ? { commit } : {}) }
      const health = await app.inject({ method: 'GET', url: '/health' })
      expect(health.json()).toMatchObject(expectedBuild)
      if (!commit) expect(health.json()).not.toHaveProperty('commit')
      // Build identity is fixed at startup even on the environment fallback.
      process.env.CANONRY_COMMIT = 'different-after-startup'
      const prefix = basePath ?? ''
      for (const page of ['/', '/index.html', '/projects/acme']) {
        const res = await app.inject({ method: 'GET', url: prefix + page })
        expect(res.statusCode).toBe(200)
        expect(res.headers['content-security-policy']).toBeUndefined()
        expect(res.headers['x-frame-options']).toBeUndefined()
        expect(res.headers['cache-control']).toBe('no-cache, must-revalidate')
        if (commit) expect(res.body).not.toContain(commit)
        expect(injectedConfig(res.body)).toEqual({ build: expectedBuild, ...(prefix ? { basePath: prefix + '/' } : {}) })
      }
    } finally {
      await cleanup()
    }
  })

  it('injects viewer research only when config opts in', async () => {
    const { app, cleanup } = await buildServer(undefined, true, {
      research: { allowViewers: true, viewerDailyRunLimit: 7 },
    })
    try {
      const res = await app.inject({ method: 'GET', url: '/' })
      expect(injectedConfig(res.body)).toEqual({ build: defaultBuild, research: { allowViewers: true, viewerDailyRunLimit: 7 } })
    } finally {
      await cleanup()
    }
  })

  it('environment overrides viewer research config in both directions', async () => {
    process.env.CANONRY_RESEARCH_ALLOW_VIEWERS = 'true'
    process.env.CANONRY_RESEARCH_VIEWER_DAILY_RUN_LIMIT = '9'
    const enabled = await buildServer(undefined, true, {
      research: { allowViewers: false, viewerDailyRunLimit: 3 },
    })
    try {
      const res = await enabled.app.inject({ method: 'GET', url: '/' })
      expect(injectedConfig(res.body)).toEqual({ build: defaultBuild, research: { allowViewers: true, viewerDailyRunLimit: 9 } })
    } finally {
      await enabled.cleanup()
    }

    process.env.CANONRY_RESEARCH_ALLOW_VIEWERS = 'false'
    const disabled = await buildServer(undefined, true, {
      research: { allowViewers: true, viewerDailyRunLimit: 3 },
    })
    try {
      const res = await disabled.app.inject({ method: 'GET', url: '/' })
      expect(injectedConfig(res.body)).toEqual({ build: defaultBuild })
    } finally {
      await disabled.cleanup()
    }
  })

  it('dashboard.requirePassword defaults to true, preserving the first-run password gate', async () => {
    const { app, cleanup } = await buildServer()
    try {
      const res = await app.inject({ method: 'GET', url: '/api/v1/session' })
      expect(res.statusCode).toBe(200)
      expect(JSON.parse(res.body)).toEqual({ authenticated: false, setupRequired: true })
    } finally {
      await cleanup()
    }
  })

  it('dashboard.requirePassword=false skips the browser password gate without requiring embed mode', async () => {
    const { app, cleanup } = await buildServer(undefined, true, {
      dashboard: { requirePassword: false },
    })
    try {
      const res = await app.inject({ method: 'GET', url: '/api/v1/session' })
      expect(res.statusCode).toBe(200)
      expect(JSON.parse(res.body)).toEqual({ authenticated: true, setupRequired: false })
    } finally {
      await cleanup()
    }
  })

  it('CANONRY_DASHBOARD_REQUIRE_PASSWORD overrides config for container deploys', async () => {
    process.env.CANONRY_DASHBOARD_REQUIRE_PASSWORD = '0'
    const { app, cleanup } = await buildServer(undefined, true, {
      dashboard: { requirePassword: true },
    })
    try {
      const res = await app.inject({ method: 'GET', url: '/api/v1/session' })
      expect(JSON.parse(res.body)).toEqual({ authenticated: true, setupRequired: false })
    } finally {
      await cleanup()
    }
  })

  it('dashboard.showResourceLinks=false injects the resource-link opt-out', async () => {
    const { app, cleanup } = await buildServer(undefined, true, {
      dashboard: { showResourceLinks: false },
    })
    try {
      for (const url of ['/', '/projects/acme']) {
        const res = await app.inject({ method: 'GET', url })
        expect(injectedConfig(res.body)).toEqual({ build: defaultBuild, dashboard: { showResourceLinks: false } })
      }
    } finally {
      await cleanup()
    }
  })

  it('identifies managed instances to the dashboard even when resource links are enabled', async () => {
    process.env.CANONRY_RUNTIME_MODE = 'cloud'
    const { app, cleanup } = await buildServer(undefined, true, { dashboard: { showResourceLinks: true } })
    try {
      const res = await app.inject({ method: 'GET', url: '/' })
      expect(injectedConfig(res.body)).toEqual({ build: defaultBuild, dashboard: { managedInstance: true, whatsNewOnly: true } })
    } finally {
      await cleanup()
    }
  })

  it('CANONRY_DASHBOARD_SHOW_RESOURCE_LINKS overrides config for container deploys', async () => {
    process.env.CANONRY_DASHBOARD_SHOW_RESOURCE_LINKS = '0'
    const { app, cleanup } = await buildServer(undefined, true, {
      dashboard: { showResourceLinks: true },
    })
    try {
      const res = await app.inject({ method: 'GET', url: '/' })
      expect(injectedConfig(res.body)).toEqual({ build: defaultBuild, dashboard: { showResourceLinks: false } })
    } finally {
      await cleanup()
    }
  })

  it.each([
    { configured: false, env: undefined, expected: { showFeedback: false } },
    { configured: true, env: '0', expected: { showFeedback: false } },
    { configured: false, env: '1', expected: undefined },
  ])('serves the feedback form setting on direct Settings visits with config=$configured env=$env', async ({ configured, env, expected }) => {
    if (env !== undefined) process.env.CANONRY_DASHBOARD_SHOW_FEEDBACK = env
    const { app, cleanup } = await buildServer(undefined, true, { dashboard: { showFeedback: configured } })
    try {
      const res = await app.inject({ method: 'GET', url: '/settings' })
      expect(injectedConfig(res.body).dashboard).toEqual(expected)
    } finally {
      await cleanup()
    }
  })

  it.each([
    [undefined, undefined, true],
    [undefined, true, true],
    [undefined, false, false],
    ['0', true, false],
    ['1', false, true],
    ['invalid', false, false],
    ['invalid', undefined, true],
    [' ', false, false],
  ] as const)('local agent setup env=%s config=%s injects only the opt-out', async (env, configured, expected) => {
    if (env !== undefined) process.env.CANONRY_DASHBOARD_SHOW_LOCAL_AGENT_SETUP = env
    const { app, cleanup } = await buildServer(undefined, true, {
      basePath: '/console',
      dashboard: { ...(configured === undefined ? {} : { showLocalAgentSetup: configured }) },
    })
    try {
      const expectedConfig = {
        build: defaultBuild,
        basePath: '/console/',
        ...(!expected ? { dashboard: { showLocalAgentSetup: false } } : {}),
      }
      for (const url of ['/console/', '/console/agent-setup']) {
        const response = await app.inject({ method: 'GET', url })
        expect(response.statusCode).toBe(200)
        expect(injectedConfig(response.body)).toEqual(expectedConfig)
      }
    } finally {
      await cleanup()
    }
  })

  it.each([
    [undefined, undefined, false],
    [undefined, 'icon', true],
    [undefined, 'mascot', false],
    ['icon', undefined, true],
    [' ICON ', 'mascot', true],
    ['mascot', 'icon', false],
    ['invalid', 'icon', true],
    ['', undefined, false],
  ] as const)('brand mark env=%s config=%s shows the plugin icon only when chosen', async (env, configured, icon) => {
    // The tab icons as the Vite build writes them (relative to <base href>).
    const tabIcons = '<link rel="icon" type="image/svg+xml" href="./favicon.svg" />'
      + '<link rel="icon" type="image/png" sizes="32x32" href="./favicon-32.png" />'
      + '<link rel="apple-touch-icon" href="./apple-touch-icon.png" />'
    if (env !== undefined) process.env.CANONRY_DASHBOARD_BRAND_MARK = env
    const { app, cleanup } = await buildServer(undefined, true, {
      dashboard: { ...(configured === undefined ? {} : { brandMark: configured }) },
    }, `<!doctype html><html><head>${tabIcons}<title>canonry</title></head><body><div id="root"></div></body></html>`)
    try {
      for (const url of ['/', '/projects/acme']) {
        const response = await app.inject({ method: 'GET', url })
        expect(response.statusCode).toBe(200)
        expect(injectedConfig(response.body)).toEqual({ build: defaultBuild, ...(icon ? { dashboard: { brandMark: 'icon' } } : {}) })
        const hrefs = [...response.body.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="\.\/([^"]+)"/g)].map(match => match[1])
        expect(hrefs).toEqual(icon
          ? ['canonry-icon-favicon.svg', 'canonry-icon-32.png', 'canonry-icon-touch.png']
          : ['favicon.svg', 'favicon-32.png', 'apple-touch-icon.png'])
        // The dashboard build ships whatever the document points at.
        for (const href of hrefs) {
          expect(fs.existsSync(new URL(`../../../apps/web/public/${href}`, import.meta.url)), href).toBe(true)
        }
      }
    } finally {
      await cleanup()
    }
  })

  it('dashboard.showUpdateNotification=false injects the update-notification opt-out', async () => {
    const { app, cleanup } = await buildServer(undefined, true, {
      dashboard: { showUpdateNotification: false },
    })
    try {
      for (const url of ['/', '/projects/acme']) {
        const res = await app.inject({ method: 'GET', url })
        expect(injectedConfig(res.body)).toEqual({ build: defaultBuild, dashboard: { showUpdateNotification: false } })
      }
    } finally {
      await cleanup()
    }
  })

  it('CANONRY_DASHBOARD_SHOW_UPDATE_NOTIFICATION overrides config for container deploys', async () => {
    process.env.CANONRY_DASHBOARD_SHOW_UPDATE_NOTIFICATION = '0'
    const { app, cleanup } = await buildServer(undefined, true, {
      dashboard: { showUpdateNotification: true },
    })
    try {
      const res = await app.inject({ method: 'GET', url: '/' })
      expect(injectedConfig(res.body)).toEqual({ build: defaultBuild, dashboard: { showUpdateNotification: false } })
    } finally {
      await cleanup()
    }
  })

  it.each([
    { mode: 'standalone', env: undefined, configured: undefined, expected: {} },
    { mode: 'standalone', env: undefined, configured: true, expected: { whatsNewOnly: true } },
    { mode: 'standalone', env: '0', configured: true, expected: {} },
    { mode: 'standalone', env: 'YES', configured: false, expected: { whatsNewOnly: true } },
    { mode: 'standalone', env: 'invalid', configured: true, expected: { whatsNewOnly: true } },
    { mode: 'cloud', env: 'false', configured: false, expected: { managedInstance: true, whatsNewOnly: true } },
  ])('resolves the installed-only update mode for $mode with env=$env and config=$configured', async ({ mode, env, configured, expected }) => {
    process.env.CANONRY_RUNTIME_MODE = mode
    if (env !== undefined) process.env.CANONRY_DASHBOARD_WHATS_NEW_ONLY = env
    const { app, cleanup } = await buildServer(undefined, true, { dashboard: { whatsNewOnly: configured } })
    try {
      const response = await app.inject({ method: 'GET', url: '/' })
      expect(injectedConfig(response.body)).toEqual({ build: defaultBuild, ...(Object.keys(expected).length ? { dashboard: expected } : {}) })
    } finally {
      await cleanup()
    }
  })

  it.each([
    { mode: 'cloud', configured: false, expected: { managedInstance: true, showUpdateNotification: false, whatsNewOnly: true } },
    { mode: 'standalone', configured: true, expected: { showUpdateNotification: false, whatsNewOnly: true } },
  ])('preserves the $mode display mode when the notification master switch is off', async ({ mode, configured, expected }) => {
    process.env.CANONRY_RUNTIME_MODE = mode
    const { app, cleanup } = await buildServer(undefined, true, {
      dashboard: { showUpdateNotification: false, whatsNewOnly: configured },
    })
    try {
      const response = await app.inject({ method: 'GET', url: '/' })
      expect(injectedConfig(response.body)).toEqual({ build: defaultBuild, dashboard: expected })
    } finally {
      await cleanup()
    }
  })

  it.each([
    [undefined, undefined, false],
    [undefined, null, false],
    [undefined, false, false],
    [undefined, true, true],
    ['1', false, true],
    ['0', true, false],
    ['invalid', true, true],
  ] as const)('managed sweeps env=%s config=%s injects only the opt-in', async (env, configured, expected) => {
    if (env !== undefined) process.env.CANONRY_DASHBOARD_MANAGED_SWEEPS = env
    const { app, cleanup } = await buildServer(undefined, true, {
      basePath: '/console',
      dashboard: { showResourceLinks: false, ...(configured === undefined ? {} : { managedSweeps: configured }) },
    })
    try {
      const expectedConfig = {
        build: defaultBuild,
        basePath: '/console/',
        dashboard: { showResourceLinks: false, ...(expected ? { managedRunKinds: ['answer-visibility'] } : {}) },
      }
      for (const url of ['/console/', '/console/projects/example']) {
        const response = await app.inject({ method: 'GET', url })
        expect(injectedConfig(response.body)).toEqual(expectedConfig)
      }
    } finally {
      await cleanup()
    }
  })

  it.each([
    { configured: undefined, expected: [] },
    { configured: null, expected: [] },
    { configured: [], expected: [] },
    { configured: ['site-audit'], expected: ['site-audit'] },
    { configured: ['site-audit', 'site-audit'], expected: ['site-audit'] },
    { configured: ['answer-visibility', 'site-audit'], expected: ['answer-visibility', 'site-audit'] },
    { configured: [], legacyConfig: true, expected: [] },
    { configured: ['site-audit'], integrations: ['ga-sync'], expected: ['site-audit', 'ga-sync'] },
    { configured: [], integrations: ['ga-sync'], legacyConfig: true, expected: ['ga-sync'] },
    { configured: ['site-audit'], legacyConfig: true, expected: ['site-audit'] },
    { env: ' answer-visibility, site-audit ', configured: [], expected: ['answer-visibility', 'site-audit'] },
    { env: 'site-audit', legacyEnv: '1', configured: ['answer-visibility'], integrations: ['ga-sync'], expected: ['site-audit'] },
    { env: ' ', configured: ['site-audit'], expected: ['site-audit'] },
    { legacyEnv: '1', configured: ['site-audit'], expected: ['answer-visibility'] },
    { legacyEnv: '0', configured: ['site-audit'], expected: [] },
  ])('managed run kinds resolve env over config without changing unset injection: %j', async ({ env, legacyEnv, configured, legacyConfig, integrations, expected }) => {
    if (env !== undefined) process.env.CANONRY_DASHBOARD_MANAGED_RUN_KINDS = env
    if (legacyEnv !== undefined) process.env.CANONRY_DASHBOARD_MANAGED_SWEEPS = legacyEnv
    const { app, cleanup } = await buildServer(undefined, true, {
      basePath: '/console',
      dashboard: {
        showResourceLinks: false,
        managedSweeps: legacyConfig,
        managedRunKinds: configured as NonNullable<CanonryConfig['dashboard']>['managedRunKinds'],
        managedIntegrationKinds: integrations as NonNullable<CanonryConfig['dashboard']>['managedIntegrationKinds'],
      },
    })
    try {
      const expectedConfig = {
        build: defaultBuild,
        basePath: '/console/',
        dashboard: { showResourceLinks: false, ...(expected.length ? { managedRunKinds: expected } : {}) },
      }
      for (const url of ['/console/', '/console/projects/example']) {
        const response = await app.inject({ method: 'GET', url })
        expect(injectedConfig(response.body)).toEqual(expectedConfig)
      }
    } finally {
      await cleanup()
    }
  })

  it.each(['config', 'env'] as const)('unknown managed run kind in %s refuses server boot with the key name', async source => {
    if (source === 'env') process.env.CANONRY_DASHBOARD_MANAGED_RUN_KINDS = 'site-audti'
    const db = createClient(':memory:')
    try {
      await expect(createServer({
        db, logger: false,
        config: { apiUrl: 'http://localhost:4100', database: ':memory:', apiKey: 'test',
          dashboard: source === 'config'
            ? { managedRunKinds: ['site-audti'] as unknown as NonNullable<CanonryConfig['dashboard']>['managedRunKinds'] }
            : {},
        },
      })).rejects.toThrow(source === 'config' ? /dashboard.managedRunKinds/ : /CANONRY_DASHBOARD_MANAGED_RUN_KINDS/)
    } finally {
      db.$client.close()
    }
  })

  it('dashboard.onboardingMode injects the platform setup selector', async () => {
    const { app, cleanup } = await buildServer(undefined, true, {
      dashboard: { onboardingMode: 'platform' },
    })
    try {
      const res = await app.inject({ method: 'GET', url: '/' })
      expect(injectedConfig(res.body)).toEqual({ build: defaultBuild, dashboard: { onboardingMode: 'platform' } })
    } finally {
      await cleanup()
    }
  })

  it('CANONRY_ONBOARDING_MODE overrides config and supports auto rollout', async () => {
    process.env.CANONRY_ONBOARDING_MODE = 'auto'
    const { app, cleanup } = await buildServer(undefined, true, {
      dashboard: { onboardingMode: 'legacy' },
    })
    try {
      const res = await app.inject({ method: 'GET', url: '/' })
      expect(injectedConfig(res.body)).toEqual({ build: defaultBuild, dashboard: { onboardingMode: 'auto' } })
    } finally {
      await cleanup()
    }
  })

  it('ON + origins: exact frame-ancestors header on the root AND on a deep-link fallback', async () => {
    const { app, cleanup } = await buildServer({ enabled: true, allowOrigins: ['https://host.example'] })
    try {
      const root = await app.inject({ method: 'GET', url: '/' })
      expect(root.statusCode).toBe(200)
      expect(root.headers['content-security-policy']).toBe('frame-ancestors https://host.example')
      expect(root.headers['x-frame-options']).toBeUndefined()
      // The injected client block opts the SPA into chromeless render.
      expect(root.body).toContain('"embed":{"enabled":true')
      expect(root.body).toContain('"projectTabs":["overview"]')
      // No 'unsafe-inline' is forced — the inline config script still ships.
      expect(injectedConfig(root.body)).not.toHaveProperty('build')
      expect(root.headers['content-security-policy']).not.toContain('unsafe-inline')

      // A deep-linked embed (/projects/x) is served by the notFound fallback,
      // which must carry the SAME framing header.
      const deep = await app.inject({ method: 'GET', url: '/projects/acme' })
      expect(deep.statusCode).toBe(200)
      expect(deep.headers['content-security-policy']).toBe('frame-ancestors https://host.example')
      expect(injectedConfig(deep.body)).not.toHaveProperty('build')
    } finally {
      await cleanup()
    }
  })

  it('ON + multiple origins: space-joined header value', async () => {
    const { app, cleanup } = await buildServer({
      enabled: true,
      allowOrigins: ['https://a.example', 'https://b.example'],
    })
    try {
      const res = await app.inject({ method: 'GET', url: '/' })
      expect(res.headers['content-security-policy']).toBe(
        'frame-ancestors https://a.example https://b.example',
      )
    } finally {
      await cleanup()
    }
  })

  it("ON + no origins: fails closed to frame-ancestors 'none'", async () => {
    const { app, cleanup } = await buildServer({ enabled: true })
    try {
      const res = await app.inject({ method: 'GET', url: '/' })
      expect(res.headers['content-security-policy']).toBe("frame-ancestors 'none'")
    } finally {
      await cleanup()
    }
  })

  it('ON + no project tabs configured: defaults to overview-only in the client config', async () => {
    const { app, cleanup } = await buildServer({ enabled: true, allowOrigins: ['https://host.example'] })
    try {
      const res = await app.inject({ method: 'GET', url: '/' })
      expect(res.body).toContain('"projectTabs":["overview"]')
    } finally {
      await cleanup()
    }
  })

  it('ON + only-invalid origins: fails closed (never an empty directive)', async () => {
    const { app, cleanup } = await buildServer({
      enabled: true,
      allowOrigins: ['not-a-url', 'https://*.evil.com'],
    })
    try {
      const res = await app.inject({ method: 'GET', url: '/' })
      expect(res.headers['content-security-policy']).toBe("frame-ancestors 'none'")
    } finally {
      await cleanup()
    }
  })

  it('ON: the framing header is NOT set on static assets', async () => {
    const { app, cleanup } = await buildServer({ enabled: true, allowOrigins: ['https://host.example'] })
    try {
      const res = await app.inject({ method: 'GET', url: '/app.js' })
      expect(res.statusCode).toBe(200)
      expect(res.headers['content-security-policy']).toBeUndefined()
    } finally {
      await cleanup()
    }
  })

  it('ON: the framing header is NOT set on an API JSON 404', async () => {
    const { app, apiKey, cleanup } = await buildServer({
      enabled: true,
      allowOrigins: ['https://host.example'],
    })
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/this-route-does-not-exist',
        headers: { authorization: `Bearer ${apiKey}` },
      })
      expect(res.statusCode).toBe(404)
      expect(res.headers['content-type']).toContain('application/json')
      expect(res.headers['content-security-policy']).toBeUndefined()
    } finally {
      await cleanup()
    }
  })

  it('keeps a base-path API-shaped miss JSON instead of serving the SPA', async () => {
    const { app, cleanup } = await buildServer(undefined, true, { basePath: '/canonry/' })
    try {
      const res = await app.inject({ method: 'GET', url: '/canonry/api/this-route-does-not-exist' })

      expect(res.statusCode).toBe(404)
      expect(res.headers['content-type']).toContain('application/json')
      expect(JSON.parse(res.body)).toMatchObject({
        error: {
          code: 'NOT_FOUND',
        },
      })
      expect(res.body).not.toContain('id="root"')
    } finally {
      await cleanup()
    }
  })

  it('ON: injects views in the client block when configured', async () => {
    const { app, cleanup } = await buildServer({
      enabled: true,
      allowOrigins: ['https://host.example'],
      views: ['overview'],
    })
    try {
      const res = await app.inject({ method: 'GET', url: '/' })
      expect(res.body).toContain('"views":["overview"]')
    } finally {
      await cleanup()
    }
  })

  it('ON: a per-request X-Canonry-Embed-Tabs header overrides projectTabs (root + deep-link)', async () => {
    const { app, cleanup } = await buildServer({
      enabled: true,
      allowOrigins: ['https://host.example'],
      projectTabs: ['overview', 'technical-aeo'],
    })
    try {
      // No header => the boot-wide projectTabs, with the renamed technical-aeo grant read as agent-readiness.
      const boot = await app.inject({ method: 'GET', url: '/' })
      expect(boot.body).toContain('"projectTabs":["overview","agent-readiness"]')

      // Header => THIS request's projectTabs, normalized; the boot value is replaced.
      const scoped = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-canonry-embed-tabs': 'Agent-Readiness' },
      })
      expect(scoped.body).toContain('"projectTabs":["agent-readiness"]')
      expect(scoped.body).not.toContain('"projectTabs":["overview"')

      // The deep-link fallback (the embedded route) honors the header too.
      const deep = await app.inject({
        method: 'GET',
        url: '/projects/acme',
        headers: { 'x-canonry-embed-tabs': 'overview' },
      })
      expect(deep.body).toContain('"projectTabs":["overview"]')
    } finally {
      await cleanup()
    }
  })

  it('OFF: the X-Canonry-Embed-Tabs header is ignored (no embed block)', async () => {
    const { app, cleanup } = await buildServer()
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-canonry-embed-tabs': 'overview' },
      })
      expect(injectedConfig(res.body)).toEqual({ build: defaultBuild })
      expect(res.body).not.toContain('embed')
    } finally {
      await cleanup()
    }
  })

  it('ON: a </script> payload in X-Canonry-Embed-Tabs is escaped, never breaking out of the inline script (XSS)', async () => {
    const { app, cleanup } = await buildServer({ enabled: true, allowOrigins: ['https://host.example'] })
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-canonry-embed-tabs': '</script><img src=x onerror=alert(1)>' },
      })
      // The breakout sequence must NOT appear literally; it ships as \\u003c escapes.
      expect(res.body).not.toContain('</script><img')
      expect(res.body).toContain('\\u003c/script\\u003e\\u003cimg')
    } finally {
      await cleanup()
    }
  })

  it('ON: a per-request X-Canonry-Embed-Theme header injects the theme (root + deep-link)', async () => {
    const { app, cleanup } = await buildServer({ enabled: true, allowOrigins: ['https://host.example'] })
    try {
      // No header => embed block present, but no theme.
      const boot = await app.inject({ method: 'GET', url: '/' })
      expect(boot.body).toContain('"embed"')
      expect(boot.body).not.toContain('"theme"')

      // Header => THIS request's theme rides the embed block.
      const scoped = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-canonry-embed-theme': '{"mode":"light","font":"Inter"}' },
      })
      expect(scoped.body).toContain('"theme":{"mode":"light"}')
      expect(scoped.body).not.toContain('"font"')

      // The deep-link fallback honors the header too.
      const deep = await app.inject({
        method: 'GET',
        url: '/projects/acme',
        headers: { 'x-canonry-embed-theme': '{"mode":"light"}' },
      })
      expect(deep.body).toContain('"theme":{"mode":"light"}')
    } finally {
      await cleanup()
    }
  })

  it('ON: a per-request X-Canonry-Embed-Render-Token header injects the render token for /e API calls', async () => {
    const { app, cleanup } = await buildServer({ enabled: true, allowOrigins: ['https://host.example'] })
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-canonry-embed-render-token': 'render.jwt.token' },
      })
      expect(res.body).toContain('"renderToken":"render.jwt.token"')
    } finally {
      await cleanup()
    }
  })

  it('ON: a per-request X-Canonry-Embed-Query-Limit header turns on the client Queries tab', async () => {
    const { app, cleanup } = await buildServer({ enabled: true, allowOrigins: ['https://host.example'] })
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/projects/acme',
        headers: { 'x-canonry-embed-query-limit': '10' },
      })
      expect(res.body).toContain('"queries":{"limit":10}')
      const bad = await app.inject({
        method: 'GET',
        url: '/projects/acme',
        headers: { 'x-canonry-embed-query-limit': '10; drop' },
      })
      expect(bad.body).not.toContain('"queries"')
    } finally {
      await cleanup()
    }
  })

  it('OFF: the X-Canonry-Embed-Query-Limit header is ignored (no embed block)', async () => {
    const { app, cleanup } = await buildServer()
    try {
      const res = await app.inject({ method: 'GET', url: '/', headers: { 'x-canonry-embed-query-limit': '10' } })
      expect(injectedConfig(res.body)).toEqual({ build: defaultBuild })
    } finally {
      await cleanup()
    }
  })

  it('OFF: the X-Canonry-Embed-Render-Token header is ignored (no embed block)', async () => {
    const { app, cleanup } = await buildServer()
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-canonry-embed-render-token': 'render.jwt.token' },
      })
      expect(injectedConfig(res.body)).toEqual({ build: defaultBuild })
      expect(res.body).not.toContain('renderToken')
    } finally {
      await cleanup()
    }
  })

  it('ON: a </script> payload in X-Canonry-Embed-Render-Token is escaped (XSS)', async () => {
    const { app, cleanup } = await buildServer({ enabled: true, allowOrigins: ['https://host.example'] })
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-canonry-embed-render-token': '</script><img src=x onerror=alert(1)>' },
      })
      expect(res.body).not.toContain('</script><img')
      expect(res.body).toContain('\\u003c/script\\u003e\\u003cimg')
    } finally {
      await cleanup()
    }
  })

  it('OFF: the X-Canonry-Embed-Theme header is ignored (no embed block)', async () => {
    const { app, cleanup } = await buildServer()
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-canonry-embed-theme': '{"mode":"light"}' },
      })
      expect(injectedConfig(res.body)).toEqual({ build: defaultBuild })
      expect(res.body).not.toContain('embed')
    } finally {
      await cleanup()
    }
  })

  it('ON: a </script> payload in an X-Canonry-Embed-Theme value is escaped (XSS)', async () => {
    const { app, cleanup } = await buildServer({ enabled: true, allowOrigins: ['https://host.example'] })
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/',
        headers: { 'x-canonry-embed-theme': JSON.stringify({ accent: '</script><img src=x onerror=alert(1)>' }) },
      })
      expect(res.body).not.toContain('</script><img')
      expect(res.body).toContain('\\u003c/script\\u003e\\u003cimg')
    } finally {
      await cleanup()
    }
  })

  it('ON but index.html missing: 404 without throwing', async () => {
    const { app, cleanup } = await buildServer({ enabled: true }, false)
    try {
      const res = await app.inject({ method: 'GET', url: '/' })
      expect(res.statusCode).toBe(404)
    } finally {
      await cleanup()
    }
  })

  it('embed mode does NOT weaken the read-only write gate (regression)', async () => {
    const { app, db, cleanup } = await buildServer({ enabled: true, allowOrigins: ['https://host.example'] })
    try {
      seedProject(db, 'gate_proj', 'gate-test')
      // Mint a read-only key alongside the server's default full key.
      const readOnlyRaw = `cnry_${crypto.randomBytes(16).toString('hex')}`
      db.insert(apiKeys)
        .values({
          id: crypto.randomUUID(),
          name: 'read-only',
          keyHash: crypto.createHash('sha256').update(readOnlyRaw).digest('hex'),
          keyPrefix: readOnlyRaw.slice(0, 9),
          scopes: ['read'],
          createdAt: new Date().toISOString(),
        })
        .run()
      const auth = { authorization: `Bearer ${readOnlyRaw}` }

      // Reads pass.
      const read = await app.inject({ method: 'GET', url: '/api/v1/projects', headers: auth })
      expect(read.statusCode).toBe(200)

      // Writes are still 403 FORBIDDEN with embed enabled — across a route with
      // no requireScope (runs), a create/update (PUT), and a DELETE.
      for (const req of [
        { method: 'POST' as const, url: '/api/v1/projects/gate-test/runs', payload: {} },
        { method: 'PUT' as const, url: '/api/v1/projects/gate-test', payload: { displayName: 'x', canonicalDomain: 'example.com', country: 'US', language: 'en' } },
        { method: 'DELETE' as const, url: '/api/v1/projects/gate-test' },
      ]) {
        const res = await app.inject({ ...req, headers: auth })
        expect(res.statusCode, `${req.method} should be forbidden for a read-only key`).toBe(403)
        expect(JSON.parse(res.body).error.code).toBe('FORBIDDEN')
      }
    } finally {
      await cleanup()
    }
  })

  it.each([{ managedSweeps: false }, { managedSweeps: true }, { managedRunKinds: [RunKinds['site-audit'], RunKinds['answer-visibility']] }])('managed config %j preserves viewer and read-only run authorization', async dashboard => {
    const { app, db, cleanup } = await buildServer(undefined, true, { dashboard })
    try {
      seedProject(db, 'managed_project', 'managed-project')
      const rawReadKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
      db.insert(apiKeys).values({
        id: 'read-key', name: 'read-key', scopes: ['read'],
        keyHash: crypto.createHash('sha256').update(rawReadKey).digest('hex'),
        keyPrefix: rawReadKey.slice(0, 9), createdAt: new Date().toISOString(),
      }).run()
      const password = 'a-long-enough-viewer-password'
      db.insert(users).values({
        id: 'viewer', name: 'viewer', nameKey: 'viewer', role: 'viewer',
        passwordHash: await hashUserPassword(password), createdAt: new Date().toISOString(),
      }).run()
      const browserHeaders = { origin: 'http://localhost:4100', host: 'localhost:4100' }
      const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: browserHeaders, payload: { name: 'viewer', password } })
      expect(login.statusCode).toBe(200)
      const cookie = login.cookies.map(({ name, value }) => `${name}=${value}`).join('; ')
      for (const headers of [{ authorization: `Bearer ${rawReadKey}` }, { ...browserHeaders, cookie }]) {
        for (const action of ['runs', 'technical-aeo/runs']) {
          const response = await app.inject({ method: 'POST', url: `/api/v1/projects/managed-project/${action}`, headers, payload: {} })
          expect(response.statusCode).toBe(403)
          expect(db.select().from(runs).all()).toHaveLength(0)
        }
      }
    } finally {
      await cleanup()
    }
  })

  it('ON + overview tabs: server-side policy allows overview reads and blocks hidden tab data', async () => {
    const { app, apiKey, db, cleanup } = await buildServer({ enabled: true, allowOrigins: ['https://host.example'] })
    try {
      const { id: projectId, name, now } = seedProject(db)
      db.insert(runs)
        .values({
          id: 'run_answer',
          projectId,
          kind: RunKinds['answer-visibility'],
          status: 'completed',
          trigger: 'manual',
          createdAt: now,
        })
        .run()
      db.insert(runs)
        .values({
          id: 'run_audit',
          projectId,
          kind: RunKinds['site-audit'],
          status: 'completed',
          trigger: 'manual',
          createdAt: now,
        })
        .run()

      const auth = { authorization: `Bearer ${apiKey}` }
      const overviewReads = [
        '/api/v1/projects',
        '/api/v1/runs?kind=answer-visibility',
        `/api/v1/projects/${name}`,
        `/api/v1/projects/${name}/overview`,
        `/api/v1/projects/${name}/queries`,
        `/api/v1/projects/${name}/competitors`,
        `/api/v1/projects/${name}/timeline`,
        `/api/v1/projects/${name}/analytics/metrics`,
        `/api/v1/projects/${name}/google/gsc/coverage`,
        `/api/v1/projects/${name}/bing/coverage`,
        `/api/v1/projects/${name}/insights`,
        `/api/v1/projects/${name}/citations/visibility`,
        `/api/v1/projects/${name}/runs?kind=answer-visibility`,
        `/api/v1/runs/run_answer`,
      ]
      for (const url of overviewReads) {
        const res = await app.inject({ method: 'GET', url, headers: auth })
        expect(res.statusCode, `${url} should be reachable for overview embed data`).not.toBe(403)
      }

      for (const url of [
        '/api/v1/settings',
        `/api/v1/projects/${name}/google/connections`,
        `/api/v1/projects/${name}/runs`,
        `/api/v1/projects/${name}/technical-aeo`,
        '/api/v1/runs/run_audit',
      ]) {
        const res = await app.inject({ method: 'GET', url, headers: auth })
        expect(res.statusCode, `${url} should be hidden by overview-only embed tabs`).toBe(403)
      }

      // A write with a FULL key and NO embed header is the control plane, not the
      // iframe, and must go through. Asserting 403 here is what made every embed
      // instance refuse its own client provisioning once tabs were configured
      // ("client provisioning failed: This endpoint is not available in embed
      // mode"). The iframe is still covered, twice over: the read-only key it
      // carries is gated by the regression test above, and a write that actually
      // carries the tab header is refused below.
      const write = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${name}/queries`,
        headers: auth,
        payload: { queries: ['best roofer'] },
      })
      expect(write.statusCode).not.toBe(403)

      const iframeWrite = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${name}/queries`,
        headers: { ...auth, 'x-canonry-embed-tabs': 'overview' },
        payload: { queries: ['best roofer'] },
      })
      expect(iframeWrite.statusCode).toBe(403)
    } finally {
      await cleanup()
    }
  })

  it('ON + per-request tabs: X-Canonry-Embed-Tabs narrows the configured allowlist to technical-AEO', async () => {
    const { app, db, cleanup } = await buildServer({
      enabled: true,
      allowOrigins: ['https://host.example'],
      projectTabs: ['overview', 'technical-aeo'],
    })
    try {
      const { id: projectId, name, now } = seedProject(db)
      const { name: otherProjectName } = seedProject(db, 'proj_2', 'other-project')
      db.insert(runs).values({
        id: 'run_embed_site_audit',
        projectId,
        kind: RunKinds['site-audit'],
        status: 'running',
        trigger: 'manual',
        createdAt: now,
      }).run()

      const readOnlyRaw = `cnry_${crypto.randomBytes(16).toString('hex')}`
      db.insert(apiKeys).values({
        id: crypto.randomUUID(),
        name: 'technical-aeo-embed',
        keyHash: crypto.createHash('sha256').update(readOnlyRaw).digest('hex'),
        keyPrefix: readOnlyRaw.slice(0, 9),
        scopes: ['read'],
        projectId,
        createdAt: now,
      }).run()
      const headers = {
        authorization: `Bearer ${readOnlyRaw}`,
        'x-canonry-embed-tabs': 'technical-aeo',
      }
      for (const url of [
        `/api/v1/projects/${name}/technical-aeo`,
        `/api/v1/projects/${name}/runs?kind=site-audit`,
        `/api/v1/projects/${name}/technical-aeo/runs/run_embed_site_audit/progress`,
        `/api/v1/projects/${name}/technical-aeo/runs/run_embed_site_audit/page-health-preview`,
        `/api/v1/projects/${name}/trends?surface=site-health`,
      ]) {
        const res = await app.inject({ method: 'GET', url, headers })
        expect(res.statusCode, `${url} should be reachable for technical-AEO embed data`).not.toBe(403)
      }

      for (const url of [
        `/api/v1/projects/${name}/runs`,
        `/api/v1/projects/${name}/runs?kind=content-recommendation`,
        `/api/v1/projects/${otherProjectName}/technical-aeo/runs/run_embed_site_audit/progress`,
        `/api/v1/projects/${otherProjectName}/technical-aeo/runs/run_embed_site_audit/page-health-preview`,
        // The trends read serves other tabs too; the Agent Readiness tab reaches only its own surface.
        `/api/v1/projects/${name}/trends?surface=backlinks`,
        `/api/v1/projects/${name}/trends`,
      ]) {
        const res = await app.inject({ method: 'GET', url, headers })
        expect(res.statusCode, `${url} should be hidden from a technical-AEO embed viewer`).toBe(403)
      }
    } finally {
      await cleanup()
    }
  })

  it('ON, no explicit projectTabs config: X-Canonry-Embed-Tabs cannot widen past the overview-only default', async () => {
    // Before this fix, a header naming a server-enforced tab (`technical-aeo`) was honored even when the operator never configured
    // `projectTabs` and the install silently defaulted to overview-only — the
    // header REPLACED the allowlist instead of narrowing it. A caller-settable
    // header must never grant more than the operator configured, defaulted or
    // not.
    const { app, apiKey, db, cleanup } = await buildServer({ enabled: true, allowOrigins: ['https://host.example'] })
    try {
      const { name } = seedProject(db)
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${name}/technical-aeo`,
        headers: {
          authorization: `Bearer ${apiKey}`,
          'x-canonry-embed-tabs': 'overview,technical-aeo',
        },
      })
      expect(res.statusCode).toBe(403)
    } finally {
      await cleanup()
    }
  })

  it('env (CANONRY_EMBED + CANONRY_EMBED_ORIGINS) is wired through createServer and overrides config', async () => {
    process.env.CANONRY_EMBED = '1'
    process.env.CANONRY_EMBED_ORIGINS = 'https://env.example'
    // config does NOT enable embed — env must win.
    const { app, cleanup } = await buildServer()
    try {
      const res = await app.inject({ method: 'GET', url: '/' })
      expect(res.headers['content-security-policy']).toBe('frame-ancestors https://env.example')
      expect(res.body).toContain('"embed":{"enabled":true')
    } finally {
      await cleanup()
    }
  })
})
