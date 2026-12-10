# Canonry Open Source

Track which AI answers mention your business, which sites they cite and what changes over time. Run Canonry on your own machine and work from the dashboard, a terminal or an AI agent.

## Try it locally

Start a read-only dashboard with fictional data. You need [a supported Node.js version](/quickstart) and npm. No provider key or account is required.

```bash
npx --yes --package @canonry/canonry cnry demo
```

Open [Summit Roofing](http://127.0.0.1:4188/projects/summit-roofing) and look up **emergency roof leak repair**. Compare the names in each answer with the links below it. An answer can recommend Summit and still send the reader to a competitor.

## Choose your next step

- [Install Canonry](/quickstart) — Create a project and run your first check.
- [Connect an AI agent](/agents) — Work with Codex, Claude Code or another MCP client.
- [Explore all features](/features) — Find a workflow, provider or integration.
- [Browse the CLI](/cli) — Look up commands, flags and access requirements.

## Read with curl

Every guide is available as Markdown. Plain curl requests return Markdown at the same URL you open in your browser. Add `.md` to a page path to force Markdown from any client.

```bash
curl -fsSL https://docs.canonry.ai/cli
curl -fsSL https://docs.canonry.ai/llms.txt
```

Browse the [docs directory](/directory) or fetch [all page URLs as JSON](/directory.json). See the [REST API](/api), [MCP tool catalog](/tools) or [complete Markdown collection](/llms-full.txt).

## About this edition

These docs cover the [MIT-licensed Canonry project](https://github.com/Canonry/canonry). You provide the host and choose which providers to connect. Some providers charge for usage. For managed marketing services, visit [Canonry.ai](https://canonry.ai/).
