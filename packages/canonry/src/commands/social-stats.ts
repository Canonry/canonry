import { formatNumber, shellQuote, socialPlatformLabel, type SocialPlatform, type SocialPostReading, type SocialStatsConnectionDto, type SocialStatsPostsResponse } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { parsePairs, readCredentialsFile } from '../cli-credentials.js'
import { isMachineFormat } from '../cli-error.js'
import { emitJsonl, printJson } from '../cli-output.js'

const KEYS_HINT = 'Facebook takes accessToken and an optional appSecret.'

/** The server checks the platform and says which ones it knows. */
const asPlatform = (platform: string) => platform as SocialPlatform

function describeConnection(connection: SocialStatsConnectionDto): string[] {
  const sync = connection.lastSync
  return [
    ...(connection.targetKey ? [`  Property:   ${connection.targetKey}`] : []),
    `  Last sync:  ${sync ? `${sync.status}${sync.finishedAt ? ` at ${sync.finishedAt}` : ''}${sync.error ? ` (${sync.error})` : ''}` : 'never'}`,
    `  Posts:      ${formatNumber(connection.posts)}${connection.lastReadAt ? `, last read ${connection.lastReadAt}` : ''}`,
  ]
}

const accountLine = (connection: SocialStatsConnectionDto) =>
  `${connection.accountName} (${socialPlatformLabel(connection.platform)}, ${connection.accountId})`

export async function socialStatsConnect(project: string, opts: {
  platform: string
  accountId: string
  targetKey?: string
  credentialsFile?: string
  credentials: readonly string[]
  format?: string
}): Promise<void> {
  const credentials = {
    ...(opts.credentialsFile ? readCredentialsFile(opts.credentialsFile, '{"accessToken": "..."}') : {}),
    ...parsePairs(opts.credentials, '--credential', KEYS_HINT),
  }
  const result = await createApiClient().socialStatsConnect(project, {
    platform: asPlatform(opts.platform),
    accountId: opts.accountId,
    ...(opts.targetKey ? { targetKey: opts.targetKey } : {}),
    credentials,
  })
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  console.log(`Connected ${accountLine(result.connection)} to ${project}.`)
  for (const line of describeConnection(result.connection)) console.log(line)
  console.log(`  Next: canonry social-stats sync ${shellQuote(project)}`)
}

export async function socialStatsDisconnect(project: string, platform: string, accountId: string, opts: { format?: string } = {}): Promise<void> {
  const result = await createApiClient().socialStatsDisconnect(project, platform, accountId)
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  const account = `${socialPlatformLabel(result.platform)} account ${result.accountId}`
  console.log(result.disconnected
    ? `Disconnected ${account} from ${project}. Its stored posts stay.`
    : `${account} was not connected to ${project}.`)
}

export async function socialStatsStatus(project: string, opts: { format?: string } = {}): Promise<void> {
  const result = await createApiClient().socialStatsStatus(project)
  if (opts.format === 'jsonl') return emitJsonl(result.connections.map(row => ({ project, ...row })))
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  if (result.connections.length === 0) {
    console.log(`No social account is connected to ${project}. See "canonry social-stats connect --help".`)
    return
  }
  for (const connection of result.connections) {
    console.log(accountLine(connection))
    for (const line of describeConnection(connection)) console.log(line)
  }
}

export async function socialStatsSync(project: string, opts: { platform?: string; accountId?: string; days?: number; format?: string } = {}): Promise<void> {
  const result = await createApiClient().socialStatsSync(project, {
    ...(opts.platform ? { platform: asPlatform(opts.platform) } : {}),
    ...(opts.accountId ? { accountId: opts.accountId } : {}),
    ...(opts.days !== undefined ? { days: opts.days } : {}),
  })
  if (opts.format === 'jsonl') return emitJsonl(result.syncs.map(row => ({ project, ...row })))
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  for (const sync of result.syncs) {
    console.log(`Synced ${socialPlatformLabel(sync.platform)} account ${sync.accountId}: ${formatNumber(sync.posts)} posts since ${sync.since.slice(0, 10)}, ${formatNumber(sync.newPosts)} new.`)
  }
}

const COLUMNS = ['views', 'viewers', 'clicks', 'reactions', 'comments', 'shares'] as const

/** Exact counts, so growth between two days shows. A number the platform did not give prints as a dash, never zero. */
function metricsLine(reading: SocialPostReading): string {
  return COLUMNS.map(name => `${name} ${reading.metrics[name]?.toLocaleString('en-US') ?? '—'}`).join(' · ')
}

function printPosts(project: string, result: SocialStatsPostsResponse): void {
  if (result.posts.length === 0) {
    console.log(`No stored post matches for ${project}.`)
    return
  }
  console.log(`Posts for ${project}, newest first (${formatNumber(result.posts.length)} of ${formatNumber(result.total)}). Numbers are totals since each post went out.`)
  for (const post of result.posts) {
    const text = (post.text ?? '').replace(/\s+/g, ' ').trim()
    console.log(`\n${post.publishedAt.slice(0, 10)}  ${text.length > 80 ? `${text.slice(0, 79)}…` : text || '(no text)'}`)
    if (post.url) console.log(`  ${post.url}`)
    if (post.readings) for (const reading of post.readings) console.log(`  ${reading.date}  ${metricsLine(reading)}`)
    else console.log(`  ${metricsLine(post.latest)}  (read ${post.latest.date})`)
  }
}

export async function socialStatsPosts(project: string, opts: {
  platform?: string
  accountId?: string
  targetKey?: string
  startDate?: string
  endDate?: string
  limit?: string
  history?: boolean
  format?: string
} = {}): Promise<void> {
  const params: Record<string, string> = {}
  if (opts.platform) params.platform = opts.platform
  if (opts.accountId) params.accountId = opts.accountId
  if (opts.targetKey) params.targetKey = opts.targetKey
  if (opts.startDate) params.startDate = opts.startDate
  if (opts.endDate) params.endDate = opts.endDate
  if (opts.limit) params.limit = opts.limit
  if (opts.history) params.history = 'true'
  const result = await createApiClient().socialStatsPosts(project, params)
  if (opts.format === 'jsonl') {
    emitJsonl(result.posts.map(row => ({ project, ...row })))
    if (result.posts.length < result.total) console.error(`Showing ${result.posts.length} of ${result.total} posts. Raise --limit for more.`)
    return
  }
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  printPosts(project, result)
}
