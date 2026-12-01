import { WEB_ANALYTICS_WINDOWS } from '@canonry/canonry-contracts'
import type { CliCommandSpec } from '../cli-dispatch.js'
import { getString, getStringArray, multiStringOption, parseIntegerOption, requireProject, requireStringOption, stringOption } from '../cli-command-helpers.js'

const PROVIDERS_USAGE = 'canonry web-analytics providers [--format json]'
const CONNECT_USAGE = 'canonry web-analytics connect <project> --provider <id> (--credentials-file <path> | --credential <key=value> ...) [--setting <key=value> ...] [--format json]'
const DISCONNECT_USAGE = 'canonry web-analytics disconnect <project> --provider <id> [--format json]'
const STATUS_USAGE = 'canonry web-analytics status <project> [--format json]'
const SYNC_USAGE = 'canonry web-analytics sync <project> [--provider <id>] [--days 30] [--format json]'
const AI_REFERRALS_USAGE = `canonry web-analytics ai-referrals <project> [--provider <id>] [--window ${WEB_ANALYTICS_WINDOWS.join('|')}] [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--limit 50] [--format json|jsonl]`

/**
 * One command group for every web analytics provider (Amplitude first). The
 * flags are provider-neutral: a provider's credential and setting keys come
 * from `canonry web-analytics providers`, so a new provider needs no CLI change.
 */
export const WEB_ANALYTICS_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['web-analytics', 'providers'],
    usage: PROVIDERS_USAGE,
    help: 'List web analytics providers and the credential and setting keys each takes on connect. No provider call.',
    run: async (input) => {
      const { webAnalyticsProviders } = await import('../commands/web-analytics.js')
      await webAnalyticsProviders({ format: input.format })
    },
  },
  {
    path: ['web-analytics', 'connect'],
    usage: CONNECT_USAGE,
    help: 'Check credentials with one provider read and store them in config.yaml. Prefer --credentials-file (a JSON object of credential keys) so secrets stay out of shell history. Reconnecting to another data source deletes the provider\'s stored counts.',
    options: {
      provider: stringOption(),
      'credentials-file': stringOption(),
      credential: multiStringOption(),
      setting: multiStringOption(),
    },
    run: async (input) => {
      const { webAnalyticsConnect } = await import('../commands/web-analytics.js')
      const project = requireProject(input, 'web-analytics.connect', CONNECT_USAGE)
      const provider = requireStringOption(input, 'provider', { command: 'web-analytics.connect', usage: CONNECT_USAGE, message: '--provider is required' })
      await webAnalyticsConnect(project, {
        provider,
        credentialsFile: getString(input.values, 'credentials-file'),
        credentials: getStringArray(input.values, 'credential') ?? [],
        settings: getStringArray(input.values, 'setting') ?? [],
        format: input.format,
      })
    },
  },
  {
    path: ['web-analytics', 'disconnect'],
    usage: DISCONNECT_USAGE,
    help: 'Remove a provider\'s stored credentials and delete its stored counts for the project.',
    options: { provider: stringOption() },
    run: async (input) => {
      const { webAnalyticsDisconnect } = await import('../commands/web-analytics.js')
      const project = requireProject(input, 'web-analytics.disconnect', DISCONNECT_USAGE)
      const provider = requireStringOption(input, 'provider', { command: 'web-analytics.disconnect', usage: DISCONNECT_USAGE, message: '--provider is required' })
      await webAnalyticsDisconnect(project, provider, { format: input.format })
    },
  },
  {
    path: ['web-analytics', 'status'],
    usage: STATUS_USAGE,
    help: 'Connected providers with their settings, last sync and the dates their stored counts cover. Secrets are never shown.',
    run: async (input) => {
      const { webAnalyticsStatus } = await import('../commands/web-analytics.js')
      const project = requireProject(input, 'web-analytics.status', STATUS_USAGE)
      await webAnalyticsStatus(project, { format: input.format })
    },
  },
  {
    path: ['web-analytics', 'sync'],
    usage: SYNC_USAGE,
    help: 'Pull aggregate AI-referral counts and daily site totals from every connected provider (or one) and wait. Also runs in the daily data refresh.',
    options: { provider: stringOption(), days: stringOption() },
    run: async (input) => {
      const { webAnalyticsSync } = await import('../commands/web-analytics.js')
      const project = requireProject(input, 'web-analytics.sync', SYNC_USAGE)
      const days = parseIntegerOption(input, 'days', { command: 'web-analytics.sync', usage: SYNC_USAGE, message: '--days must be a whole number' })
      await webAnalyticsSync(project, { provider: getString(input.values, 'provider'), days, format: input.format })
    },
  },
  {
    path: ['web-analytics', 'ai-referrals'],
    windows: WEB_ANALYTICS_WINDOWS,
    usage: AI_REFERRALS_USAGE,
    help: 'Stored AI-referral counts by engine, day, source and landing page, with the share of all counted traffic. Never calls the provider. An unmeasured day reads as not synced, never zero.',
    options: { provider: stringOption(), window: stringOption(), start: stringOption(), end: stringOption(), limit: stringOption() },
    run: async (input) => {
      const { webAnalyticsAiReferrals } = await import('../commands/web-analytics.js')
      const project = requireProject(input, 'web-analytics.ai-referrals', AI_REFERRALS_USAGE)
      await webAnalyticsAiReferrals(project, {
        provider: getString(input.values, 'provider'),
        window: getString(input.values, 'window'),
        startDate: getString(input.values, 'start'),
        endDate: getString(input.values, 'end'),
        limit: getString(input.values, 'limit'),
        format: input.format,
      })
    },
  },
]
