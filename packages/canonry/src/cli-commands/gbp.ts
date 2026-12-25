import type { CliCommandSpec } from '../cli-dispatch.js'
import {
  getBoolean,
  getString,
  parseIntegerOption,
  requireProject,
  requireStringOption,
  stringOption,
} from '../cli-command-helpers.js'

// A refusal prints the same usage line as --help, required options included.
const LOCATIONS_SELECT_USAGE = 'canonry gbp locations select <project> --location <locations/{n}> [--format json]'
const LOCATIONS_DESELECT_USAGE = 'canonry gbp locations deselect <project> --location <locations/{n}> [--format json]'
const POSTS_ATTEMPT_USAGE = 'canonry gbp posts attempt <project> --attempt UUID --package SHA256 [--format json]'
const POSTS_LIST_USAGE = 'canonry gbp posts list <project> --account accounts/id --location locations/id [--page-token token] [--format json]'
const POSTS_GET_USAGE = 'canonry gbp posts get <project> --post resource [--format json]'
const POSTS_CREATE_USAGE = 'canonry gbp posts create <project> --request file [--format json]'
const REVIEWS_ATTEMPT_USAGE = 'canonry gbp reviews attempt <project> --attempt UUID --review <resource> --digest SHA256 [--format json]'
const REVIEWS_REPLY_USAGE = 'canonry gbp reviews reply <project> --request <file> [--format json]'
const REVIEWS_LIVE_USAGE = 'canonry gbp reviews live <project> --account accounts/id --location locations/id [--format json]'

export const GBP_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['gbp', 'posts', 'attempt'], access: 'stored',
    usage: POSTS_ATTEMPT_USAGE,
    options: { attempt: stringOption(), package: stringOption() },
    run: async input => {
      const { gbpLocalPosts } = await import('../commands/gbp.js')
      await gbpLocalPosts(requireProject(input, 'gbp.posts.attempt', POSTS_ATTEMPT_USAGE), 'attempt', { attempt: getString(input.values, 'attempt'), package: getString(input.values, 'package') })
    },
  },
  {
    path: ['gbp', 'posts', 'list'], access: 'live',
    usage: POSTS_LIST_USAGE,
    options: { account: stringOption(), location: stringOption(), 'page-token': stringOption() },
    run: async input => {
      const { gbpLocalPosts } = await import('../commands/gbp.js')
      await gbpLocalPosts(requireProject(input, 'gbp.posts.list', POSTS_LIST_USAGE), 'list', { account: getString(input.values, 'account'), location: getString(input.values, 'location'), pageToken: getString(input.values, 'page-token') })
    },
  },
  {
    path: ['gbp', 'posts', 'get'], access: 'live',
    usage: POSTS_GET_USAGE,
    options: { post: stringOption() },
    run: async input => {
      const { gbpLocalPosts } = await import('../commands/gbp.js')
      await gbpLocalPosts(requireProject(input, 'gbp.posts.get', POSTS_GET_USAGE), 'get', { post: getString(input.values, 'post') })
    },
  },
  {
    path: ['gbp', 'posts', 'create'], access: 'write',
    usage: POSTS_CREATE_USAGE,
    options: { request: stringOption() },
    run: async input => {
      const { gbpLocalPosts } = await import('../commands/gbp.js')
      await gbpLocalPosts(requireProject(input, 'gbp.posts.create', POSTS_CREATE_USAGE), 'create', { request: getString(input.values, 'request') })
    },
  },
  {
    path: ['gbp', 'reviews', 'attempt'], access: 'stored',
    usage: REVIEWS_ATTEMPT_USAGE,
    help: 'Read one saved reply attempt with gbp.read. Pass the full review name and lowercase SHA-256 hex digest of the exact UTF-8 reply. An uncertain result does not authorize a resend.',
    options: { attempt: stringOption(), review: stringOption(), digest: stringOption() },
    run: async input => {
      const { gbpReviewAttempt } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.reviews.attempt', REVIEWS_ATTEMPT_USAGE)
      await gbpReviewAttempt(project, {
        attemptId: getString(input.values, 'attempt'),
        reviewName: getString(input.values, 'review'),
        commentDigest: getString(input.values, 'digest'),
      })
    },
  },
  {
    path: ['gbp', 'reviews', 'reply'], access: 'write',
    usage: REVIEWS_REPLY_USAGE,
    help: 'Posts one public reply with gbp.reviews.write. From gbp reviews live, copy accountName, locationName, reviewName, updateTime, starRating and comment into a JSON file, naming the last three expectedUpdateTime, expectedStarRating and expectedComment. If supportsReviewerMatch is true, copy reviewerName exactly into expectedReviewerName to require a match, including null. Add the approved reply as comment and a unique UUID as attemptId. Check gbp reviews attempt after an uncertain result. Do not resend.',
    redactParseErrors: true,
    options: { request: stringOption() },
    run: async input => {
      const { gbpReviewReply } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.reviews.reply', REVIEWS_REPLY_USAGE)
      const file = requireStringOption(input, 'request', {
        command: 'gbp.reviews.reply', usage: REVIEWS_REPLY_USAGE, message: 'Pass the approved reply JSON file with --request.',
      })
      await gbpReviewReply(project, file)
    },
  },
  {
    path: ['gbp', 'reviews', 'live'], access: 'live',
    usage: REVIEWS_LIVE_USAGE,
    options: { account: stringOption(), location: stringOption() },
    run: async input => {
      const { gbpLocalPosts } = await import('../commands/gbp.js')
      await gbpLocalPosts(requireProject(input, 'gbp.reviews.live', REVIEWS_LIVE_USAGE), 'reviews', { account: getString(input.values, 'account'), location: getString(input.values, 'location') })
    },
  },
  {
    path: ['gbp', 'connect'],
    usage: 'canonry gbp connect <project> [--public-url <url>] [--format json]',
    options: {
      'public-url': stringOption(),
    },
    run: async (input) => {
      const { gbpConnect } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.connect', 'canonry gbp connect <project> [--public-url <url>] [--format json]')
      await gbpConnect(project, {
        publicUrl: getString(input.values, 'public-url'),
        format: input.format,
      })
    },
  },
  {
    path: ['gbp', 'disconnect'],
    usage: 'canonry gbp disconnect <project> [--confirm-shared <value>] [--format json]',
    options: { 'confirm-shared': stringOption() },
    run: async (input) => {
      const { gbpDisconnect } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.disconnect', 'canonry gbp disconnect <project> [--confirm-shared <value>] [--format json]')
      await gbpDisconnect(project, { confirmShared: getString(input.values, 'confirm-shared'), format: input.format })
    },
  },
  {
    path: ['gbp', 'locations'],
    usage: 'canonry gbp locations <project> [--selected-only] [--format json]',
    options: {
      'selected-only': { type: 'boolean' as const },
    },
    run: async (input) => {
      const { gbpLocationsList } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.locations', 'canonry gbp locations <project> [--selected-only] [--format json]')
      await gbpLocationsList(project, {
        format: input.format,
        selectedOnly: getBoolean(input.values, 'selected-only') ?? false,
      })
    },
  },
  {
    path: ['gbp', 'accounts'],
    usage: 'canonry gbp accounts <project> [--format json]',
    run: async (input) => {
      const { gbpAccounts } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.accounts', 'canonry gbp accounts <project> [--format json]')
      await gbpAccounts(project, { format: input.format })
    },
  },
  {
    path: ['gbp', 'locations', 'discover'],
    usage: 'canonry gbp locations discover <project> [--account <accounts/{n}>] [--switch-account] [--no-select-new] [--format json]',
    options: {
      'no-select-new': { type: 'boolean' as const },
      account: stringOption(),
      'switch-account': { type: 'boolean' as const },
    },
    run: async (input) => {
      const { gbpLocationsDiscover } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.locations.discover', 'canonry gbp locations discover <project> [--account <accounts/{n}>] [--switch-account] [--no-select-new] [--format json]')
      const noSelectNew = getBoolean(input.values, 'no-select-new') ?? false
      await gbpLocationsDiscover(project, {
        format: input.format,
        selectAllNew: !noSelectNew,
        account: getString(input.values, 'account'),
        switchAccount: getBoolean(input.values, 'switch-account') ?? false,
      })
    },
  },
  {
    path: ['gbp', 'locations', 'select'],
    usage: LOCATIONS_SELECT_USAGE,
    options: {
      location: stringOption(),
    },
    run: async (input) => {
      const { gbpLocationSelect } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.locations.select', LOCATIONS_SELECT_USAGE)
      const location = requireStringOption(input, 'location', { command: 'gbp.locations.select', usage: LOCATIONS_SELECT_USAGE, message: '--location is required' })
      await gbpLocationSelect(project, { location, format: input.format })
    },
  },
  {
    path: ['gbp', 'locations', 'deselect'],
    usage: LOCATIONS_DESELECT_USAGE,
    options: {
      location: stringOption(),
    },
    run: async (input) => {
      const { gbpLocationDeselect } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.locations.deselect', LOCATIONS_DESELECT_USAGE)
      const location = requireStringOption(input, 'location', { command: 'gbp.locations.deselect', usage: LOCATIONS_DESELECT_USAGE, message: '--location is required' })
      await gbpLocationDeselect(project, { location, format: input.format })
    },
  },
  {
    path: ['gbp', 'sync'],
    usage: 'canonry gbp sync <project> [--location <name>] [--days N] [--months N] [--wait] [--format json]',
    options: {
      location: stringOption(),
      days: stringOption(),
      months: stringOption(),
      wait: { type: 'boolean' as const },
    },
    run: async (input) => {
      const { gbpSync } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.sync', 'canonry gbp sync <project> [--location <name>] [--days N] [--months N] [--wait] [--format json]')
      await gbpSync(project, {
        location: getString(input.values, 'location'),
        days: parseIntegerOption(input, 'days', { message: '--days must be an integer', usage: 'canonry gbp sync <project> --days N', command: 'gbp.sync' }),
        months: parseIntegerOption(input, 'months', { message: '--months must be an integer', usage: 'canonry gbp sync <project> --months N', command: 'gbp.sync' }),
        wait: getBoolean(input.values, 'wait') ?? false,
        format: input.format,
      })
    },
  },
  {
    path: ['gbp', 'metrics'],
    usage: 'canonry gbp metrics <project> [--location <name>] [--metric <DailyMetric>] [--days N] [--format json]',
    options: {
      location: stringOption(),
      metric: stringOption(),
      days: stringOption(),
    },
    run: async (input) => {
      const { gbpMetrics } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.metrics', 'canonry gbp metrics <project> [--location <name>] [--metric <DailyMetric>] [--days N] [--format json]')
      await gbpMetrics(project, {
        location: getString(input.values, 'location'),
        metric: getString(input.values, 'metric'),
        days: parseIntegerOption(input, 'days', { message: '--days must be an integer', usage: 'canonry gbp metrics <project> --days N', command: 'gbp.metrics' }),
        format: input.format,
      })
    },
  },
  {
    path: ['gbp', 'keywords'],
    usage: 'canonry gbp keywords <project> [--location <name>] [--month YYYY-MM] [--format json]',
    options: {
      location: stringOption(), month: stringOption(),
    },
    run: async (input) => {
      const { gbpKeywords } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.keywords', 'canonry gbp keywords <project> [--location <name>] [--month YYYY-MM] [--format json]')
      await gbpKeywords(project, {
        location: getString(input.values, 'location'), month: getString(input.values, 'month'),
        format: input.format,
      })
    },
  },
  {
    path: ['gbp', 'place-actions'],
    usage: 'canonry gbp place-actions <project> [--location <name>] [--format json]',
    options: {
      location: stringOption(),
    },
    run: async (input) => {
      const { gbpPlaceActions } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.place-actions', 'canonry gbp place-actions <project> [--location <name>] [--format json]')
      await gbpPlaceActions(project, { location: getString(input.values, 'location'), format: input.format })
    },
  },
  {
    path: ['gbp', 'lodging'],
    usage: 'canonry gbp lodging <project> [--location <name>] [--format json]',
    options: {
      location: stringOption(),
    },
    run: async (input) => {
      const { gbpLodging } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.lodging', 'canonry gbp lodging <project> [--location <name>] [--format json]')
      await gbpLodging(project, { location: getString(input.values, 'location'), format: input.format })
    },
  },
  {
    path: ['gbp', 'attributes'],
    usage: 'canonry gbp attributes <project> [--location <name>] [--format json]',
    options: {
      location: stringOption(),
    },
    run: async (input) => {
      const { gbpAttributes } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.attributes', 'canonry gbp attributes <project> [--location <name>] [--format json]')
      await gbpAttributes(project, { location: getString(input.values, 'location'), format: input.format })
    },
  },
  {
    path: ['gbp', 'places'],
    usage: 'canonry gbp places <project> [--location <name>] [--format json]',
    options: {
      location: stringOption(),
    },
    run: async (input) => {
      const { gbpPlaces } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.places', 'canonry gbp places <project> [--location <name>] [--format json]')
      await gbpPlaces(project, { location: getString(input.values, 'location'), format: input.format })
    },
  },
  {
    path: ['gbp', 'reviews'],
    usage: 'canonry gbp reviews <project> [--location <name>] [--negative] [--limit N] [--format json]',
    options: {
      location: stringOption(),
      negative: { type: 'boolean' as const },
      limit: stringOption(),
    },
    run: async (input) => {
      const { gbpReviews } = await import('../commands/gbp.js')
      const usage = 'canonry gbp reviews <project> [--location <name>] [--negative] [--limit N] [--format json]'
      const project = requireProject(input, 'gbp.reviews', usage)
      await gbpReviews(project, {
        location: getString(input.values, 'location'),
        negative: getBoolean(input.values, 'negative') ?? false,
        limit: parseIntegerOption(input, 'limit', { message: '--limit must be an integer', usage, command: 'gbp.reviews' }),
        format: input.format,
      })
    },
  },
  {
    path: ['gbp', 'summary'],
    usage: 'canonry gbp summary <project> [--location <name>] [--format json]',
    options: {
      location: stringOption(),
    },
    run: async (input) => {
      const { gbpSummary } = await import('../commands/gbp.js')
      const project = requireProject(input, 'gbp.summary', 'canonry gbp summary <project> [--location <name>] [--format json]')
      await gbpSummary(project, { location: getString(input.values, 'location'), format: input.format })
    },
  },
]
