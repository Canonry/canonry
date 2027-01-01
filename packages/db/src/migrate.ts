import { sql } from 'drizzle-orm'
import {
  classifyAiReferralTrafficClass,
  createTemplateLinkPairIndex,
  deriveSiteHealthState,
  isTemplateLinkRatio,
  normalizeQueryText,
  observeTemplateLinkEdges,
  SiteHealthTemplateDetections,
  templateLinkRatio,
  templateLinkUbiquityAvailable,
  type TemplateLinkEdgeInput,
} from '@canonry/canonry-contracts'
import type { DatabaseClient } from './client.js'
import { parseJsonColumn } from './json.js'

const MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS projects (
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
  provider_models   TEXT NOT NULL DEFAULT '{}',
  config_source     TEXT NOT NULL DEFAULT 'cli',
  config_revision   INTEGER NOT NULL DEFAULT 1,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS queries (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  query       TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  UNIQUE(project_id, query)
);

CREATE TABLE IF NOT EXISTS competitors (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  domain      TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  UNIQUE(project_id, domain)
);

CREATE TABLE IF NOT EXISTS runs (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL DEFAULT 'answer-visibility',
  status      TEXT NOT NULL DEFAULT 'queued',
  trigger     TEXT NOT NULL DEFAULT 'manual',
  started_at  TEXT,
  finished_at TEXT,
  error       TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS query_snapshots (
  id                  TEXT PRIMARY KEY,
  run_id              TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  query_id            TEXT NOT NULL REFERENCES queries(id) ON DELETE CASCADE,
  provider            TEXT NOT NULL DEFAULT 'gemini',
  citation_state      TEXT NOT NULL,
  answer_text         TEXT,
  cited_domains       TEXT NOT NULL DEFAULT '[]',
  competitor_overlap  TEXT NOT NULL DEFAULT '[]',
  raw_response        TEXT,
  created_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id          TEXT PRIMARY KEY,
  project_id  TEXT REFERENCES projects(id) ON DELETE CASCADE,
  actor       TEXT NOT NULL,
  action      TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT,
  diff        TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  key_hash    TEXT NOT NULL UNIQUE,
  key_prefix  TEXT NOT NULL,
  scopes      TEXT NOT NULL DEFAULT '["*"]',
  created_at  TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at  TEXT
);

CREATE TABLE IF NOT EXISTS usage_counters (
  id          TEXT PRIMARY KEY,
  scope       TEXT NOT NULL,
  period      TEXT NOT NULL,
  metric      TEXT NOT NULL,
  count       INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL,
  UNIQUE(scope, period, metric)
);

CREATE INDEX IF NOT EXISTS idx_queries_project ON queries(project_id);
CREATE INDEX IF NOT EXISTS idx_competitors_project ON competitors(project_id);
CREATE INDEX IF NOT EXISTS idx_runs_project ON runs(project_id);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);
CREATE INDEX IF NOT EXISTS idx_snapshots_run ON query_snapshots(run_id);
CREATE INDEX IF NOT EXISTS idx_snapshots_query ON query_snapshots(query_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_project ON audit_log(project_id);
CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at);
CREATE TABLE IF NOT EXISTS schedules (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  cron_expr   TEXT NOT NULL,
  preset      TEXT,
  timezone    TEXT NOT NULL DEFAULT 'UTC',
  enabled     INTEGER NOT NULL DEFAULT 1,
  providers   TEXT NOT NULL DEFAULT '[]',
  last_run_at TEXT,
  next_run_at TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE(project_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  channel     TEXT NOT NULL,
  config      TEXT NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_api_keys_prefix ON api_keys(key_prefix);
CREATE INDEX IF NOT EXISTS idx_usage_scope_period ON usage_counters(scope, period);
-- NOTE: the (project_id) UNIQUE INDEX that used to live here was replaced by
-- v53's (project_id, kind) index. MIGRATION_SQL re-runs on every boot, so we
-- must NOT recreate the single-column index — it would conflict with v53 and
-- break traffic-sync schedule creation.
CREATE INDEX IF NOT EXISTS idx_notifications_project ON notifications(project_id);

-- Migration tracking: records which version has been applied.
-- On boot only versions > max applied version are run.
CREATE TABLE IF NOT EXISTS _migrations (
  version     INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  applied_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

/**
 * Subset of the drizzle DB API that's usable inside a transaction. The full
 * `DatabaseClient` type is the top-level drizzle instance which can't be
 * assigned from `db.transaction((tx) => ...)`'s `tx` argument.
 */
type MigrationDb = Pick<DatabaseClient, 'run' | 'all'>

/**
 * Each entry describes one migration version.  Statements are run in order
 * within the version; if any fail the version is not recorded, leaving it
 * pending for the next boot.  Long-running statements (e.g. large UPDATEs)
 * should be idempotent so they produce no side-effects on re-run.
 *
 * `run` is an optional escape hatch for migrations that need runtime
 * conditionals. It runs after `statements` within the same transaction.
 */
export interface MigrationVersion {
  version: number
  name: string
  statements: string[]
  run?: (tx: MigrationDb) => void
  /** SQLite must have FK enforcement off before a referenced table can be rebuilt. */
  disableForeignKeys?: boolean
}

/**
 * Relink orphaned snapshot attribution (v98). Historical declarative writes
 * (`canonry apply`, `PUT /queries`, `PUT /keywords`) replaced tracked-query
 * rows with delete-all + reinsert even when the texts were unchanged, so
 * `query_snapshots.query_id` (ON DELETE SET NULL) was silently nulled on
 * every apply — FK-based readers (the analytics/metrics trend) lost the
 * project's whole history while text-fallback readers kept working. The
 * write paths now preserve row identity for unchanged texts; this one-time
 * fix re-links every already-orphaned snapshot whose `query_text` matches
 * (via the SHARED `normalizeQueryText` — trim + lowercase) a tracked query
 * in the snapshot's own project. Matching runs in TS, not SQL: SQLite's
 * `lower()` folds ASCII only, so a SQL match would strand non-ASCII pairs
 * like `ÉCOLE` / `école` that the runtime normalizer considers equal — and
 * since v98 runs once per install, those FKs would stay broken forever.
 * Snapshots for genuinely retired queries have no match and correctly stay
 * unlinked. Idempotent: only `query_id IS NULL` rows are candidates, so a
 * re-run is a no-op. Exported so the migration test can exercise it against
 * seeded orphans.
 */
/**
 * Split every stored dead-link finding into the two claims it was conflating,
 * and drop the ones that were never evidence of anything.
 *
 * A finding carries `evidence.statusCode`. A number means the target ANSWERED
 * with an error and the link really is broken. A null means the crawl never got
 * a response — a timeout, a reset socket, throttling under crawl concurrency —
 * which says nothing about the URL and was being reported to clients as a
 * broken link anyway.
 *
 * Counts are rewritten to ABSOLUTE values derived from the surviving rows, and
 * `dead_links_checked` loses exactly the targets that were never reached (it
 * had counted them as checked). `unverified` is per TARGET, matching `checked`:
 * one unreachable URL linked from five pages is one unchecked target, not five.
 *
 * Idempotent: the `HAVING` clause selects only attempts that still hold a
 * fabricated row, and the delete removes exactly those, so a re-run selects
 * nothing and `dead_links_checked` cannot be reduced twice.
 */
export function reclassifyFabricatedDeadLinks(tx: MigrationDb): void {
  const affected = tx.all(sql`
    SELECT run_id AS runId, attempt_id AS attemptId,
      COUNT(DISTINCT CASE WHEN json_extract(evidence, '$.statusCode') IS NULL THEN target_url END) AS fabricatedTargets,
      SUM(CASE WHEN json_extract(evidence, '$.statusCode') IS NOT NULL THEN 1 ELSE 0 END) AS realFindings,
      SUM(CASE WHEN json_extract(evidence, '$.statusCode') IS NULL THEN 1 ELSE 0 END) AS fabricatedFindings
    FROM site_crawl_findings
    WHERE finding_type = 'dead-link'
    GROUP BY run_id, attempt_id
    HAVING fabricatedFindings > 0
  `) as Array<{ runId: string; attemptId: string; fabricatedTargets: number; realFindings: number }>

  for (const row of affected) {
    tx.run(sql`
      UPDATE site_crawl_snapshots
         SET dead_links_unverified = ${row.fabricatedTargets},
             dead_links_found = ${row.realFindings},
             findings_count = ${row.realFindings},
             dead_links_checked = MAX(0, dead_links_checked - ${row.fabricatedTargets})
       WHERE run_id = ${row.runId} AND attempt_id = ${row.attemptId}
    `)
  }

  tx.run(sql`
    DELETE FROM site_crawl_findings
     WHERE finding_type = 'dead-link'
       AND json_extract(evidence, '$.statusCode') IS NULL
  `)
}

export function relinkOrphanedSnapshotQueryIds(tx: MigrationDb): void {
  const orphans = tx.all(sql`
    SELECT qs.id AS snapId, qs.query_text AS text, r.project_id AS projectId
    FROM query_snapshots qs
    JOIN runs r ON r.id = qs.run_id
    WHERE qs.query_id IS NULL AND qs.query_text IS NOT NULL
  `) as Array<{ snapId: string; text: string; projectId: string }>
  if (orphans.length === 0) return

  const queryRows = tx.all(sql`SELECT id, project_id AS projectId, query FROM queries`) as Array<{
    id: string
    projectId: string
    query: string
  }>
  // project -> normalized text -> query id (first row wins on raw-text
  // duplicates; identical normalized text means identical attribution).
  const byProject = new Map<string, Map<string, string>>()
  for (const row of queryRows) {
    let perProject = byProject.get(row.projectId)
    if (!perProject) {
      perProject = new Map<string, string>()
      byProject.set(row.projectId, perProject)
    }
    const key = normalizeQueryText(row.query)
    if (!perProject.has(key)) perProject.set(key, row.id)
  }

  for (const orphan of orphans) {
    const queryId = byProject.get(orphan.projectId)?.get(normalizeQueryText(orphan.text))
    if (queryId) {
      tx.run(sql`UPDATE query_snapshots SET query_id = ${queryId} WHERE id = ${orphan.snapId}`)
    }
  }
}

/**
 * Recover the served model from already-stored raw responses (v105).
 * `query_snapshots.model` is the model we REQUESTED; the string the provider
 * reported SERVING was already inside `raw_response` at `$.apiResponse.model`
 * but was never promoted to a queryable column.
 *
 * Pure SQL is correct here (unlike v98): the value is a literal string at a
 * fixed JSON path, so there is nothing for TS to normalize. The extract is
 * naturally per-provider — openai / claude / perplexity / local all store an
 * OpenAI- or Anthropic-shaped envelope carrying `model`, while Gemini's
 * envelope carries `modelVersion`, which the pre-fix `responseToRecord`
 * dropped before storage. Gemini rows therefore yield NULL from this path and
 * stay NULL, which is the truth about them; a CDP row has no model identity at
 * all for the same reason.
 *
 * Guards, in order: the `served_model IS NULL` predicate makes a re-run a
 * no-op (idempotent, and it never overwrites a value written by the live
 * insert path), `json_valid` skips rows whose `raw_response` is truncated or
 * non-JSON rather than throwing, and the `IS NOT NULL` extract check leaves
 * rows whose envelope predates the `apiResponse` wrapper untouched.
 * Exported so the migration test can exercise it against seeded rows.
 */
/**
 * Populate `site_crawl_pages.health_state` for every page written before the
 * column existed (v130).
 *
 * The derivation folds fetch state, indexability, the crawler's reasons, and
 * canonical identity together, so it CANNOT be expressed as SQL without
 * becoming a second implementation that drifts from the contract. It does not
 * need to be: this runs in TypeScript inside the version's transaction and
 * calls `deriveSiteHealthState` directly, which is the same function the crawl
 * executor and every reader use.
 *
 * Batched so a large install does not build one enormous statement, and
 * idempotent: only `health_state IS NULL` rows are candidates, so a re-run is
 * a no-op.
 */
/**
 * Remove stored self-links (v132).
 *
 * Pure data change, no schema change. An older binary reading these tables
 * simply sees fewer edge rows, and the rows removed are ones it was counting
 * INCONSISTENTLY with its own page metrics, so a downgrade is strictly better
 * off without them.
 *
 * The graph sample is cleared by node key because a published sample edge is
 * already resolved to nodes; the source table is cleared by the normalized
 * URLs the writer compares in `isSelfLink`.
 */
function dropSiteCrawlSelfLinks(tx: MigrationDb): void {
  tx.run(sql.raw('DELETE FROM site_crawl_edges WHERE source_url = target_url'))
  tx.run(sql.raw('DELETE FROM site_crawl_graph_edges WHERE source_node_key = target_node_key'))
}

function backfillSiteCrawlPageHealthState(tx: MigrationDb): void {
  const BATCH = 500
  for (;;) {
    const rows = tx.all(sql.raw(`
      SELECT id, node_key, fetch_state, indexability_state, indexability_reasons, canonical_node_key
      FROM site_crawl_pages
      WHERE health_state IS NULL
      LIMIT ${BATCH}
    `)) as Array<{
      id: string
      node_key: string
      fetch_state: string
      indexability_state: string
      indexability_reasons: string | null
      canonical_node_key: string | null
    }>
    if (rows.length === 0) return

    for (const row of rows) {
      const healthState = deriveSiteHealthState({
        fetchState: row.fetch_state,
        indexabilityState: row.indexability_state,
        indexabilityReasons: parseJsonColumn<string[]>(row.indexability_reasons, []),
        canonicalNodeKey: row.canonical_node_key,
        nodeKey: row.node_key,
      })
      tx.run(sql`UPDATE site_crawl_pages SET health_state = ${healthState} WHERE id = ${row.id}`)
    }
    if (rows.length < BATCH) return
  }
}

/**
 * Read one attempt's links in `edge_key` order, in bounded batches.
 *
 * Keyset (not OFFSET) paging, so the unique `(project, run, attempt, edge_key)`
 * index seeks straight to each batch instead of re-walking every prior row at
 * the million-link crawl budget.
 */
function* streamSiteCrawlTemplateLinkEdges(
  tx: MigrationDb,
  attemptId: string,
  batchSize = 2_000,
): Generator<TemplateLinkEdgeInput[]> {
  let after = ''
  for (;;) {
    const rows = tx.all(sql`
      SELECT edge_key, source_node_key, target_node_key, anchors, relation
      FROM site_crawl_edges
      WHERE attempt_id = ${attemptId} AND edge_key > ${after}
      ORDER BY edge_key
      LIMIT ${batchSize}
    `) as Array<{
      edge_key: string
      source_node_key: string
      target_node_key: string | null
      anchors: string | null
      relation: string
    }>
    if (rows.length === 0) return
    yield rows.map((row) => ({
      edgeKey: row.edge_key,
      sourceNodeKey: row.source_node_key,
      targetNodeKey: row.target_node_key,
      anchors: parseJsonColumn<string[]>(row.anchors, []),
      relation: row.relation,
    }))
    after = rows[rows.length - 1]!.edge_key
    if (rows.length < batchSize) return
  }
}

/** Bounded `IN (...)` writes: SQLite caps bound parameters, and a JSON array is one. */
function* chunked<T>(values: readonly T[], size = 500): Generator<T[]> {
  for (let offset = 0; offset < values.length; offset += size) {
    yield values.slice(offset, offset + size)
  }
}

/**
 * Classify every stored scan's links as nav/header/footer chrome or content.
 *
 * The derivation is never rewritten in SQL: this calls the contract's own
 * `templateLinkRatio`, the same function the publish path uses, so there is no
 * second implementation to drift. What it deliberately does NOT do is rewrite
 * a published layout's coordinates, which are immutable per attempt: an old
 * scan gains a working filter and truthful counts, and its graph layout row
 * keeps `template_links_excluded = 0` so the map can say its positions still
 * include the nav mesh.
 *
 * Idempotent: every attempt is reclassified from its own stored rows, so a
 * retry produces the same result.
 *
 * Ubiquity only, on purpose and permanently. This hook runs at migrations 131
 * and 133, both of which land BEFORE the placement columns exist (138), and
 * every scan it can reach was captured by a crawler that never recorded where a
 * link sat. There is no placement to read and none to invent, so a stored scan
 * keeps the ubiquity answer and its snapshot keeps a NULL ruleset version,
 * which is what makes reads report `applied` rather than `applied-placement`.
 */
function backfillSiteCrawlTemplateLinks(tx: MigrationDb): void {
  // Attempts, not links: the small table drives the loop, an attempt with no
  // links still needs its snapshot state, and nothing scans the link table to
  // find work.
  const attempts = tx.all(sql.raw(`
    SELECT
      a.id                AS attempt_id,
      a.project_id        AS project_id,
      a.run_id            AS run_id,
      COALESCE(NULLIF(a.pages_fetched, 0), s.pages_fetched, 0) AS pages_fetched
    FROM site_crawl_attempts AS a
    LEFT JOIN site_crawl_snapshots AS s
      ON s.project_id = a.project_id AND s.run_id = a.run_id AND s.attempt_id = a.id
  `)) as Array<{ attempt_id: string; project_id: string; run_id: string; pages_fetched: number }>

  for (const attempt of attempts) {
    const ubiquityAvailable = templateLinkUbiquityAvailable(attempt.pages_fetched)
    const detection = ubiquityAvailable
      ? SiteHealthTemplateDetections.applied
      : SiteHealthTemplateDetections['unavailable-too-few-pages']
    const scope = { attemptId: attempt.attempt_id, projectId: attempt.project_id, runId: attempt.run_id }

    // Start from "classified, not a template link" for the whole attempt. A
    // NULL left behind here would be read as an unclassified legacy scan.
    tx.run(sql`
      UPDATE site_crawl_edges SET is_template = 0, template_ratio = NULL
      WHERE project_id = ${scope.projectId} AND run_id = ${scope.runId} AND attempt_id = ${scope.attemptId}
    `)
    tx.run(sql`
      UPDATE site_crawl_graph_edges SET is_template = 0
      WHERE project_id = ${scope.projectId} AND run_id = ${scope.runId} AND attempt_id = ${scope.attemptId}
    `)

    if (detection === SiteHealthTemplateDetections.applied) {
      const index = createTemplateLinkPairIndex()
      for (const batch of streamSiteCrawlTemplateLinkEdges(tx, scope.attemptId)) {
        observeTemplateLinkEdges(index, batch)
      }
      // Grouped by the exact ratio so the number of statements is bounded by
      // distinct source-page counts, not by the link budget.
      const keysByRatio = new Map<number, string[]>()
      const templateEdgeKeys: string[] = []
      for (const batch of streamSiteCrawlTemplateLinkEdges(tx, scope.attemptId)) {
        for (const edge of batch) {
          const ratio = templateLinkRatio(index, attempt.pages_fetched, edge)
          if (ratio == null) continue
          const group = keysByRatio.get(ratio)
          if (group) group.push(edge.edgeKey)
          else keysByRatio.set(ratio, [edge.edgeKey])
          if (isTemplateLinkRatio(ratio)) templateEdgeKeys.push(edge.edgeKey)
        }
      }
      for (const [ratio, edgeKeys] of keysByRatio) {
        const isTemplate = isTemplateLinkRatio(ratio) ? 1 : 0
        for (const chunk of chunked(edgeKeys)) {
          tx.run(sql`
            UPDATE site_crawl_edges SET is_template = ${isTemplate}, template_ratio = ${ratio}
            WHERE project_id = ${scope.projectId} AND run_id = ${scope.runId} AND attempt_id = ${scope.attemptId}
              AND edge_key IN (SELECT value FROM json_each(${JSON.stringify(chunk)}))
          `)
        }
      }
      for (const chunk of chunked(templateEdgeKeys)) {
        tx.run(sql`
          UPDATE site_crawl_graph_edges SET is_template = 1
          WHERE project_id = ${scope.projectId} AND run_id = ${scope.runId} AND attempt_id = ${scope.attemptId}
            AND edge_key IN (SELECT value FROM json_each(${JSON.stringify(chunk)}))
        `)
      }
    }

    // The same graph-compatible scope `prepareSiteCrawlGraphLayout` counts:
    // internal anchor links whose source AND target are both crawl pages.
    tx.run(sql`
      UPDATE site_crawl_graph_layouts
      SET total_template_edges = (
        SELECT COUNT(*)
        FROM site_crawl_edges AS e
        INNER JOIN site_crawl_pages AS source_page
          ON source_page.project_id = e.project_id AND source_page.run_id = e.run_id
          AND source_page.attempt_id = e.attempt_id AND source_page.node_key = e.source_node_key
        INNER JOIN site_crawl_pages AS target_page
          ON target_page.project_id = e.project_id AND target_page.run_id = e.run_id
          AND target_page.attempt_id = e.attempt_id AND target_page.node_key = e.target_node_key
        WHERE e.project_id = ${scope.projectId} AND e.run_id = ${scope.runId} AND e.attempt_id = ${scope.attemptId}
          AND e.internal = 1 AND e.relation = 'anchor' AND e.is_template = 1
      )
      WHERE project_id = ${scope.projectId} AND run_id = ${scope.runId} AND attempt_id = ${scope.attemptId}
    `)
    tx.run(sql`
      UPDATE site_crawl_snapshots SET template_detection = ${detection}
      WHERE project_id = ${scope.projectId} AND run_id = ${scope.runId} AND attempt_id = ${scope.attemptId}
    `)
  }
}

function backfillQuerySnapshotServedModel(tx: MigrationDb): void {
  tx.run(sql.raw(`
    UPDATE query_snapshots
    SET served_model = json_extract(raw_response, '$.apiResponse.model')
    WHERE served_model IS NULL
      AND raw_response IS NOT NULL
      AND json_valid(raw_response)
      AND json_extract(raw_response, '$.apiResponse.model') IS NOT NULL
  `))
}

// Freeze v239's copy and view projections. Legacy schedules acquired columns in several migrations.
const V239_SCHEDULE_COLUMNS = `id, project_id, kind, cron_expr, recurrence, preset, timezone, enabled,
  providers, source_id, site_audit_checks, last_run_at, next_run_at, calendar_dispatch,
  last_refresh_reserved_at, integration_enabled, enabled_at, created_at, updated_at`
const V239_INDEPENDENT_KINDS = "('gsc-sync','bing-sync','bing-inspect-sitemap','ga-sync','google-ads-sync','gtm-sync','web-analytics-sync')"

export const MIGRATION_VERSIONS: ReadonlyArray<MigrationVersion> = [
  {
    version: 2,
    name: 'add-providers-column',
    statements: [
      `ALTER TABLE projects ADD COLUMN providers TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    version: 3,
    name: 'add-webhook-secret',
    statements: [
      `ALTER TABLE notifications ADD COLUMN webhook_secret TEXT`,
    ],
  },
  {
    version: 4,
    name: 'add-owned-domains',
    statements: [
      `ALTER TABLE projects ADD COLUMN owned_domains TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    version: 5,
    name: 'add-snapshot-model',
    statements: [
      `ALTER TABLE query_snapshots ADD COLUMN model TEXT`,
      `UPDATE query_snapshots SET model = json_extract(raw_response, '$.model') WHERE model IS NULL AND raw_response IS NOT NULL AND json_extract(raw_response, '$.model') IS NOT NULL`,
    ],
  },
  {
    version: 6,
    name: 'gsc-integration',
    statements: [
      // google_connections (domain-scoped)
      // WARNING: access_token, refresh_token are authentication material; consider storing in config.yaml per AGENTS.md
      `CREATE TABLE IF NOT EXISTS google_connections (
        id              TEXT PRIMARY KEY,
        domain          TEXT NOT NULL,
        connection_type TEXT NOT NULL,
        property_id     TEXT,
        access_token    TEXT,
        refresh_token   TEXT,
        token_expires_at TEXT,
        scopes          TEXT NOT NULL DEFAULT '[]',
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_google_conn_domain_type ON google_connections(domain, connection_type)`,
      // gsc_search_data
      `CREATE TABLE IF NOT EXISTS gsc_search_data (
        id            TEXT PRIMARY KEY,
        project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        sync_run_id   TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        date          TEXT NOT NULL,
        query         TEXT NOT NULL,
        page          TEXT NOT NULL,
        country       TEXT,
        device        TEXT,
        clicks        INTEGER NOT NULL DEFAULT 0,
        impressions   INTEGER NOT NULL DEFAULT 0,
        ctr           TEXT NOT NULL DEFAULT '0',
        position      TEXT NOT NULL DEFAULT '0',
        created_at    TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_search_project_date ON gsc_search_data(project_id, date)`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_search_query ON gsc_search_data(query)`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_search_run ON gsc_search_data(sync_run_id)`,
      // gsc_url_inspections
      `CREATE TABLE IF NOT EXISTS gsc_url_inspections (
        id                TEXT PRIMARY KEY,
        project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        sync_run_id       TEXT REFERENCES runs(id) ON DELETE CASCADE,
        url               TEXT NOT NULL,
        indexing_state    TEXT,
        verdict           TEXT,
        coverage_state    TEXT,
        page_fetch_state  TEXT,
        robots_txt_state  TEXT,
        crawl_time        TEXT,
        last_crawl_result TEXT,
        is_mobile_friendly INTEGER,
        rich_results      TEXT NOT NULL DEFAULT '[]',
        referring_urls    TEXT NOT NULL DEFAULT '[]',
        inspected_at      TEXT NOT NULL,
        created_at        TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_inspect_project_url ON gsc_url_inspections(project_id, url)`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_inspect_run ON gsc_url_inspections(sync_run_id)`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_inspect_url_time ON gsc_url_inspections(url, inspected_at)`,
    ],
  },
  {
    version: 7,
    name: 'gsc-coverage-snapshots',
    statements: [
      `CREATE TABLE IF NOT EXISTS gsc_coverage_snapshots (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        sync_run_id     TEXT REFERENCES runs(id) ON DELETE CASCADE,
        date            TEXT NOT NULL,
        indexed         INTEGER NOT NULL DEFAULT 0,
        not_indexed     INTEGER NOT NULL DEFAULT 0,
        reason_breakdown TEXT NOT NULL DEFAULT '{}',
        created_at      TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_coverage_snap_project_date ON gsc_coverage_snapshots(project_id, date)`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_coverage_snap_run ON gsc_coverage_snapshots(sync_run_id)`,
    ],
  },
  {
    version: 8,
    name: 'location-aware-sweeps',
    statements: [
      `ALTER TABLE projects ADD COLUMN locations TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE projects ADD COLUMN default_location TEXT`,
      `ALTER TABLE query_snapshots ADD COLUMN location TEXT`,
    ],
  },
  {
    version: 9,
    name: 'add-run-location',
    statements: [
      `ALTER TABLE runs ADD COLUMN location TEXT`,
    ],
  },
  {
    version: 10,
    name: 'add-sitemap-url',
    statements: [
      `ALTER TABLE google_connections ADD COLUMN sitemap_url TEXT`,
    ],
  },
  {
    version: 11,
    name: 'add-screenshot-path',
    statements: [
      `ALTER TABLE query_snapshots ADD COLUMN screenshot_path TEXT`,
    ],
  },
  {
    version: 12,
    name: 'bing-wmt-integration',
    statements: [
      // bing_connections
      `CREATE TABLE IF NOT EXISTS bing_connections (
        id          TEXT PRIMARY KEY,
        domain      TEXT NOT NULL,
        site_url    TEXT,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_bing_conn_domain ON bing_connections(domain)`,
      // bing_url_inspections
      `CREATE TABLE IF NOT EXISTS bing_url_inspections (
        id                TEXT PRIMARY KEY,
        project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        url               TEXT NOT NULL,
        http_code         INTEGER,
        in_index          INTEGER,
        last_crawled_date TEXT,
        in_index_date     TEXT,
        inspected_at      TEXT NOT NULL,
        created_at        TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_bing_inspect_project_url ON bing_url_inspections(project_id, url)`,
      `CREATE INDEX IF NOT EXISTS idx_bing_inspect_url_time ON bing_url_inspections(url, inspected_at)`,
      // bing_keyword_stats
      `CREATE TABLE IF NOT EXISTS bing_keyword_stats (
        id               TEXT PRIMARY KEY,
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        query            TEXT NOT NULL,
        impressions      INTEGER NOT NULL DEFAULT 0,
        clicks           INTEGER NOT NULL DEFAULT 0,
        ctr              TEXT NOT NULL DEFAULT '0',
        average_position TEXT NOT NULL DEFAULT '0',
        synced_at        TEXT NOT NULL,
        created_at       TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_bing_keyword_project ON bing_keyword_stats(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_bing_keyword_query ON bing_keyword_stats(query)`,
    ],
  },
  {
    version: 13,
    name: 'ga4-integration',
    statements: [
      // ga_connections
      // WARNING: private_key is authentication material; consider storing in config.yaml per AGENTS.md
      `CREATE TABLE IF NOT EXISTS ga_connections (
        id            TEXT PRIMARY KEY,
        project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        property_id   TEXT NOT NULL,
        client_email  TEXT NOT NULL,
        private_key   TEXT NOT NULL,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_conn_project ON ga_connections(project_id)`,
      // ga_traffic_snapshots
      `CREATE TABLE IF NOT EXISTS ga_traffic_snapshots (
        id               TEXT PRIMARY KEY,
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        date             TEXT NOT NULL,
        landing_page     TEXT NOT NULL,
        sessions         INTEGER NOT NULL DEFAULT 0,
        organic_sessions INTEGER NOT NULL DEFAULT 0,
        users            INTEGER NOT NULL DEFAULT 0,
        synced_at        TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ga_traffic_project_date ON ga_traffic_snapshots(project_id, date)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_traffic_page ON ga_traffic_snapshots(landing_page)`,
    ],
  },
  {
    version: 14,
    name: 'ga4-traffic-summaries',
    statements: [
      `CREATE TABLE IF NOT EXISTS ga_traffic_summaries (
        id                     TEXT PRIMARY KEY,
        project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        period_start           TEXT NOT NULL,
        period_end             TEXT NOT NULL,
        total_sessions         INTEGER NOT NULL DEFAULT 0,
        total_organic_sessions INTEGER NOT NULL DEFAULT 0,
        total_users            INTEGER NOT NULL DEFAULT 0,
        synced_at              TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ga_summary_project ON ga_traffic_summaries(project_id)`,
    ],
  },
  {
    version: 15,
    name: 'bing-inspect-columns',
    statements: [
      `ALTER TABLE bing_url_inspections ADD COLUMN document_size INTEGER`,
      `ALTER TABLE bing_url_inspections ADD COLUMN anchor_count INTEGER`,
      `ALTER TABLE bing_url_inspections ADD COLUMN discovery_date TEXT`,
    ],
  },
  {
    version: 16,
    name: 'recommended-competitors',
    statements: [
      `ALTER TABLE query_snapshots ADD COLUMN recommended_competitors TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    version: 17,
    name: 'ga4-ai-referrals',
    statements: [
      `CREATE TABLE IF NOT EXISTS ga_ai_referrals (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        date        TEXT NOT NULL,
        source      TEXT NOT NULL,
        medium      TEXT NOT NULL,
        sessions    INTEGER NOT NULL DEFAULT 0,
        users       INTEGER NOT NULL DEFAULT 0,
        synced_at   TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ga_ai_ref_project_date ON ga_ai_referrals(project_id, date)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_ai_ref_source ON ga_ai_referrals(source)`,
    ],
  },
  {
    version: 18,
    name: 'answer-mentioned',
    statements: [
      `ALTER TABLE query_snapshots ADD COLUMN answer_mentioned INTEGER`,
    ],
  },
  {
    version: 19,
    name: 'named-unique-indexes',
    statements: [
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_queries_project_query ON queries(project_id, query)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_competitors_project_domain ON competitors(project_id, domain)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_schedules_project ON schedules(project_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_usage_scope_period_metric ON usage_counters(scope, period, metric)`,
      `ALTER TABLE projects ADD COLUMN config_source TEXT NOT NULL DEFAULT 'cli'`,
      `ALTER TABLE projects ADD COLUMN config_revision INTEGER NOT NULL DEFAULT 1`,
    ],
  },
  {
    version: 20,
    name: 'ga4-source-dimension',
    statements: [
      // Values: 'session' (sessionSource), 'first_user' (firstUserSource), 'manual_utm' (manualSource/utm_source)
      `ALTER TABLE ga_ai_referrals ADD COLUMN source_dimension TEXT NOT NULL DEFAULT 'session'`,
      // Adopt the widened unique key (now including source_dimension). This
      // version intentionally does NOT drop the prior narrow index
      // idx_ga_ai_ref_unique — the original v17 + v20 pair did, but replaying
      // that pair on a DB where data has since accumulated duplicates on the
      // narrow key would crash (the bug this PR fixes). Any DB that ran the
      // historical v20 once already has the narrow index gone; brand-new DBs
      // never create it because v17 was rewritten to omit it. Anything else
      // is repaired by v46, which drops idx_ga_ai_ref_unique_v2 and lands on
      // the final (…, source_dimension, landing_page) index.
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_ai_ref_unique_v2 ON ga_ai_referrals(project_id, date, source, medium, source_dimension)`,
    ],
  },
  {
    version: 21,
    name: 'snapshot-filtering-indexes',
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_snapshots_citation_state ON query_snapshots(citation_state)`,
      `CREATE INDEX IF NOT EXISTS idx_snapshots_provider_model ON query_snapshots(provider, model)`,
      `CREATE INDEX IF NOT EXISTS idx_snapshots_location ON query_snapshots(location)`,
    ],
  },
  {
    version: 22,
    name: 'insights-table',
    statements: [
      `CREATE TABLE IF NOT EXISTS insights (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        type            TEXT NOT NULL,
        severity        TEXT NOT NULL,
        title           TEXT NOT NULL,
        query           TEXT NOT NULL,
        provider        TEXT NOT NULL,
        recommendation  TEXT,
        cause           TEXT,
        dismissed       INTEGER NOT NULL DEFAULT 0,
        created_at      TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_insights_project ON insights(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_insights_created ON insights(created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_insights_query_provider ON insights(query, provider)`,
    ],
  },
  {
    version: 23,
    name: 'health-snapshots-table',
    statements: [
      `CREATE TABLE IF NOT EXISTS health_snapshots (
        id                  TEXT PRIMARY KEY,
        project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        overall_cited_rate  TEXT NOT NULL,
        total_pairs         INTEGER NOT NULL,
        cited_pairs         INTEGER NOT NULL,
        provider_breakdown  TEXT NOT NULL DEFAULT '{}',
        created_at          TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_health_snapshots_project ON health_snapshots(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_health_snapshots_created ON health_snapshots(created_at)`,
    ],
  },
  {
    version: 24,
    name: 'intelligence-run-id',
    statements: [
      `ALTER TABLE insights ADD COLUMN run_id TEXT REFERENCES runs(id) ON DELETE CASCADE`,
      `CREATE INDEX IF NOT EXISTS idx_insights_run ON insights(run_id)`,
      `ALTER TABLE health_snapshots ADD COLUMN run_id TEXT REFERENCES runs(id) ON DELETE CASCADE`,
      `CREATE INDEX IF NOT EXISTS idx_health_snapshots_run ON health_snapshots(run_id)`,
    ],
  },
  {
    version: 25,
    name: 'ga4-social-referrals',
    statements: [
      // Uses GA4's native sessionDefaultChannelGroup for social classification
      `CREATE TABLE IF NOT EXISTS ga_social_referrals (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        date            TEXT NOT NULL,
        source          TEXT NOT NULL,
        medium          TEXT NOT NULL,
        channel_group   TEXT NOT NULL DEFAULT 'Organic Social',
        sessions        INTEGER NOT NULL DEFAULT 0,
        users           INTEGER NOT NULL DEFAULT 0,
        synced_at       TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ga_social_ref_project_date ON ga_social_referrals(project_id, date)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_social_ref_source ON ga_social_referrals(source)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_social_ref_unique ON ga_social_referrals(project_id, date, source, medium, channel_group)`,
    ],
  },
  {
    version: 26,
    name: 'bing-coverage-snapshots',
    statements: [
      `CREATE TABLE IF NOT EXISTS bing_coverage_snapshots (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        date            TEXT NOT NULL,
        indexed         INTEGER NOT NULL DEFAULT 0,
        not_indexed     INTEGER NOT NULL DEFAULT 0,
        unknown         INTEGER NOT NULL DEFAULT 0,
        created_at      TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_bing_coverage_snap_project_date ON bing_coverage_snapshots(project_id, date)`,
    ],
  },
  {
    version: 27,
    name: 'credential-columns-removed-from-schema',
    statements: [
      // Credential columns removed from Drizzle schema — credentials now live in config.yaml.
      // Physical columns intentionally retained for one-time migration by server.ts.
      // No DDL statements needed.
    ],
  },
  {
    version: 28,
    name: 'sync-run-id-bing-inspect',
    statements: [
      `ALTER TABLE bing_url_inspections ADD COLUMN sync_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE`,
      `CREATE INDEX IF NOT EXISTS idx_bing_inspect_run ON bing_url_inspections(sync_run_id)`,
    ],
  },
  {
    version: 29,
    name: 'sync-run-id-ga-traffic',
    statements: [
      `ALTER TABLE ga_traffic_snapshots ADD COLUMN sync_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE`,
      `CREATE INDEX IF NOT EXISTS idx_ga_traffic_run ON ga_traffic_snapshots(sync_run_id)`,
    ],
  },
  {
    version: 30,
    name: 'sync-run-id-ga-ai-ref',
    statements: [
      `ALTER TABLE ga_ai_referrals ADD COLUMN sync_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE`,
      `CREATE INDEX IF NOT EXISTS idx_ga_ai_ref_run ON ga_ai_referrals(sync_run_id)`,
    ],
  },
  {
    version: 31,
    name: 'sync-run-id-ga-social-ref',
    statements: [
      `ALTER TABLE ga_social_referrals ADD COLUMN sync_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE`,
      `CREATE INDEX IF NOT EXISTS idx_ga_social_ref_run ON ga_social_referrals(sync_run_id)`,
    ],
  },
  {
    version: 32,
    name: 'sync-run-id-ga-summary',
    statements: [
      `ALTER TABLE ga_traffic_summaries ADD COLUMN sync_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE`,
      `CREATE INDEX IF NOT EXISTS idx_ga_summary_run ON ga_traffic_summaries(sync_run_id)`,
    ],
  },
  {
    version: 33,
    name: 'sync-run-id-bing-coverage',
    statements: [
      `ALTER TABLE bing_coverage_snapshots ADD COLUMN sync_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE`,
      `CREATE INDEX IF NOT EXISTS idx_bing_coverage_snap_run ON bing_coverage_snapshots(sync_run_id)`,
    ],
  },
  {
    version: 34,
    name: 'bing-coverage-index-rename',
    statements: [
      `DROP INDEX IF EXISTS idx_bing_coverage_snap_project_date`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_bing_coverage_snap_project_date_unique ON bing_coverage_snapshots(project_id, date)`,
    ],
  },
  {
    version: 35,
    name: 'snapshot-created-at-index',
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_snapshots_created_at ON query_snapshots(created_at)`,
    ],
  },
  {
    version: 36,
    name: 'sql-injection-review',
    statements: [
      // Transaction handling and SQL injection review: verified all strings
      // use SQLite ? binding via Drizzle. No parameterization changes needed.
    ],
  },
  {
    version: 37,
    name: 'legacy-credential-cleanup',
    statements: [
      // The legacy credential columns (private_key on ga_connections; access_token,
      // refresh_token, token_expires_at on google_connections) are removed by the
      // extractLegacyCredentials / dropLegacyCredentialColumns pair.
      // Callers read the rows, persist them to config.yaml, and only then drop
      // the columns so a failed config write doesn't permanently lose credentials.
      // No DDL statements here — columns are dropped via exported functions below.
    ],
  },
  {
    version: 38,
    name: 'agent-sessions',
    statements: [
      `CREATE TABLE IF NOT EXISTS agent_sessions (
        id                TEXT PRIMARY KEY,
        project_id        TEXT NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
        system_prompt     TEXT NOT NULL,
        model_provider    TEXT NOT NULL,
        model_id          TEXT NOT NULL,
        messages          TEXT NOT NULL DEFAULT '[]',
        follow_up_queue   TEXT NOT NULL DEFAULT '[]',
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_agent_sessions_project ON agent_sessions(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_agent_sessions_updated ON agent_sessions(updated_at)`,
    ],
  },
  {
    version: 39,
    name: 'aero-provider-rename',
    statements: [
      // Align Aero provider IDs with sweep naming — anthropic→claude, google→gemini.
      // Idempotent: the UPDATE is a no-op once the rename has been applied.
      `UPDATE agent_sessions SET model_provider = 'claude' WHERE model_provider = 'anthropic'`,
      `UPDATE agent_sessions SET model_provider = 'gemini' WHERE model_provider = 'google'`,
    ],
  },
  {
    version: 40,
    name: 'agent-memory',
    statements: [
      `CREATE TABLE IF NOT EXISTS agent_memory (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        key         TEXT NOT NULL,
        value       TEXT NOT NULL,
        source      TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_agent_memory_project_key
        ON agent_memory(project_id, key)`,
      `CREATE INDEX IF NOT EXISTS idx_agent_memory_project_updated
        ON agent_memory(project_id, updated_at)`,
    ],
  },
  {
    version: 41,
    name: 'common-crawl-backlinks',
    statements: [
      // cc_release_syncs
      `CREATE TABLE IF NOT EXISTS cc_release_syncs (
        id                      TEXT PRIMARY KEY,
        release                 TEXT NOT NULL UNIQUE,
        status                  TEXT NOT NULL,
        phase_detail            TEXT,
        vertex_path             TEXT,
        edges_path              TEXT,
        vertex_sha256           TEXT,
        edges_sha256            TEXT,
        vertex_bytes            INTEGER,
        edges_bytes             INTEGER,
        projects_processed      INTEGER,
        domains_discovered      INTEGER,
        download_started_at     TEXT,
        download_finished_at    TEXT,
        query_started_at        TEXT,
        query_finished_at       TEXT,
        error                   TEXT,
        created_at              TEXT NOT NULL,
        updated_at              TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_cc_release_syncs_status ON cc_release_syncs(status)`,
      // backlink_domains
      `CREATE TABLE IF NOT EXISTS backlink_domains (
        id               TEXT PRIMARY KEY,
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        release_sync_id  TEXT NOT NULL REFERENCES cc_release_syncs(id) ON DELETE CASCADE,
        release          TEXT NOT NULL,
        target_domain    TEXT NOT NULL,
        linking_domain   TEXT NOT NULL,
        num_hosts        INTEGER NOT NULL,
        created_at       TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_backlink_domains_project ON backlink_domains(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_backlink_domains_release_sync ON backlink_domains(release_sync_id)`,
      `CREATE INDEX IF NOT EXISTS idx_backlink_domains_project_release ON backlink_domains(project_id, release)`,
      `CREATE INDEX IF NOT EXISTS idx_backlink_domains_hosts ON backlink_domains(num_hosts)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_backlink_domains_unique ON backlink_domains(project_id, release, linking_domain)`,
      // backlink_summaries
      `CREATE TABLE IF NOT EXISTS backlink_summaries (
        id                       TEXT PRIMARY KEY,
        project_id               TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        release_sync_id          TEXT NOT NULL REFERENCES cc_release_syncs(id) ON DELETE CASCADE,
        release                  TEXT NOT NULL,
        target_domain            TEXT NOT NULL,
        total_linking_domains    INTEGER NOT NULL,
        total_hosts              INTEGER NOT NULL,
        top_10_hosts_share       TEXT NOT NULL,
        queried_at               TEXT NOT NULL,
        created_at               TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_backlink_summaries_project_release ON backlink_summaries(project_id, release)`,
      `CREATE INDEX IF NOT EXISTS idx_backlink_summaries_project ON backlink_summaries(project_id)`,
    ],
  },
  {
    version: 42,
    name: 'auto-extract-backlinks',
    statements: [
      `ALTER TABLE projects ADD COLUMN auto_extract_backlinks INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 43,
    name: 'backfill-bing-in-index',
    statements: [
      // Backfill bing_url_inspections.in_index using the new crawl-signal
      // decision tree. Uses a created_at cutoff so rows written by the new
      // code (which applies a live GetCrawlIssues demotion that can't be
      // replayed offline) are preserved.
      `UPDATE bing_url_inspections
       SET in_index = CASE
         WHEN document_size IS NOT NULL AND document_size > 0 THEN 1
         WHEN last_crawled_date IS NOT NULL AND http_code IS NOT NULL AND http_code >= 400 THEN 0
         WHEN last_crawled_date IS NOT NULL THEN 1
         WHEN discovery_date IS NOT NULL THEN 0
         ELSE NULL
       END
       WHERE created_at < '2026-04-22T00:00:00Z'`,
    ],
  },
  {
    version: 44,
    name: 'ga-traffic-landing-normalized',
    statements: [
      `ALTER TABLE ga_traffic_snapshots ADD COLUMN landing_page_normalized TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_ga_traffic_page_normalized
         ON ga_traffic_snapshots(project_id, date, landing_page_normalized)`,
    ],
  },
  {
    version: 45,
    name: 'ga-traffic-direct-sessions',
    statements: [
      `ALTER TABLE ga_traffic_snapshots ADD COLUMN direct_sessions INTEGER`,
    ],
  },
  {
    version: 46,
    name: 'ga-ai-landing-page',
    statements: [
      `ALTER TABLE ga_ai_referrals ADD COLUMN landing_page TEXT NOT NULL DEFAULT '(not set)'`,
      `ALTER TABLE ga_ai_referrals ADD COLUMN landing_page_normalized TEXT`,
      `DROP INDEX IF EXISTS idx_ga_ai_ref_unique_v2`,
      `CREATE INDEX IF NOT EXISTS idx_ga_ai_ref_landing_page
         ON ga_ai_referrals(project_id, date, landing_page_normalized)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_ai_ref_unique_v3
         ON ga_ai_referrals(project_id, date, source, medium, source_dimension, landing_page)`,
    ],
  },
  {
    version: 47,
    name: 'ga-traffic-window-summaries',
    statements: [
      `CREATE TABLE IF NOT EXISTS ga_traffic_window_summaries (
        id                       TEXT PRIMARY KEY,
        project_id               TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        window_key               TEXT NOT NULL,
        period_start             TEXT NOT NULL,
        period_end               TEXT NOT NULL,
        total_sessions           INTEGER NOT NULL DEFAULT 0,
        total_organic_sessions   INTEGER NOT NULL DEFAULT 0,
        total_direct_sessions    INTEGER NOT NULL DEFAULT 0,
        total_users              INTEGER NOT NULL DEFAULT 0,
        synced_at                TEXT NOT NULL,
        sync_run_id              TEXT REFERENCES runs(id) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_window_summary_unique
         ON ga_traffic_window_summaries(project_id, window_key)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_window_summary_run
         ON ga_traffic_window_summaries(sync_run_id)`,
    ],
  },
  {
    version: 48,
    name: 'rename-keywords-to-queries',
    // The actual legacy rename runs before bootstrap SQL so existing DBs never
    // see new-name indexes before their old columns have been renamed. This
    // version records the schema cutover and lands the final index names.
    statements: [
      `DROP INDEX IF EXISTS idx_keywords_project`,
      `DROP INDEX IF EXISTS idx_keywords_project_keyword`,
      `DROP INDEX IF EXISTS idx_snapshots_keyword`,
      `DROP INDEX IF EXISTS idx_insights_keyword_provider`,
      `CREATE INDEX IF NOT EXISTS idx_queries_project ON queries(project_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_queries_project_query ON queries(project_id, query)`,
      `CREATE INDEX IF NOT EXISTS idx_snapshots_query ON query_snapshots(query_id)`,
      `CREATE INDEX IF NOT EXISTS idx_insights_query_provider ON insights(query, provider)`,
    ],
    run: (tx) => {
      normalizeLegacyQuerySchema(tx)
    },
  },
  {
    version: 49,
    name: 'server-side-traffic-tables',
    statements: [
      `CREATE TABLE IF NOT EXISTS traffic_sources (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_type     TEXT NOT NULL,
        display_name    TEXT NOT NULL,
        status          TEXT NOT NULL,
        last_synced_at  TEXT,
        last_cursor     TEXT,
        last_error      TEXT,
        archived_at     TEXT,
        config_json     TEXT NOT NULL DEFAULT '{}',
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_traffic_sources_project ON traffic_sources(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_traffic_sources_project_status ON traffic_sources(project_id, status)`,
      `CREATE TABLE IF NOT EXISTS crawler_events_hourly (
        project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_id            TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        ts_hour              TEXT NOT NULL,
        bot_id               TEXT NOT NULL,
        operator             TEXT NOT NULL,
        verification_status  TEXT NOT NULL,
        path_normalized      TEXT NOT NULL,
        status               INTEGER NOT NULL,
        hits                 INTEGER NOT NULL DEFAULT 0,
        sampled_user_agent   TEXT,
        created_at           TEXT NOT NULL,
        updated_at           TEXT NOT NULL,
        PRIMARY KEY (project_id, source_id, ts_hour, bot_id, verification_status, path_normalized, status)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_crawler_hourly_project_ts ON crawler_events_hourly(project_id, ts_hour)`,
      `CREATE INDEX IF NOT EXISTS idx_crawler_hourly_path ON crawler_events_hourly(project_id, path_normalized)`,
      `CREATE TABLE IF NOT EXISTS ai_referral_events_hourly (
        project_id                 TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_id                  TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        ts_hour                    TEXT NOT NULL,
        product                    TEXT NOT NULL,
        operator                   TEXT NOT NULL,
        source_domain              TEXT NOT NULL,
        evidence_type              TEXT NOT NULL,
        landing_path_normalized    TEXT NOT NULL,
        status                     INTEGER NOT NULL,
        sessions_or_hits           INTEGER NOT NULL DEFAULT 0,
        users_estimated            INTEGER,
        created_at                 TEXT NOT NULL,
        updated_at                 TEXT NOT NULL,
        PRIMARY KEY (project_id, source_id, ts_hour, product, source_domain, evidence_type, landing_path_normalized, status)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ai_referral_hourly_project_ts ON ai_referral_events_hourly(project_id, ts_hour)`,
      `CREATE INDEX IF NOT EXISTS idx_ai_referral_hourly_landing ON ai_referral_events_hourly(project_id, landing_path_normalized)`,
      `CREATE TABLE IF NOT EXISTS raw_event_samples (
        id                        TEXT PRIMARY KEY,
        project_id                TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_id                 TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        ts                        TEXT NOT NULL,
        event_type                TEXT NOT NULL,
        ip_hash                   TEXT,
        user_agent                TEXT,
        path_normalized           TEXT NOT NULL,
        status                    INTEGER,
        referer_host              TEXT,
        classifier_details_json   TEXT NOT NULL DEFAULT '{}',
        created_at                TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_raw_event_samples_project_ts ON raw_event_samples(project_id, ts)`,
      `CREATE INDEX IF NOT EXISTS idx_raw_event_samples_source_ts ON raw_event_samples(source_id, ts)`,
      `CREATE INDEX IF NOT EXISTS idx_raw_event_samples_event_type ON raw_event_samples(event_type)`,
    ],
  },
  {
    version: 50,
    name: 'ga-ai-referral-channel-group',
    statements: [],
    run: (tx) => {
      if (!tableExists(tx, 'ga_ai_referrals')) return
      if (!columnExists(tx, 'ga_ai_referrals', 'channel_group')) {
        tx.run(sql.raw(`ALTER TABLE ga_ai_referrals ADD COLUMN channel_group TEXT NOT NULL DEFAULT '(not set)'`))
      }
      tx.run(sql.raw(`DROP INDEX IF EXISTS idx_ga_ai_ref_unique_v3`))
      tx.run(sql.raw(`CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_ai_ref_unique_v4
         ON ga_ai_referrals(project_id, date, source, medium, source_dimension, channel_group, landing_page)`))
    },
  },
  {
    version: 51,
    name: 'runs-source-id',
    statements: [
      `ALTER TABLE runs ADD COLUMN source_id TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_runs_source ON runs(source_id)`,
    ],
  },
  {
    version: 52,
    name: 'traffic-sources-last-event-ids',
    statements: [
      // JSON-encoded array of normalized event IDs from the previous sync,
      // used for cross-sync boundary-window dedupe so a longer default
      // sync window (or any overlapping re-sync) cannot double-count.
      `ALTER TABLE traffic_sources ADD COLUMN last_event_ids TEXT`,
    ],
  },
  {
    version: 53,
    name: 'schedules-kind-and-source',
    // The legacy schedules table carries an inline `UNIQUE(project_id)`
    // constraint (see MIGRATION_SQL). SQLite doesn't support dropping inline
    // table constraints, so we use the canonical table-rebuild pattern:
    // create a new table with the desired schema, copy the data, drop the
    // old, rename. All 4 statements run inside the migration runner's
    // single transaction so a partial failure rolls everything back.
    statements: [
      // (project_id, kind) uniqueness is enforced by the explicit
      // `CREATE UNIQUE INDEX idx_schedules_project_kind` below — that's the
      // canonical drizzle-side index name (see schema.ts), so don't duplicate
      // it as an inline UNIQUE() in CREATE TABLE.
      `CREATE TABLE IF NOT EXISTS schedules_v53 (
         id          TEXT PRIMARY KEY,
         project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
         kind        TEXT NOT NULL DEFAULT 'answer-visibility',
         cron_expr   TEXT NOT NULL,
         preset      TEXT,
         timezone    TEXT NOT NULL DEFAULT 'UTC',
         enabled     INTEGER NOT NULL DEFAULT 1,
         providers   TEXT NOT NULL DEFAULT '[]',
         source_id   TEXT,
         last_run_at TEXT,
         next_run_at TEXT,
         created_at  TEXT NOT NULL,
         updated_at  TEXT NOT NULL
       )`,
      `INSERT INTO schedules_v53 (
         id, project_id, kind, cron_expr, preset, timezone, enabled,
         providers, source_id, last_run_at, next_run_at, created_at, updated_at
       )
       SELECT id, project_id, 'answer-visibility', cron_expr, preset, timezone, enabled,
              providers, NULL, last_run_at, next_run_at, created_at, updated_at
       FROM schedules`,
      `DROP TABLE schedules`,
      `ALTER TABLE schedules_v53 RENAME TO schedules`,
      // The legacy single-column unique index doesn't survive the table
      // rename, but explicitly DROP IF EXISTS to keep the migration
      // idempotent across edge-case re-runs.
      `DROP INDEX IF EXISTS idx_schedules_project`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_schedules_project_kind ON schedules(project_id, kind)`,
    ],
  },
  {
    version: 54,
    name: 'drop-resurrected-schedules-project-index',
    // v53 dropped `idx_schedules_project`, but `MIGRATION_SQL` (which runs on
    // every boot, before versioned migrations) was still creating it. On any
    // boot AFTER the one that applied v53, Phase 1 re-created the legacy
    // single-column UNIQUE index, which then collided with the new
    // (project_id, kind) semantics and broke traffic-sync schedule creation
    // (`UNIQUE constraint failed: schedules.project_id`). MIGRATION_SQL no
    // longer creates that index; this migration removes it from any DB that
    // already booted past v53 with the resurrected index.
    statements: [
      `DROP INDEX IF EXISTS idx_schedules_project`,
    ],
  },
  {
    version: 55,
    name: 'discovery-foundation',
    // Adds the three-ring discovery foundation: per-project ICP, query/competitor
    // provenance (so we can trace adopted basket entries back to a discovery
    // session), and the two tables that hold a discovery session's research
    // output. No UNIQUE(session_id, query) on discovery_probes — v2 will probe
    // the same query across multiple providers in the same session.
    //
    // `competitor_map` defaults to '[]' (JSON array) — see DTO
    // `discoveryCompetitorMapEntrySchema` for the entry shape `{domain, hits}`.
    // Backfill of `provenance='cli'` runs once: existing pre-v55 rows are
    // attributed to manual CLI entry so a future NULL distinctly means
    // "post-v55 row missing provenance" (a bug to catch in review).
    statements: [
      `ALTER TABLE projects ADD COLUMN icp_description TEXT`,
      `ALTER TABLE queries ADD COLUMN provenance TEXT`,
      `ALTER TABLE competitors ADD COLUMN provenance TEXT`,
      `UPDATE queries SET provenance = 'cli' WHERE provenance IS NULL`,
      `UPDATE competitors SET provenance = 'cli' WHERE provenance IS NULL`,
      `CREATE TABLE IF NOT EXISTS discovery_sessions (
         id                  TEXT PRIMARY KEY,
         project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
         status              TEXT NOT NULL DEFAULT 'queued',
         icp_description     TEXT,
         seed_provider       TEXT,
         seed_count_raw      INTEGER,
         seed_count          INTEGER,
         dedup_threshold     REAL,
         probe_count         INTEGER,
         cited_count         INTEGER,
         aspirational_count  INTEGER,
         wasted_count        INTEGER,
         competitor_map      TEXT NOT NULL DEFAULT '[]',
         error               TEXT,
         started_at          TEXT,
         finished_at         TEXT,
         created_at          TEXT NOT NULL
       )`,
      // "Latest session per project" is the access pattern; SQLite walks the
      // composite index backwards for ORDER BY created_at DESC.
      `CREATE INDEX IF NOT EXISTS idx_discovery_sessions_project_created ON discovery_sessions(project_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS discovery_probes (
         id              TEXT PRIMARY KEY,
         session_id      TEXT NOT NULL REFERENCES discovery_sessions(id) ON DELETE CASCADE,
         project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
         query           TEXT NOT NULL,
         bucket          TEXT,
         citation_state  TEXT NOT NULL,
         cited_domains   TEXT NOT NULL DEFAULT '[]',
         raw_response    TEXT,
         created_at      TEXT NOT NULL
       )`,
      `CREATE INDEX IF NOT EXISTS idx_discovery_probes_session ON discovery_probes(session_id)`,
      `CREATE INDEX IF NOT EXISTS idx_discovery_probes_project ON discovery_probes(project_id)`,
    ],
  },
  {
    version: 56,
    name: 'discovery-sessions-run-id',
    // Links a discovery_sessions row back to the runs row that drove it. Without
    // this column the run-coordinator can't tell two concurrent discovery
    // sessions apart for the same project — it would fall back to "latest
    // non-queued session" and surface the wrong bucket counts to Aero.
    statements: [
      `ALTER TABLE discovery_sessions ADD COLUMN run_id TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_discovery_sessions_run ON discovery_sessions(run_id)`,
    ],
  },
  {
    version: 57,
    name: 'runs-scoped-queries',
    // Persists an optional subset of tracked queries to sweep on a per-run
    // basis. NULL = full sweep (the default and only behavior pre-v57); a JSON
    // array of query strings = scope. The job runner reads this to filter the
    // query fetch via `inArray`.
    statements: [
      `ALTER TABLE runs ADD COLUMN queries TEXT`,
    ],
  },
  {
    version: 58,
    name: 'snapshots-preserve-on-query-delete',
    // The legacy `query_snapshots.query_id` FK was `ON DELETE CASCADE`, so a
    // routine basket edit (PUT /queries replace, individual delete, `canonry
    // apply` dropping a query) silently destroyed every historical citation
    // snapshot for the removed queries — the regression history, transitions,
    // and competitor-overlap evidence that are canonry's whole value.
    //
    // Fix: rebuild `query_snapshots` with `query_id` nullable + `ON DELETE
    // SET NULL`, and add a denormalized `query_text` column populated from
    // `queries.query` via the join. SQLite can't change FK or NOT NULL in
    // place — same canonical table-rebuild pattern v53 used. All statements
    // run inside the migration runner's single transaction.
    //
    // `run_id` keeps `ON DELETE CASCADE` — deleting a run legitimately
    // removes its snapshots. Indexes are recreated on the renamed table.
    statements: [
      `CREATE TABLE IF NOT EXISTS query_snapshots_v58 (
         id                       TEXT PRIMARY KEY,
         run_id                   TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
         query_id                 TEXT REFERENCES queries(id) ON DELETE SET NULL,
         query_text               TEXT,
         provider                 TEXT NOT NULL DEFAULT 'gemini',
         model                    TEXT,
         citation_state           TEXT NOT NULL,
         answer_mentioned         INTEGER,
         answer_text              TEXT,
         cited_domains            TEXT NOT NULL DEFAULT '[]',
         competitor_overlap       TEXT NOT NULL DEFAULT '[]',
         recommended_competitors  TEXT NOT NULL DEFAULT '[]',
         location                 TEXT,
         screenshot_path          TEXT,
         raw_response             TEXT,
         created_at               TEXT NOT NULL
       )`,
      // Backfill `query_text` from joined queries.query so existing snapshots
      // stay readable even if their query is later deleted.
      //
      // IMPORTANT: we use `q.id` (the JOINED queries.id), not `qs.query_id`.
      // Production DBs may already contain snapshots whose `qs.query_id`
      // dangles — a queries row was hard-deleted at some point without
      // cascading (PRAGMA foreign_keys was OFF, or pre-FK schema). Copying
      // `qs.query_id` directly would re-introduce those dangling refs into
      // the new table, which now validates them at INSERT (the new FK still
      // requires query_id values to match queries.id when non-null). Reading
      // through the LEFT JOIN forces every value to be either a valid `q.id`
      // or NULL — pre-existing orphans land with NULL `query_id` / NULL
      // `query_text`, preserving the snapshot row instead of failing the
      // migration. A May 2026 production DB had 459 such pre-existing
      // orphans; without this guard, migrate() throws SQLITE_CONSTRAINT_FOREIGNKEY.
      `INSERT INTO query_snapshots_v58 (
         id, run_id, query_id, query_text, provider, model, citation_state,
         answer_mentioned, answer_text, cited_domains, competitor_overlap,
         recommended_competitors, location, screenshot_path, raw_response,
         created_at
       )
       SELECT qs.id, qs.run_id, q.id, q.query, qs.provider, qs.model,
              qs.citation_state, qs.answer_mentioned, qs.answer_text,
              qs.cited_domains, qs.competitor_overlap, qs.recommended_competitors,
              qs.location, qs.screenshot_path, qs.raw_response, qs.created_at
       FROM query_snapshots qs
       LEFT JOIN queries q ON q.id = qs.query_id`,
      `DROP TABLE query_snapshots`,
      `ALTER TABLE query_snapshots_v58 RENAME TO query_snapshots`,
      // Recreate the indexes that didn't survive the rename.
      `CREATE INDEX IF NOT EXISTS idx_snapshots_run ON query_snapshots(run_id)`,
      `CREATE INDEX IF NOT EXISTS idx_snapshots_query ON query_snapshots(query_id)`,
      `CREATE INDEX IF NOT EXISTS idx_snapshots_citation_state ON query_snapshots(citation_state)`,
      `CREATE INDEX IF NOT EXISTS idx_snapshots_provider_model ON query_snapshots(provider, model)`,
      `CREATE INDEX IF NOT EXISTS idx_snapshots_location ON query_snapshots(location)`,
      `CREATE INDEX IF NOT EXISTS idx_snapshots_created_at ON query_snapshots(created_at)`,
    ],
  },
  {
    version: 59,
    name: 'projects-aliases',
    statements: [
      `ALTER TABLE projects ADD COLUMN aliases TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    version: 60,
    name: 'audit-log-preserve-on-project-delete',
    // The legacy `audit_log.project_id` FK was `ON DELETE CASCADE`, so any
    // `DELETE /projects/:name` call cascade-wiped every audit row for that
    // project — including the `project.deleted` row the route handler had
    // just written in the same path. The deletion erased the only record
    // that the deletion happened, defeating the entire purpose of the
    // audit log.
    //
    // Fix: rebuild `audit_log` with `project_id` as `ON DELETE SET NULL`.
    // Existing rows survive verbatim; future deletions detach audit rows
    // from the project (project_id=NULL) instead of erasing them. SQLite
    // can't change FK behavior in place — same canonical table-rebuild
    // pattern v58 used for `query_snapshots`.
    statements: [
      `CREATE TABLE IF NOT EXISTS audit_log_v60 (
         id           TEXT PRIMARY KEY,
         project_id   TEXT REFERENCES projects(id) ON DELETE SET NULL,
         actor        TEXT NOT NULL,
         action       TEXT NOT NULL,
         entity_type  TEXT NOT NULL,
         entity_id    TEXT,
         diff         TEXT,
         created_at   TEXT NOT NULL
       )`,
      // LEFT JOIN guard mirrors v58: if a pre-existing row carries a
      // dangling project_id (from a pre-FK era or a write with
      // PRAGMA foreign_keys=OFF), the join nulls it out rather than
      // failing the migration on the new FK validation.
      `INSERT INTO audit_log_v60 (
         id, project_id, actor, action, entity_type, entity_id, diff, created_at
       )
       SELECT a.id, p.id, a.actor, a.action, a.entity_type, a.entity_id, a.diff, a.created_at
       FROM audit_log a
       LEFT JOIN projects p ON p.id = a.project_id`,
      `DROP TABLE audit_log`,
      `ALTER TABLE audit_log_v60 RENAME TO audit_log`,
      `CREATE INDEX IF NOT EXISTS idx_audit_log_project ON audit_log(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at)`,
    ],
  },
  {
    version: 61,
    name: 'content-target-dismissals',
    // Persistent per-recommendation dismissal so users can mark a content
    // opportunity "addressed" after they ship the page. The orchestrator
    // recomputes opportunities on every report load from live GSC / GA
    // inventory; without persistent dismissal, a recommendation lingers
    // until the next sync surfaces the new page (days–weeks of lag).
    //
    // Keyed by `(project_id, target_ref)` where `target_ref` is the stable
    // hash that `computeTargetRef()` already produces — same value the
    // ContentTargetRowDto exposes, so the client passes back the ref it
    // sees.
    statements: [
      `CREATE TABLE IF NOT EXISTS content_target_dismissals (
         id             TEXT PRIMARY KEY,
         project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
         target_ref     TEXT NOT NULL,
         addressed_url  TEXT,
         note           TEXT,
         dismissed_at   TEXT NOT NULL
       )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_content_target_dismissals_project_ref ON content_target_dismissals(project_id, target_ref)`,
      `CREATE INDEX IF NOT EXISTS idx_content_target_dismissals_project ON content_target_dismissals(project_id)`,
    ],
  },
  {
    version: 62,
    name: 'recommendation-explanations',
    // LLM-generated rationale for content recommendations. Cached per
    // (project, target_ref, prompt_version) so repeat clicks are free.
    // Bumping the prompt version invalidates the cache forward without
    // touching the table.
    statements: [
      `CREATE TABLE IF NOT EXISTS recommendation_explanations (
         id              TEXT PRIMARY KEY,
         project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
         target_ref      TEXT NOT NULL,
         prompt_version  TEXT NOT NULL,
         provider        TEXT NOT NULL,
         model           TEXT NOT NULL,
         response_text   TEXT NOT NULL,
         cost_millicents INTEGER NOT NULL DEFAULT 0,
         generated_at    TEXT NOT NULL
       )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_recommendation_explanations_unique ON recommendation_explanations(project_id, target_ref, prompt_version)`,
      `CREATE INDEX IF NOT EXISTS idx_recommendation_explanations_project ON recommendation_explanations(project_id)`,
    ],
  },
  {
    version: 63,
    name: 'audit-log-attribution-columns',
    // Adds `user_agent` and `actor_session` to `audit_log` so post-mortems
    // can attribute destructive events (like the 2026-05-15
    // queries.replaced incident — see PR #593) to a specific caller.
    // Without these columns, every mutation rides as `actor='api'` with no
    // narrower identity, so it's impossible to tell whether a destructive
    // event came from CLI, dashboard, MCP, an agent, or an external script.
    //
    // Both columns nullable — the audit log accepts writes from sources
    // that don't have an HTTP request context (scheduler, run-coordinator,
    // direct DB writes from CLI commands).
    statements: [
      `ALTER TABLE audit_log ADD COLUMN user_agent TEXT`,
      `ALTER TABLE audit_log ADD COLUMN actor_session TEXT`,
    ],
  },
  {
    version: 64,
    name: 'ai-user-fetch-events-hourly',
    // Splits per-user fetches (ChatGPT-User, Perplexity-User) out of
    // crawler_events_hourly so the dashboard / API can distinguish bulk
    // machine crawl from human-in-the-loop fetch. Bot IDs are pinned to the
    // two `purpose: 'user-agent'` rules that existed before this change —
    // future user-fetch UAs land in the new table directly via the
    // refactored classifier and never need a backfill.
    //
    // Statements are idempotent: CREATE/INDEX are IF NOT EXISTS; the
    // INSERT … SELECT uses ON CONFLICT DO NOTHING (composite PK rows
    // already moved skip silently); the DELETE keys on `bot_id`, so a
    // second run is a no-op after the first DELETE drains the source.
    statements: [
      `CREATE TABLE IF NOT EXISTS ai_user_fetch_events_hourly (
         project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
         source_id            TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
         ts_hour              TEXT NOT NULL,
         bot_id               TEXT NOT NULL,
         operator             TEXT NOT NULL,
         verification_status  TEXT NOT NULL,
         path_normalized      TEXT NOT NULL,
         status               INTEGER NOT NULL,
         hits                 INTEGER NOT NULL DEFAULT 0,
         sampled_user_agent   TEXT,
         created_at           TEXT NOT NULL,
         updated_at           TEXT NOT NULL,
         PRIMARY KEY (project_id, source_id, ts_hour, bot_id, verification_status, path_normalized, status)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_ai_user_fetch_hourly_project_ts ON ai_user_fetch_events_hourly(project_id, ts_hour)`,
      `CREATE INDEX IF NOT EXISTS idx_ai_user_fetch_hourly_path ON ai_user_fetch_events_hourly(project_id, path_normalized)`,
      `INSERT INTO ai_user_fetch_events_hourly
         (project_id, source_id, ts_hour, bot_id, operator, verification_status, path_normalized, status, hits, sampled_user_agent, created_at, updated_at)
       SELECT project_id, source_id, ts_hour, bot_id, operator, verification_status, path_normalized, status, hits, sampled_user_agent, created_at, updated_at
         FROM crawler_events_hourly
        WHERE bot_id IN ('openai-chatgpt-user', 'perplexity-user')
       ON CONFLICT DO NOTHING`,
      `DELETE FROM crawler_events_hourly WHERE bot_id IN ('openai-chatgpt-user', 'perplexity-user')`,
    ],
  },
  {
    version: 65,
    name: 'split-mistral-ai-rule',
    // The pre-existing `mistral-ai` rule matched both `MistralAI-User/*`
    // (per-user fetch) and `MistralBot/*` (bulk crawl) under one id, so
    // every historical row landed in crawler_events_hourly with
    // bot_id='mistral-ai'. The rule is now split into `mistral-ai-user`
    // (purpose: 'user-agent') and `mistral-bot` (purpose: 'crawl'); this
    // migration best-effort routes the legacy rows using the bucket's
    // representative sampled_user_agent.
    //
    // Mixed-UA buckets (where a single (project, source, hour, path,
    // status) accumulated both UAs under the old shared id) are routed
    // by whichever UA happened to be sampled — the bucket-key granularity
    // doesn't preserve per-event UAs, so any heuristic has the same
    // limitation. Going forward the split rules write to disjoint tables.
    //
    // Idempotent: the INSERT…SELECT uses ON CONFLICT DO NOTHING; the
    // UPDATE and DELETE both filter on bot_id='mistral-ai', so a second
    // run finds no rows after the first apply.
    statements: [
      `INSERT INTO ai_user_fetch_events_hourly
         (project_id, source_id, ts_hour, bot_id, operator, verification_status, path_normalized, status, hits, sampled_user_agent, created_at, updated_at)
       SELECT project_id, source_id, ts_hour, 'mistral-ai-user', operator, verification_status, path_normalized, status, hits, sampled_user_agent, created_at, updated_at
         FROM crawler_events_hourly
        WHERE bot_id = 'mistral-ai' AND sampled_user_agent LIKE '%MistralAI-User%'
       ON CONFLICT DO NOTHING`,
      `DELETE FROM crawler_events_hourly WHERE bot_id = 'mistral-ai' AND sampled_user_agent LIKE '%MistralAI-User%'`,
      `UPDATE crawler_events_hourly SET bot_id = 'mistral-bot' WHERE bot_id = 'mistral-ai'`,
    ],
  },
  {
    version: 66,
    name: 'oauth-connections-track-owning-project',
    // Cross-project OAuth takeover defense. Before this column, the OAuth
    // callback for Google and the connect route for Bing keyed everything on
    // `domain` alone — an attacker who created a project pointed at a victim's
    // canonical domain could complete OAuth from their own Google/Bing account
    // and silently overwrite the legitimate refresh token under that domain
    // key. The new `created_by_project_id` column records the project that
    // first established each connection; the callback and DELETE routes refuse
    // cross-project writes when it doesn't match.
    //
    // Backfill: for each existing connection row, set the owner to the project
    // whose `canonical_domain` matches AND whose `created_at` is oldest (the
    // most likely original owner in a 1:N domain-shared install). Rows with no
    // matching project stay NULL — treated as "unowned" so a future legitimate
    // connect from any project can claim them.
    //
    // Uses the `run` hook so the schema-edit + backfill only fire when the
    // target tables exist. The legacy-keyword test scenario seeds a DB at v46
    // without google_connections / bing_connections (they're created in v6 but
    // the test bypasses the bootstrap) — without the guard, this version's
    // ALTER fails with "no such table".
    //
    // Idempotent: column-existence guard means re-running this version is a
    // no-op; the backfill UPDATE only writes rows where the column is NULL.
    statements: [],
    run: (db) => {
      if (tableExists(db, 'google_connections') && !columnExists(db, 'google_connections', 'created_by_project_id')) {
        db.run(sql.raw(
          `ALTER TABLE google_connections ADD COLUMN created_by_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL`,
        ))
        db.run(sql.raw(`CREATE INDEX IF NOT EXISTS idx_google_conn_project ON google_connections(created_by_project_id)`))
        db.run(sql.raw(
          `UPDATE google_connections
              SET created_by_project_id = (
                SELECT p.id FROM projects p
                 WHERE LOWER(p.canonical_domain) = LOWER(google_connections.domain)
                 ORDER BY p.created_at ASC
                 LIMIT 1
              )
            WHERE created_by_project_id IS NULL`,
        ))
      }
      if (tableExists(db, 'bing_connections') && !columnExists(db, 'bing_connections', 'created_by_project_id')) {
        db.run(sql.raw(
          `ALTER TABLE bing_connections ADD COLUMN created_by_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL`,
        ))
        db.run(sql.raw(`CREATE INDEX IF NOT EXISTS idx_bing_conn_project ON bing_connections(created_by_project_id)`))
        db.run(sql.raw(
          `UPDATE bing_connections
              SET created_by_project_id = (
                SELECT p.id FROM projects p
                 WHERE LOWER(p.canonical_domain) = LOWER(bing_connections.domain)
                 ORDER BY p.created_at ASC
                 LIMIT 1
              )
            WHERE created_by_project_id IS NULL`,
        ))
      }
    },
  },
  {
    version: 67,
    name: 'gbp-locations',
    statements: [
      // Google Business Profile integration (Phase 1) — gbp_locations table
      // holds per-project discovered locations and their selection state.
      `CREATE TABLE IF NOT EXISTS gbp_locations (
        id                              TEXT PRIMARY KEY,
        project_id                      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        account_name                    TEXT NOT NULL,
        location_name                   TEXT NOT NULL,
        display_name                    TEXT NOT NULL,
        primary_category_display_name   TEXT,
        storefront_address              TEXT,
        website_uri                     TEXT,
        selected                        INTEGER NOT NULL DEFAULT 1,
        synced_at                       TEXT,
        created_at                      TEXT NOT NULL,
        updated_at                      TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_gbp_locations_project ON gbp_locations(project_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_gbp_locations_project_location ON gbp_locations(project_id, location_name)`,
    ],
  },
  {
    version: 68,
    name: 'gbp-performance',
    statements: [
      // GBP Phase 2 — daily performance metrics + monthly keyword impressions.
      `CREATE TABLE IF NOT EXISTS gbp_daily_metrics (
        id             TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        location_name  TEXT NOT NULL,
        date           TEXT NOT NULL,
        metric         TEXT NOT NULL,
        value          INTEGER NOT NULL,
        sync_run_id    TEXT REFERENCES runs(id) ON DELETE SET NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_gbp_daily_metrics_loc ON gbp_daily_metrics(project_id, location_name, date)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_gbp_daily_metrics ON gbp_daily_metrics(project_id, location_name, date, metric)`,
      `CREATE TABLE IF NOT EXISTS gbp_keyword_impressions (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        location_name   TEXT NOT NULL,
        period_start    TEXT NOT NULL,
        period_end      TEXT NOT NULL,
        keyword         TEXT NOT NULL,
        value_count     INTEGER,
        value_threshold INTEGER,
        sync_run_id     TEXT REFERENCES runs(id) ON DELETE SET NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_gbp_keyword_impr_loc ON gbp_keyword_impressions(project_id, location_name, period_end)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_gbp_keyword_impr ON gbp_keyword_impressions(project_id, location_name, period_end, keyword)`,
    ],
  },
  {
    version: 69,
    name: 'gbp-place-actions-and-lodging',
    statements: [
      `CREATE TABLE IF NOT EXISTS gbp_place_actions (
        id                      TEXT PRIMARY KEY,
        project_id              TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        location_name           TEXT NOT NULL,
        place_action_link_name  TEXT NOT NULL,
        place_action_type       TEXT NOT NULL,
        uri                     TEXT,
        is_preferred            INTEGER NOT NULL DEFAULT 0,
        provider_type           TEXT,
        sync_run_id             TEXT REFERENCES runs(id) ON DELETE SET NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_gbp_place_actions_loc ON gbp_place_actions(project_id, location_name)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_gbp_place_actions ON gbp_place_actions(project_id, place_action_link_name)`,
      `CREATE TABLE IF NOT EXISTS gbp_lodging_snapshots (
        id                     TEXT PRIMARY KEY,
        project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        location_name          TEXT NOT NULL,
        content_hash           TEXT NOT NULL,
        attributes             TEXT NOT NULL DEFAULT '{}',
        populated_group_count  INTEGER NOT NULL DEFAULT 0,
        synced_at              TEXT NOT NULL,
        sync_run_id            TEXT REFERENCES runs(id) ON DELETE SET NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_gbp_lodging_loc ON gbp_lodging_snapshots(project_id, location_name, synced_at)`,
    ],
  },
  {
    version: 70,
    name: 'gbp-keyword-monthly',
    statements: [
      `CREATE TABLE IF NOT EXISTS gbp_keyword_monthly (
        id               TEXT PRIMARY KEY,
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        location_name    TEXT NOT NULL,
        month            TEXT NOT NULL,
        keyword          TEXT NOT NULL,
        value_count      INTEGER,
        value_threshold  INTEGER,
        sync_run_id      TEXT REFERENCES runs(id) ON DELETE SET NULL,
        synced_at        TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_gbp_keyword_monthly_loc ON gbp_keyword_monthly(project_id, location_name, month)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_gbp_keyword_monthly ON gbp_keyword_monthly(project_id, location_name, month, keyword)`,
    ],
  },
  {
    // Capture the Google Maps Place ID + Maps link on each location so we can
    // link it to the Places API for supplemental rendered-listing data (#648).
    // ALTER ADD COLUMN is idempotent here — the runner swallows the duplicate-
    // column error on re-apply.
    version: 71,
    name: 'gbp-locations-place-id',
    statements: [
      `ALTER TABLE gbp_locations ADD COLUMN place_id TEXT`,
      `ALTER TABLE gbp_locations ADD COLUMN maps_uri TEXT`,
    ],
  },
  {
    // Places (New) Place Details snapshots for lodging locations (#648) —
    // snapshot-on-change, same shape as gbp_lodging_snapshots.
    version: 72,
    name: 'gbp-place-details',
    statements: [
      `CREATE TABLE IF NOT EXISTS gbp_place_details (
        id            TEXT PRIMARY KEY,
        project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        location_name TEXT NOT NULL,
        place_id      TEXT NOT NULL,
        content_hash  TEXT NOT NULL,
        tier          TEXT NOT NULL,
        attributes    TEXT NOT NULL DEFAULT '{}',
        synced_at     TEXT NOT NULL,
        sync_run_id   TEXT REFERENCES runs(id) ON DELETE SET NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_gbp_place_details_loc ON gbp_place_details(project_id, location_name, synced_at)`,
    ],
  },
  {
    // Durable per-domain classification of cited surfaces, upserted on each
    // discovery completion. Powers the content-targets winnabilityClass winnability
    // gate without re-running a discovery probe. Keyed (project_id, domain).
    version: 73,
    name: 'domain-classifications',
    statements: [
      `CREATE TABLE IF NOT EXISTS domain_classifications (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        domain          TEXT NOT NULL,
        competitor_type TEXT NOT NULL,
        hits            INTEGER NOT NULL DEFAULT 0,
        session_id      TEXT,
        updated_at      TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_domain_classifications_project_domain ON domain_classifications(project_id, domain)`,
      `CREATE INDEX IF NOT EXISTS idx_domain_classifications_project ON domain_classifications(project_id)`,
    ],
  },
  {
    // Structured LLM content briefs, cached per (project, target_ref,
    // prompt_version). Separate from recommendation_explanations so the
    // structured brief payload and its version-keyed cache never collide with
    // the prompt-version-blind explanation lookup.
    version: 74,
    name: 'recommendation-briefs',
    statements: [
      `CREATE TABLE IF NOT EXISTS recommendation_briefs (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        target_ref      TEXT NOT NULL,
        prompt_version  TEXT NOT NULL,
        provider        TEXT NOT NULL,
        model           TEXT NOT NULL,
        brief           TEXT NOT NULL,
        cost_millicents INTEGER NOT NULL DEFAULT 0,
        generated_at    TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_recommendation_briefs_unique ON recommendation_briefs(project_id, target_ref, prompt_version)`,
      `CREATE INDEX IF NOT EXISTS idx_recommendation_briefs_project ON recommendation_briefs(project_id)`,
    ],
  },
  {
    // Technical AEO — site-wide audit persistence. `site_audit_snapshots` is the
    // per-run summary (drives the score + trend); `site_audit_pages` is the
    // per-page breakdown (drives the drill-down table). Both cascade off runs so
    // a run delete cleans up its audit data.
    version: 75,
    name: 'site-audit-tables',
    statements: [
      `CREATE TABLE IF NOT EXISTS site_audit_snapshots (
        id                   TEXT PRIMARY KEY,
        project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id               TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        sitemap_url          TEXT NOT NULL,
        audited_at           TEXT NOT NULL,
        aggregate_score      INTEGER NOT NULL DEFAULT 0,
        pages_discovered     INTEGER NOT NULL DEFAULT 0,
        pages_audited        INTEGER NOT NULL DEFAULT 0,
        pages_skipped        INTEGER NOT NULL DEFAULT 0,
        pages_errored        INTEGER NOT NULL DEFAULT 0,
        factor_averages      TEXT NOT NULL DEFAULT '[]',
        cross_cutting_issues TEXT NOT NULL DEFAULT '[]',
        prioritized_fixes    TEXT NOT NULL DEFAULT '[]',
        created_at           TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_site_audit_snap_project_created ON site_audit_snapshots(project_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_site_audit_snap_run ON site_audit_snapshots(run_id)`,
      `CREATE TABLE IF NOT EXISTS site_audit_pages (
        id            TEXT PRIMARY KEY,
        project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id        TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        url           TEXT NOT NULL,
        overall_score INTEGER NOT NULL DEFAULT 0,
        status        TEXT NOT NULL,
        error         TEXT,
        factors       TEXT NOT NULL DEFAULT '[]',
        created_at    TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_site_audit_pages_run ON site_audit_pages(run_id)`,
      `CREATE INDEX IF NOT EXISTS idx_site_audit_pages_project_score ON site_audit_pages(project_id, overall_score)`,
    ],
  },
  {
    // Non-fatal operator warning on a discovery session (e.g. the seed-dedup
    // degenerate-collapse guard). The session still completes; the warning
    // flags that its coverage may be misleading.
    version: 76,
    name: 'discovery-session-warning',
    statements: [
      `ALTER TABLE discovery_sessions ADD COLUMN warning TEXT`,
    ],
  },
  {
    // OpenAI Advertiser API (ChatGPT ads) — connection metadata, entity
    // snapshots (campaigns / ad groups / ads), and daily paid-performance
    // rollups. One connection per project (ad accounts are not domain-bound).
    // Money columns are integer micros; ads-sync normalizes the insights
    // API's decimal-dollar spend at ingest. Credentials live in config.yaml.
    version: 77,
    name: 'openai-ads-tables',
    statements: [
      `CREATE TABLE IF NOT EXISTS ads_connections (
        id             TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        ad_account_id  TEXT NOT NULL,
        display_name   TEXT,
        currency_code  TEXT,
        timezone       TEXT,
        status         TEXT,
        last_synced_at TEXT,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ads_conn_project ON ads_connections(project_id)`,
      `CREATE TABLE IF NOT EXISTS ads_campaigns (
        id                          TEXT PRIMARY KEY,
        project_id                  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name                        TEXT NOT NULL,
        status                      TEXT NOT NULL,
        bidding_type                TEXT,
        daily_spend_limit_micros    INTEGER,
        lifetime_spend_limit_micros INTEGER,
        targeting                   TEXT,
        upstream_created_at         INTEGER,
        upstream_updated_at         INTEGER,
        sync_run_id                 TEXT REFERENCES runs(id) ON DELETE SET NULL,
        synced_at                   TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ads_campaigns_project ON ads_campaigns(project_id)`,
      `CREATE TABLE IF NOT EXISTS ads_ad_groups (
        id                  TEXT PRIMARY KEY,
        project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        campaign_id         TEXT NOT NULL REFERENCES ads_campaigns(id) ON DELETE CASCADE,
        name                TEXT NOT NULL,
        status              TEXT NOT NULL,
        billing_event_type  TEXT,
        max_bid_micros      INTEGER,
        context_hints       TEXT NOT NULL DEFAULT '[]',
        upstream_created_at INTEGER,
        upstream_updated_at INTEGER,
        sync_run_id         TEXT REFERENCES runs(id) ON DELETE SET NULL,
        synced_at           TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ads_ad_groups_project ON ads_ad_groups(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_ads_ad_groups_campaign ON ads_ad_groups(campaign_id)`,
      `CREATE TABLE IF NOT EXISTS ads_ads (
        id                  TEXT PRIMARY KEY,
        project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        ad_group_id         TEXT NOT NULL REFERENCES ads_ad_groups(id) ON DELETE CASCADE,
        name                TEXT NOT NULL,
        status              TEXT NOT NULL,
        creative            TEXT,
        review_status       TEXT,
        upstream_created_at INTEGER,
        upstream_updated_at INTEGER,
        sync_run_id         TEXT REFERENCES runs(id) ON DELETE SET NULL,
        synced_at           TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ads_ads_project ON ads_ads(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_ads_ads_group ON ads_ads(ad_group_id)`,
      `CREATE TABLE IF NOT EXISTS ads_insights_daily (
        id           TEXT PRIMARY KEY,
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        level        TEXT NOT NULL,
        entity_id    TEXT NOT NULL,
        date         TEXT NOT NULL,
        impressions  INTEGER NOT NULL DEFAULT 0,
        clicks       INTEGER NOT NULL DEFAULT 0,
        spend_micros INTEGER NOT NULL DEFAULT 0,
        sync_run_id  TEXT REFERENCES runs(id) ON DELETE SET NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_ads_insights_daily ON ads_insights_daily(project_id, level, entity_id, date)`,
      `CREATE INDEX IF NOT EXISTS idx_ads_insights_project_date ON ads_insights_daily(project_id, date)`,
    ],
  },
  {
    // Bing Webmaster inbound links land in the SAME backlink store as Common
    // Crawl, tagged by a `source` discriminator (commoncrawl | bing-webmaster).
    // Bing rows have no `cc_release_syncs` row, so `release_sync_id` becomes
    // nullable and the per-window UNIQUE gains `source`. SQLite can't drop a
    // NOT NULL or rewrite a UNIQUE in place — canonical table rebuild (the
    // v58/v60 pattern). Guarded on the `source` column's absence so a replay
    // over the already-migrated schema is a no-op (the hardcoded
    // `source='commoncrawl'` backfill must never clobber real bing rows).
    version: 78,
    name: 'backlinks-source-discriminator',
    statements: [],
    run: (tx) => {
      addBacklinkSourceDiscriminator(tx)
    },
  },
  {
    // Answer-text mention signal on discovery probes (independent of citation).
    // Nullable: pre-existing rows were written before the column / never had the
    // mention computed, so they read back as null (unknown) downstream.
    version: 79,
    name: 'discovery-probes-answer-mentioned',
    statements: [
      `ALTER TABLE discovery_probes ADD COLUMN answer_mentioned INTEGER`,
    ],
  },
  {
    // Mention-rate columns on the persisted health snapshot, mirroring the
    // existing cited columns (overall_cited_rate / cited_pairs) for the
    // independent answer-text mention signal. Nullable: rows written before
    // this version have no mention math, so they read back as NULL ("not
    // measured") and readers coalesce NULL→0.
    //
    // Guarded `run` rather than bare `statements` (the v66 pattern): the
    // table-existence check makes this a no-op when `health_snapshots` is
    // absent — only possible on a legacy fixture whose recorded
    // `_migrations` version skips v23's `CREATE TABLE` (the bootstrap is
    // bypassed). The column-existence check keeps a replay idempotent.
    version: 80,
    name: 'health-snapshots-mention-rate',
    statements: [],
    run: (db) => {
      if (!tableExists(db, 'health_snapshots')) return
      if (!columnExists(db, 'health_snapshots', 'overall_mention_rate')) {
        db.run(sql.raw(`ALTER TABLE health_snapshots ADD COLUMN overall_mention_rate TEXT`))
      }
      if (!columnExists(db, 'health_snapshots', 'mentioned_pairs')) {
        db.run(sql.raw(`ALTER TABLE health_snapshots ADD COLUMN mentioned_pairs INTEGER`))
      }
    },
  },
  {
    version: 81,
    name: 'gbp-locations-owner-content',
    statements: [],
    run: (db) => {
      if (!tableExists(db, 'gbp_locations')) return
      const cols = [
        'additional_categories',
        'description',
        'service_area',
        'regular_hours',
        'primary_phone',
        'open_status',
        'opening_date',
      ]
      for (const col of cols) {
        if (!columnExists(db, 'gbp_locations', col)) {
          db.run(sql.raw(`ALTER TABLE gbp_locations ADD COLUMN ${col} TEXT`))
        }
      }
    },
  },
  {
    version: 82,
    name: 'gbp-attributes-snapshots',
    statements: [
      `CREATE TABLE IF NOT EXISTS gbp_attributes_snapshots (
        id               TEXT PRIMARY KEY,
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        location_name    TEXT NOT NULL,
        content_hash     TEXT NOT NULL,
        attributes       TEXT NOT NULL DEFAULT '[]',
        attribute_count  INTEGER NOT NULL DEFAULT 0,
        synced_at        TEXT NOT NULL,
        sync_run_id      TEXT REFERENCES runs(id) ON DELETE SET NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_gbp_attributes_loc ON gbp_attributes_snapshots(project_id, location_name, synced_at)`,
    ],
  },
  {
    version: 83,
    name: 'ads-insights-conversions',
    statements: [
      `ALTER TABLE ads_insights_daily ADD COLUMN conversions INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE ads_connections ADD COLUMN conversion_tracking_configured INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 84,
    name: 'llm-usage-events',
    statements: [
      `CREATE TABLE IF NOT EXISTS llm_usage_events (
        id                  TEXT PRIMARY KEY,
        project_id          TEXT REFERENCES projects(id) ON DELETE CASCADE,
        run_id              TEXT REFERENCES runs(id) ON DELETE SET NULL,
        agent_session_id    TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        feature             TEXT NOT NULL,
        provider            TEXT NOT NULL,
        model               TEXT NOT NULL,
        response_id         TEXT,
        input_tokens        INTEGER NOT NULL DEFAULT 0,
        output_tokens       INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens   INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens  INTEGER NOT NULL DEFAULT 0,
        total_tokens        INTEGER NOT NULL DEFAULT 0,
        cost_millicents     INTEGER NOT NULL DEFAULT 0,
        prompt_family       TEXT,
        prompt_version      TEXT,
        metadata            TEXT,
        created_at          TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_llm_usage_project_created ON llm_usage_events(project_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_llm_usage_feature_created ON llm_usage_events(feature, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_llm_usage_session_created ON llm_usage_events(agent_session_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_llm_usage_run_created ON llm_usage_events(run_id, created_at)`,
    ],
  },
  {
    version: 85,
    name: 'agent-tool-events',
    statements: [
      `CREATE TABLE IF NOT EXISTS agent_tool_events (
        id                    TEXT PRIMARY KEY,
        project_id            TEXT REFERENCES projects(id) ON DELETE CASCADE,
        agent_session_id      TEXT REFERENCES agent_sessions(id) ON DELETE SET NULL,
        tool_call_id          TEXT NOT NULL,
        tool_name             TEXT NOT NULL,
        assistant_response_id TEXT,
        provider              TEXT,
        model                 TEXT,
        status                TEXT NOT NULL,
        duration_ms           INTEGER NOT NULL DEFAULT 0,
        args_bytes            INTEGER NOT NULL DEFAULT 0,
        result_text_chars     INTEGER NOT NULL DEFAULT 0,
        result_bytes          INTEGER NOT NULL DEFAULT 0,
        metadata              TEXT,
        created_at            TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_agent_tool_events_project_created ON agent_tool_events(project_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_agent_tool_events_session_created ON agent_tool_events(agent_session_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_agent_tool_events_tool_created ON agent_tool_events(tool_name, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_agent_tool_events_status_created ON agent_tool_events(status, created_at)`,
    ],
  },
  {
    version: 86,
    name: 'gsc-daily-totals',
    statements: [
      `CREATE TABLE IF NOT EXISTS gsc_daily_totals (
        id           TEXT PRIMARY KEY,
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        date         TEXT NOT NULL,
        clicks       INTEGER NOT NULL,
        impressions  INTEGER NOT NULL,
        position     TEXT NOT NULL,
        created_at   TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_gsc_daily_totals_project_date ON gsc_daily_totals(project_id, date)`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_daily_totals_project ON gsc_daily_totals(project_id)`,
    ],
  },
  {
    version: 87,
    name: 'api-key-project-scope',
    statements: [
      // Opt-in single-project scoping for API keys. NULL = full-instance access
      // (the historical default), so this is a no-op for every existing key.
      // ALTER ADD COLUMN is idempotent (the runner swallows duplicate-column on retry).
      `ALTER TABLE api_keys ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE CASCADE`,
      `CREATE INDEX IF NOT EXISTS idx_api_keys_project ON api_keys(project_id)`,
    ],
  },
  {
    version: 88,
    name: 'discovery-session-seed-source-counts',
    statements: [
      // Diagnostics: split of raw seed candidates by source (answer text vs.
      // grounding fan-out), recorded at seed time. Nullable — legacy sessions
      // stay null. ALTER ADD COLUMN is idempotent (the runner swallows the
      // duplicate-column error on retry).
      `ALTER TABLE discovery_sessions ADD COLUMN seed_from_answer_count INTEGER`,
      `ALTER TABLE discovery_sessions ADD COLUMN seed_from_grounding_count INTEGER`,
    ],
  },
  {
    version: 89,
    name: 'discovery-session-brand-filter-count',
    statements: [
      // Diagnostics: raw candidates dropped by the branded self-query filter
      // before seed_count_raw was recorded. Nullable — legacy sessions stay
      // null. Idempotent (the runner swallows the duplicate-column error).
      `ALTER TABLE discovery_sessions ADD COLUMN seed_brand_filtered_count INTEGER`,
    ],
  },
  {
    version: 90,
    name: 'discovery-session-buyer-description',
    statements: [
      // Buyer definition the session was seeded with. Part of the in-flight
      // consolidation identity (a request with a different buyer must never
      // reuse another buyer's session) and auditability for seed provenance.
      `ALTER TABLE discovery_sessions ADD COLUMN buyer_description TEXT`,
    ],
  },
  {
    version: 91,
    name: 'discovery-session-locations',
    statements: [
      // Resolved service areas the session was seeded/probed with. Part of the
      // in-flight consolidation identity (a different location subset never
      // reuses another geo's session) and seed/probe provenance. Nullable —
      // legacy sessions stay null.
      `ALTER TABLE discovery_sessions ADD COLUMN locations TEXT`,
    ],
  },
  {
    version: 92,
    name: 'discovery-session-dedup-diagnostics',
    statements: [
      // Seed provenance + dedup calibration diagnostics. Additive + nullable —
      // legacy sessions stay null; old writers omit them (downgrade-safe).
      `ALTER TABLE discovery_sessions ADD COLUMN seed_raw_candidates TEXT`,
      `ALTER TABLE discovery_sessions ADD COLUMN dedup_cluster_min_sims TEXT`,
      `ALTER TABLE discovery_sessions ADD COLUMN dedup_band_pair_fraction REAL`,
      `ALTER TABLE discovery_sessions ADD COLUMN dedup_pairs_total INTEGER`,
    ],
  },
  {
    version: 93,
    name: 'discovery-session-seed-providers',
    statements: [
      // Seed provider set (consolidation identity) + per-provider candidate
      // counts. Additive + nullable — legacy rows stay null (downgrade-safe).
      `ALTER TABLE discovery_sessions ADD COLUMN seed_providers TEXT`,
      `ALTER TABLE discovery_sessions ADD COLUMN seed_provider_counts TEXT`,
    ],
  },
  {
    version: 94,
    name: 'discovery-session-canonical-count',
    statements: [
      // True post-dedup, pre-truncation canonical count (seed_count is
      // post-truncation). Additive + nullable (downgrade-safe).
      `ALTER TABLE discovery_sessions ADD COLUMN canonical_count INTEGER`,
    ],
  },
  {
    version: 95,
    name: 'ga-ai-referral-traffic-class',
    statements: [],
    run: (tx) => {
      if (!tableExists(tx, 'ga_ai_referrals')) return
      // Split AI referral traffic into paid vs organic/non-paid at ingest.
      // Rows that already exist take the 'organic' default here; v96 backfills
      // them by re-deriving the class from the columns already on each row.
      if (!columnExists(tx, 'ga_ai_referrals', 'traffic_class')) {
        tx.run(sql.raw(`ALTER TABLE ga_ai_referrals ADD COLUMN traffic_class TEXT NOT NULL DEFAULT 'organic'`))
      }
      tx.run(sql.raw(`CREATE INDEX IF NOT EXISTS idx_ga_ai_ref_traffic_class ON ga_ai_referrals(project_id, date, traffic_class)`))
    },
  },
  {
    // v95 added `ga_ai_referrals.traffic_class` with `DEFAULT 'organic'` and did
    // not classify the rows that already existed. Every historical AI referral
    // was therefore stamped 'organic', including paid ChatGPT-ads traffic
    // carrying `medium='cpc'` / `channel_group='Paid Other'`. That silently
    // reports purchased sessions as organic wins.
    //
    // The class is a pure function of columns already stored on each row, so
    // re-derive it here instead of making an operator delete and re-fetch
    // identical data from GA4.
    //
    // Every row is re-classified, not only the "unclassified" ones: v95's
    // default is indistinguishable from a genuinely-organic classification, so
    // there is no way to tell the two apart. `classifyAiReferralTrafficClass`
    // is pure and deterministic, so re-running it over already-correct rows
    // writes nothing, which is what makes this version safe to replay.
    version: 96,
    name: 'ga-ai-referral-traffic-class-backfill',
    statements: [],
    run: (tx) => {
      backfillGaAiReferralTrafficClass(tx)
    },
  },
  {
    // Splits the server-side AI-referral MEASURE by traffic class rather than
    // adding a class column. Paid-ness lives in the request's UTM tags, which
    // `landing_path_normalized` strips, so one hourly bucket can legitimately
    // hold both paid and organic arrivals: a class column outside the 8-column
    // primary key would silently stamp a mixed bucket with one label, and
    // SQLite cannot extend a composite key with ADD COLUMN anyway.
    //
    // Deliberately NO backfill. The discriminator was never persisted — the
    // request's query string is dropped before the hourly bucket and before
    // `raw_event_samples` — so no honest class exists for historical rows.
    // Leaving both counters at 0 surfaces their whole `sessions_or_hits` as the
    // unknown residual. An older binary writing rows after a downgrade lands in
    // that residual too, which is the truth about those rows.
    version: 97,
    name: 'server-side-ai-referral-traffic-class',
    statements: [
      `ALTER TABLE ai_referral_events_hourly ADD COLUMN paid_sessions_or_hits INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE ai_referral_events_hourly ADD COLUMN organic_sessions_or_hits INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // One-time self-heal for installs whose snapshot->query FKs were orphaned
    // by the pre-fix delete-all + reinsert replace paths. Data-only UPDATEs
    // (no schema change) via run() — TS matching because SQLite lower() is
    // ASCII-only; see the doc comment on relinkOrphanedSnapshotQueryIds and
    // the downgrade-safety RUN_HOOK_ALLOWLIST justification.
    version: 98,
    name: 'relink-orphaned-snapshot-query-ids',
    statements: [],
    run: (tx) => {
      relinkOrphanedSnapshotQueryIds(tx)
    },
  },
  {
    version: 99,
    name: 'ads-operator-lifecycle',
    statements: [
      `ALTER TABLE ads_campaigns ADD COLUMN description TEXT`,
      `ALTER TABLE ads_campaigns ADD COLUMN start_time INTEGER`,
      `ALTER TABLE ads_campaigns ADD COLUMN end_time INTEGER`,
      `ALTER TABLE ads_ad_groups ADD COLUMN description TEXT`,
      `CREATE TABLE IF NOT EXISTS ads_operations (
        id                    TEXT PRIMARY KEY,
        project_id            TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        operation_key         TEXT NOT NULL,
        request_hash          TEXT NOT NULL,
        kind                  TEXT NOT NULL,
        state                 TEXT NOT NULL,
        entity_type           TEXT,
        entity_id             TEXT,
        upstream_updated_at   INTEGER,
        error_code            TEXT,
        error_message         TEXT,
        created_at            TEXT NOT NULL,
        updated_at            TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ads_operations_project_key ON ads_operations(project_id, operation_key)`,
      `CREATE INDEX IF NOT EXISTS idx_ads_operations_project_created ON ads_operations(project_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_ads_operations_project_state ON ads_operations(project_id, state)`,
    ],
  },
  {
    version: 100,
    name: 'ads-planning-read-model',
    statements: [
      `ALTER TABLE ads_connections ADD COLUMN review_status TEXT`,
      `ALTER TABLE ads_connections ADD COLUMN integrity_review_status TEXT`,
      `ALTER TABLE ads_connections ADD COLUMN integrity_decision TEXT`,
      `ALTER TABLE ads_campaigns ADD COLUMN conversion_event_setting_ids TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    version: 101,
    name: 'ads-operation-reconciliation',
    statements: [
      `ALTER TABLE ads_operations ADD COLUMN ad_account_id TEXT`,
      `ALTER TABLE ads_operations ADD COLUMN reconcile_strategy TEXT`,
      `ALTER TABLE ads_operations ADD COLUMN reconcile_parent_id TEXT`,
      `ALTER TABLE ads_operations ADD COLUMN reconcile_fingerprint TEXT`,
      `ALTER TABLE ads_operations ADD COLUMN reconcile_fields TEXT`,
      `ALTER TABLE ads_operations ADD COLUMN reconcile_attempts INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE ads_operations ADD COLUMN last_reconciled_at TEXT`,
      `ALTER TABLE ads_operations ADD COLUMN lease_owner TEXT`,
      `ALTER TABLE ads_operations ADD COLUMN lease_expires_at TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_ads_operations_reconcile_lease ON ads_operations(state, lease_expires_at, updated_at)`,
    ],
  },
  {
    version: 102,
    name: 'ads-approval-bound-activation',
    statements: [
      `CREATE TABLE IF NOT EXISTS ads_activation_grants (
        id                       TEXT PRIMARY KEY,
        project_id               TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        ad_account_id            TEXT NOT NULL,
        manifest_hash            TEXT NOT NULL,
        manifest                 TEXT NOT NULL,
        executor_api_key_id      TEXT NOT NULL REFERENCES api_keys(id),
        approver_api_key_id      TEXT NOT NULL REFERENCES api_keys(id),
        state                    TEXT NOT NULL CHECK (state IN ('approved', 'executing', 'consumed', 'revoked', 'expired', 'unknown')),
        expires_at               TEXT NOT NULL,
        operation_id             TEXT REFERENCES ads_operations(id),
        approved_at              TEXT NOT NULL,
        execution_started_at     TEXT,
        consumed_at              TEXT,
        revoked_at               TEXT,
        expired_at               TEXT,
        created_at               TEXT NOT NULL,
        updated_at               TEXT NOT NULL,
        CHECK (executor_api_key_id <> approver_api_key_id),
        CHECK (length(manifest_hash) = 64 AND manifest_hash NOT GLOB '*[^0-9a-f]*'),
        CHECK (json_valid(manifest)),
        CHECK (
          (state = 'approved' AND operation_id IS NULL AND execution_started_at IS NULL AND consumed_at IS NULL AND revoked_at IS NULL AND expired_at IS NULL)
          OR (state = 'executing' AND operation_id IS NOT NULL AND execution_started_at IS NOT NULL AND consumed_at IS NULL AND revoked_at IS NULL AND expired_at IS NULL)
          OR (state = 'consumed' AND operation_id IS NOT NULL AND execution_started_at IS NOT NULL AND consumed_at IS NOT NULL AND revoked_at IS NULL AND expired_at IS NULL)
          OR (state = 'revoked' AND operation_id IS NULL AND execution_started_at IS NULL AND consumed_at IS NULL AND revoked_at IS NOT NULL AND expired_at IS NULL)
          OR (state = 'expired' AND operation_id IS NULL AND execution_started_at IS NULL AND consumed_at IS NULL AND revoked_at IS NULL AND expired_at IS NOT NULL)
          OR (state = 'unknown' AND operation_id IS NOT NULL AND execution_started_at IS NOT NULL AND consumed_at IS NULL AND revoked_at IS NULL AND expired_at IS NULL)
        )
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ads_activation_grants_project ON ads_activation_grants(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_ads_activation_grants_project_state_expiry ON ads_activation_grants(project_id, state, expires_at)`,
      `CREATE INDEX IF NOT EXISTS idx_ads_activation_grants_project_manifest ON ads_activation_grants(project_id, manifest_hash)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ads_activation_grants_operation ON ads_activation_grants(operation_id)`,
      `CREATE TABLE IF NOT EXISTS ads_operation_steps (
        id                       TEXT PRIMARY KEY,
        operation_id             TEXT NOT NULL REFERENCES ads_operations(id) ON DELETE CASCADE,
        ordinal                  INTEGER NOT NULL CHECK (ordinal >= 0),
        entity_type              TEXT NOT NULL CHECK (entity_type IN ('campaign', 'ad_group', 'ad')),
        entity_id                TEXT NOT NULL,
        expected_updated_at      INTEGER NOT NULL CHECK (expected_updated_at >= 0),
        state                    TEXT NOT NULL CHECK (state IN ('pending', 'executing', 'active', 'failed', 'rollback_executing', 'rolled_back', 'rollback_failed', 'unknown')),
        provider_updated_at      INTEGER,
        error_code               TEXT,
        error_message            TEXT,
        remediation              TEXT,
        started_at               TEXT,
        finished_at              TEXT,
        created_at               TEXT NOT NULL,
        updated_at               TEXT NOT NULL,
        CHECK (provider_updated_at IS NULL OR provider_updated_at >= 0),
        CHECK (
          (state = 'pending' AND provider_updated_at IS NULL AND error_code IS NULL AND error_message IS NULL AND remediation IS NULL AND started_at IS NULL AND finished_at IS NULL)
          OR (state = 'executing' AND provider_updated_at IS NULL AND error_code IS NULL AND error_message IS NULL AND remediation IS NULL AND started_at IS NOT NULL AND finished_at IS NULL)
          OR (state = 'active' AND provider_updated_at IS NOT NULL AND error_code IS NULL AND error_message IS NULL AND remediation IS NULL AND started_at IS NOT NULL AND finished_at IS NOT NULL)
          OR (state = 'failed' AND error_code IS NOT NULL AND error_message IS NOT NULL AND remediation IS NOT NULL AND started_at IS NOT NULL AND finished_at IS NOT NULL)
          OR (state = 'rollback_executing' AND provider_updated_at IS NOT NULL AND error_code IS NULL AND error_message IS NULL AND remediation IS NOT NULL AND started_at IS NOT NULL AND finished_at IS NULL)
          OR (state = 'rolled_back' AND provider_updated_at IS NOT NULL AND error_code IS NULL AND error_message IS NULL AND remediation IS NOT NULL AND started_at IS NOT NULL AND finished_at IS NOT NULL)
          OR (state = 'rollback_failed' AND provider_updated_at IS NOT NULL AND error_code IS NOT NULL AND error_message IS NOT NULL AND remediation IS NOT NULL AND started_at IS NOT NULL AND finished_at IS NOT NULL)
          OR (state = 'unknown' AND error_code IS NOT NULL AND error_message IS NOT NULL AND remediation IS NOT NULL AND started_at IS NOT NULL AND finished_at IS NOT NULL)
        )
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ads_operation_steps_operation_state ON ads_operation_steps(operation_id, state)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ads_operation_steps_operation_ordinal ON ads_operation_steps(operation_id, ordinal)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ads_operation_steps_operation_entity ON ads_operation_steps(operation_id, entity_type, entity_id)`,
    ],
  },
  {
    version: 103,
    name: 'ads-activation-revocation-control',
    // Keep the existing grant-state CHECK downgrade-safe. This nullable control
    // flag lets a human stop an executing receipt. Verified rollback consumes
    // the one-shot grant, while ambiguous rollback remains unknown.
    statements: [
      `ALTER TABLE ads_activation_grants ADD COLUMN revocation_requested_at TEXT`,
    ],
  },
  {
    version: 104,
    name: 'project-provider-models',
    // Additive JSON text default keeps older binaries fully functional after a
    // downgrade; they simply ignore the new column.
    statements: [
      `ALTER TABLE projects ADD COLUMN provider_models TEXT NOT NULL DEFAULT '{}'`,
    ],
  },
  {
    // `query_snapshots.model` records the model we REQUESTED, never what the
    // provider actually served. The two diverge routinely — every stored
    // OpenAI row asked for `gpt-5.4` and was served the dated snapshot
    // `gpt-5.4-2026-03-05` — so `model` alone cannot answer "which model
    // produced this answer".
    //
    // The served string was already being captured inside `raw_response`
    // (`$.apiResponse.model`), just never promoted to a queryable column.
    // The backfill below recovers it for the providers whose stored envelope
    // carries it (openai / claude / perplexity, OpenAI- and Anthropic-shaped
    // responses). Gemini rows stay NULL: it reports `modelVersion`, which the
    // pre-fix `responseToRecord` dropped before storage, so no honest served
    // value exists for those rows and inventing one from the configured model
    // would launder a guess as an observation.
    version: 105,
    name: 'query-snapshot-served-model',
    // Additive + nullable: an older binary after a downgrade neither reads nor
    // writes the column, and its INSERTs that omit it still succeed.
    statements: [
      `ALTER TABLE query_snapshots ADD COLUMN served_model TEXT`,
    ],
    // The backfill lives in run(), not statements[], so the downgrade-safety
    // additive check keeps inspecting only the schema change above.
    run: (tx) => {
      backfillQuerySnapshotServedModel(tx)
    },
  },
  {
    // `users` is not additive across landing pages — one visitor who lands on
    // three pages is one user but contributes to three `ga_traffic_snapshots`
    // rows. Summing that dimensioned table overcounts the day. This table
    // stores the same day fetched with NO landing-page dimension, so GA does
    // the dedup and the stored number matches the GA UI. Same shape and
    // rationale as `gsc_daily_totals`.
    version: 106,
    name: 'ga-daily-totals',
    statements: [
      `CREATE TABLE IF NOT EXISTS ga_daily_totals (
        id           TEXT PRIMARY KEY,
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        date         TEXT NOT NULL,
        sessions     INTEGER NOT NULL DEFAULT 0,
        users        INTEGER NOT NULL DEFAULT 0,
        synced_at    TEXT NOT NULL,
        sync_run_id  TEXT REFERENCES runs(id) ON DELETE CASCADE,
        created_at   TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_daily_totals_project_date ON ga_daily_totals(project_id, date)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_daily_totals_project ON ga_daily_totals(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_daily_totals_run ON ga_daily_totals(sync_run_id)`,
    ],
  },
  {
    // Per-query daily totals fetched WITHOUT the `page` dimension. Summing
    // `gsc_search_data` by query multiplies impressions by how many of the
    // site's pages ranked on the same SERP — ~0% for single-page queries but
    // ~500% for brand+category terms, which reorders a top-queries table.
    // Dropping `page` makes Google do the dedup. Per-query counterpart to
    // `gsc_daily_totals`.
    version: 107,
    name: 'gsc-query-daily-totals',
    statements: [
      `CREATE TABLE IF NOT EXISTS gsc_query_daily_totals (
        id           TEXT PRIMARY KEY,
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        date         TEXT NOT NULL,
        query        TEXT NOT NULL,
        clicks       INTEGER NOT NULL DEFAULT 0,
        impressions  INTEGER NOT NULL DEFAULT 0,
        position     TEXT NOT NULL DEFAULT '0',
        synced_at    TEXT NOT NULL,
        sync_run_id  TEXT REFERENCES runs(id) ON DELETE CASCADE,
        created_at   TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_gsc_query_daily_totals_project_date_query ON gsc_query_daily_totals(project_id, date, query)`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_query_daily_totals_project_date ON gsc_query_daily_totals(project_id, date)`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_query_daily_totals_query ON gsc_query_daily_totals(query)`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_query_daily_totals_run ON gsc_query_daily_totals(sync_run_id)`,
    ],
  },
  {
    version: 108,
    name: 'research-query-runs',
    statements: [
      `CREATE TABLE IF NOT EXISTS research_runs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, status TEXT NOT NULL DEFAULT 'queued', provider TEXT NOT NULL, requested_model TEXT, resolved_model TEXT NOT NULL, location TEXT, total_queries INTEGER NOT NULL, completed_queries INTEGER NOT NULL DEFAULT 0, failed_queries INTEGER NOT NULL DEFAULT 0, idempotency_key TEXT, request_hash TEXT, error TEXT, started_at TEXT, finished_at TEXT, created_at TEXT NOT NULL)`,
      `CREATE INDEX IF NOT EXISTS idx_research_runs_project_created ON research_runs(project_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_research_runs_status ON research_runs(status)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_research_runs_project_idempotency ON research_runs(project_id, idempotency_key)`,
      `CREATE TABLE IF NOT EXISTS research_run_queries (id TEXT PRIMARY KEY, research_run_id TEXT NOT NULL REFERENCES research_runs(id) ON DELETE CASCADE, position INTEGER NOT NULL, query_text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', requested_model TEXT, resolved_model TEXT NOT NULL, served_model TEXT, answer_text TEXT, grounding_sources TEXT NOT NULL DEFAULT '[]', cited_domains TEXT NOT NULL DEFAULT '[]', search_queries TEXT NOT NULL DEFAULT '[]', answer_mentioned INTEGER, citation_state TEXT, raw_response TEXT, error TEXT, started_at TEXT, finished_at TEXT, created_at TEXT NOT NULL)`,
      `CREATE INDEX IF NOT EXISTS idx_research_run_queries_run ON research_run_queries(research_run_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_research_run_queries_run_position ON research_run_queries(research_run_id, position)`,
    ],
  },
  {
    version: 109,
    name: 'ga-measurement-foundation',
    statements: [
      `ALTER TABLE projects ADD COLUMN measurement_config TEXT NOT NULL DEFAULT '{"marketingHosts":[],"brandTerms":[],"leadEventNames":["generate_lead"]}'`,
      `CREATE TABLE IF NOT EXISTS ga_acquisition_daily (
        id                       TEXT PRIMARY KEY,
        project_id               TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        date                     TEXT NOT NULL,
        channel_group            TEXT NOT NULL,
        source                   TEXT NOT NULL,
        medium                   TEXT NOT NULL,
        host_name                TEXT NOT NULL,
        landing_page             TEXT NOT NULL,
        landing_page_normalized  TEXT,
        sessions                 INTEGER NOT NULL DEFAULT 0 CHECK (sessions >= 0),
        synced_at                TEXT NOT NULL,
        sync_run_id              TEXT REFERENCES runs(id) ON DELETE CASCADE,
        created_at               TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_acquisition_daily_grain
        ON ga_acquisition_daily(project_id, date, channel_group, source, medium, host_name, landing_page)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_acquisition_daily_project_date
        ON ga_acquisition_daily(project_id, date)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_acquisition_daily_project_channel
        ON ga_acquisition_daily(project_id, date, channel_group)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_acquisition_daily_project_page
        ON ga_acquisition_daily(project_id, date, landing_page_normalized)`,
      `CREATE TABLE IF NOT EXISTS ga_lead_events_daily (
        id                       TEXT PRIMARY KEY,
        project_id               TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        date                     TEXT NOT NULL,
        event_name               TEXT NOT NULL,
        channel_group            TEXT NOT NULL,
        source                   TEXT NOT NULL,
        medium                   TEXT NOT NULL,
        host_name                TEXT NOT NULL,
        landing_page             TEXT NOT NULL,
        landing_page_normalized  TEXT,
        attribution_scope        TEXT NOT NULL CHECK (attribution_scope IN ('landing-page', 'channel')),
        event_count              INTEGER NOT NULL DEFAULT 0 CHECK (event_count >= 0),
        synced_at                TEXT NOT NULL,
        sync_run_id              TEXT REFERENCES runs(id) ON DELETE CASCADE,
        created_at               TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_lead_events_daily_grain
        ON ga_lead_events_daily(project_id, date, event_name, channel_group, source, medium, host_name, landing_page, attribution_scope)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_lead_events_daily_project_date
        ON ga_lead_events_daily(project_id, date)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_lead_events_daily_project_channel
        ON ga_lead_events_daily(project_id, date, channel_group)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_lead_events_daily_project_event
        ON ga_lead_events_daily(project_id, date, event_name)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_lead_events_daily_project_page
        ON ga_lead_events_daily(project_id, date, landing_page_normalized)`,
      `CREATE TABLE IF NOT EXISTS ga_measurement_sync_state (
        project_id                TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        acquisition_status        TEXT NOT NULL DEFAULT 'never-synced'
                                  CHECK (acquisition_status IN ('never-synced', 'ready', 'error')),
        acquisition_error         TEXT,
        acquisition_synced_at     TEXT,
        lead_status               TEXT NOT NULL DEFAULT 'never-synced'
                                  CHECK (lead_status IN ('never-synced', 'ready', 'error')),
        lead_error                TEXT,
        lead_synced_at            TEXT,
        lead_attribution_scope    TEXT
                                  CHECK (lead_attribution_scope IS NULL OR lead_attribution_scope IN ('landing-page', 'channel')),
        updated_at                TEXT NOT NULL
      )`,
    ],
  },
  {
    // Keep research batches useful as a competitor-comparison workspace while
    // retaining their strict isolation from tracked visibility snapshots.
    version: 110,
    name: 'research-query-named-and-cited-competitors',
    statements: [
      `ALTER TABLE research_run_queries ADD COLUMN named_competitors TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE research_run_queries ADD COLUMN cited_competitor_domains TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // New live rows capture source URLs; historical snapshots intentionally
    // stay NULL so readers can distinguish absent capture from zero sources.
    version: 111,
    name: 'query-snapshot-cited-url-capture',
    statements: [
      `ALTER TABLE query_snapshots ADD COLUMN cited_urls TEXT`,
      `ALTER TABLE query_snapshots ADD COLUMN capture_status TEXT`,
      `ALTER TABLE query_snapshots ADD COLUMN source_count INTEGER`,
      `ALTER TABLE query_snapshots ADD COLUMN resolved_count INTEGER`,
      `ALTER TABLE query_snapshots ADD COLUMN capture_version INTEGER`,
    ],
  },
  {
    // Records whether retrieval ran and under which search policy, so a change
    // in search policy can never produce an unmarked snapshot. Historical rows
    // stay NULL rather than being backfilled to `native-auto-v1`: they were
    // produced under provider-native behaviour, but writing that in would
    // launder an assumption into an observation. Null means "predates the
    // field", which readers must not treat as `not-used`.
    version: 112,
    name: 'query-snapshot-retrieval-contract',
    statements: [
      `ALTER TABLE query_snapshots ADD COLUMN retrieval_status TEXT`,
      `ALTER TABLE query_snapshots ADD COLUMN retrieval_contract TEXT`,
    ],
  },
  {
    // Records the newest instant a sync clamped past instead of ingesting, so
    // the loss survives the watermark moving on. Purely additive: existing rows
    // read NULL, which means "no known skipped span", not "no loss ever".
    version: 113,
    name: 'traffic-source-skipped-span',
    statements: [
      `ALTER TABLE traffic_sources ADD COLUMN skipped_through_at TEXT`,
    ],
  },
  {
    // Scheduled health checks need somewhere to remember the previous outcome so
    // alerting fires on transitions rather than on every pass. Fresh installs and
    // upgrades both start empty, which reads as "no prior observation" and makes
    // the first degraded pass notify exactly once.
    //
    // The default doctor schedule is NOT seeded here. Migrations after v88 must
    // stay additive so a downgrade is safe, and inserting rows is a data
    // mutation. Scheduler.start() ensures the schedule instead, which also lets
    // an operator who disables it keep it disabled.
    version: 114,
    name: 'doctor-health-state',
    statements: [
      `CREATE TABLE IF NOT EXISTS doctor_health_state (
        project_id  TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        status      TEXT NOT NULL,
        code        TEXT NOT NULL,
        summary     TEXT NOT NULL,
        checked_at  TEXT NOT NULL,
        notified_at TEXT
      )`,
    ],
  },
  {
    // A trend is only a trend if the query set held still. Analytics used to
    // approximate that with `query.created_at < bucket_start`, which is a date
    // proxy for measurement-set membership and gets it wrong whenever a query is
    // re-added or renamed (both mint a fresh row that reads as brand new).
    //
    // Recording the basket makes membership a fact instead of an inference, and
    // turns a basket change into a visible event on the chart.
    //
    // Nothing is backfilled. A revision is minted lazily the next time each
    // project runs, and rows written before that stamp keep a NULL revision that
    // analytics reads as "unversioned" and falls back to the date rule for. A
    // synthesised revision-1 covering today's queries would claim historical runs
    // measured a set they did not measure, which is the precise error this table
    // exists to stop.
    version: 115,
    name: 'query-basket-versions',
    statements: [
      `CREATE TABLE IF NOT EXISTS query_basket_versions (
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        revision     INTEGER NOT NULL,
        members_json TEXT NOT NULL,
        checksum     TEXT NOT NULL,
        created_at   TEXT NOT NULL,
        PRIMARY KEY (project_id, revision)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_query_basket_checksum
         ON query_basket_versions(project_id, checksum)`,
      `ALTER TABLE runs ADD COLUMN query_basket_revision INTEGER`,
    ],
  },
  {
    // GA4 engagement metrics on the property-level daily series.
    //
    // `engagement_rate` and `new_users` are both real GA4 metrics, requested
    // directly. No returning-users column: GA4 exposes no such metric, and
    // `users - new_users` does not reconstruct one because a visitor can be
    // first-seen AND return inside the same range. That needs the
    // `newVsReturning` dimension, which changes the row shape of the sync.
    //
    // Both columns are NULLABLE with no default. Every row written before this
    // migration has no reading, and NOT NULL DEFAULT 0 would turn that absence
    // into a real "0% engaged" day.
    version: 116,
    name: 'ga-daily-totals-engagement',
    statements: [
      `ALTER TABLE ga_daily_totals ADD COLUMN engagement_rate REAL`,
      `ALTER TABLE ga_daily_totals ADD COLUMN new_users INTEGER`,
    ],
  },
  {
    // Measurement plans are optional per-project aggregates with immutable,
    // project-local revision history. Stable Target/group identities preserve
    // lifecycle semantics, while a plan-aware ordinary run pins one revision.
    version: 117,
    name: 'target-measurement-plan-foundation',
    statements: [
      `CREATE TABLE IF NOT EXISTS measurement_plan_versions (
        id             TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        revision       INTEGER NOT NULL,
        canonical_json TEXT NOT NULL,
        checksum       TEXT NOT NULL,
        created_at     TEXT NOT NULL,
        UNIQUE (project_id, revision),
        UNIQUE (project_id, id)
      )`,
      `CREATE TABLE IF NOT EXISTS measurement_segments (
        id         TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        stable_key TEXT NOT NULL,
        kind       TEXT NOT NULL CHECK (kind IN ('target', 'group')),
        retired_at TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (project_id, stable_key),
        UNIQUE (project_id, id)
      )`,
      `CREATE TABLE IF NOT EXISTS measurement_plans (
        project_id        TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        active_version_id TEXT NOT NULL,
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL,
        FOREIGN KEY (project_id, active_version_id)
          REFERENCES measurement_plan_versions(project_id, id) ON DELETE RESTRICT
      )`,
      `ALTER TABLE runs ADD COLUMN measurement_plan_version_id TEXT`,
      `ALTER TABLE runs ADD COLUMN measurement_manifest TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_runs_measurement_plan
        ON runs(project_id, measurement_plan_version_id, created_at)`,
    ],
  },
  {
    // Historical snapshots stay readable: the new execution/context columns
    // are nullable. Runs are rebuilt once to enforce a same-project composite
    // FK to the immutable plan version they pin.
    version: 118,
    name: 'target-measurement-execution-context',
    statements: [
      `ALTER TABLE query_snapshots ADD COLUMN measurement_execution_id TEXT`,
      `ALTER TABLE query_snapshots ADD COLUMN requested_context TEXT`,
      `ALTER TABLE query_snapshots ADD COLUMN supported_context TEXT`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_snapshots_measurement_slot
        ON query_snapshots(run_id, measurement_execution_id, provider)`,
    ],
    run: addRunsMeasurementPlanVersionForeignKey,
    disableForeignKeys: true,
  },
  {
    // A spot check measures a slice of a published plan. The slice it was asked
    // for is recorded next to the run so a reader never has to infer it from a
    // shorter manifest. Null on every existing row, which is correct: they all
    // measured whatever their plan or query set said in full.
    version: 119,
    name: 'measurement-run-scope',
    statements: [
      `ALTER TABLE runs ADD COLUMN measurement_scope TEXT`,
    ],
  },
  {
    // Engine and model identity is a property of a run, not of a plan: a plan
    // revision that expects two snapshots per question is satisfied by any two
    // engines. Recording it per run makes a swap a new comparable series
    // instead of either silent drift or a run nobody can make valid.
    version: 120,
    name: 'measurement-run-execution-identity',
    statements: [
      `ALTER TABLE runs ADD COLUMN measurement_execution_identity TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_runs_measurement_series
        ON runs(project_id, measurement_plan_version_id, measurement_execution_identity)`,
    ],
  },
  {
    // Named sign-in accounts. Both tables start empty on every existing
    // install, and empty is exactly the historical behavior: nobody is asked
    // to sign in until the first account is created. Nothing is backfilled -
    // there is no account to infer from an API key, and inventing one would
    // turn sign-in on for installs that never asked for it.
    version: 121,
    name: 'user-accounts-and-sessions',
    statements: [
      `CREATE TABLE IF NOT EXISTS users (
        id            TEXT PRIMARY KEY,
        name          TEXT NOT NULL,
        name_key      TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role          TEXT NOT NULL CHECK (role IN ('admin', 'viewer')),
        created_at    TEXT NOT NULL,
        last_login_at TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS user_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id)`,
      `CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at)`,
    ],
  },
  {
    // Advanced Measurement v2 storage on the existing immutable revisions.
    // Every column is additive and every existing row is v1, so nothing
    // published is rewritten.
    //
    // `compiled_checksum` is a NEW column beside `checksum`, not a redefinition
    // of it. `checksum` hashes the whole stored document, revision included, so
    // reusing it as the publish guard would make identical content at two
    // revisions hash differently — "identical to the active revision is a no-op"
    // and revert would both stop working. It is nullable because it was never
    // computed for a historic v1 row, and inventing one would claim a review
    // that never happened.
    version: 122,
    name: 'measurement-plan-v2-version-columns',
    statements: [
      // NOT NULL DEFAULT 1 is the backfill: SQLite writes the default into
      // every existing row as it adds the column, so each historic revision
      // ends up explicitly marked v1 without a separate UPDATE pass.
      `ALTER TABLE measurement_plan_versions ADD COLUMN schema_version INTEGER NOT NULL DEFAULT 1`,
      `ALTER TABLE measurement_plan_versions ADD COLUMN compiled_checksum TEXT`,
      `ALTER TABLE measurement_plan_versions ADD COLUMN published_by TEXT`,
      `ALTER TABLE measurement_plan_versions ADD COLUMN source_draft_id TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_measurement_plan_versions_project_revision_desc
        ON measurement_plan_versions(project_id, revision DESC)`,
      `CREATE INDEX IF NOT EXISTS idx_measurement_plan_versions_project_schema
        ON measurement_plan_versions(project_id, schema_version, revision DESC)`,
      // Lookup only, and NOT unique on purpose: a unique index here would
      // refuse to publish content identical to an older revision, leaving an
      // operator who changed a setting and changed it back with no way out.
      `CREATE INDEX IF NOT EXISTS idx_measurement_plan_versions_compiled_checksum
        ON measurement_plan_versions(project_id, compiled_checksum)`,
    ],
  },
  {
    // Server-side authoring: one draft per project, the query assets a draft
    // authors from, the discovery inputs a rerun must reproduce, and the
    // idempotency receipts every mutating action writes. All new tables, so no
    // existing row is touched and every install starts with them empty.
    version: 123,
    name: 'measurement-authoring-tables',
    statements: [
      `CREATE TABLE IF NOT EXISTS measurement_plan_drafts (
        id                     TEXT PRIMARY KEY,
        project_id             TEXT NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
        schema_version         INTEGER NOT NULL DEFAULT 2,
        base_active_version_id TEXT,
        base_active_revision   INTEGER,
        authoring_json         TEXT NOT NULL,
        etag_version           INTEGER NOT NULL DEFAULT 1,
        created_by             TEXT NOT NULL,
        updated_by             TEXT NOT NULL,
        created_at             TEXT NOT NULL,
        updated_at             TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS measurement_query_sets (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        description TEXT,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_measurement_query_sets_project_name
        ON measurement_query_sets(project_id, name)`,
      // ON DELETE CASCADE from the set drops the membership row; the FK to
      // queries only follows a query that was itself deleted. Deleting a set
      // never reaches a query.
      `CREATE TABLE IF NOT EXISTS measurement_query_set_items (
        id           TEXT PRIMARY KEY,
        query_set_id TEXT NOT NULL REFERENCES measurement_query_sets(id) ON DELETE CASCADE,
        query_id     TEXT NOT NULL REFERENCES queries(id) ON DELETE CASCADE,
        position     INTEGER NOT NULL,
        created_at   TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_measurement_query_set_items_set_query
        ON measurement_query_set_items(query_set_id, query_id)`,
      `CREATE INDEX IF NOT EXISTS idx_measurement_query_set_items_order
        ON measurement_query_set_items(query_set_id, position)`,
      `CREATE TABLE IF NOT EXISTS measurement_query_templates (
        id             TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name           TEXT NOT NULL,
        description    TEXT,
        pattern        TEXT NOT NULL,
        variables_json TEXT NOT NULL DEFAULT '[]',
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_measurement_query_templates_project_name
        ON measurement_query_templates(project_id, name)`,
      `CREATE TABLE IF NOT EXISTS measurement_discovery_configs (
        id               TEXT PRIMARY KEY,
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        sitemap_url      TEXT NOT NULL,
        rule_json        TEXT NOT NULL,
        exclusions_json  TEXT NOT NULL DEFAULT '[]',
        input_checksum   TEXT NOT NULL,
        compiler_version TEXT NOT NULL,
        reviewed_at      TEXT,
        created_at       TEXT NOT NULL,
        updated_at       TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_measurement_discovery_configs_input
        ON measurement_discovery_configs(project_id, input_checksum)`,
      `CREATE INDEX IF NOT EXISTS idx_measurement_discovery_configs_project
        ON measurement_discovery_configs(project_id)`,
      `CREATE TABLE IF NOT EXISTS measurement_operation_receipts (
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        operation        TEXT NOT NULL,
        idempotency_key  TEXT NOT NULL,
        request_checksum TEXT NOT NULL,
        response_json    TEXT NOT NULL,
        status_code      INTEGER NOT NULL,
        created_at       TEXT NOT NULL,
        expires_at       TEXT NOT NULL,
        PRIMARY KEY (project_id, operation, idempotency_key)
      )`,
      // Nothing on the write path deletes a receipt, so the sweep needs this.
      `CREATE INDEX IF NOT EXISTS idx_measurement_operation_receipts_expires
        ON measurement_operation_receipts(expires_at)`,
    ],
  },
  {
    version: 124,
    name: 'measurement-foundation-named-indexes',
    statements: [
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_measurement_plan_versions_project_revision
        ON measurement_plan_versions(project_id, revision)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_measurement_plan_versions_project_id
        ON measurement_plan_versions(project_id, id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_measurement_segments_project_key
        ON measurement_segments(project_id, stable_key)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_measurement_segments_project_id
        ON measurement_segments(project_id, id)`,
    ],
  },
  {
    version: 125,
    name: 'gsc-coverage-unknown-and-provenance',
    statements: [
      // Create-if-missing first. A database migrating up from a legacy schema
      // may not have this table yet, and `ALTER TABLE` on a missing table
      // raises an error the runner does NOT swallow — it only swallows
      // duplicate-column. Mirrors the original definition so this version is
      // self-sufficient and safely re-runnable.
      `CREATE TABLE IF NOT EXISTS gsc_coverage_snapshots (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        sync_run_id     TEXT REFERENCES runs(id) ON DELETE CASCADE,
        date            TEXT NOT NULL,
        indexed         INTEGER NOT NULL DEFAULT 0,
        not_indexed     INTEGER NOT NULL DEFAULT 0,
        reason_breakdown TEXT NOT NULL DEFAULT '{}',
        created_at      TEXT NOT NULL
      )`,
      // A THIRD state, not a rename of anything. Named `unknown_pages`
      // because bare `unknown` is a reserved SQL keyword. A page with no
      // impressions and no inspection is unmeasured, and folding it into
      // `not_indexed` would report every such page as a problem.
      `ALTER TABLE gsc_coverage_snapshots ADD COLUMN unknown_pages INTEGER NOT NULL DEFAULT 0`,
      // Provenance: how much of the number is a real Google verdict versus
      // derived from impressions. Lets the UI say how much it actually checked.
      `ALTER TABLE gsc_coverage_snapshots ADD COLUMN verified_by_inspection INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE gsc_coverage_snapshots ADD COLUMN derived_from_impressions INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    // Crawl persistence is intentionally separate from the legacy
    // site_audit_snapshots/site_audit_pages scorecard model. Older engines can
    // keep reading and writing that legacy surface after a rollback; new tables
    // only enrich an audit run when the crawler writes them.
    version: 126,
    name: 'site-crawl-persistence',
    statements: [
      // Composite child FKs below enforce that project_id and run_id are a
      // matched pair. `runs.id` is globally unique already; this named unique
      // index provides SQLite's required parent key for the composite check.
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_runs_project_id ON runs(project_id, id)`,
      `CREATE TABLE IF NOT EXISTS site_crawl_run_requests (
        run_id           TEXT PRIMARY KEY,
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        identity_key     TEXT NOT NULL,
        effective_options TEXT NOT NULL,
        created_at       TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id) REFERENCES runs(project_id, id) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_run_requests_project
        ON site_crawl_run_requests(project_id, run_id)`,
      `CREATE TABLE IF NOT EXISTS site_crawl_attempts (
        id                  TEXT PRIMARY KEY,
        project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id              TEXT NOT NULL,
        attempt_number      INTEGER NOT NULL,
        state               TEXT NOT NULL DEFAULT 'queued',
        last_event_sequence INTEGER NOT NULL DEFAULT 0,
        last_event_checksum TEXT,
        pages_discovered    INTEGER NOT NULL DEFAULT 0,
        pages_fetched       INTEGER NOT NULL DEFAULT 0,
        pages_eligible      INTEGER NOT NULL DEFAULT 0,
        pages_errored       INTEGER NOT NULL DEFAULT 0,
        edges_discovered    INTEGER NOT NULL DEFAULT 0,
        started_at          TEXT,
        finished_at         TEXT,
        error               TEXT,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id) REFERENCES runs(project_id, id) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_site_crawl_attempts_run_number
        ON site_crawl_attempts(run_id, attempt_number)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_site_crawl_attempts_project_run_id
        ON site_crawl_attempts(project_id, run_id, id)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_attempts_project_run
        ON site_crawl_attempts(project_id, run_id)`,
      `CREATE TABLE IF NOT EXISTS site_crawl_snapshots (
        id                    TEXT PRIMARY KEY,
        project_id            TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id                TEXT NOT NULL,
        attempt_id            TEXT,
        root_url              TEXT NOT NULL,
        crawl_schema_version  TEXT NOT NULL DEFAULT '1.0',
        engine_version        TEXT NOT NULL DEFAULT '',
        normalization_version TEXT NOT NULL DEFAULT '',
        indexability_version  TEXT NOT NULL DEFAULT '',
        link_score_version    TEXT NOT NULL DEFAULT '',
        effective_options     TEXT NOT NULL DEFAULT '{}',
        page_budget           INTEGER,
        edge_budget           INTEGER,
        max_depth             INTEGER,
        check_dead_links      INTEGER NOT NULL DEFAULT 0,
        complete              INTEGER NOT NULL DEFAULT 0,
        termination           TEXT NOT NULL DEFAULT 'unknown',
        details_available     INTEGER NOT NULL DEFAULT 0,
        pages_discovered      INTEGER NOT NULL DEFAULT 0,
        pages_fetched         INTEGER NOT NULL DEFAULT 0,
        pages_eligible        INTEGER NOT NULL DEFAULT 0,
        pages_errored         INTEGER NOT NULL DEFAULT 0,
        edges_discovered      INTEGER NOT NULL DEFAULT 0,
        findings_count        INTEGER NOT NULL DEFAULT 0,
        dead_link_state       TEXT NOT NULL DEFAULT 'disabled',
        dead_links_checked    INTEGER NOT NULL DEFAULT 0,
        dead_links_found      INTEGER NOT NULL DEFAULT 0,
        created_at            TEXT NOT NULL,
        updated_at            TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id) REFERENCES runs(project_id, id) ON DELETE CASCADE,
        FOREIGN KEY (project_id, run_id, attempt_id)
          REFERENCES site_crawl_attempts(project_id, run_id, id)
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_site_crawl_snapshots_run ON site_crawl_snapshots(run_id)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_snapshots_project_created
        ON site_crawl_snapshots(project_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS site_crawl_pages (
        id                   TEXT PRIMARY KEY,
        project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id               TEXT NOT NULL,
        attempt_id           TEXT NOT NULL,
        node_key             TEXT NOT NULL,
        url                  TEXT NOT NULL,
        path                 TEXT NOT NULL,
        parent_path          TEXT NOT NULL,
        discovery_source     TEXT NOT NULL DEFAULT 'crawl',
        discovery_provenance TEXT NOT NULL DEFAULT '[]',
        sitemap_metadata     TEXT NOT NULL DEFAULT '{}',
        fetch_state          TEXT NOT NULL DEFAULT 'queued',
        fetched_at           TEXT,
        http_status          INTEGER,
        content_type         TEXT,
        final_url            TEXT,
        redirect_chain       TEXT NOT NULL DEFAULT '[]',
        directives           TEXT NOT NULL DEFAULT '{}',
        canonical_url        TEXT,
        canonical_node_key   TEXT,
        indexability_state   TEXT NOT NULL DEFAULT 'unknown',
        indexability_reasons TEXT NOT NULL DEFAULT '[]',
        audit_state          TEXT NOT NULL DEFAULT 'pending',
        audit_score          REAL,
        audit_fields         TEXT NOT NULL DEFAULT '{}',
        inventory_eligible   INTEGER NOT NULL DEFAULT 0,
        depth                INTEGER,
        inbound_unique_edges INTEGER NOT NULL DEFAULT 0,
        outbound_unique_edges INTEGER NOT NULL DEFAULT 0,
        inbound_occurrences  INTEGER NOT NULL DEFAULT 0,
        outbound_occurrences INTEGER NOT NULL DEFAULT 0,
        link_score_raw       REAL,
        link_score_normalized REAL,
        created_at           TEXT NOT NULL,
        updated_at           TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id, attempt_id)
          REFERENCES site_crawl_attempts(project_id, run_id, id) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_site_crawl_pages_attempt_node
        ON site_crawl_pages(project_id, run_id, attempt_id, node_key)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_pages_read
        ON site_crawl_pages(project_id, run_id, attempt_id, inventory_eligible, audit_score, url)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_pages_parent
        ON site_crawl_pages(project_id, run_id, attempt_id, parent_path, path)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_pages_url
        ON site_crawl_pages(project_id, run_id, attempt_id, url)`,
      `CREATE TABLE IF NOT EXISTS site_crawl_edges (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id          TEXT NOT NULL,
        attempt_id      TEXT NOT NULL,
        edge_key        TEXT NOT NULL,
        source_node_key TEXT NOT NULL,
        source_url      TEXT NOT NULL,
        target_node_key TEXT,
        target_url      TEXT NOT NULL,
        relation        TEXT NOT NULL DEFAULT 'link',
        internal        INTEGER NOT NULL DEFAULT 1,
        followable      INTEGER NOT NULL DEFAULT 1,
        occurrences     INTEGER NOT NULL DEFAULT 1,
        followable_occurrences INTEGER NOT NULL DEFAULT 1,
        nofollow_occurrences   INTEGER NOT NULL DEFAULT 0,
        anchors         TEXT NOT NULL DEFAULT '[]',
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id, attempt_id)
          REFERENCES site_crawl_attempts(project_id, run_id, id) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_site_crawl_edges_attempt_key
        ON site_crawl_edges(project_id, run_id, attempt_id, edge_key)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_edges_outbound
        ON site_crawl_edges(project_id, run_id, attempt_id, source_node_key, edge_key)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_edges_inbound
        ON site_crawl_edges(project_id, run_id, attempt_id, target_node_key, edge_key)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_edges_source_url
        ON site_crawl_edges(project_id, run_id, attempt_id, source_url)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_edges_target_url
        ON site_crawl_edges(project_id, run_id, attempt_id, target_url)`,
      `CREATE TABLE IF NOT EXISTS site_crawl_findings (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id          TEXT NOT NULL,
        attempt_id      TEXT NOT NULL,
        finding_key     TEXT NOT NULL,
        finding_type    TEXT NOT NULL,
        severity        TEXT NOT NULL DEFAULT 'info',
        source_node_key TEXT,
        source_url      TEXT,
        target_node_key TEXT,
        target_url      TEXT,
        evidence        TEXT NOT NULL DEFAULT '{}',
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id, attempt_id)
          REFERENCES site_crawl_attempts(project_id, run_id, id) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_site_crawl_findings_attempt_key
        ON site_crawl_findings(project_id, run_id, attempt_id, finding_key)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_findings_type
        ON site_crawl_findings(project_id, run_id, attempt_id, finding_type, finding_key)`,
      `CREATE TABLE IF NOT EXISTS site_crawl_event_receipts (
        id         TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id     TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        sequence   INTEGER NOT NULL,
        batch_id   TEXT NOT NULL,
        checksum   TEXT NOT NULL,
        receipt    TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id, attempt_id)
          REFERENCES site_crawl_attempts(project_id, run_id, id) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_site_crawl_receipts_attempt_event
        ON site_crawl_event_receipts(attempt_id, sequence, batch_id)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_receipts_project_run
        ON site_crawl_event_receipts(project_id, run_id, attempt_id)`,
    ],
  },
  {
    // Graph coordinates are optional derived snapshot data. Separate tables
    // preserve the canonical crawl-page shape and make a missing row the
    // truthful compatibility signal for snapshots published before v127.
    version: 127,
    name: 'site-crawl-persisted-graph-layout',
    statements: [
      `CREATE TABLE IF NOT EXISTS site_crawl_graph_layouts (
        id             TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id         TEXT NOT NULL,
        attempt_id     TEXT NOT NULL,
        state          TEXT NOT NULL CHECK (state IN ('ready', 'unavailable')),
        layout_version TEXT,
        failure_code   TEXT,
        total_nodes    INTEGER NOT NULL DEFAULT 0,
        total_edges    INTEGER NOT NULL DEFAULT 0,
        node_count     INTEGER NOT NULL DEFAULT 0,
        edge_count     INTEGER NOT NULL DEFAULT 0,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id, attempt_id)
          REFERENCES site_crawl_attempts(project_id, run_id, id) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_site_crawl_graph_layouts_attempt
        ON site_crawl_graph_layouts(project_id, run_id, attempt_id)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_graph_layouts_run
        ON site_crawl_graph_layouts(project_id, run_id)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_edges_graph_sample
        ON site_crawl_edges(project_id, run_id, attempt_id, internal, relation, occurrences DESC, edge_key ASC)`,
      `CREATE TABLE IF NOT EXISTS site_crawl_graph_nodes (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id      TEXT NOT NULL,
        attempt_id  TEXT NOT NULL,
        node_key    TEXT NOT NULL,
        sample_rank INTEGER NOT NULL CHECK (sample_rank >= 0),
        x           REAL NOT NULL,
        y           REAL NOT NULL,
        created_at  TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id, attempt_id)
          REFERENCES site_crawl_graph_layouts(project_id, run_id, attempt_id) ON DELETE CASCADE,
        FOREIGN KEY (project_id, run_id, attempt_id, node_key)
          REFERENCES site_crawl_pages(project_id, run_id, attempt_id, node_key) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_site_crawl_graph_nodes_attempt_node
        ON site_crawl_graph_nodes(project_id, run_id, attempt_id, node_key)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_site_crawl_graph_nodes_attempt_rank
        ON site_crawl_graph_nodes(project_id, run_id, attempt_id, sample_rank)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_graph_nodes_read
        ON site_crawl_graph_nodes(project_id, run_id, attempt_id, sample_rank)`,
      `CREATE TABLE IF NOT EXISTS site_crawl_graph_edges (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id          TEXT NOT NULL,
        attempt_id      TEXT NOT NULL,
        edge_key        TEXT NOT NULL,
        sample_rank     INTEGER NOT NULL CHECK (sample_rank >= 0),
        source_node_key TEXT NOT NULL,
        target_node_key TEXT NOT NULL,
        followable      INTEGER NOT NULL,
        occurrences     INTEGER NOT NULL CHECK (occurrences > 0),
        created_at      TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id, attempt_id)
          REFERENCES site_crawl_graph_layouts(project_id, run_id, attempt_id) ON DELETE CASCADE,
        FOREIGN KEY (project_id, run_id, attempt_id, source_node_key)
          REFERENCES site_crawl_graph_nodes(project_id, run_id, attempt_id, node_key) ON DELETE CASCADE,
        FOREIGN KEY (project_id, run_id, attempt_id, target_node_key)
          REFERENCES site_crawl_graph_nodes(project_id, run_id, attempt_id, node_key) ON DELETE CASCADE,
        FOREIGN KEY (project_id, run_id, attempt_id, edge_key)
          REFERENCES site_crawl_edges(project_id, run_id, attempt_id, edge_key) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_site_crawl_graph_edges_attempt_edge
        ON site_crawl_graph_edges(project_id, run_id, attempt_id, edge_key)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_site_crawl_graph_edges_attempt_rank
        ON site_crawl_graph_edges(project_id, run_id, attempt_id, sample_rank)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_graph_edges_read
        ON site_crawl_graph_edges(project_id, run_id, attempt_id, sample_rank)`,
    ],
  },
  {
    // Keep the operator-requested root beside the terminal root without
    // rewriting immutable historical snapshots. The edge indexes make layout
    // cleanup/cascades linear at the graph's 20k/50k publish cap.
    version: 128,
    name: 'site-crawl-requested-root-and-graph-edge-cleanup-indexes',
    statements: [
      `ALTER TABLE site_crawl_snapshots ADD COLUMN requested_root_url TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_graph_edges_source_node
        ON site_crawl_graph_edges(project_id, run_id, attempt_id, source_node_key)`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_graph_edges_target_node
        ON site_crawl_graph_edges(project_id, run_id, attempt_id, target_node_key)`,
    ],
  },
  {
    version: 129,
    name: 'traffic-ingest-foundation',
    // Push-receive traffic sources (currently only `cloudflare`) need a
    // per-source bearer for the Worker to authenticate against canonry's
    // ingest endpoint, plus a place to remember the deployed Worker version.
    // Durable receipts are transport-neutral: direct push and Queue pull
    // pull consumer both claim an event in the same transaction as rollups.
    // Cleartext credentials remain outside the database.
    //
    // Idempotent: `ALTER TABLE ADD COLUMN` errors with "duplicate column
    // name" on retry, which the runner already swallows.
    statements: [
      `ALTER TABLE traffic_sources ADD COLUMN ingest_token_hash TEXT`,
      `ALTER TABLE traffic_sources ADD COLUMN last_worker_version TEXT`,
      `CREATE TABLE IF NOT EXISTS traffic_event_receipts (
        source_id  TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        event_id   TEXT NOT NULL,
        received_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        PRIMARY KEY (source_id, event_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_traffic_event_receipts_expires
        ON traffic_event_receipts(source_id, expires_at)`,
    ],
  },
  {
    version: 130,
    name: 'site-crawl-pages-persisted-health-state',
    // Site Health state is derived from fetch state, indexability, the
    // crawler's reasons, and canonical identity together. Filtering it by
    // recomputing in JS meant reading every page row on every request. It is
    // now written once at publish time by the SAME contract function the map
    // and the agents use, so reads are an ordinary indexed WHERE.
    //
    // Backfilled in TypeScript inside this transaction (see
    // `backfillSiteCrawlPageHealthState`) so existing scans are filterable
    // immediately. The derivation is never rewritten in SQL: the backfill
    // calls the contract's own function, so there is no second implementation
    // to drift. `unavailable-legacy-scan` therefore survives only as the
    // honest answer for a row this could not reach.
    //
    // Idempotent: `ALTER TABLE ADD COLUMN` errors with "duplicate column
    // name" on retry, which the runner already swallows, and the backfill
    // only touches NULL rows.
    statements: [
      `ALTER TABLE site_crawl_pages ADD COLUMN health_state TEXT`,
      // Trailing columns match the ORDER BY the page list actually issues
      // (`sort=path`), so a filtered read terminates at LIMIT instead of
      // sorting every match in a temp b-tree on every cursor page.
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_pages_health
        ON site_crawl_pages(project_id, run_id, attempt_id, health_state, path, node_key)`,
    ],
    run: backfillSiteCrawlPageHealthState,
  },
  {
    version: 131,
    name: 'site-crawl-template-link-classification',
    // A real site's internal links are bimodal: a (target page, anchor) pair
    // sits on nearly every page or on nearly none. The ubiquitous half is nav,
    // header, and footer chrome, and drawing it buries the content structure
    // the map exists to show. Classification is computed once at publish time
    // by the contract's own function, so the map, the API filters, and the
    // agents cannot disagree about which links are chrome.
    //
    // `is_template` and `template_detection` are deliberately nullable:
    // NULL means "never classified" and reads report it as
    // `unavailable-legacy-scan`. The too-few-pages guard writes an explicit
    // `false` plus its reason on the snapshot, so an empty template-link list
    // can never pass for "this site has no nav".
    //
    // Idempotent: `ALTER TABLE ADD COLUMN` errors with "duplicate column
    // name", which the runner already swallows, and the backfill reclassifies
    // each attempt from its own stored rows.
    statements: [
      `ALTER TABLE site_crawl_edges ADD COLUMN is_template INTEGER`,
      `ALTER TABLE site_crawl_edges ADD COLUMN template_ratio REAL`,
      `ALTER TABLE site_crawl_graph_edges ADD COLUMN is_template INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE site_crawl_graph_layouts ADD COLUMN total_template_edges INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE site_crawl_graph_layouts ADD COLUMN template_links_excluded INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE site_crawl_snapshots ADD COLUMN template_detection TEXT`,
      // Trailing edge key matches the ORDER BY the internal-link reads issue,
      // so a filtered page terminates at LIMIT.
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_edges_template
        ON site_crawl_edges(project_id, run_id, attempt_id, internal, is_template, edge_key)`,
    ],
    run: backfillSiteCrawlTemplateLinks,
  },
  {
    version: 132,
    name: 'site-crawl-drop-self-links',
    // A page linking to itself is not a link to or from another page, and the
    // crawl engine already excludes self-loops from a page's inbound and
    // outbound metrics. The edge tables kept them, so the stored edges
    // disagreed with the page rows produced by the same crawl: a self-loop
    // appeared in BOTH neighbour lists, so every self-linking page read one
    // higher in each direction than its own tiles.
    //
    // The writer now drops them, which fixes new scans. This clears the ones
    // already stored so an existing scan is correct without a re-crawl.
    // Comparing the stored normalized URLs is exactly the rule the writer
    // applies (`isSelfLink`), expressed as the equality SQL can do without
    // reimplementing any derivation.
    //
    // Idempotent: a re-run deletes nothing once the rows are gone.
    statements: [],
    run: dropSiteCrawlSelfLinks,
  },
  {
    version: 133,
    name: 'site-crawl-reclassify-template-links-per-anchor',
    // v131 classified a link as chrome when its MOST ubiquitous anchor was
    // ubiquitous. One stored link row aggregates every anchor the crawl saw
    // between the same two pages, so on any site with a comprehensive footer
    // (which is most sites) an in-prose link to a footer-linked target shared
    // a row with that page's footer link and inherited its ratio. The
    // editorial link was marked chrome, hidden from the map, and dropped from
    // every content count. Observed on canonry.ai: /aeo-methodology had 24
    // outbound links, all marked chrome at ratio 0.96, with anchors like
    // "Explore the Canonry platform" that are plainly editorial.
    //
    // The rule is now the LEAST ubiquitous anchor: chrome only when every
    // anchor on the link is chrome. This re-runs the same backfill hook, which
    // reclassifies each attempt from its own stored rows through the corrected
    // contract function, so an existing scan is right without a re-crawl.
    //
    // Statements stay empty because v131 already added every column; only the
    // values were wrong. Re-running is safe: the hook resets each attempt to
    // "classified, not chrome" before it writes, so it is idempotent and its
    // result depends on nothing but the stored links.
    statements: [],
    run: backfillSiteCrawlTemplateLinks,
  },
  {
    version: 134,
    name: 'site-crawl-live-page-health-preview-index',
    // The live Page Health preview is deliberately small and stable while a
    // crawl writes more pages: completed audits below the display threshold,
    // ordered worst-first by score and then node key. Cover the exact WHERE +
    // ORDER BY shape so the read stops at LIMIT without sorting every current
    // crawl row in a temporary b-tree. Its standard composite-index SQL is
    // also PostgreSQL-compatible; the query shape has no SQLite-only syntax.
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_pages_live_preview
        ON site_crawl_pages(project_id, run_id, attempt_id, audit_state, audit_score, node_key)`,
    ],
  },
  {
    version: 135,
    name: 'traffic-source-sync-lease',
    // A source-scoped lease serializes external pull consumers. Nullable
    // fields preserve every existing source and let an older binary continue
    // to insert source rows without knowing about leases.
    statements: [
      `ALTER TABLE traffic_sources ADD COLUMN sync_lease_owner TEXT`,
      `ALTER TABLE traffic_sources ADD COLUMN sync_lease_expires_at TEXT`,
    ],
  },
  {
    version: 136,
    name: 'traffic-source-queue-backlog',
    // Persist Cloudflare's residual Queue depth so a bounded successful drain
    // cannot hide that work remains. NULL preserves every legacy source and
    // distinguishes "not observed" from an observed empty Queue.
    statements: [
      `ALTER TABLE traffic_sources ADD COLUMN queue_backlog_count INTEGER`,
      `ALTER TABLE traffic_sources ADD COLUMN queue_backlog_observed_at TEXT`,
    ],
  },
  {
    version: 137,
    name: 'gsc-data-watermark',
    // The furthest GSC reporting date this project has EVER observed.
    //
    // `MAX(date)` over the stored rows is not a frontier: Search Analytics
    // returns no row for a day with no data, so a quiet tail makes the observed
    // max walk BACKWARD and drags every anchored window back with it. This
    // column is monotonic — a sync may only advance it — so a zero-traffic
    // stretch can never move the frontier the wrong way.
    statements: [
      `CREATE TABLE IF NOT EXISTS gsc_data_watermarks (
        project_id          TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        data_through_date   TEXT NOT NULL,
        synced_through_date TEXT,
        updated_at          TEXT NOT NULL
      )`,
    ],
  },
  {
    version: 138,
    name: 'site-crawl-link-placement',
    // The crawler (aeo-audit 4.7.0) now reports where each link occurrence sat
    // in its page, from the page's own landmarks. That is ground truth about a
    // link, and it replaces ubiquity as the rule that separates nav from
    // content: ubiquity keys on (target URL, anchor text), so it cannot see an
    // editorial link whose anchor text matches the nav's, which is the common
    // case because good anchor text reuses the destination's name. Measured on
    // canonry.ai: 53 newly added editorial links moved the content-link count
    // by ZERO.
    //
    // These columns are deliberately nullable and deliberately NOT backfilled.
    // A crawl captured before the landmark ruleset existed never observed
    // placement, so there is nothing to derive from and any value written here
    // would be invented. Those scans keep the ubiquity classification they
    // already have, and their snapshots keep a NULL ruleset version, which is
    // exactly what makes a read say `applied` rather than `applied-placement`.
    // Re-running a scan is what upgrades it.
    //
    // Idempotent: `ALTER TABLE ADD COLUMN` errors with "duplicate column name",
    // which the runner already swallows, and there is no data pass to repeat.
    statements: [
      `ALTER TABLE site_crawl_edges ADD COLUMN placement_navigation_occurrences INTEGER`,
      `ALTER TABLE site_crawl_edges ADD COLUMN placement_content_occurrences INTEGER`,
      `ALTER TABLE site_crawl_edges ADD COLUMN placement_unknown_occurrences INTEGER`,
      `ALTER TABLE site_crawl_snapshots ADD COLUMN link_placement_ruleset_version TEXT`,
    ],
  },
  {
    version: 139,
    name: 'traffic-verification-manifest-provenance',
    // Verification is evidence produced by one exact range manifest. Store
    // that provenance in additive sidecars: the existing rollup keys stay
    // unchanged so an older binary can still upsert them after a rollback.
    // Historical rows deliberately receive no sidecar row because the old
    // schema never recorded which bundle classified them.
    statements: [
      `CREATE TABLE IF NOT EXISTS crawler_verification_manifests_hourly (
        project_id          TEXT NOT NULL,
        source_id           TEXT NOT NULL,
        ts_hour             TEXT NOT NULL,
        bot_id              TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        path_normalized     TEXT NOT NULL,
        status              INTEGER NOT NULL,
        manifest_id         TEXT NOT NULL,
        manifest_json       TEXT,
        hits                INTEGER NOT NULL DEFAULT 0,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        PRIMARY KEY (
          project_id, source_id, ts_hour, bot_id, verification_status,
          path_normalized, status, manifest_id
        ),
        FOREIGN KEY (
          project_id, source_id, ts_hour, bot_id, verification_status,
          path_normalized, status
        ) REFERENCES crawler_events_hourly (
          project_id, source_id, ts_hour, bot_id, verification_status,
          path_normalized, status
        ) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_crawler_verification_manifests_project_ts
        ON crawler_verification_manifests_hourly(project_id, ts_hour)`,
      `CREATE TABLE IF NOT EXISTS ai_user_fetch_verification_manifests_hourly (
        project_id          TEXT NOT NULL,
        source_id           TEXT NOT NULL,
        ts_hour             TEXT NOT NULL,
        bot_id              TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        path_normalized     TEXT NOT NULL,
        status              INTEGER NOT NULL,
        manifest_id         TEXT NOT NULL,
        manifest_json       TEXT,
        hits                INTEGER NOT NULL DEFAULT 0,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        PRIMARY KEY (
          project_id, source_id, ts_hour, bot_id, verification_status,
          path_normalized, status, manifest_id
        ),
        FOREIGN KEY (
          project_id, source_id, ts_hour, bot_id, verification_status,
          path_normalized, status
        ) REFERENCES ai_user_fetch_events_hourly (
          project_id, source_id, ts_hour, bot_id, verification_status,
          path_normalized, status
        ) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ai_user_fetch_verification_manifests_project_ts
        ON ai_user_fetch_verification_manifests_hourly(project_id, ts_hour)`,
    ],
  },
  {
    version: 140,
    name: 'site-crawl-dead-links-unverified',
    // A "dead link" and "a link we could not check" were the same bucket, and
    // the second one is far more common than the first. The crawler marks a
    // page `fetch-error` both when the site answers 4xx/5xx AND when the fetch
    // never completed at all, and the dead-link derivation accepted either —
    // so a timeout or a reset connection under crawl concurrency became a
    // reported broken link. On one 228-page site that produced 15 findings
    // across 6 URLs, every one `statusCode: null`, and every one of those 6
    // served a 200 in under a second on a manual check. It was client-facing
    // output.
    //
    // Unverified targets now get their own count, and are excluded from both
    // `dead_links_found` and `dead_links_checked` — calling them "checked"
    // was the other half of the overstatement.
    //
    // The stored rows ARE reclassified, in `run()`, because the evidence to do
    // it survives on the rows themselves: each finding carries its own
    // `evidence.statusCode`, so a fabricated row is identifiable one row at a
    // time and nothing is inferred from the blended totals. Leaving them would
    // keep the bug live on every past scan — the read path serves stored
    // findings, so rescanning one project would fix only that project.
    statements: [
      `ALTER TABLE site_crawl_snapshots ADD COLUMN dead_links_unverified INTEGER NOT NULL DEFAULT 0`,
    ],
    run: (tx) => {
      reclassifyFabricatedDeadLinks(tx)
    },
  },
  {
    version: 141,
    name: 'google-marketing-read-only-foundation',
    // Project-scoped Google Ads / GTM metadata plus append-only, sanitized
    // observations. OAuth credentials and provider bodies are never persisted:
    // snapshots contain only the bounded DTO-shaped projection and raw-body
    // hashes/size for provenance. Composite foreign keys prevent a snapshot
    // from joining a run or connection owned by a different project.
    statements: [
      `CREATE TABLE IF NOT EXISTS google_ads_connections (
        id                              TEXT PRIMARY KEY,
        project_id                      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        selected_login_customer_id      TEXT,
        selected_customer_id            TEXT,
        selected_customer_name          TEXT,
        selected_customer_currency_code TEXT,
        selected_customer_time_zone     TEXT,
        selected_customer_status        TEXT,
        scopes                          TEXT NOT NULL DEFAULT '[]',
        last_validated_at               TEXT,
        last_inventory_snapshot_at      TEXT,
        last_metrics_snapshot_at        TEXT,
        created_at                      TEXT NOT NULL,
        updated_at                      TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_google_ads_connections_project
        ON google_ads_connections(project_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_google_ads_connections_project_id
        ON google_ads_connections(project_id, id)`,
      `CREATE INDEX IF NOT EXISTS idx_google_ads_connections_selected_customer
        ON google_ads_connections(selected_customer_id)`,
      `CREATE TABLE IF NOT EXISTS gtm_connections (
        id                           TEXT PRIMARY KEY,
        project_id                   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        selected_account_id          TEXT,
        selected_account_name        TEXT,
        selected_container_id        TEXT,
        selected_container_name      TEXT,
        selected_container_public_id TEXT,
        selected_workspace_id        TEXT,
        selected_workspace_name      TEXT,
        scopes                       TEXT NOT NULL DEFAULT '[]',
        last_validated_at            TEXT,
        last_snapshot_at             TEXT,
        created_at                   TEXT NOT NULL,
        updated_at                   TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_gtm_connections_project
        ON gtm_connections(project_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_gtm_connections_project_id
        ON gtm_connections(project_id, id)`,
      `CREATE INDEX IF NOT EXISTS idx_gtm_connections_selected_container
        ON gtm_connections(selected_container_id)`,
      `CREATE TABLE IF NOT EXISTS google_ads_raw_snapshots (
        id                   TEXT PRIMARY KEY,
        project_id           TEXT NOT NULL,
        connection_id        TEXT NOT NULL,
        run_id               TEXT NOT NULL,
        kind                 TEXT NOT NULL,
        customer_id          TEXT,
        payload_checksum     TEXT NOT NULL,
        raw_payload_sha256   TEXT,
        raw_payload_bytes    INTEGER,
        redacted_field_count INTEGER NOT NULL DEFAULT 0,
        payload              TEXT NOT NULL,
        captured_at          TEXT NOT NULL,
        created_at           TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id)
          REFERENCES runs(project_id, id) ON DELETE CASCADE,
        FOREIGN KEY (project_id, connection_id)
          REFERENCES google_ads_connections(project_id, id) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_google_ads_raw_snapshots_project_run
        ON google_ads_raw_snapshots(project_id, run_id)`,
      `CREATE INDEX IF NOT EXISTS idx_google_ads_raw_snapshots_connection_kind_captured
        ON google_ads_raw_snapshots(connection_id, kind, captured_at)`,
      `CREATE INDEX IF NOT EXISTS idx_google_ads_raw_snapshots_project_captured
        ON google_ads_raw_snapshots(project_id, captured_at)`,
      `CREATE TABLE IF NOT EXISTS gtm_raw_snapshots (
        id                   TEXT PRIMARY KEY,
        project_id           TEXT NOT NULL,
        connection_id        TEXT NOT NULL,
        run_id               TEXT NOT NULL,
        kind                 TEXT NOT NULL,
        account_id           TEXT,
        container_id         TEXT,
        workspace_id         TEXT,
        payload_checksum     TEXT NOT NULL,
        raw_payload_sha256   TEXT,
        raw_payload_bytes    INTEGER,
        redacted_field_count INTEGER NOT NULL DEFAULT 0,
        payload              TEXT NOT NULL,
        captured_at          TEXT NOT NULL,
        created_at           TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id)
          REFERENCES runs(project_id, id) ON DELETE CASCADE,
        FOREIGN KEY (project_id, connection_id)
          REFERENCES gtm_connections(project_id, id) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_gtm_raw_snapshots_project_run
        ON gtm_raw_snapshots(project_id, run_id)`,
      `CREATE INDEX IF NOT EXISTS idx_gtm_raw_snapshots_connection_kind_captured
        ON gtm_raw_snapshots(connection_id, kind, captured_at)`,
      `CREATE INDEX IF NOT EXISTS idx_gtm_raw_snapshots_project_container_captured
        ON gtm_raw_snapshots(project_id, container_id, captured_at)`,
    ],
  },
  {
    version: 142,
    name: 'conversion-tracking-contracts',
    // A durable desired-state anchor for integrity reads. This intentionally
    // has no FK to a live Google connection or snapshot: a missing provider
    // entity is itself a meaningful static finding. Nested JSON is restricted
    // to the typed contract's safe identifiers and verification requirements.
    statements: [
      `CREATE TABLE IF NOT EXISTS conversion_tracking_contracts (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        event_name  TEXT NOT NULL,
        google_ads  TEXT NOT NULL,
        gtm         TEXT NOT NULL,
        runtime     TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_conversion_tracking_contracts_project_name
        ON conversion_tracking_contracts(project_id, name)`,
      `CREATE INDEX IF NOT EXISTS idx_conversion_tracking_contracts_project_event
        ON conversion_tracking_contracts(project_id, event_name)`,
    ],
  },
  {
    version: 143,
    name: 'google-marketing-selection-generation-anchors',
    // Timestamps are presentation metadata, not a generation boundary: an old
    // snapshot and a same-millisecond reselection/sync can share one ISO value.
    // Keep private monotonic CAS tokens on the connections and exact snapshot
    // IDs for current-evidence reads. Existing observations intentionally are
    // not backfilled: their generation provenance was never recorded.
    statements: [
      `ALTER TABLE google_ads_connections ADD COLUMN selection_generation INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE google_ads_connections ADD COLUMN last_customer_snapshot_id TEXT`,
      `ALTER TABLE google_ads_connections ADD COLUMN last_inventory_snapshot_id TEXT`,
      `ALTER TABLE google_ads_connections ADD COLUMN last_metrics_snapshot_id TEXT`,
      `ALTER TABLE gtm_connections ADD COLUMN selection_generation INTEGER NOT NULL DEFAULT 0`,
      `ALTER TABLE gtm_connections ADD COLUMN last_snapshot_id TEXT`,
    ],
  },
  {
    version: 144,
    name: 'raw-event-sample-retention-index',
    // New sample timestamps are canonical UTC, so the startup/daily retention
    // sweep can use one global expiry index. Legacy offsets are handled by the
    // sweep's compatibility predicate without mutating data in this migration.
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_raw_event_samples_ts ON raw_event_samples(ts)`,
    ],
  },
  {
    version: 145,
    name: 'wordpress-traffic-pending-window',
    // A persisted upper bound makes a capped WordPress cursor drain a finite,
    // repeatable [last_synced_at, wordpress_pending_until) window. Existing
    // non-null cursors deliberately receive NULL here: they were created by
    // the old unbounded route, so treating their already-advanced watermark
    // as a lower bound would silently skip undrained history.
    statements: [
      `ALTER TABLE traffic_sources ADD COLUMN wordpress_pending_until TEXT`,
    ],
  },
  {
    version: 146,
    name: 'oauth-authorization-server',
    // OAuth 2.1 for the remote MCP surface. Hosted clients (ChatGPT, Gemini
    // Enterprise) cannot present an API key, so this is the only way they can
    // authenticate at all.
    //
    // Codes and tokens are stored as SHA-256 digests, the same choice
    // `user_sessions` makes and for the same reason: both are high-entropy
    // bearer credentials, so a copied database must record that they existed
    // without being a way to use them.
    statements: [
      `CREATE TABLE IF NOT EXISTS oauth_clients (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        secret_hash TEXT,
        redirect_uris TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        revoked_at TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS oauth_authorization_codes (
        code_hash TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        redirect_uri TEXT NOT NULL,
        code_challenge TEXT NOT NULL,
        resource TEXT,
        scope TEXT,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_oauth_codes_expires ON oauth_authorization_codes(expires_at)`,
      `CREATE TABLE IF NOT EXISTS oauth_tokens (
        token_hash TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        resource TEXT,
        scope TEXT,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_oauth_tokens_user ON oauth_tokens(user_id)`,
      `CREATE INDEX IF NOT EXISTS idx_oauth_tokens_expires ON oauth_tokens(expires_at)`,
    ],
  },
  {
    version: 147,
    name: 'oauth-client-provenance',
    // A self-registered client picks its own display name, and that name is the
    // trust anchor on the consent screen. Recording HOW a client was created is
    // what lets that screen distinguish a claim from a fact. Existing rows
    // default to 'operator', which is correct: before this, the only way to
    // create one was by hand.
    statements: [
      `ALTER TABLE oauth_clients ADD COLUMN registration TEXT NOT NULL DEFAULT 'operator'`,
    ],
  },
  {
    version: 148,
    name: 'insight-notify-state',
    // Insight dispatch had no memory. Health is edge-triggered and citations are
    // transition-based, but every run recomputed its insights and sent whatever
    // was high or critical, so a finding that persists alerted on every run,
    // forever. Measured on one client: a GBP keyword drop notified daily for over
    // a month with byte-identical text, because Google publishes GBP keyword data
    // about a month behind and the comparison window sat still while the calendar
    // moved on. The insights table held ONE row for it, so nothing in the stored
    // data revealed the repetition.
    statements: [
      `CREATE TABLE IF NOT EXISTS insight_notify_state (
        key         TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        type        TEXT NOT NULL,
        subject     TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        severity    TEXT NOT NULL,
        magnitude   INTEGER,
        notified_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS insight_notify_state_project
         ON insight_notify_state(project_id)`,
    ],
  },
  {
    version: 149,
    name: 'measurement-plan-version-continuity',
    // Every measurement read pins to the active plan version row id, but a
    // publish mints a new row for ANY compiled-checksum change — labels
    // included — so renaming a group blanked the dashboard until the next full
    // sweep. This column records, at publish time, the superseded version a
    // cosmetic (execution-identical) revision stays comparable with, so reads
    // can keep serving the previous run. Historic rows stay NULL on purpose:
    // their execution equality was never verified at publish time, and
    // backfilling one would claim a comparison nobody made.
    statements: [
      `ALTER TABLE measurement_plan_versions ADD COLUMN comparable_to_version_id TEXT`,
    ],
  },
  {
    // A simple (planless) run resolves its live inputs at dispatch, not queue
    // time. The sidecar freezes only new captures; historic runs intentionally
    // remain absent because no truthful definition can be reconstructed for
    // them. It is deliberately separate from the advanced-plan manifest and
    // checksum/continuity chain.
    version: 150,
    name: 'simple-measurement-definitions',
    statements: [
      `CREATE TABLE IF NOT EXISTS simple_measurement_definitions (
        run_id      TEXT PRIMARY KEY NOT NULL,
        project_id  TEXT NOT NULL,
        definition  TEXT NOT NULL,
        checksum    TEXT NOT NULL,
        captured_at TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id)
          REFERENCES runs(project_id, id) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_simple_measurement_definitions_project
        ON simple_measurement_definitions(project_id)`,
      // Frozen input cannot be corrected in place: a retry must either reuse
      // this exact definition or start a distinct run, never reinterpret a
      // stored answer through newly-current project settings.
      `CREATE TRIGGER IF NOT EXISTS simple_measurement_definitions_no_update
        BEFORE UPDATE ON simple_measurement_definitions
        BEGIN
          SELECT RAISE(ABORT, 'simple measurement definition is immutable');
        END`,
    ],
  },
  {
    version: 151,
    name: 'research-run-principal-attribution',
    statements: [
      `ALTER TABLE research_runs ADD COLUMN initiated_by TEXT`,
    ],
  },
  {
    version: 152,
    name: 'schedule-calendar-recurrence',
    statements: [
      `ALTER TABLE schedules ADD COLUMN recurrence TEXT`,
    ],
  },
  {
    version: 153,
    name: 'research-run-scope',
    statements: [
      `ALTER TABLE research_runs ADD COLUMN scope TEXT`,
      `ALTER TABLE research_runs ADD COLUMN template TEXT`,
      `ALTER TABLE research_run_queries ADD COLUMN query_class TEXT`,
    ],
  },
  {
    version: 154,
    name: 'delegated-api-key-user',
    statements: [
      `ALTER TABLE api_keys ADD COLUMN delegated_user_id TEXT REFERENCES users(id) ON DELETE CASCADE`,
    ],
  },
  {
    version: 155,
    name: 'durable-operational-logs',
    statements: [
      // Audit attribution is intentionally a plain nullable identity string:
      // deleting/revoking a credential must not delete its historical trail.
      `ALTER TABLE audit_log ADD COLUMN credential_id TEXT`,
      `ALTER TABLE audit_log ADD COLUMN request_id TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_audit_log_credential_created ON audit_log(credential_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_audit_log_request_created ON audit_log(request_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS runtime_logs (
        sequence    INTEGER PRIMARY KEY,
        ts          TEXT NOT NULL,
        level       TEXT NOT NULL,
        module      TEXT NOT NULL,
        action      TEXT NOT NULL,
        msg         TEXT,
        project_id  TEXT,
        run_id      TEXT,
        actor       TEXT,
        request_id  TEXT,
        context     TEXT NOT NULL DEFAULT '{}',
        entry_bytes INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS runtime_log_metadata (
        id                TEXT PRIMARY KEY,
        cursor_namespace  TEXT NOT NULL,
        next_sequence     INTEGER NOT NULL,
        dropped           INTEGER NOT NULL DEFAULT 0,
        capture_errors    INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX IF NOT EXISTS idx_runtime_logs_project_ts ON runtime_logs(project_id, ts, sequence)`,
      `CREATE INDEX IF NOT EXISTS idx_runtime_logs_run_ts ON runtime_logs(run_id, ts, sequence)`,
      `CREATE INDEX IF NOT EXISTS idx_runtime_logs_actor_ts ON runtime_logs(actor, ts, sequence)`,
      `CREATE INDEX IF NOT EXISTS idx_runtime_logs_request_ts ON runtime_logs(request_id, ts, sequence)`,
      `CREATE INDEX IF NOT EXISTS idx_runtime_logs_module_level_ts ON runtime_logs(module, level, ts, sequence)`,
      `CREATE INDEX IF NOT EXISTS idx_runtime_logs_ts ON runtime_logs(ts, sequence)`,
    ],
  },
  {
    // Liveness gets its own row per project. See siteLivenessState in
    // schema.ts: a fast "site is up" pass must never overwrite the 6h doctor
    // state, or it would clear an unrelated outage and send a false recovery.
    version: 156,
    name: 'site-liveness-state',
    statements: [
      `CREATE TABLE IF NOT EXISTS site_liveness_state (
        project_id           TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        status               TEXT NOT NULL,
        code                 TEXT NOT NULL,
        summary              TEXT NOT NULL,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        checked_at           TEXT NOT NULL,
        notified_at          TEXT
      )`,
    ],
  },
  {
    // A breach opening underneath an existing one never reached anyone: the
    // trigger keyed on the worst check's code, and a lower-ranked check going
    // bad does not change it. Existing rows get NULL, which the notifier reads
    // as "unknown" rather than "changed" so shipping this pages nobody.
    version: 157,
    name: 'doctor-health-failing-signature',
    statements: [
      `ALTER TABLE doctor_health_state ADD COLUMN failing_signature TEXT`,
    ],
  },
  {
    version: 158,
    name: 'deepinfra-agent-default-model',
    // Move the previous agent default once. A later explicit GLM selection
    // must survive subsequent boots and session hydration.
    //
    // A run hook rather than a statement for two reasons. The statement
    // allowlist is schema-shaped and this rewrites VALUES, and a supported
    // legacy database can reach this version with no `agent_sessions` at
    // all: one stamped in `_migrations` at a version above 38 resumes past
    // the migration that introduces the table, so an unguarded UPDATE dies
    // with `no such table`.
    statements: [],
    run: (tx) => {
      if (!tableExists(tx, 'agent_sessions')) return
      tx.run(sql.raw(
        `UPDATE agent_sessions SET model_id = 'deepseek-ai/DeepSeek-V4-Flash' `
        + `WHERE model_provider = 'deepinfra' AND model_id = 'zai-org/GLM-5.2'`,
      ))
    },
  },
  {
    version: 159,
    name: 'agent-conversation-history',
    statements: [
      `CREATE TABLE IF NOT EXISTS agent_conversations (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL, system_prompt TEXT NOT NULL, model_provider TEXT NOT NULL, model_id TEXT NOT NULL,
        messages TEXT NOT NULL DEFAULT '[]', follow_up_queue TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_agent_conversations_project_updated ON agent_conversations(project_id, updated_at)`,
    ],
  },
  {
    // Completing a partial plan run in place. One row per attempt: the ledger
    // is how an in-flight fill is found, polled, and failed after a restart.
    // The fill writes its answers into the parent run's own snapshot rows, so
    // no reader needs this table to count them.
    version: 160,
    name: 'run-fills',
    statements: [
      `CREATE TABLE IF NOT EXISTS run_fills (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id      TEXT NOT NULL,
        status      TEXT NOT NULL DEFAULT 'queued',
        providers   TEXT NOT NULL DEFAULT '[]',
        expected    INTEGER NOT NULL DEFAULT 0,
        filled      INTEGER NOT NULL DEFAULT 0,
        error       TEXT,
        created_at  TEXT NOT NULL,
        started_at  TEXT,
        finished_at TEXT,
        FOREIGN KEY (project_id, run_id) REFERENCES runs(project_id, id) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_run_fills_run ON run_fills(run_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_run_fills_project_status ON run_fills(project_id, status)`,
    ],
  },
  {
    // Ad URL tracking parameters (`landing_page_configuration.
    // query_string_template` upstream): the provider appends them to every
    // click URL under the entity. Stored per level because campaign, ad group,
    // and ad each carry their own, and upstream combines them.
    version: 161,
    name: 'ads-landing-page-tracking-template',
    statements: [
      `ALTER TABLE ads_campaigns ADD COLUMN landing_page_query_string_template TEXT`,
      `ALTER TABLE ads_ad_groups ADD COLUMN landing_page_query_string_template TEXT`,
      `ALTER TABLE ads_ads ADD COLUMN landing_page_query_string_template TEXT`,
    ],
  },
  {
    // Batch dispatch for scheduled sweeps (#1201). Every change is a new table
    // or a nullable/defaulted column, so rows written before it read exactly
    // as they did: a project prefers sync, a run froze no batch, and a
    // snapshot records no dispatch mode, usage, or stop reason.
    //
    // `provider_batches` comes first because `query_snapshots.provider_batch_id`
    // references it. The batch row carries its own quota reservation: a batch
    // can outlive the process that reserved it, so the release has to be
    // recoverable from the database alone.
    version: 162,
    name: 'provider-batch-dispatch',
    statements: [
      `CREATE TABLE IF NOT EXISTS provider_batches (
        id                  TEXT PRIMARY KEY,
        project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id              TEXT NOT NULL,
        fill_id             TEXT,
        provider            TEXT NOT NULL,
        model               TEXT NOT NULL,
        provider_batch_id   TEXT,
        status              TEXT NOT NULL,
        request_count       INTEGER NOT NULL,
        ingested_count      INTEGER NOT NULL DEFAULT 0,
        recorded_count      INTEGER NOT NULL DEFAULT 0,
        error               TEXT,
        quota_scope         TEXT NOT NULL,
        quota_period        TEXT NOT NULL,
        quota_reserved      INTEGER NOT NULL,
        quota_released      INTEGER NOT NULL DEFAULT 0,
        deadline_at         TEXT NOT NULL,
        cancel_requested_at TEXT,
        submitted_at        TEXT,
        ended_at            TEXT,
        ingested_at         TEXT,
        results_expire_at   TEXT,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id) REFERENCES runs(project_id, id) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_provider_batches_status ON provider_batches(status)`,
      `CREATE INDEX IF NOT EXISTS idx_provider_batches_run ON provider_batches(run_id)`,
      `CREATE TABLE IF NOT EXISTS provider_batch_requests (
        id                TEXT PRIMARY KEY,
        batch_id          TEXT NOT NULL REFERENCES provider_batches(id) ON DELETE CASCADE,
        execution_id      TEXT NOT NULL,
        query_id          TEXT REFERENCES queries(id) ON DELETE SET NULL,
        query_text        TEXT NOT NULL,
        requested_model   TEXT NOT NULL,
        requested_context TEXT,
        outcome           TEXT,
        error             TEXT
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_provider_batch_requests_slot ON provider_batch_requests(batch_id, execution_id)`,
      // Both SET NULL foreign keys index their child column; without it every
      // parent delete scans the whole (ever-growing) child table.
      `CREATE INDEX IF NOT EXISTS idx_provider_batch_requests_query ON provider_batch_requests(query_id)`,
      `ALTER TABLE projects ADD COLUMN provider_dispatch_modes TEXT NOT NULL DEFAULT '{}'`,
      `ALTER TABLE runs ADD COLUMN provider_dispatch_modes TEXT`,
      `ALTER TABLE runs ADD COLUMN pending_provider_errors TEXT`,
      `ALTER TABLE query_snapshots ADD COLUMN dispatch_mode TEXT`,
      `ALTER TABLE query_snapshots ADD COLUMN provider_batch_id TEXT REFERENCES provider_batches(id) ON DELETE SET NULL`,
      `CREATE INDEX IF NOT EXISTS idx_snapshots_provider_batch ON query_snapshots(provider_batch_id)`,
      `ALTER TABLE query_snapshots ADD COLUMN stop_reason TEXT`,
      `ALTER TABLE query_snapshots ADD COLUMN usage TEXT`,
    ],
  },
  {
    // Negative-review webhooks for Google Business Profile: every review seen
    // per location and origin (Business Profile v4 or the public Places
    // listing), the rating history that marks each location's baseline, the
    // v4 access state the doctor check reads without a live call, and each
    // project's negative-review threshold (no row = the default of 3 stars).
    version: 163,
    name: 'gbp-review-alerts',
    statements: [
      `CREATE TABLE IF NOT EXISTS gbp_reviews (
        id                TEXT PRIMARY KEY,
        project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        location_name     TEXT NOT NULL,
        origin            TEXT NOT NULL,
        review_name       TEXT NOT NULL,
        star_rating       INTEGER,
        comment           TEXT,
        reviewer_name     TEXT,
        create_time       TEXT,
        update_time       TEXT NOT NULL,
        reply_comment     TEXT,
        reply_update_time TEXT,
        review_uri        TEXT,
        first_seen_at     TEXT NOT NULL,
        last_seen_at      TEXT NOT NULL,
        sync_run_id       TEXT REFERENCES runs(id) ON DELETE SET NULL,
        alert_state       TEXT NOT NULL DEFAULT 'none',
        alert_state_at    TEXT
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_gbp_reviews_name ON gbp_reviews(project_id, origin, review_name)`,
      `CREATE INDEX IF NOT EXISTS idx_gbp_reviews_loc ON gbp_reviews(project_id, location_name, update_time)`,
      `CREATE INDEX IF NOT EXISTS idx_gbp_reviews_alert ON gbp_reviews(project_id, alert_state)`,
      `CREATE TABLE IF NOT EXISTS gbp_review_ratings (
        id                    TEXT PRIMARY KEY,
        project_id            TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        location_name         TEXT NOT NULL,
        origin                TEXT NOT NULL,
        rating                REAL,
        review_count          INTEGER,
        previous_rating       REAL,
        previous_review_count INTEGER,
        first_observed_at     TEXT NOT NULL,
        observed_at           TEXT NOT NULL,
        sync_run_id           TEXT REFERENCES runs(id) ON DELETE SET NULL,
        alert_state           TEXT NOT NULL DEFAULT 'none',
        alert_state_at        TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_gbp_review_ratings_loc ON gbp_review_ratings(project_id, location_name, origin, observed_at)`,
      `CREATE INDEX IF NOT EXISTS idx_gbp_review_ratings_alert ON gbp_review_ratings(project_id, alert_state)`,
      `ALTER TABLE gbp_locations ADD COLUMN reviews_access TEXT`,
      `ALTER TABLE gbp_locations ADD COLUMN reviews_access_reason TEXT`,
      `ALTER TABLE gbp_locations ADD COLUMN reviews_checked_at TEXT`,
      `CREATE TABLE IF NOT EXISTS gbp_review_settings (
        project_id                TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        negative_review_max_stars INTEGER NOT NULL,
        updated_at                TEXT NOT NULL
      )`,
    ],
  },
  {
    // Opt-in answer sentiment (docs/sentiment.md): frozen evaluator
    // definitions, per-project settings, run completion receipts, jobs, work
    // items, attempts and results, the install-wide dispatch pause, plus the
    // unique (run_id, id) snapshot index the work items' foreign key needs.
    // Every table is new, so rows written before it read exactly as they did;
    // nothing is classified or sent until a project opts in.
    version: 164,
    name: 'sentiment-durable-assessments',
    statements: [
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_snapshots_run_id ON query_snapshots(run_id, id)`,
      `CREATE TABLE IF NOT EXISTS sentiment_definitions (
        id TEXT PRIMARY KEY, content_hash TEXT NOT NULL, requested_model TEXT NOT NULL,
        definition TEXT NOT NULL, created_at TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_sentiment_definitions_hash ON sentiment_definitions(content_hash)`,
      `CREATE TRIGGER IF NOT EXISTS sentiment_definitions_immutable BEFORE UPDATE ON sentiment_definitions
        BEGIN SELECT RAISE(ABORT, 'Sentiment evaluation definitions are immutable'); END`,
      `CREATE TABLE IF NOT EXISTS sentiment_settings (
        install_suspended INTEGER NOT NULL DEFAULT 0,
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL DEFAULT 0, enablement_epoch INTEGER NOT NULL DEFAULT 0,
        completion_boundary INTEGER NOT NULL DEFAULT 0,
        reconciled_sequence INTEGER NOT NULL DEFAULT 0, dispatch_turn INTEGER NOT NULL DEFAULT 0,
        evaluation_definition_id TEXT NOT NULL REFERENCES sentiment_definitions(id),
        configuration TEXT NOT NULL, updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS sentiment_dispatch_state (
        id TEXT PRIMARY KEY, blocked_reason TEXT, blocked_at TEXT, next_dispatch_at TEXT,
        rate_limit_streak INTEGER NOT NULL DEFAULT 0, credential_fingerprint TEXT, updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS sentiment_completion_receipts (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, run_id TEXT NOT NULL,
        completion_key TEXT NOT NULL, completed_at TEXT NOT NULL, kind TEXT NOT NULL, trigger TEXT NOT NULL,
        fill_origin TEXT,
        FOREIGN KEY (project_id, run_id) REFERENCES runs(project_id, id) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_sentiment_completion_identity ON sentiment_completion_receipts(project_id, run_id, completion_key)`,
      `CREATE INDEX IF NOT EXISTS idx_sentiment_completion_project_sequence ON sentiment_completion_receipts(project_id, sequence)`,
      `CREATE TABLE IF NOT EXISTS sentiment_jobs (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        action TEXT NOT NULL, origin TEXT NOT NULL, enablement_epoch INTEGER NOT NULL,
        evaluation_definition_id TEXT NOT NULL REFERENCES sentiment_definitions(id),
        idempotency_key TEXT NOT NULL, payload_hash TEXT NOT NULL, selection TEXT NOT NULL,
        actor TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', cancellation_reason TEXT,
        pending_items INTEGER NOT NULL DEFAULT 0, running_items INTEGER NOT NULL DEFAULT 0,
        completed_items INTEGER NOT NULL DEFAULT 0, failed_items INTEGER NOT NULL DEFAULT 0,
        canceled_items INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_sentiment_jobs_idempotency ON sentiment_jobs(project_id, action, idempotency_key)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_sentiment_jobs_project_id ON sentiment_jobs(project_id, id)`,
      `CREATE INDEX IF NOT EXISTS idx_sentiment_jobs_project_created ON sentiment_jobs(project_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS sentiment_work_items (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, run_id TEXT NOT NULL, snapshot_id TEXT NOT NULL,
        source_text_hash TEXT NOT NULL, subject_hash TEXT NOT NULL,
        evaluation_definition_id TEXT NOT NULL REFERENCES sentiment_definitions(id), enablement_epoch INTEGER NOT NULL,
        input TEXT NOT NULL, edges TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
        lease_owner TEXT, lease_expires_at TEXT, attempt_count INTEGER NOT NULL DEFAULT 0, attempt_budget_start INTEGER NOT NULL DEFAULT 0,
        dispatch_priority INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, error_code TEXT, cancellation_reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id) REFERENCES runs(project_id, id) ON DELETE CASCADE,
        FOREIGN KEY (run_id, snapshot_id) REFERENCES query_snapshots(run_id, id) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_sentiment_work_identity ON sentiment_work_items(project_id, snapshot_id, source_text_hash, subject_hash, evaluation_definition_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_sentiment_work_project_id ON sentiment_work_items(project_id, id)`,
      `CREATE INDEX IF NOT EXISTS idx_sentiment_work_dispatch ON sentiment_work_items(status, next_attempt_at, lease_expires_at)`,
      `CREATE INDEX IF NOT EXISTS idx_sentiment_work_run ON sentiment_work_items(project_id, run_id)`,
      // The query_snapshots(run_id, id) cascade looks work items up by (run_id, snapshot_id).
      `CREATE INDEX IF NOT EXISTS idx_sentiment_work_source ON sentiment_work_items(run_id, snapshot_id)`,
      `CREATE INDEX IF NOT EXISTS idx_sentiment_work_lease ON sentiment_work_items(lease_expires_at) WHERE lease_owner IS NOT NULL`,
      `CREATE TABLE IF NOT EXISTS sentiment_job_items (
        project_id TEXT NOT NULL, job_id TEXT NOT NULL, work_item_id TEXT NOT NULL, enablement_epoch INTEGER NOT NULL,
        canceled_at TEXT, cancellation_reason TEXT, PRIMARY KEY (job_id, work_item_id),
        FOREIGN KEY (project_id, job_id) REFERENCES sentiment_jobs(project_id, id) ON DELETE CASCADE,
        FOREIGN KEY (project_id, work_item_id) REFERENCES sentiment_work_items(project_id, id) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sentiment_job_items_work ON sentiment_job_items(work_item_id)`,
      `CREATE TABLE IF NOT EXISTS sentiment_results (
        work_item_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, outcome TEXT NOT NULL, result TEXT NOT NULL,
        returned_model TEXT, completed_at TEXT NOT NULL,
        FOREIGN KEY (project_id, work_item_id) REFERENCES sentiment_work_items(project_id, id) ON DELETE CASCADE
      )`,
      `CREATE TABLE IF NOT EXISTS sentiment_attempts (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, work_item_id TEXT NOT NULL, attempt_number INTEGER NOT NULL,
        requested_model TEXT NOT NULL, returned_model TEXT, dispatched_at TEXT NOT NULL, completed_at TEXT,
        estimated_input_tokens INTEGER NOT NULL DEFAULT 0, usage_status TEXT NOT NULL DEFAULT 'unknown', usage TEXT,
        safe_failure TEXT,
        FOREIGN KEY (project_id, work_item_id) REFERENCES sentiment_work_items(project_id, id) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_sentiment_attempt_number ON sentiment_attempts(work_item_id, attempt_number)`,
      `CREATE INDEX IF NOT EXISTS idx_sentiment_attempt_dispatch ON sentiment_attempts(dispatched_at)`,
    ],
  },
  {
    // An Aero conversation id lives in `agent_sessions` while it is active and
    // in `agent_conversations` once archived, and one foreign key can reference
    // only one of them. Keyed to `agent_sessions`, the usage and tool ledgers
    // made "new conversation" fail after any turn (the handler re-keyed the
    // active row) and nulled a conversation's rows when another was resumed.
    // The hook rebuilds both tables with `agent_session_id` as a plain indexed
    // id; see `dropAeroLedgerConversationKeys`.
    version: 165,
    name: 'aero-ledger-conversation-ids',
    statements: [],
    run: dropAeroLedgerConversationKeys,
  },
  {
    // Sentiment-only project setting: the aliases the evaluator is told are
    // the brand's own names. Defaulted, so an older writer that omits it and
    // every existing project read as not opted in.
    version: 166,
    name: 'projects-qualified-aliases',
    statements: [
      `ALTER TABLE projects ADD COLUMN qualified_aliases TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    version: 167,
    name: 'data-repair-completions',
    statements: [
      `CREATE TABLE IF NOT EXISTS data_repair_completions (
        name TEXT PRIMARY KEY NOT NULL,
        version INTEGER NOT NULL,
        completed_at TEXT NOT NULL
      )`,
    ],
  },
  {
    // Operator-curated competitor names for answer-text matching. Defaulted,
    // so every competitor stored before it reads as having no curated alias
    // (domain label only, as before), and an older writer that omits the
    // column still inserts.
    version: 168,
    name: 'competitors-aliases',
    statements: [
      `ALTER TABLE competitors ADD COLUMN aliases TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    // Saved Site Health page budget for scans that set none. Nullable with no
    // default: every existing project reads as full site, and an older writer
    // that never sets it leaves it null.
    version: 169,
    name: 'projects-site-audit-max-pages',
    statements: [
      `ALTER TABLE projects ADD COLUMN site_audit_max_pages INTEGER`,
    ],
  },
  {
    // Run admission reads a project's ten newest runs of one kind on every
    // queue; without this it sorted every run the project ever had.
    version: 170,
    name: 'runs-project-kind-created-index',
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_runs_project_kind_created ON runs(project_id, kind, created_at)`,
    ],
  },
  {
    // Competitor names detected from the project's stored answers (with their
    // evidence) and the names an operator blocked from that detection. Both
    // defaulted, so every competitor stored before reads as having none, and
    // an older writer that omits the columns still inserts.
    // `projects.competitor_auto_aliases` is the per-project detection mode;
    // every existing and new project starts in `preview` (detect and log,
    // store nothing) until an operator opts it into `apply`.
    // `projects.answer_fields_recompute` marks a recompute of the stored
    // answer fields that is owed (null: none), so a restart can resume it.
    version: 171,
    name: 'competitors-auto-aliases',
    statements: [
      `ALTER TABLE competitors ADD COLUMN auto_aliases TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE competitors ADD COLUMN blocked_aliases TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE projects ADD COLUMN competitor_auto_aliases TEXT NOT NULL DEFAULT 'preview'`,
      `ALTER TABLE projects ADD COLUMN answer_fields_recompute TEXT`,
    ],
  },
  {
    // Answer-derived names of competitors an Advanced market pins without a
    // project competitors row. A new table: no existing row changes, and an
    // older build simply never reads it.
    version: 172,
    name: 'market-competitor-names',
    statements: [
      `CREATE TABLE IF NOT EXISTS market_competitor_names (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        domain TEXT NOT NULL,
        auto_aliases TEXT NOT NULL DEFAULT '[]',
        blocked_aliases TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_market_competitor_names_project_domain ON market_competitor_names(project_id, domain)`,
    ],
  },
  {
    version: 173,
    name: 'durable-dashboard-sessions',
    statements: [
      `CREATE TABLE IF NOT EXISTS dashboard_sessions (
        token_hash TEXT PRIMARY KEY,
        api_key_id TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_dashboard_sessions_key ON dashboard_sessions(api_key_id)`,
      `CREATE INDEX IF NOT EXISTS idx_dashboard_sessions_expires ON dashboard_sessions(expires_at)`,
    ],
  },
  {
    version: 174,
    name: 'dashboard-session-credential-binding',
    statements: [
      `ALTER TABLE dashboard_sessions ADD COLUMN api_key_hash TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE dashboard_sessions ADD COLUMN password_fingerprint TEXT`,
    ],
  },
  {
    // Providers a run does not call because each keeps failing on its
    // account, frozen at queue time. Nullable with no default: every existing
    // run, and every run an older writer queues, skips none.
    version: 175,
    name: 'runs-skipped-providers',
    statements: [
      `ALTER TABLE runs ADD COLUMN skipped_providers TEXT`,
    ],
  },
  {
    // GA4's "Google organic search traffic: Landing page + query string"
    // report (Search Console link): one GA4-computed snapshot per window
    // (7d / 28d / 90d), its Total in the window table, never a row sum. The
    // sync-state columns are defaulted, so every existing row reads
    // `never-synced` and an older writer that omits them still upserts.
    // `property_id` ties the snapshot to the GA4 property it came from, so a
    // failed sync against another property never keeps it as its own.
    version: 176,
    name: 'ga-search-landing-pages',
    statements: [
      `ALTER TABLE ga_measurement_sync_state ADD COLUMN search_landing_status TEXT NOT NULL DEFAULT 'never-synced' CHECK (search_landing_status IN ('never-synced', 'ready', 'unavailable', 'error'))`,
      `ALTER TABLE ga_measurement_sync_state ADD COLUMN search_landing_error TEXT`,
      `ALTER TABLE ga_measurement_sync_state ADD COLUMN search_landing_synced_at TEXT`,
      `ALTER TABLE ga_measurement_sync_state ADD COLUMN search_landing_attempted_at TEXT`,
      `CREATE TABLE IF NOT EXISTS ga_search_landing_windows (
        id                        TEXT PRIMARY KEY,
        project_id                TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        property_id               TEXT NOT NULL,
        window_key                TEXT NOT NULL CHECK (window_key IN ('7d', '28d', '90d')),
        period_start              TEXT NOT NULL,
        period_end                TEXT NOT NULL,
        time_zone                 TEXT,
        total_clicks              INTEGER NOT NULL DEFAULT 0,
        total_impressions         INTEGER NOT NULL DEFAULT 0,
        total_ctr                 REAL CHECK (total_ctr IS NULL OR (total_ctr >= 0 AND total_ctr <= 1)),
        total_average_position    REAL,
        total_active_users        INTEGER NOT NULL DEFAULT 0,
        report_row_count          INTEGER NOT NULL DEFAULT 0,
        rows_capped               INTEGER NOT NULL DEFAULT 0,
        subject_to_thresholding   INTEGER NOT NULL DEFAULT 0,
        data_loss_from_other_row  INTEGER NOT NULL DEFAULT 0,
        synced_at                 TEXT NOT NULL,
        sync_run_id               TEXT REFERENCES runs(id) ON DELETE CASCADE,
        created_at                TEXT NOT NULL,
        CHECK (total_clicks >= 0 AND total_impressions >= 0 AND total_active_users >= 0 AND report_row_count >= 0)
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_search_landing_windows_project_window ON ga_search_landing_windows(project_id, window_key)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_search_landing_windows_run ON ga_search_landing_windows(sync_run_id)`,
      `CREATE TABLE IF NOT EXISTS ga_search_landing_pages (
        id                TEXT PRIMARY KEY,
        project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        window_key        TEXT NOT NULL CHECK (window_key IN ('7d', '28d', '90d')),
        landing_page      TEXT NOT NULL,
        clicks            INTEGER NOT NULL DEFAULT 0,
        impressions       INTEGER NOT NULL DEFAULT 0,
        ctr               REAL CHECK (ctr IS NULL OR (ctr >= 0 AND ctr <= 1)),
        average_position  REAL,
        active_users      INTEGER NOT NULL DEFAULT 0,
        synced_at         TEXT NOT NULL,
        sync_run_id       TEXT REFERENCES runs(id) ON DELETE CASCADE,
        created_at        TEXT NOT NULL,
        CHECK (clicks >= 0 AND impressions >= 0 AND active_users >= 0)
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_search_landing_pages_grain ON ga_search_landing_pages(project_id, window_key, landing_page)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_search_landing_pages_order ON ga_search_landing_pages(project_id, window_key, clicks)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_search_landing_pages_run ON ga_search_landing_pages(sync_run_id)`,
    ],
  },
  {
    // The failing set the last DELIVERED health alert reported. A pass that
    // only clears checks now sends nothing, so the stored signature moves on
    // without the operator hearing about it; the next alert reads this to say
    // what cleared since the one they last saw, and an alert no webhook
    // accepted is sent again. Nullable with no default: existing rows, and
    // rows an older writer keeps updating, read as "no alert on record" and
    // fall back to the previous pass.
    version: 177,
    name: 'doctor-health-notified-signature',
    statements: [
      `ALTER TABLE doctor_health_state ADD COLUMN notified_signature TEXT`,
    ],
  },
  {
    // The last pass's failing set with check ids (`status:code:id`). A check
    // changes its code when its severity changes, so without the id a check
    // easing from fail to warn read as one entry cleared and another gained,
    // and paged. It sits beside `failing_signature` instead of changing that
    // column's format: an older binary compares it as a string, and would page
    // every degraded project after a rollback. Nullable with no default: rows
    // without it are compared by code for one pass.
    version: 178,
    name: 'doctor-health-failing-checks',
    statements: [
      `ALTER TABLE doctor_health_state ADD COLUMN failing_checks TEXT`,
    ],
  },
  {
    // Delivery debt is separate from the last delivered clearance baseline:
    // a check can clear quietly and recur with a code that baseline knows.
    // NULL preserves existing rows without inventing an undelivered alert.
    version: 179,
    name: 'doctor-health-pending-signature',
    statements: [
      `ALTER TABLE doctor_health_state ADD COLUMN pending_signature TEXT`,
    ],
  },
  {
    version: 180,
    name: 'site-crawl-issue-evidence',
    statements: [
      `ALTER TABLE site_crawl_snapshots ADD COLUMN issue_evidence TEXT`,
    ],
  },
  {
    // The urgent problems a health.urgent subscriber was last told about. NULL
    // on every existing row: nothing has been sent, so a problem already open
    // when this ships is reported once to a webhook that subscribes.
    version: 181,
    name: 'doctor-health-urgent-notified',
    statements: [
      `ALTER TABLE doctor_health_state ADD COLUMN urgent_notified TEXT`,
    ],
  },
  {
    // The same record for the website liveness loop, which keeps its own row.
    version: 182,
    name: 'site-liveness-urgent-notified-at',
    statements: [
      `ALTER TABLE site_liveness_state ADD COLUMN urgent_notified_at TEXT`,
    ],
  },
  {
    version: 183,
    name: 'urgent-health-recipient-receipts',
    statements: [
      `ALTER TABLE doctor_health_state ADD COLUMN urgent_receipts TEXT`,
      `ALTER TABLE site_liveness_state ADD COLUMN urgent_receipts TEXT`,
    ],
  },
  {
    // Pages an engine's searches listed or opened for a Research answer. NULL
    // on every existing row and for engines that do not report retrievals.
    version: 184,
    name: 'research-retrieved-sources',
    statements: [
      `ALTER TABLE research_run_queries ADD COLUMN retrieved_sources TEXT`,
    ],
  },
  {
    // Sentiment's identity verdicts as they bear on mentions: a Simple answer's
    // `wrong-subject` verdict, and the Advanced Properties judged wrong-subject.
    // NULL on every existing row; the local server fills them from stored
    // sentiment results once on startup (`sentiment-mention-identity`).
    version: 185,
    name: 'snapshot-sentiment-mention-identity',
    statements: [
      `ALTER TABLE query_snapshots ADD COLUMN mention_identity TEXT`,
      `ALTER TABLE query_snapshots ADD COLUMN wrong_subject_target_keys TEXT`,
    ],
  },
  {
    // Vendor-neutral answer evidence from hosted web-search answer services.
    // NULL on every existing row and for every other engine: no evidence was
    // recorded, which never reads as "no sources".
    version: 186,
    name: 'answer-service-evidence',
    statements: [
      `ALTER TABLE query_snapshots ADD COLUMN answer_evidence TEXT`,
      `ALTER TABLE research_run_queries ADD COLUMN answer_evidence TEXT`,
    ],
  },
  {
    // The upstream job a `waiting-upstream` research query waits on, so a job
    // executor can find and resume it by id instead of submitting it again.
    // NULL on every existing row and for every query not waiting on a job.
    version: 187,
    name: 'research-upstream-job-id',
    statements: [
      `ALTER TABLE research_run_queries ADD COLUMN upstream_job_id TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_research_run_queries_upstream_job ON research_run_queries(upstream_job_id) WHERE upstream_job_id IS NOT NULL`,
    ],
  },
  {
    // The GA4 overview: the rest of GA4's daily figures beside the ones already
    // stored, and GA4's own totals for each window and the period before it.
    // Every new figure is NULL on existing rows: they were synced before the
    // metric was requested, and a 0 would read as a measured day with no views.
    version: 188,
    name: 'ga-overview-metrics',
    statements: [
      `ALTER TABLE ga_daily_totals ADD COLUMN active_users INTEGER`,
      `ALTER TABLE ga_daily_totals ADD COLUMN organic_sessions INTEGER`,
      `ALTER TABLE ga_daily_totals ADD COLUMN views INTEGER`,
      `ALTER TABLE ga_daily_totals ADD COLUMN event_count INTEGER`,
      `ALTER TABLE ga_daily_totals ADD COLUMN key_events REAL`,
      `ALTER TABLE ga_daily_totals ADD COLUMN engagement_seconds REAL`,
      `ALTER TABLE ga_daily_totals ADD COLUMN bounce_rate REAL`,
      `CREATE TABLE IF NOT EXISTS ga_window_metrics (
        id                 TEXT PRIMARY KEY,
        project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        window_key         TEXT NOT NULL,
        period             TEXT NOT NULL,
        start_date         TEXT NOT NULL,
        end_date           TEXT NOT NULL,
        active_users       INTEGER,
        new_users          INTEGER,
        total_users        INTEGER,
        sessions           INTEGER,
        organic_sessions   INTEGER,
        views              INTEGER,
        event_count        INTEGER,
        key_events         REAL,
        engagement_rate    REAL,
        bounce_rate        REAL,
        engagement_seconds REAL,
        synced_at          TEXT NOT NULL,
        sync_run_id        TEXT REFERENCES runs(id) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_window_metrics_unique ON ga_window_metrics(project_id, window_key, period)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_window_metrics_run ON ga_window_metrics(sync_run_id)`,
    ],
  },
  {
    // Durable review-webhook delivery: one row per review event and configured
    // destination, so a receiver that failed keeps its debt after another one
    // succeeded. Empty on upgrade: no historical backfill, nothing activated.
    version: 189,
    name: 'durable-review-webhook-deliveries',
    statements: [
      `CREATE TABLE IF NOT EXISTS review_webhook_deliveries (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
        event_id        TEXT NOT NULL,
        target_digest   TEXT NOT NULL,
        payload         TEXT NOT NULL,
        state           TEXT NOT NULL DEFAULT 'pending',
        attempts        INTEGER NOT NULL DEFAULT 0,
        attempted_at    TEXT,
        retry_at        TEXT,
        delivered_at    TEXT,
        created_at      TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_review_webhook_delivery ON review_webhook_deliveries(project_id, notification_id, event_id)`,
      `CREATE INDEX IF NOT EXISTS idx_review_webhook_deliveries_due ON review_webhook_deliveries(state, retry_at)`,
    ],
  },
  {
    version: 190,
    name: 'seo-durable-sync',
    statements: [
      `CREATE TABLE IF NOT EXISTS seo_profiles (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, id TEXT NOT NULL, revision INTEGER NOT NULL, input TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(project_id,id))`,
      `CREATE TABLE IF NOT EXISTS seo_jobs (id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id) ON DELETE SET NULL, project_key TEXT NOT NULL, run_id TEXT REFERENCES runs(id) ON DELETE SET NULL, profile_id TEXT NOT NULL, profile_revision INTEGER NOT NULL, profile TEXT NOT NULL, scope_snapshot TEXT NOT NULL, request_hash TEXT NOT NULL, idempotency_key TEXT NOT NULL, principal_id TEXT NOT NULL, connection_id TEXT NOT NULL, account_key TEXT NOT NULL, buckets TEXT NOT NULL, status TEXT NOT NULL, cancel_requested INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, error TEXT)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_seo_jobs_idempotency ON seo_jobs(project_key,idempotency_key)`,
      `CREATE INDEX IF NOT EXISTS idx_seo_jobs_project ON seo_jobs(project_id,created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_seo_jobs_run ON seo_jobs(run_id)`,
      `CREATE INDEX IF NOT EXISTS idx_seo_jobs_status ON seo_jobs(status)`,
      `CREATE TABLE IF NOT EXISTS seo_tasks (id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES seo_jobs(id), request TEXT NOT NULL, status TEXT NOT NULL, lease_owner TEXT, lease_until TEXT, catalog_revision TEXT NOT NULL, collection_outcome TEXT, reserved_micros INTEGER NOT NULL, actual_micros INTEGER, receipts TEXT NOT NULL DEFAULT '[]', results TEXT NOT NULL, reconciliation TEXT, started_at TEXT, finished_at TEXT, error TEXT)`,
      `CREATE INDEX IF NOT EXISTS idx_seo_tasks_job ON seo_tasks(job_id)`,
      `CREATE TABLE IF NOT EXISTS seo_budgets (scope TEXT NOT NULL, period TEXT NOT NULL, reserved_micros INTEGER NOT NULL DEFAULT 0, spent_micros INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(scope,period))`,
    ],
  },
  {
    version: 191,
    name: 'seo-intent-replay-lookup',
    statements: [
      `CREATE INDEX IF NOT EXISTS idx_seo_jobs_intent ON seo_jobs(project_key,request_hash)`,
    ],
  },
  {
    // AI visitor journeys: visitors who arrived from an AI engine, their
    // visits within 30 days after an AI visit, and those visits'
    // requests. Visitor keys are keyed hashes; no IP is stored. New tables
    // only, so every existing row and query is unchanged.
    version: 192,
    name: 'ai-visitor-journeys',
    statements: [
      `CREATE TABLE IF NOT EXISTS journey_visitors (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        visitor_key TEXT NOT NULL,
        key_basis TEXT NOT NULL,
        user_agent TEXT,
        first_ai_at TEXT NOT NULL,
        first_ai_engine TEXT NOT NULL,
        last_ai_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        capped_days TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (project_id, visitor_key)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_journey_visitors_project_first_ai ON journey_visitors(project_id, first_ai_at)`,
      `CREATE INDEX IF NOT EXISTS idx_journey_visitors_last_seen ON journey_visitors(last_seen_at)`,
      `CREATE TABLE IF NOT EXISTS journey_visits (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        visitor_key TEXT NOT NULL,
        source_id TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        started_at TEXT NOT NULL,
        ended_at TEXT NOT NULL,
        entry_class TEXT NOT NULL,
        entry_name TEXT,
        entry_host TEXT,
        paid INTEGER NOT NULL DEFAULT 0,
        landing_path TEXT NOT NULL,
        request_count INTEGER NOT NULL,
        page_count INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_journey_visits_visitor ON journey_visits(project_id, visitor_key, started_at)`,
      `CREATE INDEX IF NOT EXISTS idx_journey_visits_project_started ON journey_visits(project_id, started_at)`,
      `CREATE INDEX IF NOT EXISTS idx_journey_visits_ended ON journey_visits(ended_at)`,
      `CREATE TABLE IF NOT EXISTS journey_events (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        visit_id TEXT NOT NULL REFERENCES journey_visits(id) ON DELETE CASCADE,
        source_id TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        source_event_id TEXT NOT NULL,
        ts TEXT NOT NULL,
        method TEXT,
        path TEXT NOT NULL,
        status INTEGER,
        kind TEXT NOT NULL,
        ai_touch INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_journey_events_source_event ON journey_events(project_id, source_id, source_event_id)`,
      `CREATE INDEX IF NOT EXISTS idx_journey_events_visit_ts ON journey_events(visit_id, ts)`,
      `CREATE INDEX IF NOT EXISTS idx_journey_events_ts ON journey_events(ts)`,
    ],
  },
  {
    // What a sync run did and why it stopped (a Cloudflare Queue drain's
    // counts and stop reason). Nullable with no default: every existing run,
    // and every run an older writer finishes, records none.
    version: 193,
    name: 'runs-sync-summary',
    statements: [
      `ALTER TABLE runs ADD COLUMN sync_summary TEXT`,
    ],
  },
  {
    // Which GA4 events a lead sync counted (configured lead events plus the
    // property's key events) and the last key-event read. Nullable with no
    // default: until a sync records them, the configured events are the set.
    version: 194,
    name: 'ga-lead-key-events',
    statements: [
      `ALTER TABLE ga_measurement_sync_state ADD COLUMN lead_event_names TEXT`,
      `ALTER TABLE ga_measurement_sync_state ADD COLUMN key_event_names TEXT`,
      `ALTER TABLE ga_measurement_sync_state ADD COLUMN key_events_error TEXT`,
    ],
  },
  {
    // A market-rankings search that hit a search-engine error is sent once
    // more at the end of its refresh, as a new task that points at the first
    // attempt. Nullable with no default: existing tasks and every task an
    // older writer adds are first attempts.
    version: 195,
    name: 'seo-task-retry',
    statements: [
      `ALTER TABLE seo_tasks ADD COLUMN retry_of TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_seo_tasks_retry ON seo_tasks(retry_of)`,
    ],
  },
  {
    // When a schedule last turned on, so a schedule enabled long after it was
    // created is graded from that point. Nullable with no default: existing
    // rows read as enabled since creation, and an older writer leaves it null.
    version: 196,
    name: 'schedules-enabled-at',
    statements: [
      `ALTER TABLE schedules ADD COLUMN enabled_at TEXT`,
    ],
  },
  {
    // The page a crawled address is a URL version of: a parameter copy whose
    // canonical names the same path, which the audit no longer scores.
    // Nullable with no default and no backfill: a scan published before this
    // scored every address, so its rows truthfully read as pages.
    version: 197,
    name: 'site-crawl-url-versions',
    statements: [
      `ALTER TABLE site_crawl_pages ADD COLUMN url_version_of TEXT`,
    ],
  },
  {
    // URL versions a crawl skipped without fetching, once their parameter
    // pattern proved to make copies. They have no page rows, so the count
    // lives on the attempt. 0 for earlier scans, which fetched every address.
    version: 198,
    name: 'site-crawl-url-versions-skipped',
    statements: [
      `ALTER TABLE site_crawl_attempts ADD COLUMN url_versions_skipped INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 199,
    name: 'oauth-authorization-grants',
    statements: [
      `CREATE TABLE IF NOT EXISTS oauth_grants (
        id TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        resource TEXT,
        scope TEXT,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_oauth_grants_client ON oauth_grants(client_id)`,
      `CREATE INDEX IF NOT EXISTS idx_oauth_grants_user ON oauth_grants(user_id)`,
      `ALTER TABLE oauth_tokens ADD COLUMN grant_id TEXT REFERENCES oauth_grants(id) ON DELETE CASCADE`,
      `ALTER TABLE api_keys ADD COLUMN delegated_oauth_grant_id TEXT REFERENCES oauth_grants(id) ON DELETE CASCADE`,
      `CREATE INDEX IF NOT EXISTS idx_oauth_tokens_grant ON oauth_tokens(grant_id)`,
      `CREATE INDEX IF NOT EXISTS idx_api_keys_oauth_grant ON api_keys(delegated_oauth_grant_id)`,
      // Credentials whose account or client was removed with foreign keys off
      // are already unusable. Drop them before enforcing the new grant FKs.
      `DELETE FROM oauth_tokens WHERE NOT EXISTS (SELECT 1 FROM oauth_clients WHERE id = oauth_tokens.client_id)
         OR NOT EXISTS (SELECT 1 FROM users WHERE id = oauth_tokens.user_id)`,
      // Historical rotations carry no lineage. Preserve access while grouping
      // only the same client, person, audience and consented scope for revocation.
      `INSERT OR IGNORE INTO oauth_grants (id, client_id, user_id, resource, scope, created_at)
       SELECT 'legacy:' || MIN(token_hash), client_id, user_id, resource, scope, MIN(created_at)
       FROM oauth_tokens WHERE grant_id IS NULL
         AND EXISTS (SELECT 1 FROM oauth_clients WHERE id = oauth_tokens.client_id)
         AND EXISTS (SELECT 1 FROM users WHERE id = oauth_tokens.user_id)
       GROUP BY client_id, user_id, resource, scope`,
      `UPDATE oauth_tokens SET grant_id = (
         SELECT id FROM oauth_grants g
         WHERE g.id LIKE 'legacy:%' AND g.client_id = oauth_tokens.client_id
           AND g.user_id = oauth_tokens.user_id AND g.resource IS oauth_tokens.resource AND g.scope IS oauth_tokens.scope
       ) WHERE grant_id IS NULL`,
      // Old MCP keys lack a grant link and cannot be assigned safely. Match
      // the bound constructor and the older reserved namespace without user
      // linkage. A manually named key in that namespace also requires reissue.
      `DELETE FROM dashboard_sessions WHERE api_key_id IN (
         SELECT id FROM api_keys WHERE (delegated_user_id IS NOT NULL AND name = 'mcp-session:' || delegated_user_id)
           OR (delegated_user_id IS NULL AND name GLOB 'mcp-session:*')
       )`,
      `UPDATE api_keys SET revoked_at = COALESCE(revoked_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       WHERE (delegated_user_id IS NOT NULL AND name = 'mcp-session:' || delegated_user_id)
         OR (delegated_user_id IS NULL AND name GLOB 'mcp-session:*')`,
    ],
  },
  {
    // The traffic-classification backfill stored reclassified AI user-fetch
    // samples as the wire kind 'ai-user-fetch' instead of the stored
    // 'ai_user_fetch', so sample reads never returned them. A no-op once fixed.
    version: 200,
    name: 'raw-event-samples-user-fetch-event-type',
    statements: [
      `UPDATE raw_event_samples SET event_type = 'ai_user_fetch' WHERE event_type = 'ai-user-fetch'`,
    ],
  },
  {
    version: 201,
    name: 'unrecognized-agent-events-hourly',
    statements: [
      `CREATE TABLE IF NOT EXISTS unrecognized_agent_events_hourly (
        project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_id           TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        ts_hour             TEXT NOT NULL,
        agent_name          TEXT NOT NULL,
        hits                INTEGER NOT NULL DEFAULT 0,
        sampled_user_agent  TEXT,
        sampled_path        TEXT,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        PRIMARY KEY (project_id, source_id, ts_hour, agent_name)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_unrecognized_agent_hourly_project_ts ON unrecognized_agent_events_hourly(project_id, ts_hour)`,
      `CREATE INDEX IF NOT EXISTS idx_unrecognized_agent_hourly_project_name ON unrecognized_agent_events_hourly(project_id, agent_name)`,
    ],
  },
  {
    version: 202,
    name: 'unrecognized-agent-notify-state',
    statements: [
      `CREATE TABLE IF NOT EXISTS unrecognized_agent_notify_state (
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        agent_name   TEXT NOT NULL,
        state        TEXT NOT NULL,
        recorded_at  TEXT NOT NULL,
        PRIMARY KEY (project_id, agent_name)
      )`,
    ],
  },
  {
    version: 203,
    name: 'agent-journeys-and-agent-trust',
    statements: [
      `CREATE TABLE IF NOT EXISTS agent_journey_events (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_id TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        source_event_id TEXT NOT NULL,
        ts TEXT NOT NULL,
        correlation_key TEXT NOT NULL,
        correlation_basis TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        operator TEXT NOT NULL,
        product TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        verification_manifest TEXT,
        trust TEXT NOT NULL,
        trust_reasons TEXT NOT NULL,
        host TEXT,
        path TEXT NOT NULL,
        method TEXT,
        status INTEGER,
        latency_ms REAL,
        created_at TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_journey_events_source_event ON agent_journey_events(project_id, source_id, source_event_id)`,
      `CREATE INDEX IF NOT EXISTS idx_agent_journey_events_project_ts ON agent_journey_events(project_id, ts)`,
      `CREATE INDEX IF NOT EXISTS idx_agent_journey_events_correlation ON agent_journey_events(project_id, source_id, correlation_key, ts)`,
      `CREATE INDEX IF NOT EXISTS idx_agent_journey_events_ts ON agent_journey_events(ts)`,
      `CREATE TABLE IF NOT EXISTS agent_journey_capture_days (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_id TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        day TEXT NOT NULL,
        stored_events INTEGER NOT NULL DEFAULT 0,
        capped INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(project_id, source_id, day)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_agent_journey_capture_days_day ON agent_journey_capture_days(day)`,
      `CREATE TABLE IF NOT EXISTS ai_user_fetch_likely_fake_hourly (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_id TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        ts_hour TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        operator TEXT NOT NULL,
        reason TEXT NOT NULL,
        hits INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(project_id, source_id, ts_hour, bot_id, reason)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ai_user_fetch_likely_fake_project_ts ON ai_user_fetch_likely_fake_hourly(project_id, ts_hour)`,
      `CREATE INDEX IF NOT EXISTS idx_ai_user_fetch_likely_fake_source_ts ON ai_user_fetch_likely_fake_hourly(source_id, ts_hour)`,
    ],
  },
  {
    version: 204,
    name: 'traffic-reclassification-state',
    statements: [
      `CREATE TABLE IF NOT EXISTS traffic_reclassification_state (
        id            TEXT PRIMARY KEY,
        fingerprint   TEXT NOT NULL,
        completed_at  TEXT NOT NULL,
        result_json   TEXT
      )`,
    ],
  },
  {
    version: 205,
    name: 'agent-scanner-clients',
    statements: [
      `CREATE TABLE IF NOT EXISTS agent_scanner_clients (
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_id       TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        client_key      TEXT NOT NULL,
        first_probe_at  TEXT NOT NULL,
        last_probe_at   TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        PRIMARY KEY (project_id, source_id, client_key)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_agent_scanner_clients_source_last ON agent_scanner_clients(source_id, last_probe_at)`,
    ],
  },
  {
    version: 206,
    name: 'journey-visitor-aliases',
    statements: [
      `CREATE TABLE IF NOT EXISTS journey_visitor_aliases (
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        alias_key    TEXT NOT NULL,
        visitor_key  TEXT NOT NULL,
        created_at   TEXT NOT NULL,
        PRIMARY KEY (project_id, alias_key)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_journey_visitor_aliases_visitor ON journey_visitor_aliases(project_id, visitor_key)`,
    ],
  },
  {
    version: 207,
    name: 'ai-referral-visitors',
    statements: [
      `CREATE TABLE IF NOT EXISTS ai_referral_visitors (
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_id        TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        visitor_key      TEXT NOT NULL,
        arrivals         TEXT NOT NULL DEFAULT '[]',
        last_arrival_at  TEXT NOT NULL,
        updated_at       TEXT NOT NULL,
        PRIMARY KEY (project_id, source_id, visitor_key)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ai_referral_visitors_source_last ON ai_referral_visitors(source_id, last_arrival_at)`,
    ],
  },
  {
    version: 208,
    name: 'bing-full-api-reads',
    statements: [
      `CREATE TABLE IF NOT EXISTS bing_traffic_daily (
        id           TEXT PRIMARY KEY,
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        date         TEXT NOT NULL,
        clicks       INTEGER NOT NULL,
        impressions  INTEGER NOT NULL,
        sync_run_id  TEXT REFERENCES runs(id) ON DELETE SET NULL,
        synced_at    TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_bing_traffic_daily_project_date ON bing_traffic_daily(project_id, date)`,
      `CREATE TABLE IF NOT EXISTS bing_query_stats (
        id                       TEXT PRIMARY KEY,
        project_id               TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        date                     TEXT NOT NULL,
        query                    TEXT NOT NULL,
        clicks                   INTEGER NOT NULL,
        impressions              INTEGER NOT NULL,
        avg_click_position       REAL,
        avg_impression_position  REAL,
        sync_run_id              TEXT REFERENCES runs(id) ON DELETE SET NULL,
        synced_at                TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_bing_query_stats_project_date_query ON bing_query_stats(project_id, date, query)`,
      `CREATE INDEX IF NOT EXISTS idx_bing_query_stats_project_query ON bing_query_stats(project_id, query)`,
      `CREATE TABLE IF NOT EXISTS bing_page_stats (
        id                       TEXT PRIMARY KEY,
        project_id               TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        date                     TEXT NOT NULL,
        page                     TEXT NOT NULL,
        clicks                   INTEGER NOT NULL,
        impressions              INTEGER NOT NULL,
        avg_click_position       REAL,
        avg_impression_position  REAL,
        sync_run_id              TEXT REFERENCES runs(id) ON DELETE SET NULL,
        synced_at                TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_bing_page_stats_project_date_page ON bing_page_stats(project_id, date, page)`,
      `CREATE INDEX IF NOT EXISTS idx_bing_page_stats_project_page ON bing_page_stats(project_id, page)`,
      `CREATE TABLE IF NOT EXISTS bing_crawl_stats (
        id                     TEXT PRIMARY KEY,
        project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        date                   TEXT NOT NULL,
        crawled_pages          INTEGER NOT NULL DEFAULT 0,
        in_index               INTEGER NOT NULL DEFAULT 0,
        crawl_errors           INTEGER NOT NULL DEFAULT 0,
        in_links               INTEGER NOT NULL DEFAULT 0,
        code_2xx               INTEGER NOT NULL DEFAULT 0,
        code_301               INTEGER NOT NULL DEFAULT 0,
        code_302               INTEGER NOT NULL DEFAULT 0,
        code_4xx               INTEGER NOT NULL DEFAULT 0,
        code_5xx               INTEGER NOT NULL DEFAULT 0,
        all_other_codes        INTEGER NOT NULL DEFAULT 0,
        blocked_by_robots_txt  INTEGER NOT NULL DEFAULT 0,
        connection_timeout     INTEGER NOT NULL DEFAULT 0,
        contains_malware       INTEGER NOT NULL DEFAULT 0,
        dns_failures           INTEGER NOT NULL DEFAULT 0,
        sync_run_id            TEXT REFERENCES runs(id) ON DELETE SET NULL,
        synced_at              TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_bing_crawl_stats_project_date ON bing_crawl_stats(project_id, date)`,
      `CREATE TABLE IF NOT EXISTS bing_sitemaps (
        id               TEXT PRIMARY KEY,
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        url              TEXT NOT NULL,
        parent_url       TEXT,
        type             TEXT NOT NULL,
        status           TEXT NOT NULL,
        url_count        INTEGER NOT NULL DEFAULT 0,
        file_size        INTEGER NOT NULL DEFAULT 0,
        compressed       INTEGER NOT NULL DEFAULT 0,
        submitted_at     TEXT,
        last_crawled_at  TEXT,
        sync_run_id      TEXT REFERENCES runs(id) ON DELETE SET NULL,
        synced_at        TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_bing_sitemaps_project_url ON bing_sitemaps(project_id, url)`,
      `CREATE TABLE IF NOT EXISTS bing_site_snapshots (
        id           TEXT PRIMARY KEY,
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind         TEXT NOT NULL,
        status       TEXT NOT NULL,
        payload      TEXT,
        error        TEXT,
        sync_run_id  TEXT REFERENCES runs(id) ON DELETE SET NULL,
        synced_at    TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_bing_site_snapshots_project_kind ON bing_site_snapshots(project_id, kind)`,
      `CREATE TABLE IF NOT EXISTS bing_keyword_demand (
        id                 TEXT PRIMARY KEY,
        project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        query              TEXT NOT NULL,
        country            TEXT NOT NULL,
        language           TEXT NOT NULL,
        date               TEXT NOT NULL,
        impressions        INTEGER NOT NULL,
        broad_impressions  INTEGER NOT NULL,
        sync_run_id        TEXT REFERENCES runs(id) ON DELETE SET NULL,
        synced_at          TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_bing_keyword_demand_unique ON bing_keyword_demand(project_id, query, country, language, date)`,
      `CREATE INDEX IF NOT EXISTS idx_bing_keyword_demand_project_synced ON bing_keyword_demand(project_id, synced_at)`,
    ],
  },
  {
    version: 209,
    name: 'gsc-sitemaps-and-list-syncs',
    statements: [
      `CREATE TABLE IF NOT EXISTS gsc_sitemaps (
        id                  TEXT PRIMARY KEY,
        project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        url                 TEXT NOT NULL,
        parent_url          TEXT,
        is_index            INTEGER NOT NULL DEFAULT 0,
        is_pending          INTEGER NOT NULL DEFAULT 0,
        type                TEXT,
        url_count           INTEGER,
        warnings            INTEGER,
        errors              INTEGER,
        submitted_at        TEXT,
        last_downloaded_at  TEXT,
        sync_run_id         TEXT REFERENCES runs(id) ON DELETE SET NULL,
        synced_at           TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_gsc_sitemaps_project_url ON gsc_sitemaps(project_id, url)`,
      `CREATE TABLE IF NOT EXISTS sitemap_list_syncs (
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        engine       TEXT NOT NULL,
        synced_at    TEXT NOT NULL,
        sync_run_id  TEXT REFERENCES runs(id) ON DELETE SET NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_sitemap_list_syncs_project_engine ON sitemap_list_syncs(project_id, engine)`,
    ],
  },
  {
    version: 210,
    name: 'schedule-site-audit-checks',
    // A site-audit schedule's scan checks (dead links, location, agent checks).
    // Null keeps the defaults, so existing schedules scan exactly as before.
    statements: [
      `ALTER TABLE schedules ADD COLUMN site_audit_checks TEXT`,
    ],
  },
  {
    version: 211,
    name: 'ai-referral-older-count-until',
    // v207 began counting each AI-referral arrival once per visit. Hours a
    // source wrote before it also counted the visitor's later requests and
    // cannot be recounted, so stamp when that older count ended, for sources
    // that hold such rows. A fresh install holds none and stamps nothing.
    statements: [
      `ALTER TABLE traffic_sources ADD COLUMN ai_referral_older_count_until TEXT`,
      `UPDATE traffic_sources
        SET ai_referral_older_count_until = (
          SELECT strftime('%Y-%m-%dT%H:%M:%fZ', applied_at) FROM _migrations WHERE version = 207
        )
        WHERE EXISTS (
          SELECT 1 FROM ai_referral_events_hourly r
          WHERE r.source_id = traffic_sources.id
            AND r.created_at < (SELECT strftime('%Y-%m-%dT%H:%M:%fZ', applied_at) FROM _migrations WHERE version = 207)
        )`,
    ],
  },
  {
    version: 212,
    name: 'ga-sync-coverage',
    statements: [
      `CREATE TABLE IF NOT EXISTS ga_sync_coverage (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        component TEXT NOT NULL,
        sync_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        property_id TEXT NOT NULL,
        definition TEXT NOT NULL,
        settled INTEGER NOT NULL,
        synced_at TEXT NOT NULL,
        PRIMARY KEY (project_id, component, date)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_ga_sync_coverage_run ON ga_sync_coverage(sync_run_id)`,
    ],
  },
  {
    version: 213,
    name: 'ga-search-landing-180-day-windows',
    // The two tables reference projects/runs, not each other. Rebuilding them
    // keeps foreign keys enabled and preserves the original sync provenance.
    // Add the nullable definition first so replay copies it without erasing it.
    statements: [
      `ALTER TABLE ga_search_landing_windows ADD COLUMN report_definition TEXT`,
      `DROP TABLE IF EXISTS ga_search_landing_windows_v213`,
      `CREATE TABLE ga_search_landing_windows_v213 (
        id                        TEXT PRIMARY KEY,
        project_id                TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        property_id               TEXT NOT NULL,
        window_key                TEXT NOT NULL CHECK (window_key IN ('7d', '28d', '90d', '180d')),
        period_start              TEXT NOT NULL,
        period_end                TEXT NOT NULL,
        time_zone                 TEXT,
        report_definition         TEXT,
        total_clicks              INTEGER NOT NULL DEFAULT 0,
        total_impressions         INTEGER NOT NULL DEFAULT 0,
        total_ctr                 REAL CHECK (total_ctr IS NULL OR (total_ctr >= 0 AND total_ctr <= 1)),
        total_average_position    REAL,
        total_active_users        INTEGER NOT NULL DEFAULT 0,
        report_row_count          INTEGER NOT NULL DEFAULT 0,
        rows_capped               INTEGER NOT NULL DEFAULT 0,
        subject_to_thresholding   INTEGER NOT NULL DEFAULT 0,
        data_loss_from_other_row  INTEGER NOT NULL DEFAULT 0,
        synced_at                 TEXT NOT NULL,
        sync_run_id               TEXT REFERENCES runs(id) ON DELETE CASCADE,
        created_at                TEXT NOT NULL,
        CHECK (total_clicks >= 0 AND total_impressions >= 0 AND total_active_users >= 0 AND report_row_count >= 0)
      )`,
      `INSERT INTO ga_search_landing_windows_v213 (
        id, project_id, property_id, window_key, period_start, period_end,
        time_zone, report_definition, total_clicks, total_impressions, total_ctr,
        total_average_position, total_active_users, report_row_count, rows_capped,
        subject_to_thresholding, data_loss_from_other_row, synced_at, sync_run_id, created_at
      ) SELECT
        id, project_id, property_id, window_key, period_start, period_end,
        time_zone, report_definition, total_clicks, total_impressions, total_ctr,
        total_average_position, total_active_users, report_row_count, rows_capped,
        subject_to_thresholding, data_loss_from_other_row, synced_at, sync_run_id, created_at
      FROM ga_search_landing_windows`,
      `DROP TABLE ga_search_landing_windows`,
      `ALTER TABLE ga_search_landing_windows_v213 RENAME TO ga_search_landing_windows`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_search_landing_windows_project_window ON ga_search_landing_windows(project_id, window_key)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_search_landing_windows_run ON ga_search_landing_windows(sync_run_id)`,
      `DROP TABLE IF EXISTS ga_search_landing_pages_v213`,
      `CREATE TABLE ga_search_landing_pages_v213 (
        id                TEXT PRIMARY KEY,
        project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        window_key        TEXT NOT NULL CHECK (window_key IN ('7d', '28d', '90d', '180d')),
        landing_page      TEXT NOT NULL,
        clicks            INTEGER NOT NULL DEFAULT 0,
        impressions       INTEGER NOT NULL DEFAULT 0,
        ctr               REAL CHECK (ctr IS NULL OR (ctr >= 0 AND ctr <= 1)),
        average_position  REAL,
        active_users      INTEGER NOT NULL DEFAULT 0,
        synced_at         TEXT NOT NULL,
        sync_run_id       TEXT REFERENCES runs(id) ON DELETE CASCADE,
        created_at        TEXT NOT NULL,
        CHECK (clicks >= 0 AND impressions >= 0 AND active_users >= 0)
      )`,
      `INSERT INTO ga_search_landing_pages_v213 (
        id, project_id, window_key, landing_page, clicks, impressions, ctr,
        average_position, active_users, synced_at, sync_run_id, created_at
      ) SELECT
        id, project_id, window_key, landing_page, clicks, impressions, ctr,
        average_position, active_users, synced_at, sync_run_id, created_at
      FROM ga_search_landing_pages`,
      `DROP TABLE ga_search_landing_pages`,
      `ALTER TABLE ga_search_landing_pages_v213 RENAME TO ga_search_landing_pages`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_search_landing_pages_grain ON ga_search_landing_pages(project_id, window_key, landing_page)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_search_landing_pages_order ON ga_search_landing_pages(project_id, window_key, clicks)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_search_landing_pages_run ON ga_search_landing_pages(sync_run_id)`,
    ],
  },
  {
    version: 214,
    name: 'site-health-notify-state',
    // What the site-health.issue.new webhook already reported, one row per
    // project. No backfill: a project without a row reports what its next
    // audit finds, once.
    statements: [
      `CREATE TABLE IF NOT EXISTS site_health_notify_state (
        project_id     TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        reported_keys  TEXT NOT NULL DEFAULT '[]',
        run_id         TEXT NOT NULL,
        updated_at     TEXT NOT NULL,
        notified_at    TEXT
      )`,
    ],
  },
  {
    version: 215,
    name: 'provider-connection-tests',
    // One row per connection: the latest test result and a keyed hash of the
    // registration it checked. No status CHECK, so a status a later release
    // adds needs no table rebuild; readers validate rows against the contract.
    statements: [
      `CREATE TABLE IF NOT EXISTS provider_connection_tests (
        provider     TEXT PRIMARY KEY NOT NULL,
        fingerprint  TEXT NOT NULL,
        status       TEXT NOT NULL,
        message      TEXT NOT NULL,
        model        TEXT,
        checked_at   TEXT NOT NULL,
        duration_ms  INTEGER NOT NULL
      )`,
    ],
  },
  {
    version: 216,
    name: 'run-provider-failures',
    // A running sweep's failures so far, so a reader sees them before the run
    // ends. Nullable: existing runs have none to report.
    statements: [
      `ALTER TABLE runs ADD COLUMN provider_failures TEXT`,
    ],
  },
  {
    version: 217,
    name: 'run-planned-answers',
    // The answers a sweep set out to collect, written when it starts, so a
    // reader can show progress without remembering the launch. Nullable:
    // existing runs never recorded one.
    statements: [
      `ALTER TABLE runs ADD COLUMN planned_answers INTEGER`,
    ],
  },
  {
    version: 218,
    name: 'site-health-notify-state-repair',
    // v214 again. Before this release merged the one that shipped v214, its
    // provider-connection-tests, run-provider-failures and run-planned-answers
    // migrations were numbered 214-216 (now 215-217). A database that applied
    // them under those numbers skipped v214, since only versions above the
    // highest applied one run. Everywhere else the table exists: a no-op.
    statements: [
      `CREATE TABLE IF NOT EXISTS site_health_notify_state (
        project_id     TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        reported_keys  TEXT NOT NULL DEFAULT '[]',
        run_id         TEXT NOT NULL,
        updated_at     TEXT NOT NULL,
        notified_at    TEXT
      )`,
    ],
  },
  {
    version: 219,
    name: 'site-audit-owned-sites',
    // Agent Readiness scans of more than one owned site. The saved list
    // defaults to empty, so every project keeps scanning its main domain only.
    // A page row's `site` is null on the main domain, which is every row
    // written before, and the bare host on another site. A snapshot's `sites`
    // is null for every scan made before: it covered the main domain only.
    statements: [
      `ALTER TABLE projects ADD COLUMN site_audit_domains TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE site_crawl_pages ADD COLUMN site TEXT`,
      `ALTER TABLE site_crawl_snapshots ADD COLUMN sites TEXT`,
      `CREATE INDEX IF NOT EXISTS idx_site_crawl_pages_site ON site_crawl_pages(project_id, run_id, attempt_id, site, path)`,
    ],
  },
  {
    version: 220,
    name: 'chatgpt-sign-in',
    // Sign in with ChatGPT: linked identities, email invitations, each
    // person's plan grant for their own Aero turns, and in-flight sign-ins.
    // Additive only. Accounts created through an invitation keep the users
    // table's NOT NULL password column with a marker no password can match,
    // so the account table is not rebuilt on large installs.
    statements: [
      `CREATE TABLE IF NOT EXISTS user_external_identities (
        id            TEXT PRIMARY KEY,
        user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        provider      TEXT NOT NULL CHECK (provider IN ('chatgpt')),
        issuer        TEXT NOT NULL,
        client_id     TEXT NOT NULL,
        subject       TEXT NOT NULL,
        email         TEXT,
        created_at    TEXT NOT NULL,
        last_login_at TEXT
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_user_external_identities_subject
        ON user_external_identities(issuer, client_id, subject)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_user_external_identities_user_provider
        ON user_external_identities(user_id, provider)`,
      `CREATE TABLE IF NOT EXISTS user_invitations (
        id               TEXT PRIMARY KEY,
        email            TEXT NOT NULL,
        email_key        TEXT NOT NULL,
        role             TEXT NOT NULL CHECK (role IN ('admin', 'viewer')),
        created_by_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
        created_at       TEXT NOT NULL,
        expires_at       TEXT NOT NULL,
        accepted_at      TEXT,
        accepted_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        revoked_at       TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_user_invitations_email ON user_invitations(email_key)`,
      `CREATE TABLE IF NOT EXISTS chatgpt_plan_connections (
        user_id           TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        id                TEXT NOT NULL UNIQUE,
        identity_id       TEXT NOT NULL REFERENCES user_external_identities(id) ON DELETE CASCADE,
        status            TEXT NOT NULL CHECK (status IN ('connected', 'reconnect-required')),
        scopes            TEXT NOT NULL,
        tokens            TEXT NOT NULL,
        access_expires_at TEXT NOT NULL,
        model_id          TEXT,
        revision          INTEGER NOT NULL DEFAULT 0,
        connected_at      TEXT NOT NULL,
        updated_at        TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS chatgpt_login_transactions (
        state_hash   TEXT PRIMARY KEY,
        browser_hash TEXT NOT NULL,
        intent       TEXT NOT NULL CHECK (intent IN ('login', 'connect')),
        user_id      TEXT REFERENCES users(id) ON DELETE CASCADE,
        nonce        TEXT NOT NULL,
        scopes       TEXT NOT NULL,
        return_to    TEXT,
        created_at   TEXT NOT NULL,
        expires_at   TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_chatgpt_login_transactions_expires
        ON chatgpt_login_transactions(expires_at)`,
    ],
  },
  {
    version: 221,
    name: 'claude-searchbot-own-bot',
    // Claude-SearchBot, Anthropic's search crawler, now has its own classifier
    // rule (`claude-searchbot`, purpose search). The `anthropic-claudebot` rule
    // (purpose training) used to match it too, so its hits were stored as
    // ClaudeBot. This moves the crawler rows whose sampled user agent is
    // Claude-SearchBot to the new bot, with their manifest provenance, and
    // relabels the crawler samples the old rule classified.
    //
    // Best effort, as v65's Mistral split: an hourly row is one (project,
    // source, hour, bot, verification, path, status) and keeps one sampled
    // user agent, the latest batch's, so a row that counted both bots in the
    // same hour moves or stays whole by that sample. New traffic splits
    // exactly. Both rules verify against Anthropic's one crawler manifest, so
    // a moved row keeps its verification status and provenance.
    //
    // A run hook because the statement allowlist is schema-shaped, and because
    // a legacy database that resumes past the migrations creating these tables
    // must skip the move rather than fail on a missing table.
    statements: [],
    run: (tx) => {
      moveClaudeSearchBotRows(tx)
    },
  },
  {
    version: 222,
    name: 'ai-user-fetch-older-count-until',
    // Hosted browser agents (Google-Agent, Claude-Agent) now count only their
    // page loads as AI user fetches. Hours a source wrote before were counted
    // under older rules: every file, data call and beacon their pages made
    // counted (high), or the older trust rules judged whole visits likely fake
    // (low). They were not recounted (hourly rows keep no method or query).
    // Stamp where the older count ended on sources holding such hours: the end
    // of the last one, or the upgrade time if that is earlier. A fresh install
    // holds none and stamps nothing.
    //
    // A run hook because the statement allowlist is schema-shaped, and because
    // a legacy database that resumes past the migrations creating the hourly
    // tables must skip the stamp rather than fail on a missing table.
    statements: [
      `ALTER TABLE traffic_sources ADD COLUMN ai_user_fetch_older_count_until TEXT`,
    ],
    run: (tx) => {
      stampBrowserAgentOlderCount(tx, new Date().toISOString())
    },
  },
  {
    version: 223,
    name: 'durable-aero-provider-cooldowns',
    statements: [
      `CREATE TABLE IF NOT EXISTS agent_provider_cooldowns (
        account_key TEXT PRIMARY KEY,
        failure_id TEXT NOT NULL,
        reason TEXT NOT NULL CHECK (reason IN ('PROVIDER_AUTH', 'PROVIDER_BILLING')),
        retry_at INTEGER NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_agent_provider_cooldowns_retry ON agent_provider_cooldowns(retry_at)`,
    ],
  },
  {
    version: 224,
    name: 'sentiment-alert-runs',
    statements: [
      `CREATE TABLE IF NOT EXISTS sentiment_alert_runs (
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id       TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        state        TEXT NOT NULL,
        recorded_at  TEXT NOT NULL,
        PRIMARY KEY (project_id, run_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_sentiment_alert_runs_run ON sentiment_alert_runs(run_id)`,
    ],
  },
  {
    version: 225,
    name: 'social-monitoring-tables',
    // Social monitoring: the posts a run found, which platforms each project
    // has connected (metadata only; secrets live in config.yaml), and the
    // platforms a project monitors. Every existing project reads `[]`, so none
    // starts monitoring on upgrade.
    statements: [
      `CREATE TABLE IF NOT EXISTS social_mentions (
        id               TEXT PRIMARY KEY,
        project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id           TEXT NOT NULL,
        platform         TEXT NOT NULL,
        external_id      TEXT NOT NULL,
        external_url     TEXT NOT NULL,
        matched_query    TEXT,
        author_handle    TEXT,
        author_name      TEXT,
        author_followers INTEGER,
        content_title    TEXT,
        content_text     TEXT NOT NULL,
        linked_urls      TEXT NOT NULL DEFAULT '[]',
        sentiment        TEXT,
        likes            INTEGER,
        shares           INTEGER,
        comments         INTEGER,
        community        TEXT,
        hashtags         TEXT NOT NULL DEFAULT '[]',
        metadata         TEXT NOT NULL DEFAULT '{}',
        posted_at        TEXT NOT NULL,
        created_at       TEXT NOT NULL,
        FOREIGN KEY (project_id, run_id) REFERENCES runs(project_id, id) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_social_mentions_run ON social_mentions(run_id)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_social_mentions_project_platform_external ON social_mentions(project_id, platform, external_id)`,
      `CREATE TABLE IF NOT EXISTS social_connections (
        id                TEXT PRIMARY KEY,
        platform          TEXT NOT NULL,
        project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        token_expires_at  TEXT,
        scopes            TEXT NOT NULL DEFAULT '[]',
        metadata          TEXT NOT NULL DEFAULT '{}',
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_social_connections_platform_project ON social_connections(platform, project_id)`,
      `ALTER TABLE projects ADD COLUMN social_platforms TEXT NOT NULL DEFAULT '[]'`,
    ],
  },
  {
    version: 226,
    name: 'project-search-fts',
    // Full-text search index (SQLite FTS5) for `/projects/:name/search` over
    // `query_snapshots` (Simple and Custom portfolios, plus archived snapshots)
    // and `insights`. `project_search_docs` gives the external-content FTS5
    // virtual table an explicit `INTEGER PRIMARY KEY` (`doc_rowid`) that VACUUM
    // never renumbers, an O(log N) `(doc_kind, doc_id)` lookup for triggers,
    // and clean projected fields (extracted `searchQueries` rather than raw
    // JSON `raw_response`, flattened recommendation/cause prose). Triggers keep
    // it synchronized across all writers, including a rolled-back older binary.
    statements: [
      `CREATE TABLE IF NOT EXISTS project_search_docs (
        doc_rowid       INTEGER PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        doc_kind        TEXT NOT NULL,
        doc_id          TEXT NOT NULL,
        provider        TEXT NOT NULL DEFAULT '',
        query_id        TEXT,
        query_text      TEXT NOT NULL DEFAULT '',
        title_text      TEXT NOT NULL DEFAULT '',
        body_text       TEXT NOT NULL DEFAULT '',
        cited_domains   TEXT NOT NULL DEFAULT '',
        cited_urls      TEXT NOT NULL DEFAULT '',
        search_queries  TEXT NOT NULL DEFAULT '',
        recommendation  TEXT NOT NULL DEFAULT '',
        cause           TEXT NOT NULL DEFAULT '',
        created_at      TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_project_search_docs_kind_id ON project_search_docs(doc_kind, doc_id)`,
      `CREATE INDEX IF NOT EXISTS idx_project_search_docs_project_created ON project_search_docs(project_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_project_search_docs_project_provider ON project_search_docs(project_id, provider)`,
      `CREATE INDEX IF NOT EXISTS idx_project_search_docs_query_id ON project_search_docs(query_id) WHERE query_id IS NOT NULL`,
      `CREATE VIRTUAL TABLE IF NOT EXISTS project_search_fts USING fts5(
        project_id,
        doc_kind UNINDEXED,
        doc_id UNINDEXED,
        query_text,
        title_text,
        body_text,
        cited_domains,
        cited_urls,
        search_queries,
        recommendation,
        cause,
        content='project_search_docs',
        content_rowid='doc_rowid',
        tokenize='porter unicode61 remove_diacritics 2'
      )`,
      `CREATE TRIGGER IF NOT EXISTS project_search_docs_ai AFTER INSERT ON project_search_docs
      BEGIN
        INSERT INTO project_search_fts(
          rowid, project_id, doc_kind, doc_id, query_text, title_text, body_text,
          cited_domains, cited_urls, search_queries, recommendation, cause
        ) VALUES (
          NEW.doc_rowid, NEW.project_id, NEW.doc_kind, NEW.doc_id, NEW.query_text,
          NEW.title_text, NEW.body_text, NEW.cited_domains, NEW.cited_urls,
          NEW.search_queries, NEW.recommendation, NEW.cause
        );
      END`,
      `CREATE TRIGGER IF NOT EXISTS project_search_docs_ad AFTER DELETE ON project_search_docs
      BEGIN
        INSERT INTO project_search_fts(
          project_search_fts, rowid, project_id, doc_kind, doc_id, query_text, title_text, body_text,
          cited_domains, cited_urls, search_queries, recommendation, cause
        ) VALUES (
          'delete', OLD.doc_rowid, OLD.project_id, OLD.doc_kind, OLD.doc_id, OLD.query_text,
          OLD.title_text, OLD.body_text, OLD.cited_domains, OLD.cited_urls,
          OLD.search_queries, OLD.recommendation, OLD.cause
        );
      END`,
      `CREATE TRIGGER IF NOT EXISTS project_search_docs_au AFTER UPDATE ON project_search_docs
      BEGIN
        INSERT INTO project_search_fts(
          project_search_fts, rowid, project_id, doc_kind, doc_id, query_text, title_text, body_text,
          cited_domains, cited_urls, search_queries, recommendation, cause
        ) VALUES (
          'delete', OLD.doc_rowid, OLD.project_id, OLD.doc_kind, OLD.doc_id, OLD.query_text,
          OLD.title_text, OLD.body_text, OLD.cited_domains, OLD.cited_urls,
          OLD.search_queries, OLD.recommendation, OLD.cause
        );
        INSERT INTO project_search_fts(
          rowid, project_id, doc_kind, doc_id, query_text, title_text, body_text,
          cited_domains, cited_urls, search_queries, recommendation, cause
        ) VALUES (
          NEW.doc_rowid, NEW.project_id, NEW.doc_kind, NEW.doc_id, NEW.query_text,
          NEW.title_text, NEW.body_text, NEW.cited_domains, NEW.cited_urls,
          NEW.search_queries, NEW.recommendation, NEW.cause
        );
      END`,
      `CREATE TABLE IF NOT EXISTS agent_search_docs (
        doc_rowid   INTEGER PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        doc_kind    TEXT NOT NULL,
        doc_id      TEXT NOT NULL,
        title_text  TEXT NOT NULL DEFAULT '',
        body_text   TEXT NOT NULL DEFAULT '',
        updated_at  TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_search_docs_kind_id ON agent_search_docs(doc_kind, doc_id)`,
      `CREATE INDEX IF NOT EXISTS idx_agent_search_docs_project_updated ON agent_search_docs(project_id, updated_at)`,
      `CREATE VIRTUAL TABLE IF NOT EXISTS agent_search_fts USING fts5(
        project_id,
        doc_kind UNINDEXED,
        doc_id UNINDEXED,
        title_text,
        body_text,
        content='agent_search_docs',
        content_rowid='doc_rowid',
        tokenize='porter unicode61 remove_diacritics 2'
      )`,
      `CREATE TRIGGER IF NOT EXISTS agent_search_docs_ai AFTER INSERT ON agent_search_docs
      BEGIN
        INSERT INTO agent_search_fts(rowid, project_id, doc_kind, doc_id, title_text, body_text)
        VALUES (NEW.doc_rowid, NEW.project_id, NEW.doc_kind, NEW.doc_id, NEW.title_text, NEW.body_text);
      END`,
      `CREATE TRIGGER IF NOT EXISTS agent_search_docs_ad AFTER DELETE ON agent_search_docs
      BEGIN
        INSERT INTO agent_search_fts(agent_search_fts, rowid, project_id, doc_kind, doc_id, title_text, body_text)
        VALUES ('delete', OLD.doc_rowid, OLD.project_id, OLD.doc_kind, OLD.doc_id, OLD.title_text, OLD.body_text);
      END`,
      `CREATE TRIGGER IF NOT EXISTS agent_search_docs_au AFTER UPDATE ON agent_search_docs
      BEGIN
        INSERT INTO agent_search_fts(agent_search_fts, rowid, project_id, doc_kind, doc_id, title_text, body_text)
        VALUES ('delete', OLD.doc_rowid, OLD.project_id, OLD.doc_kind, OLD.doc_id, OLD.title_text, OLD.body_text);
        INSERT INTO agent_search_fts(rowid, project_id, doc_kind, doc_id, title_text, body_text)
        VALUES (NEW.doc_rowid, NEW.project_id, NEW.doc_kind, NEW.doc_id, NEW.title_text, NEW.body_text);
      END`,
    ],
    run: (tx) => {
      installSearchTriggers(tx)
      backfillProjectSearchDocs(tx)
      backfillAgentSearchDocs(tx)
    },
  },
  {
    version: 227,
    name: 'webflow-seo-snapshots',
    statements: [
      `CREATE TABLE IF NOT EXISTS webflow_snapshot_runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        site_id TEXT NOT NULL,
        connection_created_at TEXT NOT NULL,
        locale_id TEXT,
        host TEXT,
        resolved_host TEXT,
        full INTEGER NOT NULL,
        status TEXT NOT NULL,
        resume_key TEXT NOT NULL,
        lease_owner TEXT,
        lease_until TEXT,
        next_cursor TEXT,
        source_revision TEXT,
        catalog_complete INTEGER NOT NULL DEFAULT 1,
        total INTEGER,
        seen INTEGER NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        finished_at TEXT,
        retry_at TEXT,
        failure TEXT,
        project_signals TEXT,
        analysis_revision TEXT,
        analysis_source_changed INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_webflow_snapshot_resume ON webflow_snapshot_runs(resume_key)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_webflow_snapshot_active ON webflow_snapshot_runs(project_id) WHERE status = 'running'`,
      `CREATE INDEX IF NOT EXISTS idx_webflow_snapshot_scope ON webflow_snapshot_runs(project_id, site_id, connection_created_at, locale_id, host, started_at)`,
      `CREATE TABLE IF NOT EXISTS webflow_snapshot_observations (
        snapshot_id TEXT NOT NULL REFERENCES webflow_snapshot_runs(id) ON DELETE CASCADE,
        identity TEXT NOT NULL,
        observation TEXT NOT NULL,
        PRIMARY KEY (snapshot_id, identity)
      )`,
    ],
  },
  {
    version: 228,
    name: 'webflow-draft-create-attempts',
    statements: [
      `CREATE TABLE IF NOT EXISTS webflow_draft_create_attempts (
        destination TEXT NOT NULL,
        reference_hash TEXT NOT NULL,
        slug_hash TEXT NOT NULL,
        item_id TEXT,
        PRIMARY KEY (destination, reference_hash)
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_webflow_draft_pending_slug
        ON webflow_draft_create_attempts(destination, slug_hash) WHERE item_id IS NULL`,
    ],
  },
  {
    version: 229,
    name: 'source-owners-and-cited-source-details',
    statements: [
      `CREATE TABLE IF NOT EXISTS source_owners (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        pattern TEXT NOT NULL,
        owner TEXT NOT NULL,
        competitor_domain TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_source_owners_project_pattern ON source_owners(project_id, pattern)`,
      `CREATE TABLE IF NOT EXISTS cited_source_details (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        platform TEXT NOT NULL,
        status TEXT NOT NULL,
        title TEXT,
        account_key TEXT,
        account_name TEXT,
        http_status INTEGER,
        fetched_at TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_cited_source_details_project_url ON cited_source_details(project_id, url)`,
    ],
  },
  {
    version: 230,
    name: 'query-topics',
    // Operator-chosen topics for a Simple project's tracked queries. Membership
    // is keyed by normalized query text, not by the query row, so a query
    // removed and added again keeps its topic and topic writes never touch
    // `queries`. Existing projects start with no topics: every query reads as
    // Unassigned. A member's topic must be its own project's: the composite
    // key refuses a row that pairs one project with another's topic.
    statements: [
      `CREATE TABLE IF NOT EXISTS query_topics (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name        TEXT NOT NULL,
        name_key    TEXT NOT NULL,
        description TEXT,
        sort_order  INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_query_topics_project_name ON query_topics(project_id, name_key)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_query_topics_project_id ON query_topics(project_id, id)`,
      `CREATE TABLE IF NOT EXISTS query_topic_members (
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        query_key   TEXT NOT NULL,
        topic_id    TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        PRIMARY KEY (project_id, query_key),
        FOREIGN KEY (project_id, topic_id) REFERENCES query_topics(project_id, id) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_query_topic_members_topic ON query_topic_members(topic_id)`,
    ],
  },
  {
    version: 231,
    name: 'project-owned-url-prefixes',
    statements: [
      `ALTER TABLE projects ADD COLUMN owned_url_prefixes TEXT NOT NULL DEFAULT '[]'`,
      `ALTER TABLE runs ADD COLUMN citation_ownership TEXT`,
      `ALTER TABLE query_snapshots ADD COLUMN rescored_ownership TEXT`,
      `ALTER TABLE discovery_probes ADD COLUMN competitor_candidates TEXT`,
    ],
  },
  {
    version: 232,
    name: 'traffic-log-import-hours',
    // Fingerprints of imported access-log lines, per project and UTC hour, so
    // importing a file again or an overlapping rotated file never counts a
    // request twice, and the span of the hour the log read, which a pulled
    // source reading back over the hour leaves to the import. Written in the
    // same transaction as the rollups.
    statements: [
      `CREATE TABLE IF NOT EXISTS traffic_log_import_hours (
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        ts_hour         TEXT NOT NULL,
        fingerprints    BLOB NOT NULL,
        line_count      INTEGER NOT NULL,
        covered_from    TEXT NOT NULL,
        covered_through TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        PRIMARY KEY (project_id, ts_hour)
      )`,
    ],
  },
  {
    version: 233,
    name: 'indexnow-submissions',
    // One row per request sent to IndexNow: when, for which host, how many
    // URLs and which, and IndexNow's HTTP status. A dry run and a refused key
    // file send nothing and write nothing. The key itself lives in
    // config.yaml, never here.
    statements: [
      `CREATE TABLE IF NOT EXISTS indexnow_submissions (
        id            TEXT PRIMARY KEY,
        project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        submitted_at  TEXT NOT NULL,
        host          TEXT NOT NULL,
        source        TEXT NOT NULL,
        sitemap_url   TEXT,
        since         TEXT,
        url_count     INTEGER NOT NULL,
        urls          TEXT NOT NULL DEFAULT '[]',
        http_status   INTEGER,
        outcome       TEXT NOT NULL,
        message       TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_indexnow_submissions_project_time ON indexnow_submissions(project_id, submitted_at)`,
    ],
  },
  {
    version: 234,
    name: 'social-referral-events-hourly',
    // Server-side human social-referral landings (referer / UTM / click-id) with
    // strict paid vs organic measure split and per-visitor arrival deduplication.
    statements: [
      `ALTER TABLE traffic_sources ADD COLUMN social_referral_coverage_start TEXT`,
      `CREATE TABLE IF NOT EXISTS social_referral_events_hourly (
        project_id               TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_id                TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        ts_hour                  TEXT NOT NULL,
        platform                 TEXT NOT NULL,
        source_domain            TEXT NOT NULL,
        evidence_type            TEXT NOT NULL,
        landing_path_normalized  TEXT NOT NULL,
        status                   INTEGER NOT NULL,
        raw_hits                 INTEGER NOT NULL DEFAULT 0,
        sessions_or_hits         INTEGER NOT NULL DEFAULT 0,
        paid_sessions_or_hits    INTEGER NOT NULL DEFAULT 0,
        organic_sessions_or_hits INTEGER NOT NULL DEFAULT 0,
        created_at               TEXT NOT NULL,
        updated_at               TEXT NOT NULL,
        PRIMARY KEY (project_id, source_id, ts_hour, platform, source_domain, evidence_type, landing_path_normalized, status)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_social_referral_hourly_project_ts ON social_referral_events_hourly(project_id, ts_hour)`,
      `CREATE INDEX IF NOT EXISTS idx_social_referral_hourly_landing ON social_referral_events_hourly(project_id, landing_path_normalized)`,
      `CREATE TABLE IF NOT EXISTS social_referral_visitors (
        project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        source_id       TEXT NOT NULL REFERENCES traffic_sources(id) ON DELETE CASCADE,
        visitor_key     TEXT NOT NULL,
        arrivals        TEXT NOT NULL DEFAULT '[]',
        last_arrival_at TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        PRIMARY KEY (project_id, source_id, visitor_key)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_social_referral_visitors_source_last ON social_referral_visitors(source_id, last_arrival_at)`,
    ],
  },
  {
    version: 235,
    name: 'web-analytics-tables',
    // Web analytics providers (Amplitude first): aggregate AI-referral counts
    // per connection, day, signal, source and page (host and path), and each
    // synced day's site total. A connection is a provider, optionally bound to
    // one Property of an Advanced portfolio (target_key, '' for the
    // project-wide connection). Credentials stay in config.yaml. New tables
    // only, so an existing install starts with no rows and nothing to backfill.
    statements: [
      `CREATE TABLE IF NOT EXISTS web_analytics_sync_revisions (
        run_id TEXT PRIMARY KEY NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        revision TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_web_analytics_sync_revision ON web_analytics_sync_revisions(revision)`,
      `CREATE TABLE IF NOT EXISTS web_analytics_ai_referrals (
        id                      TEXT PRIMARY KEY,
        project_id              TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        provider                TEXT NOT NULL,
        target_key              TEXT NOT NULL DEFAULT '',
        date                    TEXT NOT NULL,
        signal                  TEXT NOT NULL,
        source                  TEXT NOT NULL,
        engine                  TEXT NOT NULL,
        host                    TEXT NOT NULL DEFAULT '',
        landing_page            TEXT NOT NULL,
        landing_page_normalized TEXT,
        count                   INTEGER NOT NULL,
        synced_at               TEXT NOT NULL,
        sync_run_id             TEXT REFERENCES runs(id) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_web_analytics_ai_ref_unique ON web_analytics_ai_referrals(project_id, provider, target_key, date, signal, source, host, landing_page)`,
      `CREATE INDEX IF NOT EXISTS idx_web_analytics_ai_ref_run ON web_analytics_ai_referrals(sync_run_id)`,
      `CREATE TABLE IF NOT EXISTS web_analytics_daily_totals (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        provider    TEXT NOT NULL,
        target_key  TEXT NOT NULL DEFAULT '',
        date        TEXT NOT NULL,
        count       INTEGER NOT NULL,
        ai_complete INTEGER NOT NULL DEFAULT 1,
        synced_at   TEXT NOT NULL,
        sync_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_web_analytics_daily_totals_unique ON web_analytics_daily_totals(project_id, provider, target_key, date)`,
      `CREATE INDEX IF NOT EXISTS idx_web_analytics_daily_totals_run ON web_analytics_daily_totals(sync_run_id)`,
    ],
  },
  {
    version: 236,
    name: 'calendar-dispatch',
    statements: [`ALTER TABLE schedules ADD COLUMN calendar_dispatch TEXT`],
  },
  {
    version: 237,
    name: 'independent-integration-schedules',
    statements: [
      'ALTER TABLE schedules ADD COLUMN integration_enabled INTEGER',
      `CREATE TABLE IF NOT EXISTS scheduled_refreshes (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        due_at TEXT NOT NULL,
        schedule_id TEXT NOT NULL,
        schedule_version TEXT NOT NULL,
        revision TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      )`,
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_refresh_owner ON scheduled_refreshes(project_id, kind)',
      'CREATE INDEX IF NOT EXISTS idx_scheduled_refresh_pending ON scheduled_refreshes(due_at) WHERE started_at IS NULL AND finished_at IS NULL',
    ],
  },
  {
    version: 238,
    name: 'refresh-reservation-time',
    statements: [
      'ALTER TABLE schedules ADD COLUMN last_refresh_reserved_at TEXT',
      // A rolled-back binary can delete its timer before the next upgrade.
      // Fence only overlapping sibling work, leaving later slots untouched.
      `CREATE TRIGGER IF NOT EXISTS preserve_legacy_refresh AFTER DELETE ON schedules
       WHEN OLD.last_run_at IS NOT NULL AND OLD.last_run_at IS NOT OLD.last_refresh_reserved_at
         AND OLD.kind IN ('data-refresh','gbp-sync','ads-sync')
         AND EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
       BEGIN
         INSERT INTO scheduled_refreshes (id, project_id, kind, due_at, schedule_id, schedule_version, revision, finished_at)
         SELECT lower(hex(randomblob(16))), OLD.project_id,
           CASE WHEN OLD.kind = 'data-refresh' THEN s.kind ELSE OLD.kind END,
           OLD.last_run_at, OLD.id, OLD.updated_at, '', OLD.last_run_at
         FROM schedules s WHERE s.project_id = OLD.project_id AND (
           (OLD.kind = 'data-refresh' AND (s.integration_enabled IS NOT NULL OR s.kind IN ('gbp-sync','ads-sync')))
           OR (OLD.kind <> 'data-refresh' AND s.kind = 'data-refresh')
         )
         ON CONFLICT(project_id, kind) DO UPDATE SET
           id = excluded.id, due_at = excluded.due_at, schedule_id = excluded.schedule_id,
           schedule_version = excluded.schedule_version, revision = '', started_at = NULL, finished_at = excluded.finished_at
           WHERE scheduled_refreshes.due_at <= excluded.due_at;
       END`,
    ],
  },
  {
    version: 239,
    name: 'isolate-integration-schedules',
    // Older MCP clients reject the whole list if any row has an unknown kind.
    // Preserve timer IDs and versions so pending receipts keep their owners.
    statements: [
      `CREATE TABLE IF NOT EXISTS integration_schedules (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL DEFAULT 'answer-visibility',
        cron_expr TEXT NOT NULL,
        recurrence TEXT,
        preset TEXT,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        enabled INTEGER NOT NULL DEFAULT 1,
        providers TEXT NOT NULL DEFAULT '[]',
        source_id TEXT,
        site_audit_checks TEXT,
        last_run_at TEXT,
        next_run_at TEXT,
        calendar_dispatch TEXT,
        last_refresh_reserved_at TEXT,
        integration_enabled INTEGER,
        enabled_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      'CREATE UNIQUE INDEX IF NOT EXISTS idx_integration_schedules_project_kind ON integration_schedules(project_id, kind)',
      `INSERT INTO integration_schedules (${V239_SCHEDULE_COLUMNS})
       SELECT ${V239_SCHEDULE_COLUMNS} FROM schedules WHERE kind IN ${V239_INDEPENDENT_KINDS}`,
      `DELETE FROM schedules WHERE kind IN ${V239_INDEPENDENT_KINDS}`,
      `CREATE VIEW IF NOT EXISTS all_schedules AS
       SELECT ${V239_SCHEDULE_COLUMNS} FROM schedules UNION ALL
       SELECT ${V239_SCHEDULE_COLUMNS} FROM integration_schedules`,
      // Keep v238's rollback fence when the sibling now lives in the other table.
      'DROP TRIGGER IF EXISTS preserve_legacy_refresh',
      `CREATE TRIGGER IF NOT EXISTS preserve_legacy_refresh AFTER DELETE ON schedules
       WHEN OLD.last_run_at IS NOT NULL AND OLD.last_run_at IS NOT OLD.last_refresh_reserved_at
         AND OLD.kind IN ('data-refresh','gbp-sync','ads-sync')
         AND EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
       BEGIN
         INSERT INTO scheduled_refreshes (id, project_id, kind, due_at, schedule_id, schedule_version, revision, finished_at)
         SELECT lower(hex(randomblob(16))), OLD.project_id,
           CASE WHEN OLD.kind = 'data-refresh' THEN s.kind ELSE OLD.kind END,
           OLD.last_run_at, OLD.id, OLD.updated_at, '', OLD.last_run_at
         FROM all_schedules s WHERE s.project_id = OLD.project_id AND (
           (OLD.kind = 'data-refresh' AND (s.integration_enabled IS NOT NULL OR s.kind IN ('gbp-sync','ads-sync')))
           OR (OLD.kind <> 'data-refresh' AND s.kind = 'data-refresh')
         )
         ON CONFLICT(project_id, kind) DO UPDATE SET
           id = excluded.id, due_at = excluded.due_at, schedule_id = excluded.schedule_id,
           schedule_version = excluded.schedule_version, revision = '', started_at = NULL, finished_at = excluded.finished_at
           WHERE scheduled_refreshes.due_at <= excluded.due_at;
       END`,
    ],
  },
  {
    version: 240,
    name: 'require-sentiment-result-work-item',
    // A rowid table's TEXT PRIMARY KEY can be NULL. SQLite then skips the
    // composite project/work reference. Guard writes without rewriting old rows.
    statements: [
      `CREATE TRIGGER IF NOT EXISTS sentiment_results_require_work_insert
       BEFORE INSERT ON sentiment_results WHEN NEW.work_item_id IS NULL
       BEGIN SELECT RAISE(ABORT, 'Sentiment result requires a work item'); END`,
      `CREATE TRIGGER IF NOT EXISTS sentiment_results_require_work_update
       BEFORE UPDATE ON sentiment_results WHEN NEW.work_item_id IS NULL
       BEGIN SELECT RAISE(ABORT, 'Sentiment result requires a work item'); END`,
    ],
  },
  {
    version: 241,
    name: 'require-site-crawl-request-run',
    // A missing run must not detach the request from its project/run pair.
    statements: [
      `CREATE TRIGGER IF NOT EXISTS site_crawl_requests_require_run_insert
       BEFORE INSERT ON site_crawl_run_requests WHEN NEW.run_id IS NULL
       BEGIN SELECT RAISE(ABORT, 'Site crawl request requires a run'); END`,
      `CREATE TRIGGER IF NOT EXISTS site_crawl_requests_require_run_update
       BEFORE UPDATE ON site_crawl_run_requests WHEN NEW.run_id IS NULL
       BEGIN SELECT RAISE(ABORT, 'Site crawl request requires a run'); END`,
    ],
  },
  {
    version: 242,
    name: 'index-project-delete-foreign-keys',
    // SQLite looks up the rows pointing at every row it deletes. Without an
    // index it reads the whole child table once per deleted parent, so deleting
    // a project with thousands of runs blocked the server.
    statements: [
      ...[
        'ads_ad_groups', 'ads_ads', 'ads_campaigns', 'ads_insights_daily', 'bing_crawl_stats', 'bing_keyword_demand',
        'bing_page_stats', 'bing_query_stats', 'bing_site_snapshots', 'bing_sitemaps', 'bing_traffic_daily',
        'ga_acquisition_daily', 'ga_lead_events_daily', 'gbp_attributes_snapshots', 'gbp_daily_metrics',
        'gbp_keyword_impressions', 'gbp_keyword_monthly', 'gbp_lodging_snapshots', 'gbp_place_actions', 'gbp_place_details',
        'gbp_review_ratings', 'gbp_reviews', 'gsc_sitemaps', 'sitemap_list_syncs',
      ].map(table => `CREATE INDEX IF NOT EXISTS idx_${table}_run ON ${table}(sync_run_id)`),
      ...['agent_journey_capture_days', 'agent_journey_events', 'journey_events']
        .map(table => `CREATE INDEX IF NOT EXISTS idx_${table}_source ON ${table}(source_id)`),
      // Traffic status reads one source since an hour. An index on the source
      // alone wins that plan and reads the source's whole history.
      ...[
        'ai_referral_events_hourly', 'ai_user_fetch_events_hourly', 'crawler_events_hourly', 'social_referral_events_hourly',
        'unrecognized_agent_events_hourly',
      ].map(table => `CREATE INDEX IF NOT EXISTS idx_${table}_source_ts ON ${table}(source_id, ts_hour)`),
      `CREATE INDEX IF NOT EXISTS idx_journey_visits_source_started ON journey_visits(source_id, started_at)`,
      `CREATE INDEX IF NOT EXISTS idx_provider_batches_project_run ON provider_batches(project_id, run_id)`,
      `CREATE INDEX IF NOT EXISTS idx_social_connections_project ON social_connections(project_id)`,
      `CREATE INDEX IF NOT EXISTS idx_ads_activation_grants_approver_key ON ads_activation_grants(approver_api_key_id)`,
      `CREATE INDEX IF NOT EXISTS idx_ads_activation_grants_executor_key ON ads_activation_grants(executor_api_key_id)`,
      `CREATE INDEX IF NOT EXISTS idx_review_webhook_deliveries_notification ON review_webhook_deliveries(notification_id)`,
      `CREATE INDEX IF NOT EXISTS idx_measurement_query_set_items_query ON measurement_query_set_items(query_id)`,
    ],
  },
  {
    version: 243,
    name: 'archived-connection-history',
    statements: [
      `CREATE TABLE IF NOT EXISTS archived_connection_history (
        id          INTEGER PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        connection  TEXT NOT NULL,
        property_id TEXT NOT NULL,
        table_name  TEXT NOT NULL,
        columns     TEXT NOT NULL,
        rows        TEXT NOT NULL,
        archived_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_archived_connection_history_property ON archived_connection_history(project_id, connection, property_id)`,
      `CREATE TABLE IF NOT EXISTS stored_search_sites (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        engine     TEXT NOT NULL,
        site       TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_stored_search_sites_project_engine ON stored_search_sites(project_id, engine)`,
    ],
  },
  {
    version: 244,
    name: 'inspection-local-block',
    // A legacy database that resumes past the migrations creating these tables
    // may lack them, so each column is added only where its table exists.
    statements: [],
    run: (db) => {
      for (const table of ['gsc_url_inspections', 'bing_url_inspections']) {
        if (!tableExists(db, table)) continue
        if (!columnExists(db, table, 'local_blocked')) db.run(sql.raw(`ALTER TABLE ${table} ADD COLUMN local_blocked INTEGER`))
        if (!columnExists(db, table, 'local_block_reason')) db.run(sql.raw(`ALTER TABLE ${table} ADD COLUMN local_block_reason TEXT`))
      }
    },
  },
  {
    version: 245,
    name: 'gsc-rich-result-issues',
    // No backfill: inspections saved before this never kept the problems, so they read as unknown.
    statements: [],
    run: (db) => {
      if (tableExists(db, 'gsc_url_inspections') && !columnExists(db, 'gsc_url_inspections', 'rich_result_issues')) {
        db.run(sql.raw('ALTER TABLE gsc_url_inspections ADD COLUMN rich_result_issues TEXT'))
      }
    },
  },
  {
    version: 246,
    name: 'traffic-source-web-bot-auth-coverage',
    statements: [
      `ALTER TABLE traffic_sources ADD COLUMN web_bot_auth_first_reported_at TEXT`,
    ],
  },
  {
    version: 247,
    name: 'traffic-source-web-bot-auth-coverage-period',
    statements: [
      `ALTER TABLE traffic_sources ADD COLUMN web_bot_auth_coverage_started_at TEXT`,
    ],
  },
  {
    version: 248,
    name: 'social-stats-tables',
    // New tables only: there is nothing to backfill, because platforms keep no
    // history of a post's totals.
    statements: [
      `CREATE TABLE IF NOT EXISTS social_posts (
        id           TEXT PRIMARY KEY,
        project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        platform     TEXT NOT NULL,
        account_id   TEXT NOT NULL,
        post_id      TEXT NOT NULL,
        published_at TEXT NOT NULL,
        url          TEXT,
        text         TEXT,
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_social_posts_unique ON social_posts(project_id, platform, account_id, post_id)`,
      `CREATE INDEX IF NOT EXISTS idx_social_posts_published ON social_posts(project_id, published_at)`,
      `CREATE TABLE IF NOT EXISTS social_post_readings (
        social_post_id TEXT NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
        date           TEXT NOT NULL,
        read_at        TEXT NOT NULL,
        views          INTEGER,
        viewers        INTEGER,
        clicks         INTEGER,
        reactions      INTEGER,
        comments       INTEGER,
        shares         INTEGER,
        PRIMARY KEY (social_post_id, date)
      )`,
    ],
  },
  {
    version: 249,
    name: 'impressions-and-links-history',
    // No backfill here: the first sync after the upgrade reads what Google still keeps. Bing keeps no past links.
    statements: [
      `CREATE TABLE IF NOT EXISTS gsc_surface_daily_totals (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        scope TEXT NOT NULL,
        type TEXT NOT NULL,
        date TEXT NOT NULL,
        clicks INTEGER NOT NULL,
        impressions INTEGER NOT NULL,
        PRIMARY KEY (project_id, scope, type, date)
      )`,
      `CREATE TABLE IF NOT EXISTS gsc_surface_coverage (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        scope TEXT NOT NULL,
        type TEXT NOT NULL,
        covered_from TEXT NOT NULL,
        covered_through TEXT NOT NULL,
        synced_at TEXT NOT NULL,
        PRIMARY KEY (project_id, scope, type)
      )`,
      `CREATE TABLE IF NOT EXISTS gsc_ai_page_months (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        month TEXT NOT NULL,
        page TEXT NOT NULL,
        clicks INTEGER NOT NULL,
        impressions INTEGER NOT NULL,
        PRIMARY KEY (project_id, type, month, page)
      )`,
      `CREATE TABLE IF NOT EXISTS gsc_ai_page_reads (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        month TEXT NOT NULL,
        covered_from TEXT NOT NULL,
        covered_through TEXT NOT NULL,
        synced_at TEXT NOT NULL,
        PRIMARY KEY (project_id, type, month)
      )`,
      `CREATE TABLE IF NOT EXISTS bing_link_syncs (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        first_synced_at TEXT NOT NULL,
        synced_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS bing_linked_pages (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        link_count INTEGER NOT NULL,
        first_listed_at TEXT NOT NULL,
        links_read_at TEXT,
        links_read_count INTEGER,
        PRIMARY KEY (project_id, url)
      )`,
      `CREATE TABLE IF NOT EXISTS bing_inbound_links (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        source_url TEXT NOT NULL,
        anchor_text TEXT,
        first_seen_at TEXT,
        last_seen_at TEXT NOT NULL,
        lost_at TEXT,
        PRIMARY KEY (project_id, url, source_url)
      )`,
    ],
  },
  {
    version: 250,
    name: 'verification-manifests-once-and-covered-indexes',
    // A row whose parent is missing is copied too, instead of stopping the upgrade.
    disableForeignKeys: true,
    // Hundreds of thousands of hourly rows repeated a few dozen manifests. An older
    // version still reads and fills manifest_json, so the columns stay. The key is most
    // of each row, so WITHOUT ROWID keeps it once, not in the table and again in its index.
    statements: [
      `CREATE TABLE IF NOT EXISTS traffic_verification_manifests (
        id            TEXT PRIMARY KEY,
        manifest_json TEXT NOT NULL
      )`,
      ...['crawler_verification_manifests_hourly', 'ai_user_fetch_verification_manifests_hourly'].map(table =>
        `INSERT OR IGNORE INTO traffic_verification_manifests (id, manifest_json)
         SELECT manifest_id, manifest_json FROM ${table}
         WHERE manifest_json IS NOT NULL AND manifest_json <> 'null'
         GROUP BY manifest_id`),
      // A row whose copy differs keeps it: the id promises the content, but nothing enforced it.
      `DROP TABLE IF EXISTS crawler_verification_manifests_hourly_v250`,
      `CREATE TABLE crawler_verification_manifests_hourly_v250 (
        project_id          TEXT NOT NULL,
        source_id           TEXT NOT NULL,
        ts_hour             TEXT NOT NULL,
        bot_id              TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        path_normalized     TEXT NOT NULL,
        status              INTEGER NOT NULL,
        manifest_id         TEXT NOT NULL,
        manifest_json       TEXT,
        hits                INTEGER NOT NULL DEFAULT 0,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        PRIMARY KEY (
          project_id, source_id, ts_hour, bot_id, verification_status,
          path_normalized, status, manifest_id
        ),
        FOREIGN KEY (
          project_id, source_id, ts_hour, bot_id, verification_status,
          path_normalized, status
        ) REFERENCES crawler_events_hourly (
          project_id, source_id, ts_hour, bot_id, verification_status,
          path_normalized, status
        ) ON DELETE CASCADE
      ) WITHOUT ROWID`,
      `INSERT INTO crawler_verification_manifests_hourly_v250 (project_id, source_id, ts_hour, bot_id, verification_status, path_normalized, status, manifest_id, manifest_json, hits, created_at, updated_at)
       SELECT project_id, source_id, ts_hour, bot_id, verification_status, path_normalized, status, manifest_id,
         CASE WHEN manifest_json = (SELECT m.manifest_json FROM traffic_verification_manifests m WHERE m.id = manifest_id) THEN NULL ELSE manifest_json END,
         hits, created_at, updated_at
       FROM crawler_verification_manifests_hourly
       ORDER BY project_id, source_id, ts_hour, bot_id, verification_status, path_normalized, status, manifest_id`,
      `DROP TABLE crawler_verification_manifests_hourly`,
      `ALTER TABLE crawler_verification_manifests_hourly_v250 RENAME TO crawler_verification_manifests_hourly`,
      `CREATE INDEX IF NOT EXISTS idx_crawler_verification_manifests_project_ts ON crawler_verification_manifests_hourly(project_id, ts_hour)`,
      `DROP TABLE IF EXISTS ai_user_fetch_verification_manifests_hourly_v250`,
      `CREATE TABLE ai_user_fetch_verification_manifests_hourly_v250 (
        project_id          TEXT NOT NULL,
        source_id           TEXT NOT NULL,
        ts_hour             TEXT NOT NULL,
        bot_id              TEXT NOT NULL,
        verification_status TEXT NOT NULL,
        path_normalized     TEXT NOT NULL,
        status              INTEGER NOT NULL,
        manifest_id         TEXT NOT NULL,
        manifest_json       TEXT,
        hits                INTEGER NOT NULL DEFAULT 0,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        PRIMARY KEY (
          project_id, source_id, ts_hour, bot_id, verification_status,
          path_normalized, status, manifest_id
        ),
        FOREIGN KEY (
          project_id, source_id, ts_hour, bot_id, verification_status,
          path_normalized, status
        ) REFERENCES ai_user_fetch_events_hourly (
          project_id, source_id, ts_hour, bot_id, verification_status,
          path_normalized, status
        ) ON DELETE CASCADE
      ) WITHOUT ROWID`,
      `INSERT INTO ai_user_fetch_verification_manifests_hourly_v250 (project_id, source_id, ts_hour, bot_id, verification_status, path_normalized, status, manifest_id, manifest_json, hits, created_at, updated_at)
       SELECT project_id, source_id, ts_hour, bot_id, verification_status, path_normalized, status, manifest_id,
         CASE WHEN manifest_json = (SELECT m.manifest_json FROM traffic_verification_manifests m WHERE m.id = manifest_id) THEN NULL ELSE manifest_json END,
         hits, created_at, updated_at
       FROM ai_user_fetch_verification_manifests_hourly
       ORDER BY project_id, source_id, ts_hour, bot_id, verification_status, path_normalized, status, manifest_id`,
      `DROP TABLE ai_user_fetch_verification_manifests_hourly`,
      `ALTER TABLE ai_user_fetch_verification_manifests_hourly_v250 RENAME TO ai_user_fetch_verification_manifests_hourly`,
      `CREATE INDEX IF NOT EXISTS idx_ai_user_fetch_verification_manifests_project_ts ON ai_user_fetch_verification_manifests_hourly(project_id, ts_hour)`,
      // Each is the leading part of another index on the same table.
      `DROP INDEX IF EXISTS idx_ga_acquisition_daily_project_channel`,
      `DROP INDEX IF EXISTS idx_ga_acquisition_daily_project_date`,
      `DROP INDEX IF EXISTS idx_ga_traffic_project_date`,
      `DROP INDEX IF EXISTS idx_site_crawl_graph_edges_read`,
      `DROP INDEX IF EXISTS idx_site_crawl_graph_nodes_read`,
      `DROP INDEX IF EXISTS idx_gsc_query_daily_totals_project_date`,
      `DROP INDEX IF EXISTS idx_ga_lead_events_daily_project_event`,
      `DROP INDEX IF EXISTS idx_ga_lead_events_daily_project_date`,
      // No read finds rows by this without the project first.
      `DROP INDEX IF EXISTS idx_ga_traffic_page`,
    ],
  },
  {
    version: 251,
    name: 'gsc-search-rows-without-ids',
    disableForeignKeys: true,
    // Each sync replaces these rows, so nothing outside refers to one by id. The random
    // ids and their index were a fifth of the largest table. The column stays, empty: an
    // older version still writes it. No read finds rows by query alone, so that index goes too.
    statements: [
      `DROP TABLE IF EXISTS gsc_search_data_v251`,
      `CREATE TABLE gsc_search_data_v251 (
        row_id        INTEGER PRIMARY KEY,
        id            TEXT,
        project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        sync_run_id   TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        date          TEXT NOT NULL,
        query         TEXT NOT NULL,
        page          TEXT NOT NULL,
        country       TEXT,
        device        TEXT,
        clicks        INTEGER NOT NULL DEFAULT 0,
        impressions   INTEGER NOT NULL DEFAULT 0,
        ctr           TEXT NOT NULL DEFAULT '0',
        position      TEXT NOT NULL DEFAULT '0',
        created_at    TEXT NOT NULL
      )`,
      `INSERT INTO gsc_search_data_v251 (project_id, sync_run_id, date, query, page, country, device, clicks, impressions, ctr, position, created_at)
       SELECT project_id, sync_run_id, date, query, page, country, device, clicks, impressions, ctr, position, created_at FROM gsc_search_data`,
      `DROP TABLE gsc_search_data`,
      `ALTER TABLE gsc_search_data_v251 RENAME TO gsc_search_data`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_search_project_date ON gsc_search_data(project_id, date)`,
      `CREATE INDEX IF NOT EXISTS idx_gsc_search_run ON gsc_search_data(sync_run_id)`,
    ],
  },
  {
    version: 252,
    name: 'site-crawl-links-removed-at',
    statements: [
      `ALTER TABLE site_crawl_snapshots ADD COLUMN links_removed_at TEXT`,
    ],
  },
  {
    version: 253,
    name: 'create-project-notes',
    statements: [
      `CREATE TABLE IF NOT EXISTS project_notes (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        occurred_on TEXT NOT NULL,
        body TEXT NOT NULL,
        client_visible INTEGER NOT NULL DEFAULT 0,
        author_id TEXT,
        author_name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_project_notes_project_occurred
       ON project_notes (project_id, occurred_on DESC, created_at DESC)`,
    ],
  },
  {
    version: 254,
    name: 'ga-page-metrics',
    statements: [
      `CREATE TABLE IF NOT EXISTS ga_page_windows (
        id TEXT PRIMARY KEY NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        property_id TEXT NOT NULL,
        window_key TEXT NOT NULL CHECK (window_key IN ('7d', '30d', '90d', '180d')),
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        time_zone TEXT,
        report_definition TEXT,
        total_sessions INTEGER NOT NULL DEFAULT 0,
        total_active_users INTEGER NOT NULL DEFAULT 0,
        total_views INTEGER NOT NULL DEFAULT 0,
        total_engagement_seconds REAL NOT NULL DEFAULT 0,
        report_row_count INTEGER NOT NULL DEFAULT 0,
        rows_capped INTEGER NOT NULL DEFAULT 0,
        subject_to_thresholding INTEGER NOT NULL DEFAULT 0,
        data_loss_from_other_row INTEGER NOT NULL DEFAULT 0,
        synced_at TEXT NOT NULL,
        sync_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        CHECK (total_sessions >= 0 AND total_active_users >= 0 AND total_views >= 0 AND total_engagement_seconds >= 0 AND report_row_count >= 0)
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_page_windows_project_window ON ga_page_windows (project_id, window_key)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_page_windows_run ON ga_page_windows (sync_run_id)`,
      `CREATE TABLE IF NOT EXISTS ga_page_metrics (
        id TEXT PRIMARY KEY NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        window_key TEXT NOT NULL CHECK (window_key IN ('7d', '30d', '90d', '180d')),
        page_path TEXT NOT NULL,
        sessions INTEGER NOT NULL DEFAULT 0,
        active_users INTEGER NOT NULL DEFAULT 0,
        views INTEGER NOT NULL DEFAULT 0,
        engagement_seconds REAL NOT NULL DEFAULT 0,
        synced_at TEXT NOT NULL,
        sync_run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        CHECK (sessions >= 0 AND active_users >= 0 AND views >= 0 AND engagement_seconds >= 0)
      )`,
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_ga_page_metrics_grain ON ga_page_metrics (project_id, window_key, page_path)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_page_metrics_order ON ga_page_metrics (project_id, window_key, views)`,
      `CREATE INDEX IF NOT EXISTS idx_ga_page_metrics_run ON ga_page_metrics (sync_run_id)`,
    ],
  },
  {
    version: 255,
    name: 'add-backlink-domain-ranks',
    statements: [
      `CREATE TABLE IF NOT EXISTS backlink_domain_ranks (
        domain TEXT NOT NULL,
        release_id TEXT NOT NULL,
        rank INTEGER,
        harmonic_centrality REAL,
        domain_authority INTEGER,
        fetched_at TEXT NOT NULL,
        PRIMARY KEY (domain, release_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_backlink_domain_ranks_release
        ON backlink_domain_ranks (release_id)`,
    ],
  },
  {
    version: 256,
    name: 'gsc-report-details',
    // No backfill: the next sync reads what Google still keeps.
    statements: [
      `CREATE TABLE IF NOT EXISTS gsc_report_breakdowns (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        scope TEXT NOT NULL,
        type TEXT NOT NULL,
        dimension TEXT NOT NULL,
        date TEXT NOT NULL,
        value TEXT NOT NULL,
        clicks INTEGER NOT NULL,
        impressions INTEGER NOT NULL,
        position REAL,
        PRIMARY KEY (project_id, scope, type, dimension, date, value)
      ) WITHOUT ROWID`,
    ],
    run: (db) => {
      // A database that opened an earlier v8 preview can be past v249 without its tables.
      // v258 then makes them and runs this again.
      if (!tableExists(db, 'gsc_surface_coverage')) return
      runStatements(db, [
        'ALTER TABLE gsc_surface_daily_totals ADD COLUMN position REAL',
        'ALTER TABLE gsc_surface_daily_totals ADD COLUMN aggregation TEXT',
        'ALTER TABLE gsc_surface_coverage ADD COLUMN detailed_from TEXT',
        'ALTER TABLE gsc_surface_coverage ADD COLUMN detailed_through TEXT',
      ])
    },
  },
  {
    version: 257,
    name: 'v8-preview-report-days',
    statements: [],
    run: moveV8PreviewReportDays,
  },
  {
    version: 258,
    name: 'v8-preview-repair',
    // v242 to v257 again. v8's own migrations took their numbers from 242 up,
    // and each release on main that used one of those numbers moved them on, so
    // v8 previews reached 255 under several numberings. Only versions above the
    // highest applied one run, so a database that opened a v8 preview skipped
    // some of main's, and one that ran main first skipped some of v8's.
    // Everywhere else their tables, columns and indexes exist: a no-op. v250 and
    // v251 copy whole tables, so those run only where they were skipped.
    disableForeignKeys: true,
    statements: [],
    run: (db) => {
      const copied = new Map([[250, tableExists(db, 'traffic_verification_manifests')], [251, columnExists(db, 'gsc_search_data', 'row_id')]])
      for (const skipped of MIGRATION_VERSIONS.filter(({ version }) => version >= 242 && version < 258 && !copied.get(version))) {
        runStatements(db, skipped.statements)
        skipped.run?.(db)
      }
    },
  },
]

function sqlJsonStringArrayText(expr: string): string {
  return `CASE WHEN json_valid(${expr}) AND json_type(${expr}) = 'array' THEN COALESCE((SELECT group_concat(value, ', ') FROM json_each(${expr}) WHERE type = 'text'), '') ELSE '' END`
}

function sqlSnapshotSearchQueriesText(rawExpr: string, evidenceExpr: string): string {
  return `CASE
    WHEN json_valid(${rawExpr}) AND json_type(${rawExpr}) = 'object' AND json_type(${rawExpr}, '$.searchQueries') = 'array' AND json_array_length(${rawExpr}, '$.searchQueries') > 0
      THEN COALESCE((SELECT group_concat(value, ', ') FROM json_each(${rawExpr}, '$.searchQueries') WHERE type = 'text'), '')
    WHEN json_valid(${evidenceExpr}) AND json_type(${evidenceExpr}) = 'object' AND json_type(${evidenceExpr}, '$.searchQueries') = 'array'
      THEN COALESCE((SELECT group_concat(value, ', ') FROM json_each(${evidenceExpr}, '$.searchQueries') WHERE type = 'text'), '')
    ELSE ''
  END`
}

function sqlResearchSearchQueriesText(searchQueriesExpr: string, evidenceExpr: string): string {
  return `CASE
    WHEN json_valid(${searchQueriesExpr}) AND json_type(${searchQueriesExpr}) = 'array' AND json_array_length(${searchQueriesExpr}) > 0
      THEN COALESCE((SELECT group_concat(value, ', ') FROM json_each(${searchQueriesExpr}) WHERE type = 'text'), '')
    WHEN json_valid(${evidenceExpr}) AND json_type(${evidenceExpr}) = 'object' AND json_type(${evidenceExpr}, '$.searchQueries') = 'array'
      THEN COALESCE((SELECT group_concat(value, ', ') FROM json_each(${evidenceExpr}, '$.searchQueries') WHERE type = 'text'), '')
    ELSE ''
  END`
}

function sqlSocialCommunityText(communityExpr: string, hashtagsExpr: string): string {
  return `TRIM(
    COALESCE(${communityExpr}, '') ||
    CASE
      WHEN json_valid(${hashtagsExpr}) AND json_type(${hashtagsExpr}) = 'array' AND json_array_length(${hashtagsExpr}) > 0
        THEN ' ' || COALESCE((SELECT group_concat(value, ' ') FROM json_each(${hashtagsExpr}) WHERE type = 'text'), '')
      ELSE ''
    END
  )`
}

function sqlSocialAuthorText(handleExpr: string, nameExpr: string): string {
  return `TRIM(COALESCE(${handleExpr}, '') || CASE WHEN COALESCE(${nameExpr}, '') <> '' THEN ' ' || ${nameExpr} ELSE '' END)`
}

function sqlAgentMessagesText(messagesExpr: string): string {
  // Guard every `json_extract` / `json_type` / `json_each` on nested elements
  // inside `CASE WHEN <alias>.type = 'object'` (never a `WHERE` predicate that
  // SQLite's planner could reorder). Legacy transcripts can store plain strings
  // or non-object scalars in `messages` or `content` arrays; passing a plain
  // string `value` from `json_each` into `json_extract` throws `malformed JSON`.
  return `CASE
    WHEN json_valid(${messagesExpr}) AND json_type(${messagesExpr}) = 'array'
      THEN COALESCE((
        SELECT group_concat(
          NULLIF(TRIM(CASE
            WHEN m.type = 'text' THEN m.value
            WHEN m.type = 'object' THEN CASE
              WHEN json_extract(m.value, '$.role') IN ('user', 'assistant') THEN CASE
                WHEN json_type(m.value, '$.content') = 'text' THEN json_extract(m.value, '$.content')
                WHEN json_type(m.value, '$.content') = 'array' THEN COALESCE((
                  SELECT group_concat(
                    NULLIF(TRIM(CASE
                      WHEN b.type = 'text' THEN b.value
                      WHEN b.type = 'object' THEN CASE
                        WHEN json_extract(b.value, '$.type') = 'text'
                          AND json_type(b.value, '$.text') = 'text'
                          THEN json_extract(b.value, '$.text')
                        ELSE ''
                      END
                      ELSE ''
                    END), ''),
                    ' '
                  )
                  FROM json_each(m.value, '$.content') AS b
                ), '')
                ELSE ''
              END
              ELSE ''
            END
            ELSE ''
          END), ''),
          ' '
        )
        FROM json_each(${messagesExpr}) AS m
      ), '')
    ELSE ''
  END`
}

function sqlSnapshotQueryText(queryTextExpr: string, queryIdExpr: string): string {
  return `COALESCE(NULLIF(TRIM(${queryTextExpr}), ''), (SELECT q.query FROM queries q WHERE q.id = ${queryIdExpr}), '')`
}

function sqlInsightRecommendationText(expr: string): string {
  return `CASE
    WHEN json_valid(${expr}) AND json_type(${expr}) = 'object'
      THEN TRIM(
        CASE WHEN json_type(${expr}, '$.action') = 'text' THEN json_extract(${expr}, '$.action') ELSE '' END ||
        CASE WHEN json_type(${expr}, '$.target') = 'text' AND json_extract(${expr}, '$.target') <> '' THEN ' ' || json_extract(${expr}, '$.target') ELSE '' END ||
        CASE WHEN json_type(${expr}, '$.reason') = 'text' AND json_extract(${expr}, '$.reason') <> '' THEN ' ' || json_extract(${expr}, '$.reason') ELSE '' END
      )
    ELSE COALESCE(${expr}, '')
  END`
}

function sqlInsightCauseText(expr: string): string {
  return `CASE
    WHEN json_valid(${expr}) AND json_type(${expr}) = 'object'
      THEN TRIM(
        CASE WHEN json_type(${expr}, '$.cause') = 'text' THEN json_extract(${expr}, '$.cause') ELSE '' END ||
        CASE WHEN json_type(${expr}, '$.competitorDomain') = 'text' AND json_extract(${expr}, '$.competitorDomain') <> '' THEN ' ' || json_extract(${expr}, '$.competitorDomain') ELSE '' END ||
        CASE WHEN json_type(${expr}, '$.details') = 'text' AND json_extract(${expr}, '$.details') <> '' THEN ' ' || json_extract(${expr}, '$.details') ELSE '' END
      )
    ELSE COALESCE(${expr}, '')
  END`
}

function sqlUpsertSnapshotSearchDoc(ref: 'NEW'): string {
  return `INSERT INTO project_search_docs (
    project_id, doc_kind, doc_id, provider, query_id, query_text, title_text, body_text,
    cited_domains, cited_urls, search_queries, recommendation, cause, created_at
  ) VALUES (
    (SELECT r.project_id FROM runs r WHERE r.id = ${ref}.run_id),
    'snapshot',
    ${ref}.id,
    LOWER(TRIM(COALESCE(${ref}.provider, ''))),
    CASE WHEN NULLIF(TRIM(${ref}.query_text), '') IS NULL THEN ${ref}.query_id ELSE NULL END,
    ${sqlSnapshotQueryText(`${ref}.query_text`, `${ref}.query_id`)},
    '',
    COALESCE(${ref}.answer_text, ''),
    ${sqlJsonStringArrayText(`${ref}.cited_domains`)},
    ${sqlJsonStringArrayText(`${ref}.cited_urls`)},
    ${sqlSnapshotSearchQueriesText(`${ref}.raw_response`, `${ref}.answer_evidence`)},
    '',
    '',
    ${ref}.created_at
  )
  ON CONFLICT(doc_kind, doc_id) DO UPDATE SET
    project_id = excluded.project_id,
    provider = excluded.provider,
    query_id = excluded.query_id,
    query_text = excluded.query_text,
    body_text = excluded.body_text,
    cited_domains = excluded.cited_domains,
    cited_urls = excluded.cited_urls,
    search_queries = excluded.search_queries,
    created_at = excluded.created_at;`
}

function sqlUpsertInsightSearchDoc(ref: 'NEW'): string {
  return `INSERT INTO project_search_docs (
    project_id, doc_kind, doc_id, provider, query_text, title_text, body_text,
    cited_domains, cited_urls, search_queries, recommendation, cause, created_at
  ) VALUES (
    ${ref}.project_id,
    'insight',
    ${ref}.id,
    LOWER(TRIM(COALESCE(${ref}.provider, ''))),
    COALESCE(${ref}.query, ''),
    COALESCE(${ref}.title, ''),
    '',
    '',
    '',
    '',
    ${sqlInsightRecommendationText(`${ref}.recommendation`)},
    ${sqlInsightCauseText(`${ref}.cause`)},
    ${ref}.created_at
  )
  ON CONFLICT(doc_kind, doc_id) DO UPDATE SET
    project_id = excluded.project_id,
    provider = excluded.provider,
    query_text = excluded.query_text,
    title_text = excluded.title_text,
    recommendation = excluded.recommendation,
    cause = excluded.cause,
    created_at = excluded.created_at;`
}

function sqlUpsertResearchSearchDoc(ref: 'NEW'): string {
  return `INSERT INTO project_search_docs (
    project_id, doc_kind, doc_id, provider, query_text, title_text, body_text,
    cited_domains, cited_urls, search_queries, recommendation, cause, created_at
  ) VALUES (
    (SELECT rr.project_id FROM research_runs rr WHERE rr.id = ${ref}.research_run_id),
    'research',
    ${ref}.id,
    LOWER(TRIM(COALESCE((SELECT rr.provider FROM research_runs rr WHERE rr.id = ${ref}.research_run_id), ''))),
    COALESCE(${ref}.query_text, ''),
    '',
    COALESCE(${ref}.answer_text, ''),
    ${sqlJsonStringArrayText(`${ref}.cited_domains`)},
    '',
    ${sqlResearchSearchQueriesText(`${ref}.search_queries`, `${ref}.answer_evidence`)},
    '',
    '',
    ${ref}.created_at
  )
  ON CONFLICT(doc_kind, doc_id) DO UPDATE SET
    project_id = excluded.project_id,
    provider = excluded.provider,
    query_text = excluded.query_text,
    body_text = excluded.body_text,
    cited_domains = excluded.cited_domains,
    search_queries = excluded.search_queries,
    created_at = excluded.created_at;`
}

function sqlUpsertSocialSearchDoc(ref: 'NEW'): string {
  return `INSERT INTO project_search_docs (
    project_id, doc_kind, doc_id, query_text, title_text, body_text,
    cited_domains, cited_urls, search_queries, recommendation, cause, created_at
  ) VALUES (
    ${ref}.project_id,
    'social',
    ${ref}.id,
    COALESCE(${ref}.matched_query, ''),
    COALESCE(${ref}.content_title, ''),
    COALESCE(${ref}.content_text, ''),
    ${sqlSocialCommunityText(`${ref}.community`, `${ref}.hashtags`)},
    ${sqlJsonStringArrayText(`${ref}.linked_urls`)},
    '',
    '',
    ${sqlSocialAuthorText(`${ref}.author_handle`, `${ref}.author_name`)},
    ${ref}.created_at
  )
  ON CONFLICT(doc_kind, doc_id) DO UPDATE SET
    project_id = excluded.project_id,
    query_text = excluded.query_text,
    title_text = excluded.title_text,
    body_text = excluded.body_text,
    cited_domains = excluded.cited_domains,
    cited_urls = excluded.cited_urls,
    cause = excluded.cause,
    created_at = excluded.created_at;`
}

function sqlUpsertReviewSearchDoc(ref: 'NEW'): string {
  return `INSERT INTO project_search_docs (
    project_id, doc_kind, doc_id, query_text, title_text, body_text,
    cited_domains, cited_urls, search_queries, recommendation, cause, created_at
  ) VALUES (
    ${ref}.project_id,
    'review',
    ${ref}.id,
    '',
    COALESCE(${ref}.reviewer_name, ''),
    COALESCE(${ref}.comment, ''),
    '',
    '',
    '',
    COALESCE(${ref}.reply_comment, ''),
    '',
    ${ref}.update_time
  )
  ON CONFLICT(doc_kind, doc_id) DO UPDATE SET
    project_id = excluded.project_id,
    title_text = excluded.title_text,
    body_text = excluded.body_text,
    recommendation = excluded.recommendation,
    created_at = excluded.created_at;`
}

function sqlUpsertAgentMemorySearchDoc(ref: 'NEW'): string {
  return `INSERT INTO agent_search_docs (
    project_id, doc_kind, doc_id, title_text, body_text, updated_at
  ) VALUES (
    ${ref}.project_id, 'memory', ${ref}.id, COALESCE(${ref}.key, ''), COALESCE(${ref}.value, ''), ${ref}.updated_at
  )
  ON CONFLICT(doc_kind, doc_id) DO UPDATE SET
    project_id = excluded.project_id,
    title_text = excluded.title_text,
    body_text = excluded.body_text,
    updated_at = excluded.updated_at;`
}

function sqlUpsertAgentSessionSearchDoc(ref: 'NEW'): string {
  return `INSERT INTO agent_search_docs (
    project_id, doc_kind, doc_id, title_text, body_text, updated_at
  ) VALUES (
    ${ref}.project_id, 'session', ${ref}.id, '', ${sqlAgentMessagesText(`${ref}.messages`)}, ${ref}.updated_at
  )
  ON CONFLICT(doc_kind, doc_id) DO UPDATE SET
    project_id = excluded.project_id,
    body_text = excluded.body_text,
    updated_at = excluded.updated_at;`
}

function sqlUpsertAgentConversationSearchDoc(ref: 'NEW'): string {
  return `INSERT INTO agent_search_docs (
    project_id, doc_kind, doc_id, title_text, body_text, updated_at
  ) VALUES (
    ${ref}.project_id, 'conversation', ${ref}.id, COALESCE(${ref}.title, ''), ${sqlAgentMessagesText(`${ref}.messages`)}, ${ref}.updated_at
  )
  ON CONFLICT(doc_kind, doc_id) DO UPDATE SET
    project_id = excluded.project_id,
    title_text = excluded.title_text,
    body_text = excluded.body_text,
    updated_at = excluded.updated_at;`
}

/**
 * v226: install source-table sync triggers for `project_search_docs` and
 * `agent_search_docs`. Guarded by `tableExists` so partial legacy databases
 * stamped past earlier migrations (e.g. a v46 fixture without `agent_memory`
 * or `agent_sessions`) upgrade cleanly without failing on absent tables.
 */
function installSearchTriggers(tx: MigrationDb): void {
  if (tableExists(tx, 'query_snapshots') && tableExists(tx, 'runs') && tableExists(tx, 'queries')) {
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS query_snapshots_search_ai AFTER INSERT ON query_snapshots
      WHEN EXISTS (SELECT 1 FROM runs r WHERE r.id = NEW.run_id)
      BEGIN
        ${sqlUpsertSnapshotSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS query_snapshots_search_au
      AFTER UPDATE OF provider, query_id, query_text, answer_text, cited_domains, cited_urls, raw_response, answer_evidence, created_at ON query_snapshots
      WHEN EXISTS (SELECT 1 FROM runs r WHERE r.id = NEW.run_id)
      BEGIN
        ${sqlUpsertSnapshotSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS query_snapshots_search_ad AFTER DELETE ON query_snapshots
      BEGIN
        DELETE FROM project_search_docs WHERE doc_kind = 'snapshot' AND doc_id = OLD.id;
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS queries_search_au AFTER UPDATE OF query ON queries
      BEGIN
        UPDATE project_search_docs
           SET query_text = NEW.query
         WHERE doc_kind = 'snapshot'
           AND query_id = NEW.id;
      END`))
  }
  if (tableExists(tx, 'insights')) {
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS insights_search_ai AFTER INSERT ON insights
      BEGIN
        ${sqlUpsertInsightSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS insights_search_au
      AFTER UPDATE OF provider, title, query, recommendation, cause, created_at ON insights
      BEGIN
        ${sqlUpsertInsightSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS insights_search_ad AFTER DELETE ON insights
      BEGIN
        DELETE FROM project_search_docs WHERE doc_kind = 'insight' AND doc_id = OLD.id;
      END`))
  }
  if (tableExists(tx, 'research_run_queries') && tableExists(tx, 'research_runs')) {
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS research_run_queries_search_ai AFTER INSERT ON research_run_queries
      WHEN EXISTS (SELECT 1 FROM research_runs rr WHERE rr.id = NEW.research_run_id)
      BEGIN
        ${sqlUpsertResearchSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS research_run_queries_search_au
      AFTER UPDATE OF query_text, answer_text, cited_domains, search_queries, answer_evidence, created_at ON research_run_queries
      WHEN EXISTS (SELECT 1 FROM research_runs rr WHERE rr.id = NEW.research_run_id)
      BEGIN
        ${sqlUpsertResearchSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS research_run_queries_search_ad AFTER DELETE ON research_run_queries
      BEGIN
        DELETE FROM project_search_docs WHERE doc_kind = 'research' AND doc_id = OLD.id;
      END`))
  }
  if (tableExists(tx, 'social_mentions')) {
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS social_mentions_search_ai AFTER INSERT ON social_mentions
      BEGIN
        ${sqlUpsertSocialSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS social_mentions_search_au
      AFTER UPDATE OF matched_query, author_handle, author_name, content_title, content_text, linked_urls, community, hashtags, created_at ON social_mentions
      BEGIN
        ${sqlUpsertSocialSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS social_mentions_search_ad AFTER DELETE ON social_mentions
      BEGIN
        DELETE FROM project_search_docs WHERE doc_kind = 'social' AND doc_id = OLD.id;
      END`))
  }
  if (tableExists(tx, 'gbp_reviews')) {
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS gbp_reviews_search_ai AFTER INSERT ON gbp_reviews
      BEGIN
        ${sqlUpsertReviewSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS gbp_reviews_search_au
      AFTER UPDATE OF comment, reply_comment, reviewer_name, update_time ON gbp_reviews
      BEGIN
        ${sqlUpsertReviewSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS gbp_reviews_search_ad AFTER DELETE ON gbp_reviews
      BEGIN
        DELETE FROM project_search_docs WHERE doc_kind = 'review' AND doc_id = OLD.id;
      END`))
  }
  if (tableExists(tx, 'agent_memory')) {
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS agent_memory_search_ai AFTER INSERT ON agent_memory
      BEGIN
        ${sqlUpsertAgentMemorySearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS agent_memory_search_au AFTER UPDATE OF key, value, updated_at ON agent_memory
      BEGIN
        ${sqlUpsertAgentMemorySearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS agent_memory_search_ad AFTER DELETE ON agent_memory
      BEGIN
        DELETE FROM agent_search_docs WHERE doc_kind = 'memory' AND doc_id = OLD.id;
      END`))
  }
  if (tableExists(tx, 'agent_sessions')) {
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS agent_sessions_search_ai AFTER INSERT ON agent_sessions
      BEGIN
        ${sqlUpsertAgentSessionSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS agent_sessions_search_au AFTER UPDATE OF messages, updated_at ON agent_sessions
      BEGIN
        ${sqlUpsertAgentSessionSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS agent_sessions_search_ad AFTER DELETE ON agent_sessions
      BEGIN
        DELETE FROM agent_search_docs WHERE doc_kind = 'session' AND doc_id = OLD.id;
      END`))
  }
  if (tableExists(tx, 'agent_conversations')) {
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS agent_conversations_search_ai AFTER INSERT ON agent_conversations
      BEGIN
        ${sqlUpsertAgentConversationSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS agent_conversations_search_au AFTER UPDATE OF title, messages, updated_at ON agent_conversations
      BEGIN
        ${sqlUpsertAgentConversationSearchDoc('NEW')}
      END`))
    tx.run(sql.raw(`CREATE TRIGGER IF NOT EXISTS agent_conversations_search_ad AFTER DELETE ON agent_conversations
      BEGIN
        DELETE FROM agent_search_docs WHERE doc_kind = 'conversation' AND doc_id = OLD.id;
      END`))
  }
}

/**
 * v226: populate `project_search_docs` (and via its `AFTER INSERT` trigger,
 * `project_search_fts`) from pre-existing snapshots, insights, research
 * queries, social mentions, and GBP reviews. Idempotent via `INSERT OR IGNORE`.
 */
function backfillProjectSearchDocs(tx: MigrationDb): void {
  if (tableExists(tx, 'query_snapshots') && tableExists(tx, 'runs') && tableExists(tx, 'queries')) {
    tx.run(sql.raw(`
      INSERT OR IGNORE INTO project_search_docs (
        project_id, doc_kind, doc_id, provider, query_id, query_text, title_text, body_text,
        cited_domains, cited_urls, search_queries, recommendation, cause, created_at
      )
      SELECT
        r.project_id,
        'snapshot',
        qs.id,
        LOWER(TRIM(COALESCE(qs.provider, ''))),
        CASE WHEN NULLIF(TRIM(qs.query_text), '') IS NULL THEN qs.query_id ELSE NULL END,
        ${sqlSnapshotQueryText('qs.query_text', 'qs.query_id')},
        '',
        COALESCE(qs.answer_text, ''),
        ${sqlJsonStringArrayText('qs.cited_domains')},
        ${sqlJsonStringArrayText('qs.cited_urls')},
        ${sqlSnapshotSearchQueriesText('qs.raw_response', 'qs.answer_evidence')},
        '',
        '',
        qs.created_at
      FROM query_snapshots qs
      INNER JOIN runs r ON r.id = qs.run_id
    `))
  }
  if (tableExists(tx, 'insights')) {
    tx.run(sql.raw(`
      INSERT OR IGNORE INTO project_search_docs (
        project_id, doc_kind, doc_id, provider, query_text, title_text, body_text,
        cited_domains, cited_urls, search_queries, recommendation, cause, created_at
      )
      SELECT
        i.project_id,
        'insight',
        i.id,
        LOWER(TRIM(COALESCE(i.provider, ''))),
        COALESCE(i.query, ''),
        COALESCE(i.title, ''),
        '',
        '',
        '',
        '',
        ${sqlInsightRecommendationText('i.recommendation')},
        ${sqlInsightCauseText('i.cause')},
        i.created_at
      FROM insights i
    `))
  }
  if (tableExists(tx, 'research_run_queries') && tableExists(tx, 'research_runs')) {
    tx.run(sql.raw(`
      INSERT OR IGNORE INTO project_search_docs (
        project_id, doc_kind, doc_id, provider, query_text, title_text, body_text,
        cited_domains, cited_urls, search_queries, recommendation, cause, created_at
      )
      SELECT
        rr.project_id,
        'research',
        rq.id,
        LOWER(TRIM(COALESCE(rr.provider, ''))),
        COALESCE(rq.query_text, ''),
        '',
        COALESCE(rq.answer_text, ''),
        ${sqlJsonStringArrayText('rq.cited_domains')},
        '',
        ${sqlResearchSearchQueriesText('rq.search_queries', 'rq.answer_evidence')},
        '',
        '',
        rq.created_at
      FROM research_run_queries rq
      INNER JOIN research_runs rr ON rr.id = rq.research_run_id
    `))
  }
  if (tableExists(tx, 'social_mentions')) {
    tx.run(sql.raw(`
      INSERT OR IGNORE INTO project_search_docs (
        project_id, doc_kind, doc_id, query_text, title_text, body_text,
        cited_domains, cited_urls, search_queries, recommendation, cause, created_at
      )
      SELECT
        sm.project_id,
        'social',
        sm.id,
        COALESCE(sm.matched_query, ''),
        COALESCE(sm.content_title, ''),
        COALESCE(sm.content_text, ''),
        ${sqlSocialCommunityText('sm.community', 'sm.hashtags')},
        ${sqlJsonStringArrayText('sm.linked_urls')},
        '',
        '',
        ${sqlSocialAuthorText('sm.author_handle', 'sm.author_name')},
        sm.created_at
      FROM social_mentions sm
    `))
  }
  if (tableExists(tx, 'gbp_reviews')) {
    tx.run(sql.raw(`
      INSERT OR IGNORE INTO project_search_docs (
        project_id, doc_kind, doc_id, query_text, title_text, body_text,
        cited_domains, cited_urls, search_queries, recommendation, cause, created_at
      )
      SELECT
        gr.project_id,
        'review',
        gr.id,
        '',
        COALESCE(gr.reviewer_name, ''),
        COALESCE(gr.comment, ''),
        '',
        '',
        '',
        COALESCE(gr.reply_comment, ''),
        '',
        gr.update_time
      FROM gbp_reviews gr
    `))
  }
}

/**
 * v226: populate admin-only `agent_search_docs` (and `agent_search_fts`) from
 * pre-existing Aero memory notes, active sessions, and archived conversations.
 */
function backfillAgentSearchDocs(tx: MigrationDb): void {
  if (tableExists(tx, 'agent_memory')) {
    tx.run(sql.raw(`
      INSERT OR IGNORE INTO agent_search_docs (project_id, doc_kind, doc_id, title_text, body_text, updated_at)
      SELECT project_id, 'memory', id, COALESCE(key, ''), COALESCE(value, ''), updated_at
      FROM agent_memory
    `))
  }
  if (tableExists(tx, 'agent_sessions')) {
    tx.run(sql.raw(`
      INSERT OR IGNORE INTO agent_search_docs (project_id, doc_kind, doc_id, title_text, body_text, updated_at)
      SELECT project_id, 'session', id, '', ${sqlAgentMessagesText('messages')}, updated_at
      FROM agent_sessions
    `))
  }
  if (tableExists(tx, 'agent_conversations')) {
    tx.run(sql.raw(`
      INSERT OR IGNORE INTO agent_search_docs (project_id, doc_kind, doc_id, title_text, body_text, updated_at)
      SELECT project_id, 'conversation', id, COALESCE(title, ''), ${sqlAgentMessagesText('messages')}, updated_at
      FROM agent_conversations
    `))
  }
}

/** v222: the hourly tables holding a hosted browser agent's hours, counted or judged likely fake. */
const V222_BROWSER_AGENT_HOURLY_TABLES = ['ai_user_fetch_events_hourly', 'ai_user_fetch_likely_fake_hourly'] as const

/**
 * v222: set `traffic_sources.ai_user_fetch_older_count_until` to the end of
 * the source's last hour holding a hosted browser agent's rows, counted or
 * likely fake, or to the upgrade time if that is earlier: the hours before it
 * were counted under the older rules. Sources holding no such row stay NULL.
 * The bot ids are the classifier rules' at this version. Claude-Agent's hours
 * from before it had a rule are unrecognized-agent rows; the stored traffic
 * pass stamps their source when it moves them in. One pass: each table is
 * scanned once for the last hour per source, then one update joins by source
 * id. A rerun keeps a stamp already set.
 */
function stampBrowserAgentOlderCount(tx: MigrationDb, upgradedAt: string): void {
  const lastHours = V222_BROWSER_AGENT_HOURLY_TABLES
    .filter(table => tableExists(tx, table))
    .map(table => `SELECT source_id, MAX(ts_hour) AS ts_hour FROM ${table}
      WHERE bot_id IN ('google-agent', 'claude-agent') GROUP BY source_id`)
  if (lastHours.length === 0) return
  tx.run(sql`UPDATE traffic_sources
    SET ai_user_fetch_older_count_until = min(${upgradedAt}, last_hour.hour_end)
    FROM (
      SELECT source_id, strftime('%Y-%m-%dT%H:%M:%fZ', MAX(ts_hour), '+1 hour') AS hour_end
      FROM (${sql.raw(lastHours.join(' UNION ALL '))})
      GROUP BY source_id
    ) AS last_hour
    WHERE traffic_sources.id = last_hour.source_id
      AND traffic_sources.ai_user_fetch_older_count_until IS NULL`)
}

/**
 * v221: move stored Claude-SearchBot crawler hits from `anthropic-claudebot`
 * to `claude-searchbot`. The crawler table is scanned once, into a temporary
 * list of the rows to move; their provenance rows are then found by key. The
 * copy adds into a row already under the new id, and deleting the old rows
 * removes their provenance rows through the foreign key's cascade (v139), as
 * every other deleter of this table relies on. A rerun finds nothing to move.
 */
function moveClaudeSearchBotRows(tx: MigrationDb): void {
  if (tableExists(tx, 'crawler_events_hourly')) {
    tx.run(sql.raw('DROP TABLE IF EXISTS temp.v221_moved'))
    tx.run(sql.raw(
      `CREATE TEMP TABLE v221_moved AS
         SELECT rowid AS rid, project_id, source_id, ts_hour, verification_status, path_normalized, status
           FROM crawler_events_hourly
          WHERE bot_id = 'anthropic-claudebot' AND sampled_user_agent LIKE '%Claude-SearchBot/%'`,
    ))
    // `WHERE true` keeps SQLite from reading the upsert's ON as the join's.
    tx.run(sql.raw(
      `INSERT INTO crawler_events_hourly (project_id, source_id, ts_hour, bot_id, operator, verification_status, path_normalized, status, hits, sampled_user_agent, created_at, updated_at)
       SELECT c.project_id, c.source_id, c.ts_hour, 'claude-searchbot', c.operator, c.verification_status, c.path_normalized, c.status, c.hits, c.sampled_user_agent, c.created_at, c.updated_at
         FROM v221_moved t JOIN crawler_events_hourly c ON c.rowid = t.rid
        WHERE true
       ON CONFLICT (project_id, source_id, ts_hour, bot_id, verification_status, path_normalized, status)
       DO UPDATE SET hits = crawler_events_hourly.hits + excluded.hits,
                     updated_at = max(crawler_events_hourly.updated_at, excluded.updated_at)`,
    ))
    if (tableExists(tx, 'crawler_verification_manifests_hourly')) {
      tx.run(sql.raw(
        `INSERT INTO crawler_verification_manifests_hourly (project_id, source_id, ts_hour, bot_id, verification_status, path_normalized, status, manifest_id, manifest_json, hits, created_at, updated_at)
         SELECT m.project_id, m.source_id, m.ts_hour, 'claude-searchbot', m.verification_status, m.path_normalized, m.status, m.manifest_id, m.manifest_json, m.hits, m.created_at, m.updated_at
           FROM v221_moved t JOIN crawler_verification_manifests_hourly m
             ON m.project_id = t.project_id AND m.source_id = t.source_id AND m.ts_hour = t.ts_hour
            AND m.bot_id = 'anthropic-claudebot' AND m.verification_status = t.verification_status
            AND m.path_normalized = t.path_normalized AND m.status = t.status
          WHERE true
         ON CONFLICT (project_id, source_id, ts_hour, bot_id, verification_status, path_normalized, status, manifest_id)
         DO UPDATE SET hits = crawler_verification_manifests_hourly.hits + excluded.hits,
                       updated_at = max(crawler_verification_manifests_hourly.updated_at, excluded.updated_at)`,
      ))
    }
    tx.run(sql.raw('DELETE FROM crawler_events_hourly WHERE rowid IN (SELECT rid FROM v221_moved)'))
    tx.run(sql.raw('DROP TABLE v221_moved'))
  }
  if (tableExists(tx, 'raw_event_samples')) {
    tx.run(sql.raw(
      `UPDATE raw_event_samples
          SET classifier_details_json = json_set(classifier_details_json,
                '$.crawler.botId', 'claude-searchbot',
                '$.crawler.product', 'Claude-SearchBot',
                '$.crawler.purpose', 'search')
        WHERE event_type = 'crawler'
          AND user_agent LIKE '%Claude-SearchBot/%'
          AND CASE WHEN json_valid(classifier_details_json)
                   THEN json_extract(classifier_details_json, '$.crawler.botId') END = 'anthropic-claudebot'`,
    ))
  }
}

/**
 * v165: rebuilds `llm_usage_events` and `agent_tool_events` without the
 * `agent_session_id -> agent_sessions(id)` foreign key. The project and run keys,
 * every column, default and index are unchanged. Rows are copied verbatim,
 * except that a project or run id that already dangles is nulled (as v60 did)
 * instead of failing the copy. A table that no longer has the key is skipped,
 * so a replay is a no-op.
 */
const AERO_LEDGER_REBUILDS: ReadonlyArray<{ table: string; statements: readonly string[] }> = [
  {
    table: 'llm_usage_events',
    statements: [
      `CREATE TABLE llm_usage_events_v165 (
        id                  TEXT PRIMARY KEY,
        project_id          TEXT REFERENCES projects(id) ON DELETE CASCADE,
        run_id              TEXT REFERENCES runs(id) ON DELETE SET NULL,
        agent_session_id    TEXT,
        feature             TEXT NOT NULL,
        provider            TEXT NOT NULL,
        model               TEXT NOT NULL,
        response_id         TEXT,
        input_tokens        INTEGER NOT NULL DEFAULT 0,
        output_tokens       INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens   INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens  INTEGER NOT NULL DEFAULT 0,
        total_tokens        INTEGER NOT NULL DEFAULT 0,
        cost_millicents     INTEGER NOT NULL DEFAULT 0,
        prompt_family       TEXT,
        prompt_version      TEXT,
        metadata            TEXT,
        created_at          TEXT NOT NULL
      )`,
      `INSERT INTO llm_usage_events_v165 (
        id, project_id, run_id, agent_session_id, feature, provider, model, response_id, input_tokens, output_tokens,
        cache_read_tokens, cache_write_tokens, total_tokens, cost_millicents, prompt_family, prompt_version, metadata, created_at
      )
      SELECT u.id, p.id, r.id, u.agent_session_id, u.feature, u.provider, u.model, u.response_id, u.input_tokens, u.output_tokens,
        u.cache_read_tokens, u.cache_write_tokens, u.total_tokens, u.cost_millicents, u.prompt_family, u.prompt_version, u.metadata, u.created_at
      FROM llm_usage_events u
      LEFT JOIN projects p ON p.id = u.project_id
      LEFT JOIN runs r ON r.id = u.run_id`,
      `DROP TABLE llm_usage_events`,
      `ALTER TABLE llm_usage_events_v165 RENAME TO llm_usage_events`,
      `CREATE INDEX IF NOT EXISTS idx_llm_usage_project_created ON llm_usage_events(project_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_llm_usage_feature_created ON llm_usage_events(feature, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_llm_usage_session_created ON llm_usage_events(agent_session_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_llm_usage_run_created ON llm_usage_events(run_id, created_at)`,
    ],
  },
  {
    table: 'agent_tool_events',
    statements: [
      `CREATE TABLE agent_tool_events_v165 (
        id                    TEXT PRIMARY KEY,
        project_id            TEXT REFERENCES projects(id) ON DELETE CASCADE,
        agent_session_id      TEXT,
        tool_call_id          TEXT NOT NULL,
        tool_name             TEXT NOT NULL,
        assistant_response_id TEXT,
        provider              TEXT,
        model                 TEXT,
        status                TEXT NOT NULL,
        duration_ms           INTEGER NOT NULL DEFAULT 0,
        args_bytes            INTEGER NOT NULL DEFAULT 0,
        result_text_chars     INTEGER NOT NULL DEFAULT 0,
        result_bytes          INTEGER NOT NULL DEFAULT 0,
        metadata              TEXT,
        created_at            TEXT NOT NULL
      )`,
      `INSERT INTO agent_tool_events_v165 (
        id, project_id, agent_session_id, tool_call_id, tool_name, assistant_response_id, provider, model, status,
        duration_ms, args_bytes, result_text_chars, result_bytes, metadata, created_at
      )
      SELECT t.id, p.id, t.agent_session_id, t.tool_call_id, t.tool_name, t.assistant_response_id, t.provider, t.model, t.status,
        t.duration_ms, t.args_bytes, t.result_text_chars, t.result_bytes, t.metadata, t.created_at
      FROM agent_tool_events t
      LEFT JOIN projects p ON p.id = t.project_id`,
      `DROP TABLE agent_tool_events`,
      `ALTER TABLE agent_tool_events_v165 RENAME TO agent_tool_events`,
      `CREATE INDEX IF NOT EXISTS idx_agent_tool_events_project_created ON agent_tool_events(project_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_agent_tool_events_session_created ON agent_tool_events(agent_session_id, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_agent_tool_events_tool_created ON agent_tool_events(tool_name, created_at)`,
      `CREATE INDEX IF NOT EXISTS idx_agent_tool_events_status_created ON agent_tool_events(status, created_at)`,
    ],
  },
]

function dropAeroLedgerConversationKeys(tx: MigrationDb): void {
  for (const ledger of AERO_LEDGER_REBUILDS) {
    const keys = tx.all(sql.raw(`PRAGMA foreign_key_list('${ledger.table}')`)) as Array<{ table: string }>
    if (!keys.some(key => key.table === 'agent_sessions')) continue
    for (const statement of ledger.statements) tx.run(sql.raw(statement))
  }
}

function addRunsMeasurementPlanVersionForeignKey(tx: MigrationDb): void {
  const tableSqlRow = tx.all(sql.raw("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'runs'")) as Array<{ sql: string }>
  const tableSql = tableSqlRow[0]?.sql
  if (!tableSql) throw new Error('Cannot add measurement plan FK: runs table definition is missing')
  if (/FOREIGN KEY\s*\(\s*project_id\s*,\s*measurement_plan_version_id\s*\)/i.test(tableSql)) return

  const closingParen = tableSql.lastIndexOf(')')
  if (closingParen < 0) throw new Error('Cannot add measurement plan FK: unexpected runs table definition')
  const repairedSql = `${tableSql.slice(0, closingParen)}, FOREIGN KEY (project_id, measurement_plan_version_id) REFERENCES measurement_plan_versions(project_id, id)${tableSql.slice(closingParen)}`

  const columns = tx.all(sql.raw("PRAGMA table_info('runs')")) as Array<{ name: string }>
  const columnList = columns.map(column => `"${column.name.replaceAll('"', '""')}"`).join(', ')
  const indexes = tx.all(sql.raw("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'runs' AND sql IS NOT NULL")) as Array<{ name: string; sql: string }>

  rebuildMeasurementTable(tx, 'runs', repairedSql, columnList, indexes)
  // Scoped to the table this function rebuilt. Unscoped, the pragma walks every
  // table in the database, so one pre-existing orphan anywhere aborts the
  // migration and the install can never boot again. Those orphans are not
  // hypothetical here: v98 exists to relink FK-orphaned query_snapshots, and
  // migrations run with foreign keys disabled, so older rows can predate any
  // constraint. This check is meant to catch damage the rebuild itself caused.
  const violations = tx.all(sql.raw("PRAGMA foreign_key_check('runs')"))
  if (violations.length > 0) throw new Error('Measurement-plan migration left foreign-key violations')
}

function rebuildMeasurementTable(
  tx: MigrationDb,
  table: string,
  createSql: string,
  suppliedColumnList?: string,
  suppliedIndexes?: Array<{ name: string; sql: string }>,
): void {
  const temporary = `${table}_v116_target_model`
  const columnList = suppliedColumnList ?? (tx.all(sql.raw(`PRAGMA table_info('${table}')`)) as Array<{ name: string }>)
    .map(column => `"${column.name.replaceAll('"', '""')}"`).join(', ')
  const indexes = suppliedIndexes ?? tx.all(sql.raw(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = '${table}' AND sql IS NOT NULL`)) as Array<{ name: string; sql: string }>
  const temporaryCreateSql = createSql.replace(
    new RegExp(`^CREATE TABLE ${table}\\b`, 'i'),
    `CREATE TABLE ${temporary}`,
  )
  if (temporaryCreateSql === createSql) throw new Error(`Cannot rebuild ${table}: unexpected table definition`)
  for (const index of indexes) tx.run(sql.raw(`DROP INDEX "${index.name.replaceAll('"', '""')}"`))
  tx.run(sql.raw(temporaryCreateSql))
  tx.run(sql.raw(`INSERT INTO ${temporary} (${columnList}) SELECT ${columnList} FROM ${table}`))
  tx.run(sql.raw(`DROP TABLE ${table}`))
  tx.run(sql.raw(`ALTER TABLE ${temporary} RENAME TO ${table}`))
  for (const index of indexes) tx.run(sql.raw(index.sql))
}

/**
 * Rebuilds a backlink table to add the `source` discriminator, make
 * `release_sync_id` nullable, and widen the per-window UNIQUE to include
 * `source`. No-op when the table already carries `source` (replay-safe).
 *
 * The copy hardcodes `source='commoncrawl'` — every pre-v78 row is a Common
 * Crawl row — so it must NOT run over an already-migrated table that may hold
 * real `bing-webmaster` rows. The `columnExists` guard guarantees that.
 *
 * Defensive copy guards (mirroring v58/v60): rows whose `project_id` no longer
 * resolves are dropped (the new column stays NOT NULL); a `release_sync_id`
 * that dangles (pre-FK era / a write with PRAGMA foreign_keys=OFF) is nulled
 * rather than failing the now-validated FK.
 */
function rebuildBacklinkTableWithSource(
  tx: MigrationDb,
  table: 'backlink_domains' | 'backlink_summaries',
): void {
  // The backlink tables are created in v41 (not the bootstrap block), so a DB
  // that recorded a later version without ever running v41 (a synthetic legacy
  // fixture, or a partial install) may not have them yet. Nothing to rebuild —
  // a real upgrade always ran v41 first, so the table exists when it matters.
  if (!tableExists(tx, table)) return
  if (columnExists(tx, table, 'source')) return

  if (table === 'backlink_domains') {
    // Drop any temp table left behind by a crashed/aborted prior apply so a
    // retry rebuilds cleanly instead of failing on a stale CREATE (v53/v58 do
    // the same — the bare CREATE would wedge the migration every boot).
    tx.run(sql.raw(`DROP TABLE IF EXISTS backlink_domains_v78`))
    tx.run(sql.raw(`CREATE TABLE backlink_domains_v78 (
      id               TEXT PRIMARY KEY,
      project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      release_sync_id  TEXT REFERENCES cc_release_syncs(id) ON DELETE CASCADE,
      source           TEXT NOT NULL DEFAULT 'commoncrawl',
      release          TEXT NOT NULL,
      target_domain    TEXT NOT NULL,
      linking_domain   TEXT NOT NULL,
      num_hosts        INTEGER NOT NULL,
      created_at       TEXT NOT NULL
    )`))
    tx.run(sql.raw(`INSERT INTO backlink_domains_v78
        (id, project_id, release_sync_id, source, release, target_domain, linking_domain, num_hosts, created_at)
      SELECT bd.id, bd.project_id,
             CASE WHEN bd.release_sync_id IN (SELECT id FROM cc_release_syncs) THEN bd.release_sync_id ELSE NULL END,
             'commoncrawl', bd.release, bd.target_domain, bd.linking_domain, bd.num_hosts, bd.created_at
      FROM backlink_domains bd
      WHERE bd.project_id IN (SELECT id FROM projects)`))
    tx.run(sql.raw(`DROP TABLE backlink_domains`))
    tx.run(sql.raw(`ALTER TABLE backlink_domains_v78 RENAME TO backlink_domains`))
    tx.run(sql.raw(`CREATE INDEX IF NOT EXISTS idx_backlink_domains_project ON backlink_domains(project_id)`))
    tx.run(sql.raw(`CREATE INDEX IF NOT EXISTS idx_backlink_domains_release_sync ON backlink_domains(release_sync_id)`))
    tx.run(sql.raw(`CREATE INDEX IF NOT EXISTS idx_backlink_domains_project_release ON backlink_domains(project_id, release)`))
    tx.run(sql.raw(`CREATE INDEX IF NOT EXISTS idx_backlink_domains_hosts ON backlink_domains(num_hosts)`))
    tx.run(sql.raw(`CREATE UNIQUE INDEX IF NOT EXISTS idx_backlink_domains_unique ON backlink_domains(project_id, source, release, linking_domain)`))
    return
  }

  tx.run(sql.raw(`DROP TABLE IF EXISTS backlink_summaries_v78`))
  tx.run(sql.raw(`CREATE TABLE backlink_summaries_v78 (
    id                     TEXT PRIMARY KEY,
    project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    release_sync_id        TEXT REFERENCES cc_release_syncs(id) ON DELETE CASCADE,
    source                 TEXT NOT NULL DEFAULT 'commoncrawl',
    release                TEXT NOT NULL,
    target_domain          TEXT NOT NULL,
    total_linking_domains  INTEGER NOT NULL,
    total_hosts            INTEGER NOT NULL,
    top_10_hosts_share     TEXT NOT NULL,
    queried_at             TEXT NOT NULL,
    created_at             TEXT NOT NULL
  )`))
  tx.run(sql.raw(`INSERT INTO backlink_summaries_v78
      (id, project_id, release_sync_id, source, release, target_domain, total_linking_domains, total_hosts, top_10_hosts_share, queried_at, created_at)
    SELECT bs.id, bs.project_id,
           CASE WHEN bs.release_sync_id IN (SELECT id FROM cc_release_syncs) THEN bs.release_sync_id ELSE NULL END,
           'commoncrawl', bs.release, bs.target_domain, bs.total_linking_domains, bs.total_hosts, bs.top_10_hosts_share, bs.queried_at, bs.created_at
    FROM backlink_summaries bs
    WHERE bs.project_id IN (SELECT id FROM projects)`))
  tx.run(sql.raw(`DROP TABLE backlink_summaries`))
  tx.run(sql.raw(`ALTER TABLE backlink_summaries_v78 RENAME TO backlink_summaries`))
  tx.run(sql.raw(`CREATE UNIQUE INDEX IF NOT EXISTS idx_backlink_summaries_project_release ON backlink_summaries(project_id, source, release)`))
  tx.run(sql.raw(`CREATE INDEX IF NOT EXISTS idx_backlink_summaries_project ON backlink_summaries(project_id)`))
}

function addBacklinkSourceDiscriminator(tx: MigrationDb): void {
  rebuildBacklinkTableWithSource(tx, 'backlink_domains')
  rebuildBacklinkTableWithSource(tx, 'backlink_summaries')
}

/**
 * Returns true only when an error (or its cause chain) represents a SQLite
 * "duplicate column name" error — the expected idempotency signal for
 * ALTER TABLE ADD COLUMN statements that have already been applied.
 */
function isDuplicateColumnError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if (err.message.includes('duplicate column name')) return true
  // Drizzle wraps SqliteError in a DrizzleError; check the cause too.
  if (err.cause instanceof Error && err.cause.message.includes('duplicate column name')) return true
  return false
}

/** Runs one version's statements. A column that is already there counts as added. */
function runStatements(db: MigrationDb, statements: readonly string[]): void {
  for (const statement of statements) {
    try {
      db.run(sql.raw(statement))
    } catch (err: unknown) {
      if (!isDuplicateColumnError(err)) throw err
    }
  }
}

export interface LegacyGoogleConnectionRow {
  domain: string
  connectionType: 'gsc' | 'ga4'
  propertyId: string | null
  sitemapUrl: string | null
  accessToken: string | null
  refreshToken: string
  tokenExpiresAt: string | null
  scopes: string[]
  createdAt: string
  updatedAt: string
}

export interface LegacyGa4ConnectionRow {
  projectName: string
  propertyId: string
  clientEmail: string
  privateKey: string
  createdAt: string
  updatedAt: string
}

export interface LegacyCredentialRows {
  google: LegacyGoogleConnectionRow[]
  ga4: LegacyGa4ConnectionRow[]
}

/**
 * Only v8 previews had `gsc_report_days`, with a row for every day read, zeros too, and before it
 * `gsc_ai_daily_totals`. The days move to v249's tables, so nothing has to be read from Google
 * again. Days before the site's first web search impression stay out, because it may not have been
 * in Search Console yet, and so does a report with a day missing: the next sync reads it whole.
 */
function moveV8PreviewReportDays(db: MigrationDb): void {
  if (columnExists(db, 'gsc_report_breakdowns', 'search_type')) {
    runStatements(db, ['ALTER TABLE gsc_report_breakdowns RENAME COLUMN search_type TO type'])
    // Rows put away for another site name their columns. A database that skipped v243 has none, and gets the table in v258.
    if (tableExists(db, 'archived_connection_history')) {
      runStatements(db, [`UPDATE archived_connection_history SET columns = REPLACE(columns, '"search_type"', '"type"') WHERE table_name = 'gsc_report_breakdowns'`])
    }
  }
  if (tableExists(db, 'gsc_report_days') && columnExists(db, 'gsc_surface_coverage', 'detailed_from')) {
    runStatements(db, [
      `INSERT OR IGNORE INTO gsc_surface_daily_totals (project_id, scope, type, date, clicks, impressions, position, aggregation)
        SELECT project_id, scope, search_type, date, clicks, impressions, position, aggregation FROM gsc_report_days WHERE impressions > 0`,
      `INSERT OR IGNORE INTO gsc_surface_coverage (project_id, scope, type, covered_from, covered_through, synced_at, detailed_from, detailed_through)
        SELECT project_id, scope, search_type, MIN(date), MAX(date), MAX(created_at), MIN(date), MAX(date)
        FROM gsc_report_days AS day
        WHERE date >= (SELECT MIN(date) FROM gsc_report_days WHERE project_id = day.project_id AND scope = 'overall' AND search_type = 'web' AND impressions > 0)
        GROUP BY project_id, scope, search_type
        HAVING COUNT(*) = julianday(MAX(date)) - julianday(MIN(date)) + 1`,
      'DROP TABLE gsc_report_days',
    ])
  }
  runStatements(db, ['DROP TABLE IF EXISTS gsc_ai_daily_totals'])
}

function columnExists(db: MigrationDb, table: string, column: string): boolean {
  // Table/column names are hard-coded constants in this module — safe to interpolate.
  const rows = db.all(sql.raw(
    `SELECT COUNT(*) as c FROM pragma_table_info('${table}') WHERE name = '${column}'`,
  )) as Array<{ c: number }>
  return (rows[0]?.c ?? 0) > 0
}

function tableExists(db: MigrationDb, table: string): boolean {
  // Table name is a hard-coded constant in this module — safe to interpolate.
  const rows = db.all(sql.raw(
    `SELECT COUNT(*) as c FROM sqlite_master WHERE type = 'table' AND name = '${table}'`,
  )) as Array<{ c: number }>
  return (rows[0]?.c ?? 0) > 0
}

function tableIsEmpty(db: MigrationDb, table: string): boolean {
  // Table name is a hard-coded constant in this module — safe to interpolate.
  const rows = db.all(sql.raw(`SELECT COUNT(*) as c FROM ${table}`)) as Array<{ c: number }>
  return (rows[0]?.c ?? 0) === 0
}

interface GaAiReferralClassRow {
  id: string
  source: string | null
  medium: string | null
  channel_group: string | null
  landing_page: string | null
  traffic_class: string | null
}

/**
 * Re-derive `ga_ai_referrals.traffic_class` for every row from the same columns
 * the ingest classifier reads (`source`, `medium`, `channel_group`,
 * `landing_page`).
 *
 * Calls the shared `classifyAiReferralTrafficClass` rather than restating the
 * heuristic in SQL, so the backfill can never drift from what ingest writes (a
 * SQL rewrite would also have to drop the landing-page UTM check, which needs
 * URL parsing).
 *
 * Only rows whose stored class actually differs are written, so a replay is a
 * no-op. Returns the number of rows updated.
 */
export function backfillGaAiReferralTrafficClass(tx: MigrationDb): number {
  if (!tableExists(tx, 'ga_ai_referrals')) return 0
  if (!columnExists(tx, 'ga_ai_referrals', 'traffic_class')) return 0

  const rows = tx.all(sql.raw(
    `SELECT id, source, medium, channel_group, landing_page, traffic_class FROM ga_ai_referrals`,
  )) as GaAiReferralClassRow[]

  let updated = 0
  for (const row of rows) {
    const next = classifyAiReferralTrafficClass({
      source: row.source,
      medium: row.medium,
      channelGroup: row.channel_group,
      landingPage: row.landing_page,
    })
    if (next === row.traffic_class) continue
    tx.run(sql`UPDATE ga_ai_referrals SET traffic_class = ${next} WHERE id = ${row.id}`)
    updated += 1
  }
  return updated
}

function hasLegacyQuerySchema(db: MigrationDb): boolean {
  return tableExists(db, 'keywords') ||
    columnExists(db, 'query_snapshots', 'keyword_id') ||
    columnExists(db, 'insights', 'keyword')
}

function normalizeLegacyQuerySchema(db: MigrationDb): void {
  if (!hasLegacyQuerySchema(db)) return

  // A previous failed boot with the broken v47 bootstrap may have created the
  // new table before crashing on query_snapshots(query_id). That table is empty
  // in that failure mode, so remove it before renaming the real legacy table.
  if (tableExists(db, 'keywords') && tableExists(db, 'queries')) {
    if (!tableIsEmpty(db, 'queries')) {
      throw new Error('Cannot migrate keywords to queries because both tables contain data')
    }
    db.run(sql.raw(`DROP TABLE queries`))
  }

  db.run(sql.raw(`DROP INDEX IF EXISTS idx_keywords_project`))
  db.run(sql.raw(`DROP INDEX IF EXISTS idx_keywords_project_keyword`))
  db.run(sql.raw(`DROP INDEX IF EXISTS idx_snapshots_keyword`))
  db.run(sql.raw(`DROP INDEX IF EXISTS idx_insights_keyword_provider`))

  if (tableExists(db, 'keywords')) {
    db.run(sql.raw(`ALTER TABLE keywords RENAME TO queries`))
  }
  if (columnExists(db, 'queries', 'keyword')) {
    db.run(sql.raw(`ALTER TABLE queries RENAME COLUMN keyword TO query`))
  }
  if (columnExists(db, 'query_snapshots', 'keyword_id')) {
    db.run(sql.raw(`ALTER TABLE query_snapshots RENAME COLUMN keyword_id TO query_id`))
  }
  if (columnExists(db, 'insights', 'keyword')) {
    db.run(sql.raw(`ALTER TABLE insights RENAME COLUMN keyword TO query`))
  }
}

function dropColumnIfExists(db: DatabaseClient, table: string, column: string): void {
  try {
    db.run(sql.raw(`ALTER TABLE ${table} DROP COLUMN ${column}`))
  } catch (err: unknown) {
    if (!(err instanceof Error)) throw err
    const msg = err.message
    const causeMsg = err.cause instanceof Error ? err.cause.message : ''
    // SQLite throws "no such column: <name>" when the column is already gone.
    const expected = `no such column: "${column}"`
    const expectedAlt = `no such column: ${column}`
    if (msg.includes(expected) || msg.includes(expectedAlt)) return
    if (causeMsg.includes(expected) || causeMsg.includes(expectedAlt)) return
    throw err
  }
}

/**
 * Reads any remaining credentials out of the legacy DB columns without
 * mutating the schema. Idempotent: once the columns are gone (after
 * `dropLegacyCredentialColumns`), subsequent calls return empty arrays.
 *
 * Pair with `dropLegacyCredentialColumns(db)`. Callers should extract, persist
 * to config.yaml, and only then drop the columns — dropping first would lose
 * credentials if the config write fails.
 */
export function extractLegacyCredentials(db: DatabaseClient): LegacyCredentialRows {
  const out: LegacyCredentialRows = { google: [], ga4: [] }

  if (columnExists(db, 'google_connections', 'access_token')) {
    const rows = db.all(sql.raw(
      `SELECT domain, connection_type, property_id, sitemap_url, access_token, refresh_token, token_expires_at, scopes, created_at, updated_at
       FROM google_connections
       WHERE refresh_token IS NOT NULL AND refresh_token != ''`,
    )) as Array<{
      domain: string
      connection_type: string
      property_id: string | null
      sitemap_url: string | null
      access_token: string | null
      refresh_token: string
      token_expires_at: string | null
      scopes: string
      created_at: string
      updated_at: string
    }>
    for (const row of rows) {
      out.google.push({
        domain: row.domain,
        connectionType: row.connection_type as 'gsc' | 'ga4',
        propertyId: row.property_id,
        sitemapUrl: row.sitemap_url,
        accessToken: row.access_token,
        refreshToken: row.refresh_token,
        tokenExpiresAt: row.token_expires_at,
        scopes: parseJsonColumn<string[]>(row.scopes, []),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })
    }
  }

  if (columnExists(db, 'ga_connections', 'private_key')) {
    const rows = db.all(sql.raw(
      `SELECT p.name AS project_name, ga.property_id, ga.client_email, ga.private_key, ga.created_at, ga.updated_at
       FROM ga_connections ga
       INNER JOIN projects p ON p.id = ga.project_id
       WHERE ga.private_key IS NOT NULL AND ga.private_key != ''`,
    )) as Array<{
      project_name: string
      property_id: string
      client_email: string
      private_key: string
      created_at: string
      updated_at: string
    }>
    for (const row of rows) {
      out.ga4.push({
        projectName: row.project_name,
        propertyId: row.property_id,
        clientEmail: row.client_email,
        privateKey: row.private_key,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })
    }
  }

  return out
}

/**
 * Drops the legacy credential columns. Idempotent — safe to run when columns
 * are already gone. Call only after `extractLegacyCredentials` rows have been
 * durably persisted to config.yaml.
 */
export function dropLegacyCredentialColumns(db: DatabaseClient): void {
  if (columnExists(db, 'google_connections', 'access_token')) {
    dropColumnIfExists(db, 'google_connections', 'access_token')
  }
  if (columnExists(db, 'google_connections', 'refresh_token')) {
    dropColumnIfExists(db, 'google_connections', 'refresh_token')
  }
  if (columnExists(db, 'google_connections', 'token_expires_at')) {
    dropColumnIfExists(db, 'google_connections', 'token_expires_at')
  }
  if (columnExists(db, 'ga_connections', 'private_key')) {
    dropColumnIfExists(db, 'ga_connections', 'private_key')
  }
}

/**
 * Returns the highest applied migration version, or 0 if none.
 */
function getAppliedVersion(db: DatabaseClient): number {
  const rows = db.all(sql`SELECT MAX(version) as max_version FROM _migrations`) as Array<{
    max_version: number | null
  }>
  return rows[0]?.max_version ?? 0
}

/**
 * Records a migration version as successfully applied. Uses Drizzle's
 * tagged-template binding so version/name are passed as bound parameters,
 * not interpolated into SQL.
 */
function recordMigration(
  db: Pick<DatabaseClient, 'run'>,
  version: number,
  name: string,
): void {
  db.run(sql`INSERT OR IGNORE INTO _migrations (version, name) VALUES (${version}, ${name})`)
}

export function migrate(
  db: DatabaseClient,
  /** Test seam for downgrade-safety: an "older binary" is simulated by passing
   *  a truncated version list. Production always uses the full list. */
  versions: ReadonlyArray<MigrationVersion> = MIGRATION_VERSIONS,
) {
  // Normalize legacy table/column names before bootstrap SQL runs. Bootstrap
  // creates final-shape indexes, so existing DBs must expose final column names
  // before those statements execute. The same call also runs inside v48's
  // `run` (defense in depth — the in-version call is what gets recorded in
  // `_migrations` for the cutover); both invocations no-op once the schema
  // is already on the new names.
  db.transaction((tx) => {
    normalizeLegacyQuerySchema(tx)
  })

  // Phase 1: base schema (idempotent — all CREATE IF NOT EXISTS).
  // Includes the _migrations table itself, so subsequent reads from
  // getAppliedVersion always succeed.
  const statements = MIGRATION_SQL.split(';')
    .map(s => s.trim())
    .filter(s => s.length > 0)

  for (const statement of statements) {
    db.run(sql.raw(statement))
  }

  // Phase 2: incremental migrations with version tracking.
  // Only run versions that haven't been applied yet. On first deploy of this
  // code over an existing DB, _migrations is empty so appliedVersion=0 and
  // every version is replayed once — that replay is safe because every
  // statement is either CREATE/INDEX IF NOT EXISTS, an idempotent UPDATE,
  // or an ALTER TABLE ADD COLUMN whose duplicate-column error we swallow.
  const appliedVersion = getAppliedVersion(db)
  let appliedAny = false

  for (const mv of versions) {
    if (mv.version <= appliedVersion) continue

    // Each version's statements + its row in _migrations commit atomically.
    // If a non-recoverable error fires mid-version, the whole version is
    // rolled back and not recorded, so the next boot retries it cleanly.
    if (mv.disableForeignKeys) db.run(sql.raw('PRAGMA foreign_keys = OFF'))
    try {
      db.transaction((tx) => {
        runStatements(tx, mv.statements)
        mv.run?.(tx)
        recordMigration(tx, mv.version, mv.name)
      })
      appliedAny = true
    } finally {
      if (mv.disableForeignKeys) db.run(sql.raw('PRAGMA foreign_keys = ON'))
    }
  }

  // A version that rewrites many rows leaves the -wal file at its peak size,
  // and SQLite never shrinks it while a connection stays open, so a server
  // would hold that disk for its whole life. Truncate it once after upgrading.
  // With another connection still reading, SQLite waits up to the busy
  // timeout and then leaves the file as it is; it never raises an error.
  if (appliedAny) db.all(sql.raw('PRAGMA wal_checkpoint(TRUNCATE)'))
}
