import { readFileSync } from 'node:fs'
import { describeError, validationError, gbpLocalPostCreateSchema, gbpReviewReplyRequestSchema, gbpReviewReplyLookupSchema, shellQuote } from '@canonry/canonry-contracts'
import type { GbpAccountListResponse, GbpLocationListResponse, GbpSummaryDto } from '@canonry/canonry-contracts'
import { formatGbpMetricLabel, formatPercent } from '@canonry/canonry-contracts'
import type { GbpLocationDto } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat } from '../cli-error.js'
import { printJson } from '../cli-output.js'

function getClient() {
  return createApiClient()
}

function formatLocationsTable(response: GbpLocationListResponse): string {
  if (response.locations.length === 0) {
    return 'No GBP locations discovered yet. Run `canonry gbp locations discover <project>` first.'
  }
  const lines: string[] = []
  lines.push(`Discovered ${response.totalDiscovered} location(s), ${response.totalSelected} selected for sync:\n`)
  for (const loc of response.locations) {
    const flag = loc.selected ? '✓' : ' '
    const category = loc.primaryCategoryDisplayName ?? 'unknown'
    const mismatch = loc.websiteMatchesProject === false ? `  [website ${websiteLabel(loc)} is not this project's site]` : ''
    lines.push(`  [${flag}]  ${loc.locationName.padEnd(18)}  ${loc.displayName}  (${category})${mismatch}`)
  }
  return lines.join('\n')
}

function websiteLabel(loc: GbpLocationDto): string {
  return loc.websiteDomain ?? loc.websiteUri ?? 'unknown'
}

export async function gbpConnect(
  project: string,
  opts: { publicUrl?: string; format?: string },
): Promise<void> {
  const client = getClient()
  const { authUrl, redirectUri } = await client.googleConnect(project, {
    type: 'gbp',
    publicUrl: opts.publicUrl,
  })

  if (isMachineFormat(opts.format)) {
    printJson({ project, type: 'gbp', authUrl, redirectUri: redirectUri ?? null })
    return
  }

  console.log('\nOpen this URL in your browser to authorize Google Business Profile access:\n')
  console.log(`  ${authUrl}\n`)
  if (redirectUri) {
    console.log(`Redirect URI: ${redirectUri}`)
    console.log("(Ensure this URI is listed in your Google Cloud Console OAuth client's authorized redirect URIs)\n")
  }
  console.log('After authorizing, run `canonry gbp locations discover <project>` to fetch your locations.')
}

export async function gbpDisconnect(project: string, opts: { confirmShared?: string; format?: string }): Promise<void> {
  const client = getClient()
  await client.disconnectGbp(project, opts.confirmShared)
  if (isMachineFormat(opts.format)) {
    printJson({ project, disconnected: true })
    return
  }
  console.log(opts.confirmShared
    ? 'Disconnected Google Business Profile and cleared locations, reviews and metrics for all approved projects.'
    : `Disconnected GBP from project "${project}" and removed all discovered locations.`)
}

export async function gbpLocationsList(
  project: string,
  opts: { format?: string; selectedOnly?: boolean },
): Promise<void> {
  const client = getClient()
  const response = await client.listGbpLocations(
    project,
    opts.selectedOnly ? { selected: true } : undefined,
  )

  if (isMachineFormat(opts.format)) {
    printJson(response)
    return
  }
  console.log(formatLocationsTable(response))
}

export async function gbpAccounts(
  project: string,
  opts: { format?: string },
): Promise<void> {
  const client = getClient()
  const response = await client.listGbpAccounts(project)

  if (isMachineFormat(opts.format)) {
    printJson(response)
    return
  }
  console.log(formatAccountsTable(response))
}

function formatAccountsTable(response: GbpAccountListResponse): string {
  if (response.accounts.length === 0) {
    return 'No GBP accounts visible to this connection. Confirm the OAuth user has manager/owner access on the target Business Profile.'
  }
  const lines: string[] = []
  lines.push(`${response.total} account(s) accessible to this connection:\n`)
  for (const acc of response.accounts) {
    const label = acc.accountName ?? '(unnamed)'
    const meta = [acc.type, acc.role].filter(Boolean).join(', ')
    lines.push(`  ${acc.name.padEnd(22)}  ${label}${meta ? `  (${meta})` : ''}`)
  }
  lines.push('\nDiscover a specific account into a project with:')
  lines.push('  canonry gbp locations discover <project> --account <accounts/{n}>')
  return lines.join('\n')
}

export async function gbpLocationsDiscover(
  project: string,
  opts: { format?: string; selectAllNew?: boolean; account?: string; switchAccount?: boolean },
): Promise<void> {
  const client = getClient()
  const hasBody = opts.selectAllNew !== undefined || opts.account !== undefined || opts.switchAccount
  const body = hasBody
    ? {
        ...(opts.selectAllNew === undefined ? {} : { selectAllNew: opts.selectAllNew }),
        ...(opts.account === undefined ? {} : { accountName: opts.account }),
        ...(opts.switchAccount ? { switchAccount: true } : {}),
      }
    : undefined
  const response = await client.discoverGbpLocations(project, body)

  if (isMachineFormat(opts.format)) {
    printJson(response)
    return
  }
  console.log(`\nDiscovered ${response.totalDiscovered} location(s); ${response.totalSelected} selected for sync.`)
  console.log(formatLocationsTable(response))
}

export async function gbpLocationSelect(
  project: string,
  opts: { location: string; format?: string },
): Promise<void> {
  const client = getClient()
  const updated = await client.setGbpLocationSelection(project, opts.location, true)
  if (isMachineFormat(opts.format)) {
    printJson(updated)
    return
  }
  console.log(`Selected ${opts.location} ("${updated.displayName}") for sync.`)
  if (updated.websiteMatchesProject === false) {
    console.log(
      `Warning: its website (${websiteLabel(updated)}) is not one of this project's domains. ` +
      'Its reviews, review alerts and stats will count under this project. ' +
      `If it belongs to another business, run: canonry gbp locations deselect ${project} --location ${opts.location}`,
    )
  }
}

export async function gbpLocationDeselect(
  project: string,
  opts: { location: string; format?: string },
): Promise<void> {
  const client = getClient()
  const updated = await client.setGbpLocationSelection(project, opts.location, false)
  if (isMachineFormat(opts.format)) {
    printJson(updated)
    return
  }
  console.log(
    `Deselected ${opts.location} ("${updated.displayName}"). Future syncs skip it, and its stored reviews, rating history ` +
    'and stats were removed from this project. Selecting it again fetches current data only; removed history does not come back.',
  )
}

export async function gbpSync(
  project: string,
  opts: { location?: string; days?: number; months?: number; wait?: boolean; format?: string },
): Promise<void> {
  const client = getClient()
  const { runId, status } = await client.triggerGbpSync(project, {
    locationNames: opts.location ? [opts.location] : undefined,
    daysOfMetrics: opts.days,
    monthsOfKeywords: opts.months,
  })

  if (!opts.wait) {
    if (isMachineFormat(opts.format)) {
      printJson({ runId, status })
      return
    }
    console.log(`GBP sync started (run ${runId}). Use \`canonry run show ${runId}\` to check status, or pass --wait.`)
    return
  }

  // Poll the run to a terminal state.
  const terminal = new Set(['completed', 'partial', 'failed', 'cancelled'])
  const start = Date.now()
  const timeoutMs = 10 * 60 * 1000
  if (!isMachineFormat(opts.format)) process.stderr.write('Syncing')
  let final = status
  while (Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 2000))
    const run = await client.getRun(runId)
    if (!isMachineFormat(opts.format)) process.stderr.write('.')
    if (terminal.has(run.status)) { final = run.status; break }
  }
  if (!isMachineFormat(opts.format)) process.stderr.write('\n')

  if (isMachineFormat(opts.format)) {
    printJson({ runId, status: final })
    return
  }
  console.log(`GBP sync ${final} (run ${runId}).`)
}

export async function gbpMetrics(
  project: string,
  opts: { location?: string; metric?: string; days?: number; format?: string },
): Promise<void> {
  const client = getClient()
  const response = await client.listGbpMetrics(project, { locationName: opts.location, metric: opts.metric, days: opts.days })
  if (isMachineFormat(opts.format)) {
    printJson(response)
    return
  }
  if (response.metrics.length === 0) {
    console.log('No GBP metrics stored. Run `canonry gbp sync <project>` first.')
    return
  }
  // Aggregate totals per metric for a quick scan.
  const totals = new Map<string, number>()
  for (const m of response.metrics) totals.set(m.metric, (totals.get(m.metric) ?? 0) + m.value)
  // Rows arrive newest first.
  const span = `${response.metrics[response.metrics.length - 1]!.date} to ${response.metrics[0]!.date}`
  console.log(`${response.total} metric row(s), ${span}. Totals by metric:`)
  for (const [metric, total] of [...totals.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${formatGbpMetricLabel(metric).padEnd(28)} ${total}`)
  }
}

export async function gbpKeywords(
  project: string,
  opts: { location?: string; month?: string; format?: string },
): Promise<void> {
  const client = getClient()
  const response = await client.listGbpKeywords(project, { locationName: opts.location, month: opts.month })
  if (isMachineFormat(opts.format)) {
    printJson(response)
    return
  }
  if (response.keywords.length === 0) {
    console.log('No GBP keyword impressions stored. Run `canonry gbp sync <project>` first.')
    return
  }
  console.log(`${response.total} keyword(s), ${formatPercent(response.thresholdedPct, 'percent')} privacy-thresholded. Top by impressions:`)
  for (const k of response.keywords.slice(0, 15)) {
    const val = k.valueCount !== null ? String(k.valueCount) : `<${k.valueThreshold ?? '?'}`
    console.log(`  ${val.padStart(8)}  ${k.keyword}`)
  }
}

export async function gbpPlaceActions(
  project: string,
  opts: { location?: string; format?: string },
): Promise<void> {
  const client = getClient()
  const response = await client.listGbpPlaceActions(project, { locationName: opts.location })
  if (isMachineFormat(opts.format)) {
    printJson(response)
    return
  }
  if (response.placeActions.length === 0) {
    console.log('No place action links (booking/reservation CTAs) configured. For many businesses this is an AEO gap.')
    return
  }
  console.log(`${response.total} place action link(s):`)
  for (const pa of response.placeActions) {
    const provider = pa.providerType === 'MERCHANT' ? 'direct' : pa.providerType === 'AGGREGATOR' ? 'aggregator' : (pa.providerType ?? '?')
    console.log(`  ${pa.placeActionType.padEnd(14)} ${provider.padEnd(11)} ${pa.uri ?? ''}`)
  }
}

export async function gbpLodging(
  project: string,
  opts: { location?: string; format?: string },
): Promise<void> {
  const client = getClient()
  const response = await client.listGbpLodging(project, { locationName: opts.location })
  if (isMachineFormat(opts.format)) {
    printJson(response)
    return
  }
  if (response.lodging.length === 0) {
    console.log('No lodging data — none of the selected locations are lodging-category properties.')
    return
  }
  console.log(`${response.total} lodging profile(s):`)
  for (const l of response.lodging) {
    const note = l.populatedGroupCount === 0 ? ' (none readable via the Lodging API; verify the "Hotel details" panel, often set there but not exposed by the API)' : ''
    console.log(`  ${l.locationName}  ${l.populatedGroupCount} attribute group(s)${note}`)
  }
}

export async function gbpAttributes(
  project: string,
  opts: { location?: string; format?: string },
): Promise<void> {
  const client = getClient()
  const response = await client.listGbpAttributes(project, { locationName: opts.location })
  if (isMachineFormat(opts.format)) {
    printJson(response)
    return
  }
  if (response.attributes.length === 0) {
    console.log(`No attributes data. Run "canonry gbp sync ${shellQuote(project)}" to capture owner-set attributes.`)
    return
  }
  console.log(`${response.total} location(s) with owner-set attributes:`)
  for (const a of response.attributes) {
    console.log(`  ${a.locationName}  ${a.attributeCount} attribute(s)`)
    for (const attr of a.attributes) {
      const key = attr.name.replace(/^attributes\//, '')
      const val = [
        ...attr.values.map(String),
        ...attr.unsetValues.map((v) => `unset:${v}`),
        ...attr.uris,
      ].join(', ')
      console.log(`    ${key}: ${val}`)
    }
  }
}

export async function gbpPlaces(
  project: string,
  opts: { location?: string; format?: string },
): Promise<void> {
  const client = getClient()
  const response = await client.listGbpPlaces(project, { locationName: opts.location })
  if (isMachineFormat(opts.format)) {
    printJson(response)
    return
  }
  if (response.places.length === 0) {
    console.log(`No Places data — set a Places API key (places.apiKey / GOOGLE_PLACES_API_KEY) and run "canonry gbp sync ${shellQuote(project)}" for lodging locations.`)
    return
  }
  console.log(`${response.total} Places listing snapshot(s) — the amenities Google's public listing advertises:`)
  for (const p of response.places) {
    const amenities = p.amenities.length > 0 ? p.amenities.join(', ') : '(none detected)'
    console.log(`  ${p.locationName}  [${p.tier}]  ${amenities}`)
  }
}

export async function gbpReviews(
  project: string,
  opts: { location?: string; negative?: boolean; limit?: number; format?: string },
): Promise<void> {
  const client = getClient()
  const response = await client.listGbpReviews(project, {
    locationName: opts.location,
    ...(opts.negative ? { negative: true } : {}),
    ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
  })
  if (isMachineFormat(opts.format)) {
    printJson(response)
    return
  }
  if (response.locations.length === 0 && response.reviews.length === 0) {
    console.log(`No reviews yet. Run "canonry gbp sync ${shellQuote(project)}" first.`)
    return
  }

  const names = new Map(response.locations.map((loc) => [loc.locationName, loc.displayName]))
  for (const loc of response.locations) {
    // The v4 average is not rounded by Google, so trim it for display only.
    const rating = loc.rating !== null
      ? `${Number(loc.rating.toFixed(2))} from ${loc.reviewCount ?? '?'} reviews (${loc.ratingOrigin === 'gbp' ? 'Business Profile' : 'public listing'})`
      : 'no rating yet'
    const access = loc.reviewsAccess === 'ok'
      ? 'every review'
      : loc.reviewsAccess === null
        ? 'review access not checked yet'
        : `Business Profile reviews ${loc.reviewsAccess}${loc.reviewsAccessReason ? ` (${loc.reviewsAccessReason})` : ''}`
    console.log(`${loc.displayName}  ${loc.locationName}`)
    console.log(`  ${rating}; ${access}`)
  }

  const label = opts.negative ? 'negative review(s)' : 'review(s)'
  if (response.reviews.length === 0) {
    console.log(`\nNo ${label} stored.`)
    return
  }
  const shown = response.reviews.length < response.total ? `, newest ${response.reviews.length} shown` : ''
  console.log(`\n${response.total} ${label}${shown}:`)
  const manyLocations = response.locations.length > 1
  for (const r of response.reviews) {
    const stars = r.starRating !== null ? `${r.starRating}★` : '--'
    const where = manyLocations ? `  ${names.get(r.locationName) ?? r.locationName}` : ''
    const text = r.comment ? `"${r.comment.length > 80 ? `${r.comment.slice(0, 79)}…` : r.comment}"` : '(rating only)'
    console.log(`  ${r.updateTime.slice(0, 10)}  ${stars}${where}  ${r.reviewerName ?? 'Anonymous'}  ${text}  [${r.origin}, ${r.alertState}]`)
  }
}

/** A 0..100 relative change (`deltaPct`, 12 = +12%); `n/a` when there is no prior value. */
function fmtDelta(pct: number | null): string {
  if (pct === null) return 'n/a'
  return `${pct >= 0 ? '+' : ''}${formatPercent(pct, 'percent')}`
}

export async function gbpSummary(
  project: string,
  opts: { location?: string; format?: string },
): Promise<void> {
  const client = getClient()
  const s: GbpSummaryDto = await client.getGbpSummary(project, { locationName: opts.location })
  if (isMachineFormat(opts.format)) {
    printJson(s)
    return
  }
  const scopeLabel = s.scope.locationName ?? `${s.scope.locationCount} selected location(s)`
  console.log(`GBP local-AEO summary — ${scopeLabel}`)
  // GBP Performance lags a few days; show the freshness so a stale tail isn't
  // read as a decline. Deltas below are computed over complete days only.
  if (s.freshness.dataThroughDate) {
    const pending = s.freshness.pendingDays > 0 ? ` · ${s.freshness.pendingDays}d pending` : ''
    console.log(`Data through ${s.freshness.dataThroughDate}${pending}`)
  }
  console.log('')

  console.log('Performance (30-day totals, last-7d vs prior-7d over complete days):')
  const metrics = Object.keys(s.performance.totals)
    .sort((a, b) => formatGbpMetricLabel(a).localeCompare(formatGbpMetricLabel(b)))
  if (metrics.length === 0) {
    console.log(`  (no performance data — run \`canonry gbp sync ${shellQuote(project)}\` first)`)
  } else {
    for (const m of metrics) {
      console.log(`  ${formatGbpMetricLabel(m).padEnd(28)} ${String(s.performance.totals[m]).padStart(8)}   ${fmtDelta(s.performance.deltaPct[m] ?? null)}`)
    }
  }

  console.log(`\nKeywords: ${s.keywords.total} tracked, ${formatPercent(s.keywords.thresholdedPct, 'percent')} privacy-thresholded`)
  console.log(`Place actions: ${s.placeActions.total} CTA(s)`
    + ` — reservation:${s.placeActions.hasReservationCta ? 'yes' : 'no'}`
    + ` booking:${s.placeActions.hasBookingCta ? 'yes' : 'no'}`
    + ` direct-merchant:${s.placeActions.hasDirectMerchantCta ? 'yes' : 'no'}`)
  console.log(`Lodging API: ${s.lodging.lodgingLocationCount} profile(s), `
    + `${s.lodging.populatedLodgingCount} with readable groups, `
    + `${s.lodging.emptyLodgingCount} with 0 readable groups`)
  const pc = s.profileCompleteness
  console.log(`Profile completeness (${pc.locationCount} location(s)): `
    + `${pc.withSecondaryCategories} w/ secondary categories (${pc.secondaryCategoryTotal} total), `
    + `${pc.withDescription} w/ description, ${pc.withServiceArea} w/ service area, `
    + `${pc.withHours} w/ hours, ${pc.withPrimaryPhone} w/ phone`
    + (pc.permanentlyClosed || pc.temporarilyClosed
      ? `; closed: ${pc.permanentlyClosed} permanently, ${pc.temporarilyClosed} temporarily`
      : ''))
}

export async function gbpReviewAttempt(project: string, input: unknown): Promise<void> {
  const query = gbpReviewReplyLookupSchema.safeParse(input)
  if (!query.success) throw validationError('Supply the exact --attempt UUID, --review resource and --digest SHA-256.')
  printJson(await getClient().getGbpReviewReplyAttempt(project, query.data))
}

/** Review text can contain private details. Never echo file contents or parser errors. */
export async function gbpReviewReply(project: string, file: string): Promise<void> {
  let raw: Buffer
  try { raw = readFileSync(file) }
  catch { throw validationError('Could not read the GBP reply request file.') }
  if (raw.length > 64 * 1024) throw validationError('GBP reply request exceeds 64 KiB.')
  let request: unknown
  try { request = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)) }
  catch { throw validationError('The GBP reply request must be valid UTF-8 JSON.') }
  const parsed = gbpReviewReplyRequestSchema.safeParse(request)
  if (!parsed.success) throw validationError('Supply the exact live review, approved reply and attempt ID.')
  printJson(await getClient().replyToGbpReview(project, parsed.data))
}

/** Low-level transport for the separately approved outbox; never invents approval. */
export async function gbpLocalPosts(project: string, action: string, opts: {account?:string;location?:string;pageToken?:string;post?:string;request?:string;attempt?:string;package?:string}): Promise<void> {
  const client = getClient()
  const target = (): {accountName:string;locationName:string} => {
    if (!opts.account || !opts.location) throw validationError('Exact --account and --location are required.')
    return {accountName:opts.account,locationName:opts.location}
  }
  let result: unknown
  if (action === 'list') result = await client.listGbpLocalPosts(project,{...target(),pageToken:opts.pageToken})
  else if (action === 'get') {
    if (!opts.post) throw validationError('An exact --post resource is required.')
    result = await client.getGbpLocalPost(project,opts.post)
  } else if (action === 'attempt') {
    if (!opts.attempt || !opts.package) throw validationError('Exact --attempt and --package identities are required.')
    result = await client.getGbpLocalPostAttempt(project, opts.attempt, opts.package)
  } else if (action === 'reviews') result = await client.readGbpReviewsLive(project,target())
  else if (action === 'create') {
    if (!opts.request) throw validationError('An exact approved --request JSON file is required.')
    // An unreadable file or malformed JSON is the caller's to fix, as a
    // request the schema refuses is: each exits 1, never as a retryable failure.
    let raw: string
    try { raw = readFileSync(opts.request,'utf8') }
    catch (error) { throw validationError(`--request could not be read: ${describeError(error)}`) }
    if (Buffer.byteLength(raw)>16384) throw validationError('GBP request exceeds the limit.')
    let request: unknown
    try { request = JSON.parse(raw) }
    catch (error) { throw validationError(`--request is not valid JSON: ${describeError(error)}`) }
    const parsed = gbpLocalPostCreateSchema.safeParse(request)
    if (!parsed.success) throw validationError('Invalid GBP package/attempt request.')
    result = await client.createGbpLocalPost(project,parsed.data)
  } else throw validationError('Unknown GBP Local Posts action.')
  printJson(result)
}
