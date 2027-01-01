# All features and integrations

Canonry is a self-hosted AEO and AI SEO platform for agents and operators. Use this map to find an integration, its capabilities and the relevant CLI, REST or MCP reference. The [docs directory](/directory) lists every guide and reference page.

{{catalogs}}

## AI visibility, research and competitors

Track brand mentions in answer prose separately from citations in source links, compare sentiment, discover queries and see which competitors appear instead.

- **Direct answer providers:** [OpenAI (ChatGPT)](/providers/openai), [Google Gemini](/providers/gemini), [Anthropic Claude](/providers/claude), [Perplexity](/providers/perplexity), [Meta Muse](/providers/muse), [OpenRouter](/providers/openrouter) and [local OpenAI-compatible models](/providers/local) such as Ollama, LM Studio and vLLM.
- **Browser and hosted answer services:** ChatGPT browser capture ([CDP CLI](/cli/cdp), [REST](/api/cdp)); [Cloro](/providers/cloro) for ChatGPT, Gemini, Google AI Mode and Bing AI Mode; [DataForSEO](/providers/dataforseo) for ChatGPT, Gemini and Google AI Mode; [Exa](/providers/exa) and [Parallel](/providers/parallel). Configure each supported route explicitly, in project setup or from the CLI. [Provider setup and model selection](/providers).
- **Mention, citation and competitor evidence:** [Tracked queries](/query-visibility), [competitor landscapes](/competitor-landscape), [answer analysis](/analysis) and [JSON exports](/guides/ai-visibility-json). CLI: [answer mentions](/cli/answer-mentions), [citations](/cli/citations), [visibility stats](/cli/visibility-stats), [competitors](/cli/competitor). REST: [analytics](/api/analytics), [competitors](/api/competitors), [exports](/api/exports). MCP: [monitoring](/tools/monitoring).
- **Sentiment:** [TypeSafe/Jev or an OpenRouter evaluator](/sentiment). CLI: [sentiment](/cli/sentiment). REST: [sentiment](/api/sentiment). MCP: [monitoring](/tools/monitoring).
- **Discovery and research:** [Query discovery](/discovery), saved experiments, snapshots and topics. CLI: [discover](/cli/discover), [research](/cli/research), [snapshot](/cli/snapshot), [topics](/cli/topics). REST: [discovery](/api/discovery), [research](/api/research), [snapshot](/api/snapshot). MCP: [discovery](/tools/discovery).

## Markets and portfolios

Compare properties, brands, locations and markets with separate branded and non-brand measurement. Map the right pages and queries to each property, identify gaps and [compare AI answers by city](/guides/multi-location).

- Guide: [Markets and portfolios](/portfolios).
- CLI: [project](/cli/project), [measurement plans](/cli/measurement-plan), [queries](/cli/query), [runs](/cli/run).
- REST: [projects](/api/projects), [measurement plans](/api/measurement-plans), [queries](/api/queries), [runs](/api/runs).
- MCP: [setup](/tools/setup), [monitoring](/tools/monitoring).

## Organic search, indexing and site audits

- **Google Search Console:** One-click read-only Google sign-in (no Google Cloud project), [Search performance, generative AI, Discover, News, image and video impressions saved by day and month, AI impressions per page, platform properties, indexing and sitemap inspections](/google-search-console-setup), and the [structured data problems Google names](/google-search-console-setup#structured-data-problems). CLI: [google](/cli/google). REST: [google](/api/google). MCP: [gsc](/tools/gsc).
- **Bing Webmaster Tools and IndexNow:** One-click read-only Bing sign-in, [Search and index coverage, new and lost links](/bing-webmaster-setup), [indexing and page submissions](/indexing) and [sitemaps](/cli/sitemaps). CLI: [bing](/cli/bing), [indexnow](/cli/indexnow). REST: [bing](/api/bing), [indexnow](/api/indexnow), [sitemaps](/api/sitemaps). MCP: [bing](/tools/bing), [gsc](/tools/gsc).
- **DataForSEO:** [Keyword demand, organic rankings by market, competitors and gaps](/seo-data). CLI: [seo](/cli/seo), [organic evidence](/cli/organic-evidence). REST: [seo](/api/seo). MCP: [seo](/tools/seo).
- **Common Crawl:** Backlink and referring-domain evidence. CLI: [backlinks](/cli/backlinks). REST: [backlinks](/api/backlinks). MCP: stored backlink reads in [setup](/tools/setup). Workspace release downloads and refreshes have separate access requirements.
- **Agent Readiness:** [Audit page and site structure, crawlability, technical findings and graph evidence](/site-health). CLI: [agent-readiness](/cli/agent-readiness). REST: [agent-readiness](/api/agent-readiness). MCP: [monitoring](/tools/monitoring).

## Server-side AI traffic

Connect [Cloudflare](/cloudflare-traffic-setup), [Cloud Run](/server-traffic#connecting-a-cloud-run-source), [Vercel](/server-traffic#connecting-a-vercel-source) and [WordPress traffic logs](/server-traffic#connecting-a-wordpress-source), or [import nginx and Apache logs](/server-traffic#importing-an-access-log). Distinguish AI crawler requests, user-triggered assistant fetches, referral arrivals and visitor journeys. [Compare server traffic with cited answers by page and engine](/guides/crawlers-citations-referrals).

The Cloudflare Worker [verifies signed requests](/cloudflare-traffic-setup#web-bot-auth) from Grok Bot, YouBot and ExaSearchBot.

- CLI: [traffic](/cli/traffic), [journeys](/cli/journeys).
- REST: [traffic](/api/traffic).
- MCP: [traffic](/tools/traffic).

## Website analytics and conversions

- **Google Analytics 4:** One-click read-only Google sign-in, [AI and social referrals, attribution, landing-page and conversion evidence](/google-analytics-setup). CLI: [ga](/cli/ga). REST: [ga4](/api/ga4). MCP: [ga](/tools/ga).
- **Amplitude:** [Web analytics provider setup](/web-analytics/amplitude), aggregate AI referrals by engine, date and landing page. CLI: [web-analytics](/cli/web-analytics). REST: [web-analytics](/api/web-analytics). MCP: [web-analytics](/tools/web-analytics) for reads and sync; secret-bearing connect and disconnect stay on CLI and REST.
- [Read traffic through to conversions](/traffic). A server-side assistant fetch is not a website visit, and a visit is not proof of a sale.

## Content, CMS and local operations

- **Content intelligence:** Find gaps, [prepare briefs](/cli/content), inspect [insights](/cli/insights) and source ownership. CLI: [content](/cli/content), [source owners](/cli/source-owners). REST: [content](/api/content), [intelligence](/api/intelligence). MCP: [monitoring](/tools/monitoring).
- **WordPress:** [Connect and inspect pages](/wordpress-setup), manage approved metadata, JSON-LD, staging and publishing changes. Guide: [WordPress publishing](/wordpress) and [Elementor MCP](/aero/wordpress-elementor-mcp). CLI: [wordpress](/cli/wordpress). REST: [wordpress](/api/wordpress). MCP: [wordpress](/tools/wordpress).
- **Webflow:** [Connect, review and release CMS content](/webflow-setup), compare site snapshots and stage edits. CLI: [webflow](/cli/webflow). REST: [webflow](/api/webflow). MCP: [webflow](/tools/webflow).
- **Social post stats:** [Connect a Facebook Page and keep each post's views, clicks, reactions, comments and shares over time](/social-stats). Reading only. CLI: [social-stats](/cli/social-stats). REST: [social-stats](/api/social-stats). MCP: [social-stats](/tools/social-stats) for reads and sync; connect and disconnect stay on CLI and REST.
- **Google Business Profile and Google Places:** [Local listing performance, keywords, bookings, lodging attributes and public Places enrichment](/business-profile), plus [posts, reviews and review events](/google-business-posts-and-review-events). CLI: [gbp](/cli/gbp). REST: [gbp](/api/gbp). MCP: [gbp](/tools/gbp).

## Paid media and conversion tracking

- **OpenAI / ChatGPT Ads:** Inspect account and campaign performance, conversion pixels, geographic targeting and guarded campaign lifecycle operations. CLI: [ads](/cli/ads). REST: [ads](/api/ads). MCP: [ads](/tools/ads).
- **Google Ads and Google Tag Manager:** [Connect, read and audit campaign goals and live/draft tag graphs](/google-marketing). Google Ads and GTM provider reads are read-only. CLI: [google-ads](/cli/google-ads), [gtm](/cli/gtm). REST: [google-ads](/api/google-ads), [gtm](/api/gtm), [google-marketing](/api/google-marketing). MCP: [google-ads](/tools/google-ads), [gtm](/tools/gtm).
- **Conversion integrity:** [Declare and check conversion contracts across Google Ads and Tag Manager](/ads-workflows). CLI: [conversion-tracking](/cli/conversion-tracking). REST: [conversion-tracking](/api/conversion-tracking). MCP: [conversion-tracking](/tools/conversion-tracking).

## Agent automation and operator controls

- **AI agents:** Where enabled, reconnect to the shared [MCP gateway](/mcp) to allow changes, or add a separate action connection. [Codex, Claude Code, MCP clients and shell-capable agents](/agents), [native plugins](/plugins), [agent skills](/skills) and [Aero](/aero) with project-scoped memory. CLI: [agent](/cli/agent), [mcp](/cli/mcp), [skills](/cli/skills). REST: [agent](/api/agent), [mcp](/api/mcp). MCP: [core](/tools/core), [agent](/tools/agent).
- **Scheduling and webhooks:** [Schedule sweeps, batches and per-integration refreshes](/handbook#integration-refresh-schedules), receive [event notifications](/cli/notify), including [new Search Console structured data problems](/google-search-console-setup#structured-data-problems) (`search-console.issue.new`), and compare [trends](/cli/trends). CLI: [schedule](/cli/schedule), [notify](/cli/notify). REST: [schedules](/api/schedules), [notifications](/api/notifications), [trends](/api/trends). MCP: [setup](/tools/setup), [monitoring](/tools/monitoring).
- **Monitoring and administration:** Inspect run history, [diagnose setup and data health](/cli/doctor), [deploy with Docker Compose, Fly.io or Render](/deployment#docker), and manage API credentials and users. CLI: [settings](/cli/settings), [key](/cli/key), [user](/cli/user), [doctor](/cli/doctor). REST: [settings](/api/settings), [keys](/api/keys), [users](/api/users), [doctor](/api/doctor). MCP: [core](/tools/core), [setup](/tools/setup), [monitoring](/tools/monitoring) for supported calls.

## Complete machine-readable catalogs

The reference is generated from the registered code in this source version: [CLI command catalog](/cli.json), [REST OpenAPI specification](/openapi.json) and [MCP tool catalog](/tools.json). Read the operation's access class and required scopes before calling it. Stored reads, live provider calls and writes have different effects; availability varies by configuration and granted access. Not every action is exposed through every interface.

- [CLI reference](/cli) · [REST reference](/api) · [MCP tools by tier](/tools)
- [Agent documentation index](/llms.txt) · [JSON directory](/directory.json)
