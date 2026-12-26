/**
 * One stored-evidence visibility report endpoint.
 *
 * The route only reconstructs frozen inputs and reads persisted snapshots. It
 * has no provider dependency and deliberately does not share browser drawer
 * state: `runId` is a request parameter for this response only.
 */

import { competitorCitationDomains, competitorLinkColumns } from './competitor-citations.js'
import { createHash } from 'node:crypto'
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  MEASUREMENT_PLAN_V2_SCHEMA_VERSION,
  RunKinds,
  RunStatuses,
  answerProseForMentions,
  CitationStates,
  compileBrandAliases,
  competitorBrandAliases,
  countsAsMention,
  effectiveBrandNames,
  frozenSimpleQueryResolver,
  integerInput,
  isCitationStateMeasured,
  matcherMatchesText,
  measurementV2UsageEdgeKey,
  normalizeMeasurementHost,
  onePerDay,
  parseStoredMeasurementPlanAnyVersion,
  prepareBrandMatchText,
  readCitationState,
  validationError,
  visibilityReportQuerySchema,
  visibilityReportResponseSchema,
  type MeasurementPlanV2,
  type ProjectOverviewMentionCoverageDto,
  type SimpleMeasurementDefinition,
  type VisibilityReportPopulationClass,
  type VisibilityReportQuery,
  type VisibilityReportResponse,
  normalizeIdentityText as normalizedText,
} from '@canonry/canonry-contracts'
import {
  measurementPlanVersions,
  projects,
  querySnapshots,
  readerFile,
  runs,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { isScopedRun, notProbeRun, notScopedRun, resolveProject } from './helpers.js'
import { activeMeasurementPlan } from './measurement-overview.js'
import { incompleteMeasurementRuns } from './measurement-run-completeness.js'
import {
  buildMeasurementPlanV2Manifest,
  buildMeasurementPlanV2ReportInput,
  measurementRunExpectedSlots,
} from './measurement-report-adapter.js'
import { frozenSimpleDefinitions } from './simple-measurement-definitions.js'
import { buildMeasurementObservationSignals } from './measurement-report.js'
import { planScopeOptions, simpleScopeOptions } from './measurement-scope-options.js'
import { VisibilityReportQueue } from './visibility-report-queue.js'
import {
  buildVisibilityReport,
  locationMatches,
  VisibilityReportCursorError,
  VisibilityReportScopeError,
  type VisibilityReportDefinitionInput,
  type VisibilityReportObservationInput,
  type VisibilityReportPreviousRunInput,
  type VisibilityReportReaderInput,
  type VisibilityReportRunInput,
} from './visibility-report-reader.js'

/** Provider-supplied alternative names are observations, never identities. */
function observedCompetitorNames(values: readonly string[] | null | undefined): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  for (const value of values ?? []) {
    const name = value.trim()
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    names.push(name)
  }
  return names
}

function parseQuery(raw: Record<string, unknown>): VisibilityReportQuery {
  const candidate = {
    ...raw,
    ...(raw.revision === undefined ? {} : { revision: integerInput(raw.revision) }),
    ...(raw.limit === undefined ? {} : { limit: integerInput(raw.limit) }),
  }
  const parsed = visibilityReportQuerySchema.safeParse(candidate)
  if (!parsed.success) {
    throw validationError('Invalid visibility report query', { issues: parsed.error.issues })
  }
  return parsed.data
}

function modelFingerprint(run: typeof runs.$inferSelect): string | null {
  if (run.measurementExecutionIdentity?.checksum) return run.measurementExecutionIdentity.checksum
  return null
}

/** Trend detail is bounded; query and answer collections carry their own cursors. */
const VISIBILITY_REPORT_MAX_RUNS = 100

/** The report deliberately never reads raw provider payloads. */
type VisibilitySnapshot = Pick<typeof querySnapshots.$inferSelect,
  | 'id'
  | 'runId'
  | 'queryId'
  | 'queryText'
  | 'provider'
  | 'model'
  | 'servedModel'
  | 'citationState'
  | 'answerMentioned'
  | 'mentionIdentity'
  | 'wrongSubjectTargetKeys'
  | 'answerText'
  | 'recommendedCompetitors'
  | 'citedDomains'
  | 'citedUrls'
  | 'captureStatus'
  | 'retrievalStatus'
  | 'location'
  | 'measurementExecutionId'
  | 'requestedContext'
  | 'supportedContext'
  | 'createdAt'
> & { competitorCitedDomains: string[] }

function loadVisibilitySnapshots(db: DatabaseClient, runIds: readonly string[], includeEvidence: boolean): Map<string, VisibilitySnapshot[]> {
  const byRun = new Map<string, VisibilitySnapshot[]>()
  if (runIds.length === 0) return byRun
  const rows = db.select({
    id: querySnapshots.id,
    runId: querySnapshots.runId,
    queryId: querySnapshots.queryId,
    queryText: querySnapshots.queryText,
    provider: querySnapshots.provider,
    model: querySnapshots.model,
    servedModel: querySnapshots.servedModel,
    citationState: querySnapshots.citationState,
    answerMentioned: querySnapshots.answerMentioned,
    mentionIdentity: querySnapshots.mentionIdentity,
    wrongSubjectTargetKeys: querySnapshots.wrongSubjectTargetKeys,
    answerText: querySnapshots.answerText,
    recommendedCompetitors: querySnapshots.recommendedCompetitors,
    citedDomains: querySnapshots.citedDomains,
    citationPrefixes: competitorLinkColumns.citationPrefixes,
    citationGrounding: includeEvidence ? competitorLinkColumns.citationGrounding : sql<null>`null`,
    citedUrls: querySnapshots.citedUrls,
    captureStatus: querySnapshots.captureStatus,
    retrievalStatus: querySnapshots.retrievalStatus,
    location: querySnapshots.location,
    measurementExecutionId: querySnapshots.measurementExecutionId,
    requestedContext: querySnapshots.requestedContext,
    supportedContext: querySnapshots.supportedContext,
    createdAt: querySnapshots.createdAt,
  }).from(querySnapshots)
    .innerJoin(runs, eq(querySnapshots.runId, runs.id))
    .innerJoin(projects, eq(runs.projectId, projects.id))
    .where(inArray(querySnapshots.runId, [...runIds])).all()
  for (const row of rows) {
    const snapshots = byRun.get(row.runId) ?? []
    const { citationPrefixes: _prefixes, citationGrounding: _grounding, ...snapshot } = row
    snapshots.push({ ...snapshot, competitorCitedDomains: includeEvidence ? competitorCitationDomains(row) : [] })
    byRun.set(row.runId, snapshots)
  }
  return byRun
}

/** Adapter compatibility seam: every field it reads is selected above; raw fallback is disabled. */
function adapterSnapshots(snapshots: readonly VisibilitySnapshot[]): readonly (typeof querySnapshots.$inferSelect)[] {
  return snapshots.map(snapshot => ({ ...snapshot, rawResponse: null }) as unknown as typeof querySnapshots.$inferSelect)
}

/**
 * By brand's matcher per competitor domain: the identity the run froze (its
 * label and aliases) through share of voice's builder, `competitorBrandAliases`,
 * so both tables apply the same rule (the label at the alias floor, the written
 * host). By brand keeps each run's frozen names, so after a names change an
 * older run can still differ from share of voice.
 */
function frozenCompetitorMatchers(
  competitors: readonly { domain: string; label: string; aliases: readonly string[] }[],
): Map<string, ReturnType<typeof compileBrandAliases>> {
  const aliases = new Map<string, string[]>()
  for (const competitor of competitors) {
    const values = aliases.get(competitor.domain) ?? []
    values.push(competitor.label, ...competitor.aliases)
    aliases.set(competitor.domain, values)
  }
  return new Map([...aliases].map(([domain, values]) => [
    domain,
    compileBrandAliases(competitorBrandAliases({ domain, aliases: values })),
  ]))
}

function exactCompetitorMatchers(plan: MeasurementPlanV2): Map<string, ReturnType<typeof compileBrandAliases>> {
  return frozenCompetitorMatchers(plan.groups.flatMap(group => group.competitors))
}

/** A stored answer's prose, prepared once for every brand matcher that reads it. */
function preparedAnswerProse(answerText: string | null) {
  return prepareBrandMatchText(answerProseForMentions(answerText))
}

function competitorSignals(
  snapshot: Pick<VisibilitySnapshot, 'answerText' | 'competitorCitedDomains'>,
  matchers: ReadonlyMap<string, ReturnType<typeof compileBrandAliases>>,
  preparedAnswerText = preparedAnswerProse(snapshot.answerText),
): { mentioned: string[]; cited: string[] } {
  const mentioned = preparedAnswerText === null
    ? []
    : [...matchers].filter(([, matcher]) => matcherMatchesText(matcher, preparedAnswerText)).map(([domain]) => domain)
  const citedDomains = new Set(snapshot.competitorCitedDomains.map(value => {
    try {
      return normalizeMeasurementHost(value)
    } catch {
      return normalizedText(value)
    }
  }))
  const cited = [...matchers.keys()].filter(domain => citedDomains.has(normalizeMeasurementHost(domain)))
  return { mentioned, cited }
}

function activeV2Definition(plan: MeasurementPlanV2, revision: number): VisibilityReportDefinitionInput {
  return v2Definition(plan, revision, buildMeasurementPlanV2Manifest(plan), null)
}

function v2Definition(
  plan: MeasurementPlanV2,
  revision: number,
  manifest: ReturnType<typeof buildMeasurementPlanV2Manifest>,
  run: typeof runs.$inferSelect | null,
): VisibilityReportDefinitionInput {
  const nodes = new Map(plan.executionNodes.map(node => [node.stableKey, node]))
  const classes = new Map<string, VisibilityReportPopulationClass>(plan.assignments.map(assignment => [
    // Authoring currently forbids duplicate target/query assignments, but a
    // frozen edge also owns its execution context. Keep the lookup at that
    // exact granularity so a malformed or future context-specific plan cannot
    // borrow a class from a sibling execution.
    `${assignment.executionNodeKey}\u0000${assignment.targetKey}\u0000${assignment.queryId}`,
    assignment.queryClass,
  ]))
  const groupsForTarget = new Map<string, string[]>()
  const competitorsForTarget = new Map<string, string[]>()
  for (const group of plan.groups) {
    for (const targetKey of group.targetKeys) {
      const groups = groupsForTarget.get(targetKey) ?? []
      groups.push(group.stableKey)
      groupsForTarget.set(targetKey, groups)
      const competitors = competitorsForTarget.get(targetKey) ?? []
      competitors.push(...group.competitors.map(competitor => competitor.domain))
      competitorsForTarget.set(targetKey, competitors)
    }
  }
  const marketsForEdge = new Map<string, string[]>()
  for (const market of plan.reportingScopes ?? []) {
    for (const edge of market.usageEdges) {
      const key = measurementV2UsageEdgeKey(edge)
      const markets = marketsForEdge.get(key) ?? []
      markets.push(market.stableKey)
      marketsForEdge.set(key, markets)
    }
  }
  const manifestExecutions = new Set(manifest.expectedSlots.map(slot => slot.executionId))
  const scopedTargets = run?.measurementScope?.resolvedTargets.length
    ? new Set(run.measurementScope.resolvedTargets)
    : null
  const edges = plan.usageEdges
    .filter(edge => manifestExecutions.has(edge.executionNodeKey))
    .filter(edge => scopedTargets === null || scopedTargets.has(edge.targetKey))
    .map(edge => {
      const queryClass: VisibilityReportPopulationClass = classes.get(
        `${edge.executionNodeKey}\u0000${edge.targetKey}\u0000${edge.queryId}`,
      ) ?? 'unknown'
      return {
      id: `target:${edge.targetKey}:${edge.queryId}:${edge.executionNodeKey}`,
      executionId: edge.executionNodeKey,
      targetKey: edge.targetKey,
      queryId: edge.queryId,
      // A frozen v2 assignment should have a class. Treat an unexpected hole
      // as explicit unknown rather than inventing non-brand.
      queryClass,
      groupKeys: [...new Set(groupsForTarget.get(edge.targetKey) ?? [])],
      marketKeys: [...new Set(marketsForEdge.get(measurementV2UsageEdgeKey(edge)) ?? [])],
      competitorDomains: [...new Set(competitorsForTarget.get(edge.targetKey) ?? [])],
      }
    })
  const slots = manifest.expectedSlots.map(slot => {
    const node = nodes.get(slot.executionId)
    if (!node) throw new Error(`Measurement manifest references unknown execution ${slot.executionId}`)
    return {
      id: `slot:${slot.executionId}:${slot.provider}`,
      executionId: slot.executionId,
      queryKey: `${node.queryId}:${node.stableKey}`,
      queryId: node.queryId,
      query: node.queryText,
      provider: slot.provider,
      location: slot.context?.label ?? null,
    }
  })
  return {
    revision,
    provenance: { kind: 'frozen-advanced', definitionRevision: revision },
    scopeOptions: planScopeOptions(plan, { marketLinks: true }),
    targets: plan.targets.map(target => ({
      id: target.stableKey,
      label: target.label,
      mentionEligible: !target.mentionNotApplicable,
      ...(target.nameUnconfirmed === undefined ? {} : { nameUnconfirmed: target.nameUnconfirmed }),
    })),
    groups: plan.groups.map(group => ({ id: group.stableKey, label: group.label, targetKeys: group.targetKeys })),
    competitorAvailability: { state: 'available' },
    slots,
    edges,
  }
}

function v2Observations(
  plan: MeasurementPlanV2,
  revision: number,
  run: typeof runs.$inferSelect,
  snapshots: readonly VisibilitySnapshot[],
  includeEvidence = true,
) {
  const manifest = measurementRunExpectedSlots(run, plan)
  const materialized = buildMeasurementPlanV2ReportInput(revision, plan, manifest, adapterSnapshots(snapshots))
  const signalsByObservation = new Map(buildMeasurementObservationSignals(materialized.input)
    .map(signal => [signal.observationId, signal]))
  const rawById = new Map(snapshots.map(snapshot => [snapshot.id, snapshot]))
  const competitors = exactCompetitorMatchers(plan)
  const output: VisibilityReportObservationInput[] = []
  for (const observation of materialized.input.observations) {
    const raw = rawById.get(observation.id)
    if (!raw || observation.executionId === null) continue
    const attribution = signalsByObservation.get(observation.id)
    const signals = includeEvidence ? competitorSignals(raw, competitors) : { mentioned: [], cited: [] }
    output.push({
      slotId: `slot:${observation.executionId}:${observation.provider}`,
      answerId: raw.id,
      model: raw.servedModel?.trim() || null,
      answerText: includeEvidence ? raw.answerText : null,
      // `answerMentioned` is the legacy project-level boolean. It cannot say
      // WHICH Property an answer named, so a portfolio may use it neither as
      // a positive nor as a measured negative when the answer body is absent.
      mentionComplete: raw.answerText !== null,
      mentionedTargetKeys: attribution?.mentionedTargetIds ?? [],
      unknownMentionTargetKeys: attribution?.unknownMentionTargetIds ?? [],
      citedTargetKeys: attribution?.citedTargetIds ?? [],
      citationComplete: attribution?.sourceComplete ?? false,
      // The kernel's flag: an engine that returns no sources is never "partly saved".
      citationMeasured: attribution?.citationMeasured ?? true,
      retrievalStatus: raw.retrievalStatus ?? null,
      competitorMentionDomains: signals.mentioned,
      competitorCitationDomains: signals.cited,
      observedCompetitorNames: includeEvidence ? observedCompetitorNames(raw.recommendedCompetitors) : [],
      sources: includeEvidence ? attribution?.sourceUrls ?? [] : [],
      createdAt: raw.createdAt,
    })
  }
  return { manifest, observations: output }
}

function advancedRun(
  run: typeof runs.$inferSelect,
  version: typeof measurementPlanVersions.$inferSelect,
  plan: MeasurementPlanV2,
  snapshots: readonly VisibilitySnapshot[],
  comparableDefinitionIds: readonly string[],
  includeEvidence = true,
): VisibilityReportRunInput {
  const populated = v2Observations(plan, version.revision, run, snapshots, includeEvidence)
  return {
    id: run.id,
    createdAt: run.createdAt,
    completedAt: run.finishedAt,
    state: run.status === RunStatuses.partial ? 'partial' : 'measured',
    probe: false,
    scoped: isScopedRun(run),
    definition: v2Definition(plan, version.revision, populated.manifest, run),
    definitionId: version.id,
    comparableDefinitionIds,
    modelFingerprint: modelFingerprint(run),
    observations: populated.observations,
  }
}

function simpleScope(label: string, mentionEligible: boolean) {
  return {
    revision: null,
    provenance: { kind: 'legacy-simple' as const, definitionRevision: null },
    scopeOptions: simpleScopeOptions(),
    targets: [{ id: 'project', label, mentionEligible }],
    groups: [],
    competitorAvailability: { state: 'unavailable' as const, reason: 'frozen-competitor-identity-missing' as const },
  }
}

function stableSimpleDefinitionId(definition: SimpleMeasurementDefinition): string {
  const source = {
    schemaVersion: definition.schemaVersion,
    identity: {
      displayName: definition.identity.displayName,
      aliases: [...definition.identity.aliases].sort(),
      canonicalDomain: definition.identity.canonicalDomain,
      ownedDomains: [...definition.identity.ownedDomains].sort(),
    },
    country: definition.country,
    language: definition.language,
    location: definition.location,
    queries: [...definition.queries]
      .map(query => ({ queryId: query.queryId, queryText: query.queryText, provenance: query.provenance, queryClass: query.queryClass }))
      .sort((left, right) => left.queryId.localeCompare(right.queryId, 'en')),
    // `undefined` deliberately differs from `[]`: historical sidecars did
    // not freeze a competitor set, whereas a newly captured empty list did.
    // A competitor's names (curated aliases, and the auto aliases detection
    // adds after sweeps on its own) are left out: the continuity this id
    // gates covers the project's own mention and citation coverage, which no
    // competitor name changes, and each run still reads its competitors
    // through the names it froze.
    competitors: definition.competitors === undefined
      ? null
      : [...definition.competitors]
        .map(competitor => ({ domain: competitor.domain, label: competitor.label }))
        .sort((left, right) => left.domain.localeCompare(right.domain, 'en')),
  }
  return `simple:${createHash('sha256').update(JSON.stringify(source)).digest('hex')}`
}

function simpleModelFingerprint(definition: SimpleMeasurementDefinition): string {
  const engines = [...definition.engines]
    .map(engine => ({ provider: normalizedText(engine.provider), requestedModel: engine.requestedModel }))
    .sort((left, right) => left.provider.localeCompare(right.provider, 'en'))
  return `simple-model:${createHash('sha256').update(JSON.stringify(engines)).digest('hex')}`
}

function frozenSimpleRun(
  run: typeof runs.$inferSelect,
  definition: SimpleMeasurementDefinition,
  snapshots: readonly VisibilitySnapshot[],
  includeEvidence = true,
): VisibilityReportRunInput {
  const matcher = compileBrandAliases(effectiveBrandNames({
    displayName: definition.identity.displayName,
    aliases: definition.identity.aliases,
    canonicalDomain: definition.identity.canonicalDomain,
    ownedDomains: definition.identity.ownedDomains,
  }))
  // A deleted query detaches its answers' id and a case-variant merge moves
  // it to the kept spelling, so an answer lands in the slot its own text froze.
  const resolveQuery = frozenSimpleQueryResolver(definition.queries)
  const enginesByProvider = new Map(definition.engines.map(engine => [normalizedText(engine.provider), engine]))
  const competitors = definition.competitors === undefined
    ? null
    : frozenCompetitorMatchers(definition.competitors)
  const competitorDomains = definition.competitors?.map(competitor => competitor.domain) ?? []
  const slots = definition.queries.flatMap(query => definition.engines.map(engine => ({
    id: `slot:simple:${query.queryId}:${normalizedText(engine.provider)}`,
    executionId: `simple:${query.queryId}`,
    queryKey: query.queryId,
    queryId: query.queryId,
    query: query.queryText,
    provider: normalizedText(engine.provider),
    location: definition.location?.label ?? null,
  })))
  const slotKeys = new Set(slots.map(slot => slot.id))
  const observations: VisibilityReportObservationInput[] = []
  for (const snapshot of snapshots) {
    const provider = normalizedText(snapshot.provider)
    const engine = enginesByProvider.get(provider)
    if (!engine) throw new Error(`Frozen simple definition has no provider ${snapshot.provider} for stored snapshot ${snapshot.id}`)
    const query = resolveQuery(snapshot)
    if (!query) {
      if (snapshot.queryId !== null) throw new Error(`Frozen simple definition has no query ${snapshot.queryId} for stored snapshot ${snapshot.id}`)
      if (snapshot.queryText === null) throw new Error(`Frozen simple snapshot ${snapshot.id} has no query identity`)
      throw new Error(`Frozen simple snapshot ${snapshot.id} cannot uniquely resolve its query text`)
    }
    if (snapshot.queryText !== query.queryText) {
      throw new Error(`Frozen simple query text is corrupt for stored snapshot ${snapshot.id}`)
    }
    if (engine.requestedModel !== null && snapshot.model !== engine.requestedModel) {
      throw new Error(`Frozen simple requested model is corrupt for stored snapshot ${snapshot.id}`)
    }
    const slotId = `slot:simple:${query.queryId}:${provider}`
    if (!slotKeys.has(slotId)) throw new Error(`Frozen simple definition has no slot for stored snapshot ${snapshot.id}`)
    const preparedAnswerText = preparedAnswerProse(snapshot.answerText)
    const mentioned = snapshot.answerText !== null
      ? countsAsMention(matcherMatchesText(matcher, preparedAnswerText), snapshot.mentionIdentity)
      : snapshot.answerMentioned === true
    const competitorSignalsForSnapshot = !includeEvidence || competitors === null
      ? { mentioned: [], cited: [] }
      : competitorSignals(snapshot, competitors, preparedAnswerText)
    const citationState = readCitationState(snapshot)
    observations.push({
      slotId,
      answerId: snapshot.id,
      model: snapshot.servedModel?.trim() || null,
      requestedModel: snapshot.model,
      answerText: includeEvidence ? snapshot.answerText : null,
      mentionComplete: snapshot.answerText !== null || snapshot.answerMentioned !== null,
      mentionedTargetKeys: mentioned ? ['project'] : [],
      citedTargetKeys: citationState === CitationStates.cited ? ['project'] : [],
      // Simple citation state comes from the stored cited domains, not from
      // source-URL capture, so a saved Simple answer is never `unchecked`.
      citationComplete: true,
      citationMeasured: isCitationStateMeasured(citationState),
      retrievalStatus: snapshot.retrievalStatus ?? null,
      competitorMentionDomains: competitorSignalsForSnapshot.mentioned,
      competitorCitationDomains: competitorSignalsForSnapshot.cited,
      observedCompetitorNames: includeEvidence ? observedCompetitorNames(snapshot.recommendedCompetitors) : [],
      sources: includeEvidence ? snapshot.citedUrls ?? [] : [],
      createdAt: snapshot.createdAt,
    })
  }
  return {
    id: run.id,
    createdAt: run.createdAt,
    completedAt: run.finishedAt,
    state: run.status === RunStatuses.partial ? 'partial' : 'measured',
    probe: false,
    scoped: isScopedRun(run),
    definition: {
      ...simpleScope(definition.identity.displayName, matcher.keys.size > 0),
      provenance: { kind: 'frozen-simple', definitionRevision: null },
      competitorAvailability: definition.competitors === undefined
        ? { state: 'unavailable' as const, reason: 'frozen-competitor-identity-missing' as const }
        : { state: 'available' as const },
      slots,
      edges: definition.queries.map(query => ({
        id: `simple:${query.queryId}`,
        executionId: `simple:${query.queryId}`,
        targetKey: 'project',
        queryId: query.queryId,
        queryClass: query.queryClass ?? 'unknown',
        groupKeys: [],
        marketKeys: [],
        competitorDomains,
      })),
    },
    definitionId: stableSimpleDefinitionId(definition),
    comparableDefinitionIds: [],
    modelFingerprint: simpleModelFingerprint(definition),
    observations,
  }
}

function legacySimpleRun(
  project: { displayName: string; canonicalDomain: string },
  run: typeof runs.$inferSelect,
  db: DatabaseClient,
  detail?: VisibilityReportQuery,
): VisibilityReportRunInput {
  // No identity can be reconstructed for these rows. Read the stored
  // verdicts directly and only fetch bodies/links for an evidence page.
  const snapshots = db.select({
    id: querySnapshots.id,
    queryId: querySnapshots.queryId,
    queryText: querySnapshots.queryText,
    provider: querySnapshots.provider,
    location: querySnapshots.location,
    model: querySnapshots.model,
    servedModel: querySnapshots.servedModel,
    answerMentioned: querySnapshots.answerMentioned,
    citationState: querySnapshots.citationState,
    retrievalStatus: querySnapshots.retrievalStatus,
    createdAt: querySnapshots.createdAt,
    recommendedCompetitors: detail ? querySnapshots.recommendedCompetitors : sql<null>`null`,
    answerText: detail?.queryKey !== undefined ? querySnapshots.answerText : sql<null>`null`,
    citedUrls: detail?.queryKey !== undefined || detail?.queryId !== undefined ? querySnapshots.citedUrls : sql<null>`null`,
  }).from(querySnapshots).where(eq(querySnapshots.runId, run.id)).all()
  const slots = snapshots.map(snapshot => ({
    id: `slot:legacy:${snapshot.id}`,
    executionId: `legacy:${snapshot.id}`,
    queryKey: snapshot.queryId ?? `legacy:${snapshot.queryText ?? snapshot.id}`,
    queryId: snapshot.queryId,
    query: snapshot.queryText ?? '',
    provider: normalizedText(snapshot.provider),
    location: snapshot.location,
  }))
  return {
    id: run.id,
    createdAt: run.createdAt,
    completedAt: run.finishedAt,
    state: run.status === RunStatuses.partial ? 'partial' : 'measured',
    probe: false,
    scoped: isScopedRun(run),
    definition: {
      ...simpleScope(project.displayName, true),
      slots,
      edges: slots.map(slot => ({
        id: `edge:${slot.id}`,
        executionId: slot.executionId,
        targetKey: 'project',
        queryId: slot.queryId,
        // There is no frozen identity/classification basis to recover here.
        queryClass: 'unknown' as const,
        groupKeys: [],
        marketKeys: [],
        competitorDomains: [],
      })),
    },
    definitionId: null,
    comparableDefinitionIds: [],
    modelFingerprint: null,
    observations: snapshots.map(snapshot => ({
      slotId: `slot:legacy:${snapshot.id}`,
      answerId: snapshot.id,
      model: snapshot.servedModel?.trim() || null,
      requestedModel: snapshot.model,
      answerText: snapshot.answerText,
      // A legacy answer body cannot be matched against today's identity. Only
      // the stored boolean is a frozen mention fact; null stays incomplete.
      mentionComplete: snapshot.answerMentioned !== null,
      mentionedTargetKeys: snapshot.answerMentioned === true ? ['project'] : [],
      citedTargetKeys: readCitationState(snapshot) === CitationStates.cited ? ['project'] : [],
      // Legacy rows carry only the stored citation state (see the frozen-simple note).
      citationComplete: true,
      citationMeasured: isCitationStateMeasured(readCitationState(snapshot)),
      retrievalStatus: snapshot.retrievalStatus ?? null,
      competitorMentionDomains: [],
      competitorCitationDomains: [],
      observedCompetitorNames: observedCompetitorNames(snapshot.recommendedCompetitors),
      sources: snapshot.citedUrls ?? [],
      createdAt: snapshot.createdAt,
    })),
  }
}

function simpleActiveDefinition(project: { displayName: string; canonicalDomain: string }): VisibilityReportDefinitionInput {
  return {
    ...simpleScope(project.displayName, false),
    slots: [],
    edges: [],
  }
}

function unsupportedAdvancedResponse(query: VisibilityReportQuery, active: NonNullable<ReturnType<typeof activeMeasurementPlan>>) {
  const classes = query.queryClass === 'all' ? ['branded', 'non-brand', 'unknown'] as const : [query.queryClass]
  if (query.scope !== 'project') throw validationError('Advanced schema v1 supports only the project scope in this report.')
  const targets = active.plan.targets
  const rate = { numerator: null, denominator: null, rate: null, reason: 'not-applicable' as const }
  const population = (queryClass: typeof classes[number]) => ({
    queryClass,
    summary: {
      queryCount: 0,
      answerCount: 0,
      mentionCoverage: rate,
      citationCoverage: rate,
      propertyReach: rate,
      outcomes: { bothSignals: 0, mentionedOnly: 0, citedOnly: 0, neither: 0, notMeasured: targets.length, total: targets.length },
    },
    trend: [],
    queries: { items: [], nextCursor: null, total: 0 },
    evidence: { items: [], nextCursor: null, total: 0 },
    competitorAvailability: { state: 'unavailable' as const, reason: 'frozen-competitor-identity-missing' as const },
    competitors: [],
    observedCompetitors: [],
    breakdown: {
      properties: targets.map(target => ({ id: target.stableKey, label: target.label, queryCount: 0, mentionCoverage: rate, citationCoverage: rate })),
      groups: [],
    },
  })
  return visibilityReportResponseSchema.parse({
    selection: {
      mode: 'advanced',
      queryClass: query.queryClass,
      scope: { id: 'project', label: 'Project', kind: 'project', targetCount: targets.length },
      provider: query.provider ?? null,
      model: query.model ?? null,
      location: query.location,
      time: { from: query.from ?? null, to: query.to ?? null },
      revision: active.version.revision,
      run: { id: null, explicit: query.runId !== undefined },
      provenance: { kind: 'unsupported-advanced-v1', definitionRevision: active.version.revision },
      measurement: {
        state: 'not-measured',
        activeRevision: active.version.revision,
        measuredRevision: null,
        awaitingSweep: false,
        pendingAssignmentCount: 0,
        completedAt: null,
      },
      availability: { state: 'unsupported', reason: 'advanced-v1' },
    },
    scopeOptions: [{ id: 'project', label: 'Project', kind: 'project', targetCount: targets.length }],
    filterOptions: { providers: [], models: [], locations: [{ kind: 'all' }] },
    populations: classes.map(population),
  })
}

function firstMeasuredOnPage(db: DatabaseClient, page: readonly { id: string }[]) {
  const incomplete = incompleteMeasurementRuns(db, page.map(row => row.id))
  return page.find(row => !incomplete.has(row.id))
}

function completedVisibilityRuns(
  db: DatabaseClient,
  projectId: string,
  planless: boolean,
  query: Pick<VisibilityReportQuery, 'from' | 'to' | 'runId'>,
  overview?: { versions: ReadonlyMap<string, ParsedV2Version>; comparable: ReadonlySet<string> },
) {
  const eligible = and(
    eq(runs.projectId, projectId),
    eq(runs.kind, RunKinds['answer-visibility']),
    inArray(runs.status, [RunStatuses.completed, RunStatuses.partial]),
    notProbeRun(),
    planless ? isNull(runs.measurementPlanVersionId) : isNotNull(runs.measurementPlanVersionId),
    // A scoped spot check is never a whole-project sweep. It can be inspected
    // by its exact id, but must not win the default latest-result selection.
    query.runId === undefined ? notScopedRun() : undefined,
    query.runId === undefined ? undefined : eq(runs.id, query.runId),
    query.from === undefined ? undefined : gte(runs.createdAt, query.from),
    query.to === undefined ? undefined : lte(runs.createdAt, query.to),
  )
  const order = [desc(runs.createdAt), desc(runs.id)]
  if (!overview || query.runId !== undefined) {
    return db.select().from(runs).where(eligible).orderBy(...order).limit(VISIBILITY_REPORT_MAX_RUNS).all()
  }

  // Prefer the active revision chain, then fall back to older v2 evidence.
  const candidates = db.select({ id: runs.id, version: runs.measurementPlanVersionId }).from(runs)
    .where(and(eligible, isNotNull(runs.measurementManifest))).orderBy(...order).all()
  function firstMeasured(rows: typeof candidates) {
    for (let start = 0; start < rows.length;) {
      const page = rows.slice(start, start + (start === 0 ? 1 : 16))
      const match = firstMeasuredOnPage(db, page)
      if (match) return match
      start += page.length
    }
    return undefined
  }
  const v2 = candidates.filter(row => row.version !== null && overview.versions.has(row.version))
  const compatible = (row: typeof candidates[number]) => row.version !== null && overview.comparable.has(row.version)
  const current = firstMeasured(v2.filter(compatible)) ?? firstMeasured(v2.filter(row => !compatible(row)))
  if (!current) return []
  return db.select().from(runs).where(and(eligible, eq(runs.id, current.id))).all()
}

/**
 * A report compares with the immediately preceding sweep, even before its
 * chart window. Overview and change webhooks share the preceding measured
 * sweep, within the overview's optional window. Both keep revision breaks.
 */
function previousEligibleVisibilityRun(
  db: DatabaseClient,
  projectId: string,
  selected: Pick<typeof runs.$inferSelect, 'id' | 'createdAt'>,
  overview?: Pick<VisibilityReportQuery, 'from'>,
) {
  const eligible = and(
    eq(runs.projectId, projectId),
    eq(runs.kind, RunKinds['answer-visibility']),
    inArray(runs.status, [RunStatuses.completed, RunStatuses.partial]),
    notProbeRun(),
    isNotNull(runs.measurementPlanVersionId),
    notScopedRun(),
    overview?.from === undefined ? undefined : gte(runs.createdAt, overview.from),
  )
  const earlier = (cursor: typeof selected) => or(
    lt(runs.createdAt, cursor.createdAt),
    and(eq(runs.createdAt, cursor.createdAt), lt(runs.id, cursor.id)),
  )
  const order = [desc(runs.createdAt), desc(runs.id)]
  if (!overview) return db.select().from(runs).where(and(eligible, earlier(selected))).orderBy(...order).limit(1).get()

  // Check only the nearest sweep first. Page past gaps without loading
  // answer bodies or walking the project's full history on every webhook.
  let cursor = selected
  for (;;) {
    const size = cursor === selected ? 1 : 16
    const page = db.select({ id: runs.id, createdAt: runs.createdAt }).from(runs)
      .where(and(eligible, isNotNull(runs.measurementManifest), earlier(cursor))).orderBy(...order).limit(size).all()
    const match = firstMeasuredOnPage(db, page)
    if (match) return db.select().from(runs).where(and(eligible, eq(runs.id, match.id))).get()
    if (page.length < size) return undefined
    cursor = page[page.length - 1]!
  }
}

/**
 * Finds and rebuilds the previous sweep without letting it fail the report.
 * The report never displays that sweep, so a parse error, a missing
 * definition, or a malformed snapshot there omits `comparison` instead. A
 * predecessor the report already loaded is reused, not rebuilt: the report's
 * own runs still fail closed.
 */
function readPreviousSweep(read: () => VisibilityReportPreviousRunInput | null): VisibilityReportPreviousRunInput | null {
  try {
    return read()
  } catch {
    return { unreadable: true }
  }
}

type ParsedV2Version = { row: typeof measurementPlanVersions.$inferSelect; plan: MeasurementPlanV2 }

function parseV2Versions(rows: readonly (typeof measurementPlanVersions.$inferSelect)[]): Map<string, ParsedV2Version> {
  const versions = new Map<string, ParsedV2Version>()
  for (const row of rows) {
    const plan = parseStoredMeasurementPlanAnyVersion(row.canonicalJson)
    if (plan.schemaVersion === MEASUREMENT_PLAN_V2_SCHEMA_VERSION) versions.set(row.id, { row, plan })
  }
  return versions
}

function comparableVersionIds(
  rows: ReadonlyMap<string, typeof measurementPlanVersions.$inferSelect>,
  versionId: string,
): string[] {
  const ids = [versionId]
  const seen = new Set(ids)
  let cursor = versionId
  for (let step = 0; step < 32; step++) {
    const next = rows.get(cursor)?.comparableToVersionId ?? null
    if (next === null || seen.has(next)) break
    ids.push(next)
    seen.add(next)
    cursor = next
  }
  return ids
}

/**
 * Each revision's newest comparable successor (itself when none). Comparable
 * links only ever point from a display-only revision to the one it replaced,
 * so walking every revision's chain in revision order leaves each id mapped
 * to the newest revision that still reads its answers.
 */
function comparableChainHeads(
  rows: readonly (typeof measurementPlanVersions.$inferSelect)[],
  rowsById: ReadonlyMap<string, typeof measurementPlanVersions.$inferSelect>,
): Map<string, string> {
  const heads = new Map<string, string>()
  for (const row of [...rows].sort((left, right) => left.revision - right.revision)) {
    for (const id of comparableVersionIds(rowsById, row.id)) heads.set(id, row.id)
  }
  return heads
}

function assignmentSignature(
  nodes: ReadonlyMap<string, MeasurementPlanV2['executionNodes'][number]>,
  assignment: MeasurementPlanV2['assignments'][number],
): string {
  const node = nodes.get(assignment.executionNodeKey)
  if (!node) throw new Error(`Frozen assignment references missing execution node ${assignment.executionNodeKey}`)
  return JSON.stringify({
    targetKey: assignment.targetKey,
    queryId: assignment.queryId,
    queryClass: assignment.queryClass,
    queryText: node.queryText,
    providers: [...node.context.providers].sort(),
    models: Object.fromEntries(Object.entries(node.context.models).sort(([left], [right]) => left.localeCompare(right, 'en'))),
    location: node.context.location,
  })
}

function pendingAssignments(
  activePlan: MeasurementPlanV2,
  measuredPlan: MeasurementPlanV2 | undefined,
  measuredDefinition: VisibilityReportDefinitionInput | undefined,
): number {
  if (!measuredPlan || !measuredDefinition) return activePlan.assignments.length
  const measuredNodes = new Map(measuredPlan.executionNodes.map(node => [node.stableKey, node]))
  const activeNodes = new Map(activePlan.executionNodes.map(node => [node.stableKey, node]))
  const measuredEdges = new Set(measuredDefinition.edges.map(edge => [edge.executionId, edge.targetKey, edge.queryId].join('\u0000')))
  const measuredSignatures = new Set(measuredPlan.assignments
    .filter(assignment => measuredEdges.has([assignment.executionNodeKey, assignment.targetKey, assignment.queryId].join('\u0000')))
    .map(assignment => assignmentSignature(measuredNodes, assignment)))
  return activePlan.assignments.filter(assignment => !measuredSignatures.has(assignmentSignature(activeNodes, assignment))).length
}

function advancedReaderInput(
  db: DatabaseClient,
  projectId: string,
  active: NonNullable<ReturnType<typeof activeMeasurementPlan>>,
  query: VisibilityReportQuery,
  options: { includeHistory: boolean; overview: boolean },
): VisibilityReportReaderInput {
  const { includeHistory } = options
  const includePrevious = includeHistory || options.overview
  const selectedEvidence = !options.overview
  if (active.plan.schemaVersion !== MEASUREMENT_PLAN_V2_SCHEMA_VERSION) throw new Error('Expected a v2 active plan')
  const allVersionRows = db.select().from(measurementPlanVersions)
    .where(eq(measurementPlanVersions.projectId, projectId)).all()
  const allVersionRowsById = new Map(allVersionRows.map(row => [row.id, row]))
  const versions = parseV2Versions(allVersionRows)
  let presentationVersion = active.version
  let presentationPlan = active.plan
  if (query.revision !== undefined) {
    const version = allVersionRows.find(candidate => candidate.revision === query.revision)
    const parsed = version === undefined ? undefined : versions.get(version.id)
    if (!version) throw validationError(`Measurement revision ${query.revision} does not exist.`)
    if (!parsed) throw validationError('The requested advanced revision is schema v1 and cannot be reconstructed.')
    presentationVersion = parsed.row
    presentationPlan = parsed.plan
  }
  const presentationComparableIds = new Set(comparableVersionIds(allVersionRowsById, presentationVersion.id))
  const activeComparableIds = new Set(comparableVersionIds(allVersionRowsById, active.version.id))
  const overview = options.overview && query.runId === undefined
  const sourceRuns = completedVisibilityRuns(db, projectId, false, query,
    overview ? { versions, comparable: activeComparableIds } : undefined)
  // Decide which run supplies details before reconstructing historical
  // evidence. A trend needs attribution signals, never answer bodies, source
  // drawers or competitor rows from every previous sweep.
  const sourceCandidates = sourceRuns.flatMap(run => {
    if (run.measurementPlanVersionId === null) return []
    const source = versions.get(run.measurementPlanVersionId)
    if (!source || (query.revision !== undefined && !presentationComparableIds.has(source.row.id))) return []
    return [{ run, source }]
  })
  if (query.runId !== undefined && !sourceCandidates.some(candidate => candidate.run.id === query.runId)) {
    throw validationError(`Measurement run "${query.runId}" is not an eligible advanced result.`)
  }
  const compatibleSourceCandidates = sourceCandidates.filter(candidate => activeComparableIds.has(candidate.source.row.id))
  const preferredSource = query.runId === undefined
    ? (compatibleSourceCandidates.at(0) ?? sourceCandidates.at(0))
    : undefined
  const selectedSource = query.runId === undefined
    ? preferredSource
    : sourceCandidates.find(candidate => candidate.run.id === query.runId)
  const materialize = (candidate: { run: typeof runs.$inferSelect; source: ParsedV2Version }, includeEvidence: boolean) => {
    // A display-only revision uses the same exact frozen execution. Resolve
    // its presentation definition once instead of materializing the old and
    // rebased evidence separately. Material predecessors keep their own plan.
    const usePresentation = presentationComparableIds.has(candidate.source.row.id)
    const version = usePresentation ? presentationVersion : candidate.source.row
    const plan = usePresentation ? presentationPlan : candidate.source.plan
    // Read one run at a time so cold history does not retain all source answer
    // bodies alongside the compact trend observations.
    const snapshots = loadVisibilitySnapshots(db, [candidate.run.id], includeEvidence).get(candidate.run.id) ?? []
    return advancedRun(
      candidate.run,
      version,
      plan,
      snapshots,
      usePresentation ? [...presentationComparableIds] : comparableVersionIds(allVersionRowsById, candidate.source.row.id),
      includeEvidence,
    )
  }
  const materializedSources = includeHistory ? sourceCandidates : selectedSource === undefined ? [] : [selectedSource]
  const candidates = materializedSources.map(candidate => materialize(candidate, selectedEvidence && candidate.run.id === selectedSource?.run.id))
  const selectedDefinition = candidates.find(candidate => candidate.id === selectedSource?.run.id)?.definition
  const previousInput = (): VisibilityReportPreviousRunInput | null => {
    // A missing or scoped selection is never compared (the reader checks both
    // first), so it needs no predecessor read.
    if (!includePrevious || selectedSource === undefined || isScopedRun(selectedSource.run)) return null
    return readPreviousSweep(() => {
      const predecessor = previousEligibleVisibilityRun(db, projectId, selectedSource.run, options.overview ? query : undefined)
      if (predecessor === undefined) return null
      const loaded = candidates.find(candidate => candidate.id === predecessor.id)
      if (loaded !== undefined) return { run: loaded }
      const source = predecessor.measurementPlanVersionId === null ? undefined : versions.get(predecessor.measurementPlanVersionId)
      // Schema-v1 history has no frozen v2 definition to compare with.
      if (source === undefined) {
        return { incomparable: { id: predecessor.id, createdAt: predecessor.createdAt, completedAt: predecessor.finishedAt } }
      }
      return { run: materialize({ run: predecessor, source }, false) }
    })
  }
  return {
    mode: 'advanced',
    activeRevision: active.version.revision,
    pendingAssignmentCount: selectedSource !== undefined && activeComparableIds.has(selectedSource.source.row.id)
      ? 0
      : pendingAssignments(active.plan, selectedSource?.source.plan, selectedDefinition),
    selection: query,
    activeDefinition: activeV2Definition(presentationPlan, presentationVersion.revision),
    ...(preferredSource === undefined ? {} : { preferredRunId: preferredSource.run.id }),
    runs: candidates,
    previous: previousInput(),
  }
}

function simpleRunInput(
  db: DatabaseClient,
  project: { displayName: string; canonicalDomain: string },
  run: typeof runs.$inferSelect,
  definition: SimpleMeasurementDefinition | undefined,
  detail?: VisibilityReportQuery,
): VisibilityReportRunInput {
  if (!definition) return legacySimpleRun(project, run, db, detail)
  const includeEvidence = detail !== undefined
  const snapshots = loadVisibilitySnapshots(db, [run.id], includeEvidence).get(run.id) ?? []
  return frozenSimpleRun(run, definition, snapshots, includeEvidence)
}

/**
 * One report run for a Simple sweep. A `--all-locations` sweep writes one run
 * per location at the same `createdAt`, and the sweep, not one of its rows, is
 * the unit (#480). Slot and execution ids gain their run's location, so the
 * same query and engine in two locations stay two slots while the query still
 * counts once; the ids stay stable from sweep to sweep, so matched cohorts and
 * the change since the previous sweep still line up.
 */
function mergeSimpleSweep(members: ReadonlyArray<{ run: typeof runs.$inferSelect; input: VisibilityReportRunInput }>): VisibilityReportRunInput {
  const first = members.at(0)
  if (first === undefined) throw new Error('A Simple sweep has at least one run.')
  if (members.length === 1) return first.input
  const scoped = (id: string, run: typeof runs.$inferSelect) => `${id}@${run.location ?? ''}`
  const definitionIds = members.map(member => member.input.definitionId)
  const fingerprints = members.map(member => member.input.modelFingerprint)
  const completedAt = members.map(member => member.input.completedAt)
  return {
    ...first.input,
    completedAt: completedAt.every(value => value !== null) ? [...completedAt].sort().at(-1)! : null,
    state: members.some(member => member.input.state === 'partial') ? 'partial' : 'measured',
    definitionId: definitionIds.every(id => id !== null)
      ? `simple-sweep:${createHash('sha256').update(JSON.stringify([...definitionIds].sort())).digest('hex')}`
      : null,
    comparableDefinitionIds: [],
    modelFingerprint: fingerprints.every(value => value === fingerprints[0]) ? fingerprints[0]! : null,
    definition: {
      ...first.input.definition,
      slots: members.flatMap(({ run, input }) => input.definition.slots.map(slot => ({
        ...slot, id: scoped(slot.id, run), executionId: scoped(slot.executionId, run),
      }))),
      edges: members.flatMap(({ run, input }) => input.definition.edges.map(edge => ({
        ...edge, id: scoped(edge.id, run), executionId: scoped(edge.executionId, run),
      }))),
    },
    observations: members.flatMap(({ run, input }) => input.observations.map(observation => ({
      ...observation, slotId: scoped(observation.slotId, run),
    }))),
  }
}

/**
 * Simple sweeps from runs ordered newest first. A `--all-locations` sweep is
 * sibling runs that share `createdAt`, each measuring its own location. Two
 * runs of one location at the same instant are two sweeps, the lower id first.
 */
export function simpleSweeps<T extends { createdAt: string; location: string | null }>(ordered: readonly T[]): T[][] {
  const sweeps: T[][] = []
  let current: T[] = []
  let locations = new Set<string | null>()
  for (const run of ordered) {
    if (current.length > 0 && (run.createdAt !== current[0]!.createdAt || locations.has(run.location))) {
      sweeps.push(current)
      current = []
      locations = new Set()
    }
    current.push(run)
    locations.add(run.location)
  }
  if (current.length > 0) sweeps.push(current)
  return sweeps
}

/**
 * The eligible Simple sweeps before `selected` (the selected sweep's oldest
 * run) that measured `location`, newest first and each as all of its sibling
 * runs. Like the report's own run list it is bounded, and unlike it, it ignores
 * the date window: a change compares against the sweep that actually came before.
 */
function earlierSimpleSweeps(
  db: DatabaseClient,
  projectId: string,
  selected: Pick<typeof runs.$inferSelect, 'id' | 'createdAt'>,
  location: VisibilityReportQuery['location'],
) {
  const earlier = db.select().from(runs).where(and(
    eq(runs.projectId, projectId),
    eq(runs.kind, RunKinds['answer-visibility']),
    inArray(runs.status, [RunStatuses.completed, RunStatuses.partial]),
    notProbeRun(),
    isNull(runs.measurementPlanVersionId),
    notScopedRun(),
    or(
      lt(runs.createdAt, selected.createdAt),
      and(eq(runs.createdAt, selected.createdAt), lt(runs.id, selected.id)),
    ),
  )).orderBy(desc(runs.createdAt), desc(runs.id)).limit(VISIBILITY_REPORT_MAX_RUNS).all()
  return simpleSweeps(earlier.filter(run => locationMatches(run.location, location)))
}

function simpleReaderInput(
  db: DatabaseClient,
  project: { id: string; displayName: string; canonicalDomain: string },
  query: VisibilityReportQuery,
  includeHistory: boolean,
  selectedEvidence: boolean,
): VisibilityReportReaderInput {
  // A pinned run reads exactly that run. Otherwise a location filter keeps the
  // runs that measured that location, and each sweep is read as one result.
  const pinned = query.runId !== undefined
  const sourceRuns = completedVisibilityRuns(db, project.id, true, query)
    .filter(run => pinned || locationMatches(run.location, query.location))
  const sweeps = pinned ? sourceRuns.map(run => [run]) : simpleSweeps(sourceRuns)
  const materializedSweeps = includeHistory ? sweeps : sweeps.slice(0, 1)
  // Apply the run/time predicate before touching sidecars. A long-lived
  // project may have many historical captures, but this report's bounded run
  // selection is the only history it is entitled to reconstruct.
  const frozen = frozenSimpleDefinitions(db, project.id, materializedSweeps.flat().map(run => run.id))
  const selectedSweep = sweeps.at(0)
  const selectedRun = selectedSweep?.[0]
  const readSweep = (
    sweep: readonly (typeof runs.$inferSelect)[],
    definitions: ReturnType<typeof frozenSimpleDefinitions>,
    includeEvidence: boolean,
  ) => mergeSimpleSweep(sweep.map(run => ({ run, input: simpleRunInput(db, project, run, definitions.get(run.id), includeEvidence ? query : undefined) })))
  const candidates = materializedSweeps.map(sweep => readSweep(sweep, frozen, selectedEvidence && sweep === selectedSweep))
  if (pinned && !candidates.some(run => run.id === query.runId)) {
    throw validationError(`Measurement run "${query.runId}" is not an eligible simple result.`)
  }
  const previousInputs = (): Pick<VisibilityReportReaderInput, 'previous' | 'previousDay'> => {
    // A missing or scoped selection is never compared (the reader checks both
    // first), so it needs no predecessor read.
    if (!includeHistory || selectedRun === undefined || isScopedRun(selectedRun)) return { previous: null, previousDay: null }
    // A pinned run compares with its own location in the sweep before it.
    const location: VisibilityReportQuery['location'] = !pinned ? query.location
      : selectedRun.location === null ? { kind: 'none' } : { kind: 'exact', value: selectedRun.location }
    let earlier: ReturnType<typeof earlierSimpleSweeps> | undefined
    const earlierSweeps = () => earlier ??= earlierSimpleSweeps(db, project.id, selectedSweep?.at(-1) ?? selectedRun, location)
    const readEarlier = (sweep: readonly (typeof runs.$inferSelect)[] | undefined): VisibilityReportPreviousRunInput | null => {
      const representative = sweep?.at(0)
      if (sweep === undefined || representative === undefined) return null
      const loaded = candidates.find(candidate => candidate.id === representative.id)
      return { run: loaded ?? readSweep(sweep, frozenSimpleDefinitions(db, project.id, sweep.map(run => run.id)), false) }
    }
    const previous = readPreviousSweep(() => readEarlier(earlierSweeps().at(0)))
    const previousDay = readPreviousSweep(() => {
      const byDay = onePerDay([...earlierSweeps().map(sweep => ({ createdAt: sweep[0]!.createdAt, sweep })).reverse(), { createdAt: selectedRun.createdAt, sweep: null }])
      const sweep = byDay.at(-2)?.last.sweep ?? undefined
      return sweep === earlierSweeps().at(0) ? previous : readEarlier(sweep)
    })
    return { previous, previousDay }
  }
  return {
    mode: 'simple',
    activeRevision: null,
    pendingAssignmentCount: 0,
    selection: query,
    activeDefinition: simpleActiveDefinition(project),
    runs: candidates,
    ...previousInputs(),
  }
}

/**
 * Shared stored-evidence reader. Callers enforce authorization before resolving the project.
 *
 * Adds each population's change since the previous eligible sweep. An unreadable
 * predecessor leaves the change off without failing the current measurement.
 * Composite headlines omit history: selection still considers the same run
 * metadata, but only the selected sweep's evidence is reconstructed.
 */
export function readVisibilityReport(
  db: DatabaseClient,
  project: { id: string; displayName: string; canonicalDomain: string },
  rawQuery: Record<string, unknown>,
  options: { includeHistory?: boolean } = {},
) {
  const includeHistory = options.includeHistory !== false
  return readReport(db, project, rawQuery, { includeHistory, overview: false }).report
}

/**
 * What an Advanced report read: a schema v1 plan freezes no Property
 * definition to compare, so it carries no sweeps. A v2 plan carries the sweep
 * the report selected (null before the first) and the eligible whole-plan
 * sweep before it (null when none came before).
 */
export type OverviewAdvancedSweeps =
  | { plan: 'legacy' }
  | { plan: 'v2'; current: VisibilityReportRunInput | null; previous: VisibilityReportPreviousRunInput | null }

/**
 * The overview's coverage read, without detail-only competitor matching,
 * evidence or history. On an Advanced project it
 * also returns the selected sweep and its predecessor, so What changed
 * compares the very run the coverage headline reads instead of rebuilding it.
 * `advanced` is null on a Simple project.
 */
export function readOverviewVisibility(
  db: DatabaseClient,
  project: { id: string; displayName: string; canonicalDomain: string },
  rawQuery: Record<string, unknown>,
): { coverage: ProjectOverviewMentionCoverageDto; advanced: OverviewAdvancedSweeps | null } {
  const { report, advanced } = readReport(db, project, rawQuery, { includeHistory: false, overview: true })
  return {
    advanced,
    coverage: {
      selection: report.selection,
      populations: report.populations.map(({ queryClass, summary }) => ({
        queryClass,
        queryCount: summary.queryCount,
        answerCount: summary.answerCount,
        mentionCoverage: summary.mentionCoverage,
        citationCoverage: summary.citationCoverage,
      })),
    },
  }
}

/** How the answers of the latest check treat one tracked query, in one query class. */
export interface QueryMentionCounts { query: string; queryClass: VisibilityReportPopulationClass; answerCount: number; mentionedCount: number }

/**
 * Mention counts per tracked query from the check the report selects. Answers
 * whose mention could not be measured are left out of both counts. Reads
 * signals only, never answer bodies.
 */
export function readQueryMentionCounts(
  db: DatabaseClient,
  project: { id: string; displayName: string; canonicalDomain: string },
  rawQuery: Record<string, unknown>,
): { checkedAt: string | null; queries: QueryMentionCounts[] } {
  const { report } = readReport(db, project, { ...rawQuery, queryClass: 'all' }, { includeHistory: false, overview: true, queryLimit: Number.MAX_SAFE_INTEGER })
  const counts = new Map<string, QueryMentionCounts>()
  for (const { queryClass, queries: page } of report.populations) {
    for (const row of page.items) {
      const { numerator, denominator } = row.mentionCoverage
      if (numerator === null || denominator === null || denominator === 0) continue
      const key = JSON.stringify([queryClass, row.query])
      const held = counts.get(key) ?? { query: row.query, queryClass, answerCount: 0, mentionedCount: 0 }
      held.answerCount += denominator
      held.mentionedCount += numerator
      counts.set(key, held)
    }
  }
  const runId = report.selection.run.id
  const run = runId === null ? undefined : db.select({ createdAt: runs.createdAt }).from(runs).where(eq(runs.id, runId)).get()
  return { checkedAt: run?.createdAt ?? null, queries: [...counts.values()] }
}

/**
 * One Advanced sweep and the eligible whole-plan sweep before it, read as the
 * overview reads them, for a caller that compares the two outside a report
 * (the change webhooks). Null when the project has no active plan; `legacy`
 * when its active plan is schema v1, which freezes no Property definition.
 * Throws a validation error when the run is not an eligible Advanced sweep
 * (a probe, a planless run, or a run of a schema v1 revision).
 */
export function readAdvancedSweepPair(
  db: DatabaseClient,
  projectId: string,
  runId: string,
): OverviewAdvancedSweeps | null {
  const active = activeMeasurementPlan(db, projectId)
  if (active === null) return null
  if (active.plan.schemaVersion !== MEASUREMENT_PLAN_V2_SCHEMA_VERSION) return { plan: 'legacy' }
  // Signals only: the comparison reads observations, never answer bodies or sources.
  const input = advancedReaderInput(db, projectId, active, parseQuery({ mode: 'advanced', runId }), { includeHistory: false, overview: true })
  return { plan: 'v2', current: input.runs.find(run => run.id === runId) ?? null, previous: input.previous ?? null }
}

function readReport(
  db: DatabaseClient,
  project: { id: string; displayName: string; canonicalDomain: string },
  rawQuery: Record<string, unknown>,
  options: { includeHistory: boolean; overview: boolean; queryLimit?: number },
): { report: VisibilityReportResponse; advanced: OverviewAdvancedSweeps | null } {
  const parsed = parseQuery(rawQuery)
  const query = options.queryLimit === undefined ? parsed : { ...parsed, limit: options.queryLimit }
  const { includeHistory } = options
  const active = activeMeasurementPlan(db, project.id)
  const mode = query.mode === 'auto' ? (active === null ? 'simple' : 'advanced') : query.mode
  try {
    if (mode === 'advanced') {
      if (active === null) throw validationError('This project has no advanced measurement plan.')
      if (active.plan.schemaVersion !== MEASUREMENT_PLAN_V2_SCHEMA_VERSION) {
        return { report: unsupportedAdvancedResponse(query, active), advanced: { plan: 'legacy' } }
      }
      const input = advancedReaderInput(db, project.id, active, query, options)
      const report = buildVisibilityReport(input)
      const current = input.runs.find(run => run.id === report.selection.run.id) ?? null
      return { report, advanced: { plan: 'v2', current, previous: input.previous ?? null } }
    }
    const simple = simpleReaderInput(db, project, query, includeHistory, !options.overview)
    // Simple mode reads planless sweeps only. On a v2 project with no planless
    // sweep at all, the default read would answer "not measured", which reads
    // as an empty project rather than as the wrong mode. Refuse only that
    // case: pre-plan sweeps still read as before, and a date window or a
    // pinned runId is an explicit read of pre-plan history.
    if (query.mode === 'simple' && simple.runs.length === 0
      && query.runId === undefined && query.from === undefined && query.to === undefined
      && active?.plan.schemaVersion === MEASUREMENT_PLAN_V2_SCHEMA_VERSION) {
      throw validationError(
        'This project measures through an Advanced Measurement plan and has no pre-plan sweeps, so mode "simple" has no results. Use mode "advanced", or omit mode.',
      )
    }
    return { report: buildVisibilityReport(simple), advanced: null }
  } catch (error) {
    // Retired-scope details ride the error envelope so a client recovers by reason, not by message text.
    if (error instanceof VisibilityReportScopeError) throw validationError(error.message, error.details)
    if (error instanceof VisibilityReportCursorError) throw validationError(error.message)
    throw error
  }
}

// Even a pinned or date-filtered sweep can pull in a large predecessor.
// Estimate the whole portfolio via indexes. A run with no saved answers
// still contributes one row, so sparse histories reach the limit too.
const WORKER_THRESHOLD = 256
function largeReport(db: DatabaseClient, projectId: string) {
  return db.select({ id: runs.id }).from(runs)
    .leftJoin(querySnapshots, eq(querySnapshots.runId, runs.id))
    .where(and(eq(runs.projectId, projectId), eq(runs.kind, RunKinds['answer-visibility']), notProbeRun()))
    .limit(1).offset(WORKER_THRESHOLD - 1).get() !== undefined
}

export async function visibilityReportRoutes(app: FastifyInstance) {
  const file = readerFile(app.db)
  const queue = file && new VisibilityReportQueue(file, app.log)
  // Fastify waits for connected clients before onClose. Release waiters first.
  if (queue) app.addHook('preClose', async () => queue.close())
  app.get<{ Params: { name: string }; Querystring: Record<string, unknown> }>(
    '/projects/:name/visibility-report',
    async (request, reply) => {
      const project = resolveProject(app.db, request.params.name)
      if (queue && !app.db.$client.inTransaction && largeReport(app.db, project.id)) {
        const result = await queue.read({ projectId: project.id, name: project.name, query: request.query }, reply.raw)
        if (result === undefined) {
          reply.hijack()
          return
        }
        return result
      }
      return readVisibilityReport(app.db, project, request.query)
    },
  )
}

/** Reconstruct complete monthly Advanced history without the report trend's 100-run presentation limit. */
export function readVisibilityComparisonRuns(db: DatabaseClient, projectId: string, since: string, until: string, includeEvidence = true) {
  const sourceRuns = db.select().from(runs).where(and(
    eq(runs.projectId, projectId), eq(runs.kind, RunKinds['answer-visibility']),
    inArray(runs.status, [RunStatuses.completed, RunStatuses.partial]), notProbeRun(),
    isNotNull(runs.measurementPlanVersionId), notScopedRun(),
    gte(runs.createdAt, since), lte(runs.createdAt, until),
  )).all()
  const versionRows = db.select().from(measurementPlanVersions).where(eq(measurementPlanVersions.projectId, projectId)).all()
  const rowsById = new Map(versionRows.map(version => [version.id, version]))
  const versions = parseV2Versions(versionRows)
  const heads = comparableChainHeads(versionRows, rowsById)
  const byRun = loadVisibilitySnapshots(db, sourceRuns.map(run => run.id), includeEvidence)
  let unavailable = false
  const selected: VisibilityReportRunInput[] = sourceRuns.flatMap(run => {
    const source = versions.get(run.measurementPlanVersionId!)
    if (!source) { unavailable = true; return [] }
    // A display-only revision (new labels, an added market) froze the same
    // execution, so every run in its chain reads through the chain's newest
    // definition, as the report does for the active chain. Reading each run
    // through its own pinned revision would give one month's answers a market
    // the other month's answers lack, and no pair would compare.
    const presentation = versions.get(heads.get(source.row.id) ?? source.row.id) ?? source
    const snapshots = byRun.get(run.id) ?? []
    const models = new Map(snapshots.map(snapshot => [snapshot.id, snapshot.model]))
    // Without evidence, answers skip competitor matching and keep no bodies:
    // enough for continuity, which reads models and frozen cohorts only.
    const materialized = advancedRun(run, presentation.row, presentation.plan, snapshots, comparableVersionIds(rowsById, presentation.row.id), includeEvidence)
    // The established monthly gate compares requested model IDs, not served IDs.
    return [{ ...materialized, observations: materialized.observations.map(observation => ({ ...observation, model: models.get(observation.answerId) ?? null })) }]
  })
  return { runs: selected, unavailable }
}
