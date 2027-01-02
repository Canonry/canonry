---
name: canonry-ai-traffic
description: "Analyze server-side AI bot traffic, crawler requests, user-triggered AI fetches, AI referrals, GA4 and conversions in Canonry. Use for ChatGPT and other agent traffic, server logs and attribution."
metadata:
  homepage: https://docs.canonry.ai/skills/
  repository: https://github.com/Canonry/canonry
---

# Server-side AI traffic and attribution

Use a configured Canonry instance. With MCP, start with `canonry_help({intent: "AI traffic server logs", includeCatalog: true})`; use the returned tools and read any listed playbooks via `canonry_help({playbook: "<slug>"})`. Load a toolkit only if the connection offers it. With a shell, use `cnry --help` and the linked guides for current commands and JSON output. If neither is available, direct the operator to [setup](https://docs.canonry.ai/quickstart/); do not install software or request secrets automatically.

## Workflow

1. Check saved source status and time coverage. Separate crawler requests, user-triggered fetches and human referral visits; verified and unverified requests are not interchangeable.
2. Compare page-level traffic with stored mentions/citations. Use referral assessment for the same dates and report candidate bursts separately. A partial log is not complete coverage.
3. Use saved analytics for referred visits, return visits and conversions. Confirm conversion instrumentation before reporting zero; requests, sessions and purchases are different events.

Use stored evidence first. A skill is not permission: get approval for any live provider read, scan, sync, write, paid operation or external action, scoped to the exact target and work. Respect missing tools and refusals.

## Canonical guides

- [server traffic](https://docs.canonry.ai/server-traffic/)
- [traffic](https://docs.canonry.ai/traffic/)
- [guides / crawlers citations referrals](https://docs.canonry.ai/guides/crawlers-citations-referrals/)
