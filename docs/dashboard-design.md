# Canonry dashboard build guide

**Selected design direction.** Use the Overview and AI Visibility layouts from A for reports. Use the checklist and editor layouts from B for onboarding and Settings. Keep one navigation system and one set of controls across both. The screenshots use fictional data. They show design intent. Shipping behavior still follows [PRODUCT.md](../PRODUCT.md), [DESIGN.md](../DESIGN.md) and the [web implementation rules](../apps/web/AGENTS.md).

[Ask Aero](aero-chat-design.md) opens from the project top bar. Keep the report and its applied scope available beside chat when there is room. The [SEO and Agent Readiness patterns](#seo-and-agent-readiness) cover saved evidence and the path from a finding to a fix.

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

For another screen, write down the operator, the decision they can make, the unit of one row, the effective scope, the time window, the source of each value and the next click. Inventory the existing figures and actions by role. Map each to its new location before removing any surface. Give the most important dataset the available width. Keep secondary diagnostics behind a named disclosure. A static list or form needs no decorative chart.

## Shared frame and interaction

- **Navigation.** Workspace destinations sit above the project selector. Project destinations sit below it. Keep Search engines, Activity and Queries directly reachable. The prototype shows a subset. Preserve the production routes, overflow items, permissions and order in [projectSectionTabs](../apps/web/src/pages/ProjectPage.tsx). The full setup flow has its own focused header with an exit. Omit the preview guide, fictional account and simulator controls from production.
- **Geometry.** At 1440px use a 224px sidebar, a roughly 60px top bar and about 48px horizontal page padding. Center the workspace up to 1250px of content. Reduce gutters toward 28px on a laptop and 16px on a phone. Use 24–32px between sections, 12–16px within a section and 8px between related controls. Use the space available inside the shell to choose the layout.
- **Hierarchy.** One page heading, one scope line, one primary action where useful. Use Geist presets at 24 for page headings, 16 or 20 for sections, 32 for headline values, 14 for controls and copy, 13 for supporting text and 12 minimum for metadata. Align numerical columns with tabular figures. Use shared 32/36/40px Buttons, named materials, one-pixel dividers and semantic colors from [geist.css](../apps/web/src/geist.css) and [styles.css](../apps/web/src/styles.css). Check dark, light and system. Do not import prototype styles.
- **Reports.** Put controls above the dataset they change. Keep the toolbar mounted during refresh. Reserve a 180–220px desktop plot and give each series a label, pattern and last value. Protect the last enabled series. Provide keyboard readout and a text or table alternative. Leave a gap where the server reports a break. Place the event and its evidence action beside the chart. Use quiet row separators and the shared disclosure utilities for the rest.
- **Narrow widths.** Collapse the sidebar to a labeled menu. Keep scope and time visible. Stack headline tiles, move long cells to a second labeled line and keep the row action reachable. Place sorting above reflowed tables. Keep the query, engine, model and outcome together. Expand an editor in place of its index. Escape closes the top layer and returns focus to its trigger. No page-level horizontal scroll.

## Overview

Start with [OverviewPage](../apps/web/src/pages/OverviewPage.tsx). The example compares three projects on one axis. Let the operator switch between Mentioned and Cited. Give each series a stable identity. For large workspaces bound visible lines to an explicit selection and keep every project searchable in the list. A list filter acts on the list. A chart period acts on history. Label the current snapshot and its comparison independently.

Each row opens the project. Keep the project identity, non-brand bases, competitor pressure, last meaningful change and any available branded sentiment clearly labeled. Separate “No competitors set” from “Not measured”. Preserve unknown and branded populations where applicable. Surface unresolved jobs from `GET /runs/attention` with recovery actions. A resolved retry removes the warning. In the prototype, **Jobs** distinguishes this queue from project traffic.

**Implemented comparison.** Start with the latest check per project and eight searchable rows per page. **Compare trends** requests the existing visibility report for up to three chosen projects. Each request uses project scope, non-brand queries and one detail row. Only the trend is plotted. The server returns up to 100 runs before location grouping. Explain this bound even within a date range. Show excluded answers with the correct signal. Break a line at a missing observation or a discontinuity. Keep timestamps and precise counts accessible under **Check dates and values**. Compare each project with its own history. Never pool the projects. Opening a project takes the operator to the current project report.

## AI Visibility and portfolio scope

Use [VisibilityScopePicker](../apps/web/src/components/project/VisibilityScopePicker.tsx) and the [report workspace](../apps/web/src/components/project/VisibilityTrendSection.tsx). One saved sweep is a set of observations across the project. Selecting a region narrows what is displayed. **Run check** still requires an explicit project-wide review.

1. **Simple.** Retain the trend, coverage, query evidence and competitor landscape. Use the project domain for source matching. Keep scope controls specific to the actual project.
2. **Advanced.** Start at Whole site. Show top-level groups first. On entering a parent, expand subgroups and collapse its complete property list. Expand properties at a leaf. Search across properties, groups and linked markets. Reopen at the selected context. Membership can overlap. A market uses explicit assignment edges. A hotel in Paris can be measured for US travellers. Neither the group nor the market name specifies the provider location.
3. **Population.** Honor explicit query-class links. Start a clean route with all queries and use the existing server-backed class selection. The sample opens directly to non-brand. Keep branded, non-brand and unknown separate. The class travels with each visible and accessible figure. State the queries, saved answers and comparison once above the tiles.
4. **Evidence.** Lead with Mentioned answers, Cited answers and, for aggregate Advanced scopes, Properties mentioned. Draw a solid mention line and a dashed citation line with hollow dots. Follow with Scope breakdown, sentiment, Property outcomes, Query results and Competitors. Use unique eligible properties for outcomes. Keep the five outcome groups exclusive and preserve uncertain evidence. Mount expensive secondary reports only on expansion.
5. **Read the bases.** A missing source list is unmeasured. An unchecked source set and an unattributed mention each stay beside their own metric. Keep a measured zero distinct from an empty or unavailable rate. Never infer source matches from prose or pool populations.

**Walkthrough.** Meridian Hotels has 24 properties, eight cities, two top-level regions, four subgroups and three buyer markets. Choose United States → Northeast → Meridian SoHo. On Dec 11, the Gemini response to “Boutique hotels in New York” for US travellers names SoHo and links to Tribeca. At the parent group that is one mentioned answer, one cited answer and one of the two properties mentioned. At SoHo the same answer is Mentioned only. At Tribeca it is Cited only. Inspect the [saved answer](images/dashboard-patterns/answer.webp). The target for a hotel is its saved URL rule, even when all hotels share a domain.

## Queries and model changes

Keep **Queries** for tracking and **AI Visibility** for interpreting the results. Preserve the Tracked and Research destinations in [DiscoverySection](../apps/web/src/components/project/DiscoverySection.tsx). Keep discovery, editing and publication out of a saved answer. Point to the applicable management view from the report. The example index demonstrates read-only browsing.

- **Find.** One row per query, with search and collapsible topics. Show its assignments as context. Simple supports one optional topic per query, including an Unassigned fallback. The proposed topic grouping for Advanced needs membership saved with the measurement plan version. Until supported, use the existing assignments. Keep overlapping tags, if introduced, independent of query class.
- **Inspect.** Open the query to a dated list of observations. Keep market, provider location, engine, configured model and served model when available. Show both independent outcomes. Selecting an observation reveals verbatim text and its saved sources. A model is an attribute of an observation. Changing it does not create another query.
- **Compare.** Put a dated **What changed** entry beneath the affected trend. Separate query additions and removals from engine or model changes. In the [model example](images/dashboard-patterns/models.webp), the same query and market ran on Gemini 2.0 Flash and then 2.5 Flash. Show both saved answers, sources and dates without claiming causation. Stack them on phones. A stable model ID cannot prove a provider made no changes.
- **Check comparability.** Retain Simple’s existing change history and qualified comparisons. Advanced uses the frozen report’s continuity and comparison reasons. Break the line and suppress a directional delta across incompatible snapshots. Keep a mixed, missing, partial or capped history explicit. Before shipping the illustrated Advanced comparison, confirm the API exposes both matched observations and model identities. A generic discontinuity alone cannot identify which model changed.

## Sentiment

Use [SentimentHeadlines](../apps/web/src/components/project/SentimentSection.tsx). Keep the saved period, scope, market, engine and model visible. Use the server’s branded score on Overview. Hide the slot when there is no judged branded metric. Never substitute the compatibility overall field.

The [sentiment example](images/dashboard-patterns/sentiment.webp) has 51 favorable, 9 mixed and 12 unfavorable ratings. **Favorable** is 51 of 72 ratings, about 71%. **With opinion** is 72 distinct rated answers of 96 eligible answers, 75%. Several subjects can be rated in one answer. Keep subject counts and distinct answer counts separate. Below 10 ratings suppress the favorable share and bar segments. Keep coverage available.

For non-brand queries, show mixed and unfavorable counts only. **View answers** opens the [quoted evidence](images/dashboard-patterns/criticism.webp) with those outcomes selected. Let the operator narrow to a criticized property without losing its market. Preserve existing detail, confidence interval, exclusions, provisional results, management permissions and off, analyzing, empty and retry states. The compact example covers the primary reading path.

## Onboarding

**B · Keep the checklist beside the current task.** At `/setup`, keep first run and Add a project in `OnboardingSetupPage`. Resume a saved project via `?project=…` in `ProjectSetupTracker`. In a centered 922px frame, give the checklist 31% (minimum 240px) and the active form the remaining width. On phones move the three labeled states above the form. After saving, align each status with its own controls. Keep both jobs mounted so people can cancel a scan without losing a query draft. Restore focus when the current action disappears.

1. **Website** asks for the domain and brand. Put derived names in placeholders. Saving creates the project and opens its tracker. Keep **Open project** available. Saving starts no scan or paid work.
2. **Agent Readiness** and **AI Visibility** can run independently. Keep them in that order. The URL’s `track` selects an open panel. Read status and blockers from `GET /projects/{name}/setup`. An untouched track reads **Not started**. Route unpublished plans to the measurement plan.
3. Give the active panel one primary action. **Run audit scan** approves the displayed main-site crawl with dead-link checks, capped at the smaller of 100 pages and the saved limit. Send that cap and an explicit empty list of additional sites. Keep the project’s normal scan settings unchanged. For AI Visibility, let people save queries before connecting an engine. Review saved queries, effective engines, models, market and location before **Run first check** approves spend. Show progress from server totals, confirm cancellation and keep saved work through retry.

4. Keep a query draft through reload and a visit to Settings. When another editor saves changes, let the operator reconcile before saving. In Advanced, distinguish saved queries from published ones. Show the preview’s queries, assignments and requests separately. Link to the missing engine or assignment step. Preserve working frozen engines and explicit overrides if the default engine is unavailable. Refresh the preview when a temporary hold ends. Warn about possible charges even if a paid engine is on hold.

## Settings

**B · Keep the index beside one editor.** At the admin-only `/settings`, group the searchable index into AI providers, Model gateways, SEO sources, Search and browser, and System. Use a 250–305px column. Show selection independently of connection status. Below 730px of available width, open details in place of the list. **All settings** restores search, scroll and focus to the opener. Guard unsaved edits when changing selection or leaving.

Lead with the connection’s name, status and affected projects. Follow with editable fields, limits and Save. Keep Service health and Self-hosting details separate from editing. Project-specific engine choices belong in Project settings.

Reuse the same editor through `ProviderConfigForm` in setup and `ProviderConnectionsSection` in Settings. Save against the displayed revision. Show **Saved, not verified** after saving. Only a successful test of that exact revision earns **Connected**. Disable testing while dirty. Ignore stale results, show failed tests inline and offer retry. A configured browser connection reads **Configured**. Never put credentials in URLs.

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

1. **Server activity** shows source, status, last sync and the last 24 hours. Keep it above the single sticky 7/30/90/180-day control. Include the UTC span and section links. On phones use **Jump to** and land below the sticky bar.
2. **Site traffic** shows GA4 status and last sync beside the heading. Keep all five `SiteTrafficCard` figures. Selecting an existing figure swaps slots. Chart the chosen figure through yesterday with the previous period dashed. Render API changes using `gaOverviewChangeTone`. Keep the period control and **AI traffic history** usable when GA4 disconnects. Never add browser sessions to server counts.
3. **Traffic by channel** sends Organic and Direct to filtered **Landing pages**, AI to **AI visitors**, and Social to **Social**. Mount channel details on expansion and Social on tab selection.
4. **Landing pages** keeps four tabs. Expand **All traffic** rows for acquisition sources on demand. Separate **AI visitors** from **AI crawlers**. Load crawler analytics on demand. For **Google organic search**, label the actual 28-day GA4 snapshot when 30d is selected and use its stored total. During refresh keep prior rows with their covered dates until replacement data arrives.

### Adding another analytics source

**Activity → Traffic** uses one **Analytics source** at a time. Show the switch when there are multiple sources or a saved selection is unavailable. Keep `activityWindow` when `activitySource` changes. Keep `activityTargetKey` only for a compatible Property. A stale link offers a choice. Never silently substitute another source. Key reads by project, provider, Property, period, connection revision, latest sync and plan revision so an external sync refreshes the report on return.

Read the units and evidence from the API. GA4 reports sessions and Amplitude reports page views. Show engines, sources, pages and days separately. Label incomplete periods and minimum counts from URL matching. Keep AI traffic history available with server data alone when another provider is selected. Exclude GA4 overlays, latest-day values and tooltips from this view.

When [no days are complete](images/dashboard-patterns/activity-empty.png), open Days and show the coverage gaps. When [measured traffic has zero AI referrals](images/dashboard-patterns/activity-zero-mobile.png), keep the measured totals and the zero line visible.

**Manage analytics** opens **Project settings → Analytics** (`#analytics`) and keeps the return selection. Use the provider catalog for field labels, defaults and sync limits. Show actions only to authorized project writers outside public demos and embeds. Keep secrets out of URLs, persistent browser storage and query caches. Name the affected scope and data loss before confirmation. Recheck scope, pin connection revisions for writes and require fresh review on conflict. See [operator instructions](web-analytics.md#dashboard).

### Social traffic

Give website referrals a dedicated [Social view](images/dashboard-patterns/social.webp) under **Activity**, alongside Traffic. The Social channel figure opens it with the same project and period. Preserve the report and window across back, reload and project navigation. Keep server activity and AI history reachable when GA4 is disconnected. Reserve a wider social workspace for distinct tasks such as managing posts or monitoring discussions.

Show the daily stacked sessions chart immediately. Use the server’s top platforms and Other series, a selectable legend, a keyboard date readout and a paginated table alternative. Compare volume with conversions in one sortable, searchable platform list. Keep the selected conversion event, site baseline, minimum volume and unavailable reasons visible. A row reveals source and medium. Show landing destinations only with matched attribution. In the example Instagram sends the most sessions while Facebook has the highest eligible conversion rate.

Use [ActivitySection](../apps/web/src/components/project/ActivitySection.tsx) and `socialPlatformPerformance` from `/ga/traffic`. The Traffic channel figure counts GA4 Organic Social and Paid Social after AI exclusions. A platform report can include other GA4 channels attributed to social and creator links. Name both populations. Use the narrower channel series when only legacy data exists. Omit unsupported rankings. Missing conversions are unmeasured. The sample’s totals match because it uses only organic social links.

When server traffic is connected, offer **Server** alongside GA4 under Social. Preserve `activitySocialSource=server` independently of the Traffic provider. Read `/traffic/events?kind=social-referral&groupBy=agent`. Chart landed arrivals. Label platform groups as requests because they include redirects and follow-ups. Keep days outside coverage unmeasured and mark partial days. Never add requests or arrivals to GA4 sessions.

## Search engines

Keep Google Search Console and Bing discoverable under the existing Search engines route. Follow [GscSection](../apps/web/src/components/project/GscSection.tsx) for stored data and [GscLiveReport](../apps/web/src/components/project/GscLiveReport.tsx) for explicit live reads. The proposed layout opens **one report and one results table at a time**. Use tabs on desktop and a labeled report picker at narrow widths. Preserve permissioned actions and setup or recovery paths during implementation.

| Report | Landing view | How the operator finds evidence |
| --- | --- | --- |
| [Performance](images/dashboard-patterns/search-console.webp) | Clicks, impressions, CTR and average position over the selected window. Show actual covered dates. | Choose a day from the chart or date picker. Search queries and URLs, narrow by position, then inspect a date × query × page row. Keep custom date filters in the product. |
| [Index coverage](images/dashboard-patterns/index-coverage.webp) | Indexed pages over time with status counts | Search URLs, choose Indexed, Not indexed or Deindexed, filter by reason. Put recent losses under Deindexed with the lost date. Preserve eligible indexing actions. |
| Sitemaps | Stored sitemap list with last sync | Filter by status or path, sort by dates and URL count. Open index children on demand. Keep submission explicit. |
| Inspections | Dated inspection log | Filter by URL, status and source. Keep exact URL matching distinct from text search. Separate saved results from a new inspection. |
| AI performance | Property-specific traffic and matched AI shares, loaded only on selection | Show pages and supported dimensions. Never manufacture search queries. Keep live reads, comparisons and site-wide scope explicit. |

### Table behavior for every report

1. Offer **Hide trend** for focused table work. Keep the period and filters visible. Explain which filters only affect rows. Preserve the chart’s whole-window totals when changing table pages. Site-level metrics always come from their own API fields.
2. Put text search, relevant filters, result count and **Clear filters** immediately above the table. Put the current sort on its header with a direction indicator and `aria-sort`. Use typed numerical and chronological ordering, a stable tie breaker and a mobile sort picker. Preserve a labeled, readable row on phones.
3. Use compact pages with a size selector, visible range, direct page entry, Previous and Next. Filter and sort before slicing. Reset to the first page when criteria change. Preserve per-report filters, sorting, page and focus when returning from a drawer. A no-match state has an immediate clear action. Avoid tall, independently scrolling lists inside the page.
4. Google Performance uses server pagination for descending clicks, impressions and date, including query and page text filters. Label local position filters and other ordering as limited to the first 500 rows. Inspections cover up to 100 recent saved records or one exact URL. Source filtering uses the referring URL. AI performance uses **Load more** because the server supplies an offset without a total. Never present locally sorted excerpts as a property-wide ranking. Keep API, CLI and MCP behavior aligned.

## SEO and Agent Readiness

### Reference decisions

The team reviewed eight Mobbin web screens. These patterns address different questions.

- **What am I looking at?** [Semrush](https://mobbin.com/screens/1b10bbb2-9e9b-43a8-823f-900beddccc79?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) places scope, source and date by the chart. Its [position tracker](https://mobbin.com/screens/659db548-77a0-45f8-a173-a5cd4b7915ba?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) still shows ranks when trend history is thin.
- **Why is data missing?** AirOps keeps connection prompts beside both [saved rows](https://mobbin.com/screens/1ec233b7-f044-4eb3-96f2-33b63b56c64a?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) and an [empty report](https://mobbin.com/screens/684b9e27-621a-4c8d-9809-553182b85021?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp). Preserve access to previous results when a connection changes.
- **Where do we lose?** [Semrush competitor research](https://mobbin.com/screens/3995c205-18d4-4e02-a3c7-979ef377eec0?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) identifies the two domains and puts counted filters before results. Its AI report informed the layout only. Canonry uses the saved Google rankings.
- **Which check should I fix?** [Semrush’s audit](https://mobbin.com/screens/f4c9575a-50af-462d-b267-bbe758587c33?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) keeps crawl coverage beside the date. [Base44](https://mobbin.com/screens/09670809-c6b5-4e8c-9a6c-eefafcb9615b?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) expands an issue to show its remedy. [Searchable](https://mobbin.com/screens/e62d79e2-d0c9-4d0b-9b6a-c336c4e38e5c?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) puts search over an inventory led by the page path.

### SEO

Use [SEO](../apps/web/src/components/project/SeoDataSection.tsx) to inspect a saved search or a tracked query in a market. Label the **current source** separately from the saved date, language and scope. Keep the saved location code and revision in **Data details**. A change to the profile only affects future refreshes. An unavailable source or a failed trend read leaves the last saved report usable. Show only the report choices supported by the source and scope. Market-only sources can serve an existing Market rankings profile. New market profiles are set up in the CLI or API.

Keep the chosen search in the URL and offer recovery if it disappears. Offer the source’s location list and a manual code. New profiles can start from the project domain. Only submit inputs for active reports. Save against the revision the operator edited. Keep independent edits and ask about conflicts before resubmission. Compare reports with their inputs as one choice if changing the source or scope would hide another editor’s work. Keep **Review refresh** separate from saving. Show the planned locations and request count before **Confirm refresh**.

Distinguish the domain totals from the saved sample. **Searches you rank for** marks searches that also appear in AI Visibility. **By page** groups up to 100 ranking pages. Selecting one searches for matching text in a search or URL, up to 200 characters. **Market rankings** covers tracked non-brand queries by market. **Search gaps** compares whole domains. Missing means the source lists a competitor for that search and omits the target. Shared includes comparisons where the competitor leads. Keep **You lead or tie** as a separate count without a drill-down.

At narrow widths, the report picker replaces the tabs. Show sortable columns in a select, labeled readings with each row, a clear action for filtered rows and a page size and direct page entry for long lists. Store the settled search and supported sort, band and comparison in the URL. Filter and sort the saved run before paging. Starting a refresh requires an explicit permitted action.

**Adding an SEO source.** Render the configured connection label and the intersection of the connection’s capabilities with the selected scope. A connection that serves only market rankings cannot run domain research. An operator can use separate profiles for the two sources. Recheck the plan revision and the full set of requested capabilities before offering a refresh. Never attribute an earlier run to a replacement connection. The [Cloro proposal](https://github.com/Canonry/canonry/pull/1544) is the market-only case. It requires the server adapter and a host-configured connection. Do not show it as installed by default.

### Agent Readiness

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

1. Open one Simple project and one published Advanced portfolio at desktop, laptop and 390px. Repeat in light and dark themes, with keyboard navigation and at 200% zoom. Check long names, no usable aliases, empty histories, zero, partial, stale, disconnected and failed reads.
2. Trace a headline to the exact saved answer and source. Reproduce the SoHo and Tribeca example. Verify branded and non-brand bases, unknown evidence, no-source answers and the sentiment threshold. Change the market, engine and model, then navigate back during refresh. Check that no figure silently widens scope.
3. Check Activity with GA4 disconnected, select 30 days, drill into a landing page, verify the organic snapshot label and return to the prior report. Confirm setup’s independent approvals and Settings’ save → verify → edit cycle.
4. Change the Social period, compare a source and return to Traffic. Filter Google coverage by reason, sort dates and return from a URL drawer. Confirm the page and filters survive. Change a project’s OpenRouter selection and check another project remains untouched. Confirm SEO accounts expose only the configured label and permitted profile data.
5. For implementation work, follow [web validation](../apps/web/AGENTS.md) and the [testing guide](testing.md). Cover the user-visible failure at its owning layer. Record before and after views and any missing contract or permission in the review handoff.

## Reference trail

The images here show Canonry with synthetic data. The linked Mobbin screens are visual references. Product behavior follows Canonry’s contracts.

| Area | Mobbin screens | Pattern |
| --- | --- | --- |
| Overview | [Vercel](https://mobbin.com/screens/f58e584d-9481-4125-961f-b08bde53529b?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Plausible Analytics](https://mobbin.com/screens/8a9141d6-6574-4e69-a33c-94de8a2cfe14?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Comparative charts above a compact project list |
| Setup | [Hex](https://mobbin.com/screens/f56ff049-a43c-4677-96b5-aa66f67c918d?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Google Analytics](https://mobbin.com/screens/3b2c3fa0-77f0-4a17-b436-c067b64d65d2?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Persistent checklist beside the current step |
| Settings | [Attio](https://mobbin.com/screens/822de670-3309-47d2-b073-e5c16e206cf0?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Unity](https://mobbin.com/screens/3d74ff45-6539-4212-b325-bf646b20d7f7?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Searchable index with one active editor |
| AI Visibility | [Profound](https://mobbin.com/screens/f9423573-e4eb-4e70-8968-f545da183ce5?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Google Analytics](https://mobbin.com/screens/26d6ce62-0e61-46bf-9f66-a65de078bdc7?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Date and scope controls close to evidence |
| Queries | [Profound](https://mobbin.com/screens/cde9dfaf-83f3-468f-b648-39611ee31552?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Peec AI](https://mobbin.com/screens/15734935-9397-471b-a06e-6e9831c59d44?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Topic groups and dated per-query answers |
| Portfolio | [Profound](https://mobbin.com/screens/98b82305-3239-4d52-b0c9-0e7f701dc127?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Amplitude](https://mobbin.com/screens/ce852310-58d5-4fdf-ae2c-804a1009e8ab?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Explicit scope and breakdown controls |
| Activity | [Framer](https://mobbin.com/screens/34a4dd8b-c51c-42cc-bd47-223cf9afe9ef?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [AirOps](https://mobbin.com/screens/2b2b296e-4d66-4525-b346-5964d0f04f5f?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | One time series and searchable detail |
| Social | [Later](https://mobbin.com/screens/fd51fa4e-8aef-48c0-ab92-21a0436f41d7?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Mixpanel](https://mobbin.com/screens/be8e9b1f-bcee-401a-b949-f06eb73f0678?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Stacked daily sessions and interactive series controls |
| Search engines | [AirOps](https://mobbin.com/screens/2b2b296e-4d66-4525-b346-5964d0f04f5f?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) · [Semrush](https://mobbin.com/screens/c2ea4534-58e7-49c8-8405-eb3ddf3e9a4d?utm_source=codex&utm_medium=ai-assistant&utm_source_platform=mcp) | Task-specific tabs, compact filtering and sortable results |
