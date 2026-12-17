import fs from 'node:fs'
import {
  aiReferralEngineLabel,
  formatNumber,
  formatPercent,
  type AiReferralEngine,
  type WebAnalyticsAiReferralsResponse,
  type WebAnalyticsConnectionDto,
  type WebAnalyticsCountUnit,
} from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { CliError, isMachineFormat } from '../cli-error.js'
import { emitJsonl, printJson } from '../cli-output.js'

function getClient() {
  return createApiClient()
}

const UNIT_LABELS: Record<WebAnalyticsCountUnit, string> = {
  page_views: 'page views',
  sessions: 'sessions',
  visits: 'visits',
}

/** `key=value` pairs from repeated flags. The value may contain `=`; the key may not be empty. */
function parsePairs(pairs: readonly string[], flag: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const pair of pairs) {
    const at = pair.indexOf('=')
    const key = at > 0 ? pair.slice(0, at).trim() : ''
    if (!key) {
      throw new CliError({
        code: 'CLI_USAGE_ERROR',
        message: `${flag} takes key=value`,
        displayMessage: `Error: ${flag} takes key=value (got a value with no key). Run "canonry web-analytics providers" for the keys.`,
        details: { flag },
      })
    }
    out[key] = pair.slice(at + 1)
  }
  return out
}

/** A JSON object of string values from a file. Never echoes the file's contents. */
function readCredentialsFile(filePath: string): Record<string, string> {
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown
  } catch {
    throw new CliError({
      code: 'CLI_USAGE_ERROR',
      message: 'could not read --credentials-file as JSON',
      displayMessage: `Error: could not read ${filePath} as a JSON object of credential keys.`,
      details: { flag: '--credentials-file' },
    })
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.values(parsed).every(value => typeof value === 'string')) {
    throw new CliError({
      code: 'CLI_USAGE_ERROR',
      message: '--credentials-file must hold a JSON object of strings',
      displayMessage: `Error: ${filePath} must hold a JSON object whose values are strings, such as {"apiKey": "...", "secretKey": "..."}.`,
      details: { flag: '--credentials-file' },
    })
  }
  return parsed as Record<string, string>
}

export async function webAnalyticsProviders(opts: { format?: string } = {}): Promise<void> {
  const result = await getClient().webAnalyticsProviders()
  if (opts.format === 'jsonl') return emitJsonl(result.providers)
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  for (const provider of result.providers) {
    console.log(`${provider.displayName} (${provider.id}): counts ${UNIT_LABELS[provider.countUnit]}, syncs up to ${provider.maxSyncDays} days`)
    console.log(`  ${provider.description}`)
    for (const field of provider.credentials) console.log(`  --credential ${field.key}=…  ${field.label}${field.required ? '' : ' (optional)'}: ${field.description}`)
    for (const field of provider.settings) {
      const choices = field.options ? ` One of: ${field.options.join(', ')}.` : ''
      console.log(`  --setting ${field.key}=…  ${field.label}${field.default !== undefined ? ` (default ${field.default})` : ''}: ${field.description}${choices}`)
    }
    console.log(`  Docs: ${provider.docsPath}`)
  }
}

/** Who a connection belongs to, for one line of output. */
function scopeLabel(targetKey: string | null): string {
  return targetKey ? `Property ${targetKey}` : 'the whole project'
}

export async function webAnalyticsConnect(project: string, opts: {
  provider: string
  targetKey?: string
  expectedRevision?: string
  credentialsFile?: string
  credentials: readonly string[]
  settings: readonly string[]
  format?: string
}): Promise<void> {
  const credentials = {
    ...(opts.credentialsFile ? readCredentialsFile(opts.credentialsFile) : {}),
    ...parsePairs(opts.credentials, '--credential'),
  }
  const result = await getClient().webAnalyticsConnect(project, {
    provider: opts.provider,
    ...(opts.targetKey ? { targetKey: opts.targetKey } : {}),
    ...(opts.expectedRevision !== undefined ? { expectedRevision: opts.expectedRevision } : {}),
    credentials,
    settings: parsePairs(opts.settings, '--setting'),
  })
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  const { connection } = result
  console.log(`Connected ${connection.displayName} to ${project} for ${scopeLabel(connection.targetKey)}.`)
  for (const line of describeConnection(connection)) console.log(line)
  if (result.clearedStoredData) console.log(`  The data source changed, so the counts stored from the previous one were deleted.`)
  for (const note of result.verification.notes) console.log(`  Note: ${note}`)
  console.log(`  Next: canonry web-analytics sync ${project} --provider ${connection.provider}${connection.targetKey ? ` --target-key ${connection.targetKey}` : ''}`)
}

export async function webAnalyticsDisconnect(project: string, provider: string, opts: { targetKey?: string; expectedRevision?: string; format?: string } = {}): Promise<void> {
  const result = await getClient().webAnalyticsDisconnect(project, provider, opts.targetKey, opts.expectedRevision)
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  const scope = scopeLabel(result.targetKey)
  console.log(result.disconnected
    ? `Disconnected ${provider} for ${scope} from ${project} and deleted its stored counts.`
    : `${provider} was not connected for ${scope} in ${project}.`)
}

/** One `label: value` line, the values aligned past the longest setting key a provider declares today. */
function detailLine(label: string, value: string): string {
  return `  ${`${label}:`.padEnd(19)} ${value}`
}

function describeConnection(connection: WebAnalyticsConnectionDto): string[] {
  const sync = connection.lastSync
  return [
    detailLine('For', scopeLabel(connection.targetKey)),
    ...(connection.revision ? [detailLine('Revision', connection.revision)] : []),
    detailLine('Counts', UNIT_LABELS[connection.countUnit]),
    ...Object.entries(connection.settings).map(([key, value]) => detailLine(key, value)),
    detailLine('Connected', connection.connectedAt),
    detailLine('Last sync', sync
      ? `${sync.status}${sync.finishedAt ? ` at ${sync.finishedAt}` : ''}${sync.error ? ` (${sync.error})` : ''}`
      : 'never'),
    detailLine('Stored days', connection.dataFrom && connection.dataThrough ? `${connection.dataFrom} to ${connection.dataThrough}` : 'none'),
  ]
}

export async function webAnalyticsStatus(project: string, opts: { format?: string; includeConflicts?: boolean } = {}): Promise<void> {
  const result = await getClient().webAnalyticsStatus(project, opts.includeConflicts)
  if (opts.format === 'jsonl') return emitJsonl(result.connections)
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  if (result.connections.length === 0) {
    console.log(`No web analytics provider is connected to ${project}. See "canonry web-analytics providers".`)
    return
  }
  for (const connection of result.connections) {
    console.log(`${connection.displayName} (${connection.provider})`)
    if (connection.reconnectRequired) console.log('  Source changed. Reconnect or disconnect this source.')
    for (const line of describeConnection(connection)) console.log(line)
  }
}

export async function webAnalyticsSync(project: string, opts: { provider?: string; targetKey?: string; days?: number; format?: string } = {}): Promise<void> {
  const result = await getClient().webAnalyticsSync(project, {
    ...(opts.provider ? { provider: opts.provider } : {}),
    ...(opts.targetKey ? { targetKey: opts.targetKey } : {}),
    ...(opts.days !== undefined ? { days: opts.days } : {}),
  })
  for (const sync of result.syncs) {
    if (sync.clamped) process.stderr.write(`Warning: ${sync.provider} syncs at most ${sync.days} days; asked for ${sync.requestedDays}.\n`)
  }
  if (opts.format === 'jsonl') return emitJsonl(result.syncs)
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  for (const sync of result.syncs) {
    console.log(`Synced ${sync.provider} for ${project}${sync.targetKey ? ` (Property ${sync.targetKey})` : ''}: ${sync.startDate} to ${sync.endDate} (${sync.days} days, ${sync.requests} requests).`)
    console.log(`  ${formatNumber(sync.totalDays)} days with a site total, ${formatNumber(sync.aiReferralCount)} AI-referral counts in ${formatNumber(sync.aiReferralRows)} rows.`)
    if (sync.breakdownCapped) console.log('  A provider limit cut a source or page list short; page counts beyond it are kept as the (other) landing page.')
    if (sync.incompleteDays > 0) console.log(`  ${sync.incompleteDays} days have an incomplete AI source list and are left out of every read.`)
    if (sync.droppedDays > 0) console.log(`  ${sync.droppedDays} days reported more AI referrals than total traffic and were left unmeasured.`)
  }
}

function engineSummary(engines: ReadonlyArray<{ engine: AiReferralEngine; count: number }>): string {
  return engines.map(entry => `${aiReferralEngineLabel(entry.engine)} ${formatNumber(entry.count)}`).join(', ')
}

function printAiReferrals(project: string, result: WebAnalyticsAiReferralsResponse): void {
  const unit = UNIT_LABELS[result.countUnit]
  const first = result.days[0]?.date ?? result.range.startDate ?? '—'
  const last = result.days.at(-1)?.date ?? result.range.endDate ?? '—'
  const property = result.targetKey ? `, Property ${result.targetKey}` : ''
  console.log(`${result.displayName} AI referrals for ${project}${property}, ${first} to ${last} (${unit})`)
  if (result.attribution === 'url-matchers') console.log('  From the project-wide connection: pages this Property\'s URL matchers cover.')
  console.log(`  Measured days: ${result.measuredDays} of ${result.days.length}${result.lastSyncedAt ? ` · last synced ${result.lastSyncedAt}` : ' · never synced'}`)
  if (result.measuredDays === 0) {
    console.log(`  No synced day in this range, so there is nothing to report yet. Run "canonry web-analytics sync ${project}".`)
    return
  }
  console.log(result.totals.siteTotal === null
    ? `  AI referrals:  ${formatNumber(result.totals.aiReferrals)} ${unit} (no share: the site total covers every Property)`
    : `  AI referrals:  ${formatNumber(result.totals.aiReferrals)} of ${formatNumber(result.totals.siteTotal)} ${unit} (${formatPercent(result.totals.aiShare)})`)
  if (result.unattributedAiReferrals) console.log(`  Unattributed:  ${formatNumber(result.unattributedAiReferrals)} ${unit} on pages no URL matcher could test, so the count above is a lower bound`)
  const unmeasured = result.days.filter(day => !day.measured).length
  if (unmeasured > 0) console.log(`  Not synced:    ${unmeasured} of ${result.days.length} days, left out (never counted as zero)`)
  if (result.incompleteDays > 0) console.log(`  Incomplete:    ${result.incompleteDays} of ${result.days.length} days, left out (a provider limit cut their AI source list short)`)
  if (result.engines.length > 0) {
    console.log('\nEngines')
    for (const engine of result.engines) console.log(`  ${engine.label.padEnd(12)} ${formatNumber(engine.count).padStart(8)}  ${formatPercent(engine.share)}`)
  }
  if (result.landingPages.length > 0) {
    console.log(`\nLanding pages (top ${result.landingPages.length} of ${result.landingPagesTotal})`)
    for (const page of result.landingPages) console.log(`  ${page.host ?? ''}${page.landingPage}  ${formatNumber(page.count)}  ${formatPercent(page.share)}  ${engineSummary(page.engines)}`)
  }
  if (result.sources.length > 0) {
    console.log('\nSources')
    for (const source of result.sources) console.log(`  ${source.signal.padEnd(8)} ${source.source}  ${formatNumber(source.count)}  ${aiReferralEngineLabel(source.engine)}`)
  }
}

export async function webAnalyticsAiReferrals(project: string, opts: {
  provider?: string
  targetKey?: string
  window?: string
  startDate?: string
  endDate?: string
  limit?: string
  format?: string
} = {}): Promise<void> {
  const params: Record<string, string> = {}
  if (opts.provider) params.provider = opts.provider
  if (opts.targetKey) params.targetKey = opts.targetKey
  if (opts.window) params.window = opts.window
  if (opts.startDate) params.startDate = opts.startDate
  if (opts.endDate) params.endDate = opts.endDate
  if (opts.limit) params.limit = opts.limit
  const result = await getClient().webAnalyticsAiReferrals(project, params)
  // JSONL streams the per-day series, the rows a script most often walks.
  if (opts.format === 'jsonl') return emitJsonl(result.days)
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  printAiReferrals(project, result)
}
