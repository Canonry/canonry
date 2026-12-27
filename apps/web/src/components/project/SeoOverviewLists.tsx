import { useId, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowDown, ArrowUp } from 'lucide-react'
import {
  SeoAiStandings,
  type SeoAiStanding,
  type SeoOverview,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameSeoRankedKeywordsOptions,
} from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../../api.js'
import { formatSweepDay } from '../../lib/format-helpers.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { cn } from '../../lib/utils.js'
import { MiddleTruncatedText } from '../shared/DataTableControls.js'

const INTEGER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const SHORT_ROWS = 5

/** The address of one of the SEO page's reports, with the filters it opens on. */
export interface SeoReportTarget {
  seoView: string
  seoBand?: string
  seoGapKind?: string
}

const CLEARED_FILTERS = {
  seoQ: undefined, seoBand: undefined, seoGroup: undefined, seoGapKind: undefined, seoShow: undefined,
  seoRegion: undefined, seoMarket: undefined, seoSort: undefined,
}

/** Every search still on the page's site, source and update, with the report it opens. */
export function seoReportSearch(previous: Record<string, unknown>, target: SeoReportTarget): Record<string, unknown> {
  return { ...previous, ...CLEARED_FILTERS, ...target }
}

export function SeoReportLink({ projectName, target, children, className }: {
  projectName: string
  target: SeoReportTarget
  children: ReactNode
  className?: string
}) {
  return (
    <Link
      to="/projects/$projectName/seo-data"
      params={{ projectName }}
      search={previous => seoReportSearch(previous, target)}
      className={cn('text-copy-14 text-(--you) hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)', className)}
    >
      {children}
    </Link>
  )
}

const STANDINGS: Record<SeoAiStanding, { label: string; dot: string }> = {
  [SeoAiStandings.both]: { label: 'Strong in both', dot: 'bg-positive-400' },
  [SeoAiStandings['google-only']]: { label: 'On page one, rarely in AI answers', dot: 'bg-caution-400' },
  [SeoAiStandings['ai-only']]: { label: 'In AI answers, not on page one', dot: 'bg-(--you)' },
  [SeoAiStandings.neither]: { label: 'Weak in both', dot: 'bg-(--line-control)' },
}

export function ListSection({ title, note, action, children }: { title: string; note?: ReactNode; action?: ReactNode; children: (headingId: string) => ReactNode }) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <div className="mb-3 flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h2 id={headingId} className="text-heading-18 text-primary">{title}</h2>
          {note && <p className="text-copy-14 text-secondary">{note}</p>}
        </div>
        {action}
      </div>
      {children(headingId)}
    </section>
  )
}

const HEAD_ROW = 'border-b border-(--line-control) text-left text-copy-14 text-secondary'
const BODY_ROW = 'h-12 border-b border-(--line-row) transition-colors hover:bg-(--picked)'

/** Tracked searches with where Google puts the site and how often AI answers name it. */
export function SeoAiAnswersList({ aiAnswers }: { aiAnswers: NonNullable<SeoOverview['aiAnswers']> }) {
  const [all, setAll] = useState(false)
  if (aiAnswers.items.length === 0) return null
  const rows = all ? aiAnswers.items : aiAnswers.items.slice(0, SHORT_ROWS)
  return (
    <ListSection
      title="On Google and in AI answers"
      note={`Non-brand searches you also track in AI Visibility${aiAnswers.checkedAt ? `, checked ${formatSweepDay(aiAnswers.checkedAt)}` : ''}`}
      action={aiAnswers.items.length > SHORT_ROWS && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(open => !open)}
          className="shrink-0 text-copy-14 text-(--you) hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
        >
          {all ? 'Show fewer' : aiAnswers.total > aiAnswers.items.length ? `Show ${INTEGER.format(aiAnswers.items.length)} of ${INTEGER.format(aiAnswers.total)}` : `All ${INTEGER.format(aiAnswers.total)}`}
        </button>
      )}
    >
      {headingId => (
        <div className="stack-table overflow-x-auto">
          <table aria-labelledby={headingId} className="w-full table-fixed border-collapse text-copy-15">
            <thead>
              <tr className={HEAD_ROW}>
                <th scope="col" className="h-11 pr-4 font-normal">Search</th>
                <th scope="col" className="h-11 w-[140px] pr-4 font-normal">Google position</th>
                <th scope="col" className="h-11 w-[210px] pr-4 font-normal">AI answers that mention you</th>
                <th scope="col" className="h-11 w-[290px] pr-0 font-normal">What it means</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => {
                const standing = STANDINGS[row.standing]
                return (
                  <tr key={row.keyword} className={BODY_ROW}>
                    <td className="min-w-0 truncate pr-4 font-medium text-primary" title={row.keyword}>{row.keyword}</td>
                    <td data-label="Google position" className="pr-4 tabular-nums text-primary">
                      {row.rankOrganic === null ? <span className="text-copy-14 text-secondary">Not found</span> : INTEGER.format(row.rankOrganic)}
                    </td>
                    <td data-label="AI answers that mention you" className="pr-4 tabular-nums text-primary">
                      {INTEGER.format(row.mentionedCount)} <span className="text-secondary">of {INTEGER.format(row.answerCount)}</span>
                    </td>
                    <td data-label="What it means" className="pr-0 text-copy-14 text-primary">
                      <span className="inline-flex items-center gap-2.5">
                        <span className={cn('size-2 shrink-0 rounded-full', standing.dot)} aria-hidden="true" />
                        {standing.label}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </ListSection>
  )
}

export function ShortTable({ headingId, columns, rows, empty }: {
  headingId: string
  columns: readonly { label: string; className?: string }[]
  rows: readonly { key: string; cells: readonly ReactNode[] }[]
  empty: ReactNode
}) {
  return (
    <table aria-labelledby={headingId} className="w-full table-fixed border-collapse text-copy-15">
      <thead>
        <tr className={HEAD_ROW}>
          {columns.map((column, index) => (
            <th key={column.label} scope="col" className={cn('h-11 font-normal', index < columns.length - 1 && 'pr-4', index > 0 && 'text-right', column.className)}>{column.label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(row => (
          <tr key={row.key} className={BODY_ROW}>
            {row.cells.map((cell, index) => (
              <td key={columns[index]!.label} className={cn('min-w-0 truncate text-primary', index === 0 ? 'font-medium max-sm:whitespace-normal max-sm:py-2' : 'text-right tabular-nums', index < columns.length - 1 && 'pr-4')}>{cell}</td>
            ))}
          </tr>
        ))}
        {rows.length === 0 && <tr className={BODY_ROW}><td colSpan={columns.length} className="text-copy-14 text-secondary">{empty}</td></tr>}
      </tbody>
    </table>
  )
}

export function volume(value: number | null): ReactNode {
  return value === null ? <span className="text-copy-14 text-secondary">Not known</span> : INTEGER.format(value)
}

export function pathOf(url: string | null): string {
  if (!url) return 'Not supplied'
  try {
    const parsed = new URL(url)
    return `${parsed.pathname}${parsed.search}` || '/'
  } catch {
    return url
  }
}

/** How far a search moved since the update before, in places. */
export function PlacesMoved({ change }: { change: number | null | undefined }) {
  if (!change) return null
  const Icon = change > 0 ? ArrowUp : ArrowDown
  return (
    <span className={cn('inline-flex items-center gap-0.5 tabular-nums', change > 0 ? 'text-positive' : 'text-negative')}>
      <Icon aria-hidden="true" className="size-3.5" strokeWidth={2} />
      <span className="sr-only">{change > 0 ? 'up' : 'down'} </span>
      {INTEGER.format(Math.abs(change))}
    </span>
  )
}

function TopSearchesList({ projectName, overview }: { projectName: string; overview: SeoOverview }) {
  const rows = overview.topRankedKeywords ?? []
  if (rows.length === 0) return null
  const since = overview.rankingsComparedWith
  return (
    <ListSection
      title="Top searches"
      note={since && `Change since ${formatSweepDay(since.observedAt)}`}
      action={<SeoReportLink projectName={projectName} target={{ seoView: 'searches' }} className="shrink-0">All {INTEGER.format(overview.rankedKeywordCount)}</SeoReportLink>}
    >
      {headingId => (
        <ShortTable
          headingId={headingId}
          columns={[{ label: 'Search' }, { label: 'Position', className: 'w-[92px]' }, { label: 'Volume', className: 'w-[84px]' }]}
          rows={rows.slice(0, SHORT_ROWS).map((row, index) => ({
            key: `${row.keyword}:${index}`,
            cells: [
              <span key="search" title={row.keyword}>{row.keyword}</span>,
              <span key="position" className="inline-flex items-center justify-end gap-1.5">{row.rankOrganic === null ? '' : INTEGER.format(row.rankOrganic)}<PlacesMoved change={row.rankChange} /></span>,
              volume(row.searchVolume),
            ],
          }))}
          empty=""
        />
      )}
    </ListSection>
  )
}

function BestPagesList({ projectName, profileId, runId }: { projectName: string; profileId: string; runId: string }) {
  const read = useQuery(getApiV1ProjectsByNameSeoRankedKeywordsOptions({
    client: heyClient, path: { name: projectName }, query: { profileId, runId, limit: 1, offset: 0, includePages: true },
  }))
  const pages = [...read.data?.pages ?? []].sort((a, b) => (b.totalEstimatedTraffic ?? -1) - (a.totalEstimatedTraffic ?? -1))
  const total = read.data?.totalPages ?? pages.length
  return (
    <ListSection
      title="Best pages"
      action={total > 0 && <SeoReportLink projectName={projectName} target={{ seoView: 'pages' }} className="shrink-0">All {INTEGER.format(total)}</SeoReportLink>}
    >
      {headingId => (
        <ShortTable
          headingId={headingId}
          columns={[{ label: 'Page' }, { label: 'Visits a month', className: 'w-[120px]' }]}
          rows={pages.slice(0, SHORT_ROWS).map((page, index) => ({
            key: page.url ?? `page-${index}`,
            cells: [
              <MiddleTruncatedText key="page" value={pathOf(page.url)} headLength={20} tailLength={12} title={page.url ?? undefined} />,
              page.totalEstimatedTraffic === null ? <span className="text-copy-14 text-secondary">Not known</span> : INTEGER.format(Math.round(page.totalEstimatedTraffic)),
            ],
          }))}
          empty={read.error ? `Could not load this list: ${extractErrorMessage(read.error)}` : read.data ? 'No pages in this update' : 'Loading…'}
        />
      )}
    </ListSection>
  )
}

function CompetitorsList({ projectName, overview }: { projectName: string; overview: SeoOverview }) {
  const rows = overview.topCompetitors ?? []
  if (rows.length === 0) return null
  const compared = rows.some(row => row.aheadOfYou !== null)
  return (
    <ListSection
      title="Competitors on Google"
      action={<SeoReportLink projectName={projectName} target={{ seoView: overview.keywordGapCount > 0 ? 'gaps' : 'rivals' }} className="shrink-0">Compare</SeoReportLink>}
    >
      {headingId => (
        <ShortTable
          headingId={headingId}
          columns={[{ label: 'Competitor' }, { label: 'Same searches', className: 'w-[112px]' }, ...(compared ? [{ label: 'Ahead of you', className: 'w-[104px]' }] : [])]}
          rows={rows.map(row => ({
            key: row.domain,
            cells: [
              <span key="site" title={row.domain}>{row.label}</span>,
              volume(row.sharedSearches),
              ...(compared ? [volume(row.aheadOfYou)] : []),
            ],
          }))}
          empty=""
        />
      )}
    </ListSection>
  )
}

/** The three short lists under the charts, each opening the report it comes from. */
export function SeoRankingLists({ projectName, profileId, runId, overview }: {
  projectName: string
  profileId: string
  runId: string | null
  overview: SeoOverview
}) {
  return (
    <ShortLists>
      <TopSearchesList projectName={projectName} overview={overview} />
      {runId && overview.rankedKeywordCount > 0 && <BestPagesList projectName={projectName} profileId={profileId} runId={runId} />}
      <CompetitorsList projectName={projectName} overview={overview} />
    </ShortLists>
  )
}

export function ShortLists({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-1 gap-x-11 gap-y-14 empty:hidden @min-[700px]:grid-cols-2 @min-[960px]:grid-cols-3">{children}</div>
}
