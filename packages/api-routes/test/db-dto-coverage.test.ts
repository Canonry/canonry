import { describe, expect, it } from 'vitest'
import { getTableColumns, is, Table } from 'drizzle-orm'
import { z } from 'zod'
import * as dbSchema from '@canonry/canonry-db'
import {
  webflowSnapshotSchema,
  webflowSnapshotObservationSchema,
  adsAdDtoSchema,
  adsAdGroupDtoSchema,
  adsCampaignDtoSchema,
  adsConnectionStatusDtoSchema,
  adsInsightRowDtoSchema,
  adsActivationGrantDtoSchema,
  adsOperationDtoSchema,
  adsOperationStepDtoSchema,
  backlinkDomainDtoSchema,
  backlinkSummaryDtoSchema,
  bingConnectionDtoSchema,
  bingCoverageSnapshotDtoSchema,
  bingKeywordStatsDtoSchema,
  bingTrafficDayDtoSchema,
  bingCrawlStatsDayDtoSchema,
  bingSitemapDtoSchema,
  engineSitemapDtoSchema,
  bingSiteSnapshotDtoSchema,
  bingKeywordWeekDtoSchema,
  bingUrlInspectionDtoSchema,
  indexNowSubmissionDtoSchema,
  ccReleaseSyncDtoSchema,
  competitorDtoSchema,
  contentTargetDismissalDtoSchema,
  discoveryProbeDtoSchema,
  discoverySessionDtoSchema,
  researchRunQuerySchema,
  researchRunSummarySchema,
  seoProfileSchema,
  sourceOwnerDtoSchema,
  seoRunSchema,
  seoTaskSchema,
  ga4AiReferralDtoSchema,
  ga4ConnectionDtoSchema,
  gaAcquisitionRowSchema,
  ga4SocialReferralDtoSchema,
  ga4TrafficSnapshotDtoSchema,
  ga4TrafficSummaryDtoSchema,
  gbpLocationDtoSchema,
  gbpDailyMetricDtoSchema,
  gbpKeywordImpressionDtoSchema,
  gbpPlaceActionDtoSchema,
  gbpLodgingDtoSchema,
  gbpAttributesDtoSchema,
  gbpPlaceDetailsDtoSchema,
  gbpReviewDtoSchema,
  googleConnectionDtoSchema,
  googleAdsConnectionMetadataDtoSchema,
  googleAdsRawSnapshotMetadataDtoSchema,
  gscCoverageSnapshotDtoSchema,
  gscSearchDataDtoSchema,
  gscUrlInspectionDtoSchema,
  notificationDtoSchema,
  projectDtoSchema,
  providerBatchSummaryDtoSchema,
  providerConnectionLastTestDtoSchema,
  queryDtoSchema,
  queryTopicDtoSchema,
  querySnapshotDtoSchema,
  recommendationExplanationDtoSchema,
  recommendationBriefDtoSchema,
  domainClassificationDtoSchema,
  runDtoSchema,
  runFillDtoSchema,
  scheduleDtoSchema,
  siteAuditScoreSchema,
  siteAuditPageSchema,
  siteCrawlEdgeSchema,
  siteCrawlGraphEdgeSchema,
  siteCrawlGraphLayoutSchema,
  siteCrawlGraphNodeSchema,
  siteCrawlPageSchema,
  siteCrawlSummarySchema,
  trafficSourceDtoSchema,
  trafficSampleDtoSchema,
  journeyEventDtoSchema,
  journeyVisitDtoSchema,
  journeyVisitorDtoSchema,
  agentJourneyEventSchema,
  conversionTrackingContractSchema,
  gtmConnectionMetadataDtoSchema,
  gtmRawSnapshotMetadataDtoSchema,
  userDtoSchema, userInvitationDtoSchema,
  measurementQuerySetSchema,
  measurementQueryTemplateSchema,
} from '@canonry/canonry-contracts'

/**
 * Dynamic DB ↔ DTO coverage check.
 *
 * Auto-discovers every `sqliteTable` exported from `@canonry/canonry-db` and
 * requires each one to be classified in the `COVERAGE` map below:
 *
 *   - `kind: 'dto'`         → the table is exposed via a Zod DTO. The check
 *                             then asserts every DB column either appears on
 *                             the DTO's shape OR is listed in `internal`
 *                             with a one-line reason.
 *   - `kind: 'internal-only'` → the table is intentionally not exposed via
 *                               any public DTO (write-only audit trail,
 *                               auth secrets, internal aggregates, etc.).
 *                               No column check runs.
 *
 * Adding a new table → the "every table has a classification" assertion
 * fails until the author picks one of the two kinds. Adding a new column
 * to a `kind: 'dto'` table → the column coverage check fails until the
 * author either exposes it on the DTO (in `@canonry/canonry-contracts`) or
 * lists it in `internal` with a justification.
 *
 * Why dynamic: the previous static version (#572) listed `{table, dto,
 * internal}` triples manually. A new table just-existed, never went into
 * the registry, and the test silently passed. The dynamic version starts
 * from "every table the schema exports" and forces a conscious decision.
 *
 * What this catches that other tests don't:
 *   - "Schema added a new table, nobody asked whether it should have a
 *      public DTO." → fails the classification check.
 *   - "Schema added a column to a covered table, nobody updated the DTO."
 *      → fails the column coverage check.
 *
 * What other tests cover:
 *   - TypeScript itself — formatX functions returning a DTO must list
 *     every field; an extra field not on the DTO is a type error.
 *
 * TypeScript checks formatter-vs-DTO types. This test checks schema-vs-DTO
 * drift for all tables and ensures every table is consciously classified.
 */

type CoverageEntry =
  | {
      kind: 'dto'
      dto: z.ZodType
      /** DB column property → one-line reason it's not on the DTO. */
      internal: Record<string, string>
    }
  | {
      kind: 'internal-only'
      /** One-line reason this table has no public DTO surface. */
      reason: string
    }

const scheduleCoverage: CoverageEntry = {
  kind: 'dto',
  dto: scheduleDtoSchema,
  internal: {
    lastRefreshReservedAt: 'The scheduler compares this with lastRunAt to detect a legacy dispatch after rollback.',
    integrationEnabled: 'Exposed as enabled for new integration kinds so older schedulers cannot run them as answer sweeps.',
    calendarDispatch: 'Private scheduler stamp for calendar admission or cron replay detection.',
    enabledAt: 'When the schedule last turned on; the SEO refresh doctor check grades only that enabled period, so time spent disabled is never overdue.',
    siteAuditChecks: 'Exposed as `siteAudit` on the schedule DTO, with the defaults filled in (null for kinds other than site-audit).',
  },
}

const COVERAGE: Record<string, CoverageEntry> = {
  seoProfiles: {
    kind: 'dto',
    dto: seoProfileSchema,
    internal: {
      projectId: 'Implied by the project-scoped profile route.',
      input: 'Validated profile fields are flattened into SeoProfile rather than returned as a storage envelope.',
    },
  },
  seoJobs: {
    kind: 'dto',
    dto: seoRunSchema,
    internal: {
      projectKey: 'Retained project identity for durable receipts after project deletion; deleted sidecars are hidden from customer reads.',
      runId: 'Nullable Activity link; the public SEO run id is the same id while that link exists.',
      profile: 'Frozen inputs supply capabilities, scope and locale fields; the raw stored profile envelope is private.',
      scopeSnapshot: 'Frozen Advanced plan assignments and targets used to validate lineage; not a raw customer DTO.',
      requestHash: 'Internal idempotency binding to the accepted refresh intent.',
      idempotencyKey: 'Internal write receipt key; never part of saved evidence output.',
      principalId: 'Internal originating identity for receipt replay authorization.',
      connectionId: 'Frozen dispatch binding; current connection choices are exposed through SeoContext.',
      accountKey: 'Private provider funding fingerprint shared by connection aliases.',
      buckets: 'Private reservation periods and monetary limits; never included in customer DTOs.',
    },
  },
  seoTasks: {
    kind: 'dto',
    dto: seoTaskSchema,
    internal: {
      jobId: 'Implied by the run detail containing the task.',
      request: 'Projects capability, target and, for market rankings, the search text and location label; the frozen provider request is not exposed as raw storage.',
      leaseOwner: 'Private dispatch ownership token.',
      leaseUntil: 'Internal crash recovery deadline.',
      catalogRevision: 'Private pricing catalog identity for admission and dispatch validation.',
      collectionOutcome: 'Distinguishes collected evidence from later financial reconciliation; public status is projected.',
      reservedMicros: 'Private operating cost hold; available only in the explicitly host-operator task DTO.',
      actualMicros: 'Private operating cost settlement; available only in the explicitly host-operator task DTO.',
      receipts: 'Public task exposes only remoteTaskId; full financial receipts require host operator authority.',
      results: 'Normalized evidence is projected through paginated capability DTOs and bounded run detail.',
      reconciliation: 'Private operator verification note and settlement receipt.',
      startedAt: 'Internal per-task dispatch time; parent run exposes lifecycle timestamps.',
      finishedAt: 'Internal per-task completion time; parent run exposes lifecycle timestamps.',
      retryOf: 'Links a retry to the first attempt it replaces; the public task shows only the attempt that counts, flagged `retried`.',
    },
  },
  seoBudgets: {
    kind: 'internal-only',
    reason: 'Private atomic account/project reservation and settlement counters; no customer or operator budget DTO exposes raw rows.',
  },
  reviewWebhookDeliveries: {kind:'internal-only',reason:'Immutable per-destination review-event payload and delivery debt; internal acknowledgement/retry records, never a public review DTO.'},
  sentimentDefinitions: {
    kind: 'internal-only',
    reason: 'Immutable evaluator JSON is exposed only through validated, project-scoped sentiment DTOs; hashes and storage columns remain private.',
  },
  sentimentSettings: {
    kind: 'internal-only',
    reason: 'Settings are projected into the readiness/access DTO; the stored configuration and sequence bookkeeping are not raw API rows.',
  },
  sentimentCompletionReceipts: {
    kind: 'internal-only',
    reason: 'Internal durable source-completion ordering used for admission and enablement reconciliation.',
  },
  sentimentJobs: {
    kind: 'internal-only',
    reason: 'Job rows are projected into SentimentJob with computed counts and attempts; payload hashes, idempotency keys and actor internals remain private.',
  },
  sentimentWorkItems: {
    kind: 'internal-only',
    reason: 'Frozen classifier inputs, leases and retry scheduling are internal; public evidence projects validated subject/context and outcome fields.',
  },
  sentimentJobItems: {
    kind: 'internal-only',
    reason: 'Internal many-job assessment membership and immutable cancellation provenance; no raw join DTO.',
  },
  sentimentResults: {
    kind: 'internal-only',
    reason: 'Results are projected into evidence and aggregate DTOs after project/selection binding; no raw result rows.',
  },
  sentimentAttempts: {
    kind: 'internal-only',
    reason: 'Attempt rows are projected into safe attempt receipts; request reservation and internal failure storage are not raw DTOs.',
  },
  sentimentDispatchState: {
    kind: 'internal-only',
    reason: 'Install-wide dispatch pause after a provider rate limit or credential refusal; the service projects only its reason into readiness, and the one-way credential fingerprint never leaves storage.',
  },
  runtimeLogs: {
    kind: 'internal-only',
    reason: 'Storage rows are projected into OperationalLogEntryDto; sequence, raw storage columns, and byte accounting never leave the log store.',
  },
  webflowSnapshotRuns: {
    kind: 'dto',
    dto: webflowSnapshotSchema,
    internal: {
      connectionCreatedAt: 'Binds observations to the same connection generation.',
      resolvedHost: 'The snapshot host resolves to this value when the caller omitted the host.',
      resumeKey: 'Only an authorized writer receives a resume cursor in the sync response.',
      leaseOwner: 'Internal sync lease identity.',
      leaseUntil: 'Lease expiry controls concurrent requests.',
      nextCursor: 'Continuation into the live inventory, never a stored-read cursor.',
      updatedAt: 'Checkpoint time for lease recovery.',
      retryAt: 'Returned in the sync response envelope.',
      projectSignals: 'Returned separately by the context read with the selected date window.',
      analysisRevision: 'Internal ingestion fingerprint for previously saved integrations.',
      analysisSourceChanged: 'Projected into analysisCoverage and analysisWarning.',
    },
  },
  webflowSnapshotObservations: {
    kind: 'dto',
    dto: webflowSnapshotObservationSchema,
    internal: {
      snapshotId: 'Parent snapshot is returned once in the context envelope.',
      observation: 'Stored JSON projected into the selected public evidence sections and signal window.',
    },
  },
  socialMentions: {
    kind: 'internal-only',
    reason: 'Social monitoring storage only; its public DTO arrives with the social monitoring API (#98).',
  },
  socialConnections: {
    kind: 'internal-only',
    reason: 'Social connection metadata only (secrets live in config.yaml); its public DTO arrives with the social monitoring API (#98).',
  },
  webAnalyticsSyncRevisions: {
    kind: 'internal-only',
    reason: 'The private connection revision scopes web analytics sync history. Status exposes only the current run.',
  },
  webAnalyticsAiReferrals: {
    kind: 'internal-only',
    reason: 'Aggregate web analytics AI-referral counts; read only as server-computed totals, engines, sources, days and landing pages through the /web-analytics/ai-referrals response, never as raw rows.',
  },
  webAnalyticsDailyTotals: {
    kind: 'internal-only',
    reason: 'Each synced day\'s web analytics site total; it marks the day measured and is the AI share denominator in the /web-analytics/ai-referrals response, never a raw row DTO.',
  },
  socialPosts: {
    kind: 'internal-only',
    reason: 'The project\'s own social posts; read through the /social-stats/posts response, joined with their readings, never as raw rows.',
  },
  socialPostReadings: {
    kind: 'internal-only',
    reason: 'One reading of a post\'s totals per UTC day; returned as the post\'s latest reading and history by /social-stats/posts, never as raw rows.',
  },
  runtimeLogMetadata: {
    kind: 'internal-only',
    reason: 'Private cursor namespace and sequence accounting; only explicit retention/loss metadata is returned by the log store.',
  },
  // ─── Tables with a public DTO ──────────────────────────────────────────
  projects: {
    kind: 'dto',
    dto: projectDtoSchema,
    internal: {
      icpDescription: 'Aero analyst context; not exposed on the public project DTO.',
      socialPlatforms: 'Social monitoring storage only; no API reads or writes it until the social monitoring API (#98).',
    },
  },
  queries: {
    kind: 'dto',
    dto: queryDtoSchema,
    internal: {
      projectId: 'Implied by the route scope (/projects/:name/queries).',
      provenance: 'Discovery provenance tag; internal bookkeeping.',
    },
  },
  competitors: {
    kind: 'dto',
    dto: competitorDtoSchema,
    internal: {
      projectId: 'Implied by the route scope (/projects/:name/competitors).',
      provenance: 'Discovery provenance tag; internal bookkeeping.',
    },
  },
  queryTopics: {
    kind: 'dto',
    dto: queryTopicDtoSchema,
    internal: {
      projectId: 'Implied by the route scope (/projects/:name/topics).',
      nameKey: 'Uniqueness key derived from `name` (case and spacing ignored); `name` is the field readers use.',
    },
  },
  queryTopicMembers: {
    kind: 'internal-only',
    reason: 'Which topic each query belongs to, keyed by normalized query text so a query removed and added again keeps its topic. Surfaced as each topic\'s `queries` (and the list\'s `unassigned`) on GET /projects/:name/topics, and as the rows of visibility-stats `byTopic`; a member whose query is not tracked now is dormant and shown nowhere.',
  },
  marketCompetitorNames: {
    kind: 'dto',
    dto: competitorDtoSchema,
    internal: {
      projectId: 'Implied by the route scope (/projects/:name/competitors/:domain/aliases/block).',
      updatedAt: 'Write bookkeeping; the block routes return the names, not when they last changed.',
    },
  },
  runs: {
    kind: 'dto',
    dto: runDtoSchema,
    internal: {
      providerDispatchModes: 'Exposed as `dispatchModes` on the run DTO ({} when null).',
      citationOwnership: 'Internal dispatch inputs for scoring delayed answers. The DTO exposes the resulting citation state.',
      pendingProviderErrors: 'Sync-provider errors held while finalization waits on a provider batch; folded into `error` at finalize.',
      providerFailures: 'Exposed as `providerFailures` on the run detail while the run is queued or running; a finished run reports them in `error`.',
      plannedAnswers: 'Exposed as `plannedAnswers` on the run detail once a sweep records it, and as `progress.answersPlanned` on the setup read.',
    },
  },
  runFills: {
    kind: 'dto',
    dto: runFillDtoSchema,
    internal: {},
  },
  providerBatches: {
    kind: 'dto',
    dto: providerBatchSummaryDtoSchema,
    internal: {
      projectId: 'Implied by the run the batch belongs to.',
      runId: 'Implied by the run detail that lists it.',
      fillId: 'Reserved for batch-dispatched fills; fills read through run_fills.',
      providerBatchId: 'The provider\'s own batch id; an operational handle for the poller, not user data.',
      quotaScope: 'Stored daily-quota reservation, released by the poller.',
      quotaPeriod: 'Stored daily-quota reservation, released by the poller.',
      quotaReserved: 'Stored daily-quota reservation, released by the poller.',
      quotaReleased: 'Guards against a double release on re-ingest.',
      cancelRequestedAt: 'Poller bookkeeping for a deadline cancel.',
      ingestedAt: 'Poller bookkeeping; ingestion progress is ingestedCount/status.',
      resultsExpireAt: 'When the provider deletes results; poller bookkeeping.',
      createdAt: 'Row insert time; the run detail orders by it.',
      updatedAt: 'Row bookkeeping.',
    },
  },
  providerBatchRequests: {
    kind: 'internal-only',
    reason: 'Maps each batch line\'s custom_id to its slot for ingest; answers surface as query snapshots.',
  },
  providerConnectionTests: {
    kind: 'dto',
    dto: providerConnectionLastTestDtoSchema,
    internal: {
      provider: 'The row key; the result is returned as lastTest on that provider connection, not as a row of its own.',
      fingerprint: 'Keyed hash of the registration the test checked; it only decides whether the row still describes the active settings and never leaves the server.',
    },
  },
  querySnapshots: {
    kind: 'dto',
    dto: querySnapshotDtoSchema,
    internal: {
      rescoredOwnership: 'Preserves the attribution behind a backfilled citation. The DTO carries the resulting state.',
      queryText: 'Renamed to `query` on the DTO (self-describing when queries row is deleted).',
      measurementExecutionId: 'Plan-run attribution; read through the measurement report, not the snapshot DTO.',
      screenshotPath: 'Debug-only artifact path; not surfaced on the snapshot DTO.',
      rawResponse: 'Raw provider payload; exposed via a separate endpoint, not the snapshot DTO.',
      providerBatchId: 'Links the answer to its provider_batches row; the run detail lists the batches.',
      answerEvidence: 'Serialized as the public `evidence` field, only for answers that recorded evidence.',
      wrongSubjectTargetKeys: 'Advanced per-Property sentiment verdicts; read through the measurement report, where each Property\'s answer evidence carries `mentionIdentity`, and listed as stored on each results export record.',
    },
  },
  scheduledRefreshes: { kind: 'internal-only', reason: 'The scheduler retains one dispatch receipt per integration. Each integration exposes its own run history.' },
  schedules: scheduleCoverage,
  integrationSchedules: scheduleCoverage,
  siteAuditSnapshots: {
    kind: 'dto',
    dto: siteAuditScoreSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope (/projects/:name/technical-aeo).',
      factorAverages: 'Exposed as `factors` on the score DTO.',
      createdAt: 'Row insert timestamp; the audit time is surfaced as auditedAt.',
    },
  },
  siteAuditPages: {
    kind: 'dto',
    dto: siteAuditPageSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope (/projects/:name/technical-aeo/pages).',
      runId: 'Internal join key — the latest surfaceable run is resolved server-side.',
      createdAt: 'Row insert timestamp.',
    },
  },
  siteCrawlSnapshots: {
    kind: 'dto',
    dto: siteCrawlSummarySchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the project-scoped route.',
      attemptId: 'Exact detail attempt; retained to scope graph reads.',
      pageBudget: 'Preserved inside effectiveOptions or runtime defaults, not a separate response field.',
      edgeBudget: 'Preserved inside effectiveOptions or runtime defaults, not a separate response field.',
      maxDepth: 'Preserved inside effectiveOptions or runtime defaults, not a separate response field.',
      checkDeadLinks: 'Represented by the discriminated deadLinks state.',
      pagesDiscovered: 'Nested in counts.',
      pagesFetched: 'Nested in counts.',
      pagesEligible: 'Nested in counts.',
      pagesErrored: 'Diagnostic count not surfaced in the graph summary.',
      edgesDiscovered: 'Nested in counts as edges.',
      findingsCount: 'Nested in counts as findings.',
      issueEvidence: 'Retained cross-page groups are projected through the bounded /technical-aeo/issues and /issues/:issueId/pages DTOs; the raw envelope is not part of the crawl summary.',
      deadLinkState: 'Represented by the discriminated deadLinks state.',
      deadLinksChecked: 'Represented by the discriminated deadLinks state.',
      deadLinksFound: 'Represented by the discriminated deadLinks state.',
      deadLinksUnverified: 'Represented by the discriminated deadLinks state.',
      templateDetection: 'Surfaced as templateDetection on every link-bearing response (graph, internal-links, neighbors), not on the crawl summary.',
      linkPlacementRulesetVersion: 'Which rule classified the links is reported as templateDetection on the link-bearing responses; the raw ruleset version is crawl-engine provenance.',
      createdAt: 'Storage timestamp; the summary represents the selected run.',
      updatedAt: 'Storage timestamp; the summary represents the selected run.',
    },
  },
  siteCrawlPages: {
    kind: 'dto',
    dto: siteCrawlPageSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the project-scoped route.',
      runId: 'Selected server-side.',
      attemptId: 'Selected server-side.',
      discoveryProvenance: 'Detailed provenance is retained for diagnostics, not this list row.',
      sitemapMetadata: 'Raw sitemap metadata is not needed by the inventory list.',
      fetchedAt: 'Fetch timestamp is diagnostic evidence.',
      contentType: 'Raw response metadata is diagnostic evidence.',
      redirectChain: 'Detailed redirect evidence is retrieved from the stored crawl only when needed.',
      directives: 'Raw directives are compacted into indexability state/reasons.',
      canonicalNodeKey: 'Internal deterministic join key.',
      auditFields: 'Raw audit payload is not included in a bounded inventory row.',
      createdAt: 'Storage timestamp.',
      updatedAt: 'Storage timestamp.',
    },
  },
  siteCrawlEdges: {
    kind: 'dto',
    dto: siteCrawlEdgeSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the project-scoped route.',
      runId: 'Selected server-side.',
      attemptId: 'Selected server-side.',
      placementNavigationOccurrences: 'Nested in placementOccurrences.',
      placementContentOccurrences: 'Nested in placementOccurrences.',
      placementUnknownOccurrences: 'Nested in placementOccurrences.',
      createdAt: 'Storage timestamp.',
      updatedAt: 'Storage timestamp.',
    },
  },
  siteCrawlGraphLayouts: {
    kind: 'dto',
    dto: siteCrawlGraphLayoutSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the project-scoped route.',
      runId: 'Selected server-side with the crawl snapshot.',
      attemptId: 'Internal join key for the exact crawl attempt.',
      layoutVersion: 'Serialized as `version` when the layout is ready.',
      failureCode: 'Translated to the unavailable layout reason by the graph response.',
      totalNodes: 'Surfaced on the enclosing graph response, not the layout DTO.',
      totalEdges: 'Surfaced on the enclosing graph response, not the layout DTO.',
      totalTemplateEdges: 'Surfaced on the enclosing graph response as totalTemplateEdges, not the layout DTO.',
      nodeCount: 'Persisted sample bookkeeping; the response returns its node rows.',
      edgeCount: 'Persisted sample bookkeeping; the response returns its edge rows.',
      createdAt: 'Serialized as `computedAt` when the layout is ready.',
      updatedAt: 'Storage timestamp.',
    },
  },
  siteCrawlGraphNodes: {
    kind: 'dto',
    dto: siteCrawlGraphNodeSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the project-scoped route.',
      runId: 'Selected server-side with the crawl snapshot.',
      attemptId: 'Internal join key for the exact crawl attempt.',
      sampleRank: 'Deterministic bounded-read ordering; not a page attribute.',
      createdAt: 'Storage timestamp.',
    },
  },
  siteCrawlGraphEdges: {
    kind: 'dto',
    dto: siteCrawlGraphEdgeSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the project-scoped route.',
      runId: 'Selected server-side with the crawl snapshot.',
      attemptId: 'Internal join key for the exact crawl attempt.',
      sampleRank: 'Deterministic bounded-read ordering; not a link attribute.',
      createdAt: 'Storage timestamp.',
    },
  },
  notifications: {
    kind: 'dto',
    dto: notificationDtoSchema,
    internal: {
      config: 'JSON column; expanded into url/events/source/etc by formatNotification.',
    },
  },
  googleConnections: {
    kind: 'dto',
    dto: googleConnectionDtoSchema,
    internal: {
      createdByProjectId: 'Ownership marker for cross-project takeover defense; enforced by the OAuth callback and DELETE route, not exposed on the public DTO.',
    },
  },
  googleAdsConnections: {
    kind: 'dto',
    dto: googleAdsConnectionMetadataDtoSchema,
    internal: {
      selectionGeneration: 'Internal monotonic CAS token that invalidates in-flight syncs after every selection or OAuth reconnect.',
      selectedLoginCustomerId: 'Nested under the public connection selection object.',
      selectedCustomerId: 'Nested under the public connection selection object.',
      selectedCustomerName: 'Safe discovery cache used to format status; exposed through the selected-customer DTO, not connection metadata.',
      selectedCustomerCurrencyCode: 'Safe discovery cache used to format status; exposed through the selected-customer DTO, not connection metadata.',
      selectedCustomerTimeZone: 'Safe discovery cache used to format status; exposed through the selected-customer DTO, not connection metadata.',
      selectedCustomerStatus: 'Safe discovery cache used to format status; exposed through the selected-customer DTO, not connection metadata.',
      lastCustomerSnapshotId: 'Internal exact stored-evidence anchor for the current selection generation.',
      lastInventorySnapshotId: 'Internal exact stored-evidence anchor for the current selection generation.',
      lastMetricsSnapshotId: 'Internal exact stored-evidence anchor for the current selection generation.',
    },
  },
  gtmConnections: {
    kind: 'dto',
    dto: gtmConnectionMetadataDtoSchema,
    internal: {
      selectionGeneration: 'Internal monotonic CAS token that invalidates in-flight syncs after every selection or OAuth reconnect.',
      selectedAccountId: 'Nested under the public connection selection object.',
      selectedAccountName: 'Safe discovery cache used to format status, not connection metadata.',
      selectedContainerId: 'Nested under the public connection selection object.',
      selectedContainerName: 'Safe discovery cache used to format status, not connection metadata.',
      selectedContainerPublicId: 'Safe discovery cache used to format status, not connection metadata.',
      selectedWorkspaceId: 'Nested under the public connection selection object.',
      selectedWorkspaceName: 'Safe discovery cache used to format status, not connection metadata.',
      lastSnapshotId: 'Internal exact stored-evidence anchor for the current selection generation.',
    },
  },
  conversionTrackingContracts: {
    kind: 'dto',
    dto: conversionTrackingContractSchema,
    internal: {},
  },
  googleAdsRawSnapshots: {
    kind: 'dto',
    dto: googleAdsRawSnapshotMetadataDtoSchema,
    internal: {
      payload: 'Returned beside metadata in the typed stored-snapshot envelope, not inside metadata.',
    },
  },
  gtmRawSnapshots: {
    kind: 'dto',
    dto: gtmRawSnapshotMetadataDtoSchema,
    internal: {
      payload: 'Returned beside metadata in the typed stored-snapshot envelope, not inside metadata.',
    },
  },
  gbpLocations: {
    kind: 'dto',
    dto: gbpLocationDtoSchema,
    internal: {
      reviewsAccess: 'Served per location on GET /gbp/reviews (locations[].reviewsAccess), next to the reviews it governs.',
      reviewsAccessReason: 'Served per location on GET /gbp/reviews (locations[].reviewsAccessReason).',
      reviewsCheckedAt: 'Served per location on GET /gbp/reviews (locations[].reviewsCheckedAt).',
    },
  },
  gbpDailyMetrics: {
    kind: 'dto',
    dto: gbpDailyMetricDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal join key.',
    },
  },
  gbpKeywordImpressions: {
    kind: 'dto',
    dto: gbpKeywordImpressionDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal join key.',
    },
  },
  adsConnections: {
    kind: 'dto',
    dto: adsConnectionStatusDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      createdAt: 'Internal bookkeeping.',
      updatedAt: 'Internal bookkeeping.',
    },
  },
  adsOperations: {
    kind: 'dto',
    dto: adsOperationDtoSchema,
    internal: {
      projectId: 'Implied by the route scope.',
      requestHash: 'Internal idempotency guard; never exposed on the operation receipt.',
      leaseOwner: 'Internal worker token used to prevent stale reconciler writes.',
      leaseExpiresAt: 'Internal lease boundary used by the bounded receipt sweeper.',
    },
  },
  adsActivationGrants: {
    kind: 'dto',
    dto: adsActivationGrantDtoSchema,
    internal: {},
  },
  adsOperationSteps: {
    kind: 'dto',
    dto: adsOperationStepDtoSchema,
    internal: {},
  },
  adsCampaigns: {
    kind: 'dto',
    dto: adsCampaignDtoSchema,
    internal: {
      projectId: 'Implied by the route scope.',
      targeting: 'Raw upstream geo-targeting JSON; projected to locationIds on the DTO.',
      upstreamCreatedAt: 'Upstream bookkeeping epoch; not part of the read DTO.',
      syncRunId: 'Internal join key.',
    },
  },
  adsAdGroups: {
    kind: 'dto',
    dto: adsAdGroupDtoSchema,
    internal: {
      projectId: 'Implied by the route scope.',
      upstreamCreatedAt: 'Upstream bookkeeping epoch; not part of the read DTO.',
      syncRunId: 'Internal join key.',
    },
  },
  adsAds: {
    kind: 'dto',
    dto: adsAdDtoSchema,
    internal: {
      projectId: 'Implied by the route scope.',
      upstreamCreatedAt: 'Upstream bookkeeping epoch; not part of the read DTO.',
      syncRunId: 'Internal join key.',
    },
  },
  adsInsightsDaily: {
    kind: 'dto',
    dto: adsInsightRowDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal join key.',
    },
  },
  queryBasketVersions: {
    kind: 'internal-only',
    reason: 'Immutable snapshots of a project\'s tracked query set, recorded so analytics can compare like-for-like instead of inferring measurement-set membership from query row timestamps. Consumed only by the analytics response, which surfaces the parts a reader needs (`referenceBasketRevision`, per-bucket `basketRevision`, and `basketChanges`); the raw membership blob is an internal comparison key.',
  },
    insightNotifyState: {
      kind: 'internal-only',
      reason: 'What an insight webhook has already said, so it stops saying it. Alerting bookkeeping in exactly the sense doctorHealthState is: it records the identity of a delivered finding (project, type, subject, and the title with its magnitude neutralised) so a finding that persists across runs notifies once rather than on every run. Nothing here is a measurement, the insights themselves are served by the insights routes, and exposing send-state would invite a reader to mistake \'already alerted\' for \'still true\'.',
    },
  siteLivenessState: {
    kind: 'internal-only',
    reason: 'Last graded website probe per project, plus the consecutive-failure count and whether the current outage was paged. It exists only so site-down alerting can wait for two failed passes and send one recovery for a paged outage. Alerting bookkeeping, not a measurement: the probe result is served live by GET /projects/:name/doctor?check=site.reachability, and exposing a cached copy would invite readers to trust a stale up or down verdict.',
  },
  siteHealthNotifyState: {
    kind: 'internal-only',
    reason: 'Which critical page problems the site-health.issue.new webhook already reported, per project, so an unfixed problem is reported once. Alerting bookkeeping in the sense doctorHealthState is, not a measurement: the problems themselves are served live by GET /projects/:name/technical-aeo/issues from the stored crawl.',
  },
  doctorHealthState: {
    kind: 'internal-only',
    reason: 'Last observed doctor outcome per project, kept only so health alerting can fire on transitions rather than on every scheduled pass. It is alerting bookkeeping, not a measurement: the report itself is served live by GET /projects/:name/doctor, and exposing a cached copy would invite readers to trust a stale health verdict.',
  },
  gbpKeywordMonthly: {
    kind: 'internal-only',
    reason: 'Accumulating per-month keyword series; an internal trend-history aggregate consumed by the intelligence engine (month-over-month keyword-drop insights), not exposed as its own DTO. The current snapshot is served by gbpKeywordImpressions.',
  },
  gbpPlaceDetails: {
    kind: 'dto',
    dto: gbpPlaceDetailsDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      contentHash: 'Snapshot-on-change dedupe key; internal.',
      syncRunId: 'Internal join key.',
      attributes: 'Exposed as `place` on the DTO (with the derived `amenities` list alongside).',
    },
  },
  gbpPlaceActions: {
    kind: 'dto',
    dto: gbpPlaceActionDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal join key.',
    },
  },
  gbpLodgingSnapshots: {
    kind: 'dto',
    dto: gbpLodgingDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal join key.',
      contentHash: 'Snapshot-on-change dedupe key; internal.',
    },
  },
  gbpReviews: {
    kind: 'dto',
    dto: gbpReviewDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal join key.',
    },
  },
  gbpReviewSettings: {
    kind: 'internal-only',
    reason: 'Per-project GBP review alert settings, one row only while a project overrides a default. Served as ProjectDto.negativeReviewMaxStars (and echoed as negativeMaxStars on GET /gbp/reviews); stored off the projects table so the root row stays unchanged.',
  },
  gbpReviewRatings: {
    kind: 'internal-only',
    reason: 'Rating history per location and origin, snapshotted on change. The newest row per location is served on GET /gbp/reviews as locations[].rating, reviewCount, ratingOrigin and ratingObservedAt. The first row is the baseline marker the review sync reads, and alert_state is review.rating-dropped webhook bookkeeping, neither of which is a measurement.',
  },
  gbpAttributesSnapshots: {
    kind: 'dto',
    dto: gbpAttributesDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal join key.',
      contentHash: 'Snapshot-on-change dedupe key; internal.',
    },
  },
  gscSearchData: {
    kind: 'dto',
    dto: gscSearchDataDtoSchema,
    internal: {
      rowId: 'Surrogate key.',
      id: 'Former surrogate key, written only by older versions.',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal join key.',
      createdAt: 'Row creation timestamp.',
    },
  },
  gscDataWatermarks: {
    kind: 'internal-only',
    reason: 'Monotonic per-project GSC frontier (furthest reporting date ever observed, plus how far the last sync asked). Read through `readLatestGscDataDate` to anchor windows; surfaced only as the derived `window` block on the performance/daily response, never as a row DTO.',
  },
  gscDailyTotals: {
    kind: 'internal-only',
    reason: 'Property-level daily GSC totals (no query/page dims). Backing store for the report `gsc` headline/trend + the gsc performance/daily response; not exposed as a direct row DTO.',
  },
  gscReportBreakdowns: {
    kind: 'internal-only',
    reason: 'The pages, countries and devices behind the days of gscSurfaceDailyTotals that have AI figures. Served added up over the period as the rows of GET /google/gsc/ai-performance; not exposed as a direct row DTO.',
  },
  gscSurfaceDailyTotals: {
    kind: 'internal-only',
    reason: 'Daily figures per Search Console report. Read through /google/gsc/surfaces as daily rows and months (GscSurfacesDto), through /google/gsc/ai-performance as its dashboard and its rows by date, and as the `generativeAi` block of the gsc performance/daily response, never as raw rows.',
  },
  gscSurfaceCoverage: {
    kind: 'internal-only',
    reason: 'The range of days read into gscSurfaceDailyTotals, surfaced as `coverage` on /google/gsc/surfaces, and the part of it with pages, countries and devices, surfaced as `saved` on /google/gsc/ai-performance.',
  },
  gscAiPageMonths: {
    kind: 'internal-only',
    reason: 'Google AI impressions per page and month. Read through /google/gsc/ai-pages beside the month before (GscAiPagesDto), never as raw rows.',
  },
  gscAiPageReads: {
    kind: 'internal-only',
    reason: 'The days each month in gscAiPageMonths adds up, surfaced as `month` and `previousMonth` on /google/gsc/ai-pages.',
  },
  bingLinkSyncs: {
    kind: 'internal-only',
    reason: 'When Bing\'s link list was read, surfaced as firstSyncedAt and syncedAt on /bing/link-history.',
  },
  bingLinkedPages: {
    kind: 'internal-only',
    reason: 'Which pages\' links are read and when, surfaced as counts on /bing/link-history.',
  },
  bingInboundLinks: {
    kind: 'internal-only',
    reason: 'Read through /bing/link-history as BingLinkHistoryDto links.',
  },
  gscQueryDailyTotals: {
    kind: 'internal-only',
    reason: 'Per-query daily GSC totals fetched without the `page` dimension, so Google deduplicates a multi-page SERP into the one impression it was. Backing store for the report top-queries + suggested-queries reads; not exposed as a direct row DTO. Mirrors gscDailyTotals.',
  },
  gscUrlInspections: {
    kind: 'dto',
    dto: gscUrlInspectionDtoSchema,
    internal: {
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal join key.',
      createdAt: 'Row creation timestamp.',
    },
  },
  gscCoverageSnapshots: {
    kind: 'dto',
    dto: gscCoverageSnapshotDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal join key.',
      createdAt: 'Row creation timestamp.',
    },
  },
  bingConnections: {
    kind: 'dto',
    dto: bingConnectionDtoSchema,
    internal: {
      createdByProjectId: 'Ownership marker for cross-project takeover defense; enforced by the connect / disconnect routes, not exposed on the public DTO.',
    },
  },
  bingCoverageSnapshots: {
    kind: 'dto',
    dto: bingCoverageSnapshotDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal join key.',
      createdAt: 'Row creation timestamp.',
    },
  },
  bingUrlInspections: {
    kind: 'dto',
    dto: bingUrlInspectionDtoSchema,
    internal: {
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal join key.',
      createdAt: 'Row creation timestamp.',
    },
  },
  bingKeywordStats: {
    kind: 'dto',
    dto: bingKeywordStatsDtoSchema,
    internal: {
      id: 'Surrogate key; keyword stats are addressed by (project, query).',
      projectId: 'Implied by the route scope.',
      syncedAt: 'Internal sync timestamp.',
      createdAt: 'Row creation timestamp.',
    },
  },
  indexNowSubmissions: {
    kind: 'dto',
    dto: indexNowSubmissionDtoSchema,
    internal: {
      projectId: 'Implied by the route scope.',
    },
  },
  bingTrafficDaily: {
    kind: 'dto',
    dto: bingTrafficDayDtoSchema,
    internal: {
      id: 'Surrogate key; days are addressed by (project, date).',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal sync provenance.',
      syncedAt: 'Internal sync timestamp.',
    },
  },
  bingQueryStats: {
    kind: 'internal-only',
    reason: 'Weekly Bing query buckets. Callers read them summed over a window (BingQueryTotalsRowDto) or per week (BingWeeklyTotalsRowDto) from /bing/queries, never as raw rows.',
  },
  bingPageStats: {
    kind: 'internal-only',
    reason: 'Weekly Bing page buckets, read summed through /bing/pages (BingPageTotalsRowDto / BingWeeklyTotalsRowDto), never as raw rows.',
  },
  bingCrawlStats: {
    kind: 'dto',
    dto: bingCrawlStatsDayDtoSchema,
    internal: {
      id: 'Surrogate key; days are addressed by (project, date).',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal sync provenance.',
      syncedAt: 'Internal sync timestamp.',
    },
  },
  bingSitemaps: {
    kind: 'dto',
    dto: bingSitemapDtoSchema,
    internal: {
      id: 'Surrogate key; sitemaps are addressed by (project, url).',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal sync provenance.',
    },
  },
  gscSitemaps: {
    kind: 'dto',
    dto: engineSitemapDtoSchema,
    internal: {
      id: 'Surrogate key; sitemaps are addressed by (project, url).',
      projectId: 'Implied by the route scope.',
      isPending: 'Folded into `state` and `statusLabel` (Processing).',
      lastDownloadedAt: 'Exposed as `lastReadAt`, the shared name for both engines.',
      syncRunId: 'Internal sync provenance.',
      syncedAt: 'The list-level read time is `syncedAt` on the engine block, from sitemap_list_syncs.',
    },
  },
  sitemapListSyncs: {
    kind: 'internal-only',
    reason: 'When each engine\'s sitemap list was last read in full; surfaced only as `syncedAt` on the engine block of GET /sitemaps, and what makes an empty list mean "none".',
  },
  bingSiteSnapshots: {
    kind: 'dto',
    dto: bingSiteSnapshotDtoSchema,
    internal: {
      id: 'Surrogate key; settings are addressed by (project, kind).',
      projectId: 'Implied by the route scope.',
      syncRunId: 'Internal sync provenance.',
    },
  },
  bingKeywordDemand: {
    kind: 'dto',
    dto: bingKeywordWeekDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      query: 'Carried on the BingKeywordDemandRowDto summary row, not on each week.',
      country: 'Reported once as the response market.',
      language: 'Reported once as the response market.',
      syncRunId: 'Internal sync provenance.',
      syncedAt: 'Summarised as syncedAt on the BingKeywordDemandRowDto.',
    },
  },
  gaConnections: {
    kind: 'dto',
    dto: ga4ConnectionDtoSchema,
    internal: {},
  },
  gaAcquisitionDaily: {
    kind: 'dto', dto: gaAcquisitionRowSchema,
    internal: { id: 'Grouped rows have no single stored identity.', projectId: 'Route scope.', landingPageNormalized: 'Exposed as landingPage.', syncedAt: 'Reported on the envelope.', syncRunId: 'Internal sync provenance.', createdAt: 'Ingest bookkeeping.' },
  },
  gaLeadEventsDaily: {
    kind: 'internal-only',
    reason: 'Read only as aggregates (measurement analysis lead periods and the /ga/traffic social platform conversions); no row-level DTO.',
  },
  gaSyncCoverage: {
    kind: 'internal-only',
    reason: 'Per-day ingestion receipts decide which GA4 dates to fetch; report values remain on the existing GA DTOs.',
  },
  gaMeasurementSyncStates: {
    kind: 'internal-only',
    reason: 'Component-level sync completeness and error state backing the follow-up measurement API.',
  },
  gaWindowMetrics: {
    kind: 'internal-only',
    reason: 'GA4 totals per overview window and the period before it, written by the sync. Backing store only: its values reach callers through the /ga/overview response, not as a direct row DTO.',
  },
  gaDailyTotals: {
    kind: 'internal-only',
    reason: 'Property-level daily GA4 totals (no landing-page dim), the deduplicated `users` source for the session-history response. Backing store only — its values reach callers through that response, not as a direct row DTO. Mirrors gscDailyTotals.',
  },
  gaTrafficSnapshots: {
    kind: 'dto',
    dto: ga4TrafficSnapshotDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      landingPageNormalized: 'Internal normalization key for per-page joins; the DTO exposes the human landingPage.',
      directSessions: 'Per-page direct sessions; surfaced on the summary DTO, not the per-page snapshot DTO.',
      syncedAt: 'Internal sync timestamp.',
      syncRunId: 'Internal join key.',
    },
  },
  gaAiReferrals: {
    kind: 'dto',
    dto: ga4AiReferralDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      date: 'Aggregated away in the (source, medium) DTO.',
      channelGroup: 'Internal classification; the DTO exposes the source/medium/sourceDimension lens.',
      landingPage: 'Surfaced on the landing-page-aware DTO, not the (source, medium) aggregate DTO.',
      landingPageNormalized: 'Internal join key; see landingPage.',
      syncedAt: 'Internal sync timestamp.',
      syncRunId: 'Internal join key.',
    },
  },
  gaSocialReferrals: {
    kind: 'dto',
    dto: ga4SocialReferralDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      date: 'Aggregated away in the (source, medium, channelGroup) DTO.',
      syncedAt: 'Internal sync timestamp.',
      syncRunId: 'Internal join key.',
    },
  },
  gaTrafficSummaries: {
    kind: 'dto',
    dto: ga4TrafficSummaryDtoSchema,
    internal: {
      id: 'Surrogate key.',
      projectId: 'Implied by the route scope.',
      periodStart: 'Implied by the request window.',
      periodEnd: 'Implied by the request window.',
      syncedAt: 'Internal sync timestamp.',
      syncRunId: 'Internal join key.',
    },
  },
  discoverySessions: {
    kind: 'dto',
    dto: discoverySessionDtoSchema,
    internal: {
      runId: 'Internal join key; the session DTO surfaces status/probes instead.',
    },
  },
  discoveryProbes: {
    kind: 'dto',
    dto: discoveryProbeDtoSchema,
    internal: {
      competitorCandidates: 'Promotion evidence after owned pages are removed. The probe DTO retains the original cited domains.',
      rawResponse: 'Raw provider payload; internal debugging artifact.',
    },
  },
  researchRuns: {
    kind: 'dto',
    dto: researchRunSummarySchema,
    internal: {
      idempotencyKey: 'Retry deduplication key is never returned.',
      requestHash: 'Internal idempotency comparison only.',
    },
  },
  researchRunQueries: {
    kind: 'dto',
    dto: researchRunQuerySchema,
    internal: {
      researchRunId: 'Implied by the enclosing detail route.',
      queryText: 'Serialized as the public `query` field.',
      rawResponse: 'Raw provider payload retained for diagnostics.',
      answerEvidence: 'Serialized as the public `evidence` field, only for answers that recorded evidence.',
    },
  },
  backlinkDomains: {
    kind: 'dto',
    dto: backlinkDomainDtoSchema,
    internal: {
      id: 'Surrogate key; backlink domain rows are addressed by linkingDomain.',
      projectId: 'Implied by the route scope (/projects/:name/backlinks).',
      releaseSyncId: 'Internal join key; the public surface references the release string.',
      release: 'Surfaced on the parent response wrapper, not per row.',
      targetDomain: 'Surfaced on the parent summary, not per row.',
      createdAt: 'Row creation timestamp; the public surface uses queriedAt on the summary.',
    },
  },
  backlinkSummaries: {
    kind: 'dto',
    dto: backlinkSummaryDtoSchema,
    internal: {
      id: 'Surrogate key.',
      releaseSyncId: 'Internal join key; the public surface references the release string.',
      createdAt: 'Row creation timestamp; the public surface uses queriedAt.',
    },
  },
  ccReleaseSyncs: {
    kind: 'dto',
    dto: ccReleaseSyncDtoSchema,
    internal: {},
  },
  contentTargetDismissals: {
    kind: 'dto',
    dto: contentTargetDismissalDtoSchema,
    internal: {
      id: 'Surrogate key; dismissals are addressed by (projectId, targetRef).',
      projectId: 'Implied by the route scope (/projects/:name/content/dismissals).',
    },
  },
  recommendationExplanations: {
    kind: 'dto',
    dto: recommendationExplanationDtoSchema,
    internal: {
      id: 'Surrogate key; explanations are addressed by (projectId, targetRef, promptVersion).',
      projectId: 'Implied by the route scope (/projects/:name/content/recommendations/:targetRef/analyze).',
    },
  },
  recommendationBriefs: {
    kind: 'dto',
    dto: recommendationBriefDtoSchema,
    internal: {
      id: 'Surrogate key; briefs are addressed by (projectId, targetRef, promptVersion).',
      projectId: 'Implied by the route scope (/projects/:name/content/recommendations/:targetRef/brief).',
    },
  },
  domainClassifications: {
    kind: 'dto',
    dto: domainClassificationDtoSchema,
    internal: {
      id: 'Surrogate key; classifications are addressed by (projectId, domain).',
      projectId: 'Implied by the route scope (/projects/:name/content/domain-classifications).',
      sessionId: 'Provenance of the latest classifying discovery session; not part of the public surface.',
    },
  },
  trafficSources: {
    kind: 'dto',
    dto: trafficSourceDtoSchema,
    internal: {
      lastEventIds: 'Bounded ring buffer of recent event IDs; internal dedup state, not part of the source DTO.',
      wordpressPendingUntil: 'Fixed upper bound paired with a WordPress continuation cursor; internal sync state, not part of the source DTO.',
      configJson: 'Exposed on the DTO as `config`; the DB column keeps the `Json` suffix for grep-ability.',
      ingestTokenHash: 'sha256 of the per-source bearer token issued to push-receive adapters (Cloudflare Worker). Auth-only — never returned via the DTO.',
      lastWorkerVersion: 'Semver reported by the most recently ingested Cloudflare Worker batch, whether direct or Queue. Surfaced through the doctor check, not the source DTO.',
      webBotAuthFirstReportedAt: 'First accepted report of Worker signature support over the lifetime of the source.',
      webBotAuthCoverageStartedAt: 'First report after the most recent interruption, used for signature-only zeros in traffic pages.',
      syncLeaseOwner: 'Ephemeral owner of a pull-source sync lease; internal concurrency state.',
      syncLeaseExpiresAt: 'Expiry for stale pull-source lease recovery; internal concurrency state.',
      socialReferralCoverageStart: 'Earliest classified hour exposed on the traffic events series.',
      aiReferralOlderCountUntil: 'End of the older AI-referral arrival count; surfaced as `aiReferralCountingChangedAt` on traffic events and analytics, not on the source DTO.',
      aiUserFetchOlderCountUntil: 'End of the older browser-agent AI user fetch count; surfaced as `aiUserFetchCountingChangedAt` on traffic events and analytics, not on the source DTO.',
    },
  },

  // ─── Tables intentionally without a public DTO ────────────────────────
  // Add to this set when you create a table that has no consumer-facing
  // shape — write-only audit rows, auth secrets, internal aggregates,
  // hot-path rollups consumed via composite endpoints, etc.
  dataRepairCompletions: {
    kind: 'internal-only',
    reason: 'Install-wide startup repair versions and completion timestamps; internal migration bookkeeping with no public DTO.',
  },
  auditLog: {
    kind: 'internal-only',
    reason: 'Write-only audit trail; queried via composite endpoints, not directly mapped to a DTO.',
  },
  apiKeys: {
    kind: 'internal-only',
    reason: 'Auth credentials; only the prefix is ever returned via the dedicated key-management surface.',
  },
  users: {
    kind: 'dto',
    dto: userDtoSchema,
    internal: {
      passwordHash: 'Salted password digest; never leaves the server under any circumstance.',
      nameKey: 'Lower-cased name used only to keep near-duplicate accounts from existing.',
    },
  },
  userSessions: {
    kind: 'internal-only',
    reason: 'Named-account session token digests and expiry; never returned as a row DTO.',
  },
  dashboardSessions: {
    kind: 'internal-only',
    reason: 'API-key-bound dashboard session token digests and expiry; no public row DTO.',
  },
  userExternalIdentities: {
    kind: 'internal-only',
    reason: 'Sign in with ChatGPT identity links (issuer, client, subject); /auth/chatgpt/status exposes only linked and the email.',
  },
  userInvitations: {
    kind: 'dto',
    dto: userInvitationDtoSchema,
    internal: {
      emailKey: 'Lower-cased email a verified ChatGPT email is matched against; the DTO shows the address as typed.',
      createdById: 'Inviting account, kept for audit; the audit log carries the attribution.',
      acceptedUserId: 'Account the invitation created; the DTO shows its name as acceptedUserName.',
      revokedAt: 'Revocation time; the DTO folds it into status.',
    },
  },
  chatgptPlanConnections: {
    kind: 'internal-only',
    reason: 'Encrypted ChatGPT plan tokens and refresh bookkeeping; /auth/chatgpt/status exposes only plan status, model and connect time.',
  },
  chatgptLoginTransactions: {
    kind: 'internal-only',
    reason: 'Single-use in-flight ChatGPT sign-in digests; never returned.',
  },
  measurementPlans: {
    kind: 'internal-only',
    reason: 'Active-version pointer; the measurement-plan API returns the compiled aggregate, not this row.',
  },
  measurementPlanVersions: {
    kind: 'internal-only',
    reason: 'Immutable canonical JSON backing the compiled measurement-plan API, not a direct row DTO.',
  },
  simpleMeasurementDefinitions: {
    kind: 'internal-only',
    reason: 'Frozen dispatch inputs for future reporting adapters. Existing run DTOs and reporting behavior remain unchanged.',
  },
  measurementSegments: {
    kind: 'internal-only',
    reason: 'Stable target/group identity anchor; labels and attribution rules remain in immutable plan JSON.',
  },
  measurementPlanDrafts: {
    kind: 'internal-only',
    reason: 'Authoring draft storage; the draft API returns the parsed authoring document and an ETag, not this row.',
  },
  measurementQuerySets: {
    kind: 'dto',
    dto: measurementQuerySetSchema,
    internal: {},
  },
  measurementQuerySetItems: {
    kind: 'internal-only',
    reason: 'Ordered membership rows; returned only inside a query-set detail, never as a row of their own.',
  },
  measurementQueryTemplates: {
    kind: 'dto',
    dto: measurementQueryTemplateSchema,
    internal: {},
  },
  measurementDiscoveryConfigs: {
    kind: 'internal-only',
    reason: 'Recorded discovery inputs for determinism; the draft carries the operator-facing copy of them.',
  },
  measurementOperationReceipts: {
    kind: 'internal-only',
    reason: 'Idempotency receipts. A replay returns the stored response body, never the receipt row.',
  },
  siteCrawlAttempts: {
    kind: 'internal-only',
    reason: 'Local crawl checkpoint state; public reads resolve the completed snapshot rather than expose attempts.',
  },
  siteCrawlRunRequests: {
    kind: 'internal-only',
    reason: 'Persisted in-flight consolidation identity; conflicts expose only bounded error details, never this storage row.',
  },
  siteCrawlFindings: {
    kind: 'internal-only',
    reason: 'Typed composite endpoints selectively expose bounded finding projections (such as dead links), not raw finding rows.',
  },
  siteCrawlEventReceipts: {
    kind: 'internal-only',
    reason: 'Transactional idempotency receipts; never returned to an API caller.',
  },
  usageCounters: {
    kind: 'internal-only',
    reason: 'Internal rate-limit / quota counters; never exposed.',
  },
  oauthClients: {
    kind: 'internal-only',
    reason: 'OAuth client registry for the remote MCP surface. Credentials, not content: the secret is stored as a digest and nothing about a client is a public DTO.',
  },
  oauthGrants: {
    kind: 'internal-only',
    reason: 'Durable OAuth authorization lineage and revocation state; not a public account or identity DTO.',
  },
  oauthAuthorizationCodes: {
    kind: 'internal-only',
    reason: 'In-flight OAuth codes, 60s TTL and single use. Exposing any of this would defeat the flow it implements.',
  },
  oauthTokens: {
    kind: 'internal-only',
    reason: 'Issued OAuth access and refresh tokens, stored as digests. A bearer credential is never a DTO.',
  },
  llmUsageEvents: {
    kind: 'internal-only',
    reason: 'Internal LLM token/cache/cost ledger for prompt-cache tuning; not exposed as a public DTO.',
  },
  agentToolEvents: {
    kind: 'internal-only',
    reason: 'Internal Aero tool-call ledger for long-session observability; not exposed as a public DTO.',
  },
  agentConversations: {
    kind: 'internal-only',
    reason: 'Archived runtime state. Public conversation composites omit prompts, queues, and project IDs.',
  },
  agentSessions: {
    kind: 'internal-only',
    reason: 'Aero session state (transcript + queue). Exposed via the agent transcript composite, not as a direct row DTO.',
  },
  agentProviderCooldowns: {
    kind: 'internal-only',
    reason: 'Install-wide credential digests and failure identities are private. The providers composite exposes only safe reason, retry time and recovery action.',
  },
  agentMemory: {
    kind: 'internal-only',
    reason: 'Aero durable notes. Surfaced via AgentMemoryEntryDto (TS interface only — not a Zod schema, so out of scope for this DTO-shape check).',
  },
  insights: {
    kind: 'internal-only',
    reason: 'Surfaced via InsightDto (TS interface only — not a Zod schema, so out of scope for this DTO-shape check).',
  },
  healthSnapshots: {
    kind: 'internal-only',
    reason: 'Surfaced via HealthSnapshotDto (TS interface only — not a Zod schema, so out of scope for this DTO-shape check).',
  },
  gaTrafficWindowSummaries: {
    kind: 'internal-only',
    reason: 'Per-window aggregate totals consumed by the GA traffic composite endpoints, not a direct DTO.',
  },
  gaSearchLandingWindows: {
    kind: 'internal-only',
    reason: 'GA4 Search Console landing-page window header (GA4 Total, dates, flags), composed into GaSearchLandingPagesResponse with the page rows and sync state, not a direct DTO.',
  },
  gaSearchLandingPages: {
    kind: 'internal-only',
    reason: 'GA4 Search Console landing-page rows, renamed to GA4 metric names and paged by GaSearchLandingPagesResponse, not a direct DTO.',
  },
  crawlerEventsHourly: {
    kind: 'internal-only',
    reason: 'Hourly rollup consumed via /traffic/events composite, not directly mapped to a DTO.',
  },
  trafficVerificationManifests: {
    kind: 'internal-only',
    reason: 'Each verification manifest once, joined into the provenance served by /traffic/events, not directly mapped to a DTO.',
  },
  crawlerVerificationManifestsHourly: {
    kind: 'internal-only',
    reason: 'Per-manifest crawler provenance consumed via /traffic/events composite, not directly mapped to a DTO.',
  },
  aiUserFetchEventsHourly: {
    kind: 'internal-only',
    reason: 'Hourly rollup consumed via /traffic/events composite, not directly mapped to a DTO.',
  },
  unrecognizedAgentEventsHourly: {
    kind: 'internal-only',
    reason: 'Hourly rollup of unrecognized bots, summed by name into TrafficUnrecognizedAgentsResponse, not directly mapped to a DTO.',
  },
  trafficReclassificationState: {
    kind: 'internal-only',
    reason: 'The classification rules stored traffic was last reclassified under; engine bookkeeping, never returned.',
  },
  unrecognizedAgentNotifyState: {
    kind: 'internal-only',
    reason: 'Which unrecognized agent names already had a traffic.agent.discovered decision; notifier bookkeeping, never returned.',
  },
  sentimentAlertRuns: {
    kind: 'internal-only',
    reason: 'Which sweeps already had a sentiment.unfavorable decision, so each sweep alerts once; notifier bookkeeping, never returned. The verdicts themselves are served by GET /projects/:name/sentiment/evidence and /sentiment/compare.',
  },
  aiUserFetchLikelyFakeHourly: {
    kind: 'internal-only',
    reason: 'Hourly likely fake agent totals consumed as source totals24h and agent journey coverage counts, not directly mapped to a DTO.',
  },
  aiUserFetchVerificationManifestsHourly: {
    kind: 'internal-only',
    reason: 'Per-manifest AI user-fetch provenance consumed via /traffic/events composite, not directly mapped to a DTO.',
  },
  aiReferralEventsHourly: {
    kind: 'internal-only',
    reason: 'Hourly rollup consumed via /traffic/events composite, not directly mapped to a DTO.',
  },
  socialReferralEventsHourly: {
    kind: 'internal-only',
    reason: 'Hourly rollup consumed via /traffic/events composite, not directly mapped to a DTO.',
  },
  trafficEventReceipts: {
    kind: 'internal-only',
    reason: 'Transport-neutral transactional idempotency claims; never returned to an API caller.',
  },
  trafficLogImportHours: {
    kind: 'internal-only',
    reason: 'Fingerprints of imported access-log lines, claimed in the rollup transaction for idempotent imports; only their counts reach a caller, as linesImported and linesDuplicate.',
  },
  rawEventSamples: {
    kind: 'dto', dto: trafficSampleDtoSchema,
    internal: { ipHash: 'Never exposed, including legacy non-null hashes.', projectId: 'Route scope.', createdAt: 'Ingest bookkeeping.', eventType: 'Exposed as kind with hyphenated wire values.', classifierDetailsJson: 'Exposed as classifier with only declared public fields.' },
  },
  journeyVisitors: {
    kind: 'dto', dto: journeyVisitorDtoSchema,
    internal: { projectId: 'Route scope.', createdAt: 'Write bookkeeping.', updatedAt: 'Write bookkeeping.' },
  },
  journeyVisits: {
    kind: 'dto', dto: journeyVisitDtoSchema,
    internal: { projectId: 'Route scope.', visitorKey: 'Visits are nested under the visitor that owns them.', createdAt: 'Write bookkeeping.', updatedAt: 'Write bookkeeping.' },
  },
  journeyEvents: {
    kind: 'dto', dto: journeyEventDtoSchema,
    internal: { id: 'Row identity only.', projectId: 'Route scope.', visitId: 'Events are nested under their visit.', sourceId: 'The visit carries its source.', sourceEventId: 'Provider event id kept only so writes stay idempotent.', createdAt: 'Write bookkeeping.' },
  },
  agentJourneyEvents: {
    kind: 'dto', dto: agentJourneyEventSchema,
    internal: {
      projectId: 'Route scope.', sourceId: 'The sequence summary carries its source.',
      sourceEventId: 'Provider event identity used only for durable deduplication.',
      correlationKey: 'Private keyed correlation input, never exposed.',
      correlationBasis: 'The sequence summary names the correlation basis.',
      agentId: 'The sequence summary identifies the agent.', operator: 'The sequence summary names the operator.',
      product: 'The sequence summary names the product.', createdAt: 'Write bookkeeping.',
    },
  },
  agentJourneyCaptureDays: {
    kind: 'internal-only',
    reason: 'Capture capacity accounting; only capped source/day pairs are exposed in journey coverage.',
  },
  journeyVisitorAliases: {
    kind: 'internal-only',
    reason: 'Ingest state: a visitor key found to be another visitor seen from a new IP (both keyed hashes), so its requests are kept under that visitor; never exposed.',
  },
  agentScannerClients: {
    kind: 'internal-only',
    reason: 'Ingest state: each client\'s latest scanner probe window, keyed by a hash of its IP, so a burst split across batches is still marked; never exposed.',
  },
  aiReferralVisitors: {
    kind: 'internal-only',
    reason: 'Ingest state: each visitor\'s latest AI-referral arrival, keyed by a hash of IP and user agent, so later requests of that visit in a later batch are not counted as arrivals; never exposed.',
  },
  socialReferralVisitors: {
    kind: 'internal-only',
    reason: 'Ingest state: each visitor\'s latest social-referral arrival, keyed by a hash of IP and user agent, so later requests of that visit in a later batch are not counted as arrivals; never exposed.',
  },
  migrationsTable: {
    kind: 'internal-only',
    reason: 'Internal migration bookkeeping; never exposed.',
  },
  webflowDraftCreateAttempts: {
    kind: 'internal-only',
    reason: 'Durable staged CMS create fences keyed by destination and hashed reference. Draft receipts expose only the verified Webflow item.',
  },
  sourceOwners: {
    kind: 'dto',
    dto: sourceOwnerDtoSchema,
    internal: {
      projectId: 'Resolved from the project in the route path.',
    },
  },
  citedSourceDetails: {
    kind: 'internal-only',
    reason: 'Lookup store for cited links (a YouTube video\'s title and channel). /projects/:name/citations/social projects it into each row\'s title, account and owner.',
  },
  archivedConnectionHistory: {
    kind: 'internal-only',
    reason: 'History of a site or property the project no longer has selected. No route reads it: selecting the property again moves the rows back into the Search Console, Bing and GA4 tables above.',
  },
  storedSearchSites: {
    kind: 'internal-only',
    reason: 'The site each project\'s stored Search Console and Bing rows came from. No route reads it: jobs and site changes compare it with the selected site before rows are stored or moved.',
  },
  projectSearchDocs: {
    kind: 'internal-only',
    reason: 'Projected search document table backing the project_search_fts FTS5 virtual table; /projects/:name/search hydrates snapshots, insights, research, social mentions, and reviews into ProjectSearchResponseDto.',
  },
  agentSearchDocs: {
    kind: 'internal-only',
    reason: 'Administrator-only projected search document table backing agent_search_fts; /projects/:name/agent/memory and /projects/:name/agent/conversations hydrate Aero memory and conversation summaries.',
  },
  projectNotes: {
    kind: 'internal-only',
    reason: 'Team notes anchored to a calendar date; exposed via /projects/:name/notes with server-side clientVisible filtering for embed surfaces.',
  },
  gaPageWindows: {
    kind: 'internal-only',
    reason: 'Per-window GA4 page metrics snapshot totals; surfaced via /projects/:name/ga/pages.',
  },
  gaPageMetrics: {
    kind: 'internal-only',
    reason: 'Raw GA4 pagePath metrics rows per overview window; surfaced via /projects/:name/ga/pages.',
  },
  backlinkDomainRanks: {
    kind: 'internal-only',
    reason: 'Lookup table storing Common Crawl domain ranks and derived 0..100 authority scores; surfaced as domainAuthority on BacklinkSummaryDto, BacklinkHistoryEntry, and trends surface=backlinks.',
  },
}

function dtoFieldNames(schema: z.ZodType): string[] {
  if (schema instanceof z.ZodObject) return Object.keys(schema.shape)
  if (schema instanceof z.ZodDiscriminatedUnion) {
    return [...new Set(schema.options.flatMap((option) => dtoFieldNames(option)))]
  }
  throw new Error(`Unsupported public DTO schema in DB coverage: ${schema.constructor.name}`)
}

const tables = Object.entries(dbSchema).flatMap(([prop, table]) =>
  is(table, Table) ? [{ prop, table }] : [],
)

describe('DB ↔ DTO coverage (dynamic)', () => {
  it('classifies every exported table exactly once as public or internal', () => {
    expect(Object.keys(COVERAGE).sort()).toEqual(tables.map(({ prop }) => prop).sort())
  })

  it('covers every public table column with a DTO field or a documented exception', () => {
    const missing = tables.flatMap(({ prop, table }) => {
      const entry = COVERAGE[prop]
      if (entry?.kind !== 'dto') return []
      const covered = new Set([...dtoFieldNames(entry.dto), ...Object.keys(entry.internal)])
      return Object.keys(getTableColumns(table))
        .filter(column => !covered.has(column))
        .map(column => `${prop}.${column}`)
    })
    expect(missing, 'Expose missing columns on their DTO or list them in COVERAGE as internal with a reason').toEqual([])
  })
})
