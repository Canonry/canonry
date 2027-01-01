---
name: canonry-visibility-regression
description: "Diagnose AI visibility regressions, lost brand mentions, lost citations, competitor gains and answer-engine changes with Canonry. Use when an AEO metric dropped or an alert fired."
metadata:
  homepage: https://docs.canonry.ai/skills/
  repository: https://github.com/Canonry/canonry
---

# Diagnose AI visibility changes

Use a configured Canonry instance. With MCP, start with `canonry_help({intent: "diagnose", includeCatalog: true})`; use the returned tools and read any listed playbooks via `canonry_help({playbook: "<slug>"})`. Load a toolkit only if the connection offers it. With a shell, use `cnry --help` and the linked guides for current commands and JSON output. If neither is available, direct the operator to [setup](https://docs.canonry.ai/quickstart/); do not install software or request secrets automatically.

## Workflow

1. Inspect the latest comparable stored check and its history; establish matching engine/model, query class, market and sample scope.
2. Lead with lost brand mentions, then source citations. Open actual answers and source changes. Flag missing or failed measurements rather than recasting them as losses.
3. Cross-check stored site audits, indexing, search and traffic evidence. Label possible causes as hypotheses and propose a bounded verification; get approval before any probe or sweep.

Use stored evidence first. A skill is not permission: get approval for any live provider read, scan, sync, write, paid operation or external action, scoped to the exact target and work. Respect missing tools and refusals.

## Canonical guides

- [aero / regression playbook](https://docs.canonry.ai/aero/regression-playbook/)
- [analysis](https://docs.canonry.ai/analysis/)
