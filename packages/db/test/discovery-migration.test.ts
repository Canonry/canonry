import { test, expect, onTestFinished } from 'vitest'
import { createClient, migrate, MIGRATION_VERSIONS, queries, competitors, discoverySessions, discoveryProbes, projects } from '../src/index.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

const now = '2026-07-01T00:00:00.000Z'
const projectId = 'proj_1'

function discoveryDb() {
  const db = createClient(':memory:')
  onTestFinished(() => db.$client.close())
  migrate(db)
  insertLegacyProject(db, { id: projectId, createdAt: now })
  return db
}

test('discovery keeps multiple probes per query and preserves unknown mentions until project deletion', () => {
  const db = discoveryDb()
  db.insert(discoverySessions).values({ id: 'session', projectId, status: 'completed', createdAt: now }).run()

  const common = { sessionId: 'session', projectId, query: 'best boutique hotel williamsburg', createdAt: now }
  db.insert(discoveryProbes).values([
    { ...common, id: 'named', citationState: 'not-cited', answerMentioned: true },
    { ...common, id: 'cited', citationState: 'cited', answerMentioned: false, citedDomains: ['harborline.example.com'] },
    { ...common, id: 'legacy', citationState: 'not-cited' },
  ]).run()
  const probes = db.select().from(discoveryProbes).orderBy(discoveryProbes.id).all()
  expect(probes).toMatchObject([
    { id: 'cited', citationState: 'cited', answerMentioned: false, citedDomains: ['harborline.example.com'] },
    { id: 'legacy', answerMentioned: null },
    { id: 'named', citationState: 'not-cited', answerMentioned: true },
  ])

  db.delete(projects).run()
  expect(db.select().from(discoverySessions).all()).toEqual([])
  expect(db.select().from(discoveryProbes).all()).toEqual([])
})

test('v55 backfills only missing provenance and preserves discovery attribution', () => {
  const db = discoveryDb()
  const attributed = { id: 'attributed', projectId, provenance: 'discovery:sess_1', createdAt: now }
  const legacy = { id: 'legacy', projectId, provenance: null, createdAt: now }
  db.insert(queries).values([
    { ...attributed, query: 'best boutique hotel williamsburg' },
    { ...legacy, query: 'legacy query' },
  ]).run()
  db.insert(competitors).values([
    { ...attributed, domain: 'bluekettle-inn.example.com' },
    { ...legacy, domain: 'legacy.com' },
  ]).run()

  // Retry v55 with its columns already present and partially populated.
  db.$client.exec('DELETE FROM _migrations WHERE version >= 55')
  migrate(db, MIGRATION_VERSIONS.filter(m => m.version <= 55))
  const expected = [{ id: 'attributed', provenance: 'discovery:sess_1' }, { id: 'legacy', provenance: 'cli' }]
  expect(db.select().from(queries).orderBy(queries.id).all()).toMatchObject(expected)
  expect(db.select().from(competitors).orderBy(competitors.id).all()).toMatchObject(expected)
})

test('discovery sessions preserve the linked run and distinguish seed counts from missing diagnostics', () => {
  const db = discoveryDb()
  insertLegacyRow(db, 'discovery_sessions', { id: 'legacy', project_id: projectId, created_at: now })
  db.insert(discoverySessions).values({
    id: 'split', projectId, runId: 'run_xyz', icpDescription: 'Boutique destination hotel in Williamsburg',
    seedProvider: 'gemini', dedupThreshold: 0.85, seedFromAnswerCount: 28, seedFromGroundingCount: 9,
    seedBrandFilteredCount: 0, createdAt: now,
  }).run()

  expect(db.select().from(discoverySessions).orderBy(discoverySessions.id).all()).toMatchObject([
    {
      id: 'legacy', status: 'queued', competitorMap: [], seedFromAnswerCount: null,
      seedFromGroundingCount: null, seedBrandFilteredCount: null,
    },
    {
      id: 'split', runId: 'run_xyz', icpDescription: 'Boutique destination hotel in Williamsburg',
      dedupThreshold: 0.85, seedFromAnswerCount: 28, seedFromGroundingCount: 9, seedBrandFilteredCount: 0,
    },
  ])
})
