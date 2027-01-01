import { sql } from 'drizzle-orm'
import { blob, check, customType, foreignKey, index, integer, primaryKey, real, sqliteTable, sqliteView, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { asRecord, competitorAutoAliasSchema, isIndependentRefreshKind } from '@canonry/canonry-contracts'
import { parseJsonColumn } from './json.js'
import type { AgentProviderBackgroundPause, AiReferralEngine, GscAiReportType, GscReportBreakdown, GscReportScope, GscReportType, GscRichResultIssue, WebAnalyticsSignal, IndexNowSubmissionOutcome, IndexNowSubmissionSource, LocalBlockReason } from '@canonry/canonry-contracts'
import type { AgentJourneyCorrelationBasis, AgentTrustReason, StoredAgentTrust, CompetitorAutoAlias as StoredCompetitorAutoAlias, CompetitorAutoAliasMode, ConfigSource, ProviderAccountStreak, ProviderBatchRequestOutcome, ProviderBatchStatus, ProviderDispatchMode, ProviderDispatchModesMap, RunProviderFailure, RunSyncSummary, SiteCrawlIssueEvidence, SiteCrawlSiteDto, SnapshotUsage, SocialMonitorPlatform, SocialPlatform, VerificationStatus } from '@canonry/canonry-contracts'
import type { RefreshKind, SchedulableRunKind, CalendarRecurrence, AdsActivationEntityType, AdsActivationGrantState, AdsActivationManifest, AdsOperationStepState, AdsReconcileFields, BacklinkSource, ContentBriefDto, ConversionTrackingContract, DiscoveryCompetitorMapEntry, DiscoveryCompetitorType, AiReferralTrafficClass, LocationContext, ProviderModels, ProviderName, SiteAuditCrossCuttingIssueDto, SiteAuditEffectiveRequest, SiteAuditFactorSummaryDto, SiteAuditPageFactorDto, SiteAuditScheduleChecks, MeasurementConfig, GaLeadAttributionScope, GaMeasurementComponentStatus, GaOverviewWindow, GaSearchLandingStatus, GaSearchLandingWindow, GoogleAdsCustomerStatus, GoogleAdsSnapshotKind, GoogleAdsSnapshotPayload, GtmSnapshotKind, GtmSnapshotPayload, GbpReviewAlertState, GbpReviewOrigin, GbpReviewsAccess, SimpleMeasurementDefinition, TrafficVerificationManifest } from '@canonry/canonry-contracts'

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull().unique(),
  displayName: text('display_name').notNull(),
  canonicalDomain: text('canonical_domain').notNull(),
  ownedDomains: text('owned_domains', { mode: 'json' }).$type<string[]>().notNull().default([]),
  ownedUrlPrefixes: text('owned_url_prefixes', { mode: 'json' }).$type<string[]>().notNull().default([]),
  aliases: text('aliases', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /**
   * Operator-chosen subset of `aliases` that Simple sentiment tells the
   * evaluator are this brand's own names. Frozen into each Simple run's
   * sidecar at dispatch; never read by mention detection or query classes.
   */
  qualifiedAliases: text('qualified_aliases', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /** Site Health page budget for scans that set none; null means the full site (up to 50,000 pages). */
  siteAuditMaxPages: integer('site_audit_max_pages'),
  /**
   * Owned domains every Agent Readiness scan covers besides the main domain,
   * as bare hosts, unless a scan names its own. Each is one of `ownedDomains`;
   * empty means the main domain only.
   */
  siteAuditDomains: text('site_audit_domains', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /**
   * What the unattended answer-derived competitor alias pass does
   * (`CompetitorAutoAliasMode`), queued after a completed or partial sweep, a
   * competitor add, an unblock or a market pin write that changes pins: `off`
   * (no pass), `preview` (the default: the pass logs what it would change and
   * stores nothing) or `apply` (it stores the names). An explicit apply-now
   * stores in every mode.
   */
  competitorAutoAliases: text('competitor_auto_aliases').$type<CompetitorAutoAliasMode>().notNull().default('preview'),
  /**
   * A recompute of the stored per-snapshot answer fields that the local server
   * queued after an identity change and has not finished: `full` (a project
   * alias change, `answer_mentioned` too) or `competitors` (a competitor names
   * change). Null when none is owed. The recompute queue lives in memory, so
   * the server requeues every project carrying one when it boots.
   */
  answerFieldsRecompute: text('answer_fields_recompute').$type<'full' | 'competitors'>(),
  country: text('country').notNull(),
  language: text('language').notNull(),
  tags: text('tags', { mode: 'json' }).$type<string[]>().notNull().default([]),
  labels: text('labels', { mode: 'json' }).$type<Record<string, string>>().notNull().default({}),
  providers: text('providers', { mode: 'json' }).$type<string[]>().notNull().default([]),
  providerModels: text('provider_models', { mode: 'json' }).$type<ProviderModels>().notNull().default({}),
  /**
   * Provider -> how its slots are dispatched on SCHEDULED sweeps (`sync`, the
   * default, or `batch`). Only a preference: a provider the instance cannot
   * batch, or a run that is not a full plan sweep, still runs sync. Manual runs
   * ignore it unless the request asks for batch.
   */
  providerDispatchModes: text('provider_dispatch_modes', { mode: 'json' }).$type<ProviderDispatchModesMap>().notNull().default({}),
  measurement: text('measurement_config', { mode: 'json' }).$type<MeasurementConfig>().notNull().default({
    marketingHosts: [],
    brandTerms: [],
    leadEventNames: ['generate_lead'],
  }),
  locations: text('locations', { mode: 'json' }).$type<LocationContext[]>().notNull().default([]),
  defaultLocation: text('default_location'),
  autoExtractBacklinks: integer('auto_extract_backlinks', { mode: 'boolean' }).notNull().default(false),
  configSource: text('config_source').$type<ConfigSource>().notNull().default('cli'),
  configRevision: integer('config_revision').notNull().default(1),
  icpDescription: text('icp_description'),
  /** The social platforms this project monitors (`SocialMonitorPlatform` values, each at most once); default `[]`, none. */
  socialPlatforms: text('social_platforms', { mode: 'json' }).$type<SocialMonitorPlatform[]>().notNull().default([]),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const queries = sqliteTable('queries', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  query: text('query').notNull(),
  provenance: text('provenance'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_queries_project').on(table.projectId),
  uniqueIndex('idx_queries_project_query').on(table.projectId, table.query),
])

/**
 * Operator-chosen topics that group a Simple project's tracked queries
 * (`query_topic_members` holds which query is in which). Manual only: nothing
 * assigns a topic automatically. `nameKey` is `normalizeIdentityText(name)`, so
 * names are unique per project without regard to case or spacing.
 */
export const queryTopics = sqliteTable('query_topics', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  nameKey: text('name_key').notNull(),
  description: text('description'),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_query_topics_project_name').on(table.projectId, table.nameKey),
  // Lets `query_topic_members` require that a member's topic is its own project's.
  uniqueIndex('idx_query_topics_project_id').on(table.projectId, table.id),
])

/**
 * Which topic each query belongs to: at most one per query. Keyed by
 * `normalizeQueryText(query)`, the identity `query_basket_versions` uses, not
 * by the query row, so a query removed and added again keeps its topic and no
 * topic write ever touches a `queries` row. Deleting a topic deletes its rows
 * here, which returns its queries to Unassigned; no answer is touched. The
 * composite key makes a member pointing at another project's topic impossible.
 */
export const queryTopicMembers = sqliteTable('query_topic_members', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  queryKey: text('query_key').notNull(),
  topicId: text('topic_id').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.queryKey] }),
  index('idx_query_topic_members_topic').on(table.topicId),
  foreignKey({
    name: 'query_topic_members_project_topic_fk',
    columns: [table.projectId, table.topicId],
    foreignColumns: [queryTopics.projectId, queryTopics.id],
  }).onDelete('cascade'),
])

// Every persisted name must carry evidence, including dates and counts used
// by empty scans. Decode valid siblings with their original fields intact.
// Name-only projections belong to identity matchers.
const autoAliasEvidence = customType<{ data: StoredCompetitorAutoAlias[]; driverData: string }>({
  dataType: () => 'text',
  toDriver: value => JSON.stringify(value),
  fromDriver(value) {
    const records = parseJsonColumn<unknown>(value, null)
    if (!Array.isArray(records)) return []
    return records.filter((entry: unknown): entry is StoredCompetitorAutoAlias => competitorAutoAliasSchema.safeParse(entry).success)
  },
})

export const competitors = sqliteTable('competitors', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  domain: text('domain').notNull(),
  provenance: text('provenance'),
  /**
   * Operator-curated names this competitor goes by in answer prose (a firm at
   * `spoketuneworks.example` written as "TuneSpoke"). Layered onto the
   * domain-derived label by every competitor mention matcher. Normalized by
   * `normalizeCompetitorAliases`; never auto-populated from the domain label.
   */
  aliases: text('aliases', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /**
   * Names detected automatically from the project's own stored answers, each
   * with its evidence (`CompetitorAutoAlias` in contracts). Matched exactly
   * like curated aliases; curated wins a conflict. Stored only by a pass that
   * applies (`api-routes/src/competitor-auto-aliases.ts`: the project's
   * `competitor_auto_aliases` mode is `apply`, or an explicit apply-now), and
   * pruned by the shared competitor writer and the block route.
   */
  autoAliases: autoAliasEvidence('auto_aliases').notNull().default([]),
  /**
   * Names the operator blocked from auto-detection, never auto-applied again
   * until unblocked. They outlive the row: removing the competitor keeps them
   * on `market_competitor_names` for its registrable domain, and a new row for
   * that domain starts with them.
   */
  blockedAliases: text('blocked_aliases', { mode: 'json' }).$type<string[]>().notNull().default([]),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_competitors_project').on(table.projectId),
  uniqueIndex('idx_competitors_project_domain').on(table.projectId, table.domain),
])

/**
 * Answer-derived names of a competitor an Advanced market pins without
 * tracking it project-wide (no `competitors` row), keyed by its registrable
 * domain. Published plan revisions are immutable, so the names live here and
 * every reader that scores a market answer against its live identity layers
 * them onto the pin (`readMarketCompetitorNames` in api-routes).
 *
 * A row also keeps the blocked names of a removed project competitor, with no
 * learned names when the domain had none (`keepBlockedAliasesOfRemovedCompetitors`
 * in `api-routes/src/competitor-writes.ts`), so re-adding the competitor or
 * promoting a market-only pin starts its `competitors` row with them, and the
 * block/unblock routes reach the domain by this row. A row with blocked names
 * and no learned names is not empty: never clean it up.
 *
 * Written by `api-routes/src/competitor-auto-aliases.ts` (learned names), the
 * block/unblock routes, and the shared competitor writer on a removal.
 */
export const marketCompetitorNames = sqliteTable('market_competitor_names', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  /** `normalizeCompetitorDomain` (registrable) form. */
  domain: text('domain').notNull(),
  /** Detected names with their evidence (`CompetitorAutoAlias` in contracts), as on `competitors.auto_aliases`. */
  autoAliases: autoAliasEvidence('auto_aliases').notNull().default([]),
  /** Names the operator blocked from auto-detection for this competitor. */
  blockedAliases: text('blocked_aliases', { mode: 'json' }).$type<string[]>().notNull().default([]),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_market_competitor_names_project_domain').on(table.projectId, table.domain),
])

// Canonical plan payloads are immutable revisions. The surrogate id gives
// active-plan and run-scope rows a real FK target; revision remains project-local.
export const measurementPlanVersions = sqliteTable('measurement_plan_versions', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  canonicalJson: text('canonical_json').notNull(),
  /** Document identity: sha256 over the whole stored document, revision included. */
  checksum: text('checksum').notNull(),
  /** Which decoder reads `canonical_json`. Every row written before v122 is v1. */
  schemaVersion: integer('schema_version').notNull().default(1),
  /**
   * The publish/review guard, and deliberately NOT `checksum`. It is taken over
   * the compiled document with storage ids, timestamps, revision and itself
   * excluded, so the same content at two revisions compares equal — which is
   * what makes a revert expressible at all. Null on every historic v1 row: it
   * was never computed for them, and backfilling one would claim a review that
   * never happened.
   */
  compiledChecksum: text('compiled_checksum'),
  /**
   * Continuity link written at publish time: the superseded active version this
   * revision is measurement-comparable with. Set ONLY when the publish changed
   * nothing about execution — the frozen execution nodes of both revisions are
   * canonically identical — so a run pinned to the linked version answered
   * exactly the questions this revision would ask. A label-only republish
   * therefore keeps serving the previous run instead of blanking the dashboard
   * until the next sweep. Null for the first revision, for every
   * execution-changing publish, and on every historic row.
   */
  comparableToVersionId: text('comparable_to_version_id'),
  publishedBy: text('published_by'),
  sourceDraftId: text('source_draft_id'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_measurement_plan_versions_project_revision').on(table.projectId, table.revision),
  uniqueIndex('idx_measurement_plan_versions_project_id').on(table.projectId, table.id),
  // The DDL orders `revision` DESC on both of these: every read of them wants
  // the newest revision first.
  index('idx_measurement_plan_versions_project_revision_desc').on(table.projectId, table.revision),
  index('idx_measurement_plan_versions_project_schema').on(table.projectId, table.schemaVersion, table.revision),
  // Lookup only, and non-unique on purpose: a unique index here would refuse to
  // publish content identical to an older revision, which is exactly a revert.
  index('idx_measurement_plan_versions_compiled_checksum').on(table.projectId, table.compiledChecksum),
])

/**
 * At most one server-side authoring draft per project. `etag_version` is a
 * monotonic counter rather than a content hash: the ETag must change after
 * every mutation and must not repeat when content returns to a value it already
 * had, which a hash cannot promise.
 */
export const measurementPlanDrafts = sqliteTable('measurement_plan_drafts', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().unique().references(() => projects.id, { onDelete: 'cascade' }),
  schemaVersion: integer('schema_version').notNull().default(2),
  /** Null when the draft was started from a planless project. */
  baseActiveVersionId: text('base_active_version_id'),
  baseActiveRevision: integer('base_active_revision'),
  /** Authoring intent only — never compiled nodes, usage edges or query snapshots. */
  authoringJson: text('authoring_json').notNull(),
  etagVersion: integer('etag_version').notNull().default(1),
  createdBy: text('created_by').notNull(),
  updatedBy: text('updated_by').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const measurementQuerySets = sqliteTable('measurement_query_sets', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_measurement_query_sets_project_name').on(table.projectId, table.name),
])

/**
 * Ordered references only. Deleting a set drops its rows here and no query:
 * the queries themselves outlive every set and every published snapshot.
 */
export const measurementQuerySetItems = sqliteTable('measurement_query_set_items', {
  id: text('id').primaryKey(),
  querySetId: text('query_set_id').notNull().references(() => measurementQuerySets.id, { onDelete: 'cascade' }),
  queryId: text('query_id').notNull().references(() => queries.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_measurement_query_set_items_set_query').on(table.querySetId, table.queryId),
  index('idx_measurement_query_set_items_order').on(table.querySetId, table.position),
  index('idx_measurement_query_set_items_query').on(table.queryId),
])

/** Authoring asset. Applying one expands concrete project queries; a published plan holds only snapshots. */
export const measurementQueryTemplates = sqliteTable('measurement_query_templates', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  pattern: text('pattern').notNull(),
  variables: text('variables_json', { mode: 'json' }).$type<string[]>().notNull().default([]),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_measurement_query_templates_project_name').on(table.projectId, table.name),
])

/**
 * The inputs a discovery rerun has to reproduce to be called deterministic.
 * Keyed by the checksum over them so an unchanged sitemap, rule and exclusion
 * set resolves to the row that already exists instead of proposing the same
 * Targets a second time.
 */
export const measurementDiscoveryConfigs = sqliteTable('measurement_discovery_configs', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sitemapUrl: text('sitemap_url').notNull(),
  rule: text('rule_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  exclusions: text('exclusions_json', { mode: 'json' }).$type<string[]>().notNull().default([]),
  inputChecksum: text('input_checksum').notNull(),
  /** Same bytes and same rule under a different compiler are a different result. */
  compilerVersion: text('compiler_version').notNull(),
  reviewedAt: text('reviewed_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_measurement_discovery_configs_input').on(table.projectId, table.inputChecksum),
  index('idx_measurement_discovery_configs_project').on(table.projectId),
])

/**
 * Idempotency receipts for mutating measurement actions. Nothing deletes a row
 * on the write path, so the expiry index is what the boot-time and periodic
 * sweep uses to keep the table from growing without bound.
 */
export const measurementOperationReceipts = sqliteTable('measurement_operation_receipts', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  operation: text('operation').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  /** Same key with different content is a conflict, not a replay. */
  requestChecksum: text('request_checksum').notNull(),
  responseJson: text('response_json').notNull(),
  statusCode: integer('status_code').notNull(),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.operation, table.idempotencyKey] }),
  index('idx_measurement_operation_receipts_expires').on(table.expiresAt),
])

// Stable identity only. Labels, memberships, aliases and route matchers remain
// in immutable plan versions so historical attribution cannot drift.
export const measurementSegments = sqliteTable('measurement_segments', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  stableKey: text('stable_key').notNull(),
  kind: text('kind').$type<'target' | 'group'>().notNull(),
  /** An explicitly retired identity can never be reassigned to a new segment. */
  retiredAt: text('retired_at'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_measurement_segments_project_key').on(table.projectId, table.stableKey),
  uniqueIndex('idx_measurement_segments_project_id').on(table.projectId, table.id),
])

// A project only gets this aggregate row once measurement planning is enabled.
// The composite FK prevents an active pointer from crossing project boundaries.
export const measurementPlans = sqliteTable('measurement_plans', {
  projectId: text('project_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  activeVersionId: text('active_version_id').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  foreignKey({
    name: 'measurement_plans_active_version_fk',
    columns: [table.projectId, table.activeVersionId],
    foreignColumns: [measurementPlanVersions.projectId, measurementPlanVersions.id],
  }).onDelete('restrict'),
])

type CitationOwnership = { domains: string[]; ownedUrlPrefixes: string[] }

// Drizzle passes SQL NULL through for planless runs. A damaged manifest must
// fail slot validation without aborting reads of other runs in the same batch.
const measurementManifest = customType<{ data: Record<string, unknown>; driverData: string }>({
  dataType: () => 'text',
  toDriver: value => JSON.stringify(value),
  fromDriver: value => asRecord(parseJsonColumn<unknown>(value, null)) ?? { unreadable: true },
})

export const runs = sqliteTable('runs', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull().default('answer-visibility'),
  status: text('status').notNull().default('queued'),
  trigger: text('trigger').notNull().default('manual'),
  location: text('location'),
  queries: text('queries', { mode: 'json' }).$type<string[]>(),
  sourceId: text('source_id'),
  startedAt: text('started_at'),
  finishedAt: text('finished_at'),
  error: text('error'),
  /**
   * Which version of the project's query set this run measured. Null on runs
   * that predate versioning; analytics treats null as "unversioned" rather than
   * guessing a revision.
  */
  queryBasketRevision: integer('query_basket_revision'),
  // A plan-aware answer-visibility run pins the immutable plan revision used
  // to materialize its execution graph. Planless runs keep both fields null.
  measurementPlanVersionId: text('measurement_plan_version_id'),
  measurementManifest: measurementManifest('measurement_manifest'),
  // Set only on a spot check: which groups/targets the operator named and the
  // targets they resolved to. Null means the run measured the whole plan, so
  // `IS NOT NULL` is the test for "this run measured a slice".
  measurementScope: text('measurement_scope', { mode: 'json' }).$type<{
    groups: string[]
    targets: string[]
    queries: string[]
    resolvedTargets: string[]
  }>(),
  /**
   * What this run measured WITH: the engines and the models they were pointed
   * at, plus a checksum over both. One plan revision measured under one
   * execution identity is a comparable series; a change of engine or model
   * starts a new series rather than being refused, and charts break at the
   * boundary the same way they break at a revision boundary.
   */
  measurementExecutionIdentity: text('measurement_execution_identity', { mode: 'json' }).$type<{
    schemaVersion: 1
    language?: string
    providers: string[]
    models: Record<string, string>
    checksum: string
  }>(),
  /**
   * The providers this run sends to a provider batch API, frozen at queue
   * time so a queued run never changes mode. Null when every provider runs
   * sync. Deliberately outside the execution identity: dispatch changes how
   * an answer was obtained, not what was asked.
   */
  providerDispatchModes: text('provider_dispatch_modes', { mode: 'json' }).$type<Record<string, 'batch'>>(),
  /** Citation rules captured at dispatch for resumed sweeps and batch results. */
  citationOwnership: text('citation_ownership', { mode: 'json' }).$type<CitationOwnership>(),
  /**
   * Errors of this run's SYNC providers while its finalization waits on a
   * provider batch. Persisted before the executor returns so a restart cannot
   * lose them; folded into `error` and cleared when the run finalizes.
   */
  pendingProviderErrors: text('pending_provider_errors', { mode: 'json' }).$type<Record<string, string>>(),
  /**
   * Providers this run does not call because each keeps failing on its
   * account, with the failure streak that decided it, frozen at queue time
   * (`providerAccountAdmission`). Null when it skips none.
   */
  skippedProviders: text('skipped_providers', { mode: 'json' }).$type<Record<string, ProviderAccountStreak>>(),
  /**
   * Each engine's failures so far, written by a running sweep as they happen
   * so a reader can see them before the run ends. Only meaningful while the
   * run is active: once it finishes, `error` carries the failures. Null when
   * no engine has failed.
   */
  providerFailures: text('provider_failures', { mode: 'json' }).$type<Record<string, RunProviderFailure>>(),
  /**
   * Answers an answer-visibility sweep set out to collect, written when it
   * starts from its actual work list: every query times every engine it calls,
   * or a published plan's slots for those engines. Null until then, on runs
   * from before it was recorded, and on other run kinds.
   */
  plannedAnswers: integer('planned_answers'),
  /**
   * What a sync run did and why it stopped (counts and stop reason), written
   * when the run finishes. Only syncs that report one set it (a Cloudflare
   * Queue traffic sync, a completed Search Console sync); null on every other
   * run.
   */
  syncSummary: text('sync_summary', { mode: 'json' }).$type<RunSyncSummary>(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_runs_project').on(table.projectId),
  // Enables child tables that carry project + run to enforce that the two IDs
  // belong together, rather than trusting a caller-provided project ID.
  uniqueIndex('idx_runs_project_id').on(table.projectId, table.id),
  index('idx_runs_status').on(table.status),
  index('idx_runs_source').on(table.sourceId),
  index('idx_runs_measurement_plan').on(table.projectId, table.measurementPlanVersionId, table.createdAt),
  // A project's newest runs of one kind: run admission reads ten of them on
  // every queue (`providerAccountRefusal`), as does the failure-streak count.
  index('idx_runs_project_kind_created').on(table.projectId, table.kind, table.createdAt),
  foreignKey({
    name: 'runs_measurement_plan_version_fk',
    columns: [table.projectId, table.measurementPlanVersionId],
    foreignColumns: [measurementPlanVersions.projectId, measurementPlanVersions.id],
  }),
])

/**
 * The frozen inputs of a simple, planless answer-visibility run. This is a
 * sidecar rather than a `runs` column so historic runs remain absent instead of
 * acquiring a definition they never actually executed. The composite FK makes
 * a copied run id from another project impossible, while a run deletion (and
 * therefore project deletion) removes its capture automatically.
 */
export const simpleMeasurementDefinitions = sqliteTable('simple_measurement_definitions', {
  runId: text('run_id').notNull().primaryKey(),
  projectId: text('project_id').notNull(),
  definition: text('definition', { mode: 'json' }).$type<SimpleMeasurementDefinition>().notNull(),
  checksum: text('checksum').notNull(),
  capturedAt: text('captured_at').notNull(),
}, (table) => [
  index('idx_simple_measurement_definitions_project').on(table.projectId),
  foreignKey({
    name: 'simple_measurement_definitions_project_run_fk',
    columns: [table.projectId, table.runId],
    foreignColumns: [runs.projectId, runs.id],
  }).onDelete('cascade'),
])

/**
 * Immutable snapshots of a project's query set, one row per distinct set.
 * Membership is stored as normalized query text so a query that is removed and
 * re-added rejoins its own history instead of looking new.
 */
export const queryBasketVersions = sqliteTable('query_basket_versions', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  revision: integer('revision').notNull(),
  membersJson: text('members_json').notNull(),
  checksum: text('checksum').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.revision] }),
  index('idx_query_basket_checksum').on(table.projectId, table.checksum),
])

export const querySnapshots = sqliteTable('query_snapshots', {
  id: text('id').primaryKey(),
  runId: text('run_id').notNull().references(() => runs.id, { onDelete: 'cascade' }),
  // `query_id` is nullable + `ON DELETE SET NULL` so historical snapshots
  // outlive their queries row. Pre-v58 this FK cascaded — deleting a tracked
  // query (PUT /queries replace, individual delete, `canonry apply` dropping
  // one) silently wiped the entire citation history for that query. With SET
  // NULL the snapshot survives; `queryText` keeps it self-describing when
  // the queries row is gone.
  queryId: text('query_id').references(() => queries.id, { onDelete: 'set null' }),
  queryText: text('query_text'),
  provider: text('provider').notNull().default('gemini'),
  model: text('model'),
  // The model string the PROVIDER reported serving, as distinct from `model`
  // (what we REQUESTED). They diverge routinely: a request for `gpt-5.4` is
  // served by the dated snapshot `gpt-5.4-2026-03-05`. Nullable — historical
  // rows and providers that disclose no model identity (CDP scrapes the web
  // UI) legitimately have none.
  servedModel: text('served_model'),
  // `cited`, `not-cited`, or `not-measured` (the engine returned no sources).
  // Rows written before `not-measured` existed hold `not-cited` for those
  // answers; read every row through `readCitationState` (contracts).
  citationState: text('citation_state').$type<import('@canonry/canonry-contracts').CitationState>().notNull(),
  /** Only a backfill changing the state overrides the run's original scoring rules. */
  rescoredOwnership: text('rescored_ownership', { mode: 'json' }).$type<CitationOwnership>(),
  answerMentioned: integer('answer_mentioned', { mode: 'boolean' }),
  // Sentiment's identity verdict on a Simple answer, kept by
  // `refreshSnapshotMentionIdentity` (api-routes) when a verdict is stored:
  // `wrong-subject` means the evaluator found the answer is about another
  // subject, so a name match is not a mention (`countsAsMention`). Null when
  // no completed verdict says so, which includes every answer never assessed.
  mentionIdentity: text('mention_identity').$type<import('@canonry/canonry-contracts').MentionIdentity>(),
  // The Advanced counterpart: stable keys of the Properties whose latest
  // sentiment verdict on this answer is `wrong-subject`. Null when none.
  wrongSubjectTargetKeys: text('wrong_subject_target_keys', { mode: 'json' }).$type<string[]>(),
  answerText: text('answer_text'),
  citedDomains: text('cited_domains', { mode: 'json' }).$type<string[]>().notNull().default([]),
  // Flat capture fields are deliberately nullable: historical rows are not
  // backfilled, so all-null means this observation predates URL capture.
  citedUrls: text('cited_urls', { mode: 'json' }).$type<string[]>(),
  captureStatus: text('capture_status').$type<import('@canonry/canonry-contracts').CitedUrlCaptureStatus>(),
  sourceCount: integer('source_count'),
  resolvedCount: integer('resolved_count'),
  captureVersion: integer('capture_version'),
  // Retrieval is recorded separately from citation capture above: an extraction
  // that completed having found zero sources says nothing about whether a search
  // ran. Nullable because historical rows are not backfilled, so null means the
  // observation predates the field, NOT that retrieval did not happen.
  retrievalStatus: text('retrieval_status').$type<import('@canonry/canonry-contracts').RetrievalStatus>(),
  retrievalContract: text('retrieval_contract').$type<import('@canonry/canonry-contracts').RetrievalContract>(),
  /**
   * LEGACY MIXED SIGNAL — never read this for a mention or a citation metric.
   *
   * The run writer unions three different things into it: cited domains,
   * grounding-source hosts, and answer-text brand matches. A count taken from it
   * is therefore neither the citation signal nor the mention signal, and naming
   * it either one reports a number for one signal under the other's name (see
   * AGENTS.md "Vocabulary"). It is also frozen at run time against the competitor
   * set and the alias threshold that existed then, so it drifts from any
   * read-time recomputation as soon as either changes.
   *
   * For citations read `citedDomains`. For mentions match the project/competitor
   * brand aliases against `answerText` with `packages/contracts/src/brand-matching.ts`.
   * The column is retained for the raw results export and historical inspection.
   */
  competitorOverlap: text('competitor_overlap', { mode: 'json' }).$type<string[]>().notNull().default([]),
  recommendedCompetitors: text('recommended_competitors', { mode: 'json' }).$type<string[]>().notNull().default([]),
  location: text('location'),
  measurementExecutionId: text('measurement_execution_id'),
  requestedContext: text('requested_context', { mode: 'json' }).$type<LocationContext>(),
  supportedContext: text('supported_context', { mode: 'json' }).$type<{
    status: 'applied' | 'ignored' | 'browser-implicit' | 'unknown'
    resolved?: LocationContext | null
  }>(),
  screenshotPath: text('screenshot_path'),
  rawResponse: text('raw_response'),
  // How this answer was obtained. Null on rows that predate batch dispatch,
  // which were all sync; never backfilled, so null reads as "not recorded".
  dispatchMode: text('dispatch_mode').$type<ProviderDispatchMode>(),
  // The `provider_batches` row that produced it (canonry's id, not the
  // provider's). Null for sync answers.
  providerBatchId: text('provider_batch_id').references(() => providerBatches.id, { onDelete: 'set null' }),
  // Why the provider stopped generating, verbatim (e.g. Claude `pause_turn`).
  // Stored on both paths so cut-short answers can be found; never used to drop one.
  stopReason: text('stop_reason'),
  // Billable usage and the price estimated when the answer was recorded.
  usage: text('usage', { mode: 'json' }).$type<SnapshotUsage>(),
  // Vendor-neutral answer evidence (source relationships, completion,
  // identity, usage and cost basis). Written by hosted answer services only;
  // null for every other engine and every row before migration 186.
  answerEvidence: text('answer_evidence', { mode: 'json' }).$type<import('@canonry/canonry-contracts').AnswerEvidence | null>(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_snapshots_run').on(table.runId),
  index('idx_snapshots_query').on(table.queryId),
  uniqueIndex('idx_snapshots_run_id').on(table.runId, table.id),
  index('idx_snapshots_citation_state').on(table.citationState),
  index('idx_snapshots_provider_model').on(table.provider, table.model),
  index('idx_snapshots_location').on(table.location),
  uniqueIndex('idx_snapshots_measurement_slot')
    .on(table.runId, table.measurementExecutionId, table.provider),
  index('idx_snapshots_created_at').on(table.createdAt),
  index('idx_snapshots_provider_batch').on(table.providerBatchId),
])

/**
 * One attempt to complete a partial plan run in place. The answers it records
 * land in `query_snapshots` under the parent run's id; this row only tracks the
 * attempt, so an in-flight fill can be found, polled and recovered.
 */
export const runFills = sqliteTable('run_fills', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  status: text('status').notNull().default('queued'),
  /** JSON string[] of the providers this fill was asked to complete. */
  providers: text('providers').notNull().default('[]'),
  expected: integer('expected').notNull().default(0),
  filled: integer('filled').notNull().default(0),
  error: text('error'),
  createdAt: text('created_at').notNull(),
  startedAt: text('started_at'),
  finishedAt: text('finished_at'),
}, (table) => [
  index('idx_run_fills_run').on(table.runId, table.createdAt),
  index('idx_run_fills_project_status').on(table.projectId, table.status),
  foreignKey({
    name: 'run_fills_project_run_fk',
    columns: [table.projectId, table.runId],
    foreignColumns: [runs.projectId, runs.id],
  }).onDelete('cascade'),
])

/**
 * One batch submitted to a provider's asynchronous batch API for a run (#1201).
 * Written as `submitting` BEFORE the submit call, so a crash between the two
 * leaves a row whose outcome is unknown rather than a batch nobody knows about;
 * such a row is never resubmitted. The quota reservation is stored here because
 * a batch can outlive the process that reserved it.
 */
export const providerBatches = sqliteTable('provider_batches', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  /** Reserved for a fill that dispatches through a batch; null for a sweep's own batches. */
  fillId: text('fill_id'),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  /** The provider's own batch id, once the submit call returned one. */
  providerBatchId: text('provider_batch_id'),
  status: text('status').$type<ProviderBatchStatus>().notNull(),
  requestCount: integer('request_count').notNull(),
  ingestedCount: integer('ingested_count').notNull().default(0),
  recordedCount: integer('recorded_count').notNull().default(0),
  error: text('error'),
  quotaScope: text('quota_scope').notNull(),
  quotaPeriod: text('quota_period').notNull(),
  quotaReserved: integer('quota_reserved').notNull(),
  /** Reservation already handed back, so a re-ingest never releases twice. */
  quotaReleased: integer('quota_released').notNull().default(0),
  deadlineAt: text('deadline_at').notNull(),
  cancelRequestedAt: text('cancel_requested_at'),
  submittedAt: text('submitted_at'),
  endedAt: text('ended_at'),
  ingestedAt: text('ingested_at'),
  resultsExpireAt: text('results_expire_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('idx_provider_batches_status').on(table.status),
  index('idx_provider_batches_run').on(table.runId),
  foreignKey({
    name: 'provider_batches_project_run_fk',
    columns: [table.projectId, table.runId],
    foreignColumns: [runs.projectId, runs.id],
  }).onDelete('cascade'),
  index('idx_provider_batches_project_run').on(table.projectId, table.runId),
])

/**
 * The slot behind each line of a provider batch. `id` is the `custom_id` sent
 * to the provider: a short generated id, because an execution id has no length
 * bound and providers cap `custom_id` (Anthropic: `^[a-zA-Z0-9_-]{1,64}$`).
 */
export const providerBatchRequests = sqliteTable('provider_batch_requests', {
  id: text('id').primaryKey(),
  batchId: text('batch_id').notNull().references(() => providerBatches.id, { onDelete: 'cascade' }),
  executionId: text('execution_id').notNull(),
  // SET NULL like `query_snapshots.query_id`: a query deleted while the batch
  // is outstanding must not leave ingest writing an id that no longer exists.
  queryId: text('query_id').references(() => queries.id, { onDelete: 'set null' }),
  queryText: text('query_text').notNull(),
  requestedModel: text('requested_model').notNull(),
  requestedContext: text('requested_context', { mode: 'json' }).$type<LocationContext>(),
  outcome: text('outcome').$type<ProviderBatchRequestOutcome>(),
  error: text('error'),
}, (table) => [
  uniqueIndex('idx_provider_batch_requests_slot').on(table.batchId, table.executionId),
  index('idx_provider_batch_requests_query').on(table.queryId),
])

export const auditLog = sqliteTable('audit_log', {
  id: text('id').primaryKey(),
  // SET NULL (not CASCADE) so deleting a project preserves its audit trail.
  // The DELETE /projects route writes a "project.deleted" row immediately
  // before the delete — a CASCADE here would wipe that record before any
  // reader could see it (the deletion would erase the only evidence it
  // happened). Detached rows surface in audit queries with project_id=NULL.
  projectId: text('project_id').references(() => projects.id, { onDelete: 'set null' }),
  // Authenticated user:<id> / api-key:<id> for HTTP callers; explicit business
  // actors (scheduler, system, etc.) remain unchanged. Client hints below
  // are untrusted correlation metadata, never authorization identities.
  actor: text('actor').notNull(),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id'),
  diff: text('diff'),
  // User-Agent header from the originating HTTP request, when available.
  // The narrowest reliable signal for "which client did this" — distinguishes
  // CLI (`canonry-cli/X.Y.Z`), dashboard (browser UA), MCP adapter, and
  // external scripts. NULL for non-HTTP writes (scheduler, run-coordinator,
  // direct CLI commands that bypass the API).
  userAgent: text('user_agent'),
  // Optional caller-supplied trace key for cross-request correlation —
  // a session ID, prompt ID, batch ID, etc. The Aero agent populates this
  // with its session id so post-mortems can group a related sequence of
  // mutations. NULL when the caller didn't provide one.
  actorSession: text('actor_session'),
  // Stable credential id, intentionally not an FK: audit evidence must remain
  // intelligible after a key is revoked or deleted.
  credentialId: text('credential_id'),
  // Server-issued request correlation id, separate from caller actorSession.
  requestId: text('request_id'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_audit_log_project').on(table.projectId),
  index('idx_audit_log_created').on(table.createdAt),
  index('idx_audit_log_credential_created').on(table.credentialId, table.createdAt),
  index('idx_audit_log_request_created').on(table.requestId, table.createdAt),
])

/**
 * Durable, bounded operational diagnostics. This is deliberately separate
 * from audit_log: it records process events, retains no credential material,
 * and is evicted by the OperationalLogStore retention policy.
 */
export const runtimeLogs = sqliteTable('runtime_logs', {
  sequence: integer('sequence').primaryKey(),
  ts: text('ts').notNull(),
  level: text('level').notNull(),
  module: text('module').notNull(),
  action: text('action').notNull(),
  msg: text('msg'),
  projectId: text('project_id'),
  runId: text('run_id'),
  actor: text('actor'),
  requestId: text('request_id'),
  context: text('context', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  entryBytes: integer('entry_bytes').notNull(),
}, (table) => [
  index('idx_runtime_logs_project_ts').on(table.projectId, table.ts, table.sequence),
  index('idx_runtime_logs_run_ts').on(table.runId, table.ts, table.sequence),
  index('idx_runtime_logs_actor_ts').on(table.actor, table.ts, table.sequence),
  index('idx_runtime_logs_request_ts').on(table.requestId, table.ts, table.sequence),
  index('idx_runtime_logs_module_level_ts').on(table.module, table.level, table.ts, table.sequence),
  index('idx_runtime_logs_ts').on(table.ts, table.sequence),
])

/** One row per SQLite database; keeps cursors and loss accounting restart-safe. */
export const runtimeLogMetadata = sqliteTable('runtime_log_metadata', {
  id: text('id').primaryKey(),
  cursorNamespace: text('cursor_namespace').notNull(),
  nextSequence: integer('next_sequence').notNull(),
  dropped: integer('dropped').notNull().default(0),
  captureErrors: integer('capture_errors').notNull().default(0),
})

/** Highest fully completed version of each install-wide data repair. */
export const dataRepairCompletions = sqliteTable('data_repair_completions', {
  name: text('name').primaryKey().notNull(),
  version: integer('version').notNull(),
  completedAt: text('completed_at').notNull(),
})

/**
 * The latest test of each provider connection (migration 215), as the test
 * returned it. `fingerprint` is a keyed hash of the registration the test
 * checked, never a credential; a changed key, endpoint, model or Vertex
 * setting no longer matches it, so the row stops describing the connection.
 */
export const providerConnectionTests = sqliteTable('provider_connection_tests', {
  provider: text('provider').primaryKey().notNull(),
  fingerprint: text('fingerprint').notNull(),
  status: text('status').notNull(),
  message: text('message').notNull(),
  model: text('model'),
  checkedAt: text('checked_at').notNull(),
  durationMs: integer('duration_ms').notNull(),
})

export const apiKeys = sqliteTable('api_keys', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  keyHash: text('key_hash').notNull().unique(),
  keyPrefix: text('key_prefix').notNull(),
  scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull().default(['*']),
  /**
   * When set, the key is scoped to a SINGLE project: every project-scoped read
   * or write is gated to this project id (enforced centrally in `auth.ts`).
   * NULL keeps full-instance access — the historical default for every key
   * `canonry init` / `canonry key create` writes. Cascade-deletes with the
   * project so a stale scoped key never outlives its project.
   */
  projectId: text('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  /** Internal delegated session identity, never accepted by the key-create API. */
  delegatedUserId: text('delegated_user_id').references(() => users.id, { onDelete: 'cascade' }),
  /** Authorization that minted this internal MCP credential. */
  delegatedOAuthGrantId: text('delegated_oauth_grant_id').references(() => oauthGrants.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
  lastUsedAt: text('last_used_at'),
  revokedAt: text('revoked_at'),
}, (table) => [
  index('idx_api_keys_prefix').on(table.keyPrefix),
  index('idx_api_keys_project').on(table.projectId),
  index('idx_api_keys_oauth_grant').on(table.delegatedOAuthGrantId),
])

/**
 * Named sign-in accounts.
 *
 * An install with no rows here is an install that never asks anyone to sign in
 * — that is the historical behavior and it is preserved exactly. The first row
 * inserted turns sign-in on for the whole install.
 *
 * `password_hash` holds a salted scrypt digest in a self-describing format (see
 * `hashUserPassword`). The plaintext is never stored, never logged, and never
 * leaves the request that carried it.
 */
export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  /** Display form, as typed at creation. */
  name: text('name').notNull(),
  /** Lower-cased `name`. Unique, so "Sam" and "sam" cannot both exist. */
  nameKey: text('name_key').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').$type<'admin' | 'viewer'>().notNull(),
  createdAt: text('created_at').notNull(),
  lastLoginAt: text('last_login_at'),
})

/**
 * Live sign-in sessions. One row per browser that signed in, so signing out (or
 * deleting the account) ends the session server-side rather than merely asking
 * the browser to forget it.
 *
 * The key is the SHA-256 of the cookie's token, never the token. A session
 * cookie is a bearer credential: stored verbatim, anyone who reads this table —
 * a copied database file, a stray backup, a support export — is holding a live
 * sign-in for as long as it has left. Storing the digest makes the table a
 * record that a session exists rather than a way to become that session. Plain
 * SHA-256 is right here (unlike a password) because the token is 256 bits of
 * randomness, so there is nothing to guess.
 */
export const userSessions = sqliteTable('user_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
}, (table) => [
  index('idx_user_sessions_user').on(table.userId),
  index('idx_user_sessions_expires').on(table.expiresAt),
])

/**
 * External identities (Sign in with ChatGPT) linked to named accounts.
 *
 * The identity key is issuer + registered client + subject: OpenAI's `sub` is
 * not promised to be stable across client registrations, so a new client ID
 * starts new links rather than silently matching old ones. Email is kept for
 * display only; it never decides which account an identity signs in to after
 * the invitation that created the link.
 */
export const userExternalIdentities = sqliteTable('user_external_identities', {
  id: text('id').primaryKey(),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  provider: text('provider').$type<'chatgpt'>().notNull(),
  issuer: text('issuer').notNull(),
  clientId: text('client_id').notNull(),
  subject: text('subject').notNull(),
  email: text('email'),
  createdAt: text('created_at').notNull(),
  lastLoginAt: text('last_login_at'),
}, (table) => [
  uniqueIndex('idx_user_external_identities_subject').on(table.issuer, table.clientId, table.subject),
  uniqueIndex('idx_user_external_identities_user_provider').on(table.userId, table.provider),
])

/**
 * Invitations to sign in with an external identity. The first sign-in whose
 * VERIFIED email matches a pending invitation creates the account with the
 * invited role. Never attaches to an existing account.
 */
export const userInvitations = sqliteTable('user_invitations', {
  id: text('id').primaryKey(),
  /** As the administrator typed it, for display. */
  email: text('email').notNull(),
  /** Lower-cased, trimmed email: what a sign-in is matched against. */
  emailKey: text('email_key').notNull(),
  role: text('role').$type<'admin' | 'viewer'>().notNull(),
  createdById: text('created_by_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
  acceptedAt: text('accepted_at'),
  acceptedUserId: text('accepted_user_id').references(() => users.id, { onDelete: 'set null' }),
  revokedAt: text('revoked_at'),
}, (table) => [
  index('idx_user_invitations_email').on(table.emailKey),
])

/**
 * A person's ChatGPT plan grant, used for their own Aero turns only.
 *
 * One per account. `tokens` is AES-256-GCM ciphertext under the install's
 * `chatgpt.tokenKey`, bound to this row's connection id and account, so a
 * database copy without the key holds nothing usable. `revision` makes a
 * refresh a compare-and-swap: OpenAI rotates refresh tokens, and a refresh
 * written over a newer one would strand the account.
 */
export const chatgptPlanConnections = sqliteTable('chatgpt_plan_connections', {
  userId: text('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  /** New on every connect, so a reconnect is a fresh grant, never a resumed one. */
  id: text('id').notNull().unique(),
  identityId: text('identity_id').notNull().references(() => userExternalIdentities.id, { onDelete: 'cascade' }),
  status: text('status').$type<'connected' | 'reconnect-required'>().notNull(),
  /** Space-separated scopes OpenAI actually granted. */
  scopes: text('scopes').notNull(),
  tokens: text('tokens').notNull(),
  accessExpiresAt: text('access_expires_at').notNull(),
  modelId: text('model_id'),
  revision: integer('revision').notNull().default(0),
  connectedAt: text('connected_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

/**
 * In-flight ChatGPT sign-ins, single use and short lived. Only digests of the
 * `state` and of the browser-binding secret are stored: the PKCE verifier and
 * the binding secret live in an HttpOnly cookie on the browser that started
 * the sign-in, so a callback opened in any other browser fails.
 */
export const chatgptLoginTransactions = sqliteTable('chatgpt_login_transactions', {
  stateHash: text('state_hash').primaryKey(),
  browserHash: text('browser_hash').notNull(),
  intent: text('intent').$type<'login' | 'connect'>().notNull(),
  /** The signed-in account a `connect` belongs to. Null for `login`. */
  userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
  nonce: text('nonce').notNull(),
  /** Space-separated scopes requested, to compare with what was granted. */
  scopes: text('scopes').notNull(),
  returnTo: text('return_to'),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
}, (table) => [
  index('idx_chatgpt_login_transactions_expires').on(table.expiresAt),
])

/** Shared-password/API-key dashboard sessions survive restarts; only token digests are stored. */
export const dashboardSessions = sqliteTable('dashboard_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  apiKeyId: text('api_key_id').notNull().references(() => apiKeys.id, { onDelete: 'cascade' }),
  apiKeyHash: text('api_key_hash').notNull().default(''),
  /** Null for API-key sign-ins; password sign-ins bind the configured password hash's digest. */
  passwordFingerprint: text('password_fingerprint'),
  createdAt: text('created_at').notNull(),
  expiresAt: text('expires_at').notNull(),
}, (table) => [
  index('idx_dashboard_sessions_key').on(table.apiKeyId),
  index('idx_dashboard_sessions_expires').on(table.expiresAt),
])

/**
 * OAuth 2.1 clients registered against this instance.
 *
 * Operator registrations and public Dynamic Client Registration both require
 * explicit user consent and S256 PKCE before they can receive tokens.
 */
export const oauthClients = sqliteTable('oauth_clients', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /**
   * SHA-256 digest, or NULL for a public client that authenticates by PKCE
   * alone. Never the secret: a client secret is a bearer credential, and a
   * copied database file must not be a working client.
   */
  secretHash: text('secret_hash'),
  /** Exact-match allowlist. A redirect_uri not in here is refused. */
  redirectUris: text('redirect_uris', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /**
   * How this client came to exist.
   *
   * `dynamic` means it registered ITSELF over the open RFC 7591 endpoint and
   * chose its own display name — so that name is a claim, not a fact, and the
   * consent page must say so. A client calling itself "Canonry Dashboard"
   * otherwise reads as first-party on the one screen where trust is decided.
   * The one exception is the shared MCP gateway's client once the operator
   * names it in config (`mcpGateway.clientId`); its row stays `dynamic`.
   */
  registration: text('registration').$type<'operator' | 'dynamic'>().notNull().default('operator'),
  createdAt: text('created_at').notNull(),
  revokedAt: text('revoked_at'),
})

/** One authorization and every token rotation descended from it. */
export const oauthGrants = sqliteTable('oauth_grants', {
  id: text('id').primaryKey(),
  clientId: text('client_id').notNull().references(() => oauthClients.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  resource: text('resource'),
  scope: text('scope'),
  createdAt: text('created_at').notNull(),
  revokedAt: text('revoked_at'),
}, (table) => [
  index('idx_oauth_grants_client').on(table.clientId),
  index('idx_oauth_grants_user').on(table.userId),
])

/**
 * In-flight authorization codes. Single use, short lived, and bound to the
 * PKCE challenge plus the resource the client asked for.
 */
export const oauthAuthorizationCodes = sqliteTable('oauth_authorization_codes', {
  /** SHA-256 of the code. The code itself is 256 bits of randomness. */
  codeHash: text('code_hash').primaryKey(),
  clientId: text('client_id').notNull().references(() => oauthClients.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  redirectUri: text('redirect_uri').notNull(),
  /** S256 only. `plain` is refused at the authorize endpoint, not stored. */
  codeChallenge: text('code_challenge').notNull(),
  /**
   * RFC 8707 resource indicator. Carried from authorize to token and stamped
   * into the token's audience, so a token minted for one MCP endpoint cannot
   * be replayed against another.
   */
  resource: text('resource'),
  scope: text('scope'),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_oauth_codes_expires').on(table.expiresAt),
])

/**
 * Issued access and refresh tokens, stored as digests for the same reason
 * `user_sessions` stores a digest: the row records that a token exists, it is
 * not a way to become that token.
 */
export const oauthTokens = sqliteTable('oauth_tokens', {
  tokenHash: text('token_hash').primaryKey(),
  kind: text('kind').$type<'access' | 'refresh'>().notNull(),
  /** Nullable only for an older binary writing after this migration. */
  grantId: text('grant_id').references(() => oauthGrants.id, { onDelete: 'cascade' }),
  clientId: text('client_id').notNull().references(() => oauthClients.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** Audience. Enforced on every resource request. */
  resource: text('resource'),
  scope: text('scope'),
  expiresAt: text('expires_at').notNull(),
  revokedAt: text('revoked_at'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_oauth_tokens_grant').on(table.grantId),
  index('idx_oauth_tokens_user').on(table.userId),
  index('idx_oauth_tokens_expires').on(table.expiresAt),
])

const scheduleColumns = () => ({
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  // Default for callers predating migration 53.
  kind: text('kind').notNull().default('answer-visibility'),
  cronExpr: text('cron_expr').notNull(),
  recurrence: text('recurrence', { mode: 'json' }).$type<CalendarRecurrence>(),
  preset: text('preset'),
  timezone: text('timezone').notNull().default('UTC'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  providers: text('providers', { mode: 'json' }).$type<ProviderName[]>().notNull().default([]),
  /** Optional traffic-source UUID for traffic-sync schedules. Null for other kinds. */
  sourceId: text('source_id'),
  /**
   * Scan checks for site-audit schedules (dead links, location, agent checks).
   * Null means the defaults, and is always null for other kinds.
   */
  siteAuditChecks: text('site_audit_checks', { mode: 'json' }).$type<SiteAuditScheduleChecks>(),
  lastRunAt: text('last_run_at'),
  nextRunAt: text('next_run_at'),
  // A calendar GBP admission stores its recovery digest. Cron stores the
  // firing timestamp to distinguish older writers and never grants recovery.
  calendarDispatch: text('calendar_dispatch'),
  // Legacy schedulers update lastRunAt without reserving integration work.
  lastRefreshReservedAt: text('last_refresh_reserved_at'),
  // Independent timers use this flag. A null marker on a legacy timer preserves additive scheduling.
  integrationEnabled: integer('integration_enabled', { mode: 'boolean' }),
  /**
   * When the schedule last turned on (created enabled, or changed from disabled to enabled);
   * null while it is disabled. Rows written before migration 196 hold null while enabled:
   * read those as enabled since `createdAt`.
   */
  enabledAt: text('enabled_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const schedules = sqliteTable('schedules', scheduleColumns(), (table) => [
  uniqueIndex('idx_schedules_project_kind').on(table.projectId, table.kind),
])

// Older servers list every schedules row, including disabled ones, for strict MCP clients.
export const integrationSchedules = sqliteTable('integration_schedules', scheduleColumns(), (table) => [
  uniqueIndex('idx_integration_schedules_project_kind').on(table.projectId, table.kind),
])

export const allSchedules = sqliteView('all_schedules', scheduleColumns()).existing()

/** Write to the physical table so SQLite reports the number of rows a version check matched. */
export function scheduleTableForKind(kind: SchedulableRunKind) {
  return isIndependentRefreshKind(kind) ? integrationSchedules : schedules
}

/** The physical table of a stored row. Only the seven independent refresh kinds
 * live in integration_schedules, so a kind this build does not know is a legacy row. */
export function scheduleTableForRow(row: { kind: string }) {
  return isIndependentRefreshKind(row.kind) ? integrationSchedules : schedules
}

// Keep the last slot even across schedule deletion/recreation or a change of owner.
export const scheduledRefreshes = sqliteTable('scheduled_refreshes', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<RefreshKind>().notNull(),
  dueAt: text('due_at').notNull(),
  scheduleId: text('schedule_id').notNull(),
  scheduleVersion: text('schedule_version').notNull(),
  revision: text('revision').notNull(),
  startedAt: text('started_at'),
  finishedAt: text('finished_at'),
}, (table) => [
  uniqueIndex('idx_scheduled_refresh_owner').on(table.projectId, table.kind),
  index('idx_scheduled_refresh_pending').on(table.dueAt).where(sql`${table.startedAt} IS NULL AND ${table.finishedAt} IS NULL`),
])

/**
 * Last observed doctor outcome per project, so health alerting is
 * edge-triggered. Without this the scheduled pass would re-notify every day a
 * warning persists, and an operator who learns to ignore the channel is worse
 * than no channel at all.
 */
/**
 * WHAT AN INSIGHT WEBHOOK HAS ALREADY SAID, so it stops saying it.
 *
 * Health is edge-triggered and citations are transition-based, but insight
 * dispatch had no memory: every run recomputed its findings and sent whatever
 * was high or critical. A finding that persists therefore alerted on every run,
 * forever.
 *
 * MEASURED on a hotel project: a GBP keyword drop notified daily at 08:30 for over
 * a month with byte-identical text, because Google publishes GBP keyword data
 * about a month behind, so the comparison window sat at 2026-06 -> 2026-07 while
 * the calendar moved on. The insights table held ONE row for it: the finding was
 * recomputed and re-sent, never re-stored, so nothing in the data showed the
 * repetition.
 *
 * Keyed on the identity of the FINDING, not on the run: same project, type,
 * subject and window is the same news. A changed window, a changed severity or a
 * materially changed magnitude is new news and notifies again.
 */
export const insightNotifyState = sqliteTable('insight_notify_state', {
  /** `${projectId}:${type}:${subject}:${window}` - stable across runs. */
  key: text('key').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  /** Insight type, e.g. `gbp-keyword-drop`. */
  type: text('type').notNull(),
  /** What the finding is about: the keyword, query, or url. */
  subject: text('subject').notNull(),
  /**
   * The finding's identity as text: its title with the magnitude number
   * neutralised, so 79% and 80% of the same drop over the same window are one
   * piece of news, while a window that advances is a different one.
   */
  fingerprint: text('fingerprint').notNull(),
  severity: text('severity').notNull(),
  /** Rounded magnitude, so a drift from 79% to 80% is not treated as new news. */
  magnitude: integer('magnitude'),
  notifiedAt: text('notified_at').notNull(),
})

export const doctorHealthState = sqliteTable('doctor_health_state', {
  projectId: text('project_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  /** Worst check status observed on the last pass: ok | warn | fail. */
  status: text('status').notNull(),
  /** Stable code of the worst check, so a changed cause re-notifies. */
  code: text('code').notNull(),
  summary: text('summary').notNull(),
  checkedAt: text('checked_at').notNull(),
  /** When we last emitted for this (status, code). Null until first emit. */
  notifiedAt: text('notified_at'),
  /**
   * Every failing check from the last pass as sorted `status:code` pairs. The
   * headline code alone cannot see a second breach arriving UNDER an existing
   * one: a GBP outage opening beneath a standing GA warning left the worst code
   * unchanged, so it was graded, listed in the payload, and then never sent.
   * NULL on rows written before this column existed — unknown is not the same
   * as changed, so the trigger falls back to the code rule for one pass rather
   * than paging every already-degraded project the moment this ships.
   */
  failingSignature: text('failing_signature'),
  /**
   * The same set with each entry's check id: `status:code:id`, worst first,
   * with `warn:health.no-signal:health.no-signal` standing in for a pass where
   * no check could be graded. A check changes its code when its severity
   * changes, so only the id can tell a check that eased (fail to warn) from
   * one that cleared while another started. Kept beside `failingSignature`
   * rather than in it: a rolled-back release compares that column as a string
   * and would page every degraded project if its format changed. That release
   * leaves this column behind, so the notifier trusts it only while its
   * entries still spell `failingSignature`, and otherwise compares by code for
   * one pass. NULL on rows written before this column existed.
   */
  failingChecks: text('failing_checks'),
  /**
   * What the operator has been told is failing, in the `failingChecks` form:
   * the set reported by the last health alert a webhook accepted. A pass that
   * only clears checks sends nothing and still advances `failingChecks`, so
   * the next alert compares against this to list what cleared since the alert
   * the operator last saw. Delivery retry state lives in `pendingSignature`:
   * an earlier delivered set cannot acknowledge a later recurrence. NULL
   * while no alert has been delivered since this column exists, and reset to
   * NULL when an older release has written the row since; the notifier then
   * compares against the previous pass alone.
   */
  notifiedSignature: text('notified_signature'),
  /** Triggering breaches owed by an unaccepted degraded alert, as `status:code:id`. */
  pendingSignature: text('pending_signature'),
  /**
   * The urgent problems a `health.urgent` subscriber has been told about and
   * that have not cleared since, as `status:code:id`. A problem in this set is
   * not news again; when the set empties, `health.urgent-resolved` is sent.
   * Kept apart from `notifiedSignature` because the two alerts go to different
   * webhooks and are accepted independently. NULL while nothing is outstanding.
   */
  urgentNotified: text('urgent_notified'),
  /** Urgent delivery histories by notification id and destination, never inherited by replacements. */
  urgentReceipts: text('urgent_receipts', { mode: 'json' }).$type<Record<string, { url: string; notified: string | null }>>(),
})

/**
 * What the `site-health.issue.new` webhook already reported, one row per project
 * (migration 214). `reportedKeys` is the sorted set of `code|page` keys, the page
 * as the first 16 hex characters of the SHA-256 of its URL. Written only by
 * `Notifier.onSiteAuditCompleted`: after a subscriber accepts an alert, and after a
 * complete scan clears problems it no longer finds.
 */
export const siteHealthNotifyState = sqliteTable('site_health_notify_state', {
  projectId: text('project_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  reportedKeys: text('reported_keys', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /** The audit run last applied. */
  runId: text('run_id').notNull(),
  updatedAt: text('updated_at').notNull(),
  /** When a subscriber last accepted an alert. Null until then. */
  notifiedAt: text('notified_at'),
})

/**
 * Website liveness, kept apart from doctor_health_state on purpose. The liveness
 * schedule checks one thing every few minutes; the doctor pass grades everything
 * every 6h. Sharing one row would let a quick "site is up" pass overwrite a GA
 * outage the slow pass recorded, and send a false health.recovered.
 */
export const siteLivenessState = sqliteTable('site_liveness_state', {
  projectId: text('project_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  /** Last graded probe: ok | fail. Skipped probes are not recorded. */
  status: text('status').notNull(),
  code: text('code').notNull(),
  summary: text('summary').notNull(),
  /** Failed passes in a row. Paging waits for two so one blip never alerts. */
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  checkedAt: text('checked_at').notNull(),
  /** Set when an outage was actually paged; cleared on recovery. */
  notifiedAt: text('notified_at'),
  /**
   * Set when a webhook scoped to urgent events accepted the outage, cleared
   * when one accepts the recovery or none is left to tell. Kept apart from
   * `notifiedAt` because those webhooks accept or refuse independently of the
   * others, and unlike it this survives the ok pass, so a refused "back up" is
   * still owed.
   */
  urgentNotifiedAt: text('urgent_notified_at'),
  /** Per-recipient outage receipts; the timestamp above summarizes outstanding receipts. */
  urgentReceipts: text('urgent_receipts', { mode: 'json' }).$type<Record<string, { url: string; notified: string | null }>>(),
})

export const notifications = sqliteTable('notifications', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  channel: text('channel').notNull(),
  config: text('config', { mode: 'json' }).$type<{ url: string; events: string[]; source?: string }>().notNull(),
  webhookSecret: text('webhook_secret'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('idx_notifications_project').on(table.projectId),
])

/**
 * One durable delivery per review event and configured destination (migration
 * 189), empty on upgrade. `state` follows `ReviewDeliveryStates`; `retry_at` is
 * when a pending delivery is next due.
 */
export const reviewWebhookDeliveries = sqliteTable('review_webhook_deliveries', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  notificationId: text('notification_id').notNull().references(() => notifications.id, { onDelete: 'cascade' }),
  eventId: text('event_id').notNull(),
  targetDigest: text('target_digest').notNull(),
  payload: text('payload', { mode: 'json' }).$type<import('@canonry/canonry-contracts').ReviewWebhookPayload>().notNull(),
  state: text('state').$type<import('@canonry/canonry-contracts').ReviewDeliveryState>().notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  attemptedAt: text('attempted_at'),
  retryAt: text('retry_at'),
  deliveredAt: text('delivered_at'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('uniq_review_webhook_delivery').on(table.projectId, table.notificationId, table.eventId),
  index('idx_review_webhook_deliveries_due').on(table.state, table.retryAt),
  index('idx_review_webhook_deliveries_notification').on(table.notificationId),
])

export const googleConnections = sqliteTable('google_connections', {
  id: text('id').primaryKey(),
  domain: text('domain').notNull(),
  connectionType: text('connection_type').notNull(),
  propertyId: text('property_id'),
  sitemapUrl: text('sitemap_url'),
  scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull().default([]),
  // The project that established this connection. Used by the OAuth callback
  // and the DELETE route to refuse cross-project takeover (a malicious caller
  // who points another project at the same `canonicalDomain` cannot overwrite
  // or remove an existing connection owned by the original project). Nullable
  // for legacy rows written before the column existed — those are treated as
  // unowned and the first connect call to claim them succeeds. See root
  // AGENTS.md "Deployment Posture" for the broader multi-tenancy posture.
  createdByProjectId: text('created_by_project_id').references(() => projects.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_google_conn_domain_type').on(table.domain, table.connectionType),
  index('idx_google_conn_project').on(table.createdByProjectId),
])

export const gscSearchData = sqliteTable('gsc_search_data', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  syncRunId: text('sync_run_id').notNull().references(() => runs.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  query: text('query').notNull(),
  page: text('page').notNull(),
  country: text('country'),
  device: text('device'),
  clicks: integer('clicks').notNull().default(0),
  impressions: integer('impressions').notNull().default(0),
  ctr: text('ctr').notNull().default('0'),
  position: text('position').notNull().default('0'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_gsc_search_project_date').on(table.projectId, table.date),
  index('idx_gsc_search_query').on(table.query),
  index('idx_gsc_search_run').on(table.syncRunId),
])

// Property-level daily totals (no query/page/country/device dimensions). The
// dimensioned `gsc_search_data` rows above OVER-count impressions (the `page`
// dimension fans one SERP into N rows) and UNDER-count clicks (the `query`
// dimension drops Google's anonymized rare queries), so summing them does not
// equal Google's property total. This table stores the un-dimensioned daily
// figure (`dimensions: ['date']`) so the headline totals + daily trend match
// the GSC UI. Per-query / per-page breakdowns still read `gsc_search_data`.
/**
 * The furthest GSC reporting date a project has EVER observed, plus how far the
 * last sync asked.
 *
 * `MAX(date)` over the stored rows is NOT a frontier. Search Analytics omits
 * days with no data, so on a quiet property the observed max walks backward and
 * drags every anchored window back with it — a 30-day window silently slides
 * into the previous month and its totals move. `dataThroughDate` is monotonic
 * (a sync may only advance it), which is what makes it usable as an anchor.
 *
 * `syncedThroughDate` records the ceiling the last sync actually requested, so
 * the gap between the two is attributable: days in
 * `(dataThroughDate, syncedThroughDate]` were asked for and came back empty.
 */
export const gscDataWatermarks = sqliteTable('gsc_data_watermarks', {
  projectId: text('project_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  dataThroughDate: text('data_through_date').notNull(),
  syncedThroughDate: text('synced_through_date'),
  updatedAt: text('updated_at').notNull(),
})

export const gscDailyTotals = sqliteTable('gsc_daily_totals', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  clicks: integer('clicks').notNull(),
  impressions: integer('impressions').notNull(),
  // Stored as a string like `gscSearchData.position` (parsed to a number on
  // read). CTR is derived (clicks / impressions) and intentionally not stored.
  position: text('position').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_gsc_daily_totals_project_date').on(table.projectId, table.date),
  index('idx_gsc_daily_totals_project').on(table.projectId),
])

/**
 * Daily clicks and impressions of the selected site on the Search Console reports
 * that `gsc_daily_totals` (web results) does not hold: Google AI (`generative_ai`
 * scope) and Discover, News, images and video (`overall`). Google leaves out days
 * without impressions: `gsc_surface_coverage` says whether an absent day was read.
 * Never pruned, so it outlives the 16 months Google keeps.
 */
export const gscSurfaceDailyTotals = sqliteTable('gsc_surface_daily_totals', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  scope: text('scope').$type<GscReportScope>().notNull(),
  type: text('type').$type<GscReportType>().notNull(),
  date: text('date').notNull(),
  clicks: integer('clicks').notNull(),
  impressions: integer('impressions').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.scope, table.type, table.date] }),
])

/** The unbroken range of days read from Google into `gsc_surface_daily_totals`, one row per report. */
export const gscSurfaceCoverage = sqliteTable('gsc_surface_coverage', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  scope: text('scope').$type<GscReportScope>().notNull(),
  type: text('type').$type<GscReportType>().notNull(),
  coveredFrom: text('covered_from').notNull(),
  coveredThrough: text('covered_through').notNull(),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.scope, table.type] }),
])

/** Google AI clicks and impressions of each page per calendar month. A page without a row had none on the days `gsc_ai_page_reads` covers. */
export const gscAiPageMonths = sqliteTable('gsc_ai_page_months', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  type: text('type').$type<GscAiReportType>().notNull(),
  month: text('month').notNull(),
  page: text('page').notNull(),
  clicks: integer('clicks').notNull(),
  impressions: integer('impressions').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.type, table.month, table.page] }),
])

/** Which days of a month `gsc_ai_page_months` adds up. A month is read again until its last day is published. */
export const gscAiPageReads = sqliteTable('gsc_ai_page_reads', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  type: text('type').$type<GscAiReportType>().notNull(),
  month: text('month').notNull(),
  coveredFrom: text('covered_from').notNull(),
  coveredThrough: text('covered_through').notNull(),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.type, table.month] }),
])

/**
 * Google's Search performance day by day, for the search types with figures from its generative AI
 * features: web (AI Overviews and AI Mode), multimodal search and Discover. Saved from 2026-05-18,
 * when Google's AI figures start.
 *
 * `scope` is `generativeAi`, or `overall` for all traffic of the same type. Overall already includes
 * the AI figures, so the two are never added.
 *
 * Google leaves out a day without an impression. Here it is a row with zeros, so a missing row means
 * that no sync read the day. Google gives no position for AI features and Discover. Shares compare
 * only figures that Google counted the same way (`aggregation`).
 */
export const gscReportDays = sqliteTable('gsc_report_days', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  scope: text('scope').$type<GscReportScope>().notNull(),
  searchType: text('search_type').$type<GscAiReportType>().notNull(),
  date: text('date').notNull(),
  clicks: integer('clicks').notNull(),
  impressions: integer('impressions').notNull(),
  position: real('position'),
  aggregation: text('aggregation'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.scope, table.searchType, table.date] }),
])

/**
 * The pages, countries and devices behind each `gsc_report_days` row, written with it. `value` is
 * Google's own: an address, a three-letter country code or a device. Pages can add up to more than
 * the day: when Google shows two of a site's pages at once, each counts, and the site counts once.
 *
 * Both tables are WITHOUT ROWID: the key is most of the row, and an index would store it twice.
 */
export const gscReportBreakdowns = sqliteTable('gsc_report_breakdowns', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  scope: text('scope').$type<GscReportScope>().notNull(),
  searchType: text('search_type').$type<GscAiReportType>().notNull(),
  dimension: text('dimension').$type<GscReportBreakdown>().notNull(),
  date: text('date').notNull(),
  value: text('value').notNull(),
  clicks: integer('clicks').notNull(),
  impressions: integer('impressions').notNull(),
  position: real('position'),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.scope, table.searchType, table.dimension, table.date, table.value] }),
])

/**
 * Per-QUERY daily totals, fetched with `dimensions: ['date', 'query']` — the
 * per-query counterpart to `gsc_daily_totals`.
 *
 * `gsc_search_data` carries the `page` dimension, and one SERP that shows
 * several of the site's URLs becomes several rows there. Summing it by query
 * therefore multiplies impressions by how many of your pages ranked together.
 * Measured on a live property: 80,949 summed vs 48,156 true, +68% overall —
 * but the error is NOT uniform. It is ~0% for single-page queries and ~500%
 * for the brand+category terms where several pages rank on one SERP, which
 * REORDERS a top-queries table rather than merely inflating it.
 *
 * Dropping the `page` dimension makes Google do the dedup, so these rows match
 * the GSC UI's per-query figures, including `position` (Google's own per-query
 * average, which beats any weighting computed here).
 *
 * NOTE ON COMPLETENESS: this is the accurate figure for every query Google
 * NAMES. Google withholds rare queries for privacy, so summing this table
 * still falls short of the property total in `gsc_daily_totals` (48,156 vs
 * 64,365 on the same property). It is a complete list of reported queries, not
 * a decomposition of all traffic — never present it as the latter.
 */
export const gscQueryDailyTotals = sqliteTable('gsc_query_daily_totals', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  query: text('query').notNull(),
  clicks: integer('clicks').notNull().default(0),
  impressions: integer('impressions').notNull().default(0),
  /**
   * Stored as a string like `gscSearchData.position` (parsed on read). CTR is
   * derived (clicks / impressions) and intentionally not stored.
   */
  position: text('position').notNull().default('0'),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_gsc_query_daily_totals_project_date_query').on(table.projectId, table.date, table.query),
  index('idx_gsc_query_daily_totals_project_date').on(table.projectId, table.date),
  index('idx_gsc_query_daily_totals_query').on(table.query),
  index('idx_gsc_query_daily_totals_run').on(table.syncRunId),
])

export const gscUrlInspections = sqliteTable('gsc_url_inspections', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  indexingState: text('indexing_state'),
  verdict: text('verdict'),
  coverageState: text('coverage_state'),
  pageFetchState: text('page_fetch_state'),
  robotsTxtState: text('robots_txt_state'),
  crawlTime: text('crawl_time'),
  lastCrawlResult: text('last_crawl_result'),
  isMobileFriendly: integer('is_mobile_friendly', { mode: 'boolean' }),
  richResults: text('rich_results', { mode: 'json' }).$type<string[]>().notNull().default([]),
  referringUrls: text('referring_urls', { mode: 'json' }).$type<string[]>().notNull().default([]),
  inspectedAt: text('inspected_at').notNull(),
  createdAt: text('created_at').notNull(),
  // Whether the site's own robots.txt, meta robots tag or X-Robots-Tag header
  // blocks the page (migration 244). NULL means unchecked or unreadable.
  localBlocked: integer('local_blocked', { mode: 'boolean' }),
  localBlockReason: text('local_block_reason').$type<LocalBlockReason>(),
  // The rich result problems Google named (migration 245). NULL means the
  // inspection does not say, never that there were none.
  richResultIssues: text('rich_result_issues', { mode: 'json' }).$type<GscRichResultIssue[]>(),
}, (table) => [
  index('idx_gsc_inspect_project_url').on(table.projectId, table.url),
  index('idx_gsc_inspect_run').on(table.syncRunId),
  index('idx_gsc_inspect_url_time').on(table.url, table.inspectedAt),
])

export const gscCoverageSnapshots = sqliteTable('gsc_coverage_snapshots', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  indexed: integer('indexed').notNull().default(0),
  notIndexed: integer('not_indexed').notNull().default(0),
  /**
   * Pages we have no evidence either way for: no impressions in the window and
   * never inspected. Deliberately NOT folded into `notIndexed` — absence of
   * impressions is not evidence of exclusion, and collapsing the two would
   * report every unmeasured page as a problem.
   */
  unknownPages: integer('unknown_pages').notNull().default(0),
  /** Of the above, how many carry a real URL Inspection verdict. */
  verifiedByInspection: integer('verified_by_inspection').notNull().default(0),
  /** Pages proven indexed by impressions alone, costing no inspection quota. */
  derivedFromImpressions: integer('derived_from_impressions').notNull().default(0),
  reasonBreakdown: text('reason_breakdown', { mode: 'json' }).$type<Record<string, number>>().notNull().default({}),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_gsc_coverage_snap_project_date').on(table.projectId, table.date),
  index('idx_gsc_coverage_snap_run').on(table.syncRunId),
])

/**
 * Technical AEO — per-run summary of a `site-audit` run. One row per completed
 * (or partial) site audit; drives the score hero, the per-factor scorecard, and
 * the aggregate-score trend. JSON columns use native `mode: 'json'`.
 */
export const siteAuditSnapshots = sqliteTable('site_audit_snapshots', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull().references(() => runs.id, { onDelete: 'cascade' }),
  sitemapUrl: text('sitemap_url').notNull(),
  auditedAt: text('audited_at').notNull(),
  aggregateScore: integer('aggregate_score').notNull().default(0),
  pagesDiscovered: integer('pages_discovered').notNull().default(0),
  pagesAudited: integer('pages_audited').notNull().default(0),
  pagesSkipped: integer('pages_skipped').notNull().default(0),
  pagesErrored: integer('pages_errored').notNull().default(0),
  factorAverages: text('factor_averages', { mode: 'json' }).$type<SiteAuditFactorSummaryDto[]>().notNull().default([]),
  crossCuttingIssues: text('cross_cutting_issues', { mode: 'json' }).$type<SiteAuditCrossCuttingIssueDto[]>().notNull().default([]),
  prioritizedFixes: text('prioritized_fixes', { mode: 'json' }).$type<string[]>().notNull().default([]),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_site_audit_snap_project_created').on(table.projectId, table.createdAt),
  index('idx_site_audit_snap_run').on(table.runId),
])

/**
 * Technical AEO — per-page breakdown of a `site-audit` run. One row per audited
 * URL; `status='error'` rows carry an `error` and no factors. Findings /
 * recommendations are rolled up at the site level (snapshot) rather than stored
 * per page, so `factors` holds only the per-factor scores.
 */
export const siteAuditPages = sqliteTable('site_audit_pages', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull().references(() => runs.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  overallScore: integer('overall_score').notNull().default(0),
  status: text('status').notNull(),
  error: text('error'),
  factors: text('factors', { mode: 'json' }).$type<SiteAuditPageFactorDto[]>().notNull().default([]),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_site_audit_pages_run').on(table.runId),
  index('idx_site_audit_pages_project_score').on(table.projectId, table.overallScore),
])

/**
 * Production identity for a queued site crawl. It exists before an attempt so
 * an identical request can reuse an active run while a different request gets
 * an explicit conflict instead of silently inheriting the wrong crawl.
 */
export const siteCrawlRunRequests = sqliteTable('site_crawl_run_requests', {
  runId: text('run_id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  identityKey: text('identity_key').notNull(),
  effectiveOptions: text('effective_options', { mode: 'json' }).$type<SiteAuditEffectiveRequest>().notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_site_crawl_run_requests_project').on(table.projectId, table.runId),
  foreignKey({
    name: 'site_crawl_run_requests_project_run_fk',
    columns: [table.projectId, table.runId],
    foreignColumns: [runs.projectId, runs.id],
  }).onDelete('cascade'),
])

/**
 * A crawl attempt is a durable event checkpoint for one site-audit run.
 * `project_id + run_id` is a real FK to runs, so an attempt cannot be attached
 * to a run owned by a different project.
 */
export const siteCrawlAttempts = sqliteTable('site_crawl_attempts', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  attemptNumber: integer('attempt_number').notNull(),
  state: text('state').notNull().default('queued'),
  lastEventSequence: integer('last_event_sequence').notNull().default(0),
  lastEventChecksum: text('last_event_checksum'),
  pagesDiscovered: integer('pages_discovered').notNull().default(0),
  pagesFetched: integer('pages_fetched').notNull().default(0),
  pagesEligible: integer('pages_eligible').notNull().default(0),
  pagesErrored: integer('pages_errored').notNull().default(0),
  /** URL versions the crawl recognised by parameter pattern and did not fetch; they have no page rows. */
  urlVersionsSkipped: integer('url_versions_skipped').notNull().default(0),
  edgesDiscovered: integer('edges_discovered').notNull().default(0),
  startedAt: text('started_at'),
  finishedAt: text('finished_at'),
  error: text('error'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_site_crawl_attempts_run_number').on(table.runId, table.attemptNumber),
  uniqueIndex('idx_site_crawl_attempts_project_run_id').on(table.projectId, table.runId, table.id),
  index('idx_site_crawl_attempts_project_run').on(table.projectId, table.runId),
  foreignKey({
    name: 'site_crawl_attempts_project_run_fk',
    columns: [table.projectId, table.runId],
    foreignColumns: [runs.projectId, runs.id],
  }).onDelete('cascade'),
])

/**
 * One immutable crawl summary per site-audit run. It deliberately lives beside
 * (rather than inside) the legacy scorecard tables so old score/pages/trend
 * consumers preserve their historic semantics.
 */
export const siteCrawlSnapshots = sqliteTable('site_crawl_snapshots', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  attemptId: text('attempt_id'),
  rootUrl: text('root_url').notNull(),
  /** Original requested crawl root; null for snapshots written before v128. */
  requestedRootUrl: text('requested_root_url'),
  crawlSchemaVersion: text('crawl_schema_version').notNull().default('1.0'),
  engineVersion: text('engine_version').notNull().default(''),
  normalizationVersion: text('normalization_version').notNull().default(''),
  indexabilityVersion: text('indexability_version').notNull().default(''),
  linkScoreVersion: text('link_score_version').notNull().default(''),
  effectiveOptions: text('effective_options', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  pageBudget: integer('page_budget'),
  edgeBudget: integer('edge_budget'),
  maxDepth: integer('max_depth'),
  checkDeadLinks: integer('check_dead_links', { mode: 'boolean' }).notNull().default(false),
  complete: integer('complete', { mode: 'boolean' }).notNull().default(false),
  termination: text('termination').notNull().default('unknown'),
  detailsAvailable: integer('details_available', { mode: 'boolean' }).notNull().default(false),
  pagesDiscovered: integer('pages_discovered').notNull().default(0),
  pagesFetched: integer('pages_fetched').notNull().default(0),
  pagesEligible: integer('pages_eligible').notNull().default(0),
  pagesErrored: integer('pages_errored').notNull().default(0),
  edgesDiscovered: integer('edges_discovered').notNull().default(0),
  findingsCount: integer('findings_count').notNull().default(0),
  /** Null when cross-page issue evidence was not recorded; a measured empty list is distinct. */
  issueEvidence: text('issue_evidence', { mode: 'json' }).$type<SiteCrawlIssueEvidence>(),
  deadLinkState: text('dead_link_state').notNull().default('disabled'),
  deadLinksChecked: integer('dead_links_checked').notNull().default(0),
  deadLinksFound: integer('dead_links_found').notNull().default(0),
  /**
   * Internal link targets the crawler could not fetch at all, so their state is
   * unknown. These are NOT dead links and are excluded from both `found` and
   * `deadLinksChecked` — a timeout or a connection reset under crawl
   * concurrency says nothing about the URL, and reporting one as broken put
   * fabricated findings in front of clients.
   */
  deadLinksUnverified: integer('dead_links_unverified').notNull().default(0),
  /**
   * Whether nav/header/footer link detection ran for this scan, and if not,
   * why. NULL means the scan predates detection, which reads report as
   * `unavailable-legacy-scan` rather than letting an empty template-link list
   * pass for "this site has no nav".
   */
  templateDetection: text('template_detection'),
  /**
   * The crawler's landmark ruleset version, from the crawl summary's
   * `linkPlacementRulesetVersion`. NULL means this scan recorded no placement
   * at all, which is the one thing that decides whether its links could be
   * classified by where they sit or only by how often they repeat. It cannot be
   * backfilled: a pre-4.7.0 crawl never observed placement.
   */
  linkPlacementRulesetVersion: text('link_placement_ruleset_version'),
  /**
   * Every site the scan covered, main domain first, with its page counts and
   * score, written at publish. NULL for a scan made before scans recorded
   * their sites: it covered the main domain only.
   */
  sites: text('sites', { mode: 'json' }).$type<SiteCrawlSiteDto[]>(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_site_crawl_snapshots_run').on(table.runId),
  index('idx_site_crawl_snapshots_project_created').on(table.projectId, table.createdAt),
  foreignKey({
    name: 'site_crawl_snapshots_project_run_fk',
    columns: [table.projectId, table.runId],
    foreignColumns: [runs.projectId, runs.id],
  }).onDelete('cascade'),
  foreignKey({
    name: 'site_crawl_snapshots_attempt_fk',
    columns: [table.projectId, table.runId, table.attemptId],
    foreignColumns: [siteCrawlAttempts.projectId, siteCrawlAttempts.runId, siteCrawlAttempts.id],
  }),
])

/** One canonical crawl node/page, scoped to the exact attempt that observed it. */
export const siteCrawlPages = sqliteTable('site_crawl_pages', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  attemptId: text('attempt_id').notNull(),
  nodeKey: text('node_key').notNull(),
  url: text('url').notNull(),
  /**
   * Bare host of another owned site the scan covered (`hostOf`). NULL on the
   * main domain, which is every row of a scan made before scans covered more
   * than one site. `path` and `parentPath` never include a host.
   */
  site: text('site'),
  path: text('path').notNull(),
  parentPath: text('parent_path').notNull(),
  discoverySource: text('discovery_source').notNull().default('crawl'),
  discoveryProvenance: text('discovery_provenance', { mode: 'json' }).$type<Record<string, unknown>[]>().notNull().default([]),
  sitemapMetadata: text('sitemap_metadata', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  fetchState: text('fetch_state').notNull().default('queued'),
  fetchedAt: text('fetched_at'),
  httpStatus: integer('http_status'),
  contentType: text('content_type'),
  finalUrl: text('final_url'),
  redirectChain: text('redirect_chain', { mode: 'json' }).$type<string[]>().notNull().default([]),
  directives: text('directives', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  canonicalUrl: text('canonical_url'),
  canonicalNodeKey: text('canonical_node_key'),
  indexabilityState: text('indexability_state').notNull().default('unknown'),
  indexabilityReasons: text('indexability_reasons', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /**
   * Derived Site Health state, computed once at publish time by the contract's
   * `deriveSiteHealthState`. Stored so reads can filter on an index instead of
   * materializing every page row; NULL means a snapshot published before this
   * column existed, which reads must report rather than treat as a state.
   */
  healthState: text('health_state'),
  /**
   * The canonical page this address is a URL version of (contract
   * `siteCrawlUrlVersionOf`), written at publish time; such a row is not
   * scored. NULL for a page, and for every row of a scan published before the
   * audit set URL versions aside.
   */
  urlVersionOf: text('url_version_of'),
  auditState: text('audit_state').notNull().default('pending'),
  auditScore: real('audit_score'),
  auditFields: text('audit_fields', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  inventoryEligible: integer('inventory_eligible', { mode: 'boolean' }).notNull().default(false),
  depth: integer('depth'),
  inboundUniqueEdges: integer('inbound_unique_edges').notNull().default(0),
  outboundUniqueEdges: integer('outbound_unique_edges').notNull().default(0),
  inboundOccurrences: integer('inbound_occurrences').notNull().default(0),
  outboundOccurrences: integer('outbound_occurrences').notNull().default(0),
  linkScoreRaw: real('link_score_raw'),
  linkScoreNormalized: real('link_score_normalized'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_site_crawl_pages_attempt_node').on(table.projectId, table.runId, table.attemptId, table.nodeKey),
  index('idx_site_crawl_pages_read').on(table.projectId, table.runId, table.attemptId, table.inventoryEligible, table.auditScore, table.url),
  index('idx_site_crawl_pages_parent').on(table.projectId, table.runId, table.attemptId, table.parentPath, table.path),
  index('idx_site_crawl_pages_url').on(table.projectId, table.runId, table.attemptId, table.url),
  index('idx_site_crawl_pages_health').on(table.projectId, table.runId, table.attemptId, table.healthState, table.path, table.nodeKey),
  index('idx_site_crawl_pages_site').on(table.projectId, table.runId, table.attemptId, table.site, table.path),
  // The in-progress Page Health preview reads only completed audits below its
  // threshold, ordered worst-first. Keep its stable tie-breaker in the index
  // so a growing crawl never needs a transient sort before its small limit.
  index('idx_site_crawl_pages_live_preview').on(table.projectId, table.runId, table.attemptId, table.auditState, table.auditScore, table.nodeKey),
  foreignKey({
    name: 'site_crawl_pages_attempt_fk',
    columns: [table.projectId, table.runId, table.attemptId],
    foreignColumns: [siteCrawlAttempts.projectId, siteCrawlAttempts.runId, siteCrawlAttempts.id],
  }).onDelete('cascade'),
])

/** Bounded, canonical internal-link observations. */
export const siteCrawlEdges = sqliteTable('site_crawl_edges', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  attemptId: text('attempt_id').notNull(),
  edgeKey: text('edge_key').notNull(),
  sourceNodeKey: text('source_node_key').notNull(),
  sourceUrl: text('source_url').notNull(),
  targetNodeKey: text('target_node_key'),
  targetUrl: text('target_url').notNull(),
  relation: text('relation').notNull().default('link'),
  internal: integer('internal', { mode: 'boolean' }).notNull().default(true),
  followable: integer('followable', { mode: 'boolean' }).notNull().default(true),
  occurrences: integer('occurrences').notNull().default(1),
  followableOccurrences: integer('followable_occurrences').notNull().default(1),
  nofollowOccurrences: integer('nofollow_occurrences').notNull().default(0),
  anchors: text('anchors', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /**
   * True for a nav, header, or footer link rather than an editorial one.
   * Computed once at publish time by the contract's `classifyTemplateLinkEdge`,
   * so the map, the API filters, and the agents all read the same decision.
   *
   * The rule is DOM placement where the crawl recorded it: any occurrence
   * inside a main or article landmark makes the whole link editorial, and
   * navigation with no content occurrence makes it chrome. Where the page
   * declares no landmark that answers the question, `template_ratio` below is
   * the fallback.
   *
   * Classification writes a STRICT BOOLEAN and never a NULL. A link no rule
   * could measure is a real `false` whose `templateSource` reads `unmeasured`,
   * because "not shown to be chrome" is what a content link means here. A third
   * stored state would be invisible to every reader that treats this as a
   * boolean (the layout input, the graph sample, the totals, the map legend,
   * the inspector tiles) while only the two SQL link filters honoured it, and
   * one definition of a content link is the whole point of the column.
   *
   * NULL therefore means exactly one thing: this row predates classification
   * entirely, which reads report as `unavailable-legacy-scan`. It never means
   * "not a template link".
   */
  isTemplate: integer('is_template', { mode: 'boolean' }),
  /**
   * Share of fetched pages carrying this link's LEAST ubiquitous anchor. NULL
   * when the link has no measurable pair (an unresolved target or no anchor)
   * OR when DOM placement decided it, because it is the fallback rule's own
   * evidence and had no vote.
   */
  templateRatio: real('template_ratio'),
  /**
   * Occurrences of this link split by where they sat in the source page, from
   * the crawler's `placementOccurrences`. NULL means this scan recorded no
   * placement for this link, which is a real state (a pre-4.7.0 crawl) and
   * never zeros: `{0, 0, 0}` is what a redirect or canonical edge legitimately
   * carries, since a non-anchor edge has no position in a page.
   */
  placementNavigationOccurrences: integer('placement_navigation_occurrences'),
  placementContentOccurrences: integer('placement_content_occurrences'),
  placementUnknownOccurrences: integer('placement_unknown_occurrences'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_site_crawl_edges_attempt_key').on(table.projectId, table.runId, table.attemptId, table.edgeKey),
  index('idx_site_crawl_edges_outbound').on(table.projectId, table.runId, table.attemptId, table.sourceNodeKey, table.edgeKey),
  index('idx_site_crawl_edges_inbound').on(table.projectId, table.runId, table.attemptId, table.targetNodeKey, table.edgeKey),
  index('idx_site_crawl_edges_source_url').on(table.projectId, table.runId, table.attemptId, table.sourceUrl),
  index('idx_site_crawl_edges_target_url').on(table.projectId, table.runId, table.attemptId, table.targetUrl),
  // Backs the `linkKind` filter on the internal-link reads, whose ORDER BY is
  // the trailing edge key, so a filtered page terminates at LIMIT instead of
  // sorting every match in a temp b-tree.
  index('idx_site_crawl_edges_template').on(
    table.projectId,
    table.runId,
    table.attemptId,
    table.internal,
    table.isTemplate,
    table.edgeKey,
  ),
  // Publish-time graph sampling filters this exact scope and consumes the
  // highest-occurrence internal anchors first. The mixed-direction suffix
  // avoids a million-row temporary ORDER BY at the maximum crawl budget.
  index('idx_site_crawl_edges_graph_sample').on(
    table.projectId,
    table.runId,
    table.attemptId,
    table.internal,
    table.relation,
    sql`${table.occurrences} desc`,
    table.edgeKey,
  ),
  foreignKey({
    name: 'site_crawl_edges_attempt_fk',
    columns: [table.projectId, table.runId, table.attemptId],
    foreignColumns: [siteCrawlAttempts.projectId, siteCrawlAttempts.runId, siteCrawlAttempts.id],
  }).onDelete('cascade'),
])

/**
 * One immutable, publish-time graph layout per crawl attempt. Keeping layout
 * metadata separate from crawl pages makes the visualization optional: legacy
 * snapshots have no row and remain fully readable without nullable x/y fields
 * contaminating the canonical URL inventory.
 */
export const siteCrawlGraphLayouts = sqliteTable('site_crawl_graph_layouts', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  attemptId: text('attempt_id').notNull(),
  state: text('state').notNull(),
  layoutVersion: text('layout_version'),
  failureCode: text('failure_code'),
  totalNodes: integer('total_nodes').notNull().default(0),
  totalEdges: integer('total_edges').notNull().default(0),
  /** Share of `totalEdges` classified as nav, header, or footer links. */
  totalTemplateEdges: integer('total_template_edges').notNull().default(0),
  nodeCount: integer('node_count').notNull().default(0),
  edgeCount: integer('edge_count').notNull().default(0),
  /**
   * True when template links were kept out of the ForceAtlas2 physics, so
   * these positions describe content structure. Layouts published before
   * template detection keep `false`: the migration classifies their links, but
   * it deliberately does not rewrite immutable coordinates.
   */
  templateLinksExcluded: integer('template_links_excluded', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_site_crawl_graph_layouts_attempt').on(table.projectId, table.runId, table.attemptId),
  index('idx_site_crawl_graph_layouts_run').on(table.projectId, table.runId),
  check('site_crawl_graph_layouts_state_check', sql`${table.state} in ('ready', 'unavailable')`),
  foreignKey({
    name: 'site_crawl_graph_layouts_attempt_fk',
    columns: [table.projectId, table.runId, table.attemptId],
    foreignColumns: [siteCrawlAttempts.projectId, siteCrawlAttempts.runId, siteCrawlAttempts.id],
  }).onDelete('cascade'),
])

/** Persisted ForceAtlas2 coordinates for only the bounded graph sample. */
export const siteCrawlGraphNodes = sqliteTable('site_crawl_graph_nodes', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  attemptId: text('attempt_id').notNull(),
  nodeKey: text('node_key').notNull(),
  sampleRank: integer('sample_rank').notNull(),
  x: real('x').notNull(),
  y: real('y').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_site_crawl_graph_nodes_attempt_node').on(table.projectId, table.runId, table.attemptId, table.nodeKey),
  uniqueIndex('idx_site_crawl_graph_nodes_attempt_rank').on(table.projectId, table.runId, table.attemptId, table.sampleRank),
  index('idx_site_crawl_graph_nodes_read').on(table.projectId, table.runId, table.attemptId, table.sampleRank),
  check('site_crawl_graph_nodes_rank_check', sql`${table.sampleRank} >= 0`),
  foreignKey({
    name: 'site_crawl_graph_nodes_layout_fk',
    columns: [table.projectId, table.runId, table.attemptId],
    foreignColumns: [siteCrawlGraphLayouts.projectId, siteCrawlGraphLayouts.runId, siteCrawlGraphLayouts.attemptId],
  }).onDelete('cascade'),
  foreignKey({
    name: 'site_crawl_graph_nodes_page_fk',
    columns: [table.projectId, table.runId, table.attemptId, table.nodeKey],
    foreignColumns: [siteCrawlPages.projectId, siteCrawlPages.runId, siteCrawlPages.attemptId, siteCrawlPages.nodeKey],
  }).onDelete('cascade'),
])

/** The exact bounded edge sample consumed by ForceAtlas2 and the renderer. */
export const siteCrawlGraphEdges = sqliteTable('site_crawl_graph_edges', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  attemptId: text('attempt_id').notNull(),
  edgeKey: text('edge_key').notNull(),
  sampleRank: integer('sample_rank').notNull(),
  sourceNodeKey: text('source_node_key').notNull(),
  targetNodeKey: text('target_node_key').notNull(),
  followable: integer('followable', { mode: 'boolean' }).notNull(),
  occurrences: integer('occurrences').notNull(),
  /**
   * Denormalized from `site_crawl_edges` the same way `followable` and
   * `occurrences` are, so a bounded map read never joins the full link table.
   * Template links stay IN the sample: the map hides them by default, and a
   * viewer switching them on must not trigger a refetch or a re-layout.
   */
  isTemplate: integer('is_template', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_site_crawl_graph_edges_attempt_edge').on(table.projectId, table.runId, table.attemptId, table.edgeKey),
  uniqueIndex('idx_site_crawl_graph_edges_attempt_rank').on(table.projectId, table.runId, table.attemptId, table.sampleRank),
  index('idx_site_crawl_graph_edges_read').on(table.projectId, table.runId, table.attemptId, table.sampleRank),
  // These FKs otherwise make a layout cascade scan graph edges once per node.
  index('idx_site_crawl_graph_edges_source_node').on(table.projectId, table.runId, table.attemptId, table.sourceNodeKey),
  index('idx_site_crawl_graph_edges_target_node').on(table.projectId, table.runId, table.attemptId, table.targetNodeKey),
  check('site_crawl_graph_edges_rank_check', sql`${table.sampleRank} >= 0`),
  check('site_crawl_graph_edges_occurrences_check', sql`${table.occurrences} > 0`),
  foreignKey({
    name: 'site_crawl_graph_edges_layout_fk',
    columns: [table.projectId, table.runId, table.attemptId],
    foreignColumns: [siteCrawlGraphLayouts.projectId, siteCrawlGraphLayouts.runId, siteCrawlGraphLayouts.attemptId],
  }).onDelete('cascade'),
  foreignKey({
    name: 'site_crawl_graph_edges_source_node_fk',
    columns: [table.projectId, table.runId, table.attemptId, table.sourceNodeKey],
    foreignColumns: [siteCrawlGraphNodes.projectId, siteCrawlGraphNodes.runId, siteCrawlGraphNodes.attemptId, siteCrawlGraphNodes.nodeKey],
  }).onDelete('cascade'),
  foreignKey({
    name: 'site_crawl_graph_edges_target_node_fk',
    columns: [table.projectId, table.runId, table.attemptId, table.targetNodeKey],
    foreignColumns: [siteCrawlGraphNodes.projectId, siteCrawlGraphNodes.runId, siteCrawlGraphNodes.attemptId, siteCrawlGraphNodes.nodeKey],
  }).onDelete('cascade'),
  foreignKey({
    name: 'site_crawl_graph_edges_canonical_edge_fk',
    columns: [table.projectId, table.runId, table.attemptId, table.edgeKey],
    foreignColumns: [siteCrawlEdges.projectId, siteCrawlEdges.runId, siteCrawlEdges.attemptId, siteCrawlEdges.edgeKey],
  }).onDelete('cascade'),
])

/** Deterministic findings; `dead-link` rows are written only when opted in. */
export const siteCrawlFindings = sqliteTable('site_crawl_findings', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  attemptId: text('attempt_id').notNull(),
  findingKey: text('finding_key').notNull(),
  findingType: text('finding_type').notNull(),
  severity: text('severity').notNull().default('info'),
  sourceNodeKey: text('source_node_key'),
  sourceUrl: text('source_url'),
  targetNodeKey: text('target_node_key'),
  targetUrl: text('target_url'),
  evidence: text('evidence', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_site_crawl_findings_attempt_key').on(table.projectId, table.runId, table.attemptId, table.findingKey),
  index('idx_site_crawl_findings_type').on(table.projectId, table.runId, table.attemptId, table.findingType, table.findingKey),
  foreignKey({
    name: 'site_crawl_findings_attempt_fk',
    columns: [table.projectId, table.runId, table.attemptId],
    foreignColumns: [siteCrawlAttempts.projectId, siteCrawlAttempts.runId, siteCrawlAttempts.id],
  }).onDelete('cascade'),
])

/**
 * One receipt per logical event. The uniqueness key intentionally excludes
 * checksum: retry handlers read it and reject a same-event different payload.
 */
export const siteCrawlEventReceipts = sqliteTable('site_crawl_event_receipts', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  attemptId: text('attempt_id').notNull(),
  sequence: integer('sequence').notNull(),
  batchId: text('batch_id').notNull(),
  checksum: text('checksum').notNull(),
  receipt: text('receipt', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_site_crawl_receipts_attempt_event').on(table.attemptId, table.sequence, table.batchId),
  index('idx_site_crawl_receipts_project_run').on(table.projectId, table.runId, table.attemptId),
  foreignKey({
    name: 'site_crawl_receipts_attempt_fk',
    columns: [table.projectId, table.runId, table.attemptId],
    foreignColumns: [siteCrawlAttempts.projectId, siteCrawlAttempts.runId, siteCrawlAttempts.id],
  }).onDelete('cascade'),
])

export const bingCoverageSnapshots = sqliteTable('bing_coverage_snapshots', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  indexed: integer('indexed').notNull().default(0),
  notIndexed: integer('not_indexed').notNull().default(0),
  unknown: integer('unknown').notNull().default(0),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_bing_coverage_snap_project_date_unique').on(table.projectId, table.date),
  index('idx_bing_coverage_snap_run').on(table.syncRunId),
])

export const bingConnections = sqliteTable('bing_connections', {
  id: text('id').primaryKey(),
  domain: text('domain').notNull(),
  siteUrl: text('site_url'),
  // Same takeover-prevention column as `google_connections.createdByProjectId`.
  // The Bing connect / disconnect routes refuse cross-project writes when an
  // existing row's owner doesn't match. Null for legacy rows (treated as
  // unowned).
  createdByProjectId: text('created_by_project_id').references(() => projects.id, { onDelete: 'set null' }),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_bing_conn_domain').on(table.domain),
  index('idx_bing_conn_project').on(table.createdByProjectId),
])

export const bingUrlInspections = sqliteTable('bing_url_inspections', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  httpCode: integer('http_code'),
  inIndex: integer('in_index', { mode: 'boolean' }),
  lastCrawledDate: text('last_crawled_date'),
  inIndexDate: text('in_index_date'),
  inspectedAt: text('inspected_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
  documentSize: integer('document_size'),
  anchorCount: integer('anchor_count'),
  discoveryDate: text('discovery_date'),
  // Whether the site's own robots.txt, meta robots tag or X-Robots-Tag header
  // blocks the page (migration 244). NULL means unchecked or unreadable.
  localBlocked: integer('local_blocked', { mode: 'boolean' }),
  localBlockReason: text('local_block_reason').$type<LocalBlockReason>(),
}, (table) => [
  index('idx_bing_inspect_project_url').on(table.projectId, table.url),
  index('idx_bing_inspect_url_time').on(table.url, table.inspectedAt),
  index('idx_bing_inspect_run').on(table.syncRunId),
])

/**
 * One row per request sent to IndexNow (migration 233). A dry run and a
 * refused key file send nothing and write nothing. The key lives in
 * config.yaml, never here. `http_status` is null when no answer arrived.
 */
export const indexNowSubmissions = sqliteTable('indexnow_submissions', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  submittedAt: text('submitted_at').notNull(),
  host: text('host').notNull(),
  source: text('source').$type<IndexNowSubmissionSource>().notNull(),
  sitemapUrl: text('sitemap_url'),
  since: text('since'),
  urlCount: integer('url_count').notNull(),
  urls: text('urls', { mode: 'json' }).$type<string[]>().notNull().default([]),
  httpStatus: integer('http_status'),
  outcome: text('outcome').$type<IndexNowSubmissionOutcome>().notNull(),
  message: text('message'),
}, (table) => [
  index('idx_indexnow_submissions_project_time').on(table.projectId, table.submittedAt),
])

export const bingKeywordStats = sqliteTable('bing_keyword_stats', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  query: text('query').notNull(),
  impressions: integer('impressions').notNull().default(0),
  clicks: integer('clicks').notNull().default(0),
  ctr: text('ctr').notNull().default('0'),
  averagePosition: text('average_position').notNull().default('0'),
  syncedAt: text('synced_at').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_bing_keyword_project').on(table.projectId),
  index('idx_bing_keyword_query').on(table.query),
])

/**
 * Daily site-level Bing search clicks and impressions (`GetRankAndTrafficStats`).
 * Bing serves about six months; each sync upserts every day it returns, so
 * history accumulates past Bing's own window.
 */
export const bingTrafficDaily = sqliteTable('bing_traffic_daily', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  clicks: integer('clicks').notNull(),
  impressions: integer('impressions').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  uniqueIndex('idx_bing_traffic_daily_project_date').on(table.projectId, table.date),
  index('idx_bing_traffic_daily_run').on(table.syncRunId),
])

/**
 * Weekly Bing search stats per query (`GetQueryStats`) and per page
 * (`GetPageStats`). `date` is Bing's weekly bucket, so a query has one row per
 * week it appeared, never one per day. Positions are NULL where Bing sent its
 * `-1` "no value" sentinel.
 */
export const bingQueryStats = sqliteTable('bing_query_stats', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  query: text('query').notNull(),
  clicks: integer('clicks').notNull(),
  impressions: integer('impressions').notNull(),
  avgClickPosition: real('avg_click_position'),
  avgImpressionPosition: real('avg_impression_position'),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  uniqueIndex('idx_bing_query_stats_project_date_query').on(table.projectId, table.date, table.query),
  index('idx_bing_query_stats_project_query').on(table.projectId, table.query),
  index('idx_bing_query_stats_run').on(table.syncRunId),
])

export const bingPageStats = sqliteTable('bing_page_stats', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  page: text('page').notNull(),
  clicks: integer('clicks').notNull(),
  impressions: integer('impressions').notNull(),
  avgClickPosition: real('avg_click_position'),
  avgImpressionPosition: real('avg_impression_position'),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  uniqueIndex('idx_bing_page_stats_project_date_page').on(table.projectId, table.date, table.page),
  index('idx_bing_page_stats_project_page').on(table.projectId, table.page),
  index('idx_bing_page_stats_run').on(table.syncRunId),
])

/** Daily Bingbot crawl counts (`GetCrawlStats`), every field Bing returns. */
export const bingCrawlStats = sqliteTable('bing_crawl_stats', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  crawledPages: integer('crawled_pages').notNull().default(0),
  inIndex: integer('in_index').notNull().default(0),
  crawlErrors: integer('crawl_errors').notNull().default(0),
  inLinks: integer('in_links').notNull().default(0),
  code2xx: integer('code_2xx').notNull().default(0),
  code301: integer('code_301').notNull().default(0),
  code302: integer('code_302').notNull().default(0),
  code4xx: integer('code_4xx').notNull().default(0),
  code5xx: integer('code_5xx').notNull().default(0),
  allOtherCodes: integer('all_other_codes').notNull().default(0),
  blockedByRobotsTxt: integer('blocked_by_robots_txt').notNull().default(0),
  connectionTimeout: integer('connection_timeout').notNull().default(0),
  containsMalware: integer('contains_malware').notNull().default(0),
  dnsFailures: integer('dns_failures').notNull().default(0),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  uniqueIndex('idx_bing_crawl_stats_project_date').on(table.projectId, table.date),
  index('idx_bing_crawl_stats_run').on(table.syncRunId),
])

/**
 * Sitemaps and feeds Bing knows for the site (`GetFeeds`, plus `GetFeedDetails`
 * for the children of a sitemap index). Replaced on every sync: a row Bing no
 * longer lists is deleted. `parentUrl` is the index a child sitemap came from.
 */
export const bingSitemaps = sqliteTable('bing_sitemaps', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  parentUrl: text('parent_url'),
  type: text('type').notNull(),
  status: text('status').notNull(),
  urlCount: integer('url_count').notNull().default(0),
  fileSize: integer('file_size').notNull().default(0),
  compressed: integer('compressed', { mode: 'boolean' }).notNull().default(false),
  submittedAt: text('submitted_at'),
  lastCrawledAt: text('last_crawled_at'),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  uniqueIndex('idx_bing_sitemaps_project_url').on(table.projectId, table.url),
  index('idx_bing_sitemaps_run').on(table.syncRunId),
])

/**
 * Sitemaps Search Console lists for the property (`sitemaps.list`, plus the
 * files inside each sitemap index). Replaced on every Google sync: a row Google
 * no longer lists is deleted. `parentUrl` is the index a file was read from.
 */
export const gscSitemaps = sqliteTable('gsc_sitemaps', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  parentUrl: text('parent_url'),
  isIndex: integer('is_index', { mode: 'boolean' }).notNull().default(false),
  isPending: integer('is_pending', { mode: 'boolean' }).notNull().default(false),
  type: text('type'),
  /** URLs the sitemap lists, summed over Google's content types; null when Google sent no contents. */
  urlCount: integer('url_count'),
  warnings: integer('warnings'),
  errors: integer('errors'),
  submittedAt: text('submitted_at'),
  lastDownloadedAt: text('last_downloaded_at'),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  uniqueIndex('idx_gsc_sitemaps_project_url').on(table.projectId, table.url),
  index('idx_gsc_sitemaps_run').on(table.syncRunId),
])

/**
 * When each engine's sitemap list was last read in full, per project. An empty
 * list is a real answer ("the engine has no sitemaps") only once this row
 * exists; before it, the list was never read.
 */
export const sitemapListSyncs = sqliteTable('sitemap_list_syncs', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  engine: text('engine').notNull(),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
}, (table) => [
  uniqueIndex('idx_sitemap_list_syncs_project_engine').on(table.projectId, table.engine),
  index('idx_sitemap_list_syncs_run').on(table.syncRunId),
])

/**
 * History of a site or property the project no longer has selected, moved out of
 * the live tables so nothing can read it as the current one's. Each row holds up
 * to 500 rows of one table as a JSON array of value arrays, in `columns` order.
 * Selecting the property again moves them back. A migration that renames a column
 * of those tables, or adds a required one, must update the archived rows too.
 */
export const archivedConnectionHistory = sqliteTable('archived_connection_history', {
  id: integer('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  /** `gsc`, `bing` or `ga4`. */
  connection: text('connection').notNull(),
  /** The Search Console property, Bing site or GA4 property the rows came from. Empty when unknown, or when newer rows replaced these: nothing brings them back. */
  propertyId: text('property_id').notNull(),
  tableName: text('table_name').notNull(),
  columns: text('columns', { mode: 'json' }).$type<string[]>().notNull(),
  rows: text('rows').notNull(),
  archivedAt: text('archived_at').notNull(),
}, (table) => [
  index('idx_archived_connection_history_property').on(table.projectId, table.connection, table.propertyId),
])

/**
 * The site a project's live Search Console (`google`) or Bing (`bing`) rows came from.
 * The config names the selected site, but that file can change outside the product
 * while the rows stay.
 */
export const storedSearchSites = sqliteTable('stored_search_sites', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  engine: text('engine').notNull(),
  site: text('site').notNull(),
}, (table) => [
  uniqueIndex('idx_stored_search_sites_project_engine').on(table.projectId, table.engine),
])

/**
 * The latest read of each Bing site setting (crawl settings, submission
 * quotas, blocked URLs, URL parameters, geo-targeting, sitelink and preview
 * blocks, Fetch as Bingbot history, crawl issues, connected pages, roles), one
 * row per (project, kind). `payload` is Bing's response with dates converted
 * to ISO; `status` says whether the read worked (`unauthorized` for the
 * owner-only reads a delegated key cannot make).
 */
export const bingSiteSnapshots = sqliteTable('bing_site_snapshots', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  status: text('status').notNull(),
  payload: text('payload', { mode: 'json' }).$type<unknown>(),
  error: text('error'),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  uniqueIndex('idx_bing_site_snapshots_project_kind').on(table.projectId, table.kind),
  index('idx_bing_site_snapshots_run').on(table.syncRunId),
])

/**
 * Weekly Bing search volume for the project's tracked queries
 * (`GetKeywordStats`), per market. `impressions` is exact-match volume and
 * `broadImpressions` broad-match, as Bing defines them. Not tied to the
 * site: this is demand, not the site's own performance.
 */
export const bingKeywordDemand = sqliteTable('bing_keyword_demand', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  query: text('query').notNull(),
  country: text('country').notNull(),
  language: text('language').notNull(),
  date: text('date').notNull(),
  impressions: integer('impressions').notNull(),
  broadImpressions: integer('broad_impressions').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  uniqueIndex('idx_bing_keyword_demand_unique').on(table.projectId, table.query, table.country, table.language, table.date),
  index('idx_bing_keyword_demand_project_synced').on(table.projectId, table.syncedAt),
  index('idx_bing_keyword_demand_run').on(table.syncRunId),
])

/** When Bing's list of linked pages was read, per project. A page or link that turns up after the first read is new. */
export const bingLinkSyncs = sqliteTable('bing_link_syncs', {
  projectId: text('project_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  firstSyncedAt: text('first_synced_at').notNull(),
  syncedAt: text('synced_at').notNull(),
})

/** The site's pages other sites link to (`GetLinkCounts`). `links_read_at` is null until the links to the page were read. */
export const bingLinkedPages = sqliteTable('bing_linked_pages', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  linkCount: integer('link_count').notNull(),
  firstListedAt: text('first_listed_at').notNull(),
  linksReadAt: text('links_read_at'),
  linksReadCount: integer('links_read_count'),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.url] }),
])

/**
 * Every link to the site Bing has listed (`GetUrlLinks`). Bing shows only today's
 * list, so a link that leaves it is kept with `lost_at`. `first_seen_at` is null for
 * a link that was already there when Canonry first read the page.
 */
export const bingInboundLinks = sqliteTable('bing_inbound_links', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  sourceUrl: text('source_url').notNull(),
  anchorText: text('anchor_text'),
  firstSeenAt: text('first_seen_at'),
  lastSeenAt: text('last_seen_at').notNull(),
  lostAt: text('lost_at'),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.url, table.sourceUrl] }),
])

export const gaConnections = sqliteTable('ga_connections', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  propertyId: text('property_id').notNull(),
  clientEmail: text('client_email').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_ga_conn_project').on(table.projectId),
])

export const gaTrafficSnapshots = sqliteTable('ga_traffic_snapshots', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  landingPage: text('landing_page').notNull(),
  /**
   * Canonicalized form of `landingPage` produced by `normalizeUrlPath()` in
   * `@canonry/canonry-contracts`. Nullable so existing rows survive migration;
   * new GA4 sync writes populate it. Per-page aggregations should
   * `GROUP BY COALESCE(landing_page_normalized, landing_page)` so
   * partially-backfilled state still aggregates correctly.
   */
  landingPageNormalized: text('landing_page_normalized'),
  sessions: integer('sessions').notNull().default(0),
  organicSessions: integer('organic_sessions').notNull().default(0),
  /**
   * Per-page Direct channel sessions. Nullable so existing rows survive
   * the migration; new GA4 sync writes populate it. Distinct from
   * `sessions - organicSessions` because that residual lumps Direct
   * together with social, referral, paid, and email.
   */
  directSessions: integer('direct_sessions'),
  users: integer('users').notNull().default(0),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
}, (table) => [
  index('idx_ga_traffic_project_date').on(table.projectId, table.date),
  index('idx_ga_traffic_page').on(table.landingPage),
  index('idx_ga_traffic_page_normalized').on(table.projectId, table.date, table.landingPageNormalized),
  index('idx_ga_traffic_run').on(table.syncRunId),
])

/** Successful queried days, including empty days; never inferred from traffic rows. */
export const gaSyncCoverage = sqliteTable('ga_sync_coverage', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  component: text('component').notNull(),
  syncRunId: text('sync_run_id').notNull().references(() => runs.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  propertyId: text('property_id').notNull(),
  definition: text('definition').notNull(),
  settled: integer('settled', { mode: 'boolean' }).notNull(),
  syncedAt: text('synced_at').notNull(),
}, (t) => [
  primaryKey({ columns: [t.projectId, t.component, t.date] }),
  index('idx_ga_sync_coverage_run').on(t.syncRunId),
])

/**
 * Property-level GA4 totals for one day, fetched with NO landing-page
 * dimension — the daily counterpart to `ga_summaries`' windowed totals.
 *
 * Exists because `users` is not additive across a dimension: one visitor who
 * lands on three pages is ONE user but appears in three `ga_traffic_snapshots`
 * rows, so `SUM(users) GROUP BY date` overcounts (a real project showed 192 vs
 * GA's 158 for a single day). GA does the dedup when the report carries only
 * the date dimension, so these rows match the GA UI.
 *
 * `sessions` comes back in the same response and is stored alongside, so the
 * property-level session count is available without a second fetch. Nothing
 * reads it yet: sessions ARE additive (GA4 attributes one landing page per
 * session), so the landing-page sum is already correct for them and carries
 * the organic split this table does not. Same shape as `gsc_daily_totals`.
 */
export const gaDailyTotals = sqliteTable('ga_daily_totals', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  sessions: integer('sessions').notNull().default(0),
  users: integer('users').notNull().default(0),
  /**
   * GA4's `engagementRate` for the day (0-1), requested directly from the Data
   * API. Nullable, with no default: every row written before the metric was
   * added has no reading, and defaulting to 0 would report a real "nobody
   * engaged" day for the whole pre-migration period.
   */
  engagementRate: real('engagement_rate'),
  /**
   * GA4's `newUsers` for the day. Nullable: rows written before this column
   * existed have no reading, and a 0 would read as a real "no new users" day.
   *
   * Stored on its own merit. It is NOT an input to a returning-users figure:
   * a visitor can be first-seen and return inside the same range, so
   * `users - newUsers` does not reconstruct one. That needs the
   * `newVsReturning` dimension.
   */
  newUsers: integer('new_users'),
  /**
   * The rest of GA4's daily figures, added for the overview (migration 188):
   * `activeUsers`, sessions in the Organic Search channel, `screenPageViews`,
   * `eventCount`, `keyEvents`, `userEngagementDuration` (seconds) and
   * `bounceRate` (0-1). Nullable with no default, like the two above: rows
   * synced before they were requested have no reading.
   */
  activeUsers: integer('active_users'),
  organicSessions: integer('organic_sessions'),
  views: integer('views'),
  eventCount: integer('event_count'),
  keyEvents: real('key_events'),
  engagementSeconds: real('engagement_seconds'),
  bounceRate: real('bounce_rate'),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_ga_daily_totals_project_date').on(table.projectId, table.date),
  index('idx_ga_daily_totals_project').on(table.projectId),
  index('idx_ga_daily_totals_run').on(table.syncRunId),
])

export const gaAcquisitionDaily = sqliteTable('ga_acquisition_daily', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  channelGroup: text('channel_group').notNull(),
  source: text('source').notNull(),
  medium: text('medium').notNull(),
  hostName: text('host_name').notNull(),
  landingPage: text('landing_page').notNull(),
  landingPageNormalized: text('landing_page_normalized'),
  sessions: integer('sessions').notNull().default(0),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_ga_acquisition_daily_grain').on(
    table.projectId,
    table.date,
    table.channelGroup,
    table.source,
    table.medium,
    table.hostName,
    table.landingPage,
  ),
  index('idx_ga_acquisition_daily_project_date').on(table.projectId, table.date),
  index('idx_ga_acquisition_daily_project_channel').on(table.projectId, table.date, table.channelGroup),
  index('idx_ga_acquisition_daily_project_page').on(table.projectId, table.date, table.landingPageNormalized),
  check('chk_ga_acquisition_daily_sessions', sql`${table.sessions} >= 0`),
  index('idx_ga_acquisition_daily_run').on(table.syncRunId),
])

export const gaLeadEventsDaily = sqliteTable('ga_lead_events_daily', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  eventName: text('event_name').notNull(),
  channelGroup: text('channel_group').notNull(),
  source: text('source').notNull(),
  medium: text('medium').notNull(),
  hostName: text('host_name').notNull(),
  landingPage: text('landing_page').notNull(),
  landingPageNormalized: text('landing_page_normalized'),
  attributionScope: text('attribution_scope').$type<GaLeadAttributionScope>().notNull(),
  eventCount: integer('event_count').notNull().default(0),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_ga_lead_events_daily_grain').on(
    table.projectId,
    table.date,
    table.eventName,
    table.channelGroup,
    table.source,
    table.medium,
    table.hostName,
    table.landingPage,
    table.attributionScope,
  ),
  index('idx_ga_lead_events_daily_project_date').on(table.projectId, table.date),
  index('idx_ga_lead_events_daily_project_channel').on(table.projectId, table.date, table.channelGroup),
  index('idx_ga_lead_events_daily_project_event').on(table.projectId, table.date, table.eventName),
  index('idx_ga_lead_events_daily_project_page').on(table.projectId, table.date, table.landingPageNormalized),
  check('chk_ga_lead_events_daily_count', sql`${table.eventCount} >= 0`),
  check(
    'chk_ga_lead_events_daily_scope',
    sql`${table.attributionScope} IN ('landing-page', 'channel')`,
  ),
  index('idx_ga_lead_events_daily_run').on(table.syncRunId),
])

export const gaMeasurementSyncStates = sqliteTable('ga_measurement_sync_state', {
  projectId: text('project_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  acquisitionStatus: text('acquisition_status').$type<GaMeasurementComponentStatus>()
    .notNull().default('never-synced'),
  acquisitionError: text('acquisition_error'),
  acquisitionSyncedAt: text('acquisition_synced_at'),
  leadStatus: text('lead_status').$type<GaMeasurementComponentStatus>()
    .notNull().default('never-synced'),
  leadError: text('lead_error'),
  leadSyncedAt: text('lead_synced_at'),
  leadAttributionScope: text('lead_attribution_scope').$type<GaLeadAttributionScope>(),
  /**
   * The GA4 event names the last lead sync counted (configured lead events
   * plus key events), sorted. A sync whose set differs refreshes the full GA4
   * window so every stored day counts the same events (v194).
   */
  leadEventNames: text('lead_event_names', { mode: 'json' }).$type<string[]>(),
  /** The property's key events from the last successful Admin API read; null before one (v194). */
  keyEventNames: text('key_event_names', { mode: 'json' }).$type<string[]>(),
  /** The latest failed key-event read; cleared by a successful one (v194). */
  keyEventsError: text('key_events_error'),
  /** GA4 Search Console landing-page snapshot state (v176). */
  searchLandingStatus: text('search_landing_status').$type<GaSearchLandingStatus>()
    .notNull().default('never-synced'),
  searchLandingError: text('search_landing_error'),
  /** When the stored snapshot was written; unchanged by a failed attempt. */
  searchLandingSyncedAt: text('search_landing_synced_at'),
  /** When a sync last tried to refresh the snapshot, successful or not. */
  searchLandingAttemptedAt: text('search_landing_attempted_at'),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  check(
    'chk_ga_measurement_sync_acquisition_status',
    sql`${table.acquisitionStatus} IN ('never-synced', 'ready', 'error')`,
  ),
  check(
    'chk_ga_measurement_sync_lead_status',
    sql`${table.leadStatus} IN ('never-synced', 'ready', 'error')`,
  ),
  check(
    'chk_ga_measurement_sync_lead_scope',
    sql`${table.leadAttributionScope} IS NULL OR ${table.leadAttributionScope} IN ('landing-page', 'channel')`,
  ),
  check(
    'chk_ga_measurement_sync_search_landing_status',
    sql`${table.searchLandingStatus} IN ('never-synced', 'ready', 'unavailable', 'error')`,
  ),
])

export const gaAiReferrals = sqliteTable('ga_ai_referrals', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  source: text('source').notNull(),
  medium: text('medium').notNull(),
  trafficClass: text('traffic_class').$type<AiReferralTrafficClass>().notNull().default('organic'),
  /** Which GA4 dimension produced this row: 'session' | 'first_user' | 'manual_utm' */
  sourceDimension: text('source_dimension').notNull().default('session'),
  /** GA4 default channel group for the session (e.g. 'Referral', 'Organic Social'). */
  channelGroup: text('channel_group').notNull().default('(not set)'),
  landingPage: text('landing_page').notNull().default('(not set)'),
  landingPageNormalized: text('landing_page_normalized'),
  sessions: integer('sessions').notNull().default(0),
  users: integer('users').notNull().default(0),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
}, (table) => [
  index('idx_ga_ai_ref_project_date').on(table.projectId, table.date),
  index('idx_ga_ai_ref_source').on(table.source),
  index('idx_ga_ai_ref_landing_page').on(table.projectId, table.date, table.landingPageNormalized),
  index('idx_ga_ai_ref_traffic_class').on(table.projectId, table.date, table.trafficClass),
  uniqueIndex('idx_ga_ai_ref_unique_v4').on(table.projectId, table.date, table.source, table.medium, table.sourceDimension, table.channelGroup, table.landingPage),
  index('idx_ga_ai_ref_run').on(table.syncRunId),
])

// Social media referral traffic from GA4 — uses GA4's native sessionDefaultChannelGroup
// to classify social traffic rather than hardcoded source patterns.
export const gaSocialReferrals = sqliteTable('ga_social_referrals', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  source: text('source').notNull(),
  medium: text('medium').notNull(),
  /** GA4 default channel group (e.g. 'Organic Social', 'Paid Social') */
  channelGroup: text('channel_group').notNull().default('Organic Social'),
  sessions: integer('sessions').notNull().default(0),
  users: integer('users').notNull().default(0),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
}, (table) => [
  index('idx_ga_social_ref_project_date').on(table.projectId, table.date),
  index('idx_ga_social_ref_source').on(table.source),
  uniqueIndex('idx_ga_social_ref_unique').on(table.projectId, table.date, table.source, table.medium, table.channelGroup),
  index('idx_ga_social_ref_run').on(table.syncRunId),
])

// Aggregate GA4 totals for a sync period — stores true unique user count
// (not derivable by summing per-page rows, which inflates the metric).
export const gaTrafficSummaries = sqliteTable('ga_traffic_summaries', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  periodStart: text('period_start').notNull(),
  periodEnd: text('period_end').notNull(),
  totalSessions: integer('total_sessions').notNull().default(0),
  totalOrganicSessions: integer('total_organic_sessions').notNull().default(0),
  totalUsers: integer('total_users').notNull().default(0),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
}, (table) => [
  index('idx_ga_summary_project').on(table.projectId),
  index('idx_ga_summary_run').on(table.syncRunId),
])

// Per-window aggregate totals (7d / 30d / 90d). Sourced from GA4 with no
// landing-page dimension, so totalUsers is the true deduplicated count.
// Summing gaTrafficSnapshots.users by window double-counts users who land
// on multiple pages — this table avoids that bug.
export const gaTrafficWindowSummaries = sqliteTable('ga_traffic_window_summaries', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  /** '7d' | '30d' | '90d' */
  windowKey: text('window_key').notNull(),
  periodStart: text('period_start').notNull(),
  periodEnd: text('period_end').notNull(),
  totalSessions: integer('total_sessions').notNull().default(0),
  totalOrganicSessions: integer('total_organic_sessions').notNull().default(0),
  totalDirectSessions: integer('total_direct_sessions').notNull().default(0),
  totalUsers: integer('total_users').notNull().default(0),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
}, (table) => [
  uniqueIndex('idx_ga_window_summary_unique').on(table.projectId, table.windowKey),
  index('idx_ga_window_summary_run').on(table.syncRunId),
])

/**
 * GA4's own totals for each overview window (`7d` / `30d` / `90d`) and for the
 * period of the same length before it (migration 188): one row per
 * (project, window, period), replaced on every sync. Users are distinct over
 * the whole period and the rates are GA4's, which no sum of daily rows can
 * reproduce. Every figure is nullable: GA4 sends no row for a period with no
 * data, and that is not a measured zero.
 */
export const gaWindowMetrics = sqliteTable('ga_window_metrics', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  /** '7d' | '30d' | '90d' */
  windowKey: text('window_key').notNull(),
  /** `GaOverviewPeriods`: 'current' | 'previous' */
  period: text('period').notNull(),
  startDate: text('start_date').notNull(),
  endDate: text('end_date').notNull(),
  activeUsers: integer('active_users'),
  newUsers: integer('new_users'),
  totalUsers: integer('total_users'),
  sessions: integer('sessions'),
  organicSessions: integer('organic_sessions'),
  views: integer('views'),
  eventCount: integer('event_count'),
  keyEvents: real('key_events'),
  engagementRate: real('engagement_rate'),
  bounceRate: real('bounce_rate'),
  /** GA4's `userEngagementDuration` over the period, in seconds. */
  engagementSeconds: real('engagement_seconds'),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
}, (table) => [
  uniqueIndex('idx_ga_window_metrics_unique').on(table.projectId, table.windowKey, table.period),
  index('idx_ga_window_metrics_run').on(table.syncRunId),
])

// GA4's "Google organic search traffic: Landing page + query string" report
// (Search Console link), one snapshot per window (v176). Every figure is
// GA4-computed for the window: the Total lives here and is never a sum of
// ga_search_landing_pages rows (users are distinct per grain; CTR and position
// are ratios). A sync atomically replaces only the windows it fetched.
export const gaSearchLandingWindows = sqliteTable('ga_search_landing_windows', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  /**
   * GA4 property the snapshot was read from. A failed sync against a
   * different property drops the snapshot instead of keeping it as that
   * property's last good one.
   */
  propertyId: text('property_id').notNull(),
  windowKey: text('window_key').$type<GaSearchLandingWindow>().notNull(),
  periodStart: text('period_start').notNull(),
  periodEnd: text('period_end').notNull(),
  /** GA4 property reporting time zone the period dates are in. */
  timeZone: text('time_zone'),
  /** Report definition that produced this snapshot; null legacy snapshots cannot be reused. */
  reportDefinition: text('report_definition'),
  totalClicks: integer('total_clicks').notNull().default(0),
  totalImpressions: integer('total_impressions').notNull().default(0),
  /** GA4's CTR for the window (0..1); null when there were no impressions. */
  totalCtr: real('total_ctr'),
  totalAveragePosition: real('total_average_position'),
  totalActiveUsers: integer('total_active_users').notNull().default(0),
  /** Rows GA4 reported for the window; more than were stored when `rowsCapped`. */
  reportRowCount: integer('report_row_count').notNull().default(0),
  rowsCapped: integer('rows_capped', { mode: 'boolean' }).notNull().default(false),
  subjectToThresholding: integer('subject_to_thresholding', { mode: 'boolean' }).notNull().default(false),
  dataLossFromOtherRow: integer('data_loss_from_other_row', { mode: 'boolean' }).notNull().default(false),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_ga_search_landing_windows_project_window').on(table.projectId, table.windowKey),
  index('idx_ga_search_landing_windows_run').on(table.syncRunId),
  check('chk_ga_search_landing_windows_window', sql`${table.windowKey} IN ('7d', '28d', '90d', '180d')`),
  check('chk_ga_search_landing_windows_counts', sql`${table.totalClicks} >= 0 AND ${table.totalImpressions} >= 0 AND ${table.totalActiveUsers} >= 0 AND ${table.reportRowCount} >= 0`),
  check('chk_ga_search_landing_windows_ctr', sql`${table.totalCtr} IS NULL OR (${table.totalCtr} >= 0 AND ${table.totalCtr} <= 1)`),
])

// One landing page (GA4's raw `landingPagePlusQueryString`, never normalized:
// merging rows would change GA4's numbers) of one window of the report above.
export const gaSearchLandingPages = sqliteTable('ga_search_landing_pages', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  windowKey: text('window_key').$type<GaSearchLandingWindow>().notNull(),
  landingPage: text('landing_page').notNull(),
  clicks: integer('clicks').notNull().default(0),
  impressions: integer('impressions').notNull().default(0),
  /** GA4's CTR for the page (0..1); null when there were no impressions. */
  ctr: real('ctr'),
  averagePosition: real('average_position'),
  activeUsers: integer('active_users').notNull().default(0),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_ga_search_landing_pages_grain').on(table.projectId, table.windowKey, table.landingPage),
  index('idx_ga_search_landing_pages_order').on(table.projectId, table.windowKey, table.clicks),
  index('idx_ga_search_landing_pages_run').on(table.syncRunId),
  check('chk_ga_search_landing_pages_window', sql`${table.windowKey} IN ('7d', '28d', '90d', '180d')`),
  check('chk_ga_search_landing_pages_counts', sql`${table.clicks} >= 0 AND ${table.impressions} >= 0 AND ${table.activeUsers} >= 0`),
  check('chk_ga_search_landing_pages_ctr', sql`${table.ctr} IS NULL OR (${table.ctr} >= 0 AND ${table.ctr} <= 1)`),
])

export const usageCounters = sqliteTable('usage_counters', {
  id: text('id').primaryKey(),
  scope: text('scope').notNull(),
  period: text('period').notNull(),
  metric: text('metric').notNull(),
  count: integer('count').notNull().default(0),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_usage_scope_period_metric').on(table.scope, table.period, table.metric),
  index('idx_usage_scope_period').on(table.scope, table.period),
])

export const insights = sqliteTable('insights', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').references(() => runs.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  severity: text('severity').notNull(),
  title: text('title').notNull(),
  query: text('query').notNull(),
  provider: text('provider').notNull(),
  recommendation: text('recommendation', { mode: 'json' }).$type<{ action: string; target?: string; reason: string }>(),
  cause: text('cause', { mode: 'json' }).$type<{ cause: string; competitorDomain?: string; details?: string }>(),
  dismissed: integer('dismissed', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_insights_project').on(table.projectId),
  index('idx_insights_run').on(table.runId),
  index('idx_insights_created').on(table.createdAt),
  index('idx_insights_query_provider').on(table.query, table.provider),
])

export const healthSnapshots = sqliteTable('health_snapshots', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').references(() => runs.id, { onDelete: 'cascade' }),
  // Over the pairs whose sources were checked. NOT NULL, so a run none of
  // whose pairs carried sources stores 0; readers return null for it, since
  // providerBreakdown's `citationNotMeasured` then covers every pair.
  overallCitedRate: text('overall_cited_rate').notNull(),
  // Answer-text mention rate, independent of citation. Nullable because the
  // column is added by migration v80 via ALTER TABLE ADD COLUMN — rows
  // persisted before v80 read back as NULL ("not measured"); readers coalesce
  // NULL→0. New writes always populate it (see intelligence-service persist).
  overallMentionRate: text('overall_mention_rate'),
  totalPairs: integer('total_pairs').notNull(),
  citedPairs: integer('cited_pairs').notNull(),
  // Count of pairs MENTIONED in the answer text. Nullable for the same
  // legacy-row reason as overall_mention_rate; coalesced NULL→0 on read.
  mentionedPairs: integer('mentioned_pairs'),
  // `citedRate` is over the provider's pairs whose sources were checked, null
  // when none were; `citationNotMeasured` counts the rest. Rows written before
  // it existed have no key (read 0) and a rate computed over every pair.
  providerBreakdown: text('provider_breakdown', { mode: 'json' }).$type<Record<string, { citedRate: number | null; mentionRate: number; cited: number; mentioned: number; total: number; citationNotMeasured?: number }>>().notNull().default({}),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_health_snapshots_project').on(table.projectId),
  index('idx_health_snapshots_run').on(table.runId),
  index('idx_health_snapshots_created').on(table.createdAt),
])

/** Install-wide Aero account holds, shared across projects and server restarts. */
export const agentProviderCooldowns = sqliteTable('agent_provider_cooldowns', {
  /** SHA-256 of provider identity and credential, never the credential itself. */
  accountKey: text('account_key').primaryKey(),
  /** Unique failure identity prevents an older successful request clearing a newer hold. */
  failureId: text('failure_id').notNull(),
  reason: text('reason').$type<AgentProviderBackgroundPause['reason']>().notNull(),
  retryAt: integer('retry_at').notNull(),
}, (table) => [
  index('idx_agent_provider_cooldowns_retry').on(table.retryAt),
  check('agent_provider_cooldowns_reason_check', sql`${table.reason} in ('PROVIDER_AUTH', 'PROVIDER_BILLING')`),
])

/**
 * Per-project rolling Aero session.
 *
 * Durable half of the hybrid session registry: stores the transcript, any
 * follow-up messages queued while no live Agent was alive, and the model/
 * prompt config so a restart can rehydrate an in-memory Agent on demand.
 * The live pi-agent-core Agent instance (listeners, AbortController) lives
 * in memory and is reconstructed from this row after a restart.
 *
 * One row per project (enforced by UNIQUE on project_id). The active conversation stays
 * here; inactive conversations live in agent_conversations.
 */
export const agentSessions = sqliteTable('agent_sessions', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().unique().references(() => projects.id, { onDelete: 'cascade' }),
  systemPrompt: text('system_prompt').notNull(),
  modelProvider: text('model_provider').notNull(),
  modelId: text('model_id').notNull(),
  messages: text('messages').notNull().default('[]'),
  followUpQueue: text('follow_up_queue').notNull().default('[]'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('idx_agent_sessions_project').on(table.projectId),
  index('idx_agent_sessions_updated').on(table.updatedAt),
])

/** Inactive Aero conversations; the existing active slot stays backward compatible. */
export const agentConversations = sqliteTable('agent_conversations', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  systemPrompt: text('system_prompt').notNull(),
  modelProvider: text('model_provider').notNull(),
  modelId: text('model_id').notNull(),
  messages: text('messages', { mode: 'json' }).$type<Array<{ role: string; content?: unknown; [key: string]: unknown }>>().notNull().default([]),
  followUpQueue: text('follow_up_queue', { mode: 'json' }).$type<Array<{ role: string; content?: unknown; [key: string]: unknown }>>().notNull().default([]),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [index('idx_agent_conversations_project_updated').on(table.projectId, table.updatedAt)])

export const ccReleaseSyncs = sqliteTable('cc_release_syncs', {
  id: text('id').primaryKey(),
  release: text('release').notNull().unique(),
  status: text('status').notNull(),
  phaseDetail: text('phase_detail'),
  vertexPath: text('vertex_path'),
  edgesPath: text('edges_path'),
  vertexSha256: text('vertex_sha256'),
  edgesSha256: text('edges_sha256'),
  vertexBytes: integer('vertex_bytes'),
  edgesBytes: integer('edges_bytes'),
  projectsProcessed: integer('projects_processed'),
  domainsDiscovered: integer('domains_discovered'),
  downloadStartedAt: text('download_started_at'),
  downloadFinishedAt: text('download_finished_at'),
  queryStartedAt: text('query_started_at'),
  queryFinishedAt: text('query_finished_at'),
  error: text('error'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('idx_cc_release_syncs_status').on(table.status),
])

export const backlinkDomains = sqliteTable('backlink_domains', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  // Nullable: Bing Webmaster backlink rows have no Common Crawl release sync.
  releaseSyncId: text('release_sync_id').references(() => ccReleaseSyncs.id, { onDelete: 'cascade' }),
  source: text('source').$type<BacklinkSource>().notNull().default('commoncrawl'),
  release: text('release').notNull(),
  targetDomain: text('target_domain').notNull(),
  linkingDomain: text('linking_domain').notNull(),
  numHosts: integer('num_hosts').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_backlink_domains_project').on(table.projectId),
  index('idx_backlink_domains_release_sync').on(table.releaseSyncId),
  index('idx_backlink_domains_project_release').on(table.projectId, table.release),
  index('idx_backlink_domains_hosts').on(table.numHosts),
  uniqueIndex('idx_backlink_domains_unique').on(table.projectId, table.source, table.release, table.linkingDomain),
])

export const backlinkSummaries = sqliteTable('backlink_summaries', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  // Nullable: Bing Webmaster summaries have no Common Crawl release sync.
  releaseSyncId: text('release_sync_id').references(() => ccReleaseSyncs.id, { onDelete: 'cascade' }),
  source: text('source').$type<BacklinkSource>().notNull().default('commoncrawl'),
  release: text('release').notNull(),
  targetDomain: text('target_domain').notNull(),
  totalLinkingDomains: integer('total_linking_domains').notNull(),
  totalHosts: integer('total_hosts').notNull(),
  top10HostsShare: text('top_10_hosts_share').notNull(),
  queriedAt: text('queried_at').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_backlink_summaries_project_release').on(table.projectId, table.source, table.release),
  index('idx_backlink_summaries_project').on(table.projectId),
])

/**
 * Project-scoped durable notes Aero reads/writes via `remember`, `forget`,
 * and `recall`. Also holds compaction summaries (`source='compaction'`) so
 * compacted transcript slices remain recoverable. Hydration reads the N
 * most-recently-updated rows per project into the `<memory>` block of the
 * system prompt.
 *
 * UNIQUE (project_id, key) — upsert is the only write path. Writing the
 * same key replaces the prior value; `forget` deletes the row.
 */
export const agentMemory = sqliteTable('agent_memory', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  value: text('value').notNull(),
  source: text('source').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('uniq_agent_memory_project_key').on(table.projectId, table.key),
  index('idx_agent_memory_project_updated').on(table.projectId, table.updatedAt),
])

/**
 * Append-only internal LLM usage ledger. `usage_counters` is intentionally
 * aggregate-only; prompt-cache tuning needs per-call token and cache component
 * rows grouped by feature/provider/model/session.
 */
export const llmUsageEvents = sqliteTable('llm_usage_events', {
  id: text('id').primaryKey(),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').references(() => runs.id, { onDelete: 'set null' }),
  /** The Aero conversation id: `agent_sessions.id` while active, `agent_conversations.id` once archived. Not a foreign key (v165). */
  agentSessionId: text('agent_session_id'),
  feature: text('feature').notNull(),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  responseId: text('response_id'),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
  cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
  totalTokens: integer('total_tokens').notNull().default(0),
  costMillicents: integer('cost_millicents').notNull().default(0),
  promptFamily: text('prompt_family'),
  promptVersion: text('prompt_version'),
  metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_llm_usage_project_created').on(table.projectId, table.createdAt),
  index('idx_llm_usage_feature_created').on(table.feature, table.createdAt),
  index('idx_llm_usage_session_created').on(table.agentSessionId, table.createdAt),
  index('idx_llm_usage_run_created').on(table.runId, table.createdAt),
])

/**
 * Append-only internal tool-call ledger for long-running Aero sessions. It
 * lets operators see tool fan-out, failures, latency, and result size without
 * replaying the transcript or scraping SSE events.
 */
export const agentToolEvents = sqliteTable('agent_tool_events', {
  id: text('id').primaryKey(),
  projectId: text('project_id').references(() => projects.id, { onDelete: 'cascade' }),
  /** The Aero conversation id, as on `llm_usage_events`. Not a foreign key (v165). */
  agentSessionId: text('agent_session_id'),
  toolCallId: text('tool_call_id').notNull(),
  toolName: text('tool_name').notNull(),
  assistantResponseId: text('assistant_response_id'),
  provider: text('provider'),
  model: text('model'),
  status: text('status').notNull(),
  durationMs: integer('duration_ms').notNull().default(0),
  argsBytes: integer('args_bytes').notNull().default(0),
  resultTextChars: integer('result_text_chars').notNull().default(0),
  resultBytes: integer('result_bytes').notNull().default(0),
  metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_agent_tool_events_project_created').on(table.projectId, table.createdAt),
  index('idx_agent_tool_events_session_created').on(table.agentSessionId, table.createdAt),
  index('idx_agent_tool_events_tool_created').on(table.toolName, table.createdAt),
  index('idx_agent_tool_events_status_created').on(table.status, table.createdAt),
])

// --- Server-side traffic ingestion ---
// Per-source connection metadata. Credentials live in ~/.canonry/config.yaml,
// not here. `archived_at` retains the row after a host migration so historical
// crawler/referral buckets keep their FK target.
export const trafficSources = sqliteTable('traffic_sources', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sourceType: text('source_type').notNull(),
  displayName: text('display_name').notNull(),
  status: text('status').notNull(),
  lastSyncedAt: text('last_synced_at'),
  lastCursor: text('last_cursor'),
  // A WordPress cursor is valid only inside the fixed [lastSyncedAt,
  // wordpressPendingUntil) window that created it. NULL means no such window
  // is pending; a non-NULL cursor with a NULL end is legacy state that cannot
  // safely compose with a bounded incremental pull.
  wordpressPendingUntil: text('wordpress_pending_until'),
  lastError: text('last_error'),
  // JSON-encoded array of normalized event IDs (e.g. `cloud-run:<ts>:<insertId>`)
  // observed in the most recent successful sync. Bounded ring buffer used to
  // dedupe across sync runs at the boundary timestamp where lastSyncedAt
  // clamping alone leaves a small overlap window.
  /**
   * Newest instant whose traffic a sync clamped past instead of ingesting.
   * Set when the single-sync reach cap fires; cleared only by a backfill that
   * covers the span. Without it the loss is unobservable a cycle later: the
   * watermark advances, current lag returns to normal, and a health check that
   * only reads lag reports `ok` on a source with a permanent hole in it.
   */
  skippedThroughAt: text('skipped_through_at'),
  lastEventIds: text('last_event_ids', { mode: 'json' }).$type<string[]>(),
  /**
   * When this source's AI-referral hours stopped being counted by the older
   * arrival rule, which also counted a visitor's later pages, assets and API
   * calls. Set by migration v211, only for a source holding referral rows
   * written before v207 changed the rule; NULL otherwise. Hours before it can
   * read high, so charts mark them and trend fits and comparisons leave them
   * out. A one-time recount (`ai-referral-recount.ts`) rebuilds the hours AI
   * visitor journeys cover on Cloudflare and Cloud Run sources and moves this
   * back to where journeys began, or clears it when no older hour is left.
   */
  aiReferralOlderCountUntil: text('ai_referral_older_count_until'),
  /** First UTC hour this source ran social classification, including zero matches. */
  socialReferralCoverageStart: text('social_referral_coverage_start'),
  /**
   * The exclusive end of the last hour whose hosted browser agent (Google-Agent,
   * Claude-Agent) AI user fetches this source counted under older rules; hours
   * from it on count those agents' page loads only. Older hours were counted
   * differently and can read high (every file, data call and beacon counted)
   * or low (whole visits judged likely fake); they were not recounted
   * (hourly rows keep no method or query). NULL when the source holds no such
   * hour. Set by migration v222 and by the stored traffic pass; a replace-mode
   * backfill moves it back to the end of the last browser-agent hour before
   * its window, or clears it when none remains. Trend fits and comparisons
   * leave earlier hours out.
   */
  aiUserFetchOlderCountUntil: text('ai_user_fetch_older_count_until'),
  archivedAt: text('archived_at'),
  configJson: text('config_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  // sha256 hex of the per-source bearer token issued at connect time. Only
  // populated for push-receive source types (currently `cloudflare`); pull
  // adapters leave this NULL. The cleartext bearer + HMAC secret never live
  // in the DB — they go to `~/.canonry/config.yaml` under the per-type
  // connections block.
  ingestTokenHash: text('ingest_token_hash'),
  // Semver reported by the most recent forwarded event. Drives the
  // `traffic.source.worker-version` doctor check. NULL until the first
  // event arrives or for source types that don't forward versioned events.
  lastWorkerVersion: text('last_worker_version'),
  /** Server receipt time of the first accepted event from a Worker that supports Web Bot Auth. */
  webBotAuthFirstReportedAt: text('web_bot_auth_first_reported_at'),
  /** First supported report since the last pause, Queue change or Worker downgrade. */
  webBotAuthCoverageStartedAt: text('web_bot_auth_coverage_started_at'),
  // Pull adapters use this durable, owner-bound lease to prevent a manual
  // sync and the scheduler from consuming the same source concurrently.
  // Both fields are nullable so pre-lease sources remain immediately valid.
  syncLeaseOwner: text('sync_lease_owner'),
  syncLeaseExpiresAt: text('sync_lease_expires_at'),
  // Residual Queue depth returned by Cloudflare after the most recent bounded
  // pull. NULL means a queue-backed source has not observed backlog yet; zero
  // is an explicit observation that the Queue was drained at that instant.
  queueBacklogCount: integer('queue_backlog_count'),
  queueBacklogObservedAt: text('queue_backlog_observed_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('idx_traffic_sources_project').on(table.projectId),
  index('idx_traffic_sources_project_status').on(table.projectId, table.status),
])

/**
 * Durable, transport-neutral idempotency claims for pushed or buffered raw
 * traffic events. A delivery adapter claims `(sourceId, eventId)` in the same
 * transaction as its rollup writes, then acknowledges upstream only after the
 * transaction commits. `expiresAt` is chosen by the adapter: direct push only
 * needs to cover its signed-request replay window, while a Queue pull adapter
 * can retain claims for the queue's full redelivery horizon.
 */
export const trafficEventReceipts = sqliteTable('traffic_event_receipts', {
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  eventId: text('event_id').notNull(),
  receivedAt: text('received_at').notNull(),
  expiresAt: text('expires_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.sourceId, table.eventId] }),
  index('idx_traffic_event_receipts_expires').on(table.sourceId, table.expiresAt),
])

/**
 * Fingerprints of the access-log lines a project has imported, one row per
 * UTC hour of request time: sorted 8-byte values (`accessLogEventFingerprint`
 * in integration-traffic). Claimed in the same transaction as the rollups the
 * lines write, so a line is here iff its hits are counted, and importing it
 * again is a duplicate. Keyed by project, not source, so a log imported into a
 * later log source still counts once. Kept for the life of the project.
 */
export const trafficLogImportHours = sqliteTable('traffic_log_import_hours', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  tsHour: text('ts_hour').notNull(),
  fingerprints: blob('fingerprints', { mode: 'buffer' }).notNull(),
  lineCount: integer('line_count').notNull(),
  // The first and last request the log read in this hour, outside what
  // another source counted. Other sources leave requests in between to the log.
  coveredFrom: text('covered_from').notNull(),
  coveredThrough: text('covered_through').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.tsHour] }),
])

// Hourly rollup of server-observed crawler hits. Composite PK so the same
// (project, source, hour, bot, verification, path, status) tuple can be
// upserted to accumulate `hits` without a surrogate row id.
export const crawlerEventsHourly = sqliteTable('crawler_events_hourly', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  tsHour: text('ts_hour').notNull(),
  botId: text('bot_id').notNull(),
  operator: text('operator').notNull(),
  verificationStatus: text('verification_status').notNull(),
  pathNormalized: text('path_normalized').notNull(),
  status: integer('status').notNull(),
  hits: integer('hits').notNull().default(0),
  sampledUserAgent: text('sampled_user_agent'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({
    columns: [
      table.projectId,
      table.sourceId,
      table.tsHour,
      table.botId,
      table.verificationStatus,
      table.pathNormalized,
      table.status,
    ],
  }),
  index('idx_crawler_hourly_project_ts').on(table.projectId, table.tsHour),
  index('idx_crawler_hourly_path').on(table.projectId, table.pathNormalized),
  index('idx_crawler_events_hourly_source_ts').on(table.sourceId, table.tsHour),
])

// Provenance for the classifier manifests represented within one crawler
// rollup. Kept in an additive sidecar so older writers can continue to upsert
// the parent table using its original composite conflict target.
export const crawlerVerificationManifestsHourly = sqliteTable('crawler_verification_manifests_hourly', {
  projectId: text('project_id').notNull(),
  sourceId: text('source_id').notNull(),
  tsHour: text('ts_hour').notNull(),
  botId: text('bot_id').notNull(),
  verificationStatus: text('verification_status').notNull(),
  pathNormalized: text('path_normalized').notNull(),
  status: integer('status').notNull(),
  manifestId: text('manifest_id').notNull(),
  manifestJson: text('manifest_json', { mode: 'json' }).$type<TrafficVerificationManifest | null>(),
  hits: integer('hits').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({
    columns: [
      table.projectId,
      table.sourceId,
      table.tsHour,
      table.botId,
      table.verificationStatus,
      table.pathNormalized,
      table.status,
      table.manifestId,
    ],
  }),
  foreignKey({
    name: 'crawler_verification_manifests_parent_fk',
    columns: [
      table.projectId,
      table.sourceId,
      table.tsHour,
      table.botId,
      table.verificationStatus,
      table.pathNormalized,
      table.status,
    ],
    foreignColumns: [
      crawlerEventsHourly.projectId,
      crawlerEventsHourly.sourceId,
      crawlerEventsHourly.tsHour,
      crawlerEventsHourly.botId,
      crawlerEventsHourly.verificationStatus,
      crawlerEventsHourly.pathNormalized,
      crawlerEventsHourly.status,
    ],
  }).onDelete('cascade'),
  index('idx_crawler_verification_manifests_project_ts').on(table.projectId, table.tsHour),
])

// Hourly rollup of on-demand per-user fetches from AI surfaces — ChatGPT-User,
// Perplexity-User, MistralAI-User, etc. UA-evidenced like a crawler, but each
// hit was initiated by a real user (citation click, "read this URL" prompt).
// Kept disjoint from `crawler_events_hourly` so dashboard / API / report
// totals don't conflate machine crawl with human-in-the-loop fetch.
export const aiUserFetchEventsHourly = sqliteTable('ai_user_fetch_events_hourly', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  tsHour: text('ts_hour').notNull(),
  botId: text('bot_id').notNull(),
  operator: text('operator').notNull(),
  verificationStatus: text('verification_status').notNull(),
  pathNormalized: text('path_normalized').notNull(),
  status: integer('status').notNull(),
  hits: integer('hits').notNull().default(0),
  sampledUserAgent: text('sampled_user_agent'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({
    columns: [
      table.projectId,
      table.sourceId,
      table.tsHour,
      table.botId,
      table.verificationStatus,
      table.pathNormalized,
      table.status,
    ],
  }),
  index('idx_ai_user_fetch_hourly_project_ts').on(table.projectId, table.tsHour),
  index('idx_ai_user_fetch_hourly_path').on(table.projectId, table.pathNormalized),
  index('idx_ai_user_fetch_events_hourly_source_ts').on(table.sourceId, table.tsHour),
])

// Requests that claimed a user-triggered AI agent but were judged likely fake
// (secret or admin paths, or a user agent unlike the operator's published
// string). Kept apart from
// ai_user_fetch_events_hourly so no reader of AI agent hits can include them.
// `reason` is the request's first trust reason.
export const aiUserFetchLikelyFakeHourly = sqliteTable('ai_user_fetch_likely_fake_hourly', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  tsHour: text('ts_hour').notNull(),
  botId: text('bot_id').notNull(),
  operator: text('operator').notNull(),
  reason: text('reason').$type<AgentTrustReason>().notNull(),
  hits: integer('hits').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.sourceId, table.tsHour, table.botId, table.reason] }),
  index('idx_ai_user_fetch_likely_fake_project_ts').on(table.projectId, table.tsHour),
  index('idx_ai_user_fetch_likely_fake_source_ts').on(table.sourceId, table.tsHour),
])

// Manifest provenance for on-demand user-fetch rollups. As with crawler
// provenance, absence of a sidecar row means legacy/unattributed evidence.
export const aiUserFetchVerificationManifestsHourly = sqliteTable('ai_user_fetch_verification_manifests_hourly', {
  projectId: text('project_id').notNull(),
  sourceId: text('source_id').notNull(),
  tsHour: text('ts_hour').notNull(),
  botId: text('bot_id').notNull(),
  verificationStatus: text('verification_status').notNull(),
  pathNormalized: text('path_normalized').notNull(),
  status: integer('status').notNull(),
  manifestId: text('manifest_id').notNull(),
  manifestJson: text('manifest_json', { mode: 'json' }).$type<TrafficVerificationManifest | null>(),
  hits: integer('hits').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({
    columns: [
      table.projectId,
      table.sourceId,
      table.tsHour,
      table.botId,
      table.verificationStatus,
      table.pathNormalized,
      table.status,
      table.manifestId,
    ],
  }),
  foreignKey({
    name: 'ai_user_fetch_verification_manifests_parent_fk',
    columns: [
      table.projectId,
      table.sourceId,
      table.tsHour,
      table.botId,
      table.verificationStatus,
      table.pathNormalized,
      table.status,
    ],
    foreignColumns: [
      aiUserFetchEventsHourly.projectId,
      aiUserFetchEventsHourly.sourceId,
      aiUserFetchEventsHourly.tsHour,
      aiUserFetchEventsHourly.botId,
      aiUserFetchEventsHourly.verificationStatus,
      aiUserFetchEventsHourly.pathNormalized,
      aiUserFetchEventsHourly.status,
    ],
  }).onDelete('cascade'),
  index('idx_ai_user_fetch_verification_manifests_project_ts').on(table.projectId, table.tsHour),
])

// Hourly rollup of human visits with explicit AI-origin evidence (referer
// host or UTM source). Independent from `crawler_events_hourly` — never
// collapse the two; they answer different questions.
// Bots and agents that no classifier rule recognizes, named from their user
// agent (integration-traffic `unrecognizedAgentName`) and counted by hour so a
// new agent shows up before anyone writes a rule for it.
export const unrecognizedAgentEventsHourly = sqliteTable('unrecognized_agent_events_hourly', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  tsHour: text('ts_hour').notNull(),
  agentName: text('agent_name').notNull(),
  hits: integer('hits').notNull().default(0),
  sampledUserAgent: text('sampled_user_agent'),
  sampledPath: text('sampled_path'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.sourceId, table.tsHour, table.agentName] }),
  index('idx_unrecognized_agent_hourly_project_ts').on(table.projectId, table.tsHour),
  index('idx_unrecognized_agent_hourly_project_name').on(table.projectId, table.agentName),
  index('idx_unrecognized_agent_events_hourly_source_ts').on(table.sourceId, table.tsHour),
])

// One row per unrecognized agent name a project has decided on for the
// `traffic.agent.discovered` alert, so each name alerts at most once.
// state: sent (a webhook accepted it), skipped (nothing subscribed), or
// stale (first seen before the alert window).
export const unrecognizedAgentNotifyState = sqliteTable('unrecognized_agent_notify_state', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  agentName: text('agent_name').notNull(),
  state: text('state').notNull(),
  recordedAt: text('recorded_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.agentName] }),
])

// One row per sweep a project has decided on for the `sentiment.unfavorable`
// alert, written once the sweep's automatic sentiment work settled, so each
// sweep alerts at most once. state: sent (a webhook accepted it), skipped
// (nothing subscribed), quiet (no answer newly unfavorable), or baseline
// (settled before the project's first alert pass). A sweep no webhook
// accepted has no row and is retried while its sentiment jobs are recent.
export const sentimentAlertRuns = sqliteTable('sentiment_alert_runs', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull().references(() => runs.id, { onDelete: 'cascade' }),
  state: text('state').notNull(),
  recordedAt: text('recorded_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.runId] }),
  index('idx_sentiment_alert_runs_run').on(table.runId),
])

// The traffic classification rules stored traffic was last reclassified
// under, as a fingerprint. The engine compares it at startup and reclassifies
// stored unrecognized and unknown traffic once per change. One row: 'default'.
export const trafficReclassificationState = sqliteTable('traffic_reclassification_state', {
  id: text('id').primaryKey(),
  fingerprint: text('fingerprint').notNull(),
  completedAt: text('completed_at').notNull(),
  resultJson: text('result_json', { mode: 'json' }).$type<Record<string, unknown>>(),
})

export const aiReferralEventsHourly = sqliteTable('ai_referral_events_hourly', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  tsHour: text('ts_hour').notNull(),
  product: text('product').notNull(),
  operator: text('operator').notNull(),
  sourceDomain: text('source_domain').notNull(),
  evidenceType: text('evidence_type').notNull(),
  landingPathNormalized: text('landing_path_normalized').notNull(),
  status: integer('status').notNull(),
  sessionsOrHits: integer('sessions_or_hits').notNull().default(0),
  /**
   * Paid/organic splits the MEASURE, not the primary key. The paid marker lives
   * in the request's UTM tags, which `landing_path_normalized` strips, so one
   * bucket can legitimately hold both kinds and the class is NOT functionally
   * determined by the key. Unclassified arrivals are the residual
   * `sessions_or_hits - paid - organic`, which leaves rows written before the
   * ingest classifier shipped (both columns 0) visibly unknown rather than
   * silently organic — the regression migration v95 shipped on the GA4 side.
   */
  paidSessionsOrHits: integer('paid_sessions_or_hits').notNull().default(0),
  organicSessionsOrHits: integer('organic_sessions_or_hits').notNull().default(0),
  usersEstimated: integer('users_estimated'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({
    columns: [
      table.projectId,
      table.sourceId,
      table.tsHour,
      table.product,
      table.sourceDomain,
      table.evidenceType,
      table.landingPathNormalized,
      table.status,
    ],
  }),
  index('idx_ai_referral_hourly_project_ts').on(table.projectId, table.tsHour),
  index('idx_ai_referral_hourly_landing').on(table.projectId, table.landingPathNormalized),
  index('idx_ai_referral_events_hourly_source_ts').on(table.sourceId, table.tsHour),
])

export const socialReferralEventsHourly = sqliteTable('social_referral_events_hourly', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  tsHour: text('ts_hour').notNull(),
  platform: text('platform').notNull(),
  sourceDomain: text('source_domain').notNull(),
  evidenceType: text('evidence_type').notNull(),
  landingPathNormalized: text('landing_path_normalized').notNull(),
  status: integer('status').notNull(),
  /** All requests including redirects, assets and later steps. */
  rawHits: integer('raw_hits').notNull().default(0),
  /** Deduplicated arrivals only. */
  sessionsOrHits: integer('sessions_or_hits').notNull().default(0),
  /**
   * Paid/organic splits the MEASURE, not the primary key, matching
   * `ai_referral_events_hourly`. Unclassified arrivals remain the residual
   * `sessions_or_hits - paid - organic` and are never folded into organic.
   */
  paidSessionsOrHits: integer('paid_sessions_or_hits').notNull().default(0),
  organicSessionsOrHits: integer('organic_sessions_or_hits').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({
    columns: [
      table.projectId,
      table.sourceId,
      table.tsHour,
      table.platform,
      table.sourceDomain,
      table.evidenceType,
      table.landingPathNormalized,
      table.status,
    ],
  }),
  index('idx_social_referral_hourly_project_ts').on(table.projectId, table.tsHour),
  index('idx_social_referral_hourly_landing').on(table.projectId, table.landingPathNormalized),
  index('idx_social_referral_events_hourly_source_ts').on(table.sourceId, table.tsHour),
])

// Short-retention raw evidence for classifier debugging and replay.
// Source writes plus a startup/daily global sweep enforce the 30-day ceiling.
export const rawEventSamples = sqliteTable('raw_event_samples', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  ts: text('ts').notNull(),
  eventType: text('event_type').notNull(),
  ipHash: text('ip_hash'),
  userAgent: text('user_agent'),
  pathNormalized: text('path_normalized').notNull(),
  status: integer('status'),
  refererHost: text('referer_host'),
  classifierDetailsJson: text('classifier_details_json', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_raw_event_samples_ts').on(table.ts),
  index('idx_raw_event_samples_project_ts').on(table.projectId, table.ts),
  index('idx_raw_event_samples_source_ts').on(table.sourceId, table.ts),
  index('idx_raw_event_samples_event_type').on(table.eventType),
])

/**
 * The stored `raw_event_samples.event_type` values. Storage uses underscores,
 * while the wire kinds (`TrafficSampleKinds` in contracts) use hyphens, so
 * every writer and reader goes through this map instead of a literal.
 */
export const RawEventSampleEventTypes = {
  crawler: 'crawler',
  aiUserFetch: 'ai_user_fetch',
  aiReferral: 'ai_referral',
  unknown: 'unknown',
} as const
export type RawEventSampleEventType = (typeof RawEventSampleEventTypes)[keyof typeof RawEventSampleEventTypes]

// AI visitor journeys: what a visitor who arrived from an AI engine did
// afterwards, across later visits through any channel (contracts journeys.ts).
// A visitor is a keyed hash, unique per project, of the IP and user agent (or
// the user agent alone where the provider reports no IP). No IP is stored.
// A global sweep deletes rows older than JOURNEY_RETENTION_DAYS.
export const journeyVisitors = sqliteTable('journey_visitors', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  visitorKey: text('visitor_key').notNull(),
  keyBasis: text('key_basis').notNull(),
  userAgent: text('user_agent'),
  firstAiAt: text('first_ai_at').notNull(),
  firstAiEngine: text('first_ai_engine').notNull(),
  lastAiAt: text('last_ai_at').notNull(),
  lastSeenAt: text('last_seen_at').notNull(),
  /** UTC days (YYYY-MM-DD) on which this key reached the per-day request cap. */
  cappedDays: text('capped_days', { mode: 'json' }).$type<string[]>().notNull().default([]),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.visitorKey] }),
  index('idx_journey_visitors_project_first_ai').on(table.projectId, table.firstAiAt),
  index('idx_journey_visitors_last_seen').on(table.lastSeenAt),
])

// A visitor key that is the same person as another key: with the same browser,
// a new IP (iCloud Private Relay, a mobile network) loaded the same AI-tagged
// page within seconds. Requests under `aliasKey` are kept under `visitorKey`.
// Both are keyed hashes; no IP is stored. Retention drops a row once its
// visitor is gone.
export const journeyVisitorAliases = sqliteTable('journey_visitor_aliases', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  aliasKey: text('alias_key').notNull(),
  visitorKey: text('visitor_key').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.aliasKey] }),
  index('idx_journey_visitor_aliases_visitor').on(table.projectId, table.visitorKey),
])

export const journeyVisits = sqliteTable('journey_visits', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  visitorKey: text('visitor_key').notNull(),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  startedAt: text('started_at').notNull(),
  endedAt: text('ended_at').notNull(),
  entryClass: text('entry_class').notNull(),
  entryName: text('entry_name'),
  entryHost: text('entry_host'),
  paid: integer('paid', { mode: 'boolean' }).notNull().default(false),
  landingPath: text('landing_path').notNull(),
  requestCount: integer('request_count').notNull(),
  pageCount: integer('page_count').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('idx_journey_visits_visitor').on(table.projectId, table.visitorKey, table.startedAt),
  index('idx_journey_visits_project_started').on(table.projectId, table.startedAt),
  index('idx_journey_visits_ended').on(table.endedAt),
  index('idx_journey_visits_source_started').on(table.sourceId, table.startedAt),
])

export const journeyEvents = sqliteTable('journey_events', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  visitId: text('visit_id').notNull().references(() => journeyVisits.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  sourceEventId: text('source_event_id').notNull(),
  ts: text('ts').notNull(),
  method: text('method'),
  path: text('path').notNull(),
  status: integer('status'),
  kind: text('kind').notNull(),
  /** The request was an AI touch: it starts or renews the visitor's 30-day lookback. */
  aiTouch: integer('ai_touch', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_journey_events_source_event').on(table.projectId, table.sourceId, table.sourceEventId),
  index('idx_journey_events_visit_ts').on(table.visitId, table.ts),
  index('idx_journey_events_ts').on(table.ts),
  index('idx_journey_events_source').on(table.sourceId),
])

// Observed user-triggered agent requests. Correlation is a private, source-bound
// inference, separate from verification of the requesting operator.
export const agentJourneyEvents = sqliteTable('agent_journey_events', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  sourceEventId: text('source_event_id').notNull(),
  ts: text('ts').notNull(),
  correlationKey: text('correlation_key').notNull(),
  correlationBasis: text('correlation_basis').$type<AgentJourneyCorrelationBasis>().notNull(),
  agentId: text('agent_id').notNull(),
  operator: text('operator').notNull(),
  product: text('product').notNull(),
  verificationStatus: text('verification_status').$type<VerificationStatus>().notNull(),
  verificationManifest: text('verification_manifest', { mode: 'json' }).$type<TrafficVerificationManifest | null>(),
  trust: text('trust').$type<StoredAgentTrust>().notNull(),
  trustReasons: text('trust_reasons', { mode: 'json' }).$type<AgentTrustReason[]>().notNull(),
  host: text('host'),
  path: text('path').notNull(),
  method: text('method'),
  status: integer('status'),
  latencyMs: real('latency_ms'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_agent_journey_events_source_event').on(table.projectId, table.sourceId, table.sourceEventId),
  index('idx_agent_journey_events_project_ts').on(table.projectId, table.ts),
  index('idx_agent_journey_events_correlation').on(table.projectId, table.sourceId, table.correlationKey, table.ts),
  index('idx_agent_journey_events_ts').on(table.ts),
  index('idx_agent_journey_events_source').on(table.sourceId),
])

export const agentJourneyCaptureDays = sqliteTable('agent_journey_capture_days', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  day: text('day').notNull(),
  storedEvents: integer('stored_events').notNull().default(0),
  capped: integer('capped', { mode: 'boolean' }).notNull().default(false),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.sourceId, table.day] }),
  index('idx_agent_journey_capture_days_day').on(table.day),
  index('idx_agent_journey_capture_days_source').on(table.sourceId),
])

// The latest run of scanner probes from each client (a keyed hash of one IP)
// claiming an AI agent, so a burst split across batches is still recognized.
// Rows are dropped two days after their last probe.
export const agentScannerClients = sqliteTable('agent_scanner_clients', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  clientKey: text('client_key').notNull(),
  firstProbeAt: text('first_probe_at').notNull(),
  lastProbeAt: text('last_probe_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.sourceId, table.clientKey] }),
  index('idx_agent_scanner_clients_source_last').on(table.sourceId, table.lastProbeAt),
])

/** One stored AI-referral arrival: when, and whether a same-site request stood in for an unseen landing. */
export interface StoredAiReferralArrival {
  at: string
  standIn: boolean
}

/**
 * Each visitor's recent AI-referral arrivals per source and engine, so a later
 * page, asset or API call that still carries the engine's utm (a step of an
 * arrival) is not counted again when it lands in a later batch, even one older
 * than the newest arrival (a backfill, a delayed Queue batch). The visitor is
 * a keyed hash of IP, user agent and engine; no address is stored.
 */
export const aiReferralVisitors = sqliteTable('ai_referral_visitors', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  visitorKey: text('visitor_key').notNull(),
  /** Oldest first, at most 50, none older than the retention window. */
  arrivals: text('arrivals', { mode: 'json' }).$type<StoredAiReferralArrival[]>().notNull().default([]),
  lastArrivalAt: text('last_arrival_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.sourceId, table.visitorKey] }),
  index('idx_ai_referral_visitors_source_last').on(table.sourceId, table.lastArrivalAt),
])

export const socialReferralVisitors = sqliteTable('social_referral_visitors', {
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull().references(() => trafficSources.id, { onDelete: 'cascade' }),
  visitorKey: text('visitor_key').notNull(),
  /** Oldest first, at most 50, none older than the retention window. */
  arrivals: text('arrivals', { mode: 'json' }).$type<(StoredAiReferralArrival & { platform: SocialPlatform })[]>().notNull().default([]),
  lastArrivalAt: text('last_arrival_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.projectId, table.sourceId, table.visitorKey] }),
  index('idx_social_referral_visitors_source_last').on(table.sourceId, table.lastArrivalAt),
])

export const discoverySessions = sqliteTable('discovery_sessions', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id'),
  status: text('status').notNull().default('queued'),
  icpDescription: text('icp_description'),
  seedProvider: text('seed_provider'),
  seedCountRaw: integer('seed_count_raw'),
  seedCount: integer('seed_count'),
  // Diagnostics: split of the raw seed candidates by source — the model's
  // answer text vs. the grounding fan-out (issued search queries). Recorded at
  // seed time; nullable for legacy sessions. No gate/warning math reads these.
  seedFromAnswerCount: integer('seed_from_answer_count'),
  seedFromGroundingCount: integer('seed_from_grounding_count'),
  // Diagnostics: raw candidates dropped by the branded self-query filter
  // before seed_count_raw was recorded. Nullable for legacy sessions.
  seedBrandFilteredCount: integer('seed_brand_filtered_count'),
  // Buyer definition the session was seeded with; part of session identity
  // for in-flight consolidation (same ICP + different buyer never reuses).
  buyerDescription: text('buyer_description'),
  // Resolved service areas the session was seeded/probed with; part of session
  // identity for in-flight consolidation. Null on legacy sessions.
  locations: text('locations', { mode: 'json' }).$type<LocationContext[]>(),
  // Full seed provenance + dedup calibration diagnostics (nullable, legacy
  // sessions stay null). seed_raw_candidates is the seed dep's original list,
  // pre-brand-filter, so filter and dedup changes can replay real sessions.
  seedRawCandidates: text('seed_raw_candidates', { mode: 'json' }).$type<string[]>(),
  dedupClusterMinSims: text('dedup_cluster_min_sims', { mode: 'json' }).$type<number[]>(),
  dedupBandPairFraction: real('dedup_band_pair_fraction'),
  dedupPairsTotal: integer('dedup_pairs_total'),
  // Seed provider set (canonical order; null = legacy / Gemini-only) — part of
  // session identity for consolidation — and per-provider candidate counts.
  seedProviders: text('seed_providers', { mode: 'json' }).$type<string[]>(),
  seedProviderCounts: text('seed_provider_counts', { mode: 'json' }).$type<Record<string, number>>(),
  // TRUE canonical count after dedup, BEFORE the probe-budget slice. seed_count
  // is post-truncation (probedCanonicals.length), so a deliberately small
  // maxProbes deflates it; this column is the honest numerator.
  canonicalCount: integer('canonical_count'),
  dedupThreshold: real('dedup_threshold'),
  probeCount: integer('probe_count'),
  citedCount: integer('cited_count'),
  aspirationalCount: integer('aspirational_count'),
  wastedCount: integer('wasted_count'),
  competitorMap: text('competitor_map', { mode: 'json' }).$type<DiscoveryCompetitorMapEntry[]>().notNull().default([]),
  warning: text('warning'),
  error: text('error'),
  startedAt: text('started_at'),
  finishedAt: text('finished_at'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_discovery_sessions_project_created').on(table.projectId, table.createdAt),
  index('idx_discovery_sessions_run').on(table.runId),
])

/** Research is intentionally separate from tracked queries, runs, and snapshots. */
export const researchRuns = sqliteTable('research_runs', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  status: text('status').notNull().default('queued'), provider: text('provider').notNull(),
  requestedModel: text('requested_model'), resolvedModel: text('resolved_model').notNull(),
  location: text('location', { mode: 'json' }).$type<LocationContext | null>(),
  scope: text('scope', { mode: 'json' }).$type<import('@canonry/canonry-contracts').ResearchRunScope | null>(),
  template: text('template', { mode: 'json' }).$type<import('@canonry/canonry-contracts').QueryTrackingTemplateProvenance | null>(),
  totalQueries: integer('total_queries').notNull(), completedQueries: integer('completed_queries').notNull().default(0), failedQueries: integer('failed_queries').notNull().default(0),
  idempotencyKey: text('idempotency_key'), requestHash: text('request_hash'), error: text('error'),
  initiatedBy: text('initiated_by', { mode: 'json' }).$type<import('@canonry/canonry-contracts').ResearchRunPrincipal | null>(),
  startedAt: text('started_at'), finishedAt: text('finished_at'), createdAt: text('created_at').notNull(),
}, (table) => [index('idx_research_runs_project_created').on(table.projectId, table.createdAt), index('idx_research_runs_status').on(table.status), uniqueIndex('idx_research_runs_project_idempotency').on(table.projectId, table.idempotencyKey)])

export const researchRunQueries = sqliteTable('research_run_queries', {
  id: text('id').primaryKey(), researchRunId: text('research_run_id').notNull().references(() => researchRuns.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(), queryText: text('query_text').notNull(), queryClass: text('query_class').$type<import('@canonry/canonry-contracts').QueryClass | null>(), status: text('status').notNull().default('queued'),
  requestedModel: text('requested_model'), resolvedModel: text('resolved_model').notNull(), servedModel: text('served_model'), answerText: text('answer_text'),
  groundingSources: text('grounding_sources', { mode: 'json' }).$type<import('@canonry/canonry-contracts').GroundingSource[]>().notNull().default([]),
  citedDomains: text('cited_domains', { mode: 'json' }).$type<string[]>().notNull().default([]), searchQueries: text('search_queries', { mode: 'json' }).$type<string[]>().notNull().default([]),
  retrievedSources: text('retrieved_sources', { mode: 'json' }).$type<import('@canonry/canonry-contracts').RetrievedSource[]>(),
  namedCompetitors: text('named_competitors', { mode: 'json' }).$type<string[]>().notNull().default([]), citedCompetitorDomains: text('cited_competitor_domains', { mode: 'json' }).$type<string[]>().notNull().default([]),
  answerMentioned: integer('answer_mentioned', { mode: 'boolean' }), citationState: text('citation_state'), rawResponse: text('raw_response', { mode: 'json' }).$type<Record<string, unknown> | null>(), error: text('error'),
  // See query_snapshots.answer_evidence (migration 186).
  answerEvidence: text('answer_evidence', { mode: 'json' }).$type<import('@canonry/canonry-contracts').AnswerEvidence | null>(),
  // The upstream job a `waiting-upstream` query waits on (migration 187); null otherwise.
  upstreamJobId: text('upstream_job_id'),
  startedAt: text('started_at'), finishedAt: text('finished_at'), createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_research_run_queries_run').on(table.researchRunId),
  uniqueIndex('idx_research_run_queries_run_position').on(table.researchRunId, table.position),
  index('idx_research_run_queries_upstream_job').on(table.upstreamJobId).where(sql`upstream_job_id IS NOT NULL`),
])

export const discoveryProbes = sqliteTable('discovery_probes', {
  /** Cited hosts after excluding owned pages. Null when identical to citedDomains, including legacy rows. */
  competitorCandidates: text('competitor_candidates', { mode: 'json' }).$type<string[]>(),
  id: text('id').primaryKey(),
  sessionId: text('session_id').notNull().references(() => discoverySessions.id, { onDelete: 'cascade' }),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  query: text('query').notNull(),
  bucket: text('bucket'),
  citationState: text('citation_state').notNull(),
  // Answer-text mention signal, independent of citationState. Tri-state: true
  // (named in the answer prose), false (probed, not named), null (legacy rows
  // written before this column / never computed). Mirrors querySnapshots.answerMentioned.
  answerMentioned: integer('answer_mentioned', { mode: 'boolean' }),
  citedDomains: text('cited_domains', { mode: 'json' }).$type<string[]>().notNull().default([]),
  rawResponse: text('raw_response'),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_discovery_probes_session').on(table.sessionId),
  index('idx_discovery_probes_project').on(table.projectId),
])

/**
 * Durable, per-domain classification of cited surfaces produced by discovery.
 *
 * Discovery already types every recurring cited domain (`direct-competitor` /
 * `ota-aggregator` / `editorial-media` / `other` / `unknown`) into a session's
 * `competitor_map`, but that map is keyed to a session, not to a
 * `(project, domain)` lookup. The content-targets winnabilityClass gate runs on
 * every report and sweep and cannot run a discovery probe, so it needs a cheap
 * indexed read. This table accumulates the union of every classification ever
 * produced, upserted on each discovery completion (last-write-wins per domain),
 * decoupled from session retention.
 *
 * Keyed UNIQUE on `(project_id, domain)`. `domain` is normalized
 * (`normalizeDomain`). `session_id` records the provenance of the latest write.
 */
export const domainClassifications = sqliteTable('domain_classifications', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  domain: text('domain').notNull(),
  competitorType: text('competitor_type').$type<DiscoveryCompetitorType>().notNull(),
  /** Recurrence count from the latest classifying session; informational. */
  hits: integer('hits').notNull().default(0),
  /** Discovery session that produced the latest classification. */
  sessionId: text('session_id'),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_domain_classifications_project_domain').on(table.projectId, table.domain),
  index('idx_domain_classifications_project').on(table.projectId),
])

/**
 * Per-recommendation dismissal for content-opportunity rows in the report.
 *
 * Recommendations are recomputed on every report load from live GSC/GA
 * inventory (see `loadOrchestratorInput`). Without a persistent dismissal
 * layer, a recommendation lingers until Google indexes the new page AND a
 * `canonry google sync` pulls it in — typical lag days to weeks. Users mark
 * a recommendation "addressed" here so it drops off the report immediately
 * and stays off until explicitly un-dismissed.
 *
 * Keyed by `(project_id, target_ref)` where `target_ref` is the stable hash
 * `computeTargetRef()` already produces and surfaces on
 * `ContentTargetRowDto.targetRef`. UNIQUE on `(project_id, target_ref)` so
 * re-dismissing the same row is a no-op upsert, not a duplicate.
 */
export const contentTargetDismissals = sqliteTable('content_target_dismissals', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  targetRef: text('target_ref').notNull(),
  addressedUrl: text('addressed_url'),
  note: text('note'),
  dismissedAt: text('dismissed_at').notNull(),
}, (table) => [
  uniqueIndex('idx_content_target_dismissals_project_ref').on(table.projectId, table.targetRef),
  index('idx_content_target_dismissals_project').on(table.projectId),
])

/**
 * LLM-generated rationale for a content recommendation. Cached per
 * (project, target_ref, prompt_version) so repeat clicks on the same
 * recommendation are free; bumping `prompt_version` in the template
 * invalidates the cache forward without touching the table. Stores the
 * actual provider + model used and a rough cost estimate so admins can
 * audit spend without re-deriving it from logs.
 */
export const recommendationExplanations = sqliteTable('recommendation_explanations', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  targetRef: text('target_ref').notNull(),
  promptVersion: text('prompt_version').notNull(),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  responseText: text('response_text').notNull(),
  /** Estimated cost in millicents (1/100 of a cent) for audit; 0 if unknown. */
  costMillicents: integer('cost_millicents').notNull().default(0),
  generatedAt: text('generated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_recommendation_explanations_unique').on(
    table.projectId,
    table.targetRef,
    table.promptVersion,
  ),
  index('idx_recommendation_explanations_project').on(table.projectId),
])

/**
 * LLM-synthesized content brief for a recommendation. Separate from
 * `recommendation_explanations` on purpose: the brief carries a STRUCTURED
 * payload, and the explanation cache lookup is prompt-version-blind (it returns
 * the newest row for a target regardless of version) — sharing a table would
 * let brief and explanation rows bleed into each other's reads. The brief
 * lookup keys on the full `(project, target_ref, prompt_version)` tuple, so the
 * two modes never collide. Gated to `ownable` targets; a `ceded` target is
 * rejected before synthesis, so no row is ever written for one.
 */
export const recommendationBriefs = sqliteTable('recommendation_briefs', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  targetRef: text('target_ref').notNull(),
  promptVersion: text('prompt_version').notNull(),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  /** The structured brief payload (angle, why-winnable, schema hookup, etc.). */
  brief: text('brief', { mode: 'json' }).$type<ContentBriefDto>().notNull(),
  /** Estimated cost in millicents (1/100 of a cent) for audit; 0 if unknown. */
  costMillicents: integer('cost_millicents').notNull().default(0),
  generatedAt: text('generated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_recommendation_briefs_unique').on(
    table.projectId,
    table.targetRef,
    table.promptVersion,
  ),
  index('idx_recommendation_briefs_project').on(table.projectId),
])

/**
 * Internal bookkeeping for the migration runner. One row per applied
 * `MIGRATION_VERSIONS` entry. The migrator reads `MAX(version)` on boot and
 * skips anything already recorded; statements never query this table at
 * runtime. Defined here for grep-ability and consistency with the rest of
 * the schema, but the table is created in `MIGRATION_SQL`.
 */
export const migrationsTable = sqliteTable('_migrations', {
  version: integer('version').primaryKey(),
  name: text('name').notNull(),
  appliedAt: text('applied_at').notNull(),
})

// Google Business Profile locations — one row per discovered location.
// `selected` controls which locations are pulled during gbp-sync runs.
// Resource names are kept in full form (`accounts/{n}` and `locations/{n}`)
// because both v1 and v4 endpoints expect the full path.
export const gbpLocations = sqliteTable('gbp_locations', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  accountName: text('account_name').notNull(),
  locationName: text('location_name').notNull(),
  displayName: text('display_name').notNull(),
  primaryCategoryDisplayName: text('primary_category_display_name'),
  storefrontAddress: text('storefront_address'),
  websiteUri: text('website_uri'),
  // Google Maps Place ID + public Maps link, sourced from the location's
  // `metadata` (output-only; populated only when the location is on Maps).
  // `placeId` links a GBP location to the Places API for supplemental
  // rendered-listing data. Null when Google has not assigned a Place ID.
  placeId: text('place_id'),
  mapsUri: text('maps_uri'),
  // Owner-authored profile content from the Business Information v1 Location
  // resource — the entity-anchor + qualifier signals AI answer engines weight.
  // `serviceArea` / `regularHours` are stored verbatim (presence + raw shape).
  additionalCategories: text('additional_categories', { mode: 'json' }).$type<string[]>(),
  description: text('description'),
  serviceArea: text('service_area', { mode: 'json' }).$type<Record<string, unknown>>(),
  regularHours: text('regular_hours', { mode: 'json' }).$type<Record<string, unknown>>(),
  primaryPhone: text('primary_phone'),
  openStatus: text('open_status'),
  openingDate: text('opening_date'),
  selected: integer('selected', { mode: 'boolean' }).notNull().default(true),
  syncedAt: text('synced_at'),
  // Business Profile v4 reviews access as of the last sync: 'ok',
  // 'unavailable' (Google has not granted it; `reviewsAccessReason` says why,
  // e.g. SERVICE_DISABLED), or 'error' (transient). Null before the first try.
  reviewsAccess: text('reviews_access').$type<GbpReviewsAccess>(),
  reviewsAccessReason: text('reviews_access_reason'),
  reviewsCheckedAt: text('reviews_checked_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('idx_gbp_locations_project').on(table.projectId),
  uniqueIndex('uniq_gbp_locations_project_location').on(table.projectId, table.locationName),
])

// GBP daily performance metrics — one row per (location, date, metric).
// `value` is the integer count (Google returns string-encoded; the worker
// parses it, and omitted zero-days are persisted as 0). Each sync upserts the
// days Google sent and deletes none, so history builds up.
export const gbpDailyMetrics = sqliteTable('gbp_daily_metrics', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  locationName: text('location_name').notNull(),
  date: text('date').notNull(),           // YYYY-MM-DD
  metric: text('metric').notNull(),       // BUSINESS_IMPRESSIONS_DESKTOP_MAPS, WEBSITE_CLICKS, …
  value: integer('value').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
}, (table) => [
  index('idx_gbp_daily_metrics_loc').on(table.projectId, table.locationName, table.date),
  uniqueIndex('uniq_gbp_daily_metrics').on(table.projectId, table.locationName, table.date, table.metric),
  index('idx_gbp_daily_metrics_run').on(table.syncRunId),
])

// GBP search-keyword impressions — one row per (location, window, keyword).
// The Performance API returns a single impressions figure per keyword aggregated
// over the whole requested range, NOT a per-month breakdown — so each row records
// the trailing window it covers via period_start / period_end (both YYYY-MM,
// inclusive) rather than a single month. Google returns either an exact `value`
// or a privacy `threshold` (the floor it won't go below); exactly one of
// valueCount / valueThreshold is non-null per row.
export const gbpKeywordImpressions = sqliteTable('gbp_keyword_impressions', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  locationName: text('location_name').notNull(),
  periodStart: text('period_start').notNull(), // YYYY-MM, inclusive
  periodEnd: text('period_end').notNull(),     // YYYY-MM, inclusive
  keyword: text('keyword').notNull(),
  valueCount: integer('value_count'),     // exact impressions, or null when thresholded
  valueThreshold: integer('value_threshold'), // privacy floor, or null when exact
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
}, (table) => [
  index('idx_gbp_keyword_impr_loc').on(table.projectId, table.locationName, table.periodEnd),
  uniqueIndex('uniq_gbp_keyword_impr').on(table.projectId, table.locationName, table.periodEnd, table.keyword),
  index('idx_gbp_keyword_impressions_run').on(table.syncRunId),
])

// GBP keyword monthly series — one row per (location, calendar month, keyword).
// Unlike gbp_keyword_impressions (a single range-replaced trailing-window
// aggregate), this table ACCUMULATES: each sync upserts the most recent
// complete months and leaves older in-retention months in place, so the
// intelligence engine can detect month-over-month keyword drops. The monthly
// endpoint returns one aggregate per range, so a true monthly series requires
// one call per month — the sync fetches the last few complete months and the
// history builds up over time. `month` is YYYY-MM; exactly one of valueCount /
// valueThreshold is non-null per row (the privacy floor when Google redacts).
export const gbpKeywordMonthly = sqliteTable('gbp_keyword_monthly', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  locationName: text('location_name').notNull(),
  month: text('month').notNull(),         // YYYY-MM (the calendar month this count covers)
  keyword: text('keyword').notNull(),
  valueCount: integer('value_count'),     // exact impressions, or null when thresholded
  valueThreshold: integer('value_threshold'), // privacy floor, or null when exact
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  index('idx_gbp_keyword_monthly_loc').on(table.projectId, table.locationName, table.month),
  uniqueIndex('uniq_gbp_keyword_monthly').on(table.projectId, table.locationName, table.month, table.keyword),
  index('idx_gbp_keyword_monthly_run').on(table.syncRunId),
])

// GBP place action links — booking / reservation / order CTAs surfaced by AI
// engines. Range-replaced per location each sync (the resource name is the
// stable key). `providerType` MERCHANT = direct, AGGREGATOR = OTA link.
export const gbpPlaceActions = sqliteTable('gbp_place_actions', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  locationName: text('location_name').notNull(),
  placeActionLinkName: text('place_action_link_name').notNull(),
  placeActionType: text('place_action_type').notNull(),
  uri: text('uri'),
  isPreferred: integer('is_preferred', { mode: 'boolean' }).notNull().default(false),
  providerType: text('provider_type'),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
}, (table) => [
  index('idx_gbp_place_actions_loc').on(table.projectId, table.locationName),
  uniqueIndex('uniq_gbp_place_actions').on(table.projectId, table.placeActionLinkName),
  index('idx_gbp_place_actions_run').on(table.syncRunId),
])

// GBP lodging snapshots — hotel structured attributes, snapshotted on change.
// Hotel profiles change rarely, so we only insert a new row when the content
// hash differs from the latest stored snapshot for the location. `attributes`
// holds the raw Lodging resource; `populatedGroupCount` is the count of
// non-empty top-level groups returned by the API. A zero count means "no
// readable Lodging API groups" and should be treated as a Hotel details verify
// signal, not proof the public listing or owner panel has no amenities.
export const gbpLodgingSnapshots = sqliteTable('gbp_lodging_snapshots', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  locationName: text('location_name').notNull(),
  contentHash: text('content_hash').notNull(),
  attributes: text('attributes', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  populatedGroupCount: integer('populated_group_count').notNull().default(0),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
}, (table) => [
  index('idx_gbp_lodging_loc').on(table.projectId, table.locationName, table.syncedAt),
  index('idx_gbp_lodging_snapshots_run').on(table.syncRunId),
])

// GBP Places (New) Place Details snapshots — the *rendered-listing* data Google
// synthesizes (amenities, accessibility, editorial summary), fetched via the
// Places API key for lodging locations and snapshotted on change (hotel data
// changes rarely — same pattern as gbp_lodging_snapshots). `attributes` holds
// the raw Place Details resource; `tier` records the field-mask SKU it was
// fetched at (which fields are present). Cross-referenced against the GBP
// lodging profile to detect listing discrepancies (#648).
export const gbpPlaceDetails = sqliteTable('gbp_place_details', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  locationName: text('location_name').notNull(),
  placeId: text('place_id').notNull(),
  contentHash: text('content_hash').notNull(),
  tier: text('tier').notNull(),
  attributes: text('attributes', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
}, (table) => [
  index('idx_gbp_place_details_loc').on(table.projectId, table.locationName, table.syncedAt),
  index('idx_gbp_place_details_run').on(table.syncRunId),
])

// GBP owner-set attributes (Business Information API) — the generic,
// any-category amenity / service / accessibility / identity / social-URL tags
// the owner has set on the location. Unlike gbp_lodging_snapshots (hotels only)
// this works for every business type. getAttributes returns ONLY the set
// attributes, so `attributeCount` is the count of set attributes. Snapshotted
// on change (attributes change rarely — same pattern as gbp_lodging_snapshots).
export const gbpAttributesSnapshots = sqliteTable('gbp_attributes_snapshots', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  locationName: text('location_name').notNull(),
  contentHash: text('content_hash').notNull(),
  attributes: text('attributes', { mode: 'json' })
    .$type<{ name: string; valueType: string; values: (boolean | string)[]; unsetValues: string[]; uris: string[] }[]>()
    .notNull()
    .default([]),
  attributeCount: integer('attribute_count').notNull().default(0),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
}, (table) => [
  index('idx_gbp_attributes_loc').on(table.projectId, table.locationName, table.syncedAt),
  index('idx_gbp_attributes_snapshots_run').on(table.syncRunId),
])

// GBP reviews, one row per review per origin. `origin` 'gbp' is the Business
// Profile v4 reviews API (owner access, every review, gated by Google per Cloud
// project); 'places' is the public Places listing (at most five reviews chosen
// by relevance), the fallback for locations without v4 access. Upserted on
// (project, origin, review_name). Timestamps are normalized millisecond ISO so
// they sort as strings. `alert_state` drives the `review.negative` webhook; the
// state machine lives in packages/canonry/src/gbp-reviews.ts.
export const gbpReviews = sqliteTable('gbp_reviews', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  locationName: text('location_name').notNull(),
  origin: text('origin').$type<GbpReviewOrigin>().notNull(),
  reviewName: text('review_name').notNull(),
  starRating: integer('star_rating'),     // 1-5, null when Google reports none
  comment: text('comment'),
  reviewerName: text('reviewer_name'),
  createTime: text('create_time'),
  updateTime: text('update_time').notNull(), // last reviewer edit (Places: publish time)
  replyComment: text('reply_comment'),
  replyUpdateTime: text('reply_update_time'),
  reviewUri: text('review_uri'),
  firstSeenAt: text('first_seen_at').notNull(),
  lastSeenAt: text('last_seen_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  alertState: text('alert_state').$type<GbpReviewAlertState>().notNull().default('none'),
  alertStateAt: text('alert_state_at'),
}, (table) => [
  uniqueIndex('uniq_gbp_reviews_name').on(table.projectId, table.origin, table.reviewName),
  index('idx_gbp_reviews_loc').on(table.projectId, table.locationName, table.updateTime),
  index('idx_gbp_reviews_alert').on(table.projectId, table.alertState),
  index('idx_gbp_reviews_run').on(table.syncRunId),
])

// Per-project settings for Google Business Profile review alerts. A row exists
// only while a project overrides a default; no row means the default (3 stars
// for `review.negative`). Kept off `projects` on purpose: the root table stays
// unchanged, so code that writes projects rows on an older schema keeps working.
export const gbpReviewSettings = sqliteTable('gbp_review_settings', {
  projectId: text('project_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  negativeReviewMaxStars: integer('negative_review_max_stars').notNull(),
  updatedAt: text('updated_at').notNull(),
})

// GBP review ratings: a location's average rating and review count per origin,
// snapshotted on change (a repeat of the same values re-stamps `observed_at`).
// The first row for a (location, origin) is the baseline marker: the review
// sync treats a location with no row as never observed, so its existing
// reviews are recorded without alerting. A drop in the public Places rating
// queues the `review.rating-dropped` webhook through `alert_state`.
export const gbpReviewRatings = sqliteTable('gbp_review_ratings', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  locationName: text('location_name').notNull(),
  origin: text('origin').$type<GbpReviewOrigin>().notNull(),
  rating: real('rating'),
  reviewCount: integer('review_count'),
  previousRating: real('previous_rating'),
  previousReviewCount: integer('previous_review_count'),
  firstObservedAt: text('first_observed_at').notNull(),
  observedAt: text('observed_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  alertState: text('alert_state').$type<GbpReviewAlertState>().notNull().default('none'),
  alertStateAt: text('alert_state_at'),
}, (table) => [
  index('idx_gbp_review_ratings_loc').on(table.projectId, table.locationName, table.origin, table.observedAt),
  index('idx_gbp_review_ratings_alert').on(table.projectId, table.alertState),
  index('idx_gbp_review_ratings_run').on(table.syncRunId),
])

// --- OpenAI Advertiser API (ChatGPT ads) ---

// One ads connection per project (ad accounts are not domain-bound, so the
// connection keys on project — same model as ga_connections). The API key
// lives in ~/.canonry/config.yaml; this row holds metadata + sync state only.
export const adsConnections = sqliteTable('ads_connections', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  adAccountId: text('ad_account_id').notNull(),
  displayName: text('display_name'),
  currencyCode: text('currency_code'),
  timezone: text('timezone'),
  status: text('status'),
  reviewStatus: text('review_status'),
  integrityReviewStatus: text('integrity_review_status'),
  integrityDecision: text('integrity_decision'),
  lastSyncedAt: text('last_synced_at'),
  conversionTrackingConfigured: integer('conversion_tracking_configured', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_ads_conn_project').on(table.projectId),
])

// Durable receipts for upstream Ads API mutations. The upstream API does not
// document an idempotency key, so the operation row is inserted before the
// network call. A repeated (project, operation_key) is never sent upstream a
// second time; unknown outcomes require operator reconciliation.
export const adsOperations = sqliteTable('ads_operations', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  // Bound to the verified account attached to the credential at mutation time.
  // Reconciliation refuses to inspect a different account after reconnect.
  adAccountId: text('ad_account_id'),
  operationKey: text('operation_key').notNull(),
  requestHash: text('request_hash').notNull(),
  kind: text('kind').notNull(),
  state: text('state').notNull(),
  entityType: text('entity_type'),
  entityId: text('entity_id'),
  upstreamUpdatedAt: integer('upstream_updated_at'),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  reconcileStrategy: text('reconcile_strategy'),
  reconcileParentId: text('reconcile_parent_id'),
  reconcileFingerprint: text('reconcile_fingerprint'),
  reconcileFields: text('reconcile_fields', { mode: 'json' }).$type<AdsReconcileFields | null>(),
  reconcileAttempts: integer('reconcile_attempts').notNull().default(0),
  lastReconciledAt: text('last_reconciled_at'),
  leaseOwner: text('lease_owner'),
  leaseExpiresAt: text('lease_expires_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_ads_operations_project_key').on(table.projectId, table.operationKey),
  index('idx_ads_operations_project_created').on(table.projectId, table.createdAt),
  index('idx_ads_operations_project_state').on(table.projectId, table.state),
  index('idx_ads_operations_reconcile_lease').on(table.state, table.leaseExpiresAt, table.updatedAt),
])

// A human approval is bound to one canonical campaign-tree manifest, one
// advertiser account, and one executor API key. The grant never stores a
// plaintext credential. Approver and executor key rows are retained/revoked
// rather than deleted, so NO ACTION FKs preserve the durable audit identity.
export const adsActivationGrants = sqliteTable('ads_activation_grants', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  adAccountId: text('ad_account_id').notNull(),
  manifestHash: text('manifest_hash').notNull(),
  manifest: text('manifest', { mode: 'json' }).$type<AdsActivationManifest>().notNull(),
  executorApiKeyId: text('executor_api_key_id').notNull().references(() => apiKeys.id),
  approverApiKeyId: text('approver_api_key_id').notNull().references(() => apiKeys.id),
  state: text('state').$type<AdsActivationGrantState>().notNull(),
  expiresAt: text('expires_at').notNull(),
  operationId: text('operation_id').references(() => adsOperations.id),
  approvedAt: text('approved_at').notNull(),
  executionStartedAt: text('execution_started_at'),
  consumedAt: text('consumed_at'),
  revokedAt: text('revoked_at'),
  revocationRequestedAt: text('revocation_requested_at'),
  expiredAt: text('expired_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('idx_ads_activation_grants_project').on(table.projectId),
  index('idx_ads_activation_grants_project_state_expiry').on(table.projectId, table.state, table.expiresAt),
  index('idx_ads_activation_grants_project_manifest').on(table.projectId, table.manifestHash),
  uniqueIndex('idx_ads_activation_grants_operation').on(table.operationId),
  index('idx_ads_activation_grants_approver_key').on(table.approverApiKeyId),
  index('idx_ads_activation_grants_executor_key').on(table.executorApiKeyId),
])

// Durable, ordered checkpoints for one campaign-tree activation. Every state
// transition writes only sanitized errors/remediation; raw provider responses
// and credentials never enter this table.
export const adsOperationSteps = sqliteTable('ads_operation_steps', {
  id: text('id').primaryKey(),
  operationId: text('operation_id').notNull().references(() => adsOperations.id, { onDelete: 'cascade' }),
  ordinal: integer('ordinal').notNull(),
  entityType: text('entity_type').$type<AdsActivationEntityType>().notNull(),
  entityId: text('entity_id').notNull(),
  expectedUpdatedAt: integer('expected_updated_at').notNull(),
  state: text('state').$type<AdsOperationStepState>().notNull(),
  providerUpdatedAt: integer('provider_updated_at'),
  errorCode: text('error_code'),
  errorMessage: text('error_message'),
  remediation: text('remediation'),
  startedAt: text('started_at'),
  finishedAt: text('finished_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('idx_ads_operation_steps_operation_state').on(table.operationId, table.state),
  uniqueIndex('idx_ads_operation_steps_operation_ordinal').on(table.operationId, table.ordinal),
  uniqueIndex('idx_ads_operation_steps_operation_entity').on(table.operationId, table.entityType, table.entityId),
])

// Entity snapshots refreshed on every ads-sync (range-replaced per project) so
// dashboards and the paid/organic overlap can read campaign structure without
// live API calls. Ids are the upstream ids (cmpn_… / adgrp_… / ad_…). Money
// columns are integer micros, mirroring the upstream budget/bid units.
export const adsCampaigns = sqliteTable('ads_campaigns', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  status: text('status').notNull(),
  startTime: integer('start_time'),
  endTime: integer('end_time'),
  biddingType: text('bidding_type'),
  dailySpendLimitMicros: integer('daily_spend_limit_micros'),
  lifetimeSpendLimitMicros: integer('lifetime_spend_limit_micros'),
  conversionEventSettingIds: text('conversion_event_setting_ids', { mode: 'json' })
    .$type<string[]>()
    .notNull()
    .default([]),
  targeting: text('targeting', { mode: 'json' }).$type<unknown>(),
  landingPageQueryStringTemplate: text('landing_page_query_string_template'),
  upstreamCreatedAt: integer('upstream_created_at'),
  upstreamUpdatedAt: integer('upstream_updated_at'),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  index('idx_ads_campaigns_project').on(table.projectId),
  index('idx_ads_campaigns_run').on(table.syncRunId),
])

// `contextHints` is the targeting primitive: an array whose entries are
// multi-line strings of newline-separated example queries (live format).
// The paid/organic overlap matcher joins these against tracked queries.
export const adsAdGroups = sqliteTable('ads_ad_groups', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  campaignId: text('campaign_id').notNull().references(() => adsCampaigns.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  description: text('description'),
  status: text('status').notNull(),
  billingEventType: text('billing_event_type'),
  maxBidMicros: integer('max_bid_micros'),
  contextHints: text('context_hints', { mode: 'json' }).$type<string[]>().notNull().default([]),
  landingPageQueryStringTemplate: text('landing_page_query_string_template'),
  upstreamCreatedAt: integer('upstream_created_at'),
  upstreamUpdatedAt: integer('upstream_updated_at'),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  index('idx_ads_ad_groups_project').on(table.projectId),
  index('idx_ads_ad_groups_campaign').on(table.campaignId),
  index('idx_ads_ad_groups_run').on(table.syncRunId),
])

export const adsAds = sqliteTable('ads_ads', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  adGroupId: text('ad_group_id').notNull().references(() => adsAdGroups.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  status: text('status').notNull(),
  creative: text('creative', { mode: 'json' }).$type<unknown>(),
  reviewStatus: text('review_status'),
  landingPageQueryStringTemplate: text('landing_page_query_string_template'),
  upstreamCreatedAt: integer('upstream_created_at'),
  upstreamUpdatedAt: integer('upstream_updated_at'),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
  syncedAt: text('synced_at').notNull(),
}, (table) => [
  index('idx_ads_ads_project').on(table.projectId),
  index('idx_ads_ads_group').on(table.adGroupId),
  index('idx_ads_ads_run').on(table.syncRunId),
])

// Daily paid-performance rollups, one row per (level, entity, date). Spend is
// stored as integer micros — the upstream insights API returns DECIMAL DOLLARS
// for spend/cpc, so ads-sync normalizes via dollarsToMicros at ingest. Derived
// ratios (ctr, cpc, cpm) are computed at read time, never stored. Upserted on
// conflict so re-syncing an in-progress day replaces instead of duplicating.
export const adsInsightsDaily = sqliteTable('ads_insights_daily', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  level: text('level').notNull(),
  entityId: text('entity_id').notNull(),
  date: text('date').notNull(),
  impressions: integer('impressions').notNull().default(0),
  clicks: integer('clicks').notNull().default(0),
  spendMicros: integer('spend_micros').notNull().default(0),
  conversions: integer('conversions').notNull().default(0),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'set null' }),
}, (table) => [
  uniqueIndex('uniq_ads_insights_daily').on(table.projectId, table.level, table.entityId, table.date),
  index('idx_ads_insights_project_date').on(table.projectId, table.date),
  index('idx_ads_insights_daily_run').on(table.syncRunId),
])

// --- Google Ads + Google Tag Manager (read-only marketing evidence) ---

/**
 * One Google Ads connection per project. OAuth material is intentionally held
 * only in private config; this row records the selected read context and its
 * last known public metadata.
 */
export const googleAdsConnections = sqliteTable('google_ads_connections', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  selectedLoginCustomerId: text('selected_login_customer_id'),
  selectedCustomerId: text('selected_customer_id'),
  selectedCustomerName: text('selected_customer_name'),
  selectedCustomerCurrencyCode: text('selected_customer_currency_code'),
  selectedCustomerTimeZone: text('selected_customer_time_zone'),
  selectedCustomerStatus: text('selected_customer_status').$type<GoogleAdsCustomerStatus>(),
  scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /** Monotonic CAS token; selection writes increment it even when values match. */
  selectionGeneration: integer('selection_generation').notNull().default(0),
  lastValidatedAt: text('last_validated_at'),
  /** Internal exact anchors for the current selection generation. */
  lastCustomerSnapshotId: text('last_customer_snapshot_id'),
  lastInventorySnapshotAt: text('last_inventory_snapshot_at'),
  lastInventorySnapshotId: text('last_inventory_snapshot_id'),
  lastMetricsSnapshotAt: text('last_metrics_snapshot_at'),
  lastMetricsSnapshotId: text('last_metrics_snapshot_id'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_google_ads_connections_project').on(table.projectId),
  // Required parent key for project-scoped snapshot foreign keys below.
  uniqueIndex('idx_google_ads_connections_project_id').on(table.projectId, table.id),
  index('idx_google_ads_connections_selected_customer').on(table.selectedCustomerId),
])

/**
 * One Google Tag Manager connection per project. Account/container/workspace
 * selection and safe labels persist; OAuth client credentials and tokens do not.
 */
export const gtmConnections = sqliteTable('gtm_connections', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  selectedAccountId: text('selected_account_id'),
  selectedAccountName: text('selected_account_name'),
  selectedContainerId: text('selected_container_id'),
  selectedContainerName: text('selected_container_name'),
  selectedContainerPublicId: text('selected_container_public_id'),
  selectedWorkspaceId: text('selected_workspace_id'),
  selectedWorkspaceName: text('selected_workspace_name'),
  scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /** Monotonic CAS token; selection writes increment it even when values match. */
  selectionGeneration: integer('selection_generation').notNull().default(0),
  lastValidatedAt: text('last_validated_at'),
  lastSnapshotAt: text('last_snapshot_at'),
  /** Internal exact anchor for the current selection generation. */
  lastSnapshotId: text('last_snapshot_id'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_gtm_connections_project').on(table.projectId),
  // Required parent key for project-scoped snapshot foreign keys below.
  uniqueIndex('idx_gtm_connections_project_id').on(table.projectId, table.id),
  index('idx_gtm_connections_selected_container').on(table.selectedContainerId),
])

/**
 * Declared project-local conversion semantics. This remains independent from
 * live Google connection/snapshot rows so the integrity reader can truthfully
 * report a missing connection, tag, or goal against a durable desired state.
 * The nested JSON shapes are the matching `ConversionTrackingContract` fields;
 * they contain identifiers and verification requirements only, never OAuth or
 * provider-body material.
 */
export const conversionTrackingContracts = sqliteTable('conversion_tracking_contracts', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  eventName: text('event_name').notNull(),
  googleAds: text('google_ads', { mode: 'json' }).$type<ConversionTrackingContract['googleAds']>().notNull(),
  gtm: text('gtm', { mode: 'json' }).$type<ConversionTrackingContract['gtm']>().notNull(),
  runtime: text('runtime', { mode: 'json' }).$type<ConversionTrackingContract['runtime']>().notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_conversion_tracking_contracts_project_name').on(table.projectId, table.name),
  index('idx_conversion_tracking_contracts_project_event').on(table.projectId, table.eventName),
])

/**
 * Append-only, redacted Google Ads reads. The exact provider body is never
 * persisted; `payload` is constrained to the secret-free contract DTO and the
 * raw body is represented only by metadata/hash for forensic correlation.
 */
export const googleAdsRawSnapshots = sqliteTable('google_ads_raw_snapshots', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  connectionId: text('connection_id').notNull(),
  runId: text('run_id').notNull(),
  kind: text('kind').$type<GoogleAdsSnapshotKind>().notNull(),
  customerId: text('customer_id'),
  payloadChecksum: text('payload_checksum').notNull(),
  rawPayloadSha256: text('raw_payload_sha256'),
  rawPayloadBytes: integer('raw_payload_bytes'),
  redactedFieldCount: integer('redacted_field_count').notNull().default(0),
  payload: text('payload', { mode: 'json' }).$type<GoogleAdsSnapshotPayload>().notNull(),
  capturedAt: text('captured_at').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_google_ads_raw_snapshots_project_run').on(table.projectId, table.runId),
  index('idx_google_ads_raw_snapshots_connection_kind_captured').on(table.connectionId, table.kind, table.capturedAt),
  index('idx_google_ads_raw_snapshots_project_captured').on(table.projectId, table.capturedAt),
  foreignKey({
    name: 'google_ads_raw_snapshots_project_run_fk',
    columns: [table.projectId, table.runId],
    foreignColumns: [runs.projectId, runs.id],
  }).onDelete('cascade'),
  foreignKey({
    name: 'google_ads_raw_snapshots_project_connection_fk',
    columns: [table.projectId, table.connectionId],
    foreignColumns: [googleAdsConnections.projectId, googleAdsConnections.id],
  }).onDelete('cascade'),
])

/**
 * Append-only, redacted GTM reads. Tags, triggers, and variables are stored as
 * the typed safe graph; raw template/parameter values and OAuth material stay out.
 */
export const gtmRawSnapshots = sqliteTable('gtm_raw_snapshots', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  connectionId: text('connection_id').notNull(),
  runId: text('run_id').notNull(),
  kind: text('kind').$type<GtmSnapshotKind>().notNull(),
  accountId: text('account_id'),
  containerId: text('container_id'),
  workspaceId: text('workspace_id'),
  payloadChecksum: text('payload_checksum').notNull(),
  rawPayloadSha256: text('raw_payload_sha256'),
  rawPayloadBytes: integer('raw_payload_bytes'),
  redactedFieldCount: integer('redacted_field_count').notNull().default(0),
  payload: text('payload', { mode: 'json' }).$type<GtmSnapshotPayload>().notNull(),
  capturedAt: text('captured_at').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_gtm_raw_snapshots_project_run').on(table.projectId, table.runId),
  index('idx_gtm_raw_snapshots_connection_kind_captured').on(table.connectionId, table.kind, table.capturedAt),
  index('idx_gtm_raw_snapshots_project_container_captured').on(table.projectId, table.containerId, table.capturedAt),
  foreignKey({
    name: 'gtm_raw_snapshots_project_run_fk',
    columns: [table.projectId, table.runId],
    foreignColumns: [runs.projectId, runs.id],
  }).onDelete('cascade'),
  foreignKey({
    name: 'gtm_raw_snapshots_project_connection_fk',
    columns: [table.projectId, table.connectionId],
    foreignColumns: [gtmConnections.projectId, gtmConnections.id],
  }).onDelete('cascade'),
])

/** Immutable evaluator request definitions; answer text and served models live on assessments. */
export const sentimentDefinitions = sqliteTable('sentiment_definitions', {
  id: text('id').primaryKey(),
  contentHash: text('content_hash').notNull(),
  requestedModel: text('requested_model').notNull(),
  definition: text('definition', { mode: 'json' }).$type<unknown>().notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [uniqueIndex('idx_sentiment_definitions_hash').on(table.contentHash)])

export const sentimentSettings = sqliteTable('sentiment_settings', {
  installSuspended: integer('install_suspended', { mode: 'boolean' }).notNull().default(false),
  projectId: text('project_id').primaryKey().references(() => projects.id, { onDelete: 'cascade' }),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
  enablementEpoch: integer('enablement_epoch').notNull().default(0),
  completionBoundary: integer('completion_boundary').notNull().default(0),
  /** Highest receipt sequence whose automatic admissions are settled, so reconciliation never rereads it. */
  reconciledSequence: integer('reconciled_sequence').notNull().default(0),
  /** Round-robin position: the project claimed least recently dispatches next within a priority tier. */
  dispatchTurn: integer('dispatch_turn').notNull().default(0),
  evaluationDefinitionId: text('evaluation_definition_id').notNull().references(() => sentimentDefinitions.id),
  configuration: text('configuration', { mode: 'json' }).$type<unknown>().notNull(),
  updatedAt: text('updated_at').notNull(),
})

/**
 * One install-wide row (id 'install'). A provider rate limit or authorization
 * refusal pauses every project's dispatch until next_dispatch_at. The credential
 * fingerprint is a one-way hash that lets a rotated key resume at once; the key
 * itself is never stored.
 */
export const sentimentDispatchState = sqliteTable('sentiment_dispatch_state', {
  id: text('id').primaryKey(),
  blockedReason: text('blocked_reason'),
  blockedAt: text('blocked_at'),
  nextDispatchAt: text('next_dispatch_at'),
  rateLimitStreak: integer('rate_limit_streak').notNull().default(0),
  credentialFingerprint: text('credential_fingerprint'),
  updatedAt: text('updated_at').notNull(),
})

/** AUTOINCREMENT preserves the enablement ordering even when source rows are deleted. */
export const sentimentCompletionReceipts = sqliteTable('sentiment_completion_receipts', {
  sequence: integer('sequence').primaryKey({ autoIncrement: true }),
  projectId: text('project_id').notNull(),
  runId: text('run_id').notNull(),
  completionKey: text('completion_key').notNull(),
  completedAt: text('completed_at').notNull(),
  kind: text('kind').notNull(),
  trigger: text('trigger').notNull(),
  fillOrigin: text('fill_origin'),
}, (table) => [
  uniqueIndex('idx_sentiment_completion_identity').on(table.projectId, table.runId, table.completionKey),
  index('idx_sentiment_completion_project_sequence').on(table.projectId, table.sequence),
  foreignKey({ columns: [table.projectId, table.runId], foreignColumns: [runs.projectId, runs.id] }).onDelete('cascade'),
])

export const sentimentJobs = sqliteTable('sentiment_jobs', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  action: text('action').notNull(),
  origin: text('origin').notNull(),
  enablementEpoch: integer('enablement_epoch').notNull(),
  evaluationDefinitionId: text('evaluation_definition_id').notNull().references(() => sentimentDefinitions.id),
  idempotencyKey: text('idempotency_key').notNull(),
  payloadHash: text('payload_hash').notNull(),
  selection: text('selection', { mode: 'json' }).$type<unknown>().notNull(),
  actor: text('actor').notNull(),
  state: text('state').notNull().default('pending'),
  cancellationReason: text('cancellation_reason'),
  /** Membership counts by dispatch bucket, kept incrementally so a transition never rereads the whole job. */
  pendingItems: integer('pending_items').notNull().default(0),
  runningItems: integer('running_items').notNull().default(0),
  completedItems: integer('completed_items').notNull().default(0),
  failedItems: integer('failed_items').notNull().default(0),
  canceledItems: integer('canceled_items').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_sentiment_jobs_idempotency').on(table.projectId, table.action, table.idempotencyKey),
  uniqueIndex('idx_sentiment_jobs_project_id').on(table.projectId, table.id),
  index('idx_sentiment_jobs_project_created').on(table.projectId, table.createdAt),
])

/** One durable dispatcher identity per answer/subject/evaluator, shared across admissions. */
export const sentimentWorkItems = sqliteTable('sentiment_work_items', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  runId: text('run_id').notNull(),
  snapshotId: text('snapshot_id').notNull(),
  sourceTextHash: text('source_text_hash').notNull(),
  subjectHash: text('subject_hash').notNull(),
  evaluationDefinitionId: text('evaluation_definition_id').notNull().references(() => sentimentDefinitions.id),
  enablementEpoch: integer('enablement_epoch').notNull(),
  input: text('input', { mode: 'json' }).$type<unknown>().notNull(),
  edges: text('edges', { mode: 'json' }).$type<unknown[]>().notNull(),
  status: text('status').notNull().default('pending'),
  leaseOwner: text('lease_owner'),
  leaseExpiresAt: text('lease_expires_at'),
  attemptCount: integer('attempt_count').notNull().default(0),
  /**
   * Attempts excluded from the retry budget: every attempt before the last explicit
   * replay, plus each attempt the provider refused for rate limit or authorization.
   * Lifetime attempt numbers remain monotonic.
   */
  attemptBudgetStart: integer('attempt_budget_start').notNull().default(0),
  /** 0 for automatic admissions, 1 for backfills; automatic work dispatches first. */
  dispatchPriority: integer('dispatch_priority').notNull().default(0),
  nextAttemptAt: text('next_attempt_at'),
  errorCode: text('error_code'),
  cancellationReason: text('cancellation_reason'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_sentiment_work_identity').on(table.projectId, table.snapshotId, table.sourceTextHash, table.subjectHash, table.evaluationDefinitionId),
  uniqueIndex('idx_sentiment_work_project_id').on(table.projectId, table.id),
  index('idx_sentiment_work_dispatch').on(table.status, table.nextAttemptAt, table.leaseExpiresAt),
  index('idx_sentiment_work_run').on(table.projectId, table.runId),
  // Serves the cascade from query_snapshots(run_id, id); without it each deleted snapshot scans this table.
  index('idx_sentiment_work_source').on(table.runId, table.snapshotId),
  // Only leased rows enter the install concurrency count, so history never widens it.
  index('idx_sentiment_work_lease').on(table.leaseExpiresAt).where(sql`lease_owner IS NOT NULL`),
  foreignKey({ columns: [table.projectId, table.runId], foreignColumns: [runs.projectId, runs.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.runId, table.snapshotId], foreignColumns: [querySnapshots.runId, querySnapshots.id] }).onDelete('cascade'),
])

/** Cancellation belongs to the job selection, so later explicit backfills cannot rewrite it. */
export const sentimentJobItems = sqliteTable('sentiment_job_items', {
  projectId: text('project_id').notNull(),
  jobId: text('job_id').notNull(),
  workItemId: text('work_item_id').notNull(),
  enablementEpoch: integer('enablement_epoch').notNull(),
  canceledAt: text('canceled_at'),
  cancellationReason: text('cancellation_reason'),
}, (table) => [
  primaryKey({ columns: [table.jobId, table.workItemId] }),
  index('idx_sentiment_job_items_work').on(table.workItemId),
  foreignKey({ columns: [table.projectId, table.jobId], foreignColumns: [sentimentJobs.projectId, sentimentJobs.id] }).onDelete('cascade'),
  foreignKey({ columns: [table.projectId, table.workItemId], foreignColumns: [sentimentWorkItems.projectId, sentimentWorkItems.id] }).onDelete('cascade'),
])

export const sentimentResults = sqliteTable('sentiment_results', {
  workItemId: text('work_item_id').primaryKey(),
  projectId: text('project_id').notNull(),
  outcome: text('outcome').notNull(),
  result: text('result', { mode: 'json' }).$type<unknown>().notNull(),
  returnedModel: text('returned_model'),
  completedAt: text('completed_at').notNull(),
}, (table) => [
  foreignKey({ columns: [table.projectId, table.workItemId], foreignColumns: [sentimentWorkItems.projectId, sentimentWorkItems.id] }).onDelete('cascade'),
])

export const sentimentAttempts = sqliteTable('sentiment_attempts', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull(),
  workItemId: text('work_item_id').notNull(),
  attemptNumber: integer('attempt_number').notNull(),
  requestedModel: text('requested_model').notNull(),
  returnedModel: text('returned_model'),
  dispatchedAt: text('dispatched_at').notNull(),
  completedAt: text('completed_at'),
  estimatedInputTokens: integer('estimated_input_tokens').notNull().default(0),
  usageStatus: text('usage_status').notNull().default('unknown'),
  usage: text('usage', { mode: 'json' }).$type<{ inputTokens: number; outputTokens: number; costMillicents?: number }>(),
  safeFailure: text('safe_failure'),
}, (table) => [
  uniqueIndex('idx_sentiment_attempt_number').on(table.workItemId, table.attemptNumber),
  index('idx_sentiment_attempt_dispatch').on(table.dispatchedAt),
  foreignKey({ columns: [table.projectId, table.workItemId], foreignColumns: [sentimentWorkItems.projectId, sentimentWorkItems.id] }).onDelete('cascade'),
])

/**
 * One social post a social monitoring run found for a project. `(project_id,
 * platform, external_id)` identifies the post within one project, so a post is
 * stored once per project however many of its runs see it, and two projects can
 * each keep their own copy. Column names follow `SocialMentionResult` in
 * contracts. The composite run key keeps `project_id` and `run_id` a matched
 * pair; the row goes with its run or its project. `matched_query` keeps the
 * search term that found the post. A link to a tracked query is deferred until
 * a caller needs one, and then needs a key that checks the query belongs to the
 * same project.
 *
 * Identity and capture facts are non-null; what a platform may not expose
 * (author, follower count, engagement counts, a title, a community) is null
 * for unknown, never zero. `sentiment` stays null until a judgment is stored.
 */
export const socialMentions = sqliteTable('social_mentions', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  runId: text('run_id').notNull(),
  platform: text('platform').$type<SocialMonitorPlatform>().notNull(),
  /** The platform's own post id. */
  externalId: text('external_id').notNull(),
  externalUrl: text('external_url').notNull(),
  /** The search term that found the post; null for a post found by a domain-only search, never an invented query. */
  matchedQuery: text('matched_query'),
  authorHandle: text('author_handle'),
  authorName: text('author_name'),
  authorFollowers: integer('author_followers'),
  /** The post title where the platform has one (a Reddit submission). */
  contentTitle: text('content_title'),
  /** The post body; empty for a post with only a title. */
  contentText: text('content_text').notNull(),
  /** The project URLs the post links to, as full URLs; `[]` when it links to none. */
  linkedUrls: text('linked_urls', { mode: 'json' }).$type<string[]>().notNull().default([]),
  sentiment: text('sentiment'),
  likes: integer('likes'),
  shares: integer('shares'),
  comments: integer('comments'),
  /** The community the post was made in (a subreddit on Reddit). */
  community: text('community'),
  hashtags: text('hashtags', { mode: 'json' }).$type<string[]>().notNull().default([]),
  /** Platform-specific fields that have no column of their own (a platform's own score). */
  metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  postedAt: text('posted_at').notNull(),
  createdAt: text('created_at').notNull(),
}, (table) => [
  index('idx_social_mentions_run').on(table.runId),
  uniqueIndex('idx_social_mentions_project_platform_external').on(table.projectId, table.platform, table.externalId),
  foreignKey({ columns: [table.projectId, table.runId], foreignColumns: [runs.projectId, runs.id] }).onDelete('cascade'),
])

/**
 * Which social platforms a project has connected, one row per platform and
 * project. SQLite holds connection metadata only: no secret is stored here.
 * Per root AGENTS.md "Authentication Storage", secrets live in
 * `~/.canonry/config.yaml` at two levels: install-level app credentials once
 * per platform, shared by every project (`SocialMonitorConfig` in contracts),
 * and, for platforms that authorize per project, project-level grants keyed by
 * `projectId` (`SocialMonitorProjectGrant` in contracts). These are the same
 * two levels as `GoogleAdsConfigEntry` and its `connections[]` in
 * `packages/canonry/src/config.ts`. `token_expires_at` is not a secret and
 * stays here so reads need no config.
 */
export const socialConnections = sqliteTable('social_connections', {
  id: text('id').primaryKey(),
  platform: text('platform').$type<SocialMonitorPlatform>().notNull(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  tokenExpiresAt: text('token_expires_at'),
  scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull().default([]),
  metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_social_connections_platform_project').on(table.platform, table.projectId),
  index('idx_social_connections_project').on(table.projectId),
])

/**
 * The project's own social posts (`packages/integration-social-stats`), one row
 * per account and post. Credentials live in config.yaml (`socialStats`), never
 * here. Rows name their account, so another account never takes them over, and
 * a disconnect keeps them: the platform gives no past numbers back.
 */
export const socialPosts = sqliteTable('social_posts', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  platform: text('platform').$type<SocialPlatform>().notNull(),
  /** The platform's id for the account that published the post. */
  accountId: text('account_id').notNull(),
  /** The platform's id for the post. */
  postId: text('post_id').notNull(),
  publishedAt: text('published_at').notNull(),
  url: text('url'),
  text: text('text'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_social_posts_unique').on(table.projectId, table.platform, table.accountId, table.postId),
  index('idx_social_posts_published').on(table.projectId, table.publishedAt),
])

/**
 * A post's totals since it went out, as last read on one UTC day. A null count
 * is one the platform did not give, never zero.
 */
export const socialPostReadings = sqliteTable('social_post_readings', {
  socialPostId: text('social_post_id').notNull().references(() => socialPosts.id, { onDelete: 'cascade' }),
  date: text('date').notNull(),
  readAt: text('read_at').notNull(),
  views: integer('views'),
  viewers: integer('viewers'),
  clicks: integer('clicks'),
  reactions: integer('reactions'),
  comments: integer('comments'),
  shares: integer('shares'),
}, (table) => [
  primaryKey({ columns: [table.socialPostId, table.date] }),
])

// Runs keep their public provider/Property source ID across reconnects.
// This private identity binds each attempt to the source that initiated it.
export const webAnalyticsSyncRevisions = sqliteTable('web_analytics_sync_revisions', {
  runId: text('run_id').primaryKey().references(() => runs.id, { onDelete: 'cascade' }),
  revision: text('revision').notNull(),
}, (table) => [
  index('idx_web_analytics_sync_revision').on(table.revision),
])

/**
 * Web analytics providers (Amplitude first; `packages/integration-web-analytics`):
 * aggregate AI-referral counts per connection, day, signal, source and page,
 * in the provider's count unit. Rows record no user, device or event.
 * Connection credentials live in config.yaml (`webAnalytics.connections`),
 * never here. A sync replaces its window's rows; a reconnect to another data
 * source, or a disconnect, deletes that connection's rows only.
 */
export const webAnalyticsAiReferrals = sqliteTable('web_analytics_ai_referrals', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  /** The Property (measurement-plan target stable key) the connection is bound to; '' for the project-wide connection. */
  targetKey: text('target_key').notNull().default(''),
  date: text('date').notNull(),
  signal: text('signal').$type<WebAnalyticsSignal>().notNull(),
  /** The referring host or `utm_source` the provider reported, never a full URL. */
  source: text('source').notNull(),
  engine: text('engine').$type<AiReferralEngine>().notNull(),
  /** The page's bare host, part of the key so one path on two sites stays two pages; '' when the provider reported a path or a bucket. */
  host: text('host').notNull().default(''),
  /** A path without query string or fragment, `(other)` or `(not set)`. */
  landingPage: text('landing_page').notNull(),
  landingPageNormalized: text('landing_page_normalized'),
  count: integer('count').notNull(),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
}, (table) => [
  uniqueIndex('idx_web_analytics_ai_ref_unique').on(table.projectId, table.provider, table.targetKey, table.date, table.signal, table.source, table.host, table.landingPage),
  index('idx_web_analytics_ai_ref_run').on(table.syncRunId),
])

/**
 * Each synced day's site total from a web analytics provider, in the same
 * unit as its AI-referral counts. A stored day is measured: a day with a
 * complete total and no AI-referral row had none. A day without a total was
 * never synced; a day with `ai_complete` false has only a lower bound.
 */
export const webAnalyticsDailyTotals = sqliteTable('web_analytics_daily_totals', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  /** The connection's Property stable key; '' for the project-wide connection. */
  targetKey: text('target_key').notNull().default(''),
  date: text('date').notNull(),
  count: integer('count').notNull(),
  /** False when a provider limit cut the day's AI source list short: its AI count is only a lower bound. */
  aiComplete: integer('ai_complete', { mode: 'boolean' }).notNull().default(true),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
}, (table) => [
  uniqueIndex('idx_web_analytics_daily_totals_unique').on(table.projectId, table.provider, table.targetKey, table.date),
  index('idx_web_analytics_daily_totals_run').on(table.syncRunId),
])

/**
 * Projected full-text search documents backing the `project_search_fts` FTS5
 * virtual table (created and trigger-synced by migration 226).
 *
 * Uses an explicit `INTEGER PRIMARY KEY` (`doc_rowid`) so `VACUUM` never
 * renumbers the external-content FTS5 `content_rowid`, and keeps O(log N)
 * trigger updates/deletes via `UNIQUE(doc_kind, doc_id)`. Holds clean projected
 * fields for project-readable evidence: `snapshot` (Simple and Custom
 * portfolios), `insight`, `research`, `social`, and `review`.
 */
export const projectSearchDocs = sqliteTable('project_search_docs', {
  docRowid: integer('doc_rowid').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  docKind: text('doc_kind').notNull(),
  docId: text('doc_id').notNull(),
  // Normalized lowercase provider for snapshot/insight/research docs so
  // `?provider=` filters run inside SQL before BM25 sorting or snippet extraction.
  provider: text('provider').notNull().default(''),
  // Populated only for snapshots inheriting `query_text` from `queries.query`
  // so `queries_search_au` updates them without referencing `query_snapshots`.
  queryId: text('query_id'),
  queryText: text('query_text').notNull().default(''),
  titleText: text('title_text').notNull().default(''),
  bodyText: text('body_text').notNull().default(''),
  citedDomains: text('cited_domains').notNull().default(''),
  citedUrls: text('cited_urls').notNull().default(''),
  searchQueries: text('search_queries').notNull().default(''),
  recommendation: text('recommendation').notNull().default(''),
  cause: text('cause').notNull().default(''),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_project_search_docs_kind_id').on(table.docKind, table.docId),
  index('idx_project_search_docs_project_created').on(table.projectId, table.createdAt),
  index('idx_project_search_docs_project_provider').on(table.projectId, table.provider),
  index('idx_project_search_docs_query_id').on(table.queryId).where(sql`query_id IS NOT NULL`),
])

/**
 * Administrator-only projected full-text search documents backing the
 * `agent_search_fts` FTS5 virtual table (migration 226). Kept strictly
 * separate from `project_search_docs` so Aero memory notes (`memory`) and
 * active/archived transcripts (`session` / `conversation`) are never exposed
 * through project-wide `/search`.
 */
export const agentSearchDocs = sqliteTable('agent_search_docs', {
  docRowid: integer('doc_rowid').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  docKind: text('doc_kind').notNull(),
  docId: text('doc_id').notNull(),
  titleText: text('title_text').notNull().default(''),
  bodyText: text('body_text').notNull().default(''),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_agent_search_docs_kind_id').on(table.docKind, table.docId),
  index('idx_agent_search_docs_project_updated').on(table.projectId, table.updatedAt),
])

export { seoProfiles, seoJobs, seoTasks, seoBudgets } from './seo-schema.js'

/** Staged Webflow create attempts. Hashes represent CMS destination identities, not credentials. */
export const webflowDraftCreateAttempts = sqliteTable('webflow_draft_create_attempts', {
  destination: text('destination').notNull(),
  referenceHash: text('reference_hash').notNull(),
  slugHash: text('slug_hash').notNull(),
  itemId: text('item_id'),
}, table => [
  primaryKey({ columns: [table.destination, table.referenceHash] }),
  uniqueIndex('idx_webflow_draft_pending_slug').on(table.destination, table.slugHash).where(sql`${table.itemId} IS NULL`),
])

/**
 * Who owns a cited social channel, community, profile or post, as the operator
 * recorded it. `pattern` is a lowercase `host/path` with no scheme (contracts
 * `normalizeSourceOwnerPattern`) and covers that link and every path under it.
 * A pattern for one link keeps the case of the link's query, such as a YouTube
 * video id; version 7.141.0 stored those in lowercase, and such a row still
 * covers its link.
 * `competitor_domain` is a tracked competitor's domain, kept as text so a
 * competitor that is removed and added again keeps its sources. While that
 * competitor is not tracked the row is stale: on record, deciding nothing.
 */
export const sourceOwners = sqliteTable('source_owners', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  pattern: text('pattern').notNull(),
  owner: text('owner').notNull(),
  competitorDomain: text('competitor_domain'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  uniqueIndex('idx_source_owners_project_pattern').on(table.projectId, table.pattern),
])

/**
 * What a platform's public record says about one cited link: today a YouTube
 * video's title and channel, which no stored answer carries. One row per
 * project and canonical link. `status` is `found` or `unavailable` (the
 * platform has no public record); a failed request stores nothing.
 */
export const citedSourceDetails = sqliteTable('cited_source_details', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  platform: text('platform').notNull(),
  status: text('status').notNull(),
  title: text('title'),
  accountKey: text('account_key'),
  accountName: text('account_name'),
  httpStatus: integer('http_status'),
  fetchedAt: text('fetched_at').notNull(),
}, (table) => [
  uniqueIndex('idx_cited_source_details_project_url').on(table.projectId, table.url),
])

/**
 * Operator team notes anchored to a calendar date (`YYYY-MM-DD`). Internal by
 * default (`client_visible = 0`); embed surfaces always force `client_visible = 1`.
 */
export const projectNotes = sqliteTable('project_notes', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  occurredOn: text('occurred_on').notNull(),
  body: text('body').notNull(),
  clientVisible: integer('client_visible', { mode: 'boolean' }).notNull().default(false),
  authorId: text('author_id'),
  authorName: text('author_name').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
}, (table) => [
  index('idx_project_notes_project_occurred').on(table.projectId, table.occurredOn, table.createdAt),
])

/**
 * Per-page GA4 metrics (`pagePath` x sessions, activeUsers, screenPageViews,
 * userEngagementDuration), one window snapshot per overview window. GA4's own
 * TOTAL row lives here and is never summed from ga_page_metrics rows.
 */
export const gaPageWindows = sqliteTable('ga_page_windows', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  propertyId: text('property_id').notNull(),
  windowKey: text('window_key').$type<GaOverviewWindow>().notNull(),
  periodStart: text('period_start').notNull(),
  periodEnd: text('period_end').notNull(),
  timeZone: text('time_zone'),
  reportDefinition: text('report_definition'),
  totalSessions: integer('total_sessions').notNull().default(0),
  totalActiveUsers: integer('total_active_users').notNull().default(0),
  totalViews: integer('total_views').notNull().default(0),
  totalEngagementSeconds: real('total_engagement_seconds').notNull().default(0),
  reportRowCount: integer('report_row_count').notNull().default(0),
  rowsCapped: integer('rows_capped', { mode: 'boolean' }).notNull().default(false),
  subjectToThresholding: integer('subject_to_thresholding', { mode: 'boolean' }).notNull().default(false),
  dataLossFromOtherRow: integer('data_loss_from_other_row', { mode: 'boolean' }).notNull().default(false),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_ga_page_windows_project_window').on(table.projectId, table.windowKey),
  index('idx_ga_page_windows_run').on(table.syncRunId),
  check('chk_ga_page_windows_window', sql`${table.windowKey} IN ('7d', '30d', '90d', '180d')`),
  check('chk_ga_page_windows_counts', sql`${table.totalSessions} >= 0 AND ${table.totalActiveUsers} >= 0 AND ${table.totalViews} >= 0 AND ${table.totalEngagementSeconds} >= 0 AND ${table.reportRowCount} >= 0`),
])

/** Raw GA4 `pagePath` metrics (never normalized or merged) for one window above. */
export const gaPageMetrics = sqliteTable('ga_page_metrics', {
  id: text('id').primaryKey(),
  projectId: text('project_id').notNull().references(() => projects.id, { onDelete: 'cascade' }),
  windowKey: text('window_key').$type<GaOverviewWindow>().notNull(),
  pagePath: text('page_path').notNull(),
  sessions: integer('sessions').notNull().default(0),
  activeUsers: integer('active_users').notNull().default(0),
  views: integer('views').notNull().default(0),
  engagementSeconds: real('engagement_seconds').notNull().default(0),
  syncedAt: text('synced_at').notNull(),
  syncRunId: text('sync_run_id').references(() => runs.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
}, (table) => [
  uniqueIndex('idx_ga_page_metrics_grain').on(table.projectId, table.windowKey, table.pagePath),
  index('idx_ga_page_metrics_order').on(table.projectId, table.windowKey, table.views),
  index('idx_ga_page_metrics_run').on(table.syncRunId),
  check('chk_ga_page_metrics_window', sql`${table.windowKey} IN ('7d', '30d', '90d', '180d')`),
  check('chk_ga_page_metrics_counts', sql`${table.sessions} >= 0 AND ${table.activeUsers} >= 0 AND ${table.views} >= 0 AND ${table.engagementSeconds} >= 0`),
])

/** Common Crawl domain ranks and derived 0..100 authority scores. */
export const backlinkDomainRanks = sqliteTable('backlink_domain_ranks', {
  domain: text('domain').notNull(),
  releaseId: text('release_id').notNull(),
  rank: integer('rank'),
  harmonicCentrality: real('harmonic_centrality'),
  domainAuthority: integer('domain_authority'),
  fetchedAt: text('fetched_at').notNull(),
}, (table) => [
  primaryKey({ columns: [table.domain, table.releaseId] }),
  index('idx_backlink_domain_ranks_release').on(table.releaseId),
])
