import type { CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, getString, getStringArray, multiStringOption, parseIntegerOption, requireProject, requireStringOption, stringOption } from '../cli-command-helpers.js'

const CONNECT_USAGE = 'canonry social-stats connect <project> --platform facebook --account-id <id> [--target-key <property>] (--credentials-file <path> | --credential <key=value> ...) [--format json]'
const DISCONNECT_USAGE = 'canonry social-stats disconnect <project> --platform <platform> --account-id <id> [--format json]'
const STATUS_USAGE = 'canonry social-stats status <project> [--format json|jsonl]'
const SYNC_USAGE = 'canonry social-stats sync <project> [--platform <platform>] [--account-id <id>] [--days <n>] [--format json|jsonl]'
const POSTS_USAGE = 'canonry social-stats posts <project> [--platform <platform>] [--account-id <id>] [--target-key <property>] [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--limit 100] [--history] [--format json|jsonl]'

/** One command group for every social platform Canonry reads (Facebook Pages first). The server checks the platform and its credential keys, so a new platform needs no CLI change. */
export const SOCIAL_STATS_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['social-stats', 'connect'],
    usage: CONNECT_USAGE,
    help: 'Check a key with the platform and store it in config.yaml. Prefer --credentials-file (a JSON object; Facebook takes accessToken and an optional appSecret) so secrets stay out of shell history. --target-key names the Property of an Advanced portfolio the account belongs to. Connecting an account again replaces its key and Property and keeps its posts.',
    options: {
      platform: stringOption(),
      'account-id': stringOption(),
      'target-key': stringOption(),
      'credentials-file': stringOption(),
      credential: multiStringOption(),
    },
    run: async (input) => {
      const { socialStatsConnect } = await import('../commands/social-stats.js')
      const project = requireProject(input, 'social-stats.connect', CONNECT_USAGE)
      const platform = requireStringOption(input, 'platform', { command: 'social-stats.connect', usage: CONNECT_USAGE, message: '--platform is required' })
      const accountId = requireStringOption(input, 'account-id', { command: 'social-stats.connect', usage: CONNECT_USAGE, message: '--account-id is required' })
      await socialStatsConnect(project, {
        platform,
        accountId,
        targetKey: getString(input.values, 'target-key'),
        credentialsFile: getString(input.values, 'credentials-file'),
        credentials: getStringArray(input.values, 'credential') ?? [],
        format: input.format,
      })
    },
  },
  {
    path: ['social-stats', 'disconnect'],
    usage: DISCONNECT_USAGE,
    help: 'Remove an account\'s stored key. The posts already read and their numbers stay.',
    options: { platform: stringOption(), 'account-id': stringOption() },
    run: async (input) => {
      const { socialStatsDisconnect } = await import('../commands/social-stats.js')
      const project = requireProject(input, 'social-stats.disconnect', DISCONNECT_USAGE)
      const platform = requireStringOption(input, 'platform', { command: 'social-stats.disconnect', usage: DISCONNECT_USAGE, message: '--platform is required' })
      const accountId = requireStringOption(input, 'account-id', { command: 'social-stats.disconnect', usage: DISCONNECT_USAGE, message: '--account-id is required' })
      await socialStatsDisconnect(project, platform, accountId, { format: input.format })
    },
  },
  {
    path: ['social-stats', 'status'],
    usage: STATUS_USAGE,
    help: 'Connected accounts with their last sync, when their posts were last read and how many are stored. Secrets are never shown.',
    run: async (input) => {
      const { socialStatsStatus } = await import('../commands/social-stats.js')
      await socialStatsStatus(requireProject(input, 'social-stats.status', STATUS_USAGE), { format: input.format })
    },
  },
  {
    path: ['social-stats', 'sync'],
    usage: SYNC_USAGE,
    help: 'Read the posts of every connected account (or one platform\'s, or one account\'s) and store today\'s numbers. An account\'s first sync reads 365 days of posts, later ones 90. Also runs in the daily data refresh.',
    options: { platform: stringOption(), 'account-id': stringOption(), days: stringOption() },
    run: async (input) => {
      const { socialStatsSync } = await import('../commands/social-stats.js')
      const project = requireProject(input, 'social-stats.sync', SYNC_USAGE)
      const days = parseIntegerOption(input, 'days', { command: 'social-stats.sync', usage: SYNC_USAGE, message: '--days must be a whole number' })
      await socialStatsSync(project, { platform: getString(input.values, 'platform'), accountId: getString(input.values, 'account-id'), days, format: input.format })
    },
  },
  {
    path: ['social-stats', 'posts'],
    usage: POSTS_USAGE,
    help: 'Stored posts, newest first, with their latest totals: views, viewers, clicks, reactions, comments and shares. --history adds every daily reading. --start and --end filter by publish date. Never calls the platform. A number the platform did not give prints as a dash, never zero.',
    options: {
      platform: stringOption(),
      'account-id': stringOption(),
      'target-key': stringOption(),
      start: stringOption(),
      end: stringOption(),
      limit: stringOption(),
      history: { type: 'boolean' },
    },
    run: async (input) => {
      const { socialStatsPosts } = await import('../commands/social-stats.js')
      await socialStatsPosts(requireProject(input, 'social-stats.posts', POSTS_USAGE), {
        platform: getString(input.values, 'platform'),
        accountId: getString(input.values, 'account-id'),
        targetKey: getString(input.values, 'target-key'),
        startDate: getString(input.values, 'start'),
        endDate: getString(input.values, 'end'),
        limit: getString(input.values, 'limit'),
        history: getBoolean(input.values, 'history'),
        format: input.format,
      })
    },
  },
]
