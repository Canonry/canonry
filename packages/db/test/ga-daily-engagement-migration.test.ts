import { expect, test } from 'vitest'
import { gaDailyTotals, migrate } from '../src/index.js'
import { createSchemaFixture } from './fixture.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

test('GA preserves unknown, zero and measured engagement through an upgrade and another boot', () => {
  const db = createSchemaFixture(115)
  const syncedAt = '2026-07-21T00:00:00Z'
  insertLegacyProject(db, { id: 'p1', createdAt: syncedAt })
  const columns = () => db.$client.prepare("SELECT name FROM pragma_table_info('ga_daily_totals')").pluck().all()
  expect(columns()).not.toContain('engagement_rate')
  insertLegacyRow(db, 'ga_daily_totals', {
    id: 'historical', project_id: 'p1', date: '2026-07-17', sessions: 1420, users: 500,
    synced_at: syncedAt, created_at: syncedAt,
  })
  migrate(db)
  const base = { projectId: 'p1', sessions: 3, users: 2, syncedAt, createdAt: syncedAt }
  db.insert(gaDailyTotals).values([
    { ...base, id: 'unknown', date: '2026-07-18' },
    { ...base, id: 'zero', date: '2026-07-19', engagementRate: 0, newUsers: 0 },
    { ...base, id: 'measured', date: '2026-07-20', sessions: 1420, users: 500, engagementRate: 0.6234, newUsers: 180 },
  ]).run()

  const versions = db.$client.prepare('SELECT version FROM _migrations ORDER BY version').pluck()
  const applied = versions.all()
  expect(applied).toContain(116)
  migrate(db)
  expect(versions.all()).toEqual(applied)
  expect(columns()).toEqual(expect.arrayContaining(['engagement_rate', 'new_users']))
  expect(db.select().from(gaDailyTotals).orderBy(gaDailyTotals.date).all()).toMatchObject([
    { id: 'historical', sessions: 1420, users: 500, engagementRate: null, newUsers: null },
    { id: 'unknown', engagementRate: null, newUsers: null },
    { id: 'zero', engagementRate: 0, newUsers: 0 },
    { id: 'measured', engagementRate: 0.6234, newUsers: 180 },
  ])
})
