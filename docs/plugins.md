# Portable Agent Plugin for Hermes, Codex, and Claude Code

Canonry's plugin targets the [Agent Plugins 1.0.0 format](https://agent-plugins.org/). The portable core is `plugins/canonry/plugin.json`, `skills/`, and `mcp.json`. It bundles the Canonry and Aero playbooks and launches the existing `canonry-mcp` stdio adapter. It does not add a second API, execution path, or credential store.

Plugins and skills are optional. A connected remote agent starts with
`canonry_help(intent)` and does not need a local runtime or resource reader.
The Canonry skill shared by Codex and Claude is generated from the public
[Operations Guide v1](agent-operations/v1.md); `pnpm guide:sync` updates it and
`pnpm plugin:check` rejects drift. The setup below applies only when choosing
the optional local plugin, not when using an existing hosted MCP connection.

Codex consumes the root Agent Plugins core today and uses
`.codex-plugin/plugin.json` as a client overlay and older-client fallback.
Claude Code distribution still uses `.claude-plugin/plugin.json` plus the
legacy `.mcp.json`. The portable files are canonical; the compatibility files
are generated adapters. Marketplaces remain client-owned and intentionally
outside the Agent Plugins specification.

## Remote read-only variant

`plugins/canonry-remote/` is a separate source package for the public gateway at
`https://mcp.canonry.ai/mcp`. It uses a pre-registered OAuth public client,
workspace selection and existing instance login. Each grant reads one instance.
Both repository marketplaces list it as `canonry-remote`. Codex and the ChatGPT
desktop app install it with `codex plugin marketplace add Canonry/canonry` and
`codex plugin add canonry-remote@canonry`; Claude Code installs it with `claude
plugin marketplace add Canonry/canonry` and `claude plugin install
canonry-remote@canonry`. Each client signs in with its own pre-registered public
client: `canonry-chatgpt` (ChatGPT's HTTPS callback and Codex's loopback
callback) and `canonry-claude-code` (a native client whose loopback callback
port changes per sign-in). It is not yet
submitted to the OpenAI plugin directory or an Anthropic directory.
A hosted instance registered with the gateway shows these steps and its own
workspace on **Agent setup** ([MCP](mcp.md#connect-with-the-canonry-plugin)).
See its [preparation notes](../plugins/canonry-remote/README.md) and the
[gateway runbook](../apps/mcp-gateway/README.md). The local installation below
continues to use `plugins/canonry/`.

## Codex brand assets

The plugin tile Codex renders comes from `interface` in
`.codex-plugin/plugin.json`: `logo`, `logoDark`, `composerIcon`, and
`brandColor`. Without them Codex substitutes a generated placeholder icon. The
assets themselves live in `plugins/canonry/assets/` and are the canonry.ai
canary on a rounded tile — ink `#1C1413` on paper `#FFFAED` for light surfaces
and the inverse for dark, with `brandColor` set to the canonry.ai accent
`#940000`. They are a filled tile rather than a bare glyph because the mark is
monochrome and would disappear against a matching client theme.

These keys are client-only. The portable `plugin.json` is closed to the Agent
Plugins field set (`scripts/sync-canonry-plugin.mjs` rejects anything else), and
`syncClientAdapters` only rewrites the eight shared metadata fields, so the
`interface` block survives `pnpm plugin:sync` untouched. Changing an asset still
needs a version bump: clients key their update check off the manifest version
and pin the cache by version (`~/.codex/plugins/cache/canonry/canonry/<version>/`).

## Prerequisites

Install Node.js in a supported range: `>=22.23.4 <23`, `>=24.22.1 <25`, or
`>=26.12.1 <27`. Check `node --version` before installing and upgrade Node first
if it is outside these ranges. Then install Canonry globally so the plugin can
find `canonry-mcp` on `PATH`. A one-off `npx` invocation is not sufficient.
Bootstrap the local runtime after installation:

```bash
npm install -g @canonry/canonry
cnry bootstrap
```

`cnry bootstrap` creates the local configuration, SQLite database, and default
API key. The command is safe to run again and preserves existing settings.
Provider credentials are optional, so Agent Readiness works before you add one.

The command prints a new full-access API key once. Run it in a private terminal.
Never paste the output into an agent chat or shared log. Add provider credentials
later through the dashboard, environment variables, or Canonry's local configuration.
Never put secrets in a plugin manifest or commit them to the repository.

## Install for Codex

Add the Canonry repository marketplace, then install the plugin:

```bash
codex plugin marketplace add Canonry/canonry
codex plugin add canonry@canonry
```

## Install for Claude Code

Add the same repository as a Claude Code marketplace, then install the plugin:

```bash
claude plugin marketplace add Canonry/canonry
claude plugin install canonry@canonry
```

Codex and Claude Code install from their own marketplace manifest in this
repository. Those catalogs point at the same portable plugin directory.

## Install for Hermes

Hermes loads the portable `plugin.json`, both skills, and `mcp.json` directly.
Choose a reviewed full 40-character commit SHA from the Canonry repository:

```bash
hermes plugins install 'Canonry/canonry#plugins/canonry' --ref <full-commit-sha> --enable
hermes plugins list
```

The configured Canonry runtime must be installed separately, with `canonry-mcp`
on Hermes's `PATH`. Direct Git installation runs Hermes's plugin security scan.
Installing by catalog name requires a merged entry in the
[Hermes plugin catalog](https://hermes-agent.nousresearch.com/docs/user-guide/features/plugin-catalog).
The catalog pins the same monorepo subdirectory to a reviewed commit; no
separate MCP server or plugin repository is needed.

## Verify the runtime

Ensure Canonry's local daemon is running, then verify the live advisory plugin
check:

```bash
# Only when Canonry is not already running
cnry start
cnry doctor --check 'agent.skills.*' --format json
```

`cnry start` waits for the health endpoint. Inspect each `agent.skills.*` check's
status. Doctor checks user-level Codex and Claude Code caches on the host
running the daemon and compares verified plugin versions with the running
Canonry version. For Hermes, use `hermes plugins list`. For project-specific
installs, inspect the configuration in the client that owns the project.

Restart or reload the client after installation if it does not discover the
plugin immediately.

Verify the installed components:

```bash
# Codex: confirm the Canonry MCP server is enabled
codex mcp list --json

# Claude Code: confirm 2 skills, 0 hooks, and 1 MCP server
claude plugin details canonry@canonry
claude mcp list
```

Fetch and apply plugin updates explicitly:

```bash
# Keep the separately installed Canonry runtime in lockstep with the plugin
npm install -g @canonry/canonry@latest

# Codex
codex plugin marketplace upgrade canonry
codex plugin add canonry@canonry

# Claude Code
claude plugin marketplace update canonry
claude plugin update canonry@canonry

# Reload the upgraded Canonry runtime
cnry stop
cnry start
cnry doctor --check 'agent.skills.*' --format json
```

Then use `/reload-plugins` in Claude Code. In Codex, start a new task or
restart the app so the updated plugin is loaded.

## What enabling the plugin does

- Makes the Canonry and Aero skills available to the agent.
- Starts `canonry-mcp` as an MCP stdio server when the client activates the plugin.
- Reuses Canonry's public API client, local configuration, and API-key enforcement.

The plugin declares no hooks, scheduled work, monitoring loop, or automatic provider call. Starting the MCP server does not itself run a visibility sweep or incur provider cost. Existing Canonry schedules and Aero settings continue to behave as configured independently of the plugin. The plugin makes write tools available by default when Canonry is configured with a write-capable key; using them still requires explicit operator approval.

Fresh `cnry bootstrap` creates an instance-wide `*` key. This key gives the
client teammate-level access to every project and shared setting. A narrower
runtime configuration reduces this access.

## Existing skills or MCP configuration

The standalone paths remain supported:

- `cnry skills install` writes the playbooks directly into a project.
- `cnry mcp install` or `cnry mcp config` configures supported MCP clients without a plugin.

Choose one integration path per client. If a project already uses standalone skills or a `canonry` MCP entry, install and verify the native plugin before retiring the older configuration; the plugin does not overwrite or delete it. Do not keep two `canonry-mcp` entries active in the same client, because they expose duplicate tools and start duplicate server processes.

## Security boundaries

The plugin does not weaken or expand Canonry's server-enforced authorization model, but enabling it gives the client MCP tools that can exercise the configured key's scope:

- A read-only Canonry key causes `canonry-mcp` to expose only read tools.
- A project-scoped key limits project routes to that project. Instance-level settings remain shared, so this is a project boundary, not tenant isolation.
- An instance-wide key can access every project on that Canonry instance.
- Canonry remains single-tenant: run a separate service and database for each unrelated team.

The plugin never embeds a Canonry key or provider secret. Authentication is inherited from the same Canonry configuration described in the [MCP guide](mcp.md). Treat a write-capable key like teammate access to the instance. Get explicit operator approval before every mutation or quota-consuming sweep, including publishing, indexing, schedule changes, and paid operations.

## OpenAI public directory (desktop skills only)

The public ChatGPT/Codex directory has a separate skills-only listing. Do not
upload the native repository plugin or add its MCP adapter to that listing.
The ZIP includes the two canonical skill trees, desktop safety instructions,
the MIT license, listing metadata and the approved Canonry icons. It does not
include a server, hook, runtime, credentials or auto-installation.

The [OpenAI directory skills artifact workflow](https://github.com/Canonry/canonry/actions/workflows/openai-directory-artifact.yml)
builds review candidates when the skills or listing package change, not when
the npm version alone changes. It checks the native plugin mirrors and
builds twice to verify identical ZIP bytes.

To prepare a marketplace update:

1. Run the workflow from main. Set the optional marketplace version to an
   unused version greater than the version already submitted or published
   in the OpenAI portal. If omitted, it uses the native plugin manifest
   version; verify that this is suitable before uploading.
2. Download and unzip the Actions artifact wrapper, then inspect the inner
   `canonry-skills-<version>-data-analytics.zip`.
3. Upload the inner ZIP to the existing skills-only listing in the
   [OpenAI developer portal](https://platform.openai.com/plugins/manage).
   Review the current metadata, review prompts, test cases and platform
   requirements; submit for review manually, and publish only after approval.

For a local candidate build, run
`python3 scripts/build-openai-directory.py --output-dir dist/openai-directory --version <version>`
after `pnpm plugin:check`. No marketplace credentials are needed, and the
workflow cannot upload, submit, or publish to OpenAI.

## Grok Build (Cursor)

See [Install Canonry for Grok Build](cursor-plugin.md) for the repository marketplace and local installation.
