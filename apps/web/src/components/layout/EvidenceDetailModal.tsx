import { formatModelName, openRouterRouteModel } from '@canonry/canonry-contracts'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Search, X } from 'lucide-react'
import { brandKeyFromText, CitationStates, effectiveDomains, MentionStates, MentionTransitions, normalizeProjectDomain, VisibilityStates, type MentionIdentity, type MentionState } from '@canonry/canonry-contracts'

import { findEvidenceForModal } from '../../lib/project-evidence.js'
import { useProjectDashboard } from '../../queries/use-project-dashboard.js'
import { Button } from '../ui/button.js'
import { Drawer } from './Drawer.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { DIFFERENT_SUBJECT_COPY } from '../../lib/mention-identity-copy.js'
import { AnswerMarkdown } from '../shared/AnswerMarkdown.js'
import { SourceLink } from '../shared/SourceLink.js'
import { competitorHighlightTerms, type HighlightTermGroup } from '../../lib/highlight.js'
import { fetchRunDetail, type GroundingSource } from '../../api.js'
import type { CitationInsightVm, DashboardVm, ProjectCommandCenterVm } from '../../view-models.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { CITATION_NOT_MEASURED } from '../../lib/citation-not-measured-copy.js'
import { formatSweepDay, formatSweepInstant } from '../../lib/format-helpers.js'

/** Shape of snapshot data used for display — works for both current evidence and fetched historical snapshots. */
export interface EvidenceDisplayData {
  citationState: string
  answerMentioned?: boolean
  mentionState?: MentionState | 'pending'
  visibilityState?: string
  visibilityTransition?: string
  provider: string
  model: string | null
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

type MentionDisplayStatus = MentionState | 'pending' | 'unmeasured'

/** Presentation of the recorded mention signal; source-link evidence is independent. */
function mentionDisplayStatus(value: Pick<EvidenceDisplayData, 'answerMentioned' | 'mentionState' | 'visibilityState'>): MentionDisplayStatus {
  if (value.answerMentioned != null) return value.answerMentioned ? MentionStates.mentioned : MentionStates['not-mentioned']
  if (value.mentionState) return value.mentionState
  if (value.visibilityState === VisibilityStates.visible) return MentionStates.mentioned
  if (value.visibilityState === VisibilityStates['not-visible']) return MentionStates['not-mentioned']
  return value.visibilityState === 'pending' ? 'pending' : 'unmeasured'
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
      if (mentionState === MentionStates.mentioned || mentionState === VisibilityStates.visible) return 'Mentioned in the latest check'
      if (mentionState === 'pending') return 'Awaiting first check'
      if (mentionState === MentionStates['not-mentioned'] || mentionState === VisibilityStates['not-visible']) return 'Not mentioned in the latest check'
      return 'Mention not measured'
  }
}

/** The modal's empty states, exported so tests assert the shipped strings. */
export const EVIDENCE_EMPTY_COPY = {
  sourcesPending: 'Sources appear after the first check.',
  noSources: 'This answer has no sources.',
  sourcesNotRecorded: 'No sources recorded for this check.',
  nothingRecorded: 'No mention assessment or sources recorded for this check.',
} as const

/**
 * Each check's chip names its day ("Nov 7", with the year outside the current
 * one). Checks that share a day add their time ("Nov 7, 3:04 PM"), so no two
 * chips read alike.
 */
function checkChipLabels(runs: readonly { createdAt: string }[]): string[] {
  const days = runs.map(run => formatSweepDay(run.createdAt))
  return runs.map((run, index) => days.filter(day => day === days[index]).length > 1
    ? formatSweepInstant(run.createdAt)
    : days[index]!)
}

/** Subscribe to project history only while the shell is showing an answer. */
export function EvidenceDrawer({ projectName, dashboard, evidenceId, loading, onClose, onClosed }: {
  projectName: string | null
  dashboard: DashboardVm | null
  evidenceId: string
  loading: ReactNode
  onClose: () => void
  onClosed: () => void
}) {
  const { commandCenter, evidenceLoading, evidenceError, isError, refetch } = useProjectDashboard(projectName, { evidence: true })
  const selected = findEvidenceForModal(commandCenter, dashboard, evidenceId)
  if (selected) {
    // A refresh can reuse a row index for a different answer. Keep the open
    // check across unrelated updates, but never carry it over to a new answer.
    const { project, evidence } = selected
    const key = JSON.stringify([project.project.id, evidence.queryId, evidence.query, evidence.provider,
      evidence.location, evidence.sourceSnapshotId ?? evidence.sourceRunId ?? evidence.runHistory.at(-1)?.runId])
    return <EvidenceDetailModal key={key} {...selected} onClose={onClose} onClosed={onClosed} />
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
  project,
  onClose,
  onClosed,
}: {
  evidence: CitationInsightVm
  project: ProjectCommandCenterVm
  onClose: () => void
  onClosed?: () => void
}) {
  const [showFullAnswer, setShowFullAnswer] = useState(false)
  const [sidebarTab, setSidebarTab] = useState<'mentions' | 'sources'>('mentions')
  const [selectedRunIdx, setSelectedRunIdx] = useState(-1) // -1 = latest (current)
  const [historicalSnapshot, setHistoricalSnapshot] = useState<EvidenceDisplayData | null>(null)
  const [loadingHistory, setLoadingHistory] = useState(false)
  // Cache fetched run details so re-clicking a dot is instant
  const [runCache, setRunCache] = useState<Record<string, EvidenceDisplayData>>({})

  const projectDomains = effectiveDomains(project.project)
  const myDomains = new Set(projectDomains.map(normalizeProjectDomain))
  const history = evidence.runHistory
  const hasHistory = history.length > 1
  const chipLabels = checkChipLabels(history)

  // Auto-fetch answer text when the initial evidence has none (e.g. latest run
  // was a single-provider run that didn't include this provider).
  const [autoFetchedDisplay, setAutoFetchedDisplay] = useState<EvidenceDisplayData | null>(null)
  const autoFetchedRef = useRef(false)
  useEffect(() => {
    if (autoFetchedRef.current) return
    if (evidence.answerSnippet && (evidence.visibilityState != null || evidence.answerMentioned != null)) return
    // Find the most recent history entry for this provider that might have data
    const latestHistoryRun = history.at(-1)
    if (!latestHistoryRun) return
    autoFetchedRef.current = true
    fetchRunDetail(latestHistoryRun.runId).then(runDetail => {
      const snap = runDetail.snapshots?.find(
        s => s.query === evidence.query && s.provider === evidence.provider,
      )
      if (snap) {
        setAutoFetchedDisplay({
          citationState: snap.citationState,
          answerMentioned: snap.answerMentioned,
          mentionState: snap.mentionState,
          visibilityState: snap.visibilityState,
          visibilityTransition: latestHistoryRun.visibilityTransition,
          provider: snap.provider,
          model: snap.model ?? evidence.model,
          answerSnippet: snap.answerText ?? evidence.answerSnippet,
          citedDomains: snap.citedDomains ?? evidence.citedDomains,
          ...evidenceCompetitorSignals(snap, evidence),
          recommendedCompetitors: snap.recommendedCompetitors ?? evidence.recommendedCompetitors ?? [],
          matchedTerms: snap.matchedTerms ?? evidence.matchedTerms ?? [],
          mentionIdentity: snap.mentionIdentity ?? null,
          groundingSources: snap.groundingSources ?? evidence.groundingSources,
          searchQueries: snap.searchQueries,
          evidenceUrls: snap.citedUrls ?? [],
          changeLabel: evidence.visibilityChangeLabel ?? evidence.changeLabel,
          summary: evidence.summary,
        })
      }
    }).catch(() => { /* ignore */ })
  }, [evidence, history])

  // Current display data — from historical snapshot when viewing past runs, otherwise from latest evidence
  const isViewingHistory = selectedRunIdx >= 0 && historicalSnapshot !== null
  const display: EvidenceDisplayData = isViewingHistory ? historicalSnapshot
    : autoFetchedDisplay ? autoFetchedDisplay
    : {
      citationState: evidence.citationState,
      answerMentioned: evidence.answerMentioned,
      visibilityState: evidence.visibilityState,
      visibilityTransition: history.at(-1)?.visibilityTransition,
      provider: evidence.provider,
      model: evidence.model,
      answerSnippet: evidence.answerSnippet,
      citedDomains: evidence.citedDomains,
      ...evidenceCompetitorSignals(evidence),
      recommendedCompetitors: evidence.recommendedCompetitors ?? [],
      matchedTerms: evidence.matchedTerms ?? [],
      mentionIdentity: evidence.mentionIdentity ?? null,
      groundingSources: evidence.groundingSources,
      searchQueries: evidence.searchQueries ?? [],
      evidenceUrls: evidence.evidenceUrls,
      changeLabel: evidence.visibilityChangeLabel ?? evidence.changeLabel,
      summary: evidence.summary,
    }

  const mentionStatus = mentionDisplayStatus(display)
  const isPending = mentionStatus === 'pending'
  const isMentioned = mentionStatus === MentionStates.mentioned
  const isNotMentioned = mentionStatus === MentionStates['not-mentioned']
  const isUnmeasured = mentionStatus === 'unmeasured'
  const hasMentionData = !isUnmeasured
    || display.mentionedCompetitorDomains.length > 0
    || display.recommendedCompetitors.length > 0
  const hasSourceData = display.citedDomains.length > 0
    || display.citedCompetitorDomains.length > 0
    || display.groundingSources.length > 0
    || display.evidenceUrls.length > 0
  // The engine returns no sources, so the Sources tab explains why it is empty.
  const sourcesNotMeasured = display.citationState === CitationStates['not-measured']
    && display.citedDomains.length === 0 && display.groundingSources.length === 0 && display.evidenceUrls.length === 0
  // A recorded answer without links has no sources; with no answer recorded,
  // nothing says whether it would have had any.
  const noSourcesCopy = isPending
    ? EVIDENCE_EMPTY_COPY.sourcesPending
    : display.answerSnippet ? EVIDENCE_EMPTY_COPY.noSources : EVIDENCE_EMPTY_COPY.sourcesNotRecorded

  // Terms to highlight in the AI answer
  const projectDisplayName = project.project.displayName || project.project.name
  const brandTerms = [
    ...projectDomains.map(normalizeProjectDomain),
    projectDisplayName,
    projectDisplayName.split(' ').slice(0, 2).join(' '),
    // Include matchedTerms so token-based matches are highlighted in the answer body
    ...display.matchedTerms,
  ].filter(t => t.trim().length > 2)

  // Competitor highlight terms: the server-matched names and hosts (curated
  // aliases included) plus recommended competitor names.
  const competitorTerms = competitorHighlightTerms(display)

  const highlightTermGroups: HighlightTermGroup[] = [
    { terms: brandTerms, className: 'answer-highlight-brand' },
    ...(competitorTerms.length > 0
      ? [{ terms: competitorTerms, className: 'answer-highlight-competitor' }]
      : []),
  ]

  // CSS variant key. The legacy values 'cited' / 'not-cited' were misleading
  // because the hero card represents the mention signal (brand in the answer
  // text), not the citation signal. Renamed to match the data source.
  const stateKey: 'mentioned' | 'not-mentioned' | 'lost' | 'pending' =
    isPending || isUnmeasured ? 'pending' :
    isNotMentioned && display.visibilityTransition === MentionTransitions.lost ? 'lost' :
    isMentioned ? 'mentioned' : 'not-mentioned'

  // Guard against out-of-order async completions when clicking dots quickly
  const activeRequestRef = useRef(0)

  // Fetch historical run data when a dot is clicked
  const selectHistoricalRun = useCallback(async (idx: number) => {
    const requestId = ++activeRequestRef.current

    if (idx === -1 || idx === history.length - 1) {
      setSelectedRunIdx(-1)
      setHistoricalSnapshot(null)
      setShowFullAnswer(false)
      return
    }
    setSelectedRunIdx(idx)
    setShowFullAnswer(false)

    const run = history[idx]
    // Check cache first
    const cacheKey = `${run.runId}::${evidence.query}::${evidence.provider}`
    if (runCache[cacheKey]) {
      setHistoricalSnapshot(runCache[cacheKey])
      return
    }

    setLoadingHistory(true)
    try {
      const runDetail = await fetchRunDetail(run.runId)
      // Discard result if a newer request was fired while we were fetching
      if (requestId !== activeRequestRef.current) return

      // Find the snapshot matching this query + provider
      const snap = runDetail.snapshots?.find(
        s => s.query === evidence.query && s.provider === evidence.provider,
      ) ?? runDetail.snapshots?.find(
        s => s.query === evidence.query,
      )

      const data: EvidenceDisplayData = snap ? {
        citationState: snap.citationState,
        answerMentioned: snap.answerMentioned,
        mentionState: snap.mentionState,
        visibilityState: snap.visibilityState,
        visibilityTransition: run.visibilityTransition,
        provider: snap.provider,
        model: snap.model ?? null,
        answerSnippet: snap.answerText ?? '',
        citedDomains: snap.citedDomains,
        ...evidenceCompetitorSignals(snap),
        recommendedCompetitors: snap.recommendedCompetitors ?? [],
        matchedTerms: snap.matchedTerms ?? [],
        mentionIdentity: snap.mentionIdentity ?? null,
        groundingSources: snap.groundingSources,
        searchQueries: snap.searchQueries,
        evidenceUrls: snap.citedUrls ?? [],
        changeLabel: describeMentionChange(run.mentionTransition ?? run.visibilityTransition, mentionDisplayStatus(snap)),
        summary: '',
      } : {
        citationState: run.citationState,
        answerMentioned: run.answerMentioned,
        mentionState: run.mentionState,
        visibilityState: run.visibilityState,
        visibilityTransition: run.visibilityTransition,
        provider: evidence.provider,
        model: run.model ?? null,
        answerSnippet: '',
        citedDomains: [],
        citedCompetitorDomains: [],
        mentionedCompetitorDomains: [],
        recommendedCompetitors: [],
        matchedTerms: [],
        groundingSources: [],
        searchQueries: [],
        evidenceUrls: [],
        changeLabel: describeMentionChange(run.mentionTransition ?? run.visibilityTransition, mentionDisplayStatus(run)),
        summary: 'This check saved no answer for this query.',
      }

      setRunCache(prev => ({ ...prev, [cacheKey]: data }))
      setHistoricalSnapshot(data)
    } catch {
      if (requestId !== activeRequestRef.current) return
      setHistoricalSnapshot({
        citationState: run.citationState,
        answerMentioned: run.answerMentioned,
        mentionState: run.mentionState,
        visibilityState: run.visibilityState,
        visibilityTransition: run.visibilityTransition,
        provider: evidence.provider,
        model: run.model ?? null,
        answerSnippet: '',
        citedDomains: [],
        citedCompetitorDomains: [],
        mentionedCompetitorDomains: [],
        recommendedCompetitors: [],
        matchedTerms: [],
        groundingSources: [],
        searchQueries: [],
        evidenceUrls: [],
        changeLabel: describeMentionChange(run.mentionTransition ?? run.visibilityTransition, mentionDisplayStatus(run)),
        summary: 'Could not load this check.',
      })
    } finally {
      if (requestId === activeRequestRef.current) {
        setLoadingHistory(false)
      }
    }
  }, [history, evidence.query, evidence.provider, runCache])

  // Hero copy
  const showModelInHeadline = isViewingHistory || evidence.historyScope !== 'provider'
  const providerIdentity = showModelInHeadline && display.model && display.model !== openRouterRouteModel(display.provider)
    ? `${providerDisplayName(display.provider)} (${openRouterRouteModel(display.provider) ? formatModelName(display.model) : display.model})`
    : providerDisplayName(display.provider)
  const providerMeta = isUnmeasured ? providerIdentity : `${providerIdentity} \u00b7 ${display.changeLabel.toLowerCase()}`
  const providerMetaNote = !isViewingHistory && evidence.historyScope === 'provider'
    ? [
        evidence.model && evidence.model !== openRouterRouteModel(evidence.provider) ? `Current model: ${openRouterRouteModel(evidence.provider) ? formatModelName(evidence.model) : evidence.model}` : null,
        evidence.modelsSeen && evidence.modelsSeen.length > 1 ? `History spans ${evidence.modelsSeen.length} models` : null,
      ].filter(Boolean).join(' \u00b7 ')
    : ''
  const heroCopy = (() => {
    if (isMentioned) {
      return {
        label: 'Mentioned in answer',
        title: 'Your brand or domain is mentioned in this answer',
        meta: providerMeta,
      }
    }
    if (isNotMentioned && display.mentionIdentity === 'wrong-subject') {
      return {
        label: DIFFERENT_SUBJECT_COPY.label,
        title: DIFFERENT_SUBJECT_COPY.project,
        meta: providerMeta,
      }
    }
    if (isNotMentioned && display.visibilityTransition === MentionTransitions.lost) {
      return {
        label: 'Mention lost',
        title: 'Your brand no longer appears in this answer',
        meta: providerMeta,
      }
    }
    if (isPending) {
      return {
        label: 'Pending',
        title: 'Awaiting first check',
        meta: 'No provider data yet',
      }
    }
    if (isUnmeasured) return {
      label: 'Mention not measured',
      title: 'This answer has no recorded mention assessment',
      meta: providerMeta,
    }
    return {
      label: 'Not mentioned in answer',
      title: 'Your brand or domain was not mentioned in this answer',
      meta: providerMeta,
    }
  })()


  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-overlay-scrim/80 backdrop-blur-sm" />
        <Dialog.Content
          className="evidence-modal"
          aria-describedby={undefined}
          onCloseAutoFocus={event => { if (onClosed) { event.preventDefault(); onClosed() } }}
        >
          {/* ── Header ── */}
          <div className="evidence-modal-header">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-heading-20 text-primary truncate">{evidence.query}</Dialog.Title>
            </div>
            <Dialog.Close className="inline-flex size-8 items-center justify-center rounded-md text-muted transition hover:bg-mono-800 hover:text-heading focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 shrink-0">
              <X className="size-4" />
              <span className="sr-only">Close</span>
            </Dialog.Close>
          </div>

          {/* ── Run history timeline ── */}
          {hasHistory && (
            <div className="evidence-modal-timeline">
              <p className="drawer-section-label mb-1.5">Check history</p>
              <div className="flex items-center gap-1 overflow-x-auto pb-1">
                {history.map((run, i) => {
                  const isSelected = (selectedRunIdx === -1 && i === history.length - 1) || selectedRunIdx === i
                  const status = mentionDisplayStatus(run)
                  const transition = run.mentionTransition ?? run.visibilityTransition
                  const dotColor = status === MentionStates.mentioned
                    ? 'bg-positive-400' : status === MentionStates['not-mentioned'] && transition === MentionTransitions.lost
                      ? 'bg-negative-400' : 'bg-mono-600'
                  const label = chipLabels[i]!
                  const modelChanged = Boolean(run.model && i > 0 && history[i - 1]?.model && history[i - 1]!.model !== run.model)
                  return (
                    <button
                      key={i}
                      type="button"
                      className={`evidence-run-dot ${isSelected ? 'evidence-run-dot--selected' : ''}`}
                      onClick={() => { void selectHistoricalRun(i === history.length - 1 ? -1 : i) }}
                      aria-label={[
                        `Check ${label}: ${mentionStatusLabel(status)}`,
                        run.model ? `model ${run.model.includes('/') ? formatModelName(run.model) : run.model}` : null,
                        modelChanged ? 'model changed' : null,
                      ].filter(Boolean).join(', ')}
                      aria-pressed={isSelected}
                    >
                      <span
                        className={`size-2 rounded-full ${dotColor} ${modelChanged ? 'ring-1 ring-caution-300/80 ring-offset-2 ring-offset-bg' : ''}`}
                        aria-hidden="true"
                      />
                      <span className="text-label-12 text-muted">{label}</span>
                    </button>
                  )
                })}
              </div>
              {selectedRunIdx >= 0 && selectedRunIdx < history.length && (
                <p className="text-copy-13 text-secondary mt-1">
                  Viewing the check from {formatSweepInstant(history[selectedRunIdx].createdAt)} · <span className="capitalize">{mentionStatusLabel(mentionDisplayStatus(history[selectedRunIdx]))}</span>
                  <button type="button" className="text-secondary hover:text-strong ml-2" onClick={() => { void selectHistoricalRun(-1) }}>{'\u2190'} Back to latest</button>
                </p>
              )}
              {!isViewingHistory && (evidence.modelTransitions?.length ?? 0) > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {evidence.modelTransitions!.map((transition) => (
                    <span
                      key={`${transition.runId}:${transition.toModel ?? 'unknown'}`}
                      className="inline-flex items-center rounded-full border border-caution-400/30 bg-caution-400/10 px-2 py-1 text-label-12 text-caution-100"
                    >
                      {`${transition.fromModel ?? 'unknown'} -> ${transition.toModel ?? 'unknown'} on ${new Date(transition.createdAt).toLocaleDateString()}`}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ── Two-column body ── */}
          <div className="evidence-modal-body">
            {loadingHistory && (
              <div className="md:col-span-2 flex items-center justify-center py-12 text-muted text-label-14">
                Loading this check{'\u2026'}
              </div>
            )}

            {!loadingHistory && (
              <>
                {/* Left: status + AI answer */}
                <div className="evidence-modal-main">
                  {/* Position hero */}
                  <div className={`evidence-position-hero evidence-position-hero--${stateKey}`}>
                    <p className={`evidence-position-label evidence-position-label--${stateKey}`}>
                      {heroCopy.label}
                    </p>
                    <p className={`evidence-position-title evidence-position-title--${stateKey}`}>
                      {heroCopy.title}
                    </p>
                    <p className="evidence-position-meta">{heroCopy.meta}</p>
                    {providerMetaNote && (
                      <p className="mt-1 text-copy-13 text-muted">{providerMetaNote}</p>
                    )}
                  </div>

                  {/* AI answer */}
                  {display.answerSnippet && (
                    <div>
                      <p className="drawer-section-label">What the AI said</p>
                      <div className={`answer-snippet-block ${showFullAnswer ? 'evidence-answer-expanded' : 'evidence-answer-collapsed'}`}>
                        <AnswerMarkdown highlightGroups={highlightTermGroups} copyable>{display.answerSnippet}</AnswerMarkdown>
                      </div>
                      {display.answerSnippet.length > 280 && (
                        <button
                          type="button"
                          className="mt-1.5 text-button-14 text-muted hover:text-neutral transition-colors"
                          onClick={() => setShowFullAnswer(!showFullAnswer)}
                        >
                          {showFullAnswer ? '\u2191 Collapse' : '\u2193 Show full answer'}
                        </button>
                      )}
                    </div>
                  )}

                  {/* A past check without its answer says why: not saved, or not
                      loaded. The latest answer's summary is never shown: it
                      only restates the status above. */}
                  {!display.answerSnippet && !loadingHistory && (
                    <div className="material-base px-4 py-8 text-center text-secondary text-label-14">
                      {isViewingHistory && display.summary ? display.summary : 'No answer text recorded for this check'}
                    </div>
                  )}

                  {/* Web searches the model ran while researching the prompt */}
                  {display.searchQueries.length > 0 && (
                    <div>
                      <div className="drawer-section-label flex items-center">
                        <span>Web searches the model ran</span>
                        <InfoTooltip text="The search queries this AI model issued while researching your prompt. They reveal how the model reformulated your query: the phrasings worth optimizing your content for. Distinct from grounding sources (what it found) and citations (what it linked)." />
                      </div>
                      <ul className="grid gap-1">
                        {display.searchQueries.map((q, i) => (
                          <li key={`${i}-${q}`} className="flex items-start gap-2 text-label-14 text-neutral">
                            <Search className="size-3.5 mt-0.5 shrink-0 text-faint" aria-hidden="true" />
                            <span className="break-words">{q}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Action items — only for latest run */}
                  {!isViewingHistory && !isUnmeasured && evidence.relatedTechnicalSignals.length > 0 && (
                    <div>
                      <p className="drawer-section-label">
                        {isMentioned ? 'Why you\'re mentioned' : 'What to fix'}
                      </p>
                      <div className="action-items-list">
                        {evidence.relatedTechnicalSignals.map((signal, i) => (
                          <div key={i} className="action-item">
                            <svg
                              className={`action-item-icon ${isMentioned ? 'text-positive-400' : 'text-caution-400'}`}
                              viewBox="0 0 16 16" fill="none" aria-hidden="true"
                            >
                              {isMentioned
                                ? <path d="M3 8l3.5 3.5L13 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                                : (
                                  <>
                                    <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.5" />
                                    <path d="M8 5v3.5M8 10.5v0" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                                  </>
                                )
                              }
                            </svg>
                            <span className="action-item-text">{signal}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Right: leaderboard + sources */}
                <div className="evidence-modal-sidebar">
                  {/* Tabbed sidebar navigation */}
                  {(hasMentionData || hasSourceData) && (
                    <div className="sidebar-tabs">
                      <button
                        className={`sidebar-tab ${sidebarTab === 'mentions' ? 'sidebar-tab--active' : ''}`}
                        onClick={() => setSidebarTab('mentions')}
                        type="button"
                        title="Whether the answer text names your brand or domain, and any company names found in it."
                      >
                        Mentions
                      </button>
                      <button
                        className={`sidebar-tab ${sidebarTab === 'sources' ? 'sidebar-tab--active' : ''}`}
                        onClick={() => setSidebarTab('sources')}
                        type="button"
                        title="Links the model used to build the answer. Your domain in these links is what counts as cited."
                      >
                        Sources
                      </button>
                    </div>
                  )}

                  {sidebarTab === 'mentions' && (
                    <>
                      <div>
                        <div className="drawer-section-label flex items-center">
                          <span>Mention in answer</span>
                          <InfoTooltip text="Canonry scans the AI answer for your owned domains and project name. This is independent from grounding or citation sources." />
                        </div>
                        <div className={`mention-status mention-status--${isMentioned ? 'mentioned' : 'not-mentioned'}`}>
                          <span className="mention-status-icon">{isPending ? '…' : isMentioned ? '✓' : '—'}</span>
                          <span className="mention-status-label">
                            {mentionStatusLabel(mentionStatus)}
                          </span>
                        </div>
                        {isNotMentioned && display.mentionIdentity === 'wrong-subject' && (
                          <div className="mt-1.5 flex items-center gap-1 text-label-12 text-muted">
                            <span>{DIFFERENT_SUBJECT_COPY.label}</span>
                            <InfoTooltip text={DIFFERENT_SUBJECT_COPY.project} />
                          </div>
                        )}

                        {/* Matched terms chips */}
                        {display.matchedTerms.length > 0 && (
                          <div className="mt-2">
                            <p className="text-label-12 normal-case text-muted mb-1.5">Matched in answer</p>
                            <div className="flex flex-wrap gap-1.5">
                              {display.matchedTerms.map(term => (
                                <span key={term} className="mention-chip mention-chip--brand">{term}</span>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* When not visible, show what was searched for */}
                        {isNotMentioned && display.matchedTerms.length === 0 && (
                          <div className="mt-2">
                            <p className="text-label-12 normal-case text-muted mb-1.5">Searched for</p>
                            <div className="flex flex-wrap gap-1.5">
                              {brandTerms.map(term => (
                                <span key={term} className="mention-chip mention-chip--muted">{term}</span>
                              ))}
                            </div>
                            <p className="text-copy-13 text-secondary mt-1.5">None of these appear in the answer text.</p>
                          </div>
                        )}
                      </div>

                      {(display.recommendedCompetitors.length > 0 || display.mentionedCompetitorDomains.length > 0) && (
                        <div>
                          <div className="drawer-section-label flex items-center">
                            <span>Competitors in answer</span>
                            <InfoTooltip text="Competitors detected in the answer text. Includes tracked competitor brands and names extracted by Canonry; source-link competitors stay in the Sources tab." />
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {(() => {
                              const domainChips = display.mentionedCompetitorDomains.map(d => d.replace(/^www\./, ''))
                              const domainKeys = new Set(domainChips.map(d => brandKeyFromText(d.replace(/\.[^.]+$/, ''))))
                              const filteredNames = display.recommendedCompetitors.filter(
                                name => !domainKeys.has(brandKeyFromText(name))
                              )
                              return [...filteredNames, ...domainChips].map(name => (
                                <span key={name} className="mention-chip mention-chip--competitor">{name}</span>
                              ))
                            })()}
                          </div>
                        </div>
                      )}

                    </>
                  )}

                  {sidebarTab === 'sources' && (
                    <>
                      {display.citedDomains.length > 0 && (
                        <div>
                          <div className="drawer-section-label flex items-center">
                            <span>Domains from source links</span>
                            <InfoTooltip text="These domains were extracted from grounding or citation URLs. They are supporting-source metadata, not proof that the answer text mentioned them." />
                          </div>
                          <div className="citation-leaderboard">
                            {display.citedDomains.map((domain, i) => {
                              const norm = domain.toLowerCase().replace(/^www\./, '')
                              const isYou = myDomains.has(norm)
                              const isCompetitor = !isYou && display.citedCompetitorDomains.some(
                                c => c.toLowerCase().replace(/^www\./, '') === norm,
                              )
                              const variant = isYou ? 'you' : isCompetitor ? 'competitor' : 'other'
                              return (
                                <div key={domain} className={`citation-leaderboard-item citation-leaderboard-item--${variant}`}>
                                  <span className="citation-leaderboard-rank">#{i + 1}</span>
                                  <span className="citation-leaderboard-domain">{domain}</span>
                                  {isYou && <span className="citation-leaderboard-tag">You</span>}
                                  {isCompetitor && <span className="citation-leaderboard-tag">Competitor</span>}
                                </div>
                              )
                            })}
                          </div>
                        </div>
                      )}

                      {display.groundingSources.length > 0 && (
                        <div>
                          <div className="drawer-section-label flex items-center">
                            <span>Grounding source links ({display.groundingSources.length})</span>
                            <InfoTooltip text="Links the model used as grounding or supporting context while producing the answer. They are separate from mentions in the answer text." />
                          </div>
                          <ul className="grid min-w-0 gap-3">
                            {display.groundingSources.map((src, i) => (
                              <li key={i} className="min-w-0">
                                <SourceLink url={src.uri} title={src.title} />
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {display.evidenceUrls.length > 0 && (
                        <div>
                          <p className="drawer-section-label">Evidence URLs</p>
                          <ul className="grid min-w-0 gap-3">
                            {display.evidenceUrls.map((url) => (
                              <li key={url} className="min-w-0"><SourceLink url={url} /></li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {sourcesNotMeasured && (
                        <p className="text-copy-14 text-secondary">{CITATION_NOT_MEASURED.sources}</p>
                      )}

                      {!sourcesNotMeasured && display.citedDomains.length === 0 && display.groundingSources.length === 0 && display.evidenceUrls.length === 0 && (
                        <p className="flex items-center justify-center h-24 text-center text-copy-14 text-secondary">
                          {noSourcesCopy}
                        </p>
                      )}
                    </>
                  )}

                  {/* No data state */}
                  {!hasMentionData && !hasSourceData && (
                    <p className="flex items-center justify-center h-24 text-center text-copy-14 text-secondary">
                      {EVIDENCE_EMPTY_COPY.nothingRecorded}
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
