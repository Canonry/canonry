import { competitorLabelFromDomain, formatPercent, RatioUnits } from '@canonry/canonry-contracts'
import React, { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getApiV1ProjectsByNameCompetitorSuggestionsOptions } from '@canonry/canonry-api-client/react-query'
import type { CompetitorLandscapeResponse, CompetitorLandscapeRow as CompetitorLandscapeRowDto, ShareOfVoiceContext } from '@canonry/canonry-contracts'

import { MentionShareFigure, MentionShareTable } from './MentionShare.js'
import { heyClient } from '../../api.js'
import { splitPercentSign } from '../../lib/format-helpers.js'
import { siteCitationLabel } from '../../lib/project-evidence.js'
import { mentionShareTone, METRIC_TONE_TEXT_CLASS } from '../../lib/tone-helpers.js'
import { Disclosure } from '../shared/Disclosure.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { DataTablePagination, useClientTable } from '../shared/DataTableControls.js'
import { CHART_NEUTRAL, formatObservedInstantMonthDay, observedInstant } from '../shared/ChartPrimitives.js'
import { brandColors, brandLabels } from './brand-colors.js'
import { CompetitorTrend } from './CompetitorTrend.js'
import { MentionShareBar } from './MentionShareBar.js'
import { SegmentedRadioGroup } from '../shared/SegmentedRadioGroup.js'
import { Button } from '../ui/button.js'

export type CompetitorLandscapeWindow = '7d' | '30d' | '90d' | 'all'
/** Shared API types, re-exported so presentational tests use the public wire contract. */
export type CompetitorLandscapeRow = CompetitorLandscapeRowDto
export type CompetitorLandscapeData = CompetitorLandscapeResponse
type CompetitorMutation = (domain: string) => boolean | void | Promise<boolean | void>
type QueryClassFilter = CompetitorLandscapeResponse['filters']['queryClass']

const WINDOW_OPTIONS: readonly { value: CompetitorLandscapeWindow; label: string }[] = [
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
  { value: 'all', label: 'All' },
]

const WINDOW_PHRASE: Record<CompetitorLandscapeWindow, string> = {
  '7d': 'last 7 days',
  '30d': 'last 30 days',
  '90d': 'last 90 days',
  all: 'all checks',
}

const CLASS_WORD: Record<QueryClassFilter, string> = {
  'non-brand': 'Non-brand',
  branded: 'Branded',
  all: 'All queries',
}

/**
 * Say which queries the numbers came from. Mention share is a ratio, so a
 * pooled basket is not just less precise, it points the wrong way: a brand wins
 * its own branded queries by definition.
 */
const CLASS_NOTE: Record<QueryClassFilter, string> = {
  'non-brand': 'Counts queries that do not name your brand.',
  branded: 'Counts queries that name your brand.',
  all: 'Counts every tracked query, so mention share is not shown.',
}

/**
 * Why mention share has no figure, as a Details fragment after "Mention
 * share: ". The CLI and reports keep the full sentences (`shareOfVoiceReason`).
 */
const MENTION_SHARE_REASON: Record<NonNullable<ShareOfVoiceContext['reason']>, string> = {
  'select-query-class': 'no query type selected',
  'answer-selection': 'answers selected by the brands they named',
  'no-competitors': 'no competitors configured',
  'insufficient-observed': 'needs 3 observed competitors, each named in 3 or more answers',
  'no-answers': 'no answer text',
  'no-mentions': 'no brands named',
  unavailable: 'competitor data unavailable',
}

const LANDSCAPE_DEFINITIONS = 'Mention share: your share of the brand mentions in these answers, each brand counted at most once per answer. Mentioned: answers that name the brand. Cited: answers whose sources link to its site. Company names in answers are observations. Only competitor sites count toward mention share.'

/** The server's cap on ranked observed and source rows (COMPETITOR_LANDSCAPE_RANKED_ROW_LIMIT); pins are never cut. */
const RANKED_ROW_LIMIT = 100

type MetricAvailability = 'measured' | 'not-measured' | 'unavailable'

function metricAvailability(landscape: CompetitorLandscapeData | undefined): MetricAvailability {
  if (!landscape) return 'unavailable'
  // A zero count is meaningful only after the selected window contains stored
  // answer or source evidence. A completely empty window has no denominator.
  return landscape.evidence.answeredResults > 0 || landscape.evidence.sourceResults > 0
    ? 'measured'
    : 'not-measured'
}

function unavailableMetricLabel(availability: MetricAvailability): string {
  return availability === 'unavailable' ? 'Unavailable' : 'Not measured'
}

function sourceClassLabel(sourceClass: CompetitorLandscapeRow['surfaceClass']): string {
  switch (sourceClass) {
    case 'own': return 'Your domain'
    case 'direct-competitor': return 'Competitor'
    case 'ota-aggregator': return 'Aggregator'
    case 'editorial-media': return 'Editorial'
    case 'other': return 'Other'
    default: return 'Unclassified'
  }
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many
}

/** A display name that says more than its domain, or null when it only repeats it. */
function displayName(row: Pick<CompetitorLandscapeRow, 'domain' | 'label'>): string | null {
  const label = row.label.trim()
  const generated = competitorLabelFromDomain(row.domain)
  return label && label.toLowerCase() !== row.domain.toLowerCase() && label.toLowerCase() !== generated.toLowerCase() ? label : null
}

/**
 * A brand's display name with its domain beside it, or the domain alone, plus
 * its curated aliases and the names detected from stored answers, each of
 * those labelled "auto".
 */
function BrandName({ row, aliases = [], autoAliases = [] }: {
  row: Pick<CompetitorLandscapeRow, 'domain' | 'label'>
  aliases?: readonly string[]
  autoAliases?: readonly string[]
}) {
  const name = displayName(row)
  const named = [...aliases.map(alias => ({ alias, auto: false })), ...autoAliases.map(alias => ({ alias, auto: true }))]
  const aliasNote = named.length > 0
    ? (
        <span className="av-of block">
          Also named{' '}
          {named.map(({ alias, auto }, index) => (
            <span key={`${auto ? 'auto' : 'curated'}:${alias}`}>
              {index > 0 ? ', ' : ''}{alias}
              {auto ? <span className="av-alias-auto" title="Detected automatically from this project's stored answers"> (auto)</span> : null}
            </span>
          ))}
        </span>
      )
    : null
  return name
    ? <>{name} <span className="av-of av-brand-domain">{row.domain}</span>{aliasNote}</>
    : <>{row.domain}{aliasNote}</>
}

/** The same, as plain text for a list line: "Review site (review.example)". */
function brandText(row: Pick<CompetitorLandscapeRow, 'domain' | 'label'>): string {
  const name = displayName(row)
  return name ? `${name} (${row.domain})` : row.domain
}

/** "top 100" when the server cut the list at its cap, else the count. */
function listSize(shown: number, truncated: boolean): React.ReactNode {
  return truncated && shown >= RANKED_ROW_LIMIT ? <>top <strong>{shown}</strong></> : <strong>{shown}</strong>
}

function MutationButton({
  action,
  domain,
  mutation,
}: {
  action: 'pin' | 'unpin'
  domain: string
  mutation: CompetitorMutation
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function run() {
    if (pending) return
    setPending(true)
    setError(null)
    try {
      if (await mutation(domain) === false) setError(`Could not ${action} competitor. Try again.`)
    } catch {
      setError(`Could not ${action} competitor. Try again.`)
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => { void run() }}>
        {action === 'pin' ? 'Pin' : 'Unpin'}{' '}
        <span className="sr-only">{domain}</span>
      </Button>
      {error ? <span role="alert" className="text-copy-13 text-negative">{error}</span> : null}
    </>
  )
}

function SourceUrls({ urls }: { urls: readonly string[] }) {
  // A windowed historical reading. Never link a row to the project's
  // latest-only evidence table, which would make an older result look like
  // current evidence; the stored sample URLs are the row's evidence.
  return (
    <details className="inline-disclosure text-left text-label-12 text-secondary">
      <summary>Source URLs</summary>
      <ul className="mt-2 max-w-72 space-y-1 text-label-12-mono">
        {urls.map(url => <li key={url} className="break-all">{url}</li>)}
      </ul>
    </details>
  )
}

function Count({ count, of, state, sharedBase = false }: { count: number; of: number; state: MetricAvailability; sharedBase?: boolean }) {
  if (state !== 'measured' || of === 0) return <span className="text-label-13 text-secondary">{unavailableMetricLabel(state)}</span>
  // One unit even in a grid's last column, which may otherwise wrap on a phone.
  return (
    <span className="whitespace-nowrap">
      <span className="tabular-nums text-primary">{count}</span>{' '}
      <span className={sharedBase ? 'sr-only' : 'av-of'}>of {of}</span>
    </span>
  )
}

function Share({ percent, state, toneClass, color, highlight = false }: {
  color?: string
  percent: number | null
  state: MetricAvailability
  toneClass: string
  highlight?: boolean
}) {
  if (state !== 'measured' || percent === null) {
    return <span className="text-label-13 text-secondary">{state === 'measured' ? 'Not measured' : unavailableMetricLabel(state)}</span>
  }
  const { figure, sign } = splitPercentSign(formatPercent(percent, RatioUnits.percent))
  return (
    <span className="av-share">
      <MentionShareBar value={percent} unit={RatioUnits.percent} highlight={highlight} color={color} />
      <span className={`av-n-sm ${toneClass}`}>
        {figure}{sign ? <span className="text-faint">{sign}</span> : null}
      </span>
    </span>
  )
}

/** Detected names are independent of site matches and the pinned comparison. */
function MostMentionedCompetitors({ projectName, landscape, onRetry, details }: {
  projectName: string
  landscape: CompetitorLandscapeData
  onRetry?: () => void
  details: readonly React.ReactNode[]
}) {
  const options = getApiV1ProjectsByNameCompetitorSuggestionsOptions({
    client: heyClient,
    path: { name: projectName },
    query: { window: landscape.window, queryClass: 'all', minAnswers: 1, limit: 10 },
  })
  const suggestions = useQuery({
    ...options,
    queryKey: [{ ...options.queryKey[0], tags: [
      ...(landscape.runIds ?? []),
      String(landscape.runCount), String(landscape.evidence.answeredResults), String(landscape.evidence.sourceResults),
    ] }],
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    retry: false,
  })
  const data = suggestions.data
  if (suggestions.isPending) return <p role="status" className="text-copy-14 text-secondary">Finding competitors in saved answers…</p>
  // A check can complete between reads. The landscape caps the run list,
  // while the suggestions endpoint returns all counted runs.
  const runs = new Set(data?.runIds)
  const totals = data?.mentionTotals
  if (suggestions.isError || !data?.mostMentioned || !totals
    || data.filters.minAnswers !== 1 || data.filters.limit !== 10 || data.project !== projectName || data.window !== landscape.window
    || data.scope.kind !== 'project' || data.filters.queryClass !== 'all' || data.filters.groupKey !== null
    || data.evidence.answeredResults !== landscape.evidence.answeredResults
    || data.evidence.sourceResults !== landscape.evidence.sourceResults
    || data.runCount !== landscape.runCount || !landscape.runIds?.length
    || landscape.runIds.some(id => !runs.has(id))) {
    return <>
      <div role="alert" className="flex flex-wrap items-center gap-3 text-copy-14 text-secondary">
        Could not match competitors to these answers.
        <Button type="button" size="sm" variant="outline" onClick={() => { onRetry?.(); void suggestions.refetch() }}>Retry</Button>
      </div>
      <Disclosure items={details} />
    </>
  }
  if (!data.mostMentioned.length || totals.totalMentions === 0) return <>
    <MentionShareFigure
      scopeLabel="Your mentions"
      toneClass="text-secondary"
      figures={{
        headline: 'No competitors identified',
        numeric: false,
        detail: `${totals.projectMentions} of ${data.evidence.answeredResults} answers`,
      }}
    />
    <Disclosure items={details} />
  </>
  const { projectMentions, totalMentions, competitorCount } = totals
  const projectShare = projectMentions / totalMentions
  const rows = [
    { label: `${landscape.project.label.trim() || landscape.project.domain} (you)`, mentions: projectMentions, isYou: true, share: projectShare },
    ...data.mostMentioned.map(row => ({
      label: row.name, mentions: row.answerCount, isYou: false, share: row.answerCount / totalMentions,
    })),
  ].sort((a, b) => b.mentions - a.mentions)
  const sites = data.mostMentioned.filter(row => row.domain && row.citingAnswers !== null)
  const citations = sites.length > 0 && data.evidence.sourceResults > 0 ? (
    <div>
      Sites cited in answers with source links
      <ul className="mt-1">
        {sites.map(row => <li key={row.domain} className="wrap-anywhere">
          {row.name} ({row.domain}) · {row.citingAnswers} of {data.evidence.sourceResults}
        </li>)}
      </ul>
    </div>
  ) : null
  return <>
    <div className="mention-share">
      <MentionShareFigure
        scopeLabel="Your share"
        toneClass="text-secondary"
        figures={{
          headline: formatPercent(projectShare),
          numeric: true,
          detail: `${projectMentions} of ${totalMentions} brand mentions`,
        }}
      />
      <MentionShareTable rows={rows} />
      {competitorCount > data.mostMentioned.length && (
        <p className="mention-share-note">Showing the top {data.mostMentioned.length} of {competitorCount} competitors. All count toward share.</p>
      )}
    </div>
    <Disclosure items={citations ? [...details, citations] : details} />
  </>
}

/** Competitors outside the mention-share frame, with their type and a Pin action. */
function OtherCompetitors({
  rows,
  state,
  named,
  cited,
  onPin,
}: {
  rows: readonly CompetitorLandscapeRow[]
  state: MetricAvailability
  named: number
  cited: number
  onPin?: CompetitorMutation
}) {
  return (
    <div className="overflow-x-auto">
      <table className="av-grid av-grid-dense" aria-label="Other competitors seen">
        <thead>
          <tr>
            <th scope="col">Competitor</th>
            <th scope="col">Type</th>
            <th scope="col">Mentioned</th>
            <th scope="col">Cited</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.domain}>
              <th scope="row" className="av-row-label"><BrandName row={row} /></th>
              <td className="text-label-13 text-secondary">{sourceClassLabel(row.surfaceClass)}</td>
              <td><Count count={row.mentionCount} of={named} state={state} /></td>
              <td><Count count={row.citationCount} of={cited} state={state} /></td>
              <td>
                <div className="flex min-w-max items-start gap-2">
                  {state === 'measured' && row.sampleUrls.length > 0 ? <SourceUrls urls={row.sampleUrls} /> : null}
                  {onPin ? <MutationButton action="pin" domain={row.domain} mutation={onPin} /> : null}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function AddCompetitor({ onAddCompetitor }: { onAddCompetitor: CompetitorMutation }) {
  const inputId = useId()
  const [domain, setDomain] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  async function submit() {
    const next = domain.trim()
    if (!next || isSubmitting) return
    setIsSubmitting(true)
    setSubmitError(null)
    try {
      if (await onAddCompetitor(next) === false) {
        setSubmitError('Could not add competitor. Try again.')
        return
      }
      setDomain('')
    } catch {
      setSubmitError('Could not add competitor. Try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
      aria-busy={isSubmitting}
    >
      <label htmlFor={inputId} className="min-w-56 flex-1 text-label-14-strong text-heading">
        Competitor domain
        <input
          id={inputId}
          type="text"
          value={domain}
          onChange={event => setDomain(event.target.value)}
          placeholder="competitor.com"
          className="mt-1 h-10 w-full rounded-lg border border-(--line-control) bg-bg px-3 text-copy-14 text-primary placeholder:text-secondary focus:border-(--you) focus:outline-none focus:ring-1 focus:ring-(--you) pointer-coarse:min-h-11"
        />
      </label>
      <Button type="submit" size="sm" className="min-h-10" disabled={isSubmitting || !domain.trim()}>
        {isSubmitting ? 'Adding…' : 'Add competitor'}
      </Button>
      {submitError ? <p role="alert" className="w-full text-copy-14 text-negative">{submitError}</p> : null}
    </form>
  )
}

/**
 * "Competitors over time": you and the competitors behind mention share, with
 * Mention share, Mentioned and Cited over the selected window. Under
 * the grid, lines that qualify the figures: why share is missing, incomplete
 * data, pending competitors and how many others were seen. Everything else (the
 * base, the brand counts, data-quality counts and the longer lists) is in
 * Details. The rows are the tracked (pinned) competitors,
 * or, with none pinned, the observed competitors the server admitted to the
 * frame; any other competitor sits in Details with its type and a Pin action.
 */
export function CompetitorLandscape({
  window,
  landscape: result,
  pinnedFallback = [],
  competitorAliases = {},
  competitorAutoAliases = {},
  canWrite,
  isEmbed,
  embedProjectName,
  onWindowChange,
  onPin,
  onUnpin,
  onAddCompetitor,
  error: loadError,
  onRetry,
  isLoading = false,
  scopeLabel,
  advancedPortfolio = false,
}: {
  window: CompetitorLandscapeWindow
  landscape?: CompetitorLandscapeData
  /** Current pins remain visible when the exploratory-history read fails. */
  pinnedFallback?: readonly CompetitorLandscapeRow[]
  /** Tracked competitor domain to its curated answer-text aliases, shown on pinned rows. */
  competitorAliases?: Readonly<Record<string, readonly string[]>>
  /** Tracked competitor domain to its answer-derived auto names, shown labelled "auto" on pinned rows. */
  competitorAutoAliases?: Readonly<Record<string, readonly string[]>>
  canWrite: boolean
  isEmbed: boolean
  embedProjectName?: string
  onWindowChange: (value: CompetitorLandscapeWindow) => void
  onPin?: CompetitorMutation
  onUnpin?: CompetitorMutation
  onAddCompetitor?: CompetitorMutation
  error?: string
  onRetry?: () => void
  isLoading?: boolean
  /** Names the selected Advanced Measurement market, when this is not project-wide. */
  scopeLabel?: string
  /**
   * An Advanced portfolio shows this beside per-property numbers, which credit
   * only a property's own pages. Your row's Cited is the older site-wide count
   * (any page on your domain), so it is labelled that way there.
   */
  advancedPortfolio?: boolean
}) {
  const titleId = useId()
  const canManage = canWrite && !isEmbed
  const showRanking = isEmbed && embedProjectName && !advancedPortfolio
  // Suggestions cover the whole project. Never attach them to a narrower
  // history read or show that read as the selected period's totals.
  const mismatch = showRanking && result && (
    result.window !== window || result.scope.kind !== 'project' || result.filters.queryClass !== 'all'
    || result.filters.groupKey !== null || result.filters.location !== null || result.filters.provider !== null
    || result.filters.runId !== null || result.filters.model !== undefined || result.filters.answers === 'not-mentioned'
  )
  const landscape = mismatch ? undefined : result
  const error = mismatch ? 'Could not match competitors to this period.' : loadError
  const pinned = landscape?.pinned ?? (showRanking && !error ? [] : pinnedFallback)
  const observed = landscape?.observed ?? []
  const otherSources = landscape?.otherSources ?? []
  const evidence = landscape?.evidence
  const metricState = metricAvailability(landscape)
  const observedBasis = landscape?.basis === 'observed'
  const frameRows = observedBasis ? observed.filter(row => row.shareOfVoice !== null) : pinned
  const otherCompetitors = observedBasis ? observed.filter(row => row.shareOfVoice === null) : observed
  const queryClass = landscape?.filters.queryClass
  const autoCompare = showRanking && landscape !== undefined
  const showComparison = frameRows.length > 0 || (landscape && !autoCompare)
  const pendingDraftCompetitorCount = landscape?.marketState?.draft?.pendingCompetitorDomains.length ?? 0
  const truncated = landscape?.truncated === true

  // Named counts answers with text; Cited counts the answers whose engine
  // returns sources. Older servers did not send that count.
  const named = evidence?.answeredResults ?? 0
  const cited = !evidence ? 0 : evidence.citationMeasuredResults
    ?? (autoCompare ? evidence.sourceResults : evidence.answeredResults + evidence.missingAnswerTextResults)
  // A window can have measured counts even when there is no share to compare.
  // Older servers may omit the explicit availability field.
  const shareState = metricState !== 'measured' ? metricState
    : queryClass === 'all' ? 'not-measured'
    : landscape?.availability ?? metricState
  // Only a non-brand share is a competitive read, so only it is tone-coloured.
  const youTone = shareState === 'measured' && queryClass === 'non-brand' && landscape?.project.shareOfVoice != null
    ? METRIC_TONE_TEXT_CLASS[mentionShareTone(landscape.project.shareOfVoice)]
    : 'text-primary'
  const editableRows = canManage ? frameRows.flatMap(row => {
    const mutation = row.pinned ? onUnpin : onPin
    return mutation ? [{ row, mutation }] : []
  }) : []

  // Keep distinct answer bases next to their counts when text is missing.
  const sharedBase = named > 0 && named === cited
  const [selectedDomain, selectDomain] = useState<string>()
  const history = shareState === 'measured' && landscape?.window === window ? landscape.trend : undefined
  const trend = history?.points.some((point, index) => index > 0 && point.comparableToPrevious
    && point.mentionCredits > 0 && history.points[index - 1]!.mentionCredits > 0) ? history : undefined
  const page = useClientTable({ rows: frameRows, pageSize: 10 })
  const labelFor = brandLabels(frameRows.map(row => ({ domain: row.domain, label: displayName(row) ?? undefined })), landscape?.project.label ?? '')
  const palette = brandColors(frameRows.map(row => row.domain))
  const available = new Set(trend?.points[0]?.brands.map(brand => brand.domain))
  const eligible = frameRows.filter(row => available.has(row.domain))
  // You are always on the chart, in blue. A competitor is gray, and drawn only
  // once someone picks it from the table, one at a time.
  const allBrands = landscape && trend ? [landscape.project, ...eligible].map((row, index) => ({
    domain: row.domain,
    label: index ? labelFor(row.domain) : row.label.trim() || 'You',
    color: index ? CHART_NEUTRAL.text : palette(null),
  })) : []
  const selected = allBrands.find((brand, index) => index > 0 && brand.domain === selectedDomain)
  const plotted = selected ? [allBrands[0]!, selected] : allBrands.slice(0, 1)
  const chartColor = (domain: string) => plotted.find(brand => brand.domain === domain)?.color
  function brandCell(row: CompetitorLandscapeRow, project = false) {
    const brand = allBrands.find(item => item.domain === row.domain)
    if (!brand) return project ? (row.label.trim() ? <>{row.label.trim()} <span className="av-of">(you)</span></> : 'You') : <BrandName row={row} />
    const swatch = <span aria-hidden="true" style={{ backgroundColor: chartColor(row.domain) }} />
    const name = <span>{brand.label}{project && brand.label !== 'You' ? <span className="av-of"> (you)</span> : null}</span>
    // Your line is always drawn, so your row only names it.
    if (project) return <span className="competitor-brand competitor-brand-static">{swatch}{name}</span>
    return (
      <button
        type="button"
        className="competitor-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
        title={`Compare ${row.domain} with you in the chart`}
        onKeyDown={event => { if (event.key === 'Escape') selectDomain(undefined) }}
        aria-pressed={selected?.domain === row.domain}
        onClick={() => selectDomain(selected?.domain === row.domain ? undefined : row.domain)}
      >
        {swatch}{name}
      </button>
    )
  }
  const answerBase = sharedBase ? `${named} ${plural(named, 'answer', 'answers')}` : null
  const meta = [
    scopeLabel,
    queryClass ? CLASS_WORD[queryClass] : null,
    // Which competitors the rows are, in view: the grid has no group headings.
    landscape?.basis ? (observedBasis ? 'Observed competitors' : 'Tracked competitors') : null,
    history?.points.length === 1 ? formatObservedInstantMonthDay(observedInstant(history.points[0]!.createdAt)) : null,
    trend ? null : answerBase,
  ].filter(Boolean).join(' · ')

  // Lines that qualify the grid's figures, shown without opening Details.
  const notes: { key: string; text: string; className?: string }[] = []
  if (history && !trend && history.points.length > 1) {
    notes.push({ key: 'continuity', text: 'Period totals only. No comparable checks in this window.' })
  }
  if (!autoCompare && landscape && !observedBasis && frameRows.length === 0) notes.push({ key: 'no-pins', text: 'No pinned competitors.' })
  if (!autoCompare && showComparison && landscape?.reason) notes.push({ key: 'reason', text: `Mention share: ${MENTION_SHARE_REASON[landscape.reason]}` })
  if (!autoCompare && landscape && otherCompetitors.length > 0) {
    const count = otherCompetitors.length
    notes.push({
      key: 'others',
      text: truncated && count >= RANKED_ROW_LIMIT
        ? `${RANKED_ROW_LIMIT} or more other competitors seen`
        : `${count} other ${plural(count, 'competitor', 'competitors')} seen`,
    })
  }
  if (!isEmbed && pendingDraftCompetitorCount > 0) {
    notes.push({
      key: 'pending',
      text: `${landscape?.scope.kind === 'all-markets' ? 'Pending publication across markets' : 'Pending publication'}: ${pendingDraftCompetitorCount} ${plural(pendingDraftCompetitorCount, 'competitor', 'competitors')}`,
    })
  }
  const incomplete = [
    evidence && evidence.missingAnswerTextResults > 0 ? 'Answer data incomplete' : null,
    evidence && evidence.incompleteSourceResults > 0 ? 'Citation data incomplete' : null,
  ].filter(Boolean)
  if (incomplete.length > 0) notes.push({ key: 'incomplete', text: incomplete.join(' · '), className: METRIC_TONE_TEXT_CLASS.caution })

  const details: React.ReactNode[] = []
  if (trend) details.push(<>The chart covers full checks. Period totals also include any spot checks. Each brand counts once per answer.</>)
  if (landscape && evidence) {
    details.push(landscape.runCount !== undefined
      ? <>Base: <strong>{landscape.runCount}</strong> {plural(landscape.runCount, 'check', 'checks')}, <strong>{evidence.answeredResults}</strong> {plural(evidence.answeredResults, 'answer', 'answers')}</>
      : <>Base: <strong>{evidence.answeredResults}</strong> {plural(evidence.answeredResults, 'answer', 'answers')}</>)
    if (!autoCompare && !landscape.reason && shareState === 'measured' && landscape.project.shareOfVoice !== null) {
      details.push(
        <>
          Mention share: you <strong>{landscape.project.mentionCount}</strong>
          {frameRows.map(row => <React.Fragment key={row.domain}>, {row.domain} <strong>{row.mentionCount}</strong></React.Fragment>)}
          {' '}of <strong>{evidence.mentionCredits}</strong> {observedBasis ? 'brand mentions' : 'tracked-brand mentions'}
        </>,
      )
    }
    details.push(<>Answers with source links: <strong>{evidence.sourceResults}</strong></>)
    if (autoCompare && !showComparison && named > 0) {
      if (evidence.sourceResults > 0) {
        details.push(<>Your site was cited in <strong>{landscape.project.citationCount} of {evidence.sourceResults}</strong> answers with source links.</>)
      }
    }
    if (!autoCompare && otherCompetitors.length === 0) details.push('Other competitors seen: none')
    if (evidence.missingAnswerTextResults > 0) {
      details.push(<>No answer text: <strong>{evidence.missingAnswerTextResults}</strong> {plural(evidence.missingAnswerTextResults, 'answer', 'answers')}, left out of mention share</>)
    }
    if (evidence.incompleteSourceResults > 0) {
      details.push(<>Incomplete source lists: <strong>{evidence.incompleteSourceResults}</strong> {plural(evidence.incompleteSourceResults, 'answer', 'answers')}, not counted as misses</>)
    }
    const excluded = evidence.excludedProbeResults + evidence.excludedNonCompletedResults
    if (excluded > 0) {
      details.push(<>Left out: <strong>{excluded}</strong> {plural(excluded, 'answer', 'answers')} from spot checks or unfinished checks</>)
    }
  }
  if (frameRows.length > 0) {
    details.push(
      <details className="av-subdetails">
        <summary>Brand types and aliases</summary>
        <ul className="av-subdetails-body">
          {frameRows.map(row => (
            <li key={row.domain} className="wrap-anywhere">
              {sourceClassLabel(row.surfaceClass)} · <BrandName row={row}
                aliases={row.pinned ? competitorAliases[row.domain] : undefined}
                autoAliases={row.pinned ? competitorAutoAliases[row.domain] : undefined} />
            </li>
          ))}
        </ul>
      </details>,
    )
  }
  const pages = [...(landscape ? [{ name: 'You', row: landscape.project }] : []), ...frameRows.map(row => ({ name: row.domain, row }))]
    .filter(entry => entry.row.sampleUrls.length > 0)
  if (metricState === 'measured' && pages.length > 0) {
    details.push(
      <details className="av-subdetails">
        <summary>Sample pages cited</summary>
        <div className="av-subdetails-body">
          {pages.map(({ name, row }) => (
            <div key={row.domain}>
              <p>{name}</p>
              <ul className="space-y-1 text-label-12-mono text-muted">
                {row.sampleUrls.map(url => <li key={url} className="break-all">{url}</li>)}
              </ul>
            </div>
          ))}
        </div>
      </details>,
    )
  }
  if (!autoCompare && landscape && otherCompetitors.length > 0) {
    details.push(
      <details className="av-subdetails">
        <summary>Other competitors seen: {listSize(otherCompetitors.length, truncated)}</summary>
        <div className="av-subdetails-body">
          <OtherCompetitors rows={otherCompetitors} state={metricState} named={named} cited={cited} onPin={canManage ? onPin : undefined} />
        </div>
      </details>,
    )
  }
  const observedNames = landscape?.observedNames ?? []
  if (!autoCompare && observedNames.length > 0) {
    const total = landscape?.observedNamesTotal ?? observedNames.length
    details.push(
      <details className="av-subdetails">
        <summary>
          Company names in answers: {total > observedNames.length
            ? <>top <strong>{observedNames.length}</strong> of <strong>{total}</strong></>
            : <strong>{observedNames.length}</strong>}
        </summary>
        <ul className="av-subdetails-body">
          {observedNames.map(row => <li key={row.name}>{row.name} · {row.answerCount} {plural(row.answerCount, 'answer', 'answers')}</li>)}
        </ul>
      </details>,
    )
  }
  if (otherSources.length > 0) {
    details.push(
      <details className="av-subdetails">
        <summary>Other sites cited: {listSize(otherSources.length, truncated)}</summary>
        <ul className="av-subdetails-body">
          {otherSources.map(source => (
            <li key={source.domain}>
              <span>{brandText(source)}{!isEmbed && <> · {sourceClassLabel(source.surfaceClass)}</>} · {source.citationCount} {plural(source.citationCount, 'citation', 'citations')}</span>
              {source.sampleUrls.length > 0 ? (
                <ul className="mt-1 space-y-1 text-label-12-mono text-muted">
                  {source.sampleUrls.map(url => <li key={url} className="break-all">{url}</li>)}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      </details>,
    )
  }

  // One brand table: the v8 frame shows it under the trend, and Embed's
  // mention-share card keeps it in Details as the pinned comparison.
  const comparisonTable = showComparison ? (
    <table
      className="av-grid av-grid-brands"
      aria-label="Competitors over time"
      aria-description={[meta, WINDOW_PHRASE[landscape?.window ?? window]].filter(Boolean).join(' · ')}
    >
      <thead>
        <tr>
          <th scope="col">Brand</th>
          {!showRanking && <th scope="col" className="av-share-column">{trend ? <><span className="sr-only">Mention </span>Share</> : 'Mention share'}</th>}
          <th scope="col">Mentioned</th>
          <th scope="col">Cited</th>
        </tr>
      </thead>
      <tbody>
        {landscape ? (
          <tr>
            <th scope="row" className="av-row-label">
              {brandCell(landscape.project, true)}
            </th>
            {!showRanking && <td><Share percent={landscape.project.shareOfVoice} state={shareState} toneClass={trend ? 'text-primary' : youTone} color={trend ? palette(null) : undefined} highlight={queryClass === 'non-brand'} /></td>}
            <td><Count count={landscape.project.mentionCount} of={named} state={metricState} sharedBase={sharedBase} /></td>
            <td>
              <Count count={landscape.project.citationCount} of={cited} state={metricState} sharedBase={sharedBase} />
              {advancedPortfolio && metricState === 'measured'
                ? <span className="block whitespace-normal text-balance wrap-anywhere text-label-13 text-secondary">{trend ? <span title={siteCitationLabel(landscape.project.domain, 'cited')} className="whitespace-nowrap">Any page</span> : siteCitationLabel(landscape.project.domain, 'cited')}</span>
                : null}
            </td>
          </tr>
        ) : null}
        {page.rows.map(row => (
          <tr key={row.domain}>
            <th scope="row" className="av-row-label">{brandCell(row)}</th>
            {!showRanking && <td><Share percent={row.shareOfVoice} state={shareState} toneClass="text-primary" color={chartColor(row.domain)} /></td>}
            <td><Count count={row.mentionCount} of={named} state={metricState} sharedBase={sharedBase} /></td>
            <td><Count count={row.citationCount} of={cited} state={metricState} sharedBase={sharedBase} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  ) : null
  const pagination = page.totalPages > 1 ? <DataTablePagination page={page.page} pageSize={page.pageSize} visibleRows={page.rows.length}
    totalRows={page.totalRows} onPageChange={page.setPage} itemLabel="competitors" /> : null
  const comparison = comparisonTable ? (
    <div className={trend ? 'competitor-frame' : undefined}>
      {trend && <CompetitorTrend trend={trend} brands={plotted} scope={meta} />}
      <div className={trend ? 'competitor-period' : undefined}>
        {trend && evidence && (
          <div className="mb-4">
            <h3 className="text-heading-16 text-heading">{window === 'all' ? 'All-time' : `${window.slice(0, -1)}-day`} comparison</h3>
            <p className="av-card-meta mt-1">{answerBase && `${answerBase} · `}{evidence.mentionCredits} brand mentions</p>
          </div>
        )}
        {comparisonTable}
        {pagination}
        {allBrands.length > 1 && <p className="av-card-meta mt-3">Select a brand to compare its line with yours.</p>}
      </div>
    </div>
  ) : null
  if (autoCompare && comparisonTable) {
    details.push(<div className="overflow-x-auto">
      {observedBasis ? 'Comparison with observed competitors' : 'Comparison with tracked competitors'}
      {comparisonTable}
      {pagination}
    </div>)
  }

  return (
    <section aria-labelledby={titleId} aria-busy={isLoading} className="overview-brief">
      <div className="av-card-head">
        <div>
          <div className="flex items-center gap-1.5">
            <h2 id={titleId} className="text-heading-18 text-primary">{showRanking ? 'Mention share' : 'Competitors'}</h2>
            <InfoTooltip text={showRanking ? 'Your share is the percentage of brand mentions that were yours across all answers in this period. Each brand counts once per answer. Source links alone do not count.' : queryClass && !isEmbed ? `${CLASS_NOTE[queryClass]} ${LANDSCAPE_DEFINITIONS}` : LANDSCAPE_DEFINITIONS} />
          </div>
          {meta && !isEmbed && <p className="av-card-meta mt-1">{meta}</p>}
        </div>
        <SegmentedRadioGroup label="Competitors over time window" className="flex-wrap" options={WINDOW_OPTIONS} value={window} onChange={onWindowChange} />
      </div>

      <div className="av-card-body @container space-y-3 empty:hidden">
        {error ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 border-y border-(--line-row) py-3 text-copy-14 text-negative">
            <span>{error}</span>
            {onRetry ? <Button type="button" size="sm" variant="outline" onClick={onRetry}>Retry competitors over time</Button> : null}
          </div>
        ) : null}

        {isLoading && !landscape && pinned.length === 0 ? (
          <div role="status" aria-live="polite" className="h-24 animate-pulse rounded-lg bg-(--card)">
            <span className="sr-only">Loading competitors over time</span>
          </div>
        ) : null}

        {!autoCompare && comparison}
        {autoCompare && named === 0 && !error && (
          <p className="text-copy-14 text-secondary">No answers in this period. Try a different time range.</p>
        )}

        {notes.length > 0 ? (
          <div className="space-y-1 text-label-13 text-secondary">
            {notes.map(note => <p key={note.key} className={note.className}>{note.text}</p>)}
          </div>
        ) : null}
      </div>

      <div className="av-competitor-footer">
        {autoCompare && named > 0
          ? <MostMentionedCompetitors projectName={embedProjectName} landscape={landscape} onRetry={onRetry} details={details} />
          : <Disclosure items={details} />}
        {canManage && (onAddCompetitor || editableRows.length > 0) ? (
          <details className="av-details">
            <summary>Manage competitors</summary>
            {editableRows.length > 0 && <ul className="divide-y divide-(--line-row)">
              {editableRows.map(({ row, mutation }) => (
                <li key={row.domain} className="flex items-center justify-between gap-3 py-2 text-label-14">
                  <span className="wrap-anywhere"><BrandName row={row} /></span>
                  <MutationButton action={row.pinned ? 'unpin' : 'pin'} domain={row.domain} mutation={mutation} />
                </li>
              ))}
            </ul>}
            {onAddCompetitor && <AddCompetitor onAddCompetitor={onAddCompetitor} />}
          </details>
        ) : null}
      </div>
    </section>
  )
}
