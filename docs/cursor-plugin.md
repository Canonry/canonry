# Install Canonry for Grok Build (Cursor)

Grok Build supports the [Agent Plugins format](https://docs.grok.com/build/agents-window/reference/plugins).
Canonry's repository marketplace lists the existing local plugin. It uses the
Canonry and Aero skills and the `canonry-mcp` stdio server, not a separate
hosted service.

Follow the [local plugin prerequisites](plugins.md#prerequisites) first. Install
Canonry and bootstrap it separately so that `canonry-mcp` is on the client's
`PATH`. Do not share credentials in chat or store them in plugin files.

In the terminal UI, install the plugin from its directory in the repository:

```bash
agent plugin install 'Canonry/canonry#plugins/canonry'
agent plugin details canonry
```

The plugin exposes the tools allowed by the existing Canonry API key. Review
write operations before approving them. Enabling the plugin does not launch
visibility sweeps or make paid provider calls on its own.

The repository includes the marketplace configuration; it does
not mean the plugin is listed in the official marketplace.
