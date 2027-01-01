import { stripVTControlCharacters } from 'node:util'
import { type CrawlGraphSelection, describeSiteCrawlTermination, formatPercent, RatioUnits, RunStatuses, shellQuote, SiteAuditIssueRecommendationScopes, type SiteAuditIssuesResponseDto, type SiteAuditRunProgressDto, type SiteAuditRunRequest, type SiteCrawlAvailableScanDatesDto, type SiteCrawlInventorySummaryDto, type SiteHealthChangeRecordDto } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat } from '../cli-error.js'
import { emitJsonl, emitJsonlPage, printJson } from '../cli-output.js'

function getClient() {
  return createApiClient()
}

export async function listAgentReadinessRuns(project: string, limit?: number, format?: string): Promise<void> {
  const { scans, ...context } = await getClient().listAgentReadinessRuns(project, limit)
  if (format === 'jsonl') {
    emitJsonlPage({ kind: 'scan-history', ...context }, scans.map(scan => ({ kind: 'scan', ...context, ...scan })))
    return
  }
  if (isMachineFormat(format)) return printJson({ ...context, scans })
  console.log(`Default scan for ${project}: ${context.preferredRunId ?? 'none'}`)
  for (const scan of scans) console.log(`${scan.createdAt}  ${scan.runId}  ${scan.status}  ${scan.hasCrawlData ? 'crawl data' : 'no crawl data'}`)
}

/** Stored issues are evidence from a selected scan, not a new crawl or an edit request. */
export async function technicalAeoIssues(
  project: string,
  opts: { runId?: string; cursor?: string; limit?: number; site?: string; format?: string },
): Promise<void> {
  const res = await getClient().getSiteAuditIssues(project, opts)
  if (opts.format === 'jsonl') {
    const { issues, ...context } = res
    emitJsonlPage({ kind: 'site-health-issues-header', ...context }, issues.map((issue) => ({ kind: 'site-health-issue', ...context, ...issue })))
    return
  }
  if (isMachineFormat(opts.format)) {
    printJson(res)
    return
  }
  const lines = [`Stored audit issues for "${project}":`, ...issueEvidenceProvenance(res)]
  if (res.issues.length === 0) lines.push('No issue groups returned; use the evidence coverage above when interpreting this result.')
  // An issue id can be specific to its scan, so the pages command reads the same scan and site.
  const pagesScope = `${res.runId ? ` --run-id ${shellQuote(res.runId)}` : ''}${res.site ? ` --site ${shellQuote(res.site)}` : ''}`
  for (const issue of res.issues) {
    const severity = issue.severity === null ? '' : ` · ${issue.severity}`
    lines.push('', `[${issue.disposition}${severity}] ${issue.code} · ${issue.affectedPages} page(s)`, issue.message)
    lines.push(`Issue: ${issue.id}${issue.stableIdentity ? '' : ' (identity is specific to this scan)'}`)
    for (const example of issue.examples) lines.push(`  ${example.url}`)
    if (issue.examplesTruncated) lines.push(`More affected pages are available with \`canonry agent-readiness issue-pages ${shellQuote(project)} --issue-id ${shellQuote(issue.id)}${pagesScope}\`.`)
    if (issue.messageTruncated) lines.push('The saved message is shortened; inspect the affected pages for context.')
  }
  if (res.nextCursor) lines.push('', `Next cursor: ${res.nextCursor}`)
  console.log(lines.join('\n'))
}

/** Cursor-paged affected URLs for one issue in the same saved scan. */
export async function technicalAeoIssuePages(
  project: string,
  opts: { issueId: string; runId?: string; cursor?: string; limit?: number; site?: string; format?: string },
): Promise<void> {
  const res = await getClient().getSiteAuditIssuePages(project, opts.issueId, opts)
  if (opts.format === 'jsonl') {
    const { pages, ...context } = res
    emitJsonlPage({ kind: 'site-health-issue-pages-header', ...context }, pages.map((page) => ({ kind: 'site-health-issue-page', ...context, ...page })))
    return
  }
  if (isMachineFormat(opts.format)) {
    printJson(res)
    return
  }
  const lines = [`Pages for audit issue ${res.issueId}:`, ...issueEvidenceProvenance(res)]
  if (res.pages.length === 0) lines.push('No affected pages returned; unavailable or partial evidence does not establish a clean site.')
  for (const page of res.pages) {
    lines.push('', page.url, page.message)
    if (page.messageTruncated) lines.push('The saved message is shortened.')
    if (page.recommendations.length > 0) {
      lines.push(page.recommendationsScope === SiteAuditIssueRecommendationScopes.issue
        ? 'Guidance for this issue:'
        : 'Guidance for this page’s whole factor (not issue-specific):')
      for (const recommendation of page.recommendations) lines.push(`  ${recommendation}`)
    }
    if (page.recommendationsTruncated) lines.push('Additional guidance was omitted from this bounded result.')
  }
  if (res.nextCursor) lines.push('', `Next cursor: ${res.nextCursor}`)
  console.log(lines.join('\n'))
}

function issueEvidenceProvenance(
  res: Pick<SiteAuditIssuesResponseDto, 'runId' | 'attemptId' | 'auditedAt' | 'runStatus' | 'complete' | 'termination' | 'state' | 'coverage' | 'total' | 'site'>,
): string[] {
  return [
    `Scan: ${res.runId ?? 'none'} · attempt ${res.attemptId ?? 'unknown'} · audited ${res.auditedAt ?? 'unknown'} · status ${res.runStatus ?? 'unknown'}`,
    ...(res.site ? [`Site: ${res.site} only`] : []),
    `Evidence: ${res.state} · crawl ${res.runId === null ? 'unavailable' : res.complete ? 'complete' : 'partial'}${res.termination ? ` (${res.termination})` : ''}`,
    `Page findings: ${res.coverage.pageFindings}; cross-page checks: ${res.coverage.crossPage}. Finding evidence for ${res.coverage.pagesWithFindingEvidence}/${res.coverage.auditedPages} audited page(s).`,
    `${res.coverage.pagesWithoutFindingEvidence} audited page(s) lack finding evidence; ${res.coverage.omittedFindings} malformed or uncoded finding(s) omitted.`,
    `Total in this stored selection: ${res.total ?? 'unknown'}.`,
  ]
}

function scanHistoryHint(project: string, runId?: string): string {
  return runId
    ? `Check this scan with canonry agent-readiness progress ${project} --run-id ${runId}.`
    // A project that never scanned has no history to check.
    : `Check scan history with canonry runs ${project} --kind site-audit, or start a scan with canonry agent-readiness run ${project}.`
}

/** `canonry agent-readiness score <project>` — site-level scorecard. Composite → json (not jsonl). */
export async function technicalAeoScore(project: string, opts: { runId?: string; format?: string }): Promise<void> {
  const client = getClient()
  const score = await client.getTechnicalAeoScore(project, { runId: opts.runId })

  if (isMachineFormat(opts.format)) {
    printJson(score)
    return
  }

  if (!score.hasData) {
    console.log(`No Agent Readiness score is available for "${project}". ${scanHistoryHint(project, opts.runId)}`)
    return
  }

  const lines: string[] = []
  const delta = score.deltaScore != null
    ? ` (${score.deltaScore >= 0 ? '+' : ''}${score.deltaScore} vs prev)`
    // The previous scan scored other sites, so the two scores are not compared.
    : score.deltaUnavailableReason === 'sites-changed' ? ' (sites changed since the previous scan, not compared)' : ''
  lines.push(`Agent Readiness: ${score.aggregateScore}/100${delta}`)
  lines.push(
    `Audited ${score.pagesAudited} page(s) · ${score.pagesSkipped} skipped · ${score.pagesErrored} errored · sitemap ${score.sitemapUrl}`,
  )
  lines.push(`As of ${score.auditedAt}`)
  // Only when the scan covered more than one site; the headline covers them all.
  if ((score.sites?.length ?? 0) > 1) {
    lines.push('', `${'Site'.padEnd(40)}${'Score'.padStart(6)}${'Pages scored'.padStart(14)}`)
    for (const site of score.sites ?? []) {
      lines.push(`${`${site.host}${site.main ? ' (main)' : ''}`.slice(0, 39).padEnd(40)}${String(site.aggregateScore ?? '-').padStart(6)}${String(site.pagesAudited).padStart(14)}`)
    }
  }
  if (score.factors.length > 0) {
    lines.push('')
    // Share is the factor's recorded share of the site score (the column adds
    // up to 100%). The raw weight is relative (the core set sums to 111), so it
    // is never printed as a percentage; a scan that recorded no share shows a dash.
    // "Could add" estimates the points of the site score the factor still lacks.
    lines.push(`${'Factor'.padEnd(32)}${'Share'.padStart(7)}${'Avg'.padStart(6)}${'Could add'.padStart(11)}${'Status'.padStart(9)}   Pass/Part/Fail`)
    for (const f of score.factors) {
      lines.push(
        `${f.name.slice(0, 31).padEnd(32)}${formatPercent(f.sharePct, RatioUnits.percent).padStart(7)}${String(f.avgScore).padStart(6)}${(f.potentialPoints == null ? '-' : f.potentialPoints.toFixed(1)).padStart(11)}${f.status.padStart(9)}   ${f.pagesPassing}/${f.pagesPartial}/${f.pagesFailing}`,
      )
    }
  }
  if (score.prioritizedFixes.length > 0) {
    lines.push('')
    lines.push('Prioritized fixes:')
    score.prioritizedFixes.forEach((fix, i) => lines.push(`  ${i + 1}. ${fix}`))
  }
  console.log(lines.join('\n'))
}

/** `canonry agent-readiness page-scores <project>` — per-page breakdown. Collection → supports jsonl. */
export async function technicalAeoPages(
  project: string,
  opts: { runId?: string; status?: string; sort?: string; limit?: number; format?: string },
): Promise<void> {
  const client = getClient()
  const status = opts.status === 'success' || opts.status === 'error' ? opts.status : undefined
  const res = await client.getTechnicalAeoPages(project, { runId: opts.runId, status, sort: opts.sort, limit: opts.limit })

  if (opts.format === 'jsonl') {
    emitJsonl(res.pages.map((p) => ({ project, runId: res.runId, ...p })))
    return
  }
  if (opts.format === 'json') {
    printJson(res)
    return
  }

  if (res.pages.length === 0) {
    console.log(`No matching audited pages for "${project}". ${scanHistoryHint(project, opts.runId)}`)
    return
  }
  const lines: string[] = []
  lines.push(`${res.pages.length} of ${res.total} page(s) from run ${res.runId}:\n`)
  lines.push(`${'Score'.padStart(5)}  ${'Status'.padEnd(7)}  URL`)
  for (const p of res.pages) {
    const tail = p.status === 'error' ? `  ${p.error ?? 'error'}` : ''
    lines.push(`${String(p.overallScore).padStart(5)}  ${p.status.padEnd(7)}  ${p.url}${tail}`)
  }
  console.log(lines.join('\n'))
}

/** `canonry agent-readiness trend <project>` — aggregate score over time. Collection → supports jsonl. */
export async function technicalAeoTrend(
  project: string,
  opts: { limit?: number; format?: string },
): Promise<void> {
  const client = getClient()
  const res = await client.getTechnicalAeoTrend(project, { limit: opts.limit })

  if (opts.format === 'jsonl') {
    emitJsonl(res.points.map((p) => ({ project, ...p })))
    return
  }
  if (opts.format === 'json') {
    printJson(res)
    return
  }

  if (res.points.length === 0) {
    console.log(`No scored Agent Readiness scans for "${project}". ${scanHistoryHint(project)}`)
    return
  }
  const lines: string[] = []
  lines.push(`${'Date'.padEnd(26)}  ${'Score'.padStart(5)}  Pages`)
  for (const p of res.points) {
    lines.push(`${p.auditedAt.padEnd(26)}  ${String(p.aggregateScore).padStart(5)}  ${p.pagesAudited}`)
  }
  console.log(lines.join('\n'))
}

function scanInProgress(status: SiteAuditRunProgressDto['status']): boolean {
  return status === 'queued' || status === 'running'
}

function scanDiagnosticLines(progress: SiteAuditRunProgressDto): string[] {
  const lines: string[] = []
  // A completed or partial run keeps a no-score diagnostic in `error`, but the
  // run itself did not fail, so it is not labeled as an error.
  if (progress.error) lines.push(`${progress.status === RunStatuses.completed || progress.status === RunStatuses.partial ? 'Note' : 'Error'}: ${progress.error}`)
  if (progress.termination) lines.push(`Stopped: ${progress.termination}. ${describeSiteCrawlTermination(progress.termination)}`)
  return lines
}

/** `canonry agent-readiness progress <project>` — exact durable progress for one run. */
export async function technicalAeoProgress(
  project: string,
  opts: { runId: string; format?: string },
): Promise<void> {
  const progress = await getClient().getTechnicalAeoProgress(project, opts.runId)
  if (isMachineFormat(opts.format)) {
    printJson(progress)
    return
  }

  const lines = [
    `Agent Readiness audit scan progress: ${progress.phase} (${progress.status})`,
    `Run: ${progress.runId}`,
  ]
  if (progress.attempt) {
    lines.push(
      `Pages: ${progress.attempt.pagesDiscovered} found · ${progress.attempt.pagesFetched} checked · ${progress.attempt.pagesErrored} failed`,
      `Eligible: ${progress.attempt.pagesEligible} · Links found: ${progress.attempt.edgesDiscovered}`,
      `Updated: ${progress.attempt.lastUpdatedAt}`,
    )
  } else if (scanInProgress(progress.status)) {
    lines.push('Pages: waiting for the crawl to start')
  }
  lines.push(`Layout: ${progress.layout.state}`)
  lines.push(...scanDiagnosticLines(progress))
  console.log(lines.join('\n'))
}

/** `canonry agent-readiness overview <project>` — persisted crawl metadata, not a graph dump. */
export async function technicalAeoCrawl(
  project: string,
  opts: { runId?: string; date?: string; format?: string },
): Promise<void> {
  const crawl = await getClient().getTechnicalAeoCrawl(project, { runId: opts.runId, date: opts.date })
  if (isMachineFormat(opts.format)) {
    printJson(crawl)
    return
  }
  if (!crawl.hasCrawlData) {
    if (opts.date) {
      console.log([`No persisted site crawl for "${project}" on ${opts.date}.`, ...availableScanDateLines(crawl.availableScanDates)].join('\n'))
      return
    }
    console.log(`No persisted site crawl for "${project}". ${scanHistoryHint(project, opts.runId)}`)
    return
  }
  const lines = [
    `Site crawl: ${crawl.complete ? 'complete' : 'partial'} (${crawl.runStatus ?? 'unknown'})`,
    `Root: ${crawl.rootUrl ?? '-'}`,
    `Pages: ${crawl.counts.pagesFetched} fetched · ${crawl.counts.pagesDiscovered} discovered · ${crawl.counts.pagesEligible} eligible`,
    `Links: ${crawl.counts.edges} internal/external observations${crawl.counts.internalLinks != null ? ` · ${crawl.counts.internalLinks} internal links on the site map` : ''} · ${crawl.counts.findings} findings`,
    `Dead links: ${formatDeadLinkState(crawl.deadLinks)}`,
  ]
  lines.push(...inventorySummaryLines(crawl.inventorySummary))
  if ((crawl.sites?.length ?? 0) > 1) {
    lines.push('Sites:')
    for (const site of crawl.sites ?? []) {
      const detail = site.error
        ? `not scanned: ${site.error}`
        : `${site.pages} pages · ${site.pagesEligible} eligible · ${site.pagesAudited} scored${site.aggregateScore === null ? '' : ` · score ${site.aggregateScore}`}`
      lines.push(`  ${site.host}${site.main ? ' (main)' : ''}: ${detail}`)
    }
  }
  if (crawl.termination) lines.push(`Stopped: ${crawl.termination}`)
  console.log(lines.join('\n'))
}

export async function showCrawlGraph(project: string, selection: CrawlGraphSelection, format?: string) {
  const graph = await getClient().getSiteHealthGraph(project, selection)
  if (isMachineFormat(format)) return printJson(graph)
  console.log(`Agent Readiness graph for ${project} · ${graph.runId ?? 'no scan'} · ${graph.layout.state}`)
  const removed = linksRemovedNote(graph)
  if (removed) return console.log(removed)
  console.log(`${graph.nodes.length} of ${graph.totalNodes} pages · ${graph.edges.length} of ${graph.totalEdges} links · ${graph.linkKind}`)
  for (const node of graph.nodes) console.log(`  ${node.nodeKey}  ${node.url}`)
}

/** `canonry agent-readiness subgraph <project>` — bounded semantic crawl neighborhood. */
export async function technicalAeoSubgraph(
  project: string,
  opts: { runId?: string; nodeKey?: string; url?: string; hops?: number; maxNodes?: number; maxEdges?: number; format?: string },
): Promise<void> {
  const res = await getClient().getSiteHealthSubgraph(project, opts)
  if (isMachineFormat(opts.format)) {
    printJson(res)
    return
  }
  if (!res.hasCrawlData) {
    console.log(`No persisted Agent Readiness crawl for "${project}". ${scanHistoryHint(project, opts.runId)}`)
    return
  }
  if (res.state !== 'ready') {
    console.log(`Agent Readiness subgraph details are unavailable for crawl ${res.runId ?? '-'}. ${RECENT_LINKS_ONLY}`)
    return
  }
  const focus = res.focusUrl ?? res.focusNodeKey ?? 'crawl root'
  const totalQualifier = res.countAccuracy === 'lower-bound' ? 'at least ' : ''
  const lines = [
    `Agent Readiness subgraph: ${focus} (${res.hops} hop${res.hops === 1 ? '' : 's'})`,
    `${res.nodes.length} of ${totalQualifier}${res.totalNodes} node(s) · ${res.edges.length} of ${totalQualifier}${res.totalEdges} edge(s)`,
    `Crawl: ${res.complete ? 'complete' : `partial (${res.termination ?? 'incomplete'})`}`,
  ]
  if (res.countAccuracy === 'lower-bound') lines.push('Count accuracy: lower bound; traversal reached a cap, so totals and omissions may be higher.')
  if (res.truncated) lines.push(`Truncated: at least ${res.omittedNodes} node(s) and ${res.omittedEdges} edge(s) omitted. Narrow or refocus the request.`)
  if (!res.complete) lines.push(`Partial crawl: ${res.termination ?? 'incomplete'}. Results describe only persisted observations.`)
  console.log(lines.join('\n'))
}

/** `canonry agent-readiness path <project>` — directed shortest internal-link path. */
export async function technicalAeoPath(
  project: string,
  opts: { runId?: string; fromNodeKey?: string; fromUrl?: string; toNodeKey?: string; toUrl?: string; maxDepth?: number; format?: string },
): Promise<void> {
  const res = await getClient().getSiteHealthPath(project, opts)
  if (isMachineFormat(opts.format)) {
    printJson(res)
    return
  }
  if (res.state === 'no-crawl') {
    console.log(`No persisted Agent Readiness crawl for "${project}". ${scanHistoryHint(project, opts.runId)}`)
    return
  }
  if (res.state === 'details-unavailable') {
    console.log(`Agent Readiness path details are unavailable for crawl ${res.runId ?? '-'}. ${RECENT_LINKS_ONLY}`)
    return
  }
  if (res.state === 'unreachable') {
    const qualification = res.complete ? '' : ` in the partial crawl (${res.termination ?? 'incomplete'}); this is not a site-wide conclusion`
    console.log(`No directed followable path found${qualification} to ${res.to?.url ?? 'the requested destination'} within ${res.maxDepth} hop(s).`)
    return
  }
  if (res.state === 'truncated') {
    const qualification = res.complete ? '' : ` The crawl is partial (${res.termination ?? 'incomplete'}), so this is not a site-wide conclusion.`
    console.log(`Path search reached its exploration cap before resolving ${res.to?.url ?? 'the requested destination'}. Narrow the route or reduce max depth.${qualification}`)
    return
  }
  const lines = [res.nodes.map((node) => node.url).join('\n→ ')]
  if (!res.complete) lines.push('', `Partial crawl: ${res.termination ?? 'incomplete'}. This path covers only persisted observations.`)
  console.log(lines.join('\n'))
}

/** `canonry agent-readiness changes <project>` — cursor-paged canonical scan diff. */
export async function technicalAeoChanges(
  project: string,
  opts: { fromRunId?: string; toRunId?: string; scope?: 'all' | 'pages' | 'links'; change?: 'all' | 'added' | 'removed' | 'changed'; cursor?: string; limit?: number; format?: string },
): Promise<void> {
  const res = await getClient().getSiteHealthChanges(project, opts)
  if (opts.format === 'jsonl') {
    if (res.state === 'ready') {
      const { changes, ...header } = res
      emitJsonlPage({ kind: 'site-health-changes-header', ...header }, changes.map((record) => ({ project, fromRunId: res.fromRunId, toRunId: res.toRunId, ...record })))
    } else {
      emitJsonlPage({ kind: 'site-health-changes-header', ...res }, [])
    }
    return
  }
  if (isMachineFormat(opts.format)) {
    printJson(res)
    return
  }
  if (res.state === 'unavailable') {
    const hint = res.reason === 'details-unavailable' && opts.scope !== 'pages' ? ` ${RECENT_LINKS_ONLY} Use --scope pages to compare pages.` : ''
    console.log(`Agent Readiness changes unavailable: ${res.reason.replaceAll('-', ' ')}.${hint}`)
    return
  }
  if (res.state === 'incompatible') {
    console.log(`Agent Readiness changes unavailable: snapshots use incompatible ${res.mismatchedVersions.join(', ')} versions.`)
    return
  }
  const lines = [
    `Agent Readiness changes: ${res.fromRunId} → ${res.toRunId}`,
    `Filters: ${res.filters.scope} · ${res.filters.change}`,
  ]
  if (res.summaryState === 'exact' && res.summary !== null && res.total !== null) {
    lines.push(`Pages: +${res.summary.pages.added} / -${res.summary.pages.removed} / ${res.summary.pages.changed} changed`)
    lines.push(`Links: +${res.summary.links.added} / -${res.summary.links.removed} / ${res.summary.links.changed}`)
    lines.push(`${res.changes.length} of ${res.total} change(s)${res.nextCursor ? ' (more available)' : ''}`)
  } else {
    lines.push(`Summary: omitted on continuation; ${res.changes.length} returned change(s)${res.nextCursor ? ' (more available)' : ''}`)
  }
  if (res.changes.length > 0) {
    lines.push('', 'Changes:')
    for (const record of res.changes) lines.push(`  ${formatSiteHealthChangeRecord(record)}`)
  }
  if (res.nextCursor) lines.push(`Next cursor: ${res.nextCursor}`)
  console.log(lines.join('\n'))
}

function formatSiteHealthChangeRecord(record: SiteHealthChangeRecordDto): string {
  const target = record.entity === 'page'
    ? record.after?.url ?? record.before?.url ?? record.key
    : (() => {
        const edge = record.after ?? record.before
        return edge ? `${edge.sourceUrl} → ${edge.targetUrl}` : record.key
      })()
  const fields = record.changedFields.length > 0 ? ` (${record.changedFields.join(', ')})` : ''
  return `${record.entity} ${record.change}: ${target}${fields}`
}

/**
 * The caveat for a read answered from a crawl that stopped at its budget: a
 * page or link the list leaves out may exist beyond what was crawled. Null for
 * a complete crawl, and for a server too old to report completeness.
 */
const RECENT_LINKS_ONLY = 'Links are kept for recent scans only.'

/** An old scan keeps its pages but not its links, so an empty list there is not a finding. */
function linksRemovedNote(res: { linksRemovedAt?: string }): string | null {
  return res.linksRemovedAt ? 'Canonry keeps links for recent scans only, and has removed them for this one. Its pages and scores are still stored.' : null
}

function partialCrawlNote(res: { hasCrawlData: boolean; complete?: boolean; termination?: string | null }): string | null {
  if (!res.hasCrawlData || res.complete !== false) return null
  return `Partial crawl (${res.termination ?? 'incomplete'}): pages and links beyond the crawl budget were not observed, so a missing page or link is not proof it does not exist.`
}

function availableScanDateLines(dates: SiteCrawlAvailableScanDatesDto | undefined): string[] {
  if (!dates) return []
  return [
    `Known scan dates: ${dates.totalDates} distinct dates`,
    `Recent dates: ${dates.recentDates.join(', ') || 'none'}`,
    `Same month and day: ${dates.matchingMonthDayDates.join(', ') || 'none'} (${dates.matchingMonthDayTotal} distinct dates)`,
  ]
}

function inventorySummaryLines(summary: SiteCrawlInventorySummaryDto | null | undefined): string[] {
  if (!summary) return []
  const notFetched = summary.urlVersionsNotFetched ?? 0
  const urlVersions = summary.urlVersions + notFetched
  return [
    `Stored canonical pages: ${summary.total} total · ${summary.eligible} eligible · ${summary.excluded} excluded`,
    ...summary.excludedReasons.map(reason => `Excluded · ${reason.healthReason}: ${reason.pages}`),
    ...(urlVersions > 0
      ? [`URL versions (copies of a page, not scored): ${urlVersions}${notFetched > 0 ? ` (${notFetched} not fetched)` : ''}`]
      : []),
  ]
}

/** `canonry agent-readiness pages <project>` — cursor-paged crawl nodes. */
export async function technicalAeoCrawlPages(
  project: string,
  opts: {
    runId?: string
    date?: string
    nodeKey?: string
    healthState?: string
    inventoryEligible?: boolean
    fetchState?: string
    indexabilityState?: string
    auditState?: string
    urlVersions?: 'include' | 'exclude' | 'only'
    site?: string
    sort?: 'url' | 'path' | 'score-asc' | 'score-desc'
    cursor?: string
    limit?: number
    format?: string
  },
): Promise<void> {
  const res = await getClient().getTechnicalAeoCrawlPages(project, opts)
  if (opts.format === 'jsonl') {
    emitJsonlPage({
      kind: 'technical-aeo-crawl-pages-header',
      project,
      runId: res.runId,
      complete: res.complete,
      runSelection: res.runSelection,
      requestedDate: res.requestedDate,
      availableScanDates: res.availableScanDates,
      inventorySummary: res.inventorySummary,
      healthReasonCounts: res.healthReasonCounts,
      termination: res.termination,
      // Echoed as the server sent it; a server that predates the filter sends none.
      ...(res.site !== undefined ? { site: res.site } : {}),
      total: res.total,
      nextCursor: res.nextCursor,
    }, res.pages.map((page) => ({ project, runId: res.runId, ...page })))
    return
  }
  if (opts.format === 'json') {
    printJson(res)
    return
  }
  const note = partialCrawlNote(res)
  const inventoryLines = inventorySummaryLines(res.inventorySummary)
  if (res.pages.length === 0) {
    console.log([opts.date && !res.hasCrawlData ? `No persisted crawl pages for "${project}" on ${opts.date}.` : `No persisted crawl pages for "${project}".`, ...availableScanDateLines(res.availableScanDates), ...inventoryLines, ...(note ? [note] : [])].join('\n'))
    return
  }
  const lines = [`${res.pages.length} of ${res.total} crawl page(s)${res.site ? ` on ${res.site}` : ''}${res.nextCursor ? ' (more available)' : ''}:`, '']
  lines.push(...inventoryLines)
  lines.push(`${'Depth'.padStart(5)}  ${'Score'.padStart(5)}  ${'Page state'.padEnd(21)}  URL`)
  for (const page of res.pages) {
    const state = page.urlVersionOf ? 'url-version' : page.healthReason ?? page.healthState ?? page.indexabilityState
    lines.push(`${String(page.depth ?? '-').padStart(5)}  ${String(page.auditScore ?? '-').padStart(5)}  ${state.slice(0, 21).padEnd(21)}  ${page.url}`)
  }
  if (res.nextCursor) lines.push(`\nNext cursor: ${res.nextCursor}`)
  if (note) lines.push('', note)
  console.log(lines.join('\n'))
}

/** `canonry agent-readiness page-audit <project>` — one score with its exact evidence. */
export async function technicalAeoPageAudit(
  project: string,
  opts: { runId?: string; nodeKey?: string; url?: string; format?: string },
): Promise<void> {
  const res = await getClient().getTechnicalAeoPageAudit(project, {
    runId: opts.runId,
    nodeKey: opts.nodeKey,
    url: opts.url,
  })
  if (isMachineFormat(opts.format)) {
    printJson(res)
    return
  }
  if (res.state === 'no-crawl') {
    console.log(`No persisted Agent Readiness crawl for "${project}". ${scanHistoryHint(project, opts.runId)}`)
    return
  }
  const provenance = [`Run: ${res.runId} · ${res.complete ? 'complete' : 'partial'}`]
  if (!res.complete) provenance.push(`Partial crawl: ${res.termination ?? 'termination reason unavailable'}`)
  if (res.state === 'details-unavailable') {
    console.log([
      'Page audit details are unavailable for this retained crawl.',
      ...provenance,
    ].join('\n'))
    return
  }
  if (res.state === 'not-found') {
    console.log([
      'The selected page was not found in this crawl.',
      ...provenance,
    ].join('\n'))
    return
  }

  const lines = [
    `Page audit: ${res.auditScore == null ? 'not scored' : `${res.auditScore}/100`} · ${res.url}`,
    ...provenance,
  ]
  if (res.state === 'not-audited') {
    lines.push(`Audit evidence unavailable: page state is ${res.auditState}.`)
    console.log(lines.join('\n'))
    return
  }
  if (res.evidenceState === 'scores-only') {
    lines.push('Evidence: scores only; this historical row predates persisted finding prose.')
  }
  if (res.criticalDefects.length > 0) {
    lines.push('', 'Score-independent defects:')
    for (const defect of res.criticalDefects) {
      lines.push(`  [${defect.severity}] [${defect.id}] ${defect.detail}`)
      lines.push(`    Fix: ${defect.recommendation}`)
    }
  }
  if (res.factors.length > 0) {
    lines.push('', 'Factors:')
    for (const factor of res.factors) {
      const share = typeof factor.sharePct === 'number'
        ? ` · worth ${formatPercent(factor.sharePct, RatioUnits.percent)} of the page score`
        : ''
      lines.push(`  ${factor.name}: ${factor.score}/100 (${factor.status})${share}`)
      for (const finding of factor.findings) lines.push(`    [${finding.code}] ${finding.message}`)
      for (const recommendation of factor.recommendations) lines.push(`    Fix: ${recommendation}`)
    }
  }
  console.log(lines.join('\n'))
}

/** `canonry agent-readiness structure <project>` — exactly one site-hierarchy level. */
export async function technicalAeoStructure(
  project: string,
  opts: { runId?: string; site?: string; parentPath?: string; cursor?: string; limit?: number; format?: string },
): Promise<void> {
  const res = await getClient().getTechnicalAeoStructure(project, opts)
  if (opts.format === 'jsonl') {
    emitJsonlPage({
      kind: 'technical-aeo-structure-header',
      project,
      runId: res.runId,
      complete: res.complete,
      termination: res.termination,
      ...(res.site !== undefined ? { site: res.site } : {}),
      parentPath: res.parentPath,
      returned: res.children.length,
      nextCursor: res.nextCursor,
    }, res.children.map((child) => ({ project, runId: res.runId, parentPath: res.parentPath, ...child })))
    return
  }
  if (opts.format === 'json') {
    printJson(res)
    return
  }
  const note = partialCrawlNote(res)
  if (res.children.length === 0) {
    console.log([`No crawl structure below ${res.parentPath}${res.site ? ` on ${res.site}` : ''} for "${project}".`, ...(note ? [note] : [])].join('\n'))
    return
  }
  const lines = [`${res.children.length} child path(s) below ${res.parentPath}${res.site ? ` on ${res.site}` : ''}${res.nextCursor ? ' (more available)' : ''}:`, '']
  for (const child of res.children) {
    lines.push(`${String(child.pageCount).padStart(5)} pages  ${String(child.inventoryEligibleCount).padStart(5)} eligible  ${child.path}`)
  }
  if (res.nextCursor) lines.push(`\nNext cursor: ${res.nextCursor}`)
  if (note) lines.push('', note)
  console.log(lines.join('\n'))
}

/** `canonry agent-readiness links <project>` — bounded internal-link edge list. */
export async function technicalAeoInternalLinks(
  project: string,
  opts: { runId?: string; sourceUrl?: string; targetUrl?: string; followable?: boolean; cursor?: string; limit?: number; format?: string },
): Promise<void> {
  const res = await getClient().getTechnicalAeoInternalLinks(project, opts)
  if (opts.format === 'jsonl') {
    emitJsonlPage({
      kind: 'technical-aeo-internal-links-header',
      project,
      runId: res.runId,
      complete: res.complete,
      termination: res.termination,
      ...(res.linksRemovedAt ? { linksRemovedAt: res.linksRemovedAt } : {}),
      total: res.total,
      nextCursor: res.nextCursor,
    }, res.edges.map((edge) => ({ project, runId: res.runId, ...edge })))
    return
  }
  if (opts.format === 'json') {
    printJson(res)
    return
  }
  const removed = linksRemovedNote(res)
  if (removed) {
    console.log(removed)
    return
  }
  const note = partialCrawlNote(res)
  if (res.edges.length === 0) {
    console.log([`No persisted internal links for "${project}".`, ...(note ? [note] : [])].join('\n'))
    return
  }
  const lines = [`${res.edges.length} of ${res.total} internal link(s)${res.nextCursor ? ' (more available)' : ''}:`, '']
  for (const edge of res.edges) {
    lines.push(`${edge.followable ? 'follow' : 'nofollow'} ×${edge.occurrences}  ${edge.sourceUrl} → ${edge.targetUrl}`)
  }
  if (res.nextCursor) lines.push(`\nNext cursor: ${res.nextCursor}`)
  if (note) lines.push('', note)
  console.log(lines.join('\n'))
}

/** `canonry agent-readiness neighbors <project>` — bounded inbound/outbound edges for one page. */
export async function technicalAeoLinkNeighbors(
  project: string,
  opts: { runId?: string; nodeKey?: string; url?: string; limit?: number; format?: string },
): Promise<void> {
  const res = await getClient().getTechnicalAeoInternalLinkNeighbors(project, opts)
  if (isMachineFormat(opts.format)) {
    printJson(res)
    return
  }
  const removed = linksRemovedNote(res)
  if (removed) {
    console.log(removed)
    return
  }
  const title = res.url ?? res.nodeKey ?? 'page'
  const note = partialCrawlNote(res)
  const none = note ? '  (none observed in this partial crawl)' : '  (none)'
  const lines = [`Internal links for ${title}:`, '', 'Inbound:']
  for (const edge of res.inbound) lines.push(`  ${edge.sourceUrl} → ${edge.targetUrl}`)
  if (res.inbound.length === 0) lines.push(none)
  if (res.inboundTruncated) lines.push('  (truncated)')
  lines.push('', 'Outbound:')
  for (const edge of res.outbound) lines.push(`  ${edge.sourceUrl} → ${edge.targetUrl}`)
  if (res.outbound.length === 0) lines.push(none)
  if (res.outboundTruncated) lines.push('  (truncated)')
  if (note) lines.push('', note)
  console.log(lines.join('\n'))
}

/** `canonry agent-readiness dead-links <project>` — opt-in check state and bounded findings. */
export async function technicalAeoDeadLinks(
  project: string,
  opts: { runId?: string; cursor?: string; limit?: number; format?: string },
): Promise<void> {
  const res = await getClient().getTechnicalAeoDeadLinks(project, opts)
  if (opts.format === 'jsonl') {
    if ('deadLinks' in res) {
      const { deadLinks, ...header } = res
      emitJsonlPage({ kind: 'technical-aeo-dead-links-header', ...header }, deadLinks.map((finding) => ({ project, runId: res.runId, state: res.state, ...finding })))
    } else {
      emitJsonlPage({ kind: 'technical-aeo-dead-links-header', ...res }, [])
    }
    return
  }
  if (isMachineFormat(opts.format)) {
    printJson(res)
    return
  }
  if (res.state === 'disabled') {
    console.log(`Dead-link checks were disabled for crawl ${res.runId}. Re-run with \`--check-dead-links\` to enable them.`)
    return
  }
  if (res.state === 'unavailable') {
    console.log(`No dead-link check is available for "${project}".`)
    return
  }
  const lines = [`Dead links: ${res.found} found from ${res.checked} checked (${res.state})`]
  for (const finding of res.deadLinks) lines.push(`${finding.sourceUrl ?? '-'} → ${finding.targetUrl ?? '-'}`)
  if (res.unverified > 0) lines.push(unverifiedNote(res.unverified))
  if (res.nextCursor) lines.push(`Next cursor: ${res.nextCursor}`)
  console.log(lines.join('\n'))
}

/**
 * Say plainly that these were not checked. An operator reading a dead-link
 * report needs to know the difference between "your site has no broken links"
 * and "we could not reach some of them", and the second one is about us.
 */
function unverifiedNote(unverified: number): string {
  return `${unverified} link${unverified === 1 ? '' : 's'} could not be checked (the crawler never got a response). Not counted as broken; re-run to retry.`
}

function formatDeadLinkState(value: { state: string; checked?: number; found?: number; unverified?: number }): string {
  if (value.state === 'disabled') return 'disabled (opt in with --check-dead-links)'
  if (value.state === 'unavailable') return 'unavailable'
  const unverified = value.unverified ?? 0
  const suffix = unverified > 0 ? `, ${unverified} unchecked` : ''
  return `${value.found ?? 0} found / ${value.checked ?? 0} checked${suffix} (${value.state})`
}

// Finding messages and example URLs can contain text derived from a scanned page.
function previewText(value: string): string {
  return stripVTControlCharacters(value).replace(/\p{Cc}+/gu, ' ').trim()
}

async function waitedIssuePreview(client: ReturnType<typeof getClient>, project: string, runId: string): Promise<string[]> {
  let result: SiteAuditIssuesResponseDto
  try {
    result = await client.getSiteAuditIssues(project, { runId, limit: 3 })
  } catch {
    return ['Could not read stored findings for this scan.']
  }
  if (result.runId !== runId || result.state === 'no-crawl' || result.state === 'unavailable' || result.total === null) {
    return ['Stored findings are unavailable for this scan.']
  }
  if (result.issues.length === 0) {
    return [result.state === 'partial'
      ? 'No issue groups were recorded in the available evidence (partial coverage).'
      : 'No issue groups were found by the recorded checks.']
  }
  const coverage = result.state === 'partial' ? ' (partial coverage)' : ''
  const lines = [`Showing ${result.issues.length} of ${result.total} recorded issue groups${coverage}:`]
  for (const issue of result.issues) {
    const name = previewText(issue.message) || previewText(issue.code)
    lines.push(`  [${issue.disposition}] ${name} · ${issue.affectedPages} affected ${issue.affectedPages === 1 ? 'page' : 'pages'}`)
    const example = issue.examples.find(page => page.recommendationsScope === SiteAuditIssueRecommendationScopes.issue
      && !page.recommendationsTruncated && page.recommendations[0]?.trim())
    if (example) lines.push(`    Guidance for ${previewText(example.url)}: ${previewText(example.recommendations[0]!)}`)
  }
  return lines
}

/** `canonry agent-readiness run <project>` — trigger a site-audit run. Mutation → json (not jsonl). */
export async function technicalAeoRun(
  project: string,
  opts: Partial<SiteAuditRunRequest> & { wait?: boolean; format?: string },
): Promise<void> {
  const client = getClient()
  const { runId, status } = await client.triggerSiteAudit(project, {
    sitemapUrl: opts.sitemapUrl,
    limit: opts.limit,
    maxPages: opts.maxPages,
    maxEdges: opts.maxEdges,
    maxDepth: opts.maxDepth,
    // Explicit opt-in: absence and false are both intentionally disabled.
    checkDeadLinks: opts.checkDeadLinks === true,
    includeGeo: opts.includeGeo === true,
    includeAgentSkills: opts.includeAgentSkills ?? true,
    // Omitted unless given, so the project's saved sites apply.
    ...(opts.expectedMainDomain !== undefined ? { expectedMainDomain: opts.expectedMainDomain } : {}),
    ...(opts.sites !== undefined ? { sites: opts.sites } : {}),
  })

  if (!opts.wait) {
    if (isMachineFormat(opts.format)) {
      printJson({ runId, status })
      return
    }
    console.log(
      `Agent Readiness audit scan started (run ${runId}, status ${status}). Use \`canonry agent-readiness progress ${project} --run-id ${runId}\` to check status, or pass --wait.`,
    )
    return
  }

  const machine = isMachineFormat(opts.format)
  const deadline = Date.now() + 15 * 60 * 1000
  if (!machine) process.stderr.write('Scanning')
  let progress: SiteAuditRunProgressDto
  let currentStatus = status
  do {
    if (scanInProgress(currentStatus)) await new Promise((r) => setTimeout(r, 2000))
    progress = await client.getTechnicalAeoProgress(project, runId)
    currentStatus = progress.status
    if (!machine) process.stderr.write('.')
  } while (scanInProgress(currentStatus) && Date.now() < deadline)
  if (!machine) process.stderr.write('\n')

  if (machine) {
    printJson({
      runId,
      status: progress.status,
      ...(progress.error && { error: progress.error }),
      ...(progress.termination && { termination: progress.termination }),
    })
    return
  }
  const lines = [`Agent Readiness audit scan ${progress.status} (run ${runId}).`, ...scanDiagnosticLines(progress)]
  const pagesErrored = progress.attempt?.pagesErrored ?? 0
  if (pagesErrored > 0) lines.push(`${pagesErrored} ${pagesErrored === 1 ? 'page had' : 'pages had'} errors.`)
  if (progress.status === 'completed' || progress.status === 'partial') {
    if (pagesErrored > 0) lines.push(`Inspect saved fetch errors: canonry agent-readiness pages ${project} --run-id ${runId} --fetch-state fetch-error`)
    // A terminal audit with no scored pages has already reported its reason above.
    if (!progress.error) lines.push(...await waitedIssuePreview(client, project, runId))
    lines.push(
      `Inspect crawl coverage and skipped sites: canonry agent-readiness overview ${project} --run-id ${runId}`,
      `Inspect findings: canonry agent-readiness issues ${project} --run-id ${runId}`,
    )
  } else if (scanInProgress(progress.status)) {
    lines.push(`The 15-minute wait ended. Follow this scan with canonry agent-readiness progress ${project} --run-id ${runId}`)
  }
  console.log(lines.join('\n'))
}
