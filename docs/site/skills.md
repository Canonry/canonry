# Agent skills

The Canonry skill gives a shell agent operating instructions. The Aero skill adds playbooks for analysis, diagnosis and reporting. A skill alone grants no access to a project. Set up the [CLI](/quickstart) or [MCP](/mcp) first.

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
