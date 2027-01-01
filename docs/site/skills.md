# Agent skills

Canonry comes with 20+ agent playbooks and guides, packaged in two installable skills: **Canonry** for operations and **Aero** for analysis. Agents load the guides when the work calls for them, rather than loading everything at once.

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

## Check available skills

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
