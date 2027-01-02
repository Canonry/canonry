import type { CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, requireProject, requirePositional, getString, parseIntegerOption, stringOption } from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'

const ANSWER_MENTIONS_USAGE = 'canonry answer-mentions <project> [--query-class non-brand|branded] [--query-contains <text>] [--brand <name>] [--provider <id>] [--target <key>] [--market <key>] [--window 7d|30d|90d|all] [--limit <n>] [--offset <n>] [--format json|jsonl]'
const CITATION_URLS_USAGE = 'canonry citations urls <project> [--window 7d|30d|90d|all] [--domain <host>] [--category own,forum,social,video] [--provider <id>] [--query-class all|branded|non-brand] [--query <text>] [--new-in-latest] [--sort answers|newest] [--limit 100] [--cursor <next-cursor>] [--format json|jsonl]'
const CITATION_SOCIAL_USAGE = 'canonry citations social <project> [--window 7d|30d|90d|all] [--platform youtube,reddit] [--owner own,competitor,other,unknown] [--competitor <domain>] [--provider <id>] [--query-class all|branded|non-brand] [--query <text>] [--new-in-latest] [--sort answers|newest] [--limit <n>] [--cursor <cursor>] [--format json|jsonl]'
const CITATION_SOCIAL_LOOKUP_USAGE = 'canonry citations social-lookup <project> [--limit <n>] [--retry-unavailable] [--format json]'
const SOURCE_OWNERS_LIST_USAGE = 'canonry source-owners list <project> [--format json]'
const SOURCE_OWNERS_SET_USAGE = 'canonry source-owners set <project> <pattern> --owner own|competitor [--competitor <domain>] [--format json]'
const SOURCE_OWNERS_REMOVE_USAGE = 'canonry source-owners remove <project> <pattern> [--format json]'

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
    path: ['insights', 'get'],
    usage: 'canonry insights get <project> <id> [--format json]',
    help: 'Read one stored insight by ID, including a dismissed insight.',
    run: async input => {
      const { getInsight } = await import('../commands/insights.js')
      const usage = 'canonry insights get <project> <id> [--format json]'
      const project = requireProject(input, 'insights.get', usage)
      const id = requirePositional(input, 1, { command: 'insights.get', usage, message: 'insight ID is required' })
      await getInsight(project, id, input.format)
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
    usage: 'canonry overview <project>|--all [--summary] [--location <label>] [--since <iso>] [--format json]',
    help: '--summary reads the compact dashboard fields for one project; it cannot be combined with --all.',
    options: {
      location: { type: 'string' },
      since: { type: 'string' },
      all: { type: 'boolean' },
      summary: { type: 'boolean' },
    },
    allowPositionals: true,
    run: async (input) => {
      const { showAllOverviews, showOverview } = await import('../commands/overview.js')
      const usage = 'canonry overview <project>|--all [--summary] [--location <label>] [--since <iso>] [--format json]'
      const all = getBoolean(input.values, 'all')
      const summary = getBoolean(input.values, 'summary')
      const location = getString(input.values, 'location')
      const since = getString(input.values, 'since')
      if (all && summary) throw usageError('Error: --summary requires a single project and cannot be combined with --all', {
        details: { command: 'overview', usage },
      })
      if (all) {
        await showAllOverviews({ format: input.format, location, since })
        return
      }
      const project = requireProject(input, 'overview', usage)
      await showOverview(project, { format: input.format, location, since, summary })
    },
  },
  {
    path: ['answer-mentions'],
    usage: ANSWER_MENTIONS_USAGE,
    help: 'Count stored answers naming tracked brands and competitors. Filter query text by literal substring. Use --brand to check an additional name. Defaults to non-brand queries across all history.',
    options: {
      'query-class': stringOption(), 'query-contains': stringOption(), brand: stringOption(), provider: stringOption(),
      target: stringOption(), market: stringOption(), window: stringOption(), limit: stringOption(), offset: stringOption(),
    },
    run: async input => {
      const { showAnswerMentions } = await import('../commands/answer-mentions.js')
      const { answerMentionsQuerySchema, parseDecimalInteger } = await import('@canonry/canonry-contracts')
      const project = requireProject(input, 'answer-mentions', ANSWER_MENTIONS_USAGE)
      const option = (key: string) => getString(input.values, key)
      const limit = option('limit')
      const offset = option('offset')
      const parsed = answerMentionsQuerySchema.safeParse({
        queryClass: option('query-class'), queryContains: option('query-contains'), brand: option('brand'),
        provider: option('provider'), targetKey: option('target'), marketKey: option('market'), window: option('window'),
        limit: limit === undefined ? undefined : parseDecimalInteger(limit),
        offset: offset === undefined ? undefined : parseDecimalInteger(offset),
      })
      if (!parsed.success) throw usageError('Invalid answer mention filters', {
        message: 'Invalid answer mention filters',
        details: { command: 'answer-mentions', usage: ANSWER_MENTIONS_USAGE, issues: parsed.error.issues },
      })
      await showAnswerMentions(project, parsed.data, input.format)
    },
  },
  {
    path: ['search'],
    help: 'Search returns ranked snippets. totalHits counts only the hits returned across all kinds (default 25, maximum 50). If truncated is true, more hits matched. Use `canonry answer-mentions <project>` to count answers naming each brand or competitor.',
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
      query: stringOption(),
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
        query: getString(input.values, 'query'),
        newInLatest: input.values['new-in-latest'] === true ? true : undefined,
        sort: getString(input.values, 'sort'),
        limit,
        cursor: getString(input.values, 'cursor'),
        format: input.format,
      })
    },
  },
  {
    path: ['citations', 'social'],
    usage: CITATION_SOCIAL_USAGE,
    help: 'Cited social posts, one row per thread, video or post, with title, community or channel, and owner. --query reads one query by its exact text.',
    options: {
      window: stringOption(),
      platform: stringOption(),
      owner: stringOption(),
      competitor: stringOption(),
      provider: stringOption(),
      'query-class': stringOption(),
      query: stringOption(),
      'new-in-latest': { type: 'boolean', default: false },
      sort: stringOption(),
      limit: stringOption(),
      cursor: stringOption(),
    },
    run: async (input) => {
      const { showCitedSocial } = await import('../commands/citations.js')
      const project = requireProject(input, 'citations social', CITATION_SOCIAL_USAGE)
      const limit = parseIntegerOption(input, 'limit', { command: 'citations.social', usage: CITATION_SOCIAL_USAGE, message: '--limit must be an integer' })
      await showCitedSocial(project, {
        window: getString(input.values, 'window'),
        platform: getString(input.values, 'platform'),
        owner: getString(input.values, 'owner'),
        competitor: getString(input.values, 'competitor'),
        provider: getString(input.values, 'provider'),
        queryClass: getString(input.values, 'query-class'),
        query: getString(input.values, 'query'),
        newInLatest: input.values['new-in-latest'] === true ? true : undefined,
        sort: getString(input.values, 'sort'),
        limit,
        cursor: getString(input.values, 'cursor'),
        format: input.format,
      })
    },
  },
  {
    path: ['citations', 'social-lookup'],
    usage: CITATION_SOCIAL_LOOKUP_USAGE,
    help: 'Store the title and channel of cited YouTube videos (one request to YouTube per video), so citations social can say who owns them. --retry-unavailable also asks again about videos stored as having no public record.',
    options: { limit: stringOption(), 'retry-unavailable': { type: 'boolean', default: false } },
    run: async (input) => {
      const { lookupCitedSocial } = await import('../commands/citations.js')
      const project = requireProject(input, 'citations social-lookup', CITATION_SOCIAL_LOOKUP_USAGE)
      const limit = parseIntegerOption(input, 'limit', { command: 'citations.social-lookup', usage: CITATION_SOCIAL_LOOKUP_USAGE, message: '--limit must be an integer' })
      await lookupCitedSocial(project, { limit, retryUnavailable: getBoolean(input.values, 'retry-unavailable'), format: input.format })
    },
  },
  {
    path: ['source-owners', 'list'],
    usage: SOURCE_OWNERS_LIST_USAGE,
    help: 'List who owns which cited social channel, community, profile or post for this project. A stale entry names a competitor the project no longer tracks.',
    options: {},
    run: async (input) => {
      const { listSourceOwners } = await import('../commands/source-owners.js')
      const project = requireProject(input, 'source-owners list', SOURCE_OWNERS_LIST_USAGE)
      await listSourceOwners(project, { format: input.format })
    },
  },
  {
    path: ['source-owners', 'set'],
    usage: SOURCE_OWNERS_SET_USAGE,
    help: 'Assign a social channel, community, profile or post to the project\'s own brand or to a tracked competitor. The same pattern again replaces its owner.',
    options: { owner: stringOption(), competitor: stringOption() },
    run: async (input) => {
      const { setSourceOwner } = await import('../commands/source-owners.js')
      const project = requireProject(input, 'source-owners set', SOURCE_OWNERS_SET_USAGE)
      const pattern = requirePositional(input, 1, { command: 'source-owners set', usage: SOURCE_OWNERS_SET_USAGE, message: 'pattern is required, such as youtube.com/@handle or reddit.com/r/name' })
      const owner = getString(input.values, 'owner')
      if (owner !== 'own' && owner !== 'competitor') {
        throw usageError(`Error: --owner must be own or competitor\nUsage: ${SOURCE_OWNERS_SET_USAGE}`, {
          message: '--owner must be own or competitor',
          details: { command: 'source-owners set', usage: SOURCE_OWNERS_SET_USAGE },
        })
      }
      await setSourceOwner(project, { pattern, owner, competitor: getString(input.values, 'competitor') }, { format: input.format })
    },
  },
  {
    path: ['source-owners', 'remove'],
    usage: SOURCE_OWNERS_REMOVE_USAGE,
    help: 'Remove a source owner. Rows it covered read as other or unknown again.',
    options: {},
    run: async (input) => {
      const { removeSourceOwner } = await import('../commands/source-owners.js')
      const project = requireProject(input, 'source-owners remove', SOURCE_OWNERS_REMOVE_USAGE)
      const pattern = requirePositional(input, 1, { command: 'source-owners remove', usage: SOURCE_OWNERS_REMOVE_USAGE, message: 'pattern is required (from source-owners list)' })
      await removeSourceOwner(project, pattern, { format: input.format })
    },
  },
]
