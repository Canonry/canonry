import { OperationAccesses } from '@canonry/canonry-contracts'
import type { CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, getString, parseIntegerOption, requirePositional, requireProject, stringOption, unknownSubcommand } from '../cli-command-helpers.js'

const STATUS_USAGE = 'canonry indexnow status <project> [--format json]'
const SET_KEY_USAGE = 'canonry indexnow set-key <project> <key> [--key-location <url>] [--format json]'
const REMOVE_KEY_USAGE = 'canonry indexnow remove-key <project> [--format json]'
const SUBMIT_USAGE = 'canonry indexnow submit <project> [url...] [--sitemap] [--sitemap-url <url>] [--since <date>] [--dry-run | --approval-digest <digest>] [--format json]'
const SUBMISSIONS_USAGE = 'canonry indexnow submissions <project> [--limit <n>] [--format json]'
const GROUP_USAGE = 'canonry indexnow <status|set-key|remove-key|submit|submissions> <project> [args]'

export const INDEXNOW_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['indexnow', 'status'],
    usage: STATUS_USAGE,
    help: 'Show the project\'s IndexNow key (masked), the key file IndexNow reads and the last submission, from stored data. Check that the key file is live with "canonry doctor --project <project> --check indexnow.key-file".',
    run: async (input) => {
      const project = requireProject(input, 'indexnow.status', STATUS_USAGE)
      const { indexNowStatus } = await import('../commands/indexnow.js')
      await indexNowStatus(project, input.format)
    },
  },
  {
    path: ['indexnow', 'set-key'],
    usage: SET_KEY_USAGE,
    help: 'Save the IndexNow key the site serves. A key is 8 to 128 letters, digits and dashes, and the site must serve it in a plain text file at /<key>.txt, or at --key-location on the same host. Output shows the key masked.',
    options: { 'key-location': stringOption() },
    run: async (input) => {
      const project = requireProject(input, 'indexnow.set-key', SET_KEY_USAGE)
      const key = requirePositional(input, 1, { command: 'indexnow.set-key', usage: SET_KEY_USAGE, message: 'project name and IndexNow key are required' })
      const { indexNowSetKey } = await import('../commands/indexnow.js')
      await indexNowSetKey(project, key, { keyLocation: getString(input.values, 'key-location'), format: input.format })
    },
  },
  {
    path: ['indexnow', 'remove-key'],
    usage: REMOVE_KEY_USAGE,
    help: 'Forget the project\'s IndexNow key. Recorded submissions stay.',
    run: async (input) => {
      const project = requireProject(input, 'indexnow.remove-key', REMOVE_KEY_USAGE)
      const { indexNowRemoveKey } = await import('../commands/indexnow.js')
      await indexNowRemoveKey(project, input.format)
    },
  },
  {
    path: ['indexnow', 'submit'],
    usage: SUBMIT_USAGE,
    help: 'Tell the search engines that use IndexNow, such as Bing, that pages are new or changed. Pass URLs, or --sitemap to send every URL in the site\'s sitemap (or --sitemap-url), and --since <date> to send only sitemap URLs whose lastmod is on or after that date. Each host\'s key file is checked first; URLs off the project\'s domains are refused. --dry-run checks the key files and lists what would be sent without sending. To send a sitemap, review all URLs in --dry-run --format json, then replace --dry-run with --approval-digest <approvalDigest>. Exit 1: a URL was refused, a key file failed or IndexNow rejected the request. Exit 2: IndexNow was busy or unreachable; try again later.',
    options: {
      sitemap: { type: 'boolean', default: false },
      'sitemap-url': stringOption(),
      since: stringOption(),
      'approval-digest': stringOption(),
    },
    supportsDryRun: true,
    // A dry run reads the site (key files, the sitemap) but sends nothing.
    accessFor: ({ dryRun }) => dryRun ? OperationAccesses.live : OperationAccesses.write,
    run: async (input) => {
      const project = requireProject(input, 'indexnow.submit', SUBMIT_USAGE)
      const { indexNowSubmit } = await import('../commands/indexnow.js')
      await indexNowSubmit(project, {
        urls: input.positionals.slice(1),
        sitemap: getBoolean(input.values, 'sitemap'),
        sitemapUrl: getString(input.values, 'sitemap-url'),
        since: getString(input.values, 'since'),
        approvalDigest: getString(input.values, 'approval-digest'),
        dryRun: input.dryRun,
        format: input.format,
      })
    },
  },
  {
    path: ['indexnow', 'submissions'],
    usage: SUBMISSIONS_USAGE,
    help: 'List recorded IndexNow submissions, newest first: when, which host, how many URLs and what IndexNow answered.',
    options: { limit: stringOption() },
    run: async (input) => {
      const project = requireProject(input, 'indexnow.submissions', SUBMISSIONS_USAGE)
      const limit = parseIntegerOption(input, 'limit', { command: 'indexnow.submissions', usage: SUBMISSIONS_USAGE, message: '--limit must be a whole number' })
      const { indexNowSubmissions } = await import('../commands/indexnow.js')
      await indexNowSubmissions(project, { limit, format: input.format })
    },
  },
  {
    path: ['indexnow'],
    usage: GROUP_USAGE,
    run: async (input) => {
      unknownSubcommand(input.positionals[0], {
        command: 'indexnow',
        usage: GROUP_USAGE,
        available: ['status', 'set-key', 'remove-key', 'submit', 'submissions'],
      })
    },
  },
]
