import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Fastify from 'fastify'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, type DatabaseClient } from '@canonry/canonry-db'
import { apiRoutes } from '@canonry/canonry-api-routes'
import type { GbpReviewListResponse } from '@canonry/canonry-contracts'
import { createDemoSeedContext } from '../src/demo/types.js'
import { seedDemoSignals } from '../src/demo/seed-signals.js'
import { seedDemoMarketing } from '../src/demo/seed-marketing.js'
import { demoReadOptions } from '../src/demo/stores.js'

let db: DatabaseClient
const context = createDemoSeedContext(new Date('2026-09-09T12:00:00.000Z'))

beforeEach(() => {
  db = createTestDatabase()
  for (const project of [context.simple, context.portfolio]) {
    db.insert(projects).values({ id: project.id, name: project.name, displayName: project.displayName, canonicalDomain: project.domain, country: 'US', language: 'en', createdAt: context.now.toISOString(), updatedAt: context.now.toISOString() }).run()
  }
})

afterEach(() => db.$client.close())

describe('seedDemoMarketing', () => {
  it('makes stored Google Ads, GTM integrity, and GBP summary reads nonempty without live providers', async () => {
    await seedDemoSignals(db, context)
    seedDemoMarketing(db, context)
    const app = Fastify()
    app.register(apiRoutes, { db, skipAuth: true, ...demoReadOptions(db, context) })
    await app.ready()
    try {
      const project = context.portfolio.name
      const ads = await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/google-ads/performance?window=7d` })
      expect(ads.statusCode).toBe(200)
      expect(ads.json()).toMatchObject({ totals: { impressions: expect.any(Number), conversions: expect.any(Number) } })
      expect(ads.json<{ totals: { impressions: number } }>().totals.impressions).toBeGreaterThan(0)
      const adsStatus = await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/google-ads/status` })
      expect(adsStatus.statusCode).toBe(200)
      expect(adsStatus.json()).toMatchObject({
        connected: true, status: 'connected', selectedCustomer: { customerId: 'demo-customer' },
      })
      const gtmStatus = await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/gtm/status` })
      expect(gtmStatus.statusCode).toBe(200)
      expect(gtmStatus.json()).toMatchObject({ connected: true, status: 'connected' })
      const integrity = await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/conversion-tracking/contracts/demo-signals-${context.portfolio.id}-conversion/integrity` })
      expect(integrity.statusCode).toBe(200)
      expect(integrity.json()).toMatchObject({ assessment: { status: 'runtime-unverified' }, googleAdsSnapshot: { kind: 'inventory' }, gtmSnapshot: { kind: 'container' } })
      const local = await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/gbp/summary` })
      expect(local.statusCode).toBe(200)
      expect(local.json()).toMatchObject({ scope: { locationCount: 1 }, performance: { totals: { WEBSITE_CLICKS: expect.any(Number) } } })
      // The rating beside the reviews is their own average.
      for (const { name } of [context.simple, context.portfolio]) {
        const read = await app.inject({ method: 'GET', url: `/api/v1/projects/${name}/gbp/reviews` })
        const { locations: [location], reviews, total } = read.json<GbpReviewListResponse>()
        expect(total).toBe(5)
        expect(location).toMatchObject({ reviewCount: total, rating: reviews.reduce((sum, review) => sum + review.starRating!, 0) / total })
      }
    } finally {
      await app.close()
    }
  })
})
