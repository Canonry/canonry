import { gscAiPerformanceTextParamsSchema, gscReportTextParamsSchema, WINDOW_SETS } from '@canonry/canonry-contracts'
import type { CliCommandSpec } from '../cli-dispatch.js'
import {
  getBoolean,
  getString,
  parseIntegerOption,
  requirePositional,
  requireProject,
  stringOption,
  unknownSubcommand,
} from '../cli-command-helpers.js'
import { parseCliInput, usageError } from '../cli-error.js'

const GOOGLE_AI_PERFORMANCE_USAGE =
  'canonry google ai-performance <project> [--window 7d|30d|90d|all] [--start <YYYY-MM-DD>] [--end <YYYY-MM-DD>] [--scope generativeAi|overall] [--type web|webMultimodal|discover] [--dimension page|country|device|date|total|query] [--limit <n>] [--offset <n>] [--format json]'

const GOOGLE_REPORT_USAGE =
  'canonry google report <project> --start <YYYY-MM-DD> --end <YYYY-MM-DD> [--dashboard] [--scope generativeAi|overall] [--type web|webMultimodal|discover|googleNews|news|image|video] [--dimension date|total|page|country|device|query] [--site-url <sc-creator-profile:…>] [--limit <n>] [--offset <n>] [--format json]'

const GOOGLE_PERFORMANCE_USAGE =
  'canonry google performance <project> [--window 7d|30d|90d|all] [--days <n> | --start <YYYY-MM-DD>] [--end <YYYY-MM-DD>] [--keyword <kw>] [--page <url>] [--limit <n>] [--offset <n>] [--order-by clicks|impressions|date] [--format json]'

const GOOGLE_QUERY_PAGES_USAGE =
  'canonry google query-pages <project> [--keyword <text>] [--page <text>] [--position top-3|top-10|beyond-10] [--start <YYYY-MM-DD>] [--end <YYYY-MM-DD>] [--window 7d|30d|90d|all] [--limit <n>] [--offset <n>] [--format json]'

const GOOGLE_AI_PAGES_USAGE =
  'canonry google ai-pages <project> [--month <YYYY-MM>] [--sort impressions|lost] [--type web|webMultimodal|discover] [--limit <n>] [--offset <n>] [--format json]'

const GOOGLE_SURFACES_USAGE =
  'canonry google surfaces <project> [--start <YYYY-MM-DD>] [--end <YYYY-MM-DD>] [--daily] [--format json]'

const GOOGLE_QUERY_TOTALS_USAGE =
  'canonry google query-totals <project> [--start <YYYY-MM-DD>] [--end <YYYY-MM-DD>] [--window 7d|30d|90d|all] [--limit <n>] [--offset <n>] [--format json]'

const GOOGLE_SIGN_INS_USAGE = 'canonry google sign-ins <project> [--type gsc|ga4] [--format json]'

export const GOOGLE_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['google', 'connect'],
    usage: 'canonry google connect <project> [--type gsc|ga4] [--from-project <project> | --public-url <url>] [--format json]',
    help: `Prints a Google sign-in link. A person opens it and allows access.
You need no Google app of your own: without one saved, Canonry's own is used.
It is read-only and needs Canonry at https or http://localhost.
With --from-project, it opens nothing: it uses the Google account that project
already uses (administrator key; list them with canonry google sign-ins <project>).
Then pick what to read, with an administrator key:
  Search Console: canonry google properties <project>, then
                  canonry google set-property <project> <url>
  Analytics:      canonry ga properties <project>, then
                  canonry ga connect <project> --property-id <id>`,
    options: {
      type: stringOption(),
      'from-project': stringOption(),
      'public-url': stringOption(),
    },
    run: async (input) => {
      const { googleConnect } = await import('../commands/google.js')
      const project = requireProject(input, 'google.connect', 'canonry google connect <project> [--type gsc|ga4] [--from-project <project> | --public-url <url>] [--format json]')
      await googleConnect(project, {
        type: getString(input.values, 'type') ?? 'gsc',
        fromProject: getString(input.values, 'from-project'),
        publicUrl: getString(input.values, 'public-url'),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'sign-ins'],
    usage: GOOGLE_SIGN_INS_USAGE,
    options: { type: stringOption() },
    run: async (input) => {
      const { googleSignIns } = await import('../commands/google.js')
      const project = requireProject(input, 'google.sign-ins', GOOGLE_SIGN_INS_USAGE)
      await googleSignIns(project, { type: getString(input.values, 'type') ?? 'gsc', format: input.format })
    },
  },
  {
    path: ['google', 'disconnect'],
    usage: 'canonry google disconnect <project> [--type gsc|ga4|gbp] [--confirm-shared <value>] [--format json]',
    options: {
      type: stringOption(),
      'confirm-shared': stringOption(),
    },
    run: async (input) => {
      const { googleDisconnect } = await import('../commands/google.js')
      const project = requireProject(input, 'google.disconnect', 'canonry google disconnect <project> [--type gsc|ga4|gbp] [--confirm-shared <value>] [--format json]')
      await googleDisconnect(project, {
        type: getString(input.values, 'type') ?? 'gsc',
        confirmShared: getString(input.values, 'confirm-shared'),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'status'],
    usage: 'canonry google status <project> [--format json]',
    run: async (input) => {
      const { googleStatus } = await import('../commands/google.js')
      const project = requireProject(input, 'google.status', 'canonry google status <project> [--format json]')
      await googleStatus(project, input.format)
    },
  },
  {
    path: ['google', 'properties'],
    usage: 'canonry google properties <project> [--format json]',
    run: async (input) => {
      const { googleProperties } = await import('../commands/google.js')
      const project = requireProject(input, 'google.properties', 'canonry google properties <project> [--format json]')
      await googleProperties(project, input.format)
    },
  },
  {
    path: ['google', 'set-property'],
    usage: 'canonry google set-property <project> <url> [--format json]',
    run: async (input) => {
      const { googleSetProperty } = await import('../commands/google.js')
      const project = requireProject(input, 'google.set-property', 'canonry google set-property <project> <url> [--format json]')
      const propertyUrl = requirePositional(input, 1, {
        command: 'google.set-property',
        usage: 'canonry google set-property <project> <url> [--format json]',
        message: 'project name and property URL are required',
      })
      await googleSetProperty(project, propertyUrl, input.format)
    },
  },
  {
    path: ['google', 'set-sitemap'],
    usage: 'canonry google set-sitemap <project> <url> [--format json]',
    run: async (input) => {
      const { googleSetSitemap } = await import('../commands/google.js')
      const project = requireProject(input, 'google.set-sitemap', 'canonry google set-sitemap <project> <url> [--format json]')
      const sitemapUrl = requirePositional(input, 1, {
        command: 'google.set-sitemap',
        usage: 'canonry google set-sitemap <project> <url> [--format json]',
        message: 'project name and sitemap URL are required',
      })
      await googleSetSitemap(project, sitemapUrl, input.format)
    },
  },
  {
    path: ['google', 'list-sitemaps'],
    usage: 'canonry google list-sitemaps <project> [--format json]',
    run: async (input) => {
      const { googleListSitemaps } = await import('../commands/google.js')
      const project = requireProject(input, 'google.list-sitemaps', 'canonry google list-sitemaps <project> [--format json]')
      await googleListSitemaps(project, { format: input.format })
    },
  },
  {
    path: ['google', 'submit-sitemap'],
    usage: 'canonry google submit-sitemap <project> [url...] [--configured|--all|--all-files] [--format json|jsonl]',
    options: {
      configured: { type: 'boolean', default: false },
      all: { type: 'boolean', default: false },
      'all-files': { type: 'boolean', default: false },
    },
    run: async (input) => {
      const { googleSubmitSitemaps } = await import('../commands/google.js')
      const project = requireProject(input, 'google.submit-sitemap', 'canonry google submit-sitemap <project> [url...] [--configured|--all|--all-files] [--format json|jsonl]')
      const sitemapUrls = input.positionals.slice(1)
      const configured = getBoolean(input.values, 'configured')
      const all = getBoolean(input.values, 'all')
      const allFiles = getBoolean(input.values, 'all-files')
      if (Number(sitemapUrls.length > 0) + Number(configured) + Number(all) + Number(allFiles) !== 1) {
        throw usageError('Error: provide sitemap URL(s), --configured, --all, or --all-files (exactly one)', {
          message: 'provide sitemap URL(s), --configured, --all, or --all-files (exactly one)',
          details: {
            command: 'google.submit-sitemap',
            usage: 'canonry google submit-sitemap <project> [url...] [--configured|--all|--all-files] [--format json|jsonl]',
          },
        })
      }
      await googleSubmitSitemaps(project, {
        sitemapUrls,
        configured,
        all,
        allFiles,
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'sync'],
    usage: 'canonry google sync <project> [--type gsc|ga4] [--days <n>] [--full] [--wait] [--format json]',
    options: {
      type: stringOption(),
      days: stringOption(),
      full: { type: 'boolean', default: false },
      wait: { type: 'boolean', default: false },
    },
    run: async (input) => {
      const { googleSync } = await import('../commands/google.js')
      const project = requireProject(input, 'google.sync', 'canonry google sync <project> [--type gsc|ga4] [--days <n>] [--full] [--wait] [--format json]')
      await googleSync(project, {
        type: getString(input.values, 'type') ?? 'gsc',
        days: parseIntegerOption(input, 'days', {
          command: 'google.sync',
          usage: 'canonry google sync <project> [--type gsc|ga4] [--days <n>] [--full] [--wait] [--format json]',
          message: '--days must be an integer',
        }),
        full: getBoolean(input.values, 'full'),
        wait: getBoolean(input.values, 'wait'),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'ai-performance'],
    windows: WINDOW_SETS.metrics,
    usage: GOOGLE_AI_PERFORMANCE_USAGE,
    help: 'How the website does in Google\'s AI features, as every sync saves it since May 18, 2026. Never calls Google. Defaults to the pages in AI Overviews and AI Mode (web) over every saved day, with the totals and the share of all traffic. Overall is all traffic of the same type and already includes AI. Google never says which searches led to its AI features, so query works for overall web traffic only.',
    options: {
      window: stringOption(), start: stringOption(), end: stringOption(), scope: stringOption(), type: stringOption(),
      dimension: stringOption(), limit: stringOption(), offset: stringOption(),
    },
    run: async (input) => {
      const project = requireProject(input, 'google.ai-performance', GOOGLE_AI_PERFORMANCE_USAGE)
      const params = parseCliInput(gscAiPerformanceTextParamsSchema, {
        window: getString(input.values, 'window'),
        startDate: getString(input.values, 'start'),
        endDate: getString(input.values, 'end'),
        scope: getString(input.values, 'scope'),
        type: getString(input.values, 'type'),
        dimension: getString(input.values, 'dimension'),
        limit: getString(input.values, 'limit'),
        offset: getString(input.values, 'offset'),
      }, 'Search Console report', { command: 'google.ai-performance', usage: GOOGLE_AI_PERFORMANCE_USAGE })
      const { googleAiPerformance } = await import('../commands/google.js')
      await googleAiPerformance(project, params, input.format)
    },
  },
  {
    path: ['google', 'report'],
    usage: GOOGLE_REPORT_USAGE,
    help: 'Calls Google now with full-instance access. For the connected website, "canonry google ai-performance <project>" has the same figures from the last sync. Defaults to daily generative AI results for web search on the connected website. Add --dashboard for full-period totals, daily results and AI shares of overall traffic. Use a platform siteUrl from google properties for this report only. Overall includes AI. Google omits queries and position for AI.',
    options: {
      dashboard: { type: 'boolean', default: false },
      start: stringOption(), end: stringOption(), scope: stringOption(), type: stringOption(),
      dimension: stringOption(), 'site-url': stringOption(), limit: stringOption(), offset: stringOption(),
    },
    run: async (input) => {
      const project = requireProject(input, 'google.report', GOOGLE_REPORT_USAGE)
      const params = parseCliInput(gscReportTextParamsSchema, {
        view: getBoolean(input.values, 'dashboard') ? 'dashboard' : undefined,
        startDate: getString(input.values, 'start'),
        endDate: getString(input.values, 'end'),
        type: getString(input.values, 'type'),
        scope: getString(input.values, 'scope'),
        dimension: getString(input.values, 'dimension'),
        siteUrl: getString(input.values, 'site-url'),
        limit: getString(input.values, 'limit'),
        offset: getString(input.values, 'offset'),
      }, 'Search Console report', { command: 'google.report', usage: GOOGLE_REPORT_USAGE })
      const { googleReport } = await import('../commands/google.js')
      await googleReport(project, params, input.format)
    },
  },
  {
    path: ['google', 'performance'],
    windows: WINDOW_SETS.metrics,
    usage: GOOGLE_PERFORMANCE_USAGE,
    options: {
      days: stringOption(),
      start: stringOption(),
      end: stringOption(),
      keyword: stringOption(),
      page: stringOption(),
      limit: stringOption(),
      offset: stringOption(),
      'order-by': stringOption(),
    },
    run: async (input) => {
      const { googlePerformance } = await import('../commands/google.js')
      const project = requireProject(input, 'google.performance', GOOGLE_PERFORMANCE_USAGE)
      const startDate = getString(input.values, 'start')
      const endDate = getString(input.values, 'end')
      const days = parseIntegerOption(input, 'days', {
        command: 'google.performance',
        usage: GOOGLE_PERFORMANCE_USAGE,
        message: '--days must be an integer',
      })
      // --end anchors the span. Only --start would supply a second lower bound.
      if (days !== undefined && startDate) {
        throw usageError(
          `Error: --days cannot be combined with --start. Pass one window.\nUsage: ${GOOGLE_PERFORMANCE_USAGE}`,
          {
            message: '--days cannot be combined with --start',
            details: { command: 'google.performance', usage: GOOGLE_PERFORMANCE_USAGE },
          },
        )
      }
      await googlePerformance(project, {
        window: getString(input.values, 'window'),
        days,
        startDate,
        endDate,
        keyword: getString(input.values, 'keyword'),
        page: getString(input.values, 'page'),
        limit: parseIntegerOption(input, 'limit', {
          command: 'google.performance',
          usage: GOOGLE_PERFORMANCE_USAGE,
          message: '--limit must be an integer',
        }),
        offset: parseIntegerOption(input, 'offset', {
          command: 'google.performance',
          usage: GOOGLE_PERFORMANCE_USAGE,
          message: '--offset must be an integer',
        }),
        orderBy: getString(input.values, 'order-by'),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'performance-daily'],
    windows: WINDOW_SETS.metrics,
    usage: 'canonry google performance-daily <project> [--window 7d|30d|90d|all] [--start <YYYY-MM-DD>] [--end <YYYY-MM-DD>] [--format json]',
    options: {
      window: stringOption(),
      start: stringOption(),
      end: stringOption(),
    },
    run: async (input) => {
      const { googlePerformanceDaily } = await import('../commands/google.js')
      const project = requireProject(input, 'google.performance-daily', 'canonry google performance-daily <project> [--window 7d|30d|90d|all] [--start <YYYY-MM-DD>] [--end <YYYY-MM-DD>] [--format json]')
      await googlePerformanceDaily(project, {
        window: getString(input.values, 'window'),
        startDate: getString(input.values, 'start'),
        endDate: getString(input.values, 'end'),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'ai-pages'],
    usage: GOOGLE_AI_PAGES_USAGE,
    options: { month: stringOption(), sort: stringOption(), type: stringOption(), limit: stringOption(), offset: stringOption() },
    run: async (input) => {
      const { googleAiPages } = await import('../commands/google.js')
      const project = requireProject(input, 'google.ai-pages', GOOGLE_AI_PAGES_USAGE)
      const params = Object.fromEntries(['month', 'sort', 'type', 'limit', 'offset'].flatMap((name) => {
        const value = getString(input.values, name)
        return value === undefined ? [] : [[name, value]]
      }))
      await googleAiPages(project, { params, format: input.format })
    },
  },
  {
    path: ['google', 'surfaces'],
    usage: GOOGLE_SURFACES_USAGE,
    options: {
      start: stringOption(),
      end: stringOption(),
      daily: { type: 'boolean' },
    },
    run: async (input) => {
      const { googleSurfaces } = await import('../commands/google.js')
      const project = requireProject(input, 'google.surfaces', GOOGLE_SURFACES_USAGE)
      await googleSurfaces(project, {
        startDate: getString(input.values, 'start'),
        endDate: getString(input.values, 'end'),
        daily: getBoolean(input.values, 'daily'),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'top-pages'],
    windows: WINDOW_SETS.metrics,
    usage: 'canonry google top-pages <project> [--window 7d|30d|90d|all] [--start <YYYY-MM-DD>] [--end <YYYY-MM-DD>] [--limit <n>] [--format json]',
    options: {
      window: stringOption(),
      start: stringOption(),
      end: stringOption(),
      limit: stringOption(),
    },
    run: async (input) => {
      const { googleTopPages } = await import('../commands/google.js')
      const usage = 'canonry google top-pages <project> [--window 7d|30d|90d|all] [--start <YYYY-MM-DD>] [--end <YYYY-MM-DD>] [--limit <n>] [--format json]'
      const project = requireProject(input, 'google.top-pages', usage)
      await googleTopPages(project, {
        window: getString(input.values, 'window'),
        startDate: getString(input.values, 'start'),
        endDate: getString(input.values, 'end'),
        limit: parseIntegerOption(input, 'limit', {
          command: 'google.top-pages',
          usage,
          message: '--limit must be an integer',
        }),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'query-totals'],
    windows: WINDOW_SETS.metrics,
    usage: GOOGLE_QUERY_TOTALS_USAGE,
    options: {
      window: stringOption(),
      start: stringOption(),
      end: stringOption(),
      limit: stringOption(),
      offset: stringOption(),
    },
    run: async (input) => {
      const { googleQueryTotals } = await import('../commands/google.js')
      const project = requireProject(input, 'google.query-totals', GOOGLE_QUERY_TOTALS_USAGE)
      await googleQueryTotals(project, {
        window: getString(input.values, 'window'),
        startDate: getString(input.values, 'start'),
        endDate: getString(input.values, 'end'),
        limit: parseIntegerOption(input, 'limit', {
          command: 'google.query-totals',
          usage: GOOGLE_QUERY_TOTALS_USAGE,
          message: '--limit must be an integer',
        }),
        offset: parseIntegerOption(input, 'offset', {
          command: 'google.query-totals',
          usage: GOOGLE_QUERY_TOTALS_USAGE,
          message: '--offset must be an integer',
        }),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'query-pages'],
    windows: WINDOW_SETS.metrics,
    usage: GOOGLE_QUERY_PAGES_USAGE,
    options: {
      window: stringOption(),
      start: stringOption(),
      end: stringOption(),
      keyword: stringOption(),
      page: stringOption(),
      position: stringOption(),
      limit: stringOption(),
      offset: stringOption(),
    },
    run: async (input) => {
      const { googleQueryPages } = await import('../commands/google.js')
      const project = requireProject(input, 'google.query-pages', GOOGLE_QUERY_PAGES_USAGE)
      await googleQueryPages(project, {
        window: getString(input.values, 'window'),
        startDate: getString(input.values, 'start'),
        endDate: getString(input.values, 'end'),
        keyword: getString(input.values, 'keyword'),
        page: getString(input.values, 'page'),
        position: getString(input.values, 'position'),
        limit: parseIntegerOption(input, 'limit', {
          command: 'google.query-pages',
          usage: GOOGLE_QUERY_PAGES_USAGE,
          message: '--limit must be an integer',
        }),
        offset: parseIntegerOption(input, 'offset', {
          command: 'google.query-pages',
          usage: GOOGLE_QUERY_PAGES_USAGE,
          message: '--offset must be an integer',
        }),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'inspect'],
    usage: 'canonry google inspect <project> <url> [--format json]',
    run: async (input) => {
      const { googleInspect } = await import('../commands/google.js')
      const project = requireProject(input, 'google.inspect', 'canonry google inspect <project> <url> [--format json]')
      const url = requirePositional(input, 1, {
        command: 'google.inspect',
        usage: 'canonry google inspect <project> <url> [--format json]',
        message: 'project name and URL are required',
      })
      await googleInspect(project, url, input.format)
    },
  },
  {
    path: ['google', 'inspections'],
    usage: 'canonry google inspections <project> [--url <url>] [--format json]',
    options: {
      url: stringOption(),
    },
    run: async (input) => {
      const { googleInspections } = await import('../commands/google.js')
      const project = requireProject(input, 'google.inspections', 'canonry google inspections <project> [--url <url>] [--format json]')
      await googleInspections(project, {
        url: getString(input.values, 'url'),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'inspect-sitemap'],
    usage: 'canonry google inspect-sitemap <project> [--sitemap-url <url>] [--wait] [--format json]',
    options: {
      'sitemap-url': stringOption(),
      wait: { type: 'boolean', default: false },
    },
    run: async (input) => {
      const { googleInspectSitemap } = await import('../commands/google.js')
      const project = requireProject(input, 'google.inspect-sitemap', 'canonry google inspect-sitemap <project> [--sitemap-url <url>] [--wait] [--format json]')
      await googleInspectSitemap(project, {
        sitemapUrl: getString(input.values, 'sitemap-url'),
        wait: getBoolean(input.values, 'wait'),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'coverage'],
    usage: 'canonry google coverage <project> [--format json]',
    run: async (input) => {
      const { googleCoverage } = await import('../commands/google.js')
      const project = requireProject(input, 'google.coverage', 'canonry google coverage <project> [--format json]')
      await googleCoverage(project, input.format)
    },
  },
  {
    path: ['google', 'coverage-history'],
    usage: 'canonry google coverage-history <project> [--limit <n>] [--format json]',
    options: {
      limit: stringOption(),
    },
    run: async (input) => {
      const { googleCoverageHistory } = await import('../commands/google.js')
      const project = requireProject(input, 'google.coverage-history', 'canonry google coverage-history <project> [--limit <n>] [--format json]')
      await googleCoverageHistory(project, {
        limit: parseIntegerOption(input, 'limit', {
          command: 'google.coverage-history',
          usage: 'canonry google coverage-history <project> [--limit <n>] [--format json]',
          message: '--limit must be an integer',
        }),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'rich-result-issues'],
    usage: 'canonry google rich-result-issues <project> [--format json]',
    run: async (input) => {
      const { googleRichResultIssues } = await import('../commands/google.js')
      const project = requireProject(input, 'google.rich-result-issues', 'canonry google rich-result-issues <project> [--format json]')
      await googleRichResultIssues(project, input.format)
    },
  },
  {
    path: ['google', 'deindexed'],
    usage: 'canonry google deindexed <project> [--format json]',
    run: async (input) => {
      const { googleDeindexed } = await import('../commands/google.js')
      const project = requireProject(input, 'google.deindexed', 'canonry google deindexed <project> [--format json]')
      await googleDeindexed(project, input.format)
    },
  },
  {
    path: ['google', 'discover-sitemaps'],
    usage: 'canonry google discover-sitemaps <project> [--wait] [--format json]',
    options: {
      wait: { type: 'boolean', default: false },
    },
    run: async (input) => {
      const { googleDiscoverSitemaps } = await import('../commands/google.js')
      const project = requireProject(input, 'google.discover-sitemaps', 'canonry google discover-sitemaps <project> [--wait] [--format json]')
      await googleDiscoverSitemaps(project, {
        wait: getBoolean(input.values, 'wait'),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'request-indexing'],
    usage: 'canonry google request-indexing <project> [url] [--all-unindexed] [--wait] [--format json]',
    options: {
      'all-unindexed': { type: 'boolean', default: false },
      wait: { type: 'boolean', default: false },
    },
    run: async (input) => {
      const { googleRequestIndexing } = await import('../commands/google.js')
      const project = requireProject(input, 'google.request-indexing', 'canonry google request-indexing <project> [url] [--all-unindexed] [--wait] [--format json]')
      const url = input.positionals[1]
      const allUnindexed = getBoolean(input.values, 'all-unindexed')
      if (!url && !allUnindexed) {
        throw usageError('Error: provide a URL or use --all-unindexed', {
          message: 'provide a URL or use --all-unindexed',
          details: {
            command: 'google.request-indexing',
            usage: 'canonry google request-indexing <project> [url] [--all-unindexed] [--wait] [--format json]',
          },
        })
      }
      await googleRequestIndexing(project, {
        url,
        allUnindexed,
        wait: getBoolean(input.values, 'wait'),
        format: input.format,
      })
    },
  },
  {
    path: ['google', 'refresh'],
    usage: 'canonry google refresh <project> [--format json]',
    run: async (input) => {
      const { googleRefresh } = await import('../commands/google.js')
      const project = requireProject(input, 'google.refresh', 'canonry google refresh <project> [--format json]')
      await googleRefresh(project, input.format)
    },
  },
  {
    path: ['google'],
    usage: 'canonry google <connect|disconnect|status|properties|set-property|set-sitemap|list-sitemaps|submit-sitemap|discover-sitemaps|sync|ai-performance|report|performance|performance-daily|surfaces|ai-pages|top-pages|query-totals|query-pages|inspect|inspect-sitemap|coverage|coverage-history|inspections|rich-result-issues|deindexed|request-indexing|refresh> <project> [args]',
    run: async (input) => {
      unknownSubcommand(input.positionals[0], {
        command: 'google',
        usage: 'canonry google <connect|disconnect|status|properties|set-property|set-sitemap|list-sitemaps|submit-sitemap|discover-sitemaps|sync|ai-performance|report|performance|performance-daily|surfaces|ai-pages|top-pages|query-totals|query-pages|inspect|inspect-sitemap|coverage|coverage-history|inspections|rich-result-issues|deindexed|request-indexing|refresh> <project> [args]',
        available: ['connect', 'sign-ins', 'disconnect', 'status', 'properties', 'set-property', 'set-sitemap', 'list-sitemaps', 'submit-sitemap', 'discover-sitemaps', 'sync', 'ai-performance', 'report', 'performance', 'performance-daily', 'surfaces', 'ai-pages', 'top-pages', 'query-totals', 'query-pages', 'inspect', 'inspect-sitemap', 'coverage', 'coverage-history', 'inspections', 'rich-result-issues', 'deindexed', 'request-indexing', 'refresh'],
      })
    },
  },
]
