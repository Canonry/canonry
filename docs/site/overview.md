# Open-source AEO and AI SEO Platform

Canonry is an open-source, self-hosted AEO and AI SEO platform built for agents and operators.

Run your entire AEO operation from the dashboard, CLI, REST API or MCP.

- Track AI mentions, citations and competitors across markets.
- See organic and paid performance together.
- Find gaps, make improvements and measure results.

**MIT-licensed. SQLite-backed. Your project data lives on your host.**

## Marketing harness for AI agents

Connect your marketing data in one project for a holistic view of organic and paid performance.

- **Organic:** AI visibility, [Google Search Console](/google-search-console-setup) and [search rankings](/seo-data).
- **Paid:** [Google Ads](/google-marketing) and [ChatGPT Ads](/cli/ads) campaign data.
- **Traffic and conversions:** [server-side AI traffic](/server-traffic), [GA4 and Amplitude](/features#website-analytics-and-conversions), and [Google Tag Manager conversion audits](/ads-workflows).
- **Action:** content briefs, approved [WordPress](/wordpress) and [Webflow](/webflow-setup) updates, and eligible ChatGPT Ads campaign operations.

An agent can see where your brand is missing from AI answers, compare search demand, traffic and ad performance, then recommend where to invest in content or paid campaigns. Recheck results after changes ship.

Google Ads and Tag Manager are read-only; ChatGPT Ads campaign changes use guarded operations.

See [agent workflows](/agents), the [operations guide](/operations) and [architecture](/architecture).

## What you can do

- **AI visibility and research:** Track [mentions, citations and competitors](/features#ai-visibility-research-and-competitors) through OpenAI (ChatGPT), Gemini, Claude, Perplexity, Meta Muse, OpenRouter, local models, ChatGPT browser capture, Cloro, DataForSEO, Exa and Parallel. Analyze sentiment with TypeSafe/Jev or OpenRouter.
- **Search and local visibility:** [Google Search Console AI impressions, Bing, IndexNow, DataForSEO rankings, Common Crawl backlinks and Agent Readiness](/features#organic-search-indexing-and-site-audits). Compare markets, locations, brands and properties within one portfolio; inspect Google Business Profile and Google Places evidence.
- **AI traffic and conversions:** [Server-side AI traffic](/server-traffic) from Cloudflare, Cloud Run, Vercel, WordPress and nginx/Apache logs, plus [GA4 and Amplitude](/features#website-analytics-and-conversions). Separate crawler fetches, user-triggered AI requests, referral arrivals and measured conversions.
- **Content and campaigns:** [Content briefs, WordPress, Webflow, local posts and reviews](/features#content-cms-and-local-operations); [ChatGPT Ads, Google Ads and Google Tag Manager](/features#paid-media-and-conversion-tracking). Diagnose gaps and take approved actions.
- **Agent operations:** [CLI, REST API, MCP and agent skills](/features#agent-automation-and-operator-controls) for scheduling, webhooks, monitoring, research and Aero, the built-in analyst.

{{catalogs}}

Use the [complete feature and integration map](/features) to find the guide, CLI commands, REST endpoints and MCP toolkit for each workflow. Capabilities depend on the connected providers and access you grant.

## Try it locally

Start a read-only dashboard with fictional data. You need [a supported Node.js version](/quickstart) and npm. No provider key or account is required.

```bash
npx --yes --package @canonry/canonry cnry demo
```

Open [Summit Roofing](http://127.0.0.1:4188/projects/summit-roofing) and look up **emergency roof leak repair**. Compare the names in each answer with the links below it. An answer can recommend Summit and still send the reader to a competitor.

## Choose your next step

- [Install Canonry](/quickstart) — Create a project and run your first check.
- [Self-host with Docker](/deployment#docker) — Run Compose locally or deploy to Fly.io or Render.
- [Connect an AI agent](/agents) — Work with Codex, Claude Code or another MCP client.
- [Explore all features and integrations](/features) — Find the docs and interface references for a workflow.
- [Browse the CLI](/cli) — Look up commands, flags and access requirements.

## Read with curl

Every guide has a Markdown file. Use `/index.md` for this page or replace the trailing slash on a guide with `.md`. These links work without JavaScript.

```bash
curl -fsSL https://docs.canonry.ai/cli.md
curl -fsSL https://docs.canonry.ai/llms.txt
```

Browse the [docs directory](/directory) or fetch [all page URLs as JSON](/directory.json). See the [REST API](/api), [MCP tool catalog](/tools) or [complete Markdown collection](/llms-full.txt).

## Get help on Discord

Join the [Canonry Discord](https://discord.gg/8K9yY7GywJ) for help with setup, providers, integrations and agent workflows. Include your Canonry version (`cnry --version`), the command you ran and the error you saw. Remove API keys, tokens and client data before you post.

To report a bug or request a feature, [open a GitHub issue](https://github.com/Canonry/canonry/issues). Run `cnry support` to print these links in your terminal.

## About this edition

These docs cover the [MIT-licensed Canonry project](https://github.com/Canonry/canonry). You provide the host and choose which providers to connect. Some providers charge for usage. For managed marketing services, visit [Canonry.ai](https://canonry.ai/).
