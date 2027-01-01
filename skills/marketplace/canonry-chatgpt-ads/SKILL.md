---
name: canonry-chatgpt-ads
description: "Inspect and manage ChatGPT Ads (OpenAI Ads) workflows with Canonry. Use for campaign and creative review, spend, ad performance and staged changes with human approval before activation."
metadata:
  homepage: https://docs.canonry.ai/skills/
  repository: https://github.com/Canonry/canonry
---

# ChatGPT Ads

Use a configured Canonry instance. With MCP, start with `canonry_help({intent: "integrations ads", includeCatalog: true})`; use the returned tools and read any listed playbooks via `canonry_help({playbook: "<slug>"})`. Load a toolkit only if the connection offers it. With a shell, use `cnry --help` and the linked guides for current commands and JSON output. If neither is available, direct the operator to [setup](https://docs.canonry.ai/quickstart/); do not install software or request secrets automatically.

## Workflow

1. Inspect the connected ads profile, available tools and stored campaign evidence. Keep ChatGPT Ads results separate from organic AI mentions, citations and traffic.
2. Prepare or review the specific campaign, creative or budget change in the supported workflow. Use the returned preview, provider status and operation receipts.
3. Get explicit approval for the exact destination and operation before any live call, write, spend or activation. Stop on unresolved or ambiguous receipts; do not replay with a different identity or widen a grant.

Use stored evidence first. A skill is not permission: get approval for any live provider read, scan, sync, write, paid operation or external action, scoped to the exact target and work. Respect missing tools and refusals.

## Canonical guides

- [handbook — openai ads chatgpt ads](https://docs.canonry.ai/handbook/#openai-ads-chatgpt-ads)
- [operations](https://docs.canonry.ai/operations/)
