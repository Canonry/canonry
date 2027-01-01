import { eq } from 'drizzle-orm'
import { afterEach, expect, test, vi } from 'vitest'
import { claimSearchSite, type BingProject } from '@canonry/canonry-api-routes'
import { RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { archivedConnectionHistory, bingUrlInspections, gscUrlInspections, projects, runs } from '@canonry/canonry-db'
import * as google from '@canonry/canonry-integration-google'
import { bingCredentialFor } from '../src/bing-config.js'
import { executeBingInspectSitemap } from '../src/bing-inspect-sitemap.js'
import { executeBingSync } from '../src/bing-sync.js'
import type { CanonryConfig } from '../src/config.js'
import { executeInspectSitemap } from '../src/gsc-inspect-sitemap.js'
import { executeGscSync } from '../src/gsc-sync.js'
import * as sitemaps from '../src/sitemap-parser.js'

const now = '2026-10-09T12:00:00Z'
const project = { id: 'p', canonicalDomain: 'harborline.example.com' }
const selected = 'https://harborline.example.com/'
const former = 'https://old.harborline.example.com/'

afterEach(() => { vi.restoreAllMocks() })

test('every job puts another site\'s rows away before it asks for its own', async () => {
  const connection = { domain: project.canonicalDomain, createdAt: now, updatedAt: now }
  const bingKey = { apiKey: 'claim-test-key' }
  // A sign-in asks for a new token before anything else.
  const bingSignIn = { oauth: { grantId: 'g', accountKey: 'claim-test-account', accessToken: 'a', refreshToken: 'r', tokenExpiresAt: now } }
  for (const [kind, execute, bingAccess] of [
    [RunKinds['gsc-sync'], executeGscSync, bingKey], [RunKinds['inspect-sitemap'], executeInspectSitemap, bingKey],
    [RunKinds['bing-sync'], executeBingSync, bingKey], [RunKinds['bing-sync'], executeBingSync, bingSignIn],
    [RunKinds['bing-inspect-sitemap'], executeBingInspectSitemap, bingKey],
  ] as const) {
    // An older copy of the file: it names `selected`, while the rows stored since came from `former`.
    const config = {
      google: { clientId: 'id', clientSecret: 'secret', connections: [{ ...connection, connectionType: 'gsc', propertyId: selected, refreshToken: 'r', accessToken: 'a', tokenExpiresAt: '2099-01-01T00:00:00Z' }] },
      bing: { clientId: 'id', clientSecret: 'secret', connections: [{ ...connection, ...bingAccess, siteUrl: selected }] },
    } as unknown as CanonryConfig
    const engine = kind.startsWith('bing') ? 'bing' : 'google'
    const table = engine === 'bing' ? bingUrlInspections : gscUrlInspections
    const db = createTestDatabase()
    db.insert(projects).values({ ...project, name: 'harborline', displayName: 'Harborline', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
    db.insert(runs).values({ id: 'run', projectId: project.id, kind, status: RunStatuses.queued, trigger: RunTriggers.scheduled, createdAt: now }).run()
    for (const site of [selected, former]) {
      claimSearchSite(db, engine, project, site)
      db.insert(table).values({ id: site, projectId: project.id, url: site, inspectedAt: now, createdAt: now }).run()
    }

    const stored = () => db.select({ url: table.url }).from(table).all()
    const atFirstRequest: unknown[] = []
    const refuse = async () => {
      atFirstRequest.push(stored())
      throw new Error('No answer')
    }
    // Bing's client waits and retries when a request throws, but not when Bing refuses the key.
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => refuse().catch(() => new Response('{}', { status: 401 })))
    vi.spyOn(google, 'fetchSearchAnalytics').mockImplementation(refuse)
    vi.spyOn(google, 'fetchGscReport').mockImplementation(refuse)
    vi.spyOn(sitemaps, 'fetchAndParseSitemap').mockImplementation(refuse)
    const getCredential = (signedIn: BingProject) => bingCredentialFor(db, config, signedIn, vi.fn())
    await execute(db, 'run', project.id, { config, getCredential, sleep: async () => {} }).catch(() => {})

    expect(atFirstRequest[0], kind).toEqual([{ url: selected }])
    expect(db.select({ site: archivedConnectionHistory.propertyId }).from(archivedConnectionHistory).where(eq(archivedConnectionHistory.projectId, project.id)).all(), kind)
      .toEqual([{ site: former }])
    db.$client.close()
  }
})
