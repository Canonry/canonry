import { changedModels, formatModelName, openRouterRouteModel } from '@canonry/canonry-contracts'
import { type ReactNode, useEffect, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Search, X } from 'lucide-react'
import { brandKeyFromText, CitationStates, effectiveDomains, MentionStates, MentionTransitions, normalizeProjectDomain, VisibilityStates, type MentionIdentity, type MentionState } from '@canonry/canonry-contracts'

import { findEvidenceForModal } from '../../lib/project-evidence.js'
import { addEvidenceAnswer, type EvidenceSlot } from '../../lib/evidence-slot.js'
import { mentionDisplayStatus, mentionDisplayTransition, type MentionDisplayStatus } from '../../lib/mention-display-status.js'
import { useProjectDashboard } from '../../queries/use-project-dashboard.js'
import { Button } from '../ui/button.js'
import { Drawer } from './Drawer.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { DIFFERENT_SUBJECT_COPY } from '../../lib/mention-identity-copy.js'
import { AnswerMarkdown } from '../shared/AnswerMarkdown.js'
import { MergedSources, SourceLink } from '../shared/SourceLink.js'
import { competitorHighlightTerms, type HighlightTermGroup } from '../../lib/highlight.js'
import { fetchRunDetail, type GroundingSource } from '../../api.js'
import type { CitationInsightVm, DashboardVm, ProjectCommandCenterVm, RunHistoryPoint } from '../../view-models.js'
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

// A single sweep can check the same query in several locations.
function checkKey(run: RunHistoryPoint) {
  return JSON.stringify([run.runId, run.location ?? null])
}

async function fetchAnswer(runId: string, query: string, provider: string, location: string | null) {
  const { snapshots } = await fetchRunDetail(runId)
  let slot: EvidenceSlot | undefined
  for (const answer of snapshots ?? []) {
    if (answer.query === query && answer.provider === provider && (answer.location ?? null) === location) {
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
  const { commandCenter, evidenceLoading, evidenceError, isError, refetch } = useProjectDashboard(projectName, { evidence: true })
  const selected = findEvidenceForModal(commandCenter, dashboard, evidenceId)
  if (selected) {
    // A refresh can reuse a row index for a different answer. Keep the open
    // check across unrelated updates, but never carry it over to a new answer.
    const { project, evidence } = selected
    const lastCheck = evidence.runHistory.at(-1)
    const key = JSON.stringify([project.project.id, evidence.queryId, evidence.query, evidence.provider,
      evidence.location, evidence.sourceSnapshotId ?? evidence.sourceRunId ?? (lastCheck && checkKey(lastCheck))])
    return <EvidenceDetailModal key={key} initialTab={initialTab} {...selected} onClose={onClose} onClosed={onClosed} />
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
  initialTab = 'mentions',
  project,
  onClose,
  onClosed,
}: {
  evidence: CitationInsightVm
  initialTab?: 'mentions' | 'sources'
  project: ProjectCommandCenterVm
  onClose: () => void
  onClosed?: () => void
}) {
  const [showFullAnswer, setShowFullAnswer] = useState(false)
  const [sidebarTab, setSidebarTab] = useState<'mentions' | 'sources'>(initialTab)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [runCache, setRunCache] = useState<Partial<Record<string, EvidenceSlot | null>>>({})
  const [failedKey, setFailedKey] = useState<string | null>(null)

  const projectDomains = effectiveDomains(project.project)
  const myDomains = new Set(projectDomains.map(normalizeProjectDomain))
  const history = evidence.runHistory
  const changes = changedModels(history)
  // The timeline can include newer, unfinished sweeps after the displayed answer.
  const latestRun = evidence.sourceRunId
    ? history.find(run => run.runId === evidence.sourceRunId && (run.location ?? null) === evidence.location)
    : history.at(-1)
  const hasHistory = history.some(run => run !== latestRun)
  const chipLabels = checkChipLabels(history)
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
    setShowFullAnswer(false)
  }

  // A focus refresh can move the check or drop it while its answer is in flight.
  useEffect(() => {
    if (!selectedKey) return
    if (!runId || !cacheKey) {
      setSelectedKey(null)
      setShowFullAnswer(false)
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
    ? JSON.stringify([latestRunId, evidence.query, evidence.provider, latestLocation, currentStatus]) : null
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
    ? loaded : evidence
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
        ? evidence.visibilityChangeLabel : describeMentionChange(latestTransition, resolvedStatus),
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
  const mergedSources = selectedRun ? snapshot?.mergedSources : loadedSlot?.mergedSources ?? evidence.mergedSources
  const hasSourceData = !!mergedSources?.length || display.citedDomains.length > 0
    || display.citedCompetitorDomains.length > 0
    || display.groundingSources.length > 0
    || display.evidenceUrls.length > 0
  // The engine returns no sources, so the Sources tab explains why it is empty.
  const sourcesNotMeasured = !mergedSources?.length && display.citationState === CitationStates['not-measured']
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
              <Dialog.Title title={evidence.query} className="max-h-[20dvh] overflow-y-auto text-heading-20 text-primary [overflow-wrap:anywhere]">{evidence.query}</Dialog.Title>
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
                  const isSelected = run === (selectedRun ?? latestRun)
                  const status = mentionDisplayStatus(run)
                  const transition = run.mentionTransition ?? run.visibilityTransition
                  const dotColor = status === MentionStates.mentioned
                    ? 'bg-positive-400' : status === MentionStates['not-mentioned'] && transition === MentionTransitions.lost
                      ? 'bg-negative-400' : 'bg-mono-600'
                  const label = !evidence.location && run.location ? `${chipLabels[i]} · ${run.location}` : chipLabels[i]!
                  const modelChanged = Boolean(changes[i])
                  return (
                    <button
                      key={checkKey(run)}
                      type="button"
                      className={`evidence-run-dot ${isSelected ? 'evidence-run-dot--selected' : ''}`}
                      onClick={() => selectCheck(run)}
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
              {selectedRun && (
                <p className="text-copy-13 text-secondary mt-1">
                  Viewing the check from {formatSweepInstant(selectedRun.createdAt)} · <span className="capitalize">{mentionStatusLabel(mentionDisplayStatus(selectedRun))}</span>
                  <button type="button" className="text-secondary hover:text-strong ml-2" onClick={() => selectCheck()}>{'\u2190'} Back to latest</button>
                </p>
              )}
              {!isViewingHistory && (evidence.modelTransitions?.length ?? 0) > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {evidence.modelTransitions!.map((transition) => (
                    <span
                      key={JSON.stringify([transition.runId, transition.location ?? null])}
                      className="inline-flex items-center rounded-full border border-caution-400/30 bg-caution-400/10 px-2 py-1 text-label-12 text-caution-100"
                    >
                      {`${transition.fromModel} -> ${transition.toModel} on ${formatSweepDay(transition.createdAt)}`}
                      {!evidence.location && transition.location ? ` · ${transition.location}` : null}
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
                  {!display.answerSnippet && (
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
                <div className={`evidence-modal-sidebar min-w-0 ${initialTab === 'sources' ? 'max-md:order-first' : ''}`}>
                  {/* Tabbed sidebar navigation */}
                  {(hasMentionData || hasSourceData) && (
                    <div className="sidebar-tabs">
                      <button
                        className={`sidebar-tab ${sidebarTab === 'mentions' ? 'sidebar-tab--active' : ''}`}
                        aria-pressed={sidebarTab === 'mentions'}
                        onClick={() => setSidebarTab('mentions')}
                        type="button"
                        title="Whether the answer text names your brand or domain, and any company names found in it."
                      >
                        Mentions
                      </button>
                      <button
                        className={`sidebar-tab ${sidebarTab === 'sources' ? 'sidebar-tab--active' : ''}`}
                        aria-pressed={sidebarTab === 'sources'}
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
                          <span className="mention-status-icon" aria-hidden="true">{isPending ? '…' : isMentioned ? '✓' : '○'}</span>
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
                      {(display.citationState === CitationStates.cited || display.citationState === 'emerging') && (
                        <p className="text-label-14-strong text-positive">Your domain was cited in the source links.</p>
                      )}
                      {(display.citationState === CitationStates['not-cited'] || display.citationState === 'lost') && (
                        <p className="text-label-14-strong text-heading">Your domain was not cited in the source links.</p>
                      )}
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

                      <MergedSources answers={mergedSources} />
                      {sourcesNotMeasured && (
                        <p className="text-copy-14 text-secondary">{CITATION_NOT_MEASURED.sources}</p>
                      )}

                      {!sourcesNotMeasured && !mergedSources?.length && display.citedDomains.length === 0 && display.groundingSources.length === 0 && display.evidenceUrls.length === 0 && (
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
