import type {
  BacklinkListResponse,
  BacklinkSource,
  BacklinkSourcesResponseDto,
  BacklinkSummaryDto,
  BacklinksInstallResultDto,
  BacklinksInstallStatusDto,
  CcAvailableRelease,
  CcCachedRelease,
  CcReleaseSyncDto,
  RunDto,
} from '@canonry/canonry-contracts'
import { BacklinkSources, CcReleaseSyncStatuses, RunStatuses, backlinkSourceSchema, formatPercent, formatRunErrorOneLine } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { emitJsonl, printJson } from '../cli-output.js'
import { CliError, isMachineFormat, systemError, usageError } from '../cli-error.js'

// Parses the `--source` flag into a typed BacklinkSource. Returns undefined
// when omitted (the API then defaults to commoncrawl); throws a usage error on
// an unknown value so the CLI fails fast rather than round-tripping a 400.
export function parseSourceFlag(value: string | undefined): BacklinkSource | undefined {
  if (value === undefined) return undefined
  const parsed = backlinkSourceSchema.safeParse(value)
  if (!parsed.success) {
    throw new CliError({
      code: 'VALIDATION_ERROR',
      message: `Invalid --source "${value}". Expected one of: ${Object.values(BacklinkSources).join(', ')}.`,
    })
  }
  return parsed.data
}

function getClient() {
  return createApiClient()
}

export interface FormatOptions {
  format?: string
}

function formatInstallStatus(status: BacklinksInstallStatusDto): string {
  const lines: string[] = []
  lines.push(status.duckdbInstalled ? 'DuckDB: installed' : 'DuckDB: not installed')
  if (status.duckdbVersion) lines.push(`Version: ${status.duckdbVersion}`)
  lines.push(`Spec:    ${status.duckdbSpec}`)
  lines.push(`Plugin:  ${status.pluginDir}`)
  if (!status.duckdbInstalled) {
    lines.push('')
    lines.push('Run `canonry backlinks install` to enable backlinks.')
  }
  return lines.join('\n')
}

function formatSync(sync: CcReleaseSyncDto): string {
  const lines: string[] = []
  lines.push(`Release: ${sync.release}`)
  lines.push(`Status:  ${sync.status}`)
  if (sync.phaseDetail) lines.push(`Phase:   ${sync.phaseDetail}`)
  if (typeof sync.projectsProcessed === 'number') lines.push(`Projects: ${sync.projectsProcessed}`)
  if (typeof sync.domainsDiscovered === 'number') lines.push(`Domains:  ${sync.domainsDiscovered}`)
  if (sync.error) lines.push(`Error:   ${sync.error}`)
  return lines.join('\n')
}

function formatSummary(project: string, source: BacklinkSource, summary: BacklinkSummaryDto | null): string {
  const lines: string[] = []
  lines.push(`Project: ${project}`)
  lines.push(`Source:  ${source}`)
  if (!summary) {
    const hint = source === BacklinkSources['bing-webmaster']
      ? 'No stored Bing backlink history.'
      : 'No ready release — run `canonry backlinks sync --release <id>` first.'
    lines.push(hint)
    return lines.join('\n')
  }
  lines.push(`Release: ${summary.release}`)
  lines.push(`Target:  ${summary.targetDomain}`)
  lines.push(`Linking domains: ${summary.totalLinkingDomains}`)
  lines.push(`Total hosts:     ${summary.totalHosts}`)
  // The wire value is a six-decimal fraction string (`'0.734512'`).
  lines.push(`Top-10 share:    ${formatPercent(Number(summary.top10HostsShare))}`)
  if (summary.excludedLinkingDomains !== undefined && summary.excludedLinkingDomains > 0) {
    lines.push(`Excluded:        ${summary.excludedLinkingDomains} crawler/proxy domains (${summary.excludedHosts ?? 0} hosts)`)
  }
  return lines.join('\n')
}

function formatSummaryAndDomains(project: string, response: BacklinkListResponse, offset: number): string {
  const lines = [formatSummary(project, response.source, response.summary)]
  if (response.rows.length > 0) {
    lines.push('')
    lines.push(offset === 0
      ? `Top ${response.rows.length} linking domains (of ${response.total}):`
      : `Linking domains (offset ${offset}, showing ${response.rows.length} of ${response.total}):`)
    for (const r of response.rows) {
      lines.push(`  ${String(r.numHosts).padStart(9)}  ${r.linkingDomain}`)
    }
  }
  return lines.join('\n')
}

function formatCachedReleases(rows: CcCachedRelease[]): string {
  if (rows.length === 0) return 'No cached releases.'
  const lines: string[] = []
  lines.push('Release                        Status       Bytes        Last used')
  for (const r of rows) {
    const status = (r.syncStatus ?? 'unknown').padEnd(12)
    const bytes = String(r.bytes).padStart(12)
    const lastUsed = r.lastUsedAt ?? '-'
    lines.push(`${r.release.padEnd(30)} ${status} ${bytes}  ${lastUsed}`)
  }
  return lines.join('\n')
}

function formatInstallResult(result: BacklinksInstallResultDto): string {
  if (result.alreadyPresent) {
    return `DuckDB already installed (${result.version}) at ${result.path}`
  }
  return `DuckDB installed (${result.version}) at ${result.path}`
}

async function pollSync(id: string, format?: string): Promise<CcReleaseSyncDto> {
  const client = getClient()
  const terminal = new Set<CcReleaseSyncDto['status']>([
    CcReleaseSyncStatuses.ready,
    CcReleaseSyncStatuses.failed,
  ])
  while (true) {
    const syncs = await client.backlinksListSyncs()
    const row = syncs.find((s) => s.id === id)
    if (!row) throw systemError(`Release sync ${id} not found`, { details: { syncId: id } })
    if (terminal.has(row.status)) return row
    if (format !== 'json') {
      process.stderr.write(`\r${row.status}${row.phaseDetail ? ': ' + row.phaseDetail : ''}`.padEnd(80))
    }
    await new Promise((r) => setTimeout(r, 2000))
  }
}

async function pollRun(runId: string, format?: string): Promise<RunDto> {
  const client = getClient()
  const terminal = new Set<RunDto['status']>([
    RunStatuses.completed,
    RunStatuses.failed,
    RunStatuses.partial,
  ])
  while (true) {
    const run = await client.getRun(runId)
    if (terminal.has(run.status)) return run
    if (format !== 'json') {
      process.stderr.write(`\r${run.status}`.padEnd(40))
    }
    await new Promise((r) => setTimeout(r, 2000))
  }
}

export async function backlinksInstall(opts: FormatOptions = {}): Promise<void> {
  const result = await getClient().backlinksInstall()
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  console.log(formatInstallResult(result))
}

export async function backlinksDoctor(opts: FormatOptions = {}): Promise<void> {
  const status = await getClient().backlinksStatus()
  if (isMachineFormat(opts.format)) {
    printJson(status)
    return
  }
  console.log(formatInstallStatus(status))
}

export async function backlinksSync(opts: FormatOptions & { release?: string; wait?: boolean }): Promise<void> {
  const client = getClient()
  const sync = await client.backlinksTriggerSync(opts.release)
  const final = opts.wait ? await pollSync(sync.id, opts.format) : sync
  if (isMachineFormat(opts.format)) {
    printJson(final)
    return
  }
  if (opts.wait) process.stderr.write('\n')
  if (!opts.release) {
    process.stderr.write(`Auto-discovered release: ${sync.release}\n`)
  }
  console.log(formatSync(final))
}

function formatBytesShort(n: number | null): string {
  if (n === null) return '—'
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} KB`
  return `${n} B`
}

export function formatLatestRelease(result: CcAvailableRelease | null): string {
  if (!result) return 'No release discovered (Common Crawl probe returned no candidates).'
  const lines: string[] = []
  lines.push(`Release: ${result.release}`)
  lines.push(`Vertex:  ${result.vertexUrl}`)
  lines.push(`         ${formatBytesShort(result.vertexBytes)}`)
  lines.push(`Edges:   ${result.edgesUrl}`)
  lines.push(`         ${formatBytesShort(result.edgesBytes)}`)
  if (result.lastModified) lines.push(`Last modified: ${result.lastModified}`)
  return lines.join('\n')
}

export async function backlinksLatestRelease(opts: FormatOptions = {}): Promise<void> {
  const result = await getClient().backlinksLatestRelease()
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  console.log(formatLatestRelease(result))
}

export async function backlinksStatus(opts: FormatOptions = {}): Promise<void> {
  const sync = await getClient().backlinksLatestSync()
  if (isMachineFormat(opts.format)) {
    printJson(sync)
    return
  }
  if (!sync) {
    console.log('No release syncs yet.')
    return
  }
  console.log(formatSync(sync))
}

export async function backlinksSyncs(opts: FormatOptions): Promise<void> {
  const syncs = await getClient().backlinksListSyncs()
  if (opts.format === 'jsonl') return emitJsonl(syncs)
  if (opts.format === 'json') return printJson(syncs)
  console.log(syncs.length ? syncs.map(formatSync).join('\n\n') : 'No release syncs yet.')
}

export async function backlinksHistory(opts: FormatOptions & { project: string; source?: BacklinkSource }): Promise<void> {
  const rows = await getClient().backlinksHistory(opts.project, { source: opts.source })
  if (opts.format === 'jsonl') return emitJsonl(rows.map(row => ({ project: opts.project, ...row })))
  if (opts.format === 'json') return printJson(rows)
  console.log(`Backlink history for ${opts.project} (${opts.source ?? BacklinkSources.commoncrawl})`)
  if (!rows.length) console.log('No stored backlink history.')
  for (const row of rows) {
    console.log(`${row.release}  ${row.totalLinkingDomains} linking domains  ${row.totalHosts} hosts  Top-10 share ${formatPercent(Number(row.top10HostsShare))}  ${row.queriedAt}`)
  }
}

type SummaryOptions = FormatOptions & {
  project: string
  release?: string
  excludeCrawlers?: boolean
  source?: BacklinkSource
}

export async function backlinksSummary(opts: SummaryOptions): Promise<void> {
  const summary = await getClient().backlinksSummary(opts.project, opts)
  if (isMachineFormat(opts.format)) return printJson(summary)
  console.log(formatSummary(opts.project, summary?.source ?? opts.source ?? BacklinkSources.commoncrawl, summary))
}

export async function backlinksList(opts: SummaryOptions & { limit?: number; offset?: number }): Promise<void> {
  const client = getClient()
  const response = await client.backlinksDomains(opts.project, {
    limit: opts.limit ?? 50,
    offset: opts.offset,
    release: opts.release,
    excludeCrawlers: opts.excludeCrawlers,
    source: opts.source,
  })
  if (opts.format === 'json') {
    printJson(response)
    return
  } else if (opts.format === 'jsonl') {
    // Rows are thin (linkingDomain + numHosts + source), so prepend the envelope
    // context they'd otherwise lose — project, plus the release + target domain
    // the summary carries — and spread the row last so its own fields win. When
    // no data exists for the source `rows` is empty, so this emits nothing.
    const release = response.summary?.release ?? null
    const targetDomain = response.summary?.targetDomain ?? null
    emitJsonl(response.rows.map(row => ({ project: opts.project, release, targetDomain, ...row })))
    return
  }
  console.log(formatSummaryAndDomains(opts.project, response, opts.offset ?? 0))
}

function formatSourceAvailability(project: string, res: BacklinkSourcesResponseDto): string {
  const lines: string[] = []
  lines.push(`Project: ${res.projectId}   Target: ${res.targetDomain}`)
  lines.push('')
  lines.push('Source          Connected  Data   Linking domains  Latest window')
  for (const s of res.sources) {
    lines.push(
      `${s.source.padEnd(15)} ${(s.connected ? 'yes' : 'no').padEnd(10)} ${(s.hasData ? 'yes' : 'no').padEnd(6)} ` +
      `${String(s.totalLinkingDomains).padStart(15)}  ${s.latestRelease ?? '—'}`,
    )
  }
  if (!res.anyConnected) {
    lines.push('')
    lines.push('No active backlink source is set up. Run `canonry backlinks sync` to download a')
    lines.push(`Common Crawl release, or \`canonry backlinks extract ${project}\` when one is already synced.`)
  }
  return lines.join('\n')
}

export async function backlinksSources(opts: FormatOptions & {
  project: string
  excludeCrawlers?: boolean
}): Promise<void> {
  const res = await getClient().backlinksSources(opts.project, { excludeCrawlers: opts.excludeCrawlers })
  if (opts.format === 'json') {
    printJson(res)
    return
  } else if (opts.format === 'jsonl') {
    // The agent-facing collection is the per-source availability list; each row
    // self-identifies by `source`, so stamp only the project + target context.
    emitJsonl(res.sources.map((s) => ({ project: opts.project, targetDomain: res.targetDomain, ...s })))
    return
  }
  console.log(formatSourceAvailability(opts.project, res))
}

export async function backlinksReleases(opts: FormatOptions = {}): Promise<void> {
  const rows = await getClient().backlinksCachedReleases()
  if (opts.format === 'json') {
    printJson(rows)
    return
  } else if (opts.format === 'jsonl') {
    // Workspace-level cache, not project-scoped — each release row already
    // self-identifies by `release`, so emit it bare with no context tag.
    emitJsonl(rows)
    return
  }
  console.log(formatCachedReleases(rows))
}

export async function backlinksExtract(opts: FormatOptions & {
  project: string
  release?: string
  wait?: boolean
}): Promise<void> {
  const client = getClient()
  const run = await client.backlinksExtract(opts.project, opts.release)
  const final = opts.wait ? await pollRun(run.id, opts.format) : run
  if (isMachineFormat(opts.format)) {
    printJson(final)
    return
  }
  if (opts.wait) process.stderr.write('\n')
  console.log(`Run ${final.id} (${final.status})${final.error ? ' — ' + formatRunErrorOneLine(final.error) : ''}`)
}

export async function backlinksCachePrune(opts: FormatOptions & {
  release?: string
}): Promise<void> {
  if (!opts.release) {
    throw usageError('Error: --release is required\nUsage: canonry backlinks cache prune --release <id>', {
      message: '--release is required',
      details: { command: 'backlinks.cache.prune', usage: 'canonry backlinks cache prune --release <id>' },
    })
  }
  const result = await getClient().backlinksPruneCache(opts.release)
  if (isMachineFormat(opts.format)) {
    printJson({ pruned: opts.release, ...result })
    return
  }
  console.log(`Pruned cache for ${opts.release}`)
}

export { type BacklinkListResponse, type BacklinkSummaryDto }
