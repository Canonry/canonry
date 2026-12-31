import { resolve } from 'node:path'
import { buildWebBotAuth } from '../integration-cloudflare-worker/src/worker-bundle.js'
import { build, defineConfig } from 'tsup'
import { readGitCommit } from './scripts/build-commit.js'

// Stamp the build's git commit into the bundle; GET /health reports it as
// `commit`. Omitted, never fatal, when git or the repository is absent: the
// server then falls back to CANONRY_COMMIT at runtime.
const buildCommit = readGitCommit()

export default defineConfig({
  define: {
    ...(buildCommit && { __CANONRY_BUILD_COMMIT__: JSON.stringify(buildCommit) }),
    __CANONRY_BOT_AUTH_WORKER__: JSON.stringify(buildWebBotAuth(resolve(import.meta.dirname, '../integration-cloudflare-worker/src'))),
  },
  entry: {
    cli: 'src/cli.ts',
    index: 'src/index.ts',
    mcp: 'src/mcp/cli.ts',
  },
  // Build after the main clean. A worker starts a fresh JS isolate, so sharing
  // server chunks makes it load unrelated schemas and Drizzle's entire barrel.
  // Its private Drizzle handle never crosses the message port.
  async onSuccess() {
    await build({
      config: false,
      entry: { 'visibility-report-worker': '../api-routes/src/visibility-report-worker.ts' },
      format: ['esm'],
      target: 'node22',
      platform: 'node',
      splitting: false,
      minify: true,
      keepNames: true,
      noExternal: [/^@canonry\//, /^drizzle-orm(?:\/|$)/],
      external: ['better-sqlite3', 'zod'],
    })
  },
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  splitting: true,
  clean: true,
  // Keep function and class names for diagnostics while shortening local bindings.
  minify: true,
  keepNames: true,
  esbuildOptions(options) {
    options.lineLimit = 512
  },
  // Real npm deps — keep as external (installed by end user)
  external: [
    'better-sqlite3',
    'drizzle-orm',
    'fastify',
    // api-routes registers this at runtime. Its CommonJS graph requires
    // node:net dynamically, which an ESM bundle cannot emulate safely.
    '@fastify/rate-limit',
    '@fastify/static',
    'openai',
    '@google/genai',
    '@anthropic-ai/sdk',
    'node-cron',
    // Publish-time Agent Readiness layout runs in a worker and resolves these
    // pinned packages through createRequire. Keep them external in the npm
    // artifact so the worker receives real filesystem module paths.
    'graphology',
    'graphology-layout-forceatlas2',
    // cron-parser computes the scheduler's nextRunAt (node-cron's own
    // getNextRun() is broken for weekday crons). Keep external in lockstep
    // with the entry in `packages/canonry/package.json`.
    'cron-parser',
    'yaml',
    'pino-pretty',
    'zod',
    'pino',
    // undici has internal `require('node:assert')` / dynamic requires that
    // tsup's ESM bundler turns into the `Dynamic require of "assert" is not
    // supported` error at runtime. Resolve it from node_modules at runtime
    // — must stay in lockstep with the entry in `packages/canonry/package.json`.
    'undici',
    // Opt-in plugin resolved at runtime via createRequire against ~/.canonry/plugins/
    '@duckdb/node-api',
  ],
  noExternal: [
    // Keep the renderer and what it needs for other alphabets in the lazy snapshot PDF chunk.
    'pdf-lib',
    '@pdf-lib/fontkit',
    'bidi-js',
    '@canonry/canonry-api-client',
    '@canonry/canonry-contracts',
    '@canonry/canonry-config',
    '@canonry/canonry-db',
    '@canonry/canonry-intelligence',
    '@canonry/canonry-api-routes',
    '@canonry/canonry-provider-gemini',
    '@canonry/canonry-provider-openai',
    '@canonry/canonry-provider-openrouter',
    '@canonry/canonry-provider-answer-services',
    '@canonry/canonry-provider-claude',
    '@canonry/canonry-provider-local',
    '@canonry/canonry-provider-cdp',
    '@canonry/canonry-provider-perplexity',
    '@canonry/canonry-provider-muse',
    '@canonry/canonry-integration-google',
    '@canonry/canonry-integration-google-ads',
    '@canonry/canonry-integration-google-tag-manager',
    '@canonry/canonry-integration-bing',
    '@canonry/canonry-integration-indexnow',
    '@canonry/canonry-integration-typesafe',
    '@canonry/canonry-integration-cloudflare-queue',
    '@canonry/canonry-integration-cloudflare-worker',
    '@canonry/canonry-integration-commoncrawl',
    '@canonry/canonry-integration-cloro',
    '@canonry/canonry-integration-dataforseo',
  ],
})
