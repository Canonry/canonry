import type { CliCommandInput, CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, getString, getStringArray, multiStringOption, parseIntegerOption, requirePositional, requireProject, stringOption } from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'
import { providerDispatchModeSchema, type ProviderDispatchMode } from '@canonry/canonry-contracts'

const RUN_TRIGGER_USAGE = 'canonry run trigger <project> [--group <key>]... [--target <key>]... [--provider <name>] [--query <q>...] [--location <label>] [--all-locations] [--no-location] [--probe] [--dispatch-mode sync|batch] [--force] [--wait] [--format json]'
const RUN_USAGE = 'canonry run <project|--all> [--group <key>]... [--target <key>]... [--provider <name>] [--query <q>...] [--location <label>] [--all-locations] [--no-location] [--probe] [--dispatch-mode sync|batch] [--force] [--wait] [--format json]'
const RUN_FILL_USAGE = 'canonry run fill <run-id> [--provider <name>[,<name>]] [--dry-run] [--wait] [--format json]'
const RUNS_USAGE = 'canonry runs <project> [--limit <n>] [--kind <kind>] [--exclude-kind <kind>] [--exclude-kinds <kind>[,<kind>]]... [--status <status>] [--since <ISO>] [--until <ISO>] [--format json|jsonl]'

const RUN_LIST_USAGE = RUNS_USAGE.replace('canonry runs', 'canonry run list')
const RUN_LIST_OPTIONS = {
  limit: stringOption(),
  kind: stringOption(),
  'exclude-kind': stringOption(),
  'exclude-kinds': multiStringOption(),
  status: stringOption(),
  since: stringOption(),
  until: stringOption(),
}

/** Words callers put before a run id when they guess how to read one run. */
const SINGLE_RUN_WORDS: ReadonlySet<string> = new Set(['get', 'show'])

/**
 * `canonry runs get <id>` reads as the runs of a project named "get" and ends
 * in "project not found". Name the command that shows one run instead. With
 * the word alone, a project really named "get" or "show" still lists.
 */
function refuseSingleRunGuess(input: CliCommandInput): void {
  const [word, runId] = input.positionals
  if (!word || !runId || !SINGLE_RUN_WORDS.has(word)) return
  const suggestion = `canonry run show ${runId}`
  const message = `"canonry runs <project>" lists the runs of a project. To show one run, use: ${suggestion}`
  throw usageError(`Error: ${message}\nUsage: ${RUNS_USAGE}`, {
    message,
    details: { command: 'runs', usage: RUNS_USAGE, suggestion },
  })
}

async function listRunsCommand(input: CliCommandInput): Promise<void> {
  const { listRuns } = await import('../commands/run.js')
  refuseSingleRunGuess(input)
  const project = requireProject(input, 'runs', RUNS_USAGE)
  await listRuns(project, {
    format: input.format,
    limit: parseIntegerOption(input, 'limit', { command: 'runs', usage: RUNS_USAGE, message: '--limit must be an integer' }),
    kind: getString(input.values, 'kind'),
    excludeKind: getString(input.values, 'exclude-kind'),
    excludeKinds: getStringArray(input.values, 'exclude-kinds'),
    status: getString(input.values, 'status'),
    since: getString(input.values, 'since'),
    until: getString(input.values, 'until'),
  })
}

const RUN_TRIGGER_OPTIONS = {
  provider: stringOption(),
  query: multiStringOption(),
  // Measure one slice of the project's published measurement plan. A group
  // stands for its member targets; repeat either flag to widen the slice.
  group: multiStringOption(),
  target: multiStringOption(),
  wait: { type: 'boolean', default: false },
  all: { type: 'boolean', default: false },
  location: stringOption(),
  'all-locations': { type: 'boolean', default: false },
  'no-location': { type: 'boolean', default: false },
  // Probe runs are operator/agent test runs — they write a snapshot
  // for inspection but are excluded from dashboard / analytics /
  // intelligence / notifications. Use when you want to verify a
  // provider works without polluting the project's metrics.
  probe: { type: 'boolean', default: false },
  // `batch` sends every provider that can to its asynchronous batch API (a
  // full plan sweep, enabled in config.yaml); refused when none can.
  'dispatch-mode': stringOption(),
  // Run even though every provider failed its recent runs on a rejected key
  // or an exhausted account (the API refuses with PROVIDERS_FAILING).
  force: { type: 'boolean', default: false },
} as const

function parseDispatchMode(value: string | undefined, command: string, usage: string): ProviderDispatchMode | undefined {
  if (value === undefined) return undefined
  const parsed = providerDispatchModeSchema.safeParse(value.trim().toLowerCase())
  if (parsed.success) return parsed.data
  throw usageError(`Error: --dispatch-mode must be one of: ${providerDispatchModeSchema.options.join(', ')} (received ${value})`, {
    message: '--dispatch-mode must be sync or batch',
    details: { command, usage },
  })
}

async function triggerRunCommand(input: CliCommandInput, command: string): Promise<void> {
  const { triggerRun, triggerRunAll } = await import('../commands/run.js')
  const groups = getStringArray(input.values, 'group') ?? []
  const targets = getStringArray(input.values, 'target') ?? []
  const queries = getStringArray(input.values, 'query') ?? []
  const usage = command === 'run' ? RUN_USAGE : RUN_TRIGGER_USAGE
  const dispatchMode = parseDispatchMode(getString(input.values, 'dispatch-mode'), command, usage)

  if (getBoolean(input.values, 'all')) {
    if (input.positionals.length > 0) {
      throw usageError('Error: --all cannot be combined with a project name', {
        message: '--all cannot be combined with a project name',
        details: {
          command,
          usage: 'canonry run --all [--provider <name>] [--wait] [--format json]',
        },
      })
    }
    if (queries.length) {
      throw usageError('Error: --query cannot be combined with --all (query scope is project-specific)', {
        message: '--query cannot be combined with --all (query scope is project-specific)',
        details: {
          command,
          usage: 'canonry run <project> --query <q>... [--provider <name>] [--wait] [--format json]',
        },
      })
    }
    if (groups.length || targets.length) {
      throw usageError('Error: --group and --target cannot be combined with --all (a plan slice belongs to one project)', {
        message: '--group and --target cannot be combined with --all (a plan slice belongs to one project)',
        details: { command, usage },
      })
    }
    await triggerRunAll({
      provider: getString(input.values, 'provider'),
      wait: getBoolean(input.values, 'wait'),
      allLocations: getBoolean(input.values, 'all-locations'),
      noLocation: getBoolean(input.values, 'no-location'),
      dispatchMode,
      force: getBoolean(input.values, 'force'),
      format: input.format,
    })
    return
  }

  // Two different ways to measure a subset. A plan-scoped run executes the
  // plan's own nodes and never looks at a query list, so accepting both would
  // silently drop one of them.
  if (queries.length && (groups.length || targets.length)) {
    throw usageError('Error: --query cannot be combined with --group or --target (pick questions, or pick a slice of the plan)', {
      message: '--query cannot be combined with --group or --target (pick questions, or pick a slice of the plan)',
      details: { command, usage },
    })
  }

  const project = requireProject(
    input,
    command,
    usage,
    command === 'run' ? 'project name is required (or use --all)' : 'project name is required',
  )

  await triggerRun(project, {
    provider: getString(input.values, 'provider'),
    queries: queries.length ? queries : undefined,
    groups: groups.length ? groups : undefined,
    targets: targets.length ? targets : undefined,
    wait: getBoolean(input.values, 'wait'),
    location: getString(input.values, 'location'),
    allLocations: getBoolean(input.values, 'all-locations'),
    noLocation: getBoolean(input.values, 'no-location'),
    probe: getBoolean(input.values, 'probe'),
    dispatchMode,
    force: getBoolean(input.values, 'force'),
    format: input.format,
  })
}

export const RUN_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['run', 'preview'],
    usage: 'canonry run preview <project> [--format json]',
    access: 'stored',
    help: 'Preview the next full manual sweep using saved project defaults. Makes no provider calls. Does not preview scoped or forced launches.',
    run: async (input) => {
      const { previewRun } = await import('../commands/run.js')
      await previewRun(requireProject(input, 'run.preview', 'canonry run preview <project> [--format json]'), input.format)
    },
  },
  {
    path: ['run', 'show'],
    usage: 'canonry run show <id> [--format json]',
    run: async (input) => {
      const { showRun } = await import('../commands/run.js')
      const id = requirePositional(input, 0, {
        command: 'run.show',
        usage: 'canonry run show <id> [--format json]',
        message: 'run ID is required',
      })
      await showRun(id, input.format)
    },
  },
  {
    path: ['run', 'fill'],
    usage: RUN_FILL_USAGE,
    options: {
      provider: stringOption(),
      wait: { type: 'boolean', default: false },
    },
    supportsDryRun: true,
    run: async (input) => {
      const { fillRun } = await import('../commands/run.js')
      // Same rule as `run trigger`: a project named after a keyword must stay
      // runnable, so `canonry run fill` with nothing after it sweeps "fill".
      // Never with --dry-run: a preview must not fall through to a real sweep.
      if (input.positionals.length === 0 && !input.dryRun) return triggerRunCommand({ ...input, positionals: ['fill'] }, 'run')
      const runId = requirePositional(input, 0, {
        command: 'run.fill',
        usage: RUN_FILL_USAGE,
        message: 'run ID is required',
      })
      const provider = getString(input.values, 'provider')
      await fillRun(runId, {
        providers: provider ? provider.split(',').map(value => value.trim()).filter(Boolean) : undefined,
        dryRun: input.dryRun,
        wait: getBoolean(input.values, 'wait'),
        format: input.format,
      })
    },
  },
  {
    path: ['run', 'completeness'],
    usage: 'canonry run completeness <run-id> [--format json]',
    run: async (input) => {
      const { showRunCompleteness } = await import('../commands/run.js')
      if (input.positionals.length === 0) return triggerRunCommand({ ...input, positionals: ['completeness'] }, 'run')
      const runId = requirePositional(input, 0, {
        command: 'run.completeness',
        usage: 'canonry run completeness <run-id> [--format json]',
        message: 'run ID is required',
      })
      await showRunCompleteness(runId, input.format)
    },
  },
  {
    path: ['run', 'cancel'],
    usage: 'canonry run cancel <project> [run-id] [--format json]',
    run: async (input) => {
      const { cancelRun } = await import('../commands/run.js')
      const project = requireProject(input, 'run.cancel', 'canonry run cancel <project> [run-id] [--format json]')
      await cancelRun(project, input.positionals[1], input.format)
    },
  },
  {
    path: ['run', 'trigger'],
    usage: RUN_TRIGGER_USAGE,
    help: 'Select direct providers by name. OpenRouter models use openrouter:vendor/model; comma-separated routes can run together. Configure the shared OpenRouter key in settings first. The OpenRouter connection alone does not select a sweep model.',
    options: RUN_TRIGGER_OPTIONS,
    run: (input) => triggerRunCommand(
      // `canonry run trigger` with nothing after it is ambiguous: the
      // subcommand with no project, or the older form naming a project called
      // "trigger". Nobody types the subcommand without a project, and a project
      // whose name collides with a keyword still has to be runnable, so the
      // project wins and the word is handed back as the positional.
      input.positionals.length === 0 && !getBoolean(input.values, 'all')
        ? { ...input, positionals: ['trigger'] }
        : input,
      'run.trigger',
    ),
  },
  {
    path: ['run'],
    usage: RUN_USAGE,
    help: 'Select direct providers by name. OpenRouter models use openrouter:vendor/model; comma-separated routes can run together. Configure the shared OpenRouter key in settings first. The OpenRouter connection alone does not select a sweep model.',
    options: RUN_TRIGGER_OPTIONS,
    run: (input) => triggerRunCommand(input, 'run'),
  },
  {
    path: ['run', 'list'],
    usage: RUN_LIST_USAGE,
    options: RUN_LIST_OPTIONS,
    run: (input) => input.positionals.length === 0
      ? triggerRunCommand({ ...input, positionals: ['list'] }, 'run')
      : listRunsCommand(input),
  },
  {
    path: ['runs'],
    usage: RUNS_USAGE,
    options: RUN_LIST_OPTIONS,
    run: listRunsCommand,
  },
]
