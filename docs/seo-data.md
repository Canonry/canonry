# SEO data

Phase one adds stored keyword metrics, ranked keywords and domain intelligence through a provider-neutral adapter contract. DataForSEO Labs is the first adapter. Market rankings add the project's Google position for its tracked queries, searched from each market's location (DataForSEO's live Google results). Refresh runs on request or on a project schedule; this does not add Lighthouse, performance audits or a crawler.

## Host configuration

Credentials and financial policy live in the host config file and reload when it changes. A temporary read or validation failure pauses dispatch without cancelling queued refreshes. Neither credentials nor financial policy appears in customer API, CLI, MCP, browser or Aero responses: a refusal names which limit refused it (the per-run cap, the account's daily or monthly budget, or the project's monthly budget) and when a budget resets, never an amount or a config key. Hosted administrators cannot change this policy.

```yaml
seo:
  enabled: true
  fundingMode: hosted # self-hosted also uses host-local policy
  connections:
    search:
      provider: dataforseo
      label: Search data
      enabled: true
      login: your-api-login
      password: your-api-password
  policy:
    maxRunCostMicros: 250000
    accountDailyLimitMicros: 2000000
    accountMonthlyLimitMicros: 10000000
    projectMonthlyLimitMicros: 2000000
```

Amounts are integer microUSD: 1,000,000 equals one US dollar. These are example host limits, not pricing promises. They apply to what the provider has charged, so a limit can be passed by the one request that reaches it (see "Execution and recovery"). Connections using the same funding account share one ledger.

The dashboard and Aero name a source by its connection `label`, never by the vendor behind it. Provider ids and vendor dataset prefixes stay in API, CLI and MCP provenance for operators; choose the label you want clients to read.

The SEO tab and Aero call the datasets Searches you rank for (`ranked-keywords`), Search demand (`keyword-metrics`), Domain comparison (`domain-intelligence`), Market rankings (`market-rankings`), Organic competitors (`competitor-discovery`) and Search gaps (`keyword-gaps`). A term people type into Google is a search there, never a keyword, so it does not read as one of the project's tracked queries. Wire names stay as they are.

## Profile and refresh

Read `canonry seo context <project> --format json` for connection IDs and supported scopes. Save an explicit locale and target:

```json
{
  "name": "US organic search",
  "connectionId": "search",
  "capabilities": ["keyword-metrics", "domain-intelligence", "ranked-keywords"],
  "targets": [{"kind": "domain", "value": "example.com", "includeSubdomains": true}],
  "keywords": ["example category"],
  "locationCode": 2840,
  "languageCode": "en",
  "limit": 100,
  "scope": {"kind": "project"}
}
```

```bash
canonry seo profile set example us-organic --file seo-profile.json --format json
canonry seo refresh-intent example us-organic --format json
canonry seo sync example --intent-token '<returned token>' --idempotency-key '<unique key>' --format json
canonry seo run show example '<run id>' --format json
canonry seo overview example --profile-id us-organic --format json
canonry seo ranked-keywords example --profile-id us-organic --run-id '<evidence run id>' --limit 50 --offset 0 --format json
```

Reuse the same intent and key when retrying a submission. Each intent admits at most one refresh, even when retried with a different key. Changed identity conflicts. An expired intent cannot start a new job; an accepted exact replay returns its saved receipt. Deleted history cannot make an accepted intent reusable. Profile edits and evidence reads never start provider work.

The `seo` MCP toolkit mirrors the CLI through the public API. Use `canonry_help` with intent `seo`. A narrow `seo.run` grant refreshes and cancels; `seo.write` manages profiles. Neither grants general writes. Read-only credentials can inspect data and prepare a local intent but cannot submit it.

## Scheduled refresh

A `seo-sync` schedule refreshes every saved profile of the project on its own cadence. Each refresh is stored, so keyword metrics, ranked keywords and domain intelligence build a history, one snapshot per refresh. Monthly suits most projects: provider volumes update monthly and ranking snapshots are often weeks old.

```bash
canonry schedule set example --kind seo-sync --cron '0 7 2 * *' --timezone UTC --format json
canonry schedule show example --kind seo-sync --format json
canonry schedule disable example --kind seo-sync
```

The schedule is the standing approval for that paid work, so creating, changing or enabling one requires `seo.run` and, for a signed-in person, an administrator account. Disabling or removing one needs only ordinary write access. It needs at least one saved profile.

Each firing admits one refresh per profile under the same host policy as a manual refresh, with an idempotency key built from the schedule, the firing minute and the profile, so a repeated firing returns the earlier receipt instead of paying twice. A firing is skipped while a `seo-sync` run for the project is queued or running. A profile that cannot be admitted (policy limit, stale Advanced scope, source not configured) leaves a failed `seo-sync` run with the reason; `canonry runs <project> --kind seo-sync` shows it. Profile edits apply from the next firing.

### Alerts

The `seo.data.recent-refresh` doctor check watches an enabled `seo-sync` schedule. It is part of the six-hourly health pass, so a new warning reaches `health.degraded` like any other data check. Both findings are warnings and never urgent:

- `seo.data.refresh-failed` or `seo.data.refresh-partial`: the refreshes of the latest firing did not all complete. The summary gives each one's reason: the stored reason for a profile the firing could not start, or what the refresh's requests reported. A completed refresh of the same profile afterwards, including a manual retry, clears that profile's failure; a refresh of another profile does not.
- `seo.data.overdue`: no refresh completed within two days of the firing that was due after the last completed refresh (or after the schedule was last enabled). A refresh that has not finished is named, because scheduled firings wait for it.

A schedule the scheduler cannot run warns `seo.data.schedule-invalid`: a cron no time matches, which Canonry now refuses to save but an older version may have saved (for example one for February 31), or a calendar with no future date. A project without an enabled `seo-sync` schedule is skipped. Time a schedule spends disabled never counts: once it is turned on, its first firing gets a full cycle and the firings from before the pause are ignored.

```bash
canonry doctor --project example --check seo.data.recent-refresh --format json
```

## Scope and metrics

Simple projects use project scope. Advanced profiles pin `expectedPlanRevision` and a project, group, market or Property key from the context response. The server freezes that plan lineage, rejects stale revisions and never widens a path Property into a domain. Scope selection does not invent targets or keywords.

DataForSEO domain intelligence requires a domain with subdomains included. Exact-host ranked keywords and keyword-only profiles for path/entity Properties are separate supported cases.

Overview metrics describe the first target in the profile. They do not sum overlapping targets or competitors. Rows preserve provider, dataset, engine, locale, collection date and available source date. Null means unavailable; zero remains zero. Page totals count stored rows, not the entire keyword universe.

Search volume, difficulty, CPC and traffic are vendor estimates. CPC and estimated traffic value are SEO research metrics; their currency is unrelated to execution costs. Search Console observations, analytics and AI citation and mention coverage retain their own metrics and denominators.

## Market rankings

Market rankings report where the project's site ranks on Google for its own tracked non-brand queries, the same queries AI visibility measures, with each query searched from its market's location. They never use a separate keyword list, so a market's rankings and its AI answers describe the same queries.

```json
{
  "name": "Market rankings",
  "connectionId": "search",
  "capabilities": ["market-rankings"],
  "targets": [{"kind": "domain", "value": "example.com", "includeSubdomains": true}],
  "keywords": [],
  "locationCode": 2840,
  "languageCode": "en",
  "limit": 100,
  "scope": {"kind": "project", "expectedPlanRevision": 12},
  "rankings": {
    "locations": [
      {"key": "north-metro", "locationCode": 200623, "label": "Dallas-Ft. Worth, TX"},
      {"key": "south-metro", "locationCode": 200618, "label": "Houston, TX"}
    ],
    "depth": 50,
    "device": "mobile",
    "searchText": "query-without-market-region"
  }
}
```

- **Markets.** Advanced projects use the plan's markets in the selected project, group or market scope; a plan without markets is one project-wide market. Simple projects use their configured locations, or one project-wide market when they have none. Property scope does not support market rankings.
- **Locations.** `locations[].key` names an Advanced market or one of its groups: a market searches from the first match among itself, its group and that group's parents, so one entry per metro covers every market under it. Simple projects key locations by location label. Only the project-wide market falls back to the profile's `locationCode`. Every other market must resolve a location, or the profile is refused with the markets that lack one. Location codes come from the provider's location list (DataForSEO: metro areas, cities and neighborhoods).
- **Search text.** `query` searches each tracked query as written. `query-without-market-region` drops a trailing ", <region>" that repeats the market label's region (the part after its last comma), so "best apartments in Dallas, Dallas-Fort Worth" in the market "Dallas, Dallas-Fort Worth" is searched as "best apartments in Dallas". Every row keeps the tracked `queryText` beside the `searchText` actually searched.
- **Searches.** One refresh runs one search per distinct search text and location, at most 1,000; markets sharing a search reuse its result. Each search checks `depth` organic results (10 to 100, in steps of 10; 10 to 30 for a [cloro connection](#cloro-for-market-rankings)) on the chosen `device`. DataForSEO charges for each page of 10 results, for its check for poisoned results (which it runs by default since December 21, 2026, and Canonry keeps on) and extra for some search operators such as `site:`; Canonry records what it charges and keeps no price list (see "Execution and recovery").
- **Competitors.** Each row lists the competitors tracked for its query in its market that appear in the checked results, at their best organic position: the project's competitors, plus, in an Advanced plan, those pinned to the groups whose Properties ask the query, the same competitors its AI answers are scored against. A pin never appears in another market's row, even when two markets share one search. No tracked competitor is dropped.
- **Profile rules.** Market rankings sit in their own profile with exactly one Target, which must be one of the project's own domains, and no keywords. Tracked competitors (up to 20) are looked for in the same results.

```bash
canonry seo market-summary example --profile-id market-rankings --format json
canonry seo market-summary example --profile-id market-rankings --region north-metro --format json
canonry seo market-rankings example --profile-id market-rankings --outcome needs-work --sort=rank --format json
canonry seo market-rankings example --profile-id market-rankings --region north-metro --search "pet friendly" --limit 100 --format json
```

Every search the refresh planned has a row in each market it answers, and `searchStatus` says how the search ended:

- `completed`: `depth` is the requested depth. `rankOrganic` is the best organic position of the Target within it; null means the site was not in the checked results.
- `partial`: the source could not retrieve some results pages and returned the rest, charging only for those. The rows keep them, and `depth` is the deepest organic position they reached, so an unranked site reads "Not in top 30" (partly checked) rather than claiming the requested 50.
- `failed`: the search returned no usable results, so the rows have no rank, `depth` 0 and no `provenance`. The dashboard shows "Failed" and the CLI "Search failed". Refresh history names each failed search by its search text and location.
- `cancelled`: the search never ran because the refresh stopped first (cancelled, a spending limit, or the source became unavailable). The dashboard and the CLI show "Not searched".

A search that Google itself answered with an error is sent once more at the end of the refresh, after every other search, under the same spending limits. Its row then shows how the retry ended, and Refresh history marks it "retried once". A retry is never retried, other failures are not retried, and a retry that would pass a spending limit is skipped; the next refresh searches every failed search again. `regionKey` and `regionLabel` name the market's top-level group. Rows read in region, market and search-text order.

### Reading the results by outcome

The list read also says where each query landed (`outcome`) and whether a tracked rival ranks ahead of the site (`rivalAhead`):

| Outcome | Meaning |
|---|---|
| `page-1` | Google rank 1 to 10 |
| `ranks-11-20` | Rank 11 to 20, the closest to page 1 |
| `ranks-21-plus` | Rank 21 or deeper within the checked results |
| `not-ranked` | A completed search, and the site is not in the requested depth |
| `partly-checked` | A partial search that did not reach the site: ranks past its `depth` were never checked, so it never counts as not ranked |
| `failed` | The search returned no usable results |
| `cancelled` | The search never ran |

A rank found in a partial search stands. `rivalAhead` is true when a tracked competitor ranks above the site, or ranks while the site is not in the checked results. `needs-work` is the filter for ranks 11 and deeper, not ranked and partly checked: everything off page 1 that came back.

`canonry seo market-summary` (`GET /projects/:name/seo/market-rankings/summary`, MCP `canonry_seo_market_summary`) counts the rows by outcome. The outcome counts add up to `queries`; `needsWork` and `rivalAhead` overlap them. With no region or market it adds one group per region (a market without a region stands alone); with `--region` one group per market; with `--market` none. Groups come in needs-work order: most ranks 11-20, then most ranks 21 and deeper, then name. `regionLabel` and `marketLabel` name the selected region and market, and `depth` is the depth each search asked for.

`canonry seo market-rankings` (`GET /projects/:name/seo/market-rankings`, MCP `canonry_seo_market_rankings`) returns the rows. `--market` and `--region` narrow them (both apply when given), `--outcome` takes one outcome, `needs-work` or `rival-ahead`, and `--search` (`q`) matches the query, the searched text or the market label, ignoring case. `--sort` orders them: `market` (the default) by region, market and searched text; `rank` best first, then partly checked rows, then rows not in the results with the strongest rival first, then searches with no result; `-rank` rows not in the results first, then partly checked rows, then the worst rank; `query` and `-query` by query text. Write a dash-led order as `--sort=-rank`.

### Dashboard

SEO opens on Overview for the selected profile. Domain intelligence starts with
searches in Google's top 10 when that metric has enough readings. Ranked
searches and estimated organic traffic are also selectable. Market rankings
charts the number of tracked non-brand query and market pairs on page one.
Profiles with saved ranked-keyword results can chart the organic position of
one search across refreshes. Choose another saved search from the chart. Pick a
30-, 90- or 180-day range, ending on the latest observation. A gap marks an
unavailable reading, and one reading has no change to report. Latest rankings
opens the saved breakdown. If ranking readings are unavailable, search demand
uses the source's saved calendar-month estimates for a selected search.

The refresh toolbar shows progress, the last saved data and the next scheduled
refresh. Refresh history opens the saved jobs, with details and cancellation
where available. Links from project Activity or a completion notification open
the exact refresh. View saved data opens that refresh's evidence.

```bash
canonry seo trends example --profile-id us-organic --days 90 --format json
canonry seo trends example --profile-id us-organic --keyword "solar installer" --format json
```

The stored read is `GET /projects/:name/seo/trends` and MCP
`canonry_seo_trends`. Observations share the measurement scope, primary target,
and relevant source settings. Renaming a profile preserves comparable history.
Market observations also share the query and market basket and search settings.
A trend change compares the first and latest reported value in the range.
For ranked-keyword trends, omitting `keyword` picks a saved search with the most
usable readings. A missing position means the refresh's saved sample did not
supply a rank for that search. Estimated organic traffic is the provider's
estimate. Search Engines and site analytics report their own measured performance.

The Market rankings view shows Google rank counts with a caption naming the queries they leave out (partly checked, failed, not searched), followed by regions or markets five at a time and queries ten at a time. The queries open on Needs work, closest to page 1 first. Show picks another outcome, Find a query searches, and the Query and Google rank headers re-sort. The URL preserves the scope and filters (`seoRegion`, `seoMarket`, `seoShow`, `seoQ`, `seoSort`). Each row's Details shows the ranking page, the searched text and location, the position on the page, the tracked competitors and the source. Market-rankings profiles are set up through the API, CLI or MCP. The web editor keeps their search settings when editing other fields.

A refresh runs its searches one at a time, so a large one takes a while. Restarting the server mid-search loses that search's result and its charge, so the refresh stops there with what it has (see "Execution and recovery"); avoid restarts while a market-rankings refresh runs.

### cloro for market rankings

[cloro](https://cloro.com/serp-api/organic-results/) is an opt-in second source for market rankings only. Add it as its own connection and point the market-rankings profile at it; the other datasets keep their DataForSEO connection.

```yaml
seo:
  connections:
    rankings:
      provider: cloro
      label: Search rankings
      enabled: true
      apiKey: your-cloro-api-key
      creditMicros: 800 # what one cloro credit costs you; $30 for 37,500 credits is 800
```

- **Locations.** A country location code (2840 for the United States: 2000 plus the ISO country number) searches the whole country, so the project-wide market works with a country code. Every other location must use Google's canonical name as its `label`, such as `Dallas,Texas,United States`, with its Google geotarget id as `locationCode`. cloro targets the search by that name, and the last part gives the country. Before any paid call, the adapter checks only the form of the label: two or more comma-separated parts, and the last part is a known country. It cannot check that the name is canonical or that it agrees with `locationCode`, because a quote makes no network call and Canonry has no geotarget table. A misspelled name with a real code, such as `Dalllas,Texas,United States` with 1026339, passes this check, and cloro targets the search by the name, not by the code.
- **Depth and device.** Each search asks for `depth / 10` results pages on `desktop` or `mobile`. The depth is 10, 20 or 30. Since 16 December 2026 cloro refuses a Google search past result 30, because Google asks for sign-in on results page 4 and later, so Canonry refuses a cloro profile with a deeper depth when it is saved or quoted, and the error names the limit. Positions count organic results across pages. cloro gives the organic position only, so the absolute rank is empty.
- **Run time.** A sync cloro search can take up to 6 minutes. The refresh waits up to 13 minutes for one cloro search (the search, one round of redirect lookups and the waits before retries), not the 90 seconds it gives DataForSEO, so it does not abort a search that cloro still finishes and charges.
- **Credits and refresh limits.** cloro bills in credits: 3 for the first page and 2 for each further page (depth 10 is 3 credits, depth 30 is 7). Since 2026-12-18 a sync search has no surcharge. A successful redirect lookup costs 0.1 credits and a failed one nothing. Canonry does not predict the cost. It records each search and each lookup at the `X-Credits-Charged` that cloro reports times `creditMicros`, rounded up to whole microUSD, and the host limits count that amount. A refused request (any status other than 200) costs nothing. A redirect lookup whose charge never arrives counts as the 0.1 credits a lookup costs. When cloro's answer to a search is lost or names no charge, the rest of the refresh limit counts as spent and the refresh stops (see "Execution and recovery").
- **Results.** A completed search checked the requested depth. When a requested results page is missing, or a position is missing from the results, the row is partial and its depth is the last position before that gap, so a site that is not in those results is not a miss in the requested depth. On mobile, Google hides most result links behind its own redirect; the site then comes from the address Google displays. A result that shows no address is looked up through `/v1/monitor/google/goto` to name its site, and so is the site's own best result when it is a redirect, for its page address. The lookups run together, and each successful one costs 0.1 credits. A result whose site stays unknown ends the checked depth, because the site can own it. A failed lookup for the site's page leaves the address empty and does not fail the search. A rank past the checked depth is kept, but no rival lead or gap is shown from it, because unchecked results could change the order. Rivals keep their domain only. A search with no organic result, none that names its site, or a position that appears twice fails and keeps its charge. A paid answer whose body cannot be read keeps its request ID and charge. cloro retries Google errors itself, so a failed cloro search is not sent again in the same refresh.

## Aero analysis

Aero can prioritize keyword and ranking opportunities from saved evidence with the
[SEO analysis playbook](../skills/aero/references/seo-analysis.md).
It recommends page inspections, content research, or missing-data checks with supporting evidence and scope limits.
Priorities are qualitative recommendations, not opportunity scores or traffic forecasts.
Aero cannot edit SEO profiles, start paid SEO refreshes or schedule them.

## Execution and recovery

Admission checks every request before any is sent and refuses a refresh when an account or project budget is already used up. Canonry keeps no provider prices and does not predict a refresh's cost. Each account sends one paid request at a time, and before each one the spending recorded so far must be below the refresh limit (`maxRunCostMicros`) and every budget. When a limit is reached, the refresh keeps what it collected and cancels the rest. A limit can therefore be passed by one request, never by more. A refresh that a limit stops before it collects anything is `failed`, and its unsent requests store the reason. Durable tasks record submission before HTTP work. Exact retries do not dispatch again. Partial results, failed tasks, cancellation and unknown outcomes remain distinct. A refresh keeps previous completed or partial evidence visible.

Only documented rejection permits retry, with one exception: a market-rankings search that failed because the search engine returned an error, with a known charge, gets one new attempt at the end of its refresh (see "Market rankings"). Every charge the provider reports is recorded in full, whatever its size, and pauses nothing. When a paid request ends without a reported charge (a lost answer, a restart mid-request, a missing cost), Canonry counts the rest of that refresh's limit as spent, so its total is never too low, and that refresh stops; other refreshes continue while their budgets have room. The server log records `seo.charge.unreported`. A host operator can enter the verified charge later with `canonry seo operator reconcile`, which corrects the totals; nothing waits for it. If a received result cannot be saved temporarily, the runtime retains it and retries persistence without another provider call. Versions before 7.205.5 paused an account on an unexpected charge; the first start on 7.205.5 settles those tasks the same way and drops old reservations. Restart recovery does not resubmit accepted work. Deleting project or run history does not erase recorded spending.

Operator receipt endpoints require a direct bearer key ID listed in host-only `CANONRY_OPERATOR_KEY_IDS`. Reconciliation also requires `seo.run`. Customer roles, wildcard scope alone, browser sessions, delegated tokens and project keys cannot grant operator authority. Operator tools are excluded from Aero; ordinary audit events contain safe identifiers only.

The SEO surface does not synthesize visibility share, rank movement, backlink coverage or SERP-feature opportunity scores. Those require their own data and comparable snapshots; market rankings store each refresh so rank movement can be compared later. Existing Search Console, backlinks and Agent Readiness surfaces remain the sources for their current metrics.

## Organic search competitors and gaps

`competitor-discovery` finds domains that share organic ranking searches with each explicit Target. `keyword-gaps` compares each Target against one to five explicit `competitors`. Both are Google Labs database research at the profile's location and language, not live market rankings. Saving a profile never discovers competitors, starts a refresh or expands the tracked competitor list.

```json
{
  "name": "US search competitors",
  "connectionId": "search",
  "capabilities": ["competitor-discovery", "keyword-gaps"],
  "targets": [{"kind": "domain", "value": "example.com", "includeSubdomains": true}],
  "competitors": [{"kind": "domain", "value": "competitor.com", "includeSubdomains": true}],
  "keywords": [],
  "locationCode": 2840,
  "languageCode": "en",
  "limit": 100,
  "scope": {"kind": "project"}
}
```

The provider cannot constrain these endpoints to exact hosts or Property footprints. Both Simple and Advanced projects support whole-domain research in project scope. For Advanced projects, include the current `expectedPlanRevision` in `scope`. Property, group and market selections show recovery guidance to select project scope; they never silently broaden a footprint. Each stored row retains its Target and source locale; the run retains its selected profile and frozen plan context.

A discovery task returns bounded competitor rows with shared-search counts, average position, organic search count and estimated traffic where supplied. Gap refreshes run two tasks for each Target/competitor pair: shared searches and searches missing from the Target's provider database results. Both count against the existing host and project limits. Comparison domains, location, language, row limit and capability are part of execution identity. Adding a competitor changes the profile revision and invalidates an unaccepted refresh intent.

The saved gap rows distinguish:

- `shared`: both domains rank and the Target is level or ahead.
- `outranked`: both domains rank and the competitor is ahead.
- `missing`: the competitor ranks and the provider database supplies no Target rank. This does not prove absence from all Google results.

The `kind=shared` read filter includes both `shared` and `outranked` rows. `missing` and `outranked` filters select that exact kind. A signed `rankGap` is Target position minus competitor position: positive means the competitor is ahead; it is null when the Target has no observed rank. Filtering precedes pagination. List totals count saved rows, not every ranking search in the provider's database. No competitive percentage pools branded and non-brand searches.

```bash
canonry seo competitors example --profile-id us-search-competitors --format json
canonry seo keyword-gaps example --profile-id us-search-competitors --kind missing --format json
```

The matching stored GETs are `/projects/:name/seo/competitors` and `/projects/:name/seo/keyword-gaps`; both accept `profileId`, `runId`, `limit`, `offset` and `sort`, and gaps also accepts `kind`. Sorting applies to the full saved result after filtering and before pagination. Prefix a sort key with `-` for descending; missing metrics stay last in either direction. Omit `sort` to retain stored order. Competitors supports `domain`, `shared`, `position` and `traffic`; gaps supports `keyword`, `kind`, `target-rank`, `competitor-rank`, `rank-gap` and `volume`. These reads and their CLI/MCP equivalents never dispatch provider work. The prior completed or partial refresh remains available during new work, and older tasks without competitive datasets return empty arrays.

Tracked-query market rankings remain a separate instrument. Each row now exposes `topCompetitor`, the best tracked rival, and a nullable signed `rankGap` from the same results page. Missing, partial, failed and unsearched states retain their existing meaning; no numeric gap is invented without both positions.
