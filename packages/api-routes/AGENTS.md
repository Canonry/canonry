# api-routes

## Purpose

Shared Fastify route plugins used by both the local server (`packages/canonry`) and the cloud API (`apps/api`). This is the HTTP surface for the entire platform — ~180 operations across ~27 route files.

## Key Files

| File | Role |
|------|------|
| `src/status.ts` | Stored integration status, scoped to visible projects; shares doctor failure readers and freshness constants without running doctor checks. Optional `getMcpHealth` supplies the host's MCP prerequisites for instance and project reads, including an empty project list; it must not probe providers, DNS, or a client connection. |
| `src/answer-mentions.ts` | Stored answer counts by query and provider. Count each nonblank answer once per identity. Advanced attribution uses the frozen Property, market and class together. Keep extracted names separate from tracked brands. |
| `src/answerability.ts` | `GET /projects/:name/answerability` (CLI `canonry answerability`, MCP `canonry_answerability`): per evidence signal, what it answers, its state (`ready`, `stale`, `failing`, `empty`, `not-set-up`), the stored range, coverage of an optional `from`/`to` period, the tools that read it and the next step. Stored reads only. Connection and sync state come from `status.ts` (`projectIntegrationRows`) and the doctor's connection readers, so the three agree. `ANSWERABILITY_SIGNAL_CATALOG` and `ANSWERABILITY_NEXT_STEPS` name MCP tools; `packages/canonry/test/answerability-parity.test.ts` fails when a named tool is missing or is not a stored read. A new evidence source needs a signal here. |
| `src/index.ts` | Plugin entry point, global error handler, `ApiRoutesOptions` interface |
| `src/error-response.ts` | `errorResponseFor`: the status and envelope the global handler answers a thrown error with. An integration error carrying a provider's rate limit becomes `providerRateLimited` (see "A provider's rate limit is the provider's 502") |
| `src/helpers.ts` | `resolveProject()`, `writeAuditLog()`, `incrementUsage()`, `notProbeRun()`, and `notScopedRun()` / `isScopedRun()` re-exported from `src/run-scope.ts` (no Fastify dependency, so script-loaded readers import it directly; see "Probe runs") |
| `src/auth.ts` | Auth plugin: API key and session validation, scope gates (see "Deployment posture and key authority") |
| `src/chatgpt-routes.ts` / `src/chatgpt-accounts.ts` / `src/chatgpt-oidc.ts` | Sign in with ChatGPT: routes (`/auth/chatgpt/*`, each resolving the sign-in cookie itself and same-origin-checking its writes), who may sign in (linked identity or verified-email invitation, never an existing account by email) and each person's encrypted plan grant, and the OpenAI wire protocol (discovery, PKCE, code exchange, refresh, revocation, RS256 ID-token checks, plan models). Token and refresh requests are never retried. `docs/chatgpt-sign-in.md` |
| `src/user-invitations.ts` | `/users/invitations` list, create and revoke; same authority as `POST /users` |
| `src/keys.ts` | API key management routes: `/keys` list, self, mint, revoke |
| `src/request-context.ts` / `src/runtime-logger.ts` / `src/operational-logs.ts` | Request-local actor context; shared redacting logger; `GET /operations/logs` reader |
| `src/openapi.ts` | OpenAPI spec generation, the source of the generated SDK (see "Typed responses") |

Every API operation carries `x-canonry-access` metadata and responses expose the same value in the `x-canonry-access` header. When adding a live provider GET or other live operation, update `LIVE_READ_OPERATIONS` in `@canonry/canonry-contracts` and its route-map test.
| `src/projects.ts` / `src/runs.ts` | Project CRUD routes (largest route file); run trigger, status, and list routes, and `GET /runs/attention` (Overview's Activity: contracts `overviewActivityRuns` over the window's identity columns, then the picked runs without manifests, project-scoped keys see only their project) |
| `src/project-setup.ts` | `GET /projects/:name/setup`, the first-run setup tracker (see "Project setup read") |
| `src/run-query-counts.ts` | `summarizeRunQueryCounts` / `readRunAnswerSignals` / `createRemovedQueryResolver`: a run's observed query counts, pooled and by class, shared by the run detail and the setup read, with a removed query's answers attributed the same way in both |
| `src/query-replace.ts` | `replaceProjectQueries`, the declarative tracked-query replace (see "Declarative query replacement") |
| `src/query-topics.ts` | Query topics: list/create/update/delete routes, `PUT /topic-assignments`, `syncConfigTopics` for `spec.topics`, and `readQueryTopicMembership`, the current-membership read the by-topic visibility read uses (see "Query topics") |
| `src/query-identity.ts` | One tracked query per `normalizeQueryText` key: `appendProjectQueries`, and the startup/hourly merge of stored case-variant pairs (see "Query identity") |
| `src/competitor-writes.ts` | The one path that adds competitors or changes their curated aliases: `planCompetitorSet` / `syncCompetitorSet` (see "Competitor aliases") |
| `src/competitor-auto-aliases.ts` | Answer-derived competitor aliases over stored answers: the bounded scan, dry run and apply (see "Competitor aliases") |
| `src/competitor-suggestions.ts` | Read-only candidate ranking from stored answer and source evidence; awaits the yielding intelligence builder and route-owned claimed alias set |
| `src/market-pin-writes.ts` | What a market pin write does to answer-derived names: `beginMarketPinWrite` drops the tracked auto names the write's pins claim and reports whether the answer identity or the pins moved; `notifyMarketPinWrite` fires the hooks (see "Competitor aliases") |
| `src/snapshot-competitor-refresh.ts` | `backfillProjectAnswerMentions` / `backfillProjectAnswerMentionsInChunks`: rescores stored answer-visibility snapshots from their stored answer text, cited domains and grounding sources (`competitorFieldsOnly` for a competitor names change, `runId` for one run, `dryRun` for a preview; the chunked form yields between chunks, and each of its chunks re-reads the identity, `readAnswerIdentity` in `src/answer-identity.ts`, starting over when it changed; the one-call form reads it once). Shared by local serve, Cloud, the job runner and `canonry backfill answer-mentions`. |
| `src/results-export.ts` | `GET /projects/:name/results/export` bulk observation export (JSON or CSV) |
| `src/citation-urls.ts` / `src/citation-social.ts` | Cited pages, one row per page (`GET /projects/:name/citations/urls`), and cited social posts with title, community or channel and owner (`GET /projects/:name/citations/social`), plus the source owners routes and the YouTube title and channel lookup (`POST /projects/:name/citations/social/lookup`). Both reads, and `src/traffic-pages.ts`, share `src/cited-pages-scan.ts` (run selection, capture rules, class rule, the `query` filter, cursor), so they always count the same answers. A cursor is bound to `query` only when one is set (`citedPagesCursorBasis`): give a new filter the same treatment, so a cursor issued before the filter existed still pages. `src/youtube-oembed.ts` decides what a YouTube status means; a 401 or 403 is "no public record" only with the bare status text as its body, and its fixtures mirror captured responses |
| `src/stored-evidence.ts` / `src/youtube-oembed.ts` | `readStoredEvidence` (grounding sources and search queries out of a stored `raw_response`) and `fetchYoutubeVideoRecord` (one public oEmbed record per video, retried through `withRetry`) |
| `src/analytics.ts` | Analytics and visibility score endpoints |
| `src/visibility-stats.ts` / `src/visibility-compare.ts` | `GET /visibility-stats` and `GET /visibility-compare`; pure `computeVisibilityCompare` |
| `src/visibility-attribution.ts` | `buildQueryAttribution` + `resolveCurrentQuery`: historical query attribution |
| `src/google.ts` | Google Search Console and Google Business Profile (GBP) routes |
| `src/oauth-flow.ts` | `PendingOAuthFlows`: the browser sign-ins a project started and the public callback has not finished. Each signed state works once, and only for its own project, domain and address. A start from the dashboard also binds it to that browser with a cookie, but only when the dashboard has the host name and protocol of the Redirect URI (`oauthCanBindBrowserCookie`). Bing on a local instance is not bound: the dashboard is on `localhost` and the Redirect URI on `canonry.localhost`. `google.ts` and `bing-sign-in.ts` use it, each with its own set of pending sign-ins |
| `src/gsc-period-comparison.ts` / `src/gbp-summary.ts` | Pure calculations behind the GSC performance tiles and `/gbp/summary` |
| `src/gbp-daily-metrics.ts` | Reads of the stored Business Profile daily rows: `readGbpDailyMetrics` (one window), `readGbpDailySpan` (first and newest stored day, for answerability and for where a sync resumes) and `countGbpDailyDays` (answerability coverage, per selected location). History builds up in the table and can have gaps, so read it only through these |
| `src/ga-acquisition.ts` | Stored grouped acquisition sessions, filters, and paging. |
| `src/ga.ts` | Google Analytics 4 routes |
| `src/social-stats.ts` | A project's own social posts (`packages/integration-social-stats`): connect / disconnect / status, `POST /social-stats/sync` (one synchronous `social-stats-sync` run per account, `runs.source_id` = `<platform>:<accountId>`, `sync_summary` type `social-stats`) and the stored posts read. Rows name their account, so no source revision is needed, and a reading is dated by when its sync began, so an overlapping older sync never overwrites a newer one; a cancelled run, or one whose account was disconnected meanwhile, stores nothing |
| `src/web-analytics.ts` | Provider-neutral web analytics routes (Amplitude first): `GET /web-analytics/providers`, project connect / disconnect / status, `POST /web-analytics/sync` (one synchronous `web-analytics-sync` run per connection, `runs.source_id` = provider id, or `<provider>:<targetKey>` for a connection bound to a Property, `sync_summary` type `web-analytics`; `web_analytics_sync_revisions` isolates each connection’s history across reconnects and prevents stale writes) and the stored `GET /web-analytics/ai-referrals` read, whose shares and measured days are computed here (`targetKey` reads a Property's own connection, or the project-wide connection's pages through the plan's URL matchers). Credentials come from the host's `WebAnalyticsCredentialStore` (config.yaml), never the DB; tests inject providers and HTTP through `webAnalyticsProviders` / `webAnalyticsTransport`. No route names a provider. |
| `src/ga-overview.ts` | Pure builder behind `/ga/overview`: GA4's stored totals for a window and the period before it, their change (`deltaPercent`, relative for rates too), and both periods by day, a day GA4 sent no row for inside a synced period read as zero counts and unknown rates |
| `src/ga-source-mover.ts` | Pure biggest-mover calculation behind `/ga/social-referral-trend` and `/ga/attribution-trend` (see "GA4 trend movers") |
| `src/ga-property-data.ts` | The GA tables a sync fills from one GA4 property and the move every GA4 connection write runs, plus `resolveCurrentGa4PropertyId` (see "GA4 property-bound data") |
| `src/connection-history.ts` | Moves a project's rows of one connection into `archived_connection_history` and back, for Search Console, Bing (`src/search-site-change.ts`) and GA4 (`src/ga-property-data.ts`) |
| `src/ga-search-landing-pages.ts` | GA4's Search Console landing-page snapshot: the sync's persist / failure writers and `GET /ga/search-landing-pages` (see "GA4 Search Console landing pages") |
| `src/ads.ts` / `src/ads-live-delivery.ts` | OpenAI ads (ChatGPT ads) routes; pure live-vs-stored comparison engine |
| `src/traffic.ts` / `src/ai-referral-status.ts` | Server-side traffic ingestion routes; shared `ai_referral_events_hourly` read conditions |
| `src/ai-referral-arrivals.ts` | AI-referral arrivals at ingest: `planAiReferralArrivals` finds a batch's follow-ons (later same-site requests of a visitor who arrived from the same engine within 30 days, here or in a stored batch, and landings whose own later request reached ingest first) for `buildTrafficProbeReport`, and `saveAiReferralArrivals` merges the batch's arrivals into each visitor's stored list (`ai_referral_visitors`, an HMAC of IP, user agent and engine under the journeys secret; nothing is stored without it, and follow-ons are then found within the batch only). Every traffic writer (pull sync, backfill, push and Queue drain) plans before its rollup and saves in the same write transaction. |
| `src/keyed-visitor-state.ts` | `keyedIdentityHash` (the namespaced HMAC behind every keyed per-visitor store: scanner clients, agent journeys, AI-referral visitors) and `chunks` for chunked `inArray` reads. |
| `src/traffic-pages.ts` | `GET /projects/:name/traffic/pages`: per page path, AI crawler hits (verified apart), search-engine crawler hits, AI user fetches, AI referral arrivals and the sweep answers citing the page, split non-brand / branded / unclassified, over one window. Traffic comes from the three hourly rollups (Location redirects counted apart as hops, search engines by `SEARCH_ENGINE_CRAWLER_BOT_IDS`); cited answers from `scanCitedPages` with `range` and `classify`, so it selects the same answers as the cited-page reads. Both halves join on `trafficPagePath` (`packages/integration-traffic/src/rollup.ts`), so a cited link and a stored path of one page meet. Only the project's own sites join. Traffic rows keep no host, so an Advanced project reads project-wide (`scope.unavailableDimensions`); its classes come from the plan's frozen assignments. `engine` narrows traffic to the engine's operator's rows (`ANSWER_ENGINE_IDENTITIES`; a kind `operatorTrafficKinds` gives the operator no rule for is null, never 0) and cited answers to its sweep providers (`scanCitedPages` `providers`). The cursor carries the window, and every parameter but `limit` is bound to it (`engine` only when present, so cursors without it still page) |
| `src/traffic-samples.ts` | Stored diagnostic sample rows with project/source scope, bounded paging, and viewer/embed restrictions. |
| `src/agent-journey-capture.ts` / `src/agent-journeys.ts` | Retained user-triggered agent requests and inferred sequences; bounded list/detail reads with independent operator verification and current-plan Property attribution. |
| `src/agent-scanner-bursts.ts` | Scanner bursts at ingest: `planScannerBursts` marks an IP's other agent requests within 10 minutes of a scanner probe, reading and `saveScannerBursts` writing each client's probe window (`agent_scanner_clients`, keyed by an HMAC of the IP). |
| `src/journey-corrections.ts` | One-time corrections of stored journeys when the rules change, run by the server's traffic reclassification: `correctBackgroundCallJourneys` (background calls never open a visit or count as an AI arrival) and `mergeSplitJourneyVisitors` (a visitor seen from a second IP joins the first). |
| `src/journeys.ts` | AI visitor journeys: `recordJourneyBatch` (a savepoint inside every traffic write: pull sync, backfill and push) around `persistJourneyBatch`, `enforceJourneyRetention`, `journeyVisitorKey`, and the stored `/journeys`, `/journeys/summary` and `/journeys/:visitorKey` reads (see "AI visitor journeys"). |
| `src/traffic-analytics.ts` | Full-window stored crawler, user-fetch and referral aggregates, exposed through `/traffic/analytics`; detail-row caps do not limit totals, operator/path/product breakdowns or history. `period` is read-selection identity, not execution tuning. |
| `src/referral-assessment.ts` | DB-only project/source burst diagnostic. Raw headlines unchanged; grouped candidate counts and separate adjusted estimate, with GA quotient coverage limits. |
| `src/technical-aeo.ts` | Agent Readiness routes (canonical `/agent-readiness`, deprecated `/technical-aeo` alias) |
| `src/webflow.ts` | Guarded project Webflow connection and live status. The config store binds credentials to project IDs. Use the shared guarded client for new Webflow routes and the shared probe for connection verification. Status verifies site and CMS reads. Public delivery needs a separate check. |
| `src/webflow-read-routes.ts` / `src/webflow-read-service.ts` / `src/webflow-evidence.ts` | Live, project-scoped inventory and content reads. Keep the staged and live CMS sources separate. Only site-verified resource IDs can reach detail calls. Cursors bind the project, site, selection and provider revision. Inventory URLs are candidates. Probe public delivery separately. |
| `src/webflow-release-routes.ts` / `src/webflow-release.ts` | Item-only release and withdrawal. Require `webflow.publish` and share the staged-item destination lock. Verify API publication and public delivery independently with the shared HTML reader. |
| `src/webflow-draft-routes.ts` / `src/webflow-drafts.ts` | Staged CMS writes and private preview. Verify project, site, collection and locale before using the captured mapping. Fence create attempts in SQLite and verify each sent field with a staged read. Reuse the staged revision check and guarded client for further CMS operations. |
| `src/trends.ts` | `GET /projects/:name/trends?surface=`: the stored levels a dashboard tab's trend card leads with, each over the window with its change since the window's first reading (see "Trend reads") |
| `src/technical-aeo-issues.ts` | Stored coded-finding, independent-defect, and cross-page issue aggregation with bounded examples and cursor-paged membership |
| `src/measurement-property-evidence.ts` | `GET /projects/:name/measurement-property-evidence`: one Property's cursor-paged evidence |
| `src/discovery/routes.ts` / `src/discovery/orchestrate.ts` | Tracked-basket discovery routes; `executeDiscovery` orchestration (rules: `src/discovery/AGENTS.md`) |
| `src/doctor.ts` / `src/doctor/registry.ts` / `src/doctor/runner.ts` | `GET /doctor`, `GET /projects/:name/doctor` → `DoctorReport`; `ALL_CHECKS`; `runChecks()`, `matchesCheckId()` |
| `src/doctor/checks/*.ts` | Individual `CheckDefinition`s (rules: `src/doctor/AGENTS.md`) |
| `src/bing-sign-in.ts` | Signing in to Bing Webmaster Tools: `POST /projects/:name/bing/oauth/connect` and the public `GET /bing/callback`. The decisions are pure and proved: `bingAccountLacksSite` (the account cannot read the site in use), `bingSignInAction` (may this sign-in still be saved) and `bingSiteChoice` (the site the connection reads after it) |
| `src/bing.ts` / `src/bing-data.ts` / `src/wordpress.ts` / `src/intelligence.ts` / `src/backlinks.ts` | Bing Webmaster Tools (connection, coverage, indexing; `bing-data.ts` holds the `bing-sync` trigger, stored Bing reads, live Bing drill-downs and `POST /bing/sitemaps`), WordPress, intelligence insight + health snapshot, and Common Crawl backlinks routes |
| `src/indexnow.ts` | IndexNow (`integration-indexnow`): `GET`/`PUT`/`DELETE /projects/:name/indexnow` (the key, shown only as its preview), `POST /indexnow/submit` and `GET /indexnow/submissions`. Keys are credentials: the host passes an `IndexNowKeyStore` (`canonry serve` keeps them in config.yaml); without one, status reads work and saving or submitting refuses with `indexnow-store-unavailable` (`apps/api` today). Submit takes named URLs or the sitemap (`fetchSitemapEntries` in `measurement-sitemap-fetch.ts`; `since` keeps pages whose `<lastmod>` is on or after it), requires the exact preview `approvalDigest` for sitemap sends, refuses URLs outside `effectiveDomains` or the key directory, rechecks project and key before each send and retry, groups the rest by host, checks each host's key file through the guarded fetch (loopback only with `allowLoopbackWebhooks`), sends up to 10,000 URLs per request, and stops a host at the first request IndexNow does not take. Each sent request is one `indexnow_submissions` row; a dry run checks key files and records nothing. The key never reaches an answer, a row, an audit diff or a log: every string that could carry it goes through `redactIndexNowKey`. `indexNowConfiguredKeyFile` is the key file status and the `indexnow.key-file` doctor check both name. Tests: `test/indexnow.test.ts` (a loopback site and IndexNow's captured answers). |
| `src/sitemaps.ts` / `src/sitemap-coverage.ts` | `GET /sitemaps`: the site's sitemaps (latest Agent Readiness audit scan) against the stored Google and Bing lists; the pure comparison that decides what each engine is missing |
| `src/visibility-report-queue.ts`, `src/visibility-report-worker.ts` | One lazy worker per server for large file-backed visibility reports. Resolve the project before enqueueing and recheck the ID and name in the worker's read transaction. In-memory databases, caller-supplied handles and open transactions stay inline. The source bootstrap uses tsx. The installed package ships a compiled entry. |
| `src/visibility-report.ts` | Stored-evidence `GET /projects/:name/visibility-report`. A Simple read selects sweeps, not rows: `simpleSweeps` joins sibling runs that share `createdAt` and each measured its own location (`--all-locations`, #480) into one result, with location-scoped slot ids; a location filter keeps the runs of that location first, and a pinned `runId` reads exactly that run. `previousSimpleSweep` / `previousEligibleVisibilityRun` use `notProbeRun()` and ignore the date window and pinned run; a sibling is never the previous sweep. An unreadable predecessor omits `comparison`. |
| `src/overview-what-changed.ts` | `whatChanged` on `GET /projects/:name/overview`, Overview's "What changed": lost and gained mentions and citations in the latest check (`lostMentions`, `gainedMentions`, `lostCitations`, `gainedCitations`), each query counted once per signal and direction and the two signals counted apart, plus queued and running non-probe sweeps and the rows the dashboard and `canonry overview` list. Simple compares each answer with its slot's previous check (the newest earlier non-probe answer of the same tracked query, engine and place, any run status). The place is `answerPlace` in `src/helpers.ts`, which the change webhooks share: the location the answer used, else the one it was asked from, so an engine that ignored its location is never compared across locations. A lost mention is mentioned there and not now, and a gained one the reverse, resolving both with `snapshotMentionObserver`, as the change webhooks do: an answer never checked for a mention moves neither way. A lost citation is cited there and not cited now, and a gained one the reverse, both read through `readCitationState`: an answer without sources moves neither way. The previous checks come from one `ROW_NUMBER()` query over at most 100 earlier runs, never a walk: a slot with no earlier answer is new, not a change, and adds no read. Duplicate answers for one slot (a retried request) resolve to the one that used its location, then the newest, on both sides. Rows come from contracts `whatChangedProjectItems` and runs in progress from `isWhatChangedActiveRun`, which the dashboard shares. Advanced compares each Property's answer in the sweep the coverage headline reads (`readOverviewVisibility`, which reconstructs it once for both) with the eligible sweep before it, gated by the report's `pairContinuity` and its partial rule; an unknown mention or incomplete or unmeasured citation is never lost or gained. It keeps the losses and gains of `advancedSignalTransitions` (`src/advanced-signal-changes.ts`), the same per-Property transitions the change webhooks send (`readAdvancedSignalTransitions`), so an alert never names a change What changed does not show. Both honour the overview's `location` and `since`. Tests: `test/overview-what-changed.test.ts`. |
| `src/measurement-scope-options.ts` | `planScopeOptions` is the single scope-option builder. The visibility report calls it with `marketLinks: true`; the query-tracking workspace calls it with `marketLinks: false`. |
| `src/provider-batches.ts` | Reads over `provider_batches`: the run detail's `providerBatches`, `runHadProviderBatch` (fill age), `hasOutstandingProviderBatch` (scheduler `batch-pending`). Writes belong to the job runner and the poller. |
| `src/snapshot-evidence-fingerprint.ts` | The one evidence fingerprint measurement cursors pin. It excludes the dispatch provenance columns so their addition never invalidates a cursor. |
| `src/guarded-fetch.ts` | `createGuardedFetch`, the one `fetch` for a URL this instance did not choose (an operator's WordPress site, a traffic plugin endpoint, a sitemap). Each request and each redirect hop is checked with `resolveWebhookTarget` and dialed only at the checked addresses, falling back from one to the next (pinned undici `connect.lookup`; Host, SNI and the certificate keep the hostname). Each instance keeps one pinned agent per origin and checked address set, so a keep-alive connection serves only requests whose own check returned those addresses; never share one agent across checks. redirects follow the fetch rules for methods and drop Authorization, Cookie and Proxy-Authorization across origins. Use `honorErrorRedirect: true` to respect `redirect: 'error'` and prevent a request from reaching any redirect target. `allowLoopback` admits the URL the caller asked for and a redirect from a hop on loopback, never a redirect from a remote site to loopback, which would carry the request body into a service that listens only on this host. A refusal throws `EgressRefusedError`, whose `redirected` says whether the refused target is the URL the caller asked for or a redirect the site chose; a name with no address, a redirect loop or an invalid Location throws `EgressFailedError`. The WordPress publishing and traffic routes map a refused URL to `VALIDATION_ERROR` (traffic as `WordPress baseUrl rejected: …`, like its own pre-check) and a refused redirect or an `EgressFailedError` to `PROVIDER_ERROR`, because then the site failed, not the caller's input. Its per-hop loop is one of five: `requestFollowingValidatedRedirects` (`measurement-sitemap-fetch.ts`: byte cap, one deadline, GET only), `probeSiteReachability` (status only, every address), and in packages/canonry `fetchSiteText` (`site-fetch.ts`: one redirect, HTML only) and `resolveSiteAuditRootUrl` (`site-audit-root.ts`: same site, no downgrade) dial with `node:http` or `node:https` and report differently, so a change to which statuses redirect or to the per-hop check goes in each. Pass it on every call (`fetchImpl` on the WordPress connection and the traffic pull), never only at connect: a check followed by global `fetch` is undone by DNS rebinding and by redirects. It uses undici's own `fetch`, so a `globalThis.fetch` stub (and the test fetch guard) does not see its requests; the shared test setup blocks the `dns.resolve4`/`resolve6` queries behind it instead, so stub those for a name and test against a real local server. |
| `src/egress-policy.ts` | The one outbound address policy: `blockedAddressReason` and `isLoopbackAddress`, both decided by the address bytes. `resolveWebhookTarget` (`src/webhooks.ts`) and `resolvePublicHttpTarget` (`resolveMeasurementSitemapTarget`) classify every resolved address with it, so add or remove a range here, never in a gate. `allowLoopback` admits loopback by its bytes only. Both gates are tested against `test/egress-address-fixture.ts`. `resolveWebhookTarget` answers `localhost` and `*.localhost` with 127.0.0.1 and ::1 without asking DNS (RFC 6761), because its `dns.resolve4`/`resolve6` queries never read the hosts file. |

### Webflow SEO evidence

`webflow-seo-page.ts` resolves a Webflow resource through project inventory before any public request.
Only an explicit public section enables guarded HTML retrieval. Keep CMS values, page DOM, server HTML,
and saved Agent Readiness evidence distinct. The public reader sends no site token and never follows
links, image sources or JSON-LD contexts. The saved crawl join uses the exact URL and published attempt.
Cursors bind the resource, authorized selection and evidence revisions. Page size only changes the window.

`webflow-snapshot-routes.ts` separates explicit collection from replay. Only sync may read Webflow
and public HTML. Store the projection from `webflow-snapshot-evidence.ts` and capture existing
project signals at collection time. Context and changes must use the active connection identity
and stored observations. Keep project totals separate from URL evidence. Use a complete catalog
before reporting removals and keep the cursor bound to the original snapshot and filters.

## Patterns

### Routed providers and answer services

Route families come from the host's adapter descriptions (`ProviderAdapterInfo.routes`, `profiles`, `kind`); `index.ts` derives them once (`routeFamiliesOf`) and passes them to every plugin that resolves provider names. Validate explicit selections with `invalidProviderSelections(names, available, adapters, workflow)` and check route authority with `assertProviderRouteScope(..., families)`; every "all configured" expansion and every `runnableProviders` call takes `routeFamilies`, so a routed connection never joins an implicit roster. An answer service accepts only a key on `PUT /settings/providers/:name` (no base URL, no model). `/settings` lists each answer-service connection and one entry per profile from its descriptor; engine entries keep their exact shape. Research defaults never pick an answer service, and research and run snapshot DTOs carry `evidence` only when it was recorded.

### OpenRouter measurement routes

OpenRouter credentials belong to the `openrouter` connection. Sweeps select fixed `openrouter:vendor/model` routes; the connection alone is excluded from automatic sweeps. `provider-models.ts` resolves route descriptors from the connection metadata, and `/settings` exposes both the connection and selectable model routes through the existing catalog. Model routes keep independent snapshot/manifest identities while account admission and fill quotas share `providerConnectionName` from contracts. `run-queue.ts` and the draft compiler freeze each route's model and reject conflicting overrides.

Adding a routed model is model selection and requires `settings.write` through `assertOpenRouterRouteScope`. Runs, query generation, schedules, research and Advanced contexts may select routes already saved on that project with their normal action scope. Draft edits preserve previously authorized routes; publishing a route outside the project's saved roster requires model-choice authority.
Ad hoc `/snapshot` has no saved project roster, so any explicit OpenRouter route requires `settings.write`.

Draft engine changes preserve existing location overrides, including an explicit empty location list. Rerouting uses `frozenMeasurementDraftExecutionKeys` from the draft compiler to reuse matching executions across Properties and remaps market edges to those keys. Identical provider work must not acquire a second execution key that the queue deduplicates but reports still expect.

### Provider connection lifecycle

`GET /settings/providers/:name` is a stored-only install-administrator read; it never discovers models or tests a key. Hosts expose credential-free configuration through `getProviderConnections`; the same details appear in `/settings` only for install administrators. `provider-settings-usage.ts` counts distinct projects from explicit/inherited Simple selections, schedules, published Advanced execution nodes and authoring drafts. Routed selections resolve to their connection while their exact provider identifiers remain in the usage rows. This preview never rewrites Property, Target, market, query-class or historical scope. A project whose saved plan or draft cannot be parsed is listed under `usage.unknown` with its unreadable sources (a schedule follows its plan), never counted as unused and never failing the read; `impactRevision` covers that list.

`/settings` never fails because the connection list cannot be built: it omits `providerConnections` and returns `providerConnectionsUnavailable` with a typed `reason` (`config-unreadable` when `config.yaml` cannot be read, `internal-error` otherwise, the raw error only in the server log), keeping every other section. Per-connection reads and writes still refuse an unreadable config with a 400 that carries `details.reason`.

Each connection carries `lastTest` (`ProviderConnectionLastTestDto`) on `GET /settings/providers/:name` and in `/settings` `providerConnections`: the host's stored latest test of its active settings, kept through the test route's `record`. It is null when no test has run since the key, endpoint, model, Vertex project, region or credentials, or CDP endpoint changed, and a disconnect forgets it; request-limit, batch and pricing edits keep it. Hosts that keep no test history omit the field.

Existing provider PUT preserves omitted settings. Explicit `reset` removes model, endpoint or individual quota overrides; only Local permits optional key removal, and its required endpoint cannot be reset. Browser endpoint changes retain `/settings/cdp`; generic lifecycle mutations use only host-advertised capabilities. Reset and DELETE require both `settings.write` and install-administrator authority. Hosts without lifecycle hooks return `NOT_IMPLEMENTED`, never a success inferred from a stale summary.

DELETE preserves projects, plans, schedules and historical results. `expectedImpactRevision` binds the inspected configuration revision, project usage, host uses and blockers; stale impact returns `OPERATION_IN_PROGRESS`. The route forwards the current host revision so the host can check the saved configuration again immediately before mutation and enforce outstanding-batch guards. PUT's `expectedRevision` is the same configuration precondition. These are concurrency identity guards, not execution tuning; neither operation reuses provider work. Vertex credentials, batch configuration and pricing remain host-managed, and endpoint URLs with private fields must be withheld or redacted by the host.

### Run admission

Visibility admission is locked by `(projectId, kind)` in `queueRunIfProjectIdle`
and the all-locations transaction. Unrelated run kinds may overlap. A location
fan-out remains one atomic admission; a second visibility sweep is refused until
all its active siblings finish. `RUN_IN_PROGRESS` includes the kind and blocking
run ID. Keep existing per-kind deduplication and shared provider limits.

Both admission points (the queue helper and the all-locations fan-out) decide
a visibility run's providers through one function, `providerAccountAdmission`
(`src/run-queue.ts`), over `heldProviderAccounts`: a provider the new run would
call (`providersARunWouldCall`: its roster less what this host cannot run) is
held back when it has a stored `code` of `PROVIDER_AUTH` / `PROVIDER_BILLING` in
each of its last `PROVIDER_ACCOUNT_FAILURE_STREAK` runs that called it. When
every provider is held, the run is refused with `PROVIDERS_FAILING` (422).
Otherwise the held ones are skipped: frozen on the run as `skipped_providers`
(`RunDto.skippedProviders`, each with its streak), never dispatched by the job
runner, and stored in its error with `skipped: true` and their account code, so
the run ends partial. The frozen simple definition and the plan manifest still
list them, so their slots read as missing and no series breaks.

Streaks are per provider over the project's newest runs (probes included,
ordered `createdAt, id`): a run that lists the provider with another code, or
in which it answered (a snapshot exists), ends its streak; a run that does not
list it and in which it did not answer did not call it and is skipped. A
`skipped: true` entry is not a call either, but its run's `skipped_providers`
streak vouches for the streak then, so the walk stops there instead of paging
back through every skipped run (a fill that later calls the provider replaces
that entry with its real outcome). It is a backoff, not a block:
`PROVIDER_ACCOUNT_RETRY_HOURS` after a provider's newest failure finished
(`finishedAt`, else `createdAt`) it is called again, so out-of-band fixes
(console top-ups, config.yaml edits) recover on their own; a refusal's
`retryAfter` is the earliest provider's. A `provider.created` audit row, or a
`provider.updated` one whose diff shows a new key (`apiKeyRotated`), Vertex
project/region or changed credentials (`credentialsChanged`), model,
endpoint or configured state, after the oldest run of that provider's streak
releases it at once; a quota-only edit does not. Probes are never held back.
`force: true` skips the check and calls every provider; it is admission only,
never identity, never stored. The dashboard deliberately has no force control:
it shows the refusal, and the retry interval or a settings change recovers.

The queue helper returns `{ refused }` after the schedule claim, so a refused
calendar slot is spent, not retried every tick; `POST /runs` turns it into that
project's error row. With `auditRefusal` (the scheduler passes it) the first
refused slot after the newest failure writes one `run.refused` audit row and
returns `refusalRecorded`; later slots of the same refusal write nothing. An
all-locations fan-out counts each location as a run and freezes one decision on
every sibling. `runAdmissionState` is the read side, from the same streaks for
a sweep as the scheduler starts it: `admission` on `GET /projects/:name/runs/latest`
and on the overview's `latestRun`, and alone on `GET /projects/:name/run-admission`
(the dashboard notice). Those reads default to the scheduled roster;
`manualAdmission` beside `admission` on latest-run/overview reads and
`run-admission?selection=manual` describe an unfiltered manual launch using
the project's providers instead of a schedule override. `selection` is
read-selection identity, not tuning. Both selections use the active v2 plan's
frozen providers. Codes come from `buildProviderRunError`, which
classifies the raw provider message: never re-classify a stored `message`,
which has lost markers such as Gemini's `RESOURCE_EXHAUSTED`. Tests:
`test/run-provider-account-guard.test.ts`.

Extend the native HTTP completeness and admission scenarios for both
portfolio kinds. Use one clock and a table of stored runs for the exact
24-hour edge, batch finish-time anchor and fallback. Control the real Date
clock for queue timestamps and batch-gap fills. Keep test-only time parameters
out of production.

### Batch dispatch (queue time)

After account holds remove providers, an explicit batch request still needs
at least one called provider that can batch. `dispatchAfterProviderAdmission`
checks this in the queue and the bulk pre-pass, so a held sole batch provider
cannot silently turn an explicit batch request into an entirely synchronous
run. `details.skippedProviders` explains those holds alongside
`details.ineligible`; a fully held roster keeps its `PROVIDERS_FAILING`
refusal. The bulk pre-pass passes `force` and the queue timestamp too.

`queueRunIfProjectIdle` freezes which providers batch into `runs.provider_dispatch_modes` inside the queue transaction, after the stamp. The rules are `resolveRunDispatchModes` in contracts; do not re-derive them. A scheduled run reads the project's `providerDispatchModes`. A manual or API run batches only on `dispatchMode: 'batch'`, and a batch request no provider can honour is a 400 whose `details.ineligible` names each reason. `POST /runs` runs the same check in its pre-pass, so one project's refusal is its own error row. `dispatchMode` is TUNING, not identity: it stays out of `measurementExecutionIdentity`, and the trigger routes never reuse an in-flight run. `providerDispatchModes` on project writes follows `providerModels` (key validation, pruning), except that `pruneProviderDispatchModes` also keeps the engines an Advanced project's active v2 revision measures (`activeRevisionProviders`): its runs measure those whatever `providers` lists, so simple and custom portfolios both keep a preference for every engine their runs measure. An omitted value leaves the stored preference untouched on PUT and apply. Fill age counts from `finishedAt` for a run with any `provider_batches` row (`runFillAgeAnchor`). The run detail's `usage` comes from `summarizeRunUsage`. `DELETE /projects/:name` awaits `cancelRunProviderBatches` for each run with a `submitted`/`ended` batch FIRST, before `onProjectDeleting` and its transaction, because the cascade removes the only rows holding the provider's batch id. It is best effort and never blocks the delete. Those awaits are the handler's only suspension point, so it re-reads the project by id after them: when a concurrent DELETE committed meanwhile, it answers the missing-project 404 without calling `onProjectDeleting`, writing an audit row or running a rollback (test: `test/project-delete-provider-batches.test.ts`). Keep every other side effect after that re-read, with no await before the commit. See `docs/batch-mode.md`.

### Simple measurement provenance

`captureSimpleMeasurementDefinition` stores resolved inputs before a simple run calls providers.
Capture requires a running, planless `answer-visibility` run and project-owned query IDs.
First capture is refused if the run already has stored answers.
Probe and advanced runs do not receive this definition.
Identical capture is idempotent. Changed capture fails before provider work, except `identity.qualifiedAliases`, which replay keeps from the first capture (it changes only what sentiment tells its evaluator, never provider execution). A captured list must equal `resolveProjectQualifiedAliases` over the captured aliases and competitors.
The checksum includes capture time. It is not a cross-run comparability key.
Historical runs receive no inferred definition. `visibility-report` reads this storage and labels older results as unclassified.

### Query control and visibility

`query-tracking` owns workspace, preview, and commit for simple sites and v2 portfolios.
Commit requires the exact workspace version and preview token. A no-op must not publish a revision.
Before changing catalog rows, commit calls `assertNoActivePlanlessSweep` inside its write transaction, including when an Advanced plan was published after a simple sweep queued. Plan-only edits and no-ops remain available.
Query identity uses normalized text and prefers the ID already bound by the active plan.
Publication starts zero provider calls. Existing drafts become stale through their normal base-version guard.
Research rejects normalized duplicate queries before dispatch while preserving accepted text exactly. Research templates must be project-configured; editor and server expansion share declared bindings, and saved provenance remains immutable.
Every `/queries` response row carries `queryClass` from `readQueryClasses` (`src/query-class-read.ts`), so the list and the response to a write agree. A project with no active plan, or with an active schema v1 plan (which stores no class), is classed from the query text by `compileQueryClassifier(effectiveBrandNames(project))`. A project with an active schema v2 plan reports the class stored on the query's assignments in that revision and never falls back to the text. This is the `schemaVersion === 2` gate `analytics.ts`, `visibility-stats.ts` and `competitor-landscape.ts` use, so the list shows the class those reads count the query under. `null` means no single class: no usable brand name, no assignment, assignments under both classes, or a revision that cannot be read (a list read must not fail over it). Tests: `test/query-class-list.test.ts`, `test/query-class-parity.test.ts`.
`visibility-report` owns metrics, denominators, scope, provenance, trends, and paginated evidence.
Its `populations[].breakdown.providers` uses the same frozen, class-filtered answer slots as each population summary. `/overview.mentionCoverage` projects all class summaries from one report read; non-brand is the collection headline, with branded separately available. The internal `includeHistory: false` option preserves selection while reconstructing only that sweep; it is not an HTTP parameter and must not truncate report trends. The legacy `scores.mention` remains pooled for API compatibility and must not be a fallback for the scoped headline.
`GET /projects/:name/overview-summary` is the compact portfolio read: the same canonical coverage, sentiment and What changed, plus citation pressure and sidebar status from the latest whole sweep. Keep its displayed values aligned with `/overview`; project-detail history, integration scores and suggestions belong to the full read.
Both overview reads select the latest measured v2 sweep, preferring the active revision chain. Skip missing or unreadable manifests and unfinished slots for both that sweep and its chronological predecessor. A saved answer with incomplete source capture still fills its slot. Explicit visibility reports keep the selected run's missing-answer evidence.

`GET /projects/:name/run-preview` projects only the default full manual launch through `run-queue.ts` preparation/admission, without writes or provider calls. `expectedRequestCount` counts planned slots; `requestCount` excludes unavailable engines and held accounts. Preserve every Advanced assignment and its class even when equivalent execution nodes collapse to one request. Preview and launch share saved-default location resolution. A never-published draft that an operator has edited (ETag version above 1) blocks manual and config-apply sweeps rather than silently measuring the Simple library; a draft only opened (the seeded version 1) does not, scheduled sweeps keep measuring until publication (a refused scheduled sweep has no one to tell and would leave a gap), and explicit probes retain their operator-check semantics. The setup read exposes the same predicate as `requiresPublication`. Deactivation permits Simple sweeps while preserving drafts, so `mode: draft-only` alone is not a launch blocker.
Mention coverage excludes unattributable answers (no verified mention of the rate's Properties, at least one unresolved) from both numerator and denominator and reports them as `unattributed`; it is `identity-ambiguous` only when none remain. `measurement-report.ts` (`attributableMentionRate`) and `visibility-report-reader.ts` (`mentionRate`) must keep the same rule, and any other missing mention signal still withholds the rate.
Citation coverage excludes saved answers whose source capture was incomplete from both numerator and denominator, even when a positive was captured, and reports them as `unchecked`. It also excludes answers from an engine that returns no sources (a local model) and reports them as `citationNotMeasured`. With no answer left to check, the rate is unavailable as `citation-not-measured` when every answer came from such an engine and as `evidence-incomplete` otherwise; a missing answer (an expected slot with no observation) still withholds the rate. `measurement-report.ts` (`indexedScopeCitationRate`, `coverageRate`, both through `citationRateOverBasis`) and `visibility-report-reader.ts` (`citationRate`, competitor rows included) must keep the same rule, both through contracts `rateOverCheckedAnswers`; mention coverage uses `rateOverChecked`. Simple runs read citation state from stored cited domains, so they are never unchecked. The report keeps what an unchecked answer's saved links cite visible without counting it: each query row's `uncheckedSources` (`uncheckedSourceEvidence`, limited to the row's own Properties) and the summary's `notMeasuredUnchecked`, the Properties whose mention was measured and whose citation is unknown only because of such an answer (a subset of `outcomes.notMeasured`, which stays identical to the overview's partition).
Historical trends use the shared compact measurement signals. Reconstruct detailed answer/source evidence only for the selected run; preserve frozen-manifest validation, selectable older evidence, and immediate visibility of changed or deleted snapshots. Do not share request-specific summaries across callers or selections.
Groups select properties. Markets select frozen `reportingScopes` execution edges. Group breakdown rows use the same selected population as direct group summaries; navigation metadata alone never adds a market filter.
The measurement overview's `scope=market` (`marketKey`) selects the same exact market edges (`resolveMarketScope` in `measurement-overview.ts`); its `scope=group` keeps every edge of the group's Properties. The response `scope.kind` names which one was read, so a group figure never stands for a market.
`measurement-overview`, `measurement-changes` and `measurement-report` default to `MEASUREMENT_DEFAULT_QUERY_CLASS` (non-brand). `all` pools both classes and is served only on request. A v1 revision records no class: its report echoes `queryClass: null` and refuses a named class. Property evidence and competitors still default to `all` over HTTP; MCP sends non-brand for them.
Sentiment's identity verdicts override name matches (`src/sentiment-mention-identity.ts`, `docs/sentiment.md`). A Simple snapshot's `mention_identity` is `wrong-subject` when the latest completed result that judged identity said so, and its stored `answer_mentioned` is false. Every reader that turns a project name match into a mention passes the stored verdict through contracts `countsAsMention`: the read-time helpers in `helpers.ts`, mention share inputs, `visibility-compare`, the Simple visibility report, the stored recompute (`backfillProjectAnswerMentions`) and `canonry backfill`. The snapshot input types make `mentionIdentity` required, so a new reader cannot silently skip it. The stored recomputes read and score a page before they write it, and the server's sentiment worker can store a verdict in between (`canonry backfill` runs in another process), so they hand each page to `writeRescoredSnapshots`, which writes it in one immediate transaction: it re-reads the `mention_identity` of each answer whose mention they changed, under the write lock, and decides the mention with that. The results export carries both columns as stored (`mentionIdentity`, `wrongSubjectTargetKeys`). Advanced readers drop the Properties in `wrong_subject_target_keys` through the report kernel (`MeasurementObservationInput.wrongSubjectTargetIds`, `resolveMentionIdentity`) and `createTargetMentionReader`. `refreshSnapshotMentionIdentity` writes `mention_identity` and `wrong_subject_target_keys`, in the sentiment worker's completion transaction, after `canonry backfill answer-visibility` rewrites answer text, and once per repair version on local startup; nothing else writes them. It counts only results whose `source_text_hash` matches the answer's current text. Only `wrong-subject` changes a mention; `ambiguous-subject` never does.

A clarifying answer ("which X do you mean?") names a Property only when the answer cites that Property's own page or the Property's branded query names it (`queryNamedTargetIds` in `measurement-report.ts`, read with the answer's longest-name matcher). A non-brand or unclassified (v1) assignment never settles it: a non-brand query containing the name uses it as a place. `prepareReport` reads the branded edges; `createTargetMentionReader` takes the frozen query text with the answer's branded target ids. A multi-entity answer and a Property with `identityAliases` keep their stricter rule.
The optional `marketKey` intersects a project, group, or property selection with exact market edges before every report section and answer read. It participates in cursor identity. Explicit `reportingScopes.groupKey` links navigation; never infer it from overlapping properties.
Display-only revisions and additive reporting scopes use the comparable chain only when every existing market population and all other measurement semantics remain exact. Material changes read prior evidence through its own frozen plan.
Never infer a market from a group label or reuse the browser's global run drawer parameter.

### Project setup read

`src/project-setup.ts`: `GET /projects/:name/setup` (`ProjectSetupDto`) is the one read behind the dashboard's setup tracker, `cnry project setup` and `canonry_project_setup`. It is stored-only: no provider call, crawl or write.

- Each track's `state` is the status of the project's latest non-probe run of its kind (`site-audit`, `answer-visibility`; `createdAt, id` descending), or `not_started`. No setup-only states and no browser state.
- Agent Readiness progress is the scan's own progress read (latest attempt, `siteAuditRunPhase`) plus the page budget frozen in `site_crawl_run_requests`; its result is that run's scorecard. A scan that scored no page has no score. Return its stored diagnostic and any partial crawl's recorded termination together.
- AI Visibility `blockedBy` is `previewManualRun`'s `blockedReason` (Simple and Advanced), forced to null while the check is queued or running; `run-in-progress` (a probe) blocks nothing. Progress reads the saved answers and `runs.planned_answers`; `result` counts come from `summarizeRunQueryCounts`, as the run detail's do, the AI track reads the latest check as one sweep when its runs measured every location (siblings grouped by `simpleSweeps`, listed in `runIds`), and `baselineRunId` names the first check to finish with a result in every state (`firstResultRun`, which also decides `complete` and dates `firstResultAt`, so "first" means one thing); `error` is `formatRunErrorOneLine` of the stored error, and `failedEngines` is that error's per-provider entries (`code`, `message`, `skipped`), sorted by provider and null unless the check failed. Clients word the next step with `providerFailureRemedy` (contracts), never by parsing `error`.
- `nextAction` follows row order: the scan (`run_agent_readiness`, `retry_agent_readiness`), then the check (its blocker's action, `run_ai_visibility`, `repair_ai_visibility`), then `wait`, then `open_project`. Tests: `test/project-setup.test.ts`.

### Declarative query replacement

For an edited list, send `{ replacement, expectedQueries }` on `PUT /projects/:name/queries`. Check the exact saved text set under the same immediate transaction as the write, before changing rows or auditing. Reject a mismatch with `CONFLICT`. Only unconditional callers send `{ queries }`. Keeping these forms disjoint ensures older servers reject guarded requests. Both forms retain the assignment guard.

`src/query-replace.ts`: `replaceProjectQueries` is the ONLY way to declaratively replace a project's tracked queries (used by `POST /apply`, `PUT /queries`, `PUT /keywords`).

- It diffs by `normalizeQueryText`: unchanged texts KEEP their existing rows (ids anchor every historical snapshot's `query_id` FK — delete-all + reinsert orphans the project's whole sweep history).
- Casing-only changes update text in place, incoming duplicates collapse, and only removed rows are deleted (after `preserveSnapshotQueryText`, also exported here, stamps their text onto referencing snapshots).
- Migration v98 relinks snapshots already orphaned by the pre-fix behavior.

### Query identity (one tracked query per text)

A tracked query is one row per `normalizeQueryText` key (trim + lowercase); the `queries` table's unique index is on exact text, so the rule lives in code (`src/query-identity.ts`).

- Every path that adds queries finds a tracked query under any spelling and stores nothing again: `appendProjectQueries` (`POST /queries`, `POST /keywords`; the audit entry lists `alreadyTracked`), `replaceProjectQueries`, the Queries workspace, template apply, and discovery promote. A new creation path must do the same.
- Every path that names a tracked query by text matches the same key: `DELETE /queries` and `DELETE /keywords` remove the row named in any spelling and audit its stored spelling; a run's `queries` scope (`POST /runs`, which `run --query`, probes and the MCP run trigger use) stores the tracked spelling, which the worker looks up exactly; and the Bing `keyword-demand?query=` history reads the tracked query when no demand row has that exact text. A new lookup by text must do the same.
- Previews show what a write does to existing rows: `replace-preview` and the apply preview report `merged` (a stored case variant folded into the kept row, snapshots included) and `respelled` (a kept row stored in the spelling sent). `merged.into` names the kept row by its stored spelling, as `respelled.from` does, so an entry never names one spelling twice.
- Pairs stored before the rule merge on their own, at startup and hourly (`queryRoutes` onReady): the kept row is the one the active plan or draft holds when exactly one spelling is held (so no plan document changes), else the earliest (`keptSpelling`). The others fold into it (`foldSpellings`): their snapshots, query-set items and batch requests move to it and the rows are deleted, with a `queries.merged` audit entry. A group the measurement holds twice, and every group while a sweep is queued or running, is left alone; the `queries.identity.case-variants` doctor check names them. One read of every basket finds the projects that store a pair first, so a project with none never takes the write lock.
- A replace and its preview keep the same row of a group as the merge (`diffStoredProjectQueries`: stored rows earliest first, plus the held ids) and fold the others with `foldSpellings`. Incoming texts are stored trimmed and a blank one is ignored, as an add does.
- A snapshot moved to the kept row keeps the `query_text` it was asked with. Readers of a Simple sweep's frozen definition (`visibility-report`, sentiment selection, the `report.sweeps` doctor check) place each answer through contracts `frozenSimpleQueryResolver`: by its id while the frozen query it names has the answer's text, else by the one frozen query with exactly that text, so a frozen run keeps every slot and figure it had before the merge. History reads follow the kept query; where a run answered both spellings, the timeline's engine and model histories, the change alerts and the intelligence detectors (`oneSnapshotPerKey`) read one answer per run, engine and location: cited, and mentioned, if either answer was. In the timeline and the alerts that location is the answer's own, else its run's (`placeOf` in `history.ts`, `answerPlace` in `helpers.ts`), so an engine that ignored its location keeps one history per run location. A plan run stores no location: its ignored answers share one timeline history, while `answerPlace` reads each one's `requested_context`.

### Portfolio summary aggregation

Prepare the filtered run once with `createMeasurementOverviewEvaluator` and reuse
its attribution indexes for the portfolio and every group. Each group aggregates
its unique answer slots; overlapping property memberships must not multiply the
denominator. Rank all eligible properties before applying `limit`, then calculate
recommendations only for the returned properties. The limit does not truncate
market rollups or change portfolio totals. Keep the evaluator request-local so
run, revision, provider, location, and query-class selections cannot share stale data.

`compact=true` on measurement overview and portfolio summary keeps formatted
tool responses below the page budget, dropping whole rows with resumable cursors.
Portfolio cursors advance only `pageList` (default `weakest-properties`); the first
default page carries bounded top-four summaries of other lists and later pages
omit their rows. `list` selects exactly one complete ranking/market/evidence list
and suppresses sibling row bodies; it is cursor identity, while `limit` is tuning.
Cursors bind revision, run, filters and stored evidence. Compact pages auto-size
up to 50 whole rows when limit is omitted, under the formatted 18k budget using
logarithmic sizing. Omissions are named in `detailsOmitted`. An indivisible row
returns a validation error rather than an empty repeating page. Raw
`compact=false` retains detail fields and uncapped market behavior.

Compact portfolio reads retain the bounded `weakestAnswerSources` summary so an
agent can answer source questions directly. Its explicit basis covers the initial
weakest Property selection plus the complete zero-signal tie; the cursor preserves
that selection when later page limits change.

Compact portfolio reads without `groupKey` expose `weakestMarkets`: at most five
top-level markets ranked over their full run/filter/class populations before
paging, by mention rate, citation rate, then label/key. Both rates must be
available; eligible and excluded counts cover every top-level market. Nested
markets never participate. `tiedAtWeakest.byMetro` groups zero-signal Properties
and never supplies a metro's aggregate rate.

`answers=not-mentioned` filters portfolio evidence and competitor landscapes by
answers where none of the answer's frozen target Properties was named, including
a sibling outside the requested group; unknown identity or missing answer text
cannot establish absence. Simple landscapes apply the same rule to their project
brand. The response exposes the original population, selected answers and unknown
answers. `propertiesNeverMentioned` is independent of citations; `tiedAtWeakest`
requires both signals to be zero. Aliasless withheld never-mentioned counts use
`not_applicable`, not identity ambiguity. Mention-conditioned landscapes retain
counts but withhold competitive shares with reason `answer-selection`.
Cited-domain lists aggregate registrable domains,
deduplicated once per answer, after filtering provider infrastructure hosts.

Competitor landscapes count an answer in the location it was asked for: its own,
or `requestedContext` when the engine ignored it, matched like the visibility
report. `latestCheck` prefers whole runs over a run of chosen queries. A named
run the project does not have is a 404, never a smaller check. `namedInstead`
uses the same matcher and market-bound names as `mentionCount`. A domain outside
them is a 404: an empty list would say it was never named.

### Route file structure

Each file exports an async Fastify plugin function:

```typescript
import type { FastifyInstance } from 'fastify'
import type { ApiRoutesOptions } from './index.js'

export async function myRoutes(app: FastifyInstance, opts: ApiRoutesOptions) {
  app.get('/my-endpoint', async (request, reply) => {
    // handler
  })
}
```

### How to add a new route

1. Create a new file in `src/` (or add to an existing domain file).
2. Export an async plugin function following the pattern above.
3. Import and register it in `src/index.ts`.
4. Add the endpoint to the OpenAPI spec in `src/openapi.ts`.

### Error handling

The global error handler in `index.ts` catches `AppError` instances. **Never catch and manually reply.** Call `resolveProject(app.db, name)` directly — no try/catch, no `resolveProjectSafe` helper.

```typescript
import { validationError, notFound } from '@canonry/canonry-contracts'
import { resolveProject } from './helpers.js'

// ✅ Correct — let the global handler serialize
const project = resolveProject(app.db, request.params.name) // throws notFound on miss
if (!body.queries?.length) throw validationError('"queries" must be non-empty')

// ❌ Wrong — duplicates global handler logic
try { resolveProject(app.db, name) } catch (e) { reply.status(e.statusCode).send(e.toJSON()) }
```

Always use the factory functions from `@canonry/canonry-contracts` (`validationError()`, `notFound()`, `authRequired()`, `providerError()`, …); never hand-construct `{ error: { code, message } }`. A new error code goes in the `ErrorCode` union in `packages/contracts/src/errors.ts` with a factory.

#### A refusal names its cause and the next step

Agents read these errors, and the CLI's text output prints only `message`, never `details`. An error that names a symptom ("unavailable under the current policy", "Quota exceeded", "can only perform operations explicitly granted by its scopes") costs the caller a guess at which limit, setting or state refused them. So for any refusal the caller can act on:

- **The message says the cause and the next step**: which limit, setting or state refused the request, then what to do (the value to change, when to retry, who has to act, or the command to run). Keep the first sentence short and about the cause; doctor alerts and run errors show only the first sentence.
- **The dashboard shows many of these messages, so lead with the dashboard action** (Edit profile, Queries, Settings, Contact the host operator) and put the CLI after it ("From the CLI: `...`"). Shell-quote real names in a command with `shellQuote` so it copies as one argument.
- **A next step must be true for this route.** Do not suggest a scope or command that would still fail: a route whose handler checks a fixed scope declares it in `config.writeScope`, so the narrow-key refusal can name it; without one, the refusal names only what always works. A route that requires an operator key declares `config.operatorOnly`, and an operator write route declares its `writeScope` too (`operator-and-carve-out-refusals.test.ts` probes every registered route and fails on a missing or unenforced declaration, or an operator refusal that names no scope), so a caller without host approval is told to contact the host operator, never to create a key the host has not approved. A carve-out scope that only one kind of key can use (`embed.queries.write`) maps to the scope every other caller needs in `CALLER_SCOPE_FOR_CARVE_OUT` (`auth.ts`). No scope moves a project-bound key out of its project, so the auth hook checks that boundary before any scope gate: another project's route answers "scoped to a different project", and a write whose handler refuses every project-bound key (creating a project, accounts, invitations, an install-administrator surface) declares that refusal's factory in `config.projectBoundRefusal`, the one the handler throws, so every project-bound key gets the same answer whatever its scopes (`project-bound-refusals.test.ts` probes every registered write route and fails on a missing declaration or a different answer to a narrow key).
- **Every command runs as written.** Name each required argument and option, and the file an operation reads (`query-preview <change.json>`); a placeholder such as `<project>` is fine. A step that differs by state branches on it: a held query's recovery depends on whether a schema v1 plan, a v2 plan or the draft holds it. `packages/canonry/test/remediation-commands.test.ts` checks every `canonry …` or `cnry …` command in contracts and api-routes strings against the CLI catalog: in backticks, in double quotes, or bare in parentheses or a sentence. Write new ones in backticks after "From the CLI:". Shell-quote a real name in a command (`shellQuote`); `doctor-command-quoting.test.ts` runs every project check on a project named `acme site`.
- **`details` carries the same in fields**: `reason` (a stable kebab-case cause, such as `seo-budget-exhausted` or `queries-locked-by-run`), `remediation` (the next step, the same text the message ends with), and the facts behind it (the run id, the reset time, the scope it needs, the setting to change where the caller may see it). Assert the code, message and these fields together on the same refusal.
- **Keep the existing `code`.** Agents branch on it, so a clearer cause never changes it. Add a cause as a new `reason`, not a new code.
- **Name only what the caller may see.** Host financial policy stays out (`docs/seo-data.md`): name which limit refused, never its amount or its config key. No other project's ids: say "another project".
- **Build repeated refusals in one factory** in contracts (`seo-errors.ts`, `runInProgress`, `trackedQueriesLockedByRun`, `googleOAuthNotConfigured`, `noProvider` / `noSnapshotProvider` / `PROVIDER_SETUP_STEPS` for a missing answer provider, and `notConnectedRefusal` / `connectSteps` for a source that is not connected), so every route that refuses for the same cause says the same thing.
- **A refusal thrown by a callback or adapter stays a refusal.** Server callbacks (`server.ts`) refuse with a contracts factory, never a plain `Error`: the global handler answers a plain `Error` with a 500 that hides the cause and the next step. A route that wraps a callback's failure (`generationFailure`, the snapshot route, Google Marketing OAuth start) rethrows an `AppError` unchanged and classifies only the rest. `packages/canonry/test/server-config-refusals.test.ts` holds one case per such route.

#### A provider's rate limit is the provider's 502

A provider rate-limiting one of Canonry's own calls (Google, Bing, Business Profile, WordPress, an answer provider), once the client's retries are spent, is `providerRateLimited(message, details)` from contracts: `PROVIDER_ERROR`, 502, CLI exit 2, `details.reason: 'provider-rate-limited'`. Never `quotaExceeded`: that is a 429 and exit 1, which tells the caller the fault is theirs. `QUOTA_EXCEEDED` is for Canonry's own limits on the caller (the request budget, sign-in and telemetry limits, the ads live-delivery limiter, daily caps) and for Business Profile's 0-QPM access-form gate, which waiting does not lift. Test for a rate limit before a 403 branch: Google can send one as a 403 `rateLimitExceeded`, and Bing as a 400 `ThrottleHost`. A raw integration error that reaches the global handler gets the same answer: `errorResponseFor` reads the provider's status from `.status` (from `.statusCode` only for `GoogleAuthError` and `WordpressApiError`, matched by class so a Fastify error is never taken for one) and answers a 4xx rate limit (`isRateLimitError`) with `providerRateLimited`. Check shared mapping in `test/error-response.test.ts` and extend each affected route’s existing refusal scenario for its response.

#### An API that is off, and a refused Google sign-in

Google refuses both with the status it also uses for a missing permission (403) or a bad request (400), so test for them before those branches (Search Console and GA4 routes, `src/ga.ts` and `src/google.ts`):

- Read them with `disabledSearchConsoleApi(err)`, `GA4ApiError.disabledApi` and `googleRefreshRefusal(err, …)`, never with a new pattern. The words come from `google-refusals.ts` in contracts, for the answer, the stored run error (`describeGoogleFailure`) and doctor.
- A refused refresh is a sign-in that ended (`invalid_grant`) or a Google app that Google refuses (any other 4xx, such as a wrong client secret). A rate limit or an outage is neither. `googleRefreshFailure` in `integration-google` decides.
- Each is a 403 `FORBIDDEN` (a refused refresh on a GA4 connect keeps that route's 400), never a 5xx: only a person can repair them, and the CLI exits 2, "try again", for a 5xx. `reason` names the cause: `gsc-api-disabled` / `ga4-api-disabled` with `projectNumber` and `enableUrl`, or `gsc-reconnect` / `ga4-reconnect`.
- Take the project for the repair from `reconnectProject(db, project, connection)`: for another project's connection the text says so and holds no name.
- `checkGa4Access` replays only a missing permission from its backoff. An API that is off asks Google again on every try, so enabling it works at once.
- Google's 401 on a GA4 sync is a 403 `ga4-upstream-auth`, because a Canonry 401 signs the dashboard out. Each refusal of a sync with a `reason` holds the `runId`.

#### A failed item in a 200 batch response carries a code

A route that does several items' work and answers 200 with one result each (`POST .../google/indexing/request`, `.../google/gsc/sitemaps/submit`, `.../bing/request-indexing`, `.../wordpress/schema/deploy`) gives each failed item a `code` from `batchItemErrorCode` (contracts `batch-item-errors.ts`), never one worked out from a status by hand. `PROVIDER_ERROR` is a rate limit in any form (a throttle reported on a 400 included), a 5xx or no answer, worth retrying later; `FORBIDDEN`, `NOT_FOUND` and `VALIDATION_ERROR` are the caller's to fix. A successful item carries none. The two routes that spend a provider allowance per URL (`.../google/indexing/request`, `.../bing/request-indexing`) also give every item `sent`: `false` only when the provider never took the URL (held back past Bing's allowance, refused during the Bing client's throttle cooldown, or turned away as a rate limit answered below 500, which a provider enforces before acting), so asking for it again cannot submit it twice; `true` on success, a refusal, a 5xx, no answer or an unusable answer. Take it from `batchItemSent` (Bing's route reads `BingApiError.isThrottle` first, in `bingItemSent`), never from a status check by hand. Sitemap submission and schema deploy repeat safely and carry no `sent`. A provider signal the shared predicates cannot see is checked first: `bingItemErrorCode` reads `BingApiError.isThrottle` and `isServerFault` (Bing answers a throttle and its own `InternalError` / `UnknownError` with 400), and `POST .../bing/inspect-url` refuses whatever that mapping calls `PROVIDER_ERROR` with a 502 (`batchItemRefusal`), so `bing inspect` and `bing refresh` exit 2 for it; a URL past Bing's remaining allowance is `PROVIDER_ERROR`. A WordPress page the egress guard refused is coded by `egressRefusal`, the mapping the whole request uses (a refused stored URL is `VALIDATION_ERROR`, a refused redirect or a failed lookup `PROVIDER_ERROR`), passed to the client as `itemErrorCode` beside its `fetchImpl`. The CLI exits with the most severe item's code (`packages/canonry/AGENTS.md` → "Whose mistake an error is"), and an item with no code counts as an unclassified failure, exit 2. Keep published fields in `test/batch-item-codes-openapi.test.ts`. Check each affected route’s codes and `sent` values together on one batch response.

### Validation

Use Zod schemas from `@canonry/canonry-contracts`. Parse with `.safeParse()`, throw `validationError()` on failure.

Project names: `PUT /projects/:name` stores the path name as given (a space is fine), but refuses to create one that starts with `-` (`name-leading-dash`): the CLI's parser reads it as options, quoted or not, so the commands the doctor prints for it would fail. A project stored with such a name before still updates; the CLI reaches it after `--`, or as `--project=<name>`. `POST /projects` strips leading dashes, and `apply`'s schema refuses them.

### Typed responses (Critical)

**Every new route MUST register a Zod schema for its response and reference it via `jsonResponse(...)`.** The SDK (`@canonry/canonry-api-client`) is regenerated from this spec on every `pnpm gen`; routes that return `rawJsonResponse(..., looseObjectSchema)` give web consumers `Record<string, unknown>` and silently break the end-to-end type pipeline.

The pattern:

1. Define the response shape in `packages/contracts/src/<topic>.ts` as a Zod schema:
   ```typescript
   export const myResponseDtoSchema = z.object({ /* ... */ })
   export type MyResponseDto = z.infer<typeof myResponseDtoSchema>
   ```
2. Register it in `packages/api-routes/src/openapi-schemas.ts` (alphabetized):
   ```typescript
   const SCHEMA_TABLE = {
     // ...
     MyResponseDto: myResponseDtoSchema,
     // ...
   }
   ```
3. Reference it from the route definition in `src/openapi.ts`:
   ```typescript
   responses: {
     200: jsonResponse('Successful response.', 'MyResponseDto'),
     404: errorResponse('Not found.'),
   },
   ```
4. Run `pnpm --filter @canonry/canonry-api-client gen` to regenerate the SDK.

`test/openapi-contract.test.ts` requires every registered schema to be referenced by a route.

When you type a loose response, lower the corresponding object or array
limit in `test/no-new-loose-routes.test.ts`. New routes must use typed DTOs.

### Route tests

Extract multi-branch route guards (auth/scope gates, OAuth/cookie policies,
capacity caps, state-transition actions) into top-level pure functions and
prove them in `scripts/proofs/http.mjs` (`docs/testing.md#formal-verification`).
Pair each proved guard with one route-level test covering transport, `await`
ordering, and a negative control that fails if the call site drops or flips it.

Exercise the route with stored data. Never copy its filter, validation or
calculation into a test helper. Reuse one request for related assertions.
Keep distinct requests for different inputs, permissions or transitions.
Pair exact refusal codes with allowed calls for the same input in one scenario.
A new `it` needs a situation the existing route scenario cannot reach.
Keep a control that distinguishes the correct result from the original bug,
such as an explicit date range outside a populated sync window.

### Event callbacks

Routes fire lifecycle hooks via `opts` callbacks: `onRunCreated`, `onProviderUpdate`, `onScheduleUpdated`, `onProjectDeleted`. Fire these **after** the database transaction commits, not inside it. The optional `claimScheduledSync(projectName, kind, sourceId?)` callback is a narrow host-owned claim for scheduler initiated sync requests. Consume it immediately before the run insert, after route validation. It returns true only for the matching scheduler call. Requests outside that context stay manual. Reject stale or reused refresh claims before inserting a run. Request bodies and caller headers never select the stored trigger.

### Probe runs

`src/helpers.ts`: `notProbeRun()` — Drizzle predicate every dashboard/analytics/report/timeline/intelligence read MUST AND-in to exclude probe runs — see root AGENTS.md "Probe runs" section.

- `POST /api/v1/projects/:name/runs` with `"trigger": "probe"` starts a probe run (CLI `canonry run --probe`). External callers may send only `manual` or `probe` (`runTriggerRequestSchema`); `scheduled`, `config-apply`, and `backfill` are server-set.
- Per-run detail endpoints that take a `runId` (`GET /runs/:id`, screenshots, browser diffs, GSC inspect lookups) include probes.
- `GET /projects/:name/runs` includes probes; the dashboard overview filters them in `apps/web/src/queries/use-dashboard-overview.ts`. `GET /runs` excludes them unless `?includeProbe=1` (or `true`).

A spot check (`runs.queries` or `runs.measurement_scope` set) stores real answers for the queries it asked but is never a whole-project sweep. A run-level series (trend points, run history, health history) or a "latest/previous sweep" pick also ANDs in `notScopedRun()` (or filters with `isScopedRun(run)`, or uses analytics `measuredWhole`); per-query evidence (timeline, What changed's previous check, visibility stats) keeps it. A run pinned by id stays readable. Use the shared history in `test/spot-check-exclusion.test.ts` to check every new series or latest-sweep read.

### Request context and runtime logging

- `src/request-context.ts` holds the async request-local authenticated actor, credential id, request id, and bounded client/session correlation. Never use caller headers as identity. `writeAuditLog` enriches HTTP writes centrally; explicit background actors remain unchanged.
- `src/runtime-logger.ts` is the shared application logger and Fastify-compatible adapter. The contracts redactor runs before console output and capture. It is exported through the `./runtime-logger` package subpath so both execution hosts use it without importing provider SDKs.
- The log reader, `src/operational-logs.ts`, is covered under "Internal observability authority" below.

### Competitor aliases

`src/competitor-writes.ts` is the only path that inserts competitors or changes their curated `aliases`: `PUT`/`POST /competitors`, `PUT /competitors/{domain}/aliases`, apply, discovery promote (rows keep `provenance = discovery:<sessionId>`), and a project PUT whose identity now claims a competitor alias. The two `DELETE /competitors` routes remove rows directly (removing a competitor cannot break another's alias) and record the discarded aliases as `deletedAliases` on the audit row. Every write plans through `planCompetitorAliases` (contracts). A 400 rejects the write when a stated alias fails (too short, too long, more than 10, or an overlap with a project brand name or written project host, or with another competitor's alias, gated domain label or written host), when a newly added domain's name overlaps another competitor's stored alias (`claimed-by-alias`: the operator removes or restates that alias first, so an add never silently strips curated work, whatever order the stored rows come in), and when a newly added domain is the project's own site, a subdomain of it or a parent of an owned domain (`competitorDomainProjectClaim`, details `ownSiteCompetitors`). An overlap is one brand key containing the other: the readers match a key as complete adjacent words under any word split of the answer, so "Tune" overlaps "Tune Spoke", "TuneSpoke" and the label `tunespoke` alike, and joined-word lookalikes ("Tune", "Tuner") are refused deliberately. A tracked domain label of exactly 3 letters or digits and a project name under 3 overlap instead where the other name's whole written words spell them, however joined (contracts `foundIn`): `cos.example` refuses "COS Partners", not "Costa Coffee". A shorter label never conflicts, because no reader counts it, only its written host (`go.com` accepts "Go Daddy"). The rejection names the other name as `conflictingName`. Not checked: names that only share a part ("Tune Spoke", "Spoke Works") and an alias equal to a subdomain label of another competitor's host. Two competitors' domains are never compared with each other. A stored alias is dropped and audited only when nothing in the write states it: the project's identity now claims it, or stored lists already overlap. A domain-only replace keeps rows for retained domains. Writes store `normalizeCompetitorDomain` and match stored rows in that form, and so do the by-domain routes (alias PUT, batch DELETE, the Advanced pin's alias seed), so a row an older discovery promote stored as a subdomain stays reachable without a migration. A competitor stored as several rows fails any write that must change one of them (`duplicateCompetitorRowsError`, which names the rows and the aliases to restate after `competitor remove` and `competitor add`) instead of picking one; batch DELETE removes every row of it. Alias changes audit as `competitors.aliases-updated` (alias route, including drops of other competitors' aliases) or as `aliasChanges` / `droppedCompetitorAliases` on the competitor, discovery and project audit rows, and fire `onCompetitorAliasesChanged` after commit. Both hosts answer it with the competitor-fields-only backfill, `backfillProjectAnswerMentions(db, projectId, { competitorFieldsOnly: true })` from `src/snapshot-competitor-refresh.ts` (`competitor_overlap`, `recommended_competitors`; `answer_mentioned` and snapshots without stored answer text are left alone), and answer `onAliasesChanged` (a project alias change, which also fires alone when it drops a competitor alias the new project alias claims) with the full rescore. Local serve runs them after the response, both through one per-project queue in yielding chunks that re-read the identity between chunks (`backfillProjectAnswerMentionsInChunks`, packages/canonry `createAnswerFieldRecomputeQueue`); Cloud (`apps/api`) runs them inside the request, because Cloud Run may throttle an instance once the response is sent. Both log a failed refresh and never fail the committed write. Competitor aliases are competitor names for the qualified-alias collision check (`liveCompetitorNames`, `competitorNames`).

Advanced market pins count as competitors too, because an Advanced read credits tracked competitors and the markets' pins together. `readMarketCompetitorPins` (`src/plan-competitors.ts`) reads the pins of the active revision and the pending draft (an unreadable one pins nothing), then those of every superseded revision whose answers are scored with them, marked `supersededRevision`: the landscape and the stored competitor columns score each run against its own frozen revision, so those runs still count those pins. A superseded revision counts while an answer-visibility run measured under it has stored an answer or is still queued or running; one no run used, or whose runs all failed or were cancelled before storing an answer, is not read, so it never blocks an alias or an add for good (a published revision cannot change, so a pin it holds can never be edited away). Every competitor write plans against them, the apply and project PUT previews included, so a preview checks the same names its transaction keeps. A stated alias that overlaps a pin of another registrable domain (its label, curated aliases, domain label or host) is rejected as `market-competitor`, with the pinning group keys in `markets`; a carried-over alias that overlaps one is dropped and audited as `droppedCompetitorAliases` (or on `competitors.aliases-updated`). A new domain whose name a pin's label or curated alias overlaps (not the pin's own domain name: two domains are never compared) is rejected as `claimed-by-alias` with `markets`, and discovery promote skips it (`claimedCompetitorAdds` takes the pins). `createRunCompetitorResolver` folds a pin on a tracked competitor's host, or under it, into that competitor, as the landscape merges by registrable domain, so the stored overlap counts it once. A pin on a parent or sibling host stays apart (a citation of `rival.example` is not one of `shop.rival.example`); only a tracked row an older discovery promote stored as a subdomain meets that case, and there an answer naming their shared label credits both rows in the stored overlap while the landscape counts one. Removing and re-adding that competitor (restating its aliases) stores the registrable domain and ends the split. The pin side is `requireMarketPinsClearOfCompetitorAliases` (`src/competitor-writes.ts`), run inside the transaction of every pin writer: the draft `pin-competitor` route, every `MEASUREMENT_DRAFT_ACTIONS` mutation (`upsert-competitor`, `upsert-group`), draft publish and the legacy v1 `PUT /measurement-plan`. A pin added to a market, or a new name given to an existing pin, that overlaps another tracked competitor's curated alias fails with a 400 (`claimed-by-alias`, `domain` the pin, `conflictsWith` the alias owner; "cannot be added" for a new pin, "cannot be pinned by that name" for a new name, which is checked alone), and so does one whose label or alias overlaps another tracked competitor's own domain label or host (`other-competitor`, `alias` the pin's name). `changedMarketPins` leaves unchanged pins and names out, so an overlap stored before the rule never blocks an unrelated edit. Draft create copies the active revision's pins and skips the guard; draft publish checks the pins it adds or renames relative to the active revision, which catches a draft pin held from before these checks or next to an alias an older build stored.

Answer-derived AUTO aliases (`competitors.auto_aliases`, with evidence) and operator BLOCKED names (`competitors.blocked_aliases`) sit beside curated ones. `src/competitor-auto-aliases.ts` is their only writer besides the shared writer's pruning and the block route's removal: `scanCompetitorAutoAliasEvidence` reads the newest 60 completed or partial non-probe answer-visibility runs and at most 6000 snapshots (each run's ids first, capped to what the pass may still read, then rows a page of 200 at a time with an event-loop yield between pages, so the cap holds inside a run and no run is loaded whole), passes each run's `createdAt` as its sweep key (one multi-location sweep is one sweep), scores candidates through contracts `competitor-auto-aliases.ts` with each competitor's curated aliases (a market competitor's plan label and aliases) as `AutoAliasCompetitorInput.aliases`, so an answer that writes a candidate only inside one of them does not count as naming it, and `applyCompetitorAutoAliases` re-reads the competitors inside one transaction, re-resolves (so a curated edit made during the scan wins), writes only changed rows and audits `competitors.auto-aliases-updated` (actor `system`) only when names change. Detection runs one pass per project at a time through `createProjectPassQueue` (`src/project-pass-queue.ts`): concurrent dry runs share the scan under way; an apply goes through the host's queue (`runCompetitorAutoAliasPass`, the one a storing post-run pass uses) or, without a host, a local one, and always returns a pass that started after the request. The project's `competitorAutoAliases` mode (`projects.competitor_auto_aliases`: `off`, `preview` (every project's default) or `apply`) decides what the host's unattended passes do (packages/canonry `server.ts`): `apply` stores, `preview` runs `previewCompetitorAutoAliases` and logs what it would add or remove, `off` runs nothing. `POST /competitor-auto-aliases` stores in every mode. Project create, `PUT` and apply set the mode when given and keep it when omitted (a new project starts in `preview`); export emits it only when it is not `preview`; a change is audited as `competitorAutoAliases: { before, after }` on the project audit row. Routes: `GET`/`POST /projects/{name}/competitor-auto-aliases` (dry run / apply now; a stored-evidence read, never a provider call; when the apply changed names, the route also audits `competitors.auto-aliases-apply-requested` with the request's principal beside the pass's `system` row, so a key-, MCP- or operator-started change is never mistaken for the post-sweep pass) and `POST /projects/{name}/competitors/{domain}/aliases/block` / `unblock` (by brand key; audits `competitors.aliases-blocked` / `-unblocked`). A curated alias cannot be blocked, and neither can a name the plan's own pin of that competitor carries (active revision or pending draft; 400 with `details: { domain, pinned, marketKeys }`), since the pin keeps counting it whatever detection stores. The block target is a project competitor, else a competitor the active plan pins without tracking it, else a domain with a `market_competitor_names` row (names learned for a pin a later revision dropped, or the blocks a removed competitor left); 404 otherwise. Blocked names survive the row: every removal (both `DELETE` routes, a replace or apply that drops the domain) keeps them on the domain's `market_competitor_names` row (`keepBlockedAliasesOfRemovedCompetitors`), and every new row (a re-add, a promoted market-only pin) starts with the blocked names stored there, so detection never re-applies a name the operator blocked. The path sits outside `/competitors/{id}` so UI telemetry route templates need no new fixed child. api-routes has no provider dependency, so provider citation structures arrive through the host's `competitorAnswerAnchors` option; without it only pairings written in the answer text count (`scan.providerCitations: false`). `planCompetitorSet` re-plans auto names after every curated plan (`planCompetitorAutoAliases`): an auto name a curated alias, a market pin, a project identity change or a newly added domain overlaps is dropped and audited (`autoAliasChanges`, `droppedAutoAliases`), never a reason to fail the write. `competitorIdentityChanged(plan)` (curated or auto), or a move in the learned market names (`marketNameChanges`), decides `onCompetitorAliasesChanged`; any add fires `onCompetitorAutoAliasRescan`. Every competitor list read orders by `domain`: SQLite's implicit order flipped from the unique `(project_id, domain)` index to insertion order once the row widened, so the order is now explicit. A competitor the ACTIVE Advanced plan pins without a project competitors row (a market-only pin, `readMarketCompetitors` in `src/market-competitor-names.ts`) is detected too, with its market boundary: its evidence counts only answers to its markets' questions (each answer's own revision and execution node, `createPlanPinLookup`), its plan label and aliases are its curated names, and its learned and blocked names are stored on `market_competitor_names` (never a competitors row, so it never starts counting in other markets). Published revisions are immutable, so the learned names are layered on at read time by every reader that scores a market answer against live identity (`readMarketCompetitorNames`, which re-runs `planCompetitorAutoAliases` against the current curated identity so a later curated edit wins): the run resolver (`createRunCompetitorResolver`'s third argument, so sweeps and recomputes store them, only where a run's own revision pins the domain) and the Advanced competitor landscape. A new pin of the domain in a draft copies none of them. `readMarketCompetitorNames` also returns the names of an untracked domain the active revision no longer pins, after the pinned ones, so publishing a revision that drops a pin never rewrites the runs that measured it. Detection, `readMarketCompetitorNames` and `planCompetitorSet` all pass `planCompetitorAutoAliases` the same pins the curated rules take (`readMarketCompetitorPins`: active revision, pending draft, and superseded revisions whose answers are scored with them), so no competitor learns or keeps a name a pin of another domain answers to. The names of a competitor's own active or draft pin count as already matching a new name it would learn (`already-matched`: the plan label already names it in every Advanced read), but never drop a tracked competitor's stored name (a market-only competitor's active pin names are its curated names and do), and a superseded revision's pin does not count. The pending draft belongs there because the Advanced landscape counts its pins against stored history too. A market pin write therefore moves answer-derived names on its own, and every pin writer goes through `src/market-pin-writes.ts` inside its transaction: the draft `pin-competitor` route, every draft action, draft publish (and its no-op form), discard, plan deactivation and the legacy v1 `PUT /measurement-plan` (writers that never change a pin, such as group membership, discovery commits and query-tracking publishes, are not wrapped). `beginMarketPinWrite` reads the answer identity (`readAnswerIdentity`) and the pins before the write; its `finish` drops every tracked competitor's stored auto name the post-write pins claim (`replanCompetitorAutoAliases` in `src/competitor-writes.ts`, the pruning `planCompetitorSet` does; curated aliases are refused by the pin guard instead, never rewritten), audits the drop as `autoAliasChanges` / `droppedAutoAliases` on the writer's own audit row, together with the learned market names the write claimed, released or dropped (`marketNameChanges`, from the two identity readings), and reports `identityChanged` (learned market names follow the pins at read time, so a discard, a dropped pin or a deactivation can release one) and `pinsChanged`. After commit `notifyMarketPinWrite` fires `onCompetitorAliasesChanged` (the competitor-fields recompute, so the stored columns match a fresh recompute) on an identity change and `onCompetitorAutoAliasRescan` on a pin change, since a released name may be learned again. A pin write that changes no draft or pointer touches nothing. The frozen measurement reports keep reading each revision's own names, as they do for a tracked competitor's later names. Block and unblock reach a market-only pin by domain and return a `CompetitorDto` with `marketKeys`; the detection DTO marks it with `marketKeys`. Plan answers still score tracked competitors' auto names in the stored columns (`createRunCompetitorResolver`). The Simple definition id (`stableSimpleDefinitionId` in `src/visibility-report.ts`) leaves competitor names out, so an auto name applied after a sweep never makes the next sweep `definition-changed`: the continuity it gates covers the project's own coverage, which no competitor name changes.

Every read-time competitor mention matcher builds identity from `competitorBrandAliases` / `competitorNameAliases` (contracts) over stored `{ domain, aliases, autoAliases, blockedAliases }` rows (select `competitorIdentityColumns`): mention share inputs, competitive signals (run detail, history, overview gaps, content), analytics gaps, the landscape's project pins. Curated aliases and a tracked competitor's derived domain label take the alias floor (3), in the stored `competitorOverlap` / `recommendedCompetitors` columns too; a domain nobody added (a cited source, a suggestion) keeps the domain floor (4) (`untrackedDomainBrandAliases` in suggestions and the most-mentioned list, the same floor inline in the landscape). Known exceptions to the shared builder: the Advanced report kernel (`measurement-report.ts`) matches the same names with its own word-sequence matcher, and content opportunities (`content-data.ts`) read curated aliases only. A competitor's own domain name (label or host) cannot be blocked (400, `details.domainNames`). Frozen identities stay frozen: a Simple run freezes `[label, ...competitorIdentityAliases]` (curated then auto, minus blocked) at dispatch (unchanged bytes when a competitor has none; an auto name moves the checksum only for runs dispatched after it was applied), research runs freeze named competitors, and Advanced revisions keep their plan names. An Advanced pin by domain alone (`pin-competitor` with no `aliases`) seeds a new draft competitor with the tracked competitor's curated aliases only (`trackedCompetitorAliases` in `src/measurement-draft.ts`): its auto-detected names, and the names learned for an untracked domain, would become curated plan names frozen into every revision that publishes them, where a later block or their decay out of detection could no longer take them back, so readers layer them onto the pin at read time instead.

Measured competitor additions use the shared `COMPETITOR_BULK_ADD_THRESHOLD` and `COMPETITOR_BULK_ADD_WINDOW_HOURS` contracts constants. The guard counts only new domains and retained rows created in the trailing window, after excluding domains in the current replace plan. It applies to REST, CLI, MCP and dashboard writes, with an explicit acknowledgement recorded in the audit diff; projects without a completed or partial non-probe answer-visibility run are unmeasured and bypass it. Dry-run previews expose `bulkAdd.limit`, `bulkAdd.count` and `bulkAdd.acknowledgementRequired`. Apply and discovery promote remain outside this operator acknowledgement guard.

Every read-time competitor reader scores stored answers with the names the project has now, so a names change restates every period it reads, months already reported included. The landscape reads tracked names, market pin names and learned market names; analytics mention share and project-frame `visibility-compare` share of voice read tracked competitors only (`mentionShareCompetitors`), so a pin or learned-name change leaves those figures as they were. `readCompetitorIdentityChangedAt` (`src/competitor-landscape.ts`) puts `competitorIdentityChangedAt` on the landscape, project-frame `visibility-compare` and analytics metrics responses (a scoped `visibility-compare`, a non-project `scope` or a `marketKey`, returns the frozen frame before it is read and carries none): the newest audit row that changed a curated, auto-detected or blocked name (`competitors.aliases-updated`, `competitors.auto-aliases-updated`, or a diff carrying `aliasChanges`, `autoAliasChanges`, `removedAutoAliases`, `marketNameChanges`, or a `project.updated` drop), or the publish of a v2 revision that renamed a pin the previous revision held in the same market, whichever is later; null when neither exists. Adding or removing a competitor or a pin, and a block or unblock, are names changes only when they move a stored or learned name. A write that claims, releases or drops a market-only competitor's learned name may change no stored row, so every writer that can move one compares `readMarketCompetitorNames` before and after inside its transaction and audits the difference as `marketNameChanges` (`src/market-competitor-names.ts`): a project `PUT` and apply directly; the competitor routes (`PUT`/`POST /competitors`, the alias set, block, unblock, both `DELETE`s) and discovery promote through `beginMarketNameWrite`; every market pin writer through `beginMarketPinWrite`. When names moved, each fires `onCompetitorAliasesChanged` (a pin writer through its `identityChanged`).

`readCompetitorSetChangedAt` puts `competitorSetChangedAt` beside the identity marker on the landscape, project-frame visibility compare, and analytics metrics. It reads non-empty `added`, `deleted`, `competitors`, or `added`/`removed` audit arrays for tracked set writes; a legacy replacement without both arrays counts conservatively, while an empty pair is a no-op. Scoped visibility comparisons return neither marker because they read frozen plan history.

What every page calls a competitor is one rule, `readCompetitorNames` (`src/competitor-names.ts`): the name someone saved (in the published Advanced plan, else on the project), else the name AI answers use, else its full address. A saved name needs a letter or a digit. A name that could mean two competitors, or the project itself, gives way to the address. It reads the project and never a read's filters, so no period or engine renames a rival. Put a name on after a read has counted and ranked. Only the Property lists of names written instead count by it, so that a tracked competitor has one row there, under its address if its name is also the Property's own. `of(domain)` names a site, `inAnswer(name)` finds the tracked competitor that a name in an answer means, by the whole name, and the overview's `competitorNames` is the whole list. Client views show these names, so an unpublished draft gives none; only the Advanced landscape, which already lists the draft's competitors, passes them in. Never show `competitorLabelFromDomain`, which is for matching.

### Historical competitor landscapes

- Share of voice returns `basis`, `availability`, `reason`, and the uncapped
  `comparison` domain/count set. Pins are exclusive; observed direct identities
  are a fallback requiring 3 rivals with 3 answer mentions each in the selected
  scope. Empty sets never produce a percentage. Raw `observedNames` remain
  descriptive only. Visibility-stat shares call `readCompetitorLandscape` with
  their selected run population; Advanced readers retain frozen assignments.

- Historical landscape percentages require explicit `queryClass=non-brand` or
  `branded`. Omitted class and `all` return pooled counts with null shares.

- `GET /projects/:name/analytics/competitors` is a stored-evidence read. It
  must never start discovery, classify a domain live, call a provider, or write.
- Include only completed/partial answer-visibility snapshots; count excluded
  probes and non-terminal results in the response.
- A Simple pin reinterprets stored history at read time. An Advanced market
  reads the frozen plan revision for each contributing run. Project pins plus
  active and pending-draft competitors reinterpret the selected history.
  Historical-only identities and aliases match only their frozen run revisions.
- `scope=all-markets` recomputes from raw scoped evidence. Never average market
  percentages. Compare draft pins with active pins per group. Combine all
  market aliases when identities share a registrable domain.
- Advanced pinning is a revision-guarded draft mutation. It never publishes.
- Optional `groupBy=model` adds provider/requested-model groups to the same
  stored evidence. Trim IDs and retain null/empty IDs as unknown. Never infer
  requested identity from current settings or served models. Preserve raw
  served IDs and unknown served evidence separately. `model` requires `provider`
  and narrows totals and exclusions before grouping. Group only eligible
  observations. Absent models are unmeasured, not zero. Cap groups at 50 and
  ranked rows at 100 per group. Retain every pin and all frozen Advanced scopes.
  This is descriptive, not a matched-query comparison.
- Advanced query classes follow frozen execution nodes and scoped Target edges.
  Do not combine classes by question text or query ID.
- Generated domain labels use the shared minimum brand length. Do not convert
  them into explicit aliases. Preserve curated names and existing identities.

- Pooled share of voice (`visibility-stats --share-of-voice`) is project brand mentions / (project + tracked-competitor mentions), non-brand by default (root `AGENTS.md` → "Branded vs non-brand").

### Deployment posture and key authority (Critical)

**Both `canonry serve` (local) and `apps/api` (Cloud Run) are single-tenant deployments.** They are designed to run with exactly one trust boundary per instance — one operator's projects on one local machine, OR one team's projects on one Cloud Run service. They are NOT designed to multiplex multiple unrelated tenants behind a single instance.

#### What this means in practice

- The `api_keys` table has no `owner_id` / `tenant_id` / `account_id` column. Every domain table (`projects`, `queries`, `runs`, `notifications`, `schedules`, `google_connections`, `bing_connections`, `ga_connections`, `traffic_sources`, `agent_sessions`, `agent_memory`, `discovery_sessions`, `audit_log`) is scoped to the project, not to a caller. `resolveProject(app.db, name)` is a global `SELECT … WHERE name = ?` with no caller filter, so a full-instance `cnry_…` bearer can read or write any project on the instance. The one exception is a **project-scoped key**: `api_keys.project_id` (nullable, opt-in via `canonry key create --project <name>` or `POST /keys {projectId}`) binds a key to a single project. Enforcement: the `authPlugin` gate 403s any other `/projects/<name>` route; `assertProjectScope` covers the id-addressed routes (`/runs/:id`, `/screenshots/:id`); the global aggregation reads (`GET /projects`, `GET /runs`, `GET /history`) are filtered to the one project; the global writes `POST /runs` (batch) and `POST /apply` are restricted to it; and `POST /keys` cannot mint a broader (unscoped or sibling) key. A NULL `project_id` (every historical key) keeps full-instance access. It is a project boundary, not a multi-tenant `owner_id` boundary — shared `google_connections` and the instance-level `/settings/*` config (provider keys) are unchanged, so a scoped key with write scopes can still touch instance-global settings; the embed read-only key cannot.
- `google_connections` and `bing_connections` are uniquely keyed on `(domain, connectionType)`, not on `(project_id, connectionType)`. Two projects on the same instance that track the same `canonicalDomain` share an OAuth connection by design — operators sharing infra get this for free, malicious tenants do not.
- While the project that made a shared connection exists on that domain, only it may connect again or disconnect (`madeByAnotherProject`, `src/helpers.ts`); every other project is refused before the consent screen and again in the callback. A project that was deleted, or that has another domain now, has no claim, so an instance administrator can connect again or disconnect from any project on the domain. A comparison of `createdByProjectId` by hand lets a deleted project lock everyone out.
- A project-scoped key may connect again, disconnect or set the sitemap only when no other project uses the connection and no other project is stored as its maker (`ownsConnectionAlone`; an old record without a maker counts as nobody's). It can move its project to any domain, so removing or replacing what a deleted or moved project left there takes an instance administrator. This guards changes, not use: its syncs read through whatever connection its domain has. `PUT .../google/connections/gbp/property` has no such check.
- `ga disconnect` always removes the project's own service account, and the sign-in only for a caller who may remove it (`ga4DisconnectOutcome`, `src/ga.ts`). When the sign-in stays, other projects keep their rows and a pending sign-in goes on. The `204` does not say which it was, so the CLI and MCP read `ga/status` after it: `remaining` names the property that the project still reads. A sign-in without a property reads nothing, so they report `disconnected: true`.
- `GET /api/v1/projects` returns every project on the instance.
- `PUT /api/v1/settings/providers/:name` and the other `/settings/*` routes rewrite the instance's global provider keys + OAuth client credentials. Default API keys have `scopes: ['*']` and there is no `admin` scope yet.
- `POST /settings/providers/reload` requires `settings.write` and `requireInstanceAdministrator`: project, narrow, read-only and viewer credentials cannot reload the install. The host hook reloads only its captured provider configuration and returns credential-free summaries; an unsupported host returns `NOT_IMPLEMENTED`. Optional `configPath` + `databasePath` are a paired install identity check, never paths to read or execution tuning. A pair naming another install is `VALIDATION_ERROR` with `details.reason: install-identity-mismatch` (`ProviderReloadErrorReasons`), which callers branch on instead of the message.
- `POST /settings/providers/:name/test` starts the host's `onProviderTest` run (the active registration's own healthcheck, plus an optional `record` that keeps the returned result, timeouts included, for the settings the run checked; a failed `record` is logged and never fails the response) and spends on the operator's install-wide provider account, so it takes `requireAdminSession`, `requirePaidReadScope` with `settings.write` as the allowed scope, and `requireInstanceAdministrator` (as the connection's detail, reload and disconnect routes do, project-scoped and narrower keys are refused); being a POST, read-only keys are refused before it. It is in `LIVE_READ_OPERATIONS`, changes no settings, waits at most `PROVIDER_TEST_TIMEOUT_MS` (30s, a timeout is a `failed` result) and then aborts the `AbortSignal` it gave `onProviderTest`, so the host's check stops retrying instead of spending in the background. A second test of a connection whose test is still running on this server is `OPERATION_IN_PROGRESS` with `details.reason: provider-test-in-progress`. It returns `ProviderConnectionTestResultDto`: a provider refusal is `200` with `status: failed`, never an HTTP error, and `message` passes `redactLogString`. A healthcheck with `verified: false` (no free key check) is `not-verified`. Unknown names list `validProviders`; an unregistered connection is `VALIDATION_ERROR` with `details.reason: provider-not-configured`; a host without the hook (Cloud) answers `NOT_IMPLEMENTED`.

#### Operational guidance

- **Do not deploy `apps/api` as a multi-tenant SaaS.** One Cloud Run service per team. If you need to host multiple teams, deploy multiple isolated Cloud Run services with separate databases and OAuth clients.
- **Do not hand out `cnry_…` API keys outside the trust boundary you'd give a teammate.** A leaked key reads and writes every project on the instance.
- **API key management (`canonry key create` / `list` / `revoke`, `POST /keys`, `POST /keys/:id/revoke`) is gated by the `keys.write` scope.** The default `*` key written by `canonry init` satisfies it; narrower delegate keys must declare `keys.write` explicitly. Listing keys is ungated but returns SAFE metadata only (id, name, prefix, scopes, timestamps, and the scoped project's id and name) — never the stored hash or the plaintext token. The raw `cnry_…` token is returned exactly once, at creation. Revoke sets `revokedAt` (it does not delete the row) and takes effect on the next request; you cannot revoke the key you are currently authenticating with. `GET /keys/self` (CLI `canonry key whoami`) returns the SAFE metadata of the key the request authenticated with, including the derived `readOnly` flag and `namedAccount` (true when the key acts for a named account; only such a key can read `GET /mcp/profile`).
- **Read-only keys (`canonry key create --read-only`, scopes `['read']`).** A key is read-only when it carries `read` or a named `*.read` scope and no explicit write grant. The auth plugin's global `onRequest` gate denies mutating HTTP methods (POST/PUT/PATCH/DELETE) with `403 FORBIDDEN`; GET/HEAD/OPTIONS remain subject to their route permissions. POST-based preview/dry-run routes are unavailable to read-only keys by design, except the pure previews in `READ_SEMANTIC_OPERATIONS` (contracts `operation-access.ts`) on routes that declare `readSemantic`, such as `POST /projects/{name}/schedule/preview` and the measurement-plan compile and diff previews; their handlers' scope checks still apply; MCP transport envelopes allow reads but never bypass per-operation authorization. Wildcard and explicit write grants retain their existing route gates. Empty or unrecognized legacy scope lists are unchanged. `GET .../bing/coverage` upserts an idempotent derived daily snapshot, so its operation metadata is write even though the HTTP method is GET. `canonry-mcp` probes `GET /keys/self` at startup and auto-restricts the catalog to read tools when its configured key is read-only.
- **Operation access tables.** Keep `LIVE_READ_OPERATIONS`, `READ_SEMANTIC_OPERATIONS`, `STORED_READ_OPERATIONS`, and `WRITE_OPERATIONS` in `@canonry/canonry-contracts` synchronized with registered route templates. `STORED_READ_OPERATIONS` describes effect and response provenance; a pure preview can remain write-scope authorized while its access metadata is stored. A live provider GET must also carry the route's paid-read marker and call `requirePaidReadScope` when it spends an operator budget. GET OAuth callbacks that persist credentials belong in `WRITE_OPERATIONS`; they are not stored reads.
- **A GET that SPENDS is gated separately from one that reads (`requirePaidReadScope`).** A few GETs return no stored data at all: they resolve the operator's OpenAI Ads credential and call the provider on demand, spending on the ad account and disclosing account identity and conversion configuration. The method-based read-only gate cannot see this — a billed GET looks exactly like a free one — so those routes carry their own ALLOW-list gate (`*`, `ads.write`, `ads.approve`, `ads.activate`) plus `requireAdminSession`, refusing a read-only key, a key scoped to something unrelated, and a view-only account. Covered today: `GET .../ads/live-delivery`, `.../ads/account`, `.../ads/geo/search`, `.../ads/conversions/pixels`, `.../ads/conversions/event-settings`, plus the provider connection test (`POST /settings/providers/:name/test`, allowed scope `settings.write`). **Any new route that calls a provider live on the caller's behalf must be added to this gate** — leaving it on the read/write split means every narrow credential on the install can spend the operator's budget.
- **If a multi-tenant story becomes a requirement,** the work is substantial — add `owner_id` to every domain table, attach `apiKey.ownerId` to `request` in `authPlugin`, AND-in `eq(table.ownerId, request.apiKey.ownerId)` on every read/write, rekey `google_connections` / `bing_connections` to include `project_id`, and gate `/settings/*` on a real `admin` scope. The trade-off is real — a schema migration that touches ~15 tables and every route file. Plan accordingly.

#### Internal observability authority

- **Internal observability is operator-only.** Runtime logs and server telemetry
  reads/updates require a direct bearer ID in host-only `CANONRY_OPERATOR_KEY_IDS`.
  Unset denies all; `*`, customer admin roles, OAuth/delegated keys, browser cookies,
  and project-scoped keys never substitute for this trust grant. Normal route scopes
  still apply. Never approve a shared customer/proxy key. `/keys/self` reports
  `operator`; MCP discovery fails closed when it is missing/false. Ordinary audit
  history excludes internal telemetry state. Do not add an API that self-grants this
  host authority.
- `src/operational-logs.ts`: `GET /operations/logs` is the host-provided bounded runtime log reader, guarded by instance-wide `logs.read` and user admin role. Project-scoped keys are refused. A strict shared DTO prevents accidental payload widening; unwired hosts return 501. Opt-in context fields (`provider`) are stripped from every entry unless the request names them in `x-canonry-log-fields` (comma list, unknown names ignored): an older stdio adapter validates the page with its strict schema and would reject the whole page on an unrecognized key. A new context field added to the strict DTO must join that opt-in list. The response sends `Vary: x-canonry-log-fields`, since the page depends on that header.

#### Auth plugin gates (`src/auth.ts`)

- Instance authentication is the default. Set `config.skipInstanceAuth` on the individual route only for public endpoints or handlers that verify their own credentials. Fastify binds this decision to the registered method and route under any mount prefix.

- The auth plugin does API key and session validation. It exports `hashApiKey()` (sha256 of a raw `cnry_…` token → `api_keys.key_hash`) and `requireScope()`; both are reused by `keys.ts`.
- Every path that renews a named-account session must reissue its browser cookie in the same response, including public session reads and native OAuth consent. A renewed database row alone leaves the browser dropping the cookie at its prior expiry. Use the host's cookie path and `cookieIsSecure` request/proxy fallback; preserve the existing idle and absolute lifetimes.
- `GET /mcp/profile` (and its automatic `HEAD`) is the sole OAuth identity read outside transport envelopes. It stays inside the MCP audience, requires a named account and instance-wide `read`, and returns only user ID/name, configured issuer/resource and read scope. Never admit OAuth tokens to general REST routes.
- OAuth refresh requires the grant's explicit `client_id` and confidential secret when configured. Code redemption and refresh consumption plus token issuance commit in one immediate transaction. `oauth_grants` identifies an authorization across every rotation; revoking either currently valid token revokes that grant's tokens and internal delegated keys, never another user's grant. Expired or already-revoked tokens are no-ops at `/oauth/revoke`; refresh replay at `/oauth/token` remains a security event. Revoked token rows retain lineage so an authenticated refresh replay revokes the whole family (RFC 9700); wrong client/secret/resource attempts cannot revoke it. Explicit revoke authenticates clients before looking up tokens (RFC 7009). A token-only request that cannot authenticate its client returns the same 200 as an unknown token without changing the grant. Repeated revocation never changes the original revocation or refresh-consumption timestamps.
- OAuth and internal delegated credentials retain only consented scopes after a role change; an empty intersection is refused, never promoted to `read`. Internal keys linked by `delegatedOAuthGrantId` expire one hour after `createdAt` even if transport cleanup fails; malformed or future creation times fail closed. Ordinary API keys keep their existing lifetime.
- The consent page warns that a `dynamic` (self-registered) client chose its own name. The only exception is the host's `gatewayClient` (the operator's `mcpGateway.clientId`), and only while every redirect that client registered is on the gateway's origin. It still goes through the same consent step as every other client.
- OAuth hosts set `authorizationPath` inside their session-cookie base path. Metadata advertises it; legacy root authorize/login/consent URLs redirect with HTTP 307, preserving method and query. Never widen a tenant cookie to the host root to repair subpath sign-in.
- The `onRequest` hook also enforces the **global read-only gate**: a read-only key (`isReadOnlyKey(scopes)` from contracts — has `read`, no `*`/`*.write`) is rejected on every mutating HTTP method (POST/PUT/PATCH/DELETE) with `403`; GET/HEAD/OPTIONS pass. Method-based, so a new write route is read-only-protected automatically — see "Deployment posture and key authority" above (the read-only keys bullet in "Operational guidance").
- It also exports `requirePaidReadScope()`, the gate for GETs that SPEND (they call a provider live on the caller's behalf rather than returning stored data): an ALLOW list of `*` / `ads.write` / `ads.approve` / `ads.activate`, so a read-only key, a key scoped to something unrelated, and an empty scope list are all refused. Pair it with `requireAdminSession()` — the scope gate returns early for a signed-in person, so alone it would let a viewer spend.
- `requireProjectCreation()` gates CREATING A PROJECT, an install-boundary action: it refuses any principal bound to one project, then requires `requireAdminSession()` plus the `projects.write` grant (`*` passes). The binding is refused in the helper, not only at the URL gate, because a wildcard key whose project is deleted after the gate passed it would otherwise reach the upsert's create branch. Every route that can create one calls it before it writes: `POST /projects`, `PUT /projects/:name` when the name is new, and `POST /apply` / `/apply/preview` when the spec's project does not exist. Updating an existing project is not gated by it, so a general `write` key still updates. A new create path must call it too. `POST /apply` runs it, with its project-scope and model-override gates, before it resolves any notification webhook host and again after those lookups: a refused caller never makes the server query DNS, and since the await lets another request delete or create the project, the writes follow the second answer.
- `requireInstanceAdministrator()` gates an ADMINISTRATOR SURFACE, and asks two questions where the others ask one: the caller must not be a signed-in viewer, AND must not be a credential narrower than the install (one confined to a project, or carrying anything less than the wildcard). `requireAdminSession()` alone answers only the first, because it reads a role and an API key carries none, so every key passes it. Use this wherever a narrow key reaching the route would be wrong rather than merely unusual: every `/projects/:name/agent/*` route carries it, since Aero's tools execute with the install root key and its transcript is the operator's own conversation. `isInstanceAdministrator()` is the non-throwing form, for a read that stays available but discloses less (the `config.agent-providers` doctor check consults it). The OAuth client routes (`GET /oauth/clients`, `DELETE /oauth/clients/:id`, mounted by canonry's server through `registerAuthenticatedRoutes`) carry it and declare `projectBoundRefusal: narrowKeyRefused`. An instance-level route (not under `/projects/:name`) whose handler reaches `requireAdminSession()` must also reach a gate on the key (`requireInstanceAdministrator`, `requireBroadInstanceKey`, `requireSecretExportScope`, `requireOperator` or `assertProjectScope`) or declare `projectBoundRefusal`. Otherwise it goes in `PROJECT_BOUND_KEY_ALLOWED` with the reason a project-bound key may use it. `packages/canonry/test/instance-admin-gates.test.ts` scans api-routes and canonry's own routes and fails on any other.
- `requireResearchGrant()` is the sibling paid-write gate: administrators and wildcard keys pass; viewers require the deployment opt-in; every other key is refused. Its `paidRead` route marker only bypasses the blanket viewer-method check and is never authority by itself. See also "Narrow research authority" at the end of this file.

#### Key management routes (`src/keys.ts`)

API key management:

- `GET /keys` (ungated list, SAFE metadata only: id/name/prefix/scopes/timestamps + `projectId`/`projectName` + derived `readOnly`, never the hash or plaintext).
- `GET /keys/self` (introspect the CURRENT request's key — ungated read, returns the same SAFE DTO incl. `readOnly` and `namedAccount`; powers `canonry key whoami`, the MCP read-only auto-detection and its connection-profile probe decision).
- `POST /keys` (mint a `cnry_…` token, returns the plaintext ONCE; gated by the `KEYS_WRITE_SCOPE` = `keys.write`).
- `POST /keys/:id/revoke` (sets `revokedAt` and deletes bound `dashboardSessions` in the same transaction, idempotent, refuses to revoke the currently-authenticating key; gated by `keys.write`). Key rotation and revocation writers must delete those sessions so restoring a key cannot revive old browser cookies.
- The derived `readOnly` flag comes from `isReadOnlyKey(scopes)` in `toApiKeyDto`.
- Audit-logs `api-key.created` / `api-key.revoked` (prefix + scopes only, never key material).

### Request parameters: identity vs tuning (Critical)

Any operation that can SKIP or REUSE work has an identity key: in-flight consolidation (discover-run), dedup keys, response caches, idempotency guards. Every new request parameter on such an operation MUST be classified explicitly, in the PR, as one of:

1. **Identity** — the parameter changes what the operation PRODUCES (its output semantics). Include it in the reuse key and persist it on the row for auditability. Extend the reuse scenario or table to prove two requests differing only in this parameter never share a result. Examples: `buyerDescription` on discover-run changes the seed prompt's semantics, and `locations` changes both the seed geo-constraint and the probe geo context, so both are part of the consolidation identity — same ICP with a different (or no) buyer, or a different service-area subset, never consolidates onto another session.
2. **Tuning** — the parameter only changes HOW the work runs (cost / speed / quality knobs). It may be dropped when an in-flight operation is reused, but the drop must be documented at the route and in the endpoint description. Examples: `dedupThreshold`, `maxProbes`, `probeConcurrency` on discover-run.

The failure mode this prevents: a new semantics-bearing parameter is wired parse → forward → consumer while an existing reuse branch between parse and forward silently returns another request's result (a caller gets probes seeded for a different buyer, with `200 consolidated: true` and no error). When touching such a route, read the ENTIRE handler between request parse and operation kickoff — hunting for early-return, reuse, and cache branches — not just the lines the diff touches.

A saved project setting that fills an omitted identity parameter joins identity as its RESOLVED value. Agent Readiness: `POST /agent-readiness/runs` resolves an omitted `maxPages` to the project's `siteAuditMaxPages`, else the full site, in `normalizeSiteAuditRunRequest` BEFORE `siteAuditRequestIdentity`, and the scheduler resolves the same way, so a run records the budget it used. Changing the saved budget while a scan is active makes the next omitted-budget request a different identity: it gets `409 OPERATION_IN_PROGRESS`, not the running scan.

### Config-as-code apply

Projects are managed via `canonry.yaml` files with Kubernetes-style structure:

```yaml
apiVersion: canonry/v1
kind: Project
metadata:
  name: my-project
spec:
  displayName: My Project
  canonicalDomain: example.com
  country: US
  language: en
  queries:
    - query one
  competitors:
    - competitor.com
    - domain: spoketuneworks.example   # curated answer-text names
      aliases: [TuneSpoke]
  providers:
    - gemini
    - openai
```

Locations are project-scoped via `spec.locations` and `spec.defaultLocation`. Runs choose the default location, an explicit location, all configured locations, or no location. Do not model locations as query-owned state.

A supplied `spec.google.gsc.propertyUrl` selects a website and requires instance administrator access in both apply and preview. Validate the exact property ID and check the sync fence before committing anything. Commit the project, then use `changeSearchSite` like direct selection, so the history moves and the property reaches config.yaml together. If either fails, the old property keeps its history and stays selected, and apply reports the partial result. Preview checks the fence, rolls back its SQLite writes, and never moves the property's history or saves config. An omitted selection or a missing connection leaves stored evidence alone.

`spec.competitors` always replaces the competitor domain set, but rows for domains that stay are kept (id, provenance, aliases). An entry is a domain string or `{ domain, aliases }`: a string (or an object without `aliases`) keeps that competitor's stored aliases, an object with `aliases` sets them exactly (`[]` clears). Stated aliases that fail the shared rules fail the apply before any write; carried-over aliases that no longer qualify (the spec's project identity now claims the name) are dropped and audited as `droppedCompetitorAliases`. Export writes aliased competitors as objects so export then apply round-trips.

`spec.queries` (and its legacy `keywords` alias) is declarative WHEN PRESENT: the tracked basket is replaced to match it, and an explicit empty list clears it. A spec that OMITS the field leaves the tracked basket untouched, so a config converge that only manages providers/locations/metadata cannot wipe live queries (that wipe hit a control plane's boot-time re-apply mid-sweep, 2026-08-29).

`spec.topics` follows the same rule: present converges the project's topics (by name, case and spacing ignored, keeping ids) and every tracked query's topic to the list, `[]` clears them, and absent leaves them alone. It runs after the queries are replaced and checks every topic query against the resulting set (`findConfigTopicProblems`; the schema checks it against `spec.queries` when present). It never touches a query row. See "Query topics".

`spec.siteAuditMaxPages` (the Agent Readiness page budget for scans that set none, 1 to 50,000) follows the same rule: present sets it, `null` resets it to the full site, absent keeps the stored value. `spec.siteAuditDomains` (owned domains every scan covers besides the main domain) too: present sets it exactly and must name only owned domains, at most 20 (`requireSiteAuditDomains` in contracts, a 400 naming each refused domain; the run route uses it for `sites`), absent keeps the stored list less any domain the write stops owning; `resolveSiteAuditDomains` stores bare hosts and drops the main domain. The same rules hold on project POST, PUT and PATCH, and the run route applies them to a request's `sites`. Project `PUT` keeps an omitted value too, because the dashboard and CLI resend the whole project. A new project (POST, PUT create, or apply) starts at the given value or `null`. Project reads and the apply response always carry it (`null` = full site); export emits it only when non-null.

Notification entries in an exported config carry their stable `id` and a `redacted://host/id` URL. Apply matches those entries by ID and preserves the stored webhook secret, source, enabled state and creation time. An unmatched redacted ID fails before any write. Export includes real webhook URLs only with the explicit `includeSecrets=true` query and administrator or wildcard authority; MCP never exposes that query.

Multiple projects can be defined in one file using `---` document separators. Apply with `canonry apply <file...>` (accepts multiple files) or `POST /api/v1/apply`. Applied project YAML is declarative input; runtime project/run data lives in the DB, while local authentication credentials live in `~/.canonry/config.yaml`.

### Query topics

`src/query-topics.ts`. Operator-chosen groups of a Simple project's tracked queries, manual only (`packages/contracts/src/query-topics.ts` holds the rules).

- A query belongs to at most one topic. Membership (`query_topic_members`) is keyed by `normalizeQueryText`, not the query row, so a query removed and added again keeps its topic, and topic writes (routes and apply) never touch `queries`. A member whose query is not tracked is dormant: every read starts from the tracked queries.
- Writes are Simple-only (`assertTopicsSupported`, keyed on `measuresAdvancedPortfolio`: an active schema v2 plan): create, update, assign, `spec.topics` and the by-topic read refuse a published Advanced plan with a 400. A legacy v1 portfolio counts as Simple, as it does in every class read, so it gets topics. List and delete still work there, and export leaves `spec.topics` out so the export still applies. Advanced topics belong on plan query patterns.
- Attribution is one helper, `resolveCurrentQuery` in `visibility-attribution.ts`, shared by visibility stats (by-topic rows included), visibility compare, the timeline and snapshot diff in `history.ts`, the report-sweeps check, and the run detail and setup read's answers and query counts (`createRemovedQueryResolver` in `run-query-counts.ts`): by `query_id`, else the tracked query with exactly the answer's stored text, else the one tracked query with its `normalizeQueryText`. The snapshot diff and the report-sweeps check use it only outside frozen runs: a frozen run's answers, and in the diff an Advanced answer, follow the frozen record. The timeline, run detail and setup use it for every run. A query removed and added back in another case keeps its earlier answers. Two tracked queries can differ only in case (the table is unique on exact text): each keeps its own answers, and an answer that matches both only with case ignored is attributed to neither. Some reads do not use the helper yet. Overview's project summary and the full project overview (`/projects/:name/overview-summary` and `/projects/:name/overview` in `composites.ts`) and Simple What changed (`overview-what-changed.ts`) match a removed query's answer by `normalizeQueryText` alone, so there such an answer goes to one of the two spellings; the full overview gives it an `archived:` id when no tracked query matches. Advanced What changed takes each answer's query from the frozen check. The analytics trend basket (`analytics.ts`) keys every answer by `normalizeQueryText`, so there two spellings count as one query.
- `spec.topics` matches topic queries by `normalizeQueryText`, as `spec.queries` reconciles them, so a query repeated under one topic in any case is one query (an export of two tracked spellings lists both, and applies); a query under two topics is refused. The list order is the display order: a list of existing topics in their current order keeps every stored `sortOrder` (gaps and ties included), so an unchanged export applies as a no-op; any other list renumbers the topics by position. The `query-topics.replaced` audit row counts (`queriesMoved`) and lists (`assignments`) the tracked queries whose topic changed, against membership before the apply, so deleting a populated topic counts its queries.
- `GET /visibility-stats?groupBy=topic` adds `byTopic`: one row per topic plus an `Unassigned` row, read through CURRENT membership (`membership: 'current'`), in ONE class: the requested `queryClass`, non-brand by default, or `pooled` only when `projectQueryClassifier(project)` is null. The rows partition that class, so they sum to `byQueryClass` (tested against a recomputation by hand from stored rows in `test/visibility-stats-topics.test.ts`). `topic=<name|id|Unassigned>` narrows the whole read, share of voice included, to that topic's current queries; it is identity for the response, and the read reuses no work.

### Schedules

Check each new or edited cron with `assertScheduleCron` (`src/schedule-utils.ts`). It validates complete five-field syntax, including zero-padded numbers, wrap-around ranges, nearest weekdays (`15W`) and weekday selectors (`5L`, `1#5`). Only a wildcard or range takes a positive step. Previews and enabled saves also require a future match in the chosen timezone. Both the schedule route and apply allow pausing a legacy row with its unchanged cron, even if the syntax is invalid. A row in an unknown timezone cannot be paused: `schedule disable` resends the stored zone, which the route refuses, so it is set again with a zone first, or removed. Grade a stored schedule with `schedulerRefusal`, which covers crons (`schedulerRunsCron`, the scheduler's rule) and calendars, never with cron-parser; the doctor's `schedules.cron.runnable` reports stored rows it refuses. `nextRunFromCron` uses the node-cron matcher for both live forecasts and historical dates. It enumerates local candidates in UTC for explicit reference dates and repeated hours, skipping nonexistent minutes and choosing one offset per repeated minute.

`POST /projects/:name/schedule/preview` is a project-scoped, read-semantic timing calculation. It shares `previewScheduleTiming` with the save route, emits no audit log or scheduler callback, and does not test providers or grant schedule-write authority. `preset` / `cron` / `recurrence` and `timezone` are identity inputs; previews reuse no work.

Keep one schedule per project and kind from `schedulableRunKindSchema`. Read its effective state with `isScheduleEnabled`. Resolve omitted refresh enablement from the current row before checking grants. An enabled integration schedule takes its job out of `data-refresh` unless both rows predate migration 237. Finish its unstarted bundle receipt in the same transaction so releasing the timer cannot revive the old occurrence. Check the job's scopes when activating a combined refresh or returning a protected job to an enabled combined refresh.

An enabled `seo-sync` schedule is standing approval for paid SEO refreshes: creating, changing or enabling one requires `seo.run` plus an admin session and a saved SEO profile; disabling needs only write access. The host admits one refresh per profile per firing through `startScheduledSeoRefreshes` (idempotency key `schedule:<id>:<UTC minute>:<profile>`), and a profile that cannot be admitted leaves a failed `seo-sync` run with the reason. The `seo.data.recent-refresh` doctor check warns when the latest firing did not fully complete or no refresh completed in time (`src/doctor/AGENTS.md`). `--every-days` / `--start-date` schedules are a calendar recurrence, anchored to the local date/time.

### Measurement plan property reads

- `measurement-plan property` returns one Property out of the scoped overview: mention/citation coverage plus the per-answer-engine split, non-brand unless `--query-class` names another. A class with no assigned query reads "not measured", never 0%.
- `measurement-plan property-evidence` returns one Property's evidence, cursor-paged, for v2 revisions only (use `measurement-plan report` for a v1 revision). `--shape answers` gives one row per measured ANSWER with its cited URLs nested and both signals on the row — the only shape that shows the answers a Property was NOT cited in, since those have no URL to hang a source row on. `--shape other-queries` lists answers to queries assigned only to OTHER Properties that cited this Property's pages (`otherQueryCitations`: a link the kernel gives this Property alone, on a slot with none of its edges), one row per answer and assignment class; they never enter its rates.

### Measurement property evidence

`src/measurement-property-evidence.ts`: `GET /projects/:name/measurement-property-evidence` returns cursor-paged evidence for exactly ONE Property out of one revision-pinned run, optionally narrowed by question class, provider, or location.

- It exists beside `/measurement-report` rather than as a filter on it: the report reconstructs a whole revision (every group, every Target, unpaginated) for a revision the caller names, its `groups`/`targets`/`diagnostics` are run-level and would have to start meaning something narrower whenever a filter was present, and the Branded/Non-brand class lives on a v2 assignment that the v1 revisions `/measurement-report` also serves do not record.
- Run selection, revision-mismatch refusal, and the plan lookup are the overview's (`activeMeasurementPlan` / `latestMeasurementRun` / `runRevisionMismatch` / `displayedState`), so the two surfaces can never display different runs.
- Rows come from `buildMeasurementEvidence` — the same `prepareReport` pass the report uses, minus the roll-ups — and are filtered to the usage edges the Property owns, so a sibling's citation is never credited here.
- `shape` chooses what a ROW is. `sources` (the default, so an existing caller is untouched byte for byte) is one row per cited URL under `evidence`; `answers` is one row per measured answer under `answers`, with the cited URLs nested and both signals on the row.
- The answer shape is what explains a GAP: an answer that mentioned the Property without linking it, or that named nobody, has no URL to hang a source row on and is absent from the flat shape entirely, so counting source rows understates what was measured.
- Exactly one page key is returned and the other is ABSENT rather than empty — empty is a statement about the measurement, absent is a statement about which reading was asked for.
- The two are two readings of one selection, not two computations: `buildMeasurementEvidence` derives the per-URL rows from the answer rows in one pass and the same edge/provider/location predicate narrows both.
- Paging keys per shape — `[expectedSlotId, usageEdgeId, sourceUrl]` for sources, `[expectedSlotId, usageEdgeId]` for answers, each the exact tuple the kernel sorted by, so an answer's own cited URLs can never straddle a page boundary.
- The cursor pins the active revision, displayed run, evidence fingerprint, filters, and the SHAPE it was issued for (refused by name on the other); it omits the shape field for the default, so a cursor minted before the parameter existed still walks.
- A v1 active revision is refused with `validationError` rather than answered with an invented class.
- An empty page under `measurement.state = not_measured` is the absence of a measurement, NOT a measured zero.

### Visibility analytics

- `src/analytics.ts` (analytics and visibility score endpoints): `/analytics/metrics?queryClass=branded|non-brand` filters answers by the query-text class before any rate, bucket, model evidence, basket change or query change is computed; a basket change that moved only the other class is dropped. Bucket boundaries still come from every run, so both classes plot on the same dates. It answers 400 without a brand name, and on a published v2 plan, whose classes live on assignments (the visibility report reads that split). Model attribution is historical evidence, never project configuration: bucket membership follows `runs.createdAt` (the logical sweep time), not asynchronous snapshot persistence. For each provider and sweep, classify all tracked snapshots as `known`, `unknown`, or `mixed`; `null`/empty model evidence is preserved, and a provider absent from a sweep is not `unknown`. Bounded windows load only the latest prior provider sweep as an unreturned anchor, so the first in-window state can emit a truthful transition.
- `src/visibility-stats.ts`: `GET /projects/:name/visibility-stats` returns aggregated per-query mention/citation counts with a sample size, pooled across many answer-visibility runs (probe-excluded, completed/partial), with an optional per-provider breakdown.
  - It reads the RAW tri-state `answerMentioned` column (`checked` = non-null) so `null` ("not checked") is never coerced to not-mentioned — `mentionRate = mentioned/checked`, `citedRate = cited/(total - citationNotMeasured)`, null when no answer's citation was measured. `citationNotMeasured` counts answers from an engine that returns no sources (read through `readCitationState`).
  - Window via `since`/`until` (ISO), `lastRuns`, or `month=YYYY-MM` (mutually exclusive).
  - `shareOfVoice=1` adds pooled project-vs-tracked-competitor brand-mention share via `buildMentionShare` (opt-in — answer text is loaded only on that path).
  - Pure, testable `computeVisibilityStats` + the route.
  - `groupBy=topic` and `topic=` read query topics through current membership, one class at a time (see "Query topics").
  - It also hosts `GET /projects/:name/visibility-compare?from=YYYY-MM&to=YYYY-MM` — statistically honest month-over-month AEO comparison (share-of-voice-led + drift-robust, per-snapshot K-invariant rates, common query+provider basket, Wilson intervals, CI-overlap `verdict`, `modelChanges` diff of the configured model id); the calc is the pure `computeVisibilityCompare` in `src/visibility-compare.ts`.
- `src/visibility-compare.ts`: pure `computeVisibilityCompare` (no DB/clock; the `gbp-summary.ts` precedent) — the month-over-month engine behind `GET /visibility-compare`.
  - It restricts to the query+provider basket present in BOTH months, pools per-snapshot rates (K-invariant), and computes named + cited share of voice over the non-brand class, pooled (labelled `pooled`) only when the basket cannot be classified (SoV cancels engine drift so it carries the directional call).
  - It attaches Wilson intervals (`wilsonInterval` from contracts) and a CI-overlap `verdict` (`within-noise`/`moved`/`insufficient-data`).
  - It diffs the configured `model` id per provider into `modelChanges` (a config change is visible; a silent upstream version bump is not).
  - It reuses the exported `buildQueryAttribution`/`resolveCurrentQuery` from `visibility-stats.ts`.
  - `readVisibilityCompare(db, project, query)` is the shared monthly reader for REST, CLI and MCP; `readVisibilityContinuity(db, project, months)` returns only its continuity gates for readiness (the project frame, plus the frozen class frame when both months are schema-v2 history), without matching answer text. The four project metrics keep the project frame; `mention-rate` and `cited-rate` stay pooled across classes (`queryClass: 'all'`) for compatibility. Additive class rates use tri-state signal denominators and explicit `classification-unavailable` periods.
  - Advanced class rates use frozen report definitions, exact Property/group/market edges, execution location, provider, and assignment classes. Deduplicate shared answers per class. Match only comparable definition chains; material revisions cannot share a cohort. Runs of a display-only revision chain (relabels, an added market) read through the chain's newest definition, as the report does, so an added market compares across the revision. A scoped request leaves out runs whose definition lacks the scope and refuses only when no run in either month measured it. `classComparison` carries this cohort separately when no scope or marketKey is requested (provider/location narrow both frames with the reader's case-insensitive match); scoped requests use the frozen frame at the top level and refuse months with unreconstructable (schema-v1) runs rather than drop them. Frozen-frame answers with incomplete source capture leave every citation figure and are counted in `excludedUnknown`. Schema-v1 history preserves legacy output and makes class metrics unavailable.
- `src/visibility-attribution.ts`: `buildQueryAttribution` + `resolveCurrentQuery` — historical query attribution by stable `queryId` then snapshot `queryText` fallback.

### Results export

`src/results-export.ts`: `GET /projects/:name/results/export` — bulk download of every persisted answer-visibility query × provider observation as a versioned JSON artifact (`canonry.results-export/v1`) or spreadsheet-safe CSV attachment.

- Probe runs excluded by default (`notProbeRun()`, opt-in `includeProbes`); `kind = answer-visibility` only; inclusive `since`/`until` on run creation.
- Citation and mention exported independently (tri-state `answerMentioned` preserved, `mentionState` derived); `query` = snapshot-time text with FK fallback so removed queries keep history.
- Sentiment's identity verdicts are exported as stored: `mentionIdentity` (a Simple answer's `mention_identity`) and `wrongSubjectTargetKeys` (an Advanced answer's `wrong_subject_target_keys`, `[]` when none). The stored `answerMentioned` already applies a Simple verdict, so the export marks the same answers mentioned as `visibility-compare` and the Simple class rates (over their own sweeps and queries); `mentionIdentity` says why an answer is not. The Advanced `answerMentioned` is the portfolio brand, which no Property verdict changes, so it matches only the project-frame `mention-rate`: the class rates and scoped reads count Property mentions, which the export does not carry. `results-export-mention-identity.test.ts` holds both against `visibility-compare`. New CSV columns are appended at the end.
- Grounding evidence is extracted from the `rawResponse` envelope; the raw provider payload (`apiResponse`) is never exported.
- CSV cells neutralize leading `=+-@` (spreadsheet injection).
- Loads the full result set in memory — no pagination (fine single-tenant; revisit past ~100k snapshots).
- MCP: `excluded-protocol` (bulk attachment).

### Search Console totals (Critical)

The dimensioned search-data table is valid for RANKING and invalid for TOTALS. Read any clicks/impressions total from the property-level daily figures; summing per-query / per-page rows under-counts clicks (Google withholds rare queries) and over-counts impressions (one impression fans out per ranking page). `canonry google top-pages`: pages ranked by summed clicks, aggregated in SQL; the `totals` block is sourced from the property-level daily table (`totalsSource: "property-daily"`) and is null when no property figure covers the window.

`src/google.ts` (GSC):

- `GET /google/gsc/report` is a live, administrator-only Search Analytics read. A platform `siteUrl` applies to that request only. Never save it as the synced website or blend AI rows into website tables. Overall already includes AI. Keep Google’s missing position and absent rows distinct from zero.
- `GET /google/gsc/ai-performance` is the saved counterpart, for everyone who can read the project (`readGscAiPerformance`). It reads `gsc_report_days` and `gsc_report_breakdowns` only and never calls Google. `startDate` and `endDate` are the days it covers, `saved` every day there is, and `saved: null` means that no sync has read the report. Days before the site's first impression in web search are left out: it may not have been in Search Console yet, so their zeros say nothing. All traffic stands beside the AI figures only when it has every one of their days, and a share needs days that Google counted alike (`aggregation`).
- `GET /gsc/performance/daily` returns the website's saved AI days in web search as `generativeAi`, read by `readGscGenerativeAi` from the same `gsc_report_days`. The totals beside it already include them. A day without a row is not a zero, and `null` means that the window has no such day. The days start no earlier than the project's first stored search day, because the first sync reads more AI days than search days. Google answers with nothing for days before a property existed, so a change waits until the period before is known to have had data.
- `GET /google/gsc/surfaces` and `/google/gsc/ai-pages` (`gsc-surfaces.ts`) read the days and page months the sync saved. A day or page without a row is zero only inside `gsc_surface_coverage` or `gsc_ai_page_reads`.
- `view=dashboard` adds full-window results to the requested page. Keep the daily series independent of paging. Compute AI shares from matching ungrouped Google totals only. If the overall comparison is unavailable, keep the AI data and return null shares.

- GSC and Bing performance, inspections and sitemap lists belong to a specific site. Use `changeSearchSite` for every selection or disconnect. Leaving a site moves its observations and watermarks into `archived_connection_history` for all projects sharing the exact connection domain, and selecting a site moves its archive back, so readers only ever see the selected site. A route that changes `canonicalDomain` must call `moveSearchHistoryToDomain` in the same transaction, because the project takes on the new domain's sites. Pass it the apply mode: a preview checks the sync fence and moves nothing, because even a move that is rolled back pauses the server. Nothing is deleted: rows of an unknown site, and an older archive that newer rows replace, go under an empty `property_id`, which nothing restores. The config file can change outside the product, so `stored_search_sites` records the site the live rows came from, and every change moves the rows by that record: disconnecting, or selecting the configured site again, also puts another site's rows away. A job or route that stores GSC or Bing rows calls `claimSearchSite` first (not `GET /bing/coverage`, whose snapshot only counts live rows), with no `await` between reading the selected site and the call: it puts another site's rows away and brings this one's back. `changeSearchSite` keeps Bing's market keyword demand, and rejects a change while a site sync or inspection run is active for a project whose rows would move. Google URL inspections that have no run row must recheck the project's domain and its property before saving a result.
- Starting GSC, GA4 or Bing OAuth on a shared domain, or including a property in an OAuth start, requires an instance administrator. The signed state carries this authority to the callback. Recheck project ownership and domain sharing after the token exchange.
- A Bing connection has an API key or a sign-in, never both: whichever connects last replaces the other, and only after Bing accepts it. Neither changes a site that is already selected, so history moves only when the live rows came from another site. A sign-in is refused when its account does not have that site verified, and the old connection stays. Get the credential from `requireCredential` in `bing.ts` and pass it on unchanged. It is a string for a key and a `BingSignIn` for a sign-in, so never put it in a header, log or error yourself.
- Why a Bing sign-in cannot be used comes from contracts `bing-errors.ts`. `bingOAuthNotConfigured`, `bingSignInEnded` and `bingOAuthClientRefused` are for a person to fix (`VALIDATION_ERROR`, 400). `bingConnectionChanged` (somebody connected or disconnected meanwhile) is a 409, and `bingSignInNotSaved` (config.yaml cannot be written) a 500. Read the cause and the repair with `bingSignInFailure(error)`, and the outcome reason with `bingSignInOutcome(error)`. Each one ends a job at once, because every later call fails for the same reason. Never answer 401 for one: the dashboard reads any 401 as its own session ending.
- The rules for a shared connection ("Deployment posture and key authority") hold for Bing too. Another project's connection (`madeByAnotherProject`) also refuses the choice of a site. Whoever connects makes the connection its own. Take the project for a repair command from `reconnectProject`, so that nobody gets a command that the routes refuse. A project that may not connect again gets `BING_RECONNECT_ELSEWHERE`, which does not name the other project.
- GSC routes: OAuth connect/callback, property selection, sync, coverage, plus `GET /gsc/top-pages` (one row per page, `GROUP BY page` + `SUM(clicks)` in SQL so the response is bounded by distinct pages, not by the dimensioned rows behind them), and `GET /gsc/query-totals` (one row per named query over a window, folded, ordered and paged in SQL by `readGscQueryTotalsPage`, which a parity test holds to `mergeGscQueryTotalsWithFallback` so paged and unpaged readers agree; a page reads only its own rows; read-only, no Google call). `GET /gsc/query-pages` gives one row per query and page from the page-dimensioned table, filtered by text and by average position; a search that showed two pages is in both rows, so it is never summed into a query or property total. Its `window.earliestDataDate` comes from `readEarliestGscQueryDataDate`: the per-query tables only, never `gsc_daily_totals`, which can start before any per-query row was synced.
- **The dimensioned `gsc_search_data` table is valid for RANKING and invalid for TOTALS**: Google withholds rare/anonymised queries so its sum under-counts clicks, and one impression fans out across every query x page x country x device combination so its sum over-counts impressions (792 vs 1,142 clicks and 45,266 vs 34,916 impressions on one real property-month).
- `top-pages` therefore sources `totals` from the un-dimensioned `gsc_daily_totals` table, labels it `totalsSource: 'property-daily'`, and returns `null` when no property figure covers the window rather than falling back to the sum; `/gsc/performance/daily` reads the same table through `readGscDailyTotals`.
- Guarded by `test/gsc-top-pages.test.ts`, whose fixture makes the two sources deliberately disagree.

### GSC period comparison

`src/gsc-period-comparison.ts` is the pure period-vs-prior-equal-period comparison behind the GSC performance tiles (no DB/clock/I/O; the `gbp-summary.ts` precedent).

- It replaced a percentage taken off the fitted trend line's own START value, which is not a baseline: the fit is unconstrained, so it predicted **-13.98** impressions on day one for a real property and the tile printed nothing on a metric that had grown six-fold, and where it did print it described the LINE rather than the data (average position read as a 45.8% improvement across a window in which the property's real position got WORSE).
- It splits the SPAN THE CALLER HANDS IN, and the route chooses that span — this is the `basis` on the response.
  - `prior-window` (the default the dashboard gets) passes TWICE the selected window, so the halves land on that window against the equal-length period immediately before it; the route reaches back one window in the same read and then scopes `daily` / `totals` / `trends` / `window` to the selection, so the prior period is evidence for the percentage and never extra days of chart.
  - `split-window` passes the selection itself and its own two halves come out — used when there is nothing COMPARABLE before the window: `window=all` has no lower bound; a prior period the sync never reached would count its unsynced days as zero, halve its own baseline, and print a rise that never happened (`readEarliestGscDataDate` is the floor that refuses it — the mirror of the trailing frontier, and read only when there is a prior period to validate); and a prior period that reaches back only into dimensioned-only history is invalid for property totals, so the prior-window comparison returns not comparable and the route FALLS BACK to the split rather than blank the tile — the comparison's own `comparable` verdict is the arbiter, because that observed-data floor spans the dimensioned table too and so cannot see the prior period's source.
- `days` is the length of ONE period, so it equals the selected window under `prior-window` and HALF of it under `split-window`: a tile printing "vs prior {days}d" for the second names a shorter period than the control the reader pressed, which is why `basis` travels with the figure and both renderers name the two date ranges.
- `basis` is OPTIONAL on the wire — a server older than the field omits it, and neither renderer may assert a basis nobody sent.
- It splits over the CALENDAR, not the sparse row endpoints or row array, because Search Analytics omits zero-data days; a quiet half inside the project's monotonic observed-data frontier is an explicit `empty` period, while a range extending beyond that frontier has no comparison because the absent days are ambiguous, not proven zero.
- The split is boundary arithmetic rather than a per-day allocation, so an extremely wide custom range stays bounded.
- Any `dimensioned` evidence makes comparison unavailable because `SUM(gsc_search_data)` is invalid for property totals even on both sides.
- An odd span drops its OLDEST day so both periods are equal (a `prior-window` span is even by construction and never loses a day).
- CTR is each period's own `clicks / impressions` and position is impression-weighted, both matching the window totals: neither is additive, and a mean of daily ratios lets a one-impression day count as much as a thousand-impression one.
- `change` stays null when the prior period is zero or unmeasured, since growth from nothing has no percentage.
- Sign is mathematical, so a POSITIVE `position` means a worse rank and the renderer owns the arrow.

### Trend reads

`src/trends.ts` serves `GET /projects/:name/trends?surface=index-coverage|site-health|backlinks&window=` (or `&startDate=&endDate=`, a caller's own calendar range: never both, and the response's `window` is then null), the figures a dashboard tab's trend card leads with. The dashboard, `canonry trends` and `canonry_trends` read the same payload, so a figure and its change never differ between them.

- A figure is a stored LEVEL (indexed pages, a scan's score, a release's referring domains). `buildLevelTrendFigure` in contracts reads the latest value in the window and its change since the window's FIRST reading, in its own unit (`difference`) and as a ratio (null from a zero basis). Never sum levels across readings.
- `better` (`higher`, `lower`, `neither`) decides the change's `tone`. Pages scored and top-10 concentration are `neither`: their movement is neither good nor bad on its own.
- The window ends on the latest reading anywhere on the surface (`trendWindowSpan`), not on today, so a surface synced last week still shows its last 90 days. Defaults live in `TREND_SURFACE_DEFAULT_WINDOW`.
- A reading taken at a moment (a scan's `auditedAt`, a backlinks `queriedAt`) carries it as `observedAt`, keyed and ordered by it, so two scans on one UTC day stay two readings and a viewer west of UTC sees their own day. A calendar-day reading (a coverage snapshot) has `observedAt: null`.
- A group that never recorded a reading is left out; an empty surface answers 200 with no groups and a null span.
- Backlinks reads every Common Crawl release's crawler- and proxy-excluded totals in one query (`computeFilteredReleaseTotals`, the same figures `computeFilteredSummary` gives the tab for one release). Releases are ordered by crawl window (`compareReleaseIds`), never by when they were extracted, and read at the window's last month with the window as `label` ("May-Jul 2026"). A release whose domain rows are missing is unknown (null), never zero.
- Agent Readiness reads the scans `surfaceableSiteAuditFilters` (`src/technical-aeo.ts`) selects, the same ones the Agent Readiness score trend charts. A new surface that reads runs needs its case in `test/probe-exclusion.test.ts`.
- Adding a surface: a value on `trendSurfaceSchema` and its default window in contracts, a `readSurface` case here, the CLI title in `packages/canonry/src/commands/trends.ts`, and the OpenAPI enum.

### Google Business Profile

`src/gbp-local-posts.ts` also owns `POST /gbp/reviews/reply`. It requires `gbp.reviews.write` and a selected account/location. Match the live unanswered review, including the exact public name when `expectedReviewerName` is supplied (null means unnamed), before claiming both the project attempt UUID and the physical review. Never retry an uncertain PUT. Exact replay returns the saved acknowledgement without calling Google. Read `GET /gbp/reviews/attempt` with `gbp.read`, the attempt UUID, review resource and exact UTF-8 reply SHA-256 to recover a saved receipt. A missing receipt does not authorize another PUT. Google offers an upsert, so another writer outside this instance can still answer between the read and write.

`src/google.ts` (GBP):

- OAuth connect/callback (shares the Google OAuth client; `gbp` connectionType).
- Upstream Google 401 errors return `FORBIDDEN` (403) with `reason: gbp-reconnect` and `upstreamStatus: 401`; reconnect the Google connection without ending the caller's Canonry session. Canonry 401 is reserved for its own authentication failures.
- `GET /gbp/accounts` (accounts the OAuth user can access — account selection is **per project**).
- `POST /gbp/locations/discover` (resolves the account: explicit `accountName` > the account the project already tracks > first visible; re-pointing a project at a different account is destructive and requires `switchAccount: true`, which clears the old account's footprint via the shared `clearGbpProjectData` helper) + select/deselect. Deselecting a location clears that location's synced rows (`clearGbpLocationData` over `GBP_LOCATION_DATA_TABLES`, the list disconnect also uses) but keeps the location row; a repeat deselect clears again, and selecting again fetches current data only. A sync re-checks the selection inside its write transaction, so a deselect during the Google calls stays cleared. Location DTOs carry `websiteMatchesProject` (from `gbpWebsiteMatchesProject` in contracts: the website host must equal or be a subdomain of a canonical or owned domain; null without a readable host) and `websiteDomain`; discover leaves a new location with `websiteMatchesProject: false` unselected even with `selectAllNew`.
- `POST /gbp/sync` (creates the `gbp-sync` run, fires `onGbpSyncRequested`).
- The read endpoints `GET /gbp/locations`, `/gbp/metrics`, `/gbp/keywords`, `/gbp/place-actions`, `/gbp/lodging` (collapses to the latest snapshot per location), and `/gbp/summary` (the 30 days up to the newest stored day; `/gbp/metrics` takes `days` to read further back; scopes to the project's SELECTED locations — deselected/stale rows never pollute the aggregate, and `locationCount` matches the data covered — passes the server `asOfDate` to `buildGbpSummary`, which derives the complete-day anchor + freshness + daily timeseries from the data).
- `GET /gbp/reviews` (stored reviews newest first, `locationName` / `negative` / `limit` filters, `total` counted before the limit; plus each selected location's v4 `reviewsAccess` and its latest rating from whichever origin was observed most recently). `negative` and `replied` are derived here, with the project's `negativeReviewMaxStars` (echoed as `negativeMaxStars`) through `isNegativeReviewRating` in contracts, so no client re-derives them.
- Both GBP disconnect routes remove the connection and clear synced GBP data for all projects that share its exact domain. Another owner's project gets 400. Shared removal requires an instance administrator, even for a legacy grant with no owner. Review the affected projects and retry with the returned `confirmShared` value only after approval. Changes to the grant or project list invalidate that confirmation. Discovery checks that the original project, grant and tracked account still match before saving. If the grant is absent, `DELETE /gbp/connection` clears only the requested project. The generic route returns 404.

`src/gbp-summary.ts` — pure GBP summary calculation module (no DB, no I/O):

- `computeMetricTotals`.
- `computeWindowDelta` (recent-7d vs prior-7d per metric, both windows backfilled with the union of metrics as explicit `0`s; `deltaPct` is `null` when the prior window is `0` to avoid divide-by-zero).
- `computeFreshness` (reporting-lag detection: `dataThroughDate` = last non-zero day, `latestStoredDate`, `pendingDays` vs the `asOfDate` — only TRAILING zeros count, #658).
- `buildTimeseries` (per-day pivot over the most recent ~30 days, each day flagged `pending` when it falls in the lag tail).
- `computeKeywordCoverage` (total + thresholded count/pct), `summarizePlaceActions` (CTA-type presence flags), `summarizeLodging` (lodging / populated / empty counts).
- `buildGbpSummary`, which composes them — it anchors the recent/prior windows to the **last complete day** (not the lagging tail) so a reporting-lag artifact is never shown as a real decline.
- Takes an injected `asOfDate` (never reads the clock) so it's deterministic and unit-testable. Tested exhaustively in `test/gbp-summary.test.ts`.

### GA4 traffic window

`src/ga.ts` (Google Analytics 4 routes): **ONE WINDOW PER RESPONSE.**

- `/ga/traffic` resolves a single `measuredRange` before it builds any query, and the snapshot, AI-referral, and social-referral predicates all derive from it; `windowStart` / `windowEnd` / `windowDays` report it, and `periodStart` / `periodEnd` are retained aliases.
- Exact 7d/30d/90d/180d reads may use the matching precomputed summary for the denominator and deduplicated users.
- `all` and an omitted window mean full retained history: totals and sibling history routes stay unbounded.
- The latest sync summary may supply deduplicated users only when its dates cover every retained detail row; otherwise `totalUsers` is null. Never use that summary to narrow `all`.
- Any new figure added to `/ga/traffic`, and any new route whose numbers are read beside it, must use the same resolved range.
- Row shares are computed here, never in a surface: each `aiReferrals` / `socialReferrals` row's `share` comes from `breakdownShares`, so a table adds up to 1 (AI rows over their own sum; both it and `aiSessionsDeduped` count the session lens only), and each top page's `organicShare` from `shareOf`.
- `socialPlatformPerformance` (`src/ga-social-platform-performance.ts`) is the platform view across EVERY GA4 channel: sessions from `ga_acquisition_daily` and conversions from `ga_lead_events_daily`, each summed by (source, medium, channel group) on its own and grouped by `socialPlatformGroupFor` (a platform source in any channel; an unmatched source only in GA4's Organic/Paid Social; outside them a one-letter label never names a platform). Never union it with `ga_social_referrals`: `socialSessions` and `channelBreakdown.social` stay GA4's Social channel. Paid vs organic is `classifyAiReferralTrafficClass` without the landing page on both sides. Acquisition rows carry the event-scoped host, so a session that reaches a second host is a row on each with the same (session-scoped) landing page: platform sessions take the largest host row per day, source, medium, channel group and landing page, never the sum. Rates and ranks (conversions per 1,000 sessions, ranked only from `SOCIAL_PLATFORM_RANKING_MIN_SESSIONS`) are withheld through the shared `leadRateUnavailableReason` (`src/ga-lead-rate.ts`, also used by measurement analysis), including `sessions-before-leads` when the window holds session days before the lead history starts: the earlier of the first `leads` `ga_sync_coverage` receipt (receipts cover days with no conversions) and the first stored lead event. The whole-site reference divides by `ga_daily_totals` sessions only when the totals cover every day the acquisition table does; otherwise it is null.

### GA4 incremental sync

`ga-sync-coverage.ts` records successful queried days per project, GA4 property, reporting time zone, component and definition, including empty days. A sync fetches missing ranges and the latest two weeks; a day fetched while still recent is fetched again before it becomes reusable. Older receipts expire after 30 days for reconciliation. Save receipts in the same transaction as their rows, never after a failed/truncated fetch. Keep native whole-window summaries for distinct users and rates. Definition changes (including counted lead events) invalidate reuse. Coverage leaves and returns with the property's data. Existing rows without receipts get one full fetch when a sync asks for their days.

The requested range never grows to cover time away: months of a busy property are more rows than one GA4 report gives, so one range for both would fail every sync after a long gap. The plan lists those days apart, in `missed`: from the first day ever read, at most 180 days back, each day before the requested range that no sync read or that the last one read while it was still filling. For rows stored before receipts were, the days that their landing-page rows span count as read. `readMissedGaDays` reads `missed` once the sync's own days are saved, week by week. A week is saved for all the reports it is read for or for none, because rates compare their rows. A report whose own days failed sits out, and channel sessions and lead events catch up only together, because lead rates divide one by the other. A week that fails ends the reading, not the sync: the response's `missedDays` names the range it did not finish, and the next sync goes on there.

### GA4 property-bound data

Search Console and GA4 property lists query the entire Google account. Require administrator role and full-instance scope before contacting Google. Selecting a property on the saved domain-wide OAuth grant requires an instance administrator. GA4 service-account connections belong to one project. A project-scoped OAuth start may authorize only its own unshared domain; the callback checks again before saving the grant.

`src/ga-property-data.ts`. GA rows record no GA4 property (only the landing-page windows and sync coverage do), so a project's live GA rows must come from the one property it resolves to now (`resolveCurrentGa4PropertyId`: its service account, then its domain's OAuth `ga4` connection).

- `gaHistory` lists every table a sync fills, `ga_measurement_sync_state` included: its timestamps would turn the new property's first sync into an incremental one. Add a new GA table there; `ga-property-data.test.ts` reads every `ga_*` table from the schema and fails on one a move leaves behind.
- Every GA4 connection write reads the affected projects' properties first (`readGa4Properties`), then calls `moveGaHistory` in the transaction that writes its audit entry: `ga connect` (both paths), `ga disconnect`, and the Google routes for `ga4` (OAuth callback, `DELETE /google/connections/ga4`, `PUT .../ga4/property`). A new write path does the same. `moveGaHistory` puts the rows away in `archived_connection_history` and brings back what was kept for the property the project resolves to now.
- Rows came from the property the last sync read (`ga_sync_coverage`). For rows stored before coverage was, the landing-page snapshot names it, or else it is the property selected before the write. They move when that is not the property the project resolves to now, to another or to none. A project still on the same property (a rotated key, a repeated connect, an OAuth change its service account overrides) keeps its rows. Rows of an unknown property stay unless the new one has an archive.
- The OAuth connection is keyed by the exact domain, so its writes reach every project with that canonical domain (`projectsSharingGoogleConnection`), and each project whose rows move gets its own `ga4.history-moved` audit entry.
- A change made outside these routes (a hand-edited `config.yaml`, a project's new `canonicalDomain`) moves nothing by itself. `POST /ga/sync` calls `moveGaHistory` in its run, before it reads or stores anything, so two properties' rows do not mix unless nothing names the property of the first. The connection store is written before the rows move, so a move can fail and leave them behind: the next sync moves them or fails, and a repeated `ga connect` to the same property moves them too.

### GA4 Search Console landing pages

`src/ga-search-landing-pages.ts`: GA4's "Google organic search traffic: Landing page + query string" report, stored by `POST /ga/sync` (or `only: 'search-landing'`) and read by `GET /ga/search-landing-pages`.

- **Window snapshots, GA4 totals only.** One stored snapshot per `7d` / `28d` / `90d` / `180d` window, each ending yesterday in the property time zone, as GA4's own ranges do. `total` is the window row's GA4 TOTAL, never a sum of the page rows (users are distinct per grain; CTR and position are ratios). There is no `--start` / `--end`: a custom range could not be answered exactly.
- **Exact-window reuse.** `searchLandingWindowsToFetch` reuses a ready snapshot for less than one hour only when property, current reporting time zone, exact calendar bounds and `GA4_SEARCH_LANDING_REPORT_DEFINITION` match. Unknown time zones, legacy definitions and failed attempts refetch. The provider pins calendar bounds before I/O. Reuse never renews `syncedAt` or transfers run ownership, and `syncedComponents`/row counts report only fetched windows. Widening to 180 days requires a native full-window report, never merged distinct users.
- **One request per fetched window** (`fetchSearchLandingPages` in the GA4 integration). The Search Console metrics reject `date`, `sessionSource`, `sessionMedium` and `sessionDefaultChannelGroup`, so there are no daily rows and no source filter; Active users is GA4's plain `activeUsers` from the same request, which reproduced GA4's report (a google / organic filter did not).
- **Fail-soft, keep the last good snapshot.** `ready` replaces fetched windows and their page rows in one transaction; reused windows keep their original timestamps and run IDs. `unavailable` (GA4 refused the Search Console metrics, inferred for an unlinked property and not yet observed live) and `error` write only the `search_landing_*` state; the stored snapshot of the same property and its `syncedAt` stay, and the read returns them beside the status. The run still completes, and `syncedComponents` lists `search-landing` only when the snapshot was stored.
- **The snapshot belongs to one property.** Window rows carry the GA4 `property_id` they were read from. A failed attempt against a different property (the project was pointed at a new one) drops the old snapshot in the same transaction, so another property's figures are never shown as the last good snapshot. A connection write that changes the project's property puts it away with the rest of the project's GA data (see "GA4 property-bound data").
- **Stored data only, current property only.** The read makes no Google call, so a project that never synced reads `never-synced` with a null `total`. It resolves the project's current property from the stored connection records (`resolveCurrentGa4PropertyId`: service account, then the domain's OAuth `ga4` connection, the sync's order and the property `ga status` reports) and reads a window stored for any other property, or with no connection at all, as `never-synced` with no Total and no rows. A GET never deletes it; the next sync replaces it or drops it. Disconnect puts it away with the rest of the project's GA data.

### GA4 trend movers

`src/ga-source-mover.ts`: `findBiggestMover` picks the source whose sessions changed most, in either direction, over the last 7 days against the 7 before.

- Every source seen in EITHER period is a candidate, so a source that stopped sending sessions is a -100% mover.
- `changePct` comes from `deltaPercent` and is null from a zero prior; `changeBasis` is then `new`. Never fall back to a number: growth from nothing is not +100%.
- Below `MIN_PCT_BASE` prior sessions `changeBasis` is `small-base`, and surfaces state `changeSessions`, not the percent.

### OpenAI ads writes (Critical)

Activation manifest entity caps: the manifest SCHEMA enforces a fixed absolute ceiling of 1,000 entities (campaign + ad groups + ads). It participates in canonical manifest hashing and validates stored manifests, so it is never configurable and never tightens. Separately, the two entry points that accept a caller-assembled manifest (activation-grant creation and a NEW activate-tree execution) enforce an OPERATIONAL cap, default 100, tunable per deployment via CANONRY_ADS_ACTIVATION_MAX_ENTITIES (unset/empty = the default; any SET value must be a whole number between 1 and 1000 — anything else FAILS CLOSED, refusing new grant creations and activate-tree executions until the env is fixed, because silently substituting a cap nobody chose on a paid-mutation path is worse than refusing). Stored receipts are never re-capped: replay, resume-activation, and reconciliation of an existing operation ignore the operational cap.

Campaign-tree lifecycle writes are API routes (POST .../ads/campaigns|ad-groups|ads[/{id}[/pause|/archive]]), all gated on `ads.write`. Creates are always paused, status is never accepted on update, and an update requires the entity to be paused plus an expectedUpdatedAt that matches the live upstream revision.

ARCHIVE (POST .../ads/campaigns/{id}/archive, .../ad-groups/{id}/archive, .../ads/{id}/archive) is supported and IRREVERSIBLE, so it carries every guard pause carries and three more: the entity must already be paused (an active one is refused and told to pause first), the caller MUST pin the reviewed revision with expectedUpdatedAt (a stale value is refused), and there is deliberately NO status remediation — an unconfirmed archived state leaves the receipt `unknown` with `ADS_ARCHIVED_POSTCONDITION_FAILED` for reconciliation instead of a second irreversible write. Archive is intentionally NOT exposed as an MCP tool (classified `deferred`): it stays a human API surface.

The upstream `/archive` path and its `archived` status transition were VERIFIED LIVE on 2026-09-02 against a Canonry-owned test advertiser account. That run also proved the provider's LIST endpoints are eventually consistent: a campaign the direct single-entity read already reported `archived` was still reported `paused` by the campaigns list. An archive is therefore confirmed only by the archive response itself and, on reconciliation, by a direct GET by id — never by a list read.

`canonry ads live-delivery` is a LIVE provider read (status + metrics as the provider gave them) plus the stored-snapshot delta; read-only, bounded, at most one per project per minute. It sits behind `requirePaidReadScope` like the other live ads reads.

`src/ads.ts` holds the OpenAI ads (ChatGPT ads) routes: connection/status/sync + nested snapshot/insight/summary reads, and `ads.write`-gated image/campaign/ad-group/ad lifecycle mutations.

- Creates are forced paused; updates require the entity already be paused plus exact synced `upstreamUpdatedAt`.
- `landingPageQueryStringTemplate` (upstream `landing_page_configuration.query_string_template`) sets the tracking parameters the provider appends to click URLs, on a campaign, ad group, or ad. Creates take a template; updates take `null` to clear it and omit it to leave it alone. It is validated as a bare query string (unique keys, no leading `?`, no whitespace) that may carry only the documented macros, and it is NEVER expanded here — upstream does that. It joins a create's reconcile fingerprint ONLY when the caller supplied one, so receipts written before this field existed still match on recovery.
- Activation is exposed only through a separate `ads.activate` scope and a short-lived, human-issued `ads.approve` grant bound to the exact entity tree, advertiser account, and executor key; its bodyless resume route recovers only the existing operation under that exact executor, while generic reconcile rejects activation receipts.
- Every mutation inserts a durable `(project, operationKey)` receipt before I/O, replays identical requests, blocks hash conflicts, records ambiguous outcomes as `unknown`, and verifies/remediates its lifecycle postcondition.
- Manual generic recovery cannot claim a fresh pending receipt; the shared reconciler uses leases, exponential backoff, a five-attempt quarantine, exact parent/fingerprint checks, and a short-lived credential-fingerprint/account verification cache.
- Unresolved reads use opaque keyset cursors so permanent rows cannot wedge the first page.
- Provider credentials stay in config.yaml.

### OpenAI ads reads and live delivery

- `src/ads.ts`: the four LIVE planning reads (`/ads/account`, `/ads/geo/search`, `/ads/conversions/pixels`, `/ads/conversions/event-settings`) carry the same `requireAdminSession` + `requirePaidReadScope` pair as `/ads/live-delivery`, applied BEFORE the credential is resolved so a refused caller never reaches the provider: they are provider calls that spend on the ad account (the two conversions lists auto-paginate up to `OPENAI_ADS_MAX_PAGES`), not reads of stored data.
- The stored-rollup reads (`/ads/insights`, `/ads/summary`, `/ads/delivery-diagnostics`) now disclose the partial day the sync stores: each insight row carries `inProgress`, and each rollup window carries `inProgressDate`, both derived from the ACCOUNT's local date via `adsAccountToday` (a UTC-derived "today" names a different day for an account far enough east or west and would let a running total read as a closed one).

#### Live delivery read (`src/ads.ts`)

`src/ads.ts` also hosts `GET /projects/:name/ads/live-delivery`, a read-only LIVE passthrough that calls the provider on demand (no sync run, no snapshot tables) through the list/insight-only `AdsLiveDeliveryReader` seam and returns the provider's current status and metrics unaggregated, the matching stored values, and an explicit per-entity delta.

- It verifies account identity first (the key can have moved), bounds the walk with per-level caps AND a total READER-CALL budget, suppresses stored-only rows whenever the walk truncated or a sub-read failed (unwalked is not absent), and admits reads under TWO separate rules (`429` either way, `error.details.reason` says which).
- SINGLE-FLIGHT: a per-project in-flight marker, claimed synchronously before any `await` and cleared in a `finally` however the walk ends, refuses a concurrent read for as long as the first walk actually runs — a walk is unbounded in time (about 4040 upstream requests), so expressing exclusion as a duration let the claim expire mid-walk and put two walks on one account.
- MINIMUM INTERVAL: one read per project per minute between walks, counted from the last attempt that reached provider I/O — a failure after the first provider call holds the interval exactly like a success, because re-arming on failure would turn a provider outage into a retry storm, while a failure BEFORE the provider was touched writes nothing and can be retried at once (no compensating release exists, or is needed: the clock is only ever written where the provider is about to be asked something).
- `retryAfterMs` is present whenever the interval itself still blocks and absent on a concurrency refusal that has outlived it, since the running walk's remaining time is not knowable.
- The attempt Map is swept whenever an attempt is recorded so it cannot grow per-project forever; the in-flight Set needs no sweep because the `finally` bounds it to the requests actually running.
- `bounds` reports two different units on purpose: `maxReaderCalls` (40) counts logical list/insight reads, while each such read auto-paginates up to `maxPagesPerReaderCall` (`OPENAI_ADS_MAX_PAGES`, 100) and an insight read adds one more single-page request for the day in progress, so `maxUpstreamHttpRequests` (about 4040) is the honest upstream ceiling; the HTTP figure is a documented bound, since pagination happens below the reader seam.
- Every provider failure is reduced to a fixed surface label plus the numeric upstream status, never the upstream message, body, or code, so no credential material can ride an error into a response or a log.

#### Live-vs-stored comparison (`src/ads-live-delivery.ts`)

Pure live-vs-stored comparison engine (no DB/clock/network; the `gbp-summary.ts` precedent) behind `GET /ads/live-delivery`:

- `buildFieldDeltas` (status / reviewStatus / name; nothing when one side is absent, since `presence` already says it).
- `buildMetricDeltas` (per-date union of provider rows and in-window stored rollups; the provider's disjoint buckets for one date are summed, because impressions/clicks/spend/conversions are additive while the ratio metrics ctr/cpc/cpm are NOT and survive only verbatim in `liveMetrics`, and spend is converted from the insights API's decimal units to stored micros so both sides are commensurable).
- `liveComparisonWindow` (the compared date range, dated in the AD ACCOUNT's timezone via `formatIsoDateInTimeZone` because that is the zone the provider buckets by and the zone ads-sync stamps rollup dates with; deriving it in UTC drops the account's current local day for any account east of UTC and admits an unasked-for day at the other end, both of which report as drift that is not real — and the lookback is stepped by `isoDateDaysBeforeInTimeZone`, i.e. in CALENDAR days of that same zone, because a local day is 23 hours when a zone springs forward and 25 when it falls back, so a fixed 24-hour step moves the first day of the window and silently adds or omits a metric date).
- `buildLiveEntityComparison` and `summarizeLiveDrift`.
- The window's `startDate` is ALSO the date the provider range is asked to start at, from the start of that account-local day (`AdsLiveInsightsRequest.startDate`, resolved by the host through `startOfDayHourInTimeZone`, which is hour 00 except on the one day a year a zone that springs forward at midnight has no hour 00), so the first day of the window is a whole day on both sides: when the provider range instead began at the read instant's local hour, that day was a mid-day slice upstream against a full-day rollup and the diff manufactured drift on it on every read.
- The window's `endDate` is the account's CURRENT local day, and the provider range's UPPER edge is the START of that day (`startOfDayHourInTimeZone`), so the range covers the window's CLOSED days and stops. It cannot reach further: the provider refuses an `until` in the future with `400: time_ranges.end cannot be in the future`, failing the whole read, and it reports a daily bucket only when the range fully covers its boundaries, so no accepted edge returns the open day either.
- The host therefore reads that day from a SECOND, unranged provider call and merges it in (`readInsightDays` in the host's ads-sync); without it the live side omitted today while the stored side held it, and every read reported a stored-only day.
- Today is in progress on BOTH sides (live to the read instant, stored to the last ads-sync), so a difference there is snapshot staleness and is reported as the drift it is, while identical partial readings correctly report no drift.

### Traffic ingestion

`src/traffic.ts` holds the server-side traffic ingestion routes.

- Connect: `POST /traffic/connect/cloud-run`, `POST /traffic/connect/wordpress`, `POST /traffic/connect/vercel`.
  - Cloud Run accepts an omitted `keyJson` only for the saved service account's exact GCP project, service and region. Store the immutable Canonry `projectId` with uploaded or pre-provisioned credentials. A legacy entry needs an existing matching source row. A mismatch returns private setup links with the requested label and collection choice. Same-target retries preserve in-flight work. A target change archives the former source and starts a new history. A new source with `startFromNow` reads incrementally from creation time. Its first successful pull records `lastSyncedAt`. Activation, sync, backfill and doctor verify source ownership and target.
  - Vercel connect seeds `lastSyncedAt = NOW` so the first scheduled sync uses a tight window — leaving it null would fall back to `DEFAULT_SYNC_WINDOW_MINUTES = 30 days`, which exceeds Vercel `request-logs` retention (~14d) and would make every first sync throw a retention error.
  - Vercel connect also **auto-creates the project's `traffic-sync` schedule** (`*/30 * * * *`, idempotent via the unique `(project, kind)` index, registered with the live scheduler through `onScheduleUpdated`) in the same transaction as the source upsert, so the source actually keeps syncing without a manual `schedule set` step: seeding `lastSyncedAt = NOW` only keeps the FIRST window tight, and the schedule is what stops the watermark drifting into an unbounded — wedging — pull on a later trigger.
- `POST /traffic/sources/:id/sync` — see "Sync dispatcher" below.
- `POST /traffic/sources/:id/backfill` is async — returns `{ runId, status: "running" }` immediately; the background task replaces rollup buckets + sample slice in the window inside one transaction, days clamped to `MAX_BACKFILL_DAYS=30` to match Cloud Logging `_Default` retention, and `lastSyncedAt` only advances forward so backfill never undoes incremental progress; supports `cloud-run`, `wordpress`, and `vercel` source types.
- `POST /traffic/sources/:id/reset` is operator recovery: requires `{ advanceToNow: true }` — advances `lastSyncedAt` to NOW, sets `status` back to `connected`, clears `last_error`; used when an idle source has aged past the upstream retention boundary and every sync now throws.
- Reads: `GET /traffic/sources` (list non-archived), `GET /traffic/status` (composite of detail-per-source — single call powering `canonry traffic status`), `GET /traffic/sources/:id` (detail + last-24h totals + latest run, run filtered by `runs.source_id` so multi-source is correct), `GET /traffic/events` (windowed crawler / ai-referral rollups, defaults to last 24h, totals reflect the full window even when `limit` truncates; `kind` is one kind, a comma-separated list read by `parseTrafficEventKindFilter`, or `all`, and rows, totals and series cover only the kinds asked for. The dashboard keeps its chart on `all` and fetches table rows for the ticked series, and for a clicked bar by that bucket's exact span).
- A browser agent's requests other than page loads (`aiUserFetchBrowserNonPageHits`) go to no bucket, so each write path reports the count: pull and Queue syncs and the Cloudflare direct push return it, and pull syncs, Queue drains and backfills log it (`logBrowserAgentNonPageHits`), the only trace a scheduled sync or a backfill leaves. A new write path must do the same. It is not an outcome-telemetry count: the canonry.ai collector allowlists count keys.
- `POST /traffic/import` reads access-log lines into the project's `generic-log` source. The first request that parses a line creates it, in the immediate transaction that writes, so a failed import leaves no source and a request that parses none returns `sourceId: null`. It is staged when another source records the project's traffic, connected or in error after a failed sync: kept paused for activation and refused with `traffic-log-source-staged`, naming that source in `recordingSourceId`. Only lines with AI or social evidence (`hasAiTrafficEvidence` or `classifySocialReferral`) reach `writeTrafficEventBatch`; its `claimEvents` hook claims each line's fingerprint in `traffic_log_import_hours` (`traffic-log-import.ts`) in the rollup transaction, so a line is in the ledger exactly when it is counted, and the ledger never expires: a log can be imported again at any age. The guard against counting a request twice runs both ways. The import leaves a line to another (non-log) source that stored requests (rollups, journeys, agent journeys or samples) in the line's UTC hour, or in the hour before for a line in an hour's first second (only once that source read past the line), when the line is at or before where that source's counting ends: its `lastSyncedAt`, or the end of the window a capped WordPress drain reserved while its cursor is set, whose requests after its last page wait for the drain to resume (`otherSourceCoverage`, `linesCoveredByOtherSource`). The ledger keeps the span of each hour the log read (`covered_from` / `covered_through`), and every other write path drops the requests inside it (`withoutRequestsLogImportsCovered`, at whole seconds and from the second before the span, since nginx logs a request when it ends): pull syncs, backfills, and `writeTrafficEventBatch` for callers without `claimEvents` (the Cloudflare Queue drain and direct push). Syncs and Queue drains return the count as `logImportCoveredEvents` (a drain's run summary keeps it too), the direct push adds it to `droppedEvents`, and pull syncs, Queue drains and backfills log it. The writer journeys the claimed lines, and the request's lines without AI evidence join their visitors' journeys (`recordJourneyBatch`) outside the hours another source holds. `visitorStateAt` anchors scanner-burst, AI-referral and social-referral visitor retention to the newest request read rather than now, so an old log's state survives from one request to the next. `lastSyncedAt` is the newest request time any import has read, never moved back (it is computed from the source row read in the write transaction, through `writeTrafficEventBatch`'s function form of `sourceUpdate`) and never past the import; a line timed more than `TRAFFIC_LOG_IMPORT_FUTURE_SKEW_MS` ahead is skipped (`future-timestamp`). An import reports the `server_traffic` / `import` feature outcome, never `onTrafficIngested`. Sync, backfill and reset refuse a log source (`traffic-log-source-not-pulled`); `/status` grades it by `lastSyncedAt` against the doctor's 7-day recent-data window instead of sync runs, and answerability's next step names an import when every source is a log.
- Credentials are resolved through injected stores (`cloudRunCredentialStore`, `wordpressTrafficCredentialStore`, `vercelTrafficCredentialStore`); the per-adapter pull functions and access-token resolver are also injectable for tests.
- Upstream/auth failures throw `providerError()` (502) so CLI exit codes signal system errors.

#### Sync dispatcher

The sync route resolves the source row, sets up the run + shared error path, then branches by `sourceType`.

- Cloud Run uses a clamped time window (`startTime`/`endTime` + `lastSyncedAt` clamp).
- WordPress pages through the plugin's opaque `next_cursor` driven by the response's `hasMore` flag, persisting the final cursor to `traffic_sources.last_cursor` inside the same transaction as the rollup writes (see also "WordPress incremental traffic invariant" below).
- Vercel uses a clamped time window like Cloud Run but the `request-logs` endpoint paginates by page number with no resumable cursor, so the window is drained in adaptive time sub-windows (`drainVercelTrafficEvents`, `DEFAULT_VERCEL_MAX_PAGES=50` per sub-window). Two bounds keep a dense or drifted window from wedging the synchronous sync:
  - **(1)** the start is capped to at most `VERCEL_MAX_SYNC_WINDOW_MS=24h` before the sync instant — a watermark that drifted further is clamped forward and the skipped span is surfaced via `warn` (a backfill recovers it);
  - **(2)** the drain runs under a wall-clock budget (`DEFAULT_VERCEL_SYNC_DEADLINE_MS=4m`, override `vercelSyncDeadlineMs`) — on the budget it stops and the route commits the partial window and advances `lastSyncedAt` **only to where it drained** (the additive rollup makes a partial window safe), so the next sync resumes from there instead of one sync grinding for many minutes; if nothing drained before the budget the run **fails (visible)** rather than orphaning a `running` row.
- Retention is still enforced: if the drain can only serve a clamped tail it fails so `lastSyncedAt` never advances across missing history.
- Dedupe + rollup + telemetry are shared across all three branches.

#### Backfill dispatcher

The backfill route mirrors the same shape — `runBackfillTask` is adapter-agnostic and takes an injected `pullForBackfill: () => Promise<NormalizedTrafficRequest[]>` closure plus a `pullErrorPrefix` string so error attribution stays specific. The route handler validates credentials per `sourceType` up-front, then builds the closure:

- Cloud Run pulls a single `[startTime, endTime]` window via the Cloud Logging API.
- WordPress pages through the plugin's `[since, until)` window via opaque cursor.
- Vercel pulls the `[windowStart, windowEnd]` window with the large `BACKFILL_MAX_PAGES` budget — replace mode, so a budget exhaustion (`hasMore` still true) fails the run loudly rather than wiping the window's rollups and leaving a partial set.
- All reuse the shared replace-mode rollup transaction and the `lastSyncedAt`-never-rewinds invariant.
- After replacement, clear `aiReferralOlderCountUntil` only when no source referral row was written before v207's applied time (the same predicate as v211). Preserve the latest cutoff while older rows remain, including a cutoff moved earlier by the journey recount; event dates alone cannot distinguish corrected backfills.
- `aiUserFetchOlderCountAfterBackfill` then moves `aiUserFetchOlderCountUntil` back to the end of the source's last browser-agent (`BROWSER_AGENT_BOT_IDS`) hour before the window, counted or likely fake, when that is earlier, matching on project and source; it clears the mark when no such hour remains, and never sets one that was NULL. The replaced hours count page loads only; hours before the window keep the older count.
- The route claims the source sync lease before it inserts the run, and `runBackfillTask` renews it on a timer (`trafficBackfillLeaseRenewMs`, default one minute) until the task ends, then releases it. Each tick first re-checks the source: once a reset, reconnect or deactivation changed its generation, the task releases the lease and aborts the pull's `AbortSignal` (the Vercel chunk loop checks it per hour chunk), so fresh syncs are not blocked by a backfill that can no longer commit. Every pull sync (Cloud Run, Vercel, WordPress) claims the same lease before its run row, so a scheduled tick during a backfill gets `OPERATION_IN_PROGRESS` with no run and no provider call (the scheduler logs it as a skip). The commit check (`isSameBackfillSource`) is the source generation plus lease ownership; because syncs cannot move the watermark meanwhile, a moved watermark means an operator reset or reconnect, and the backfill fails without writing.

#### Cross-sync dedupe

- For Cloud Run and Vercel, `lastSyncedAt` clamps the fetch window forward to avoid wholesale re-pulls; the boundary second is then deduped via `traffic_sources.last_event_ids` (bounded ring buffer of `MAX_TRACKED_EVENT_IDS=1000` normalized event IDs from prior syncs, persisted inside the same transaction as the rollup writes).
- New sync IDs are prepended to retained previous IDs so a dup that re-appears across multiple subsequent syncs stays deduped.
- WordPress reuses the same ring-buffer logic for plugin-side cursor-boundary re-emissions.

### AI referral counts

`src/ai-referral-status.ts` holds the shared conditions for `ai_referral_events_hourly` reads:

- `referralLandedCondition()`: rows not answered with a proven Location redirect — 301/302/303/307/308 only, since a 304 is a served cache view, and status 0 = unobserved counts as landed on benefit of the doubt.
- `nonSubresourceReferralPathCondition()`.
- `countableReferralCondition()` composes both — the ONE condition for any figure presented as visits/sessions/arrivals.
- The redirect complement is always DERIVED as `total - landed`, never queried through a second hand-written condition.
- Status semantics come from `isLocationRedirectStatus` in contracts.
- Rows are arrivals, not requests (`ai-referral-arrivals.ts`). Hours written before 7.87.2 also counted a visitor's later same-site requests, about one per minute of a visit; rows keep no visitor or referer, so those hours cannot be corrected and no stored pass rewrites them.

### Cloudflare traffic doctor boundary

Doctor behavior must branch on the persisted `configJson.deliveryMode`, not
only `sourceType = cloudflare`. Legacy rows with no mode are direct push.
Only `direct-push` skips pull-watermark lag; `queue-pull` sources use the
ordinary pull checks and a durable source-scoped lease. Queue messages are
acknowledged only after the receipt + rollup transaction commits; a post-commit
ACK failure relies on receipt dedupe for safe redelivery.
`traffic.source.worker-version` applies to both `direct-push` and `queue-pull`.
It compares the last-observed, ingest-recorded `lastWorkerVersion` with the shared
`CURRENT_CLOUDFLARE_WORKER_VERSION`, not the persisted
`configJson.workerVersion`, so a package upgrade detects a stale deployment
before the source is reconnected. This is latest-batch evidence, not proof that
every deployment or queued message runs one version. When `lastWorkerVersion` is null, it warns with
`traffic.worker-version.waiting-for-first-event`. A mismatch warns with
`traffic.worker-version.stale` and requires regeneration and redeployment using
the source's existing delivery mode.

### WordPress incremental traffic invariant

WordPress incremental pulls always send the plugin a half-open `[since, until)`
window. `lastCursor` is only a keyset-pagination continuation inside that
bounded query; never send it without the time bounds. Reserve a fresh window
before provider I/O by persisting its lower bound in `lastSyncedAt` and its
fixed upper bound in `wordpressPendingUntil`; failures and capped drains retry
the exact same interval. A terminal page clears both continuation fields and
advances the watermark to that upper boundary. A legacy non-null `lastCursor`
without `wordpressPendingUntil` is ambiguous old-route state and must fail
closed until an explicit reset clears it. If the plugin claims more data but
supplies no new cursor, fail before the rollup transaction. Replace-mode
WordPress backfill is forbidden while either continuation field is set.

### Backlinks

`src/backlinks.ts` (Common Crawl sync + per-project extract):

- Summary/domains/history default to `source=commoncrawl`; the source discriminator remains readable for inert historical rows from older versions.
- With no `release`, summary and domains read the newest crawl window (`compareReleaseIds`), not the newest extraction: extracting an older release later must not make it current. Ids that are not Common Crawl releases keep the most recent query.
- `GET /projects/:name/backlinks/sources` reports Common Crawl readiness plus retained-source data availability. Common Crawl is `connected` when a release sync has completed AND the project has a Common Crawl summary (`readCommonCrawlSourceState` in `src/backlinks-source-state.ts`). Completed means `ready`, or `query_finished_at` set: syncing a release again re-queues its row while the stored rows stay intact, so the status alone would report every project disconnected for the length of the download. The `backlinks.source.connected` doctor check reads the same function, so the two cannot disagree; change the rule there, never in one caller. For a project without a summary, the check recommends `backlinks extract` only when a release is currently `ready`; historical completion alone requires `backlinks sync`. `autoExtractBacklinks` only queues a re-extract after a sync and is not part of it.

### Webflow page metadata

The preview and apply routes share a site-scoped resolver, show configured and
public evidence separately, and pass the provider locale parameter only for
secondary locales. Apply locks one project at a time and verifies the saved
fields by re-reading the page. Never publish from these routes.

### Agent Readiness crawl and audit

Agent Readiness is the product name for the crawl and AEO audit that earlier releases called Site Health, Technical AEO and the technical audit. Every route answers at the canonical `/projects/:name/agent-readiness/…` path and at the deprecated `/projects/:name/technical-aeo/…` alias: `technicalAeoRoutes` registers each handler under `AGENT_READINESS_PATH_SEGMENTS`. The OpenAPI catalog lists only the canonical path; `buildOpenApiDocument` derives a `deprecated` twin of each with the same parameters and response (`withLegacyAgentReadinessOperations`). Access tables and demo allowlists list the canonical path and derive the twin with `withLegacyAgentReadinessPaths`. The embed gate reads a request's `technical-aeo` path segment as `agent-readiness` (`src/auth.ts`), and the embed tab key `technical-aeo` is read as `agent-readiness` (`normalizeEmbedProjectTabs`). Add a new Agent Readiness route only through `agentReadinessRoutes(...)` and the canonical OpenAPI path; never register or document the alias by hand. The run kind stays `site-audit`.


- Powered by the `site-audit` run kind and `@canonry/agent-readiness`'s `runSiteCrawl`. A run crawls the sitemap plus internal-link discoveries, on the main domain and on each owned domain in its `sites` (the request's, else the project's `siteAuditDomains`; identity schema 5 includes the main domain and all extra sites). Reads name a site by bare host: the crawl summary's and score's `sites`, each page's `site`, and a `site` filter on pages, structure, issues and issue pages (`resolveSiteFilter`: any form of the domain; a site the scan did not cover is a 400 naming the ones it did). Structure always answers for one site, the main domain by default, because paths carry no host. The score route compares a scan only with a previous one that scored the same set of sites (hosts with a scored page; an older scan counts as its main domain); otherwise `deltaScore` and `trend` are null and `deltaUnavailableReason` is `sites-changed`. Page budget: the request's `maxPages`, else the project's saved `siteAuditMaxPages`, else the full site (the 50,000-page hard limit), for manual and scheduled scans alike; edges derived by the engine from the page count (pages × 50, floor 100,000) unless `--max-edges` is set. Hard limits: 50,000 pages / 1,000,000 edges. Dead-link analysis is off unless requested.
- Progress reports the exact durable phase and raw pages found / checked / failed counters — never a synthesized percentage.
- Dead-link reports are disabled unless the run used `--check-dead-links`. A listed dead link ALWAYS has a real 4xx/5xx status: an internal target the crawler could not fetch at all (timeout, reset connection, throttling under crawl concurrency) is counted separately as `unverified` and is never listed, because a failed fetch is a fact about the crawl and not about the link. `found` and `checked` both exclude unverified targets, so "0 found, 6 unverified" reads as "nothing broken, six we could not check" rather than as a clean bill of health.

#### Stored audit issues

`GET /agent-readiness/issues` and `/agent-readiness/issues/:issueId/pages` read the selected published non-probe attempt only. The helper batches retained audit fields, groups findings independently of scores, keeps independent critical defects actionable with their stored severity, and prefers retained cross-page groups over mirrored duplicate annotations. Findings from factors explicitly marked `applicable: false` are excluded from groups and affected-page membership; missing/null legacy applicability does not discard evidence, and independent critical defects remain visible. Page-finding recommendations are factor-scoped; defect recommendations are issue-scoped. Known informational title/metadata advice is advisory; other information is not a defect. Legacy/malformed absence has explicit coverage and cannot yield an available clean result. Null cross-page identities remain run-local.

Responses are capped at 16 KiB of pretty JSON (including provenance and cursor), with whole-row continuation and exact retained totals. A row that cannot fit fails explicitly. Reads also reject more than 512 MiB of retained evidence or 4096 distinct groups; a 16,400-page two-site scan holds about 226 MiB and reads in about 5 s. Cursors bind project, run, attempt, endpoint/issue and all retained evidence; limit may change between pages. These are stored reads in operation-access; no provider or crawl action is permitted.

#### Routes (`src/technical-aeo.ts`)

- `POST /agent-readiness/runs` persists normalized request identity, with the saved page budget already resolved, before queueing: only identical effective options reuse an active run; a sitemap, budget, depth, dead-link, `includeGeo`, or `includeAgentSkills` difference returns `409`. `includeGeo` defaults off and `includeAgentSkills` defaults on. Both are identity parameters, persisted before dispatch.
- `GET /agent-readiness/runs` is the Agent Readiness audit scan history: every non-probe site-audit run newest-first, each with `hasCrawlData`. Its `preferredRunId` identifies the default persisted scan independently of the history page limit; the dashboard uses that choice unless a run was explicitly selected or onboarding is following active work.
- A `runId` naming a real surfaceable run that published no crawl (a legacy score-only scan) gets that route's own no-crawl shape, NOT a 404; only an unknown or foreign `runId` still 404s.
- Crawl-scoped reads without a `runId` (`resolveCrawl`) select from the latest UTC scan date: prefer complete non-probe crawls, newest first (each covered the whole site, so a rescan after a fix replaces the earlier scan even when it fetched fewer pages); among incomplete crawls, the most fetched pages, then the newest. Scorecard/page reads (`resolveAudit`) pin that same crawl and reuse its selection metadata. When that crawl audited no page (a partial crawl stores no `site_audit_snapshots` row), a default read takes the preferred scored crawl by the same ranking (`resolveCrawl` with `scoredOnly`); an explicit `runId` stays pinned with `hasData: false`. The scorecard delta baseline is the scan a default read returned just before the selected scan was recorded. Only when no crawl exists do score reads fall back to legacy score-only snapshots by the same policy: date, then the newest completed audit, else the most audited pages and recency. `runSelection` exposes the reason, same-date total and up to ten candidates; explicit `runId` always pins the scan. A newer-day partial scan stays current: a `partial` crawl stopped at an operator-chosen budget, and a site larger than the page budget never produces anything else. Every crawl read carries `complete` / `termination` (`completenessOf`; `false` / null with no crawl), so an absent page or link from a capped scan is never read as site-wide, and the CLI prints the caveat. A scan with no crawl (scorecard-only, failed, cancelled, running) is never the default crawl. Only `changes` requires complete crawls; with only partial ones it answers `partial-not-comparable`.
- The scorecard's optional `affectedPageRanking` ranks recorded `pagesFailing + pagesPartial` by breadth over the audited-page population, then factor ID for ties; zero rows stay visible. `unavailableFactorIds` identifies missing counts, never estimated from averages. It leaves `factors` presentation order and worst-band severity unchanged. Factor populations overlap, so never sum the rows into a site total or infer visibility impact. No scored snapshot means no ranking.
- Crawl summary and page reads accept a UTC calendar `date` instead of `runId` (selection identity, mutually exclusive). A missing date echoes `requestedDate` with no crawl; it never falls back to latest. Dated no-data reads add `availableScanDates`: up to ten recent dates and ten matching month/day dates across years, each with its full distinct-date total. These are candidates for explicit selection, never automatic substitutions. Their `inventorySummary` counts the whole selected snapshot regardless of page filters/cursor. Page `healthReasonCounts` count the filtered set before paging. Both use bounded SQL state groups classified by `deriveSiteHealthReason`; unknown indexability never proves a canonical exclusion. New page cursors bind the selected run, attempt, date and effective filters; legacy offset cursors remain readable.
- The graph read carries `rootNodeKey` so the home page is identified by the server rather than guessed from a path or a depth.
- The dashboard graph reads only the persisted 20k-node / 50k-edge projection; agent reads traverse canonical page/edge rows without layout coordinates and return bounded/truncated states.
- Every link-bearing read tags each edge `isTemplate` (nav, header, or footer chrome) plus `templateSource` and `placementOccurrences` (which rule decided it and the DOM evidence behind it), accepts a `linkKind` filter (`all` by default, so an existing caller's counts do not move), and reports `templateDetection`, so an empty content-only list can never be mistaken for a real zero and no count silently mixes the placement and ubiquity rules.
- `templateSource` is derived at read time from the row plus ITS OWN scan's detection state, which is why `mapCrawlEdge` takes the detection: a scan that never recorded placement cannot report `placement`. It also reads the stored `templateRatio`, so an edge the fallback could not measure (a redirect, a canonical, an unresolved target) reports `unmeasured` instead of being credited to a rule that produced no number.
- Every audit factor on the score, pages, and page-audit reads carries `sharePct` (its share of the score, 0..100) beside its relative `weight`. Factor JSON stored before the field existed reads `sharePct: null` (`withRecordedShare`, and the schema default on the page-audit parse), never 0 and never the weight, and a complete evidence row without it stays `complete`.
- `isTemplate` is a strict boolean on every classified row, so `linkKind=content` returns the same set on the graph read, the link list, and the neighbour read.
- The graph read adds `totalTemplateEdges` / `totalContentEdges` beside the unchanged `totalEdges`, and its ready layout says whether template links were excluded from the physics.

## Common Mistakes

- **Catching `AppError` and manually replying** — duplicates the global handler. Just throw.
- **Importing from `apps/*`** — violates the dependency boundary. This package must be app-agnostic.
- **Hardcoding `/api/v1`** — use the `routePrefix` from plugin registration. Base path support requires this.
- **Forgetting to register new route file in `index.ts`** — the routes won't be mounted.
- **Hand-constructing error JSON** — always use factory functions (`validationError()`, `notFound()`, etc.).
- **Doing async I/O inside transactions** — SQLite transactions must be synchronous.

## See Also

- `docs/architecture.md` — system overview and data flow
- `packages/contracts/` — DTOs, error codes, Zod schemas
- `packages/db/` — database schema and migration patterns

### Saved-result cleanup

`POST /projects/:name/results/clear` previews exact visibility/research run IDs by default.
Confirmation deletes saved answers and derived run evidence in one transaction. Reject active
visibility/research work, sibling-project IDs, and any other run kind. Keep queries, plans,
schedules, audit history, Agent Readiness audit scans, backlinks, and usage accounting. Require an administrator
session or `runs.write` key. `GET research/runs` also returns safe configured API model choices;
never include credentials, quotas, or provider connection settings in that catalog.
History reads use `getCachedProviderModels` or bundled choices, never the live
`getProviderModels` callback. Cold or expired caches must not trigger discovery.

### Narrow research authority

`research.run` grants only bounded research creation, never tracking, sweeps,
settings, or credential writes. Match named capabilities to route `writeScope`
metadata; keep the shared scope helpers in contracts. Research history exposes
server-derived `access.canRun` and `access.dailyRunLimit`, separately from safe
provider metadata. Limited keys and viewer accounts share the same project/day
cap and idempotent receipts. Both `/research/runs` and `/research/batches` declare
`writeScope: research.run`; batches count each destination against the shared
cap and reject the whole batch before persistence or dispatch when over budget.
Count legacy viewer rows as well as rows with `initiatedBy.limited`. Admission
and project authorization still apply to idempotent retries. OAuth consent is intersected with the current role
and viewer opt-in. MCP's internal `delegatedUserId` retains user attribution and
viewer-only restrictions but must not change the principal's API-key kind:
paid-read and broad-instance credential gates must still run. Clients cannot
set that identity through key creation or forge it through a key name.

### Aero conversation history

`agent-conversations.ts` registers through the native host's authenticated scope,
using injected runtime hooks. All five operations require instance-administrator
authority before project lookup. New/resume snapshot pending work, atomically
archive/swap rows with the audit entry, then invalidate the runtime cache. Busy
turns cannot switch. Create `id` is identity (UUID, reused on retry); history
`offset`/`limit` are read pagination. Summaries omit message payloads. Deleting a
conversation deletes only its own compaction summaries, retaining shared notes.

### Sentiment (off by default)

`sentiment.ts` exposes stored settings, summary/evidence/comparison, explicit backfill preview/admission, and job receipts. `SentimentService` never calls TypeSafe. Install-administrator writes require an unscoped wildcard credential or administrator identity, including delegated role checks. `sentiment-source.ts` reconstructs Simple identity and query classes from the frozen sidecar and Advanced identity/classes/market edges from the frozen revision. A Simple subject's `qualifiedAliases` come only from the sidecar's `identity.qualifiedAliases` (absent is `[]`, so pre-feature subject hashes hold); the project setting is written through project PUT/POST and apply (explicit lists validated by `resolveProjectQualifiedAliases`, omitted keeps the stored list minus names that no longer qualify against the written aliases, display name and competitors) and never triggers the alias mention backfill. Competitor writes outside those paths (the competitors routes, discovery promote) drop a claimed name with `pruneQualifiedAliasesForCompetitors` and record it as `droppedQualifiedAliases` on their audit row, and export filters by the same rules, so an export always re-applies. It is sentiment identity (it reaches `subjectHash`) but not capture-replay identity. Deliberate parity exclusion: Advanced has no own-brand sentiment subject, and Properties keep their qualified-phrase `identityAliases`; the dashboard editor is deferred (the settings save omits the field, so the server keeps it). Both require complete provider slots and exclude probes. Model selection matches the served source model. Branded and non-brand summaries, queryId selections, and query/location breakdowns use only matching frozen usage edges and never share denominators. Read runIds groups must be explicit and mutually exclusive with runId; incompatible evaluators or subject/query identities return unavailable scores. Existing project overview aggregates its exact latest location-run group and exposes runIds provenance. Its explicit `overall` headline unions branded and non-brand answer-subject assessments and provider-slot identities without duplication, preserves incomplete/identity safeguards, and leaves class-specific scores unchanged; it stays for compatibility, and the dashboard and human CLI overview show `branded` instead; a project whose sentiment is off answers from settings alone, and a configured overview selects each run once per class (one `selectSentimentSources` result serves resolution, stored items and every aggregate). Summary query rows are per Advanced execution node (`executionNodeKey`, also an identity selector), sorted by query text and paged (`queryLimit`, signed `queryCursor` bound to the resolved selection). `include` (tuning) opts into per-engine `assessments` and per-location scores; a named `queryId` includes both. Breakdowns never repeat query rows. Branded summaries on an enabled project and install carry `criticizedProperties` (comparison periods omit it: they score matched units only, so their ranking would differ from the run's own summary) from `rankCriticizedProperties` over the property breakdowns: ranked by counts, never shares (mixed plus unfavorable, then unfavorable, then fewest favorable, then label and key), `keys` the first `SENTIMENT_CRITICIZED_PROPERTY_LIMIT` (5), `total` every Property with a mixed or unfavorable rating, and always empty with fewer than two property rows; non-brand reads omit it and unavailable reads drop it. Unadmitted outcomes are null and read paths never enqueue work. The jobs list returns job summaries with SQL-counted outcomes and `attemptCount`; the job read pages attempts newest first with a signed `nextAttemptCursor`. Disabled reads withhold outcomes, quotes, judged and completed-outcome counts, and compare refuses with `sentiment-disabled`. Compare treats a null returned model (a local abstention) as model-free and refuses `classifier-model-changed` only when two provider models appear. Settings report `invalid-config`, the install-wide `provider-authorization` pause (not ready) or `provider-rate-limit` pause, and `unsupported-evaluator-definition` for a definition frozen under an earlier template (`hasCurrentSentimentTemplate`). Advanced visibility engine rows expose exact `sourceSnapshotIds`, including an empty array for missing answers. Evidence-only `assessmentId` narrows already-authorized source/evaluator items; evidence-only `outcome` (page-selection identity, never scoring identity; repeated or comma-separated outcome codes, form/explode in OpenAPI) narrows the page to stored assessments with those outcomes and never changes how they were scored, and the page echoes it sorted as `selection.outcome`; evidence cursors bind both selectors, the resolved run group, every filter, and per-run evaluator fingerprint. Preview tokens bind frozen source hashes; idempotent receipt lookup precedes expiry and disablement checks. An Advanced run without language provenance is skipped as `legacy-missing-language`; answers left out only by query class are counted as `excluded-branded` / `excluded-non-brand`. A preview signs no token when nothing is eligible, and a date range with no runs freezes no runIds. Runtime I/O belongs to `SentimentWorker` in the host package.

`previous-rated` narrows history to runs with stored rated outcomes in the selected class and scope before loading
answers, checks at most 50 candidates, and returns separate reasons for changed
populations, incomplete/empty targets, and bounded searches. Select an older run
explicitly after a bounded-search refusal. Partial rated predecessors remain
eligible; evaluator and model changes remain comparison refusals.

### Audit investigations

Both history routes parse `auditHistoryQuerySchema` before querying. Exact action
and actor compatibility remain; action prefixes escape SQL wildcards, exclusions
apply before paging, and inclusive time bounds normalize to UTC. Keep telemetry
filtering and recursive notification redaction on every selection. Both competitor
replacement writers use `competitorSetChangeAuditFields` to retain set changes and
discarded names; never rewrite old audit records.

### Cloudflare Queue drain

The Queue sync in `traffic.ts` commits each batch before acknowledging it and
renews the source lease before every pull and ack; keep both. It drains while
Cloudflare reports a backlog, until `cloudflareQueueSyncDeadlineMs` (default 4
minutes, `CANONRY_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS`) or the
`cloudflareQueueMaxBatches` safety cap. A partial batch never ends the drain.
Cloudflare answers pulls empty now and then while messages wait, so with a
full batch or more waiting the drain waits after each empty pull
(`cloudflareQueueEmptyPullBackoffMs`, default 0.5, 1, 2, 4 and 8 seconds) and
stops only when every wait came back empty; it never waits past the deadline.
Under a full batch, two empty pulls in a row stop it without a wait, so it
never chases new arrivals. A partial pull of only unleased entries also stops
it. A failure after a committed and acknowledged batch ends the run `partial`
with the saved counts. Receipt lifetimes come from `loadQueueReceiptPolicy`, read
lazily at the first batch with events: live retention plus a margin, extended
when retention rises, floored by the newest non-fallback receipt when it falls,
and the 14-day fallback when the read fails.

Every exit sets a stop reason (`CloudflareQueueDrainStopReasons`), and every
finish path (completed, partial, failed) writes `runs.sync_summary` with the
drain's counts. A new exit from the loop must set its own reason; the
`queue-backlog` doctor check reads the latest reason to name the cause.

### Stored traffic samples

`traffic-samples.ts` exposes bounded stored sample rows with project/source scope.
Keep unknown traffic out of the default, require admin session authority, and
never allow embed access. Select public fields explicitly and parse classifier
evidence through the tolerant, stripping schema. No IP hashes, provider calls,
retention writes, or rollup changes belong in this route.

A browser agent's `aiUserFetch` evidence carries `browser` and `requestKind`
(`page`, `action` or `resource`); unless the sample is likely fake, only a
`page` sample was counted. Ingest reads the kind from the method, path and
query; the stored-traffic pass, when it relabels a sample, from its path alone.
A stored kind this version does not know reads as null.

### AI visitor journeys

`agent-journeys.ts` separately exposes user-triggered agent request sequences.
It groups source-bound correlation keys inside the selected window before filtering
Property/verification; idle gaps of 30 minutes split groups. No-IP requests remain
independent. List/detail are administrator-session reads, allowed to equivalent
project read keys but excluded from embeds. They never call providers or write.
Reads refuse more than 20,000 selected source/agent events rather than truncate;
list/detail counts describe retained requests, with source caps and gaps disclosed.
Detail ids anchor events, so late arrivals do not invalidate an existing anchor.
Advanced URL attribution uses `resolveMeasurementTarget` against the current plan,
never guesses markets, query classes or models, and leaves redacted/ambiguous URLs
unattributed. Keep source options available across source filters for the UI.

`journeys.ts` follows visitors who arrived from an AI engine. The pure core
(extract, sessionize) lives in `@canonry/canonry-integration-traffic`; this file
keys, stores and reads. Rules:

- Every traffic write path calls `recordJourneyBatch` inside its own
  transaction with the batch it just rolled up. The savepoint means a journey
  failure is logged and rolled back alone; it never fails the traffic write. A
  new provider gets journeys by producing `NormalizedTrafficRequest` rows; never
  add provider-specific logic.
- No secret, no writes. The visitor key is an HMAC under the install secret
  (`journeyKeySecret` from `ApiRoutesOptions`); never store or return an IP,
  and never return the secret.
- Writes are idempotent on `(project_id, source_id, source_event_id)` and
  visitor bounds only widen, so overlapping pulls and re-run backfills are safe.
- A new IP-and-browser key (no stored visitor, nothing earlier of its own)
  whose first arrival loads the same utm-tagged AI page as another key with the
  same browser within `JOURNEY_SAME_ARRIVAL_MS` is that visitor on a new IP:
  `resolveVisitorAliases` stores the link in `journey_visitor_aliases` and
  re-keys the batch before sessionizing, so later requests follow it, and the
  visitor read resolves a linked key. `mergeSplitJourneyVisitors` applies the
  same rule to stored visitors. Never join on anything weaker (another page,
  more seconds, browser-only keys): a false join hides a real person.
- A visitor stores at most `JOURNEY_MAX_REQUESTS_PER_VISITOR_DAY` requests per
  UTC day (AI touches are always stored); the days a key hit the cap are kept
  in `capped_days`, a set, so replays never inflate it.
- Visit times and counts are recomputed from the requests each visit holds
  after every write; a late outside arrival inside a stored visit moves that
  visit's later requests to the new visit.
- AI touches are marked on `journey_events.ai_touch`; the lookback reads them,
  not visit starts, so touches inside a visit count.
- Reads name `partialSources` (`JOURNEY_PARTIAL_SOURCE_TYPES`): sources whose
  logs miss later visits, such as the Cloudflare Worker. A Cloudflare source
  with `forwardPageViews` drops out once `lastWorkerVersion` equals
  `cloudflareWorkerVersionFor({ forwardPageViews: true })`; before that it shows
  the pending reason.
- `recordJourneyBatch` rethrows when the outer transaction is gone (some SQLite
  errors roll back more than the savepoint), so the traffic write still fails
  as one unit.
- Reads require admin session authority, never allow embed access, and make no
  provider call.

### Agent journey capture

`agent-journey-capture.ts` stores user-triggered agent requests separately from
human AI visitor journeys. Every traffic writer invokes `recordAgentJourneyBatch`
beside `recordJourneyBatch`, using the same normalized batch and install secret.
Its savepoint rolls back capture alone on failure, except when SQLite has already
lost the outer transaction. A source event is retained at most once; the source's
UTC-day counter permits 10,000 events and marks truncation only when a new event
would exceed that cap. Missing secret means no capture. Missing IP means an
event-specific unlinked correlation key, as does a verified agent without a UA.
The Cloudflare Worker verifies Web Bot Auth before delivery. Only its authenticated
push or a trusted Queue producer may supply the verified signing origin and key
thumbprint. Both flow through the existing verification manifest. Raw IP/UA never enter
the tables or response DTOs. Provider event IDs may contain private URLs; dedupe
lookup and storage use a domain-separated HMAC scoped to the project and source,
with raw IDs kept transient. `enforceJourneyRetention` also sweeps the dedicated
30-day agent event and daily-counter retention.

Start Web Bot Auth coverage only on the first claimed event from a capable
Worker. Match by normalized event identity because one Queue pull can mix
versions and repeat IDs. Write the receipt time once in the source transaction.
Keep the first report across interruptions. Clear the current period on a pause,
Queue replacement or older Worker delivery. Replays cannot renew push coverage.
A signature-only zero requires a single capable source spanning all requested
hours up to 00:00 UTC today, including Queue backlog and lag. Preserve recorded hits and bind
`webBotAuthCoverage` to the page cursor. These bounds do not prove uptime.

### Stored acquisition rows

`ga-acquisition.ts` aggregates stored sessions in SQL and pages grouped rows after
counting the full selection. It never requires a live GA connection. The normalized
page keeps meaningful query parameters; only the path-prefix filter ignores them.
`literalPathPrefixCondition` shares boundary-safe, escaped SQL matching with the
measurement analysis reader. Rows record no GA4 property; a change of property puts
them away (see "GA4 property-bound data").

### Window parsing

Stored readers share contracts `parseWindowIn` and `WINDOW_SETS`. Accept lowercase
`Nd` or bare positive days only when the endpoint supports that stored window.
Keep endpoint defaults and OpenAPI enums unchanged; failures include `field`,
`value`, and the precise `allowed` set. Calendar-date and ISO-instant filters
remain separate contracts.

### Config-as-code apply preview

`POST /apply` and `POST /apply/preview` share one transaction path. Preview runs
the real validation and writes inside an immediate SQLite transaction, then
throws its private rollback sentinel as the final transaction statement. The
wrapper catches only that sentinel and returns `ApplyPreviewDto`; no audit row
or post-commit callback may run. Keep project-scoped authorization before
notification planning. Preview output contains notification hosts and event
changes only, never stored or request webhook URLs. Redacted notification
sentinels preserve stored IDs, secrets, enabled state, createdAt and source.

### Partial project updates

PATCH `/projects/:name` is existing-project-only and validates the strict `projectPatchRequestSchema`. It shares preparation and transaction logic with PUT, merges measurement one level, preserves config source, and audits patched field names. Empty or revision-only patches are refused. Match `configRevision` in the update predicate before any audit or callback; stale updates return `PROJECT_REVISION_CONFLICT`. Keep project and provider-model authority identical to PUT.

### Competitor change preview

`competitor-change-preview.ts` plans add/replace/aliases through the shared
writer planner; removal preserves retained identity exactly as DELETE does.
It passes hypothetical identity and recomputed learned market names to the same
landscape reader as share of voice. It writes no rows and invokes no hooks.
The preview POST retains write-key authorization; detection GET remains a read.
### Stored answer-field completion status

The project DTO exposes optional `answerFieldsRecompute` (`full`, `competitors`,
or null). It reads the existing persisted mark and does not start work. Local
serve clears it after the latest requested pass; Cloud completes its existing
synchronous backfill before responding. Auto-alias detection is not covered.

### Stored operator read corrections

`status.ts` combines stored doctor health with integration state. Health fail
maps to failing and warn to warning; summaries and problem filters use that
aggregate. An explicitly selected project retains its health envelope even when
its integration list filters to empty. Host probes cache only successful results
so a corrected DNS or TLS failure can be rechecked immediately.

History rows include the current project name from the same scoped selection;
empty audit/run filters are invalid. Traffic samples accept timestamp or date-only
bounds (UTC midnight). Acquisition normalizes a landing-page filter with the same
`normalizeUrlPath` used when storing rows, retaining meaningful query parameters,
and refuses a rolling window combined with explicit date bounds.

Suggestion reads refuse oversized exact workloads before matching: at most
200,000 characters in one answer, 20 million evidence characters total, and
200,000 source references, in addition to the 10,000 eligible-answer cap. Return
`competitor-suggestions-work-limit` with narrowing guidance, never a sampled
result presented as exact. Add/replace competitor inputs validate registrable
domains; removals stay permissive so legacy invalid rows can be cleaned up.

## SEO data

`seo.ts` owns named project profiles, free refresh intents, durable sync admission,
and saved evidence reads. `seo.run` authorizes sync/cancel; `seo.write` authorizes
profile changes; both deny viewer sessions and delegated viewers. Read-semantic
intents perform no provider I/O and bind identity, profile revision, frozen scope,
provider account, pricing revision, and host policy. Customer projections exclude
provider operating costs; CPC and estimated traffic value remain legitimate SEO
metrics. `/seo/operator/tasks/:id` and its reconciliation write require host
operator authority, never merely an administrator session. Reconciliation records
a verified upstream receipt without repeating the paid request.

Advanced non-project domain metrics require exact host footprints; path/entity
Properties can use explicit keyword metrics. Domain intelligence cannot substitute
a broader domain for a Property. Saved evidence defaults to the latest completed
or partial job for the selected profile, independently of the latest refresh state.

`GET /seo/trends` reads saved refreshes for an explicit profile. Compare historical
reads with the latest completed or partial refresh's frozen measurement scope,
primary target, source and locale. Profile labels can change within a comparable
history. Market trends hold the planned non-brand query and market basket and
search settings fixed. Only settled tasks contribute readings. A rank found on
page one counts even from a partial search. A search that leaves first-page
membership unknown creates a gap. A fully checked page with no rank contributes
zero. Ranked-keyword trends compare the same search across refreshes with a fixed
sample limit. A search missing from the saved sample has a gap. The response
includes up to 100 suggestions from the full comparable window. An explicit
keyword can address any saved search in that window. Return provider collection
times, exact readings, and first-in-window changes through the shared TrendChange
contract. The inclusive window ends on the latest comparable terminal observation,
including unavailable refreshes.

Competitor discovery and keyword gaps are whole-domain project research for both
Simple and Advanced projects. Neither provider endpoint can promise an exact-host,
Property, group or market footprint; reject those scopes with project-scope recovery
instead of widening them. The saved profile explicitly names up to five competitor
root domains for gaps; each target/competitor pair reserves a shared and a missing
task under the same immutable intent. Comparison domains, locale, capability and
row limit are execution identity. `/seo/competitors` and `/seo/keyword-gaps` read
only stored evidence. Gap `shared` includes `outranked`. Both competitive reads sort the full saved
result before pagination, after gap filtering; use the shared contracts comparators.
Omitted sort preserves stored order, and missing metrics stay last both ways. Missing describes the provider database, not an exhaustive Google
absence; saved row totals never stand for provider-wide totals. Legacy task blobs
without the new result arrays read as empty. Market-ranking comparisons use the
shared `marketRankingRow` projection, including nullable best rival and rank gap.

### UI telemetry delivery

`POST /telemetry/ui` reserves `accepted:false` for disabled or unsupported collection. Host throttling propagates `QUOTA_EXCEEDED` (429), allowing the browser to recover on a later checkpoint without discarding the visit.

### Webflow structured data

Validate mapped JSON-LD before loading a draft and enforce the live field limit before writing. Use only the guarded public reader for schema comparison. A failed or partial fetch cannot establish a missing template embed.

Webflow asset transfer has separate signed S3 and public CDN policies. Pin DNS for each permitted request, refuse upload redirects and bound CDN downloads. Do not let raw storage errors or signed forms reach the API receipt.
