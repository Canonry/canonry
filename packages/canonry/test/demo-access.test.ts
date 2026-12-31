import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isDemoApiReadAllowed, listDemoReadRoutes } from '../src/demo/access.js'

/** Dashboard reads the demo refuses on purpose, by the reason. Its pages leave them out or show nothing. */
const REFUSED_DASHBOARD_READS: Readonly<Record<string, readonly string[]>> = {
  'Belongs to setting up or running an installation': [
    '/api/v1/auth/chatgpt/models', '/api/v1/auth/chatgpt/status', '/api/v1/cdp/status', '/api/v1/settings',
    '/api/v1/settings/providers/:name', '/api/v1/settings/seo', '/api/v1/telemetry', '/api/v1/projects/:name/setup',
    '/api/v1/keys', '/api/v1/status', '/api/v1/web-analytics/providers', '/api/v1/projects/:name/web-analytics/status',
  ],
  'Asks Google, Bing or Common Crawl while the visitor waits': [
    '/api/v1/backlinks/latest-release', '/api/v1/projects/:name/bing/sites', '/api/v1/projects/:name/ga/properties', '/api/v1/projects/:name/gbp/accounts',
    '/api/v1/projects/:name/google-ads/customers', '/api/v1/projects/:name/google/gsc/sitemaps', '/api/v1/projects/:name/gtm/accounts',
    '/api/v1/projects/:name/gtm/accounts/:accountId/containers', '/api/v1/projects/:name/gtm/accounts/:accountId/containers/:containerId/workspaces',
  ],
  'Prepares an action, and the demo refuses every action': [
    '/api/v1/projects/:name/discover/sessions/:id/promote', '/api/v1/projects/:name/google/connections/:type/sign-ins', '/api/v1/projects/:name/run-admission',
    '/api/v1/projects/:name/run-preview', '/api/v1/projects/:name/sentiment/backfill-preview', '/api/v1/projects/:name/gbp/reviews/attempt',
  ],
  'Belongs to the live Aero agent; the demo plays a scripted preview': [
    '/api/v1/projects/:name/agent/conversations', '/api/v1/projects/:name/agent/conversations/:id', '/api/v1/projects/:name/agent/providers',
  ],
  'The sample has none, and the page leaves its section out': [
    '/api/v1/projects/:name/bing/crawl-stats', '/api/v1/projects/:name/bing/keyword-demand', '/api/v1/projects/:name/bing/page-queries',
    '/api/v1/projects/:name/bing/pages', '/api/v1/projects/:name/bing/queries', '/api/v1/projects/:name/bing/query-pages',
    '/api/v1/projects/:name/bing/site', '/api/v1/projects/:name/bing/sitemaps', '/api/v1/projects/:name/bing/traffic',
    '/api/v1/projects/:name/sentiment', '/api/v1/projects/:name/sentiment/compare', '/api/v1/projects/:name/sentiment/evidence',
    '/api/v1/projects/:name/sentiment/jobs', '/api/v1/projects/:name/sentiment/jobs/:jobId',
    '/api/v1/projects/:name/sitemaps', '/api/v1/projects/:name/web-analytics/ai-referrals',
  ],
  'The sample rates no answers; the row in Project settings says Unavailable': ['/api/v1/projects/:name/sentiment/settings'],
  'Only a client embed asks for it': ['/api/v1/projects/:name/competitor-suggestions'],
}

/** Every GET operation of the generated client that the dashboard's source names, as the server registers it. */
function dashboardReads(): string[] {
  const repo = resolve(import.meta.dirname, '../../..')
  const client = readFileSync(join(repo, 'packages/api-client-generated/src/generated/sdk.gen.ts'), 'utf8')
  const routes = new Map([...client.matchAll(/export const (getApiV1\w+) = [\s\S]*?url: '([^']+)'/g)]
    .map(([, operation, url]) => [operation!, url!.replace(/\{(\w+)\}/g, ':$1')]))
  const dashboard = join(repo, 'apps/web/src')
  const names = readdirSync(dashboard, { recursive: true, encoding: 'utf8' }).filter(file => /\.tsx?$/.test(file))
    .flatMap(file => readFileSync(join(dashboard, file), 'utf8').match(/\bgetApiV1\w+/g) ?? [])
  // The client also derives query options, keys and types from an operation's name.
  return [...new Set(names.flatMap(name => routes.get(name) ?? routes.get(name.replace(/(?:Infinite)?(?:Options|QueryKey)$|(?:Data|Error|Response)s?$/, '')) ?? []))]
}

describe('public demo read boundary', () => {
  it('serves every read the dashboard makes, except those refused on purpose', () => {
    const refused = dashboardReads().filter(route => !isDemoApiReadAllowed('GET', route))
    expect(refused.sort(), 'A page of the demo would fail on a read missing here. Add sample data and open the read in DEMO_READ_ROUTES, or list it in REFUSED_DASHBOARD_READS with the reason.')
      .toEqual(Object.values(REFUSED_DASHBOARD_READS).flat().sort())
  })

  it('allows GET and HEAD only on the audited routes', () => {
    const routes = listDemoReadRoutes()
    // The other dashboard reads have live requests in demo-http, demo-server and demo-seed.
    expect(routes).toEqual(expect.arrayContaining([
      '/api/v1/auth/session', '/api/v1/projects/:name/google/gsc/performance',
    ]))
    for (const method of ['GET', 'HEAD']) {
      expect(routes.filter(route => !isDemoApiReadAllowed(method, route)), method).toEqual([])
    }
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      expect(routes.filter(route => isDemoApiReadAllowed(method, route)), method).toEqual([])
    }
  })

  it.each([
    '/api/v1/projects/:name/ads/account', '/api/v1/projects/:name/ads/live-delivery',
    '/api/v1/projects/:name/ads/geo/search', '/api/v1/projects/:name/ads/conversions/pixels',
    '/api/v1/projects/:name/ads/conversions/event-settings', '/api/v1/projects/:name/doctor',
    '/api/v1/auth/login', '/api/v1/auth/users', '/api/v1/mcp', '/api/v1/unknown-future-read',
    '/api/v1/projects/:name/unknown-future-read', '/api/v1/projects/:name/google/callback',
    // The live Aero agent stays closed; only the scripted preview above is a read.
    '/api/v1/projects/:name/agent/transcript', '/api/v1/projects/:name/agent/prompt', '/api/v1/projects/:name/agent/memory',
  ])('refuses live, administrative and unreviewed route %s', (route) => {
    expect(isDemoApiReadAllowed('GET', route)).toBe(false)
  })

  it('refuses missing or misleading route identities', () => {
    expect(isDemoApiReadAllowed('GET', undefined)).toBe(false)
    expect(isDemoApiReadAllowed('GET', '/api/v1/projects/:name/overview/extra')).toBe(false)
    expect(isDemoApiReadAllowed('GET', '/api/v1/projects/:name/overview?x=y')).toBe(false)
  })

  it('lists the audited routes as a copy that cannot widen access', () => {
    const routes = listDemoReadRoutes()
    expect(routes.filter(route => !route.startsWith('/api/v1/'))).toEqual([])
    routes.push('/api/v1/settings')
    expect(isDemoApiReadAllowed('GET', '/api/v1/settings')).toBe(false)
    expect(listDemoReadRoutes()).not.toContain('/api/v1/settings')
  })
})
