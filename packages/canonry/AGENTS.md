# canonry

SEO integration uses `SeoRuntime` for durable explicit refresh dispatch. `commands/seo.ts` and `cli-commands/seo.ts` use only public ApiClient methods; `seo market-rankings` reads the rows api-routes plans from the project's markets and tracked queries, and `seo market-summary` counts them by outcome; their human output shares the depth-aware band labels (`marketRankingBands`) with the dashboard. Host-only credentials and financial limits come from `config.seo`; customer DTOs never expose them. See `docs/seo-data.md` for scope, receipt recovery and deployment limits.

`seo competitors` and `seo keyword-gaps` read stored whole-domain research through
the same API and MCP contracts. `keyword-gaps --kind shared` includes outranked
rows; `missing` means the source comparison found no target rank. Positive
`rankGap` means the rival is ahead; null means at least one position is unavailable.
Both reads accept `--sort`; the API sorts before pagination and keeps missing
values last. Preserve run ID and sort while paging; commands never sort one page.
Do not infer gaps from missing rows or recalculate API comparisons in commands.

`seo trends` reads `/projects/:name/seo/trends` through the SDK. It requires a
saved profile and accepts `--days 30`, `90`, or `180` and `--keyword` for a
ranked-keywords series. Preserve the server's
comparison scope, timestamps, nulls and change basis. The matching stored MCP
tool is `canonry_seo_trends`.

## Purpose

The publishable npm package (`@canonry/canonry`). Bundles the CLI, local Fastify server, in-process job runner, provider registry, scheduler, and pre-built SPA. This is what users install with `npm install -g @canonry/canonry`.

## Key Files

| File | Role |
|------|------|
| `src/cli.ts` | CLI entry point — shebang, telemetry, command dispatch |
| `src/cli-commands.ts` | `REGISTERED_CLI_COMMANDS` array — declarative command specs (see "How to add a CLI command") |
| `src/commands/` | Command implementations (one file per domain); their CLI specs live in `src/cli-commands/`. `activity.ts`: `canonry activity` and the Activity lines `overview --all` prints, both from `GET /runs/attention` (MCP `canonry_activity`) |
| `src/client.ts` | `ApiClient` class + `createApiClient()` factory (see "ApiClient usage") |
| `src/server.ts` | Fastify server setup — mounts api-routes, serves SPA, registers providers (see "Server and SPA serving") |
| `src/embed.ts` | `resolveEmbedConfig(env, config)` — resolves embed mode (see "Embed mode (#716)") |
| `src/agent-config.ts` | `resolveAgentEnabled(env, config)` — the Aero kill-switch (rules: `src/agent/AGENTS.md`) |
| `src/indexnow-config.ts` | IndexNow keys in config.yaml (`indexnow.keys`, one per `projects.id`): the `IndexNowKeyStore` `server.ts` gives the routes (each change is written to disk before memory) and `removeIndexNowKey` in the compensated pre-delete hook. CLI: `canonry indexnow status|set-key|remove-key|submit|submissions` (`cli-commands/indexnow.ts`, `commands/indexnow.ts`); `submit --dry-run` reports `live` access (stored-only refuses it) and the send `write`; both call the same POST route, so a read-only key can run neither |
| `src/bing-config.ts` | Bing in config.yaml: a domain's connection, the instance's OAuth client and Redirect URI (`canonry.localhost` for a local instance), `bingCredentialFor` (what a project's routes and jobs call Bing with; a sign-in renews and saves itself, and says which project can sign in again) and `bingAccountFor` (the account its calls count against) |
| `src/job-runner.ts` | In-process job runner for visibility sweeps (see "Run completion pipeline") |
| `src/provider-batch-poller.ts` | Polls submitted provider batches, enforces their deadlines, drives ingest and batch-run finalization (see "Run completion pipeline") |
| `src/scheduler.ts` | Cron runner for all schedule kinds. `start()` registers each enabled row on its own: a cron it cannot run (`schedulerRunsCron` from api-routes) logs `cron.invalid`, a calendar it cannot read logs `calendar.invalid`, any other throw logs `schedule.start-failed`, and the row is skipped and kept, so one stored timing never stops the others or the server. An enabled row whose `recurrence` is not JSON still stops the start: the query that loads the rows throws on it. A calendar in an unknown timezone logs `calendar.registered` but never fires. The doctor's `schedules.cron.runnable` reports each of these |
| `src/provider-registry.ts` | `ProviderRegistry` — manages provider adapters (see "Provider registration") |
| `src/run-coordinator.ts` | Post-run orchestrator — dispatches to intelligence + notifications |
| `src/intelligence-service.ts` | Runs analysis after sweeps, persists insights + health snapshots |
| `src/execute-site-audit.ts` | `executeSiteAudit` — the Agent Readiness audit scan: site crawl and page audit (see "Agent Readiness") |
| `src/refresh-queue.ts`, `src/data-refresh.ts` | Reserve and dispatch integration syncs (see "Data refresh") |
| `src/gbp-sync.ts` | `executeGbpSync` — Google Business Profile sync (see "Google Business Profile") |
| `src/ads-sync.ts` | `executeAdsSync` — OpenAI ads sync worker and insight-range builders (see "Ads sync") |
| `src/discovery-run.ts` | `executeDiscoveryRun` — Gemini-backed discovery run (see "Discovery") |
| `src/snapshot-service.ts` | One-shot prospect reports (see "Snapshot reports") |
| `src/telemetry.ts` | `trackEvent`, source attribution, per-process `sessionId`, `cli.upgraded` detection (see "Telemetry helpers") |
| `src/mcp/` | `canonry-mcp` stdio adapter over `createApiClient()`; rules in `src/mcp/AGENTS.md` and "MCP adapter" |
| `src/agent/` | Aero, the built-in agent; rules in `src/agent/AGENTS.md` |
| `build-web.ts` | Builds or reuses `apps/web/dist`, then copies changed SPA files into `assets/` (see "Local builds") |
| `assets/` | Bundled SPA output (`index.html` + `assets/*.js/css`) — **do not hand-edit**; regenerated by `build-web.ts` |

File-specific rules live under "Patterns", grouped by topic and naming their file. `docs/CODEMAP.md` is the repo-wide file index.

## Patterns

### Local builds

Run `pnpm build:cli:dev` from the root for local CLI, server and MCP iteration. It copies agent assets and rebuilds JavaScript, clearing any previous declarations in `dist/`.
Use `pnpm build:cli` to include checked declarations and `pnpm build:web` for dashboard changes.
Run `pnpm build` before packing. The prepack hook rejects missing or empty public declarations, JS entry points, the visibility report worker and CLI/MCP launchers. `build:web --force` bypasses the dashboard cache.
The web workspace is a development dependency so recursive builds finish it before Canonry starts.
Canonry then reuses the checked web output. Keep this dependency when changing build scripts.

`build-web.ts` preserves `agent-workspace/` and checks asset references before copying.
The asset copy stages beneficial Brotli/gzip siblings for JavaScript and CSS outside Vite's cached output. It reuses them when the source, compressor and packaged files still match. The static handler negotiates these encodings, while HTML keeps its runtime config injection.
`build:cli` skips the SPA. `build` runs both `build:cli` and `build:web`.

The tsup build creates the visibility report worker separately after the server build. Bundle only the Drizzle code it uses. The server keeps its external Drizzle dependency for caller-supplied handles. Keep `better-sqlite3` external in both builds.

Run tsup first because it cleans `dist/`. `scripts/build-types.mjs` runs a fresh, checked TypeScript emit from `src/index.ts` and bundles the declarations with Rolldown. Map private packages that appear in exported types in `scripts/tsconfig.dts.json`. Check the installed tarball with `test/fixtures/packaged-types.mts` from the repository root.

### How to add a CLI command

1. Create or extend a file in `src/commands/` for the domain.
2. Add a command spec to the `REGISTERED_CLI_COMMANDS` array in `src/cli-commands.ts` and declare its `access` effect (`stored`, `live`, or `write`):
   ```typescript
   { path: ['mycommand', 'subcommand'], usage: 'Description', access: 'stored', run: myHandler }
   ```
3. For a new root, add its section and summary to `CLI_ROOT_SUMMARIES` in `src/cli-catalog.ts`. The catalog drift guard rejects missing and phantom roots.
4. The CLI dispatches based on `path` matching argv. `help`, top-level help and group help expose the registry as JSON or JSONL; help requests skip API calls, telemetry, skill sync and update checks.

`schedule preview <project>` and `canonry_schedule_preview` calculate the next occurrence through the public timing-preview API. They work with read credentials, preserve timezone, and never enable recurrence or call providers. The schedule editor uses the same response before saving.

### ApiClient usage (Critical)

`settings reload-providers` calls `ApiClient.reloadProviders` (`POST /settings/providers/reload`)
to activate the connected host's saved provider configuration without restarting it.
JSON and JSONL preserve the response DTO. It requires install administrator authority
and `settings.write`; the MCP counterpart is `canonry_providers_reload`, excluded from
native Aero. Unsupported hosts return `NOT_IMPLEMENTED`.

`settings provider test <name>` calls `ApiClient.testProvider`
(`POST /settings/providers/{name}/test`, access `live`). The host hook
`onProviderTest` starts the active registration's own `adapter.healthcheck(config, signal)`
with the route's signal, so a check the route stopped waiting for stops retrying;
an unregistered connection returns `undefined` (`VALIDATION_ERROR`,
`details.reason: provider-not-configured`). `src/provider-connection-tests.ts`
keeps each result in `provider_connection_tests` with a fingerprint taken when the
run starts, and the settings controller adds it to every connection DTO as
`lastTest` while the active registration still matches (a new key, endpoint,
model or Vertex setting hides it; disconnect deletes it). `settings` and
`settings provider-info` print it. JSON preserves the DTO. A `failed`
result prints first, then exits 2 (`PROVIDER_TEST_FAILED`); `connected` and
`not-verified` exit 0. MCP: `canonry_provider_test`, excluded from native Aero.

**Always use `createApiClient()`** — never instantiate `ApiClient` directly:

```typescript
import { createApiClient } from '../client.js'

function getClient() {
  return createApiClient() // handles basePath, config loading automatically
}
```

The one exception is a client the server builds for itself, which must not read the CLI's `config.yaml` or environment: the server's own clients in `server.ts`, viewer sessions (`src/agent/viewer-sessions.ts`), MCP over HTTP (`src/mcp-http.ts`) and the scheduled refresh client (`src/scheduled-refresh-client.ts`). They take the URL and key the server already resolved. The scheduled refresh client calls through `app.inject`, so it takes only the base path and never reads `apiUrl`.

All `ApiClient` methods must return typed DTOs from `@canonry/canonry-contracts`. Never cast responses with `as Record<string, unknown>`. Define response interfaces in `packages/contracts/` when they don't already exist, and add a typed client method for every new API endpoint.

**Every `ApiClient` method delegates to the generated SDK via `invoke()`.** Adding a new method is:

```typescript
import { getApiV1ProjectsByNameMyNewThing } from '@canonry/canonry-api-client'

async myNewThing(name: string): Promise<MyNewDto> {
  return this.invoke<MyNewDto>(() =>
    getApiV1ProjectsByNameMyNewThing({ client: this.heyClient, path: { name } }),
  )
}
```

`invoke()` handles base-path probing, CliError mapping, structured-error envelopes, and the `CANONRY_TRACE=1` request log. **Do not call `fetch()` directly** — the `canonry-guards/no-raw-http-cli` lint rule blocks it in `packages/canonry/src/**` except in a handful of files that legitimately hit external HTTP (`telemetry.ts` → telemetry collector, `update-check.ts` → npm registry, `commands/daemon.ts` → localhost health probe). If you need raw `fetch()` for a NEW external service, add the file to that rule's exemption override in `.oxlintrc.json` with a one-line comment naming the service. A URL an operator or a third party supplies (a sitemap, a site, a redirect target) never gets raw `fetch()`: use `createGuardedFetch` from `@canonry/canonry-api-routes`, which checks every request and redirect hop against the egress policy and dials only the checked address (`sitemap-parser.ts` does).

The legacy `request<T>()` raw-fetch wrapper was removed in v4.51; if you find any reference to it, replace with an SDK call through `invoke()`.

### MCP adapter

Rules for `canonry-mcp`, hosted MCP catalogs, guidance generation, MCP parity, and the Cloudflare deferral live in `src/mcp/AGENTS.md`.

File-level rules for the MCP pieces in this package:

- `src/mcp/server.ts` — `createCanonryMcpServer` registers all API tools, then disables non-core tiers unless `--eager`.
- `src/mcp/tool-registry.ts` - the API tool catalog, including stored competitor suggestions, the config apply preview, Agent Readiness issue groups, affected pages, semantic graph and page-audit evidence reads, sitemap Target discovery, and revision-pinned measurement reports, each tagged with a `tier` (`core` or one of the toolkit names).
- `src/mcp/cli.ts` - `canonry-mcp` stdio entrypoint; parses `--read-only`, `--eager`, `--scope`, plus `CANONRY_MCP_*` env. `resolveEffectiveScope()` best-effort probes `GET /keys/self` at startup and forces `read-only` when the configured key is read-only (auto-restricts the catalog to read tools; falls back to the flag scope on any probe failure). Stored-only scope from `--stored-only`, `--scope=stored-only`, `CANONRY_MCP_SCOPE=stored-only`, or `CANONRY_STORED_ONLY=1` narrows monotonically and suppresses client housekeeping; hosted catalogs remain fixed.
- `src/mcp/operations-guide.ts` — compact intent routing filtered against the connection's loaded tools; generated source is `docs/agent-operations/v1.md`. No provider calls or permission grants.
- `canonry mcp profile` / `ApiClient.getMcpProfile()` / `canonry_mcp_profile` read the named account behind the current MCP credential. Direct API keys have no person and receive 403; profile identity uses the configured canonical MCP resource. `canonry-mcp` probes it at startup only when `/keys/self` does not rule it out (`probeConnectionProfile` in `src/mcp/cli.ts`).
- `src/commands/mcp.ts` — MCP client install helpers: `mcp install`, `mcp config` (writes to client config files only — separate from the `canonry-mcp` stdio bin). `src/mcp-clients.ts` is the registry of supported MCP clients (Claude Desktop, Cursor, Codex) — config-path resolvers and format hints used by `mcp install`/`mcp config`.

### Referral assessment

`traffic referral-assessment` reads `/projects/:name/traffic/referral-assessment` through the SDK. UTC date bounds and source select stored evidence; thresholds and detail limit tune only this read. JSON and MCP preserve the full response. Raw traffic totals stay unchanged. Server rows have no Property, Target or market attribution, so Simple and Advanced projects share the explicitly project/source-only diagnostic.

### Access-log import

`traffic import` (`src/commands/traffic-import.ts`) streams the file, gunzipping it when its first two bytes are the gzip magic, and posts it to `/projects/:name/traffic/import` in requests of at most 5,000 lines and 1 MiB. `AccessLogChunker` closes a request, once it is three quarters full, only where none of the next 500 lines repeats a timestamp already in it, so identical lines keep their occurrence index and their fingerprints on every import. At the hard bounds it closes regardless, so a second's lines that fill more than the last quarter of a request (1,250 lines or 256 KiB) can be split, and identical lines across the split count once. JSON output sums the responses, plus `file` and `parts` (import requests sent); `sourceId` stays null while no request has parsed a line and the project has no log source. A request failure before any request succeeds propagates unchanged; after one, an API error keeps its code, exit code and details, any other error becomes `TRAFFIC_IMPORT_INTERRUPTED` (exit 2), and both carry `importedThroughLine` and a rerun command that skips imported lines. A file that stops reading partway (a truncated gzip) first sends the lines it gave, then fails `TRAFFIC_IMPORT_FILE_UNREADABLE` (exit 1) with `importedThroughLine` and says to replace the file, since a rerun reads the same bytes. `canonry_traffic_import` takes log text, not a path, because a hosted MCP server cannot read the caller's files.

### Traffic pages

`traffic pages` reads `/projects/:name/traffic/pages` through the SDK: one row per page path with AI crawler hits, search-engine crawler hits, AI user fetches, AI referral arrivals and cited answers (non-brand, branded, unclassified; `—` when the project cannot classify), so an agent never joins `traffic events` and `citations urls` itself. `--sort`, `--path-class` and `--engine` are checked before the call; `--source` is the API's `sourceId`. `--engine` narrows both halves to one answer engine, and the text view names what stands for it and prints `—` for unmeasured figures, including agents that require signatures the selected sources cannot verify. JSON and MCP keep the whole response; `jsonl` prints a `traffic-pages-header` line (window, scope, totals, paging) and one `traffic-page` record per row, with the paging hint on stderr. The text view states when nothing was recorded or no sweep ran, so a zero is never read as measured. Traffic rows keep no host, so Simple and Advanced projects both read project-wide.

### Content-target dismissals

`content dismissals`, `content dismiss`, and `content restore` use the public
content-dismissal client methods. List JSON preserves `{ dismissals }`; JSONL
streams the records. Dismiss and restore require write scope. Restore's API
response is 204; CLI and MCP acknowledge it with `{ targetRef, restored: true }`.
Their MCP equivalents live in monitoring: `canonry_content_dismissals` (read),
`canonry_content_dismiss` and `canonry_content_restore` (write).

### Stored answer mentions

`answer-mentions` and the core tool `canonry_answer_mentions` use the same stored API.
`--query-contains` filters the query, while `--brand` checks an extra name in prose.
The overall counts cover all pages. JSONL emits one query/provider row per line.

### Cited social posts and source owners

`citations social` reads `/projects/:name/citations/social` through the SDK:
JSON preserves the full response, JSONL streams one post per line with the
project and latest run id, and text prints the roll-ups before the rows.
The `By platform` and `By owner` lines say `an answer counts once under each`,
because their answers can add up to more than the answers line above them.
Keep that wording when the lines change. Text also names the tracked
competitors with no source owner and counts the stale source owners.
`--query <text>` on `citations social` and `citations urls` reads one query by
its exact text; a query with no counted answer prints that fact in place of
"no posts match", so it never reads as "its answers cite nothing".
`citations social-lookup` posts to `/citations/social/lookup`, which sends one
request per cited YouTube video to YouTube's public oEmbed endpoint; it is a
write and never runs as part of another command. `--retry-unavailable` also
asks again about videos stored as having no public record. `source-owners list`,
`source-owners set` and `source-owners remove` use the public source-owner
client methods; list marks an entry whose competitor is no longer tracked
`(stale)`. Set and remove require write scope. Remove's API response is
204; CLI and MCP acknowledge it with `{ pattern, removed: true }`.
`canonry_citation_social` and `canonry_citation_urls` are core reads.
Monitoring holds `canonry_source_owners_list` (read), `canonry_citation_social_lookup`,
`canonry_source_owner_set` and `canonry_source_owner_remove` (write).

### Stored run history

`run preview <project>` and MCP `canonry_run_preview` read the stored-only `/projects/:name/run-preview`. They describe the default full manual sweep, not scoped, forced, or all-location overrides. Preserve both planned answer slots and currently runnable requests, each class's own assignment count, published revision, and account holds. The read never reserves work or grants launch authority.

`project setup <project>` (`src/commands/project-setup.ts`) and MCP `canonry_project_setup` read the stored-only `/projects/:name/setup`: both setup tracks (the Agent Readiness audit scan and the AI Visibility check) and the server's `nextAction`. JSON (and JSONL) is the DTO unchanged. Text prints one row per track and a `Next:` line naming the real `cnry` command for `nextAction`; result lines keep non-brand and branded counts apart, and a project with no class prints one line labelled pooled. Never derive a track's state or the next step in the CLI: they are the server's. An unknown project exits 1, an unreachable or failing server exits 2.

`run list <project>` aliases `runs <project>` with one handler and option table.
The optional `--since` and `--until` forward inclusive creation-time bounds, as
MCP `canonry_runs_list` does, without imposing a default window or limit. Both
forms include probes; traffic rows expose stored `sourceId`.
With no project positional, `run list` retains the sweep of a project named `list`.

### Command output

All commands that produce output must support `--format json` for machine-parseable output. Agents are the main users, so the default follows stdout (`src/cli-format.ts`): JSON when it is not a terminal, text at a terminal; `--format` wins, then `CANONRY_FORMAT`. Print a JSON document with `printJson` (`src/cli-output.ts`), which is compact off a terminal and under `--format jsonl` and indented otherwise at a terminal (the dispatcher sets the command's format with `withOutputFormat`), never `console.log(JSON.stringify(x, null, 2))`. The format is the call's, not only stdout's: errors (one JSON line each in `json` and `jsonl`, like the update notice and setup nudge) and notices on stderr follow it. Help stays text unless `--format` or `--fields` is passed, and help and `--version` refuse a value they cannot print (`helpFormatOf` in `src/cli.ts`), because no command's format check sees it. Init's dashboard hand-off runs `serve` in the format init ran in (`src/serve-handoff.ts`), never the call's, so `CANONRY_FORMAT=json` cannot drop the one-time setup link. A command whose text output is a document, a running process or a bare value (a YAML config, a paste-ready snippet, a server banner, `init`'s piped answers, `get`'s scalar for shell capture) sets `textByDefault` on its spec, and its errors and notices are text too. A command whose `--format` names the file it writes rather than its output (`results export`: `json`, `csv`) lists those values in `fileFormats`; they are the only values it takes, and its receipt follows the default format whichever file it writes. Code that reads a global option before the command parses (the output format, `--fields`, help's `--access`, `--stored-only`, `--help`/`-h`, `--version`/`-v`) uses `readGlobalOption` / `globalFlagPassed` / `helpFlagPassed` / `versionFlagPassed` in `src/cli-format.ts`, which read argv as parseArgs will: `--name value` or `--name=value`, the last value wins, nothing after `--` counts (`search demo -- -v` searches for `-v`; `test/cli-end-of-options.test.ts`), and a missing value is refused. Tests live in `test/cli-default-format.test.ts`. The shared test setup pins `CANONRY_FORMAT=text`, so CLI tests read text unless they pass `--format`.

`--fields` (field selection) works only through the output helpers: `printJson`, `printJsonLine` (an object command's one-line `jsonl` form), `emitJsonl` and `emitJsonlPage` trim what they print to the requested paths (`withFieldSelection` in `src/cli-output.ts`; the path logic is `field-selection.ts` in contracts). JSON printed any other way is not trimmed, and `runCli` then writes a `FIELDS_NOT_APPLIED` notice to stderr, so print JSON only through those helpers. A handler reports a failure by throwing, never by printing the error and setting `process.exitCode` itself: `runCli` prints the one error in the call's format and exits nonzero, while a handler that returns after failing reads as a success, and under `--fields` adds a false `FIELDS_NOT_APPLIED` notice. A JSONL stream that opens with a header line goes through `emitJsonlPage(header, rows)`, never two `emitJsonl` calls: it checks `--fields` against the header and the rows together before anything prints, keeps the header's `kind` and paging fields, and writes once. The dispatcher refuses `--fields` on a live or write command before it runs, because fields can only be checked against the response, and on a stored read that writes a local file first: such a spec declares `writesLocalFile` (`results export` unless `--output -`), and `test/cli-fields-file-writes.test.ts` fails when any module under `src/` writes a file, directly or through a writer helper the test names (`saveConfig`, `deployCloudflareWorker`), until it is listed: a command module with its commands and the flags that make them write, any other module with the reason its writes are no command's output. A spec that runs several operations resolves its access per call with `accessFor` (`measurement-plan advanced` reads `ADVANCED_MEASUREMENT_OPERATION_ACCESS`, which `test/measurement-plan-access.test.ts` checks, operation by operation, against the routes the client sends). `pickFields` keeps page context around every selected list, at any depth; contracts' `test/field-selection.test.ts` fails on a new DTO key that reads like page context (a total, a cursor, a cut flag) until it is in `LIST_COMPLETENESS_KEYS` or named as something else. Tests live in `test/cli-fields.test.ts` and `test/cli-fields-list.test.ts`.

There is a third, agent-first format: **`--format jsonl`** (newline-delimited JSON). Where `json` returns the whole envelope as one document (compact off a terminal, indented at one), `jsonl` streams the command's **primary collection** one compact, self-contained record per line. It exists so an agent can read

```
canonry doctor --check 'google.auth.*' --format jsonl
```

directly — no `2>/dev/null`, no `| jq '(.checks // .results // [])[] | ...'`, no guessing the envelope key. Each line stands alone for `grep`/`head`/per-line `jq`.

`jsonl` is wired into **every collection command** (a command whose primary output is a list) — `insights`, `runs`, `evidence`, `history`, `query/keyword/competitor list`, `topics list`, `notify list/events`, the `google`/`bing`/`ga` reads, `ads geo search`, `ads conversions pixels/event-settings`, `traffic events/sources/status/pages`, `discover list/show`, `content targets/sources/gaps`, `backlinks list/releases`, `project list/locations`, `agent memory list`, `agent providers`, `status --all`, and `doctor`. The per-command primary collection + the context each line carries is catalogued in `skills/canonry/references/canonry-cli.md` ("Output schema per command" + "Output Formats"). Composite/object commands (`ads account`, `analytics`, `ga traffic`/`attribution`, `gbp summary`, index `coverage`) have **no** `jsonl` — they stay `json`.

Conventions when adding `jsonl` to a command:

- **Emit via `emitJsonl(records)`** from `src/cli-output.js` (one `process.stdout.write`, compact, newline-terminated). Don't hand-roll `console.log(JSON.stringify(...))` per row.
- **Pick the primary collection** the agent is really after (doctor → `checks`, list commands → their array). Carry any context the line loses by leaving the envelope into each record by spreading context first, record last: `emitJsonl(rows.map(r => ({ project, ...r })))`. Project-scoped lists stamp `project`; add whatever else the envelope held (`window` for `ga *-history`, `release`/`targetDomain` for `backlinks list`, `sessionId` for `discover show`, `isDefault` for `project locations`). Global lists whose rows self-identify (`project list`, `notify events`, `backlinks releases`) emit bare.
- **Never let `--format jsonl` fall through to human text (the invariant).** A command that isn't a streamable collection must still emit its JSON document for `jsonl` — gate the machine-output branch on `isMachineFormat(format)`, **never bare `format === 'json'`**. Since `jsonl` was added as a global format value, a `=== 'json'` gate sends a `--format jsonl` request straight into the human-text `else` — an agent asks for machine output and silently gets a decorated table. Every composite/object/mutation command degrades `jsonl` → its `json` document this way; only the collection commands (which have an explicit `else if (format === 'jsonl')` streaming branch) keep a bare `=== 'json'` gate, because their `json` envelope and `jsonl` records are different outputs.
- **Watch for a local `toFormat`.** A few commands (the `agent-*` handlers) historically narrowed format to `json`-or-`text` inline, which silently swallows `jsonl`. If a command has its own `toFormat`, widen it to pass `jsonl` through (or delete it and use `opts.format` / `isMachineFormat`).
- **Errors and exit codes are unchanged** — `printCliError` renders a single-line envelope for `jsonl`, and a failing command still throws its `CliError` (so e.g. `doctor` still exits 1 after printing every check line). Agents branch on the exit code, not on parsing stderr.
- **USAGE strings** are not mass-updated to advertise `json|jsonl` (cosmetic; the global `cnry --help` and the skill reference cover discoverability) — `doctor`'s does as the exemplar.

The stable, machine-readable formats are `json` and `jsonl`; `text` is decorated and not a parse target. `isMachineFormat(format)` distinguishes them.

Snapshot tables render both signals (root `AGENTS.md` → "Vocabulary (Critical)" rule 6) in a two-glyph cell from `src/snapshot-cell.ts`: `C/c` cited or not, `·` citation not measured, `M/m` mentioned or not, `–` missing, with the legend above the table, as `canonry citations` and `canonry run` do.

### Whose mistake an error is

The exit code tells an agent whether to retry: 1 for the caller's mistake, 2 for a failure worth retrying. `exitCodeFor` in `src/cli-error.ts` decides it for everything a command throws, and `printCliError` prints the error's own code:

- `usageError` and a `CliError` with its own code exit 1 (or the `exitCode` they set). `systemError` exits 2.
- An `AppError` from contracts (`validationError`, `notFound`, …) exits 1 when its status is below 500, as on the API, and keeps its code.
- A provider's rate limit arrives as `PROVIDER_ERROR` (502) with `details.reason: 'provider-rate-limited'`, so it exits 2: waiting fixes it. `QUOTA_EXCEEDED` (429, exit 1) is one of Canonry's own limits on the caller, or Business Profile's access-form gate, which waiting does not lift.
- A plain `Error` prints `CLI_ERROR` and exits 2, so a missing option would read like an outage. Command code (`src/commands/`, `src/cli-commands/`) never lets one reach the reader: `test/command-error-classes.test.ts` allows it only inside a `try` whose `catch` reclassifies, which means every `throw` in the `catch` is classified. Rethrowing the caught error counts only under an `instanceof CliError` (or `AppError`) check; one raw rethrow on any branch lets the plain error through.
- Input the caller supplies (a file, stdin, a flag value) is checked with `parseCliInput(schema, input, what)` from `src/cli-error.ts`, or with `safeParse`, never with a bare `schema.parse`: a raw `ZodError` is a plain error, exit 2. `parseCliInput` refuses with `VALIDATION_ERROR` and exit 1, names each failed field, and puts the issues in `details.issues` in the MCP envelope's shape. A file the caller names, and stdin for `-`, is read with `readInputText` or `readInputDocument` from `src/cli-input.ts`: a path that cannot be read (missing, a directory, no permission) is `FILE_READ_ERROR` and JSON or YAML that does not parse is `VALIDATION_ERROR`, both exit 1, never a raw `EISDIR` or `SyntaxError` reported as `CLI_ERROR` with exit 2. The same test holds every `…Schema.parse` in command code to a reclassifying `try`.
- Command code throws and leaves the printing to `runCli` (`src/cli.ts`): it never calls `printCliError` or sets `process.exitCode` for an error and returns. A command that did returned normally, so `runCli` returned 0 and telemetry counted the failure as a success. `test/command-error-classes.test.ts` refuses a `printCliError` call or a `process.exitCode` assignment in command code (the demo server's shutdown handler is the one allowed setter: it runs after the command returned). `agent ask` ends a turn that did not finish with `AGENT_TURN_FAILED` (exit 2) and the transcript command. Telemetry's `errorCode` reads a contracts `AppError`'s code as it does a `CliError`'s.
- A command may wrap an API client failure in its own code (`CDP_SCREENSHOT_FAILED`), but it keeps the failure's exit code: the client already made a 4xx refusal exit 1 and a server that is down or failing exit 2. Pass `exitCode: exitCodeFor(err)` and the cause's `details`. `test/command-error-classes.test.ts` refuses a throw in a `catch` around a client call that uses the caught error (or a local computed from it, such as `describeError(err)`) with a fixed or default exit code, unless it sits in the `then` branch of an `if` that looked at the cause. `cdp screenshot`, `cdp status` and `history` reported an outage as exit 1 this way.
- A missing option is refused with the command module's own code where it has one (`TRAFFIC_SOURCE_REQUIRED`, `GA_PROPERTY_ID_REQUIRED`); the run function passes the raw value through rather than refusing first with a weaker error. `test/cli-option-refusals.test.ts` pins each.
- A command that acts on several items (projects, URLs) prints every item's result, then exits with the most severe code among the items that failed: `mostSevereExitCode` in `src/cli-error.ts`. Each item counts as the one-item command would exit for it (`exitCodeFor` of its failure, `errorCodeFor` for its code), so 2 if any failure may pass on a retry, else 1, and 0 only when every item succeeded. One stderr line and exit 0 hid a failure from every agent that branches on the exit code. `run --all` (`RUNS_NOT_STARTED`), `bing refresh` (`BING_REFRESH_INCOMPLETE`), `overview --all` (`OVERVIEW_INCOMPLETE`), `google request-indexing` (`GOOGLE_REQUEST_INDEXING_INCOMPLETE`), `bing request-indexing` (`BING_REQUEST_INDEXING_INCOMPLETE`), `google submit-sitemap` (`GOOGLE_SUBMIT_SITEMAP_INCOMPLETE`), `wordpress schema deploy` (`WORDPRESS_SCHEMA_DEPLOY_INCOMPLETE`) and `indexnow submit` (`INDEXNOW_SUBMIT_INCOMPLETE`: a refused URL, a failed key file or a refusal exits 1, a rate limit or lost answer exits 2; a dry run reports what would stop the real submission) work this way, with each failed item, its code and its exit code in `details`.
- The last four read a route that answers 200 with one result per item, so the server classifies each failed item: its `code` is `VALIDATION_ERROR`, `NOT_FOUND`, `FORBIDDEN` or `PROVIDER_ERROR` (`batchItemErrorCode` in contracts). `failedItemOutcome` in `src/batch-item-failures.ts` maps that code through `exitCodeFor` exactly as it would a refused request with the same code, so `PROVIDER_ERROR` (a 502) exits 2 and the others exit 1; an item from a server that sends no `code` counts as `CLI_ERROR`, exit 2. `batchIncompleteError` builds the error, with `details.project`, `details.total` and `details.failed` (the item's `url`, `sitemapUrl` or `slug`, then `code`, `exitCode`, `error`). The two indexing-request commands also copy each failed URL's `sent` into `details.failed` when the server sent one, and text prints `Sent: no (asking again cannot submit it twice)` only for `sent: false` (`itemSentLine`): `true` also covers a 5xx the provider may have acted on, so a "yes" would claim more than is known. Each command prints its results in every format, then throws. Two errors keep their own code and take the most severe exit: `google request-indexing --wait` that times out (`GOOGLE_INDEXING_CONFIRMATION_TIMEOUT`, thrown before the results print, adds `details.failed`) and `google submit-sitemap` that stops at a later batch (`GOOGLE_SITEMAP_SUBMISSION_PARTIAL` also counts the sitemaps earlier batches reported failed). `test/batch-exit-codes-cli.test.ts` pins each case. Every code these commands throw is on `TELEMETRY_ERROR_CODES` (`src/cli.ts`), so telemetry names it instead of filing it as `CLI_ERROR`: `test/cli-telemetry.test.ts` reads the commands' functions, and the same-module functions they call, for each `code` an error is built with, and fails on one telemetry does not name.

A next step in CLI output names a command that runs as written: `test/remediation-commands.test.ts` reads the CLI package too. It finds `canonry` and `cnry` commands in backticks, in double quotes, and bare (in parentheses, after a label such as `Poll: canonry run show <id>`, or in a sentence), in templates and in strings joined with `+`. A bare command ends at a comma, semicolon, dash, full stop or closing parenthesis, so a command that prose follows with no break goes in backticks. A refusal's usage line is the command's full one, the same as `--help`.

A usage line shows as required everything the command refuses to run without: `(--a <x> | --b)` for exactly one of several options, `(--a <x> | --b)...` for one or more, and one line per form when the forms require different things (`history <project>` and `history --all`). `pnpm prove` checks direct option reads against parser types. `test/helpers/cli-registration.ts` reads each command's refusals, including a check that every value is missing (`Object.values(changes).every(v => v === undefined)`), and checks every form of its usage line.

### Run exit code

`src/commands/run.ts` decides the exit code of `run <project> --wait`, `--all-locations --wait`, and `run --all` with or without `--wait`. It runs only after the full output is printed, so stdout is the same for every outcome.

- A waited run that ended `failed` throws `CliError` `RUN_FAILED` with exit 2 (`throwIfWaitedRunFailed`). With `--all` or `--all-locations`, one failed run is enough.
- Machine formats suppress wait progress so stderr keeps its JSON error envelope parseable; text mode keeps its progress messages.
- `partial` exits 0: its answers are saved, and `run fill --wait` is the command that exits 2 while answers are still missing. `cancelled` exits 0 because an operator stopped the run. A run the wait stops at while it is still `running` also exits 0.
- `run --all` keeps a row with `status: 'error'` for a project whose run could not start. That project counts as `run <project>` with the same flags would exit: 1 for a refusal (`NO_QUERIES`, `RUN_IN_PROGRESS`), 2 for a server failure (`NO_PROVIDER` is a 503) or no connection. `throwIfRunAllFailed` then exits with the most severe code among the projects: `RUN_FAILED` when a waited run failed (exit 2, `details.notStarted` added), otherwise `RUNS_NOT_STARTED` with `details.projectCount` and `details.notStarted` (`project`, `code`, `exitCode`, `error`). Exit 0 means every project started a run and, under `--wait`, that none of them failed.
- `test/cli-run-wait-exit.test.ts` pins stdout and the exit code for each case, including that `run --all` exits as `run <project>` does for the same start failure.

The update notice is the one piece of chrome that reaches agents as well as people, because an agent is usually the one running an outdated install. `cli.ts` prints it synchronously from the on-disk cache (`readCachedUpdateAvailable`) BEFORE dispatch, so it is always the first stderr line and never interleaves with output; stdout is untouched, and the registry refresh only rewrites the cache in the background. `formatUpdateNotice` picks the shape: the human banner on a terminal, one plain `[canonry] UPDATE_AVAILABLE: ...` line when stderr is captured, and one compact `{"notice":{"code":"UPDATE_AVAILABLE",...}}` line for `--format json|jsonl` (so `2>&1` still yields a valid JSON stream). The upgrade command follows `detectInstallMethod` (`CANONRY_INSTALL_METHOD`, which the published image sets to `docker`; then Homebrew `Cellar/canonry/`; then a container marker; else npm) and comes from `upgradeCommandFor` in contracts, with `upgradeCaveatFor` adding the Homebrew-lags-npm note, and the registry value must pass `isStrictSemver` (contracts) before it is cached or printed, because agents act on this text. Skipped for help and `telemetry`; silenced by the update-check opt-outs. The server-side counterpart is the `canonry.version.current` doctor check (`getServerUpdateStatus`). MCP-only agents never run the CLI, so `canonry-mcp` fetches the connected server's `/health` notice at startup (`createUpdateNoticeSource` in `src/mcp/update-notice.ts`: honours the env opt-outs in the adapter's own environment and refreshes hourly; `ApiClient.getServerUpdateAvailable` reads `/health` and `parseServerUpdateAvailable` keeps only the strict-semver versions and the install-method enum, rebuilding the command and URL from contracts so no server text reaches the initialize instructions, which clients load into the system prompt) and hosted MCP reads the server cache (`McpHttpOptions.getUpdateAvailable`); both append it to the initialize instructions and add `updateAvailable` to every `canonry_help` result. The setup nudge's Agent Readiness handoff is the other one: after `agent-readiness run|score|overview` (or their deprecated names `technical-aeo run|score|crawl` and `site-health overview`) on a provider-less install, `buildSetupNudgeLine` prints the AI Visibility next step in the same three shapes (`[canonry] NO_PROVIDER: ...` when captured, `{"notice":{"code":"NO_PROVIDER",...}}` for machine formats), because most such installs are driven by agents that never open the dashboard, where onboarding makes the same handoff. The first-run telemetry notice follows the call's format too (`formatFirstRunNotice` in `src/telemetry.ts`): the human lines in text, one compact `{"notice":{"code":"TELEMETRY_ENABLED",...}}` line for `--format json|jsonl`. `cli.ts` prints it before the anonymous id exists; `init` prints it itself before `cli.init`, in a JSON init only while telemetry is on, since the code says it is. The setup nudge's other commands, and the skills auto-sync notice, stay gated on `process.stderr.isTTY`. Errors still go to stderr.

Chrome helpers:

- `src/setup-nudge.ts` — the stalled-setup stderr line: human-mode + TTY only, lazy state read, exempt roots; the Agent Readiness handoff commands print it in every output mode
- `src/provider-registration.ts`: the one rule for which providers the server registers from config (`local` by base URL, Gemini by API key or Vertex project, others by API key, CDP by host or port, plus the legacy top-level Gemini key). Boot registration, `buildSetupState`, `serve.started`, and bootstrap's provider-free check all use it; never count providers by `apiKey || baseUrl`
- `src/activation-notice.ts` — once-ever first-activation notice; marker written before printing, TTY-gated

### Telemetry helpers

The event catalog and envelope are under "Telemetry events" below.

- `src/telemetry.ts` — `trackEvent`, source attribution (incl. the validated `CANONRY_TELEMETRY_SOURCE` harness override), per-process `sessionId`, `cli.upgraded` detection
- `src/run-telemetry.ts` — `classifyRunError`, `buildRunCompletedProps`: keeps the `run.completed` payload composition in one spot
  OpenRouter routes aggregate under their connection through `providerConnectionName`: usage sums answers, latency uses all call samples, and outcomes keep the strongest error. Telemetry omits sweep route/model IDs; saved product evidence retains them.
- `src/setup-state.ts` — `buildSetupState`: `{ provider_count, has_keywords, project_count, is_first_run }` snapshot ridden on every `cli.command`

Telemetry tests exercise the collector through a mocked upstream `fetch`, and CLI guards through `runCli`.
Keep status resolution internal and use the shared ghost-event and masking helpers directly.
Hold the collector response when checking opt-out delivery; an immediate response cannot prove the command waits.

### Logging and runtime diagnostics

- `src/logger.ts` — compatibility exports of the shared runtime logger in api-routes. Application and Fastify logging use the same pure redaction policy before stdout/stderr and durable capture. Do not add a second sanitizer or raw request logger.
- `src/commands/logs.ts` — `canonry logs`: API-backed runtime diagnostics, with identity/time filters and retention/loss metadata. JSONL preserves the complete paginated envelope. Requires host-approved operator authority plus instance-wide `logs.read`; customer admin roles and project scope are insufficient. `ApiClient.listOperationalLogs` (shared with `canonry_logs_list`) asks for the opt-in context fields through `x-canonry-log-fields` and reads the page with the tolerant `operationalLogListReadSchema`, so a newer server's extra fields are dropped rather than failing the page.

### API key commands

`src/commands/keys.ts` — API key commands:

- `key list` (table NAME / PREFIX / SCOPES / REACH / CREATED / LAST USED / STATUS, where REACH is `full instance` or the scoped project's name; `--format json|jsonl`)
- `key create --name <name> [--read-only | --scope <s> ...]` (prints the plaintext key ONCE with a "will not be shown again" warning; JSON mode includes the key; `--read-only` mints `scopes=['read']` and is mutually exclusive with `--scope`)
- `key revoke <id>` (confirms revocation)
- `key whoami` (introspect the CURRENT key — name / scopes / readOnly / reach / status)

Flag-driven, no prompts; delegates to `ApiClient.listApiKeys` / `createApiKey` / `revokeApiKey` / `getApiKeySelf`. Registered via `src/cli-commands/keys.ts`.

### Account invitations

`src/commands/users.ts` also holds the Sign in with ChatGPT invitation commands: `user invite <email> --role <admin|viewer>`, `user invitations` (`--format json|jsonl`), and `user uninvite <id>`, over `ApiClient.createUserInvitation` / `listUserInvitations` / `revokeUserInvitation`. Like the other account commands they have no MCP tool: accounts belong to the operator, not to agents. See `docs/chatgpt-sign-in.md`.

### Skills and native plugins

`src/commands/skills.ts` — `installSkills` / `listSkills` — reconciles bundled `skills/<name>/` trees into a user's `.claude/skills/<name>/` **additively**:

- missing files copied without `--force`; upstream-updated files the operator never touched refreshed; genuine local edits preserved and reported as conflicts unless `--force`.
- writes a `.canonry-skill-manifest.json` recording what canonry last wrote, and creates relative `.codex/skills/<name>` symlinks.
- `getBundledSkillSnapshots()` exposes the bundled version + per-file hashes for the `agent.skills.current` doctor check.
- auto-invoked by `canonry init` when cwd looks like a project.

`src/cli-commands/skills.ts`: CLI specs for `skills list` / `skills install [skill...] [--dir <path>] [--client claude|codex|all] [--force]`.

`scripts/copy-agent-assets.ts` is the build-time mirror of repo-root `skills/` into `assets/agent-workspace/skills/` so trees ship in the published package.

`src/agent-plugin.ts` does best-effort, secret-free, user-global Canonry plugin detection for Claude Code JSON settings and Codex TOML settings. It verifies Agent Plugins root manifests for Codex, retains the legacy client-manifest fallback, records each verified version so doctor/nudges can enforce runtime lockstep, and never controls filesystem writes.

### Run completion pipeline

`runSweepSlots` feeds Simple and Advanced API work into the shared provider gate on dispatch. Keep at most one waiting slot per active sweep and provider, including synchronous batch fallbacks. Check cancellation before charging a dispatch. Browser work retains tab order.

Different run kinds may overlap on one project. Preserve shared provider gates
and same-kind admission guards. Project-only cancellation requires exactly one
active run; otherwise the CLI lists the candidates and requires a run ID.
Fill admission tests use distinct eligible runs and another project to isolate
the project lock. Failed-fill budget tests observe actual peer dispatch before
the minute window ends and native usage counts; private gate-call counts alone
are not the resource contract.
Post-bind recovery normally fails unfinished runs and their active crawl attempts.
Only a matching, never-started calendar GBP sync may resume by its original ID.
Running sweeps with provider batches reconcile their receipts (see "Finalizing
a sweep" below). SEO owns its own recovery.

After it reserves quota and before the first provider call, `executeRun` writes `runs.planned_answers`: the answers the sweep sets out to collect, from the work it reserves (every query times every engine it calls, or the plan's slots for those engines; engines it skips are left out). The run detail (`plannedAnswers`) and the setup read (`progress.answersPlanned`) report it, so no surface needs to remember the launch.

Before provider dispatch, `JobRunner` captures the resolved inputs of each official simple run.
The frozen definition records exact query text, identity (including the project's sentiment-only qualified aliases, omitted when empty), classification, location, and requested models.
Capture failure prevents provider calls. Probe and advanced runs retain their existing paths.
Queue-time configuration does not define simple runs because their inputs resolve at dispatch.
This capture does not reconstruct historical definitions.

Simple and Advanced snapshots use `isSearchLocationIgnored` to clear a search-tool location when retrieval is `not-used`. Preserve the requested location in `requestedContext` and record `supportedContext.status: 'ignored'` for these answers.

An identity change (a curated competitor alias saved, a detection pass that
changes auto-detected or market names, a market pin write that claims or
releases one, or a project alias edit) while a
sweep, fill or batch ingest is recording is applied once by
`onCompetitorAliasesChanged` or `onAliasesChanged`; each writer then calls
`reconcileRunAnswerFields` after its last write (success, cancel or failure)
and rescores its own run when the identity it read (`answerIdentityFrom`,
api-routes `src/answer-identity.ts`: project names and domains, every
competitor's curated plus auto names minus blocked, learned market names) is
no longer current: the competitor fields only, or `answer_mentioned` too when
the project's own identity moved. `test/job-runner-competitor-alias-edits.test.ts`
covers each writer, including a fill a newer sweep stops and one that fails.

The recompute queue holds its pending passes in memory, so every request
also marks the project (`projects.answer_fields_recompute`: `full`, or
`competitors` unless a full pass is already owed). Only the pass that served
the project's latest request clears the mark, and only once no full pass is
still owed (a failed full pass is not paid by a later competitors-only one).
A restart that kills a pass, or the queue before it, leaves the mark, and
`onReady` requeues every marked project (`resumeAnswerFieldRecomputes` in
`server.ts`). The writer side stays in memory, a known trade-off: a writer
reconciles only when it reaches its last write, so a process that exits after
the recompute finished but before a still-recording writer reconciled leaves
the answers that writer stored afterwards scored with the older identity.
Boot recovery does not rescore those; the project's next recompute of the
same fields, or `canonry backfill answer-mentions`, does.

When a sweep finishes, the flow is: `JobRunner` → `RunCoordinator.onRunCompleted()` → `IntelligenceService.analyzeAndPersist()` then `Notifier.onRunCompleted()`. The coordinator runs intelligence first (synchronous) so insights are persisted before webhooks fire. Each subscriber is wrapped in an independent try/catch — one failing must not block the others.

A spot check (`isScopedRun`: `runs.queries` or `runs.measurement_scope` set) gets `onAnswersRecorded` and `Notifier.onRunCompleted` (a `run.completed` with no change events) and nothing derived: no intelligence, health row, sentiment wake-up or Aero. `analyzableRunPredicates` (`src/intelligence-service.ts`) and the notifier's previous-sweep lookup exclude it, so it is never a later sweep's baseline or a run in its history window.

Answer-derived competitor aliases: `RunCoordinator.onAnswersRecorded` fires for every non-probe answer-visibility run that ends `completed` or `partial` (before the incomplete-plan gate: those answers are evidence, not a conclusion). `server.ts` queues an unattended pass for it off the completion path (`scheduleCompetitorAutoAliases` over its own `createProjectPassQueue`: one pass per project at a time, a burst shares one follow-up pass, failures logged), and so does `onCompetitorAutoAliasRescan` (a competitor added on any surface, a name unblocked, a market pin write that changes the pins; never a curated alias edit, a removal, a block or a project edit). The pass reads the project's `competitorAutoAliases` mode when it starts: `off` runs nothing; `preview` (every project's default) runs `previewCompetitorAutoAliases` (api-routes) and logs `wouldAdd` / `wouldRemove`, storing nothing; `apply` hands the project to `createCompetitorAutoAliasRunner` (`src/competitor-auto-alias-runner.ts`), which runs `applyCompetitorAutoAliases` through its own per-project queue and, on a names change, the same competitor-fields recompute as a curated alias edit. `POST /competitor-auto-aliases` (`runCompetitorAutoAliasPass`) goes straight to that runner in every mode, so an explicit apply stores once whatever the mode and never races a storing post-run pass. Aero never applies: `canonry_competitors_auto_aliases_apply` is in `AERO_EXCLUDED_MCP_TOOLS`, and the project writes that can set the mode (`canonry_project_upsert`, `canonry_apply_config`) refuse an Aero call that would change it (`refuseCompetitorAutoAliasModeChange` in `src/agent/mcp-to-agent-tool.ts`). Every identity-change recompute of the stored answer fields goes through ONE per-project queue (`createAnswerFieldRecomputeQueue`, `src/answer-field-recompute.ts`): a project alias change (full: `answer_mentioned` too) and a competitor names change on any surface or by detection (competitor fields only). Passes run in chunks of 50 snapshots that yield to the event loop (`backfillProjectAnswerMentionsInChunks`, api-routes `src/snapshot-competitor-refresh.ts`), never interleave for one project, and re-read the identity (`readAnswerIdentity`, api-routes) before every chunk, starting over when it changed, so no chunk is ever written from an identity a newer change replaced. A run still recording when the identity changes rescores itself (`reconcileRunAnswerFields`, above), so the queue never needs to know about runs. The CLI backfill keeps the one-pass `backfillProjectAnswerMentions`. Provider citation structures are read through `src/stored-answer-anchors.ts` (`extractStoredAnswerAnchors`, dispatched to each provider package's `extractAnchoredSpans`), injected into api-routes as `competitorAnswerAnchors`. Stored data only: nothing resolves a URL or reads a competitor site.

Notifier sibling and citation-history reads exclude probes with `notProbeRun()`
before limiting history. The coordinator's probe callback guard cannot protect a
later ordinary run from stored probe rows. Keep the public delivery and SQLite
receipt cases in `test/notifier-fanout.test.ts` for Simple and Advanced runs.
Fanout winner, pending-sibling, location and stored-fill notification contracts
also live there through public `onRunCompleted`, actual subscriptions and delivery
receipts. `test/run-fill.test.ts` owns actual JobRunner fill execution; stored rows
in a notifier fixture prove admission and delivery only.

Health alerts are a separate path: the `doctor` schedule (`onDoctorRequested` in `server.ts`) hands each pass to `Notifier.onHealthChecked`, which sends `health.degraded` only when a check is new or worse and `health.recovered` when none fails any more; a pass that only clears or eases checks is stored and logged as `health.improved`. Checks are compared by id (their codes change with severity). A degraded alert no webhook accepted owes its triggering checks through durable pending state, separate from the last delivered clearance baseline; the next pass retries it even after a restart or when the same breach recurs. Rules, stored state, payload fields (`added`, `cleared`, and `scheduleOff` for what a person closed by turning its schedule off) and the silent-check policy: `api-routes/src/doctor/AGENTS.md` → "Scheduled health alerts". Branch-by-branch cases live in `test/health-notifications.test.ts`. Urgent problems (`health.urgent`, `health.urgent-resolved`) are tracked beside that in `doctor_health_state.urgent_notified` (and `site_liveness_state.urgent_notified_at` for the website loop) and go only to webhooks that list them; such a webhook receives no other health event (`receivesHealthEvent`). Rules: the same doc → "Urgent problems"; cases: `test/urgent-health-notifications.test.ts`.

Urgent delivery histories are persisted by notification id and destination URL
in both health-state tables' `urgent_receipts` columns. New destinations receive
open-problem catchup independently. Receivers with identical histories retain
any-accepted fanout. A general liveness delivery settles urgent debt only when
that subscribed destination accepts it; refused recovery retries under the urgent
name on the next pass.

`IntelligenceService` reads query snapshots from the DB, calls the pure analysis functions in `packages/intelligence/`, and persists insights + health snapshots. It also provides `backfill()` for reprocessing historical runs chronologically.

#### Finalizing a sweep (Critical)

A sweep that measured ends through one compare-and-set on `running`:
`finalizeRun` (from the sweep's own counts) or `finalizeBatchRun` (a run that
wrote provider batches, from the database). Only the winner writes the
status from those counts (`completed`, `partial` or `failed`), emits
`run.completed` / `activation.completed`, counts the run and calls
`onRunCompleted`, so a late or repeated attempt reports nothing. A new path
that ends a sweep from what it recorded goes through one of them; never write
that status directly.

Four other writes end a sweep or change how it ended, each with its own guard:

- Thrown: `executeRun`'s catch writes `failed` (compare-and-set on
  `queued|running`, so a finished run is never overwritten) and cancels the
  batches the sweep submitted. It reports from that execution whether or not
  its write matched (`run.completed` failed, or `run.aborted` for a setup
  abort, then `onRunCompleted`), so a stray dispatch of a run that already
  ended reports again.
- Cancelled: `POST /runs/:id/cancel` writes `cancelled` (compare-and-set on
  `queued|running`) and reports nothing itself. `handleCancelledRun` reports
  it (`run.completed` with status `cancelled`, then `onRunCompleted`).
  `executeRun` calls it when the sweep sees the cancel while executing, and
  when a run is dispatched already cancelled. Once the sweep has handed off,
  `cancelRunBatches` calls it only after winning the claim (clearing
  `pending_provider_errors`), so that path reports at most once.
  `handleCancelledRun` itself has no guard (only its `finishedAt` write is
  conditional): as with Thrown, a stray dispatch of an already-cancelled run
  reports it again, even one `cancelRunBatches` already reported.
- Restarted: `recoverStaleRuns` writes `failed` (compare-and-set on the status
  it read) and reports no `run.completed` or `onRunCompleted`. A running sweep
  with batch rows is handed to the poller instead (see below).
- Filled: `finalizeRunFill` moves a `partial` run to `completed`
  (compare-and-set on `partial`). Only that winner, unless a newer sweep
  superseded it, calls `onRunCompleted` (`fill` origin); no second
  `run.completed` is emitted.

Provider batch lifecycle (`docs/batch-mode.md`):

- `executeRun` submits each batch provider's slots (frozen
  `runs.provider_dispatch_modes` AND `adapterSupportsBatch`), grouped by frozen
  model and chunked to the request and byte limits. The `provider_batches` row
  (`submitting`) and its `provider_batch_requests` ledger (inserted in slices,
  under SQLite's variable limit) commit in one transaction BEFORE `submit`; if
  that transaction fails, nothing was sent and the slots run sync. The lines
  count as sent before `submit`, so a sweep that aborts mid-submit keeps their
  reservation. A definite refusal (nothing was created) sets the row's
  `quota_released` to its line count and moves it from `submitting` to
  `failed` (compare-and-set, so a row already cancelled with its run stays
  `cancelled`). If the sweep is still live, holding the provider's
  reservation, the lines are uncounted and those slots run sync in the same
  sweep. If it returns after the sweep aborted (whose catch settled the
  reservation and cancelled the row), the row stays `cancelled`, the lines go
  back to the day's quota and no slot is answered. Any other failure moves a
  still-`submitting` row to `unknown`, never resubmitted.
- A sweep that wrote a batch row never finalizes from its own count. It writes
  its sync errors to `runs.pending_provider_errors` (`{}` when none: the marker
  that the sweep is done), settles only its own reservation (what a batch
  carries stays reserved on the row until ingest), leaves the run `running`,
  and calls `finalizeBatchRun`. That finalizes only when the marker is set, no
  batch is `submitting|submitted|ended`, and no `executeRun` in this process
  holds the run. The marker covers a restart; the in-memory set covers the live
  race in which a batch ends before the sync providers do.
- `src/provider-batch-poller.ts` polls with a per-batch backoff, cancels at the
  deadline (then waits an hour for the batch to end), and drives
  `ingestProviderBatch`: lines map by `custom_id` → `parseTrackedQueryResponse`
  → the shared slot preparation/recording path (idempotent,
  `dispatch_mode: batch`, batch price tier). Prepare network/file evidence
  outside transactions, then commit at most 32 snapshots with their request
  outcomes in one immediate transaction. Flush earlier when the retained
  serialized raw responses, answer text and errors would exceed 1 MiB; one
  oversized answer commits alone. Recheck batch/run state and the
  ledger's current query references before writing. Report each committed
  result only after commit and yield between count- or byte-limited chunks. A broken stream flushes
  its prepared tail; cancellation discards the uncommitted tail. An individual
  answer's preparation cost still depends on its payload size.
  Unbilled lines (`errored|expired|canceled`) release their reservation under
  `quota_released`. Ingest scores answers against the project's identity at
  ingest time, as a fill does. An ended batch whose results stay unreadable is
  given up by `abandonUnreadableProviderBatch`: `cancelled`, with the counts of
  what was read and the unbilled part of that released; unread lines keep their
  reservation. A batch cancelled mid-ingest keeps its counts too.
- `onRunCancelled` calls `cancelRunBatches`: batches are cancelled at the
  provider and never ingested. A handed-off run's cancellation is reported
  there at most once (clearing the marker is the claim; a later stray
  dispatch still reports it again, see "Cancelled" above); a live sweep
  reports its own.
  A sweep that throws after submitting cancels its batches before failing the
  run, so no failed run keeps a batch working for it.
- Boot recovery exception: `submitting` rows become `unknown`, and a running run
  with batch rows is not failed. Its sync gaps get "Server restarted while run
  was in progress", the marker is set, and the poller finalizes it (on its first
  pass when nothing is outstanding, by which time `onRunCompleted` is wired).

The notification system's events are `notificationEventSchema` in
`packages/contracts/src/notification.ts`; each needs a line in
`NOTIFICATION_EVENT_DESCRIPTIONS` there and a label in the dashboard's
`NotificationsSection.tsx`, both keyed by the event type. `Notifier.computeTransitions`
compares citation and mention apart (`citation.lost` / `citation.gained` from
`readCitationState`, `mention.lost` / `mention.gained` from
`resolveSnapshotMentionObservation`), and an answer with no measured state on
a signal has no transition on it. Both sweeps are read as one answer per
query, engine and place. An answer whose engine ignored its location counts
where it was asked from (`answerPlace` in api-routes, shared with the
overview's What changed), and its transition still carries `location: null`.
A sweep of an active schema v2 plan sends
per-Property transitions instead (`readAdvancedSignalTransitions` in
api-routes, the overview's What changed rule), with `property` and `markets`;
the project-level columns describe the project's own brand, not a Property.
`sentiment.unfavorable` is not run-completion work: verdicts arrive later, so
`Notifier.dispatchSentimentAlerts` runs on its own timer
(`startSentimentAlertLoop`, `src/sentiment-alerts.ts`) over sweeps whose
automatic sentiment jobs have settled (and whose receipt the worker has fully
admitted), in sweep order, reads `SentimentService.newlyUnfavorable`
(api-routes, the `sentiment compare` matching; null while sentiment is off,
which leaves the sweep undecided), and records one `sentiment_alert_runs`
decision per sweep. It needs the server's sentiment
install reader (`sentimentInstall` on the `Notifier`); without it the pass sends
nothing. `insight.critical` and
`insight.high` fire when the intelligence engine generates critical- or
high-severity insights after a run — dispatched by `RunCoordinator` after
`IntelligenceService.analyzeAndPersist()` completes.

#### What may serve as a comparison baseline (Critical)

**Scope the history window in SQL, before the `LIMIT`.** `HISTORY_WINDOW_RUNS`
bounds ROWS; the window has to mean *N sweeps at this run's location*. Anything
scoped afterwards is scoped against a page that already dropped the rows it
needed. Both predicates live in `analyzableRunPredicates()` + the location
clause, and both were learned the hard way:

- **Kind.** Only `answer-visibility` writes `query_snapshots`; the other 14
  kinds (`ga-sync`, `traffic-sync`, `site-audit`, …) write none. Let one win
  the "previous run" slot and every detector gets an empty baseline — not a
  neutral one, a baseline in which nothing was ever cited. `detectFirstCitations`
  and `detectGains` report every currently-cited query as brand new,
  `detectRegressions` finds no prior citation to lose so real regressions vanish
  silently, and `detectPersistentGaps` breaks each query's streak on the run
  that lacks it. Worse the better an instance is configured: daily syncs +
  weekly sweeps means the row before a sweep is almost always a sync.
- **Location.** A sweep fans out to one run per configured location, so
  siblings compete for the same row budget. At 3 locations a 5-row page holds
  under 2 sweeps per location — the baseline vanishes and ALL transition
  detection goes dead. At 6+, an arm falls outside its own window and used to
  be refused outright: no insights *and no health snapshot*, so that location
  left the dashboard rather than reading as flat.

Neither is visible in a fixture-only test. A test that seeds two sweeps at one
location never puts a foreign kind or a sibling arm in the window, which is why
both survived a green suite for so long.

Three supporting rules

- **Eligibility is a property of the run, not of its recency.** Resolve the run
  being analyzed by id under `analyzableRunPredicates()`; never find it inside
  the window. Finding it there silently makes "is this analyzable?" depend on
  "is it one of the N newest rows?" — that coupling is what dropped fan-out
  arms. Anchor history strictly before the selected run in
  `(finishedAt ?? createdAt, createdAt, id)` order.
- **A planned sweep must fill its manifest.** Use `incompleteMeasurementRuns`
  once per batch and page past incomplete runs until the window is full.
  Exclude them from current analysis, baselines and severity recurrence.
  Backfill counts them as skipped. Recheck after a fill. Planless partial
  runs still supply measured observations.
- **A run with no snapshots is not a comparison point.** The kind filter drops
  sync/audit runs, but an `answer-visibility` run can still measure nothing (a
  `completed` sweep with no tracked queries at sweep time) and anchor the same
  false transitions, so the window also requires the run to have written
  snapshots. In `analyzeAndPersist()` that is a third SQL predicate
  (`exists(query_snapshots …)`) alongside kind and location — a post-LIMIT drop
  would be the same trap as location, letting enough empty rows push the last
  real sweep out of the window. `backfill()` loads the full chronology (no
  limit), so it filters with `runIdsWithSnapshots(...)` after the read; the
  comparison skips to the last run that measured either way.

All of this applies to `backfill()` as well as `analyzeAndPersist()`. Backfill
is the reanalyze path operators run to clear bad rows; without the same
predicates it rewrites exactly the insights it was invoked to remove. (Backfill
loads the full chronology rather than a window, so it needs the predicates but
not the limit reasoning.) Clearing a historical instance is `canonry backfill
insights <project>` — add `--dry-run` first to see the delta.

### Search Console reports

`google ai-performance` and `canonry_gsc_ai_performance` read the website's saved
report on Google's AI features. Offer them first: they need no more than read
access and never call Google. `google surfaces` puts months side by side, also for
News, image and video search, and `google ai-pages` does so page by page.

`google report` and `canonry_gsc_report` call Google live with full-instance
authority. Keep them outside stored-only catalogs and native Aero. A platform
`siteUrl` from `google properties` selects one report without replacing the
website or changing sync history. Preserve the scope, type, date range, nullable
position and pagination. Use `dimension=total` for Google's total. Overall
already includes generative AI where supported. `--dashboard` maps to
`view=dashboard`. Keep the server's totals, daily rows and AI shares independent
of the current page. JSONL carries the dashboard once in its header.

### Index coverage auto-refresh

`gsc-sync` also saves whole Search Console reports through `syncGscSurfaces` (`src/gsc-surface-sync.ts`): all web traffic, then every report in `GSC_STORED_SURFACES`. One request per report reads its daily totals: everything Google still keeps while the report lacks some of its past, the sync's own window otherwise, and after a long pause from ten days before the last day it has whole. Google's AI figures and all traffic of the same search types (Web, multimodal Search, Discover) are then read by page, country and device, from `GSC_AI_START_DATE` and in stretches of at most 30 days. Each stretch replaces its days, their totals included, in one transaction. `gsc_surface_coverage` keeps the days read (`covered_*`) and the part of them with pages, countries and devices (`detailed_*`), which grows on from its last day and then back from its first, so an interrupted sync leaves no hole and the next one goes on. Syncs of one project can overlap, so none touches a day it did not ask for. A day whose clicks or impressions changed is read again in full with every day after it. Until then it keeps its old figures, so a request that fails never leaves a day with only some of its new ones. A `full` sync reads all of them again. Google leaves out days without an impression, days before the site was in Search Console and days that it has yet to publish. So a day without a row counts as zero only from the first day Google showed the site, in its search figures or in any of these reports, and up to the last day it gave, or up to the last search day once the usual lag has passed. A failed report keeps its stored days, does not stop the others and does not fail the sync. An empty answer counts as failed when it would take away a day that was older than ten days when last read, because Google corrects only newer ones. A refused sign-in, a throttle or no answer at all ends these reads until the next sync, because each of the others would fail too. The AI figures of each page per month (`gsc_ai_page_months`) come last. `syncSummary.surfaceDays` counts the days of all reports, null when none could be read.

`gsc-sync` also stores the property's sitemap list (`gsc_sitemaps`, files inside each index included, up to `GSC_SITEMAP_INDEX_MAX_PER_SYNC` indexes per run) and marks it read in `sitemap_list_syncs`, as `bing-sync` does for Bing; a failure there keeps the last stored list and does not fail the sync. `GET /sitemaps` compares both with the site's own sitemaps.

`gscUrlInspections` (the index-coverage dashboard's source of truth) is populated **only** by an `inspect-sitemap` run. `gsc-sync` does not inspect URLs at all: each URL Inspection call costs ~7.1s (Google's own live-index-lookup latency plus the ~1.1s pacing its 1 req/sec soft limit needs) and one unit of a 2000/property/day quota, so inspecting inline made the sync scale with the site — measured at 240.9s of a 241.9s run for 31 URLs while the search-analytics work took 1.07s, past the dashboard's 120s poll window. `server.ts` chains a full GSC `inspect-sitemap` off the **success** of both `executeGscSync` (`gsc-sync`) and `executeBingInspectSitemap` (`bing-inspect-sitemap`, Bing's coverage sweep; the separate `bing-sync` kind carries search performance, crawl stats, sitemaps and settings, and does not chain a GSC inspection). `packages/canonry/test/gsc-sync-no-inspection.test.ts` guards the split. The chaining lives in the `onGscSyncRequested` / `onBingInspectSitemapRequested` callbacks, so it covers UI and CLI uniformly (both hit the same endpoints) and the dashboard "Refresh search data" button.

Both sitemap sweeps then run `checkSiteBlocks` (`src/discoverability.ts`, issue #357) over the pages they inspected and store on the run's rows whether the site itself blocks each one. It never fails a sweep: a signal it cannot read is null. It stops after five pages in a row the site could not serve, or ten minutes, and leaves the rest unchecked. Fetch any address a sitemap names through `fetchSiteUrl` (`src/sitemap-fetch.ts`), never plain `fetch`.

`maybeRefreshGscCoverage` (`src/coverage-refresh.ts`) owns the decision: it no-ops when GSC isn't connected for the project (so the Bing → GSC chain is silent on Bing-only projects), always skips while an `inspect-sitemap` run is `queued`/`running` (the in-flight guard, which is what collapses the GSC and Bing arms of "Refresh search data" into one sweep), and otherwise applies a spacing window sized by **who asked**. Scheduled GSC sync rows carry `trigger: scheduled`, so this classification uses the stored run trigger rather than a caller label:

| Caller | Window | Constant |
|---|---|---|
| Scheduled / chained | 1 h | `COVERAGE_REFRESH_MIN_INTERVAL_MS` |
| User-initiated (`opts.userInitiated`) | 2 min | `COVERAGE_REFRESH_MANUAL_MIN_INTERVAL_MS` |

The split exists because the original single window silently broke the dashboard's "Refresh search data" button. The 1 h figure was chosen when `gsc-sync` still inspected the top 50 pages inline, so skipping the full sweep only meant "slightly less thorough". After inline inspection was removed, `gsc-sync` inspects **nothing**, and a skipped sweep means no URL is inspected at all — index coverage becomes structurally incapable of changing. A user pressing the button 46 min after the daily scheduled refresh got a successful-looking sync and unchanged numbers, with `skip.recent` the only trace. `server.ts` classifies the caller via `runWasUserInitiated(db, runId)`, reading `runs.trigger` off the triggering run so both chain sites and both surfaces (CLI, dashboard) agree.

The chained run is `trigger: scheduled`; a refresh failure is logged, never bubbled into the triggering sync's result.

### Rate gating across runs (Critical)

`inspectUrlsPaced` takes its spacing from a gate named by `deps.rateGateKey` (`src/inspect-rate-gate.ts`). **The key must name the SHARED upstream limit, not the caller** — `bing:<digest of the account>`, `gsc:<propertyId>`. Omitting it gives the sweep a private gate that no other sweep observes.

That is not a style preference. The gate used to be a `let` inside `inspectUrlsPaced`, so it lived exactly as long as one call: every concurrent sweep got its own "1 req/sec" budget while Bing meters the **account**, which one instance shares across every connected project. Pacing a second caller can ignore is not a rate limit. For the same reason **every** request start takes a slot, including the first — exempting index 0 let each concurrent sweep fire one ungated request the moment it began.

A stopped sweep stops drawing on the gate. The sweep stops when its breaker trips, when `abortOnError` matches, or when a worker throws, as `onError` does on a cancel. Then no worker takes another URL or starts another request, a retry backoff ends at once, and each slot the sweep holds ends at once, or when the gate gets to it, so the sweeps queued behind it wait only their own spacing. A URL whose retry the stop cuts short gets no callback, so it counts as neither inspected nor failed. The requests in flight are answered and passed to the callbacks; a failure among them is counted but trips nothing again, so `abortError` stays the error that stopped the sweep. The driver settles only after that, so no callback runs after it settles. When a worker threw, the driver rejects with the first error.

**Do not stack retry layers.** `bing-inspect-sitemap` passes `maxRetries: 0` because `bingFetch` already retries: the two multiplied rather than added (5 client attempts x 4 driver attempts = 20 HTTP requests for one throttled URL), so the breaker's five-failure budget spent ~100 requests and 335 s to inspect nothing. Retry belongs to the client (see the root AGENTS.md "Third-party HTTP calls" rule); the driver owns pacing and the circuit breaker.

Bing coverage uses `abortOnError` to stop on the first account throttle that survives the client's retries, including its crawl-issue enrichment call. It resumes from stored successful inspections: never-inspected URLs first, then oldest, at most `BING_INSPECT_RUN_MAX_URLS` (20) per run, started at most nine a minute (`BING_INSPECT_SPACING_MS`), one under Bing's per-minute limit. Finishing that batch is `completed`; the pages left are the rotation's later batches, not missing work. Only a batch cut short (a failed page or an aborting throttle) is partial, and a zero-measurement run leaves coverage unchanged. `server.ts` runs both Bing kinds through `runBingJob` (`src/bing-job-lane.ts`): one job per Bing account at a time across projects (`bingAccountKey`: a sign-in whose account has no site counts as an account of its own), a waiting `bing-sync` before a waiting `bing-inspect-sitemap`, and an open throttle cooldown waited out (bounded by `BING_LANE_MAX_COOLDOWN_WAIT_MS`) before a job starts. Outcome `operationKind` distinguishes `url-coverage` from `data-refresh` and individual `url-inspection`. Coverage `counts.skipped` now means all unattempted URLs, not only cap exclusions, and `diagnostics.remainingWork` also includes failed attempts. In `bing-sync`, work units are the eight sections; deferred sections and those with nothing to ask Bing are skipped rather than failed, and rows already saved by a partial section remain in its outcome count. A run with a failed or deferred section is `partial` only when another section finished with an answer from Bing, and `failed` otherwise (`syncFinalStatus`). See `docs/bing-webmaster-setup.md` for the telemetry interpretation across releases.

**The driver logs the stop.** `inspectUrlsPaced` logs `inspect.account-paused` when `abortOnError` matches and `inspect.circuit-break` when the breaker trips. Both sweeps pass it a `log` that adds the run's ids and log no stop entry of their own. A run that then fails still logs `inspect.failed`.

`executeInspectSitemap` drives its `inspectUrl` calls through `inspectUrlsPaced` (`src/gsc-inspect-paced.ts`), which paces ~1 req/sec with jitter, retries transient rate responses with jittered exponential backoff, and trips a consecutive-failure circuit breaker. The endpoint signals per-minute quota pressure with a transient 403 (`PERMISSION_DENIED`-shaped) rather than a 429, so a 403 is treated as a soft, retryable rate signal here while genuine 401/400 stay non-retryable. One 403 is an exception: when the Search Console API is off (`disabledSearchConsoleApi`), no page can succeed, so the sweep stops at once without a retry and the run stores how to enable the API. When the breaker trips, `inspect-sitemap` fails the run, so a quota or property-access outage does not overwrite the coverage snapshot with a misleading all-not-indexed reading.

A cancel stops `inspect-sitemap` at its next request. The worker claims its queued run with `claimSyncRun` (`src/sync-claim.ts`) and rechecks it before each attempt to refresh its token (`refreshAccessToken`'s `beforeRequest`, shared with `gsc-sync` through `gscJobAccessToken`), before each sitemap file it fetches (`fetchAndParseSitemap`'s `beforeRequest`, so an index fetches no child after a cancel) and after the download, so a cancel there takes no slot on the property's shared rate gate, and in `inspectOne`, so every request, a retry included, needs a running run. Its `isRetryable` never retries `SyncRunStopped`: `isRetryableGscInspectError` reads an error without a status as a network failure, so on its own it would retry the stop with backoff. It also retries nothing once the run is no longer running (`isRunningSync`), so a 429 or 503 that lands after a cancel waits out no backoff and takes no retry slot. `onError` rechecks the run, so the stop, or a request that fails after a cancel, throws there and stops the sweep (see "Rate gating across runs"). The check in `inspectOne` comes after the request's rate slot, so the first worker to reach a request after a cancel still takes that slot, a retry whose backoff began before the cancel included. Once it stops the sweep, the other workers' slot waits and backoffs end at once. The driver rejects with that error once the requests in flight are answered. A response is saved, and the run's status and coverage snapshot are written, only in a transaction that finds the run still `running`.

### GSC sitemap submission

`src/gsc-sitemap-submission.ts`: `dedupeGscSitemapUrls` + `resolveDiscoveredGscSitemapUrls` (indexes vs all-files, 4× parallel) + `requireGscSitemapUrls` + `submitGscSitemapBatches` (50-url batches). CLI `submitGscSitemaps` and MCP `canonry_gsc_sitemaps_submit` call these. The dashboard keeps its own progress and toasts.

### Data refresh

When a combined timer and dedicated timers share a UTC occurrence, advance them together and reserve eligible `refreshKinds` in one transaction before dispatch. Older servers see only the legacy timers and cannot check receipts. An enabled dedicated timer owns its integration unless both it and the combined timer have null `integrationEnabled` (legacy GBP or Ads). Pausing or removing it restores the combined `data-refresh`. Both paths share one receipt per project and integration, keyed by the UTC due time. Keep an older pending request only if its schedule and connection revision still match. Dedicated GBP and OpenAI Ads reserve their run directly.

`RefreshQueue` holds up to three slots, each until its sync settles. Admit at most one scheduled Bing job per Bing account (`bingAccountFor`). Choose pending scheduled syncs before scheduled inspections on that account. Manual requests join the Bing lane directly, which prioritizes syncs already waiting there. A refresh's follow-up GSC coverage sweep runs outside the queue: `releaseSlot()` frees the slot, the Bing account and the receipt before it starts, and `maybeRefreshGscCoverage`'s in-flight and spacing guards bound it. A scheduled refresh whose kind has a queued or running run waits for it (`refresh.waiting`), then a scheduled sync of its kind that succeeded after it fell due serves it (`refresh.served`); otherwise it runs. A claim that meets such a run started after the queue checked sends the refresh back to wait (`integration.refresh-requeued`), even while the server stops: nothing reached a provider. So does a request that answers with such a run and claims nothing (`POST /ads/sync` returns one in flight). A manual sync never serves it, because it may have read a narrower scope (`--days`, `--only`, one provider or location). A dedicated GBP or Ads timer skips beside an active run and logs `refresh.skipped-active`. It calls `refreshIntegration` through an authenticated in-process request whose claim stays local to that request. Recheck ownership before starting another Property or leaving the Bing lane. After the listener binds, recover only current, unstarted requests. Never replay an uncertain dispatch.

GA4 and web analytics finish before replying and log `integration.refreshed`. Other endpoints log `integration.queued` with the run ID. For GA4 failures, read the exact saved run only after checking project, kind, failure status and time window. Keep the original error if the run is unavailable. The `<integration>.sync.recent-failures` doctor checks grade the run rows of Google Ads, GTM, GBP, GSC, GA and Bing (`bing-sync`). Bing `bing-inspect-sitemap` runs are not graded, and OpenAI Ads is covered only by `ads.data.recent-sync`.

### Backfill behavior

Both HTTP hosts run `packages/db/src/landing-paths.ts` for GA traffic,
referrals, acquisition, page-attributed leads and web analytics once per
`URL_PATH_NORMALIZATION_VERSION`, with independent `data_repair_completions`
records. Mark a version complete only after the whole pass succeeds without
conditional-write conflicts; interrupted/failed passes retry next startup.
The explicit backfill commands always run and never mark a project-scoped
repair as database-wide completion. Increment the contracts normalization
version when historical paths need recalculation.

The tables share one paged repair (`repairStoredPaths`) that walks the primary-key id index. A
project-scoped pass filters with unary `+project_id`: a plain project filter
makes SQLite sort that project's rows for every page.
`test/path-repair-query-plan.test.ts` pins both plans. The explicit commands
commit 128-row pages so a running server's writers can interleave. Startup
runs before the server listens, so it uses `STARTUP_REPAIR_PAGE_SIZE` (4096)
pages, which keeps the one-time pass close to single-transaction cost.

`canonry backfill answer-visibility` does more than recompute `answerMentioned`. It also reparses stored provider `raw_response` payloads for supported API providers (OpenAI, Claude, Gemini, Perplexity, Muse) and refreshes derived snapshot fields such as `citationState`, `citedDomains`, `groundingSources`, and `searchQueries`. A payload that yields neither answer text nor sources keeps the stored text, sources and competitors. Rescore mentions from the stored text and measured citations from cached links when available. An unfinished answer can still supply grounding sources without replacing stored prose.

Citation scoring uses the project domains and owned URL prefixes pinned in `runs.citation_ownership` at dispatch, including delayed batch results and fills. Never pass prefixes into mention matching, query classification, or crawl scope. Only the explicit answer-visibility backfill applies current prefixes to historical snapshots. It reads stored cited URLs and grounding links even without a provider reparser and never follows a redirect.

It writes retrieval fields in exactly one case: OpenAI rows labelled `native-auto-v1` (written by 4.139.0 through 5.19.0, which all sent a forced-search request) become `search-required-v1`, with `retrievalStatus` re-derived from the stored `apiResponse` (`correctStoredOpenAIRetrieval`, counted as `retrievalRelabeled`). NULL contracts predate the field and stay NULL; no other provider's retrieval fields are touched. Never widen this into "set every row to the adapter's current contract": a future contract change would then relabel history.

The command lives in `src/commands/backfill.ts` (historical recomputation for answer visibility fields and insights).

The snapshot rescore behind `canonry backfill answer-mentions`, the alias hooks and `reconcileRunAnswerFields`, `backfillProjectAnswerMentions` (and its chunked form `backfillProjectAnswerMentionsInChunks`), lives in `@canonry/canonry-api-routes` (`src/snapshot-competitor-refresh.ts`) so Cloud can run it too; `src/commands/backfill.ts` re-exports it. `src/citation-utils.ts` keeps only the citation helpers; the competitor matchers `computeCompetitorOverlap` and `extractRecommendedCompetitors` are in contracts (`competitor-matching.ts`).

### Stored-traffic reclassification

`src/traffic-reclassify.ts` re-files stored traffic under today's
classification rules. `canonry serve` runs it 30 s after startup whenever
`trafficClassificationFingerprint()` differs from the stored one, and records
the fingerprint only after a full pass; `canonry backfill traffic-classification`
runs it on demand and records nothing. apps/api never runs it.

- Never move rows under a bot id this binary has no rule for: a newer release
  wrote them.
- The automatic pass never makes a change that would leave verified hits
  claimed (stored traffic keeps no IP to check again): it counts the change in
  `crawlers.heldVerified` and logs `traffic-reclassify.verified-moves-held`.
  Only the backfill passes `allowVerificationLoss`; its dry run reports those
  changes as `crawlers.unverifiedHits`.
- Only the automatic pass marks every source holding browser-agent hours when
  the browser-agent request rules differ from those recorded in its state.
- A dry run takes no write lock and reports exactly what a write run does. Every
  paged read stays on the rowid range with unary `+project_id`, as the path
  repairs do; `test/traffic-reclassify-query-plan.test.ts` pins the plans.
- Rollbacks it cannot see. A rollback to a release older than the pass
  (7.84.0), or one too brief or interrupted for its own pass to complete,
  leaves the newer fingerprint stored, so the roll-forward skips the pass:
  run `canonry backfill traffic-classification`. Ingest during the newer
  version's 30 s start delay can replace a misfiled hour's sampled user agent
  with today's, which hides that hour from every pass; only a traffic backfill
  from the source's logs (`canonry traffic backfill`, Cloud Run and Vercel)
  recounts it.

### Server and SPA serving

- Shared-password and API-key browser sessions persist token digests in `dashboardSessions`, retain their fixed twelve-hour expiry, and resolve the bound key's current authority on every request. Each session binds the key's current hash; password sign-ins also bind a digest of the configured password hash. Startup removes outdated password sessions and sessions without credential bindings. Key rotation and revocation writers delete bound sessions in their transaction, so bootstrap restoration cannot revive them. Logout deletes the row; restart must not extend expiry. Named-account cookies use `userSessions` and renew whenever their stored session renews.
- First-run `POST /session/setup` sets a standing credential for the default `*` key (`config.apiKey`), so it is root. It accepts only the exact default key as `Bearer` (digest compared in constant time; any other key, narrow or `*`, is refused), or a direct local request (`isDirectLocalRequest`: HTTP/1.1, loopback socket peer, no forwarding or proxy header, loopback `Host`) on a loopback bind whose config names no other way in (`configuresExternalAccess`: no non-loopback `apiUrl` / `publicUrl`, no base path, no `CANONRY_TRUST_PROXY`). HTTP/1.1 is required because nginx talks HTTP/1.0 upstream by default, and a bare `proxy_pass http://127.0.0.1:4100;` also sets a loopback `Host` and adds no forwarding header. `Host` is chosen by the client, and a proxy or TCP forwarder on the same host that speaks HTTP/1.1 and adds no forwarding header (nginx with `proxy_http_version 1.1` and no `X-Forwarded-For`, HAProxy without `option forwardfor`, `ssh -R`, `socat`) makes a remote request look direct, so the request checks can only refuse: keyless setup trusts every process that can open a loopback connection. Never gate it on the bind address alone or on `request.ip`/`request.hostname`, which `CANONRY_TRUST_PROXY` rewrites. While the default key's row is revoked or missing, only a caller the gate would otherwise admit (one presenting the configured `apiKey`, or a keyless direct local request) gets the `AUTH_INVALID` bootstrap hint; every other caller gets `401 AUTH_REQUIRED`. The gate runs before authentication and before the one-time check, so any other answer would reveal the key's state. It validates the default key before writing, then writes the `dashboard-password.created` audit row, the session, and config.yaml (last) in one transaction, so a failure leaves no password behind. Cover changes in `test/session-setup-authority.test.ts`, `test/session-setup-loopback.test.ts` and `test/session-setup-other-access.test.ts`.
- `POST /session/local` signs in without a password while none is set, under exactly the keyless rule above (`opensWithoutPassword`), and `GET /session` answers `localAccess: true` to the same requests only. Every other caller gets `401 AUTH_REQUIRED`; an admitted one also needs the dashboard's own `Origin` (`403 FORBIDDEN`). An embed never opens this way. Never widen it: a proxied, non-loopback or externally configured server must keep asking for the root key and a password. Setting a password ends these sessions. Cover changes in `test/session-local-access.test.ts`.
- `dashboardPasswordHash` has one owner, `config.yaml`. `saveConfigPatch` keeps what a readable `config.yaml` holds, including its absence, because every server caller passes its startup snapshot (a missing, empty, or unparseable file says nothing, so the patch's hash stands); only `/session/setup` adds a hash, through `setDashboardPasswordHash`, and never over a saved one. `canonry dashboard reset-password` (`clearDashboardPassword`, `src/commands/dashboard.ts`) removes it from the file without calling the server, which keeps the old password until it restarts. The first start that finds a created password gone writes one `dashboard-password.cleared` audit row (`actor: system`). The command is local only, with no API route and no MCP tool, because it must work when the operator cannot sign in. Cover changes in `test/dashboard-password-reset.test.ts` and `test/session-setup-authority.test.ts`.
- `createServer` writes config only to the file its config came from (`configPath`, defaulting to the file `loadConfig()` read; `canonry serve` passes it), through its local `persistConfigPatch`. A config built in memory (tests, local dashboards) keeps its changes in memory. Install-wide state in the default `config.yaml` (telemetry setting, first-sweep notice, install ID) changes only from a server running from that file: otherwise `PUT /telemetry` answers 501 and `holdAnonymousIdWrites` stops telemetry saving an install ID. Never call `saveConfigPatch` or `saveConfig` directly in server code: they write `getConfigPath()`, the operator's file. Cover changes in `test/server-config-persistence.test.ts`.
- Save a provider connection with `saveConnections(section, change)` in `server.ts`. It changes a copy, writes only that section to the file and then updates the running config, so a failed write leaves the previous credential live. `persistConfigPatch(opts.config)` never removes a section, because the merge keeps the saved one: a disconnected last credential would be active again after a restart.
- `server.ts` checks request Host names against loopback, valid IP literals, the bind hostname, and the configured `apiUrl` / `publicUrl` hostnames. A wildcard bind does not allow arbitrary DNS names; reverse proxies use `publicUrl` for their external hostname. Keep IPv6 normalization consistent and cover admission through real `createServer` requests in `test/server-host-validation.test.ts`.
- `assets/`: `server.ts` default `assetsDir` is this dir; `createServer({assetsDir: '/tmp/my-dist'})` override lets tests/custom builds point elsewhere without forking the package.
- `src/server.ts`: `createServer` opts take an optional `assetsDir` override (default = bundled `assets/`) so integration tests can point at a temp `index.html`.
- The SPA document's embed config and headers are covered in "Embed mode (#716)".
- `dashboard.showFeedback` defaults to true. `CANONRY_DASHBOARD_SHOW_FEEDBACK` overrides YAML, and `serve`/`start --hide-feedback` overrides both. Inject only the opt-out into the dashboard document. The dashboard has no feedback form, so the setting only stops it pointing to feedback (the What's new note); feedback goes through `canonry feedback` and `canonry_feedback`, whose authority belongs to the API.
- `dashboard.showLocalAgentSetup` is a deployment presentation setting, defaulting to true. `CANONRY_DASHBOARD_SHOW_LOCAL_AGENT_SETUP` overrides YAML; inject only false into the SPA config. Never infer it from public URL, hosted readiness, or user role, or use it to gate CLI/API/MCP authority. `showResourceLinks` also gates the Agent Setup page's repository documentation links. See `docs/deployment.md`.
- `dashboard.brandMark` (`mascot` default, `icon` for client deployments) is the same kind of presentation setting. `CANONRY_DASHBOARD_BRAND_MARK` overrides YAML, and unrecognized values fall back. Inject only `icon` into the SPA config, and only then point the document's tab icons at the `canonry-icon*` files in `apps/web/public` (`withIconMarkLinks`). Never infer it from public URL, hosted readiness, or user role.

### Provider registration

Connection lifecycle: `settings provider-info <name>` reads saved configuration,
inheritance and project impact; `settings provider` supports explicit reset flags
and `--if-revision`. `settings disconnect-provider` previews by default and only
removes the saved connection with `--confirm`; `--if-impact-revision` binds the
operation to a reviewed impact. CLI JSON uses the exact API DTO. SDK methods
`getProviderSettings` / `disconnectProvider` and setup MCP tools share the routes.
Native Aero excludes provider mutations. Host-managed credentials remain read-only.

`provider-answer-services` adapters are spread once into `API_ADAPTERS`; their descriptors feed the settings catalog (`ANSWER_SERVICE_CATALOG`) and env bootstrap (`getAnswerServiceEnv`). `ProviderRegistry.get` resolves any route family through the connection's `forRoute`, `getForProject([])` and snapshot defaults admit implicit-eligible engines only, and gates and quotas key on `adapterConnectionName`. Research and snapshots keep an `IncompleteAnswerError`'s evidence on the failed row; generation roles require `canGenerateText`. Telemetry reports connections only (`telemetryConnectionName`).
`provider-openrouter` registers one key connection named `openrouter`. Projects select pinned model routes (`openrouter:publisher/model`); the bare connection is never swept automatically. `ProviderRegistry.get` resolves each route to its own adapter identity with the shared connection config. Gate and daily-quota keys use `providerConnectionName`, while snapshots, execution manifests, filters and analytics retain the route name. The adapter requests search internally, extracts source annotations, and preserves requested versus served model IDs. Both Simple and Advanced sweeps capture routed citation URLs and record requested locations as ignored. See `docs/providers/openrouter.md`.

`src/provider-reload-batch-guard.ts` refuses changes other than quota while a batch still needs its registration. It checks pending database batches and `JobRunner.getExecutingBatchRegistrations()`, which retains captured base registrations before submission starts and until both the sweep and late submissions settle. Cancellation loops capture every registration before their first await.

`src/provider-runtime-config.ts` builds the complete API and CDP registration set for startup and explicit provider reloads, using the shared eligibility rules in `src/provider-registration.ts` and `resolveProviderQuotaPolicy` (each saved limit wins; a limit a partial or missing `quota:` block leaves out takes the default). Settings writes register through the same resolver. A config the server boots with must reload to the same registrations, so never add a reload-only check: reload refuses only what `loadConfig` refuses, and that refusal preserves the running registry. `server.ts` captures its config path and database identity at startup as resolved directory plus file name, because the atomic config write replaces a symlinked config.yaml; reload identity arguments must match them, and a mismatch is `VALIDATION_ERROR` with `details.reason: install-identity-mismatch` (`ProviderReloadErrorReasons`). Only provider and CDP settings reload; listener, authentication, sessions and database settings keep their startup values. Existing runs retain captured provider configs. `ProviderRegistry` updates shared execution gates without resetting active slots or dispatch history. Projects reference providers by name.

`src/provider-settings.ts` owns saved connection metadata, explicit resets and disconnects. It rereads the captured config file before a revision-guarded write, checks pending batches, persists an exact targeted provider replacement through `saveConfigPatch`, and then replaces runtime registrations. Omission is never deletion: model, endpoint and quota resets remove saved overrides; disconnect also removes legacy Gemini credential fields. Credentials stay in config.yaml, URL private fields stay out of metadata and audit, and projects, contexts and history remain untouched. Host-managed credentials and read-only configuration determine the returned mutation capabilities; browser setup keeps its existing CDP controls.

`src/commands/bootstrap.ts` merges each env provider into its saved entry: env credentials replace the saved credential set as a unit (Gemini: `apiKey`, `vertexProject`, `vertexRegion`, `vertexCredentials`; `local`: `baseUrl`, `apiKey`; others: `apiKey`), env-set fields win, and other saved fields stay. `getBootstrapEnv` leaves an unset model and every quota undefined; `withBootstrapProviderDefaults` fills only the gaps of a new entry, for `init` too. Bootstrap asks a loopback server to reload only when the saved providers changed. A 401/403, an identity mismatch, a missing route (404/405) or a 501 is `serverReload.status: not-matching` with exit 0; only other reload errors are `failed`.

`src/provider-batch-config.ts` owns batch dispatch configuration (`docs/batch-mode.md`). `loadConfig` validates `providers.<name>.batch` / `.pricing` with the contracts schemas and refuses a malformed block. `providerConfigFromEntry` builds every registered `ProviderConfig`, carrying both blocks, and is used by boot and the provider-update path, so a dashboard key rotation keeps them. `batchEligibleProviderNames` (adapter capability AND `batch.enabled`) is the one rule behind `getBatchEligibleProviderNames`. `server.ts` passes it to the API routes and the scheduler. Boot logs `provider.batch.unsupported` once per provider whose config enables batch but whose adapter has none. Log a provider name as `provider`: it is the key the durable log store keeps as `context.provider`. `canonry run --dispatch-mode` and `canonry project create|update --dispatch-mode provider=sync|batch` / `--clear-dispatch-mode` are the CLI surfaces. `run show` prints batch state lines and the usage table from the run detail, and `--format json` prints the response verbatim.

### Health endpoint

`mcp.status` reports transport registration. Optional `mcp.hosted` reports the configured HTTPS connector URL only when the public URL, OAuth routes and named accounts are ready; it never claims client authorization or external reachability. The same host callback supplies `/status` for CLI/MCP parity. Keep health free of DNS/provider probes or MCP session creation. Browser OAuth authorization follows the instance base path so named-account cookies retain their tenant scope; legacy root authorization URLs redirect with method/query preserved.

`GET /health` (also served at `<basePath>health`) exposes `basePath` for auto-discovery and identifies the build and the deployment it is running as:
```json
{
  "status": "ok",
  "service": "canonry",
  "version": "4.193.0",
  "commit": "eed745d5c1f0a4b6e2d8c9a7b3f1e0d2c4b6a8f0",
  "instance": { "name": "acme-demo", "role": "client-demo" },
  "basePath": "/canonry"
}
```
Every field after `version` is optional and is omitted rather than nulled, so consumers key on presence. Adding fields here is fine; renaming or removing one is a breaking change (see root `AGENTS.md` → "API Surface and Stability").

- Canonry's own Google sign-in goes through a service that holds the app's secret (`src/google-sign-in-service.ts`, served by `apps/connect`). `CANONRY_GOOGLE_SIGN_IN_SERVICE` takes `off`, or an `http://localhost` address to test the service. It offers Search Console and Analytics. `CANONRY_GOOGLE_SIGN_IN_PREVIEW` adds a source that Google has not approved yet, for a test build only, and the service must have it turned on too.
- `commit`: the git sha the bundle was built from. `packages/canonry/tsup.config.ts` stamps it at build time from `git rev-parse HEAD` (`packages/canonry/scripts/build-commit.ts`). A build without git omits the stamp and the server falls back to the `CANONRY_COMMIT` env var at runtime; unset as well means the field is omitted.
- `instance`: read at boot from `CANONRY_INSTANCE` (`name`) and `CANONRY_INSTANCE_ROLE` (`role`). Omitted entirely when `CANONRY_INSTANCE` is unset; `role` is dropped when its var is unset. Role is free text, but use the convention so fleet tooling can group on it: `internal` (our own engines), `client-demo` (a prospect's demo tenant), `client-trial` (a client on trial), `preview` (a branch or PR preview).
- `basePath`: omitted when not configured.
- `updateAvailable`: `{ current, latest, url, upgradeCommand, installMethod }` (`installMethod` is `npm`, `homebrew`, or `docker`, detected from `CANONRY_INSTALL_METHOD`, a Homebrew `Cellar/canonry/` path, or a container marker; `upgradeCommand` and `url` come from fixed contracts helpers, never free text) when a newer `@canonry/canonry` is on npm (`packages/canonry/src/update-check.ts`); omitted otherwise, or when the check is opted out.

### Embed mode (#716)

`canonry serve --embed` (and `canonry start --embed`, which forwards the flags) is an opt-in, read-only, chromeless render guarded by `Content-Security-Policy: frame-ancestors`. The server-side details from `src/embed.ts` and `src/server.ts` are below. Two constraints are easy to miss:
- Cross-origin embeds cannot use the SameSite=Lax session cookie (it is not sent in a cross-site iframe). v1 supports a same-origin embed (cookie flows) OR a self-hosted build with a read-only VITE_API_KEY (client-visible).
- Embed mode is not an `/api/v1` operation, so it has no MCP tool (same precedent as `--base-path`).

`src/embed.ts`:

- `resolveEmbedConfig(env, config)` resolves embed mode (#716) from `CANONRY_EMBED` / `CANONRY_EMBED_ORIGINS` / `CANONRY_EMBED_VIEWS` / `CANONRY_EMBED_PROJECT_TABS` layered over config.yaml `embed:` (env over config, mirroring basePath).
- Delegates origin normalization + the `frame-ancestors` value + the client block to the pure helpers in `@canonry/canonry-contracts` (`normalizeFrameOrigin` / `parseOriginList` / `frameAncestorsHeaderValue` / `buildEmbedClientConfig`).
- `enabled` is decoupled from origins so `--embed` without origins fails closed; an empty views/projectTabs list collapses to `undefined` (= all).
- `projectTabs` is the project-page TAB allowlist (overview/agent-readiness/search-console/activity/backlinks/...) the embedded dashboard renders — finer than `views`, which only gates whole top-level routes. The renamed `technical-aeo` key is still accepted and read as `agent-readiness`.
- Serve/start flags: `--embed`, `--embed-allow-origin <origin>…`, `--embed-view <view>…`, `--embed-project-tab <tab>…` (in `cli-commands/system.ts` → env via `applyServerEnv`; `start` forwards them through `buildServeForwardArgs` in `commands/daemon.ts`).

`src/server.ts`:

- Read-only embed mode (#716): resolves `resolveEmbedConfig(process.env, config)` at boot; when enabled, `injectConfig` appends an `embed` block to `window.__CANONRY_CONFIG__` and the single `sendSpaDocument` chokepoint (used by `serveIndex` AND the deep-link `setNotFoundHandler` fallback) emits `Content-Security-Policy: frame-ancestors …` (fail-closed to `'none'`).
- The `embed.projectTabs` value may be overridden PER REQUEST by the `X-Canonry-Embed-Tabs` header (`embedClientConfigForRequest` in contracts): the Embed v2 `/e` proxy sets it per dashboard from `embed_dashboards`, and the end client cannot reach the loopback engine to set it (presentational only; the API key scope is the data boundary). Absent header = the boot-wide config.
- When embed is off, the injected config + headers are byte-for-byte unchanged.

### Agent Readiness

Agent Readiness is the one product name for the site crawl and page audit (scan, map, pages, score, findings). Older names survive only as deprecated aliases (below) and as stable machine names that keep their spelling: the `site-audit` run kind, `SiteAudit*` / `SiteCrawl*` / `SiteHealth*` DTOs, JSONL `kind` values such as `site-health-issue` and `technical-aeo-crawl-pages-header`, the trends surface `site-health`, the Aero view token `view: 'site-health'`, `siteAuditMaxPages`, telemetry names, and internal identifiers like `TECHNICAL_AEO_CLI_COMMANDS` and `getTechnicalAeoScore`. Human-facing copy says Agent Readiness ("Agent Readiness audit scan", "Agent Readiness score").

`src/cli-commands/technical-aeo.ts` registers the canonical `canonry agent-readiness` family: `score`, `page-scores`, `trend`, `run`, `progress`, `overview`, `pages`, `page-audit`, `issues`, `issue-pages`, `structure`, `links`, `neighbors`, `dead-links`, `subgraph`, `path` and `changes`. `DEPRECATED_AGENT_READINESS_CLI_ALIASES` in the same file keeps every old name working as a deprecated alias: the whole `technical-aeo` family (`technical-aeo pages` is `page-scores`, `crawl` is `overview`, `crawl-pages` is `pages`, `links neighbors` is `neighbors`) and the `site-health` reads (`site-health overview|pages|page-audit|issues|issue-pages|structure|links|neighbors|dead-links|subgraph|path|changes`). An alias spreads the canonical spec, so it runs the same handler with the same option table, access, output, JSON and exit codes; only its usage line and the `command` in a usage error name the spelling the caller typed. `CliCommandSpec.deprecatedAliasOf` drives help: command `--help` prints the canonical command, group help names each replacement, and the catalog files the `technical-aeo` and `site-health` roots in the `Deprecated aliases` section (`CLI_ROOT_SUMMARIES`; the catalog DTO itself is unchanged). The aliases print no runtime notice, so their stdout and stderr stay identical. Remove them only in a future major version. Output that names a command (hints, next steps, errors) names the canonical `agent-readiness` command; `ApiClient` calls the canonical `/agent-readiness` operations through the `…AgentReadiness…` SDK functions, never the deprecated `/technical-aeo` twins.

`src/scheduler.ts`: a scheduled `site-audit` resolves its page budget and sites with `normalizeSiteAuditRunRequest(checks, project.siteAuditMaxPages, savedSites)` (the project's saved budget, else the full site; its saved `siteAuditDomains`, less any domain it no longer owns), records that identity on the run, then calls `onSiteAuditRequested`; it skips when a site-audit run is already queued or running.

`src/execute-site-audit.ts` — `executeSiteAudit` runs `@canonry/agent-readiness`'s `runSiteCrawl`:

- Events update an attempt graph with idempotent receipts. Terminal runs keep immutable complete or partial snapshots. Default reads select the latest UTC scan date, preferring complete scans newest first, and among incomplete scans the largest page sample, then the newest; `runSelection` exposes same-date ambiguity. Crawl summary/pages accept an exact UTC `date` instead of `runId`; dated no-data reads expose bounded `availableScanDates` with full distinct-date totals and matching month/day candidates, without substituting dates; `inventorySummary` carries whole-snapshot eligibility and disjoint exclusion reasons, while page `healthReasonCounts` belongs to the filtered list; only the `changes` diff is limited to complete snapshots.
- Stored issue evidence uses the nullable `issueEvidence` envelope (`schemaVersion: 1.0`, `groupIdentityVersion: duplicate-metadata-v1`, and `siteIssues` with nullable stable keys, codes, messages and affected URLs). Missing cross-page results remain unavailable; an emitted empty array is measured empty. Duplicate groups survive regardless of score. Keys derive from the full exact metadata and code, never shortened messages; unknown identity stays null.
- The page budget is the one the run creator resolved through `normalizeSiteAuditRunRequest`: the request's, else the project's saved `siteAuditMaxPages`, else the full site (`SITE_AUDIT_DEFAULT_PAGE_LIMIT` = the 50,000 hard limit), for manual and scheduled scans alike; onboarding sends its own 100. An unset edge budget is left unset so the engine derives it from the resolved page count (floored at 100,000), and an explicit one is a ceiling that replaces the derivation. Hard limits are 50,000 pages and 1,000,000 edges.
- `includeGeo` defaults off; `includeAgentSkills` defaults on and can be explicitly disabled (`--no-agent-skills` in the CLI). Both are forwarded to the engine and retained in the published crawl's `effectiveOptions`. Lighthouse is not exposed. Both are request identity, shared by Simple and Advanced projects through the same project-level scan.
- The engine (>= 7.1.0) derives `maxFetches`/`maxDurationMs`/`maxBytes`/`maxEdges` from the page budget natively and honours explicit values exactly, so this file passes ONLY `maxPages`/`maxEdges` (the operator-facing limits) and never a fetch-side budget — setting one would pin it and fight the derivation.
- The engine also makes the dead-link split itself (6.0.0+): `deadLinks.findings` always carry a real 4xx/5xx status and `deadLinks.unverified` carries the targets the crawl could not check (timeout, reset socket, throttled 429), and ONLY findings are written to `site_crawl_findings` — every reader of that table renders a row as a broken link, and a crawl timeout is not evidence of one.
- `deadLinkCheckedCount` excludes unfetchable targets for the same reason — a URL that never answered was attempted, not checked.
- URL versions are not scored. A fetched HTML page whose address carries parameters and whose canonical names the same path on the same host (contract `siteCrawlUrlVersionOf`) is a copy of that page: `persistPage` stores `url_version_of`, `audit_state = url-version`, no score and no factor evidence. The site score is recomputed over pages with the engine's formula (rounded mean page score), because `crawlSummary.auditRollup` counts every audited address; `computeFactorAverages`, the legacy cross-cutting issues, `site_audit_pages` and issue evidence read the same page set. Only the site's own canonical decides it: a parameter page without one stays a page. The crawl runs with `skipUrlVersionsAfter: 3` (engine 7.5.0): once 3 copies of a parameter pattern are proven, the engine stops fetching that pattern, and `summary.urlVersions.skipped` is stored on the attempt as `url_versions_skipped` (migration 198). Those copies have no page rows; `inventorySummary.urlVersionsNotFetched` reads the attempt column, and the dashboard shows `urlVersions + urlVersionsNotFetched`.
- More than one site (engine 8.2.0+): each owned domain in the run's `sites` is resolved through the same public-target gate and redirect rules as the main root (`resolveSiteAuditRootUrl`) and passed as `additionalRoots`. A site that cannot be resolved is recorded with its reason and skipped; it never fails the main scan. `persistPage` writes `site` = the page's bare host, or NULL on the main domain (which is what every older row holds, so reads filter the main domain with `site IS NULL`). At publish, `siteRollups` writes the snapshot's `sites`: main domain first, then the asked sites in order, each with its stored page rows (media never stored), eligible and scored pages, and its score by the headline formula (rounded mean page score) over its own pages. `effectiveOptions.sites` keeps the asked hosts.
- Advanced projects pass their Properties to the engine (8.1.0+) as `entityRegistry`, built by `src/site-audit-entity-registry.ts` from the ACTIVE v2 plan: each Target's label, aliases and identity aliases, and its URL matchers as host + path prefix (`host` = the whole host, `exact` = that page and the pages under it). The engine then reports `names-another-entity` on a page that belongs to one Property when its FAQ, title or H1 names another, with up to 25 `evidence` entries (field, FAQ question, Property key and name, snippet). Scores do not change. The plan revision used is stored in the snapshot's `effectiveOptions.entityPlanRevision` (null when no registry). Simple projects, v1 plans and plans with no Targets get no registry, and a plan that cannot be read is logged (`entity-registry.unavailable`) and never stops the scan. The registry is not request identity: a scan uses the plan active when it starts.

`src/site-audit-factors.ts` — `computeFactorAverages`, the site factor rollup the executor publishes and the demo seed reuses (one implementation, so the example scorecard is computed, not copied):

- Summary status preserves the worst observed page band (`factorStatusFromDistribution`): any failing page means `fail`, otherwise any partial page means `partial`. The mean score and the passing/partial/failing counts remain separate. Historical API reads normalize previously stored mean-based labels too.
- A factor's `weight` is RELATIVE (the sixteen core weights sum to 111), so it is never shown with a percent sign. The percentage is `sharePct`, which the engine records per page; `toPageFactor` in the executor carries it onto every stored factor.
- The site `sharePct` is the mean of a factor's page shares over the audited pages, 0 on a page where it did not apply, apportioned to tenths by `roundPreservingTotal` so the rollup adds up to exactly 100. If any audited page recorded no share, every site share is `null`; nothing is derived from `weight`.
- Display it with `formatPercent(sharePct, 'percent')` (dashboard, `agent-readiness score`, `agent-readiness page-audit`); a `null` share shows a dash in a table and no share line in prose.

`src/site-crawl-retention.ts`: after a scan's alerts, `server.ts` calls `removeOldCrawlLinks`, which removes the links and map of a project's older scans. The newest five scans, the newest two finished ones and the default one keep theirs. Pages, scores, link counts and findings of every scan stay. A cleaned scan carries `site_crawl_snapshots.links_removed_at`, and every read of links must check it (`linkScopeFor` in `api-routes/src/technical-aeo.ts`), so removed links never read as none found.

`src/site-crawl-template-links.ts` — template-link classification:

- `classifySiteCrawlTemplateLinks` marks nav, header, and footer links once per attempt, after the crawl and BEFORE graph layout (which excludes them from the physics).
- DOM placement (`placement_*_occurrences`, from the crawler's landmark ruleset) decides every link the page answered for: any content occurrence makes the link editorial, navigation with no content occurrence makes it chrome.
- Ubiquity is the FALLBACK for links the page said nothing about and for pre-4.7.0 scans that recorded no placement; it is a whole-crawl fact, so it cannot be decided per event.
- Links stream in bounded batches; the derivation is the contract's `classifyTemplateLinkEdge`, shared with the tests.
- The result reports which rules ran (`applied-placement`, `applied-placement-with-ubiquity`, `applied-placement-partial`, or `applied`), which the snapshot records beside `link_placement_ruleset_version`. With no placement and fewer than 15 fetched pages it marks nothing and returns `unavailable-too-few-pages`.
- It writes a STRICT BOOLEAN `is_template` in every case: a link no rule could measure is a real `false` graded `unmeasured`, never a NULL, so the layout input, the graph sample, both link filters, the totals, the map legend, and the inspector tiles all keep ONE definition of a content link. NULL is reserved for rows that predate classification.
- The whole-scan state comes from a shared tally (`observeTemplateLinkDetection`) that both this pass and the one-shot classifier fold into, and `applied-placement-partial` is scoped to ANCHOR edges so a redirect cannot report that a well-marked-up site is missing landmarks.

`src/commands/technical-aeo.ts`: dead-link analysis requires `--check-dead-links`. The dead-link renderers print `unverified` as "could not be checked" and never fold it into `found`: those are different claims and only the first may reach a client.

`agent-readiness run --wait` prints the exact run’s status, stored diagnostics and errored-page count when present. For a completed or partial run without a zero-score diagnostic, human output previews up to three stored issue groups for that run, with affected-page counts and available issue-specific guidance for an example page. Keep measured zero, partial coverage, unavailable evidence and a failed findings read distinct. The run receipt and its pinned follow-up commands remain available if the findings read fails. Machine output and non-waiting runs skip the preview.

`agent-readiness issues` and `agent-readiness issue-pages --issue-id` (deprecated names: `site-health …`, `technical-aeo …`) read stored finding groups and affected URLs through typed `ApiClient` methods. They never initiate crawls. Preserve run/attempt/date, finding coverage, nullable totals, and cursors in JSON and each JSONL record; even empty JSONL emits a metadata header. Pin the returned run ID when paging or drilling down. Missing or partial evidence is not a clean audit, and dispositions never grant edit authority. Critical defects retain severity and issue-specific guidance; `recommendationsScope` distinguishes this from broader factor recommendations.

### Advanced Measurement commands

`src/commands/measurement-plan.ts` — Advanced Measurement plan commands: `measurement-plan show` / `versions` / `publish` / `retire` / `discover` / `report`, plus the two per-Property reads:

- `measurement-plan property <project> --target-key <key>` (one Property out of `GET /measurement-overview?scope=property`, rendering mention/citation coverage and the per-answer-engine split; non-brand unless `--query-class` names another, and the heading says when `all` pooled both classes)
- `measurement-plan property-evidence <project> --target-key <key>` (cursor-paged `GET /measurement-property-evidence`):
  - `--shape answers` switches a row from one cited URL to one measured ANSWER with its cited URLs nested and both signals on the row — the only shape that shows the answers a Property was not cited in
  - `--shape other-queries` lists answers to queries NOT assigned to the Property that cited its own pages, one row per answer and assignment class (`assignedTargetKeys` names who the query was asked for). They are outside the Property's rates and must never be added to them
  - `--format jsonl` streams one row per line in any shape, under a header line carrying the shape, the measurement state and the cursor, and an unknown mention prints `not measured` rather than `no`
- The per-Property reads share `--query-class` / `--provider` / `--location` / `--run-id`, and both render an unavailable metric as `not measured (<reason>)` — never a percentage, so an unmeasured class can't read as a measured zero. `--format json` is the endpoint response verbatim.
- `measurement-plan advanced <project> <operation> [<json|->]` is the compact typed-JSON bridge for the remaining v2 reads/writes; its paged/list reads stream a metadata header and records with `--format jsonl`.

Registered via `src/cli-commands/measurement-plan.ts`.

### Visibility stats and exports

`src/commands/visibility-stats.ts`:

- `visibility-stats <project>` — aggregated per-query mention/citation rates with sample size (`--since`/`--until`/`--month <YYYY-MM>`/`--last-runs`/`--by-provider`/`--share-of-voice`); `--share-of-voice` adds pooled project-vs-competitor share of voice to the envelope; collection command → jsonl streams one record per query.
- Also `visibility-compare <project> --from <YYYY-MM> --to <YYYY-MM>` (`showVisibilityCompare`) — month-over-month AEO comparison rendered as the statistician-panel table (share-of-voice-led with `*` drift-robust marker, then the non-brand and branded rates, then the two pooled rates labelled `branded and non-brand pooled` with a footnote; each cell `point [ci-lo, ci-hi]`, within-noise/moved verdict, basket + low-sweep caveat + model-change note; JSON keeps the API's order); object command, `--format json` (jsonl degrades to json).
- Monthly class rates have distinct branded/non-brand metric keys. `--scope`, `--scope-key`, `--market-key`, `--provider`, and `--location` map to the same REST/MCP selection. Print the Advanced `classComparison` cohort separately from the preserved legacy project basket, and print the selection whenever one is set; JSON retains the complete API response. A bad selector is a usage error (exit 1).
- `--by topic` (`groupBy=topic`) prints one row per query topic plus Unassigned, with per-engine lines, in one query class (`--query-class`, non-brand by default) and says which class and that membership is current; jsonl then streams the topic rows (with `project`, `runCount`, `membership`, `queryClass`). `--by provider` is `--by-provider`; combining `--by-provider` with `--by topic` is a usage error. `--topic <name|id|Unassigned>` narrows every figure to one topic's current queries.
- Delegates to `ApiClient.getVisibilityStats` / `getVisibilityCompare`. Registered via `src/cli-commands/visibility-stats.ts`.

### Query topics

`src/commands/topics.ts`: `topics list|create|rename|update|delete|assign|unassign` over `GET/POST /projects/:name/topics`, `PATCH`/`DELETE /projects/:name/topics/:topic` and `PUT /projects/:name/topic-assignments` (`ApiClient.listQueryTopics`, `createQueryTopic`, `updateQueryTopic`, `deleteQueryTopic`, `setQueryTopicAssignments`). A topic argument is its name (case and spacing ignored) or id. `assign` moves a query out of its current topic; `unassign` sends `topic: null`. `topics list` is a collection: jsonl streams one record per topic, then one for Unassigned. Writes print the API's JSON with `--format json`. MCP twins: `canonry_topics_list` (read) and `canonry_topics_create`, `canonry_topics_update`, `canonry_topics_delete`, `canonry_topics_assign` (writes). Registered via `src/cli-commands/topics.ts`.

### Trend figures

`src/commands/trends.ts`: `trends <project> --surface index-coverage|site-health|backlinks [--window 7d|30d|90d|all | --start YYYY-MM-DD --end YYYY-MM-DD]` prints a dashboard tab's trend card (`site-health` is the Agent Readiness card) from `ApiClient.getTrends` (`GET /projects/:name/trends`, MCP `canonry_trends`); `--window` with `--start`/`--end` is a usage error. Object command: `--format json` is the response verbatim and jsonl degrades to it. The human output renders the server's change only, a share in points (`formatSignedPointDelta`) and a count or score in its own unit, named by `change.basis.label` (a release window) or else its date; it never recomputes a change from the readings. Registered via `src/cli-commands/trends.ts`.

`src/commands/results-export.ts`: `exportResults` — `canonry results export <project>` — downloads the historical query × provider observations attachment via `ApiClient.downloadResultsExport`.

- `--format json|csv` selects the artifact type; `--since`/`--until` inclusive run-creation window; `--include-probes` opt-in; `--output <path>` or `-` for stdout, default = server-suggested filename via `path.basename`, path-traversal safe.
- Distinct from `commands/export-cmd.ts` (project CONFIG export).
- Registered via `src/cli-commands/operator.ts`; API op is MCP `excluded-protocol` (bulk attachment).

### Snapshot reports

`src/snapshot-service.ts` — one-shot prospect reports. `snapshot --provider <name>...` / `--provider-mode all|api|browser` map to API `providers` / `providerMode` and `canonry_snapshot` in the discovery toolkit. Selection constrains answers AND analysis. Browser-only selection requires manual queries. Reject unavailable providers and mode conflicts before external work.

`src/commands/snapshot.ts` prints the report before it writes `--md` or `--pdf`, so no export can lose answers that were paid for. When a file or stdout cannot be written, the full report gets a JSON file of its own, and the command throws `SNAPSHOT_SAVE_FAILED` (exit 1: a retry would pay again). Node hides a failed stdout, so print paid answers through `tryPrint`. It listens for the stream's `error` event, and writes to a redirected file itself, because `process.stdout` drops what no longer fits on the disk without any error. After a failure the command prints to stderr: an unheard second `error` ends the process.

Without `--output`, the files of one report share the name `<company>-snapshot-<UTC date>`. The first report of a day keeps that name, because scripts may look for it. Every later one gets the next number (`-2`), even if it is a PDF and the first was Markdown. `createFile` never replaces a file, also when another run takes the name at the last moment. Two runs at the same instant can then share a number, one with its Markdown and one with its PDF. Only a name from `--output` may be replaced.

`src/snapshot-pdf.ts` sets a whole report in Helvetica, or in DejaVu Sans (`fonts/`, shipped in the package) when that prints letters Helvetica lacks. A letter the typeface lacks makes Helvetica throw and DejaVu Sans draw an empty box, so report text reaches the page only through `PdfWriter.wrap`, which prints its plain form or puts a label such as `[Japanese text]` in its place. `src/snapshot-pdf-text.ts` joins and orders Arabic and Hebrew inside fontkit's `layout`, so the page code can treat every line as left to right. In `PdfWriter`, `y` is the baseline of the next text and letters reach up from it, so what moves `y` below a line leaves room for the size of the text that follows (`rule(nextSize)`). `struck` in `test/helpers/printed-pdf.ts` lists the texts that a line would touch, and `leftAlone` the lines and headings that end a page without what belongs below them. After a change in `src/snapshot-pdf.ts` or `src/snapshot-pdf-text.ts`, look at a printed Arabic page: `test/snapshot-command.test.ts` checks which letters print and in what order, not how they look.

### Discovery

`src/discovery-run.ts`:

- `executeDiscoveryRun` — fires `executeDiscovery` (api-routes orchestrator) with Gemini-backed seed/embed/probe/classifyDomains deps, writes the `discovery.basket-divergence` insight, and hands off to `RunCoordinator.onRunCompleted` so Aero wakes up with a bucket-count payload. Forwards the run's resolved `locations` into `executeDiscovery` → `deps.seed`.
- `classifyDomains` is one plain-text generation per session; `buildClassificationPrompt` / `parseClassificationResponse` are private helpers that build the `domain => category` prompt and parse the reply. Without a role override it retains the native Gemini adapter. `classification.provider` / `classification.model` independently selects a pi generative classify model, including OpenRouter using its shared credential. Sweep, query-class, mention and citation decisions do not inherit that role. The session's competitor-map JSON freezes evaluator provider, requested model, prompt version and nullable served model beside each category; historical entries omit it. pi's normalized generative model ID is requested provenance, so served model stays null unless transport supplies it literally.
- `buildSeedPrompt` / `buildLocationConstraint` are private helpers that build the Gemini seed prompt — when locations are present they geo-constrain the prompt and (for 2+ locations) add a per-area seed quota of `floor(DEFAULT_SEED_COUNT / locationCount)`.
- The probe dep computes BOTH signals from the normalized result: `citationState` from cited domains, source links and resolved owned URLs AND `answerMentioned` from the answer text via the shared `determineAnswerMentioned` (brand names from `effectiveBrandNames`, domains from `canonicalDomains`) — same helper the answer-visibility writer uses, so discovery and sweeps agree on "mentioned".
- The embed dep wraps `embedQueries` in private `embedWithRetry` — shared `withRetry` + `isRetryableHttpError` with a per-attempt wall-clock timeout, so a transient blip between the two paid grounded phases no longer fails the session while a permanent 4xx still does.
- `buildDefaultDeps` is internal. Exercise Discovery through `executeDiscoveryRun`, migrated SQLite, registered public SPI adapters, and the installed embedding SDK at the fetch boundary; keep literal model-request and persisted-result oracles.

`src/commands/discover.ts` — discovery commands:

- `discover run` (kick off ICP → seed → embed → probe pipeline; `--locations` geo-constrains seed generation to a project-location subset)
- `discover seed` (alias for run today; the phase split is a later PR)
- `discover list` (sessions newest-first)
- `discover show` / `discover probe` (session detail with per-query probes — competitor domains print with their classified type)
- `discover harvest` (read the answer engine's issued search-query fan-out — Gemini `groundingMetadata.webSearchQueries` — back out of the session's stored probe `raw_response` via the injected `harvestSearchQueries` seam, gate it through `gateHarvestedSearchQueries` + `applyHarvestSemanticNovelty` (an embedding cosine pass over the tracked queries via the injected `embedQueries` Gemini seam that drops paraphrase/synonym dups; degrades to exact-match when no key), and surface the survivors as candidate seeds ranked by probe recurrence; `--min-probe-hits` raises the floor, `--no-anchor` disables the subject filter; read-only, nothing is probed/tracked/promoted — issue #713)
- `discover promote preview` (read-only preview of bucketed queries + recurring suggested competitor domains of every classified type)
- `discover promote` (adopt a completed session's cited + aspirational queries plus `direct-competitor` domains into the project by default — add-only, idempotent, with `--bucket` / `--competitor-types` / `--no-competitors` scoping)

`src/cli-commands/discover.ts` holds the CLI specs for `discover run / seed / probe / list / show / promote preview / promote`. `discover run` / `discover seed` accept `--locations` (comma-separated or repeated) to override the project's location set for seeding, and `--probe-concurrency <1-8>` (default 1 = serial) to bound the probe worker pool.

### Discovery eval panel

`canonry discover eval` is the discovery quality-regression panel: runs 5 fictional ICP shapes as REAL sessions against the configured instance (~$0.10-0.30/shape), scores each (canonicals, retention, brand share, grounding share, duration), compares against a committed baseline with tolerance bands, exit 1 on regression. Run before adopting a new engine build or after seed-prompt/provider/threshold changes; --update-baseline captures a new baseline (commit it with the motivating change).

`discover run --probe-concurrency` sets the parallel probe workers (default 1 = serial, cap 8); probe rows persist in canonical order regardless.

`src/discovery-eval.ts` + `src/commands/discover-eval.ts` implement `canonry discover eval` — the live half of the discovery quality-regression harness (the replay suite in api-routes pins the deterministic pipeline):

- Pure panel/scorecard/band logic in `discovery-eval.ts` (DISCOVERY_EVAL_PANEL: 5 fictional ICP shapes; scoreSession reads the honest pre-truncation `canonicalCount`, falling back to truncated seedCount only on legacy engines and flagging it; compareToBaseline with generous single-draw tolerance bands + the absolute canonical floor of 8).
- The command runs shapes sequentially against the configured instance via the injectable DiscoverEvalClient seam, writes/compares `canonry-discovery-eval-baseline.json`, exits 1 on regression.
- NO MCP tool by design: it is a long-running, provider-spending, file-writing release gate composed of existing API ops (project PUT + discover run + session reads), not a new API capability.

### Research

`src/commands/research.ts` — research commands:

- `research run <project> <query...>` (one saved direct free-form batch, optional shared API provider/model/location, `--wait`, never modifies tracked queries)
- `research batch <project> <json-file|->` (reviewed, explicit destinations with one root idempotency key)
- `research list`, and `research show` (per-query answer, sources, and independent mention/citation evidence)

Direct and reviewed requests submit final query text: a scope only records a market/Property destination; it never rewrites a query or fans out a group.

### Google Analytics commands

`src/commands/ga.ts` — GA4 commands:

- `ga sync`, `ga traffic`, `ga status`
- `ga ai-referral-daily` (AI sessions per day and per source, landing pages summed inside ONE attribution dimension so the totals match `ga traffic`; sessions only, since GA counts users distinct per grain and no un-dimensioned AI-referral fetch exists)
- `ga ai-referral-history` (raw per-landing-page detail rows, never a total)
- `ga social-referral-history`, `ga social-referral-summary`, `ga attribution`
- `ga traffic` prints each referral row's `share` and each top page's `organicShare` as the API sent them (the dashboard's Share and Organic % columns).
- `ga search-landing-pages` (GA4's Search Console landing-page report, `--window 7d|28d|90d|180d`, no `--start` / `--end`: every figure is GA4-computed for a stored window ending yesterday in the property time zone). The human table prints the API's `total` (GA4's own Total) FIRST and never sums the rows shown; a null CTR or position prints `n/a`, never 0. A non-`ready` status prints its own line above the table and says the snapshot shown is the last good one. The "no Google organic search traffic" hint reads the Total through `gaSearchLandingHasSearchData` (0 clicks and 0 impressions), as the dashboard does, never the row count. `ga sync --only search-landing` refreshes only that slice.

Date windows and headers:

- Every date-scoped read (`ga traffic`, `ga session-history`, `ga ai-referral-daily`, `ga ai-referral-history`, `ga social-referral-history`) takes `--window` OR the explicit `--start` / `--end` calendar bounds (`YYYY-MM-DD`, inclusive). `--window` is rolling from now and cannot name a calendar month, so a monthly client total had to be hand-filtered out of a wider pull before. Explicit dates win over `--window`, and both are forwarded verbatim so the server (`resolveDateRange` in contracts) is the single place that decides. An unrecognised `--window` is rejected, not silently widened to the full history.
- `ga overview` takes `--window 7d|30d|90d|180d` and no calendar bounds: it reads GA4's own totals for a fixed window of complete days ending yesterday and for the period before it, which the sync stores per window (`WINDOW_SETS.gaOverview`).
- `ga attribution` and `ga social-referral-summary` print `windowLine` — the measured window and its day count — ABOVE the numbers rather than as a trailing `Period:` footer, and carry `windowStart` / `windowEnd` / `windowDays` in `--format json`. Both render percentages that are only meaningful against that window, and a reader who meets "Direct 69%" before the period has already formed a view of the business by the time a footer tells them what it covers.

### Web analytics commands

`src/commands/web-analytics.ts`: one command group for every web analytics provider (Amplitude first; `docs/web-analytics.md`): `web-analytics providers`, `connect`, `disconnect`, `status`, `sync`, `ai-referrals`.

- Flags are provider-neutral. `connect` takes `--provider`, `--credentials-file` (a JSON object of credential keys, preferred so secrets stay out of shell history), repeatable `--credential key=value` and `--setting key=value`; the server checks them against the provider's descriptor. A new provider never needs a CLI change.
- `--target-key` (connect, disconnect, sync, ai-referrals) names one Property of an Advanced portfolio: a connection bound to it keeps its own account and history beside the other Properties'.
- Connect and disconnect carry secrets and stay off MCP (`deferred` in `openapi-classification.ts`), as `ads connect` does. Never print a credentials file's contents in an error.
- `ai-referrals` prints the server's figures only: the AI share, engine and page shares come from the API, and unmeasured days print as "Not synced", never as zero. `--format jsonl` streams the day series; `--format json` is the API response unchanged.
- `sync` warns on stderr when a provider clamped `--days`.
- `src/commands/social-stats.ts` is the command group for a project's own social posts (`docs/social-stats.md`), shaped like this one: `connect`, `disconnect`, `status`, `sync`, `posts`. Both read key files through `src/cli-credentials.ts`, which never prints their contents.
- `src/social-stats-config.ts` holds the `socialStats.connections` credential store (one entry per project id, platform and account id). config.yaml is the authority: every call reads the file, only this store may change the section (`editsSocialStats`), and `server.ts` removes a deleted project's accounts.
- `src/web-analytics-config.ts` holds the `webAnalytics.connections` config edits (keyed by project id, provider and `targetKey`) and the credential store, which saves each change before the running config sees it; `server.ts` wires it into the routes and removes a deleted project's connections.

### Google Business Profile

`src/commands/gbp.ts` — Google Business Profile commands:

- `gbp connect` / `disconnect`
- `gbp accounts` (list the accounts the OAuth user can access — pick one per project)
- `gbp locations` (list / discover / select / deselect; `discover --account <accounts/{n}>` targets a specific account, `--switch-account` opts into the destructive re-point)
- Phase 2 performance + local signals:
  - `gbp sync` (fires the `gbp-sync` run; `--wait` polls to terminal)
  - `gbp metrics` (stored daily metrics with totals-by-metric over the 30 days up to the newest stored day, or `--days N`)
  - `gbp keywords` (stored search-keyword impressions over the synced `periodStart`..`periodEnd` window with `<N` threshold rendering + thresholded %)
  - `gbp place-actions` (booking / reservation / order CTAs per location with the preferred-CTA flag)
  - `gbp lodging` (latest Lodging API snapshot per hotel location — readable-group count + sync time; 0 groups is a Hotel details verify signal, not proof amenities are absent)
  - `gbp places` (latest Places-API rendered-listing snapshot per location with the server-derived `amenities` list — the GBP-vs-public-listing cross-reference, #648)
  - `gbp summary` (composite scorecard over the project's SELECTED locations: performance totals + recent-vs-prior 7d deltas computed over complete days only with a `data through <date> · Nd pending` freshness line, keyword coverage, place-action CTA presence, Lodging API readable-group counts — human-readable metric labels via `formatGbpMetricLabel`, no raw `BUSINESS_*` keys; `--format json` also carries the daily `timeseries` + `freshness` the dashboard charts consume (#658). All numbers come from `GET /gbp/summary`, the command only renders)
  - `gbp reviews live` reads complete bounded review and owner reply evidence for one selected account and location. `gbp reviews reply` sends one approved request through the generated SDK with `gbp.reviews.write`. Preserve the exact live review revision, rating, text, optional reviewer name and attempt UUID. A live read sends the `x-canonry-reviewer-match: true` header so the caller sees `supportsReviewerMatch` only when both the CLI and API support the check. Verify the receipt against the request and never automatically resend an uncertain reply. MCP and Aero can inspect replies and saved attempts only. `gbp reviews attempt` binds the UUID, full review name and digest of the exact reply to a stored GET.
  - `gbp reviews` (stored reviews newest first plus each location's v4 access and latest rating; `--negative` keeps reviews at or below the project's threshold, `--limit N` caps the list. All from `GET /gbp/reviews`)
- Q&A is not here: Google retired the API.

`src/gbp-sync.ts`:

- `executeGbpSync` — per selected location (bounded-concurrency 4) pulls daily metrics + search-keyword impressions + place-action links + the lodging resource.
- Keywords / place-actions are range-replaced for the location in one transaction. Daily metrics are upserted per (location, date, metric), so they **accumulate** with no retention limit and an empty answer deletes nothing. A location's first sync, unless given `daysOfMetrics`, asks for the 540 days Google serves. Later, a sync starts a week before the newest stored day when that is earlier than its own window, at most 540 days back, so only a longer pause leaves a gap; read them through `readGbpDailyMetrics` (api-routes), which always covers one window. Lodging is **snapshot-on-change** (a new `gbp_lodging_snapshots` row is inserted only when the content hash differs from the latest stored snapshot, so unchanged hotels don't accrue duplicate rows).
- It also fetches the last `KEYWORD_TREND_MONTHS` (3) **complete** months of per-month keyword impressions (one call per month, since the API aggregates a range into a single figure) and **accumulates** them into `gbp_keyword_monthly` (upsert the fetched months, preserve older in-retention months, prune beyond 18 months) — this is the month-over-month series the `gbp-keyword-drop` insight reads, separate from the range-replaced trailing-window snapshot. `monthMinus` anchors to day 1 before shifting months so 29th–31st syncs don't produce duplicate/skipped months.
- Non-lodging locations (HTTP 400 → null) are skipped.
- For lodging locations that carry a Maps `placeId`, when a Places API key is configured (top-level `places` config) it also fetches Place Details (New) and snapshot-on-changes them into `gbp_place_details` — gated by a refresh-cadence age check (`refreshIntervalDays`, default 7; the latest snapshot's `syncedAt` is re-stamped on every fetch, even when content is unchanged, so the gate throttles re-fetches of stable listings) to control cost, and best-effort (a Places error is logged, never failing the run; #648).
- Reviews (`src/gbp-reviews.ts`): each location reads the v4 reviews API (`fetchLocationReviews`), which Google enables per Cloud project only on request, so `403 SERVICE_DISABLED` is the normal case. It never fails the location: the result lands on `gbp_locations.reviews_access` / `reviews_access_reason`, and a project-wide reason is learned once per run so the remaining locations skip the call. Without v4 coverage (`businessProfileReviewsCover` in contracts: v4 works, or failed transiently where it has worked), locations on the `atmosphere` Places tier with a key and a `placeId` fall back to the public listing (`getPlaceReviewSignals`: rating, count, at most five reviews by relevance), at most once per location per `PLACES_REVIEW_MIN_INTERVAL_HOURS` (20) since it bills at Enterprise + Atmosphere; the latest Places rating row's `observed_at` is the last-fetched stamp. `persistReviewObservation` upserts `gbp_reviews`, snapshots `gbp_review_ratings` on change, and sets `alert_state`: a location's first observation per origin is a silent `baseline`; after that a new or edited (rating or text changed) review at or below the project's `negativeReviewMaxStars` (default 3, `resolveNegativeReviewMaxStars`) within 30 days is `pending`, older is `stale`; a falling Places rating is `pending`. The dispatcher re-checks the threshold, so lowering it also retires queued alerts. v4 paging stops a week before the newest stored review.
- Captures per-location errors → run status completed / partial / failed. Run completion flows through `runGbpSync` (server.ts) → `RunCoordinator.onRunCompleted` for both manual and scheduled (`gbp-sync` kind) triggers. For `gbp-sync` runs the coordinator calls `Notifier.dispatchReviewAlerts`, which sends queued rows as `review.negative` / `review.rating-dropped` and settles each one: `sent` after a destination accepted it, `pending` again when every delivery failed, `skipped` with no subscriber, `suppressed` for a Places signal once v4 covers the location, `stale` past the 30-day window.

### OpenAI ads commands

`src/commands/ads.ts` — OpenAI ads commands:

- connection/status/sync/snapshot reads plus live account metadata, geo ID search, conversion pixels, conversion event settings, and `delivery-diagnostics` (stored snapshot provenance, configuration facts, and historical activity only — never a live OpenAI serving or eligibility verdict)
- `live-delivery` (a bounded, read-only live provider read that returns the provider's current status and metrics unaggregated next to the stored snapshot values and an explicit per-entity delta; at most one per project per minute)
- `operation`, cursor-paged unresolved-operation listing, provider-state reconciliation, activation-receipt recovery, image upload, and campaign/ad-group/ad create/update/pause commands using `--input <json-file|->`

Write and receipt rules:

- Campaign creation supports impression or click bidding; click campaigns require click-billed ad groups, and may attach exact conversion event-setting IDs to optimize delivery without being required to.
- Creates are paused, updates require pause + synced `upstreamUpdatedAt`, and new writes stop behind `pending`, `unknown`, or `reconciling` receipts.
- Generic reconciliation verifies only checkpointed provider IDs on the receipt-bound account and never retries the original mutation; fresh pending receipts wait for the minimum-idle gate, inconclusive reads back off, and the fifth failed inspection quarantines the receipt. `campaign_tree_activate` receipts instead use the bodyless exact-executor resume surface.
- Approval-grant create/revoke commands remain human CLI/API surfaces; grant-bound activation and recovery are also available to the ads MCP/Aero operator.

Money renders via `formatMicros`. Registered via `src/cli-commands/ads.ts`.

`src/ads-config.ts`: helpers for the `openaiAds:` connection block in `~/.canonry/config.yaml` (mirrors `ga4-config.ts`; keyed on projectName).

### Ads sync

`src/ads-sync.ts` is wired to the scheduled `ads-sync` kind and the manual `POST /ads/sync` route via `runAdsSync` in `server.ts`.

Snapshots and rollups:

- `executeAdsSync` — OpenAI ads worker: snapshots campaigns/ad groups/ads and upserts daily paid-performance rollups at campaign + ad-group level, normalizing the insights API's decimal-dollar spend to integer micros at ingest.
- Snapshot refresh: refreshed campaigns replaced, campaigns absent from `listCampaigns` deleted, and a still-listed campaign whose sub-fetch failed keeps its prior row rather than vanishing from the snapshot; its unchanged `syncedAt` is the staleness signal, and `ads_connections.lastSyncedAt` is held back when a cycle refreshes nothing.
- Per-campaign failures degrade the run to `partial`.

Insight date ranges:

- Also exports the two insight-range builders: `trailingAdsInsightHourRange` (the sync's own 90-day trailing window) and `liveAdsInsightHourRange`, which the live-delivery reader in `server.ts` uses. BOTH builders derive `until` from the shared `startOfAccountDay`.
- The live one reads NO clock: `since` is the start of the route-supplied `startDate` in the account's own wall clock, resolved through `startOfDayHourInTimeZone` (so the window's first day is a whole day upstream, matching the whole-day rollup it is diffed against, and a zone that springs forward AT midnight is asked for hour 01 rather than the hour 00 it never has), and `until` is the START of the account-local day the route's frozen read anchor falls in (so every insight call in one walk covers the identical range, and the reported `fetchedAt` describes all of them).
- That upper edge is load-bearing, and it is capped by a captured provider rule: an `until` in the future is refused outright with `400: time_ranges.end cannot be in the future`, which fails the whole call rather than clamping it, so the next local midnight is not a usable edge while the day is open.
- Nothing is lost by staying in the past, because the provider emits a daily bucket only when the range fully covers that bucket's own boundaries and the open day's bucket ends at the next local midnight: no accepted edge returns the day in progress, and a range scoped to the open day alone returns zero rows.
- So the ranged call is for CLOSED days (and is the only shape that carries conversions), and the day in progress comes from a SECOND, unranged call, which is the only shape that returns it and the one shape that may not request conversions.
- `readInsightDays` (also exported, and used by the live-delivery reader) makes both calls, caps the unranged one at ONE page since it cannot bound its own window, and keeps only the anchor-date row from it.
- `since` is untouched, so the 90-day backfill window is unchanged.
- Because today's row is partial and is re-read on every sync, the rollup upsert on (project, level, entity, date) is what keeps it correct, and the open day's `conversions` is deliberately NOT written (a placeholder 0 would turn a number the read could not obtain into a wrong one); the first sync after the day closes fills it from the ranged call.

### Server-side traffic

`traffic analytics <project> --period 7|14|30|90|180` reads complete stored aggregates
through `ApiClient.getTrafficAnalytics`; omitted period is 30 days. JSON and
JSONL preserve `TrafficAnalyticsResponse`. A null activity means no source;
connected sources without events return stored aggregate zeros, not proof of
sync or measurement coverage. Preserve `coverageStart` and `priorWindowComplete`:
the latter tests whether the earliest project observation reaches the prior
window's start; incomplete prior recording withholds all `deltaPct` values.
Neither field proves continuous or matching source coverage. Keep server-owned
counts, prior-window changes, verification and arrival-class splits. This is a
project-wide read for Simple and Advanced, with no Property/Target/market
attribution and no provider calls or sync.

`src/commands/traffic.ts` — server-side traffic commands: pull-source connects for Cloud Run / WordPress / Vercel plus local-only `traffic connect cloudflare` for direct push or Queue pull.

- Cloudflare writes secret-free `worker.js` / `wrangler.toml` artifacts and safely updates recognizable generated files.
- `--forward-page-views` / `--no-forward-page-views` set the source's page-view forwarding (neither flag keeps it on a reconnect); deploy preflight bundle-checks that Worker variant.
- Queue tokens are accepted only through `--api-token-file` and remain in local config; direct deployment installs bearer/HMAC through a mode-0600 temporary file, while Queue deployment uses only a producer binding and requires a separate `wrangler queues consumer http add <queue>` step.
- Both require `--zone-id --confirm-route --confirm-fail-open`, deploy no route, and require explicit `traffic activate` cutover when staged.
- Other commands: `traffic sync`, async `backfill`, explicit `reset --advance-to-now`, `sources`, `status`, and windowed `events`.

`webflow connect <project> --site-id <id> (--token-stdin | --token-env <VAR>)`
reads the site token from one private input, validates without printing input values,
and calls the public API. `webflow status` is a live read. `webflow disconnect`
removes the saved connection. Never accept site tokens in positional arguments
or tool calls.

`webflow pages|page|collections|items|item|assets|inventory` are live, bounded
reads through the generated API client. Pagination passes the opaque cursor with
the original filters. CLI JSON and the `webflow` MCP toolkit carry the API's
publication, URL resolution, coverage and revision evidence unchanged. Static
page DOM and component evidence use `webflow page --include components`; CMS
detail keeps staged and live responses distinct and can expand references with
`webflow item --include references`. Never derive a live URL from a
staged slug or require a mapping to read inventory.

`webflow create-item` and `update-item` send staged writes through the public API.
Use the exact `lastUpdated` from `webflow preview` as the update guard.
`--out` writes a new private HTML artifact. MCP returns the same preview but
cannot write to a client file system.
`webflow set-meta` reads one row from flags or a bounded JSON/CSV batch.
`--dry-run` calls the live preview route. Apply prints every configured
read-back before returning a nonzero exit for failed rows. Keep the API JSON
receipt intact and do not imply a successful public publish.

`webflow seo-page` selects one authorized page by URL or inventory identity.
It preserves the distinct editor, live Webflow, stored crawl and public server
HTML sources. Default reads omit public HTTP. Request named sections to fetch
public evidence explicitly and keep the returned cursor with its selectors.

`webflow sync` collects a bounded local snapshot with `webflow.sync` authority
and a read-capable Webflow site token. Pass the returned resume cursor after
the cooldown indicated by `retryAt`. `webflow seo-context` and
`webflow changes` are stored reads and return the API's exact snapshot,
provenance and pagination evidence. They never refresh provider data.

`webflow publish-item` and `webflow unpublish-item` act on one mapped CMS item. Publish takes the reviewed staged timestamp. The JSON receipt reports API publication and public delivery separately.

`src/cloud-run-config.ts` / `src/wordpress-traffic-config.ts` / `src/vercel-traffic-config.ts` / `src/cloudflare-traffic-config.ts` — helpers for provider connection blocks in `~/.canonry/config.yaml`:

- Cloudflare direct bearer/HMAC and Queue API tokens stay only in local config; generated source/TOML, stdout, API descriptions, and transcripts must never contain them.
- Entries are keyed by source ID so a paused staged mode can coexist with the active source.
- Check credential selection in one populated fixture with multiple valid
  projects, distinct secrets and an unknown lookup. Check the complete stored
  record on the initial upsert. Keep legacy-mode, Queue validation,
  staged-source and deletion contracts here.

### AI visitor journeys

`src/commands/agent-journeys.ts` separately reads user-triggered agent requests:
`traffic agent-journeys` lists sequences and `traffic agent-journey` reads one
timeline. Preserve all window/source/agent/verification/Property selectors in
detail calls. JSON is the API DTO; JSONL carries the envelope context with each
`journey` or `event`. Print correlation and coverage limits, current-plan URL
attribution, and unavailable dimensions. An inferred IP/UA sequence never proves
one user task; HTTP status never establishes a business outcome. MCP equivalents
are `canonry_traffic_agent_journeys` and `canonry_traffic_agent_journey`.

`src/commands/journeys.ts`: `journeys summary`, `journeys list` and `journeys show`
read stored journeys through `journeysSummary`, `journeysList` and `journeyGet`
(MCP: `canonry_journeys_summary`, `canonry_journeys_list`, `canonry_journey_get`).
JSON is the API DTO; `list --format jsonl` streams visitors with project and
window context. Human output shows the short device label, not the full user
agent, except `show`, which prints both. Say when visitors are keyed by user
agent only.

`src/journey-secret.ts`: `resolveJourneyKeySecret` picks the HMAC secret for
visitor keys: `CANONRY_JOURNEY_KEY_SECRET` (at least 32 characters), then
`journeys.visitorKeySecret`, else it generates one and saves it with
`saveConfigPatch`. `serve` resolves it, never `createServer`, so test servers do
not write to the active config. Never print the secret.

### Backlinks

`src/commands/answerability.ts` — `canonry answerability <project> [--from --to] [--signal <id>]...`: prints `GET /projects/:name/answerability` per signal (state, what it answers, stored range, period coverage, why, next step, read-with tools, notes). `--format json` is the API object; `jsonl` prints one signal per line with `requestedPeriod`. Input is validated with `answerabilityQuerySchema` before the call, so half a period is a usage error.

`src/commands/backlinks.ts` — Common Crawl backlink commands: `backlinks install`, `doctor`, `status`, `sync`, `list`, `sources`, `extract`, `releases`, `cache prune`. Historical source filters remain readable, but no non-Common-Crawl ingestion runs.

- `src/commoncrawl-sync.ts`: `executeReleaseSync` — workspace-level Common Crawl release download + DuckDB query job
- `src/backlink-extract.ts`: `executeBacklinkExtract` — per-project backlink extraction run

## Common Mistakes

- Resolve managed run kinds at boot: new environment list, legacy environment
  boolean, new YAML list, legacy YAML boolean. Validate `managedRunKinds` against
  `schedulableRunKindSchema`; an unknown kind names the key and refuses boot.
  Keep independent integration kinds in `dashboard.managedIntegrationKinds` on disk
  for older clients. Combine them with the YAML settings below both environment overrides.
  The legacy boolean maps to answer-visibility only. Inject `managedRunKinds`
  only when non-empty so an unset deployment's client config stays identical.
  Otherwise this is presentation only: managed sweeps hide all dashboard
  launches; managed scans hide viewer launches and keep admin controls. One
  exception, which must stay: when `answer-visibility` is managed, `server.ts`
  passes `managedSweeps: true` to `SessionRegistry`, and every Aero session
  withholds `AERO_MANAGED_SWEEP_MCP_TOOLS` and refuses to cancel a sweep
  (`src/agent/mcp-to-agent-tool.ts`) in every scope and profile. Do not use
  this setting for any other authorization. See `docs/deployment.md`.

- `CANONRY_AGENT_REASONING` overrides `agent.reasoning` (Aero's reasoning
  level). Unset, the model's default comes from `defaultAgentReasoning` in
  `src/agent/providers.ts` (`PROVIDER_DEFAULT_REASONING`; an OpenRouter model
  takes its direct provider's level); an unknown env value is ignored.
  Resolved by `resolveAgentReasoning` in `src/agent-config.ts`.

- `CANONRY_AGENT_ALLOW_VIEWERS` overrides `agent.allowViewers` (default off).
  When on, signed-in viewers use Aero through `ViewerAeroSessions`
  (`src/agent/viewer-sessions.ts`): their own in-memory conversation and a
  per-turn read-only key delegated to them. Never route a viewer to the
  operator's `SessionRegistry`, whose tools run with the root key. Inject
  `agent: { allowViewers: true }` into the client config only when on.

- `CANONRY_RESEARCH_ALLOW_VIEWERS` overrides `research.allowViewers` and
  defaults to false. Inject the client research block only when true, including
  the resolved positive `viewerDailyRunLimit` (default 20). This grant applies
  to viewer sessions and is the role ceiling for OAuth `research.run` consent;
  it does not widen existing read-only grants, sweeps, or settings. Explicit
  `research.run` API keys work independently of viewer opt-in. All limited
  research callers share the per-project UTC daily cap. MCP preserves the
  originating account through an internal delegated key and rechecks current
  role authority on each request. CLI and MCP return the same research receipts,
  safe provider catalog, and `access` metadata as REST; explicit read-only
  endpoints/flags never expose the research-start tool.

- `competitor aliases <project> <domain>` reads or edits one competitor's curated answer-text names: `--set`/`--clear` write the exact list (`PUT .../aliases`); `--add` alone appends server-side in one call (`POST /competitors` with `{ domain, aliases }`), so concurrent adds never overwrite each other; `--remove` reads, edits and writes the list back, so an edit another client makes between that read and write is lost (documented in the CLI reference). `competitor add --alias` (one domain only) adds names on create; its JSON carries the aliased competitor as `competitor` (a `CompetitorDto`). `aliases` JSON output is the API's `CompetitorDto`. MCP twins: `canonry_competitors_aliases_set`, and `canonry_competitors_add` with `{ domain, aliases }` entries.
- Answer-derived auto aliases: the read form of `competitor aliases <project> <domain>` prints curated names, auto-detected names with their evidence, and blocked names; `--block <name>` / `--unblock <name>` (repeatable, never combined with curated edits) call `POST .../aliases/block` / `.../unblock`. `competitor aliases detect <project> [--apply]` is the stored-evidence dry run (`GET /competitor-auto-aliases`) or the apply-now pass (`POST`, which stores in every `competitorAutoAliases` mode); `project update --competitor-auto-aliases <off|preview|apply>` sets the mode and `project show` prints it; `jsonl` streams one competitor per line with `project` and `applied`. `detect` is a reserved first positional (longest path wins), so a project literally named "detect" reads its names through `competitor list`. MCP twins: `canonry_competitors_auto_aliases_detect` (read), `canonry_competitors_auto_aliases_apply`, `canonry_competitors_aliases_block`, `canonry_competitors_aliases_unblock`.
- Measured competitor growth over five new or recent domains in 24 hours is refused unless the operator sends `--acknowledge-bulk-add` or the equivalent REST or MCP field. The shared guard counts only new retained domains, reports its `limit`, `count` and `acknowledgementRequired` fields in explicit change previews, and bypasses projects with no completed or partial non-probe answer-visibility run. Apply and discovery promote are outside this guard.
- `competitor landscape --by-model` reads stored requested-model groups.
  Keep served identity separate. A model filter requires a provider.
  JSONL preserves the complete response as one compact document.
- Large Aero competitor results can shorten text with explicit omission counts.
  Preserve the complete structured response in the tool result's `details`.

- **Instantiating `ApiClient` directly** — use `createApiClient()` which handles basePath and config (server-built clients excepted; see "ApiClient usage").
- **Casting API responses** — use typed DTOs from contracts, not `as { ... }`.
- **Forgetting `--format json` support** — every output command needs it.
- **Forgetting to register command in `cli-commands.ts`** — the command won't be accessible.

## Agent layer (Aero)

Aero's rules (native loop, tool surface, remote MCP, prompt seams, result truncation, disabling Aero, webhooks) live in `src/agent/AGENTS.md`.

## Telemetry events

Anonymous fire-and-forget telemetry, opt-out via `canonry telemetry disable`,
`CANONRY_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`, or any truthy `CI` env var.
All events POST to `https://canonry.ai/api/telemetry` with the following
top-level envelope:

```jsonc
{
  "eventId":     "uuid-v4",          // unique per emission; receiver deduplication key
  "anonymousId": "uuid-v4",          // stable per-install (~/.canonry/config.yaml)
  "sessionId":   "uuid-v4",          // per-process — same for every event in one CLI invocation / serve boot
  "source":      "cli",              // surface that emitted; see TelemetrySource below
  "sourceContext": "...",            // optional sub-source ("php/8.2 wp-cron")
  "event":       "cli.command",
  "timestamp":   "...",
  "version":     "4.15.0",
  "nodeVersion": "...",
  "os":          "darwin",
  "arch":        "arm64",
  "errorCode":   "NO_PROVIDERS",     // present only when the event represents a failure
  "environment": ["container"],      // automation or development markers; absent for an ordinary install
  "properties":  { ... }
}
```

### Source taxonomy (`TelemetrySource`)

| Source | When |
|--------|------|
| `cli` | One-shot CLI command (`canonry run`, `canonry status`, …) |
| `cli-server` | Long-running `canonry serve` process (set via `setTelemetrySource('cli-server')` after the server boots, so dashboard/API/scheduler-driven events ride this source) |
| `api` | Reserved — direct API caller (cloud `apps/api`) |
| `mcp-server` | Reserved — `canonry-mcp` stdio adapter (currently forbidden from emitting per `src/mcp/AGENTS.md` → MCP adapter boundary; emission would require a separate adapter) |
| `wp-plugin` | Reserved — WordPress plugin |
| `dashboard` | Setup milestones forwarded by the local API; still obeys the instance telemetry opt-out |
| `agent-runtime` | Reserved — Aero / external agent runtimes |

### Event catalog

| Event | Properties | Notes |
|-------|-----------|-------|
| `cli.command` | `{ command, setup_state?, agent, interactive }` | Fires on every CLI invocation except `telemetry` and `--help`. `setup_state: { provider_count, has_keywords, project_count, is_first_run }` lets the receiver cohort by configured / not-configured. `agent` and `interactive` (`cliRuntimeContext`, `src/runtime-context.ts`) also ride `cli.command.finished`, `cli.init`, and `serve.started`: `agent` is the coding agent from `detectAgentRuntime` in contracts (`claude`, `codex`, `cursor`, `gemini`, ..., or `none`; `CANONRY_AGENT` overrides), `interactive` is true when stdin and stdout are both terminals. An absent `agent` means a client older than the field. |
| `cli.command.finished` | `{ command, success, duration_bucket, setup_state? }` | Terminal command outcome. Command is resolved from the registered command catalog; raw argv and exact duration are never sent. Failures use top-level stable `errorCode`. |
| `cli.init` | `{ providerCount, providers, setup_state?, googleConfigured, agentConfigured, setupState, skillsInstalled, installSource?, installRef? }` | Fires after successful `canonry init`; `setup_state` is the post-init snapshot. `setupState` is retained temporarily for report compatibility. |
| `cli.upgraded` | `{ fromVersion, toVersion }` | Fires once when the on-disk `lastSeenVersion` differs from the running build. Suppressed on a fresh install (no prior version recorded). |
| `serve.started` | `{ providerCount, providers, installSource?, installRef? }` | Fires after `canonry serve` opens its listener; this is also when `source` flips to `cli-server`. `installSource` is how this copy was installed (`npm`, `homebrew`, `docker`, `source`); `installRef` is the first campaign tag the install arrived with (`--ref` on `init`/`bootstrap`, or `CANONRY_REF`), kept in config and never overwritten. |
| `run.completed` | `{ status, providerCount, providers, queryCount, durationMs, trigger?, domainHash?, phases?, location?, providerOutcomes?, providerHttpStatus?, failureStreak?, sampleRate?, errorName?, errorSysCode?, errorSite?, providerCalls?, usage?, providerLatencyMs?, providerModels? }` | `trigger` mirrors `runs.trigger` (`manual` / `scheduled` / `config-apply`). `domainHash` = SHA-256 of the project canonical hostname (no raw domains stored). `phases = { setup_ms, provider_call_ms, total_ms }`. A run where providers failed sets top-level `errorCode` to the most actionable `ProviderErrorCode` (`PROVIDER_AUTH` > `PROVIDER_BILLING` (402 / out of credit / exhausted quota; Gemini's `RESOURCE_EXHAUSTED` limits stay `RATE_LIMITED`) > `RATE_LIMITED` > `PROVIDER_UNAVAILABLE` (5xx / overloaded) > `TIMEOUT` > `NETWORK` > `PARSE_ERROR` > `UNKNOWN`), plus `providerOutcomes` (`{ <provider>: 'ok' \| 'skipped' \| <code> }`) and `providerHttpStatus` (`{ <provider>: <status> }`, only for failures whose message carried one). `skipped` is a provider the run did not call because it keeps failing on its account (`runs.skipped_providers`); the run is partial, and `errorCode` counts it with that account code. An exception that escapes the runner itself sets `errorCode` `INTERNAL` with `errorName` (class name), `errorSysCode` (e.g. `SQLITE_BUSY`) and `errorSite` (`setup` / `provider_call` / `finalize`); `UNKNOWN` therefore means only provider text that matched no pattern. `cancelled` uses `RUN_CANCELLED`, a server restart `SERVER_RESTARTED`. Failed and partial runs carry `failureStreak` (failed/partial runs of the same kind created before this one, in a row, per project; probes excluded, other kinds and pre-provider aborts skipped; capped at 50); from a streak of 5 on, only a stable 1-in-20 sample by run id is sent, stamped `sampleRate: 20` so analysis can weight it back up. `providerCalls` counts saved answers per provider, `usage` is `{ inputTokens?, outputTokens?, costMicros? }` (cost only when every answer was priced), `providerLatencyMs` the median sync-call latency per provider, and `providerModels` maps flat `provider/model` keys to answer counts (served model preferred over requested; only ids in the registered providers' public catalog or a dated snapshot / fixed public variant suffix are sent, everything else folds to `custom`; at most 12 keys and a 340-byte serialized budget keep the whole event under the collector's 2048-byte limit). OpenRouter routes keep their live model catalog outside the static registry list, so their sweep models report as `custom`; content/research/discovery model fields use the same catalog check. Raw error text is never sent. Composed in `src/run-telemetry.ts`. |
| `onboarding.started` | `{ flowVersion, onboardingSessionId, step, resumed }` | Dashboard setup entry/resume. Accepted through the strict `/api/v1/telemetry/onboarding` contract; the browser-generated top-level `eventId` is preserved across one delivery retry. |
| `onboarding.step_completed` | `{ flowVersion, onboardingSessionId, step, method, countBucket? }` | Durable setup milestone; raw domains, queries, and keys are forbidden by the contract. |
| `onboarding.blocked` | `{ flowVersion, onboardingSessionId, step, action, reasonCode }` | Stable recovery point and low-cardinality blocker. |
| `ui.page_viewed` | `{ uiSessionId, page, tab? }` | Dashboard page view, at most once per (page, tab) per browser-tab session. `page` is the router PATTERN from `UI_PAGES` (`/projects/:projectName/report`), never a real URL or name; `tab` is the project section from `UI_PROJECT_TABS`. Accepted through the strict `/api/v1/telemetry/ui` contract (`uiTelemetryEventSchema`); `source` is `dashboard`, and the browser `eventId` is the idempotency key. |
| `ui.action` | `{ uiSessionId, page, tab?, action, integration?, format?, filter? }` | Key feature use, from the closed `UI_ACTIONS` enum. Writes are derived in one place: a successful dashboard API call whose method and route TEMPLATE (and, for the project upsert, status: 201 create, 200 update) are in `ACTION_BY_ROUTE` (`apps/web/src/lib/ui-telemetry.ts`); downloads and Aero call `trackUiAction` directly. An OAuth start is `integration.connect_started`; `integration.connect` means confirmed (credentials accepted, or a property / account chosen). `filter.change` (with `filter`: provider, model, location, window, query_class, other) is one event per settled change of a shared filter, from the URL filter params on the same page or the shared window picker; `search.submit` is a settled non-empty table search (or Enter). Neither ever carries the value or text. |
| `ui.error` | `{ uiSessionId, page, tab?, kind, component?, errorName?, route?, method?, statusClass?, status? }` | `kind`: `render` (error boundary), `unhandled` (window error / rejection), `api` (a failed dashboard API call, by route template). Only unexpected 4xx, every 5xx, and network failures: 401 and the statuses in `EXPECTED_STATUSES` (no schedule yet, measurement-draft conflicts, a gone audit run, a taken project name) are normal outcomes. Class names and templates only: never messages, stacks or URLs. Deduped per session. |
| `ui.vitals` | `{ uiSessionId, page, tab?, metric, rating }` | LCP, INP, CLS, FCP, TTFB rated good / needs-improvement / poor (web.dev thresholds), once per metric per page load, attributed to the page (and its project `tab`) the document LANDED on (queued until the first route resolves). CLS is the largest session window; INP counts only entries with an `interactionId`. |

`ui.error.route` must pass `isUiApiRouteTemplate` (contracts `ui-telemetry.ts`): the collector's shape rule, at most 160 characters, and after an id collection (`UI_ROUTE_ID_COLLECTIONS`) only a `{param}` or a listed fixed child (`UI_ROUTE_FIXED_CHILDREN`). Both sets are mirrored by value in canonry.ai `lib/telemetry/validation.ts` and canonry-telemetry `lib/metrics.py`. **Adding an API path:** `packages/api-routes/test/ui-telemetry-route-templates.test.ts` checks every OpenAPI path against the rule; if yours fails, add its fixed sub-path to the contracts sets and to both mirrors in the same change.

`/api/v1/telemetry/ui` answers `accepted: false` while telemetry is effectively off (config, DO_NOT_TRACK, CI, env) and the dashboard then stops sending for the tab session. Its per-process cap (`createUiTelemetryGate`: a burst of 60 refilling one a second, and 600 an hour) returns 429, so later cumulative checkpoints can recover. The dashboard also caps itself at 30 a minute and 120 an hour per tab (the hour persisted in sessionStorage), and sends with `keepalive` so events flushed on page hide are delivered. The dashboard adds `tab` to EVERY event sent from a project page, so every `ui.*` shape accepts it. The route is `readSemantic` (it writes nothing on the install), so a signed-in view-only account's dashboard reports usage too; a read-only API key is still refused, and so is a viewer's `PUT /telemetry`.
| `run.aborted` | `{ reason, providerCount, providers, trigger?, domainHash?, location?, queryCount?, durationMs?, phases?, providerOutcomes? }` | A sweep that ended or never started without reaching provider work. The job runner sends `no_provider`, `project_not_found`, `quota_exceeded`, `run_not_found` and `run_not_executable` for a setup abort (the run row is still `failed`). The scheduler sends `providers_failing` (top-level `errorCode` `PROVIDERS_FAILING`, `providerOutcomes` each provider's account code, `buildRunRefusedProps`) when it skips a slot because every provider keeps failing on its account: once per refusal, with its `run.refused` audit row, not once per slot. |
| `run.requested` | `{ flowVersion, onboardingSessionId, origin, result, kind?, providerCountBucket, queryCountBucket, reasonCode? }` | Setup launch attempt, including synchronous rejection. `kind` is `answer_visibility` or `site_health`; absent on older clients means `answer_visibility`. |
| `activation.completed` | `{ flowVersion, kind, status, providerCountBucket?, queryCountBucket?, snapshotCountBucket?, pagesAuditedBucket? }` | Once per project per `kind`. `answer_visibility` (with the provider/query/snapshot buckets): the first non-probe answer-visibility run that persists at least one snapshot. `site_health` (with `pagesAuditedBucket`): the first site audit that scores at least one page. Events without `kind` predate the field and are `answer_visibility`. |
| `site_audit.completed` | `{ status, durationMs, trigger?, domainHash?, complete?, termination?, pagesDiscovered?, pagesFetched?, pagesAudited?, pagesErrored?, aggregateScore?, pageBudget?, checkDeadLinks?, deadLinksFound?, setupFailureReason? }` | Every terminal Agent Readiness audit scan (`executeSiteAudit`), manual or scheduled. Crawl counts are present only for `completed` / `partial`; `aggregateScore` only when a page was audited; `deadLinksFound` only when the run checked dead links. Failures set top-level `errorCode` `INTERNAL` with `errorName` / `errorSysCode` (no message text), cancellations `RUN_CANCELLED`. A crawl interrupted by a server restart is reported at the next boot by `JobRunner.recoverStaleRuns` as `failed` with `errorCode` `SERVER_RESTARTED` (no crawl counts; `durationMs` spans the downtime). For failures during setup, `setupFailureReason` records a value from `siteAuditSetupFailureReasonSchema` (older clients omit it). The run record retains the detailed exception and recovery guidance on the operator’s server. A crawl that scored no pages can publish its observations as partial with a local explanation and no scorecard. Composed by `buildSiteAuditCompletedProps` in `src/run-telemetry.ts`. |
| `traffic.synced` | `{ status, sourceType, sourceId, pulledEvents, selfTrafficExcluded, crawlerHits, aiUserFetchHits, aiReferralHits, durationMs }` | Every server-side traffic sync. Failures set top-level `errorCode`: `PROVIDER_AUTH` (a credential that will not resolve, or a Vercel 401/403: token rejected or lacking team/project/plan access), `PROVIDER_PULL` (any other pull failure), `INTERNAL`. |
| `api.request` | `{ surface, agent, method, route, statusClass, durationBucket, mcpClient?, mcpTool?, mcpCallId?, droppedBefore? }` | Server-side, one per API request from an AGENT SURFACE: `mcp-stdio`, `mcp-http`, `aero`, or a raw `api` caller. CLI requests (already `cli.command`) and dashboard requests (polling) are skipped, as are health, OpenAPI, and telemetry routes and the Cloudflare Worker's ingest push. `route` is the template, never a URL. `surface` comes from the `x-canonry-surface` label a first-party `ApiClient` sends (`ApiClientOptions.surface`), else the user agent. `agent` is the client's env-detected agent, falling back to the MCP client name. Clients the server builds for itself (hosted MCP, Aero) send no env-detected agent, because whichever agent launched `canonry serve` is not their caller. Scheduler callbacks (data refresh, traffic sync, doctor, backlinks) use a separate `schedulerClient` labelled `system`, which outcome events read as the server acting alone; `api.request` sees its CLI user agent and skips it, so automation is never reported as Aero traffic. `mcpTool` / `mcpCallId` come from `runWithUsageTags`, which the MCP server and Aero wrap around every tool call; group by `mcpCallId` to count tool calls. Failed requests carry top-level `errorCode`, the stable code from the error body. Capped per process by two token buckets, one for successes and one for failures so errors are never starved (each burst 20, one token per 10s, so at most ~720/hour); suppressed requests are reported as `droppedBefore` on the next event from the same bucket. The cap is sized to the canonry.ai collector's per-IP limit (100/minute, 1,000/hour), past which it drops every event from that IP; do not raise one without the other. Built by `createApiUsageTelemetry` (`src/usage-telemetry.ts`) from the `onRequestCompleted` api-routes hook. The labels are caller-controlled, validated to enums/slugs, and never identity. |
| `mcp.session.started` | `{ surface, agent, mcpClient? }` | Once per MCP connection (keyed by the client's `x-canonry-actor-session` correlation value), on its first tool call, which is the first request that carries the MCP client name. |
| `telemetry.disabled` | `{ method, surface, agent? }` | The last event an install sends, so the opt-out rate is measurable. `surface` and `agent` say who turned it off: the CLI and its detected agent, or the request's surface and agent as `api.request` classifies them. Whether to send it is decided while telemetry is still on; it is sent only after the opt-out is written, so an opt-out that could not be persisted (read-only config) is never announced. `method` is `cli` (`canonry telemetry disable`) or `api` (`PUT /telemetry`: dashboard checkbox, settings, MCP, or `--target server`). Not sent when telemetry is already effectively off, including env overrides. All preference writes go through `setTelemetryPreference` in `src/telemetry.ts`; the CLI awaits delivery so process exit cannot drop it. |
| `integration.connection` | `{ integration, provider?, action, status, method?, reasonCode?, errorName?, target?, surface?, agent?, durationBucket?, attempt?, first? }` | One per connect, disconnect, test, reauth or select attempt for any integration (answer-engine providers, Search Console, GA4, Bing, Business Profile, Google Ads, GTM, OpenAI Ads, traffic sources, WordPress, backlinks, webhooks, agent webhooks, CDP). `started` marks a multi-step flow (an OAuth redirect) whose result arrives later. A failed or cancelled attempt always carries a `reasonCode`. `method` says how a Google source signs in: `one_click` (Canonry's own Google app), `own_app` (an app saved in Settings) or `service_account` (a GA4 key file). It is on connect, reauth and select, and absent where no sign-in was chosen and on older clients. A one-click `started` with no later outcome is a sign-in left unfinished. Never the Google account: Canonry does not ask Google for an email or profile. `first` marks the install's first success of its kind. |
| `feature.completed` | `{ feature, operation, status, trigger?, surface?, agent?, reasonCode?, errorName?, durationBucket?, counts?, target?, eventType?, statusClass?, provider?, model?, modelProvider?, sampleRate?, droppedBefore?, domainHash?, first? }` | One per job, sync, delivery, agent turn or other operation, for every feature in `FEATURE_OPERATIONS`. `counts` holds up to 12 integer results from `OUTCOME_COUNT_KEYS` (rows synced, links found, model and tool calls, tokens, cost in micro-USD). Anything but `succeeded` carries a `reasonCode`. LLM-backed outcomes carry the validated `model` and provider slug when available (`modelProvider` for content and discovery; `provider` for research/sweeps, plus `model`). SEO refreshes report `seo.sync` with targets, failures and cost counts; AI Visibility runs report `providerModels` on `run.completed`. High-volume operations (webhook deliveries, traffic push ingest) go through `createOutcomeSampler`, and `droppedBefore` keeps totals reconstructable. |
| `install.state` | `{ providers, integrations, counts, usage24h, providerCalls24h?, seoProfiles?, agentProvider?, agentModel?, uptimeBucket?, installSource?, installRef? }` | One per running server per day: which providers and integrations are set up, setup counts, and 24-hour usage totals (sweeps, audits, answer-engine provider calls, tokens and cost, Aero turns and LLM usage, webhook deliveries). `seoProfiles` counts saved third-party SEO profiles. It shows headless installs and separates churn from silence. |

Bing outcomes identify `operationKind` (`data-refresh`, `url-coverage`, `url-inspection`), Aero turns `agent-turn`, and crawl executor outcomes `site-audit`. Their random `operationId` correlates local start/result logs without transmitting stored run, project or conversation IDs. Optional `diagnostics` carries the observed phase, structured HTTP status, known retry count, coarse Retry-After duration and unresolved work (URLs or refresh sections). Missing fields remain unknown. Audit failures additionally report observed page/error counts from received crawl events; these are progress evidence, not a completed scorecard. No raw error text or URLs are sent. Older client outcomes remain readable without these additive fields.

The three outcome events go through the helpers in `src/outcome-telemetry.ts` (`app.emitOutcome` in api-routes), never `trackEvent`: they validate against contracts `outcome-telemetry.ts`, where a new feature, operation, integration, count or reason is added, and carry reason codes, never messages.

A new event name must also be added to `ALLOWED_EVENTS` in the canonry.ai collector (`lib/telemetry/validation.ts`) before it ships; the collector rejects unknown names with a 400, and `trackEvent` never surfaces that failure. Property values must be string, number, boolean, string array, or a flat object: `null` rejects the whole event.

### Adding a new event

`ui.page_time` uses the existing dashboard forwarder and gate. Its cumulative
`foregroundMs` and `activeMs`, random `visitId`, and `completed` flag are validated
by contracts and mirrored in the canonry.ai collector before client rollout.
No additional endpoint, replay service, browser SDK, or raw URL collection is used.

1. Pick a stable `event` name and add it to the catalog above.
2. Call `trackEvent(event, properties, options)` from the originating code path. Pass `options.source` if the default global source is wrong; pass `options.errorCode` for failure events.
3. If the event represents a run/job result, compose the payload through a helper in `src/run-telemetry.ts` (or a sibling) so the shape stays in one place — never inline a new property bag in three call sites.
4. Extend the matching event scenario in `packages/canonry/test/telemetry.test.ts` or `run-telemetry.test.ts`. Assert new fields on the same captured payload. Trigger another event only for a distinct input, state, permission or transition.
5. Bump the version in both `package.json` files.

## See Also

- `packages/api-routes/` — the route handlers this server mounts
- `packages/contracts/` — DTOs returned by the API client
- `docs/architecture.md` — how CLI, server, and job runner interact

### Saved-result cleanup

`canonry results clear <project> --run <id> --research-run <id>` previews exact saved IDs.
`--confirm` deletes those visibility/research results after the operator backs them up.
The MCP equivalent is `canonry_results_clear`; exclude it from the in-product Aero agent.
Agent Readiness audit scans, backlinks, configuration, audit records, and usage accounting remain intact.

### Public sample server

`canonry demo` starts a separate in-memory, synthetic, view-only runtime. It must never use the normal server factory, personal config/database paths, provider callbacks, or background workers. The exact GET/HEAD allowlist in `src/demo/access.ts` is intentional; new route registrations are denied until explicitly audited. `test/demo-access.test.ts` fails when the dashboard starts using a read that the demo neither serves nor refuses on purpose: open it with sample data, or list it there with the reason. `src/demo/requests.ts` is the sample websites' request log; `src/demo/traffic.ts` records it through `writeTrafficEventBatch`, so the traffic pages agree with each other. Startup has no MCP parity because it controls a host listener. See `docs/public-demo.md`.


Native `agent ask` supports `--context <json>`, `--max-tool-calls`, and
`--timeout-ms`, sharing `AgentPromptRequest` with REST/dashboard. Context is per
turn; it does not widen tool scope. Preserve terminal `aero_turn_status` in JSON
output and fail unexpected SSE EOF. See `src/agent/AGENTS.md` and
`docs/aero-evaluation.md` for runtime boundaries and captured-turn evaluation.

### Report-readiness doctor selection

`doctor --report-month YYYY-MM` forwards `reportMonth` unchanged through the typed
client and MCP. It also works with `--all`. Project JSON carries `reportMonths`;
JSONL records keep their check's `details.months`. Report advisories have
`notificationPolicy: silent` and cannot change operational health signatures or
produce degraded/recovered notifications; the scheduled health pass does not run
them at all (`scheduledHealthCheckIds`), and a crashed advisory reports `warn`,
so it never sets a failing exit code. The standing advisories
`content.winnability.coverage` and `traffic.source.cache-blindspot` carry the
same policy. See `api-routes/src/doctor/AGENTS.md`.
### Sentiment worker

`sentiment-worker.ts` owns direct TypeSafe and pi OpenRouter Jev classification; classifier calls are single attempts and durable scheduling owns retries. Both `sentiment.enabled` in private install config and project sentiment settings default off. `TYPESAFE_API_KEY` and `CANONRY_SENTIMENT_ENABLED` override the private YAML configuration. `sentiment-config.ts` rereads it immediately before dispatch so disabling does not require restarting the server. Only an explicit disable cancels; an invalid or unreadable file holds dispatch as `invalid-config`, and a missing key or unsupported model holds the same way. `saveConfigPatch` never writes `sentiment`, because config.yaml is its only source. A definition frozen under an earlier request template (`hasCurrentSentimentTemplate` in contracts) admits and dispatches nothing until the project is configured again. `sentiment.provider` selects direct TypeSafe (`jev-1.13.0`) or OpenRouter (`typesafe/jev-1.13`, requiring served snapshot `typesafe/jev-1.13-20260917`). The routed evaluator uses the shared OpenRouter key and connection gate, rereads configuration after queued waits, and preserves literal served-model and usage metadata through pi’s transport observer. A route change holds the old frozen definition until project reconfiguration starts a new epoch. The coordinator only wakes the worker; startup/poll reconciliation reads completion receipts atomically persisted by the initial success and fill transactions, including superseded fills. Install suspension persists cancellation and a resume boundary; reenablement never revives old selections. Shared SQLite leases and attempt reservations bound concurrent requests and input tokens across projects. Each actual attempt has a receipt and reported usage goes directly to `llm_usage_events` under the frozen `typesafe` or `openrouter` evaluator provider with kind `sentiment`; unknown remote billing stays unknown. No secret reaches these records. A crash can require another billed attempt; successful result uniqueness is not exactly-once external billing. A 429 pauses dispatch for every project for 30-60s, doubling with each further 429 up to 15-30 min (a longer Retry-After wins). A 401/403 pauses it until the configured key changes, with one probe request per hour. Neither refusal counts against `maxAttempts`. When a pause ends, one probe request goes first, and a success releases the pause only if it was sent after the pause began. Reconciliation keeps a per-project receipt cursor, so each completion is selected once. Claims take automatic work before backfills and rotate across projects.

### Sentiment CLI

`src/commands/sentiment.ts` and `src/cli-commands/sentiment.ts` expose the
stored sentiment surface through typed ApiClient/SDK calls. `sentiment <project>`
reads one page of the summary (`--query-limit`, `--query-cursor`; per-engine and
location detail with `--include assessments,locations`); subcommands are settings,
configure, evidence, compare, backfill, jobs and job (`--attempt-limit`,
`--attempt-cursor`). A backfill preview requires `--query-class`. `sentiment evidence --outcome mixed,unfavorable`
narrows evidence to those outcomes; text summaries print the server's "Most criticized properties"
for branded reads, and `overview` prints the branded sentiment headline. JSON preserves the API DTO unchanged. Evidence JSONL preserves the
page envelope because empty state, resolved evaluator and cursor belong together;
jobs JSONL streams project-stamped job summaries.

Configure accepts an explicit enabled boolean; it never accepts credentials or
retired theme settings. Backfill preview needs explicit run IDs or both ISO date bounds.
Submission only accepts the returned preview token and idempotency key. Authority
and idempotency remain server-enforced. No read invokes the classifier, and clients
display server-owned per-query percentages, intervals and refusal reasons. Select
exactly one branded or non-brand population; `--query-id` preserves the frozen query
identity. Summary and evidence accept repeatable `--run-ids` for the exact grouped
location runs, mutually exclusive with `--run-id`; backfill keeps its existing
repeatable `--run-id` syntax. Favorable % uses favorable / (favorable + mixed + unfavorable), excluding
factual and unjudged assessments.

`traffic samples` reads stored diagnostic evidence through `trafficListSamples`.
JSON is the API DTO; JSONL streams samples with project and window context. Human
output must distinguish sample rows from visits and the all-kind 24-hour sample
count shown by `traffic status`.

`ga acquisition` reads grouped stored sessions through `gaAcquisition`. Explicit
dates follow `resolveDateRange`; omitted window means all history. JSON preserves
the API envelope and JSONL stamps each grouped row with project and window bounds.

### Stored read window grammar

`CliCommandSpec.windows` selects a tuple from contracts `WINDOW_SETS`.
`windowOptions` and `readWindowOptions` normalize positive bare day counts or
lowercase `Nd` before creating an API client. The allowed sets stay specific to
the stored source. `windowAliases` retains period/from/to/start-date/end-date
flags and rejects mixed alias/canonical input. `commandUsage` renders each full
set for contextual help. Calendar dates retain `resolveDateRange` validation;
Google performance `--days` remains a separate span from `--window`.

### Config apply preview

`canonry apply --dry-run` calls only `POST /api/v1/apply/preview` for each YAML
document and reports the typed per-field diff. It never falls back to a write
route when preview is unavailable. `canonry_apply_config_preview` is the
read-only MCP twin; call it before `canonry_apply_config`.

### Targeted project writes

Project update flags use ApiClient PATCH with the loaded revision. Preserve omitted fields and validate explicit revision guards before writing. The legacy route-unavailable fallback re-reads before full PUT but cannot promise atomic conflict detection. Measurement flags normalize through the shared config schema. Native MCP `canonry_project_update` uses the same PATCH route.
### Competitor import and completion

`competitor import` validates curated JSON entries or line files before one append
request, retaining each entry's aliases. Add, import and alias edits accept
`--wait [--wait-timeout seconds]` for stored answer-field recomputation only.
The optional project DTO mark is not an alias-detection completion signal.
An omitted mark from an older server is reported after the committed write;
it must not be treated as completed.

### Stored operator read diagnostics

Project status includes stored health in its aggregate state: fail is failing,
warn is warning unless an integration is worse. Single-project JSONL emits one
compact envelope; instance JSONL retains health-only rows. Explicit project
`--problems` reads retain health and filter only integration rows.

History errors reject empty filters before HTTP, instance rows retain their API
project name, and `--all` cannot accompany a project. Stored sample/acquisition
validation uses field-aware single-line errors. Sample dates mean UTC midnight.
Calendar bounds and rolling windows are mutually exclusive CLI selections.

Invocation-dependent commands use `CliCommandSpec.accessFor` for stored-only
dispatch: competitor previews and alias reads/detection stay stored; actual
mutations stay write. `get --from doctor` remains live. Access filters apply to
both help forms, including parent-only roots, and are rejected on normal
execution. A registered group with no matching access remains a valid empty
catalog, not an unknown command.

## SEO dispatch

`provider-accounts.ts` lets one vendor account serve SEO data and AI answers, whichever part of the config holds it. `seo-vendors.ts` is the one list of SEO data vendors: how each connection's account is read which fields Settings asks for and which adapter it gets. `seo-settings.ts` reads and changes the accounts and spending limits behind `/settings/seo`: it writes the config file, never returns a credential, answers on a hosted install only for an operator key or an account id in `seo.managers` (customers can be administrators there, and history withholds the change), and holds an account's credentials still while its refreshes are queued or running. `seo-runtime.ts` executes durable SEO tasks after the listener binds. It reloads
host configuration before submission, checks current policy and reserved pricing,
renews task leases, and never resubmits uncertain requests. `JobRunner` skips
`seo-sync` recovery; only `SeoRepository` owns those receipts and liabilities.
Fleet tenants run this same `canonry serve` runtime. The lightweight `apps/api`
entry point has saved reads but reports SEO execution unavailable without a runtime.
SEO completion does not trigger Aero or another paid workflow.

Feedback delivery requires a valid positive collector receipt with a non-empty id; HTTP success alone is not confirmation. `src/feedback.ts` preserves the explicit-submission path while telemetry is disabled, omitting the anonymous install id.

### Webflow structured data

Webflow draft writes accept a bounded local JSON document with `--structured-data-file`. The API and MCP receive JSON text. Keep `webflow schema-check` a live read.

Webflow image upload reads a bounded regular local file in the CLI and sends base64 using the public API. MCP receives only bytes. Draft Image attachments use site-owned asset IDs and separate placement alt.

## WordPress drafts

`wordpress posts` and `post` read WordPress live through the saved project connection. `create-post` requires a reference or explicit opt-out. `update-post` forwards the reviewed `revision` as `expectedRevision`. Keep file reads in the CLI and send content to the API. After an unknown outcome read the site before another write.
