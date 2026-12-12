import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sql } from 'drizzle-orm'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createClient, migrate, MIGRATION_VERSIONS, webAnalyticsAiReferrals, webAnalyticsDailyTotals, type DatabaseClient } from '../src/index.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

// v235 adds the web analytics tables: aggregate AI-referral counts per
// connection (project, provider and Property), day, signal, source and page
// (host and path), and each synced day's site total. No credential column:
// secrets live in config.yaml.

const WEB_ANALYTICS_VERSION = 235
const NOW = '2026-11-30T12:00:00.000Z'

function tempDb(versions = MIGRATION_VERSIONS): DatabaseClient {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-web-analytics-'))
  const db = createClient(path.join(tmpDir, 'test.db'))
  onTestFinished(() => {
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
  migrate(db, versions)
  return db
}

function tableExists(db: DatabaseClient, name: string): boolean {
  return db.$client.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined
}

function indexes(db: DatabaseClient, table: string): Array<{ name: string; unique: number; columns: string[] }> {
  const list = db.all(sql.raw(`PRAGMA index_list('${table}')`)) as Array<{ name: string; unique: number; origin: string }>
  return list
    .filter(entry => entry.origin === 'c')
    .map(entry => ({
      name: entry.name,
      unique: entry.unique,
      columns: (db.all(sql.raw(`PRAGMA index_info('${entry.name}')`)) as Array<{ name: string }>).map(col => col.name),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

function columnNames(db: DatabaseClient, table: string): string[] {
  return (db.all(sql.raw(`PRAGMA table_info('${table}')`)) as Array<{ name: string }>).map(entry => entry.name)
}

function expectTables(db: DatabaseClient): void {
  expect(columnNames(db, 'web_analytics_sync_revisions')).toEqual(['run_id', 'revision'])
  expect(columnNames(db, 'web_analytics_ai_referrals')).toEqual([
    'id', 'project_id', 'provider', 'target_key', 'date', 'signal', 'source', 'engine', 'host', 'landing_page', 'landing_page_normalized', 'count', 'synced_at', 'sync_run_id',
  ])
  expect(columnNames(db, 'web_analytics_daily_totals')).toEqual(['id', 'project_id', 'provider', 'target_key', 'date', 'count', 'ai_complete', 'synced_at', 'sync_run_id'])
  expect(indexes(db, 'web_analytics_ai_referrals')).toEqual([
    { name: 'idx_web_analytics_ai_ref_run', unique: 0, columns: ['sync_run_id'] },
    { name: 'idx_web_analytics_ai_ref_unique', unique: 1, columns: ['project_id', 'provider', 'target_key', 'date', 'signal', 'source', 'host', 'landing_page'] },
  ])
  expect(indexes(db, 'web_analytics_daily_totals')).toEqual([
    { name: 'idx_web_analytics_daily_totals_run', unique: 0, columns: ['sync_run_id'] },
    { name: 'idx_web_analytics_daily_totals_unique', unique: 1, columns: ['project_id', 'provider', 'target_key', 'date'] },
  ])
}

function seedRows(db: DatabaseClient): void {
  insertLegacyProject(db, { id: 'project-1', createdAt: NOW })
  insertLegacyRow(db, 'runs', { id: 'run-1', project_id: 'project-1', kind: 'web-analytics-sync', status: 'completed', trigger: 'manual', source_id: 'amplitude', created_at: NOW })
  db.insert(webAnalyticsDailyTotals).values({ id: 'total-1', projectId: 'project-1', provider: 'amplitude', date: '2026-11-30', count: 980, syncedAt: NOW, syncRunId: 'run-1' }).run()
  db.insert(webAnalyticsAiReferrals).values({
    id: 'row-1', projectId: 'project-1', provider: 'amplitude', date: '2026-11-30', signal: 'referrer', source: 'chatgpt.com',
    engine: 'chatgpt', host: 'www.example.com', landingPage: '/pricing', landingPageNormalized: '/pricing', count: 7, syncedAt: NOW, syncRunId: 'run-1',
  }).run()
}

describe('web analytics tables (v235)', () => {
  it('is registered under its name', () => {
    expect(MIGRATION_VERSIONS.find(mv => mv.version === WEB_ANALYTICS_VERSION)?.name).toBe('web-analytics-tables')
  })

  it('creates the tables and every index on a fresh database', () => {
    expectTables(tempDb())
  })

  it('adds the tables to a database upgraded from the preceding schema, keeping its rows', () => {
    const db = tempDb(MIGRATION_VERSIONS.filter(mv => mv.version < WEB_ANALYTICS_VERSION))
    expect(tableExists(db, 'web_analytics_ai_referrals')).toBe(false)
    insertLegacyProject(db, { id: 'project-old', createdAt: NOW })
    migrate(db, [...MIGRATION_VERSIONS])
    expectTables(db)
    expect(db.$client.prepare(`SELECT id FROM projects`).all()).toEqual([{ id: 'project-old' }])
  })

  it('refuses a second row for the same connection, day, signal, source and page', () => {
    const db = tempDb()
    seedRows(db)
    expect(() => db.insert(webAnalyticsAiReferrals).values({
      id: 'row-2', projectId: 'project-1', provider: 'amplitude', date: '2026-11-30', signal: 'referrer', source: 'chatgpt.com',
      engine: 'chatgpt', host: 'www.example.com', landingPage: '/pricing', count: 1, syncedAt: NOW,
    }).run()).toThrow(/UNIQUE/)
    expect(() => db.insert(webAnalyticsDailyTotals).values({ id: 'total-2', projectId: 'project-1', provider: 'amplitude', date: '2026-11-30', count: 1, syncedAt: NOW }).run()).toThrow(/UNIQUE/)
  })

  it('keeps the same path on another host, and another Property\'s connection, as their own rows', () => {
    const db = tempDb()
    seedRows(db)
    const row = { projectId: 'project-1', provider: 'amplitude', date: '2026-11-30', signal: 'referrer', source: 'chatgpt.com', engine: 'chatgpt', landingPage: '/pricing', count: 1, syncedAt: NOW } as const
    db.insert(webAnalyticsAiReferrals).values({ ...row, id: 'row-shop', host: 'shop.example.com' }).run()
    db.insert(webAnalyticsAiReferrals).values({ ...row, id: 'row-nyc', targetKey: 'nyc', host: 'www.example.com' }).run()
    db.insert(webAnalyticsDailyTotals).values({ id: 'total-nyc', projectId: 'project-1', provider: 'amplitude', targetKey: 'nyc', date: '2026-11-30', count: 40, syncedAt: NOW }).run()
    expect(db.select({ id: webAnalyticsAiReferrals.id }).from(webAnalyticsAiReferrals).all().map(entry => entry.id).sort()).toEqual(['row-1', 'row-nyc', 'row-shop'])
    expect(db.select({ id: webAnalyticsDailyTotals.id }).from(webAnalyticsDailyTotals).all().map(entry => entry.id).sort()).toEqual(['total-1', 'total-nyc'])
  })

  it('deletes the rows with their project and with their sync run', () => {
    const db = tempDb()
    db.$client.pragma('foreign_keys = ON')
    seedRows(db)
    db.$client.prepare(`DELETE FROM runs WHERE id = 'run-1'`).run()
    expect(db.select().from(webAnalyticsAiReferrals).all()).toEqual([])
    expect(db.select().from(webAnalyticsDailyTotals).all()).toEqual([])

    insertLegacyRow(db, 'runs', { id: 'run-2', project_id: 'project-1', kind: 'web-analytics-sync', status: 'completed', trigger: 'manual', created_at: NOW })
    db.insert(webAnalyticsDailyTotals).values({ id: 'total-2', projectId: 'project-1', provider: 'amplitude', date: '2026-11-29', count: 1, syncedAt: NOW, syncRunId: 'run-2' }).run()
    db.$client.prepare(`DELETE FROM projects WHERE id = 'project-1'`).run()
    expect(db.select().from(webAnalyticsDailyTotals).all()).toEqual([])
  })
})
