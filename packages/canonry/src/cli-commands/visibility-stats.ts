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
  'canonry visibility-stats <project> [--since <iso>] [--until <iso>] [--month <YYYY-MM>] [--last-runs <n>] [--by-provider] [--share-of-voice] [--query-class branded|non-brand] [--format json|jsonl]'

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
    help: 'Per-question mention and citation counts from stored sweeps. TOTAL pools branded and non-brand questions; the lines under it split it by question class (JSON: byQueryClass, and queryClass on each row). --query-class picks the class for --share-of-voice only; it does not filter the counts.',
    options: {
      since: stringOption(),
      until: stringOption(),
      month: stringOption(),
      'last-runs': stringOption(),
      'by-provider': { type: 'boolean', default: false },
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
        byProvider: getBoolean(input.values, 'by-provider'),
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
