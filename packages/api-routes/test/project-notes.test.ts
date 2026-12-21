import crypto from 'node:crypto'
import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { apiKeys, auditLog, projectNotes, projects, users } from '@canonry/canonry-db'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiRoutes, hashApiKey } from '../src/index.js'
import { createUserSession, USER_SESSION_COOKIE_NAME } from '../src/user-session.js'

const NOW = '2026-10-15T12:00:00.000Z'

function makeContext(opts: { embedProjectTabs?: string[] } = {}) {
  const db = createTestDatabase()
  const app = Fastify()
  app.register(apiRoutes, {
    db,
    skipAuth: false,
    ...(opts.embedProjectTabs ? { embedProjectTabs: opts.embedProjectTabs } : {}),
  })

  const projectAId = 'proj-a'
  const projectBId = 'proj-b'
  db.insert(projects).values([
    { id: projectAId, name: 'alpha', displayName: 'Alpha', canonicalDomain: 'alpha.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW },
    { id: projectBId, name: 'beta', displayName: 'Beta', canonicalDomain: 'beta.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW },
  ]).run()

  const adminToken = `cnry_${crypto.randomBytes(16).toString('hex')}`
  const readOnlyToken = `cnry_${crypto.randomBytes(16).toString('hex')}`
  const narrowToken = `cnry_${crypto.randomBytes(16).toString('hex')}`
  db.insert(apiKeys).values([
    { id: 'key-admin', name: 'admin', keyHash: hashApiKey(adminToken), keyPrefix: adminToken.slice(0, 10), scopes: ['*'], createdAt: NOW },
    { id: 'key-ro', name: 'ro', keyHash: hashApiKey(readOnlyToken), keyPrefix: readOnlyToken.slice(0, 10), scopes: ['read'], createdAt: NOW },
    { id: 'key-narrow', name: 'narrow', keyHash: hashApiKey(narrowToken), keyPrefix: narrowToken.slice(0, 10), scopes: ['runs.write'], createdAt: NOW },
  ]).run()

  const viewerId = 'user-viewer'
  db.insert(users).values({
    id: viewerId,
    name: 'viewer',
    nameKey: 'viewer',
    passwordHash: 'unused',
    role: 'viewer',
    createdAt: NOW,
    updatedAt: NOW,
  }).run()
  const viewerSession = createUserSession(db, viewerId)

  return { db, app, projectAId, projectBId, adminToken, readOnlyToken, narrowToken, viewerSession }
}

describe('project notes routes', () => {
  const closers: Array<() => Promise<void>> = []
  afterEach(async () => {
    while (closers.length > 0) await closers.pop()!()
  })

  it('supports CRUD with audit log entries and forces clientVisible on embed surfaces', async () => {
    const ctx = makeContext()
    closers.push(() => ctx.app.close())
    await ctx.app.ready()

    const adminHeaders = { authorization: `Bearer ${ctx.adminToken}` }

    // Create internal note
    const internalRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/projects/alpha/notes',
      headers: adminHeaders,
      payload: { occurredOn: '2026-10-10', body: 'Internal pricing rollout', clientVisible: false },
    })
    expect(internalRes.statusCode).toBe(201)
    const internalNote = JSON.parse(internalRes.body) as { id: string; clientVisible: boolean; authorName: string }
    expect(internalNote.clientVisible).toBe(false)
    expect(internalNote.authorName).toBe('API')

    // Create client-visible note
    const publicRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/projects/alpha/notes',
      headers: adminHeaders,
      payload: { occurredOn: '2026-10-12', body: 'Launched new guide page', clientVisible: true },
    })
    expect(publicRes.statusCode).toBe(201)
    const publicNote = JSON.parse(publicRes.body) as { id: string }

    // Control case: workspace admin sees both internal and client-visible notes
    const adminList = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/alpha/notes', headers: adminHeaders })
    expect(adminList.statusCode).toBe(200)
    const adminNotes = (JSON.parse(adminList.body) as { notes: Array<{ id: string }> }).notes
    expect(adminNotes.map(n => n.id)).toEqual([publicNote.id, internalNote.id])

    // Embed guard: x-canonry-embed-tabs forces clientVisible=1 even if caller passes clientVisible=false
    const embedList = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/projects/alpha/notes?clientVisible=false',
      headers: {
        authorization: `Bearer ${ctx.readOnlyToken}`,
        'x-canonry-embed-tabs': 'overview',
      },
    })
    expect(embedList.statusCode).toBe(200)
    const embedNotes = (JSON.parse(embedList.body) as { notes: Array<{ id: string; body: string }> }).notes
    expect(embedNotes.map(n => n.id)).toEqual([publicNote.id])

    // Update note
    const patchRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/alpha/notes/${internalNote.id}`,
      headers: adminHeaders,
      payload: { body: 'Updated internal rollout', clientVisible: true },
    })
    expect(patchRes.statusCode).toBe(200)
    expect((JSON.parse(patchRes.body) as { body: string; clientVisible: boolean }).clientVisible).toBe(true)

    // Cross-project update refused with 404
    const crossRes = await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/projects/beta/notes/${internalNote.id}`,
      headers: adminHeaders,
      payload: { body: 'Wrong project' },
    })
    expect(crossRes.statusCode).toBe(404)
    expect((JSON.parse(crossRes.body) as { error: { code: string } }).error.code).toBe('NOT_FOUND')

    // Delete note
    const delRes = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/alpha/notes/${internalNote.id}`,
      headers: adminHeaders,
    })
    expect(delRes.statusCode).toBe(204)
    expect(ctx.db.select().from(projectNotes).all()).toHaveLength(1)

    // Audit log captured create + update + delete
    const audits = ctx.db.select().from(auditLog).all().map(a => a.action)
    expect(audits.filter(a => a.includes('note')).length).toBeGreaterThanOrEqual(4)
  })

  it('refuses writes from viewers, read-only keys, narrow keys, and embed surfaces', async () => {
    const ctx = makeContext()
    closers.push(() => ctx.app.close())
    await ctx.app.ready()

    const payload = { occurredOn: '2026-10-12', body: 'Should be blocked', clientVisible: false }

    const viewerRes = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/alpha/notes',
      headers: { cookie: `${USER_SESSION_COOKIE_NAME}=${ctx.viewerSession}` }, payload,
    })
    expect(viewerRes.statusCode).toBe(403)
    expect((JSON.parse(viewerRes.body) as { error: { code: string } }).error.code).toBe('FORBIDDEN')

    const roRes = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/alpha/notes',
      headers: { authorization: `Bearer ${ctx.readOnlyToken}` }, payload,
    })
    expect(roRes.statusCode).toBe(403)
    expect((JSON.parse(roRes.body) as { error: { code: string } }).error.code).toBe('FORBIDDEN')

    const narrowRes = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/alpha/notes',
      headers: { authorization: `Bearer ${ctx.narrowToken}` }, payload,
    })
    expect(narrowRes.statusCode).toBe(403)
    expect((JSON.parse(narrowRes.body) as { error: { code: string } }).error.code).toBe('FORBIDDEN')

    const embedWriteRes = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/alpha/notes',
      headers: { authorization: `Bearer ${ctx.adminToken}`, 'x-canonry-embed-tabs': 'overview' }, payload,
    })
    expect(embedWriteRes.statusCode).toBe(403)
    expect((JSON.parse(embedWriteRes.body) as { error: { code: string } }).error.code).toBe('FORBIDDEN')

    // Control: admin succeeds with same payload
    const adminRes = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/alpha/notes',
      headers: { authorization: `Bearer ${ctx.adminToken}` }, payload,
    })
    expect(adminRes.statusCode).toBe(201)
  })
})
