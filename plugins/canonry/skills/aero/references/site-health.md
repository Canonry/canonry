---
name: site-health
description: Diagnose Agent Readiness scores, page findings, crawl coverage, internal links, and scan changes while preserving run provenance and incomplete-data limits.
---

# Agent Readiness diagnosis

Agent Readiness is the product name for the site scan, page scores, and link
map (CLI `agent-readiness`, MCP `canonry_agent_readiness_*`). It measures how
ready a site's pages are for AI agents and answer engines. Mention coverage and
citation coverage come from answer-engine measurements; neither is derived from
an audit score, link score, or graph position.

## Start with stored evidence

Read `canonry_agent_readiness_overview` for the selected or latest crawl's root,
run identity, completeness, counts, budgets, versions, termination, and
dead-link check state. Pair it with `canonry_agent_readiness_score` for the
aggregate score, factor distributions, issues, and prioritized fixes. Pin
the score and subsequent reads to the returned run when available. Overview
is crawl metadata, not the scorecard. Older scorecard-only audits can lack
a graph; report the available scores and missing crawl evidence separately.

Use `canonry_agent_readiness_page_scores` for low-scoring or failed pages and
`canonry_agent_readiness_page_audit` for one page's exact factor scores, finding
codes/messages, recommendations, and critical defects. Prefer a returned
`nodeKey`. Use the exact URL when no node key is available. If the user refers
to the selected graph page in built-in Aero, read it with `aero_inspect_view`.
If no page is selected and the request is ambiguous, ask which page they mean.

## Choose a bounded investigation

| Question | Read |
|---|---|
| Which issues need investigation, including on passing pages? | `canonry_agent_readiness_issues` for grouped findings, counts, example URLs and coverage |
| Which pages have a selected issue? | `canonry_agent_readiness_issue_pages`; pin the list's run and follow the affected-page cursor |
| Which URLs were discovered and audited? | `canonry_agent_readiness_pages`; filter audit/fetch/indexability state and follow its cursor |
| How is the site organized? | `canonry_agent_readiness_structure` for one path level of one site |
| Which sites did the scan cover, and how does each score? | `sites` on `canonry_agent_readiness_overview` and `canonry_agent_readiness_score` |
| What links to/from this page? | `canonry_agent_readiness_link_neighbors`; inbound and outbound truncation are independent. `linksRemovedAt` means this old scan no longer keeps its links: use a newer scan, never report zero links |
| What is around this page? | `canonry_agent_readiness_subgraph`; refocus or expand only as needed |
| Can the root reach this page? | `canonry_agent_readiness_path` for a directed followable path |
| Which editorial or template links exist? | `canonry_agent_readiness_links` with supported filters |
| What changed between scans? | `canonry_agent_readiness_changes` for compatible complete snapshots |
| Were broken links checked? | `canonry_agent_readiness_dead_links` |
| How have scores moved? | `canonry_agent_readiness_trend`, then inspect the relevant runs and coverage |

Use semantic reads rather than requesting the full interactive graph or
inferring importance from visualization coordinates. Defaults for subgraphs
are 25 nodes and 50 edges; a bounded neighborhood is not the whole site.

## Interpret states before findings

- Issue reads preserve separate page-finding and cross-page coverage. Older
  scans may expose page findings while cross-page evidence is unavailable.
  Unavailable is not zero; incomplete coverage cannot establish site-wide
  absence. A bounded issue list and its example URLs are samples until their
  corresponding cursors are exhausted. Advisory findings, including short
  titles and duplicate metadata, need context before selecting a repair.
- `hasData: false`, no crawl, details unavailable, page not found, and page
  not audited are different states. None means a zero score or a passing
  page. `scores-only` permits discussing scores but not inventing findings.
- `complete: false` and `termination` qualify conclusions. A budget-limited
  scan does not establish site-wide coverage. Raw found/checked/failed
  counts are not a completion percentage when total discovery is unknown.
- Subgraph `countAccuracy: lower-bound` means counts are minimums. An
  unreachable or truncated path in an incomplete crawl does not prove a
  site-wide orphan. Absence from a bounded result is not absence from the site.
- A scan can cover owned domains besides the main one. `sites` lists each,
  main domain first; a site with an `error` was not reached, which is not a
  site with no problems. Each page carries its `site`, and `path` never
  includes the host, so two sites can share a path. Pass `site` to the pages,
  structure and issues reads to stay on one site. The headline score covers
  every site; quote a site's own score from `sites` when the question is
  about that site. A scan without `sites` covered the main domain only.
  `deltaUnavailableReason: sites-changed` means the previous scan scored
  other sites: report no change between the two scores, not a rise or fall.
- Crawler-derived indexability is technical eligibility, not Google index
  coverage. Verify Google indexing with its own stored integration evidence.
- Link score indicates structural importance, not an audit failure. Pair
  important pages with their actual audit findings when prioritizing fixes.
- Dead-link checks are opt-in. `disabled` means unchecked, not zero broken
  links. A listed dead link requires a recorded HTTP 4xx/5xx. Fetch failures
  such as timeouts can be `unverified`; do not label them broken URLs.
- Link template classification carries `templateSource` and scan-level
  `templateDetection`. An empty content-only result under unmeasured
  classification cannot establish that the site has no editorial links.
  Different classification rules are not equivalent measurements.

## Compare scans and prioritize

The page/link changes tool does not compare audit finding codes or duplicate
metadata groups. Do not interpret absence from its output as an issue being
fixed. Inspect each scan's issue evidence and compatible coverage separately.

Use the changes tool's resolved run IDs and filters; keep them fixed when
paging. Its first page carries the exact summary; continuation pages omit
summary/total. Retain that first summary and do not treat its absence on later
pages as zero. Inspect API and Aero truncation markers before claiming a
complete list. Reject/refusal states do not justify joining partial or
incompatible scans manually.

Before attributing a score delta to fixes, check root/scope, completeness,
audited-page population, effective budgets, and scoring/crawl versions. A
changed sample can move an aggregate without any page improving. Explain
page-level before/after evidence where available and qualify remaining gaps.

For Simple portfolios, relate findings to the requested site or pages. For
Advanced portfolios, read `portfolio-analysis` and resolve each Property's
Target/URL scope from its plan. The project-wide score is not a Property
score. Label a filtered page sample as such, preserve the Property and market
context, and do not invent a Property aggregate. Shared paths can affect
multiple Properties; avoid counting the same finding as independent proof
for each one.

Rank persisted critical defects and fixes using severity and affected-page
evidence, with business or link importance where available.

On an Advanced project, the critical defect `names-another-entity` marks a
page that belongs to one Property whose FAQ, title or H1 names another of the
plan's Properties, usually text copied between Property pages. The page audit
read carries up to 25 `evidence` entries: the place (`faq-question`,
`faq-answer`, `title`, `h1`), the FAQ question, the named Property's key and
name, and a short snippet. Quote those rather than the issue title, and name
the Property the page belongs to. The check uses the plan revision in the
scan's `effectiveOptions.entityPlanRevision`; a null revision means the scan
did not check names, not that no page names another Property. State the run,
scope, finding, affected page(s), and supported next step. A technical issue
can be a hypothesis for an AI-visibility gap, but the crawl alone cannot prove
why an answer engine omitted a Property. Join the corresponding answer
evidence before making that connection.

Read existing data first. If absent or stale, propose an explicitly bounded
`canonry_agent_readiness_run` when a new scan is needed. Existing authorization
for that run remains valid; a diagnostic question alone does not authorize
a crawl. Dead-link checks remain off unless requested. After an approved
run, follow its returned ID with `canonry_run_get`, then inspect that run's
crawl and score rather than silently switching to another scan.
