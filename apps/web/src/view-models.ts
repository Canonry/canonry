import type { GoogleSettingsSummaryDto, InsightActionGroup, McpHealth, MentionIdentity, ProjectDto, ProjectOverviewDto, QueryClass, RunDto, RunStatus, GroundingSource, MentionShareDto, MovementComparisonDto, ProjectOverviewProviderScoreDto, SuggestedQueriesSummaryDto, SentimentOverview, ProviderConnectionLastTestDto } from '@canonry/canonry-contracts'

import type { NamedCompetitor } from './lib/companies-named.js'

export type MetricTone = 'positive' | 'caution' | 'negative' | 'neutral'
/** `disabled` is a service switched off on purpose, such as the public demo's worker. */
export type HealthState = 'checking' | 'ok' | 'disabled' | 'error'
/**
 * `not-measured`: the engine returns no sources (a local model), so whether it
 * cites the project was never observed. Never a miss, never lost or new.
 */
export type CitationState = 'cited' | 'lost' | 'emerging' | 'not-cited' | 'not-measured' | 'pending'
export type VisibilityState = 'visible' | 'not-visible' | 'pending'
/** Canonical-vocabulary equivalent of `VisibilityState`. New consumers prefer this. */
export type MentionState = 'mentioned' | 'not-mentioned' | 'pending'

export interface ServiceStatus {
  label: string
  state: HealthState
  detail: string
  version?: string
  databaseConfigured?: boolean
  lastHeartbeatAt?: string
  statusCode?: number
  hint?: string
  updateAvailable?: UpdateAvailable
  mcp?: McpHealth
}

export interface UpdateAvailable {
  current: string
  latest: string
  url: string
  upgradeCommand: string
}

export interface HealthSnapshot {
  apiStatus: ServiceStatus
  workerStatus: ServiceStatus
}

export interface ScoreSummaryVm {
  label: string
  value: string
  delta: string
  tone: MetricTone
  description: string
  tooltip?: string
  trend: number[]
  progress?: number
  providerCoverage?: string
}

export interface AttentionItemVm {
  id: string
  tone: MetricTone
  title: string
  detail: string
  /** Omitted for non-actionable status items (e.g. "All projects stable") —
   *  the renderer shows those as a static row instead of a dead link. */
  actionLabel?: string
  href?: string
}

export interface SystemHealthCardVm {
  id: string
  label: string
  tone: MetricTone
  detail: string
  meta: string
}

export interface RunListItemVm extends RunDto {
  projectName: string
  kindLabel: string
  startedAt: string
  duration: string
  statusDetail: string
  summary: string
  triggerLabel: string
  /** True for an SEO refresh with results to open in SEO. A scheduled refresh that never started has only its reason. */
  opensSeoWorkspace: boolean
}

export interface PortfolioProjectVm {
  /** The summary has no matching response. The page owns the in-flight state. */
  missingOverview?: boolean
  /** The server's latest completed check and per-query changes, independent of live jobs. */
  whatChanged?: ProjectOverviewDto['whatChanged']
  sentiment?: SentimentOverview
  project: ProjectDto
  /** False when saved mention evidence is unavailable; zero is a measured result. */
  hasMeasurement?: boolean
  /** Server-owned class populations; never substitute the legacy pooled gauge. */
  mentionPopulations?: NonNullable<ProjectOverviewDto['mentionCoverage']>['populations']
  providerCoverage?: string
  lastRun: RunListItemVm
  competitorPressureLabel: string
  competitorCount?: number
}

export interface PortfolioOverviewVm {
  projects: PortfolioProjectVm[]
  attentionItems: AttentionItemVm[]
  /** Overview's Activity: each job's latest run that failed or is still working (`GET /runs/attention`). */
  recentRuns: RunListItemVm[]
  /** The start of the window Activity read; absent when it came from the sweep list (embeds, fixtures). */
  activitySince?: string
  systemHealth: SystemHealthCardVm[]
  emptyState?: {
    title: string
    detail: string
    ctaLabel: string
    ctaHref: string
  }
}

export interface RunHistoryPoint {
  runId: string
  location?: string | null
  citationState: string
  createdAt: string
  model?: string | null
  answerMentioned?: boolean
  /** @deprecated legacy alias for `mentionState`. */
  visibilityState?: VisibilityState
  /** @deprecated legacy alias for `mentionTransition`. */
  visibilityTransition?: string
  mentionState?: MentionState
  mentionTransition?: string
  /** This answer came from a run that is no check of the whole project, or that a check soon after replaced. */
  outsideCheck?: true
}

export type EvidenceHistoryScope = 'query' | 'model' | 'provider'

export interface ModelTransitionVm {
  runId: string
  createdAt: string
  location?: string | null
  fromModel: string
  toModel: string
}

export interface MergedAnswerSources {
  snapshotId: string
  domains: string[]
  links: { uri: string; title?: string | null }[]
}

/**
 * Why a saved query has no answer to show: no check has run yet, the query was
 * added after the latest check finished, or the latest check has no answer for
 * it (it may have asked and got none, or left out a query answered before).
 */
export type PendingReason = 'no-check-yet' | 'not-asked-yet' | 'not-in-latest-check'

export interface CitationInsightVm {
  mergedSources?: MergedAnswerSources[]
  queryId?: string | null
  sourceSnapshotId?: string | null
  sourceRunId?: string | null
  id: string
  query: string
  /** Project-wide read-time class; unavailable without usable brand identities. */
  queryClass?: QueryClass | null
  provider: string
  model: string | null
  servedModel?: string | null
  location: string | null
  citationState: CitationState
  answerMentioned?: boolean
  mentionState?: MentionState
  visibilityState?: VisibilityState
  visibilityChangeLabel?: string
  changeLabel: string
  /** Set only on a saved query with no answer to show. */
  pendingReason?: PendingReason
  answerSnippet: string
  citedDomains: string[]
  evidenceUrls: string[]
  /** Tracked competitors present in grounding/source URLs. Source-side only. */
  citedCompetitorDomains?: string[]
  /** Tracked competitors whose brand appears in the answer prose. Answer-side only. */
  mentionedCompetitorDomains?: string[]
  /** The names and written hosts the server matched for `mentionedCompetitorDomains` (curated aliases included). */
  mentionedCompetitorTerms?: string[]
  /** Neutral union for filtering/navigation only. Never label this as an answer mention or citation. */
  competitorDomains: string[]
  recommendedCompetitors?: string[]
  matchedTerms?: string[]
  /** `wrong-subject`: the answer uses a matched name, but sentiment found it is about something else. */
  mentionIdentity?: MentionIdentity | null
  relatedTechnicalSignals: string[]
  groundingSources: GroundingSource[]
  /** Web search queries this AI model issued while researching the prompt (Gemini grounding queries, the CDP-submitted query, etc.). */
  searchQueries?: string[]
  summary: string
  runHistory: RunHistoryPoint[]
  historyScope?: EvidenceHistoryScope
  modelsSeen?: string[]
  modelTransitions?: ModelTransitionVm[]
}

export interface AffectedPhrase {
  query: string
  evidenceId: string
  provider?: string
  citationState: CitationState
  /**
   * False when `citationState` stands for something other than the project's
   * own site-wide citation (a competitor's or a Business Profile signal), so
   * it must not be labelled as the project's domain being cited.
   */
  siteCitation?: boolean
}

/** What kind of operator action this insight calls for. Used to group the
 *  Opportunities panel as Write / Investigate / Monitor / Track cards. The
 *  `track` group is GSC-derived (suggested queries to add to the basket), not
 *  insight-derived — it doesn't actually appear on `ProjectInsightVm`. */
export type { InsightActionGroup }

export interface ProjectInsightVm {
  id: string
  tone: MetricTone
  title: string
  detail: string
  /** The kind of signal in one or two words: Gap, Gain, Regression. */
  actionLabel: string
  /** What to do about it, when the server recommends something. */
  nextStep?: string
  actionGroup: InsightActionGroup
  evidenceId?: string
  affectedPhrases: AffectedPhrase[]
}

export interface CompetitorVm {
  id: string
  domain: string
  /** Operator-curated names this competitor goes by in answer text. */
  aliases?: string[]
  /** Names detected automatically from the project's stored answers (labelled "auto"). */
  autoAliases?: string[]
  citationCount: number
  totalQueries: number
  pressureLabel: string
  citedQueries: string[]
  movement: string
  notes: string
}

export type MovementComparisonVm = MovementComparisonDto

export interface QueryCountsVm {
  cited: number
  total: number
  /** Queries none of whose answers carries sources; outside every citation figure's base. */
  citationNotMeasured: number
}

export interface ProjectCommandCenterVm {
  project: ProjectDto
  contextLabel: string
  /** Primary headline gauge — Mention Coverage. The dashboard renders this as the big radial gauge. */
  mentionSummary: ScoreSummaryVm
  mentionCoverage?: ProjectOverviewDto['mentionCoverage']
  /** Secondary tile — Citation Coverage (legacy "Answer Visibility"). */
  visibilitySummary: ScoreSummaryVm
  /** Mention Share — head-to-head competitive metric. Carries breakdown so
   *  the hero drilldown can render the per-competitor table without re-fetching. */
  /** `unavailable` marks the client-side placeholder built when the /overview
   *  fetch failed. Its counters are all zero, which is indistinguishable from a
   *  project that has never swept, so the distinction has to be carried
   *  explicitly rather than inferred. */
  mentionShareSummary: MentionShareDto & { unavailable?: boolean }
  queryCounts: QueryCountsVm
  /** The latest sweep's citation gaps over all queries together (`overview.scores.gapQueries`). */
  gapQueries: ScoreSummaryVm
  /** The latest sweep's mention gaps over all queries together (`overview.scores.mentionGaps`). */
  mentionGaps: ScoreSummaryVm
  indexCoverage: ScoreSummaryVm
  /** The latest sweep's citation rate per engine and model, over all queries (`overview.providerScores`). */
  providerScores: ProjectOverviewProviderScoreDto[]
  competitorPressure: ScoreSummaryVm
  runStatus: ScoreSummaryVm
  movementComparison: MovementComparisonVm
  insights: ProjectInsightVm[]
  visibilityEvidence: CitationInsightVm[]
  competitors: CompetitorVm[]
  /** What every page calls each competitor, those that only an Advanced market tracks included. */
  competitorNames: NamedCompetitor[]
  /** The newest five runs of any status: a presentation slice for Past sweeps and the running state. */
  recentRuns: RunListItemVm[]
  /**
   * Completed and partial AI Visibility sweeps, newest first, probes left out,
   * from the whole run list. Anything that names the latest or an earlier
   * sweep reads these, never `recentRuns`, which newer failures can fill.
   */
  visibilitySweeps: RunListItemVm[]
  /** Suggested queries to add to tracking — high-impression GSC queries that
   *  aren't yet in the basket. Renders as the fourth Opportunities card. */
  suggestedQueries: SuggestedQueriesSummaryDto
}

export interface SetupHealthCheckVm {
  id: string
  label: string
  detail: string
  state: 'ready' | 'attention'
  guidance: string
}

export interface SetupWizardVm {
  healthChecks: SetupHealthCheckVm[]
  projectDraft: {
    name: string
    canonicalDomain: string
    country: string
    language: string
  }
  queryImportState: {
    mode: 'paste' | 'csv'
    queryCount: number
    preview: string[]
  }
  competitorDraft: {
    domains: string[]
    notes: string
  }
  launchState: {
    enabled: boolean
    ctaLabel: string
    blockedReason?: string
    summary: string
  }
}

export interface ProviderStatusVm {
  name: string
  displayName?: string
  /** Absent means an answer engine. An answer service counts toward sweep readiness only through a profile a project saved. */
  kind?: 'answer-engine' | 'model-gateway' | 'answer-service'
  keyUrl?: string
  /** What the connection's one secret is called when it is not an API key, such as a login and password. */
  keyLabel?: string
  modelHint?: string
  model?: string
  defaultModel?: string
  state: 'configured' | 'ready' | 'needs-config'
  detail: string
  quota?: {
    maxConcurrency: number
    maxRequestsPerMinute: number
    maxRequestsPerDay: number
  }
  /** An answer service's profiles that can run AI Visibility checks, in the service's order. */
  profiles?: ReadonlyArray<{ id: string; route: string; displayName: string; description: string }>
  /** The saved connection revision, when the settings read lists connection details. */
  revision?: string
  /** The server's latest test of the connection's active settings, when the settings read lists connection details. */
  lastTest?: ProviderConnectionLastTestDto | null
}

export interface GoogleSettingsVm {
  state: 'ready' | 'needs-config'
  /** Sources that can sign in without your own Google app, read-only. */
  builtInSources?: GoogleSettingsSummaryDto['builtInSources']
}

export interface BingSettingsVm {
  state: 'ready' | 'needs-config'
}

export interface SettingsVm {
  providerStatuses: ProviderStatusVm[]
  /** False when the settings read was not made, refused, or has not returned, so the empty `providerStatuses` says nothing. */
  providersKnown?: boolean
  google: GoogleSettingsVm
  bing: BingSettingsVm
  selfHostNotes: string[]
  bootstrapNote: string
}

export interface DashboardVm {
  portfolioOverview: PortfolioOverviewVm
  projects: ProjectCommandCenterVm[]
  runs: RunListItemVm[]
  setup: SetupWizardVm
  settings: SettingsVm
}

export type RunFilter = 'all' | RunStatus
