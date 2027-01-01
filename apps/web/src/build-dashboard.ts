import type { ProjectDto, InsightDto, MentionShareBreakdownDto, ProjectOverviewDto, ProjectOverviewSummaryDto, QueryClassifier, RunErrorDto, RunKind } from '@canonry/canonry-contracts'
import { changedModels, ProviderKinds, RunKinds, RunStatuses, RunTriggers, CitationStates, MentionStates, VisibilityStates, formatRunErrorOneLine, isWhatChangedActiveRun, overviewActivityRuns, portfolioWhatChangedItems } from '@canonry/canonry-contracts'
import type {
  ApiCompetitor,
  ApiBingCoverageSummary,
  ApiQuery,
  ApiProject,
  ApiGscCoverageSummary,
  ApiRun,
  ApiRunDetail,
  ApiSettings,
  ApiSnapshot,
  ApiTimelineEntry,
  ApiTimelineRunEntry,
} from './api.js'
import type {
  CitationInsightVm,
  CitationState,
  EvidenceHistoryScope,
  ModelTransitionVm,
  CompetitorVm,
  DashboardVm,
  PendingReason,
  PortfolioProjectVm,
  ProjectCommandCenterVm,
  RunHistoryPoint,
  RunListItemVm,
  ScoreSummaryVm,
  SettingsVm,
} from './view-models.js'
import { mapInsightDtosToVms } from './mappers/insight-mapper.js'
import { keyLabelOf } from './lib/setup-engines.js'
import { addEvidenceAnswer, consensusModel, type EvidenceSlot } from './lib/evidence-slot.js'
import { mentionDisplayStatus, mentionDisplayTransition } from './lib/mention-display-status.js'
import { formatSweepInstant } from './lib/format-helpers.js'
import { SWEEP_WORKFLOW } from './lib/provider-routes.js'
import { visibilityChecks } from './lib/visibility-checks.js'

function toProjectDto(p: ApiProject): ProjectDto {
  return {
    id: p.id,
    name: p.name,
    displayName: p.displayName,
    canonicalDomain: p.canonicalDomain,
    ownedDomains: p.ownedDomains ?? [],
    ownedUrlPrefixes: p.ownedUrlPrefixes ?? [],
    aliases: p.aliases ?? [],
    qualifiedAliases: p.qualifiedAliases,
    country: p.country,
    language: p.language,
    tags: p.tags,
    labels: p.labels,
    providers: p.providers ?? [],
    providerModels: p.providerModels ?? {},
    providerDispatchModes: p.providerDispatchModes ?? {},
    measurement: p.measurement,
    locations: p.locations ?? [],
    defaultLocation: p.defaultLocation ?? null,
    autoExtractBacklinks: p.autoExtractBacklinks ?? false,
    // Null is the full site, as the server's own project formatter reads an unset budget.
    siteAuditMaxPages: p.siteAuditMaxPages ?? null,
    // Empty is the main domain only, also what a server that predates the list means.
    siteAuditDomains: p.siteAuditDomains ?? [],
    configSource: p.configSource as ProjectDto['configSource'],
    configRevision: p.configRevision,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  }
}

function unit(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`
}

/** A run's length in words ("2 minutes 28 seconds"), whole seconds rounded down. */
function formatDuration({ status, startedAt, finishedAt }: ApiRun): string {
  if (status === RunStatuses.queued) return 'Waiting'
  if (status === RunStatuses.running) return 'Running'
  if (!startedAt || !finishedAt) return 'Unavailable'
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime()
  if (!Number.isFinite(ms) || ms < 0) return 'Unavailable'
  if (ms < 1000) return 'under 1 second'
  const seconds = Math.floor(ms / 1000)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const secs = seconds % 60
  // Seconds stop mattering once a run takes hours.
  if (hours > 0) return minutes > 0 ? `${unit(hours, 'hour')} ${unit(minutes, 'minute')}` : unit(hours, 'hour')
  if (minutes > 0) return secs > 0 ? `${unit(minutes, 'minute')} ${unit(secs, 'second')}` : unit(minutes, 'minute')
  return unit(secs, 'second')
}

function kindLabel(kind: RunKind): string {
  switch (kind) {
    case RunKinds['answer-visibility']: return 'AI Visibility check'
    case RunKinds['gsc-sync']: return 'GSC sync'
    case RunKinds['inspect-sitemap']: return 'Sitemap inspection'
    case RunKinds['ga-sync']: return 'GA sync'
    case RunKinds['traffic-sync']: return 'Traffic sync'
    case RunKinds['bing-inspect']: return 'Bing URL inspection'
    case RunKinds['bing-inspect-sitemap']: return 'Bing sitemap inspection'
    case RunKinds['bing-sync']: return 'Bing data sync'
    case RunKinds['site-audit']: return 'Agent Readiness audit scan'
    case RunKinds['backlink-extract']: return 'Backlink extract'
    case RunKinds['aeo-discover-seed']: return 'Discovery (seed phase)'
    case RunKinds['aeo-discover-probe']: return 'Discovery (probe phase)'
    case RunKinds['gbp-sync']: return 'Business Profile sync'
    case RunKinds['ads-sync']: return 'ChatGPT ads sync'
    case RunKinds['google-ads-sync']: return 'Google Ads sync'
    case RunKinds['gtm-sync']: return 'Tag Manager sync'
    case RunKinds['seo-sync']: return 'SEO data refresh'
    case RunKinds['social-monitor']: return 'Social monitoring'
    case RunKinds['web-analytics-sync']: return 'Web analytics sync'
    case RunKinds['social-stats-sync']: return 'Social stats sync'
    default: {
      const _exhaustive: never = kind
      void _exhaustive
      return 'Unknown job type'
    }
  }
}

function triggerLabel(trigger: string): string {
  switch (trigger) {
    case RunTriggers.manual: return 'Manual'
    case RunTriggers.scheduled: return 'Scheduled'
    case RunTriggers['config-apply']: return 'Config apply'
    // A probe answers a few queries on demand; it is not a full sweep.
    case RunTriggers.probe: return 'Spot check'
    default: return trigger
  }
}

export function toRunListItem(run: ApiRun, projectName: string): RunListItemVm {
  return {
    id: run.id,
    projectId: run.projectId,
    projectName,
    kind: run.kind as RunListItemVm['kind'],
    kindLabel: kindLabel(run.kind),
    status: run.status as RunListItemVm['status'],
    trigger: (run.trigger ?? 'manual') as RunListItemVm['trigger'],
    location: run.location ?? null,
    createdAt: run.createdAt,
    startedAt: run.startedAt ? formatSweepInstant(run.startedAt) : `Created ${formatSweepInstant(run.createdAt)}`,
    duration: formatDuration(run),
    statusDetail: run.error ? formatRunError(run.error) : statusDetailFromRun(run),
    summary: summaryFromRun(run),
    triggerLabel: triggerLabel(run.trigger),
    // An admitted refresh is always claimed (and started) before it can fail,
    // so a failed one with no start time was never admitted.
    opensSeoWorkspace: run.kind === RunKinds['seo-sync'] && !(run.status === RunStatuses.failed && !run.startedAt),
  }
}

function formatRunError(error: RunErrorDto): string {
  const summary = formatRunErrorOneLine(error)
  return summary.length > 200 ? summary.slice(0, 200) + '…' : summary
}

function statusDetailFromRun(run: ApiRun): string {
  if (run.kind === RunKinds['seo-sync']) return 'View the saved scope and task results in SEO.'
  switch (run.status) {
    case RunStatuses.queued: return 'Waiting for execution slot.'
    case RunStatuses.running: return run.kind === RunKinds['answer-visibility'] ? 'Provider queries in progress.' : 'Scan in progress.'
    case RunStatuses.completed: return run.kind === RunKinds['answer-visibility'] ? 'All queries checked.' : 'Scan completed.'
    case RunStatuses.partial: return run.kind === RunKinds['answer-visibility'] ? 'Run completed with some queries skipped.' : 'Scan completed with partial results.'
    case RunStatuses.failed: return run.error ? formatRunError(run.error) : 'Run failed.'
    case RunStatuses.cancelled: return 'Run was cancelled.'
    default: return ''
  }
}

function summaryFromRun(run: ApiRun): string {
  const label = kindLabel(run.kind)
  switch (run.status) {
    case RunStatuses.queued: return `${label} queued`
    case RunStatuses.running: return `${label} in progress`
    case RunStatuses.completed: return `${label} completed`
    case RunStatuses.partial: return `${label} partially completed`
    case RunStatuses.failed: return `${label} failed`
    case RunStatuses.cancelled: return `${label} cancelled`
    default: return run.status
  }
}

export type EvidenceScope = 'history' | 'latest'

export interface EvidenceRuns {
  /** The AI Visibility runs read, which say which answers belong to a whole check. */
  runs?: readonly ApiRun[]
  /** Runs of chosen queries since the check in `latestRunDetails`, newest first. */
  laterRunDetails?: readonly ApiRunDetail[]
  /** The one place `runs` asked from. Answers of any other run are then left out. */
  place?: string
}

const evidenceRowPrefix = (projectName: string) => `evidence_${projectName}_`

/** The place whose list a row came from, when it was one place's. Each list numbers its own rows. */
export function evidenceRowPlace(projectName: string, id: string): string | undefined {
  return /^\d+@(.+)$/s.exec(id.slice(evidenceRowPrefix(projectName).length))?.[1]
}

/** The part of the history these runs answered. */
function answeredBy(runs: readonly ApiRun[], timeline: readonly ApiTimelineEntry[]): ApiTimelineEntry[] {
  const ids = new Set(runs.map(run => run.id))
  const own = <T extends { runId: string }>(points: readonly T[]) => points.filter(point => ids.has(point.runId))
  const eachOwn = <T extends { runId: string }>(series: Record<string, T[]> | undefined) =>
    series && Object.fromEntries(Object.entries(series).map(([key, points]) => [key, own(points)]))
  return timeline.map(entry => ({
    ...entry, runs: own(entry.runs), providerRuns: eachOwn(entry.providerRuns), modelRuns: eachOwn(entry.modelRuns),
  }))
}

/** The answers to queries the check never asked, such as one added since. A query it did ask keeps the check's answers. */
function answersAskedSince(
  check: readonly ApiSnapshot[],
  laterRunDetails: readonly ApiRunDetail[],
): ApiSnapshot[] {
  const answered = new Set(check.map(snap => snap.query))
  return laterRunDetails.flatMap(run => {
    const answers = (run.snapshots ?? []).filter(snap => snap.query && !answered.has(snap.query))
    for (const { query } of answers) answered.add(query)
    return answers
  })
}

export function buildEvidenceFromTimeline(
  projectName: string,
  history: ApiTimelineEntry[],
  latestRunDetails: ApiRunDetail[],
  savedQueries: ApiQuery[],
  queryClassifier: QueryClassifier | null,
  scope: EvidenceScope = 'history',
  { runs = [], laterRunDetails = [], place }: EvidenceRuns = {},
): CitationInsightVm[] {
  const timeline = place ? answeredBy(runs, history) : history
  // An engine can ignore the place it is given, and its answer is then saved without one. It still
  // counts under the place its run asked from, as the report counts it.
  const runPlaces = new Map([...runs, ...latestRunDetails, ...laterRunDetails].map(run => [run.id, run.location ?? null]))
  const placeOf = (answer: { runId: string; location?: string | null }) => answer.location ?? runPlaces.get(answer.runId) ?? null
  const results: CitationInsightVm[] = []
  let idx = 0
  const nextId = () => `${evidenceRowPrefix(projectName)}${idx++}${place ? `@${place}` : ''}`
  const seenQueries = new Set<string>()
  const { checkIds } = visibilityChecks(runs)
  const outsideCheckIds = new Set(runs.flatMap(run => checkIds.has(run.id) ? [] : [run.id]))

  if (latestRunDetails.length > 0) {
    // Multi-location runs fan out as one ApiRunDetail per location, all with the
    // same `createdAt`. Bucket snapshots by (query × provider × location) so each
    // location's evidence row survives the aggregate instead of being clobbered.
    // Snapshots are optional on `RunDetailDto` (a queued/running run has none).
    // Default to [] when missing so the rest of the logic sees a homogeneous array.
    const checkSnapshots = latestRunDetails.flatMap(r => r.snapshots ?? [])
    const allSnapshots = [...checkSnapshots, ...answersAskedSince(checkSnapshots, laterRunDetails)]
    const snapshotsByKey = new Map<string, EvidenceSlot>()
    const slotKey = (query: string, provider: string, location?: string | null) =>
      JSON.stringify([query, provider, location ?? null])
    for (const snap of allSnapshots) {
      if (snap.query) {
        const key = slotKey(snap.query, snap.provider, placeOf(snap))
        snapshotsByKey.set(key, addEvidenceAnswer(snapshotsByKey.get(key), snap))
      }
    }

    // Locations seen across the latest-run group (one entry per fan-out location).
    // When a project runs without any location, the set contains a single null entry
    // so the (query × provider) loop still emits a row.
    const locationsInLatestRun = new Set<string | null>(allSnapshots.map(placeOf))
    if (locationsInLatestRun.size === 0) locationsInLatestRun.add(null)

    // Collect unique providers from the full timeline history (not just the latest run)
    // so that providers that errored or were absent in the latest run still show badges.
    const providersFromLatestRun = new Set(allSnapshots.map(s => s.provider))
    const providersFromHistory = new Set(
      timeline.flatMap(entry =>
        Object.keys(entry.providerRuns ?? {})
      )
    )
    const allProviders = [...new Set([...providersFromLatestRun, ...providersFromHistory])].sort()
    const providers = allProviders.length > 0 ? allProviders : ['gemini']
    // The timeline is capped to the newest runs of any status, so newer failed
    // sweeps can push the latest completed one out of it. Its own snapshots
    // above are the authority on which queries it answered.
    const queriesInLatestRun = new Set(allSnapshots.flatMap(snap => (snap.query ? [snap.query] : [])))

    // The embed opens answers inline. Only this sweep's snapshots can supply
    // them, even if a partial check missed a previously measured query or engine.
    const historyByQuery = new Map(timeline.map(entry => [entry.query, entry]))
    const entries: ApiTimelineEntry[] = scope === 'latest'
      ? savedQueries.filter(q => queriesInLatestRun.has(q.query)).map(q => historyByQuery.get(q.query) ?? { query: q.query, runs: [] })
      : timeline
    for (const entry of entries) {
      // Never run yet: the pending fallback below handles it.
      if (entry.runs.length === 0 && !queriesInLatestRun.has(entry.query)) continue
      seenQueries.add(entry.query)
      const latestRun = entry.runs.at(-1)
      const transition = latestRun?.transition ?? 'not-cited'
      for (const provider of providers) {
        // Determine which locations actually have a snapshot for this
        // (query × provider). When at least one does, emit a row per
        // snap-carrying location. When none do but the provider has
        // history, emit a single synthetic fallback row so the badge
        // still appears without multiplying it N× across locations.
        const locationsWithSnap = [...locationsInLatestRun]
          .filter(loc => snapshotsByKey.has(slotKey(entry.query, provider, loc)))
        const hasHistory = scope === 'history' && (entry.providerRuns?.[provider]?.length ?? 0) > 0
        const rowLocations: (string | null)[] = locationsWithSnap.length > 0
          ? locationsWithSnap
          : (hasHistory ? [null] : [])
        if (!rowLocations.length) continue
        const { byModel, byRun } = indexProviderModels(entry, provider, placeOf)
        for (const location of rowLocations) {
          const slot = snapshotsByKey.get(slotKey(entry.query, provider, location))
          const snap = slot?.answer

          // Prefer provider-level history for continuity across model changes;
          // fall back to model-scoped history. Filter to this loop's
          // location so transition/streak labels reflect the actual location
          // being rendered — otherwise the most recent cross-location snapshot
          // would leak into every per-location row.
          const model = snap?.model ?? null
          const rawProviderHistory = entry.providerRuns?.[provider]
          const rawModelHistory = snap ? byModel.get(model) : undefined
          const filterByLocation = <T extends { runId: string; location?: string | null }>(rows: T[] | undefined): T[] | undefined =>
            rows?.filter(r => placeOf(r) === location)
          // History-only synthetic rows (location === null, snap missing)
          // legitimately summarize cross-location continuity, so keep the
          // unfiltered series in that case.
          const providerHistory = locationsWithSnap.length > 0
            ? filterByLocation(rawProviderHistory)
            : rawProviderHistory
          const modelHistory = locationsWithSnap.length > 0
            ? filterByLocation(rawModelHistory)
            : rawModelHistory
          const effectiveHistory = (providerHistory?.length ? providerHistory : null)
            ?? (modelHistory?.length ? modelHistory : null)
          const baseHistoryScope: EvidenceHistoryScope = providerHistory?.length
            ? 'provider'
            : modelHistory?.length
              ? 'model'
              : 'query'

          // The timeline holds runs of every status, so a cancelled run, one
          // cut short by a restart, or a sweep still running can sit after the
          // latest completed sweep and hold answers of its own. The row is that
          // sweep's snapshot: its state and change read the history only up to
          // the snapshot's own run. With that run outside the window, the
          // snapshot is all there is: its state, never a change.
          const ownRunIndex = snap && effectiveHistory
            ? effectiveHistory.findIndex(point => point.runId === snap.runId)
            : -1
          const stateHistory = snap
            ? (ownRunIndex >= 0 ? effectiveHistory!.slice(0, ownRunIndex + 1) : null)
            : effectiveHistory
          const ownStateOnly = slot !== undefined && stateHistory === null
          const effectiveTransition = stateHistory
            ? stateHistory.at(-1)!.transition
            : ownStateOnly
              ? steadyCitationState(slot.citationState)
              : transition
          // A rescore can leave the timeline one assessment behind the saved answer.
          // Never borrow a signal from another check, provider or location.
          const point = stateHistory?.at(-1)
          const signal = snap && mentionDisplayStatus(snap) !== 'unmeasured' ? snap : point
          const status = mentionDisplayStatus(signal ?? {})
          const mentionState = status === 'unmeasured' ? undefined : status
          const snapVisibilityState: CitationInsightVm['visibilityState'] = status === MentionStates.mentioned ? VisibilityStates.visible
            : status === MentionStates['not-mentioned'] ? VisibilityStates['not-visible']
            : status === 'pending' ? 'pending' : undefined
          const assessment = { answerMentioned: signal?.answerMentioned, mentionState, visibilityState: snapVisibilityState }
          const effectiveVisibilityTransition = mentionDisplayTransition(status, point?.mentionTransition ?? point?.visibilityTransition)

          // When a provider is missing from the latest run, keep showing its last
          // observed provider-level state instead of leaking the query-level
          // transition from another provider into this synthetic badge row.
          const latestProviderState = effectiveHistory?.at(-1)?.citationState
          // An answer without sources is never lost or new: its citation was not measured.
          const snapState: CitationState = slot
            ? slot.citationState === CitationStates['not-measured'] ? 'not-measured'
              : effectiveTransition === 'lost' ? 'lost'
              : effectiveTransition === 'emerging' ? 'emerging'
              : steadyCitationState(slot.citationState)
            : steadyCitationState(latestProviderState)
          // A historical-only badge keeps all locations for the detail view.
          // Its transition and streak both refer to the last point's location.
          const streakHistory = !snap && point
            ? stateHistory?.filter(row => placeOf(row) === placeOf(point))
            : stateHistory
          const streak = streakHistory
            ? computeStreak(streakHistory)
            : ownStateOnly ? 1 : computeStreak(entry.runs)
          const visibilityStreak = streakHistory ? computeVisibilityStreak(streakHistory, status) : 1

          // Query-wide runs can belong to another provider or location when
          // the displayed snapshot has fallen outside the timeline window.
          const displayedHistory = scope === 'latest' ? stateHistory : effectiveHistory
          const runHistory: RunHistoryPoint[] = (displayedHistory ?? [])
            .map(r => ({
              runId: r.runId,
              location: placeOf(r),
              citationState: r.citationState,
              createdAt: r.createdAt,
              model: baseHistoryScope === 'model' ? model : byRun.get(r.runId)?.get(placeOf(r)) ?? null,
              answerMentioned: r.answerMentioned,
              visibilityState: r.visibilityState as RunHistoryPoint['visibilityState'] | undefined,
              visibilityTransition: r.visibilityTransition,
              mentionState: r.mentionState as RunHistoryPoint['mentionState'] | undefined,
              mentionTransition: r.mentionTransition,
              ...(outsideCheckIds.has(r.runId) ? { outsideCheck: true } : {}),
              ...(r === point ? { ...assessment, mentionTransition: effectiveVisibilityTransition } : {}),
            }))
          // A completed sweep can fall outside the capped timeline. Its own
          // snapshot still supplies the latest signal and the openable answer.
          if (scope === 'latest' && slot && !runHistory.length) {
            const { runId, createdAt } = slot.answer
            runHistory.push({
              runId, location, model: slot.historyModel, citationState: slot.citationState,
              createdAt: [...latestRunDetails, ...laterRunDetails].find(run => run.id === runId)?.createdAt ?? createdAt,
              ...assessment,
            })
          }
          const modelsSeen = collectModels(runHistory)
          const historyScope: EvidenceHistoryScope = baseHistoryScope === 'provider' && modelsSeen.length <= 1
            ? 'model'
            : baseHistoryScope
          const modelTransitions = computeModelTransitions(runHistory)
          const citedCompetitorDomains = snap?.citedCompetitorDomains ?? []
          const mentionedCompetitorDomains = snap?.mentionedCompetitorDomains ?? []
          // Keep the legacy mixed field only in a neutral union used by the
          // competitor filter. Signal-labelled UI consumes one split field.
          const competitorDomains = [...new Set([
            ...citedCompetitorDomains,
            ...mentionedCompetitorDomains,
            ...(snap?.competitorOverlap ?? []),
          ])]

          results.push({
            id: nextId(),
            query: entry.query,
            queryId: snap?.queryId ?? null,
            sourceSnapshotId: snap?.id ?? null,
            mergedSources: slot?.mergedSources,
            sourceRunId: snap?.runId ?? null,
            queryClass: queryClassifier?.classify(entry.query) ?? null,
            provider: snap?.provider ?? provider,
            model: snap?.model ?? null,
            servedModel: snap?.servedModel ?? null,
            location,
            citationState: snapState,
            ...assessment,
            visibilityChangeLabel: changeLabel(effectiveVisibilityTransition, visibilityStreak, {
              positive: 'mentioned',
              negative: 'not mentioned',
              first: 'first mention',
            }),
            changeLabel: changeLabel(effectiveTransition, streak),
            answerSnippet: snap?.answerText ?? '',
            citedDomains: snap?.citedDomains ?? [],
            evidenceUrls: snap?.citedUrls ?? [],
            citedCompetitorDomains,
            mentionedCompetitorDomains,
            mentionedCompetitorTerms: snap?.mentionedCompetitorTerms ?? [],
            competitorDomains,
            recommendedCompetitors: snap?.recommendedCompetitors ?? [],
            matchedTerms: snap?.matchedTerms ?? [],
            mentionIdentity: snap?.mentionIdentity ?? null,
            relatedTechnicalSignals: [],
            groundingSources: snap?.groundingSources ?? [],
            searchQueries: snap?.searchQueries ?? [],
            summary: visibilityEvidenceSummary(snapVisibilityState, effectiveVisibilityTransition, entry.query),
            runHistory,
            historyScope,
            modelsSeen,
            modelTransitions,
          })
        }
      }
    }
  }

  // Show saved queries with no answer in the selected scope, saying why. The
  // latest check may have asked any query that existed before it finished and
  // got no answer (failed engine calls store none), so only a query added once
  // it had finished has provably not been checked. Any other query says it had
  // no answer in the latest check, which is always true.
  const latestCheckFinishedAt = latestRunDetails.length > 0 && latestRunDetails.every(run => run.finishedAt)
    ? Math.max(...latestRunDetails.map(run => Date.parse(run.finishedAt!)))
    : Number.NaN
  for (const q of savedQueries) {
    if (seenQueries.has(q.query)) continue
    const pendingReason: PendingReason = latestRunDetails.length === 0 ? 'no-check-yet'
      : Date.parse(q.createdAt) >= latestCheckFinishedAt ? 'not-asked-yet' : 'not-in-latest-check'
    const skipped = pendingReason === 'not-in-latest-check'
    const awaiting = skipped ? 'No answer in the latest check' : 'Awaiting first check'
    results.push({
      id: nextId(),
      query: q.query,
      queryId: q.id,
      sourceSnapshotId: null,
      sourceRunId: null,
      queryClass: queryClassifier?.classify(q.query) ?? null,
      provider: '',
      model: null,
      location: null,
      citationState: 'pending',
      visibilityState: 'pending',
      visibilityChangeLabel: awaiting,
      changeLabel: awaiting,
      pendingReason,
      answerSnippet: '',
      citedDomains: [],
      evidenceUrls: [],
      citedCompetitorDomains: [],
      mentionedCompetitorDomains: [],
      mentionedCompetitorTerms: [],
      competitorDomains: [],
      recommendedCompetitors: [],
      matchedTerms: [],
      relatedTechnicalSignals: [],
      groundingSources: [],
      searchQueries: [],
      summary: skipped ? `No answer for "${q.query}" in the latest check.` : `"${q.query}" has been added but not checked yet.`,
      runHistory: [],
      historyScope: 'query',
      modelsSeen: [],
      modelTransitions: [],
    })
  }

  return results
}

function indexProviderModels(entry: ApiTimelineEntry, provider: string, placeOf: (answer: ApiTimelineRunEntry) => string | null) {
  const byModel = new Map<string | null, ApiTimelineRunEntry[]>()
  const byRun = new Map<string, Map<string | null, string | null>>()
  const prefix = `${provider}:`

  for (const [modelKey, runs] of Object.entries(entry.modelRuns ?? {})) {
    // A routed provider can share a prefix with its connection. Only parse
    // the legacy provider:model label when the server supplied no identity.
    const identity = entry.modelRunIdentities?.[modelKey]
    let model: string | null
    if (identity) {
      if (identity.provider !== provider) continue
      model = identity.model
    } else {
      if (!modelKey.startsWith(prefix)) continue
      const legacyName = modelKey.slice(prefix.length)
      model = legacyName === 'unknown' ? null : legacyName
    }
    byModel.set(model, runs)
    for (const run of runs) {
      let locations = byRun.get(run.runId)
      if (!locations) {
        locations = new Map()
        byRun.set(run.runId, locations)
      }
      const location = placeOf(run)
      locations.set(location, consensusModel(locations.get(location), model))
    }
  }

  return { byModel, byRun }
}

function collectModels(history: RunHistoryPoint[]): string[] {
  const models = new Set<string>()
  for (const point of history) {
    if (point.model) models.add(point.model)
  }
  return [...models]
}

function computeModelTransitions(history: RunHistoryPoint[]): ModelTransitionVm[] {
  const changes = changedModels(history)
  return history.flatMap(({ runId, createdAt, model, location }, i) => {
    const fromModel = changes[i]
    if (!fromModel || !model) return []
    return [{ runId, createdAt, fromModel, toModel: model, ...(location != null && { location }) }]
  })
}

/**
 * An answer's own citation state with no change attached. `not-measured` stays
 * itself (the engine returns no sources); anything else that is not cited reads
 * not cited, as the timeline's steady states do.
 */
function steadyCitationState(state: string | undefined): 'cited' | 'not-cited' | 'not-measured' {
  if (state === CitationStates.cited) return 'cited'
  if (state === CitationStates['not-measured']) return 'not-measured'
  return 'not-cited'
}

/** Count consecutive checks from the end that share the same citationState as the latest one. */
function computeStreak(runs: { citationState: string }[]): number {
  if (runs.length === 0) return 0
  const latest = runs[runs.length - 1]!.citationState
  let streak = 0
  for (let i = runs.length - 1; i >= 0; i--) {
    if (runs[i]!.citationState === latest) streak++
    else break
  }
  return streak
}

function computeVisibilityStreak(runs: ApiTimelineRunEntry[], latest: ReturnType<typeof mentionDisplayStatus>): number {
  let streak = 1
  for (let i = runs.length - 2; i >= 0 && mentionDisplayStatus(runs[i]!) === latest; i--) streak++
  return streak
}

function changeLabel(
  transition: string,
  streak: number,
  labels?: { positive: string; negative: string; first: string },
): string {
  const resolved = {
    positive: labels?.positive ?? 'cited',
    negative: labels?.negative ?? 'not cited',
    first: labels?.first ?? 'first citation',
  }
  switch (transition) {
    case 'new': return 'First observation'
    case 'pending': return 'Awaiting first check'
    case 'unmeasured': return 'Mention not measured'
    case 'cited':
    case 'mentioned':
    case 'visible':
      return streak <= 1 ? `${capitalizeLabel(resolved.positive)} in the latest check` : `${capitalizeLabel(resolved.positive)} in the last ${streak} checks`
    case 'lost': return 'Lost since the previous check'
    case 'emerging': return capitalizeLabel(resolved.first)
    case 'not-cited':
    case 'not-mentioned':
    case 'not-visible':
      return streak <= 1 ? `${capitalizeLabel(resolved.negative)} in the latest check` : `${capitalizeLabel(resolved.negative)} in the last ${streak} checks`
    // The engine returns no sources: neither cited nor not cited.
    case 'not-measured':
      return streak <= 1 ? 'Citation not measured in the latest check' : `Citation not measured in the last ${streak} checks`
    default: return transition
  }
}

function capitalizeLabel(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

function visibilityEvidenceSummary(
  visibilityState: CitationInsightVm['visibilityState'],
  visibilityTransition: string,
  query: string,
): string {
  switch (visibilityTransition) {
    case 'lost':
      return `Mention was lost for "${query}". Your brand no longer appeared in the latest answer.`
    case 'emerging':
      return `Your brand started appearing in AI answers for "${query}".`
  }

  switch (visibilityState) {
    case 'visible':
      return `Your brand or domain is mentioned in AI answers for "${query}".`
    case 'pending':
      return `"${query}" has been added but not checked yet.`
    case undefined: return 'Mention not measured'
    case 'not-visible':
      return `Your brand or domain was not mentioned in AI answers for "${query}".`
  }
}


export interface ProjectData {
  project: ApiProject
  runs: ApiRun[]
  queries: ApiQuery[]
  competitors: ApiCompetitor[]
  timeline: ApiTimelineEntry[]
  /** Set when `runs` holds only the runs that asked from this place. */
  place?: string
  /** All runs in the latest fan-out group (same `createdAt`). Each entry is one
   * location for a multi-location sweep, or a single-element array for a
   * single-location / project-wide run. Empty when the project has never run. */
  latestRunDetails: ApiRunDetail[]
  /** Runs of chosen queries since that group, for queries it never asked. */
  laterRunDetails?: ApiRunDetail[]
  /** All runs in the previous fan-out group (same `createdAt`). Mirrors
   * `latestRunDetails` so snapshot-diff and other consumers see every
   * location, not just an arbitrary one. */
  previousRunDetails: ApiRunDetail[]
  gscCoverage?: ApiGscCoverageSummary | null
  bingCoverage?: ApiBingCoverageSummary | null
  dbInsights?: InsightDto[] | null
  /** Server-rendered project overview. When present, drives all score gauges,
   * movement, competitor pressure, attention items, and provider scores —
   * this layer no longer recomputes them client-side. */
  overview?: ProjectOverviewDto | null
  /** Portfolio-only fields, without project-detail analytics or answer evidence. */
  overviewSummary?: ProjectOverviewSummaryDto | null
}

type PortfolioData = Pick<ProjectData, 'project' | 'runs' | 'overview' | 'overviewSummary'>

export function projectRunItems({ runs, project }: PortfolioData): RunListItemVm[] {
  return [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(run => toRunListItem(run, project.displayName || project.name))
}

export function projectSummary(
  data: PortfolioData,
  runItems: RunListItemVm[],
  evidence: CitationInsightVm[],
): ProjectCommandCenterVm {
  const dto = toProjectDto(data.project)
  if (data.overview) {
    return adaptOverviewToCommandCenter(dto, data.overview, evidence, runItems)
  }
  const shell = emptyCommandCenter(dto, evidence, runItems)
  const summary = data.overviewSummary
  if (!summary) return shell
  return {
    ...shell,
    mentionCoverage: summary.mentionCoverage,
    visibilitySummary: { ...shell.visibilitySummary, ...summary.visibilitySummary },
    queryCounts: {
      cited: summary.queryCounts.citedQueries,
      total: summary.queryCounts.totalQueries,
      citationNotMeasured: summary.queryCounts.citationNotMeasuredQueries,
    },
    competitorPressure: summary.competitorPressure,
  }
}

/**
 * The project's completed and partial AI Visibility sweeps, newest first,
 * probes left out: the runs `/overview` picks its latest and previous sweep
 * from. Read from the whole run list, so newer failed or cancelled runs never
 * push one out, as they can out of the five-row `recentRuns`.
 */
export function visibilitySweepItems(runItems: readonly RunListItemVm[]): RunListItemVm[] {
  return runItems.filter(run => run.kind === RunKinds['answer-visibility']
    && run.trigger !== RunTriggers.probe
    && (run.status === RunStatuses.completed || run.status === RunStatuses.partial))
}

function adaptOverviewToCommandCenter(
  project: ProjectDto,
  overview: ProjectOverviewDto,
  evidence: CitationInsightVm[],
  runItems: RunListItemVm[],
): ProjectCommandCenterVm {
  const insights = mapInsightDtosToVms(overview.topInsights)
  // Server-synthesized attention items (e.g. stale_visibility) live in
  // overview.attentionItems alongside DB-backed insight echoes (id prefix
  // `insight_`). Append the synthesized ones so warnings like the stale
  // visibility hint render in the project's insights list.
  for (const item of overview.attentionItems) {
    if (item.id.startsWith('insight_')) continue
    insights.push({
      id: item.id,
      tone: item.tone,
      title: item.title,
      detail: item.detail,
      actionLabel: item.actionLabel,
      // Server-synthesized attention items (e.g. stale_visibility) are
      // diagnostic by nature — they tell the operator something needs
      // attention. Group as investigate.
      actionGroup: 'investigate',
      affectedPhrases: [],
    })
  }

  return {
    project,
    contextLabel: overview.contextLabel,
    mentionSummary: overview.scores.mention as ScoreSummaryVm,
    mentionCoverage: overview.mentionCoverage,
    visibilitySummary: overview.scores.visibility as ScoreSummaryVm,
    mentionShareSummary: overview.scores.mentionShare,
    queryCounts: { cited: overview.queryCounts.citedQueries, total: overview.queryCounts.totalQueries, citationNotMeasured: overview.queryCounts.citationNotMeasuredQueries },
    gapQueries: overview.scores.gapQueries as ScoreSummaryVm,
    mentionGaps: overview.scores.mentionGaps as ScoreSummaryVm,
    indexCoverage: overview.scores.indexCoverage as ScoreSummaryVm,
    providerScores: overview.providerScores,
    competitorPressure: overview.scores.competitorPressure as ScoreSummaryVm,
    runStatus: overview.scores.runStatus as ScoreSummaryVm,
    movementComparison: overview.movementComparison,
    insights,
    visibilityEvidence: evidence,
    competitors: overview.competitors.map((row): CompetitorVm => ({
      id: row.id,
      domain: row.domain,
      aliases: row.aliases ?? [],
      autoAliases: row.autoAliasNames ?? [],
      citationCount: row.citationCount,
      totalQueries: row.totalQueries,
      pressureLabel: row.pressureLabel,
      citedQueries: row.citedQueries,
      movement: '',
      notes: '',
    })),
    competitorNames: overview.competitorNames ?? [],
    recentRuns: runItems.slice(0, 5),
    visibilitySweeps: visibilitySweepItems(runItems),
    suggestedQueries: overview.suggestedQueries,
  }
}

function emptyMentionShareBreakdown(): MentionShareBreakdownDto {
  return {
    projectMentionSnapshots: 0,
    competitorMentionSnapshots: 0,
    combinedMentionSnapshots: 0,
    perCompetitor: [],
    ranking: [],
    snapshotsWithAnswerText: 0,
    snapshotsTotal: 0,
    score: null,
  }
}

function emptyCommandCenter(
  project: ProjectDto,
  evidence: CitationInsightVm[],
  runItems: RunListItemVm[],
): ProjectCommandCenterVm {
  // Reached only when the /overview fetch failed. Renders a neutral, "no data"
  // shell so the page doesn't crash — fresh data lands on the next refresh.
  const placeholder: ScoreSummaryVm = {
    label: '',
    value: 'No data',
    delta: 'Loading…',
    tone: 'neutral',
    description: '',
    tooltip: '',
    trend: [],
  }
  return {
    project,
    contextLabel: `${project.country} / ${project.language.toUpperCase()}`,
    mentionSummary: { ...placeholder, label: 'Mention Coverage' },
    visibilitySummary: { ...placeholder, label: 'Citation Coverage' },
    mentionShareSummary: {
      ...placeholder,
      label: 'Mention Share',
      scope: 'non-brand',
      // This shell is reached only when the /overview fetch failed, and its
      // zero counters look exactly like a project that has never swept. Say
      // which one it is instead of letting the reader infer the wrong one.
      unavailable: true,
      breakdown: emptyMentionShareBreakdown(),
      branded: emptyMentionShareBreakdown(),
    },
    queryCounts: { cited: 0, total: 0, citationNotMeasured: 0 },
    gapQueries: { ...placeholder, label: 'Citation Gaps' },
    mentionGaps: { ...placeholder, label: 'Mention Gaps' },
    indexCoverage: { ...placeholder, label: 'Index Coverage' },
    providerScores: [],
    competitorPressure: { ...placeholder, label: 'Competitor Pressure' },
    runStatus: { ...placeholder, label: 'Run Status' },
    movementComparison: {
      hasPreviousRun: false,
      comparable: false,
      querySetChanged: false,
      previousRunAt: null,
      currentQueryCount: 0,
      previousQueryCount: 0,
      comparableQueryCount: 0,
      addedQueryCount: 0,
      removedQueryCount: 0,
      addedQueries: [],
      removedQueries: [],
    },
    insights: [],
    visibilityEvidence: evidence,
    competitors: [],
    competitorNames: [],
    recentRuns: runItems.slice(0, 5),
    visibilitySweeps: visibilitySweepItems(runItems),
    suggestedQueries: { rows: [], totalCandidates: 0, skippedAlreadyTracked: 0 },
  }
}

function buildPortfolioProject(data: PortfolioData, dto: ProjectDto, runs: RunListItemVm[]): PortfolioProjectVm {
  // `data.runs` is narrowed client-side from the global /runs list, which is
  // capped (LIMIT 500) and windowed to the last 30 days. A project quiet for
  // >30 days therefore has an empty `data.runs` even though it has plenty of
  // older runs, which would render the portfolio "last run" card as "No runs
  // yet" beside a real mention score. Fall back to the authoritative latest run
  // from the per-project overview composite (uncapped) so the card stays
  // accurate. Same class of fix as the project page (#761).
  const fallback = data.overview?.latestRun?.run
  const projectLabel = dto.displayName || dto.name
  const runItem = runs.find(run => run.kind === RunKinds['answer-visibility']) ?? runs[0]
    ?? (fallback ? toRunListItem(fallback, projectLabel) : emptyRunListItem(dto.id, projectLabel))

  const overview = data.overviewSummary ?? data.overview
  if (!overview) {
    return {
      project: dto,
      missingOverview: true,
      hasMeasurement: false,
      lastRun: runItem,
      competitorPressureLabel: 'None',
    }
  }

  return {
    project: dto,
    hasMeasurement: overview.mentionCoverage?.populations.some(population => population.answerCount > 0),
    mentionPopulations: overview.mentionCoverage?.populations,
    whatChanged: overview.whatChanged,
    providerCoverage: data.overviewSummary?.providerCoverage ?? data.overview?.scores.mention.providerCoverage,
    lastRun: runItem,
    competitorPressureLabel: (data.overviewSummary?.competitorPressure ?? data.overview!.scores.competitorPressure).value,
    competitorCount: data.overviewSummary?.competitorCount ?? data.overview?.competitors.length,
    sentiment: overview.sentiment,
  }
}

function emptyRunListItem(projectId: string, projectName: string): RunListItemVm {
  return {
    id: 'none',
    projectId,
    projectName,
    kind: RunKinds['answer-visibility'],
    kindLabel: 'No runs yet',
    status: RunStatuses.queued,
    trigger: RunTriggers.manual,
    createdAt: '',
    startedAt: '',
    duration: '',
    statusDetail: '',
    summary: 'No runs yet',
    triggerLabel: '',
    opensSeoWorkspace: false,
  }
}

export function buildDashboard(projectDataList: PortfolioData[], apiSettings?: ApiSettings | null): DashboardVm {
  const allRuns: RunListItemVm[] = []
  const projectCenters: ProjectCommandCenterVm[] = []
  const portfolioProjects: PortfolioProjectVm[] = []

  for (const data of projectDataList) {
    // The portfolio carries no query history. Share the ordered runs across
    // the sidebar, project rows and activity without compiling brand aliases.
    const runs = projectRunItems(data)
    const summary = projectSummary(data, runs, [])
    projectCenters.push(summary)
    portfolioProjects.push(buildPortfolioProject(data, summary.project, runs))
    allRuns.push(...runs)
  }

  // Sort all runs by createdAt desc
  allRuns.sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  const hasProjects = projectDataList.length > 0

  return {
    portfolioOverview: {
      projects: portfolioProjects,
      // Each project's rows come from its overview's counts through the roll-up
      // `canonry overview --all` prints too. Runs in progress come from the run
      // list, which is polled while a sweep runs; the overview is read again
      // only when one completes. A project whose overview failed is named, not
      // counted as clear.
      attentionItems: hasProjects
        ? portfolioWhatChangedItems(projectDataList.map(data => ({
            project: data.project,
            whatChanged: data.overviewSummary?.whatChanged ?? data.overview?.whatChanged ?? null,
            activeRuns: data.runs.filter(isWhatChangedActiveRun).length,
          })))
        : [{
            id: 'attention_setup',
            tone: 'neutral',
            title: 'No projects yet',
            detail: 'Create your first project using the setup wizard, CLI, or API.',
            actionLabel: 'Open setup',
            href: '/setup',
          }],
      recentRuns: overviewActivityRuns(allRuns),
      systemHealth: [
        { id: 'api', label: 'API', tone: 'positive', detail: 'Connected', meta: 'Real-time data' },
        { id: 'provider', label: 'Gemini', tone: 'positive', detail: 'Configured', meta: 'Provider active' },
      ],
      ...(!hasProjects ? {
        emptyState: {
          title: 'No projects yet',
          detail: 'Canonry becomes useful after one project, a small query set, and one competitor list are in place.',
          ctaLabel: 'Launch setup',
          ctaHref: '/setup',
        },
      } : {}),
    },
    projects: projectCenters,
    runs: allRuns,
    setup: {
      healthChecks: [
        { id: 'api', label: 'API reachable', detail: 'API is responding.', state: 'ready', guidance: 'Required for project creation and run history.' },
        { id: 'provider', label: 'Provider configured', detail: 'Gemini key is configured.', state: 'ready', guidance: 'Required for AI Visibility checks.' },
      ],
      projectDraft: { name: '', canonicalDomain: '', country: 'US', language: 'en' },
      queryImportState: { mode: 'paste', queryCount: 0, preview: [] },
      competitorDraft: { domains: [], notes: 'Use the CLI to add competitors.' },
      launchState: {
        enabled: hasProjects,
        ctaLabel: hasProjects ? 'Trigger run' : 'Create a project first',
        summary: hasProjects ? 'Ready to run.' : 'Create a project first to launch a run.',
      },
    },
    settings: buildSettingsVm(apiSettings),
  }
}

/** Instance settings as the dashboard shows them; a read that was refused or not made lists no providers. */
export function buildSettingsVm(apiSettings?: ApiSettings | null): SettingsVm {
  return {
    providersKnown: apiSettings != null,
    providerStatuses: (apiSettings?.providers ?? []).map(p => {
      // Present only for an install administrator: the connection's revision and stored last test.
      const connection = apiSettings?.providerConnections?.find(entry => entry.name === p.name)
      const service = p.kind === ProviderKinds['answer-service'] ? apiSettings?.providerCatalog?.find(entry => entry.name === p.name) : undefined
      const profiles = service
        ? service.profiles?.filter(profile => profile.workflows.includes(SWEEP_WORKFLOW))
        : undefined
      return {
        name: p.name,
        displayName: p.displayName,
        ...(p.kind ? { kind: p.kind } : {}),
        ...(profiles ? { profiles: profiles.map(({ id, route, displayName, description }) => ({ id, route, displayName, description })) } : {}),
        keyUrl: p.keyUrl,
        keyLabel: keyLabelOf(service),
        modelHint: p.modelHint,
        model: p.model,
        defaultModel: p.defaultModel,
        state: (p.configured ? 'configured' : 'needs-config') as 'configured' | 'needs-config',
        detail: p.configured
          ? 'Configuration saved.'
          : p.name.toLowerCase() === 'local'
            ? 'Base URL is missing.'
            : 'API key is missing.',
        quota: p.quota,
        ...(connection ? { revision: connection.revision, lastTest: connection.lastTest ?? null } : {}),
      }
    }),
    google: {
      state: apiSettings?.google?.configured ? 'ready' : 'needs-config',
      builtInSources: apiSettings?.google?.builtInSources,
    },
    // The shared key only: a project that signed in to Bing saved no key here. An older server does not tell them apart.
    bing: { state: (apiSettings?.bing?.sharedKey ?? apiSettings?.bing?.configured) ? 'ready' : 'needs-config' },
    selfHostNotes: [
      // Paths name the folder by how it is chosen: a server started with
      // CANONRY_CONFIG_DIR keeps everything in that folder instead.
      'Configuration is stored in config.yaml in the config folder: ~/.canonry, or the folder CANONRY_CONFIG_DIR names when the server starts.',
      'The local config file is the source of truth for authentication credentials.',
      'Google OAuth app credentials and per-domain Google tokens are stored in local config, not the database.',
      'The SQLite database is the path config.yaml names, data.db in the config folder by default.',
      'The API key in config.yaml was generated when this install was set up.',
    ],
    bootstrapNote: 'Use the UI, the CLI, or config.yaml to manage settings. Authentication credentials persist to local config.',
  }
}
