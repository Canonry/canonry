import { readFileSync } from 'node:fs'
import { SeoMarketRankingOutcomes, formatNumber, marketRankingBands, seoProfileForConnection, seoProfileInputSchema, type SeoCompetitorQuery, type SeoEvidenceQuery, type SeoKeywordGapQuery, type SeoMarketRankingCounts, type SeoMarketRankingQuery, type SeoMarketRankingRow, type SeoMarketRankingSummaryQuery, type SeoRankedKeywordQuery, type SeoRun, type SeoSyncInput } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat, usageError, type CliFormat } from '../cli-error.js'
import { emitJsonl, printJson, printJsonLine } from '../cli-output.js'
import { SeoTrendKinds, seoReconcileInputSchema, type SeoTrendPoint, type SeoTrends, type SeoTrendsQuery, type TrendChange } from '@canonry/canonry-contracts'

export async function showSeoOperatorTask(id: string, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoOperatorTask(id)
  if (!printSeoJson(value, format)) {
    console.log(`${value.id}: ${value.status} · run ${value.runId}`)
    console.log(`Reserved microUSD: ${value.reservedCostMicros} · settled microUSD: ${value.actualCostMicros ?? 'Unknown'}`)
    for (const receipt of value.receipts) console.log(`${receipt.remoteTaskId ?? 'Unknown receipt'} · status ${receipt.statusCode ?? 'Unknown'} · microUSD ${receipt.costMicros ?? 'Unknown'}`)
  }
}

export async function reconcileSeoTask(id: string, source: string, format: CliFormat): Promise<void> {
  let value: unknown
  try { value = JSON.parse(readFileSync(source === '-' ? 0 : source, 'utf8')) }
  catch { throw usageError('Provide a readable verified receipt JSON file (or - for stdin).') }
  const parsed = seoReconcileInputSchema.safeParse(value)
  if (!parsed.success) throw usageError('Receipt requires actualCostMicros, remoteTaskId, outcome and a verification note.')
  const result = await createApiClient().reconcileSeoTask(id, parsed.data)
  if (!printSeoJson(result, format)) console.log(`${result.id}: ${result.status}`)
}

function printSeoJson(value: unknown, format: CliFormat): boolean {
  if (!isMachineFormat(format)) return false
  if (format === 'jsonl') printJsonLine(value)
  else printJson(value)
  return true
}

function printSeoRun(run: SeoRun): void {
  console.log(`${run.id}: ${run.status} · profile ${run.profileId} · ${run.completedTasks}/${run.taskCount} tasks`)
  console.log(`Scope: ${run.scope.kind}${run.scope.key ? ` ${run.scope.key}` : ''}${run.scope.expectedPlanRevision !== undefined ? ` · revision ${run.scope.expectedPlanRevision}` : ''}`)
  if (run.error) console.log(run.error)
}

export async function showSeoContext(project: string, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoContext(project)
  if (printSeoJson(value, format)) return
  console.log(`SEO data: ${value.available ? 'available' : 'unavailable'}`)
  if (value.reason) console.log(value.reason)
  for (const connection of value.connections) console.log(`${connection.id}: ${connection.label} · ${connection.provider} · ${connection.capabilities.join(', ')}`)
  for (const scope of value.scopes) console.log(`${scope.kind}${scope.key ? ` ${scope.key}` : ''}: ${scope.label} · ${scope.supported ? 'supported' : scope.reason ?? 'unsupported'}`)
  console.log(`Actions: refresh ${value.access.canRun ? 'allowed' : 'unavailable'}; edit profiles ${value.access.canWrite ? 'allowed' : 'unavailable'}`)
}

export async function showSeoStatus(project: string, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoStatus(project)
  if (printSeoJson(value, format)) return
  console.log(`SEO data: ${value.available ? 'available' : 'unavailable'} · ${value.profileCount} profiles`)
  if (value.reason) console.log(value.reason)
  if (value.latestRunId) console.log(`Latest refresh: ${value.latestRunId} · ${value.latestRunStatus}`)
  console.log(`Last completed: ${value.lastCompletedAt ?? 'No completed refresh'}`)
}

export async function listSeoProfiles(project: string, format: CliFormat): Promise<void> {
  const value = await createApiClient().listSeoProfiles(project)
  if (format === 'jsonl') { emitJsonl(value.profiles.map(profile => ({ project, ...profile }))); return }
  if (printSeoJson(value, format)) return
  for (const profile of value.profiles) console.log(`${profile.id}: ${profile.name} · revision ${profile.revision} · ${profile.connectionId} · ${profile.locationCode}/${profile.languageCode} · ${profile.scope.kind}${profile.scope.key ? ` ${profile.scope.key}` : ''}`)
  if (!value.profiles.length) console.log('No SEO profiles. Use seo context to inspect available connections and scopes, then seo profile set.')
}

export async function showSeoProfile(project: string, id: string, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoProfile(project, id)
  if (printSeoJson(value, format)) return
  console.log(`${value.name} (${value.id}) · revision ${value.revision}`)
  console.log(`Source: ${value.connectionId} · Google · ${value.locationCode}/${value.languageCode}`)
  console.log(`Scope: ${value.scope.kind}${value.scope.key ? ` ${value.scope.key}` : ''}`)
  console.log(`Capabilities: ${value.capabilities.join(', ')} · row limit ${value.limit}`)
  for (const target of value.targets) console.log(`Target: ${target.kind} ${target.value} · subdomains ${target.includeSubdomains ? 'included' : 'excluded'}`)
  for (const competitor of value.competitors ?? []) console.log(`Comparison competitor: ${competitor.value} · subdomains ${competitor.includeSubdomains ? 'included' : 'excluded'}`)
  for (const keyword of value.keywords) console.log(`Keyword: ${keyword}`)
}

export async function setSeoProfile(project: string, id: string, source: string, format: CliFormat, revision?: string): Promise<void> {
  if (revision !== undefined && (!/^\d+$/.test(revision) || !Number.isSafeInteger(Number(revision)))) {
    throw usageError('--expect-revision must be a non-negative integer')
  }
  let input: unknown
  try { input = JSON.parse(readFileSync(source === '-' ? 0 : source, 'utf8')) }
  catch { throw usageError('SEO profile input must be a readable JSON file (or - for stdin).') }
  const parsed = seoProfileInputSchema.safeParse(input)
  if (!parsed.success) throw usageError(`Invalid SEO profile: ${parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`)
  const value = await createApiClient().putSeoProfile(project, id, revision === undefined ? parsed.data : { profile: parsed.data, expectedRevision: Number(revision) })
  if (!printSeoJson(value, format)) console.log(`Saved ${value.name} (${value.id}) · revision ${value.revision}. No refresh started.`)
}

/** Move a saved profile to another source, keeping the rest of it. */
export async function moveSeoProfile(project: string, id: string, connectionId: string, format: CliFormat): Promise<void> {
  const client = createApiClient()
  const [context, profile] = await Promise.all([client.getSeoContext(project), client.getSeoProfile(project, id)])
  const connection = context.connections.find(item => item.id === connectionId)
  if (!connection) throw usageError(`No SEO connection "${connectionId}". Available: ${context.connections.map(item => item.id).join(', ') || 'none'}.`)
  const next = seoProfileForConnection(profile, connection)
  if (!next) throw usageError(`"${connectionId}" cannot supply every report in this profile. It supplies: ${connection.capabilities.join(', ')}.`)
  const value = await client.putSeoProfile(project, id, { profile: next, expectedRevision: profile.revision })
  if (printSeoJson(value, format)) return
  console.log(`${value.name} (${value.id}) now uses ${connection.label} · revision ${value.revision}. No refresh started.`)
  if (value.rankings && profile.rankings && value.rankings.depth < profile.rankings.depth) console.log(`Result depth shortened from ${profile.rankings.depth} to ${value.rankings.depth}, the most this source checks.`)
}

export async function prepareSeoRefresh(project: string, profileId: string, format: CliFormat): Promise<void> {
  const value = await createApiClient().createSeoRefreshIntent(project, { profileId })
  if (printSeoJson(value, format)) return
  console.log(`Refresh: ${value.availability} · ${value.taskCount} tasks · profile ${value.profileId} revision ${value.profileRevision}`)
  if (value.marketLocations?.length) console.log(`Search locations: ${value.marketLocations.map(item => `${item.label} (${item.code})`).join(', ')}`)
  if (value.reason) console.log(value.reason)
  console.log(`Expires: ${value.expiresAt}`)
  console.log(`Intent token: ${value.token}`)
}

export async function syncSeo(project: string, request: SeoSyncInput, format: CliFormat): Promise<void> {
  const value = await createApiClient().syncSeo(project, request)
  if (!printSeoJson(value, format)) printSeoRun(value)
}

export async function listSeoRuns(project: string, format: CliFormat, profileId?: string): Promise<void> {
  const value = await createApiClient().listSeoRuns(project, { profileId })
  if (format === 'jsonl') { emitJsonl(value.runs.map(run => ({ project, ...run }))); return }
  if (printSeoJson(value, format)) return
  for (const run of value.runs) printSeoRun(run)
  if (!value.runs.length) console.log('No SEO refreshes yet.')
}

export async function showSeoRun(project: string, id: string, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoRun(project, id)
  if (printSeoJson(value, format)) return
  printSeoRun(value)
  for (const task of value.tasks) {
    // A market-rankings task is one search; its text names it, where the target is the same on every line.
    const subject = task.searchText !== null ? ` · "${task.searchText}" from ${task.locationLabel ?? 'its market'}` : task.target ? ` · ${task.target.value}` : ''
    const comparison = task.comparison ? ` vs ${task.comparison.competitor.value} · ${task.comparison.mode}` : ''
    console.log(`  ${task.capability}${subject}${comparison}${task.retried ? ' · retried once' : ''}: ${task.status}${task.error ? ` · ${task.error}` : ''}`)
  }
  if (value.resultsTruncated) console.log('Result preview is partial. Read the evidence commands with this run ID for all saved rows.')
}

export async function cancelSeoRun(project: string, id: string, format: CliFormat): Promise<void> {
  const value = await createApiClient().cancelSeoRun(project, id)
  if (!printSeoJson(value, format)) printSeoRun(value)
}

const TRAFFIC_LEFT_OUT = 'Estimated traffic is left out where the provider\'s site total is below the sum of its own listed searches.'

export async function showSeoOverview(project: string, query: SeoEvidenceQuery, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoOverview(project, query)
  if (printSeoJson(value, format)) return
  console.log(`SEO data: ${value.status.available ? 'available' : 'unavailable'}`)
  if (value.status.reason) console.log(value.status.reason)
  if (value.latestRun) printSeoRun(value.latestRun)
  console.log(`Saved rows: ${value.keywordMetricsCount} keyword metrics · ${value.rankedKeywordCount} ranked keywords · ${value.domainIntelligenceCount} domain summaries · ${value.marketRankingCount} market rankings · ${value.competitorCount} competitors · ${value.keywordGapCount} keyword gaps`)
  if (value.summary) console.log(`${value.summary.target.value}: ${value.summary.organicKeywords ?? 'Unavailable'} organic keywords · ${value.summary.inTop10 ?? 'Unavailable'} in top 10 · ${value.summary.estimatedOrganicTraffic ?? 'Unavailable'} estimated monthly traffic · ${value.summary.estimatedOrganicTrafficValueUsd == null ? 'Unavailable' : `$${Math.round(value.summary.estimatedOrganicTrafficValueUsd).toLocaleString('en-US')}`} a month as ads`)
  if (value.summary?.estimatedTrafficDisagrees) console.log(TRAFFIC_LEFT_OUT)
  if (value.aiAnswers && value.aiAnswers.total > 0) {
    console.log(`On Google and in AI answers: ${value.aiAnswers.total} tracked non-brand searches`)
    console.log('Search\tGoogle position\tAI answers that mention you\tStanding')
    for (const row of value.aiAnswers.items) console.log(`${row.keyword}\t${row.rankOrganic ?? 'Not found'}\t${row.mentionedCount} of ${row.answerCount}\t${row.standing}`)
  }
  if (value.resultsFeatures) console.log(`Also on the results page: ${value.resultsFeatures.map(item => `${item.feature} ${item.searchCount}`).join(' · ')}`)
  if (value.topCompetitors) {
    console.log('Competitor\tSame searches\tAhead of you')
    for (const row of value.topCompetitors) console.log(`${row.label}\t${row.sharedSearches ?? 'Not available'}\t${row.aheadOfYou ?? 'Not available'}`)
  }
  if (value.demand) console.log(`Difficulty: ${value.demand.difficulty.easy} easy · ${value.demand.difficulty.medium} medium · ${value.demand.difficulty.hard} hard`)
  if (value.evidenceRunId) console.log(`Evidence run: ${value.evidenceRunId}`)
}

/** Readings from the sources used before a switch, apart from the current ones and with no change between them. */
function printEarlierSources(value: SeoTrends, reading: (point: SeoTrendPoint) => string): void {
  for (const source of value.earlierSources ?? []) {
    console.log(`Earlier source: ${source.label ?? `${source.connectionId} (no longer connected)`}. Not comparable with the readings above.`)
    for (const point of source.points) console.log(`${point.observedAt}\t${point.runId}\t${reading(point)}`)
  }
}

export async function showSeoTrends(project: string, query: SeoTrendsQuery, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoTrends(project, query)
  if (printSeoJson(value, format)) return
  console.log(`SEO trends · profile ${value.profileId} · ${value.days} days`)
  if (value.scope) console.log(`Scope: ${value.scope.kind}${value.scope.key ? ` ${value.scope.key}` : ''}${value.scope.expectedPlanRevision === undefined ? '' : ` · plan revision ${value.scope.expectedPlanRevision}`}`)
  if (value.target) console.log(`Target: ${value.target.value} · ${value.target.includeSubdomains ? 'includes subdomains' : 'exact host'}`)
  if (value.kind === SeoTrendKinds.market) console.log(`Google · market locations · ${value.languageCode}`)
  else if (value.locationCode !== null) console.log(`Google · location ${value.locationCode} · ${value.languageCode}`)
  if (value.source) console.log(`Source: ${value.source.label ?? `${value.source.connectionId} (no longer connected)`}`)
  if (value.kind === SeoTrendKinds.ranked && value.keyword) console.log(`Search: ${value.keyword}`)
  if (value.points.length === 0) {
    console.log('No comparable saved observations in this window.')
    return
  }
  // Preserve the recorded precision in a time series. The compact count formatter is for scan summaries.
  const display = (reading: number | null) => reading ?? 'Unavailable'
  const printChange = (label: string, change: TrendChange | null) => {
    if (change) console.log(`${label}: ${change.difference > 0 ? '+' : ''}${change.difference} since ${change.basis.observedAt ?? change.basis.date}`)
  }
  if (value.kind === SeoTrendKinds.market) {
    console.log(`Page 1 · ${display(value.marketQueryCount)} tracked non-brand query assignments`)
    printChange('Change in page 1 queries', value.changes.page1)
    console.log('Observed at\tRefresh ID\tPage 1')
    for (const point of value.points) console.log(`${point.observedAt}\t${point.runId}\t${display(point.page1)}`)
    printEarlierSources(value, point => String(display(point.page1)))
    return
  }
  if (value.kind === SeoTrendKinds.ranked) {
    printChange('Change in organic position', value.changes.rankOrganic ?? null)
    console.log('Observed at\tRefresh ID\tOrganic position')
    for (const point of value.points) console.log(`${point.observedAt}\t${point.runId}\t${display(point.rankOrganic ?? null)}`)
    printEarlierSources(value, point => String(display(point.rankOrganic ?? null)))
    return
  }
  printChange('Change in ranked searches', value.changes.organicKeywords)
  printChange('Change in top-10 rankings', value.changes.inTop10)
  printChange('Change in estimated organic traffic', value.changes.estimatedOrganicTraffic)
  console.log('Observed at\tRefresh ID\tRanked searches\tIn the top 10\tEstimated organic traffic\tTop 3\t4-10\t11-20\t21+')
  const reading = (point: SeoTrendPoint) => `${display(point.organicKeywords)}\t${display(point.inTop10)}\t${point.estimatedTrafficDisagrees ? 'Left out' : display(point.estimatedOrganicTraffic)}\t${display(point.positionBands?.top3 ?? null)}\t${display(point.positionBands?.pos4To10 ?? null)}\t${display(point.positionBands?.pos11To20 ?? null)}\t${display(point.positionBands?.pos21Plus ?? null)}`
  for (const point of value.points) console.log(`${point.observedAt}\t${point.runId}\t${reading(point)}`)
  printEarlierSources(value, reading)
  if ([...value.points, ...(value.earlierSources ?? []).flatMap(source => source.points)].some(point => point.estimatedTrafficDisagrees)) console.log(TRAFFIC_LEFT_OUT)
}

export async function showSeoKeywordMetrics(project: string, query: SeoEvidenceQuery, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoKeywordMetrics(project, query)
  // Keep paging and the selected run even for an empty JSONL page.
  if (printSeoJson(value, format)) return
  console.log(`Keyword metrics · run ${value.runId ?? 'none'} · ${value.items.length} of ${value.total} rows · offset ${value.offset}`)
  if (value.monthlyDemand) {
    const { points, searchCount, totalSearchCount } = value.monthlyDemand
    console.log(`Volume by month · ${searchCount} of ${totalSearchCount} searches have every month`)
    for (const point of points) console.log(`${point.year}-${String(point.month).padStart(2, '0')}\t${formatNumber(point.searchVolume)}`)
  }
  for (const row of value.items) console.log(`${row.keyword}\tVolume ${row.searchVolume === null ? 'Not available' : formatNumber(row.searchVolume)}\tDifficulty ${row.keywordDifficulty === null ? 'Not available' : `${row.keywordDifficulty}/100`}\t${row.provenance.provider} · ${row.provenance.locationCode}/${row.provenance.languageCode} · ${row.provenance.collectedAt}`)
}

export async function showSeoDomainIntelligence(project: string, query: SeoEvidenceQuery, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoDomainIntelligence(project, query)
  if (printSeoJson(value, format)) return
  console.log(`Domain intelligence · run ${value.runId ?? 'none'} · ${value.items.length} of ${value.total} rows · offset ${value.offset}`)
  for (const row of value.items) console.log(`${row.target.value}\tRanking keywords ${row.organicKeywords === null ? 'Not available' : formatNumber(row.organicKeywords)}\tOrganic traffic estimate ${row.estimatedOrganicTraffic === null ? 'Not available' : formatNumber(row.estimatedOrganicTraffic)}\t${row.provenance.provider} · ${row.provenance.locationCode}/${row.provenance.languageCode} · ${row.provenance.collectedAt}`)
}

export async function showSeoRankedKeywords(project: string, query: SeoRankedKeywordQuery, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoRankedKeywords(project, query)
  if (printSeoJson(value, format)) return
  console.log(`Ranked keywords · run ${value.runId ?? 'none'} · ${value.items.length} of ${value.total} rows · offset ${value.offset}`)
  if (value.bandCounts) {
    console.log(`Bands: Top 3 ${value.bandCounts.top3} · 4-10 ${value.bandCounts.pos4To10} · 11-20 ${value.bandCounts.pos11To20} · 21+ ${value.bandCounts.pos21Plus}`)
  }
  if (value.comparedWith && value.moveCounts) console.log(`Since ${value.comparedWith.observedAt}: ${value.moveCounts.up} up · ${value.moveCounts.down} down · ${value.moveCounts.same} the same`)
  if (query.includePages && value.pages) {
    console.log(`Ranking pages (${value.pages.length}${value.totalPages !== undefined && value.totalPages > value.pages.length ? ` of ${value.totalPages}` : ''}):`)
    for (const page of value.pages) {
      console.log(`${page.url ?? 'URL unavailable'}\tSearches ${page.keywordCount}\tTop 3 ${page.top3Count}\tTop 10 ${page.top10Count}\tBest rank ${page.bestRank ?? 'Not available'}\tTop search ${page.topKeyword}`)
    }
    return
  }
  for (const row of value.items) {
    const tracked = row.trackedInAiVisibility ? ' [AI Visibility]' : ''
    console.log(`${row.keyword}${tracked}\tOrganic rank ${row.rankOrganic ?? 'Not available'}${row.previousRank == null ? '' : ` (was ${row.previousRank})`}\tVolume ${row.searchVolume === null ? 'Not available' : formatNumber(row.searchVolume)}${row.searchConsole === undefined ? '' : `\tSearch Console ${row.searchConsole ? `${formatNumber(row.searchConsole.clicks)} clicks, shown ${formatNumber(row.searchConsole.impressions)} times` : 'none'}`}\t${row.url ?? 'URL unavailable'}\t${row.provenance.provider} · ${row.provenance.locationCode}/${row.provenance.languageCode} · ${row.provenance.collectedAt}`)
  }
}

export async function showSeoCompetitors(project: string, query: SeoCompetitorQuery, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoCompetitors(project, query)
  if (printSeoJson(value, format)) return
  console.log(`Organic competitors · run ${value.runId ?? 'none'} · ${value.items.length} of ${value.total} saved rows · offset ${value.offset}`)
  for (const row of value.items) console.log(`${row.target.value}\t${row.domain}\tShared searches ${row.sharedKeywords === null ? 'Not available' : formatNumber(row.sharedKeywords)}\tAverage position ${row.averagePosition ?? 'Not available'}\tOrganic traffic estimate ${row.estimatedOrganicTraffic === null ? 'Not available' : formatNumber(row.estimatedOrganicTraffic)}\t${row.provenance.provider} · ${row.provenance.locationCode}/${row.provenance.languageCode} · ${row.provenance.collectedAt}`)
}

export async function showSeoKeywordGaps(project: string, query: SeoKeywordGapQuery, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoKeywordGaps(project, query)
  if (printSeoJson(value, format)) return
  console.log(`Search gaps · ${query.kind ?? 'all'} · run ${value.runId ?? 'none'} · ${value.items.length} of ${value.total} saved rows · offset ${value.offset}`)
  console.log('Missing means absent from the source database for this target and locale. Positive rank gap means the rival is ahead. Saved rows are a bounded sample.')
  for (const row of value.items) console.log(`${row.keyword}\t${row.target.value} ${row.targetRankOrganic === null ? 'Not found' : `#${row.targetRankOrganic}`}\t${row.competitor.value} #${row.competitorRankOrganic}\t${row.kind}\tRank gap ${row.rankGap ?? 'Unavailable'}\tVolume ${row.searchVolume === null ? 'Not available' : formatNumber(row.searchVolume)}\t${row.provenance.provider} · ${row.provenance.locationCode}/${row.provenance.languageCode} · ${row.provenance.collectedAt}`)
}

export async function showSeoMarketRankings(project: string, query: SeoMarketRankingQuery, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoMarketRankings(project, query)
  if (printSeoJson(value, format)) return
  console.log(`Market rankings · run ${value.runId ?? 'none'} · ${value.items.length} of ${value.total} rows · offset ${value.offset}`)
  for (const row of value.items) {
    const rival = row.topCompetitor
    const rivalText = row.outcome === SeoMarketRankingOutcomes.failed || row.outcome === SeoMarketRankingOutcomes.cancelled ? 'No result'
      : rival ? `Top rival ${rival.domain} #${rival.rankOrganic}${row.rivalAhead ? ' (ahead)' : ''}${row.rankGap === null ? '' : ` · rank gap ${row.rankGap}`}` : 'No tracked rival in the results'
    const source = row.provenance ? ` · ${row.provenance.device} · ${row.provenance.collectedAt}` : ''
    console.log(`${row.marketLabel}\t${row.queryText}\t${rankText(row)}\t${row.url ?? 'No ranking page'}\t${rivalText}\tSearched as "${row.searchText}" from ${row.locationLabel}${source}`)
  }
}

/** One row's rank in words: its Google rank, not in the results it checked, or why there is no result. */
function rankText(row: SeoMarketRankingRow): string {
  switch (row.outcome) {
    case SeoMarketRankingOutcomes.failed: return 'Search failed'
    case SeoMarketRankingOutcomes.cancelled: return 'Not searched'
    case SeoMarketRankingOutcomes['partly-checked']: return `Not in the top ${row.depth} (partial results)`
    case SeoMarketRankingOutcomes['not-ranked']: return `Not in the top ${row.depth}`
    case SeoMarketRankingOutcomes['page-1']:
    case SeoMarketRankingOutcomes['ranks-11-20']:
    case SeoMarketRankingOutcomes['ranks-21-plus']:
      return `Google rank ${row.rankOrganic}`
    default: {
      const unknown: never = row.outcome
      return unknown
    }
  }
}

function countsText(counts: SeoMarketRankingCounts, depth: number | null, totals: SeoMarketRankingCounts): string {
  return [...marketRankingBands(depth, totals).map(band => `${band.label} ${counts[band.count]}`),
    `Partly checked ${counts.partlyChecked}`, `Failed ${counts.failed}`, `Not searched ${counts.cancelled}`, `Needs work ${counts.needsWork}`, `Rival ahead ${counts.rivalAhead}`].join(' · ')
}

export async function showSeoMarketSummary(project: string, query: SeoMarketRankingSummaryQuery, format: CliFormat): Promise<void> {
  const value = await createApiClient().getSeoMarketRankingSummary(project, query)
  if (printSeoJson(value, format)) return
  const scope = [value.regionKey === null ? null : `region ${value.regionLabel ?? value.regionKey}`, value.marketKey === null ? null : `market ${value.marketLabel ?? value.marketKey}`]
    .filter(part => part !== null).join(' · ') || 'all markets'
  const queries = (count: number) => `${count} ${count === 1 ? 'query' : 'queries'}`
  console.log(`Market rankings summary · run ${value.runId ?? 'none'} · ${scope} · ${queries(value.totals.queries)}`)
  console.log(countsText(value.totals, value.depth, value.totals))
  for (const group of value.groups) console.log(`${group.label}\t${group.kind}\t${queries(group.counts.queries)}\t${countsText(group.counts, value.depth, value.totals)}`)
}
