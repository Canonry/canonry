# Canonry dashboard build guide

**This guide describes the v8 dashboard.** Every report has the same order: a title, one bar of scope controls, a strip of figures, the chart of the picked figure and the lists below it. Setup shows its steps, and settings are rows that open in place. One navigation system and one set of controls serve them all. Shipping behavior follows [PRODUCT.md](../PRODUCT.md), [DESIGN.md](../DESIGN.md) and the [web implementation rules](../apps/web/AGENTS.md).

The pictures under `images/dashboard-patterns/` are the prototypes and early builds this layout grew from, with fictional data. They explain decisions. Where a picture differs from the text, the text and the running [demo](public-demo.md) are right.

[Ask Aero](aero-chat-design.md) opens from the top bar. Keep the report and its applied scope available beside chat when there is room. The [SEO and Agent Readiness patterns](#seo-and-agent-readiness) cover saved evidence and the path from a finding to a fix.

For the decision history, screen comparison and review walkthrough, see [Review the v8 redesign](#review-the-v8-redesign).

## Report composition

Open AI Visibility in the [demo](public-demo.md) for the pattern in full: Summit Roofing for a Simple project, Harbor Resorts for an Advanced one.

[Searchable’s visibility report](https://mobbin.com/screens/aa3e3963-b2b1-46cf-96db-ffdff919f4f6?utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp) gave the reading order from scope to trend to rankings, and the [share of voice example](https://mobbin.com/screens/16f5f1cc-a0a4-4a6e-bd6d-b52381eb2b44?utm_source=chatgpt&utm_medium=ai-assistant&utm_source_platform=mcp) the compact comparison. Geist supplies type and control sizes. Carry over the decision and the interaction while keeping Canonry’s own definitions.

1. Put the page's name first, then one line with the site, the source and the date. The scope controls follow in one row, with the period at its end. Give the operator a single primary action when needed.
2. Lead with the figures. Two to five stand in one strip across the page ([TrendCard](../apps/web/src/components/shared/TrendCard.tsx), `variant="v8"`), each with its base and its change, and the date of the comparison at the strip's end. Picking a figure draws it in the chart below. Nothing frames them. In a wide window a [ranked list](../apps/web/src/components/shared/RankedList.tsx) of brands, engines or companies stands beside the chart when it explains the same selection. Omit it if it adds no information. Keep the first rows of evidence in reach at laptop height.
3. Give each evidence table a clear row unit. Keep search and sort local. Open the selected record in context. A report with a question of its own, such as Competitors, is a page of its own.
4. Consolidate repeated controls and status text. In AI Visibility, the report class replaces separate class controls for each breakdown. Settings and query authoring remain separate destinations. Keep monitoring and management distinct.
5. Start the title, the figures, the chart and the tables at one left edge. Name each line at its end, or below the chart on a phone. A chart whose lines can be hidden has its legend below the plot. Keep the report width stable when searching or paging through evidence. Show a placeholder while a new selection loads. A pending comparison must never briefly show rankings for another scope.

Only client embeds and the fallbacks for older saved results still draw the framed report ([ReportFrame](../apps/web/src/components/shared/ReportFrame.tsx)).

### Report changes and freshness

| Current view | Event | Coverage and identity | Result |
| --- | --- | --- | --- |
| Report | Class or scope changes | URL and server selection agree | Update the report and reset mismatched paging and answer selection |
| Summary | Picking a figure or a brand | Same selected check and class | Presentation only. Keep the same denominator and query results |
| Advanced check | A link pins a revision or a check | URL includes it | Show that check with its own date and measure every list on it |
| Advanced check | Comparison arrives | Run, group or all markets, revision, filters and class still match | Show **Brands** beside the chart, with **AI engines** as the other view of the list. Say when no brand was recorded |
| Advanced check | Unsupported scope, partial identity or late response | Property, market intersection, incompatible filter or different check | Use the selected report’s engine coverage. Never borrow the whole portfolio |
| Evidence | Search, sort or open an answer | Same report identity | Change only the table or reader. Restore focus on close |

These are read-only views. Use the SDK selection key for in-flight reads and ignore stale results. Refreshing a check must keep its identity distinct from previous checks. No write or new measurement follows a view change.

## Choose a structure by the operator’s task

| What the operator needs | First screenful | How to go deeper | Reference |
| --- | --- | --- | --- |
| Decide which project needs attention | One card or row per project, the biggest drop first | Open the project from its latest check | [Overview](images/dashboard-patterns/overview.webp) |
| Investigate a change | Project, scope, population, dated comparison and trend | Region → property → query → saved answer | [Portfolio](images/dashboard-patterns/portfolio.webp) · [Simple](images/dashboard-patterns/simple.webp) |
| Find a tracked query | Search and grouping above the list | Query → model and date → answer and sources | [Queries](images/dashboard-patterns/queries.webp) · [History](images/dashboard-patterns/history.webp) |
| Understand traffic | Source status, period and one primary series | Channel → landing page → acquisition | [Activity](images/dashboard-patterns/activity.webp) |
| Compare social referrals | Daily sessions and platform mix | Platform → source → attributed landing pages | [Social](images/dashboard-patterns/social.webp) |
| Find a search result or indexing issue | One active report, its figures and one row per query or page | Filter → sort → inspect URL | [Search Console](images/dashboard-patterns/search-console.webp) |
| Decide what to do next | One next step from AI answers, Google and the site scan | Pick a source → open a row → its reason, brief or page | Opportunities |
| Compare search rankings | Site, country, date and current positions | Choose a range of positions, a gap or a competing site | [SEO](images/dashboard-patterns/seo.webp) |
| Prioritize a site fix | Score, pages scanned, things to fix and broken links | Finding → its pages → the page's own audit | [Agent Readiness](images/dashboard-patterns/readiness.webp) |
| Ask about a change | Active report with the current scope by the message box | Send a read-only prompt, inspect the supporting report | [Ask Aero](images/dashboard-patterns/aero.webp) |
| Complete a task with prerequisites | Progress beside the next usable form | Save a step, return to the tracker | [Onboarding](images/dashboard-patterns/onboarding.webp) |
| Configure one of many items | Rows with their current values, connected ones first | Open a row in place, change it, verify | [Settings](images/dashboard-patterns/settings.webp) |

For another screen, write down the operator, the decision they can make, the unit of one row, the effective scope, the time window, the source of each value and the next click. Inventory the existing figures and actions by role. Preserve distinct tasks. Document where duplicate or obsolete controls went. Give the most important dataset the available width. Keep secondary diagnostics behind a named disclosure. A static list or form needs no decorative chart.

## Shared frame and interaction

- **Navigation.** The sidebar holds **Overview** and **Runs**, the project selector and the project's pages, then **Settings**, **Docs** and the account at the bottom. **More reports** opens Opportunities, Conversions, Local presence, Journeys, Backlinks and Change history. Each person can reorder these pages with **Edit menu** in the account menu. Use the [shared project links](../apps/web/src/components/layout/ProjectSidebarLinks.tsx) for permissions, routes and order. The top bar has the breadcrumb, Search and Ask Aero. First-run setup has its own focused header with an exit.
- **Geometry.** The sidebar is 248px wide and the top bar 72px high. The page starts 56px beside the sidebar and 24px below the bar, and grows up to 1840px. Gutters shrink to 28px on a small laptop and 16px on a phone. A list beside a chart is 344px wide. Leave 40–72px between sections, 12–16px within a section and 12px between the controls of a row. Setup is at most 800px wide, in the middle of the window when it has no sidebar. Use the space inside the shell to choose the layout, because Ask Aero can take 400 to 480px of it.
- **Hierarchy.** One page heading, one line below it, one primary action where useful. Use the text presets at 30 for page titles, 18 for sections, 32 to 40 for the leading figures, 15 for names and controls, 14 for facts, 13 for supporting text and 12 minimum for metadata. Align numerical columns with tabular figures. Use the shared controls in [DESIGN.md](../DESIGN.md#controls), 40px high on a page and 32 or 36px inside a form, one-pixel dividers and semantic colors from [geist.css](../apps/web/src/geist.css), [tokens.css](../apps/web/src/tokens.css) and [styles.css](../apps/web/src/styles.css). Check dark, light and system. Do not import prototype styles.
- **Reports.** Put controls above the dataset they change. Keep the toolbar mounted during refresh. A report's chart is about 340px high on desktop, and gives each series a label, a line pattern and its last value. Protect the last enabled series. Provide keyboard readout and a text or table alternative. A line runs through every check that was measured. A check that can't be compared with the one before stays on it, and says why below the date or on hover. Team notes stand below the chart with their dates. Use quiet row separators and the shared disclosures for the rest.
- **Narrow widths.** Collapse the sidebar to a labeled menu. Keep scope and time visible. Figures stand two in a row, long cells move to a second labeled line and the row action stays reachable at the end of the first line. Place sorting above reflowed tables. Keep the query, engine, model and outcome together. Expand an editor in place of its index. Escape closes the top layer and returns focus to its trigger. No page-level horizontal scroll.

## Phone layouts

Below the desktop navigation breakpoint, the menu contains the same authorized project destinations. Keep the current project visible in the top bar. Use the report title for the main heading. Keep project switching within reach and return focus to the opener on Escape. Embedded views retain their allowed navigation.

At 390 px, the scope controls wrap into as many rows as they need, and the period keeps its own place at the end. At 320 px, stack long scope selectors. Tabs that do not fit one line become a menu. A search field takes the whole row. Rows of a table become blocks with the column's name before each value. In the Breakdown, reveal rate bases on row hover and keyboard focus. Show them directly on touch screens.

## Overview

One project, one card, for Simple and Advanced alike. Under the title stand the number of projects, how many of them have AI checks, and the projects whose updates stopped. Show **Add project** only to people who may add one.

- **Charts** shows how each project is doing and which one needs a look. One switch sets what every card counts: **Mentioned**, **Cited**, **Visits** or **Impressions**. The next picks **Non-brand** or **Branded** queries. A card has the project’s name, the day of its latest check, the rate, its change in points and a small line of its last 90 days. The whole card opens the project. Each card compares a project with its own history. Never pool projects.
- **A drop elsewhere gets its own line.** When the picked number held but another query class or signal really fell, name that one under the rate with its own value and change. It never reads as the change of the number above it.
- **Biggest drop first** is the order until someone picks another. The menu also has the biggest gain, lowest, highest and A to Z. A search field appears once there are more than ten projects. The view, the signal, the query type and the order stay as they were left in this browser.
- **Visits only** holds the projects without AI checks, as smaller cards that open Activity. The server refuses a client embed the visits, so there it has no Visits, and such a project stays among the others as **Not measured**.
- **Impressions** is how often Google showed the site, from Search Console. The clicks stand under it with their own change, because more impressions often bring no more clicks. Its 30 days end on the last day with a search, which the card names: Google publishes a day two or three days later and leaves out days without a search. When that day is more than a week ago, there is no change to show and the card says **No newer data**. It compares only with the 30 days before, so a first month shows no change. The part in Google’s AI features stands under the number as **in Google AI**, with its own small line and change. The number already includes it, so never add the two or draw both on one line. Leave the part out until an update has read it, and show 0 when Google reported none. When it ends more than three days before the impressions, name its last day and show no change. Impressions never stand in for visits. A client embed does not have this view either.
- **Table** puts the same projects in rows: Mentioned, Cited, Visits in 30 days and the latest check. A column header sorts. Once a project has Search Console, Impressions in 30 days has a column too, with the part in Google’s AI features under it, and the projects without AI checks stand under **No AI checks**.

Say why a number is missing: **Not measured**, **Not checked**, **Could not load**, “Visits are not connected” or “Visits are not synced yet”. Impressions say the same of Search Console, and “No Search Console data” when it has given no days, never a zero. A measured zero reads 0%. A number that could not load has **Retry** under it. If the list of projects itself cannot be read, say so and offer **Try again**.

Beside “Visits are not connected”, **Connect Google Analytics** opens that project’s setup. Show it to people who may change the project, not in embeds or the public demo. In the table it reads **Connect**. It is its own link beside the card, because the card is a link already. **Connect Search Console** does the same for impressions. Show it to administrators only: nobody else can sign in there.

**Runs** has a row per project in each of three views: **AI checks**, **Agent Readiness** and **Data updates**. The row gives the latest run, its result, the schedule and the next run, and opens in place to show its runs. A project whose latest run failed or stopped early, or whose updates stopped, comes first. The next run that works clears it. The state of the API or the worker shows only when something is wrong with it.

In the sidebar, the project picker keeps its search field fixed while projects scroll.

## AI Visibility and portfolio scope

Use [VisibilityScopePicker](../apps/web/src/components/project/VisibilityScopePicker.tsx) and the [report workspace](../apps/web/src/components/project/VisibilityTrendSection.tsx). One saved sweep is a set of observations across the project. Selecting a region narrows what is displayed. **Run check** still requires an explicit project-wide review.

1. **Simple.** Show the numbers, the trend and the brands beside it, then sentiment, the queries and the topics. Competitors is its own page. Past checks are on Runs. Use the project domain for source matching. One row per query says how many answers mention the project, how many cite it and which brands they name instead. **Lost** and **Gained** list what changed since the check before, over the answers both checks share. An engine that answered only one of the two checks changes neither. A row opens in place and shows every engine’s answer.
2. **Advanced.** Start at Whole site. Show top-level groups first. On entering a parent, expand subgroups and collapse its complete property list. Expand properties at a leaf. Search across properties, groups and linked markets. Reopen at the selected context. Membership can overlap. A market uses explicit assignment edges. A hotel in Paris can be measured for US travellers. Neither the group nor the market name specifies the provider location.
3. **Population.** Honor explicit query-class links. Prefer non-brand for a split basket. Respect branded-only, unclassified and unsplit data. Keep branded, non-brand and unknown separate. One row above the numbers holds the scope, the place, the market, **Non-brand** or **Branded**, the engine and, at its end, the period. **Unclassified** joins only when the plan has such queries. Re-selecting the current class leaves the saved answer open. Changing class clears that answer and keeps the other filters. The class travels with each visible and accessible figure. At the end of the numbers, name the check they are compared with and link to the queries lost and gained since.
4. **Breakdown.** Groups, Properties, Markets and Queries share one table, strongest first. Show search on larger lists. Use the server's query count for each scope and retain the bases for both rates. For overlapping groups the row covers the intersection. Omit the full property count and indicate when the link switches groups. Never add up group rates to get a market. Load only the visible market page, pinned to the report's check, revision, class and engine filters. Hide Markets when a market is already selected. Let the reader compare saved answers only across matching contexts.
5. **Evidence.** Lead with **Mentioned**, **Cited**, **Share of voice** and, for more than one Property, **Properties named**. Picking a number draws it. Follow with sentiment and the Breakdown. Use unique eligible properties for outcomes. Keep the five outcome groups exclusive and preserve uncertain evidence. Open the Queries tab and focus the requested answer on deep links. In an embed keep Query evidence open, with the detailed competitor reports expanded below it. Load saved competitor history only where the server supports the selected scope. Keep Project signals folded at the end.
6. **Read the bases.** A missing source list is unmeasured. An unchecked source set and an unattributed mention each stay beside their own metric. Keep a measured zero distinct from an empty or unavailable rate. Never infer source matches from prose or pool populations. When Mentioned leaves Properties out because nobody confirmed their names, say how many above the numbers and link to the names.

**The trend** draws the number that is picked, blue for mentions and teal for citations, with its value at each check. Mentioned and Cited share a scale, so the other one stands beside it as a second line without values, and **Also show** hides it. The values then take the color of the line they read, and move below their point where they would cover another line. Share of voice counts something else and stands alone. The line runs through every measured check. When two neighbours cannot be compared, say why under the date and leave the change out. The team’s notes stand below the chart at their dates, for the whole site only. With a single check, say that the trend starts with the next one.

**Brands and AI engines** stand beside the trend as one list with a switch. Brands ranks the project and its competitors by the number that is picked. Picking one competitor adds its line in gray. A mention credits one brand at most once per answer, and an answer can name several brands. In the Simple example, 14 of 24 answers mention the project (58.3%). Its share of voice is 14 of 34 tracked brand mentions (41.2%). Keep the count with each percentage. Never draw independent mention and citation rates as slices of one whole.

A client embed keeps the older frame around the trend, with both lines at once, the share-of-voice ring and the competitor report expanded below the queries. Change that layout only on purpose: it stands on clients’ sites.

**Competitors.** Its own page, linked from the Brands list. It uses the same colors, names and units as AI Visibility.

1. **The numbers** are Share of voice, Mentioned, Cited and Place, such as “1st of 3 brands”. Picking one of the first three draws it.
2. **The chart** plots the saved checks in order, at most the newest 50, on a scale in percent. The project’s own line keeps its color. Up to three rivals are gray and told apart by the pattern of their line. Names and values stand at the ends of the lines, and below the chart on a phone. A rival’s name is the one saved for it, else the one AI answers use, else its full address, and it is the same on every page.
3. **Three lists.** Tracked compares the competitors that someone chose, with each brand’s change since the check before for the number that is picked. The change is gray, because a rival that moves is neither good news nor bad news by itself. Leave the column out when the two checks do not compare. Also named holds the brands that answers name and nobody tracks. Cited sites holds the pages the answers link to. A row opens in place. Tracking or stopping a competitor is offered only to people who may change the project.
4. **Advanced** follows the group and the query class. For a Property, a market or an earlier check, use the brands saved with that check. Keep whole-domain citations distinct from qualifying Property pages. Never put today’s competitors in their place.
5. **Without a check in the period**, the page keeps the tracked sites.

**Walkthrough.** Meridian Hotels has 24 properties, eight cities, two top-level regions, four subgroups and three buyer markets. Choose United States → Northeast → Meridian SoHo. On Dec 11, the Gemini response to “Boutique hotels in New York” for US travellers names SoHo and links to Tribeca. At the parent group that is one mentioned answer, one cited answer and one of the two properties mentioned. At SoHo the same answer is Mentioned only. At Tribeca it is Cited only. Inspect the [saved answer](images/dashboard-patterns/answer.webp). The target for a hotel is its saved URL rule, even when all hotels share a domain.

### Reading dense evidence on desktop

Keep these views usable at 1280 and 1440 px with navigation open. Keep the default table on the page, with quiet separators and aligned figures. Never constrain long answers to a second scrolling window. A list that is already loaded shows ten rows and then **Show all**. A list the server hands out in parts has pages.

| Analyst task | What stays visible | Drilldown and return |
| --- | --- | --- |
| Compare engines in Simple | Query, how many answers mention and cite the project, what was lost or gained, and the brands named instead | A row opens in place with one line per engine: its last checks, both outcomes and **Read answer**, which opens the answer at the side. |
| Compare engines in Advanced | Query, shared assignment and location once. Each engine retains its own model, results, distinct subject and exceptions. | Load 100 engine results at a time. A query may continue in the next batch. On wide screens read the saved answer alongside the list. Highlight a row only when the saved run, revision, class and engine context still match. Escape or Close returns to the originating control. |
| Find a tracked query | Search the selected scope. Keep the query name, property, applicable market and Edit action visible together. | Use 12 rows for a flat list. Preserve real topic groups in Simple. A hidden assignment outside the selection must never cause a search match. |
| Inspect a report | Keep the row and column widths stable while the evidence opens. | A row opens in place, or beside the report when it holds a whole record. Show SEO evidence across the full table width. Keep the search. |
| Follow traffic | Show the matching count, time zone and loaded-data caveats together. | Page through 100 requests on Server traffic, or 15 events of a single source. Return to the section heading when paging so the filters and column labels remain in sight. |

## Queries and model changes

Keep **Queries** for tracking and **AI Visibility** for interpreting the results. Preserve the Tracked and Research destinations in [DiscoverySection](../apps/web/src/components/project/DiscoverySection.tsx). Keep discovery, editing and publication out of a saved answer. Point to the applicable management view from the report. The example index demonstrates read-only browsing.

- **Find.** One row per query, with search and collapsible topics. Expand the market cell to show the exact property, group and market relationships beneath the row. When no assignments have markets, omit that column and open the same detail from Property. Simple supports one optional topic per query, including an Unassigned fallback. Keep Advanced flat until the plan stores topic membership. Filter class labels and assignments together by property, group or market. Keep overlapping tags, if introduced, independent of query class.
- **Inspect.** Select the query name under **Tracked** to see its history. Keep **Edit** visible to writers. Load four completed or partial checks at a time within the current project, mode, query and scope. Exclude probe runs. Disclose unavailable checks and truncated results in both the list and the answer. Show an excerpt from the matching saved observation. In Advanced, request at most one execution per loaded check, and wait for a narrower filter if several match. Keep full run details and sources behind **View answer**. Keep market, provider location, engine, configured model and served model when available. Show both independent outcomes. Selecting an observation reveals verbatim text and its saved sources. A model is an attribute of an observation. Changing it does not create another query.
- **Compare.** In **View answer → Compare models**, offer strictly earlier observations of the same query, class, engine and requested location. In Advanced also match execution, targets, markets and measured revision. Treat missing or ambiguous context as unpaired. Keep the current answer open when older reads fail. Show a retry beside the affected date. In the [model example](images/dashboard-patterns/models.webp), the same query and market ran on Gemini 2.0 Flash and then 2.5 Flash. Show both saved answers, sources and dates without claiming causation. Stack them on phones. A stable model ID cannot prove a provider made no changes.
- **Check comparability.** Retain Simple’s existing change history and qualified comparisons. Advanced uses the frozen report’s continuity and comparison reasons. Across incompatible snapshots, keep the line and leave out the change, with the reason under the date. Keep a mixed, missing, partial or capped history explicit. Before shipping the illustrated Advanced comparison, confirm the API exposes both matched observations and model identities. A generic discontinuity alone cannot identify which model changed.

**Change history → Compare runs** uses a different level of detail. Offer only chronological pairs with distinct start times. Keep each Advanced query and Property together with its market, query class, engine and requested model. Search and paginate by query group so opposing engine changes stay together. Separate unpaired evidence and plan changes from gains or losses. Simple comparisons summarize across engines. A source the engine could not measure stays distinct from a missing citation.

## Sentiment

Use [SentimentHeadlines](../apps/web/src/components/project/SentimentSection.tsx). Keep the saved period, scope, market, engine and model visible. Use the server’s branded score on Overview. Hide the slot when there is no judged branded metric. Never substitute the compatibility overall field.

The [sentiment example](images/dashboard-patterns/sentiment.webp) has 51 favorable, 9 mixed and 12 unfavorable ratings. **Favorable** is 51 of 72 ratings, about 71%. The Details panel says 72 of 96 eligible answers give an opinion. Several subjects can be rated in one answer. Keep subject counts and distinct answer counts separate. Below 10 ratings show the counts in words (“3 favorable, 1 mixed”) over one fixed-width block per rating, and no percentage: a stretched bar would read as a share. With no ratings draw no bar. Say under the title that this covers queries that name the site, and when it was checked.

For non-brand queries, show mixed and unfavorable counts only, under what branded answers criticize, and nothing when there are none. **View answers** opens the [quoted evidence](images/dashboard-patterns/criticism.webp) with those outcomes selected. Let the operator narrow to a criticized property without losing its market. Preserve existing detail, confidence interval, exclusions, provisional results, management permissions and off, analyzing, empty and retry states. The compact example covers the primary reading path.

## Onboarding

**One column, one box per step.** At `/setup`, keep first run and Add a project in `OnboardingSetupPage`. Resume a saved project via `?project=…` in `ProjectSetupTracker`. The column is at most 800px wide. Let the sidebar follow the project that setup names. A box shows its state, one line on what the step does and its next action. Keep every job mounted so people can cancel a scan without losing a query draft. Restore focus when the current action disappears.

1. **Website** asks for the domain and brand. Put derived names in placeholders. Saving creates the project and opens its tracker. Keep **Open project** available. Saving starts no scan or paid work.
2. **Agent Readiness**, **Google Search Console and Analytics**, **Bing Webmaster Tools** and **AI Visibility** follow in that order and can run independently. The URL’s `track` selects an open panel. Read status and blockers from `GET /projects/{name}/setup`. An untouched track reads **Not started**. Route unpublished plans to the measurement plan.
3. **Google and Bing** each have one button to sign in, with one short line on access below it. The agent prompt, the instance’s own app, a key file and an API key stand behind one more line. When another website here is connected, offer **Use the same Google account**. A connected step folds to its name, **Connected** and **Details**.
4. **AI Visibility** shows one part at a time: AI engine, Queries, First check. Show every engine at once in the order of [setup-engines.ts](../apps/web/src/lib/setup-engines.ts), with one-color logos and the open engine’s form right below. **Connect an AI engine** scrolls there.
5. Give the active panel one primary action. **Run audit scan** approves the main-site crawl with dead-link checks, capped at the smaller of 100 pages and the saved limit. Say the number of pages in one line and the rest in its tooltip. Send that cap, the reviewed main domain and an explicit empty list of additional sites. Keep the project’s normal scan settings unchanged. For AI Visibility, let people save queries before connecting an engine. Review saved queries, effective engines, models, market and location before **Run first check** approves spend. Send the preview token with the request and require a fresh review if the workload changed. Show progress from server totals, confirm cancellation and keep saved work through retry.
6. When setup finishes, **What you can do with Canonry** opens once per browser: the project’s pages on one side, prompts for the person’s own agent on the other. **See what Canonry can do** on the setup page opens it again.
7. Keep a query draft through reload and a visit to Settings. When another editor saves changes, let the operator reconcile before saving. In Advanced, distinguish saved queries from published ones. Show the preview’s queries, assignments and requests separately. Link to the missing engine or assignment step. Preserve working frozen engines and explicit overrides if the default engine is unavailable. Refresh the preview when a temporary hold ends. Warn about possible charges even if a paid engine is on hold.

## Advanced setup

**Put the choice first and the bookkeeping after it.** At `/projects/$projectName/portfolio`, four steps stand in one line: Import, Properties, Queries and Review. Each shows a tick or its number, and beside its name a count such as **8 of 8 assigned** or what it needs, such as **2 to fix**. A step opens as soon as there is something to do in it.

1. **Import** asks for the sitemap and lists its folders with page counts. Ticking a folder is the choice, so its pages arrive included. Keep the URL pattern in a disclosure, and adding by hand as the other way in.
2. **Properties** is one list with its groups as filters. Tick Properties and act from the bar at the bottom: add to a group, leave out, include. Show the names that count as a mention in the row, and edit them there. Mark a name that two Properties share where it stands. An imported name without the brand, such as “Botox”, counts only after someone confirms it, and a new name that includes the brand counts at once. Say so once above the list with one button for all, name it in the row and offer **No names** as a filter.
3. **Queries** are ticked first, then checked for a group, every Property or single ones. Say what the choice adds to each run before **Assign**. One query can also change in its own row.
4. **Review** has one row per step and what each run asks for. The server checks after every saved change, so there is nothing to start. Show a problem in the row of the step that fixes it, with the edit in place, and enable **Publish setup** only for the version that was checked. A warning stands in the same place, but does not hold back publishing. When the draft is the setup that is live, say so and leave **Publish setup** off.

Keep the way on in view. Back and Continue stay at the bottom of the window while a long list scrolls behind them. Ticked rows put the selection bar there instead. While the form in a row is open neither covers it, and the ticks wait.

Never lose what someone typed. Ask before another step or page closes a form with input in it, keep the input when saving fails, and show it together with what someone else saved in the meantime.

Viewers walk the same steps without the controls. On a phone the step line wraps, rows stack into labeled lines and the bar keeps its close button beside the first line.

## Settings

**A row is the setting.** At the admin-only `/settings`, five views stand in one switch: AI engines, Data sources, Agents, Workspace changes and System. The first two list what is connected, then what is not. A row has a name, its present value and an arrow, and opens in place with its form. Only one row is open at a time. Its address is in the link, so another page can open it. Ask before an open form with unsaved input closes.

AI engines stand in setup’s order. Under Data sources, Google and Bing each have a row to sign in, with a choice of project, and a row for the instance’s own app or shared key. **Dashboard password** is under System.

An open connection starts with its status and the projects it affects. The fields, the limits and Save follow. Service health and self-hosting details are under System. A project’s own choice of engines belongs in Project settings.

Reuse the same editor through `ProviderConfigForm` in setup and `ProviderConnectionsSection` in Settings. Save against the displayed revision. Show **Saved, not verified** after saving. Only a successful test of that exact revision earns **Connected**. Disable testing while dirty. Ignore stale results, show failed tests inline and offer retry. A configured browser connection reads **Configured**. Never put credentials in URLs. Identify the OpenRouter destination by its unique project name and retain an explicit selection when saving the connection.

Project settings has the same rows under Project, AI checks, Connections, Schedule and alerts, and Client view. Someone who may only read sees only the views they may open. A link to a setting opens its view and its row, including when it comes from Activity. Save each row on its own. For Agent setup, show one client’s commands and verification step at a time.

**The person's agent can do it too.** Every row has **Copy prompt**, closed or open, for someone who may change settings. The prompt names the install, the project, the Canonry tools and `cnry` commands for that one setting, and has the agent read first and wait for approval before a change. It never holds a key and never asks for one. Where no tool or command exists, as for the settings in Canonry Embed, the open row says so instead. Hosted dashboards leave out the terminal commands. Embeds, the public demo and view-only accounts show none of this.

### Shared accounts and per-project choices

Keep one entry per connection. Choose its editor from the server’s connection kind, selection kind and supported workflows. Never present a gateway itself as a checked engine. Show which project is being edited, the saved choices, shared usage and a route back to project settings. A save at the account level can affect many projects. Show the affected count and any unknown usage before confirmation.

| Connection | Shared Settings | Project choice |
| --- | --- | --- |
| Direct model provider | Credential, verification, defaults and limits | Select the direct engine and any supported override. |
| [OpenRouter](providers/openrouter.md) | [One key and shared limits](images/dashboard-patterns/openrouter.webp) for every route using that connection | From **Choose models** or **Project settings → AI checks**, open the [same model picker](images/dashboard-patterns/model-picker.webp). Search by model or publisher, explicitly select any combination and **Save engines**. |
| Hosted answer service | Account and available workflow profiles | Opt in to the supported profiles. Label each result with its profile and collecting service. |
| [SEO connection](seo-data.md) backed by DataForSEO | Show the configured label, such as [Search data](images/dashboard-patterns/search-data.webp). Credentials never leave the host. An administrator sets accounts and spending limits in Settings → Data sources → Search data. On a hosted install only the people its host listed can, and others see no account or amount there. | The project's SEO page offers the first settings and each update. The settings row names the source, the country and the last update, and links there. |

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

Providers connect in **Project settings → Connections**. An `#analytics` link opens the Google Analytics row and `#search-console` the Search Console row. Overview and Activity link there. Both rows connect through one block, [GoogleConnectionPanel](../apps/web/src/components/project/GoogleConnectionPanel.tsx): the built-in sign-in, the account another website here uses, the instance’s own Google app, or a service account for Analytics. Setup, Settings and the empty reports use the same block, so add another way to sign in there, once for all. Offer it only when it works. [BingConnectionPanel](../apps/web/src/components/project/BingConnectionPanel.tsx) does the same for Bing. Use the provider catalog for field labels, defaults and sync limits. Show actions only to authorized project writers outside public demos and embeds. Keep secrets out of URLs, persistent browser storage and query caches. Name the affected scope and data loss before confirmation. Recheck scope, pin connection revisions for writes and require fresh review on conflict. See [operator instructions](web-analytics.md#dashboard).

Keep requests and visits apart: Server traffic counts requests, Activity counts visits. Distinguish content from infrastructure crawls. On phones keep every figure reachable without a horizontal swipe. Mark partial buckets and unavailable intervals. Open only the intersection of a selected bucket and the report window. Keep measured zeros selectable.

### Social traffic

Give website referrals a dedicated [Social view](images/dashboard-patterns/social.webp) under **Activity**, beside Visitors and Pages. Preserve the report and window across back, reload and project navigation. Reserve a wider social workspace for distinct tasks such as managing posts or monitoring discussions.

Chart social visits by day at once, in columns split by platform. A platform keeps its color in every period and carries it into the list. The names below the chart hide and show a platform. The smallest ones share Other, in gray. Compare volume with conversions in one platform list, and say when a platform has too few visits or no conversions are measured. A row reveals source and medium. Show landing destinations only with matched attribution. In the example Instagram sends the most sessions while Facebook has the highest eligible conversion rate.

Use [ActivitySection](../apps/web/src/components/project/ActivitySection.tsx) and `socialPlatformPerformance` from `/ga/traffic`. The Social channel on Visitors counts GA4 Organic Social and Paid Social after AI exclusions. A platform report can include other GA4 channels attributed to social and creator links. Name both populations. Use the narrower channel series when only legacy data exists. List platforms by visits. Missing conversions are unmeasured. The sample’s totals match because it uses only organic social links.

Social counts visits with GA4. Social arrivals in the site’s logs stay on `cnry traffic events <project> --kind social-referral`. Never add requests or arrivals to GA4 sessions.

## Conversions

Two counts live on this page, so give them two names. **Key events** is Google Analytics' own total, and leads the page. **Conversions** are the events Canonry counts: the configured lead events and the key events that are not a funnel step. The channel table, the search and AI figures and the rail count conversions. The rates follow their counts: **Key events per 100 visits** on top, and **Per 100 visits** beside Conversions in the table. Name the counted events beside the table's dates, with the ignored ones one step deeper.

## Search engines

Keep **AI performance** beside **Performance**, for everyone who can see the project. Apply custom dates to the Google report from its period selector. Clearing table filters preserves the dates. Keep the selector available after an empty range.

Keep Google Search Console and Bing discoverable under the existing Search engines route. Follow [GscSection](../apps/web/src/components/project/GscSection.tsx) and [GscAiPerformance](../apps/web/src/components/project/GscAiPerformance.tsx) for stored data and [GscLiveReport](../apps/web/src/components/project/GscLiveReport.tsx) for explicit live reads. The page opens **one report and one results list at a time**: tabs on desktop, a menu on a phone. A site that is not connected gets one sentence on what it is missing and one button, never the names of our own settings. The connection, the sync and the site picker sit in **Setup** at the end of the page.

Every list shows **one row per thing it is about**. A query that appeared in ten countries, devices and pages is one row with its totals. Open the row, or **By day**, for the parts.

| Report | Landing view | How the operator finds evidence |
| --- | --- | --- |
| [Performance](images/dashboard-patterns/search-console.webp) | Clicks, impressions, click rate and average position over the selected window. A figure switches the chart. Name the covered dates under the title. | **Queries** and **Pages** have one row each. **By day** keeps the date, query and page rows. Find a query or a page, narrow by position, or pick a day from the chart or the Day menu. |
| AI performance | Clicks, impressions and click rate in Google’s AI features over the selected window, with their share of all traffic. Name the covered dates under the title. | Pages first, then countries and devices, one row each. Never manufacture search queries. A failed read says so and never asks Google instead. Only an administrator can go on to a live report, for a social or video account or for traffic an update does not save. Mark it **Live**. |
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

[SEO](../apps/web/src/components/project/SeoDataSection.tsx) answers three questions: where does this site rank, which searches does it miss, and who ranks beside it. Overview opens the page like the front page of a search tool: On Google across the full width, then where the site ranks and what else its results pages show beside two charts, and then short lists of five rows: top searches with the places they moved, best pages, and competitors on Google. What AI answers say about the site belongs to AI Visibility and never appears here; Google's own AI Overview does, as a feature of its results page. Each list links to the report it comes from. Without rankings, the same page shows clicks, monthly volume and difficulty. Leave a list out when its report was never read. Name the site, the country and the date under the title. A failed or partial update keeps the results from before it, with a note.

**The first step belongs on the page.** Without data, say what the page would show and offer the one action that gets it. Ask only what nobody can guess: the country, the language, subdomains. Saving is free. Show the number of searches before the button that starts them. If the install has no search data account, link to the guide. Reports that need more settings stay in the CLI and API.

**Keep technical figures one click away.** Searches and Pages open on a few columns. Clicks, impressions, difficulty, cost per click and what else the results page shows sit behind Columns, and Export CSV holds every column. When all of them are on, the table scrolls inside its frame and the row's name stays in sight.

**Separate the domain's totals from the saved sample.** Overview covers all Google searches the domain ranks for. Searches and Pages hold the saved rows. Tracked covers the project's own non-brand queries, place by place. Gaps compares whole domains. “You don't rank” means the source lists a competitor for that search and not the site. Say when a list holds only part of the rows.

On a phone the views become one menu, the search field takes the whole row, and each table row turns into a card with named values. Keep the view, the period and the filters in the address. An update starts only from an explicit, permitted action, in one panel, which names the country and the number of searches it buys. Before it starts one, it looks for an update that someone else started in the meantime. When no answer comes back, the panel says so and sends the same request again, so nothing is paid twice.

**Switching the source.** The Source menu names each account by its configured label, never by its vendor. A source that this site already has settings for opens them. Another one is offered when it supplies every report the settings ask for, or else for tracked queries alone. Picking one spends nothing: the results on the page stay until the next update. Reports that only another saved source has are listed at the foot of Overview. Never attribute an earlier update to a replacement connection, and never compare results of two sources.

### Opportunities

[Opportunities](../apps/web/src/components/project/OpportunitiesSection.tsx) gathers what to do next from three saved sources: queries where AI answers could cite the site more often, searches just off Google's first page, and Agent Readiness checks that cost points. Up to three cards lead, one from each source that has something. Below them each source keeps a list of its own, plus **Done**. The three measure different things, so never rank them against each other or add their counts.

- **Say only what was counted.** “0 of 15 recent answers cite you” comes from the API, as does the competitor's name. A page is **None matched** and never “none”: only Search Console queries and article pages are checked. A competitor's figure counts answers, like the site's own.
- **A query that names the brand says Branded** and never leads the page.
- **A row opens in place** with the reason, **Mark as done** and **Write a brief**. A brief sends one paid AI request, so only an administrator can start it, on request, and the panel says so first. A query that directories or news sites hold gets the reason and no brief.
- **Done** can be put back. A query that is no longer tracked is listed without its name.
- The page never starts a check, a scan or an update. A source without results is left out, and a list that fails to load says so while the others stay.

### Agent Readiness

**Answer “what should I fix first?” before anything else.** The page has four numbers, one chart and one set of lists. The site and the day of the scan stand under the title, with **Scan again** for people who may start one.

1. **The numbers** are the Score out of 100, Pages scanned with the number found, Things to fix with the number worth a look, and Broken links with the number checked. Pages scanned and pages found are separate quantities. Say so when the scan stopped at its limit.
2. **The chart** is the score at each scan. **Fix these first** stands below it: the five checks that could add the most points to the score, each with what to do, its pages and those points. The API works out the points from a check's share of the score and its average. They are the most it could add, so say “about”. A scan without shares shows **Weakest checks** beside the chart instead. Picking Pages scanned shows the map of the site in its place. The map is for exploring. Each page is also in the Pages list, for keyboards and screen readers.
3. **The lists** are To fix, Worth a look, Fixed, Checks, Pages, Left out of search and Broken links, each with its count and only when it has something to show. They are one menu on a phone. Ten rows show at first, and each list has its own search.
4. **A row opens in place.** A finding says what to do and lists its pages, lowest score first. A check says what to do, links to its findings and names its weakest pages. A page shows how it did on each check and links to the live page. Follow a page from a finding by its exact address in that scan. Two sites can share a path, so never put a nearby path or a newer scan in its place.
5. **A new scan** is set up in a panel at the side: the number of pages, the sites and what else to check. It says that a scan is free and takes a few minutes. Send exactly what was ticked, including an empty list of other sites. The panel is the review, so nothing else asks again.

A linked scan that cannot be found keeps its own state until someone picks another. A scan that stopped early is marked as partial and keeps its results. While a newer scan runs, or after it failed, the last good one stays on the page with a note above it.

### Visual smoke for these reports

Use a Simple project and an Advanced project with several properties in different markets. On SEO, choose a range of positions, open Gaps and then Tracked queries, and confirm each choice’s address and update. Check no refresh is submitted on load. On Opportunities, open a row in each list, mark one as done and put it back. In Agent Readiness, open a check from Fix these first, then open a finding, follow one of its pages, verify its full address, and search the Pages list past the first ten rows. Retry with a partial scan and an unavailable source. At phone width, keyboard navigation must skip hidden table controls. Repeat in light and dark themes.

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
4. Change the Social period, compare a source and return to Visitors. Filter Google coverage by reason, sort dates and return from a URL drawer. Confirm the page and filters survive. Change a project’s OpenRouter selection and check another project remains untouched. Confirm SEO accounts expose only the configured label and permitted profile data.
5. For implementation work, follow [web validation](../apps/web/AGENTS.md) and the [testing guide](testing.md). Cover the user-visible failure at its owning layer. Record before and after views and any missing contract or permission in the review handoff.

## Review the v8 redesign

Start with [PR #1769](https://github.com/Canonry/canonry/pull/1769), which replaces #1729. Record the base and head SHAs. Inspect the entire change against the base, including the API, CLI and MCP changes. Reviewing only the last commit misses the changes to how the dashboard selects and compares evidence.

### How the direction changed

1. Operators had trouble finding a project, explaining a change and knowing where to act. We compared several layouts against the [Mobbin references](#reference-trail). The selected designs were [Home A](images/dashboard-patterns/overview.webp), [AI Visibility A](images/dashboard-patterns/simple.webp), [Onboarding B](images/dashboard-patterns/onboarding.webp) and [Settings B](images/dashboard-patterns/settings.webp).
2. Early builds carried every feature onto the main screen. A four-panel home gave failed jobs as much space as project results. A later activity feed made comparing projects harder. We dropped both. Keep Searchable’s compact controls and typography within Home A’s full-width layout.
3. A read-only walkthrough of 12 projects exposed issues that regularly spaced sample checks hid. Some histories were isolated dots, some projects had no measurement, and a long project picker hid its scroll boundary. Check the actual numbers and discontinuities before judging a chart by its shape.
4. The build then left Home A’s single chart for one card per project, because a shared chart could hold only a few of them. The framed reports, the ring and the settings index gave way to large numbers, one line and rows that open in place. The prototypes below show where the work started, not where it ended.
5. A comparison of every page with its reference brought three things back in December 2026: social visits split by platform, Mentioned and Cited on one chart, and a change for each competitor.

| Approved Home A | An early v8 build |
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
| [Overview](#overview) → Runs | Switch the signal, the query type and the order, reload, and confirm they stayed. Compare a measured zero, a missing value and a project whose drop is in the other query type. Follow a card to AI Visibility and check that the number is the same. On Runs, open a project whose latest run failed. |
| [AI Visibility](#ai-visibility-and-portfolio-scope) → [Queries](#queries-and-model-changes) | Follow one mention and one citation into the saved answer. Verify class, provider, model and location. In Advanced, retain Property, Target, market and revision. Keep queries flat without topics. Compare the Brands list with the Competitors page. Explain any difference in periods or denominators. |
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
