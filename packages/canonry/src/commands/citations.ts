import {
  shellQuote,
  type CitationUrlsResponse,
  type CitationVisibilityResponse,
  type CitedSocialLookupResponse,
  type CitedSocialResponse,
} from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat } from '../cli-error.js'
import { emitJsonl, printJson } from '../cli-output.js'
import { SNAPSHOT_CELL_LEGEND, citationGlyph, citedBase, mentionGlyph } from '../snapshot-cell.js'

export async function showCitationVisibility(
  project: string,
  opts: { format?: string },
): Promise<void> {
  const client = createApiClient()
  const data = await client.getCitationVisibility(project)

  if (isMachineFormat(opts.format)) {
    printJson(data)
    return
  }

  if (data.status === 'no-data') {
    if (data.reason === 'no-queries') {
      console.log(`No queries configured. Add some with \`canonry query add ${shellQuote(project)} <query>\`.`)
    } else {
      console.log('No citation data yet — run a sweep first (canonry run <project>).')
    }
    return
  }

  printSummary(data)
  console.log('')
  printCoverage(data)
  if (data.competitorGaps.length > 0) {
    console.log('')
    printGaps(data)
  }
}

function printSummary(data: CitationVisibilityResponse): void {
  const {
    providersCiting,
    providersMentioning,
    providersConfigured,
    providersCitationNotMeasured,
    totalQueries,
    queriesCitedAndMentioned,
    queriesCitedOnly,
    queriesMentionedOnly,
    queriesInvisible,
    queriesCitationNotMeasured,
  } = data.summary
  console.log('AEO visibility (citations + mentions)')
  if (data.summary.latestRunAt) {
    console.log(`Latest run:           ${data.summary.latestRunAt}`)
  }
  // An engine that returns no sources is out of the cited base, never a miss.
  const notMeasuredNote = providersCitationNotMeasured > 0
    ? ` (${providersCitationNotMeasured} not measured: no sources)`
    : ''
  console.log(`Cited in sources:     ${providersCiting}/${citedBase(providersConfigured, providersCitationNotMeasured)} engines${notMeasuredNote}`)
  console.log(`Mentioned in answers: ${providersMentioning}/${providersConfigured} engines`)
  console.log('')
  console.log(`Queries (${totalQueries} total):`)
  console.log(`  cited + mentioned:  ${queriesCitedAndMentioned}`)
  console.log(`  cited only:         ${queriesCitedOnly}`)
  console.log(`  mentioned only:     ${queriesMentionedOnly}`)
  console.log(`  invisible:          ${queriesInvisible}`)
  if (queriesCitationNotMeasured > 0) {
    console.log(`  citation not measured (no sources): ${queriesCitationNotMeasured}`)
  }
}

function printCoverage(data: CitationVisibilityResponse): void {
  if (data.byQuery.length === 0) {
    console.log('No query coverage rows.')
    return
  }
  // Build a stable provider column order from any row that has providers
  const providerSet = new Set<string>()
  for (const row of data.byQuery) {
    for (const p of row.providers) providerSet.add(p.provider)
  }
  const providerColumns = Array.from(providerSet).sort()

  if (providerColumns.length === 0) {
    console.log('Per-query coverage:')
    for (const row of data.byQuery) {
      console.log(`  ${row.query.padEnd(35)} no snapshots`)
    }
    return
  }

  // Each cell is two glyphs: citation state then mention state. Legend printed
  // above the table so the symbols are unambiguous to scripts and humans both.
  // Width grows with the longest provider name so headers like "perplexity"
  // stay aligned with the 2-char cells underneath.
  const cellWidth = Math.max(6, ...providerColumns.map(p => p.length))
  const queryWidth = Math.max(7, ...data.byQuery.map(r => r.query.length))
  const header = ['Query'.padEnd(queryWidth), ...providerColumns.map(p => p.padEnd(cellWidth)), 'Cite', 'Ment'].join('  ')
  console.log(`Per-query coverage:  ${SNAPSHOT_CELL_LEGEND}`)
  console.log(header)
  console.log('─'.repeat(header.length))
  for (const row of data.byQuery) {
    const cells = providerColumns.map(p => {
      const provider = row.providers.find(x => x.provider === p)
      if (!provider) return '–'.padEnd(cellWidth)
      return `${citationGlyph(provider.citationState)}${mentionGlyph(provider.mentioned)}`.padEnd(cellWidth)
    })
    // Cited is out of the engines whose answers carried sources.
    const citationBase = citedBase(row.totalProviders, row.citationNotMeasured)
    const citeCol = citationBase > 0 ? `${row.citedCount}/${citationBase}` : '·'
    const mentCol = `${row.mentionedCount}/${row.totalProviders}`
    console.log([row.query.padEnd(queryWidth), ...cells, citeCol, mentCol].join('  '))
  }
}

function printGaps(data: CitationVisibilityResponse): void {
  console.log('Competitor gaps (not cited but a competitor is):')
  const queryWidth = Math.max(7, ...data.competitorGaps.map(g => g.query.length))
  const providerWidth = Math.max(8, ...data.competitorGaps.map(g => g.provider.length))
  for (const gap of data.competitorGaps) {
    console.log(
      `  ${gap.query.padEnd(queryWidth)}  ${gap.provider.padEnd(providerWidth)}  ${gap.citingCompetitors.join(', ')}`,
    )
  }
}

/** Cited pages, one row per page: which threads and articles engines cite, and which are new. */
export async function showCitationUrls(
  project: string,
  opts: {
    window?: string; domain?: string; category?: string; provider?: string; queryClass?: string; query?: string
    newInLatest?: boolean; sort?: string; limit?: number; cursor?: string; format?: string
  },
): Promise<void> {
  const { format, ...query } = opts
  const data: CitationUrlsResponse = await createApiClient().getCitationUrls(project, query)

  if (format === 'jsonl') {
    emitJsonl(data.urls.map(url => ({ project, latestRunId: data.latestRun?.id ?? null, ...url })))
    if (data.nextCursor) console.error(`Showing ${data.returned} of ${data.total} pages. Next page: --cursor ${data.nextCursor}`)
    return
  }
  if (isMachineFormat(format)) {
    printJson(data)
    return
  }

  if (!data.latestRun) {
    console.log('No sweep in this window yet. Run one first (canonry run <project>).')
    return
  }
  const queryFilter = queryFilterOf(data.filters)
  const scope = [
    data.filters.domain ? `on ${data.filters.domain}` : null,
    data.filters.categories.length > 0 ? `in ${data.filters.categories.join(', ')}` : null,
    data.filters.provider ? `from ${data.filters.provider}` : null,
    data.filters.queryClass !== 'all' ? `${data.filters.queryClass} queries` : null,
    queryFilter !== null ? `query "${queryFilter}"` : null,
    data.filters.newInLatest ? 'new in the latest sweep' : null,
  ].filter((part): part is string => part !== null)
  console.log(`Cited pages for "${project}"${scope.length > 0 ? ` (${scope.join(', ')})` : ''}`)
  console.log(`  ${countOf(data.runCount, 'sweep')} in window ${data.filters.window}; latest ${data.latestRun.createdAt}; ${countOf(data.answerTotal, 'answer')} with captured pages`)
  if (data.answersPagesNotCaptured > 0) console.log(`  ${data.answersPagesNotCaptured} older answers were stored before page capture and are left out`)
  if (queryFilter !== null && data.answerTotal === 0) {
    console.log(`  ${QUERY_WITHOUT_ANSWERS}`)
    return
  }
  if (data.urls.length === 0) {
    console.log('  No cited pages match.')
    return
  }
  for (const entry of data.urls) {
    const engines = Object.entries(entry.providers).map(([provider, count]) => `${provider} ${count}`).join(', ')
    const flag = entry.newInLatest ? '  NEW' : ''
    console.log('')
    console.log(`  ${entry.url}${flag}`)
    console.log(`    ${countOf(entry.answers, 'answer')} (${entry.answersMentioned} mention the brand) · ${engines} · first ${entry.firstSeenAt.slice(0, 10)}, last ${entry.lastSeenAt.slice(0, 10)}`)
    for (const query of entry.queries.slice(0, 3)) console.log(`    "${query.query}" (${query.answers})`)
    if (entry.queries.length > 3) console.log(`    and ${entry.queries.length - 3} more queries`)
  }
  if (data.nextCursor) {
    console.log('')
    console.log(`  Showing ${data.returned} of ${data.total} pages. Next page: --cursor ${data.nextCursor}`)
  }
}

function countOf(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`
}

/** A `--query` read with no counted answer: said outright, so it never reads as "its answers cite nothing". */
const QUERY_WITHOUT_ANSWERS = 'This query has no answer with captured pages in this window, so there is nothing to count.'

/**
 * The query a read was narrowed to. A newer CLI can be pointed at an older
 * server that predates the filter: its `filters` carry no `query`.
 */
function queryFilterOf(filters: object): string | null {
  return (filters as { query?: string | null }).query ?? null
}

/** The first few names, then how many are left. */
function firstFew(names: readonly string[], shown = 3): string {
  return names.length > shown ? `${names.slice(0, shown).join(', ')} and ${names.length - shown} more` : names.join(', ')
}

/** Cited social posts, one row per thread, video or post: its title, community or channel, and who owns it. */
export async function showCitedSocial(
  project: string,
  opts: {
    window?: string; platform?: string; owner?: string; competitor?: string; provider?: string; queryClass?: string
    query?: string; newInLatest?: boolean; sort?: string; limit?: number; cursor?: string; format?: string
  },
): Promise<void> {
  const { format, ...query } = opts
  const data: CitedSocialResponse = await createApiClient().getCitedSocial(project, query)

  if (format === 'jsonl') {
    emitJsonl(data.posts.map(post => ({ project, latestRunId: data.latestRun?.id ?? null, ...post })))
    if (data.nextCursor) console.error(`Showing ${data.returned} of ${data.total} posts. Next page: --cursor ${data.nextCursor}`)
    return
  }
  if (isMachineFormat(format)) {
    printJson(data)
    return
  }

  if (!data.latestRun) {
    console.log('No sweep in this window yet. Run one first (canonry run <project>).')
    return
  }
  // A newer CLI can be pointed at an older server that predates these fields.
  const { lookupUnavailable = 0, competitorsWithoutSourceOwner = [], staleSourceOwners = 0 } = data as Partial<CitedSocialResponse>
  const queryFilter = queryFilterOf(data.filters)
  const scope = [
    data.filters.platforms.length > 0 ? `on ${data.filters.platforms.join(', ')}` : null,
    data.filters.competitor ? `owned by ${data.filters.competitor}` : data.filters.owners.length > 0 ? `owner ${data.filters.owners.join(', ')}` : null,
    data.filters.provider ? `from ${data.filters.provider}` : null,
    data.filters.queryClass !== 'all' ? `${data.filters.queryClass} queries` : null,
    queryFilter !== null ? `query "${queryFilter}"` : null,
    data.filters.newInLatest ? 'new in the latest sweep' : null,
  ].filter((part): part is string => part !== null)
  console.log(`Cited social posts for "${project}"${scope.length > 0 ? ` (${scope.join(', ')})` : ''}`)
  console.log(`  ${countOf(data.runCount, 'sweep')} in window ${data.filters.window}; latest ${data.latestRun.createdAt}`)
  console.log(`  ${data.answersCitingSocial} of ${countOf(data.answerTotal, 'answer')} with captured pages cite one of these`)
  if (data.answersPagesNotCaptured > 0) console.log(`  ${data.answersPagesNotCaptured} older answers were stored before page capture and are left out`)
  // An answer that cites posts of two platforms counts under both, so these
  // lines can add up to more than the line above. The label says so.
  if (data.byPlatform.length > 0) {
    console.log(`  By platform (an answer counts once under each): ${data.byPlatform.map(row => `${row.label} ${countOf(row.posts, 'post')} in ${countOf(row.answers, 'answer')}`).join(' · ')}`)
  }
  if (data.byOwner.length > 0) {
    console.log(`  By owner (an answer counts once under each): ${data.byOwner.map(row => `${row.competitor ?? row.owner} ${countOf(row.posts, 'post')} in ${countOf(row.answers, 'answer')}`).join(' · ')}`)
  }
  if (data.ownerUnknown > 0) {
    console.log(`  ${countOf(data.ownerUnknown, 'post has', 'posts have')} no owner on record.`)
    if (data.lookupPending > 0) {
      console.log(`  ${countOf(data.lookupPending, 'is a YouTube video', 'are YouTube videos')} never looked up. Store their channels with: canonry citations social-lookup ${shellQuote(project)}`)
    }
    if (lookupUnavailable > 0) {
      console.log(`  ${countOf(lookupUnavailable, 'is a YouTube video', 'are YouTube videos')} with no public record on YouTube. Ask again with: canonry citations social-lookup ${shellQuote(project)} --retry-unavailable`)
    }
  }
  const [competitorWithoutSourceOwner] = competitorsWithoutSourceOwner
  if (competitorWithoutSourceOwner !== undefined) {
    console.log(`  No source owner on record for ${countOf(competitorsWithoutSourceOwner.length, 'tracked competitor')}: ${firstFew(competitorsWithoutSourceOwner)}. Their posts cannot read as competitor until one is set, such as: canonry source-owners set ${shellQuote(project)} youtube.com/@handle --owner competitor --competitor ${shellQuote(competitorWithoutSourceOwner)}`)
  }
  if (staleSourceOwners > 0) {
    console.log(`  ${countOf(staleSourceOwners, 'source owner names', 'source owners name')} a competitor that is no longer tracked and decided nothing here. See: canonry source-owners list ${shellQuote(project)}`)
  }
  if (queryFilter !== null && data.answerTotal === 0) {
    console.log(`  ${QUERY_WITHOUT_ANSWERS}`)
    return
  }
  if (data.posts.length === 0) {
    console.log('  No cited social posts match.')
    return
  }
  for (const post of data.posts) {
    const engines = Object.entries(post.providers).map(([provider, count]) => `${provider} ${count}`).join(', ')
    const where = [post.community?.name, post.account?.name].filter((name): name is string => Boolean(name)).join(' · ')
    const owner = post.owner === 'competitor' ? `competitor ${post.ownerCompetitor ?? ''}`.trim() : post.owner
    console.log('')
    console.log(`  ${post.title ?? '(no title on record)'}${post.newInLatest ? '  NEW' : ''}`)
    console.log(`    ${post.url}`)
    console.log(`    ${post.platformLabel} ${post.kind}${where ? ` · ${where}` : ''} · owner: ${owner}`)
    console.log(`    ${countOf(post.answers, 'answer')} (${post.answersMentioned} mention the brand) · ${engines} · first ${post.firstSeenAt.slice(0, 10)}, last ${post.lastSeenAt.slice(0, 10)}`)
    for (const entry of post.queries.slice(0, 3)) console.log(`    "${entry.query}" (${entry.answers})`)
    if (post.queries.length > 3) console.log(`    and ${post.queries.length - 3} more queries`)
  }
  if (data.nextCursor) {
    console.log('')
    console.log(`  Showing ${data.returned} of ${data.total} posts. Next page: --cursor ${data.nextCursor}`)
  }
}

/** Store the title and channel of cited YouTube videos that have no record yet, or ask again about the unavailable ones. */
export async function lookupCitedSocial(project: string, opts: { limit?: number; retryUnavailable?: boolean; format?: string }): Promise<void> {
  const data = await createApiClient().lookupCitedSocial(project, {
    ...(opts.limit === undefined ? {} : { limit: opts.limit }),
    ...(opts.retryUnavailable ? { retryUnavailable: true } : {}),
  })
  if (isMachineFormat(opts.format)) {
    printJson(data)
    return
  }
  // A newer CLI can be pointed at an older server that predates these counts.
  // Such a server cannot ask again either, so it gets no hint to.
  const sent = data as Partial<CitedSocialLookupResponse>
  const retried = sent.retried ?? 0
  const storedUnavailable = sent.storedUnavailable ?? null
  const retryCommand = `canonry citations social-lookup ${shellQuote(project)} --retry-unavailable`
  if (data.attempted === 0) {
    console.log('Every cited YouTube video already has a record. Nothing to look up.')
    if (storedUnavailable !== null && storedUnavailable > 0) {
      console.log(`  ${countOf(storedUnavailable, 'of them has', 'of them have')} no public record on YouTube. Ask again with: ${retryCommand}`)
    }
    return
  }
  const neverAsked = data.attempted - retried
  if (neverAsked > 0 || retried === 0) console.log(`Looked up ${neverAsked} of ${countOf(data.pending, 'cited YouTube video')} with no record.`)
  if (retried > 0) console.log(`Asked again about ${retried} of ${countOf(storedUnavailable ?? retried, 'video')} stored as having no public record.`)
  console.log(`  ${data.found} stored with title and channel`)
  if (data.unavailable > 0) console.log(`  ${countOf(data.unavailable, 'has', 'have')} no public record on YouTube (removed, private or not embeddable)`)
  if (data.failed > 0) console.log(`  ${data.failed} failed and will be asked again next time`)
  if (data.failed > 0 && data.found + data.unavailable === 0) {
    console.log('  Every request failed, so YouTube is limiting or refusing requests, or is out of reach. Try again later.')
  } else if (data.remaining > 0) {
    console.log(`  ${data.remaining} still without a record. Run the command again to continue.`)
  }
  if (!opts.retryUnavailable && storedUnavailable !== null && storedUnavailable + data.unavailable > 0) {
    console.log(`  A video with no public record is not asked again. To ask again: ${retryCommand}`)
  }
}
