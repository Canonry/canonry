# Canonry Remote

Connect Claude to your existing Canonry workspace, an open-source,
self-hosted platform for AI visibility and marketing operations.

- Review stored AI brand mentions and source citations across answer engines.
- Inspect tracked queries, measurement coverage and stored evidence.
- Compare Properties and markets in Advanced Measurement portfolios.

The connection is read-only. It uses the existing Canonry OAuth sign-in and
requires an onboarded workspace. Each authorization is limited to one
workspace and your current permissions. It does not start research or
measurement runs, change data, administer the instance, or switch between
workspaces. Use your authorized Canonry installation for those actions.

For installation and setup, see the [Canonry documentation](https://docs.canonry.ai/).
For help, visit [Canonry support](https://canonry.ai/support).
Read our [privacy policy](https://canonry.ai/privacy) and
[terms of service](https://canonry.ai/terms). Canonry's code is MIT-licensed.

This Claude directory package uses the same read-only MCP gateway and
Claude Code connection configuration as the existing portable remote plugin.
It does not install local software or include credentials. The separate
Claude web connector uses its own OAuth registration.

Claude Code users can also install the existing portable remote plugin directly
from Canonry's marketplace:

```text
/plugin install canonry-remote --marketplace Canonry/canonry
```
