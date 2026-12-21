import { test, expect } from 'vitest'
import { eq } from 'drizzle-orm'
import { createSchemaFixture } from './fixture.js'
import {
  gbpReviewSettings,
  projects,
  readAllNegativeReviewMaxStars,
  readNegativeReviewMaxStars,
  writeNegativeReviewMaxStars,
} from '../src/index.js'

test('project overrides are independent through overwrite, reset and project deletion', () => {
  const db = createSchemaFixture()
  const now = '2026-09-27T00:00:00.000Z'
  for (const id of ['p1', 'p2']) {
    db.insert(projects).values({
      id, name: id, displayName: id, canonicalDomain: `${id}.example`, country: 'US', language: 'en', createdAt: now, updatedAt: now,
    }).run()
  }
  expect(readNegativeReviewMaxStars(db, 'p1')).toBeNull()
  expect(readAllNegativeReviewMaxStars(db).size).toBe(0)

  writeNegativeReviewMaxStars(db, 'p1', 2, '2026-09-27T01:00:00.000Z')
  expect(readNegativeReviewMaxStars(db, 'p1')).toBe(2)

  writeNegativeReviewMaxStars(db, 'p1', 4, '2026-09-27T02:00:00.000Z')
  expect(db.select().from(gbpReviewSettings).all()).toEqual([
    { projectId: 'p1', negativeReviewMaxStars: 4, updatedAt: '2026-09-27T02:00:00.000Z' },
  ])

  writeNegativeReviewMaxStars(db, 'p2', 1, '2026-09-27T02:00:00.000Z')
  expect([...readAllNegativeReviewMaxStars(db)].sort()).toEqual([['p1', 4], ['p2', 1]])

  writeNegativeReviewMaxStars(db, 'p1', null, '2026-09-27T03:00:00.000Z')
  expect(readNegativeReviewMaxStars(db, 'p1')).toBeNull()
  expect(readNegativeReviewMaxStars(db, 'p2')).toBe(1)

  db.delete(projects).where(eq(projects.id, 'p2')).run()
  expect(db.select().from(gbpReviewSettings).all()).toEqual([])
})
