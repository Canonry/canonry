import { WINDOW_SETS } from '@canonry/canonry-contracts'
import { SOURCES_USAGE, parseSourcesIncludeByQuery, parseSourcesQueryClass, showSources } from '../commands/sources.js'
import type { CliCommandInput, CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, getString, getStringArray, multiStringOption, parseIntegerOption, requireProject, stringOption } from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'

const RESULTS_EXPORT_USAGE = 'canonry results export <project> [--format json|csv] [--since <ISO>] [--until <ISO>] [--include-probes] [--output <path>|-]'

function parseResultsExportFormat(value: string | undefined): 'json' | 'csv' {
  if (value === undefined || value === 'json') return 'json'
  if (value === 'csv') return 'csv'
  throw usageError(`Error: --format must be "json" or "csv"\n\nUsage: ${RESULTS_EXPORT_USAGE}`)
}

const RESULTS_CLEAR_USAGE = 'canonry results clear <project> [--run <id> ...] [--research-run <id> ...] [--confirm] [--format json|jsonl]'

function parseHistoryPageOption(
  input: CliCommandInput,
  key: 'limit' | 'offset',
  usage: string,
): number | undefined {
  const value = getString(input.values, key)
  if (value === undefined) return undefined
  if (!/^\d+$/.test(value)) {
    throw usageError(`Error: --${key} must be a ${key === 'limit' ? 'whole number from 1 to 500' : 'nonnegative integer'}\nUsage: ${usage}`)
  }
  const parsed = Number(value)
  const valid = Number.isSafeInteger(parsed) && (key === 'limit' ? parsed >= 1 && parsed <= 500 : parsed >= 0)
  if (!valid) {
    throw usageError(`Error: --${key} must be a ${key === 'limit' ? 'whole number from 1 to 500' : 'nonnegative integer'}\nUsage: ${usage}`)
  }
  return parsed
}

export const OPERATOR_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['results', 'clear'],
    usage: RESULTS_CLEAR_USAGE,
    options: { run: multiStringOption(), 'research-run': multiStringOption(), confirm: { type: 'boolean', default: false } },
    run: async input => {
      const { clearResults } = await import('../commands/history.js')
      await clearResults(requireProject(input, 'results.clear', RESULTS_CLEAR_USAGE), {
        runIds: getStringArray(input.values, 'run') ?? [],
        researchRunIds: getStringArray(input.values, 'research-run') ?? [],
        confirm: getBoolean(input.values, 'confirm'),
        format: input.format,
      })
    },
  },
  {
    path: ['results', 'export'],
    fileFormats: ['json', 'csv'],
    usage: RESULTS_EXPORT_USAGE,
    options: {
      since: stringOption(),
      until: stringOption(),
      'include-probes': { type: 'boolean', default: false },
      output: { type: 'string', short: 'o' },
    },
    // `--output -` prints the export instead of writing it.
    writesLocalFile: ({ values }) => getString(values, 'output') !== '-',
    run: async (input) => {
      const { exportResults } = await import('../commands/results-export.js')
      const project = requireProject(input, 'results export', RESULTS_EXPORT_USAGE)
      await exportResults(project, {
        format: parseResultsExportFormat(getString(input.values, 'format')),
        outputFormat: input.format,
        since: getString(input.values, 'since'),
        until: getString(input.values, 'until'),
        includeProbes: getBoolean(input.values, 'include-probes'),
        output: getString(input.values, 'output'),
      })
    },
  },
  {
    path: ['status'],
    usage: 'canonry status <project>|--all [--problems] [--format json|jsonl]',
    options: { all: { type: 'boolean', default: false }, problems: { type: 'boolean', default: false } },
    run: async (input) => {
      const { showStatus } = await import('../commands/status.js')
      const all = getBoolean(input.values, 'all')
      const usage = 'canonry status <project>|--all [--problems] [--format json|jsonl]'
      const project = all ? undefined : requireProject(input, 'status', usage)
      await showStatus(project, input.format, { all, problems: getBoolean(input.values, 'problems') })
    },
  },
  {
    path: ['answerability'],
    usage: 'canonry answerability <project> [--from YYYY-MM-DD --to YYYY-MM-DD] [--signal <id>]... [--format json|jsonl]',
    help: 'Which stored evidence can answer a question about the project, for which dates, read from stored data only (no provider call). Each signal says what it answers, whether it is ready, the dates it holds and the tools that read it.',
    options: { from: stringOption(), to: stringOption(), signal: multiStringOption() },
    run: async (input) => {
      const { ANSWERABILITY_USAGE, showAnswerability } = await import('../commands/answerability.js')
      const project = requireProject(input, 'answerability', ANSWERABILITY_USAGE)
      await showAnswerability(project, {
        from: getString(input.values, 'from'),
        to: getString(input.values, 'to'),
        signals: getStringArray(input.values, 'signal'),
        format: input.format,
      })
    },
  },
  {
    path: ['evidence'],
    usage: 'canonry evidence <project> [--format json]',
    run: async (input) => {
      const { showEvidence } = await import('../commands/evidence.js')
      const project = requireProject(input, 'evidence', 'canonry evidence <project> [--format json]')
      await showEvidence(project, input.format)
    },
  },
  {
    path: ['history'],
    usage: 'canonry history <project> [--limit <1..500>] [--offset <n>] [--since <ISO>] [--until <ISO>] [--action <action>] [--action-prefix <prefix>] [--actor <actor>] [--entity-type <type>] [--exclude-entity-type <type>]... [--entity-id <id>] [--format json|jsonl]\n       canonry history --all [same filters]',
    options: {
      all: { type: 'boolean', default: false },
      limit: stringOption(),
      offset: stringOption(),
      since: stringOption(),
      until: stringOption(),
      'action-prefix': stringOption(),
      'exclude-entity-type': multiStringOption(),
      'entity-id': stringOption(),
      action: stringOption(),
      actor: stringOption(),
      'entity-type': stringOption(),
    },
    run: async (input) => {
      const { showHistory } = await import('../commands/history.js')
      const usage = 'canonry history <project> [--limit <1..500>] [--offset <n>] [--since <ISO>] [--until <ISO>] [--action <action>] [--action-prefix <prefix>] [--actor <actor>] [--entity-type <type>] [--exclude-entity-type <type>]... [--entity-id <id>] [--format json|jsonl]\n       canonry history --all [same filters]'
      if (getBoolean(input.values, 'all') && input.positionals.length > 0) throw usageError('Use a project or --all, not both.')
      const project = getBoolean(input.values, 'all') ? undefined : requireProject(input, 'history', usage)
      await showHistory(project, input.format, {
        limit: parseHistoryPageOption(input, 'limit', usage),
        offset: parseHistoryPageOption(input, 'offset', usage),
        since: getString(input.values, 'since'),
        until: getString(input.values, 'until'),
        actionPrefix: getString(input.values, 'action-prefix'),
        excludeEntityTypes: getStringArray(input.values, 'exclude-entity-type'),
        entityId: getString(input.values, 'entity-id'),
        action: getString(input.values, 'action'),
        actor: getString(input.values, 'actor'),
        entityType: getString(input.values, 'entity-type'),
      })
    },
  },
  {
    path: ['export'],
    textByDefault: true,
    usage: 'canonry export <project> [--include-results] [--include-secrets] [--format json]',
    options: {
      'include-results': { type: 'boolean', default: false },
      'include-secrets': { type: 'boolean', default: false },
    },
    run: async (input) => {
      const { exportProject } = await import('../commands/export-cmd.js')
      const project = requireProject(input, 'export', 'canonry export <project> [--include-results] [--include-secrets] [--format json]')
      await exportProject(project, {
        includeResults: getBoolean(input.values, 'include-results'),
        includeSecrets: getBoolean(input.values, 'include-secrets'),
        format: input.format,
      })
    },
  },
  {
    path: ['analytics'],
    windows: WINDOW_SETS.metrics,
    usage: 'canonry analytics <project> [--feature metrics|gaps|sources] [--window 7d|30d|90d|all] [--query-class all|branded|non-brand] [--topic <name>] [--format json]',
    options: {
      feature: stringOption(),
      window: stringOption(),
      'query-class': stringOption(),
      topic: stringOption(),
    },
    run: async (input) => {
      const { ANALYTICS_USAGE, parseAnalyticsQueryClass, showAnalytics } = await import('../commands/analytics.js')
      const project = requireProject(input, 'analytics', ANALYTICS_USAGE)
      const feature = getString(input.values, 'feature')
      const topic = getString(input.values, 'topic')
      // Only the trend reads by topic; gaps and sources would silently ignore it.
      if (topic !== undefined && feature !== 'metrics') {
        throw usageError(`Error: --topic narrows the metrics trend only; add --feature metrics\nUsage: ${ANALYTICS_USAGE}`, {
          message: '--topic needs --feature metrics',
          details: { command: 'analytics', usage: ANALYTICS_USAGE, option: 'topic' },
        })
      }
      await showAnalytics(project, {
        feature,
        window: getString(input.values, 'window'),
        queryClass: parseAnalyticsQueryClass(getString(input.values, 'query-class')),
        topic,
        format: input.format,
      })
    },
  },
  {
    path: ['sources'],
    windows: WINDOW_SETS.metrics,
    usage: SOURCES_USAGE,
    options: {
      rank: { type: 'boolean', default: false },
      'by-provider': { type: 'boolean', default: false },
      limit: stringOption(),
      window: stringOption(),
      'query-class': stringOption(),
      'run-id': stringOption(),
      'include-by-query': stringOption(),
      'last-sweeps': stringOption(),
    },
    run: async (input) => {
      const project = requireProject(input, 'sources', SOURCES_USAGE)
      await showSources(project, {
        rank: getBoolean(input.values, 'rank'),
        byProvider: getBoolean(input.values, 'by-provider'),
        limit: parseIntegerOption(input, 'limit', {
          message: '--limit must be an integer',
          usage: SOURCES_USAGE,
          command: 'sources',
        }),
        lastSweeps: parseIntegerOption(input, 'last-sweeps', {
          message: '--last-sweeps must be an integer',
          usage: SOURCES_USAGE,
          command: 'sources',
        }),
        window: getString(input.values, 'window'),
        runId: getString(input.values, 'run-id'),
        queryClass: parseSourcesQueryClass(getString(input.values, 'query-class')),
        includeByQuery: parseSourcesIncludeByQuery(getString(input.values, 'include-by-query')),
        format: input.format,
      })
    },
  },
  {
    path: ['apply'],
    help: 'Each document is previewed independently against current stored state; earlier previews do not change later ones. Webhook URL validation can resolve DNS.',
    usage: 'canonry apply <file...> [--dry-run] [--format json]',
    supportsDryRun: true,
    run: async (input) => {
      const { applyConfigs } = await import('../commands/apply.js')
      if (input.positionals.length === 0) {
        throw usageError('Error: at least one file path is required\nUsage: canonry apply <file...> [--format json]', {
          message: 'at least one file path is required',
          details: {
            command: 'apply',
            usage: 'canonry apply <file...> [--dry-run] [--format json]',
          },
        })
      }
      await applyConfigs(input.positionals, input.format, { dryRun: input.dryRun })
    },
  },
]
