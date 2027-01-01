import type {
  GscGenerativeAiPerformance,
  GoogleApp,
  GscPerformanceDailyDto,
  GscAiPerformanceDto,
  GscAiPerformanceParams,
  GscReportDto,
  GscReportParams,
  GscQueryPagesDto,
  GscAiPagesDto,
  GscSurfacesDto,
  GscQueryTotalsDto,
  GscSubmitSitemapsResponseDto,
  GscUrlInspectionDto,
  IndexingRequestResultDto,
  RunDetailDto,
} from '@canonry/canonry-contracts'
import { GOOGLE_AUTH_URL } from '@canonry/canonry-integration-google'
import { type ApiClient, createApiClient } from '../client.js'
import { batchIncompleteError, failedItemOutcome, itemSentLine, type FailedBatchItem } from '../batch-item-failures.js'
import { CliError, isMachineFormat } from '../cli-error.js'
import { emitJsonl, emitJsonlPage, printJson } from '../cli-output.js'
import { formatPercent, formatSignedPercent, GoogleApps, formatRunErrorOneLine, gscPlatformLabel, GscReportScopes, GscReportTypes, GscRichResultSeverities, type GscRichResultIssue, type GscRichResultSeverity, isGscPlatformProperty, localBlockLabel, RunStatuses, shellQuote } from '@canonry/canonry-contracts'
import {
  dedupeGscSitemapUrls,
  requireGscSitemapUrls,
  resolveDiscoveredGscSitemapUrls,
  sitemapSubmissionIncomplete,
  submitGscSitemapBatches,
} from '../gsc-sitemap-submission.js'

const INDEXING_API_SCOPE_NOTICE =
  "Note: Google's Indexing API officially supports only pages with JobPosting or BroadcastEvent (livestream VideoObject) structured data. " +
  'Other URL types are outside the supported use of that API. ' +
  'For general pages, submit a sitemap and use URL Inspection to monitor status.'

function getClient() {
  return createApiClient()
}

async function waitForRunStatus(
  client: ApiClient,
  runId: string,
  config: {
    timeoutMs: number
    intervalMs: number
    progressLabel: string
    successStatuses: string[]
    timeoutCode: string
    failureCode: string
    timeoutMessage: string
    /** The work, as a failure names it: "GSC sync" gives "GSC sync failed: <the run's own reason>". */
    subject: string
    details?: Record<string, unknown>
  },
): Promise<RunDetailDto> {
  const start = Date.now()
  process.stderr.write(config.progressLabel)

  while (Date.now() - start < config.timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, config.intervalMs))
    const current = await client.getRun(runId)
    process.stderr.write('.')

    if (config.successStatuses.includes(current.status)) {
      process.stderr.write('\n')
      return current
    }

    // Someone can cancel the run from the dashboard while this waits.
    if (current.status === RunStatuses.failed || current.status === RunStatuses.cancelled) {
      process.stderr.write('\n')
      const message = withRunError(`${config.subject} ${current.status}`, current)
      throw new CliError({
        code: config.failureCode,
        message,
        displayMessage: message,
        details: {
          runId,
          status: current.status,
          ...(config.details ?? {}),
        },
      })
    }
  }

  process.stderr.write('\n')
  throw new CliError({
    code: config.timeoutCode,
    message: config.timeoutMessage,
    displayMessage: config.timeoutMessage,
    details: {
      runId,
      ...(config.details ?? {}),
    },
  })
}

/** A sentence about a finished run, with the reason the run stored when it has one. */
function withRunError(sentence: string, run: RunDetailDto): string {
  return run.error ? `${sentence}: ${formatRunErrorOneLine(run.error)}` : `${sentence}.`
}

/** The fields a finished run changes in the answer that queued it, where its times, cause and summary are still null. */
function finishedRunFields(run: RunDetailDto) {
  return {
    status: run.status,
    startedAt: run.startedAt ?? null,
    finishedAt: run.finishedAt ?? null,
    error: run.error ?? null,
    syncSummary: run.syncSummary ?? null,
  }
}

/** Only these can use the sign-in of another project. */
function reusableType(type: string): 'gsc' | 'ga4' {
  if (type === 'gsc' || type === 'ga4') return type
  throw new CliError({ code: 'VALIDATION_ERROR', message: '--type must be gsc or ga4' })
}

function propertySteps(project: string, type: 'gsc' | 'ga4'): string {
  const name = shellQuote(project)
  return type === 'gsc'
    ? `Next: canonry google properties ${name}, then canonry google set-property ${name} <url>`
    : `Next: canonry ga properties ${name}, then canonry ga connect ${name} --property-id <id>`
}

/** Google accounts other websites already use, named by those websites. */
export async function googleSignIns(project: string, opts: { type: string; format?: string }): Promise<void> {
  const type = reusableType(opts.type)
  const { signIns } = await getClient().googleSignIns(project, type)
  if (opts.format === 'json') return printJson({ project, type, signIns })
  if (opts.format === 'jsonl') return emitJsonl(signIns.map(signIn => ({ for: project, type, ...signIn })))
  if (signIns.length === 0) {
    console.log(`No other website here has a Google sign-in to use. Run: canonry google connect ${shellQuote(project)} --type ${type}`)
    return
  }
  console.log(`Google accounts "${project}" can use:\n`)
  for (const signIn of signIns) {
    console.log(`  ${signIn.websites.join(', ')}`)
    console.log(`    canonry google connect ${shellQuote(project)} --type ${type} --from-project ${shellQuote(signIn.project)}`)
  }
}

export async function googleConnect(project: string, opts: { type: string; fromProject?: string; publicUrl?: string; format?: string }): Promise<void> {
  const client = getClient()
  if (opts.fromProject !== undefined) {
    if (opts.publicUrl !== undefined) throw new CliError({ code: 'VALIDATION_ERROR', message: 'Use --from-project or --public-url, not both' })
    const type = reusableType(opts.type)
    const connection = await client.googleReuseSignIn(project, type, opts.fromProject)
    if (isMachineFormat(opts.format)) return printJson({ project, type, fromProject: opts.fromProject, connection })
    console.log(`"${project}" now uses the Google account of "${opts.fromProject}".`)
    console.log(connection.propertyId ? `Property: ${connection.propertyId}` : propertySteps(project, type))
    return
  }
  const { authUrl, redirectUri } = await client.googleConnect(project, {
    type: opts.type,
    publicUrl: opts.publicUrl,
  })

  if (isMachineFormat(opts.format)) {
    printJson({
      project,
      type: opts.type,
      authUrl,
      redirectUri: redirectUri ?? null,
    })
    return
  }

  console.log(`\nOpen this URL in your browser to authorize Google ${opts.type.toUpperCase()} access:\n`)
  console.log(`  ${authUrl}\n`)

  if (redirectUri) {
    console.log(`Redirect URI: ${redirectUri}`)
    // Your own app sends the browser straight to Google. Canonry's app goes through its sign-in service first.
    console.log(new URL(authUrl).origin === new URL(GOOGLE_AUTH_URL).origin
      ? '(Ensure this URI is listed in your Google Cloud Console OAuth client\'s authorized redirect URIs)\n'
      : '(Canonry\'s own Google app, read-only. There is nothing to set up in Google Cloud.)\n')
  }

  console.log(await openInBrowser(authUrl)
    ? '(Browser opened automatically)'
    : '(Could not open browser automatically — please copy the URL above)')
}

/** Starts the system's browser opener. False when this computer has none, as on most servers. */
async function openInBrowser(authUrl: string): Promise<boolean> {
  try {
    const { spawn } = await import('node:child_process')
    const platform = process.platform
    const [cmd, ...extraArgs] = platform === 'darwin'
      ? ['open', authUrl]
      : platform === 'win32'
        ? ['cmd', '/c', 'start', '', authUrl]
        : ['xdg-open', authUrl]
    const opener = spawn(cmd!, [...extraArgs], { detached: true, stdio: 'ignore' })
    // A missing opener is reported as an event, not thrown.
    return await new Promise<boolean>(resolve => {
      opener.once('error', () => resolve(false))
      opener.once('spawn', () => {
        opener.unref()
        resolve(true)
      })
    })
  } catch {
    return false
  }
}

export async function googleDisconnect(project: string, opts: { type: string; confirmShared?: string; format?: string }): Promise<void> {
  const client = getClient()
  await client.googleDisconnect(project, opts.type, opts.confirmShared)

  if (isMachineFormat(opts.format)) {
    printJson({ project, type: opts.type, disconnected: true })
    return
  }

  console.log(opts.confirmShared
    ? 'Disconnected Google Business Profile and cleared locations, reviews and metrics for all approved projects.'
    : `Disconnected Google ${opts.type.toUpperCase()} from project "${project}".`)
}

export async function googleStatus(project: string, format?: string): Promise<void> {
  const client = getClient()
  const connections = await client.googleConnections(project) as Array<{
    connectionType: string
    propertyId?: string | null
    googleApp?: GoogleApp
    scopes: string[]
    createdAt: string
    updatedAt: string
  }>

  if (format === 'json') {
    printJson({ connections })
    return
  } else if (format === 'jsonl') {
    emitJsonl(connections.map((conn) => ({ project, ...conn })))
    return
  }

  if (connections.length === 0) {
    console.log(`No Google connections for project "${project}".`)
    console.log('Run "canonry google connect <project> --type gsc" to connect.')
    return
  }

  console.log(`Google connections for "${project}":\n`)
  for (const conn of connections) {
    const type = conn.connectionType.toUpperCase()
    const property = conn.propertyId ?? '(not set)'
    console.log(`  ${type}`)
    console.log(`    Property:   ${property}`)
    if (conn.googleApp === GoogleApps.canonry) console.log('    Sign-in:    built in, read-only')
    console.log(`    Connected:  ${conn.createdAt}`)
    console.log(`    Updated:    ${conn.updatedAt}`)
    console.log()
  }
}

export async function googleProperties(project: string, format?: string): Promise<void> {
  const client = getClient()
  const { sites } = await client.googleProperties(project)

  if (format === 'json') {
    printJson({ sites })
    return
  } else if (format === 'jsonl') {
    emitJsonl(sites.map((site) => ({ project, ...site })))
    return
  }

  if (sites.length === 0) {
    console.log('No verified sites found for this Google account.')
    return
  }

  console.log('Available GSC properties:\n')
  const urlWidth = Math.max(10, ...sites.map((s) => s.siteUrl.length))
  console.log(`  ${'SITE URL'.padEnd(urlWidth)}  PERMISSION`)
  console.log(`  ${'─'.repeat(urlWidth)}  ${'─'.repeat(12)}`)
  for (const site of sites) {
    const profile = site.platformProperty
    const label = profile ? `  ${[gscPlatformLabel(profile.platform), profile.handle].filter(Boolean).join(' ')}` : ''
    console.log(`  ${site.siteUrl.padEnd(urlWidth)}  ${site.permissionLevel}${label}`)
  }
  console.log('\nUse "canonry google set-property <project> <siteUrl>" to select a website.')
  if (sites.some(site => isGscPlatformProperty(site.siteUrl))) {
    console.log('Use "canonry google report <project> --site-url <siteUrl> --start <date> --end <date>" for a platform.')
  }
}

export async function googleReport(project: string, params: GscReportParams, format?: string): Promise<void> {
  const data = await getClient().gscReport(project, params)
  if (format === 'json') return printJson(data)
  const { rows, ...report } = data
  if (format === 'jsonl') return emitJsonlPage({ kind: 'gsc-report', project, ...report }, rows)

  printGscReport(data)
  if (rows.length === 0) console.log(`Google returned no rows at offset ${report.offset}.`)
}

export async function googleAiPerformance(project: string, params: GscAiPerformanceParams, format?: string): Promise<void> {
  const data = await getClient().gscAiPerformance(project, params)
  if (format === 'json') return printJson(data)
  const { rows, ...report } = data
  if (format === 'jsonl') return emitJsonlPage({ kind: 'gsc-ai-performance', project, ...report }, rows)

  if (!report.saved) {
    console.log(`No sync has read this report yet. Run "canonry google sync ${shellQuote(project)} --wait".`)
    return
  }
  if (!report.startDate) {
    console.log(`Nothing was read for these dates. The report has ${report.saved.startDate} to ${report.saved.endDate}.`)
    return
  }
  printGscReport(data)
  if (rows.length === 0) console.log(`No rows at offset ${report.offset}.`)
  else if (report.rowsFrom && report.rowsFrom > report.startDate) console.log(`These rows start on ${report.rowsFrom}, the first day with saved queries.`)
}

/** Totals, shares and one page of rows, for the live report and the saved one. */
function printGscReport({ rows, dashboard, ...report }: GscReportDto | GscAiPerformanceDto): void {
  const scope = report.scope === GscReportScopes.generativeAi ? 'Generative AI' : 'Overall (includes generative AI)'
  console.log(`${[scope, report.type, report.siteUrl].filter(Boolean).join(' · ')} · ${report.startDate} to ${report.endDate} (Pacific)`)
  if (dashboard) {
    const { totals, overall, clickShare, impressionShare } = dashboard
    const summarize = (value: typeof totals) => value
      ? `${value.clicks.toLocaleString()} clicks · ${value.impressions.toLocaleString()} impressions · ${formatPercent(value.ctr, 'fraction')} CTR`
      : 'Unavailable'
    const position = totals?.position == null ? '' : ` · ${totals.position.toFixed(1)} average position`
    console.log(`Period total · ${summarize(totals)}${position}`)
    if (report.scope === GscReportScopes.generativeAi) {
      console.log(`Overall · ${summarize(overall)}`)
      console.log(`AI share of overall · Clicks ${formatPercent(clickShare, 'fraction')} · Impressions ${formatPercent(impressionShare, 'fraction')}`)
    }
  }
  if (rows.length === 0) return
  const position = rows.some(row => row.position !== null)
  console.log(`    CLICKS  IMPRESSIONS       CTR${position ? '  POSITION' : ''}  ${report.dimension.toUpperCase()}`)
  for (const row of rows) {
    const rank = position ? (row.position?.toFixed(1) ?? '—').padStart(10) : ''
    console.log(`${row.clicks.toLocaleString().padStart(10)}${row.impressions.toLocaleString().padStart(13)}${formatPercent(row.ctr, 'fraction').padStart(10)}${rank}  ${row.key ?? 'Total'}`)
  }
  if (report.nextOffset !== null) console.log(`Next page: --offset ${report.nextOffset}`)
}

export async function googleSetProperty(project: string, propertyUrl: string, format?: string): Promise<void> {
  const client = getClient()
  await client.googleSetProperty(project, 'gsc', propertyUrl)

  if (isMachineFormat(format)) {
    printJson({ project, type: 'gsc', propertyUrl })
    return
  }

  console.log(`GSC property set to "${propertyUrl}" for project "${project}".`)
}

export async function googleSync(project: string, opts: {
  type?: string
  days?: number
  full?: boolean
  wait?: boolean
  format?: string
}): Promise<void> {
  const client = getClient()
  const run = await client.gscSync(project, { days: opts.days, full: opts.full }) as {
    id: string
    status: string
    kind: string
  }

  if (!opts.wait && isMachineFormat(opts.format)) {
    printJson(run)
    return
  }

  if (!isMachineFormat(opts.format)) {
    console.log(`GSC sync started (run ${run.id})`)
  }

  if (opts.wait) {
    const current = await waitForRunStatus(client, run.id, {
      timeoutMs: 10 * 60 * 1000,
      intervalMs: 2000,
      progressLabel: 'Waiting for sync to complete',
      successStatuses: ['completed'],
      timeoutCode: 'GOOGLE_SYNC_TIMEOUT',
      failureCode: 'GOOGLE_SYNC_FAILED',
      timeoutMessage: 'Timed out waiting for GSC sync to complete.',
      subject: 'GSC sync',
      details: { project },
    })

    if (isMachineFormat(opts.format)) {
      printJson({ ...run, ...finishedRunFields(current) })
      return
    }

    console.log('GSC sync completed successfully.')
  }
}

/** A period of `days` days against the one before it, in words. */
function changeText(ratio: number | null, prior: number | null, trailing: number | null, days: number): string {
  const period = `last ${days} day${days === 1 ? '' : 's'}`
  if (ratio === null) {
    if (prior !== null && trailing !== null && prior <= 0 && trailing > 0) return `new in ${period}`
    if (prior === null || prior <= 0) return 'no prior period to compare'
    if (trailing === null) return `no value in ${period}`
    return 'comparison unavailable'
  }
  return ratio === 0 ? 'no change' : `${ratio > 0 ? '+' : '-'}${formatPercent(Math.abs(ratio))}`
}

/** Google's generative AI features on their own, with their change against the period before. */
function printGenerativeAi({ window, totals, periodComparison }: GscGenerativeAiPerformance): void {
  console.log(`\nIn Google AI features, part of the figures above (${window.startDate} to ${window.endDate}):`)
  for (const [label, key] of [['Clicks', 'clicks'], ['Impressions', 'impressions']] as const) {
    let change = ''
    if (periodComparison) {
      const { days, prior, trailing, change: ratios } = periodComparison
      // None in either period needs no word.
      if (prior[key] || trailing[key]) change = `  ${changeText(ratios[key], prior[key], trailing[key], days)}${ratios[key] === null ? '' : ` vs prior ${days}d`}`
    }
    console.log(`  ${`${label}:`.padEnd(13)}${totals[key].toLocaleString()}${change}`)
  }
}

export async function googlePerformanceDaily(project: string, opts: {
  window?: string
  startDate?: string
  endDate?: string
  format?: string
}): Promise<void> {
  const client = getClient()
  const params: Record<string, string> = {}
  if (opts.window) params.window = opts.window
  if (opts.startDate) params.startDate = opts.startDate
  if (opts.endDate) params.endDate = opts.endDate

  const data = await client.gscPerformanceDaily(project, Object.keys(params).length > 0 ? params : undefined)

  if (opts.format === 'json') {
    printJson(data)
    return
  } else if (opts.format === 'jsonl') {
    // Carry the envelope's window onto every record — a bare daily row cannot
    // say which period it belongs to or how fresh that period is.
    const aiByDate = new Map(data.generativeAi?.daily.map(({ date, ...counts }) => [date, counts]))
    emitJsonl(data.daily.map((row) => ({ project, window: data.window, ...row, generativeAi: aiByDate.get(row.date) ?? null })))
    return
  }

  if (data.daily.length === 0) {
    console.log(`No GSC data found in this window. Run "canonry google sync ${shellQuote(project)}" first.`)
    return
  }

  const { clicks, impressions, ctr, position, days } = data.totals
  // Optional at RUNTIME even though the DTO requires it: a server older than
  // this field omits it, and a new CLI against an older server must degrade to
  // no range label rather than crash. The web guards the same skew.
  const win = data.window as GscPerformanceDailyDto['window'] | undefined
  const range = win?.startDate && win.endDate ? ` ${win.startDate} to ${win.endDate}` : ''
  console.log(`GSC daily summary (${days} day${days === 1 ? '' : 's'}${range}):\n`)
  // The window stops short of today by design. Say what it covers, or a short
  // window reads as a sudden drop in coverage.
  // Freshness describes the PROJECT's latest data, not the requested range, so
  // it may only be printed beside a range that actually ends there. Against an
  // explicit historical range it read as `2026-01-31 (2 days ago)`.
  const endsAtFrontier = win?.endDate !== undefined && win.endDate === win.latestDataDate
  if (endsAtFrontier && (win.daysSinceLatestData ?? 0) > 0) {
    console.log(`  Search Console data through ${win.endDate} (${win.daysSinceLatestData} day${win.daysSinceLatestData === 1 ? '' : 's'} ago).`)
    console.log()
  } else if (win?.latestDataDate && win.endDate !== win.latestDataDate) {
    console.log(`  Showing a fixed range. Latest Search Console data is ${win.latestDataDate}.`)
    console.log()
  }
  console.log(`  Clicks:      ${clicks.toLocaleString()}`)
  console.log(`  Impressions: ${impressions.toLocaleString()}`)
  console.log(`  CTR:         ${formatPercent(ctr)}`)
  console.log(`  Position:    ${position == null ? '—' : position.toFixed(1)}`)
  if (data.generativeAi) printGenerativeAi(data.generativeAi)

  // The same fit the dashboard chart draws, so the two surfaces can never
  // disagree about which way a metric is going.
  // Optional at RUNTIME for the same reason as `window`: a server older than
  // the field omits it, and the CLI degrades to no trend block rather than
  // crashing.
  const fits = data.trends
  const trendLines: string[] = []
  for (const [label, trend, fmt] of [
    ['Clicks', fits?.clicks, (v: number) => v.toFixed(2)],
    ['Impressions', fits?.impressions, (v: number) => v.toFixed(2)],
    ['CTR', fits?.ctr, (v: number) => `${(v * 100).toFixed(3)}pp`],
    ['Position', fits?.position, (v: number) => v.toFixed(3)],
  ] as const) {
    if (!trend) continue
    // Position improves as it falls, so "up" is the wrong word for a rising rank.
    const better = label === 'Position' ? trend.slope < 0 : trend.slope > 0
    const direction = trend.slope === 0 ? 'flat' : better ? 'improving' : 'declining'
    trendLines.push(
      `  ${`${label}:`.padEnd(13)}${fmt(trend.slope).padStart(10)}/day  ${direction} (r²=${trend.r2.toFixed(2)})`,
    )
  }
  if (trendLines.length > 0) {
    console.log(`\nTrend (least-squares fit over ${days} day${days === 1 ? '' : 's'}):`)
    for (const line of trendLines) console.log(line)
  }

  // The percentages the dashboard tiles show. Printed here so the two surfaces
  // cannot disagree about how much a metric moved — the fit above says which
  // WAY it is going, this says by how much, and only this one has a baseline
  // the property actually recorded.
  //
  // Optional at RUNTIME for the same reason as `window`, and null when the
  // range is too short to split into two periods.
  const cmp = data.periodComparison
  if (cmp && !cmp.comparable) {
    // Any dimensioned fallback is invalid for property totals, even when both
    // halves happen to use it.
    console.log(
      `\nNo period comparison: period comparison needs property-level daily data.`
      + ` Sync again, or pick a range covered by property totals.`,
    )
  } else if (cmp) {
    const pct = (
      ratio: number | null,
      prior: number | null,
      trailing: number | null,
      inverted: boolean,
    ): string => {
      const text = changeText(ratio, prior, trailing, cmp.days)
      if (ratio === null || ratio === 0) return text
      const better = inverted ? ratio < 0 : ratio > 0
      return `${text}  ${better ? 'better' : 'worse'}`
    }
    console.log(
      `\nLast ${cmp.days} day${cmp.days === 1 ? '' : 's'} (${cmp.trailing.startDate} to ${cmp.trailing.endDate})`
      + ` vs prior ${cmp.days} (${cmp.prior.startDate} to ${cmp.prior.endDate}):`,
    )
    // Under `split-window` the two periods came out of the selected window
    // itself, so the length above is HALF the window that was asked for. The
    // dates already say so, but only to a reader who subtracts them; say it.
    //
    // Absent `basis` is a server older than the field. Every such server split
    // the window, but it did not claim that, so neither does this.
    if (cmp.basis === 'split-window') {
      console.log(
        `  (no equal-length period with synced data before this window, so it was split in two)`,
      )
    }
    for (const [label, ratio, prior, trailing, inverted] of [
      ['Clicks', cmp.change.clicks, cmp.prior.clicks, cmp.trailing.clicks, false],
      ['Impressions', cmp.change.impressions, cmp.prior.impressions, cmp.trailing.impressions, false],
      ['CTR', cmp.change.ctr, cmp.prior.ctr, cmp.trailing.ctr, false],
      ['Position', cmp.change.position, cmp.prior.position, cmp.trailing.position, true],
    ] as const) {
      console.log(`  ${`${label}:`.padEnd(13)}${pct(ratio, prior, trailing, inverted)}`)
    }
  }

  console.log()
  console.log(`  ${'DATE'.padEnd(12)}${'CLICKS'.padStart(10)}${'IMPR'.padStart(12)}${'CTR'.padStart(10)}${'POS'.padStart(9)}`)
  console.log(`  ${'─'.repeat(12)}${'─'.repeat(10)}${'─'.repeat(12)}${'─'.repeat(10)}${'─'.repeat(9)}`)
  for (const row of data.daily) {
    console.log(
      `  ${row.date.padEnd(12)}${row.clicks.toLocaleString().padStart(10)}${row.impressions.toLocaleString().padStart(12)}${formatPercent(row.ctr).padStart(10)}${(row.position == null ? '—' : row.position.toFixed(1)).padStart(9)}`,
    )
  }
}

export async function googleTopPages(project: string, opts: {
  window?: string
  startDate?: string
  endDate?: string
  limit?: number
  format?: string
}): Promise<void> {
  const client = getClient()
  const params: Record<string, string> = {}
  if (opts.window) params.window = opts.window
  if (opts.startDate) params.startDate = opts.startDate
  if (opts.endDate) params.endDate = opts.endDate
  if (opts.limit) params.limit = String(opts.limit)

  const data = await client.gscTopPages(project, Object.keys(params).length > 0 ? params : undefined)

  if (opts.format === 'json') {
    printJson(data)
    return
  } else if (opts.format === 'jsonl') {
    emitJsonl(data.rows.map((row) => ({ project, ...row })))
    return
  }

  if (data.rows.length === 0) {
    console.log(`No GSC page data found in this window. Run "canonry google sync ${shellQuote(project)}" first.`)
    return
  }

  console.log(`Top pages by clicks (${data.rows.length} page${data.rows.length === 1 ? '' : 's'}):\n`)
  const pageWidth = Math.min(60, Math.max(20, ...data.rows.map((row) => row.page.length)))
  console.log(`  ${'PAGE'.padEnd(pageWidth)}${'CLICKS'.padStart(10)}${'IMPR'.padStart(12)}${'CTR'.padStart(10)}`)
  console.log(`  ${'─'.repeat(pageWidth)}${'─'.repeat(10)}${'─'.repeat(12)}${'─'.repeat(10)}`)
  for (const row of data.rows) {
    const page = row.page.length > pageWidth ? row.page.slice(0, pageWidth - 3) + '...' : row.page
    console.log(
      `  ${page.padEnd(pageWidth)}${row.clicks.toLocaleString().padStart(10)}${row.impressions.toLocaleString().padStart(12)}${formatPercent(row.ctr).padStart(10)}`,
    )
  }

  console.log()
  if (data.totals) {
    const { clicks, impressions, ctr, days } = data.totals
    console.log(`Property total (${days} day${days === 1 ? '' : 's'}, source: ${data.totalsSource}):`)
    console.log(`  Clicks:      ${clicks.toLocaleString()}`)
    console.log(`  Impressions: ${impressions.toLocaleString()}`)
    console.log(`  CTR:         ${formatPercent(ctr)}`)
    console.log()
    console.log('  The page rows above are a ranking. They do not add up to this total:')
    console.log('  Google withholds rare queries and repeats an impression per page.')
  } else {
    console.log('Property total: not available for this window.')
    console.log(`  Adding up the page rows would not give it. Run "canonry google sync ${shellQuote(project)}" to fetch it.`)
  }
}

/** With nothing stored, either no sync has asked Google or Google gave it nothing. */
const syncFirst = (project: string) => `Run "canonry google sync ${shellQuote(project)}" first. If it has run, Google has not given these figures yet.`

export async function googleAiPages(project: string, opts: { params: Record<string, string>; format?: string }): Promise<void> {
  const data: GscAiPagesDto = await getClient().gscAiPages(project, opts.params)
  if (opts.format === 'json') {
    printJson(data)
    return
  } else if (opts.format === 'jsonl') {
    emitJsonl(data.rows.map(row => ({ project, type: data.type, month: data.month?.month, ...row })))
    return
  }
  if (!data.month) {
    console.log(data.months.length > 0
      ? `That month has not been read. Stored months: ${data.months.join(', ')}.`
      : `No Google AI pages stored yet. ${syncFirst(project)}`)
    return
  }
  const { month, previousMonth } = data
  console.log(`Google AI impressions per page, ${month.from} to ${month.through}${previousMonth ? `, beside ${previousMonth.from} to ${previousMonth.through}` : ''}:`)
  if (data.rows.length === 0) {
    console.log('  No page had AI impressions.')
    return
  }
  console.log(`  ${'IMPR'.padStart(8)}${'BEFORE'.padStart(8)}${'CHANGE'.padStart(9)}  PAGE`)
  for (const row of data.rows) {
    const change = row.impressionsPerDayChange === null ? '—' : formatSignedPercent(row.impressionsPerDayChange)
    console.log(`  ${row.impressions.toLocaleString().padStart(8)}${(row.previousImpressions?.toLocaleString() ?? '—').padStart(8)}${change.padStart(9)}  ${row.page}`)
  }
  if (data.total > data.rows.length) console.log(`Showing ${data.rows.length} of ${data.total} pages.`)
  console.log('CHANGE compares impressions per day with the month before.')
}

const SURFACE_NAMES: Record<GscSurfacesDto['surfaces'][number]['type'], string> = {
  web: 'Web', webMultimodal: 'Multimodal search', discover: 'Discover', googleNews: 'Google News', news: 'News tab', image: 'Images', video: 'Videos',
}

function surfaceName({ scope, type }: Pick<GscSurfacesDto['surfaces'][number], 'scope' | 'type'>): string {
  if (scope === GscReportScopes.overall) return SURFACE_NAMES[type]
  return type === GscReportTypes.web ? 'AI Overviews and AI Mode' : `AI in ${SURFACE_NAMES[type]}`
}

export async function googleSurfaces(project: string, opts: {
  startDate?: string
  endDate?: string
  daily?: boolean
  format?: string
}): Promise<void> {
  const params: Record<string, string> = {}
  if (opts.startDate) params.startDate = opts.startDate
  if (opts.endDate) params.endDate = opts.endDate
  const data: GscSurfacesDto = await getClient().gscSurfaces(project, Object.keys(params).length > 0 ? params : undefined)

  if (opts.format === 'json') {
    printJson(data)
    return
  } else if (opts.format === 'jsonl') {
    emitJsonl(data.surfaces.flatMap(({ scope, type, coverage, months, daily }) => (opts.daily ? daily : months).map(row => ({ project, scope, type, coverage, ...row }))))
    return
  }

  if (data.surfaces.every(surface => surface.coverage === null)) {
    console.log(`No impressions stored yet. ${syncFirst(project)}`)
    return
  }
  for (const { scope, type, coverage, totals, months, daily } of data.surfaces) {
    const name = surfaceName({ scope, type })
    if (!coverage) {
      console.log(`${name}: not read from Google yet.\n`)
      continue
    }
    console.log(`${name} (read ${coverage.from} to ${coverage.through}):`)
    if (!totals) {
      console.log('  No day in these dates has been read.\n')
      continue
    }
    if (totals.impressions === 0) {
      console.log('  No impressions in these dates.\n')
      continue
    }
    if (opts.daily) {
      console.log(`  ${'DATE'.padEnd(12)}${'IMPR'.padStart(10)}${'CLICKS'.padStart(8)}`)
      for (const day of daily) console.log(`  ${day.date.padEnd(12)}${day.impressions.toLocaleString().padStart(10)}${day.clicks.toLocaleString().padStart(8)}`)
    } else {
      console.log(`  ${'MONTH'.padEnd(9)}${'IMPR'.padStart(10)}${'CLICKS'.padStart(8)}${'IMPR/DAY'.padStart(10)}${'CHANGE'.padStart(9)}`)
      for (const row of months) {
        const change = row.impressionsPerDayChange
        const changeText = change === null ? '—' : formatSignedPercent(change)
        const partial = row.complete ? '' : `  ${row.daysCovered} of ${row.daysInMonth} days`
        console.log(`  ${row.month.padEnd(9)}${row.impressions.toLocaleString().padStart(10)}${row.clicks.toLocaleString().padStart(8)}${row.impressionsPerDay.toFixed(1).padStart(10)}${changeText.padStart(9)}${partial}`)
      }
    }
    console.log()
  }
  if (!opts.daily) console.log('CHANGE compares impressions per day with the month before.')
}

export async function googleQueryTotals(project: string, opts: {
  window?: string
  startDate?: string
  endDate?: string
  limit?: number
  offset?: number
  format?: string
}): Promise<void> {
  const client = getClient()
  const params: Record<string, string> = {}
  if (opts.startDate) params.startDate = opts.startDate
  if (opts.endDate) params.endDate = opts.endDate
  if (opts.window) params.window = opts.window
  if (opts.limit !== undefined) params.limit = String(opts.limit)
  if (opts.offset !== undefined) params.offset = String(opts.offset)

  const data: GscQueryTotalsDto = await client.gscQueryTotals(project, Object.keys(params).length > 0 ? params : undefined)
  const { rows, totalMatching, truncated, window } = data

  if (opts.format === 'json') {
    printJson(data)
    return
  } else if (opts.format === 'jsonl') {
    emitJsonl(rows.map((row) => ({ project, window, ...row })))
    return
  }

  if (rows.length === 0) {
    // Queries exist, this page just starts past the end of them. The fix is a
    // smaller offset, not a sync.
    if (totalMatching > 0) {
      console.log(
        `Offset ${opts.offset ?? 0} is past the end of the result set (${totalMatching.toLocaleString()} queries). Lower --offset to page through them.`,
      )
      return
    }
    console.log(`No GSC query data found in this window. Run "canonry google sync ${shellQuote(project)}" first.`)
    return
  }

  const range = `${window.startDate ?? 'earliest'} to ${window.endDate ?? 'latest'}`
  console.log(`GSC query totals (${rows.length.toLocaleString()} of ${totalMatching.toLocaleString()} queries, ${range}):\n`)
  const showSource = rows.some((row) => row.source !== 'google')
  console.log(
    `  ${'QUERY'.padEnd(40)}${'CLICKS'.padStart(8)}${'IMPR'.padStart(10)}${'CTR'.padStart(8)}${'POS'.padStart(7)}${'DAYS'.padStart(6)}${showSource ? '  SOURCE' : ''}`,
  )
  console.log(`  ${'─'.repeat(40)}${'─'.repeat(8)}${'─'.repeat(10)}${'─'.repeat(8)}${'─'.repeat(7)}${'─'.repeat(6)}${showSource ? `  ${'─'.repeat(11)}` : ''}`)
  for (const row of rows.slice(0, 50)) {
    const query = row.query.length > 38 ? row.query.slice(0, 35) + '...' : row.query
    console.log(
      `  ${query.padEnd(40)}${row.clicks.toLocaleString().padStart(8)}${row.impressions.toLocaleString().padStart(10)}${formatPercent(row.ctr).padStart(8)}${row.position.toFixed(1).padStart(7)}${String(row.days).padStart(6)}${showSource ? `  ${row.source}` : ''}`,
    )
  }
  if (rows.length > 50) {
    console.log(`\n  ... and ${rows.length - 50} more rows on this page (use --format json for full output)`)
  }
  if (truncated) {
    const nextOffset = (opts.offset ?? 0) + rows.length
    console.log(`\n  This is one page. Use --offset ${nextOffset} (with the same --limit) to read the next.`)
  }
  console.log()
  if (showSource) {
    console.log('  Rows marked page-summed or mixed use the legacy page table for some days. Their impressions')
    console.log('  over-count, because one search showing several of your pages was stored once per page.')
    console.log(`  Run "canonry google sync ${shellQuote(project)}" over the window to replace them with Google's per-query totals.`)
  }
  console.log('  These are the queries Google names. Google leaves rare queries out, so the rows do not add up')
  console.log(`  to the property total. Use "canonry google performance-daily ${shellQuote(project)}" for that.`)
}

export async function googleQueryPages(project: string, opts: {
  window?: string
  startDate?: string
  endDate?: string
  keyword?: string
  page?: string
  position?: string
  limit?: number
  offset?: number
  format?: string
}): Promise<void> {
  const params: Record<string, string> = {}
  if (opts.startDate) params.startDate = opts.startDate
  if (opts.endDate) params.endDate = opts.endDate
  if (opts.window) params.window = opts.window
  if (opts.keyword) params.query = opts.keyword
  if (opts.page) params.page = opts.page
  if (opts.position) params.position = opts.position
  if (opts.limit !== undefined) params.limit = String(opts.limit)
  if (opts.offset !== undefined) params.offset = String(opts.offset)

  const data: GscQueryPagesDto = await getClient().gscQueryPages(project, params)
  const { rows, totalMatching, truncated, window } = data
  if (opts.format === 'json') {
    printJson(data)
    return
  } else if (opts.format === 'jsonl') {
    emitJsonl(rows.map((row) => ({ project, window, ...row })))
    return
  }

  if (rows.length === 0) {
    console.log(totalMatching > 0
      ? `Offset ${opts.offset ?? 0} is past the end of the result set (${totalMatching.toLocaleString()} rows). Lower --offset to page through them.`
      : 'No query and page matches in this window.')
    return
  }
  console.log(`GSC queries and pages (${rows.length.toLocaleString()} of ${totalMatching.toLocaleString()}, ${window.startDate ?? 'earliest'} to ${window.endDate ?? 'latest'}):\n`)
  console.log(`  ${'CLICKS'.padStart(8)}${'IMPR'.padStart(10)}${'CTR'.padStart(8)}${'POS'.padStart(7)}  QUERY / PAGE`)
  for (const row of rows.slice(0, 50)) {
    console.log(`  ${row.clicks.toLocaleString().padStart(8)}${row.impressions.toLocaleString().padStart(10)}${formatPercent(row.ctr).padStart(8)}${row.position.toFixed(1).padStart(7)}  ${row.query}\n${' '.repeat(37)}${row.page}`)
  }
  if (rows.length > 50) console.log(`\n  ... and ${rows.length - 50} more rows on this page (use --format json for full output)`)
  if (truncated) console.log(`\n  This is one page. Use --offset ${(opts.offset ?? 0) + rows.length} (with the same --limit) to read the next.`)
  console.log(`\n  A search that showed two of your pages is in both rows. Use "canonry google query-totals ${shellQuote(project)}" for a query's total.`)
}

export async function googlePerformance(project: string, opts: {
  window?: string
  days?: number
  startDate?: string
  endDate?: string
  keyword?: string
  page?: string
  limit?: number
  offset?: number
  orderBy?: string
  format?: string
}): Promise<void> {
  const client = getClient()
  const params: Record<string, string> = {}
  // Resolve the inclusive span on the server in Google's Pacific calendar.
  if (opts.startDate) params.startDate = opts.startDate
  else if (opts.days !== undefined) params.days = String(opts.days)
  if (opts.endDate) params.endDate = opts.endDate
  if (opts.window) params.window = opts.window
  if (opts.keyword) params.query = opts.keyword
  if (opts.page) params.page = opts.page
  if (opts.limit !== undefined) params.limit = String(opts.limit)
  if (opts.offset !== undefined) params.offset = String(opts.offset)
  if (opts.orderBy) params.orderBy = opts.orderBy

  const data = await client.gscPerformance(project, Object.keys(params).length > 0 ? params : undefined)
  const { rows, totalMatching, truncated, latestAvailableDate } = data

  if (opts.format === 'json') {
    printJson(data)
    return
  } else if (opts.format === 'jsonl') {
    emitJsonl(rows.map((row) => ({ project, ...row })))
    return
  }

  if (rows.length === 0) {
    const requestedEnd = params.endDate
    // Rows exist, this page just starts past the end of them. Neither the lag
    // message nor the sync message applies: the fix is a smaller offset.
    if (totalMatching > 0 && opts.offset !== undefined && opts.offset >= totalMatching) {
      console.log(
        `Offset ${opts.offset} is past the end of the result set (${totalMatching.toLocaleString()} matching rows). Lower --offset to page through them.`,
      )
      return
    }
    // The data exists, the window just sits past what GSC has reported. Saying
    // "run sync" here sends the operator to a command that cannot help.
    if (latestAvailableDate && requestedEnd && requestedEnd > latestAvailableDate) {
      console.log(
        `No GSC data through ${requestedEnd}. GSC reporting lag: the latest date this project holds is ${latestAvailableDate}. Syncing again will not backfill dates Google has not reported yet.`,
      )
      return
    }
    console.log(`No GSC data found. Run "canonry google sync ${shellQuote(project)}" first.`)
    return
  }

  console.log(`GSC performance data (${rows.length} of ${totalMatching.toLocaleString()} matching rows):\n`)
  console.log(`  ${'DATE'.padEnd(12)}${'QUERY'.padEnd(30)}${'CLICKS'.padEnd(8)}${'IMPR'.padEnd(8)}${'CTR'.padEnd(8)}${'POS'.padEnd(6)}`)
  console.log(`  ${'─'.repeat(12)}${'─'.repeat(30)}${'─'.repeat(8)}${'─'.repeat(8)}${'─'.repeat(8)}${'─'.repeat(6)}`)
  for (const row of rows.slice(0, 50)) {
    const query = row.query.length > 28 ? row.query.slice(0, 25) + '...' : row.query
    console.log(
      `  ${row.date.padEnd(12)}${query.padEnd(30)}${String(row.clicks).padEnd(8)}${String(row.impressions).padEnd(8)}${formatPercent(row.ctr).padStart(6)}  ${row.position.toFixed(1).padStart(5)}`,
    )
  }
  if (rows.length > 50) {
    console.log(`\n  ... and ${rows.length - 50} more rows on this page (use --format json for full output)`)
  }
  if (truncated) {
    console.log('\n  This is one page. Use --limit / --offset to page through the rest, --order-by to change the ranking.')
  }
  if (latestAvailableDate) {
    console.log(`  Latest date held for this project: ${latestAvailableDate}`)
  }
}

function richResultSeverityLabel(severity: GscRichResultSeverity | null): string {
  return severity === GscRichResultSeverities.ERROR ? 'Error' : severity === GscRichResultSeverities.WARNING ? 'Warning' : 'Problem'
}

export async function googleRichResultIssues(project: string, format?: string): Promise<void> {
  const result = await getClient().gscRichResultIssues(project)
  if (format === 'jsonl') {
    // With no problems there are no rows, so the header says whether the pages were checked or unknown.
    const { issues, ...context } = result
    emitJsonlPage({ kind: 'gsc-rich-result-issues', project, ...context }, issues)
    return
  }
  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  const { pagesChecked, pagesUnknown, issues } = result
  if (pagesChecked === 0 && issues.length === 0) {
    console.log(pagesUnknown > 0
      ? `Not known yet for ${pagesUnknown} inspected pages. Run "canonry google inspect-sitemap ${shellQuote(project)}" to check them.`
      : `No URL inspections found. Run "canonry google inspect-sitemap ${shellQuote(project)}" first.`)
    return
  }
  const unknown = pagesUnknown > 0 ? `, not known for ${pagesUnknown}` : ''
  console.log(`${issues.length === 0 ? 'No rich result problems' : `Rich result problems (${issues.length})`}: ${pagesChecked} pages checked${unknown}\n`)
  for (const issue of issues) {
    console.log(`  ${richResultSeverityLabel(issue.severity)}: ${issue.message}`)
    console.log(`    ${issue.richResultType || 'Type not named by Google'} · ${issue.affectedPages} ${issue.affectedPages === 1 ? 'page' : 'pages'}`)
    for (const page of issue.pages.slice(0, 5)) console.log(`    ${page.url}  (crawled: ${page.crawlTime?.split('T')[0] ?? 'unknown'})`)
    if (issue.affectedPages > 5) console.log(`    ... and ${issue.affectedPages - 5} more (use --format json)`)
    console.log()
  }
}

export async function googleInspect(project: string, url: string, format?: string): Promise<void> {
  const client = getClient()
  const result = await client.gscInspect(project, url) as {
    url: string
    indexingState?: string
    verdict?: string
    coverageState?: string
    pageFetchState?: string
    robotsTxtState?: string
    crawlTime?: string
    lastCrawlResult?: string
    isMobileFriendly?: boolean
    richResults?: string[]
    richResultIssues?: GscRichResultIssue[] | null
    inspectedAt: string
  }

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  console.log(`\nURL Inspection: ${result.url}\n`)
  console.log(`  Indexing State:    ${result.indexingState ?? 'unknown'}`)
  console.log(`  Verdict:           ${result.verdict ?? 'unknown'}`)
  console.log(`  Coverage:          ${result.coverageState ?? 'unknown'}`)
  console.log(`  Page Fetch:        ${result.pageFetchState ?? 'unknown'}`)
  console.log(`  Robots.txt:        ${result.robotsTxtState ?? 'unknown'}`)
  console.log(`  Last Crawled:      ${result.crawlTime ?? 'unknown'}`)
  console.log(`  Mobile Friendly:   ${result.isMobileFriendly === true ? 'Yes' : result.isMobileFriendly === false ? 'No' : 'unknown'}`)
  console.log(`  Rich Results:      ${result.richResults?.length ? result.richResults.join(', ') : 'none'}`)
  const problems = result.richResultIssues
  console.log(`  Rich Result Problems: ${problems == null ? 'unknown' : problems.length === 0 ? 'none' : ''}`.trimEnd())
  for (const problem of problems ?? []) console.log(`    ${richResultSeverityLabel(problem.severity)}: ${problem.message}`)
  console.log(`  Inspected At:      ${result.inspectedAt}`)
}

export async function googleInspections(project: string, opts: { url?: string; format?: string }): Promise<void> {
  const client = getClient()
  const params: Record<string, string> = {}
  if (opts.url) params.url = opts.url

  const rows = await client.gscInspections(project, Object.keys(params).length > 0 ? params : undefined) as GscUrlInspectionDto[]

  if (opts.format === 'json') {
    printJson(rows)
    return
  } else if (opts.format === 'jsonl') {
    emitJsonl(rows.map((row) => ({ project, ...row })))
    return
  }

  if (rows.length === 0) {
    console.log('No URL inspections found.')
    return
  }

  console.log(`URL inspection history (${rows.length} records):\n`)
  const urlWidth = Math.min(50, Math.max(10, ...rows.map((r) => r.url.length)))
  console.log(`  ${'URL'.padEnd(urlWidth)}  ${'INDEXING'.padEnd(14)}${'VERDICT'.padEnd(10)}${'BLOCKED'.padEnd(9)}${'INSPECTED'.padEnd(22)}`)
  console.log(`  ${'─'.repeat(urlWidth)}  ${'─'.repeat(14)}${'─'.repeat(10)}${'─'.repeat(9)}${'─'.repeat(22)}`)
  for (const row of rows) {
    const url = row.url.length > urlWidth ? row.url.slice(0, urlWidth - 3) + '...' : row.url
    console.log(
      `  ${url.padEnd(urlWidth)}  ${(row.indexingState ?? 'unknown').padEnd(14)}${(row.verdict ?? '-').padEnd(10)}${localBlockLabel(row.localBlocked ?? null, row.localBlockReason ?? null).padEnd(9)}${row.inspectedAt}`,
    )
  }
}

export async function googleCoverage(project: string, format?: string): Promise<void> {
  const client = getClient()
  const result = await client.gscCoverage(project)

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  const { summary } = result
  if (summary.total === 0) {
    console.log('No URL inspections found. Run "canonry google inspect-sitemap <project>" first.')
    return
  }

  // `percentage` is the indexed share rounded to a tenth: coarse enough to pick
  // the colour band, and all a server that predates the unrounded shares sends.
  const pctColor = summary.percentage >= 80 ? '\x1b[32m' : summary.percentage >= 50 ? '\x1b[33m' : '\x1b[31m'
  const reset = '\x1b[0m'
  // The server's own shares, the same two the dashboard donut draws.
  const legacyServer = (summary as { indexedShare?: number | null }).indexedShare === undefined
  const shareText = legacyServer
    ? `(${formatPercent(summary.percentage, 'percent')})`
    : `(${formatPercent(summary.indexedShare)}) · ${summary.notIndexed} not indexed (${formatPercent(summary.notIndexedShare)})`

  console.log(`\nIndex Coverage for "${project}"\n`)
  console.log(`  SUMMARY: ${pctColor}${summary.indexed} / ${summary.total} pages indexed ${shareText}${reset}\n`)

  if (result.indexed.length > 0) {
    console.log(`  INDEXED (${result.indexed.length}):`)
    for (const page of result.indexed) {
      const crawl = page.crawlTime ? ` (crawled: ${page.crawlTime.split('T')[0]})` : ''
      console.log(`    ${page.url}${crawl}`)
    }
    console.log()
  }

  if (result.notIndexed.length > 0) {
    console.log(`  NOT INDEXED (${result.notIndexed.length}):`)
    for (const page of result.notIndexed) {
      const reason = page.coverageState ? ` — ${page.coverageState}` : ''
      console.log(`    ${page.url}${reason}`)
    }
    console.log()
  }

  if (result.deindexed.length > 0) {
    console.log(`  DEINDEXED (${result.deindexed.length}):`)
    for (const page of result.deindexed) {
      console.log(`    ${page.url}  (${page.previousState} -> ${page.currentState})`)
    }
    console.log()
  }

  if (result.lastInspectedAt) {
    console.log(`  Last inspected: ${result.lastInspectedAt}`)
  }
}

export async function googleSetSitemap(project: string, sitemapUrl: string, format?: string): Promise<void> {
  const client = getClient()
  await client.googleSetSitemap(project, 'gsc', sitemapUrl)

  if (isMachineFormat(format)) {
    printJson({ project, type: 'gsc', sitemapUrl })
    return
  }

  console.log(`GSC sitemap URL set to "${sitemapUrl}" for project "${project}".`)
}

export async function googleListSitemaps(project: string, opts: { format?: string }): Promise<void> {
  const client = getClient()
  const result = await client.gscSitemaps(project) as {
    sitemaps: Array<{
      path: string
      lastSubmitted?: string
      isSitemapsIndex?: boolean
      contents?: Array<{ type: string; submitted: string }>
      warnings?: string
      errors?: string
    }>
  }

  if (opts.format === 'json') {
    printJson(result)
    return
  } else if (opts.format === 'jsonl') {
    emitJsonl(result.sitemaps.map((s) => ({ project, ...s })))
    return
  }

  if (result.sitemaps.length === 0) {
    console.log(
      `No sitemaps found for project "${project}". ` +
      `Run "canonry google submit-sitemap ${project} <url>" to submit one.`,
    )
    return
  }

  console.log(`\nSitemaps for project "${project}":\n`)
  for (const s of result.sitemaps) {
    const submitted = sitemapSubmittedUrlTotal(s.contents)
    const isIndex = s.isSitemapsIndex ? ' [index]' : ''
    console.log(`  ${s.path}${isIndex}`)
    console.log(`    Submitted URLs: ${submitted}  |  Last submitted: ${s.lastSubmitted ?? 'unknown'}`)
  }
}

function sitemapSubmittedUrlTotal(contents: Array<{ submitted: string }> | undefined): number | '?' {
  if (!contents?.length) return '?'
  return contents.reduce((total, content) => total + (Number.parseInt(content.submitted, 10) || 0), 0)
}

export type GscSitemapSubmissionOptions = {
  sitemapUrls?: string[]
  configured?: boolean
  all?: boolean
  allFiles?: boolean
  onProgress?: (completedBatches: number, totalBatches: number) => void
}

export async function submitGscSitemaps(
  client: ApiClient,
  project: string,
  opts: GscSitemapSubmissionOptions,
): Promise<GscSubmitSitemapsResponseDto> {
  const explicitUrls = dedupeGscSitemapUrls(opts.sitemapUrls ?? [])
  const modes = Number(explicitUrls.length > 0) + Number(Boolean(opts.configured)) + Number(Boolean(opts.all)) + Number(Boolean(opts.allFiles))
  if (modes !== 1) {
    throw new CliError({
      code: 'CLI_USAGE_ERROR',
      message: 'provide sitemap URL(s), --configured, --all, or --all-files (exactly one)',
      displayMessage: 'Error: provide sitemap URL(s), --configured, --all, or --all-files (exactly one)',
      details: { command: 'google.submit-sitemap' },
    })
  }
  if (explicitUrls.length > 50) {
    throw new CliError({
      code: 'CLI_USAGE_ERROR',
      message: 'explicit sitemap URL submissions support at most 50 URLs; split the URLs into groups of 50 or use --all/--all-files for discovered sitemaps',
      displayMessage: 'Error: explicit sitemap URL submissions support at most 50 URLs; split the URLs into groups of 50 or use --all/--all-files for discovered sitemaps',
      details: { command: 'google.submit-sitemap', sitemapUrls: explicitUrls.length, maxSitemapUrls: 50 },
    })
  }

  let sitemapUrls = explicitUrls
  if (opts.configured) {
    const connections = await client.googleConnections(project)
    const sitemapUrl = connections.find((connection) => connection.connectionType === 'gsc')?.sitemapUrl
    if (!sitemapUrl || !sitemapUrl.trim()) {
      throw new CliError({
        code: 'CLI_USAGE_ERROR',
        message: 'no configured GSC sitemap URL found; use a URL, --all, or --all-files',
        displayMessage: 'Error: no configured GSC sitemap URL found; use a URL, --all, or --all-files',
        details: { command: 'google.submit-sitemap', project },
      })
    }
    sitemapUrls = dedupeGscSitemapUrls([sitemapUrl])
  } else if (opts.all || opts.allFiles) {
    sitemapUrls = await resolveDiscoveredGscSitemapUrls(
      client,
      project,
      opts.allFiles ? 'all-files' : 'indexes',
    )
    requireGscSitemapUrls(project, sitemapUrls)
  }

  return submitGscSitemapBatches(client, project, sitemapUrls, opts)
}

export async function googleSubmitSitemaps(project: string, opts: GscSitemapSubmissionOptions & {
  format?: string
}): Promise<void> {
  const client = getClient()
  const result = await submitGscSitemaps(client, project, {
    ...opts,
    onProgress: !isMachineFormat(opts.format) && (opts.all || opts.allFiles)
      ? (completedBatches, totalBatches) => process.stderr.write(`Submitted sitemap batch ${completedBatches}/${totalBatches}\n`)
      : undefined,
  })
  // Printed first, so the accepted sitemaps are on record either way.
  const incomplete = sitemapSubmissionIncomplete(project, result)
  if (opts.format === 'json') {
    printJson(result)
    if (incomplete) throw incomplete
    return
  }
  if (opts.format === 'jsonl') {
    emitJsonl(result.results.map((entry) => ({ project, ...entry })))
    if (incomplete) throw incomplete
    return
  }

  for (const entry of result.results) {
    if (entry.status === 'accepted') {
      console.log(`Accepted by Google for sitemap refetch: ${entry.sitemapUrl}`)
      if (entry.submittedAt) console.log(`  Submitted at: ${entry.submittedAt}`)
    } else {
      console.error(`Failed to submit sitemap: ${entry.sitemapUrl}`)
      console.error(`  Code: ${failedItemOutcome(entry.code, entry.error ?? '').code}`)
      if (entry.error) console.error(`  Error: ${entry.error}`)
    }
  }
  console.log(`Summary: ${result.summary.accepted} accepted, ${result.summary.failed} failed (${result.summary.total} total)`)
  console.log('Google accepting a sitemap for refetch does not guarantee indexing.')
  if (incomplete) throw incomplete
}

export async function googleInspectSitemap(project: string, opts: {
  sitemapUrl?: string
  wait?: boolean
  format?: string
}): Promise<void> {
  const client = getClient()
  const run = await client.gscInspectSitemap(project, {
    sitemapUrl: opts.sitemapUrl,
  }) as { id: string; status: string; kind: string }

  if (!opts.wait && isMachineFormat(opts.format)) {
    printJson(run)
    return
  }

  if (!isMachineFormat(opts.format)) {
    console.log(`Sitemap inspection started (run ${run.id})`)
  }

  if (opts.wait) {
    const current = await waitForRunStatus(client, run.id, {
      timeoutMs: 30 * 60 * 1000,
      intervalMs: 3000,
      progressLabel: 'Waiting for sitemap inspection to complete',
      successStatuses: ['completed', 'partial'],
      timeoutCode: 'GOOGLE_INSPECT_SITEMAP_TIMEOUT',
      failureCode: 'GOOGLE_INSPECT_SITEMAP_FAILED',
      timeoutMessage: 'Timed out waiting for sitemap inspection to complete.',
      subject: 'Sitemap inspection',
      details: { project },
    })

    if (isMachineFormat(opts.format)) {
      printJson({ ...run, ...finishedRunFields(current) })
      return
    }

    if (current.status === RunStatuses.partial) {
      console.log(withRunError('Sitemap inspection completed with some errors', current))
      return
    }

    console.log('Sitemap inspection completed successfully.')
  }
}

export async function googleCoverageHistory(project: string, opts: { limit?: number; format?: string }): Promise<void> {
  const client = getClient()
  const rows = await client.gscCoverageHistory(project, { limit: opts.limit }) as Array<{
    date: string
    indexed: number
    notIndexed: number
    reasonBreakdown: Record<string, number>
  }>

  if (opts.format === 'json') {
    printJson(rows)
    return
  } else if (opts.format === 'jsonl') {
    emitJsonl(rows.map((row) => ({ project, ...row })))
    return
  }

  if (rows.length === 0) {
    console.log('No coverage history found. Run a GSC sync or sitemap inspection first.')
    return
  }

  console.log(`\nGSC Coverage History for "${project}" (${rows.length} snapshots):\n`)
  console.log(`  ${'DATE'.padEnd(12)}${'INDEXED'.padEnd(10)}${'NOT INDEXED'.padEnd(14)}TOP REASON`)
  console.log(`  ${'─'.repeat(12)}${'─'.repeat(10)}${'─'.repeat(14)}${'─'.repeat(30)}`)
  for (const row of rows) {
    const topReason = Object.entries(row.reasonBreakdown).sort((a, b) => b[1] - a[1])[0]
    const reasonStr = topReason ? `${topReason[0]} (${topReason[1]})` : '-'
    console.log(`  ${row.date.padEnd(12)}${String(row.indexed).padEnd(10)}${String(row.notIndexed).padEnd(14)}${reasonStr}`)
  }
}

export async function googleDiscoverSitemaps(project: string, opts: { wait?: boolean; format?: string }): Promise<void> {
  const client = getClient()
  const result = await client.gscDiscoverSitemaps(project) as {
    sitemaps: Array<{
      path: string
      lastSubmitted?: string
      isSitemapsIndex?: boolean
      contents?: Array<{ type: string; submitted: string }>
      warnings?: string
      errors?: string
    }>
    primarySitemapUrl: string
    run: { id: string; status: string }
  }

  if (!opts.wait && isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  if (!isMachineFormat(opts.format)) {
    console.log(`\nDiscovered ${result.sitemaps.length} sitemap(s) for project "${project}":\n`)
    for (const s of result.sitemaps) {
      const primary = s.path === result.primarySitemapUrl ? ' (primary)' : ''
      const submitted = sitemapSubmittedUrlTotal(s.contents)
      console.log(`  ${s.path}${primary}`)
      console.log(`    Submitted URLs: ${submitted}  |  Last submitted: ${s.lastSubmitted ?? 'unknown'}`)
    }

    console.log(`\nPrimary sitemap: ${result.primarySitemapUrl}`)
    console.log(`Sitemap URL saved. Inspection run queued (run ${result.run.id}).`)
  }

  if (opts.wait) {
    const current = await waitForRunStatus(client, result.run.id, {
      timeoutMs: 30 * 60 * 1000,
      intervalMs: 3000,
      progressLabel: 'Waiting for sitemap inspection to complete',
      successStatuses: ['completed', 'partial'],
      timeoutCode: 'GOOGLE_DISCOVER_SITEMAPS_TIMEOUT',
      failureCode: 'GOOGLE_DISCOVER_SITEMAPS_FAILED',
      timeoutMessage: 'Timed out waiting for sitemap inspection to complete.',
      subject: 'Sitemap inspection',
      details: { project },
    })

    if (isMachineFormat(opts.format)) {
      printJson({
        ...result,
        run: { ...result.run, ...finishedRunFields(current) },
      })
      return
    }

    if (current.status === RunStatuses.partial) {
      console.log(withRunError('Sitemap inspection completed with some errors', current))
      return
    }

    console.log('Sitemap inspection completed successfully.')
  }
}

type FailedIndexingRequest = FailedBatchItem & { url: string; sent?: boolean }

/**
 * Every URL Google did not take an indexing request for, with the code and
 * exit code it counts as, and whether it was sent: `sent: false` means Google
 * never took it, so asking again cannot submit it twice. A server older than
 * the field sends none.
 */
function failedIndexingRequests(results: readonly IndexingRequestResultDto[]): FailedIndexingRequest[] {
  return results.filter((r) => r.status === 'error').map((r) => {
    const error = r.error ?? 'Google did not accept the indexing request'
    return { url: r.url, ...failedItemOutcome(r.code, error), error, ...(typeof r.sent === 'boolean' ? { sent: r.sent } : {}) }
  })
}

/**
 * Requests indexing for each URL and prints what Google answered. When some
 * requests failed it then exits with the most severe failed URL's code
 * (`GOOGLE_REQUEST_INDEXING_INCOMPLETE`): 2 if any may pass on a retry,
 * otherwise 1. With `--wait`, a confirmation timeout still reports
 * `GOOGLE_INDEXING_CONFIRMATION_TIMEOUT`, carrying the failed URLs too.
 */
export async function googleRequestIndexing(project: string, opts: {
  url?: string
  allUnindexed?: boolean
  wait?: boolean
  format?: string
  /** @internal timing overrides for tests; not exposed to the CLI. */
  waitTimeoutMs?: number
  /** @internal timing overrides for tests; not exposed to the CLI. */
  waitPollIntervalMs?: number
}): Promise<void> {
  const client = getClient()

  const body: { urls: string[]; allUnindexed?: boolean } = { urls: [] }
  if (opts.allUnindexed) {
    body.allUnindexed = true
  } else if (opts.url) {
    body.urls = [opts.url]
  } else {
    throw new CliError({
      code: 'CLI_USAGE_ERROR',
      message: 'provide a URL or use --all-unindexed',
      displayMessage: 'Error: provide a URL or use --all-unindexed',
      details: { command: 'google.request-indexing' },
    })
  }

  if (!isMachineFormat(opts.format)) {
    console.error(INDEXING_API_SCOPE_NOTICE)
    console.error()
  }

  const result = await client.googleRequestIndexing(project, body)
  const failed = failedIndexingRequests(result.results)
  const incomplete = failed.length > 0
    ? batchIncompleteError({
      code: 'GOOGLE_REQUEST_INDEXING_INCOMPLETE',
      project,
      total: result.summary.total,
      failed,
      labelOf: (item) => item.url,
      noun: ['indexing request', 'indexing requests'],
    })
    : undefined

  let indexingConfirmed = false
  const lastInspection = new Map<string, GscUrlInspectionDto>()
  if (opts.wait && result.results.some((r) => r.status === 'success')) {
    const successUrls = result.results.filter((r) => r.status === 'success').map((r) => r.url)
    const timeout = opts.waitTimeoutMs ?? 10 * 60 * 1000
    const pollInterval = opts.waitPollIntervalMs ?? 10_000
    const start = Date.now()
    process.stderr.write('Polling URL Inspection for indexed verdict')

    while (Date.now() - start < timeout) {
      await new Promise((r) => setTimeout(r, pollInterval))
      process.stderr.write('.')

      let allIndexed = true
      for (const url of successUrls) {
        try {
          const inspection = await client.gscInspect(project, url)
          lastInspection.set(url, inspection)
          if (inspection.verdict !== 'PASS') {
            allIndexed = false
          }
        } catch {
          allIndexed = false
        }
      }

      if (allIndexed) {
        process.stderr.write('\n')
        indexingConfirmed = true
        break
      }
    }

    if (!indexingConfirmed) {
      process.stderr.write('\n')
      const observed = successUrls.map((url) => {
        const i = lastInspection.get(url)
        return {
          url,
          verdict: i?.verdict ?? null,
          coverageState: i?.coverageState ?? null,
          indexingState: i?.indexingState ?? null,
        }
      })
      throw new CliError({
        code: 'GOOGLE_INDEXING_CONFIRMATION_TIMEOUT',
        message:
          "Timed out waiting for Google to report verdict=PASS. Google typically takes hours to days to index new URLs, so this is expected and does not mean the submission failed. Re-check later with `canonry google gsc inspect <url>`."
          + (incomplete ? ` Separately, ${incomplete.message}.` : ''),
        displayMessage:
          "Timed out waiting for Google to report verdict=PASS. Google typically takes hours to days to index new URLs — this is not a failure. Re-check later with `canonry google gsc inspect <url>`."
          + (incomplete ? `\nError: ${incomplete.message}` : ''),
        // The wait running out alone exits 1; a URL whose request failed
        // outright counts too, so one worth retrying makes it 2.
        exitCode: incomplete?.exitCode,
        details: {
          project,
          urls: successUrls,
          lastObserved: observed,
          ...(incomplete ? { failed } : {}),
        },
      })
    }
  }

  if (isMachineFormat(opts.format)) {
    printJson({ ...result, ...(opts.wait ? { indexingConfirmed } : {}) })
    if (incomplete) throw incomplete
    return
  }

  for (const r of result.results) {
    if (r.status === 'success') {
      console.log(`Indexing requested: ${r.url}`)
      console.log(`  Notified at: ${r.notifiedAt}`)
      console.log(`  Type: ${r.type}`)
      console.log()
    } else {
      console.error(`Failed: ${r.url}`)
      console.error(`  Code: ${failedItemOutcome(r.code, r.error ?? '').code}`)
      console.error(`  Error: ${r.error}`)
      const sentLine = itemSentLine(r.sent)
      if (sentLine) console.error(sentLine)
      console.log()
    }
  }

  if (result.results.length > 1) {
    console.log(`Summary: ${result.summary.succeeded} succeeded, ${result.summary.failed} failed (${result.summary.total} total)`)
  }

  if (indexingConfirmed) {
    console.log('URL Inspection now reports verdict=PASS for the requested URLs (indexed in Google Search).')
  }
  if (incomplete) throw incomplete
}

export async function googleRefresh(project: string, format?: string): Promise<void> {
  const client = getClient()

  // Trigger a GSC sync and wait for completion (same as UI refresh button)
  const run = await client.gscSync(project, {}) as { id: string; status: string; kind: string }

  if (!isMachineFormat(format)) {
    process.stderr.write('Refreshing GSC coverage data')
  }

  const current = await waitForRunStatus(client, run.id, {
    timeoutMs: 10 * 60 * 1000,
    intervalMs: 2000,
    progressLabel: '',
    successStatuses: ['completed', 'partial'],
    timeoutCode: 'GOOGLE_REFRESH_TIMEOUT',
    failureCode: 'GOOGLE_REFRESH_FAILED',
    timeoutMessage: 'Timed out waiting for GSC refresh to complete.',
    subject: 'GSC refresh',
    details: { project },
  })

  if (current.status === 'partial' && !isMachineFormat(format)) {
    process.stderr.write('Refresh completed with some errors.\n')
  }

  // Display updated coverage (same as `canonry google coverage`)
  await googleCoverage(project, format)
}

export async function googleDeindexed(project: string, format?: string): Promise<void> {
  const client = getClient()
  const rows = await client.gscDeindexed(project) as Array<{
    url: string
    previousState: string
    currentState: string
    transitionDate: string
  }>

  if (format === 'json') {
    printJson(rows)
    return
  } else if (format === 'jsonl') {
    emitJsonl(rows.map((row) => ({ project, ...row })))
    return
  }

  if (rows.length === 0) {
    console.log('No deindexed pages detected.')
    return
  }

  console.log(`Deindexed pages (${rows.length}):\n`)
  for (const row of rows) {
    console.log(`  ${row.url}`)
    console.log(`    ${row.previousState} -> ${row.currentState}  (detected: ${row.transitionDate})`)
    console.log()
  }
}
