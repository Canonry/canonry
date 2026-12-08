# Aero (built-in agent)

The SEO view context reads the selected trend metric, range, and optional search through the public stored trends endpoint. Saved refresh and market drill-ins use the public stored overview and market summary. Keep provider estimates separate from observed Search Console and AI citation/mention evidence. Profile writes, paid refresh/cancel and private operator receipt tools are excluded from Aero.

Canonry ships a built-in AI agent called **Aero**, built on
[`@earendil-works/pi-agent-core`](https://github.com/earendil-works/pi). Users
who already have their own agent (Claude Code, Codex, custom) can still
consume Canonry through the external-agent webhook.

## Built-in agent (native loop)

- **CLI**: `canonry agent ask <project> "<prompt>"` — one-shot turn. Streams
  `AgentEvent` lines to stdout (or JSON with `--format json`). Supports
  `--provider claude|openai|gemini|zai|openrouter` and `--model <id>`. `zai` is
  agent-only. Every provider resolves its models from pi-ai's catalog (for
  OpenRouter, a live one: see "Model tiers and upgrades") and
  authenticates with that vendor's own key (a proxied deployment can route
  Gemini through `GEMINI_BASE_URL` or Z.ai through `ZAI_BASE_URL`). The `deepinfra` provider was removed:
  config load and `--provider` reject it as removed (not unknown), and stored
  sessions it answered resume on the current provider (see "Model tiers and
  upgrades").
- **Dashboard**: bottom command bar (`AeroBar`) on every project-scoped
  route. SSE-streamed via `POST /api/v1/projects/:name/agent/prompt`.
- **Proactive**: `RunCoordinator` enqueues a synthesized `[system]` follow-up
  into the project's session after every `run.completed`; `SessionRegistry.drainNow`
  wakes the agent unprompted so insights/failures get analyzed without a
  user click.
- **Persistence**: one active `agent_sessions` row per project, with inactive
  conversations in `agent_conversations`. New/resume atomically archive the
  current transcript, model, and follow-ups; delete removes only that conversation
  and its compaction notes. Shared project notes survive. New replaces the active
  row and never re-keys it. `llm_usage_events` and `agent_tool_events` keep their
  conversation id through new, resume and archive: migration 165 dropped their
  foreign key to `agent_sessions`, which cannot follow an archived conversation.
  Delete keeps those rows and clears the id.
  pi-agent-core 0.86+ keeps the system prompt and tool declarations in the
  transcript as `role: 'system'` messages, and `state.systemPrompt` is read-only.
  Set the prompt with `setAeroSystemPrompt` (`runtime.ts`), which rewrites the one
  leading system message. System messages are never saved, archived, streamed
  over SSE or shown to viewers (`isSystemMessage`); they are rebuilt every turn. Migration 159 keeps the
  existing active transcript intact. Busy acquisition/streaming blocks switching.
  History routes live in `api-routes/agent-conversations.ts`, with injected runtime
  hooks. CLI: `agent conversations list|new|show|resume|delete`; MCP: the five
  `canonry_agent_conversations_*` tools. Native Aero excludes the three mutations
  so it cannot switch/delete its own context. See `docs/data-model.md`.
- **Memory**: durable project-scoped notes in `agent_memory` (key/value +
  source). Written via `remember` tool (or CLI / API), read via `recall`, and
  the N most-recent shared notes and active-conversation summaries are injected into the system prompt
  under a `<memory>` block so notes take effect immediately on next session.
  Hydrate is capped at 20 rows / 32 KB, oldest-first truncation. Keys with
  the `compaction:` prefix are reserved for summarized transcript slices.
- **Compaction**: once a transcript crosses `COMPACTION_TOKEN_THRESHOLD` or
  `COMPACTION_MAX_MESSAGES`, `acquireForTurn` awaits a one-shot summarizer
  (`pi-ai` `complete()` on the session's current model) that rolls the
  oldest half of the transcript into a `compaction:<sessionId>:<iso>`
  memory row, removes those messages from `agent.state.messages`, and
  rehydrates the system prompt so the next LLM call sees the summary in
  its `<memory>` block. Splits are snapped to user-message boundaries to
  avoid orphaning tool calls from their results. Concurrent compaction
  runs for the same project dedupe via an in-flight promise map.
  Summary trimming preserves complete UTF-8 characters within the 2 KB storage
  cap. Test compaction through a registered provider and the real session/SQLite
  flow, with exact prefix, tail and summary expectations, complete and partial
  multi-byte boundaries, and a provider-failure control that retains the transcript.
  Pin trigger edges independently at 399/400 non-system messages and
  59,999/60,000 estimated tokens. Test safe splits and provider errors through
  `compactMessages` with a registered provider; keep splitting and summarization
  helpers private.

## Current view and bounded execution

`runtime.ts` starts the default profile with authorized core tools, skill readers,
`aero_inspect_view`, and `aero_list_toolkits` / `aero_load_toolkit`. Loading a
kit updates the active pi context before the next model request. Rebuild the
catalog every turn, including permission downgrades; never preserve a loaded
write tool across a read-only turn. Remote read tools remain available.
The narrow `ads-operator` catalog stays eager.

`AgentPromptRequest` carries typed per-turn context and execution limits through
REST, CLI flags, and dashboard Copy as CLI. Resolve context through public API
reads before generation/compaction. Invalid identities must fail without silently
widening the selection. `view-context.ts` packs report/API evidence without
calculating metrics, preserves class denominators and missing states, and links
the selected evidence. The Agent Readiness view keeps its stable token
`view: 'site-health'`; its links use the canonical `/projects/<name>/agent-readiness`
page and `/api/v1/projects/<name>/agent-readiness/...` reads. Do not persist
context into the system-prompt snapshot.

Default execution limits are 30 tool calls / 180 seconds; hard maxima are 100 /
600 seconds. Count attempted calls, including invalid ones. Tool and research-time limits get
one final model request with all tools removed. Reserve up to 15 seconds (10%
of the deadline, at least 250 ms) for that answer; the total deadline still
stops the turn with an explicit partial-answer fallback. Provider failure during
wrap-up reports error even with that fallback; a user abort reports stopped.
Abort stops future calls; dispatched work may settle. Identical
local stored-read calls reuse the earlier result within one turn; live provider
reads, run/progress polling (including project overview and measurement data quality),
failures and external tools do not, and any other tool invalidates
the memo. Intact native stored-read pages expose short, turn-specific cursor
references in model-facing JSON only. Resolve them to the exact API token for
the same tool and original filters. Omitted filters inherit the issuing call;
explicit filters must match after schema defaults. Only limit/queryLimit/attemptLimit
may change. Inherit required scope before model-call argument validation.
Bound the references by the turn call budget and clear them on reset/end. Raw
API details, CLI/MCP cursors, external tools and cap-cut next cursors stay intact.
Supply UTC turn-start time after the static system prefix for each model request;
use its date/year for relative or omitted-year periods unless the user names a year.
Keep stored run/scan dates authoritative. The clock stays fixed within one turn,
refreshes on the next and never enters the persisted transcript.
SSE emits `aero_turn_status`; CLI and UI treat
missing `stream_close` as failure. Observe socket closure during acquisition too.
Transcript reads expose `isStreaming` so polling cannot erase live partial text.
Tool results persist small labels/durations, not full `details` payloads.

Tool surface:

- **Canonry state** (`src/agent/tools.ts` → `mcp-to-agent-tool.ts`) — every
  tool from `src/mcp/tool-registry.ts` minus the `AERO_EXCLUDED_MCP_TOOLS`
  set, connection-only tools, and Webflow toolkit operations that call providers or write state.
  Both operator and viewer Aero can read stored Webflow snapshots and changes. When the install manages
  answer-visibility sweeps (`SessionRegistry` `managedSweeps`, set by
  `server.ts`), every scope and profile also withholds
  `AERO_MANAGED_SWEEP_MCP_TOOLS` (run trigger and fill, schedule set and
  delete, apply config), and `canonry_run_cancel` refuses sweeps. The adapter strips the
  top-level `project` property from each tool's JSON schema and injects
  `ctx.projectName` at call time, so the LLM never sees raw project ids and
  cannot target the wrong project. Result: **adding an eligible tool to the MCP
  registry automatically makes it available to Aero — no second
  registration**. Tool intent surfaces via `tool_execution_start` events.
- **Skill docs** (`src/agent/skill-tools.ts`) — 2 tools (`list_skill_docs`,
  `read_skill_doc`) for progressive disclosure of bundled reference playbooks.
  These stay Aero-only because they read on-disk skill files, not API state.
  Ride in every scope. `SKILL.md` stays lightweight; detailed playbooks
  (workflows, regression diagnosis, reporting templates, integrations) load
  on-demand via slug. `portfolio-analysis` and `site-health` (Agent Readiness) cover Simple and
  Advanced interpretation. `seo-analysis` owns provider-neutral keyword and
  ranking prioritization from stored evidence; its source is
  `skills/aero/references/seo-analysis.md`. `agent-operations` is generated from
  `docs/agent-operations/v1.md` by `pnpm guide:sync` and ships through the same
  skill-doc reader; built-in Aero does not expose external MCP help/load tools.
  The Aero-only framing is a preface added by the generator, not guide text, so
  external hosts reading the guide, `skills/canonry/SKILL.md`, or the MCP
  resource never see Aero internals.
- **Aero tool profiles** (`src/agent/tools.ts`) — the default profile progressively exposes
  the local MCP-derived tool surface for the requested scope. The
  `ads-operator` profile narrows local state tools to an explicit typed
  allow-list for ads reads, durable lifecycle writes, and prep, and prepends `canonry_ads_operator_context`, an
  Aero-only context-packing helper that composes existing project overview,
  ads, doctor, and memory reads through `ApiClient`. It does not expose a new
  capability outside Aero; promote it to API/CLI/MCP only if operators need
  that exact bundle as a public contract rather than as a long-session prompt
  optimization.
- **Injected remote MCP tools** (`src/agent/remote-mcp.ts`), read-only tools
  loaded from external MCP servers configured via `config.externalMcpServers`
  (or the `CANONRY_EXTERNAL_MCP` env var, a JSON array of `{ url, token, label? }`).
  Loaded once per `SessionRegistry` lifetime (cached promise) and merged into
  each session's tool list in `acquireForTurn`, after local-scope/profile
  alignment. This is intentional: profile narrowing applies to the local
  Canonry tools, while injected remote tools are separately accepted only when
  their MCP annotations mark them read-only.
  See "Injected remote-MCP load path" below for the frozen transport + filter.

## Injected remote-MCP load path (OSS-A)

Aero can load tools from a REMOTE, externally-hosted MCP server injected via
config/env. This is a generic capability, no host names, no domain logic.

- **Frozen transport (the contract a remote MCP server must speak):**
  **token-gated MCP Streamable HTTP**, `StreamableHTTPClientTransport` from
  `@modelcontextprotocol/client`, with the bearer token
  carried in the transport's request headers (`Authorization: Bearer <token>`).
  The client probes the modern protocol and falls back to legacy initialization
  only for SDK-classified legacy responses. Authentication refusals, HTTP 5xx,
  network failures, HTTP timeouts and unreadable replies fail closed; they must
  never trigger a blind legacy retry.
  SSE is legacy and is NOT used. The remote server is platform/external code,
  never co-located in the OSS container; the injected env carries only
  `{ url, token, label? }` and Aero connects out. Per-tenant isolation is the
  token's responsibility (scoped server-side), NOT the container boundary.
- **Read-only filter (always applied):** a remote tool is adopted ONLY when it
  is read-only, keyed off the MCP `annotations.readOnlyHint === true` flag -
  AND its name is not in `remote-mcp.ts`'s `AERO_EXCLUDED_MCP_TOOLS`. Write
  tools and excluded tools never reach Aero.
- **Resilience:** a server that fails to connect or list its tools is logged
  and skipped; one bad server never aborts the whole load. No servers
  configured returns `[]` (default path is byte-identical to today).
- **Config:** `CanonryConfig.externalMcpServers?: ExternalMcpServerConfig[]`
  (`config.ts`), parsed from `CANONRY_EXTERNAL_MCP` (env wins over config.yaml)
  by `parseExternalMcpEnv`. Malformed/non-array/entry-missing-url-or-token
  values are ignored fail-soft.
- **Seam:** `loadExternalMcpTools(servers, opts)` is the async load function.
  `createAeroSession` stays synchronous; the registry awaits the load in its
  already-async `acquireForTurn` and merges the returned tools into
  `agent.state.tools`. `opts.connect` is the test injection point (the
  InMemory transport replaces the production StreamableHTTP transport).

## Generic system-prompt append seam (OSS-D)

`appendSystemPromptExtras(base, env?)` (`session.ts`) appends
`AERO_SYSTEM_PROMPT_APPEND` (inline) and/or the contents of
`AERO_SYSTEM_PROMPT_FILE` (a mounted file path) AFTER the base soul+SKILL
prompt, separated by a divider. Empty by default => byte-identical. Generic, no
product vocabulary. It lives inside `loadAeroSystemPrompt`, so it covers BOTH
the one-shot `createAeroSession` default path and the registry (which builds on
`loadAeroSystemPrompt`, then layers the `<memory>` block AFTER, so the appended
rules frame the task and precede per-session memory). A `systemPromptOverride`
(tests / explicit full control) deliberately bypasses it. A missing/unreadable
file is skipped, never breaking the agent. The FILE variant exists so a multi-KB
prompt is mounted, not crammed into a single `-e` arg.

## Evidence-safe tool-result truncation (OSS-C)

`truncateToolResult` (`mcp-to-agent-tool.ts`) renders a tool result as
COMPACT JSON (no indent: indenting cost about 40% more characters for the same
rows) under the 20 KB cap WITHOUT cutting a row mid-structure. The previous
guard blind-sliced the serialized JSON, which could split an array element
halfway (invalid JSON) and silently drop a cited evidence row mid-object. Now:
an object whose largest field is an array drops WHOLE trailing rows and stamps
`__truncated` + `__omittedRows`; a top-level array is wrapped as `{ items,
__truncated, __omittedRows }`; fields without room are omitted explicitly
in a bounded JSON projection. Oversized standalone
strings and object string fields retain marked partial prefixes under
`__truncation.slicedKeys` with exact kept/total character counts; never treat these
as complete quotations. Array rows stay whole, except a remote result's
row that no whole-row cut can show (below). Bounded display paths and a separate
metadata budget prevent long map keys from erasing retained totals and rollups.
Every retained whole row stays byte-intact;
the programmatic `details` envelope is never trimmed, only the model-facing
text.

When other lists sit beside or inside the largest one, a staged fair-share trim
competes with the largest-array cut, and whichever keeps more outer rows wins.
It shrinks lists evenly (longest first) in stages: lists over 25 rows down to
25, then per-row detail lists down to 1 entry per row, then every top-level
list (rollups such as markets and rankings included) down to 1 row, then detail
to 0, then top-level lists to 0, scalar lists last. A refill pass then hands
rows back to earlier stages, so a short rollup is never emptied or cut below a
longer list. Omission markers (`__truncated`, `__omittedRowsByField`) sit on
each owning object.

Every cut is named under `__truncation` (`keptItems` "<kept> of <total>" for
paths that lost rows, `droppedKeys` for paths emptied). When rows are cut from
a list whose owner carries a page cursor (`nextCursor`, `nextOffset`,
`nextPageToken`, `next_cursor`), the cursor is left as the tool sent it and
`__truncation.cursors` says it skips the cut rows and what `limit` to re-request
with. Lists the TOOL itself returned partially (its own total above the rows,
or `truncated: true`) are named under `__partialLists`, always the FIRST key,
whether or not the cap cut anything. A bare `total` at the result root counts
its one uncounted list, the page of an offset-paged read (`{snapshots, total}`,
`{project, runId, total, pages}`). Below the root, a bare parent `total` is a
list total only with collection evidence: a cursor, explicit truncation flag, or conventional
`items`/`rows`/`results` key. Named list totals remain authoritative; a page
population total never implies that complete aggregate reason buckets are partial.
Intact pages carry a `__pagination` note
with the shown count, population and next cursor. Portfolio `pageList` owns the
root cursor for exactly its selected list, including nested mention rankings or
answer evidence; sibling summaries can disclose partial counts but never claim
that continuation. Cap-cut pages are marked
incomplete and must be re-requested from the original cursor with a smaller
limit. A result with no partial list or next cursor serializes byte-identical
to plain compact JSON. Remote tool results use the same structured truncation
while preserving the complete programmatic envelope. Multi-block protocol content
is keyed only in model-facing output so long text blocks can retain marked
prefixes without splitting native structured evidence rows. When a whole-row
cut would drop a remote row it can never show (a fetched document alone over the
cap, or a first row with no room left for it whole),
`truncateToolResult(shown, { partialRows: true })` shows that row in part and
names its cut fields under `slicedKeys` and `droppedKeys` (`results[0].markdown`).
The choice is made per list, so `images`, `warnings` or whole rows before the
document do not keep it out; smaller siblings are shown first and the document
gets the remaining room. `__partialLists` and `__pagination` stay the first keys,
and an owner whose list lost rows carries `__truncated`, so its cursor reads as
incomplete. Native results never get partial rows.

A misspelled tool name is corrected before pi prepares the call: the
`agent.streamFunction` wrapper (`runtime.ts`) renames a tool call to the one VISIBLE
tool within a small edit distance (never toward a hidden or disallowed tool),
and the tool-result message records the name the model wrote as
`aeroRequestedToolName`. Without a unique visible match, the refusal names the
likely tool ("Did you mean ...?"), including which toolkit to load first.
A deprecated MCP name (`DEPRECATED_MCP_TOOL_ALIASES`, e.g.
`canonry_technical_aeo_score`) is never in Aero's catalog
(`AERO_EXCLUDED_MCP_TOOLS`), but a transcript saved before the rename still
shows it. The same wrapper resolves it to its canonical tool
(`canonry_agent_readiness_score`) under the same rules: a visible read runs
renamed, and otherwise the refusal says "X is now Y" and which toolkit to load;
a deprecated write is never renamed.

System prompt is composed from `skills/aero/soul.md` (identity/voice/values)
+ `skills/aero/SKILL.md` (task rules). Soul is prepended so identity frames
the task instructions. Both files ship in `assets/agent-workspace/skills/aero/`.
The `<memory>` hydrate block is appended at session-build time by
`SessionRegistry.buildHydratedSystemPrompt` — the DB row keeps the raw
(unhydrated) installed prompt snapshot. Cold hydration and idle
`acquireForTurn` adopt the current bundled skill plus configured prompt
appends without clearing the transcript, queued follow-ups, or durable notes.
Busy turns keep their existing prompt. Skill updates therefore do not require
operators to delete their conversations.

## Disabling Aero

This is the full kill switch. For an install that wants an agent it can ask but
never one that starts talking on its own, see "Prompt-only Aero" instead.

Aero is enabled by default. Set `agent.mode: 'disabled'` in
`~/.canonry/config.yaml` (or `CANONRY_AGENT_DISABLED=1` in the environment;
env wins, `=0` forces it back on) to turn the agent OFF entirely — the
proactive auto-wake on `run.completed`, the `SessionRegistry`, and the
interactive agent routes (`/projects/:name/agent/*`) + `canonry agent ask` are all skipped. `server.ts`
resolves this once at boot via `resolveAgentEnabled(process.env, config)`
(`src/agent-config.ts`) and guards the three Aero wiring points. Data syncs,
intelligence, and notifications are unaffected. Note it stops only the
*automatic* per-run agent stream — the on-demand `analyze`-tier recommendation
`explain` / `brief` routes (Sonnet) still bill on explicit user action.

## Who can use Aero

`agent-routes.ts` calls `requireInstanceAdministrator` on every route it mounts,
so the whole agent surface is administrator-only: transcript, providers, memory,
reset and prompt. A signed-in viewer is refused with 403 even on the reads, and
`AeroBarHost` in the dashboard renders nothing for one. Installs with no accounts
report full access and keep the bar, which is the single-operator case.

The gate runs before `resolveProject`, so a refused caller gets the same 403
whether or not the project exists and cannot use it to probe which projects an
install has.

Two reasons the reads are gated rather than trimmed. There is one Aero session
per project, so the transcript is the operator's conversation rather than
metadata about it, and memory holds operator notes plus the compaction summaries
Aero writes of that transcript. And Aero's tools run with the INSTALL ROOT key
(`server.ts` builds its `ApiClient` from `config.apiKey`, which carries the
wildcard scope, and the per-turn tool scope is read off the request body), so
reaching the prompt route at all means acting with the operator's authority
rather than your own.

### Why the gate asks two questions

`requireAdminSession` reads a role, and an API key carries none, so it passes
every key. `requireInstanceAdministrator` also requires full-instance wildcard
authority, including for credentials delegated by an administrator. Read-only
and project-scoped grants fail this check. Without it, a project-scoped read-only
key (the shape handed to an outside integration) would read the operator's
conversation and memory, and a project-scoped wildcard key would reach the prompt
route and drive the install root key from a credential deliberately narrowed to
one project.

### Model identity

Which provider and model answer is administrator knowledge, and it leaks from
more than the agent routes. `GET /agent/providers` is refused rather than
trimmed, because a filtered list still discloses which providers exist and which
one is configured. `GET /doctor` carries no administrator gate of its own (the
generic role gate refuses a viewer only on write methods), so the
`config.agent-providers` check consults `ctx.callerIsInstanceAdministrator` and
returns `agent-providers.restricted`, with no summary count and no details, to
anyone who is not an install administrator.

## Prompt-only Aero

`SessionRegistry` also pauses automatic wakes for 24 hours after a provider auth
or billing failure, shared across projects using that provider and credential.
The durable hold in `agent_provider_cooldowns` skips new wake notifications; stored runs remain available.
Manual prompts bypass it; a successful request begun after the current failure
can clear it. Each model call tracks its actual credential, including config
reloads within a turn, and an older in-flight success cannot clear a newer hold.
A replacement key has its own hold. Only the provider/credential digest, failure
identity, safe reason and expiry are stored; credentials and raw provider errors
never enter this table. Restarting the server preserves the hold. The
`provider.background-paused` log and existing `GET /projects/:name/agent/providers`
response (`backgroundPause` per provider) give the reason, retry time and recovery
action; `canonry agent providers <project>` prints the same recovery instructions.
Null means no active hold for the current credential, not a successful live check;
older hosts may omit the field. Reading this state never calls the provider.
Pause storage is best effort: a failed write retains an in-process hold and
warns that it could not survive restart, without replacing the provider's result.
Recovery must observe both an unsaved hold and its durable predecessor before
clearing them; a newer unsaved failure retains the predecessor's restart protection.
A failed recovery delete preserves the successful manual answer and keeps the
hold until recovery can be saved. An unreadable store omits `backgroundPause`
instead of claiming there is no hold.

Aero wakes itself after every `run.completed`. To keep the agent fully usable but
never self-starting, set `agent.mode: 'prompt-only'` in `~/.canonry/config.yaml`,
or `CANONRY_AGENT_PROMPT_ONLY=1` in the environment (env wins; `=0` forces the
wake back on even when config sets prompt-only). Resolved by
`resolveAgentProactiveEnabled` in `src/agent-config.ts`, the same way
`resolveAgentEnabled` resolves the kill switch.

Prompt-only is not a second kill switch. The routes stay mounted, the dashboard
bar still works for administrators, and `canonry agent ask` is unchanged. What
goes away is the unattended turn after each run, and with it the per-run agent
spend and any transcript entry nobody asked for.

The `SessionRegistry` is the enforcing layer, not just the caller. With
`proactive: false`, `queueFollowUp` and `drainNow` are no-ops, `consumePending`
returns nothing, and `getOrCreate` leaves a persisted `follow_up_queue` untouched
rather than migrating it into pending. Without that last part, a follow-up queued
under an earlier mode would be bundled in front of the next thing an operator
typed. The queue is left intact rather than cleared, so turning the wake back on
does not cost the operator those events.

`agent.mode` is therefore a three-state field, held on one key so the states stay
mutually exclusive: absent (enabled and proactive), `prompt-only` (enabled, never
self-starting), and `disabled` (off entirely).

## Model tiers and upgrades

`PROVIDER_MODELS` maps each provider to an agent, analyze and classify model, and
`AGENT_PROVIDERS[x].defaultModel` derives from the agent tier
(`validateAgentProviderRegistry` throws if they desync). Every provider resolves
models from pi-ai's catalog. Each provider uses its newest low-cost model for all
three tiers (`claude-haiku-5-5`, `gpt-6-luna`, `gemini-3.5-flash-lite`,
`glm-5.3-flash`, `openai/gpt-6-luna`).

`AGENT_MODEL_CHOICES` is the short list the Aero picker offers per provider: the
default first, then one to three stronger current models. `/agent/providers`
serves it as `models` on every provider (a pinned `agent.model` outside the list
is listed first); the picker adds an "Other model ID" box for anything else.
Validation requires every listed ID to be in pi-ai's bundled catalog. Keeping
defaults current is a code change: when bumping pi-ai, revisit `PROVIDER_MODELS`
and `AGENT_MODEL_CHOICES` together. Nothing switches a conversation's model on
its own: a conversation keeps the model it started with, and a new default
reaches new conversations only.

OpenRouter's entry in that catalog is live. `openrouter-models.ts` replaces pi's
fixed OpenRouter provider (`MutableModels.setProvider`) with one that keeps pi's
auth, stream, image and classifier transports and its bundled models, and adds
each model from Canonry's shared OpenRouter catalog (`provider-model-catalog.ts`,
the one sweeps use: one fetch, one hour) that the bundled list lacks, as an
`openai-completions` model at pi's OpenRouter base URL with the catalog's limits,
prices, modalities and reasoning flag (captured by `provider-openrouter`'s
`listModels`). A live-only reasoning model maps thinking `off` to null, as pi's
bundled reasoning models do, so a turn with thinking off sends no `reasoning`
field and OpenRouter applies the model default (without the map, pi sends
`effort: "none"`). Bundled models keep pi's own map. The list changes only
through pi's `refreshModels`/`publish`. `server.ts` connects the catalog, read
with the key Aero uses: the registered sweep connection, or an
`OPENROUTER_API_KEY`-only key through `providerModelCatalog.orUnregistered` (same
cache entry; sweeps and `GET /settings` still see no OpenRouter provider). With
no catalog connected, or while it cannot be read, the bundled list stands.
`refreshAgentModels(provider)` runs before a model is resolved (operator and
viewer turns, the analyze tier, discovery classification, doctor's
`describeAgentPin`) and reads the cache unless it expired, so a turn
never adds a fetch. Validation never rejects a well-formed OpenRouter ID for
missing from the bundled list (`validateAgentProviderRegistry`,
`isAgentModelAccepted` for `classification.model`). `isAgentModelUnchecked`
names the case where no live list is loaded: doctor does not report such a pin
as invalid, and `resolveTurnModel` keeps such a stored model without rewriting
the row, so the turn fails naming the model instead of moving the conversation
to the default. That carry needs an OpenRouter key: with none, the list can
never load, so the turn takes the default and fails with the missing-key error.
The OpenRouter default
(`openai/gpt-6-luna` for every tier) must stay in pi-ai's bundled list so it
resolves offline.

OpenRouter uses `providers.openrouter.apiKey` or `OPENROUTER_API_KEY` for Aero,
domain categorization and routed Jev. Aero defaults to the provider's agent tier;
`agent.model` never inherits the model selected for visibility sweeps.
`aeroStreamFn` retains the shared OpenRouter connection slot until the stream's
terminal result. `completeOnce` shares that gate across model routes; canceled
queued calls are removed before dispatch. Other providers retain their transport.
Discovery's independent `classification.provider` / `classification.model` selects
the generative classify tier. Sentiment has its own pinned decision evaluator and
does not use the generative classify tier. See `docs/sentiment.md`.

A session persists its provider and model id as provenance. Future
default-model upgrades use a new versioned migration rather than repeatedly
replacing stored models during hydration. A stored provider Canonry no longer
ships (rows written by the removed `deepinfra` provider) keeps its transcript
and resumes on the pinned or auto-detected provider. With no key to detect, the
turn fails with the fresh-install message, proactive wakes are refused rather
than queued, and the row keeps its provider and model, so the first key added
later is the one it resumes on.

`agent.provider` / `agent.model` in config.yaml pin the model Aero reasons with.
`SessionRegistry.resolveTurnModel` picks the model for every turn and every
hydration, in this order: an explicit request's provider/model (that turn only),
then the pin, then the session's stored model. The stored model therefore
decides only on an unpinned install when the request names nothing, which keeps
an unpinned override sticky across boots as before. Naming the pinned provider
gets `agent.model`, whatever ran last, and a model id never crosses providers.
Removing a pin leaves existing sessions on their stored provider until the
conversation is deleted. A turn the pin sent to a provider with no key is
refused before it starts, with an error naming `agent.provider`, and doctor's
`config.agent-providers` check warns on an unkeyed pin or an unresolvable
`agent.model`. The dashboard never saves a conversation's stored provider as its
own choice, because an explicit provider outranks the pin.

`agent.reasoning` sets how hard Aero asks the model to reason on every turn
(`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`).
`createAeroSession` passes `resolveAgentReasoning` (`src/agent-config.ts`) to
pi-agent-core as `thinkingLevel`: `CANONRY_AGENT_REASONING`, then the config,
then `defaultAgentReasoning` in `providers.ts`: `PROVIDER_DEFAULT_REASONING`
(`low` for OpenAI, `off` elsewhere), and for an OpenRouter model its direct
provider's level by vendor prefix (`openai/` runs at `low`). pi-ai clamps a
level the model does not support. Change a provider's default only after
measuring it on the analyst eval: pi-agent-core
defaults to `off`, and at `off` GPT-6 Luna answered far fewer eval turns
correctly and used about twice the tool calls.

## External agents (webhook lifecycle)

`canonry agent attach <project> --url <webhook-url>` registers an agent
webhook subscribing to `run.completed`, `insight.critical`, `insight.high`,
`citation.gained`, `mention.gained`. Idempotent — skipped if one already exists on the project.
`canonry agent detach <project>` removes it. The event list is `AGENT_WEBHOOK_EVENTS` in `src/agent-webhook.ts`.

## Agent file rules

Aero's rules live in `src/agent/AGENTS.md` (see "Agent layer (Aero)" below). These file-level rules stay here:

- `src/agent-config.ts` — `resolveAgentEnabled(env, config)`, the Aero kill-switch, plus `resolveAgentProactiveEnabled(env, config)`, the prompt-only switch (`agent.mode: 'prompt-only'` / `CANONRY_AGENT_PROMPT_ONLY`) which keeps every interactive surface and removes only the self-wake. Resolves whether the built-in agent runs from `CANONRY_AGENT_DISABLED` env layered over `agent.mode: 'disabled'` in `config.yaml` (env over config; `=1`/`true` off, `=0`/`false` force on). `server.ts` reads it once at boot and guards the three Aero wiring points: the `SessionRegistry`, the proactive run-completion wake, and the interactive agent routes. Does not touch data syncs / intelligence / notifications.
- `src/agent/session-registry.ts` — hybrid session registry — in-memory `Map<project, Agent>` + durable `agent_sessions` row per project. Handles hydration, persistence, follow-up queueing, post-`agent_end` auto-drain, and the `<memory>` hydrate block appended to every new session's system prompt. `acquireForTurn` is async and awaits transcript compaction before returning.
- `src/agent/memory-store.ts` — CRUD helpers for `agent_memory`: `listMemoryEntries`, `upsertMemoryEntry`, `deleteMemoryEntry`, `loadRecentForHydrate`, `writeCompactionNote`. Enforces the 2 KB value cap and the `compaction:` reserved-prefix rule.
- `src/agent/compaction.ts` — transcript compaction — `shouldCompact` and `compactMessages`, which persists the summary as a `compaction:` memory row and returns the kept suffix. Private helpers snap to user-message boundaries and summarize through pi-ai. `src/agent/compaction-config.ts` holds the tuning constants for compaction — token threshold, target ratio, preserved-tail size, max-messages hard cap.
- `src/agent/token-counter.ts` — `estimateMessageTokens` / `estimateTranscriptTokens`: chars/4 heuristic handling user/assistant/toolResult content shapes. Used only to decide when to compact, not to enforce provider limits.
- `src/agent/tools.ts` — thin wrapper around `mcp-to-agent-tool.ts`: `buildReadTools(ctx)` and `buildAllTools(ctx)` delegate to `buildMcpAgentTools(canonryMcpTools, ctx)`. Adding a new tool to `mcp/tool-registry.ts` automatically exposes it to Aero — no separate registration in this file.
- `src/agent/mcp-to-agent-tool.ts` — adapter that converts every `CanonryMcpTool` into a pi-agent-core `AgentTool`. Strips `project` from the LLM-visible schema and injects `ctx.projectName` at call time. `AERO_EXCLUDED_MCP_TOOLS` lists tools that ride the registry but should not reach Aero (e.g. `canonry_agent_clear` — Aero must not erase the operator's transcript). `AERO_MANAGED_SWEEP_MCP_TOOLS` is withheld as well when `managedSweeps` is set, and on those installs `canonry_run_cancel` looks the run up and refuses answer-visibility sweeps.
- Google and Bing connection setup stays with the operator's MCP client. Native Aero excludes the OAuth starts, property-selection writes, and account-wide Search Console and Bing site discovery.
- `src/agent/tool-result-units.ts` — before truncation, renders every number a tool's OpenAPI response schema declares a ratio (`x-unit`) as `formatPercent` text, so Aero never reads a bare 0..1 value as a percent (a 0.0207 share once came out as "0.02%"). Only `content` changes; `details` keeps the raw value.
- `src/agent/viewer-sessions.ts` — `ViewerAeroSessions`, the viewer lane behind `agent.allowViewers`. One in-memory conversation per (project, viewer), never the operator's `agent_sessions` row, memory or compaction. Each turn mints a read-only key delegated to the viewer (`mintViewerAeroKey`, revoked on release, orphans revoked at boot), so tool calls carry the viewer's authority rather than the root key. `buildViewerAeroTools` drops write tools, live paid reads (`AERO_VIEWER_EXCLUDED_MCP_TOOLS`), the `agent` tier and `requiresOperator` tools, and the managed-sweep set. Viewer turns load toolkits on demand like operator turns, with the tools the project shape names (`project-shape.ts`) pinned visible, and the operator's default turn limits. Loading a toolkit unloads the oldest others rather than exceed `MAX_VISIBLE_TOOLS` (128, a common provider function limit). The routes in `agent-routes.ts` serve a signed-in viewer from this lane only when it is constructed; every other caller still meets `requireInstanceAdministrator`. With `chatgpt.planUsage`, a viewer who connected their ChatGPT plan is funded by it (`chatgpt-plan.ts`): the plan stream is handed to `createAeroSession` so Aero's runtime wraps it (never assign `streamFunction` afterwards), `applyChatGptPlanTurn` sets the OpenAI-pinned model, per-request token and namespaced payload each turn, a funding change starts a fresh conversation, and a failed plan turn never falls back to the install's key. Only the `CHATGPT_AERO_ERRORS` messages pass the viewer's error redaction.
- `src/agent/remote-mcp.ts` — `loadExternalMcpTools(servers, opts)`, the injected remote-MCP load path. For each configured `{ url, token, label? }` it connects to a REMOTE MCP server over the FROZEN transport (bearer-gated MCP Streamable HTTP, `connectStreamableHttp`), `listTools()`, and adapts each tool into an `AgentTool` (mirroring `mcp-to-agent-tool.ts`). Read-only filter: a remote tool is adopted ONLY when `annotations.readOnlyHint === true` AND its name is not in the local `AERO_EXCLUDED_MCP_TOOLS` set. Fail-soft: a server that fails to connect/list is logged and skipped, never throwing the whole load; no servers configured returns `[]`. A remote call that comes back as a `CallToolResult` with `isError: true` (the MCP SDK returns a failed call rather than throwing) is returned as a failed `AgentToolResult`, so the model, `agent_tool_events` and the dashboard see an error; the content the model reads is unchanged. The transport is the contract a remote MCP server must speak (see "Injected remote-MCP load path" in `src/agent/AGENTS.md`).
- `src/agent/skill-tools.ts` — 2 skill-doc tools (`list_skill_docs`, `read_skill_doc`): progressive disclosure of bundled reference playbooks. Ride in every scope.

## Key files

- `packages/canonry/src/agent/runtime.ts` — progressive schemas and execution budgets
- `packages/canonry/src/agent/view-context.ts` — authoritative view evidence
- `packages/canonry/src/agent/session.ts` — `createAeroSession` (pi integration)
- `packages/canonry/src/agent/openrouter-models.ts`: the live OpenRouter provider installed into `aeroModels` (see "Model tiers and upgrades")
- `packages/canonry/src/agent/pi-models.ts` — the one pi-ai model collection (`aeroModels`: the built-in catalog, with OpenRouter's provider replaced by `openRouterModels`), the Agent's `aeroStreamFn`, and `completeOnce` for one-shot calls. Every request gets 2 retries (pi 0.76 made it 0), an output cap of min(model max, 32K) (streaming used that cap before pi 0.74; one-shot calls now get it too, where each API used to apply its own default), and a `canonry` User-Agent instead of pi's, which names the host OS and architecture. The other SDK headers that name the host are removed per API (`HOST_HEADERS`): X-Stainless-OS, -Arch and -Runtime-Version are nulled on the Anthropic and OpenAI APIs (zai included), where a null drops the SDK default, and Gemini's `x-goog-api-client`, which carries the Node version, is overwritten with `canonry`, since pi drops a null header before @google/genai sees it. A caller's explicit header still wins. `test/agent-request-headers.test.ts` checks every provider's real catalog model against a local server.
- `packages/canonry/src/agent/session-registry.ts` — hybrid in-memory + DB registry
- `packages/canonry/src/agent/tools.ts` — thin wrapper that exposes the entire MCP tool registry to Aero via `mcp-to-agent-tool.ts`
- `packages/canonry/src/agent/mcp-to-agent-tool.ts` — adapter; new MCP tools flow into Aero with no second registration
- `packages/canonry/src/agent/agent-routes.ts` — Fastify SSE endpoints
- `apps/web/src/components/shared/AeroBar.tsx` — dashboard UI

## Commands

```bash
canonry agent ask <project> "<prompt>"               # one-shot turn against built-in Aero
canonry agent ask <project> "<prompt>" --provider zai --format json
canonry agent attach <project> --url <webhook-url>   # subscribe an external agent to run/insight events
canonry agent detach <project>                       # remove the agent webhook
canonry agent memory list <project>                  # list Aero's durable project-scoped notes
canonry agent memory set <project> --key <k> --value <v>    # upsert a note (2 KB max)
canonry agent memory forget <project> --key <k>      # delete a note
```

Aero exposes the seven stored sentiment read tools in administrator and viewer
turns. `canonry_sentiment_configure` and `canonry_sentiment_backfill` stay excluded
from native Aero because they can start paid classifier work; API, CLI and
external MCP retain those operator actions.

Provider settings mutations (including override resets and optional Local-key
removal), disconnect, reload and the connection test (`canonry_provider_test`,
which spends on the operator's provider account) stay excluded from native Aero.
Aero's copy of the operations guide names the ones the guide offers
(`AERO_PREFACE` in `scripts/sync-agent-operations.mjs`). External MCP, CLI and
API retain these explicitly authorized operator actions.
