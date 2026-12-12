import {
  formatPercent,
  shareOfVoiceLabel,
  shareOfVoiceReason,
  type VisibilityStatsDto,
  type VisibilityStatsByTopic,
  type VisibilityStatsCounts,
  type VisibilityCompareDto,
  isVisibilityCompareClassMetric,
  type VisibilityCompareSelection,
  type VisibilityCompareMetric,
  type VisibilityCompareMetricKey,
  type VisibilityCompareMetricPeriod,
} from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat, usageError } from '../cli-error.js'
import { emitJsonl, printJson } from '../cli-output.js'
import { citedBase } from '../snapshot-cell.js'

export interface VisibilityStatsOptions {
  since?: string
  until?: string
  month?: string
  lastRuns?: number
  /** `provider` (per-engine breakdown) or `topic` (one row per query topic). */
  groupBy?: 'provider' | 'topic'
  /** A topic name or id, or "Unassigned": narrows every figure to its current queries. */
  topic?: string
  shareOfVoice?: boolean
  /** Which query class share of voice and the by-topic rows cover. Defaults to `non-brand` server-side. */
  queryClass?: 'branded' | 'non-brand'
  format?: string
}

/** `canonry visibility-stats <project>` — per-query mention/citation rates with sample size. Collection → supports jsonl. */
export async function showVisibilityStats(project: string, opts: VisibilityStatsOptions): Promise<void> {
  const client = createApiClient()
  const data = await client.getVisibilityStats(project, {
    since: opts.since,
    until: opts.until,
    month: opts.month,
    lastRuns: opts.lastRuns,
    groupBy: opts.groupBy,
    shareOfVoice: opts.shareOfVoice,
    queryClass: opts.queryClass,
    topic: opts.topic,
  })

  if (opts.format === 'jsonl') {
    // Primary collection = per-query rows, or the topic rows when grouped by
    // topic. Stamp the context each row loses by leaving the envelope.
    if (data.byTopic) {
      const { membership, queryClass } = data.byTopic
      emitJsonl(data.byTopic.rows.map((row) => ({ project: data.project, runCount: data.window.runCount, membership, queryClass, ...row })))
      return
    }
    emitJsonl(data.queries.map((q) => ({ project: data.project, runCount: data.window.runCount, ...(data.topic ? { topic: data.topic.name } : {}), ...q })))
    return
  }
  if (opts.format === 'json') {
    printJson(data)
    return
  }

  printVisibilityStats(data)
}


// ── visibility-compare (month over month) ────────────────────────────────────

export interface VisibilityCompareOptions extends VisibilityCompareSelection {
  from?: string
  to?: string
  format?: string
}

/** `canonry visibility-compare <project> --from <YYYY-MM> --to <YYYY-MM>` — object command; jsonl degrades to json. */
export async function showVisibilityCompare(project: string, opts: VisibilityCompareOptions): Promise<void> {
  if (!opts.from || !opts.to) {
    throw usageError('Error: visibility-compare requires --from <YYYY-MM> and --to <YYYY-MM>', {
      message: 'visibility-compare requires --from <YYYY-MM> and --to <YYYY-MM>',
      details: { command: 'visibility-compare' },
    })
  }
  const client = createApiClient()
  const data = await client.getVisibilityCompare(project, opts.from, opts.to, { scope: opts.scope, scopeKey: opts.scopeKey, marketKey: opts.marketKey, provider: opts.provider, location: opts.location })

  if (isMachineFormat(opts.format)) {
    printJson(data)
    return
  }
  printVisibilityCompare(data)
}

/** A metric period as `"2.1% [1.3%, 3.5%]"`, or `"no data"` when the sample was empty. */
function periodCell(p: VisibilityCompareMetricPeriod): string {
  if (p.availability === 'classification-unavailable') return 'unavailable: query classification'
  if (p.availability === 'no-competitive-frame') {
    return `unavailable: no competitive frame (${p.numerator} observed)`
  }
  if (p.point === null || p.ciLow === null || p.ciHigh === null) return 'no data'
  return `${formatPercent(p.point)} [${formatPercent(p.ciLow)}, ${formatPercent(p.ciHigh)}]`
}

function verdictCell(m: VisibilityCompareMetric): string {
  switch (m.verdict) {
    case 'within-noise':
      return 'within noise'
    case 'insufficient-data':
      return 'no data'
    case 'moved':
      return `moved ${m.direction === 'down' ? 'down' : m.direction === 'up' ? 'up' : ''}`.trim()
    case 'model-discontinuous':
      return 'model discontinuity'
    case 'model-unknown':
      return 'model unknown'
  }
}

function metricQueryClassLabel(metric: VisibilityCompareMetric): string {
  switch (metric.queryClass) {
    case 'branded':
      return 'branded queries'
    case 'non-brand':
      return 'non-brand queries'
    case 'pooled':
      return 'pooled queries; classification unavailable'
    case 'all':
      return 'branded and non-brand pooled'
  }
}

/**
 * Table order: share of voice, then the class rates (non-brand first), then
 * the two compatibility rates that pool both classes. JSON keeps the API's order.
 */
const COMPARE_ROW_ORDER: Record<VisibilityCompareMetricKey, number> = {
  'mention-share-of-voice': 0,
  'cited-share-of-voice': 1,
  'mention-rate-non-brand': 2,
  'cited-rate-non-brand': 3,
  'mention-rate-branded': 4,
  'cited-rate-branded': 5,
  'mention-rate': 6,
  'cited-rate': 7,
}

/** The selection a scoped table is over, so it is never read as the whole project. */
function selectionLabel(selection: VisibilityCompareSelection | undefined): string | null {
  if (!selection) return null
  const parts: string[] = []
  if (selection.scope && selection.scope !== 'project') parts.push(`${selection.scope} ${selection.scopeKey ?? ''}`.trim())
  if (selection.marketKey) parts.push(`market ${selection.marketKey}`)
  if (selection.provider) parts.push(`engine ${selection.provider}`)
  if (selection.location) parts.push(`location ${selection.location}`)
  return parts.length > 0 ? parts.join(' · ') : null
}

function printVisibilityCompare(data: VisibilityCompareDto): void {
  console.log(`AEO month over month: ${data.project}   ${data.from.month} -> ${data.to.month}`)
  const selection = selectionLabel(data.selection)
  if (selection) console.log(`Selection: ${selection}`)
  const b = data.basket
  const excl: string[] = []
  if (b.excludedFromOnly > 0) excl.push(`${b.excludedFromOnly} only in ${data.from.month}`)
  if (b.excludedToOnly > 0) excl.push(`${b.excludedToOnly} only in ${data.to.month}`)
  if (b.excludedProviders.length > 0) excl.push(`engines dropped: ${b.excludedProviders.join(', ')}`)
  console.log(`Basket: ${b.queryCount} quer${b.queryCount === 1 ? 'y' : 'ies'}, ${b.providers.length} engine(s)${excl.length ? ` (excluded: ${excl.join('; ')})` : ''}`)
  const sweeps = `Sweeps: ${data.from.month} ${data.from.runCount}, ${data.to.month} ${data.to.runCount}`
  const low = data.from.lowRunCount || data.to.lowRunCount
  console.log(low ? `${sweeps}  (below the 5-sweep floor — intervals are wide, a "moved" verdict is unlikely to be reachable)` : sweeps)
  if (data.continuity.status !== 'comparable') {
    console.log(`Continuity: ${data.continuity.status.replace('-', ' ')} — no directional call is made.`)
  }
  console.log('')

  if (data.classComparison) {
    const frame = data.classComparison
    console.log(`Class metrics basket (frozen Advanced): ${frame.basket.queryCount} queries; engines: ${frame.basket.providers.join(', ') || 'none'}`)
    const classSweeps = `Class basket sweeps: ${frame.from.month} ${frame.from.runCount}, ${frame.to.month} ${frame.to.runCount}; continuity: ${frame.continuity.status}`
    // The class rates rest on their own sweeps, which can be fewer than the project's.
    const classLow = frame.from.lowRunCount || frame.to.lowRunCount
    console.log(classLow ? `${classSweeps}  (below the 5-sweep floor — class intervals are wide, a "moved" verdict is unlikely to be reachable)` : classSweeps)
    for (const provider of frame.continuity.providers) {
      if (provider.status !== 'included') console.log(`Class basket excludes ${provider.provider}: ${provider.fromModels.join('/') || '?'} -> ${provider.toModels.join('/') || '?'} (${provider.status})`)
    }
    console.log('')
  }

  // Column widths.
  const metrics = [...data.metrics].sort((a, b) => COMPARE_ROW_ORDER[a.key] - COMPARE_ROW_ORDER[b.key])
  const rows = metrics.map((m) => ({
    label: `${m.label} · ${metricQueryClassLabel(m)}${data.classComparison && isVisibilityCompareClassMetric(m.key) ? ' · class basket' : ''}${m.driftRobust ? ' *' : ''}`,
    to: periodCell(m.to),
    from: periodCell(m.from),
    verdict: verdictCell(m),
  }))
  rows.push({
    label: 'Queries named (count)',
    to: `${data.queriesMentioned.to.count} of ${data.queriesMentioned.to.of}`,
    from: `${data.queriesMentioned.from.count} of ${data.queriesMentioned.from.of}`,
    verdict: '',
  })
  const w = (sel: (r: (typeof rows)[number]) => string, head: string) =>
    Math.max(head.length, ...rows.map((r) => sel(r).length))
  const lw = w((r) => r.label, 'Metric')
  const tw = w((r) => r.to, data.to.month)
  const fw = w((r) => r.from, data.from.month)
  console.log(`  ${'Metric'.padEnd(lw)}  ${data.to.month.padEnd(tw)}  ${data.from.month.padEnd(fw)}  Verdict`)
  for (const r of rows) {
    console.log(`  ${r.label.padEnd(lw)}  ${r.to.padEnd(tw)}  ${r.from.padEnd(fw)}  ${r.verdict}`)
  }
  console.log('')
  console.log('  * share of voice is less exposed to broad model-wide naming propensity; model continuity is still required.')
  if (metrics.some((m) => m.queryClass === 'all')) {
    const split = metrics.some((m) => isVisibilityCompareClassMetric(m.key) && m.from.availability !== 'classification-unavailable')
    console.log(split
      ? '  Rows marked "branded and non-brand pooled" mix both query classes, kept for compatibility; quote the non-brand or branded row instead.'
      : '  Rows marked "branded and non-brand pooled" mix both query classes; this comparison could not split them by class.')
  }
  for (const provider of data.continuity.providers) {
    if (provider.status !== 'included') {
      console.log(`  Excluded for model continuity: ${provider.provider} (${provider.fromModels.join('/') || '?'} -> ${provider.toModels.join('/') || '?'}; ${provider.status.replace('-', ' ')})`)
    }
  }
}

/**
 * Cited = cited over the snapshots whose citation was measured; `n/m` when
 * every snapshot came from an engine that returns no sources. Mentioned =
 * mentioned/checked (checked excludes "not checked").
 */
function citedCell(c: VisibilityStatsCounts): string {
  const measured = citedBase(c.total, c.citationNotMeasured)
  return measured === 0 && c.total > 0 ? 'n/m' : `${c.cited}/${measured}`
}
function mentionedCell(c: VisibilityStatsCounts): string {
  return `${c.mentioned}/${c.checked}`
}

/** The class a by-topic table covers, printed with the numbers so it is never implied. */
function topicScopeLabel(queryClass: VisibilityStatsByTopic['queryClass']): string {
  return queryClass === 'pooled' ? 'pooled queries · classification unavailable' : `${queryClass} queries`
}

function printByTopic(byTopic: VisibilityStatsByTopic): void {
  console.log(`By topic (${topicScopeLabel(byTopic.queryClass)} · current membership: each topic's history is how the queries in it now performed)`)
  const otherClass = byTopic.rows.reduce((sum, row) => sum + row.otherClassQueryCount, 0)
  if (byTopic.queryClass !== 'pooled' && otherClass > 0) {
    const other = byTopic.queryClass === 'non-brand' ? 'branded' : 'non-brand'
    console.log(`  ${otherClass} ${other} quer${otherClass === 1 ? 'y' : 'ies'} left out on purpose; re-run with --query-class ${other} for those`)
  }
  console.log('')
  // An empty Unassigned row is noise beside the topics; JSON keeps it. A read
  // narrowed to Unassigned keeps its one row, so the table is never header-only.
  const rows = byTopic.rows.length === 1
    ? byTopic.rows
    : byTopic.rows.filter(row => row.topicId !== null || row.queryCount > 0 || row.otherClassQueryCount > 0)
  // Mention share, when the read asked for it: one per topic, none per engine.
  const withShare = rows.some(row => row.shareOfVoice !== undefined)
  const shareCell = (sov: VisibilityStatsByTopic['rows'][number]['shareOfVoice']): string =>
    sov?.percent === null || sov?.percent === undefined ? '—' : formatPercent(sov.percent, 'percent')
  const lines = rows.flatMap((row) => [
    { label: row.name, queries: String(row.queryCount), answers: String(row.total), cited: citedCell(row), citedPct: formatPercent(row.citedRate), ment: mentionedCell(row), mentPct: formatPercent(row.mentionRate), share: shareCell(row.shareOfVoice) },
    ...row.providers.map((p) => ({ label: `  ${p.provider}`, queries: '', answers: String(p.total), cited: citedCell(p), citedPct: formatPercent(p.citedRate), ment: mentionedCell(p), mentPct: formatPercent(p.mentionRate), share: '' })),
  ])
  const width = (pick: (line: (typeof lines)[number]) => string, head: string) => Math.max(head.length, ...lines.map(line => pick(line).length))
  const lw = width(l => l.label, 'Topic')
  const qw = width(l => l.queries, 'Queries')
  const aw = width(l => l.answers, 'Answers')
  const cw = width(l => l.cited, 'Cited')
  const mw = width(l => l.ment, 'Mentioned')
  const sw = width(l => l.share, 'Mention share')
  const header = ['Topic'.padEnd(lw), 'Queries'.padStart(qw), 'Answers'.padStart(aw), 'Cited'.padEnd(cw), 'Cited%'.padStart(7), 'Mentioned'.padEnd(mw), 'Ment%'.padStart(7), ...(withShare ? ['Mention share'.padStart(sw)] : [])].join('  ')
  console.log(header)
  console.log('─'.repeat(header.length))
  for (const l of lines) {
    console.log([l.label.padEnd(lw), l.queries.padStart(qw), l.answers.padStart(aw), l.cited.padEnd(cw), l.citedPct.padStart(7), l.ment.padEnd(mw), l.mentPct.padStart(7), ...(withShare ? [l.share.padStart(sw)] : [])].join('  '))
  }
  if (withShare) {
    // Every row is counted against one competitor set: the pins, or the
    // competitors observed across the whole read.
    const observed = rows.some(row => row.shareOfVoice?.basis === 'observed')
    const against = observed ? 'the observed competitors (one set for every topic)' : 'your tracked competitors'
    console.log(`\nMention share = your mentions out of all mentions of you and ${against} in that topic's answers`)
  }
}

function printVisibilityStats(data: VisibilityStatsDto): void {
  const w = data.window
  const windowParts: string[] = [`${w.runCount} run(s)`]
  if (w.lastRuns !== null) windowParts.push(`last ${w.lastRuns}`)
  if (w.since !== null) windowParts.push(`since ${w.since}`)
  if (w.until !== null) windowParts.push(`until ${w.until}`)

  console.log('Visibility stats (cited = source list, mentioned = answer text)')
  console.log(`Window: ${windowParts.join(' · ')}`)
  if (data.topic) console.log(`Topic: ${data.topic.name} (its current queries only)`)
  console.log('Cited = cited/measured snapshots (n/m: the engine returns no sources) · Mentioned = mentioned/checked (checked excludes "not checked")')
  console.log('')

  if (data.byTopic) {
    printByTopic(data.byTopic)
    printShareOfVoice(data.shareOfVoice)
    return
  }

  if (data.queries.length === 0) {
    console.log('No answer-visibility snapshots in this window — run a sweep first (canonry run <project>).')
    return
  }

  const rows = data.queries.map((q) => ({
    label: q.query,
    cited: citedCell(q),
    citedPct: formatPercent(q.citedRate),
    ment: mentionedCell(q),
    mentPct: formatPercent(q.mentionRate),
  }))

  const queryWidth = Math.max(7, ...rows.map((r) => r.label.length))
  const citedWidth = Math.max(7, ...rows.map((r) => r.cited.length))
  const mentWidth = Math.max(9, ...rows.map((r) => r.ment.length))

  const header = [
    'Query'.padEnd(queryWidth),
    'Cited'.padEnd(citedWidth),
    'Cited%'.padStart(7),
    'Mentioned'.padEnd(mentWidth),
    'Ment%'.padStart(7),
  ].join('  ')
  console.log(header)
  console.log('─'.repeat(header.length))
  for (const r of rows) {
    console.log(
      [
        r.label.padEnd(queryWidth),
        r.cited.padEnd(citedWidth),
        r.citedPct.padStart(7),
        r.ment.padEnd(mentWidth),
        r.mentPct.padStart(7),
      ].join('  '),
    )
  }
  console.log('─'.repeat(header.length))
  console.log(
    [
      'TOTAL'.padEnd(queryWidth),
      citedCell(data.totals).padEnd(citedWidth),
      formatPercent(data.totals.citedRate).padStart(7),
      mentionedCell(data.totals).padEnd(mentWidth),
      formatPercent(data.totals.mentionRate).padStart(7),
    ].join('  '),
  )
  // TOTAL pools branded and non-brand questions; print the split under it so
  // the competitive (non-brand) figure is never read off the pooled line.
  const split = data.byQueryClass
  if (split) {
    for (const [label, counts] of [['  non-brand', split.nonBrand], ['  branded', split.branded], ['  unclassified', split.unclassified]] as const) {
      if (counts.total === 0) continue
      console.log(
        [
          label.padEnd(queryWidth),
          citedCell(counts).padEnd(citedWidth),
          formatPercent(counts.citedRate).padStart(7),
          mentionedCell(counts).padEnd(mentWidth),
          formatPercent(counts.mentionRate).padStart(7),
        ].join('  '),
      )
    }
  }

  if (data.groupBy === 'provider' && data.byProvider && data.byProvider.length > 0) {
    console.log('')
    console.log('By provider (pooled across queries):')
    const provWidth = Math.max(8, ...data.byProvider.map((p) => p.provider.length))
    for (const p of data.byProvider) {
      console.log(
        [
          `  ${p.provider}`.padEnd(provWidth + 2),
          citedCell(p).padEnd(citedWidth),
          formatPercent(p.citedRate).padStart(7),
          mentionedCell(p).padEnd(mentWidth),
          formatPercent(p.mentionRate).padStart(7),
        ].join('  '),
      )
    }
  }

  printShareOfVoice(data.shareOfVoice)
}

function printShareOfVoice(sov: VisibilityStatsDto['shareOfVoice']): void {
  if (sov) {
    console.log('')
    const pctStr = sov.availability !== undefined ? shareOfVoiceLabel(sov.percent, sov) : sov.percent !== null
      ? formatPercent(sov.percent, 'percent')
      : sov.competitorCount === 0
        ? '— (no competitors configured)'
        : sov.snapshotsWithAnswerText === 0
          ? '— (no answer text in scope)'
          : '— (no brands mentioned in scope)'
    // The class is printed with the number, never implied. A reader who sees
    // only this line still has to be able to tell a category figure from a
    // brand-recall one.
    const scope = sov.queryClass === 'pooled'
      ? 'pooled queries · classification unavailable'
      : `${sov.queryClass} queries`
    console.log(
      `Share of voice (${scope}${sov.measurementScope === 'all-markets' ? ' · all markets' : ''}): ${pctStr}  (you ${sov.projectMentions} vs competitors ${sov.competitorMentions} brand mentions across ${sov.snapshotsWithAnswerText} answers)`,
    )
    if (sov.reason) console.log(`  ${shareOfVoiceReason(sov.reason)}`)
    if (sov.queryClass === 'non-brand') {
      console.log('  branded queries excluded on purpose — re-run with --query-class branded for brand recall')
    }
    if (sov.projectRank !== null && sov.projectRank !== undefined) {
      console.log(`  You rank ${sov.projectRank} of ${sov.competitorCount + 1} by brand mentions`)
    }
    for (const c of sov.perCompetitor.slice(0, 8)) {
      const rank = c.rank === null || c.rank === undefined ? '' : `${c.rank}. `
      const share = c.share === null || c.share === undefined ? '' : `  (${formatPercent(c.share, 'percent')})`
      console.log(`  ${rank}${c.domain}: ${c.mentions}${share}`)
    }
  }
}
