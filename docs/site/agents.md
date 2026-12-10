# Use Canonry with an AI agent

Start with the access your agent already has. A shell can run the CLI directly. A client that supports MCP can launch the local adapter or use a configured remote connection.

## Terminal access

Use [installation](/quickstart) to set up a project and save at least one check. Give your agent this task, substituting your project name.

```text
Use the Canonry CLI with --stored-only and --format json.
For my-site, find completed AI visibility checks. Skip probes.
Compare two runs with the same queries, market and providers.
Show where a rival gained a citation and our domain lost one.
Include the original URLs and snapshot IDs. Flag missing evidence.
Do not start new runs, change settings or publish anything.
```

The [CLI reference](/cli) lists commands and access modes. See [agent skills](/skills) for optional instructions for your shell agent. For OpenClaw or another agent with a shell, start with the CLI task above.

## Codex and Claude Code

Choose the [native plugin](/plugins) or a standalone [MCP connection](/mcp). Avoid registering both in the same client. Preview a read-only configuration for your client.

```bash
cnry mcp config --client codex --read-only
cnry mcp config --client claude-code --read-only
```

Read-only access may still permit live calls. For saved evidence only, follow the [stored-only instructions](/operations). Keep credentials out of prompts.

## Find a tool

Start with `canonry_help` to discover what the current connection offers. The [tool reference](/tools) covers the full registry. Some tools require additional privileges or a specific connection.

## Retrieve documentation

Start with the [JSON directory](/directory.json). Each page has a title, section, browser URL, Markdown URL and source link. Use the section to select just the guides you need. For example, list all provider guides with curl and jq.

```bash
curl -fsSL https://docs.canonry.ai/directory.json |
  jq -r '.pages[] | select(.section == "Providers") | .markdown'
```

Use the explicit `.md` URLs from the directory or [the Markdown index](/llms.txt) to read guides without HTML. Machine-readable catalogs are available for [commands](/cli.json), [MCP tools](/tools.json) and [the REST API](/openapi.json).
