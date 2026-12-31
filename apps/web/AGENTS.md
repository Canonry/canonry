# web

## Purpose

Vite SPA (React 19 + TanStack Router/Query + Tailwind CSS 4) for the analytics dashboard. Built and bundled into `packages/canonry/assets/` for distribution. This is the lowest-priority surface — never block a release on UI work.

## Product and design context

Read the repository-root `PRODUCT.md` and `DESIGN.md` before UI work. They are
the durable product and interaction contract. This file owns implementation
constraints; `DESIGN.md` owns hierarchy, copy, typography, and control choices.
The implementation rules here must not override their hierarchy, copy,
accessibility, or control standards.

For new screens and redesigns, read the [dashboard build guide](../../docs/dashboard-design.md).
It maps the selected layouts to components, states and review checks. Treat
proposed data and interactions as design targets until their contracts ship.

The dashboard follows a dark, professional analytics aesthetic inspired by
**Vercel's design system** — clean, minimal, high-contrast, and
information-dense. Rival tools like Semrush, Ahrefs, and Profound for data
richness, but match Vercel for polish: generous whitespace, sharp typography,
subtle borders, no visual noise.

## Key Files

| File | Role |
|------|------|
| `src/styles.css` | Tailwind v4 entrypoint, global component classes, semantic color/chart tokens |
| `src/api.ts` | `apiFetch<T>()` wrapper, `ApiError` class, all API call functions, `getEmbedConfig()` (#716 — reads `window.__CANONRY_CONFIG__.embed`, returns the block when enabled else `null`; `typeof window` guarded for SSR) |
| `src/embed.ts` | Read-only embed mode (#716) presentational helpers: `embedViewIdForPath(pathname)` (coarse route→view-id map for the route allowlist), `effectiveEmbedProjectTabs(embed)` / `filterEmbedProjectTabs(allow)` (the project-TAB allowlist actually in force — `embed.projectTabs` normalized against `EMBED_PROJECT_TABS`, `undefined` outside embed; the one value every project surface gates on), `isEmbedProjectTabAllowed(tab, allow)` / `resolveEmbedProjectTab(requested, allow)` (used by `ProjectPage` to filter the subnav + fall a hidden tab back to a visible one, and by `MeasurementPropertyPage` for its `portfolio` gate; finer than the coarse view allowlist), and `embedThemeStyle(theme)` (allowlisted `--canonry-embed-*` CSS custom properties with per-value strict color-regex sanitization — CSS-injection guard) |
| `src/router/routes.tsx` | TanStack Router route tree |
| `src/pages/` | One file per page (ProjectPage is largest at 1,600 LOC) |
| `src/components/shared/ChartPrimitives.tsx` | Recharts wrapper — chart components and styling constants |
| `src/components/shared/ToneBadge.tsx` | Status indicator component with tone colors |
| `src/components/shared/TrendCard.tsx` | The trend card a dashboard tab leads with: figures across the top, the chosen one charted over time (see "Trend cards") |
| `src/components/project/` | Project page section components (GscSection, TrafficSection, `SiteHealthSection`, etc.) |
| `src/components/project/site-graph-sigma.ts` / `SiteGraphSigma.tsx` | The states and state names of the site map's pages, and the earlier WebGL map. The page draws the map as SVG with `SiteAtlasMap` (`SiteHealthSection.tsx`), from the coordinates the server published. No page renders `SiteGraphSigma.tsx` any more. CUSTOMER-FACING COPY SAYS "links in your page text" and "menu and footer links", never "content link", "template link", "nav", or "chrome": those are our words, and the reader's distinction is WHERE the link was written. The wire vocabulary is unchanged and must stay (`linkKind=content\|template\|all`, `isTemplate`, `templateDetection`). An InfoTooltip is placed as a SIBLING of a heading, never a child, or its help text joins the heading's accessible name and any `aria-labelledby` landmark that points at it. Keep copy and count helpers private unless another production caller needs them. |
| `src/components/project/PageAuditEvidence.tsx` | Agent Readiness "Findings and fixes": the per-factor technical checks. Every check starts COLLAPSED so the page opens scannable; the `<summary>` row carries factor name, score, and pass/partial/fail, which is everything needed to decide what to open. Native `<details>` is the disclosure primitive here, so the toggle is a real button with browser-managed expanded state and closed content stays out of the tab order. Critical defects render in their OWN always-visible section above the checks, so collapsing hides nothing that demands attention. |
| `src/components/project/SiteHealthSection.tsx` | Agent Readiness: the scan panel and the results (four figures, the score trend or the site map, and the lists; see "Agent Readiness" below). Agent integration checks default on and can be disabled for a scan; geographic checks default off. The scan shown is the API scan history's `preferredRunId`. Explicit historical and route-pinned (`siteHealthRunId`) selections remain pinned, and a scan started here is shown once it finishes (completed or partial). The default budget follows the project’s saved `siteAuditMaxPages`, else the full site. The panel shows the pages, the sites and the checks before launch. Pin the displayed `maxPages` and `sites` on every request, including `sites: []` for the main site alone. A concurrent Settings change must never expand the reviewed scope. Project Settings edits the saved budget in `SiteHealthScanSettingsSection` (`ProjectEngineSettingsSection.tsx`): admins only when `isDashboardManagedRunKind('site-audit')`, read-only in embeds and the public demo. `updateProject` sends `siteAuditMaxPages` only when the caller sets it, so every other save keeps the stored value. Budget wording comes from `formatSiteAuditPageBudget` / `formatPageCount` in contracts, shared with the CLI. The lists ask for `urlVersions=exclude`, so they hold pages only; the audit's skipped URL versions appear as one count beside the Pages list (`urlVersionsFound`: the API's `inventorySummary.urlVersions` plus `urlVersionsNotFetched`, the copies the crawl skipped without fetching), never as rows. A page of another site in the scan shows its site before its path. The panel shows Sites when the project has owned domains: the main domain checked and disabled, each owned domain a tick starting from the saved `siteAuditDomains`, sent as the run's `sites`. Settings' `SiteHealthScanSettingsSection` saves the ticks as `siteAuditDomains`, only when changed; `scanSiteChoices` in `lib/site-audit-sites.ts` names every site by bare host. |
| `src/components/project/RunAdmissionNotice.tsx` | The AI Visibility notice for a sweep that is refused, or leaves out providers that keep failing on their accounts, from `GET /projects/:name/run-admission` (`useRunAdmission` in `ProjectPage`). The AI Visibility checks row disables the run action when admission refuses it. The confirmation names any providers the sweep leaves out. Copy states when the hold lifts, never that a sweep will run (a project may have no schedule). The settings action appears only for a rejected key and deep-links to `/settings#provider-<name>`; credit is added in the provider's console. Saving a provider invalidates every project's admission (`invalidateProjectQueryDomain(…, 'runAdmission')`). |
| `src/queries/` | TanStack Query hooks for data fetching |
| `src/view-models.ts` | Data transformation from API DTOs to display format |

## Patterns

### Server traffic

The project tab opens the selected source's traffic report in place. The
`trafficSource` search parameter selects a source from this project. Without
a valid selection, show the newest connected source, falling back to the
newest configured source. A confirmed empty project says what the logs show
and opens the setup drawer when a writer asks for it. The global Traffic sources page and Activity share the
`/traffic/status` read and responsive table. Traffic sources splits content
and infrastructure crawls. Activity shows total crawler hits. In the report,
the event time filter selects the same hour or UTC day as its chart bar.

The panel beside the chart switches between companies, bots and verified requests
(`ServerTrafficByBot.tsx`). Missing pages say which bots asked and with which status
code, behind Columns. Requests filter by bot, company, status code, proof and reason,
and the server does the filtering. Every list has Columns and Export CSV from
`ReportTools.tsx`: put a new technical figure behind Columns, never in the first view.

### Journeys

Journeys is a project tab (`/projects/$projectName/journeys`, `JourneysSection`)
with Visitors and Agent requests views. It is hidden for view-only accounts and
is not in the embed tab allowlist. The URL carries the view, visitor period,
selected visitor, list filters and page (`journeyView`, `journeyDays`,
`journeyVisitor`, `journeyEngine`, `journeyReturned`, `journeyOffset`) and the
agent period (`agentHours`); only the active view reads journey data.
In the public demo neither view is available. Link to the project's Server
traffic report without sending journey requests or offering a retry.
`TrafficPage` remains source administration. Both views use generated SDK reads
and render server values without calculating metrics in the browser.

Visitor summary dates select first-AI-arrival cohorts; return behavior includes
their later visits. The summary is a number strip (AI-referred visits, visitors,
came back, median time to return in `formatDayDuration` words, return visits by
channel). A note stands under its figure; only figures that need a definition
carry a one-line tooltip. Visitor figures count network-and-browser
keys only; when the API returns them null (browser-only keys alone), the strip
shows AI-referred visits and one "Visitors and returns: Not measurable" figure,
and the empty list offers browser groups. Engine, came-back and matching
(`journeyMatching`) filters affect the visitor list only; the list asks for
network-and-browser keys unless browser groups are chosen, which carry a note
that a row is everyone on one browser version.
The list is one full-width table: first AI visit, landing page, came back
through, visits, last seen. Landing pages read `pathWithoutQuery`, with the
recorded path in `title`; back-to-back return visits through one channel read
once with a count (`Google ×2`). No visitor opens by default. A row opens in
place (`journeyVisitor`; a linked visitor not on the current page opens above
the list) into that visitor's visits, top to bottom (when, came
from, landing page, pages), and a visit opens to its requests. The visits load
`events=pages` from the API and offer every request on demand; never filter
requests in the browser. Request counts, the visitor key and user agent, and
capture coverage live in an opened visit, `Technical details` and `About this
data`; the default view shows no source plumbing. Keep null
metrics unavailable, matching uncertainty explicit, and source gaps and capped
days visible. Never name what a request did ("form submit", "booking"): print
the path, with its method when that is not GET. Visitor reads are project-wide for both Simple and Advanced
portfolios; they do not establish Property or market scope.

The Agent requests view uses the generated list/detail reads and renders their counts without
recomputing them. Detail pagination keeps the list response's exact time window
and source, agent, trust and Property filters. Trust (Verified, Likely real,
Unknown, with reasons in the opened agent visit) is separate from request
grouping, which only the `Agent visits` tooltip and `About this data` explain;
likely fake requests are never listed and appear only as the API's
`coverage.likelyFakeRequests` count ("Fake, not shown"), hidden when it is null
(a Property filter). Activity, Traffic sources and Server traffic label
`aiReferralLandedHits` as AI referral sessions. AI user fetches show
the API's `aiUserFetchHits` without likely fakes and name
`aiUserFetchLikelyFakeHits` in a tooltip; trust wording lives in
`lib/agent-trust-copy.ts`; paths and HTTP status never prove
clicks or task completion. Current-plan URL attribution names its revision and
does not invent market, query, class or model scope. Capture limits, source
labels and gaps remain available in `About this data`. Hide journey navigation and reads for viewer
accounts and embeds, but retain it for scoped read keys; the API owns authority.

### Rankings

`components/project/SeoDataSection.tsx` owns `/projects/:name/seo-data`, named Rankings.
Its views are Your rankings, Tracked queries (`market-rankings`), Search demand, Gaps
and Search competitors, in `WorkspaceTabs` that become one menu on a phone. A view
shows only when the update on screen saved something for it. `lib/seo-report-names.ts`
holds these names for every page that lists reports.

**Which data.** The page shows one profile per site: the newest one for that site,
the project's own site first. `seoProfileId` selects a profile and `seoRunId` one
exact update, with View latest data to leave it. Reads use the generated SDK and stay
pinned to `overview.evidenceRunId`, so an update in progress never empties the page.
The line under the title names the site, the country and the day of the update on
screen, never the project-wide last-completed time. At most one caution stands there
(`latestRefreshCaveat`). `seoView`, `seoTrendDays`, `seoTrendMetric`, `seoQ`,
`seoBand` and `seoGroup` live in the address, and older `seoShow`, `seoRegion` and
`seoMarket` links open Tracked queries.

**The first step.** `RankingsSetup.tsx` owns the page without a profile. An
administrator with a usable source gets Get search data: country (never preselected),
language, subdomains and, as an option, search competitors. Saving creates the profile
for free (`expectedRevision: 0`) and opens the priced panel. Everyone else reads who
can set it up, and an install without an account gets the link to the guide in
`lib/docs-links.ts`. Other reports, sites and settings stay with the API, CLI and MCP.

**The overview.** `SeoOverview.tsx` opens on the site's Google figures, then where it ranks and what else its results pages show beside two charts, then three short lists. Position moves (`rankChange`, `comparedWith`) and Search Console clicks (`searchConsole`) come from the server and are absent when there is nothing to compare; never work them out in the browser. No SEO report shows a figure from Canonry's AI checks: AI Visibility is its own section. The API still returns `aiAnswers` and `trackedInAiVisibility` for agents.

**No rankings.** The overview then shows difficulty, clicks a day and monthly volume in place of the ranking charts, and `SeoMissingRankings.tsx` stands inside On Google. It offers Add rankings when the account, the scope and the reader allow it, says when rankings are on their way or none were found, and otherwise shows nothing. No SEO copy talks about what is saved or stored. Adding saves the settings with the newest revision, keeps every report they had, and opens the priced panel. The Demand chart draws the server's `monthlyDemand`; never add up months in the browser.

**Updates.** Every paid update starts in `UpdateRankingsSheet`; Project settings only links
here. The panel shows the number of searches for one revision of the saved settings, so a
new country, a failed save or an edit made elsewhere can never sell one size for another.
Opening it and every new start read the newest update again, and nothing starts while one
runs, while that read fails, or when another one came in since the size was shown. The
server itself takes a second update while one runs. A start stays in the query cache (`sentStartOptions`) from the press until the
server answers. Without an answer only the same request goes out again, also after Cancel,
another address or a visit to another page. A newer update settles it. A `VALIDATION_ERROR`
means nothing started: the size is read again before the next press. `SeoDataSection` holds
which panel is open, because the workspace is keyed by the address, and that key leaves the
revision out: with it, saving a country remounted the page and closed the panel. A change of
address closes the panel, and an old update's page has none. Buttons
follow the context's `canRun` and `canWrite`, and embeds and the public demo have none. Only
active updates poll.

**Reading it.** Your rankings pairs one `TrendCard` with Where you rank. They stand
side by side from 860px of report width (a container query, since Aero can stand beside
the report). Search demand, Gaps and Search competitors open strongest first. A missing
reading gets no point. “Not found” is a finished search without the site, “Not finished”
one that did not reach it, and “Not read” one that failed or never ran; none counts as
the other. Lists read the server's totals and grow with `ShowMoreRows`. A failed list
says so and offers Try again, never “No matching searches”. Missing in Gaps describes
the source's database, not a live absence from Google. `seo-data-section.test.tsx` owns
the mounted coverage; API tests own authorization, storage, dispatch and arithmetic.

### OpenRouter sweep models

Global Settings stores one OpenRouter key and quota. Project Answer engines and
the first-sweep setup select concrete models through the same picker
(`components/shared/OpenRouterModelPicker.tsx`). Answer engines stages added
models, with a note and a primary Save engines until they are saved. The AI
Visibility setup step opens the picker once OpenRouter's button is pressed, and Save models
stores the routes through the same project update. Vendor filters appear only
for vendors in the catalog; an empty catalog says the list could not load, never
that a search matched nothing. The bare
`openrouter` connection never counts as an automatically selected sweep engine.
Each `openrouter:<vendor/model>` selection keeps its own checkbox, result row,
filter value and comparison history; use `providerDisplayName` to identify the
model via OpenRouter alongside direct providers. The formatter uses catalog names
when available and `formatModelName` from contracts for readable historical names
without an admin settings read; raw route IDs remain filter/execution identities.
Do not repeat the model beside its route label unless the recorded model differs.
Global connection settings show the selected project's saved models inline. Search behavior is automatic,
with no search-backend controls. Aero and classifiers choose their own models.

### Search answer services

Render answer services from `/settings` data (`kind`, `connection`, `selectionKind`, `profiles`, `workflows`), never from a vendor name. `lib/provider-routes.ts` rebuilds route families from the catalog. A routed connection (OpenRouter, an answer service) is never an engine checkbox or a preselected engine; answer-service profiles are opt-in rows, never part of "All configured engines", never the research default. The bare connection never counts toward setup readiness; a profile the project saved does, once its service is connected. Research results show the server's `evidence` and `citationMeasured` as returned, without deriving counts.

In the chart legend and saved answers, show the profile and collecting service together (for example "Standard via Exa"). `providerDisplayName` delegates to the shared `formatAnswerServiceRouteLabel`, which can label stored routes without access to administrator Settings. Keep the stored route key as the series and selection identity.

### Agent prompts on settings

Every `SettingRow` on `/settings` and Project settings offers a prompt for the person's
own agent (`components/shared/SettingAgent.tsx`), found by the row's `id` in
`lib/setting-agent-prompts.ts`. A new row needs an entry there: its task with the MCP
tools and `cnry` commands that do it, or a `DASHBOARD_ONLY` reason when neither exists.
`packages/canonry/test/setting-agent-prompts.test.ts` parses every command and looks up
every tool, so rename them together. Never put a key, or a request for one, in a prompt.

### Provider connection settings

Settings lists every engine as a row under AI engines: connected ones first, then
the rest, both in setup's order (`setupEngineOrder`), with ChatGPT in Chrome last.
Fold none of them away, and give a row text only when someone needs it to act or to
tell a connection apart. A row opens in place on one editor. Put shared keys and
limits on the connection. OpenRouter project model picks belong to the selected
project and preserve direct engines. Host-managed search data links to project
profiles.

`ProviderConnectionsSection` separates instance connections from project answer
engines. Its editor reads credential-free saved values and capabilities from
`/settings/providers/:name`, sends `expectedRevision` on writes, and uses explicit
resets for inheritance. Keys stay in component state only; a saved key is not a
successful network check. Test connection (setup's engine step and this editor)
calls `POST /settings/providers/:name/test` and keeps each result in the tab's query
cache (`queries/provider-connection-tests.ts`), bound to the connection revision on
screen and forgotten on save, disconnect, reload or a new CDP endpoint. The server's
`lastTest` on the connection (and on setup's provider statuses, from the same
settings read) covers reloads and other tabs; the newer of the two results wins, and
a refused test request is shown but never replaces a result. A connection reads
"Connected" only when its latest result passed, otherwise "Saved, not verified". The
browser row keeps "Configured": its card checks Chrome live. Disconnect reads fresh impact and sends that
`impactRevision`; project selections and history remain available. Batch blockers
lock identity fields while quota-only edits remain possible. Host-managed Vertex,
batch and pricing fields stay read-only. Hosts without lifecycle metadata retain
a short form, without advertising unavailable reset or disconnect.
When `/settings` returns `providerConnectionsUnavailable` instead of the list, the
section shows its reason and message, keeps Reload from config file (it re-reads
the server's saved provider config and calls no provider), lists the server's
configured providers read-only, and never claims nothing is configured. A
connection's `usage.unknown` projects (an unreadable plan or draft) appear beside
the counted ones in the row and the disconnect dialog, never as unused.

`useUnsavedChanges` guards editor switching and router navigation. Project
engine settings use the same draft guard for Simple and Advanced project defaults.
Keep selected unavailable routes removable even when no connection is configured;
search only filters the displayed choices and never changes the draft. A direct
provider still has one project model override, while gateway models and service
profiles remain separate explicit selections.

### Build workflow

`pnpm --filter @canonry/canonry-web build` builds into a temporary directory before updating `dist/`.
It reuses output only when source, workspace dependencies, configuration, build environment, and output contents match the cache.
The cache lives under `.tmp/web-build/`. `build --force` bypasses it. `pnpm build:web` also copies the SPA into Canonry.
The cache includes Vite's resolved environment, including variable expansion and symlinked environment files.
The web package's `build` command caches `--mode` (`-m`), `--base`, and `--sourcemap` options.
Other Vite options use the native CLI without caching, preserving custom output paths, watch mode, and SSR behavior.
`pnpm dev:web` remains the dashboard development server.

### Simple query evidence

Sentiment is a branded figure: a non-brand answer almost always names the
brand to recommend it, so its favorable share says little. Portfolio overview
sentiment (`SentimentOverviewMetric`) shows only the server's
`sentiment.branded` score, never `overall` (kept in the API for compatibility)
or a client-side blend. Hide the metric and its layout slot when no judged
branded score exists. Keep counts, class scope, confidence and provisional
status in its tooltip, and "branded queries" in its screen-reader text.

The Sentiment block (`SentimentHeadlines`) opens with a title row: the
"Sentiment" heading and its subtitle on the left and, when the caller passes
`manage`, Manage sentiment (`SentimentControls`) on the right. The bar legend
sits under the line. Every query-class view shows only the Branded line
(`headlineClasses` returns `['branded']`). The all-queries and non-brand views
add the non-brand line (`NonBrandCriticism`) under it: the server's non-brand
`coverage.counts.unfavorable` and `.mixed`, never a favorable share, with a
"View answers" button that opens the evidence sheet filtered to
`outcome: ['mixed', 'unfavorable']`. The all-queries view shows the line only
when either count is above zero. With saved answers, the non-brand view also
states loading, an error with Retry, "Analyzing sentiment…" while it runs,
`SENTIMENT_COPY.nonBrand.notRated`, or `nonBrand.none` (`nonBrand.noneSoFar`
while provisional). With no line to show (sentiment off, its source not
resolved, or an unclassified view) a `manage` caller still gives an
administrator the title row and its switch, with "Sentiment is off." only when
settings say `enabled` or `installEnabled` is false.

The Branded line is one full-width line under a small eyebrow header
("Favorable", "With opinion", right-aligned over their columns, `aria-hidden`;
the second's `title` is `SENTIMENT_COPY.rated`): the class label and its ⓘ, a
stacked bar of the class's favorable, mixed and unfavorable counts that takes
all remaining width, then three fixed columns. Favorable holds only the
server's score; With opinion holds only the server's share of answers rated,
`coverage.ratedAnswerRate` in `formatPercent` (3 of 4 answers reads 75.0%),
never a division in the component and never `coverage.judged` over
`coverage.selected` (those count assessments, one per answer and subject, and
only admitted ones). The server counts every eligible answer, admitted or not,
and an answer assessed for several subjects once. Its counts ("3 of 4 answers
rated", `coverage.ratedAnswers` of `coverage.eligibleAnswers`) are its tooltip
and screen-reader text, and Details lists them as "Answers with an opinion"; a
class with eligible answers and none admitted reads a measured 0%. The empty
value appears only with no eligible answers ("No answers yet"), while sentiment
is off ("Sentiment is off.") or from a server too old to send the counts
("Unavailable", which makes no claim about answers), never a second metric or a
sentence; the last column is the Details chevron, a chevron-only button named
"Branded details". The line's state while it has no ratings, or "Partial
results", is a note under its bar.
The header and lines share one column grid (subgrid), so the bars start and end
level and each figure sits under its header; on a phone the bar drops under the
label and figures and the columns stay aligned. Details opens a floating panel
anchored under its button, right-aligned to the line's end, over the content
below rather than pushing it down: a non-modal popover (button with
`aria-expanded` and `aria-controls`, panel `role="group"` named by its class
heading, never `role="menu"`) that follows the button in tab order and closes on outside
pointerdown, Escape (focus returns to the button) and focus leaving, like the
project "More" menu. Only one panel is open at a time, and an open panel lifts
the section's overflow clip. Inside, compact label/value lists with tabular
numbers in a fixed-width panel hold, in order: the coverage rows, "Likely range
(95%)", the most criticized Properties, then a `<p>` caption "Not counted in
the favorable share:" above the checks not yet analyzed and each no-opinion
outcome under its plain label (`OUTCOME_LABEL`). "Most criticized properties"
lists the server's `summary.criticizedProperties` (`mostCriticizedProperties`
maps its `keys` onto the property `breakdowns` in the server's order; the
component never ranks or cuts), with "N of total" beside the title when the
server found more, each Property's "F of J favorable" and a thin outcome bar,
then "View all unfavorable and mixed answers". A Property button opens evidence
scoped to that Property (`scope: 'property'`, keeping a market view's market as
`marketKey`) filtered to mixed and unfavorable. Each segment grows by its own API
count (no UI math) in the `progress-fill-*` tones; the legend names the tones once
the bar has segments; the bar is `role="img"` with every count in its label and
is never a tab stop. Below `SENTIMENT_MIN_RATED` (10) ratings, zero included, the
line's Favorable column shows the app's empty value (`\u2014`, muted) with
"Shown from 10 ratings" as its tooltip and screen-reader text, never "too few"
or a count toward the minimum; the portfolio's branded figure reads "too few"
instead of its score. The bar is then a plain track with no segments (they would
draw the hidden share), and its Details list the rated outcomes and the
"Favorable share: Shown from 10 ratings" row. No ratings draws an empty track
over the line's short state. AI Visibility draws the block under the chart and its lists,
with no control in it. An administrator turns sentiment on or off and rates past checks
in Project settings, AI checks (the Sentiment row in `ProjectEngineSettingsSection`),
which shows the API's `disclosure` beside the switch and the cost before Confirm.
`VisibilityOverview` shows `SentimentControls` only while an Advanced project has no
report to draw. An embed has neither. Keep Manage queries with the queries; the query
editor opens directly under them (`actionPanel`). Branded query rows keep their score beside its rating count.
Non-brand query rows (`SentimentQueryScore`) show only their unfavorable and
mixed counts, which open that query's evidence filtered to them (marked
Provisional while unfinished), or a muted em dash with sr-only "No unfavorable
or mixed answers"; never a favorable share. Only a final read (`complete`, not
provisional, nothing unadmitted) earns that dash or the block's "none": an
unrated, pending, failed, canceled or partial row says its own state.
Evidence verdict badges are toned by outcome (favorable positive, mixed
caution, unfavorable negative, anything else neutral). `VisibilityWorkspace`
resolves sentiment to the displayed report’s sweep, including searches and paged results.
Hide previous scores until the stored summaries match this sweep. Use no revision
(`useSentimentResolvedSource(run, null)`), so the sweep is read at its own plan
revision: the report restates an older sweep onto the current plan, which
matches no stored assessment. Coverage and confidence belong in closed Details
disclosures; the data-processing notice belongs beside the switch.

Every project page has one header, and it names the site once. `ProjectPage` owns
the title and the check controls. A report puts its own line ("canonry.ai ·
Scanned Dec 17") and its main button there with `PageHead`; AI Visibility uses the
same `PageHeadTarget` for its check date and Export. Do not put a second heading,
a second site line or a summary card above the report.

In the app, `V8AiVisibilitySection` shows the filters, the numbers, the chart for
the picked number and the Brands or AI engines list beside it. Queries follow
(`EvidenceTable`), then any configured topics. A project with a published
Advanced plan shows one Breakdown instead, with Groups, Properties, Markets and
Queries tabs. Competitors has its own page (`CompetitorsPage`) and past checks
live on Runs. Every page calls a competitor by the name the server picks: the
`label` of a landscape row, or the overview's `competitorNames`, looked up with
`competitorNamer` (`lib/companies-named.ts`). A landscape has a competitor that
only an older plan tracked among its `observed` rows. Never make a name from its
address.

An embed keeps `EmbeddedVisibilityTrendSection` ("AI answers over time"), then
Query evidence, Competitors and Latest check in that order, also while an
unpublished Advanced draft exists. Do not replace either layout with
`VisibilityWorkspace` when a unified report becomes available. Published Advanced
plans retain their own report workspace and scope controls.

The query table's evidence rows read the latest completed sweep's own
`GET /runs/:id` snapshots, never the capped timeline alone: newer failed sweeps
can fill that window, and a query answered there still gets its row
(`buildEvidenceFromTimeline`). The timeline holds runs of every status, so a
row's state and change read its history only up to the snapshot's own run; a
cancelled run or a sweep still running after it never moves the row. The
trend's sweep dates and the sentiment backfill's sweeps read `visibilitySweeps`
(every completed or partial sweep, from the whole run list), never the five-row
`recentRuns`.
By engine shows the server's rates as they come, untoned in every query class.

The embed's trend ("AI answers over time") opens with both signals on
one chart. Show Mentioned and Cited side by side for the same latest check,
including their independent bases and missing observations. Put the latest
tracked share beside the plot when its breakdown is available. For a classified
basket, All requests each class separately. Show its latest point, two rates
and eligible bases in a row per class. Keep the adjacent share explicitly
non-brand. Selecting one class restores the trend. The latest branded ranking
has its own base. Publish the effective class to Aero, including on a clean URL. Show a common
change date once above the card and any different base beside its own delta.
The chart names its class, latest point and sweep count. Selecting Mentioned
or Cited enables the per-engine breakdown. Model substitutions name the
engines even when the selected and served model names are collapsed.
When the project tracks both branded and non-brand queries and has a brand
name (`queryClassSplit`), a Non-brand | Branded | All toggle leads the controls,
opens on Non-brand, and sends `queryClass` to the metrics route, so every rate,
point and query-set change reads that class's answers only. The historical
mention share series reads the unsplit response and retains its own non-brand
or pooled label. Keep the report class control visible. Choosing Branded
returns to the two signals when a historical share series cannot follow.
While the first and latest points measured different queries
(`querySetShift`) the change figure turns muted and a "Queries changed" caution
icon carries the reason in its tooltip, except mention share when every query
they do not share is branded; Details says why with dates. Never a sentence in
the readout itself.
The server restates every point to the queries tracked now and rejoins a
query's old answers by its text, so two points differ only when a query tracked
now is in the set at one and not the other (its membership at the first
point's first sweep and the latest point's last, replayed from
`basketChanges`), or when either point pools sweeps from both sides of such a
change. A query removed for good, or removed and added back between the two
points, leaves them comparable. A point's
`queryCount` is the queries it has answers for, not the size of the query set,
and the response carries no set size: a point that mixes sweeps counts only
the queries its first and last sweeps differ by (`QuerySetShift.moves`), never
a sum over the changes between them. Model
names live in "Setup changes" and the point tooltips, never the legend. "Setup
changes" (`modelChangeRows`, `querySetChanges` in `lib/visibility-trend-helpers.ts`)
lists query-set and model changes by engine, collapsed to one line; a Perplexity
preset (an id without "/") never gets the amber substitution row, and its served
model rides on its row instead. Model notes name engines as the page does
("OpenAI"). The Date ⓘ names the sweep before a change only when it is provably
the adjacent one (`sweepBefore`); a pooled point hides the sweeps inside it. On
a phone the table wraps to the card rather than scrolling.

In an embed, keep Competitors expanded immediately below query evidence.
The top share-of-voice link moves focus to the same section. In the app the same
link opens the Competitors page. Simple history
stays non-brand, labelled beside its window. The check below follows the
selected class. Label a different class beside its date. Advanced history
requires a compatible project or group. For a property, market, pinned check,
revision, restricted dates, provider, model or location, show the selected
check's own evidence without substituting current project totals.

Use `LatestCheckBreakdown` for the paired By engine and By brand tables.
Bars and Counts change presentation only. Keep Mentioned and Cited independent
and give each its eligible base, class and any exclusion. Keep the property
name on a property result. If the Advanced header already shows engines, omit
that duplicate table below. A pooled share reads "All queries" with the "Set a
brand name" note. The app has no gap counts of its own: the Not mentioned and Not
cited tabs of the query list show the queries behind them, and GET /overview still
returns `mentionGaps` and `gapQueries`.

The change over the chart links to the queries behind it in both modes. Simple
tallies them from the loaded answers. Advanced reads `queriesLost`, `queriesGained`
and each row's `changes` from the report and filters on the server (`change=lost`),
because its list is paged. Show its links, tabs and marks only while the report
compares with the same check as the chart (two sweeps on one day are one point).
The Simple report reads GET /visibility-report once for all classes, including
legacy unclassified answers. Keep a row per stored engine or selected OpenRouter
route with its model name and secondary route label.

Below it, "By topic" (`TopicVisibilitySection`, GET /visibility-stats
`groupBy=topic`, the read behind `canonry visibility-stats --by topic`) is an
operator card: embeds and Advanced projects never render it. One row per topic
in the server's order, then Unassigned. Follow the report class, using
explicitly labeled non-brand results in All. Send
`queryClass` only as `branded` or `non-brand`, never `all`; the heading names
`byTopic.queryClass`, so a pooled answer reads "All queries" and hides the
class control. A closed topic shows only the server's two rates; each figure's
base (`mentioned of checked` / `cited of citationMeasured` answers, with the
server's `citationNotMeasured` as ", N not measured") and the query class stay
in its `sr-only` text. Opening a topic adds its query count, each base to the
left of its rate (so the rates keep one column), one row per engine, and "Plus
N branded queries" (or non-brand), which switches the class control and keeps
the topic open. A null rate prints its reason ("No answers", "Not checked",
"Not measured"), never 0%. A topic with no queries in the class is one quiet
line with nothing to open: "6 branded queries only", the same switch to that
class, or "No queries yet"; an Unassigned row with no queries in either class is left out, as in the
CLI. The window control (Latest check, 30 days, 90 days, All) changes the read.
Membership is current, so every window wider than the latest check carries the
labeled help "Grouped by today’s topics", whose text says earlier answers count
under the topic each query is in today. Hide this optional section only after a successful read
confirms no assigned topics exist. Writers reach topic setup from Manage queries
or Queries. Keep empty periods, unavailable data and Retry distinct. On a phone each topic or engine takes its own line with its two figures
under the headers, rate first, in CSS only.
Runs lists past checks (`RunsPage`): a project's row opens to its last checks.
Read saved competitors on arrival for eligible scopes. Reset editing state
when changing the project or group, retaining it on a period change. On a phone
the historical grids fit the card with no inner scroller, in CSS only:
Competitors gives each brand's name its own line above its three figures
(`.av-grid-brands`). The Simple context row and the embed header name no date
range ("All time" read over latest-sweep figures); each card states its own
sweep, point or window.

**A read that failed is not an empty answer.** While a read is loading, show its
skeleton. When it fails, name what could not load and offer Try again
(`extractErrorMessage` for the reason; it also says in plain words that no answer
came, where each browser has words of its own). Never print Never, None, Not
connected, Not scheduled, Not measured or an empty-list line for a value nobody has
read.

**Tables on a phone.** Give a wide table `stack-table` and put each column's name
in `data-label` on its cells. Where the table has less than 760 px, each row becomes
a labelled block and the columns that sort keep their buttons in one row above.
A list whose rows open in place (Agent Readiness, Change history) takes its phone
classes from `phone-rows.ts` instead: the name with the arrow at the end of the first
line, then the facts, each with its column's word in a `md:hidden` span.
The Overview table scrolls sideways instead. Keep its scroller `relative`, or its
visually hidden headings widen the page.

Keep the Latest signals block and suggested queries out of the Simple overview.
The underlying insights and suggestions remain available through the API.

Use `compileQueryClassifier(effectiveBrandNames(project))` for Simple query labels.
Apply the same classifier to measured and pending queries.
If no usable brand identity exists, show `Unclassified`, never `Non-brand`.
Keep Mentioned and Cited visible together. Exclude pending engines from both
counts and engines without measured sources from the cited base. The
Mentions/Citations tabs select expanded history, preview and drawer content.
Keep the query-class filter separate from these tabs.
Preserve provider and location grouping within each class. In All, group rows
under Non-brand, Branded and Unclassified in that order. For one class, put
its label and count in the query column heading, or above the rows when the
header is hidden. Count distinct queries across pages after filtering. Engines read by
their display names (`providerDisplayName`). "new query" marks only the latest
sweep's `addedQueries`; "First mention" stays for an engine new to an old query.
The Answer engine selector filters evidence before query grouping, so counts,
histories, previews, and answer actions use only that engine. Keep it separate
from text search and preserve a selected engine when location changes leave no
matching evidence, with All engines available to recover.
`Find a query` matches query text only, never engines, locations, answers, or
source URLs. Use underline signal tabs, one answer-preview checkbox, and plain
query-class/engine metadata in this table. Keep status and change labels readable
without capsule backgrounds. Native query buttons own keyboard expansion;
timelines announce the selected mention or citation signal.
Mention previews lead with highlighted answer text. Citation previews lead with
captured source URLs, with answer text in a closed disclosure. Keep grounding
fallbacks labelled and domain-only evidence as text; missing answer text never
hides captured sources.
Render preview answers through `AnswerMarkdown`, preserving paragraphs, lists,
safe links and prose highlights. Shorten the parsed text, never raw Markdown.
Collapsed desktop rows highlight changes in whether any answer mentioned or cited
the project. Show “Unchanged” only when both signals have measured comparisons
and neither changed presence. Keep first observations, pending and unmeasured
results explicit. Expansion shows both signals, mention then citation, with
the engine history. A change in engine count alone is not a change in presence. An
engine measured only in the earlier check can establish prior presence but
contributes nothing to current counts. Ignore later unfinished runs.
Advanced Measurement uses its own evidence components and frozen Target assignment classes.
Do not replace those classes with the Simple project classifier.

Saved answer source lists use `SourceLink` to show the title and full, wrapping
URL. Only HTTP(S) destinations are clickable. Keep source classification and
counted disclosures in Advanced and Research views.

### Citation not measured

An engine that returns no sources (a local model) never shows whether it cites
the project. Its answers are neither cited nor not cited; their mention is
still measured.

- Say so with the shared copy in `lib/citation-not-measured-copy.ts`
  (`CITATION_NOT_MEASURED`): `label` for a badge, `signal` for a latest-run
  line, `timeline` for one run on a citation timeline, and `sources` (contracts
  `CITATION_NOT_MEASURED_REASON`) where the answer's sources would be listed.
  `ANSWER_CITATION_LABEL` in `lib/format-helpers.ts` maps the `not-measured`
  state to the badge label. Its users include the evidence table and its
  timelines, the answer modal, `CitationBadge`, By engine, project history,
  Citation gaps, the setup result's Cited figure and the visibility report's
  saved answers (`citationUnavailableReason`).
- The trend card has its own copy, `CITATION_NOT_MEASURED_TREND_COPY` in
  `VisibilityTrendSection.tsx`, for a point or a window with no measured answer.
- Simple cited rates leave these answers out of both the count and the base.
  Show the server's rate, and its base where it sends one (`citedTotal`); a
  null rate reads "Not measured", never 0%.

### Search engines

Keep Google Performance and AI performance adjacent. Custom dates belong to
the period picker. Commit a range on Apply dates. Clearing text or URL filters
keeps the applied range. Empty results must leave period controls reachable.
Keep AI shares beside the trend in `ReportFacts` with distinct bases.

Use one active Google report at a time. Keep the range and totals independent from table filters. Show loaded-subset limits for local sorts, distinguish referring URLs from an inspection method and require deliberate live reads. See the [report matrix](../../docs/dashboard-design.md#table-behavior-for-every-report).

Both engines share the lists in `components/project/GscReportTable.tsx`. `useReportTable`
searches, sorts and cuts the rows, with missing readings last in either direction.
`ReportRows` draws them on one line each: ten at first, then more below them. A row's
details open in a `RowSheet`, never in extra columns. `GscPerformance.tsx` lists one row a
query (`/gsc/query-totals`), one row a page (`/gsc/top-pages`), one row a query and page
(`/gsc/query-pages`), or the saved rows by day.
Only that last list goes page by page, because the server cuts it. A day picked on the
chart narrows the lists and leaves the figures alone.

### Activity page

Activity reads Google Analytics. `activityReport` picks Visitors, Pages or Social, and
`activityWindow` is its one period (`7d | 30d | 90d | 180d`); both live in the URL and the
period survives a change of report. Server traffic is its own page after Activity
(`ServerTrafficReport`). Never add server requests to Google Analytics visits. Connecting,
changing and disconnecting sit in Project settings, Connections; a `#analytics` link opens
the Google Analytics row.

`ActivitySection` waits for `/ga/overview`, then reads `/ga/traffic` and
`/ga/ai-referral-daily` with the overview's own `current` dates and the window, so one
period means one span: complete days ending yesterday. The window goes along because
`/ga/traffic` reads dates alone as all time. If the overview fails, both read the rolling
window. A figure nobody could read says Could not load; Not recorded needs an overview that
loaded without it. Never show one period's numbers under another period.

- **Visitors** keeps five figures (Visits, From search, From AI assistants, Engaged visits,
  Key events). Picking one charts it by day with the previous period dashed. Every figure
  and change is the API's. Channels, AI assistants and Pages AI visitors land on follow as
  ranked lists. A channel or an "All …" link opens the full list on the same page
  (`activityList`), with Back to Activity. Channel pages come from `/ga/acquisition`, read
  only when that list opens. Organic search opens GA4's Search Console report, where 30 days
  is GA4's 28-day snapshot with GA4's own Total.
- **Pages** charts Page views, Average time and Pages per visit above the pages themselves
  (`/ga/pages`, sorted by `activityPagesBy`).
- **Social** pairs daily columns split by platform (`PlatformColumnsChart`) with a platform
  table in the same colors (`platformColors`); a row opens its sources. Its
  platforms can include visits GA4 files under another channel. Show landing pages only when
  the project, window, channel, source, medium and visit total agree.

`AnalyticsSources` offers a source switch under Visitors once a project has another
provider. Keep one provider and Property in `activitySource` and `activityTargetKey`, and
put the latest sync, source revision and plan revision in the report's cache key. GA4 counts
visits and Amplitude counts page views, so never add them. Follow the
[provider rules](../../docs/dashboard-design.md#adding-another-analytics-source). Changing a
connection sends the revision it showed and stops for a fresh review on conflict. Keep
credentials out of caches, and hide write controls in read-only, public demo and embedded
views. Never drop a figure while restyling this page.

### Trend cards

Use a trend when the operator needs to see change over time. Use
`TrendCard variant="v8"` for a selectable series, on the page itself without a
frame, and `RankedList` for the list beside it. `ReportFrame` is left to embeds
and older saved results. A table or set of findings can lead when that better
serves the decision.

- Every value and change is the API's. Stored levels come from
  `GET /projects/:name/trends` (`canonry trends`, `canonry_trends`):
  `levelTrendChange` renders a change in its own unit (a share in points) and
  `sharedLevelBasis` the basis the group shares. Never compute a change from
  the readings in a component.
- A change always names its basis ("vs prior 30 days", "since Aug 16"), once
  in the group header when every figure shares it. The arrow follows the
  number, the colour follows the tone (good or bad news), and the spoken label
  adds "an improvement" or "a decline". A falling rank or bounce rate is green.
- `mode="single"` charts one figure at a time (tabs, roving tabindex, the
  previous period dashed); `mode="compare"` makes the figures toggles over the
  caller's `MultiAxisTrendChart`. The Search engines charts (Google, live
  Google, Bing) keep one figure on at a time: pressing another draws it in
  place of the last, because two figures would need two scales. A v8
  figure that is drawn has a line under it. In the classic look the open tab gets
  a filled box and a top bar, and a compare toggle that is on gets only its filled
  series dot (hollow when off). A figure with fewer than two readings has
  nothing to chart unless `interactive` says otherwise: beside tabs or toggles
  it renders as an unavailable one (`aria-disabled` tab, disabled toggle) at
  full colour, since a tab list holds tabs only; a group of only such figures
  is a definition list.
- The current line can be hidden only while there is a previous one to show;
  with no previous data it is the chart and stays on. A window whose current
  period has no readings still charts its previous period.
- `formatValue` formats the axis and may abbreviate; `formatExact` gives the
  tooltip and the screen-reader table the full reading (4,512, not 4.5K).
- Readings taken at a moment (scans) arrive with `observedAt`. Plot them with
  `trendCardPoints`, pass `instants` (a time scale, so uneven gaps keep their
  length), and label a span with `trendSpanLabel`, so a viewer west of UTC
  sees their own day. Readings with a `label` (a Common Crawl release, "May-Jul
  2026") are named by it on the axis, in the tooltip, the table, the basis and
  the span. Calendar-day readings keep the calendar formatters.
- Search Engines asks for indexed pages over the chart's own period: the
  window, or the custom Start/End range the daily read used (`startDate` /
  `endDate` on the trends read). The coverage query keeps its previous data
  while a new window loads. Run completions invalidate the `trends` query
  domain (`site-audit`, Google and Bing syncs).
- Inside a section card, use `frame="none"`; never nest cards.
- The ads performance chart keeps its own tiles until its per-day rates come
  from the API: CTR is charted from `daily.ctr`; CPC, conversion rate and cost
  per conversion have no per-day field yet.

### Bing workspace

`components/project/BingSection.tsx` owns the Search Engines tab's Bing view.
After the first sync, use the report tabs to keep performance, index and crawl,
sitemaps, search demand and settings separate. Keep drafts on a tab change.
Before sync and in the public demo, keep stored coverage available directly.
Gate URL inspection on write access, including keyboard submission.
It reads only stored data on mount, with additional stored reads on report selection.
These include `/bing/traffic` (clicks, impressions and CTR,
with the API's `periodComparison` and `trends`), `/bing/queries?groupBy=week`
(the position figure, its `comparison`, and its weekly line), the `index-coverage`
trend for Bing indexed pages, keyword demand, coverage, inspections, crawl stats,
sitemaps and site settings. A query or page row opens on its own stored weeks
(`match=exact&groupBy=week`) in a sheet; the other side of the pair (`/bing/query-pages`,
`/bing/page-queries`) is a live Bing read behind "Load … from Bing", never
automatic and absent in embeds. A refused live read is a caution `Notice` with
Bing's reason and "Try again". Before the first `bing-sync` the
performance report is an `EmptyState` with "Sync Bing data now", and demand, sitemaps and
settings stay hidden. It reads the latest `bing-sync` run (polling while it
is queued or running), not its own state, so a sync still reads as running after
leaving the tab or when Refresh search data started it; a failed run shows its
error, and a run that finished after Bing's data was read reloads it; index coverage from inspections always shows.
The latest crawl day is the first row of Crawl by day, and its
crawl errors are a caution `Notice` above the list, not a second figure row. Site settings is
one row per setting (a value, or a count that opens to its rows); owner-only
settings read "Owner key needed", never a failure. Every figure and change is the
API's; the component counts list rows and lays out, nothing more.

### Local presence setup

`components/project/GbpSection.tsx` onboards Google Business Profile from the
dashboard through the existing endpoints only: Connect starts the shared Google
OAuth popup (`lib/google-oauth-popup.ts`, also used by GSC) with type `gbp`;
a connection with no discovered locations loads `GET /gbp/accounts` and offers
discovery for the chosen account; later discoveries reuse the project's account,
and switching accounts stays the CLI's `--switch-account`. "Track new locations"
is the CLI's `--no-select-new`. Disconnect (`DELETE /gbp/connection`) asks for an
inline confirmation that names the cleared data. None of these controls render in
embeds or the public demo, where the CLI steps remain the setup guide.

### Sitemaps (both engines)

Google's and Bing's sitemap cards are one `SitemapsCard` over the stored
`GET /sitemaps` read (`canonry sitemaps`). Each shows the engine's list and,
first until a column is sorted, what it is missing (a caution count beside the title, and a
"Missing" row saying where it was seen with a visible "Add to Google" / "Add to Bing").
The comparison is the API's; the card only lays it out. A row sent from here
reads "Sent" until the next sync lists it. Typing a URL is "Add another".
Rows (`SitemapTable`) show the path, one status badge (issue counts beside it),
URLs, Submitted ("Via index" for a file inside an index, "Not submitted" when
the engine found it), Last read, and actions on hover or focus (always on
touch). An index starts closed. A Google path drops the host only when it is
the property's own (`sitemapPathLabel`). Google's two bulk resubmits are one
"Resubmit all" `ActionMenu` over the stored list. A read-only Google grant
swaps Add another for a "Read-only access" caution and Reconnect. Neither card
calls an engine live to show the list; the Google sync and `bing-sync` store it.

### API calls (Critical)

A connected Search Engines tab reads stored evidence on mount. Google property
lists load on explicit actions; a connection awaiting its first
property may load that picker on mount. The latest stored GSC sync failure
supplies the initial error signal, and live property errors appear on opening
setup or refreshing properties. Sitemap lists are stored by the syncs, never loaded live.

AI performance (`GscAiPerformance`) reads what the syncs saved, for everyone who
can see the project. A failed read says so and never falls back to Google. Only an
administrator goes on to a live report (`GscLiveReport`): for a social or video
account, a search type or dates that a sync does not save, or a website that no
sync has read yet. The accounts load when their menu opens. Live reads start with a
plain query key, so a refresh of stored Google data never repeats them.
Use the server's ungrouped totals and matched AI shares, never sums of page rows.
Dates and Total reuse the dashboard. Each additional property comparison needs
an explicit click. Platform properties belong in this report and never in the
website sync picker. Stored refreshes and token rotation keep the open report.
Changing the project, website, OAuth grant, access, or report inputs discards prior
live results. A website change clears stored sitemap rows even while their
replacement read is pending. Keep these property-wide figures separate from
portfolio measurements. The public demo reads its saved figures and has synthetic
handlers for the accounts; it never invokes Google's live reads or grants write access.

**Every web call into the canonry API MUST flow through the generated
`@canonry/canonry-api-client` SDK.** Raw `fetch()` and `XMLHttpRequest` are
banned in `apps/web/src/` (lint-enforced by `canonry-guards/no-raw-http-web`) — the only exceptions are
`src/api.ts` and `src/api-aero.ts`, which are the SDK wrappers /
EventSource consumers respectively.

Why: the generated SDK is regenerated from the OpenAPI spec on every
`pnpm gen`, so types stay in lockstep with the server. Raw `fetch()`
also bypasses the `heyClient` response interceptor that handles 401/403
auth expiry — a missed-fetch login bug is silent until the user
notices their session died.

Two ways to call the API; pick by what you're building:

**1. TanStack Query hooks (preferred for cached reads + mutations)** —
generated `<op>Options(...)` / `<op>QueryKey(...)` / `<op>Mutation(...)`
helpers from `@canonry/canonry-api-client/react-query`, passing the
exported `heyClient` from `src/api.ts`:

```typescript
import { useQuery } from '@tanstack/react-query'
import { getApiV1ProjectsByNameOptions } from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../api.js'

function useProject(name: string) {
  return useQuery(getApiV1ProjectsByNameOptions({ client: heyClient, path: { name } }))
}
```

- Cache keys are derived from path + query params automatically.
- Auth-expiry (401/403) flows through the `heyClient` response interceptor.
- A web page where JSON was due (`webPageError` in `src/api.ts`: a network sign-in, a
  proxy's error page, a wrong base path) is an error in both request paths, never data.
- Generated types come from the spec; consumer types stay in sync.

`createQueryClient` installs successful-write refresh handling on `heyClient`.
It starts background refreshes of affected generated/composite reads and global
lists, marks inactive reads stale, and never holds a successful write open for
refetches. Cancel only active reads; imperative initial loads must retain their
promises. Run launches refresh run state; completion refreshes results, without
rescanning analytics or live integration reads on launch. Direct SDK calls and API wrappers share
this path; don't add a second ordinary success refetch. Job completion and local
imperative state still use their own refresh flows. New composite query keys
must declare their project identity position in `queries/query-invalidation.ts`.

**2. Typed wrappers in `src/api.ts` (for composites + imperative reads)** —
each wrapper is a thin shim over a generated SDK call that handles `ApiError`
mapping + 204 No Content + base-path resolution. Use them when you need
composite orchestration (parallel fan-out, multi-endpoint queryFn) that the
generated `<op>Options(...)` helpers can't express in a single call.

```typescript
const projects = await fetchProjects()  // returns ApiProject[]
```

If a wrapper you need doesn't exist, **add it to `src/api.ts` calling the
generated SDK function** — don't reach for `fetch()`. The pattern is:

```typescript
export function fetchMyNewThing(name: string): Promise<MyNewDto> {
  return invokeWeb<MyNewDto>(() =>
    getApiV1ProjectsByNameMyNewThing({ client: heyClient, path: { name } }),
  )
}
```

The public demo (`canonry demo`) serves this same build and refuses every API
read it does not know, so a page that starts reading a new route breaks there.
Open the route in `DEMO_READ_ROUTES` (`packages/canonry/src/demo/access.ts`)
with sample data, or list it with its reason in
`packages/canonry/test/demo-access.test.ts`. Run that test yourself: CI skips
tests on some pull requests.

### Query control and measured results

ProjectPage owns the measurement scope control. Place it beside the market
and class in the desktop AI Visibility toolbar. Keep it in the project context
row on narrow screens and in tracked Queries. Tracked Queries decide it from the query-tracking workspace for
every role. Tabs own recovery. Scope-blind tabs show Project-wide only when
scoped. Scope options come from the server on both surfaces. `projectScopeSlot`
in `lib/project-scope.ts` decides the slot for each tab; embeds get none. The
row's report picker reads `useVisibilityReportFirstPage`, whose key is
`visibilityReportFirstPageQuery`, the same first page the workspace and class
normalization use, so the row adds no request. The tracking picker observes the
Queries body's own workspace key and takes `workspace.scopeOptions`; a scope
change there drops the market. Both pickers bind the trigger to the URL
selection, and the label stays sr-only so `aria-labelledby` still names it.

AI Visibility property drilldowns retain an explicit `measurementMarketKey` in
URL, aggregate, evidence, pagination and cache identity. Linked groups use only
server-declared market keys; never infer query geography from a label or shared
property membership. Standalone property questions are grouped by saved market.
Query administration remains an assignment editor; entering it clears the report's
market intersection instead of silently widening a scoped edit. Linked markets
stay under their explicit groups in both pickers; searches include nested markets.
An explicitly selected market survives property navigation even when its group has
multiple markets. Group rows and saved group URLs retain the report's existing
filters; a navigation link alone must not change their totals.

An Advanced Property scope in AI Visibility offers a `Property details` link to
`/properties/$targetKey`. Breakdown rows still change the report scope; the link
lives only on the Property scope and is omitted in embeds and Simple projects.
Links between the report and the Property page carry the search through
`carryVisibilitySearch`, which drops one-shot triggers such as `onboarding`. The
Property page reads `queryClass` from that selection; an unset or unclassified
class resolves to the first class the Property is assigned and is written back,
matching the report's normalization. Its overview, evidence, and competitor reads
take no market, engine, model, location, date range, or saved sweep, so carried
filters are disclosed as `Filters not applied`, never applied. The market
section's overview link returns to the whole-site scope.

The Property page (`MeasurementPropertyPage`) lists the published names and qualified names (`PropertyNamesSection` in `advanced-measurement/PropertyNamesEditor.tsx`). Writers get an inline editor that saves through `upsert-target` into the measurement draft, creating the draft against the active revision when none exists, and never publishes; viewers and embeds get the read-only list. It refuses to write into a draft started from an older revision, flags names saved in the draft and not yet published, and drops an emptied qualified list instead of storing `[]`. A save compares the draft's current names with the ones the editor opened on and shows the conflict notice rather than overwrite a change made elsewhere (the draft ETag covers only the save's own read), and a save that changes nothing never creates a draft: an open draft turns every Property's next step into finishing setup. Inline warnings come from `measurementTargetNameIssues` / `measurementTargetNameIssueMessage` in contracts, the same helper the draft API returns as `upsert-target` warnings, checked against the same brand names: `effectiveBrandNames` of the project read, which the next publish freezes (the published revision's names only when that read fails). "Cited on other queries" reads `shape=other-queries` for the page's class and displayed run: answers to queries assigned to other Properties that cited this Property's pages, outside its rates, each linking the Property it was asked for and reading the answer through that Property's `measurement-question-result`.

In Advanced Query results, a Cited cell with `uncheckedSources` keeps its rate or `Not measured`, adds what the saved links cite (`UNCHECKED_SOURCES_COPY`) and swaps the missing-evidence tooltip for the plain-words "partly saved" one; Property outcomes adds the server's `summary.notMeasuredUnchecked` line. Beside per-property numbers, the older site-wide cited flag is named `<domain> cited (any page)` (`siteCitationLabel` in `lib/project-evidence.ts`): Advanced Project signals badges (only phrases whose `siteCitation` is not false: competitor and Business Profile insights borrow the states for another subject) and the Advanced Competitor history "you" row. Simple surfaces keep the bare label.

`ProjectPage` owns the shared measurement URL selection and the `/queries` route.
`QueriesSection` in `DiscoverySection.tsx` owns tracked assignments and the separate Research workspace.
Simple tracked queries group by topic once the project has one (GET /topics): one `tbody` per topic in the API's order with a `th scope="rowgroup"` heading, then Unassigned, and no pagination; search also matches topic names and hides groups it empties. A heading spans the whole table, so its content is sticky inside the table's scroller and wraps within the visible width on a phone. Writers get New topic, Rename and Delete (an inline confirm that says how many queries move to Unassigned; answers stay) and Move on each row, a native select laid over its icon and named "Move {query} to a topic", which moves the query through PUT /topic-assignments, optimistically, reverting with a toast when refused; a native menu is never clipped by the table's scroller or its sticky actions column. Use strong query names in both flat and grouped rows. Put Advanced properties and markets in separate columns when a market applies. Open assignment details under the row from the market, or from the property when the Market column is absent. A scope or workspace revision closes those details while preserving focus on a surviving query action. When every query in view shares one measurement (one state, one day), the Measurement column is left out and that state shows once beside the count; otherwise the column shows a measured row's day alone and each exception's badge. Keep Advanced flat until it stores topics. A shared class or outcome belongs above the list only when every visible match agrees. Selecting a query opens history. Keep Edit visible for writers and expose secondary actions on touch, hover and keyboard focus. Topic writes skip the global error toast and update the topics cache from their responses. Viewers see the groups without controls. Advanced workspaces and embeds never read /topics.
Research retains ICP discovery and bounded tests. Promotion must use query-tracking preview and commit.
Advanced tracked query scope and class filters must both honor URL selection, including the class labels for shared assignments. Show saved excerpts only for the matching run, revision, query execution, engine, model and context. Resolve at most one execution per loaded check. Wait for a narrower selection when several match. Simple tracked rows have no assignment classes, so retain their complete list and omit the class control even when the shared report URL carries a class filter. Retired scope keys require explicit recovery before scoped edit actions are available; the body keeps that recovery while the context row names the saved scope as unavailable. The tracked body renders no scope picker. Expose assignment membership behind an accessible disclosure. Within a Group, expand Subgroups before a collapsed All properties shortcut; leaf Properties remain expanded and collapsible. Reopening restores the selected Group or an explicit parent of the selected Property. Search results remain visible across matching levels.
Research starts with direct query entry. Run once hides all pattern controls. Repeat modes offer saved patterns as an optional disclosure, not a required Template selector. Allow authorized writers to save named patterns in the browser. Repeat mode selects explicit markets, properties, or configured locations. Never expand groups implicitly. Use the shared research helper for declared variables and reject unresolved placeholders. Show every resolved query and its independent provider location before submission. Preserve editable previews and require a new review after setup changes. Submit exact reviewed queries with explicit provider, model, location, and applicable plan revision to the atomic research batch endpoint. Reuse the request key after an uncertain response. Keep direct and location-only research available without a plan or during hierarchy read failures. Save pattern provenance separately from final text. Show final-text classification and carry saved scope into tracking review. Research labels describe project brand-name/domain checks, not verified property identity. Keep saved answer engine, model, and location visible. Research and both Advanced answer views share `AnswerMarkdown` for contextual heading levels, lists, emphasis, safe external links, and no remote images. Saved answers use normal page scrolling and offer exact-text copying with inline feedback. Keep source details in a counted disclosure, preserve evidence classification, and reflow property answer rows within narrow containers. Closing scoped answers restores focus to their initiating engine button when available.
Use the server-reported research `access.canRun` and `dailyRunLimit` for both direct and repeat research. Do not infer research permission from general `canWrite`; a research-only credential can run queries without broader write authority. Limited accounts use safe provider choices from stored history, never `/settings`, pattern saves, ICP discovery, or tracked-query promotion. Signed-in viewer authority still requires the deployment opt-in on the server. Each destination run counts toward the same project daily cap across browser, API, CLI, and MCP.
Keep query editing beside the tracked list. The form uses the setup's controls: `PANEL`, `ACTION`, shared `Field`s, and `TickPicker` (`advanced-measurement/AssignmentChoices.tsx`) for groups, markets and Properties in one searched list. **Review changes** stays on; when input is missing it asks the server nothing, names each gap at its field (`missingInput`) and moves the focus to the first one. No warning stands there before that. **Add query** leads back to a form that is already open and keeps what is typed. Expanded Simple topics can collapse. Search reveals matches without changing saved disclosure state. Restore the initiating control on cancel. After query publication, invalidate the project's query and measurement reads together. A refused preview or commit refreshes the workspace version while preserving the editable draft. A successful commit closes and resets the composer and restores focus to Add query; a failed commit preserves the input. Simple workspaces have no published Advanced plan, so only Advanced shows publication guidance. Missing query provenance is unknown, not evidence of an old query.

Advanced setup (`components/project/advanced-measurement/`) has four steps: Import, Properties, Queries and Review. `AdvancedMeasurementSection` owns the draft and every write, chaining the ETag through a change of several calls. The step line takes its counts and ticks from the saved draft and each `N to fix` from the server's check (`setupStepStatuses` in `setup-steps.ts`), never from the steps someone has opened; it is navigation for editors and viewers, and only a step with nothing to do yet is locked. While a change is being saved the whole line waits, so that the form it came from can still say it was not saved. `useSetupCheck` runs `diff-preview` after each saved change, and after a change of the project's settings (`configRevision`), which the plan is compiled from too; problems show while they are made and Review has nothing to start. A step gets its tick only from an answer of that check, and a check that fails keeps the problems it already knew. `setup-checks.ts` words each compiler rule once, however many items break it; a new rule in `measurement-draft-compile.ts` needs its copy there and a row in `test/advanced-measurement-setup-model.test.ts`. Publish sends only the ETag, base revision and checksum the last check covered, and a refused publish checks again.
Import lists the sitemap's folders (`measurement-discovery` without a rule) and imports the ticked ones one after the other. Their new pages are included at once, because picking the folder was the choice. A page the import links to an existing Property (`rebind` in the warning's path) stays `proposed` until someone chooses in Properties, which finds the possible Properties itself (`measurementRebindFinder` in contracts, the server's own rule), so the choice survives a reload. Going over `MEASUREMENT_DRAFT_MAX_TARGETS` is said before the import and never stops it: only included Properties count. A URL pattern and adding by hand (the same `upsert-target` as CLI and API) cover the rest.
Properties lists every page of the setup. Groups are made from ticked Properties, and leaving a Property out also takes it out of its groups and queries. Changing a display label never substitutes matching names. A name the import left uncounted because it lacks the brand (`target-name-unconfirmed`, a warning that does not block publishing) shows once above the list (`Notice`), in its row, under the **No names** filter and on Review; `confirm-target-names` counts one, the selected or all of them, and a new Property name with the brand in it counts by itself (`renamedMeasurementTarget`, which `DraftNamesForm` announces before saving). After publishing, `UnconfirmedNames` in `VisibilityTrendSection.tsx` says above the numbers how many Properties Mentioned leaves out, for this or any other reason that they have no name. Name edits preserve Target identity, URL coverage and assignments; `DraftNamesForm` holds one Property in its row and every Property of a problem in Review, with one Save. An open form calls `useUnsavedInput` (`setup-forms.ts`), so the setup asks before another step or page takes typed input away, and `useRebase`, which moves what is typed onto what someone else saved meanwhile. Queries are ticked first and assigned from the bar, which enables Assign only for the choice the server has previewed; assignments name an audience (`groupKeys` or `targetKeys`), never a guessed Property. Optional market authoring uses `upsert-market` with exact frozen usage-edge triples, preserving any existing group association; the UI never expands Property selection into unstated provider/location/query membership. Drafts without frozen assignments publish their initial setup before creating markets.
The setup's draft state and Discard changes stand in the page header through `SetupHead`. Its forms, tables and selection bars share `advanced-measurement/setup-parts.tsx`. `StepActions` holds Back and the way on at the bottom of the window; pass `pinned={false}` while rows are ticked, because `SelectionBar` stands there then, or while a row's form is open, which hides the bar and disables the ticks. `publishedChanges` in `setup-checks.ts` compares the checked draft with the live plan by checksum, and Review keeps **Publish setup** off when they are the same. Optional parts open with `Fold` or `FoldRow` (`components/shared/Fold.tsx`). A finished action reports in a toast, because the list it changed can be longer than the window.
Research opens from Queries and Advanced setup from Project settings. Neither has a menu item, so `ProjectPage` names their page titles.
For Advanced Measurement, `VisibilityWorkspace` in `VisibilityTrendSection.tsx` consumes the server's frozen report. On clean URLs, normalize to the selected class using that exact population from the first all-class response; retain its cache timestamp and generated query-key identity so invalidation and scoped pagination still fetch correctly. Normalization writes the URL with `replace: true`, so it adds no history entry. Load Project signals when opened. Keep competitors expanded in both modes.
`VisibilityOverview` renders the Advanced overview: `VisibilityResultsToolbar` above the `VisibilityWorkspace` it keys by the whole selection except the open answer. The toolbar reads `useVisibilityReportFirstPage`, which is not keyed, so it mounts with the first available report and stays mounted, with its focus and open Filters panel, while a filter change reloads the results below. It is absent before the first report, on error, and for the v1 and unmeasured fallbacks. The toolbar holds the desktop scope picker, Market where applicable, a single Query type segmented control with all three classes, the run state and date, Filters, the Property details link, and Manage queries (never in embeds). Put removable tokens for non-default URL filters on a separate line so the actions keep their positions. Every control value and token reads the URL selection, never the server echo; choice lists come from the displayed report and always keep the URL value. The inline Filters panel (engine, location, model, UTC dates, Results from) starts closed. Escape returns focus to its button. Clear filters removes these filters and any explicit `measurementRevision`. Keep scope, market, class and the `runId` drawer. A revision in the URL gets a removable token, “Saved check” status and the same label on its comparison and breakdown. The effective revision returned by the server alone does not pin the report. Tokens and toolbar buttons use the shared rectangular `Button` sizes and `text-button-14`, never pills. An Advanced explicit date range is a token, not context-row meta.
Keep branded, non-brand, and unknown populations separate. Format server rates without deriving them from counts. Query results show each query once, with property and location details shared only when every engine row has identical context. Keep differing contexts beside their engine. A single-answer rate of 0 or 1 may read No or Yes, unless it carries `unattributed` or `unchecked`, which keeps its count; preserve multi-answer rates/counts and explicit unavailable evidence. Every Cited rate shows `uncheckedSourcesLabel` and every Mentioned rate `unattributedAnswersLabel`, through `excludedAnswersLabel` in `src/lib/format-helpers.ts`, never under the other signal; the Advanced trend adds `REPORT_TREND_UNCHECKED_NOTE` when a plotted Cited point left answers out. Engine rows reflow on narrow screens while retaining their mention/citation labels and answer action.
Respect explicit query-type links. Resolve the displayed population once per report. Prefer non-brand for a split basket and preserve unclassified history.
Simple history without query labels must show its saved unclassified results on arrival. In the all-query view, omit Simple classes with no current or historical queries when another class has results; keep Advanced unmeasured classes explicit.
Group the trend heading, comparison caption and headline figures with the trend inside one ReportFrame. Include Properties mentioned only at aggregate scope. Every tile label carries an `InfoTooltip` from `REPORT_HEADLINE_HELP` in Simple, Advanced aggregate and Property scopes alike. A tile prints the server rate with its metric's change inline beside it in `REPORT_CHANGE_COPY` words (`Up 4.2 pts` positive, `Down 4.2 pts` negative, `No change` and a metric's `No earlier value` secondary; an unavailable or inapplicable current value prints nothing), then one supporting line of `numerator of denominator answers|properties`, plus a second line from `unattributedAnswersLabel` when the server's mention rate carries `unattributed`, or from `uncheckedSourcesLabel` when its citation rate carries `unchecked`; `formatPointDelta` only formats the server delta, and a null rate prints its reason with no change. Use “Visibility trend” when the adjacent query type selector identifies the plotted class. Keep the class in the accessible heading and beside each value. Show it visibly in the heading when there is no selector or the chart covers a different class. The caption is the one place the comparison is named: `12 queries · 36 answers · vs Sep 8 sweep`, where the previous sweep is an observed instant that keeps its year unless it falls in the displayed sweep's year, the one population-level `REPORT_CHANGE_COPY` reason replaces the `vs` part, and `no-selected-run` or an absent `comparison` leaves the comparison unnamed; its explanation `InfoTooltip` stays beside it. The trend legend is a checkbox fieldset whose last visible series cannot be hidden; Cited draws dashed with hollow dots. Order: strip, trend, Scope breakdown (4px bars at the server rate, none for a null rate), Sentiment when available, Property outcomes, Query results, Competitors.
Keep section typography and dividers consistent via `.visibility-disclosure` and its label and meta styles. Start Property outcomes collapsed and Query results open. Show the server’s distinct query count on the closed row and keep the answer count and scope in its accessible name. Retain the toggle and open the matching result when following a deep link. Competitors follows the query results as an expanded section with a real heading. Only interactive disclosures have a toggle and a focus ring.
In Simple query evidence, show Mentioned and Cited together. Count answers separately by engine and location. Keep earlier answers out of current counts. Source-free answers have no citation measurement. Changing the preview signal must leave the two counts intact. Limit change labels to the completed snapshot run and retain the full timeline for inspection. Key location history by project, sweep revision and selected location.

The Advanced `Property outcomes` disclosure matches its Query results and Competitors siblings: a bold label and, beside it, the server's own `summary.outcomes.total` as `12 properties` (`1 property` singular). Never sum the buckets to get it; the response schema already requires the partition to sum to `total`, so a drift must stay visible rather than be papered over by a UI count. The buckets keep their labels and order (mentioned and cited, mentioned only, cited only, neither signal, not measured). `REPORT_OUTCOMES_HELP` explains all of it, and its `InfoTooltip` sits in the opened panel beside the bucket list, never inside the `<summary>` — a button there would toggle the disclosure on click and join the summary's accessible name. Its copy states what the server computes in `outcomeCounts` / `targetPresence` and nothing beyond it: the buckets count properties rather than answers, `citedOnly` is the engine using the page as a source without naming it in the answer, `notMeasured` covers both an unmeasured property and a half-measured one (calling that "mentioned but not cited" would assert an absence nothing measured), and one verified signal survives a later uncertain answer. The partition reads a property's own two signals and no competitor's, so neither this copy nor the same sentence on `measurementOutcomeCountsSchema` may say a rival was recommended instead — `citedOnly` never measured one. Give the five buckets five distinct counts in any test fixture, or a rotated tuple list renders one bucket's count under another label and still passes.
In both report modes explain matching lines in the legend only when both signals are visible and measured at the same rate at every point.
Never draw an empty trend chart when every server rate is unavailable. Chart tooltip labels show the observation date without the time. When a chart has rates, retain its history table for screen readers without a duplicate visible disclosure; comparison guidance lives in the info tooltip beside the trend legend and the chart’s accessible description. If no rates can be plotted, show the history table for recorded sweeps, including dates and comparison markers for partial measurements.
The scope picker starts with top-level Groups. Browse uses explicit frozen parent-group relationships and property memberships; keep query-context Markets separate. Search can find nested Groups and Properties. Never infer hierarchy from labels or property counts. Report recovery reads the typed `error.details` through `apiErrorDetails` and `parseVisibilityReportScopeErrorDetails`, never the message text: a retired market offers Show all markets and clears only `measurementMarketKey`, a retired scope offers Show whole site, and any other failure offers Retry.
An overlapping peer group's breakdown measures only the intersection. Omit its full property count and label the link “Open full group” or “Switch group” with an active market.
Scope changes must preserve unrelated URL state. `measurementRunId` must never write the global `runId` drawer parameter.
Keep `Run AI sweep` project-wide and admin-gated. Do not offer scoped sweeps or expose query administration in embeds.
Managed deployments also suppress the sweep confirmation and guard its submit handler. The separate competitor-history disclosure retains pinning, follows the shared project/group and query-class selection, and uses its own explicit history window; it stays absent for unsupported Property, Market, and unclassified scopes.

### Invalidation strategy

Pick by intent (documented at every call site in `mutations.ts` /
`run-invalidations.ts`):

- **Exact key** — `getApiV1<op>QueryKey({client: heyClient})`. Use for the
  literal top-level lists (`/projects`, `/runs`). Doesn't touch any
  per-project sub-endpoint.
- **Predicate by op-id prefix** — `query.queryKey[0]._id.startsWith('getApiV1ProjectsByNameBing')`.
  Use for whole-domain invalidations after integration mutations (Bing
  disconnect, GSC sync, GA sync, traffic source connect).

**Don't use `'getApiV1Projects'` as a prefix** — it greedily matches every
per-project sub-endpoint (Bing, GSC, GA, etc.) and churns unrelated caches.
For "the projects list" use the exact-key form.

Aero's reads (`getApiV1ProjectsByNameAgent…`, under `/agent/`) share their
prefix with Agent Readiness (`getApiV1ProjectsByNameAgentReadiness…`). Match
Aero reads with `isAeroQueryId` in `queries/query-invalidation.ts`, never the
bare prefix, or an Aero write re-reads every scan.

### Spec gaps (loose-object endpoints)

A handful of endpoints (~41) still return `looseObjectSchema` in the spec —
the SDK types them as `Record<string, unknown>`. Two options when you hit
one:

1. **Add the schema (preferred):** define a Zod schema in
   `packages/contracts`, register it in `packages/api-routes/src/openapi-schemas.ts`,
   flip the route to `jsonResponse('...', 'YourDto')`, run `pnpm gen`. The
   `packages/api-routes/test/no-new-loose-routes.test.ts` count cap will go
   DOWN by one.
2. **Cast at the consumer (only if the schema work is genuinely deferred):**
   call the generated SDK helper and cast the response to the hand-typed
   `Api*` shape:
   ```typescript
   const data = (await queryClient.fetchQuery({
     ...getApiV1ProjectsByNameMyLooseEndpointOptions({ client: heyClient, path: { name } }),
   })) as unknown as ApiMyLooseShape
   ```
   Leave a TODO referencing the schema work.

**Do not add new `looseObjectSchema` routes.** The lock test
(`no-new-loose-routes.test.ts`) caps the current count; new endpoints must
ship with a registered Zod schema.

Base path comes from `window.__CANONRY_CONFIG__.basePath`. Never hardcode `/api/v1`.

### Managed run kinds

On AI Visibility, `ProjectPage` reads run admission with `selection=manual` for its sweep button
and skipped-provider confirmation, and `selection=scheduled` for the schedule
notice. When those admissions differ, notices name their scope. Held admissions
refresh at the earliest provider retry deadline and stop polling once clear;
deadline refreshes never invalidate saved sweep results.
Provider-settings recovery requires both write access and instance administrator
authority; project-scoped writers receive the administrator recovery instruction.

`isDashboardManagedRunKind(kind)` reads the optional deployment list, with
`managedSweeps: true` as the legacy answer-visibility-only fallback.
`isDashboardManagedSweeps()` delegates to it. When true,
replace answer-visibility launch controls and empty-state launch instructions
for every dashboard role, including admins. `ManagedSweepStatus` reads
`GET /projects/:name/schedule?kind=answer-visibility`; only an enabled schedule
with a valid `nextRunAt` gets a calendar date in the schedule timezone. The
AI Visibility checks row shows `Next check: Sep 23` or a concise running or
unavailable state, without a tooltip, time, or team-ownership copy. Omit the
Advanced default `Recent measurements` label; preserve explicit historical
ranges. The component accepts a schedule kind.
Managed `site-audit` hides viewer scan controls and next-scan settings; admins
retain them. Gate `startScan` and `startAudit` themselves, including recovery
callbacks, and keep all progress, score, map, page, failure, partial and dead-link
evidence visible. Agent Readiness reads the site-audit schedule and falls back to
“Scans are run by your Canonry team” without a date. The admin-only creation
scan in `OnboardingSetupPage` is outside this client policy. Other kinds keep
their existing controls. The operator's manual lever is `canonry run <project>`, and the flag
must never enter authorization checks. Unset/false preserves existing markup.
Keep queued/running signals, baseline results, and failure details visible.
Settings keeps schedule reads but hides create/edit/pause/resume/delete controls.
Aero blocks typed `/run-sweep` at submission and uses `read-only` scope in
managed mode, regardless of a saved write preference; hide its scope toggle.
Use the existing `ProjectPage` scenarios for Simple and Advanced. Check
the controls together in each mode. `ProjectPage` does not supply
`AdvancedMeasurementOverview.onRunMeasurement`.

### Read-only embed mode (#716)

When the server injects `window.__CANONRY_CONFIG__.embed` (via `canonry serve --embed`), `RootLayout` (`src/App.tsx`) takes a chromeless branch — placed AFTER every hook so Rules of Hooks hold on both paths — rendering only `<Outlet/>` inside a minimal `app-shell-embed` shell with NO sidebar / topbar / mobile nav / footer / drawers / `RunNotificationObserver` / `Toaster` / `AeroBarHost`. The optional `embed.views` allowlist gates the route via `embedViewIdForPath` (a non-allowlisted route renders a `embed-view-unavailable` state instead of the page, so surfaces like `/settings` are not reachable inside the iframe — a presentational gate, NOT a security boundary; the API key scope is the real boundary). The optional `embed.projectTabs` allowlist is a FINER gate. Every project surface reads it through `effectiveEmbedProjectTabs(getEmbedConfig())`, never raw: outside embed that is `undefined` (all tabs); inside embed `filterEmbedProjectTabs` maps retired keys to their current key (`normalizeEmbedProjectTabs`: `technical-aeo` becomes `agent-readiness`) and normalizes the list against `EMBED_PROJECT_TABS` (`overview`, `search-console`, `seo-data`, `local`, `activity`, `traffic`, `backlinks`, `agent-readiness`, `history`, `settings`). That is only the client's render list: the server enforces its own narrower read allowlist (`SERVER_ENFORCED_EMBED_PROJECT_TABS` in `packages/canonry/src/embed.ts`: `overview`, `agent-readiness`), so the other tabs can render while their API reads are refused. `portfolio`, `queries`, `discovery`, and `conversions` are always dropped, even when the host names them. An embed with no list gets every tab in `EMBED_PROJECT_TABS`, and a list with no valid tab falls back to `overview`; the server's boot-wide config already defaults an unset list to `overview` (`packages/canonry/src/embed.ts`). `ProjectPage` filters the subnav to that list, and `resolveEmbedProjectTab` falls a direct-URL hit on a hidden tab back to Overview (or the first allowed tab). A child route with no subnav entry gates on the tab it belongs to, through the same list: the Property detail route (`/projects/$projectName/properties/$targetKey`, `MeasurementPropertyPage`) is governed by `portfolio`, so in every embed it renders "This view is not available here." with a link back to the project overview, and fires no measurement reads. That matches `ProjectPage`, which skips the plan read and renders no Property links when embedded. Agent Readiness's allowlist token is `agent-readiness`; a host list that still names `technical-aeo` keeps the tab, so never compare a tab key against the retired token. This is what `embed.views` cannot do — every `/projects/*` collapses to the one `project` view id. Same posture as `views`: presentational, NOT a security boundary; the API key scope governs data. The optional `embed.theme` supports `mode`, `bg`, `fg`, and `accent` through `embedThemeStyle` (sanitized, via the React `style` prop). Font overrides are unsupported. Every dashboard uses the bundled Geist files. With embed off, `getEmbedConfig()` returns `null` and the full chrome renders exactly as before.

`AuthGate` never renders its sign-in, setup or account form in an embed: once the session is refused (a signed-out first `/session` read or one that keeps failing, a 401, a signed-out re-check) it renders `EMBED_RELOAD_COPY` in the embed shell and theme, with no button and no cause: on the hosted service an expired link answers 403 and never reaches it, so "open too long" would be false. Keep that guard at render, after the `ready` branch, so a new path into a sign-in state cannot reach a client.

A first read the server could not answer (429, 5xx, another page in its place, no connection) says nothing about who is signed in, so `AuthGate` never opens a form for it. `gateStep` (`gate-step.ts`, proved) turns the account read and the session read into one step. `ServerWait.tsx` picks the pause (the answer's `Retry-After`, else 1, 2, 4 and so on up to 30 seconds, and never more than a minute), the gate asks again by itself, and a wait longer than the first two pauses says what is wrong with **Try again**. A form whose own request got no answer says so (`signInFailure`) and keeps what was typed; it never calls the password wrong. What follows a sign-in waits the same way: the access check (`/keys/self`) keeps the dashboard locked and never asks for a right password twice, and a setup link tries its token again, which the server spends only with the session it answers with. A refusal is an answer: it leads to the form or to the access error. An embed shows its reload message meanwhile and opens once the engine answers.

### DTO types — generated vs hand-typed

`src/api.ts` re-exports the generated `RunDto`, `QueryDto`, `CompetitorDto`
as `ApiRun`, `ApiQuery`, `ApiCompetitor`. Use the `Api*` names — they're
the same shape but the alias makes it clear the source is the spec.

A few `Api*` interfaces remain hand-defined (`ApiProject`, `ApiSnapshot`,
`ApiRunDetail`, etc.) because the generated shape would cascade
`displayName: string | undefined` / `createdAt: string | undefined` drift
through every consumer that assumes those fields are always present.
Migrating each requires consumer-side review; track as separate follow-up
PRs rather than rolling into tooling work.

### Charting and graph rendering

**Recharts only, via ChartPrimitives.tsx, for analytic charts.** Never import
`recharts` directly. Lint enforces this.

```typescript
import { CHART_TOOLTIP_STYLE, CHART_AXIS_TICK, CHART_SERIES_COLORS } from '../shared/ChartPrimitives'
```

- Never add Chart.js, Highcharts, D3, Plotly, Nivo, or Victory. If Recharts is
  missing a feature, extend `ChartPrimitives.tsx` rather than adding a second
  library.
- Use `CHART_TOOLTIP_STYLE`, `CHART_AXIS_TICK`, `CHART_GRID_STROKE`,
  `CHART_AXIS_STROKE`, and `CHART_SERIES_COLORS` for consistent styling.
- Chart CSS variables (`--chart-series-*`, `--chart-tone-*`, `--chart-neutral-*`, `--chart-tooltip-*`, `--chart-grid`, `--chart-axis`) live in `styles.css`. In `ChartPrimitives.tsx`, use `var(--chart-*, <fallback>)` with the default dark value so themes can override it. Gauges and sparklines share `--chart-tone-*` and `--chart-neutral-grid-line`. Keep `PROVIDER_SERIES_COLORS` literal for engine identity. Slicing or appending alpha to a `var()` string breaks it.
- **Pick the date formatter by what the value MEANS, not by where it renders.** `formatChartDateLabel` (tooltips) and `formatChartDateTick` (axis ticks) are CALENDAR-DATE formatters: they read the `YYYY-MM-DD` prefix and apply no timezone conversion, so a day-stamped value can never shift. A real moment (a sweep timestamp) is an `ObservedInstant` — build it with `observedInstant(iso)` and render it through `formatObservedInstantLabel` / `formatObservedInstantTick`, which localize to the viewer. The branded type is what keeps the two apart; they are indistinguishable at runtime.
- **One date style everywhere: "Dec 12", or "Dec 12, 2025" in another year, and a time without seconds that names its zone ("Dec 12, 6:01 AM EST").** Days and times are in the viewer's own zone, never a fixed one: people in several zones read the same page. Ticks are "Dec 12" too, never "12/12". Use the shared helpers (`formatChartDate*`, `formatObservedInstant*`, `formatSweepDay`, `formatSweepInstant`, `formatSweepHour`, `formatClock`, `formatTimestamp`, and `formatZonedInstant` for a time in another zone, such as a UTC server day), never `toLocaleString()` or `toLocaleDateString()` on a date: those print the browser's numeric format. A test that checks a displayed day calls `pinClockIn2026()` (`test/date-display.ts`) first and expects the literal text ("Oct 27", "Dec 28, 2025"). The pinned clock keeps the test failing on an always-year date after New Year, and expected text built from today's year would not. Match a date with its whole line or the text after it: "Oct 27" is also the start of "Oct 27, 2026".
- **Never render a synthetic grouping key as a date.** An analytics bucket's `startDate` / `endDate` are boundaries anchored to the window's earliest run — nothing happened at them, and they sit days away from the sweeps inside. Label buckets with `formatBucketDateLabel` / `formatBucketDateTick` (`lib/visibility-trend-helpers.ts`), which read the bucket's real `dataStartDate` / `dataEndDate` / `sweepCount`. The boundary stays the x-axis key only.
- Custom SVG is allowed only for non-chart visualizations (gauges, sparklines,
  timelines) where Recharts is overkill.

**Narrow Agent Readiness exception:** the site map is a plain SVG
(`SiteAtlasMap`), not a chart. The earlier WebGL renderer (`sigma@4` through
`@react-sigma/core@6` and `graphology`) is still in the repository, though no page
renders it. Keep all Sigma/Graphology imports inside `SiteGraphSigma.tsx` and
`site-graph-sigma.ts`; every other visual stays on the Recharts path above.

The browser must never run graph layout physics. It receives the immutable
coordinates published with the crawl snapshot (Graphology ForceAtlas2 runs in a
bounded Node worker during publication). The renderer may pan, zoom, focus,
dim, filter, and derive accessible controls from those positions, but must not
mutate or recompute them. A missing/failed/legacy layout is an explicit
unavailable state, not a client-side fallback layout.

### Design tokens

`DESIGN.md` is the visual contract. `src/geist.css` defines the Geist palette,
typography presets, and named materials. `src/styles.css` maps them to Canonry's
semantic roles and shared component classes. Update both the implementation and
`DESIGN.md` when changing a foundation rule.

Color and chart tokens remain in a static, non-inline `@theme` block so the
full foundation is emitted and generated utilities reference `var(--color-*)`.
This keeps scoped light/dark themes live. Do not inline themeable color values.
Use semantic utilities (`bg-bg`, `bg-surface`, `border-default`, `text-primary`,
`text-secondary`, `text-link`, `text-on-inverse`) and tone utilities
(`text-positive`, `border-negative`, `bg-caution-soft`). The existing `mono-*`
and tone scales are compatibility aliases into Geist, not Tailwind zinc,
emerald, or rose palettes. Prefer a named semantic role over an off-ladder shade.

The UI uses locally bundled Geist Sans and Geist Mono. Choose a complete
`text-heading-*`, `text-label-*`, `text-copy-*`, or `text-button-*` preset rather
than assembling size, weight, line-height, and tracking separately. Labels are
for single lines; copy is for multiline content. Use the preset's strong or
mono variant when appropriate. Metadata and chart labels have a 12px minimum;
meaningful supporting copy is at least 13px. `lib/utils.ts` keeps typography
and text-color classes in separate `tailwind-merge` groups so `cn()` retains
both and callers can replace the default text role.

Use one named `material-*` preset on a bounded surface. It owns fill, outline,
radius, and shadow. Do not stack material classes or add another border/shadow
on the same edge. Layout classes still own padding and dimensions. A viewport
attached sheet keeps its attached edges square. See `DESIGN.md` for the role
map; preserve focus handling and accessible names when changing chrome. Review
adjacent sections together: a card edge followed by a section rule duplicates the
boundary. Use spacing there, and plain disclosures inside bounded cards.

The account menu (`AccountMenu.tsx`) offers Light, Dark and System as
`menuitemradio` rows and saves the choice in `canonry:theme`. Preserve their
accessible names, roving focus and arrow-key selection.
There are two kinds of tabs and no third. `WorkspaceTabs` switches between whole
views (the reports of a page, Research, a site's Pages and Map). `CountTabs` shows
the parts of one list, each with its count (Needs a fix, Passing). Both have one
tab stop, Left/Right and Home/End activation, and a named `tabpanel` connected to
the selected tab. With `menuOnPhone` a group that does not fit one phone line
becomes a menu. `SegmentedRadioGroup` picks how one view is drawn or which source it
reads, and has no panel. Activity, Conversions, Journeys, Runs, Settings and
Project settings still choose their view with it. A new page uses `WorkspaceTabs`.

A list grows below its rows with `ShowMoreRows`. One that the server cuts goes page
by page with `DataTablePagination`. Use a `ChoiceMenu` for a new filter, an
`ActionMenu` for a set of commands and a `PeriodMenu` for a period. A native select
belongs in a form's `Field`.
`ThemeProvider` wraps `AuthGate`, applies the resolved mode to the document root,
and follows OS/storage changes; Dark remains the initial default. The inline
bootstrap in `index.html` resolves the same preference before paint, after the
server's config injection. Keep both paths aligned. Embeds keep their own mode
(dark when omitted) and custom colors, with no standalone selector. Theme
overrides must reach floating layers too: a portal outside a themed container
does not inherit its tokens. Native controls use the corresponding `color-scheme`.
Keep chart/provider identity and the accessible Agent Readiness state palette
separate from semantic UI colors.

**Design-token ratchet.** `design-tokens/no-literal-palette` in `.oxlintrc.json`
rejects raw Tailwind palettes throughout `apps/web/src`. Only `ProviderBadge`
and `ChartPrimitives` are excluded for provider identity and chart fallbacks.
`pnpm --filter @canonry/canonry-web scan:colors` is a progress report; lint is the
gate. Keep chart fallback values synchronized with their CSS defaults.

Validation owns different risks:

- `test/design-tokens.test.ts` compiles Tailwind once to check text contrast
  and focus visibility. Check typography and layout in the browser.
- Browser checks prioritize complete desktop pages in both themes, including
  empty, zero, failed, and expanded states, with actual bundled fonts. Inspect
  hierarchy, repeated copy and adjacent borders as well as task completion;
  verify keyboard focus after closing or saving. Narrow layouts are a compatibility
  check. Typecheck, type-aware lint, and build remain required at final validation.

### Onboarding state and draft recovery

- Public domain/name/locale and unsaved query/competitor inputs restore from allowlisted session storage scoped by base path and project. Scan consent and provider credentials never persist. Saving clears the saved field's draft; Reset restores persisted project/query state, while Skip or leaving preserves unsaved inputs.
- `/setup` is one setup tracker (`ProjectSetupTracker`, `components/setup/SetupTracker.tsx`) in three contexts: the install’s first setup ("Set up your first project", focused shell, `onboarding=first-run`), Add a project (`experience=platform`), and an existing project’s setup (`?project=…`, "Project setup"). Rows are Website, Agent Readiness and AI Visibility, always in that order, each on its own `material-base` surface with a gap between; rules divide only what is inside a row. Each track’s state is the server’s `GET /projects/{name}/setup` (`cnry project setup`, `canonry_project_setup`): the latest non-probe run’s status or `not_started`. Never infer a track state from a step position, the URL or browser storage, and never show "Optional" or "Skipped": a track left alone reads Not started and keeps its action. The URL holds only which row is open (`track=agent-readiness|ai-visibility`). One primary button per view: the open panel’s action, else the exit once Google data is connected, else the first row in order whose next step starts something; the exit is "Open project": below the rows until both tracks have a result, then primary in the header. It opens the first project page with data (AI Visibility, Search engines, Activity, Agent Readiness), else the project root. The Google row folds to Connected once both sources are connected and their last sync completed; keep its panel mounted. The tracker never adds skip buttons: not starting a track is the skip. `?experience=legacy` (or the `legacy` onboarding mode) keeps the established wizard as a rescue path; older `setupProject` / `onboarding=site-health|complete` links open the tracker.
- The feature tour (`components/setup/FeatureTour.tsx`, opened by `showFeatureTourOnce`) shows once per browser, when setup finishes on screen or a person opens the project from setup, and any time from "See what Canonry can do" on the setup page; never in an embed or the public demo. Its features are `PROJECT_FEATURES` (labels match `projectSectionTabs`, and each names the MCP read that gives an agent the same data); its prompts are `AGENT_WORKFLOWS`. Setup itself shows no list of agent prompts.
- On the server's own machine the dashboard opens without a password while none is set (`localAccess` from `GET /session`). `AuthGate` renews that session by itself; the Dashboard password row under Settings, System sets one.
- The AI Visibility row's panel shows one step at a time under its step line (`AI engine · Queries · First check`; a step is checked from the panel's engine readiness and saved queries, never from the step position). It opens at the step that clears the server's `blockedBy`: `no_engine` and `engines_failing` open the AI engine step, `no_queries` the Queries step, and no blocker the First check. `plan_unpublished` links to the measurement plan instead. Queries can be saved before an engine is connected; the First check then offers "Connect an AI engine" as its one action instead of a disabled run. The panel (`components/setup/AiVisibilitySetupPanel.tsx`) reads only what its steps show: the project from the project list the app shell keeps, an administrator's provider settings, engine readiness, the saved queries and the run preview, never the dashboard overview. Its AI engines section, query form and first-check review are the shared `AiEnginesSection`, `SetupQueriesForm` and `FirstCheckReview` (state in `useAiEngineSetup` and `useSetupQueries`), which the legacy wizard and a project's Set up AI Visibility page (`SetupPage`) render too.
- `AiEnginesSection` shows an administrator every engine at once and, right below, the form of the open one, never a select or a "more" button. `lib/setup-engines.ts` orders them from the settings catalog: Gemini first and open on a fresh install, then OpenRouter, OpenAI, Claude, Perplexity, cloro, DataForSEO and the rest. An engine in use keeps its place and gets a check mark. One connection is open at a time; leaving typed fields asks first. Connecting an account also saves the engines ticked for the project (`withEngines`: an empty list ran every direct engine, so those are written down first and none stops). AI apps start ticked; a service's own answer modes start unticked, because each costs its own answers. Nothing in the step starts a check. `EngineMark` draws the logos in one color. A viewer or project-limited account sees the short read-only view.
- A failed check shows each `failedEngines` entry as `providerFailureRemedy` (worded for the connection's account, so a routed model names OpenRouter) with the engine's own message one disclosure away; parse nothing out of `error`. A queued or running scan or check offers Cancel with an in-place confirmation (`POST /runs/{id}/cancel` for every run in `runIds`, so a sweep over every location stops as one check; a run that already finished is no error); its Cancel button carries `data-focus-skip`, so the row never moves focus onto it unasked. When a track finishes, the tracker invalidates the runs list so the top bar's task center catches up at once. A finished check's row shows the latest check: it reads "Baseline", with the sentence about later checks, only when its `runId` is the server's `baselineRunId`; a later one reads "Latest check". A failed or stopped check, the stop confirmation, the next-step action and the panel's check review speak of the first check or the baseline only while `baselineRunId` is null (the panel takes it as `hasBaseline`).
- Fresh setup leads with website and brand in the tracker’s Website row, then lands on the project’s tracker; nothing crawls or spends until a row’s own button is pressed. Run audit scan is the crawl approval (main site only, dead links checked, capped at the smaller of 100 pages and the saved limit; the row says how many pages in one line, and its tooltip `crawlConsentHelp` says the rest); Run first check, after the run review, is the spend approval. The Brand name and Project name fields hold only what the operator types: the names derived from the website (`suggestedBrandName`, the normalized project name) are their placeholders and apply when a field is left blank, so typing never appends to a suggestion and clearing never refills one. A name conflict opens Project details, focuses Project name and links to the existing project. A bare `/setup` on an install whose only project is unfinished opens that project’s tracker; with projects and none unfinished, it moves to `?experience=platform`, so the address, title and breadcrumb all say Add a project. The tracker polls every 3 s while a track runs and every 15 s while setup is unfinished, and a finished setup reads again on window focus.
- Telemetry status (`GET /api/v1/telemetry`) is operator-only and refuses cookie sessions, so setup reads it only when the browser carries its own API key; a cookie session never asks and shows no telemetry toggle.
- A saved provider connection reads "Saved, not verified" until a test of its active settings passes, then "Connected" (the server keeps the latest test as `lastTest`, so the label survives a reload); the browser connection keeps "Configured" (see the Settings section). Key saves and settings refreshes do not prove provider authentication or quota. Repair a failed first check inline with the shared revision-aware connection editor; preserve the run and saved queries on return.
- Launch review uses the server’s canonical saved query list, including its deduplication, and displays effective engines/models and market. Website, Market (`formatLocaleLabel`) and Location read as one definition list, in setup and in the project’s run review. Keep query research, generation and tuning behind disclosures. Query counts and Save count unique queries (`uniqueQueryTexts`, the server’s `normalizeQueryText` rule); Generate appends only new queries and says how many duplicates it skipped. Both jobs show progress with `JobProgress`: neutral, never success-green, filling only against a server total (the scan’s page cap; the check’s `plannedAnswers`, stored on the run when its sweep starts), pulsing otherwise. Never infer a sweep ETA or completion percentage from elapsed time.
- A finished check's result (`components/setup/CheckResult.tsx`) is one row per query class with Mentioned and Cited columns, each class with its own denominator. The numbers come from `GET /projects/{name}/visibility-report`, the report AI Visibility reads, so both pages say the same about one check: they count answers, and in an Advanced project the answers that name a Property. A check of one run is read by its `runId`; one over several locations by `to`, the track's `finishedAt`, which brings them all. By time the report goes past a check of a few queries, so numbers from a run outside the track's `runIds` are never shown. Never put the setup track's own `queryCounts` beside them: those count queries and know only the brand. They stand in (`FirstResultTable`, "2 of 3 queries") only where the report has no rate for this check, as for a Simple check that stopped partway, and in the legacy wizard. Answers a rate leaves out carry the caution flag (`excludedAnswersFlag`), and a withheld rate reads Not measured with its reason (`withheldRateLabel`, `withheldRateReason`). The first check is labelled a baseline. Example answer shows one saved answer: a non-brand answer that mentions, else cites, the brand (by the server’s `queryClass` on the saved queries; a branded query hands the engine the name), then any that mentions or cites, else the first. An Advanced project shows no example, because the run marks an answer by the brand alone. Read full answer appears only when the preview is cut.
- Both setup pages stand in `page-room setup-room`, at most 800px wide: centered without the sidebar, at the page's left edge beside it. The sidebar and its links follow the project that setup names in `?project=`, and stay with it afterwards.
- Correlate each run outcome once per launched run, including retries. The first AI check records a launched-run marker with its run kind for telemetry only; it never decides what the tracker shows. Back inside the AI Visibility panel moves between its steps, and Back from its first step closes the panel; it is not completion.
- A resumed run's list status does not prove that its answer details have loaded. Keep a loading/retry state until the detail read settles before treating zero saved answers as a failure. User-driven step changes focus the new step heading; failed checks retain an exit to the saved project.

The schedule editor defaults a new schedule to the browser timezone, displays that zone beside its time, and requires a fresh matching server timing preview before Save. Render the returned `nextRunAt`; never compute cron or calendar recurrence in the browser.

### Layout and navigation

- **Sidebar** (248px, from the `lg` width; below it a full-screen menu).
- The full-screen navigation uses the shared Radix dialog behavior: focus starts
  on Close, stays inside while open, and returns to Open navigation after Close,
  Escape, or route navigation. Closed navigation is unmounted; background content
  is unavailable to pointer and assistive-technology interaction while open.
- **Top bar** (72px): the breadcrumb, whose last part switches the project, the running job (`JobLine`), Search and Ask Aero. A page’s own actions stand beside its title.
- **Page container**: `.page-shell` fills the room beside the sidebar. Its side padding shrinks with the window and is the margin of every page (16px on a phone), so a page’s own `page-room` adds none.
- **Ask Aero.** Keep a single project-keyed `AeroBarHost` in the project top bar. Dock the panel only with at least 720px of report space after gutters: 400px wide, up to 480px in a wide window (`aeroDockWidth`). Otherwise it opens over the report, at most 480px wide and as wide as a phone. A docked panel narrows the report but not the window, so style a report's wide layout with the `wide:` variant (a 1400px window, less a docked Aero) or a container query, never with `min-[1400px]:` or `xl:`. Retain the draft, transcript and active turn through layout changes. Do not reserve space at the bottom. Dashboard prompts are read-only. For an eligible operator, `/run-sweep` leads to the existing review surface. See [Aero interaction guidance](../../docs/aero-chat-design.md).
- A page opens with one `h1`, one line of facts under it (the site, the scope, the day of the data) and its actions at the right; project pages use `PageHead`. The project’s name stands in the breadcrumb, never again under the title. Use `page-section-divider` only when a rule adds separation that an adjacent card or table edge does not already provide. Embeds keep `page-header`.
- **After a deploy.** Pages are lazy routes whose code files are named by content hash, and a deploy removes the old ones, so a tab opened before it fails when it opens a page it has not loaded. `ErrorBoundary` recognizes that error (`lib/stale-build.ts`), shows "Canonry was updated" with a Reload button instead of the raw message, and reloads by itself at most once per 30 s. TanStack Router's own once-per-message reload is not enough on its own: it never forgets, and Safari's message names no file. The server answers a missing file under `assets/` with a 404, never the app shell.
- "/" is named Overview in the sidebar, mobile menu, breadcrumb root and page title. Its mobile context label is Portfolio. "Projects" is the project list at `/projects`. The version shows once, in the lockup.
- Overview shows one card per project, or a table of them. A card reads its own project’s report for the last 90 days and never pools projects. See [Overview](../../docs/dashboard-design.md#overview).
- Portfolio reads use `/projects/:name/overview-summary`; project-detail analytics keep `/overview`. The compact cache retains its `project-overview-slim` identity and supplies the sidebar's recorded citation status.
- "What changed" across projects (lost and gained mentions and citations) is contracts `portfolioWhatChangedItems`, which `canonry overview --all` prints. The dashboard model still carries it (`attentionItems`), though no page shows it:
  - each project's rows come from its overview summary's `whatChanged` counts, one row per signal (mentions apart from citations, each query counted once per direction): losses alone keep their red row, gains alone get a positive row, and both share one row toned by the larger count;
  - runs in progress are counted from the polled run list (`isWhatChangedActiveRun`);
  - then one row names the projects that were compared and changed on neither signal, then one names any project whose overview failed (never the all-clear);
  - with no rows at all, there is one all-clear or awaiting row.

  The page loads no answer evidence, so it never derives the counts.
- Runs lists each project once per view (AI checks, Agent Readiness, Data updates), and puts a project first when its latest run failed or stopped early, or its updates stopped. `GET /runs/attention` (contracts `overviewActivityRuns`: each job’s latest run that failed, finished partly, was cancelled, or is queued or running) serves `canonry activity`, `canonry overview --all` and MCP. A service badge shows only when the API or the worker is not `ok`, never while checking.
- **Run a check** on Runs opens a sheet to pick the projects first. A row opens in place with its latest runs, read from the project’s own run list with probes left out. Run links preserve the opener through loading and saved-detail drawers and restore it on dismissal. Unknown routes use the root router's `notFoundComponent`, with a working project recovery link.
- The sidebar holds Overview and Runs, the project switcher, the project’s pages, and at its foot Settings (for admins), Docs and the account. **Edit menu** in the account menu changes the order of the pages (`lib/menu-order.ts`). The mobile header shows the current context next to the menu button. Its menu exposes the same destinations.
- `components/layout/ProjectSidebarLinks.tsx` owns the shared project routes and permissions. Workspace pages use the most recently visited project still in the current list, falling back to the first project. The project page supplies its own links through `ProjectNavigationSlot` to preserve the active section and measurement scope. By default AI Visibility, SEO, Search engines, Agent Readiness, Activity, Server traffic, Competitors and Queries are visible, with Project settings last for those who may open it. More reports holds the others and opens on the active one. Only one project navigation landmark renders.
- On narrow screens route the same project sections into the mobile menu. Keep its slot mounted while the menu is closed. Embedded views use the measured tab row in `projectSectionTabs()` order. Keep the active report visible with `aria-current="page"` and use exact matches. Project settings stays last in the row's More menu even when selected. Embeds keep a separate allowlisted Settings tab. Keep the menu above sticky report controls.
- Tracked projects (`components/layout/TrackedProjects.tsx`) filters by display name, project name and domain. The topbar search and project breadcrumb focus the sidebar picker. The project name on mobile opens the menu directly to project search. Escape restores its opener. Remember the mobile disclosure separately from sidebar privacy. Only results scroll unless height is limited. Mark the selected project with a check and describe the cached citation status dot. A failed load offers Retry.
- The documentation (`lib/docs-links.ts`) is linked at the foot of the sidebar, in Search, and in Settings, System, Help and community, which also links to GitHub, Discord, X and YouTube. `shouldShowDashboardResourceLinks()` hides them all; a managed engine and the public demo leave out the community links.
- Search (⌘K or Ctrl K, shown on its button) lists every page of the current project in the sidebar's order when nothing is typed. The arrow keys move through the results and Enter opens the first.
- **What’s new notes** live in `src/lib/release-notes.ts`, newest first, keyed by the stable `x.y.0` version that ships them. The root `AGENTS.md` → "Versioning" makes adding one every change's call.
  - **When.** Add a note when the change alters what a user sees or can do — a feature worth trying, significant new functionality (including Aero, agent/MCP, or CLI capabilities), a noticeable performance improvement, or a control that moved or was removed (say where it went). Skip routine bug fixes, internal refactors, and changes no user would notice. The badge features only `x.y.0` notes, so a note needs a minor or major release; patch installs carry earlier notes forward without a new unread dot. Test new audience or version rules only when that logic changes.
  - **What’s new** (`WhatsNewDialog` in `components/layout/ReleaseNotesBadge.tsx`) opens from Settings, System, Version. Opening it marks the displayed releases as read per dashboard and account. Keep other tabs’ unread releases intact. First visits surface the latest applicable note for the loaded HTML build and carry missed releases through upgrades, including patches; when multiple releases exist for the build, users can switch to **All** or search across all applicable releases (`filterReleaseNotes`, excluding version strings when `whatsNewOnly` is true) inside the scrollable list. Hosted engine dashboards omit versions, upgrade actions, and the pinned **Full changelog on GitHub** footer link (gated on `!whatsNewOnly && showResourceLinks`). Keep What’s new, theme controls, and navigation reachable at narrow widths.
  - **Audience.** Each release returns its highlights from a `ReleaseAudience`; show a note only to people who can act on it. `whatsNewOnly` dashboards (hosted engines) get customer highlights, never CLI or self-hosting steps. Gate community invitations on `showResourceLinks` (hosted dashboards keep them, though their Settings leave out the community links), anything that needs write authority (sending feedback, changing settings) on `canWrite`, and any pointer to feedback on `showFeedback` (the operator's `dashboard.showFeedback`). A release with nothing for this audience returns no highlights and adds no unread dot.
  - **Wording & formatting.** A short title naming the change, then one plain sentence (`text`) on what changed and what to do now. For multi-part features, keep `text` to a one-line summary and put 2–3 short scannable items in `bullets` instead of a long paragraph. Put a terminal command in `command`, not in `text` or `bullets`. No version numbers, release jargon or marketing claims.
- The Canonry mark beside the wordmark (sidebar, compact topbar, `AuthGate`) is `BrandMarkImage` in `components/shared/BrandLockup.tsx`: the mascot, or the plugin icon with `.brand-icon-tile` when the server injects `dashboard.brandMark: 'icon'`. The server swaps the document's tab icons itself.
- `AgentSetupPage.tsx` owns `/agent-setup`, shared by desktop/mobile navigation and onboarding. Local setup shows the selected client’s instructions and preserves the verification prompt across switches. When `mcp.hosted.plugin` is present (operator `mcpGateway` config), the page leads with the Canonry plugin steps for that instance's own workspace (marketplace install, the workspace to enter, sign-in) and moves direct connection into a closed "Connect directly" disclosure; never show plugin steps without it. Otherwise hosted setup leads with the canonical URL from `mcp.hosted` health, then client OAuth sign-in/consent and a stored-read verification prompt. Never infer hosted readiness or its URL from browser origin or transport availability. Readiness describes server prerequisites, not public reachability or a client connection; missing metadata stays unconfirmed. The explicit `dashboard.showLocalAgentSetup` setting (default true) controls local plugin, CLI, and stdio MCP instructions independently of readiness or account role. When false, omit the local disclosure, local-install CTA on `/setup`, and administrator CLI recovery instructions; use contact-administrator guidance. When true, a dashboard open on the computer running Canonry (a loopback host) without ready hosted setup leads with local setup, open: the README's first-time setup request (shared with `/setup` through `lib/agent-setup-request.ts`, plus a line naming this dashboard's address), then the README's Claude Code and Codex plugin commands (a test keeps them equal), other MCP clients, and a local verification prompt; hosted clients follow with their status badge. Every other dashboard leads with hosted setup, ready or needing attention, and keeps local setup collapsed with a connect prompt for this instance and the same commands. Local prompts target the browser instance and base path. `showResourceLinks` also hides optional GitHub guides from visible links and copied prompts; client help articles remain available. Preserve existing credentials and scopes, and do not offer connection controls in public demos or embeds.

### Accessibility

- Skip-to-content link.
- `aria-current="page"` on active nav items.
- `aria-label` on nav landmarks.
- Focus-visible rings on interactive elements.
- Screen-reader-only labels (`.sr-only`) where needed.
- A `<summary>` that holds a heading takes its accessible name from that heading alone (`aria-labelledby`); counts or dates beside it are its description (`aria-describedby`).
- Setup and settings fields share `.setup-input` / `.setup-textarea`, whose `:focus-visible` border and ring are stronger than both the resting and hover borders in both themes (pinned in `design-tokens.test.ts`).

### Component organization

- Don't create new component files unless the component is reused across 3+ pages.
- Section components live in `src/components/project/` for the project page.
- Shared components live in `src/components/shared/`.

### Data display

- Prioritize information density. Analysts want to scan, not scroll through cards.
- Use **data tables** for lists of 3+ structured items (evidence, findings, competitors).
- Use **cards** only for insights/interpretations where narrative matters.
- Use **ToneBadge** for all status indicators. Map tones through helper functions (`toneFromRunStatus`, `toneFromCitationState`, etc.).
- Do not use radial/progress gauges for unbounded counts. They require a real
  bounded scale. Use linear progress only for a real bounded target; raw hits,
  sessions, totals, and other unbounded counts use flat KPI rows.
- Pills are status/tag indicators only. Use tabs, selects, segmented controls,
  checkboxes, or shared rectangular buttons for interactive choices.
- **AI Visibility** leads with its figures, one trend and the ranked list beside it, then the queries or the breakdown. Keep tables flat, paged and readable, and the exact count beside each rate.
- **Sparklines** show the last checks on Overview’s cards, blue for mentions and teal for citations.
- **Query class on grouped figures** (root `AGENTS.md` → "Branded vs non-brand" rule 3): figures directly under a class heading or an active query type selector can share that visible class label when it matches the data, but each figure still carries the class in its own accessible text via an `sr-only` suffix beside the value.
- Use `text-label-12` for nonessential section context; never use 10–11px text. Meaningful supporting copy is at least 13px and uses `text-secondary` or stronger.

### Text and tooltips

- `InfoTooltip` and rich-content `Hint` share `hooks/use-tooltip-position.ts` for viewport clamping in both placements, constrained scrolling for long help, and positioning after scroll/resize. Keep portals inside the embed theme scope and preserve Escape dismissal.
- **Heavy text belongs in tooltips, not inline.** A data surface shows values, one-line captions, and eyebrow labels — not prose. Multi-sentence explanations (methodology, "what this means", the evidence behind a finding) push the numbers down and break the analyst's scan, so they move into an `InfoTooltip` (`components/shared/InfoTooltip.tsx`) on the relevant heading, label, or row title. The trigger is a real keyboard-reachable button and the copy rides its `aria-label`, so nothing is lost for assistive tech or for tests (`getByRole('button', { name })`).
- **What may stay inline:** the metric value itself, a single-line caption/subtitle, eyebrow section labels, and **empty / onboarding states** (which must instruct — a "connect this integration" empty state is the only content, not heavy text).
- **The test:** if a sentence explains or justifies rather than labels or names, it goes in a tooltip. The section heading gets the info icon; the descriptive paragraph under it should not exist.
- **Query copy guard** (root `AGENTS.md` → "Query vs question"): `canonry-vocabulary/no-question-ui-copy` exempts machine tokens (no whitespace, e.g. `property-questions`) and identifier attribute values (`className` / `id` / `aria-labelledby`, …; full list in `eslint-rules/canonry-vocabulary.js`). Only two files are excluded, permanently: `DiscoverySection.tsx` (discovery's generative framing, rule 3 there, can't be separated by regex) and `mock-data.ts` (test fixture).

### Competitor landscapes

`VisibilityComparison` uses the latest overview ranking for Simple and a
single saved-run read for Advanced. Require a complete set of tracked domains,
the selected run, class, answer count, group or all markets, and the same
published revision. Match each brand's `answeredResults` and `mentionCount`,
including the project, to its report denominator and numerator. A mismatch,
pending pins, a restated list, incompatible filters or a property selection
use the scoped engine breakdown. No portfolio-wide fallback.
Use the API's fractions for Simple and percent values for Advanced. The ring
uses the supplied mention counts for geometry. Never normalize the top rows
of a longer list. Keep zero-count brands in the legend. Use bars for more
than five brands and link to the full comparison below the evidence.
Competitor history refreshes through `useCompetitorLandscapeRefresh`, which
takes the evidence it depends on as parts. Pass `undefined` for a part whose
read has not loaded (the overview's competitor list, the plan revision, the
draft etag): its arrival is not a change, so a page load makes one history
read, not two. Only a part moving between two known values refreshes.

- `CompetitorLandscape` reads the windowed stored-evidence endpoint. Never send
  a historical row into the latest-only `EvidenceTable`; use its returned
  `sampleUrls` when showing source evidence.
- The comparison pairs the server's dated `trend.points` with period totals.
  Use `ProjectTrendPlot` in percent units, oldest first, as one unbroken line
  per brand: a null value gets no point and the line runs on, and a
  `comparableToPrevious: false` check stays on the line and says why on hover. Offer exact values by date. Without a comparable pair show totals
  alone. The trend covers up to 50 full checks. Spot checks can still
  contribute to the period table. Simple multi-location runs form one check.
  Show your line alone, in blue; a competitor's line, in gray, appears only once picked from the table, one at a time. Keep all tracked
  or eligible observed brands accessible in the paged totals table. Show the
  answer count once in the caption when both signals share it. Otherwise keep
  each count with its own base. The selected period stays in the window control.
  Put pin changes for these rows and custom entry in Manage competitors.
  Details holds brand types and aliases, the
  base, the brand counts, which competitors count, data-quality notes, other
  competitors (with type and Pin), the company names and other cited sites.
  Never claim no competitors while names were observed.
- Advanced Measurement reads must pass the selected `groupKey`, or explicit
  `scope=all-markets`.
- Use `MentionShareBar` for the server’s latest ranked share (fraction) and
  historical share (percent). Keep historical rows in server order with the
  project first. A zero has an empty track. Unavailable shares have no track.
  Advanced report competitor rates use separate `ReportRateBar` tracks with
  each signal’s own answer base and exclusions, never a share of the rows.
- Stored landscape GETs are embed-safe. Every competitor mutation requires
  `canWrite && !isEmbed()`; market pins create/update a draft and never publish.
- History fallback pins show unavailable metrics, never latest-only counts under
  a historical window.

### Agent Readiness

The site crawl and audit is **Agent Readiness** in every visible string: the
tab, headings, aria-labels, toasts, the run label ("Agent Readiness audit scan") and
the score ("Agent Readiness score"). Readiness means only Agent
Readiness in the UI: provider and engine setup says "Checking AI engines…" or
"provider connections", never "readiness". `canonry-vocabulary/no-retired-feature-name`
rejects the retired names (Site Health, Technical AEO, technical audit, Page
health) in `src`.

The route and embed tab key are `agent-readiness`
(`/projects/$projectName/agent-readiness`, `ProjectPageTab` `agent-readiness`).
The retired `/projects/$projectName/technical-aeo` route redirects there with
`replace: true`, keeping its search (`siteHealthRunId`, `runId`, scope,
onboarding markers) and hash, so bookmarks, shared links and an embed's
remembered tab still open the right scan. Link to the canonical route only.
Keep failed scan reasons visible when showing a previous score. Setup links to the exact finished scan and shows any recorded partial-scan warning.
First-party code calls the canonical `…AgentReadiness…` SDK operations and
query keys, never the deprecated `…TechnicalAeo…` twins; scan launches POST
`agent-readiness/runs`, which `refreshQueriesAfterWrite` treats as a run
trigger. CLI commands named in copy are the canonical `canonry agent-readiness …`
family. Internal identifiers stay as they are (`SiteHealthSection`,
`TechnicalAeoSection`, `PROJECT_QUERY_DOMAINS.technicalAeo`, run kind
`site-audit`, Aero's `site-health` view token, `onboarding=site-health`,
`siteHealthRunId`, telemetry action and event names). Telemetry keeps the
`technical-aeo` page and tab in `UI_PAGES` / `UI_PROJECT_TABS` beside the
canonical ones, for events from dashboards built before the rename.

The page leads with four figures: Score, Pages scanned, Things to fix and Broken
links. Score draws the score at each scan, with the weakest checks beside it. Pages
scanned draws the site map, once the scan has a layout. One word means one number:
the pages scanned stand beside the pages found, and the broken links beside the links
checked. Under them the lists To fix, Worth a look, Fixed, Checks, Pages, Left out of
search and Broken links share one tab row, and their rows open in place. The open
figure and list are in the address (`readinessShow`, `readinessList`). Checks list
the weakest first. A failed latest scan mentions earlier results only when there are
some.

Keep every list scoped to the selected scan. Expose affected pages only for matching
scan ids and exact page URLs. Keep the sample size separate from the affected total.
See [report patterns and Mobbin references](../../docs/dashboard-design.md#rankings-and-agent-readiness).

### Retired Report tab

The dedicated Report UI is removed. Legacy `/projects/:name/report` URLs
redirect to AI Visibility without reading the downloadable-report endpoint.
AI Visibility and published Advanced Measurement retain their measurement
workspaces and metrics. The dedicated Report API, CLI and MCP surfaces are
also retired; replacement reads are documented in `docs/report-retirement.md`.

### UI tests

Use semantic selectors and exported UI copy constants for text assertions.
Keep fixture dates and behavior checks independent of display wording.
Reuse one render for displayed data, interactions and the resulting states.
A new `it` needs an input, state, permission or transition the existing
scenario cannot reach. Avoid snapshots of wording, utility classes and source
text or repeating a shared component check on every tab.

## Common Mistakes

- **Importing `recharts` directly** — use `ChartPrimitives.tsx` exports.
- **Adding alternative charting libraries** (Chart.js, D3, Highcharts) — Recharts is the only chart library; the isolated Agent Readiness Sigma/Graphology exception above is not a precedent for other views.
- **Hardcoding `/api/v1`** — use the base path from `window.__CANONRY_CONFIG__`.
- **Using card grids for tabular data** — analysts prefer tables for scanability.
- **Adding decorative gradients or glow effects** — the design system is clean and flat.
- **Hero grids with large descriptive text blocks on the project page** — keep headers compact.
- **Multi-sentence explanatory prose inline in a data view** — move it to an `InfoTooltip` on the heading or row title (empty / onboarding states are the exception).
- **Putting `sr-only` on a `<table>`** — a table box never shrinks below its content, so the 1px `sr-only` width does not apply, and its `nowrap` rows push the page sideways (the Simple trend data table made the overview 1,812px wide at 375px). Hide it through a wrapper: `<div className="sr-only"><table>…</table></div>`. A `table` / `inline-table` display class does the same. The trend table test checks the wrapper and rendered bucket rows.

## See Also

- Root `PRODUCT.md` / `DESIGN.md` — product and design contract (hierarchy, copy, typography, controls)
- `packages/contracts/` — DTOs returned by the API
- `packages/api-routes/` — backend endpoints the UI calls


### Aero view context

`AeroViewProvider` carries effective Property/Agent Readiness selection to the native
bar. URL-backed report filters use `aero-view.ts`; publish component-owned run/page
selection with `usePublishAeroView`. Never send a carried filter a page does not
apply. Context is frozen per prompt and included in Copy as CLI. The server
validates it; it cannot grant tool access. Join tool events by call ID, retain
intermediate messages, and avoid transcript polling over an active turn. Stop
preserves partial output; interrupted write-capable turns require prompt review.

The trailing tool group owns progress between calls; never add a second typing
row in those gaps. Keep its status mounted, name the current phase, and stop
progress when the final answer arrives, before transcript persistence finishes.

Aero's New conversation action preserves the current transcript; History lists
and reopens saved conversations. Delete is a separate confirmed action. These
controls use generated SDK operations and are disabled during context changes
or active turns. A prompt carries the displayed conversation ID, so a stale tab
cannot silently send into a different conversation.

## Usage telemetry (`ui.*` events)

`ui-page-time.ts` measures each resolved screen visit with cumulative `ui.page_time`
checkpoints (once a minute, navigation, blur/hide, and pagehide). Foreground means
visible and focused; active means input/scroll/pointer activity within 60 seconds.
Suspension gaps over 30 seconds are omitted. Route patterns alone leave the browser;
concrete paths distinguish visits locally. Auth/router teardown discards the current
visit, and a consent refusal stops the timer without flushing. Temporary server throttling returns 429 and leaves the timer running. Checkpoints share
the existing UI event limits and consent path; a lost final checkpoint undercounts.

`src/lib/ui-telemetry.ts` records page views, feature actions, UI errors and web vitals; `src/lib/ui-telemetry-install.ts` wires it once from `main.tsx` (tests never import it, so they stay silent). Rules:

- **A new feature adds a `ui.action`.** Add the action to `UI_ACTIONS` in `packages/contracts/src/ui-telemetry.ts`. If the feature is a dashboard API write, add its method and route template to `ACTION_BY_ROUTE`; otherwise call `trackUiAction` at the one place the action completes. Never send a free-form name.
- **A new route adds its pattern** to `UI_PAGES` (and a project section to `UI_PROJECT_TABS`); unknown routes report as `other`.
- **Never put free text in an event**: no URLs, project names, query text, error messages or stacks. Pages are route patterns, API failures are route templates, errors are class names. The contract rejects anything else.
- A new error boundary passes a `name` slug so `ui.error` says which boundary caught it.
- **A read or write whose failure status is a normal outcome** (the code handles it as "none yet" or a conflict) adds its method, template and statuses to `EXPECTED_STATUSES`, so it is not reported as a UI error.
- **A new shared filter** either writes a URL search param listed in `FILTER_BY_SEARCH_KEY` (picked up at the router) or calls `trackUiFilterChange(dimension)` when its value changes; a new table search uses `DataTableSearch`, which already reports `search.submit`. Never pass the value or the text.
- **An OAuth start is `integration.connect_started`**; record `integration.connect` only where the connection is confirmed.

### Product feedback

The dashboard has no feedback form. Product feedback goes through `canonry feedback` and the `canonry_feedback` MCP tool, both of which call `POST /api/v1/feedback`. Don't add a dashboard entry point back without a product decision. `dashboard.showFeedback: false` (`shouldShowDashboardFeedback`) is the operator's opt-out from any pointer to feedback, so release notes about feedback check it through `ReleaseAudience.showFeedback`. The `feedback.submit` UI action stays in the telemetry contract so dashboards still open in older tabs keep validating.
