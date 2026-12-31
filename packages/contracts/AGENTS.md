# contracts

## Purpose

Shared DTOs, enums, Zod schemas, error codes, config validation, and **generic utilities** — the type and helper backbone of the monorepo. Every package imports from here. Never define shared types or generic helpers in consuming packages — see the "Shared Utilities" section in the root `AGENTS.md`.

## Key Files

| File | Role |
|------|------|
| `src/traffic-log-import.ts` | Browser-safe bounded access-log line streaming, timestamp-aware chunking, and confirmed import-response summaries, shared by CLI and dashboard callers. |
| `src/operation-access.ts` | Shared stored, live, and write operation classification used by REST, CLI, and MCP metadata. Keep the explicit live and semantic route tables synchronized with OpenAPI paths. |
| `src/errors.ts` | `AppError` class, `ErrorCode` union (27 codes), factory functions, and `describeError` — the shared way to render a caught `unknown` as text. Prefer it over `err instanceof Error ? err.message : String(err)` everywhere: that `String()` branch renders a thrown plain object as `[object Object]`, and the `no-base-to-string` lint rule only catches it where the value is typed `unknown`. `describeError` keeps the Error and string paths identical, reports null/undefined as `'unknown error'`, JSON-serializes anything else, and never throws. Note the one place it must NOT be used: `integration-cloudflare-worker`'s generated Worker source is a template literal, so a call there would compile to a reference the edge bundle cannot resolve. |
| `src/log-redaction.ts` | Pure bounded redaction for structured runtime values and diagnostic strings. Shared by console/Fastify logging and durable storage; masks full cookie headers, URL keys and spaced secret labels, drops opaque escaped secret assignments, and avoids unsafe object getters and request/body graphs. A `provider` field keeps its name string (which engine failed) but an object under it is dropped like `providerBody` / `providerResponse`. `redactKnownSecrets` replaces credential values the process holds (a provider key, a Cloudflare token) wherever a vendor message quotes them, which pattern redaction cannot see. |
| `src/operational-logs.ts` | Strict runtime-event, query, and page DTOs. Identity and time filters, sanitized messages, retention policy, and loss counters are the same across REST, CLI, and MCP. Runtime logs are not business audit history. The strict DTOs are the server's redaction boundary (only known context keys are saved or returned). Clients read pages with `operationalLogListReadSchema`, which drops unknown keys instead of rejecting the page. A context field added after a strict reader shipped (today `provider`) goes in `OPERATIONAL_LOG_OPT_IN_CONTEXT_FIELDS` and is returned only when named in the `x-canonry-log-fields` request header, so older adapters never see it. Use a header, not a query parameter: `logQuerySchema` is strict, so older servers would 400 a new parameter. Older readers are just as strict about every other level of the page, and only context fields have an opt-in path. So a new entry, page or `retentionPolicy` key, a new `level` or `retention` value, or a looser bound needs its own opt-in path (or a coordinated adapter upgrade) first. `test/operational-logs.test.ts` fails on any such change by comparing the strict page with the shipped contract in `test/fixtures/operational-logs-v1.ts`. Never edit that fixture to make the test pass. |
| `src/telemetry.ts` | Telemetry DTOs and `normalizeTelemetryStatus`: shared legacy-response normalization and anonymous-ID masking for API hosts, ApiClient/MCP, and CLI output. |
| `src/referral-assessment.ts` | Strict query and response contract for read-time server-referral burst evidence; adjusted estimates never replace raw headlines or assert human visits. |
| `src/provider.ts` | `ProviderName`, `ProviderConfig`, `ProviderAdapter` interface; `isSearchLocationIgnored` resolves unapplied search-tool locations; `defaultProviderDisplayName` names a provider for people ("OpenAI") where the server's catalog is not loaded |
| `src/provider.ts` OpenRouter routes | `openRouterRouteName` / `openRouterRouteModel` preserve fixed `openrouter:vendor/model` measurement identity; `providerConnectionName` resolves shared credential/quota authority. `isProviderAvailable` resolves route readiness from the connection; `isSweepProvider` excludes a connection with no selected model. |
| `src/provider-routes.ts` | Routed families (`ProviderRouteFamily`: OpenRouter models, answer-service profiles). Pure resolvers take the family list: `resolveProviderRoute`, `routeConnectionName`, `isConcreteProviderName` (a bare routed connection is never a target), `isRouteAvailable`, `routeFamiliesOf`. The OpenRouter helpers in `provider.ts` wrap the OpenRouter family; `providerConnectionName` / `isProviderAvailable` / `isSweepProvider` take an optional family list (default OpenRouter only), so callers must pass the host's families wherever an answer-service route can appear. `adapterConnectionName` reads a registered adapter's own family. |
| `src/provider-eligibility.ts` | `ProviderKind`, `ProviderWorkflow`, `isEligibleFor(subject, workflow, 'explicit' \| 'implicit')`: implicit selection never admits an answer service; explicit selection admits one only for its profile's workflows. `canGenerateText` gates every generation role. |
| `src/settings.ts` | Provider lifecycle DTOs distinguish saved overrides from inherited model, endpoint and request-limit defaults. `providerSettingsUpdateRequestSchema` preserves omitted fields; explicit `reset` removes overrides and rejects conflicting set/reset fields. Connection metadata is credential-free and carries host mutation capabilities, blockers, saved project usage and opaque concurrency revisions. The connection test's contracts live here too: `providerConnectionTestResultDtoSchema` with `ProviderConnectionTestStatuses` (`connected`, `failed`, `not-verified`), `ProviderConnectionTestErrorReasons` for its refusals, and `providerConnectionLastTestDtoSchema`, the stored latest test each connection carries as `lastTest`. |
| `src/answer-evidence.ts` | Vendor-neutral answer evidence: source relationships (`CITATION_ELIGIBLE_RELATIONSHIPS`), completion (pending keeps the job id), usage and cost basis (unknown is null, never zero), execution identity, location treatment. Helpers derive cited domains and legacy grounding sources from eligible sources only, `deriveRetrievalStatus`, `resolveLocationTreatment`. |
| `src/answer-service.ts` | `AnswerServiceDescriptor` / `AnswerServiceProfile`, `answerServiceDescriptorProblems` (the rules every vendor passes, run by the shared conformance test), the catalog profile summary DTO, and `formatAnswerServiceRouteLabel` for profile and service attribution in saved measurements. |
| `src/sse.ts` | Pure Server-Sent Events parser (`createSseParser`, `parseSseText`); an event left open at end of stream is reported, never dispatched. |
| `src/sweep-pricing.ts` | Per-answer cost estimates: `DEFAULT_MODEL_PRICES` (built-in Claude table, exact model ids), `resolveModelPrice` (config.yaml override beats the table; unknown id → null), `estimateAnswerCostMicros` (integer micro-USD, batch discount on tokens only, rounded once), `buildSnapshotUsage`, and `usageCount` for reading a provider's usage fields |
| `src/status.ts` | Stored instance integration health, per-project status, the last scheduled health verdict, and optional host MCP readiness. This DTO does not trigger provider work. |
| `src/health.ts` | MCP transport status and optional hosted readiness. A hosted `ready` state carries the public MCP URL; `unavailable` carries a recovery reason. These are server prerequisites, never proof a client authenticated or completed a stored read. Older hosts may omit hosted readiness. |
| `src/project.ts` | Project DTOs and Zod schemas, including strict existing-project partial updates and optional revision guards |
| `src/technical-aeo.ts` | Agent Readiness crawl and audit contracts, plus the canonical/legacy path segment helpers (`AGENT_READINESS_PATH_SEGMENTS`, `legacyAgentReadinessPath`, `withLegacyAgentReadinessPaths`). `factorStatusFromDistribution` preserves the worst page band in a site summary, with separate failing and partial counts. `siteAuditScoreSchema.affectedPageRanking` carries server-ranked below-pass breadth over audited pages with unavailable factor IDs; it does not reorder factors or estimate missing counts. `deriveSiteHealthReason` distinguishes terminal redirects, canonicals pointing elsewhere and unknown evidence; a stored noindex or blocked verdict takes precedence over a canonical pointing elsewhere. `siteAuditRunSelectionSchema` explains latest-date scan selection and bounded same-date candidates. `siteAuditPageBudgetSchema` (whole pages, 1 to `SITE_AUDIT_MAX_PAGE_LIMIT`) is the one page-budget bound: a scan's `maxPages`, and the nullable saved `siteAuditMaxPages` on project upsert, project DTO and config spec (`null` = full site). `normalizeSiteAuditRunRequest(request, savedMaxPages?)` resolves `maxPages`, then the deprecated `limit`, then `savedMaxPages`, then `SITE_AUDIT_DEFAULT_PAGE_LIMIT` (the full site, equal to the hard limit). Every run creator calls it before `siteAuditRequestIdentity`, so identity carries the budget a run used. |
| `src/run.ts` | Run and grounding source types |
| `src/audit-actions.ts` | Every change the server records (`AuditAction`) with the sentence Change history shows for it (`auditActionLabel`, and `auditActionCountLabel` for a day's count). `writeAuditLog` accepts no other name, so add the sentence first: past tense, dashboard words, never the recorded name. Keep the sentence of a name that is no longer recorded; stored rows still hold it. |
| `src/social-monitoring.ts` | Social monitoring contracts (`social-monitor` runs): `SocialMonitorPlatform` (`x`, `reddit`, `linkedin`), `SocialMonitorAdapter`, search input, normalized `SocialMentionResult` (`linkedUrls`: the project URLs a post links to), and the platform-list and project social config schemas, which are not in `configSpecShape` until apply, preview and export store them. Separate from `social-platform.ts`, which groups GA4 social referral sources; shared ids are spelled the same. Credentials stay in `config.yaml`: install-level app credentials (`SocialMonitorConfig`) and, for platforms that authorize per project, `SocialMonitorProjectGrant` keyed by `projectId`; the project social config schema is strict. A search needs a query or a domain; `matchedQuery` is null for a domain-only find. |
| `src/provider-batch.ts` / `src/run-dispatch.ts` | Batch dispatch (#1201): provider-level vocabulary (dispatch mode, batch status, usage, prices, the adapter capability) and the run layer on top of it — `resolveRunDispatchModes` (the one eligibility rule set, applied at queue time), `describeBatchIneligibility` (the only wording of each reason), the batch ledger `outcome` enum, and `summarizeRunUsage` (the run detail's usage sum; an answer without usage counts nowhere, an unpriced group's cost is null). |
| `src/simple-measurement-definition.ts` | Frozen inputs for simple runs: identity, exact queries, query classes, location, and requested models. The builder uses the shared classifier. Unknown classification stays null. Canonical serialization preserves exact values and sorts set-like collections. The identity freezes optional sentiment-only `qualifiedAliases` (resolved by `resolveProjectQualifiedAliases` in `project.ts`, stale entries dropped), omitted when empty so pre-feature checksums never move; the stored schema applies no write rules, so a later rule change cannot orphan a sidecar. |
| `src/snapshot.ts` | Snapshot DTOs and diff types |
| `src/research.ts` | Research DTOs and shared helpers for exact-text deduplication and declared template bindings/expansion. |
| `src/scopes.ts` | Shared read-only classification (`read` or named `*.read`, unless explicitly write-granted), restricted write grants (`research.run` and Ads), and delegated-consent intersection. Adding an action grant must keep API gates and MCP catalogs aligned. |
| `src/query-tracking.ts` | Shared workspace, assignment preview, and commit DTOs. Tokens bind the exact mutation and workspace. Workload counts belong to the API. |
| `src/query-topics.ts` | Query topic contracts (Simple projects): topic DTOs and write requests, `queryTopicNameKey` (names unique without regard to case or spacing), the reserved `UNASSIGNED_TOPIC_NAME`, `queryTopicReadFilterSchema` (the `topic` a read echoes, `membership: "current"`), and `spec.topics` (`configTopicSchema`, `findConfigTopicProblems`). Topic writes key queries by `normalizeQueryText`, never by query row. `QUERY_TOPIC_SORT_ORDER_MAX` bounds `sortOrder` on every write surface. |
| `src/visibility-report.ts` | Frozen result selection, independent query-class populations, rates, trends, paginated answers, and competitor provenance. Plain request schema supports MCP JSON Schema. `populations[].comparison`: change since the previous eligible whole-project sweep, with the delta invariant enforced in the response refine. `visibilityReportScopeErrorDetailsSchema` / `parseVisibilityReportScopeErrorDetails`: typed retired-scope details; `retired-market` always pairs with kind `market`. |
| `src/config-schema.ts` | Config file Zod validation |
| `src/seo.ts` | Provider-neutral SEO profiles, customer-safe intents and stored evidence; separate internal adapter receipts preserve unknown cost as null. Keyword difficulty is a provider score, ad competition a fraction, and traffic estimates never become first-party observed traffic. |
| `src/seo-research-sort.ts` | Organic competitor, keyword-gap, and ranked-keyword ordering, filtering, disjoint band/gap counts, and per-URL page roll-ups before pagination. Explicit sorts keep nulls last in either direction and fixed ascending identity ties; omitted sort retains stored order. |
| `src/models.ts` | Shared model types and `formatModelName`: catalog-backed display labels with readable historical-ID fallbacks; presentation only, never execution/filter identity. |
| `src/model-pointers.ts` | Hand-maintained record of dates on which a provider changed the model behind a moving id (`chat-latest` and friends), plus `evaluateModelPointerExposure` (did a change land while the project was running that id?) and `buildModelChangeNotice` (the plain-language caveat both the dashboard and the CLI render — the ONLY wording of it; the DTO carries facts, never prose). Add a new dated entry to `MODEL_POINTER_EVENTS` whenever the provider's changelog announces one, AND move `MODEL_POINTER_REGISTRY_CHECKED_THROUGH` to the day you re-read the sources — every disclosure states that date, so a stale one reads as knowledge we do not have. |
| `src/time-window.ts` | `WINDOW_SETS`, strict positive-day/all token parsing, command-specific validation, and canonical numeric periods. Every stored reader keeps its own supported set and default. |
| `src/analytics.ts` | Analytics response DTOs, plus the shared query-window resolvers. `parseWindow` REJECTS an unrecognised window (it used to fall back to `all`, so `--window 60d` returned every row ever stored under the label the caller asked for, a wrong number with no signal attached). `resolveDateRange({ startDate, endDate, window })` folds explicit inclusive `YYYY-MM-DD` bounds and the rolling window into one range: explicit dates win, the window only supplies a cutoff when no `startDate` was given, both boundaries are validated as real calendar dates (a TEXT `date` column would compare `2026-02-30` without complaint), and `explicitDates` tells a caller whether a precomputed per-window rollup can answer the request. |
| `src/decimal-integer.ts` | Use `integerParameter(z.number().int()…)` for integer query strings and typed inputs. Put any default inside the wrapper to preserve the published schema. `parseDecimalInteger` rejects partial, fractional and unsafe values before they can select a different row. |
| `src/formatting.ts` | Generic formatters: `formatPercent` (the one way a ratio is shown: one decimal, `0%` / `100%` only when exact, `<0.1%` / `>99.9%` at the edges, `—` for a missing value; pass the field's declared unit), `formatNumber`, `formatAxisNumber` (a chart axis tick: compact like `formatNumber`, with a second decimal when one would misstate the tick, so 1,050 reads `1.05K`), `formatPerThousand` (a count per 1,000, such as conversions per 1,000 sessions: one decimal, `0` only when exact, `<0.1` for a real count that rounds to none, `—` for a missing value), `formatDate`, `formatIsoDate`, `formatIsoDateInTimeZone` (`YYYY-MM-DD` as observed in a named zone, for dates that must line up with a third party that buckets by ITS local day; degrades to the UTC date on a bad zone), `startOfDayHourInTimeZone` (`YYYY-MM-DDTHH` for where a calendar day STARTS on a named zone's wall clock: hour 00 except on the one day a year a zone that springs forward at midnight skips it, so a range boundary never names a wall-clock hour the zone never had; degrades to hour 00), `startOfNextDayHourInTimeZone` (`YYYY-MM-DDTHH` for where the NEXT calendar day starts, i.e. the EXCLUSIVE upper edge that contains the whole of a given day: use it to say where a local day ENDS, such as whether a bucket falls wholly inside a window; NOT as the upper edge of a live request over the day in progress, which is by definition in the future and which a third party may refuse outright rather than clamp, as the OpenAI Ads insights API does with `400: time_ranges.end cannot be in the future`; a calendar step, not +24h, so the 23-hour and 25-hour local days land right), `isoDateDaysBeforeInTimeZone` (the calendar date N CALENDAR days before the date an instant falls on in a named zone — use it for EVERY "N days back" boundary that is a calendar date, because subtracting N × 24h from the instant is not calendar arithmetic: a spring-forward local day is 23 hours and a fall-back one is 25, so the fixed step lands a day off around a transition and the window gains or loses a date), `inclusiveDayCount` (calendar days a `YYYY-MM-DD` range covers counting BOTH ends, on UTC midnights so no daylight-saving transition can move it — the unit a window is LABELLED in, so an off-by-one turns a "30 days" label into a claim the numbers do not support; `null` for a malformed or inverted range, since a `0` would read as a real, empty window) |
| `src/index-coverage.ts` | `deriveIndexCoverage` — per-page index state from search-analytics impressions, falling back to URL Inspection. Impressions prove indexing for free at any site size; their absence proves nothing, so an unmeasured page is `unknown` rather than `not-indexed`. |
| `src/url-normalize.ts` | Canonical host extraction, Public Suffix List-aware domain identity, exact-or-subdomain matching, and prose-domain extraction. Bump `URL_PATH_NORMALIZATION_VERSION` when path-normalization changes require repairing stored GA paths; startup uses that version to skip completed repairs. `test/url-normalize.test.ts` pins `normalizeUrlPath` outputs per version and fails until you bump it. |
| `src/brand-matching.ts` | Unicode-aware exact matching for approved brand aliases across case, spacing, and punctuation presentation variants; never fuzzy metric attribution |
| `src/answer-prose.ts` | `answerProseForMentions`: the answer text with citation markup removed (chips, links labelled with a URL, a path, a lowercase host, or a citation number, reference and footnote markers, bare `http(s)://` URLs, provider citation markers), keeping ordinary and brand-cased link labels and hosts written in prose. Every mention matcher over stored answer text (project, competitor, Advanced Property) reads this, never the raw text; URL matchers read cited URLs, never answer text. `stripCitationChips` removes only chips, for the recommended-competitor extractor, which still needs prose links' `[Name](url)` markdown. |
| `src/traffic-analytics.ts` | Stored traffic activity totals, operators, paths, referrals, and daily trend DTOs. `parseTrafficAnalyticsPeriod` validates the supported periods (7, 14, 30, 90, 180 days); omitted input defaults to 30. |
| `src/visibility-display.ts` | Shared AI Visibility evidence labels and the left-out-answer lines beside a denominator, used by browser and CLI: `unattributedAnswersLabel` (mention), `uncheckedSourcesLabel` and `citationNotMeasuredLabel` (citation), and `CITATION_NOT_MEASURED_REASON`, the sentence every surface gives for an answer whose engine returns no sources. |
| `src/coverage-rate.ts` | `rateOverChecked(numerator, answers, excluded, field)`: a coverage rate over the answers that could be checked. Left-out answers leave both sides and are counted under `unattributed` (mention), or `unchecked` or `citationNotMeasured` (citation), absent when zero; `null` when none are left. `rateOverCheckedAnswers(numerator, answers, excluded)` is the same for a rate that leaves answers out for more than one reason, such as a citation rate with both `unchecked` and `citationNotMeasured`. A missing answer is the caller's to withhold before it gets here. |
| `src/retry.ts` | Generic retry helpers: `backoffDelayMs`, `withRetry`, `isRetryableHttpError`, `isRateLimitError`, `retryAfterDelayMs`. Used by every API provider, GA4, GBP, and Bing — domain-specific code only supplies the `isRetryable` predicate; the math (jittered exponential backoff per Google's documented formula) lives here. **Rate limiting is detected semantically, not by status code**: a service may report a throttle on a 4xx (Bing answers `400` with `ErrorCode 5 ThrottleHost`), so `isRateLimitError` checks `Retry-After`, then 429, then documented throttle markers in the message. A new integration whose throttle signal is a private numeric code must surface that code's meaning in the error message or set `retryAfter`, or the shared predicate cannot see it. |
| `src/concurrency.ts` | `mapWithConcurrency` — generic order-preserving bounded worker pool (fail-fast on the first rejection, in-flight tasks settle cleanly). Used by the discovery probe phase. |
| `src/http-status.ts` | `LOCATION_REDIRECT_STATUSES` / `isLocationRedirectStatus` — the five statuses that mean "fetch a different URL" (301/302/303/307/308). Deliberately NOT all of 3xx: a 304 is a served page view from cache, so classing it as a redirect drops real visits. Shared by the AI-referral landed/hop split and the sitemap fetcher. |
| `src/rounding.ts` | `roundPreservingTotal`: rounds a set of values (shares of one total, a column with a total row) by largest remainder so the rounded values still add up to the rounded total. Rounding each share on its own does not: sixteen shares of 100 over weights summing to 111 come to 99.9. Ties go to the earlier value, and float noise from the scaling is cut before any remainder is compared. |
| `src/ratio-unit.ts` | `fraction()` / `percent()` declare a ratio field's wire unit (0..1 or 0..100) as `x-unit` schema metadata, which reaches OpenAPI and MCP output schemas; `ratioUnitOf` reads it back. `undeclaredRatioFields` walks a JSON Schema for ratio-named numbers (`RATIO_FIELD_NAME_PATTERN`) that declare no unit. `RATIO_WIRE_DECIMALS` / `roundRatio(value, unit)` / `percentOf(part, whole)` are the wire precision a producer rounds to (8 decimals for a fraction, 6 for a percent: the precision `formatPercent` reads at, so a shown wire value never reads a tenth off). See "Ratio units" below. |
| `src/sentiment.ts` | Default-off stance-only sentiment DTOs, immutable evaluator content, classifier port, and canonical answer-subject aggregation. Coverage counts answer-subject assessments, except the optional answer-level Rated fields (`eligibleAnswers`, `ratedAnswers`, `ratedAnswerRate`): `aggregateSentiment` counts each source answer once and takes the eligible answers, admitted or not, from its `eligibleAnswers` option. Branded and non-brand analysis denominators stay separate. The overview-only `overall` headline explicitly uses `queryClass: all` and deduplicates saved answer-subject assessments across both classes; it never averages their rates, and stays for compatibility (the dashboard and human CLI overview show `branded`). `rankCriticizedProperties(rows)` ranks a branded summary's property breakdowns for `criticizedProperties` by counts, never shares: rows with a mixed or unfavorable rating, ordered by mixed plus unfavorable, then unfavorable, then fewest favorable, then label and key; `keys` are the first `SENTIMENT_CRITICIZED_PROPERTY_LIMIT` (5), `total` counts all, and fewer than two property rows return none. Absent subjects and mixed judgments receive no favorable credit; disabled and zero-judgment scores are null. Query/location rows join frozen query IDs and exact source snapshot membership. Compact per-engine assessments preserve subject identity and distinguish unadmitted null outcomes from durable pending/failed/canceled and nonjudged results; evidence-only assessmentId cannot widen source scope, and evidence-only `outcome` (an array, or comma-separated on the wire) narrows the page without changing scoring and is echoed in the page selection. runId and bounded runIds are mutually exclusive; archived schema-1 JSON projects retired fields only on reads and cannot dispatch. `hasCurrentSentimentTemplate` gates dispatch to definitions frozen under the request template this build implements. Summary `include`/`queryLimit`/`queryCursor` and job `attemptLimit`/`attemptCursor` are tuning; `executionNodeKey` is selection identity. |
| `src/tolerant-read.ts` | `tolerantReadSchema(schema, { openKeys })`: the client-side reader for a strict response DTO. Drops keys it does not declare at every level (strip mode, so what it returns matches its own output JSON Schema), reads enums and literals as their primitive, keeps the bounds of known fields and every unchanged leaf by identity (declared ratio units survive), and keeps unknown keys on `openKeys` objects such as outcome counts. `TolerantRead<T>` is its output type. |
| `src/sentiment-read.ts` | Tolerant readers for every sentiment response (settings, summary, evidence, comparison, preview, job, jobs), used by the CLI `ApiClient` and as the MCP output schemas; counts keep outcomes a newer server adds. The DTOs in `sentiment.ts` stay strict on the server. |
| `src/index.ts` | Barrel re-export of all modules |

`src/csv.ts` parses strict CSV records for metadata and measurement imports.
Callers supply their own error factory and validate their own headers and fields.

## Patterns

`ui-telemetry.ts` includes `ui.page_time`: a random visit UUID, cumulative integer
foreground/active milliseconds (0 < foreground <= 24 hours, active <= foreground),
and a completed flag. The collector in canonry.ai mirrors the strict schema;
canonry-telemetry takes per-visit maxima, never sums checkpoints. Older page views
contain no duration and must never be converted to zero-time visits.

`src/agent-journeys.ts` defines stored user-triggered request timelines, bounded
capture/read limits, and independent operator-verification and request-correlation
fields. IP+UA correlation is inferred; missing-IP requests stay unlinked. Advanced
Property attribution uses the current plan and retained URL, with unavailable
market, query, class, model and task dimensions explicit. HTTP status never proves
a business outcome. Query bounds/selectors are identity; pagination is tuning.

### Adding a new error code

1. Add the code to the `ErrorCode` union in `src/errors.ts`.
2. Create a factory function that returns a new `AppError` with the correct status code:
   ```typescript
   export function myNewError(message: string) {
     return new AppError('MY_NEW_ERROR', message, 422)
   }
   ```
3. The global error handler in `packages/api-routes` will serialize it automatically.

### Adding a new DTO

1. Define the TypeScript interface and optional Zod schema in the appropriate domain file.
2. Re-export from `src/index.ts` (barrel export).
3. Use the DTO in both API routes (request/response validation) and the ApiClient (typed returns).

### Adding a generic utility

1. Pick the right home: `formatting.ts` for formatters, `url-normalize.ts` for URL helpers. Create a new topic file (e.g. `parsing.ts`, `time.ts`) when no existing file fits.
2. Keep it pure — no side effects, no I/O, no logging, no DB. Take values, return values.
3. Re-export from `src/index.ts`.
4. Extend `test/<topic>.test.ts` with one table or property for normal, empty, invalid and boundary inputs. Create a file only if no existing topic fits.
5. Migrate any inline duplicates you discover in the same change — don't leave duplication for "later."

#### Where utilities live

| Concern | File |
|---------|------|
| Date / number / ratio formatting | `packages/contracts/src/formatting.ts` (`formatPercent`, `formatSignedPercent`, `deltaPercent`) |
| Ratio wire precision (what a producer sends) | `packages/contracts/src/ratio-unit.ts` (`roundRatio`, `percentOf`) |
| URL / domain identity | `packages/contracts/src/url-normalize.ts` (`hostOf`, PSL-aware `registrableDomain` / `brandLabelFromDomain`, `normalizeProjectDomain`, `normalizeCompetitorDomain` (the stored registrable form of a competitor), `competitorLabelFromDomain` (the label a stored competitor domain contributes to matching, never a name to show), `repeatsAddress` (whether a saved name only restates the address), exact-or-subdomain matching, prose domain extraction, `normalizeOwnedUrlPrefix` and `findOwnedUrlPrefix` for exact-host citation paths) |
| One answer engine across sweeps and traffic | `packages/contracts/src/answer-engine-identity.ts` (`ANSWER_ENGINE_IDENTITIES`: each referral engine id with the `operator` its traffic rows store and the sweep providers that answer as it; `copilot`, `grok`, `deepseek`, `phind` and `you-com` have none). A read narrowed to one engine maps through it; `operatorTrafficKinds` (integration-traffic) says which traffic figures an operator's rules can fill |
| AI engine of a referral source | `packages/contracts/src/ai-referral-engine.ts` (`aiEngineForReferralSource`: a GA4 `sessionSource`, referrer host, app id or `utm_source` to one engine id, or null for every other source; `AI_REFERRAL_ENGINE_DEFINITIONS`, `aiReferralEngineLabel`, `isGa4AiAssistantChannel`). Hostnames come from `AI_ENGINE_DOMAINS` in `ai-engines.ts`. A per-engine breakdown uses this mapping. `AI_REFERRAL_SOURCE_FILTERS` (integration-google-analytics, the GA4 filters that select AI referral rows) is built from `AI_REFERRAL_ENGINE_DEFINITIONS` with bounded matches, never a bare engine name as a substring. `DEFAULT_AI_REFERRER_RULES` (integration-traffic, server-side referrer rules) is an older list with different coverage, not an engine mapping |
| Social platform of a referral source | `packages/contracts/src/social-platform.ts` (`socialPlatformForReferralSource`: a GA4 social source, referrer host, app id or campaign tag such as `ig`, `l.instagram.com` or `FB_Ads` to one platform id, or null; `socialPlatformLabel`). Hostnames match on a domain boundary only; a source no platform matches stays its own group. Includes the creator storefronts ShopMy and LTK. `{ minLabelLength: 2 }` drops one-letter words (`x` in `promo-x`) for a reader that scans every GA4 channel, not only Social |
| Stacked daily chart series | `packages/contracts/src/stacked-series.ts` (`buildStackedDailySeries`: top N groups plus `other`, every series valued on every day so a day's values add up to its total; `stackedDailySeriesSchema`) |
| Stored citation state of an answer | `packages/contracts/src/citation-measurement.ts` (`readCitationState`: every Local row, and a stored `not-cited` from an engine with no retrieval step, reads `not-measured`; `isCitationStateMeasured` for cited denominators; `combineCitationStates` for one query across engines). Never read `citation_state` for a figure without it |
| External JSON object narrowing | `packages/contracts/src/record.ts` (`asRecord`, rejects null, arrays, and primitive values) |
| Brand identity matching | `packages/contracts/src/brand-matching.ts` (exact approved aliases across case/spacing/punctuation variants; a key under 4 characters joins words only across punctuation, never across whitespace or inside one number, so "is a" never names ISA, and at the end of a hyphenated word (one `-` or `‐` with nothing beside it but markdown, an escape, quotes, a full stop or an invisible character joins it to the word before, and none to the word after) counts only in capitals, so "follow-ups" never names UPS ("follow-UPS" does) while "Hyundai-Kia-Genesis" and "pick--Kia" name Kia in any case; alias learning's checks of names against names (`textContainsAnyBrandAliasInAnyCase`) ignore that rule while every other check of a name through the matcher (recommended competitors, competitor suggestions, Property names) reads it as prose (the alias write rules compare names by key and written words, case-free), and a query (`prepareQueryMatchText`: the query classifier, search-query intent and discovery seed hygiene) is read case-free, so a short key at the end of a hyphenated word never counts in one; a reader that needs match positions takes `aliasMatchSpans`, never its own walk over `brandWords`; never fuzzy/edit-distance matching for metrics). Alias floors and `usableBrandAliases` live in `answer-visibility.ts` (`MIN_BRAND_ALIAS_KEY_LENGTH` 3 for approved aliases and a tracked competitor's domain label, `MIN_DOMAIN_BRAND_KEY_LENGTH` 4 for the domain label of a domain nobody added) |
| Per-snapshot competitor matching | `packages/contracts/src/competitor-matching.ts` (`computeCompetitorOverlap`: tracked competitors that are cited, appear in grounding sources, have their domain written anywhere in the answer (links included), or are named in its prose (`answerProseForMentions`, as every reader matches) by registrable brand label or one of their names (curated, auto-detected, a plan's label and aliases, at the alias floor); `extractRecommendedCompetitors`: names the answer lays out (`extractLaidOutBusinessNames`: lists, bold names, headings, named links in prose) that match a cited or tracked competitor or one of its names, never the project's own brand (its names at the alias floor too), a cited listing marketplace or a citation chip). Every sweep, rescore and backfill computes the stored `competitorOverlap` / `recommendedCompetitors` columns with these two; never write a second matcher. |
| Competitor aliases | `packages/contracts/src/competitor-aliases.ts` (`normalizeCompetitorAliases`, the write rules `planCompetitorAliases` / `requireCompetitorAliasPlan`, which reject any alias whose brand key contains or sits inside a project or other-competitor name's key, because the readers match a key under any word split of the answer (a tracked domain label under 4 characters, and any key under 3, only where the other name's whole written words, split at spaces and punctuation, spell it however an answer joins them, so "COS Partners" names `cos` and "Costa Coffee" does not; `domainIdentityNames`, `foundIn`); the Advanced market pins those rules also take (`CompetitorAliasMarketPin`, `supersededRevision` for a pin only an older revision's runs still score: a stated alias overlapping a pin is `market-competitor` with the pinning `markets`, a carried-over one is dropped, and a new domain a pin's label or curated alias claims is `claimed-by-alias` with `markets`), and the pin side `marketPinAliasClaims` / `describeMarketPinAliasClaim` (a pin answering to a tracked competitor's alias is `claimed-by-alias`, one whose label or alias overlaps a tracked competitor's own domain name is `other-competitor`; a `renamed` pin is checked by its new names alone); `competitorDomainProjectClaim` (a competitor domain that is the project's own site); and the one matcher identity builder `competitorBrandAliases` / `competitorNameAliases` over `competitorIdentityAliases`, which merges curated + auto-detected names minus blocked ones; `planCompetitorAutoAliases` applies the same identity rules to auto names with curated-wins precedence, against the same market pins (a pin of another domain claims its names; the names of a competitor's own active or draft pin count as already matching a NEW name, `already-matched`, but never drop a tracked competitor's stored one (a market-only competitor's active pin names are its curated names and do drop its stored names), and a superseded revision's pin does not count), lets an accepted shorter name subsume the longer ones built on it (`subsumed`), fills the 10-name cap in the order given (callers pass the strongest evidence first), checks `review` names at the curated floor by the rules that need no other auto name (project, other competitors' domain label, host and curated aliases, market pins of another domain, blocks, the competitor's own names and planned auto names) but never against another competitor's auto names, and never fails a write); `normalizeCompetitorDomain` (stored registrable form) is in `url-normalize.ts` |
| Answer-derived competitor aliases | `packages/contracts/src/competitor-auto-aliases.ts` (evidence from stored answers only: `extractAnswerTextAnchors` for pairings the text writes, `createAutoAliasAccumulator` for direct pairs per sweep, co-occurrences, precision, smoothed lift over the competitor's base citation rate and name casing, each counting an answer as naming a candidate only outside the competitor's longer names (its domain label, the names callers pass as `AutoAliasCompetitorInput.aliases`: a tracked competitor's curated aliases, a market-only competitor's plan label and aliases; a longer stored name), so a truncation never borrows the brand's evidence (a `scoped` competitor, one only an Advanced market pins, counts only the answers that list it in `scopedCompetitors`, and another competitor's pairings count against it only in those answers), the `AUTO_ALIAS_*` thresholds with the evidence behind them, `isAutoAliasNameShaped` (which also rejects place shapes: "Larkfield, CO", "Larkfield, Colorado", "Oakvale County", "Metro Larkfield", "West LA"), `hasDomainLabelAffinity` (consecutive whole words of the name spell the label; or a name of two or more words opens the label whole, at its start or after a lead word such as "my" or "get", and covers at least half of it; or two or more of its words sit back to back in the label from that opening and cover at least half of it, one of them 4+ letters and inside fewer than two tracked identity labels, so a shared industry word proves nothing; or a name of two or more words is an in-order abbreviation of the label that opens like it, the same first 4 letters or a 3+ letter first word the label starts with; one shared word is never affinity unless it is the whole label, so a city or a neighbour sharing the label's first word goes to review), `resolveCompetitorAutoAliases` for sticky stored names: removed only when blocked, claimed by the identity rules (the competitor's own curated identity, the project's names or hosts, another competitor's domain label, host or curated alias, a market pin of another domain, or another competitor's earlier stored auto name), subsumed by an accepted shorter name, or contradicted (with 3+ naming answers, precision under 5%, lift under 1.5 or name casing under half; another tracked competitor pairing it in at least 2 answers and at least twice as often, `other-competitor-dominates`; no label affinity on the stored spelling, `no-label-affinity`); new names strongest evidence first into the cap, and review names through the plan's review checks, which skip other competitors' auto names (it takes the market pins `planCompetitorAutoAliases` checks), and the detection DTOs). Provider citation spans are read by each provider package's `extractAnchoredSpans`; `aliasOccurrencesAsWritten` (`brand-matching.ts`) gives a match's words as written for the casing check, a possessive or contraction clitic kept on its word (`Joe's`, `Joe’s`, `Don't`) |
| Business-name candidates in answer text | `packages/contracts/src/business-name-candidates.ts`: `extractLaidOutBusinessNames` (list leads, bold names, headings, named links, chips removed, names kept whole) feeds the recommended-competitor extractor, so stored `recommended_competitors` values keep their form; `extractBusinessNameCandidates` adds names opening with dotted initials or a number and cleans each (`cleanBusinessNameCandidate`: trailing parenthetical and list marker dropped, possessive kept) for auto-alias detection. Both read Unicode letters (`\p{L}` with combining marks, including a decomposed accent on the first letter; a caseless script's letter may open a name), so an accented name is read exactly like its unaccented spelling. Detection reads every apostrophe (`'`, `’`, `‘`; a name may open with a capital, an apostrophe and a capital, `O'Quillan`); `extractLaidOutBusinessNames` reads the straight apostrophe only, because answers write contractions and possessives with the curly one ("Don’t block", "Spokebot’s crawler") and such a phrase holding a known identity would become a stored recommended name |
| Whether a site blocks a page from search | `packages/contracts/src/discoverability.ts` (`parseRobotsTxt` / `isDisallowedByRobots`: a group naming the crawler replaces the `*` groups; `hasMetaNoindex`; `hasXRobotsNoindex`: a crawler name scopes the directives after it; `localBlockState`: null unless a block is proven or all three signals were read). The fetching is `checkSiteBlocks` in `packages/canonry/src/discoverability.ts` |
| Rich result problems in a URL inspection | `packages/contracts/src/gsc-rich-results.ts` (`parseRichResultIssues`: null when Google's answer does not say, never an empty list; `worseRichResultSeverity`) |
| Sentiment's identity verdict on a mention | `packages/contracts/src/mention-identity.ts` (`countsAsMention`: a name match counts unless the stored verdict is `wrong-subject`; `mentionIdentityFromSentiment`: the latest completed result that judged identity decides; `mentionIdentitySchema`). Every project or Property mention reader goes through `countsAsMention` |
| Answer prose for mention matching | `packages/contracts/src/answer-prose.ts` (`answerProseForMentions`: strip citation chips, links and markers before any mention match; `stripCitationChips` for link-aware readers) |
| Locale-independent string order | `packages/contracts/src/text-order.ts` (`compareText`, a UTF-16 code-unit comparator; `sortedUnique`, the distinct values in that order) |
| Tracked-query text normalization | `packages/contracts/src/query-normalize.ts` (`normalizeQueryText` — trim + lowercase for dedup / FK-null text matching; `normalizeIdentityText`, NFKC with collapsed whitespace, for the measurement readers' and query tracking's selection identity) |
| Error factories, and rendering a caught `unknown` | `packages/contracts/src/errors.ts` (`describeError`: the one way to turn a `catch` binding into text; never hand-write `err instanceof Error ? err.message : String(err)`, whose `String()` branch prints `[object Object]` for a thrown object. `describeFetchError(err, requestUrl)` for a rejected `fetch`: appends the code undici hides on `error.cause` (`ENOTFOUND`, `ECONNREFUSED`, `UND_ERR_CONNECT_TIMEOUT`, `ERR_SSL_…`), the request hostname and the dialed address, never a path, query, header, or cause message. `isFetchTransportError(err)`: whether a request got no answer at all (undici's `TypeError: fetch failed`, a `TimeoutError` or `AbortError`), as opposed to an error built from a response) |
| Google refusals a person can repair | `packages/contracts/src/google-refusals.ts` (`readGoogleApiDisabled`: the one reader of Google's "this API is off" answer, from `SERVICE_DISABLED`, the older `accessNotConfigured`, or Google's sentence in a cut answer; it returns the API's name and service, the project number and a link it builds itself, and null for a missing permission. `googleApiDisabledRepair`, `googleSignInEndedRepair` and `googleAppRefusedRepair` hold the wording, and `googleRepairText` joins it. `googleReconnectSteps` takes the name of the project to connect again from, or null when that is another project, which it never names. The step is the first sentence, because an alert shows no other) |
| SEO refusals | `packages/contracts/src/seo-errors.ts` (one factory per cause: `seoBudgetExhausted` with `seoBudgetResetsAt`, `seoNothingToFetch`, `seoPlanRevisionStale`; each names the limit and the next step in the message and in `details.reason` / `details.remediation`, never an amount or a host config key) |
| Bing sign-in refusals | `packages/contracts/src/bing-errors.ts` (`bingOAuthNotConfigured`, `bingOAuthAddressUnknown`, `bingSignInEnded`, `bingOAuthClientRefused`, `bingConnectionChanged`, `bingSignInNotSaved`, `bingConnectionMadeElsewhere`; `bingSignInFailure(error)` reads the cause and the repair back from an error, and `bingSignInOutcome(error)` its outcome reason) |
| RegExp metacharacter escaping | `packages/contracts/src/regexp.ts` (`escapeRegExp`, for building a literal-match `RegExp` from a value such as a secret) |
| SQL `LIKE` wildcard escaping | `packages/contracts/src/sql-like.ts` (`escapeLikePattern` — caller adds `ESCAPE '\\'`) |
| Field selection over a JSON value (the CLI's `--fields`) | `packages/contracts/src/field-selection.ts` (`parseFieldSelection` for `a,b.c`; `assertFieldPaths` refuses a path no object at its level has and lists the keys that exist, and a key whose value is `undefined` is no field, since JSON never prints it; `pickFields` keeps the paths, opens lists, and when asked keeps `LIST_COMPLETENESS_KEYS` at the top and beside every selected list, with any page record there; `test/field-selection.test.ts` reads every key in this package and fails on one that reads like page context (a total, a cursor, a cut flag) until it is listed or named as something else; a `__proto__` key stays data) |
| Retry / exponential backoff | `packages/contracts/src/retry.ts` (`withRetry`, `backoffDelayMs`, `isRetryableHttpError`) |
| The code a failed batch item carries | `packages/contracts/src/batch-item-errors.ts` (`batchItemErrorCode`: `PROVIDER_ERROR` for a rate limit in any form, a 5xx or no answer, `FORBIDDEN` for 401/403, `NOT_FOUND` for 404, `VALIDATION_ERROR` for any other 4xx; built on `isRateLimitError`, `isRetryableHttpError` and `httpStatusOf` (`outcome-telemetry.ts`, which reads `status`, `statusCode`, `response.status` or `details.httpStatus`), never its own status checks. `batchItemRefusal` is the `AppError` a code stands for, so the CLI turns an item's code into an exit code exactly as it does a refused request's) |
| Whether a failed URL-submission item was sent | `packages/contracts/src/batch-item-errors.ts` (`batchItemSent`: `false` only when the provider answered below 500 with a rate limit in any form `isRateLimitError` knows, or a 429 wherever `httpStatusOf` finds it, since a provider enforces rate limits before acting; `true` for every other failure, a 5xx or no answer included. `BATCH_ITEM_SENT_DESCRIPTION` is the one field description both indexing-request DTOs publish) |
| Answer usage and cost estimates | `packages/contracts/src/sweep-pricing.ts` (`estimateAnswerCostMicros`, `buildSnapshotUsage`, `usageCount`) |
| Rounding a set of shares so it still adds up | `packages/contracts/src/rounding.ts` (`roundPreservingTotal`) |
| Coverage rate that leaves unreadable answers out of both sides | `packages/contracts/src/coverage-rate.ts` (`rateOverChecked`, `rateOverCheckedAnswers` for more than one reason; counts `unattributed`, `unchecked`, `citationNotMeasured`); the matching display lines are `unattributedAnswersLabel` / `uncheckedSourcesLabel` / `citationNotMeasuredLabel` in `visibility-display.ts` |
| A stored level over a window (dashboard trend cards) | `packages/contracts/src/trends.ts` (`buildLevelTrendFigure`: the latest reading in the window and its change since the window's first one, in the unit and as a ratio, coloured by `better`; `trendWindowSpan`: the window ending on the latest reading, or a caller's own date range; `trendsResponseSchema`). A reading taken at a moment keeps it as `observedAt`; one its date does not describe (a release window) carries a `label`. Levels are never summed |
| A movement shown in tenths (points, rank places) | `packages/contracts/src/formatting.ts` (`formatTenthsMagnitude`: unsigned, `<0.1` for a real movement too small to show, never `0.0`; `formatPointDelta` uses it) |
| Statistics over a series | `packages/contracts/src/statistics.ts` (`wilsonInterval` for a proportion; `linearTrend` for the least-squares fit of any evenly-spaced series, returning slope-per-step plus the two endpoints a chart draws between). Fit trends server-side and put them in the DTO — a regression computed in a chart component is invisible to the CLI and breaks UI/CLI parity. |
| Shares of a total or a breakdown | `packages/contracts/src/statistics.ts` (`shareOf`: a part of an independent total, null when there is a part but no total; `breakdownShares`: rows whose shares add up to 1). Compute shares in the API and publish them; a component formats them and never divides counts. |
| Bounded async concurrency | `packages/contracts/src/concurrency.ts` (`mapWithConcurrency` — order-preserving worker pool, fail-fast with clean settle) |
| Overview's "What changed" rows | `packages/contracts/src/what-changed.ts` (`whatChangedProjectItems`: one project's rows from its lost and gained counts, which the server puts in `whatChanged.items`; a loss-only row keeps its id, tone and wording; `isWhatChangedActiveRun`: queued or running AI Visibility sweeps, never probes; `portfolioWhatChangedItems`: the dashboard's and `canonry overview --all`'s roll-up, which names the projects compared and unchanged, and a project whose overview could not be read instead of calling the portfolio clear) |
| Overview's Activity | `packages/contracts/src/overview-activity.ts` (`overviewActivityRuns`: each job's latest run when it failed, finished partly, was cancelled, or is still queued or running; a job is one project, kind, location and source, spot checks apart from full sweeps; probes never count. `GET /runs/attention` applies it to every run of its window (`OVERVIEW_ACTIVITY_DEFAULT_DAYS`, without `OVERVIEW_ACTIVITY_EXCLUDED_KINDS`) and returns `runsAttentionDtoSchema`) |
| Telemetry funnel classification | `packages/contracts/src/telemetry.ts` (`isGhostTelemetryEvent` — shared by the CLI client drop + the cloud collector backstop) |
| JSON column parsing (DB-only) | `packages/db` (`parseJsonColumn`) |

Add new utility files to `packages/contracts/src/` and re-export them from `index.ts`. Keep modules small and focused — a `formatting.ts` for formatters, a separate file for the next category. One file per concern.

#### Anti-patterns

```typescript
// ❌ Wrong — defining a generic helper inline in a domain file
// packages/canonry/src/commands/traffic.ts
function formatNumber(value: number): string {
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return value.toLocaleString('en-US')
}

// ✅ Correct — single source of truth, imported everywhere
// packages/contracts/src/formatting.ts
export function formatNumber(value: number): string { /* ... */ }

// packages/canonry/src/commands/traffic.ts
import { formatNumber } from '@canonry/canonry-contracts'
```

```typescript
// ❌ Wrong — three packages each define their own formatDate
// packages/canonry/src/gsc-sync.ts: function formatDate(d: Date) { ... }
// packages/integration-google-analytics/src/ga4-client.ts: function formatDate(d: Date) { ... }
// packages/canonry/src/commands/traffic.ts: function formatDate(iso: string) { ... }

// ✅ Correct — one shared helper, imported by all three
// packages/contracts/src/formatting.ts: export function formatIsoDate(iso: string) { ... }
```

### Enum constants

| Constant | Type | Values |
|----------|------|--------|
| `RunKinds` | `RunKind` | `RunKinds['answer-visibility']`, `RunKinds['gsc-sync']`, etc. |
| `RunStatuses` | `RunStatus` | `RunStatuses.completed`, `RunStatuses.failed`, etc. |
| `RunTriggers` | `RunTrigger` | `RunTriggers.manual`, `RunTriggers.scheduled`, `RunTriggers.probe`, etc. |
| `CitationStates` | `CitationState` | `CitationStates.cited`, `CitationStates['not-cited']`, `CitationStates['not-measured']` (read stored rows through `readCitationState`) |
| `VisibilityStates` | `VisibilityState` | `VisibilityStates.visible`, `VisibilityStates['not-visible']` |
| `ComputedTransitions` | `ComputedTransition` | `ComputedTransitions.lost`, `ComputedTransitions.emerging`, etc. |

```typescript
import type { RunKind } from '@canonry/canonry-contracts'
import { RunKinds, RunStatuses } from '@canonry/canonry-contracts'

// ✅ Correct — enum constant + typed parameter + exhaustive switch
function kindLabel(kind: RunKind): string {
  switch (kind) {
    case RunKinds['answer-visibility']: return 'Answer visibility sweep'
    case RunKinds['gsc-sync']: return 'GSC sync'
    case RunKinds['inspect-sitemap']: return 'Sitemap inspection'
    case RunKinds['site-audit']: return 'Site audit'
  }
}

// ❌ Wrong — raw string literals, untyped parameter
function kindLabel(kind: string): string {
  switch (kind) {
    case 'answer-visibility': return 'Answer visibility sweep'
    default: return kind
  }
}
```

### Third-party HTTP calls

**Every integration that talks to a third party over HTTP must back off when that service pushes back.** Wrap the package's HTTP layer in `withRetry` from `@canonry/canonry-contracts` — one private `fetchOnce`, one exported wrapper — so retry is the default rather than something each call site remembers. `packages/integration-bing/src/bing-client.ts` is the reference shape.

#### Rules

1. **Retry is a property of the client, not the caller.** If a call site can forget it, it will.
2. **Do not write a status-code check by hand.** Use `isRetryableHttpError`, which retries rate limiting, 5xx, and network errors, and refuses auth/validation/not-found.
3. **Rate limiting is not always HTTP 429.** A service may report a throttle on a 4xx, or a 200, with the condition in the body — Bing answers `400` with `{"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}`. `isRateLimitError` therefore tests semantically: `Retry-After`, then 429, then documented throttle markers in the message. If a service signals throttling through a private numeric code, surface that code's meaning in the error message or set `retryAfter` on the error, or the shared predicate cannot see it (see `BingApiError`).
4. **Honour `Retry-After`.** Pass `computeDelayMs: (_a, err, defaultMs) => retryAfterDelayMs(err) ?? defaultMs`. Backing off 1s against a limiter asking for 60 just burns the remaining attempts.
5. **Tune the base delay to the service.** The 1s default is for one-off blips. A service that throttles a burst needs a base above the window it throttles over — Bing uses 2s doubling to a 30s ceiling.
6. **Test both directions in one retry table.** Verify that a transient failure retries and succeeds. Check that auth and validation failures each stop after a single attempt.

`packages/contracts/test/integration-retry-coverage.test.ts` enforces this: a new HTTP-calling integration without `withRetry` fails CI. A call through an injected fetch (`fetchImpl(`, `(options.fetchImpl ?? fetch)(`) counts as an HTTP call. Packages that predate the rule are listed there explicitly, and the list may only shrink. The one exception is a detector change that finds packages which already predated the rule (as matching `fetchImpl(` did): list them in the same commit and say so there.

### Ratio units

A field name never tells a reader the unit: `citationRate` is 0..1 in analytics, while `percentage` is 0..1 in the source reads and 0..100 in the index-coverage reads. So every ratio number declares the unit its producer actually emits:

1. Read the code that produces the value, not the name or the doc comment, then wrap the number: `citationRate: fraction()`, `sharePct: percent()`, `share: fraction(z.number().min(0).max(1))`. Put bounds inside the call and `.nullable()` / `.optional()` after it. A signed change takes the unit of its scale: `deltaPct` (whole-percent change) is `percent`, a relative change ratio (0.5 = +50%) is `fraction`.
2. Declare ratios the name pattern cannot see too (`point`, `score`, `progress`, a metric `value`).
3. Never change a wire value to make units agree; that is a breaking change. If producers of one field disagree, declare the unit most of them use and fix the producers separately.
4. `packages/api-routes/test/ratio-units.test.ts` (every registered OpenAPI schema) and `packages/canonry/test/mcp-ratio-units.test.ts` (every MCP tool schema) fail on an undeclared ratio-named number. A name that reads as a ratio but is not one (a day count, a multiplier) goes in that test's `NOT_A_RATIO` with the reason.
5. A shared shape whose value is a ratio in one place and a count in another gets a count variant with no unit, never a unit on the shared one: `measurementCountMetricValueSchema` / `measurementCountMetricDeltaSchema` carry `propertiesMentioned`, whose `value` is a number of Properties. Aero and every display show a declared ratio as a percent, so a count declared `fraction` would read `1200.0%`.
6. A producer sends a ratio at the wire precision and no coarser: `percentOf(part, whole)` for a 0..100 share, `roundRatio(value, unit)` otherwise, and `deltaPercent` for a relative change. Never `Math.round(x * 100)`, a tenth, or a hand-picked number of decimals: `formatPercent` shows one decimal, so a coarser wire value is rounded twice (two decimals show 6 of 11 as `54.6%`; it is 54.5%), and it prints `0%` / `100%` only for an exact value, so a whole percent shows 2 of 3 as `67.0%`, 0.4% as `0%` and 99.6% as `100%`. The one exception is a set of shares shown as a column that must add up to 100 (site audit factor `sharePct`): `roundPreservingTotal` rounds them to tenths by largest remainder, which `formatPercent` then shows exactly. A ratio schema never carries `.int()`. A presentational string built on the server (a gauge `value`) formats the unrounded share with `formatPercent`.

### Market selection

`visibility-report` accepts `marketKey` as an exact refinement of project, group, or property scope. Market scope already selects a market and rejects an additional `marketKey`. Optional scope/query `marketKeys` and `selection.market` carry frozen memberships to consumers. A reporting market may declare `groupKey` only when that group contains every target in its usage edges.

### Competitor model comparisons

`competitorLandscapeQuerySchema` accepts optional `groupBy: model` and an exact
requested `model` filter. A model filter requires `provider`. The optional
`modelComparison` response groups stored evidence by provider and requested
model, with independent counts and denominators. Null model identity remains
unknown. `servedModels` carries separate upstream evidence. Never substitute
requested identity for missing served identity. Existing aggregate responses
remain valid without these optional fields. Pins remain project/market identities,
not model-specific records. The same contract covers Simple and Advanced scopes.

`latestCheck` carries the newest check counted, as every run it is made of. Read
a check by those ids; `runId=latest` names the sweep measurement reads display,
which can be an older one. `namedInstead` echoes the competitor asked about with
the queries whose answers named it and not the project.

### Error factory functions

Always use factory functions — never hand-construct error JSON:

```typescript
// ✅ Correct
throw validationError('"queries" must be non-empty')
throw notFound(`Project "${name}" not found`)

// ❌ Wrong
return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', message: '...' } })
```

Available factories: `validationError()`, `notFound()`, `alreadyExists()`, `authRequired()`, `forbidden()`, `providerError()`, `quotaExceeded()`, `configError()`, `internalError()`.

## Common Mistakes

- **Testing an error writer through its reader** — durable JSON read and write contracts need independent literal inputs and expected envelopes.
- **Asserting only schema success** — check that location, flags and provenance survive parsing, including nullable and omitted inputs.
- **Keeping unused classifier wrappers for tests** — URI normalization belongs to `categorizeSource`; supplied categories and normalized cited-domain maps belong to their production classifiers. Use contradictory ownership/category fixtures and literal label expectations.

- **Hand-constructing error JSON** — always use factory functions from `errors.ts`.
- **Defining shared types in consuming packages** — types used across packages belong here.
- **Defining generic helpers (formatters, parsers, normalizers) inline in consumer files** — they belong in this package. See "Shared Utilities" in the root `AGENTS.md`.
- **Forgetting to re-export from `index.ts`** — consumers import from `@canonry/canonry-contracts`.
- **Creating Zod schema without corresponding TypeScript type** — keep them paired.

## See Also

- `packages/api-routes/` — consumes DTOs for request/response validation
- `packages/canonry/src/client.ts` — uses DTOs for typed API client methods

### Doctor report readiness

`doctor.ts` owns `reportMonthSchema`, `reportMonthsForDoctor`,
`groupIsoDateRanges`, and the optional check `notificationPolicy`. Silent means
exclude from notification grading, not exclude from doctor output. Project
reports expose selected `reportMonths`; the previous month stays selected through
UTC day 3 unless the caller supplies one explicit month.

`cli-catalog.ts` defines the public JSON contract for local CLI discovery: version, global options, root groups and command identity, usage, dry-run support, window choices and option cardinality. It has no API endpoint.

### Stored Agent Readiness issue feed

`technical-aeo.ts` exports `siteCrawlIssueEvidenceSchema` for nullable persisted cross-page evidence and the `siteAuditIssuesResponseSchema` / `siteAuditIssuePagesResponseSchema` bounded read DTOs. Null evidence differs from a measured empty list. The shared strict query schema accepts optional runId/cursor and integer limit 1–100; only HTTP/CLI normalize numeric text. Group disposition is a prioritization hint; severity is retained only for independent critical defects. Recommendation scope distinguishes whole-factor guidance from a defect's own guidance. Responses preserve run/date/attempt, crawl completeness, page/cross-page coverage, omission counts and explicit truncation. The API may return fewer than limit to honor its serialized byte budget; consumers follow nextCursor.

### Webflow structured data

Use `encodeWebflowStructuredData` for the final script-safe JSON-LD value. Validate field limits on the encoded form.

Webflow image contracts and size limits live in `src/webflow-assets.ts`. Reuse the shared signature detector in `src/image-bytes.ts`.
