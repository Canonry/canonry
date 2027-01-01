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
  const embedToken = `cnry_${crypto.randomBytes(16).toString('hex')}`
  const editorToken = `cnry_${crypto.randomBytes(16).toString('hex')}`
  db.insert(apiKeys).values([
    { id: 'key-admin', name: 'admin', keyHash: hashApiKey(adminToken), keyPrefix: adminToken.slice(0, 10), scopes: ['*'], createdAt: NOW },
    { id: 'key-ro', name: 'ro', keyHash: hashApiKey(readOnlyToken), keyPrefix: readOnlyToken.slice(0, 10), scopes: ['read'], createdAt: NOW },
    { id: 'key-narrow', name: 'narrow', keyHash: hashApiKey(narrowToken), keyPrefix: narrowToken.slice(0, 10), scopes: ['runs.write'], createdAt: NOW },
    { id: 'key-embed', name: 'embed', keyHash: hashApiKey(embedToken), keyPrefix: embedToken.slice(0, 10), scopes: ['read', 'embed'], projectId: projectAId, createdAt: NOW },
    { id: 'key-editor', name: 'editor', keyHash: hashApiKey(editorToken), keyPrefix: editorToken.slice(0, 10), scopes: ['projects.write'], createdAt: NOW },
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

  return { db, app, projectAId, projectBId, adminToken, readOnlyToken, narrowToken, embedToken, editorToken, viewerSession }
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
    const createdId = (JSON.parse(adminRes.body) as { id: string }).id

    // PATCH and DELETE refusal checks for viewer, read-only key, narrow key, and embed proxy
    const unauthorizedHeaders = [
      { cookie: `${USER_SESSION_COOKIE_NAME}=${ctx.viewerSession}` },
      { authorization: `Bearer ${ctx.readOnlyToken}` },
      { authorization: `Bearer ${ctx.narrowToken}` },
      { authorization: `Bearer ${ctx.adminToken}`, 'x-canonry-embed-tabs': 'overview' },
    ]
    for (const headers of unauthorizedHeaders) {
      const patchRefused = await ctx.app.inject({
        method: 'PATCH', url: `/api/v1/projects/alpha/notes/${createdId}`,
        headers, payload: { body: 'Unauthorized edit' },
      })
      expect(patchRefused.statusCode).toBe(403)
      expect((JSON.parse(patchRefused.body) as { error: { code: string } }).error.code).toBe('FORBIDDEN')

      const deleteRefused = await ctx.app.inject({
        method: 'DELETE', url: `/api/v1/projects/alpha/notes/${createdId}`,
        headers,
      })
      expect(deleteRefused.statusCode).toBe(403)
      expect((JSON.parse(deleteRefused.body) as { error: { code: string } }).error.code).toBe('FORBIDDEN')
    }

    // Cross-project GET does not leak project alpha's note; cross-project DELETE returns 404
    const betaList = await ctx.app.inject({
      method: 'GET', url: '/api/v1/projects/beta/notes',
      headers: { authorization: `Bearer ${ctx.adminToken}` },
    })
    expect(betaList.statusCode).toBe(200)
    expect((JSON.parse(betaList.body) as { notes: Array<{ id: string }> }).notes).toEqual([])

    const crossDelete = await ctx.app.inject({
      method: 'DELETE', url: `/api/v1/projects/beta/notes/${createdId}`,
      headers: { authorization: `Bearer ${ctx.adminToken}` },
    })
    expect(crossDelete.statusCode).toBe(404)
    expect((JSON.parse(crossDelete.body) as { error: { code: string } }).error.code).toBe('NOT_FOUND')

    // Control: admin succeeds on PATCH and DELETE on alpha
    const adminPatch = await ctx.app.inject({
      method: 'PATCH', url: `/api/v1/projects/alpha/notes/${createdId}`,
      headers: { authorization: `Bearer ${ctx.adminToken}` }, payload: { body: 'Allowed edit' },
    })
    expect(adminPatch.statusCode).toBe(200)
    const adminDelete = await ctx.app.inject({
      method: 'DELETE', url: `/api/v1/projects/alpha/notes/${createdId}`,
      headers: { authorization: `Bearer ${ctx.adminToken}` },
    })
    expect(adminDelete.statusCode).toBe(204)
  })

  it('hides internal notes from every caller who cannot write them on an embed install, with or without the tab header', async () => {
    const ctx = makeContext({ embedProjectTabs: ['overview'] })
    closers.push(() => ctx.app.close())
    await ctx.app.ready()

    const adminHeaders = { authorization: `Bearer ${ctx.adminToken}` }
    const embedHeaders = {
      authorization: `Bearer ${ctx.readOnlyToken}`,
      'x-canonry-embed-tabs': 'overview',
    }

    const internalRes = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/alpha/notes', headers: adminHeaders,
      payload: { occurredOn: '2026-10-10', body: 'Internal operator note', clientVisible: false },
    })
    expect(internalRes.statusCode).toBe(201)
    const internalId = (JSON.parse(internalRes.body) as { id: string }).id

    const publicRes = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/alpha/notes', headers: adminHeaders,
      payload: { occurredOn: '2026-10-11', body: 'Client-visible note', clientVisible: true },
    })
    expect(publicRes.statusCode).toBe(201)
    const publicId = (JSON.parse(publicRes.body) as { id: string }).id

    // Operator/admin without x-canonry-embed-tabs sees BOTH notes
    const adminList = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/alpha/notes', headers: adminHeaders })
    expect(adminList.statusCode).toBe(200)
    expect((JSON.parse(adminList.body) as { notes: Array<{ id: string }> }).notes.map(n => n.id)).toEqual([publicId, internalId])

    // Embed proxy WITH x-canonry-embed-tabs sees ONLY clientVisible notes (both omitted and false param)
    const embedOmitted = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/alpha/notes', headers: embedHeaders })
    expect(embedOmitted.statusCode).toBe(200)
    expect((JSON.parse(embedOmitted.body) as { notes: Array<{ id: string }> }).notes.map(n => n.id)).toEqual([publicId])

    const embedFalse = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/alpha/notes?clientVisible=false', headers: embedHeaders })
    expect(embedFalse.statusCode).toBe(200)
    expect((JSON.parse(embedFalse.body) as { notes: Array<{ id: string }> }).notes.map(n => n.id)).toEqual([publicId])

    // The proxy sends no tab header for a dashboard on its default sections, so a
    // caller who cannot write notes reads as the client. One who can write them does not.
    for (const [headers, visible] of [
      [{ authorization: `Bearer ${ctx.embedToken}` }, [publicId]],
      [{ authorization: `Bearer ${ctx.readOnlyToken}` }, [publicId]],
      [{ authorization: `Bearer ${ctx.narrowToken}` }, [publicId]],
      [{ cookie: `${USER_SESSION_COOKIE_NAME}=${ctx.viewerSession}` }, [publicId]],
      [{ authorization: `Bearer ${ctx.editorToken}` }, [publicId, internalId]],
    ] as const) {
      const list = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/alpha/notes', headers })
      expect(list.statusCode).toBe(200)
      expect((JSON.parse(list.body) as { notes: Array<{ id: string }> }).notes.map(n => n.id)).toEqual(visible)
    }

    // Embed proxy cannot access history/summary
    const embedSummary = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/alpha/history/summary?days=365', headers: embedHeaders })
    expect(embedSummary.statusCode).toBe(403)
    expect((JSON.parse(embedSummary.body) as { error: { code: string } }).error.code).toBe('FORBIDDEN')
  })

  it('counts log reads a schedule started with an API key as automatic, and the same read by a signed-in person as theirs', async () => {
    const ctx = makeContext()
    closers.push(() => ctx.app.close())
    await ctx.app.ready()
    const read = (id: string, actor: string, action = 'traffic.vercel.synced') => ({ id, projectId: ctx.projectAId, actor, action, entityType: 'traffic_source', entityId: 'source-1', createdAt: NOW })
    ctx.db.insert(auditLog).values([
      read('scheduled', 'api-key:key-admin'), read('hosted', 'api', 'traffic.wordpress.synced'),
      read('queue', 'api', 'traffic.cloudflare.queue-synced'), read('cloud-run', 'api', 'traffic.cloud-run.synced'),
      read('by-hand', 'user:user-viewer'), read('connected', 'api-key:key-admin', 'traffic.source.connected'),
    ]).run()

    const headers = { authorization: `Bearer ${ctx.adminToken}` }
    const summary = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/alpha/history/summary', headers })
    expect(JSON.parse(summary.body)).toMatchObject({ total: 6, person: 2, automatic: 4, automaticDays: [{ day: '2026-10-15', total: 4 }] })
    const byPeople = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/alpha/history?actorClass=person', headers })
    expect((JSON.parse(byPeople.body) as Array<{ id: string }>).map(entry => entry.id).sort()).toEqual(['by-hand', 'connected'])
  })

  it('counts internal and public notes for operators on history summary', async () => {
    const ctx = makeContext()
    closers.push(() => ctx.app.close())
    await ctx.app.ready()

    const adminHeaders = { authorization: `Bearer ${ctx.adminToken}` }
    await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/alpha/notes', headers: adminHeaders,
      payload: { occurredOn: '2026-10-10', body: 'Internal note', clientVisible: false },
    })
    await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/alpha/notes', headers: adminHeaders,
      payload: { occurredOn: '2026-10-11', body: 'Public note', clientVisible: true },
    })

    const adminSummary = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/alpha/history/summary?days=365', headers: adminHeaders })
    expect(adminSummary.statusCode).toBe(200)
    expect((JSON.parse(adminSummary.body) as { notes: number }).notes).toBe(2)

    // No client embeds are set up here, so a read-only key is a teammate's and still reads both.
    const readOnlyList = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/alpha/notes', headers: { authorization: `Bearer ${ctx.readOnlyToken}` } })
    expect(readOnlyList.statusCode).toBe(200)
    expect((JSON.parse(readOnlyList.body) as { notes: Array<{ body: string }> }).notes.map(note => note.body)).toEqual(['Public note', 'Internal note'])

    // Without embed header, even read-only admin-context reads stay refused on history/summary? No, embed header filters and blocks.
    const embedSummary = await ctx.app.inject({
      method: 'GET', url: '/api/v1/projects/alpha/history/summary?days=365',
      headers: { authorization: `Bearer ${ctx.readOnlyToken}`, 'x-canonry-embed-tabs': 'overview' },
    })
    expect(embedSummary.statusCode).toBe(403)
    expect((JSON.parse(embedSummary.body) as { error: { code: string } }).error.code).toBe('FORBIDDEN')
  })
})
