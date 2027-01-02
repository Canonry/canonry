import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  createClient,
  migrate,
  MIGRATION_VERSIONS,
  projects,
  socialReferralEventsHourly,
  socialReferralVisitors,
  trafficSources,
  type DatabaseClient,
} from '../src/index.js'
import { insertLegacyProject } from './legacy-rows.js'

const NOW = '2026-12-04T00:00:00.000Z'

function tempDb(versions = MIGRATION_VERSIONS): DatabaseClient {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-social-referrals-'))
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

describe('social referral tables migration (v234)', () => {
  it('upgrades cleanly from populated v232, is idempotent, creates expected indexes, and cascades deletes', () => {
    const beforeV234 = MIGRATION_VERSIONS.filter(mv => mv.version <= 232)
    const db = tempDb(beforeV234)
    expect(tableExists(db, 'social_referral_events_hourly')).toBe(false)
    expect(tableExists(db, 'social_referral_visitors')).toBe(false)

    insertLegacyProject(db, { id: 'proj-1', createdAt: NOW })
    db.$client.prepare(`
      INSERT INTO traffic_sources (id, project_id, source_type, display_name, status, config_json, created_at, updated_at)
      VALUES ('src-1', 'proj-1', 'cloudflare', 'cf', 'connected', '{}', ?, ?)
    `).run(NOW, NOW)
    // Upgrade to full schema including v234
    migrate(db, MIGRATION_VERSIONS)
    expect(tableExists(db, 'social_referral_events_hourly')).toBe(true)
    expect(tableExists(db, 'social_referral_visitors')).toBe(true)

    expect(db.select().from(trafficSources).get()).toMatchObject({ id: 'src-1', displayName: 'cf' })

    // Running migrate again is idempotent
    migrate(db, MIGRATION_VERSIONS)

    expect(indexes(db, 'social_referral_events_hourly')).toEqual([
      { name: 'idx_social_referral_events_hourly_source_ts', unique: 0, columns: ['source_id', 'ts_hour'] },
      { name: 'idx_social_referral_hourly_landing', unique: 0, columns: ['project_id', 'landing_path_normalized'] },
      { name: 'idx_social_referral_hourly_project_ts', unique: 0, columns: ['project_id', 'ts_hour'] },
    ])
    expect(indexes(db, 'social_referral_visitors')).toEqual([
      { name: 'idx_social_referral_visitors_source_last', unique: 0, columns: ['source_id', 'last_arrival_at'] },
    ])

    // Verify FK cascades on project delete
    db.$client.pragma('foreign_keys = ON')
    db.insert(socialReferralEventsHourly).values({
      projectId: 'proj-1',
      sourceId: 'src-1',
      tsHour: '2026-12-04T12:00:00.000Z',
      platform: 'linkedin',
      sourceDomain: 'linkedin.com',
      evidenceType: 'referer',
      landingPathNormalized: '/guide',
      status: 200,
      sessionsOrHits: 2,
      paidSessionsOrHits: 1,
      organicSessionsOrHits: 1,
      createdAt: NOW,
      updatedAt: NOW,
    }).run()
    db.insert(socialReferralVisitors).values({
      projectId: 'proj-1',
      sourceId: 'src-1',
      visitorKey: 'v-1',
      arrivals: [],
      lastArrivalAt: NOW,
      updatedAt: NOW,
    }).run()

    db.delete(projects).where(eq(projects.id, 'proj-1')).run()
    expect(db.select().from(socialReferralEventsHourly).all()).toEqual([])
    expect(db.select().from(socialReferralVisitors).all()).toEqual([])
  })
})
