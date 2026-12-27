import { useId, useMemo, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  formatCalendarDay, normalizeCompetitorDomain, rankedDomain, SeoResultsFeatures, SeoScopeKinds,
  type SeoOverview, type SeoProfile, type SeoResultsFeature, type SeoTrends,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameGoogleGscPerformanceDailyOptions,
  getApiV1ProjectsByNameGoogleGscQueryTotalsOptions,
  getApiV1ProjectsByNameGoogleGscTopPagesOptions,
  getApiV1ProjectsByNameTrendsOptions,
} from '@canonry/canonry-api-client/react-query'
import { heyClient, isEmbed } from '../../api.js'
import { dailyReadings, disagreementNote, sourceChangeNote, type DomainTrendMetricKey } from '../../lib/seo-trend-series.js'
import { cn } from '../../lib/utils.js'
import { FailedReads } from '../shared/FailedReads.js'
import { RankedList, type RankedListItem } from '../shared/RankedList.js'
import { levelTrendChange } from '../shared/TrendCard.js'
import { OneLineChart, PositionsChart, positionReadings, SiteTotalChart } from './SeoOverviewCharts.js'
import { ListSection, pathOf, SeoRankingLists, SeoReportLink, ShortLists, ShortTable, volume } from './SeoOverviewLists.js'

const INTEGER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const WHOLE_USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })
const SHORT_ROWS = 5
const MONTH_OF_CLICKS = { window: '30d' } as const

const searches = (count: number) => `${INTEGER.format(count)} ${count === 1 ? 'search' : 'searches'}`

interface PositionCounts { top3: number; pos4To10: number; pos11To20: number; pos21Plus: number }

/** How many searches sit in each range of positions: the site's totals, else the searches this update holds. */
export function whereYouRank(overview: SeoOverview): { items: RankedListItem[]; total: number } | null {
  const { summary, rankedKeywordBands } = overview
  const counts: PositionCounts | undefined = summary && [summary.top1, summary.top2To3, summary.top4To10, summary.top11To20, summary.beyond20].some(Boolean)
    ? { top3: (summary.top1 ?? 0) + (summary.top2To3 ?? 0), pos4To10: summary.top4To10 ?? 0, pos11To20: summary.top11To20 ?? 0, pos21Plus: summary.beyond20 ?? 0 }
    : rankedKeywordBands
  if (!counts) return null
  const rows = [
    { key: 'top3', label: 'Top 3', count: counts.top3 },
    { key: '4-10', label: '4 to 10', count: counts.pos4To10 },
    { key: '11-20', label: '11 to 20', count: counts.pos11To20 },
    { key: '21+', label: '21 and lower', count: counts.pos21Plus },
  ]
  const total = rows.reduce((sum, row) => sum + row.count, 0)
  if (total === 0) return null
  return { total, items: rows.map(({ count, ...row }) => ({ ...row, value: INTEGER.format(count), ratio: count / total })) }
}

const FEATURE_NAMES: Record<SeoResultsFeature, string> = {
  [SeoResultsFeatures.questions]: 'People also ask',
  [SeoResultsFeatures.local]: 'Map and local results',
  [SeoResultsFeatures['ai-overview']]: 'AI Overview',
  [SeoResultsFeatures.images]: 'Pictures',
  [SeoResultsFeatures.videos]: 'Videos',
  [SeoResultsFeatures['featured-answer']]: 'Featured answer',
  [SeoResultsFeatures.products]: 'Products',
  [SeoResultsFeatures.news]: 'News',
}
export const resultsFeatureName = (feature: SeoResultsFeature): string => FEATURE_NAMES[feature]

function Block({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-6 rounded-xl border border-(--line-row) p-6 max-sm:p-5">
      <h2 id={headingId} className="text-heading-18 text-primary">{title}</h2>
      {children}
    </section>
  )
}

interface Figure { label: string; value: string; detail?: ReactNode }

function Figures({ figures, className }: { figures: readonly Figure[]; className: string }) {
  return (
    <dl className={cn('grid gap-x-6 gap-y-6', className)}>
      {figures.map(figure => (
        <div key={figure.label} className="min-w-0">
          <dt className="text-copy-14 text-secondary">{figure.label}</dt>
          <dd>
            <span className="block text-heading-30 tabular-nums text-primary max-sm:text-heading-24">{figure.value}</span>
            {figure.detail && <span className="block text-copy-14 text-secondary">{figure.detail}</span>}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** What the rest of the dashboard knows about the site today. An old update shows only itself, so it reads none of this. */
function useSiteToday(projectName: string, profile: SeoProfile, enabled: boolean, withLists: boolean) {
  const common = { client: heyClient, path: { name: projectName } }
  const options = { enabled, retry: false } as const
  // Search Console and the link index cover the whole site, never one part of it.
  const wholeSite = enabled && profile.scope.kind === SeoScopeKinds.project
  const clicks = useQuery({ ...getApiV1ProjectsByNameGoogleGscPerformanceDailyOptions({ ...common, query: MONTH_OF_CLICKS }), ...options, enabled: wholeSite })
  const links = useQuery({ ...getApiV1ProjectsByNameTrendsOptions({ ...common, query: { surface: 'backlinks' } }), ...options, enabled: wholeSite })
  const queries = useQuery({ ...getApiV1ProjectsByNameGoogleGscQueryTotalsOptions({ ...common, query: { ...MONTH_OF_CLICKS, limit: SHORT_ROWS } }), ...options, enabled: wholeSite && withLists })
  const pages = useQuery({ ...getApiV1ProjectsByNameGoogleGscTopPagesOptions({ ...common, query: { ...MONTH_OF_CLICKS, limit: SHORT_ROWS } }), ...options, enabled: wholeSite && withLists })
  return { clicks, links, queries, pages, failed: [clicks, links, queries, pages].filter(read => read.isError) }
}

function SearchConsoleLists({ projectName, queries, pages, demand }: {
  projectName: string
  queries: ReturnType<typeof useSiteToday>['queries']['data']
  pages: ReturnType<typeof useSiteToday>['pages']['data']
  demand: SeoOverview['demand']
  }) {
  const more = !isEmbed() && (
    <Link to="/projects/$projectName/search-console" params={{ projectName }} className="shrink-0 text-copy-14 text-(--you) hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)">Search engines</Link>
  )
  return (
    <ShortLists>
      {queries && queries.rows.length > 0 && (
        <ListSection title="Queries people clicked" action={more}>
          {headingId => <ShortTable headingId={headingId} empty=""
            columns={[{ label: 'Query' }, { label: 'Clicks', className: 'w-[76px]' }, { label: 'Position', className: 'w-[84px]' }]}
            rows={queries.rows.slice(0, SHORT_ROWS).map(row => ({ key: row.query, cells: [<span key="query" title={row.query}>{row.query}</span>, INTEGER.format(row.clicks), row.position.toFixed(1)] }))} />}
        </ListSection>
      )}
      {pages && pages.rows.length > 0 && (
        <ListSection title="Pages they opened" action={more}>
          {headingId => <ShortTable headingId={headingId} empty=""
            columns={[{ label: 'Page' }, { label: 'Clicks', className: 'w-[76px]' }]}
            rows={pages.rows.slice(0, SHORT_ROWS).map(row => ({ key: row.page, cells: [<span key="page" title={row.page}>{pathOf(row.page)}</span>, INTEGER.format(row.clicks)] }))} />}
        </ListSection>
      )}
      {demand && demand.top.length > 0 && (
        <ListSection title="Demand" action={<SeoReportLink projectName={projectName} target={{ seoView: 'demand' }} className="shrink-0">All searches</SeoReportLink>}>
          {headingId => <ShortTable headingId={headingId} empty=""
            columns={[{ label: 'Search' }, { label: 'Volume', className: 'w-[84px]' }, { label: 'Difficulty', className: 'w-[92px]' }]}
            rows={demand.top.map(row => ({ key: row.keyword, cells: [<span key="search" title={row.keyword}>{row.keyword}</span>, volume(row.searchVolume), volume(row.keywordDifficulty)] }))} />}
        </ListSection>
      )}
    </ShortLists>
  )
}

function SideList({ title, items, footer }: { title: string; items: readonly RankedListItem[]; footer?: ReactNode }) {
  const headingId = useId()
  return (
    <aside aria-labelledby={headingId}>
      <h2 id={headingId} className="mb-4 text-heading-18 text-primary">{title}</h2>
      <RankedList ariaLabelledBy={headingId} items={items} footer={footer} />
    </aside>
  )
}

function ChartSection({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <h2 id={headingId} className={cn('text-heading-18 text-primary', note ? 'mb-1' : 'mb-4')}>{title}</h2>
      {note && <p className="mb-4 text-copy-14 text-secondary">{note}</p>}
      {children}
    </section>
  )
}

/**
 * The site on Google on one page: the figures, how they moved, and short lists that open the report they come
 * from. What AI answers say belongs to AI Visibility. Every part shows only when there is something in it, so a site without rankings gets the
 * same page from Search Console and search demand.
 */
export function SeoOverviewView({ projectName, projectDomain, profile, runId, overview, trends, trendsFailed, hasMultipleReadings, oldUpdate, offer, trackedOutcomes, otherSources }: {
  projectName: string
  projectDomain?: string | null
  profile: SeoProfile
  runId: string | null
  overview: SeoOverview
  trends: SeoTrends | undefined
  trendsFailed: boolean
  /** More than one update has figures, in the chosen period or outside it. */
  hasMultipleReadings: boolean
  /** An update picked from the past. */
  oldUpdate: boolean
  /** What the reader can do about missing rankings. */
  offer: ReactNode
  /** A source that only checks tracked queries has these totals in place of the site's. */
  trackedOutcomes: ReactNode
  otherSources: ReactNode
}) {
  const { summary, demand, rankedKeywordCount } = overview
  const hasRankings = summary !== null || rankedKeywordCount > 0
  const today = useSiteToday(projectName, profile, !oldUpdate, !hasRankings && !trackedOutcomes)

  const readings = useMemo(() => dailyReadings(trends?.points ?? []).filter(({ pt }) => pt.organicKeywords != null || pt.inTop10 != null || pt.estimatedOrganicTraffic != null), [trends?.points])
  const earlier = trends?.earlierSources?.[0]
  const was = (metric: DomainTrendMetricKey): string | undefined => {
    const first = readings.slice(0, -1).find(({ pt }) => pt[metric] != null)
    const value = first?.pt[metric]
    return first && value != null ? `was ${INTEGER.format(value)} on ${formatCalendarDay(first.day)}` : undefined
  }

  const linkFigures = today.links.data?.groups.find(group => group.key === 'backlinks')?.figures
  const authority = linkFigures?.find(figure => figure.key === 'domain-authority')?.value ?? null
  const linking = linkFigures?.find(figure => figure.key === 'referring-domains')
  // The link index lists whole domains, so a site on a subdomain has a zero there that nobody counted.
  const site = normalizeCompetitorDomain(projectDomain ?? '')
  const linksCounted = linking?.value != null && (linking.value > 0 || rankedDomain(site) === site)
  const linksChange = linking && levelTrendChange(linking.change, linking.unit)
  const clicks = today.clicks.data && today.clicks.data.daily.length > 0 ? today.clicks.data : undefined

  const figures: Record<string, Figure | false | undefined> = {
    authority: authority !== null && { label: 'Domain authority', value: INTEGER.format(authority), detail: 'out of 100' },
    linking: linksCounted && linking?.value != null && {
      label: 'Sites linking to you', value: INTEGER.format(linking.value),
      detail: linksChange?.kind === 'delta' && (linksChange.direction === 'flat' ? `same ${linksChange.basis}` : <><span aria-hidden="true">{linksChange.direction === 'up' ? '↑' : '↓'}</span><span className="sr-only">{linksChange.direction}</span> {linksChange.amount} {linksChange.basis}</>),
    },
    visits: summary?.estimatedTrafficDisagrees ? { label: 'Estimated visits', value: 'Left out', detail: "the provider's numbers didn't agree" } : summary?.estimatedOrganicTraffic != null && { label: 'Estimated visits', value: INTEGER.format(summary.estimatedOrganicTraffic), detail: was('estimatedOrganicTraffic') ?? 'a month' },
    ranked: (summary?.organicKeywords != null || rankedKeywordCount > 0) && { label: 'Ranked searches', value: INTEGER.format(summary?.organicKeywords ?? rankedKeywordCount), detail: was('organicKeywords') },
    firstPage: summary?.inTop10 != null && { label: 'On the first page', value: INTEGER.format(summary.inTop10), detail: was('inTop10') },
    worth: summary?.estimatedOrganicTrafficValueUsd != null && { label: 'Worth in ads', value: WHOLE_USD.format(summary.estimatedOrganicTrafficValueUsd), detail: 'a month' },
    clicks: clicks && { label: 'Clicks', value: INTEGER.format(clicks.totals.clicks), detail: 'last 30 days' },
    shown: clicks && { label: 'Impressions', value: INTEGER.format(clicks.totals.impressions), detail: 'last 30 days' },
    volume: demand?.monthly && { label: 'Monthly volume', value: INTEGER.format(demand.monthly.latest.searchVolume), detail: `in ${MONTH.format(Date.UTC(demand.monthly.latest.year, demand.monthly.latest.month - 1, 1))}` },
    position: clicks?.totals.position != null && { label: 'Average position', value: clicks.totals.position.toFixed(1), detail: 'last 30 days' },
  }
  const order = hasRankings
    ? ['authority', 'visits', 'ranked', 'firstPage', 'linking', 'worth', 'clicks', 'shown']
    : ['authority', 'linking', 'clicks', 'shown', 'volume', 'position']
  const onGoogle = order.flatMap(key => figures[key] || [])

  const bands = useMemo(() => positionReadings(trends), [trends])
  const where = whereYouRank(overview)
  const features = overview.resultsFeatures ?? []
  const difficulty = demand && demand.difficulty.easy + demand.difficulty.medium + demand.difficulty.hard > 0 ? demand.difficulty : undefined
  const difficultyTotal = difficulty ? difficulty.easy + difficulty.medium + difficulty.hard : 0
  const share = (count: number) => ({ value: INTEGER.format(count), ratio: count / difficultyTotal })

  const chartable = (metric: DomainTrendMetricKey) => {
    const measured = [...trends?.points ?? [], ...earlier?.points ?? []].filter(point => point[metric] != null)
    return new Set(measured.map(point => point.observedAt)).size > 1
  }
  const visitsChart = hasRankings && trends && chartable('estimatedOrganicTraffic')
  const bandsChart = hasRankings && bands.length > 1
  const totalChart = hasRankings && trends && !bandsChart && chartable('organicKeywords')
  const sourceNote = trends && sourceChangeNote(trends)
  const visitsLeftOut = hasRankings && readings.length > 1 && trends ? disagreementNote(trends) : null
  const months = !hasRankings && demand?.monthly && demand.monthly.points.length > 1 ? demand.monthly.points : undefined
  const clicksChart = !hasRankings && clicks && clicks.daily.length > 1 ? clicks.daily : undefined
  const noTrend = hasRankings && !visitsChart && !bandsChart && !totalChart
  const side = hasRankings ? where !== null || features.length > 0 : difficulty !== undefined
  const charts = Boolean(visitsChart || visitsLeftOut || bandsChart || totalChart || months || clicksChart || noTrend)

  return (
    <div className="@container space-y-14">
      {today.failed.length > 0 && !isEmbed() && <FailedReads reads={today.failed}>Could not load every figure on this page.</FailedReads>}

      {(onGoogle.length > 0 || offer) && (
        <Block title="On Google">
          {onGoogle.length > 0 && <Figures className="grid-cols-2 @min-[620px]:grid-cols-4" figures={onGoogle} />}
          {offer}
        </Block>
      )}

      {trackedOutcomes}

      {(side || charts) && (
        <div className={cn('grid grid-cols-1 gap-x-12 gap-y-12', side && charts && '@min-[860px]:grid-cols-[280px_minmax(0,1fr)]')}>
          {side && (
            <div className="space-y-12">
              {hasRankings && where && (
                <SideList title="Where you rank" items={where.items} footer={rankedKeywordCount > 0
                  ? <SeoReportLink projectName={projectName} target={{ seoView: 'searches' }}>All {searches(where.total)}</SeoReportLink>
                  : <span>All {searches(where.total)}</span>} />
              )}
              {hasRankings && features.length > 0 && (
                <SideList title="Also on the results page"
                  items={features.slice(0, 6).map(row => ({ key: row.feature, label: resultsFeatureName(row.feature), value: INTEGER.format(row.searchCount), ratio: row.searchCount / rankedKeywordCount }))}
                  footer={<span>{where && where.total > rankedKeywordCount ? `In your top ${searches(rankedKeywordCount)}` : `Of ${searches(rankedKeywordCount)}`}</span>} />
              )}
              {!hasRankings && difficulty && (
                <SideList title="How hard your searches are" items={[
                  { key: 'easy', label: 'Easy', title: 'Easy: difficulty 0 to 29', ...share(difficulty.easy) },
                  { key: 'medium', label: 'Medium', title: 'Medium: difficulty 30 to 59', ...share(difficulty.medium) },
                  { key: 'hard', label: 'Hard', title: 'Hard: difficulty 60 to 100', ...share(difficulty.hard) },
                ]} footer={<span>Of {searches(difficultyTotal)}</span>} />
              )}
            </div>
          )}
          {charts && (
            <div className="min-w-0 space-y-12">
              {(visitsChart || visitsLeftOut) && (
                <ChartSection title="Estimated visits a month" note={[visitsChart && sourceNote, visitsLeftOut].filter(Boolean).join(' ')}>
                  {visitsChart && <SiteTotalChart label="Estimated visits a month over time" trends={trends} metric="estimatedOrganicTraffic" />}
                </ChartSection>
              )}
              {bandsChart && <ChartSection title="Searches by position"><PositionsChart label="Searches by position" readings={bands} /></ChartSection>}
              {totalChart && <ChartSection title="Searches you rank for" note={visitsChart ? undefined : sourceNote}><SiteTotalChart label="Searches you rank for over time" trends={trends} metric="organicKeywords" /></ChartSection>}
              {clicksChart && <ChartSection title="Clicks from Google each day"><OneLineChart label="Clicks from Google each day" first="Day" data={clicksChart.map(day => ({ day: day.date, value: day.clicks }))} /></ChartSection>}
              {months && <ChartSection title="Monthly volume of your searches"><OneLineChart label="Monthly volume of your searches" first="Month" monthly data={months.map(month => ({ day: `${month.year}-${String(month.month).padStart(2, '0')}-01`, value: month.searchVolume }))} /></ChartSection>}
              {noTrend && !oldUpdate && (
                <p className="text-copy-15 text-secondary">{trendsFailed ? 'Could not load the charts' : hasMultipleReadings ? 'Too few updates in this period for a chart. Pick a longer one.' : 'The charts start with the next update'}</p>
              )}
            </div>
          )}
        </div>
      )}

      {hasRankings
        ? <SeoRankingLists projectName={projectName} profileId={profile.id} runId={runId} overview={overview} />
        : !trackedOutcomes && <SearchConsoleLists projectName={projectName} queries={today.queries.data} pages={today.pages.data} demand={demand} />}
      {otherSources}
    </div>
  )
}
