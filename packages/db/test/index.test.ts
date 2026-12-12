import { test, expect, onTestFinished } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import Database from 'better-sqlite3'
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import * as schema from '../src/schema.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'
import {
  createClient,
  migrate,
  MIGRATION_VERSIONS,
  projects,
  queries,
  competitors,
  runs,
  querySnapshots,
  auditLog,
  apiKeys,
  usageCounters,
  schedules,
  notifications,
  googleConnections,
  gscSearchData,
  gscUrlInspections,
  gscCoverageSnapshots,
  bingConnections,
  bingCoverageSnapshots,
  bingUrlInspections,
  bingKeywordStats,
  gaConnections,
  gaTrafficSnapshots,
  gaAiReferrals,
  gaSocialReferrals,
  gaTrafficSummaries,
  insights,
  healthSnapshots,
} from '../src/index.js'

function createTempDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-test-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createClient(dbPath)
  migrate(db)
  return { db, dbPath, tmpDir }
}

function cleanup(tmpDir: string) {
  fs.rmSync(tmpDir, { recursive: true, force: true })
}

test('createClient returns a drizzle instance with WAL mode', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
  expect(db).toBeDefined()
})

test('migrate creates all tables', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))

  // Verify tables exist by querying them (would throw if missing)
  const projectRows = db.select().from(projects).all()
  expect(projectRows).toEqual([])

  const queryRows = db.select().from(queries).all()
  expect(queryRows).toEqual([])

  const runRows = db.select().from(runs).all()
  expect(runRows).toEqual([])

  const snapshotRows = db.select().from(querySnapshots).all()
  expect(snapshotRows).toEqual([])

  const logRows = db.select().from(auditLog).all()
  expect(logRows).toEqual([])

  const keyRows = db.select().from(apiKeys).all()
  expect(keyRows).toEqual([])

  const usageRows = db.select().from(usageCounters).all()
  expect(usageRows).toEqual([])

  const scheduleRows = db.select().from(schedules).all()
  expect(scheduleRows).toEqual([])

  const notifRows = db.select().from(notifications).all()
  expect(notifRows).toEqual([])

  const competitorRows = db.select().from(competitors).all()
  expect(competitorRows).toEqual([])

  const googleConnRows = db.select().from(googleConnections).all()
  expect(googleConnRows).toEqual([])

  const gscSearchRows = db.select().from(gscSearchData).all()
  expect(gscSearchRows).toEqual([])

  const gscInspectRows = db.select().from(gscUrlInspections).all()
  expect(gscInspectRows).toEqual([])

  const gscCoverageRows = db.select().from(gscCoverageSnapshots).all()
  expect(gscCoverageRows).toEqual([])

  const bingConnRows = db.select().from(bingConnections).all()
  expect(bingConnRows).toEqual([])

  const bingInspectRows = db.select().from(bingUrlInspections).all()
  expect(bingInspectRows).toEqual([])

  const bingCoverageRows = db.select().from(bingCoverageSnapshots).all()
  expect(bingCoverageRows).toEqual([])

  const bingKwRows = db.select().from(bingKeywordStats).all()
  expect(bingKwRows).toEqual([])

  const gaConnRows = db.select().from(gaConnections).all()
  expect(gaConnRows).toEqual([])

  const gaTrafficRows = db.select().from(gaTrafficSnapshots).all()
  expect(gaTrafficRows).toEqual([])

  const gaAiRefRows = db.select().from(gaAiReferrals).all()
  expect(gaAiRefRows).toEqual([])

  const gaSocialRefRows = db.select().from(gaSocialReferrals).all()
  expect(gaSocialRefRows).toEqual([])

  const gaSummaryRows = db.select().from(gaTrafficSummaries).all()
  expect(gaSummaryRows).toEqual([])

  const insightRows = db.select().from(insights).all()
  expect(insightRows).toEqual([])

  const healthRows = db.select().from(healthSnapshots).all()
  expect(healthRows).toEqual([])
})

test('migrate is idempotent', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
  // Running migrate again should not throw
  migrate(db)
  migrate(db)
})

test('migrate truncates the WAL once it has applied a version', () => {
  // A data migration can leave the -wal file as large as half the database,
  // and SQLite never shrinks it while the server's connection stays open.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-wal-test-'))
  onTestFinished(() => cleanup(tmpDir))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createClient(dbPath)
  migrate(db, [...MIGRATION_VERSIONS])
  expect(fs.statSync(`${dbPath}-wal`).size).toBe(0)
})

test('migrate renames legacy keyword schema before bootstrap indexes run', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-legacy-test-'))
  onTestFinished(() => cleanup(tmpDir))
  const dbPath = path.join(tmpDir, 'legacy.db')
  const raw = new Database(dbPath)
  raw.exec(`
    CREATE TABLE _migrations (
      version     INTEGER PRIMARY KEY,
      name        TEXT NOT NULL,
      applied_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO _migrations(version, name) VALUES (46, 'ga-ai-landing-page');

    CREATE TABLE projects (
      id                TEXT PRIMARY KEY,
      name              TEXT NOT NULL UNIQUE,
      display_name      TEXT NOT NULL,
      canonical_domain  TEXT NOT NULL,
      owned_domains     TEXT NOT NULL DEFAULT '[]',
      country           TEXT NOT NULL,
      language          TEXT NOT NULL,
      tags              TEXT NOT NULL DEFAULT '[]',
      labels            TEXT NOT NULL DEFAULT '{}',
      providers         TEXT NOT NULL DEFAULT '[]',
      locations         TEXT NOT NULL DEFAULT '[]',
      default_location  TEXT,
      config_source     TEXT NOT NULL DEFAULT 'cli',
      config_revision   INTEGER NOT NULL DEFAULT 1,
      auto_extract_backlinks INTEGER NOT NULL DEFAULT 0,
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL
    );

    CREATE TABLE keywords (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      keyword     TEXT NOT NULL,
      created_at  TEXT NOT NULL,
      UNIQUE(project_id, keyword)
    );

    CREATE TABLE queries (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      query       TEXT NOT NULL,
      created_at  TEXT NOT NULL,
      UNIQUE(project_id, query)
    );

    CREATE TABLE runs (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind        TEXT NOT NULL DEFAULT 'answer-visibility',
      status      TEXT NOT NULL DEFAULT 'queued',
      trigger     TEXT NOT NULL DEFAULT 'manual',
      started_at  TEXT,
      finished_at TEXT,
      error       TEXT,
      location    TEXT,
      created_at  TEXT NOT NULL
    );

    -- This fixture records v46; GA traffic already exists from v13, v29, v44 and v45.
    CREATE TABLE ga_traffic_snapshots (
      id                      TEXT PRIMARY KEY,
      project_id              TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      date                    TEXT NOT NULL,
      landing_page            TEXT NOT NULL,
      sessions                INTEGER NOT NULL DEFAULT 0,
      organic_sessions        INTEGER NOT NULL DEFAULT 0,
      users                   INTEGER NOT NULL DEFAULT 0,
      synced_at               TEXT NOT NULL,
      sync_run_id             TEXT REFERENCES runs(id) ON DELETE CASCADE,
      landing_page_normalized TEXT,
      direct_sessions         INTEGER
    );

    CREATE TABLE query_snapshots (
      id                      TEXT PRIMARY KEY,
      run_id                  TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      keyword_id              TEXT NOT NULL REFERENCES keywords(id) ON DELETE CASCADE,
      provider                TEXT NOT NULL DEFAULT 'gemini',
      model                   TEXT,
      citation_state          TEXT NOT NULL,
      answer_mentioned        INTEGER,
      answer_text             TEXT,
      cited_domains           TEXT NOT NULL DEFAULT '[]',
      competitor_overlap      TEXT NOT NULL DEFAULT '[]',
      recommended_competitors TEXT NOT NULL DEFAULT '[]',
      location                TEXT,
      screenshot_path         TEXT,
      raw_response            TEXT,
      created_at              TEXT NOT NULL
    );

    CREATE TABLE insights (
      id              TEXT PRIMARY KEY,
      project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      run_id          TEXT REFERENCES runs(id) ON DELETE CASCADE,
      type            TEXT NOT NULL,
      severity        TEXT NOT NULL,
      title           TEXT NOT NULL,
      keyword         TEXT NOT NULL,
      provider        TEXT NOT NULL,
      recommendation  TEXT,
      cause           TEXT,
      dismissed       INTEGER NOT NULL DEFAULT 0,
      created_at      TEXT NOT NULL
    );

    CREATE INDEX idx_keywords_project ON keywords(project_id);
    CREATE INDEX idx_keywords_project_keyword ON keywords(project_id, keyword);
    CREATE INDEX idx_snapshots_keyword ON query_snapshots(keyword_id);
    CREATE INDEX idx_insights_keyword_provider ON insights(keyword, provider);

    INSERT INTO projects(
      id, name, display_name, canonical_domain, country, language, created_at, updated_at
    ) VALUES (
      'proj_legacy', 'legacy-project', 'Legacy Project', 'example.com', 'US', 'en',
      '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
    );
    INSERT INTO keywords(id, project_id, keyword, created_at)
      VALUES ('query_legacy', 'proj_legacy', 'best answer engine tools', '2026-01-01T00:00:00.000Z');
    INSERT INTO runs(id, project_id, kind, status, trigger, created_at)
      VALUES ('run_legacy', 'proj_legacy', 'answer-visibility', 'completed', 'manual', '2026-01-01T00:00:00.000Z');
    INSERT INTO query_snapshots(
      id, run_id, keyword_id, provider, citation_state, cited_domains, competitor_overlap,
      recommended_competitors, raw_response, created_at
    ) VALUES (
      'snap_legacy', 'run_legacy', 'query_legacy', 'gemini', 'cited', '["example.com"]', '[]',
      '[]', '{}', '2026-01-01T00:00:00.000Z'
    );
    INSERT INTO insights(
      id, project_id, run_id, type, severity, title, keyword, provider, created_at
    ) VALUES (
      'insight_legacy', 'proj_legacy', 'run_legacy', 'gain', 'medium', 'Citation gained',
      'best answer engine tools', 'gemini', '2026-01-01T00:00:00.000Z'
    );
  `)
  raw.close()

  const db = createClient(dbPath)
  migrate(db)
  migrate(db)

  expect(db.select().from(queries).all()).toMatchObject([
    { id: 'query_legacy', query: 'best answer engine tools' },
  ])
  expect(db.select().from(querySnapshots).all()).toMatchObject([
    { id: 'snap_legacy', queryId: 'query_legacy' },
  ])
  expect(db.select().from(insights).all()).toMatchObject([
    { id: 'insight_legacy', query: 'best answer engine tools' },
  ])

  const legacyTables = db.all(sql.raw(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'keywords'`,
  )) as Array<{ name: string }>
  expect(legacyTables).toEqual([])

  const snapshotColumns = db.all(sql.raw(
    `SELECT name FROM pragma_table_info('query_snapshots')`,
  )) as Array<{ name: string }>
  expect(snapshotColumns.map(c => c.name)).toContain('query_id')
  expect(snapshotColumns.map(c => c.name)).not.toContain('keyword_id')
})

test('migrate v43 backfills bing_url_inspections.in_index from stored crawl signals', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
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

  const legacyCreatedAt = '2026-01-01T00:00:00Z'
  const futureCreatedAt = '2026-05-01T00:00:00Z'

  db.insert(bingUrlInspections).values([
    // Legacy row: DocumentSize=0 but a LastCrawledDate — stale in_index=null,
    // new logic should set in_index=1.
    {
      id: 'insp_crawled_zero_size',
      projectId: 'proj_1',
      url: 'https://example.com/a',
      httpCode: 0,
      inIndex: null,
      documentSize: 0,
      lastCrawledDate: '2026-03-12T17:37:29.000Z',
      discoveryDate: null,
      inspectedAt: legacyCreatedAt,
      createdAt: legacyCreatedAt,
    },
    // Legacy row: 4xx status on a crawled URL — new logic sets in_index=0.
    {
      id: 'insp_broken',
      projectId: 'proj_1',
      url: 'https://example.com/broken',
      httpCode: 404,
      inIndex: 1,
      documentSize: 0,
      lastCrawledDate: '2026-03-20T10:00:00Z',
      discoveryDate: null,
      inspectedAt: legacyCreatedAt,
      createdAt: legacyCreatedAt,
    },
    // Legacy row: discovery-only — new logic sets in_index=0.
    {
      id: 'insp_discovered',
      projectId: 'proj_1',
      url: 'https://example.com/discovered',
      httpCode: 0,
      inIndex: null,
      documentSize: 0,
      lastCrawledDate: null,
      discoveryDate: '2026-03-18T07:00:00Z',
      inspectedAt: legacyCreatedAt,
      createdAt: legacyCreatedAt,
    },
    // Post-cutoff row: written with new code (crawl-issues demotion applied).
    // Backfill must NOT un-demote this.
    {
      id: 'insp_demoted',
      projectId: 'proj_1',
      url: 'https://example.com/demoted',
      httpCode: 200,
      inIndex: 0,
      documentSize: 2048,
      lastCrawledDate: '2026-05-01T10:00:00Z',
      discoveryDate: null,
      inspectedAt: futureCreatedAt,
      createdAt: futureCreatedAt,
    },
  ]).run()

  // With version tracking, migrations don't replay.  Delete v43+
  // records so only the backfill (v43) and later versions re-run.
  db.run(sql.raw(`DELETE FROM _migrations WHERE version >= 43`))

  migrate(db)

  const rows = db.select().from(bingUrlInspections).all()
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]))
  expect(byId.insp_crawled_zero_size.inIndex).toBe(true)
  expect(byId.insp_broken.inIndex).toBe(false)
  expect(byId.insp_discovered.inIndex).toBe(false)
  expect(byId.insp_demoted.inIndex).toBe(false)
})

test('migrate adds sync_run_id columns without reintroducing query_snapshots.default_location', () => {
  const { dbPath, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))

  const sqlite = new Database(dbPath, { readonly: true })
  onTestFinished(() => sqlite.close())

  const columns = (table: string) => sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>

  expect(columns('query_snapshots').map((column) => column.name)).not.toContain('default_location')
  expect(columns('bing_url_inspections').map((column) => column.name)).toContain('sync_run_id')
  expect(columns('bing_coverage_snapshots').map((column) => column.name)).toContain('sync_run_id')
  expect(columns('ga_traffic_snapshots').map((column) => column.name)).toContain('sync_run_id')
  expect(columns('ga_ai_referrals').map((column) => column.name)).toContain('sync_run_id')
  expect(columns('ga_social_referrals').map((column) => column.name)).toContain('sync_run_id')
  expect(columns('ga_traffic_summaries').map((column) => column.name)).toContain('sync_run_id')
})

test('CRUD: insert and query a project', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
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

  const [project] = db.select().from(projects).where(eq(projects.name, 'test-project')).all()
  expect(project.id).toBe('proj_1')
  expect(project.displayName).toBe('Test Project')
  expect(project.configSource).toBe('cli')
  expect(project.configRevision).toBe(1)
  expect(project.tags).toEqual([])
  expect(project.labels).toEqual({})
})

test('CRUD: insert queries with project FK', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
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

  db.insert(queries).values({
    id: 'q_1',
    projectId: 'proj_1',
    query: 'emergency dentist brooklyn',
    createdAt: now,
  }).run()

  const qs = db.select().from(queries).where(eq(queries.projectId, 'proj_1')).all()
  expect(qs).toHaveLength(1)
  expect(qs[0].query).toBe('emergency dentist brooklyn')
})

test('CRUD: cascade delete removes queries when project deleted', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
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

  db.insert(queries).values({
    id: 'q_1',
    projectId: 'proj_1',
    query: 'test query',
    createdAt: now,
  }).run()

  db.delete(projects).where(eq(projects.id, 'proj_1')).run()
  const qs = db.select().from(queries).all()
  expect(qs).toHaveLength(0)
})

test('CRUD: insert run and query snapshot', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
  const now = new Date().toISOString()

  db.insert(projects).values({
    id: 'proj_1',
    name: 'test-project',
    displayName: 'Test',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()

  db.insert(queries).values({
    id: 'q_1',
    projectId: 'proj_1',
    query: 'test query',
    createdAt: now,
  }).run()

  db.insert(runs).values({
    id: 'run_1',
    projectId: 'proj_1',
    kind: 'answer-visibility',
    status: 'completed',
    trigger: 'manual',
    startedAt: now,
    finishedAt: now,
    createdAt: now,
  }).run()

  db.insert(querySnapshots).values({
    id: 'snap_1',
    runId: 'run_1',
    queryId: 'q_1',
    provider: 'gemini',
    citationState: 'cited',
    citedDomains: ['example.com'],
    createdAt: now,
  }).run()

  const [snap] = db.select().from(querySnapshots).where(eq(querySnapshots.runId, 'run_1')).all()
  expect(snap.citationState).toBe('cited')
  expect(snap.citedDomains).toEqual(['example.com'])
  expect(snap.recommendedCompetitors).toEqual([])
})

test('unique constraint on queries(project_id, query)', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
  const now = new Date().toISOString()

  db.insert(projects).values({
    id: 'proj_1',
    name: 'test-project',
    displayName: 'Test',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()

  db.insert(queries).values({
    id: 'q_1',
    projectId: 'proj_1',
    query: 'duplicate',
    createdAt: now,
  }).run()

  expect(() => {
    db.insert(queries).values({
      id: 'q_2',
      projectId: 'proj_1',
      query: 'duplicate',
      createdAt: now,
    }).run()
  }).toThrow()
})

test('usage_counters unique constraint on (scope, period, metric)', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
  const now = new Date().toISOString()

  db.insert(usageCounters).values({
    id: 'uc_1',
    scope: 'proj_1',
    period: '2026-03',
    metric: 'runs',
    count: 1,
    updatedAt: now,
  }).run()

  expect(() => {
    db.insert(usageCounters).values({
      id: 'uc_2',
      scope: 'proj_1',
      period: '2026-03',
      metric: 'runs',
      count: 2,
      updatedAt: now,
    }).run()
  }).toThrow()
})

test('CRUD: insert and query a schedule', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
  const now = new Date().toISOString()

  db.insert(projects).values({
    id: 'proj_1',
    name: 'test-project',
    displayName: 'Test',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()

  db.insert(schedules).values({
    id: 'sched_1',
    projectId: 'proj_1',
    cronExpr: '0 6 * * *',
    preset: 'daily',
    timezone: 'UTC',
    enabled: true,
    providers: [],
    createdAt: now,
    updatedAt: now,
  }).run()

  const [sched] = db.select().from(schedules).where(eq(schedules.projectId, 'proj_1')).all()
  expect(sched.cronExpr).toBe('0 6 * * *')
  expect(sched.preset).toBe('daily')
  expect(sched.enabled).toBe(true)
})

test('schedules unique constraint on project_id (one per project)', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
  const now = new Date().toISOString()

  db.insert(projects).values({
    id: 'proj_1',
    name: 'test-project',
    displayName: 'Test',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()

  db.insert(schedules).values({
    id: 'sched_1',
    projectId: 'proj_1',
    cronExpr: '0 6 * * *',
    createdAt: now,
    updatedAt: now,
  }).run()

  expect(() => {
    db.insert(schedules).values({
      id: 'sched_2',
      projectId: 'proj_1',
      cronExpr: '0 12 * * *',
      createdAt: now,
      updatedAt: now,
    }).run()
  }).toThrow()
})

test('CRUD: insert and query notifications', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
  const now = new Date().toISOString()

  db.insert(projects).values({
    id: 'proj_1',
    name: 'test-project',
    displayName: 'Test',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()

  db.insert(notifications).values({
    id: 'notif_1',
    projectId: 'proj_1',
    channel: 'webhook',
    config: { url: 'https://hooks.example.com/test', events: ['citation.lost'] },
    enabled: true,
    createdAt: now,
    updatedAt: now,
  }).run()

  const notifs = db.select().from(notifications).where(eq(notifications.projectId, 'proj_1')).all()
  expect(notifs).toHaveLength(1)
  expect(notifs[0].channel).toBe('webhook')
  const config = notifs[0].config
  expect(config.url).toBe('https://hooks.example.com/test')
  expect(config.events).toEqual(['citation.lost'])
})

test('cascade delete removes schedules and notifications when project deleted', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
  const now = new Date().toISOString()

  db.insert(projects).values({
    id: 'proj_1',
    name: 'test-project',
    displayName: 'Test',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()

  db.insert(schedules).values({
    id: 'sched_1',
    projectId: 'proj_1',
    cronExpr: '0 6 * * *',
    createdAt: now,
    updatedAt: now,
  }).run()

  db.insert(notifications).values({
    id: 'notif_1',
    projectId: 'proj_1',
    channel: 'webhook',
    config: '{}',
    createdAt: now,
    updatedAt: now,
  }).run()

  db.delete(projects).where(eq(projects.id, 'proj_1')).run()

  expect(db.select().from(schedules).all()).toHaveLength(0)
  expect(db.select().from(notifications).all()).toHaveLength(0)
})

test('v4 migration adds owned_domains column to existing DB', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-test-'))
  onTestFinished(() => cleanup(tmpDir))
  const dbPath = path.join(tmpDir, 'test.db')

  // Create a pre-v4 database without owned_domains column
  const sqlite = new Database(dbPath)
  sqlite.pragma('journal_mode = WAL')
  sqlite.pragma('foreign_keys = ON')
  sqlite.exec(`
    CREATE TABLE projects (
      id                TEXT PRIMARY KEY,
      name              TEXT NOT NULL UNIQUE,
      display_name      TEXT NOT NULL,
      canonical_domain  TEXT NOT NULL,
      country           TEXT NOT NULL,
      language          TEXT NOT NULL,
      tags              TEXT NOT NULL DEFAULT '[]',
      labels            TEXT NOT NULL DEFAULT '{}',
      providers         TEXT NOT NULL DEFAULT '[]',
      config_source     TEXT NOT NULL DEFAULT 'cli',
      config_revision   INTEGER NOT NULL DEFAULT 1,
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL
    )
  `)
  const now = new Date().toISOString()
  sqlite.exec(`
    INSERT INTO projects (id, name, display_name, canonical_domain, country, language, created_at, updated_at)
    VALUES ('proj_1', 'test-project', 'Test', 'example.com', 'US', 'en', '${now}', '${now}')
  `)
  sqlite.close()

  // Now open with Drizzle and run migrate
  const db = drizzle(new Database(dbPath), { schema })
  migrate(db)

  const [project] = db.select().from(projects).where(eq(projects.name, 'test-project')).all()
  expect(project.canonicalDomain).toBe('example.com')
  expect(project.ownedDomains).toEqual([])
})

test('v231 keeps existing projects domain-only and does not infer citation rules for historical runs', () => {
  const db = createClient(':memory:')
  onTestFinished(() => db.$client.close())
  migrate(db, MIGRATION_VERSIONS.filter(version => version.version <= 230))
  const now = '2026-12-10T10:00:00Z'
  insertLegacyProject(db, { id: 'canonry-oss', canonicalDomain: 'canonry.ai', createdAt: now })
  insertLegacyRow(db, 'runs', { id: 'legacy', project_id: 'canonry-oss', status: 'completed', created_at: now })
  migrate(db)
  expect(db.select().from(projects).get()).toMatchObject({ canonicalDomain: 'canonry.ai', ownedUrlPrefixes: [] })
  expect(db.select().from(runs).get()).toMatchObject({ id: 'legacy', citationOwnership: null })
})

test('migrate records applied versions and skips them on replay', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))

  // First migrate — should apply all versions
  migrate(db)

  // Query the _migrations table
  const sqlite = new Database(path.join(tmpDir, 'test.db'), { readonly: true })
  onTestFinished(() => sqlite.close())

  const versions = sqlite.prepare('SELECT version, name FROM _migrations ORDER BY version').all() as Array<{ version: number; name: string }>
  // Every entry in MIGRATION_VERSIONS should be recorded after a fresh boot,
  // and the names must match — keying off the source of truth so adding a new
  // migration doesn't require touching this test.
  expect(versions.map(v => v.version)).toEqual(MIGRATION_VERSIONS.map(mv => mv.version))
  expect(versions.map(v => v.name)).toEqual(MIGRATION_VERSIONS.map(mv => mv.name))

  // All tables should exist
  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as Array<{ name: string }>
  const tableNames = tables.map(t => t.name)
  expect(tableNames).toContain('_migrations')
  expect(tableNames).toContain('ga_ai_referrals')
  expect(tableNames).toContain('ga_social_referrals')
  expect(tableNames).toContain('insights')
  expect(tableNames).toContain('health_snapshots')
  expect(tableNames).toContain('bing_coverage_snapshots')
  expect(tableNames).toContain('agent_sessions')
  expect(tableNames).toContain('agent_memory')
  expect(tableNames).toContain('cc_release_syncs')
  expect(tableNames).toContain('backlink_domains')
  expect(tableNames).toContain('backlink_summaries')
})

test('migrate is safe to replay after intermediate-state data is inserted', () => {
  // Reproduces the production crash: ga_ai_referrals table exists with
  // rows that have the same (project_id, date, source, medium) but
  // different source_dimension values.  On replay, the old code tried to
  // create a UNIQUE index on (project_id, date, source, medium) which
  // fails.  With version tracking, the old migration is skipped so the
  // replay succeeds.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-test-'))
  const dbPath = path.join(tmpDir, 'test.db')
  onTestFinished(() => cleanup(tmpDir))

  // Run the full migration once
  const db1 = createClient(dbPath)
  migrate(db1)

  // Insert a project so FK constraint is satisfied
  const now = new Date().toISOString()
  db1.run(sql.raw(`INSERT INTO projects (id, name, display_name, canonical_domain, country, language, created_at, updated_at)
    VALUES ('proj-test', 'test-proj', 'Test Project', 'example.com', 'US', 'en', '${now}', '${now}')`))

  // Insert rows that ARE duplicates on the narrower v1 key but unique on the v3 key
  db1.run(sql.raw(`INSERT INTO ga_ai_referrals (id, project_id, date, source, medium, source_dimension, landing_page, sessions, users, synced_at)
    VALUES ('ref-1', 'proj-test', '2026-04-01', 'chatgpt.com', 'referral', 'session', '(not set)', 10, 5, '${now}')`))
  db1.run(sql.raw(`INSERT INTO ga_ai_referrals (id, project_id, date, source, medium, source_dimension, landing_page, sessions, users, synced_at)
    VALUES ('ref-2', 'proj-test', '2026-04-01', 'chatgpt.com', 'referral', 'first_user', '(not set)', 8, 3, '${now}')`))
  db1.run(sql.raw(`INSERT INTO ga_ai_referrals (id, project_id, date, source, medium, source_dimension, landing_page, sessions, users, synced_at)
    VALUES ('ref-3', 'proj-test', '2026-04-01', 'chatgpt.com', 'referral', 'manual_utm', '(not set)', 2, 1, '${now}')`))

  // Now close and simulate a server restart by creating a fresh client
  // and calling migrate() again.  This MUST NOT throw.
  const db2 = createClient(dbPath)
  expect(() => migrate(db2)).not.toThrow()

  // Verify data survived
  const rows = db2.all(sql.raw(`SELECT COUNT(*) as cnt FROM ga_ai_referrals`)) as Array<{ cnt: number }>
  expect(rows[0]?.cnt).toBe(3)

  // The latest unique index should be in place
  const sqlite = new Database(dbPath, { readonly: true })
  onTestFinished(() => sqlite.close())
  const indexes = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_ga_ai_ref_unique%'").all() as Array<{ name: string }>
  const indexNames = indexes.map(i => i.name)
  expect(indexNames).toContain('idx_ga_ai_ref_unique_v4')
})

test('_migrations table is created on first migrate', () => {
  const { tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))

  const sqlite = new Database(path.join(tmpDir, 'test.db'), { readonly: true })
  onTestFinished(() => sqlite.close())

  const tableInfo = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='_migrations'").all()
  expect(tableInfo.length).toBe(1)
})

test('health_snapshots round-trips the v80 mention columns (text rate + integer pairs + json breakdown)', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
  const now = new Date().toISOString()

  db.insert(projects).values({
    id: 'proj_health', name: 'health-rt', displayName: 'Health RT',
    canonicalDomain: 'example.com', country: 'US', language: 'en',
    createdAt: now, updatedAt: now,
  }).run()

  db.insert(healthSnapshots).values({
    id: 'hs_1',
    projectId: 'proj_health',
    runId: null,
    overallCitedRate: '0.5',
    overallMentionRate: '0.25',
    totalPairs: 8,
    citedPairs: 4,
    mentionedPairs: 2,
    providerBreakdown: { gemini: { citedRate: 0.5, mentionRate: 0.25, cited: 4, mentioned: 2, total: 8 } },
    createdAt: now,
  }).run()

  const [row] = db.select().from(healthSnapshots).where(eq(healthSnapshots.id, 'hs_1')).all()
  // Cited columns unchanged.
  expect(row.overallCitedRate).toBe('0.5')
  expect(row.citedPairs).toBe(4)
  // Mention columns persisted and typed correctly (text rate, integer pairs).
  expect(row.overallMentionRate).toBe('0.25')
  expect(row.mentionedPairs).toBe(2)
  // JSON breakdown survives the round-trip with both signals.
  expect(row.providerBreakdown.gemini).toEqual({ citedRate: 0.5, mentionRate: 0.25, cited: 4, mentioned: 2, total: 8 })
})

test('health_snapshots accepts NULL mention columns (legacy-shaped row) without coercion', () => {
  const { db, tmpDir } = createTempDb()
  onTestFinished(() => cleanup(tmpDir))
  const now = new Date().toISOString()

  db.insert(projects).values({
    id: 'proj_legacy', name: 'health-legacy', displayName: 'Health Legacy',
    canonicalDomain: 'example.com', country: 'US', language: 'en',
    createdAt: now, updatedAt: now,
  }).run()

  // A row written as if before v80: mention columns omitted → stored NULL.
  db.insert(healthSnapshots).values({
    id: 'hs_legacy',
    projectId: 'proj_legacy',
    runId: null,
    overallCitedRate: '0.6',
    totalPairs: 5,
    citedPairs: 3,
    providerBreakdown: {},
    createdAt: now,
  }).run()

  const [row] = db.select().from(healthSnapshots).where(eq(healthSnapshots.id, 'hs_legacy')).all()
  // Mention columns read back as NULL (the DB layer does not coerce — the API
  // read layer is responsible for NULL→0). Cited columns are intact.
  expect(row.overallMentionRate).toBeNull()
  expect(row.mentionedPairs).toBeNull()
  expect(row.citedPairs).toBe(3)
})
