import { usageError } from '../cli-error.js'
import { startDaemon, stopDaemon } from '../commands/daemon.js'
import { FEEDBACK_USAGE, feedbackCommand } from '../commands/feedback.js'
import type { CliCommandSpec, CliValues } from '../cli-dispatch.js'
import { getBoolean, getString, getStringArray, multiStringOption, stringOption, unknownSubcommand } from '../cli-command-helpers.js'

function applyServerEnv(values: CliValues): void {
  const port = typeof values.port === 'string' ? values.port : undefined
  const host = typeof values.host === 'string' ? values.host : undefined
  const basePath = typeof values['base-path'] === 'string' ? values['base-path'] : undefined

  if (port) process.env.CANONRY_PORT = port
  if (host) process.env.CANONRY_HOST = host
  if (basePath) process.env.CANONRY_BASE_PATH = basePath
  if (getBoolean(values, 'hide-feedback')) process.env.CANONRY_DASHBOARD_SHOW_FEEDBACK = '0'

  // Embed mode (#716). Each var is guarded on presence so an unset flag never
  // clobbers an inherited env value (mirrors the basePath handling above).
  const embedOrigins = getStringArray(values, 'embed-allow-origin')
  const embedViews = getStringArray(values, 'embed-view')
  const embedProjectTabs = getStringArray(values, 'embed-project-tab')
  if (getBoolean(values, 'embed')) process.env.CANONRY_EMBED = '1'
  if (embedOrigins && embedOrigins.length > 0) process.env.CANONRY_EMBED_ORIGINS = embedOrigins.join(',')
  if (embedViews && embedViews.length > 0) process.env.CANONRY_EMBED_VIEWS = embedViews.join(',')
  if (embedProjectTabs && embedProjectTabs.length > 0)
    process.env.CANONRY_EMBED_PROJECT_TABS = embedProjectTabs.join(',')
}

export const SYSTEM_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['help'],
    usage: 'canonry help [<group>] [--access stored|live|write] [--format json|jsonl]',
    options: { access: stringOption() },
    run: async input => {
      if (input.positionals.length > 1) throw usageError('Expected at most one command group')
      const [{ printCliCatalog }, { REGISTERED_CLI_COMMANDS }] = await Promise.all([import('../cli-catalog.js'), import('../cli-commands.js')])
      printCliCatalog(REGISTERED_CLI_COMMANDS, input.format, input.positionals[0], getString(input.values, 'access'))
    },
  },
  {
    path: ['logs'],
    usage: 'canonry logs [--level trace|debug|info|warn|error|fatal] [--module <name>] [--run-id <id>] [--project-id <id>] [--actor <user:id|api-key:id>] [--request-id <id>] [--since <ISO>] [--until <ISO>] [--limit <1..200>] [--cursor <cursor>] [--format json|jsonl]',
    help: 'Read bounded, redacted runtime logs. Inspect retention and captureErrors for coverage. Requires an instance-wide logs.read grant; project filters do not grant access. Use history for audit events.',
    options: { level: stringOption(), module: stringOption(), 'run-id': stringOption(), 'project-id': stringOption(), actor: stringOption(), 'request-id': stringOption(), since: stringOption(), until: stringOption(), limit: stringOption(), cursor: stringOption() },
    allowPositionals: false,
    run: async input => {
      const { showOperationalLogs } = await import('../commands/logs.js')
      return showOperationalLogs({
        level: getString(input.values, 'level'), module: getString(input.values, 'module'),
        runId: getString(input.values, 'run-id'), projectId: getString(input.values, 'project-id'),
        actor: getString(input.values, 'actor'), requestId: getString(input.values, 'request-id'),
        since: getString(input.values, 'since'), until: getString(input.values, 'until'),
        limit: getString(input.values, 'limit'), cursor: getString(input.values, 'cursor'),
      }, input.format)
    },
  },
  {
    path: ['init'],
    textByDefault: true,
    usage: 'canonry init [--force] [--ref <tag>] [--gemini-key <key>] [--openai-key <key>] [--claude-key <key>] [--perplexity-key <key>] [--muse-key <key>] [--local-url <url>] [--local-model <name>] [--local-key <key>] [--google-client-id <id>] [--google-client-secret <key>] [--skip-skills] [--skip-mcp] [--skills-dir <path>] [--format json]',
    help: 'Optional interactive provider and OAuth setup. First-run Agent Readiness does not need this: use "canonry bootstrap", then "canonry serve". At least one provider is required here. --format json needs provider flags or environment variables.',
    options: {
      force: { type: 'boolean', short: 'f', default: false },
      ref: stringOption(),
      'gemini-key': stringOption(),
      'openai-key': stringOption(),
      'claude-key': stringOption(),
      'perplexity-key': stringOption(),
      'muse-key': stringOption(),
      'local-url': stringOption(),
      'local-model': stringOption(),
      'local-key': stringOption(),
      'google-client-id': stringOption(),
      'google-client-secret': stringOption(),
      'skip-skills': { type: 'boolean' },
      'skip-mcp': { type: 'boolean' },
      'skills-dir': stringOption(),
    },
    allowPositionals: false,
    run: async (input) => {
      const { initCommand } = await import('../commands/init.js')
      await initCommand({
        force: getBoolean(input.values, 'force'),
        ref: getString(input.values, 'ref'),
        geminiKey: getString(input.values, 'gemini-key'),
        openaiKey: getString(input.values, 'openai-key'),
        claudeKey: getString(input.values, 'claude-key'),
        perplexityKey: getString(input.values, 'perplexity-key'),
        museKey: getString(input.values, 'muse-key'),
        localUrl: getString(input.values, 'local-url'),
        localModel: getString(input.values, 'local-model'),
        localKey: getString(input.values, 'local-key'),
        googleClientId: getString(input.values, 'google-client-id'),
        googleClientSecret: getString(input.values, 'google-client-secret'),
        skipSkills: getBoolean(input.values, 'skip-skills'),
        skipMcp: getBoolean(input.values, 'skip-mcp'),
        skillsDir: getString(input.values, 'skills-dir'),
        format: input.format,
      })
    },
  },
  {
    path: ['bootstrap'],
    usage: 'canonry bootstrap [--ref <tag>] [--format json]',
    help: 'Create or reconcile the local config, SQLite database, and default API key from supported environment variables. Provider credentials are optional. Safe to rerun: existing settings are preserved and the result reports created, updated, or unchanged. The legacy --force/-f flag is accepted but has no effect.',
    options: {
      // Compatibility for scripts written before bootstrap became idempotent.
      // Keep this out of usage: the flag is unnecessary and has no behavior.
      force: { type: 'boolean', short: 'f', default: false },
      ref: stringOption(),
    },
    allowPositionals: false,
    run: async (input) => {
      const { bootstrapCommand } = await import('../commands/bootstrap.js')
      await bootstrapCommand({
        format: input.format,
        ref: getString(input.values, 'ref'),
      })
    },
  },
  {
    path: ['serve'],
    textByDefault: true,
    usage: 'canonry serve [--port <port>] [--host <host>] [--base-path <path>] [--hide-feedback] [--embed] [--embed-allow-origin <origin>...] [--embed-view <view>...] [--embed-project-tab <tab>...] [--format json]',
    options: {
      port: stringOption(),
      host: stringOption(),
      'base-path': stringOption(),
      'hide-feedback': { type: 'boolean' },
      embed: { type: 'boolean', default: false },
      'embed-allow-origin': multiStringOption(),
      'embed-view': multiStringOption(),
      'embed-project-tab': multiStringOption(),
    },
    allowPositionals: false,
    run: async (input) => {
      applyServerEnv(input.values)
      const { serveCommand } = await import('../commands/serve.js')
      await serveCommand(input.format)
    },
  },
  {
    path: ['start'],
    usage: 'canonry start [--port <port>] [--host <host>] [--base-path <path>] [--hide-feedback] [--embed] [--embed-allow-origin <origin>...] [--embed-view <view>...] [--embed-project-tab <tab>...] [--format json]',
    options: {
      port: stringOption(),
      host: stringOption(),
      'base-path': stringOption(),
      'hide-feedback': { type: 'boolean' },
      embed: { type: 'boolean', default: false },
      'embed-allow-origin': multiStringOption(),
      'embed-view': multiStringOption(),
      'embed-project-tab': multiStringOption(),
    },
    allowPositionals: false,
    run: async (input) => {
      await startDaemon({
        port: getString(input.values, 'port'),
        host: getString(input.values, 'host'),
        basePath: getString(input.values, 'base-path'),
        hideFeedback: getBoolean(input.values, 'hide-feedback'),
        embed: getBoolean(input.values, 'embed'),
        embedAllowOrigins: getStringArray(input.values, 'embed-allow-origin'),
        embedViews: getStringArray(input.values, 'embed-view'),
        embedProjectTabs: getStringArray(input.values, 'embed-project-tab'),
        format: input.format,
      })
    },
  },
  {
    path: ['stop'],
    usage: 'canonry stop [--format json]',
    allowPositionals: false,
    run: (input) => {
      stopDaemon(input.format)
    },
  },
  {
    path: ['support'],
    usage: 'canonry support [--format json]',
    help: 'Show Canonry support and available community links.',
    allowPositionals: false,
    run: async (input) => {
      const { supportCommand } = await import('../commands/support.js')
      supportCommand(input.format)
    },
  },
  {
    path: ['feedback'],
    usage: FEEDBACK_USAGE,
    help: 'Send a struggle, bug, improvement or note about Canonry itself to the Canonry team. Credentials are redacted before sending; never include customer data. The anonymous install id is attached only while telemetry is enabled.',
    options: { kind: stringOption(), details: stringOption(), area: stringOption(), command: stringOption(), 'error-code': stringOption() },
    run: async (input) => {
      await feedbackCommand({
        summary: input.positionals.join(' ').trim() || undefined,
        kind: getString(input.values, 'kind'),
        details: getString(input.values, 'details'),
        area: getString(input.values, 'area'),
        command: getString(input.values, 'command'),
        errorCode: getString(input.values, 'error-code'),
      }, input.format)
    },
  },
  {
    path: ['telemetry', 'status'],
    usage: 'canonry telemetry status [--target local|server] [--format json]',
    options: { target: stringOption() },
    allowPositionals: false,
    run: async (input) => {
      const { telemetryCommand } = await import('../commands/telemetry.js')
      await telemetryCommand('status', input.format, getString(input.values, 'target'))
    },
  },
  {
    path: ['telemetry', 'enable'],
    usage: 'canonry telemetry enable [--target local|server] [--format json]',
    options: { target: stringOption() },
    allowPositionals: false,
    run: async (input) => {
      const { telemetryCommand } = await import('../commands/telemetry.js')
      await telemetryCommand('enable', input.format, getString(input.values, 'target'))
    },
  },
  {
    path: ['telemetry', 'disable'],
    usage: 'canonry telemetry disable [--target local|server] [--format json]',
    options: { target: stringOption() },
    allowPositionals: false,
    run: async (input) => {
      const { telemetryCommand } = await import('../commands/telemetry.js')
      await telemetryCommand('disable', input.format, getString(input.values, 'target'))
    },
  },
  {
    path: ['telemetry'],
    usage: 'canonry telemetry <status|enable|disable> [--target local|server] [--format json]',
    run: (input) => {
      unknownSubcommand(input.positionals[0], {
        command: 'telemetry',
        usage: 'canonry telemetry <status|enable|disable> [--target local|server] [--format json]',
        available: ['status', 'enable', 'disable'],
      })
    },
  },
]
