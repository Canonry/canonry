---
name: canonry-google-ads
description: "Analyze Google Ads, Google Tag Manager (GTM), conversion tracking and organic versus paid marketing evidence using Canonry. Use to inspect spend, campaign goals, conversion actions, tag configuration and measurement integrity."
metadata:
  homepage: https://docs.canonry.ai/skills/
  repository: https://github.com/Canonry/canonry
---

# Google Ads and conversion measurement

Use a configured Canonry instance. With MCP, start with `canonry_help({intent: "integrations", includeCatalog: true})`; use the returned tools and read any listed playbooks via `canonry_help({playbook: "<slug>"})`. Load a toolkit only if the connection offers it. With a shell, use `cnry --help` and the linked guides for current commands and JSON output. If neither is available, direct the operator to [setup](https://docs.canonry.ai/quickstart/); do not install software or request secrets automatically.

## Workflow

1. Read saved Google Ads and GTM connection status and snapshots. Select the correct project, customer and container before comparing conversion evidence.
2. Compare the declared conversion contract, effective Ads action/goals and GTM tags/triggers. Separate static consistency from observed events and conversion receipts; missing runtime evidence is not a pass.
3. Compare paid spend/conversions with organic search and AI-referred evidence without merging denominators. Get approval for live discovery or sync; do not assume Google Ads writes are supported.

Use stored evidence first. A skill is not permission: get approval for any live provider read, scan, sync, write, paid operation or external action, scoped to the exact target and work. Respect missing tools and refusals.

## Canonical guides

- [google marketing](https://docs.canonry.ai/google-marketing/)
- [ads workflows](https://docs.canonry.ai/ads-workflows/)
