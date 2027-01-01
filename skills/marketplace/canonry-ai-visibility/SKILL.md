---
name: canonry-ai-visibility
description: "Measure and compare AI visibility (AEO, GEO, AI SEO), brand mentions, citations, share of voice and competitors across AI answer engines with Canonry. Use for recommendation gaps, answer evidence and cited sources."
metadata:
  homepage: https://docs.canonry.ai/skills/
  repository: https://github.com/Canonry/canonry
---

# AI visibility

Use a configured Canonry instance. With MCP, start with `canonry_help({intent: "mentions", includeCatalog: true})`; use the returned tools and read any listed playbooks via `canonry_help({playbook: "<slug>"})`. Load a toolkit only if the connection offers it. With a shell, use `cnry --help` and the linked guides for current commands and JSON output. If neither is available, direct the operator to [setup](https://docs.canonry.ai/quickstart/); do not install software or request secrets automatically.

## Workflow

1. Compare the same query class, market, engine/model and measurement window. Use non-brand for competitive discovery; show branded recall separately.
2. Read saved brand mentions and actual answers, then cited domains/pages separately. Show the answer count and denominator; names can overlap. A null mention or unmeasured citation is unknown, never a miss.
3. Identify queries where competitors appear and the brand does not. Use source links and answer evidence to inform a prioritized follow-up, not a guaranteed ranking improvement.

Use stored evidence first. A skill is not permission: get approval for any live provider read, scan, sync, write, paid operation or external action, scoped to the exact target and work. Respect missing tools and refusals.

## Canonical guides

- [analysis](https://docs.canonry.ai/analysis/)
- [query visibility](https://docs.canonry.ai/query-visibility/)
- [guides / competitor citation gaps](https://docs.canonry.ai/guides/competitor-citation-gaps/)
