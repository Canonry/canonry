# Recipes

Step-by-step guides for common jobs:

- [Track AI mentions and citations as JSON](/guides/ai-visibility-json) for a weekly script or a coding agent.
- [Track AI answers by city on one domain](/guides/multi-location) for a brand with many locations.
- [Find answers that cite a competitor and not you](/guides/competitor-citation-gaps), with the answer text and source URLs.
- [Compare AI crawler visits with citations and referrals](/guides/crawlers-citations-referrals), page by page.

## Find competitors that got the link

Start the [demo](/) and use a second terminal with curl and jq. This report reads saved answers.

```bash
base=http://127.0.0.1:4188/api/v1/projects/summit-roofing
curl -fsS "$base/visibility-report?queryClass=non-brand" |
  jq '.populations[0].summary'
```

Compare mention coverage and citation coverage. The totals alone can’t tell you which answers named the business and cited a rival. For a configured project, inspect one [completed run](/cli/runs) at a time. Replace the run ID with yours.

```bash
cnry --stored-only run show RUN_ID --format json |
  jq '.snapshots[] | select(.citationState == "not-cited")
    | select((.citedCompetitorDomains | length) > 0)
    | {query, provider, answerMentioned, citedCompetitorDomains, citedUrls, captureStatus}'
```

The [competitor citation gaps guide](/guides/competitor-citation-gaps) starts from the list of gap queries and shows the same read from Claude Code or Codex.

## Compare markets on one domain

A brand may serve Detroit and Grand Rapids from one domain. Start with the locations configured on a simple project. For an Advanced project, inspect its active plan and [portfolio structure](/portfolios).

```bash
cnry --stored-only project locations my-site --format json
```

```bash
cnry --stored-only measurement-plan show my-site --format json
```

Compare the same query class and providers across markets. Keep the Property, Target and plan revision with each observation. A different set of queries can change a score even if every shared query stayed the same.

To sweep each location and count results by city, follow [Track AI answers by city on one domain](/guides/multi-location).

## Compare answer sources with search rankings

Use [Cloro](/providers/cloro) for supported AI answer surfaces. Use [DataForSEO](/seo-data) to check which domains ranked in Google from each market. Match the search term, location and collection date. A ranking does not prove a citation.

## Follow a citation to the site

Use a connected source or [import access logs](/guides/crawlers-citations-referrals#import-several-log-files). To see which pages ChatGPT cited and how many visits arrived from it, run this on your project.

```bash
cnry --stored-only traffic pages my-site --engine chatgpt --format json
```

Compare referral arrivals with branded and non-brand cited answers [by page](/guides/crawlers-citations-referrals). Check coverage before interpreting a zero. A crawler hit alone cannot tell you whether someone clicked through. [GA4](/google-analytics-setup) and [PostHog Cloud](/web-analytics/posthog) measure sessions separately. For PostHog, use `canonry web-analytics ai-referrals my-site --provider posthog --window 30d`.

## Plan a content change

Start with [content opportunities](/cli/content), then review the actual answer and source page. Prepare a draft in [WordPress](/wordpress) or [Webflow](/webflow-setup). Get approval for the exact change before publishing. Recheck the same queries with the same providers and market.
