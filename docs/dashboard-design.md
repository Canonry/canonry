# Canonry dashboard build guide

**Selected design direction.** Use the Overview and AI Visibility layouts from A for reports. Use the checklist and editor layouts from B for onboarding and Settings. Keep one navigation system and one set of controls across both. The screenshots use fictional data. They show design intent. Shipping behavior still follows [PRODUCT.md](../PRODUCT.md), [DESIGN.md](../DESIGN.md) and the [web implementation rules](../apps/web/AGENTS.md).

[Ask Aero](aero-chat-design.md) opens from the project top bar. Keep the report and its applied scope available beside chat when there is room. The [SEO and Agent Readiness patterns](#seo-and-agent-readiness) cover saved evidence and the path from a finding to a fix.

For the decision history, screen comparison and review walkthrough, see [Review the v8 redesign](#review-the-v8-redesign).

## Report composition

For the v8 layout, start with the [AI Visibility overview](images/readme/hero.png) and the [Competitors report](images/readme/ai-visibility.png) captured from the running dashboard. The overview shows the latest share of voice beside the project trend. Below query evidence, Competitors pairs a trend across checks with totals for the selected period.

Use [Searchable’s visibility report](https://mobbin.com/screens/aa3e3963-b2b1-46cf-96db-ffdff919f4f6?utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp) for the reading order from scope to trend to rankings. Use the [share of voice example](https://mobbin.com/screens/16f5f1cc-a0a4-4a6e-bd6d-b52381eb2b44?utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp) for the compact comparison. Geist supplies type and control sizes. Carry over the decision and the interaction while keeping Canonry’s own definitions.

1. Put project and page identity above one set of scope controls. Give the operator a single primary action when needed.
2. Use [ReportFrame](../apps/web/src/components/shared/ReportFrame.tsx) for connected facts. Place a headline, base and plot together. Use the optional right side for a breakdown that explains the same selection. Omit it if it adds no information. Keep the first rows of evidence in reach at laptop height.
3. Give each evidence table a clear row unit. Keep search and sort local. Open the selected record in context. Place full competitor reports after query evidence and keep them expanded.
4. Consolidate repeated controls and status text. In AI Visibility, the report class replaces separate class controls for each breakdown. Settings and query authoring remain separate destinations. Keep monitoring and management distinct.
5. Align the trend and share headings, controls and footers. Put the chart legend below the plot. Keep the report width stable when searching or paging through evidence. Show a placeholder while a new selection loads. A pending comparison must never briefly show rankings for another scope.

### Report changes and freshness

| Current view | Event | Coverage and identity | Result |
| --- | --- | --- | --- |
| Report | Class or scope changes | URL and server selection agree | Update the report and reset mismatched paging and answer selection |
| Summary | Switching chart or inspecting a brand | Same selected check and class | Presentation only. Keep the same denominator and query results |
| Advanced check | A link pins a revision | URL includes a revision | Show **Saved check** in the toolbar, breakdown and comparison. Offer a removable revision filter. **Clear filters** also removes the revision |
| Advanced check | Comparison arrives | Run, group or all markets, revision, filters and class still match | Show shares only when the project and every tracked competitor match the report’s mention count and eligible answer count. Otherwise show rates by engine |
| Advanced check | Unsupported scope, partial identity or late response | Property, market intersection, incompatible filter or different check | Use the selected report’s engine coverage. Never borrow the whole portfolio |
| Evidence | Search, sort or open an answer | Same report identity | Change only the table or reader. Restore focus on close |

These are read-only views. Use the SDK selection key for in-flight reads and ignore stale results. Refreshing a check must keep its identity distinct from previous checks. No write or new measurement follows a view change.

## Choose a structure by the operator’s task

| What the operator needs | First screenful | How to go deeper | Reference |
| --- | --- | --- | --- |
| Decide which project needs attention | Project comparison, common window and signal | Open the project from its latest check | [Overview](images/dashboard-patterns/overview.webp) |
| Investigate a change | Project, scope, population, dated comparison and trend | Region → property → query → saved answer | [Portfolio](images/dashboard-patterns/portfolio.webp) · [Simple](images/dashboard-patterns/simple.webp) |
| Find a tracked query | Search and grouping above the list | Query → model and date → answer and sources | [Queries](images/dashboard-patterns/queries.webp) · [History](images/dashboard-patterns/history.webp) |
| Understand traffic | Source status, period and one primary series | Channel → landing page → acquisition | [Activity](images/dashboard-patterns/activity.webp) |
| Compare social referrals | Daily sessions and platform mix | Platform → source → attributed landing pages | [Social](images/dashboard-patterns/social.webp) |
| Find a search result or indexing issue | One active report, summary and bounded results | Filter → sort → inspect URL | [Search Console](images/dashboard-patterns/search-console.webp) |
| Compare search rankings | Saved profile, scope, date and current positions | Select a position band, competing domain or tracked market | [SEO](images/dashboard-patterns/seo.webp) |
| Prioritize a site fix | Scan coverage and score, failed checks first | Check → sample page → recorded findings | [Agent Readiness](images/dashboard-patterns/readiness.webp) |
| Ask about a change | Active report with the current scope by the message box | Send a read-only prompt, inspect the supporting report | [Ask Aero](images/dashboard-patterns/aero.webp) |
| Complete a task with prerequisites | Progress beside the next usable form | Save a step, return to the tracker | [Onboarding](images/dashboard-patterns/onboarding.webp) |
| Configure one of many items | Searchable index and selected editor | Change one item, verify, return to selection | [Settings](images/dashboard-patterns/settings.webp) |

For another screen, write down the operator, the decision they can make, the unit of one row, the effective scope, the time window, the source of each value and the next click. Inventory the existing figures and actions by role. Preserve distinct tasks. Document where duplicate or obsolete controls went. Give the most important dataset the available width. Keep secondary diagnostics behind a named disclosure. A static list or form needs no decorative chart.

## Shared frame and interaction

- **Navigation.** Workspace destinations sit above the project selector. Project destinations sit below it. Keep Search engines, Activity and Queries directly reachable. The prototype shows a subset. Use the [shared project links](../apps/web/src/components/layout/ProjectSidebarLinks.tsx) for permissions, routes and overflow. Put secondary project reports under **More reports** and shared destinations under **Workspace tools**. The full setup flow has its own focused header with an exit. Omit the preview guide, fictional account and simulator controls from production.
- **Geometry.** At 1440px use a 224px sidebar, a roughly 60px top bar and about 48px horizontal page padding. Center the workspace up to 1250px of content. Reduce gutters toward 28px on a laptop and 16px on a phone. Use 24–32px between sections, 12–16px within a section and 8px between related controls. Use the space available inside the shell to choose the layout.
- **Hierarchy.** One page heading, one scope line, one primary action where useful. Use Geist presets at 24 for page headings, 16 or 20 for sections, 32 for headline values, 14 for controls and copy, 13 for supporting text and 12 minimum for metadata. Align numerical columns with tabular figures. Use shared 32/36/40px Buttons, named materials, one-pixel dividers and semantic colors from [geist.css](../apps/web/src/geist.css) and [styles.css](../apps/web/src/styles.css). Check dark, light and system. Do not import prototype styles.
- **Reports.** Put controls above the dataset they change. Keep the toolbar mounted during refresh. Reserve a 180–220px desktop plot and give each series a label, pattern and last value. Protect the last enabled series. Provide keyboard readout and a text or table alternative. Leave a gap where the server reports a break. Place the event and its evidence action beside the chart. Use quiet row separators and the shared disclosure utilities for the rest.
- **Narrow widths.** Collapse the sidebar to a labeled menu. Keep scope and time visible. Stack headline tiles, move long cells to a second labeled line and keep the row action reachable. Place sorting above reflowed tables. Keep the query, engine, model and outcome together. Expand an editor in place of its index. Escape closes the top layer and returns focus to its trigger. No page-level horizontal scroll.

## Phone layouts

Below the desktop navigation breakpoint, the menu contains the same authorized project destinations. Keep the current project visible in the top bar. Use the report title for the main heading. Keep project switching within reach and return focus to the opener on Escape. Embedded views retain their allowed navigation.

At 390 px, pair the scope and market controls, then give the class selector its own row. At 320 px, stack long scope selectors. Align each Advanced rate with its base and change in one full-width row. Stack engine bases below their rates. In Scope breakdown, reveal rate bases on row hover and keyboard focus. Show them directly on touch screens.

## Overview

Use [Home A](images/dashboard-patterns/overview.webp) for both portfolio types. At 1440 px and 1280 px with the sidebar open, keep one full-width chart above the unboxed Projects table. Use the same left edge for the page title, chart frame and table heading. Put the project count below the title. Add the latest date there only if every project was checked on the same day. Show **Add project** only to authorized users.

- **Project trends** starts at 90 days. Use the first three projects with measured non-brand mentions when available. Keep names, checkboxes and latest rates in one compact legend. Leave at least one series selected. Run each project's line through every measured check, and say on hover when a check can't be compared with the one before. A project with one check shows as a point. Allow horizontal scrolling inside a crowded column chart. **Compare projects** replaces a selection. Changing the signal or period affects only the plot and its check history. Searching, sorting and paging the table leaves the chart alone.
- **Projects** shows the project name, domain, non-brand mention and citation rates with counts, competitors cited across all queries and the check date if dates differ. Keep partial coverage visible. Use a dash for a missing measurement, 0% for a measured zero and “Check unavailable” for a failed summary. Distinguish “No competitors set” from “Not measured”. **All projects** opens search, type and sort controls. Select a name for AI Visibility or the chevron for exclusions, other query classes, branded sentiment and changes across all queries.
- **What changed** opens below the table on request. Preserve separate gains and losses for mentions and citations. One query can gain on one engine and lose on another.
- **Runs → Needs attention** holds unresolved jobs from `GET /runs/attention` and infrastructure issues. A resolved retry removes the warning. Keep the queue independent of history filters and preserve the previous history view when returning to **All runs**.

In the sidebar, keep the search field fixed while projects scroll. Show a scrollbar when the list overflows and fit whole rows when the picker opens on desktop. Searching should hide the scrollbar when the matches fit.

**Implemented comparison.** Show optional check dates newest first, ten per page. Start with the latest check per project and eight searchable rows per page. **Project trends** requests the existing visibility report for up to three chosen projects. Each request uses project scope, non-brand queries and one detail row. Only the trend is plotted. The server returns up to 100 runs before location grouping. Explain this bound even within a date range. Show excluded answers with the correct signal. Draw lines for comparable series. Break each line at missing observations and discontinuities. Use dots for isolated observations alongside comparable lines. Start with columns when no pair is comparable. Keep dense columns scrollable inside the plot. A column represents one saved check, and repeated checks on a date remain separate. Offer a line view when at least one visible pair is comparable. Keep timestamps and precise counts accessible under **Check dates and values**. Compare each project with its own history. Never pool the projects. Opening a project takes the operator to the current project report.

## AI Visibility and portfolio scope

Use [VisibilityScopePicker](../apps/web/src/components/project/VisibilityScopePicker.tsx) and the [report workspace](../apps/web/src/components/project/VisibilityTrendSection.tsx). One saved sweep is a set of observations across the project. Selecting a region narrows what is displayed. **Run check** still requires an explicit project-wide review.

1. **Simple.** Show the numbers, the trend and the brands beside it, then the queries. Competitors is its own page. Past checks are on Runs. Use the project domain for source matching. Keep scope controls specific to the actual project. In collapsed query rows, emphasize changes in presence. Show “Unchanged” only if both signals have comparable observations and neither changed presence. Compare the engines that answered each check. An engine that answered only the earlier check can establish prior presence. Leave it out of current counts. Show both outcomes on expansion.
2. **Advanced.** Start at Whole site. Show top-level groups first. On entering a parent, expand subgroups and collapse its complete property list. Expand properties at a leaf. Search across properties, groups and linked markets. Reopen at the selected context. Membership can overlap. A market uses explicit assignment edges. A hotel in Paris can be measured for US travellers. Neither the group nor the market name specifies the provider location.
3. **Population.** Honor explicit query-class links. Prefer non-brand for a split basket. Respect branded-only, unclassified and unsplit data. Keep branded, non-brand and unknown separate. The Advanced toolbar puts scope, market and a single **Non-brand / Branded / Unclassified** picker together. Show active filters below and keep **Manage queries** visible to authorized users. Re-selecting the current class leaves the saved answer open. Changing class clears that answer and keeps the other filters. The class travels with each visible and accessible figure. State the queries, saved answers and comparison once above the trend.
4. **Scope breakdown.** Place Groups, Properties and Markets above a single compact table. Show search on larger lists. Use the server's query count for each scope and retain the bases for both rates. For overlapping groups the row covers the intersection. Omit the full property count and indicate when the link switches groups. Never add up group rates to get a market. Load only the visible market page, pinned to the report's check, revision, class and engine filters. Hide Markets when a market is already selected. Leave a gap at a model change. Let the reader compare saved answers only across matching contexts.
5. **Evidence.** Lead with Mentioned answers, Cited answers and, for aggregate Advanced scopes, Properties mentioned. Draw a solid mention line and a dashed citation line with hollow dots. Follow with one Breakdown (Groups, Properties, Markets and Queries tabs) and sentiment. Use unique eligible properties for outcomes. Keep the five outcome groups exclusive and preserve uncertain evidence. Open the Queries tab and focus the requested answer on deep links. In an embed keep Query evidence open, with the detailed competitor reports expanded below it. Load saved competitor history only where the server supports the selected scope. Keep Project signals on demand.
6. **Read the bases.** A missing source list is unmeasured. An unchecked source set and an unattributed mention each stay beside their own metric. Keep a measured zero distinct from an empty or unavailable rate. Never infer source matches from prose or pool populations. When Mentioned leaves Properties out because nobody confirmed their names, say how many above the numbers and link to the names.

**Visibility trend.** Let the selected query type name the class once above the chart. Keep the class in each accessible value and heading. Show it in the chart heading if the selector is absent or covers a different class. When both lines coincide at every measured point and neither has gaps in measurement, say so in the legend. Hide the note when either line is hidden.

For a classified Simple basket, **All** shows the latest mention and citation rates, answer counts and date for each class separately. The adjacent share of voice covers non-brand queries. Select **Non-brand** or **Branded** to inspect that trend.

**Share of voice.** Keep the latest comparison beside the trend. A mention credits one brand at most once per answer. An answer can name several brands. In the Simple example, 14 of 24 answers mention the project (58.3%). Its share of voice is 14 of 34 tracked brand mentions (41.2%). Keep the counts, percentages and domain identity together. Use the ring for up to five brands and bars for close comparisons or larger sets. Never draw independent mention and citation rates as slices of one whole.

**Competitors.** This is its own page, linked from the Brands list. In an embed keep it expanded immediately below query evidence, where the **View competitors** link beside the donut scrolls to it and moves keyboard focus. Use the same project color, domain labels and units across the chart, totals and check detail.

1. **Share of voice over time** plots saved checks in chronological order. Show the project and up to two competitors. Use solid, dashed and dotted lines so color alone never carries identity. The date table gives exact values. A null share leaves a gap. A measured zero sits at zero. Break at changes of model, query basket, coverage or measurement definition. Without a comparable pair show the period table alone.
2. **Period comparison** shows each brand’s mention share, mentioned answers and cited answers. Place the shared answer count and total brand mentions above it. Keep differing bases beside each count. Changing the period changes this chart and table together. The plot covers the newest 50 full checks. The totals include all eligible answers in the window, including spot checks. A multi-location sweep contributes one time point. Keep the project visible while paging through rivals. **Details** holds evidence and aliases. **Manage competitors** exposes permitted pin changes and additions.
3. **Latest check** pairs By engine and By brand. Use blue for mentioned and teal for cited. **Counts** replaces the bars with exact fractions. Preserve missing evidence and exclusion reasons. Simple history always identifies its non-brand scope. The latest check follows the selected class. All shows separate populations. Hide the optional topic section only when the API confirms there are no topics. Topic setup belongs in Queries.
4. **Advanced Measurement** follows the eligible project or group and query class. For a property, market or filtered historical view, use the selected check’s own measures. Keep whole-domain citations distinct from qualifying property pages. An unavailable historic identity needs an explanation. Never substitute the project’s current competitors.

**Walkthrough.** Meridian Hotels has 24 properties, eight cities, two top-level regions, four subgroups and three buyer markets. Choose United States → Northeast → Meridian SoHo. On Dec 11, the Gemini response to “Boutique hotels in New York” for US travellers names SoHo and links to Tribeca. At the parent group that is one mentioned answer, one cited answer and one of the two properties mentioned. At SoHo the same answer is Mentioned only. At Tribeca it is Cited only. Inspect the [saved answer](images/dashboard-patterns/answer.webp). The target for a hotel is its saved URL rule, even when all hotels share a domain.

### Reading dense evidence on desktop

Keep these views usable at 1280 and 1440 px with navigation open. Keep the default table on the page, with quiet separators and aligned figures. Never constrain long answers to a second scrolling window.

| Analyst task | What stays visible | Drilldown and return |
| --- | --- | --- |
| Compare engines in Simple | Query, both signal counts, sentiment if configured, and latest changes | Expanding shows the engine, model, history and two independent outcomes. View opens an answer. Evidence options enables inline previews. |
| Compare engines in Advanced | Query, shared assignment and location once. Each engine retains its own model, results, distinct subject and exceptions. | Page through 12 engine results at a time. A query may continue on the next page. On wide screens read the saved answer alongside the list. Highlight a row only when the saved run, revision, class and engine context still match. Escape or Close returns to the originating control. |
| Find a tracked query | Search the selected scope. Keep the query name, property, applicable market and Edit action visible together. | Use 12 rows for a flat list. Preserve real topic groups in Simple. A hidden assignment outside the selection must never cause a search match. |
| Inspect a report | Keep the row and column widths stable while the evidence opens. | Show SEO evidence across the full table width. For scan findings, reorder matching pages after loading more and return to page one. Keep search intact. |
| Follow traffic | Show the matching count, time zone and loaded-data caveats together. | Page through 15 server events. Return to the section heading when paging so the filters and column labels remain in sight. |

## Queries and model changes

Keep **Queries** for tracking and **AI Visibility** for interpreting the results. Preserve the Tracked and Research destinations in [DiscoverySection](../apps/web/src/components/project/DiscoverySection.tsx). Keep discovery, editing and publication out of a saved answer. Point to the applicable management view from the report. The example index demonstrates read-only browsing.

- **Find.** One row per query, with search and collapsible topics. Expand the market cell to show the exact property, group and market relationships beneath the row. When no assignments have markets, omit that column and open the same detail from Property. Simple supports one optional topic per query, including an Unassigned fallback. Keep Advanced flat until the plan stores topic membership. Filter class labels and assignments together by property, group or market. Keep overlapping tags, if introduced, independent of query class.
- **Inspect.** Select the query name under **Tracked** to see its history. Keep **Edit** visible to writers. Load four completed or partial checks at a time within the current project, mode, query and scope. Exclude probe runs. Disclose unavailable checks and truncated results in both the list and the answer. Show an excerpt from the matching saved observation. In Advanced, request at most one execution per loaded check, and wait for a narrower filter if several match. Keep full run details and sources behind **View answer**. Keep market, provider location, engine, configured model and served model when available. Show both independent outcomes. Selecting an observation reveals verbatim text and its saved sources. A model is an attribute of an observation. Changing it does not create another query.
- **Compare.** In **View answer → Compare models**, offer strictly earlier observations of the same query, class, engine and requested location. In Advanced also match execution, targets, markets and measured revision. Treat missing or ambiguous context as unpaired. Keep the current answer open when older reads fail. Show a retry beside the affected date. In the [model example](images/dashboard-patterns/models.webp), the same query and market ran on Gemini 2.0 Flash and then 2.5 Flash. Show both saved answers, sources and dates without claiming causation. Stack them on phones. A stable model ID cannot prove a provider made no changes.
- **Check comparability.** Retain Simple’s existing change history and qualified comparisons. Advanced uses the frozen report’s continuity and comparison reasons. Break the line and suppress a directional delta across incompatible snapshots. Keep a mixed, missing, partial or capped history explicit. Before shipping the illustrated Advanced comparison, confirm the API exposes both matched observations and model identities. A generic discontinuity alone cannot identify which model changed.

**Change history → Compare runs** uses a different level of detail. Offer only chronological pairs with distinct start times. Keep each Advanced query and Property together with its market, query class, engine and requested model. Search and paginate by query group so opposing engine changes stay together. Separate unpaired evidence and plan changes from gains or losses. Simple comparisons summarize across engines. A source the engine could not measure stays distinct from a missing citation.

## Sentiment

Use [SentimentHeadlines](../apps/web/src/components/project/SentimentSection.tsx). Keep the saved period, scope, market, engine and model visible. Use the server’s branded score on Overview. Hide the slot when there is no judged branded metric. Never substitute the compatibility overall field.

The [sentiment example](images/dashboard-patterns/sentiment.webp) has 51 favorable, 9 mixed and 12 unfavorable ratings. **Favorable** is 51 of 72 ratings, about 71%. **With opinion** is 72 distinct rated answers of 96 eligible answers, 75%. Several subjects can be rated in one answer. Keep subject counts and distinct answer counts separate. Below 10 ratings suppress the favorable share and bar segments. Keep coverage available.

For non-brand queries, show mixed and unfavorable counts only. **View answers** opens the [quoted evidence](images/dashboard-patterns/criticism.webp) with those outcomes selected. Let the operator narrow to a criticized property without losing its market. Preserve existing detail, confidence interval, exclusions, provisional results, management permissions and off, analyzing, empty and retry states. The compact example covers the primary reading path.

## Onboarding

**B · Keep the checklist beside the current task.** At `/setup`, keep first run and Add a project in `OnboardingSetupPage`. Resume a saved project via `?project=…` in `ProjectSetupTracker`. In a centered 922px frame, give the checklist 31% (minimum 240px) and the active form the remaining width. On phones move the three labeled states above the form. After saving, align each status with its own controls. Keep both jobs mounted so people can cancel a scan without losing a query draft. Restore focus when the current action disappears.

1. **Website** asks for the domain and brand. Put derived names in placeholders. Saving creates the project and opens its tracker. Keep **Open project** available. Saving starts no scan or paid work.
2. **Agent Readiness** and **AI Visibility** can run independently. Keep them in that order. The URL’s `track` selects an open panel. Read status and blockers from `GET /projects/{name}/setup`. An untouched track reads **Not started**. Route unpublished plans to the measurement plan.
3. Give the active panel one primary action. **Run audit scan** approves the displayed main-site crawl with dead-link checks, capped at the smaller of 100 pages and the saved limit. Send that cap, the reviewed main domain and an explicit empty list of additional sites. Keep the project’s normal scan settings unchanged. For AI Visibility, let people save queries before connecting an engine. Review saved queries, effective engines, models, market and location before **Run first check** approves spend. Send the preview token with the request and require a fresh review if the workload changed. Show progress from server totals, confirm cancellation and keep saved work through retry.

4. Keep a query draft through reload and a visit to Settings. When another editor saves changes, let the operator reconcile before saving. In Advanced, distinguish saved queries from published ones. Show the preview’s queries, assignments and requests separately. Link to the missing engine or assignment step. Preserve working frozen engines and explicit overrides if the default engine is unavailable. Refresh the preview when a temporary hold ends. Warn about possible charges even if a paid engine is on hold.

## Advanced setup

**Put the choice first and the bookkeeping after it.** At `/projects/$projectName/portfolio`, four steps stand in one line: Import, Properties, Queries and Review. Each shows a tick or its number, and beside its name a count such as **8 of 8 assigned** or what it needs, such as **2 to fix**. A step opens as soon as there is something to do in it.

1. **Import** asks for the sitemap and lists its folders with page counts. Ticking a folder is the choice, so its pages arrive included. Keep the URL pattern in a disclosure, and adding by hand as the other way in.
2. **Properties** is one list with its groups as filters. Tick Properties and act from the bar at the bottom: add to a group, leave out, include. Show the names that count as a mention in the row, and edit them there. Mark a name that two Properties share where it stands. An imported name without the brand, such as “Botox”, counts only after someone confirms it. Say so once above the list with one button for all, name it in the row and offer **No names** as a filter.
3. **Queries** are ticked first, then checked for a group, every Property or single ones. Say what the choice adds to each run before **Assign**. One query can also change in its own row.
4. **Review** has one row per step and what each run asks for. The server checks after every saved change, so there is nothing to start. Show a problem in the row of the step that fixes it, with the edit in place, and enable **Publish setup** only for the version that was checked. A warning stands in the same place, but does not hold back publishing.

Never lose what someone typed. Ask before another step or page closes a form with input in it, keep the input when saving fails, and show it together with what someone else saved in the meantime.

Viewers walk the same steps without the controls. On a phone the step line wraps, rows stack into labeled lines and the bar keeps its close button beside the first line.

## Settings

**B · Keep the index beside one editor.** At the admin-only `/settings`, group the searchable index into AI providers, Model gateways, SEO sources, Search and browser, and System. Use a 250–305px column. Show selection independently of connection status. Below 730px of available width, open details in place of the list. **All settings** restores search, scroll and focus to the opener. Guard unsaved edits when changing selection or leaving.

Lead with the connection’s name, status and affected projects. Follow with editable fields, limits and Save. Keep Service health and Self-hosting details separate from editing. Project-specific engine choices belong in Project settings.

Reuse the same editor through `ProviderConfigForm` in setup and `ProviderConnectionsSection` in Settings. Save against the displayed revision. Show **Saved, not verified** after saving. Only a successful test of that exact revision earns **Connected**. Disable testing while dirty. Ignore stale results, show failed tests inline and offer retry. A configured browser connection reads **Configured**. Never put credentials in URLs. Identify the OpenRouter destination by its unique project name and retain an explicit selection when saving the connection.

In Project settings, keep the section index and each section under the same access checks. A section link keeps the current project and filters, including when opened from Activity. On narrow screens the jump menu moves focus to the section. Keep drafts mounted and save each editor independently. For Agent setup, show one client’s commands and verification step at a time.

### Shared accounts and per-project choices

Keep one entry per connection. Choose its editor from the server’s connection kind, selection kind and supported workflows. Never present a gateway itself as a checked engine. Show which project is being edited, the saved choices, shared usage and a route back to project settings. A save at the account level can affect many projects. Show the affected count and any unknown usage before confirmation.

| Connection | Shared Settings | Project choice |
| --- | --- | --- |
| Direct model provider | Credential, verification, defaults and limits | Select the direct engine and any supported override. |
| [OpenRouter](providers/openrouter.md) | [One key and shared limits](images/dashboard-patterns/openrouter.webp) for every route using that connection | From **Choose models** or **Project settings → Answer engines**, open the [same model picker](images/dashboard-patterns/model-picker.webp). Search by model or publisher, explicitly select any combination and **Save engines**. |
| Hosted answer service | Account and available workflow profiles | Opt in to the supported profiles. Label each result with its profile and collecting service. |
| [SEO connection](seo-data.md) backed by DataForSEO | Show the configured label, such as [Search data](images/dashboard-patterns/search-data.webp). Credentials and financial policy stay on the host. | Open the [SEO profile](images/dashboard-patterns/seo-profile.webp) for reports, target, market, language and refresh settings. Use the SEO workspace for edits. Viewing a profile starts no refresh. |

Use [OpenRouterModelPicker](../apps/web/src/components/shared/OpenRouterModelPicker.tsx) and [project engine settings](../apps/web/src/components/project/ProjectEngineSettingsSection.tsx). Keep selected routes when filtering the catalog. A catalog failure needs retry. An empty search needs a way to clear the filter. Show unsaved changes, route removals and the effect on future work. Use an explicit save, with server permission and revision checks. Keep published Advanced contexts separate from project defaults.

Each pinned model has its own result, filter and history identity, even when the same model is available directly. Show “via OpenRouter” where needed. A connection check applies to the saved connection revision. It cannot certify each route, available credit or future success. Keep Aero and classifier selections separate. A project-scoped role must never gain access to instance settings through a shortcut.

## Activity (worked example)

**Follow a traffic change from source to landing page.** At `/projects/$projectName/activity`, keep inherited measurement filters in the URL for return. If scoped, label Activity **Project-wide**. Overview’s job alerts stay on Overview.

1. **One period, three reports.** Visitors, Pages and Social share one 7, 30, 90 or 180-day period. Read every number for the overview’s own dates, so a period means one span.
2. **Visitors** leads with five Google Analytics figures. Picking one charts it by day with the previous period dashed. Channels, AI assistants and the pages AI visitors land on follow as ranked lists.
3. **A channel opens its pages** on the same page, with a way back. Read Direct, Social and Other from acquisition only when they open. **Organic search** opens GA4’s Search Console report. Label the actual 28-day snapshot when 30 days is selected and use its stored total. During refresh keep prior rows with their covered dates until replacement data arrives.
4. **Pages** charts page views, average time and pages per visit above the list of pages.
5. **Server traffic** is its own page after Activity. It counts requests by day from the site’s logs. Never add visits from Google Analytics to them.

### Adding another analytics source

**Visitors** uses one **Analytics source** at a time. Show the switch when there are multiple sources or a saved selection is unavailable. Keep `activityWindow` when `activitySource` changes. Keep `activityTargetKey` only for a compatible Property. A stale link offers a choice. Never silently substitute another source. Key reads by project, provider, Property, period, connection revision, latest sync and plan revision so an external sync refreshes the report on return.

Read the units and evidence from the API. GA4 reports sessions and Amplitude reports page views. Show engines, sources, pages and days separately. Label incomplete periods and minimum counts from URL matching. Exclude GA4 figures from this view.

When [no days are complete](images/dashboard-patterns/activity-empty.png), open Days and show the coverage gaps. When [measured traffic has zero AI referrals](images/dashboard-patterns/activity-zero-mobile.png), keep the measured totals and the zero line visible.

Providers connect in **Project settings → Connections**. An `#analytics` link opens the Google Analytics row. Use the provider catalog for field labels, defaults and sync limits. Show actions only to authorized project writers outside public demos and embeds. Keep secrets out of URLs, persistent browser storage and query caches. Name the affected scope and data loss before confirmation. Recheck scope, pin connection revisions for writes and require fresh review on conflict. See [operator instructions](web-analytics.md#dashboard).

Keep requests and visits apart: Server traffic counts requests, Activity counts visits. Distinguish content from infrastructure crawls. On phones keep every figure reachable without a horizontal swipe. Mark partial buckets and unavailable intervals. Open only the intersection of a selected bucket and the report window. Keep measured zeros selectable.

### Social traffic

Give website referrals a dedicated [Social view](images/dashboard-patterns/social.webp) under **Activity**, beside Visitors and Pages. Preserve the report and window across back, reload and project navigation. Reserve a wider social workspace for distinct tasks such as managing posts or monitoring discussions.

Chart social visits by day at once. Compare volume with conversions in one platform list, and say when a platform has too few visits or no conversions are measured. A row reveals source and medium. Show landing destinations only with matched attribution. In the example Instagram sends the most sessions while Facebook has the highest eligible conversion rate.

Use [ActivitySection](../apps/web/src/components/project/ActivitySection.tsx) and `socialPlatformPerformance` from `/ga/traffic`. The Social channel on Visitors counts GA4 Organic Social and Paid Social after AI exclusions. A platform report can include other GA4 channels attributed to social and creator links. Name both populations. Use the narrower channel series when only legacy data exists. List platforms by visits. Missing conversions are unmeasured. The sample’s totals match because it uses only organic social links.

Social counts visits with GA4. Social arrivals in the site’s logs stay on `cnry traffic events <project> --kind social-referral`. Never add requests or arrivals to GA4 sessions.

## Conversions

Two counts live on this page, so give them two names. **Key events** is Google Analytics' own total, and leads the page. **Conversions** are the events Canonry counts: the configured lead events and the key events that are not a funnel step. The channel table, the search and AI figures and the rail count conversions. Name the counted events beside the table's dates, with the ignored ones one step deeper.

## Search engines

Keep **AI performance** beside **Performance**. Apply custom dates to the Google report from its period selector. Clearing table filters preserves the dates. Keep the selector available after an empty range.

Keep Google Search Console and Bing discoverable under the existing Search engines route. Follow [GscSection](../apps/web/src/components/project/GscSection.tsx) for stored data and [GscLiveReport](../apps/web/src/components/project/GscLiveReport.tsx) for explicit live reads. The page opens **one report and one results list at a time**: tabs on desktop, a menu on a phone. A site that is not connected gets one sentence on what it is missing and one button, never the names of our own settings. The connection, the sync and the site picker sit in **Setup** at the end of the page.

Every list shows **one row per thing it is about**. A query that appeared in ten countries, devices and pages is one row with its totals. Open the row, or **By day**, for the parts.

| Report | Landing view | How the operator finds evidence |
| --- | --- | --- |
| [Performance](images/dashboard-patterns/search-console.webp) | Clicks, times shown, click rate and average position over the selected window. A figure switches the chart. Name the covered dates under the title. | **Queries** and **Pages** have one row each. **By day** keeps the date, query and page rows. Find a query or a page, narrow by position, or pick a day from the chart or the Day menu. |
| AI performance | Property-specific traffic and matched AI shares, loaded only on selection | Show pages and supported dimensions. Never manufacture search queries. Keep live reads, comparisons and site-wide scope explicit. |
| [Index coverage](images/dashboard-patterns/index-coverage.webp) | Indexed pages over time with status counts | Find a page, choose Indexed, Not indexed or Deindexed, filter by reason. Put recent losses under Deindexed with the lost date. Keep the indexing actions with the pages they send. |
| Sitemaps | Stored sitemap list with last sync | Filter by status or path, sort by dates and URL count. Open index children on demand. Keep submission explicit. |
| Inspections | Dated inspection log | Filter by URL, status and source. Keep exact URL matching distinct from text search. Separate saved results from a new inspection. |

Bing uses **Performance**, **Index and crawl**, **Sitemaps**, **Search demand** and **Site settings** after a sync. Before that, preserve stored inspection evidence and offer an explicit first sync where permitted. Keep a read failure distinct from an empty index. A search narrows visible rows. Hide commands that would act on the entire collection while filtering.

### Table behavior for every report

1. Offer **Hide trend** for focused table work. Keep the period and filters visible. Explain which filters only affect rows. Preserve the chart’s whole-window totals when changing table pages. Site-level metrics always come from their own API fields.
2. Put text search, relevant filters and **Clear filters** immediately above the table, and the count on the list's tab. Put the current sort on its header with a direction indicator and `aria-sort`. Use typed numerical and chronological ordering, a stable tie breaker and missing readings last. The strongest row comes first until the reader sorts. On a phone each row becomes a card with labeled values, and the column names become a **Sort by** row.
3. A list shows ten rows and grows below them (**Show all 24 queries**, or **Show 100 more** in a long one). Only a list that the server cuts goes page by page, with the visible range, Previous and Next. Filter and sort before slicing. Return to the first rows when criteria change. Preserve per-report filters, sorting, place and focus when returning from a drawer. A no-match state has an immediate clear action. Avoid tall, independently scrolling lists inside the page.
4. Google's **By day** list uses server pagination for descending clicks, impressions and date, including query and page text filters. Label local position filters and other ordering as limited to the first 500 rows. **Queries** and **Pages** load up to 500 and say so when there are more. Inspections cover up to 100 recent saved records or one exact URL. Source filtering uses the referring URL. AI performance uses **Load more from Google** because the server supplies an offset without a total. Never present locally sorted excerpts as a property-wide ranking. Keep API, CLI and MCP behavior aligned.

## SEO and Agent Readiness

### Reference decisions

The team reviewed eight Mobbin web screens. These patterns address different questions.

- **What am I looking at?** [Semrush](https://mobbin.com/screens/1b10bbb2-9e9b-43a8-823f-900beddccc79?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) places scope, source and date by the chart. Its [position tracker](https://mobbin.com/screens/659db548-77a0-45f8-a173-a5cd4b7915ba?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) still shows ranks when trend history is thin.
- **Why is data missing?** AirOps keeps connection prompts beside both [saved rows](https://mobbin.com/screens/1ec233b7-f044-4eb3-96f2-33b63b56c64a?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) and an [empty report](https://mobbin.com/screens/684b9e27-621a-4c8d-9809-553182b85021?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp). Preserve access to previous results when a connection changes.
- **Where do we lose?** [Semrush competitor research](https://mobbin.com/screens/3995c205-18d4-4e02-a3c7-979ef377eec0?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) identifies the two domains and puts counted filters before results. Its AI report informed the layout only. Canonry uses the saved Google rankings.
- **Which check should I fix?** [Semrush’s audit](https://mobbin.com/screens/f4c9575a-50af-462d-b267-bbe758587c33?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) keeps crawl coverage beside the date. [Base44](https://mobbin.com/screens/09670809-c6b5-4e8c-9a6c-eefafcb9615b?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) expands an issue to show its remedy. [Searchable](https://mobbin.com/screens/e62d79e2-d0c9-4d0b-9b6a-c336c4e38e5c?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) puts search over an inventory led by the page path.

### SEO

Keep the current rank distribution beside the trend when both are measured. Selecting a band leads to matching results. Show the available evidence full width when a panel has no data.

Use [SEO](../apps/web/src/components/project/SeoDataSection.tsx) to inspect a saved search or a tracked query in a market. Label the **current source** separately from the saved date, language and scope. Keep the saved location code and revision in **Data details**. A change to the profile only affects future refreshes. An unavailable source or a failed trend read leaves the last saved report usable. Show only the report choices supported by the source and scope. Market-only sources can serve an existing Market rankings profile. New market profiles are set up in the CLI or API.

Keep the chosen search in the URL and offer recovery if it disappears. Offer the source’s location list and a manual code. New profiles can start from the project domain. Only submit inputs for active reports. Save against the revision the operator edited. Keep independent edits and ask about conflicts before resubmission. Compare reports with their inputs as one choice if changing the source or scope would hide another editor’s work. Keep **Review refresh** separate from saving. Show the planned locations and request count before **Confirm refresh**.

Distinguish the domain totals from the saved sample. **Searches you rank for** marks searches that also appear in AI Visibility. **By page** groups up to 100 ranking pages. Selecting one searches for matching text in a search or URL, up to 200 characters. **Market rankings** covers tracked non-brand queries by market. **Search gaps** compares whole domains. Missing means the source lists a competitor for that search and omits the target. Shared includes comparisons where the competitor leads. Keep **You lead or tie** as a separate count without a drill-down.

At narrow widths, the report picker replaces the tabs. Show sortable columns in a select, labeled readings with each row, a clear action for filtered rows and a page size and direct page entry for long lists. Store the settled search and supported sort, band and comparison in the URL. Filter and sort the saved run before paging. Starting a refresh requires an explicit permitted action.

**Adding an SEO source.** Render the configured connection label and the intersection of the connection’s capabilities with the selected scope. A connection that serves only market rankings cannot run domain research. An operator can use separate profiles for the two sources. Recheck the plan revision and the full set of requested capabilities before offering a refresh. Never attribute an earlier run to a replacement connection. The [Cloro proposal](https://github.com/Canonry/canonry/pull/1544) is the market-only case. It requires the server adapter and a host-configured connection. Do not show it as installed by default.

### Agent Readiness

Keep the date, score and settings of the selected scan together. Show page coverage beside them. The count of checks below pass clears any previous search and focuses the **Needs attention** filter in Findings.

Use the score first when the scan has scored checks. Otherwise keep the map and diagnostics accessible. Store an explicit scan selection in the URL. A missing scan keeps its own recovery state until the operator picks a different scan. Before starting a full-site scan, increasing the saved cap or adding a site, show **Review scan**. Send the precise page cap and sites the operator reviewed, including an empty list when only the main site is selected.

**Audit scan → Score → check → Inspect.** Lead with the selected scan’s status, score and date. A partial scan gets **Score so far**. Preserve the latest failure reason above earlier results. The counts for found, checked, indexable and internal links stay in place across views. Pages scored and links drawn are separate quantities. Keep template links and sampled graph limits explicit.

1. **Map** supports exploration. Keep sections in keyboard order ahead of the map and leave a direct route to the inventory for devices without WebGL.
2. **Pages** uses the selected scan, site and status on the server. Search and sort operate on the loaded rows. Default to ten rows per page. **Load more pages** extends that pool by up to 200. Keep current rows and an explicit retry if loading the next batch fails. In a narrow space, put the path first, label readings, move sorting to one select and keep metric definitions available.
3. **Score** opens with failing checks first. The check’s score is its mean. **Worst page** is the lowest band across scored pages and **Pages affected** counts those below pass. Keep them separate. Filter by worst page or show every check that needs attention. A check expands to show fixes and sample addresses. Page through loaded examples and fetch more from that scan until all affected pages are reachable. Keep the current examples on failure. Distinguish broken links from failed pages. Restore the exact originating row and keyboard focus when leaving an inspection.
4. **Inspect** requires an exact URL from the selected run’s loaded inventory or graph. Resolve its page key within that run. Two sites can share a path. Never substitute a nearby path or a newer scan. Keep the live page link separate. Keep selected evidence readable when the report resizes or Aero opens.

### Visual smoke for these reports

Use a Simple project and an Advanced project with several properties in different markets. Switch SEO from a position band to a comparison, clear it, select Market rankings and confirm each selection’s URL and saved refresh. Check no refresh is submitted on load. In Agent Readiness, inspect an affected page, verify its full address, return to Pages and search past the first batch. Retry with a partial scan and an unavailable source. At phone width, keyboard navigation must skip hidden table controls. Repeat in light and dark themes.

## State and data contract for new screens

Use the generated client and existing query keys. Apply the configured base path. Read project and selection from the URL, respect history and preserve unrelated parameters. Keep `measurementRunId` for the saved sweep independent of `runId` for the run drawer. Query administration clears the report market intersection. The separate Property details route carries only its supported scope and class. Production scope behavior comes from [project-scope.ts](../apps/web/src/lib/project-scope.ts).

| Current state and event | Freshness and identity check | Next view and effects |
| --- | --- | --- |
| No response yet | No matching cached data | Reserve the final layout and show loading. Avoid zeros or success messages. |
| Group → property | Same project and explicit market edge | Retain market and report filters, reset scoped pagination and load the property. If the intersection is empty, explain why and offer to clear the market. |
| Scoped report → Activity → back | Activity only supports project scope | Label the project-wide report, retain the saved selection for return and fetch traffic without applying property filters. |
| Filter changes during a request | Match project, scope, market, class, engine, model, location, dates, sweep, page and revision as applicable | Keep the filter control focused. Discard out-of-order responses. Only display old data with its original scope, dates and a refresh cue. |
| Saved answer opened or closed | Same underlying report | Keep selection, cursor and scroll. Open by saved observation identity and restore focus on return. |
| Source disconnected or partial | Other sources are still valid | Show the affected source’s status and permitted recovery. Keep independent reports readable. |
| Save or check in progress | Same revision and job identity | Block duplicate submission. Use the existing run ID through polling. Reconcile on return. Ignore stale completions and refetch affected views after success. |

Attribute every derived value to its API field and matching CLI command. Preserve MCP parity. Rates, totals, comparisons, classifications, ranks and uncertainty come from the server. Format declared units with `formatPercent`. Any missing data contract is a separate implementation dependency. Never copy calculations from the synthetic example. A read-only role or embed keeps its own routes and capabilities. Browsing, selecting filters and expanding evidence start no paid work.

## Acceptance checks

1. Open one Simple project and one published Advanced portfolio at 1440 and 1280 px. Check narrower screens for lost actions and overflow. Repeat in light and dark themes, with keyboard navigation and at 200% zoom. Check long names, no usable aliases, empty histories, zero, partial, stale, disconnected and failed reads.
2. Trace a headline to the exact saved answer and source. Reproduce the SoHo and Tribeca example. Verify branded and non-brand bases, unknown evidence, no-source answers and the sentiment threshold. Change the market, engine and model, then navigate back during refresh. Check that no figure silently widens scope.
3. Check Activity with GA4 disconnected, select 30 days, drill into a landing page, verify the organic snapshot label and return to the prior report. Confirm setup’s independent approvals and Settings’ save → verify → edit cycle.
4. Change the Social period, compare a source and return to Traffic. Filter Google coverage by reason, sort dates and return from a URL drawer. Confirm the page and filters survive. Change a project’s OpenRouter selection and check another project remains untouched. Confirm SEO accounts expose only the configured label and permitted profile data.
5. For implementation work, follow [web validation](../apps/web/AGENTS.md) and the [testing guide](testing.md). Cover the user-visible failure at its owning layer. Record before and after views and any missing contract or permission in the review handoff.

## Review the v8 redesign

Start with [PR #1729](https://github.com/Canonry/canonry/pull/1729). Record the base and head SHAs. Inspect the entire change against the base, including the API, CLI and MCP changes. Reviewing only the last commit misses the changes to how the dashboard selects and compares evidence.

### How the direction changed

1. Operators had trouble finding a project, explaining a change and knowing where to act. We compared several layouts against the [Mobbin references](#reference-trail). The selected designs were [Home A](images/dashboard-patterns/overview.webp), [AI Visibility A](images/dashboard-patterns/simple.webp), [Onboarding B](images/dashboard-patterns/onboarding.webp) and [Settings B](images/dashboard-patterns/settings.webp).
2. Early builds carried every feature onto the main screen. A four-panel home gave failed jobs as much space as project results. A later activity feed made comparing projects harder. We dropped both. Keep Searchable’s compact controls and typography within Home A’s full-width layout.
3. A read-only walkthrough of 12 projects exposed issues that regularly spaced sample checks hid. Some histories were isolated dots, some projects had no measurement, and a long project picker hid its scroll boundary. The build uses a 90-day default, individual columns for isolated checks and a latest-check date when project dates differ. Check the actual numbers and discontinuities before judging a chart by its shape.

| Approved Home A | v8 demo at 1440 px |
| --- | --- |
| [![Prototype with three example projects](images/dashboard-patterns/overview.webp)](images/dashboard-patterns/overview.webp) | [![Built Overview with two fictional projects](images/dashboard-patterns/overview-demo.png)](images/dashboard-patterns/overview-demo.png) |

### Reproduce the review

From a checkout with dependencies installed, build the branch and start its [view-only demo](public-demo.md).

```sh
git diff --stat origin/main...HEAD
pnpm build
node packages/canonry/bin/canonry.mjs demo --host 127.0.0.1 --port 4188
```

Open [Overview](http://127.0.0.1:4188/) at 1440 and 1280 px in both themes. Use Summit Roofing for Simple and Harbor Resorts for Advanced. The demo has fictional data, a demo banner, scripted Aero responses and no write access. Use disposable fixtures for onboarding, admin actions and provider changes. Record any untested live integrations separately.

| Walkthrough | What to challenge |
| --- | --- |
| [Overview](#overview) → Runs | Sort and filter projects without changing the chart. Compare same-day checks, a measured zero, a missing value and a changed model. Confirm values against **Check dates and values**. Reopen **Needs attention** with a slow response. A cached empty queue cannot prove all jobs are clear. |
| [AI Visibility](#ai-visibility-and-portfolio-scope) → [Queries](#queries-and-model-changes) | Follow one mention and one citation into the saved answer. Verify class, provider, model and location. In Advanced, retain Property, Target, market and revision. Keep queries flat without topics. Compare the latest share-of-voice donut with the expanded competitor history below query evidence. Explain any difference in periods or denominators. |
| [Sentiment](#sentiment) → [Ask Aero](aero-chat-design.md) | Check branded judgments separately from mixed and unfavorable non-brand answers. Open chat without losing the report scope. Verify which saved answers support the conclusion. |
| [Onboarding](#onboarding) → [Settings](#settings) | Resume a draft, check independent approvals and try a conflicting edit. Distinguish a shared connection from project choices. Select two models through OpenRouter and verify another project keeps its own selection. |
| [Activity and Social](#activity-worked-example) → [Search engines](#search-engines) | Switch GA4 and Amplitude where available. Follow a platform to a landing page. Check stale source selections, sortable tables, pagination and return from detail. Look for AI performance beside Performance. |
| [SEO and Agent Readiness](#seo-and-agent-readiness) | Confirm that the selected profile supports the requested work. Verify recovery when a refresh fails and older evidence remains usable. Follow a finding to its page and audit date. Treat an upcoming provider such as Cloro as a compatibility question until its integration is verified. |

Trace discrepancies from the rendered value through the generated client to the saved response. Compare the same request through the CLI and MCP. Separate incorrect results, lost access or scope, and confusing presentation. For each finding give the severity, route, role, portfolio type, reproduction steps, expected and observed behavior, and a screenshot or file and line. Use fictional evidence in the PR. Report coverage gaps even when the automated checks pass.

## Reference trail

The images here show Canonry with synthetic data. The linked Mobbin screens are visual references. Product behavior follows Canonry’s contracts.

| Area | Mobbin screens | Pattern |
| --- | --- | --- |
| Overview | [Searchable](https://mobbin.com/screens/9720e63e-b1d4-4b56-a44e-02312f586f63?utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp) | Use compact series controls and a chart type switch. Home A sets the full-width layout. |
| Project changes | [7shifts](https://mobbin.com/screens/e2898f88-4ec5-4b2b-8c16-b3970264c225?utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp) | Align signed changes across rows. |
| Desktop reporting | [AirOps](https://mobbin.com/screens/ef4f113f-b98a-49b6-a028-4b43d9de78df?utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp) · [Sentry](https://mobbin.com/screens/5a30d474-377d-4a1f-a6c0-6e14c0ee9c7e?utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp) · [Profound](https://mobbin.com/screens/c6af2823-89a4-489a-a316-5ca78b4605ed?utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp) | Group scope controls and align comparisons to the report edges. |
| Setup | [Hex](https://mobbin.com/screens/f56ff049-a43c-4677-96b5-aa66f67c918d?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Google Analytics](https://mobbin.com/screens/3b2c3fa0-77f0-4a17-b436-c067b64d65d2?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Persistent checklist beside the current step |
| Settings | [Attio](https://mobbin.com/screens/822de670-3309-47d2-b073-e5c16e206cf0?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Unity](https://mobbin.com/screens/3d74ff45-6539-4212-b325-bf646b20d7f7?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Searchable index with one active editor |
| AI Visibility | [Profound](https://mobbin.com/screens/f9423573-e4eb-4e70-8968-f545da183ce5?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Google Analytics](https://mobbin.com/screens/26d6ce62-0e61-46bf-9f66-a65de078bdc7?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Date and scope controls close to evidence |
| Queries | [Profound](https://mobbin.com/screens/cde9dfaf-83f3-468f-b648-39611ee31552?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Peec AI](https://mobbin.com/screens/15734935-9397-471b-a06e-6e9831c59d44?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Topic groups and dated per-query answers |
| Portfolio | [Profound](https://mobbin.com/screens/98b82305-3239-4d52-b0c9-0e7f701dc127?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Amplitude](https://mobbin.com/screens/ce852310-58d5-4fdf-ae2c-804a1009e8ab?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Explicit scope and breakdown controls |
| Activity | [Framer](https://mobbin.com/screens/34a4dd8b-c51c-42cc-bd47-223cf9afe9ef?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [AirOps](https://mobbin.com/screens/2b2b296e-4d66-4525-b346-5964d0f04f5f?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | One time series and searchable detail |
| Social | [Later](https://mobbin.com/screens/fd51fa4e-8aef-48c0-ab92-21a0436f41d7?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Mixpanel](https://mobbin.com/screens/be8e9b1f-bcee-401a-b949-f06eb73f0678?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Stacked daily sessions and interactive series controls |
| Search engines | [AirOps](https://mobbin.com/screens/2b2b296e-4d66-4525-b346-5964d0f04f5f?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Semrush](https://mobbin.com/screens/c2ea4534-58e7-49c8-8405-eb3ddf3e9a4d?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Task-specific tabs, compact filtering and sortable results |
