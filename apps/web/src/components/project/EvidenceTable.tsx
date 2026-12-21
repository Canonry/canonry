import type { VisibilitySelectionState } from '../../lib/measurement-view-url.js'
import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, SlidersHorizontal } from 'lucide-react'
import { CitationStates, ComputedTransitions, formatModelName, hostOf, MentionStates, normalizeQueryText, openRouterRouteModel, type QueryClass } from '@canonry/canonry-contracts'

import { Button } from '../ui/button.js'
import { AnswerSignal } from '../shared/AnswerSignal.js'
import { CitationBadge } from '../shared/CitationBadge.js'
import {
  DataTablePagination,
  DataTableSearch,
  useClientTable,
} from '../shared/DataTableControls.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { MergedSources, SourceLink } from '../shared/SourceLink.js'
import { AnswerMarkdown } from '../shared/AnswerMarkdown.js'
import { SentimentControls, SentimentHeadlines, SentimentQueryScore, SentimentAnswerOutcome, useSentimentConfigured } from './SentimentSection.js'
import { CitationTimeline, mergeProviderHistories } from './CitationTimeline.js'
import { useDrawer } from '../../hooks/use-drawer.js'
import { isEmbed } from '../../api.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { competitorHighlightTerms, type HighlightTermGroup } from '../../lib/highlight.js'
import { CITATION_NOT_MEASURED } from '../../lib/citation-not-measured-copy.js'
import { queryCitationState } from '../../lib/query-citation-state.js'
import { mentionDisplayStatus, type MentionDisplayStatus } from '../../lib/mention-display-status.js'
import type { CitationInsightVm, CitationState, PendingReason, RunHistoryPoint } from '../../view-models.js'

export type CoverageMode = 'citations' | 'mentions'
type Density = 'compact' | 'detailed'
type QueryClassSelection = 'all' | QueryClass | 'unclassified'
// Reflow at the pane width, keeping one set of interactive rows.
const NARROW_ROW = '@max-[48rem]:grid @max-[48rem]:grid-cols-2 @max-[48rem]:items-center @max-[48rem]:border-b @max-[48rem]:border-default @max-[48rem]:py-2 @max-[48rem]:[&>td]:min-w-0 @max-[48rem]:[&>td]:border-0 @max-[48rem]:[&>td]:px-1 @max-[48rem]:[&>td]:py-1'
const QUERY_CELL = 'evidence-query-cell @max-[48rem]:col-span-full @max-[48rem]:w-full [overflow-wrap:anywhere]'
type SignalTone = 'positive' | 'negative' | 'neutral' | 'pending'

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

function queryClassLabel(queryClass: QueryClass | null): string {
  return queryClass === 'branded' ? 'Branded' : queryClass === 'non-brand' ? 'Non-brand' : 'Unclassified'
}

/** Rows read Non-brand first, then Branded, then anything the project could not classify. */
function queryClassRank(queryClass: QueryClass | null): number {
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
      // 'emerging' / 'lost' are collapsed by deriveStateForMode in mentions mode,
      // but fall through here defensively if a caller passes them anyway.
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
  // A run whose answers carry no sources observed no citation: the latest one
  // says so, and an earlier one is skipped, so it is never lost, new or first.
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
  // Keep the timeline intact, but give the Latest run column the same
  // completed answers as the counts. A cancelled or in-progress run can be
  // newer. If the snapshot has rolled out of history, no change is known.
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
  // Earlier engines can establish presence in the comparison check. They
  // cannot supply results for the current sweep or a later unfinished one.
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
      // Pending is not something to fix, so it stays gray (amber marks only a fix).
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
  // Only condense paired, measured results. The expanded query still
  // shows both signals, and each engine keeps its full accessible labels.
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
  /**
   * Queries first tracked in the latest sweep (`movementComparison.addedQueries`).
   * Only these read "new query": a query whose history is merely short (an
   * engine new to an old query, a first sweep) keeps its signal labels.
   */
  addedQueries?: readonly string[]
  /** Query management stays beside the search and filters. */
  actions?: ReactNode
  actionPanel?: ReactNode
  locationFilters?: ReactNode
}) {
  const { openEvidence } = useDrawer()
  const embedded = isEmbed()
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
  const sentimentConfigured = useSentimentConfigured() && !embedded
  const [mode, setMode] = useState<CoverageMode>('mentions')
  const viewAnswer = (id: string) => mode === 'citations' ? openEvidence(id, 'sources') : openEvidence(id)
  const [density, setDensity] = useState<Density>(defaultDensity)
  // Embed shows one row per query across every class.
  const queryClassSelection = embedded ? 'all' : reportClass === 'unknown' ? 'unclassified' : reportClass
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
      // Each query gets one row in the embed. Keep every saved answer under it.
      const queryClass = embedded ? null : (rawItem.queryClass ?? null)
      const location = !embedded && compareLocations ? (rawItem.location ?? null) : null
      const key = JSON.stringify([phrase, queryClass, location])
      const existing = map.get(key) ?? { key, phrase, queryClass, location, items: [], rawItems: [] }
      existing.items.push(projectItemForMode(rawItem, mode))
      existing.rawItems.push(rawItem)
      map.set(key, existing)
    }
    const rows = [...map.values()]
    return embedded ? rows : rows.sort((a, b) => queryClassRank(a.queryClass) - queryClassRank(b.queryClass))
  }, [evidence, mode, compareLocations, providerSelection, embedded])
  const classGroups = useMemo(() => groups.filter(group =>
    queryClassSelection === 'all'
    || (queryClassSelection === 'unclassified' ? group.queryClass === null : group.queryClass === queryClassSelection),
  ), [groups, queryClassSelection])
  const groupsTable = useClientTable({
    rows: classGroups,
    getSearchText: evidenceGroupSearchText,
  })
  const { setPage } = groupsTable
  useEffect(() => {
    setPage(1)
  }, [queryClassSelection, setPage])
  // Each class heading counts that class's queries across every page, after the
  // filters; a compared location adds rows, never queries.
  const classQueryCounts = useMemo(() => {
    const phrases = new Map<QueryClass | null, Set<string>>()
    if (embedded) return phrases
    for (const group of groupsTable.filteredRows) {
      const set = phrases.get(group.queryClass) ?? new Set<string>()
      set.add(group.phrase)
      phrases.set(group.queryClass, set)
    }
    return phrases
  }, [groupsTable.filteredRows, embedded])
  const added = useMemo(() => new Set(addedQueries.map(normalizeQueryText)), [addedQueries])
  const columnCount = sentimentConfigured ? 6 : 5
  const selectedClass = queryClassSelection === 'unclassified' ? null : queryClassSelection
  const classHeading = selectedClass === 'all' ? null
    : `${queryClassLabel(selectedClass)} queries (${classQueryCounts.get(selectedClass)?.size ?? 0})`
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
    <QueryEvidenceSummary queryClass={embedded ? undefined : queryClassSelection} actions={embedded ? undefined : actions} filters={filters}>
      {!embedded && actionPanel}
      {!embedded && locationFilters}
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
          {classHeading && <p className="py-2 text-label-13-strong tabular-nums @min-[48rem]:hidden" aria-hidden="true">{classHeading}</p>}
          <table className="evidence-table query-evidence-table @max-[48rem]:block @max-[48rem]:w-full @max-[48rem]:min-w-0">
            <thead className="@max-[48rem]:sr-only">
              <tr>
                <th scope="col" className="tabular-nums">{classHeading ?? 'Query'}</th>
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
                {selectedClass === 'all' && !embedded && <tr className="query-evidence-group @max-[48rem]:block @max-[48rem]:[&>th]:block">
                  <th scope="rowgroup" colSpan={columnCount}>
                    {queryClassLabel(run.queryClass)} <span className="text-secondary text-label-13 tabular-nums">({classQueryCounts.get(run.queryClass)?.size ?? 0})</span>
                  </th>
                </tr>}
                {run.rows.map(({ key: groupKey, phrase, queryClass, location, items, rawItems }) => {
                  const isExpanded = expandedRows.has(groupKey)
                  const groupIndex = visibleGroupKeys.indexOf(groupKey)
                  const metadataId = embedded ? undefined : `${panelId}-query-${groupIndex}`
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
                            aria-describedby={metadataId}
                            aria-expanded={isExpanded}
                            onClick={event => { event.stopPropagation(); toggleRow(groupKey) }}
                          >
                            <span className="min-w-0">
                              <span className="text-copy-14-strong">{phrase}</span>
                              {metadataId && (
                                <span id={metadataId} className={compareLocations ? 'query-evidence-meta' : 'query-evidence-meta sr-only'}>
                                  <span>{queryClassLabel(queryClass)}</span>
                                  {compareLocations && <span>{location ?? 'No location'}</span>}
                                </span>
                              )}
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
                              // The signal columns describe presence. Changes have their own column.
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
                              {/* The query row already says "new query"; every engine is new with it. */}
                              {isNewQuery ? null : <SignalStrip items={[rawItems[index] ?? item]} compact />}
                            </td>
                            <td>
                              {!historicalOnly(item) && !embedded && <Button
                                variant="ghost"
                                className="pointer-coarse:min-h-11"
                                type="button"
                                title={`View ${item.provider ? providerDisplayName(item.provider) : 'saved'} answer for ${item.query}`}
                                onClick={(e) => { e.stopPropagation(); e.currentTarget.focus({ preventScroll: true }); viewAnswer(item.id) }}
                              >
                                View
                              </Button>}
                            </td>
                          </tr>
                          {!historicalOnly(item) && (embedded ? item.sourceSnapshotId != null : density === 'detailed') && (
                            <tr className="query-evidence-preview-row @max-[48rem]:block @max-[48rem]:[&>td]:block @max-[48rem]:[&>td]:px-3">
                              <td colSpan={columnCount}>
                                {embedded ? (
                                  <EmbeddedEvidence
                                    key={JSON.stringify([mode, density, item.provider, item.location, item.sourceSnapshotId])}
                                    item={item}
                                    mode={mode}
                                    density={density}
                                  />
                                ) : (
                                  <EvidenceInlinePanel key={mode} item={item} mode={mode} onViewFull={() => viewAnswer(item.id)} />
                                )}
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
        {groupsTable.totalRows === 0 && (groupsTable.hasQuery || queryClassSelection !== 'all' || providerSelection) ? (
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

// The embed has no drawer. Keep the toggle above the saved answer so expanding
// it leaves both the beginning of the answer and the focused control in view.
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
