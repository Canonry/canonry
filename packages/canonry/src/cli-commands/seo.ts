import { parseDecimalInteger, seoCompetitorQuerySchema, seoEvidenceQuerySchema, seoKeywordGapQuerySchema, seoMarketRankingQuerySchema, seoMarketRankingSummaryQuerySchema, seoRankedKeywordQuerySchema, seoSyncInputSchema, seoTrendsQuerySchema } from '@canonry/canonry-contracts'
import type { CliCommandInput, CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, getString, requirePositional, requireProject, requireStringOption, stringOption } from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'
import {
  showSeoContext, showSeoStatus, listSeoProfiles, showSeoProfile, moveSeoProfile, setSeoProfile,
  prepareSeoRefresh, syncSeo, listSeoRuns, showSeoRun, cancelSeoRun,
  showSeoOperatorTask, reconcileSeoTask,
  showSeoOverview, showSeoTrends, showSeoKeywordMetrics, showSeoDomainIntelligence, showSeoRankedKeywords, showSeoCompetitors, showSeoKeywordGaps, showSeoMarketRankings, showSeoMarketSummary,
} from '../commands/seo.js'

const selectionOptions = { 'profile-id': stringOption(), 'run-id': stringOption(), limit: stringOption(), offset: stringOption() }
const evidenceHelp = 'Read saved SEO evidence only. Preserve --run-id when paging. Missing values remain unavailable; traffic is a provider estimate, not analytics. Profile scope preserves the Property/market and plan revision.'
function selection(input: CliCommandInput) {
  const limit = getString(input.values, 'limit')
  const offset = getString(input.values, 'offset')
  const result = seoEvidenceQuerySchema.safeParse({
    profileId: getString(input.values, 'profile-id'), runId: getString(input.values, 'run-id'),
    limit: limit === undefined ? undefined : parseDecimalInteger(limit),
    offset: offset === undefined ? undefined : parseDecimalInteger(offset),
  })
  if (!result.success) throw usageError(result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '))
  return result.data
}
const rankingOptions = { ...selectionOptions, market: stringOption(), region: stringOption(), outcome: stringOption(), search: stringOption(), sort: stringOption() }
const rankedKeywordOptions = { ...selectionOptions, search: stringOption(), band: stringOption(), move: stringOption(), sort: stringOption(), 'by-page': { type: 'boolean' as const }, 'search-console': { type: 'boolean' as const } }
const competitorOptions = { ...selectionOptions, sort: stringOption() }
const gapOptions = { ...competitorOptions, kind: stringOption(), search: stringOption() }
function competitorSelection(input: CliCommandInput) {
  const result = seoCompetitorQuerySchema.safeParse({ ...selection(input), sort: getString(input.values, 'sort') })
  if (!result.success) throw usageError(result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '))
  return result.data
}
function gapSelection(input: CliCommandInput) {
  const result = seoKeywordGapQuerySchema.safeParse({ ...selection(input), kind: getString(input.values, 'kind'), q: getString(input.values, 'search'), sort: getString(input.values, 'sort') })
  if (!result.success) throw usageError(result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '))
  return result.data
}
function rankedKeywordSelection(input: CliCommandInput) {
  const includePages = getBoolean(input.values, 'by-page') ? true : undefined
  const result = seoRankedKeywordQuerySchema.safeParse({
    ...selection(input),
    q: getString(input.values, 'search'),
    band: getString(input.values, 'band'),
    move: getString(input.values, 'move'),
    sort: getString(input.values, 'sort'),
    includePages,
    includeSearchConsole: getBoolean(input.values, 'search-console') ? true : undefined,
  })
  if (!result.success) throw usageError(result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '))
  return result.data
}
function rankingSelection(input: CliCommandInput) {
  const result = seoMarketRankingQuerySchema.safeParse({
    ...selection(input), marketKey: getString(input.values, 'market'), regionKey: getString(input.values, 'region'),
    outcome: getString(input.values, 'outcome'), q: getString(input.values, 'search'), sort: getString(input.values, 'sort'),
  })
  if (!result.success) throw usageError(result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '))
  return result.data
}
const summaryOptions = { 'profile-id': stringOption(), 'run-id': stringOption(), market: stringOption(), region: stringOption() }
function summarySelection(input: CliCommandInput) {
  const result = seoMarketRankingSummaryQuerySchema.safeParse({
    profileId: getString(input.values, 'profile-id'), runId: getString(input.values, 'run-id'),
    marketKey: getString(input.values, 'market'), regionKey: getString(input.values, 'region'),
  })
  if (!result.success) throw usageError(result.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '))
  return result.data
}
function project(input: CliCommandInput): string { return requireProject(input, 'seo', 'canonry seo <command> <project> [options]') }
function id(input: CliCommandInput): string { return requirePositional(input, 1, { command: 'seo', usage: 'canonry seo <command> <project> <id>', message: 'profile or run ID is required' }) }

export const SEO_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['seo', 'operator', 'task'], usage: 'canonry seo operator task <task-id> [--format json]', access: 'stored',
    help: 'Host operator only. Read private upstream receipts and cost for reconciliation.',
    run: input => showSeoOperatorTask(requirePositional(input, 0, { command: 'seo.operator.task', usage: 'canonry seo operator task <task-id>', message: 'task ID is required' }), input.format),
  },
  {
    path: ['seo', 'operator', 'reconcile'], usage: 'canonry seo operator reconcile <task-id> --file <receipt-json|-> [--format json]', access: 'write',
    help: 'Host operator and seo.run only. Submit a verified upstream receipt with actualCostMicros, remoteTaskId, outcome and note. Never guesses settlement or retries the provider.',
    options: { file: stringOption() },
    run: input => reconcileSeoTask(requirePositional(input, 0, { command: 'seo.operator.reconcile', usage: 'canonry seo operator reconcile <task-id> --file <receipt-json|->', message: 'task ID is required' }), requireStringOption(input, 'file', { command: 'seo.operator.reconcile', usage: 'canonry seo operator reconcile <task-id> --file <receipt-json|->', message: '--file is required' }), input.format),
  },
  { path: ['seo', 'context'], usage: 'canonry seo context <project> [--format json]', access: 'stored', help: 'Read source readiness, supported exact scopes and effective permissions. No credentials or internal financial policy.', run: input => showSeoContext(project(input), input.format) },
  { path: ['seo', 'status'], usage: 'canonry seo status <project> [--format json]', access: 'stored', run: input => showSeoStatus(project(input), input.format) },
  { path: ['seo', 'profile', 'list'], usage: 'canonry seo profile list <project> [--format json|jsonl]', access: 'stored', run: input => listSeoProfiles(project(input), input.format) },
  { path: ['seo', 'profile', 'show'], usage: 'canonry seo profile show <project> <profile-id> [--format json]', access: 'stored', run: input => showSeoProfile(project(input), id(input), input.format) },
  {
    path: ['seo', 'profile', 'set'], usage: 'canonry seo profile set <project> <profile-id> (--file <json-path|-> [--expect-revision <n>] | --connection <id>) [--format json]', access: 'write',
    help: 'Create or replace the complete profile. Use --expect-revision with the last read revision or 0 for creation. Omit to replace unconditionally. JSON includes name, connectionId, capabilities, targets, keywords, locationCode, languageCode, limit and scope. keyword-gaps also requires explicit competitors. Competitor discovery and gaps compare whole domains at project scope; Advanced scope pins expectedPlanRevision. Use --connection instead of --file to move the saved profile to another source from seo context, with everything else kept. Does not start provider work or change host spending policy.',
    options: { file: stringOption(), connection: stringOption(), 'expect-revision': stringOption() },
    run: input => {
      const connection = getString(input.values, 'connection')
      if (connection !== undefined) {
        if (getString(input.values, 'file') !== undefined || getString(input.values, 'expect-revision') !== undefined) throw usageError('Use --connection on its own, without --file or --expect-revision.')
        return moveSeoProfile(project(input), id(input), connection, input.format)
      }
      return setSeoProfile(project(input), id(input), requireStringOption(input, 'file', { command: 'seo.profile.set', usage: 'canonry seo profile set <project> <id> --file <json-path|->', message: '--file or --connection is required' }), input.format, getString(input.values, 'expect-revision'))
    },
  },
  {
    path: ['seo', 'refresh-intent'], usage: 'canonry seo refresh-intent <project> <profile-id> [--format json]', access: 'stored',
    help: 'Prepare a bounded refresh from a saved profile without provider calls. Submit the returned token with seo sync and an explicit idempotency key.',
    run: input => prepareSeoRefresh(project(input), id(input), input.format),
  },
  {
    path: ['seo', 'sync'], usage: 'canonry seo sync <project> --intent-token <token> --idempotency-key <key> [--format json]', access: 'write',
    help: 'Start the reviewed refresh under the host policy. May call a paid source. Exact retries reuse the same intent and key; a changed request conflicts. Read seo run show for progress.',
    options: { 'intent-token': stringOption(), 'idempotency-key': stringOption() },
    run: input => {
      const parsed = seoSyncInputSchema.safeParse({ quoteToken: getString(input.values, 'intent-token'), idempotencyKey: getString(input.values, 'idempotency-key') })
      if (!parsed.success) throw usageError('Provide --intent-token and --idempotency-key from the reviewed refresh.')
      return syncSeo(project(input), parsed.data, input.format)
    },
  },
  { path: ['seo', 'runs'], usage: 'canonry seo runs <project> [--profile-id <id>] [--format json|jsonl]', access: 'stored', options: { 'profile-id': stringOption() }, run: input => listSeoRuns(project(input), input.format, getString(input.values, 'profile-id')) },
  { path: ['seo', 'run', 'show'], usage: 'canonry seo run show <project> <run-id> [--format json]', access: 'stored', help: 'Read the stored task outcomes and bounded evidence preview.', run: input => showSeoRun(project(input), id(input), input.format) },
  { path: ['seo', 'run', 'cancel'], usage: 'canonry seo run cancel <project> <run-id> [--format json]', access: 'write', help: 'Stop undispatched tasks. Accepted source requests may still settle; cancellation never implies a refund.', run: input => cancelSeoRun(project(input), id(input), input.format) },
  { path: ['seo', 'overview'], usage: 'canonry seo overview <project> [--profile-id <id>] [--run-id <id>] [--format json]', access: 'stored', options: selectionOptions, help: evidenceHelp, run: input => showSeoOverview(project(input), selection(input), input.format) },
  {
    path: ['seo', 'trends'], usage: 'canonry seo trends <project> --profile-id <id> [--days 30|90|180] [--keyword <search>] [--format json]', access: 'stored',
    options: { 'profile-id': stringOption(), days: stringOption(), keyword: stringOption() },
    help: 'Read comparable saved organic or market rankings over time. The window defaults to 180 days and ends on the latest observation. Use --keyword to select a search from a ranked-keywords profile. Each observation keeps its refresh ID and date. Missing readings remain unavailable. No provider calls.',
    run: input => {
      const days = getString(input.values, 'days')
      const result = seoTrendsQuerySchema.safeParse({ profileId: getString(input.values, 'profile-id'), days: days === undefined ? undefined : parseDecimalInteger(days), keyword: getString(input.values, 'keyword') })
      if (!result.success) throw usageError('Provide --profile-id, an optional --days of 30, 90 or 180, and an optional non-empty --keyword of up to 512 characters.')
      return showSeoTrends(project(input), result.data, input.format)
    },
  },
  { path: ['seo', 'keyword-metrics'], usage: 'canonry seo keyword-metrics <project> [--profile-id <id>] [--run-id <id>] [--limit <n>] [--offset <n>] [--format json]', access: 'stored', options: selectionOptions, help: evidenceHelp, run: input => showSeoKeywordMetrics(project(input), selection(input), input.format) },
  { path: ['seo', 'domain-intelligence'], usage: 'canonry seo domain-intelligence <project> [--profile-id <id>] [--run-id <id>] [--limit <n>] [--offset <n>] [--format json]', access: 'stored', options: selectionOptions, help: evidenceHelp, run: input => showSeoDomainIntelligence(project(input), selection(input), input.format) },
  { path: ['seo', 'ranked-keywords'], usage: 'canonry seo ranked-keywords <project> [--profile-id <id>] [--run-id <id>] [--search <text>] [--band top-3|4-10|11-20|21-plus] [--move up|down] [--sort=keyword|-keyword|rank|-rank|volume|-volume|traffic|-traffic|difficulty|-difficulty] [--by-page] [--search-console] [--limit <n>] [--offset <n>] [--format json]', access: 'stored', options: rankedKeywordOptions, help: 'Read saved Google searches your domain ranks for in the SEO database (independent of AI Visibility tracked queries; matching tracked queries are marked). Shows the position in the update before, when one compares. Filter with --search, --band and --move, sort all filtered rows before paging with --sort, and add --by-page for the server-computed per-URL roll-up. Add --search-console for the clicks and times shown Search Console counted for each search. Preserve --run-id when paging.', run: input => showSeoRankedKeywords(project(input), rankedKeywordSelection(input), input.format) },
  { path: ['seo', 'competitors'], usage: 'canonry seo competitors <project> [--profile-id <id>] [--run-id <id>] [--sort=domain|-domain|shared|-shared|position|-position|traffic|-traffic] [--limit <n>] [--offset <n>] [--format json]', access: 'stored', options: competitorOptions, help: 'Read saved organic competitor discovery for whole domains. Preserves target, locale and source date. Discovery does not pin rivals or start provider work. Sorts all saved rows before paging, with missing values last in either direction. Omitted sort preserves source order; use --sort=-shared for descending counts. Keep --run-id and sort fixed when paging.', run: input => showSeoCompetitors(project(input), competitorSelection(input), input.format) },
  { path: ['seo', 'keyword-gaps'], usage: 'canonry seo keyword-gaps <project> [--profile-id <id>] [--run-id <id>] [--kind shared|missing|outranked] [--search <text>] [--sort=keyword|-keyword|kind|-kind|target-rank|-target-rank|competitor-rank|-competitor-rank|rank-gap|-rank-gap|volume|-volume] [--limit <n>] [--offset <n>] [--format json]', access: 'stored', options: gapOptions, help: 'Read saved whole-domain organic search comparisons. shared includes searches where both domains rank, including outranked; missing means the source database has a rival rank and no target rank; outranked means the rival ranks higher. Rank gap is target rank minus rival rank, or unavailable without both. Filter with --kind and --search; --sort orders all filtered rows before paging, with missing values last in either direction. Omitted sort preserves source order; use --sort=-volume for descending demand. Reads never start provider work. Preserve --run-id and sort when paging.', run: input => showSeoKeywordGaps(project(input), gapSelection(input), input.format) },
  {
    path: ['seo', 'market-rankings'], usage: 'canonry seo market-rankings <project> [--profile-id <id>] [--run-id <id>] [--market <key>] [--region <key>] [--outcome needs-work|page-1|ranks-11-20|ranks-21-plus|not-ranked|partly-checked|rival-ahead|failed|cancelled] [--search <text>] [--sort=market|rank|-rank|query|-query] [--limit <n>] [--offset <n>] [--format json]', access: 'stored', options: rankingOptions,
    help: 'Read saved market rankings only: the site\'s Google position for each tracked non-brand query in each market, searched from that market\'s location. A rank past the checked results reads as not ranked; a search that failed or was cancelled still has a row. --market, --region, --outcome and --search narrow the rows; --sort=rank puts the closest to page 1 first and --sort=-rank the furthest (keep the = for an order that starts with a dash). Preserve --run-id when paging.',
    run: input => showSeoMarketRankings(project(input), rankingSelection(input), input.format),
  },
  {
    path: ['seo', 'market-summary'], usage: 'canonry seo market-summary <project> [--profile-id <id>] [--run-id <id>] [--region <key>] [--market <key>] [--format json]', access: 'stored', options: summaryOptions,
    help: 'Read saved market rankings counted by outcome: page 1, ranks 11-20, 21 and deeper, not ranked, partly checked (only part of the results came back), failed, cancelled, needs work and rival ahead, for the whole profile with a row per region, for one region with a row per market, or for one market.',
    run: input => showSeoMarketSummary(project(input), summarySelection(input), input.format),
  },
]
