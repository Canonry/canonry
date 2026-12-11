import { visibilityCompareSelectionSchema, type VisibilityCompareSelection } from '@canonry/canonry-contracts'
import type { CliCommandSpec, CliValues } from '../cli-dispatch.js'
import {
  getBoolean,
  getString,
  parseIntegerOption,
  requireProject,
  stringOption,
} from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'

const USAGE =
  'canonry visibility-stats <project> [--since <iso>] [--until <iso>] [--month <YYYY-MM>] [--last-runs <n>] [--by provider|topic] [--by-provider] [--topic <name>] [--share-of-voice] [--query-class branded|non-brand] [--format json|jsonl]'

/** `--by provider|topic`; `--by-provider` stays as the older spelling of `--by provider`. */
function parseGroupBy(by: string | undefined, byProvider: boolean): 'provider' | 'topic' | undefined {
  if (by !== undefined && by !== 'provider' && by !== 'topic') {
    throw usageError(`Error: --by must be "provider" or "topic" (got "${by}")\nUsage: ${USAGE}`, {
      message: '--by must be "provider" or "topic"',
      details: { command: 'visibility-stats', usage: USAGE },
    })
  }
  if (byProvider && by === 'topic') {
    throw usageError(`Error: --by-provider and --by topic cannot be combined; by-topic rows already carry per-engine counts\nUsage: ${USAGE}`, {
      message: '--by-provider and --by topic cannot be combined',
      details: { command: 'visibility-stats', usage: USAGE },
    })
  }
  return by ?? (byProvider ? 'provider' : undefined)
}

/** Branded and non-brand are the only classes; there is deliberately no "all" — pooling them is the bug this option exists to prevent. */
function parseQueryClass(value: string | undefined): 'branded' | 'non-brand' | undefined {
  if (value === undefined || value === '') return undefined
  if (value !== 'branded' && value !== 'non-brand') {
    throw usageError(`Error: --query-class must be "branded" or "non-brand" (got "${value}")`, {
      message: `--query-class must be "branded" or "non-brand" (got "${value}")`,
      details: { command: 'visibility-stats', option: 'query-class', value },
    })
  }
  return value
}

const COMPARE_USAGE = 'canonry visibility-compare <project> --from <YYYY-MM> --to <YYYY-MM> [--scope project|group|market|property] [--scope-key <key>] [--market-key <key>] [--provider <engine>] [--location <label|none>] [--format json]'

const COMPARE_SELECTION_FLAGS: Record<string, string> = {
  scope: '--scope',
  scopeKey: '--scope-key',
  marketKey: '--market-key',
  provider: '--provider',
  location: '--location',
}

/** A bad selector is a usage error (exit 1), never a raw validation dump. */
function parseCompareSelection(values: CliValues): VisibilityCompareSelection {
  const parsed = visibilityCompareSelectionSchema.safeParse({
    scope: getString(values, 'scope'),
    scopeKey: getString(values, 'scope-key'),
    marketKey: getString(values, 'market-key'),
    provider: getString(values, 'provider'),
    location: getString(values, 'location'),
  })
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]!
  const flag = COMPARE_SELECTION_FLAGS[String(issue.path[0])] ?? '--scope'
  const message = flag === '--scope' ? '--scope must be one of: project, group, market, property' : `${flag} must not be empty`
  throw usageError(`Error: ${message}\nUsage: ${COMPARE_USAGE}`, {
    message,
    details: { command: 'visibility-compare', usage: COMPARE_USAGE },
  })
}

export const VISIBILITY_STATS_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['visibility-stats'],
    usage: USAGE,
    help: 'Per-query mention and citation counts from stored sweeps. TOTAL pools branded and non-brand queries; the lines under it split it by query class (JSON: byQueryClass, and queryClass on each row). --query-class picks the class for --share-of-voice and --by topic only; it does not filter the per-query counts. --by topic adds one row per query topic plus Unassigned, read through current membership, with per-engine counts (JSON: byTopic; JSONL streams those rows). --topic narrows every figure to one topic\'s current queries ("Unassigned" for queries with no topic).',
    options: {
      since: stringOption(),
      until: stringOption(),
      month: stringOption(),
      'last-runs': stringOption(),
      by: stringOption(),
      'by-provider': { type: 'boolean', default: false },
      topic: stringOption(),
      'share-of-voice': { type: 'boolean', default: false },
      'query-class': stringOption(),
    },
    run: async (input) => {
      const { showVisibilityStats } = await import('../commands/visibility-stats.js')
      const project = requireProject(input, 'visibility-stats', USAGE)
      await showVisibilityStats(project, {
        since: getString(input.values, 'since'),
        until: getString(input.values, 'until'),
        month: getString(input.values, 'month'),
        lastRuns: parseIntegerOption(input, 'last-runs', {
          command: 'visibility-stats',
          usage: USAGE,
          message: '--last-runs must be an integer',
        }),
        groupBy: parseGroupBy(getString(input.values, 'by'), getBoolean(input.values, 'by-provider')),
        topic: getString(input.values, 'topic'),
        shareOfVoice: getBoolean(input.values, 'share-of-voice'),
        queryClass: parseQueryClass(getString(input.values, 'query-class')),
        format: input.format,
      })
    },
  },
  {
    path: ['visibility-compare'],
    usage: COMPARE_USAGE,
    options: {
      from: stringOption(),
      to: stringOption(),
      scope: stringOption(),
      'scope-key': stringOption(),
      'market-key': stringOption(),
      provider: stringOption(),
      location: stringOption(),
    },
    run: async (input) => {
      const { showVisibilityCompare } = await import('../commands/visibility-stats.js')
      const project = requireProject(input, 'visibility-compare', COMPARE_USAGE)
      await showVisibilityCompare(project, {
        from: getString(input.values, 'from'),
        to: getString(input.values, 'to'),
        ...parseCompareSelection(input.values),
        format: input.format,
      })
    },
  },
]
