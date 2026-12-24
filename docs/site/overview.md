# Open-source AEO and AI SEO Platform

Canonry is an open-source, self-hosted, agent-first AEO and AI SEO platform. Track AI mentions, citations, server-side traffic and conversions, then act.

Run an entire AEO operation: compare search performance and markets, diagnose gaps, prepare changes and measure again.

Canonry is MIT-licensed and stores project data in SQLite on a host you control. Operators can work from the dashboard or connect Codex, Claude Code or their own agent through the CLI, REST API or MCP.

## What you can do

- **Track AI visibility:** [Monitor mentions and citations](/query-visibility) across ChatGPT, Gemini, Claude, Perplexity and other providers. [Compare competitors](/competitor-landscape), [analyze sentiment](/sentiment) and [discover new buyer questions](/discovery).
- **Measure the buying journey:** [Track server-side AI traffic](/server-traffic) to distinguish crawlers, user-triggered AI fetches and referral arrivals. Compare this evidence with [website analytics and conversions](/traffic).
- **Improve search visibility:** Measure [Google AI impressions and search performance](/google-search-console-setup), [organic rankings and keyword gaps](/seo-data), [backlinks](/cli/backlinks) and [local listings](/business-profile).
- **Operate across markets:** [Compare markets, properties and brands within a portfolio](/portfolios) and measure which locations and landing pages show up in AI answers.
- **Act on the findings:** [Audit site readiness](/site-health), [prepare content briefs](/cli/content), publish to [WordPress](/wordpress) and [Webflow](/webflow-setup), [request indexing](/indexing), [manage ChatGPT ads](/cli/ads) and [audit Google Ads conversion tracking](/google-marketing).
- **Automate the operation:** [Give work to an AI agent](/agents) or use [Aero, the built-in analyst](/aero). [Schedule checks and refreshes](/cli/schedule) and [configure notifications](/cli/notify) within the access you grant.

{{catalogs}}

Find more workflows and integrations in [all features](/features).

## Try it locally

Start a read-only dashboard with fictional data. You need [a supported Node.js version](/quickstart) and npm. No provider key or account is required.

```bash
npx --yes --package @canonry/canonry cnry demo
```

Open [Summit Roofing](http://127.0.0.1:4188/projects/summit-roofing) and look up **emergency roof leak repair**. Compare the names in each answer with the links below it. An answer can recommend Summit and still send the reader to a competitor.

## Choose your next step

- [Install Canonry](/quickstart) — Create a project and run your first check.
- [Connect an AI agent](/agents) — Work with Codex, Claude Code or another MCP client.
- [Explore all features](/features) — Find a workflow, provider or integration.
- [Browse the CLI](/cli) — Look up commands, flags and access requirements.

## Read with curl

Every guide has a Markdown file. Use `/index.md` for this page or replace the trailing slash on a guide with `.md`. These links work without JavaScript.

```bash
curl -fsSL https://docs.canonry.ai/cli.md
curl -fsSL https://docs.canonry.ai/llms.txt
```

Browse the [docs directory](/directory) or fetch [all page URLs as JSON](/directory.json). See the [REST API](/api), [MCP tool catalog](/tools) or [complete Markdown collection](/llms-full.txt).

## About this edition

These docs cover the [MIT-licensed Canonry project](https://github.com/Canonry/canonry). You provide the host and choose which providers to connect. Some providers charge for usage. For managed marketing services, visit [Canonry.ai](https://canonry.ai/).
