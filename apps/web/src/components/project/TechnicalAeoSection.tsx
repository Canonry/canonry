import { useId, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  describeError,
  RunKinds,
  type SiteAuditFactorSummaryDto,
  type SiteAuditScoreDto,
  type TrendsResponse,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameAgentReadinessOptions,
  getApiV1ProjectsByNameAgentReadinessTrendOptions,
  getApiV1ProjectsByNameTrendsOptions,
} from '@canonry/canonry-api-client/react-query'

import { heyClient, isDashboardManagedRunKind, isEmbed, isPublicDemo } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { useProjectNotes } from '../../hooks/use-project-notes.js'
import { plainFactorName } from '../../lib/audit-words.js'
import { formatSweepInstant } from '../../lib/format-helpers.js'
import { Button } from '../ui/button.js'
import {
  CartesianGrid,
  CHART_AXIS_STROKE,
  CHART_AXIS_TICK,
  CHART_GRID_STROKE,
  CHART_NEUTRAL,
  ComposedChart,
  connectNullsPolicy,
  filterNotesInRange,
  formatObservedInstantLabel,
  formatObservedInstantMonthDay,
  formatObservedInstantTick,
  Line,
  observedInstant,
  RechartsTooltip,
  ResponsiveContainer,
  TeamNoteMarkers,
  teamNotesToWhyItems,
  v8TooltipClassName,
  WhyList,
  XAxis,
  YAxis,
} from '../shared/ChartPrimitives.js'
import { RankedList, type RankedListItem } from '../shared/RankedList.js'
import { MANAGED_SCANS_COPY } from './ManagedSweepStatus.js'

/** Read beside a factor whose scan recorded no share of the score. */
export const FACTOR_SHARE_NOT_RECORDED = 'Not recorded by this scan'
/** Why a score shows no change from the previous scan when that scan scored other sites. */
export const SITES_CHANGED_HELP = 'Not compared with the previous scan, because it scored different sites.'

const ONE_DAY_MS = 24 * 60 * 60 * 1000
const WEAKEST_CHECK_COUNT = 4

export interface ScoreChartReading {
  time: number
  timestamp: string
  score: number
}

export interface CollapsedScorePoint {
  time: number
  timestamp: string
  score: number
  alsoRead: { timestamp: string; score: number }[]
}

/**
 * Plot one point per day: walk back from the newest scan and keep a point only
 * when it is at least 24 hours before the last kept one. Dropped scans stay in
 * the kept point's tooltip as "Also read {Mon D}: {score}".
 */
export function collapseOnePointPerDay(readings: readonly ScoreChartReading[]): CollapsedScorePoint[] {
  if (readings.length === 0) return []
  const sorted = [...readings].sort((left, right) => left.time - right.time)
  const keptReversed: CollapsedScorePoint[] = []
  let lastKept: CollapsedScorePoint | null = null

  for (let index = sorted.length - 1; index >= 0; index -= 1) {
    const reading = sorted[index]!
    if (!lastKept || lastKept.time - reading.time >= ONE_DAY_MS) {
      const point: CollapsedScorePoint = {
        time: reading.time,
        timestamp: reading.timestamp,
        score: Math.round(reading.score),
        alsoRead: [],
      }
      keptReversed.push(point)
      lastKept = point
    } else {
      lastKept.alsoRead.push({
        timestamp: reading.timestamp,
        score: Math.round(reading.score),
      })
    }
  }

  for (const point of keptReversed) {
    point.alsoRead.reverse()
  }
  return keptReversed.reverse()
}

function readingsFromTrends(trend: TrendsResponse | undefined): ScoreChartReading[] {
  const group = trend?.groups.find(item => item.key === 'site-health')
  const scoreFigure = group?.figures.find(item => item.key === 'score')
  if (!scoreFigure) return []
  const out: ScoreChartReading[] = []
  for (const point of scoreFigure.series) {
    if (typeof point.value !== 'number' || !Number.isFinite(point.value)) continue
    const timestamp = point.observedAt ?? point.date
    const time = Date.parse(timestamp)
    if (!Number.isFinite(time)) continue
    out.push({ time, timestamp, score: point.value })
  }
  return out
}

function factorPassTitle(factor: SiteAuditFactorSummaryDto): string {
  const total = factor.pagesPassing + factor.pagesPartial + factor.pagesFailing
  return `${factor.name}: ${factor.pagesPassing.toLocaleString()} of ${total.toLocaleString()} pages pass`
}

function ScoreChartTooltip({ active, payload }: {
  active?: boolean
  payload?: ReadonlyArray<{ payload?: CollapsedScorePoint }>
}) {
  const point = payload?.[0]?.payload
  if (!active || !point) return null
  const dayLabel = formatObservedInstantLabel(observedInstant(point.timestamp))
  return (
    <div className={v8TooltipClassName}>
      <p className="mb-1.5 font-semibold text-primary">{dayLabel}</p>
      <div className="flex items-center justify-between gap-6">
        <span className="text-secondary">Agent Readiness score</span>
        <span className="font-medium tabular-nums text-primary">{point.score}</span>
      </div>
      {point.alsoRead.length > 0 && (
        <div className="mt-2.5 space-y-1 border-t border-(--line-row) pt-2 text-copy-13 text-secondary">
          {point.alsoRead.map((dropped, index) => (
            <p key={`${dropped.timestamp}-${index}`} title={formatSweepInstant(dropped.timestamp)}>
              Also read {formatObservedInstantMonthDay(observedInstant(dropped.timestamp))}: {dropped.score}
            </p>
          ))}
        </div>
      )}
    </div>
  )
}

export function TechnicalAeoSection({
  projectName,
  runId,
  integrated = false,
  score: providedScore,
  onOpenChecksTab,
}: {
  /** Legacy compatibility props kept optional so callers and mocks stay valid. */
  rootHost?: string | null
  auditNodes?: ReadonlyMap<string, string>
  onInspect?: (nodeKey: string, factorId: string, url: string, trigger: HTMLButtonElement) => void
  projectName: string
  projectId?: string
  /** When supplied, keep the scorecard read pinned to the selected scan. */
  runId?: string | null
  integrated?: boolean
  scanSummary?: { runId: string; showsCoverage: boolean }
  /** Optional score already fetched by the parent report shell. */
  score?: SiteAuditScoreDto
  /** Called when clicking "All N" in the Weakest checks rail. */
  onOpenChecksTab?: () => void
}) {
  const chartHeadingId = useId()
  const weakestHeadingId = useId()
  const sitesHeadingId = useId()
  const { isAdmin, canWrite } = useAccount()
  const embedded = isEmbed()
  const managedScanForViewer = isPublicDemo() || (isDashboardManagedRunKind(RunKinds['site-audit']) && !isAdmin)

  const scoreQuery = useQuery({
    ...getApiV1ProjectsByNameAgentReadinessOptions({
      client: heyClient,
      path: { name: projectName },
      ...(runId ? { query: { runId } } : {}),
    }),
    enabled: providedScore === undefined,
  })

  const siteTrendQuery = useQuery(
    getApiV1ProjectsByNameTrendsOptions({
      client: heyClient,
      path: { name: projectName },
      query: { surface: 'site-health' },
    }),
  )

  const fallbackTrendQuery = useQuery({
    ...getApiV1ProjectsByNameAgentReadinessTrendOptions({
      client: heyClient,
      path: { name: projectName },
      query: { limit: 365 },
    }),
    enabled: !integrated && siteTrendQuery.isFetched && readingsFromTrends(siteTrendQuery.data).length === 0,
  })

  const notesQuery = useProjectNotes(projectName, {
    clientVisible: embedded ? true : undefined,
  })

  const score = providedScore ?? (!runId || scoreQuery.data?.runId === runId ? scoreQuery.data : undefined)

  const rawReadings = useMemo<ScoreChartReading[]>(() => {
    const fromTrends = readingsFromTrends(siteTrendQuery.data)
    if (fromTrends.length > 0) return fromTrends
    const fallbackPoints = fallbackTrendQuery.data?.points ?? []
    return fallbackPoints.flatMap(point => {
      const time = Date.parse(point.auditedAt)
      return Number.isFinite(time)
        ? [{ time, timestamp: point.auditedAt, score: point.aggregateScore }]
        : []
    })
  }, [siteTrendQuery.data, fallbackTrendQuery.data])

  const plottedPoints = useMemo(() => collapseOnePointPerDay(rawReadings), [rawReadings])
  const notes = notesQuery.data?.notes ?? []
  const firstTime = plottedPoints[0]?.time
  const lastTime = plottedPoints.at(-1)?.time
  const notesInRange = useMemo(
    () => (firstTime !== undefined && lastTime !== undefined
      ? filterNotesInRange(notes, { axisType: 'time', range: [firstTime, lastTime] })
      : []),
    [notes, firstTime, lastTime],
  )
  const noteWhyItems = useMemo(() => teamNotesToWhyItems(notesInRange), [notesInRange])

  const weakestItems = useMemo<RankedListItem[]>(() => {
    const factors = score?.factors ?? []
    return [...factors]
      .sort((left, right) => left.avgScore - right.avgScore)
      .slice(0, WEAKEST_CHECK_COUNT)
      .map(factor => ({
        key: factor.id,
        label: plainFactorName(factor.id, factor.name),
        title: factorPassTitle(factor),
        value: String(Math.round(factor.avgScore)),
        ratio: factor.avgScore / 100,
      }))
  }, [score?.factors])

  const siteItems = useMemo<RankedListItem[]>(() => {
    const sites = score?.sites ?? []
    if (sites.length <= 1) return []
    return sites.map((site, index) => ({
      key: site.host,
      label: site.host,
      title: `${site.host}: ${site.pagesAudited.toLocaleString()} pages scored`,
      value: site.aggregateScore === null ? 'Not scored' : String(Math.round(site.aggregateScore)),
      ratio: site.aggregateScore === null ? 0 : site.aggregateScore / 100,
      isYou: index === 0,
    }))
  }, [score?.sites])

  if (providedScore === undefined && scoreQuery.isLoading) {
    return (
      <div className="py-6 text-copy-14 text-secondary" role="status">
        Loading score…
      </div>
    )
  }

  if (providedScore === undefined && scoreQuery.error && !score) {
    return (
      <section className="py-6" role="alert">
        <h2 className="text-heading-18 text-negative">Score could not load</h2>
        <p className="mt-1 text-copy-14 text-secondary">{describeError(scoreQuery.error)}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-4"
          onClick={() => { void scoreQuery.refetch() }}
        >
          Try again
        </Button>
      </section>
    )
  }

  if (!score || !score.hasData) {
    return (
      <section className="py-8">
        <h2 className="text-heading-18 text-primary">This site has not been scanned</h2>
        <p className="mt-2 max-w-md text-copy-14 text-secondary">
          {managedScanForViewer
            ? MANAGED_SCANS_COPY
            : !canWrite || embedded
              ? 'The results appear here after the first scan.'
              : 'A scan reads the site the way an AI agent does and lists what to fix.'}
        </p>
      </section>
    )
  }

  const hasChart = rawReadings.length >= 2 && plottedPoints.length >= 2
  const totalFactors = score.factors.length
  const weakestFoot = (
    <>
      <span>Average score, out of 100</span>
      {totalFactors > WEAKEST_CHECK_COUNT && onOpenChecksTab ? (
        <button
          type="button"
          onClick={onOpenChecksTab}
          className="link text-copy-15-strong text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
        >
          All {totalFactors}
        </button>
      ) : null}
    </>
  )

  const weakestRail = (
    <section aria-labelledby={weakestHeadingId}>
      <h2 id={weakestHeadingId} className="mb-3 text-heading-18 text-primary">
        Weakest checks
      </h2>
      <RankedList
        items={weakestItems}
        ariaLabelledBy={weakestHeadingId}
        empty="No checks recorded for this scan."
        footer={weakestFoot}
      />
    </section>
  )

  const sitesRail = siteItems.length > 1 ? (
    <section aria-labelledby={sitesHeadingId}>
      <h2 id={sitesHeadingId} className="mb-3 text-heading-18 text-primary">
        By site
      </h2>
      <RankedList
        items={siteItems}
        ariaLabelledBy={sitesHeadingId}
        footer={<span>Pages scored across {siteItems.length} sites</span>}
      />
    </section>
  ) : null

  if (!hasChart) {
    return (
      <div className="space-y-6">
        <p className="text-copy-15 text-secondary">The trend starts with the next scan</p>
        <div className="grid grid-cols-1 items-start gap-8 min-[960px]:grid-cols-2">
          {weakestRail}
          {sitesRail}
        </div>
      </div>
    )
  }

  const chartRangeLabel = `${formatObservedInstantLabel(observedInstant(plottedPoints[0]!.timestamp))} to ${formatObservedInstantLabel(observedInstant(plottedPoints.at(-1)!.timestamp))}`
  const lastTimeValue = plottedPoints.at(-1)?.time

  return (
    <div className="grid grid-cols-1 items-start gap-8 min-[960px]:grid-cols-[minmax(0,1fr)_320px] min-[1400px]:grid-cols-[minmax(0,1fr)_360px]">
      <section aria-labelledby={chartHeadingId} className="min-w-0">
        <h2 id={chartHeadingId} className="mb-3 text-heading-18 text-primary">
          Agent Readiness score at each scan
        </h2>
        <div
          role="img"
          aria-label={`Agent Readiness score at each scan, ${chartRangeLabel}`}
          className="h-[264px] w-full min-[640px]:h-[300px] min-[1100px]:h-[348px]"
        >
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={plottedPoints} margin={{ top: 10, right: 16, bottom: 0, left: 0 }}>
              <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 4" vertical={false} />
              <XAxis
                dataKey="time"
                type="number"
                scale="time"
                domain={['dataMin', 'dataMax']}
                ticks={plottedPoints.map(point => point.time)}
                tick={CHART_AXIS_TICK}
                tickLine={false}
                axisLine={{ stroke: CHART_AXIS_STROKE }}
                minTickGap={32}
                interval="preserveStartEnd"
                padding={{ left: 12, right: 12 }}
                tickFormatter={value => formatObservedInstantTick(observedInstant(new Date(Number(value)).toISOString()))}
              />
              <YAxis
                domain={[0, 100]}
                ticks={[0, 25, 50, 75, 100]}
                tick={CHART_AXIS_TICK}
                tickLine={false}
                axisLine={false}
                width={36}
              />
              {notesInRange.length > 0 && firstTime !== undefined && lastTime !== undefined ? (
                <TeamNoteMarkers
                  notes={notesInRange}
                  axisType="time"
                  range={[firstTime, lastTime]}
                  showLabels={!embedded}
                />
              ) : null}
              <RechartsTooltip
                cursor={{ stroke: CHART_NEUTRAL.textFaint, strokeWidth: 1 }}
                wrapperStyle={{ outline: 'none' }}
                content={<ScoreChartTooltip />}
              />
              <Line
                type="linear"
                dataKey="score"
                name="Agent Readiness score"
                stroke="var(--you)"
                strokeWidth={2.25}
                strokeLinecap="round"
                strokeLinejoin="round"
                connectNulls={connectNullsPolicy('per-check')}
                dot={(dotProps: { cx?: number; cy?: number; payload?: CollapsedScorePoint; index?: number }) => {
                  const { cx, cy, payload, index } = dotProps
                  if (cx == null || cy == null || !payload) return <g key={index} />
                  const isLast = payload.time === lastTimeValue
                  return (
                    <circle
                      key={payload.timestamp}
                      cx={cx}
                      cy={cy}
                      r={isLast ? 4 : 3}
                      fill={isLast ? 'var(--you)' : 'var(--ds-background-100)'}
                      stroke="var(--you)"
                      strokeWidth={isLast ? 0 : 1.75}
                    />
                  )
                }}
                activeDot={{ r: 5, strokeWidth: 2, stroke: 'var(--you)', fill: 'var(--ds-background-100)' }}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>

        <div className="sr-only">
          <table>
            <caption>Agent Readiness score at each scan</caption>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col">Score</th>
              </tr>
            </thead>
            <tbody>
              {plottedPoints.map(point => (
                <tr key={point.timestamp}>
                  <th scope="row">{formatObservedInstantLabel(observedInstant(point.timestamp))}</th>
                  <td>{point.score}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {noteWhyItems.length > 0 && (
          <div className={embedded ? 'mt-3' : 'mt-3 min-[640px]:hidden'}>
            <WhyList items={noteWhyItems} ariaLabel="Team notes in chart range" />
          </div>
        )}
      </section>

      <div className="space-y-8">
        {weakestRail}
        {sitesRail}
      </div>
    </div>
  )
}
