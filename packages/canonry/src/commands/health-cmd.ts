import { formatPercent } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { emitJsonl, printJson } from '../cli-output.js'
import { citedBase } from '../snapshot-cell.js'

/**
 * A mention rate and its base: the pairs answered with a web search. A null
 * rate means every answer skipped it, which reads "not measured", never 0%.
 */
function mentionedText(rate: number | null, mentioned: number, searched: number, unit = ''): string {
  return rate === null ? 'mentions not measured' : `${formatPercent(rate)} mentioned (${mentioned}/${searched}${unit})`
}

/**
 * A cited rate and its base. The base is the pairs whose sources were
 * checked; a null rate means none were, which reads "not measured", never 0%.
 */
function citedText(rate: number | null, cited: number, measured: number): string {
  return rate === null ? 'not measured' : `${formatPercent(rate)} cited (${cited}/${measured})`
}

export async function showHealth(
  project: string,
  opts: { history?: boolean; limit?: number; format?: string },
): Promise<void> {
  const client = createApiClient()

  if (opts.history) {
    const snapshots = await client.getHealthHistory(project, opts.limit)

    if (opts.format === 'json') {
      printJson(snapshots)
      return
    } else if (opts.format === 'jsonl') {
      // Stream one self-contained snapshot per line. Prepend `project` (which
      // the snapshot itself doesn't name) so a line lifted out of the history
      // envelope still says which project it describes.
      emitJsonl(snapshots.map(snap => ({ project, ...snap })))
      return
    }

    if (snapshots.length === 0) {
      console.log('No health history available.')
      return
    }

    // Mention leads, cited second — both signals are independent and shown
    // side by side (never one in place of the other).
    // Cited is out of the pairs whose sources were checked: an engine that
    // returns no sources is not measured for citation, never a miss.
    console.log('Date                      Mention Rate  Mentioned/Checked   Cited Rate   Cited/Checked')
    console.log('─'.repeat(88))
    for (const snap of snapshots) {
      const mRate = snap.overallMentionRate === null ? 'not measured' : formatPercent(snap.overallMentionRate).padStart(6)
      const skipped = snap.excludedNoRetrievalPairs ?? 0
      const searched = snap.totalPairs - skipped
      const mRatio = `${snap.mentionedPairs}/${searched}`.padEnd(15)
      const cRate = snap.overallCitedRate === null ? 'not measured' : formatPercent(snap.overallCitedRate).padStart(6)
      const cRatio = `${snap.citedPairs}/${citedBase(searched, snap.citationNotMeasuredPairs)}`
      const date = snap.createdAt.slice(0, 19).padEnd(25)
      console.log(`${date} ${mRate}        ${mRatio}   ${cRate}        ${cRatio}${skipped > 0 ? `   ${skipped} skipped search` : ''}`)
    }
    return
  }

  const health = await client.getHealth(project)

  // The default path returns a single health object, not a list. jsonl maps
  // onto json here (one machine object, same bytes) rather than falling
  // through to human text.
  if (opts.format === 'json' || opts.format === 'jsonl') {
    printJson(health)
    return
  }

  if (health.status === 'no-data') {
    console.log('No health data yet — run a sweep first (canonry run <project>).')
    return
  }

  // Mention leads, cited second — two independent signals, both surfaced.
  const notMeasured = health.citationNotMeasuredPairs
  // A server that predates the count sends none and read every pair as searched.
  const skipped = health.excludedNoRetrievalPairs ?? 0
  const searched = health.totalPairs - skipped
  console.log(`Health: ${mentionedText(health.overallMentionRate, health.mentionedPairs, searched, ' pairs')}`)
  console.log(health.overallCitedRate === null
    ? searched > 0 || skipped === 0 ? `        citations not measured (no pair's engine returns sources, ${notMeasured} pairs)` : '        citations not measured'
    : `        ${formatPercent(health.overallCitedRate)} cited (${health.citedPairs}/${citedBase(searched, notMeasured)} pairs)${notMeasured > 0 ? `, ${notMeasured} not measured (no sources)` : ''}`)
  if (skipped > 0) console.log(`        ${skipped} of ${health.totalPairs} pairs left out: answered without a web search`)
  console.log('')

  if (health.providerBreakdown && Object.keys(health.providerBreakdown).length > 0) {
    console.log('Provider Breakdown:')
    for (const [provider, stats] of Object.entries(health.providerBreakdown)) {
      const answers = stats.total - (stats.excludedNoRetrieval ?? 0)
      console.log(`  ${provider.padEnd(15)} ${mentionedText(stats.mentionRate, stats.mentioned, answers)}   ${citedText(stats.citedRate, stats.cited, citedBase(answers, stats.citationNotMeasured))}`)
    }
  }
}
