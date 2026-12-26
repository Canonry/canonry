import { WEB_ANALYTICS_WINDOWS } from '@canonry/canonry-contracts'
import type { CliCommandSpec } from '../cli-dispatch.js'
import { getString, getStringArray, multiStringOption, parseIntegerOption, requireProject, requireStringOption, stringOption } from '../cli-command-helpers.js'

const PROVIDERS_USAGE = 'canonry web-analytics providers [--format json]'
const CONNECT_USAGE = 'canonry web-analytics connect <project> --provider <id> [--target-key <property>] [--expected-revision <revision>] (--credentials-file <path> | --credential <key=value> ...) [--setting <key=value> ...] [--format json]'
const DISCONNECT_USAGE = 'canonry web-analytics disconnect <project> --provider <id> [--target-key <property>] [--expected-revision <revision>] [--format json]'
const REVISION_HELP = 'Pass --expected-revision with the revision from status to reject changes since you checked, or "absent" to require no existing connection.'
const STATUS_USAGE = 'canonry web-analytics status <project> [--include-conflicts] [--format json]'
const SYNC_USAGE = 'canonry web-analytics sync <project> [--provider <id>] [--target-key <property>] [--days 30] [--format json]'
const AI_REFERRALS_USAGE = `canonry web-analytics ai-referrals <project> [--provider <id>] [--target-key <property>] [--window ${WEB_ANALYTICS_WINDOWS.join('|')}] [--start YYYY-MM-DD] [--end YYYY-MM-DD] [--limit 50] [--format json|jsonl]`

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
    help: `Check credentials with one provider read and store them in config.yaml. Prefer --credentials-file (a JSON object of credential keys) so secrets stay out of shell history. --target-key binds the connection to one Property of an Advanced portfolio, beside the other Properties' connections. Reconnecting to another data source deletes that connection's stored counts. ${REVISION_HELP}`,
    options: {
      provider: stringOption(),
      'target-key': stringOption(),
      'expected-revision': stringOption(),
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
        targetKey: getString(input.values, 'target-key'),
        expectedRevision: getString(input.values, 'expected-revision'),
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
    help: `Delete the stored credentials and counts for the project-wide connection or use --target-key for one Property. ${REVISION_HELP}`,
    options: { provider: stringOption(), 'target-key': stringOption(), 'expected-revision': stringOption() },
    run: async (input) => {
      const { webAnalyticsDisconnect } = await import('../commands/web-analytics.js')
      const project = requireProject(input, 'web-analytics.disconnect', DISCONNECT_USAGE)
      const provider = requireStringOption(input, 'provider', { command: 'web-analytics.disconnect', usage: DISCONNECT_USAGE, message: '--provider is required' })
      await webAnalyticsDisconnect(project, provider, {
        targetKey: getString(input.values, 'target-key'),
        expectedRevision: getString(input.values, 'expected-revision'),
        format: input.format,
      })
    },
  },
  {
    path: ['web-analytics', 'status'],
    usage: STATUS_USAGE,
    options: { 'include-conflicts': { type: 'boolean' } },
    help: 'Connections (per provider, and per Property when bound to one) with their revisions, settings, last sync and the dates their stored counts cover. Secrets are never shown.',
    run: async (input) => {
      const { webAnalyticsStatus } = await import('../commands/web-analytics.js')
      const project = requireProject(input, 'web-analytics.status', STATUS_USAGE)
      await webAnalyticsStatus(project, { format: input.format, includeConflicts: input.values['include-conflicts'] === true })
    },
  },
  {
    path: ['web-analytics', 'sync'],
    usage: SYNC_USAGE,
    help: 'Pull aggregate AI-referral counts and daily site totals from every connection (or one provider\'s, or one Property\'s) and wait. Also runs in the daily data refresh.',
    options: { provider: stringOption(), 'target-key': stringOption(), days: stringOption() },
    run: async (input) => {
      const { webAnalyticsSync } = await import('../commands/web-analytics.js')
      const project = requireProject(input, 'web-analytics.sync', SYNC_USAGE)
      const days = parseIntegerOption(input, 'days', { command: 'web-analytics.sync', usage: SYNC_USAGE, message: '--days must be a whole number' })
      await webAnalyticsSync(project, { provider: getString(input.values, 'provider'), targetKey: getString(input.values, 'target-key'), days, format: input.format })
    },
  },
  {
    path: ['web-analytics', 'ai-referrals'],
    windows: WEB_ANALYTICS_WINDOWS,
    usage: AI_REFERRALS_USAGE,
    help: 'Stored AI-referral counts by engine, day, source and landing page (host and path), with the share of all counted traffic. --target-key reads one Property: its own connection, or the project-wide connection\'s counts its URL matchers attribute to it. Never calls the provider. An unmeasured day reads as not synced, never zero.',
    options: { provider: stringOption(), 'target-key': stringOption(), window: stringOption(), start: stringOption(), end: stringOption(), limit: stringOption() },
    run: async (input) => {
      const { webAnalyticsAiReferrals } = await import('../commands/web-analytics.js')
      const project = requireProject(input, 'web-analytics.ai-referrals', AI_REFERRALS_USAGE)
      await webAnalyticsAiReferrals(project, {
        provider: getString(input.values, 'provider'),
        targetKey: getString(input.values, 'target-key'),
        window: getString(input.values, 'window'),
        startDate: getString(input.values, 'start'),
        endDate: getString(input.values, 'end'),
        limit: getString(input.values, 'limit'),
        format: input.format,
      })
    },
  },
]
