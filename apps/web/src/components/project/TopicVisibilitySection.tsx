import { useId, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { formatPercent, RatioUnits } from '@canonry/canonry-contracts'
import type { VisibilityStatsDto } from '@canonry/canonry-api-client'
import { getApiV1ProjectsByNameVisibilityStatsOptions } from '@canonry/canonry-api-client/react-query'
import { heyClient, isDashboardManagedSweeps } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { CITATION_NOT_MEASURED } from '../../lib/citation-not-measured-copy.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { STATIC_VISIBILITY_STALE_MS } from '../../queries/query-client.js'
import { AnswerEngineLabel } from '../shared/AnswerEngineLabel.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { SegmentedRadioGroup, type SegmentedRadioOption } from '../shared/SegmentedRadioGroup.js'
import { Button } from '../ui/button.js'
import { MANAGED_SWEEPS_COPY } from './ManagedSweepStatus.js'

type ByTopic = NonNullable<VisibilityStatsDto['byTopic']>
type TopicRow = ByTopic['rows'][number]
type TopicClass = ByTopic['queryClass']
/** The class this card asks for. `pooled` is only ever an answer: a project with no brand name to split by. */
type RequestedClass = Exclude<TopicClass, 'pooled'>
type TopicWindow = 'latest' | '30d' | '90d' | 'all'
/** The counts behind one row's figures, and behind each engine's under it. */
type TopicCounts = Pick<TopicRow, 'total' | 'checked' | 'mentioned' | 'cited' | 'mentionRate' | 'citedRate' | 'citationMeasured' | 'citationNotMeasured'>

/** Topic ids are UUIDs, so this key cannot collide with one. */
const UNASSIGNED_KEY = 'unassigned'

const CLASS_OPTIONS: readonly SegmentedRadioOption<RequestedClass>[] = [
  { value: 'non-brand', label: 'Non-brand', description: 'Queries that do not name you.' },
  { value: 'branded', label: 'Branded', description: 'Queries that name you, where a mention is nearly certain.' },
]

const CLASS_LABEL: Record<TopicClass, string> = {
  'non-brand': 'Non-brand queries',
  branded: 'Branded queries',
  pooled: 'All queries',
}

const WINDOW_OPTIONS: readonly SegmentedRadioOption<TopicWindow>[] = [
  { value: 'latest', label: 'Latest check' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
  { value: 'all', label: 'All' },
]

const WINDOW_DAYS: Record<'30d' | '90d', number> = { '30d': 30, '90d': 90 }

const HELP = 'Mentioned: the answer names you. Cited: its sources link to your site. Each topic counts the answers to the queries in it today, in one query class, so earlier answers count under the topic each query is in now. Unassigned holds the queries with no topic. Missing answers never count as misses. Not measured: the engine returns no sources, so its citations cannot be checked.'

const POOLED_HELP = 'This project has no brand name to split branded from non-brand queries, so every query counts together.'

function noChecksCopy(timeWindow: TopicWindow): string {
  if (timeWindow === '30d' || timeWindow === '90d') return `No checks in the last ${WINDOW_DAYS[timeWindow]} days.`
  return isDashboardManagedSweeps() ? MANAGED_SWEEPS_COPY : 'Topic results appear after your first check.'
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many
}

/** The day the window starts, as the date-only form the API reads as that UTC day's start. */
function windowStart(days: number, now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days)).toISOString().slice(0, 10)
}

function windowQuery(timeWindow: TopicWindow, today: Date): { lastRuns?: number; since?: string } {
  if (timeWindow === 'latest') return { lastRuns: 1 }
  if (timeWindow === 'all') return {}
  return { since: windowStart(WINDOW_DAYS[timeWindow], today) }
}

/** How many checks a longer window pooled. The window control already names the latest check. */
function windowMeta(timeWindow: TopicWindow, runCount: number): string | null {
  return timeWindow === 'latest' ? null : `${runCount} ${plural(runCount, 'check', 'checks')}`
}

function rowKey(row: TopicRow): string {
  return row.topicId ?? UNASSIGNED_KEY
}

/** Every topic shows, even an empty one; an Unassigned row with no queries in either class is noise, as in the CLI. */
function isShown(row: TopicRow): boolean {
  return row.topicId !== null || row.queryCount > 0 || row.otherClassQueryCount > 0
}

function queryCountLabel(count: number, queryClass: TopicClass): string {
  const qualifier = queryClass === 'pooled' ? '' : `${queryClass === 'branded' ? 'branded' : 'non-brand'} `
  return count === 0 ? `No ${qualifier}queries` : `${count} ${qualifier}${plural(count, 'query', 'queries')}`
}

function otherClassNote(count: number, queryClass: TopicClass): string | null {
  if (queryClass === 'pooled' || count === 0) return null
  const other = queryClass === 'branded' ? 'non-brand' : 'branded'
  return `Also in this topic: ${count} ${other} ${plural(count, 'query', 'queries')}, shown under ${other === 'branded' ? 'Branded' : 'Non-brand'}.`
}

/** The API's rate over its own base, and the answers that base left out when the API counts them. */
function Figure({ rate, base, leftOut }: { rate: number; base: string; leftOut?: string | null }) {
  return (
    <span className="topic-figure">
      <span className="text-label-14-strong text-primary">{formatPercent(rate, RatioUnits.fraction)}</span>
      <span className="text-label-13 text-secondary">{base}</span>
      {leftOut ? <span className="text-label-13 text-secondary">{leftOut}</span> : null}
    </span>
  )
}

/** The API's mention rate beside its own base; an empty base says why instead of showing 0%. */
function MentionFigure({ counts }: { counts: TopicCounts }) {
  if (counts.mentionRate === null) {
    return <span className="text-label-13 text-secondary">{counts.total === 0 ? 'No answers' : 'Not checked'}</span>
  }
  const noun = counts.checked === counts.total ? plural(counts.checked, 'answer', 'answers') : plural(counts.checked, 'checked answer', 'checked answers')
  return <Figure rate={counts.mentionRate} base={`${counts.mentioned} of ${counts.checked} ${noun}`} />
}

/**
 * Cited counts only answers whose engine returns sources, so its base can be
 * smaller than Mentioned's: the API's own count of the rest says why.
 */
function CitedFigure({ counts }: { counts: TopicCounts }) {
  if (counts.citedRate === null) {
    return <span className="text-label-13 text-secondary">{counts.total === 0 ? 'No answers' : CITATION_NOT_MEASURED.label}</span>
  }
  return (
    <Figure
      rate={counts.citedRate}
      base={`${counts.cited} of ${counts.citationMeasured} ${plural(counts.citationMeasured, 'answer', 'answers')}`}
      leftOut={counts.citationNotMeasured > 0 ? `${counts.citationNotMeasured} not measured` : null}
    />
  )
}

function TopicRowGroup({ row, queryClass, expanded, onToggle }: {
  row: TopicRow
  queryClass: TopicClass
  expanded: boolean
  onToggle: () => void
}) {
  const note = otherClassNote(row.otherClassQueryCount, queryClass)
  return (
    <tbody>
      <tr>
        <th scope="row">
          <button type="button" className="topic-row-toggle" aria-expanded={expanded} onClick={onToggle}>
            <ChevronRight aria-hidden="true" size={14} className="topic-row-chevron" />
            <span className="min-w-0 break-words text-label-14-strong text-primary">{row.name}</span>
          </button>
          <span className="topic-row-meta">{queryCountLabel(row.queryCount, queryClass)}</span>
        </th>
        <td><MentionFigure counts={row} /></td>
        <td><CitedFigure counts={row} /></td>
      </tr>
      {expanded ? (
        <>
          {row.providers.length === 0 ? (
            <tr className="topic-engine-row">
              <td colSpan={3} className="topic-engine-note">No answers in this window.</td>
            </tr>
          ) : row.providers.map(engine => (
            <tr key={engine.provider} className="topic-engine-row">
              <th scope="row"><AnswerEngineLabel provider={engine.provider} /></th>
              <td><MentionFigure counts={engine} /></td>
              <td><CitedFigure counts={engine} /></td>
            </tr>
          ))}
          {note ? (
            <tr className="topic-engine-row">
              <td colSpan={3} className="topic-engine-note">{note}</td>
            </tr>
          ) : null}
        </>
      ) : null}
    </tbody>
  )
}

/**
 * "By topic": mention and citation per query topic, from
 * `visibility-stats?groupBy=topic`. Every figure is the API's own count and
 * rate; the topic filter only hides rows of this table, so the AI Visibility
 * figures above it keep covering every query. Simple projects only, never in
 * an embed: the caller decides both.
 */
export function TopicVisibilitySection({ projectName, revision, onManageTopics }: {
  projectName: string
  revision?: string
  /** Opens the Queries tab, where topics are made. Omitted, the empty state offers no action. */
  onManageTopics?: () => void
}) {
  const titleId = useId()
  const { canWrite } = useAccount()
  const [requestedClass, setRequestedClass] = useState<RequestedClass>('non-brand')
  const [timeWindow, setTimeWindow] = useState<TopicWindow>('latest')
  const [topicFilter, setTopicFilter] = useState('')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  // One date per mount, so the 30 and 90 day windows keep a stable cache key.
  const [today] = useState(() => new Date())

  const options = getApiV1ProjectsByNameVisibilityStatsOptions({
    client: heyClient,
    path: { name: projectName },
    query: { groupBy: 'topic', queryClass: requestedClass, ...windowQuery(timeWindow, today) },
  })
  const statsQuery = useQuery({
    ...options,
    // A completed sweep rotates this key, so the latest check is never stale.
    queryKey: [{ ...options.queryKey[0], tags: [revision ?? 'no-sweep'] }],
    staleTime: STATIC_VISIBILITY_STALE_MS,
    // Switching class or window keeps the table in place until the new read lands.
    placeholderData: keepPreviousData,
  })

  const data = statsQuery.data
  const byTopic = data?.byTopic
  const queryClass = byTopic?.queryClass ?? requestedClass
  const rows = (byTopic?.rows ?? []).filter(isShown)
  const hasTopics = rows.some(row => row.topicId !== null)
  const activeFilter = rows.some(row => rowKey(row) === topicFilter) ? topicFilter : ''
  const visibleRows = activeFilter ? rows.filter(row => rowKey(row) === activeFilter) : rows
  const runCount = data?.window.runCount ?? 0

  function toggle(key: string) {
    setExpanded(current => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  let body: ReactNode
  if (statsQuery.isError && !data) {
    body = (
      <div className="flex flex-wrap items-center gap-3 text-label-14 text-secondary">
        <span>Could not load topic results: {extractErrorMessage(statsQuery.error)}</span>
        <Button type="button" size="sm" variant="outline" onClick={() => { void statsQuery.refetch() }}>Retry</Button>
      </div>
    )
  } else if (!data) {
    body = <p role="status" className="text-copy-14 text-secondary">Loading topic results…</p>
  } else if (!byTopic) {
    body = <p className="text-copy-14 text-secondary">Topic results are unavailable for this project.</p>
  } else if (!hasTopics) {
    body = (
      <div>
        <p className="text-copy-14 text-secondary">
          {canWrite && onManageTopics
            ? 'No topics yet. Group your queries into topics to see how each one does.'
            : 'No topics yet. Someone with edit access can add them on the Queries tab.'}
        </p>
        {canWrite && onManageTopics ? (
          <Button type="button" size="sm" variant="outline" className="mt-3" onClick={onManageTopics}>Create topics</Button>
        ) : null}
      </div>
    )
  } else {
    const noChecks = runCount === 0 ? noChecksCopy(timeWindow) : null
    body = (
      <div className="space-y-3" aria-busy={statsQuery.isPlaceholderData || undefined}>
        <div className="topic-table-controls">
          <select
            aria-label="Filter this table by topic"
            className="run-filter-control topic-filter-control"
            value={activeFilter}
            onChange={event => setTopicFilter(event.target.value)}
          >
            <option value="">All topics</option>
            {rows.map(row => <option key={rowKey(row)} value={rowKey(row)}>{row.name}</option>)}
          </select>
          {queryClass !== 'pooled' ? (
            <SegmentedRadioGroup label="Query type" className="flex-wrap" options={CLASS_OPTIONS} value={requestedClass} onChange={setRequestedClass} />
          ) : null}
          <SegmentedRadioGroup label="Time window" className="flex-wrap" options={WINDOW_OPTIONS} value={timeWindow} onChange={setTimeWindow} />
        </div>
        {noChecks ? <p className="text-copy-14 text-secondary">{noChecks}</p> : (
          <>
            <table className={`engine-comparison topic-comparison${statsQuery.isPlaceholderData ? ' opacity-60' : ''}`} aria-label={`By topic, ${CLASS_LABEL[queryClass].toLowerCase()}`}>
              <thead>
                <tr>
                  <th scope="col">Topic</th>
                  <th scope="col">Mentioned</th>
                  <th scope="col">Cited</th>
                </tr>
              </thead>
              {visibleRows.map(row => (
                <TopicRowGroup
                  key={rowKey(row)}
                  row={row}
                  queryClass={queryClass}
                  expanded={expanded.has(rowKey(row))}
                  onToggle={() => toggle(rowKey(row))}
                />
              ))}
            </table>
            {timeWindow !== 'latest' ? <p className="text-copy-13 text-secondary">Earlier answers count under the topic each query is in today.</p> : null}
          </>
        )}
      </div>
    )
  }

  return (
    <section className="overview-brief max-w-2xl" aria-labelledby={titleId}>
      <div className="av-card-head">
        <div className="inline-flex flex-wrap items-center">
          <h2 id={titleId} className="av-card-title">By topic</h2>
          <InfoTooltip text={queryClass === 'pooled' ? `${HELP} ${POOLED_HELP}` : HELP} />
          {byTopic && hasTopics ? <span className="ml-3 text-label-13 text-secondary">{CLASS_LABEL[queryClass]}</span> : null}
        </div>
        {byTopic && hasTopics && windowMeta(timeWindow, runCount) ? <p className="av-card-meta">{windowMeta(timeWindow, runCount)}</p> : null}
      </div>
      <div className="av-card-body">{body}</div>
    </section>
  )
}
