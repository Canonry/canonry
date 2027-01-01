# db

## Purpose

Drizzle ORM schema, migrations, and client. Both `canonry serve` and `apps/api` use SQLite via `better-sqlite3`. The server applies migrations at startup. Tables store project data, runs, snapshots, integrations, and system state.

## Key Files

| File | Role |
|------|------|
| `src/schema.ts` | All table definitions (`sqliteTable`) with indexes and constraints |
| `src/migrate.ts` | Migration runner — `MIGRATION_SQL` (initial bootstrap) + `MIGRATION_VERSIONS` array (versioned, incremental) plus the `_migrations` tracking table |
| `src/client.ts` | `createClient()` opens the writer with WAL, foreign keys and a 5s busy timeout. For a report worker pass its `readerFile()` identity to `openReader()`. The worker must never migrate or create the database. |
| `src/sentiment-repository.ts` | Transactional sentiment definitions, enablement epochs, completion receipts, job admission, leases, attempt and result storage |
| `src/landing-paths.ts` | Repairs stored GA and web-analytics landing-page keys after `normalizeUrlPath` changes: at startup (`repairLandingPathsOnStartup`, once per normalization version) and through `canonry backfill`. Pages commit separately under the write lock and skip rows a sync changed meanwhile. |
| `src/json.ts` | `parseJsonColumn<T>(value, fallback)` — safe JSON deserialization for DB columns |
| `src/index.ts` | Re-exports all public API |
| `src/operational-logs.ts` | Bounded durable runtime diagnostics; sanitized, cursor-bound reads. Diagnostic writes/pruning use zero lock-wait and synchronously restore the application's busy timeout; failed capture falls back to an in-memory error counter. |
| `src/project-search.ts` | FTS5 project evidence search repository over `project_search_docs` / `project_search_fts`: safe query sanitization, optional kind filter (`snapshot`, `insight`, `research`, `social`, `review`), BM25 ranking with column weights, and per-field snippet extraction. |
| `src/agent-search.ts` | Administrator-only FTS5 search repository over `agent_search_docs` / `agent_search_fts` for Aero memory notes (`memory`) and active/archived transcripts (`session`, `conversation`). |

## Table Groups

- **Core domain**: projects, queries, competitors, runs, querySnapshots, auditLog
- **Simple measurement provenance**: `simpleMeasurementDefinitions` stores dispatch inputs for new official simple runs. Migration 150 leaves historical runs untouched. A composite project/run foreign key prevents cross-project captures. An UPDATE trigger protects the frozen definition. Run deletion cascades to its definition.
- **Scheduling**: Migration 239 isolates seven independent integration timers in `integration_schedules` so older MCP clients can still list every row in `schedules` after rollback. Read both tables through `allSchedules`, resolve enablement with `isScheduleEnabled`, and write through `scheduleTableForKind(kind)`. Keep both tables and the view in sync when adding columns. Migration 238 pairs `lastRefreshReservedAt` with `lastRunAt` on admission only. Preserve both across schedule edits. The latest `scheduled_refreshes` row per project and integration survives schedule deletion so switching schedules cannot repeat a slot. Migration 196 adds nullable `schedules.enabled_at` to record when a schedule last turned on. It is null while disabled. The schedule routes and config apply write it through `scheduleEnabledAt` (contracts). The traffic-sync and health-schedule inserts, always enabled, write their creation time. Older enabled rows with null read as enabled since `created_at`.
- **Integrations**: googleConnections (metadata only — credentials in config.yaml), gscData, gscDailyTotals (property-level daily totals — headline/trend source), gscSurfaceDailyTotals + gscSurfaceCoverage and gscAiPageMonths + gscAiPageReads (migration 249: daily Google AI, web, Discover, News, image and video impressions, Google AI impressions per page and month, and the days read, which tell a day without impressions from an unread one), gscReportBreakdowns (migration 256: the pages, countries and devices behind each day of Google AI and of all traffic of the same search types; `WITHOUT ROWID`, with the whole key as primary key and no `id`. The same migration adds the position, how Google counted, and the range of days that have these rows to migration 249's tables. Migration 257 moves what only v8 previews had saved elsewhere), gscQueryDailyTotals (per-query daily totals — the accurate per-query impressions/position source), urlInspections, gscCoverage, gscTraffic, bingConnections, bingUrlInspections, bingKeywordStats, bingInboundLinks + bingLinkedPages + bingLinkSyncs (migration 249: every link Bing has listed; a link that leaves the list keeps its row with `lost_at`), indexNowSubmissions (migration 233: one row per request sent to IndexNow, with its host, URL count, URLs and HTTP status; the key lives in config.yaml, never here), ga4Connections (metadata only — credentials in config.yaml), ga4TrafficSnapshots, gaDailyTotals (property-level daily totals — deduplicated `users`, unlike the per-page snapshots; migration 188 adds the GA4 overview's daily figures), gaWindowMetrics (migration 188: GA4's totals per overview window and the period before it), ga4AiReferrals, ga4Summaries, gaSocialReferrals, gaSearchLandingWindows + gaSearchLandingPages (migration 176: GA4's Search Console landing-page report as one snapshot per `7d` / `28d` / `90d` / `180d` window; the window row holds GA4's own Total, never a sum of the page rows, and a sync replaces fetched windows atomically; its state is the defaulted `search_landing_*` columns on `ga_measurement_sync_state`)
- **System**: apiKeys, usageCounters, dataRepairCompletions. Migration 173 adds `dashboardSessions`: token digests bound to live API keys, with key-deletion cascade and expiry indexes. Migration 174 binds sessions to the key hash and, for password sign-ins, the configured password hash's digest. Key rotation and revocation writers delete bound sessions in the same transaction; restoring a key cannot restore its old sessions. Native shared-password/API-key logins use this storage to survive ordinary restarts; named-account sessions remain in `userSessions`.
- **Competitor aliases**: migration 168 adds `competitors.aliases` (native JSON `string[]`, default `[]`), the operator-curated answer-text names of a competitor. Inserts and alias changes go through `api-routes/src/competitor-writes.ts` so validation (`planCompetitorAliases` in contracts) holds on every surface; the DELETE routes remove rows directly and audit the discarded aliases. A domain-only replace keeps the aliases of rows that stay.
- **Competitor auto aliases**: migration 171 adds `competitors.auto_aliases` (JSON `CompetitorAutoAlias[]`, decoded per record through `competitorAutoAliasSchema` on both competitor tables) and `competitors.blocked_aliases` (native JSON `string[]`), both default `[]`. Only `api-routes/src/competitor-auto-aliases.ts` writes auto names, and only in a pass that applies (the project in `apply` mode, or an explicit apply-now); the shared competitor writer prunes them when curated identity claims one, and the block route removes a blocked one. The block/unblock routes write blocked names; a removal keeps them on `market_competitor_names` and a new row for the domain starts with them. The same migration adds `projects.competitor_auto_aliases` (`TEXT NOT NULL DEFAULT 'preview'`: `off`, `preview` or `apply`, what the server's unattended detection pass does; one is queued after a completed or partial sweep, a competitor add, an unblock or a market pin write that changes pins), so every existing project reads `preview` and no stored name changes on upgrade, and nullable `projects.answer_fields_recompute` (`full` or `competitors` while a recompute of the stored answer fields the local server queued is unfinished; the server requeues it on boot). Wider rows changed SQLite's plan for `WHERE project_id = ?` from the unique `(project_id, domain)` index to `idx_competitors_project`, so every competitor list read orders by `domain` explicitly to keep the order it always had.
- **Market competitor names**: migration 172 adds `market_competitor_names` (`project_id`, registrable `domain`, `auto_aliases`, `blocked_aliases`, unique per project and domain, cascading with the project): names learned for a competitor an Advanced market pins without a `competitors` row, and the blocked names a removed project competitor leaves (a row with `auto_aliases` `[]` is still meaningful: never clean it up as empty). Written by `api-routes/src/competitor-auto-aliases.ts`, the block/unblock routes and `keepBlockedAliasesOfRemovedCompetitors` (`competitor-writes.ts`); read through `readMarketCompetitorNames` (api-routes), and by a competitor add for the blocked names its new row starts with.
- **Sentiment mention identity**: migration 185 adds nullable `query_snapshots.mention_identity` (`wrong-subject` or NULL) and `query_snapshots.wrong_subject_target_keys` (native JSON `string[]` or NULL). Both cache sentiment's identity verdicts. Only `refreshSnapshotMentionIdentity` (api-routes) writes them: inside `SentimentRepository.completeWork`'s transaction through its `onCompleted` hook, in `canonry backfill`'s write of answers whose text it rewrote, and over stored history by the local server's `sentiment-mention-identity` data repair, once per repair version. NULL means no completed verdict judged the answer to be about another subject; it does not say whether sentiment assessed the answer.
- **Provider connection tests**: migration 215 adds `provider_connection_tests`, one row per connection (PK `provider`): the latest test result and `fingerprint`, a keyed HMAC of the registration it checked. Only the local host's store (`packages/canonry/src/provider-connection-tests.ts`) writes and reads it; a row whose fingerprint no longer matches the active registration is ignored, never deleted on read. No status CHECK, so a new status needs no rebuild; reads validate rows against the contract and treat an unknown status as no test.
- **Inspection site blocks**: migration 244 adds nullable `local_blocked` and `local_block_reason` to `gsc_url_inspections` and `bing_url_inspections`. Only the two sitemap sweeps write them (canonry, `src/discoverability.ts`). NULL means not checked or unreadable, never "not blocked".
- **Rich result problems**: migration 245 adds nullable `rich_result_issues` to `gsc_url_inspections`. Both inspection writers fill it through `parseRichResultIssues` (contracts). NULL means the inspection does not say, never "no problems", which is `[]`.
- **v8 preview databases**: v8's own migrations (now 253-257) were numbered from 242 up, and moved on each time main shipped one of those versions, so previews reached 255. Migration 258 runs 242-257 again, so a database that opened a v8 preview gets the ones it skipped, whether main or the preview ran first. Each of them must stay safe to repeat; 250 and 251 copy whole tables, so it runs those only where they were skipped. 253-257 run before it, so one that uses a table from 242-252 first checks that it exists.
- **Data repairs**: migration 167 adds `data_repair_completions`, one row per install-wide repair name. Record the highest successfully completed repair version only after the entire pass succeeds. Partial progress and failures leave the marker unchanged; conditional upserts prevent an older repair from overwriting a newer completion. A repair that other writers may race also reserves `<name>:started` before its first page, so a newer version that crashed still fences older passes. A page that reads a marker and then writes runs in `{ behavior: 'immediate' }`: a deferred transaction that has read fails at once with `SQLITE_BUSY` instead of waiting out the busy timeout.
- **Health alert state**: `doctor_health_state` is one row per project, written only by `Notifier.onHealthChecked` (canonry). `failing_signature` (migration 157) is the failing set of the last scheduled pass as `status:code` pairs; `failing_checks` (migration 178) is the same set as `status:code:id`, because alerts compare by check id; `notified_signature` (migration 177, same `status:code:id` form) is the set the last DELIVERED alert reported, so the next alert can list what cleared since. These three are nullable with no default, and NULL means unknown, never empty. `pending_signature` (migration 179, same form) stores only triggering breaches owed by an unaccepted degraded alert; NULL means no delivery owed. It is written with the observation before delivery, survives restarts, and clears after any webhook accepts the alert, or when its triggers clear, ease or become superseded. The delivered set stays untouched on refusal, since an earlier occurrence of a check cannot acknowledge its recurrence. Never change the format of `failing_signature`: a rolled-back release compares it as a string, and it is how the notifier detects that such a release wrote the row since `failing_checks` was stored; a mismatch invalidates pending ids too.
- **Agent Readiness alert state**: migration 214 adds `site_health_notify_state`, one row per project, written only by `Notifier.onSiteAuditCompleted` (canonry). `reported_keys` holds the critical page problems the `site-health.issue.new` webhook already reported; accepted alerts add to it, complete scans replace it, partial scans never remove from it. Migration 218 creates it again on a database that applied migrations 215-217 under their earlier numbers 214-216 and so skipped 214.
- **Sentiment alert state**: migration 224 adds `sentiment_alert_runs`, one row per `(project_id, run_id)` sweep the `sentiment.unfavorable` alert decided on (`sent`, `skipped`, `quiet` or `baseline`), cascading with the project and the run. Written only by `Notifier.dispatchSentimentAlerts` (canonry, `src/sentiment-alerts.ts`). No row means undecided, which is how a sweep no webhook accepted is retried; never insert placeholder rows. No state CHECK, so a new state needs no rebuild.
- **Agent Readiness page budget**: migration 169 adds nullable `projects.site_audit_max_pages` with no default, so every existing project reads `null` (the full site). Scan creators read it only through `normalizeSiteAuditRunRequest`.
- **Agent Readiness sites**: migration 219 adds `projects.site_audit_domains` (JSON, NOT NULL DEFAULT `'[]'`, the main domain only), nullable `site_crawl_pages.site` and nullable JSON `site_crawl_snapshots.sites`, plus `idx_site_crawl_pages_site`. A page row's `site` is NULL on the main domain, so every older row already reads correctly with no backfill; reads filter the main domain with `site IS NULL`. A NULL snapshot `sites` means the scan covered the main domain only.
- **Agent Readiness issues**: migration 180 adds nullable native JSON `siteCrawlSnapshots.issueEvidence`. NULL means the crawl did not record cross-page issue evidence; a versioned envelope with an empty `siteIssues` list means the engine checked the observed pages and found none. Never backfill missing evidence as empty. The executor persists it with the same terminal snapshot and its complete/partial provenance.
- **Aero history**: migration 159 adds `agent_conversations` for inactive transcripts. The unique `agent_sessions.projectId` slot remains active; swaps are transactional. No existing transcript is rewritten.
- **Aero ledgers**: `llm_usage_events.agent_session_id` and `agent_tool_events.agent_session_id` hold the Aero conversation id, which lives in `agent_sessions` while active and in `agent_conversations` once archived. Migration 165 rebuilt both tables without a foreign key on it (project and run keys unchanged), so rows stay attributed to their conversation. Deleting a conversation clears the id in `api-routes/agent-conversations.ts`.
- **Aero model upgrade**: migration 158 moved existing DeepInfra GLM-5.2 sessions to DeepSeek-V4-Flash once (the DeepInfra provider has since been removed; its rows resume on the current provider). Later explicit selections survive subsequent migrations and hydration; transcript, queue, and activity timestamps stay intact.
- **Provider batch dispatch**: migration 162 adds `provider_batches` and `provider_batch_requests`, plus nullable/defaulted dispatch columns on `projects`, `runs`, and `query_snapshots`. A batch row is written `submitting` before the submit call and is never resubmitted. Its composite project/run foreign key cascades with the run. `provider_batch_requests.query_id` is SET NULL so a deleted query cannot make ingest write a dangling id. Both SET NULL child columns (`provider_batch_requests.query_id`, `query_snapshots.provider_batch_id`) are indexed so a parent delete does not scan the child table. See `docs/batch-mode.md`.
- **Answer evidence**: migration 186 adds nullable native JSON `answer_evidence` to `query_snapshots` and `research_run_queries` (`AnswerEvidence` from contracts). Only hosted answer services write it; NULL means no evidence was recorded, never "no sources". It is left out of `snapshotEvidenceFingerprint` so the upgrade does not invalidate paging cursors.
- **Research upstream jobs**: migration 187 adds nullable `research_run_queries.upstream_job_id` (partially indexed where set). It holds the upstream job a `waiting-upstream` query waits on, so a job executor resumes that job by id and never submits the query again; NULL everywhere else.
- **Social monitoring**: migration 225 adds `social_mentions` (posts a run found, columns named after contracts `SocialMentionResult`; unique `(project_id, platform, external_id)`, so a post is stored once per project and two projects keep their own copies; composite `(project_id, run_id)` FK to `runs` so the pair always matches, cascading with the run and the project; nullable `matched_query` is the search term that found the post, null for a domain-only search, never an invented query; no `query_id`: a tracked-query link is deferred until a caller needs one, and then needs a key that checks the query belongs to the same project; `linked_urls` is native JSON `string[]` of project URLs the post links to, which is link data, not a mention), `social_connections` (SQLite holds connection metadata only, one row per platform and project: no token or API key column; secrets live in `~/.canonry/config.yaml` per root AGENTS.md "Authentication Storage": install-level app credentials once per platform (`SocialMonitorConfig` in contracts) and, for platforms that authorize per project, project-level grants keyed by `projectId` (`SocialMonitorProjectGrant` in contracts), the same two levels as `GoogleAdsConfigEntry` and its `connections[]` in `packages/canonry/src/config.ts`) and `projects.social_platforms` (native JSON, default `[]`). `platform` is TEXT typed by `SocialMonitorPlatform` from contracts.
- **Social post stats**: migration 248 adds `social_posts` (the project's own posts, unique per project, platform, account and post id) and `social_post_readings` (one row per post and UTC day: totals since the post went out; null is a number the platform did not give). A disconnect keeps both; the project delete cascades. No column holds a credential.
- **Web analytics**: migration 235 adds `web_analytics_ai_referrals` (aggregate AI-referral counts per connection, date, signal, source and page; unique on that grain; a connection is the project, provider and `target_key`, the Property it is bound to or `''` for the project-wide connection; `engine` from the shared AI-referrer classification; `host` the page's bare host or `''`; `landing_page` a path without query string, `(other)` or `(not set)`) and `web_analytics_daily_totals` (each synced day's site total per connection; a stored day is measured). Both cascade with the project and with their sync run. `web_analytics_sync_revisions` binds each attempt to its connection revision in config.yaml. No credential column: provider secrets live in `~/.canonry/config.yaml` (`webAnalytics.connections`). Rows record no user, device or event identity, and no data source: a reconnect to another source deletes that connection's rows only (`packages/api-routes/src/web-analytics.ts`).
- **Webflow draft creation** — Migration 228 adds `webflow_draft_create_attempts`. The destination and reference hash identify one attempt across projects. The unique slug constraint applies only while the provider item ID is unknown.
- **Webflow evidence** — Migration 227 adds `webflow_snapshot_runs` and `webflow_snapshot_observations` in `src/webflow-snapshot-schema.ts`. The repository leases one active collection per project. Each checkpoint saves observations and cursor progress together. Scope reads to the project, site and connection creation time. Project deletion cascades through runs to observations. Keep Webflow tokens and raw drafts out of these tables.
- **Project & Aero full-text search**: migration 226 adds two physically separate external-content FTS5 indexes (`porter unicode61 remove_diacritics 2`), each backed by an explicit `doc_rowid INTEGER PRIMARY KEY` projection table (so `VACUUM` never renumbers rowids) with `UNIQUE(doc_kind, doc_id)` for O(log N) trigger sync and `ON DELETE CASCADE` on `project_id`:
  1. `project_search_docs` / `project_search_fts` covers project-readable evidence: `query_snapshots` (Simple and Custom portfolios plus archived snapshots, extracting `searchQueries` instead of indexing raw JSON), `queries.query` edits (via partial-indexed `query_id`, never referencing `query_snapshots`), `insights` (flattened `recommendation`/`cause`), `research_run_queries`, `social_mentions`, and `gbp_reviews`.
  2. `agent_search_docs` / `agent_search_fts` covers administrator-only Aero state: `agent_memory` (`key`/`value`), `agent_sessions`, and `agent_conversations` (extracting only `user`/`assistant` prose from `messages`, excluding raw `toolResult` JSON payloads). Keeping this index separate guarantees operator memory and transcripts never leak into `/projects/:name/search`.
- **Query topics**: migration 230 adds `query_topics` (unique per project by `name_key`, `queryTopicNameKey(name)` from contracts, and by `(project_id, id)` so members can key on it; `sort_order` orders lists and by-topic reads) and `query_topic_members` (PK `(project_id, query_key)`: at most one topic per query, keyed by `normalizeQueryText(query)`, never by the query row; composite `(project_id, topic_id)` FK to `query_topics(project_id, id)`, so a member cannot point at another project's topic, cascading with the topic and the project). Only `api-routes/src/query-topics.ts` writes them (the topic routes and `spec.topics` apply). A member whose query is not tracked now is dormant: never delete it on read or on a query removal. By-topic rows skip it, a topic trend places that query's basket changes and kept answers by it, and it applies again if the query is re-added. Existing projects start with no topics.
- **Tests replay a migrated database**: under Vitest, `migrate(db)` on an empty database replays a copy migrated once per run (`test-setup/migrated-database.ts`). A version list or an already-seeded database runs the real migrations; pass `[...MIGRATION_VERSIONS]` to run every real migration from empty.
- **Upgrade tests seed physical columns**: a test that migrates to an older version must seed with `test/legacy-rows.ts` (raw SQL), not Drizzle — Drizzle names every current column, so a later migration adding one breaks the seed.
- **OAuth grant lineage**: migration 199 adds `oauthGrants`, `oauthTokens.grantId` and `apiKeys.delegatedOAuthGrantId`. Each new authorization gets a UUID preserved by refresh rotation; revocation commits the grant, token and delegated-key changes together. Historical tokens had no lineage, so the migration groups only identical client/user/resource/scope rows; it preserves valid token values and expiry, removing only credential rows whose client or user no longer exists. Pre-upgrade MCP keys have no recoverable grant link: the migration retires historical `mcp-session:<delegatedUserId>` keys and older unbound keys in the reserved `mcp-session:` namespace, plus their dashboard sessions. A manually named key in that reserved namespace also needs reissue. Clients reinitialize using their preserved OAuth tokens; ordinary keys outside that reserved namespace and Aero viewer keys survive. Tokens created later by an older binary are adopted before access resolution and on refresh/revoke using that same boundary. Never delete a revoked token independently of the family's revocation horizon.
- **Delegated MCP identity**: `apiKeys.delegatedUserId` is internal, nullable for historical/ordinary keys, and cascade-deleted with its user (migration 154). It retains the originating account across the MCP-to-REST hop; never derive this identity from a key name or expose it as client-settable input.

## Patterns

Migration 223 adds `agent_provider_cooldowns`: install-wide Aero background holds
keyed by a provider/credential digest, shared across projects and restarts. The
row stores only a unique failure identity, auth/billing reason and expiry; never
credentials or raw provider errors. A successful request begun after that failure
may clear that exact failure identity, so an older success cannot clear a newer
hold. A new credential has its own hold; expired rows are pruned on the next
account failure.

Health notification recipient histories live in `doctor_health_state.urgentReceipts`
and `site_liveness_state.urgentReceipts` (migration 183, nullable native JSON).
Each notification id stores its destination URL and outstanding breach signature
or outage timestamp. The notifier prunes inactive destinations and groups identical
histories for any-accepted delivery. Existing aggregate fields remain summaries;
NULL recipient histories establish no identity and never authorize a resolution.

### Schema changes (Critical)

Every new table/column in `schema.ts` **MUST** have a matching migration in `migrate.ts`. Migrations live in the `MIGRATION_VERSIONS` array as `{ version, name, statements[] }` entries — find the highest existing `version` and add the next integer:

```typescript
// In migrate.ts — append to MIGRATION_VERSIONS:
{
  version: 47,
  name: 'my-new-feature',
  statements: [
    `CREATE TABLE IF NOT EXISTS my_new_table (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      value       TEXT NOT NULL,
      created_at  TEXT NOT NULL
    )`,
    `CREATE INDEX IF NOT EXISTS idx_my_new_table_project ON my_new_table(project_id)`,
  ],
},
```

How the runner uses it:

- `_migrations` records each successfully applied `version`. On boot the runner reads `MAX(version)` and skips anything already recorded — migrations do not replay.
- Each version's statements + the `_migrations` row commit in a single SQLite transaction. A non-recoverable failure rolls the whole version back so the next boot retries cleanly. **Make every statement idempotent** (`IF NOT EXISTS`, `IF EXISTS`, `UPDATE … WHERE` guards, or `ALTER TABLE ADD COLUMN` whose duplicate-column error the runner swallows) so a retry is safe.
- That transaction holds every page it rewrites in the WAL, and `migrate()` runs before the server listens. After applying any version the runner truncates the WAL (`PRAGMA wal_checkpoint(TRUNCATE)`), so a large data migration does not keep the `-wal` file at its peak for the life of the server. A data migration over a large hourly table should still scan it once (v221 collects the rows to move into a temp table) and let foreign-key cascades delete child rows.
- Never edit a previously-shipped version's `statements[]`. Old DBs already have it recorded as applied and won't run it again — write a new version that fixes things up forward.
- Mirror the table in `schema.ts` for grep-ability (the runner doesn't query Drizzle, but other code paths might).
- A new table's entry creates the table plus every index from its schema definition; a new column uses `ALTER TABLE ... ADD COLUMN`.
- Index every foreign key that a project delete can reach, `sync_run_id` and `source_id` included (v242). SQLite looks up child rows once per deleted parent, so a missing index costs one full-table read per deleted run. `migration-parity.test.ts` walks those keys and names any that still scan. When queries also filter that key by time, index both columns: a key-only index can win the plan and read the whole history.
- Removing a column or table: SQLite does not support `DROP COLUMN` on older versions; document the intent and leave the entry's `statements[]` as a comment-only no-op if needed.
- Duplicate or out-of-order `version` values break the skip-already-applied logic.
- A new `projects` column is safe once every upgrade test seeds through `test/legacy-rows.ts` (see "Upgrade tests seed physical columns"). A test that seeds an older schema through Drizzle breaks on it; fix that test rather than moving the setting to a side table.

Checklist: table/column added to `schema.ts`; matching `MIGRATION_VERSIONS` entry in `migrate.ts`; relevant schema and migration tests pass locally (full workspace checks run in CI).

### JSON column reads

The `projects` table uses Drizzle's native `text({ mode: 'json' }).$type<T>()` — column values are auto-parsed by Drizzle on read and auto-stringified on write. Direct property access returns the typed value; no helper needed:

```typescript
// ✅ Correct — Drizzle auto-parses; type comes from $type<>
const locations = project.locations   // LocationContext[]
const labels = project.labels         // Record<string, string>
const enabled = project.autoExtractBacklinks // boolean (integer mode: 'boolean')
```

Other tables (`runs`, `querySnapshots`, `schedules`, `notifications`, GA/GSC/Bing rollups, agent sessions, traffic sources, etc.) still store JSON as raw `text(...)` for the moment. Reads from those columns use the typed helper:

```typescript
import { parseJsonColumn } from '@canonry/canonry-db'

// ✅ Correct — handles null, empty string, invalid JSON for the legacy raw-text columns
const breakdown = parseJsonColumn<HealthSnapshotDto['providerBreakdown']>(row.providerBreakdown, {})
const overlap = parseJsonColumn<string[]>(snap.competitorOverlap, [])

// ❌ Wrong — fragile, no fallback
const overlap = JSON.parse(snap.competitorOverlap || '[]') as string[]
```

The longer-term direction is to migrate the remaining JSON columns to `mode: 'json'` (and boolean columns to `mode: 'boolean'`) table by table. New tables/columns should use the native modes from day one. Boolean columns on those legacy tables still coerce by hand (`row.x === 1` on read, `x ? 1 : 0` on write).

#### Migrating a table to native modes

1. Update `packages/db/src/schema.ts`: switch JSON columns to `text(col, { mode: 'json' }).$type<T>().notNull().default([])` (or `{}`), boolean columns to `integer(col, { mode: 'boolean' }).notNull().default(false)`.
2. No DB migration is needed — the storage format is unchanged. Drizzle parses/stringifies in TS.
3. Update every read site that called `parseJsonColumn<T>(row.X, ...)` to direct access `row.X`.
4. Update every write site that wrapped values in `JSON.stringify(...)` to pass the raw typed value.
5. Update every boolean read site (`row.X === 1`) and write site (`x ? 1 : 0`) to use the boolean directly.
6. Extend one write → read scenario to check all migrated fields together for coercion bugs. Keep schema drift checks in `packages/api-routes/test/db-dto-coverage.test.ts`.
7. `JSON.parse` is still fine for HTTP request bodies, config files, and other non-DB sources.

### Traffic event receipts

Migration 200 adds `agent_journey_events` and `agent_journey_capture_days` for
user-triggered agent requests. Events are unique by project/source/source event
and contain no raw IP or user agent. `correlation_key` is a private HMAC, never
an API field or a verified session identity. Daily source counters enforce the
capture cap atomically; replayed events consume no capacity. Both tables cascade
with the source/project and are pruned after 30 days by the traffic retention sweep.
Each event stores its agent `trust` level and `trust_reasons`. Likely fake
requests are never stored there. The same migration adds
`ai_user_fetch_likely_fake_hourly`, which counts them by source, hour, agent and
first reason. It is separate from `ai_user_fetch_events_hourly` so no reader of
AI agent hits can include them.

Migration 205 adds `agent_scanner_clients`: each client's latest run of scanner
probes, keyed by an HMAC of its IP (never the address), so ingest can mark the
rest of a scanner's burst across batches. Rows cascade with the source/project
and are dropped two days after their last probe.

Migration 206 adds `journey_visitor_aliases`: a visitor key (a keyed hash of IP
and user agent) that ingest found to be the same person as another key, because
the same browser loaded the same AI-tagged page from a new IP within seconds.
Requests under the alias key are kept under the visitor key. Rows cascade with
the project, and journey retention drops a row once its visitor is gone.

Migration 207 adds `ai_referral_visitors`: each visitor's recent AI-referral
arrivals per source and engine (native JSON `arrivals`, oldest first, at most
50, each marked when a same-site request stood in for an unseen landing),
keyed by an HMAC of IP, user agent and engine (never the address), so ingest
does not count a later page, asset or API call of the same visit as another
arrival when it lands in a later or older batch. Writes merge a batch's
arrivals into the stored list inside the write transaction. Rows cascade with
the source/project and are dropped 44 days after the newest arrival: the
30-day lookback plus a Queue's longest retention.

Migration 222 adds nullable `traffic_sources.ai_user_fetch_older_count_until`:
the exclusive end of the last hour whose hosted browser agent (Google-Agent,
Claude-Agent) AI user fetches the source counted under older rules; from it on,
those agents count their page loads only. Its run hook sets it, in one pass over
`ai_user_fetch_events_hourly` and `ai_user_fetch_likely_fake_hourly`, to the
earlier of the upgrade time and the end of the source's last such agent's hour;
NULL elsewhere and on a fresh install, and a value already set stays. It reads
no unrecognized-agent rows. The stored traffic pass marks a source when it moves
a browser agent's older hours into the AI user fetch counts (Claude-Agent's
unrecognized hours), and marks every source holding browser-agent hours when
the browser-agent request rules differ from those its last completed run
recorded, or none were recorded; it only moves a mark later.
A replace-mode backfill moves the mark back to the end of the last browser-agent
hour before its window, never later, or clears it when none remains.

Traffic delivery adapters use `traffic_event_receipts` for durable idempotency.
Claim `(source_id, event_id)` in the same transaction as rollup writes and
acknowledge an upstream buffer only after commit. Set `expires_at` to cover the
transport's complete replay or redelivery horizon; do not reuse the bounded
`traffic_sources.last_event_ids` pull-overlap ring for pushed or buffered events.

Migration 246 adds nullable `traffic_sources.web_bot_auth_first_reported_at`.
Record the server receipt time once, with the first accepted event from a Worker
that supports Web Bot Auth. Leave legacy rows NULL until then. The last Worker
version and sync time cannot establish when coverage began.

Migration 247 leaves `traffic_sources.web_bot_auth_coverage_started_at` NULL
until a fresh supported report starts the current period. A pause, Queue change
or Worker downgrade clears only the current period. Preserve the first report
for the lifetime of the source.

Migration 232 adds `traffic_log_import_hours`, the access-log import ledger: one
row per project and UTC hour an import read, `fingerprints` a BLOB of the sorted
8-byte fingerprints of the AI lines imported for that hour, `line_count` how
many, and `covered_from` / `covered_through` the first and last request the log
read in that hour, which every other write path (pull syncs, backfills, and the
Cloudflare Queue drain and direct push through `writeTrafficEventBatch`) leaves
to the log.
An imported log can be any age, so rows do not expire like receipts; they
cascade with the project. A row is keyed by project, not source, so a line is
never counted twice even after the log source is archived and a new one made.
It is written only inside the import's rollup transaction.

### Transaction boundaries

Multi-table writes must be wrapped in a single `db.transaction()` call. `writeAuditLog()` takes the transaction (`Pick<DatabaseClient, 'insert'>`), so the audit write commits with the change.

```typescript
// 1. Do async I/O BEFORE the transaction
const urlCheck = await resolveWebhookTarget(url)
if (!urlCheck.ok) throw validationError(urlCheck.message)

// 2. All writes atomically
app.db.transaction((tx) => {
  tx.update(projects).set({ ... }).where(...).run()
  writeAuditLog(tx, { ... }) // audit log INSIDE transaction
})

// 3. Fire callbacks AFTER commit
opts.onScheduleUpdated?.('upsert', projectId)
```

### Atomic counters

```typescript
db.insert(usageCounters).values({
  id: crypto.randomUUID(), scope, period, metric, count: 1, updatedAt: now,
}).onConflictDoUpdate({
  target: [usageCounters.scope, usageCounters.period, usageCounters.metric],
  set: { count: sql`${usageCounters.count} + 1`, updatedAt: now },
}).run()
```

## Common Mistakes

- **Adding a table to `schema.ts` without a migration in `migrate.ts`** — table will never be created, queries throw `no such table`.
- **Editing `MIGRATION_SQL`** (the initial block) — all incremental changes go in `MIGRATION_VERSIONS` only.
- **Reusing or editing a shipped `version`** — old DBs have it recorded as applied; the runner will skip it. Always add a new version.
- **Non-idempotent statements inside a version** — partial failure mid-version rolls back, but if you've split work across versions, an earlier version's data write may have already committed. Keep each statement re-runnable.
- **Using raw `JSON.parse` on DB column values** — use `parseJsonColumn()` instead.
- **Doing async I/O inside SQLite transactions** — better-sqlite3 requires synchronous transactions.
- **Read-then-write for counters** — use INSERT ON CONFLICT UPDATE instead.
- **Treating runtime logs as audit history** — `OperationalLogStore` is bounded,
  sanitizes every projection, and retention loss is explicit in its DTO.

## See Also

- `docs/data-model.md` — ER diagram and table relationships
- `docs/architecture.md` — how the DB fits into the system
- `packages/contracts/` — DTOs that map to DB rows

## Sentiment storage

Migration 164 adds immutable evaluator definitions, off-by-default project settings,
monotonic completion receipts, jobs and selection membership, unique assessment work,
results, and per-attempt receipts. Persist `recordSentimentCompletion` in the same
transaction as the winning status write of every run finalizer: `finalizeRun`,
`finalizeBatchRun` and `finalizeRunFill`. Enablement uses the
receipt sequence high-water mark, never the source run start time.

`SentimentRepository` owns immediate transactions for admission, leases, retries,
cancellation, and per-install request/token reservations. Use a unique owner token
for each claim. The outbound caller must check install readiness again before
`startAttempt`; repository checks project enablement and epoch. Call
`suspendInstall` on an observed install disablement and `resumeInstall` before
reconciliation after reenablement; the persisted observation survives restart and
advances the admission boundary past the disabled interval. Attempt reservations
are conservative across crashes; unknown usage stays on the receipt, while reported
usage is written once into `llm_usage_events` under the frozen evaluator's
`typesafe` or `openrouter` provider, separately from the original answer engine.

Assessments are unique by project, snapshot, source hash, subject hash and evaluation
definition. Job membership retains its cancellation epoch when an explicit backfill
reuses or retries the assessment; reenabling alone never restarts canceled work.
Source/project composite foreign keys prevent cross-project evidence and cascade
source deletion. JSON columns retain frozen inputs and exact usage edges; reads must
validate them through sentiment contracts before returning public DTOs. Credentials
and raw provider failures never belong in these records.

`sentiment_jobs` keeps per-bucket member counts (`pending_items`, `running_items`,
`completed_items`, `failed_items`, `canceled_items`). Each status transition shifts
one bucket in the jobs that still follow the assessment, and admission and
cancellation recount once, so a claim costs the number of jobs sharing an
assessment, not their size. `sentiment_settings.reconciled_sequence` is the
reconcile cursor (each receipt is reconciled once per epoch), and `dispatch_turn`
rotates claims across projects. `sentiment_work_items.dispatch_priority`
(0 automatic, 1 backfill) puts new sweeps ahead of backfills.
`sentiment_dispatch_state` is the single install-wide pause row after a provider
429 or 401/403: reason, next dispatch time, rate-limit streak and a one-way
credential fingerprint, never the key. A refused attempt is requeued outside the
retry budget by advancing `attempt_budget_start`. Partial index
`idx_sentiment_work_lease` serves the concurrency count, and
`idx_sentiment_work_source(run_id, snapshot_id)` serves the snapshot cascade.

## SEO storage

Migration 190 adds `seo_profiles`, `seo_jobs`, `seo_tasks`, and `seo_budgets`.
`SeoRepository` owns admission, leases, settlement, cancellation, spending totals
and operator correction. Jobs retain the profile and Advanced plan context at
admission. Project/run deletion nulls their public links but keeps recorded
spending. Never cascade these private receipts or expose their amounts through
customer projections.
Limits hold against recorded spending, never against a predicted price: one task
runs per funding account, and a claim needs the run's spending and every bucket
below its limit. Settlement posts the reported charge, whatever its size. A charge
the provider did not report posts the run limit's remainder (`reservedMicros`, set
at claim) and leaves `actualMicros` null; `reconcile` replaces that amount once.
Nothing enters `reconciliation-required` any more: `recover` settles tasks earlier
versions left there and clears their queued reservations. The status stays in the
wire enum for older rows and clients.
Migration 191 indexes accepted intent hashes. Admission consumes an intent once
across idempotency keys, including after its public run is deleted. Settlement
may accept a late receipt from the same lease owner after recovery, but never
overwrite an operator's correction.
Migration 195 adds nullable `seo_tasks.retry_of`. When the runtime settles a
`retryable` failure with its current limits, `settle` queues one new task that
points at the first attempt, only while the run and every bucket are below their
limits. Claims take first attempts before retries, so a
retry runs at the end of its refresh, and a retry is never retried.
`currentSeoTasks` (and `currentSeoTaskCondition` for SQL counts) is the one rule
for which attempt counts: a retry replaces its first attempt unless it was
cancelled. Status, counts and evidence read through it; operator receipts still
see every paid attempt.

### GA4 sync coverage

Migration 212 adds `ga_sync_coverage`: one receipt per project/component/day, with property and definition identity, maturity and sync time. Empty successful reports create receipts too. A receipt is committed with its data and deleted with GA property data or its sync run. Historical rows are not assumed complete during migration.

Migration 213 widens both Search Console landing-page tables to `180d` and adds nullable `ga_search_landing_windows.report_definition`. It preserves all existing figures and sync provenance; a null definition keeps a legacy snapshot readable but excludes it from reuse. Fresh complete windows are reusable only under the API’s matching property, reporting-zone, date-range and definition checks.
