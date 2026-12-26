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
  rateOverCheckedAnswers,
  visibilityReportResponseSchema,
  VisibilityReportScopeErrorReasons,
  type RetrievalStatus,
  type VisibilityReportComparedRun,
  type VisibilityReportComparison,
  type VisibilityReportComparisonUnavailableReason,
  type VisibilityReportLocationSelection,
  type VisibilityReportMatchedChange,
  type VisibilityReportCompetitorAvailability,
  type VisibilityReportEvidenceRow,
  type VisibilityReportPopulationClass,
  type VisibilityReportProvenance,
  type VisibilityReportQueryChange,
  type VisibilityReportQueryRow,
  type VisibilityReportRate,
  type VisibilityReportRateChange,
  type VisibilityReportResponse,
  type VisibilityReportScopeErrorDetails,
  type VisibilityReportScopeKind,
  type VisibilityReportTrendPoint,
  type VisibilityReportScopeOption,
  compareText,
  normalizeIdentityText as normalizeText,
  onePerDay,
  sortedUnique,
} from '@canonry/canonry-contracts'
import { mentionOutcome } from './mention-outcome.js'

export interface VisibilityReportTargetInput {
  id: string
  label: string
  /** Aliasless Properties are not a 0% mention result. */
  mentionEligible: boolean
  /** The revision marks its Properties without names, so their answers leave a mention rate instead of withholding it. */
  nameUnconfirmed?: true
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
  /** The model Canonry asked for. `model` is the one the engine says answered. */
  requestedModel?: string | null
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
  /** Query-list-only refinements. */
  search?: string
  change?: VisibilityReportQueryChange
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
  /**
   * The newest eligible sweep of an earlier day than the selected run's, for
   * `matchedChange`: often `previous`, unless that ran on the same day. Read
   * like it, and for Simple projects only.
   */
  previousDay?: VisibilityReportPreviousRunInput | null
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

function unavailable(reason: NonNullable<VisibilityReportRate['reason']>): VisibilityReportRate {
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
  resolution: ScopeResolution,
): string[] {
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
  classes: readonly VisibilityReportPopulationClass[],
  resolution = scopeResolution(run.definition, selection),
) {
  const slotsByExecution = new Map<string, VisibilityReportSlotInput[]>()
  const slotIds = new Set<string>()
  for (const slot of run.definition.slots) {
    if (slotIds.has(slot.id)) throw new Error(`Duplicate visibility slot ${slot.id}`)
    slotIds.add(slot.id)
    const slots = slotsByExecution.get(slot.executionId) ?? []
    slots.push(slot)
    slotsByExecution.set(slot.executionId, slots)
  }
  const observations = observationIndex(run)
  const provider = selection.provider === undefined ? undefined : normalizeText(selection.provider)
  const model = selection.model === undefined ? undefined : normalizeText(selection.model)
  // Share the execution and observation indexes, never a class's eligible edges.
  const byClass = new Map<VisibilityReportPopulationClass, Candidate[]>()
  for (const queryClass of classes) {
    const bySlot = new Map<VisibilityReportSlotInput, VisibilityReportEdgeInput[]>()
    for (const edge of run.definition.edges) {
      if (edge.queryClass !== queryClass || !resolution.edgeIds.has(edge.id)) continue
      const slots = slotsByExecution.get(edge.executionId)
      if (!slots) throw new Error(`Frozen usage edge ${edge.id} has no execution slot`)
      for (const slot of slots) {
        if (edge.queryId !== null && slot.queryId !== null && edge.queryId !== slot.queryId) {
          throw new Error(`Frozen usage edge ${edge.id} has a mismatched query id`)
        }
        const list = bySlot.get(slot)
        if (list) list.push(edge)
        else bySlot.set(slot, [edge])
      }
    }
    const candidates: Candidate[] = []
    for (const [slot, edges] of bySlot) {
      const observation = observations.get(slot.id) ?? null
      if (provider !== undefined && normalizeText(slot.provider) !== provider) continue
      if (!locationMatches(slot.location, selection.location)) continue
      // Only the observed model can match a model filter.
      if (model !== undefined && (observation?.model == null || normalizeText(observation.model) !== model)) continue
      candidates.push({ run, slot, edges, observation })
    }
    byClass.set(queryClass, candidates)
  }
  return byClass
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
  mentionUnavailableReason?: VisibilityReportEvidenceRow['mentionUnavailableReason']
} {
  const observation = candidate.observation
  if (!observation) return { mention: null, citation: null }
  // Several edges may refer to the same Property. These are existence
  // checks, so a duplicate cannot alter the result or the denominator.
  let cited = false
  let eligible = false
  let nameless = false
  let mentioned = false
  let ambiguous = false
  const count = targetKey === undefined ? candidate.edges.length : 1
  for (let i = 0; i < count; i++) {
    const key = targetKey ?? candidate.edges[i]!.targetKey
    cited ||= observation.citedTargetKeys.includes(key)
    const target = targets.get(key)
    if (!target?.mentionEligible) {
      nameless ||= target?.nameUnconfirmed !== true
      continue
    }
    eligible = true
    mentioned ||= observation.mentionedTargetKeys.includes(key)
    ambiguous ||= observation.unknownMentionTargetKeys?.includes(key) === true
  }
  const citation = observation.citationMeasured === false ? null
    : cited ? true : observation.citationComplete && count > 0 ? false : null
  const complete = observation.mentionComplete ?? observation.answerText !== null
  switch (mentionOutcome({ asked: count > 0, measurable: eligible, nameless, complete, mentioned, ambiguous })) {
    case 'mentioned': return { mention: true, citation }
    case 'not-mentioned': return { mention: false, citation }
    case 'ambiguous': return { mention: null, citation, mentionUnavailableReason: 'identity-ambiguous' }
    case 'name-unconfirmed': return { mention: null, citation, mentionUnavailableReason: 'name-unconfirmed' }
    case 'unmeasured': return { mention: null, citation }
  }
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

/** One answer's two signals as the rates count them, so its change is the rates' change. */
function answerSignals(candidate: Candidate, targets: ReadonlyMap<string, VisibilityReportTargetInput>) {
  return { mention: targetValues(candidate, targets).mention, citation: citationForCoverage(candidate, targets) }
}

export type SignalChange = VisibilityReportQueryChange | null

/** A signal that either sweep does not know moves neither way. */
export function signalChange(before: boolean | null, now: boolean | null): SignalChange {
  if (before === null || now === null || before === now) return null
  return now ? 'gained' : 'lost'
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
 * Simple runs mark every saved answer complete: their citation state comes
 * from stored cited domains, not URL capture, so this never excludes one.
 */
function citationRate(candidates: readonly Candidate[], isCited: (candidate: Candidate) => boolean | null): VisibilityReportRate {
  if (candidates.length === 0) return unavailable('no-population')
  let numerator = 0
  let unchecked = 0
  let citationNotMeasured = 0
  for (const candidate of candidates) {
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
  return rateOverCheckedAnswers(numerator, candidates.length, { unchecked, citationNotMeasured })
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
 * An unattributable answer (`mentionUnavailableReason: 'identity-ambiguous'`),
 * and one asked only for Properties without a name that counts
 * (`'name-unconfirmed'`), leaves BOTH the numerator and the denominator and is
 * counted in `unattributed`; it is never read as not mentioned. Any other
 * missing mention signal still withholds the rate. With no answer left the rate
 * is unavailable: `name-unconfirmed` when all of them wait for a name, otherwise
 * `identity-ambiguous`.
 */
function mentionRate(candidates: readonly Candidate[], targets: ReadonlyMap<string, VisibilityReportTargetInput>, targetKey?: string): VisibilityReportRate {
  if (candidates.length === 0) return unavailable('no-population')
  let numerator = 0
  let unattributed = 0
  let unconfirmed = 0
  for (const candidate of candidates) {
    const value = targetValues(candidate, targets, targetKey)
    if (value.mention === true) numerator++
    else if (value.mention === null) {
      if (value.mentionUnavailableReason === undefined) return unavailable('evidence-incomplete')
      if (value.mentionUnavailableReason === 'name-unconfirmed') unconfirmed++
      unattributed++
    }
  }
  if (unconfirmed === candidates.length) return unavailable('name-unconfirmed')
  return rateOverChecked(numerator, candidates.length, unattributed, 'unattributed') ?? unavailable('identity-ambiguous')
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

// candidatesFor produces one candidate per slot in a class. Its edges can
// repeat a Property or domain, but the slot contributes to each bucket once.
function addMembership(index: Map<string, Candidate[]>, key: string, candidate: Candidate) {
  const bucket = index.get(key)
  if (!bucket) index.set(key, [candidate])
  else if (bucket.at(-1) !== candidate) bucket.push(candidate)
}

function candidatesByTarget(candidates: readonly Candidate[]) {
  const index = new Map<string, Candidate[]>()
  for (const candidate of candidates) {
    for (const edge of candidate.edges) addMembership(index, edge.targetKey, candidate)
  }
  return index
}

function targetPresence(
  scoped: readonly Candidate[],
  targets: ReadonlyMap<string, VisibilityReportTargetInput>,
  targetKey: string,
) {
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
  // candidatesFor groups all edges for a slot before filtering. Every
  // caller here passes a subset of one run and one query class.
  const queries = new Set<string>()
  let answerCount = 0
  for (const candidate of candidates) {
    queries.add(candidate.slot.queryKey)
    if (answered(candidate)) answerCount++
  }
  return {
    queryCount: queries.size,
    answerCount,
    mentionCoverage: mentionRate(candidates, targets),
    citationCoverage: targetCitationRate(candidates, targets),
  }
}

function summary(
  candidates: readonly Candidate[],
  definition: VisibilityReportDefinitionInput,
  populationTargetKeys: readonly string[],
  byTarget = candidatesByTarget(candidates),
) {
  const targets = targetMap(definition)
  const base = coverageSummary(candidates, definition, targets)
  const targetRows = populationTargetKeys
    .map(targetKey => targetPresence(byTarget.get(targetKey) ?? [], targets, targetKey))
  const eligibleTargets = targetRows.filter(row => targets.get(row.targetKey)?.mentionEligible === true)
  const propertyReach = rate(
    eligibleTargets.map(row => row.mention),
    eligibleTargets.length,
    eligibleTargets.some(row => row.mention === null && row.identityAmbiguous) ? 'identity-ambiguous' : 'evidence-incomplete',
  )
  const notMeasuredUnchecked = targetRows.filter(row => row.uncheckedOnly).length
  const notMeasuredNoSources = targetRows.filter(row => row.noSourcesOnly).length
  const notMeasuredUnconfirmed = targetRows.filter(row => targets.get(row.targetKey)?.nameUnconfirmed === true).length
  return {
    queryCount: base.queryCount,
    answerCount: base.answerCount,
    mentionCoverage: base.mentionCoverage,
    citationCoverage: base.citationCoverage,
    propertyReach,
    outcomes: outcomeCounts(targetRows),
    ...(notMeasuredUnchecked > 0 ? { notMeasuredUnchecked } : {}),
    ...(notMeasuredNoSources > 0 ? { notMeasuredNoSources } : {}),
    ...(notMeasuredUnconfirmed > 0 ? { notMeasuredUnconfirmed } : {}),
  }
}

/** The compared sweep's part of one population: its figures, and each answer's signals by slot. A slot keeps its id in every comparable sweep. */
interface PreviousPopulation {
  summary: ReturnType<typeof summary>
  signals: ReadonlyMap<string, ReturnType<typeof answerSignals>>
}

/** The answers that moved since the compared sweep, by slot, and the queries they belong to. */
interface PopulationChanges {
  answers: ReadonlyMap<string, { mention: SignalChange; citation: SignalChange }>
  queries: Readonly<Record<VisibilityReportQueryChange, ReadonlySet<string>>>
}

function populationChanges(
  candidates: readonly Candidate[],
  definition: VisibilityReportDefinitionInput,
  previous: PreviousPopulation,
): PopulationChanges {
  const targets = targetMap(definition)
  const answers = new Map<string, { mention: SignalChange; citation: SignalChange }>()
  const queries = { lost: new Set<string>(), gained: new Set<string>() }
  for (const candidate of candidates) {
    const before = previous.signals.get(candidate.slot.id)
    if (before === undefined) continue
    const now = answerSignals(candidate, targets)
    const change = { mention: signalChange(before.mention, now.mention), citation: signalChange(before.citation, now.citation) }
    if (change.mention === null && change.citation === null) continue
    answers.set(candidate.slot.id, change)
    for (const moved of [change.mention, change.citation]) {
      if (moved !== null) queries[moved].add(candidate.slot.queryKey)
    }
  }
  return { answers, queries }
}

function rowChanges(rows: readonly Candidate[], changes: PopulationChanges | null): VisibilityReportQueryRow['changes'] {
  const moved = rows.flatMap(row => changes?.answers.get(row.slot.id) ?? [])
  if (moved.length === 0) return undefined
  return {
    mentionsLost: moved.filter(({ mention }) => mention === 'lost').length,
    mentionsGained: moved.filter(({ mention }) => mention === 'gained').length,
    citationsLost: moved.filter(({ citation }) => citation === 'lost').length,
    citationsGained: moved.filter(({ citation }) => citation === 'gained').length,
  }
}

function queryPage(
  candidates: readonly Candidate[],
  input: VisibilityReportReaderInput,
  run: VisibilityReportRunInput,
  queryClass: VisibilityReportPopulationClass,
  changes: PopulationChanges | null,
) {
  const { selection } = input
  const { definition } = run
  const targets = targetMap(definition)
  const search = selection.search === undefined ? undefined : normalizeText(selection.search)
  const groups = new Map<string, Candidate[]>()
  for (const candidate of candidates) {
    const { slot } = candidate
    if (selection.queryKey !== undefined && slot.queryKey !== selection.queryKey) continue
    if (selection.queryId !== undefined && slot.queryId !== selection.queryId) continue
    if (search !== undefined && !normalizeText(slot.query).includes(search)) continue
    if (selection.change !== undefined && !changes?.queries[selection.change].has(slot.queryKey)) continue
    const key = [slot.queryKey, slot.provider, candidate.observation?.model ?? '', slot.location ?? ''].join('\u0000')
    const rows = groups.get(key)
    if (rows) rows.push(candidate)
    else groups.set(key, [candidate])
  }

  // Bind the cursor to the entire ordered selection. Only compute evidence and
  // coverage for the page being read. Property lists also sort by market.
  const orderByMarket = selection.scope === 'property' && selection.marketKey === undefined
  const markets = (rows: Candidate[]) => sortedUnique(rows.flatMap(row => row.edges.flatMap(edge => edge.marketKeys)))
  const ordered = [...groups].map(([key, rows]) => ({
    key, rows, first: rows[0]!,
    query: normalizeText(rows[0]!.slot.query),
    market: orderByMarket ? markets(rows).join('\u0000') : '',
  })).sort((left, right) => (
    compareText(left.market, right.market)
    || compareText(left.query, right.query)
    || compareText(left.first.slot.provider, right.first.slot.provider)
    || compareText(left.first.observation?.model ?? '', right.first.observation?.model ?? '')
    || compareText(left.first.slot.location ?? '', right.first.slot.location ?? '')
    || compareText(left.first.slot.queryKey, right.first.slot.queryKey)
  ))
  const result = page(ordered, group => group.key, 'queries', queryClass, input, run)
  const items = result.items.map(({ first, rows }) => {
    const marketKeys = markets(rows)
    const value = coverageSummary(rows, definition, targets)
    const uncheckedSources = uncheckedSourceEvidence(rows)
    const moved = rowChanges(rows, changes)
    return {
      sourceSnapshotIds: sortedUnique(rows.flatMap(row => row.observation ? [row.observation.answerId] : [])),
      queryKey: first.slot.queryKey,
      queryId: first.slot.queryId,
      query: first.slot.query,
      provider: first.slot.provider,
      model: first.observation?.model ?? null,
      location: first.slot.location,
      targetKeys: selectedTargetKeys(rows),
      ...(marketKeys.length === 0 ? {} : { marketKeys }),
      answerCount: value.answerCount,
      mentionCoverage: value.mentionCoverage,
      citationCoverage: value.citationCoverage,
      ...(uncheckedSources === undefined ? {} : { uncheckedSources }),
      ...(moved === undefined ? {} : { changes: moved }),
    }
  })
  return { ...result, items }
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
  // Only an edge carrying the frozen competitor identity admits a slot.
  // Count answers once even when several Properties share that slot.
  const byDomain = new Map<string, Candidate[]>()
  for (const candidate of candidates) {
    for (const edge of candidate.edges) {
      for (const domain of edge.competitorDomains) addMembership(byDomain, domain, candidate)
    }
  }
  return [...byDomain.keys()].sort(compareText).map(domain => {
    const unique = byDomain.get(domain)!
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
  populationTargetKeys: readonly string[],
  byTarget = candidatesByTarget(candidates),
) {
  const targets = targetMap(definition)
  const properties = populationTargetKeys.map(id => {
    const target = targets.get(id)
    if (!target) throw new Error(`Frozen report edge references unknown target ${id}`)
    const own = byTarget.get(id) ?? []
    return {
      id,
      label: target.label,
      queryCount: new Set(own.map(candidate => candidate.slot.queryKey)).size,
      mentionCoverage: mentionRate(own, targets, id),
      citationCoverage: targetCitationRate(own, targets, id),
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
      const members = new Set<Candidate>()
      for (const key of groupTargetKeys) {
        for (const candidate of byTarget.get(key) ?? []) members.add(candidate)
      }
      const own = [...members]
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
  return { properties, groups, providers: providerBreakdown(candidates, definition, targets) }
}

function providerBreakdown(
  candidates: readonly Candidate[],
  definition: VisibilityReportDefinitionInput,
  targets = targetMap(definition),
) {
  return [...new Set(candidates.map(candidate => candidate.slot.provider))].sort(compareText).map(provider => {
    const metrics = coverageSummary(candidates.filter(candidate => candidate.slot.provider === provider), definition, targets)
    return {
      provider,
      queryCount: metrics.queryCount,
      answerCount: metrics.answerCount,
      mentionCoverage: metrics.mentionCoverage,
      citationCoverage: metrics.citationCoverage,
    }
  })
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
    change: input.selection.change ?? null,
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

function filterOptions(definition: VisibilityReportDefinitionInput, resolution: ScopeResolution, run?: VisibilityReportRunInput) {
  const executions = new Set<string>()
  for (const edge of definition.edges) {
    if (resolution.edgeIds.has(edge.id)) executions.add(edge.executionId)
  }
  const observations = run ? observationIndex(run) : new Map<string, VisibilityReportObservationInput>()
  const providers = new Set<string>()
  const models = new Map<string, { provider: string; model: string }>()
  const locations: VisibilityReportLocationSelection[] = [{ kind: 'all' }]
  const seen = new Set<string | null>()
  for (const slot of definition.slots) {
    if (!executions.has(slot.executionId)) continue
    const { provider, location } = slot
    providers.add(provider)
    const model = observations.get(slot.id)?.model
    if (model != null) {
      const key = `${provider}\u0000${model}`
      if (!models.has(key)) models.set(key, { provider, model })
    }
    const key = location === null ? null : normalizeText(location)
    if (seen.has(key)) continue
    seen.add(key)
    locations.push(location === null ? { kind: 'none' } : { kind: 'exact', value: location })
  }
  return {
    providers: [...providers].sort(compareText),
    models: [...models.values()].sort((left, right) => compareText(left.provider, right.provider) || compareText(left.model, right.model)),
    locations,
  }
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
    populations: ReadonlyMap<VisibilityReportPopulationClass, PreviousPopulation | null>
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
function previousPopulations(
  run: VisibilityReportRunInput,
  selection: VisibilityReportReaderSelection,
  classes: readonly VisibilityReportPopulationClass[],
): ReadonlyMap<VisibilityReportPopulationClass, PreviousPopulation | null> | undefined {
  const populations = new Map<VisibilityReportPopulationClass, PreviousPopulation | null>()
  try {
    const resolution = scopeResolution(run.definition, selection)
    const keys = scopeTargetKeys(run.definition, selection, resolution)
    const targets = targetMap(run.definition)
    for (const [queryClass, candidates] of candidatesFor(run, selection, classes, resolution)) {
      populations.set(queryClass, {
        summary: summary(candidates, run.definition, keys),
        signals: new Map(candidates.map(candidate => [candidate.slot.id, answerSignals(candidate, targets)])),
      })
    }
  } catch (error) {
    if (!(error instanceof VisibilityReportScopeError)) return undefined
    for (const queryClass of classes) populations.set(queryClass, null)
  }
  return populations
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
  const populations = previousPopulations(previous.run, selection, classes)
  return populations === undefined ? undefined : { state: 'available', previous: previous.run, populations }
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
  changes: PopulationChanges | null,
): VisibilityReportComparison {
  if (basis.state === 'unavailable') return { state: 'unavailable', reason: basis.reason, previousRun: basis.previousRun }
  const previous = basis.populations.get(queryClass)?.summary ?? null
  // A single selected Property's reach is its own mention signal, not a count
  // of Properties named, so Properties mentioned has no change to report.
  const currentReach = selection.scope === 'property' ? unavailable('not-applicable') : current.propertyReach
  return {
    state: 'available',
    previousRun: comparedRun(basis.previous),
    mentionCoverage: rateChange(current.mentionCoverage, previous?.mentionCoverage ?? null),
    citationCoverage: rateChange(current.citationCoverage, previous?.citationCoverage ?? null),
    propertyReach: rateChange(currentReach, previous?.propertyReach ?? null),
    ...(changes === null ? {} : { queriesLost: changes.queries.lost.size, queriesGained: changes.queries.gained.size }),
  }
}

/** Which answer this is from check to check. A query that was removed and added again has a new id, so its text counts. */
function answerKey({ query, provider, location }: VisibilityReportSlotInput): string {
  return JSON.stringify([normalizeText(query), normalizeText(provider), location === null ? null : normalizeText(location)])
}

function matchedAnswer(candidate: Candidate, targets: ReadonlyMap<string, VisibilityReportTargetInput>) {
  const { mention, citation } = targetValues(candidate, targets)
  return { mention, citation, model: candidate.observation?.requestedModel ?? null }
}

/**
 * The checks a Simple project's newest one can be compared with, newest first
 * and one a day, each with its answers read only when asked for. A query can
 * have changed class since, so an earlier check's answers are of every class.
 * `undefined` when the last sweep of an earlier day could not be read.
 */
function earlierChecks(input: VisibilityReportReaderInput, runs: readonly VisibilityReportRunInput[], selectedRun: VisibilityReportRunInput) {
  const { previousDay, selection } = input
  if (input.mode !== 'simple' || previousDay === undefined || selectedRun.scoped || (previousDay !== null && 'unreadable' in previousDay)) return undefined
  const inReport = runs.filter(run => !run.scoped)
  const before = previousDay !== null && 'run' in previousDay && !inReport.some(run => run.id === previousDay.run.id) ? [previousDay.run] : []
  const checks = onePerDay([...before, ...inReport]).map(({ last }) => last)
  return checks.slice(0, checks.indexOf(selectedRun)).reverse().map(run => {
    let answers: ReturnType<typeof answersByKey> | null = null
    return { run, answers: () => answers === null ? answers = answersByKey(run, selection) : answers }
  })
}

/** Undefined when the check cannot be read. The trend already read the report's own, so only the sweep before them can fail here. */
function answersByKey(run: VisibilityReportRunInput, selection: VisibilityReportReaderSelection): ReadonlyMap<string, ReturnType<typeof matchedAnswer>> | undefined {
  try {
    const targets = targetMap(run.definition)
    return new Map([...candidatesFor(run, selection, ALL_CLASSES).values()].flat()
      .filter(answered).map(candidate => [answerKey(candidate.slot), matchedAnswer(candidate, targets)]))
  } catch {
    return undefined
  }
}

/** This class's change since the newest earlier check that asked any of its answers, on the answers both have. Undefined when that needs a check that cannot be read. */
function matchedChange(
  current: readonly Candidate[],
  definition: VisibilityReportDefinitionInput,
  earlier: NonNullable<ReturnType<typeof earlierChecks>>,
): VisibilityReportMatchedChange | undefined {
  const targets = targetMap(definition)
  const answers = current.filter(answered)
  for (const check of earlier) {
    const earlierAnswers = check.answers()
    if (!earlierAnswers) return undefined
    const pairs = answers.flatMap(candidate => {
      const before = earlierAnswers.get(answerKey(candidate.slot))
      return before ? [{ before, now: matchedAnswer(candidate, targets) }] : []
    })
    if (pairs.length === 0) continue
    const counts = (signal: 'mention' | 'citation') => {
      const measured = pairs.filter(({ before, now }) => before[signal] !== null && now[signal] !== null)
      return measured.length === 0 ? null : {
        previous: measured.filter(({ before }) => before[signal]).length,
        current: measured.filter(({ now }) => now[signal]).length,
        total: measured.length,
      }
    }
    return {
      state: 'available',
      previousRun: comparedRun(check.run),
      sameModels: pairs.every(({ before, now }) => before.model === null || now.model === null || before.model === now.model),
      mentionCoverage: counts('mention'),
      citationCoverage: counts('citation'),
    }
  }
  const newest = earlier.at(0)
  return newest
    ? { state: 'unavailable', reason: 'no-shared-answers', previousRun: comparedRun(newest.run) }
    : { state: 'unavailable', reason: 'no-previous-check', previousRun: null }
}

function inTime(run: VisibilityReportRunInput, selection: VisibilityReportReaderSelection): boolean {
  return (selection.from === undefined || run.createdAt >= selection.from)
    && (selection.to === undefined || run.createdAt <= selection.to)
}

function emptyPopulation(
  queryClass: VisibilityReportPopulationClass,
  definition: VisibilityReportDefinitionInput,
  input: VisibilityReportReaderInput,
  populationTargetKeys: readonly string[],
) {
  const candidates: Candidate[] = []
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
  const populationTargetKeys = scopeTargetKeys(definition, input.selection, selectedResolution)
  const classes = selectedClasses(input.selection.queryClass)
  // Keep full candidates for the selected sweep only. History contributes
  // compact trend points, each evaluated against its own frozen definition.
  const trends = new Map(classes.map(key => [key, [] as VisibilityReportTrendPoint[]]))
  let selectedByClass = new Map<VisibilityReportPopulationClass, Candidate[]>()
  for (const [index, run] of runs.entries()) {
    let byClass: Map<VisibilityReportPopulationClass, Candidate[]>
    try {
      byClass = candidatesFor(run, input.selection, classes, run === selectedRun ? selectedResolution : undefined)
    } catch (error) {
      // A scope introduced later leaves a gap in the earlier sweep.
      if (!(error instanceof VisibilityReportScopeError) || selectedRun?.id === run.id) throw error
      byClass = new Map()
    }
    if (run === selectedRun) selectedByClass = byClass
    const targets = targetMap(run.definition)
    for (const queryClass of classes) {
      const point = coverageSummary(byClass.get(queryClass) ?? [], run.definition, targets)
      trends.get(queryClass)!.push({
        runId: run.id,
        createdAt: run.createdAt,
        revision: run.definition.revision,
        provenance: run.definition.provenance,
        queryCount: point.queryCount,
        answerCount: point.answerCount,
        mentionCoverage: point.mentionCoverage,
        citationCoverage: point.citationCoverage,
        continuity: continuity(runs[index - 1], run),
      })
    }
  }

  // Every class population gets its own comparison.
  const basis = input.previous === undefined ? undefined : comparisonBasis(selectedRun, input.previous, input.selection, classes)
  const earlier = selectedRun && earlierChecks(input, runs, selectedRun)
  const populations = classes.map(queryClass => {
    if (!selectedRun) {
      const empty = emptyPopulation(queryClass, definition, input, populationTargetKeys)
      return basis === undefined
        ? empty
        : { ...empty, comparison: populationComparison(basis, empty.summary, input.selection, queryClass, null) }
    }
    const selected = selectedByClass.get(queryClass) ?? []
    const trend = trends.get(queryClass)!
    const previous = basis?.state === 'available' ? basis.populations.get(queryClass) : null
    const changes = previous ? populationChanges(selected, definition, previous) : null
    const queries = queryPage(selected, input, selectedRun, queryClass, changes)
    const byTarget = candidatesByTarget(selected)
    const evidence = evidenceRows(selected, definition, input.selection)
    const selectedSummary = summary(selected, definition, populationTargetKeys, byTarget)
    const change = earlier && matchedChange(selected, definition, earlier)
    return {
      queryClass,
      summary: selectedSummary,
      trend,
      ...(basis === undefined ? {} : { comparison: populationComparison(basis, selectedSummary, input.selection, queryClass, changes) }),
      ...(change === undefined ? {} : { matchedChange: change }),
      queries,
      evidence: page(evidence, row => [row.answerId, row.runId].join('\u0000'), 'evidence', queryClass, input, selectedRun),
      competitorAvailability: definition.competitorAvailability,
      competitors: competitorRows(selected),
      observedCompetitors: observedCompetitorRows(selected),
      breakdown: breakdown(selected, definition, populationTargetKeys, byTarget),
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
    filterOptions: filterOptions(definition, selectedResolution, selectedRun),
    populations,
    // Simple slots belong to one class. Advanced assignments can share an
    // answer across classes and give it different target identities.
    ...(input.mode === 'simple' && input.selection.queryClass === 'all' && selectedRun
      ? { allQueryProviders: providerBreakdown([...selectedByClass.values()].flat(), definition) }
      : {}),
  })
}

/** Monthly comparison uses the same frozen scopes and independent signal attribution as reports. */
export function visibilityComparisonPopulation(run: VisibilityReportRunInput, selection: VisibilityReportReaderSelection) {
  const targets = targetMap(run.definition)
  const byClass = candidatesFor(run, selection, ALL_CLASSES)
  const pooled = new Map<string, Candidate>()
  for (const candidates of byClass.values()) {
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
    const competitorDomains = new Set(candidate.edges.flatMap(edge => edge.competitorDomains))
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
      competitorDomains: [...competitorDomains],
      competitorMentions: candidate.observation!.competitorMentionDomains.filter(domain => competitorDomains.has(domain)),
      competitorCitations: candidate.observation!.competitorCitationDomains.filter(domain => competitorDomains.has(domain)),
      cohortKey: cohortKeys.get(candidate.slot.id)!,
      queryClass: queryClass === 'unknown' ? null : queryClass,
    }
  }
  return {
    snapshots: [...pooled.values()].filter(candidate => candidate.observation !== null).map(candidate => {
      const classes = new Set(candidate.edges.map(edge => edge.queryClass))
      return row(candidate, classes.size === 1 ? candidate.edges[0]!.queryClass : null)
    }),
    classSnapshots: [...byClass].flatMap(([queryClass, candidates]) => candidates.filter(candidate => candidate.observation !== null).map(candidate => row(candidate, queryClass))),
  }
}
