import { eq, sql } from 'drizzle-orm'
import { expect, test } from 'vitest'
import { competitors, migrate, MIGRATION_VERSIONS, projects, runs } from '../src/index.js'
import { createSchemaFixture } from './fixture.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

const NOW = '2026-10-07T00:00:00.000Z'
const streak = { code: 'PROVIDER_BILLING', consecutiveRuns: 10, since: NOW, latestRunId: 'run-0', retryAfter: '2026-10-08T00:00:00.000Z' } as const

test('project settings and run decisions survive upgrades, interrupted ALTERs and older writers', () => {
  const db = createSchemaFixture(165)
  const through = (version: number) => migrate(db, MIGRATION_VERSIONS.filter(m => m.version <= version))
  const column = (table: string, name: string) =>
    db.get(sql`SELECT type, "notnull", dflt_value FROM pragma_table_info(${table}) WHERE name = ${name}`)

  // Model a retry with the column already present but its ledger entry missing.
  function replay(version: number) {
    expect(db.run(sql`DELETE FROM _migrations WHERE version = ${version}`).changes).toBe(1)
    through(version)
    expect(db.all(sql`SELECT version FROM _migrations WHERE version = ${version}`)).toEqual([{ version }])
  }

  const project = (id: string) => db.select({
    displayName: projects.displayName, qualifiedAliases: projects.qualifiedAliases, siteAuditMaxPages: projects.siteAuditMaxPages,
  }).from(projects).where(eq(projects.id, id)).get()
  const competitor = (id: string) => db.select({ domain: competitors.domain, aliases: competitors.aliases })
    .from(competitors).where(eq(competitors.id, id)).get()
  const skipped = (id: string) => db.select({ skippedProviders: runs.skippedProviders })
    .from(runs).where(eq(runs.id, id)).get()?.skippedProviders

  insertLegacyProject(db, { id: 'legacy', displayName: 'Legacy', createdAt: NOW })
  expect(column('projects', 'qualified_aliases')).toBeUndefined()
  through(166)
  expect(db.select({ aliases: projects.qualifiedAliases }).from(projects).get()).toEqual({ aliases: [] })
  db.update(projects).set({ qualifiedAliases: ['Former Name'] }).where(eq(projects.id, 'legacy')).run()
  replay(166)

  through(167)
  insertLegacyRow(db, 'competitors', {
    id: 'rival', project_id: 'legacy', domain: 'qvx.example', provenance: 'cli', created_at: NOW,
  })
  expect(column('competitors', 'aliases')).toBeUndefined()
  through(168)
  expect(competitor('rival')).toEqual({ domain: 'qvx.example', aliases: [] })
  db.update(competitors).set({ aliases: ['QVX'] }).where(eq(competitors.id, 'rival')).run()
  replay(168)

  expect(column('projects', 'site_audit_max_pages')).toBeUndefined()
  through(169)
  expect(project('legacy')).toEqual({ displayName: 'Legacy', qualifiedAliases: ['Former Name'], siteAuditMaxPages: null })
  db.update(projects).set({ siteAuditMaxPages: 2_500 }).where(eq(projects.id, 'legacy')).run()
  replay(169)

  through(174)
  insertLegacyRow(db, 'runs', { id: 'failed', project_id: 'legacy', status: 'failed', created_at: NOW })
  expect(column('runs', 'skipped_providers')).toBeUndefined()
  through(175)
  expect(skipped('failed')).toBeNull()
  db.update(runs).set({ skippedProviders: { openai: streak } }).where(eq(runs.id, 'failed')).run()
  replay(175)
  expect(skipped('failed')).toEqual({ openai: streak })

  migrate(db)
  expect(db.get(sql`SELECT name FROM _migrations WHERE version = 175`)).toEqual({ name: 'runs-skipped-providers' })
  expect(column('projects', 'qualified_aliases')).toMatchObject({ notnull: 1, dflt_value: "'[]'" })
  expect(column('competitors', 'aliases')).toMatchObject({ notnull: 1, dflt_value: "'[]'" })
  expect(column('projects', 'site_audit_max_pages')).toEqual({ type: 'INTEGER', notnull: 0, dflt_value: null })
  expect(column('runs', 'skipped_providers')).toEqual({ type: 'TEXT', notnull: 0, dflt_value: null })
  expect(project('legacy')).toEqual({ displayName: 'Legacy', qualifiedAliases: ['Former Name'], siteAuditMaxPages: 2_500 })
  expect(competitor('rival')).toEqual({ domain: 'qvx.example', aliases: ['QVX'] })
  expect(skipped('failed')).toEqual({ openai: streak })

  // Older binaries still omit all four columns after the upgrade.
  insertLegacyProject(db, { id: 'older-writer', createdAt: NOW })
  insertLegacyRow(db, 'competitors', { id: 'new', project_id: 'older-writer', domain: 'new.example', created_at: NOW })
  insertLegacyRow(db, 'runs', { id: 'queued', project_id: 'older-writer', status: 'queued', created_at: NOW })
  expect(project('older-writer')).toEqual({ displayName: 'older-writer', qualifiedAliases: [], siteAuditMaxPages: null })
  expect(competitor('new')).toEqual({ domain: 'new.example', aliases: [] })
  expect(skipped('queued')).toBeNull()
})
