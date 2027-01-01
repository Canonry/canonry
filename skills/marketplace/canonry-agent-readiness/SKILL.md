---
name: canonry-agent-readiness
description: "Audit website agent readiness with Canonry: AI crawler access, robots rules, llms.txt, structured data, extractability, crawl coverage and internal links. Use for site and page diagnostics."
metadata:
  homepage: https://docs.canonry.ai/skills/
  repository: https://github.com/Canonry/canonry
---

# Agent readiness and technical audits

Use a configured Canonry instance. With MCP, start with `canonry_help({intent: "site readiness crawl graph", includeCatalog: true})`; use the returned tools and read any listed playbooks via `canonry_help({playbook: "<slug>"})`. Load a toolkit only if the connection offers it. With a shell, use `cnry --help` and the linked guides for current commands and JSON output. If neither is available, direct the operator to [setup](https://docs.canonry.ai/quickstart/); do not install software or request secrets automatically.

## Workflow

1. Read the saved audit runs, latest completed scan and affected page findings before suggesting a new crawl.
2. Distinguish crawler access from content readability and search indexing. Preserve crawl budget, excluded URLs and partial results instead of claiming the scan covered the whole site.
3. Prioritize concrete page and internal-link fixes using the measured finding. Draft changes for review; get approval before starting a new scan, publishing or requesting indexing.

Use stored evidence first. A skill is not permission: get approval for any live provider read, scan, sync, write, paid operation or external action, scoped to the exact target and work. Respect missing tools and refusals.

## Canonical guides

- [site health](https://docs.canonry.ai/site-health/)
- [indexing](https://docs.canonry.ai/indexing/)
