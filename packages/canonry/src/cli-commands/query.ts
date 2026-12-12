import type { CliCommandSpec } from '../cli-dispatch.js'
import {
  getBoolean,
  getString,
  parseIntegerOption,
  requirePositional,
  requireProject,
  requireStringOption,
  stringOption,
  unknownSubcommand,
} from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'

const replaceUsage = 'canonry query replace <project> <query...> [--dry-run | --expected-queries <json>] [--format json]'

export const QUERY_CLI_COMMANDS: readonly CliCommandSpec[] = [
  ...(['workspace', 'preview', 'commit'] as const).map(action => ({
    path: ['query', action],
    usage: `canonry query ${action} <project>${action === 'workspace' ? '' : ' <json|->'} [--format json]`,
    run: async (input) => {
      const { runAdvancedMeasurementOperation } = await import('../commands/measurement-plan.js')
      const usage = `canonry query ${action} <project>${action === 'workspace' ? '' : ' <json|->'} [--format json]`
      const project = requireProject(input, `query.${action}`, usage)
      const source = action === 'workspace' ? undefined : requirePositional(input, 1, {
        command: `query.${action}`, usage, message: 'A preview or commit JSON file is required',
      })
      await runAdvancedMeasurementOperation(project, `query-${action}`, source, input.format)
    },
  } satisfies CliCommandSpec)),
  {
    path: ['query', 'remove-id'],
    usage: 'canonry query remove-id <project> <id> [--format json]',
    help: 'Remove a single tracked query by its saved row ID.',
    run: async input => {
      const { removeQueryById } = await import('../commands/query.js')
      const usage = 'canonry query remove-id <project> <id> [--format json]'
      const project = requireProject(input, 'query.remove-id', usage)
      const id = requirePositional(input, 1, { command: 'query.remove-id', usage, message: 'query ID is required' })
      if (input.positionals.length !== 2 || id === '.' || id === '..') throw usageError('Specify exactly one valid query ID.')
      await removeQueryById(project, id, input.format)
    },
  },
  {
    path: ['query', 'add'],
    usage: 'canonry query add <project> <query...> [--format json]',
    run: async (input) => {
      const { addQueries } = await import('../commands/query.js')
      const project = requireProject(input, 'query.add', 'canonry query add <project> <query...> [--format json]')
      const queries = input.positionals.slice(1)
      if (queries.length === 0) {
        throw usageError('Error: project name and at least one query required\nUsage: canonry query add <project> <query...> [--format json]', {
          message: 'project name and at least one query required',
          details: {
            command: 'query.add',
            usage: 'canonry query add <project> <query...> [--format json]',
          },
        })
      }
      await addQueries(project, queries, input.format)
    },
  },
  {
    path: ['query', 'replace'],
    usage: replaceUsage,
    help: 'Preview with --dry-run. To avoid overwriting newer edits, pass the preview’s current array as JSON to --expected-queries.',
    supportsDryRun: true,
    options: { 'expected-queries': stringOption() },
    run: async (input) => {
      const { replaceQueries } = await import('../commands/query.js')
      const project = requireProject(input, 'query.replace', replaceUsage)
      const queries = input.positionals.slice(1)
      if (queries.length === 0) {
        throw usageError(`Error: project name and at least one query required\nUsage: ${replaceUsage}`, {
          message: 'project name and at least one query required',
          details: { command: 'query.replace', usage: replaceUsage },
        })
      }
      const raw = getString(input.values, 'expected-queries')
      let expectedQueries: string[] | undefined
      if (raw !== undefined) {
        if (input.dryRun) throw usageError('Use --expected-queries when applying the replacement, after --dry-run.')
        let saved: unknown
        try {
          saved = JSON.parse(raw)
        } catch {
          throw usageError('--expected-queries requires a JSON array of saved query texts.')
        }
        if (!Array.isArray(saved) || !saved.every((value): value is string => typeof value === 'string')) {
          throw usageError('--expected-queries requires a JSON array of saved query texts.')
        }
        expectedQueries = saved
      }
      await replaceQueries(project, queries, { dryRun: input.dryRun, format: input.format, expectedQueries })
    },
  },
  {
    path: ['query', 'remove'],
    usage: 'canonry query remove <project> <query...> [--format json]',
    run: async (input) => {
      const { removeQueries } = await import('../commands/query.js')
      const project = requireProject(input, 'query.remove', 'canonry query remove <project> <query...> [--format json]')
      const queries = input.positionals.slice(1)
      if (queries.length === 0) {
        throw usageError('Error: project name and at least one query required\nUsage: canonry query remove <project> <query...> [--format json]', {
          message: 'project name and at least one query required',
          details: {
            command: 'query.remove',
            usage: 'canonry query remove <project> <query...> [--format json]',
          },
        })
      }
      await removeQueries(project, queries, input.format)
    },
  },
  {
    path: ['query', 'delete'],
    usage: 'canonry query delete <project> <query...> [--format json]',
    run: async (input) => {
      const { removeQueries } = await import('../commands/query.js')
      const project = requireProject(input, 'query.delete', 'canonry query delete <project> <query...> [--format json]')
      const queries = input.positionals.slice(1)
      if (queries.length === 0) {
        throw usageError('Error: project name and at least one query required\nUsage: canonry query delete <project> <query...> [--format json]', {
          message: 'project name and at least one query required',
          details: {
            command: 'query.delete',
            usage: 'canonry query delete <project> <query...> [--format json]',
          },
        })
      }
      await removeQueries(project, queries, input.format)
    },
  },
  {
    path: ['query', 'list'],
    usage: 'canonry query list <project> [--format json]',
    run: async (input) => {
      const { listQueries } = await import('../commands/query.js')
      const project = requireProject(input, 'query.list', 'canonry query list <project> [--format json]')
      await listQueries(project, input.format)
    },
  },
  {
    path: ['query', 'import'],
    usage: 'canonry query import <project> <file> [--format json]',
    run: async (input) => {
      const { importQueries } = await import('../commands/query.js')
      const project = requireProject(input, 'query.import', 'canonry query import <project> <file> [--format json]')
      const filePath = requirePositional(input, 1, {
        command: 'query.import',
        usage: 'canonry query import <project> <file> [--format json]',
        message: 'project name and file path required',
      })
      await importQueries(project, filePath, input.format)
    },
  },
  {
    path: ['query', 'generate'],
    usage: 'canonry query generate <project> --provider <name> [--count <n>] [--save] [--format json]',
    options: {
      provider: stringOption(),
      count: stringOption(),
      save: { type: 'boolean', default: false },
    },
    run: async (input) => {
      const { generateQueries } = await import('../commands/query.js')
      const project = requireProject(
        input,
        'query.generate',
        'canonry query generate <project> --provider <name> [--count <n>] [--save] [--format json]',
      )
      const provider = requireStringOption(input, 'provider', {
        command: 'query.generate',
        usage: 'canonry query generate <project> --provider <name> [--count <n>] [--save] [--format json]',
        message: '--provider is required (e.g. gemini, openai, claude, perplexity, muse, local)',
      })
      await generateQueries(project, provider, {
        count: parseIntegerOption(input, 'count', {
          command: 'query.generate',
          usage: 'canonry query generate <project> --provider <name> [--count <n>] [--save] [--format json]',
          message: '--count must be an integer',
        }),
        save: getBoolean(input.values, 'save'),
        format: input.format,
      })
    },
  },
  {
    path: ['query'],
    usage: 'canonry query <add|replace|remove|delete|list|import|generate|workspace|preview|commit> <project> [args]',
    run: async (input) => {
      unknownSubcommand(input.positionals[0], {
        command: 'query',
        usage: 'canonry query <add|replace|remove|delete|list|import|generate|workspace|preview|commit> <project> [args]',
        available: ['add', 'replace', 'remove', 'delete', 'list', 'import', 'generate', 'workspace', 'preview', 'commit'],
      })
    },
  },
]
