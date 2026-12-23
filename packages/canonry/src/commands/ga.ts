import type { AiEngineLeadRateUnavailableReason, GaConnectResponse, GA4PropertiesDto, GaStatusResponse, GaSyncResponse, GaTrafficResponse, GaCoverageResponse, GaMeasurementAnalysisDto, GaSocialReferralTrendResponse, GaAttributionTrendResponse, GaSourceMover, GA4AiReferralDailyDto, GA4AiReferralHistoryEntry, GA4SessionHistoryEntry, GA4SocialReferralHistoryEntry, GaSearchLandingMetrics, GaSearchLandingPagesResponse } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { formatValidationIssues, gaAcquisitionQuerySchema, type GaAcquisitionQuery } from '@canonry/canonry-contracts'
import { CliError, isMachineFormat, usageError } from '../cli-error.js'
import { emitJsonl, printJson, printJsonLine } from '../cli-output.js'
import { GA_SEARCH_LANDING_WINDOW_DAYS, GaMoverChangeBases, describeError, formatPercent, gaDisconnectResult, gaSearchLandingHasSearchData, gaSearchLandingPageLabel, shellQuote } from '@canonry/canonry-contracts'
import { GA_OVERVIEW_METRICS, GA_OVERVIEW_METRIC_ORDER, RatioUnits, formatGaOverviewValue, formatSignedPercent, isGaOverviewWindow, type GaOverviewResponse } from '@canonry/canonry-contracts'

function getClient() {
  return createApiClient()
}

/** Options every date-scoped GA read accepts. */
export interface GaRangeOptions {
  window?: string
  startDate?: string
  endDate?: string
  format?: string
}

/**
 * Build the query params for a date-scoped GA read. Explicit dates win over the
 * rolling window server-side, so both are forwarded verbatim and the server is
 * the single place that decides. Returns undefined when nothing was asked for,
 * keeping the request byte-identical to an unfiltered one.
 */
function rangeParams(opts?: GaRangeOptions, extra?: Record<string, string>): Record<string, string> | undefined {
  const params: Record<string, string> = { ...extra }
  if (opts?.window) params.window = opts.window
  if (opts?.startDate) params.startDate = opts.startDate
  if (opts?.endDate) params.endDate = opts.endDate
  return Object.keys(params).length > 0 ? params : undefined
}

/** True when the read was scoped at all, so an empty result can say why. */
function isRangeScoped(opts?: GaRangeOptions): boolean {
  return Boolean(opts?.window || opts?.startDate || opts?.endDate)
}

export async function gaAcquisition(project: string, opts: Omit<GaAcquisitionQuery, 'window'> & { window?: string; format?: string }): Promise<void> {
  const { format, ...input } = opts
  const parsed = gaAcquisitionQuerySchema.safeParse(input)
  if (!parsed.success) throw usageError(formatValidationIssues(parsed.error.issues), { details: { issues: parsed.error.issues.map(({ path, message }) => ({ path, message })) } })
  const result = await createApiClient().gaAcquisition(project, parsed.data)
  if (isMachineFormat(format)) {
    if (format === 'jsonl') emitJsonl(result.rows.map(row => ({ project, windowStart: result.window.startDate, windowEnd: result.window.endDate, ...row })))
    else printJson(result)
    return
  }
  console.log(`Stored GA4 acquisition for "${project}": ${result.rows.length} of ${result.totalRows} rows, ${result.totalSessions} sessions in window`)
  console.log(`Status: ${result.status}; synced: ${result.syncedAt ?? 'never'}; coverage: ${result.coverage.earliestDate ?? '-'} to ${result.coverage.latestDate ?? '-'}`)
  if (result.error) console.log(`Stored sync error: ${result.error}`)
  console.log([...result.groupBy, 'sessions'].join('  '))
  for (const row of result.rows) console.log([...result.groupBy.map(key => row[key] ?? '-'), row.sessions].join('  '))
}

export async function gaConnect(project: string, opts: {
  propertyId?: string
  expectedRevision?: string
  keyFile?: string
  keyJson?: string
  format?: string
}): Promise<void> {
  if (!opts.propertyId) {
    throw new CliError({
      code: 'GA_PROPERTY_ID_REQUIRED',
      message: 'Property ID is required (pass --property-id)',
      displayMessage: 'Error: --property-id is required',
      details: { project },
    })
  }

  const body: { propertyId: string; keyJson?: string; expectedRevision?: string } = {
    ...(opts.expectedRevision !== undefined ? { expectedRevision: opts.expectedRevision } : {}),
    propertyId: opts.propertyId,
  }

  // If key-file is provided, read it locally and send contents as keyJson to the API
  // (the server never reads files from its own filesystem for security)
  if (opts.keyFile) {
    const fs = await import('node:fs')
    try {
      const content = fs.readFileSync(opts.keyFile, 'utf-8')
      // Validate it's JSON
      JSON.parse(content)
      body.keyJson = content
    } catch (e) {
      const msg = describeError(e)
      throw new CliError({
        code: 'GA_KEY_FILE_READ_ERROR',
        message: `Failed to read key file: ${msg}`,
        displayMessage: `Error: failed to read key file "${opts.keyFile}": ${msg}`,
        details: { project, keyFile: opts.keyFile },
      })
    }
  } else if (opts.keyJson) {
    body.keyJson = opts.keyJson
  }
  // No key provided — server will attempt to use existing OAuth token
  // from "canonry google connect <project> --type ga4"

  const client = getClient()
  const result: GaConnectResponse = await client.gaConnect(project, body)

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`GA4 connected for project "${project}".`)
  console.log(`  Property ID:  ${result.propertyId}`)
  if (result.authMethod === 'service-account' && result.clientEmail) {
    console.log(`  Auth:         service account (${result.clientEmail})`)
  } else {
    console.log(`  Auth:         OAuth (canonry google connect ${shellQuote(project)} --type ga4)`)
  }
}

export async function gaDisconnect(project: string, format?: string, expectedRevision?: string): Promise<void> {
  const client = getClient()
  await client.gaDisconnect(project, expectedRevision)
  const result = gaDisconnectResult(project, await client.gaStatus(project))

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  if (result.remaining) {
    console.log(`Removed the GA4 service account of project "${project}".`)
    console.log(`The project still reads property ${result.remaining.propertyId} through the Google sign-in that the projects on its domain share.`)
    console.log('To remove that sign-in, disconnect the project that made it with an administrator key. If that project is gone, disconnect this one again.')
    return
  }
  console.log(`GA4 disconnected from project "${project}".`)
}

export async function gaStatus(project: string, format?: string): Promise<void> {
  const client = getClient()
  const result: GaStatusResponse = await client.gaStatus(project)

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  if (!result.connected) {
    console.log(`No GA4 connection for project "${project}".`)
    console.log('Options:')
    console.log('  With service account: canonry ga connect <project> --property-id <id> --key-file <path>')
    console.log('  With OAuth:           canonry google connect <project> --type ga4')
    console.log('                        canonry ga connect <project> --property-id <id>')
    return
  }

  console.log(`GA4 for "${project}":\n`)
  console.log(`  Property ID:  ${result.propertyId}`)
  if (result.authMethod === 'service-account') {
    console.log(`  Auth:         service account (${result.clientEmail})`)
  } else {
    console.log(`  Auth:         OAuth`)
  }
  console.log(`  Last Synced:  ${result.lastSyncedAt ?? '(never)'}`)
  console.log(`  Connected:    ${result.createdAt ?? 'unknown'}`)
}

export async function gaProperties(project: string, format?: string): Promise<void> {
  const client = getClient()
  const result: GA4PropertiesDto = await client.gaProperties(project)

  if (format === 'jsonl') {
    emitJsonl(result.properties.map((p) => ({ project, ...p })))
    return
  }

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  if (result.properties.length === 0) {
    console.log(`No GA4 properties visible to the connected account for "${project}".`)
    return
  }

  console.log('Available GA4 properties:\n')
  const idWidth = Math.max(11, ...result.properties.map((p) => p.propertyId.length))
  const nameWidth = Math.max(12, ...result.properties.map((p) => p.displayName.length))
  console.log(`  ${'PROPERTY ID'.padEnd(idWidth)}  ${'DISPLAY NAME'.padEnd(nameWidth)}  ACCOUNT`)
  console.log(`  ${'─'.repeat(idWidth)}  ${'─'.repeat(nameWidth)}  ${'─'.repeat(12)}`)
  for (const p of result.properties) {
    console.log(`  ${p.propertyId.padEnd(idWidth)}  ${p.displayName.padEnd(nameWidth)}  ${p.accountName}`)
  }
  console.log('\nUse "canonry ga connect <project> --property-id <id>" to select one.')
}

export async function gaSync(project: string, opts?: { days?: number; only?: string; format?: string }): Promise<void> {
  const client = getClient()
  const body: { days?: number; only?: string } = {}
  if (opts?.days !== undefined) body.days = opts.days
  if (opts?.only) body.only = opts.only
  const result: GaSyncResponse = await client.gaSync(project, body)

  // Warn on stderr in BOTH formats. A `--days 500` request silently writes 90
  // days; the JSON consumer reads `clamped`/`requestedDays` off the payload,
  // but a person watching the terminal would otherwise see only a truthful
  // "Period: 90 days" with nothing to connect it to what they typed. stderr
  // keeps stdout's JSON contract byte-for-byte intact.
  if (result.clamped) {
    console.error(
      `Warning: requested ${result.requestedDays} days but synced ${result.days} — `
      + `GA4's supported sync window bounded the request. Only ${result.days} days of history were written.`,
    )
  }

  if (isMachineFormat(opts?.format)) {
    printJson(result)
    return
  }

  console.log(`GA4 sync complete for "${project}".`)
  if (result.syncedComponents) {
    console.log(`  Components:  ${result.syncedComponents.join(', ')}`)
  }
  console.log(`  Page rows:   ${result.rowCount}`)
  console.log(`  AI rows:     ${result.aiReferralCount}`)
  console.log(`  Social rows: ${result.socialReferralCount}`)
  console.log(`  Period:      ${result.days} days${result.clamped ? ` (requested ${result.requestedDays})` : ''}`)
  const leadSync = result.measurement?.leads
  if (leadSync?.eventNames) {
    console.log(`  Lead events: ${leadSync.eventNames.join(', ') || '(none)'} (${leadSync.days} days, ${leadSync.rowCount} rows)`)
  }
  if (leadSync?.keyEvents?.status === 'error') {
    console.log(`    GA4 key event read failed, kept the previous list: ${leadSync.keyEvents.error ?? 'unknown error'}`)
  }
  const searchLanding = result.measurement.searchLandingPages
  if (searchLanding) {
    console.log(`  Search Console landing pages: ${searchLanding.status} (${searchLanding.rowCount} rows)`)
    if (searchLanding.error) console.log(`    Error: ${searchLanding.error}`)
  }
  for (const kept of result.keptWindows ?? []) {
    console.log(`  ${kept.window} totals: GA4 did not answer, kept the earlier totals: ${kept.error}`)
  }
  if (result.missedDays) {
    const { startDate, endDate, error } = result.missedDays
    console.log(`  Earlier days:  stopped at ${startDate}, the next sync goes on from there to ${endDate}: ${error}`)
  }
  console.log(`  Synced at:   ${result.syncedAt}`)
}

/** How a nullable GA4 ratio prints: undefined with no impressions, never 0. */
const SEARCH_LANDING_NOT_AVAILABLE = 'n/a'

function searchLandingCells(metrics: GaSearchLandingMetrics): string[] {
  return [
    metrics.organicGoogleSearchClicks.toLocaleString('en-US'),
    metrics.organicGoogleSearchImpressions.toLocaleString('en-US'),
    metrics.organicGoogleSearchClickThroughRate === null
      ? SEARCH_LANDING_NOT_AVAILABLE
      : formatPercent(metrics.organicGoogleSearchClickThroughRate),
    metrics.organicGoogleSearchAveragePosition === null
      ? SEARCH_LANDING_NOT_AVAILABLE
      : metrics.organicGoogleSearchAveragePosition.toFixed(1),
    metrics.activeUsers.toLocaleString('en-US'),
  ]
}

/**
 * `ga search-landing-pages`: GA4's "Google organic search traffic: Landing
 * page + query string" report as the last GA sync stored it. The Total row is
 * the API's (GA4's own Total), printed first as GA4 does, never a sum of the
 * rows shown.
 */
export async function gaSearchLandingPages(project: string, opts?: {
  window?: string
  limit?: string
  offset?: string
  format?: string
}): Promise<void> {
  const client = getClient()
  const params: Record<string, string> = {}
  if (opts?.window) params.window = opts.window
  if (opts?.limit) params.limit = opts.limit
  if (opts?.offset) params.offset = opts.offset
  const result: GaSearchLandingPagesResponse = await client.gaSearchLandingPages(
    project,
    Object.keys(params).length > 0 ? params : undefined,
  )

  if (opts?.format === 'json') {
    printJson(result)
    return
  } else if (opts?.format === 'jsonl') {
    // One landing page per line, stamped with the window it belongs to. The
    // Total is not a row: read it from `--format json`.
    emitJsonl(result.rows.map(row => ({
      project,
      window: result.window,
      windowStart: result.windowStart,
      windowEnd: result.windowEnd,
      ...row,
    })))
    return
  }

  if (result.status === 'never-synced') {
    console.log(`No GA4 Search Console landing-page data for "${project}" yet. Run "canonry ga sync ${project}".`)
    return
  }

  console.log(`Google organic search traffic: landing page + query string (GA4 Search Console link) for "${project}"`)
  if (result.windowStart && result.windowEnd) {
    console.log(`Last ${result.windowDays ?? GA_SEARCH_LANDING_WINDOW_DAYS[result.window]} days: ${result.windowStart} to ${result.windowEnd}${result.timeZone ? ` (${result.timeZone})` : ''}`)
  }
  if (result.status === 'unavailable') {
    console.log(`Status: unavailable. GA4 did not return Search Console data: ${result.error ?? 'no reason given'}`)
    console.log(`Link Search Console to this GA4 property (GA4 Admin, Product links, Search Console links), then run "canonry ga sync ${project}".`)
  } else if (result.status === 'error') {
    console.log(`Status: the last refresh failed${result.attemptedAt ? ` (${result.attemptedAt})` : ''}: ${result.error ?? 'unknown error'}`)
  }
  if (result.status !== 'ready' && result.total) {
    console.log(`Showing the snapshot synced ${result.syncedAt ?? 'earlier'}.`)
  }
  if (!result.total) {
    console.log('No stored snapshot.')
    return
  }

  const headers = ['LANDING PAGE', 'CLICKS', 'IMPRESSIONS', 'CTR', 'AVG POSITION', 'ACTIVE USERS']
  const table = [
    ['Total', ...searchLandingCells(result.total)],
    ...result.rows.map(row => [gaSearchLandingPageLabel(row.landingPage), ...searchLandingCells(row)]),
  ]
  const pageWidth = Math.min(60, Math.max(headers[0]!.length, ...table.map(row => row[0]!.length)))
  const widths = headers.map((header, index) => index === 0
    ? pageWidth
    : Math.max(header.length, ...table.map(row => row[index]!.length)))
  const line = (cells: string[]) => `  ${cells.map((cell, index) => index === 0
    ? (cell.length > pageWidth ? `${cell.slice(0, pageWidth - 3)}...` : cell).padEnd(pageWidth)
    : cell.padStart(widths[index]!)).join('  ')}`

  console.log()
  console.log(line(headers))
  console.log(`  ${widths.map(width => '─'.repeat(width)).join('  ')}`)
  for (const row of table) console.log(line(row))
  console.log()

  if (result.rows.length > 0) {
    console.log(`  Showing ${result.offset + 1}-${result.offset + result.rows.length} of ${result.totalRows} pages.`)
  } else if (result.totalRows > 0) {
    console.log(`  No landing-page rows at offset ${result.offset} (${result.totalRows} stored).`)
  }
  // GA4's Total, not the row count, as the dashboard reads it: pages with
  // active users and no clicks or impressions are still listed.
  const link = result.searchConsoleLink
  if (link?.state === 'not-linked') {
    console.log(`  Search Console not linked: GA4 has no Search Console data for this site, but Search Console recorded ${(link.searchConsoleImpressions ?? 0).toLocaleString('en-US')} impressions in this window.`)
    console.log('  Link the site\'s Search Console property in GA4 (Admin, Product links, Search Console links).')
  } else if (!gaSearchLandingHasSearchData(result.total)) {
    console.log('  No landing pages had Google organic search traffic in this window.')
    console.log(link?.state === 'no-search-data'
      ? '  Search Console also recorded no impressions for these days.'
      : '  If the property should have some, check its Search Console link in GA4 (Admin, Product links, Search Console links).')
  }
  if (result.rowsCapped && result.reportRowCount !== null) {
    console.log(`  GA4 reported ${result.reportRowCount} rows; the ${result.totalRows} with the most clicks are stored.`)
  }
  if (result.subjectToThresholding) {
    console.log('  GA4 applied thresholding to this report, so some rows may be withheld.')
  }
  if (result.status === 'ready' && result.syncedAt) {
    console.log(`  Synced at: ${result.syncedAt}`)
  }
}

export async function gaTraffic(project: string, opts?: GaRangeOptions & { limit?: number }): Promise<void> {
  const client = getClient()
  const params = rangeParams(opts, opts?.limit !== undefined ? { limit: String(opts.limit) } : undefined)

  const result: GaTrafficResponse = await client.gaTraffic(project, params)

  if (isMachineFormat(opts?.format)) {
    printJson(result)
    return
  }

  // The platform block reads the acquisition table, whose first sync reaches
  // further back than the page and referral tables, so it can hold history
  // the other figures do not.
  const platformBlock = result.socialPlatformPerformance?.status === 'ready' && result.socialPlatformPerformance.platforms.length > 0
    ? result.socialPlatformPerformance
    : null
  if (result.topPages.length === 0 && result.aiReferrals.length === 0 && result.aiReferralLandingPages.length === 0 && result.socialReferrals.length === 0 && !platformBlock) {
    if (!result.lastSyncedAt) {
      console.log('No GA4 traffic data. Run "canonry ga sync <project>" first.')
    } else {
      console.log(`No GA4 traffic data for the selected period.${isRangeScoped(opts) ? ' Try a wider range, or omit --window / --start / --end.' : ''}`)
    }
    return
  }

  console.log(`GA4 Traffic for "${project}"\n`)
  console.log(`  Total Sessions:          ${result.totalSessions}`)
  console.log(`  Organic Sessions:        ${result.totalOrganicSessions}`)
  console.log(`  Total Users:             ${result.totalUsers ?? 'unavailable for this range'}`)
  if (result.aiSessionsDeduped > 0) {
    console.log(`  AI Sessions (deduped):   ${result.aiSessionsDeduped} (${result.aiSharePctDisplay} of total)`)
    if (result.paidAiSessionsDeduped > 0) {
      console.log(`    Paid AI:               ${result.paidAiSessionsDeduped} (${result.paidAiSharePctDisplay} of total)`)
    }
  }
  console.log()

  // `aiEngines` / `socialPlatforms` are optional here only for a server older
  // than the grouping; their rows are the same rows the source tables print.
  if ((result.aiEngines?.length ?? 0) > 0) {
    printReferralGroups('AI REFERRALS BY ENGINE', 'ENGINE', result.aiEngines)
  }

  if (result.aiReferrals.length > 0) {
    const attrWidth = 12
    const classWidth = 8
    // Sessions only. GA counts users DISTINCT at the grain it was asked for,
    // so these rows carry no user figure to print. SHARE is the server's share
    // of this table's sessions, the same value the dashboard shows.
    console.log('  AI REFERRAL SOURCES')
    console.log(`  ${'SOURCE'.padEnd(25)}  ${'MEDIUM'.padEnd(15)}  ${'CLASS'.padEnd(classWidth)}  ${'ATTRIBUTION'.padEnd(attrWidth)}  ${'SESSIONS'.padEnd(10)}  SHARE`)
    console.log(`  ${'─'.repeat(25)}  ${'─'.repeat(15)}  ${'─'.repeat(classWidth)}  ${'─'.repeat(attrWidth)}  ${'─'.repeat(10)}  ${'─'.repeat(6)}`)

    for (const ref of result.aiReferrals) {
      const dimLabel = ref.sourceDimension === 'first_user' ? 'first-visit' : ref.sourceDimension === 'manual_utm' ? 'utm' : 'session'
      const classLabel = ref.trafficClass === 'paid' ? 'paid' : 'organic'
      console.log(
        `  ${ref.source.padEnd(25)}  ${ref.medium.padEnd(15)}  ${classLabel.padEnd(classWidth)}  ${dimLabel.padEnd(attrWidth)}  ${String(ref.sessions).padEnd(10)}  ${formatPercent(ref.share)}`,
      )
    }
    console.log()
  }

  if (result.aiReferralLandingPages.length > 0) {
    const attrWidth = 12
    console.log('  AI REFERRAL LANDING PAGES')
    console.log(`  ${'LANDING PAGE'.padEnd(30)}  ${'SOURCE'.padEnd(25)}  ${'ATTRIBUTION'.padEnd(attrWidth)}  ${'SESSIONS'.padEnd(10)}`)
    console.log(`  ${'─'.repeat(30)}  ${'─'.repeat(25)}  ${'─'.repeat(attrWidth)}  ${'─'.repeat(10)}`)

    for (const row of result.aiReferralLandingPages) {
      const dimLabel = row.sourceDimension === 'first_user' ? 'first-visit' : row.sourceDimension === 'manual_utm' ? 'utm' : 'session'
      const page = row.landingPage.length > 30 ? row.landingPage.slice(0, 27) + '...' : row.landingPage
      const source = row.source.length > 25 ? row.source.slice(0, 22) + '...' : row.source
      console.log(
        `  ${page.padEnd(30)}  ${source.padEnd(25)}  ${dimLabel.padEnd(attrWidth)}  ${String(row.sessions).padEnd(10)}`,
      )
    }
    console.log()
  }

  if (result.socialReferrals.length > 0) {
    const chanWidth = 12
    if (result.socialSessions > 0) {
      console.log(`  Social Sessions:         ${result.socialSessions} (${result.socialSharePctDisplay} of total)`)
      if ((result.paidSocialSessions ?? 0) > 0) {
        console.log(`    Paid Social:           ${result.paidSocialSessions} (${formatPercent(result.paidSocialShare)} of social)`)
      }
      console.log()
    }
    if ((result.socialPlatforms?.length ?? 0) > 0) {
      printReferralGroups('SOCIAL PLATFORMS', 'PLATFORM', result.socialPlatforms)
    }
    console.log('  SOCIAL REFERRAL SOURCES')
    console.log(`  ${'SOURCE'.padEnd(25)}  ${'MEDIUM'.padEnd(15)}  ${'CHANNEL'.padEnd(chanWidth)}  ${'SESSIONS'.padEnd(10)}  SHARE`)
    console.log(`  ${'─'.repeat(25)}  ${'─'.repeat(15)}  ${'─'.repeat(chanWidth)}  ${'─'.repeat(10)}  ${'─'.repeat(6)}`)

    for (const ref of result.socialReferrals) {
      const chanLabel = ref.channelGroup === 'Paid Social' ? 'paid' : 'organic'
      console.log(
        `  ${ref.source.padEnd(25)}  ${ref.medium.padEnd(15)}  ${chanLabel.padEnd(chanWidth)}  ${String(ref.sessions).padEnd(10)}  ${formatPercent(ref.share)}`,
      )
    }
    console.log()
  }

  if (platformBlock) {
    printSocialPlatformRanking(platformBlock)
  }

  if (result.topPages.length > 0) {
    const pageWidth = Math.min(60, Math.max(15, ...result.topPages.map((r) => r.landingPage.length)))
    console.log(`  TOP LANDING PAGES`)
    console.log(`  ${'PAGE'.padEnd(pageWidth)}  ${'SESSIONS'.padEnd(10)}${'ORGANIC'.padEnd(10)}ORGANIC %`)
    console.log(`  ${'─'.repeat(pageWidth)}  ${'─'.repeat(10)}${'─'.repeat(10)}${'─'.repeat(9)}`)

    for (const row of result.topPages) {
      const page = row.landingPage.length > pageWidth ? row.landingPage.slice(0, pageWidth - 3) + '...' : row.landingPage
      console.log(
        `  ${page.padEnd(pageWidth)}  ${String(row.sessions).padEnd(10)}${String(row.organicSessions).padEnd(10)}${formatPercent(row.organicShare)}`,
      )
    }
  }

  if (result.lastSyncedAt) {
    console.log(`\n  Last synced: ${result.lastSyncedAt}`)
  }
}

type AiEngineLeads = GaMeasurementAnalysisDto['leads']['aiEngines']
type AiEngineLeadClass = AiEngineLeads['organic']

/** Why the lead rates are blank; `no-data` prints nothing because the block is empty. */
const AI_ENGINE_LEAD_RATE_NOTES: Record<AiEngineLeadRateUnavailableReason, string | null> = {
  'no-data': null,
  'sync-not-ready': 'the latest acquisition or lead sync failed, so sessions and lead events may cover different days; rerun the GA sync for lead rates.',
  'channel-leads-unfiltered': 'lead events are channel-level here, so host and path filters narrow sessions but not leads; rerun with --host-scope all and no --path-prefix for lead rates.',
  'paid-split-needs-landing-page': 'lead events are channel-level here, so the paid/organic split cannot read landing-page utm tags, and some AI sessions were paid only by those tags (counted as organic above); tag paid AI links with a paid utm_medium such as cpc for lead rates.',
  'sessions-behind-leads': 'stored lead events run past the last stored session date, so recent leads have no sessions to divide by; rerun the GA sync for lead rates.',
  'sessions-missing-on-lead-days': 'some days in this window have stored lead events but no stored sessions, so those leads have no sessions to divide by; rerun the GA sync with --days covering the window for lead rates.',
  'sessions-before-leads': 'this window starts before the first stored lead event, so sessions on the earlier days have no conversions to count; pick a window inside the lead history for rates.',
}

function hasAiEngineLeadRows(block: AiEngineLeadClass): boolean {
  return block.engines.length > 0 || block.unattributed.sources.length > 0
}

/** One row per AI engine, the unattributed AI channel rows, and the class total; each cell is one 30-day cohort. */
function printAiEngineLeadClass(heading: string, block: AiEngineLeadClass): void {
  const cell = (period: AiEngineLeadClass['periods'][number]) => (
    `${period.eventCount} / ${period.sessions}  ${formatPercent(period.leadRate)}`
  )
  const rows = [
    ...block.engines.map(engine => ({ label: engine.label, cells: engine.periods.map(cell) })),
    ...(block.unattributed.sources.length > 0
      ? [{ label: 'Other AI Assistant', cells: block.unattributed.periods.map(cell) }]
      : []),
    { label: 'All AI', cells: block.periods.map(cell) },
  ]
  const labelWidth = Math.max('ENGINE'.length, ...rows.map(row => row.label.length))
  const widths = block.periods.map((period, index) => Math.max(
    period.label.length,
    ...rows.map(row => row.cells[index]?.length ?? 0),
  ))
  const line = (label: string, cells: string[]) => (
    `    ${label.padEnd(labelWidth)}  ${cells.map((value, index) => value.padEnd(widths[index] ?? 0)).join('  ')}`.trimEnd()
  )
  console.log(`  ${heading} (lead events / AI sessions, lead rate)`)
  console.log(line('ENGINE', block.periods.map(period => period.label.toUpperCase())))
  for (const row of rows) console.log(line(row.label, row.cells))
}

/**
 * Which GA4 events count, and each one's latest-cohort total, so sales,
 * bookings and form leads read separately. A server older than
 * `leads.countedEvents` omits both fields.
 */
function printCountedEvents(leads: Partial<Pick<GaMeasurementAnalysisDto['leads'], 'countedEvents' | 'events'>>): void {
  const counted = leads.countedEvents
  if (counted) {
    const keyEvents = !counted.keyEventsEnabled
      ? 'not counted'
      : counted.keyEvents === null ? 'not read yet' : (counted.keyEvents.join(', ') || '(none marked in GA4)')
    console.log(`  Counted events: configured ${counted.configured.join(', ') || '(none)'}; GA4 key events ${keyEvents}`)
    if (counted.ignoredKeyEvents?.length) {
      console.log(`    Not counted (funnel or engagement steps): ${counted.ignoredKeyEvents.join(', ')}`)
    }
    if (counted.keyEventsError) console.log(`    Key event read failed: ${counted.keyEventsError}`)
  }
  for (const event of leads.events ?? []) {
    console.log(event.measured === false
      ? `    ${event.eventName} (${event.origin}): not synced yet`
      : `    ${event.eventName} (${event.origin}): ${event.periods.at(-1)?.eventCount ?? 0} in the latest cohort`)
  }
}

/**
 * Organic AI leads by engine, then paid AI clicks only when there are any, then why rates are blank.
 * A server older than `leads.aiEngines` omits the block, so there is nothing to print.
 */
function printAiEngineLeads(aiEngines: AiEngineLeads | undefined): void {
  if (!aiEngines) return
  if (aiEngines.organic.periods.length === 0) return
  if (!hasAiEngineLeadRows(aiEngines.organic) && !hasAiEngineLeadRows(aiEngines.paid)) {
    console.log('  Leads by AI engine: no AI engine sessions or lead events in this window')
    return
  }
  printAiEngineLeadClass('Leads by AI engine, organic', aiEngines.organic)
  if (hasAiEngineLeadRows(aiEngines.paid)) {
    printAiEngineLeadClass('Leads by AI engine, paid clicks', aiEngines.paid)
  }
  const note = aiEngines.leadRateUnavailableReason === null
    ? null
    : AI_ENGINE_LEAD_RATE_NOTES[aiEngines.leadRateUnavailableReason]
  if (note) console.log(`    Note: ${note}`)
}

export async function gaMeasurementAnalysis(project: string, opts?: {
  window?: string
  hostScope?: string
  pathPrefix?: string
  limit?: number
  format?: string
}): Promise<void> {
  const client = getClient()
  const params: Record<string, string> = {}
  if (opts?.window) params.window = opts.window
  if (opts?.hostScope) params.hostScope = opts.hostScope
  if (opts?.pathPrefix) params.pathPrefix = opts.pathPrefix
  if (opts?.limit !== undefined) params.limit = String(opts.limit)
  const result: GaMeasurementAnalysisDto = await client.gaMeasurementAnalysis(
    project,
    Object.keys(params).length > 0 ? params : undefined,
  )

  if (isMachineFormat(opts?.format)) {
    printJson(result)
    return
  }

  console.log(`GA4 Measurement Analysis for "${project}" (${result.window})\n`)
  console.log(`  Acquisition: ${result.acquisition.status}`)
  if (result.acquisition.error) console.log(`    Error: ${result.acquisition.error}`)
  for (const period of result.acquisition.periods) {
    console.log(`    ${period.label.padEnd(8)} ${period.sessions} sessions  ${period.startDate} to ${period.endDate}`)
  }
  if (result.acquisition.channels.length > 0) {
    console.log('  Native channels (latest cohort)')
    for (const channel of result.acquisition.channels) {
      console.log(`    ${channel.channelGroup}: ${channel.periods.at(-1)?.sessions ?? 0}`)
    }
  }

  console.log(`  Leads: ${result.leads.status}${result.leads.attributionScope ? ` (${result.leads.attributionScope} attribution)` : ''}`)
  if (result.leads.error) console.log(`    Error: ${result.leads.error}`)
  for (const period of result.leads.periods) {
    console.log(`    ${period.label.padEnd(8)} ${period.eventCount} leads  ${period.startDate} to ${period.endDate}`)
  }
  printCountedEvents(result.leads)
  printAiEngineLeads(result.leads.aiEngines)

  console.log(`  Search demand: ${result.searchDemand.status}`)
  for (const period of result.searchDemand.periods) {
    console.log(`    ${period.label.padEnd(8)} ${period.propertyClicks} clicks / ${period.propertyImpressions} impressions  (${period.brandedClicks} branded clicks / ${period.brandedImpressions} branded impressions; ${period.nonBrandedClicks} reported non-brand clicks / ${period.nonBrandedImpressions} reported non-brand impressions; ${period.unreportedClicks} unreported clicks / ${period.unreportedImpressions} unreported impressions)`)
  }
  if (!result.leads.hostAndPathFiltersApplied && result.leads.attributionScope === 'channel') {
    console.log('  Note: lead attribution is channel-level; host and path filters do not apply to leads.')
  }
}

export async function gaAiReferralHistory(project: string, opts?: GaRangeOptions): Promise<void> {
  const client = getClient()
  const result: GA4AiReferralHistoryEntry[] = await client.gaAiReferralHistory(project, rangeParams(opts))

  if (opts?.format === 'json') {
    printJson(result)
    return
  } else if (opts?.format === 'jsonl') {
    // One self-contained referral-day per line; prepend the envelope context
    // (project + the range asked for) so a line lifted out still says what it covers.
    emitJsonl(result.map(row => ({ project, window: opts?.window, startDate: opts?.startDate, endDate: opts?.endDate, ...row })))
    return
  }

  if (result.length === 0) {
    console.log(`No AI referral history.${isRangeScoped(opts) ? ' Try a wider range, or omit --window / --start / --end.' : ' Run "canonry ga sync <project>" first.'}`)
    return
  }

  const dateWidth = 12
  const sourceWidth = Math.min(30, Math.max(10, ...result.map((r) => r.source.length)))
  const attrWidth = 12
  console.log(`GA4 AI Referral History for "${project}":\n`)
  console.log(`  ${'DATE'.padEnd(dateWidth)}  ${'SOURCE'.padEnd(sourceWidth)}  ${'ATTRIBUTION'.padEnd(attrWidth)}  ${'SESSIONS'.padEnd(10)}`)
  console.log(`  ${'─'.repeat(dateWidth)}  ${'─'.repeat(sourceWidth)}  ${'─'.repeat(attrWidth)}  ${'─'.repeat(10)}`)
  for (const row of result) {
    const dimLabel = row.sourceDimension === 'first_user' ? 'first-visit' : row.sourceDimension === 'manual_utm' ? 'utm' : 'session'
    console.log(
      `  ${row.date.padEnd(dateWidth)}  ${row.source.padEnd(sourceWidth)}  ${dimLabel.padEnd(attrWidth)}  ${String(row.sessions).padEnd(10)}`,
    )
  }
}

/** One row per engine or platform group, with how many source rows it folds. */
type SocialPlatformPerformance = NonNullable<GaTrafficResponse['socialPlatformPerformance']>

/** Why the social platform rates are blank. */
const SOCIAL_PLATFORM_RATE_NOTES: Record<NonNullable<SocialPlatformPerformance['conversionRateUnavailableReason']>, string> = {
  'no-data': 'no conversion events are measured for this project, so platforms are not ranked.',
  'sync-not-ready': 'the latest GA4 sessions or conversions sync did not succeed, so rates are hidden until both are current; rerun the GA sync.',
  'channel-leads-unfiltered': 'conversions cannot follow a host or path filter here, so rates are hidden.',
  'paid-split-needs-landing-page': 'the paid and organic split needs landing pages GA4 did not report, so rates are hidden.',
  'sessions-behind-leads': 'stored conversions run past the last stored sessions, so rates are hidden until the GA4 sync catches up.',
  'sessions-missing-on-lead-days': 'some days have conversions but no stored sessions, so rates are hidden; rerun the GA sync with --days covering the window.',
  'sessions-before-leads': 'this window starts before conversions were first stored, so rates are hidden; pick a shorter window.',
}

/**
 * Social and creator platforms across every GA4 channel, in the server's rank
 * order (platforms the server did not rank follow in its sessions order).
 * Every figure is the server's; nothing here divides.
 */
function printSocialPlatformRanking(block: SocialPlatformPerformance): void {
  const rows = [
    ...block.platforms.filter(row => row.rank !== null).sort((a, b) => a.rank! - b.rank!),
    ...block.platforms.filter(row => row.rank === null),
  ]
  const labelWidth = Math.min(30, Math.max('PLATFORM'.length, 'Whole site'.length, ...rows.map(row => row.label.length)))
  const count = (value: number | null) => (value === null ? '—' : String(value))
  console.log('  SOCIAL PLATFORMS BY CONVERSIONS (every GA4 channel)')
  console.log(`  Counted events: ${block.countedEventNames.length > 0 ? block.countedEventNames.join(', ') : 'none'}. Ranked from ${block.minSessions.toLocaleString('en-US')} sessions.`)
  console.log(`  ${'RANK'.padEnd(6)}${'PLATFORM'.padEnd(labelWidth)}  ${'SESSIONS'.padEnd(10)}${'PAID'.padEnd(9)}${'CONVERSIONS'.padEnd(13)}PER 1K`)
  console.log(`  ${'─'.repeat(4)}  ${'─'.repeat(labelWidth)}  ${'─'.repeat(10)}${'─'.repeat(9)}${'─'.repeat(13)}${'─'.repeat(6)}`)
  for (const row of rows) {
    const label = row.label.length > labelWidth ? row.label.slice(0, labelWidth - 3) + '...' : row.label
    const rank = row.rank === null ? '-' : String(row.rank)
    const note = !row.enoughSessions && block.conversionRateAvailable ? '  too few sessions' : ''
    console.log(
      `  ${rank.padEnd(6)}${label.padEnd(labelWidth)}  ${String(row.sessions).padEnd(10)}${String(row.paidSessions).padEnd(9)}${count(row.conversions).padEnd(13)}${row.conversionsPerThousandSessionsDisplay}${note}`,
    )
  }
  console.log(
    `  ${''.padEnd(6)}${'Whole site'.padEnd(labelWidth)}  ${count(block.site.sessions).padEnd(10)}${''.padEnd(9)}${count(block.site.conversions).padEnd(13)}${block.site.conversionsPerThousandSessionsDisplay}`,
  )
  if (block.conversionRateUnavailableReason) {
    console.log(`  Note: ${SOCIAL_PLATFORM_RATE_NOTES[block.conversionRateUnavailableReason]}`)
  }
  console.log()
}

function printReferralGroups(
  heading: string,
  column: string,
  groups: ReadonlyArray<{ label: string; sessions: number; organicSessions: number; paidSessions: number; share: number; sources: readonly unknown[] }>,
): void {
  const labelWidth = Math.min(30, Math.max(column.length, ...groups.map(group => group.label.length)))
  console.log(`  ${heading}`)
  console.log(`  ${column.padEnd(labelWidth)}  ${'SESSIONS'.padEnd(10)}${'ORGANIC'.padEnd(9)}${'PAID'.padEnd(8)}${'SHARE'.padEnd(8)}SOURCES`)
  console.log(`  ${'─'.repeat(labelWidth)}  ${'─'.repeat(10)}${'─'.repeat(9)}${'─'.repeat(8)}${'─'.repeat(8)}${'─'.repeat(7)}`)
  for (const group of groups) {
    const label = group.label.length > labelWidth ? group.label.slice(0, labelWidth - 3) + '...' : group.label
    console.log(
      `  ${label.padEnd(labelWidth)}  ${String(group.sessions).padEnd(10)}${String(group.organicSessions).padEnd(9)}${String(group.paidSessions).padEnd(8)}${formatPercent(group.share).padEnd(8)}${group.sources.length}`,
    )
  }
  console.log()
}

export async function gaAiReferralDaily(project: string, opts?: GaRangeOptions): Promise<void> {
  const client = getClient()
  const result: GA4AiReferralDailyDto = await client.gaAiReferralDaily(project, rangeParams(opts))

  if (opts?.format === 'json') {
    printJson(result)
    return
  } else if (opts?.format === 'jsonl') {
    // One self-contained day per line; prepend the envelope context (project +
    // the range asked for) so a line lifted out still says what it covers.
    emitJsonl(result.days.map(day => ({ project, window: opts?.window, startDate: opts?.startDate, endDate: opts?.endDate, ...day })))
    return
  }

  if (result.days.length === 0) {
    console.log(`No AI referral sessions.${isRangeScoped(opts) ? ' Try a wider range, or omit --window / --start / --end.' : ' Run "canonry ga sync <project>" first.'}`)
    return
  }

  // Sessions only. GA counts users DISTINCT at the grain it was asked for, and
  // these rows are keyed down to the landing page, so there is no user count
  // that can be added up truthfully here. See ga4AiReferralDailyDtoSchema.
  const dateWidth = 12
  const sourceWidth = Math.min(30, Math.max(10, ...result.sources.map((s) => s.length)))
  console.log(`GA4 AI Referral Sessions per Day for "${project}":\n`)
  console.log(`  ${'DATE'.padEnd(dateWidth)}  ${'SOURCE'.padEnd(sourceWidth)}  ${'SESSIONS'.padEnd(10)}${'PAID'.padEnd(8)}${'ORGANIC'.padEnd(9)}`)
  console.log(`  ${'─'.repeat(dateWidth)}  ${'─'.repeat(sourceWidth)}  ${'─'.repeat(10)}${'─'.repeat(8)}${'─'.repeat(9)}`)
  for (const day of result.days) {
    for (const entry of day.bySource) {
      console.log(
        `  ${day.date.padEnd(dateWidth)}  ${entry.source.padEnd(sourceWidth)}  ${String(entry.sessions).padEnd(10)}${String(entry.paidSessions).padEnd(8)}${String(entry.organicSessions).padEnd(9)}`,
      )
    }
  }
  console.log(`\n  Total: ${result.totalSessions} sessions (${result.totalPaidSessions} paid, ${result.totalOrganicSessions} organic)`)
  if (result.byEngine && result.byEngine.series.length > 0) {
    const folded = result.byEngine.otherCount > 0 ? ` (Other folds ${result.byEngine.otherCount})` : ''
    console.log(`  By engine${folded}: ${result.byEngine.series.map(series => `${series.label} ${series.sessions}`).join(' · ')}`)
  }
}

export async function gaSocialReferralHistory(project: string, opts?: GaRangeOptions): Promise<void> {
  const client = getClient()
  const result: GA4SocialReferralHistoryEntry[] = await client.gaSocialReferralHistory(project, rangeParams(opts))

  if (opts?.format === 'json') {
    printJson(result)
    return
  } else if (opts?.format === 'jsonl') {
    // One self-contained referral-day per line; prepend the envelope context
    // (project + the range asked for) so a line lifted out still says what it covers.
    emitJsonl(result.map(row => ({ project, window: opts?.window, startDate: opts?.startDate, endDate: opts?.endDate, ...row })))
    return
  }

  if (result.length === 0) {
    console.log(`No social referral history.${isRangeScoped(opts) ? ' Try a wider range, or omit --window / --start / --end.' : ' Run "canonry ga sync <project>" first.'}`)
    return
  }

  const dateWidth = 12
  const sourceWidth = Math.min(30, Math.max(10, ...result.map((r) => r.source.length)))
  const chanWidth = 12
  console.log(`GA4 Social Referral History for "${project}":\n`)
  console.log(`  ${'DATE'.padEnd(dateWidth)}  ${'SOURCE'.padEnd(sourceWidth)}  ${'CHANNEL'.padEnd(chanWidth)}  ${'SESSIONS'.padEnd(10)}${'USERS'.padEnd(8)}`)
  console.log(`  ${'─'.repeat(dateWidth)}  ${'─'.repeat(sourceWidth)}  ${'─'.repeat(chanWidth)}  ${'─'.repeat(10)}${'─'.repeat(8)}`)
  for (const row of result) {
    const chanLabel = row.channelGroup === 'Paid Social' ? 'paid' : 'organic'
    console.log(
      `  ${row.date.padEnd(dateWidth)}  ${row.source.padEnd(sourceWidth)}  ${chanLabel.padEnd(chanWidth)}  ${String(row.sessions).padEnd(10)}${String(row.users).padEnd(8)}`,
    )
  }
}

export async function gaOverview(project: string, opts?: { window?: string; format?: string }): Promise<void> {
  const window = opts?.window
  if (window !== undefined && !isGaOverviewWindow(window)) {
    throw usageError(`Invalid --window "${window}": the GA4 overview supports 7d, 30d, 90d or 180d.`)
  }
  const client = getClient()
  const result: GaOverviewResponse = await client.gaOverview(project, window)

  if (opts?.format === 'json') {
    printJson(result)
    return
  } else if (opts?.format === 'jsonl') {
    // An object command: `jsonl` is its JSON document on one line.
    printJsonLine(result)
    return
  }

  const span = (period: GaOverviewResponse['current']) =>
    period.startDate && period.endDate ? `${period.startDate} to ${period.endDate}` : 'not synced'
  console.log(`GA4 overview for "${project}", ${span(result.current)} vs ${span(result.previous)}:\n`)
  if (result.syncedAt === null) {
    console.log('No GA4 overview figures yet. Run "canonry ga sync <project>" to fetch them.')
    return
  }

  const labelWidth = Math.max(...GA_OVERVIEW_METRIC_ORDER.map(key => GA_OVERVIEW_METRICS[key].label.length)) + 2
  console.log(`  ${'METRIC'.padEnd(labelWidth)}${'THIS PERIOD'.padStart(14)}${'PREVIOUS'.padStart(14)}${'CHANGE'.padStart(10)}`)
  console.log(`  ${'─'.repeat(labelWidth)}${'─'.repeat(14)}${'─'.repeat(14)}${'─'.repeat(10)}`)
  for (const key of GA_OVERVIEW_METRIC_ORDER) {
    const change = result.changePct[key]
    console.log(
      `  ${GA_OVERVIEW_METRICS[key].label.padEnd(labelWidth)}`
      + `${formatGaOverviewValue(key, result.totals[key]).padStart(14)}`
      + `${formatGaOverviewValue(key, result.previousTotals[key]).padStart(14)}`
      + `${(change === null ? '—' : formatSignedPercent(change, RatioUnits.percent)).padStart(10)}`,
    )
  }
}

export async function gaSessionHistory(project: string, opts?: GaRangeOptions): Promise<void> {
  const client = getClient()
  const result: GA4SessionHistoryEntry[] = await client.gaSessionHistory(project, rangeParams(opts))

  if (opts?.format === 'json') {
    printJson(result)
    return
  } else if (opts?.format === 'jsonl') {
    // One self-contained session-day per line; prepend the envelope context
    // (project + the range asked for) so a line lifted out still says what it covers.
    emitJsonl(result.map(row => ({ project, window: opts?.window, startDate: opts?.startDate, endDate: opts?.endDate, ...row })))
    return
  }

  if (result.length === 0) {
    console.log(`No session history.${isRangeScoped(opts) ? ' Try a wider range, or omit --window / --start / --end.' : ' Run "canonry ga sync <project>" first.'}`)
    return
  }

  const dateWidth = 12
  console.log(`GA4 Session History for "${project}":\n`)
  console.log(`  ${'DATE'.padEnd(dateWidth)}  ${'SESSIONS'.padEnd(10)}${'ORGANIC'.padEnd(10)}${'USERS'.padEnd(8)}`)
  console.log(`  ${'─'.repeat(dateWidth)}  ${'─'.repeat(10)}${'─'.repeat(10)}${'─'.repeat(8)}`)
  for (const row of result) {
    // Mark days whose user count is the older per-page sum so a mixed series
    // never reads as one consistent measurement.
    const users = row.usersSource === 'deduplicated' ? String(row.users) : `${row.users}*`
    console.log(
      `  ${row.date.padEnd(dateWidth)}  ${String(row.sessions).padEnd(10)}${String(row.organicSessions).padEnd(10)}${users.padEnd(8)}`,
    )
  }
  if (result.some((row) => row.usersSource !== 'deduplicated')) {
    console.log('\n  * Visitor count is approximate — it adds up each page a visitor landed on,')
    console.log('    so someone who read several pages is counted more than once. Run')
    console.log(`    "canonry ga sync ${project}" to replace these with exact counts.`)
  }
}

export async function gaCoverage(project: string, format?: string): Promise<void> {
  const client = getClient()
  const result: GaCoverageResponse = await client.gaCoverage(project)

  if (format === 'json') {
    printJson(result)
    return
  } else if (format === 'jsonl') {
    // One self-contained page per line; prepend `project` so a line lifted out
    // of the envelope still says which project it covers.
    emitJsonl(result.pages.map(row => ({ project, ...row })))
    return
  }

  if (result.pages.length === 0) {
    console.log('No GA4 coverage data. Run "canonry ga sync <project>" first.')
    return
  }

  console.log(`GA4 Page Coverage (${result.pages.length} pages with traffic):\n`)

  const pageWidth = Math.min(60, Math.max(15, ...result.pages.map((r) => r.landingPage.length)))
  console.log(`  ${'LANDING PAGE'.padEnd(pageWidth)}  ${'SESSIONS'.padEnd(10)}${'ORGANIC'.padEnd(10)}${'USERS'.padEnd(8)}`)
  console.log(`  ${'─'.repeat(pageWidth)}  ${'─'.repeat(10)}${'─'.repeat(10)}${'─'.repeat(8)}`)

  for (const row of result.pages) {
    const page = row.landingPage.length > pageWidth ? row.landingPage.slice(0, pageWidth - 3) + '...' : row.landingPage
    console.log(
      `  ${page.padEnd(pageWidth)}  ${String(row.sessions).padEnd(10)}${String(row.organicSessions).padEnd(10)}${String(row.users).padEnd(8)}`,
    )
  }
}

/**
 * A server trend change, a 0..100 relative change (`15` = +15%), with its
 * sign; `n/a` when there was no prior period to compare.
 */
function fmtTrend(pct: number | null): string {
  return pct === null ? 'n/a' : `${pct >= 0 ? '+' : ''}${formatPercent(pct, 'percent')}`
}

/**
 * A biggest mover's change, stated the way the server's `changeBasis` says: a
 * source with no prior sessions is `new` (a change from zero has no
 * percentage, so never "+100%"), a base too small for a percentage shows the
 * signed session change, and otherwise the percent change.
 */
function fmtMoverChange(mover: GaSourceMover): string {
  switch (mover.changeBasis) {
    case GaMoverChangeBases.new:
      return 'new'
    case GaMoverChangeBases['small-base']:
      return `${mover.changeSessions > 0 ? '+' : ''}${mover.changeSessions} sessions`
    case GaMoverChangeBases.percent:
      return fmtTrend(mover.changePct)
  }
}

/**
 * The one line that makes every percentage below it readable.
 *
 * Printed ABOVE the numbers, never as a footer: a reader who meets "Direct 69%"
 * first has already formed a view of the business by the time a trailing line
 * tells them what period it covers. Returns null only when the window is
 * genuinely open-ended, in which case there is no span to state.
 */
function windowLine(traffic: GaTrafficResponse): string | null {
  if (!traffic.windowStart || !traffic.windowEnd) return null
  const span = traffic.windowDays === null ? '' : ` (${traffic.windowDays} days)`
  return `  Window: ${traffic.windowStart} to ${traffic.windowEnd}${span}`
}

export async function gaSocialReferralSummary(project: string, opts?: { trend?: boolean; format?: string }): Promise<void> {
  const client = getClient()
  const traffic: GaTrafficResponse = await client.gaTraffic(project)

  if (opts?.trend) {
    const trend: GaSocialReferralTrendResponse = await client.gaSocialReferralTrend(project)
    if (isMachineFormat(opts.format)) {
      printJson({
        socialSessions: traffic.socialSessions,
        totalSessions: traffic.totalSessions,
        socialSharePct: traffic.socialSharePct,
        windowStart: traffic.windowStart,
        windowEnd: traffic.windowEnd,
        windowDays: traffic.windowDays,
        topSources: traffic.socialReferrals.slice(0, 5).map((r) => ({ source: r.source, sessions: r.sessions, channel: r.channelGroup })),
        trend: trend,
      })
      return
    }

    console.log(`Social Traffic Summary for "${project}"\n`)
    const trendWindow = windowLine(traffic)
    if (trendWindow) console.log(`${trendWindow}\n`)
    console.log(`  Sessions: ${traffic.socialSessions} (${traffic.socialSharePctDisplay} of ${traffic.totalSessions} total)`)
    console.log()

    console.log(`  7d trend:  ${fmtTrend(trend.trend7dPct)} (${trend.socialSessions7d} vs ${trend.socialSessionsPrev7d})`)
    console.log(`  30d trend: ${fmtTrend(trend.trend30dPct)} (${trend.socialSessions30d} vs ${trend.socialSessionsPrev30d})`)
    if (trend.biggestMover) {
      const m = trend.biggestMover
      console.log(`  Mover:     ${m.source} (${fmtMoverChange(m)}, ${m.sessionsPrev7d}→${m.sessions7d})`)
    }
    console.log()

    if (traffic.socialReferrals.length > 0) {
      console.log('  TOP SOURCES')
      for (const ref of traffic.socialReferrals.slice(0, 5)) {
        const chanLabel = ref.channelGroup === 'Paid Social' ? 'paid' : 'organic'
        console.log(`    ${ref.source.padEnd(20)} ${String(ref.sessions).padEnd(8)} sessions  (${chanLabel})`)
      }
    }
    return
  }

  if (isMachineFormat(opts?.format)) {
    printJson({
      socialSessions: traffic.socialSessions,
      totalSessions: traffic.totalSessions,
      socialSharePct: traffic.socialSharePct,
      windowStart: traffic.windowStart,
      windowEnd: traffic.windowEnd,
      windowDays: traffic.windowDays,
      topSources: traffic.socialReferrals.slice(0, 5).map((r) => ({ source: r.source, sessions: r.sessions, channel: r.channelGroup })),
    })
    return
  }

  console.log(`Social Traffic Summary for "${project}"\n`)
  const socialWindow = windowLine(traffic)
  if (socialWindow) console.log(`${socialWindow}\n`)
  console.log(`  Sessions: ${traffic.socialSessions} (${traffic.socialSharePctDisplay} of ${traffic.totalSessions} total)`)
  if (traffic.socialReferrals.length > 0) {
    console.log()
    console.log('  TOP SOURCES')
    for (const ref of traffic.socialReferrals.slice(0, 5)) {
      const chanLabel = ref.channelGroup === 'Paid Social' ? 'paid' : 'organic'
      console.log(`    ${ref.source.padEnd(20)} ${String(ref.sessions).padEnd(8)} sessions  (${chanLabel})`)
    }
  }
}

export async function gaAttribution(project: string, opts?: { trend?: boolean; format?: string }): Promise<void> {
  const client = getClient()
  const traffic: GaTrafficResponse = await client.gaTraffic(project)

  if (opts?.trend) {
    const trend: GaAttributionTrendResponse = await client.gaAttributionTrend(project)

    if (isMachineFormat(opts.format)) {
      printJson({
        totalSessions: traffic.totalSessions,
        totalUsers: traffic.totalUsers,
        organicSessions: traffic.totalOrganicSessions,
        aiSessions: traffic.aiSessionsDeduped,
        paidAiSessions: traffic.paidAiSessionsDeduped,
        organicAiSessions: traffic.organicAiSessionsDeduped,
        aiSessionsBySession: traffic.aiSessionsBySession,
        paidAiSessionsBySession: traffic.paidAiSessionsBySession,
        organicAiSessionsBySession: traffic.organicAiSessionsBySession,
        socialSessions: traffic.socialSessions,
        directSessions: traffic.totalDirectSessions,
        aiSharePct: traffic.aiSharePct,
        aiSharePctBySession: traffic.aiSharePctBySession,
        paidAiSharePct: traffic.paidAiSharePct,
        paidAiSharePctBySession: traffic.paidAiSharePctBySession,
        organicAiSharePct: traffic.organicAiSharePct,
        organicAiSharePctBySession: traffic.organicAiSharePctBySession,
        socialSharePct: traffic.socialSharePct,
        organicSharePct: traffic.organicSharePct,
        directSharePct: traffic.directSharePct,
        organicSharePctDisplay: traffic.organicSharePctDisplay,
        aiSharePctDisplay: traffic.aiSharePctDisplay,
        aiSharePctBySessionDisplay: traffic.aiSharePctBySessionDisplay,
        paidAiSharePctDisplay: traffic.paidAiSharePctDisplay,
        paidAiSharePctBySessionDisplay: traffic.paidAiSharePctBySessionDisplay,
        organicAiSharePctDisplay: traffic.organicAiSharePctDisplay,
        organicAiSharePctBySessionDisplay: traffic.organicAiSharePctBySessionDisplay,
        socialSharePctDisplay: traffic.socialSharePctDisplay,
        directSharePctDisplay: traffic.directSharePctDisplay,
        otherSessions: traffic.otherSessions,
        otherSharePct: traffic.otherSharePct,
        otherSharePctDisplay: traffic.otherSharePctDisplay,
        channelBreakdown: traffic.channelBreakdown,
        aiReferrals: traffic.aiReferrals,
        aiReferralLandingPages: traffic.aiReferralLandingPages,
        socialReferrals: traffic.socialReferrals,
        windowStart: traffic.windowStart,
        windowEnd: traffic.windowEnd,
        windowDays: traffic.windowDays,
        trend,
      })
      return
    }

    if (traffic.totalSessions === 0) {
      console.log('No GA4 traffic data. Run "canonry ga sync <project>" first.')
      return
    }

    console.log(`GA4 Attribution Overview for "${project}"\n`)
    const trendWindow = windowLine(traffic)
    if (trendWindow) console.log(`${trendWindow}\n`)
    console.log(`  Total Sessions:   ${traffic.totalSessions}`)
    console.log(`  Total Users:      ${traffic.totalUsers ?? 'unavailable for this range'}`)
    console.log()
    // Share cells are six wide, the widest formatPercent value (`>99.9%`), so every row
    // starts its trend columns under these headings, the Total row included.
    console.log(`  CHANNEL BREAKDOWN${' '.repeat(20)}7d trend     30d trend`)
    console.log(`    Organic Search: ${String(traffic.channelBreakdown.organic.sessions).padEnd(6)} (${traffic.channelBreakdown.organic.sharePctDisplay.padStart(6)})    ${fmtTrend(trend.organic.trend7dPct).padEnd(12)} ${fmtTrend(trend.organic.trend30dPct)}`)
    console.log(`    Social:         ${String(traffic.channelBreakdown.social.sessions).padEnd(6)} (${traffic.channelBreakdown.social.sharePctDisplay.padStart(6)})    ${fmtTrend(trend.social.trend7dPct).padEnd(12)} ${fmtTrend(trend.social.trend30dPct)}`)
    console.log(`    Direct:         ${String(traffic.channelBreakdown.direct.sessions).padEnd(6)} (${traffic.channelBreakdown.direct.sharePctDisplay.padStart(6)})    ${fmtTrend(trend.direct.trend7dPct).padEnd(12)} ${fmtTrend(trend.direct.trend30dPct)}`)
    console.log(`    AI Referrals:   ${String(traffic.channelBreakdown.ai.sessions).padEnd(6)} (${traffic.channelBreakdown.ai.sharePctDisplay.padStart(6)})    ${fmtTrend(trend.ai.trend7dPct).padEnd(12)} ${fmtTrend(trend.ai.trend30dPct)}  (lower bound — sessionSource only; referrer-stripped traffic falls under Direct)`)
    if (traffic.paidAiSessionsBySession > 0) {
      console.log(`      Paid AI:      ${String(traffic.paidAiSessionsBySession).padEnd(6)} (${traffic.paidAiSharePctBySessionDisplay.padStart(6)})`)
    }
    console.log(`    Other:          ${String(traffic.channelBreakdown.other.sessions).padEnd(6)} (${traffic.channelBreakdown.other.sharePctDisplay.padStart(6)})`)
    console.log(`    ─────────────────────────────────────────────────────`)
    console.log(`    Total:          ${String(traffic.totalSessions).padEnd(6)}${' '.repeat(13)}${fmtTrend(trend.total.trend7dPct).padEnd(12)} ${fmtTrend(trend.total.trend30dPct)}`)

    if (trend.aiBiggestMover) {
      const m = trend.aiBiggestMover
      console.log(`\n  AI Mover:     ${m.source} (${fmtMoverChange(m)}, ${m.sessionsPrev7d}→${m.sessions7d} sessions/7d)`)
    }
    if (trend.socialBiggestMover) {
      const m = trend.socialBiggestMover
      console.log(`  Social Mover: ${m.source} (${fmtMoverChange(m)}, ${m.sessionsPrev7d}→${m.sessions7d} sessions/7d)`)
    }

    if (traffic.lastSyncedAt) {
      console.log(`\n  Last synced: ${traffic.lastSyncedAt}`)
    }
    return
  }

  if (isMachineFormat(opts?.format)) {
    printJson({
      totalSessions: traffic.totalSessions,
      totalUsers: traffic.totalUsers,
      organicSessions: traffic.totalOrganicSessions,
      aiSessions: traffic.aiSessionsDeduped,
      paidAiSessions: traffic.paidAiSessionsDeduped,
      organicAiSessions: traffic.organicAiSessionsDeduped,
      aiSessionsBySession: traffic.aiSessionsBySession,
      paidAiSessionsBySession: traffic.paidAiSessionsBySession,
      organicAiSessionsBySession: traffic.organicAiSessionsBySession,
      socialSessions: traffic.socialSessions,
      directSessions: traffic.totalDirectSessions,
      aiSharePct: traffic.aiSharePct,
      aiSharePctBySession: traffic.aiSharePctBySession,
      paidAiSharePct: traffic.paidAiSharePct,
      paidAiSharePctBySession: traffic.paidAiSharePctBySession,
      organicAiSharePct: traffic.organicAiSharePct,
      organicAiSharePctBySession: traffic.organicAiSharePctBySession,
      socialSharePct: traffic.socialSharePct,
      organicSharePct: traffic.organicSharePct,
      directSharePct: traffic.directSharePct,
      organicSharePctDisplay: traffic.organicSharePctDisplay,
      aiSharePctDisplay: traffic.aiSharePctDisplay,
      aiSharePctBySessionDisplay: traffic.aiSharePctBySessionDisplay,
      paidAiSharePctDisplay: traffic.paidAiSharePctDisplay,
      paidAiSharePctBySessionDisplay: traffic.paidAiSharePctBySessionDisplay,
      organicAiSharePctDisplay: traffic.organicAiSharePctDisplay,
      organicAiSharePctBySessionDisplay: traffic.organicAiSharePctBySessionDisplay,
      socialSharePctDisplay: traffic.socialSharePctDisplay,
      directSharePctDisplay: traffic.directSharePctDisplay,
      otherSessions: traffic.otherSessions,
      otherSharePct: traffic.otherSharePct,
      otherSharePctDisplay: traffic.otherSharePctDisplay,
      channelBreakdown: traffic.channelBreakdown,
      aiReferrals: traffic.aiReferrals,
      aiReferralLandingPages: traffic.aiReferralLandingPages,
      socialReferrals: traffic.socialReferrals,
      windowStart: traffic.windowStart,
      windowEnd: traffic.windowEnd,
      windowDays: traffic.windowDays,
      periodStart: traffic.periodStart,
      periodEnd: traffic.periodEnd,
    })
    return
  }

  if (traffic.totalSessions === 0) {
    console.log('No GA4 traffic data. Run "canonry ga sync <project>" first.')
    return
  }

  console.log(`GA4 Attribution Overview for "${project}"\n`)
  const attributionWindow = windowLine(traffic)
  if (attributionWindow) console.log(`${attributionWindow}\n`)
  console.log(`  Total Sessions:   ${traffic.totalSessions}`)
  console.log(`  Total Users:      ${traffic.totalUsers ?? 'unavailable for this range'}`)
  console.log()
  console.log('  CHANNEL BREAKDOWN')
  console.log(`    Organic Search: ${traffic.channelBreakdown.organic.sessions} sessions (${traffic.channelBreakdown.organic.sharePctDisplay})`)
  console.log(`    Social:         ${traffic.channelBreakdown.social.sessions} sessions (${traffic.channelBreakdown.social.sharePctDisplay})`)
  console.log(`    Direct:         ${traffic.channelBreakdown.direct.sessions} sessions (${traffic.channelBreakdown.direct.sharePctDisplay})`)
  console.log(`    AI Referrals:   ${traffic.channelBreakdown.ai.sessions} sessions (${traffic.channelBreakdown.ai.sharePctDisplay})  (lower bound — sessionSource only; referrer-stripped traffic falls under Direct)`)
  if (traffic.paidAiSessionsBySession > 0) {
    console.log(`      Paid AI:      ${traffic.paidAiSessionsBySession} sessions (${traffic.paidAiSharePctBySessionDisplay})`)
  }
  console.log(`    Other:          ${traffic.channelBreakdown.other.sessions} sessions (${traffic.channelBreakdown.other.sharePctDisplay})`)

  if (traffic.aiReferrals.length > 0) {
    console.log()
    console.log('  AI SOURCES')
    for (const ref of traffic.aiReferrals.slice(0, 10)) {
      const dimLabel = ref.sourceDimension === 'first_user' ? 'first-visit' : ref.sourceDimension === 'manual_utm' ? 'utm' : 'session'
      const classLabel = ref.trafficClass === 'paid' ? 'paid' : 'organic'
      console.log(`    ${ref.source.padEnd(25)} ${String(ref.sessions).padEnd(8)} sessions  (${classLabel}, ${dimLabel})`)
    }
  }

  if (traffic.aiReferralLandingPages.length > 0) {
    console.log()
    console.log('  AI LANDING PAGES')
    for (const row of traffic.aiReferralLandingPages.slice(0, 10)) {
      const dimLabel = row.sourceDimension === 'first_user' ? 'first-visit' : row.sourceDimension === 'manual_utm' ? 'utm' : 'session'
      const page = row.landingPage.length > 30 ? row.landingPage.slice(0, 27) + '...' : row.landingPage
      const source = row.source.length > 22 ? row.source.slice(0, 19) + '...' : row.source
      console.log(`    ${page.padEnd(30)} ${source.padEnd(22)} ${String(row.sessions).padEnd(8)} sessions  (${dimLabel})`)
    }
  }

  if (traffic.socialReferrals.length > 0) {
    console.log()
    console.log('  SOCIAL SOURCES')
    for (const ref of traffic.socialReferrals.slice(0, 10)) {
      const chanLabel = ref.channelGroup === 'Paid Social' ? 'paid' : 'organic'
      console.log(`    ${ref.source.padEnd(25)} ${String(ref.sessions).padEnd(8)} sessions  (${chanLabel})`)
    }
  }

  if (traffic.lastSyncedAt) {
    console.log(`\n  Last synced: ${traffic.lastSyncedAt}`)
  }
}
