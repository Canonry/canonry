<h1 align="center">
  <a href="https://canonry.ai"><img src="https://raw.githubusercontent.com/Canonry/canonry/main/apps/web/public/apple-touch-icon.png" alt="Canonry" width="64" valign="middle" /></a> Canonry
</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/@canonry/canonry"><img src="https://img.shields.io/npm/v/@canonry/canonry?style=flat&amp;label=npm&amp;color=D93F45" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/@canonry/canonry"><img src="https://img.shields.io/npm/dt/@canonry/canonry?style=flat&amp;label=downloads&amp;color=D93F45" alt="Total npm downloads" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-D93F45?style=flat" alt="License: MIT" /></a>
  <a href="https://discord.gg/8K9yY7GywJ"><img src="https://img.shields.io/badge/Discord-5865F2?logo=discord&amp;logoColor=white" alt="Join the Canonry Discord" /></a>
  <a href="https://x.com/canonry_ai"><img src="https://img.shields.io/badge/X-000000?logo=x&amp;logoColor=white" alt="Follow Canonry on X" /></a>
  <img src="https://img.shields.io/badge/API%20%7C%20CLI%20%7C%20MCP%20%7C%20Web-4493F8?style=flat-square" alt="Interfaces: REST API, CLI, MCP, and web dashboard" />
</p>

<p align="center">
  <strong>Open-source AI visibility tracker for agents and teams.</strong><br/>
  Track when ChatGPT, Claude, Gemini and Perplexity mention your brand or cite your site. Give your agent the evidence to investigate gaps, draft fixes for review and check what changed.<br/>
  <sub>MIT · Self-hosted · Bring your own keys · CLI, REST API and MCP</sub>
</p>

<h3 align="center"><a href="https://custom-demo.canonry.ai/projects/summit-roofing"><ins>Try the live demo</ins></a> &nbsp;·&nbsp; <a href="#quick-start"><ins>Quick start</ins></a></h3>

<p align="center">
  <a href="https://custom-demo.canonry.ai/projects/summit-roofing"><picture><source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/readme/hero-mobile.png" /><img src="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/readme/hero.png" alt="Canonry dashboard: AI answers over time, with the share of non-brand answers that mention the brand for Claude, Gemini, and OpenAI, with sample data" width="100%" /></picture></a>
</p>

<a id="explore-the-evidence"></a>
<a id="add-ai-visibility-when-you-need-it"></a>

## Features

### Built from the start for Agents

Use Canonry for AEO/GEO + SEO and even performance marketing. Your agent can compare AI answers with Search Console, GA4 and server logs, then propose a change backed by the original answers and links. The dashboard, CLI, MCP server and plugins share one REST API. Available actions depend on the connection and its permissions.

- **REST API:** every dashboard number has a typed endpoint under `/api/v1`. The full OpenAPI spec is at `GET /api/v1/openapi.json`. [API →](#self-hosting-and-api)
- **CLI:** the same calls as `cnry <command> --format json`, for scripts and shell agents. [CLI →](skills/canonry/references/canonry-cli.md)
- **MCP and plugins:** use the local MCP server with Claude Code or Codex, or read stored evidence from a [connected hosted workspace](plugins/canonry-remote/README.md). [MCP →](docs/mcp.md) · [Plugin →](docs/plugins.md)

### AI Visibility

Track brand mentions and citations by query and answer engine. Compare your share of mentions and citations on non-brand queries, then open the answers behind the numbers. [JSON and CSV exports](docs/guides/ai-visibility-json.md#fields-in-each-record) show when an answer referred to a different company with the same name. [Docs →](docs/query-visibility.md)

<a href="https://custom-demo.canonry.ai/projects/summit-roofing"><picture><source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/readme/ai-visibility-mobile.png" /><img src="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/readme/ai-visibility.png" alt="Where competitors are winning: mention share against two competitors, mention and citation gaps, and mentioned and cited counts by engine, with sample data" width="100%" /></picture></a>

### Google AI Performance

See clicks, impressions, and click-through rate from Google's generative AI features in Search and Discover. Track AI's share of overall traffic and compare your website with verified YouTube, Instagram, TikTok, and X profiles.

After you connect Search Console, open **Search engines → Google → AI performance** in your project. Instance administrators and full-instance wildcard keys can also read the report through `cnry google report`, the REST API, or MCP. [Search Console setup and examples →](docs/google-search-console-setup.md#ai-and-platform-performance)

### Server-Side AI Traffic

Connect a [live traffic source](skills/canonry/references/server-side-traffic.md) or import several nginx or Apache Combined logs at once in **Traffic → Connect a source → Access-log files**. The dashboard reads plain text and gzip files in order and reports duplicates for each file. From the CLI, run `cnry traffic import my-site --file access.log.2.gz` once per file.

Which pages does ChatGPT cite, crawl, or send visitors to? Run `cnry traffic pages my-site --engine chatgpt` to see crawler visits, assistant fetches, referral arrivals, and cited answers side by side. Omit `--engine` for all engines. [Compare traffic and citations by page →](docs/guides/crawlers-citations-referrals.md)

<a href="skills/canonry/references/server-side-traffic.md"><picture><source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/readme/traffic-mobile.png" /><img src="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/readme/traffic.png" alt="Server traffic for the last 24 hours: 105 AI crawler visits, 35 AI user fetches, and 46 AI referral sessions, with an hourly chart, with sample data" width="100%" /></picture></a>

<a id="site-health"></a>

### Agent Readiness

A site audit for AI agents. Crawl your site and score how well agents and answer engines can reach, read, and cite each page: AI crawler access, `llms.txt`, structured data, extractable content, and more. Each finding lists the pages it affects, and a map shows the internal links between pages. [Docs →](skills/canonry/references/canonry-cli.md#agent-readiness) · [Audit engine →](https://github.com/Canonry/agent-readiness)

<a href="skills/canonry/references/canonry-cli.md#agent-readiness"><picture><source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/readme/site-health-mobile.png" /><img src="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/readme/site-health.png" alt="Site map of 205 crawled pages and the links between them, beside a list of site sections, with sample data" width="100%" /></picture></a>

<a id="seo-data"></a>

### SEO Research

Keyword volume, difficulty, organic rankings, and search gaps against competitors, powered by DataForSEO Labs. [Docs →](docs/seo-data.md)

<a href="docs/seo-data.md"><picture><source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/readme/seo-mobile.png" /><img src="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/readme/seo.png" alt="SEO page with ranked searches, top-10 count, estimated organic traffic, and a table of positions, volume, and difficulty, with sample data" width="100%" /></picture></a>

### Ads

Let your agent run ChatGPT Ads: sync campaigns and daily results, create and edit campaigns, and switch them on only after you approve. Track Google Ads spend and conversions, and check each conversion's setup across Google Ads and Tag Manager. Paid results stay separate from organic mentions and citations. [ChatGPT Ads →](skills/canonry/references/canonry-cli.md#openai-ads-chatgpt-ads) · [Google Ads →](docs/google-marketing.md)

<a href="docs/google-marketing.md"><picture><source media="(max-width: 600px)" srcset="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/readme/ads-mobile.png" /><img src="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/readme/ads.png" alt="Google Ads performance: spend, conversions, cost per conversion, a daily chart, and campaign results, with sample data" width="100%" /></picture></a>

<a id="compare-competitors-and-measure-complex-portfolios"></a>
<a id="act-on-the-evidence"></a>

**Also in the box:**

- **[Aero](skills/aero/SKILL.md)** — A built-in analyst in the dashboard that reads your evidence and explains what changed.
- **[Portfolios](skills/canonry/references/canonry-cli.md#target-measurement-plans)** — Versioned measurement plans for locations, products, or site sections. Branded and non-brand queries stay separate.
- **[Competitor landscape](docs/competitor-landscape.md)** — Mention share, mentions, and citations for you and your competitors over time.
- **[Query discovery and research](skills/canonry/references/canonry-cli.md#discovery-tracked-basket-expansion)** — Find new queries to track, or run one-off research without changing what you track.
- **[Content engine](skills/canonry/references/canonry-cli.md#content-target-dismissals)** — Finds content gaps and the pages to write or improve next, so your agent can draft them and publish to WordPress for review.
- **[Publish and index](skills/canonry/references/indexing.md)** — WordPress drafts, JSON-LD, and sitemap and URL submissions to Google and Bing.
- **[Schedules and webhooks](skills/canonry/references/canonry-cli.md#scheduling--notifications)** — Rerun checks on a schedule and send alerts to Discord, Slack, or your systems.
- **[Backlinks](skills/canonry/references/canonry-cli.md#backlinks-common-crawl)** — Common Crawl link data, queried locally with DuckDB.
- **[Sentiment](docs/sentiment.md)** — Off by default. Rates branded answers as favorable, mixed, or unfavorable.
- **Step-by-step guides** — [mentions and citations as JSON](docs/guides/ai-visibility-json.md), [AI answers by city](docs/guides/multi-location.md), [competitor citation gaps](docs/guides/competitor-citation-gaps.md), and [AI crawlers vs. citations and referrals](docs/guides/crawlers-citations-referrals.md).
- **And more** — browse the [documentation index](docs/README.md).

**An example job for your connected agent:**

> Find where competitors get cited and we don't. Use search data and the Agent Readiness audit scan to prepare a pull request or WordPress draft for review. After it ships, rerun checks and report what changed.

## How it works

<p align="center">
  <a href="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/measure-act.svg">
    <img src="https://raw.githubusercontent.com/Canonry/canonry/main/docs/images/measure-act.svg" alt="AI, search, analytics, and traffic sources feed Canonry on schedules or on demand. Historical evidence across multiple domains and portfolios runs from baseline through the latest checks. Your agent reads evidence and sends commands to Canonry tools, while using its own tools for code and content. Canonry publishes to WordPress, submits to Google and Bing, and supplies the dashboard, evidence exports, and webhooks. Site changes loop back into measurement." width="100%" />
  </a>
</p>

---

## Supported Engines

Compare direct model APIs, OpenRouter models, search answers from Exa and Parallel, and logged-out answers from [Cloro](docs/providers/answer-services/cloro.md). Select `cloro:chatgpt`, `cloro:gemini`, `cloro:aimode` (Google AI Mode), `cloro:bing-aimode` (Bing AI Mode) or `cloro:meta-ai` (Meta AI) explicitly. Each route keeps its own history. You can also capture [ChatGPT in a signed-in browser](packages/provider-cdp/AGENTS.md).

Compare those answers with [DataForSEO market rankings](docs/seo-data.md#market-rankings) for the same non-brand queries. A Google organic rank and a citation in an AI answer are separate measurements.

<p>
  <a href="https://platform.openai.com/api-keys"><kbd><img src="https://www.google.com/s2/favicons?domain=openai.com&amp;sz=64" alt="OpenAI logo" width="16" valign="middle" /> ChatGPT</kbd></a> &nbsp;
  <a href="https://console.anthropic.com/settings/keys"><kbd><img src="https://www.google.com/s2/favicons?domain=claude.ai&amp;sz=64" alt="Claude logo" width="16" valign="middle" /> Claude</kbd></a> &nbsp;
  <a href="https://aistudio.google.com/apikey"><kbd><img src="https://www.google.com/s2/favicons?domain=gemini.google.com&amp;sz=64" alt="Gemini logo" width="16" valign="middle" /> Gemini</kbd></a> &nbsp;
  <a href="https://www.perplexity.ai/settings/api"><kbd><img src="https://www.google.com/s2/favicons?domain=perplexity.ai&amp;sz=64" alt="Perplexity logo" width="16" valign="middle" /> Perplexity</kbd></a> &nbsp;
  <a href="https://dev.meta.ai/"><kbd><img src="https://www.google.com/s2/favicons?domain=meta.ai&amp;sz=64" alt="Meta logo" width="16" valign="middle" /> Meta (Muse)</kbd></a> &nbsp;
  <a href="docs/providers/openrouter.md"><kbd><img src="https://www.google.com/s2/favicons?domain=openrouter.ai&amp;sz=64" alt="OpenRouter logo" width="16" valign="middle" /> OpenRouter</kbd></a> &nbsp;
  <a href="docs/providers/answer-services/exa.md"><kbd><img src="https://www.google.com/s2/favicons?domain=exa.ai&amp;sz=64" alt="Exa logo" width="16" valign="middle" /> Exa</kbd></a> &nbsp;
  <a href="docs/providers/answer-services/parallel.md"><kbd><img src="https://www.google.com/s2/favicons?domain=parallel.ai&amp;sz=64" alt="Parallel logo" width="16" valign="middle" /> Parallel</kbd></a> &nbsp;
  <kbd>+ any OpenAI-compatible local model</kbd>
</p>

**Works with your agent:**

<p>
  <a href="docs/plugins.md#install-for-claude-code"><kbd><img src="https://www.google.com/s2/favicons?domain=claude.ai&amp;sz=64" alt="Claude Code logo" width="16" valign="middle" /> Claude Code</kbd></a> &nbsp;
  <a href="docs/plugins.md#install-for-codex"><kbd><img src="https://www.google.com/s2/favicons?domain=openai.com&amp;sz=64" alt="Codex logo" width="16" valign="middle" /> Codex</kbd></a> &nbsp;
  <a href="docs/mcp.md"><kbd><img src="https://www.google.com/s2/favicons?domain=chatgpt.com&amp;sz=64" alt="ChatGPT logo" width="16" valign="middle" /> ChatGPT</kbd></a> &nbsp;
  <a href="docs/mcp.md"><kbd><img src="https://www.google.com/s2/favicons?domain=claude.ai&amp;sz=64" alt="Claude Desktop logo" width="16" valign="middle" /> Claude Desktop</kbd></a> &nbsp;
  <kbd>+ any MCP client or shell-capable agent</kbd>
</p>

<a id="built-in-integrations-and-workflows"></a>

## Integrations

Connect the sources you use. Each one adds evidence or tools to the same project.

<p>
  <a href="docs/google-search-console-setup.md"><kbd><img src="https://www.google.com/s2/favicons?domain=search.google.com&amp;sz=64" alt="Google Search Console logo" width="16" valign="middle" /> Search Console</kbd></a> &nbsp;
  <a href="docs/bing-webmaster-setup.md"><kbd><img src="https://www.google.com/s2/favicons?domain=bing.com&amp;sz=64" alt="Bing logo" width="16" valign="middle" /> Bing Webmaster Tools</kbd></a> &nbsp;
  <a href="docs/google-analytics-setup.md"><kbd><img src="https://www.google.com/s2/favicons?domain=analytics.google.com&amp;sz=64" alt="Google Analytics logo" width="16" valign="middle" /> Google Analytics 4</kbd></a> &nbsp;
  <a href="docs/web-analytics/amplitude.md"><kbd><img src="https://www.google.com/s2/favicons?domain=amplitude.com&amp;sz=64" alt="Amplitude logo" width="16" valign="middle" /> Amplitude</kbd></a> &nbsp;
  <a href="skills/canonry/references/google-business-profile.md"><kbd><img src="https://www.google.com/s2/favicons?domain=business.google.com&amp;sz=64" alt="Google Business Profile logo" width="16" valign="middle" /> Business Profile</kbd></a> &nbsp;
  <a href="docs/google-marketing.md"><kbd><img src="https://www.google.com/s2/favicons?domain=ads.google.com&amp;sz=64" alt="Google Ads logo" width="16" valign="middle" /> Google Ads</kbd></a> &nbsp;
  <a href="docs/google-marketing.md"><kbd><img src="https://www.google.com/s2/favicons?domain=tagmanager.google.com&amp;sz=64" alt="Google Tag Manager logo" width="16" valign="middle" /> Tag Manager</kbd></a> &nbsp;
  <a href="docs/cloudflare-traffic-setup.md"><kbd><img src="https://www.google.com/s2/favicons?domain=cloudflare.com&amp;sz=64" alt="Cloudflare logo" width="16" valign="middle" /> Cloudflare</kbd></a> &nbsp;
  <a href="skills/canonry/references/server-side-traffic.md"><kbd><img src="https://www.google.com/s2/favicons?domain=vercel.com&amp;sz=64" alt="Vercel logo" width="16" valign="middle" /> Vercel</kbd></a> &nbsp;
  <a href="skills/canonry/references/server-side-traffic.md"><kbd><img src="https://www.google.com/s2/favicons?domain=cloud.google.com&amp;sz=64" alt="Google Cloud logo" width="16" valign="middle" /> Cloud Run</kbd></a> &nbsp;
  <a href="docs/wordpress-setup.md"><kbd><img src="https://www.google.com/s2/favicons?domain=wordpress.org&amp;sz=64" alt="WordPress logo" width="16" valign="middle" /> WordPress</kbd></a> &nbsp;
  <a href="docs/seo-data.md"><kbd><img src="https://www.google.com/s2/favicons?domain=dataforseo.com&amp;sz=64" alt="DataForSEO logo" width="16" valign="middle" /> DataForSEO</kbd></a> &nbsp;
  <a href="skills/canonry/references/canonry-cli.md#backlinks-common-crawl"><kbd><img src="https://www.google.com/s2/favicons?domain=commoncrawl.org&amp;sz=64" alt="Common Crawl logo" width="16" valign="middle" /> Common Crawl</kbd></a> &nbsp;
  <a href="skills/canonry/references/canonry-cli.md#openai-ads-chatgpt-ads"><kbd><img src="https://www.google.com/s2/favicons?domain=chatgpt.com&amp;sz=64" alt="ChatGPT logo" width="16" valign="middle" /> ChatGPT Ads</kbd></a>
</p>

---

## Quick start

### Inspect AI answers without an API key

[Open the live demo](https://custom-demo.canonry.ai/projects/summit-roofing) or run the same [read-only demo](docs/public-demo.md) locally. It uses fictional data, makes no provider calls and leaves your existing projects alone.

```sh
npm install -g @canonry/canonry
cnry demo
```

Open [Summit Roofing](http://127.0.0.1:4188/projects/summit-roofing) or have your agent read the sample report from a second terminal.

```sh
curl -fsS 'http://127.0.0.1:4188/api/v1/projects/summit-roofing/visibility-report?queryClass=non-brand' \
  | node -p "JSON.stringify(JSON.parse(require('node:fs').readFileSync(0, 'utf8')).populations[0].summary, null, 2)"
```

Try this prompt with the returned JSON.

> Compare `mentionCoverage` and `citationCoverage` in the non-brand summary. How often did the answers name Summit Roofing? How often did their sources link to its site? Report each numerator and denominator separately.

A mention is a name in the answer text. A citation is a link to the site in the sources. Either can happen without the other. Stop the demo with Ctrl+C.

### Check one real query

**Fresh install only.** After installing the CLI, export `GEMINI_API_KEY` in a private terminal. Keep it and the local API key printed by `bootstrap` out of chat. If you already use Canonry, skip this block and select a configured provider on your running server. Running `bootstrap` with new credentials can replace saved provider settings.

```sh
cnry bootstrap
cnry start
```

Replace the brand, public domain and query with yours. Use a single query without commas because `--queries` splits on commas. Leave the brand out to test whether the engine names it unprompted. This [one-off snapshot](skills/canonry/references/canonry-cli.md) fetches the site and can spend Gemini quota on both the answer and analysis. It creates no project. Agents should get approval for the site and provider work first.

```sh
cnry snapshot "Canonry" --domain canonry.ai --provider gemini \
  --queries "Which open-source tools track AI brand mentions and citations?" --format json
```

Inspect `queryResults[].providerResults[]` for errors before reading `mentioned` and `cited`. When `citationMeasured` is false, the citation result is unknown. For recurring checks, [create a project](#on-your-own) and add tracked queries. Stop a background server you started with `cnry stop` when finished.

<a id="or-use-any-shell-capable-coding-agent"></a>

### With your agent

For a site audit without a provider key, paste this into Claude Code, Codex or any shell-capable coding agent.

<details>
<summary>Copy the first-time setup request</summary>

```text
Help me set up Canonry for my public site.

Use the official Canonry docs:
- Agent quickstart: https://github.com/Canonry/canonry#or-use-any-shell-capable-coding-agent
- CLI reference: https://github.com/Canonry/canonry/blob/main/skills/canonry/references/canonry-cli.md
- Plugin setup: https://github.com/Canonry/canonry/blob/main/docs/plugins.md
- MCP setup: https://github.com/Canonry/canonry/blob/main/docs/mcp.md

Pick one path and stay on it. Use connected Canonry tools (plugin or MCP) only if you have them and I have not pointed you at a specific install. A connected tool runs in its own process and never sees `CANONRY_CONFIG_DIR`, `CANONRY_PORT`, or anything else you export in a shell, so it always acts on my default install. If I named a config directory, a port, or a sandbox, that is the shell path: use `cnry` and tell me which path you chose. Never mix the two in one run, and never create a duplicate project. The `cnry` and `canonry` commands are interchangeable.

1. Ask for my public domain, country, and language. Do not create or scan anything yet. Country and language are only applied when a project is created, so if you reuse an existing project, report its country and language instead of changing them.
2. Shell path only: confirm `cnry` is on PATH, then run `cnry --version`. If Canonry is missing, propose `npm install -g @canonry/canonry` and wait for approval. Then run `cnry doctor --format json`, which is the command that says whether config, database, and server are in place. `cnry --version` does not read config and succeeds on a completely unconfigured install, so it cannot answer this. If config is missing, run `cnry bootstrap` yourself: it is not interactive, takes about a second, and is safe to rerun. Do not hand it to me and wait. The interactive command is `cnry init`, which is optional provider and OAuth setup that Agent Readiness does not need. Bootstrap prints an API key, so do not repeat its output back to me, and never ask me to paste passwords, API keys, OAuth credentials, or command output.
3. Confirm the API is reachable. `cnry doctor --format json` reports it, and any project read exits non-zero with `CONNECTION_ERROR` when it is not. If it is unreachable, propose `cnry start` and wait for approval. Use `cnry start`, which is the background daemon, and not `cnry serve`, which runs in the foreground and will block you until I stop it, even though some error messages suggest it. Stop anything you started with `cnry stop`.
4. List projects with the connected project tool or `cnry project list --format json`, and reuse one whose domain matches. Confirm the proposed name is not already assigned to a different domain. If no project matches, show the exact create operation and wait for approval. For the selected project, look up its newest scan with `cnry runs <project> --kind site-audit --limit 1 --format json`. Use that run id for progress, score and findings. For a queued or running scan, follow its progress until it finishes. For a completed or partial scan, check `hasData` and `pagesAudited` in its scorecard. If it scored pages, use its results in step 6. If the scan failed, was cancelled, or finished without scoring a page, report its status and any recorded reason, then propose a fresh scan in step 5. If no scan exists, go straight to step 5.
5. Propose a bounded Agent Readiness audit scan: `--max-pages 100` for a first look, plus whether dead-link checking is on (it is off unless you pass `--check-dead-links`). Show the connected operation or the exact `cnry agent-readiness run <project> --max-pages 100 --wait --format json` command with the project name filled in, and wait for separate approval before scanning. `--wait` polls for up to 15 minutes and returns the run id, status and any recorded diagnostic. If the status it returns is still `queued` or `running`, the scan has not finished: do not rerun it or report results, poll `cnry agent-readiness progress <project> --run-id <run-id> --format json` until it is terminal. If `--wait` outruns your own tool timeout first, recover the run id with `cnry runs <project> --kind site-audit --limit 1 --format json`, which returns the newest scan whatever its status, and poll the same way.
6. When the run is `completed` or `partial`, read `cnry agent-readiness overview <project> --run-id <run-id> --format json` first. Read `termination` and `complete` from that overview. Then read `cnry agent-readiness score <project> --run-id <run-id> --format json` and `cnry agent-readiness page-scores <project> --run-id <run-id> --sort score-asc --limit 10 --format jsonl`. Read `cnry agent-readiness issues <project> --run-id <run-id> --limit 3 --format json` and summarize the findings, affected pages and any recorded fix. Mention any sites that the scan could not reach. Tell me the termination reason in plain words and whether the scan covered the whole site or stopped at a page, link, depth, or time limit. A `partial` run may have scored fewer pages or none. Report how many were scored and never present it as a full-site result. If it stopped early, the fix depends on the reason, so say which: a page or depth limit needs a larger budget, a time limit needs a smaller scan (a lower `--max-pages` or `--max-depth`). If the scan failed or scored no pages, tell me the recorded reason and next step from `cnry agent-readiness progress <project> --run-id <run-id> --format json`. If there is no recorded cause, say so. Report cancellations separately.
7. Summarize only completed evidence, then propose AI Visibility setup. Ask before you add queries, connect providers, start a provider-backed or quota-consuming run, edit files, or publish.
```

</details>

### With the plugin

```bash
# Claude Code
claude plugin marketplace add Canonry/canonry
claude plugin install canonry@canonry

# Codex
codex plugin marketplace add Canonry/canonry
codex plugin add canonry@canonry
```

You can also [connect an MCP client](docs/mcp.md) to your Canonry instance. Configure it to launch `canonry-mcp --stored-only`, then ask “Which answers cited a competitor but didn’t cite our domain?” This mode uses saved data and disables live requests and writes. See the [Agent Plugin guide](docs/plugins.md) for setup.

[![Canonry MCP server on Glama](https://glama.ai/mcp/servers/Canonry/canonry/badges/score.svg)](https://glama.ai/mcp/servers/Canonry/canonry)

If your agent already has access to `cnry` or Canonry's MCP server, you can install just the [Canonry skill](skills/canonry/SKILL.md) with the [skills CLI](https://skills.sh/). It adds instructions for tasks like comparing citations across locations. It doesn't install the server.

```bash
npx skills add Canonry/canonry --skill canonry
```

<a id="get-a-page-health-baseline"></a>

### On your own

Skip this install and startup block if your server is already running, including after `cnry start` above.

```bash
npm install -g @canonry/canonry
cnry bootstrap
cnry serve
```

Then open [http://127.0.0.1:4100/setup](http://127.0.0.1:4100/setup) and follow the setup to scan your site. The crawl saves an Agent Readiness baseline. AI Visibility is optional and has a separate setup.

<details>
<summary>Scan and read results from the terminal</summary>

With the server running, create a project and start a bounded scan in a second terminal.

```bash
cnry project create my-site --domain example.com --country US --language en
cnry agent-readiness run my-site --max-pages 100 --wait --format json
```

Read the run ID and status from the output. If the status is `completed` or `partial`, read evidence from that run:

```bash
cnry agent-readiness score my-site --run-id <run-id> --format json
cnry agent-readiness page-scores my-site --run-id <run-id> --sort score-asc --limit 10 --format jsonl
```

`--wait` polls for up to 15 minutes. If the scan remains active, use `cnry agent-readiness progress <project> --run-id <id> --format json`.
If the scan fails or is cancelled, read the error with `cnry run show <run-id> --format json`.

</details>

<details>
<summary>Configure a provider and run visibility checks</summary>

For an existing project, configure a provider with your own key.

| Provider | Key source | Environment variable |
|---|---|---|
| Gemini | [Google AI Studio](https://aistudio.google.com/apikey) | `GEMINI_API_KEY` |
| OpenAI | [OpenAI Platform](https://platform.openai.com/api-keys) | `OPENAI_API_KEY` |
| Meta (Muse) | [Meta Model API](https://dev.meta.ai/) | `MUSE_API_KEY` |
| Claude | [Anthropic Console](https://console.anthropic.com/settings/keys) | `ANTHROPIC_API_KEY` |
| Perplexity | [Perplexity settings](https://www.perplexity.ai/settings/api) | `PERPLEXITY_API_KEY` |
| [OpenRouter](docs/providers/openrouter.md) | [OpenRouter keys](https://openrouter.ai/keys) | `OPENROUTER_API_KEY` |
| [Cloro](docs/providers/answer-services/cloro.md) | [Cloro dashboard](https://dashboard.cloro.dev/api-keys) | `CLORO_API_KEY` |
| [Exa](docs/providers/answer-services/exa.md) | [Exa dashboard](https://dashboard.exa.ai/api-keys) | `EXA_API_KEY` |
| [Parallel](docs/providers/answer-services/parallel.md) | [Parallel platform](https://platform.parallel.ai) | `PARALLEL_API_KEY` |
| Local model | Any OpenAI-compatible endpoint | `LOCAL_BASE_URL` |

For Cloro, select a profile explicitly, for example `cnry run my-site --provider cloro:aimode --wait` after adding queries. This uses Cloro credits. An unfiltered run does not automatically include connected answer services.

Add the queries that matter to your project:

```bash
cnry query add my-site "your first query" "your second query"
cnry run my-site --wait
cnry visibility-stats my-site --by-provider
```

</details>

<a id="why-we-use-model-providers-apis-directly-not-a-router"></a>

<details>
<summary>Direct APIs, OpenRouter, and search answer services</summary>

Canonry supports direct model APIs, OpenRouter, and search answer services such
as Cloro, Exa and Parallel. Direct adapters retain the search and grounding details
each provider exposes. OpenRouter offers multiple models through one key. Exa
and Parallel search the web and return answers with source evidence.

Each direct engine, OpenRouter model route, and service profile keeps separate
results and history. The same model through different APIs can return different
answers and citation evidence. Canonry measures brand mentions separately from
source citations and keeps missing evidence unknown.

[Provider guides](docs/providers/README.md) describe the evidence and limits of
each integration.

</details>

<details>
<summary>Discover questions or run one-off research</summary>

**Expand your tracked questions.** Run `cnry discover run <project> --icp "..."`. This does not change the tracked questions.
Preview a completed session with `cnry discover promote preview <project> <session-id>`. Promote only after approval.

**Research without changing tracking.** Run `cnry research run <project> "query one" "query two" --wait`.
For a configured portfolio destination, select one `--market <key>` or `--property <key>`; Canonry saves the destination with the answers without changing the query. Add paired `--template-id <id> --template-version <version>` only to preserve an already-expanded template's provenance. Research never adds queries to the tracked questions.

</details>

<a id="if-you-get-stuck"></a>

<details>
<summary>Troubleshoot installation, scans, and visibility results</summary>

| Problem | Next step |
|---|---|
| Agent Readiness audit scan is still active | Read exact counters with `cnry agent-readiness progress <project> --run-id <id> --format json`. |
| Agent Readiness audit scan failed | Read the error with `cnry run show <run-id> --format json`. Read the last phase and counters with the progress command. |
| No visibility results | Inspect existing work with `cnry runs <project> --format json`, then `cnry run show <run-id> --format json`. This does not start another paid run. |
| `npm install` fails on `node-gyp` | Install build tools for `better-sqlite3` ([guide](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/troubleshooting.md)). |

</details>

<a id="deployment-and-trust-boundary"></a>
<a id="technical-surface"></a>

## Self-hosting and API

Canonry is single-tenant. Run one instance for one operator or team. Keep unrelated teams on separate instances.

The CLI and REST API are the primary interfaces. They expose measurements, diagnoses, actions, evidence exports, and schedules.
OpenAPI is available at `GET /api/v1/openapi.json`.

See the [deployment guide](docs/deployment.md) for reverse proxies, daemon mode, Docker, systemd, and Tailscale.

## Documentation

- **New to Canonry:** [Getting started: the first-run loop and questions to ask](skills/aero/references/getting-started.md)
- **Operate Canonry:** [CLI reference](skills/canonry/references/canonry-cli.md) · [Agent Plugin](docs/plugins.md) · [MCP](docs/mcp.md)
- **Use built-in Aero:** [Setup and analysis workflows](skills/aero/SKILL.md)
- **Understand the system:** [Architecture](docs/architecture.md) · [Data model](docs/data-model.md)
- **Install standalone agent skills:** `cnry skills install` ([guide](skills/canonry/SKILL.md))
- **Browse all guides:** [Documentation index](docs/README.md)

---

<a id="support"></a>

## Community &amp; Support

- **Discord:** Join the community on **[Discord](https://discord.gg/8K9yY7GywJ)** for help and questions.
- **Twitter / X:** Follow **[@canonry_ai](https://x.com/canonry_ai)** for updates.
- **YouTube:** Watch [Canonry product walkthroughs](https://www.youtube.com/@Canonry_AI).
- **Feedback &amp; Ideas:** Missing something? [Open an issue](https://github.com/Canonry/canonry/issues).
- **Show Support:** [Star](https://github.com/Canonry/canonry) this repo to follow along.

---

## Contributing

```bash
git clone https://github.com/Canonry/canonry.git && cd canonry
pnpm install
```

For local agent work, run tests only after changes are finalized and ready for push or review.
`pnpm verify` is optional locally. See [CONTRIBUTING.md](./CONTRIBUTING.md) and the [testing guide](docs/testing.md).

<a href="https://github.com/Canonry/canonry/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=Canonry/canonry" alt="Canonry contributors" />
</a>

## License

[MIT](./LICENSE), starting with Canonry 5.0.0. Use, modify, self-host, redistribute, and build commercial products with Canonry. Keep the copyright and permission notice with copies or substantial portions of the software.

Earlier releases retain their original licenses, including any future-license grants. Dependencies and bundled assets retain their own licenses; see [third-party notices](packages/canonry/THIRD_PARTY_NOTICES.md).
