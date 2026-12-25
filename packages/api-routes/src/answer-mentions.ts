import { and, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  answerMentionsQuerySchema, answerProseForMentions, brandKeyFromText, compareText, compileBrandAliases,
  hostOf, matchedAliasKeys, matcherMatchesText, normalizeCompetitorDomain, normalizeQueryText,
  QueryClasses, RunKinds, RunStatuses, validationError, windowCutoff,
  type AnswerMentionsQuery, type AnswerMentionsResponse,
} from '@canonry/canonry-contracts'
import { measurementPlanVersions as versions, parseJsonColumn, queries, querySnapshots as snapshots, runs } from '@canonry/canonry-db'
import { compileCompetitiveSignalResolver } from '@canonry/canonry-intelligence'
import { readCompetitorNames } from './competitor-names.js'
import { competitorWritesFromEntries, readStoredCompetitors } from './competitor-writes.js'
import { notProbeRun, resolveProject, snapshotMentionObserver } from './helpers.js'
import { readMarketCompetitorNames } from './market-competitor-names.js'
import { activeMeasurementPlan } from './measurement-overview.js'
import { createSnapshotPlanAttributor } from './measurement-report-adapter.js'
import { projectQueryClassifier } from './mention-share-inputs.js'
import { createRunCompetitorResolver } from './plan-competitors.js'

type Brand = AnswerMentionsResponse['brands'][number]
type Identity = Pick<Brand, 'name' | 'domain' | 'targetKey'>
type Observation = Identity & { mentioned: boolean | null }

class Counts {
  answerCount = 0
  requestedMentions = 0
  brands = new Map<string, Brand>()
  names = new Map<string, { name: string; answerCount: number }>()

  add(observations: Observation[], names: Map<string, string>, requested: boolean) {
    this.answerCount++
    if (requested) this.requestedMentions++
    for (const { mentioned, ...identity } of observations) {
      const key = identity.targetKey === null ? 'domain:' + identity.domain : 'target:' + identity.targetKey
      const brand = this.brands.get(key) ?? { ...identity, mentionCount: 0, answerCount: 0, uncheckedCount: 0 }
      if (mentioned === null) brand.uncheckedCount++
      else brand.answerCount++
      if (mentioned) brand.mentionCount++
      this.brands.set(key, brand)
    }
    for (const [key, name] of names) {
      const entry = this.names.get(key) ?? { name, answerCount: 0 }
      entry.answerCount++
      this.names.set(key, entry)
    }
  }

  result(brand?: string) {
    return {
      answerCount: this.answerCount,
      brands: [...this.brands.values()].sort((a, b) => b.mentionCount - a.mentionCount || compareText(a.name, b.name)),
      requestedBrand: brand ? { name: brand, mentionCount: this.requestedMentions } : null,
      observedNames: [...this.names.values()].sort((a, b) => b.answerCount - a.answerCount || compareText(a.name, b.name)),
    }
  }
}

function readMentions(app: FastifyInstance, name: string, filters: AnswerMentionsQuery): AnswerMentionsResponse {
  const { db } = app
  const project = resolveProject(db, name)
  const advanced = activeMeasurementPlan(db, project.id)?.plan.schemaVersion === 2
  const classify = projectQueryClassifier(project)
  if (!advanced && (filters.marketKey || filters.targetKey)) {
    throw validationError('Property and market filters require an Advanced portfolio.')
  }
  if (!advanced && !classify && filters.queryClass) {
    throw validationError('Add a project brand name or alias, or omit queryClass to read pooled answers.')
  }
  const queryClass = filters.queryClass ?? (advanced || classify ? QueryClasses['non-brand'] : 'pooled')
  const window = filters.window ?? 'all'
  const cutoff = windowCutoff(window)
  const contains = normalizeQueryText(filters.queryContains ?? '')
  const requested = filters.brand ? compileBrandAliases([filters.brand]) : null
  const mentioned = snapshotMentionObserver(project)
  const attribute = createSnapshotPlanAttributor(db, project.id)
  const ownHost = hostOf(project.canonicalDomain)
  const ownDomain = normalizeCompetitorDomain(project.canonicalDomain)
  const competitorNames = readCompetitorNames(db, project.id)
  const competitorsFor = createRunCompetitorResolver(db, readStoredCompetitors(db, project.id),
    advanced ? readMarketCompetitorNames(db, project.id) : new Map())
  function competitors(version: string | null, execution: string | null, targets: string[]) {
    const { domains, aliases } = competitorsFor(version, execution,
      advanced ? { targets: new Set(targets), marketKey: filters.marketKey } : undefined)
    // Apply the writer's registrable-domain merge after selecting market pins.
    // Legacy hosts share one count, and other markets cannot lend their aliases.
    const identities = competitorWritesFromEntries(domains.map(domain => ({ domain, aliases: aliases.get(domain) ?? [] })))
      .filter(entry => entry.domain !== ownDomain)
    const resolver = compileCompetitiveSignalResolver(identities)
    const named = identities.map(({ domain }) => ({ domain, name: competitorNames.of(domain), targetKey: null }))
    return (answerText: string) => {
      const matches = new Set(resolver.resolve({ answerText }).mentionedCompetitorDomains)
      return named.map(identity => ({ ...identity, mentioned: matches.has(identity.domain) }))
    }
  }
  const resolvers = new Map<string, ReturnType<typeof competitors>>()
  const totals = new Counts()
  const groups = new Map<string, { query: string; provider: string; counts: Counts }>()

  // Select by query before loading prose. Batch the text and frozen attribution,
  // so even a wide history never materializes every answer in memory at once.
  const candidates = db.select({
    id: snapshots.id, tracked: queries.query, stored: snapshots.queryText,
  }).from(runs).innerJoin(snapshots, eq(snapshots.runId, runs.id))
    .leftJoin(versions, and(eq(versions.id, runs.measurementPlanVersionId), eq(versions.projectId, project.id)))
    .leftJoin(queries, and(eq(queries.id, snapshots.queryId), eq(queries.projectId, project.id)))
    .where(and(
      eq(runs.projectId, project.id), eq(runs.kind, RunKinds['answer-visibility']), notProbeRun(),
      inArray(runs.status, [RunStatuses.completed, RunStatuses.partial]),
      advanced ? eq(versions.schemaVersion, 2) : or(isNull(runs.measurementPlanVersionId), eq(versions.schemaVersion, 1)),
      cutoff ? gte(runs.createdAt, cutoff) : undefined,
      filters.provider ? eq(snapshots.provider, filters.provider) : undefined,
    )).orderBy(runs.createdAt, snapshots.id).all()
  const selected = new Map<string, string>()
  for (const row of candidates) {
    const query = row.stored?.trim() || row.tracked?.trim()
    if (!query || !normalizeQueryText(query).includes(contains)) continue
    if (!advanced && classify && classify(query) !== queryClass) continue
    selected.set(row.id, query)
  }
  const ids = [...selected.keys()]
  for (let start = 0; start < ids.length; start += 200) {
    const batch = db.select({
      id: snapshots.id, runId: snapshots.runId, provider: snapshots.provider, queryText: snapshots.queryText,
      answerText: snapshots.answerText, recommendedCompetitors: sql<string | null>`${snapshots.recommendedCompetitors}`,
      answerMentioned: snapshots.answerMentioned, mentionIdentity: snapshots.mentionIdentity,
      version: runs.measurementPlanVersionId, measurementExecutionId: snapshots.measurementExecutionId,
      wrongSubjectTargetKeys: advanced ? snapshots.wrongSubjectTargetKeys : sql<null>`null`, model: snapshots.model, location: snapshots.location,
      requestedContext: advanced ? snapshots.requestedContext : sql<null>`null`,
      supportedContext: advanced ? snapshots.supportedContext : sql<null>`null`,
      citationState: snapshots.citationState, retrievalStatus: snapshots.retrievalStatus,
      captureStatus: snapshots.captureStatus, citedUrls: advanced ? snapshots.citedUrls : sql<null>`null`,
      rawResponse: advanced ? sql<string | null>`case when ${snapshots.citedUrls} is null and ${snapshots.captureStatus} is null then ${snapshots.rawResponse} end`
        : sql<null>`null`,
    }).from(snapshots).innerJoin(runs, eq(runs.id, snapshots.runId))
      .where(inArray(snapshots.id, ids.slice(start, start + 200))).orderBy(runs.createdAt, snapshots.id).all()
    const attributed = advanced ? attribute(batch) : null
    for (const row of batch) {
      if (!row.answerText?.trim()) continue
      const observations: Observation[] = []
      if (attributed) {
        const attribution = attributed.get(row.id)
        if (attribution?.kind !== 'attributed') continue
        for (const target of attribution.measurement.targets) {
          if (target.queryClass !== queryClass || (filters.targetKey && target.targetKey !== filters.targetKey)
            || (filters.marketKey && !target.marketKeys.includes(filters.marketKey))) continue
          observations.push({ name: target.label, domain: null, targetKey: target.targetKey, mentioned: target.mentioned })
        }
        if (!observations.length) continue
      } else {
        observations.push({
          name: project.displayName || project.name, domain: ownHost, targetKey: null, mentioned: mentioned(row),
        })
      }
      const targets = observations.flatMap(item => item.targetKey === null ? [] : [item.targetKey])
      const key = JSON.stringify([row.version, row.measurementExecutionId, targets])
      let resolve = resolvers.get(key)
      if (!resolve) {
        resolve = competitors(row.version, row.measurementExecutionId, targets)
        resolvers.set(key, resolve)
      }
      const all = observations.concat(resolve(row.answerText))
      const prose = answerProseForMentions(row.answerText)
      const requestedMatch = requested !== null && matcherMatchesText(requested, prose)
      // Names extracted from list layouts can overlap tracked identities. Keep
      // them separate and verify that a stored name still occurs in the prose.
      const stored: unknown = parseJsonColumn(row.recommendedCompetitors, [])
      const recommendations = Array.isArray(stored) ? stored.filter((value): value is string => typeof value === 'string') : []
      const matches = matchedAliasKeys(compileBrandAliases(recommendations), prose)
      const names = new Map<string, string>()
      for (const name of recommendations) {
        const id = brandKeyFromText(name)
        if (matches.has(id) && !names.has(id)) names.set(id, name.trim())
      }
      const query = selected.get(row.id)!
      const groupKey = JSON.stringify([normalizeQueryText(query), row.provider])
      const group = groups.get(groupKey) ?? { query, provider: row.provider, counts: new Counts() }
      groups.set(groupKey, group)
      group.counts.add(all, names, requestedMatch)
      totals.add(all, names, requestedMatch)
    }
  }
  const { offset = 0, limit = 100 } = filters
  const rows = [...groups.values()].sort((a, b) => compareText(a.query, b.query) || compareText(a.provider, b.provider))
    .slice(offset, offset + limit).map(({ counts, ...row }) => ({ ...row, ...counts.result(filters.brand) }))
  return {
    project: name, queryClass, queryContains: filters.queryContains ?? null, provider: filters.provider ?? null,
    targetKey: filters.targetKey ?? null, marketKey: filters.marketKey ?? null, window,
    ...totals.result(filters.brand), rows, totalRows: groups.size,
    nextOffset: offset + limit < groups.size ? offset + limit : null,
  }
}

export async function answerMentionRoutes(app: FastifyInstance) {
  app.get<{ Params: { name: string }; Querystring: Record<string, unknown> }>('/projects/:name/answer-mentions', async request => {
    const raw = { ...request.query }
    for (const key of ['limit', 'offset']) {
      const value = raw[key]
      if (typeof value === 'string' && /^\d+$/.test(value)) raw[key] = Number(value)
    }
    const parsed = answerMentionsQuerySchema.safeParse(raw)
    if (!parsed.success) throw validationError('Invalid answer mention filters.', { issues: parsed.error.issues })
    return app.db.transaction(() => readMentions(app, request.params.name, parsed.data))
  })
}
