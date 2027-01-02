---
name: canonry-query-discovery
description: "Discover buyer queries and prompt opportunities for AEO with Canonry. Use for query baskets, non-brand coverage, competitor research, discovery probes, topics and candidate review."
metadata:
  homepage: https://docs.canonry.ai/skills/
  repository: https://github.com/Canonry/canonry
---

# AEO query discovery

Use a configured Canonry instance. With MCP, start with `canonry_help({intent: "measurement", includeCatalog: true})`; use the returned tools and read any listed playbooks via `canonry_help({playbook: "<slug>"})`. Load a toolkit only if the connection offers it. With a shell, use `cnry --help` and the linked guides for current commands and JSON output. If neither is available, direct the operator to [setup](https://docs.canonry.ai/quickstart/); do not install software or request secrets automatically.

## Workflow

1. Inspect the existing tracked queries and market/Property assignments first. Keep real buyer intent, branded recall and non-brand discovery separate.
2. Review saved discovery sessions and candidate evidence. Deduplicate against the current basket and flag paraphrases; live probes and embedding-assisted harvest require scoped approval.
3. Propose the final query text and exact destinations for review. Promoting queries or publishing a plan needs approval and does not authorize a sweep.

Use stored evidence first. A skill is not permission: get approval for any live provider read, scan, sync, write, paid operation or external action, scoped to the exact target and work. Respect missing tools and refusals.

## Canonical guides

- [discovery](https://docs.canonry.ai/discovery/)
- [query visibility](https://docs.canonry.ai/query-visibility/)
- [portfolios](https://docs.canonry.ai/portfolios/)
