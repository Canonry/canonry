import crypto from 'node:crypto'
import Fastify from 'fastify'
import { beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { insights, projects } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import { useSharedRouteFixture } from './route-fixture.js'
import type { InsightDto } from '@canonry/canonry-contracts'

type Seed = Array<[type: string, severity: string, createdAt: string, dismissed?: boolean]>

// Five insights with distinct types/severities + ascending createdAt so the
// newest-first ordering (and `limit`) is deterministic. One is dismissed.
const FILTER_SEED: Seed = [
  ['regression', 'critical', '2026-06-10T00:00:01.000Z'],
  ['gbp-keyword-drop', 'high', '2026-06-10T00:00:02.000Z'],
  ['gbp-cta-gap', 'medium', '2026-06-10T00:00:03.000Z'],
  ['gbp-description-missing', 'low', '2026-06-10T00:00:04.000Z'],
  ['gain', 'low', '2026-06-10T00:00:05.000Z'],
  ['gbp-metric-drop', 'medium', '2026-06-10T00:00:06.000Z', true],
]

function seedProject(db: ReturnType<typeof createTestDatabase>, name: string, seed: Seed) {
  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId, name, displayName: name, canonicalDomain: `${name}.example.com`,
    country: 'US', language: 'en', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z',
  }).run()

  const ins = (type: string, severity: string, t: string, dismissed = false) => ({
    id: crypto.randomUUID(), projectId, runId: null, type, severity,
    title: `${type} title`, query: 'q', provider: 'test', recommendation: null, cause: null,
    dismissed, createdAt: t,
  })
  db.insert(insights).values(seed.map(([type, severity, t, dismissed]) => ins(type, severity, t, dismissed))).run()
}

function buildApp() {
  const db = createTestDatabase()
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  seedProject(db, 'demo', FILTER_SEED)
  return { app, db }
}

let ctx: ReturnType<typeof buildApp>
beforeAll(async () => {
  ctx = buildApp()
  await ctx.app.ready()
})
useSharedRouteFixture(() => ctx)

async function list(qs: string, project = 'demo') {
  const res = await ctx.app.inject({ method: 'GET', url: `/api/v1/projects/${project}/insights${qs}` })
  return { status: res.statusCode, body: res.json() as InsightDto[] }
}

describe('GET /insights filters', () => {
  it('returns all non-dismissed insights with no filter', async () => {
    const { body } = await list('')
    expect(body.map((i) => i.type).sort()).toEqual(['gain', 'gbp-cta-gap', 'gbp-description-missing', 'gbp-keyword-drop', 'regression'])
  })

  it('--type exact returns only that type', async () => {
    const { body } = await list('?type=gbp-keyword-drop')
    expect(body.map((i) => i.type)).toEqual(['gbp-keyword-drop'])
  })

  it('--type prefix (gbp-*) returns only the gbp family (excludes dismissed)', async () => {
    const { body } = await list('?type=gbp-*')
    expect(body.map((i) => i.type).sort()).toEqual(['gbp-cta-gap', 'gbp-description-missing', 'gbp-keyword-drop'])
  })

  it('--severity is a minimum level (high returns high + critical)', async () => {
    const { body } = await list('?severity=high')
    expect(body.map((i) => i.severity).sort()).toEqual(['critical', 'high'])
  })

  it('--limit caps the newest-first result', async () => {
    const { body } = await list('?limit=2')
    // Newest two non-dismissed: gain (…05) then gbp-description-missing (…04).
    expect(body.map((i) => i.type)).toEqual(['gain', 'gbp-description-missing'])
  })

  it('combines type + severity', async () => {
    const { body } = await list('?type=gbp-*&severity=medium')
    expect(body.map((i) => i.type).sort()).toEqual(['gbp-cta-gap', 'gbp-keyword-drop'])
  })

  it('rejects an invalid severity with 400', async () => {
    const response = await ctx.app.inject('/api/v1/projects/demo/insights?severity=constructor')
    expect(response.statusCode).toBe(400)
    expect(response.json().error.code).toBe('VALIDATION_ERROR')
  })

  it('rejects a non-positive / non-integer limit with 400', async () => {
    expect((await list('?limit=0')).status).toBe(400)
    const malformed = await ctx.app.inject('/api/v1/projects/demo/insights?limit=1.0000000000000001')
    expect(malformed.statusCode).toBe(400)
    expect(malformed.json().error.code).toBe('VALIDATION_ERROR')
  })
})

describe('insight reads and dismissals by id stay inside their project', () => {
  it('refuses another project\u2019s insight id with NOT_FOUND and leaves it undismissed', async () => {
    seedProject(ctx.db, 'other', [['gain', 'low', '2026-06-11T00:00:00.000Z']])
    const [own] = (await list('', 'other')).body
    const [foreign] = (await list('')).body

    // Control: the owning project reads and dismisses its own insight.
    const read = await ctx.app.inject(`/api/v1/projects/other/insights/${own.id}`)
    expect(read.statusCode).toBe(200)
    expect((read.json() as InsightDto).id).toBe(own.id)

    const crossRead = await ctx.app.inject(`/api/v1/projects/other/insights/${foreign.id}`)
    expect(crossRead.statusCode).toBe(404)
    expect(crossRead.json().error.code).toBe('NOT_FOUND')

    const crossDismiss = await ctx.app.inject({ method: 'POST', url: `/api/v1/projects/other/insights/${foreign.id}/dismiss` })
    expect(crossDismiss.statusCode).toBe(404)
    expect(crossDismiss.json().error.code).toBe('NOT_FOUND')
    expect((await list('')).body.map((i) => i.id)).toContain(foreign.id)

    const dismiss = await ctx.app.inject({ method: 'POST', url: `/api/v1/projects/other/insights/${own.id}/dismiss` })
    expect(dismiss.statusCode).toBe(200)
    expect((await list('', 'other')).body).toEqual([])
  })
})

describe('GET /insights order', () => {
  // One analysis stamps every insight it writes with the same createdAt, in the
  // order the generator emitted them; a real sweep stored its wins first.
  const SWEEP = '2026-10-07T09:30:00.697Z'
  const EARLIER_SWEEP = '2026-09-23T09:30:00.000Z'
  const SWEEP_SEED: Seed = [
    ['first-citation', 'medium', SWEEP],
    ['gain', 'low', SWEEP],
    ['regression', 'low', SWEEP],
    ['persistent-gap', 'medium', SWEEP],
    ['competitor-gained', 'high', SWEEP],
    ['regression', 'critical', EARLIER_SWEEP],
  ]

  it('lists the newest analysis first, insights that need action before wins, then most severe, before --limit', async () => {
    seedProject(ctx.db, 'ordered', SWEEP_SEED)
    const { body } = await list('', 'ordered')
    expect(body.map((i) => `${i.type}:${i.severity}`)).toEqual([
      'competitor-gained:high',
      'persistent-gap:medium',
      'regression:low',
      'first-citation:medium',
      'gain:low',
      'regression:critical',
    ])
    const limited = await list('?limit=2', 'ordered')
    expect(limited.body.map((i) => i.type)).toEqual(['competitor-gained', 'persistent-gap'])
  })
})
