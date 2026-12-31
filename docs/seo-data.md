# SEO data

Phase one adds stored keyword metrics, ranked keywords and domain intelligence through a provider-neutral adapter contract. DataForSEO Labs is the first adapter. Market rankings add the project's Google position for its tracked queries, searched from each market's location (DataForSEO's live Google results). Refresh runs on request or on a project schedule; this does not add Lighthouse, performance audits or a crawler.

## Add an account

On an install you run yourself, an administrator (on a hosted one, [someone the host listed](#who-may-edit-on-a-hosted-install)) adds accounts in **Settings → Data sources → Search data**: the provider, a name, its login or key, and four spending limits. The same settings are open to the CLI and the API with the install's full-access key; a project key or a key with only `settings.write` is refused:

```bash
canonry settings seo                       # accounts, limits and the fields each provider takes
canonry settings seo limits --per-update 5 --per-day 10 --per-month 50 --per-project-month 25
canonry settings seo account search --provider dataforseo --label 'Search data' --set login='<login>' --set password='<password>'
canonry settings seo account ranks --provider cloro --set creditMicros=0.0008   # runs on the key saved for AI answers
canonry settings seo account search --ai-answers on
canonry settings seo remove-account ranks
```

Amounts are US dollars here, including a price such as `creditMicros`. The API is `GET` and `PUT /api/v1/settings/seo`, where amounts are integer microUSD. Saving checks the shape of an account, not whether its provider accepts it: the first update shows that. It starts no update and spends nothing.

- **Secrets go one way.** A read names the saved fields and never returns a login, password or key. MCP can read these settings, change limits, rename an account and turn things on or off (`canonry_seo_settings_get`, `canonry_seo_settings_update`), but takes no credential.
- **An account keeps its provider.** Add a second account for another provider, then [move a report to it](#switching-the-source), so the two histories stay apart.
- **Accepted updates finish first.** While an update is queued or running on an account, its credentials and price cannot change and it cannot be turned off or removed. The same holds for the AI answers key it runs on.
- **A lower limit applies at once.** It also stops the rest of a running update that is over it.
- **AI checks are protected.** When projects run AI checks on an account, a change that ends that says how many and needs a confirmation (`--end-ai-answers`, or `endAiAnswers` in the API).
- **Removing an account keeps its results.** Reports that read from it need another account before their next update.

## Host configuration

Settings writes to the `seo` section of the host config file. You can edit that file directly, and it reloads when it changes. A temporary read or validation failure pauses dispatch without cancelling queued refreshes. No credential appears in API, CLI, MCP, browser or Aero responses, and spending limits appear only in the settings above, to someone who may change them. A refused refresh names which limit refused it (the per-run cap, the account's daily or monthly budget, or the project's monthly budget) and when a budget resets, never an amount or a config key.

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

### Who may edit on a hosted install

Customers may be administrators of a `hosted` install, while its host pays for the SEO data. So being an administrator is not enough there. The host lists its own people under `managers`, by account id:

```bash
canonry user list --format json   # the id of each account
```

```yaml
seo:
  fundingMode: hosted
  managers:
    - 3f0c1d52-0000-4000-8000-000000000000
```

- **Listed administrators** see and change the accounts and limits in Settings, like an administrator of a `self-hosted` install.
- **Everyone else** is told that the install manages its own accounts, and sees no account or amount in that section. The activity history says who changed the settings and when, without what changed.
- **CLI, API and MCP** need an operator key instead: a full-access key whose id the host put in `CANONRY_OPERATOR_KEY_IDS`. The install's own key is not enough.
- **Only the file changes the list**, and it takes effect without a restart. Ids are used because a deleted name can be taken by someone else. A listed account that is view-only stays view-only.
- **Update first.** A Canonry version before 8.0.0 refuses a config file with `managers` in it.

Projects still show the name of an account where someone picks a source, so give it a name customers may read.

### One account for SEO data and AI answers

DataForSEO and cloro sell both SEO data and [AI answers](providers/answer-services.md), so one account is enough for both. Save it in either place:

- **With the AI engine keys.** Save it once in **Settings → AI engines** or with `canonry settings provider dataforseo --api-key 'login:password'`. The SEO account then signs in with that key: leave `login` and `password` (or cloro's `apiKey`) out of it.
- **On the SEO account.** Tick **Also use this account for AI answers**, or set `aiAnswers: true` on the connection, to let a `self-hosted` install use it for AI answers too. Without it, AI answers never spend from that account. A `hosted` install ignores the setting, because that account pays for its customers' SEO data.

```yaml
providers:
  dataforseo:
    apiKey: you@example.com:your-api-password
seo:
  enabled: true
  fundingMode: self-hosted
  connections:
    search:
      provider: dataforseo
      label: Search data
      enabled: true
  # policy as above
```

Credentials saved where they are used always win, so two accounts still work side by side. Nothing is copied from one place to the other, and existing settings keep working unchanged. A connection with no account in either place is left out until one is saved. The spending limits in `seo.policy` cover SEO data only; AI answers follow the request limits of their own provider connection. While `aiAnswers` is on, disconnecting the provider in Settings removes only its own key; turn it off to stop AI answers on the shared account.

Canonry recognizes a DataForSEO account by its login and a cloro account by its key. After a cloro key changes, SEO refreshes still queued on the old key are cancelled, and the account's daily and monthly spending limits start again from zero. The project's monthly limit carries on. Settings refuses the change while an SEO refresh is queued or running.

The dashboard and Aero name a source by its connection `label`, never by the vendor behind it. Provider ids and vendor dataset prefixes stay in API, CLI and MCP provenance for operators; choose the label you want clients to read.

The results are on the project's **SEO** page. **Overview** opens it: the site's Google figures, where it ranks, its totals over time and short lists, each opening the report it comes from. Without rankings it shows clicks, monthly volume and difficulty instead. The other tabs hold one dataset each: **Searches** and **Pages** (`ranked-keywords`), **Tracked** (`market-rankings`), **Demand** (`keyword-metrics`), **Gaps** (`keyword-gaps`) and **Competitors** (`competitor-discovery`, `domain-intelligence`). In a sentence, the page and Aero call the datasets Your rankings, Tracked queries, Search demand, Gaps and Search competitors. A term people type into Google is a search there, never a keyword, so it does not read as one of the project's tracked queries. Wire names stay as they are.

`seo overview` also returns `aiAnswers`, which the dashboard leaves out because AI Visibility is its own section: tracked non-brand searches with a Google position, beside how many answers of the latest AI Visibility check mention the project. Google is strong at positions 1 to 10. AI answers are strong when at least half of the measured ones mention the project. The two are read side by side and never combined into one score. A query checked in several markets has no single position, so it is left out.

`seo ranked-keywords` compares each search with the update before it from the same source. A row then has `previousRank` and `rankChange` (positive means it moved up), `comparedWith` names that update, and `--move up` or `--move down` keeps only the searches that moved. `--search-console` adds the clicks and times shown Google Search Console counted for the same words in the last 30 days, for each row that has them. Neither starts a provider request.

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

Use `--expect-revision 0` to create a new profile or pass the saved revision from `canonry seo profile list example --format json` when editing. The matching `PUT /api/v1/projects/{name}/seo/profiles/{id}` accepts `{ "profile": <profile input>, "expectedRevision": 3 }`. Sending the original profile body alone still permits an unconditional update. A replay with the same normalized values returns the saved revision. A stale edit that changes data returns HTTP 409. Read the current profile, reconcile changes and submit with its revision. The plan revision inside Advanced scope is a separate check.

Reuse the same intent and key when retrying a submission. Each intent admits at most one refresh, even when retried with a different key. Changed identity conflicts. An expired intent cannot start a new job; an accepted exact replay returns its saved receipt. Deleted history cannot make an accepted intent reusable. Profile edits and evidence reads never start provider work.

The `seo` MCP toolkit mirrors the CLI through the public API. Use `canonry_help` with intent `seo`. A narrow `seo.run` grant refreshes and cancels; `seo.write` manages profiles. Neither grants general writes. Read-only credentials can inspect data and prepare a local intent but cannot submit it.

### Switching the source

A profile reads from one connection, its `connectionId`. To move it to another one, open **Project settings → Connections → Search data** and pick the account beside the report, or:

```bash
canonry seo context example --format json   # connections, what each supplies, and maxRankingDepth
canonry seo profile set example market-rankings --connection rankings
```

Everything else in the profile stays, and its schedule now uses the new source. Switching reads and buys nothing: earlier results stay on the page until the next refresh. A connection is offered only when it supplies every dataset in the profile, so tracked queries can move to cloro while your rankings stay on DataForSEO. If the new source checks fewer results (`maxRankingDepth`), `depth` is shortened to that, and stays there after a switch back until you raise it. The save is refused, with the reason, when the source cannot use the profile's locations.

Two sources count differently, so Canonry never compares them. The [trends read](#dashboard) returns the readings of the current source in `points` and `changes`, names it in `source`, and lists readings from before a switch in `earlierSources`. Switching back continues the first history. A new key or login on the same connection does not start a new history. Give a different vendor its own connection id: changing `provider` under the same id ends the comparison without keeping the earlier readings apart.

### Adding a provider

A provider needs code before anyone can pick it. Write an integration package that implements `SeoAdapter`, then add:

1. Its id to `seoProviderSchema` in `packages/contracts`.
2. Its connection fields to `packages/config/src/seo.ts`.
3. One entry in `packages/canonry/src/seo-vendors.ts`: name, the reports it supplies, the fields Settings asks for and how to build the adapter.

Settings, the CLI, the API, the source menus and the spending limits read that entry. A provider that also sells AI answers has a second, equally small step in [Answer services](providers/answer-services.md).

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
- `partial`: the source could not retrieve some results pages and returned the rest, charging only for those. The rows keep them, and `depth` is the deepest organic position they reached, so an unranked site reads "Not in top 30" in the CLI and "Not finished" in the dashboard rather than claiming the requested 50.
- `failed`: the search returned no usable results, so the rows have no rank, `depth` 0 and no `provenance`. The dashboard shows "Not read" and the CLI "Search failed". `canonry seo run show` names each failed search by its search text and location.
- `cancelled`: the search never ran because the refresh stopped first (cancelled, a spending limit, or the source became unavailable). The dashboard shows "Not read" and the CLI "Not searched".

A search that Google itself answered with an error is sent once more at the end of the refresh, after every other search, under the same spending limits. Its row then shows how the retry ended, and `canonry seo run show` marks it "retried once". A retry is never retried, other failures are not retried, and a retry that would pass a spending limit is skipped; the next refresh searches every failed search again. `regionKey` and `regionLabel` name the market's top-level group. Rows read in region, market and search-text order.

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

A project without saved settings shows **No search data yet**. An administrator selects **Get search data** and chooses the country, the language and whether subdomains count. The country is never guessed. **Also find search competitors** is optional. Saving these settings costs nothing. The next step shows how many searches the first update makes, and only **Get search data** there starts it. If the install has no search data account, the page links to this guide instead.

**Update**, at the top right, reads the results again. Its panel shows the site, the country, the language and the number of searches, and says that charges may apply. Changing the country or the language saves it and counts the searches again. **Cancel** leaves the source untouched. Credentials and spending limits stay in the host's configuration file.

The browser sets up one kind of settings: your own rankings in one country, with search competitors if you want them. Rankings can be added to settings that lack them. Other reports, other sites and later changes to saved settings go through the CLI, API or MCP (see "Profile and refresh"). With settings for several sites, a menu beside the views chooses the site.

The page shows a tab for each kind of saved result, and one menu in their place on a phone:

| View | What it shows |
|---|---|
| **Overview** | **Searches you rank for**, **On the first page** and **Estimated visits a month**, each with its trend, and **Worth in ads** when the source prices the visits. An update whose visits contradict the provider's own list of searches is left off that chart, with its date named. **Where you rank** splits the searches into Top 3, 4 to 10, 11 to 20, and 21 and lower. Below are lists of five: **Top searches**, **Best pages** and **Competitors on Google**. |
| **Searches**, **Pages** | Every saved search with its position, and the pages they lead to. A menu narrows the searches to a range of positions. |
| **Tracked** | The Google position of each tracked non-brand query, place by place, with the queries where a competitor ranks ahead. |
| **Demand** | **Monthly volume** charted month by month, and each search with its Volume, CPC, Difficulty (0 to 100) and Intent. The chart adds up only the searches with a figure for every month shown, and says how many that is. |
| **Gaps** | Searches where a competitor ranks and you do not, where they rank higher, and where you rank higher. |
| **Competitors** | The sites that rank for the same searches, beside the competitors you track. |

When an update has other results but no rankings, the page opens on those results without an **Overview**. If the account can read rankings, an administrator sees **Add rankings**: it adds them to the saved settings for free, then shows the size of the update before anything is paid. Every later update, scheduled ones included, reads them too.

The line under the title names the site, the country and the day of the last update. If the newest update failed or missed some searches, a note there says so and the results from before it stay. The period menu covers 30, 90 or 180 days. A reading without a value gets no point, and one reading has no change to report. “Not supplied” means the source did not return a page address. The view and the period stay in the address.

While an update runs, the page shows how many searches are done. A link from the run history or a finished-update message opens that exact update, and **View latest data** returns to the newest one.

```bash
canonry seo trends example --profile-id us-organic --days 90 --format json
canonry seo trends example --profile-id us-organic --keyword "solar installer" --format json
```

The stored read is `GET /projects/:name/seo/trends` and MCP
`canonry_seo_trends`. When the provider's
site total for visits is below the sum of the searches it listed in the same
update, one of the two is wrong and nothing says which. That reading has
`estimatedTrafficDisagrees: true` and a null `estimatedOrganicTraffic`; the sum
never replaces it, and changes skip it. The overview's `summary` does the same,
with no value in ads. Its other figures stay. Observations share the measurement scope, primary target,
and relevant source settings. Renaming a profile preserves comparable history.
Market observations also share the query and market basket and search settings.
A trend change compares the first and latest reported value in the range.
For ranked-keyword trends, omitting `keyword` picks a saved search with the most
usable readings. A missing position means the refresh's saved sample did not
supply a rank for that search. Estimated organic traffic is the provider's
estimate. Search Engines and site analytics report their own measured performance.

Market-rankings profiles are set up through the API, CLI or MCP. The dashboard keeps their search settings when someone changes the country or the language.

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

- **Locations.** A country location code (2840 for the United States: 2000 plus the ISO country number) searches the whole country, so the project-wide market works with a country code. Every other location must use Google's canonical name as its `label`, such as `Dallas,Texas,United States`, with its Google geotarget id as `locationCode`. cloro targets the search by that name, and the last part gives the country. Before any paid call, the adapter checks only the form of the label: two or more comma-separated parts, and the last part is a known country. It cannot check that the name is canonical or that it agrees with `locationCode`, because it makes no network call before the search and Canonry has no geotarget table. A misspelled name with a real code, such as `Dalllas,Texas,United States` with 1026339, passes this check, and cloro targets the search by the name, not by the code.
- **Depth and device.** Each search asks for `depth / 10` results pages on `desktop` or `mobile`. The depth is 10, 20 or 30. Since 16 December 2026 cloro refuses a Google search past result 30, because Google asks for sign-in on results page 4 and later, so Canonry refuses a cloro profile with a deeper depth when it is saved or quoted, and the error names the limit. Positions count organic results across pages. cloro gives the organic position only, so the absolute rank is empty.
- **Run time.** A sync cloro search can take up to 6 minutes. The refresh waits up to 13 minutes for one cloro search (the search, one round of redirect lookups and the waits before retries), not the 90 seconds it gives DataForSEO, so it does not abort a search that cloro still finishes and charges.
- **Credits.** cloro bills in credits. Each search and each redirect lookup counts as the `X-Credits-Charged` that cloro reports for it times `creditMicros`, rounded up to whole microUSD. A refused request (any status other than 200) costs nothing. A redirect lookup whose charge never arrives counts as the 0.1 credits a lookup costs. The host limits apply as they do for any provider (see "Execution and recovery").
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
