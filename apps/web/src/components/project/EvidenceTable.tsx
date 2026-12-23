import type { VisibilitySelectionState } from '../../lib/measurement-view-url.js'
import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, SlidersHorizontal } from 'lucide-react'
import {
  CitationStates,
  ComputedTransitions,
  formatModelName,
  hostOf,
  MentionStates,
  normalizeQueryText,
  openRouterRouteModel,
  type QueryClass,
} from '@canonry/canonry-contracts'

import { Button } from '../ui/button.js'
import { AnswerSignal } from '../shared/AnswerSignal.js'
import { CitationBadge } from '../shared/CitationBadge.js'
import {
  DataTablePagination,
  DataTableSearch,
  ShowMoreRows,
  useClientTable,
} from '../shared/DataTableControls.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { MergedSources, SourceLink } from '../shared/SourceLink.js'
import { AnswerMarkdown } from '../shared/AnswerMarkdown.js'
import { ActionMenu } from '../shared/ActionMenu.js'
import { SentimentControls, SentimentHeadlines, SentimentQueryScore, SentimentAnswerOutcome, useSentimentConfigured } from './SentimentSection.js'
import { CitationTimeline, mergeProviderHistories } from './CitationTimeline.js'
import { useDrawer } from '../../hooks/use-drawer.js'
import { usePageChoice } from '../../hooks/use-page-choice.js'
import { isEmbed } from '../../api.js'
import { companiesNamed, companyKey } from '../../lib/companies-named.js'
import { formatSweepDay } from '../../lib/format-helpers.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { competitorHighlightTerms, type HighlightTermGroup } from '../../lib/highlight.js'
import { CITATION_NOT_MEASURED } from '../../lib/citation-not-measured-copy.js'
import { queryCitationState } from '../../lib/query-citation-state.js'
import { mentionDisplayStatus, type MentionDisplayStatus } from '../../lib/mention-display-status.js'
import type { CitationInsightVm, CitationState, PendingReason, RunHistoryPoint } from '../../view-models.js'

export type CoverageMode = 'citations' | 'mentions'
type Density = 'compact' | 'detailed'
type QueryClassSelection = 'all' | QueryClass | 'unclassified'
export type QueriesFilterTab = 'all' | 'lost' | 'gained' | 'not-mentioned' | 'not-cited'

export const QUERIES_TAB_JUMP_EVENT = 'canonry:queries-tab-jump'

export function dispatchQueriesTabJump(tab: QueriesFilterTab): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<{ tab: QueriesFilterTab }>(QUERIES_TAB_JUMP_EVENT, { detail: { tab } }))
}

// Reflow at the pane width, keeping one set of interactive rows.
const NARROW_ROW = '@max-[48rem]:grid @max-[48rem]:grid-cols-2 @max-[48rem]:items-center @max-[48rem]:border-b @max-[48rem]:border-default @max-[48rem]:py-2 @max-[48rem]:[&>td]:min-w-0 @max-[48rem]:[&>td]:border-0 @max-[48rem]:[&>td]:px-1 @max-[48rem]:[&>td]:py-1'
const QUERY_CELL = 'evidence-query-cell @max-[48rem]:col-span-full @max-[48rem]:w-full [overflow-wrap:anywhere]'
type SignalTone = 'positive' | 'negative' | 'neutral' | 'pending'

const INITIAL_VISIBLE_QUERIES = 10
const SHOW_MORE_QUERIES_STEP = 100

export interface EvidenceSignalSummary {
  key: CoverageMode
  label: string
  tone: SignalTone
  /** Both checks measured the signal and agreed on presence. */
  unchanged?: true
}

interface EvidenceGroup {
  key: string
  phrase: string
  queryClass: QueryClass | null
  location: string | null
  items: CitationInsightVm[]
  rawItems: CitationInsightVm[]
}

const ANSWER_PREVIEW_MAX = 320
/** What an opened query with no answer says, by why it has none. */
const PENDING_SENTENCE: Record<PendingReason, string> = {
  'no-check-yet': 'This query is saved. Answers will appear after the first check.',
  'not-asked-yet': 'Not checked yet. Answers will appear after the next check.',
  'not-in-latest-check': 'No answer in the latest check.',
}

export function queryClassLabel(queryClass: QueryClass | null): string {
  return queryClass === 'branded' ? 'Branded' : queryClass === 'non-brand' ? 'Non-brand' : 'Unclassified'
}

/** Rows read Non-brand first, then Branded, then anything the project could not classify. */
export function queryClassRank(queryClass: QueryClass | null): number {
  return queryClass === 'non-brand' ? 0 : queryClass === 'branded' ? 1 : 2
}

/** Consecutive rows of one class, so each class gets its own labelled row group. */
function classRuns<T extends { queryClass: QueryClass | null }>(rows: readonly T[]): Array<{ queryClass: QueryClass | null; rows: T[] }> {
  const runs: Array<{ queryClass: QueryClass | null; rows: T[] }> = []
  for (const row of rows) {
    const last = runs.at(-1)
    if (last && last.queryClass === row.queryClass) last.rows.push(row)
    else runs.push({ queryClass: row.queryClass, rows: [row] })
  }
  return runs
}

function evidenceGroupSearchText(group: EvidenceGroup): string {
  return group.phrase
}

/** Only measured mentions get a positive or negative dot in the shared timeline. */
function deriveStateForMode(citationState: string, mention: MentionDisplayStatus, mode: CoverageMode): CitationState {
  if (mode === 'citations') return citationState as CitationState
  if (mention === MentionStates.mentioned) return CitationStates.cited
  if (mention === MentionStates['not-mentioned']) return CitationStates['not-cited']
  return 'pending'
}

function statusLabelForMode(state: CitationState, mode: CoverageMode): string {
  if (mode === 'mentions') {
    switch (state) {
      case 'cited': return 'Mentioned'
      case 'not-cited': return 'Not mentioned'
      case 'pending': return 'Pending'
      case 'emerging': return 'Newly mentioned'
      case 'lost': return 'No longer mentioned'
    }
  }
  switch (state) {
    case 'cited': return 'Cited'
    case 'not-cited': return 'Not cited'
    case 'not-measured': return CITATION_NOT_MEASURED.label
    case 'lost': return 'Lost'
    case 'emerging': return 'Emerging'
    case 'pending': return 'Pending'
  }
}

function projectItemsForMode(items: CitationInsightVm[], mode: CoverageMode): CitationInsightVm[] {
  return items.map(item => projectItemForMode(item, mode))
}

function projectItemForMode(item: CitationInsightVm, mode: CoverageMode): CitationInsightVm {
  if (mode === 'citations') return item
  return {
    ...item,
    citationState: deriveStateForMode(item.citationState, mentionDisplayStatus(item), mode),
    runHistory: historyForMode(item.runHistory, mode),
  }
}

function historyForMode(history: RunHistoryPoint[], mode: CoverageMode): RunHistoryPoint[] {
  if (mode === 'citations') return history
  return history.map(point => ({
    ...point,
    citationState: deriveStateForMode(point.citationState, mentionDisplayStatus(point), mode),
  }))
}

/** Use the same measured answers for the count and for comparing checks. */
function measuredSignal(point: { citationState: string }): boolean {
  return point.citationState === CitationStates.cited || point.citationState === CitationStates['not-cited']
    || point.citationState === ComputedTransitions.emerging || point.citationState === ComputedTransitions.lost
}

function summarizeProjectedSignalHistory(projected: RunHistoryPoint[], mode: CoverageMode): EvidenceSignalSummary {
  const subject = mode === 'mentions' ? 'mention' : 'citation'
  const subjectCap = mode === 'mentions' ? 'Mention' : 'Citation'
  const current = projected.at(-1)
  if (current?.citationState === CitationStates['not-measured']) {
    return { key: mode, label: CITATION_NOT_MEASURED.signal, tone: 'neutral' }
  }
  if (!current || !measuredSignal(current)) {
    return { key: mode, label: `${subjectCap} pending`, tone: 'pending' }
  }
  const measured = projected.filter(measuredSignal)

  const latest = current.citationState
  const previous = measured.length >= 2 ? measured[measured.length - 2]!.citationState : null
  const isPresent = latest === CitationStates.cited || latest === ComputedTransitions.emerging
  const wasPresent = previous === CitationStates.cited || previous === ComputedTransitions.emerging

  if (latest === ComputedTransitions.lost || (previous !== null && wasPresent && !isPresent)) {
    return { key: mode, label: `Lost ${subject}`, tone: 'negative' }
  }
  if (latest === ComputedTransitions.emerging || (previous !== null && !wasPresent && isPresent)) {
    return { key: mode, label: `New ${subject}`, tone: 'positive' }
  }
  if (previous === null && isPresent) {
    return { key: mode, label: `First ${subject}`, tone: 'positive' }
  }
  if (isPresent) {
    return { key: mode, label: mode === 'mentions' ? 'Still mentioned' : 'Still cited', tone: 'neutral', unchanged: true }
  }
  return { key: mode, label: `No ${subject}`, tone: 'neutral', ...(previous !== null && { unchanged: true }) }
}

export function summarizeSignalHistory(history: RunHistoryPoint[], mode: CoverageMode): EvidenceSignalSummary {
  return summarizeProjectedSignalHistory(historyForMode(history, mode), mode)
}

export function summarizeSignalsForItems(items: CitationInsightVm[]): EvidenceSignalSummary[] {
  const observed: CitationInsightVm[] = []
  for (const item of items) {
    if (historicalOnly(item)) continue
    if (!item.sourceRunId) {
      observed.push(item)
      continue
    }
    const end = item.runHistory.findIndex(point => point.runId === item.sourceRunId)
    if (end === -1) return []
    observed.push({ ...item, runHistory: item.runHistory.slice(0, end + 1) })
  }
  if (observed.length === 0) return []
  const completedAt = observed.find(item => item.runHistory.length)?.runHistory.at(-1)?.createdAt
  if (completedAt) {
    for (const item of items) {
      if (!historicalOnly(item)) continue
      observed.push({ ...item, runHistory: item.runHistory.filter(point => point.createdAt < completedAt) })
    }
  }
  const mentionHistory = mergeProviderHistories(projectItemsForMode(observed, 'mentions'))
  const citationHistory = mergeProviderHistories(observed)
  return [
    summarizeProjectedSignalHistory(mentionHistory, 'mentions'),
    summarizeProjectedSignalHistory(citationHistory, 'citations'),
  ]
}

function SignalLabel({ signal }: { signal: EvidenceSignalSummary }) {
  const toneClass = signal.tone === 'positive'
    ? 'text-positive'
    : signal.tone === 'negative'
      ? 'text-negative'
      : 'text-secondary'
  return (
    <span className={toneClass}>
      {signal.label}
    </span>
  )
}

function SignalStrip({ items, compact = false }: { items: CitationInsightVm[]; compact?: boolean }) {
  const signals = summarizeSignalsForItems(items)
  if (!signals.length) return null
  const paired = compact && signals.every(signal =>
    signal.unchanged || signal.tone === 'positive' || signal.tone === 'negative')
  const stable = (signal: EvidenceSignalSummary) => paired && signal.unchanged
  return (
    <div className="query-evidence-signals" aria-label="Latest run mention and citation signals"
      title={signals.some(stable) ? signals.map(signal => signal.label).join(' · ') : undefined}>
      {signals.every(stable) && <span aria-hidden="true" className="@max-[48rem]:hidden">Unchanged</span>}
      {signals.map(signal => stable(signal)
        ? <span key={signal.key} className="@min-[48rem]:sr-only">{signal.label}</span>
        : <SignalLabel key={signal.key} signal={signal} />)}
    </div>
  )
}

// Historical engine rows keep their last state for the timeline. Only
// explicit nulls indicate a missing snapshot (older payloads omit both IDs).
function historicalOnly(item: CitationInsightVm) {
  return Boolean(item.provider) && (item.sourceSnapshotId === null || item.sourceRunId === null)
}

function boolMentionFromStatus(status: MentionDisplayStatus): boolean | null {
  if (status === MentionStates.mentioned) return true
  if (status === MentionStates['not-mentioned']) return false
  return null
}

function boolCitationFromState(state: string): boolean | null {
  if (state === CitationStates.cited || state === ComputedTransitions.emerging) return true
  if (state === CitationStates['not-cited'] || state === ComputedTransitions.lost) return false
  return null
}

export interface AnswerPairEvaluation {
  /** The answer belongs to the check shown, not to a run of its own or an engine's older answer. */
  inCheck: boolean
  hasPrevious: boolean
  previousCreatedAt: string | null
  mentionCurrent: boolean | null
  mentionPrevious: boolean | null
  mentionLost: boolean
  mentionGained: boolean
  citedCurrent: boolean | null
  citedPrevious: boolean | null
  citedLost: boolean
  citedGained: boolean
  citationNotMeasured: boolean
  modelChanged: boolean
}

/** This answer in the check that started at `checkAt`. A run that is no check of the whole project never counts. */
function pointInCheck(item: CitationInsightVm, checkAt: string | null): RunHistoryPoint | undefined {
  return checkAt === null ? undefined : item.runHistory.find(point => !point.outsideCheck && point.createdAt === checkAt)
}

/** The answer on show: the row's own, or the one it gave in the check that started at `checkAt`. */
function shownPoint(item: CitationInsightVm, checkAt?: string): RunHistoryPoint | undefined {
  if (checkAt !== undefined) return pointInCheck(item, checkAt)
  if (historicalOnly(item)) return undefined
  return item.sourceRunId ? item.runHistory.find(point => point.runId === item.sourceRunId) : item.runHistory.at(-1)
}

/** When the check before the one on show started: the newest earlier one that asked any of these answers. */
function checkBefore(items: readonly CitationInsightVm[], checkAt?: string): string | null {
  let newest: string | null = null
  for (const item of items) {
    const shown = shownPoint(item, checkAt)
    if (!shown || shown.outsideCheck) continue
    for (const { createdAt, outsideCheck } of item.runHistory) {
      if (!outsideCheck && createdAt < shown.createdAt && (newest === null || createdAt > newest)) newest = createdAt
    }
  }
  return newest
}

/**
 * Evaluate a single `(query × engine × location)` answer against the check that started at `previousAt`.
 * An answer that check does not have is in no change, whatever other run asked it.
 * Used identically by `VisibilityTrendSection` (for matched-answer deltas + jump counts) and
 * `EvidenceTable` (for count tabs + row delta arrows), so counts never disagree.
 */
export function evaluateAnswerPair(item: CitationInsightVm, previousAt: string | null, checkAt?: string): AnswerPairEvaluation {
  const currentPoint = shownPoint(item, checkAt)
  if (checkAt === undefined ? historicalOnly(item) : !currentPoint) {
    return {
      inCheck: false,
      hasPrevious: false,
      previousCreatedAt: null,
      mentionCurrent: null,
      mentionPrevious: null,
      mentionLost: false,
      mentionGained: false,
      citedCurrent: null,
      citedPrevious: null,
      citedLost: false,
      citedGained: false,
      citationNotMeasured: false,
      modelChanged: false,
    }
  }

  const inCheck = Boolean(currentPoint && !currentPoint.outsideCheck)
  const previousPoint = inCheck ? pointInCheck(item, previousAt) : undefined

  const mentionCurrent = boolMentionFromStatus(mentionDisplayStatus(currentPoint ?? item))
  const mentionPrevious = previousPoint ? boolMentionFromStatus(mentionDisplayStatus(previousPoint)) : null
  const citedCurrent = boolCitationFromState(currentPoint?.citationState ?? item.citationState)
  const citedPrevious = previousPoint ? boolCitationFromState(previousPoint.citationState) : null
  const citationNotMeasured = (currentPoint?.citationState ?? item.citationState) === CitationStates['not-measured']

  const mentionLost = Boolean(previousPoint && mentionPrevious === true && mentionCurrent === false)
  const mentionGained = Boolean(previousPoint && mentionPrevious === false && mentionCurrent === true)
  const citedLost = Boolean(previousPoint && citedPrevious === true && citedCurrent === false)
  const citedGained = Boolean(previousPoint && citedPrevious === false && citedCurrent === true)

  const modelChanged = Boolean(previousPoint && currentPoint && (previousPoint.model && currentPoint.model
    ? previousPoint.model !== currentPoint.model
    : item.modelTransitions?.some(transition => transition.runId === currentPoint.runId)))

  return {
    inCheck,
    hasPrevious: Boolean(previousPoint),
    previousCreatedAt: previousPoint?.createdAt ?? null,
    mentionCurrent,
    mentionPrevious,
    mentionLost,
    mentionGained,
    citedCurrent,
    citedPrevious,
    citedLost,
    citedGained,
    citationNotMeasured,
    modelChanged,
  }
}

export interface QueryRowSummary {
  key: string
  phrase: string
  queryClass: QueryClass | null
  location: string | null
  rawItems: CitationInsightVm[]
  mentionPresent: number
  mentionMeasured: number
  mentionLost: number
  mentionGained: number
  mentionModelChanged: boolean
  citedPresent: number
  citedMeasured: number
  citedNotMeasured: number
  citedLost: number
  citedGained: number
  citedModelChanged: boolean
  hasComparableCheck: boolean
  previousDate: string | null
  namedInstead: string[]
  isLost: boolean
  isGained: boolean
  isNotMentioned: boolean
  isNotCited: boolean
}

function namedInsteadForItems(items: readonly CitationInsightVm[]): string[] {
  const counts = new Map<string, { label: string; count: number }>()
  for (const item of items) {
    if (historicalOnly(item)) continue
    if (mentionDisplayStatus(item) !== MentionStates['not-mentioned']) continue
    for (const label of companiesNamed(item)) {
      const key = companyKey(label)
      const current = counts.get(key)
      if (current) current.count += 1
      else counts.set(key, { label, count: 1 })
    }
  }
  return [...counts.values()]
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label))
    .map(entry => entry.label)
}

function summarizeQueryRow(group: EvidenceGroup, previousAt: string | null, checkAt?: string): QueryRowSummary {
  let mentionPresent = 0
  let mentionMeasured = 0
  let mentionLost = 0
  let mentionGained = 0
  let mentionModelChanged = false
  let citedPresent = 0
  let citedMeasured = 0
  let citedNotMeasured = 0
  let citedLost = 0
  let citedGained = 0
  let citedModelChanged = false
  let hasComparableCheck = false
  let previousDate: string | null = null

  for (const item of group.rawItems) {
    const evalPair = evaluateAnswerPair(item, previousAt, checkAt)
    if (evalPair.hasPrevious) hasComparableCheck = true
    if (evalPair.previousCreatedAt && (!previousDate || evalPair.previousCreatedAt > previousDate)) {
      previousDate = evalPair.previousCreatedAt
    }
    if (evalPair.mentionCurrent !== null) {
      mentionMeasured += 1
      if (evalPair.mentionCurrent) mentionPresent += 1
    }
    if (evalPair.mentionLost) {
      mentionLost += 1
      if (evalPair.modelChanged) mentionModelChanged = true
    }
    if (evalPair.mentionGained) {
      mentionGained += 1
      if (evalPair.modelChanged) mentionModelChanged = true
    }
    if (evalPair.citedCurrent !== null) {
      citedMeasured += 1
      if (evalPair.citedCurrent) citedPresent += 1
    } else if (evalPair.citationNotMeasured) {
      citedNotMeasured += 1
    }
    if (evalPair.citedLost) {
      citedLost += 1
      if (evalPair.modelChanged) citedModelChanged = true
    }
    if (evalPair.citedGained) {
      citedGained += 1
      if (evalPair.modelChanged) citedModelChanged = true
    }
  }

  return {
    key: group.key,
    phrase: group.phrase,
    queryClass: group.queryClass,
    location: group.location,
    rawItems: group.rawItems,
    mentionPresent,
    mentionMeasured,
    mentionLost,
    mentionGained,
    mentionModelChanged,
    citedPresent,
    citedMeasured,
    citedNotMeasured,
    citedLost,
    citedGained,
    citedModelChanged,
    hasComparableCheck,
    previousDate,
    namedInstead: namedInsteadForItems(group.rawItems),
    isLost: mentionLost > 0 || citedLost > 0,
    isGained: mentionGained > 0 || citedGained > 0,
    isNotMentioned: mentionMeasured > 0 && mentionPresent === 0,
    isNotCited: citedMeasured > 0 && citedPresent === 0,
  }
}

export interface EvidenceTallyResult {
  rows: QueryRowSummary[]
  totalCount: number
  lostCount: number
  gainedCount: number
  notMentionedCount: number
  notCitedCount: number
  hasComparableCheck: boolean
  /** What the check on show has in this selection. */
  answers: number
  /** What of that the check before has too. The change is on these. */
  matchedAnswers: number
  matchedQueries: number
  /** The most answers either check has on the queries and engines compared. An engine or a place missing part of one check leaves fewer matched. */
  comparableAnswers: number
  /** When the check these answers are compared with started. Null when no earlier check asked any of them. */
  previousDate: string | null
  changedModelProviders: string[]
  /** Engines that answered in only one of the two checks, so the change leaves them out. */
  uncomparedProviders: string[]
  mentionMatched: { prevNum: number; currNum: number; denom: number }
  citedMatched: { prevNum: number; currNum: number; denom: number }
}

/**
 * Shared tally + matched-answer change summary for a Simple project's `CitationInsightVm[]`.
 * Ensures `VisibilityTrendSection` aside numbers/jump links and `EvidenceTable` count tabs match 1:1.
 */
export function tallyEvidenceQueries(
  evidence: readonly CitationInsightVm[],
  options: {
    queryClass?: VisibilitySelectionState['queryClass']
    provider?: string
    compareLocations?: boolean
    /** When the check to read started. Without it, each row reads the check its own answer came from. */
    checkAt?: string
  } = {},
): EvidenceTallyResult {
  const { queryClass = 'all', provider = '', compareLocations = false, checkAt } = options
  const selection = queryClass === 'unknown' ? 'unclassified' : queryClass
  const map = new Map<string, EvidenceGroup>()

  for (const rawItem of evidence) {
    if (provider && rawItem.provider !== provider) continue
    const itemClass = rawItem.queryClass ?? null
    if (selection !== 'all') {
      if (selection === 'unclassified' && itemClass !== null) continue
      if (selection !== 'unclassified' && itemClass !== selection) continue
    }
    const loc = compareLocations ? (rawItem.location ?? null) : null
    const key = JSON.stringify([rawItem.query, itemClass, loc])
    const existing = map.get(key) ?? { key, phrase: rawItem.query, queryClass: itemClass, location: loc, items: [], rawItems: [] }
    existing.rawItems.push(rawItem)
    map.set(key, existing)
  }

  const groups = [...map.values()]
  const previousDate = checkBefore(groups.flatMap(group => group.rawItems), checkAt)
  const summaries = groups.map(group => summarizeQueryRow(group, previousDate, checkAt))
  // Sort worst first: most mention losses, most citation losses, lowest mention rate, lowest citation rate, A to Z.
  summaries.sort((a, b) => {
    if (b.mentionLost !== a.mentionLost) return b.mentionLost - a.mentionLost
    if (b.citedLost !== a.citedLost) return b.citedLost - a.citedLost
    const aMentionRate = a.mentionMeasured > 0 ? a.mentionPresent / a.mentionMeasured : 2
    const bMentionRate = b.mentionMeasured > 0 ? b.mentionPresent / b.mentionMeasured : 2
    if (aMentionRate !== bMentionRate) return aMentionRate - bMentionRate
    const aCitedRate = a.citedMeasured > 0 ? a.citedPresent / a.citedMeasured : 2
    const bCitedRate = b.citedMeasured > 0 ? b.citedPresent / b.citedMeasured : 2
    if (aCitedRate !== bCitedRate) return aCitedRate - bCitedRate
    return a.phrase.localeCompare(b.phrase)
  })

  let answers = 0
  let matchedAnswers = 0
  let matchedQueries = 0
  const answeredProviders = new Set<string>()
  const comparedProviders = new Set<string>()
  const changedProviders = new Set<string>()
  const mentionMatched = { prevNum: 0, currNum: 0, denom: 0 }
  const citedMatched = { prevNum: 0, currNum: 0, denom: 0 }

  const onMatchedQueries: { provider: string; now: boolean; before: boolean }[] = []

  for (const row of summaries) {
    const pairs = row.rawItems.map(item => ({
      item, pair: evaluateAnswerPair(item, previousDate, checkAt), before: Boolean(pointInCheck(item, previousDate)),
    }))
    if (row.hasComparableCheck) {
      matchedQueries += 1
      onMatchedQueries.push(...pairs.map(({ item, pair, before }) => ({ provider: item.provider, now: pair.inCheck, before })))
    }
    for (const { item, pair, before } of pairs) {
      if (pair.inCheck) answers += 1
      if (pair.inCheck || before) answeredProviders.add(item.provider)
      if (!pair.hasPrevious) continue
      matchedAnswers += 1
      comparedProviders.add(item.provider)
      if (pair.modelChanged) changedProviders.add(item.provider)
      if (pair.mentionPrevious !== null && pair.mentionCurrent !== null) {
        mentionMatched.denom += 1
        if (pair.mentionPrevious) mentionMatched.prevNum += 1
        if (pair.mentionCurrent) mentionMatched.currNum += 1
      }
      if (pair.citedPrevious !== null && pair.citedCurrent !== null) {
        citedMatched.denom += 1
        if (pair.citedPrevious) citedMatched.prevNum += 1
        if (pair.citedCurrent) citedMatched.currNum += 1
      }
    }
  }

  const comparable = onMatchedQueries.filter(answer => comparedProviders.has(answer.provider))

  return {
    rows: summaries,
    totalCount: summaries.length,
    lostCount: summaries.filter(row => row.isLost).length,
    gainedCount: summaries.filter(row => row.isGained).length,
    notMentionedCount: summaries.filter(row => row.isNotMentioned).length,
    notCitedCount: summaries.filter(row => row.isNotCited).length,
    hasComparableCheck: summaries.some(row => row.hasComparableCheck),
    answers,
    matchedAnswers,
    matchedQueries,
    comparableAnswers: Math.max(comparable.filter(answer => answer.now).length, comparable.filter(answer => answer.before).length),
    previousDate,
    changedModelProviders: [...changedProviders],
    uncomparedProviders: [...answeredProviders].filter(provider => !comparedProviders.has(provider)),
    mentionMatched,
    citedMatched,
  }
}

/** Names on one line. When there is no room, a name is cut, never how many more there are. */
function SeveralNames({ names }: { names: readonly string[] }) {
  if (names.length < 3) return <span className="truncate">{names.join(', ') || '—'}</span>
  return (
    <>
      <span className="truncate">{names[0]}</span>
      <span className="shrink-0 whitespace-pre"> and {names.length - 1} more</span>
    </>
  )
}

/** One engine can answer in several locations. Only measured answers enter each column. */
function SignalCount({ items, signal }: { items: CitationInsightVm[]; signal: CoverageMode }) {
  const states = items.filter(item => !historicalOnly(item)).map(item => deriveStateForMode(item.citationState, mentionDisplayStatus(item), signal))
  const state = queryCitationState(states)
  const measured = states.filter(value => value !== 'pending' && value !== CitationStates['not-measured'])
  const present = measured.filter(value => value === CitationStates.cited || value === 'emerging').length
  const unavailable = states.filter(value => value === CitationStates['not-measured']).length
  const label = signal === 'mentions' ? 'Mentioned' : 'Cited'
  const ratio = `${present} of ${measured.length}`
  const description = `${label} in ${ratio} ${measured.length === 1 ? 'answer' : 'answers'}${unavailable ? `, ${unavailable} not measured` : ''}`
  return (
    <td>
      <span className="hidden @max-[48rem]:block text-label-13 text-secondary">{signal === 'mentions' ? 'Mentioned' : 'Cited'}</span>
      {states.length === 0 ? <span className="text-label-13 text-secondary">No current answer</span> : measured.length === 0
        ? <CitationBadge state={state} label={statusLabelForMode(state, signal)} className="rounded-none border-0 bg-transparent p-0 text-label-14" />
        : <>
          <span className="text-label-14-strong tabular-nums text-heading" aria-label={description} title={description}>{ratio}</span>
          {unavailable > 0 && <span className="block text-copy-13 text-secondary">{unavailable} not measured</span>}
        </>}
    </td>
  )
}

/** Keep query controls next to the section title. The score follows the
 * evidence it describes. During loading or failure only the actions remain. */
export function QueryEvidenceSummary({ queryClass, actions, filters, children }: {
  queryClass?: QueryClassSelection
  actions?: ReactNode
  filters?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="query-evidence">
      {(actions || filters) && <div className="query-evidence-toolbar">
        {filters}
        {actions && <div className="query-evidence-actions">{!queryClass && <SentimentControls />}{actions}</div>}
      </div>}
      {children}
      {queryClass && <SentimentHeadlines queryClass={queryClass} manage={Boolean(actions)} />}
    </div>
  )
}

function CountMoves({
  lost,
  gained,
  modelChanged,
  signal,
  previousDate,
}: {
  lost: number
  gained: number
  modelChanged: boolean
  signal: 'mention' | 'citation'
  previousDate: string | null
}) {
  if (lost === 0 && gained === 0) return null
  const dateLabel = previousDate ? ` since ${formatSweepDay(previousDate)}` : ''
  const verb = signal === 'mention' ? 'naming' : 'citing'
  return (
    <span className="mt-0.5 inline-flex flex-wrap items-center gap-x-3 text-copy-14 tabular-nums">
      {lost > 0 && (
        <span
          className={modelChanged ? 'inline-flex items-center gap-0.5 text-secondary' : 'inline-flex items-center gap-0.5 text-negative'}
          title={`${lost} ${lost === 1 ? 'answer' : 'answers'} stopped ${verb} you${dateLabel}`}
        >
          <ArrowDown className="size-3.5 shrink-0" aria-hidden="true" />
          {lost} lost
        </span>
      )}
      {gained > 0 && (
        <span
          className={modelChanged ? 'inline-flex items-center gap-0.5 text-secondary' : 'inline-flex items-center gap-0.5 text-positive'}
          title={`${gained} ${gained === 1 ? 'answer' : 'answers'} started ${verb} you${dateLabel}`}
        >
          <ArrowUp className="size-3.5 shrink-0" aria-hidden="true" />
          {gained} gained
        </span>
      )}
    </span>
  )
}

export function EvidenceTable({
  evidence,
  compareLocations = false,
  defaultDensity = 'detailed',
  queryClass: reportClass = 'all',
  providerSelection: controlledProvider,
  onProviderSelectionChange,
  addedQueries = [],
  actions,
  actionPanel,
  locationFilters,
}: {
  evidence: CitationInsightVm[]
  compareLocations?: boolean
  defaultDensity?: Density
  queryClass?: VisibilitySelectionState['queryClass']
  providerSelection?: string
  onProviderSelectionChange?: (provider: string) => void
  addedQueries?: readonly string[]
  actions?: ReactNode
  actionPanel?: ReactNode
  locationFilters?: ReactNode
}) {
  const { openEvidence } = useDrawer()
  const embedded = isEmbed()

  if (embedded) {
    return (
      <EmbeddedEvidenceTable
        evidence={evidence}
        compareLocations={compareLocations}
        defaultDensity={defaultDensity}
        reportClass={reportClass}
        controlledProvider={controlledProvider}
        onProviderSelectionChange={onProviderSelectionChange}
        addedQueries={addedQueries}
      />
    )
  }

  return (
    <AppQueriesList
      evidence={evidence}
      compareLocations={compareLocations}
      reportClass={reportClass}
      controlledProvider={controlledProvider}
      addedQueries={addedQueries}
      actions={actions}
      actionPanel={actionPanel}
      locationFilters={locationFilters}
      openEvidence={openEvidence}
    />
  )
}

function AppQueriesList({
  evidence,
  compareLocations,
  reportClass,
  controlledProvider,
  addedQueries,
  actions,
  actionPanel,
  locationFilters,
  openEvidence,
}: {
  evidence: CitationInsightVm[]
  compareLocations: boolean
  reportClass: VisibilitySelectionState['queryClass']
  controlledProvider?: string
  addedQueries: readonly string[]
  actions?: ReactNode
  actionPanel?: ReactNode
  locationFilters?: ReactNode
  openEvidence: (id: string, tab?: 'sources') => void
}) {
  const headingId = useId()
  const sectionRef = useRef<HTMLElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [activeTab, setActiveTab] = usePageChoice<QueriesFilterTab>('visibilityQueries', 'all', ['all', 'lost', 'gained', 'not-mentioned', 'not-cited'])
  const [search, setSearch] = useState('')
  const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set())
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_QUERIES)

  const added = useMemo(() => new Set(addedQueries.map(normalizeQueryText)), [addedQueries])

  const tally = useMemo(
    () => tallyEvidenceQueries(evidence, {
      queryClass: reportClass,
      provider: controlledProvider ?? '',
      compareLocations,
    }),
    [evidence, reportClass, controlledProvider, compareLocations],
  )

  // Listen for jump links from VisibilityTrendSection (`{N} queries lost, {M} gained`).
  useEffect(() => {
    const handler = (event: Event) => {
      const custom = event as CustomEvent<{ tab?: QueriesFilterTab }>
      const nextTab = custom.detail?.tab
      if (!nextTab) return
      setActiveTab(nextTab)
      setSearch('')
      setExpandedRows(new Set())
      setVisibleLimit(INITIAL_VISIBLE_QUERIES)
      sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      headingRef.current?.focus({ preventScroll: true })
    }
    window.addEventListener(QUERIES_TAB_JUMP_EVENT, handler)
    return () => window.removeEventListener(QUERIES_TAB_JUMP_EVENT, handler)
  }, [])

  // Reset tab if Lost/Gained disappears when switching to a selection without a comparable check.
  const effectiveTab: QueriesFilterTab = !tally.hasComparableCheck && (activeTab === 'lost' || activeTab === 'gained')
    ? 'all'
    : activeTab

  const tabFiltered = useMemo(() => {
    switch (effectiveTab) {
      case 'lost': return tally.rows.filter(row => row.isLost)
      case 'gained': return tally.rows.filter(row => row.isGained)
      case 'not-mentioned': return tally.rows.filter(row => row.isNotMentioned)
      case 'not-cited': return tally.rows.filter(row => row.isNotCited)
      case 'all': return tally.rows
    }
  }, [tally.rows, effectiveTab])

  const normalizedSearch = search.trim().toLocaleLowerCase()
  const filteredRows = useMemo(() => {
    if (!normalizedSearch) return tabFiltered
    const tokens = normalizedSearch.split(/\s+/).filter(Boolean)
    return tabFiltered.filter(row => {
      const text = row.phrase.toLocaleLowerCase()
      return tokens.every(token => text.includes(token))
    })
  }, [tabFiltered, normalizedSearch])

  const visibleRows = filteredRows.slice(0, visibleLimit)

  const tabs: ReadonlyArray<{ key: QueriesFilterTab; label: string; count: number }> = [
    { key: 'all', label: 'All', count: tally.totalCount },
    ...(tally.hasComparableCheck
      ? [
          { key: 'lost' as const, label: 'Lost', count: tally.lostCount },
          { key: 'gained' as const, label: 'Gained', count: tally.gainedCount },
        ]
      : []),
    { key: 'not-mentioned', label: 'Not mentioned', count: tally.notMentionedCount },
    { key: 'not-cited', label: 'Not cited', count: tally.notCitedCount },
  ]

  const currentTabMeta = tabs.find(tab => tab.key === effectiveTab) ?? tabs[0]!
  const showSearch = tally.totalCount > INITIAL_VISIBLE_QUERIES || search.trim().length > 0

  const toggleRow = (key: string) => {
    setExpandedRows(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <section
      ref={sectionRef}
      id="queries-list"
      data-queries-list=""
      aria-labelledby={headingId}
      className="list mt-12 border-t border-(--line-row) pt-8"
    >
      <div className="listhead mb-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-4">
          <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-heading-18 text-primary outline-none">
            Queries
          </h2>

          {/* Count tabs on >=640px */}
          <div role="tablist" aria-label="Filter queries" className="counts hidden flex-wrap items-center gap-1 sm:flex">
            {tabs.map(tab => {
              const selected = effectiveTab === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => {
                    setActiveTab(tab.key)
                    setVisibleLimit(INITIAL_VISIBLE_QUERIES)
                  }}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-copy-14 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) ${
                    selected ? 'bg-(--picked) text-primary' : 'text-secondary hover:bg-(--row-fill) hover:text-primary'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="tabular-nums text-secondary">{tab.count}</span>
                </button>
              )
            })}
          </div>

          {/* Count menu fallback on <640px */}
          <div className="sm:hidden">
            <ActionMenu
              label={`${currentTabMeta.label} ${currentTabMeta.count}`}
              menuLabel="Filter queries"
              items={tabs.map(tab => ({
                key: tab.key,
                label: `${tab.label} ${tab.count}`,
                selected: tab.key === effectiveTab,
                onSelect: () => {
                  setActiveTab(tab.key)
                  setVisibleLimit(INITIAL_VISIBLE_QUERIES)
                },
              }))}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {showSearch ? (
            <DataTableSearch
              value={search}
              onChange={next => {
                setSearch(next)
                setVisibleLimit(INITIAL_VISIBLE_QUERIES)
              }}
              label="Find a query"
              placeholder="Search queries"
            />
          ) : null}
          {actions}
        </div>
      </div>

      {actionPanel}
      {locationFilters}

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="h-11 border-b border-(--line-row) text-copy-14 text-secondary">
              <th scope="col" className="pr-4 font-normal">Query</th>
              <th scope="col" className="w-[178px] pr-4 font-normal max-md:hidden">Answers mentioning you</th>
              <th scope="col" className="w-[158px] pr-4 font-normal max-md:hidden">Answers citing you</th>
              <th scope="col" className="w-[220px] pr-4 font-normal max-lg:hidden">Named instead</th>
              <th scope="col" className="w-14 font-normal"><span className="sr-only">Expand</span></th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map(row => {
              const isExpanded = expandedRows.has(row.key)
              const isNewQuery = added.has(normalizeQueryText(row.phrase))
              const fullNamedTitle = row.namedInstead.length > 2 ? row.namedInstead.join(', ') : undefined
              const currentItems = row.rawItems.filter(item => !historicalOnly(item))
              const fallbackItems = currentItems.length > 0 ? currentItems : row.rawItems

              return (
                <Fragment key={row.key}>
                  <tr
                    className="min-h-15 cursor-pointer border-b border-(--line-row) transition-colors hover:bg-(--card)/40"
                    onClick={() => toggleRow(row.key)}
                  >
                    <td className="py-3.5 pr-4 align-middle">
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={event => {
                          event.stopPropagation()
                          toggleRow(row.key)
                        }}
                        className="flex w-full min-w-0 items-center gap-2 rounded-sm text-left text-copy-15-strong text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                      >
                        <span data-quote="" className="min-w-0 [overflow-wrap:anywhere]">{row.phrase}</span>
                        {compareLocations && row.location ? (
                          <span className="shrink-0 text-copy-14 font-normal text-secondary">· {row.location}</span>
                        ) : null}
                        {isNewQuery ? (
                          <span className="shrink-0 text-copy-14 font-normal text-secondary">· New</span>
                        ) : null}
                      </button>
                      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-copy-14 text-secondary md:hidden">
                        <span>
                          Mentioned {row.mentionMeasured > 0 ? `${row.mentionPresent} of ${row.mentionMeasured}` : 'Not checked'}
                        </span>
                        <span>
                          Cited {row.citedMeasured > 0 ? `${row.citedPresent} of ${row.citedMeasured}` : row.citedNotMeasured > 0 ? CITATION_NOT_MEASURED.label : 'Not checked'}
                        </span>
                      </div>
                    </td>

                    <td className="py-3.5 pr-4 align-middle max-md:hidden">
                      <div className="flex flex-col items-start">
                        {row.mentionMeasured > 0 ? (
                          <span className="text-copy-15-strong tabular-nums text-primary">
                            {row.mentionPresent} of {row.mentionMeasured}
                          </span>
                        ) : (
                          <span className="text-copy-14 text-secondary">Not checked</span>
                        )}
                        <CountMoves
                          lost={row.mentionLost}
                          gained={row.mentionGained}
                          modelChanged={row.mentionModelChanged}
                          signal="mention"
                          previousDate={row.previousDate}
                        />
                      </div>
                    </td>

                    <td className="py-3.5 pr-4 align-middle max-md:hidden">
                      <div className="flex flex-col items-start">
                        {row.citedMeasured > 0 ? (
                          <span className="text-copy-15-strong tabular-nums text-primary">
                            {row.citedPresent} of {row.citedMeasured}
                          </span>
                        ) : (
                          <span className="text-copy-14 text-secondary">
                            {row.citedNotMeasured > 0 ? CITATION_NOT_MEASURED.label : 'Not checked'}
                          </span>
                        )}
                        <CountMoves
                          lost={row.citedLost}
                          gained={row.citedGained}
                          modelChanged={row.citedModelChanged}
                          signal="citation"
                          previousDate={row.previousDate}
                        />
                      </div>
                    </td>

                    <td className="py-3.5 pr-4 align-middle text-copy-14 text-secondary max-lg:hidden">
                      <span data-quote="" title={fullNamedTitle} className="flex max-w-[200px]">
                        <SeveralNames names={row.namedInstead} />
                      </span>
                    </td>

                    <td className="py-3.5 text-right align-middle">
                      <span className="inline-flex size-8 items-center justify-center text-secondary">
                        <ChevronRight className={`size-4 transition-transform duration-150 ${isExpanded ? 'rotate-90 text-primary' : ''}`} aria-hidden="true" />
                      </span>
                    </td>
                  </tr>

                  {isExpanded && (
                    <tr data-opened="" className="border-b border-(--line-row)">
                      <td colSpan={5} className="py-2 pl-4 pr-2">
                        <div className="divide-y divide-(--line-row)">
                          {fallbackItems.map((item) => {
                            if (!item.provider && item.citationState === 'pending') {
                              return (
                                <div key={item.id} className="flex min-h-12 items-center py-2 text-copy-14 text-secondary">
                                  {PENDING_SENTENCE[item.pendingReason ?? 'no-check-yet']}
                                </div>
                              )
                            }
                            const evalPair = evaluateAnswerPair(item, tally.previousDate)
                            const mentionLabel = evalPair.mentionCurrent === true
                              ? 'Mentioned'
                              : evalPair.mentionCurrent === false
                                ? 'Not mentioned'
                                : 'Not checked'
                            const citedLabel = evalPair.citedCurrent === true
                              ? 'Cited'
                              : evalPair.citedCurrent === false
                                ? 'Not cited'
                                : evalPair.citationNotMeasured
                                  ? CITATION_NOT_MEASURED.label
                                  : 'Not checked'
                            const insteadList = namedInsteadForItems([item])
                            const enginePlace = [
                              item.provider ? providerDisplayName(item.provider) : 'Unknown engine',
                              !compareLocations && item.location ? item.location : null,
                            ].filter(Boolean).join(', ')
                            const historyLen = item.runHistory.length
                            const historyMentionCount = item.runHistory.filter(
                              p => mentionDisplayStatus(p) === MentionStates.mentioned,
                            ).length

                            return (
                              <div
                                key={item.id}
                                onClick={() => openEvidence(item.id)}
                                className="flex min-h-12 cursor-pointer flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-lg px-2 py-2 transition-colors hover:bg-(--row-fill)"
                              >
                                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
                                  <span className="min-w-[140px] text-copy-14 font-medium text-primary">
                                    {enginePlace}
                                  </span>
                                  {historyLen > 0 && (
                                    <span
                                      className="inline-flex items-center gap-2 text-copy-13 text-secondary"
                                      title={`Mentioned in ${historyMentionCount} of the last ${historyLen} checks`}
                                    >
                                      <CitationTimeline history={historyForMode(item.runHistory, 'mentions')} signal="mentions" />
                                    </span>
                                  )}
                                  <span className="inline-flex items-center gap-1.5 text-copy-14">
                                    <span className={evalPair.mentionCurrent ? 'text-primary font-medium' : 'text-secondary'}>
                                      {mentionLabel}
                                    </span>
                                    {evalPair.mentionGained && <span className="text-positive text-label-13">New</span>}
                                    {evalPair.mentionLost && <span className="text-negative text-label-13">Lost</span>}
                                  </span>
                                  <span className="inline-flex items-center gap-1.5 text-copy-14">
                                    <span className={evalPair.citedCurrent ? 'text-primary font-medium' : 'text-secondary'}>
                                      {citedLabel}
                                    </span>
                                    {evalPair.citedGained && <span className="text-positive text-label-13">New</span>}
                                    {evalPair.citedLost && <span className="text-negative text-label-13">Lost</span>}
                                  </span>
                                  {insteadList.length > 0 && (
                                    <span data-quote="" className="flex min-w-0 text-copy-14 text-secondary" title={insteadList.join(', ')}>
                                      <span className="shrink-0 whitespace-pre">Named </span>
                                      <SeveralNames names={insteadList} />
                                    </span>
                                  )}
                                </div>

                                {!historicalOnly(item) && (
                                  <button
                                    type="button"
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      openEvidence(item.id)
                                    }}
                                    className="link shrink-0 text-copy-14 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                                  >
                                    Read answer
                                  </button>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>

      {filteredRows.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3 py-6 text-copy-14 text-secondary">
          <p>{search.trim() ? 'No matches' : 'No queries in this view.'}</p>
          {(search.trim() || effectiveTab !== 'all') && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearch('')
                setActiveTab('all')
                setVisibleLimit(INITIAL_VISIBLE_QUERIES)
              }}
            >
              Clear filters
            </Button>
          )}
        </div>
      ) : null}

      <ShowMoreRows
        visibleCount={visibleRows.length}
        totalCount={filteredRows.length}
        itemLabel="queries"
        initialLimit={INITIAL_VISIBLE_QUERIES}
        step={SHOW_MORE_QUERIES_STEP}
        onShowMore={() => setVisibleLimit(current => {
          const remaining = filteredRows.length - current
          return remaining > SHOW_MORE_QUERIES_STEP ? current + SHOW_MORE_QUERIES_STEP : filteredRows.length
        })}
        onShowFewer={() => setVisibleLimit(INITIAL_VISIBLE_QUERIES)}
      />
    </section>
  )
}

/**
 * Preserved embed-only query evidence table so embed rendering and contracts remain unchanged.
 */
function EmbeddedEvidenceTable({
  evidence,
  compareLocations,
  defaultDensity,
  reportClass,
  controlledProvider,
  onProviderSelectionChange,
  addedQueries,
}: {
  evidence: CitationInsightVm[]
  compareLocations: boolean
  defaultDensity: Density
  reportClass: VisibilitySelectionState['queryClass']
  controlledProvider?: string
  onProviderSelectionChange?: (provider: string) => void
  addedQueries: readonly string[]
}) {
  const panelId = useId()
  const optionsId = useId()
  const optionsButton = useRef<HTMLButtonElement>(null)
  const [optionsOpen, setOptionsOpen] = useState(false)
  function closeOptionsOnEscape(event: KeyboardEvent<HTMLElement>) {
    if (!optionsOpen || event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    setOptionsOpen(false)
    optionsButton.current?.focus()
  }
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set())
  const sentimentConfigured = useSentimentConfigured() && !isEmbed()
  const [mode, setMode] = useState<CoverageMode>('mentions')
  const [density, setDensity] = useState<Density>(defaultDensity)
  const [localProvider, setLocalProvider] = useState('')
  const providerSelection = controlledProvider ?? localProvider
  const setProviderSelection = (provider: string) => { setLocalProvider(provider); onProviderSelectionChange?.(provider) }
  const providers = useMemo(() => [...new Set([
    ...evidence.map(item => item.provider).filter(Boolean),
    ...(providerSelection ? [providerSelection] : []),
  ])].sort(), [evidence, providerSelection])

  const groups = useMemo(() => {
    const map = new Map<string, EvidenceGroup>()
    for (const rawItem of evidence) {
      if (providerSelection && rawItem.provider !== providerSelection) continue
      const phrase = rawItem.query
      const queryClass = null
      const location = null
      const key = JSON.stringify([phrase, queryClass, location])
      const existing = map.get(key) ?? { key, phrase, queryClass, location, items: [], rawItems: [] }
      existing.items.push(projectItemForMode(rawItem, mode))
      existing.rawItems.push(rawItem)
      map.set(key, existing)
    }
    return [...map.values()]
  }, [evidence, mode, providerSelection])

  const groupsTable = useClientTable({
    rows: groups,
    getSearchText: evidenceGroupSearchText,
  })
  const { setPage } = groupsTable
  useEffect(() => {
    setPage(1)
  }, [reportClass, setPage])

  const added = useMemo(() => new Set(addedQueries.map(normalizeQueryText)), [addedQueries])
  const columnCount = sentimentConfigured ? 6 : 5
  const visibleGroupKeys = groupsTable.rows.map((group) => group.key)
  const visibleGroupsExpanded = visibleGroupKeys.length > 0
    && visibleGroupKeys.every((key) => expandedRows.has(key))

  const toggleRow = (key: string) => {
    setExpandedRows(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const historyHeader = mode === 'mentions' ? 'Mention history' : 'Citation history'

  const filters = (
    <div className="query-evidence-filters [&_select]:min-h-9 pointer-coarse:[&_select]:min-h-11 pointer-coarse:[&_input]:min-h-11">
      <DataTableSearch
        value={groupsTable.query}
        onChange={groupsTable.setQuery}
        label="Find a query"
        placeholder="Search queries"
        className="query-evidence-search"
      />
      <label className="query-evidence-filter visibility-select">
        <span className="sr-only">Answer engine</span>
        <select value={providerSelection} onChange={event => { setProviderSelection(event.target.value); groupsTable.setPage(1) }}>
          <option value="">All engines</option>
          {providers.map(provider => <option key={provider} value={provider}>{providerDisplayName(provider)}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </label>
      <Button type="button" variant="outline" size="sm" className="gap-1 px-2" ref={optionsButton}
        aria-label="Evidence options" title="History, previews and row expansion"
        aria-expanded={optionsOpen} aria-controls={optionsId} onKeyDown={closeOptionsOnEscape} onClick={() => setOptionsOpen(!optionsOpen)}>
        <SlidersHorizontal size={15} aria-hidden />
        <ChevronDown className={optionsOpen ? 'rotate-180' : ''} size={14} aria-hidden />
      </Button>
    </div>
  )

  return (
    <QueryEvidenceSummary queryClass={undefined} actions={undefined} filters={filters}>
      <div className="query-evidence-view-row" id={optionsId} hidden={!optionsOpen}
        onKeyDown={closeOptionsOnEscape}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-label-13 text-secondary">History and previews</span>
          <div className="query-evidence-tabs" role="tablist" aria-label="History and previews">
            {(['mentions', 'citations'] as const).map(value => (
              <button
                key={value}
                id={`${panelId}-${value}`}
                type="button"
                role="tab"
                aria-controls={panelId}
                aria-selected={mode === value}
                tabIndex={mode === value ? 0 : -1}
                onClick={() => setMode(value)}
                onKeyDown={event => {
                  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                  event.preventDefault()
                  const next = event.key === 'Home' ? 'mentions' : event.key === 'End' ? 'citations' : value === 'mentions' ? 'citations' : 'mentions'
                  setMode(next)
                  document.getElementById(`${panelId}-${next}`)?.focus()
                }}
              >
                {value === 'mentions' ? 'Mentions' : 'Citations'}
              </button>
            ))}
          </div>
          <InfoTooltip text="Mentions track your brand or domain in answer text. Citations track your domain in source links. Each signal is measured independently." />
        </div>
        <div className="query-evidence-display-controls">
          <label className="query-evidence-preview-toggle">
            <input type="checkbox" checked={density === 'detailed'} onChange={event => setDensity(event.target.checked ? 'detailed' : 'compact')} />
            Show answer previews
          </label>
          <Button
            type="button"
            variant="ghost"
            className="pointer-coarse:min-h-11"
            disabled={visibleGroupKeys.length === 0}
            onClick={() => {
              setExpandedRows(previous => {
                const next = new Set(previous)
                for (const key of visibleGroupKeys) {
                  if (visibleGroupsExpanded) next.delete(key)
                  else next.add(key)
                }
                return next
              })
            }}
          >
            {visibleGroupsExpanded ? 'Collapse page' : 'Expand page'}
          </Button>
        </div>
      </div>
      <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${mode}`}>
        <div className="query-evidence-table-wrap">
          <table className="evidence-table query-evidence-table @max-[48rem]:block @max-[48rem]:w-full @max-[48rem]:min-w-0">
            <thead className="@max-[48rem]:sr-only">
              <tr>
                <th scope="col" className="tabular-nums">Query</th>
                <th scope="col">Mentioned</th>
                <th scope="col">Cited</th>
                {sentimentConfigured && <th scope="col" aria-label="Sentiment"><span className="inline-flex items-center">Sentiment<InfoTooltip text="Branded query rows show the favorable share of judged answers. Non-brand rows show only their unfavorable and mixed answers. Expanded engine rows show each stored answer’s sentiment; factual and unmentioned answers are not judgments." /></span></th>}
                <th scope="col" aria-label="Latest run">
                  <span className="inline-flex items-center">
                    Latest run
                    <span className="@max-[48rem]:hidden">
                      <InfoTooltip text="For each signal, we compare whether any answer mentioned or cited the project with the previous measured result. Counts can change while both signals stay the same. Expand a query to see both results." />
                    </span>
                  </span>
                </th>
                <th><span className="sr-only">Answer</span></th>
              </tr>
            </thead>
            {classRuns(groupsTable.rows).map(run => (
              <tbody className="@max-[48rem]:block" key={run.queryClass ?? 'unclassified'}>
                {run.rows.map(({ key: groupKey, phrase, queryClass, location, items, rawItems }) => {
                  const isExpanded = expandedRows.has(groupKey)
                  const isNewQuery = added.has(normalizeQueryText(phrase))
                  const queryIds = [...new Set(rawItems.map(item => item.queryId).filter((id): id is string => Boolean(id)))]
                  const sourceSnapshotIds = rawItems.map(item => item.sourceSnapshotId).filter((id): id is string => Boolean(id))
                  return (
                    <Fragment key={groupKey}>
                      <tr className={`query-evidence-row ${NARROW_ROW}`} onClick={() => toggleRow(groupKey)}>
                        <td className={QUERY_CELL}>
                          <button
                            type="button"
                            className="query-evidence-query"
                            aria-label={phrase}
                            aria-expanded={isExpanded}
                            onClick={event => { event.stopPropagation(); toggleRow(groupKey) }}
                          >
                            <span className="min-w-0">
                              <span className="text-copy-14-strong">{phrase}</span>
                            </span>
                            <ChevronRight size={16} aria-hidden="true" className={`hidden @max-[48rem]:block ${isExpanded ? 'rotate-90' : ''}`} />
                          </button>
                        </td>
                        <SignalCount items={rawItems} signal="mentions" />
                        <SignalCount items={rawItems} signal="citations" />
                        {sentimentConfigured && <td><SentimentQueryScore queryId={queryIds.length === 1 ? queryIds[0] : null} sourceSnapshotIds={queryIds.length > 1 ? [] : sourceSnapshotIds} queryClass={queryClass} location={compareLocations ? location : undefined} /></td>}
                        <td className="evidence-change-cell">
                          {isNewQuery ? <span className="query-evidence-new">new query</span> : <SignalStrip items={rawItems} compact={!isExpanded} />}
                        </td>
                        <td className="w-9 @max-[48rem]:hidden">
                          <ChevronRight size={16} aria-hidden="true" className={isExpanded ? 'rotate-90' : ''} />
                        </td>
                      </tr>
                      {isExpanded && items.some(item => item.runHistory.length > 0) && (
                        <tr className="query-evidence-history @max-[48rem]:block @max-[48rem]:[&>td]:block">
                          <td colSpan={columnCount}>
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-label-13 text-secondary">
                              {historyHeader}
                              <CitationTimeline history={mergeProviderHistories(items)} signal={mode} />
                            </div>
                          </td>
                        </tr>
                      )}
                      {isExpanded && items.map((item, index) => !item.provider && item.citationState === 'pending' ? (
                        <tr key={item.id} className="query-evidence-preview-row @max-[48rem]:block @max-[48rem]:[&>td]:block">
                          <td colSpan={columnCount} className="text-copy-14 text-secondary">
                            {PENDING_SENTENCE[item.pendingReason ?? 'no-check-yet']}
                          </td>
                        </tr>
                      ) : (
                        <Fragment key={item.id}>
                          <tr className={`query-evidence-engine-row ${NARROW_ROW}`}>
                            <td className={QUERY_CELL}>
                              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                                <div className="min-w-0 text-copy-13 text-secondary">
                                  <span className="text-copy-14 text-primary">{item.provider ? providerDisplayName(item.provider) : 'Unknown engine'}</span>{' '}
                                  {item.model && item.model !== openRouterRouteModel(item.provider) && (
                                    <span className="ml-1 wrap-anywhere" title={item.model}>{openRouterRouteModel(item.provider) ? formatModelName(item.model) : item.model}</span>
                                  )}
                                  {item.location && !compareLocations && <span className="block">{item.location}</span>}
                                  {historicalOnly(item) && <span className="block">Earlier check</span>}
                                </div>
                                {item.runHistory.length > 0 && (
                                  <div className="query-engine-history min-w-0"><CitationTimeline history={item.runHistory} signal={mode} /></div>
                                )}
                              </div>
                            </td>
                            {(['mentions', 'citations'] as const).map(signal => {
                              const answer = rawItems[index]!
                              const result = deriveStateForMode(answer.citationState, mentionDisplayStatus(answer), signal)
                              const state = result === ComputedTransitions.emerging ? CitationStates.cited
                                : result === ComputedTransitions.lost ? CitationStates['not-cited'] : result
                              const label = statusLabelForMode(state, signal)
                              return <td key={signal}>
                                {state === CitationStates.cited || state === CitationStates['not-cited'] ? <>
                                  <span aria-hidden="true" className="@max-[48rem]:hidden"><AnswerSignal present={state === CitationStates.cited} /></span>
                                  <span className="@min-[48rem]:sr-only">{label}</span>
                                </> : <CitationBadge state={state} className="rounded-none border-0 bg-transparent p-0 text-label-14" label={label} />}
                              </td>
                            })}
                            {sentimentConfigured && <td><SentimentAnswerOutcome queryId={item.queryId} sourceSnapshotIds={item.sourceSnapshotId ? [item.sourceSnapshotId] : []} queryClass={item.queryClass} provider={item.provider} location={item.location ?? null} /></td>}
                            <td className="evidence-change-cell">
                              {isNewQuery ? null : <SignalStrip items={[rawItems[index] ?? item]} compact />}
                            </td>
                            <td />
                          </tr>
                          {!historicalOnly(item) && item.sourceSnapshotId != null && (
                            <tr className="query-evidence-preview-row @max-[48rem]:block @max-[48rem]:[&>td]:block @max-[48rem]:[&>td]:px-3">
                              <td colSpan={columnCount}>
                                <EmbeddedEvidence
                                  key={JSON.stringify([mode, density, item.provider, item.location, item.sourceSnapshotId])}
                                  item={item}
                                  mode={mode}
                                  density={density}
                                />
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      ))}
                    </Fragment>
                  )
                })}
              </tbody>
            ))}
          </table>
        </div>
        {groupsTable.totalRows === 0 && (groupsTable.hasQuery || providerSelection) ? (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <p className="supporting-copy">No tracked queries match this filter.</p>
            {(groupsTable.hasQuery || providerSelection) && <Button type="button" variant="ghost" size="sm" onClick={() => {
              groupsTable.setQuery('')
              setProviderSelection('')
            }}>Clear filters</Button>}
          </div>
        ) : null}
        <DataTablePagination
          page={groupsTable.page}
          pageSize={groupsTable.pageSize}
          visibleRows={groupsTable.rows.length}
          totalRows={groupsTable.totalRows}
          onPageChange={groupsTable.setPage}
          itemLabel={groupsTable.hasQuery || providerSelection ? 'matches' : 'queries'}
        />
      </div>
      <p className="sr-only" aria-live="polite">
        History and previews show {mode === 'citations' ? 'citations (sources)' : 'mentions (answer text)'}.
      </p>
    </QueryEvidenceSummary>
  )
}

export function buildHighlightGroups(item: Pick<CitationInsightVm, 'matchedTerms' | 'mentionedCompetitorDomains' | 'mentionedCompetitorTerms' | 'recommendedCompetitors'>): HighlightTermGroup[] {
  const brandTerms = (item.matchedTerms ?? []).filter(t => t.trim().length > 2)
  const competitorTerms = competitorHighlightTerms(item)
  const groups: HighlightTermGroup[] = []
  if (brandTerms.length > 0) groups.push({ terms: brandTerms, className: 'answer-highlight-brand' })
  if (competitorTerms.length > 0) groups.push({ terms: competitorTerms, className: 'answer-highlight-competitor' })
  return groups
}

export function isCitedCompetitorDomain(item: CitationInsightVm, domain: string): boolean {
  const normalized = domain.toLowerCase().replace(/^www\./, '')
  return (item.citedCompetitorDomains ?? []).some(
    candidate => candidate.toLowerCase().replace(/^www\./, '') === normalized,
  )
}

function EmbeddedEvidence({ item, mode, density }: {
  item: CitationInsightVm
  mode: CoverageMode
  density: Density
}) {
  const [expanded, setExpanded] = useState(false)
  const compact = density === 'compact'
  const showAnswer = mode === 'mentions'
  if (showAnswer && !item.answerSnippet.trim()) return <AnswerInlinePanel item={item} />
  const showLabel = showAnswer ? 'View full answer' : 'View sources'
  const hideLabel = !compact ? 'Show preview' : showAnswer ? 'Hide answer' : 'Hide sources'
  return (
    <div className="query-evidence-preview space-y-3">
      {(compact || (showAnswer && item.answerSnippet.length > ANSWER_PREVIEW_MAX)) && (
        <Button type="button" variant="outline" size="sm" className="pointer-coarse:min-h-11" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          <ChevronRight size={16} aria-hidden="true" className={expanded ? 'rotate-90' : ''} />
          {expanded ? hideLabel : showLabel}
        </Button>
      )}
      {(expanded || !compact) && (showAnswer
        ? <AnswerInlinePanel item={item} preview={!expanded} />
        : <EvidenceInlinePanel item={item} mode={mode} />)}
      {(expanded || !compact) && item.servedModel && (
        <details className="av-details text-copy-13 text-secondary wrap-anywhere">
          <summary>Model details</summary>
          <p>{providerDisplayName(item.provider)} answered with <strong>{item.servedModel}</strong>.
            {item.model && item.model !== item.servedModel && item.model !== openRouterRouteModel(item.provider) && <> The check requested {item.model}.</>}
          </p>
        </details>
      )}
    </div>
  )
}

function EvidenceInlinePanel({ item, mode, onViewFull }: {
  item: CitationInsightVm
  mode: CoverageMode
  onViewFull?: () => void
}) {
  const [answerExpanded, setAnswerExpanded] = useState(false)
  const [sourcesExpanded, setSourcesExpanded] = useState(false)
  if (mode === 'mentions') return <AnswerInlinePanel item={item} onViewFull={onViewFull} />

  const sources = item.evidenceUrls.length > 0
    ? item.evidenceUrls.map(url => ({ uri: url, title: item.groundingSources.find(source => source.uri === url)?.title }))
    : item.groundingSources
  const onlyMergedSources = !!item.mergedSources?.length && sources.length === 0 && item.citedDomains.length === 0
  const notMeasured = item.citationState === 'not-measured'
  return (
    <div className="query-evidence-preview space-y-3">
      {!onlyMergedSources && <>
        <p className="text-copy-13-strong text-secondary">
          {item.evidenceUrls.length > 0 ? 'Cited sources' : sources.length > 0 ? 'Grounding sources' : notMeasured ? 'Sources' : 'Cited domains'}
        </p>
        {notMeasured && sources.length === 0 && item.citedDomains.length === 0 ? (
          <p className="text-copy-14 text-secondary">{CITATION_NOT_MEASURED.sources}</p>
        ) : sources.length > 0 ? (
          <ul className="space-y-4">
            {sources.slice(0, sourcesExpanded ? undefined : 6).map((source, index) => (
              <li key={`${index}-${source.uri}`} className="min-w-0">
                <SourceLink url={source.uri} title={source.title} />
                {isCitedCompetitorDomain(item, hostOf(source.uri) ?? '') && <p className="mt-1 text-copy-13 text-secondary">Competitor source</p>}
              </li>
            ))}
          </ul>
        ) : item.citedDomains.length > 0 ? (
          <ul className="space-y-1 text-label-14 text-secondary">
            {item.citedDomains.slice(0, sourcesExpanded ? undefined : 6).map(domain => (
              <li key={domain} className="[overflow-wrap:anywhere]">
                {domain}{isCitedCompetitorDomain(item, domain) ? ' · competitor source' : ''}
              </li>
            ))}
          </ul>
        ) : <p className="text-copy-14 text-secondary">No cited sources captured for this run.</p>}
        {(sources.length > 6 || (sources.length === 0 && item.citedDomains.length > 6)) && (
          <Button type="button" variant="ghost" className="pointer-coarse:min-h-11" aria-expanded={sourcesExpanded} onClick={() => setSourcesExpanded(expanded => !expanded)}>
            {sourcesExpanded ? 'Show fewer sources' : 'View all sources'}
          </Button>
        )}
      </>}
      <MergedSources answers={item.mergedSources} />
      {item.answerSnippet.trim() ? (
        <details open={answerExpanded} className="border-t border-subtle pt-1">
          <summary className="min-h-11 cursor-pointer py-3 text-label-14 text-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400" onClick={event => { event.preventDefault(); setAnswerExpanded(expanded => !expanded) }}>Answer text</summary>
          {answerExpanded && <AnswerInlinePanel item={item} onViewFull={onViewFull} contextOnly />}
        </details>
      ) : <p className="text-copy-14 text-secondary">No answer text captured for this run.</p>}
    </div>
  )
}

function AnswerInlinePanel({
  item,
  onViewFull,
  preview = Boolean(onViewFull),
  contextOnly = false,
}: {
  item: CitationInsightVm
  onViewFull?: () => void
  preview?: boolean
  contextOnly?: boolean
}) {
  const { matchedTerms, mentionedCompetitorDomains, mentionedCompetitorTerms, recommendedCompetitors } = item
  const groups = useMemo(
    () => buildHighlightGroups({ matchedTerms, mentionedCompetitorDomains, mentionedCompetitorTerms, recommendedCompetitors }),
    [matchedTerms, mentionedCompetitorDomains, mentionedCompetitorTerms, recommendedCompetitors],
  )
  const hasAnswer = item.answerSnippet.trim().length > 0
  if (!hasAnswer) {
    return (
      <p className="text-copy-14 text-secondary">
        No answer text captured for this run.
      </p>
    )
  }

  const truncated = item.answerSnippet.length > ANSWER_PREVIEW_MAX

  return (
    <div className="query-evidence-preview space-y-3">
      {!contextOnly && <p className="text-copy-13-strong text-secondary">Answer text</p>}
      <AnswerMarkdown headingLevel={4} highlightGroups={groups} previewLength={preview ? ANSWER_PREVIEW_MAX : undefined}>
        {item.answerSnippet}
      </AnswerMarkdown>
      {((!contextOnly && item.citedDomains.length > 0) || (item.mentionedCompetitorDomains?.length ?? 0) > 0) && (
        <dl className="space-y-2 text-label-13 text-secondary">
          {!contextOnly && item.citedDomains.length > 0 && (
            <div>
              <dt className="text-label-13-strong">Cited domains</dt>
              <dd className="flex flex-wrap gap-x-3 gap-y-1">
                {item.citedDomains.slice(0, onViewFull ? 6 : undefined).map(d => (
                  <span
                    key={`c-${d}`}
                    className="[overflow-wrap:anywhere]"
                  >
                    {d}{isCitedCompetitorDomain(item, d) ? ' · competitor source' : ''}
                  </span>
                ))}
                {onViewFull && item.citedDomains.length > 6 && (
                  <span>+{item.citedDomains.length - 6} more</span>
                )}
              </dd>
            </div>
          )}
          {(item.mentionedCompetitorDomains?.length ?? 0) > 0 && (
            <div>
              <dt className="text-label-13-strong">Competitors in answer</dt>
              <dd className="flex flex-wrap gap-x-3 gap-y-1">
                {item.mentionedCompetitorDomains!.slice(0, onViewFull ? 4 : undefined).map(d => (
                  <span
                    key={`co-${d}`}
                    className="[overflow-wrap:anywhere]"
                  >
                    {d}
                  </span>
                ))}
                {onViewFull && item.mentionedCompetitorDomains!.length > 4 && (
                  <span>+{item.mentionedCompetitorDomains!.length - 4} more</span>
                )}
              </dd>
            </div>
          )}
        </dl>
      )}
      {truncated && onViewFull && (
        <Button
          type="button"
          variant="ghost"
          className="pointer-coarse:min-h-11"
          onClick={(e) => { e.stopPropagation(); e.currentTarget.focus({ preventScroll: true }); onViewFull() }}
        >
          View full answer
        </Button>
      )}
    </div>
  )
}
