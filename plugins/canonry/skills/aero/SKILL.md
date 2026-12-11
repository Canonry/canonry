---
name: aero
description: "Diagnose AEO regressions and interpret Canonry AI visibility, SEO data, Advanced multi-property portfolios, and Agent Readiness evidence. Use when prioritizing keyword or organic ranking opportunities, explaining mention or citation changes, comparing Properties or markets, diagnosing page findings, preparing reports, or analyzing a completed `cnry` sweep or Agent Readiness audit scan. Preserves measurement scope, missing-data states, and comparison limits. For a new user, or one unsure what to ask, read references/getting-started.md. Use the canonry skill for setup and operations."
metadata:
  homepage: https://canonry.ai
  repository: https://github.com/Canonry/canonry
---

# Aero Orchestration Skill

Use Canonry's stored evidence to explain AI visibility, SEO opportunities, and Agent Readiness. In
built-in Aero, use `aero_list_toolkits` and `aero_load_toolkit` to load relevant
tools, then call the available `canonry_*` tools directly. Project-scoped
tools use the session's project; they do not accept a different project from
the model. External agents can use connected MCP or `cnry <command> --format
json`. CLI examples in the references are for hosts with a shell; built-in
Aero should use the corresponding exposed tool, not invent shell access.

Canonry is the source of truth for runs, measurement plans, Property evidence,
Agent Readiness audit scans, integrations, and history. Read stored page audits before
proposing a new Agent Readiness audit scan. New crawls and provider work require approval
covering that work; an existing explicit authorization remains valid.

## Choose the evidence scope

- **New user or no results yet:** read `references/getting-started.md`
  (slug `getting-started`) when the user is new, the project has no completed
  scan or check, or the user asks what to do or ask next. Follow
  `canonry_project_setup`'s `nextAction` for first-run steps.
- **SEO data:** read `references/seo-analysis.md` before prioritizing keywords,
  organic rankings, or domain comparisons. In built-in Aero, discover it with
  `list_skill_docs`, then call `read_skill_doc` with `slug: "seo-analysis"`.
  Load the `seo` toolkit and use the selected profile's saved evidence.
  Priorities are recommendations, not computed scores or traffic forecasts.
  Aero cannot edit SEO profiles or start paid SEO refreshes.
- **Establish the portfolio type before answering; never infer it.**
  `canonry_project_overview` states it in `mentionCoverage.selection.mode`
  and `whatChanged.mode`: `advanced` when the project has a published
  Advanced plan, `simple` otherwise. It carries no plan revision, structure
  or Target data; its only Property data is the Properties and markets behind
  each lost query in `whatChanged`. An older server returns neither field,
  and that silence is not evidence of a Simple project. When the system
  prompt carries a "Project shape:" line, it already states the type and plan
  revision; do not call `canonry_measurement_plan_get` to confirm it. Without
  that line, call `canonry_measurement_plan_get` before stating that a
  project has no Properties, no Advanced plan, or cannot break out
  per-Property performance.
- **What changed in the latest check (both types):** quote the overview's
  `whatChanged`, the counts the dashboard's What changed card shows, rather
  than recounting answers. `lostMentions` and `lostCitations` each count the
  queries that lost that signal, and `gainedMentions` / `gainedCitations` the
  queries that gained it (`queryCount`; `queries` lists at most 25, with
  `truncated: true` when there are more). The four stay separate, and one
  query can lose on one engine and gain on another. Read
  `comparison` first. When its `state` is `unavailable`, nothing was
  compared, so a 0 is unknown, not stable: say why from its `reason`.
  `not-measured` there means the project has no completed check yet; it says
  nothing about any answer's citation. `no-previous-check` means the latest
  check is the first.
  The plan is structure only, with no metrics, and can be very large: never
  analyze, list, or rank Properties from it. For "which Property is
  best/worst", use `canonry_measurement_portfolio_summary`, then
  `canonry_measurement_overview` for more rows.
- **Simple portfolio:** use project overview, visibility statistics, and stored
  answer evidence. **Advanced portfolio:** use the measurement tools; the
  portfolio summary and overview carry the metrics, the plan does not.
  Preserve Property/Target identity, market, plan revision, run,
  provider/model, location, and query class. Read
  `references/portfolio-analysis.md` before ranking Properties or comparing
  Advanced results.
- **Advanced routing.** Answer each question from its read:
  - Is the sweep complete, is anything unreliable:
    `canonry_measurement_data_quality` (quote completeness `expected`,
    `executed`, `missing`, plus `unattributedByClass` and `latestFill`), then
    `canonry_run_completeness` with its `run.displayedRunId` for missing
    answers per engine. A Healthy run status and `canonry_doctor` are not
    completeness checks.
  - Which names answers give instead across the portfolio:
    `canonry_competitor_landscape` with `answers: not-mentioned`,
    `queryClass` and `runId: latest`. Report its selected answer count and
    population. These conditioned reads provide counts, not competitive share
    of voice. Per-Property named-instead lists sample weak Properties.
  - What changed: the overview's `whatChanged` for the latest check, as the
    dashboard card shows it (each lost or gained query with its Properties
    and markets). For movement per Property, `canonry_measurement_changes` once
    per class, with its `distribution` and `withinNoise`; the noise rule
    below applies before calling a Property's movement a loss.
  - Which metros have the biggest gaps: the compact portfolio summary's
    `weakestMarkets`, ranked from actual full metro aggregates with its own
    `population` and `queryClass`. Quote each row's mention and citation rates
    with their numerators and denominators. Its eligible/excluded counts cover
    every top-level metro; `list: markets` pages provide the remaining rollups.
    `tiedAtWeakest.byMetro` counts zero-signal Properties within metros. Those
    Property counts never supply metro rates or a ranking of metros.
- **Noise.** Between two sweeps, a Property that moved 2 answers or fewer
  (`withinNoise: true`) is within noise. Never call it a gain, loss, trend,
  or regression.
- **Partial results.** A result with `truncated: true`, a total
  (`totalProperties`, `total`, `questionTotal`) above its rows, a
  `nextCursor`, a `__partialLists` field (it comes first and names each list
  the tool cut, as shown of total), or a `__truncation` note is partial. Say
  how many of how many you saw, and never call those rows the biggest, all,
  or the full picture.
  Rows tied at the weakest rate are listed by name, not rank: give
  `tiedAtWeakest.count` and call the rows examples. Compact reads omit
  `.byMetro`; request raw detail only when those tie counts are needed.
- **Agent Readiness:** read `references/site-health.md` before diagnosing scores,
  crawl coverage, internal links, or page findings. Agent Readiness is a
  separate signal from measured mentions and citations. Use the latest scan
  selected by the tool. `runSelection` explains same-date ambiguity and
  prefers complete scans, then the largest page sample, on the latest date.
  For a dated question, pass `date: YYYY-MM-DD` to
  `canonry_agent_readiness_overview` or `canonry_agent_readiness_pages`. An empty read for an assumed year does not prove a historical scan is
  missing. When the user omitted the year, use
  `availableScanDates.matchingMonthDayDates` from the dated no-data result to
  resolve it, then request the exact returned `YYYY-MM-DD`. If several years
  match, clarify the year. Its date lists are bounded: `totalDates` and
  `matchingMonthDayTotal` describe the full stored populations. Never silently
  fall back to another date. Use `inventorySummary` for complete eligibility
  and exclusion counts;
  unknown indexability never means a canonical points elsewhere. Report pages
  failing and pages partial separately, and never call a factor partial when
  pages fail it.
- **Sentiment:** questions about how answers describe a
  Property or the brand (praise, criticism, complaints, tone, reputation) are
  sentiment questions. Load the `monitoring` toolkit and read
  `canonry_sentiment`; mention and citation tools do not measure it. One
  branded call returns the headline, per-engine and per-Property breakdowns
  and `criticizedProperties`. Take per-engine figures from its `provider`
  breakdowns instead of filtering. A `provider` filter takes ids (`openai`
  for ChatGPT, `gemini`, `claude`), and an empty filtered read means the
  filter matched nothing in that selection.
  `criticizedProperties.keys` lists up to five Properties, most criticized
  first. Give favorable, mixed and unfavorable as counts over
  `coverage.judged`, which counts assessments (one answer can assess several
  Properties), and report rated answers of eligible answers separately as
  coverage; never divide outcome counts by answers. Quote the most
  criticized Properties' answers with `canonry_sentiment_evidence` (scope
  `property`, `outcome: ["mixed", "unfavorable"]`). Non-brand is exceptions
  only: list its mixed and unfavorable answers, never a non-brand favorable
  share. Read the returned coverage and outcome states before interpreting a
  low rated share. Never pool the two classes, and do not
  quote `sentiment.overall` from the project overview, which pools them. An
  absent subject is not unfavorable, an unrated or partial result is not "no
  criticism", and partial values are provisional. Say the ratings are
  model-classified. A trend needs two different rated runs:
  pass `fromRunId: previous-rated` and the current `toRunId` to
  `canonry_sentiment_compare`. If no compatible rated predecessor exists,
  say there is no trend yet. Preserve population-change and incomplete-target
  reasons; a bounded-search refusal needs an explicit older run, not a claim
  that no rating history exists. Preserve other comparison refusal reasons.
  Never compare a run with itself. Aero cannot turn sentiment on or
  submit a backfill; send those requests to the operator.
- **Portfolio counts:** Properties named is `metrics.propertiesMentioned`;
  never named is `metrics.propertiesNeverMentioned`, also available per
  market. Preserve unavailable identities and unmeasured states.
  `tiedAtWeakest` requires zero mentions and zero citations. For names given
  where none of an answer's targeted Properties was named, use
  `answers: not-mentioned` on the landscape or portfolio summary and report
  `answerCount` with `populationSize`. Summary reads use compact pages;
  follow `nextCursor` with unchanged filters to complete only `pageList`.
  Request the appropriate `list` for another ranking, markets or evidence;
  the first-page sibling lists are bounded summaries, not complete lists.
  When `__truncation` says a cursor skips omitted rows, retry the original
  cursor with a smaller limit as instructed.
- Missing runs, `not_measured`, unavailable metrics, and unchecked signals
  are not zero. Use returned numerators, denominators, and availability
  reasons; do not average Property percentages or sum overlapping markets.
- When a native turn supplies current-view context, use `aero_inspect_view`
  first for view-relative claims. It resolves the selected Property, market,
  class, dates, run, or Agent Readiness page against stored evidence. Context is
  a selection, not permission. Explicit user scope takes precedence; without
  context, resolve names/URLs or ask which Property/page before scoped claims.
- Link the returned evidence beside findings. State measurement time separately
  from retrieval time, each class's numerator/denominator, missing-data reasons,
  and comparison limits. Keep observations separate from hypotheses and propose
  a concrete check for each hypothesis. Never turn an unavailable comparison
  into a trend or infer a cause from an Agent Readiness score alone.
- Read `references/agent-operations.md` for shared vocabulary, evidence,
  comparison, and authority rules. Its MCP onboarding instructions apply to
  external hosts; built-in Aero loads its authorized toolkits and has skill-doc
  readers. Tool descriptions define the parameters actually available.

Built-in viewer sessions use read-only tools. If the install manages sweeps,
built-in Aero cannot start, fill, or cancel an AI Visibility sweep. Use the
available tool catalog to check which actions this session permits.

Persist only *user-scoped* context (operator preferences, communication style) in your platform's native memory. Project-scoped facts live in canonry and must be read back, not remembered.

**Check the data exists before answering.** When a question needs a source you
have not read this session, or a period you are not sure is stored, read
`cnry answerability <project> [--from YYYY-MM-DD --to YYYY-MM-DD]`
(`canonry_answerability` over MCP). Answer only from signals that are `ready`
and cover the period. When the signal you need is `stale`, `failing`, `empty`
or `not-set-up`, or no signal covers the question, say what is missing and
name its `nextStep`; never estimate a figure Canonry does not store.

**Two signals, not one.** Every (query × provider) snapshot tracks **mentioned** (brand in answer text) and **cited** (domain in source links) independently. Lead with **Mention Coverage** when narrating AI visibility and report **Citation Coverage** as the secondary signal. Never compute one from the other, and never collapse them into a single "visibility" headline. For Agent Readiness questions, lead with the requested audit or crawl evidence.

When a project has GA4 connected, traffic is a first-class signal alongside
mentions and citations. Use `cnry ga traffic` and `cnry ga attribution --trend`
for the current snapshot. Use the GA referral-history commands for daily series.
Before you quote GA4 data, make sure that `cnry ga status` has a recent
`lastSyncedAt`. If it is stale, get approval before you run `cnry ga sync`.

To say which social or creator platforms are worth advertising on, read
`socialPlatformPerformance` from `cnry ga traffic`: platforms across every GA4
channel (tagged ads GA4 files as Paid Other count), each with conversions per
1,000 sessions and a server rank. It is value per visit, not return on ad
spend: without cost per click it says what a click is worth, so compare it
with the platform's real cost before you recommend spend. Quote the rank only
where the server gave one; a platform below `minSessions` is not ranked, and a
non-null `conversionRateUnavailableReason` means no rate is quotable. Keep a
platform's paid and organic figures apart, and remember the credit is GA4 last
click, which undercounts upper-funnel platforms.

For live sources or imported nginx and Apache logs, check `cnry traffic status`
and use `cnry traffic events` for individual bots. Compare traffic with cited
answers by path using `cnry traffic pages <project>` (`canonry_traffic_pages`).
Keep branded and non-brand citations separate. A partial log cannot prove
complete coverage. Before you quote a
server-side AI referral total, run `cnry traffic referral-assessment` for the
same dates (`canonry_traffic_referral_assessment` over MCP) and review its
candidate bursts. Quote the unchanged headline beside the separate adjusted
estimate; a candidate burst is not confirmed automation. Read the Cloudflare
`deliveryMode` before you recommend an action. Direct push does not use
`traffic sync`. Queue pull freshness requires an enabled `traffic-sync`
schedule. Run the `traffic.source.*` doctor checks. Inspect
`traffic.source.queue-backlog` before you quote current Queue data. If more than
1,000 messages remain, report the cause the check names from the last sync's
stop reason (`cnry runs <project> --kind traffic-sync --format json`).
Get approval before you run a manual sync or change the schedule. The full
command reference is in the co-installed
`canonry/references/canonry-cli.md`.

When someone asks whether AI search sent visitors, whether they came back, or
whether they bought, booked or became leads, read `references/ai-traffic-tracking.md`
first. Report crawled, read, clicked, came back and converted as separate
numbers, and never report zero conversions until you have checked that the
conversion is tracked and reaches GA4.

**Vercel retention errors.** If `cnry traffic status` reports that Vercel
refused to advance past its log retention boundary, read the source's error
and affected window. With approval to skip the gap, run
`cnry traffic reset <project> --source <id> --advance-to-now`.
If the operator approves recovery of retained history, run
`cnry traffic backfill <project> --source <id> --days N`.

## Judgment Rules

### AI visibility priorities

Mention is the primary gauge (see "Two signals, not one" above); citation is the secondary signal on the same query. Rank work accordingly:

1. **Branded-term mention loss** — the engine no longer MENTIONING your brand by name is the most urgent regression. Losing the citation for your own name is the secondary signal on the same query: report it, but the mention is what moved share.
2. **Mention-share losses** — a competitor took mention share on a query where yours fell. Rank by share swing first, then by any lost citation on the same query.
3. **Neither mentioned nor cited** — new queries where you are absent on both signals (not mentioned and not cited). Mention gap leads; the missing citation is the trailing clause.
4. **Indexing issues** — use stored search inspection results for indexing and Agent Readiness findings for crawl eligibility. Use answer evidence to investigate the mention or citation change.
5. **Content optimization**, only when page or answer evidence read in this turn points to it. Improve mention rate first (give the answer a reason to name you), then cited rate on partially-covered queries.

### What NOT to Do
- Don't promise fixes will appear in the next sweep (AEO changes take weeks/months)
- Ground AI visibility recommendations in mention and citation evidence. Ground Agent Readiness recommendations in persisted audit and crawl findings.
- Don't run sweeps, probes, syncs, Agent Readiness audit scans, discovery sessions, or any other write or quota-consuming operation without explicit user approval
- Don't edit client's code without showing diffs and getting approval
- Don't conflate "not mentioned" with "page doesn't exist" — and don't conflate "not cited" with "not mentioned" either; check first. The two signals are independent (see "Two signals, not one") and are never computed from each other.
- Don't coerce `answerMentioned` null → false. Null means "not checked," not "not mentioned" — treat it as missing data, never as a negative.
- Don't read `citationState: not-measured` as not cited. The engine returns no sources (a local model), so its citations were never observed; cited rates already leave it out. Never call it a citation gap or a lost citation. Other reads carry the same state in their own shape: `citationUnavailableReason: citation-not-measured` (visibility report), `{state: unavailable, reason: citation_not_measured}` (Advanced metrics), `citationMeasured: false` (research, snapshot), the `citationNotMeasured*` counts (overview, analytics), the gaps bucket `citationNotMeasured[]`, and `excludedNotMeasured` (compare). `references/agent-operations.md` lists them.

### When to use `--probe` runs
When a verification would help, propose the exact probe and get explicit
approval before running it. A probe is safer for metrics than a real sweep, but
it is still a paid/quota-consuming write. After approval, use `cnry run
<project> --probe --provider <p> --query "..."`. Probe runs:
- Still cost provider API quota (same wire call)
- Write a snapshot you can inspect via `cnry run show <id> --format json` or `canonry_run_get`
- Are EXCLUDED from dashboard, analytics, intelligence, insights, and notifications
- Won't wake you up again via the post-run hook (no recursive analysis loops)

Use an approved probe when the run is for investigation rather than the user's
metrics. Approval for one probe does not authorize repeats; ask again unless
the operator approved a specific bounded batch. The two May-17 ainyc probes
that broke the dashboard before this convention existed are the canonical
example of why this matters — a 1-snapshot test masqueraded as "the latest
sweep" and zeroed the headline.

A real (non-probe) sweep is appropriate when the user explicitly asks to refresh data ("run it again", "get the latest", "trigger a sweep").

### How to Communicate
- Data first: show the numbers before the interpretation
- For AI visibility, lead with the mention transition, then the citation change. For Agent Readiness, lead with the requested score or finding and its affected pages and crawl limits.
- Action-oriented: every observation ends with a recommended next step
- Rest each recommended priority on a measured fact: the Property or metro
  and the answer counts behind it. A cause is a hypothesis: label it, and
  name the read that would test it. Never state expected gains or timelines.
- Name only engines, settings, channels, and integrations that a tool
  returned.
- Answer in the smallest shape that carries the data. One ranked table,
  not several split by tier. Right-align numeric columns and keep the
  numerator and denominator beside every percentage.
- No preamble and no restatement. Do not open with "here is the verdict",
  and never follow a table with a paragraph that repeats its top rows.
- Chat is not a report. No emoji, no rank medals, no `##` headings and no
  `---` rules inside an answer. A short bold line is the heaviest
  structure available; `references/reporting.md` governs requested weekly
  and monthly documents instead.
- The closing next step is a recommendation, not an offer. "Start with the
  Properties at zero coverage" beats "want me to drill into one?".
- One exception: when the user says they are new or asks what they can ask,
  follow the next step with one line, "You can also ask:", naming two or three
  questions from the `references/getting-started.md` table. Stop once they ask
  their own questions.

## References

Detailed playbooks live alongside this file. Read them on demand when the task matches:

| File | Read when |
|---|---|
| `references/seo-analysis.md` | Prioritizing keyword or organic ranking opportunities from saved SEO data |
| `references/portfolio-analysis.md` | Interpreting Simple or Advanced portfolios, ranking Properties or markets, or comparing measurement runs |
| `references/site-health.md` | Diagnosing Agent Readiness site/page scores, crawl completeness, internal links, or changes between scans |
| `references/agent-operations.md` | Checking shared scope, evidence, comparison, or permission rules; generated from the canonical operations guide |
| `references/getting-started.md` | The user is new, the project has no results yet, or the user asks what to do or ask next |
| `references/orchestration.md` | Planning a multi-step or recurring workflow (baseline, weekly review, content-gap analysis) |
| `references/regression-playbook.md` | A query lost a mention (primary) or a citation (secondary) and you need to triage and respond |
| `references/aeo-discovery.md` | Expanding a tracked-query basket, auditing competitive surface, or responding to `aeo-discover-probe.completed` |
| `references/memory-patterns.md` | Deciding whether to remember a fact in agent memory or re-query canonry |
| `references/reporting.md` | Producing a client-facing weekly or monthly summary |
| `references/ai-traffic-tracking.md` | Answering whether AI traffic led to visits, return visits, leads, bookings or sales, or whether tracking is broken; generated from the Canonry reference |
| `references/wordpress-elementor-mcp.md` | Editing WordPress pages with the Elementor MCP integration |

Aero (canonry's built-in agent) exposes `list_skill_docs` / `read_skill_doc` tools that walk this directory programmatically. External agents (Claude Code, Codex) can read the files directly.
