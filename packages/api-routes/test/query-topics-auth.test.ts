import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, projects, queries, queryTopicMembers, queryTopics, users } from '@canonry/canonry-db'
import { apiRoutes, createUserSession, hashApiKey, USER_SESSION_COOKIE_NAME } from '../src/index.js'
import { VIEWER_DENIED_MESSAGE } from '../src/auth.js'

const NOW = '2026-06-01T00:00:00.000Z'
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
})

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT'
interface Route { method: Method; url: (project: string) => string; payload?: object; allowed?: number }

/** Every topic write route, each with a body that changes something, in an order that succeeds when allowed. */
const WRITES: Route[] = [
  { method: 'POST', url: project => `/api/v1/projects/${project}/topics`, payload: { name: 'Urgent care' }, allowed: 201 },
  { method: 'PATCH', url: project => `/api/v1/projects/${project}/topics/Therapy`, payload: { description: 'Talk therapy', sortOrder: 5 }, allowed: 200 },
  { method: 'PUT', url: project => `/api/v1/projects/${project}/topic-assignments`, payload: { topic: null, queries: ['therapist near me'] }, allowed: 200 },
  { method: 'DELETE', url: project => `/api/v1/projects/${project}/topics/Therapy`, allowed: 200 },
]

/** Every read that lists topics or narrows to one. */
const READS: Route[] = [
  { method: 'GET', url: project => `/api/v1/projects/${project}/topics` },
  { method: 'GET', url: project => `/api/v1/projects/${project}/visibility-stats?groupBy=topic` },
  { method: 'GET', url: project => `/api/v1/projects/${project}/visibility-stats?topic=Therapy` },
  { method: 'GET', url: project => `/api/v1/projects/${project}/analytics/metrics?topic=Therapy` },
]

const READ_ONLY_MESSAGE = 'This API key is read-only and cannot perform write operations.'
const NARROW_REMEDIATION = 'Use a key that holds "*" (`canonry key create --name <name>` makes one), or one that holds the scope this operation needs.'
const NARROW_MESSAGE = `This credential holds only "ads.write", which does not cover this operation. ${NARROW_REMEDIATION}`
const OTHER_PROJECT_MESSAGE = 'This API key is scoped to a different project.'

function setup() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-topic-auth-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const projectNames = new Map<string, string>()
  for (const name of ['clinic-a', 'clinic-b']) {
    const projectId = crypto.randomUUID()
    projectNames.set(projectId, name)
    db.insert(projects).values({
      id: projectId, name, displayName: name, canonicalDomain: `${name}.example`, country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
    }).run()
    for (const query of ['therapist near me', 'urgent care open now']) {
      db.insert(queries).values({ id: crypto.randomUUID(), projectId, query, createdAt: NOW }).run()
    }
    const topicId = crypto.randomUUID()
    db.insert(queryTopics).values({
      id: topicId, projectId, name: 'Therapy', nameKey: 'therapy', description: null, sortOrder: 0, createdAt: NOW, updatedAt: NOW,
    }).run()
    db.insert(queryTopicMembers).values({ projectId, queryKey: 'therapist near me', topicId, createdAt: NOW }).run()
  }
  const clinicA = [...projectNames].find(([, name]) => name === 'clinic-a')![0]
  const tokens = new Map<string, string>()
  for (const [id, scopes, projectId] of [
    ['reader', ['read'], null],
    ['ads-only', ['ads.write'], null],
    ['clinic-a-only', ['*'], clinicA],
  ] as const) {
    const token = `cnry_topic_auth_${id.replace(/-/g, '_')}`
    tokens.set(id, token)
    db.insert(apiKeys).values({
      id, name: id, keyHash: hashApiKey(token), keyPrefix: token.slice(0, 9), scopes: [...scopes], projectId, createdAt: NOW,
    }).run()
  }
  db.insert(users).values({ id: 'viewer', name: 'Viewer', nameKey: 'viewer', passwordHash: 'unused', role: 'viewer', createdAt: NOW }).run()
  const app = Fastify()
  app.register(apiRoutes, { db })
  cleanups.push(async () => {
    await app.close()
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
  const as = {
    key: (id: string): Record<string, string> => ({ authorization: `Bearer ${tokens.get(id)}` }),
    viewer: (): Record<string, string> => ({ cookie: `${USER_SESSION_COOKIE_NAME}=${createUserSession(db, 'viewer')}` }),
  }
  /** Both projects' topics and members, by project name, to prove what a write did or did not change. */
  const state = () => ({
    topics: db.select().from(queryTopics).all()
      .map(row => ({ project: projectNames.get(row.projectId), name: row.name, description: row.description, sortOrder: row.sortOrder, updatedAt: row.updatedAt }))
      .sort((a, b) => `${a.project}/${a.name}`.localeCompare(`${b.project}/${b.name}`)),
    members: db.select().from(queryTopicMembers).all()
      .map(row => ({ project: projectNames.get(row.projectId), query: row.queryKey }))
      .sort((a, b) => `${a.project}/${a.query}`.localeCompare(`${b.project}/${b.query}`)),
  })
  return { app, as, state }
}

async function send(app: ReturnType<typeof Fastify>, route: Route, project: string, headers: Record<string, string>) {
  const res = await app.inject({ method: route.method, url: route.url(project), headers, ...(route.payload ? { payload: route.payload } : {}) })
  return { status: res.statusCode, error: (res.json() as { error?: unknown }).error }
}

describe('query topic routes: who may read and write', () => {
  it('refuses every topic write to a read-only key, a viewer, a narrow key and a key scoped to another project, and changes nothing', async () => {
    const { app, as, state } = setup()
    const before = state()
    const refusals = [
      { who: 'read-only key', headers: as.key('reader'), project: 'clinic-a', error: { code: 'FORBIDDEN', message: READ_ONLY_MESSAGE } },
      { who: 'viewer', headers: as.viewer(), project: 'clinic-a', error: { code: 'FORBIDDEN', message: VIEWER_DENIED_MESSAGE } },
      {
        who: 'ads.write key',
        headers: as.key('ads-only'),
        project: 'clinic-a',
        error: {
          code: 'FORBIDDEN',
          message: NARROW_MESSAGE,
          details: { reason: 'scope-not-granted', grantedScopes: ['ads.write'], requiredScope: null, remediation: NARROW_REMEDIATION },
        },
      },
      { who: 'key scoped to clinic-a', headers: as.key('clinic-a-only'), project: 'clinic-b', error: { code: 'FORBIDDEN', message: OTHER_PROJECT_MESSAGE } },
    ]
    for (const refusal of refusals) {
      for (const route of WRITES) {
        const res = await send(app, route, refusal.project, refusal.headers)
        const label = `${refusal.who}: ${route.method} ${route.url(refusal.project)}`
        expect(res.status, label).toBe(403)
        expect(res.error, label).toEqual(refusal.error)
      }
    }
    expect(state()).toEqual(before)
  })

  it('refuses every topic read to a key scoped to another project', async () => {
    const { app, as } = setup()
    for (const route of READS) {
      const res = await send(app, route, 'clinic-b', as.key('clinic-a-only'))
      expect(res.status, route.url('clinic-b')).toBe(403)
      expect(res.error).toEqual({ code: 'FORBIDDEN', message: OTHER_PROJECT_MESSAGE })
    }
  })

  it('lets a read-only key and a viewer read topics, and a key scoped to the project write only that project', async () => {
    const { app, as, state } = setup()
    for (const [who, headers] of [['read-only key', as.key('reader')], ['viewer', as.viewer()], ['key scoped to clinic-a', as.key('clinic-a-only')]] as const) {
      for (const route of READS) {
        const res = await send(app, route, 'clinic-a', headers)
        expect(res.status, `${who}: ${route.url('clinic-a')}`).toBe(200)
      }
    }
    for (const route of WRITES) {
      const res = await send(app, route, 'clinic-a', as.key('clinic-a-only'))
      expect(res.status, `${route.method} ${route.url('clinic-a')}`).toBe(route.allowed)
    }
    const after = state()
    expect(after.topics.map(({ project, name, description, sortOrder }) => ({ project, name, description, sortOrder }))).toEqual([
      { project: 'clinic-a', name: 'Urgent care', description: null, sortOrder: 1 },
      { project: 'clinic-b', name: 'Therapy', description: null, sortOrder: 0 },
    ])
    expect(after.topics.find(topic => topic.project === 'clinic-b')!.updatedAt).toBe(NOW)
    expect(after.members).toEqual([{ project: 'clinic-b', query: 'therapist near me' }])
  })
})
