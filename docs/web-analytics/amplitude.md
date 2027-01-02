# Amplitude

Canonry reads aggregate AI-referral counts from Amplitude Analytics through its [Dashboard REST API](https://amplitude.com/docs/apis/analytics/dashboard-rest). It counts page-view events (`countUnit: page_views`), never users or sessions. How the shared layer stores and reports them: [web analytics providers](../web-analytics.md).

## What the site must track

Canonry counts one event as a page view and reads three of its event properties. The defaults match the Amplitude Browser SDK with page-view tracking on:

| Setting | Default | What it is |
|---|---|---|
| `eventType` | `[Amplitude] Page Viewed` | The page-view event. Sent by the Browser SDK when page-view tracking is on. |
| `pageProperty` | `[Amplitude] Page URL` | The page on that event: the address without its query string, so each page keeps its host and the same path on two sites stays two pages. |
| `referrerProperty` | `referring_domain` | The referring host, which the Browser SDK adds to a page view that has a referrer. |
| `utmSourceProperty` | `utm_source` | The `utm_source` tag, which the Browser SDK adds when the URL carries one. |

A site that tracks page views itself sets its own event and property names on connect, for example `--setting eventType="Viewed Page" --setting pageProperty=path`. These must be event properties on the page-view event, not user properties. A path-only page property works, but its pages carry no host, so one Amplitude project tracking several sites cannot tell them apart. Connect checks that Amplitude lists the event and says so when it does not.

## Keys and region

Canonry needs the Amplitude project's **API key** and **secret key**, from the project's settings in Amplitude. Amplitude's key pair grants every API operation on its project (there is no narrower grant), so treat it as a secret. Canonry stores it in `~/.canonry/config.yaml` only.

Set `region` to `eu` for a project in Amplitude's EU data center (`analytics.eu.amplitude.com`); the default is `us` (`amplitude.com`). A key pair refused with HTTP 403 is often a project in the other region.

## Connect, sync, read

```bash
# amplitude.json: {"apiKey": "...", "secretKey": "..."}
canonry web-analytics connect <project> --provider amplitude --credentials-file amplitude.json --setting region=us
canonry web-analytics sync <project> --days 90
canonry web-analytics ai-referrals <project> --window 30d
```

Scheduled syncs refresh the last 30 days. Use the combined data refresh or add a dedicated `web-analytics-sync` schedule.

In an Advanced portfolio, connect each Property's own Amplitude project with `--target-key <property>`; each keeps its own counts. One Amplitude project that tracks several Properties is connected once, without `--target-key`, and `ai-referrals --target-key <property>` reads each Property's pages through its URL matchers ([Advanced portfolios](../web-analytics.md#advanced-portfolios)).

## How Canonry counts

Each sync sends a few Event Segmentation requests (`m=totals`, daily), one at a time, each with at most one group-by:

1. Page views whose referrer contains an AI engine fragment, grouped by referrer.
2. Page views with no referrer whose `utm_source` contains an AI fragment, grouped by `utm_source`.
3. For each value from 1 and 2 that the shared classification calls AI, its page views grouped by page, with an exact filter.
4. Every page view per day: the site total. It is read last, so it includes every event the AI counts saw.

A page view with a referrer is counted by its referrer, and one with no referrer by its `utm_source`, so none is counted twice. The "contains" filter over-selects (a lookalike host such as `notchatgpt.com` matches `chatgpt`); the shared classification drops anything that is not an AI engine before a page request is made.

Amplitude charges each request by its [documented cost formula](https://amplitude.com/docs/apis/analytics/dashboard-rest#endpoint-costs) (days × conditions × query-type cost, a group-by adding 4 to both) and allows 1,000 cost across requests running at the same time and 108,000 per hour. Canonry splits each query into date ranges sized so one request costs at most 500, half the concurrent limit, which leaves room for other tools on the same key: a grouped request covers at most 20 days. A 30-day sync with three AI sources takes about 11 requests; a 180-day backfill takes about 46. Requests run one at a time. A throttle or a 5xx is retried with backoff; a `Retry-After` longer than a minute (an exhausted hourly budget) fails the sync instead.

## Limits

- **Single-page apps:** the browser keeps the original referrer on route changes, so later pages of an AI-referred visit also carry the AI referrer and each counts as a page view. On a multi-page site only the landing page carries it.
- **Tagged links with a referrer** are counted by the referrer; tagged links that arrive with another site's referrer are not counted.
- **Page lists over 1,000** for one source: Amplitude returns at most 1,000 group values per request, so the rest of that source's count is kept as the `(other)` landing page and the sync reports `breakdownCapped`.
- **Missing dates** — A site total counts toward AI share only if both the referrer and `utm_source` queries cover that date.
- **Source lists over 1,000:** if a request's referrer or `utm_source` list fills Amplitude's 1,000 group values, its days are stored as incomplete and left out of every total rather than read as a zero.
- **Days** are the Amplitude project's reporting days (its time zone). The latest day is still filling; the next sync refreshes it.
- **Hidden events:** the events list Canonry checks on connect lists visible events only, so a hidden page-view event reads as "not seen" although syncs still count it.

## Status of this integration

The request builders and parsers follow Amplitude's documentation, and the test fixtures are documentation-derived, not captured from a live project. Amplitude documents no example of an inline `group_by` response, so the parser accepts both documented string labels and the `[index, "value"]` labels other clients report. Confirm the counts against Amplitude's own charts on a real project before relying on them.
