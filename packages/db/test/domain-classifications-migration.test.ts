import { eq } from 'drizzle-orm'
import { test, expect } from 'vitest'
import { createSchemaFixture } from './fixture.js'
import {
  projects,
  domainClassifications,
} from '../src/index.js'

function seedProject(db: ReturnType<typeof createSchemaFixture>, id = 'proj_1', name = 'test-project') {
  const now = new Date().toISOString()
  db.insert(projects).values({
    id,
    name,
    displayName: 'Test Project',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()
}

test('reclassification and project deletion leave the other project intact', () => {
  const db = createSchemaFixture()
  seedProject(db)
  seedProject(db, 'proj_2', 'second')

  const t0 = '2026-01-01T00:00:00.000Z'
  const t1 = '2026-02-01T00:00:00.000Z'
  const upsert = (competitorType: typeof domainClassifications.$inferInsert['competitorType'], hits: number, updatedAt: string, sessionId: string) =>
    db.insert(domainClassifications).values({
      id: crypto.randomUUID(),
      projectId: 'proj_1',
      domain: 'expedia.com',
      competitorType,
      hits,
      sessionId,
      updatedAt,
    }).onConflictDoUpdate({
      target: [domainClassifications.projectId, domainClassifications.domain],
      set: { competitorType, hits, sessionId, updatedAt },
    }).run()

  upsert('unknown', 1, t0, 'sess_old')
  db.insert(domainClassifications).values({
    id: 'other', projectId: 'proj_2', domain: 'expedia.com', competitorType: 'editorial-media', updatedAt: t0,
  }).run()
  upsert('ota-aggregator', 9, t1, 'sess_new')
  const read = () => db.select().from(domainClassifications).orderBy(domainClassifications.projectId).all()
  const other = { id: 'other', projectId: 'proj_2', domain: 'expedia.com', competitorType: 'editorial-media', updatedAt: t0 }
  expect(read()).toMatchObject([
    { projectId: 'proj_1', domain: 'expedia.com', competitorType: 'ota-aggregator', hits: 9, sessionId: 'sess_new', updatedAt: t1 },
    other,
  ])
  db.delete(projects).where(eq(projects.id, 'proj_1')).run()
  expect(read()).toMatchObject([other])
})
