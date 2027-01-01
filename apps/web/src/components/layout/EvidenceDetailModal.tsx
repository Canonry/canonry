import {
  changedModels,
  CitationStates,
  describeError,
  effectiveDomains,
  formatModelName,
  hostMatchesAnyDomain,
  hostOf,
  MentionStates,
  MentionTransitions,
  normalizeProjectDomain,
  openRouterRouteModel,
  ProviderNames,
  RunKinds,
  VisibilityStates,
  type MentionIdentity,
  type MentionState,
  type SentimentAssessmentSummary,
  type SentimentSummary,
} from '@canonry/canonry-contracts'
import { type QueryClient, QueryClientContext } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { Bot, CalendarDays, Check, Minus, Search } from 'lucide-react'
import { type ReactNode, useContext, useEffect, useId, useRef, useState } from 'react'

import { fetchRunDetail, type GroundingSource } from '../../api.js'
import { evidenceRowPlace } from '../../build-dashboard.js'
import { useDrawer } from '../../hooks/use-drawer.js'
import { CITATION_NOT_MEASURED } from '../../lib/citation-not-measured-copy.js'
import { companiesNamed, competitorNamer, type NamedCompetitor } from '../../lib/companies-named.js'
import { addEvidenceAnswer, type EvidenceSlot } from '../../lib/evidence-slot.js'
import { formatSweepDay, formatSweepInstant } from '../../lib/format-helpers.js'
import { competitorHighlightTerms, type HighlightTermGroup } from '../../lib/highlight.js'
import { mentionDisplayStatus, mentionDisplayTransition, type MentionDisplayStatus } from '../../lib/mention-display-status.js'
import { DIFFERENT_SUBJECT_COPY } from '../../lib/mention-identity-copy.js'
import { findEvidenceForModal } from '../../lib/project-evidence.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { cn } from '../../lib/utils.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { useProjectDashboard } from '../../queries/use-project-dashboard.js'
import type { CitationInsightVm, DashboardVm, ProjectCommandCenterVm, RunHistoryPoint } from '../../view-models.js'
import { ConnectionMark } from '../settings/ConnectionMark.js'
import { ActionMenu, type ActionMenuItem } from '../shared/ActionMenu.js'
import { ANSWER_MARKDOWN_COPY, AnswerMarkdown } from '../shared/AnswerMarkdown.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { RunDetailLink } from '../shared/RunDetailLink.js'
import { MergedSources } from '../shared/SourceLink.js'
import { Button } from '../ui/button.js'
import { Sheet, SheetContent, SheetTitle } from '../ui/sheet.js'
import { Drawer } from './Drawer.js'

/** Shape of snapshot data used for display — works for both current evidence and fetched historical snapshots. */
export interface EvidenceDisplayData {
  citationState: string
  answerMentioned?: boolean
  mentionState?: MentionState | 'pending'
  visibilityState?: string
  visibilityTransition?: string
  provider: string
  model: string | null
  servedModel?: string | null
  runId?: string | null
  createdAt?: string | null
  answerSnippet: string
  citedDomains: string[]
  citedCompetitorDomains: string[]
  mentionedCompetitorDomains: string[]
  /** Server-matched names and hosts behind `mentionedCompetitorDomains`; absent on older payloads. */
  mentionedCompetitorTerms?: string[]
  recommendedCompetitors: string[]
  matchedTerms: string[]
  /** `wrong-subject`: the matched name is in the answer, but sentiment found it is about something else. */
  mentionIdentity?: MentionIdentity | null
  groundingSources: GroundingSource[]
  searchQueries: string[]
  evidenceUrls: string[]
  changeLabel: string
  summary: string
}

interface CompetitorSignalFields {
  citedCompetitorDomains?: readonly string[]
  mentionedCompetitorDomains?: readonly string[]
  mentionedCompetitorTerms?: readonly string[]
}

/**
 * Preserve the two evidence signals independently for current, auto-fetched,
 * and historical rows. Matched terms travel with the mention signal they
 * explain, so a historical row never borrows the current row's terms.
 */
export function evidenceCompetitorSignals(
  value: CompetitorSignalFields,
  fallback?: CompetitorSignalFields,
): Pick<EvidenceDisplayData, 'citedCompetitorDomains' | 'mentionedCompetitorDomains' | 'mentionedCompetitorTerms'> {
  const mentionSource = value.mentionedCompetitorDomains !== undefined ? value : fallback
  const terms = mentionSource?.mentionedCompetitorTerms
  return {
    citedCompetitorDomains: [...(value.citedCompetitorDomains ?? fallback?.citedCompetitorDomains ?? [])],
    mentionedCompetitorDomains: [...(mentionSource?.mentionedCompetitorDomains ?? [])],
    ...(terms !== undefined ? { mentionedCompetitorTerms: [...terms] } : {}),
  }
}

function mentionStatusLabel(status: MentionDisplayStatus): string {
  switch (status) {
    case MentionStates.mentioned: return 'Mentioned'
    case MentionStates['not-mentioned']: return 'Not mentioned'
    case 'pending': return 'Pending'
    case 'unmeasured': return 'Mention not measured'
  }
}

function describeMentionChange(transition?: string, mentionState?: string): string {
  switch (transition) {
    case MentionTransitions.new: return 'First observation'
    case MentionTransitions.emerging: return 'First mention'
    case MentionTransitions.lost: return 'Lost since the previous check'
    default:
      // Accept both the canonical 'mentioned' / 'not-mentioned' values and
      // the legacy 'visible' / 'not-visible' aliases so consumers can pass
      // either while the API and DTO migration rolls out.
      if (mentionState === MentionStates.mentioned || mentionState === VisibilityStates.visible) return 'Mentioned in this check'
      if (mentionState === 'pending') return 'Awaiting first check'
      if (mentionState === MentionStates['not-mentioned'] || mentionState === VisibilityStates['not-visible']) return 'Not mentioned in this check'
      return 'Mention not measured'
  }
}

/** The sheet's empty states, exported so tests assert the shipped strings. */
export const EVIDENCE_EMPTY_COPY = {
  sourcesPending: 'Sources appear after the first check.',
  noSources: 'This answer has no sources.',
  sourcesNotRecorded: 'No sources recorded for this check.',
  nothingRecorded: 'No mention assessment or sources recorded for this check.',
} as const

const MAX_RECENT_CHECKS = 12
const MAX_SITE_PATHS = 6
const COPIED_RESET_MS = 2000

/**
 * Each check's label names its day ("Nov 7", with the year outside the current
 * one). Checks that share a day add their time ("Nov 7, 3:04 PM"), so no two
 * items read alike.
 */
function checkChipLabels(runs: readonly { createdAt: string }[]): string[] {
  const days = runs.map(run => formatSweepDay(run.createdAt))
  return runs.map((run, index) => (days.filter(day => day === days[index]).length > 1
    ? formatSweepInstant(run.createdAt)
    : days[index]!))
}

// A single sweep can check the same query in several locations.
function checkKey(run: RunHistoryPoint) {
  return JSON.stringify([run.runId, run.location ?? null])
}

async function fetchAnswer(runId: string, query: string, provider: string, location: string | null) {
  const run = await fetchRunDetail(runId)
  let slot: EvidenceSlot | undefined
  for (const answer of run.snapshots ?? []) {
    if (answer.query === query && answer.provider === provider && (answer.location ?? run.location ?? null) === location) {
      slot = addEvidenceAnswer(slot, answer)
    }
  }
  return slot ?? null
}

function historicalDisplay(run: RunHistoryPoint, provider: string, slot: EvidenceSlot | null | undefined, failed: boolean): EvidenceDisplayData {
  const snap = slot?.answer
  const signal = snap && mentionDisplayStatus(snap) !== 'unmeasured' ? snap : run
  const status = mentionDisplayStatus(signal)
  const transition = mentionDisplayTransition(status, run.mentionTransition ?? run.visibilityTransition)
  return {
    citationState: slot?.citationState ?? run.citationState,
    answerMentioned: signal.answerMentioned,
    mentionState: signal.mentionState,
    visibilityState: signal.visibilityState,
    visibilityTransition: transition,
    provider,
    model: snap?.model ?? run.model ?? null,
    servedModel: snap?.servedModel ?? null,
    runId: run.runId,
    createdAt: run.createdAt,
    answerSnippet: snap?.answerText ?? '',
    citedDomains: snap?.citedDomains ?? [],
    ...evidenceCompetitorSignals(snap ?? {}),
    recommendedCompetitors: snap?.recommendedCompetitors ?? [],
    matchedTerms: snap?.matchedTerms ?? [],
    mentionIdentity: snap?.mentionIdentity ?? null,
    groundingSources: snap?.groundingSources ?? [],
    searchQueries: snap?.searchQueries ?? [],
    evidenceUrls: snap?.citedUrls ?? [],
    changeLabel: describeMentionChange(transition, status),
    summary: failed ? 'Could not load this check.' : snap ? '' : 'This check saved no answer for this query.',
  }
}

function formatModelLabel(provider: string, rawModel: string | null | undefined): string {
  if (!rawModel) return providerDisplayName(provider)
  if (openRouterRouteModel(provider) || rawModel.includes('/')) return formatModelName(rawModel)
  return rawModel
}

function shortRunId(runId: string): string {
  return runId.length > 14 ? runId.slice(0, 12) : runId
}

function providerMarkId(provider: string): string {
  return provider === ProviderNames.cdpChatgpt ? 'browser-connection' : `provider-${provider}`
}

interface SentimentVerdict {
  label: string
  tone: 'positive' | 'caution' | 'negative' | 'neutral'
  reason: string | null
}

const SENTIMENT_OUTCOME_VERDICT: Readonly<Record<string, { label: string; tone: SentimentVerdict['tone'] } | undefined>> = {
  favorable: { label: 'Favorable', tone: 'positive' },
  mixed: { label: 'Mixed', tone: 'caution' },
  unfavorable: { label: 'Unfavorable', tone: 'negative' },
  factual: { label: 'Named, no opinion', tone: 'neutral' },
  'ambiguous-judgment': { label: 'Opinion unclear', tone: 'neutral' },
  'ambiguous-subject': { label: 'Unclear subject', tone: 'neutral' },
}

function readCachedSentimentVerdict(
  queryClient: QueryClient | undefined,
  projectName: string,
  params: {
    snapshotId?: string | null
    queryId?: string | null
    provider: string
    location: string | null
    runId?: string | null
  },
): SentimentVerdict | null {
  if (!queryClient) return null
  const summaries = queryClient.getQueriesData<SentimentSummary>({
    queryKey: ['sentiment', projectName, 'summary'],
  })
  let match: SentimentAssessmentSummary | undefined
  for (const [, summary] of summaries) {
    if (!summary) continue
    const runMatches = !params.runId
      || summary.selection.runId === params.runId
      || (summary.selection.runIds?.includes(params.runId) ?? false)
    for (const row of summary.queries) {
      if (params.queryId && row.queryId !== params.queryId) continue
      const found = row.assessments.find((item) => {
        if (params.snapshotId && item.sourceSnapshotId === params.snapshotId) return true
        return runMatches && item.provider === params.provider && item.location === params.location
      })
      if (found) {
        match = found
        break
      }
    }
    if (match) break
  }
  if (!match?.outcome) return null
  const mapped = SENTIMENT_OUTCOME_VERDICT[match.outcome]
  if (!mapped) return null
  return { ...mapped, reason: match.reason ?? null }
}

interface SourcePage {
  uri: string
  href: string
  pathLabel: string
  title: string | null
}

interface GroupedSourceSite {
  host: string
  isOwn: boolean
  pages: SourcePage[]
}

interface UnsafeSourceItem {
  uri: string
  title: string | null
}

function pathLabelFromUrl(url: URL): string {
  const path = url.pathname || '/'
  if (path === '/' && !url.search && !url.hash) return 'Home page'
  return `${path}${url.search}${url.hash}`
}

function groupSourcesBySite(
  groundingSources: readonly GroundingSource[],
  evidenceUrls: readonly string[],
  citedDomains: readonly string[],
  projectDomains: readonly string[],
): { sites: GroupedSourceSite[]; unsafeSources: UnsafeSourceItem[] } {
  const rawEntries: Array<{ uri: string; title: string | null }> = []
  const seenUris = new Set<string>()
  const pushUnique = (uri: string, title: string | null) => {
    const trimmed = uri.trim()
    if (!trimmed || seenUris.has(trimmed)) return
    seenUris.add(trimmed)
    rawEntries.push({ uri: trimmed, title: title?.trim() || null })
  }

  for (const src of groundingSources) pushUnique(src.uri, src.title || null)
  for (const url of evidenceUrls) pushUnique(url, null)

  const byHost = new Map<string, SourcePage[]>()
  const unsafeSources: UnsafeSourceItem[] = []

  for (const entry of rawEntries) {
    const safeHref = safeExternalUrl(entry.uri)
    if (!safeHref || !/^https?:\/\//i.test(safeHref)) {
      unsafeSources.push(entry)
      continue
    }
    let parsed: URL | null = null
    try {
      parsed = new URL(safeHref)
    } catch {
      unsafeSources.push(entry)
      continue
    }
    const host = hostOf(safeHref) ?? parsed.hostname.replace(/^www\./i, '').toLowerCase()
    const pages = byHost.get(host) ?? []
    pages.push({
      uri: entry.uri,
      href: safeHref,
      pathLabel: pathLabelFromUrl(parsed),
      title: entry.title,
    })
    byHost.set(host, pages)
  }

  if (byHost.size === 0 && unsafeSources.length === 0 && citedDomains.length > 0) {
    for (const domain of citedDomains) {
      const host = hostOf(domain) ?? normalizeProjectDomain(domain)
      if (host && !byHost.has(host)) byHost.set(host, [])
    }
  }

  const sites: GroupedSourceSite[] = [...byHost.entries()].map(([host, pages]) => ({
    host,
    isOwn: hostMatchesAnyDomain(host, projectDomains),
    pages,
  }))

  sites.sort((a, b) => {
    if (a.isOwn !== b.isOwn) return a.isOwn ? -1 : 1
    if (b.pages.length !== a.pages.length) return b.pages.length - a.pages.length
    return a.host.localeCompare(b.host)
  })

  return { sites, unsafeSources }
}

function CopyActionButton({
  label,
  getText,
  disabled = false,
}: {
  label: string
  getText: () => string
  disabled?: boolean
}) {
  const [state, setState] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle')
  const [errorText, setErrorText] = useState('')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copyingRef = useRef(false)

  useEffect(() => () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current)
  }, [])

  const handleCopy = async () => {
    if (copyingRef.current || disabled) return
    copyingRef.current = true
    setState('copying')
    try {
      await navigator.clipboard.writeText(getText())
      setErrorText('')
      setState('copied')
      if (timerRef.current !== null) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setState('idle'), COPIED_RESET_MS)
    } catch (err) {
      setState('failed')
      setErrorText(err instanceof TypeError ? ANSWER_MARKDOWN_COPY.failed : describeError(err))
    } finally {
      copyingRef.current = false
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={disabled}
        aria-disabled={state === 'copying' || disabled}
        aria-busy={state === 'copying'}
        onClick={() => { void handleCopy() }}
        className="link rounded-sm text-copy-15-strong text-link hover:underline underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50 pointer-coarse:min-h-11"
      >
        {state === 'copying' ? ANSWER_MARKDOWN_COPY.copying : state === 'copied' ? ANSWER_MARKDOWN_COPY.copied : label}
      </button>
      <span role="status" className={state === 'failed' ? 'text-copy-13 text-negative' : 'sr-only'}>
        {state === 'copied' ? ANSWER_MARKDOWN_COPY.copied : state === 'failed' ? errorText : ''}
      </span>
    </span>
  )
}

function RouterDrawerBridge({ children }: {
  children: (actions: { openEvidence: (id: string) => void }) => ReactNode
}) {
  const { openEvidence } = useDrawer()
  return <>{children({ openEvidence })}</>
}

/** Subscribe to project history only while the shell is showing an answer. */
export function EvidenceDrawer({ projectName, dashboard, evidenceId, initialTab, loading, onClose, onClosed }: {
  projectName: string | null
  dashboard: DashboardVm | null
  evidenceId: string
  initialTab?: 'mentions' | 'sources'
  loading: ReactNode
  onClose: () => void
  onClosed: () => void
}) {
  const { commandCenter, evidenceLoading, evidenceError, isError, refetch } = useProjectDashboard(projectName,
    { evidence: true, place: projectName ? evidenceRowPlace(projectName, evidenceId) : undefined })
  // The competitors' names. AI Visibility reads the same whole-project overview, so an answer opened there asks for nothing more.
  const { commandCenter: overview, overviewLoading } = useProjectDashboard(projectName, { overview: true })
  const selected = findEvidenceForModal(commandCenter, dashboard, evidenceId)
  if (selected) {
    // A refresh can reuse a row index for a different answer. Keep the open
    // check across unrelated updates, but never carry it over to a new answer.
    const { project, evidence } = selected
    const lastCheck = evidence.runHistory.at(-1)
    const key = JSON.stringify([project.project.id, evidence.queryId, evidence.query, evidence.provider,
      evidence.location, evidence.sourceSnapshotId ?? evidence.sourceRunId ?? (lastCheck && checkKey(lastCheck))])
    return <EvidenceDetailModal key={key} initialTab={initialTab} {...selected} competitors={overviewLoading ? null : (overview ?? project).competitorNames} onClose={onClose} onClosed={onClosed} />
  }
  if (evidenceLoading) return loading
  return (
    <Drawer open title="Answer unavailable" subtitle="Query evidence" onClose={onClose} onClosed={onClosed}>
      <p role="alert" className="text-copy-14 text-secondary">{evidenceError || isError ? 'Could not load this answer.' : 'This answer is not in the available query evidence.'}</p>
      <Button type="button" variant="outline" onClick={() => { void refetch() }}>Retry</Button>
    </Drawer>
  )
}

export function EvidenceDetailModal({
  evidence,
  initialTab: _initialTab = 'mentions',
  project,
  competitors = project.competitorNames,
  onClose,
  onClosed,
  onSelectEvidence,
}: {
  evidence: CitationInsightVm
  initialTab?: 'mentions' | 'sources'
  project: ProjectCommandCenterVm
  /** What every page calls the competitors. Null while the names load. */
  competitors?: readonly NamedCompetitor[] | null
  onClose: () => void
  onClosed?: () => void
  onSelectEvidence?: (id: string) => void
}) {
  const hasRouter = Boolean(useRouter({ warn: false }) as unknown)
  const queryClient = useContext(QueryClientContext)
  const searchedHeadingId = useId()
  const sourcesHeadingId = useId()

  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [runCache, setRunCache] = useState<Partial<Record<string, EvidenceSlot | null>>>({})
  const [failedKey, setFailedKey] = useState<string | null>(null)

  const projectDomains = effectiveDomains(project.project)
  const history = evidence.runHistory
  const recentHistory = history.slice(-MAX_RECENT_CHECKS)
  const changes = changedModels(recentHistory)
  // The timeline can include newer, unfinished sweeps after the displayed answer.
  const latestRun = evidence.sourceRunId
    ? history.find(run => run.runId === evidence.sourceRunId && (run.location ?? null) === evidence.location)
    : history.at(-1)
  const hasMultipleChecks = recentHistory.length > 1
  const chipLabels = checkChipLabels(recentHistory)
  const selectedRun = selectedKey ? history.find(run => checkKey(run) === selectedKey) : undefined
  const runId = selectedRun?.runId
  const location = selectedRun?.location ?? null
  // Rescoring changes the answer's assessment without moving the check.
  // A window shift alone can change its transition and needs no new request.
  const cacheKey = selectedRun ? JSON.stringify([selectedKey, mentionDisplayStatus(selectedRun), selectedRun.citationState]) : null
  const snapshot = cacheKey ? runCache[cacheKey] : undefined
  const failed = cacheKey !== null && failedKey === cacheKey
  const loadingHistory = !!selectedRun && snapshot === undefined && !failed

  function selectCheck(run?: RunHistoryPoint) {
    setSelectedKey(run && run !== latestRun ? checkKey(run) : null)
    setFailedKey(null)
  }

  // A focus refresh can move the check or drop it while its answer is in flight.
  useEffect(() => {
    if (!selectedKey) return
    if (!runId || !cacheKey) {
      setSelectedKey(null)
      return
    }
    if (!loadingHistory) return
    let cancelled = false
    fetchAnswer(runId, evidence.query, evidence.provider, location).then(answer => {
      if (!cancelled) setRunCache(cache => ({ ...cache, [cacheKey]: answer }))
    }).catch(() => {
      if (!cancelled) setFailedKey(cacheKey)
    })
    return () => { cancelled = true }
  }, [selectedKey, cacheKey, runId, location, loadingHistory, evidence.query, evidence.provider])

  // A refresh may rescore a check while its missing answer is in flight.
  // Cache only the snapshot. A saved row can supersede it on refresh.
  const [fetched, setFetched] = useState<{ key: string; snapshot: EvidenceSlot } | null>(null)
  const latestRunId = evidence.sourceRunId ?? latestRun?.runId
  const latestLocation = latestRun?.location ?? evidence.location
  const currentStatus = mentionDisplayStatus(evidence)
  const needsAnswer = !evidence.answerSnippet || currentStatus === 'unmeasured'
  const requestKey = needsAnswer && latestRunId
    ? JSON.stringify([latestRunId, evidence.query, evidence.provider, latestLocation, currentStatus])
    : null
  const loadedSlot = fetched?.key === requestKey ? fetched.snapshot : undefined
  const loaded = loadedSlot?.answer
  useEffect(() => {
    if (!requestKey || !latestRunId || loaded) return
    let cancelled = false
    fetchAnswer(latestRunId, evidence.query, evidence.provider, latestLocation).then(answer => {
      if (!cancelled && answer) setFetched({ key: requestKey, snapshot: answer })
    }).catch(() => { /* Keep the recorded evidence when the answer is unavailable. */ })
    return () => { cancelled = true }
  }, [requestKey, latestRunId, evidence.query, evidence.provider, latestLocation, loaded])

  // When this provider missed the latest sweep, the timeline has no matched
  // terms or identity. Its fetched answer supplies the complete assessment.
  const historyOnly = !evidence.sourceSnapshotId && !evidence.sourceRunId
  const current = loaded && (currentStatus === 'unmeasured' || (historyOnly && mentionDisplayStatus(loaded) !== 'unmeasured'))
    ? loaded
    : evidence
  const resolvedStatus = mentionDisplayStatus(current)
  const latestTransition = mentionDisplayTransition(resolvedStatus, latestRun?.mentionTransition ?? latestRun?.visibilityTransition)
  const isViewingHistory = !!selectedRun
  const display: EvidenceDisplayData = selectedRun
    ? historicalDisplay(selectedRun, evidence.provider, snapshot, failed)
    : {
      citationState: loadedSlot?.citationState ?? evidence.citationState,
      answerMentioned: current.answerMentioned,
      mentionState: current.mentionState,
      visibilityState: current.visibilityState,
      visibilityTransition: latestTransition,
      provider: evidence.provider,
      model: loaded?.model ?? evidence.model,
      servedModel: loaded?.servedModel ?? evidence.servedModel ?? null,
      runId: loaded?.runId ?? evidence.sourceRunId ?? latestRun?.runId ?? null,
      createdAt: loaded?.createdAt ?? latestRun?.createdAt ?? null,
      answerSnippet: evidence.answerSnippet || loaded?.answerText || '',
      citedDomains: loaded?.citedDomains ?? evidence.citedDomains,
      ...evidenceCompetitorSignals(loaded ?? evidence, evidence),
      recommendedCompetitors: loaded?.recommendedCompetitors ?? evidence.recommendedCompetitors ?? [],
      matchedTerms: current.matchedTerms ?? [],
      mentionIdentity: current.mentionIdentity ?? null,
      groundingSources: loaded?.groundingSources ?? evidence.groundingSources,
      searchQueries: loaded?.searchQueries ?? evidence.searchQueries ?? [],
      evidenceUrls: loaded?.citedUrls ?? evidence.evidenceUrls,
      changeLabel: resolvedStatus === currentStatus && evidence.visibilityChangeLabel
        ? evidence.visibilityChangeLabel
        : describeMentionChange(latestTransition, resolvedStatus),
      summary: evidence.summary,
    }

  const mentionStatus = mentionDisplayStatus(display)
  const isPending = mentionStatus === 'pending'
  const isMentioned = mentionStatus === MentionStates.mentioned
  const isNotMentioned = mentionStatus === MentionStates['not-mentioned']
  const isUnmeasured = mentionStatus === 'unmeasured'

  const mergedSources = selectedRun ? snapshot?.mergedSources : loadedSlot?.mergedSources ?? evidence.mergedSources
  const { sites, unsafeSources } = groupSourcesBySite(
    display.groundingSources,
    display.evidenceUrls,
    display.citedDomains,
    projectDomains,
  )
  const hasSourceData = Boolean(mergedSources?.length) || sites.length > 0 || unsafeSources.length > 0
  const sourcesNotMeasured = !hasSourceData && display.citationState === CitationStates['not-measured']
  const isCited = display.citationState === CitationStates.cited || display.citationState === 'emerging'
  const isCitationPending = display.citationState === 'pending'
  const noSourcesCopy = isPending || isCitationPending
    ? EVIDENCE_EMPTY_COPY.sourcesPending
    : display.answerSnippet
      ? EVIDENCE_EMPTY_COPY.noSources
      : EVIDENCE_EMPTY_COPY.sourcesNotRecorded

  // Terms to highlight in the AI answer
  const projectDisplayName = project.project.displayName || project.project.name
  const brandTerms = [
    ...projectDomains.map(normalizeProjectDomain),
    projectDisplayName,
    projectDisplayName.split(' ').slice(0, 2).join(' '),
    ...display.matchedTerms,
  ].filter(t => t.trim().length > 2)

  const competitorTerms = competitorHighlightTerms(display)
  const highlightTermGroups: HighlightTermGroup[] = [
    { terms: brandTerms, className: 'answer-highlight-brand' },
    ...(competitorTerms.length > 0
      ? [{ terms: competitorTerms, className: 'answer-highlight-competitor' }]
      : []),
  ]

  // Sibling engine answers for the same query + location in the current view
  const engineSiblings = (() => {
    const seenProviders = new Set<string>()
    const siblings: CitationInsightVm[] = []
    const matchesQuery = (item: CitationInsightVm) =>
      Boolean(item.provider)
      && (evidence.queryId && item.queryId ? item.queryId === evidence.queryId : item.query === evidence.query)
      && (item.location ?? null) === (evidence.location ?? null)
    for (const item of project.visibilityEvidence) {
      if (!matchesQuery(item) || seenProviders.has(item.provider)) continue
      seenProviders.add(item.provider)
      siblings.push(item.provider === evidence.provider ? evidence : item)
    }
    if (evidence.provider && !seenProviders.has(evidence.provider)) {
      siblings.unshift(evidence)
    }
    return siblings
  })()

  // Earlier checks menu items (last 12, newest first)
  const activeHistoryRun = selectedRun ?? latestRun ?? recentHistory.at(-1)
  const activeHistoryIndex = activeHistoryRun ? recentHistory.indexOf(activeHistoryRun) : -1
  const activeCheckLabel = activeHistoryIndex >= 0
    ? (!evidence.location && activeHistoryRun?.location
      ? `${chipLabels[activeHistoryIndex]} · ${activeHistoryRun.location}`
      : chipLabels[activeHistoryIndex]!)
    : 'Earlier checks'

  const earlierCheckItems: ActionMenuItem[] = recentHistory
    .map((run, index) => {
      const status = mentionDisplayStatus(run)
      const label = !evidence.location && run.location ? `${chipLabels[index]} · ${run.location}` : chipLabels[index]!
      const modelChanged = Boolean(changes[index])
      const description = [
        mentionStatusLabel(status),
        run === latestRun ? 'Latest' : null,
        modelChanged ? 'Model changed' : null,
      ].filter(Boolean).join(' · ')
      return {
        key: checkKey(run),
        label,
        description,
        selected: run === activeHistoryRun,
        onSelect: () => selectCheck(run),
      }
    })
    .reverse()

  // Subtitle: served model + run id (or one-off day)
  const rawDisplayModel = display.servedModel ?? display.model
  const modelText = formatModelLabel(display.provider, rawDisplayModel)
  const hasModelSubstitution = Boolean(
    display.servedModel
    && display.model
    && display.servedModel !== display.model
    && display.model !== openRouterRouteModel(display.provider),
  )
  const substitutionNote = hasModelSubstitution
    ? `Requested ${formatModelLabel(display.provider, display.model)}; engine answered with ${formatModelLabel(display.provider, display.servedModel)}.`
    : null
  const modelsSeenNote = !isViewingHistory && evidence.modelsSeen && evidence.modelsSeen.length > 1
    ? `History spans ${evidence.modelsSeen.length} models.`
    : null

  // Competitor names mentioned in prose. Only a tracked one waits for its name.
  const competitorNames = companiesNamed(display, competitorNamer(competitors ?? []))
  const namesLoading = competitors === null && Boolean(display.mentionedCompetitorDomains?.length)

  // Cached sentiment verdict (when SentimentContext / QueryClient has loaded it)
  const sentimentVerdict = readCachedSentimentVerdict(queryClient, project.project.name, {
    snapshotId: selectedRun ? snapshot?.answer.id : loaded?.id ?? evidence.sourceSnapshotId,
    queryId: evidence.queryId,
    provider: display.provider,
    location: isViewingHistory ? location : evidence.location,
    runId: display.runId,
  })

  const renderHeaderAndBody = (openEvidence?: (id: string) => void) => (
    <>
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-(--line-row) py-4 pl-10 pr-14 max-sm:pl-5 max-sm:pr-14">
        {engineSiblings.length > 0 && (
          <div
            role="group"
            aria-label="AI engines"
            className="inline-flex flex-wrap items-center gap-0.5 rounded-[10px] bg-(--card) p-[3px]"
          >
            {engineSiblings.map((sibling) => {
              const active = sibling.provider === evidence.provider
              const handleSwitch = () => {
                if (active) return
                onSelectEvidence?.(sibling.id)
                openEvidence?.(sibling.id)
              }
              return (
                <button
                  key={sibling.id}
                  type="button"
                  aria-pressed={active}
                  onClick={handleSwitch}
                  className={cn(
                    'inline-flex h-[34px] items-center gap-2 rounded-[7px] px-3.5 text-copy-15-strong transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11',
                    active
                      ? 'bg-(--picked) text-primary shadow-xs'
                      : 'text-secondary hover:text-primary',
                  )}
                >
                  <ConnectionMark id={providerMarkId(sibling.provider)} fallback={Bot} />
                  <span>{providerDisplayName(sibling.provider)}</span>
                </button>
              )
            })}
          </div>
        )}

        <div className="flex-1" />

        {hasMultipleChecks && (
          <ActionMenu
            label={activeCheckLabel}
            menuLabel="Earlier checks"
            icon={<CalendarDays className="size-4" />}
            items={earlierCheckItems}
            align="right"
          />
        )}
      </header>

      <div className="read flex-1 overflow-y-auto px-10 pt-8 pb-18 max-sm:px-5 max-sm:pt-6 max-sm:pb-12">
        <SheetTitle asChild>
          <h2
            data-quote=""
            className="text-[18px] leading-[26px] font-semibold tracking-[-0.01em] text-primary [overflow-wrap:anywhere]"
          >
            {evidence.query}
          </h2>
        </SheetTitle>

        <div className="sub mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-copy-15 text-secondary">
          <span>{modelText}</span>
          {substitutionNote && (
            <InfoTooltip text={substitutionNote} placement="bottom">
              <span className="text-copy-14 text-secondary">Model substituted</span>
            </InfoTooltip>
          )}
          {modelsSeenNote && (
            <InfoTooltip text={modelsSeenNote} placement="bottom">
              <span className="text-copy-14 text-secondary">{evidence.modelsSeen!.length} models</span>
            </InfoTooltip>
          )}
          {display.runId ? (
            <>
              <span aria-hidden="true">·</span>
              <span title="The check that saved this answer">
                {hasRouter ? (
                  <RunDetailLink
                    run={{
                      id: display.runId,
                      kind: RunKinds['answer-visibility'],
                      projectId: project.project.id,
                    }}
                    projectName={project.project.name}
                    className="link text-copy-15-strong text-link hover:underline underline-offset-[3px]"
                    label={`Open check ${display.runId}`}
                  >
                    {shortRunId(display.runId)}
                  </RunDetailLink>
                ) : (
                  <span>{shortRunId(display.runId)}</span>
                )}
              </span>
            </>
          ) : display.createdAt ? (
            <>
              <span aria-hidden="true">·</span>
              <span>Asked once, {formatSweepDay(display.createdAt)}</span>
            </>
          ) : null}
          {selectedRun && (
            <>
              <span aria-hidden="true">·</span>
              <span>Viewing {formatSweepInstant(selectedRun.createdAt)}</span>
              <button
                type="button"
                onClick={() => selectCheck()}
                className="link ml-1 text-copy-14 font-medium text-link hover:underline underline-offset-[3px]"
              >
                Back to latest
              </button>
            </>
          )}
        </div>

        {loadingHistory ? (
          <div className="py-12 text-copy-15 text-secondary">
            Loading this check{'\u2026'}
          </div>
        ) : (
          <>
            {/* Independent verdicts row: Mentioned, Cited, Sentiment (when available) */}
            <div className="states mt-5 flex flex-wrap items-center gap-x-6 gap-y-2">
              <span className={cn('state inline-flex items-center gap-2 font-medium', isMentioned ? 'yes text-primary' : 'text-secondary')}>
                {isMentioned
                  ? <Check className="size-4 text-positive" aria-hidden="true" />
                  : <Minus className="size-4 text-secondary" aria-hidden="true" />}
                <span>
                  {isMentioned
                    ? 'Mentions you'
                    : isNotMentioned
                      ? 'Doesn\u2019t mention you'
                      : isPending
                        ? 'Awaiting first check'
                        : 'Mention not measured'}
                </span>
              </span>

              {isNotMentioned && display.mentionIdentity === 'wrong-subject' && (
                <InfoTooltip text={DIFFERENT_SUBJECT_COPY.project} placement="bottom">
                  <span className="text-copy-14 text-secondary">{DIFFERENT_SUBJECT_COPY.label}</span>
                </InfoTooltip>
              )}

              <span className={cn('state inline-flex items-center gap-2 font-medium', isCited ? 'yes text-primary' : 'text-secondary')}>
                {isCited
                  ? <Check className="size-4 text-positive" aria-hidden="true" />
                  : <Minus className="size-4 text-secondary" aria-hidden="true" />}
                {display.citationState === CitationStates['not-measured'] ? (
                  <InfoTooltip text={CITATION_NOT_MEASURED.sources} placement="bottom">
                    <span>{CITATION_NOT_MEASURED.label}</span>
                  </InfoTooltip>
                ) : (
                  <span>
                    {isCited
                      ? 'Cites you'
                      : isCitationPending
                        ? 'Sources pending'
                        : !display.answerSnippet && !hasSourceData
                          ? 'Sources not saved'
                          : 'Doesn\u2019t cite you'}
                  </span>
                )}
              </span>

              {sentimentVerdict && (
                <span
                  className={cn(
                    'state inline-flex items-center gap-2 font-medium',
                    sentimentVerdict.tone === 'positive'
                      ? 'yes text-primary'
                      : sentimentVerdict.tone === 'negative'
                        ? 'text-negative'
                        : sentimentVerdict.tone === 'caution'
                          ? 'text-caution'
                          : 'text-secondary',
                  )}
                >
                  {sentimentVerdict.tone === 'positive'
                    ? <Check className="size-4 text-positive" aria-hidden="true" />
                    : <Minus className="size-4" aria-hidden="true" />}
                  {sentimentVerdict.reason ? (
                    <InfoTooltip text={sentimentVerdict.reason} placement="bottom">
                      <span>{sentimentVerdict.label}</span>
                    </InfoTooltip>
                  ) : (
                    <span>{sentimentVerdict.label}</span>
                  )}
                </span>
              )}
            </div>

            {competitorNames.length > 0 && (
              <p className="also mt-2.5 text-copy-15 text-secondary">
                {namesLoading ? 'Loading names…' : (
                  <>
                    {isMentioned ? 'Also names' : 'Names'}{' '}
                    <span data-quote="">{competitorNames.join(', ')}</span>
                  </>
                )}
              </p>
            )}

            {/* Answer prose with <mark> highlights */}
            <div
              data-quote="answer"
              className="prose mt-7 border-t border-(--line-row) pt-6 text-copy-15 leading-[26px] text-primary [overflow-wrap:anywhere] [&_.answer-markdown]:max-w-none [&_.answer-markdown]:text-copy-15 [&_.answer-markdown]:leading-[26px] [&_.answer-markdown]:text-primary [&_.answer-markdown_p]:mb-0 [&_.answer-markdown_p+p]:mt-3.5 [&_.answer-markdown_strong]:font-semibold [&_.answer-markdown_strong]:text-primary [&_.answer-markdown_h2]:mt-6 [&_.answer-markdown_h3]:mt-6 [&_.answer-markdown_h4]:mt-6 [&_.answer-markdown_mark.answer-highlight-brand]:rounded-[3px] [&_.answer-markdown_mark.answer-highlight-brand]:bg-[color-mix(in_srgb,var(--you)_24%,transparent)] [&_.answer-markdown_mark.answer-highlight-brand]:px-0.5 [&_.answer-markdown_mark.answer-highlight-brand]:text-primary"
            >
              {display.answerSnippet ? (
                <AnswerMarkdown highlightGroups={highlightTermGroups}>
                  {display.answerSnippet}
                </AnswerMarkdown>
              ) : (
                <p className="text-copy-15 text-secondary">
                  {isViewingHistory && display.summary ? display.summary : 'No answer text recorded for this check'}
                </p>
              )}
            </div>

            {/* Copy answer and Copy link */}
            <p className="mt-6 flex flex-wrap items-center gap-5">
              {display.answerSnippet.trim().length > 0 && (
                <CopyActionButton label="Copy answer" getText={() => display.answerSnippet} />
              )}
              <CopyActionButton
                label="Copy link"
                getText={() => (typeof window !== 'undefined' ? window.location.href : '')}
              />
            </p>

            {/* What it searched */}
            {display.searchQueries.length > 0 && (
              <section aria-labelledby={searchedHeadingId} className="mt-8">
                <h3 id={searchedHeadingId} className="text-copy-15 font-semibold text-primary">
                  <InfoTooltip
                    text="The search queries this AI engine issued while researching your query. Distinct from cited sources."
                    placement="bottom"
                  >
                    <span>
                      What it searched{' '}
                      <span className="font-normal text-secondary">
                        · {display.searchQueries.length} {display.searchQueries.length === 1 ? 'search' : 'searches'}
                      </span>
                    </span>
                  </InfoTooltip>
                </h3>
                <ul className="mt-2 grid gap-1.5">
                  {display.searchQueries.map((q, i) => (
                    <li key={`${i}-${q}`} data-quote="" className="flex items-start gap-2.5 py-1 text-copy-15 text-primary">
                      <Search className="mt-1 size-4 shrink-0 text-secondary" aria-hidden="true" />
                      <span className="[overflow-wrap:anywhere]">{q}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* Sources grouped by domain, Your site first */}
            <section aria-labelledby={sourcesHeadingId} className="mt-8">
              <h3 id={sourcesHeadingId} className="text-copy-15 font-semibold text-primary">
                Sources
                {sites.length > 0 && (
                  <span className="font-normal text-secondary">
                    {' '}· {sites.length} {sites.length === 1 ? 'site' : 'sites'}
                  </span>
                )}
              </h3>

              {sites.length > 0 && (
                <ul className="sites mt-2 divide-y divide-(--line-row)">
                  {sites.map((site) => {
                    const firstPage = site.pages.at(0)
                    const singlePageTitle = site.pages.length === 1 && firstPage?.title && firstPage.title !== firstPage.uri
                      ? firstPage.title
                      : null
                    const visiblePages = site.pages.slice(0, MAX_SITE_PATHS)
                    const remainingCount = site.pages.length - visiblePages.length
                    return (
                      <li key={site.host} className={cn('py-2.5', site.isOwn && 'own')}>
                        <div className="flex items-baseline gap-4">
                          {firstPage ? (
                            <a
                              href={firstPage.href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={cn(
                                'shrink-0 font-medium hover:underline underline-offset-[3px]',
                                site.isOwn
                                  ? 'rounded-[3px] bg-[color-mix(in_srgb,var(--you)_24%,transparent)] px-1 text-primary'
                                  : 'text-primary',
                              )}
                            >
                              {site.host}
                            </a>
                          ) : (
                            <span
                              className={cn(
                                'shrink-0 font-medium',
                                site.isOwn
                                  ? 'rounded-[3px] bg-[color-mix(in_srgb,var(--you)_24%,transparent)] px-1 text-primary'
                                  : 'text-primary',
                              )}
                            >
                              {site.host}
                            </span>
                          )}
                          {site.isOwn && (
                            <span className="mine shrink-0 text-copy-14 text-secondary">Your site</span>
                          )}
                          {(site.pages.length > 1 || singlePageTitle) && (
                            <span className="ml-auto min-w-0 truncate text-copy-14 text-secondary">
                              {site.pages.length > 1 ? `${site.pages.length} pages` : singlePageTitle}
                            </span>
                          )}
                        </div>
                        {visiblePages.length > 0 && (
                          <ul className="paths mt-1.5 ml-4 grid gap-1">
                            {visiblePages.map((page) => (
                              <li key={page.uri} className="min-w-0">
                                <a
                                  href={page.href}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title={page.uri}
                                  className="inline-block max-w-full truncate text-copy-14 text-link hover:underline underline-offset-[3px]"
                                >
                                  {page.pathLabel}
                                </a>
                              </li>
                            ))}
                            {remainingCount > 0 && (
                              <li className="text-copy-14 text-secondary">and {remainingCount} more</li>
                            )}
                          </ul>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}

              {unsafeSources.length > 0 && (
                <ul className="mt-2 divide-y divide-(--line-row)">
                  {unsafeSources.map((src) => (
                    <li key={src.uri} className="py-2.5 text-copy-14 [overflow-wrap:anywhere]">
                      {src.title && src.title !== src.uri && (
                        <span className="block font-medium text-primary">{src.title}</span>
                      )}
                      <span className="text-secondary">{src.uri}</span>
                    </li>
                  ))}
                </ul>
              )}

              {mergedSources?.length ? (
                <div className="mt-4 space-y-3">
                  <MergedSources answers={mergedSources} />
                </div>
              ) : null}

              {sourcesNotMeasured && (
                <p className="mt-2 text-copy-15 text-secondary">{CITATION_NOT_MEASURED.sources}</p>
              )}

              {!sourcesNotMeasured && !hasSourceData && (
                <p className="mt-2 text-copy-15 text-secondary">
                  {isUnmeasured && !isMentioned && !isNotMentioned && !isPending
                    ? EVIDENCE_EMPTY_COPY.nothingRecorded
                    : noSourcesCopy}
                </p>
              )}
            </section>
          </>
        )}
      </div>
    </>
  )

  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose() }}>
      <SheetContent
        variant="read"
        defaultWidth={680}
        aria-label="Saved answer"
        aria-describedby={undefined}
        className="sheet px-0 py-0 bg-bg border-l border-(--line-control)"
        onCloseAutoFocus={(event) => {
          if (onClosed) {
            event.preventDefault()
            onClosed()
          }
        }}
      >
        {hasRouter ? (
          <RouterDrawerBridge>
            {({ openEvidence }) => renderHeaderAndBody(openEvidence)}
          </RouterDrawerBridge>
        ) : (
          renderHeaderAndBody()
        )}
      </SheetContent>
    </Sheet>
  )
}
