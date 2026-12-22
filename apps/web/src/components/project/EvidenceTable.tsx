import { Fragment, useId, useMemo, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { CitationStates, ComputedTransitions, hostOf, MentionStates, normalizeQueryText, openRouterRouteModel, type QueryClass } from '@canonry/canonry-contracts'

import { Button } from '../ui/button.js'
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
import type { CitationInsightVm, CitationState, RunHistoryPoint } from '../../view-models.js'

export type CoverageMode = 'citations' | 'mentions'
type Density = 'compact' | 'detailed'
type QueryClassSelection = 'all' | QueryClass | 'unclassified'
type SignalTone = 'positive' | 'negative' | 'neutral' | 'pending'

export interface EvidenceSignalSummary {
  key: CoverageMode
  label: string
  tone: SignalTone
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
    return { key: mode, label: mode === 'mentions' ? 'Still mentioned' : 'Still cited', tone: 'neutral' }
  }
  return { key: mode, label: `No ${subject}`, tone: 'neutral' }
}

export function summarizeSignalHistory(history: RunHistoryPoint[], mode: CoverageMode): EvidenceSignalSummary {
  return summarizeProjectedSignalHistory(historyForMode(history, mode), mode)
}

export function summarizeSignalsForItems(items: CitationInsightVm[]): EvidenceSignalSummary[] {
  const mentionHistory = mergeProviderHistories(projectItemsForMode(items, 'mentions'))
  const citationHistory = mergeProviderHistories(items)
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
      : signal.tone === 'pending'
        ? 'text-caution'
        : 'text-secondary'
  return (
    <span className={toneClass}>
      {signal.label}
    </span>
  )
}

function SignalStrip({ items }: { items: CitationInsightVm[] }) {
  return (
    <div className="query-evidence-signals" aria-label="Latest run mention and citation signals">
      {summarizeSignalsForItems(items).map(signal => (
        <SignalLabel key={signal.key} signal={signal} />
      ))}
    </div>
  )
}

/**
 * The top of Query evidence: the section's actions on the right, then the
 * Sentiment block at the section's full width, its legend under its title and
 * Manage sentiment in its title row when the section has actions. While
 * evidence loads or after it fails, the actions appear on their own.
 */
export function QueryEvidenceSummary({ queryClass, actions }: { queryClass?: QueryClassSelection; actions?: ReactNode }) {
  return (
    <>
      {/* Without a query class (evidence loading or failed) there is no Sentiment block, so Manage sentiment joins the actions. */}
      {actions ? <div className="query-evidence-toolbar"><div className="query-evidence-actions">{!queryClass && <SentimentControls />}{actions}</div></div> : null}
      {queryClass ? <SentimentHeadlines queryClass={queryClass} manage={Boolean(actions)} /> : null}
    </>
  )
}

export function EvidenceTable({
  evidence,
  compareLocations = false,
  defaultDensity = 'detailed',
  providerSelection: controlledProvider,
  onProviderSelectionChange,
  addedQueries = [],
  actions,
  actionPanel,
}: {
  evidence: CitationInsightVm[]
  compareLocations?: boolean
  defaultDensity?: Density
  providerSelection?: string
  onProviderSelectionChange?: (provider: string) => void
  /**
   * Queries first tracked in the latest sweep (`movementComparison.addedQueries`).
   * Only these read "new query": a query whose history is merely short (an
   * engine new to an old query, a first sweep) keeps its signal labels.
   */
  addedQueries?: readonly string[]
  /** The section's actions, at the right of the row above the sentiment bars. */
  actions?: ReactNode
  /** What an action opens (the query editor), directly under the bars. */
  actionPanel?: ReactNode
}) {
  const { openEvidence } = useDrawer()
  const embedded = isEmbed()
  const panelId = useId()
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set())
  const sentimentConfigured = useSentimentConfigured() && !embedded
  const [mode, setMode] = useState<CoverageMode>('mentions')
  const [density, setDensity] = useState<Density>(defaultDensity)
  const [selectedClass, setSelectedClass] = useState<QueryClassSelection>('all')
  const queryClassSelection = embedded ? 'all' : selectedClass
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

  const presenceVerb = mode === 'mentions' ? 'mentioned' : 'cited'
  const historyHeader = mode === 'mentions' ? 'Mention History' : 'Citation History'
  const countNoun = mode === 'mentions' ? 'mentioned' : 'cited'

  return (
    <div className="query-evidence">
      {!embedded && <QueryEvidenceSummary queryClass={queryClassSelection} actions={actions} />}
      {!embedded && actionPanel}
      <div className="query-evidence-view-row">
        <div className="flex items-center gap-3">
          <div className="query-evidence-tabs" role="tablist" aria-label="Citation tracking view">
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
      {evidence.length > 0 || providerSelection ? (
        <div className="query-evidence-filters">
          <DataTableSearch
            value={groupsTable.query}
            onChange={groupsTable.setQuery}
            label="Find a query"
            placeholder="Find a query"
            className="query-evidence-search"
          />
          <label className="query-evidence-filter">
            <span className="sr-only">Answer engine</span>
            <select value={providerSelection} onChange={event => { setProviderSelection(event.target.value); groupsTable.setPage(1) }}>
              <option value="">All engines</option>
              {providers.map(provider => <option key={provider} value={provider}>{providerDisplayName(provider)}</option>)}
            </select>
          </label>
          {!embedded && (
            <label className="query-evidence-filter">
              <span className="sr-only">Query class</span>
              <select value={queryClassSelection} onChange={event => { setSelectedClass(event.target.value as QueryClassSelection); groupsTable.setPage(1) }}>
                <option value="all">All queries</option>
                <option value="branded">Branded</option>
                <option value="non-brand">Non-brand</option>
                <option value="unclassified">Unclassified</option>
              </select>
            </label>
          )}
        </div>
      ) : null}
      <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-${mode}`}>
        <div className="query-evidence-table-wrap">
          <table className="evidence-table query-evidence-table">
            <thead>
              <tr>
                <th scope="col">Query</th>
                <th scope="col">Status</th>
                {sentimentConfigured && <th scope="col" aria-label="Sentiment"><span className="inline-flex items-center">Sentiment<InfoTooltip text="Branded query rows show the favorable share of judged answers. Non-brand rows show only their unfavorable and mixed answers. Expanded engine rows show each stored answer’s sentiment; factual and unmentioned answers are not judgments." /></span></th>}
                <th scope="col">{historyHeader}</th>
                <th scope="col">Latest run</th>
                <th><span className="sr-only">Answer</span></th>
              </tr>
            </thead>
            {classRuns(groupsTable.rows).map(run => (
              <tbody key={run.queryClass ?? 'unclassified'}>
                {!embedded && (
                  <tr className="query-evidence-group">
                    <th scope="rowgroup" colSpan={columnCount}>
                      {queryClassLabel(run.queryClass)} ({classQueryCounts.get(run.queryClass)?.size ?? 0})
                    </th>
                  </tr>
                )}
                {run.rows.map(({ key: groupKey, phrase, queryClass, location, items, rawItems }) => {
                  const isExpanded = expandedRows.has(groupKey)
                  const groupIndex = visibleGroupKeys.indexOf(groupKey)
                  const metadataId = embedded ? undefined : `${panelId}-query-${groupIndex}`
                  const isNewQuery = added.has(normalizeQueryText(phrase))
                  // The API's rule over the engine rows in view: not measured
                  // only when no engine's answer carries sources.
                  const aggState = queryCitationState(items.map(i => i.citationState))

                  const queryIds = [...new Set(rawItems.map(item => item.queryId).filter((id): id is string => Boolean(id)))]
                  const sourceSnapshotIds = rawItems.map(item => item.sourceSnapshotId).filter((id): id is string => Boolean(id))
                  const mergedHistory = mergeProviderHistories(items)
                  const presentCount = items.filter(i => i.citationState === CitationStates.cited || i.citationState === ComputedTransitions.emerging).length
                  const notMeasuredCount = mode === 'citations' ? items.filter(i => i.citationState === CitationStates['not-measured']).length : 0
                  const ratioBase = items.filter(measuredSignal).length
                  // One engine can supply multiple answers for the same query.
                  const ratioText = `${presentCount} of ${ratioBase} ${embedded ? 'answers' : 'engines'} ${countNoun}${notMeasuredCount > 0 ? `, ${notMeasuredCount} not measured` : ''}`

                  return (
                    <Fragment key={groupKey}>
                      <tr className="query-evidence-row" onClick={() => toggleRow(groupKey)}>
                        <td className="evidence-query-cell">
                          <button
                            type="button"
                            className="query-evidence-query"
                            aria-label={phrase}
                            aria-describedby={metadataId}
                            aria-expanded={isExpanded}
                            onClick={event => { event.stopPropagation(); toggleRow(groupKey) }}
                          >
                            <ChevronRight size={16} aria-hidden="true" className={isExpanded ? 'rotate-90' : ''} />
                            <span className="min-w-0">
                              <span>{phrase}</span>
                              {metadataId && (
                                <span id={metadataId} className="query-evidence-meta">
                                  <span>{queryClassLabel(queryClass)}</span>
                                  {compareLocations && <span>{location ?? 'No location'}</span>}
                                </span>
                              )}
                            </span>
                          </button>
                        </td>
                        <td>
                          <div className="flex items-center gap-2">
                            <CitationBadge state={aggState} label={statusLabelForMode(aggState, mode)} className="rounded-none border-0 bg-transparent p-0 text-label-14" />
                            {ratioBase > 0 ? (
                              <span
                                className="text-label-14 text-secondary tabular-nums"
                                aria-label={ratioText}
                                title={ratioText}
                              >
                                {presentCount}/{ratioBase}
                              </span>
                            ) : null}
                          </div>
                        </td>
                        {sentimentConfigured && <td><SentimentQueryScore queryId={queryIds.length === 1 ? queryIds[0] : null} sourceSnapshotIds={queryIds.length > 1 ? [] : sourceSnapshotIds} queryClass={queryClass} location={compareLocations ? location : undefined} /></td>}
                        <td>
                          <CitationTimeline history={mergedHistory} signal={mode} />
                        </td>
                        <td className="evidence-change-cell">
                          {isNewQuery ? <span className="query-evidence-new">new query</span> : <SignalStrip items={rawItems} />}
                        </td>
                        <td />
                      </tr>
                      {isExpanded && items.map((item, index) => (
                        <Fragment key={item.id}>
                          <tr className="query-evidence-engine-row">
                            <td className="evidence-query-cell">
                              <span className="text-label-14 text-secondary">{item.provider ? providerDisplayName(item.provider) : 'Awaiting engine'}</span>
                            </td>
                            <td>
                              <CitationBadge
                                state={item.citationState}
                                className="rounded-none border-0 bg-transparent p-0 text-label-14"
                                label={statusLabelForMode(item.citationState, mode)}
                              />
                            </td>
                            {sentimentConfigured && <td><SentimentAnswerOutcome queryId={item.queryId} sourceSnapshotIds={item.sourceSnapshotId ? [item.sourceSnapshotId] : []} queryClass={item.queryClass} provider={item.provider} location={item.location ?? null} /></td>}
                            <td>
                              <CitationTimeline history={item.runHistory} signal={mode} />
                            </td>
                            <td className="evidence-change-cell">
                              {/* The query row already says "new query"; every engine is new with it. */}
                              {isNewQuery ? null : <SignalStrip items={[rawItems[index] ?? item]} />}
                            </td>
                            <td>
                              {!embedded && <Button
                                variant="ghost"
                                className="pointer-coarse:min-h-11"
                                type="button"
                                title={`View ${item.provider ? providerDisplayName(item.provider) : 'saved'} answer for ${item.query}`}
                                onClick={(e) => { e.stopPropagation(); e.currentTarget.focus({ preventScroll: true }); void openEvidence(item.id) }}
                              >
                                View
                              </Button>}
                            </td>
                          </tr>
                          {(embedded ? item.sourceSnapshotId != null : density === 'detailed') && (
                            <tr className="query-evidence-preview-row">
                              <td colSpan={columnCount}>
                                {embedded ? (
                                  <EmbeddedEvidence
                                    key={JSON.stringify([mode, density, item.provider, item.location, item.sourceSnapshotId])}
                                    item={item}
                                    mode={mode}
                                    density={density}
                                  />
                                ) : (
                                  <EvidenceInlinePanel key={mode} item={item} mode={mode} onViewFull={() => openEvidence(item.id)} />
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
          <p className="supporting-copy mt-3">No tracked queries match this filter.</p>
        ) : null}
        <DataTablePagination
          page={groupsTable.page}
          pageSize={groupsTable.pageSize}
          visibleRows={groupsTable.rows.length}
          totalRows={groupsTable.totalRows}
          onPageChange={groupsTable.setPage}
          itemLabel={groupsTable.hasQuery || queryClassSelection !== 'all' || providerSelection ? 'matches' : 'queries'}
        />
      </div>
      <p className="sr-only" aria-live="polite">
        Showing {presenceVerb === 'cited' ? 'citations (sources)' : 'mentions (answer text)'}.
      </p>
    </div>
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
