# Canonry Product Context

register: product

Use the [dashboard build guide](docs/dashboard-design.md) for screen patterns,
the hotel portfolio walkthrough and the Activity example.

## The first screen

An operator should be able to pick a project, see what changed and reach the
exact answer, source or affected page. Give each view one primary decision.
Show enough context to judge the result without expanding a row. Save model
details, configuration and diagnostics for the point where they help.

Use AI Visibility as the reference for analytical work. Simple and Advanced
follow the same reading order. A larger portfolio adds a way to narrow the
scope while keeping the meaning of each figure. Overview compares projects.
Activity explains acquisition. Search, SEO and Agent Readiness help someone
find an affected page and decide what to investigate.

Before adding a control, identify the decision it changes. Reuse the selection
that already owns it. Remove duplicates and replace low-value defaults with
the most useful evidence. Retain distinct tasks, permissions and access to
the saved record. See the dashboard build guide for examples.

## Query control and visibility

AI Visibility shows measured trends, query performance, answers, sources, and competitors.
Queries controls assignments and keeps ICP discovery and bounded tests in a separate Research workspace. Portfolio filters follow the URL. Assignment details expose property and group memberships.
Research reports brand-name matches and project-domain citations separately from verified property measurement. Direct query entry is the default for every authorized role. Optional patterns repeat across explicit markets, properties, or configured locations. Groups never become research destinations. Each preview shows editable final query text and a separate provider location. A destination never silently sets provider geography. Users review every concrete query before a repeat request starts. Named saved patterns are optional authoring aids, not active measurement templates. Authorized writers can save patterns in the browser. Research stays available without a portfolio plan. Saved runs retain each destination, pattern provenance, and execution settings. Tracking review preselects only a saved run's own market or property and exposes its property assignments. A new tracked query never defaults to every location; Every location is an explicit writer choice. The server classifies final text against project and property identities, independent of the source pattern.
Publication starts no provider work. New assignments await the project-wide sweep.
Simple sites and portfolios use the same report contract with separate query-class populations.
The Simple dashboard leads from the trend and coverage summary into query evidence.
Show Mentioned and Cited side by side. In both portfolio types, keep detailed
competitor reports expanded below query evidence where the scope supports them.
The Advanced report layout is reserved for published portfolios.
Group Simple queries by saved topics. Keep Advanced queries flat until the
plan stores topics. Selecting a query opens its saved history. Writers can
use Edit beside the query to review changes before publishing.
Groups collect properties and can declare a parent Group for navigation. Start with top-level Groups, then follow the declared hierarchy with subgroups expanded and the parent's full property list collapsed. Leaf Groups show their Properties in an expanded disclosure. Both lists can be collapsed, and reopening the picker restores the selected Group or a Property's declared group context. Parent membership contains every child Property; overlap between sibling Groups is allowed. Changing only group navigation parents preserves measurement comparability. Markets select explicit execution-context edges.

## Product purpose

Canonry is an agent-first AEO operating platform. The API and CLI are the
primary control surfaces, alongside MCP. Every dashboard capability must be
available to equivalently authorized API, CLI, and MCP callers. The web dashboard is the human companion for
approval, monitoring, investigation, and evidence.

## Users

- Experienced operators managing one or more AEO projects.
- Analysts investigating changes in mentions, citations, search coverage,
  traffic, and backlinks.
- Agencies presenting trustworthy evidence to clients.

Users usually arrive to answer four questions, in this order:

1. What changed?
2. Does it matter?
3. What is the next safe action?
4. What evidence supports that conclusion?

## Product principles

- Design the dashboard for desktop operators first. Preserve narrow-width
  compatibility without making mobile sizing drive the desktop layout.
- Lead with operator state, not implementation state.
- Show one clear next action when an action is necessary.
- Keep the default view concise; preserve detail through tables, tooltips, and
  disclosures.
- Use plain language. Internal architecture, storage engines, cache paths,
  provider payload details, and IDs are advanced diagnostics.
- Keep mention and citation signals independent. A brand named in answer text
  is not the same as a domain cited in the source list.
- In Simple projects, keep suggested queries and the Latest signals block out
  of the overview. Use one query-class control for the report and label the resulting evidence.
- Classify Simple queries from the current project brand names. Preserve
  Advanced Measurement classes from the published Target assignments.
- Use direct provider adapters for API sweeps, with explicit model selection
  and rules for answer mentions and citation evidence. See `docs/providers/model-selection.md`.
- In competitor landscapes, show explicit operator pins first, then competitors
  observed in the selected stored-history window. Keep other cited sources in
  a disclosure; adding a pin reinterprets stored evidence without starting work.
- Scope Advanced Measurement competitor landscapes to the selected market.
  Aggregate all markets from raw evidence, never by averaging market rates.
- Use truthful readiness, empty, loading, success, and failure states.
- Portfolio Activity lists the jobs that need a person: each job's latest run
  (sweeps, audits, backlink extractions, discovery, sitemap inspections and
  syncs, traffic pulls included) when it failed, finished partly, was cancelled
  or is still running, from `GET /runs/attention`. A job that failed and then
  succeeded drops off; single-URL inspections stay out. Read-only embeds keep
  the same rule over their sweep-only history.
- Prefer familiar product controls over invented interactions.
- Successful browser writes update the affected views without a page reload.

## Voice

Calm, direct, precise, and professional. Labels name the task or state. Copy
does not market the product, narrate the interface, or justify the design.

## Anti-references

- Walls of equal-weight cards.
- Multiple headings that restate the same page or workflow.
- Technical documentation presented as default page copy.
- Action queues that duplicate actions already available in context.
- Tiny explanatory copy, decorative pills, and chip racks used as navigation.
- Arbitrary progress visuals for values without a real target.
