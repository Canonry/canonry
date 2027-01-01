# Data Model

Canonry stores project data in SQLite. The [schema](../packages/db/src/schema.ts) defines the tables and their constraints.
The [architecture guide](architecture.md) shows how Canonry collects and uses this data.

## Entity Relationships

### Tracked queries and saved answers

A project owns its current queries and its run history. Each saved answer belongs to one run.
If you remove a query, SQLite clears its `query_id` on past answers. The snapshots keep the original `query_text`.

```mermaid
erDiagram
  Project ||--o{ Query : tracks
  Project ||--o{ Run : owns
  Run ||--o{ Answer : records
  Query |o..o{ Answer : identifies
```

A **mention** means the answer names the brand or domain in prose. A **citation** means the sources include the domain.
A snapshot stores both observations independently. Canonry compares snapshots at read time to find changes.
[Ad hoc research](query-visibility.md#research-and-operator-controls) keeps its own results and leaves this history unchanged.

### What a run measured

A Simple sweep saves its inputs at dispatch unless it is a probe. An Advanced Measurement run pins the published plan revision and saves its execution manifest.
The active plan can change without changing the scope of a past run.

```mermaid
erDiagram
  "Plan revision" ||..o| "Active plan" : "in use"
  "Plan revision" |o..o{ Run : "pinned by"
  Run ||--o| "Simple inputs" : "freezes"
```

The compiler can share one execution across assignments with the same query and context.
A provider can answer the same query in several contexts.
The manifest lists the expected answers by execution and provider. The published plan links each execution to its Properties, Targets and markets.
[Query visibility](query-visibility.md) explains how scope and query class affect each result.

## Table Groups

### Core Domain

| Table | Purpose | Key Constraints |
|-------|---------|----------------|
| **projects** | Domains, [owned URL prefixes](owned-url-prefixes.md), brand aliases, locations, providers and project settings. `qualified_aliases` identifies the brand for Simple sentiment only. `answer_fields_recompute` records unfinished work after an identity change so the server can resume it on startup. | Unique `name` |
| **queries** | Tracked text and its origin in `provenance`. Canonry uses `normalizeQueryText` to match case and spacing variants. | Unique `(projectId, query)` on exact text |
| **query_topics** | Manual groups of Simple queries. Topic names ignore case and spacing. The display reserves “Unassigned” for queries without a topic. | Unique `(projectId, nameKey)` and `(projectId, id)` |
| **query_topic_members** | One topic per normalized query key. Removing a query leaves its assignment dormant. Adding it again restores the assignment. Deleting the topic removes its assignments. | PK `(projectId, queryKey)`. The topic must belong to the same project. |
| **competitors** | Competitor domains, origin and aliases. Matching combines curated names with accepted automatic names and excludes blocked suggestions. Curated names take precedence. | Unique `(projectId, domain)` |
| **market_competitor_names** | Learned and blocked names for market pins without a project competitor row. Blocked names survive removal and apply again on its return. | Unique `(projectId, domain)` |
| **query_basket_versions** | Immutable sets of normalized query text. A query can rejoin its history after removal. | PK `(projectId, revision)` |
| **simple_measurement_definitions** | Inputs and checksum for a Simple sweep at dispatch. Probes and older runs can lack this record. | PK `runId`. Composite FK `(projectId, runId)` → runs |
| **measurement_plan_drafts** | Editable plan. Each edit increments `etag_version` so a stale edit cannot overwrite a newer one. | Unique `projectId` |
| **measurement_plans** | Optional active-plan pointer for a project. | PK: `projectId`; composite FK `(projectId, activeVersionId)` → plan version |
| **measurement_plan_versions** | Published plans. `comparable_to_version_id` preserves [continuity](query-visibility.md#revision-continuity) for display changes or new reporting selections over unchanged assignments. | Unique `(projectId, revision)` |
| **measurement_segments** | Stable identities for Targets and groups. Omitting a key from a revision preserves it. Explicit retirement permanently prevents reuse. | Unique `(projectId, stableKey)` |
| **runs** | Run kind, trigger, status and scope. `planned_answers` counts the work selected at sweep start. `skipped_providers` and `provider_failures` explain missing work. | FK `projectId` → projects. Optional plan revision must belong to the same project. |
| **query_snapshots** | Answer text, `answer_mentioned`, source evidence and `citation_state`. Use `readCitationState` for historical rows. A `not-measured` result does not count as a miss. `requested_context` and `supported_context` distinguish location requests from provider handling. | Unique `(runId, measurementExecutionId, provider)` for non-null execution IDs. Optional query and batch references clear on deletion. |
| **run_fills** | One attempt to complete a partial plan run in place; its answers land in the parent run's own snapshot rows. | Composite FK `(projectId, runId)` → runs |
| **provider_batches** | One asynchronous [provider batch](batch-mode.md) per submission. Canonry records the submission state, provider ID, deadline, counts and quota reservation. | Composite FK `(projectId, runId)` → runs |
| **provider_batch_requests** | Maps each batch line's short `custom_id` (the row id) to its slot: execution id, query, requested model and location, and the ingest `outcome`. | FK: batchId → provider_batches (CASCADE), queryId → queries (SET NULL, indexed); unique `(batchId, executionId)` |
| **research_runs** | Ad hoc research history. `initiatedBy` records the initiating account or key. Older rows can lack this value. | FK `projectId` → projects. Unique `(projectId, idempotencyKey)` |
| **research_run_queries** | One persisted answer/evidence result per research batch query. | FK: researchRunId → research_runs, unique `(researchRunId, position)` |
| **schedules** | One schedule per project and run kind. Each row stores timing, timezone, and enablement. Migration 238 records `last_refresh_reserved_at` alongside `last_run_at` when a refresh reserves work. The nullable `calendar_dispatch` digest identifies the latest recoverable Google Business Profile sync (migration 236). For GBP, Ads and combined refreshes, `enabled` stays authoritative. A null `integration_enabled` identifies a legacy timer, and new timers store false. | Unique: `(projectId, kind)` |
| **integration_schedules** | Migration 239 moves the seven newer kinds here, preserving IDs, timer versions and `integration_enabled`. The `all_schedules` view combines both tables for current readers. Older servers only read `schedules`. | Unique: `(projectId, kind)` |
| **scheduled_refreshes** | Latest scheduled refresh slot per project and integration kind. Stores the due time, schedule identity and version, integration revision, and when dispatch started and finished. The slot survives schedule deletion so a change of schedule cannot dispatch the same slot again. | Unique `(projectId, kind)`. FK `projectId` → projects. |
| **project_notes** | Team notes on a calendar date (migration 249). A note is internal unless `client_visible` is set. Client embeds only read visible notes. | FK `projectId` → projects |
| **notifications** | Alert configurations per project | FK: projectId → projects |
| **review_webhook_deliveries** | One durable delivery per negative-review event and destination (v189), empty on upgrade. `state` is `pending`, `attempting`, `sent`, `uncertain` (a chat send that got no answer, never resent), `failed` (refused, or out of retries) or `canceled`; `retry_at` is when a pending delivery is next due. An engine timer drains due rows every minute. | FK: projectId → projects, notificationId → notifications; unique (project_id, notification_id, event_id) |
| **audit_log** | Change tracking. Authenticated actor plus nullable `credentialId` and `requestId`; client/session hints are not identity. Credential IDs remain after key deletion. | FK: projectId → projects (optional) |

#### `projects.provider_models`

The project can override the model for each provider. An empty map inherits the instance settings for future sweeps.

#### `query_snapshots.model` vs `served_model`

| Column | Meaning |
|--------|---------|
| `model` | The model Canonry requested for this answer. |
| `served_model` | The model the provider reported. A null value means the model is unknown. |

For historical comparisons, use `served_model`. A date suffix identifies a release of the same model. A different tier identifies a different model.
Some providers report only an alias. A browser session can supply no model information at all.
Never substitute the requested model for a missing observation.

### Agent Readiness Crawl Persistence

A run can have several attempts. A published snapshot identifies the crawl evidence for that run.
Each attempt keeps its own pages and links, so a retry cannot mix two inventories.

```mermaid
erDiagram
  Run ||--o{ Attempt : starts
  Run ||--o| Snapshot : publishes
  Attempt ||--o{ Page : observes
  Attempt ||--o{ Link : observes
```

The default view uses the latest UTC scan date and prefers the newest complete scan on that date.
If all scans that day are partial, Canonry selects the largest page sample. A tie goes to the newest scan.
Change comparisons require two complete scans.

The map samples up to 20,000 nodes and 50,000 edges. Canonry saves the layout at publication.
A layout failure leaves the crawl evidence intact. Map coordinates never count as a site change.

Link placement distinguishes page content from navigation. Any content occurrence makes the link editorial.
Without placement evidence, Canonry can use repeated anchor text and destinations across at least 15 fetched pages.
The map can show template links without using them to position pages.

| Table | Purpose | Key Constraints |
|-------|---------|----------------|
| **site_crawl_run_requests** | Canonical effective options and identity for a queued crawl. Migration 241 rejects writes with a null run ID. Its stored `maxPages` option is the resolved budget: the request's, else the project's `site_audit_max_pages`, else the full site. Identity schema 5 pins the exact `mainDomain` at admission. Execution stops if it changes. The request supplies extra owned domains in `sites` or defaults to the project's `site_audit_domains`. Identical requests may reuse one active run. Different options receive a conflict. | PK: `runId`; composite FK `(projectId, runId)` → runs |
| **site_crawl_attempts** | Mutable event-stream progress for one execution attempt. | Unique: `(runId, attemptNumber)`; composite FK to runs |
| **site_crawl_snapshots** | Published crawl metadata. Includes the requested and effective roots, sites, coverage, termination reason and link classification rules. Older scans without `sites` cover the main domain only. `links_removed_at` (migration 252) is set once an old scan's links and map are removed. | Unique `runId`. Composite keys identify the run and optional attempt. |
| **site_crawl_pages** | URL inventory with discovery provenance, fetch/indexability state, depth, internal-link counts, and link score. `site` (migration 219) is the bare host of another owned site the scan covered; NULL is the main domain, which is every row of an older scan. `path` never carries a host. | Unique: `(projectId, runId, attemptId, nodeKey)` |
| **site_crawl_edges** | Kept for a project's newest five scans, its newest two finished ones and the one reads open by default. Older scans keep their pages, link counts, scores and findings. Bounded typed link observations with occurrence, followability, anchor summaries, the crawler placement split (`placement_navigation_occurrences` / `placement_content_occurrences` / `placement_unknown_occurrences`; all NULL means the scan recorded none, which is different from all zero), and the template-link decision (`is_template` plus the `template_ratio` that the ubiquity fallback produced). NULL `is_template` means never classified, never "not a nav link". | Unique: `(projectId, runId, attemptId, edgeKey)` |
| **site_crawl_graph_layouts** | One immutable derived-layout status per crawl attempt, with version, failure code, source totals (including the template-link share), sampled counts, and whether template links were kept out of the physics. Absent means a pre-v127 snapshot; `unavailable` means layout could not safely publish and does not invalidate the crawl. | Unique: `(projectId, runId, attemptId)` |
| **site_crawl_graph_nodes** | The bounded, ranked subset of canonical pages rendered by the Agent Readiness map, carrying only persisted finite `x/y` coordinates. | Unique: `(projectId, runId, attemptId, nodeKey)` and `(projectId, runId, attemptId, sampleRank)` |
| **site_crawl_graph_edges** | Exact bounded, ranked canonical-edge subset used for both ForceAtlas2 and the WebGL renderer, each carrying its template-link flag; both endpoints reference persisted graph nodes. Template links stay in the sample so the map can draw them without a refetch. | Unique: `(projectId, runId, attemptId, edgeKey)` and `(projectId, runId, attemptId, sampleRank)` |
| **site_crawl_findings** | Deterministic crawl findings. Dead-link rows exist only when that run opted in. | Unique: `(projectId, runId, attemptId, findingKey)` |
| **site_crawl_event_receipts** | Idempotency receipts for streamed page, edge, metric, progress, and summary batches. | Unique: `(attemptId, sequence, batchId)` |

Agent reads use the stored page and link inventory for the selected attempt.
The graph tables hold only the map sample. Path searches follow stored internal links.

The `issue_evidence` field stores cross-page findings. A null value means the scan did not collect that evidence.
An empty `siteIssues` list means the scan found no groups within its coverage.
A change in pages or links alone cannot establish that an issue has cleared.

### Integrations — Google

| Table | Purpose |
|-------|---------|
| **google_connections** | Domain and connection metadata. The local configuration holds OAuth credentials. Unique `(domain, connectionType)`. |
| **gsc_search_data** | GSC search analytics data synced per run (query × page × country × device × date). `row_id` is SQLite's own row number (migration 251); the empty `id` column stays for older versions. |
| **gsc_daily_totals** | GSC property-level daily totals (no query/page dimensions). Headline clicks/impressions/CTR/position + daily trend source. Unique: `(project_id, date)` |
| **gsc_surface_daily_totals** | Daily clicks and impressions of whole Search Console reports: Google AI (`scope` `generativeAi`, where `web` is AI Overviews and AI Mode together), and `overall` web, Discover, Google News, News, image, video and multimodal search. Overall already includes AI: never add the two. `position` is null where Google gives none (AI and Discover). `aggregation` is how Google counted, by property or by page: only days counted alike can be compared. Google omits days without impressions. Kept after Google drops them. Key: `(project_id, scope, type, date)` |
| **gsc_surface_coverage** | The unbroken range of days read into `gsc_surface_daily_totals`, one row per report. A day inside it without a row had no impressions; a day outside it is unknown. `detailed_from` to `detailed_through` is the part whose pages, countries and devices were read too, null until a day's were |
| **gsc_ai_page_months** | Google AI clicks and impressions of each page per calendar month. Key: `(project_id, type, month, page)` |
| **gsc_ai_page_reads** | The days each month in `gsc_ai_page_months` adds up. A month is read again until its last day is published |
| **bing_link_syncs** | When Bing's list of linked pages was first and last read. One row per project |
| **bing_linked_pages** | The site's pages Bing lists with links, their link count, and when their links were last read. Key: `(project_id, url)` |
| **bing_inbound_links** | Every link to the site Bing has listed. `first_seen_at` is null for links there on the first read; `lost_at` is the first read without the link, cleared if it returns. Key: `(project_id, url, source_url)` |
| **gsc_report_breakdowns** | The pages, countries and devices behind each day of Google AI and of all traffic of the same search types (`web`, `webMultimodal`, `discover`), from 2026-05-18. Read only days in the detailed range of `gsc_surface_coverage`. Pages can add up to more than the day, because Google counts each page it showed and the property once. Primary key: `(project_id, scope, type, dimension, date, value)` |
| **gsc_query_daily_totals** | Per-QUERY daily totals fetched with `dimensions: ['date','query']` (no `page`). Summing `gsc_search_data` by query fans one SERP into one row per ranking page, inflating impressions ~0% for single-page queries but ~500% for terms where several pages rank together. Complete for queries Google NAMES; anonymized rare queries are still absent, so it does not sum to the property total. Unique: `(project_id, date, query)` |
| **gsc_url_inspections** | URL inspection results from GSC. `local_blocked` and `local_block_reason` (migration 244) record whether the site's own robots.txt, meta robots tag or X-Robots-Tag header blocks the page for Googlebot. NULL means it was not checked or could not be read, never "not blocked". `rich_result_issues` (migration 245) holds the rich result problems Google named. NULL means the inspection does not say, never that there were none. |
| **gsc_coverage_snapshots** | Index coverage snapshots from GSC. `indexed` / `not_indexed` / `unknown_pages` are three distinct states — a page with no impressions and no inspection is UNKNOWN, never not-indexed. `verified_by_inspection` / `derived_from_impressions` record how much of the number is a real Google verdict versus derived free from search analytics. |

### Integrations — Bing

| Table | Purpose |
|-------|---------|
| **bing_connections** | Domain, site URL and originating project. The local configuration holds credentials. Unique `domain`. |
| **bing_url_inspections** | URL inspection results from Bing. `local_blocked` and `local_block_reason` (migration 244) mean the same as on `gsc_url_inspections`, read for Bingbot. |
| **bing_keyword_stats** | Keyword performance data from Bing |
| **bing_coverage_snapshots** | Bing index coverage snapshots |
| **archived_connection_history** | Search Console, Bing and GA4 rows of a site or property the project no longer has selected (migration 243), as JSON chunks of up to 500 rows per table. Selecting it again moves them back. An empty `property_id` marks rows that never return: their site or property is unknown, or newer rows replaced them. |
| **stored_search_sites** | The site a project's live Search Console (`google`) or Bing (`bing`) rows came from (migration 243). The config file names the selected site and can change outside the product, so each job compares the two before it stores rows, and each site change moves the rows by this record. |

### Integrations — IndexNow

| Table | Purpose |
|-------|---------|
| **indexnow_submissions** | One row per request sent to IndexNow (migration 233): `submitted_at`, `host`, `source` (`urls` or `sitemap`), `sitemap_url`, `since`, `url_count`, the `urls` sent (JSON array) and IndexNow's `http_status` (null when no answer arrived) with its `outcome` and `message`. A dry run and a host whose key file failed write nothing. The key is never stored here: it lives in `config.yaml` under `indexnow.keys`, one entry per project id. FK: projectId → projects, cascade on delete |

### Integrations — Google Analytics

Each project syncs data from one GA4 property. Sync coverage and Search Console landing-page windows record the property ID with the data. When a connection change moves a project to another property or removes its property, Canonry puts its sync data and state away in `archived_connection_history`, and brings back what it kept for the property the project has now. The first sync of a property without kept history backfills acquisition and lead events in full.

| Table | Purpose |
|-------|---------|
| **ga_connections** | GA4 property connection (1:1 with project) |
| **ga_traffic_snapshots** | Per-page daily traffic snapshots. Includes `sessions`, `organic_sessions`, and `direct_sessions` (nullable; populated by GA4 sync) — supports per-channel landing-page breakdowns. |
| **ga_daily_totals** | GA4 property totals by date. GA4 deduplicates users within each date. `SUM(users)` over `ga_traffic_snapshots` overcounts visitors who land on multiple pages. v116 adds nullable `engagement_rate` and `new_users`. v188 adds nullable `active_users`, `organic_sessions`, `views`, `event_count`, `key_events`, `engagement_seconds`, and `bounce_rate`. The sync plans 360 complete days plus the current day in the property's reporting time zone. It replaces the date ranges that the coverage plan requests. Unique key `(project_id, date)`. |
| **ga_sync_coverage** | Successful sync dates by project and report component, including dates with no rows. Canonry reuses older coverage for the same property and report definition for 30 days. Each sync refreshes the latest 14 days in scope. It also reads the days before its scope, from the first day ever read and at most 180 days back, that no sync read or that the last one read before GA4 had `settled` them. Where landing pages are older than coverage, the days they span count as read. Primary key `(project_id, component, date)`. |
| **ga_window_metrics** | GA4 totals for each overview window (`7d` / `30d` / `90d` / `180d`) and the preceding period of equal length. Both use complete days in the property's reporting time zone. Each sync replaces the `current` and `previous` rows together (v188). GA4 computes distinct users and rates over each whole period. Figures are nullable because GA4 can return no row for a period. Unique key `(project_id, window_key, period)`. |
| **ga_traffic_summaries** | Aggregated traffic summaries |
| **ga_ai_referrals** | AI engine referral tracking. `traffic_class` splits `paid` AI traffic (paid/cpc/sponsored UTM values or GA4 paid channel groups, including tagged ChatGPT ads) from `organic`/non-paid AI referrals. Unique: `(projectId, date, source, medium, sourceDimension, channelGroup, landingPage)` |
| **ga_social_referrals** | Social media referral tracking. Unique: `(projectId, date, source, medium, channelGroup)` |
| **ga_acquisition_daily** | GA4 session acquisition rows at `(project, date, channel group, source, medium, host, landing page)` grain. `landing_page_normalized` supports page rollups; sessions are non-negative. |
| **ga_lead_events_daily** | GA4 configured lead-event counts at acquisition dimensions plus `event_name` and `attribution_scope`. Scope is `landing-page` or `channel`; counts are non-negative, and the full grain is unique. |
| **ga_measurement_sync_state** | Sync status for acquisition, leads and Search Console landing pages. If GA4 refuses the metrics, the landing page status can be `unavailable`. `attempted_at` records the last attempt. A failed attempt preserves the previous snapshot and `synced_at`. A change to `lead_event_names` triggers a full refresh. `key_event_names` records the last successful read of the property settings. `key_events_error` records the latest failure. |
| **ga_search_landing_windows** | GA4's "Google organic search traffic: Landing page + query string" report (Search Console link). Each window (`7d` / `28d` / `90d` / `180d`) ends yesterday in the property's reporting time zone. The row records the property ID, date range, time zone, GA4's TOTAL row, row count, and cap and data-quality flags. CTR and position are null when GA4 reports zero impressions. The sync can reuse fresh windows with identical request definitions. A failed sync keeps the last successful snapshot for the same property. Unique key `(project_id, window_key)`. |
| **ga_search_landing_pages** | One landing page of one window of that report: GA4's raw `landingPagePlusQueryString` in `landing_page` (never normalized), `clicks`, `impressions`, `ctr` (0..1) and `average_position` (both null with no impressions), `active_users` (GA4's plain `activeUsers`). At most 10,000 rows per window, the most clicks, then impressions, first. Unique: `(project_id, window_key, landing_page)` |
| **ga_page_windows** | GA4's page report for each overview window (`7d` / `30d` / `90d` / `180d`), migration 254. The row records the property ID, date range, time zone, GA4's TOTAL row, row count, and cap and data-quality flags. A window with no pages still has a row, which tells it apart from one never synced. Unique: `(project_id, window_key)` |
| **ga_page_metrics** | One page of one window of that report: GA4's raw `pagePath` (never normalized), `sessions`, `active_users`, `views` and `engagement_seconds`. Unique: `(project_id, window_key, page_path)` |

Both HTTP hosts repair normalized landing pages once per table and normalization
version. Version 2 preserves punctuation in query values, drops empty separators,
recognizes escaped and mixed-case tracking keys and collapses slash-only paths
and root index files. Version 3 keeps balanced parentheses in slugs.
Version 4 limits pasted HTML space cleanup to the part before the query.
Before reading a table, startup records its highest started version separately
from completion. Each page checks both versions in its write transaction.
This prevents participating repairs from overwriting a newer version's keys
while it runs or awaits retry. The repair
updates only the derived key, leaving raw URLs,
session counts, channel-only leads and analytics buckets untouched. A failed or
conflicting pass resumes from the stored rows at the next startup.

Stop other writers before upgrading. Ordinary syncs and legacy binaries can
write older keys without consulting the repair records. If any ran after a
rollback, stop the hosts and back up the database. Before restarting the newest
version, remove only the following completion records so it rechecks all five
tables. Keep the separate start records.

```sql
DELETE FROM data_repair_completions
WHERE name IN ('ga-traffic-paths', 'ga-ai-referral-paths', 'ga-acquisition-paths',
               'ga-lead-event-paths', 'web-analytics-referral-paths');
```

### Backlinks

A sync reads one Common Crawl release for every project.

| Table | Purpose |
|-------|---------|
| **cc_release_syncs** | One row per release: status, phase, the two link files with their sizes and checksums, and what the sync found. It does not record the ranks file, so a sync can be `ready` without ranks. Unique `release`. |
| **backlink_domains** | Sites that link to a project in one release. Unique `(project_id, source, release, linking_domain)`. |
| **backlink_summaries** | A project's totals for one release. Unique `(project_id, source, release)`. |
| **backlink_domain_ranks** | A domain's place in the release's ranking, and the Domain authority score worked out from it (migration 255). A null `rank` means the release does not list the domain. No row means its place was not read. Holds project and competitor domains. Primary key `(domain, release_id)`. |

### Integrations — Web analytics providers

[Web analytics](web-analytics.md) stores aggregate counts per connection (project, provider and optional Property). Credentials stay in `~/.canonry/config.yaml`. Migration 235 adds the tables below. Each sync replaces its own window in one transaction. Changing sources or disconnecting removes only that connection's counts.

| Table | Purpose |
|-------|---------|
| **web_analytics_sync_revisions** | Links each run to the current source revision in config. Replacing a source or disconnecting resets sync history. Rotating a secret keeps it. |
| **web_analytics_ai_referrals** | AI-referral counts per `(project, provider, target_key, date, signal, source, host, landing page)`, in the provider's count unit (Amplitude: page views). `signal` is `referrer`, `utm` (a `utm_source` on a page view with no referrer) or `source` (a provider's merged source dimension). `source` is the reported host or tag, never a full URL; `engine` comes from the shared AI-referrer classification. `landing_page` is a path without query string or fragment, or `(other)` (counts the provider could not break down by page) or `(not set)`. Unique on that grain. |
| **web_analytics_daily_totals** | Each synced day's site total in the same unit. A day with no AI rows counts as zero only when `ai_complete` is true. Unique `(project, provider, target_key, date)`. |

### Integrations — Social post stats

[Social post stats](social-stats.md) stores a project's own posts and their numbers. Credentials stay in `~/.canonry/config.yaml` (`socialStats.connections`). Migration 248 adds both tables. A disconnect keeps the rows, because platforms give no past numbers back. `social_mentions` is about other people's posts.

| Table | Purpose |
|-------|---------|
| **social_posts** | One post per `(project, platform, account_id, post_id)`, with its text, link and publish time as last read. FK `projectId` → projects. |
| **social_post_readings** | The post's totals since it went out, one row per UTC day: the day's last read. A null count is one the platform did not give, never zero. Primary key `(social_post_id, date)`, FK → social_posts (cascade). |

### Integrations — Google Business Profile

Local-AEO signals. The OAuth connection reuses `google_connections` with `connectionType = 'gbp'`. All surface tables are scoped to the project's selected locations.

| Table | Purpose |
|-------|---------|
| **gbp_locations** | Locations per project. `selected` controls sync and analytics. `place_id` and `maps_uri` link the location to Google Places. `reviews_access`, `reviews_access_reason` and `reviews_checked_at` describe the latest attempt to read reviews. |
| **gbp_daily_metrics** | Daily performance metrics per (location, date, metric). Each sync updates the days Google sent and never deletes a stored day. |
| **gbp_keyword_impressions** | Search-keyword impressions over the trailing synced window (one aggregate per keyword; `period_start`/`period_end` are YYYY-MM). Range-replaced each sync. Unique: `(projectId, locationName, periodEnd, keyword)` |
| **gbp_keyword_monthly** | Per-month keyword impressions series — **accumulates** across syncs (recent complete months upserted, older in-retention months preserved) so intelligence can detect month-over-month keyword drops. Unique: `(projectId, locationName, month, keyword)` |
| **gbp_place_actions** | Booking / reservation / order CTAs per location (`provider_type` MERCHANT = direct, AGGREGATOR = OTA). Range-replaced each sync. |
| **gbp_lodging_snapshots** | Hotel details saved on change. A zero `populated_group_count` means Google returned no readable groups. The owner can still have amenities on file. |
| **gbp_attributes_snapshots** | Business Profile attributes saved on change, such as amenities, accessibility features and social links. `attribute_count` counts the attributes the owner set. |
| **gbp_place_details** | Public listing details for lodging locations. `tier` records the field selection. Canonry compares these details with the lodging profile to find discrepancies. |
| **gbp_reviews** | One row per review per origin: `gbp` (Business Profile v4, every review) or `places` (public listing, at most five by relevance). Upserted on `(project_id, origin, review_name)`; timestamps normalized to millisecond ISO. `alert_state` (`none`, `baseline`, `stale`, `pending`, `sent`, `skipped`, `suppressed`) is the `review.negative` webhook queue. |
| **gbp_review_settings** | Per-project review alert settings: `negative_review_max_stars`, the highest star rating that counts as negative for `review.negative` (1-4). A row exists only while a project overrides the default of 3; served as `ProjectDto.negativeReviewMaxStars`. Kept off `projects` so the root table stays unchanged. PK and cascade FK: `project_id`. |
| **gbp_review_ratings** | Average rating and review count per location and origin, snapshot-on-change (`observed_at` re-stamped when unchanged), with the replaced values in `previous_*`. The first row per location and origin is the baseline marker for review alerts; a falling Places rating queues `review.rating-dropped` through `alert_state`. |

### Integrations — OpenAI Ads (ChatGPT ads)

| Table | Purpose |
|-------|---------|
| **ads_connections** | One OpenAI ad-account connection per project (ad accounts are not domain-bound, so this keys on project like `ga_connections`). Metadata + sync state only — the Ads Manager "SDK key" lives in `~/.canonry/config.yaml`. Each sync records the account's brand-review status plus integrity-review status and decision. `conversion_tracking_configured` is derived from whether any synced campaign carries a conversion-event setting. |
| **ads_operations** | Durable receipts for upstream mutations. Unique `(project_id, operation_key)` plus a canonical request hash prevents duplicate sends and detects key reuse with a different request. Each new receipt is bound to the live-verified `ad_account_id`; legacy unbound receipts and receipts presented under another account remain unresolved. State is `pending`, `reconciling`, `succeeded`, `failed`, or `unknown`; ambiguous outcomes are reconciled by reading a checkpointed provider ID and are never resolved by retrying the original mutation. `reconcile_strategy` is the closed `known_entity`, `create_fingerprint`, or `manual_only` policy; an uncheckpointed create stays unknown because mutable-field equality cannot prove provenance. `reconcile_parent_id` independently binds a parented create and `reconcile_fingerprint` hashes the provider-visible safe-field projection actually compared during recovery. Attempt timestamps and an expiring worker lease support a five-attempt exponential-backoff policy; exhausted receipts remain visible as `unknown` with `ADS_RECONCILIATION_QUARANTINED` but are never reclaimed again. Stores sanitized error metadata and verification inputs, never the SDK key, URLs, or raw request payload. |
| **ads_activation_grants** | Short-lived human approvals for one exact campaign tree. The row binds the canonical manifest hash and JSON, project, advertiser account, approver key, distinct executor key, expiry, lifecycle state, and the single activation operation that consumed it. Revocation is allowed only before execution. No provider credential or creative payload is stored. |
| **ads_operation_steps** | Durable child checkpoints for a grant-bound campaign-tree activation. Each ordered campaign, ad-group, or ad step records the approved upstream timestamp, execution/rollback state, verified provider timestamp, and sanitized remediation text. These checkpoints let a replay inspect an ambiguous step without blindly resending activation and preserve the ads-first / groups-second / campaign-last execution order. |
| **ads_campaigns** | Each sync replaces the project’s campaign snapshots. Rows keep upstream IDs, description, flight dates, lifecycle timestamps, budgets in micros, conversion events and targeting. The bidding type is `impressions` or `clicks`. |
| **ads_ad_groups** | Ad-group snapshots incl. description, upstream lifecycle timestamps, and the closed `billing_event_type` vocabulary (`impression` or `click`). `context_hints` (JSON `string[]`) is the targeting primitive — entries are multi-line strings of newline-separated example queries; the paid/organic overlap matcher joins these against tracked queries. Cascades off `ads_campaigns`. |
| **ads_ads** | Ad snapshots with the `chat_card` creative JSON and review status. Cascades off `ads_ad_groups`. |
| **ads_insights_daily** | Daily performance by level, entity and date. Canonry converts spend from decimal dollars to integer micros on import. A new sync replaces each matching row. Canonry calculates ratios at read time. |

### Server-Side Traffic Ingestion

| Table | Purpose |
|-------|---------|
| **traffic_sources** | Connection status, source settings, sync lease and last observed queue depth. Push sources store a bearer digest. The local configuration holds secrets. Access-log sources (`generic-log`) have none. `ai_referral_older_count_until` and `ai_user_fetch_older_count_until` mark hours that used earlier counting rules. `web_bot_auth_first_reported_at` keeps the first accepted report of Worker signature support. `web_bot_auth_coverage_started_at` starts the current period. A pause, Queue replacement or older Worker delivery clears that period. Both start with NULL. FK `projectId` → projects. |
| **traffic_event_receipts** | Durable transport-neutral idempotency claims keyed by `(source_id, event_id)`. A push receiver or buffered pull consumer claims the event in the same transaction as its rollup writes, then acknowledges upstream only after commit. `expires_at` lets each delivery mode retain claims for its full replay/redelivery horizon: direct push keeps them 10 minutes; Queue pull keeps them for the Queue's live retention (read from Cloudflare each sync) plus 10 minutes, or 14 days plus 10 minutes when that read fails. FK: sourceId → traffic_sources (cascade). |
| **traffic_log_import_hours** | The access-log import ledger, one row per `(project_id, ts_hour)` (UTC hour of request time) an import read: `fingerprints` is a BLOB of the sorted 8-byte fingerprints of the hour's imported AI lines, `line_count` their number (0 in an hour with none), and `covered_from` / `covered_through` the first and last request time the log read in that hour, outside the hours another source holds. Claimed in the same transaction as the rollups the lines write, so a line is here exactly when its hits are counted; importing it again counts it in `linesDuplicate`. Every other write path (a pulled source's sync or backfill, a Cloudflare Queue drain or direct push) leaves the requests inside an hour's span to the log, compared at whole seconds and from the second before the span (nginx logs a request when it ends), so a source that delivers requests in imported hours does not count them again. Keyed by project, not source, so a log imported into a later log source still counts once. Kept for the life of the project. PK: `(project_id, ts_hour)`. FK: projectId → projects (cascade). |
| **crawler_events_hourly** | Hourly rollup of server-observed bulk crawler hits (GPTBot, OAI-SearchBot, PerplexityBot, Googlebot, etc.). Composite PK `(projectId, sourceId, tsHour, botId, verificationStatus, pathNormalized, status)` so repeat syncs upsert via `hits + ?`. Excludes the per-user-fetch UAs — those land in `ai_user_fetch_events_hourly`. |
| **traffic_verification_manifests** | Each IP-range list or signing key that verified traffic, stored once by `id` (migration 250). `crawler_verification_manifests_hourly` and `ai_user_fetch_verification_manifests_hourly` count hits per `manifest_id`. Their own `manifest_json` is null, except in rows an older version wrote. |
| **ai_user_fetch_events_hourly** | Hourly counts of requests that AI services make on behalf of users. These counts exclude bulk crawls. The key follows `crawler_events_hourly`. |
| **ai_referral_events_hourly** | Hourly AI referral arrivals by landing page. Hours before `ai_referral_older_count_until` can include later requests from the same visit. Trend comparisons exclude those hours. Subtract paid and organic arrivals from the total to get unclassified arrivals. Older rows without a split count as unclassified. |
| **ai_referral_visitors** | Each visitor's recent AI-referral arrivals per source and engine, so ingest does not count a later request of the same visit as another arrival when it lands in a later or older batch. `visitor_key` is an HMAC (the install's journeys secret) over project, source, IP, user agent and engine; no address is stored, and nothing is stored without the secret. `arrivals` (JSON, oldest first, at most 50) marks each arrival that a same-site request stood in for; writes merge into it and `last_arrival_at` is the newest. Rows are dropped 44 days after it. PK: `(project_id, source_id, visitor_key)`. FK: sourceId → traffic_sources (cascade). |
| **unrecognized_agent_events_hourly** | Hourly hits per bot or agent name no classifier rule recognized, PK `(projectId, sourceId, tsHour, agentName)`, with the latest user agent and path as a sample. When a rule later recognizes a name, its hours move into `crawler_events_hourly` or `ai_user_fetch_events_hourly` as claimed hits with the path `(path not recorded)` and status 0. |
| **traffic_reclassification_state** | Fingerprint, completion time and summary of the last classification pass. After startup, `canonry serve` checks the fingerprint. If the rules changed, it reclassifies stored traffic. |
| **unrecognized_agent_notify_state** | One row per unrecognized agent name a project has decided on for the `traffic.agent.discovered` alert, PK `(projectId, agentName)`: `sent` (a webhook accepted it), `skipped` (nothing subscribed), `stale` (first seen before the 7-day window) or `baseline` (first seen in the project's first 7 days of recorded traffic). Each name alerts at most once. |
| **raw_event_samples** | Bounded sample tail for classifier debugging. Source writes reject already-expired samples and prune source-local rows; a startup and daily global sweep removes expired rows from dormant sources. Timestamps are canonical UTC, and the 30-day boundary is inclusive. FK: sourceId → traffic_sources. |
| **journey_visitors** | AI visitor journeys: one row per keyed visitor with at least one AI-referred visit, followed from that first AI visit (earlier visits are not stored). `visitor_key` is an HMAC (the install's `journeys.visitorKeySecret`, kept in config.yaml, never here) over project, key basis, IP and user agent; `key_basis` is `ip-ua`, or `ua` for sources with no IP (Vercel), which can merge people on the same device and browser version. No IP is stored. Holds the full `user_agent`, `first_ai_at`/`first_ai_engine`, `last_ai_at` and `last_seen_at` (writes only widen these bounds), and `capped_days`, the UTC days on which the key reached the 300-requests-per-day cap (a set, so replays never count twice; AI touches are always stored). PK: `(project_id, visitor_key)`. FK: projectId → projects (cascade). |
| **journey_visitor_aliases** | A visitor key that ingest found to be another visitor seen from a new IP (iCloud Private Relay, a mobile network): its first request loaded the same AI-tagged page as that visitor, with the same browser, within 5 seconds. Requests under `alias_key` are kept under `visitor_key`; both are keyed hashes, never an IP. Journey retention drops a row once its visitor is gone. PK: `(project_id, alias_key)`. FK: projectId → projects (cascade). |
| **journey_visits** | 30-minute visits of those visitors: requests within 30 days after an AI visit, and the rest of a visit already kept. A late request that becomes a visit's first rewrites its `landing_path` and entry. `entry_class` is `ai` / `search` / `social` / `paid` / `referral` / `direct`, with `entry_name`, `entry_host`, `paid`, `landing_path`, `request_count` and `page_count`. A request from a different outside source starts a new visit; a same-site, sign-in, payment or booking-engine referer is a step inside one. A background data call never opens a visit or becomes its first request. FK: sourceId → traffic_sources (cascade). |
| **journey_events** | Requests per visit, with timestamps, methods, masked paths, status and request kind. Only page requests can renew the AI lookback period. Canonry recalculates visit times and counts after each write. The unique key `(project_id, source_id, source_event_id)` prevents duplicates. The daily cleanup removes events after 180 days and visitors without visits. |

### Sentiment

One answer can describe several subjects. Each work item evaluates one subject against one version of the answer and evaluator.
Several jobs can share that assessment. Retries record separate attempts but produce at most one stored result.

```mermaid
erDiagram
  Answer ||--o{ Assessment : supplies
  Assessment ||--o{ Attempt : records
  Assessment ||--o| Result : yields
```

| Table | Purpose |
| --- | --- |
| **sentiment_definitions** | Immutable evaluator content, content hash, and requested Jev model. A source answer changes assessment identity without changing the reusable definition. |
| **sentiment_settings** | Default-off project opt-in, effective sentiment enablement configuration, enablement epoch, completion-sequence boundary, reconcile cursor, round-robin dispatch turn, and persisted install suspension. No credentials. |
| **sentiment_completion_receipts** | Monotonic AUTOINCREMENT completion order, including fills. Enablement uses the sequence high-water mark, which survives source deletion. |
| **sentiment_jobs / sentiment_job_items** | Project/action/idempotency-key admissions and frozen selections. Per-selection cancellation remains visible when a later explicit backfill reuses the assessment. Jobs keep incremental member counts by dispatch state. |
| **sentiment_work_items** | One leased work identity per project, snapshot, source-text hash, subject hash, and evaluator definition. Exact frozen inputs and usage edges, durable retry time, attempt count, and dispatch priority (automatic before backfill); indexed by (run_id, snapshot_id) for snapshot cascades. |
| **sentiment_results** | One stored result per assessment work item. Migration 240 rejects writes with a null work item ID. Composite foreign keys prevent cross-project source/result links and cascade evidence cleanup with source deletion. |
| **sentiment_attempts** | Each external dispatch, requested/returned model, reported or unknown usage, safe failure, and estimated rate-limit tokens. Reported tokens also enter `llm_usage_events` as provider `typesafe`. Result uniqueness does not guarantee exactly-once remote billing after a crash. |
| **sentiment_alert_runs** | One row per sweep a project has decided on for the `sentiment.unfavorable` alert (migration 224), PK `(projectId, runId)`, both cascading: `sent` (a webhook accepted it), `skipped` (nothing subscribed), `quiet` (no answer newly unfavorable) or `baseline` (settled before the project's first alert pass). Written only by `Notifier.dispatchSentimentAlerts` once the sweep's automatic sentiment jobs have no pending, retrying or running assessment, the worker has admitted every class of its newest completion receipt (`sentiment_settings.reconciled_sequence`), and every earlier sweep has settled. A sweep no webhook accepted, or one read while sentiment is off, has no row and is retried while its jobs are under 7 days old. |
| **sentiment_dispatch_state** | One install-wide row: the provider rate-limit or credential pause, next dispatch time, rate-limit streak and a one-way credential fingerprint (never the key). |

Sentiment JSON columns use native Drizzle JSON mode. Provider calls run outside database transactions. Migration 164 creates the tables, supporting composite indexes, and an immutable-definition update trigger; it does not enable projects or admit historical work.

### Social Monitoring

| Table | Purpose |
|-------|---------|
| **social_mentions** | One social post a social monitoring run found (migration 225), with columns named after contracts `SocialMentionResult`: platform, the platform's post id and URL, `matched_query` (the search term that found it; null for a post found by a domain-only search, never an invented query), author, title and text, `linked_urls` (the project URLs the post links to; link data, not a mention), nullable sentiment, `likes`/`shares`/`comments`, `community` (a subreddit on Reddit), `hashtags` and `metadata` (platform-specific fields such as a platform score). Author, follower and engagement fields are null when the platform does not expose them, never zero. Unique: `(projectId, platform, externalId)`, so each project keeps its own copy of a post. FK: projectId → projects (cascade); `(projectId, runId)` → `runs(project_id, id)` (cascade; the pair must match). No tracked-query link: it is deferred until a caller needs one, and then needs a key that checks the query belongs to the same project |
| **social_connections** | Which social platforms a project has connected (migration 225): `token_expires_at`, `scopes` and `metadata` only. SQLite holds connection metadata only; secrets live in `~/.canonry/config.yaml` per root AGENTS.md "Authentication Storage": install-level app credentials once per platform (`SocialMonitorConfig` in contracts) and, for platforms that authorize per project, project-level grants keyed by `projectId` (`SocialMonitorProjectGrant` in contracts), the same two levels as `GoogleAdsConfigEntry` and its `connections[]` in `packages/canonry/src/config.ts`. Unique: `(platform, projectId)`. FK: projectId → projects (cascade) |

### Intelligence

| Table | Purpose |
|-------|---------|
| **insights** | Per-run analysis insights (regressions, gains). FK: projectId → projects, runId → runs |
| **health_snapshots** | Per-run mention and citation health. Mention rates use all pairs. Citation rates exclude pairs whose sources the adapter cannot measure. FK: projectId → projects, runId → runs |

### System

The project search index excludes Aero memory and conversations. The administrator search index stores these separately.

Canonry stores a unique digest, scopes and an optional project restriction for each access key.
Delegated keys retain the originating user and grant for authorization and research attribution.

| Table | Purpose |
|-------|---------|
| **users** | Named accounts with a unique normalized name and an administrator or viewer role. |
| **user_sessions** | One token digest per signed-in browser. Deleting the user removes these sessions. |
| **dashboard_sessions** | Browser sessions for password or key sign-in. Each session binds a token digest to its credential and expires after twelve hours. Rotation or revocation removes bound sessions. Named accounts use `user_sessions`. |
| **project_search_docs** | Searchable project evidence, including answers, insights, research, social posts and reviews. The `project_search_fts` index uses these rows. |
| **agent_search_docs** | Aero memory and conversation text for the separate `agent_search_fts` index. This excludes raw tool results. |
| **usage_counters** | Rate limiting and usage tracking. Unique: `(scope, period, metric)` |
| **provider_connection_tests** | The latest provider connection test per connection (migration 215; PK: `provider`, the connection name; no foreign key, since connections live in config.yaml). Holds the result as returned (`status`, redacted `message`, `model`, `checkedAt`, `durationMs`) and `fingerprint`, a keyed HMAC of the registration the test checked (key, endpoint, model, CDP endpoint, Vertex settings), never a credential. A connection's `lastTest` reads the row only while its active registration still matches the fingerprint, so a changed key or endpoint hides it while a restart or an unchanged reload keeps it; disconnecting deletes it. |
| **doctor_health_state** | Last scheduled check, failures and accepted alerts per project. `pendingSignature` keeps undelivered breaches across restarts. Delivery or recovery clears pending breaches. The notifier compares check IDs to identify new or worse failures. |
| **site_health_notify_state** | Critical page problems that a webhook accepted for each project. `reportedKeys` pairs the defect ID with a URL hash. A complete scan clears resolved problems so a recurrence can trigger another alert. A partial scan only adds problems. |
| **runtime_logs** | Sanitized runtime messages and allowlisted metadata, queried with indexed identity/time filters and opaque keyset cursors. Default retention: 100,000 events/seven days. Separate from business audit history; logs contain no raw HTTP bodies, headers, or provider payloads. |
| **runtime_log_metadata** | Store identity, sequence, and eviction accounting for restart-safe pagination and honest retention/loss reporting. Runtime diagnostic data is bounded; audit history is not pruned by this policy. |
| **oauth_clients** | OAuth 2.1 clients for the remote MCP surface. `registration` records how one came to exist: `operator` (created deliberately) or `dynamic` (registered itself over the open RFC 7591 endpoint and chose its own display name, so the consent screen marks that name unverified). `secretHash` is NULL for a public client authenticating by PKCE alone. `redirectUris` is an exact-match allowlist, except that RFC 8252 s7.3 lets the PORT float for loopback redirects so a native app can bind an ephemeral one. Revoking a client also revokes its outstanding tokens |
| **oauth_authorization_codes** | Single-use authorization codes, 60s TTL, bound to their PKCE challenge and RFC 8707 resource. Key is the SHA-256 of the code. Burned on first redemption even when that attempt fails, so a wrong verifier cannot be retried. FK: clientId → oauth_clients, userId → users |
| **oauth_grants** | Durable identity of one authorization and its rotated token family. Revocation covers all access/refresh tokens and delegated MCP keys for that grant. Migration 199 groups historical tokens only within the same user, client, audience and scope because historical rotations stored no lineage. It removes only tokens with a missing client or user, and retires old `mcp-session:<delegatedUserId>` keys plus unbound keys under the reserved `mcp-session:` namespace and their dashboard sessions; clients reinitialize with preserved OAuth tokens. Ordinary keys outside that namespace and Aero viewer keys survive. FK: clientId → oauth_clients, userId → users |
| **oauth_tokens** | Issued access and refresh tokens, stored as SHA-256 digests for the same reason `user_sessions` stores one: the row records that a token exists, it is not a way to become it. `resource` is the audience and is enforced on every resource request. Refresh tokens rotate atomically and retain `grantId`; revoking a valid token revokes its entire family. Explicit revocation of a stale token is a no-op; authenticated reuse of a consumed refresh token at the token endpoint revokes the active family. FK: grantId → oauth_grants, clientId → oauth_clients, userId → users |
| **user_external_identities** | Sign in with ChatGPT identities linked to accounts (migration 220). Unique: `(issuer, client_id, subject)`, so a new OAuth client ID starts new links; and `(user_id, provider)`, one ChatGPT identity per account. `email` is display only and never decides which account an identity signs in to. FK: `userId` → users (cascade) |
| **user_invitations** | Email invitations to sign in with ChatGPT. `email_key` is the trimmed lower-cased address a VERIFIED ChatGPT email is matched against; the first match creates the account with `role` and sets `accepted_at` / `accepted_user_id`. Expires after 14 days; re-inviting revokes the pending row. Never attaches to an existing account. FKs: `created_by_id`, `accepted_user_id` → users (set null) |
| **chatgpt_plan_connections** | One person's ChatGPT plan grant for their own Aero turns. PK `user_id`; `id` is new on every connect. `tokens` is AES-256-GCM ciphertext under `chatgpt.tokenKey` with the connection id and account as associated data, the one credential kept in the database (per person, rotated hourly); `scopes` is what OpenAI granted. Refresh is compare-and-swap on `revision`. `status` is `connected` or `reconnect-required`. FKs: `user_id` → users, `identity_id` → user_external_identities (cascade) |
| **chatgpt_login_transactions** | In-flight ChatGPT sign-ins, single use, ten minutes. Holds digests of the OAuth `state` and of the browser-binding secret only; the PKCE verifier stays in the browser's HttpOnly cookie. `intent` is `login` or `connect` (with the signed-in `user_id`) |

Health notification migration 183 adds nullable native JSON `urgentReceipts`
to `doctor_health_state` and `site_liveness_state`. Each notification id stores
its URL and outstanding breach signature or outage timestamp. These histories
separate new destinations from receivers that already heard an alert. Legacy
`urgentNotified` and `urgentNotifiedAt` remain aggregate summaries. Older rows
without recipient identity establish no receipt, and changed aggregate summaries
invalidate histories left behind by an older writer.

### Agent

| Table | Purpose |
|-------|---------|
| **agent_sessions** | One active operator Aero conversation per project. Durable half of the hybrid session registry — stores transcript, queued follow-ups, and chosen provider/model so a live pi-agent-core Agent can be rehydrated after a restart. Unique: `projectId`. FK: projectId → projects |
| **agent_provider_cooldowns** | Install-wide Aero automatic-work holds shared across projects and restarts. Primary key is a provider/credential digest. Stores a safe auth/billing reason, expiry and unique failure identity, so an older in-flight success cannot clear a newer failure. No credentials or raw provider text. The provider status shows only reason, retry time and recovery instructions. |
| **agent_conversations** | Archived operator Aero conversations. Stores title, transcript, prompt snapshot, model, pending follow-ups, and timestamps. New/resume swaps with the active slot in one transaction. `llm_usage_events` and `agent_tool_events` keep the conversation id through new, resume and archive (a plain column since migration 165, because the id moves between the two tables); deleting a conversation clears it. FK: projectId → projects |
| **agent_memory** | Project-scoped durable notes written by Aero (`remember`), the operator, or the compaction summarizer. Shared notes and only the active conversation's compaction summaries hydrate its system prompt under `<memory>`. Keys starting with `compaction:` are reserved for summarized transcript slices. Unique: `(projectId, key)`. FK: projectId → projects |

### Discovery (three-ring model)

| Table | Purpose |
|-------|---------|
| **discovery_sessions** | One row per `canonry discover run` invocation. Captures the research artifact for a session: ICP snapshot, seed/dedup/probe phase counts, bucket counts (cited / aspirational / wasted-surface), `competitor_map` as a JSON array of `{domain, hits}` entries (default `'[]'`), a nullable `warning` (non-fatal operator flag, e.g. the seed-dedup degenerate-collapse guard), and the nullable seed-source diagnostics `seed_from_answer_count` / `seed_from_grounding_count, seed_brand_filtered_count` (split of raw seed candidates by origin — answer text vs. grounding fan-out — recorded at seed time; null on legacy sessions, consumed by no gate). Status flows `queued → seeding → probing → completed` (or `failed`). FK: projectId → projects |
| **discovery_probes** | One row per (session × candidate query) probe. Stores the query text (free-form — not promoted to `queries` until the operator adopts it), citation_state, cited_domains, `answer_mentioned` (the answer-text mention signal, independent of citation; nullable for legacy rows), bucket classification, and raw provider response. Gemini executes the probes. The bucket uses cited domains, and `answer_mentioned` remains a separate signal. FK: sessionId → discovery_sessions, projectId → projects |
| **research_runs / research_run_queries** | Saved, isolated free-form research batches. Each result stores the answer, source links, cited domains, answer-text named competitors, and cited competitor domains as separate signals. They never create tracked `queries`, shared `runs`, snapshots, insights, notifications, or schedules. |

### Content

| Table | Purpose |
|-------|---------|
| **content_target_dismissals** | Per-recommendation "mark addressed" records. Content-target reads filter out any `target_ref` present here. List, dismiss, and restore records through the CLI or MCP. Unique: `(projectId, targetRef)`. FK: projectId → projects |
| **recommendation_explanations** | Cached LLM prose rationale ("Why this?") for a content recommendation. Keyed by prompt version so a template bump invalidates forward. Unique: `(projectId, targetRef, promptVersion)`. FK: projectId → projects |
| **recommendation_briefs** | Cached LLM **structured** content brief (`brief` JSON column: `{targetQuery, winnabilityClass, angle, whyWinnable, schemaHookup, controllableSurfaceRationale}`). Separate table from `recommendation_explanations` so the structured payload and its version-keyed cache never collide with the prompt-version-blind explanation lookup. Gated to `ownable` targets. Unique: `(projectId, targetRef, promptVersion)`. FK: projectId → projects |
| **domain_classifications** | Durable per-domain cited-surface classification (`competitorType`) accumulated from discovery completions, upserted last-write-wins. Powers the deterministic `winnabilityClass` gate on content targets without re-running discovery. Unique: `(projectId, domain)`. FK: projectId → projects |
| **source_owners** | Ownership of cited social channels, communities, profiles and posts. The longest matching pattern identifies the brand or a tracked competitor. Link patterns preserve query string case for IDs. A competitor assignment stays dormant while the project does not track that competitor. Unique `(projectId, pattern)`. |
| **cited_source_details** | What an outside lookup said about one cited link, stored once per link written one way (`url`). Today only YouTube videos: `status` is `found` (with `title`, `account_key` and `account_name` for the channel, whitespace cleaned) or `unavailable` (with `http_status`; removed, private or embedding off). An `unavailable` row is asked about again only when the lookup is called with `retryUnavailable`, which rewrites it. A request YouTube refuses for a reason that is not about the video stores no row. Internal: the cited social posts read joins it for a video's title and channel. Unique: `(projectId, url)`. FK: projectId → projects |

### Webflow

| Table | Purpose |
|---|---|
| `webflow_snapshot_runs` | Migration 227. Tracks one active sync per project, its connection, host, locale, cursor, lease, input revisions and coverage. Deleting the project removes its runs. |
| `webflow_snapshot_observations` | Migration 227. Stores projected public evidence and pinned signals once per snapshot and content identity. Deleting a run removes its observations. |
| `webflow_draft_create_attempts` | Migration 228. Records a destination, reference hash, slug hash and confirmed item ID. Only pending attempts reserve a slug. These records prevent duplicate submissions across connections. |

## JSON Columns

Read columns with Drizzle’s `mode: 'json'` directly. For plain text columns that contain serialized JSON, use `parseJsonColumn()` from `@canonry/canonry-db`.
The table uses Drizzle field names.

| Table.Column | Expected Shape |
|-------------|---------------|
| `projects.locations` | `LocationContext[]` |
| `projects.providers` | `string[]` |
| `projects.tags` | `string[]` |
| `projects.labels` | `Record<string, string>` |
| `projects.ownedDomains` | `string[]` |
| `projects.ownedUrlPrefixes` | `string[]` of normalized host/path entries, default `[]` |
| `measurement_plan_versions.canonicalJson` | Serialized plan document. Use `schemaVersion` to select the decoder. |
| `runs.citationOwnership` | Project domains and owned URL prefixes at dispatch, retained for delayed results. Null on older runs. |
| `runs.measurementManifest` | `MeasurementRunManifestV1` (native `mode: 'json'`) |
| `runs.providerDispatchModes` | `Record<provider, 'batch'>` (native `mode: 'json'`; null = every provider sync) |
| `runs.pendingProviderErrors` | `Record<provider, message>` (native `mode: 'json'`) |
| `runs.providerFailures` | `Record<provider, RunProviderFailure>` (native `mode: 'json'`) |
| `projects.providerDispatchModes` | `ProviderDispatchModesMap` (native `mode: 'json'`) |
| `competitors.aliases` | `string[]` (native `mode: 'json'`; normalized by `normalizeCompetitorAliases`) |
| `competitors.autoAliases` | `CompetitorAutoAlias[]` (native `mode: 'json'`) |
| `competitors.blockedAliases` | `string[]` (native `mode: 'json'`; compared by brand key) |
| `market_competitor_names.autoAliases` | `CompetitorAutoAlias[]` (native `mode: 'json'`) |
| `market_competitor_names.blockedAliases` | `string[]` (native `mode: 'json'`; compared by brand key) |
| `query_snapshots.usage` | `SnapshotUsage` (native `mode: 'json'`) |
| `provider_batch_requests.requestedContext` | `LocationContext` (native `mode: 'json'`) |
| `query_snapshots.rescoredOwnership` | Domains and URL prefixes used when a backfill changed this answer's citation state. Null keeps the run's original rules. |
| `query_snapshots.citedDomains` | `string[]` |
| `research_run_queries.groundingSources` | `GroundingSource[]` |
| `query_snapshots.competitorOverlap` | `string[]` (legacy mixed mention/citation evidence; never a metric source by itself) |
| `query_snapshots.wrongSubjectTargetKeys` | `string[]` or null (Advanced Properties sentiment judged `wrong-subject` for the answer) |
| `insights.recommendation` | `{ action: string; detail?: string }` |
| `insights.cause` | `{ category: string; detail?: string }` |
| `health_snapshots.providerBreakdown` | `Record<string, { citedRate: number \| null; mentionRate: number; cited: number; mentioned: number; total: number; citationNotMeasured?: number }>`. `citedRate` is `cited / (total - citationNotMeasured)`, null when none of the engine's pairs carried sources. Older snapshots lack the mention fields and `citationNotMeasured`; Canonry reads them as 0. |
| `discovery_sessions.competitorMap` | `Array<{ domain: string; hits: number; competitorType: DiscoveryCompetitorType }>` |
| `discovery_probes.citedDomains` | `string[]` |
| `discovery_probes.competitorCandidates` | Cited hosts eligible for competitor promotion after excluding owned pages. Null uses the complete cited host list. |
| `research_run_queries.namedCompetitors` | `string[]` |
| `research_run_queries.citedCompetitorDomains` | `string[]` |
| `projects.socialPlatforms` | `SocialMonitorPlatform[]` (native `mode: 'json'`) |
| `social_mentions.linkedUrls` | `string[]` (native `mode: 'json'`) |
| `social_mentions.hashtags` | `string[]` (native `mode: 'json'`) |
| `social_mentions.metadata` | `Record<string, unknown>` (native `mode: 'json'`; platform-specific fields) |
| `social_connections.scopes` | `string[]` (native `mode: 'json'`) |
| `social_connections.metadata` | `Record<string, unknown>` (native `mode: 'json'`) |
| `recommendation_briefs.brief` | `ContentBriefDto` (native `mode: 'json'`, not via `parseJsonColumn`) |

## Conventions

- Most records use text IDs. Some tables use composite keys or integer sequences.
- Check the schema for each foreign key’s deletion rule. Deleting a run removes its answer snapshots. Removing a query preserves them.
- Projects with the same domain can share a Google or Bing connection. Each project can connect to one GA4 property.
