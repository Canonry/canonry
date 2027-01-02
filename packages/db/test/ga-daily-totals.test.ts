import { expect, test } from 'vitest'
import { createSchemaFixture } from './fixture.js'

test('a GA total belongs to one project-day and expires with its source run or project', () => {
  const db = createSchemaFixture().$client
  db.exec(`
    INSERT INTO projects (id, name, display_name, canonical_domain, country, language, created_at, updated_at)
      VALUES ('p1','proj','Proj','example.com','US','en','2026-07-20','2026-07-20');
    INSERT INTO runs (id, project_id, kind, status, trigger, created_at)
      VALUES ('run1','p1','ga-sync','completed','manual','2026-07-21');
  `)
  const insert = db.prepare(`INSERT INTO ga_daily_totals
    (id, project_id, date, sessions, users, synced_at, sync_run_id, created_at)
    VALUES (?, 'p1', ?, 100, ?, '2026-07-21', ?, '2026-07-21')`)
  const totals = db.prepare('SELECT date, users FROM ga_daily_totals ORDER BY date')
  const earlier = { date: '2026-07-19', users: 140 }
  insert.run('r1', '2026-07-20', 158, 'run1')
  expect(() => insert.run('r2', '2026-07-20', 999, null)).toThrow(/UNIQUE/i)
  insert.run('r3', earlier.date, earlier.users, null)
  expect(totals.all()).toEqual([earlier, { date: '2026-07-20', users: 158 }])

  db.exec("DELETE FROM runs WHERE id='run1'")
  expect(totals.all()).toEqual([earlier])
  db.exec("DELETE FROM projects WHERE id='p1'")
  expect(totals.all()).toEqual([])
})
