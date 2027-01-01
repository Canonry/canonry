# Agent skills

Choose from **14 agent skills**: the bundled Canonry and Aero skills, plus 12 individually installable marketing skills. Canonry and Aero contain 21 reference guides that load on demand.

A skill alone grants no access to a project. Set up the [CLI](/quickstart) or [MCP](/mcp) first.

## Browse the playbooks

| Workflow | Guides |
| --- | --- |
| Setup and operations | [First run](/aero/getting-started), [operations guide](/operations), [CLI handbook](/handbook) |
| AI visibility and research | [Answer analysis](/analysis), [query discovery](/discovery), [markets and portfolios](/portfolios), [investigate changes](/aero/regression-playbook) |
| Search and real traffic | [SEO analysis](/aero/seo-analysis), [Agent Readiness](/site-health), [server-side AI traffic](/server-traffic), [visits and conversions](/traffic), [indexing](/indexing) |
| Content, local and paid | [WordPress](/wordpress), [Elementor](/aero/wordpress-elementor-mcp), [Google Business Profile](/business-profile), [Google Ads and Tag Manager](/ads-workflows) |
| Recurring marketing work | [Orchestration](/aero/orchestration), [reports](/aero/reporting), [agent memory](/aero/memory-patterns) |

Browse all [Canonry operator guides](https://github.com/Canonry/canonry/tree/main/skills/canonry/references) and [Aero analyst playbooks](https://github.com/Canonry/canonry/tree/main/skills/aero/references). MCP-connected agents can discover and read the available analyst playbooks with `canonry_help` without installing either skill. The [operations guide](/operations) explains how.

## Install a task-specific skill

List the public repository’s skills without installing anything:

```bash
npx skills add Canonry/canonry --list
```

Install just the workflow your agent needs, for example:

```bash
npx skills add Canonry/canonry --skill canonry-ai-traffic
```

| Skill | Use it for |
| --- | --- |
| [canonry-ai-visibility](https://github.com/Canonry/canonry/tree/main/skills/marketplace/canonry-ai-visibility) | Brand mentions, citations, competitors |
| [canonry-ai-traffic](https://github.com/Canonry/canonry/tree/main/skills/marketplace/canonry-ai-traffic) | AI bots, server logs, referrals and conversions |
| [canonry-seo-research](https://github.com/Canonry/canonry/tree/main/skills/marketplace/canonry-seo-research) | SEO keywords, rankings, Search Console |
| [canonry-agent-readiness](https://github.com/Canonry/canonry/tree/main/skills/marketplace/canonry-agent-readiness) | Site and page audits |
| [canonry-query-discovery](https://github.com/Canonry/canonry/tree/main/skills/marketplace/canonry-query-discovery) | Buyer queries and prompt research |
| [canonry-multi-market](https://github.com/Canonry/canonry/tree/main/skills/marketplace/canonry-multi-market) | Locations, portfolios and measurement plans |
| [canonry-visibility-regression](https://github.com/Canonry/canonry/tree/main/skills/marketplace/canonry-visibility-regression) | Diagnose lost mentions and citations |
| [canonry-marketing-report](https://github.com/Canonry/canonry/tree/main/skills/marketplace/canonry-marketing-report) | Weekly and monthly reports |
| [canonry-content-optimization](https://github.com/Canonry/canonry/tree/main/skills/marketplace/canonry-content-optimization) | Content briefs, CMS changes and indexing |
| [canonry-google-ads](https://github.com/Canonry/canonry/tree/main/skills/marketplace/canonry-google-ads) | Google Ads, GTM and conversion integrity |
| [canonry-chatgpt-ads](https://github.com/Canonry/canonry/tree/main/skills/marketplace/canonry-chatgpt-ads) | ChatGPT Ads workflows |
| [canonry-local-seo](https://github.com/Canonry/canonry/tree/main/skills/marketplace/canonry-local-seo) | Google Business Profile and local visibility |

These skills work with an existing Canonry CLI or MCP connection. They are separate, optional installs; the npm package and portable plugin continue to bundle the two full skills. The repository also contains a development-only test-audit skill, which is not a marketing skill.

## Check bundled skills

```bash
cnry skills list --format json
```

## Install a skill

Choose one client. These commands write skill files, so review the target directory with `cnry skills install --help` and get approval before installing.

```bash
cnry skills install canonry --client codex
```

```bash
cnry skills install canonry --client claude
```

For analysis workflows, use the skill name `aero`. Check [all installation flags](/cli/skills), [Canonry operations](/operations) and [Aero playbooks](/aero).

## Work from a shell

For OpenClaw or another assistant that can run local commands, start with [a task using stored results](/agents). Check which executable, server and project the agent can reach before letting it run a live query.
