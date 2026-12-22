import { OperationAccesses, WINDOW_SETS, competitorLandscapeModeSchema, competitorLandscapeQuerySchema, competitorSuggestionsQuerySchema } from '@canonry/canonry-contracts'
import type { CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, getString, getStringArray, multiStringOption, parseIntegerOption, requirePositional, requireProject, stringOption, unknownSubcommand } from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'

const WAIT_USAGE = '[--wait [--wait-timeout <seconds>]]'
const IMPORT_USAGE = `canonry competitor import <project> <file> [--acknowledge-bulk-add] ${WAIT_USAGE} [--format json|jsonl]`
const WAIT_OPTIONS = { wait: { type: 'boolean' as const }, 'wait-timeout': stringOption() }

const ADD_USAGE = 'canonry competitor add <project> <domain...> [--alias <name>]... [--acknowledge-bulk-add] [--wait [--wait-timeout <seconds>]] [--format json] [--dry-run]'
const ALIASES_USAGE = 'canonry competitor aliases <project> <domain> [--set <name>]... [--add <name>]... [--remove <name>]... [--clear] [--block <name>]... [--unblock <name>]... [--dry-run] [--wait [--wait-timeout <seconds>]] [--format json]'
const DETECT_USAGE = 'canonry competitor aliases detect <project> [--apply] [--dry-run] [--format json|jsonl]'

const LANDSCAPE_USAGE = 'canonry competitor landscape <project> [--window 7d|30d|90d|all] [--group-key <key>|--scope project|all-markets] [--by-model] [--provider <provider> [--model <id>]] [--query-class all|branded|non-brand] [--answers all|not-mentioned] [--named-instead <domain>] [--location <label>] [--run-id <id>] [--format json|jsonl]'
const SUGGEST_USAGE = 'canonry competitor suggest <project> [--window 7d|30d|90d|all] [--min-answers <n>] [--query-class all|branded|non-brand] [--group-key <key>] [--limit <n>] [--format json|jsonl]'

const hasValue = (values: Record<string, unknown>, key: string): boolean => values[key] !== undefined && values[key] !== false

function parseLandscapeScope(value: string | undefined) {
  if (value === undefined || value === '') return undefined
  const parsed = competitorLandscapeModeSchema.safeParse(value)
  if (!parsed.success) throw usageError(`--scope must be "project" or "all-markets" (got "${value}")`, {
    message: '--scope must be "project" or "all-markets"',
    details: { command: 'competitor.landscape', usage: LANDSCAPE_USAGE },
  })
  return parsed.data
}

export const COMPETITOR_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['competitor', 'replace'],
    usage: 'canonry competitor replace <project> <domain...|--clear> --confirm [--acknowledge-bulk-add] [--format json|jsonl]',
    help: 'Replace the tracked domains. Omitted domains are removed. Use --clear with no domains to remove all.',
    options: { confirm: { type: 'boolean' }, clear: { type: 'boolean' }, 'acknowledge-bulk-add': { type: 'boolean' } },
    run: async input => {
      const { replaceCompetitors } = await import('../commands/competitor.js')
      const project = requireProject(input, 'competitor.replace', 'canonry competitor replace <project> <domain...|--clear> --confirm')
      const domains = input.positionals.slice(1)
      if (!input.values.confirm || (domains.length === 0) !== Boolean(input.values.clear)) {
        throw usageError('Specify domains or --clear, then pass --confirm to replace the full competitor list.')
      }
      await replaceCompetitors(project, domains, getBoolean(input.values, 'acknowledge-bulk-add'), input.format)
    },
  },
  {
    path: ['competitor', 'remove-id'],
    usage: 'canonry competitor remove-id <project> <id> [--format json]',
    help: 'Remove a single tracked competitor by its saved row ID.',
    run: async input => {
      const { removeCompetitorById } = await import('../commands/competitor.js')
      const usage = 'canonry competitor remove-id <project> <id> [--format json]'
      const project = requireProject(input, 'competitor.remove-id', usage)
      const id = requirePositional(input, 1, { command: 'competitor.remove-id', usage, message: 'competitor ID is required' })
      if (input.positionals.length !== 2 || id === '.' || id === '..') throw usageError('Specify exactly one valid competitor ID.')
      await removeCompetitorById(project, id, input.format)
    },
  },
  {
    path: ['competitor', 'add'],
    usage: ADD_USAGE,
    help: 'Several domains in one call are one write. Use import to batch per-domain aliases. --wait covers stored answer-field recomputation, not alias detection.',
    options: {
      alias: multiStringOption(),
      'acknowledge-bulk-add': { type: 'boolean' },
      ...WAIT_OPTIONS,
    },
    supportsDryRun: true,
    accessFor: ({ dryRun }) => dryRun ? OperationAccesses.stored : OperationAccesses.write,
    run: async (input) => {
      const { addCompetitors } = await import('../commands/competitor.js')
      const project = requireProject(input, 'competitor.add', ADD_USAGE)
      const domains = input.positionals.slice(1)
      if (domains.length === 0) {
        throw usageError(`Error: project name and at least one domain required\nUsage: ${ADD_USAGE}`, {
          message: 'project name and at least one domain required',
          details: {
            command: 'competitor.add',
            usage: ADD_USAGE,
          },
        })
      }
      const aliases = getStringArray(input.values, 'alias') ?? []
      if (aliases.length > 0 && domains.length !== 1) {
        throw usageError(`Error: --alias names one competitor, so pass exactly one domain\nUsage: ${ADD_USAGE}`, {
          message: '--alias names one competitor, so pass exactly one domain',
          details: { command: 'competitor.add', usage: ADD_USAGE },
        })
      }
      await addCompetitors(project, domains, input.format, aliases, input.dryRun, { acknowledgeBulkAdd: getBoolean(input.values, 'acknowledge-bulk-add'), wait: getBoolean(input.values, 'wait'), waitTimeout: getString(input.values, 'wait-timeout') })
    },
  },
  {
    path: ['competitor', 'import'],
    usage: IMPORT_USAGE,
    options: { 'acknowledge-bulk-add': { type: 'boolean' }, ...WAIT_OPTIONS },
    run: async input => {
      const { importCompetitors } = await import('../commands/competitor.js')
      const project = requireProject(input, 'competitor.import', IMPORT_USAGE)
      const file = requirePositional(input, 1, { command: 'competitor.import', usage: IMPORT_USAGE, message: 'input file is required' })
      await importCompetitors(project, file, input.format, { acknowledgeBulkAdd: getBoolean(input.values, 'acknowledge-bulk-add'), wait: getBoolean(input.values, 'wait'), waitTimeout: getString(input.values, 'wait-timeout') })
    },
  },
  {
    // Longest path wins in dispatch, so `detect` is reserved as the first
    // positional: a project literally named "detect" reads its aliases with
    // `competitor list detect`.
    path: ['competitor', 'aliases', 'detect'],
    usage: DETECT_USAGE,
    options: {
      apply: { type: 'boolean' },
    },
    supportsDryRun: true,
    accessFor: ({ values }) => getBoolean(values, 'apply') ? OperationAccesses.write : OperationAccesses.stored,
    run: async (input) => {
      const { detectCompetitorAutoAliases } = await import('../commands/competitor.js')
      const project = requireProject(input, 'competitor.aliases.detect', DETECT_USAGE)
      await detectCompetitorAutoAliases(project, { apply: getBoolean(input.values, 'apply'), ...(input.dryRun ? { dryRun: true } : {}), format: input.format })
    },
  },
  {
    path: ['competitor', 'aliases'],
    usage: ALIASES_USAGE,
    options: {
      ...WAIT_OPTIONS,
      set: multiStringOption(),
      add: multiStringOption(),
      remove: multiStringOption(),
      clear: { type: 'boolean' },
      block: multiStringOption(),
      unblock: multiStringOption(),
    },
    supportsDryRun: true,
    accessFor: ({ values, dryRun }) => {
      const mutating = ['set', 'add', 'remove', 'clear', 'block', 'unblock'].some(key => hasValue(values, key))
      return mutating && !dryRun ? OperationAccesses.write : OperationAccesses.stored
    },
    run: async (input) => {
      const { competitorAliases } = await import('../commands/competitor.js')
      const project = requireProject(input, 'competitor.aliases', ALIASES_USAGE)
      const domain = requirePositional(input, 1, {
        command: 'competitor.aliases',
        usage: ALIASES_USAGE,
        message: 'competitor domain is required',
      })
      const set = getStringArray(input.values, 'set')
      const add = getStringArray(input.values, 'add')
      const remove = getStringArray(input.values, 'remove')
      const clear = getBoolean(input.values, 'clear')
      const block = getStringArray(input.values, 'block')
      const unblock = getStringArray(input.values, 'unblock')
      if ((block !== undefined || unblock !== undefined)
        && (block !== undefined && unblock !== undefined || set !== undefined || clear || add !== undefined || remove !== undefined)) {
        throw usageError(`Error: --block and --unblock change answer-derived auto-detection only, so they cannot be combined with each other or with curated edits (--set, --add, --remove, --clear)\nUsage: ${ALIASES_USAGE}`, {
          message: '--block and --unblock cannot be combined with each other or with --set/--add/--remove/--clear',
          details: { command: 'competitor.aliases', usage: ALIASES_USAGE },
        })
      }
      const exclusive = [set !== undefined, clear].filter(Boolean).length
      if (exclusive > 1 || (exclusive === 1 && (add !== undefined || remove !== undefined))) {
        throw usageError(`Error: --set and --clear replace the whole list, so they cannot be combined with each other or with --add/--remove\nUsage: ${ALIASES_USAGE}`, {
          message: '--set and --clear cannot be combined with each other or with --add/--remove',
          details: { command: 'competitor.aliases', usage: ALIASES_USAGE },
        })
      }
      await competitorAliases(project, domain, { wait: getBoolean(input.values, 'wait'), waitTimeout: getString(input.values, 'wait-timeout'), set, add, remove, clear, block, unblock, ...(input.dryRun ? { dryRun: true } : {}), format: input.format })
    },
  },
  {
    path: ['competitor', 'remove'],
    supportsDryRun: true,
    usage: 'canonry competitor remove <project> <domain...> [--dry-run] [--format json]',
    accessFor: ({ dryRun }) => dryRun ? OperationAccesses.stored : OperationAccesses.write,
    run: async (input) => {
      const { removeCompetitors } = await import('../commands/competitor.js')
      const project = requireProject(input, 'competitor.remove', 'canonry competitor remove <project> <domain...> [--dry-run] [--format json]')
      const domains = input.positionals.slice(1)
      if (domains.length === 0) {
        throw usageError('Error: project name and at least one domain required\nUsage: canonry competitor remove <project> <domain...> [--dry-run] [--format json]', {
          message: 'project name and at least one domain required',
          details: {
            command: 'competitor.remove',
            usage: 'canonry competitor remove <project> <domain...> [--dry-run] [--format json]',
          },
        })
      }
      await removeCompetitors(project, domains, input.format, input.dryRun)
    },
  },
  {
    path: ['competitor', 'delete'],
    supportsDryRun: true,
    usage: 'canonry competitor delete <project> <domain...> [--dry-run] [--format json]',
    accessFor: ({ dryRun }) => dryRun ? OperationAccesses.stored : OperationAccesses.write,
    run: async (input) => {
      const { removeCompetitors } = await import('../commands/competitor.js')
      const project = requireProject(input, 'competitor.delete', 'canonry competitor delete <project> <domain...> [--dry-run] [--format json]')
      const domains = input.positionals.slice(1)
      if (domains.length === 0) {
        throw usageError('Error: project name and at least one domain required\nUsage: canonry competitor delete <project> <domain...> [--dry-run] [--format json]', {
          message: 'project name and at least one domain required',
          details: {
            command: 'competitor.delete',
            usage: 'canonry competitor delete <project> <domain...> [--dry-run] [--format json]',
          },
        })
      }
      await removeCompetitors(project, domains, input.format, input.dryRun)
    },
  },
  {
    path: ['competitor', 'list'],
    usage: 'canonry competitor list <project> [--format json]',
    run: async (input) => {
      const { listCompetitors } = await import('../commands/competitor.js')
      const project = requireProject(input, 'competitor.list', 'canonry competitor list <project>')
      await listCompetitors(project, input.format)
    },
  },
  {
    path: ['competitor', 'landscape'],
    windows: WINDOW_SETS.metrics,
    usage: LANDSCAPE_USAGE,
    options: {
      window: stringOption(),
      'group-key': stringOption(),
      scope: stringOption(),
      provider: stringOption(),
      'by-model': { type: 'boolean' },
      model: stringOption(),
      'query-class': stringOption(),
      location: stringOption(),
      'run-id': stringOption(),
      answers: stringOption(),
      'named-instead': stringOption(),
    },
    run: async (input) => {
      const { showCompetitorLandscape } = await import('../commands/competitor.js')
      const project = requireProject(input, 'competitor.landscape', LANDSCAPE_USAGE)
      const scope = parseLandscapeScope(getString(input.values, 'scope'))
      const groupKey = getString(input.values, 'group-key')
      const provider = getString(input.values, 'provider')
      const model = getString(input.values, 'model')
      if (model !== undefined && !provider?.trim()) {
        throw usageError('--model requires --provider', {
          message: '--model requires --provider',
          details: { command: 'competitor.landscape', usage: LANDSCAPE_USAGE },
        })
      }
      if (scope === 'all-markets' && groupKey) {
        throw usageError('--group-key cannot be combined with --scope all-markets', {
          message: '--group-key cannot be combined with --scope all-markets',
          details: { command: 'competitor.landscape', usage: LANDSCAPE_USAGE },
        })
      }
      const parsedAnswers = competitorLandscapeQuerySchema.safeParse({ answers: getString(input.values, 'answers') })
      if (!parsedAnswers.success) throw usageError('--answers must be all or not-mentioned')
      await showCompetitorLandscape(project, {
        answers: parsedAnswers.data.answers,
        window: getString(input.values, 'window') as '7d' | '30d' | '90d' | 'all' | undefined,
        groupKey,
        scope,
        provider,
        ...(getBoolean(input.values, 'by-model') ? { groupBy: 'model' } : {}),
        ...(model !== undefined ? { model } : {}),
        queryClass: getString(input.values, 'query-class') as 'all' | 'branded' | 'non-brand' | undefined,
        location: getString(input.values, 'location'),
        runId: getString(input.values, 'run-id'),
        namedInstead: getString(input.values, 'named-instead'),
        format: input.format,
      })
    },
  },
  {
    path: ['competitor', 'suggest'],
    windows: WINDOW_SETS.metrics,
    usage: SUGGEST_USAGE,
    options: {
      window: stringOption(),
      'min-answers': stringOption(),
      'query-class': stringOption(),
      'group-key': stringOption(),
      limit: stringOption(),
    },
    run: async (input) => {
      const { suggestCompetitors } = await import('../commands/competitor.js')
      const project = requireProject(input, 'competitor.suggest', SUGGEST_USAGE)
      const minAnswers = parseIntegerOption(input, 'min-answers', {
        command: 'competitor.suggest', usage: SUGGEST_USAGE, message: '--min-answers must be an integer',
      })
      const limit = parseIntegerOption(input, 'limit', {
        command: 'competitor.suggest', usage: SUGGEST_USAGE, message: '--limit must be an integer',
      })
      const parsed = competitorSuggestionsQuerySchema.safeParse({
        window: getString(input.values, 'window'),
        minAnswers,
        queryClass: getString(input.values, 'query-class'),
        groupKey: getString(input.values, 'group-key'),
        limit,
      })
      if (!parsed.success) throw usageError('Invalid competitor suggestion filters', {
        message: 'invalid competitor suggestion filters',
        details: { command: 'competitor.suggest', usage: SUGGEST_USAGE, issues: parsed.error.issues },
      })
      await suggestCompetitors(project, { ...parsed.data, format: input.format })
    },
  },
  {
    path: ['competitor'],
    usage: 'canonry competitor <add|import|aliases|remove|delete|list|landscape|suggest> <project> [args]',
    run: async (input) => {
      unknownSubcommand(input.positionals[0], {
        command: 'competitor',
        usage: 'canonry competitor <add|import|aliases|remove|delete|list|landscape|suggest> <project> [args]',
        available: ['add', 'import', 'aliases', 'remove', 'delete', 'list', 'landscape', 'suggest'],
      })
    },
  },
]
