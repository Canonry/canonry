import { parseDecimalInteger, TrafficLogFormats, trafficLogFormatSchema, WINDOW_SETS } from '@canonry/canonry-contracts'
import type { CliCommandInput, CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, getString, getStringArray, multiStringOption, parseIntegerOption, requirePositional, requireProject, requireStringOption, stringOption, unknownSubcommand } from '../cli-command-helpers.js'
import type { AgentJourneyCommandOptions } from '../commands/agent-journeys.js'
import { usageError } from '../cli-error.js'

const AGENT_JOURNEY_FLAGS = '[--since <ISO>] [--until <ISO>] [--source <id>] [--agent <id>] [--trust verified|likely_real|unknown] [--target-key <key>] [--limit <n>] [--offset 0] [--format json|jsonl]'
const AGENT_JOURNEYS_USAGE = `canonry traffic agent-journeys <project> ${AGENT_JOURNEY_FLAGS}`
const AGENT_JOURNEY_USAGE = `canonry traffic agent-journey <project> <journey-id> ${AGENT_JOURNEY_FLAGS}`
// Built from the window set, so a new window reaches the error usage lines too.
const TRAFFIC_ANALYTICS_USAGE = `canonry traffic analytics <project> [--window ${WINDOW_SETS.trafficAnalytics.join('|')}] [--format json]`
const TRAFFIC_IMPORT_USAGE = 'canonry traffic import <project> --file <path> [--log-format combined] [--format json]'
const agentJourneyOptions = {
  since: stringOption(), until: stringOption(), source: stringOption(), agent: stringOption(),
  trust: stringOption(), 'target-key': stringOption(), limit: stringOption(), offset: stringOption(),
}

function readAgentJourneyOptions(input: CliCommandInput, command: string, usage: string): AgentJourneyCommandOptions {
  return {
    since: getString(input.values, 'since'), until: getString(input.values, 'until'),
    sourceId: getString(input.values, 'source'), agentId: getString(input.values, 'agent'),
    trust: getString(input.values, 'trust'), targetKey: getString(input.values, 'target-key'),
    limit: parseIntegerOption(input, 'limit', { command, usage, message: '--limit must be an integer' }),
    offset: parseIntegerOption(input, 'offset', { command, usage, message: '--offset must be an integer' }),
    format: input.format,
  }
}

export const TRAFFIC_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['traffic', 'agent-journeys'],
    usage: AGENT_JOURNEYS_USAGE,
    help: 'Stored user-triggered agent request sequences, with trust levels, correlation and coverage limits. Likely fake requests are counted, not listed. No provider calls. Default limit: 50 journeys.',
    options: agentJourneyOptions,
    run: async input => {
      const { trafficAgentJourneys } = await import('../commands/agent-journeys.js')
      const project = requireProject(input, 'traffic.agent-journeys', AGENT_JOURNEYS_USAGE)
      await trafficAgentJourneys(project, readAgentJourneyOptions(input, 'traffic.agent-journeys', AGENT_JOURNEYS_USAGE))
    },
  },
  {
    path: ['traffic', 'agent-journey'],
    usage: AGENT_JOURNEY_USAGE,
    help: 'Read one agent request timeline. Keep the list window and selectors; correlation does not prove one user task. Default limit: 100 requests.',
    options: agentJourneyOptions,
    run: async input => {
      const { trafficAgentJourney } = await import('../commands/agent-journeys.js')
      const project = requireProject(input, 'traffic.agent-journey', AGENT_JOURNEY_USAGE)
      const journeyId = requirePositional(input, 1, { command: 'traffic.agent-journey', usage: AGENT_JOURNEY_USAGE, message: 'journey id is required' })
      await trafficAgentJourney(project, journeyId, readAgentJourneyOptions(input, 'traffic.agent-journey', AGENT_JOURNEY_USAGE))
    },
  },
  {
    path: ['traffic', 'analytics'],
    windows: WINDOW_SETS.trafficAnalytics,
    windowAliases: { window: 'period' },
    usage: TRAFFIC_ANALYTICS_USAGE,
    help: 'Complete stored traffic totals and breakdowns for the selected window. Project-wide for Simple and Advanced portfolios; no provider calls or sync.',
    options: { period: stringOption() },
    run: async input => {
      const { trafficAnalytics } = await import('../commands/traffic.js')
      const project = requireProject(input, 'traffic.analytics', TRAFFIC_ANALYTICS_USAGE)
      await trafficAnalytics(project, { period: getString(input.values, 'window') ?? getString(input.values, 'period'), format: input.format })
    },
  },
  {
    path: ['traffic', 'referral-assessment'],
    windowAliases: { start: 'start-date', end: 'end-date' },
    usage: 'canonry traffic referral-assessment <project> --start-date YYYY-MM-DD --end-date YYYY-MM-DD [--source <id>] [--burst-threshold 100] [--ratio-threshold 3] [--limit 100] [--format json]',
    help: 'DB-only diagnostic. Raw headlines stay unchanged. Candidate bursts are not confirmed automation; adjusted counts are estimates. Property, Target and market attribution are unavailable. The observed GA quotient has unknown comparable coverage.',
    options: { 'start-date': stringOption(), 'end-date': stringOption(), source: stringOption(), 'burst-threshold': stringOption(), 'ratio-threshold': stringOption(), limit: stringOption() },
    run: async input => {
      const { trafficReferralAssessment } = await import('../commands/traffic.js')
      const project = requireProject(input, 'traffic.referral-assessment', 'canonry traffic referral-assessment <project> --start YYYY-MM-DD --end YYYY-MM-DD')
      const burst = getString(input.values, 'burst-threshold')
      const limit = getString(input.values, 'limit')
      // Invalid numbers must reach the assessment schema for its field errors and error code.
      await trafficReferralAssessment(project, {
        startDate: getString(input.values, 'start') ?? getString(input.values, 'start-date'), endDate: getString(input.values, 'end') ?? getString(input.values, 'end-date'), sourceId: getString(input.values, 'source'),
        burstThreshold: burst === undefined ? undefined : parseDecimalInteger(burst) ?? Number.NaN,
        ratioThreshold: getString(input.values, 'ratio-threshold') === undefined ? undefined : Number(getString(input.values, 'ratio-threshold')),
        limit: limit === undefined ? undefined : parseDecimalInteger(limit) ?? Number.NaN,
        format: input.format,
      })
    },
  },

  {
    path: ['traffic', 'connect', 'cloudflare'],
    usage: 'canonry traffic connect cloudflare <project> [--delivery-mode direct-push|queue-pull] [--display-name <name>] [--zone-id <id>] [--account-id <id>] [--queue-id <id> --queue-name <name> --api-token-file <path> --retention-seconds 345600] [--forward-page-views | --no-forward-page-views] [--output-dir <dir>] [--deploy --confirm-route --confirm-fail-open] [--format json]',
    options: {
      'display-name': stringOption(),
      'zone-id': stringOption(),
      'account-id': stringOption(),
      'delivery-mode': stringOption(),
      'queue-id': stringOption(),
      'queue-name': stringOption(),
      'api-token-file': stringOption(),
      'retention-seconds': stringOption(),
      'output-dir': stringOption(),
      'forward-page-views': { type: 'boolean' },
      'no-forward-page-views': { type: 'boolean' },
      deploy: { type: 'boolean' },
      'confirm-route': { type: 'boolean' },
      'confirm-fail-open': { type: 'boolean' },
    },
    run: async (input) => {
      const { trafficConnectCloudflare, DEFAULT_CLOUDFLARE_QUEUE_RETENTION_SECONDS } = await import('../commands/traffic.js')
      const forwardPageViews = getBoolean(input.values, 'forward-page-views')
      const noForwardPageViews = getBoolean(input.values, 'no-forward-page-views')
      if (forwardPageViews && noForwardPageViews) {
        throw usageError('Error: use either --forward-page-views or --no-forward-page-views, not both', {
          message: 'use either --forward-page-views or --no-forward-page-views, not both',
          details: { command: 'traffic.connect.cloudflare' },
        })
      }
      const project = requireProject(
        input,
        'traffic.connect.cloudflare',
        'canonry traffic connect cloudflare <project> [--delivery-mode direct-push|queue-pull] [--zone-id <id>] [--output-dir <dir>] [--deploy --confirm-route --confirm-fail-open]',
      )
      const deliveryMode = getString(input.values, 'delivery-mode') ?? 'direct-push'
      if (deliveryMode !== 'direct-push' && deliveryMode !== 'queue-pull') {
        throw usageError('Error: --delivery-mode must be direct-push or queue-pull', {
          message: '--delivery-mode must be direct-push or queue-pull',
          details: { command: 'traffic.connect.cloudflare', option: 'delivery-mode', value: deliveryMode },
        })
      }
      const retentionSeconds = parseIntegerOption(input, 'retention-seconds', {
        command: 'traffic.connect.cloudflare',
        usage: 'canonry traffic connect cloudflare <project> --delivery-mode queue-pull --retention-seconds 345600',
        message: '--retention-seconds must be an integer',
      })
      await trafficConnectCloudflare(project, {
        deliveryMode,
        displayName: getString(input.values, 'display-name'),
        zoneId: getString(input.values, 'zone-id'),
        accountId: getString(input.values, 'account-id'),
        queueId: getString(input.values, 'queue-id'),
        queueName: getString(input.values, 'queue-name'),
        apiTokenFile: getString(input.values, 'api-token-file'),
        retentionSeconds: retentionSeconds ?? DEFAULT_CLOUDFLARE_QUEUE_RETENTION_SECONDS,
        outputDirectory: getString(input.values, 'output-dir'),
        // Neither flag keeps the source's current setting on a reconnect.
        forwardPageViews: forwardPageViews ? true : noForwardPageViews ? false : undefined,
        deploy: getBoolean(input.values, 'deploy'),
        confirmRoute: getBoolean(input.values, 'confirm-route'),
        confirmFailOpen: getBoolean(input.values, 'confirm-fail-open'),
        format: input.format,
      })
    },
  },
  {
    path: ['traffic', 'connect', 'cloud-run'],
    usage: 'canonry traffic connect cloud-run <project> --gcp-project <id> [--service-account-key <path>] [--service <name>] [--location <region>] [--display-name <name>] [--start-from-now] [--format json]',
    options: {
      'gcp-project': stringOption(),
      service: stringOption(),
      location: stringOption(),
      'service-account-key': stringOption(),
      'start-from-now': { type: 'boolean' },
      'display-name': stringOption(),
    },
    run: async (input) => {
      const { trafficConnectCloudRun } = await import('../commands/traffic.js')
      const project = requireProject(
        input,
        'traffic.connect.cloud-run',
        'canonry traffic connect cloud-run <project> --gcp-project <id> [--service-account-key <path>]',
      )
      await trafficConnectCloudRun(project, {
        gcpProject: getString(input.values, 'gcp-project'),
        service: getString(input.values, 'service'),
        location: getString(input.values, 'location'),
        serviceAccountKey: getString(input.values, 'service-account-key'),
        startFromNow: getBoolean(input.values, 'start-from-now') || undefined,
        displayName: getString(input.values, 'display-name'),
        format: input.format,
      })
    },
  },
  {
    path: ['traffic', 'connect', 'wordpress'],
    usage: 'canonry traffic connect wordpress <project> --url <wp-site-url> --username <wp-user> (--app-password <pw> | --app-password-file <path>) [--display-name <name>] [--format json]',
    options: {
      url: stringOption(),
      username: stringOption(),
      'app-password': stringOption(),
      'app-password-file': stringOption(),
      'display-name': stringOption(),
    },
    run: async (input) => {
      const { trafficConnectWordpress } = await import('../commands/traffic.js')
      const project = requireProject(
        input,
        'traffic.connect.wordpress',
        'canonry traffic connect wordpress <project> --url <wp-site-url> --username <wp-user> (--app-password <pw> | --app-password-file <path>)',
      )
      await trafficConnectWordpress(project, {
        url: getString(input.values, 'url'),
        username: getString(input.values, 'username'),
        appPassword: getString(input.values, 'app-password'),
        appPasswordFile: getString(input.values, 'app-password-file'),
        displayName: getString(input.values, 'display-name'),
        format: input.format,
      })
    },
  },
  {
    path: ['traffic', 'connect', 'vercel'],
    usage: 'canonry traffic connect vercel <project> --project-id <prj> --team-id <team> (--token <token> | --token-file <path>) [--environment production|preview] [--private-path <prefix>]... [--clear-private-paths] [--display-name <name>] [--format json]',
    options: {
      'project-id': stringOption(),
      'team-id': stringOption(),
      token: stringOption(),
      'token-file': stringOption(),
      environment: stringOption(),
      'private-path': multiStringOption(),
      'clear-private-paths': { type: 'boolean' },
      'display-name': stringOption(),
    },
    run: async (input) => {
      const { trafficConnectVercel } = await import('../commands/traffic.js')
      const project = requireProject(
        input,
        'traffic.connect.vercel',
        'canonry traffic connect vercel <project> --project-id <prj> --team-id <team> (--token <token> | --token-file <path>)',
      )
      const privatePaths = getStringArray(input.values, 'private-path')
      const clearPrivatePaths = getBoolean(input.values, 'clear-private-paths')
      if (clearPrivatePaths && privatePaths) {
        throw usageError('Error: pass either --private-path or --clear-private-paths, not both')
      }
      await trafficConnectVercel(project, {
        projectId: getString(input.values, 'project-id'),
        teamId: getString(input.values, 'team-id'),
        token: getString(input.values, 'token'),
        tokenFile: getString(input.values, 'token-file'),
        environment: getString(input.values, 'environment'),
        displayName: getString(input.values, 'display-name'),
        privatePaths: clearPrivatePaths ? [] : privatePaths,
        format: input.format,
      })
    },
  },
  {
    path: ['traffic', 'connect'],
    usage: 'canonry traffic connect <provider> <project> [args]',
    run: async (input) => {
      unknownSubcommand(input.positionals[0], {
        command: 'traffic connect',
        usage: 'canonry traffic connect <provider> <project> [args]',
        available: ['cloud-run', 'cloudflare', 'wordpress', 'vercel'],
      })
    },
  },
  {
    path: ['traffic', 'activate'],
    usage: 'canonry traffic activate <project> --source <id> [--format json]',
    options: {
      source: stringOption(),
    },
    run: async (input) => {
      const { trafficActivate } = await import('../commands/traffic.js')
      const project = requireProject(
        input,
        'traffic.activate',
        'canonry traffic activate <project> --source <id>',
      )
      await trafficActivate(project, { sourceId: getString(input.values, 'source'), format: input.format })
    },
  },
  {
    path: ['traffic', 'sync'],
    usage: 'canonry traffic sync <project> --source <id> [--since-minutes 43200] [--format json]',
    options: {
      source: stringOption(),
      'since-minutes': stringOption(),
    },
    run: async (input) => {
      const { trafficSync } = await import('../commands/traffic.js')
      const project = requireProject(
        input,
        'traffic.sync',
        'canonry traffic sync <project> --source <id> [--since-minutes 43200]',
      )
      const sinceMinutes = parseIntegerOption(input, 'since-minutes', {
        command: 'traffic.sync',
        usage: 'canonry traffic sync <project> --source <id> [--since-minutes 43200]',
        message: '--since-minutes must be an integer',
      })

      await trafficSync(project, {
        source: getString(input.values, 'source'),
        sinceMinutes,
        format: input.format,
      })
    },
  },
  {
    path: ['traffic', 'backfill'],
    usage: 'canonry traffic backfill <project> --source <id> [--days 30] [--wait] [--format json]',
    options: {
      source: stringOption(),
      days: stringOption(),
      wait: { type: 'boolean' },
    },
    run: async (input) => {
      const { trafficBackfill } = await import('../commands/traffic.js')
      const project = requireProject(
        input,
        'traffic.backfill',
        'canonry traffic backfill <project> --source <id> [--days 30] [--wait]',
      )
      const days = parseIntegerOption(input, 'days', {
        command: 'traffic.backfill',
        usage: 'canonry traffic backfill <project> --source <id> [--days 30] [--wait]',
        message: '--days must be a positive integer',
      })

      await trafficBackfill(project, {
        source: getString(input.values, 'source'),
        days,
        wait: getBoolean(input.values, 'wait'),
        format: input.format,
      })
    },
  },
  {
    path: ['traffic', 'reset'],
    usage: 'canonry traffic reset <project> --source <id> --advance-to-now [--format json]',
    options: {
      source: stringOption(),
      'advance-to-now': { type: 'boolean' },
    },
    run: async (input) => {
      const { trafficReset } = await import('../commands/traffic.js')
      const project = requireProject(
        input,
        'traffic.reset',
        'canonry traffic reset <project> --source <id> --advance-to-now',
      )
      await trafficReset(project, {
        source: getString(input.values, 'source'),
        advanceToNow: getBoolean(input.values, 'advance-to-now'),
        format: input.format,
      })
    },
  },
  {
    path: ['traffic', 'import'],
    usage: TRAFFIC_IMPORT_USAGE,
    help: 'Import AI crawler, AI user-fetch and AI-referral requests from a web server access log (nginx combined / Apache Combined Log Format; plain or gzip) into the project\'s access-log source. Lines already imported are skipped, so importing a file again or an overlapping rotated file never counts a request twice; import rotated files oldest first, so that on `canonry serve` a scanner\'s agent requests sent in a later part than its probe are still marked as the scanner\'s. Lines that cannot be read are counted and skipped. No provider calls.',
    options: {
      file: stringOption(),
      'log-format': stringOption(),
    },
    run: async (input) => {
      const { trafficImport } = await import('../commands/traffic-import.js')
      const project = requireProject(input, 'traffic.import', TRAFFIC_IMPORT_USAGE)
      const file = requireStringOption(input, 'file', {
        command: 'traffic.import',
        usage: TRAFFIC_IMPORT_USAGE,
        message: '--file <path> is required: the access log to import',
      })
      const logFormat = trafficLogFormatSchema.safeParse(getString(input.values, 'log-format') ?? TrafficLogFormats.combined)
      if (!logFormat.success) {
        throw usageError(`Error: --log-format must be one of: ${trafficLogFormatSchema.options.join(', ')}\nUsage: ${TRAFFIC_IMPORT_USAGE}`, {
          message: `--log-format must be one of: ${trafficLogFormatSchema.options.join(', ')}`,
          details: { command: 'traffic.import', usage: TRAFFIC_IMPORT_USAGE, logFormat: getString(input.values, 'log-format') },
        })
      }
      await trafficImport(project, { file, logFormat: logFormat.data, format: input.format })
    },
  },
  {
    path: ['traffic', 'declare-gap'],
    usage: 'canonry traffic declare-gap <project> --source <id> [--format json]',
    options: {
      source: stringOption(),
    },
    run: async (input) => {
      const { trafficDeclareGap } = await import('../commands/traffic.js')
      const project = requireProject(
        input,
        'traffic.declare-gap',
        'canonry traffic declare-gap <project> --source <id>',
      )
      await trafficDeclareGap(project, { source: getString(input.values, 'source'), format: input.format })
    },
  },
  {
    path: ['traffic', 'source'],
    usage: 'canonry traffic source <project> <source-id> [--format json]',
    help: 'Read one source with its last sync, 24-hour totals and latest run.',
    run: async input => {
      const { trafficSource } = await import('../commands/traffic.js')
      const usage = 'canonry traffic source <project> <source-id> [--format json]'
      const project = requireProject(input, 'traffic.source', usage)
      const id = requirePositional(input, 1, { command: 'traffic.source', usage, message: 'source ID is required' })
      await trafficSource(project, id, input.format)
    },
  },
  {
    path: ['traffic', 'sources'],
    usage: 'canonry traffic sources <project> [--format json]',
    run: async (input) => {
      const { trafficSources } = await import('../commands/traffic.js')
      const project = requireProject(
        input,
        'traffic.sources',
        'canonry traffic sources <project>',
      )
      await trafficSources(project, { format: input.format })
    },
  },
  {
    path: ['traffic', 'status'],
    usage: 'canonry traffic status <project> [--format json]',
    run: async (input) => {
      const { trafficStatus } = await import('../commands/traffic.js')
      const project = requireProject(
        input,
        'traffic.status',
        'canonry traffic status <project>',
      )
      await trafficStatus(project, { format: input.format })
    },
  },
  {
    path: ['traffic', 'samples'],
    usage: 'canonry traffic samples <project> [--kind crawler|ai-user-fetch|ai-referral|unknown|all] [--source <id>] [--since <ISO>] [--until <ISO>] [--since-minutes <n>] [--path <prefix>] [--limit 100] [--offset 0] [--format json|jsonl]',
    help: 'Stored sampled tail with 30-day retention, not visits. Unknown traffic is excluded by default. No provider calls.',
    options: { kind: stringOption(), source: stringOption(), since: stringOption(), until: stringOption(), 'since-minutes': stringOption(), path: stringOption(), limit: stringOption(), offset: stringOption() },
    run: async input => {
      const { trafficSamples } = await import('../commands/traffic.js')
      const project = requireProject(input, 'traffic.samples', 'canonry traffic samples <project>')
      const integer = (name: string) => parseIntegerOption(input, name, { command: 'traffic.samples', usage: 'canonry traffic samples <project>', message: `--${name} must be an integer` })
      await trafficSamples(project, { kind: getString(input.values, 'kind'), sourceId: getString(input.values, 'source'), since: getString(input.values, 'since'), until: getString(input.values, 'until'), sinceMinutes: integer('since-minutes'), path: getString(input.values, 'path'), limit: integer('limit'), offset: integer('offset'), format: input.format })
    },
  },
  {
    path: ['traffic', 'unrecognized'],
    usage: 'canonry traffic unrecognized <project> [--source <id>] [--since <ISO>] [--until <ISO>] [--limit 100] [--format json|jsonl]',
    help: 'Bots and agents no rule recognizes yet, by the name in their user agent, busiest first. Default window: last 30 days. Stored rows only, no provider calls.',
    options: { source: stringOption(), since: stringOption(), until: stringOption(), limit: stringOption() },
    run: async input => {
      const { trafficUnrecognized } = await import('../commands/traffic.js')
      const project = requireProject(input, 'traffic.unrecognized', 'canonry traffic unrecognized <project>')
      const limit = parseIntegerOption(input, 'limit', { command: 'traffic.unrecognized', usage: 'canonry traffic unrecognized <project>', message: '--limit must be an integer' })
      await trafficUnrecognized(project, { sourceId: getString(input.values, 'source'), since: getString(input.values, 'since'), until: getString(input.values, 'until'), limit, format: input.format })
    },
  },
  {
    path: ['traffic', 'events'],
    usage: 'canonry traffic events <project> [--kind all|crawler|ai-user-fetch|ai-referral|social-referral[,...]] [--source <id>] [--since-minutes 1440] [--since <iso>] [--until <iso>] [--path <page>] [--agent <id>] [--operator <company>] [--status 404,410] [--verification verified|claimed_unverified|unknown_ai_like[,...]] [--group-by agent,operator,path,status,source,verification] [--limit 500] [--cursor <next-cursor>] [--granularity hour|day|month] [--format json|jsonl]',
    options: {
      kind: stringOption(),
      source: stringOption(),
      'since-minutes': stringOption(),
      since: stringOption(),
      until: stringOption(),
      limit: stringOption(),
      granularity: stringOption(),
      path: stringOption(),
      agent: stringOption(),
      operator: stringOption(),
      status: stringOption(),
      verification: stringOption(),
      cursor: stringOption(),
      'group-by': stringOption(),
    },
    run: async (input) => {
      const { trafficEvents } = await import('../commands/traffic.js')
      const project = requireProject(
        input,
        'traffic.events',
        'canonry traffic events <project>',
      )
      const sinceMinutes = parseIntegerOption(input, 'since-minutes', {
        command: 'traffic.events',
        usage: 'canonry traffic events <project> [--since-minutes 1440]',
        message: '--since-minutes must be an integer',
      })
      const limit = parseIntegerOption(input, 'limit', {
        command: 'traffic.events',
        usage: 'canonry traffic events <project> [--limit 500]',
        message: '--limit must be an integer',
      })

      await trafficEvents(project, {
        kind: getString(input.values, 'kind'),
        source: getString(input.values, 'source'),
        granularity: getString(input.values, 'granularity'),
        sinceMinutes,
        since: getString(input.values, 'since'),
        until: getString(input.values, 'until'),
        limit,
        path: getString(input.values, 'path'),
        agent: getString(input.values, 'agent'),
        cursor: getString(input.values, 'cursor'),
        operator: getString(input.values, 'operator'),
        status: getString(input.values, 'status'),
        verification: getString(input.values, 'verification'),
        groupBy: getString(input.values, 'group-by'),
        format: input.format,
      })
    },
  },
  {
    path: ['traffic', 'pages'],
    usage: 'canonry traffic pages <project> [--since <iso>] [--until <iso>] [--source <id>] [--domain <host>] [--path <page>] [--path-class all|content|sitemap|robots|asset|other[,...]] [--sort cited|arrivals|user-fetches|crawls] [--engine chatgpt|perplexity|gemini|claude|copilot|grok|deepseek|meta-ai|phind|you-com] [--limit 100] [--cursor <next-cursor>] [--format json|jsonl]',
    help: 'Per page: AI crawler hits, AI user fetches, AI referral arrivals and cited answers (non-brand, branded, unclassified), over one window of whole UTC hours: from the first hour at or after --since (default: 30 days back) through the hour that holds --until (default: now; a date reads through that day). Both take a date (2026-10-01) or a timestamp with seconds and a zone (2026-10-01T05:00:00Z). Redirect hops and search-engine crawlers are counted apart. --engine narrows both halves to one answer engine: its operator\'s bots and referrals, and its sweep providers\' answers; a figure nothing stands for reads — (not measured). Stored rows only, no provider calls.',
    options: {
      since: stringOption(),
      until: stringOption(),
      source: stringOption(),
      domain: stringOption(),
      path: stringOption(),
      'path-class': stringOption(),
      sort: stringOption(),
      engine: stringOption(),
      limit: stringOption(),
      cursor: stringOption(),
    },
    run: async (input) => {
      const { trafficPages } = await import('../commands/traffic.js')
      const project = requireProject(input, 'traffic.pages', 'canonry traffic pages <project>')
      const limit = parseIntegerOption(input, 'limit', {
        command: 'traffic.pages',
        usage: 'canonry traffic pages <project> [--limit 100]',
        message: '--limit must be an integer',
      })
      await trafficPages(project, {
        since: getString(input.values, 'since'),
        until: getString(input.values, 'until'),
        source: getString(input.values, 'source'),
        domain: getString(input.values, 'domain'),
        path: getString(input.values, 'path'),
        pathClass: getString(input.values, 'path-class'),
        sort: getString(input.values, 'sort'),
        engine: getString(input.values, 'engine'),
        limit,
        cursor: getString(input.values, 'cursor'),
        format: input.format,
      })
    },
  },
  {
    path: ['traffic'],
    usage: 'canonry traffic <subcommand> <project> [args]',
    run: async (input) => {
      unknownSubcommand(input.positionals[0], {
        command: 'traffic',
        usage: 'canonry traffic <subcommand> <project> [args]',
        available: ['connect', 'activate', 'sync', 'import', 'backfill', 'reset', 'status', 'sources', 'source', 'events', 'pages', 'samples', 'analytics', 'referral-assessment', 'agent-journeys', 'agent-journey'],
      })
    },
  },
]
