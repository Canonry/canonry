import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect } from 'vitest'
import { createClient, migrate, MIGRATION_VERSIONS } from '../src/index.js'

/**
 * Downgrade safety: platform tenants pin their engine image at provision and
 * roll BACK by reprovisioning an older image onto the SAME data volume. A
 * newer binary that migrated the volume must never strand an older binary.
 * Baseline v88: every migration after it must keep these invariants.
 */
const DOWNGRADE_BASELINE = 88

function tempDb() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-downgrade-test-'))
  const db = createClient(path.join(tmpDir, 'test.db'))
  return { db, tmpDir }
}

const ADDITIVE = [
  /^CREATE TABLE IF NOT EXISTS/i,
  /^CREATE (UNIQUE )?INDEX IF NOT EXISTS/i,
  // v150's immutable-definition trigger only rejects UPDATE on a new sidecar
  // table. It does not alter or rewrite legacy rows, and older binaries never
  // write that table, so it is additive and safe across a binary rollback.
  /^CREATE TRIGGER IF NOT EXISTS simple_measurement_definitions_no_update/i,
  // v164 only protects the new sentiment definition table from mutation.
  // Old writers do not know this table and retain their original behavior.
  /^CREATE TRIGGER IF NOT EXISTS sentiment_definitions_immutable BEFORE UPDATE ON sentiment_definitions/i,
  // v226 adds the external-content FTS5 virtual tables (`project_search_fts`
  // and admin-only `agent_search_fts`) plus sync triggers over their backing
  // projection tables. Every trigger guards nullable/JSON columns with
  // COALESCE + json_valid, so an older rolled-back binary's writes continue to
  // succeed while keeping both search indexes synchronized.
  /^CREATE VIRTUAL TABLE IF NOT EXISTS (project_search_fts|agent_search_fts) USING fts5\(/i,
  /^CREATE TRIGGER IF NOT EXISTS (project_search_docs|agent_search_docs)_(ai|ad|au)\b/i,
  /^ALTER TABLE \S+ ADD COLUMN/i,
]

// v199 drops only provably orphaned credentials, backfills new lineage, and retires MCP
// session keys whose grant cannot be reconstructed. An older binary can still
// use every valid OAuth token and mint replacement sessions. The executable boundary
// proof lives in oauth-grants-migration.test.ts (tokens, Aero and ordinary keys).
// Keep this version- and operation-specific: never allow arbitrary data writes.
const REVIEWED_DATA_STATEMENTS: ReadonlyMap<number, readonly RegExp[]> = new Map([
  [199, [
    /^DELETE FROM oauth_tokens WHERE NOT EXISTS \(SELECT 1 FROM oauth_clients WHERE id = oauth_tokens\.client_id\) OR NOT EXISTS \(SELECT 1 FROM users WHERE id = oauth_tokens\.user_id\)$/i,
    /^INSERT OR IGNORE INTO oauth_grants \(/i,
    /^UPDATE oauth_tokens SET grant_id = \( .* \) WHERE grant_id IS NULL$/i,
    /^DELETE FROM dashboard_sessions WHERE api_key_id IN \( SELECT id FROM api_keys WHERE \(delegated_user_id IS NOT NULL AND name = 'mcp-session:' \|\| delegated_user_id\) OR \(delegated_user_id IS NULL AND name GLOB 'mcp-session:\*'\) \)$/i,
    /^UPDATE api_keys SET revoked_at = COALESCE\(revoked_at, strftime\('[^']+', 'now'\)\) WHERE \(delegated_user_id IS NOT NULL AND name = 'mcp-session:' \|\| delegated_user_id\) OR \(delegated_user_id IS NULL AND name GLOB 'mcp-session:\*'\)$/i,
  ]],
  // v200 rewrites only samples stored as the wire kind 'ai-user-fetch', which
  // no reader ever matched, to 'ai_user_fetch', which every binary reads.
  [200, [
    /^UPDATE raw_event_samples SET event_type = 'ai_user_fetch' WHERE event_type = 'ai-user-fetch'$/i,
  ]],
  // v211 only fills its own new nullable column, from v207's applied time, on
  // sources holding referral rows written before v207. Older binaries never
  // read the column, so a rollback ignores it.
  [211, [
    /^UPDATE traffic_sources SET ai_referral_older_count_until = \( SELECT strftime\('[^']+', applied_at\) FROM _migrations WHERE version = 207 \) WHERE EXISTS \( SELECT 1 FROM ai_referral_events_hourly r WHERE r\.source_id = traffic_sources\.id AND r\.created_at < \(SELECT strftime\('[^']+', applied_at\) FROM _migrations WHERE version = 207\) \)$/i,
  ]],
  // v213 rebuilds only these two tables to admit 180d, preserving all columns,
  // defaults, indexes and project/run cascades. Older writers still use 7d,
  // 28d or 90d and omit the nullable report_definition column. The migration
  // upgrade/replay test in ga-search-landing-migration.test.ts proves retained
  // figures, provenance, uniqueness and cascades. INSERT must copy the same
  // named columns verbatim; do not allow arbitrary transforms or other tables.
  [213, [
    /^DROP TABLE IF EXISTS ga_search_landing_(windows|pages)_v213$/i,
    /^CREATE TABLE ga_search_landing_(windows|pages)_v213 \(.+\)$/i,
    /^INSERT INTO ga_search_landing_(windows|pages)_v213 \(( [a-z_, ]+ )\) SELECT\2FROM ga_search_landing_\1$/i,
    /^DROP TABLE ga_search_landing_(windows|pages)$/i,
    /^ALTER TABLE ga_search_landing_(windows|pages)_v213 RENAME TO ga_search_landing_\1$/i,
  ]],
  // A legacy DELETE still removes the timer. Only the new receipt table
  // records its last firing. refresh-queue.test.ts exercises both directions.
  [238, [
    /^CREATE TRIGGER IF NOT EXISTS preserve_legacy_refresh AFTER DELETE ON schedules WHEN OLD\.last_run_at IS NOT NULL AND OLD\.last_run_at IS NOT OLD\.last_refresh_reserved_at [^;]+ BEGIN INSERT INTO scheduled_refreshes \([^;]+ WHERE scheduled_refreshes\.due_at <= excluded\.due_at; END$/i,
  ]],
  // Only the seven kinds older binaries cannot parse move, verbatim. The
  // replacement trigger sees both tables when an older writer deletes a bundle.
  [239, [
    /^INSERT INTO integration_schedules \(([a-z_, ]+)\) SELECT \1 FROM schedules WHERE kind IN \('gsc-sync','bing-sync','bing-inspect-sitemap','ga-sync','google-ads-sync','gtm-sync','web-analytics-sync'\)$/i,
    /^DELETE FROM schedules WHERE kind IN \('gsc-sync','bing-sync','bing-inspect-sitemap','ga-sync','google-ads-sync','gtm-sync','web-analytics-sync'\)$/i,
    /^CREATE VIEW IF NOT EXISTS all_schedules AS SELECT ([a-z_, ]+) FROM schedules UNION ALL SELECT \1 FROM integration_schedules$/i,
    /^DROP TRIGGER IF EXISTS preserve_legacy_refresh$/i,
    /^CREATE TRIGGER IF NOT EXISTS preserve_legacy_refresh AFTER DELETE ON schedules WHEN OLD\.last_run_at IS NOT NULL AND OLD\.last_run_at IS NOT OLD\.last_refresh_reserved_at [^;]+ BEGIN INSERT INTO scheduled_refreshes \([^;]+ FROM all_schedules s WHERE s\.project_id = OLD\.project_id [^;]+ WHERE scheduled_refreshes\.due_at <= excluded\.due_at; END$/i,
  ]],
  // v240 preserves every existing row. All previous sentiment writers
  // supply the claimed work item ID on each result.
  [240, [
    /^CREATE TRIGGER IF NOT EXISTS sentiment_results_require_work_(insert|update) BEFORE \1 ON sentiment_results WHEN NEW\.work_item_id IS NULL BEGIN SELECT RAISE\(ABORT, 'Sentiment result requires a work item'\); END$/i,
  ]],
  // v241 rejects only missing IDs. Earlier API and scheduler writers
  // both create the run before persisting its request.
  [241, [
    /^CREATE TRIGGER IF NOT EXISTS site_crawl_requests_require_run_(insert|update) BEFORE \1 ON site_crawl_run_requests WHEN NEW\.run_id IS NULL BEGIN SELECT RAISE\(ABORT, 'Site crawl request requires a run'\); END$/i,
  ]],
  // v250 rebuilds the two manifest tables with the same columns, keys and
  // cascades, stored once (WITHOUT ROWID). Every row is copied; a manifest is
  // left null only where the new table now holds the same text. An older binary
  // reads null there as a manifest without source and version, and keeps every
  // hit count. The dropped indexes change no result.
  // verification-manifests-migration.test.ts proves rows, writes and cascades.
  [250, [
    /^INSERT OR IGNORE INTO traffic_verification_manifests \(id, manifest_json\) SELECT manifest_id, manifest_json FROM (crawler|ai_user_fetch)_verification_manifests_hourly WHERE manifest_json IS NOT NULL AND manifest_json <> 'null' GROUP BY manifest_id$/i,
    /^DROP TABLE IF EXISTS (crawler|ai_user_fetch)_verification_manifests_hourly_v250$/i,
    /^CREATE TABLE (crawler|ai_user_fetch)_verification_manifests_hourly_v250 \(.+ON DELETE CASCADE \) WITHOUT ROWID$/i,
    /^INSERT INTO (crawler|ai_user_fetch)_verification_manifests_hourly_v250 \(([a-z_, ]+), manifest_json, hits, created_at, updated_at\) SELECT \2, CASE WHEN manifest_json = \(SELECT m\.manifest_json FROM traffic_verification_manifests m WHERE m\.id = manifest_id\) THEN NULL ELSE manifest_json END, hits, created_at, updated_at FROM \1_verification_manifests_hourly ORDER BY \2$/i,
    /^DROP TABLE (crawler|ai_user_fetch)_verification_manifests_hourly$/i,
    /^ALTER TABLE (crawler|ai_user_fetch)_verification_manifests_hourly_v250 RENAME TO \1_verification_manifests_hourly$/i,
    /^DROP INDEX IF EXISTS idx_[a-z_]+$/i,
  ]],
  // v251 copies every Search Console row without its random id, which no read
  // needs. The nullable id column stays, so an older writer still inserts, and
  // row_id fills itself.
  [251, [
    /^DROP TABLE IF EXISTS gsc_search_data_v251$/i,
    /^CREATE TABLE gsc_search_data_v251 \( row_id INTEGER PRIMARY KEY, id TEXT, .+\)$/i,
    /^INSERT INTO gsc_search_data_v251 \(([a-z_, ]+)\) SELECT \1 FROM gsc_search_data$/i,
    /^DROP TABLE gsc_search_data$/i,
    /^ALTER TABLE gsc_search_data_v251 RENAME TO gsc_search_data$/i,
  ]],
])

test(`every migration after v${DOWNGRADE_BASELINE} has additive schema or reviewed data changes (downgrade-safe)`, () => {
  const newer = MIGRATION_VERSIONS.filter((mv) => mv.version > DOWNGRADE_BASELINE)
  expect(newer.length).toBeGreaterThan(0)
  for (const mv of newer) {
    for (const statement of mv.statements) {
      const normalized = statement.trim().replace(/\s+/g, ' ')
      expect(
        ADDITIVE.some((re) => re.test(normalized))
          || (REVIEWED_DATA_STATEMENTS.get(mv.version) ?? []).some((re) => re.test(normalized)),
        `v${mv.version} (${mv.name}) has an unreviewed non-additive statement: ${normalized.slice(0, 80)}`,
      ).toBe(true)
    }
  }
})

/**
 * `run` hooks execute arbitrary code the statement allowlist cannot see. A
 * post-baseline migration that needs one must be explicitly reviewed for
 * downgrade safety and listed here WITH a justification comment.
 */
const RUN_HOOK_ALLOWLIST: ReadonlySet<number> = new Set([
  // v95 only adds a defaulted column + index, but uses run() to skip partial
  // legacy schemas where ga_ai_referrals has not been bootstrapped yet.
  95,
  // v96 only rewrites `ga_ai_referrals.traffic_class` VALUES; it makes no schema
  // change. Downgrade-safe: the column is unknown to any binary older than v95,
  // so an older engine neither reads nor writes it. It needs run() because the
  // class comes from the shared TS classifier, which SQL cannot express (the
  // landing-page check requires URL parsing).
  96,
  // v98 only rewrites `query_snapshots.query_id` VALUES (relinks FK-orphaned
  // snapshots to the same-project query with matching normalized text); it
  // makes no schema change. Downgrade-safe: `query_id` has existed since the
  // initial schema and a populated FK is exactly what every binary expects —
  // an older engine reads the relinked rows the same way it reads rows that
  // were never orphaned. Idempotent via the `query_id IS NULL` guard.
  98,
  // v105 adds a nullable column in statements[] and uses run() only to POPULATE
  // it, recovering the served model from each row's already-stored
  // `raw_response.$.apiResponse.model`. Downgrade-safe: `served_model` is
  // unknown to any binary older than v105, so an older engine neither reads nor
  // writes it, and the column is nullable so an older writer's INSERT that
  // omits it still succeeds. The backfill only reads a JSON field that was
  // already persisted — it invents nothing and touches no other column.
  // Idempotent via the `served_model IS NULL` guard, which also stops it
  // overwriting a value the live insert path recorded.
  105,
  // v118 adds nullable snapshot execution/context columns and rebuilds `runs`
  // only to attach the same-project measurement-plan foreign key. It preserves
  // every existing column and row. An older binary ignores the new nullable
  // columns and continues to write valid runs; the hook is required because
  // SQLite cannot add a foreign key without a transactional table rebuild.
  118,
  // v130 adds a nullable column in statements[] and uses run() only to
  // POPULATE it with the derived Site Health state. Downgrade-safe:
  // `health_state` is unknown to any binary older than v130, so an older
  // engine neither reads nor writes it, and the column is nullable so an
  // older writer's INSERT that omits it still succeeds (the read surface
  // reports such a row as unfilterable rather than guessing). The hook is
  // required because the derivation folds fetch state, indexability, the
  // crawler's reasons, and canonical identity together, which SQL cannot
  // express without becoming a second implementation that drifts from the
  // contract; the backfill calls that same contract function directly. It
  // reads only columns already persisted on the row and invents nothing.
  // Idempotent via the `health_state IS NULL` guard, which also stops it
  // overwriting a value the live crawl path recorded.
  130,
  // v131 adds nullable/defaulted columns in statements[] and uses run() only
  // to POPULATE them: which stored links are nav, header, or footer chrome.
  // Downgrade-safe: `is_template`, `template_ratio`, and `template_detection`
  // are unknown to any binary older than v131, so an older engine neither
  // reads nor writes them; they are nullable, and the two counters it adds to
  // existing tables are NOT NULL with a default, so an older writer's INSERT
  // that omits every one of them still succeeds. The hook is required because
  // the derivation counts DISTINCT source pages per (target, normalized
  // anchor) pair, and the anchor normalizer is the contract's own function:
  // expressing it in SQL would be a second implementation that drifts. The
  // backfill reads only columns already persisted (anchors, node keys, the
  // attempt's fetched-page count) and invents nothing. Idempotent: each
  // attempt is reclassified from its own rows, so a retry writes the same
  // values. It deliberately does NOT rewrite published layout coordinates,
  // which are immutable per attempt; those rows keep
  // `template_links_excluded = 0` so the map can say so.
  131,
  // v132 deletes stored self-links and makes NO schema change. It uses run()
  // only because the statement allowlist is schema-shaped; the work is a
  // DELETE of rows the crawl engine already excluded from the page metrics
  // built in the same crawl, so the edge tables disagreed with their own page
  // rows and every self-linking page read one link higher in each direction.
  // Downgrade-safe: an older binary sees fewer edge rows, and the ones removed
  // are exactly the rows it was miscounting, so it is strictly better off.
  // Idempotent: a re-run deletes nothing once they are gone.
  132,
  // v133 makes NO schema change: it re-runs v131's backfill because the rule
  // v131 applied was wrong. v131 marked a link as chrome when its most
  // ubiquitous anchor was ubiquitous, but one row aggregates every anchor
  // between the same two pages, so an in-prose link sharing a row with a
  // footer link to the same target inherited the footer's ratio and was
  // hidden. The rule is now the least ubiquitous anchor. Downgrade-safe:
  // `is_template` and `template_ratio` are unknown to any binary older than
  // v131, and to a v131-or-newer binary these are the values its own
  // classifier would now produce from the same stored rows. It uses run() for
  // the same reason v131 does: the derivation counts DISTINCT source pages per
  // (target, normalized anchor) pair using the contract's own normalizer,
  // which SQL cannot express without becoming a second implementation.
  // Idempotent: the hook resets each attempt before writing, so a retry writes
  // the same values.
  133,
  // v140 adds a defaulted column in statements[] and uses run() to reclassify
  // stored dead-link findings: a finding whose `evidence.statusCode` is null
  // was never evidence of a broken link (the crawl got no response at all — a
  // timeout, a reset socket, throttling under our own concurrency), and those
  // rows were being served to clients as broken links. The hook rewrites the
  // three counts to absolute values derived from the surviving rows and
  // deletes the fabricated ones. Downgrade-safe on the same grounds as v132:
  // an older binary sees fewer dead-link rows, and the ones removed are
  // exactly the rows it was misreporting, so it is strictly better off;
  // `dead_links_unverified` is unknown to any binary older than v140 and is
  // NOT NULL with a default, so an older writer's INSERT that omits it still
  // succeeds. It uses run() because the statement allowlist is schema-shaped
  // and because `dead_links_checked` must lose exactly the DISTINCT targets
  // that were never reached, which is a per-attempt figure. Idempotent: the
  // HAVING clause selects only attempts still holding a fabricated row and
  // the delete removes exactly those, so a re-run selects nothing and
  // `dead_links_checked` cannot be reduced twice.
  140,
  // v158 only rewrites `agent_sessions.model_id` VALUES for rows still on the
  // retired DeepInfra agent default; it makes no schema change. Downgrade-safe:
  // `model_id` has existed since the table was introduced and both values are
  // ordinary provider model ids, so an older binary reads a rewritten row
  // exactly as it reads one a user selected by hand. It uses run() because the
  // statement allowlist is schema-shaped, and because a supported legacy
  // database can reach this version with no `agent_sessions` table at all (one
  // stamped above v38 resumes past the migration that creates it), so the
  // rewrite must be guarded by a table check. Idempotent via the
  // `model_id = 'zai-org/GLM-5.2'` predicate, which also stops it overwriting a
  // later explicit selection.
  158,
  // v165 rebuilds `llm_usage_events` and `agent_tool_events` only to drop the
  // `agent_session_id -> agent_sessions(id)` foreign key; every column, default,
  // index and the project/run keys are unchanged, and rows are copied verbatim.
  // The hook is required because SQLite cannot drop a foreign key without a
  // transactional table rebuild (as v118). Downgrade-safe: no binary reads the
  // ledgers' session id, and an older binary's writes are a subset of what the
  // relaxed table accepts. Its new-conversation handler re-keys the active row,
  // which now succeeds instead of failing on the key, and its resume and delete
  // handlers no longer null the ledger rows. Idempotent: a table without the
  // key is skipped.
  165,
  // v221 makes NO schema change: it moves crawler rows whose sampled user
  // agent is Claude-SearchBot from bot_id `anthropic-claudebot` to
  // `claude-searchbot` (with their provenance sidecar rows) and relabels the
  // matching crawler samples' classifier JSON. Downgrade-safe: `bot_id` is
  // free text that every binary reads and reports as stored, never mapping it
  // back to a rule, so an older binary reads a moved row like any other bot's;
  // its ingest writes new Claude-SearchBot hits under `anthropic-claudebot`
  // again, which is the pre-upgrade behavior. It uses run() because the
  // statement allowlist is schema-shaped, and because a legacy database that
  // resumes past the migrations creating these tables must skip the move.
  // Idempotent: the source rows are deleted after the copy, so a rerun
  // selects nothing, and the copy adds into an existing row instead of failing.
  221,
  // v222 adds a nullable column in statements[] and uses run() only to fill
  // it, on sources holding a hosted browser agent's hours. Downgrade-safe:
  // older binaries never read `ai_user_fetch_older_count_until`, and the
  // column is nullable so an older writer's INSERT that omits it succeeds. It
  // uses run() because the statement allowlist is schema-shaped, and because a
  // legacy database that resumes past the migrations creating the hourly
  // tables must skip the stamp. Idempotent: it only fills a NULL stamp.
  222,
  // v226 creates `project_search_docs` + `project_search_fts` and admin-only
  // `agent_search_docs` + `agent_search_fts` in statements[], and uses run() to
  // install table-existence-guarded sync triggers on source tables (so partial
  // legacy DBs stamped past earlier migrations upgrade cleanly) and backfill
  // existing rows into the new projection tables. Downgrade-safe: touches no
  // existing tables or columns, every trigger guards nullable/JSON columns with
  // COALESCE + json_valid so older rolled-back writers continue to succeed, and
  // backfill uses `INSERT OR IGNORE` on `UNIQUE(doc_kind, doc_id)` so retries
  // are idempotent.
  226,
  // v244 adds only nullable inspection columns, which older writers omit. The
  // hook skips an inspection table a partial legacy database does not have.
  244,
  // v245 adds one more nullable inspection column in the same guarded way.
  245,
  // v256 adds only nullable columns to v249's two tables, which older writers
  // omit. The hook skips a database that has yet to make them (see v258).
  256,
  // v257 moves the days of tables that only v8 previews had, and drops those.
  // No release reads them, so none misses them.
  257,
  // v258 runs v242-v257 again and nothing else, for a database that skipped
  // some of them. Each is reviewed above under its own version and safe to repeat.
  258,
])

test(`migrations after v${DOWNGRADE_BASELINE} define no run() hook unless explicitly allowlisted`, () => {
  for (const mv of MIGRATION_VERSIONS.filter((m) => m.version > DOWNGRADE_BASELINE)) {
    if (mv.run !== undefined) {
      expect(
        RUN_HOOK_ALLOWLIST.has(mv.version),
        `v${mv.version} (${mv.name}) defines a run() hook: review it for downgrade safety and allowlist it with a justification`,
      ).toBe(true)
    }
  }
})

test(`columns added after v${DOWNGRADE_BASELINE} are nullable or defaulted (old writers omit them)`, () => {
  for (const mv of MIGRATION_VERSIONS.filter((m) => m.version > DOWNGRADE_BASELINE)) {
    for (const statement of mv.statements) {
      const normalized = statement.trim().replace(/\s+/g, ' ')
      if (!/ADD COLUMN/i.test(normalized)) continue
      if (/NOT NULL/i.test(normalized)) {
        expect(/DEFAULT/i.test(normalized), `v${mv.version}: NOT NULL ADD COLUMN without DEFAULT`).toBe(true)
      }
    }
  }
})

test('an older binary boots cleanly against a fully-migrated newer DB (no throw, no re-apply)', () => {
  const { db, tmpDir } = tempDb()
  try {
    migrate(db) // the "newer binary" migrates the volume fully
    const before = db.$client.prepare('SELECT version, name FROM _migrations ORDER BY version').all()
    // Simulate the older binary: its MIGRATION_VERSIONS list ends at the
    // baseline. Booting it against the newer volume must be a clean no-op.
    const olderList = MIGRATION_VERSIONS.filter((mv) => mv.version <= DOWNGRADE_BASELINE)
    expect(() => migrate(db, olderList)).not.toThrow()
    const after = db.$client.prepare('SELECT version, name FROM _migrations ORDER BY version').all()
    expect(after).toEqual(before)
  } finally {
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('an older writer INSERT that omits post-baseline discovery columns still succeeds', () => {
  const { db, tmpDir } = tempDb()
  try {
    migrate(db)
    const now = new Date().toISOString()
    db.$client
      .prepare(`INSERT INTO projects (id, name, display_name, canonical_domain, country, language, created_at, updated_at)
                VALUES ('p1','old-writer','Old','example.com','US','en',?,?)`)
      .run(now, now)
    // The exact column set an older (pre-89) binary writes for a session.
    db.$client
      .prepare(`INSERT INTO discovery_sessions (id, project_id, status, icp_description, competitor_map, created_at)
                VALUES ('s1','p1','queued','icp','[]',?)`)
      .run(now)
    const row = db.$client
      .prepare(`SELECT seed_brand_filtered_count, buyer_description FROM discovery_sessions WHERE id='s1'`)
      .get() as Record<string, unknown>
    expect(row.seed_brand_filtered_count).toBeNull()
    expect(row.buyer_description).toBeNull()
  } finally {
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('an older writer INSERT into query_snapshots and insights succeeds with v226 FTS5 triggers active', () => {
  const { db, tmpDir } = tempDb()
  try {
    migrate(db)
    const now = new Date().toISOString()
    db.$client
      .prepare(`INSERT INTO projects (id, name, display_name, canonical_domain, country, language, created_at, updated_at)
                VALUES ('p1','old-writer','Old','example.com','US','en',?,?)`)
      .run(now, now)
    db.$client
      .prepare(`INSERT INTO queries (id, project_id, query, created_at) VALUES ('q1','p1','best roofing',?)`)
      .run(now)
    db.$client
      .prepare(`INSERT INTO runs (id, project_id, kind, status, trigger, created_at)
                VALUES ('r1','p1','answer-visibility','completed','manual',?)`)
      .run(now)
    // Minimal pre-v89 column set omitting query_text, cited_urls, answer_evidence,
    // plus malformed non-JSON raw_response to verify json_valid() guards.
    db.$client
      .prepare(`INSERT INTO query_snapshots (id, run_id, query_id, provider, citation_state, answer_text, cited_domains, competitor_overlap, raw_response, created_at)
                VALUES ('s1','r1','q1','gemini','cited','Example roofing guide.','["example.com"]','[]','not-json',?)`)
      .run(now)
    db.$client
      .prepare(`INSERT INTO insights (id, project_id, run_id, type, severity, title, query, provider, recommendation, cause, dismissed, created_at)
                VALUES ('i1','p1','r1','gain','high','Cited on roofing','best roofing','gemini',NULL,'not-json',0,?)`)
      .run(now)
    db.$client
      .prepare(`INSERT INTO agent_memory (id, project_id, key, value, source, created_at, updated_at)
                VALUES ('m1','p1','roofing-note','Keep warranty claim prominent','user',?,?)`)
      .run(now, now)
    db.$client
      .prepare(`INSERT INTO agent_sessions (id, project_id, system_prompt, model_provider, model_id, messages, follow_up_queue, created_at, updated_at)
                VALUES ('sess1','p1','sys','openai','gpt-5','not-json','[]',?,?)`)
      .run(now, now)

    const count = (db.$client.prepare(`SELECT COUNT(*) AS n FROM project_search_docs WHERE project_id = 'p1'`).get() as { n: number }).n
    expect(count).toBe(2)
    const agentCount = (db.$client.prepare(`SELECT COUNT(*) AS n FROM agent_search_docs WHERE project_id = 'p1'`).get() as { n: number }).n
    expect(agentCount).toBe(2)
    expect(() => db.$client.exec(`INSERT INTO project_search_fts(project_search_fts) VALUES('integrity-check')`)).not.toThrow()
    expect(() => db.$client.exec(`INSERT INTO agent_search_fts(agent_search_fts) VALUES('integrity-check')`)).not.toThrow()
  } finally {
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
