---
name: canonry-multi-market
description: "Measure AI visibility across cities, regions, brands, franchise locations, hotels or PE/VC portfolios using Canonry Advanced Properties, Targets, markets and measurement plans."
metadata:
  homepage: https://docs.canonry.ai/skills/
  repository: https://github.com/Canonry/canonry
---

# Multi-market and portfolio visibility

Use a configured Canonry instance. With MCP, start with `canonry_help({intent: "measurement", includeCatalog: true})`; use the returned tools and read any listed playbooks via `canonry_help({playbook: "<slug>"})`. Load a toolkit only if the connection offers it. With a shell, use `cnry --help` and the linked guides for current commands and JSON output. If neither is available, direct the operator to [setup](https://docs.canonry.ai/quickstart/); do not install software or request secrets automatically.

## Workflow

1. Use project overview to determine Simple versus Advanced; do not infer the mode from missing fields. For Advanced, read the published measurement plan and its scope.
2. Compare the same Property, market, Target, plan revision, engine and query class. Use the server’s returned ranking and explain excluded Properties or missing observations.
3. Identify market-specific mention gaps with counts and relevant answers; compare the evidence against traffic or indexing when connected. Get approval for plan changes and new runs separately.

Use stored evidence first. A skill is not permission: get approval for any live provider read, scan, sync, write, paid operation or external action, scoped to the exact target and work. Respect missing tools and refusals.

## Canonical guides

- [portfolios](https://docs.canonry.ai/portfolios/)
- [guides / multi location](https://docs.canonry.ai/guides/multi-location/)
