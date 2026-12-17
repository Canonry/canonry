# PostHog Cloud

Connect an existing PostHog project to count web sessions that started with an AI referral. See which assistants sent traffic, where visitors landed and what share of measured sessions came from AI. The report works without GA4.

## Set up once

Use a Canonry server with credential storage (`canonry serve`). The site needs PostHog [sessions](https://posthog.com/docs/data/sessions) with page views and entry attribution. Server-only events without session IDs do not establish web visits.

1. In the PostHog project, note the numeric project ID and US or EU region. Use a [personal API key](https://posthog.com/docs/api) restricted to that project with only `endpoint:read`. Canonry checks the saved SQL before running it. Project secret keys can run an Endpoint but [cannot inspect its definition](https://github.com/PostHog/posthog/blob/master/products/endpoints/backend/presentation/views/api.py). The public project token cannot read reports.
2. For first setup, create a separate temporary personal API key with `endpoint:write` limited to that project. **Supplying this second key authorizes Canonry to create a missing SQL Endpoint in PostHog.** No SQL editing or general query permission is required.
3. Put the keys in a private JSON file outside your repository. Use a credential file so shell history never contains the keys.

```json
{
  "apiKey": "<read key>",
  "createEndpointKey": "<one-time creation key>"
}
```

```sh
canonry web-analytics connect my-site --provider posthog \
  --credentials-file posthog.json --setting projectId=12345 --setting region=eu
```

The default region is `us`. To count just one site, add `--setting host=www.example.com` when connecting. Use the exact lowercase entry hostname. The host applies to both the AI sessions and the site total. Leave it out for a project shared across multiple sites.

If URLs can identify people, add `--setting landingPages=omit` before connecting. This suppresses entry host and path in PostHog's response. Site and engine counts remain available. Pages appear as `(not set)`, so use a dedicated connection for each Property instead of URL matchers. Changing page detail or entry host resets that connection's stored counts.

4. After setup, revoke the temporary key and remove it from your credentials file. Canonry persists only the read key in its configuration. Reconnect with only `apiKey` to rotate the read key. Keep your settings the same to preserve history.

Canonry checks version 1 of `canonry_ai_sessions_v1_<digest>`. The suffix identifies the exact query, host and page settings. It reuses an exact match, never edits an existing Endpoint and verifies the report with the read key. A failed connection can leave a newly created Endpoint behind. Retry with the read key first. A mismatch requires checking the project and saved definition in PostHog. If a Canonry update changes the query, reconnect with the temporary creation key to authorize a new Endpoint. The old one stays intact. Disconnect deletes Canonry's connection and counts and leaves the PostHog Endpoint alone.

## Read the report

```sh
canonry web-analytics sync my-site --provider posthog --days 30
canonry web-analytics status my-site
canonry web-analytics ai-referrals my-site --provider posthog --window 30d --format json
```

The daily refresh repeats the sync. PostHog can [cache results for 15 minutes](https://posthog.com/docs/endpoints/caching). Keep materialization off and freshness at 15 minutes. Agents can use `canonry_web_analytics_status`, `canonry_web_analytics_sync` and `canonry_web_analytics_ai_referrals` with `provider` set to `posthog` on sync and read. Connect and disconnect stay on the CLI and API.

For [Advanced portfolios](../web-analytics.md#advanced-portfolios), use `--target-key` on connect for a dedicated PostHog project. If the Properties use distinct exact entry hosts, you can instead connect each host separately. Overlapping scopes are refused. For shared traffic, connect once without a target key. A Property read then uses URL matchers, reports possible attribution gaps and omits the site share because the denominator covers multiple Properties.

## What counts

- One session with at least one page view counts once on its start day, even across multiple page views. The [saved Endpoint](https://posthog.com/docs/api/endpoints) groups by day, source signal, source, entry host and path. It returns counts only. Noncandidate traffic is grouped into one daily remainder.
- Entry referring domain takes precedence. Missing or direct referrers (including `$direct`) use a simple `utm_source` tag with letters, numbers, dots, underscores or hyphens, up to 100 characters. Canonry applies its shared engine matcher. An unrecognized PostHog AI channel alone cannot establish a referral.
- PostHog strips fragments and query strings before extracting the landing page. A bare hostname such as `https://site.test?utm_source=chatgpt` counts on `site.test/`.
- A malformed path or one containing an email marker, six consecutive digits or a long hexadecimal identifier counts under `(not set)` without its hostname. This privacy filter also hides some dates and catalog numbers, such as `/archive/202612`. The sessions still count toward site and engine totals, but URL matchers cannot assign them to a Property. Check your site's path conventions for sensitive data before connecting.
- Each sync reads extra dates on both sides of the reporting window for timezone and cache boundaries, then keeps the requested 1–30 days. A day with sessions and no matches is a measured zero. Missing days stay unknown. Cached reports may take up to 15 minutes to reflect new sessions.
- A truncated report or one with 10,000 or more groups fails before replacing stored counts. To reduce the number of groups, reconnect with an exact `host` or `landingPages=omit`. Changing either setting clears that connection's history.
- The report covers captured web sessions. PostHog dashboard filters for staff, bots, custom channels and cleaning rules are not imported. Compare the same entry hosts, session start days and filters when reconciling. Neither a source link nor an AI answer identifies the visit that followed. Conversion events are outside this report.

PostHog [Endpoints are in beta](https://posthog.com/docs/endpoints/surfaces/api). The adapter follows the documented API. Verify a closed week of counts against your own PostHog project before relying on them.
