import { useId, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowRight, ChevronRight } from 'lucide-react'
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

/** The class a topic's other queries are in, and the words for them. */
const OTHER_CLASS: Record<RequestedClass, { value: RequestedClass; word: string; label: string }> = {
  'non-brand': { value: 'branded', word: 'branded', label: 'Branded' },
  branded: { value: 'non-brand', word: 'non-brand', label: 'Non-brand' },
}

const WINDOW_OPTIONS: readonly SegmentedRadioOption<TopicWindow>[] = [
  { value: 'latest', label: 'Latest check' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
  { value: 'all', label: 'All' },
]

const WINDOW_DAYS: Record<'30d' | '90d', number> = { '30d': 30, '90d': 90 }

const HELP = 'Mentioned: the answer names you. Cited: its sources link to your site. Open a topic for its answer counts and each engine. Each topic counts the answers to the queries in it today, in one query class, so earlier answers count under the topic each query is in now. Unassigned holds the queries with no topic. Missing answers never count as misses. Not measured: the engine returns no sources, so its citations cannot be checked.'

const POOLED_HELP = 'This project has no brand name to split branded from non-brand queries, so every query counts together.'

const REGROUPED_LABEL = 'Grouped by today’s topics'
const REGROUPED_HELP = `${REGROUPED_LABEL}: earlier answers count under the topic each query is in today.`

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

/** An open topic's query count. A topic with none in this class has no open state. */
function queryCountLabel(count: number, queryClass: TopicClass): string {
  const qualifier = queryClass === 'pooled' ? '' : `${queryClass === 'branded' ? 'branded' : 'non-brand'} `
  return `${count} ${qualifier}${plural(count, 'query', 'queries')}`
}

/** Switches the card to this topic's queries in the other class. */
function ClassSwitch({ other, onShowClass, children }: {
  other: (typeof OTHER_CLASS)[RequestedClass]
  onShowClass: (queryClass: RequestedClass) => void
  children: ReactNode
}) {
  return (
    <button type="button" className="topic-class-switch" onClick={() => onShowClass(other.value)}>
      {children}
      <span className="sr-only">: show {other.label}</span>
      <ArrowRight aria-hidden="true" size={14} />
    </button>
  )
}

/**
 * The API's rate. Its base (the answers it counts) shows beside it once the
 * row is open, and is always in the accessible text with the query class, so
 * a figure read alone still says what it counts.
 */
function Figure({ rate, base, open, strong, queryClass }: {
  rate: number
  base: string
  open: boolean
  strong: boolean
  queryClass: TopicClass
}) {
  return (
    <span className="topic-figure">
      <span className={open ? 'topic-figure-base' : 'sr-only'}>{base} </span>
      <span className={`topic-figure-rate ${strong ? 'text-label-14-strong' : 'text-label-14'}`}>{formatPercent(rate, RatioUnits.fraction)}</span>
      <span className="sr-only">, {CLASS_LABEL[queryClass].toLowerCase()}</span>
    </span>
  )
}

type FigureProps = { counts: TopicCounts; open: boolean; strong: boolean; queryClass: TopicClass }

/** The API's mention rate over its own base; an empty base says why instead of showing 0%. */
function MentionFigure({ counts, ...figure }: FigureProps) {
  if (counts.mentionRate === null) {
    return <span className="topic-figure-reason">{counts.total === 0 ? 'No answers' : 'Not checked'}</span>
  }
  const noun = counts.checked === counts.total ? plural(counts.checked, 'answer', 'answers') : plural(counts.checked, 'checked answer', 'checked answers')
  return <Figure {...figure} rate={counts.mentionRate} base={`${counts.mentioned} of ${counts.checked} ${noun}`} />
}

/**
 * Cited counts only answers whose engine returns sources, so its base can be
 * smaller than Mentioned's: the API's own count of the rest says why.
 */
function CitedFigure({ counts, ...figure }: FigureProps) {
  if (counts.citedRate === null) {
    return <span className="topic-figure-reason">{counts.total === 0 ? 'No answers' : CITATION_NOT_MEASURED.label}</span>
  }
  const leftOut = counts.citationNotMeasured > 0 ? `, ${counts.citationNotMeasured} not measured` : ''
  return <Figure {...figure} rate={counts.citedRate} base={`${counts.cited} of ${counts.citationMeasured} ${plural(counts.citationMeasured, 'answer', 'answers')}${leftOut}`} />
}

/**
 * One topic: its two rates, and once opened its query count, each figure's
 * answers, its engines, and a way to its queries in the other class. A topic
 * with no queries in this class is one quiet line: how many it has in the
 * other class, as that same way there, or that it has none yet.
 */
function TopicRowGroup({ row, queryClass, expanded, onToggle, onShowClass }: {
  row: TopicRow
  queryClass: TopicClass
  expanded: boolean
  onToggle: () => void
  onShowClass: (queryClass: RequestedClass) => void
}) {
  const other = queryClass === 'pooled' || row.otherClassQueryCount === 0 ? null : OTHER_CLASS[queryClass]
  const otherQueries = other ? `${row.otherClassQueryCount} ${other.word} ${plural(row.otherClassQueryCount, 'query', 'queries')}` : ''
  if (row.queryCount === 0) {
    return (
      <tbody className="topic-row-empty">
        <tr>
          <th scope="row"><span className="topic-row-static">{row.name}</span></th>
          <td colSpan={2}>
            {other
              ? <ClassSwitch other={other} onShowClass={onShowClass}>{otherQueries} only</ClassSwitch>
              : <span className="topic-figure-reason">No queries yet</span>}
          </td>
        </tr>
      </tbody>
    )
  }
  return (
    <tbody>
      <tr>
        <th scope="row">
          <button type="button" className="topic-row-toggle" aria-expanded={expanded} onClick={onToggle}>
            <ChevronRight aria-hidden="true" size={14} className="topic-row-chevron" />
            <span className="min-w-0 break-words text-label-14-strong text-primary">{row.name}</span>
          </button>
          {expanded ? <span className="topic-row-meta">{queryCountLabel(row.queryCount, queryClass)}</span> : null}
        </th>
        <td><MentionFigure counts={row} open={expanded} strong queryClass={queryClass} /></td>
        <td><CitedFigure counts={row} open={expanded} strong queryClass={queryClass} /></td>
      </tr>
      {expanded ? (
        <>
          {row.providers.length === 0 ? (
            <tr className="topic-engine-row">
              <td colSpan={3} className="topic-engine-note">No answers in this window.</td>
            </tr>
          ) : row.providers.map(engine => (
            <tr key={engine.provider} className="topic-engine-row">
              <th scope="row"><AnswerEngineLabel provider={engine.provider} quiet /></th>
              <td><MentionFigure counts={engine} open strong={false} queryClass={queryClass} /></td>
              <td><CitedFigure counts={engine} open strong={false} queryClass={queryClass} /></td>
            </tr>
          ))}
          {other ? (
            <tr className="topic-engine-row">
              <td colSpan={3} className="topic-engine-note">
                <ClassSwitch other={other} onShowClass={onShowClass}>Plus {otherQueries}</ClassSwitch>
              </td>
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
 * rate. A closed topic shows its two rates; opening it shows the answers
 * behind them and each engine. Simple projects only, never in an embed: the
 * caller decides both.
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
              {rows.map(row => (
                <TopicRowGroup
                  key={rowKey(row)}
                  row={row}
                  queryClass={queryClass}
                  expanded={expanded.has(rowKey(row))}
                  onToggle={() => toggle(rowKey(row))}
                  onShowClass={setRequestedClass}
                />
              ))}
            </table>
            {timeWindow !== 'latest' ? <p className="topic-caveat"><InfoTooltip label={REGROUPED_LABEL} text={REGROUPED_HELP} /></p> : null}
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
