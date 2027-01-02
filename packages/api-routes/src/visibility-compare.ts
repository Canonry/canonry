import { buildMentionShare } from '@canonry/canonry-intelligence'
import {
  answerProseForMentions,
  CitationStates,
  compareText,
  compileBrandAliases,
  compileQueryClassifier,
  countsAsMention,
  hostOf,
  hostMatchesDomain,
  matcherMatchesText,
  RetrievalStatuses,
  wilsonInterval,
  type BrandAliasMatcher,
  type MentionIdentity,
  type QueryClass,
  type RetrievalStatus,
  type VisibilityCompareDto,
  type VisibilityCompareMetric,
  type VisibilityCompareMetricKey,
  type VisibilityCompareMetricPeriod,
  type VisibilityCompareContinuityStatus,
  type VisibilityCompareProviderRow,
  type VisibilityStatsShareCompetitor,
} from '@canonry/canonry-contracts'
import { buildQueryAttribution, resolveCurrentQuery } from './visibility-attribution.js'
import { classifyModelEvidence, compareModelContinuity } from './model-evidence.js'

/** Runs below this many sweeps in a month make every interval too wide to resolve a move. */
export const VISIBILITY_COMPARE_MIN_RUNS = 5

/** One snapshot the comparison reads. `citedDomains` are the grounding hostnames; `model` is the configured model id. */
export interface VisibilityCompareSnapshotInput {
  queryId: string | null
  queryText: string | null
  provider: string
  model: string | null
  citationState: string
  answerMentioned: boolean | null
  answerText: string | null
  /** Sentiment's stored identity verdict on a Simple answer (`countsAsMention`). */
  mentionIdentity: MentionIdentity | null
  citedDomains: string[]
  /** Frozen Advanced scope identity; absent for the legacy simple basket. */
  cohortKey?: string
  queryClass?: QueryClass | null
  /** Advanced source capture can be incomplete independently of mentions. */
  citationChecked?: boolean
  /**
   * Whether this answer ran a retrieval step. An answer written with no web
   * search has complete source capture and zero cited domains, but it is not a
   * searched-but-un-cited miss: it never had a chance to cite. The cited-rate
   * denominator excludes explicit `not-used` rows (and counts them separately);
   * `unknown` rows stay in, since detection did not prove an absence. The
   * mention denominator is unaffected — brand recall works without search.
   */
  retrievalStatus?: RetrievalStatus | null
  /** False when no selected Target is mention-eligible: the row has no mention signal, known or unknown. */
  mentionApplicable?: boolean
  competitorDomains?: string[]
  competitorMentions?: string[]
  competitorCitations?: string[]
}

export interface VisibilityCompareCompetitorInput {
  domain: string
  brandTokens: readonly string[]
}

export interface VisibilityComparePeriodInput {
  month: string
  since: string
  until: string
  runCount: number
  snapshots: VisibilityCompareSnapshotInput[]
  /** Advanced class populations reuse an answer once per class, with scoped Target attribution. */
  classSnapshots?: VisibilityCompareSnapshotInput[]
}

export interface ComputeVisibilityCompareInput {
  project: string
  queries: Array<{ id: string; query: string }>
  from: VisibilityComparePeriodInput
  to: VisibilityComparePeriodInput
  competitors: VisibilityCompareCompetitorInput[]
  /**
   * Project brand aliases, used to split the basket into branded and non-brand.
   * Share of voice is the metric this comparison leads with, so both share
   * figures (named and cited) read the non-brand class only: pooling branded
   * queries in would make a month whose basket gained a branded query look
   * like a month that gained category share. On a project frame, empty means
   * no split was possible and both figures stay pooled, labelled `pooled`; a
   * frozen frame (`frozenClassification`) splits on each row's stored class
   * instead. `mention-rate` and `cited-rate` pool both classes on purpose
   * (`queryClass: 'all'`), kept for compatibility beside the class rates.
   */
  brandNames?: readonly string[]
  frozenClassification?: boolean
}

interface Attributed extends VisibilityCompareSnapshotInput {
  queryId: string // non-null after attribution
}

interface BasketPair {
  queryId: string
  provider: string
  cohortKey?: string
}

function basketPairKey(queryId: string, provider: string, cohortKey?: string): string {
  return JSON.stringify([queryId, provider, cohortKey ?? null])
}

/** Attribute snapshots to currently-tracked queries (drop the rest), restricted to the common query/provider-pair basket. */
function restrict(
  snapshots: VisibilityCompareSnapshotInput[],
  attribution: ReturnType<typeof buildQueryAttribution>,
  pairs: ReadonlyMap<string, BasketPair>,
): Attributed[] {
  const out: Attributed[] = []
  for (const snap of snapshots) {
    const resolved = resolveCurrentQuery(attribution, snap)
    if (!resolved) continue
    if (!pairs.has(basketPairKey(resolved.id, snap.provider, snap.cohortKey))) continue
    out.push({ ...snap, queryId: resolved.id })
  }
  return out
}

/** Distinct current-query ids and providers a period observed (pre-basket). */
function observed(
  snapshots: VisibilityCompareSnapshotInput[],
  attribution: ReturnType<typeof buildQueryAttribution>,
): { queryIds: Set<string>; providers: Set<string> } {
  const queryIds = new Set<string>()
  const providers = new Set<string>()
  for (const snap of snapshots) {
    const resolved = resolveCurrentQuery(attribution, snap)
    if (!resolved) continue
    queryIds.add(resolved.id)
    providers.add(snap.provider)
  }
  return { queryIds, providers }
}

/** Query/provider pairs a period observed on the given (common) queries. */
function observedPairs(
  snapshots: VisibilityCompareSnapshotInput[],
  attribution: ReturnType<typeof buildQueryAttribution>,
  queryIds: ReadonlySet<string>,
): Map<string, BasketPair> {
  const pairs = new Map<string, BasketPair>()
  for (const snap of snapshots) {
    const resolved = resolveCurrentQuery(attribution, snap)
    if (!resolved || !queryIds.has(resolved.id)) continue
    const pair = { queryId: resolved.id, provider: snap.provider, cohortKey: snap.cohortKey }
    pairs.set(basketPairKey(pair.queryId, pair.provider, pair.cohortKey), pair)
  }
  return pairs
}

function period(numerator: number, denominator: number): VisibilityCompareMetricPeriod {
  const ci = wilsonInterval(numerator, denominator)
  return {
    availability: denominator > 0 ? 'available' : 'no-observations',
    point: denominator > 0 ? Math.round((numerator / denominator) * 10000) / 10000 : null,
    ciLow: ci ? ci.low : null,
    ciHigh: ci ? ci.high : null,
    numerator,
    denominator,
  }
}

/** Keep observed project evidence without turning a project-only count into 100% share. */
function unavailableCompetitivePeriod(numerator: number): VisibilityCompareMetricPeriod {
  return {
    availability: 'no-competitive-frame',
    point: null,
    ciLow: null,
    ciHigh: null,
    numerator,
    denominator: 0,
  }
}

/** Two Wilson intervals overlap iff neither sits entirely beyond the other. */
function ciOverlap(a: VisibilityCompareMetricPeriod, b: VisibilityCompareMetricPeriod): boolean {
  if (a.ciLow === null || a.ciHigh === null || b.ciLow === null || b.ciHigh === null) return true
  return a.ciLow <= b.ciHigh && b.ciLow <= a.ciHigh
}

function metric(
  key: VisibilityCompareMetricKey,
  label: string,
  queryClass: VisibilityCompareMetric['queryClass'],
  driftRobust: boolean,
  from: VisibilityCompareMetricPeriod,
  to: VisibilityCompareMetricPeriod,
  continuityBlock: 'model-discontinuous' | 'model-unknown' | null,
): VisibilityCompareMetric {
  const verdict =
    continuityBlock ??
    (from.denominator === 0 || to.denominator === 0
      ? 'insufficient-data'
      : ciOverlap(from, to)
        ? 'within-noise'
        : 'moved')
  const direction =
    from.point === null || to.point === null
      ? null
      : to.point > from.point
        ? 'up'
        : to.point < from.point
          ? 'down'
          : 'flat'
  const rateRatio =
    from.point === null || from.point === 0 || to.point === null
      ? null
      : Math.round((to.point / from.point) * 100) / 100
  return { key, label, queryClass, driftRobust, from, to, rateRatio, direction, verdict }
}

/** Citation counts over a set of snapshots: what every citation figure reads. */
interface CitationCounts {
  total: number // snapshots whose source capture is complete (the citation denominator)
  cited: number // citationState === 'cited'
  /** Snapshots with incomplete source capture, excluded from every citation figure. */
  citationUnknown: number
  /**
   * Snapshots whose source capture completed but whose provider ran no retrieval
   * step (`retrievalStatus === 'not-used'`). They have zero cited domains by
   * construction, not as a miss, so they leave the cited denominator without
   * entering `citationUnknown` (which means "capture unknown", not "no search").
   */
  citationNotSearched: number
  /**
   * Snapshots whose engine returns no sources at all (`citationState` is
   * `not-measured`, a local model). Whether they cite anyone was never
   * measured, so they leave every citation figure; unlike `citationUnknown`
   * this is not a capture failure, and unlike `citationNotSearched` the engine
   * could never have cited. Their mention still counts.
   */
  citationNotMeasured: number
  competitorCited: number // sum over competitors of snapshots citing that competitor
}

/** Counts one period's snapshots contribute to every metric, over the basket. */
interface PeriodCounts extends CitationCounts {
  checked: number // answerMentioned is a boolean (the mention denominator)
  mentioned: number // answerMentioned === true
  /** The frame records capture completeness (Advanced); legacy rows are always complete. */
  citationEvidence: boolean
  queriesMentioned: number // distinct basket queries mentioned by >= 1 provider
  perProvider: Map<string, { checked: number; mentioned: number; cited: number }>
  mentionShare: { breakdown: { projectMentionSnapshots: number; competitorMentionSnapshots: number; perCompetitor: Array<{ domain: string; mentionSnapshots: number }> } }
  competitors: VisibilityStatsShareCompetitor[]
}

/** Raw provider model evidence; classification stays shared with analytics trends. */
function modelEvidenceOf(snaps: readonly Attributed[]): Map<string, Array<string | null>> {
  const evidence = new Map<string, Array<string | null>>()
  for (const snap of snaps) {
    const models = evidence.get(snap.provider) ?? []
    models.push(snap.model)
    evidence.set(snap.provider, models)
  }
  return evidence
}

/** How one snapshot counts toward the citation figures. */
type CitationOutcome = 'not-measured' | 'unknown' | 'no-retrieval' | 'cited' | 'not-cited'

function citationOutcome(snap: Attributed): CitationOutcome {
  // An answer whose engine returns no sources measured no citation at all,
  // and an incomplete source list proves neither a citation nor its
  // absence, for the project or a competitor: either way the row leaves
  // every citation figure, counted under its own reason.
  if (snap.citationState === CitationStates['not-measured']) return 'not-measured'
  if (snap.citationChecked === false) return 'unknown'
  // A no-search answer has complete capture and zero cited domains by
  // construction; it never had a chance to cite, so it is not a searched
  // miss and leaves the cited denominator (counted separately as
  // citationNotSearched). `unknown` detection stays in: an unobserved absence
  // must not be laundered into a proven no-search.
  if (snap.retrievalStatus === RetrievalStatuses['not-used']) return 'no-retrieval'
  return snap.citationState === CitationStates.cited ? 'cited' : 'not-cited'
}

/** Competitor hosts normalized once; a competitor with an unparseable domain contributes no cited match rather than throwing. */
function competitorHostsOf(competitors: readonly VisibilityCompareCompetitorInput[]): string[] {
  return competitors
    .map((c) => hostOf(c.domain))
    .filter((h): h is string => h !== null && h.length > 0)
}

function countCitations(snaps: readonly Attributed[], competitorHosts: readonly string[]): CitationCounts {
  const counts: CitationCounts = { total: 0, cited: 0, citationUnknown: 0, citationNotSearched: 0, citationNotMeasured: 0, competitorCited: 0 }
  for (const snap of snaps) {
    const outcome = citationOutcome(snap)
    if (outcome === 'not-measured') counts.citationNotMeasured += 1
    else if (outcome === 'unknown') counts.citationUnknown += 1
    else if (outcome === 'no-retrieval') counts.citationNotSearched += 1
    else counts.total += 1
    if (outcome === 'cited') counts.cited += 1
    if (outcome === 'not-measured' || outcome === 'unknown') continue
    // Competitor citation, per-snapshot per-competitor (mirrors buildMentionShare's
    // competitor counting: a snapshot citing two competitors adds two).
    if (snap.competitorCitations !== undefined) counts.competitorCited += snap.competitorCitations.length
    else if (competitorHosts.length > 0 && snap.citedDomains.length > 0) {
      const citedHosts = snap.citedDomains
        .map((d) => hostOf(d))
        .filter((h): h is string => h !== null && h.length > 0)
      for (const compHost of competitorHosts) {
        if (citedHosts.some((ch) => hostMatchesDomain(ch, compHost))) counts.competitorCited += 1
      }
    }
  }
  return counts
}

function countPeriod(
  snaps: Attributed[],
  competitors: VisibilityCompareCompetitorInput[],
  queryClassOf: (snap: Attributed) => QueryClass | null,
  classificationAvailable: boolean,
  projectMatcher: BrandAliasMatcher,
): PeriodCounts {
  let checked = 0
  let mentioned = 0
  const perProvider = new Map<string, { checked: number; mentioned: number; cited: number }>()
  const mentionedQueries = new Set<string>()

  for (const snap of snaps) {
    const isMentioned = snap.answerMentioned === true
    if (snap.answerMentioned === true || snap.answerMentioned === false) checked += 1
    if (isMentioned) {
      mentioned += 1
      mentionedQueries.add(snap.queryId)
    }
    const pp = perProvider.get(snap.provider) ?? { checked: 0, mentioned: 0, cited: 0 }
    if (snap.answerMentioned === true || snap.answerMentioned === false) pp.checked += 1
    if (isMentioned) pp.mentioned += 1
    if (citationOutcome(snap) === 'cited') pp.cited += 1
    perProvider.set(snap.provider, pp)
  }
  const citations = countCitations(snaps, competitorHostsOf(competitors))

  let mentionShare: PeriodCounts['mentionShare'] = buildMentionShare(
    snaps.map((s) => ({
      // Share uses current identity; named-rate counts above deliberately keep
      // their historical persisted-boolean semantics.
      projectMentioned: s.answerText
        ? countsAsMention(matcherMatchesText(projectMatcher, answerProseForMentions(s.answerText)), s.mentionIdentity)
        : s.answerMentioned === true,
      answerText: s.answerText,
      queryClass: queryClassOf(s),
    })),
    { competitors, classificationAvailable },
  )

  if (snaps.some(snapshot => snapshot.competitorMentions !== undefined)) {
    // Same scope as buildMentionShare: non-brand when classified, pooled (and
    // labelled pooled) only when nothing could be classified.
    const selected = snaps.filter(snapshot => (!classificationAvailable || queryClassOf(snapshot) === 'non-brand') && snapshot.answerMentioned !== null)
    // Same rows as buildMentionShare: named competitors only, most-named first.
    const perCompetitor = competitors.map(competitor => ({
      domain: competitor.domain,
      mentionSnapshots: selected.filter(snapshot => snapshot.competitorMentions?.includes(competitor.domain)).length,
    }))
      .filter(row => row.mentionSnapshots > 0)
      .sort((a, b) => b.mentionSnapshots - a.mentionSnapshots || compareText(a.domain, b.domain))
    mentionShare = { ...mentionShare, breakdown: { ...mentionShare.breakdown,
      projectMentionSnapshots: selected.filter(snapshot => snapshot.answerMentioned === true).length,
      competitorMentionSnapshots: perCompetitor.reduce((total, competitor) => total + competitor.mentionSnapshots, 0),
      perCompetitor,
    } }
  }

  return {
    checked,
    mentioned,
    ...citations,
    citationEvidence: snaps.some(snapshot => snapshot.citationChecked !== undefined),
    queriesMentioned: mentionedQueries.size,
    perProvider,
    mentionShare,
    competitors: mentionShare.breakdown.perCompetitor.map((c) => ({ domain: c.domain, mentions: c.mentionSnapshots })),
  }
}

function modelIds(evidence: ReturnType<typeof classifyModelEvidence>): string[] {
  if (evidence.status === 'known') return [evidence.model]
  if (evidence.status === 'mixed') return evidence.models
  return []
}

/**
 * Month-over-month AEO comparison — pure, deterministic, no I/O (mirrors the
 * `gbp-summary.ts` precedent). See `visibility-stats.ts` DTO comments for the
 * method the statistician panel scoped: SoV-led, basket-restricted, Wilson
 * intervals, CI-overlap verdict, drift-aware.
 */
export function computeVisibilityCompare(input: ComputeVisibilityCompareInput): VisibilityCompareDto {
  const attribution = buildQueryAttribution(input.queries)

  // Classify once against the CURRENT tracked text, so the same query lands in
  // the same class in both periods. Classifying each period against its own
  // snapshots would let a rename move a query between classes mid-comparison,
  // which is exactly the kind of basket churn this function exists to exclude.
  const classifier = compileQueryClassifier(input.brandNames ?? [])
  const classificationAvailable = input.frozenClassification === true || classifier !== null
  const queryTextById = new Map(input.queries.map((q) => [q.id, q.query]))
  const queryClassOf = (snap: Attributed): QueryClass | null =>
    input.frozenClassification ? snap.queryClass ?? null : classifier ? classifier.classify(queryTextById.get(snap.queryId) ?? snap.queryText) : null
  // Compiled once for every answer and matched against the answer's prose;
  // same identity rule as `determineAnswerMentioned(text, brandNames, [])`.
  const projectMatcher = compileBrandAliases(input.brandNames ?? [])

  const fromObs = observed(input.from.snapshots, attribution)
  const toObs = observed(input.to.snapshots, attribution)

  // BASKET: only query/provider PAIRS observed in BOTH periods are compared.
  // Intersecting query ids and provider names separately would still admit a
  // provider on different queries in each month, making coverage churn look
  // like a visibility move.
  const queriesObservedBoth = new Set([...fromObs.queryIds].filter((q) => toObs.queryIds.has(q)))
  const fromPairs = observedPairs(input.from.snapshots, attribution, queriesObservedBoth)
  const toPairs = observedPairs(input.to.snapshots, attribution, queriesObservedBoth)
  const pairsBoth = new Map([...fromPairs].filter(([key]) => toPairs.has(key)))
  const candidateProviders = new Set([...pairsBoth.values()].map((pair) => pair.provider))
  // The pre-continuity basket decides which providers stay comparable, and that
  // gate reads model evidence only. Its answers are matched once, below.
  const fromCandidateModels = modelEvidenceOf(restrict(input.from.snapshots, attribution, pairsBoth))
  const toCandidateModels = modelEvidenceOf(restrict(input.to.snapshots, attribution, pairsBoth))
  const continuityProviders = [...candidateProviders]
    .sort((a, b) => a.localeCompare(b))
    .map((provider) => {
      return { provider, ...compareModelContinuity(
        fromCandidateModels.get(provider) ?? [],
        toCandidateModels.get(provider) ?? [],
      ) }
    })
  const providersBoth = new Set(
    continuityProviders.filter((provider) => provider.status === 'included').map((provider) => provider.provider),
  )
  const continuityStatus: VisibilityCompareContinuityStatus =
    candidateProviders.size === 0
      ? 'insufficient-data'
      : providersBoth.size > 0
        ? 'comparable'
        : continuityProviders.every((provider) => provider.status === 'model-unknown')
          ? 'model-unknown'
          : 'model-discontinuous'
  const continuityBlock: 'model-discontinuous' | 'model-unknown' | null =
    continuityStatus === 'model-discontinuous' || continuityStatus === 'model-unknown'
      ? continuityStatus
      : null
  const comparedPairs = new Map([...pairsBoth].filter(([, pair]) => providersBoth.has(pair.provider)))
  const queriesBoth = new Set([...comparedPairs.values()].map((pair) => pair.queryId))
  const excludedProviders = [...new Set([...fromObs.providers, ...toObs.providers])]
    .filter((p) => !providersBoth.has(p))
    .sort((a, b) => a.localeCompare(b))

  const fromSnaps = restrict(input.from.snapshots, attribution, comparedPairs)
  const toSnaps = restrict(input.to.snapshots, attribution, comparedPairs)

  const fromCounts = countPeriod(fromSnaps, input.competitors, queryClassOf, classificationAvailable, projectMatcher)
  const toCounts = countPeriod(toSnaps, input.competitors, queryClassOf, classificationAvailable, projectMatcher)

  const fromClassSnaps = input.from.classSnapshots === undefined ? fromSnaps : restrict(input.from.classSnapshots, attribution, comparedPairs)
  const toClassSnaps = input.to.classSnapshots === undefined ? toSnaps : restrict(input.to.classSnapshots, attribution, comparedPairs)
  // Frozen share of voice reads each row's stored Target mention, never answer text.
  const noProjectMatcher = compileBrandAliases([])
  const fromShareCounts = input.frozenClassification ? countPeriod(fromClassSnaps, input.competitors, queryClassOf, true, noProjectMatcher) : fromCounts
  const toShareCounts = input.frozenClassification ? countPeriod(toClassSnaps, input.competitors, queryClassOf, true, noProjectMatcher) : toCounts

  const shareCounts = (c: PeriodCounts): { proj: number; comp: number } => ({
    proj: c.mentionShare.breakdown.projectMentionSnapshots,
    comp: c.mentionShare.breakdown.competitorMentionSnapshots,
  })
  const fromShare = shareCounts(fromShareCounts)
  const toShare = shareCounts(toShareCounts)

  // Frames that record capture completeness say how many rows each citation
  // figure had to leave out; legacy frames are complete by construction. Any
  // frame says how many rows came from engines that return no sources.
  const citationPeriod = (c: CitationCounts & Pick<PeriodCounts, 'citationEvidence'>, value: VisibilityCompareMetricPeriod): VisibilityCompareMetricPeriod => {
    const measured = c.citationNotMeasured > 0 ? { ...value, excludedNotMeasured: c.citationNotMeasured } : value
    return c.citationEvidence
      ? { ...measured, excludedUnknown: c.citationUnknown, ...(c.citationNotSearched > 0 ? { excludedNoRetrieval: c.citationNotSearched } : {}) }
      : measured
  }

  // Both share figures read the same answers: the non-brand class when the
  // basket could be classified, every answer (labelled pooled) only when it
  // could not. A branded query names the project, so engines name it and cite
  // its own site; pooling those answers in would count brand recall as
  // category share. A frozen frame reads its class rows.
  const shareRows = (snaps: Attributed[], classSnaps: Attributed[]): Attributed[] => {
    const rows = input.frozenClassification ? classSnaps : snaps
    return classificationAvailable ? rows.filter((snapshot) => queryClassOf(snapshot) === 'non-brand') : rows
  }
  const fromShareRows = shareRows(fromSnaps, fromClassSnaps)
  const toShareRows = shareRows(toSnaps, toClassSnaps)
  // A share needs a competitive frame. A project-frame row tracks the
  // project's competitors; a frozen row tracks its Targets' competitors, and
  // `input.competitors` is every row's union, so a class whose rows track
  // none has no frame even when the other class's rows do. With no rows at
  // all, the share reports no observations instead.
  const competitiveFrame = (rows: readonly Attributed[]): boolean => input.competitors.length > 0
    && (rows.length === 0 || rows.some((row) => row.competitorDomains === undefined || row.competitorDomains.length > 0))

  // The frame, not the class, says whether capture completeness is recorded.
  const competitorHosts = competitorHostsOf(input.competitors)
  const citedShareCounts = (counts: PeriodCounts, rows: readonly Attributed[]) =>
    ({ ...countCitations(rows, competitorHosts), citationEvidence: counts.citationEvidence })
  const fromCitedShare = citedShareCounts(fromCounts, fromShareRows)
  const toCitedShare = citedShareCounts(toCounts, toShareRows)

  const metrics: VisibilityCompareMetric[] = [
    metric(
      'mention-share-of-voice',
      'Named share of voice',
      classificationAvailable ? 'non-brand' : 'pooled',
      true,
      competitiveFrame(fromShareRows)
        ? period(fromShare.proj, fromShare.proj + fromShare.comp)
        : unavailableCompetitivePeriod(fromShare.proj),
      competitiveFrame(toShareRows)
        ? period(toShare.proj, toShare.proj + toShare.comp)
        : unavailableCompetitivePeriod(toShare.proj),
      continuityBlock,
    ),
    // Share of voice is undefined without a competitive frame
    // (`competitiveFrame`): with no competitor tracked for the answers it
    // reads, the denominator degenerates to the project's own count and the
    // metric would fabricate a 100%. Both share metrics report
    // no-competitive-frame instead -> insufficient-data.
    metric(
      'cited-share-of-voice',
      'Cited share of voice',
      classificationAvailable ? 'non-brand' : 'pooled',
      true,
      citationPeriod(fromCitedShare, competitiveFrame(fromShareRows)
        ? period(fromCitedShare.cited, fromCitedShare.cited + fromCitedShare.competitorCited)
        : unavailableCompetitivePeriod(fromCitedShare.cited)),
      citationPeriod(toCitedShare, competitiveFrame(toShareRows)
        ? period(toCitedShare.cited, toCitedShare.cited + toCitedShare.competitorCited)
        : unavailableCompetitivePeriod(toCitedShare.cited)),
      continuityBlock,
    ),
    metric(
      'mention-rate',
      'Named rate',
      'all',
      false,
      period(fromCounts.mentioned, fromCounts.checked),
      period(toCounts.mentioned, toCounts.checked),
      continuityBlock,
    ),
    metric(
      'cited-rate',
      'Cited rate',
      'all',
      false,
      citationPeriod(fromCounts, period(fromCounts.cited, fromCounts.total)),
      citationPeriod(toCounts, period(toCounts.cited, toCounts.total)),
      continuityBlock,
    ),
  ]

  const classPeriod = (snapshots: Attributed[], queryClass: QueryClass, signal: 'mention' | 'cited'): VisibilityCompareMetricPeriod => {
    if (!classificationAvailable) return { ...period(0, 0), availability: 'classification-unavailable' }
    // A row whose Targets are all mention-ineligible has no mention signal at
    // all; it is not an unknown one.
    const selected = snapshots.filter(snapshot => queryClassOf(snapshot) === queryClass
      && (signal === 'cited' || snapshot.mentionApplicable !== false))
    // An answer whose engine returns no sources is reported apart from an
    // unknown one: it is a property of the engine, not a capture failure.
    const notMeasured = signal === 'cited'
      ? selected.filter(snapshot => snapshot.citationState === CitationStates['not-measured']).length
      : 0
    // So is an answer written without a web search, as the pooled cited rate
    // counts it: it never had a chance to cite. An incomplete source list
    // stays unknown even then, as in `countPeriod`.
    const noRetrieval = signal === 'cited'
      ? selected.filter(snapshot => snapshot.citationState !== CitationStates['not-measured']
        && snapshot.citationChecked !== false
        && snapshot.retrievalStatus === RetrievalStatuses['not-used']).length
      : 0
    const checked = selected.filter(snapshot => signal === 'mention'
      ? typeof snapshot.answerMentioned === 'boolean'
      : snapshot.citationState !== CitationStates['not-measured']
        && snapshot.citationChecked !== false
        && snapshot.retrievalStatus !== RetrievalStatuses['not-used'])
    const numerator = checked.filter(snapshot => signal === 'mention'
      ? snapshot.answerMentioned === true
      : snapshot.citationState === CitationStates.cited).length
    return {
      ...period(numerator, checked.length),
      excludedUnknown: selected.length - checked.length - notMeasured - noRetrieval,
      ...(notMeasured > 0 ? { excludedNotMeasured: notMeasured } : {}),
      ...(noRetrieval > 0 ? { excludedNoRetrieval: noRetrieval } : {}),
    }
  }
  for (const queryClass of ['branded', 'non-brand'] as const) {
    for (const signal of ['mention', 'cited'] as const) {
      metrics.push(metric(
        `${signal}-rate-${queryClass}`,
        signal === 'mention' ? 'Mention rate' : 'Cited rate',
        queryClass,
        false,
        classPeriod(fromClassSnaps, queryClass, signal),
        classPeriod(toClassSnaps, queryClass, signal),
        continuityBlock,
      ))
    }
  }

  // Model changes are reported over the pre-continuity pair basket so a
  // discontinuous provider remains visible even though it is excluded from the
  // directional metrics.
  const modelChanges = [...candidateProviders]
    .sort((a, b) => a.localeCompare(b))
    .map((provider) => {
      const fromModels = modelIds(classifyModelEvidence(fromCandidateModels.get(provider) ?? []))
      const toModels = modelIds(classifyModelEvidence(toCandidateModels.get(provider) ?? []))
      return { provider, fromModels, toModels }
    })
    .filter(
      (c) =>
        c.fromModels.length > 0 &&
        c.toModels.length > 0 &&
        JSON.stringify(c.fromModels) !== JSON.stringify(c.toModels),
    )

  const byProvider: VisibilityCompareProviderRow[] = [...providersBoth]
    .sort((a, b) => a.localeCompare(b))
    .map((provider) => ({
      provider,
      from: fromCounts.perProvider.get(provider) ?? { checked: 0, mentioned: 0, cited: 0 },
      to: toCounts.perProvider.get(provider) ?? { checked: 0, mentioned: 0, cited: 0 },
    }))

  return {
    project: input.project,
    from: {
      month: input.from.month,
      since: input.from.since,
      until: input.from.until,
      runCount: input.from.runCount,
      lowRunCount: input.from.runCount < VISIBILITY_COMPARE_MIN_RUNS,
    },
    to: {
      month: input.to.month,
      since: input.to.since,
      until: input.to.until,
      runCount: input.to.runCount,
      lowRunCount: input.to.runCount < VISIBILITY_COMPARE_MIN_RUNS,
    },
    basket: {
      queryCount: queriesBoth.size,
      excludedFromOnly: [...fromObs.queryIds].filter((q) => !queriesBoth.has(q)).length,
      excludedToOnly: [...toObs.queryIds].filter((q) => !queriesBoth.has(q)).length,
      providers: [...providersBoth].sort((a, b) => a.localeCompare(b)),
      excludedProviders,
    },
    metrics,
    queriesMentioned: {
      from: { count: fromCounts.queriesMentioned, of: queriesBoth.size },
      to: { count: toCounts.queriesMentioned, of: queriesBoth.size },
    },
    byProvider,
    modelChanges,
    continuity: {
      status: continuityStatus,
      comparedProviders: [...providersBoth].sort((a, b) => a.localeCompare(b)),
      providers: continuityProviders,
    },
    competitors: { from: fromShareCounts.competitors, to: toShareCounts.competitors },
  }
}
