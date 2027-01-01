# Canonry Docs Index

Start with the [architecture diagrams](architecture.md) to follow a query through a run. Use the [data model](data-model.md) to trace the saved answers.

## Repo Narrative Docs

| Document | Label | Audience | Purpose |
| --- | --- | --- | --- |
| [`agent-operations/v1.md`](agent-operations/v1.md) | current, versioned | agents, operators | Canonical MCP navigation, vocabulary, workflows, authority, and safety; source for optional Codex/Claude skills |
| [`README.md`](../README.md) | current | users, operators | Product overview, quickstart and CLI examples |
| [`public-demo.md`](public-demo.md) | current | operators | Public view-only sample dashboard, isolation, and hosting |
| [`CONTRIBUTING.md`](../CONTRIBUTING.md) | current | contributors | Setup, workspace structure, and contribution rules |
| [`AGENTS.md`](../AGENTS.md) | current | Codex, Claude Code | Repo guidance optimized for Codex and Claude Code |
| [`PRODUCT.md`](../PRODUCT.md) | current | product, design, coding agents | Dashboard purpose, users, voice, and product principles |
| [`DESIGN.md`](../DESIGN.md) | current | designers, frontend contributors, coding agents | Durable dashboard hierarchy, copy, typography, controls, and review rules |
| [`dashboard-design.md`](dashboard-design.md) | design reference | product, designers, coding agents | Selected screen patterns, portfolio walkthrough, Activity example and acceptance checks |

## Current Reference And Guides

| Document | Label | Audience | Purpose |
| --- | --- | --- | --- |
| [`CODEMAP.md`](CODEMAP.md) | current | engineers, agents | Key app and package files and where to start common changes |
| [`architecture.md`](architecture.md) | current | operators, engineers | Server components, query execution, run states and follow-up work |
| [`database-scheduler-architecture.md`](database-scheduler-architecture.md) | engineering proposal | engineers | SQLite contention, scheduler recovery and a durable handoff pilot |
| [`data-model.md`](data-model.md) | current | engineers | Relationship diagrams, table groups and JSON column shapes |
| [`deployment.md`](deployment.md) | current | operators | Current deployment and runtime guidance |
| [`aero-evaluation.md`](aero-evaluation.md) | current | contributors | Analyst replay tests and offline evaluation of captured native turns |
| [`testing.md`](testing.md) | current | contributors | Validation and test workflow guidance |
| [`plugins.md`](plugins.md) | current | agent users | Portable Agent Plugin structure, client adapters, installation, coexistence, and security boundaries |
| [`mcp.md`](mcp.md) | current | operators, agent users, contributors | Stdio and hosted HTTP MCP setup, authentication, tool discovery, and access limits |
| [`chatgpt-sign-in.md`](chatgpt-sign-in.md) | current | operators | Sign in with ChatGPT for invited people, invitations, and Aero on a person's own ChatGPT plan |
| [`mcp-gateway-contract.md`](mcp-gateway-contract.md) | current | gateway engineers | Instance OAuth, identity, stored-read policy, modern/legacy transport, and synthetic integration contract |
| [`../apps/connect/README.md`](../apps/connect/README.md) | implementation | operators, reviewers | Google and Bing sign-in service for installs without their own app: routes, settings, deployment |
| [`../apps/mcp-gateway/README.md`](../apps/mcp-gateway/README.md) | implementation | operators, reviewers | Independent remote MCP gateway, encrypted routing/auth state, deployment and synthetic review procedure |
| [`seo-data.md`](seo-data.md) | current | operators, developers | Provider-neutral SEO profiles, explicit refreshes, stored evidence and host-only financial controls |
| [`report-retirement.md`](report-retirement.md) | current | operators, agents | Alternatives to the retired Report commands in Canonry 7 |
| [`competitor-landscape.md`](competitor-landscape.md) | current | operators, engineers | Pinned-first historical competitor evidence for Simple and Advanced Measurement scopes |
| [`owned-url-prefixes.md`](owned-url-prefixes.md) | current | operators, agents | Count citations to repositories, packages and other pages on shared sites |
| [`query-visibility.md`](query-visibility.md) | current | operators, contributors | Query assignments, research promotion, market scopes, and frozen visibility results |
| [`google-marketing.md`](google-marketing.md) | current | operators, agents | Google Ads and GTM setup, conversion evidence, integrity states, live-read authority, and v1 safety boundary |
| [`guides/ai-visibility-json.md`](guides/ai-visibility-json.md) | current | operators, agents | Export mentions, citations and wrong-subject verdicts, then compare branded and non-brand results |
| [`guides/multi-location.md`](guides/multi-location.md) | current | operators | Track one domain across many cities: locations, sweeps and results by location |
| [`guides/competitor-citation-gaps.md`](guides/competitor-citation-gaps.md) | current | operators, agents | Queries and exact answers where a tracked competitor is cited and the project is not |
| [`guides/crawlers-citations-referrals.md`](guides/crawlers-citations-referrals.md) | current | operators, agents | Import multiple nginx or Apache logs in the dashboard or CLI and compare traffic with cited answers by page and engine |
| [`batch-mode.md`](batch-mode.md) | current | operators, agents, engineers | Batch dispatch for scheduled and manual sweeps, eligibility, fills, cost, and data retention |
| [`providers/README.md`](providers/README.md) | current | engineers | Provider system overview, ProviderAdapter interface, how to add a provider |
| [`providers/model-selection.md`](providers/model-selection.md) | current | operators, engineers | Model selection and evidence rules for direct providers and OpenRouter |
| [`providers/gemini.md`](providers/gemini.md) | current | engineers | Gemini provider behavior and constraints |
| [`providers/openrouter.md`](providers/openrouter.md) | current | engineers | Multi-model setup, sweep identity and independent evaluator roles |
| [`providers/answer-services.md`](providers/answer-services.md) | current | engineers | Shared layer for hosted search answer services: profiles, evidence, eligibility, adding a vendor |
| [`providers/openai.md`](providers/openai.md) | current | engineers | OpenAI provider behavior and constraints |
| [`providers/muse.md`](providers/muse.md) | current | operators, engineers | Muse setup, search evidence, and model tier choice |
| [`providers/claude.md`](providers/claude.md) | current | engineers | Claude provider behavior and constraints |
| [`providers/local.md`](providers/local.md) | current | engineers | Local provider behavior and constraints |
| [`providers/perplexity.md`](providers/perplexity.md) | current | engineers | Perplexity provider behavior and constraints |
| [`google-search-console-setup.md`](google-search-console-setup.md) | current | operators | Google Search Console OAuth setup and usage |
| [`bing-webmaster-setup.md`](bing-webmaster-setup.md) | current | operators | Bing Webmaster Tools setup with an API key or a sign-in, and usage |
| [`google-analytics-setup.md`](google-analytics-setup.md) | current | operators | Google Analytics 4 setup with Google sign-in, a shared Google account or a service account, and usage |
| [`web-analytics.md`](web-analytics.md) | current | operators, engineers | Web analytics layer: AI-referral counts from a site's own analytics tool, privacy rules, adding a provider |
| [`social-stats.md`](social-stats.md) | current | operators | Your own social posts and their numbers over time: connect a Facebook Page, sync, read |
| [`web-analytics/amplitude.md`](web-analytics/amplitude.md) | current | operators | Amplitude setup: keys, region, tracked events, query plan and limits |
| [`webflow-setup.md`](webflow-setup.md) | current | operators | Connect Webflow, collect SEO evidence, and release staged CMS items |
| [`webflow-onboarding.md`](webflow-onboarding.md) | current | operators | Preview a Webflow collection schema and apply a blog mapping |
| [`wordpress-setup.md`](wordpress-setup.md) | current | operators | WordPress REST + Application Password setup, staging diffs, and manual handoff workflows |
| [`cloudflare-traffic-setup.md`](cloudflare-traffic-setup.md) | current | operators | Cloudflare Queue-pull server-side traffic: token scopes, queue + HTTP pull consumer, request-volume sizing, asset-exclusion and fail-open routes |
| [`server-side-traffic.md`](../skills/canonry/references/server-side-traffic.md) | current | operators | Cloudflare direct-push or Queue-pull and Cloud Run, WordPress, and Vercel pull-source setup, nginx/Apache access-log import, smoke tests, rollback, and troubleshooting |
| [`sentiment.md`](sentiment.md) | current | operators, contributors | Sentiment configuration, permissions, and measurement scope |

## Implementation Records

| Document | Label | Audience | Purpose |
| --- | --- | --- | --- |
| [`google-business-posts-and-review-events.md`](google-business-posts-and-review-events.md) | implementation | operators, engineers | Local Posts publication and review event contracts |
| [`sentiment-validation.md`](sentiment-validation.md) | validation record | reviewers, contributors | Sentiment validation evidence and evaluation gates |

Find new plans, product direction, and design rationale in PR descriptions.
Use the current guides and per-package `AGENTS.md` files for current behavior.
