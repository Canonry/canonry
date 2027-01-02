import { test, expect } from 'vitest'
import { createSchemaFixture } from './fixture.js'
import {
  projects,
  gaTrafficSnapshots,
} from '../src/index.js'

function seedProject(db: ReturnType<typeof createSchemaFixture>) {
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: 'proj_1',
    name: 'test-project',
    displayName: 'Test Project',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()
}

test('GA snapshots preserve missing, zero and positive direct traffic separately from other channels', () => {
  const db = createSchemaFixture()
  seedProject(db)
  const base = { projectId: 'proj_1', date: '2026-04-29', syncedAt: '2026-04-30T01:00:00Z' }
  db.insert(gaTrafficSnapshots).values([
    { ...base, id: 'a', landingPage: '/pricing?fbclid=foo', landingPageNormalized: '/pricing', sessions: 25, organicSessions: 4, directSessions: 7, users: 18 },
    { ...base, id: 'b', landingPage: '/about', sessions: 10, organicSessions: 2, users: 8 },
    { ...base, id: 'c', landingPage: '/contact', sessions: 5, organicSessions: 5, directSessions: 0, users: 4 },
  ]).run()
  expect(db.select().from(gaTrafficSnapshots).orderBy(gaTrafficSnapshots.id).all()).toMatchObject([
    { landingPage: '/pricing?fbclid=foo', landingPageNormalized: '/pricing', sessions: 25, organicSessions: 4, directSessions: 7 },
    { landingPage: '/about', landingPageNormalized: null, sessions: 10, organicSessions: 2, directSessions: null },
    { landingPage: '/contact', sessions: 5, organicSessions: 5, directSessions: 0 },
  ])
})
