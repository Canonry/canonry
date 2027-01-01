/**
 * Pure measurement-report engine.
 *
 * This module deliberately owns no database, provider, network, or route
 * concerns. Callers supply a frozen plan, expected execution/provider slots,
 * and stored observations. That keeps historical reconstruction explicit and
 * prevents a read from mutating or re-fetching evidence.
 */

import { answerProseForMentions, measurementNameKey, measurementNamePattern, measurementNameStartKeys, measurementNameText, measurementNameTextMatch, measurementNameWordList, measurementNameWords, MentionIdentities, normalizeIdentityText, normalizeMeasurementHost, rateOverChecked, rateOverCheckedAnswers, readMeasurementName, compareText, sortedUnique, type MeasurementNameWordList, type MentionIdentity } from '@canonry/canonry-contracts'

export type MeasurementAttributionClass =
  | 'assigned'
  | 'sibling'
  | 'ownedUnmapped'
  | 'external'
  | 'ambiguous'
  | 'invalid'

export type MeasurementUsageEdgeType = 'baseline' | 'target'
export type MeasurementQueryClass = 'branded' | 'non-brand'
export type MeasurementUrlMatchMode = 'exact' | 'prefix' | 'host'
export type MeasurementMetricReason =
  | 'incomplete'
  | 'evidence-incomplete'
  | 'identity-ambiguous'
  | 'no-population'
  | 'aliasless'
  | 'no-competitors'
  | 'no-project-aliases'
  | 'citation-not-measured'

export interface MeasurementTargetUrlInput {
  id: string
  mode: MeasurementUrlMatchMode
  host: string
  path?: string
  pathCase?: 'sensitive' | 'insensitive'
}

export interface MeasurementTargetInput {
  id: string
  label: string
  aliases: readonly string[]
  /** Explicit, revision-frozen qualified names. Absent preserves legacy aliases. */
  identityAliases?: readonly string[]
  urls: readonly MeasurementTargetUrlInput[]
}

export interface MeasurementCompetitorInput {
  /** Revision-pinned domain used for a comparable SoV row. */
  domain: string
  aliases: readonly string[]
}

export interface MeasurementGroupInput {
  id: string
  label: string
  targetIds: readonly string[]
  competitors: readonly MeasurementCompetitorInput[]
}

export interface MeasurementExpectedSlotInput {
  id: string
  executionId: string
  queryText: string
  provider: string
  location: string | null
  requestedModel?: string | null
}

export type MeasurementUsageEdgeInput =
  | {
      id: string
      type: 'baseline'
      executionId: string
    }
  | {
      id: string
      type: 'target'
      executionId: string
      targetId: string
      /**
       * The frozen class of the assignment behind this edge. It travels with the
       * edge because one question can be Branded for one Property and Non-brand
       * for another. Absent when the revision recorded none.
       */
      queryClass?: MeasurementQueryClass | null
    }

export interface MeasurementObservationInput {
  id: string
  executionId: string | null
  queryText: string
  provider: string
  location: string | null
  answerText: string | null
  /** Live/post-v111 evidence. When non-null this always wins. */
  citedUrls: readonly string[] | null
  citedUrlsComplete: boolean
  /** Offline-only recovery supplied by the caller from stored raw evidence. */
  historicalCitedUrls?: readonly string[]
  historicalCitedUrlsComplete?: boolean
  /**
   * False when the answer's engine returns no sources (a local model with no
   * web access): whether it cites a Property was never measured. Such an
   * answer is in no citation basis and is neither evidence-incomplete nor
   * historical. Absent means measured.
   */
  citationMeasured?: boolean
  /**
   * Properties whose stored sentiment verdict on this answer is
   * `wrong-subject` (the snapshot's `wrong_subject_target_keys`): a name match
   * for one of them is not a mention of it.
   */
  wrongSubjectTargetIds?: readonly string[]
}

export interface MeasurementReportInput {
  revision: number
  ownedHosts: readonly string[]
  /** Revision-pinned project identity. Never derive this from current project state. */
  projectBrandNames: readonly string[]
  /** Revision-pinned canonical project domain for the symmetric SoV output. */
  projectDomain: string
  targets: readonly MeasurementTargetInput[]
  groups: readonly MeasurementGroupInput[]
  expectedSlots: readonly MeasurementExpectedSlotInput[]
  usageEdges: readonly MeasurementUsageEdgeInput[]
  observations: readonly MeasurementObservationInput[]
}

export interface MeasurementAttributionResult {
  classification: MeasurementAttributionClass
  normalizedUrl: string | null
  matchedTargetIds: string[]
  matchedUrlIds: string[]
}

export interface MeasurementAttributionEvidence extends MeasurementAttributionResult {
  observationId: string
  expectedSlotId: string
  executionId: string
  usageEdgeId: string
  usageEdgeType: MeasurementUsageEdgeType
  provider: string
  queryText: string
  location: string | null
  sourceUrl: string
  bridged: boolean
  historical: boolean
  evidenceComplete: boolean
}

export interface MeasurementAnswerSource extends MeasurementAttributionResult {
  sourceUrl: string
}

/**
 * One answer as one Property saw it.
 *
 * A per-URL row can only describe a citation, so an answer that mentioned the
 * Property without linking it, or did neither, produced nothing at all. Emitting
 * per usage edge instead means every measured answer is a row and the URLs nest
 * inside it: `sources` is empty exactly where the gap is.
 *
 * `mentioned` is null when the observation has no answer text to read — a
 * missing signal must never be reported as "not mentioned" — and on a baseline
 * edge, which belongs to no Property for a mention to be about.
 */
export interface MeasurementAnswerEvidence {
  observationId: string
  expectedSlotId: string
  executionId: string
  usageEdgeId: string
  usageEdgeType: MeasurementUsageEdgeType
  provider: string
  queryText: string
  location: string | null
  queryClass: MeasurementQueryClass | null
  mentioned: boolean | null
  mentionIdentity: MentionIdentity | null
  cited: boolean | null
  /** False when the engine returns no sources, so `cited` is null for that reason, not partial capture. */
  citationMeasured: boolean
  sources: MeasurementAnswerSource[]
  /** The FULL count. A reader may cap `sources`; this never shrinks with it. */
  sourceCount: number
  sourcesTruncated: boolean
  bridged: boolean
  historical: boolean
  evidenceComplete: boolean
}

/**
 * `unattributed` appears only on a mention rate that left answers out because
 * their identity could not be tied to one Property. `unchecked` appears only on
 * a citation rate that left saved answers out because their source capture was
 * incomplete, and `citationNotMeasured` only on a citation rate that left out
 * answers whose engine returns no sources. Those answers are in neither the
 * numerator nor the denominator; absent means none were left out. A mention
 * count never shares a rate with a citation count.
 */
export type MeasurementRate =
  | { numerator: number; denominator: number; rate: number; reason?: never; unattributed?: number; unchecked?: number; citationNotMeasured?: number }
  | { numerator: null; denominator: null; rate: null; reason: MeasurementMetricReason; unattributed?: never; unchecked?: never; citationNotMeasured?: never }

export interface MeasurementCompleteness {
  executed: number
  expected: number
  /**
   * Executed observations whose citation capture is complete. This is the exact
   * denominator basis of every source-dependent rate, so a reader can always see
   * how many of the executed observations a coverage rate was computed over.
   * Equal to `executed` when `sourceComplete` is true.
   */
  sourceCompleteObservations: number
  /**
   * Executed observations whose engine returns no sources, so their citation
   * was never measured. Outside `sourceCompleteObservations`, and never a
   * reason for `sourceComplete` to be false: nothing was left uncaptured.
   */
  citationNotMeasuredObservations: number
  complete: boolean
  sourceComplete: boolean
  answerComplete: boolean
}

export interface MeasurementProviderCoverage {
  provider: string
  completeness: MeasurementCompleteness
  answerCoverage: MeasurementRate
}

export type MeasurementSovDomain =
  | { domain: string; own: boolean; presentIn: number; of: number; reason?: never }
  | { domain: string; own: boolean; presentIn: null; of: null; reason: MeasurementMetricReason }

export interface MeasurementSov {
  /** One frozen project row and one row per competitor domain. */
  domains: MeasurementSovDomain[]
  providers: Array<{ provider: string; domains: MeasurementSovDomain[] }>
}

export interface MeasurementGroupReport {
  id: string
  label: string
  /** Revision-pinned member ids for Target drill-down. */
  targetIds: string[]
  completeness: MeasurementCompleteness
  answerCoverage: MeasurementRate
  targetCoverage: MeasurementRate
  sov: MeasurementSov
  providers: MeasurementProviderCoverage[]
}

export interface MeasurementTargetProviderReport {
  provider: string
  completeness: MeasurementCompleteness
  citationCoverage: MeasurementRate
  mentionCoverage: MeasurementRate
}

export interface MeasurementTargetReport {
  id: string
  label: string
  completeness: MeasurementCompleteness
  citationCoverage: MeasurementRate
  mentionCoverage: MeasurementRate
  providers: MeasurementTargetProviderReport[]
}

export interface MeasurementReport {
  revision: number
  groups: MeasurementGroupReport[]
  targets: MeasurementTargetReport[]
  evidence: MeasurementAttributionEvidence[]
  diagnostics: {
    bridgedObservationIds: string[]
    historicalObservationIds: string[]
    evidenceIncompleteObservationIds: string[]
    citationNotMeasuredObservationIds: string[]
    ambiguousObservationIds: string[]
    unmatchedObservationIds: string[]
  }
}

/** One comparable name and the revision-pinned aliases it is recognized by. */
export interface MeasurementNamedIdentityInput {
  key: string
  aliases: readonly string[]
}

export interface MeasurementOverviewInput extends MeasurementReportInput {
  /** The Properties this scope selects. Every metric is taken over slots reachable from them. */
  scopeTargetIds: readonly string[]
  /**
   * Identities for the shared-denominator named share. The caller supplies them
   * only where the spec allows one, so the kernel never has to know which scope
   * it is serving.
   */
  namedIdentities?: readonly MeasurementNamedIdentityInput[]
}

export interface MeasurementOverviewPropertyProviderRow {
  provider: string
  mentionCoverage: MeasurementRate
  citationCoverage: MeasurementRate
}

export interface MeasurementOverviewPropertyRow {
  targetId: string
  mentionCoverage: MeasurementRate
  citationCoverage: MeasurementRate
  /**
   * The same two rates taken over each engine's own slots. They are not parts
   * of a whole and never sum to the Property total; an engine with no slot for
   * this Property is absent rather than zero.
   */
  providers: MeasurementOverviewPropertyProviderRow[]
  flags: number
}

export interface MeasurementNamedShareOfVoice {
  /** One shared denominator: the sum of named presence credits, not a slot count. */
  denominator: number
  entries: Array<{ key: string; credits: number; share: number }>
}

export interface MeasurementOverview {
  eligibleSlots: number
  answeredSlots: number
  /** Run-level provenance, independent of whether any recovered source URL produced an evidence row. */
  includesHistoricalData: boolean
  propertiesMentioned: MeasurementRate
  mentionCoverage: MeasurementRate
  citationCoverage: MeasurementRate
  brandPresence: MeasurementRate
  namedShareOfVoice: MeasurementNamedShareOfVoice | null
  properties: MeasurementOverviewPropertyRow[]
  flags: number
}

/** Optional deterministic preparation diagnostics for large frozen reports. */
export interface MeasurementPreparationBuildOptions {
  /** Number of distinct source strings attributed during this one report build. */
  onSourceAttributionComputed?: (uniqueSources: number) => void
}

/**
 * Optional deterministic work hook for callers that need to profile a large
 * overview without using a wall-clock threshold. The callback reports the one
 * pass that builds reusable attribution indexes.
 */
export interface MeasurementOverviewBuildOptions extends MeasurementPreparationBuildOptions {
  onEvidenceIndexed?: (rows: number) => void
}

/**
 * Reuses a run's prepared attribution evidence and indexes while evaluating
 * several reporting scopes. A portfolio summary needs this for its overall
 * scope plus every market: each scope changes only its selected Properties.
 */
export interface MeasurementOverviewEvaluator {
  evaluate(
    scopeTargetIds: readonly string[],
    namedIdentities?: readonly MeasurementNamedIdentityInput[],
  ): MeasurementOverview
}

interface ParsedSourceUrl {
  normalizedUrl: string
  host: string
  path: string
}

/**
 * URL-to-target winners are independent of the usage edge. The edge only
 * decides whether a single winner is assigned to itself or belongs to a
 * sibling. Keeping that split explicit lets one report cache the costly URL
 * parse and target-route scan without altering attribution semantics.
 */
type SourceAttributionClass = Exclude<MeasurementAttributionClass, 'assigned' | 'sibling'> | 'matched'

interface SourceAttribution {
  classification: SourceAttributionClass
  normalizedUrl: string | null
  matchedTargetIds: string[]
  matchedUrlIds: string[]
}

interface RouteClaim {
  targetId: string
  urlId: string
  modeRank: number
  pathLength: number
}

interface PreparedObservation {
  input: MeasurementObservationInput
  /**
   * The answer's prose (`answerProseForMentions`), null when the answer text
   * is. Every mention read uses this, never `input.answerText`: an alias that
   * appears only in a citation chip or a cited URL path is not a mention.
   */
  mentionText: string | null
  slot: MeasurementExpectedSlotInput
  bridged: boolean
  historical: boolean
  /** False when the engine returns no sources; such an observation is never `sourceComplete`. */
  citationMeasured: boolean
  sourceComplete: boolean
  sourceUrls: string[]
  mentionedTargetIds: ReadonlySet<string>
  unknownMentionTargetIds: ReadonlySet<string>
  /** Named by the answer, but sentiment found the answer is about another subject. */
  wrongSubjectTargetIds: ReadonlySet<string>
  citedTargetIds: ReadonlySet<string>
}

interface PreparedReport {
  observationsBySlot: ReadonlyMap<string, PreparedObservation>
  answers: MeasurementAnswerEvidence[]
  evidence: MeasurementAttributionEvidence[]
  diagnostics: MeasurementReport['diagnostics']
}

function normalizedHost(value: string): string {
  try {
    return normalizeMeasurementHost(value)
  } catch {
    return value.trim().toLocaleLowerCase('en').replace(/\.$/, '').replace(/^www\./, '')
  }
}

function normalizedPath(value: string | undefined): string {
  if (!value) return '/'
  const absolute = value.startsWith('/') ? value : `/${value}`
  let pathname = absolute
  try {
    pathname = new URL(`https://measurement.invalid${absolute}`).pathname
  } catch {
    // An invalid configured matcher simply cannot claim a valid source URL.
  }
  const pieces: string[] = []
  let slash = false
  for (const character of pathname) {
    if (character === '/') {
      if (!slash) pieces.push(character)
      slash = true
    } else {
      pieces.push(character)
      slash = false
    }
  }
  while (pieces.length > 1 && pieces.at(-1) === '/') pieces.pop()
  return pieces.join('') || '/'
}

function parseSourceUrl(value: string): ParsedSourceUrl | null {
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    parsed.hash = ''
    const host = normalizedHost(parsed.hostname)
    const path = normalizedPath(parsed.pathname)
    parsed.pathname = path
    return { normalizedUrl: parsed.toString(), host, path }
  } catch {
    return null
  }
}

function ownedBy(host: string, roots: readonly string[]): boolean {
  return roots.some(root => host === root || host.endsWith(`.${root}`))
}

interface CompiledTargetRoute {
  targetId: string
  url: MeasurementTargetUrlInput
  path: string
}

function compiledTargetRoutes(targets: readonly MeasurementTargetInput[]): ReadonlyMap<string, CompiledTargetRoute[]> {
  const routes = new Map<string, CompiledTargetRoute[]>()
  for (const target of targets) {
    for (const url of target.urls) {
      const host = normalizedHost(url.host)
      const path = url.mode === 'host' ? '' : normalizedPath(url.path)
      const rows = routes.get(host) ?? []
      rows.push({ targetId: target.id, url, path: url.pathCase === 'insensitive' ? path.toLocaleLowerCase('en') : path })
      routes.set(host, rows)
    }
  }
  return routes
}

function routeClaim(
  source: ParsedSourceUrl,
  route: CompiledTargetRoute,
): RouteClaim | null {
  const { targetId, url, path: matcherPath } = route
  if (url.mode === 'host') return { targetId, urlId: url.id, modeRank: 1, pathLength: 0 }

  const sourcePath = url.pathCase === 'insensitive'
    ? source.path.toLocaleLowerCase('en')
    : source.path
  const matches = url.mode === 'exact'
    ? sourcePath === matcherPath
    : matcherPath === '/' || sourcePath === matcherPath || sourcePath.startsWith(`${matcherPath}/`)
  if (!matches) return null
  return {
    targetId,
    urlId: url.id,
    modeRank: url.mode === 'exact' ? 3 : 2,
    pathLength: matcherPath.length,
  }
}

function classifySourceAttribution(
  value: string,
  routes: ReadonlyMap<string, readonly CompiledTargetRoute[]>,
  normalizedOwnedHosts: readonly string[],
): SourceAttribution {
  const source = parseSourceUrl(value)
  if (!source) {
    return { classification: 'invalid', normalizedUrl: null, matchedTargetIds: [], matchedUrlIds: [] }
  }

  const claims: RouteClaim[] = []
  for (const route of routes.get(source.host) ?? []) {
    const claim = routeClaim(source, route)
    if (claim) claims.push(claim)
  }
  claims.sort((left, right) => (
    right.modeRank - left.modeRank
    || right.pathLength - left.pathLength
    || compareText(left.targetId, right.targetId)
    || compareText(left.urlId, right.urlId)
  ))

  const best = claims.at(0)
  if (!best) {
    return {
      classification: ownedBy(source.host, normalizedOwnedHosts) ? 'ownedUnmapped' : 'external',
      normalizedUrl: source.normalizedUrl,
      matchedTargetIds: [],
      matchedUrlIds: [],
    }
  }
  const winners = claims.filter(claim => claim.modeRank === best.modeRank && claim.pathLength === best.pathLength)
  const matchedTargetIds = sortedUnique(winners.map(claim => claim.targetId))
  const matchedUrlIds = sortedUnique(winners.map(claim => claim.urlId))
  if (matchedTargetIds.length !== 1) {
    return { classification: 'ambiguous', normalizedUrl: source.normalizedUrl, matchedTargetIds, matchedUrlIds }
  }

  return {
    classification: 'matched',
    normalizedUrl: source.normalizedUrl,
    matchedTargetIds,
    matchedUrlIds,
  }
}

function classifySourceForUsageEdge(
  source: SourceAttribution,
  usageEdge: MeasurementUsageEdgeInput,
): MeasurementAttributionResult {
  if (source.classification !== 'matched') {
    return {
      classification: source.classification,
      normalizedUrl: source.normalizedUrl,
      matchedTargetIds: source.matchedTargetIds,
      matchedUrlIds: source.matchedUrlIds,
    }
  }
  return {
    classification: usageEdge.type === 'target' && usageEdge.targetId === source.matchedTargetIds[0]
      ? 'assigned'
      : 'sibling',
    normalizedUrl: source.normalizedUrl,
    matchedTargetIds: source.matchedTargetIds,
    matchedUrlIds: source.matchedUrlIds,
  }
}

export function classifyCitedUrl(
  value: string,
  targets: readonly MeasurementTargetInput[],
  ownedHosts: readonly string[],
  usageEdge: MeasurementUsageEdgeInput,
): MeasurementAttributionResult {
  return classifySourceForUsageEdge(
    classifySourceAttribution(value, compiledTargetRoutes(targets), ownedHosts.map(normalizedHost)),
    usageEdge,
  )
}

export function normalizeMeasurementLocation(value: string | null): string | null {
  if (value === null) return null
  return normalizeIdentityText(value) || null
}

/** Shared with the Property name editor, so its warnings read the words this matcher reads. */
const words = measurementNameWords

/** A text's words with the ones a raised mark wrote (`tm` in `Harbor Point™`), where no match begins. */
type TextWords = MeasurementNameWordList

const NO_TEXT_WORDS: TextWords = measurementNameWordList('')

/** The exact token identity used when deciding whether two Target aliases are ambiguous. */
export function measurementMentionAliasKey(value: string): string {
  return measurementNameKey(value)
}

/** `prose` is an answer's `answerProseForMentions` text, never the raw answer. */
function containsAnyAlias(prose: string, aliases: readonly string[]): boolean {
  const text = measurementNameWordList(prose)
  const names = aliases.map(measurementNameWordList).filter(name => name.words.length > 0)
  for (let start = 0; start < text.words.length; start++) {
    if (names.some(name => readMeasurementName(text, start, name) !== null)) return true
  }
  return false
}

/**
 * A Property name's words with the Property it names, on one object: the
 * matcher can read thousands of names under one first word ("The"), so it
 * reads each name straight off its alias, one object fewer per name.
 */
interface MentionAlias extends MeasurementNameWordList {
  readonly targetId: string
}

function compiledMentionAliases(targets: readonly MeasurementTargetInput[]): MentionAlias[] {
  return targets.flatMap(target => target.aliases.map(alias => ({ ...measurementNameWordList(alias), targetId: target.id })))
    .filter(alias => alias.words.length > 0)
}

/** Aliases by each key they can begin under (`measurementNameStartKeys`), so a text word finds every alias that can begin on it. */
function indexMentionAliases(aliases: readonly MentionAlias[]): ReadonlyMap<string, MentionAlias[]> {
  const byStartKey = new Map<string, MentionAlias[]>()
  for (const alias of aliases) {
    for (const key of measurementNameStartKeys(alias, 0)) {
      const rows = byStartKey.get(key) ?? []
      rows.push(alias)
      byStartKey.set(key, rows)
    }
  }
  return byStartKey
}

/** `ownersByStart`, when given, gets the Properties each name the matcher reads was credited to, by its first word. */
function mentionedTargetsForAliases(
  answerText: string | null,
  aliases: ReadonlyMap<string, readonly MentionAlias[]>,
  prepared?: TextWords,
  ownersByStart?: Map<number, readonly string[]>,
): { mentioned: Set<string>; unknown: Set<string> } {
  const result = new Set<string>()
  const unknown = new Set<string>()
  if (answerText === null) return { mentioned: result, unknown }
  const text = prepared ?? measurementNameWordList(answerText)

  for (let start = 0; start < text.words.length;) {
    // The longest name wins, then the one NFKC reads there (`Studio 3` over
    // `Studio³` in "Studio 3", `Studio3` over `Studio 3` in "Studio³"); any
    // tie left is ambiguous.
    let end = -1
    let rewritten = 0
    let owners: string[] = []
    for (const key of text.raised.has(start) ? [] : measurementNameStartKeys(text, start)) {
      for (const alias of aliases.get(key) ?? []) {
        const read = readMeasurementName(text, start, alias)
        if (read === null || read.end < end || (read.end === end && read.rewritten > rewritten)) continue
        if (read.end > end || read.rewritten < rewritten) owners = []
        end = read.end
        rewritten = read.rewritten
        owners.push(alias.targetId)
      }
    }
    if (end === -1) {
      start++
      continue
    }
    owners = sortedUnique(owners)
    ownersByStart?.set(start, owners)
    if (owners.length === 1) result.add(owners[0]!)
    else for (const owner of owners) unknown.add(owner)
    start = end
  }
  for (const owner of result) unknown.delete(owner)
  return { mentioned: result, unknown }
}

/** A question built around a name, over `measurementNameText`, with the name and the marks after it as group 1. */
interface IdentityFrame {
  readonly pattern: RegExp
  /** The Property name's words when it has a raised word of its own, which the frame can find read another way than NFKC writes it; else null. */
  readonly markedName: MeasurementNameWordList | null
}

/** Only explicit identity uncertainty is inferred for old revisions: no guessed geography. */
function identityAmbiguityPatterns(aliases: readonly string[]) {
  const patterns = aliases.flatMap(alias => {
    const name = measurementNamePattern(alias)
    if (!name) return []
    const words = measurementNameWordList(alias)
    const markedName = words.raised.size > 0 ? words : null
    const frame = (source: string): IdentityFrame => ({ pattern: new RegExp(source, 'dgu'), markedName })
    // The input is the answer's words as `measurementNameText` joins them, and
    // the name, with any marks after it, is found where the matcher could
    // read it, so `Which Harbor Point™ do you mean?` and `Which Loft² do you
    // mean?` (for `Loft 2`) ask which one is meant. Space/end boundaries also
    // support names whose final token is not an ASCII word character.
    return [{
      clarification: frame(`(?:^| )which (?:specific )?(${name}) (?:(?:(?:do|did) )?you mean|(?:(?:are|were) you|you(?: re| are| were)?) (?:asking about|referring to|talking about))(?= |$)`),
      multipleEntities: [frame(`(?:^| )(${name}) (?:turns out to |can |could |may )?refers? to (?:a )?(?:few |several |multiple |different )`),
        frame(`(?:^| )(${name}) is (?:a |the )?name shared by(?= |$)`),
        frame(`(?:^| )(?:several|multiple|different) (?:places|properties|businesses|communities|entities) (?:called|named) (${name})(?= |$)`)],
    }]
  })
  return {
    clarification: patterns.map(pattern => pattern.clarification),
    multipleEntities: patterns.flatMap(pattern => pattern.multipleEntities),
  }
}

/**
 * Whether `frame` finds its name in the answer where the name is this
 * Property's. In plain words that write each of the name's marks as NFKC
 * does (`Harbor PointTM` for `Harbor Point™`), the name counts wherever it
 * is found, as a plain name does. Found only by reading a mark another way,
 * the Property's own or one the answer writes in or after the name, it is
 * this Property's only where the matcher credits it (`ownersByStart`), so
 * `Which Harbor Point² do you mean?` asks about `Harbor Point²` and not
 * also about `Harbor Point`.
 */
function frameFindsTarget(
  frame: IdentityFrame,
  text: MeasurementNameWordList,
  normalized: string,
  targetId: string,
  ownersByStart: ReadonlyMap<number, readonly string[]>,
): boolean {
  const { pattern, markedName } = frame
  pattern.lastIndex = 0
  // Each search goes on from the end of the last match, which is never
  // empty, so it ends; a frame never overlaps another of the same name.
  for (let match = pattern.exec(normalized); match !== null; match = pattern.exec(normalized)) {
    const [from, to] = match.indices![1]!
    const { start, throughRaised } = measurementNameTextMatch(normalized, from, to)
    if (!throughRaised && (markedName === null || readMeasurementName(text, start, markedName)?.rewritten === 0)) return true
    if (ownersByStart.get(start)?.includes(targetId)) return true
  }
  return false
}

type IdentityPatterns = ReturnType<typeof identityAmbiguityPatterns>

/**
 * Each Property's identity patterns, built the first time an answer names
 * it. Only a named Property's patterns are read, and a large portfolio's
 * patterns cost more to build than a report's reads of them.
 */
function identityPatternsByTarget(): (target: MeasurementTargetInput) => IdentityPatterns {
  const built = new Map<string, IdentityPatterns>()
  return target => {
    let patterns = built.get(target.id)
    if (patterns === undefined) built.set(target.id, patterns = identityAmbiguityPatterns(target.aliases))
    return patterns
  }
}

const NO_TARGETS: ReadonlySet<string> = new Set()

/**
 * The Properties a branded query names among those it is assigned to as
 * branded. A branded query such as "is Harbor Point a good place to live" asks
 * about one Property by name, so an answer that only asks which Harbor Point
 * was meant is still about it. A non-brand query that contains the same name
 * ("apartments near Harbor Point") uses it as a place, so it settles nothing,
 * and neither does a schema v1 assignment, which records no class. The query
 * is read with the answer's own longest-name matcher, so a query naming
 * "Harbor Point East" names that Property and not "Harbor Point".
 */
function queryNamedTargetIds(
  queryText: string | null | undefined,
  brandedTargetIds: Iterable<string> | undefined,
  aliases: ReadonlyMap<string, readonly MentionAlias[]>,
): ReadonlySet<string> {
  if (!queryText || brandedTargetIds === undefined) return NO_TARGETS
  const branded = new Set(brandedTargetIds)
  if (branded.size === 0) return NO_TARGETS
  const named = [...mentionedTargetsForAliases(queryText, aliases).mentioned].filter(id => branded.has(id))
  return named.length === 0 ? NO_TARGETS : new Set(named)
}

/**
 * `text` is the answer's prose (`answerProseForMentions`), never the raw answer.
 * A Property in `wrongSubjectTargetIds` (sentiment found the answer is about
 * another subject) is neither mentioned nor unknown, however its name matched:
 * it moves to `wrongSubject`, so a reader can say why the name did not count.
 */
function resolveMentionIdentity(
  text: string | null,
  targets: readonly MeasurementTargetInput[],
  aliases: ReadonlyMap<string, readonly MentionAlias[]>,
  citedTargetIds: ReadonlySet<string>,
  ambiguityPatterns = identityPatternsByTarget(),
  queryNamed: ReadonlySet<string> = NO_TARGETS,
  wrongSubjectTargetIds: ReadonlySet<string> = NO_TARGETS,
): { mentioned: Set<string>; unknown: Set<string>; wrongSubject: Set<string> } {
  const textWords = text === null ? NO_TEXT_WORDS : measurementNameWordList(text)
  const ownersByStart = new Map<number, readonly string[]>()
  const state = { ...mentionedTargetsForAliases(text, aliases, textWords, ownersByStart), wrongSubject: new Set<string>() }
  if (text === null) return state
  for (const targetId of wrongSubjectTargetIds) {
    if (!state.mentioned.delete(targetId) && !state.unknown.delete(targetId)) continue
    state.wrongSubject.add(targetId)
  }
  const normalized = measurementNameText(textWords)
  for (const target of targets) {
    if (!state.mentioned.has(target.id)) continue
    // A clarification question ("which Harbor Point do you mean?") repeats a
    // name it could not resolve. It names this Property only when the answer
    // cites the Property's own page, or when this Property's branded query
    // named it: the engine was asked about this Property by name.
    // A multi-entity discussion can identify this Property through its own
    // source URL or an explicitly configured qualified identity phrase.
    const patterns = ambiguityPatterns(target)
    const cited = citedTargetIds.has(target.id)
    const qualified = cited
      || ((target.identityAliases?.length ?? 0) > 0 && containsAnyAlias(text, target.identityAliases!))
    const clarified = cited || queryNamed.has(target.id)
    const finds = (frame: IdentityFrame) => frameFindsTarget(frame, textWords, normalized, target.id, ownersByStart)
    const unresolved = (!clarified && patterns.clarification.some(finds))
      || (!qualified && (patterns.multipleEntities.some(finds) || (target.identityAliases?.length ?? 0) > 0))
    if (unresolved) { state.mentioned.delete(target.id); state.unknown.add(target.id) }
  }
  return state
}

/**
 * Target-scoped mention state for a stored answer.
 *
 * This deliberately delegates to the same longest-alias, ambiguity-aware
 * matcher used by report aggregates. A Property detail must not reimplement
 * alias matching and accidentally credit a shared alias to both Properties.
 */
export function targetMentionedInAnswer(
  answerText: string | null,
  targetId: string,
  targets: readonly MeasurementTargetInput[],
): boolean | null {
  if (answerText === null) return null
  const state = resolveMentionIdentity(
    answerProseForMentions(answerText),
    targets,
    indexMentionAliases(compiledMentionAliases(targets)),
    new Set(),
  )
  return state.unknown.has(targetId) ? null : state.mentioned.has(targetId)
}

/** The frozen query one stored answer was asked, for `createTargetMentionReader`. */
export interface MentionReaderQuery {
  text: string
  /**
   * The answer's Properties whose frozen assignment on this query is branded.
   * Only these can be named by the query; a non-brand assignment never is.
   */
  brandedTargetIds: readonly string[]
}

/** Prepared frozen identities for repeated answer reads, preserving ambiguous matches. */
export function createTargetMentionReader(targets: readonly MeasurementTargetInput[], ownedHosts: readonly string[] = []): (answerText: string | null, targetIds: readonly string[], citedUrls?: readonly string[], query?: MentionReaderQuery | null, wrongSubjectTargetIds?: readonly string[] | null) => boolean | null {
  const compiledAliases = compiledMentionAliases(targets)
  const mentionableIds = new Set(compiledAliases.map(alias => alias.targetId))
  const aliases = indexMentionAliases(compiledAliases)
  const ambiguityPatterns = identityPatternsByTarget()
  const routes = compiledTargetRoutes(targets)
  const normalizedOwnedHosts = ownedHosts.map(normalizedHost)
  return (answerText, targetIds, citedUrls = [], query = null, wrongSubjectTargetIds = null) => {
    if (answerText === null || targetIds.length === 0) return null
    const citedTargetIds = new Set(citedUrls.flatMap(url => {
      const source = classifySourceAttribution(url, routes, normalizedOwnedHosts)
      return source.classification === 'matched' ? source.matchedTargetIds : []
    }))
    // Only the answer's own Properties with a branded assignment on this
    // query can be identified by it.
    const queryNamed = query === null
      ? NO_TARGETS
      : queryNamedTargetIds(query.text, query.brandedTargetIds.filter(id => targetIds.includes(id)), aliases)
    const wrongSubject = wrongSubjectTargetIds && wrongSubjectTargetIds.length > 0 ? new Set(wrongSubjectTargetIds) : NO_TARGETS
    const state = resolveMentionIdentity(answerProseForMentions(answerText), targets, aliases, citedTargetIds, ambiguityPatterns, queryNamed, wrongSubject)
    if (targetIds.some(id => state.mentioned.has(id))) return true
    return targetIds.some(id => !mentionableIds.has(id) || state.unknown.has(id)) ? null : false
  }
}

function observationSource(observation: MeasurementObservationInput): {
  urls: string[]
  historical: boolean
  complete: boolean
} {
  // No sources were returned, so none was missed: not historical, not a
  // partial capture, and outside every citation basis.
  if (observation.citationMeasured === false) return { urls: [], historical: false, complete: false }
  if (observation.citedUrls !== null) {
    return {
      urls: sortedUnique(observation.citedUrls),
      historical: false,
      complete: observation.citedUrlsComplete,
    }
  }
  return {
    urls: sortedUnique(observation.historicalCitedUrls ?? []),
    historical: true,
    complete: observation.historicalCitedUrlsComplete === true,
  }
}

function prepareReport(
  input: MeasurementReportInput,
  options: MeasurementPreparationBuildOptions = {},
  detailedEvidence = true,
): PreparedReport {
  const ambiguous = new Set<string>()
  const unmatched = new Set<string>()
  const bridged = new Set<string>()
  const candidates = new Map<string, MeasurementObservationInput[]>()
  // Alias tokenization is definition work, not answer work. A portfolio's
  // frozen aliases are stable for this preparation pass, so compiling them
  // once avoids rescanning hundreds of Property names for every provider
  // answer while preserving the same longest/ambiguous matching algorithm.
  const mentionAliases = compiledMentionAliases(input.targets)
  const aliasesByFirstWord = indexMentionAliases(mentionAliases)
  const ambiguityPatterns = identityPatternsByTarget()
  const slotsByIdentity = new Map<string, MeasurementExpectedSlotInput[]>()
  const slotsByLegacyIdentity = new Map<string, MeasurementExpectedSlotInput[]>()
  for (const slot of input.expectedSlots) {
    for (const [index, key] of [
      [slotsByIdentity, JSON.stringify([slot.executionId, slot.provider])],
      [slotsByLegacyIdentity, JSON.stringify([slot.queryText, slot.provider, normalizeMeasurementLocation(slot.location)])],
    ] as const) {
      const slots = index.get(key) ?? []; slots.push(slot); index.set(key, slots)
    }
  }

  for (const observation of input.observations) {
    const slots = (observation.executionId !== null
      ? slotsByIdentity.get(JSON.stringify([observation.executionId, observation.provider]))
      : slotsByLegacyIdentity.get(JSON.stringify([observation.queryText, observation.provider, normalizeMeasurementLocation(observation.location)]))) ?? []
    if (slots.length === 0) {
      unmatched.add(observation.id)
      continue
    }
    if (slots.length !== 1) {
      ambiguous.add(observation.id)
      continue
    }
    const slot = slots[0]!
    const rows = candidates.get(slot.id) ?? []
    rows.push(observation)
    candidates.set(slot.id, rows)
  }

  const observationsBySlot = new Map<string, PreparedObservation>()
  const historical = new Set<string>()
  const evidenceIncomplete = new Set<string>()
  const citationNotMeasured = new Set<string>()
  for (const slot of [...input.expectedSlots].sort((left, right) => compareText(left.id, right.id))) {
    const rows = candidates.get(slot.id) ?? []
    if (rows.length > 1) {
      for (const row of rows) ambiguous.add(row.id)
      continue
    }
    const observation = rows.at(0)
    if (!observation || ambiguous.has(observation.id)) continue
    const source = observationSource(observation)
    const citationMeasured = observation.citationMeasured !== false
    const isBridged = observation.executionId === null
    if (isBridged) bridged.add(observation.id)
    if (source.historical) historical.add(observation.id)
    if (!citationMeasured) citationNotMeasured.add(observation.id)
    else if (!source.complete) evidenceIncomplete.add(observation.id)
    observationsBySlot.set(slot.id, {
      input: observation,
      mentionText: answerProseForMentions(observation.answerText),
      slot,
      bridged: isBridged,
      historical: source.historical,
      citationMeasured,
      sourceComplete: source.complete,
      sourceUrls: source.urls,
      mentionedTargetIds: new Set(),
      unknownMentionTargetIds: new Set(),
      wrongSubjectTargetIds: new Set(),
      citedTargetIds: new Set(),
    })
  }

  const edgesByExecution = new Map<string, MeasurementUsageEdgeInput[]>()
  for (const edge of input.usageEdges) {
    const edges = edgesByExecution.get(edge.executionId) ?? []
    edges.push(edge)
    edgesByExecution.set(edge.executionId, edges)
  }

  // One row per (answer, usage edge). A slot with no cited URL at all still
  // produces a row here, which is the only way a Property's gap is visible: the
  // per-URL rows below can describe a citation and nothing else.
  const answers: MeasurementAnswerEvidence[] = []
  // A portfolio can fan one answer out to hundreds of Property edges. Parsing
  // and route-ranking a source per edge turns that normal shape into an
  // O(edges × targets × sources) read. The winners below are edge-independent;
  // only assigned vs sibling is projected per edge.
  const normalizedOwnedHosts = input.ownedHosts.map(normalizedHost)
  // Host/path normalization belongs to the frozen definition, not each source.
  const targetRoutes = compiledTargetRoutes(input.targets)
  const sourceAttributions = new Map<string, SourceAttribution>()
  const sourceAttribution = (sourceUrl: string): SourceAttribution => {
    const cached = sourceAttributions.get(sourceUrl)
    if (cached !== undefined) return cached
    const resolved = classifySourceAttribution(sourceUrl, targetRoutes, normalizedOwnedHosts)
    sourceAttributions.set(sourceUrl, resolved)
    return resolved
  }
  // Computed once: a Property whose aliases tokenize to nothing can never be
  // mentioned, and the rate path already treats that as unreadable.
  const mentionableIds = new Set(
    mentionAliases.map(alias => alias.targetId),
  )
  // The Properties each query names among the ones it is assigned to as
  // branded. One query serves every engine of an execution, so it is read
  // once per execution.
  const queryNamedByExecution = new Map<string, ReadonlySet<string>>()
  const queryNamedFor = (slot: MeasurementExpectedSlotInput): ReadonlySet<string> => {
    const cached = queryNamedByExecution.get(slot.executionId)
    if (cached !== undefined) return cached
    const branded = (edgesByExecution.get(slot.executionId) ?? [])
      .flatMap(edge => edge.type === 'target' && edge.queryClass === 'branded' ? [edge.targetId] : [])
    const named = queryNamedTargetIds(slot.queryText, branded, aliasesByFirstWord)
    queryNamedByExecution.set(slot.executionId, named)
    return named
  }
  for (const observation of observationsBySlot.values()) {
    const citedTargetIds = new Set(observation.sourceUrls.flatMap(url => {
      const source = sourceAttribution(url)
      return source.classification === 'matched' ? source.matchedTargetIds : []
    }))
    const mentions = resolveMentionIdentity(
      observation.mentionText,
      input.targets,
      aliasesByFirstWord,
      citedTargetIds,
      ambiguityPatterns,
      queryNamedFor(observation.slot),
      new Set(observation.input.wrongSubjectTargetIds ?? []),
    )
    observation.mentionedTargetIds = mentions.mentioned
    observation.unknownMentionTargetIds = mentions.unknown
    observation.wrongSubjectTargetIds = mentions.wrongSubject
    observation.citedTargetIds = citedTargetIds
    if (!detailedEvidence) continue
    const edges = [...(edgesByExecution.get(observation.slot.executionId) ?? [])]
      .sort((left, right) => compareText(left.id, right.id))
    for (const edge of edges) {
      const sources = observation.sourceUrls.map(sourceUrl => {
        const { classification, normalizedUrl, matchedTargetIds, matchedUrlIds } =
          classifySourceForUsageEdge(sourceAttribution(sourceUrl), edge)
        return { sourceUrl, normalizedUrl, classification, matchedTargetIds, matchedUrlIds }
      })
      answers.push({
        observationId: observation.input.id,
        expectedSlotId: observation.slot.id,
        executionId: observation.slot.executionId,
        usageEdgeId: edge.id,
        usageEdgeType: edge.type,
        provider: observation.slot.provider,
        queryText: observation.slot.queryText,
        location: observation.slot.location,
        queryClass: edge.type === 'target' ? (edge.queryClass ?? null) : null,
        // Read per Property, because that is the granularity a Property page
        // asks about. Null where there is no signal to read at all: a baseline
        // edge names no Property, and an observation without answer text was
        // never searched — neither is "not mentioned".
        mentioned: mentionedForEdge(observation, edge, mentionableIds),
        mentionIdentity: edge.type === 'target' && observation.wrongSubjectTargetIds.has(edge.targetId)
          ? MentionIdentities['wrong-subject']
          : null,
        // A positive survives incomplete capture: a source we DID see and
        // matched is still a citation. A negative does not — with capture
        // incomplete we cannot tell "not cited" from "we never saw the
        // sources", and reporting the first would be a measured zero. An
        // engine with no sources has no source to match and is null too.
        cited: sources.some(source => source.classification === 'assigned')
          ? true
          : observation.sourceComplete ? false : null,
        citationMeasured: observation.citationMeasured,
        sources,
        sourceCount: sources.length,
        sourcesTruncated: false,
        bridged: observation.bridged,
        historical: observation.historical,
        evidenceComplete: observation.sourceComplete,
      })
    }
  }
  answers.sort((left, right) => (
    compareText(left.expectedSlotId, right.expectedSlotId)
    || compareText(left.usageEdgeId, right.usageEdgeId)
  ))

  // The flat per-URL rows are the published shape, so they are DERIVED from the
  // answer rows rather than built beside them: one source of truth, and the two
  // cannot drift into disagreeing about the same run.
  const evidence: MeasurementAttributionEvidence[] = answers.flatMap(answer => answer.sources.map(source => ({
    observationId: answer.observationId,
    expectedSlotId: answer.expectedSlotId,
    executionId: answer.executionId,
    usageEdgeId: answer.usageEdgeId,
    usageEdgeType: answer.usageEdgeType,
    provider: answer.provider,
    queryText: answer.queryText,
    location: answer.location,
    sourceUrl: source.sourceUrl,
    bridged: answer.bridged,
    historical: answer.historical,
    evidenceComplete: answer.evidenceComplete,
    classification: source.classification,
    normalizedUrl: source.normalizedUrl,
    matchedTargetIds: source.matchedTargetIds,
    matchedUrlIds: source.matchedUrlIds,
  })))
  evidence.sort((left, right) => (
    compareText(left.expectedSlotId, right.expectedSlotId)
    || compareText(left.usageEdgeId, right.usageEdgeId)
    || compareText(left.sourceUrl, right.sourceUrl)
    || compareText(left.classification, right.classification)
  ))

  options.onSourceAttributionComputed?.(sourceAttributions.size)

  return {
    observationsBySlot,
    answers,
    evidence,
    diagnostics: {
      bridgedObservationIds: sortedUnique([...bridged].filter(id => !ambiguous.has(id))),
      historicalObservationIds: sortedUnique([...historical]),
      evidenceIncompleteObservationIds: sortedUnique([...evidenceIncomplete]),
      citationNotMeasuredObservationIds: sortedUnique([...citationNotMeasured]),
      ambiguousObservationIds: sortedUnique([...ambiguous]),
      unmatchedObservationIds: sortedUnique([...unmatched]),
    },
  }
}

/** Compact projection of the same attribution kernel, without per-edge source rows. */
export function buildMeasurementObservationSignals(input: MeasurementReportInput) {
  const prepared = prepareReport(input, {}, false)
  return [...prepared.observationsBySlot.values()].map(observation => ({
    observationId: observation.input.id,
    mentionedTargetIds: [...observation.mentionedTargetIds],
    unknownMentionTargetIds: [...observation.unknownMentionTargetIds],
    citedTargetIds: [...observation.citedTargetIds],
    citationMeasured: observation.citationMeasured,
    sourceComplete: observation.sourceComplete,
    sourceUrls: observation.sourceUrls,
  }))
}

function slotsForEdges(
  expectedSlots: readonly MeasurementExpectedSlotInput[],
  edges: readonly MeasurementUsageEdgeInput[],
): MeasurementExpectedSlotInput[] {
  const executionIds = new Set(edges.map(edge => edge.executionId))
  const slots = new Map<string, MeasurementExpectedSlotInput>()
  for (const slot of expectedSlots) {
    if (executionIds.has(slot.executionId)) slots.set(slot.id, slot)
  }
  return [...slots.values()].sort((left, right) => compareText(left.id, right.id))
}

function completeness(
  slots: readonly MeasurementExpectedSlotInput[],
  prepared: PreparedReport,
): MeasurementCompleteness {
  const observations = slots.flatMap(slot => {
    const observation = prepared.observationsBySlot.get(slot.id)
    return observation ? [observation] : []
  })
  const complete = observations.length === slots.length
  const sourceCompleteObservations = observations.filter(observation => observation.sourceComplete).length
  const citationNotMeasuredObservations = observations.filter(observation => !observation.citationMeasured).length
  return {
    executed: observations.length,
    expected: slots.length,
    sourceCompleteObservations,
    citationNotMeasuredObservations,
    complete,
    // An answer whose engine returns no sources left nothing uncaptured.
    sourceComplete: complete && sourceCompleteObservations + citationNotMeasuredObservations === observations.length,
    answerComplete: complete && observations.every(observation => observation.input.answerText !== null),
  }
}

/**
 * Cited URLs come from live web sources, so a fraction of them never resolves and
 * some observations land with partial citation capture. Those rows are not zeros
 * and they are not grounds to refuse the whole population: they simply leave the
 * denominator. Every source-dependent rate is computed over exactly this basis,
 * and `MeasurementCompleteness.sourceCompleteObservations` reports its size. An
 * answer-level rate also counts the rows it left out as `unchecked`, or as
 * `citationNotMeasured` when the engine returns no sources at all.
 */
function sourceCompleteSlots(
  slots: readonly MeasurementExpectedSlotInput[],
  prepared: PreparedReport,
): MeasurementExpectedSlotInput[] {
  return slots.filter(slot => prepared.observationsBySlot.get(slot.id)?.sourceComplete === true)
}

/**
 * A citation rate over every slot executed, with the answers left out of its
 * basis counted under their reason: `citationNotMeasured` (no sources
 * returned) or `unchecked` (sources partly saved). With no answer left to
 * check, the rate is unavailable as `citation-not-measured` only when every
 * answer came from an engine without sources; any partial capture makes it
 * `evidence-incomplete`, since that answer could have been checked.
 */
function citationRateOverBasis(
  numerator: number,
  slots: readonly MeasurementExpectedSlotInput[],
  basisSize: number,
  isNotMeasured: (slot: MeasurementExpectedSlotInput) => boolean,
): MeasurementRate {
  const notMeasured = slots.filter(isNotMeasured).length
  const unchecked = slots.length - basisSize - notMeasured
  return rateOverCheckedAnswers(numerator, slots.length, { unchecked, citationNotMeasured: notMeasured })
    ?? unavailable(notMeasured === slots.length ? 'citation-not-measured' : 'evidence-incomplete')
}

function coverageRate(
  slots: readonly MeasurementExpectedSlotInput[],
  edges: readonly MeasurementUsageEdgeInput[],
  prepared: PreparedReport,
): MeasurementRate {
  const status = completeness(slots, prepared)
  if (slots.length === 0) return { numerator: null, denominator: null, rate: null, reason: 'no-population' }
  if (!status.complete) return { numerator: null, denominator: null, rate: null, reason: 'incomplete' }

  const basis = sourceCompleteSlots(slots, prepared)
  const edgeIds = new Set(edges.map(edge => edge.id))
  const assignedSlots = new Set(prepared.evidence
    .filter(row => edgeIds.has(row.usageEdgeId) && row.classification === 'assigned')
    .map(row => row.expectedSlotId))
  const numerator = basis.filter(slot => assignedSlots.has(slot.id)).length
  // Every slot executed (checked above), so the slots outside the basis are
  // exactly the saved answers whose capture was incomplete or whose engine
  // returns no sources.
  return citationRateOverBasis(numerator, slots, basis.length,
    slot => prepared.observationsBySlot.get(slot.id)?.citationMeasured === false)
}

function targetCoverageRate(
  targetIds: readonly string[],
  slots: readonly MeasurementExpectedSlotInput[],
  edges: readonly MeasurementUsageEdgeInput[],
  prepared: PreparedReport,
): MeasurementRate {
  const status = completeness(slots, prepared)
  const denominator = sortedUnique(targetIds).length
  if (denominator === 0 || slots.length === 0) return { numerator: null, denominator: null, rate: null, reason: 'no-population' }
  if (!status.complete) return { numerator: null, denominator: null, rate: null, reason: 'incomplete' }

  const basis = new Set(sourceCompleteSlots(slots, prepared).map(slot => slot.id))
  if (basis.size === 0) {
    const noSources = slots.every(slot => prepared.observationsBySlot.get(slot.id)?.citationMeasured === false)
    return unavailable(noSources ? 'citation-not-measured' : 'evidence-incomplete')
  }

  const edgeIds = new Set(edges.map(edge => edge.id))
  // A target cited only by a partially captured observation cannot count here: its
  // evidence sits outside the basis the rate is reported over.
  const citedTargets = new Set(prepared.evidence
    .filter(row => edgeIds.has(row.usageEdgeId) && row.classification === 'assigned' && basis.has(row.expectedSlotId))
    .flatMap(row => row.matchedTargetIds))
  const numerator = sortedUnique(targetIds).filter(id => citedTargets.has(id)).length
  return { numerator, denominator, rate: numerator / denominator }
}

function mentionRate(
  target: MeasurementTargetInput,
  slots: readonly MeasurementExpectedSlotInput[],
  prepared: PreparedReport,
): MeasurementRate {
  const numerator = slots.filter(slot => prepared.observationsBySlot.get(slot.id)?.mentionedTargetIds.has(target.id)).length
  if (target.aliases.every(alias => words(alias).length === 0)) {
    return { numerator: null, denominator: null, rate: null, reason: 'aliasless' }
  }
  if (slots.length === 0) return { numerator: null, denominator: null, rate: null, reason: 'no-population' }
  const status = completeness(slots, prepared)
  if (!status.complete || !status.answerComplete) {
    return { numerator: null, denominator: null, rate: null, reason: 'incomplete' }
  }
  const unattributed = slots.filter(slot => prepared.observationsBySlot.get(slot.id)?.unknownMentionTargetIds.has(target.id)).length
  return attributableMentionRate(numerator, slots.length, unattributed)
}

/**
 * A mention rate over the answers whose identity could be resolved.
 *
 * An answer that names the Property only ambiguously ("which Harbor Point do
 * you mean?") is neither a mention nor a measured absence, so it leaves BOTH
 * sides of the rate and is reported as `unattributed`. Refusing the whole
 * population instead let one hedged answer in a thousand blank the number.
 * The rate is still unavailable when no answer is left to measure.
 */
function attributableMentionRate(numerator: number, answered: number, unattributed: number): MeasurementRate {
  return rateOverChecked(numerator, answered, unattributed, 'unattributed') ?? unavailable('identity-ambiguous')
}

function providersFor(slots: readonly MeasurementExpectedSlotInput[]): string[] {
  return sortedUnique(slots.map(slot => slot.provider))
}

function buildSovForSlots(
  slots: readonly MeasurementExpectedSlotInput[],
  competitors: readonly MeasurementCompetitorInput[],
  projectBrandNames: readonly string[],
  projectDomain: string,
  prepared: PreparedReport,
): MeasurementSov {
  const sortedCompetitors = [...competitors].sort((left, right) => compareText(left.domain, right.domain))
  const rows = [
    { domain: projectDomain, own: true, aliases: projectBrandNames },
    ...sortedCompetitors.map(competitor => ({
      domain: competitor.domain,
      own: false,
      aliases: competitor.aliases,
    })),
  ]

  const calculate = (selected: readonly MeasurementExpectedSlotInput[]): MeasurementSovDomain[] => {
    const status = completeness(selected, prepared)
    let reason: MeasurementMetricReason | null = null
    if (selected.length === 0) reason = 'no-population'
    else if (!status.complete || !status.answerComplete) reason = 'incomplete'
    else if (projectBrandNames.every(alias => words(alias).length === 0)) reason = 'no-project-aliases'
    else if (sortedCompetitors.length === 0) reason = 'no-competitors'

    return rows.map(row => {
      if (reason !== null) return { domain: row.domain, own: row.own, presentIn: null, of: null, reason }
      if (row.aliases.every(alias => words(alias).length === 0)) {
        return { domain: row.domain, own: row.own, presentIn: null, of: null, reason: 'aliasless' }
      }
      const presentIn = selected.filter(slot => {
        const answer = prepared.observationsBySlot.get(slot.id)?.mentionText
        return answer !== null && answer !== undefined && containsAnyAlias(answer, row.aliases)
      }).length
      return { domain: row.domain, own: row.own, presentIn, of: selected.length }
    })
  }

  return {
    domains: calculate(slots),
    providers: providersFor(slots).map(provider => ({
      provider,
      domains: calculate(slots.filter(slot => slot.provider === provider)),
    })),
  }
}

function buildGroupReport(
  group: MeasurementGroupInput,
  input: MeasurementReportInput,
  prepared: PreparedReport,
): MeasurementGroupReport {
  const targetIds = new Set(group.targetIds)
  // Groups are reporting lenses only. Their population is the unique slot set
  // reached by member target edges; shared executions are counted once.
  const edges = input.usageEdges.filter((edge): edge is Extract<MeasurementUsageEdgeInput, { type: 'target' }> => (
    edge.type === 'target' && targetIds.has(edge.targetId)
  ))
  const slots = slotsForEdges(input.expectedSlots, edges)
  return {
    id: group.id,
    label: group.label,
    targetIds: sortedUnique(group.targetIds),
    completeness: completeness(slots, prepared),
    answerCoverage: coverageRate(slots, edges, prepared),
    targetCoverage: targetCoverageRate(group.targetIds, slots, edges, prepared),
    sov: buildSovForSlots(slots, group.competitors, input.projectBrandNames, input.projectDomain, prepared),
    providers: providersFor(slots).map(provider => {
      const providerSlots = slots.filter(slot => slot.provider === provider)
      return {
        provider,
        completeness: completeness(providerSlots, prepared),
        answerCoverage: coverageRate(providerSlots, edges, prepared),
      }
    }),
  }
}

function buildTargetReport(
  target: MeasurementTargetInput,
  input: MeasurementReportInput,
  prepared: PreparedReport,
): MeasurementTargetReport {
  const edges = input.usageEdges.filter((edge): edge is Extract<MeasurementUsageEdgeInput, { type: 'target' }> => (
    edge.type === 'target' && edge.targetId === target.id
  ))
  const slots = slotsForEdges(input.expectedSlots, edges)
  return {
    id: target.id,
    label: target.label,
    completeness: completeness(slots, prepared),
    citationCoverage: coverageRate(slots, edges, prepared),
    mentionCoverage: mentionRate(target, slots, prepared),
    providers: providersFor(slots).map(provider => {
      const providerSlots = slots.filter(slot => slot.provider === provider)
      return {
        provider,
        completeness: completeness(providerSlots, prepared),
        citationCoverage: coverageRate(providerSlots, edges, prepared),
        mentionCoverage: mentionRate(target, providerSlots, prepared),
      }
    }),
  }
}

function unavailable(reason: MeasurementMetricReason): MeasurementRate {
  return { numerator: null, denominator: null, rate: null, reason }
}

type MeasurementTargetUsageEdge = Extract<MeasurementUsageEdgeInput, { type: 'target' }>

/**
 * Every per-Property calculation shares this projection of a prepared run.
 * In particular, attribution evidence is read once here rather than once for
 * every Target in the scoped Property list.
 */
interface MeasurementOverviewIndexes {
  targetsById: ReadonlyMap<string, readonly MeasurementTargetInput[]>
  targetEdgesByTargetId: ReadonlyMap<string, readonly MeasurementTargetUsageEdge[]>
  slotsByExecutionId: ReadonlyMap<string, readonly MeasurementExpectedSlotInput[]>
  /** Slots with a saved observation, answer text or not. */
  observedSlotIds: ReadonlySet<string>
  answeredSlotIds: ReadonlySet<string>
  sourceCompleteSlotIds: ReadonlySet<string>
  /** Slots whose saved answer came from an engine that returns no sources. */
  citationNotMeasuredSlotIds: ReadonlySet<string>
  mentionedSlotIdsByTargetId: ReadonlyMap<string, ReadonlySet<string>>
  unknownMentionSlotIdsByTargetId: ReadonlyMap<string, ReadonlySet<string>>
  assignedSlotIdsByEdgeId: ReadonlyMap<string, ReadonlySet<string>>
  ambiguousEvidenceKeysByTargetId: ReadonlyMap<string, ReadonlySet<string>>
}

function addToSet(map: Map<string, Set<string>>, key: string, value: string): void {
  const values = map.get(key) ?? new Set<string>()
  values.add(value)
  map.set(key, values)
}

function buildMeasurementOverviewIndexes(
  input: MeasurementOverviewInput,
  prepared: PreparedReport,
  onEvidenceIndexed: MeasurementOverviewBuildOptions['onEvidenceIndexed'],
): MeasurementOverviewIndexes {
  const targetsById = new Map<string, MeasurementTargetInput[]>()
  for (const target of input.targets) {
    const targets = targetsById.get(target.id) ?? []
    targets.push(target)
    targetsById.set(target.id, targets)
  }
  const targetEdgesByTargetId = new Map<string, MeasurementTargetUsageEdge[]>()
  const targetIdByEdgeId = new Map<string, string>()
  for (const edge of input.usageEdges) {
    if (edge.type !== 'target') continue
    const edges = targetEdgesByTargetId.get(edge.targetId) ?? []
    edges.push(edge)
    targetEdgesByTargetId.set(edge.targetId, edges)
    targetIdByEdgeId.set(edge.id, edge.targetId)
  }

  const slotsByExecutionId = new Map<string, MeasurementExpectedSlotInput[]>()
  for (const slot of input.expectedSlots) {
    const slots = slotsByExecutionId.get(slot.executionId) ?? []
    slots.push(slot)
    slotsByExecutionId.set(slot.executionId, slots)
  }

  const observedSlotIds = new Set<string>()
  const answeredSlotIds = new Set<string>()
  const sourceCompleteSlotIds = new Set<string>()
  const citationNotMeasuredSlotIds = new Set<string>()
  const mentionedSlotIdsByTargetId = new Map<string, Set<string>>()
  const unknownMentionSlotIdsByTargetId = new Map<string, Set<string>>()
  for (const [slotId, observation] of prepared.observationsBySlot) {
    observedSlotIds.add(slotId)
    if (observation.sourceComplete) sourceCompleteSlotIds.add(slotId)
    if (!observation.citationMeasured) citationNotMeasuredSlotIds.add(slotId)
    if (observation.input.answerText === null) continue
    answeredSlotIds.add(slotId)
    for (const targetId of observation.mentionedTargetIds) {
      addToSet(mentionedSlotIdsByTargetId, targetId, slotId)
    }
    for (const targetId of observation.unknownMentionTargetIds) {
      addToSet(unknownMentionSlotIdsByTargetId, targetId, slotId)
    }
  }

  const assignedSlotIdsByEdgeId = new Map<string, Set<string>>()
  const ambiguousEvidenceKeysByTargetId = new Map<string, Set<string>>()
  let evidenceRowsIndexed = 0
  for (const row of prepared.evidence) {
    evidenceRowsIndexed++
    if (row.classification === 'assigned') {
      addToSet(assignedSlotIdsByEdgeId, row.usageEdgeId, row.expectedSlotId)
      continue
    }
    if (row.classification !== 'ambiguous') continue

    // An ambiguity belongs to the Property whose own usage edge produced this
    // row. A sibling's edge gets its own row and its own indexed flag.
    const targetId = targetIdByEdgeId.get(row.usageEdgeId)
    if (targetId !== undefined && row.matchedTargetIds.includes(targetId)) {
      addToSet(ambiguousEvidenceKeysByTargetId, targetId, `${row.expectedSlotId}\u0000${row.sourceUrl}`)
    }
  }
  onEvidenceIndexed?.(evidenceRowsIndexed)

  return {
    targetsById,
    targetEdgesByTargetId,
    slotsByExecutionId,
    observedSlotIds,
    answeredSlotIds,
    sourceCompleteSlotIds,
    citationNotMeasuredSlotIds,
    mentionedSlotIdsByTargetId,
    unknownMentionSlotIdsByTargetId,
    assignedSlotIdsByEdgeId,
    ambiguousEvidenceKeysByTargetId,
  }
}

function indexedScopeEdges(
  indexes: MeasurementOverviewIndexes,
  targetIds: ReadonlySet<string>,
): MeasurementTargetUsageEdge[] {
  const edges: MeasurementTargetUsageEdge[] = []
  for (const targetId of targetIds) edges.push(...(indexes.targetEdgesByTargetId.get(targetId) ?? []))
  return edges
}

function indexedSlotsForEdges(
  edges: readonly MeasurementUsageEdgeInput[],
  indexes: MeasurementOverviewIndexes,
): MeasurementExpectedSlotInput[] {
  const slots = new Map<string, MeasurementExpectedSlotInput>()
  for (const edge of edges) {
    for (const slot of indexes.slotsByExecutionId.get(edge.executionId) ?? []) slots.set(slot.id, slot)
  }
  return [...slots.values()].sort((left, right) => compareText(left.id, right.id))
}

/**
 * Slots whose answer text actually landed. Every answer-dependent overview rate
 * is taken over these rather than over the whole expected population: a run that
 * answered half its slots has measured half, not zero.
 */
function indexedAnsweredSlots(
  slots: readonly MeasurementExpectedSlotInput[],
  indexes: MeasurementOverviewIndexes,
): MeasurementExpectedSlotInput[] {
  return slots.filter(slot => indexes.answeredSlotIds.has(slot.id))
}

/**
 * Mention is unreadable, not absent, in three cases: a baseline edge names no
 * Property for a mention to be about; an observation with no answer text was
 * never searched; and a Property whose aliases tokenize to nothing can never
 * match, which the rate path already reports as `aliasless`. Returning false
 * for any of them states a measured negative the run does not support.
 */
function mentionedForEdge(
  observation: PreparedObservation,
  edge: MeasurementUsageEdgeInput,
  mentionableIds: ReadonlySet<string>,
): boolean | null {
  if (edge.type !== 'target') return null
  if (observation.input.answerText === null) return null
  if (!mentionableIds.has(edge.targetId)) return null
  if (observation.unknownMentionTargetIds.has(edge.targetId)) return null
  return observation.mentionedTargetIds.has(edge.targetId)
}

function mentionableTargets(
  input: MeasurementOverviewInput,
  targetIds: ReadonlySet<string>,
): MeasurementTargetInput[] {
  return input.targets.filter(target => (
    targetIds.has(target.id) && target.aliases.some(alias => words(alias).length > 0)
  ))
}

function scopeMentionRate(
  input: MeasurementOverviewInput,
  targetIds: ReadonlySet<string>,
  slots: readonly MeasurementExpectedSlotInput[],
  answered: readonly MeasurementExpectedSlotInput[],
  prepared: PreparedReport,
  edges: readonly MeasurementTargetUsageEdge[],
): MeasurementRate {
  const mentionable = mentionableTargets(input, targetIds)
  if (mentionable.length === 0) return unavailable('aliasless')
  if (slots.length === 0) return unavailable('no-population')
  if (answered.length !== slots.length) return unavailable('evidence-incomplete')

  const mentionableIds = new Set(mentionable.map(target => target.id))
  const idsByExecution = new Map<string, Set<string>>()
  for (const edge of edges) if (mentionableIds.has(edge.targetId)) addToSet(idsByExecution, edge.executionId, edge.targetId)
  let numerator = 0
  let unattributed = 0
  for (const slot of answered) {
    const observation = prepared.observationsBySlot.get(slot.id)!
    const ids = [...(idsByExecution.get(slot.executionId) ?? [])]
    if (ids.length === 0) return unavailable('aliasless')
    // One verified assigned Property makes the answer a mention. With none
    // verified, an uncertain one makes the answer unattributable, not negative.
    if (ids.some(id => observation.mentionedTargetIds.has(id))) numerator++
    else if (ids.some(id => observation.unknownMentionTargetIds.has(id))) unattributed++
  }
  return attributableMentionRate(numerator, answered.length, unattributed)
}

/**
 * Citation coverage over the slots whose source capture is complete.
 *
 * A slot with no saved observation withholds the rate: a missing answer is not
 * measured. A saved answer whose capture is incomplete leaves BOTH sides and is
 * counted in `unchecked`, even when the links it did capture name the Property,
 * so a few such answers in thousands cannot blank the number. A saved answer
 * whose engine returns no sources leaves both sides too, counted in
 * `citationNotMeasured`. With no checked answer left the rate is unavailable as
 * `citation-not-measured` when every answer had no sources, otherwise
 * `evidence-incomplete`.
 */
function indexedScopeCitationRate(
  slots: readonly MeasurementExpectedSlotInput[],
  edges: readonly MeasurementUsageEdgeInput[],
  indexes: MeasurementOverviewIndexes,
): MeasurementRate {
  if (slots.length === 0) return unavailable('no-population')
  if (slots.some(slot => !indexes.observedSlotIds.has(slot.id))) return unavailable('evidence-incomplete')
  const basis = slots.filter(slot => indexes.sourceCompleteSlotIds.has(slot.id))

  const assignedSlots = new Set<string>()
  for (const edge of edges) {
    for (const slotId of indexes.assignedSlotIdsByEdgeId.get(edge.id) ?? []) assignedSlots.add(slotId)
  }
  const numerator = basis.filter(slot => assignedSlots.has(slot.id)).length
  return citationRateOverBasis(numerator, slots, basis.length, slot => indexes.citationNotMeasuredSlotIds.has(slot.id))
}

function targetMentionRate(
  targets: readonly MeasurementTargetInput[] | undefined,
  slots: readonly MeasurementExpectedSlotInput[],
  answered: readonly MeasurementExpectedSlotInput[],
  indexes: MeasurementOverviewIndexes,
): MeasurementRate {
  const mentionable = targets?.filter(target => target.aliases.some(alias => words(alias).length > 0)) ?? []
  if (mentionable.length === 0) return unavailable('aliasless')
  if (slots.length === 0) return unavailable('no-population')
  if (answered.length !== slots.length) return unavailable('evidence-incomplete')

  const mentioned = indexes.mentionedSlotIdsByTargetId.get(mentionable[0]!.id) ?? new Set<string>()
  const unknown = indexes.unknownMentionSlotIdsByTargetId.get(mentionable[0]!.id)
  const unattributed = unknown ? answered.filter(slot => unknown.has(slot.id)).length : 0
  const numerator = answered.filter(slot => mentioned.has(slot.id)).length
  return attributableMentionRate(numerator, answered.length, unattributed)
}

function presenceIn(
  slots: readonly MeasurementExpectedSlotInput[],
  aliases: readonly string[],
  prepared: PreparedReport,
): number {
  return slots.filter(slot => {
    const answer = prepared.observationsBySlot.get(slot.id)?.mentionText
    return answer !== null && answer !== undefined && containsAnyAlias(answer, aliases)
  }).length
}

/**
 * Independent identity presence, never a share of anything. Nobody else's
 * appearance moves this number, which is exactly what separates it from the
 * shared-denominator named share below.
 */
function scopeBrandPresence(
  input: MeasurementOverviewInput,
  slots: readonly MeasurementExpectedSlotInput[],
  answered: readonly MeasurementExpectedSlotInput[],
  prepared: PreparedReport,
): MeasurementRate {
  if (slots.length === 0) return unavailable('no-population')
  if (input.projectBrandNames.every(alias => words(alias).length === 0)) return unavailable('no-project-aliases')
  if (answered.length === 0) return unavailable('evidence-incomplete')

  const numerator = presenceIn(answered, input.projectBrandNames, prepared)
  return { numerator, denominator: answered.length, rate: numerator / answered.length }
}

function scopePropertiesMentioned(
  input: MeasurementOverviewInput,
  targetIds: ReadonlySet<string>,
  slots: readonly MeasurementExpectedSlotInput[],
  answered: readonly MeasurementExpectedSlotInput[],
  indexes: MeasurementOverviewIndexes,
): MeasurementRate {
  const mentionable = mentionableTargets(input, targetIds)
  if (mentionable.length === 0) return unavailable('aliasless')
  if (slots.length === 0) return unavailable('no-population')
  if (answered.length === 0) return unavailable('evidence-incomplete')

  let numerator = 0
  for (const target of mentionable) {
    const own = indexedSlotsForEdges(indexes.targetEdgesByTargetId.get(target.id) ?? [], indexes)
    const mentioned = indexes.mentionedSlotIdsByTargetId.get(target.id)
    if (mentioned && own.some(slot => mentioned.has(slot.id))) { numerator++; continue }
    const unknown = indexes.unknownMentionSlotIdsByTargetId.get(target.id)
    if (unknown && own.some(slot => unknown.has(slot.id))) return unavailable('identity-ambiguous')
    // A verified occurrence establishes reach. Without one, every assigned
    // answer must be known before the Property can be called unmentioned.
    if (own.length === 0 || own.some(slot => !indexes.answeredSlotIds.has(slot.id))) return unavailable('evidence-incomplete')
  }
  return { numerator, denominator: mentionable.length, rate: numerator / mentionable.length }
}

function scopeNamedShareOfVoice(
  identities: readonly MeasurementNamedIdentityInput[],
  answered: readonly MeasurementExpectedSlotInput[],
  prepared: PreparedReport,
): MeasurementNamedShareOfVoice | null {
  if (identities.length === 0 || answered.length === 0) return null

  const credited = identities.map(identity => ({
    key: identity.key,
    credits: presenceIn(answered, identity.aliases, prepared),
  }))
  // One answer may name several identities, so this sums credits rather than
  // slots. A denominator of zero is no share at all, not a row of zeroes.
  const denominator = credited.reduce((total, row) => total + row.credits, 0)
  if (denominator === 0) return null
  return {
    denominator,
    entries: credited.map(row => ({ ...row, share: row.credits / denominator })),
  }
}

/**
 * Scoped aggregate over one run's evidence.
 *
 * The caller narrows `expectedSlots` and `usageEdges` before calling — that is
 * how the provider, location and question-class filters are applied — so the
 * kernel only has to reach the unique slots the selected Properties share. Two
 * Properties reusing one execution contribute one slot, never two.
 */
export function createMeasurementOverviewEvaluator(
  input: MeasurementOverviewInput,
  options: MeasurementOverviewBuildOptions = {},
): MeasurementOverviewEvaluator {
  const prepared = prepareReport(input, options)
  const indexes = buildMeasurementOverviewIndexes(input, prepared, options.onEvidenceIndexed)
  return {
    evaluate(scopeTargetIds, namedIdentities = input.namedIdentities) {
      const targetIds = new Set(scopeTargetIds)
      const edges = indexedScopeEdges(indexes, targetIds)
      const slots = indexedSlotsForEdges(edges, indexes)
      const answered = indexedAnsweredSlots(slots, indexes)

      const properties = sortedUnique([...targetIds]).map(targetId => {
        const ownEdges = indexes.targetEdgesByTargetId.get(targetId) ?? []
        const ownSlots = indexedSlotsForEdges(ownEdges, indexes)
        const ownAnswered = indexedAnsweredSlots(ownSlots, indexes)
        const ownTargets = indexes.targetsById.get(targetId)
        return {
          targetId,
          mentionCoverage: targetMentionRate(ownTargets, ownSlots, ownAnswered, indexes),
          citationCoverage: indexedScopeCitationRate(ownSlots, ownEdges, indexes),
          // Each engine is measured over the slots it owns, using exactly the
          // functions the Property total uses. A per-engine reading is therefore
          // withheld for the same reasons the total is, never rounded down to zero.
          providers: providersFor(ownSlots).map(provider => {
            const providerSlots = ownSlots.filter(slot => slot.provider === provider)
            return {
              provider,
              mentionCoverage: targetMentionRate(
                ownTargets,
                providerSlots,
                indexedAnsweredSlots(providerSlots, indexes),
                indexes,
              ),
              citationCoverage: indexedScopeCitationRate(providerSlots, ownEdges, indexes),
            }
          }),
          flags: indexes.ambiguousEvidenceKeysByTargetId.get(targetId)?.size ?? 0,
        }
      })

      return {
        eligibleSlots: slots.length,
        answeredSlots: answered.length,
        includesHistoricalData: prepared.diagnostics.bridgedObservationIds.length > 0
          || prepared.diagnostics.historicalObservationIds.length > 0,
        propertiesMentioned: scopePropertiesMentioned(input, targetIds, slots, answered, indexes),
        mentionCoverage: scopeMentionRate(input, targetIds, slots, answered, prepared, edges),
        citationCoverage: indexedScopeCitationRate(slots, edges, indexes),
        brandPresence: scopeBrandPresence(input, slots, answered, prepared),
        namedShareOfVoice: scopeNamedShareOfVoice(namedIdentities ?? [], answered, prepared),
        properties,
        flags: properties.reduce((total, row) => total + row.flags, 0),
      }
    },
  }
}

export function buildMeasurementOverview(
  input: MeasurementOverviewInput,
  options: MeasurementOverviewBuildOptions = {},
): MeasurementOverview {
  return createMeasurementOverviewEvaluator(input, options).evaluate(input.scopeTargetIds, input.namedIdentities)
}

export interface MeasurementEvidenceResult {
  /** One row per (answer, usage edge), including the answers that cited nobody. */
  answers: MeasurementAnswerEvidence[]
  evidence: MeasurementAttributionEvidence[]
  diagnostics: MeasurementReport['diagnostics']
}

/**
 * Attribution evidence without the group and Target roll-ups.
 *
 * A caller that only needs the rows for one Property would otherwise build
 * every group report and every Target report to reach them. The rows are
 * identical to `buildMeasurementReport(input).evidence` — same preparation,
 * same deterministic order — so the two reads can never disagree.
 */
export function buildMeasurementEvidence(
  input: MeasurementReportInput,
  options: MeasurementPreparationBuildOptions = {},
): MeasurementEvidenceResult {
  const prepared = prepareReport(input, options)
  return { answers: prepared.answers, evidence: prepared.evidence, diagnostics: prepared.diagnostics }
}

export function buildMeasurementReport(
  input: MeasurementReportInput,
  options: MeasurementPreparationBuildOptions = {},
): MeasurementReport {
  const prepared = prepareReport(input, options)
  return {
    revision: input.revision,
    groups: [...input.groups]
      .sort((left, right) => compareText(left.id, right.id))
      .map(group => buildGroupReport(group, input, prepared)),
    targets: [...input.targets]
      .sort((left, right) => compareText(left.id, right.id))
      .map(target => buildTargetReport(target, input, prepared)),
    evidence: prepared.evidence,
    diagnostics: prepared.diagnostics,
  }
}
