# MCP adapter (`canonry-mcp`)

The `seo` toolkit mirrors stored SEO reads, profiles and explicit refreshes. Mutations require `seo.write` or `seo.run`; host receipt tools additionally require `requiresOperator` and remain absent from customer catalogs. Never promote local intent preparation into permission to refresh.

`canonry_seo_competitors` and `canonry_seo_keyword_gaps` read saved whole-domain
research, including in Advanced project scope. Discovery never pins competitors.
Gap `kind=shared` includes outranked rows; missing means absent from the source's
comparison database, not absent from a truncated page. Keep locale and run identity.
Both reads accept the shared query schema’s `sort` as read-only tuning. Sorting
happens on the API before paging; preserve filters and sort across pages.

`canonry_seo_trends` reads comparable saved observations for a single profile,
with a window of 30, 90 or 180 days. Ranked-keyword profiles accept `keyword`
to select a search. Preserve the returned scope, missing readings and change
basis. Use each observation's run ID to open its saved refresh. No provider
execution is involved.

For MCP clients such as Claude Desktop, Codex, or custom agent shells that
prefer a typed tool catalog over shell or HTTP, the package ships a separate
`canonry-mcp` bin. It is a thin stdio adapter over `createApiClient()` — not
a parallel surface. v1 exposes a curated API tool catalog (`tool-registry.ts` holds the list and tool metadata) — including
the `canonry_project_overview` and `canonry_search` core composites; the
catalog is split across a small **core tier** (always loaded) and the
**toolkits** listed in `CANONRY_MCP_TIERS` (`toolkits.ts`; `ads` is OpenAI / ChatGPT Ads, `google-ads` is separate) that the client
loads on demand via `canonry_load_toolkit`. The catalog coalesces enable
side effects so a newly loaded toolkit emits exactly one
`notifications/tools/list_changed`. Legacy clients receive it directly; modern
clients must open `subscriptions/listen` (SDK `listChanged` does this automatically). Pass `--read-only` to surface
only the read tools, `--stored-only` or `--scope=stored-only` to expose only
stored evidence reads, or `--eager` (or `CANONRY_MCP_EAGER=1`) to register
every tool at startup like the previous flat catalog. Auth is inherited
from `~/.canonry/config.yaml`.

Stored-only is also selected by `CANONRY_STORED_ONLY=1` or
`CANONRY_MCP_SCOPE=stored-only` and is monotonic if later options request a
wider scope. Provider and write tools are refused before an HTTP request, with
`STORED_ONLY_REFUSED` on CLI surfaces; hosted catalogs remain fixed and server
startup or autonomous jobs are unchanged.

Key files:
- `packages/canonry/src/mcp/server.ts` — `createCanonryMcpServer` (one client per server instance, registers core tier + meta tools)
- `packages/canonry/src/mcp/cli.ts` — stdio entrypoint + scope/eager flag parsing
- `packages/canonry/src/mcp/tool-registry.ts` — single source of truth for every API tool, each tagged with a `tier`
- `packages/canonry/src/mcp/toolkits.ts` — toolkit catalog (`CANONRY_MCP_TIERS`) consumed by `canonry_help`
- `packages/canonry/src/mcp/dynamic-catalog.ts` — `DynamicToolCatalog`: enables tools on `canonry_load_toolkit`, drives `canonry_help`
- `packages/canonry/src/mcp/openapi-classification.ts` — drift table; every published OpenAPI op is `included`, `deferred`, or `excluded-protocol`
- `packages/canonry/src/mcp/results.ts` — `withToolErrors` wrapper, `CliError` → MCP error envelope mapping
- `packages/canonry/bin/canonry-mcp.mjs` — published bin shim
- `docs/mcp.md` — install, auth, client config, safety rules, tier system, and v1 limitations

MCP adapter boundary: `canonry-mcp` may use `createApiClient()` and public
client methods only — no DB, route, job-runner, CLI-dispatch, telemetry, or
logger imports, and nothing on stdout but MCP frames ("Adapter rules" below
has the detail). Every new MCP tool must already exist as a public
API endpoint and CLI command — MCP is not a place to add capabilities.
MCP parity is the default for every new public API/CLI capability: either add
the matching tool, or explicitly classify the OpenAPI operation as `deferred`
or `excluded-protocol` with a short security/protocol/product rationale in
`openapi-classification.ts`. Do not silently skip MCP.

Tool results pass through as the API sent them. `mcpOutputSchema` (`schema.ts`)
advertises each success schema in Zod's input form and checks results against
the same form, so a field a newer engine adds passes on any plain object, and a
defaulted field an older engine omits is optional. `.strict()` objects stay
closed in both places, so a field a newer engine adds to one still fails a
session that started before the upgrade. Every SEO tool returns strict objects
today, as do schedules, settings, provider settings and telemetry. Give a new
response `.strict()` only when it must refuse an extra key, such as the OAuth
hand-offs. A new enum value, or `null` where a field is not
nullable, still fails the server's check; a DTO that must tolerate those uses a
tolerant reader (`contracts/src/sentiment-read.ts`).

## Adapter rules

Use SDK v2 serving entries. Stdio uses `serveStdio` with one server per connection
and preserves modern `2026-07-28` plus legacy initialization and dynamic toolkits.
HTTP routes modern traffic through `createMcpHandler` and legacy traffic through
the SDK classifier and session transport. Malformed modern envelopes must never
fall back to legacy. Modern requests have a fresh server, bind their own verified
principal, and retire internal credentials only after the response body finishes
or cancels. Propagate request cancellation into the internal API fetch.

Legacy HTTP sessions bind the exact bearer and current effective scopes/project
boundary, not a user ID alone. Changed credentials or authority require
re-initialization.
Research history uses the model catalog's cached-only read; live discovery stays
out of stored-evidence workflows, including on cold or expired caches.

`canonry_mcp_profile` mirrors `mcp profile` and `GET /mcp/profile`. Its immutable user ID is local to the discovered instance issuer; never identify a person by display name. The endpoint also accepts MCP-audience OAuth tokens without granting general REST access. Advertise the tool only for a verified named connection with instance-wide read access and configured OAuth identity; stdio probes the public profile only when `/keys/self` leaves it possible (it skips a key with `namedAccount: false` or a project scope, which would answer 403 on every start), and native Aero excludes this connection-only tool.

Reject invalid MCP opening messages before minting internal OAuth keys. A failed initialization must revoke its temporary key and close its transport even if no session ID was registered.

Hosted `/api/v1/mcp` and `/api/v1/mcp/readonly` expose every tier at initialization, filtered by existing access permissions. Every `/readonly` segment limits its catalog and its API client to stored evidence; OAuth callers must already hold read authority, and narrowing must never add it; a tool annotation or handler mistake cannot permit a provider read or mutation. Ordinary `/mcp`, specialist endpoints without `/readonly`, and stdio retain their existing scopes. Specialist `/api/v1/mcp/x/<toolkit>` endpoints retain core plus one toolkit. Keep hosted catalogs fixed and preserve both credential-based and endpoint-based read-only filtering.

MCP is the universal guide; skills are optional upgrades. Initialization must
route agents through `canonry_help(intent)` without requiring resources,
plugins, skills, or a local CLI. Default help stays compact; `includeCatalog`
opts into toolkit details. Return only available stored-evidence next steps and
offer loading only on progressive stdio. Guidance never grants authority.
Analysis routes name `playbooks` from the guide's workflows; `playbook` returns
one in full (`src/mcp/playbooks.ts`). They are the Aero skill and references the
package ships for built-in Aero, so hosted clients need no install. Name only
slugs the install can serve, and serve the public guide for `agent-operations`.
Return a playbook once as plain text with no `structuredContent`: ChatGPT shows
the model both copies, which would double a 20 KB read.
Edit `docs/agent-operations/v1.md`, then run `pnpm guide:sync` to generate runtime
instructions, the optional MCP resource, and the Canonry skills shared by Codex
and Claude. `plugin:check` checks guide drift too. Keep public guidance limited
to vocabulary, workflow, authority, and safety; enforce permissions server-side.

`canonry-mcp` is the only MCP executable. It is allowed only as a stdio adapter over `createApiClient()` and must not import DB modules, API routes, job runners, CLI command dispatch, telemetry, or loggers. It must never write to stdout except MCP protocol frames. Add tools only when the same capability already exists through the public API/CLI, and keep input schemas tied to `packages/contracts` Zod schemas.

MCP parity is the default for every new public API/CLI capability. When adding a command or `ApiClient` method, either add the matching tool in `src/mcp/tool-registry.ts` and update `docs/mcp.md` + MCP tests, or classify the OpenAPI operation as `deferred` / `excluded-protocol` in `src/mcp/openapi-classification.ts` with a short rationale. Security-sensitive credential/token operations may be deferred, but the PR must explain the exception.

Cloudflare connect is intentionally deferred. It is a local deployment workflow that reads Canonry's local credential store. Direct push installs Worker secret bindings; Queue pull keeps its API token server-side. Do not add `canonry_traffic_connect_cloudflare` to MCP or Aero; agents may instruct the operator to run the CLI, inspect the exact zone route, attach it manually with Fail open, and pass both acknowledgement flags. Credentials and deployment material must not enter a transcript.

The IndexNow tools sit in the `bing` toolkit: `canonry_indexnow_status`, `canonry_indexnow_set_key`, `canonry_indexnow_submit` (preview with `dryRun: true`, get approval for every URL and pass `approvalDigest` for sitemap sends) and `canonry_indexnow_submissions`. `DELETE /projects/{name}/indexnow` is `deferred`: removing the key stops every submission, so it stays an operator action (`canonry indexnow remove-key`). Aero cannot save a key (`AERO_EXCLUDED_MCP_TOOLS`): the key must match the file the operator serves on the site. A read-only key cannot dry-run a submission, because the preview shares the submit operation, which is a write.

Webflow page metadata preview is a live read that requires `webflow.write`. The
apply tool uses the same grant and verifies configured metadata independently
from public HTML. Neither tool publishes.

The `webflow` toolkit exposes live reads for connection status, inventory,
pages, page DOM, collections, CMS items and assets, plus the disconnect write.
Live GET tools require `webflow.read-live`, `webflow.write`, or the wildcard grant.
Pass cursor, locale and other filters through unchanged. An inventory URL is a
candidate; preserve its resolution and publication evidence. Use a detail read
for page content or staged and live CMS fields. `canonry_webflow_seo_page`
requires one URL or inventory identity. Public HTML is fetched only when the
caller selects a public section. Keep provenance, unavailable evidence and the
original cursor selectors. `canonry_webflow_sync` collects local snapshots
with the narrow `webflow.sync` grant. The `canonry_webflow_seo_context` and
`canonry_webflow_changes` tools consume saved snapshots, including in
stored-only mode. Webflow connect is deferred from MCP
because tool arguments must never carry site tokens. Use the CLI's
`--token-stdin` or `--token-env` option.

Use `canonry_webflow_onboard` to preview mappings and `canonry_webflow_onboard_apply` to save them. Draft create/update tools write only staged items and need `webflow.write`. Pass the staged preview's exact `lastUpdated` to updates. Preview is a live read, so a stored-only catalog excludes it. Its HTML is for private review.

Webflow item release and withdrawal require `webflow.publish`. Pass the reviewed staged timestamp to publish and preserve the distinct API and public outcomes.

The `connections` help workflow discovers project setup in the `gsc`, `ga`,
`bing` and `traffic` toolkits. Google and `canonry_bing_sign_in` return a
browser consent URL. `canonry_bing_connect` uses the saved Settings key. Cloud
Run reuses a credential bound to the exact target or returns the dashboard form
for private setup. Keep help filtered to the caller's catalog and keep account
credentials out of agent prompts.

Keep `canonry_answer_mentions`, `canonry_run_get`, `canonry_citation_social`
and `canonry_citation_urls` in core. Use `canonry_answer_mentions` for counts
by query and provider. `canonry_search` returns at most 50 ranked hits and
`totalHits` counts only those returned. A snapshot hit's `runId` opens its
stored answers through `canonry_run_get`.

The `citations` help workflow routes a question about what stored answers cite
(pages, videos, threads, posts and whose they are) to the core citation reads.
Source-owner rules and the YouTube lookup stay in the `monitoring` toolkit.
For specific questions, match a subject and dimension from the ordered
`readRoutes` before falling back to broad workflow keywords. Only name
a stored read in the caller's catalog. `preferredTool` can identify an
unloaded tool. `next` lists enabled tools. Only an explicit `load: true`
on progressive stdio enables a matching toolkit. Help never fetches data.
Keep `canonry_projects_overview` in core. Exclude cross-project reads and
install-wide backlink diagnostics from project-bound Aero.

With `wait: false`, `canonry_gsc_sync` returns the run receipt immediately. By default, `canonry_gsc_sync` mirrors `google sync --wait`: `POST /google/gsc/sync` only queues the run, so the tool polls `GET /runs/{id}` for up to 10 minutes and returns the finished run, whose `syncSummary` (type `gsc`, written by `executeGscSync` on completion) says what was stored. A failed or unfinished run is the CLI's `GOOGLE_SYNC_FAILED` / `GOOGLE_SYNC_TIMEOUT`. Like the GA4 and Bing syncs, it is a write that built-in Aero keeps.

`canonry dashboard reset-password` has no MCP tool and no API route to classify. It edits the local `config.yaml` and exists for an operator who cannot sign in; reopening first-run setup is a root action on the host. Do not add a tool or a route for it: agents tell the operator to run the CLI.

`canonry_provider_test` mirrors `settings provider test` and `POST /settings/providers/{name}/test`: explicit operator approval, install administrator authority and `settings.write`. It runs one saved connection's healthcheck against the provider (it spends, usually a few tokens) and returns the result DTO; a failed check is `ok: false`, never a tool error. It accepts no credentials and changes no settings. Read-only and stored-only catalogs and native Aero exclude it.

`canonry_providers_reload` mirrors `settings reload-providers` and `POST /settings/providers/reload`: explicit operator approval, install administrator authority and `settings.write`. It reloads the connected host's own saved providers without accepting credentials or arbitrary file paths. Optional config/database path pins are one install identity pair. Read-only catalogs and native Aero exclude this install-wide mutation.

Reload refuses provider removal or non-quota configuration changes while that provider has submitting, submitted or ended batches, or an executing sweep can still submit or cancel one (`OPERATION_IN_PROGRESS`); quota-only updates stay available. The host preserves the registration that work needs for dispatch, polling, ingestion and cancellation.

## Agent Readiness tools and deprecated names

The canonical Agent Readiness tools are `canonry_agent_readiness_*` (`score`,
`page_scores`, `trend`, `progress`, `overview`, `pages`, `page_audit`, `issues`,
`issue_pages`, `structure`, `links`, `link_neighbors`, `dead_links`,
`subgraph`, `path`, `changes`, `run`), each on its canonical
`/api/v1/projects/{name}/agent-readiness/...` operation. The deprecated
`/technical-aeo/...` path twins are `excluded-protocol` in
`openapi-classification.ts`; no tool addresses them.

The names they replaced (`canonry_technical_aeo_*`, `canonry_site_health_*`)
stay registered as deprecated aliases, listed in `DEPRECATED_MCP_TOOL_ALIASES`
(`tool-registry.ts`; `canonry_site_health_overview` and
`canonry_technical_aeo_crawl` both map to `canonry_agent_readiness_overview`).
An alias is the canonical tool with another name: the same input schema object,
handler, output schema, annotations, access, tier and canonical OpenAPI
operation; its title ends "(deprecated name)", its description names the
canonical tool, and `deprecatedAliasOf` marks it. Aliases are registered after
every canonical tool, appear in `tools/list` and load with their toolkit, so
existing callers keep working. Guidance names only canonical tools: the dynamic
catalog leaves aliases out of `canonry_help` core and toolkit tool lists and
`canonry_load_toolkit` results (the `liveTools` approval lists stay complete for
every name a live tool answers to; no alias is live today), and the operations guide, playbooks
and tool descriptions cross-reference canonical names. Native Aero excludes the
aliases (`AERO_EXCLUDED_MCP_TOOLS`). Remove them only in a future major version.

## Commands

```bash
canonry-mcp                                          # core tier; load toolkits on demand
canonry-mcp --read-only                              # core read tier; toolkits load read-only tools only
canonry-mcp --eager                                  # register all API tools at startup (legacy flat catalog)

# MCP client install helpers (operate on local client config files)
canonry mcp install --client claude-desktop          # merges a canonry entry into the config
canonry mcp install --client cursor --read-only      # scope to the read tools
canonry mcp config  --client codex                   # print snippet for clients without auto-install
```

## Agent workflow

MCP workflows (agent): inspect → diagnose → act. Inspect: get-project / visibility-report / property / property-evidence / visibility-stats / bing coverage ; diagnose: doctor / coverage-refresh / agent-readiness score ; act: query add/replace, measurement-plan publish, gsc sitemap submit (gsc-sitemap-submission), discovery promote. Start with canonry_help(intent); native skills are optional. Only progressive stdio offers canonry_load_toolkit. Permissions remain server-enforced.

## Kept out of MCP on purpose

- `canonry help` describes the local CLI binary and has no API route. MCP discovery remains `canonry_help({ includeCatalog: true })`, which describes the tool catalog.

- MCP/Aero expose task-shaped Agent Readiness overview/issues/issue-pages/page-audit/subgraph/path/changes reads; the full 20k/50k layout stays API/dashboard-only. The CLI and MCP graph read defaults to 25 nodes and 50 edges. It accepts up to 200 nodes and 500 edges. CLI: `canonry agent-readiness overview|issues|issue-pages|pages|page-audit|structure|links|neighbors|dead-links|subgraph|path|changes`.
- `canonry_agent_readiness_issues` and `canonry_agent_readiness_issue_pages` use the typed stored API and shared bounded query/response schemas. Preserve scan date and identity, missing/partial coverage, nullable totals, truncation and pagination. Use the returned run ID for continuation; `stableIdentity: false` never proves continuity across scans. Keep critical-defect severity and `recommendationsScope`: factor recommendations differ from issue-specific defect guidance. Read access grants no edit authority.
- Ads archive is classified `deferred`: it is irreversible and stays a human API surface.
- `canonry serve --embed` is not an `/api/v1` operation, so it has no MCP tool (same precedent as `--base-path`).
- Cloudflare connect: see "Adapter rules" above.

Aero history is exposed through five `canonry_agent_conversations_*` tools in the
agent toolkit. API/CLI implement the same operations. New requires a UUID for
retry identity. The native agent excludes new/resume/delete; HTTP enforces
instance-administrator authority on reads and writes alike.

Sentiment adds nine monitoring tools: settings, configure, summary,
evidence, compare, backfill preview, backfill submit, jobs and job detail. Schemas
reuse contracts, and outputs use the tolerant readers in `contracts/src/sentiment-read.ts`
(the `canonry_logs_list` precedent), so a newer engine's field, state or outcome never
fails output validation; only configure and backfill submit are writes. Both require install
administrator authority at the API, including delegated credentials. Reads preserve
nulls, frozen query/subject/market/evaluator context, server-owned per-query scores
and refusal reasons. `queryClass` selects exactly one branded or non-brand
population, and backfill preview requires it rather than defaulting to branded;
`queryId` retains its frozen identity. Summary and evidence accept
`runIds` for exact grouped location runs instead of `runId`; preserve this full
selection when following evidence cursors. Summary query rows are compact and paged
(`queryLimit`, `queryCursor`); per-engine assessments and locations are opt-in through
`include` or a named `queryId`, so an ordinary project's summary fits the MCP output
limit. The jobs tool lists summaries with `attemptCount`, and the job tool pages
attempts. Evidence-only `assessmentId` narrows the stored verdict without
widening project, class, source or subject scope; evidence-only `outcome` (an array of
outcome codes) narrows the page to those outcomes, is echoed as `selection.outcome` and
is bound into the cursor. Branded summaries carry the server's `criticizedProperties`. Configure accepts only enabled
state, and no active tool accepts theme settings. Credentials are never accepted. Native Aero gets the seven reads; configure
and backfill submit start paid classifier work and stay excluded (`AERO_EXCLUDED_MCP_TOOLS`).

Provider lifecycle setup tools read credential-free saved connection detail and
apply explicit model/quota resets, optional Local-key removal, or a disconnect.
Disconnect requires the preview's `expectedImpactRevision`; updates can bind
`expectedRevision`. Resets/disconnect need install administrator authority plus
`settings.write`. Keep all provider mutations excluded from native Aero. New
credentials and new endpoints stay in the secure operator setup flow; a reset can
only restore a connection's built-in endpoint (`reset.baseUrl`).

### Webflow structured data

Webflow draft tools accept JSON text in `structuredData`. The `canonry_webflow_schema_check` tool compares CMS data with public HTML and needs live read access.

The Webflow asset upload tool accepts base64 bytes and returns verified public image metadata. Keep signed storage parameters outside tool arguments and responses.

## WordPress

The `wordpress` toolkit uses the connected site, with no credentials or local paths in tool inputs. Post reads call the provider and stay out of stored-only. Create and update are writes. A reference lets the caller recover an uncertain create with `canonry_wordpress_posts`.
