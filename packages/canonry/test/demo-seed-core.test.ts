import Fastify, { type FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { eq } from 'drizzle-orm'
import { parseStoredMeasurementPlanAnyVersion, type MeasurementPlanV2 } from '@canonry/canonry-contracts'
import { measurementPlans, measurementPlanVersions, projects, type DatabaseClient } from '@canonry/canonry-db'
import { apiRoutes } from '@canonry/canonry-api-routes'
import { createDemoSeedContext } from '../src/demo/types.js'
import { HARBOR_MARKETS } from '../src/demo/portfolio.js'
import { seedDemoCore } from '../src/demo/seed-core.js'

const NOW = new Date('2026-09-09T12:00:00.000Z')

describe('seedDemoCore', () => {
  let db: DatabaseClient
  let app: FastifyInstance

  beforeAll(async () => {
    db = createTestDatabase()
    seedDemoCore(db, createDemoSeedContext(NOW))
    app = Fastify()
    app.register(apiRoutes, { db, skipAuth: true })
    await app.ready()
  })

  afterAll(async () => {
    await app?.close()
    db?.$client.close()
  })

  it('populates the simple report with classified questions, cited and missing answers, and six weekly snapshots', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/summit-roofing/visibility-report?queryClass=all' })

    expect(response.statusCode).toBe(200)
    const body = response.json() as {
      selection: { mode: string }
      populations: Array<{ queryClass: string; trend: unknown[]; summary: { citationCoverage: { rate: number | null } } }>
    }
    expect(body.selection.mode).toBe('simple')
    expect(body.populations.every(population => population.trend.length === 6)).toBe(true)
    expect(new Set(body.populations.map(population => population.queryClass))).toEqual(new Set(['branded', 'non-brand', 'unknown']))
    expect(body.populations.find(population => population.queryClass === 'non-brand')!.summary.citationCoverage.rate).toBeLessThan(1)
  })

  it('measures every simple query under the names it is tracked by today, and files each under a topic', async () => {
    const tracking = await app.inject('/api/v1/projects/summit-roofing/query-tracking')
    expect(tracking.statusCode, tracking.body).toBe(200)
    const { tracked } = tracking.json() as { tracked: Array<{ queryText: string; state: string }> }
    expect(tracked.filter(query => query.state !== 'tracked')).toEqual([])
    const topics = await app.inject('/api/v1/projects/summit-roofing/topics')
    expect(topics.statusCode, topics.body).toBe(200)
    const body = topics.json() as { topics: Array<{ name: string; queries: string[] }>; unassigned: string[] }
    expect(body.topics.map(topic => [topic.name, topic.queries.length])).toEqual([['New roofs and gutters', 4], ['Repairs and leaks', 3], ['Before you hire', 3]])
    expect(body.unassigned).toEqual([])
    expect(tracked).toHaveLength(10)
  })

  function loadPlan(): MeasurementPlanV2 {
    const project = db.select().from(projects).where(eq(projects.name, 'harbor-resorts')).get()!
    const planRow = db.select().from(measurementPlans).where(eq(measurementPlans.projectId, project.id)).get()!
    const versionRow = db.select().from(measurementPlanVersions).where(eq(measurementPlanVersions.id, planRow.activeVersionId)).get()!
    return parseStoredMeasurementPlanAnyVersion(versionRow.canonicalJson) as MeasurementPlanV2
  }

  it('keeps every market under its matching group in the plan and comparable history', async () => {
    const plan = loadPlan()
    const response = await app.inject('/api/v1/projects/harbor-resorts/visibility-report?queryClass=non-brand')
    expect(response.statusCode).toBe(200)
    const { populations, scopeOptions } = response.json() as {
      populations: Array<{ trend: Array<{ continuity: { state: string } }> }>
      scopeOptions: Array<{ id: string; kind: string; parentGroupIds?: string[]; marketKeys?: string[] }>
    }
    const trend = populations[0]!.trend
    expect(trend).toHaveLength(6)
    expect(trend.slice(1).map(point => point.continuity.state)).toEqual(Array(5).fill('comparable'))

    const markets = scopeOptions.filter(option => option.kind === 'market')
    const groups = scopeOptions.filter(option => option.kind === 'group')
    expect(markets).toHaveLength(3)
    expect(groups).toHaveLength(3)
    expect(plan.reportingScopes).toHaveLength(3)
    expect(HARBOR_MARKETS.map(market => market.key).sort()).toEqual(['coastal-maine', 'key-west', 'pacific-northwest'])
    for (const market of HARBOR_MARKETS) {
      const id = `market-${market.key}`
      const scope = plan.reportingScopes!.find(candidate => candidate.stableKey === id)!
      const group = plan.groups.find(candidate => candidate.stableKey === id)!
      expect(scope.groupKey).toBe(id)
      expect(new Set(scope.usageEdges.map(edge => edge.targetKey))).toEqual(new Set(group.targetKeys))
      expect(markets.find(option => option.id === id)?.parentGroupIds).toEqual([id])
      const root = groups.find(option => option.id === id)!
      expect(root.parentGroupIds ?? []).toEqual([])
      expect(root.marketKeys).toEqual([id])
    }
  })

  it('populates the custom portfolio overview and property evidence from a reviewed v2 plan', async () => {
    const overview = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/harbor-resorts/measurement-overview?scope=property&targetKey=harbor-key-west-1',
    })
    const evidence = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/harbor-resorts/measurement-property-evidence?targetKey=harbor-key-west-1&queryClass=non-brand&shape=answers',
    })

    expect(overview.statusCode).toBe(200)
    expect(evidence.statusCode).toBe(200)
    const overviewBody = overview.json() as { scope: { kind: string }; properties: { items: Array<{ targetKey: string }> } }
    const evidenceBody = evidence.json() as {
      queryClass: string
      measurement: { state: string }
      answers: { items: Array<{ provider: string; cited: boolean | null }> }
    }
    expect(overviewBody.scope.kind).toBe('property')
    expect(overviewBody.properties.items.map(target => target.targetKey)).toContain('harbor-key-west-1')
    expect(evidenceBody.queryClass).toBe('non-brand')
    expect(evidenceBody.measurement.state).toBe('complete')
    expect(evidenceBody.answers.items.map(answer => answer.provider)).toEqual(expect.arrayContaining(['openai', 'gemini', 'claude']))
    expect(evidenceBody.answers.items.some(answer => answer.cited === false)).toBe(true)
  })
})
