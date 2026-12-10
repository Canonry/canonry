# Recipes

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
  jq '.snapshots[] | select(.captureStatus == "complete")
    | select(.citationState == "not-cited")
    | select((.citedCompetitorDomains | length) > 0)
    | {query, provider, answerMentioned, citedCompetitorDomains, citedUrls}'
```

## Compare markets on one domain

A brand may serve Detroit and Grand Rapids from one domain. Start with the locations configured on a simple project. For an Advanced project, inspect its active plan and [portfolio structure](/portfolios).

```bash
cnry --stored-only project locations my-site --format json
```

```bash
cnry --stored-only measurement-plan show my-site --format json
```

Compare the same query class and providers across markets. Keep the Property, Target and plan revision with each observation. A different set of queries can change a score even if every shared query stayed the same.

## Compare answer sources with search rankings

Use [Cloro](/providers/cloro) for supported AI answer surfaces. Use [DataForSEO](/seo-data) to check which domains ranked in Google from each market. Match the search term, location and collection date. A ranking does not prove a citation.

## Follow a citation to the site

Inspect [server logs](/server-traffic) for crawlers, user fetches and referrals. Compare the landing page in [GA4](/google-analytics-setup). A crawler request alone tells you nothing about how many people arrived.

## Plan a content change

Start with [content opportunities](/cli/content), then review the actual answer and source page. Prepare a draft in [WordPress](/wordpress) or [Webflow](/webflow-setup). Get approval for the exact change before publishing. Recheck the same questions with the same providers and market.
