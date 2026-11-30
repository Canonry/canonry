/**
 * Pure, frozen-definition visibility report reader.
 *
 * Database and Fastify code deliberately stay out of this module. A caller
 * supplies each candidate run with the definition it actually used, which is
 * what prevents a material plan publication from relabelling an older run with
 * the active assignment graph.
 */

import { createHash } from 'node:crypto'
import {
  rateOverChecked,
  RetrievalStatuses,
  rateOverCheckedAnswers,
  visibilityReportResponseSchema,
  VisibilityReportScopeErrorReasons,
  type RetrievalStatus,
  type VisibilityReportComparedRun,
  type VisibilityReportComparison,
  type VisibilityReportComparisonUnavailableReason,
  type VisibilityReportLocationSelection,
  type VisibilityReportCompetitorAvailability,
  type VisibilityReportPopulationClass,
  type VisibilityReportProvenance,
  type VisibilityReportQueryRow,
  type VisibilityReportRate,
  type VisibilityReportRateChange,
  type VisibilityReportResponse,
  type VisibilityReportScopeErrorDetails,
  type VisibilityReportScopeKind,
  type VisibilityReportScopeOption,
  compareText,
  normalizeIdentityText as normalizeText,
  sortedUnique,
} from '@canonry/canonry-contracts'

export interface VisibilityReportTargetInput {
  id: string
  label: string
  /** Aliasless Properties are not a 0% mention result. */
  mentionEligible: boolean
}

export interface VisibilityReportGroupInput {
  id: string
  label: string
  targetKeys: readonly string[]
}

/** One expected provider answer. Multiple target edges may reuse it. */
export interface VisibilityReportSlotInput {
  id: string
  executionId: string
  queryKey: string
  queryId: string | null
  query: string
  provider: string
  location: string | null
}

/**
 * An assignment/node edge. `marketKeys` is populated only from a frozen
 * `reportingScopes[].usageEdges` triple — never inferred from target membership.
 */
export interface VisibilityReportEdgeInput {
  id: string
  executionId: string
  targetKey: string
  queryId: string | null
  queryClass: VisibilityReportPopulationClass
  groupKeys: readonly string[]
  marketKeys: readonly string[]
  competitorDomains: readonly string[]
}

/** Stored answer evidence for an expected slot. Absence means the slot did not answer. */
export interface VisibilityReportObservationInput {
  slotId: string
  answerId: string
  /** Provider-disclosed served model; null is evidence missing, not a default. */
  model: string | null
  answerText: string | null
  /** A persisted legacy mention boolean can be complete even where answer text was not retained. */
  mentionComplete?: boolean
  mentionedTargetKeys: readonly string[]
  /** Per-Property unresolved identity; does not erase another Property's known mention. */
  unknownMentionTargetKeys?: readonly string[]
  citedTargetKeys: readonly string[]
  citationComplete: boolean
  /**
   * False when the answer's engine returns no sources (a local model with no
   * web access): whether it cites a Property was never measured. Such an
   * answer is in no citation figure and is never "sources partly saved".
   * Absent means measured.
   */
  citationMeasured?: boolean
  /** Whether the provider ran a retrieval step; null for legacy frames that never recorded it. */
  retrievalStatus?: RetrievalStatus | null
  competitorMentionDomains: readonly string[]
  competitorCitationDomains: readonly string[]
  /** Stored named alternatives from this answer, never promoted into a rate. */
  observedCompetitorNames: readonly string[]
  sources: readonly string[]
  createdAt: string
}

/** One immutable definition reconstructed from one run's frozen inputs. */
export interface VisibilityReportDefinitionInput {
  revision: number | null
  provenance: VisibilityReportProvenance
  scopeOptions: readonly VisibilityReportScopeOption[]
  targets: readonly VisibilityReportTargetInput[]
  groups: readonly VisibilityReportGroupInput[]
  /** Frozen competitor identity exists for this definition (including an intentionally empty set). */
  competitorAvailability: VisibilityReportCompetitorAvailability
  slots: readonly VisibilityReportSlotInput[]
  edges: readonly VisibilityReportEdgeInput[]
}

export interface VisibilityReportRunInput {
  id: string
  createdAt: string
  completedAt: string | null
  state: 'measured' | 'partial'
  /** Probe and research work must not enter official report selection. */
  probe: boolean
  /** A spot check measured a slice of the plan; it never compares against a whole-project sweep. */
  scoped: boolean
  definition: VisibilityReportDefinitionInput
  /** Immutable plan version id, or a simple-run semantic id when available. */
  definitionId: string | null
  /** Prior ids in this revision's label-only comparable chain (#1062). */
  comparableDefinitionIds: readonly string[]
  /** Exact provider/model series identity; null means continuity cannot claim a model match. */
  modelFingerprint: string | null
  observations: readonly VisibilityReportObservationInput[]
}

export interface VisibilityReportReaderSelection {
  queryClass: 'branded' | 'non-brand' | 'unknown' | 'all'
  scope: VisibilityReportScopeKind
  scopeKey?: string
  /** Exact frozen reporting-scope selection layered onto the primary scope. */
  marketKey?: string
  provider?: string
  model?: string
  location: VisibilityReportLocationSelection
  from?: string
  to?: string
  runId?: string
  queryKey?: string
  queryId?: string
  /** Query-list-only refinement. */
  search?: string
  cursor?: string
  limit: number
}

/**
 * The eligible whole-project sweep immediately before the selected run. The
 * caller finds it without the report's date window, run pin, or revision.
 */
export type VisibilityReportPreviousRunInput =
  | { run: VisibilityReportRunInput }
  /** A predecessor whose plan has no frozen definition to compare, such as schema v1. */
  | { incomparable: VisibilityReportComparedRun }
  /**
   * A predecessor the caller could not read: a parse error, a missing
   * definition, or a malformed snapshot. The report still loads, and no
   * population carries `comparison`.
   */
  | { unreadable: true }

export interface VisibilityReportReaderInput {
  mode: 'simple' | 'advanced'
  /** Current active advanced revision, if one exists. */
  activeRevision: number | null
  /** Frozen assignment count the current plan has not yet measured. */
  pendingAssignmentCount: number
  selection: VisibilityReportReaderSelection
  /** Used for no-run responses; a selected historical run always supplies its own definition. */
  activeDefinition: VisibilityReportDefinitionInput
  /** Default selected run when a compatible label-only chain beats unrelated history. */
  preferredRunId?: string
  runs: readonly VisibilityReportRunInput[]
  /**
   * Omit to leave `comparison` off every population, as an unreadable
   * predecessor does. `null` means the selected run has no eligible
   * predecessor to compare.
   */
  previous?: VisibilityReportPreviousRunInput | null
}

export class VisibilityReportCursorError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VisibilityReportCursorError'
  }
}

export class VisibilityReportScopeError extends Error {
  /** Set only when the selected scope or market key is absent from the frozen definition. */
  readonly details?: VisibilityReportScopeErrorDetails

  constructor(message: string, details?: VisibilityReportScopeErrorDetails) {
    super(message)
    this.name = 'VisibilityReportScopeError'
    this.details = details
  }
}

interface Candidate {
  run: VisibilityReportRunInput
  slot: VisibilityReportSlotInput
  edges: VisibilityReportEdgeInput[]
  observation: VisibilityReportObservationInput | null
}

interface ScopeResolution {
  option: VisibilityReportScopeOption
  market?: VisibilityReportScopeOption
  edgeIds: Set<string>
}

interface CursorEnvelope {
  v: 1
  kind: 'queries' | 'evidence'
  queryClass: VisibilityReportPopulationClass
  key: string
  fingerprint: string
}

const ALL_CLASSES: readonly VisibilityReportPopulationClass[] = ['branded', 'non-brand', 'unknown']

export function locationMatches(location: string | null, selected: VisibilityReportLocationSelection): boolean {
  if (selected.kind === 'all') return true
  if (selected.kind === 'none') return location === null
  return location !== null && normalizeText(location) === normalizeText(selected.value)
}

function selectedClasses(value: VisibilityReportReaderSelection['queryClass']): readonly VisibilityReportPopulationClass[] {
  return value === 'all' ? ALL_CLASSES : [value]
}

function unavailable(reason: 'no-population' | 'incomplete' | 'evidence-incomplete' | 'identity-ambiguous' | 'not-applicable' | 'citation-not-measured'): VisibilityReportRate {
  return { numerator: null, denominator: null, rate: null, reason }
}

function rate(values: readonly (boolean | null)[], expected: number, unknownReason: 'evidence-incomplete' | 'identity-ambiguous' = 'evidence-incomplete'): VisibilityReportRate {
  if (expected === 0) return unavailable('no-population')
  if (values.length !== expected) return unavailable('incomplete')
  if (values.some(value => value === null)) return unavailable(unknownReason)
  const denominator = values.length
  if (denominator === 0) return unavailable('no-population')
  const numerator = values.filter(Boolean).length
  return { numerator, denominator, rate: numerator / denominator }
}

function scopeResolution(
  definition: VisibilityReportDefinitionInput,
  selection: VisibilityReportReaderSelection,
): ScopeResolution {
  const project = definition.scopeOptions.find(option => option.kind === 'project')
  if (!project) throw new VisibilityReportScopeError('Frozen definition has no project scope.')

  let option = project
  let edgeIds: Set<string>
  if (selection.scope === 'project') {
    edgeIds = new Set(definition.edges.map(edge => edge.id))
  } else {
    const key = selection.scopeKey
    if (!key) throw new VisibilityReportScopeError(`${selection.scope} scope requires a scope key.`)
    const scoped = definition.scopeOptions.find(candidate => candidate.kind === selection.scope && candidate.id === key)
    if (!scoped) throw new VisibilityReportScopeError(`${selection.scope} scope "${key}" is not in this frozen definition.`, { reason: VisibilityReportScopeErrorReasons['retired-scope'], kind: selection.scope, key })
    option = scoped
    if (selection.scope === 'property') {
      edgeIds = new Set(definition.edges.filter(edge => edge.targetKey === key).map(edge => edge.id))
    } else if (selection.scope === 'group') {
      const group = definition.groups.find(candidate => candidate.id === key)
      if (!group) throw new VisibilityReportScopeError(`Group "${key}" is not in this frozen definition.`, { reason: VisibilityReportScopeErrorReasons['retired-scope'], kind: 'group', key })
      const targetKeys = new Set(group.targetKeys)
      edgeIds = new Set(definition.edges.filter(edge => targetKeys.has(edge.targetKey)).map(edge => edge.id))
    } else {
      // A market scope selects only exact frozen triples. A Target that has an
      // Alpha and a Beta node does not let Alpha borrow Beta by target membership.
      edgeIds = new Set(definition.edges.filter(edge => edge.marketKeys.includes(key)).map(edge => edge.id))
    }
  }

  if (selection.scope === 'market' && selection.marketKey !== undefined) {
    throw new VisibilityReportScopeError('marketKey is not valid for market scope.')
  }
  const marketKey = selection.scope === 'market' ? selection.scopeKey : selection.marketKey
  if (marketKey === undefined) return { option, edgeIds }
  const market = definition.scopeOptions.find(candidate => candidate.kind === 'market' && candidate.id === marketKey)
  if (!market) throw new VisibilityReportScopeError(`Market "${marketKey}" is not in this frozen definition.`, { reason: VisibilityReportScopeErrorReasons['retired-market'], kind: 'market', key: marketKey })
  return {
    option,
    market,
    edgeIds: new Set(definition.edges
      .filter(edge => edgeIds.has(edge.id) && edge.marketKeys.includes(marketKey))
      .map(edge => edge.id)),
  }
}

/**
 * The Property population comes from the frozen scope itself, not only from
 * edges that happened to have the selected class/filter. Otherwise a
 * non-brand report would silently drop Properties with no non-brand work and
 * make its outcome denominator look measured.
 */
function scopeTargetKeys(
  definition: VisibilityReportDefinitionInput,
  selection: VisibilityReportReaderSelection,
): string[] {
  const resolution = scopeResolution(definition, selection)
  if (resolution.market !== undefined) return sortedUnique(definition.edges
    .filter(edge => resolution.edgeIds.has(edge.id))
    .map(edge => edge.targetKey))
  if (selection.scope === 'project') return definition.targets.map(target => target.id).sort(compareText)
  if (selection.scope === 'property') return [resolution.option.id]
  if (selection.scope === 'group') {
    const group = definition.groups.find(candidate => candidate.id === resolution.option.id)
    if (!group) throw new VisibilityReportScopeError(`Group "${resolution.option.id}" is not in this frozen definition.`, { reason: VisibilityReportScopeErrorReasons['retired-scope'], kind: 'group', key: resolution.option.id })
    return [...group.targetKeys].sort(compareText)
  }
  return sortedUnique(definition.edges
    .filter(edge => resolution.edgeIds.has(edge.id))
    .map(edge => edge.targetKey))
}

function observationIndex(run: VisibilityReportRunInput): Map<string, VisibilityReportObservationInput> {
  const index = new Map<string, VisibilityReportObservationInput>()
  for (const observation of run.observations) {
    if (index.has(observation.slotId)) throw new Error(`Duplicate visibility observation for slot ${observation.slotId}`)
    index.set(observation.slotId, observation)
  }
  return index
}

function candidatesFor(
  run: VisibilityReportRunInput,
  selection: VisibilityReportReaderSelection,
  queryClass: VisibilityReportPopulationClass,
): { resolution: ScopeResolution; candidates: Candidate[] } {
  const resolution = scopeResolution(run.definition, selection)
  const slotsByExecution = new Map<string, VisibilityReportSlotInput[]>()
  const slotsById = new Map<string, VisibilityReportSlotInput>()
  for (const slot of run.definition.slots) {
    if (slotsById.has(slot.id)) throw new Error(`Duplicate visibility slot ${slot.id}`)
    slotsById.set(slot.id, slot)
    const slots = slotsByExecution.get(slot.executionId) ?? []
    slots.push(slot)
    slotsByExecution.set(slot.executionId, slots)
  }
  const observations = observationIndex(run)
  const bySlot = new Map<string, VisibilityReportEdgeInput[]>()
  for (const edge of run.definition.edges) {
    if (!resolution.edgeIds.has(edge.id) || edge.queryClass !== queryClass) continue
    const slots = slotsByExecution.get(edge.executionId)
    if (!slots || slots.length === 0) throw new Error(`Frozen usage edge ${edge.id} has no execution slot`)
    for (const slot of slots) {
      if (edge.queryId !== null && slot.queryId !== null && edge.queryId !== slot.queryId) {
        throw new Error(`Frozen usage edge ${edge.id} has a mismatched query id`)
      }
      const list = bySlot.get(slot.id) ?? []
      list.push(edge)
      bySlot.set(slot.id, list)
    }
  }

  const provider = selection.provider === undefined ? undefined : normalizeText(selection.provider)
  const model = selection.model === undefined ? undefined : normalizeText(selection.model)
  const candidates: Candidate[] = []
  for (const [slotId, edges] of bySlot) {
    const slot = slotsById.get(slotId)
    if (!slot) throw new Error(`Frozen slot ${slotId} disappeared during reconstruction`)
    const observation = observations.get(slot.id) ?? null
    if (provider !== undefined && normalizeText(slot.provider) !== provider) continue
    if (!locationMatches(slot.location, selection.location)) continue
    // A model filter is evidence-only. An absent served model cannot be treated
    // as a match for the requested adapter model.
    if (model !== undefined && (observation === null || observation.model === null || normalizeText(observation.model) !== model)) continue
    candidates.push({ run, slot, edges, observation })
  }
  return { resolution, candidates }
}

function targetMap(definition: VisibilityReportDefinitionInput): ReadonlyMap<string, VisibilityReportTargetInput> {
  return new Map(definition.targets.map(target => [target.id, target]))
}

function targetValues(
  candidate: Candidate,
  targets: ReadonlyMap<string, VisibilityReportTargetInput>,
  targetKey?: string,
): {
  mention: boolean | null
  citation: boolean | null
  mentionUnavailableReason?: 'identity-ambiguous'
} {
  const targetKeys = targetKey === undefined
    ? [...new Set(candidate.edges.map(edge => edge.targetKey))]
    : [targetKey]
  const eligible = targetKeys.filter(key => targets.get(key)?.mentionEligible === true)
  const observation = candidate.observation
  // An engine with no sources measured no citation, whatever the capture flag says.
  const citation = observation?.citationMeasured === false
    ? null
    : observation && targetKeys.some(key => observation.citedTargetKeys.includes(key))
      ? true
      : observation?.citationComplete && targetKeys.length > 0 ? false : null
  const mentionComplete = observation !== null && (observation.mentionComplete ?? observation.answerText !== null)
  if (!observation || !mentionComplete || eligible.length === 0) {
    return {
      mention: null,
      citation,
    }
  }
  if (eligible.some(key => observation.mentionedTargetKeys.includes(key))) return { mention: true, citation }
  if (eligible.some(key => observation.unknownMentionTargetKeys?.includes(key))) {
    return { mention: null, citation, mentionUnavailableReason: 'identity-ambiguous' }
  }
  return { mention: false, citation }
}

/**
 * One answer's citation for the monthly comparison population, which keeps the
 * per-answer unknown and counts it itself (`excludedUnknown`). An answer with
 * incomplete capture is null here even when it carried a captured positive.
 * Aggregate rates use `citationRate`.
 */
function citationForCoverage(candidate: Candidate, targets: ReadonlyMap<string, VisibilityReportTargetInput>): boolean | null {
  return candidate.observation?.citationComplete ? targetValues(candidate, targets).citation : null
}

/**
 * Citation coverage over the answers whose source-link capture is complete.
 *
 * A MISSING answer (no saved observation for an expected slot) withholds the
 * rate as `evidence-incomplete`. A SAVED answer whose capture is incomplete is
 * different: it leaves BOTH the numerator and the denominator and is counted
 * in `unchecked`, even when it carried a captured positive, since counting only
 * the positives would bias the rate up. A population with no checked answer
 * at all stays unavailable as `evidence-incomplete`. `isCited` reads one
 * checked answer; a null from it withholds the rate.
 *
 * A saved answer the provider wrote with no web search leaves the cited
 * denominator for the same reason: it cites nothing by construction, so it is
 * not a searched miss. It is counted beside the rate as `excludedNoRetrieval`
 * and stays in the mention denominator, since brand recall does not need
 * search. Only an explicit `not-used` leaves: legacy rows that never recorded
 * a retrieval status stay in the denominator.
 *
 * Simple runs mark every saved answer complete: their citation state comes
 * from stored cited domains, not URL capture, so this never excludes one.
 */
function citationRate(candidates: readonly Candidate[], isCited: (candidate: Candidate) => boolean | null): VisibilityReportRate {
  if (candidates.length === 0) return unavailable('no-population')
  const eligible = candidates.filter(candidate => candidate.observation?.retrievalStatus !== RetrievalStatuses['not-used'])
  const excludedNoRetrieval = candidates.length - eligible.length
  let numerator = 0
  let unchecked = 0
  let citationNotMeasured = 0
  for (const candidate of eligible) {
    if (candidate.observation === null) return unavailable('evidence-incomplete')
    // No sources returned: never a miss, and never "partly saved" either.
    if (candidate.observation.citationMeasured === false) {
      citationNotMeasured++
      continue
    }
    if (!candidate.observation.citationComplete) {
      unchecked++
      continue
    }
    const cited = isCited(candidate)
    if (cited === null) return unavailable('evidence-incomplete')
    if (cited) numerator++
  }
  return rateOverCheckedAnswers(numerator, candidates.length, { unchecked, citationNotMeasured, excludedNoRetrieval })
    ?? unavailable(citationNotMeasured === candidates.length ? 'citation-not-measured' : 'evidence-incomplete')
}

function targetCitationRate(
  candidates: readonly Candidate[],
  targets: ReadonlyMap<string, VisibilityReportTargetInput>,
  targetKey?: string,
): VisibilityReportRate {
  return citationRate(candidates, candidate => targetValues(candidate, targets, targetKey).citation)
}

/**
 * Mention coverage over the answers whose identity could be resolved.
 *
 * An unattributable answer (`mentionUnavailableReason: 'identity-ambiguous'`)
 * leaves BOTH the numerator and the denominator and is counted in
 * `unattributed`; it is never read as not mentioned. Any other missing mention
 * signal still withholds the rate, and a population with no attributable
 * answer at all stays unavailable as `identity-ambiguous`.
 */
function mentionRate(candidates: readonly Candidate[], targets: ReadonlyMap<string, VisibilityReportTargetInput>, targetKey?: string): VisibilityReportRate {
  const values = candidates.map(candidate => targetValues(candidate, targets, targetKey))
  if (values.length === 0) return unavailable('no-population')
  let numerator = 0
  let unattributed = 0
  for (const value of values) {
    if (value.mention === true) numerator++
    else if (value.mention === null) {
      if (value.mentionUnavailableReason !== 'identity-ambiguous') return unavailable('evidence-incomplete')
      unattributed++
    }
  }
  return rateOverChecked(numerator, values.length, unattributed, 'unattributed') ?? unavailable('identity-ambiguous')
}

function answered(candidate: Candidate): boolean {
  return candidate.observation !== null
}

function candidateKey(candidate: Candidate): string {
  return `${candidate.run.id}\u0000${candidate.slot.id}`
}

function selectedTargetKeys(candidates: readonly Candidate[]): string[] {
  return sortedUnique(candidates.flatMap(candidate => candidate.edges.map(edge => edge.targetKey)))
}

function targetMetrics(
  candidates: readonly Candidate[],
  targets: ReadonlyMap<string, VisibilityReportTargetInput>,
  targetKey: string,
): { mentionCoverage: VisibilityReportRate; citationCoverage: VisibilityReportRate } {
  const own = candidates.filter(candidate => candidate.edges.some(edge => edge.targetKey === targetKey))
  return {
    mentionCoverage: mentionRate(own, targets, targetKey),
    citationCoverage: targetCitationRate(own, targets, targetKey),
  }
}

function targetPresence(
  candidates: readonly Candidate[],
  targets: ReadonlyMap<string, VisibilityReportTargetInput>,
  targetKey: string,
) {
  const scoped = candidates.filter(candidate => candidate.edges.some(edge => edge.targetKey === targetKey))
  const values = scoped.map(candidate => targetValues(candidate, targets, targetKey))
  // Reach asks whether any answer establishes the signal. An uncertain second
  // answer changes coverage, but cannot erase an already verified occurrence.
  // An answer with incomplete source capture is such an uncertain answer, and
  // as in the rate (`unchecked`) its captured links are not counted either: with
  // no citation seen on a checked answer the Property's citation outcome is
  // unknown (`notMeasured`), never "not cited", matching the kernel's outcomes.
  // An answer whose engine returns no sources says nothing about citation, so
  // it is dropped here rather than read as unknown: one checked answer next to
  // it still decides the Property's citation outcome.
  const citations = scoped.flatMap((candidate, index) => candidate.observation?.citationMeasured === false
    ? []
    : [candidate.observation?.citationComplete === false ? null : values[index]!.citation])
  const anyKnown = (signals: readonly (boolean | null)[]): boolean | null => (
    signals.includes(true) ? true : signals.length === 0 || signals.includes(null) ? null : false
  )
  const mention = anyKnown(values.map(value => value.mention))
  const citation = anyKnown(citations)
  const everyAnswerSaved = scoped.length > 0 && scoped.every(candidate => candidate.observation !== null)
  // Every answer was saved and none carried sources: the citation was never measured.
  const noSourcesOnly = mention !== null && citation === null && everyAnswerSaved
    && scoped.every(candidate => candidate.observation?.citationMeasured === false)
  return {
    targetKey,
    mention,
    citation,
    identityAmbiguous: values.some(value => value.mentionUnavailableReason === 'identity-ambiguous'),
    // Every answer was saved and some carried sources, so an unknown citation
    // can only come from an answer whose source list was partly saved. With
    // the mention measured, that is the one reason this Property reads not
    // measured.
    uncheckedOnly: mention !== null && citation === null && everyAnswerSaved && !noSourcesOnly,
    noSourcesOnly,
  }
}

function outcomeCounts(rows: readonly ReturnType<typeof targetPresence>[]) {
  const counts = { bothSignals: 0, mentionedOnly: 0, citedOnly: 0, neither: 0, notMeasured: 0, total: rows.length }
  for (const row of rows) {
    if (row.mention === null || row.citation === null) {
      counts.notMeasured++
    } else if (row.mention && row.citation) {
      counts.bothSignals++
    } else if (row.mention) {
      counts.mentionedOnly++
    } else if (row.citation) {
      counts.citedOnly++
    } else {
      counts.neither++
    }
  }
  return counts
}

/**
 * The answers in one query row whose source list was only partly saved, and
 * what their saved links still cite among the row's own Properties. The rate
 * leaves them out (`citationRate`); this keeps the captured citation visible
 * beside it. Undefined when every answer's sources were fully saved.
 */
function uncheckedSourceEvidence(rows: readonly Candidate[]): VisibilityReportQueryRow['uncheckedSources'] {
  const unchecked = rows.filter(candidate => candidate.observation !== null
    && candidate.observation.citationMeasured !== false
    && !candidate.observation.citationComplete)
  if (unchecked.length === 0) return undefined
  const cited = unchecked.map(candidate => {
    const edgeTargets = new Set(candidate.edges.map(edge => edge.targetKey))
    return candidate.observation!.citedTargetKeys.filter(key => edgeTargets.has(key))
  })
  return {
    answers: unchecked.length,
    citedAnswers: cited.filter(keys => keys.length > 0).length,
    citedTargetKeys: sortedUnique(cited.flat()),
  }
}

function coverageSummary(
  candidates: readonly Candidate[],
  definition: VisibilityReportDefinitionInput,
  targets = targetMap(definition),
) {
  const unique = new Map(candidates.map(candidate => [candidateKey(candidate), candidate]))
  const rows = [...unique.values()]
  return {
    rows,
    queryCount: new Set(rows.map(candidate => candidate.slot.queryKey)).size,
    answerCount: rows.filter(answered).length,
    mentionCoverage: mentionRate(rows, targets),
    citationCoverage: targetCitationRate(rows, targets),
  }
}

function summary(
  candidates: readonly Candidate[],
  definition: VisibilityReportDefinitionInput,
  populationTargetKeys = selectedTargetKeys(candidates),
) {
  const targets = targetMap(definition)
  const base = coverageSummary(candidates, definition, targets)
  const { rows } = base
  const targetRows = populationTargetKeys
    .map(targetKey => targetPresence(rows, targets, targetKey))
  const eligibleTargets = targetRows.filter(row => targets.get(row.targetKey)?.mentionEligible === true)
  const propertyReach = rate(
    eligibleTargets.map(row => row.mention),
    eligibleTargets.length,
    eligibleTargets.some(row => row.mention === null && row.identityAmbiguous) ? 'identity-ambiguous' : 'evidence-incomplete',
  )
  const notMeasuredUnchecked = targetRows.filter(row => row.uncheckedOnly).length
  const notMeasuredNoSources = targetRows.filter(row => row.noSourcesOnly).length
  return {
    queryCount: base.queryCount,
    answerCount: base.answerCount,
    mentionCoverage: base.mentionCoverage,
    citationCoverage: base.citationCoverage,
    propertyReach,
    outcomes: outcomeCounts(targetRows),
    ...(notMeasuredUnchecked > 0 ? { notMeasuredUnchecked } : {}),
    ...(notMeasuredNoSources > 0 ? { notMeasuredNoSources } : {}),
  }
}

function queryRows(candidates: readonly Candidate[], definition: VisibilityReportDefinitionInput, selection: VisibilityReportReaderSelection) {
  const targets = targetMap(definition)
  const narrowed = candidates.filter(candidate => (
    (selection.queryKey === undefined || candidate.slot.queryKey === selection.queryKey)
    && (selection.queryId === undefined || candidate.slot.queryId === selection.queryId)
    && (selection.search === undefined || normalizeText(candidate.slot.query).includes(normalizeText(selection.search)))
  ))
  const groups = new Map<string, Candidate[]>()
  for (const candidate of narrowed) {
    const model = candidate.observation?.model ?? null
    const key = [candidate.slot.queryKey, candidate.slot.provider, model ?? '', candidate.slot.location ?? ''].join('\u0000')
    const rows = groups.get(key) ?? []
    rows.push(candidate)
    groups.set(key, rows)
  }
  return [...groups.values()].map(rows => {
    const first = rows[0]!
    const value = coverageSummary(rows, definition, targets)
    const uncheckedSources = uncheckedSourceEvidence(value.rows)
    return {
      sourceSnapshotIds: sortedUnique(rows.flatMap(row => row.observation ? [row.observation.answerId] : [])),
      queryKey: first.slot.queryKey,
      queryId: first.slot.queryId,
      query: first.slot.query,
      provider: first.slot.provider,
      model: first.observation?.model ?? null,
      location: first.slot.location,
      targetKeys: selectedTargetKeys(rows),
      ...(() => {
        const marketKeys = sortedUnique(rows.flatMap(row => row.edges.flatMap(edge => edge.marketKeys)))
        return marketKeys.length === 0 ? {} : { marketKeys }
      })(),
      answerCount: value.answerCount,
      mentionCoverage: value.mentionCoverage,
      citationCoverage: value.citationCoverage,
      ...(uncheckedSources === undefined ? {} : { uncheckedSources }),
    }
  }).sort((left, right) => (
    (selection.scope === 'property' && selection.marketKey === undefined
      ? compareText((left.marketKeys ?? []).join('\u0000'), (right.marketKeys ?? []).join('\u0000'))
      : 0)
    || compareText(normalizeText(left.query), normalizeText(right.query))
    || compareText(left.provider, right.provider)
    || compareText(left.model ?? '', right.model ?? '')
    || compareText(left.location ?? '', right.location ?? '')
    || compareText(left.queryKey, right.queryKey)
  ))
}

function evidenceRows(candidates: readonly Candidate[], definition: VisibilityReportDefinitionInput, selection: VisibilityReportReaderSelection) {
  if (selection.queryKey === undefined && selection.queryId === undefined) return []
  const targets = targetMap(definition)
  return candidates
    .filter(candidate => (
      (selection.queryKey === undefined || candidate.slot.queryKey === selection.queryKey)
      && (selection.queryId === undefined || candidate.slot.queryId === selection.queryId)
      && candidate.observation !== null
    ))
    .map(candidate => {
      const observation = candidate.observation!
      const signals = targetValues(candidate, targets)
      return {
        answerId: observation.answerId,
        runId: candidate.run.id,
        queryKey: candidate.slot.queryKey,
        query: candidate.slot.query,
        provider: candidate.slot.provider,
        model: observation.model,
        location: candidate.slot.location,
        targetKeys: selectedTargetKeys([candidate]),
        mentioned: signals.mention,
        ...(signals.mentionUnavailableReason === undefined ? {} : { mentionUnavailableReason: signals.mentionUnavailableReason }),
        cited: signals.citation,
        ...(observation.citationMeasured === false ? { citationUnavailableReason: 'citation-not-measured' as const } : {}),
        // Answer bodies are intentionally limited to the stable query-key
        // drill-in. A query-id is enough to locate an evidence page, but it
        // is not a client-side invitation to enumerate every answer body.
        answerText: selection.queryKey === undefined ? null : observation.answerText,
        createdAt: observation.createdAt,
        sources: [...observation.sources],
        observedCompetitors: [...observation.observedCompetitorNames],
      }
    })
    .sort((left, right) => compareText(left.createdAt, right.createdAt) || compareText(left.answerId, right.answerId))
}

function competitorRows(candidates: readonly Candidate[]) {
  const domains = sortedUnique(candidates.flatMap(candidate => candidate.edges.flatMap(edge => edge.competitorDomains)))
  return domains.map(domain => {
    // A competitor is eligible only on the frozen edges that explicitly
    // carried its identity. A union of domains across a scope must not make a
    // group-local competitor borrow another group's answers as its denominator.
    const eligible = candidates
      .map(candidate => {
        const edges = candidate.edges.filter(edge => edge.competitorDomains.includes(domain))
        return edges.length === 0 ? null : { ...candidate, edges }
      })
      .filter((candidate): candidate is Candidate => candidate !== null)
    const unique = [...new Map(eligible.map(candidate => [candidateKey(candidate), candidate])).values()]
    const mentionValues = unique.map(candidate => {
      const observation = candidate.observation
      return observation === null || observation.answerText === null
        ? null
        : observation.competitorMentionDomains.includes(domain)
    })
    return {
      domain,
      answerCount: unique.filter(answered).length,
      mentionCoverage: rate(mentionValues, unique.length),
      // The Property rule: an unchecked answer leaves both sides of the rate.
      citationCoverage: citationRate(unique, candidate => candidate.observation!.competitorCitationDomains.includes(domain)),
    }
  })
}

function observedCompetitorRows(candidates: readonly Candidate[]) {
  const answersByName = new Map<string, Set<string>>()
  for (const candidate of candidates) {
    const observation = candidate.observation
    if (observation === null) continue
    for (const name of observation.observedCompetitorNames) {
      const answers = answersByName.get(name) ?? new Set<string>()
      answers.add(candidateKey(candidate))
      answersByName.set(name, answers)
    }
  }
  return [...answersByName].map(([name, answers]) => ({ name, answerCount: answers.size }))
    .sort((left, right) => compareText(left.name, right.name))
}

function narrowedToTargetKeys(candidate: Candidate, targetKeys: ReadonlySet<string>): Candidate | null {
  const edges = candidate.edges.filter(edge => targetKeys.has(edge.targetKey))
  return edges.length === 0 ? null : { ...candidate, edges }
}

function breakdown(
  candidates: readonly Candidate[],
  definition: VisibilityReportDefinitionInput,
  populationTargetKeys = selectedTargetKeys(candidates),
) {
  const targets = targetMap(definition)
  const properties = populationTargetKeys.map(id => {
    const target = targets.get(id)
    if (!target) throw new Error(`Frozen report edge references unknown target ${id}`)
    const metrics = targetMetrics(candidates, targets, id)
    const own = candidates.filter(candidate => candidate.edges.some(edge => edge.targetKey === id))
    return {
      id,
      label: target.label,
      queryCount: new Set(own.map(candidate => candidate.slot.queryKey)).size,
      ...metrics,
    }
  }).sort((left, right) => compareText(left.label, right.label) || compareText(left.id, right.id))
  const populationTargetSet = new Set(populationTargetKeys)
  const groups = definition.groups
    .map(group => ({ group, targetKeys: group.targetKeys.filter(targetKey => populationTargetSet.has(targetKey)) }))
    .filter(({ targetKeys }) => targetKeys.length > 0)
    .map(({ group, targetKeys }) => {
      const groupTargetKeys = new Set(targetKeys)
      // Candidates already carry the selected market and other report filters.
      // A navigation link must not change this group's measured population.
      const own = candidates
        .map(candidate => narrowedToTargetKeys(candidate, groupTargetKeys))
        .filter((candidate): candidate is Candidate => candidate !== null)
      const metrics = mentionRate(own, targets)
      const citations = targetCitationRate(own, targets)
      return {
        id: group.id,
        label: group.label,
        queryCount: new Set(own.map(candidate => candidate.slot.queryKey)).size,
        mentionCoverage: metrics,
        citationCoverage: citations,
      }
    }).sort((left, right) => compareText(left.label, right.label) || compareText(left.id, right.id))
  const providers = [...new Set(candidates.map(candidate => candidate.slot.provider))].sort(compareText).map(provider => {
    const metrics = coverageSummary(candidates.filter(candidate => candidate.slot.provider === provider), definition, targets)
    return {
      provider,
      queryCount: metrics.queryCount,
      answerCount: metrics.answerCount,
      mentionCoverage: metrics.mentionCoverage,
      citationCoverage: metrics.citationCoverage,
    }
  })
  return { properties, groups, providers }
}

function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url')
}

function cursorOf(cursor: CursorEnvelope): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url')
}

function parseCursor(value: string | undefined): CursorEnvelope | null {
  if (value === undefined) return null
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const cursor = parsed as Record<string, unknown>
    if (cursor.v !== 1 || (cursor.kind !== 'queries' && cursor.kind !== 'evidence')) return null
    if ((cursor.queryClass !== 'branded' && cursor.queryClass !== 'non-brand' && cursor.queryClass !== 'unknown')
      || typeof cursor.key !== 'string' || typeof cursor.fingerprint !== 'string') return null
    return {
      v: 1,
      kind: cursor.kind,
      queryClass: cursor.queryClass,
      key: cursor.key,
      fingerprint: cursor.fingerprint,
    }
  } catch {
    return null
  }
}

function page<Row>(
  rows: readonly Row[],
  keyOf: (row: Row) => string,
  kind: CursorEnvelope['kind'],
  queryClass: VisibilityReportPopulationClass,
  input: VisibilityReportReaderInput,
  run: VisibilityReportRunInput | undefined,
): { items: Row[]; total: number; nextCursor: string | null } {
  const selectionFingerprint = fingerprint({
    mode: input.mode,
    activeRevision: input.activeRevision,
    runId: run?.id ?? null,
    definitionRevision: run?.definition.revision ?? input.activeDefinition.revision,
    queryClass,
    scope: input.selection.scope,
    scopeKey: input.selection.scopeKey ?? null,
    marketKey: input.selection.marketKey ?? null,
    provider: input.selection.provider ?? null,
    model: input.selection.model ?? null,
    location: input.selection.location,
    from: input.selection.from ?? null,
    to: input.selection.to ?? null,
    queryKey: input.selection.queryKey ?? null,
    queryId: input.selection.queryId ?? null,
    search: input.selection.search ?? null,
    evidence: rows.map(keyOf),
  })
  const cursor = parseCursor(input.selection.cursor)
  let offset = 0
  if (input.selection.cursor !== undefined) {
    if (!cursor) throw new VisibilityReportCursorError('Visibility report cursor is invalid.')
    // The response contains both collections. A query-list cursor must leave
    // evidence at its first page (and vice versa), while `all` keeps one
    // independent cursor per population. An explicit class cannot borrow a
    // cursor from another population.
    if (cursor.queryClass !== queryClass) {
      if (input.selection.queryClass !== 'all') {
        throw new VisibilityReportCursorError('Visibility report cursor belongs to another population.')
      }
    } else if (cursor.kind === kind) {
      if (cursor.fingerprint !== selectionFingerprint) {
        throw new VisibilityReportCursorError('Visibility report cursor does not match the current selection or evidence.')
      }
      const index = rows.findIndex(row => keyOf(row) === cursor.key)
      if (index < 0) throw new VisibilityReportCursorError('Visibility report cursor does not belong to this page.')
      offset = index + 1
    }
  }
  const items = rows.slice(offset, offset + input.selection.limit)
  const last = items.at(-1)
  return {
    items: [...items],
    total: rows.length,
    nextCursor: last === undefined || rows.at(offset + input.selection.limit) === undefined
      ? null
      : cursorOf({ v: 1, kind, queryClass, key: keyOf(last), fingerprint: selectionFingerprint }),
  }
}

function filterOptions(definition: VisibilityReportDefinitionInput, selection: VisibilityReportReaderSelection, run?: VisibilityReportRunInput) {
  const resolution = scopeResolution(definition, selection)
  const slots = definition.slots.filter(slot => definition.edges.some(edge => edge.executionId === slot.executionId && resolution.edgeIds.has(edge.id)))
  const observations = run ? observationIndex(run) : new Map<string, VisibilityReportObservationInput>()
  const providers = sortedUnique(slots.map(slot => slot.provider))
  const models = [...new Map(slots.flatMap(slot => {
    const observation = observations.get(slot.id)
    return observation?.model === null || observation === undefined
      ? []
      : [[`${slot.provider}\u0000${observation.model}`, { provider: slot.provider, model: observation.model }] as const]
  })).values()].sort((left, right) => compareText(left.provider, right.provider) || compareText(left.model, right.model))
  const locations: VisibilityReportLocationSelection[] = [{ kind: 'all' }]
  const seen = new Set<string>(['all'])
  for (const slot of slots) {
    const value: VisibilityReportLocationSelection = slot.location === null ? { kind: 'none' } : { kind: 'exact', value: slot.location }
    const key = value.kind === 'exact' ? `exact:${normalizeText(value.value)}` : value.kind
    if (!seen.has(key)) {
      seen.add(key)
      locations.push(value)
    }
  }
  return { providers, models, locations }
}

/** One continuity rule for trend boundaries, the change since the previous sweep, and Overview's What changed. */
export function pairContinuity(previous: VisibilityReportRunInput, current: VisibilityReportRunInput) {
  const currentLegacy = current.definition.provenance.kind === 'legacy-simple'
  const previousLegacy = previous.definition.provenance.kind === 'legacy-simple'
  if (currentLegacy || previousLegacy) return 'legacy-unknown' as const
  const sameDefinition = current.definitionId !== null && previous.definitionId !== null && (
    current.definitionId === previous.definitionId || current.comparableDefinitionIds.includes(previous.definitionId)
  )
  if (!sameDefinition) return 'definition-changed' as const
  if (current.modelFingerprint === null || previous.modelFingerprint === null || current.modelFingerprint !== previous.modelFingerprint) {
    return 'model-changed' as const
  }
  return 'comparable' as const
}

function continuity(
  previous: VisibilityReportRunInput | undefined,
  current: VisibilityReportRunInput,
) {
  if (!previous) return { state: 'first' as const, comparedRunId: null }
  return { state: pairContinuity(previous, current), comparedRunId: previous.id }
}

type ComparisonBasis =
  | { state: 'unavailable'; reason: VisibilityReportComparisonUnavailableReason; previousRun: VisibilityReportComparedRun | null }
  | {
    state: 'available'
    previous: VisibilityReportRunInput
    /** Per query class; `null` where the older definition lacks the selected scope. */
    summaries: ReadonlyMap<VisibilityReportPopulationClass, ReturnType<typeof summary> | null>
  }

function comparedRun(run: VisibilityReportRunInput): VisibilityReportComparedRun {
  return { id: run.id, createdAt: run.createdAt, completedAt: run.completedAt }
}

/**
 * The predecessor measured under its own frozen definition and scope targets,
 * per query class. A selected scope that definition never had is no earlier
 * value (`null`), not a failed read. Any other failure makes the whole
 * predecessor unreadable (`undefined`). A predecessor among the report's own
 * runs already passed these reads in the trend, which fails closed, so only a
 * sweep from outside the loaded window can fail here.
 */
function previousSummaries(
  run: VisibilityReportRunInput,
  selection: VisibilityReportReaderSelection,
  classes: readonly VisibilityReportPopulationClass[],
): ReadonlyMap<VisibilityReportPopulationClass, ReturnType<typeof summary> | null> | undefined {
  const summaries = new Map<VisibilityReportPopulationClass, ReturnType<typeof summary> | null>()
  for (const queryClass of classes) {
    try {
      const { candidates } = candidatesFor(run, selection, queryClass)
      summaries.set(queryClass, summary(candidates, run.definition, scopeTargetKeys(run.definition, selection)))
    } catch (error) {
      if (!(error instanceof VisibilityReportScopeError)) return undefined
      summaries.set(queryClass, null)
    }
  }
  return summaries
}

/**
 * Run-level eligibility, checked in a fixed order so the first failing check
 * names the reason. A reason about the selection alone names no previous
 * sweep; a reason about the pair names the predecessor it judged. `undefined`
 * means the previous sweep could not be read, so no population is compared.
 */
function comparisonBasis(
  selectedRun: VisibilityReportRunInput | undefined,
  previous: VisibilityReportPreviousRunInput | null,
  selection: VisibilityReportReaderSelection,
  classes: readonly VisibilityReportPopulationClass[],
): ComparisonBasis | undefined {
  if (previous !== null && 'unreadable' in previous) return undefined
  if (!selectedRun) return { state: 'unavailable', reason: 'no-selected-run', previousRun: null }
  if (selectedRun.scoped) return { state: 'unavailable', reason: 'scoped-run', previousRun: null }
  if (previous === null) return { state: 'unavailable', reason: 'no-previous-run', previousRun: null }
  if ('incomparable' in previous) return { state: 'unavailable', reason: 'definition-changed', previousRun: previous.incomparable }
  const pair = pairContinuity(previous.run, selectedRun)
  if (pair !== 'comparable') return { state: 'unavailable', reason: pair, previousRun: comparedRun(previous.run) }
  if (selectedRun.state === 'partial' || previous.run.state === 'partial') {
    return { state: 'unavailable', reason: 'partial-run', previousRun: comparedRun(previous.run) }
  }
  const summaries = previousSummaries(previous.run, selection, classes)
  return summaries === undefined ? undefined : { state: 'available', previous: previous.run, summaries }
}

function rateChange(current: VisibilityReportRate, previous: VisibilityReportRate | null): VisibilityReportRateChange {
  if (current.rate === null) {
    return { state: 'unavailable', reason: current.reason === 'not-applicable' ? 'not-applicable' : 'current-unavailable' }
  }
  if (previous === null || previous.rate === null) return { state: 'unavailable', reason: 'previous-unavailable' }
  return { state: 'available', previous, delta: current.rate - previous.rate }
}

function populationComparison(
  basis: ComparisonBasis,
  current: ReturnType<typeof summary>,
  selection: VisibilityReportReaderSelection,
  queryClass: VisibilityReportPopulationClass,
): VisibilityReportComparison {
  if (basis.state === 'unavailable') return { state: 'unavailable', reason: basis.reason, previousRun: basis.previousRun }
  const previous = basis.summaries.get(queryClass) ?? null
  // A single selected Property's reach is its own mention signal, not a count
  // of Properties named, so Properties mentioned has no change to report.
  const currentReach = selection.scope === 'property' ? unavailable('not-applicable') : current.propertyReach
  return {
    state: 'available',
    previousRun: comparedRun(basis.previous),
    mentionCoverage: rateChange(current.mentionCoverage, previous?.mentionCoverage ?? null),
    citationCoverage: rateChange(current.citationCoverage, previous?.citationCoverage ?? null),
    propertyReach: rateChange(currentReach, previous?.propertyReach ?? null),
  }
}

function inTime(run: VisibilityReportRunInput, selection: VisibilityReportReaderSelection): boolean {
  return (selection.from === undefined || run.createdAt >= selection.from)
    && (selection.to === undefined || run.createdAt <= selection.to)
}

function emptyPopulation(
  queryClass: VisibilityReportPopulationClass,
  definition: VisibilityReportDefinitionInput,
  input: VisibilityReportReaderInput,
) {
  const { candidates } = { candidates: [] as Candidate[] }
  const populationTargetKeys = scopeTargetKeys(definition, input.selection)
  return {
    queryClass,
    summary: summary(candidates, definition, populationTargetKeys),
    trend: [],
    queries: page([], () => '', 'queries', queryClass, input, undefined),
    evidence: page([], () => '', 'evidence', queryClass, input, undefined),
    competitorAvailability: definition.competitorAvailability,
    competitors: [],
    observedCompetitors: [],
    breakdown: breakdown(candidates, definition, populationTargetKeys),
  }
}

/**
 * Build a selection-consistent report from frozen runs.
 *
 * The selected run drives summary/query/evidence/competitors. Trend walks
 * independently frozen runs under the same scope/context filters and marks
 * every definition/model boundary, so it cannot draw continuity over a
 * material publication.
 */
export function buildVisibilityReport(input: VisibilityReportReaderInput): VisibilityReportResponse {
  const runs = input.runs.filter(run => !run.probe && inTime(run, input.selection))
    .sort((left, right) => compareText(left.createdAt, right.createdAt) || compareText(left.id, right.id))
  const selectedRun = input.selection.runId === undefined
    ? (input.preferredRunId === undefined ? runs.at(-1) : runs.find(run => run.id === input.preferredRunId))
    : runs.find(run => run.id === input.selection.runId)
  const definition = selectedRun?.definition ?? input.activeDefinition
  const selectedResolution = scopeResolution(definition, input.selection)
  const selectedScope = selectedResolution.option
  const populationTargetKeys = scopeTargetKeys(definition, input.selection)
  const classes = selectedClasses(input.selection.queryClass)
  const runCandidates = new Map<string, Map<VisibilityReportPopulationClass, Candidate[]>>()
  for (const run of runs) {
    const byClass = new Map<VisibilityReportPopulationClass, Candidate[]>()
    for (const queryClass of classes) {
      try {
        byClass.set(queryClass, candidatesFor(run, input.selection, queryClass).candidates)
      } catch (error) {
        // A scope added after this run's material definition is not a reason to
        // fail the whole trend. Its point is a gap. The selected definition,
        // however, must contain the requested scope or the request is invalid.
        if (!(error instanceof VisibilityReportScopeError) || selectedRun?.id === run.id) throw error
        byClass.set(queryClass, [])
      }
    }
    runCandidates.set(run.id, byClass)
  }

  // Every class population gets its own comparison; nothing is pooled.
  const basis = input.previous === undefined ? undefined : comparisonBasis(selectedRun, input.previous, input.selection, classes)
  const populations = classes.map(queryClass => {
    if (!selectedRun) {
      const empty = emptyPopulation(queryClass, definition, input)
      return basis === undefined
        ? empty
        : { ...empty, comparison: populationComparison(basis, empty.summary, input.selection, queryClass) }
    }
    const selected = runCandidates.get(selectedRun.id)?.get(queryClass) ?? []
    const trend = runs.map((run, index) => {
      const candidates = runCandidates.get(run.id)?.get(queryClass) ?? []
      // Trend points expose only answer/query coverage. Do not rebuild the
      // selected-population Property reach and outcome partition for every
      // historical run in a large portfolio.
      const point = coverageSummary(candidates, run.definition)
      return {
        runId: run.id,
        createdAt: run.createdAt,
        revision: run.definition.revision,
        provenance: run.definition.provenance,
        queryCount: point.queryCount,
        answerCount: point.answerCount,
        mentionCoverage: point.mentionCoverage,
        citationCoverage: point.citationCoverage,
        continuity: continuity(runs[index - 1], run),
      }
    })
    const rows = queryRows(selected, definition, input.selection)
    const evidence = evidenceRows(selected, definition, input.selection)
    const selectedSummary = summary(selected, definition, populationTargetKeys)
    return {
      queryClass,
      summary: selectedSummary,
      trend,
      ...(basis === undefined ? {} : { comparison: populationComparison(basis, selectedSummary, input.selection, queryClass) }),
      queries: page(rows, row => [row.queryKey, row.provider, row.model ?? '', row.location ?? ''].join('\u0000'), 'queries', queryClass, input, selectedRun),
      evidence: page(evidence, row => [row.answerId, row.runId].join('\u0000'), 'evidence', queryClass, input, selectedRun),
      competitorAvailability: definition.competitorAvailability,
      competitors: competitorRows(selected),
      observedCompetitors: observedCompetitorRows(selected),
      breakdown: breakdown(selected, definition, populationTargetKeys),
    }
  })

  const measuredRevision = selectedRun?.definition.revision ?? null
  const awaitingSweep = input.activeRevision !== null && measuredRevision !== input.activeRevision
  return visibilityReportResponseSchema.parse({
    selection: {
      mode: input.mode,
      queryClass: input.selection.queryClass,
      scope: selectedScope,
      ...(selectedResolution.market === undefined ? {} : { market: selectedResolution.market }),
      provider: input.selection.provider ?? null,
      model: input.selection.model ?? null,
      location: input.selection.location,
      time: { from: input.selection.from ?? null, to: input.selection.to ?? null },
      revision: measuredRevision,
      run: { id: selectedRun?.id ?? null, explicit: input.selection.runId !== undefined },
      provenance: definition.provenance,
      measurement: {
        state: selectedRun?.state ?? 'not-measured',
        activeRevision: input.activeRevision,
        measuredRevision,
        awaitingSweep,
        pendingAssignmentCount: awaitingSweep ? input.pendingAssignmentCount : 0,
        completedAt: selectedRun?.completedAt ?? null,
      },
      availability: { state: 'available' },
    },
    scopeOptions: definition.scopeOptions,
    filterOptions: filterOptions(definition, input.selection, selectedRun),
    populations,
  })
}

/** Monthly comparison uses the same frozen scopes and independent signal attribution as reports. */
export function visibilityComparisonPopulation(run: VisibilityReportRunInput, selection: VisibilityReportReaderSelection) {
  const targets = targetMap(run.definition)
  const byClass = ALL_CLASSES.map(queryClass => ({ queryClass, candidates: candidatesFor(run, selection, queryClass).candidates }))
  const pooled = new Map<string, Candidate>()
  for (const { candidates } of byClass) {
    for (const candidate of candidates) {
      const existing = pooled.get(candidate.slot.id)
      if (existing) existing.edges.push(...candidate.edges)
      else pooled.set(candidate.slot.id, { ...candidate, edges: [...candidate.edges] })
    }
  }
  const cohortKeys = new Map([...pooled.values()].map(candidate => [candidate.slot.id, JSON.stringify({
    definition: run.comparableDefinitionIds.at(-1) ?? run.definitionId,
    query: candidate.slot.query,
    execution: candidate.slot.executionId,
    location: candidate.slot.location,
    edges: candidate.edges.map(edge => [edge.targetKey, edge.queryClass, [...edge.marketKeys].sort()]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  })]))
  const row = (candidate: Candidate, queryClass: VisibilityReportPopulationClass | null) => {
    const signals = targetValues(candidate, targets)
    return {
      queryId: candidate.slot.queryId ?? candidate.slot.queryKey,
      queryText: candidate.slot.query,
      provider: candidate.slot.provider,
      model: candidate.observation!.model,
      answerMentioned: signals.mention,
      mentionApplicable: candidate.edges.some(edge => targets.get(edge.targetKey)?.mentionEligible === true),
      citation: citationForCoverage(candidate, targets),
      // Its own state in the monthly compare: never an unknown capture.
      citationNotMeasured: candidate.observation!.citationMeasured === false,
      retrievalStatus: candidate.observation!.retrievalStatus ?? null,
      answerText: candidate.observation!.answerText,
      competitorDomains: [...new Set(candidate.edges.flatMap(edge => edge.competitorDomains))],
      competitorMentions: candidate.observation!.competitorMentionDomains.filter(domain => candidate.edges.some(edge => edge.competitorDomains.includes(domain))),
      competitorCitations: candidate.observation!.competitorCitationDomains.filter(domain => candidate.edges.some(edge => edge.competitorDomains.includes(domain))),
      cohortKey: cohortKeys.get(candidate.slot.id)!,
      queryClass: queryClass === 'unknown' ? null : queryClass,
    }
  }
  return {
    snapshots: [...pooled.values()].filter(candidate => candidate.observation !== null).map(candidate => {
      const classes = new Set(candidate.edges.map(edge => edge.queryClass))
      return row(candidate, classes.size === 1 ? candidate.edges[0]!.queryClass : null)
    }),
    classSnapshots: byClass.flatMap(({ queryClass, candidates }) => candidates.filter(candidate => candidate.observation !== null).map(candidate => row(candidate, queryClass))),
  }
}
