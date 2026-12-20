import { test, expect, onTestFinished } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTestDatabase } from './fixture.js'
import {
  projects,
  domainClassifications,
} from '../src/index.js'

function createTempDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-domclass-test-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)
  return { db, dbPath, tmpDir }
}

function cleanup(tmpDir: string) {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}

function seedProject(db: ReturnType<typeof createTempDb>['db'], id = 'proj_1', name = 'test-project') {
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

test('v73 unique index on (project_id, domain) makes re-classification an upsert, not a duplicate', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
  seedProject(db)

  const t0 = '2026-01-01T00:00:00.000Z'
  const t1 = '2026-02-01T00:00:00.000Z'
  const upsert = (competitorType: string, hits: number, updatedAt: string, sessionId: string) =>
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
  upsert('ota-aggregator', 9, t1, 'sess_new') // last write wins

  const rows = db.select().from(domainClassifications).all()
  expect(rows).toHaveLength(1)
  expect(rows[0].domain).toBe('expedia.com')
  expect(rows[0].competitorType).toBe('ota-aggregator')
  expect(rows[0].hits).toBe(9)
  expect(rows[0].sessionId).toBe('sess_new')

  db.delete(projects).run()
  expect(db.select().from(domainClassifications).all()).toEqual([])
})

test('two projects may carry the same domain with different classifications', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
  seedProject(db, 'proj_1', 'p1')
  seedProject(db, 'proj_2', 'p2')

  const now = new Date().toISOString()
  db.insert(domainClassifications).values([
    { id: 'a', projectId: 'proj_1', domain: 'shared.com', competitorType: 'direct-competitor', updatedAt: now },
    { id: 'b', projectId: 'proj_2', domain: 'shared.com', competitorType: 'editorial-media', updatedAt: now },
  ]).run()

  expect(db.select().from(domainClassifications).all()).toHaveLength(2)
})
