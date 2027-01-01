import { describe, it, expect } from 'vitest'
import crypto from 'node:crypto'
import { apiKeys, runs, users } from '@canonry/canonry-db'
import { hashUserPassword } from '@canonry/canonry-api-routes'
import { RunKinds } from '@canonry/canonry-contracts'

import { injectedConfig, defaultBuild, buildServer, seedProject, useCleanEmbedEnvironment } from './dashboard-document-fixture.js'

describe('server embed mode (#716)', () => {
  useCleanEmbedEnvironment()

  it('refuses to boot a mounted dashboard with a retired Report grant', async () => {
    await expect(buildServer({ enabled: true, projectTabs: ['technical-aeo', 'report'] }, true, { basePath: '/canonry/' }))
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

  it('ON + origins: exact frame-ancestors header on the root AND on a deep-link fallback', async () => {
    const { app, apiKey, cleanup } = await buildServer({
      enabled: true, allowOrigins: ['https://host.example', 'https://second.example'], views: ['overview'],
    })
    try {
      const root = await app.inject({ method: 'GET', url: '/' })
      expect(root.statusCode).toBe(200)
      expect(root.headers['content-security-policy']).toBe('frame-ancestors https://host.example https://second.example')
      expect(root.headers['x-frame-options']).toBeUndefined()
      // The injected client block opts the SPA into chromeless render.
      expect(root.body).toContain('"embed":{"enabled":true')
      expect(root.body).toContain('"projectTabs":["overview"]')
      expect(root.body).toContain('"views":["overview"]')
      expect(root.body).not.toContain('"theme"')
      // No 'unsafe-inline' is forced — the inline config script still ships.
      expect(injectedConfig(root.body)).not.toHaveProperty('build')
      expect(root.headers['content-security-policy']).not.toContain('unsafe-inline')

      // A deep-linked embed (/projects/x) is served by the notFound fallback,
      // which must carry the SAME framing header.
      const deep = await app.inject({ method: 'GET', url: '/projects/acme' })
      expect(deep.statusCode).toBe(200)
      expect(deep.headers['content-security-policy']).toBe('frame-ancestors https://host.example https://second.example')
      expect(injectedConfig(deep.body)).not.toHaveProperty('build')

      // Only HTML documents should carry the framing policy.
      const asset = await app.inject({ method: 'GET', url: '/app.js' })
      expect(asset.statusCode).toBe(200)
      expect(asset.headers['content-security-policy']).toBeUndefined()
      const missing = await app.inject({
        method: 'GET',
        url: '/api/v1/this-route-does-not-exist',
        headers: { authorization: `Bearer ${apiKey}` },
      })
      expect(missing.statusCode).toBe(404)
      expect(missing.headers['content-type']).toContain('application/json')
      expect(missing.headers['content-security-policy']).toBeUndefined()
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

  it('ignores all per-request embed overrides outside embed mode', async () => {
    const { app, cleanup } = await buildServer()
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/',
        headers: {
          'x-canonry-embed-tabs': 'overview',
          'x-canonry-embed-theme': '{"mode":"light"}',
          'x-canonry-embed-query-limit': '10',
          'x-canonry-embed-render-token': 'render.jwt.token',
        },
      })
      expect(injectedConfig(res.body)).toEqual({ build: defaultBuild })
      expect(res.body).not.toContain('embed')
      expect(res.body).not.toContain('render.jwt.token')
    } finally {
      await cleanup()
    }
  })

  it('escapes embed headers and scopes theme, token and query limits to one document', async () => {
    const { app, cleanup } = await buildServer({ enabled: true })
    try {
      const payload = '</script><img src=x onerror=alert(1)>'
      for (const [name, value] of Object.entries({
        'x-canonry-embed-tabs': payload,
        'x-canonry-embed-render-token': payload,
        'x-canonry-embed-theme': JSON.stringify({ accent: payload }),
      })) {
        const res = await app.inject({ method: 'GET', url: '/', headers: { [name]: value } })
        expect(res.body, name).not.toContain('</script><img')
        expect(res.body, name).toContain('\\u003c/script\\u003e\\u003cimg')
      }

      const scoped = await app.inject({
        method: 'GET',
        url: '/',
        headers: {
          'x-canonry-embed-theme': '{"mode":"light","font":"Inter"}',
          'x-canonry-embed-render-token': 'render.jwt.token',
        },
      })
      expect(scoped.headers['content-security-policy']).toBe("frame-ancestors 'none'")
      expect(scoped.body).toContain('"theme":{"mode":"light"}')
      expect(scoped.body).not.toContain('"font"')
      expect(scoped.body).toContain('"renderToken":"render.jwt.token"')

      const deep = await app.inject({
        method: 'GET',
        url: '/projects/acme',
        headers: { 'x-canonry-embed-theme': '{"mode":"light"}', 'x-canonry-embed-query-limit': '10' },
      })
      expect(deep.body).toContain('"theme":{"mode":"light"}')
      expect(deep.body).toContain('"queries":{"limit":10}')
      expect(deep.body).not.toContain('render.jwt.token')

      const bad = await app.inject({
        method: 'GET',
        url: '/projects/acme',
        headers: { 'x-canonry-embed-query-limit': '10; drop' },
      })
      expect(bad.body).not.toContain('"queries"')
      expect(bad.body).not.toContain('"theme"')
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
