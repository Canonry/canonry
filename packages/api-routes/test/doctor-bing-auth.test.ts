import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { BING_RECONNECT_ELSEWHERE, bingConnectionChanged, bingOAuthClientRefused, bingOAuthNotConfigured, bingSignInEnded, bingSignInNotSaved } from '@canonry/canonry-contracts'
import * as bing from '@canonry/canonry-integration-bing'
import { createTestDatabase } from '../../db/test/fixture.js'
import { auditLog, bingCoverageSnapshots, bingKeywordStats, bingUrlInspections, projects } from '@canonry/canonry-db'
import { BING_AUTH_CHECKS } from '../src/doctor/checks/bing-auth.js'
import type { DoctorContext, ProjectInfo } from '../src/doctor/types.js'
import type { BingConnectionRecord, BingConnectionStore } from '../src/bing.js'

// Mock the bing integration
const getSitesMock = vi.fn()

beforeAll(() => {
  vi.spyOn(bing, 'getSites').mockImplementation((...args) => getSitesMock(...args))
})
afterAll(() => { vi.restoreAllMocks() })

const project: ProjectInfo = {
  id: 'p1',
  name: 'demo',
  canonicalDomain: 'example.com',
  displayName: 'Demo',
}

function buildStore(connection?: Partial<BingConnectionRecord>): BingConnectionStore {
  const conn: BingConnectionRecord | undefined = connection
    ? {
        domain: 'example.com',
        apiKey: 'bing-api-key',
        siteUrl: 'https://example.com/',
        createdAt: '2026-04-01T00:00:00.000Z',
        updatedAt: '2026-04-01T00:00:00.000Z',
        ...connection,
      } as BingConnectionRecord
    : undefined

  return {
    getConnection: () => conn,
    upsertConnection: (record) => record,
    updateConnection: () => conn,
    deleteConnection: () => true,
  }
}

function ctx(overrides: Partial<DoctorContext>): DoctorContext {
  return {
    db: {} as DoctorContext['db'],
    project,
    bingConnectionStore: buildStore({}),
    ...overrides,
  }
}

/**
 * A migrated database holding project `p1`, `p2` on another domain, and `p3`
 * on the same domain as `p1`, removed when the test ends.
 */
function projectDb() {
  const db = createTestDatabase()
  onTestFinished(() => { db.$client.close() })
  const now = '2026-04-01T00:00:00.000Z'
  db.insert(projects).values({ id: 'p1', name: 'demo', displayName: 'Demo', canonicalDomain: 'example.com', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  db.insert(projects).values({ id: 'p2', name: 'sibling', displayName: 'Sibling', canonicalDomain: 'sibling.example.com', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  db.insert(projects).values({ id: 'p3', name: 'twin', displayName: 'Twin', canonicalDomain: 'example.com', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  return db
}

type Db = ReturnType<typeof projectDb>

/** Each kind of Bing data a connected project stores, as its route or sync writes it. */
const STORED_BING_DATA: Record<string, (db: Db, projectId: string) => void> = {
  'a coverage snapshot': (db, projectId) => {
    db.insert(bingCoverageSnapshots).values({ id: `cov-${projectId}`, projectId, date: '2026-04-02', indexed: 3, notIndexed: 1, unknown: 0, createdAt: '2026-04-02T00:00:00.000Z' }).run()
  },
  'a URL inspection': (db, projectId) => {
    db.insert(bingUrlInspections).values({ id: `insp-${projectId}`, projectId, url: 'https://example.com/', inIndex: true, inspectedAt: '2026-04-02T00:00:00.000Z', createdAt: '2026-04-02T00:00:00.000Z' }).run()
  },
  'keyword stats': (db, projectId) => {
    db.insert(bingKeywordStats).values({ id: `kw-${projectId}`, projectId, query: 'example query', syncedAt: '2026-04-02T00:00:00.000Z', createdAt: '2026-04-02T00:00:00.000Z' }).run()
  },
}

/** The audit row the Bing connect and disconnect routes write: the acting project, and the connection's domain. */
function auditBing(db: Db, projectId: string, action: 'bing.connected' | 'bing.disconnected', createdAt: string, domain = 'example.com') {
  db.insert(auditLog).values({ id: `${action}-${projectId}-${createdAt}`, projectId, actor: 'api', action, entityType: 'bing_connection', entityId: domain, createdAt }).run()
}

beforeEach(() => {
  getSitesMock.mockReset()
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('bing.auth.connection', () => {
  const check = BING_AUTH_CHECKS.find(c => c.id === 'bing.auth.connection')!

  it('returns ok when API key is valid', async () => {
    getSitesMock.mockResolvedValue([{ Url: 'https://example.com/', IsVerified: true }])
    const result = await check.run(ctx({}))
    expect(result.status).toBe('ok')
    expect(result.code).toBe('bing.auth.connected')
  })

  // Bing is optional. A project that never connected it used to fail this
  // check on every pass, so every such project was permanently degraded.
  it('skips as not-connected when the project has no connection and no stored Bing data', async () => {
    const db = projectDb()
    // Another project's Bing data is not this project's footprint.
    STORED_BING_DATA['a coverage snapshot']!(db, 'p2')
    const result = await check.run(ctx({ db, bingConnectionStore: buildStore() }))
    expect(result.status).toBe('skipped')
    expect(result.code).toBe('bing.auth.not-connected')
    expect(result.summary).toBe('demo has not connected Bing Webmaster Tools.')
    expect(result.remediation).toBe('Optional: run `canonry bing connect demo --api-key <key>` or `canonry bing connect demo --sign-in` to track Bing indexing.')
  })

  it.each(Object.keys(STORED_BING_DATA))('fails as no-connection when the connection is gone but the project stored %s', async (kind) => {
    const db = projectDb()
    STORED_BING_DATA[kind]!(db, 'p1')
    const result = await check.run(ctx({ db, bingConnectionStore: buildStore() }))
    expect(result.status).toBe('fail')
    expect(result.code).toBe('bing.auth.no-connection')
    expect(result.remediation).toBe('Run `canonry bing connect demo --api-key <key>` or `canonry bing connect demo --sign-in` to authorize.')
  })

  it('skips as not-connected after an explicit disconnect, which keeps the stored data', async () => {
    const db = projectDb()
    STORED_BING_DATA['a coverage snapshot']!(db, 'p1')
    auditBing(db, 'p1', 'bing.connected', '2026-04-01T00:00:00.000Z')
    auditBing(db, 'p1', 'bing.disconnected', '2026-04-03T00:00:00.000Z')
    const result = await check.run(ctx({ db, bingConnectionStore: buildStore() }))
    expect(result).toMatchObject({ status: 'skipped', code: 'bing.auth.not-connected' })
  })

  it('fails as no-connection when the project reconnected after a disconnect and then lost the connection', async () => {
    const db = projectDb()
    STORED_BING_DATA['a coverage snapshot']!(db, 'p1')
    auditBing(db, 'p1', 'bing.disconnected', '2026-04-03T00:00:00.000Z')
    auditBing(db, 'p1', 'bing.connected', '2026-04-04T00:00:00.000Z')
    // A later disconnect of another domain's connection does not speak for this one.
    auditBing(db, 'p2', 'bing.disconnected', '2026-04-05T00:00:00.000Z', 'sibling.example.com')
    const result = await check.run(ctx({ db, bingConnectionStore: buildStore() }))
    expect(result).toMatchObject({ status: 'fail', code: 'bing.auth.no-connection' })
  })

  // The connection is keyed by domain, so every project on the domain stores
  // Bing data through it, while the audit row names only the project that ran
  // the command. Read per project, the others failed forever after a
  // deliberate disconnect, and could not clear it: with no connection left,
  // their own disconnect is refused before it writes anything.
  it('skips as not-connected for another project on the domain after its owner disconnected', async () => {
    const db = projectDb()
    const twin: ProjectInfo = { id: 'p3', name: 'twin', canonicalDomain: 'example.com', displayName: 'Twin' }
    STORED_BING_DATA['a URL inspection']!(db, 'p3')
    auditBing(db, 'p1', 'bing.connected', '2026-04-01T00:00:00.000Z')
    auditBing(db, 'p1', 'bing.disconnected', '2026-04-03T00:00:00.000Z')
    const result = await check.run(ctx({ db, project: twin, bingConnectionStore: buildStore() }))
    expect(result).toMatchObject({ status: 'skipped', code: 'bing.auth.not-connected', summary: 'twin has not connected Bing Webmaster Tools.' })
  })

  it('fails as no-connection for another project on the domain when the connection was lost, not disconnected', async () => {
    const db = projectDb()
    const twin: ProjectInfo = { id: 'p3', name: 'twin', canonicalDomain: 'example.com', displayName: 'Twin' }
    STORED_BING_DATA['a URL inspection']!(db, 'p3')
    auditBing(db, 'p1', 'bing.connected', '2026-04-01T00:00:00.000Z')
    const result = await check.run(ctx({ db, project: twin, bingConnectionStore: buildStore() }))
    expect(result).toMatchObject({ status: 'fail', code: 'bing.auth.no-connection' })
  })

  it('returns verification-failed when Bing API returns error', async () => {
    getSitesMock.mockRejectedValue(new Error('Invalid API Key'))
    const result = await check.run(ctx({}))
    expect(result.status).toBe('fail')
    expect(result.code).toBe('bing.auth.verification-failed')
    expect(result.details).toMatchObject({ error: 'Invalid API Key' })
  })

  it('names what stops a sign-in, and fails once for it', async () => {
    const signIn = { accountKey: 'account', accessToken: async () => 'token', ended: () => bingSignInEnded('demo') }
    const context = ctx({ bingConnectionStore: { ...buildStore({ apiKey: undefined }), getCredential: () => signIn } })
    const siteAccess = BING_AUTH_CHECKS.find(c => c.id === 'bing.auth.site-access')!
    for (const { error, code, summary, says } of [
      { error: bingSignInEnded('demo'), code: 'bing.auth.sign-in-ended', summary: 'The Bing sign-in ended.', says: '`canonry bing connect demo --sign-in`' },
      { error: bingSignInEnded(null), code: 'bing.auth.sign-in-ended', summary: 'The Bing sign-in ended.', says: BING_RECONNECT_ELSEWHERE },
      { error: bingOAuthClientRefused(), code: 'bing.auth.oauth-client-refused', summary: "Bing refused this instance's OAuth client.", says: '`canonry settings bing --client-id' },
      { error: bingOAuthNotConfigured(), code: 'bing.auth.oauth-not-configured', summary: 'Signing in to Bing is not set up on this instance.', says: '`canonry settings bing --client-id' },
      { error: bingConnectionChanged(), code: 'bing.auth.connection-changed', summary: 'The Bing connection changed while Canonry was using it.', says: 'Try again.' },
      { error: bingSignInNotSaved(), code: 'bing.auth.sign-in-not-saved', summary: 'Canonry could not save the renewed Bing sign-in.', says: 'Make sure that the server can write its config.yaml' },
    ]) {
      getSitesMock.mockRejectedValue(error)
      expect(await check.run(context)).toMatchObject({ status: 'fail', code, summary, remediation: expect.stringContaining(says) })
      expect(await siteAccess.run(context)).toMatchObject({ status: 'skipped', code: 'bing.auth.token-unresolved', remediation: null })
    }

    // Bing being away says nothing about the sign-in, so nobody is sent to sign in again.
    getSitesMock.mockRejectedValue(new Error('fetch failed'))
    expect(await check.run(context)).toMatchObject({
      status: 'fail', code: 'bing.auth.verification-failed', summary: 'Canonry could not check the sign-in to Bing. fetch failed',
      remediation: 'Bing did not end the sign-in. Run the check again in a few minutes.',
    })
    expect(await siteAccess.run(context)).toMatchObject({ status: 'fail' })
    getSitesMock.mockResolvedValue([{ Url: 'https://example.com/', IsVerified: true }])
    expect(await check.run(context)).toMatchObject({ status: 'ok', code: 'bing.auth.connected', summary: 'The sign-in to Bing works and can list sites.' })
    expect(await siteAccess.run(context)).toMatchObject({ status: 'ok', code: 'bing.auth.site-verified' })
    expect(getSitesMock).toHaveBeenLastCalledWith(signIn)

    // A record without a key or a sign-in. Only the project that made the connection may connect again,
    // unless it was deleted or, like p2, has another domain.
    const db = projectDb()
    const itself = 'Run `canonry bing connect demo --api-key <key>` or `canonry bing connect demo --sign-in` to re-authorize.'
    for (const [createdByProjectId, remediation] of [['p1', itself], ['p2', itself], ['deleted', itself], ['p3', BING_RECONNECT_ELSEWHERE]]) {
      const empty = ctx({ db, bingConnectionStore: buildStore({ apiKey: undefined, createdByProjectId }) })
      expect(await check.run(empty)).toMatchObject({ status: 'fail', code: 'bing.auth.no-api-key', remediation })
    }
  })
})

describe('bing.auth.site-access', () => {
  const check = BING_AUTH_CHECKS.find(c => c.id === 'bing.auth.site-access')!

  it('returns ok when site is verified and matches', async () => {
    getSitesMock.mockResolvedValue([{ Url: 'https://example.com/', IsVerified: true }])
    const result = await check.run(ctx({}))
    expect(result.status).toBe('ok')
    expect(result.code).toBe('bing.auth.site-verified')
  })

  it('returns no-site-selected when siteUrl is missing', async () => {
    const result = await check.run(ctx({ bingConnectionStore: buildStore({ siteUrl: null }) }))
    expect(result.status).toBe('fail')
    expect(result.code).toBe('bing.auth.no-site-selected')
  })

  it('returns site-not-found when site is missing from Bing list, and the account\'s other sites only to an administrator', async () => {
    getSitesMock.mockResolvedValue([{ Url: 'https://other.com/', IsVerified: true }])
    const configuredSite = 'https://example.com/'
    // No caller at all is the operator's own CLI.
    for (const [callerIsInstanceAdministrator, details] of [
      [undefined, { configuredSite, availableSites: ['https://other.com/'] }],
      [true, { configuredSite, availableSites: ['https://other.com/'] }],
      [false, { configuredSite }],
    ] as const) {
      const result = await check.run(ctx({ callerIsInstanceAdministrator }))
      expect(result).toMatchObject({ status: 'fail', code: 'bing.auth.site-not-found' })
      expect(result.details).toEqual(details)
    }
  })

  it('returns site-not-verified when site is in list but not verified', async () => {
    getSitesMock.mockResolvedValue([{ Url: 'https://example.com/', IsVerified: false }])
    const result = await check.run(ctx({}))
    expect(result.status).toBe('fail')
    expect(result.code).toBe('bing.auth.site-not-verified')
  })
})
