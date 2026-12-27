import { LatestCheckBreakdown } from './CitationVisibilitySection.js'
import { usePublishAeroView } from '../../contexts/aero-view-context.js'
import { ReportFrame } from '../shared/ReportFrame.js'
import { AdvancedComparison, ComparisonPlaceholder, latestRanking, ShareComparison } from './VisibilityComparison.js'
import type { CitationInsightVm, ProjectCommandCenterVm } from '../../view-models.js'
import { propertyCountLabel } from './VisibilityScopePicker.js'
import * as Dialog from '@radix-ui/react-dialog'
import { HistoryAnswer, savedComparisonScope, savedObservations } from './DiscoverySection.js'
import { SENTIMENT_MIN_RATED, SentimentControls, SentimentHeadlines, SentimentQueryScore, SentimentAnswerOutcome, useSentimentConfigured, useSentimentResolvedSource, useSentimentScope } from './SentimentSection.js'
import { VisibilityExportSheet, type ExportPeriod } from './VisibilityExportSheet.js'
import { PageHeadTarget } from './page-head.js'
import {
  windowCutoff,
  onePerDay,
  ownValue,
  ProviderNames,
  QueryClasses,
  RatioUnits,
  type RatioUnit,
  VISIBILITY_DISPLAY_COPY,
} from '@canonry/canonry-contracts'
import { Fragment, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { keepPreviousData, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { buildModelChangeNotice, formatModelName, openRouterRouteModel, formatPercent, formatPointDelta, normalizeQueryText, parseVisibilityReportScopeErrorDetails, VisibilityReportComparisonUnavailableReasons, VisibilityReportRateChangeUnavailableReasons, VisibilityReportScopeErrorReasons } from '@canonry/canonry-contracts'
import type { BasketChangeEvent, BrandMetricsDto, MetricsWindow, ModelEvidenceState, PointDeltaDirection, QueryClass, QueryClassFilter } from '@canonry/canonry-contracts'
import type { VisibilityReportComparison, VisibilityReportQueryRow, VisibilityReportResponse, VisibilityReportRate, VisibilityReportPopulation, VisibilityReportSummary, VisibilityReportTrendPoint } from '@canonry/canonry-contracts'
import type { GetApiV1ProjectsByNameVisibilityReportData } from '@canonry/canonry-api-client'
import {
  getApiV1ProjectsByNameAnalyticsCompetitorsOptions,
  getApiV1ProjectsByNameOptions,
  getApiV1ProjectsByNameVisibilityReportOptions,
  getApiV1ProjectsByNameVisibilityReportQueryKey,
} from '@canonry/canonry-api-client/react-query'
import { apiErrorDetails, fetchAnalyticsMetrics, heyClient, isDashboardManagedSweeps, isEmbed } from '../../api.js'
import { usePageChoice, usePagePeriod } from '../../hooks/use-page-choice.js'
import { useProjectNotes } from '../../hooks/use-project-notes.js'
import { useProjectDashboard } from '../../queries/use-project-dashboard.js'
import { placeChartLabel } from '../../lib/chart-label-place.js'
import { competitorNamer, type NamedCompetitor } from '../../lib/companies-named.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import type { VisibilityAnswerSelection, VisibilitySelectionState } from '../../lib/measurement-view-url.js'
import { visibilityReportFirstPageQuery } from '../../lib/measurement-view-url.js'
import { notCompared, resultsPerDay } from '../../lib/visibility-checks.js'
import { selectedScopeOption } from '../../lib/project-scope.js'
import { Button } from '../ui/button.js'
import { SeriesCheckbox } from '../shared/SeriesCheckbox.js'
import { ActionMenu, type ActionMenuItem } from '../shared/ActionMenu.js'
import { EngineLines, EngineTable, PastChecks } from './VisibilityEngineDepth.js'
import { PeriodMenu } from '../shared/PeriodMenu.js'
import { RankedList, type RankedListItem } from '../shared/RankedList.js'
import { TrendCard, type TrendCardChange, type TrendCardFigure } from '../shared/TrendCard.js'
import { FailedReads } from '../shared/FailedReads.js'
import { ConnectionMark } from '../settings/ConnectionMark.js'
import { ArrowDownRight, ArrowUpRight, Bot, CalendarDays, ChevronDown, Download, Layers, MapPin, ChevronRight, Folder, History, SlidersHorizontal, X } from 'lucide-react'
import { AnswerSignal } from '../shared/AnswerSignal.js'
import { AnswerMarkdown, ANSWER_SOURCES_LABEL } from '../shared/AnswerMarkdown.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { SourceLink } from '../shared/SourceLink.js'
import { cn } from '../../lib/utils.js'
import { CITATION_NOT_MEASURED } from '../../lib/citation-not-measured-copy.js'
import { CountMoves, dispatchQueriesTabJump, QUERIES_TAB_JUMP_EVENT, tallyEvidenceQueries, type EvidenceTallyResult } from './EvidenceTable.js'
import {
  CHART_AXIS_STROKE,
  CHART_AXIS_TICK,
  CHART_NEUTRAL,
  CHART_SERIES_COLORS,
  CHART_TONE,
  CHART_TOOLTIP_STYLE,
  ComposedChart,
  formatChartDateLabel,
  formatChartDateMonthDay,
  formatNoteHoverTitle,
  formatObservedInstantLabel,
  formatObservedInstantMonthDay,
  Line,
  noteTimestamp,
  observedInstant,
  observedInstantYear,
  providerSeriesColor,
  type ObservedInstant,
  type WhyListItem,
  ReferenceLine,
  RechartsTooltip,
  ResponsiveContainer,
  TeamNoteMarkers,
  teamNotesToWhyItems,
  v8TooltipClassName,
  VISIBILITY_MARGIN,
  VisibilityAxes,
  VisibilityArea,
  useXAxisScale,
  useYAxisScale,
  WhyList,
  XAxis,
  YAxis,
  connectNullsPolicy,
  visibilityDot,
} from '../shared/ChartPrimitives.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { Notice } from '../shared/Notice.js'
import { Disclosure } from '../shared/Disclosure.js'
import { CountTabs } from '../shared/CountTabs.js'
import { SegmentedRadioGroup, type SegmentedRadioOption } from '../shared/SegmentedRadioGroup.js'
import { SortableHeader, compareNullsLast, nextSort, type TableSort } from '../shared/SortableHeader.js'
import { excludedAnswersFlag, formatSweepDay, formatSweepInstant, viewerIsoDay, withheldRateLabel, withheldRateReason, type CoverageSignal } from '../../lib/format-helpers.js'
import { MANAGED_SWEEPS_COPY } from './ManagedSweepStatus.js'
import { DataTablePagination, DataTableSearch, useClientTable } from '../shared/DataTableControls.js'
import { useVisibilityReportFirstPage } from '../../queries/use-visibility-report-first-page.js'
import { DEFAULT_QUERY_STALE_MS, STATIC_VISIBILITY_STALE_MS } from '../../queries/query-client.js'
import {
  basketChangesInBucket,
  buildSelectedTrendRows,
  citationMeasuredInWindow,
  citedRateBase,
  competitorFrameKey,
  CITED_KEY,
  formatBucketDateLabel,
  formatBucketDateTick,
  formatBucketDayRange,
  formatMixedModels,
  formatModelEvidence,
  formatObservedDay,
  isPerplexityPreset,
  joinWithAnd,
  latestProviderRate,
  MENTION_SHARE_KEY,
  MENTIONED_KEY,
  metricWindowChange,
  modelChangeRows,
  normalizeProviderKey,
  partitionModelAttributionEvents,
  plottedMetricRates,
  pointQuerySetShift,
  providerCitationNotMeasured,
  providerDataKey,
  providerDisplayName,
  querySetChanges,
  querySetMovePhrase,
  querySetShift,
  readBasketChanges,
  readBucketModelEvidence,
  readBucketObservedRange,
  readModelAttribution,
  readModelPointerChanges,
  readModelServiceMismatch,
  readServedModelAttribution,
  showsChangeFigure,
  substitutedModels,
  sweepBefore,
  truncatedProviderCounts,
  whatChangedSummary,
  type MetricChoice,
  type ModelChangeRow,
  type ProviderEventCount,
  type QuerySetChange,
  type QuerySetShift,
  type TrendSeriesMode,
} from '../../lib/visibility-trend-helpers.js'

const WINDOW_OPTIONS: Array<{ value: MetricsWindow; label: string }> = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: 'all', label: 'All time' },
]

export const VISIBILITY_ANSWERS_LABEL = 'Measured answers'
export const VISIBILITY_CLOSE_ANSWERS_LABEL = 'Close answers'

const REPORT_CLASS_LABEL = { 'non-brand': 'Non-brand queries', branded: 'Branded queries', unknown: 'Unclassified queries' }
export const REPORT_CLASS_NOUN = { 'non-brand': 'non-brand queries', branded: 'branded queries', unknown: 'unclassified queries' } as const

// The server uses the same boundary for a missing fingerprint and a different one.
const MODEL_BOUNDARY = 'Engines or models changed or could not be verified.'

/**
 * Headline words. A tile carries its own metric's movement in short words; the
 * caption names the compared sweep — or the one reason there is nothing to
 * compare — exactly once for the whole strip.
 */
export const REPORT_CHANGE_COPY = {
  up: (magnitude: string) => `Up ${magnitude} pts`,
  down: (magnitude: string) => `Down ${magnitude} pts`,
  none: 'No change',
  previousUnavailable: 'No earlier value',
  comparedWith: (date: string) => `vs ${date} check`,
  noPreviousRun: 'No earlier check to compare',
  definitionChanged: (date: string | null) => date === null ? 'Not compared: setup changed' : `Not compared: setup changed since ${date}`,
  modelChanged: (date: string | null) => `Not compared${date ? ` with ${date}` : ''}. ${MODEL_BOUNDARY}`,
  legacyUnknown: 'Not compared: older check lacks comparison details',
  partialRun: 'Not compared: a check was incomplete',
  scopedRun: 'Not compared: this check covered part of the project',
  explanation: 'Change compares this check with the check before it when both completed and used the same setup, engines and models.',
} as const

/**
 * Help for every headline tile label, in every scope. Mention reads the answer
 * text and Cited reads the source links; the two are never described as one
 * signal. Property reach states the server's `propertyReach`: eligible selected
 * Properties named in at least one measured answer, counted once per Property,
 * and unavailable as a whole while any eligible Property stays unmeasured.
 */
export const REPORT_HEADLINE_HELP = {
  simpleMention: 'Mentioned counts answers naming your brand in the answer text, not in the source links.',
  simpleCitation: 'Cited counts answers linking to your site in the sources behind the answer, not in the answer text.',
  advancedMention: 'An answer counts when it mentions any assigned property. This does not mean every property was mentioned. An answer that could not be tied to one property by name is left out of the rate, never counted as not mentioned.',
  advancedCitation: 'An answer counts when it cites a matching URL for any assigned property. This does not mean every property was cited. An answer whose sources could not be checked is left out of the rate, as neither cited nor not cited, and counted on its own line. So is an answer from an engine that returns no sources.',
  propertyReach: 'Selected properties named in at least one measured answer, out of the selected properties that have a name to match on. It counts properties, not answers, and shows no rate while any of those properties is unmeasured.',
} as const
/**
 * What the outcome buckets partition, and the two distinctions a reader cannot
 * infer from the labels: why a half-measured property is `notMeasured` rather
 * than "mentioned but not cited", and that a verified signal survives a later
 * uncertain answer. Both come from the server (`outcomeCounts` / `targetPresence`
 * in `visibility-report-reader.ts`), so the copy states them, never re-derives them.
 *
 * `citedOnly` is cited and not named, and stops there: the partition reads only
 * this property's own two signals, never a competitor's, so the copy cannot say
 * a rival was recommended instead without asserting a finding nothing measured.
 */
const REPORT_OUTCOMES_HELP = "Counts properties, not answers. The buckets do not overlap and add up to the total. Cited only means the engine used the property's page as a source without naming it in the answer. Not measured covers a property with no eligible completed measurement, and one where only one of the two signals was measured, including one whose answers all came from engines that return no sources: calling that mentioned but not cited would assert an absence nothing measured. Neither signal means both were measured and neither was found. One verified mention or citation stands, and a later uncertain answer cannot erase it."
const REPORT_CONTROL = 'h-9 w-full min-w-0 rounded-md border border-default bg-surface px-3 text-label-14 text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 pointer-coarse:min-h-11'

function reportScopeLabel(scope: VisibilityReportResponse['selection']['scope']): string {
  if (scope.kind === 'project') return 'Whole site'
  return scope.kind === 'group' ? `${scope.label} · Group` : scope.kind === 'market' ? `${scope.label} · Market` : scope.label
}

/**
 * A rate, its count and, when the server left answers out of both sides, the
 * line naming them for this rate's own signal: answers not tied to one property
 * under Mentioned, answers whose sources could not be checked under Cited.
 */
function ReportRate({ value, signal, compact = false }: { value: VisibilityReportRate; signal: CoverageSignal; compact?: boolean }) {
  const help = withheldRateReason(value)
  if (value.rate === null && help) {
    return <span className="inline-flex items-center text-label-14 text-secondary">{withheldRateLabel(value)}<InfoTooltip text={help} /></span>
  }
  if (value.rate === null) return <span className="text-label-14 text-secondary">{withheldRateLabel(value)}</span>
  const excluded = excludedAnswersFlag(value, signal)
  if (compact) return <span className="report-rate" title={`${value.numerator} of ${value.denominator}`}>
    <span className="tabular-nums text-heading">{formatPercent(value.rate)}</span>
    <span className="report-rate-base"> {value.numerator} of {value.denominator}</span>
    <ReportRateBar value={value} signal={signal} />
    {excluded && <InfoTooltip tone="caution" placement="bottom" label={excluded.label} text={excluded.text} />}
  </span>
  return <span className="inline-flex flex-col gap-1"><strong className="tabular-nums text-heading">{formatPercent(value.rate)}</strong><span className="text-label-14 tabular-nums text-secondary">{value.numerator} of {value.denominator}</span>{excluded ? <span className="-ml-2 flex"><InfoTooltip tone="caution" placement="bottom" label={excluded.label} text={excluded.text} /></span> : null}</span>
}

/** A bounded bar at the server rate. The rate text beside it carries the value for assistive tech. */
function ReportRateBar({ value, signal }: { value: VisibilityReportRate; signal: CoverageSignal }) {
  if (value.rate === null) return null
  return <span className="report-rate-bar" aria-hidden="true"><span className="report-rate-bar-fill" style={{ width: `${value.rate * 100}%`, backgroundColor: signal === 'mentioned' ? CHART_SERIES_COLORS[1] : CHART_TONE.positive }} /></span>
}

type ReportHeadlineMetric = 'mentionCoverage' | 'citationCoverage' | 'propertyReach'
interface ReportChangeLine { text: string; tone: 'text-positive' | 'text-negative' | 'text-secondary' }

/**
 * One headline metric's movement, in words beside its value. Formats the server
 * delta and computes nothing. A population the server could not compare at all,
 * and a metric whose current value is unavailable or inapplicable, print nothing
 * here — the caption carries the one population-level reason.
 */
function reportChangeLine(comparison: VisibilityReportComparison | undefined, metric: ReportHeadlineMetric): ReportChangeLine | null {
  if (!comparison || comparison.state === 'unavailable') return null
  const change = comparison[metric]
  if (change.state === 'unavailable') {
    switch (change.reason) {
      case VisibilityReportRateChangeUnavailableReasons['previous-unavailable']: return { text: REPORT_CHANGE_COPY.previousUnavailable, tone: 'text-secondary' }
      case VisibilityReportRateChangeUnavailableReasons['current-unavailable']:
      case VisibilityReportRateChangeUnavailableReasons['not-applicable']: return null
    }
  }
  const { direction, magnitude } = formatPointDelta(change.delta)
  switch (direction) {
    case 'up': return { text: REPORT_CHANGE_COPY.up(magnitude), tone: 'text-positive' }
    case 'down': return { text: REPORT_CHANGE_COPY.down(magnitude), tone: 'text-negative' }
    case 'none': return { text: REPORT_CHANGE_COPY.none, tone: 'text-secondary' }
  }
}

/**
 * The compared sweep's date. A sweep time is an OBSERVED INSTANT, so it
 * localizes to the viewer; the year is dropped only when the viewer reads both
 * sweeps in the same year, and kept whenever the comparison crosses one.
 */
function reportComparedDate(previousCreatedAt: string, displayedAt: string | null): string {
  const previous = observedInstant(previousCreatedAt)
  const sameYear = displayedAt !== null && observedInstantYear(previous) === observedInstantYear(observedInstant(displayedAt))
  return sameYear ? formatObservedInstantMonthDay(previous) : formatObservedInstantLabel(previous)
}

/** The sweep the strip describes: the selected run, else the completed measurement, else the newest plotted point. */
function displayedSweepAt(selection: VisibilityReportResponse['selection'], population: VisibilityReportPopulation): string | null {
  const selected = selection.run.id === null ? undefined : population.trend.find(point => point.runId === selection.run.id)
  return selected?.createdAt ?? selection.measurement.completedAt ?? population.trend.at(-1)?.createdAt ?? null
}

/**
 * The one place the comparison is named. An available comparison names the
 * previous sweep; an unavailable one states its reason once, in place of that
 * date; no selected sweep and an absent comparison name nothing at all.
 */
function reportComparisonCaption(comparison: VisibilityReportComparison | undefined, displayedAt: string | null): string | null {
  if (!comparison) return null
  if (comparison.state === 'unavailable') {
    const since = comparison.previousRun ? reportComparedDate(comparison.previousRun.createdAt, displayedAt) : null
    switch (comparison.reason) {
      case VisibilityReportComparisonUnavailableReasons['no-selected-run']: return null
      case VisibilityReportComparisonUnavailableReasons['no-previous-run']: return REPORT_CHANGE_COPY.noPreviousRun
      case VisibilityReportComparisonUnavailableReasons['definition-changed']: return REPORT_CHANGE_COPY.definitionChanged(since)
      case VisibilityReportComparisonUnavailableReasons['model-changed']: return REPORT_CHANGE_COPY.modelChanged(since)
      case VisibilityReportComparisonUnavailableReasons['legacy-unknown']: return REPORT_CHANGE_COPY.legacyUnknown
      case VisibilityReportComparisonUnavailableReasons['partial-run']: return REPORT_CHANGE_COPY.partialRun
      case VisibilityReportComparisonUnavailableReasons['scoped-run']: return REPORT_CHANGE_COPY.scopedRun
    }
  }
  return REPORT_CHANGE_COPY.comparedWith(reportComparedDate(comparison.previousRun.createdAt, displayedAt))
}

/** Population size, then the compared sweep. The class itself is named by the section heading. */
function reportHeadlineCaption(summary: VisibilityReportSummary, comparison: string | null): string {
  const counts = `${summary.queryCount} measured ${summary.queryCount === 1 ? 'query' : 'queries'} · ${summary.answerCount} ${summary.answerCount === 1 ? 'answer' : 'answers'}`
  return comparison === null ? counts : `${counts} · ${comparison}`
}

/**
 * One headline tile: its own quiet surface, a labelled rate with the change
 * beside it, and one supporting line, or two when the server left answers out of
 * the rate. The class is visible in the section heading, so each figure repeats
 * it for assistive tech only.
 */
function ReportHeadlineCell({ label, help, value, signal, unit, classNoun, change }: {
  label: string
  help: string
  value: VisibilityReportRate
  signal: CoverageSignal
  unit: 'answers' | 'properties'
  classNoun: string
  change: ReportChangeLine | null
}) {
  const queryClassSuffix = <span className="sr-only">{` · ${classNoun}`}</span>
  // Answers the server left out of both sides of this rate: for a mention rate,
  // answers it could not tie to one property; for a citation rate, answers whose
  // sources could not be checked. The rate's own count already excludes them;
  // this line keeps them visible. Stated by the server, never derived here.
  const excluded = excludedAnswersFlag(value, signal)
  return <div className="report-headline-tile">
    <dt className="flex items-center gap-1 text-label-14 text-secondary"><span>{label}</span><InfoTooltip text={help} /></dt>
    {value.rate === null ? <dd className="text-label-18 text-secondary">{withheldRateLabel(value)}{queryClassSuffix}</dd> : <>
      <dd className="report-headline-value">
        <span className="text-heading-32 tabular-nums text-heading">{formatPercent(value.rate)}</span>
        {queryClassSuffix}
        {change ? <span className={`text-label-14 ${change.tone}`}>{change.text}</span> : null}
      </dd>
      <dd className="text-label-14 tabular-nums text-secondary">{`${value.numerator} of ${value.denominator} ${unit}`}</dd>
      {excluded ? <dd className="-ml-2 flex"><InfoTooltip tone="caution" placement="bottom" label={excluded.label} text={excluded.text} /></dd> : null}
    </>}
  </div>
}

export const REPORT_MARKET_COPY = { otherQueries: 'Other queries' }

/** Recovery for a saved scope or market that the displayed measurement no longer has. */
export const VISIBILITY_SCOPE_RECOVERY_COPY = {
  retiredScope: 'This saved scope is unavailable for this measurement. Show the whole site to choose another.',
  retiredMarket: 'This saved market is unavailable for this measurement. Show all markets to choose another.',
  showWholeSite: 'Show whole site',
  showAllMarkets: 'Show all markets',
} as const

export interface VisibilityQueryGroup {
  queryKey: string
  query: string
  rows: VisibilityReportQueryRow[]
  marketLabel?: string
}

/**
 * The report API publishes one row for every observed engine context. Keep
 * those rows intact, but nest them below their one tracked-query identity on
 * the current page so model, location, denominator, and property scope never become an invented
 * query-level aggregate.
 */
export function groupVisibilityQueryRows(rows: readonly VisibilityReportQueryRow[], markets?: Map<string, string>): VisibilityQueryGroup[] {
  const groups = new Map<string, VisibilityQueryGroup>()
  for (const row of rows) {
    const group = groups.get(row.queryKey)
    if (group) group.rows.push(row)
    else groups.set(row.queryKey, { queryKey: row.queryKey, query: row.query, rows: [row] })
  }
  const result = [...groups.values()]
  if (!markets || !rows.some(row => row.marketKeys?.length)) return result
  for (const group of result) {
    const keys = [...new Set(group.rows.flatMap(row => row.marketKeys ?? []))].sort()
    group.marketLabel = keys.map(key => markets.get(key) ?? key).join(' · ') || REPORT_MARKET_COPY.otherQueries
  }
  return result.sort((left, right) => left.marketLabel!.localeCompare(right.marketLabel!) || left.query.localeCompare(right.query))
}

/**
 * Partly saved source lists, in the words a reader of one engine row needs: the
 * answer is out of Cited, and what its saved links still cite. The counts and
 * the cited Properties are the server's `uncheckedSources`; nothing is derived.
 */
export const UNCHECKED_SOURCES_COPY = {
  help: 'Only part of the source list for this answer was saved, so its sources could not all be checked. It is left out of Cited, counted neither as cited nor as not cited. The links that were saved still show what it cited. A property that no fully checked answer cites shows as Not measured.',
  partlySaved: (answers: number) => answers === 1 ? 'Sources partly saved' : `${answers} answers with sources partly saved`,
  savedCite: (citedAnswers: number, answers: number, names: string) => answers === 1
    ? `Saved links cite ${names}`
    : `Saved links in ${citedAnswers} of ${answers} answers cite ${names}`,
  savedCiteNone: (name: string | null) => name === null ? 'No saved link cites an assigned property' : `No saved link cites ${name}`,
  outcomes: (count: number) => `${count} not measured only because an answer's sources were partly saved. Query results shows which answer.`,
  /** Properties whose every answer came from an engine without sources: the server's `notMeasuredNoSources`. */
  outcomesNoSources: (count: number) => `${count} not measured for citation because ${count === 1 ? 'its' : 'their'} answers came only from engines that return no sources.`,
} as const

function UncheckedSourcesLines({ row, targetLabels, showCount }: {
  row: VisibilityReportQueryRow
  targetLabels: Map<string, string>
  /** False when the rate's own left-out line already counts these answers. */
  showCount: boolean
}) {
  const unchecked = row.uncheckedSources
  if (!unchecked) return null
  const label = (key: string) => targetLabels.get(key) ?? key
  const cited = unchecked.citedAnswers > 0
    ? UNCHECKED_SOURCES_COPY.savedCite(unchecked.citedAnswers, unchecked.answers, unchecked.citedTargetKeys.map(label).join(', '))
    : UNCHECKED_SOURCES_COPY.savedCiteNone(row.targetKeys.length === 1 ? label(row.targetKeys[0]!) : null)
  return <>
    {showCount ? <span className="text-label-14 text-secondary">{UNCHECKED_SOURCES_COPY.partlySaved(unchecked.answers)}</span> : null}
    <span className="text-label-14 text-secondary">{cited}</span>
  </>
}

function QueryResultRate({ value, signal, singleAnswer, row, targetLabels }: {
  value: VisibilityReportRate
  signal: CoverageSignal
  singleAnswer: boolean
  /** The engine row, for the cited side's partly saved sources. */
  row?: VisibilityReportQueryRow
  targetLabels?: Map<string, string>
}) {
  // A Yes/No reading only when the one answer is the whole population; a rate
  // that left an answer out keeps its count and its left-out line.
  if (singleAnswer && value.denominator === 1 && value.unattributed === undefined && value.unchecked === undefined && (value.rate === 0 || value.rate === 1)) {
    return <AnswerSignal present={value.rate === 1} />
  }
  const unchecked = signal === 'cited' && row?.uncheckedSources ? row : undefined
  return <span className="inline-flex items-start gap-1">
    <span className="inline-flex flex-col gap-1">
      <ReportRate value={value} signal={signal} />
      {unchecked ? <UncheckedSourcesLines row={unchecked} targetLabels={targetLabels ?? new Map<string, string>()} showCount={value.rate === null} /> : null}
    </span>
    {unchecked
      ? <InfoTooltip text={UNCHECKED_SOURCES_COPY.help} />
      : value.reason === 'evidence-incomplete' ? <InfoTooltip text="The saved evidence is incomplete, so this result cannot be measured. It does not mean the answer had no citation." /> : null}
  </span>
}

const QUERY_CHANGES = ['all', 'lost', 'gained'] as const
type QueryChangeChoice = typeof QUERY_CHANGES[number]

/** The Advanced queries behind the change over the chart: how many there are, since which check, and which of them the list shows. */
export interface MovedQueries {
  lost: number
  gained: number
  since: string
  shown: QueryChangeChoice
  onShow: (next: QueryChangeChoice) => void
}

/** What a row's answers did since the check before: one word for one answer, a count for several. */
function RowMoves({ row, signal, since }: { row: VisibilityReportQueryRow; signal: 'mention' | 'citation'; since: string }) {
  const { changes } = row
  if (!changes) return null
  const [lost, gained] = signal === 'mention' ? [changes.mentionsLost, changes.mentionsGained] : [changes.citationsLost, changes.citationsGained]
  if (row.answerCount !== 1) return <CountMoves lost={lost} gained={gained} signal={signal} previousDate={since} />
  if (lost + gained === 0) return null
  const did = `${lost > 0 ? 'stopped' : 'started'} ${signal === 'mention' ? 'naming' : 'citing'} you`
  return <span className={`text-label-13 ${lost > 0 ? 'text-negative' : 'text-positive'}`} title={`This answer ${did} since ${formatSweepDay(since)}`}>{lost > 0 ? 'Lost' : 'New'}</span>
}

function QueryProperties({ targetKeys, labels }: { targetKeys: string[]; labels: Map<string, string> }) {
  if (targetKeys.length === 0) return <span>No assigned properties</span>
  if (targetKeys.length === 1) return <span>{labels.get(targetKeys[0]!) ?? targetKeys[0]}</span>
  return <details>
    <summary className="cursor-pointer py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 pointer-coarse:min-h-11">{targetKeys.length} properties</summary>
    <ul className="max-h-48 space-y-2 overflow-y-auto pb-3">{targetKeys.map(key => <li key={key}>{labels.get(key) ?? key}</li>)}</ul>
  </details>
}

// Older visibility reports can predate the saved snapshot IDs.
function sourceSnapshotIds(row: Partial<Pick<VisibilityReportQueryRow, 'sourceSnapshotIds'>>): string[] {
  return row.sourceSnapshotIds ?? []
}

function QueryResultGroup({ group, queryClass, sentimentReady, advanced, targetLabels, marketHeading, selected, movedSince, onViewAnswers }: {
  group: VisibilityQueryGroup
  sentimentReady: boolean
  queryClass: 'branded' | 'non-brand' | 'unknown'
  advanced: boolean
  marketHeading?: string
  selected?: VisibilityAnswerSelection
  targetLabels: Map<string, string>
  /** Marks the answers that moved since this check. */
  movedSince?: string
  onViewAnswers: (row: VisibilityReportQueryRow, trigger: HTMLButtonElement) => void
}) {
  const columns = sentimentReady ? 5 : 4
  const first = group.rows[0]!
  const targetIdentity = (row: VisibilityReportQueryRow) => JSON.stringify([...row.targetKeys].sort())
  const sharedTargets = group.rows.every(row => targetIdentity(row) === targetIdentity(first))
  const sharedLocation = group.rows.every(row => row.location === first.location)
  const locationLabel = (location: string | null) => location === null ? 'No location requested' : `Requested search location: ${location}`
  return <tbody data-query-key={group.queryKey}>
    {marketHeading ? <tr><th colSpan={columns} className="border-t border-default py-4 text-left"><h3 className="text-heading-16 text-heading">{marketHeading}</h3></th></tr> : null}
    <tr className="measurement-result-heading"><th scope="rowgroup" colSpan={columns}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 grow basis-72 wrap-anywhere">
          <h3 className="text-copy-14-strong text-heading">{group.query}</h3>
          {((advanced && sharedTargets) || sharedLocation) && <div className="mt-0.5 flex flex-wrap items-baseline gap-x-4 text-copy-13 text-secondary">
            {advanced && sharedTargets && <QueryProperties targetKeys={first.targetKeys} labels={targetLabels} />}
            {sharedLocation && <span>{locationLabel(first.location)}</span>}
          </div>}
        </div>
        {sentimentReady && <div className="[&>button]:flex-row [&>button]:flex-wrap [&>button]:items-baseline [&>button]:gap-x-2 [&>button>span]:text-label-13">
          <span className="sr-only">Query sentiment</span>
          <SentimentQueryScore
            showLabel={queryClass === 'branded'}
            queryId={first.queryId}
            sourceSnapshotIds={group.rows.flatMap(row => sourceSnapshotIds(row))}
            queryClass={queryClass === 'unknown' ? null : queryClass}
            location={sharedLocation ? first.location : undefined}
          />
        </div>}
      </div>
    </th></tr>
    {group.rows.map(row => <tr className="measurement-engine-result"
      aria-current={selected && selected.queryKey === row.queryKey && selected.provider === row.provider && selected.model === row.model && selected.location === row.location ? 'true' : undefined}
      key={JSON.stringify([row.provider, row.model, row.location])}>
      <td className="measurement-result-engine">
        <span className="text-copy-14 text-primary">{providerDisplayName(row.provider)}</span>
        {(!row.model || row.model !== openRouterRouteModel(row.provider)) && <span className="measurement-result-model" title={row.model ?? undefined}>{row.model ? (openRouterRouteModel(row.provider) ? formatModelName(row.model) : row.model) : 'Model not recorded'}</span>}
        {advanced && !sharedTargets ? <div className="mt-1 text-copy-13 text-secondary"><QueryProperties targetKeys={row.targetKeys} labels={targetLabels} /></div> : null}
        {!sharedLocation ? <span className="mt-1 block text-copy-13 text-secondary">{locationLabel(row.location)}</span> : null}
      </td>
      <td><span className="measurement-result-mobile-label" aria-hidden="true">Mentioned</span><span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1"><QueryResultRate value={row.mentionCoverage} signal="mentioned" singleAnswer={row.answerCount === 1} />{movedSince ? <RowMoves row={row} signal="mention" since={movedSince} /> : null}</span></td>
      <td><span className="measurement-result-mobile-label" aria-hidden="true">Cited</span><span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1"><QueryResultRate value={row.citationCoverage} signal="cited" singleAnswer={row.answerCount === 1} row={row} targetLabels={targetLabels} />{movedSince ? <RowMoves row={row} signal="citation" since={movedSince} /> : null}</span></td>
      {sentimentReady && <td className="measurement-result-sentiment"><span className="measurement-result-mobile-label" aria-hidden="true">Sentiment</span><SentimentAnswerOutcome showSubjects={advanced} sharedSubject={row.targetKeys.length === 1 ? targetLabels.get(row.targetKeys[0]!) : undefined} queryId={row.queryId} sourceSnapshotIds={row.sourceSnapshotIds ?? []} queryClass={queryClass === 'unknown' ? null : queryClass} provider={row.provider} model={row.model} location={row.location} /></td>}
      <td className="measurement-result-action">
        <Button size="sm" variant="ghost" title={row.answerCount === 1 ? 'View answer' : 'View answers'}
          aria-label={`View answers for ${row.query} · ${providerDisplayName(row.provider)}`}
          onClick={event => onViewAnswers(row, event.currentTarget)}>
          <span>View</span><ChevronRight size={16} aria-hidden="true" />
        </Button>
      </td>
    </tr>)}
  </tbody>
}

type ReportTrendSeries = 'mentioned' | 'cited'
/** Under the trend chart when a plotted Cited point left out answers whose sources could not be checked. */
export const REPORT_TREND_UNCHECKED_NOTE = 'Cited counts only answers whose sources could be checked.'
const REPORT_TREND_SERIES: ReadonlyArray<{ key: ReportTrendSeries; label: string; color: string }> = [
  { key: 'mentioned', label: 'Mentioned', color: CHART_SERIES_COLORS[1]! },
  { key: 'cited', label: 'Cited', color: CHART_TONE.positive },
]

/** Keep at least one measured series on, including when a refresh removes a series. */
function useSignalLegend(available: Record<ReportTrendSeries, boolean>, latest: Record<ReportTrendSeries, number | null>, queryClass: string, coincident: boolean, help?: string) {
  const [hidden, setHidden] = useState<ReportTrendSeries | null>(null)
  const canCompare = available.mentioned && available.cited
  const visible = {
    mentioned: available.mentioned && (!canCompare || hidden !== 'mentioned'),
    cited: available.cited && (!canCompare || hidden !== 'cited'),
  }
  const keys = REPORT_TREND_SERIES.filter(series => visible[series.key]).map(series => series.key)
  const legend = <fieldset className="visibility-legend">
    <legend className="sr-only">Trend legend</legend>
    {REPORT_TREND_SERIES.map(({ key, label, color }) => <label key={key} className="visibility-series">
      <SeriesCheckbox label={label} color={color} checked={visible[key]} disabled={!available[key] || (visible[key] && keys.length === 1)}
        onChange={checked => setHidden(checked ? null : key)} />
      {label}
      <span className="sr-only">
        <span>{queryClass} · {label}{key === 'cited' ? ' (dashed)' : ' (solid)'} at the last point · </span>
        {latest[key] === null ? 'Not measured' : formatPercent(latest[key])}
      </span>
    </label>)}
    {help && <InfoTooltip text={help} />}
    {keys.length === 2 && coincident && <span>Mention and citation rates match at every point.</span>}
  </fieldset>
  return { visible, keys, legend }
}

/** A break identifies a check, not a pair of matched answers or a particular model. */
interface ReportTrendProps {
  projectName?: string
  projectId?: string
  selection: VisibilityReportResponse['selection']
  population: VisibilityReportPopulation
  selectedRunId: string | null
  onInspect: (runId: string) => void
}

type ReportPoint = VisibilityReportPopulation['trend'][number]
interface ReportBoundary {
  point: ReportPoint
  previous?: ReportPoint
  reason: string
}

type ComparisonProject = Required<Pick<ReportTrendProps, 'projectId' | 'projectName'>> & ReportTrendProps

/** A gap alone never names an engine or model. Only the two adjacent frozen
 * checks can supply the identity, and answer bodies wait for one selection. */
function useBoundaryReports({ selection, projectName, population }: ComparisonProject, boundary: ReportBoundary, row?: VisibilityReportQueryRow) {
  const checks = boundary.previous ? [boundary.previous, boundary.point] : []
  const reports = useQueries({ queries: checks.map(check => ({
    ...getApiV1ProjectsByNameVisibilityReportOptions({
      client: heyClient, path: { name: projectName },
      query: {
        mode: selection.mode, scope: selection.scope.kind, scopeKey: selection.scope.kind === 'project' ? undefined : selection.scope.id,
        marketKey: selection.scope.kind === 'market' ? undefined : selection.market?.id, queryClass: population.queryClass, revision: check.revision ?? undefined, runId: check.runId,
        provider: row?.provider ?? selection.provider ?? undefined, model: selection.model ?? undefined,
        location: row ? row.location ?? 'none' : selection.location.kind === 'all' ? undefined : selection.location.kind === 'none' ? 'none' : selection.location.value,
        queryKey: row?.queryKey, limit: 100,
      },
    }),
    staleTime: STATIC_VISIBILITY_STALE_MS,
    retry: false,
  })) })
  const data = reports.map(({ data, isError }, index) => {
    if (!data || isError) return
    const actual = data.selection
    const check = checks[index]!
    if (actual.run.id !== check.runId || actual.measurement.measuredRevision !== check.revision || actual.mode !== selection.mode
      || actual.scope.kind !== selection.scope.kind || actual.scope.id !== selection.scope.id || actual.market?.id !== selection.market?.id
      || actual.queryClass !== population.queryClass || actual.availability.state !== 'available') return
    const matching = data.populations.find(item => item.queryClass === population.queryClass)
    if (matching) return { report: data, population: matching }
  })
  const failed = reports.findIndex(report => report.isError)
  const status = failed >= 0 ? <div role="alert" className="text-copy-14 text-secondary">
    Check unavailable · {formatSweepInstant(checks[failed]!.createdAt)} <Button variant="outline" size="sm" onClick={() => { void reports[failed]!.refetch() }}>Retry</Button>
  </div> : reports.some(report => report.isPending) ? <p role="status">Loading saved checks…</p> : null
  return { data, status }
}

function boundaryRows(value: ReturnType<typeof useBoundaryReports>['data'][number]) {
  const rows = new Map<string, VisibilityReportQueryRow | null>()
  if (!value) return rows
  for (const row of value.population.queries.items) {
    const key = savedComparisonScope(row, row, value.population.queryClass, value.report.selection.measurement.measuredRevision, true)
    if (!key) continue
    rows.set(key, !rows.has(key) && row.answerCount === 1 && row.sourceSnapshotIds.length === 1 ? row : null)
  }
  return rows
}

interface BoundaryPair {
  key: string
  before: VisibilityReportQueryRow
  after: VisibilityReportQueryRow
}

function MatchedAnswers({ project, boundary, pair }: { project: ComparisonProject; boundary: ReportBoundary; pair: BoundaryPair }) {
  const { data, status } = useBoundaryReports(project, boundary, pair.after)
  if (status) return status
  const [before, after] = data.map((value, index) => {
    if (!value || value.population.evidence.nextCursor || value.population.queries.nextCursor) return
    const row = index === 0 ? pair.before : pair.after
    const matches = savedObservations(value.report, project.projectId).filter(item => item.comparisonScope === pair.key
      && item.answer.runId === value.report.selection.run.id)
    const match = matches[0]
    return matches.length === 1 && match.answer.model === row.model && match.answer.answerId === row.sourceSnapshotIds[0] ? match : undefined
  })
  if (!before || !after || !(Date.parse(before.answer.createdAt) < Date.parse(after.answer.createdAt))) {
    return <p role="status">No matching saved answers for this query and scope.</p>
  }
  return <>
    <p className="text-copy-13 text-secondary">{before.answer.model === after.answer.model
      ? 'Both answers report the same model ID. Provider changes may still affect results.'
      : 'The reported models differ. Other factors may also affect the answers.'}</p>
    <div className="grid gap-4 md:grid-cols-2">
      {[before, after].map((item, index) => <section key={item.key} className="min-w-0 rounded-lg border border-default bg-surface-subtle p-4">
        <h3 className="mb-1 text-label-13-strong text-heading">{index === 0 ? 'Before' : 'After'}</h3>
        <HistoryAnswer observation={item} />
      </section>)}
    </div>
  </>
}

function ReportChangeDialog({ project, changes, pinned, setPinned }: {
  project: ComparisonProject
  changes: ReportBoundary[]
  pinned?: ReportBoundary
  setPinned: (value?: ReportBoundary) => void
}) {
  const [choice, setChoice] = useState('')
  const destination = useRef<string | null>(null)
  // Keep the exact pair on screen during background refreshes, even if an
  // older point rolls out of the window while someone is reading its answers.
  const boundary = pinned ?? changes[0]!
  const options = changes.some(item => item.point.runId === boundary.point.runId) ? changes : [...changes, boundary]
  const { data, status } = useBoundaryReports(project, boundary)
  const [earlier, later] = [boundaryRows(data[0]), boundaryRows(data[1])] as const
  const pairs = [...later].flatMap(([key, after]) => {
    const before = earlier.get(key)
    return before && after ? [{ key, before, after }] : []
  })
  const changed = pairs.find(item => item.before.model !== item.after.model)
  const selected = pairs.find(item => item.key === choice) ?? changed ?? pairs.at(0)
  const labels = new Map(data[1]?.report.scopeOptions.filter(item => item.kind === 'market').map(item => [item.id, item.label]))
  const { selection, population } = project
  const summary = changed ? `${formatModelName(changed.before.model!)} → ${formatModelName(changed.after.model!)}` : boundary.reason
  return <Dialog.Root onOpenChange={open => {
    setPinned(open ? boundary : undefined)
    if (!open) setChoice('')
  }}>
    <Dialog.Trigger asChild>
      <button type="button" className="mt-3 flex min-h-8 w-full flex-wrap items-center gap-x-2 gap-y-1 border-t border-subtle pt-3 text-left text-label-13 text-secondary hover:text-heading focus-visible:ring-2 focus-visible:ring-mono-400 pointer-coarse:min-h-11">
        <History size={15} aria-hidden="true" /><span className="text-label-13-strong text-primary">Setup changes</span>
        <span className="min-w-0 [overflow-wrap:anywhere]">{formatObservedDay(observedInstant(boundary.point.createdAt))} · {summary}</span>
        <span className="ml-auto inline-flex items-center gap-1 text-link">{pairs.length ? 'Compare answers' : 'View checks'}<ChevronRight size={15} aria-hidden="true" /></span>
      </button>
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-overlay-scrim/80 backdrop-blur-sm" />
      <Dialog.Content className="evidence-modal max-w-[62rem]" onCloseAutoFocus={event => {
        const runId = destination.current
        destination.current = null
        if (!runId) return
        if (runId === project.selectedRunId) event.preventDefault()
        project.onInspect(runId)
      }}>
        <div className="evidence-modal-header">
          <div className="min-w-0 flex-1">
            <Dialog.Title className="text-heading-16 text-heading">Setup changes</Dialog.Title>
            <Dialog.Description className="mt-1 text-copy-13 text-secondary [overflow-wrap:anywhere]">{[reportScopeLabel(selection.scope), selection.market?.label, REPORT_CLASS_LABEL[population.queryClass]].filter(Boolean).join(' · ')}</Dialog.Description>
          </div>
          <Dialog.Close asChild><Button variant="ghost" size="icon" aria-label="Close comparison"><X size={16} /></Button></Dialog.Close>
        </div>
        <div className="min-h-0 space-y-4 overflow-y-auto p-4 text-copy-14 sm:p-6">
          {options.length > 1 ? <select className={REPORT_CONTROL} aria-label="Change" value={boundary.point.runId} onChange={event => { setPinned(options.find(item => item.point.runId === event.target.value)); setChoice('') }}>
            {options.map(({ point, reason }) => <option key={point.runId} value={point.runId}>{formatSweepInstant(point.createdAt)} · {reason}</option>)}
          </select> : <p>{formatSweepInstant(boundary.point.createdAt)} · {boundary.reason}</p>}
          {data.some(value => value?.population.queries.nextCursor) && <p className="text-copy-13 text-secondary">Comparison is limited to the first 100 query rows in each check.</p>}
          {status ?? (selected ? <>
            <select className={REPORT_CONTROL} aria-label="Query and engine" value={selected.key} onChange={event => setChoice(event.target.value)}>
              {pairs.map(({ key, after }) => <option key={key} value={key}>{[after.query, providerDisplayName(after.provider), ...(after.marketKeys ?? []).map(id => labels.get(id) ?? id), after.location].filter(Boolean).join(' · ')}</option>)}
            </select>
            <MatchedAnswers project={project} boundary={boundary} pair={selected} />
          </> : <p className="text-copy-14 text-secondary">No matching saved answers with known models for this scope.</p>)}
          <div className="flex flex-wrap gap-2">
            {[boundary.previous, boundary.point].map(check => check && <Dialog.Close asChild key={check.runId}>
              <Button variant="outline" size="sm" onClick={() => { destination.current = check.runId }}>{check.runId === project.selectedRunId ? 'View query results' : 'View check'} · {formatSweepInstant(check.createdAt)}</Button>
            </Dialog.Close>)}
          </div>
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function ReportChanges(props: ReportTrendProps) {
  const { projectId, selection, population } = props
  const scopeIdentity = [projectId, selection.scope.kind, selection.scope.id, selection.market?.id, population.queryClass,
    selection.provider, selection.model, selection.location, selection.time]
  return <ScopedReportChanges key={JSON.stringify(scopeIdentity)} {...props} />
}

function ScopedReportChanges(props: ReportTrendProps) {
  const [pinned, setPinned] = useState<ReportBoundary>()
  const { projectId, projectName, population, selectedRunId, onInspect, selection } = props
  const changes = population.trend.flatMap((point, index) => {
    const state = point.continuity.state
    if (state === 'comparable' || state === 'first') return []
    const reason = state === 'model-changed' ? MODEL_BOUNDARY
      : state === 'definition-changed' ? 'Measurement setup changed' : 'Earlier comparison unavailable'
    const prior = index > 0 ? population.trend.at(index - 1) : undefined
    const previous = state === 'model-changed' && prior && prior.runId === point.continuity.comparedRunId
      && prior.revision === point.revision && point.revision !== null && Date.parse(prior.createdAt) < Date.parse(point.createdAt) ? prior : undefined
    return [{ point, reason, previous }]
  }).reverse()
  if (projectId && projectName && selection.mode === 'advanced' && (pinned || changes.some(item => item.previous)) && !isEmbed()) {
    return <ReportChangeDialog project={{ ...props, projectId, projectName }} changes={changes} pinned={pinned} setPinned={setPinned} />
  }
  const latest = changes.at(0)
  if (!latest) return null
  return <details className="av-wc mt-2">
    <summary>
      <span className="inline-flex items-center gap-2 text-label-13-strong text-primary"><History size={15} aria-hidden="true" />Setup changes</span>
      <span className="av-wc-summary av-wc-when-closed">{formatObservedDay(observedInstant(latest.point.createdAt))} · {latest.reason}</span>
      <span className="av-wc-toggle"><span className="av-wc-when-closed">View checks ▸</span><span className="av-wc-when-open">Hide ▴</span></span>
    </summary>
    <ul className="divide-y divide-default">
      {changes.map(({ point, reason }) => <li key={point.runId} className="flex flex-wrap items-center justify-between gap-2 py-2">
        <span className="text-copy-13 text-secondary">{formatObservedInstantLabel(observedInstant(point.createdAt))} · {reason}</span>
        <Button type="button" variant="ghost" size="sm" onClick={() => onInspect(point.runId)}>
          {point.runId === selectedRunId ? 'View query results' : 'View check'}
          <span className="sr-only"> from {formatSweepInstant(point.createdAt)}</span><ChevronRight size={15} aria-hidden="true" />
        </Button>
      </li>)}
    </ul>
  </details>
}

function ReportTrend(props: ReportTrendProps) {
  const { population } = props
  const descriptionId = useId()
  // A trend line never breaks: each signal is one line through every measured
  // check. A dashed mark stands where the setup changed between two checks.
  const changes: number[] = []
  const points = population.trend.map((point, index) => {
    if (index > 0 && point.continuity.state !== 'comparable') {
      changes.push((Date.parse(population.trend[index - 1]!.createdAt) + Date.parse(point.createdAt)) / 2)
    }
    return {
      createdAt: Date.parse(point.createdAt),
      mentioned: point.mentionCoverage.rate,
      cited: point.citationCoverage.rate,
    }
  })
  const boundaries = new Set(population.trend.slice(1).map(point => point.continuity.state))
  const notes = [
    ...(points.length === 1 ? ['This view has one measurement point. A trend needs at least two comparable points.'] : []),
    ...(boundaries.has('definition-changed') ? ['Dashed marks show changes to what was measured.'] : []),
    ...(boundaries.has('model-changed') ? [`Dashed marks show checks where ${MODEL_BOUNDARY.toLowerCase()}`] : []),
    ...(boundaries.has('legacy-unknown') ? ['Older runs lack the details needed for comparison.'] : []),
    ...(population.trend.some(point => point.citationCoverage.reason === 'evidence-incomplete') ? ['Missing citation results mean the saved evidence is incomplete.'] : []),
    // A plotted Cited point may leave out answers whose sources could not be checked; the chart says so, the table counts them.
    ...(population.trend.some(point => point.citationCoverage.unchecked !== undefined) ? [REPORT_TREND_UNCHECKED_NOTE] : []),
    // Engines without sources (a local model) are out of every Cited point.
    ...(population.trend.some(point => point.citationCoverage.citationNotMeasured !== undefined || point.citationCoverage.reason === 'citation-not-measured')
      ? ['Cited leaves out answers from engines that return no sources.']
      : []),
  ]
  const last = population.trend.at(-1)
  const { visible: visibleSeries, keys: visibleKeys, legend } = useSignalLegend({
    mentioned: population.trend.some(point => point.mentionCoverage.rate !== null),
    cited: population.trend.some(point => point.citationCoverage.rate !== null),
  }, { mentioned: last?.mentionCoverage.rate ?? null, cited: last?.citationCoverage.rate ?? null }, REPORT_CLASS_LABEL[population.queryClass],
  population.trend.every(point => point.mentionCoverage.rate !== null && point.mentionCoverage.rate === point.citationCoverage.rate), notes.join(' '))
  if (points.length === 0) return population.summary.mentionCoverage.rate !== null || population.summary.citationCoverage.rate !== null
    ? null
    : <p className="py-6 text-copy-14 text-secondary">No measured trend for this selection.</p>
  const leading = REPORT_TREND_SERIES.find(series => visibleSeries[series.key])
  const hasRates = visibleKeys.length > 0
  const hasMultipleMeasuredPoints = hasRates && points.length > 1
  const TrendDataContainer = hasMultipleMeasuredPoints ? 'div' : 'details'
  return <>
    {hasMultipleMeasuredPoints ? <div className="mt-4 min-w-0">
      {notes.length > 0 && <span id={descriptionId} className="sr-only">{notes.join(' ')}</span>}
      <div className="visibility-plot visibility-trend-chart" role="img" data-visible-series={visibleKeys.join(' ')} aria-describedby={notes.length > 0 ? descriptionId : undefined} aria-label={`${REPORT_CLASS_LABEL[population.queryClass]} mention and citation trend`}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart accessibilityLayer data={points} margin={VISIBILITY_MARGIN}>
            <VisibilityAxes axis={{ key: 'createdAt', values: points.map(point => point.createdAt) }} />
            <RechartsTooltip {...CHART_TOOLTIP_STYLE} isAnimationActive={false} formatter={value => typeof value === 'number' ? formatPercent(value) : 'Not measured'} labelFormatter={value => formatSweepInstant(new Date(Number(value)).toISOString())} />
            {changes.map((time, index) => <ReferenceLine key={index} x={time} stroke={CHART_NEUTRAL.text} strokeDasharray="3 4" />)}
            {leading && <VisibilityArea dataKey={leading.key} color={leading.color} />}
            {REPORT_TREND_SERIES.map(({ key, color, label }) => visibleSeries[key] && (
              <Line key={key} type="linear" dataKey={key} name={label} stroke={color} strokeWidth={2.25}
                strokeLinecap="round" strokeLinejoin="round" strokeDasharray={key === 'cited' ? '6 4' : undefined}
                connectNulls isAnimationActive={false} dot={visibilityDot(color, key === 'cited')} />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {legend}
      <ReportChanges {...props} />
    </div> : !hasRates ? <p className="py-6 text-copy-14 text-secondary">No measured trend for this selection.</p> : null}
    <TrendDataContainer className={hasMultipleMeasuredPoints ? 'sr-only' : 'overflow-x-auto'}>{!hasMultipleMeasuredPoints && <summary className="cursor-pointer text-label-14 text-secondary">Measurement details</summary>}
      <table className="evidence-table" aria-label={`${REPORT_CLASS_LABEL[population.queryClass]} trend data`}><thead><tr><th>Date</th><th>Mentioned</th><th>Cited</th><th>Comparison</th></tr></thead><tbody>
        {population.trend.map(point => <tr key={point.runId}><td>{formatSweepDay(point.createdAt)}</td><td><ReportRate value={point.mentionCoverage} signal="mentioned" /></td><td><ReportRate value={point.citationCoverage} signal="cited" /></td><td>{point.continuity.state === 'model-changed' ? MODEL_BOUNDARY : point.continuity.state.replaceAll('-', ' ')}</td></tr>)}
      </tbody></table>
    </TrendDataContainer>
  </>
}

/** Cursors are opaque and bound to one selection. The first page has no cursor. */
function useReportPaging(projectName: string, query: GetApiV1ProjectsByNameVisibilityReportData['query'] & { limit: number }) {
  const client = useQueryClient()
  const identity = JSON.stringify([projectName, query])
  const [history, setHistory] = useState<{ identity: string; cursors: string[] }>()
  if (history && history.identity !== identity) setHistory(undefined)
  const cursors = history?.identity === identity ? history.cursors : []
  return {
    cursor: cursors.at(-1),
    page: cursors.length + 1,
    limit: query.limit,
    move: (nextCursor: string | null) => setHistory({ identity, cursors: nextCursor === null ? cursors.slice(0, -1) : [...cursors, nextCursor] }),
    retry: (refetch: () => Promise<unknown>) => {
      if (!cursors.length) {
        void refetch()
        return
      }
      // A new run can invalidate every cursor, including the one cached on the first page.
      const queryKey = getApiV1ProjectsByNameVisibilityReportQueryKey({ client: heyClient, path: { name: projectName }, query })
      void client.invalidateQueries({ queryKey, exact: true })
      setHistory(undefined)
    },
  }
}

type ReportPaging = Pick<ReturnType<typeof useReportPaging>, 'page' | 'limit' | 'move'>

function ReportPager({ paging, collection, nextCursor, total, visible, summary, loading }: {
  paging?: ReportPaging
  collection: 'queries' | 'answers'
  nextCursor?: string | null
  total: number
  visible: number
  summary?: ReactNode
  loading?: boolean
}) {
  const place = useRef<HTMLDivElement>(null)
  if (!paging || (paging.page === 1 && !nextCursor)) return summary ? <p className="mt-3 text-copy-14 text-secondary">{summary}</p> : null
  const turn = (page: number) => {
    // Changing page length otherwise strands the reader midway through the new results.
    const start = collection === 'queries'
      ? place.current?.closest('details[data-query-results]')?.querySelector('summary')
      : place.current?.closest('section')
    start?.focus({ preventScroll: true })
    start?.scrollIntoView?.({ block: 'start' })
    paging.move(page > paging.page ? nextCursor ?? null : null)
  }
  return (
    <div ref={place}>
      <DataTablePagination page={paging.page} pageSize={paging.limit} visibleRows={visible} totalRows={total} hasNextPage={Boolean(nextCursor)}
        itemLabel={collection} listName={collection} summary={summary} loading={loading} onPageChange={turn} />
    </div>
  )
}

export interface VisibilityReportViewProps {
  /** Only the query list and its saved answers. */
  resultsOnly?: boolean
  movedQueries?: MovedQueries
  revisionPinned?: boolean
  competitors?: readonly NamedCompetitor[]
  competitorHistory?: ReactNode
  projectLabel?: string
  toolbarClass?: VisibilitySelectionState['queryClass']
  projectName?: string
  projectId?: string
  report: VisibilityReportResponse
  sentimentReady?: boolean
  isRefreshing?: boolean
  retainingEvidencePage?: boolean
  onSelectionChange: (patch: Record<string, unknown>) => void
  queryPaging?: ReportPaging
  onSearch?: (search: string) => void
  search?: string
  queryKey?: string
  answerSelection?: VisibilityAnswerSelection
  evidenceReport?: VisibilityReportResponse
  isEvidenceLoading?: boolean
  evidenceError?: string
  onRetryEvidence?: () => void
  answerPaging?: ReportPaging
}

function matchingReportPopulation(report: VisibilityReportResponse | undefined, queryKey?: string) {
  return queryKey ? report?.populations.find(population => [...population.queries.items, ...population.evidence.items].some(row => row.queryKey === queryKey)) : undefined
}

function selectedReportPopulation(report: VisibilityReportResponse, queryKey?: string, answerSelection?: VisibilityAnswerSelection, evidenceReport?: VisibilityReportResponse) {
  const requested = report.selection.queryClass === 'all' ? answerSelection?.queryClass : report.selection.queryClass
  const explicit = report.populations.find(population => population.queryClass === requested)
  if (explicit) return explicit
  const matching = matchingReportPopulation(evidenceReport, queryKey) ?? matchingReportPopulation(report, queryKey)
  const matchingAggregate = report.populations.find(population => population.queryClass === matching?.queryClass)
  if (matchingAggregate) return matchingAggregate
  // Clean URLs request all classes so older, unclassified history remains
  // discoverable. Display a single population without combining its rates.
  const ordered = (['non-brand', 'branded', 'unknown'] as const).map(queryClass => report.populations.find(population => population.queryClass === queryClass))
  return ordered.find(population => population && (population.summary.queryCount > 0 || population.trend.some(point => point.queryCount > 0)))
    ?? ordered.find(population => population !== undefined)
    ?? report.populations[0]!
}

/** Results toolbar copy. A filter token names the URL value it removes. */
export const VISIBILITY_TOOLBAR_COPY = {
  queryType: 'Query type',
  filters: (activeCount: number) => activeCount === 0 ? 'Filters' : `Filters · ${activeCount}`,
  panel: 'Visibility filters',
  clearFilters: 'Clear filters',
  manageQueries: 'Manage queries',
  removeFilter: (label: string) => `Remove filter ${label}`,
  engine: (provider: string) => `Engine: ${providerDisplayName(provider)}`,
  model: (model: string) => `Model: ${model.includes('/') ? formatModelName(model) : model}`,
  location: (location: string) => `Requested search location: ${location}`,
  noLocation: 'No location requested',
  dateRange: (from: string, to: string) => `${from} to ${to} (UTC)`,
  dateFrom: (from: string) => `From ${from} (UTC)`,
  dateThrough: (to: string) => `Through ${to} (UTC)`,
  resultsFrom: (date: string) => `Results from: ${date}`,
  resultsFromSelectedSweep: 'Results from: selected check',
  revision: (value: number) => `Revision ${value}`,
  /** A missing date reads generically, so the strip never invents one. */
  trackingChanged: (changedOn: string | null, resultsOn: string | null, nextSweepOn: string | null) => [
    changedOn ? `Tracking changed ${changedOn}.` : 'Tracking changed.',
    `Showing the ${resultsOn ?? 'last'} results, from before the change.`,
    `New numbers after the ${nextSweepOn ?? 'next'} check.`,
  ].join(' '),
} as const

/** Clear filters empties exactly the panel's filters. Scope, market, class and every other param stay. */
const CLEARED_VISIBILITY_FILTERS = {
  measurementProvider: undefined, measurementModel: undefined, measurementLocation: undefined,
  measurementFrom: undefined, measurementTo: undefined, measurementRunId: undefined, measurementRevision: undefined,
} as const

/** The toolbar select sizes to its content instead of filling a grid cell. */
const TOOLBAR_SELECT = 'min-h-9 max-w-full rounded-md border border-default bg-surface px-3 text-label-14 text-primary hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 pointer-coarse:min-h-11'

interface VisibilityFilterChoice { value: string; label: string }

interface VisibilityFilterToken {
  key: 'engine' | 'model' | 'location' | 'dates' | 'run' | 'revision'
  label: string
  /** Removing a token clears only the URL keys it names. */
  patch: Record<string, undefined>
}

/** URL dates are UTC calendar days, so the label reads their prefix and names UTC. */
function dateFilterLabel(from: string | undefined, to: string | undefined): string | null {
  // A range inside one calendar year names that year once.
  if (from && to) return VISIBILITY_TOOLBAR_COPY.dateRange(from.slice(0, 4) === to.slice(0, 4) ? formatChartDateMonthDay(from) : formatChartDateLabel(from), formatChartDateLabel(to))
  if (from) return VISIBILITY_TOOLBAR_COPY.dateFrom(formatChartDateLabel(from))
  if (to) return VISIBILITY_TOOLBAR_COPY.dateThrough(formatChartDateLabel(to))
  return null
}

/** One token per non-default URL filter. Labels read the URL, never the server echo. */
function visibilityFilterTokens(selection: VisibilitySelectionState, report: VisibilityReportResponse): VisibilityFilterToken[] {
  const tokens: VisibilityFilterToken[] = []
  if (selection.revision !== undefined) tokens.push({ key: 'revision', label: VISIBILITY_TOOLBAR_COPY.revision(selection.revision), patch: { measurementRevision: undefined } })
  if (selection.provider) tokens.push({ key: 'engine', label: VISIBILITY_TOOLBAR_COPY.engine(selection.provider), patch: { measurementProvider: undefined } })
  if (selection.model) tokens.push({ key: 'model', label: VISIBILITY_TOOLBAR_COPY.model(selection.model), patch: { measurementModel: undefined } })
  if (selection.location) tokens.push({ key: 'location', label: selection.location === 'none' ? VISIBILITY_TOOLBAR_COPY.noLocation : VISIBILITY_TOOLBAR_COPY.location(selection.location), patch: { measurementLocation: undefined } })
  const dates = dateFilterLabel(selection.from, selection.to)
  if (dates) tokens.push({ key: 'dates', label: dates, patch: { measurementFrom: undefined, measurementTo: undefined } })
  if (selection.measurementRunId) {
    // The displayed trend dates the sweep; a report still loading may not include it yet.
    const point = report.populations.flatMap(population => population.trend).find(trendPoint => trendPoint.runId === selection.measurementRunId)
    tokens.push({
      key: 'run',
      label: point ? VISIBILITY_TOOLBAR_COPY.resultsFrom(formatObservedInstantLabel(observedInstant(point.createdAt))) : VISIBILITY_TOOLBAR_COPY.resultsFromSelectedSweep,
      patch: { measurementRunId: undefined },
    })
  }
  return tokens
}

/** Keep the URL value selectable, so a select never shows a value it cannot hold. */
function withSelectedChoice(choices: VisibilityFilterChoice[], value: string, label: string): VisibilityFilterChoice[] {
  return value === '' || choices.some(choice => choice.value === value) ? choices : [...choices, { value, label }]
}

export interface VisibilityResultsToolbarProps {
  /** The displayed report. It supplies the run state and the choice lists. */
  report: VisibilityReportResponse
  /** The URL selection. It supplies every control value and token. */
  selection: VisibilitySelectionState
  onSelectionChange: (patch: Record<string, unknown>) => void
  scopePicker?: ReactNode
  onManageQueries?: () => void
  /** Rendered only for an Advanced Property scope. The caller owns routing and search preservation. */
  renderPropertyLink?: (property: { id: string; label: string }) => ReactNode
  /** When the active tracking was published. Absent where the page names no change date. */
  trackingChangedAt?: string
  /** The next scheduled sweep's calendar date, already formatted. Absent when none is scheduled. */
  nextSweepDate?: string
  /** True while the previous selection's report stays on screen until this one loads. */
  reportIsPlaceholder?: boolean
}

// Clean URLs request all classes until normalization records the class shown.
function selectedToolbarClass(population: VisibilityReportPopulation, selection: VisibilitySelectionState) {
  return selection.queryClass === 'all' ? population.queryClass : selection.queryClass
}

function TrendHeading({ label, selected }: { label: string; selected: boolean }) {
  return selected ? <>Visibility trend<span className="sr-only"> · {label}</span></> : label
}

/**
 * Query type, run state, active filter tokens and the inline Filters panel.
 * Presentation only: every value comes from the URL selection or the report.
 */
export function VisibilityResultsToolbar({ report, selection, onSelectionChange, scopePicker, onManageQueries, renderPropertyLink, trackingChangedAt, nextSweepDate, reportIsPlaceholder = false }: VisibilityResultsToolbarProps) {
  const [open, setOpen] = useState(false)
  const filtersButton = useRef<HTMLButtonElement>(null)
  const controlId = useId()
  const panelId = `${controlId}-filters`
  const { filterOptions, selection: served } = report
  const measurement = served.measurement
  const population = selectedReportPopulation(report, selection.queryKey, selection.answer)
  const queryClass = selectedToolbarClass(population, selection)
  const tokens = visibilityFilterTokens(selection, report)
  const propertyKey = selection.measurementScope === 'property' ? selection.measurementScopeKey : undefined
  const propertyLink = propertyKey
    ? renderPropertyLink?.({
      id: propertyKey,
      label: selectedScopeOption(report.scopeOptions, selection)?.label ?? propertyKey,
    })
    : null
  const provider = selection.provider ?? ''
  const model = selection.model ?? ''
  const location = selection.location ?? ''
  const runId = selection.measurementRunId ?? ''
  const marketKey = selection.marketKey ?? ''
  const markets = report.scopeOptions.filter(option => option.kind === 'market')
  // Only the default latest view says tracking changed since the displayed sweep. A chosen
  // sweep, revision or end date is history the viewer asked for, not numbers awaiting a sweep.
  // A placeholder report was read for the previous selection, so it cannot speak for this one.
  const trackingChanged = !reportIsPlaceholder && measurement.awaitingSweep && measurement.measuredRevision !== null && !served.run.explicit
    && selection.measurementRunId === undefined && selection.revision === undefined && selection.to === undefined
  const focusFilters = () => filtersButton.current?.focus()
  const filterSelect = (label: string, key: string, value: string, choices: VisibilityFilterChoice[], help?: string) => <div className="min-w-0">
    <div className="mb-1 flex items-center gap-1"><label htmlFor={`${controlId}-${key}`} className="text-label-14-strong text-heading">{label}</label>{help ? <InfoTooltip text={help} /> : null}</div>
    <select id={`${controlId}-${key}`} className={REPORT_CONTROL} value={value} onChange={event => onSelectionChange({ [key]: event.target.value || undefined, measurementQueryKey: undefined })}>{choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select>
  </div>
  const dateInput = (label: string, key: 'measurementFrom' | 'measurementTo', value: string | undefined, time: string) => <div className="min-w-0">
    <label htmlFor={`${controlId}-${key}`} className="mb-1 block text-label-14-strong text-heading">{label}</label>
    <input id={`${controlId}-${key}`} type="date" className={REPORT_CONTROL} value={value?.slice(0, 10) ?? ''} onChange={event => onSelectionChange({ [key]: event.target.value ? `${event.target.value}${time}` : undefined })} />
  </div>
  return <div className="visibility-filter-container">
    <div className="visibility-results-toolbar gap-2 border-b-0 py-1">
      <div className="report-toolbar-scopes flex min-w-0 flex-wrap items-center gap-2">
        {scopePicker}
        {served.mode === 'advanced' && selection.measurementScope !== 'market' && (markets.length > 0 || marketKey) ? (
          <label className="report-market-control relative inline-flex min-w-0 items-center">
            <MapPin size={15} className="pointer-events-none absolute left-3 text-secondary" aria-hidden="true" />
            <select aria-label="Market" className={`${TOOLBAR_SELECT} w-full appearance-none pl-8 pr-8`} value={marketKey}
              onChange={event => onSelectionChange({ measurementMarketKey: event.target.value || undefined })}>
              <option value="">All markets</option>
              {withSelectedChoice(markets.map(option => ({ value: option.id, label: option.label })), marketKey, marketKey).map(option =>
                <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <ChevronDown size={14} className="pointer-events-none absolute right-2.5 text-secondary" aria-hidden="true" />
          </label>
        ) : null}
        <div className="report-toolbar-class flex min-w-0 items-center">
          <SegmentedRadioGroup
            className="min-h-9 max-w-full"
            label={VISIBILITY_TOOLBAR_COPY.queryType}
            options={[
              { value: 'non-brand', label: 'Non-brand' },
              { value: 'branded', label: 'Branded' },
              { value: 'unknown', label: 'Unclassified' },
            ]}
            value={queryClass}
            onChange={value => {
              if (value !== queryClass) onSelectionChange({ queryClass: value, measurementQueryKey: undefined })
            }}
          />
        </div>
      </div>
      <div className="report-toolbar-filters flex min-w-0 flex-wrap items-center gap-2">
        {reportIsPlaceholder ? <span role="status" className="text-label-13 text-secondary">Updating results…</span> : <div className="flex items-center gap-1 text-label-13 text-secondary">
          {measurement.state === 'measured'
            ? <><span className="sr-only">Complete</span>{served.run.explicit || selection.to || selection.revision !== undefined ? 'Saved check' : <>Latest<span className="sr-only"> check</span></>}</>
            : <ToneBadge tone="neutral">{measurement.state === 'partial' ? 'Partial' : 'Not measured'}</ToneBadge>}
          {measurement.completedAt && <> · <time dateTime={measurement.completedAt}>{formatObservedInstantLabel(observedInstant(measurement.completedAt))}</time></>}
        </div>}
        <Button ref={filtersButton} type="button" variant="outline" className="pointer-coarse:min-h-11" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(value => !value)}><SlidersHorizontal aria-hidden="true" size={15} />{VISIBILITY_TOOLBAR_COPY.filters(tokens.length)}</Button>
        {propertyLink}
        {onManageQueries ? <Button type="button" variant="ghost" className="px-2 pointer-coarse:min-h-11" onClick={onManageQueries}>{VISIBILITY_TOOLBAR_COPY.manageQueries}</Button> : null}
      </div>
    </div>
    {tokens.length > 0 && <div className="flex flex-wrap items-center gap-2 pt-2">
      {tokens.map(token => <Button key={token.key} type="button" variant="outline" className="visibility-filter-token pointer-coarse:min-h-11 rounded-md text-button-14" aria-label={VISIBILITY_TOOLBAR_COPY.removeFilter(token.label)} onClick={() => { onSelectionChange(token.patch); focusFilters() }}>
        <span className="min-w-0 truncate">{token.label}</span><X size={16} className="shrink-0" aria-hidden="true" />
      </Button>)}
    </div>}
    <div id={panelId} role="group" aria-label={VISIBILITY_TOOLBAR_COPY.panel} hidden={!open} className="border-b border-default" onKeyDown={event => {
      if (event.key !== 'Escape') return
      // An open help tooltip takes the first Escape; the next one closes the panel.
      if (event.target instanceof HTMLElement && event.target.getAttribute('aria-expanded') === 'true') return
      setOpen(false)
      focusFilters()
    }}>
      <div className="visibility-report-filters">
        {filterSelect('Answer engine', 'measurementProvider', provider, withSelectedChoice([{ value: '', label: 'All engines' }, ...filterOptions.providers.map(value => ({ value, label: providerDisplayName(value) }))], provider, providerDisplayName(provider)))}
        {filterSelect('Requested search location', 'measurementLocation', location, withSelectedChoice([{ value: '', label: 'All requested locations' }, ...filterOptions.locations.flatMap(option => option.kind === 'exact' ? [{ value: option.value, label: option.value }] : option.kind === 'none' ? [{ value: 'none', label: VISIBILITY_TOOLBAR_COPY.noLocation }] : [])], location, location === 'none' ? VISIBILITY_TOOLBAR_COPY.noLocation : location))}
        {filterSelect('AI model', 'measurementModel', model, withSelectedChoice([{ value: '', label: 'All models' }, ...Array.from(new Set(filterOptions.models.filter(option => !selection.provider || option.provider === selection.provider).map(option => option.model))).map(value => ({ value, label: value.includes('/') ? formatModelName(value) : value }))], model, model.includes('/') ? formatModelName(model) : model), 'Filter by the AI model recorded with each answer. This does not change the model used by future checks.')}
        {dateInput('Start date (UTC)', 'measurementFrom', selection.from, 'T00:00:00.000Z')}
        {dateInput('End date (UTC)', 'measurementTo', selection.to, 'T23:59:59.999Z')}
        {filterSelect('Results from', 'measurementRunId', runId, withSelectedChoice([{ value: '', label: 'Latest saved check' }, ...[...population.trend].reverse().map(point => ({ value: point.runId, label: formatSweepInstant(point.createdAt) }))], runId, 'Selected check'), 'Choose a saved AI Visibility check to view its results. No new check starts.')}
      </div>
      <div className="flex justify-end pb-3">
        <Button type="button" variant="ghost" className="pointer-coarse:min-h-11" disabled={tokens.length === 0} onClick={() => { onSelectionChange({ ...CLEARED_VISIBILITY_FILTERS }); focusFilters() }}>{VISIBILITY_TOOLBAR_COPY.clearFilters}</Button>
      </div>
    </div>
    {/* Below the results header, which keeps to the displayed run and its date (DESIGN.md). */}
    {trackingChanged ? <p role="status" className="border-b border-default py-3 text-copy-14 text-secondary">{VISIBILITY_TOOLBAR_COPY.trackingChanged(
      trackingChangedAt ? formatObservedInstantMonthDay(observedInstant(trackingChangedAt)) : null,
      measurement.completedAt ? formatObservedInstantMonthDay(observedInstant(measurement.completedAt)) : null,
      nextSweepDate ?? null,
    )}</p> : null}
  </div>
}

function reportContext(
  report: VisibilityReportResponse,
  population: VisibilityReportPopulation,
  answer?: VisibilityAnswerSelection,
  answeredAt?: string,
) {
  const { selection } = report
  const provider = answer?.provider ?? selection.provider
  const model = answer ? answer.model : selection.model
  const location = answer ? answer.location : selection.location.kind === 'exact' ? selection.location.value : selection.location.kind === 'none' ? null : undefined
  const checkAt = displayedSweepAt(selection, population)
  const checkDate = checkAt && formatObservedInstantLabel(observedInstant(checkAt))
  const answerDate = answeredAt && formatObservedInstantLabel(observedInstant(answeredAt))
  return [
    reportScopeLabel(selection.scope),
    selection.scope.kind !== 'market' && (selection.market?.label ?? (report.scopeOptions.some(option => option.kind === 'market') ? 'All markets' : undefined)),
    provider ? providerDisplayName(provider) : 'All engines',
    model ? model !== openRouterRouteModel(provider ?? '') && model : answer ? 'Model not recorded' : 'All models',
    location === null ? VISIBILITY_TOOLBAR_COPY.noLocation : location && VISIBILITY_TOOLBAR_COPY.location(location),
    // The article always names its answer date. Only add a separate check
    // date if the two fall on different days in the viewer's timezone.
    checkDate && checkDate !== answerDate && (answerDate ? `Checked ${checkDate}` : checkDate),
  ].filter(Boolean).join(' · ')
}

function ReportPeriod({ selection, onSelectionChange }: {
  selection: VisibilityReportResponse['selection']
  onSelectionChange: VisibilityReportViewProps['onSelectionChange']
}) {
  const { from, to } = selection.time
  const period = !from && !to ? 'all' : !to && WINDOW_OPTIONS.find(option =>
    windowCutoff(option.value)?.slice(0, 10) === from?.slice(0, 10))?.value
  const value = selection.run.explicit ? 'pinned' : period || 'custom'
  return <label className="relative inline-flex min-w-0 items-center">
    <CalendarDays className="pointer-events-none absolute left-3 text-secondary" size={14} aria-hidden="true" />
    <select className="visibility-trend-select appearance-none pl-9 pr-8" value={value} aria-label="Report period" title="Up to 100 checks in this period. Choosing a period clears a pinned check."
      onChange={event => onSelectionChange({
        measurementFrom: windowCutoff(event.target.value) ?? undefined,
        measurementTo: undefined,
        measurementRunId: undefined,
      })}>
      {value === 'pinned' && <option value="pinned" disabled>Selected check</option>}
      {value === 'custom' && <option value="custom" disabled>Custom dates</option>}
      {WINDOW_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{value === 'all' ? 'Latest 100 checks' : label}</option>)}
    </select>
    <ChevronDown className="pointer-events-none absolute right-2.5 text-secondary" size={14} aria-hidden="true" />
  </label>
}

/** Presentation only: every displayed count, rate and population comes from the report. */
export function VisibilityReportView({ resultsOnly = false, movedQueries, revisionPinned = false, competitors, competitorHistory, projectLabel, toolbarClass, projectName, projectId, report, sentimentReady = true, isRefreshing = false, retainingEvidencePage = false, onSelectionChange, queryPaging, onSearch, search = '', queryKey, answerSelection, evidenceReport, isEvidenceLoading = false, evidenceError, onRetryEvidence, answerPaging }: VisibilityReportViewProps) {
  const showSentiment = useSentimentConfigured() && sentimentReady
  const reportElement = useRef<HTMLElement>(null)
  const focusedQueryKey = useRef<string | undefined>(undefined)
  const answerTrigger = useRef<{ row: VisibilityReportQueryRow; element: HTMLButtonElement } | null>(null)
  const selectedPopulation = selectedReportPopulation(report, queryKey, answerSelection, evidenceReport)
  const answerReport = evidenceReport ?? report
  const matchingPopulations = answerReport.populations.filter(population => [...population.queries.items, ...population.evidence.items].some(row => row.queryKey === queryKey))
  const answerClasses = answerSelection ? [answerSelection.queryClass] : (matchingPopulations.length ? matchingPopulations : isEvidenceLoading ? [] : [selectedPopulation]).map(population => population.queryClass)
  const answerFocusKey = queryKey ? JSON.stringify([answerSelection ?? queryKey, answerClasses]) : undefined
  useEffect(() => {
    if (!answerFocusKey) {
      if (!isRefreshing) focusedQueryKey.current = undefined
      return
    }
    if (focusedQueryKey.current === answerFocusKey) return
    const answers = reportElement.current?.querySelectorAll<HTMLElement>(`[aria-label="${VISIBILITY_ANSWERS_LABEL}"]`)
    if (!answers?.length) return
    for (const answer of answers) {
      const results = answer.closest<HTMLDetailsElement>('details[data-query-results]')
      if (results) results.open = true
    }
    const reader = answers[0]!
    reader.focus({ preventScroll: true })
    const bounds = reader.getBoundingClientRect()
    if ((bounds.top < 72 || bounds.top > window.innerHeight / 2) && typeof reader.scrollIntoView === 'function') {
      reader.scrollIntoView({ block: 'start' })
    }
    focusedQueryKey.current = answerFocusKey
  }, [answerFocusKey, isRefreshing])
  const { selection } = report
  const scopeLabel = reportScopeLabel(selection.scope)
  const inspectCheck = (runId: string) => {
    if (runId !== selection.run.id) {
      onSelectionChange({ measurementRunId: runId })
      return
    }
    const results = reportElement.current?.querySelector<HTMLDetailsElement>('details[data-query-results]')
    if (results) {
      results.open = true
      results.querySelector('summary')?.focus()
      results.scrollIntoView?.({ block: 'start' })
    }
  }
  const targetLabels = new Map(report.scopeOptions.filter(scope => scope.kind === 'property').map(scope => [scope.id, scope.label]))
  const answerPage = (population: VisibilityReportPopulation) => {
    // A bookmarked answer can stay pinned to an earlier check while the overview advances.
    const matchesRun = !answerSelection || (
      (answerSelection.runId === null || answerSelection.runId === answerReport.selection.run.id)
      && (answerSelection.revision === null || answerSelection.revision === answerReport.selection.revision)
    )
    const saved = queryKey && matchesRun ? answerReport.populations.find(value => value.queryClass === population.queryClass) : undefined
    const evidence = saved?.evidence
    const items = evidence?.items.filter(answer => answer.queryKey === queryKey && (!answerSelection || (
      answer.provider === answerSelection.provider && answer.model === answerSelection.model
      && answer.location === answerSelection.location && (answerSelection.runId === null || answer.runId === answerSelection.runId)
    ))) ?? []
    const answeredAt = answerSelection && items.length === 1 && !isEvidenceLoading && !evidenceError ? items[0]!.createdAt : undefined
    return {
      context: saved ? reportContext(answerReport, saved, answerSelection, answeredAt) : undefined,
      singleSelection: answeredAt !== undefined,
      items,
      nextCursor: evidence?.nextCursor,
      total: evidence?.total ?? 0,
    }
  }
  const closeAnswers = () => {
    focusedQueryKey.current = undefined
    const trigger = answerTrigger.current
    const matches = trigger !== null && trigger.row.queryKey === queryKey && (!answerSelection || (
      trigger.row.provider === answerSelection.provider && trigger.row.model === answerSelection.model
      && trigger.row.location === answerSelection.location
    ))
    if (matches && trigger.element.isConnected) trigger.element.focus()
    else reportElement.current?.querySelector<HTMLElement>(`details[data-query-results="${selectedPopulation.queryClass}"] > summary`)?.focus()
    onSelectionChange({ measurementQueryKey: undefined, measurementAnswer: undefined })
  }
  const historical = revisionPinned || selection.run.explicit || Boolean(selection.time.to)
  return <section ref={reportElement} className="visibility-report" aria-label="AI visibility results">
    {selection.provenance.kind === 'legacy-simple' && selection.queryClass !== 'unknown' && selection.queryClass !== 'all' ? <div className="flex flex-wrap items-center justify-between gap-3 border-b border-default py-3 text-label-14 text-secondary"><p>These saved results aren't separated by query type.</p><Button variant="outline" onClick={() => onSelectionChange({ queryClass: 'all', measurementQueryKey: undefined })}>View all saved results</Button></div> : null}
    {[selectedPopulation].map(population => {
      const queryGroups = groupVisibilityQueryRows(population.queries.items, selection.scope.kind === 'property' && !selection.market && population.queryClass === 'non-brand' ? new Map(report.scopeOptions.filter(option => option.kind === 'market').map(option => [option.id, option.label])) : undefined)
      const answers = answerPage(population)
      const selected = answerSelection?.queryClass === population.queryClass
        && answerSelection.runId === selection.run.id && answerSelection.revision === selection.revision ? answerSelection : undefined
      const { singleSelection } = answers
      const answerCaption = <p className="mt-1 text-copy-13 text-secondary [overflow-wrap:anywhere]">{[REPORT_CLASS_LABEL[population.queryClass], answers.context].filter(Boolean).join(' · ')}</p>
      const answerQuestion = answers.items.at(0)?.query ?? population.queries.items.find(row => row.queryKey === queryKey)?.query
      const aggregateScope = selection.mode === 'advanced' && selection.scope.kind !== 'property'
      const classNoun = REPORT_CLASS_NOUN[population.queryClass]
      const comparisonCaption = reportComparisonCaption(population.comparison, displayedSweepAt(selection, population))
      const historyHelp = population.trend.length === 0 && (population.summary.mentionCoverage.rate !== null || population.summary.citationCoverage.rate !== null)
        ? 'No trend history is available for this selection.'
        : population.trend.length === 1 ? 'This view has one measurement point. A trend needs at least two comparable points.' : REPORT_CHANGE_COPY.explanation
      const queryResults = (
      <details open className="visibility-disclosure" data-query-results={population.queryClass} aria-label={`${REPORT_CLASS_LABEL[population.queryClass]} query results`}>
        <summary className="visibility-disclosure-summary"><span className="visibility-disclosure-label">Query results</span><span className="visibility-disclosure-meta">{population.summary.queryCount} {population.summary.queryCount === 1 ? 'query' : 'queries'}<span className="sr-only"> · </span><span className="sr-only">{population.queries.total} {population.queries.total === 1 ? 'result' : 'results'} · {scopeLabel}</span></span></summary>
        <div className="visibility-disclosure-panel">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          {movedQueries ? <CountTabs label="Filter queries" menuOnPhone className="mr-auto" value={movedQueries.shown} onChange={movedQueries.onShow}
            tabs={[{ key: 'all', label: 'All', count: population.summary.queryCount }, { key: 'lost', label: 'Lost', count: movedQueries.lost }, { key: 'gained', label: 'Gained', count: movedQueries.gained }]} /> : null}
          {onSearch ? <DataTableSearch label={`Search ${REPORT_CLASS_LABEL[population.queryClass]}`} placeholder="Search queries" className={movedQueries ? 'max-sm:w-auto max-sm:flex-1' : 'mr-auto min-w-0 max-w-sm flex-1 max-sm:w-auto'} value={search} onChange={onSearch} /> : null}<InfoTooltip text={selection.mode === 'advanced' ? 'Each tracked query is grouped once on this page. Its engine rows retain the recorded model, location, property scope, and answer counts. Mentioned and Cited count answers matching any assigned property, not the percentage of properties found.' : 'Each tracked query is grouped once on this page. Its engine rows retain the recorded model, location, and answer counts. Mentioned counts answers naming your brand. Cited counts answers linking to your site.'} /></div>
        <div className="measurement-reader">
        <div className="min-w-0">
        <div className="overflow-x-auto">
          <table className="evidence-table measurement-responsive-table measurement-results-table" aria-label={`${REPORT_CLASS_LABEL[population.queryClass]} engine results`}>
            <thead><tr><th scope="col">Answer engine</th><th scope="col">Mentioned</th><th scope="col">Cited</th>{showSentiment && <th scope="col">Sentiment</th>}<th scope="col"><span className="sr-only">Evidence</span></th></tr></thead>
            {queryGroups.map((group, index) => <QueryResultGroup key={group.queryKey} selected={selected} sentimentReady={showSentiment} group={group} queryClass={population.queryClass} marketHeading={group.marketLabel !== queryGroups[index - 1]?.marketLabel ? group.marketLabel : undefined} advanced={selection.mode === 'advanced'} targetLabels={targetLabels} movedSince={movedQueries?.since} onViewAnswers={(row, trigger) => { answerTrigger.current = { row, element: trigger }; onSelectionChange({ measurementQueryKey: row.queryKey, measurementAnswer: JSON.stringify({ queryKey: row.queryKey, queryClass: population.queryClass, provider: row.provider, model: row.model, location: row.location, runId: selection.run.id, revision: selection.revision } satisfies VisibilityAnswerSelection) }) }} />)}
          </table>
        </div>
        {population.queries.items.length === 0 ? <p className="py-4 text-copy-14 text-secondary">{!search.trim() && movedQueries && movedQueries.shown !== 'all' ? `No query ${movedQueries.shown} an answer since ${formatSweepDay(movedQueries.since)}.` : 'No measured queries match this selection.'}</p> : null}
        <ReportPager collection="queries" paging={queryPaging} total={population.queries.total} visible={population.queries.items.length} nextCursor={population.queries.nextCursor} loading={isRefreshing}
          summary={population.queries.items.length > 0 ? `${queryGroups.length} ${queryGroups.length === 1 ? 'query' : 'queries'} · ${population.queries.items.length} ${population.queries.items.length === 1 ? 'engine result' : 'engine results'} shown of ${population.queries.total} results` : null} />
        </div>
      {queryKey && answerClasses.includes(population.queryClass) ? <section tabIndex={-1} className="measurement-answer-pane" aria-label={VISIBILITY_ANSWERS_LABEL} aria-busy={isEvidenceLoading}
        onKeyDown={event => {
          if (event.key === 'Escape' && !event.defaultPrevented) {
            event.stopPropagation()
            closeAnswers()
          }
        }}>
        <div className="measurement-answer-title">
          <h3 className="min-w-0 flex-1 text-heading-16 text-heading wrap-anywhere">{answerQuestion ?? 'Saved answers'}</h3>
          <Button variant="ghost" size="icon" className="size-8 pointer-coarse:min-h-11" aria-label={VISIBILITY_CLOSE_ANSWERS_LABEL} title={VISIBILITY_CLOSE_ANSWERS_LABEL} onClick={closeAnswers}><X size={16} aria-hidden="true" /></Button>
        </div>
        {!singleSelection && answerCaption}
        {isEvidenceLoading ? <p role="status" className="py-4 text-copy-14 text-secondary">Loading saved answers…</p> : evidenceError ? <div role="alert" className="py-4 text-label-14 text-secondary"><p>Saved answers unavailable: {evidenceError}</p>{onRetryEvidence ? <Button variant="outline" onClick={onRetryEvidence}>Retry answers</Button> : null}</div> : <>
        {answers.items.map(answer => <article key={answer.answerId} className="border-b border-default pb-4 last:border-0">
          {singleSelection && answerCaption}
          {singleSelection && <p className="mt-1 text-copy-13 text-secondary">Answered <time dateTime={answer.createdAt}>{formatObservedInstantLabel(observedInstant(answer.createdAt))}</time></p>}
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
            {!singleSelection && <>
            <strong className="text-label-14 text-heading">{providerDisplayName(answer.provider)}</strong>
            {answer.model && answer.model !== openRouterRouteModel(answer.provider) ? <span className="text-label-13 text-secondary" title={answer.model}>{openRouterRouteModel(answer.provider) ? formatModelName(answer.model) : answer.model}</span> : null}
            <span className="text-label-13 text-secondary">{answer.location === null ? VISIBILITY_TOOLBAR_COPY.noLocation : VISIBILITY_TOOLBAR_COPY.location(answer.location)}</span>
            <span className="text-label-13 text-secondary">{formatObservedInstantLabel(observedInstant(answer.createdAt))}</span>
            </>}
            <ToneBadge tone="neutral">{answer.mentioned === null ? answer.mentionUnavailableReason === 'identity-ambiguous' ? VISIBILITY_DISPLAY_COPY.ambiguous : 'Mention not checked' : answer.mentioned ? 'Mentioned' : 'Not mentioned'}</ToneBadge>
            <ToneBadge tone="neutral">{answer.cited === null ? answer.citationUnavailableReason === 'citation-not-measured' ? CITATION_NOT_MEASURED.label : 'Citation not checked' : answer.cited ? 'Cited' : 'Not cited'}</ToneBadge>
          </div>
          <div className="mt-4"><AnswerMarkdown headingLevel={4} copyable={Boolean(answer.answerText?.trim())}>{answer.answerText ?? 'Answer text unavailable.'}</AnswerMarkdown></div>
          {answer.sources.length > 0 ? <details className="mt-2" data-answer-sources>
            <summary className="min-h-11 cursor-pointer py-3 text-label-14 text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400">{ANSWER_SOURCES_LABEL} ({answer.sources.length})</summary>
            <ul className="space-y-2 pb-3">{answer.sources.map(source => <li key={source} className="min-w-0"><SourceLink url={source} /></li>)}</ul>
          </details> : null}
        </article>)}
        {answers.items.length === 0 ? <p className="py-4 text-copy-14 text-secondary">{answers.nextCursor ? 'No matching answers on this page. Continue to the next answers.' : 'No matching saved answers on this page.'}</p> : null}
        <ReportPager collection="answers" paging={answerPaging} total={answers.total} visible={answers.items.length} nextCursor={answers.nextCursor} />
        </>}
      </section> : null}
        </div>
        </div>
      </details>
      )
      if (resultsOnly) return <Fragment key={population.queryClass}>{queryResults}</Fragment>
      const renderPopulation = (comparison: ReactNode, showsEngines: boolean) => (
        <section key={population.queryClass} aria-label={REPORT_CLASS_LABEL[population.queryClass]} className="pt-1">
      <ReportFrame className="visibility-frame" comparison={comparison}>
        <div className="report-period-row visibility-panel-heading">
          <div>
            <div className="flex items-center gap-1"><h2 className="text-heading-16 text-heading"><TrendHeading label={REPORT_CLASS_LABEL[population.queryClass]} selected={population.queryClass === toolbarClass} /></h2><InfoTooltip text={population.queryClass === 'non-brand' ? 'Queries that do not name the measured identity. Geography alone is not a brand.' : population.queryClass === 'branded' ? 'Queries that name the measured identity.' : 'These queries were not labeled as branded or non-brand when measured. Their saved results remain available here, separate from branded and non-brand rates.'} /></div>
            <div className="report-headline-caption"><span className="tabular-nums text-copy-13">{reportHeadlineCaption(population.summary, comparisonCaption)}</span><InfoTooltip text={historyHelp} /></div>
            {selection.market && selection.scope.kind !== 'market' && population.summary.queryCount === 0 && <div className="flex flex-wrap items-center gap-2 text-copy-13 text-secondary">
              No measured {classNoun} for {scopeLabel} in {selection.market.label}.
              <Button type="button" variant="ghost" size="sm" onClick={() => onSelectionChange({ measurementMarketKey: undefined })}>Show all markets</Button>
            </div>}
          </div>
          <ReportPeriod selection={selection} onSelectionChange={onSelectionChange} />
        </div>
        <dl className="report-headline" data-columns={aggregateScope ? 3 : 2} aria-label={`${REPORT_CLASS_LABEL[population.queryClass]} headline results`}>
          <ReportHeadlineCell label="Mentioned answers" help={selection.mode === 'advanced' ? REPORT_HEADLINE_HELP.advancedMention : REPORT_HEADLINE_HELP.simpleMention} value={population.summary.mentionCoverage} signal="mentioned" unit="answers" classNoun={classNoun} change={reportChangeLine(population.comparison, 'mentionCoverage')} />
          <ReportHeadlineCell label="Cited answers" help={selection.mode === 'advanced' ? REPORT_HEADLINE_HELP.advancedCitation : REPORT_HEADLINE_HELP.simpleCitation} value={population.summary.citationCoverage} signal="cited" unit="answers" classNoun={classNoun} change={reportChangeLine(population.comparison, 'citationCoverage')} />
          {aggregateScope ? <ReportHeadlineCell label="Properties mentioned" help={REPORT_HEADLINE_HELP.propertyReach} value={population.summary.propertyReach} signal="mentioned" unit="properties" classNoun={classNoun} change={reportChangeLine(population.comparison, 'propertyReach')} /> : null}
        </dl>
        <ReportTrend projectName={projectName} projectId={projectId} selection={selection} population={population} selectedRunId={selection.run.id} onInspect={inspectCheck} />
      </ReportFrame>
      {aggregateScope && (population.breakdown.groups.length > 0 || population.breakdown.properties.length > 0) ? <ReportScopeBreakdown projectName={projectName} selection={selection} key={`${selection.scope.kind}:${selection.scope.id}`} population={population} scopeOptions={report.scopeOptions} onSelectionChange={onSelectionChange} /> : null}
      <div className="my-6 empty:hidden">{sentimentReady && <SentimentHeadlines queryClass={population.queryClass} contextLabel={reportContext(report, population)} manage />}</div>
      {selection.mode === 'advanced' ? <details className="visibility-disclosure" aria-label={`${REPORT_CLASS_LABEL[population.queryClass]} property outcomes`}><summary className="visibility-disclosure-summary"><span className="visibility-disclosure-label">Property outcomes</span><span className="visibility-disclosure-meta">{population.summary.outcomes.total} {population.summary.outcomes.total === 1 ? 'property' : 'properties'}</span></summary><div className="visibility-disclosure-panel flex flex-wrap items-start justify-between gap-3">
        {/* The explanation sits here, not in the summary: a button inside a summary toggles the disclosure and joins its accessible name. */}
        <div className="space-y-3">
          <div className="flex flex-wrap gap-x-8 gap-y-3">{([['bothSignals', 'mentioned and cited'], ['mentionedOnly', 'mentioned only'], ['citedOnly', 'cited only'], ['neither', 'neither signal'], ['notMeasured', 'not measured']] as const).map(([key, label]) => <div key={key}><strong className="block tabular-nums text-heading">{population.summary.outcomes[key]}</strong><span className="text-label-14 text-secondary">{label}</span></div>)}</div>
          {population.summary.notMeasuredUnchecked ? <p className="text-copy-14 text-secondary">{UNCHECKED_SOURCES_COPY.outcomes(population.summary.notMeasuredUnchecked)}</p> : null}
          {population.summary.notMeasuredNoSources ? <p className="text-copy-14 text-secondary">{UNCHECKED_SOURCES_COPY.outcomesNoSources(population.summary.notMeasuredNoSources)}</p> : null}
        </div>
        <InfoTooltip text={REPORT_OUTCOMES_HELP} />
      </div></details> : null}
      {queryResults}
      {competitorHistory}
      <section id={competitorHistory ? undefined : 'competitor-comparison'} tabIndex={-1} className="mt-6 scroll-mt-24" aria-label={`${REPORT_CLASS_LABEL[population.queryClass]} competitors`}>
        {!competitorHistory && <div className="flex items-center pb-4"><h3 className="text-heading-20 text-heading">Competitors</h3><span className="visibility-disclosure-meta">{population.competitorAvailability.state === 'unavailable' ? 'Not available' : `${population.competitors.length} measured`}</span></div>}
        <LatestCheckBreakdown population={population} projectLabel={selection.scope.kind === 'property' ? selection.scope.label : projectLabel || projectName || 'You'}
          scopeLabel={!competitorHistory || selection.scope.kind !== 'project' ? scopeLabel : undefined} advanced={selection.mode === 'advanced'}
          hideEngines={showsEngines} names={competitors} checkedAt={selection.measurement.completedAt} partial={selection.measurement.state === 'partial'} historical={historical} />
        {population.observedCompetitors.length > 0 ? <details className="mt-4 text-label-14"><summary className="min-h-11 cursor-pointer py-3 text-heading">Other names in answers</summary><ul className="divide-y divide-default">{population.observedCompetitors.map(row => <li key={row.name} className="flex items-center justify-between gap-4 py-3"><span>{row.name}</span><span className="tabular-nums text-secondary">{row.answerCount} {row.answerCount === 1 ? 'answer' : 'answers'}</span></li>)}</ul><p className="py-2 text-secondary">Observed names, not additions to your tracked competitors.</p></details> : null}
      </section>
        </section>
      )
      return projectName && selection.mode === 'advanced' && population.breakdown.providers?.length
        ? <AdvancedComparison historical={historical} key={population.queryClass} projectName={projectName} selection={selection} population={population} refreshing={isRefreshing && !retainingEvidencePage}>{renderPopulation}</AdvancedComparison>
        : renderPopulation(null, false)
    })}
  </section>
}

type BreakdownProps = Pick<VisibilityReportViewProps, 'projectName' | 'onSelectionChange'> & {
  population: VisibilityReportPopulation
  selection: VisibilityReportResponse['selection']
  scopeOptions: VisibilityReportResponse['scopeOptions']
  /** The query list with its saved answers, shown on a tab of its own. */
  queries?: ReactNode
  /** Opens on that tab, for a link to one query or to the lost ones. */
  queriesOpen?: boolean
}

function BreakdownValues({ row }: { row: VisibilityReportPopulation['breakdown']['groups'][number] | VisibilityReportPopulation['summary'] }) {
  return <>
    <td data-label="Queries" className="tabular-nums text-secondary">{row.queryCount}</td>
    <td data-label="Mentioned"><ReportRate compact value={row.mentionCoverage} signal="mentioned" /></td>
    <td data-label="Cited"><ReportRate compact value={row.citationCoverage} signal="cited" /></td>
  </>
}

// A market can overlap several groups. Only a report for that exact market can
// supply these rates. Mount at most five reads, only while Markets is selected.
function MarketValues({ projectName, selection, queryClass, marketKey }: {
  projectName: string
  selection: BreakdownProps['selection']
  queryClass: VisibilityReportPopulation['queryClass']
  marketKey: string
}) {
  const { scope, location, measurement } = selection
  const { data, isPending, isError } = useQuery({
    ...getApiV1ProjectsByNameVisibilityReportOptions({
      client: heyClient, path: { name: projectName },
      query: {
        mode: selection.mode, scope: scope.kind, scopeKey: scope.kind === 'project' ? undefined : scope.id,
        marketKey, queryClass, revision: measurement.measuredRevision ?? undefined, runId: selection.run.id ?? undefined,
        provider: selection.provider ?? undefined, model: selection.model ?? undefined,
        location: location.kind === 'all' ? undefined : location.kind === 'none' ? 'none' : location.value,
        from: selection.time.from ?? undefined, to: selection.time.to ?? undefined, limit: 1,
      },
    }),
    staleTime: STATIC_VISIBILITY_STALE_MS,
    retry: false,
  })
  const actual = data?.selection
  const summary = actual && !isError && actual.market?.id === marketKey && actual.run.id === selection.run.id
    && actual.measurement.measuredRevision === measurement.measuredRevision && actual.queryClass === queryClass
    && actual.scope.kind === scope.kind && actual.scope.id === scope.id && actual.availability.state === 'available'
    ? data.populations.find(item => item.queryClass === queryClass)?.summary : undefined
  return summary ? <BreakdownValues row={summary} /> : <td colSpan={3} className="text-secondary">{isPending ? 'Loading…' : 'Unavailable for this check'}</td>
}

type BreakdownTab = 'groups' | 'properties' | 'markets' | 'queries'
const BREAKDOWN_TAB_LABELS: Record<BreakdownTab, string> = { groups: 'Groups', properties: 'Properties', markets: 'Markets', queries: 'Queries' }
type BreakdownSortKey = 'label' | 'queries' | 'mentioned' | 'cited'
type BreakdownRow = VisibilityReportPopulation['breakdown']['groups'][number]

/** Strongest first. An unmeasured rate comes last either way, and equal rows keep the server's order, by name. */
function compareBreakdownRows({ key, dir }: TableSort<BreakdownSortKey>) {
  const other = compareNullsLast<BreakdownRow>(row => (key === 'mentioned' ? row.citationCoverage : row.mentionCoverage).rate, 'desc')
  const byValue = compareNullsLast<BreakdownRow>(row => key === 'queries' ? row.queryCount : (key === 'cited' ? row.citationCoverage : row.mentionCoverage).rate, dir)
  return (a: BreakdownRow, b: BreakdownRow) => key === 'label'
    ? (dir === 'asc' ? 1 : -1) * a.label.localeCompare(b.label, undefined, { numeric: true })
    : byValue(a, b) || other(a, b)
}

function ReportScopeBreakdown({ population, selection, projectName, scopeOptions, onSelectionChange, queries, queriesOpen = false }: BreakdownProps) {
  const { scope } = selection
  const marketKey = selection.market?.id ?? (scope.kind === 'market' ? scope.id : undefined)
  const markets = !marketKey && selection.run.id && projectName
    ? scopeOptions.filter(option => option.kind === 'market' && (!scope.marketKeys?.length || scope.marketKeys.includes(option.id)))
    : []
  const groupOptions = new Map(scopeOptions.filter(option => option.kind === 'group').map(option => [option.id, option]))
  const hasHierarchy = [...groupOptions.values()].some(option => option.parentGroupIds?.length)
  const groups = population.breakdown.groups.filter(group => {
    const parents = groupOptions.get(group.id)?.parentGroupIds ?? []
    if (scope.kind === 'project') return parents.length === 0
    if (scope.kind === 'group' && hasHierarchy) return parents.includes(scope.id)
    return true
  })
  // One property has nothing to break down but its queries.
  const queriesOnly = scope.kind === 'property' || (groups.length === 0 && population.breakdown.properties.length === 0)
  const [tab, setTab] = useState<BreakdownTab>(() => queries && (queriesOpen || queriesOnly) ? 'queries' : scope.kind === 'project' && groups.length > 0 ? 'groups' : 'properties')
  useEffect(() => { if (queriesOpen) setTab('queries') }, [queriesOpen])
  const heading = useRef<HTMLHeadingElement>(null)
  // The links to the lost and gained queries open their tab, even after another one was picked.
  const [jumps, setJumps] = useState(0)
  useEffect(() => {
    const showQueries = () => {
      setTab('queries')
      setJumps(count => count + 1)
    }
    window.addEventListener(QUERIES_TAB_JUMP_EVENT, showQueries)
    return () => window.removeEventListener(QUERIES_TAB_JUMP_EVENT, showQueries)
  }, [])
  // Once the tab is drawn: before that the page can be too short to scroll that far.
  useEffect(() => {
    if (jumps === 0) return
    heading.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
    heading.current?.focus({ preventScroll: true })
  }, [jumps])
  const showsQueries = Boolean(queries) && (tab === 'queries' || queriesOnly)
  const kind = tab === 'queries' || (tab === 'markets' && !markets.length) ? 'properties' : tab
  const [sort, setSort] = useState<TableSort<BreakdownSortKey>>({ key: 'mentioned', dir: 'desc' })
  // A market reads its own rates once its page is open, so markets keep their order by name.
  const rows: ReadonlyArray<BreakdownRow | typeof markets[number]> = kind === 'markets' ? markets
    : [...kind === 'groups' ? groups : population.breakdown.properties].sort(compareBreakdownRows(sort))
  const table = useClientTable({ rows, getSearchText: row => row.label, pageSize: kind === 'markets' ? 5 : undefined })
  const sortBy = (key: BreakdownSortKey) => {
    setSort(current => nextSort(current, key, key === 'label' ? 'asc' : 'desc'))
    table.setPage(1)
  }
  const nameHeading = kind === 'groups' ? 'Group' : kind === 'markets' ? 'Market' : 'Property'
  const tabs = (['groups', 'properties', 'markets', 'queries'] as const)
    .filter(value => (value !== 'markets' || markets.length > 0) && (value !== 'queries' || Boolean(queries)))
  return <section className="report-breakdown" aria-label="Scope breakdown">
    <div className="flex flex-wrap items-center gap-3">
      <h2 ref={heading} tabIndex={-1} className="mr-auto scroll-mt-24 text-heading-18 text-primary outline-none">{queriesOnly && queries ? 'Queries' : 'Breakdown'}</h2>
      {queriesOnly && queries ? null : <SegmentedRadioGroup label="Break down by" value={showsQueries ? 'queries' : kind}
        options={tabs.map(value => ({ value, label: BREAKDOWN_TAB_LABELS[value] }))}
        onChange={value => { setTab(value); table.setQuery(''); table.setPage(1) }} />}
      {!showsQueries && (rows.length > 8 || table.query) && <DataTableSearch label="Search breakdown" placeholder="Search" className="w-full sm:w-52" value={table.query} onChange={table.setQuery} />}
    </div>
    {showsQueries ? <div className="mt-2">{queries}</div> : <><div className="stack-table thirds mt-2 overflow-x-auto">
      <table className="evidence-table table-fixed">
        <thead><tr>
          {kind === 'markets' ? <>
            <th scope="col" className="w-[36%]">{nameHeading}</th>
            <th scope="col" className="w-[18%]">Queries</th><th scope="col">Mentioned</th><th scope="col">Cited</th>
          </> : ([['label', nameHeading, 'w-[36%]'], ['queries', 'Queries', 'w-[18%]'], ['mentioned', 'Mentioned', undefined], ['cited', 'Cited', undefined]] as const).map(([key, label, width]) =>
            <SortableHeader key={key} label={label} className={width} dir={sort.key === key ? sort.dir : null} onClick={() => sortBy(key)} />)}
        </tr></thead>
        <tbody>{table.rows.map(row => {
          // Only a declared child is guaranteed to fit inside the selected
          // group. A peer's rates cover just the properties they share.
          const peer = kind === 'groups' && scope.kind === 'group' && !hasHierarchy && row.id !== scope.id
          const count = kind === 'groups' && !marketKey && !peer ? groupOptions.get(row.id)?.targetCount : undefined
          const action = peer ? marketKey ? 'Switch group' : 'Open full group' : undefined
          return <tr key={`${kind}:${row.id}`} className="relative">
            <td><button type="button" aria-label={action ? `${action} ${row.label}` : row.label} className="report-breakdown-link @max-[760px]:min-h-0"
              onClick={() => onSelectionChange(kind === 'markets' ? { measurementMarketKey: row.id } :
                { measurementScope: kind === 'groups' ? 'group' : 'property', measurementScopeKey: row.id, measurementMarketKey: marketKey })}>
              {kind === 'groups' && <Folder size={16} aria-hidden="true" className="shrink-0 text-secondary" />}
              <span className="wrap-anywhere">{row.label}{(action || count !== undefined) && <span className="mt-1 block text-label-13 text-secondary">{count !== undefined ? propertyCountLabel(count) : action}</span>}</span>
              <ChevronRight size={15} aria-hidden="true" className="absolute right-3 top-1/2 -translate-y-1/2 text-muted @max-[760px]:top-6" />
            </button></td>
            {'queryCount' in row ? <BreakdownValues row={row} /> : projectName && <MarketValues projectName={projectName} selection={selection} queryClass={population.queryClass} marketKey={row.id} />}
          </tr>
        })}</tbody>
      </table>
    </div>
    {table.rows.length === 0 ? <p className="py-3 text-copy-14 text-secondary">No {kind} match this search.</p> : null}
    {table.totalRows > table.pageSize && <DataTablePagination page={table.page} pageSize={table.pageSize} visibleRows={table.rows.length} totalRows={table.totalRows} itemLabel={kind} onPageChange={table.setPage} />}</>}
  </section>
}

interface VisibilityWorkspaceProps {
  /** Only the query list and its saved answers; the caller shows the numbers, chart and breakdown. */
  resultsOnly?: boolean
  movedQueries?: MovedQueries
  /** Names for the competitors in the results. */
  competitors?: readonly NamedCompetitor[]
  competitorHistory?: ReactNode
  projectLabel?: string
  toolbarClass?: VisibilitySelectionState['queryClass']
  projectId?: string
  projectName: string
  selection: VisibilitySelectionState
  /** `replace` corrects the URL in place instead of adding a history entry. */
  onSelectionChange: (patch: Record<string, unknown>, options?: { replace?: boolean }) => void
  fallback?: ReactNode
  showUnmeasuredFallback?: boolean
}

/** An unmeasured Simple project shows the page's existing overview when the page asks for it. */
function usesUnmeasuredFallback(report: VisibilityReportResponse, showUnmeasuredFallback: boolean): boolean {
  return showUnmeasuredFallback && report.selection.mode === 'simple' && report.selection.measurement.state === 'not-measured'
}

export function VisibilityWorkspace({ resultsOnly = false, movedQueries, competitors, competitorHistory, projectLabel, toolbarClass, projectName, projectId, selection, onSelectionChange, fallback, showUnmeasuredFallback = false }: VisibilityWorkspaceProps) {
  const [search, setSearch] = useState('')
  const queryClient = useQueryClient()
  const sharedQuery = visibilityReportFirstPageQuery(selection)
  const change = movedQueries && movedQueries.shown !== 'all' ? movedQueries.shown : undefined
  const reportParams = { ...sharedQuery, search: search.trim() || undefined, change }
  // A link to the lost or gained queries shows all of them, not the ones an earlier search left.
  useEffect(() => {
    const clearSearch = () => setSearch('')
    window.addEventListener(QUERIES_TAB_JUMP_EVENT, clearSearch)
    return () => window.removeEventListener(QUERIES_TAB_JUMP_EVENT, clearSearch)
  }, [])
  const queryPaging = useReportPaging(projectName, reportParams)
  const { cursor } = queryPaging
  const reportQuery = useQuery({
    ...getApiV1ProjectsByNameVisibilityReportOptions({ client: heyClient, path: { name: projectName }, query: { ...reportParams, cursor } }),
    staleTime: DEFAULT_QUERY_STALE_MS,
    retry: false,
    // The parent keys this workspace by every aggregate filter, but opening
    // or closing answers does not replace the summary or query search.
    // Placeholder responses never expose another query's answers below.
    placeholderData: keepPreviousData,
  })
  // Search and cursor requests can return a newer sweep than the toolbar's cached first page.
  // Sentiment follows the visible run at its own revision, even when the report restates an older plan.
  const sentimentRun = !reportQuery.error && reportQuery.data?.selection.availability.state === 'available' ? reportQuery.data.selection.run.id : null
  const sentimentScope = useSentimentScope()
  // Inside the report page, the page already resolved a check. Until this list has its own, keep that one.
  const sentimentReady = useSentimentResolvedSource(sentimentRun ?? (resultsOnly ? sentimentScope?.selection.runId : null), null)
  const evidenceQueryParams = {
    ...sharedQuery,
    queryKey: selection.queryKey,
    queryClass: selection.answer?.queryClass ?? selection.queryClass,
    provider: selection.answer?.provider ?? selection.provider,
    model: selection.answer ? selection.answer.model ?? undefined : selection.model,
    location: selection.answer ? selection.answer.location ?? 'none' : selection.location,
    runId: selection.answer?.runId ?? reportQuery.data?.selection.run.id ?? selection.measurementRunId,
    revision: selection.answer?.revision ?? reportQuery.data?.selection.revision ?? selection.revision,
    limit: 50,
  }
  const answerPaging = useReportPaging(projectName, evidenceQueryParams)
  const evidenceQuery = useQuery({
    ...getApiV1ProjectsByNameVisibilityReportOptions({ client: heyClient, path: { name: projectName }, query: {
      ...evidenceQueryParams, cursor: answerPaging.cursor,
    } }),
    enabled: Boolean(selection.queryKey) && Boolean(reportQuery.data) && !reportQuery.isPlaceholderData,
    retry: false,
  })
  useEffect(() => {
    if (selection.queryClass !== 'all' || !reportQuery.data || reportQuery.isPlaceholderData || reportQuery.isFetching || reportQuery.isError
      || reportQuery.data.selection.availability.state === 'unsupported' || reportQuery.data.populations.length === 0) return
    // Older links carry only a query key. Wait for its evidence when it is
    // outside the aggregate page, including across a failed request and retry.
    if (selection.queryKey && !selection.answer && !matchingReportPopulation(reportQuery.data, selection.queryKey) && !evidenceQuery.data) return
    const population = selectedReportPopulation(reportQuery.data, selection.queryKey, selection.answer, evidenceQuery.data)
    if (!cursor && !search && !change) {
      // The server's all-class response contains the exact independently paged
      // population. Keep its timestamp so normalization neither repeats the
      // read nor makes old evidence fresh. A changed scope/search still fetches.
      const { queryKey } = getApiV1ProjectsByNameVisibilityReportOptions({ client: heyClient, path: { name: projectName }, query: visibilityReportFirstPageQuery({ ...selection, queryClass: population.queryClass }) })
      queryClient.setQueryData(queryKey, {
        ...reportQuery.data,
        selection: { ...reportQuery.data.selection, queryClass: population.queryClass },
        populations: [population],
      }, { updatedAt: reportQuery.dataUpdatedAt })
    }
    // Normalization corrects a clean URL in place; there is nothing to go Back to.
    onSelectionChange({
      queryClass: population.queryClass,
      ...(selection.queryKey ? { measurementQueryKey: selection.queryKey, measurementAnswer: selection.answer ? JSON.stringify(selection.answer) : undefined } : {}),
    }, { replace: true })
  }, [selection.queryClass, selection.queryKey, selection.answer, reportQuery.data, reportQuery.dataUpdatedAt, reportQuery.isPlaceholderData, reportQuery.isFetching, reportQuery.isError, evidenceQuery.data, onSelectionChange, queryClient, projectName, cursor, search, change])
  if (reportQuery.data?.selection.availability.state === 'unsupported') return <>{fallback}{competitorHistory}</>
  if (reportQuery.data && usesUnmeasuredFallback(reportQuery.data, showUnmeasuredFallback)) return <>{fallback}{competitorHistory}</>
  if (reportQuery.error) {
    // Recovery follows the server's typed details, never the message text.
    const retired = parseVisibilityReportScopeErrorDetails(apiErrorDetails(reportQuery.error))
    const retiredMarket = retired?.reason === VisibilityReportScopeErrorReasons['retired-market']
    return <><section className="page-section-divider" role="alert"><h2>AI visibility unavailable</h2>
      <p className="my-3 text-copy-14 text-secondary">{retiredMarket ? VISIBILITY_SCOPE_RECOVERY_COPY.retiredMarket : retired ? VISIBILITY_SCOPE_RECOVERY_COPY.retiredScope : extractErrorMessage(reportQuery.error)}</p>
      {retiredMarket ? <Button variant="outline" onClick={() => onSelectionChange({ measurementMarketKey: undefined })}>{VISIBILITY_SCOPE_RECOVERY_COPY.showAllMarkets}</Button>
        : retired ? <Button variant="outline" onClick={() => onSelectionChange({ measurementScope: 'project', measurementScopeKey: undefined })}>{VISIBILITY_SCOPE_RECOVERY_COPY.showWholeSite}</Button>
          : <Button variant="outline" onClick={() => queryPaging.retry(reportQuery.refetch)}>Retry</Button>}
    </section>{competitorHistory}</>
  }
  // As tall as the screen, so a link to the list can already scroll to its place while the list loads.
  if (!reportQuery.data && resultsOnly) return <p role="status" className="min-h-screen py-4 text-copy-14 text-secondary">Loading queries…</p>
  if (!reportQuery.data) return <><section className="mt-4 pt-1" role="status" aria-label="Loading AI visibility">
    <ReportFrame comparison={<ComparisonPlaceholder silent />}>
      <div aria-hidden="true" className="flex h-96 flex-col gap-6 motion-safe:animate-pulse">
        <div className="h-5 w-1/3 rounded bg-surface-inset" />
        <div className="h-16 w-2/3 rounded-md bg-surface-inset" />
        <div className="flex-1 rounded-md bg-surface-inset" />
      </div>
    </ReportFrame>
  </section>{competitorHistory}</>
  return <div aria-busy={reportQuery.isFetching}><VisibilityReportView
    resultsOnly={resultsOnly}
    movedQueries={movedQueries}
    competitors={competitors}
    competitorHistory={competitorHistory}
    projectLabel={projectLabel}
    toolbarClass={toolbarClass}
    projectName={projectName}
    projectId={projectId}
    report={reportQuery.data}
    revisionPinned={selection.revision !== undefined}
    sentimentReady={sentimentReady}
    isRefreshing={reportQuery.isFetching}
    // Only search and pagination retain the same report. A new aggregate
    // selection remounts this workspace, so its old comparison cannot leak.
    retainingEvidencePage={reportQuery.isPlaceholderData}
    queryKey={selection.queryKey}
    answerSelection={selection.answer}
    evidenceReport={evidenceQuery.data}
    isEvidenceLoading={evidenceQuery.isFetching || (Boolean(selection.queryKey) && evidenceQuery.isPending)}
    evidenceError={evidenceQuery.error ? extractErrorMessage(evidenceQuery.error) : undefined}
    onRetryEvidence={() => answerPaging.retry(evidenceQuery.refetch)}
    answerPaging={answerPaging}
    search={search}
    onSearch={setSearch}
    queryPaging={queryPaging}
    onSelectionChange={onSelectionChange}
  /></div>
}

/**
 * The Advanced overview: the results toolbar above the results workspace. The
 * workspace is keyed by the whole selection except the open answer, so a filter
 * change remounts it onto its skeleton. The toolbar reads the same first page
 * through an unkeyed observer that keeps the previous report while the next one
 * loads, so it stays mounted, with its focus and open panel, across the reload.
 */
export function VisibilityOverview({ competitors, competitorHistory, competitorsLink, namesLink, hasPageTitle, projectLabel, projectName, projectId, selection, onSelectionChange, scopePicker, onManageQueries, renderPropertyLink, trackingChangedAt, nextSweepDate, fallback, showUnmeasuredFallback = false }: VisibilityWorkspaceProps & Pick<VisibilityResultsToolbarProps, 'scopePicker' | 'onManageQueries' | 'renderPropertyLink' | 'trackingChangedAt' | 'nextSweepDate'> & Pick<V8AiVisibilitySectionProps, 'competitorsLink' | 'namesLink' | 'hasPageTitle'>) {
  const firstPage = useVisibilityReportFirstPage(projectName, selection, { enabled: true })
  // Absent before the first report, on error (the workspace alert owns
  // recovery), and wherever the page's fallback replaces the report.
  const report = firstPage.error ? undefined : firstPage.data
  if (!isEmbed() && (!report || (report.selection.availability.state === 'available' && !usesUnmeasuredFallback(report, showUnmeasuredFallback)))) {
    return (
      <V8AiVisibilitySection
        mode="advanced"
        projectName={projectName}
        projectLabel={projectLabel}
        selection={selection}
        onSelectionChange={onSelectionChange}
        scopePicker={scopePicker}
        renderPropertyLink={renderPropertyLink}
        competitors={competitors}
        competitorsLink={competitorsLink}
        namesLink={namesLink}
        hasPageTitle={hasPageTitle}
        fallback={fallback}
        showUnmeasuredFallback={showUnmeasuredFallback}
      />
    )
  }
  const showsReport = Boolean(report && report.selection.availability.state === 'available' && !usesUnmeasuredFallback(report, showUnmeasuredFallback))
  return <>
    {showsReport
      ? <VisibilityResultsToolbar scopePicker={scopePicker} report={report!} selection={selection} onSelectionChange={onSelectionChange} onManageQueries={onManageQueries} renderPropertyLink={renderPropertyLink} trackingChangedAt={trackingChangedAt} nextSweepDate={nextSweepDate} reportIsPlaceholder={firstPage.isPlaceholderData} />
      : scopePicker}
    {/* The report's Sentiment block carries Manage sentiment; without a report view it lives here. */}
    {!showsReport && (report || firstPage.error) ? <div className="mb-3 flex justify-end"><SentimentControls /></div> : null}
    <VisibilityWorkspace
      competitors={competitors}
      competitorHistory={competitorHistory}
      projectLabel={projectLabel}
      toolbarClass={showsReport && report
        ? selectedToolbarClass(selectedReportPopulation(report, selection.queryKey, selection.answer), selection)
        : undefined}
      projectId={projectId}
      key={`${projectName}:${JSON.stringify({ ...selection, queryKey: undefined, answer: undefined })}`}
      projectName={projectName}
      selection={selection}
      onSelectionChange={onSelectionChange}
      fallback={fallback}
      showUnmeasuredFallback={showUnmeasuredFallback}
    />
  </>
}

type V8ChartMetricKey = 'mentioned' | 'cited' | 'mentionShare'
type V8PeriodPreset = '30d' | '90d'
type V8RailTab = 'brands' | 'engines'

const V8_RAIL_VISIBLE_COUNT = 6

const V8_CLASS_OPTIONS: readonly SegmentedRadioOption<'non-brand' | 'branded'>[] = [
  { value: 'non-brand', label: 'Non-brand' },
  { value: 'branded', label: 'Branded' },
]

const V8_RAIL_OPTIONS: readonly SegmentedRadioOption<V8RailTab>[] = [
  { value: 'brands', label: 'Brands' },
  { value: 'engines', label: 'AI engines' },
]

function v8ProviderMarkId(provider: string): string {
  return provider === ProviderNames.cdpChatgpt ? 'browser-connection' : `provider-${provider}`
}

function v8CapitalizeFirst(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return text
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
}

function v8CalendarDaysAgo(days: number): string {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

interface V8CollapsedCheck {
  runId: string
  createdAt: string
  time: number
  dayYmd: string
  answerCount: number
  queryCount: number
  mentionCoverage: VisibilityReportRate
  citationCoverage: VisibilityReportRate
  continuityState: VisibilityReportTrendPoint['continuity']['state']
  setupReason: string | null
}

function v8ContinuityShortReason(state: VisibilityReportTrendPoint['continuity']['state']): string | null {
  switch (state) {
    case 'definition-changed': return 'New queries'
    case 'model-changed': return 'New engine or model'
    case 'legacy-unknown': return 'Older setup'
    case 'first':
    case 'comparable':
      return null
  }
}

/** One plotted point for each day's checks. It keeps the marker of a setup change among them, new queries first: they leave nothing to compare. */
function collapseChecksByDay(points: readonly VisibilityReportTrendPoint[]): V8CollapsedCheck[] {
  const sorted = [...points]
    .filter(point => Number.isFinite(Date.parse(point.createdAt)))
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))

  return onePerDay(sorted).map(({ last: point, others }) => {
    const states = [...others, point].map(check => check.continuity.state)
    const state = states.find(value => value === 'definition-changed')
      ?? states.filter(value => v8ContinuityShortReason(value) !== null).at(-1) ?? states[0]!
    return {
      runId: point.runId,
      createdAt: point.createdAt,
      time: Date.parse(point.createdAt),
      dayYmd: viewerIsoDay(point.createdAt),
      answerCount: point.answerCount,
      queryCount: point.queryCount,
      mentionCoverage: point.mentionCoverage,
      citationCoverage: point.citationCoverage,
      continuityState: state,
      setupReason: v8ContinuityShortReason(state),
    }
  })
}

/** A check that stopped partway, or that an engine failed in, has answers and no rates. */
function hasNoRates(check: V8CollapsedCheck): boolean {
  return check.mentionCoverage.rate === null && check.citationCoverage.rate === null
}

/**
 * What the change leaves out, for the line that dates it. Queries that came or went and engines
 * with answers in only one check are named. When over one answer in ten is still missing from one
 * of the checks, the line counts the answers both have instead: that covers everything left out.
 */
function comparedOn(tally: EvidenceTallyResult, check: V8CollapsedCheck, before: V8CollapsedCheck | undefined): string {
  const engines = tally.uncomparedProviders
  const queries = tally.matchedQueries < Math.max(check.queryCount, before?.queryCount ?? 0)
    ? `, on the ${tally.matchedQueries} ${tally.matchedQueries === 1 ? 'query' : 'queries'} asked both times` : ''
  // The tally only knows the places the newest check asked. With the same queries and engines, each
  // check's own count also has the answers from a place the other did not ask.
  const comparable = queries === '' && engines.length === 0
    ? Math.max(tally.comparableAnswers, check.answerCount, before?.answerCount ?? 0) : tally.comparableAnswers
  if (tally.matchedAnswers < 0.9 * comparable) {
    return `, on the ${tally.matchedAnswers} ${tally.matchedAnswers === 1 ? 'answer' : 'answers'} both checks have`
  }
  if (engines.length === 0) return queries
  return `${queries}, without ${engines.length > 2 ? `${engines.length} AI engines` : engines.map(provider => providerDisplayName(provider)).join(' and ')}`
}

function v8BuildFractionDelta(
  prevNum: number | null,
  prevDenom: number | null,
  currNum: number | null,
  currDenom: number | null,
  basis: string,
): TrendCardChange | undefined {
  if (prevNum === null || prevDenom === null || currNum === null || currDenom === null || prevDenom <= 0 || currDenom <= 0) {
    return undefined
  }
  const diff = (currNum / currDenom) - (prevNum / prevDenom)
  const { direction, magnitude } = formatPointDelta(diff, RatioUnits.fraction)
  if (direction === 'none') {
    return { kind: 'delta', amount: '0 pts', direction: 'flat', tone: 'neutral', basis }
  }
  return {
    kind: 'delta',
    amount: `${magnitude} pts`,
    direction,
    tone: direction === 'up' ? 'better' : 'worse',
    basis,
  }
}

interface V8ChartRow {
  runId: string
  time: number
  createdAt: string
  dayYmd: string
  dateLabel: string
  you: number | null
  youNum: number | null
  youDenom: number | null
  /** The other of Mentioned and Cited, drawn beside the picked one. */
  other: number | null
  otherNum: number | null
  otherDenom: number | null
  rival: number | null
  rivalNum: number | null
  rivalDenom: number | null
  setupReason: string | null
  notesForCheck: { id: string; occurredOn: string; body: string }[]
}

/** Mentioned and Cited share one scale, so they can stand on one chart. Share of voice counts something else. */
type V8PairedMetricKey = Exclude<V8ChartMetricKey, 'mentionShare'>
const V8_METRIC_WORDS: Record<V8PairedMetricKey, string> = { mentioned: 'Mentioned', cited: 'Cited' }
const V8_METRIC_COLORS: Record<V8PairedMetricKey, string> = { mentioned: 'var(--you)', cited: 'var(--cited)' }

/** The picked line's value at each check. It is drawn over every line, and keeps off the ones near it. */
function V8PointLabels({ rows, unit, color, otherShown }: {
  rows: readonly V8ChartRow[]
  unit: RatioUnit
  color: string
  otherShown: boolean
}) {
  const scaleX = useXAxisScale()
  const scaleY = useYAxisScale()
  const bottom = scaleY?.(0)
  if (!scaleX || !scaleY || bottom === undefined) return null
  const pixels = (key: 'you' | 'other' | 'rival') => rows.flatMap((row) => {
    const value = row[key]
    const x = scaleX(row.time)
    const y = value === null ? undefined : scaleY(value)
    return value === null || x === undefined || y === undefined ? [] : [{ runId: row.runId, value, x, y }]
  })
  const own = pixels('you')
  const others = [...(otherShown ? [pixels('other')] : []), pixels('rival')]
  return (
    <g>
      {own.map((point) => {
        const isNewest = point.runId === rows.at(-1)?.runId
        const text = formatPercent(point.value, unit).replace(/\.0%$/, '%')
        return (
          <text
            key={point.runId}
            x={point.x}
            y={placeChartLabel({ point, width: text.length * 7 + 4, own, others, plot: { top: 0, bottom } })}
            textAnchor="middle"
            fontSize={12}
            fontWeight={isNewest ? 600 : 400}
            fill={color}
            style={{ paintOrder: 'stroke', stroke: 'var(--ds-background-100)', strokeWidth: 4, strokeLinejoin: 'round' }}
          >
            {text}
          </text>
        )
      })}
    </g>
  )
}

function V8VisibilityTooltip({
  active,
  payload,
  youLabel,
  rivalLabel,
  pickedRival,
  metric,
  otherMetric,
}: {
  active?: boolean
  payload?: ReadonlyArray<{ payload?: V8ChartRow }>
  youLabel: string
  rivalLabel: string | null
  pickedRival: string | null
  metric: V8ChartMetricKey
  /** The second line on the chart, when it is shown. */
  otherMetric: V8PairedMetricKey | null
}) {
  if (!active || !payload?.length) return null
  const row = payload[0]?.payload
  if (!row) return null
  const unit = metric === 'mentionShare' ? RatioUnits.percent : RatioUnits.fraction
  const baseWord = metric === 'mentionShare' ? 'brand mentions' : 'answers'
  const formatVal = (val: number | null) => {
    if (val === null) return metric === 'mentionShare' ? 'None' : 'Not measured'
    return formatPercent(val, unit)
  }

  return (
    <div className={v8TooltipClassName}>
      <p className="mb-2 text-copy-14 font-medium text-primary">
        {formatSweepInstant(row.createdAt)}
      </p>
      <div className="space-y-1.5 text-copy-14">
        <div className="flex items-center justify-between gap-4">
          <span className="flex min-w-0 items-center gap-2 text-secondary">
            <span className={cn('inline-block size-2 shrink-0 rounded-full', metric === 'cited' ? 'bg-(--cited)' : 'bg-(--you)')} aria-hidden="true" />
            <span className="truncate">{otherMetric && metric !== 'mentionShare' ? V8_METRIC_WORDS[metric] : youLabel}</span>
          </span>
          <span className="shrink-0 whitespace-nowrap font-medium tabular-nums text-primary">
            {formatVal(row.you)}
            {row.youNum !== null && row.youDenom !== null && row.youDenom > 0 ? (
              <span className="ml-1.5 font-normal text-secondary">
                · {row.youNum.toLocaleString('en-US')} of {row.youDenom.toLocaleString('en-US')} {baseWord}
              </span>
            ) : null}
          </span>
        </div>

        {otherMetric ? (
          <div className="flex items-center justify-between gap-4">
            <span className="flex min-w-0 items-center gap-2 text-secondary">
              <span className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: V8_METRIC_COLORS[otherMetric] }} aria-hidden="true" />
              <span className="truncate">{V8_METRIC_WORDS[otherMetric]}</span>
            </span>
            <span className="shrink-0 whitespace-nowrap font-medium tabular-nums text-primary">
              {formatVal(row.other)}
              {row.otherNum !== null && row.otherDenom !== null && row.otherDenom > 0 ? (
                <span className="ml-1.5 font-normal text-secondary">
                  · {row.otherNum.toLocaleString('en-US')} of {row.otherDenom.toLocaleString('en-US')} {baseWord}
                </span>
              ) : null}
            </span>
          </div>
        ) : null}

        {pickedRival && rivalLabel ? (
          <div className="flex items-center justify-between gap-4">
            <span className="flex min-w-0 items-center gap-2 text-secondary">
              <span className="inline-block size-2 shrink-0 rounded-full bg-(--rival)" aria-hidden="true" />
              <span className="truncate">{rivalLabel}</span>
            </span>
            <span className="shrink-0 whitespace-nowrap font-medium tabular-nums text-primary">
              {formatVal(row.rival)}
              {row.rivalNum !== null && row.rivalDenom !== null && row.rivalDenom > 0 ? (
                <span className="ml-1.5 font-normal text-secondary">
                  · {row.rivalNum.toLocaleString('en-US')} of {row.rivalDenom.toLocaleString('en-US')}
                </span>
              ) : null}
            </span>
          </div>
        ) : null}

        {row.setupReason ? (
          <p className="border-t border-(--line-row) pt-1.5 text-copy-13 text-secondary">
            {row.setupReason}
          </p>
        ) : null}

        {row.notesForCheck.length > 0 ? (
          <div className="space-y-1 border-t border-(--line-row) pt-1.5 text-copy-13 text-secondary">
            {row.notesForCheck.map(note => (
              <p key={note.id} className="wrap-anywhere">
                {formatNoteHoverTitle(note)}
              </p>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}

interface V8AiVisibilitySectionProps {
  mode: 'simple' | 'advanced'
  projectName: string
  projectLabel?: string
  domain?: string
  latestCheckAt?: string | null
  locations?: readonly { label: string }[]
  evidence?: readonly CitationInsightVm[]
  queryClass?: VisibilitySelectionState['queryClass']
  onQueryClassChange?: (value: VisibilitySelectionState['queryClass']) => void
  availableQueryClasses?: readonly VisibilitySelectionState['queryClass'][]
  queryClassSplit?: boolean
  /** The tracked competitors, by the names every page gives them. An Advanced report lists its own scope's. */
  competitors?: readonly NamedCompetitor[]
  analyticsRevision?: string
  selection?: VisibilitySelectionState
  onSelectionChange?: (patch: Record<string, unknown>, options?: { replace?: boolean }) => void
  scopePicker?: ReactNode
  renderPropertyLink?: (property: { id: string; label: string }) => ReactNode
  /** Simple: the engine and place the page picked, shared with its query list. Empty means all. */
  provider?: string
  onProviderChange?: (provider: string) => void
  location?: string
  onLocationChange?: (location: string) => void
  /** Opens the Competitors page from the brands list. */
  competitorsLink?: ReactNode
  /** Advanced: opens the setup at the Properties' names. */
  namesLink?: ReactNode
  /** The page already prints this section's name, so it is not repeated. */
  hasPageTitle?: boolean
  fallback?: ReactNode
  showUnmeasuredFallback?: boolean
}

/** Properties without a name that counts: what that leaves out of the page, and the way to change it. */
function UnconfirmedNames({ count, isProperty, link }: { count: number; isProperty: boolean; link: ReactNode }) {
  const noName = isProperty ? 'This Property has no name'
    : count === 1 ? 'Mentioned leaves out one Property. It has no name'
      : `Mentioned leaves out ${count.toLocaleString('en-US')} Properties. They have no name`
  return (
    <Notice tone="caution" action={link}>
      <p>{noName} that counts as a mention yet: a name without your brand counts only after someone confirms it.</p>
    </Notice>
  )
}

/** Links under the change to the queries it comes from. They open the query list on those queries. */
function MovedQueryLinks({ lost, gained, onPick }: { lost: number; gained: number; onPick: (tab: 'lost' | 'gained') => void }) {
  const link = (tab: 'lost' | 'gained', text: string) => (
    <button
      type="button"
      onClick={() => onPick(tab)}
      className="underline decoration-dotted decoration-(--line-control) underline-offset-4 transition-colors hover:text-primary hover:decoration-(--rival) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
    >
      {text}
    </button>
  )
  const queries = (count: number) => `${count.toLocaleString('en-US')} ${count === 1 ? 'query' : 'queries'}`
  return (
    <span className="also mt-2.5 block text-copy-14 text-secondary">
      {lost > 0 ? link('lost', `${queries(lost)} lost`) : null}
      {lost > 0 && gained > 0 ? ', ' : null}
      {gained > 0 ? link('gained', lost > 0 ? `${gained.toLocaleString('en-US')} gained` : `${queries(gained)} gained`) : null}
    </span>
  )
}

/** One empty list, so a missing prop does not rebuild the names each render. */
const NO_COMPETITORS: readonly NamedCompetitor[] = []

function V8AiVisibilitySection({
  mode,
  projectName,
  projectLabel,
  domain: domainProp,
  locations: locationsProp,
  evidence: evidenceProp,
  queryClass: controlledClass,
  onQueryClassChange,
  availableQueryClasses,
  queryClassSplit,
  competitors = NO_COMPETITORS,
  analyticsRevision,
  selection,
  onSelectionChange,
  scopePicker,
  renderPropertyLink,
  provider: pickedProvider,
  onProviderChange,
  location: pickedLocation,
  onLocationChange,
  competitorsLink,
  namesLink,
  hasPageTitle = false,
  fallback,
  showUnmeasuredFallback = false,
}: V8AiVisibilitySectionProps) {
  const head = useContext(PageHeadTarget)
  const sentimentScope = useSentimentScope()
  const railHeadingId = useId()
  const chartHeadingId = useId()

  // Controls state (Simple reads/holds local state; Advanced syncs with URL selection when provided)
  const [localClass, setLocalClass] = useState<'non-brand' | 'branded'>('non-brand')
  const [localProvider, setLocalProvider] = useState<string>('')
  const [localModel, setLocalModel] = usePageChoice<string>('measurementModel', '')
  const [localLocation, setLocalLocation] = useState<string>('')
  const { preset: periodPreset, range: customRange, pick: pickPeriod } = usePagePeriod<V8PeriodPreset>('visibilityPeriod', '90d', ['30d', '90d'])

  const [selectedMetric, setSelectedMetric] = usePageChoice<V8ChartMetricKey>('visibilityShow', 'mentioned', ['mentioned', 'cited', 'mentionShare'])
  const [pairShown, setPairShown] = usePageChoice<'shown' | 'hidden'>('visibilityPair', 'shown', ['shown', 'hidden'])
  const [chartLines, setChartLines] = usePageChoice<'you' | 'engines'>('visibilityLines', 'you', ['you', 'engines'])
  const [railTab, setRailTab] = usePageChoice<V8RailTab>('visibilityList', 'brands', ['brands', 'engines'])
  const [shownQueries, showQueries] = usePageChoice<QueryChangeChoice>('visibilityQueries', 'all', QUERY_CHANGES)
  const [pickedRival, setPickedRival] = useState<string | null>(null)
  const [showAllBrands, setShowAllBrands] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)

  const activeProvider = mode === 'advanced' ? (selection?.provider ?? '') : (pickedProvider ?? localProvider)
  const activeModel = mode === 'advanced' ? (selection?.model ?? '') : localModel
  const activeLocation = mode === 'advanced' ? (selection?.location ?? '') : (pickedLocation ?? localLocation)
  const activeMarketKey = mode === 'advanced' ? selection?.marketKey : undefined
  const activeScope = mode === 'advanced' ? (selection?.measurementScope ?? 'project') : 'project'
  const activeScopeKey = mode === 'advanced' ? selection?.measurementScopeKey : undefined

  const rawRequestedClass = mode === 'advanced'
    ? (selection?.queryClass ?? 'non-brand')
    : (controlledClass ?? localClass)
  const activeClass: 'non-brand' | 'branded' | 'unknown' = rawRequestedClass === 'unknown'
    ? 'unknown'
    : rawRequestedClass === 'branded'
      ? 'branded'
      : 'non-brand'

  const effectiveFromIso = customRange
    ? `${customRange.from}T00:00:00.000Z`
    : mode === 'advanced' && selection?.from
      ? selection.from
      : `${v8CalendarDaysAgo(periodPreset === '30d' ? 30 : 90)}T00:00:00.000Z`
  const effectiveToIso = customRange
    ? `${customRange.to}T23:59:59.999Z`
    : mode === 'advanced'
      ? selection?.to
      : undefined
  const isTrailingAtLatest = !customRange && !(mode === 'advanced' && selection?.to) && !(mode === 'advanced' && selection?.measurementRunId)

  // Project metadata (domain, locations, configured engines)
  const projectQuery = useQuery({
    ...getApiV1ProjectsByNameOptions({ client: heyClient, path: { name: projectName } }),
    enabled: Boolean(projectName),
    staleTime: STATIC_VISIBILITY_STALE_MS,
  })
  const project = projectQuery.data ?? null

  // Cached dashboard evidence for Simple matched-answer change & Lost/Gained jumps
  const simpleDashboard = useProjectDashboard(mode === 'simple' && !evidenceProp ? projectName : null, { evidence: true, place: activeLocation || undefined })
  const evidenceRows = evidenceProp ?? simpleDashboard.commandCenter?.visibilityEvidence ?? []

  // Publish Aero context so built-in analyst reads the active filter selection
  usePublishAeroView(projectName, {
    view: 'visibility',
    selection: {
      ...visibilityReportFirstPageQuery({
        measurementScope: activeScope,
        measurementScopeKey: activeScopeKey,
        marketKey: activeMarketKey,
        queryClass: activeClass,
        provider: activeProvider || undefined,
        model: activeModel || undefined,
        location: activeLocation || undefined,
        from: effectiveFromIso,
        to: effectiveToIso,
      }),
      mode,
    },
  })

  // Normalize clean Advanced `all` URLs silently to `non-brand`
  useEffect(() => {
    // A link to one saved answer finds its own class once the answer loads.
    if (mode !== 'advanced' || !onSelectionChange || selection?.queryKey) return
    if (selection?.queryClass === 'all') {
      onSelectionChange({ queryClass: 'non-brand' }, { replace: true })
    }
  }, [mode, onSelectionChange, selection?.queryClass, selection?.queryKey])

  // A check that finishes while the page is open brings a new revision, so every number is read again.
  const atRevision = <Key extends object>([key]: readonly [Key, ...unknown[]]): [Key & { tags?: readonly string[] }] => [
    analyticsRevision === undefined ? key : { ...key, tags: [analyticsRevision] },
  ]

  // Visibility report query for period + newest check
  const reportOptions = getApiV1ProjectsByNameVisibilityReportOptions({
    client: heyClient,
    path: { name: projectName },
    query: {
      mode,
      scope: activeScope,
      scopeKey: activeScope === 'project' ? undefined : activeScopeKey,
      marketKey: activeScope === 'market' ? undefined : activeMarketKey,
      queryClass: activeClass,
      provider: activeProvider || undefined,
      model: activeModel || undefined,
      location: activeLocation || undefined,
      from: effectiveFromIso,
      to: effectiveToIso,
      revision: mode === 'advanced' ? selection?.revision : undefined,
      runId: mode === 'advanced' ? selection?.measurementRunId : undefined,
      limit: 100,
    },
  })
  const reportQuery = useQuery({
    ...reportOptions,
    queryKey: atRevision(reportOptions.queryKey),
    enabled: Boolean(projectName),
    staleTime: DEFAULT_QUERY_STALE_MS,
    placeholderData: keepPreviousData,
    retry: false,
  })
  // Sentiment reads the check on screen. The page resolves it here, because the Queries tab may never open.
  // An answer kept from the filters before it belongs to another selection.
  useSentimentResolvedSource(
    mode === 'advanced' && !reportQuery.isPlaceholderData && !reportQuery.error && reportQuery.data?.selection.availability.state === 'available'
      ? reportQuery.data.selection.run.id
      : null,
    null,
  )

  // Keep unfiltered filter options cached so the Engine & Location menus do not lose choices once filtered
  const filterOptionsQuery = useQuery({
    ...getApiV1ProjectsByNameVisibilityReportOptions({
      client: heyClient,
      path: { name: projectName },
      query: {
        mode,
        scope: activeScope,
        scopeKey: activeScope === 'project' ? undefined : activeScopeKey,
        marketKey: activeScope === 'market' ? undefined : activeMarketKey,
        queryClass: activeClass,
        from: effectiveFromIso,
        to: effectiveToIso,
        limit: 1,
      },
    }),
    enabled: Boolean(projectName) && (Boolean(activeProvider) || Boolean(activeLocation) || Boolean(activeModel)),
    staleTime: DEFAULT_QUERY_STALE_MS,
    retry: false,
  })

  const report = reportQuery.data
  const servedSelection = report?.selection

  // Competitors landscape trend (only for non-brand / branded, never pooled)
  const canQueryCompetitors = activeClass === QueryClasses['non-brand'] || activeClass === QueryClasses.branded
  const landscapeBaseQuery = useMemo(() => ({
    queryClass: activeClass === QueryClasses.branded ? QueryClasses.branded : QueryClasses['non-brand'],
    ...(activeProvider ? { provider: activeProvider } : {}),
    ...(activeProvider && activeModel ? { model: activeModel } : {}),
    ...(activeLocation && activeLocation !== 'none' ? { location: activeLocation } : {}),
    ...(mode === 'advanced'
      ? activeScope === 'market'
        ? { scope: 'all-markets' as const }
        : activeMarketKey
          ? { groupKey: activeMarketKey }
          : activeScope === 'group' && activeScopeKey
            ? { groupKey: activeScopeKey }
            : {}
      : {}),
  }), [activeClass, activeLocation, activeMarketKey, activeModel, activeProvider, activeScope, activeScopeKey, mode])

  const periodCompetitorsOptions = getApiV1ProjectsByNameAnalyticsCompetitorsOptions({
    client: heyClient,
    path: { name: projectName },
    query: {
      ...landscapeBaseQuery,
      ...(customRange
        ? { from: customRange.from, to: customRange.to }
        : { window: periodPreset ?? '90d' }),
    },
  })
  const periodCompetitorsQuery = useQuery({
    ...periodCompetitorsOptions,
    queryKey: atRevision(periodCompetitorsOptions.queryKey),
    enabled: Boolean(projectName) && canQueryCompetitors,
    staleTime: DEFAULT_QUERY_STALE_MS,
  })

  // Team notes on AI Visibility whole-site view (TN-02: hidden on group/property/market sub-scopes)
  const showNotesOnChart = activeScope === 'project' && !activeMarketKey
  const notesFromYmd = effectiveFromIso.slice(0, 10)
  const notesToYmd = effectiveToIso ? effectiveToIso.slice(0, 10) : undefined
  const notesQuery = useProjectNotes(projectName, {
    from: notesFromYmd,
    to: notesToYmd,
    enabled: showNotesOnChart && Boolean(projectName),
  })
  const chartNotes = useMemo(
    () => notesQuery.data?.notes ?? [],
    [notesQuery.data?.notes],
  )

  const handleClassChange = (next: 'non-brand' | 'branded') => {
    setPickedRival(null)
    if (mode === 'advanced') {
      onSelectionChange?.({ queryClass: next, measurementQueryKey: undefined })
    } else if (onQueryClassChange) {
      onQueryClassChange(next)
    } else {
      setLocalClass(next)
    }
  }

  const handleLocationChange = (nextLocation: string) => {
    if (mode === 'advanced') {
      onSelectionChange?.({ measurementLocation: nextLocation || undefined, measurementQueryKey: undefined })
    } else {
      setLocalLocation(nextLocation)
      onLocationChange?.(nextLocation)
    }
  }

  const handleProviderModelChange = (nextProvider: string, nextModel: string) => {
    if (mode === 'advanced') {
      onSelectionChange?.({
        measurementProvider: nextProvider || undefined,
        measurementModel: nextModel || undefined,
        measurementQueryKey: undefined,
      })
    } else {
      setLocalProvider(nextProvider)
      setLocalModel(nextModel)
      onProviderChange?.(nextProvider)
    }
  }

  const population = report
    ? (report.populations.find(p => p.queryClass === activeClass) ?? report.populations[0])
    : undefined

  // One point a day, as on every other chart of checks
  const collapsedChecks = useMemo(
    () => collapseChecksByDay(population?.trend ?? []),
    [population?.trend],
  )

  const newestCheckAt = collapsedChecks.at(-1)?.createdAt
    ?? servedSelection?.measurement.completedAt
    ?? null

  const domainDisplay = domainProp ?? project?.canonicalDomain ?? projectLabel ?? projectName
  const locationsList = useMemo(() => {
    const fromProp = (locationsProp ?? project?.locations ?? []).map(loc => loc.label).filter(Boolean)
    const fromFilter = (filterOptionsQuery.data?.filterOptions ?? report?.filterOptions)?.locations
      .flatMap(loc => (loc.kind === 'exact' ? [loc.value] : [])) ?? []
    return [...new Set([...fromProp, ...fromFilter])]
  }, [filterOptionsQuery.data?.filterOptions, locationsProp, project?.locations, report?.filterOptions])

  const hasMultipleLocations = locationsList.length > 1
  const singlePlaceName = locationsList.length === 1 ? v8CapitalizeFirst(locationsList[0]!) : null

  const headSubtitle = useMemo(() => {
    const parts: string[] = []
    if (singlePlaceName) parts.push(singlePlaceName)
    if (mode === 'advanced' && servedSelection?.scope) {
      if (servedSelection.scope.kind === 'group' || servedSelection.scope.kind === 'market') {
        parts.push(`${servedSelection.scope.label}`)
      }
      if (servedSelection.scope.kind !== 'property' && servedSelection.scope.targetCount > 0) {
        const count = servedSelection.scope.targetCount
        const scopeWord = servedSelection.market?.label ?? 'all markets'
        parts.push(`${count} ${count === 1 ? 'property' : 'properties'} in ${scopeWord}`)
      }
    }
    if (newestCheckAt) {
      parts.push(`${isTrailingAtLatest ? 'Checked' : 'Latest check'} ${formatSweepInstant(newestCheckAt)}`)
    } else if (reportQuery.isSuccess && !reportQuery.isPlaceholderData) {
      // The report only looks inside the period, so nothing in it says there was never a check.
      // An Advanced one also leaves out checks from before its plan was published.
      const chosenDates = customRange || (mode === 'advanced' && (selection?.from || selection?.to))
      parts.push(simpleDashboard.newestCheckAt === null ? 'No completed check yet'
        : `No AI checks ${mode === 'advanced' ? 'with this setup ' : ''}in the ${chosenDates ? 'selected dates' : periodPreset === '30d' ? 'last 30 days' : 'last 90 days'}`)
    }
    return parts.join(' · ')
  }, [customRange, isTrailingAtLatest, mode, newestCheckAt, periodPreset, reportQuery.isPlaceholderData, reportQuery.isSuccess, selection?.from, selection?.to, servedSelection?.market?.label, servedSelection?.scope, simpleDashboard.newestCheckAt, singlePlaceName])

  // Build controls menus
  const locationMenuItems: ActionMenuItem[] = useMemo(() => [
    {
      key: 'all-places',
      label: 'All places',
      selected: activeLocation === '',
      onSelect: () => handleLocationChange(''),
    },
    ...locationsList.map(loc => ({
      key: `loc:${loc}`,
      label: v8CapitalizeFirst(loc),
      selected: activeLocation === loc,
      onSelect: () => handleLocationChange(loc),
    })),
  ], [activeLocation, locationsList])

  const marketOptions = useMemo(
    () => (report?.scopeOptions ?? []).filter(option => option.kind === 'market'),
    [report?.scopeOptions],
  )

  const marketMenuItems: ActionMenuItem[] = useMemo(() => [
    {
      key: 'all-markets',
      label: 'All markets',
      selected: !activeMarketKey,
      onSelect: () => onSelectionChange?.({ measurementMarketKey: undefined, measurementQueryKey: undefined }),
    },
    ...marketOptions.map(option => ({
      key: `market:${option.id}`,
      label: option.label,
      selected: activeMarketKey === option.id,
      onSelect: () => onSelectionChange?.({ measurementMarketKey: option.id, measurementQueryKey: undefined }),
    })),
  ], [activeMarketKey, marketOptions, onSelectionChange])

  const effectiveFilterOptions = filterOptionsQuery.data?.filterOptions ?? report?.filterOptions
  const engineMenuItems: ActionMenuItem[] = useMemo(() => {
    const providerSet = new Set<string>(effectiveFilterOptions?.providers ?? [])
    if (providerSet.size === 0 && project?.providers) {
      for (const p of project.providers) providerSet.add(p)
    }
    const modelsByProvider = new Map<string, Set<string>>()
    for (const item of effectiveFilterOptions?.models ?? []) {
      const set = modelsByProvider.get(item.provider) ?? new Set<string>()
      set.add(item.model)
      modelsByProvider.set(item.provider, set)
    }

    const items: ActionMenuItem[] = [
      {
        key: 'all-engines',
        label: 'All engines',
        selected: !activeProvider,
        onSelect: () => handleProviderModelChange('', ''),
      },
    ]

    for (const prov of [...providerSet].sort((a, b) => providerDisplayName(a).localeCompare(providerDisplayName(b)))) {
      const display = providerDisplayName(prov)
      const models = [...(modelsByProvider.get(prov) ?? [])].sort()
      items.push({
        key: `provider:${prov}`,
        label: display,
        icon: <ConnectionMark id={v8ProviderMarkId(prov)} fallback={Bot} />,
        selected: activeProvider === prov && !activeModel,
        onSelect: () => handleProviderModelChange(prov, ''),
      })
      if (models.length > 1) {
        for (const modelId of models) {
          const modelDisplay = modelId.includes('/') ? formatModelName(modelId) : modelId
          items.push({
            key: `provider:${prov}:model:${modelId}`,
            label: `${display}, ${modelDisplay}`,
            selected: activeProvider === prov && activeModel === modelId,
            onSelect: () => handleProviderModelChange(prov, modelId),
          })
        }
      }
    }
    return items
  }, [activeModel, activeProvider, effectiveFilterOptions?.models, effectiveFilterOptions?.providers, project?.providers])

  const engineTriggerLabel = useMemo(() => {
    if (!activeProvider) return 'All engines'
    const display = providerDisplayName(activeProvider)
    if (!activeModel) return display
    return `${display}, ${activeModel.includes('/') ? formatModelName(activeModel) : activeModel}`
  }, [activeModel, activeProvider])

  const showsClassSwitch = useMemo(() => {
    if (activeClass === 'unknown') return false
    if (queryClassSplit !== undefined) return queryClassSplit
    if (availableQueryClasses) {
      return availableQueryClasses.includes('non-brand') && availableQueryClasses.includes('branded')
    }
    return true
  }, [activeClass, availableQueryClasses, queryClassSplit])

  // Favorable is a branded figure in every view, and its line says so. With no rating yet, the block below says why.
  const brandedSentiment = activeClass !== 'unknown' && sentimentScope?.configured && (sentimentScope.summaries.branded.data?.coverage.judged ?? 0) > 0
    ? sentimentScope.summaries.branded.data
    : undefined

  // Check if Advanced Properties named (propertyReach) applies
  const showPropertyReach = mode === 'advanced' && activeScope !== 'property' && Boolean(population?.summary.propertyReach)

  // Compute matched-answer change from dashboard evidence on Simple (AV-03 / AV-04), up to the newest
  // check on the chart. A chosen period can end at an older one, whose answers are saved only for the
  // queries still tracked: unless that is all of them, the chart's own rates give the change.
  const latestCheckPoint = collapsedChecks.at(-1)
  // While a new selection loads, the numbers on show are still the last one's and the saved answers
  // may already be the new one's. A change between the two would be nobody's, so none is shown.
  const isSettling = reportQuery.isPlaceholderData || simpleDashboard.evidenceLoading
  const prevCheckPoint = isSettling ? undefined : collapsedChecks.at(-2)
  const showsNewestAnswers = evidenceRows.some(row => row.sourceRunId === latestCheckPoint?.runId)
  // An Advanced report counts its lost and gained queries against the sweep before it. Two sweeps on one
  // day are one check on the chart, so they are shown only where both compare with the same one.
  const checkBeforeLatest = collapsedChecks.at(-2)
  const movedQueries = useMemo((): MovedQueries | undefined => {
    const comparison = mode === 'advanced' ? population?.comparison : undefined
    if (comparison?.state !== 'available' || comparison.queriesLost === undefined || comparison.queriesGained === undefined
      || comparison.previousRun.id !== checkBeforeLatest?.runId || report?.selection.run.id !== latestCheckPoint?.runId) return undefined
    return { lost: comparison.queriesLost, gained: comparison.queriesGained, since: comparison.previousRun.createdAt, shown: shownQueries, onShow: showQueries }
  }, [checkBeforeLatest?.runId, latestCheckPoint?.runId, mode, population?.comparison, report?.selection.run.id, showQueries, shownQueries])
  const evidenceTally = useMemo(() => {
    if (mode !== 'simple' || !latestCheckPoint) return null
    const tally = tallyEvidenceQueries(evidenceRows, {
      queryClass: activeClass,
      provider: activeProvider,
      checkAt: latestCheckPoint.createdAt,
    })
    return showsNewestAnswers || (tally.matchedAnswers > 0 && tally.answers === latestCheckPoint.answerCount) ? tally : null
  }, [activeClass, activeProvider, evidenceRows, mode, latestCheckPoint, showsNewestAnswers])

  // Landscape data & competitor lookup by day / runId
  const periodCompetitors = periodCompetitorsQuery.data
  const competitorTrendPoints = useMemo(() => resultsPerDay(periodCompetitors?.trend?.points ?? []), [periodCompetitors])

  // Share of voice and the brands belong to the check on show, in every place it ran. Its point on
  // the trend has them. Where it has none (nobody was named in the period) or leaves brands out
  // (more than 100), that check's runs are read.
  const shareIndex = competitorTrendPoints.findIndex(point => point.createdAt === latestCheckPoint?.createdAt)
  const sharePoint = competitorTrendPoints[shareIndex]
  const prevSharePoint = competitorTrendPoints[shareIndex - 1]
  const sharePointIsWhole = sharePoint !== undefined && sharePoint.brands.length > (periodCompetitors?.pinned.length ?? 0)
  const checkRunIds = !periodCompetitors || !latestCheckPoint?.answerCount || sharePointIsWhole ? null
    : periodCompetitors.latestCheck?.createdAt === latestCheckPoint.createdAt ? periodCompetitors.latestCheck.runIds : [latestCheckPoint.runId]
  const checkCompetitorsOptions = getApiV1ProjectsByNameAnalyticsCompetitorsOptions({
    client: heyClient,
    path: { name: projectName },
    query: { ...landscapeBaseQuery, runId: checkRunIds?.join(',') },
  })
  const checkCompetitorsQuery = useQuery({
    ...checkCompetitorsOptions,
    queryKey: atRevision(checkCompetitorsOptions.queryKey),
    enabled: Boolean(projectName) && canQueryCompetitors && checkRunIds !== null,
    staleTime: DEFAULT_QUERY_STALE_MS,
  })
  const checkRead = checkRunIds === null ? undefined : checkCompetitorsQuery.data
  const checkCompetitors = useMemo(() => sharePointIsWhole
    ? { evidence: sharePoint, you: sharePoint.brands[0], rivals: sharePoint.brands.slice(1) }
    : checkRead && { evidence: checkRead.evidence, you: checkRead.project, rivals: checkRead.pinned }, [checkRead, sharePoint, sharePointIsWhole])
  const failedCompetitorReads = canQueryCompetitors ? [periodCompetitorsQuery, checkCompetitorsQuery].filter(read => read.isError) : []

  // Newest check metrics
  const newestMentionCoverage = latestCheckPoint?.mentionCoverage ?? population?.summary.mentionCoverage
  const newestCitationCoverage = latestCheckPoint?.citationCoverage ?? population?.summary.citationCoverage

  const latestSovRate = checkCompetitors?.you?.shareOfVoice ?? null
  const latestSovCount = checkCompetitors?.you?.mentionCount ?? 0
  const latestSovCredits = checkCompetitors?.evidence.mentionCredits ?? 0
  // Only a read that answered can say that nobody was named.
  const unread = (read: { isPending: boolean }) => read.isPending ? 'Loading…' : 'Could not load'
  const shareTrendUnread = periodCompetitors || !canQueryCompetitors ? null : unread(periodCompetitorsQuery)
  const shareUnread = checkCompetitors || !canQueryCompetitors ? null
    : shareTrendUnread ?? (checkRunIds === null ? 'Not measured' : unread(checkCompetitorsQuery))
  // Without rivals there is nothing to have a share of.
  const noRivals = periodCompetitors?.reason === 'no-competitors' || periodCompetitors?.reason === 'insufficient-observed'

  // Resolve active chart metric (fallback to mentioned if current metric is hidden)
  const chartMetric: V8ChartMetricKey = selectedMetric === 'mentionShare' && activeClass === 'unknown' ? 'mentioned' : selectedMetric

  // Matched-answer comparison for Mentioned & Cited
  const sameModelsForChange = evidenceTally
    ? evidenceTally.changedModelProviders.length === 0
    : Boolean(latestCheckPoint && latestCheckPoint.continuityState !== 'model-changed' && latestCheckPoint.continuityState !== 'legacy-unknown')

  const mentionChangeInfo = useMemo(() => {
    if (collapsedChecks.length < 2 || !prevCheckPoint || !latestCheckPoint) return { change: undefined, meta: undefined }
    const basis = `since ${formatSweepDay(evidenceTally?.previousDate ?? prevCheckPoint.createdAt)}`
    if (evidenceTally && evidenceTally.matchedAnswers > 0 && evidenceTally.mentionMatched.denom > 0) {
      const { prevNum, currNum, denom } = evidenceTally.mentionMatched
      return {
        change: v8BuildFractionDelta(prevNum, denom, currNum, denom, basis),
        meta: {
          kind: 'rate' as const,
          previous: { numerator: prevNum, denominator: denom },
          current: { numerator: currNum, denominator: denom },
          sameModels: sameModelsForChange,
        },
      }
    }
    if (evidenceTally || latestCheckPoint.continuityState === 'definition-changed') {
      return { change: undefined, meta: undefined }
    }
    const prevRate = prevCheckPoint.mentionCoverage
    const currRate = latestCheckPoint.mentionCoverage
    if (prevRate.numerator === null || prevRate.denominator === null || currRate.numerator === null || currRate.denominator === null) {
      return { change: undefined, meta: undefined }
    }
    return {
      change: v8BuildFractionDelta(prevRate.numerator, prevRate.denominator, currRate.numerator, currRate.denominator, basis),
      meta: {
        kind: 'rate' as const,
        previous: { numerator: prevRate.numerator, denominator: prevRate.denominator },
        current: { numerator: currRate.numerator, denominator: currRate.denominator },
        sameModels: sameModelsForChange,
      },
    }
  }, [collapsedChecks.length, evidenceTally, latestCheckPoint, prevCheckPoint, sameModelsForChange])

  const citationChangeInfo = useMemo(() => {
    if (collapsedChecks.length < 2 || !prevCheckPoint || !latestCheckPoint) return { change: undefined, meta: undefined }
    const basis = `since ${formatSweepDay(evidenceTally?.previousDate ?? prevCheckPoint.createdAt)}`
    if (evidenceTally && evidenceTally.matchedAnswers > 0 && evidenceTally.citedMatched.denom > 0) {
      const { prevNum, currNum, denom } = evidenceTally.citedMatched
      return {
        change: v8BuildFractionDelta(prevNum, denom, currNum, denom, basis),
        meta: {
          kind: 'rate' as const,
          previous: { numerator: prevNum, denominator: denom },
          current: { numerator: currNum, denominator: denom },
          sameModels: sameModelsForChange,
        },
      }
    }
    if (evidenceTally || latestCheckPoint.continuityState === 'definition-changed') {
      return { change: undefined, meta: undefined }
    }
    const prevRate = prevCheckPoint.citationCoverage
    const currRate = latestCheckPoint.citationCoverage
    if (prevRate.numerator === null || prevRate.denominator === null || currRate.numerator === null || currRate.denominator === null) {
      return { change: undefined, meta: undefined }
    }
    return {
      change: v8BuildFractionDelta(prevRate.numerator, prevRate.denominator, currRate.numerator, currRate.denominator, basis),
      meta: {
        kind: 'rate' as const,
        previous: { numerator: prevRate.numerator, denominator: prevRate.denominator },
        current: { numerator: currRate.numerator, denominator: currRate.denominator },
        sameModels: sameModelsForChange,
      },
    }
  }, [collapsedChecks.length, evidenceTally, latestCheckPoint, prevCheckPoint, sameModelsForChange])

  const sovChangeInfo = useMemo(() => {
    const current = sharePoint?.brands[0]
    const previous = prevSharePoint?.brands[0]
    // A new selection's competitors can be read before its report, which the numbers still wait for.
    if (isSettling || !current || !previous || !sharePoint.comparableToPrevious || sharePoint.mentionCredits <= 0 || prevSharePoint.mentionCredits <= 0) {
      return { change: undefined, meta: undefined }
    }
    return {
      change: v8BuildFractionDelta(
        previous.mentionCount,
        prevSharePoint.mentionCredits,
        current.mentionCount,
        sharePoint.mentionCredits,
        `since ${formatSweepDay(prevSharePoint.createdAt)}`,
      ),
      meta: {
        kind: 'rate' as const,
        previous: { numerator: previous.mentionCount, denominator: prevSharePoint.mentionCredits },
        current: { numerator: current.mentionCount, denominator: sharePoint.mentionCredits },
        sameModels: sameModelsForChange,
      },
    }
  }, [isSettling, prevSharePoint, sameModelsForChange, sharePoint])

  const plottedChecks = chartMetric === 'mentionShare' ? competitorTrendPoints.length : collapsedChecks.length
  const hasChartData = plottedChecks >= 2
  // The server looks for an earlier check before the period too, so a short period never calls its one check the first.
  const isFirstCheck = population?.comparison?.state === 'unavailable' && population.comparison.reason === 'no-previous-run'
  // A period that ends in the past can hold the first check while later ones already ran.
  const trendStartsNext = isTrailingAtLatest && (plottedChecks === 0 ? periodPreset === '90d' : isFirstCheck)
  // Checks without a share to plot are not a period without checks.
  const noShareText = chartMetric !== 'mentionShare' || plottedChecks > 0 || collapsedChecks.length === 0 ? null
    : noRivals ? 'No competitors are tracked' : 'No brand was named in this period'

  const figures: TrendCardFigure[] = useMemo(() => {
    const list: TrendCardFigure[] = []

    const mNum = newestMentionCoverage?.numerator ?? null
    const mDenom = newestMentionCoverage?.denominator ?? null
    const mRate = newestMentionCoverage?.rate ?? null
    // A check that stopped partway has answers, but no rate: the missing ones could have gone either way.
    const answersMissing = newestMentionCoverage?.reason === 'evidence-incomplete'
    list.push({
      key: 'mentioned',
      label: 'Mentioned',
      value: mRate !== null ? formatPercent(mRate, RatioUnits.fraction) : 'Not measured',
      soft: mRate === null,
      detail: mNum !== null && mDenom !== null ? `${mNum.toLocaleString('en-US')} of ${mDenom.toLocaleString('en-US')} answers`
        : newestMentionCoverage?.reason === 'name-unconfirmed' ? 'No name counts yet'
          : answersMissing ? 'Some answers are missing' : undefined,
      interactive: collapsedChecks.length >= 2,
      ...(mRate !== null ? { change: mentionChangeInfo.change, changeMeta: mentionChangeInfo.meta } : {}),
    })

    const cNum = newestCitationCoverage?.numerator ?? null
    const cDenom = newestCitationCoverage?.denominator ?? null
    const cRate = newestCitationCoverage?.rate ?? null
    list.push({
      key: 'cited',
      label: 'Cited',
      value: cRate !== null ? formatPercent(cRate, RatioUnits.fraction) : 'Not measured',
      soft: cRate === null,
      detail: cNum !== null && cDenom !== null ? `${cNum.toLocaleString('en-US')} of ${cDenom.toLocaleString('en-US')} answers`
        : newestCitationCoverage?.reason === 'citation-not-measured' ? 'These engines return no sources'
          : answersMissing ? 'Some answers are missing' : undefined,
      interactive: collapsedChecks.length >= 2,
      ...(cRate !== null ? { change: citationChangeInfo.change, changeMeta: citationChangeInfo.meta } : {}),
    })

    if (canQueryCompetitors) {
      list.push({
        key: 'mentionShare',
        label: 'Share of voice',
        value: latestSovRate !== null ? formatPercent(latestSovRate, RatioUnits.percent) : shareUnread ?? 'None',
        soft: latestSovRate === null,
        detail: latestSovRate !== null
          ? `${latestSovCount.toLocaleString('en-US')} of ${latestSovCredits.toLocaleString('en-US')} brand mentions`
          : shareUnread ? undefined : noRivals ? 'No competitors are tracked' : 'No brand was named',
        interactive: competitorTrendPoints.length >= 2,
        change: sovChangeInfo.change,
        changeMeta: sovChangeInfo.meta,
      })
    }

    if (brandedSentiment) {
      const judged = brandedSentiment.coverage.judged
      const favorable = brandedSentiment.coverage.counts.favorable
      const ready = judged >= SENTIMENT_MIN_RATED && brandedSentiment.score.favorableDisplay
      list.push({
        key: 'favorable',
        label: 'Favorable',
        value: ready ? brandedSentiment.score.favorableDisplay! : `${favorable} of ${judged}`,
        detail: `${ready ? `${favorable} of ${judged} ratings` : 'ratings'}${activeClass === 'branded' ? '' : ', branded queries'}`,
        interactive: false,
      })
    }

    if (showPropertyReach && population) {
      const reach = population.summary.propertyReach
      list.push({
        key: 'propertyReach',
        label: 'Properties named',
        value: reach.rate !== null ? formatPercent(reach.rate, RatioUnits.fraction) : 'Not measured',
        soft: reach.rate === null,
        detail: reach.numerator !== null && reach.denominator !== null
          ? `${reach.numerator} of ${reach.denominator} in at least one answer`
          : population.summary.notMeasuredUnconfirmed === population.summary.outcomes.total ? 'No name counts yet' : undefined,
        interactive: false,
      })
    }

    return list
  }, [
    activeClass,
    brandedSentiment,
    canQueryCompetitors,
    citationChangeInfo.change,
    citationChangeInfo.meta,
    collapsedChecks.length,
    competitorTrendPoints.length,
    latestSovCount,
    latestSovCredits,
    latestSovRate,
    mentionChangeInfo.change,
    mentionChangeInfo.meta,
    newestCitationCoverage,
    newestMentionCoverage,
    noRivals,
    population,
    shareUnread,
    showPropertyReach,
    sovChangeInfo.change,
    sovChangeInfo.meta,
  ])

  const asideNode = useMemo(() => {
    if (!latestCheckPoint || isSettling) return null
    let primary: ReactNode
    if (!prevCheckPoint) {
      primary = isFirstCheck ? 'First check' : 'One check in this period'
    } else if (latestCheckPoint.answerCount === 0) {
      primary = 'No answers in the latest check'
    } else if (evidenceTally?.matchedAnswers === 0 && collapsedChecks.slice(0, -1).every(check => check.answerCount === 0)) {
      // An engine or place that only the newest check has answers from. The queries are not new.
      primary = 'No earlier answers to compare with'
    } else if (evidenceTally?.onlyEnginesChanged) {
      primary = 'New AI engines, so no change is shown'
    } else if (evidenceTally && evidenceTally.matchedAnswers === 0) {
      const d1 = formatSweepDay(prevCheckPoint.createdAt)
      const d2 = formatSweepDay(latestCheckPoint.createdAt)
      primary = (
        <InfoTooltip text={`Nothing was asked both on ${d1} and on ${d2}`}>
          New queries, so no change is shown
        </InfoTooltip>
      )
    } else if (!evidenceTally && latestCheckPoint.continuityState === 'definition-changed') {
      const d1 = formatSweepDay(prevCheckPoint.createdAt)
      const d2 = formatSweepDay(latestCheckPoint.createdAt)
      primary = (
        <InfoTooltip text={`Queries, locations or AI engines changed between ${d1} and ${d2}`}>
          New setup, so no change is shown
        </InfoTooltip>
      )
    } else if (hasNoRates(latestCheckPoint) || (!evidenceTally && hasNoRates(prevCheckPoint))) {
      primary = 'Answers are missing, so no change is shown'
    } else {
      const prevDay = formatSweepDay(evidenceTally?.previousDate ?? prevCheckPoint.createdAt)
      const basis = evidenceTally ? comparedOn(evidenceTally, latestCheckPoint, collapsedChecks.find(check => check.createdAt === evidenceTally.previousDate)) : ''
      const changedProviders = evidenceTally?.changedModelProviders ?? []
      const modelSuffix = changedProviders.length === 1
        ? `, with a new ${providerDisplayName(changedProviders[0]!)} model`
        : changedProviders.length > 1 || (!evidenceTally && latestCheckPoint.continuityState === 'model-changed')
          ? ', with new AI models'
          : ''
      primary = `Change since ${prevDay}${basis}${modelSuffix}`
    }

    // A Simple project's list always shows the newest check, whatever the period.
    const moves = movedQueries ?? (showsNewestAnswers && evidenceTally?.hasComparableCheck
      ? { lost: evidenceTally.lostCount, gained: evidenceTally.gainedCount }
      : undefined)

    return (
      <>
        <span>{primary}</span>
        {moves && moves.lost + moves.gained > 0 ? (
          <MovedQueryLinks
            lost={moves.lost}
            gained={moves.gained}
            onPick={tab => {
              movedQueries?.onShow(tab)
              dispatchQueriesTabJump(tab)
            }}
          />
        ) : null}
      </>
    )
  }, [collapsedChecks, evidenceTally, isFirstCheck, isSettling, latestCheckPoint, movedQueries, prevCheckPoint, showsNewestAnswers])

  // Brands ranked items (newest check) + optional rival trend series lookup
  const rivalDomainList = useMemo(() => {
    const pinnedDomains = new Set<string>()
    for (const row of periodCompetitors?.pinned ?? []) pinnedDomains.add(row.domain)
    for (const competitor of mode === 'simple' ? competitors : []) pinnedDomains.add(competitor.domain)
    for (const row of population?.competitors ?? []) pinnedDomains.add(row.domain)
    return [...pinnedDomains]
  }, [competitors, mode, periodCompetitors?.pinned, population?.competitors])

  // An older check can have a competitor that nobody tracks now. The landscape lists it as observed.
  const rivalName = useMemo(() => competitorNamer([
    ...competitors, ...[periodCompetitors, checkRead].flatMap(read => read ? [...read.observed, ...read.pinned] : []),
  ]), [checkRead, competitors, periodCompetitors])

  const brandRowsData = useMemo(() => {
    const youLabelText = project?.displayName || projectLabel || projectName

    type BrandRow = {
      key: string
      label: string
      domain: string
      isYou: boolean
      mentionedRate: number | null
      citedRate: number | null
      sovRate: number | null
      metricValueText: string
      metricRatio: number
    }

    const reportCompMap = new Map((population?.competitors ?? []).map(c => [c.domain.toLowerCase(), c]))
    const landscapeCompMap = new Map((checkCompetitors?.rivals ?? []).map(c => [c.domain.toLowerCase(), c]))
    const latestAnswered = checkCompetitors?.evidence.answeredResults ?? 0
    const latestCitedBase = checkCompetitors ? citedRateBase(checkCompetitors.evidence) : 0

    const makeYouRow = (): BrandRow => {
      const mentionedRate = newestMentionCoverage?.rate ?? null
      const citedRate = newestCitationCoverage?.rate ?? null
      const sovRate = latestSovRate
      let metricValueText = '—'
      let metricRatio = 0
      if (chartMetric === 'mentioned') {
        metricValueText = mentionedRate !== null ? formatPercent(mentionedRate, RatioUnits.fraction) : 'Not measured'
        metricRatio = mentionedRate ?? 0
      } else if (chartMetric === 'cited') {
        metricValueText = citedRate !== null ? formatPercent(citedRate, RatioUnits.fraction) : 'Not measured'
        metricRatio = citedRate ?? 0
      } else {
        metricValueText = sovRate !== null ? formatPercent(sovRate, RatioUnits.percent) : shareUnread ?? 'None'
        metricRatio = sovRate !== null ? sovRate / 100 : 0
      }
      return {
        key: '__you__',
        label: youLabelText,
        domain: domainDisplay,
        isYou: true,
        mentionedRate,
        citedRate,
        sovRate,
        metricValueText,
        metricRatio,
      }
    }

    const rivalEntries: BrandRow[] = rivalDomainList.map(dom => {
      const lower = dom.toLowerCase()
      const rep = reportCompMap.get(lower)
      const land = landscapeCompMap.get(lower)
      const mentionedRate = rep?.mentionCoverage.rate
        ?? (land && latestAnswered > 0 ? land.mentionCount / latestAnswered : null)
      const citedRate = rep?.citationCoverage.rate
        ?? (land && latestCitedBase > 0 ? land.citationCount / latestCitedBase : null)
      const sovRate = land?.shareOfVoice ?? null

      let metricValueText = '—'
      let metricRatio = 0
      if (chartMetric === 'mentioned') {
        metricValueText = mentionedRate !== null ? formatPercent(mentionedRate, RatioUnits.fraction) : shareUnread ?? 'Not measured'
        metricRatio = mentionedRate ?? 0
      } else if (chartMetric === 'cited') {
        metricValueText = citedRate !== null ? formatPercent(citedRate, RatioUnits.fraction) : shareUnread ?? 'Not measured'
        metricRatio = citedRate ?? 0
      } else {
        metricValueText = sovRate !== null ? formatPercent(sovRate, RatioUnits.percent) : shareUnread ?? 'None'
        metricRatio = sovRate !== null ? sovRate / 100 : 0
      }

      return {
        key: dom,
        label: rivalName(dom),
        domain: dom,
        isYou: false,
        mentionedRate,
        citedRate,
        sovRate,
        metricValueText,
        metricRatio,
      }
    })

    const combined = [makeYouRow(), ...rivalEntries]
    combined.sort((a, b) => (
      b.metricRatio - a.metricRatio
      || (a.isYou ? -1 : b.isYou ? 1 : a.label.localeCompare(b.label))
    ))
    return combined
  }, [
    chartMetric,
    checkCompetitors,
    domainDisplay,
    latestSovRate,
    newestCitationCoverage?.rate,
    newestMentionCoverage?.rate,
    population?.competitors,
    project?.displayName,
    projectLabel,
    projectName,
    rivalDomainList,
    rivalName,
    shareUnread,
  ])

  const canPickRivalOnChart = competitorTrendPoints.length >= 2

  const brandRankedItems: RankedListItem[] = useMemo(() => {
    return brandRowsData.map((row, index) => ({
      key: row.key,
      rank: index + 1,
      label: row.label,
      title: row.domain,
      value: row.metricValueText,
      ratio: row.metricRatio,
      isYou: row.isYou,
      interactive: !row.isYou && canPickRivalOnChart,
      selected: !row.isYou && pickedRival === row.domain,
      onClick: !row.isYou && canPickRivalOnChart
        ? () => setPickedRival(prev => (prev === row.domain ? null : row.domain))
        : undefined,
    }))
  }, [brandRowsData, canPickRivalOnChart, pickedRival])

  const visibleBrandItems = useMemo(() => {
    if (showAllBrands || brandRankedItems.length <= V8_RAIL_VISIBLE_COUNT) return brandRankedItems
    const top = brandRankedItems.slice(0, V8_RAIL_VISIBLE_COUNT)
    const missingPinned = brandRankedItems.filter((item, idx) =>
      idx >= V8_RAIL_VISIBLE_COUNT && (item.isYou || item.selected),
    )
    if (missingPinned.length === 0) return top
    const trimmed = top.slice(0, Math.max(0, V8_RAIL_VISIBLE_COUNT - missingPinned.length))
    return [...trimmed, ...missingPinned]
  }, [brandRankedItems, showAllBrands])

  // Build plotted chart data + attach notes to the first check on/after note.occurredOn
  const chartData: V8ChartRow[] = useMemo(() => {
    const rivalLower = pickedRival?.toLowerCase() ?? null

    // Helper to look up competitor trend point by runId or closest day
    const landscapeByDay = new Map<string, typeof competitorTrendPoints[number]>()
    const landscapeByRun = new Map<string, typeof competitorTrendPoints[number]>()
    for (const pt of competitorTrendPoints) {
      landscapeByRun.set(pt.runId, pt)
      landscapeByDay.set(viewerIsoDay(pt.createdAt), pt)
    }

    let baseRows: Omit<V8ChartRow, 'notesForCheck'>[]
    if (chartMetric === 'mentionShare') {
      baseRows = competitorTrendPoints.map(pt => {
        const youBrand = pt.brands[0]
        const rivalBrand = rivalLower ? pt.brands.find(b => b.domain.toLowerCase() === rivalLower) : undefined
        return {
          runId: pt.runId,
          time: Date.parse(pt.createdAt),
          createdAt: pt.createdAt,
          dayYmd: viewerIsoDay(pt.createdAt),
          dateLabel: formatSweepDay(pt.createdAt),
          you: youBrand?.shareOfVoice ?? null,
          youNum: youBrand?.mentionCount ?? null,
          youDenom: pt.mentionCredits > 0 ? pt.mentionCredits : null,
          other: null,
          otherNum: null,
          otherDenom: null,
          rival: rivalBrand?.shareOfVoice ?? null,
          rivalNum: rivalBrand?.mentionCount ?? null,
          rivalDenom: pt.mentionCredits > 0 ? pt.mentionCredits : null,
          setupReason: pt.comparableToPrevious ? null : notCompared(pt),
        }
      })
    } else {
      baseRows = collapsedChecks.map(check => {
        const [rateObj, otherObj] = chartMetric === 'cited'
          ? [check.citationCoverage, check.mentionCoverage]
          : [check.mentionCoverage, check.citationCoverage]
        const landPt = landscapeByRun.get(check.runId) ?? landscapeByDay.get(check.dayYmd)
        const rivalBrand = rivalLower && landPt
          ? landPt.brands.find(b => b.domain.toLowerCase() === rivalLower)
          : undefined
        const rivalDenom = landPt
          ? (chartMetric === 'cited' ? citedRateBase(landPt) : landPt.answeredResults)
          : 0
        const rivalNum = rivalBrand
          ? (chartMetric === 'cited' ? rivalBrand.citationCount : rivalBrand.mentionCount)
          : null
        const rivalRate = rivalNum !== null && rivalDenom > 0 ? rivalNum / rivalDenom : null

        return {
          runId: check.runId,
          time: check.time,
          createdAt: check.createdAt,
          dayYmd: check.dayYmd,
          dateLabel: formatSweepDay(check.createdAt),
          you: rateObj.rate,
          youNum: rateObj.numerator,
          youDenom: rateObj.denominator,
          other: otherObj.rate,
          otherNum: otherObj.numerator,
          otherDenom: otherObj.denominator,
          rival: rivalRate,
          rivalNum,
          rivalDenom: rivalDenom > 0 ? rivalDenom : null,
          setupReason: check.setupReason,
        }
      })
    }

    // Map each team note to the first plotted check on or after note.occurredOn (TN-02 tooltip rule)
    const notesPerRow = new Map<number, { id: string; occurredOn: string; body: string }[]>()
    if (baseRows.length >= 2 && chartNotes.length > 0) {
      const firstT = baseRows[0]!.time
      const lastT = baseRows.at(-1)!.time
      for (const note of chartNotes) {
        const t = noteTimestamp(note.occurredOn)
        if (t === null || t <= firstT || t > lastT) continue
        const targetIndex = baseRows.findIndex(row => row.dayYmd >= note.occurredOn)
        if (targetIndex >= 0) {
          const list = notesPerRow.get(targetIndex) ?? []
          list.push({ id: note.id, occurredOn: note.occurredOn, body: note.body })
          notesPerRow.set(targetIndex, list)
        }
      }
    }

    return baseRows.map((row, index) => ({
      ...row,
      // Nothing on the chart comes before its first check, so there is no change to explain.
      setupReason: index === 0 ? null : row.setupReason,
      notesForCheck: notesPerRow.get(index) ?? [],
    }))
  }, [chartMetric, chartNotes, collapsedChecks, competitorTrendPoints, pickedRival])

  const firstTime = chartData.at(0)?.time
  const lastTime = chartData.at(-1)?.time
  const notesInRange = useMemo(() => {
    if (firstTime === undefined || lastTime === undefined) return []
    return chartNotes.filter(note => {
      const t = noteTimestamp(note.occurredOn)
      return t !== null && t > firstTime && t <= lastTime
    })
  }, [chartNotes, firstTime, lastTime])

  // The chart prints its reasons under their dates when it is wide enough. Notes always stand below it.
  const reasonItems: WhyListItem[] = useMemo(() => chartData.flatMap(row => row.setupReason
    ? [{ key: `reason-${row.runId}`, label: row.dateLabel, detail: row.setupReason }]
    : []), [chartData])

  const pairedMetric: V8PairedMetricKey | null = chartMetric === 'mentionShare' ? null : chartMetric === 'cited' ? 'mentioned' : 'cited'
  // An engine without sources measures no citations, so there is nothing to draw or to switch on.
  const canPair = pairedMetric !== null && chartData.some(row => row.other !== null)
  const otherMetric = canPair && pairShown === 'shown' ? pairedMetric : null

  // One line would cover the other, so words say that both are there.
  const samePair = otherMetric !== null && chartData.every(row => row.you === row.other)

  const hasSetupReasons = chartData.some(row => row.setupReason !== null)
  const yDomainMax = useMemo(() => {
    const maxVal = Math.max(
      0,
      ...chartData.flatMap(r => [r.you ?? 0, r.rival ?? 0, otherMetric ? r.other ?? 0 : 0]),
    )
    if (chartMetric === 'mentionShare') return maxVal > 60 ? 100 : maxVal > 0 ? Math.min(100, Math.ceil(maxVal * 1.15)) : 100
    return maxVal > 0.6 ? 1 : maxVal > 0 ? Math.min(1, maxVal * 1.15) : 1
  }, [chartData, chartMetric, otherMetric])

  const xTicks = useMemo(() => {
    if (chartData.length <= 2) return chartData.map(r => r.time)
    const important = new Set<number>([chartData[0]!.time, chartData.at(-1)!.time])
    for (const row of chartData) {
      if (row.setupReason) important.add(row.time)
    }
    if (important.size < 6) {
      const step = Math.max(1, Math.floor((chartData.length - 1) / Math.min(5, chartData.length - 1)))
      for (let i = step; i < chartData.length - 1; i += step) {
        important.add(chartData[i]!.time)
      }
    }
    // A date that says why the line moved keeps its place. A plain one beside it gives way.
    const first = chartData[0]!.time
    const last = chartData.at(-1)!.time
    const explained = chartData.filter(row => row.setupReason).map(row => row.time)
    return [...important]
      .filter(time => time === last || explained.includes(time) || explained.every(other => Math.abs(other - time) > (last - first) * 0.12))
      .sort((a, b) => a - b)
  }, [chartData])

  const tickReasonMap = useMemo(
    () => new Map(chartData.map(r => [r.time, { date: r.dateLabel, reason: r.setupReason }])),
    [chartData],
  )

  const youDisplayLabel = project?.displayName || projectLabel || projectName
  const rivalDisplayLabel = pickedRival ? rivalName(pickedRival) : null

  // Every engine as a line of its own. One engine is already the whole chart, and share of voice is not split by engine.
  const engineNames = (population?.breakdown.providers ?? []).map(entry => entry.provider)
  const canSplitEngines = chartMetric !== 'mentionShare' && !activeProvider && engineNames.length > 1
  const showsEngines = canSplitEngines && chartLines === 'engines'
  const sharesByCheck = useMemo(
    () => new Map(competitorTrendPoints.map(point => [point.createdAt, point.brands[0]?.shareOfVoice ?? null])),
    [competitorTrendPoints],
  )

  const chartHeadingText = chartMetric === 'cited'
    ? 'Cited at each check'
    : chartMetric === 'mentionShare'
      ? 'Share of voice at each check'
      : 'Mentioned at each check'

  // Unmeasured/unsupported Advanced fallback handling (preserved from VisibilityWorkspace)
  if (mode === 'advanced' && (servedSelection?.availability.state === 'unsupported' || (report && usesUnmeasuredFallback(report, showUnmeasuredFallback)))) {
    return <>{fallback}</>
  }

  if (reportQuery.error && !report) {
    const retired = parseVisibilityReportScopeErrorDetails(apiErrorDetails(reportQuery.error))
    const retiredMarket = retired?.reason === VisibilityReportScopeErrorReasons['retired-market']
    return (
      <section className="page-section-divider py-6" role="alert">
        <h2 className="text-heading-18 text-primary">AI visibility unavailable</h2>
        <p className="mt-2 text-copy-14 text-secondary">
          {retiredMarket ? VISIBILITY_SCOPE_RECOVERY_COPY.retiredMarket : retired ? VISIBILITY_SCOPE_RECOVERY_COPY.retiredScope : extractErrorMessage(reportQuery.error)}
        </p>
        <div className="mt-4">
          {retiredMarket ? (
            <Button variant="outline" onClick={() => onSelectionChange?.({ measurementMarketKey: undefined })}>
              {VISIBILITY_SCOPE_RECOVERY_COPY.showAllMarkets}
            </Button>
          ) : retired ? (
            <Button variant="outline" onClick={() => onSelectionChange?.({ measurementScope: 'project', measurementScopeKey: undefined })}>
              {VISIBILITY_SCOPE_RECOVERY_COPY.showWholeSite}
            </Button>
          ) : (
            <Button variant="outline" onClick={() => void reportQuery.refetch()}>
              Retry
            </Button>
          )}
        </div>
      </section>
    )
  }

  // Blue counts mentions and teal counts citations, here as in the tables.
  const youColor = chartMetric === 'cited' ? 'var(--cited)' : 'var(--you)'
  const youBarClass = chartMetric === 'cited' ? '[--you-fill:var(--cited-fill)]' : undefined
  const exportPeriodDefault: ExportPeriod = periodPreset ?? '90d'
  const propertyKey = mode === 'advanced' && activeScope === 'property' ? activeScopeKey : undefined
  const propertyLink = propertyKey && renderPropertyLink
    ? renderPropertyLink({
        id: propertyKey,
        label: selectedScopeOption(report?.scopeOptions ?? [], selection!)?.label ?? propertyKey,
      })
    : null

  const brandsFooter = brandRankedItems.length > 0 ? (
    <>
      {brandRankedItems.length > V8_RAIL_VISIBLE_COUNT ? (
        <button
          type="button"
          onClick={() => setShowAllBrands(prev => !prev)}
          className="link text-copy-14 font-medium text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
        >
          {showAllBrands ? 'Show fewer' : `All ${brandRankedItems.length} brands`}
        </button>
      ) : (
        <span />
      )}
      {competitorsLink}
    </>
  ) : null

  return (
    <section className="space-y-8" aria-label="AI Visibility report">
      {hasPageTitle ? null : <h2 className="text-heading-30 text-primary">AI Visibility</h2>}
      {head?.line && headSubtitle ? createPortal(<> · {headSubtitle}</>, head.line) : null}
      {head?.actions ? createPortal(
        <>
          {propertyLink}
          <button
            type="button"
            onClick={() => setExportOpen(true)}
            className="inline-flex h-10 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-bg px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
          >
            <Download className="size-4" aria-hidden="true" />
            <span>Export</span>
          </button>
        </>,
        head.actions,
      ) : null}

      {/* Single controls row: Place menu, Market menu (Advanced only), Non-brand | Branded, Engine menu, PeriodMenu */}
      <div className="mb-10 flex flex-wrap items-center gap-3">
        {mode === 'advanced' && scopePicker}
        {hasMultipleLocations ? (
          <ActionMenu
            label={activeLocation ? v8CapitalizeFirst(activeLocation) : 'All places'}
            menuLabel="Place"
            icon={<MapPin className="size-4" />}
            items={locationMenuItems}
          />
        ) : null}
        {mode === 'advanced' && activeScope !== 'market' && (marketOptions.length > 0 || activeMarketKey) ? (
          <ActionMenu
            label={activeMarketKey
              ? (marketOptions.find(option => option.id === activeMarketKey)?.label ?? activeMarketKey)
              : 'All markets'}
            menuLabel="Market"
            icon={<Layers className="size-4" />}
            items={marketMenuItems}
          />
        ) : null}
        {showsClassSwitch ? (
          <SegmentedRadioGroup
            label="Query type"
            options={V8_CLASS_OPTIONS}
            value={activeClass === 'branded' ? 'branded' : 'non-brand'}
            onChange={handleClassChange}
          />
        ) : null}
        <ActionMenu
          label={engineTriggerLabel}
          menuLabel="AI engine"
          items={engineMenuItems}
        />
        <span className="flex-1" />
        <PeriodMenu
          presets={['30d', '90d'] as const}
          value={customRange ? null : periodPreset}
          onChange={(next) => {
            if (mode === 'advanced') {
              onSelectionChange?.({
                measurementFrom: `${v8CalendarDaysAgo(next === '30d' ? 30 : 90)}T00:00:00.000Z`,
                measurementTo: undefined,
                measurementRunId: undefined,
              })
            }
            pickPeriod(next)
          }}
          allowCustomRange
          from={customRange?.from}
          to={customRange?.to}
          onCustomRangeChange={(range) => {
            if (mode === 'advanced') {
              onSelectionChange?.({
                measurementFrom: `${range.from}T00:00:00.000Z`,
                measurementTo: `${range.to}T23:59:59.999Z`,
                measurementRunId: undefined,
              })
            }
            pickPeriod(range)
          }}
          align="right"
        />
      </div>

      {failedCompetitorReads.length > 0 ? (
        <FailedReads reads={failedCompetitorReads}>
          {failedCompetitorReads.every(read => read.data)
            ? 'Could not refresh competitor results. These are the last ones read.'
            : 'Could not load competitor results.'}
        </FailedReads>
      ) : null}

      {mode === 'advanced' && population?.summary.notMeasuredUnconfirmed ? (
        <UnconfirmedNames count={population.summary.notMeasuredUnconfirmed} isProperty={activeScope === 'property'} link={namesLink} />
      ) : null}

      {/* Numbers row (TrendCard v8) + Chart + 344px Rail */}
      {reportQuery.isPending && !report ? (
        <div role="status" aria-label="Loading AI visibility" className="space-y-6">
          <div className="h-24 w-full rounded-lg bg-(--row-fill) motion-safe:animate-pulse" aria-hidden="true" />
          <div className="h-72 w-full rounded-lg bg-(--row-fill) motion-safe:animate-pulse" aria-hidden="true" />
        </div>
      ) : (
        <TrendCard
          variant="v8"
          name="AI Visibility metrics"
          groups={[{ key: 'visibility', figures }]}
          selected={[chartMetric]}
          onSelect={(key) => {
            if (key === 'mentioned' || key === 'cited' || key === 'mentionShare') {
              setSelectedMetric(key)
            }
          }}
          aside={asideNode}
          mode="compare"
          refreshing={isSettling}
          hideSpan
          chart={hasChartData ? (
            <div className="grid grid-cols-1 gap-8 min-[960px]:grid-cols-[minmax(0,1fr)_344px] min-[960px]:gap-16">
              <div className="min-w-0">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-x-6">
                  <h2 id={chartHeadingId} className="text-heading-18 text-primary">
                    {chartHeadingText}
                  </h2>
                  {canSplitEngines ? (
                    <CountTabs label="Lines in the chart" className="mr-auto" value={showsEngines ? 'engines' : 'you'} onChange={setChartLines} tabs={[
                      { key: 'you', label: 'You' }, { key: 'engines', label: 'Every engine' },
                    ]} />
                  ) : null}
                  {canPair && !showsEngines ? (
                    <label className="flex min-h-9 items-center gap-2 text-copy-14 text-secondary pointer-coarse:min-h-11">
                      <SeriesCheckbox
                        color={V8_METRIC_COLORS[pairedMetric]}
                        label={`Also show ${V8_METRIC_WORDS[pairedMetric]}`}
                        checked={otherMetric !== null}
                        disabled={false}
                        onChange={on => setPairShown(on ? 'shown' : 'hidden')}
                      />
                      Also show {V8_METRIC_WORDS[pairedMetric]}
                    </label>
                  ) : null}
                </div>
                {showsEngines ? (
                  <EngineLines projectName={projectName} query={reportOptions.queryKey[0].query ?? {}} providers={engineNames} metric={chartMetric === 'cited' ? 'cited' : 'mentioned'}
                    heading={chartHeadingText} tag={analyticsRevision} />
                ) : (<>
                <div className="sr-only">
                  <table>
                    <caption>{chartHeadingText}</caption>
                    <thead>
                      <tr>
                        <th scope="col">Date</th>
                        <th scope="col">{youDisplayLabel}</th>
                        {otherMetric ? <th scope="col">{`${youDisplayLabel}, ${V8_METRIC_WORDS[otherMetric]}`}</th> : null}
                        {pickedRival && rivalDisplayLabel ? <th scope="col">{rivalDisplayLabel}</th> : null}
                        <th scope="col">What changed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {chartData.map(row => (
                        <tr key={row.runId}>
                          <th scope="row">{formatSweepInstant(row.createdAt)}</th>
                          <td>
                            {row.you === null
                              ? (chartMetric === 'mentionShare' ? 'None' : 'Not measured')
                              : formatPercent(row.you, chartMetric === 'mentionShare' ? RatioUnits.percent : RatioUnits.fraction)}
                          </td>
                          {otherMetric ? <td>{row.other === null ? 'Not measured' : formatPercent(row.other, RatioUnits.fraction)}</td> : null}
                          {pickedRival && rivalDisplayLabel ? (
                            <td>
                              {row.rival === null
                                ? (chartMetric === 'mentionShare' ? 'None' : 'Not measured')
                                : formatPercent(row.rival, chartMetric === 'mentionShare' ? RatioUnits.percent : RatioUnits.fraction)}
                            </td>
                          ) : null}
                          <td>
                            {[
                              row.setupReason,
                              ...row.notesForCheck.map(n => formatNoteHoverTitle(n)),
                            ].filter(Boolean).join('; ') || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div
                  role="img"
                  aria-labelledby={chartHeadingId}
                  className={hasSetupReasons ? 'h-[372px] w-full' : 'h-[348px] w-full'}
                >
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart
                      data={chartData}
                      accessibilityLayer
                      margin={{ top: 24, right: 24, bottom: hasSetupReasons ? 26 : 4, left: 8 }}
                    >
                      <XAxis
                        dataKey="time"
                        type="number"
                        scale="time"
                        domain={['dataMin', 'dataMax']}
                        ticks={xTicks}
                        tickLine={false}
                        tickSize={0}
                        tickMargin={12}
                        axisLine={{ stroke: 'var(--line-row)' }}
                        minTickGap={16}
                        padding={{ left: 24, right: 16 }}
                        // Only measures the label, so it fits labels by their words, not by a 13-digit time.
                        tickFormatter={(time: number) => {
                          const { date = '', reason } = tickReasonMap.get(time) ?? {}
                          return reason && reason.length > date.length ? reason : date
                        }}
                        tick={(tickProps: { x?: string | number; y?: string | number; payload?: { value?: number | string } }) => {
                          const x = Number(tickProps.x ?? 0)
                          const y = Number(tickProps.y ?? 0)
                          const rawVal = tickProps.payload?.value
                          const timeVal = typeof rawVal === 'number' ? rawVal : typeof rawVal === 'string' && rawVal !== '' ? Number(rawVal) : undefined
                          const meta = timeVal !== undefined && Number.isFinite(timeVal) ? tickReasonMap.get(timeVal) : undefined
                          const label = meta?.date ?? (timeVal !== undefined && Number.isFinite(timeVal) ? formatSweepDay(new Date(timeVal).toISOString()) : '')
                          return (
                            <g transform={`translate(${x},${y})`}>
                              <text x={0} y={0} dy={12} textAnchor="middle" fill={CHART_AXIS_TICK.fill} fontSize={12}>
                                {label}
                              </text>
                              {meta?.reason ? (
                                <text x={0} y={0} dy={28} textAnchor="middle" fill={CHART_NEUTRAL.textDim} fontSize={11}>
                                  {meta.reason}
                                </text>
                              ) : null}
                            </g>
                          )
                        }}
                      />
                      <YAxis hide domain={[0, yDomainMax]} />
                      {notesInRange.length > 0 && firstTime !== undefined && lastTime !== undefined ? (
                        <TeamNoteMarkers
                          notes={notesInRange}
                          axisType="time"
                          range={[firstTime, lastTime]}
                        />
                      ) : null}
                      <RechartsTooltip
                        cursor={{ stroke: CHART_NEUTRAL.textFaint, strokeWidth: 1 }}
                        wrapperStyle={{ outline: 'none' }}
                        content={
                          <V8VisibilityTooltip
                            youLabel={youDisplayLabel}
                            rivalLabel={rivalDisplayLabel}
                            pickedRival={pickedRival}
                            metric={chartMetric}
                            otherMetric={otherMetric}
                          />
                        }
                      />
                      {!pickedRival && !otherMetric ? <VisibilityArea dataKey="you" color={youColor} /> : null}
                      {otherMetric ? (
                        <Line
                          type="linear"
                          dataKey="other"
                          name={`${youDisplayLabel}, ${V8_METRIC_WORDS[otherMetric]}`}
                          stroke={V8_METRIC_COLORS[otherMetric]}
                          strokeWidth={2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          dot={{ r: 3.5, strokeWidth: 0, fill: V8_METRIC_COLORS[otherMetric] }}
                          activeDot={{ r: 5, stroke: 'var(--ds-background-100)', strokeWidth: 2, fill: V8_METRIC_COLORS[otherMetric] }}
                          connectNulls={connectNullsPolicy('per-check')}
                          isAnimationActive={false}
                        />
                      ) : null}
                      {pickedRival && rivalDisplayLabel ? (
                        <Line
                          type="linear"
                          dataKey="rival"
                          name={rivalDisplayLabel}
                          stroke="var(--rival)"
                          strokeWidth={2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          dot={{ r: 3.5, strokeWidth: 0, fill: 'var(--rival)' }}
                          activeDot={{ r: 5, stroke: 'var(--ds-background-100)', strokeWidth: 2, fill: 'var(--rival)' }}
                          connectNulls={connectNullsPolicy('per-check')}
                          isAnimationActive={false}
                        />
                      ) : null}
                      <Line
                        type="linear"
                        dataKey="you"
                        name={youDisplayLabel}
                        stroke={youColor}
                        strokeWidth={2.5}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        connectNulls={connectNullsPolicy('per-check')}
                        dot={(dotProps: { index?: number; cx?: number; cy?: number; value?: number | null }) => {
                          const { index, cx, cy, value } = dotProps
                          if (cx == null || cy == null || value == null) return <g key={`empty-${index ?? 0}`} />
                          const isNewest = index === chartData.length - 1
                          return (
                            <g key={`dot-${index ?? 0}`}>
                              <circle
                                cx={cx}
                                cy={cy}
                                r={isNewest ? 5.5 : 4}
                                fill={youColor}
                                stroke="var(--ds-background-100)"
                                strokeWidth={2}
                              />
                            </g>
                          )
                        }}
                        activeDot={{ r: 6, stroke: 'var(--ds-background-100)', strokeWidth: 2, fill: youColor }}
                        isAnimationActive={false}
                      />
                      <V8PointLabels
                        rows={chartData}
                        unit={chartMetric === 'mentionShare' ? RatioUnits.percent : RatioUnits.fraction}
                        // Two of your own lines: the values take the color of the one they read.
                        color={otherMetric ? youColor : 'var(--color-text-primary)'}
                        otherShown={otherMetric !== null}
                      />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>

                {samePair ? <p className="mt-3 text-copy-14 text-secondary">Mentioned and Cited are the same at every check.</p> : null}
                {reasonItems.length > 0 ? (
                  <div className="mt-3 sm:hidden"><WhyList items={reasonItems} ariaLabel="Changes" /></div>
                ) : null}
                {notesInRange.length > 0 ? (
                  <div className="mt-3"><WhyList items={teamNotesToWhyItems(notesInRange)} ariaLabel="Team notes" /></div>
                ) : null}
                </>)}
              </div>

              <aside aria-labelledby={railHeadingId} className="min-w-0">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <SegmentedRadioGroup
                    label="Show"
                    options={V8_RAIL_OPTIONS}
                    value={railTab}
                    onChange={setRailTab}
                  />
                  {railTab === 'brands' && pickedRival ? (
                    <button
                      type="button"
                      onClick={() => setPickedRival(null)}
                      className="link text-copy-14 font-medium text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                    >
                      Clear
                    </button>
                  ) : railTab === 'brands' && brandRowsData.length > 1 && canPickRivalOnChart ? (
                    <span className="text-copy-14 text-secondary">Pick to compare</span>
                  ) : null}
                </div>
                <h2 id={railHeadingId} className="sr-only">
                  {railTab === 'brands' ? 'Brands' : 'AI engines'}
                </h2>
                {railTab === 'brands' ? (
                  <RankedList
                    items={visibleBrandItems}
                    className={youBarClass}
                    selectedKey={pickedRival}
                    ariaLabel="Brands"
                    footer={brandsFooter}
                    empty="No brands recorded for this check."
                  />
                ) : (
                  <EngineTable engines={population?.breakdown.providers ?? []} metric={chartMetric === 'cited' ? 'cited' : 'mentioned'} />
                )}
              </aside>
            </div>
          ) : (
            <div className="space-y-8">
              <p className="solo py-4 text-copy-15 text-secondary">
                {(chartMetric === 'mentionShare' && shareTrendUnread) || (noShareText ?? (trendStartsNext
                  ? 'The trend starts with the next check'
                  : plottedChecks === 0 ? 'No checks in this period' : 'One check in this period'))}
              </p>
              <div className="grid grid-cols-1 gap-8 min-[960px]:grid-cols-2 min-[960px]:gap-16">
                <section aria-label="Brands">
                  <h2 className="mb-3 text-heading-18 text-primary">Brands</h2>
                  <RankedList
                    items={visibleBrandItems.map(item => ({ ...item, interactive: false, selected: false }))}
                    className={youBarClass}
                    footer={brandsFooter}
                    empty="No brands recorded for this check."
                  />
                </section>
                <section aria-label="AI engines">
                  <h2 className="mb-3 text-heading-18 text-primary">AI engines</h2>
                  <EngineTable engines={population?.breakdown.providers ?? []} metric={chartMetric === 'cited' ? 'cited' : 'mentioned'} />
                </section>
              </div>
            </div>
          )}
        />
      )}

      {!reportQuery.isPlaceholderData ? <PastChecks projectName={projectName} checks={collapsedChecks} shares={sharesByCheck} /> : null}

      <SentimentHeadlines queryClass={activeClass} manage quotes />

      {/* Advanced: markets, properties and queries. A query opens its saved answers. */}
      {mode === 'advanced' && selection && onSelectionChange && report && population ? (
        <ReportScopeBreakdown
          key={`${report.selection.scope.kind}:${report.selection.scope.id}`}
          projectName={projectName}
          selection={report.selection}
          population={population}
          scopeOptions={report.scopeOptions}
          onSelectionChange={(patch) => onSelectionChange(patch)}
          queriesOpen={Boolean(selection.queryKey) || (movedQueries !== undefined && shownQueries !== 'all')}
          queries={
            <VisibilityWorkspace
              key={`${projectName}:${JSON.stringify({ ...selection, queryKey: undefined, answer: undefined })}`}
              resultsOnly
              movedQueries={movedQueries}
              projectName={projectName}
              projectLabel={projectLabel}
              selection={selection}
              onSelectionChange={onSelectionChange}
            />
          }
        />
      ) : null}

      {/* Export side panel (AV-07) */}
      <VisibilityExportSheet
        open={exportOpen}
        onOpenChange={setExportOpen}
        projectName={projectName}
        defaultPeriod={exportPeriodDefault}
        defaultQueryClass={activeClass === 'unknown' ? 'all' : activeClass}
        queryClassSplit={showsClassSwitch}
        provider={activeProvider || undefined}
        model={activeModel || undefined}
        location={activeLocation || undefined}
        marketKey={activeMarketKey}
        scope={activeScope}
        scopeKey={activeScopeKey}
      />
    </section>
  )
}
const MODE_OPTIONS: Array<{ value: TrendSeriesMode; label: string }> = [
  { value: 'byProvider', label: 'By engine' },
  { value: 'overall', label: 'All engines' },
]
/** Non-brand first: it is the competitive read, and the card opens on it. */
const QUERY_CLASS_OPTIONS: Array<{ value: QueryClassFilter; label: string; description: string }> = [
  { value: 'non-brand', label: 'Non-brand', description: 'Queries that do not name you.' },
  { value: 'branded', label: 'Branded', description: 'Queries that name you, where a mention is nearly certain.' },
  { value: 'all', label: 'All', description: 'Show results for each query type separately.' },
]
const SPLIT_CLASSES = ['non-brand', 'branded'] as const
type TrendView = MetricChoice | 'both'
const METRIC_OPTIONS: Array<{ value: TrendView; label: string; description: string }> = [
  { value: 'both', label: 'Both signals', description: 'Compare mentions in answer text with citations in sources across engines.' },
  {
    value: 'mentioned',
    label: 'Mentioned',
    description: 'Your brand or domain appears in the answer text.',
  },
  {
    value: 'cited',
    label: 'Cited',
    description: 'Your domain appears in source or grounding links.',
  },
  {
    value: 'mentionShare',
    label: 'Mention share',
    description: 'Your share of the answer-text brand mentions for you and tracked competitors, in non-brand answers, or in all answers when queries cannot be split by brand.',
  },
]
const MENTION_SHARE_COLOR = CHART_SERIES_COLORS[2]!
/** Every setup-change marker on the chart shares one color, so the key below it names them all. */
const SETUP_CHANGE_COLOR = CHART_SERIES_COLORS[4]!

/** Dark ring drawn around the active (hovered) dot so it reads against the line. */
const ACTIVE_DOT_RING = 'var(--chart-tooltip-bg)'

type PointChange = ReturnType<typeof formatPointDelta>

const POINT_CHANGE_TONE: Record<PointDeltaDirection, string> = {
  up: 'text-positive-400',
  down: 'text-negative-400',
  none: 'text-muted',
}

/** The headline's change in words: "up 4.5 points", never "+4.5 pts". */
function pointChangeWords({ direction, magnitude }: PointChange): string {
  switch (direction) {
    case 'up': return `up ${magnitude} points`
    case 'down': return `down ${magnitude} points`
    case 'none': return 'no change'
  }
}

/** The same change in words, for the screen-reader summary. */
function spokenPointChange(change: PointChange): string {
  return change.direction === 'none' ? 'no change over the period' : `${pointChangeWords(change)} over the period`
}

// In the engine view every key is an engine, even one named like a signal key.
function seriesLabel(key: string, engine: boolean): string {
  if (!engine && key === CITED_KEY) return 'Cited'
  if (!engine && key === MENTIONED_KEY) return 'Mentioned'
  if (!engine && key === MENTION_SHARE_KEY) return 'Mention share'
  return providerDisplayName(key)
}

function seriesColor(key: string, index: number, engine: boolean): string {
  if (!engine && key === CITED_KEY) return CHART_TONE.positive // emerald
  if (!engine && key === MENTIONED_KEY) return CHART_SERIES_COLORS[1]! // blue
  if (!engine && key === MENTION_SHARE_KEY) return MENTION_SHARE_COLOR
  return providerSeriesColor(normalizeProviderKey(key), index)
}

type MetricsBucket = BrandMetricsDto['buckets'][number]
type MentionShareScope = MetricsBucket['mentionShare']['scope']

interface TooltipPayloadItem {
  name?: string | number
  dataKey?: string | number
  color?: string
}

/** The answers mention share reads, as the title's ⓘ names them. */
function mentionShareScopeLabel(scope: MentionShareScope): string {
  return scope === 'non-brand' ? 'non-brand answers' : 'all answers'
}

/** The metric's bare name, for sentences that go on to say what it counts. */
function metricLabel(metric: MetricChoice): string {
  if (metric === 'cited') return 'Cited'
  if (metric === 'mentionShare') return 'Mention share'
  return 'Mentioned'
}

/** The metric's name as shown and heard: mention share always carries its scope. */
function spokenMetricLabel(metric: MetricChoice, scope: MentionShareScope): string {
  return metric === 'mentionShare' ? `Mention share in ${mentionShareScopeLabel(scope)}` : metricLabel(metric)
}

/** The title's ⓘ: what each metric counts, in one line apiece. */
function trendTitleHelp(scope?: MentionShareScope): string {
  const coverage = 'Mentioned = share of answers that name you. Cited = share that link to your site.'
  return scope ? `${coverage} Mention share = your share of tracked-brand mentions in ${mentionShareScopeLabel(scope)}.` : coverage
}

/**
 * Cited where no answer carries sources (an engine without web access, such
 * as a local model): the point has no rate, the engine reads "Not measured".
 */
export const CITATION_NOT_MEASURED_TREND_COPY = {
  value: 'Not measured',
  point: 'not measured, no answer has sources',
  window: 'Not measured: the engines in this window return no sources, so whether they cite you is not measured.',
} as const

/**
 * One point's rate with its count and base, as the API sent them. Cited reads
 * over the answers whose sources were checked (`citedTotal`), so its rate is
 * null when every answer came from an engine without sources.
 */
interface PointMetric { count: number; total: number; rate: number | null }

function metricCounts(
  row: Pick<MetricsBucket, 'cited' | 'total' | 'citedTotal' | 'citationRate' | 'mentionedCount' | 'mentionRate'>,
  metric: Exclude<MetricChoice, 'mentionShare'>,
): PointMetric {
  return metric === 'cited'
    ? { count: row.cited, total: row.citedTotal ?? row.total, rate: row.citationRate }
    : { count: row.mentionedCount, total: row.total, rate: row.mentionRate }
}

function providerMetricCount(
  bucket: MetricsBucket,
  provider: string,
  metric: Exclude<MetricChoice, 'mentionShare'>,
): PointMetric | null {
  const row = ownValue(bucket.byProvider, provider)
  return row ? metricCounts(row, metric) : null
}

/** A point's figure in words: its count of its base, or why it has no rate. */
function pointCountText(point: PointMetric): string {
  return point.rate === null ? CITATION_NOT_MEASURED_TREND_COPY.point : `${point.count} of ${point.total}`
}

/** A point read aloud: its rate and base, or that its citation was not measured. */
function spokenPoint(point: PointMetric, metric: Exclude<MetricChoice, 'mentionShare'>): string {
  const label = metricLabel(metric).toLowerCase()
  return point.rate === null
    ? `${label} ${CITATION_NOT_MEASURED_TREND_COPY.point}`
    : `${formatPercent(point.rate)} ${label}, ${point.count} of ${point.total} answers`
}

/** A point's base in words: the answers, or the tracked-brand mentions, behind its rate. */
function bucketBase(bucket: MetricsBucket, metric: MetricChoice): string {
  if (metric === 'mentionShare') {
    const { projectMentionSnapshots: you, competitorMentionSnapshots: competitors } = bucket.mentionShare
    return `${you} of ${you + competitors} tracked-brand mentions`
  }
  const point = metricCounts(bucket, metric)
  return point.rate === null ? CITATION_NOT_MEASURED_TREND_COPY.point : `${point.count} of ${point.total} answers`
}

function findBucket(buckets: readonly MetricsBucket[], label: string | number | undefined): MetricsBucket | null {
  if (label === undefined) return null
  const key = String(label)
  return buckets.find(b => b.startDate === key) ?? null
}

/**
 * Each engine's models in one point, named by engine ("Claude: claude-sonnet-5"),
 * in the tooltip's engine order. Empty on an older API, which recorded none.
 */
function bucketModels(bucket: MetricsBucket): string[] {
  const evidence = readBucketModelEvidence(bucket)
  if (evidence === null) return []
  return Object.entries(evidence)
    .sort(([a], [b]) => normalizeProviderKey(a).localeCompare(normalizeProviderKey(b)))
    .map(([provider, state]) => `${providerDisplayName(provider)}: ${formatModelEvidence(state)}`)
}

function sameViewerDay(a: string, b: string): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString()
}

function queryCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'query' : 'queries'}`
}

/** One recorded change: "3 queries added", "1 query removed", or both, the second without its noun. */
function querySetChangePhrase(change: Pick<BasketChangeEvent, 'added' | 'removed'>): string {
  const { added, removed } = change
  return [
    ...(added.length > 0 ? [`${queryCountLabel(added.length)} added`] : []),
    ...(removed.length > 0 ? [`${added.length > 0 ? removed.length : queryCountLabel(removed.length)} removed`] : []),
  ].join(', ')
}

/**
 * "Sep 29 point mixes the 5:41 AM sweep and the 5:59 AM sweep, with 3 queries
 * added between them": a point that pools sweeps of different queries. It
 * counts the queries its first and last sweeps differ by (`shift.moves`),
 * never a sweep's query count, which the response does not carry, nor every
 * query a change between them touched. With more than two sweeps, a query
 * removed and added back between the first and last is named too, since a
 * sweep between them may have missed it. `changes` is the response's whole
 * `basketChanges`. Null when the point's sweeps read the same queries.
 */
function pointMixPhrase(point: MetricsBucket, changes: readonly BasketChangeEvent[]): ReactNode | null {
  const range = readBucketObservedRange(point)
  const days = formatBucketDayRange(point)
  const shift = pointQuerySetShift(point, changes)
  if (!range || !days || !shift) return null
  const moved = querySetMovePhrase(shift.moves)
  const sameDay = sameViewerDay(range.start, range.end)
  const time = (at: string) => formatSweepInstant(at, sameDay ? range.start : null)
  if (range.sweepCount === 2) {
    return <><strong>{days}</strong> point mixes the <strong>{time(range.start)}</strong> check and the <strong>{time(range.end)}</strong> check, with {moved} between them</>
  }
  // Only a query that differs between the first and last sweep proves a mix;
  // one that came back may only have been missed by a sweep between them.
  return shift.moves.added.length + shift.moves.removed.length > 0
    ? <><strong>{days}</strong> point mixes checks with {moved} between them</>
    : <><strong>{days}</strong> point pools <strong>{range.sweepCount}</strong> checks, with {moved} between the first and last</>
}

/**
 * Why the headline's change reads "(not the same queries)". A latest point
 * that pools sweeps of different queries is named as such; otherwise the
 * changes between the first and latest points are listed, or, with none
 * recorded, the queries each point has answers for.
 */
function notSameQueriesReason(shift: QuerySetShift, latest: MetricsBucket, changes: readonly BasketChangeEvent[]): ReactNode {
  const mix = pointMixPhrase(latest, changes)
  if (mix) return <>Not the same queries: {mix}</>
  if (shift.changes.length > 0) {
    return <>Not the same queries: {shift.changes.map((entry, index) => <Fragment key={entry.at}>{index > 0 ? ', ' : ''}{querySetChangePhrase(entry)} <strong>{formatObservedDay(observedInstant(entry.at))}</strong></Fragment>)}; first and latest points cover different queries</>
  }
  return <>Not the same queries: first and latest points have answers for <strong>{shift.firstCount}</strong> and <strong>{shift.latestCount}</strong> queries</>
}

export const QUERIES_CHANGED_LABEL = 'Queries changed'

/**
 * The headline caveat's bubble and accessible name: which queries moved between
 * the first and latest points, as plain text. Starts with the visible label.
 * Details carries the dated reason.
 */
function notSameQueriesSummary(shift: QuerySetShift): string {
  const moved = querySetMovePhrase(shift.moves)
  return moved
    ? `${QUERIES_CHANGED_LABEL}: ${moved} between the first and latest points, so the change compares different queries.`
    : `${QUERIES_CHANGED_LABEL}: the first and latest points have answers for ${shift.firstCount} and ${shift.latestCount} queries, so the change compares different queries.`
}

// ── Setup changes ──

interface ChangeTableRow {
  key: string
  at: ObservedInstant
  onOrBefore: boolean
  /** Null when the row is one change rather than a before and after: it spans From and To. */
  from: ReactNode | null
  to: ReactNode
  /** Help beside the To value: a preset's served model, or a moving model id's check. */
  toHelp: string | null
}

interface ChangeTableGroup {
  key: string
  label: string
  rows: ChangeTableRow[]
}

/** A date that never splits across lines ("Sep 29" stays whole when the column wraps on a phone). */
function unbroken(text: string): string {
  return text.replace(/ /g, '\u00a0')
}

function ModelName({ state, from = false }: { state: ModelEvidenceState; from?: boolean }) {
  return <span className={from ? 'av-model av-model-from' : 'av-model'}>{formatModelEvidence(state)}</span>
}

/** The help beside a Perplexity preset's To value: the preset picks the model, and here is the one it picked. */
function presetHelp(row: ModelChangeRow, latestServedIds: readonly string[] | null): string | null {
  if (row.reroute) return 'Same preset, answered with a different model.'
  if (!isPerplexityPreset(row.provider, row.to)) return null
  if (row.served) return `Preset picks its own model. Answered with ${formatModelEvidence(row.served.to)} (was ${formatModelEvidence(row.served.from)}).`
  return latestServedIds && latestServedIds.length > 0
    ? `Preset picks its own model. Answered with ${latestServedIds.map(model => model.includes('/') ? formatModelName(model) : model).join(', ')}.`
    : 'Preset picks its own model.'
}

/**
 * "Setup changes": every query-set and model change in the window, one line
 * collapsed and a table by engine when opened, each change dated by the first
 * sweep that measured it. Replaces the always-open model evidence list and the
 * query-set caption. The notices that qualify a change (before this date
 * range, a capped or incomplete history, a point that mixes models, a moving
 * model id's last check) sit in its Details, followed by the model each engine
 * last answered with; the model-update banner stays above the trend readout.
 */
function WhatChanged({
  buckets,
  queryChanges,
  modelRows,
  served,
  pointerNotices,
  truncated,
  incompleteHistory,
  queryName,
  sweepTimes,
}: {
  buckets: readonly MetricsBucket[]
  queryChanges: readonly QuerySetChange[]
  modelRows: readonly ModelChangeRow[]
  served: ReturnType<typeof readServedModelAttribution>
  pointerNotices: ReadonlyMap<string, { text: string; modelIds: readonly string[] }>
  truncated: ProviderEventCount[]
  incompleteHistory: string[]
  queryName: (key: string) => string
  sweepTimes: readonly string[]
}) {
  const latest = buckets.at(-1)
  const day = (at: ObservedInstant) => formatObservedDay(at)

  // A moving model id's "no update on record" note rides on that engine's
  // newest row naming the id; an engine with no such row gets it in Details.
  const noticeRows = new Map<string, ModelChangeRow>()
  for (const [provider, notice] of pointerNotices) {
    const row = modelRows.find(candidate => candidate.provider === provider && !candidate.reroute
      && candidate.to.status === 'known' && notice.modelIds.includes(candidate.to.model))
    if (row) noticeRows.set(provider, row)
  }

  const groups: ChangeTableGroup[] = []
  if (queryChanges.length > 0) {
    groups.push({
      key: 'queries',
      label: 'Queries',
      rows: queryChanges.map(change => ({
        key: `queries-${change.at}`,
        at: change.at,
        onOrBefore: false,
        // The change itself, not a before and after: no response field says
        // how many queries the set held on either side.
        from: null,
        to: <span className="text-strong">{querySetChangePhrase(change)}</span>,
        toHelp: null,
      })),
    })
  }
  const providers = [...new Set(modelRows.map(row => row.provider))]
    .sort((a, b) => providerDisplayName(a).localeCompare(providerDisplayName(b)))
  for (const provider of providers) {
    const latestServedIds = ownValue(served, provider)?.latestServedModelIds ?? null
    const rows = modelRows.filter(row => row.provider === provider)
    groups.push({
      key: providerDataKey(provider),
      label: providerDisplayName(provider),
      rows: rows.map((row, index) => {
        const notice = noticeRows.get(provider) === row ? pointerNotices.get(provider)!.text : null
        const help = [presetHelp(row, index === 0 ? latestServedIds : null), notice].filter(Boolean).join(' ')
        return {
          key: `${provider}-${row.at}-${row.reroute ? 'served' : 'set'}`,
          at: row.at,
          onOrBefore: row.onOrBefore,
          from: <ModelName state={row.from} from />,
          to: <ModelName state={row.to} />,
          toHelp: help || null,
        }
      }),
    })
  }
  const rowCount = groups.reduce((sum, group) => sum + group.rows.length, 0)

  const details: ReactNode[] = []
  for (const change of queryChanges) {
    if (change.added.length > 0) details.push(<>Added <strong>{day(change.at)}</strong>: {change.added.map(queryName).join(', ')}</>)
    if (change.removed.length > 0) details.push(<>Removed <strong>{day(change.at)}</strong>: {change.removed.map(queryName).join(', ')}</>)
  }
  // Model names left the legend, so a latest point that pools two models for
  // one engine is only said here.
  const latestDays = latest ? formatBucketDayRange(latest) : null
  for (const [provider, state] of Object.entries(latest ? readBucketModelEvidence(latest) ?? {} : {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (state.status === 'mixed' && latestDays) details.push(<><strong>{latestDays}</strong> point mixes {providerDisplayName(provider)} models: {formatMixedModels(state)}</>)
  }
  // A change inherited from before the window is dated "on or before" in the
  // table; its lower bound, the last sweep on the old model, is said here once
  // per bound rather than once per engine.
  const inherited = new Map<string, string[]>()
  for (const row of modelRows.filter(candidate => candidate.onOrBefore)) {
    const bound = row.anchorAt ? day(row.anchorAt) : ''
    inherited.set(bound, [...new Set([...(inherited.get(bound) ?? []), providerDisplayName(row.provider)])])
  }
  for (const [bound, engines] of inherited) {
    details.push(bound
      ? <>Changed before this date range, after the <strong>{bound}</strong> check: {joinWithAnd(engines)}</>
      : `Changed before this date range: ${joinWithAnd(engines)}`)
  }
  for (const entry of truncated) details.push(`${providerDisplayName(entry.provider)}: most recent ${entry.shown} of ${entry.total} changes`)
  for (const provider of incompleteHistory) details.push(`${providerDisplayName(provider)}: may be missing older changes`)
  // No row names the moving id, so the note gets a short bullet of its own
  // with the full explanation behind its ⓘ.
  for (const [provider, notice] of pointerNotices) {
    if (!noticeRows.has(provider)) {
      details.push(<span className="inline-flex items-center gap-1">{providerDisplayName(provider)}: no model updates on record<InfoTooltip text={notice.text} /></span>)
    }
  }

  if (rowCount === 0 && details.length === 0) return null
  // What every engine last answered with, as the old model evidence list said
  // whenever something changed. A real substitution also has its amber row.
  for (const [provider, entry] of Object.entries(served).sort(([a], [b]) => providerDisplayName(a).localeCompare(providerDisplayName(b)))) {
    // An older API sends no served ids; the recorded model stands in.
    const servedIds = (entry.latestServedModelIds as readonly string[] | undefined) ?? []
    const ids = servedIds.length > 0 ? servedIds.map(model => model.includes('/') ? formatModelName(model) : model).join(', ') : formatModelEvidence(entry.latestObservation.state)
    details.push(<>{providerDisplayName(provider)} last answered with <strong>{ids}</strong> on <strong>{day(observedInstant(entry.latestObservation.observedAt))}</strong></>)
  }

  // The Date column's ⓘ: what a date means, which sweep(s) the newest date
  // is, and the sweep before them, since the change happened in between.
  const instants = groups.flatMap(group => group.rows.map(row => row.at))
  let dateHelp = 'First check on the new model or query set.'
  if (instants.length > 0) {
    const newestDay = day(instants.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a)))
    const onNewestDay = [...new Set(instants.filter(at => day(at) === newestDay))].sort()
    const times = onNewestDay.map(at => formatSweepInstant(at, at))
    dateHelp += ` ${newestDay} = the ${joinWithAnd(times)} ${times.length === 1 ? 'check' : 'checks'}.`
    // The last sweep before the window, adjacent to its first sweep.
    const anchors = modelRows.flatMap(row => (row.anchorAt ? [row.anchorAt] : []))
    const windowAnchor = anchors.length > 0 ? anchors.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a)) : null
    const before = sweepBefore(onNewestDay[0]!, sweepTimes, buckets, windowAnchor)
    if (before) dateHelp += ` Check before: ${day(before)}.`
  }

  const summary = whatChangedSummary({ latest, queryChanges, modelRows }) ?? 'No changes in this date range'
  return (
    <details className="av-wc">
      <summary>
        <span className="av-card-title">Setup changes</span>
        <span className="av-wc-summary av-wc-when-closed">{summary}</span>
        <span className="av-wc-toggle">
          <span className="av-wc-when-closed">{rowCount > 0 ? `Show all ${rowCount}` : 'Details'} <span aria-hidden="true">▸</span></span>
          <span className="av-wc-when-open">Hide <span aria-hidden="true">▴</span></span>
        </span>
      </summary>
      <div className="av-wc-body">
        {rowCount > 0 ? (
          <>
            <div className="overflow-x-auto">
              <table className="av-change-table">
                <caption className="sr-only">Query and model changes, newest first</caption>
                <thead>
                  <tr>
                    <th scope="col"><span className="sr-only">Changed</span></th>
                    {/* Named "Date" outright: from its content the header would
                        carry the ⓘ's whole text onto every date cell. */}
                    <th scope="col" aria-label="Date"><span className="inline-flex items-center gap-1">Date<InfoTooltip text={dateHelp} /></span></th>
                    <th scope="col">From</th>
                    <th scope="col">To</th>
                  </tr>
                </thead>
                {groups.map(group => (
                  <tbody key={group.key}>
                    {group.rows.map((row, index) => (
                      <tr key={row.key}>
                        {index === 0
                          ? <th scope="row" className="av-engine">{group.label}</th>
                          : <td className="av-engine"><span className="sr-only">{group.label}</span></td>}
                        <td className="av-date">{row.onOrBefore ? `on or before ${unbroken(day(row.at))}` : unbroken(day(row.at))}</td>
                        {row.from === null ? null : <td>{row.from}</td>}
                        <td colSpan={row.from === null ? 2 : undefined}>
                          <span className="inline-flex items-center gap-1">{row.to}{row.toHelp ? <InfoTooltip text={row.toHelp} /> : null}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                ))}
              </table>
            </div>
            <Disclosure items={details} />
          </>
        ) : (
          <ul className="av-details-list">{details.map((item, index) => <li key={index}>{item}</li>)}</ul>
        )}
      </div>
    </details>
  )
}

/**
 * Name the affected engines up front and keep the selected and served model
 * names together. A substitution means the engine answered with a different
 * model from the one selected. A Perplexity preset never gets one (decision 5);
 * its served model shows in Setup changes instead.
 */
function SubstitutionRows({ substitutions }: { substitutions: ReturnType<typeof substitutedModels> }) {
  if (substitutions.length === 0) return null
  return (
    <details className="av-details text-copy-13">
      <summary className="text-caution">Model substitutions · {substitutions.map(({ provider }) => providerDisplayName(provider)).join(', ')}</summary>
      <ul className="space-y-1" aria-label="Model substitutions">
        {substitutions.map(({ provider, mismatch }) => (
          <li key={provider} className="av-amber-row border border-caution-800/60 bg-caution-950/20">
            <span className="av-engine">{providerDisplayName(provider)}</span>
            <span className="text-secondary">selected <ModelName state={mismatch.configured} /> · answered <ModelName state={mismatch.served} /></span>
            <span className="av-status text-caution-400">substituted</span>
          </li>
        ))}
      </ul>
    </details>
  )
}

function TrendTooltip({
  active,
  label,
  payload,
  metric,
  series,
  mode,
  buckets,
  basketChanges,
}: {
  active?: boolean
  label?: string | number
  payload?: TooltipPayloadItem[]
  series: readonly string[]
  metric: MetricChoice
  mode: TrendSeriesMode
  buckets: readonly MetricsBucket[]
  basketChanges: readonly BasketChangeEvent[]
}) {
  if (!active) return null
  const bucket = findBucket(buckets, label)
  if (!bucket) return null

  // The point's own query-set changes, timed: "3 queries added 5:59 AM".
  const range = readBucketObservedRange(bucket)
  const sameDayAs = range !== null && sameViewerDay(range.start, range.end) ? range.start : null
  const changes = basketChangesInBucket(bucket, basketChanges)
  const models = bucketModels(bucket)
  const head = (
    <>
      <p className="trend-tooltip-label">{formatBucketDateLabel(bucket)}</p>
      {changes.map(change => (
        <p key={change.at} className="trend-tooltip-detail trend-tooltip-note">
          {querySetChangePhrase(change)} {formatSweepInstant(change.at, sameDayAs)}
        </p>
      ))}
    </>
  )
  const modelLine = models.length > 0 && (
    <p className="trend-tooltip-detail trend-tooltip-models">
      {models.map((model, index) => <Fragment key={index}>{index > 0 ? '; ' : ''}<span className="whitespace-nowrap">{model}</span></Fragment>)}
    </p>
  )

  if (metric === 'mentionShare') {
    const projectMentions = bucket.mentionShare.projectMentionSnapshots
    const competitorMentions = bucket.mentionShare.competitorMentionSnapshots
    const denominator = projectMentions + competitorMentions
    return (
      <div className="trend-tooltip">
        {head}
        <div className="trend-tooltip-row">
          <span className="trend-tooltip-swatch trend-tooltip-swatch-ring" style={{ borderColor: MENTION_SHARE_COLOR }} aria-hidden="true" />
          <span className="trend-tooltip-name">{spokenMetricLabel('mentionShare', bucket.mentionShare.scope)}</span>
          <span className="trend-tooltip-value">{bucket.mentionShare.rate === null ? 'No mentions' : formatPercent(bucket.mentionShare.rate)}</span>
        </div>
        <p className="trend-tooltip-detail">
          {denominator > 0
            ? `You ${projectMentions} of ${denominator} tracked-brand mentions. Competitors ${competitorMentions}.`
            : 'No tracked-brand mentions in this point'}
        </p>
        {modelLine}
      </div>
    )
  }

  const items: TooltipPayloadItem[] = mode === 'byProvider'
    ? (payload ?? []).filter(item => item.dataKey !== undefined)
    : series.map(dataKey => ({ dataKey }))
  return (
    <div className="trend-tooltip">
      {head}
      {items.map((item, index) => {
        const provider = mode === 'byProvider' ? String(item.name ?? '') : null
        const key = provider ?? String(item.dataKey ?? '')
        // The API's rate for this point, not the chart row, which is rounded to the axis.
        const point = provider === null ? metricCounts(bucket, key === CITED_KEY ? 'cited' : metric) : providerMetricCount(bucket, provider, metric)
        if (!point) return null
        const color = item.color ?? seriesColor(key, index, provider !== null)
        return (
          <div key={`${key}-${index}`} className="trend-tooltip-block">
            <div className="trend-tooltip-row">
              <span className="trend-tooltip-swatch" style={{ backgroundColor: color }} aria-hidden="true" />
              <span className="trend-tooltip-name">{seriesLabel(key, provider !== null)}</span>
              <span className="trend-tooltip-value">{point.rate === null ? CITATION_NOT_MEASURED_TREND_COPY.value : formatPercent(point.rate)}</span>
              <span className="trend-tooltip-count">{pointCountText(point)}</span>
            </div>
          </div>
        )
      })}
      {modelLine}
    </div>
  )
}

function TrendDataSummary({
  buckets,
  metric,
  mode,
  series,
  label,
}: {
  buckets: readonly MetricsBucket[]
  metric: MetricChoice
  mode: TrendSeriesMode
  series: readonly string[]
  label: string
}) {
  // The wrapper hides the table, not `sr-only` on the table: a table box never
  // shrinks below its content, so it would ignore the 1px width and its nowrap
  // rows would push the page sideways on narrow screens.
  return (
    <div className="sr-only">
      <table>
        <caption>{label} trend data</caption>
        <thead>
          <tr>
            <th scope="col">Point</th>
            <th scope="col">Values</th>
          </tr>
        </thead>
        <tbody>
          {buckets.map(bucket => {
            let valueText: string
            if (metric === 'mentionShare') {
              const projectMentions = bucket.mentionShare.projectMentionSnapshots
              const competitorMentions = bucket.mentionShare.competitorMentionSnapshots
              const denominator = projectMentions + competitorMentions
              const scope = mentionShareScopeLabel(bucket.mentionShare.scope)
              valueText = denominator > 0
                ? `${formatPercent(bucket.mentionShare.rate)} mention share in ${scope}, ${projectMentions} of ${denominator} tracked-brand mentions were you`
                : `mention share undefined in ${scope}, no project or competitor brand mentions`
            } else if (mode === 'byProvider') {
              valueText = series.map(provider => {
                const counts = providerMetricCount(bucket, provider, metric)
                if (!counts) return `${providerDisplayName(provider)} no data`
                return `${providerDisplayName(provider)} ${spokenPoint(counts, metric)}`
              }).join('; ')
            } else {
              valueText = series.map(key => {
                const signal = key === CITED_KEY ? 'cited' : 'mentioned'
                return spokenPoint(metricCounts(bucket, signal), signal)
              }).join('; ')
            }
            const models = bucketModels(bucket)
            if (models.length > 0) valueText += `; models: ${models.join('; ')}`
            return (
              <tr key={bucket.startDate}>
                <th scope="row">{formatBucketDateLabel(bucket)}</th>
                <td>{valueText}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** The server's two independent rates share one time axis. Single-metric
 * views keep the engine breakdown and the full history of setup changes. */
export interface VisibilityTrendSectionProps {
  projectName: string
  competitors?: readonly NamedCompetitor[]
  /** Domain to curated aliases; part of the trend's cache key because aliases change mention share. */
  competitorAliases?: Readonly<Record<string, readonly string[]>>
  /** Latest completed answer-visibility logical-sweep revision from dashboard polling. */
  analyticsRevision?: string
  /** Query text as people wrote it, to name the stored (lowercase) keys of added and removed queries. */
  queryTexts?: readonly string[]
  /** The project's brand matcher, the same one the metrics route classifies queries with. */
  classifyQuery?: (queryText: string) => QueryClass | null
  /** Recent sweep times, probes excluded, to date the sweep before a change. */
  sweepTimes?: readonly string[]
  /**
   * The project tracks both branded and non-brand queries and has a brand name
   * to tell them apart: the card opens on non-brand with a class toggle.
   * All keeps the two denominators separate when the basket can be classified.
   */
  queryClassSplit?: boolean
  queryClass?: VisibilitySelectionState['queryClass']
  onQueryClassChange?: (value: VisibilitySelectionState['queryClass']) => void
  availableQueryClasses?: readonly VisibilitySelectionState['queryClass'][]
  mentionShareSummary?: ProjectCommandCenterVm['mentionShareSummary']
  projectLabel?: string
  domain?: string
  latestCheckAt?: string | null
  locations?: readonly { label: string }[]
  evidence?: readonly CitationInsightVm[]
  provider?: string
  onProviderChange?: (provider: string) => void
  location?: string
  onLocationChange?: (location: string) => void
  competitorsLink?: ReactNode
  hasPageTitle?: boolean
}

/** The server's two independent rates share one time axis. Single-metric
 * views keep the engine breakdown and the full history of setup changes. */
export function VisibilityTrendSection(props: VisibilityTrendSectionProps) {
  if (!isEmbed()) {
    return (
      <V8AiVisibilitySection
        mode="simple"
        projectName={props.projectName}
        projectLabel={props.projectLabel}
        domain={props.domain}
        latestCheckAt={props.latestCheckAt}
        locations={props.locations}
        evidence={props.evidence}
        queryClass={props.queryClass}
        onQueryClassChange={props.onQueryClassChange}
        availableQueryClasses={props.availableQueryClasses}
        queryClassSplit={props.queryClassSplit}
        competitors={props.competitors}
        analyticsRevision={props.analyticsRevision}
        provider={props.provider}
        onProviderChange={props.onProviderChange}
        location={props.location}
        onLocationChange={props.onLocationChange}
        competitorsLink={props.competitorsLink}
        hasPageTitle={props.hasPageTitle}
      />
    )
  }
  return <EmbeddedVisibilityTrendSection {...props} />
}

function EmbeddedVisibilityTrendSection({
  projectName,
  competitors = NO_COMPETITORS,
  competitorAliases,
  analyticsRevision = 'none',
  queryTexts = [],
  classifyQuery,
  sweepTimes = [],
  queryClassSplit = false,
  availableQueryClasses,
  mentionShareSummary,
  projectLabel,
  queryClass: selectedClass,
  onQueryClassChange,
}: VisibilityTrendSectionProps) {
  const [window, setWindow] = useState<MetricsWindow>('all')
  const embedded = isEmbed()
  const [localClass, setLocalClass] = useState<VisibilitySelectionState['queryClass']>('non-brand')
  // An embed reports every query together, with no class split.
  const activeClass = embedded ? 'all' : selectedClass ?? (queryClassSplit ? localClass : 'all')
  const embedNotesQuery = useProjectNotes(projectName, { clientVisible: true, enabled: embedded && Boolean(projectName) })

  // Clean Simple URLs can resolve to a narrower class than the URL default.
  usePublishAeroView(projectName, { view: 'visibility', selection: {
    ...visibilityReportFirstPageQuery({ measurementScope: 'project', queryClass: activeClass }), mode: 'simple',
  } })
  const unclassified = activeClass === 'unknown'
  const separateClasses = !embedded && activeClass === 'all' && (queryClassSplit || SPLIT_CLASSES.some(value => availableQueryClasses?.includes(value)))
  const classOptions = availableQueryClasses
    ? [...QUERY_CLASS_OPTIONS, { value: 'unknown' as const, label: 'Unclassified', description: 'Saved without a query class.' }]
        .filter(option => availableQueryClasses.includes(option.value))
    : QUERY_CLASS_OPTIONS
  const showsClassControl = !embedded && (availableQueryClasses ? classOptions.length > 1
    : !unclassified && (queryClassSplit || selectedClass === 'non-brand' || selectedClass === 'branded'))
  const [preferredChoice, setChoice] = useState<TrendView>('both')
  // The historical share series only exists for non-brand or unsplit baskets.
  // The metrics API keeps it class-specific even on an all-query read, so an
  // embed, which reports all queries, has none.
  const choice = preferredChoice === 'mentionShare' && (activeClass === 'branded' || embedded) ? 'both' : preferredChoice
  const both = choice === 'both'
  const metric: MetricChoice = choice === 'both' ? 'mentioned' : choice
  const requestedClass: QueryClassFilter = unclassified || metric === 'mentionShare' ? 'all' : activeClass
  // Selecting one signal opens its per-engine breakdown.
  const [mode, setMode] = useState<TrendSeriesMode>('byProvider')
  const [hiddenEngines, setHiddenEngines] = useState<string[]>([])
  const titleId = useId()
  const metricDescriptionId = useId()
  const metricsFrameKey = useMemo(() => competitorFrameKey(competitors.map(competitor => competitor.domain), competitorAliases), [competitors, competitorAliases])

  const metricsOptions = (queryClass: QueryClassFilter) => ({
    // The class rides last, so the frame key and revision keep their places.
    queryKey: ['analytics-metrics', projectName, window, metricsFrameKey, analyticsRevision, queryClass],
    queryFn: () => fetchAnalyticsMetrics(projectName, window, queryClass),
    // TanStack's structural sharing copies changed dictionaries by assignment,
    // dropping a provider named __proto__ on refresh.
    structuralSharing: false,
    staleTime: STATIC_VISIBILITY_STALE_MS,
  })
  const metricsQuery = useQuery({ ...metricsOptions(requestedClass), enabled: !unclassified && !separateClasses })
  const classMetrics = useQueries({ queries: separateClasses ? SPLIT_CLASSES.map(metricsOptions) : [] })
  // The Simple metrics endpoint has no unclassified instrument. A shared
  // link must never substitute the cached all-queries result.
  const data = unclassified || separateClasses ? null : metricsQuery.data ?? null
  const error = metricsQuery.error

  const effectiveMode: TrendSeriesMode = both || metric === 'mentionShare' ? 'overall' : mode
  const trend = useMemo(() => {
    if (!data) return null
    const primary = buildSelectedTrendRows(data, metric, effectiveMode)
    if (!both) return primary
    // Overall rows keep one entry per bucket, including nulls for missing sources.
    const cited = buildSelectedTrendRows(data, 'cited', 'overall')
    return { ...primary, rows: primary.rows.map((row, i) => ({ ...row, ...cited.rows[i] })) }
  }, [data, both, metric, effectiveMode])
  const modelAttribution = data ? readModelAttribution(data) : null
  // Only the in-window half may become chart markers. A change inherited from
  // the last sweep BEFORE the window has no in-window date to mark.
  const modelEvents = useMemo(
    () => partitionModelAttributionEvents(modelAttribution ?? {}),
    [modelAttribution],
  )
  const truncatedProviders = useMemo(
    () => truncatedProviderCounts(modelAttribution ?? {}),
    [modelAttribution],
  )
  const incompleteHistoryProviders = useMemo(
    () => Object.entries(modelAttribution ?? {})
      .filter(([, entry]) => entry.anchorUnavailable)
      .map(([provider]) => provider)
      .sort(),
    [modelAttribution],
  )
  const servedAttribution = useMemo(() => (data ? readServedModelAttribution(data) : {}), [data])
  const substitutions = useMemo(() => (data ? substitutedModels(readModelServiceMismatch(data)) : []), [data])
  const basketChanges = useMemo(() => (data ? readBasketChanges(data) : []), [data])
  const queryChanges = useMemo(() => (data ? querySetChanges(data) : []), [data])
  const modelRows = useMemo(
    () => modelChangeRows(modelAttribution ?? {}, servedAttribution),
    [modelAttribution, servedAttribution],
  )
  const modelPointers = useMemo(() => (data ? readModelPointerChanges(data) : {}), [data])
  // A recorded update is the banner above the readout. An engine on a moving
  // model id with none on record gets its own quieter note in Setup changes.
  // Both name engines as the rest of the page does ("OpenAI").
  const modelChangeNotice = useMemo(
    () => buildModelChangeNotice(modelPointers, { engineName: providerDisplayName }),
    [modelPointers],
  )
  const pointerNotices = useMemo(() => {
    const notices = new Map<string, { text: string; modelIds: readonly string[] }>()
    for (const [provider, entry] of Object.entries(modelPointers).sort(([a], [b]) => a.localeCompare(b))) {
      const notice = buildModelChangeNotice({ [provider]: entry }, { engineName: providerDisplayName })
      if (notice?.kind === 'no-known-change') notices.set(provider, { text: `${notice.text} ${notice.detail}`, modelIds: (entry.modelIds as readonly string[] | undefined) ?? [] })
    }
    return notices
  }, [modelPointers])
  const queryName = useMemo(() => {
    const names = new Map(queryTexts.map(text => [normalizeQueryText(text), text]))
    return (key: string) => names.get(normalizeQueryText(key)) ?? key
  }, [queryTexts])

  const byProviderMode = metric !== 'mentionShare' && effectiveMode === 'byProvider'
  const buckets = data?.buckets ?? []
  const last = buckets.at(-1)
  const signalLegend = useSignalLegend({
    mentioned: buckets.length > 0,
    cited: Boolean(data && citationMeasuredInWindow(data)),
  }, { mentioned: last?.mentionRate ?? null, cited: last?.citationRate ?? null }, `${requestedClass} queries`,
  buckets.length > 1 && buckets.every(bucket => bucket.mentionRate === bucket.citationRate))
  // The top-level scope survives an empty response. Falling back to non-brand
  // here would relabel an empty, unclassifiable project as classifiable.
  const mentionShareScope: MentionShareScope = buckets.at(-1)?.mentionShare.scope
    ?? data?.mentionShareScope
    ?? 'pooled'
  // Mention share's scope is shown in the headline too, so a cropped chart
  // still says which answers its share was measured in.
  const spokenLabel = spokenMetricLabel(metric, mentionShareScope)
  // The headline is the pooled rate of every answer, which no single engine
  // line matches, so in by-engine mode its dot takes no engine's color.
  const headlineDotColor = byProviderMode
    ? CHART_NEUTRAL.textDim
    : metric === 'cited' ? CHART_TONE.positive : metric === 'mentionShare' ? MENTION_SHARE_COLOR : CHART_SERIES_COLORS[1]!
  // The x-axis KEY stays `startDate` (monotonic, and what the setup-change
  // reference lines are positioned by), but the tick a reader sees is resolved
  // back to the bucket's real first sweep. A key that has no bucket gets no
  // label: better blank than a synthetic boundary printed as a date.
  const bucketTickFormatter = useMemo(() => {
    const labels = new Map(buckets.map(b => [b.startDate, formatBucketDateTick(b)]))
    return (value: string) => labels.get(String(value)) ?? ''
  }, [buckets])
  // The points the selected metric plots: mention share skips a point with no
  // tracked-brand mentions, and Cited a point with no answer whose sources were
  // checked, as the chart and the server's change do.
  const plottedBuckets = metric === 'mentionShare'
    ? buckets.filter(b => typeof b.mentionShare.rate === 'number' && Number.isFinite(b.mentionShare.rate))
    : metric === 'cited' ? buckets.filter(b => b.citationRate !== null) : buckets
  const latestPlotted = plottedBuckets.at(-1)
  // The API's rates behind the plotted points, since the chart rows are rounded
  // to the axis: the head formats these, so a rate under a tenth reads <0.1%.
  const plottedRates = data ? plottedMetricRates(data, metric) : []
  const latestRate = plottedRates.at(-1) ?? null
  // The change across the window is the server's own first-to-latest delta,
  // the same figure `canonry analytics` prints; nothing is subtracted here.
  // When the two points measured different query sets it is still shown, with
  // "(not the same queries)" beside it, never tone-coloured, and the reason in
  // Details.
  const windowChange = data ? metricWindowChange(data, metric) : null
  const shift = querySetShift(plottedBuckets, basketChanges)
  const sameQueries = showsChangeFigure(shift, metric, mentionShareScope, classifyQuery)
  const pointChange = latestRate !== null && windowChange !== null
    ? formatPointDelta(windowChange.delta)
    : null
  const changeQualified = pointChange !== null && !sameQueries
  const competitorCount = competitors.length

  const trendDetails: ReactNode[] = []
  if (embedded && !error) {
    for (const { provider, mismatch } of substitutions) {
      trendDetails.push(<>{providerDisplayName(provider)} answered with <ModelName state={mismatch.served} />. The check requested <ModelName state={mismatch.configured} />.</>)
    }
  }
  if (latestRate !== null && latestPlotted) {
    trendDetails.push(<>{both ? 'Latest mentioned' : 'Latest point'}: <strong>{bucketBase(latestPlotted, metric)}</strong></>)
    if (both) trendDetails.push(<>Latest cited: <strong>{bucketBase(latestPlotted, 'cited')}</strong></>)
  }
  if (latestPlotted && windowChange !== null && shift && !sameQueries) trendDetails.push(notSameQueriesReason(shift, latestPlotted, basketChanges))
  // One point has no change figure to withhold, but it can still pool sweeps
  // of two query sets. Said unless the metric reads past that change, as mention
  // share does when only branded queries moved.
  if (latestPlotted && plottedBuckets.length === 1) {
    const mix = pointMixPhrase(latestPlotted, basketChanges)
    if (mix && !showsChangeFigure(pointQuerySetShift(latestPlotted, basketChanges), metric, mentionShareScope, classifyQuery)) trendDetails.push(mix)
  }
  if (pointChange !== null && plottedBuckets[0]) {
    const base = formatBucketDayRange(plottedBuckets[0])
    if (base) trendDetails.push(<>Base: <strong>{base}</strong> point</>)
  }
  if (byProviderMode && latestRate !== null) {
    // Cited pools only the answers whose sources were checked.
    const pooled = metric === 'cited' && latestPlotted && latestPlotted.citationNotMeasured > 0 ? 'all answers with sources' : 'all answers'
    trendDetails.push(<><strong>{formatPercent(latestRate)}</strong> pools {pooled}; not an average of engines</>)
  }

  // One marker per point where the setup changed: an in-window model change,
  // or a query-set change first measured inside that point.
  const markerKeys = [...new Set([
    ...modelEvents.buckets.map(entry => entry.bucketStartDate),
    ...buckets.filter(bucket => basketChangesInBucket(bucket, basketChanges).length > 0).map(bucket => bucket.startDate),
  ])].sort()

  // Outside embeds, the figure names its class once. Without the class control the label shows
  // it ("Mentioned · all queries"), and mention share's label carries its scope;
  // only beside the control, where the label is the bare metric, does the value
  // add the class for a screen reader.
  const readout = latestRate !== null && latestPlotted && (
    <div className="visibility-trend-current">
      <span className="visibility-trend-current-dot" style={{ backgroundColor: headlineDotColor }} aria-hidden="true" />
      <span className="visibility-trend-current-label">{spokenLabel}{!embedded && !showsClassControl && metric !== 'mentionShare' ? ` · ${requestedClass} queries` : ''}</span>
      <span className="visibility-trend-current-value">{formatPercent(latestRate)}{showsClassControl && metric !== 'mentionShare' ? <span className="sr-only"> · {requestedClass} queries</span> : null}</span>
      {trend?.rows.length === 1 && <InfoTooltip text="This view has one measurement point. A trend needs at least two comparable points." placement="bottom" />}
      {pointChange !== null && (
        <span className={`visibility-trend-current-delta ${changeQualified ? 'text-muted' : POINT_CHANGE_TONE[pointChange.direction]}`}>
          {pointChangeWords(pointChange)}
        </span>
      )}
      {changeQualified && shift ? <InfoTooltip tone="caution" label={QUERIES_CHANGED_LABEL} text={notSameQueriesSummary(shift)} /> : null}
    </div>
  )

  // Unlike the single-metric view (last plotted point), every cell here
  // describes the same latest check. Never backfill an unmeasured rate.
  const ranking = !embedded && mentionShareSummary && (mentionShareSummary.scope !== 'pooled' || activeClass === 'all')
    && !unclassified && !error && both && (last || metricsQuery.isLoading)
    ? latestRanking(mentionShareSummary, projectLabel || projectName, competitorNamer(competitors), activeClass === 'branded')
    : undefined
  const pending = !unclassified && metricsQuery.isLoading && !data
  const showShare = !embedded && !ranking && competitorCount > 0 && requestedClass !== 'branded'
  const comparisonBase = both && windowChange && buckets[0] ? formatBucketDayRange(buckets[0]) : null
  const headline = (signal: MetricChoice) => {
    if (!last || !data) return null
    const rate = signal === 'mentionShare' ? last.mentionShare.rate : metricCounts(last, signal).rate
    const plotted = signal === 'mentionShare' ? buckets.filter(bucket => bucket.mentionShare.rate !== null)
      : signal === 'cited' ? buckets.filter(bucket => bucket.citationRate !== null) : buckets
    const change = rate === null ? null : metricWindowChange(data, signal)
    const delta = change ? formatPointDelta(change.delta) : null
    const changed = querySetShift(plotted, basketChanges)
    const qualified = !showsChangeFigure(changed, signal, mentionShareScope, classifyQuery)
    const since = plotted[0] && formatBucketDayRange(plotted[0])
    const share = signal === 'mentionShare'
    const Direction = delta?.direction === 'up' ? ArrowUpRight : ArrowDownRight
    return <div className={share ? 'min-w-0 max-sm:flex max-sm:flex-wrap max-sm:items-baseline max-sm:gap-x-1.5 max-sm:gap-y-1 sm:space-y-1.5' : 'min-w-0 space-y-1 sm:space-y-1.5'}>
      <dt className="flex items-center gap-1 text-label-14 text-secondary">
        <span className="visibility-trend-current-label text-label-14">
          {share && requestedClass === 'non-brand' && mentionShareScope === 'non-brand'
            ? <>{metricLabel(signal)}<span className="max-sm:sr-only"> in {mentionShareScopeLabel(mentionShareScope)}</span></>
            : spokenMetricLabel(signal, mentionShareScope)}
          {!embedded && !showsClassControl && !share ? ` · ${requestedClass} queries` : ''}
        </span>
        {signal === 'mentioned' && buckets.length === 1 && <InfoTooltip text="This view has one measurement point. A trend needs at least two comparable points." placement="bottom" />}
      </dt>
      <dd className="flex flex-wrap items-center gap-x-1.5 gap-y-1 sm:gap-x-2">
        {rate === null
          ? <span className="text-label-18 text-secondary">{signal === 'mentionShare' ? 'No mentions' : CITATION_NOT_MEASURED_TREND_COPY.value}</span>
          : <span className={`visibility-trend-current-value sm:text-heading-32 ${share ? 'max-sm:text-heading-16' : ''}`}>{formatPercent(rate)}{showsClassControl && !share && <span className="sr-only"> · {requestedClass} queries</span>}</span>}
        {delta && <span className={`text-label-13 tabular-nums ${qualified ? 'text-secondary' : POINT_CHANGE_TONE[delta.direction]}`}>
          {delta.direction === 'none' ? REPORT_CHANGE_COPY.none : <>
            <Direction aria-hidden="true" size={14} className="mr-0.5 inline-block align-text-bottom" />
            <span className="sr-only">{delta.direction === 'up' ? 'Up ' : 'Down '}</span>{delta.magnitude} pts
          </>}{since && <span className={since === comparisonBase ? 'sr-only' : undefined}>{` since ${since}`}</span>}
        </span>}
      </dd>
      <dd className="text-copy-13 tabular-nums text-secondary">
        {signal === 'mentionShare' && rate === null ? 'No tracked brands mentioned' : bucketBase(last, signal)}
        {signal === 'cited' && rate !== null && last.citationNotMeasured > 0 && ` · ${last.citationNotMeasured} not measured`}
      </dd>
      {delta && qualified && changed && <dd><InfoTooltip tone="caution" label={QUERIES_CHANGED_LABEL} text={notSameQueriesSummary(changed)} /></dd>}
    </div>
  }

  const chartClass = metric === 'mentionShare' ? mentionShareScope === 'non-brand' ? 'non-brand' : 'all' : requestedClass
  const controls = (
    <div className="visibility-trend-controls">
      {showsClassControl && <SegmentedRadioGroup options={classOptions} value={activeClass} onChange={onQueryClassChange ?? setLocalClass} label="Query type" />}
      {!unclassified && !separateClasses && !both && metric !== 'mentionShare' && (
        <SegmentedRadioGroup options={MODE_OPTIONS} value={mode} onChange={setMode} label="Series" />
      )}
      {!unclassified && <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:ml-auto sm:w-auto sm:justify-end">
        {comparisonBase && <span className="text-copy-13 text-secondary">Change since {comparisonBase}</span>}
        <label className="visibility-select max-sm:order-first">
          <CalendarDays aria-hidden="true" size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-secondary" />
          <select aria-label="Time window" className="visibility-trend-select pl-9" value={window} onChange={event => setWindow(event.target.value as MetricsWindow)}>
            {WINDOW_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
          <ChevronDown size={14} aria-hidden="true" />
        </label>
      </div>}
    </div>
  )

  if (separateClasses) {
    const nonBrandRanking = mentionShareSummary?.scope === 'non-brand'
      ? latestRanking(mentionShareSummary, projectLabel || projectName, competitorNamer(competitors), false) : undefined
    return <div className="visibility-trend-stack">
      {controls}
      <ReportFrame className="visibility-frame" comparison={nonBrandRanking && <ShareComparison ranking={nonBrandRanking} />}>
        <table className="w-full table-fixed text-left text-copy-14 tabular-nums [overflow-wrap:anywhere]">
          <caption className="mb-4 text-left text-heading-16 text-heading">Latest results by query type</caption>
          <thead><tr>{['Query type', 'Mentioned', 'Cited'].map(label => <th key={label} scope="col" className="pb-2 text-label-13 text-secondary">{label}</th>)}</tr></thead>
          <tbody>{classMetrics.map((read, index) => {
            const queryClass = SPLIT_CLASSES[index]!
            const mismatch = read.data && read.data.queryClass !== queryClass
            const latest = !mismatch && !read.isError ? read.data?.buckets.at(-1) : undefined
            if (read.isSuccess && !mismatch && !latest && availableQueryClasses && !availableQueryClasses.includes(queryClass)) return null
            return <tr key={queryClass} className="border-t border-default align-top">
              <th scope="row" className="py-3 pr-2 text-label-14">{REPORT_CLASS_LABEL[queryClass]}{' '}
                {latest && <span className="block text-copy-13 text-secondary">{formatBucketDateLabel(latest)}</span>}
              </th>
              {read.isError || mismatch ? <td colSpan={2} className="py-3">
                <span role="alert">{read.isError ? extractErrorMessage(read.error) : 'The result has a different query type.'}</span>
                <Button type="button" variant="outline" disabled={read.isFetching} onClick={() => { void read.refetch() }}>Retry {queryClass} results</Button>
              </td> : !latest ? <td colSpan={2} className="py-3 text-secondary">{read.isPending ? 'Loading…' : 'No answers in this window.'}</td>
                : (['mentioned', 'cited'] as const).map(signal => {
                  const { rate } = metricCounts(latest, signal)
                  return <td key={signal} className="py-3 pr-1">
                    {rate === null ? CITATION_NOT_MEASURED_TREND_COPY.value : <>
                      <span className="text-heading-16">{formatPercent(rate)}{' '}<span className="sr-only">· {queryClass} queries</span></span>{' '}
                      <span className="block text-copy-13 text-secondary">{bucketBase(latest, signal)}
                        {signal === 'cited' && latest.citationNotMeasured > 0 && ` · ${latest.citationNotMeasured} not measured`}
                      </span>
                    </>}
                  </td>
                })}
            </tr>
          })}</tbody>
        </table>
      </ReportFrame>
    </div>
  }

  let body: React.ReactNode
  if (unclassified) {
    body = <div className="flex flex-wrap items-center gap-3 text-copy-14 text-secondary">
      No separate trend is available for unclassified queries. Check Query evidence for saved answers.
      {!showsClassControl && onQueryClassChange && <Button type="button" variant="outline" onClick={() => onQueryClassChange('all')}>Show all queries</Button>}
    </div>
  } else if (error) {
    body = <div role="alert" className="flex flex-wrap items-center gap-3 text-copy-14 text-negative">
      {extractErrorMessage(error)}
      <Button type="button" variant="outline" disabled={metricsQuery.isFetching} onClick={() => { void metricsQuery.refetch() }}>Retry trend</Button>
    </div>
  } else if (metricsQuery.isLoading && !data) {
    body = <div className="visibility-trend-chart mb-9 rounded-md bg-surface-inset motion-safe:animate-pulse" aria-hidden="true" />
  } else if (metric === 'mentionShare' && competitorCount === 0) {
    body = <p className="text-copy-14 text-secondary">Add tracked competitors to measure mention share over time.</p>
  } else if (!data || !trend) {
    body = null
  } else {
    const { rows, hasData } = trend
    const measuredEngines = byProviderMode
      ? trend.series.filter(key => latestProviderRate(data, key, metric) !== null) : []
    const activeEngines = measuredEngines.filter(key => !hiddenEngines.includes(key))
    // A changed window can remove every previously checked engine.
    const engineSeries = activeEngines.length ? activeEngines : measuredEngines
    const hidden = activeEngines.length ? hiddenEngines : []
    const series = both ? signalLegend.keys.map(key => key === 'cited' ? CITED_KEY : MENTIONED_KEY)
      : byProviderMode ? engineSeries : trend.series
    const chartLabel = both ? series.map(key => seriesLabel(key, false)).join(' and ') : spokenLabel
    // Keep unmeasured engines in the accessible readout, too. The chart
    // alone cannot distinguish a missing result from a missing engine.
    const tableSeries = byProviderMode ? trend.series.filter(key => !hidden.includes(key)) : series
    if (!hasData) {
      body = (
        <p className="text-copy-14 text-secondary">
          {metric === 'mentionShare'
            ? `No answer-text brand mentions for you or tracked competitors in ${mentionShareScopeLabel(mentionShareScope)} in this window yet.`
            : embedded ? 'No full checks for these queries in this period. Saved answers appear under Query evidence.'
            : requestedClass !== 'all'
              ? `No ${requestedClass} answers in this window.`
              : isDashboardManagedSweeps() ? MANAGED_SWEEPS_COPY : 'Run a check to start tracking citations and mentions over time.'}
        </p>
      )
    } else if (metric === 'cited' && !citationMeasuredInWindow(data)) {
      // Answers exist, but every one came from an engine without sources:
      // there is no cited point to draw, and a line at 0% would be a miss.
      body = <p className="text-copy-14 text-secondary">{CITATION_NOT_MEASURED_TREND_COPY.window}</p>
    } else if (embedded && rows.length === 1 && latestPlotted) {
      body = <div className="space-y-2 text-copy-14 text-secondary">
        {/* The latest values already sit above the chart in the combined view. */}
        {!both && (byProviderMode && series.length > 0 ? <ul className="flex flex-wrap gap-x-5 gap-y-1">
          {series.map(provider => {
            const point = providerMetricCount(latestPlotted, provider, metric)
            return point && <li key={provider}>{providerDisplayName(provider)} · {spokenPoint(point, metric)}</li>
          })}
        </ul> : <p>{bucketBase(latestPlotted, metric)}</p>)}
        <p>This period has one data point. A trend needs two comparable points.</p>
      </div>
    } else if (byProviderMode && series.length === 0) {
      body = (
        <p className="text-copy-14 text-secondary">
          No per-engine breakdown for this data yet. Switch to <span className="text-strong">All engines</span> to see the trend.
        </p>
      )
    } else {
      const classPhrase = requestedClass !== 'all' ? ` in ${requestedClass} answers` : ''
      const srSummary = `${spokenLabel} rate${classPhrase} across ${rows.length} ${rows.length === 1 ? 'check' : 'checks'}. Latest ${latestRate === null ? (metric === 'mentionShare' ? 'no mentions' : 'not measured') : formatPercent(latestRate)}${
        pointChange !== null ? `, ${spokenPointChange(pointChange)}${changeQualified ? ', not the same queries' : ''}` : ''
      }.`
      const embedNotes = embedNotesQuery.data?.notes ?? []
      const firstRowDay = rows[0]?.date ? String(rows[0].date) : undefined
      const lastRowDay = rows.at(-1)?.date ? String(rows.at(-1)!.date) : undefined
      const embedNotesInRange = firstRowDay && lastRowDay
        ? embedNotes.filter(note => note.occurredOn > firstRowDay.slice(0, 10) && note.occurredOn <= lastRowDay.slice(0, 10))
        : []
      const setupItems: WhyListItem[] = markerKeys.map(key => {
        const bucket = findBucket(buckets, key)
        const label = bucket ? formatBucketDateLabel(bucket) : formatChartDateLabel(key)
        return { key: `setup-${key}`, label, detail: 'Setup changed' }
      })
      body = (
        <>
          <p className="sr-only">{srSummary}</p>
          <TrendDataSummary buckets={buckets} metric={metric} mode={effectiveMode} series={tableSeries} label={chartLabel} />
          <div
            className="visibility-plot visibility-trend-chart"
            role="img"
            aria-label={`${chartLabel} trend chart over ${rows.length} ${rows.length === 1 ? 'point' : 'points'}`}
          >
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart accessibilityLayer data={rows} margin={VISIBILITY_MARGIN}>
                <VisibilityAxes axis={{ key: 'date', values: rows.map(row => row.date), label: bucketTickFormatter }} />
                {!byProviderMode && series[0] && <VisibilityArea dataKey={series[0]} color={seriesColor(series[0], 0, false)} />}
                <RechartsTooltip
                  isAnimationActive={false}
                  cursor={{ stroke: CHART_AXIS_STROKE, strokeWidth: 1 }}
                  content={<TrendTooltip series={series} metric={metric} mode={effectiveMode} buckets={buckets} basketChanges={basketChanges} />}
                />
                {embedNotesInRange.length > 0 && (
                  <TeamNoteMarkers
                    notes={embedNotesInRange}
                    axisType="date"
                    resolveX={(note) => {
                      const match = rows.find(row => String(row.date).slice(0, 10) >= note.occurredOn)
                      return match ? String(match.date) : lastRowDay
                    }}
                  />
                )}
                {markerKeys.map(key => (
                  <ReferenceLine
                    key={`setup-change-${key}`}
                    x={key}
                    stroke={SETUP_CHANGE_COLOR}
                    strokeDasharray="4 4"
                    strokeWidth={1.5}
                    ifOverflow="extendDomain"
                  />
                ))}
                {series.map(key => {
                  const color = seriesColor(key, trend.series.indexOf(key), byProviderMode)
                  // Rows keep engine values under a prefixed key; the name stays the engine.
                  const dataKey = byProviderMode ? providerDataKey(key) : key
                  const dashed = !byProviderMode && (key === MENTION_SHARE_KEY || key === CITED_KEY)
                  return <Line
                    key={dataKey}
                    type="linear"
                    dataKey={dataKey}
                    name={key}
                    stroke={color}
                    strokeDasharray={dashed ? '6 4' : undefined}
                    strokeWidth={byProviderMode ? 2 : 2.25}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    dot={visibilityDot(color, dashed)}
                    activeDot={{ r: 4, strokeWidth: 2, stroke: ACTIVE_DOT_RING }}
                    connectNulls
                    isAnimationActive={false}
                  />
                })}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          {both && signalLegend.legend}
          {/* Per-engine key with each line's most recent value. Model names
              live in Setup changes and the point tooltips, not here. */}
          {byProviderMode && series.length > 0 && (
            <ul className="visibility-legend" aria-label="Engines">
              {trend.series.map((key, i) => {
                const rate = latestProviderRate(data, key, metric)
                return (
                  <li key={key} className="min-w-0">
                    <label className="visibility-series">
                      <SeriesCheckbox label={seriesLabel(key, true)} color={seriesColor(key, i, true)}
                        checked={engineSeries.includes(key)} disabled={rate === null || (engineSeries.length === 1 && engineSeries.includes(key))}
                        onChange={checked => setHiddenEngines(checked ? hidden.filter(engine => engine !== key) : [...hidden, key])} />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{seriesLabel(key, true)}</span>
                      {rate !== null
                        ? <span className="text-label-13-strong tabular-nums text-primary">{formatPercent(rate)}</span>
                        : metric === 'cited' && providerCitationNotMeasured(data, key) && <span className="text-label-13-strong tabular-nums text-primary">{CITATION_NOT_MEASURED_TREND_COPY.value}</span>}
                    </label>
                  </li>
                )
              })}
            </ul>
          )}
          {markerKeys.length > 0 && (
            <p className="visibility-trend-key"><span className="visibility-trend-key-swatch" aria-hidden="true" />Setup changed</p>
          )}
          {setupItems.length > 0 && (
            <div className="mt-3 sm:hidden"><WhyList items={setupItems} ariaLabel="Changes" /></div>
          )}
          {embedNotesInRange.length > 0 && (
            <div className="mt-3"><WhyList items={teamNotesToWhyItems(embedNotesInRange)} ariaLabel="Team notes" /></div>
          )}
        </>
      )
    }
  }

  return (
    <div className="visibility-trend-stack">
      {(!unclassified || showsClassControl) && controls}
      <section className="visibility-trend" aria-labelledby={titleId}>
        <div className="sr-only"><h2 id={titleId} className="av-card-title">AI answers over time</h2></div>
        <ReportFrame className="visibility-frame" comparison={ranking && (pending
          ? <ComparisonPlaceholder />
          : <ShareComparison key={activeClass} ranking={ranking} />)}>
          <div className="visibility-trend-body" aria-busy={pending}>
            {!unclassified && <div className="visibility-panel-heading">
              <div>
                <div className="flex items-center gap-1">
                  <h3 className="text-heading-16 text-heading">
                    <TrendHeading label={chartClass === 'all' ? 'All queries' : REPORT_CLASS_LABEL[chartClass]} selected={showsClassControl && chartClass === activeClass} />
                  </h3>
                  <InfoTooltip text={trendTitleHelp(embedded ? undefined : mentionShareScope)} />
                </div>
                {latestPlotted ? <p className="av-card-meta">Latest point · {formatBucketDateLabel(latestPlotted)}</p> : null}
              </div>
              <label className="visibility-select">
                <select aria-label="Metric" aria-describedby={metricDescriptionId} className="visibility-trend-select" value={choice} onChange={event => setChoice(event.target.value as TrendView)}>
                  {METRIC_OPTIONS.filter(option => option.value !== 'mentionShare' || (activeClass !== 'branded' && !embedded)).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
                <ChevronDown size={14} aria-hidden="true" />
              </label>
              <span id={metricDescriptionId} className="sr-only">{METRIC_OPTIONS.find(option => option.value === choice)?.description}</span>
            </div>}
            {/* Above the readout. Whoever is about to send that number to a
                client has to meet the caveat BEFORE they read it. Tinted, not
                alarming: nothing is broken, the reading just needs care. */}
            {modelChangeNotice?.kind === 'change' && (
              <p className="mb-3 rounded-md border border-caution-800/60 bg-caution-950/20 px-3 py-2 text-copy-13 text-secondary">
                {modelChangeNotice.text}
              </p>
            )}
            {pending && both && <div aria-hidden="true" className="mb-3 flex h-[5.625rem] gap-8 motion-safe:animate-pulse">
              <div className="w-1/3 rounded-md bg-surface-inset" /><div className="w-1/3 rounded-md bg-surface-inset" />
            </div>}
            {both && last ? <dl className={`visibility-trend-headlines ${showShare ? 'max-sm:[&>div:last-child]:col-span-2 sm:grid-cols-3' : ''}`} aria-label={`Latest results · ${requestedClass} queries`}>
              {headline('mentioned')}
              {headline('cited')}
              {showShare && headline('mentionShare')}
            </dl> : readout}
            <div className="min-w-0">{body}</div>
          </div>
        </ReportFrame>
        <Disclosure items={trendDetails} />
        {data && !error && !embedded && <SubstitutionRows substitutions={substitutions} />}
      </section>
      {data && !error ? (
        <WhatChanged
          buckets={buckets}
          queryChanges={queryChanges}
          modelRows={modelRows}
          served={servedAttribution}
          pointerNotices={pointerNotices}
          truncated={truncatedProviders}
          incompleteHistory={incompleteHistoryProviders}
          queryName={queryName}
          sweepTimes={sweepTimes}
        />
      ) : null}
    </div>
  )
}
