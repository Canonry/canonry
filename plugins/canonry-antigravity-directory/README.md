# Canonry for Antigravity

Canonry is the MIT-licensed, self-hosted AI visibility and AI SEO platform.
Track brand mentions, connect search, analytics and server-side AI traffic,
and run AEO operations with your agent.

This package gives Antigravity the Canonry operator skill, the Aero analysis
skill and a local MCP connection. It does not include or host the Canonry
engine.

## Set up

Install Canonry in your own terminal, using a supported Node.js release:

```sh
npm install -g @canonry/canonry
canonry init --skip-skills --skip-mcp
canonry start
```

Skip initialization if you have already configured Canonry; start the daemon
only if it is not running. Ensure `canonry-mcp` is on Antigravity's PATH. The
plugin uses your existing local instance and configured authorization. No
credentials are included. Provider calls, new crawls and changes require
operator approval; use a read-only or project-scoped key when appropriate.

Try asking Antigravity to compare your saved AI mentions by engine and market,
or correlate changes with your search and server-side traffic evidence.

[Documentation](https://docs.canonry.ai/) · [Source](https://github.com/Canonry/canonry)

## Build for the directory

From the Canonry repository root:

```sh
python3 scripts/build-antigravity-directory.py dist/antigravity/canonry
agy plugin validate --strict dist/antigravity/canonry
```

The builder copies both canonical skill trees, checks their mirrors and generates
the native files. It requires a new output directory. CI builds a downloadable
review candidate when relevant sources change; validation requires the separately
installed runtime on PATH. Directory submission and publication are manual.
