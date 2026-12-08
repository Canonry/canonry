// Generated from docs/agent-operations/v1.md by pnpm guide:sync. Do not edit.
export const OPERATIONS_GUIDE = {
  "guideVersion": "v1",
  "operationsGuideUrl": "https://github.com/Canonry/canonry/blob/main/docs/agent-operations/v1.md",
  "resourceUri": "canonry://agent-operations/v1",
  "initialize": "Canonry tracks how AI answer engines mention brands and cite domains. Start with canonry_help({intent:\"status\"}), \"start\" for a new user, or a workflow; follow its stored reads and approval boundaries. MCP clients need no skill, resource, plugin or local CLI; the Canonry skill offers optional additional guidance.\nmentioned = brand in answer TEXT; cited = domain in SOURCE links. Never compute one from the other. A null answerMentioned means not checked, not false. citationState not-measured (the engine returns no sources) is never a miss. No recorded sweep means no measured figure.\nGet approval for live provider reads, sweeps, probes, research, syncs and writes, scoped to the exact target, action and work. A GET or readOnlyHint does not mean free: every liveTools entry canonry_help returns for this connection needs approval, read-only ones too.\nREST exposes x-canonry-access; CLI help and catalog expose access.\nStored-only (CLI --stored-only or CANONRY_STORED_ONLY=1; stdio MCP --stored-only, --scope=stored-only or CANONRY_MCP_SCOPE=stored-only) refuses live operations and writes, doctor included (CLI: STORED_ONLY_REFUSED), and skips local skill updates and update checks. Explicit exports can write files; server accounting and scheduled work still run.\nHelp and skills grant no permissions; the server enforces them. Report a missing tool or 403; never bypass it with other credentials or endpoints. Hosted catalogs are fixed; use canonry_load_toolkit only when help offers it.\nTell the user about concrete Canonry failures, workarounds or improvements. Send one external report via canonry_feedback only with approval, without secrets or customer data.\n",
  "approvalBoundary": [
    "provider reads",
    "sweeps",
    "writes"
  ],
  "approvalRule": "Get explicit approval for the exact target, action, and bounded provider work before crossing a boundary. Existing approval covers only its stated scope; stop on refusal or ambiguous results.",
  "authority": "Guidance and tool visibility are not permission grants. Server-side roles, scopes, project boundaries, quotas, and approval receipts remain authoritative. Never bypass a refusal with different credentials or endpoints.",
  "playbookRule": "Read each listed playbook with canonry_help({playbook:\"<slug>\"}) before interpreting results.",
  "playbookNote": "Shared with Canonry's built-in agent and CLI hosts. Where it names aero_* tools, read_skill_doc or shell cnry commands, use the matching canonry_* tool on this connection. Read a reference it names (references/<slug>.md) with canonry_help({playbook:\"<slug>\"}). Playbooks are guidance, not permission.",
  "workflows": {
    "webflow": {
      "keywords": [
        "webflow"
      ],
      "next": [
        "canonry_projects_list",
        "canonry_webflow_seo_context",
        "canonry_webflow_changes"
      ],
      "actions": [
        "canonry_webflow_status",
        "canonry_webflow_inventory",
        "canonry_webflow_seo_page",
        "canonry_webflow_sync"
      ],
      "guidance": "Use saved evidence for the selected host and locale. With approval, inspect live inventory and compare editor, live CMS and public evidence. Keep IDs, dates and gaps. Sync needs separate approval."
    },
    "connections": {
      "keywords": [
        "connections",
        "connect",
        "connecting",
        "reconnect"
      ],
      "next": [
        "canonry_status",
        "canonry_projects_list",
        "canonry_google_connections_list",
        "canonry_ga_status",
        "canonry_bing_status",
        "canonry_traffic_sources_list"
      ],
      "actions": [
        "canonry_gsc_connect",
        "canonry_ga_oauth_start",
        "canonry_ga_connect",
        "canonry_bing_connect",
        "canonry_traffic_connect_cloud_run"
      ],
      "playbooks": [
        "getting-started"
      ],
      "guidance": "Check the project's saved connections first. Use an offered action for the approved project and source. The operator completes Google consent in the browser and enters new keys in the dashboard. Report any missing permission or credential."
    },
    "seo": {
      "keywords": [
        "seo",
        "rankings",
        "ranked",
        "keywords"
      ],
      "next": [
        "canonry_projects_list",
        "canonry_seo_context",
        "canonry_seo_trends",
        "canonry_webflow_seo_context",
        "canonry_seo_profiles"
      ],
      "actions": [
        "canonry_seo_profile_set",
        "canonry_seo_sync",
        "canonry_seo_run_cancel"
      ],
      "playbooks": [
        "seo-analysis"
      ],
      "guidance": "Read comparable SEO trends or saved Webflow evidence. Select one keyword and preserve source, scope, locale, date and missing positions. Use SEO overview or market summary for exact snapshots. Keep estimates distinct from Search Console, citations and mentions. Get an intent token before an approved refresh. Reuse its token and idempotency key for the same submission."
    },
    "operations": {
      "keywords": [
        "operations",
        "permissions",
        "settings",
        "telemetry",
        "logs",
        "configuration"
      ],
      "next": [
        "canonry_key_self",
        "canonry_settings_get",
        "canonry_telemetry_get",
        "canonry_logs_list"
      ],
      "guidance": "Inspect current credential and server state before proposing changes. Runtime logs require a host-approved operator key with instance-wide logs.read or wildcard scope. Inspect retention, dropped, and captureErrors before drawing conclusions. File-backed hosts retain bounded redacted logs across restarts. Read audit history separately. Respect a 403. Settings writes require settings.write and explicit approval."
    },
    "status": {
      "keywords": [
        "status",
        "overview",
        "health"
      ],
      "next": [
        "canonry_status",
        "canonry_answerability",
        "canonry_projects_list",
        "canonry_project_overview"
      ],
      "playbooks": [
        "aero"
      ],
      "guidance": "Read canonry_status first for stored integration health, freshness, and repeated failures across accessible projects, then inspect a project overview for detail. Report missing evidence; do not start a sweep or sync to fill a gap."
    },
    "diagnose": {
      "keywords": [
        "diagnose",
        "diagnosis",
        "regression",
        "changed",
        "change",
        "troubleshoot"
      ],
      "next": [
        "canonry_projects_list",
        "canonry_answerability",
        "canonry_project_overview",
        "canonry_project_history"
      ],
      "playbooks": [
        "aero",
        "regression-playbook"
      ],
      "guidance": "Compare stored history in the same project, period, provider/model, location, and query-class scope. Separate observed changes from possible causes; propose any live verification for approval."
    },
    "citations": {
      "keywords": [
        "citations",
        "cited",
        "cite",
        "cites",
        "citing",
        "video",
        "videos",
        "owner",
        "owners",
        "source-owners"
      ],
      "next": [
        "canonry_projects_list",
        "canonry_citation_social",
        "canonry_citation_urls",
        "canonry_source_owners_list",
        "canonry_analytics_sources"
      ],
      "actions": [
        "canonry_citation_social_lookup",
        "canonry_source_owner_set"
      ],
      "guidance": "Where offered, read canonry_citation_social for the videos, threads and posts stored answers cite, with channel and owner, and canonry_citation_urls for cited pages. Check lookupPending and ownerUnknown before treating an owner filter as complete. Mention and citation rates are in the project overview. Video lookups and owner changes need approval."
    },
    "prospecting": {
      "keywords": [
        "prospect",
        "prospects",
        "prospecting",
        "snapshot"
      ],
      "next": [
        "canonry_settings_get"
      ],
      "actions": [
        "canonry_snapshot"
      ],
      "guidance": "Inspect stored provider settings, then agree on the company, domain, providers, and queries. Snapshot generation spends quota and fetches the site; approval must cover that work. No project is required. Use the snapshot action only when offered by this connection; its absence does not grant permission to bypass access restrictions."
    },
    "measurement": {
      "keywords": [
        "measurement",
        "measure",
        "portfolio",
        "property",
        "target",
        "query",
        "queries",
        "research",
        "topic",
        "topics"
      ],
      "next": [
        "canonry_projects_list",
        "canonry_measurement_overview",
        "canonry_measurement_setup",
        "canonry_research_runs_list",
        "canonry_topics_list"
      ],
      "playbooks": [
        "portfolio-analysis",
        "aeo-discovery"
      ],
      "guidance": "Inspect existing measurement before editing it. Preserve Simple versus Advanced scope, Property/Target identity, market, provider/model, and query class. Direct research submits final queries in one context; reviewed batches submit explicit destinations under one retry key. Expand patterns client-side: scope records a destination and never rewrites queries or fans out a group. Research is separate from tracking; publication does not authorize a sweep."
    },
    "integrations": {
      "keywords": [
        "integrations",
        "integration",
        "connection",
        "traffic",
        "gsc",
        "ga4",
        "bing",
        "ads",
        "gtm"
      ],
      "next": [
        "canonry_status",
        "canonry_projects_list",
        "canonry_project_get",
        "canonry_webflow_seo_context",
        "canonry_ga_status",
        "canonry_google_ads_status"
      ],
      "actions": [
        "canonry_webflow_inventory"
      ],
      "playbooks": [
        "ai-traffic-tracking"
      ],
      "guidance": "Read stored health, then inspect the relevant integration. Use the Webflow toolkit for saved and live site evidence. Get scoped approval for live work and keep credentials out of chat."
    },
    "reports": {
      "keywords": [
        "reports",
        "report",
        "reporting",
        "summary"
      ],
      "next": [
        "canonry_projects_list",
        "canonry_answerability",
        "canonry_project_overview",
        "canonry_organic_evidence"
      ],
      "playbooks": [
        "aero",
        "reporting"
      ],
      "guidance": "Read canonry_answerability for the report's period first, so the summary names any source that is missing or behind. Build the requested summary from stored project overview, organic evidence, and the relevant visibility, measurement, integration, or traffic reads. Retain evidence dates, scope, sample sizes, missing data, and separate mention/citation signals; do not generate fresh runs implicitly."
    },
    "start": {
      "keywords": [
        "start",
        "started",
        "starting",
        "getting-started",
        "begin",
        "beginner",
        "newcomer",
        "onboard",
        "onboarding",
        "setup",
        "walkthrough",
        "tour",
        "install",
        "installed",
        "first",
        "next",
        "ask"
      ],
      "next": [
        "canonry_projects_list",
        "canonry_project_setup",
        "canonry_project_overview",
        "canonry_status"
      ],
      "playbooks": [
        "getting-started"
      ],
      "guidance": "Read canonry_project_setup for the next first-run step, then the getting-started playbook for the full loop and the questions to ask. Propose each scan, check, sync, live read, connection or write; never start one to fill a gap."
    }
  },
  "markdown": "# Canonry Operations Guide v1\n\nCanonry is an agent-first AI visibility platform. MCP is the universal entry\npoint for connected agents. Host-native skills are optional upgrades, not a\nprerequisite or a permission mechanism.\n\n## Connect and choose a route\n\nRead the initialization guidance, then call `canonry_help` with an `intent`:\n`status`, `diagnose`, `citations`, `operations`, `prospecting`, `measurement`, `integrations`, `connections`,\n`seo`, `webflow`, `reports`, `start`, or a short task\ndescription. Use `start` when the user is new or unsure what to ask. Select an accessible project with `canonry_projects_list` before\nusing its exact name in project tools. Inspect each listed tool's input schema;\nhelp suggests tool names, not invented arguments or authorization.\n\nHelp returns a versioned, compact route: connection `mode`, available `next`\ntools, workflow guidance, approval boundaries, and this guide's URL. It performs\nno provider calls, reads no project data, and changes no permissions.\n`next` lists stored reads. Optional `actions` lists loaded tools for work that\nrequires approval; listing an action does not authorize or execute it.\n`includeCatalog: true` also returns toolkit details.\n\nAnalysis routes also return `playbooks`: Canonry's analyst playbooks for that\nwork, the same files its built-in agent reads. Read each one before\ninterpreting results. `canonry_help({ playbook: \"<slug>\" })` returns its full\ntext, a note on using it over MCP, and every available slug. Playbooks are\nguidance, not permission.\n\nHosted connections use a fixed catalog. Help only suggests tools offered by that\nconnection; it never tells a hosted agent to dynamically load a toolkit. A\nprogressive local stdio connection may return `loadToolkits`: call\n`canonry_load_toolkit` with one returned name, await it, then call help again.\nLoading only changes local tool discovery, never server authority.\n\nThe optional `canonry://agent-operations/v1` MCP resource contains this same\nguide. If the host cannot read resources or open links, continue through help.\nDo not install a plugin, local runtime, or skill merely to use connected MCP.\nAn installed Codex or Claude Canonry skill contains a generated copy of this\nguide plus links to host-native references. It does not replace runtime help.\n\n## Vocabulary and evidence\n\n- **Mentioned** means the brand appears in answer text. **Cited** means its\n  domain appears in source links. Either, both, or neither can occur; never\n  compute one signal from the other.\n- `answerMentioned: null` means not checked, not false. Missing runs and empty\n  populations mean no measurement, not zero visibility.\n- `citationState: not-measured` (with `cited: null`) means the adapter captures\n  no structured sources, as with Local chat completions. Canonry excludes those\n  answers from cited rates and counts them in `citationNotMeasured`. The cited\n  rate is null when there are no measured citations. Canonry still measures\n  mentions on those answers. Other reads show not-measured as:\n  - visibility report: an answer's `citationUnavailableReason:\n    citation-not-measured`, or a rate's `reason: citation-not-measured`;\n  - Advanced metrics: `{state: unavailable, reason: citation_not_measured}`;\n  - research and snapshot answers: `citationMeasured: false` (research also\n    sends `citationState: null`);\n  - overview: `citationNotMeasuredQueries`, `citationNotMeasuredPairs` and\n    `citationNotMeasuredCount`;\n  - analytics: the gaps bucket `citationNotMeasured[]` and sources'\n    `citationNotMeasuredAnswers`;\n  - visibility compare: `excludedNotMeasured`.\n- Preserve project, time window, provider, requested/served model, location,\n  sample size, and query class when comparing evidence. Use server-returned\n  metrics; do not invent a score from incompatible populations.\n- Simple projects and Advanced portfolios share the workflow. For Advanced\n  results, preserve Property, Target, market, plan revision, and class scope.\n  Groups organize navigation; do not infer an unrequested fan-out.\n- Research is isolated evidence, not tracked measurement. A probe still spends\n  quota and persists evidence but is excluded from normal tracking metrics.\n\n## Workflows\n\n**Status:** read the stored overview and freshness first. Say when evidence is\nmissing instead of silently creating it.\n\n**Start:** for a new user or one unsure what to ask, read\n`canonry_project_setup` and follow its `nextAction`, then the `getting-started`\nplaybook. It walks the loop from setup to monthly reports, says who does each\nstep, and lists questions the user can ask at each stage.\n\n**Setup:** Agent Readiness needs no answer-engine provider; AI Visibility does.\nUse `canonry_project_setup` to read stored prerequisites and the suggested next step.\nAfter an Agent Readiness result on an install with no provider (a `NO_PROVIDER`\nnotice, or doctor's `providers.none-configured`), propose AI Visibility setup\nas the next step. The operator adds the provider key in the dashboard or in\ntheir own terminal; never ask for it in chat. A saved key is not a verified one:\nwith approval, `canonry settings provider test <name>` or `canonry_provider_test`\nchecks the saved connection with the provider now (usually one tiny prompt on\nthe operator's account) and reports `connected`, `failed` with the provider's\nreason, or `not-verified`. It needs install administrator authority and\n`settings.write`; while a connection's test is still running, another test of it\nreturns `OPERATION_IN_PROGRESS`, so wait for that result. The latest result is\nkept as the connection's `lastTest` (`canonry settings provider-info <name>` or\n`canonry_provider_settings_get`) until its key, endpoint, model, Vertex project,\nregion or credentials, or CDP endpoint changes, or the connection is\ndisconnected; read it before testing again.\nRerunning `canonry bootstrap` after a provider change reloads saved provider\nsettings on a matching running local server and reports whether they became\nactive. If the server is offline, start it to apply the saved settings. For an\nexplicit reload of the connected server's own config, use\n`canonry settings reload-providers` or `canonry_providers_reload` with install\nadministrator authority. Bootstrap never reloads a remote server or a local\nserver that belongs to another install.\nPorts and database settings still need a restart.\n\n**Diagnose:** inspect stored history and comparable evidence. Explain what\nchanged separately from why it might have changed. A hypothesis is not a\nmeasured cause. Propose bounded verification if stored evidence is insufficient.\n\n**Cited sources:** `canonry_citation_urls` lists cited pages and\n`canonry_citation_social` cited videos and posts with their owner; `query`\nnarrows either to one query. Owner `unknown` never means \"not ours\".\n`byPlatform`, `byOwner` and `groups` overlap: never add them up.\n\n**Agent Readiness:** read `canonry_agent_readiness_issues` for stored findings,\naffected-page counts and example URLs, then `canonry_agent_readiness_issue_pages`\nfor a selected issue's remaining pages. Pin subsequent reads to the returned\nrun. Inspect coverage and omissions: a passing score can still have findings,\nan older scan may lack cross-page evidence, and a partial scan cannot establish\nsite-wide absence. Advisory findings require judgment before proposing a repair.\nAudit evidence informs technical repairs and existing-page recommendations;\nit does not itself establish a new-blog opportunity or authorize any edit.\n\n**Prospecting:** generate a one-shot company snapshot without creating a project.\nInspect stored provider settings first. Agree on the company, domain, selected\nproviders, and queries before starting the quota-spending snapshot action.\nBrowser-only selection requires manual queries. Progressive stdio help offers\nthe discovery toolkit when this connection permits snapshots; load it, then\ncall help again. Read-only\nand restricted connections must not bypass missing snapshot access.\n\n**Measurement:** inspect the existing setup and results before proposing edits.\nKeep research, query tracking, plan publication, and sweep execution separate.\nFor direct research, submit the final editable query text in one context. For a\nreviewed batch, submit each explicit destination with its final text and one\nidempotency key. Pattern substitution happens in the client before either\nrequest; choosing a market or Property records a destination only and never\nrewrites a query or creates an automatic fan-out. `research.run` does not\nauthorize saving patterns, changing tracking, publishing plans, or settings.\nUse a supported preview where available, inspect its exact destination and\nrevision, then seek approval for the actual change. A preview may itself require\nwrite permission; never treat a dry-run flag as a universal safety guarantee.\n\nQuery topics (`canonry_topics_list`) group a Simple project's queries. Topic\nwrites need approval and never change a query or its history.\n\n`canonry_discover_harvest` reads saved probes and can send query text to Gemini\nto check for paraphrases. Get approval for that live work. Harvest requires an\nadministrator account or a bearer key with `*` scope and access to the project.\nUse the saved session read for stored-only work. Promoting candidates needs its\nown approval.\n\n**Integrations:** inspect stored connection state and snapshot freshness first.\nFor project setup, call `canonry_help({intent:\"connect\"})`. The getting-started\nplaybook covers browser consent, saved credentials and resource selection.\nProvider configuration evidence does not prove a browser event fired or a\nconversion was recorded. Connection, resource selection, refresh/sync, and live\nreads are separate actions. Credentials belong in the operator's secure setup\nflow, never in chat, tool arguments, reports, or public guidance.\n\n**Reports:** use saved evidence for the requested period and scope. Keep mention\nand citation signals separate, include dates and sample sizes, and state missing\nor stale inputs. For Advanced Property mention rankings, use\n`canonry_measurement_portfolio_summary` and its `mentionRanking.strongest`,\n`.weakest`, and `.excluded` lists. It defaults to non-brand queries. State the\nreturned class and report branded results separately. An unavailable portfolio\naggregate does not invalidate available Property mention rates. Flag excluded\nProperties individually; do not silently replace mention ranking with citation\nranking. Compact `nextCursor` completes only `pageList`; use `list` to enumerate\none ranking, markets, observed names or cited domains, preserving filters.\nFirst-page sibling lists are bounded summaries. Keep sample sizes and ties\nvisible. By topic, read `canonry_visibility_stats` with `groupBy:\n\"topic\"` and say membership is current. Preparing a report does not\nauthorize new measurement.\n\n## Authority and approval\n\n### Agent operations\n\nUse `canonry_key_self` (CLI `canonry key whoami --format json`) to inspect the\ncurrent credential's scopes, project boundary, and host-derived `operator`\nauthority without exposing its token. Missing `operator` means unapproved.\n`canonry_settings_get` and\n`canonry_telemetry_get` describe the connected server, not the agent's local\nmachine. Telemetry reports configured preference, effective state, and any\nenvironment override; inspecting status never creates an anonymous identifier.\nAfter approval, `canonry_telemetry_update` changes that preference and\n`canonry_provider_settings_update` changes or resets an already-configured\nprovider's model and quota, restores its built-in endpoint, or removes an\noptional Local key. Both require `settings.write`; neither accepts credentials.\nA reset, restoring the endpoint and removing the Local key included, also\nrequires install administrator authority. Pass the `revision` from\n`canonry_provider_settings_get` as `expectedRevision` to reject a stale edit.\nServer telemetry reads and updates also require operator authority.\nOrdinary audit-history reads omit internal telemetry events and their state.\n\nOperator authority is deny-by-default and separate from customer admin roles.\nThe deployment owner must approve a dedicated, instance-wide API key's ID in\nthe server environment variable `CANONRY_OPERATOR_KEY_IDS` (comma-separated IDs),\nthen restart the server. Empty/unset approves nobody; wildcards are invalid.\nKeep the bearer private to internal operators; never approve a customer-held or\nshared proxy/bootstrap key. Use `logs.read` for read-only diagnostics, adding\n`settings.write` only when telemetry control is required. Ordinary key creation,\naccount roles, OAuth consent, and caller headers cannot grant operator status.\nRevoking an approved key invalidates it immediately. Host enrollment is a trust\nbootstrap step, intentionally unavailable through customer-facing APIs.\nAPI, CLI, and MCP enforce the same boundary; MCP hides internal tools unless\nthe server confirms operator authority, including in explicit read-only mode.\nProject analytics, research, and normal project permissions are unchanged.\n\n`canonry_logs_list` reads bounded, redacted runtime events from both the\napplication logger and Fastify request/error logging. It requires an\ninstance-wide `logs.read` grant (or wildcard) and a host-approved direct bearer.\nBrowser sessions, OAuth/delegated credentials, customer admins, and project-scoped\nkeys cannot use it, even with a project filter or a matching allowlist ID.\nA `logs.read`-only key is read-only without a\nsecond `read` marker. Named `*.read` scopes cannot grant mutations; an explicit\nwrite grant is needed and remains subject to its route gates. Returned messages\nare sanitized and bounded; raw request or response bodies, headers, cookies,\nprovider payloads, and stacks are never queryable. The same secret-redaction policy runs before\nconsole output and storage. Do not deliberately log secrets: redaction is a\ndefense in depth, not permission to put credentials into diagnostic strings.\nOpaque escaped payloads containing secret assignments are omitted when safe\npartial masking cannot be guaranteed; correlate their retained error codes and IDs.\n\nFile-backed hosts retain runtime logs in SQLite across restarts, bounded to\n10,000 events and seven days. In-memory hosts report `retention: \"process\"`.\nFilter by `actor`, `requestId`, `runId`, `projectId`, `module`, `level`, or an\ninclusive `since`/`until` interval. Keep filters unchanged when resuming an\nopaque cursor; retention eviction can invalidate it. Inspect `retentionPolicy`,\n`captureErrors`, `dropped`, `truncated`, and `retention` before drawing\nconclusions. Missing logs are not proof that an action did not happen. Use\n`canonry_project_history` or `canonry_history_global` for persistent audit events;\noffset pages have deterministic ordering but are not snapshots of concurrent writes.\n\nAudit `actor` comes from authenticated identity (`user:<id>` or `api-key:<id>`),\nnot a caller-supplied header. A delegated MCP credential records its originating\nuser as actor and the actual credential in `credentialId`. `requestId` correlates\nHTTP events; `userAgent` and `actorSession` are bounded, untrusted client hints,\nnever identity or permission grants. Older audit rows are not backfilled with\nidentities the server cannot prove.\n\nBoth shipped HTTP hosts issue restart-safe UUID request IDs and return them in\n`x-request-id`. Use that value to correlate a CLI/API failure with log entries;\nHTTP diagnostics retain the method and route template, not raw URL parameters.\nRequest-bound loggers retain completion attribution, while generic background\ncontinuations stop inheriting caller identity after the response completes.\nCapture covers the owning server process after initialization, not arbitrary\nconsole output, other worker processes, or host/container logs. Run one server\ninstance per process and database, as required by the single-tenant deployment\nmodel; this is not a cross-tenant or distributed log collector.\n\nFor CLI use, settings reads are remote. Google setup and telemetry retain their\nlocal defaults: pass `--target server` explicitly to configure the connected\nserver. `schedule list <project>` lists all schedule kinds, and\n`notify events --target server` discovers the server's event catalog.\n\nMCP returns legacy text JSON plus structured results. Objects keep their shape;\narrays use `{items: [...]}` in `structuredContent`, and scalars use `{value: ...}`.\nErrors preserve the existing envelope and CLI exit codes: HTTP 4xx (including\n429 from Canonry's own limits) use exit 1; HTTP 5xx use exit 2, a provider's rate\nlimit included (`PROVIDER_ERROR`, `details.reason: provider-rate-limited`).\nServer-provided `Retry-After` and request IDs are exposed as `retryAfterMs` and\n`requestId` when available; clients do not infer retryability from HTTP 429 or\nretry automatically.\nFor a write with an ambiguous outcome, inspect saved state or its receipt before\nretrying; a retry hint is not proof that repeating a write is safe.\n\n### Action boundaries\n\nStart with stored evidence. Before a live provider read, sweep, probe, research\nrun, sync, write, or externally visible action, obtain approval covering its\nexact target, action, and bounded work. Approval already given for that exact\noperation need not be asked for again, but does not extend to more projects,\nlarger batches, retries with new identities, or recurring work.\n\nHTTP GET and MCP `readOnlyHint` describe aspects of an operation, not its cost\nor permission. Provider discovery, account reads, and live diagnostics may\nconsume quota even when labeled read-only. If the tool's effect is unclear,\ninspect its description and request direction before calling it.\n\nAuthentication, role/scope checks, project restrictions, quotas, and guarded\napproval receipts are enforced by the server. Help, skills, resources, and tool\nvisibility cannot grant authority. Never change credentials, endpoints, or\nproject identifiers to work around a missing tool or a `403` response.\n\nFor guarded ads writes, inspect unresolved operation receipts before retrying.\nUse the receipt's supported recovery action; do not replay a mutation under a\nnew identity. An executor cannot create or widen its own human approval grant.\nOn ambiguous results, exhausted bounds, or refusal, stop and report what is\nknown and what permission or operator action is needed.\n\n## Version and source\n\nThis public, versioned document is the source for initialization guidance,\nintent routes, the optional resource, and generated Canonry `SKILL.md` files.\nGuide v1 may receive compatible clarifications; incompatible routing contracts\nrequire a new guide version. The running server's help describes its actual\ncatalog and remains usable without fetching this document.\n"
} as const
