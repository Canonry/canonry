import type { CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, requireProject, requirePositional, getString, parseIntegerOption, stringOption } from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'

const CITATION_URLS_USAGE = 'canonry citations urls <project> [--window 7d|30d|90d|all] [--domain <host>] [--category forum,social,video] [--provider <id>] [--query-class all|branded|non-brand] [--new-in-latest] [--sort answers|newest] [--limit 100] [--cursor <next-cursor>] [--format json|jsonl]'

export const INTELLIGENCE_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['insights'],
    usage: 'canonry insights <project> [--type <type|prefix*>] [--severity <low|medium|high|critical>] [--limit <n>] [--dismissed] [--run-id <id>] [--format json]',
    options: {
      dismissed: { type: 'boolean' },
      'run-id': { type: 'string' },
      type: { type: 'string' },
      severity: { type: 'string' },
      limit: { type: 'string' },
    },
    run: async (input) => {
      const { listInsights } = await import('../commands/insights.js')
      const usage = 'canonry insights <project> [--type <type|prefix*>] [--severity <low|medium|high|critical>] [--limit <n>] [--dismissed] [--run-id <id>] [--format json]'
      const project = requireProject(input, 'insights', usage)
      const dismissed = input.values.dismissed === true
      const runId = getString(input.values, 'run-id')
      const type = getString(input.values, 'type')
      const severity = getString(input.values, 'severity')
      const limit = parseIntegerOption(input, 'limit', { message: 'limit must be an integer', usage, command: 'insights' })
      await listInsights(project, { dismissed, runId, type, severity, limit, format: input.format })
    },
  },
  {
    path: ['insights', 'dismiss'],
    usage: 'canonry insights dismiss <project> <id> [--format json]',
    options: {},
    run: async (input) => {
      const { dismissInsight } = await import('../commands/insights.js')
      const usage = 'canonry insights dismiss <project> <id> [--format json]'
      const project = requireProject(input, 'insights dismiss', usage)
      const id = requirePositional(input, 1, { command: 'insights dismiss', usage, message: 'insight ID is required' })
      await dismissInsight(project, id, { format: input.format })
    },
  },
  {
    path: ['health'],
    usage: 'canonry health <project> [--history] [--limit <n>] [--format json]',
    options: {
      history: { type: 'boolean' },
      limit: { type: 'string' },
    },
    run: async (input) => {
      const { showHealth } = await import('../commands/health-cmd.js')
      const usage = 'canonry health <project> [--history] [--limit <n>] [--format json]'
      const project = requireProject(input, 'health', usage)
      const history = input.values.history === true
      const limit = parseIntegerOption(input, 'limit', {
        command: 'health',
        usage,
        message: '--limit must be an integer',
      })
      await showHealth(project, { history, limit, format: input.format })
    },
  },
  {
    path: ['activity'],
    usage: 'canonry activity [--since <iso>] [--format json]',
    options: {
      since: { type: 'string' },
    },
    allowPositionals: false,
    run: async (input) => {
      const { showActivity } = await import('../commands/activity.js')
      await showActivity({ since: getString(input.values, 'since'), format: input.format })
    },
  },
  {
    path: ['overview'],
    usage: 'canonry overview <project>|--all [--location <label>] [--since <iso>] [--format json]',
    options: {
      location: { type: 'string' },
      since: { type: 'string' },
      all: { type: 'boolean' },
    },
    allowPositionals: true,
    run: async (input) => {
      const { showAllOverviews, showOverview } = await import('../commands/overview.js')
      const usage = 'canonry overview <project>|--all [--location <label>] [--since <iso>] [--format json]'
      const all = getBoolean(input.values, 'all')
      const location = getString(input.values, 'location')
      const since = getString(input.values, 'since')
      if (all) {
        await showAllOverviews({ format: input.format, location, since })
        return
      }
      const project = requireProject(input, 'overview', usage)
      await showOverview(project, { format: input.format, location, since })
    },
  },
  {
    path: ['search'],
    usage: 'canonry search <project> <query> [--kinds <snapshot,insight,research,social,review|all>] [--target <key>] [--market <key>] [--provider <name>] [--query-class <branded|non-brand>] [--limit <n>] [--format json]',
    options: {
      limit: { type: 'string' },
      kinds: { type: 'string' },
      target: { type: 'string' },
      market: { type: 'string' },
      provider: { type: 'string' },
      'query-class': { type: 'string' },
    },
    run: async (input) => {
      const { searchProject } = await import('../commands/search.js')
      const { ALL_SEARCH_HIT_KINDS, queryClassSchema, searchHitKindSchema } = await import('@canonry/canonry-contracts')
      const usage = 'canonry search <project> <query> [--kinds <snapshot,insight,research,social,review|all>] [--target <key>] [--market <key>] [--provider <name>] [--query-class <branded|non-brand>] [--limit <n>] [--format json]'
      const project = requireProject(input, 'search', usage)
      const query = requirePositional(input, 1, { command: 'search', usage, message: 'query is required' })
      const limit = parseIntegerOption(input, 'limit', {
        command: 'search',
        usage,
        message: '--limit must be an integer',
      })
      const rawKinds = getString(input.values, 'kinds')
      let kinds: Array<import('@canonry/canonry-contracts').SearchHitKind> | undefined
      if (rawKinds !== undefined) {
        const parsedKinds: Array<import('@canonry/canonry-contracts').SearchHitKind> = []
        for (const token of rawKinds.split(',').map(part => part.trim()).filter(Boolean)) {
          if (token === 'all') {
            for (const kind of ALL_SEARCH_HIT_KINDS) {
              if (!parsedKinds.includes(kind)) parsedKinds.push(kind)
            }
            continue
          }
          const parsed = searchHitKindSchema.safeParse(token)
          if (!parsed.success) {
            throw usageError(`Error: invalid --kinds value "${token}" (valid: ${searchHitKindSchema.options.join(', ')}, all)\nUsage: ${usage}`, {
              message: `invalid --kinds value "${token}"`,
            })
          }
          if (!parsedKinds.includes(parsed.data)) parsedKinds.push(parsed.data)
        }
        if (parsedKinds.length === 0) {
          throw usageError(`Error: --kinds must specify at least one kind (${searchHitKindSchema.options.join(', ')}, all)\nUsage: ${usage}`, {
            message: '--kinds must specify at least one kind',
          })
        }
        kinds = parsedKinds
      }
      const rawQueryClass = getString(input.values, 'query-class')
      let queryClass: import('@canonry/canonry-contracts').QueryClass | undefined
      if (rawQueryClass !== undefined) {
        const parsedClass = queryClassSchema.safeParse(rawQueryClass.trim())
        if (!parsedClass.success) {
          throw usageError(`Error: invalid --query-class "${rawQueryClass}" (valid: ${queryClassSchema.options.join(', ')})\nUsage: ${usage}`, {
            message: `invalid --query-class "${rawQueryClass}"`,
          })
        }
        queryClass = parsedClass.data
      }
      const targetKey = getString(input.values, 'target')?.trim() || undefined
      const marketKey = getString(input.values, 'market')?.trim() || undefined
      const provider = getString(input.values, 'provider')?.trim() || undefined
      await searchProject(project, {
        query,
        limit,
        ...(kinds !== undefined ? { kinds } : {}),
        ...(targetKey !== undefined ? { targetKey } : {}),
        ...(marketKey !== undefined ? { marketKey } : {}),
        ...(provider !== undefined ? { provider } : {}),
        ...(queryClass !== undefined ? { queryClass } : {}),
        format: input.format,
      })
    },
  },
  {
    path: ['citations', 'visibility'],
    usage: 'canonry citations visibility <project> [--format json]',
    options: {},
    run: async (input) => {
      const { showCitationVisibility } = await import('../commands/citations.js')
      const usage = 'canonry citations visibility <project> [--format json]'
      const project = requireProject(input, 'citations visibility', usage)
      await showCitationVisibility(project, { format: input.format })
    },
  },
  {
    path: ['citations', 'urls'],
    usage: CITATION_URLS_USAGE,
    options: {
      window: stringOption(),
      domain: stringOption(),
      category: stringOption(),
      provider: stringOption(),
      'query-class': stringOption(),
      'new-in-latest': { type: 'boolean', default: false },
      sort: stringOption(),
      limit: stringOption(),
      cursor: stringOption(),
    },
    run: async (input) => {
      const { showCitationUrls } = await import('../commands/citations.js')
      const project = requireProject(input, 'citations urls', CITATION_URLS_USAGE)
      const limit = parseIntegerOption(input, 'limit', { command: 'citations.urls', usage: CITATION_URLS_USAGE, message: '--limit must be an integer' })
      await showCitationUrls(project, {
        window: getString(input.values, 'window'),
        domain: getString(input.values, 'domain'),
        category: getString(input.values, 'category'),
        provider: getString(input.values, 'provider'),
        queryClass: getString(input.values, 'query-class'),
        newInLatest: input.values['new-in-latest'] === true ? true : undefined,
        sort: getString(input.values, 'sort'),
        limit,
        cursor: getString(input.values, 'cursor'),
        format: input.format,
      })
    },
  },
]
