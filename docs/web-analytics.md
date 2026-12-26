# Web analytics providers

Some sites cannot run GA4, for example healthcare sites whose compliance rules rule it out, and use another analytics tool instead. The web analytics layer brings that tool's numbers into Canonry: how many visits arrived from an AI assistant, from which engine, and which pages they landed on.

It is one provider-neutral layer. Each analytics tool plugs in as an adapter that only handles auth, querying and mapping into the shared shape. Amplitude is the first provider ([setup](web-analytics/amplitude.md)). GA4 keeps its own integration and commands ([setup](google-analytics-setup.md)).

## Dashboard

Open **Activity**. When multiple providers are available, use **Analytics source** to switch between GA4 sessions and Amplitude page views. Changing providers keeps the project and period. The server report stays separate. A missing day means no measurement. An incomplete day does not contribute to the totals.

For Advanced portfolios, select a **Property**. A direct connection uses that Property’s own data. When a project-wide connection supplies the data, Canonry matches landing pages to Properties. Ambiguous traffic cannot be assigned. The report labels the minimum count and omits the site total and share.

Project writers connect a provider for the whole project, change its credentials or disconnect it in **Project settings → Connections**. Connect one account per Property with the CLI (`--target-key`). Saved data updates on the **Data updates** schedule, or with `canonry web-analytics sync`. Disconnect permanently deletes that connection’s stored counts. GA4 has its own [shared access rules](google-analytics-setup.md).

Before replacing or removing a connection, the dashboard checks the current scope and sends the reviewed revision. CLI users can pass `--expected-revision` with the connection’s `revision` from status or `absent` when creating a new connection. API clients send `expectedRevision` in the connect body or disconnect query. A changed connection or sync produces HTTP 409. Reload status and review it before retrying. A guarded CLI disconnect stops if the server cannot verify the selected connection’s revision.

If a stored source changes outside Canonry, reload the server configuration and choose **Reconnect** on the affected connection. Its saved counts stay hidden until you reconnect. Other Properties remain available. Use `canonry web-analytics status <project> --include-conflicts`, pass `includeConflicts: true` to the status tool, or request `GET /projects/:name/web-analytics/status?includeConflicts=true` to review each source with its revision. A changed source returns `reconnectRequired: true` and no sync history or stored range.

## Privacy

Every provider follows the same rules:

- **Aggregate counts only:** counts by day, AI source and landing page, plus each day's site total. Canonry never requests raw events, user or device ids, or user properties, and stores nothing that could name a person.
- **Host and path, never a full URL:** a landing page is stored as its host and its path, without query string or fragment, and a referrer URL is cut to its host, so an identifier a URL may carry is never stored.
- **Secrets stay in config.yaml:** a provider's credentials are stored in `~/.canonry/config.yaml` (`webAnalytics.connections`), never in the database, API responses, logs or MCP. Manage connections in Project settings, the CLI or the API. MCP can read and sync them.

## How it works

1. **Connect** a project with `canonry web-analytics connect`. Canonry checks the credentials with one cheap provider read before it stores them.
2. **Sync** with `canonry web-analytics sync`, or let the combined `data-refresh` do it. Use `canonry schedule set <project> --kind web-analytics-sync --preset daily` to give this job its own cadence and take it out of the combined refresh. Connecting creates no schedule, so `canonry doctor --project <project> --check data-refresh.schedule` warns until it has one of the two. Each sync is a `web-analytics-sync` run per connection. It replaces that connection's rows in the window (30 days by default, up to the provider's `maxSyncDays`).
3. **Read** with `canonry web-analytics ai-referrals`. The read never calls the provider.

The shared layer classifies every reported source with the same rule the GA4 sync uses (`aiEngineForReferralSource`), so `chatgpt.com`, `www.perplexity.ai` or a `perplexity_ai` tag land on the same engine everywhere. A source that names no AI engine is dropped.

## Reading the numbers

- **Unit:** each provider counts one unit, named in every response as `countUnit` (Amplitude: `page_views`). Never compare counts across units.
- **Measured days:** a day is measured when a sync stored its site total. A complete measured day with no AI row had none. A day no sync covered reads `null`, never zero.
- **Complete days:** a day with missing or truncated source coverage reads `complete: false` with `aiReferrals: null` and is left out of every total. A day the provider reported with more AI referrals than total traffic is left unmeasured. Totals, engines, sources and pages cover complete days only.
- **Signals:** `referrer` (the referring host), `utm` (a `utm_source` tag on a visit with no referrer, such as an assistant's app opening a tagged link) or `source` (a provider's own merged source dimension). Each count is attributed to one signal only.
- **`(other)`** holds counts a provider could not break down by page (its group limit cut the page list short). It is counted in every total. **`(not set)`** is a visit whose page the provider did not record.
- **AI share** is AI-referral counts over the site total for the measured days, in the same unit.
- **Pages keep their host:** the same path on two sites is two pages (`host` and `landingPage` in the read). A provider set to report only a path stores no host, and cannot tell sites apart.

## Advanced portfolios

A connection belongs to the whole project, or to one Property of the current measurement plan (`--target-key`, the Property's stable key):

- **One account per Property:** connect each Property's account with its own `--target-key`. Each keeps its own connection, sync runs (`runs.source_id` is `amplitude:<targetKey>`) and history; connecting, reconnecting or disconnecting one never touches another's counts. Read it with `--target-key`; the read reports `attribution: connection` with the account's own site total.
- **One account for several Properties:** connect it once, without `--target-key`. A read with `--target-key` then keeps the pages that Property's URL matchers cover (`attribution: url-matchers`). The account's site total covers every Property, so that read reports no site total or share. `unattributedAiReferrals` counts AI referrals no matcher could test (a page with no host, `(other)`, `(not set)`, or a tie between Properties); when it is above zero the Property's count is a lower bound.
- **One data source, one connection:** connecting a source that is already connected under another key (or project-wide) is refused, since it would count the same traffic twice.
- A read without `--target-key` answers for the project-wide connection, or the only connection there is; with one connection per Property, name the Property.

## Commands

| Task | CLI | API | MCP |
|---|---|---|---|
| What a provider takes | `canonry web-analytics providers` | `GET /api/v1/web-analytics/providers` | `canonry_web_analytics_providers` |
| Connect | `canonry web-analytics connect <project> --provider <id> [--target-key <property>] --credentials-file <path> [--setting key=value]` | `POST /api/v1/projects/{name}/web-analytics/connect` | Unavailable through MCP |
| Status | `canonry web-analytics status <project>` | `GET /api/v1/projects/{name}/web-analytics/status` | `canonry_web_analytics_status` |
| Sync | `canonry web-analytics sync <project> [--provider <id>] [--target-key <property>] [--days 30]` | `POST /api/v1/projects/{name}/web-analytics/sync` | `canonry_web_analytics_sync` |
| Read | `canonry web-analytics ai-referrals <project> [--target-key <property>] [--window 30d] [--start] [--end]` | `GET /api/v1/projects/{name}/web-analytics/ai-referrals` | `canonry_web_analytics_ai_referrals` |
| Disconnect | `canonry web-analytics disconnect <project> --provider <id> [--target-key <property>]` | `DELETE /api/v1/projects/{name}/web-analytics/connections/{provider}` | Unavailable through MCP |

`--credentials-file` takes a JSON object of the provider's credential keys and keeps secrets out of shell history; `--credential key=value` also works. Reconnecting with a different data source (a field the provider marks `identifiesSource`, such as another project key) deletes that connection's stored counts, because rows record no source of their own. Rotating a secret keeps them.

## Adding a provider

A provider is one folder under `packages/integration-web-analytics/src/providers/<id>/` and one entry in `src/providers/index.ts`. Nothing else in the repository changes: storage, sync runs, routes, CLI, MCP and the read all work from the descriptor.

The adapter implements `WebAnalyticsProviderDefinition`:

- **`descriptor`:** id, name, docs links, the unit it counts (`page_views`, `sessions` or `visits`), credential fields (secret) and setting fields (not secret, with defaults), which fields identify the data source, and `maxSyncDays`.
- **`verify(connection, context)`:** one cheap read that proves the credentials work.
- **`fetchAiReferrals(connection, range, context)`:** aggregate queries for an inclusive date range, mapped to daily totals plus rows of date, signal, source, landing page and count. Report a page as a full URL when the provider has one, so its host is kept.

`context` gives the adapter the shared HTTP client (`getJson`: retries for throttles, 5xx and dropped connections, honouring `Retry-After`; deadline; size cap; error mapping), the shared AI source matcher (`isAiSource`) and `aiSourceFragments` for a provider-side "contains" pre-filter. The shared layer checks the report (dates inside the range, one total per day, whole counts, rows only on days with a total), classifies engines, splits each page into host and path, strips query strings and stores it.

Checklist:

1. Read the provider's API documentation; ask only for aggregates.
2. Write the descriptor, pure request builders and pure parsers; keep secrets in headers, never in URLs.
3. Add fixtures under `test/providers/<id>/` that follow the documented responses exactly, and say they are documentation-derived, not captured.
4. Add a scenario to `test/conformance.ts`; the shared matrix in `test/conformance.test.ts` runs it.
5. Add `docs/web-analytics/<id>.md` (setup, what the site must track, limits).
6. Check the numbers against a real account before relying on them.
