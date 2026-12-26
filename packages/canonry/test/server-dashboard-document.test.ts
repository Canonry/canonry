import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { createClient } from '@canonry/canonry-db'
import { createServer } from '../src/server.js'
import { PACKAGE_VERSION } from '../src/package-version.js'
import type { CanonryConfig } from '../src/config.js'

import { FIXTURE_SCRIPT, injectedConfig, defaultBuild, buildServer, useCleanEmbedEnvironment } from './dashboard-document-fixture.js'

describe('dashboard documents outside an embed', () => {
  useCleanEmbedEnvironment()

  it('serves HTML and encoded JavaScript at the mount while keeping API misses JSON', async () => {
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
      const miss = await app.inject({ method: 'GET', url: '/canonry/api/this-route-does-not-exist' })

      expect(miss.statusCode).toBe(404)
      expect(miss.headers['content-type']).toContain('application/json')
      expect(JSON.parse(miss.body)).toMatchObject({
        error: {
          code: 'NOT_FOUND',
        },
      })
      expect(miss.body).not.toContain('id="root"')
    } finally {
      await cleanup()
    }
  })

  it.each([
    { basePath: undefined, commit: undefined },
    { basePath: '/console', commit: "build<&>-$'" },
  ])('bootstraps the running build on dashboard documents at $basePath', async ({ basePath, commit }) => {
    if (commit) {
      process.env.CANONRY_COMMIT = commit
      process.env.CANONRY_INSTANCE = 'acme-demo'
      process.env.CANONRY_INSTANCE_ROLE = 'client-demo'
    }
    const { app, cleanup } = await buildServer(undefined, true, { basePath })
    try {
      const expectedBuild = { version: PACKAGE_VERSION, ...(commit ? { commit } : {}) }
      const health = await app.inject({ method: 'GET', url: '/health' })
      expect(health.statusCode).toBe(200)
      const status = health.json()
      expect(status).toMatchObject({ status: 'ok', service: 'canonry', ...expectedBuild })
      if (commit) {
        expect(status.instance).toEqual({ name: 'acme-demo', role: 'client-demo' })
      } else {
        expect(status).not.toHaveProperty('commit')
        expect(status).not.toHaveProperty('instance')
        expect(status).not.toHaveProperty('basePath')
      }
      // Build identity is fixed at startup even on the environment fallback.
      process.env.CANONRY_COMMIT = 'different-after-startup'
      const prefix = basePath ?? ''
      for (const page of ['/', '/index.html', '/projects/acme']) {
        const res = await app.inject({ method: 'GET', url: prefix + page })
        expect(res.statusCode).toBe(200)
        expect(res.headers['content-type']).toContain('text/html')
        expect(res.body).toContain(`<base href="${prefix}/">`)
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

  // Stage different opt-outs together so a setting wired to its neighbour,
  // or one setting replacing the whole dashboard block, changes the response.
  it.each([
    {
      name: 'resource opt-out with viewer research enabled in config',
      env: {},
      config: { dashboard: { showResourceLinks: false }, research: { allowViewers: true, viewerDailyRunLimit: 7 } },
      expected: { dashboard: { showResourceLinks: false }, research: { allowViewers: true, viewerDailyRunLimit: 7 } },
    },
    {
      name: 'environment enables research and feedback, disables password and preserves update opt-out',
      env: {
        CANONRY_DASHBOARD_REQUIRE_PASSWORD: '0', CANONRY_DASHBOARD_SHOW_RESOURCE_LINKS: '0', CANONRY_DASHBOARD_SHOW_FEEDBACK: '1',
        CANONRY_RESEARCH_ALLOW_VIEWERS: 'true', CANONRY_RESEARCH_VIEWER_DAILY_RUN_LIMIT: '9',
      },
      config: {
        dashboard: { requirePassword: true, showResourceLinks: true, showFeedback: false, showUpdateNotification: false },
        research: { allowViewers: false, viewerDailyRunLimit: 3 },
      },
      expected: { dashboard: { showResourceLinks: false, showUpdateNotification: false }, research: { allowViewers: true, viewerDailyRunLimit: 9 } },
    },
    {
      name: 'viewer research and updates disabled by environment, feedback opt-out preserved',
      env: { CANONRY_RESEARCH_ALLOW_VIEWERS: 'false', CANONRY_RESEARCH_VIEWER_DAILY_RUN_LIMIT: '9', CANONRY_DASHBOARD_SHOW_UPDATE_NOTIFICATION: '0' },
      config: { dashboard: { showFeedback: false, showUpdateNotification: true }, research: { allowViewers: true, viewerDailyRunLimit: 3 } },
      expected: { dashboard: { showFeedback: false, showUpdateNotification: false } },
    },
    {
      name: 'feedback disabled by environment and password disabled in config',
      env: { CANONRY_DASHBOARD_SHOW_FEEDBACK: '0' },
      config: { dashboard: { requirePassword: false, showFeedback: true } },
      expected: { dashboard: { showFeedback: false } },
    },
  ])('bootstraps dashboard and deep links with $name', async ({ env, config, expected }) => {
    Object.assign(process.env, env)
    const { app, cleanup } = await buildServer(undefined, true, config)
    try {
      // Both a saved opt-out and an environment override bypass the password
      // gate on these non-embed installs. Neither should expose it in the HTML.
      if ('requirePassword' in config.dashboard) {
        const session = await app.inject({ method: 'GET', url: '/api/v1/session' })
        expect(session.statusCode).toBe(200)
        expect(session.json()).toEqual({ authenticated: true, setupRequired: false })
      }
      const url = 'requirePassword' in config.dashboard ? '/settings' : '/projects/acme'
      const response = await app.inject({ method: 'GET', url })
      expect(response.statusCode).toBe(200)
      expect(injectedConfig(response.body), url).toEqual({ build: defaultBuild, ...expected })
    } finally {
      await cleanup()
    }
  })

  // Exercise independent preferences on the same installations. A mismatch in
  // precedence or an update replacing a sibling setting changes the full DTO.
  it.each([
    {
      name: 'standalone defaults', mode: 'standalone', env: {}, dashboard: {}, expected: {},
    },
    {
      name: 'installed updates and platform onboarding', mode: 'standalone', env: {},
      dashboard: { showLocalAgentSetup: true, brandMark: 'icon', whatsNewOnly: true, onboardingMode: 'platform' },
      expected: { brandMark: 'icon', whatsNewOnly: true, onboardingMode: 'platform' },
    },
    {
      name: 'environment opts out of installed updates and selects automatic onboarding', mode: 'standalone',
      env: { CANONRY_DASHBOARD_WHATS_NEW_ONLY: '0', CANONRY_ONBOARDING_MODE: 'auto' },
      dashboard: { showLocalAgentSetup: false, brandMark: 'mascot', whatsNewOnly: true, onboardingMode: 'legacy' },
      expected: { showLocalAgentSetup: false, onboardingMode: 'auto' },
    },
    {
      name: 'environment selects icon and installed updates but hides local setup', mode: 'standalone',
      env: { CANONRY_DASHBOARD_SHOW_LOCAL_AGENT_SETUP: '0', CANONRY_DASHBOARD_BRAND_MARK: 'icon', CANONRY_DASHBOARD_WHATS_NEW_ONLY: 'YES' },
      dashboard: { showLocalAgentSetup: true, whatsNewOnly: false },
      expected: { showLocalAgentSetup: false, brandMark: 'icon', whatsNewOnly: true },
    },
    {
      name: 'normalized icon and invalid update override', mode: 'standalone',
      env: { CANONRY_DASHBOARD_SHOW_LOCAL_AGENT_SETUP: '1', CANONRY_DASHBOARD_BRAND_MARK: ' ICON ', CANONRY_DASHBOARD_WHATS_NEW_ONLY: 'invalid' },
      dashboard: { showLocalAgentSetup: false, brandMark: 'mascot', whatsNewOnly: true },
      expected: { brandMark: 'icon', whatsNewOnly: true },
    },
    {
      name: 'explicit resource links retain managed identity and installed updates', mode: 'cloud',
      env: { CANONRY_DASHBOARD_SHOW_LOCAL_AGENT_SETUP: 'invalid', CANONRY_DASHBOARD_BRAND_MARK: 'mascot', CANONRY_DASHBOARD_WHATS_NEW_ONLY: 'false' },
      dashboard: { showLocalAgentSetup: false, brandMark: 'icon', whatsNewOnly: false, showResourceLinks: true },
      expected: { showLocalAgentSetup: false, managedInstance: true, whatsNewOnly: true },
    },
    {
      name: 'managed updates survive hidden notifications and invalid brand', mode: 'cloud',
      env: { CANONRY_DASHBOARD_SHOW_LOCAL_AGENT_SETUP: 'invalid', CANONRY_DASHBOARD_BRAND_MARK: 'invalid' },
      dashboard: { brandMark: 'icon', whatsNewOnly: false, showUpdateNotification: false },
      expected: { brandMark: 'icon', managedInstance: true, showUpdateNotification: false, whatsNewOnly: true },
    },
    {
      name: 'installed updates survive hidden notifications and blank overrides', mode: 'standalone',
      env: { CANONRY_DASHBOARD_SHOW_LOCAL_AGENT_SETUP: ' ', CANONRY_DASHBOARD_BRAND_MARK: '' },
      dashboard: { showLocalAgentSetup: false, whatsNewOnly: true, showUpdateNotification: false },
      expected: { showLocalAgentSetup: false, showUpdateNotification: false, whatsNewOnly: true },
    },
  ] as const)('resolves dashboard preferences for $name', async ({ mode, env, dashboard, expected }) => {
    const tabIcons = '<link rel="icon" type="image/svg+xml" href="./favicon.svg" />'
      + '<link rel="icon" type="image/png" sizes="32x32" href="./favicon-32.png" />'
      + '<link rel="apple-touch-icon" href="./apple-touch-icon.png" />'
    process.env.CANONRY_RUNTIME_MODE = mode
    Object.assign(process.env, env)
    const { app, cleanup } = await buildServer(undefined, true, {
      basePath: '/console',
      dashboard,
    }, `<!doctype html><html><head>${tabIcons}<title>canonry</title></head><body><div id="root"></div></body></html>`)
    try {
      const icons = 'brandMark' in expected
        ? ['canonry-icon-favicon.svg', 'canonry-icon-32.png', 'canonry-icon-touch.png']
        : ['favicon.svg', 'favicon-32.png', 'apple-touch-icon.png']
      // Exercise root and fallback paths for both icon sets. Other overrides
      // resolve once at startup and only need one document each.
      const urls = Object.keys(env).length ? ['/console/agent-setup'] : ['/console/', '/console/projects/acme']
      for (const url of urls) {
        const response = await app.inject({ method: 'GET', url })
        expect(response.statusCode).toBe(200)
        expect(injectedConfig(response.body), url).toEqual({
          build: defaultBuild, basePath: '/console/', ...(Object.keys(expected).length ? { dashboard: expected } : {}),
        })
        const hrefs = [...response.body.matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]*href="\.\/([^"]+)"/g)].map(match => match[1])
        expect(hrefs, url).toEqual(icons)
      }
      for (const href of icons) {
        expect(fs.existsSync(new URL(`../../../apps/web/public/${href}`, import.meta.url)), href).toBe(true)
      }
    } finally {
      await cleanup()
    }
  })

  it.each([
    { configured: undefined, expected: [] },
    { legacyConfig: null, configured: null, expected: [] },
    { legacyConfig: false, expected: [] },
    { legacyEnv: 'invalid', configured: null, legacyConfig: true, expected: ['answer-visibility'] },
    { configured: ['site-audit', 'site-audit'], integrations: ['ga-sync'], expected: ['site-audit', 'ga-sync'] },
    { configured: [], legacyConfig: true, expected: [] },
    { configured: [], integrations: ['ga-sync'], legacyConfig: true, expected: ['ga-sync'] },
    { env: ' answer-visibility, site-audit ', configured: [], expected: ['answer-visibility', 'site-audit'] },
    { env: 'site-audit', legacyEnv: '1', configured: ['answer-visibility'], integrations: ['ga-sync'], expected: ['site-audit'] },
    { env: ' ', configured: ['site-audit', 'answer-visibility'], legacyConfig: true, expected: ['site-audit', 'answer-visibility'] },
    { legacyEnv: '1', legacyConfig: false, configured: ['site-audit'], expected: ['answer-visibility'] },
    { legacyEnv: '0', legacyConfig: true, configured: ['site-audit'], expected: [] },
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
      const url = env === undefined ? '/console/' : '/console/projects/example'
      const response = await app.inject({ method: 'GET', url })
      expect(injectedConfig(response.body)).toEqual(expectedConfig)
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

})
