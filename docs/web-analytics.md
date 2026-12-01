# Web analytics providers

Some sites cannot run GA4, for example healthcare sites whose compliance rules rule it out, and use another analytics tool instead. The web analytics layer brings that tool's numbers into Canonry: how many visits arrived from an AI assistant, from which engine, and which pages they landed on.

It is one provider-neutral layer. Each analytics tool plugs in as an adapter that only handles auth, querying and mapping into the shared shape. Amplitude is the first provider ([setup](web-analytics/amplitude.md)). GA4 keeps its own integration and commands ([setup](google-analytics-setup.md)).

## Privacy

Every provider follows the same rules:

- **Aggregate counts only:** counts by day, AI source and landing page, plus each day's site total. Canonry never requests raw events, user or device ids, or user properties, and stores nothing that could name a person.
- **Paths, not URLs:** landing pages are stored as paths without query strings or fragments, and a referrer URL is cut to its host, so an identifier a URL may carry is never stored.
- **Secrets stay in config.yaml:** a provider's credentials are stored in `~/.canonry/config.yaml` (`webAnalytics.connections`), never in the database, API responses, logs or MCP. Connect and disconnect are CLI and API only.

## How it works

1. **Connect** a project with `canonry web-analytics connect`. Canonry checks the credentials with one cheap provider read before it stores them.
2. **Sync** with `canonry web-analytics sync`, or let the daily data refresh do it. Each sync is a `web-analytics-sync` run per provider. It replaces the window's stored rows (30 days by default, up to the provider's `maxSyncDays`).
3. **Read** with `canonry web-analytics ai-referrals`. The read never calls the provider.

The shared layer classifies every reported source with the same rule the GA4 sync uses (`aiEngineForReferralSource`), so `chatgpt.com`, `www.perplexity.ai` or a `perplexity_ai` tag land on the same engine everywhere. A source that names no AI engine is dropped.

## Reading the numbers

- **Unit:** each provider counts one unit, named in every response as `countUnit` (Amplitude: `page_views`). Never compare counts across units.
- **Measured days:** a day is measured when a sync stored its site total. A complete measured day with no AI row had none. A day no sync covered reads `null`, never zero.
- **Complete days:** a day whose AI source list a provider limit cut short is incomplete: its AI count would only be a lower bound, so it reads `complete: false` with `aiReferrals: null` and is left out of every total. A day the provider reported with more AI referrals than total traffic is left unmeasured. Totals, engines, sources and pages cover complete days only.
- **Signals:** `referrer` (the referring host), `utm` (a `utm_source` tag on a visit with no referrer, such as an assistant's app opening a tagged link) or `source` (a provider's own merged source dimension). Each count is attributed to one signal only.
- **`(other)`** holds counts a provider could not break down by page (its group limit cut the page list short). It is counted in every total. **`(not set)`** is a visit whose page the provider did not record.
- **AI share** is AI-referral counts over the site total for the measured days, in the same unit.
- **Simple and Advanced projects** read the same project-scoped counts: rows carry no Property, Target or market.

## Commands

| Task | CLI | API | MCP |
|---|---|---|---|
| What a provider takes | `canonry web-analytics providers` | `GET /api/v1/web-analytics/providers` | `canonry_web_analytics_providers` |
| Connect | `canonry web-analytics connect <project> --provider <id> --credentials-file <path> [--setting key=value]` | `POST /api/v1/projects/{name}/web-analytics/connect` | CLI and API only (carries secrets) |
| Status | `canonry web-analytics status <project>` | `GET /api/v1/projects/{name}/web-analytics/status` | `canonry_web_analytics_status` |
| Sync | `canonry web-analytics sync <project> [--provider <id>] [--days 30]` | `POST /api/v1/projects/{name}/web-analytics/sync` | `canonry_web_analytics_sync` |
| Read | `canonry web-analytics ai-referrals <project> [--window 30d] [--start] [--end]` | `GET /api/v1/projects/{name}/web-analytics/ai-referrals` | `canonry_web_analytics_ai_referrals` |
| Disconnect | `canonry web-analytics disconnect <project> --provider <id>` | `DELETE /api/v1/projects/{name}/web-analytics/connections/{provider}` | CLI and API only |

`--credentials-file` takes a JSON object of the provider's credential keys and keeps secrets out of shell history; `--credential key=value` also works. Reconnecting with a different data source (a field the provider marks `identifiesSource`, such as another project key) deletes the provider's stored counts, because rows record no source of their own. Rotating a secret keeps them.

## Adding a provider

A provider is one folder under `packages/integration-web-analytics/src/providers/<id>/` and one entry in `src/providers/index.ts`. Nothing else in the repository changes: storage, sync runs, routes, CLI, MCP and the read all work from the descriptor.

The adapter implements `WebAnalyticsProviderDefinition`:

- **`descriptor`:** id, name, docs links, the unit it counts (`page_views`, `sessions` or `visits`), credential fields (secret) and setting fields (not secret, with defaults), which fields identify the data source, and `maxSyncDays`.
- **`verify(connection, context)`:** one cheap read that proves the credentials work.
- **`fetchAiReferrals(connection, range, context)`:** aggregate queries for an inclusive date range, mapped to daily totals plus rows of date, signal, source, landing page and count.

`context` gives the adapter the shared HTTP client (`getJson`: retries for throttles, 5xx and dropped connections, honouring `Retry-After`; deadline; size cap; error mapping), the shared AI source matcher (`isAiSource`) and `aiSourceFragments` for a provider-side "contains" pre-filter. The shared layer checks the report (dates inside the range, one total per day, whole counts, rows only on days with a total), classifies engines, strips query strings and stores it.

Checklist:

1. Read the provider's API documentation; ask only for aggregates.
2. Write the descriptor, pure request builders and pure parsers; keep secrets in headers, never in URLs.
3. Add fixtures under `test/providers/<id>/` that follow the documented responses exactly, and say they are documentation-derived, not captured.
4. Add a scenario to `test/conformance.ts`; the shared matrix in `test/conformance.test.ts` runs it.
5. Add `docs/web-analytics/<id>.md` (setup, what the site must track, limits).
6. Check the numbers against a real account before relying on them.
