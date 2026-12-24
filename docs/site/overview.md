# Open-source AEO and AI SEO Platform

Canonry is an open-source, self-hosted, agent-first AEO and AI SEO platform. Track AI mentions, citations, server-side traffic and conversions, then act.

Canonry is a marketing harness for AI agents and operators: compare search performance and markets, diagnose gaps, prepare changes and measure again.

Canonry is MIT-licensed and stores project data in SQLite on a host you control. Operators can work from the dashboard or connect Codex, Claude Code or their own agent through the CLI, REST API or MCP.

## Marketing harness for AI agents

Canonry gives agents a persistent marketing workspace, not just another mention tracker or a generic agent SDK. Project evidence and state live in shared SQLite storage on your host. Agents and operators use the same saved measurements through the CLI, REST API and MCP, with connected providers and credentials configured by the operator.

- **Observe:** collect AI answers, search data, server-side traffic, analytics and other connected evidence.
- **Diagnose:** find missed brand mentions, competitor wins, weak markets and the pages or sources behind them.
- **Act:** prepare a content brief or campaign change and use connected publishing and marketing tools, subject to access, approval and spending controls.
- **Measure:** schedule a recheck and compare what changed, without treating a crawler fetch or referral as proof of a sale.

For example, read [saved non-brand mentions](/guides/ai-visibility-json), compare the gaps with [search and traffic evidence](/guides/crawlers-citations-referrals), then draft a page improvement through [WordPress](/wordpress) or [Webflow](/webflow-setup). With approval, release the change and repeat the same measurements. Plug that workflow into a broader SEO, AEO, content, local or paid-marketing pipeline.

See [agent workflows](/agents), the [operations guide](/operations) and [architecture](/architecture) to build on the harness.

## What you can do

- **AI visibility and research:** Track [mentions, citations and competitors](/features#ai-visibility-research-and-competitors) through OpenAI (ChatGPT), Gemini, Claude, Perplexity, Meta Muse, OpenRouter, local models, ChatGPT browser capture, Cloro, Exa and Parallel. Analyze sentiment with TypeSafe/Jev or OpenRouter.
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

## About this edition

These docs cover the [MIT-licensed Canonry project](https://github.com/Canonry/canonry). You provide the host and choose which providers to connect. Some providers charge for usage. For managed marketing services, visit [Canonry.ai](https://canonry.ai/).
