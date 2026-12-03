import crypto from 'node:crypto'
import { and, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { measurementPlans, measurementPlanVersions, queries, queryTopicMembers, queryTopics, type DatabaseClient } from '@canonry/canonry-db'
import {
  alreadyExists,
  findConfigTopicProblems,
  normalizeQueryText,
  normalizeQueryTopicDescription,
  normalizeQueryTopicName,
  notFound,
  queryTopicAssignmentsRequestSchema,
  queryTopicCreateRequestSchema,
  queryTopicNameKey,
  queryTopicUpdateRequestSchema,
  validationError,
  isReservedQueryTopicName,
  QUERY_TOPIC_SORT_ORDER_MAX,
  UNASSIGNED_TOPIC_NAME,
  type ConfigTopic,
  type ProjectConfigState,
  type QueryTopicReadFilter,
  type QueryTopicAssignmentsResultDto,
  type QueryTopicDeleteResultDto,
  type QueryTopicDto,
  type QueryTopicListDto,
  type QueryTopicRef,
} from '@canonry/canonry-contracts'
import type { ZodError } from 'zod'
import { auditFromRequest, resolveProject, writeAuditLog } from './helpers.js'

type Reader = Pick<DatabaseClient, 'select'>
type Writer = Pick<DatabaseClient, 'select' | 'insert' | 'update' | 'delete'>

type TopicRow = typeof queryTopics.$inferSelect

/** A project's topics in display order: `sortOrder`, then name. */
function readTopicRows(db: Reader, projectId: string): TopicRow[] {
  return db.select().from(queryTopics).where(eq(queryTopics.projectId, projectId)).all()
    .sort((a, b) => a.sortOrder - b.sortOrder || a.nameKey.localeCompare(b.nameKey))
}

/** Topic id by normalized query text. Includes members whose query is not tracked now. */
function readMemberTopicIds(db: Reader, projectId: string): Map<string, string> {
  const rows = db.select({ queryKey: queryTopicMembers.queryKey, topicId: queryTopicMembers.topicId })
    .from(queryTopicMembers).where(eq(queryTopicMembers.projectId, projectId)).all()
  return new Map(rows.map(row => [row.queryKey, row.topicId]))
}

/** Tracked queries sorted by text, so every topic read lists them in one order. */
function readTrackedQueries(db: Reader, projectId: string): Array<{ id: string; query: string }> {
  return db.select({ id: queries.id, query: queries.query }).from(queries).where(eq(queries.projectId, projectId)).all()
    .sort((a, b) => a.query.localeCompare(b.query))
}

function topicRef(row: Pick<TopicRow, 'id' | 'name'>): QueryTopicRef {
  return { id: row.id, name: row.name }
}

/**
 * The topic of every tracked query, by query row id, read through current
 * membership. A query with no topic is absent. The one read every by-topic
 * surface uses.
 */
export interface QueryTopicMembership {
  /** Topics in display order. */
  topics: TopicRow[]
  /** Topic id per tracked query id; absent = Unassigned. */
  topicIdByQueryId: Map<string, string>
  /**
   * Topic id per normalized query text, as recorded: a query no longer
   * tracked keeps its row (it applies again if the query is re-added).
   * Absent = Unassigned.
   */
  topicIdByKey: Map<string, string>
}

export function readQueryTopicMembership(db: Reader, projectId: string, tracked: ReadonlyArray<{ id: string; query: string }>): QueryTopicMembership {
  const topics = readTopicRows(db, projectId)
  const memberTopicIds = readMemberTopicIds(db, projectId)
  const topicIdByQueryId = new Map<string, string>()
  for (const query of tracked) {
    const topicId = memberTopicIds.get(normalizeQueryText(query.query))
    if (topicId !== undefined) topicIdByQueryId.set(query.id, topicId)
  }
  return { topics, topicIdByQueryId, topicIdByKey: memberTopicIds }
}

/** The topics with their tracked queries, as the list route, the export and the apply preview read them. */
function topicsWithQueries(db: Reader, projectId: string): { topics: Array<TopicRow & { queries: string[] }>; unassigned: string[] } {
  const tracked = readTrackedQueries(db, projectId)
  const { topics, topicIdByQueryId } = readQueryTopicMembership(db, projectId, tracked)
  const queriesByTopic = new Map(topics.map(topic => [topic.id, [] as string[]]))
  const unassigned: string[] = []
  for (const query of tracked) {
    const topicId = topicIdByQueryId.get(query.id)
    const list = topicId === undefined ? undefined : queriesByTopic.get(topicId)
    if (list) list.push(query.query)
    else unassigned.push(query.query)
  }
  return { topics: topics.map(topic => ({ ...topic, queries: queriesByTopic.get(topic.id) ?? [] })), unassigned }
}

function topicDto(topic: TopicRow & { queries: string[] }): QueryTopicDto {
  return {
    id: topic.id,
    name: topic.name,
    description: topic.description,
    sortOrder: topic.sortOrder,
    queries: topic.queries,
    createdAt: topic.createdAt,
    updatedAt: topic.updatedAt,
  }
}

export function readQueryTopicList(db: Reader, project: { id: string; name: string }): QueryTopicListDto {
  const { topics, unassigned } = topicsWithQueries(db, project.id)
  return { project: project.name, topics: topics.map(topicDto), unassigned }
}

/** Topics as the apply preview compares them. */
export function readConfigStateTopics(db: Reader, projectId: string): ProjectConfigState['topics'] {
  return topicsWithQueries(db, projectId).topics.map(topic => ({
    id: topic.id,
    name: topic.name,
    description: topic.description,
    sortOrder: topic.sortOrder,
    queries: topic.queries,
  }))
}

/**
 * `spec.topics` for an export, or `undefined` to leave the key out: a project
 * with no topics, and an Advanced portfolio (whose topics are not supported
 * yet and which an apply would refuse), export without one, so every export
 * still applies.
 */
export function exportConfigTopics(db: Reader, projectId: string): ConfigTopic[] | undefined {
  if (measuresAdvancedPortfolio(db, projectId)) return undefined
  const { topics } = topicsWithQueries(db, projectId)
  if (topics.length === 0) return undefined
  return topics.map(topic => ({
    name: topic.name,
    ...(topic.description !== null ? { description: topic.description } : {}),
    queries: topic.queries,
  }))
}

/**
 * Whether a project measures an Advanced portfolio: its active plan is a
 * schema v2 revision. A legacy v1 plan is read as Simple everywhere else
 * (query classes, analytics, competitor landscape), so topics treat it the
 * same way. An active plan whose version row is missing is treated as
 * Advanced, so topics stay out of a plan nobody can read.
 */
export function measuresAdvancedPortfolio(db: Reader, projectId: string): boolean {
  const pointer = db.select({ activeVersionId: measurementPlans.activeVersionId }).from(measurementPlans)
    .where(eq(measurementPlans.projectId, projectId)).get()
  if (!pointer) return false
  const version = db.select({ schemaVersion: measurementPlanVersions.schemaVersion }).from(measurementPlanVersions)
    .where(and(eq(measurementPlanVersions.projectId, projectId), eq(measurementPlanVersions.id, pointer.activeVersionId))).get()
  return version?.schemaVersion !== 1
}

/** Query topics are for Simple projects, legacy v1 portfolios included; an Advanced portfolio's queries come from its plan. */
export function assertTopicsSupported(db: Reader, project: { id: string; name: string }): void {
  if (measuresAdvancedPortfolio(db, project.id)) {
    throw validationError(
      `Query topics are available for Simple projects only. "${project.name}" measures a published Advanced plan, whose queries come from the plan; topics for Advanced portfolios are not supported yet.`,
      { project: project.name },
    )
  }
}

/** The refusal for `topic=` with nothing in it, shared by every read that takes it. */
export const EMPTY_TOPIC_MESSAGE = '"topic" must be a topic name or id, or "Unassigned"; omit it to read every query'

/**
 * The queries `topic=` narrows a stored-evidence read to: one topic's current
 * queries, or the Unassigned ones. `queryIds` places an answer whose query row
 * still exists. `hasKey` places anything else by normalized text through the
 * RECORDED membership: an answer whose row was removed, and a query-set
 * change. A query that left tracking keeps the topic it was in (Unassigned if
 * it had none), so the topics still partition whatever a read keeps of it.
 */
export interface QueryTopicScope {
  filter: QueryTopicReadFilter
  queryIds: Set<string>
  hasKey: (key: string) => boolean
}

export function readQueryTopicScope(
  db: Reader,
  projectId: string,
  ref: string,
  tracked: ReadonlyArray<{ id: string; query: string }>,
  membership: QueryTopicMembership,
): QueryTopicScope {
  const filter: QueryTopicReadFilter = isReservedQueryTopicName(ref)
    ? { topicId: null, name: UNASSIGNED_TOPIC_NAME, membership: 'current' }
    : (() => {
        const topic = resolveQueryTopic(db, projectId, ref)
        return { topicId: topic.id, name: topic.name, membership: 'current' }
      })()
  const members = tracked.filter(query => (membership.topicIdByQueryId.get(query.id) ?? null) === filter.topicId)
  return {
    filter,
    queryIds: new Set(members.map(query => query.id)),
    hasKey: key => (membership.topicIdByKey.get(key) ?? null) === filter.topicId,
  }
}

/** A topic by id, else by name (case and spacing ignored). */
export function resolveQueryTopic(db: Reader, projectId: string, ref: string): TopicRow {
  const byId = db.select().from(queryTopics).where(and(eq(queryTopics.projectId, projectId), eq(queryTopics.id, ref))).get()
  if (byId) return byId
  const byName = db.select().from(queryTopics).where(and(eq(queryTopics.projectId, projectId), eq(queryTopics.nameKey, queryTopicNameKey(ref)))).get()
  if (byName) return byName
  throw notFound('Topic', ref)
}

function assertNameFree(db: Reader, projectId: string, name: string, exceptTopicId?: string): void {
  const holder = db.select({ id: queryTopics.id, name: queryTopics.name }).from(queryTopics)
    .where(and(eq(queryTopics.projectId, projectId), eq(queryTopics.nameKey, queryTopicNameKey(name)))).get()
  if (holder && holder.id !== exceptTopicId) throw alreadyExists('Topic', holder.name)
}

/** After the last topic, capped at the bound: a topic created after one at the bound shares it (ties sort by name). */
function nextSortOrder(db: Reader, projectId: string): number {
  const rows = db.select({ sortOrder: queryTopics.sortOrder }).from(queryTopics).where(eq(queryTopics.projectId, projectId)).all()
  return Math.min(QUERY_TOPIC_SORT_ORDER_MAX, rows.reduce((max, row) => Math.max(max, row.sortOrder + 1), 0))
}

function invalidBody(error: ZodError, message: string): never {
  throw validationError(message, {
    issues: error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })),
  })
}

/** One tracked query whose topic an apply changed; topic names, `null` = Unassigned. */
export interface ConfigTopicAssignment {
  query: string
  from: string | null
  to: string | null
}

/**
 * Converge a project's topics on a `spec.topics` list inside the apply
 * transaction, after its queries are in place. Topics match by name (case and
 * spacing ignored) and keep their ids; unlisted topics are deleted. Every
 * tracked query takes the topic the spec lists it under, or none. A member
 * whose query is not tracked keeps its topic (so it rejoins if the query comes
 * back) unless that topic was deleted. Never touches a `queries` row.
 *
 * The list's order is the topics' display order. When the spec lists only
 * existing topics, in the order they display now, each keeps its stored
 * `sortOrder` (gaps and ties included), so applying an unchanged export
 * changes nothing; otherwise every topic takes its position in the list.
 *
 * `assignments` lists every tracked query whose topic changed, one per
 * membership key (the first tracked spelling), counted against membership as
 * it stood before the apply: a query whose topic the spec deletes counts.
 */
export function syncConfigTopics(
  tx: Writer,
  project: { id: string; name: string },
  specTopics: readonly ConfigTopic[],
  now: string,
): { added: string[]; removed: string[]; assignments: ConfigTopicAssignment[] } {
  const tracked = readTrackedQueries(tx, project.id)
  const problems = findConfigTopicProblems(specTopics, tracked.map(query => query.query))
  if (problems.length > 0) {
    throw validationError('Invalid project config', {
      issues: problems.map(problem => ({ path: ['spec', ...problem.path].join('.'), message: problem.message })),
    })
  }

  const existingRows = readTopicRows(tx, project.id)
  const existing = new Map(existingRows.map(row => [row.nameKey, row]))
  const membershipBefore = readMemberTopicIds(tx, project.id)
  const topicNameBefore = new Map(existingRows.map(row => [row.id, row.name]))

  const specKeys = specTopics.map(spec => queryTopicNameKey(normalizeQueryTopicName(spec.name)))
  const listedNow = existingRows.filter(row => specKeys.includes(row.nameKey)).map(row => row.nameKey)
  const keepSortOrder = listedNow.length === specKeys.length && listedNow.every((key, index) => key === specKeys[index])

  const desiredTopicIdByQueryKey = new Map<string, string>()
  const topicNameAfter = new Map<string, string>()
  const added: string[] = []
  specTopics.forEach((spec, index) => {
    const name = normalizeQueryTopicName(spec.name)
    const nameKey = specKeys[index]!
    const description = normalizeQueryTopicDescription(spec.description)
    let id: string
    const row = existing.get(nameKey)
    if (row) {
      id = row.id
      const sortOrder = keepSortOrder ? row.sortOrder : index
      if (row.name !== name || row.description !== description || row.sortOrder !== sortOrder) {
        tx.update(queryTopics).set({ name, description, sortOrder, updatedAt: now }).where(eq(queryTopics.id, row.id)).run()
      }
    } else {
      id = crypto.randomUUID()
      tx.insert(queryTopics).values({ id, projectId: project.id, name, nameKey, description, sortOrder: index, createdAt: now, updatedAt: now }).run()
      added.push(name)
    }
    topicNameAfter.set(id, name)
    // A query listed twice under one topic, in any case, is one membership.
    for (const query of spec.queries) desiredTopicIdByQueryKey.set(normalizeQueryText(query), id)
  })

  const removedRows = existingRows.filter(row => !topicNameAfter.has(row.id))
  if (removedRows.length > 0) {
    const removedIds = removedRows.map(row => row.id)
    tx.delete(queryTopicMembers).where(and(eq(queryTopicMembers.projectId, project.id), inArray(queryTopicMembers.topicId, removedIds))).run()
    tx.delete(queryTopics).where(and(eq(queryTopics.projectId, project.id), inArray(queryTopics.id, removedIds))).run()
  }

  // Deleting a topic above already returned its members to Unassigned, so
  // the writes compare against membership now and the count against before.
  const membershipNow = readMemberTopicIds(tx, project.id)
  const assignments: ConfigTopicAssignment[] = []
  const seen = new Set<string>()
  for (const query of tracked) {
    const key = normalizeQueryText(query.query)
    if (seen.has(key)) continue
    seen.add(key)
    const desired = desiredTopicIdByQueryKey.get(key)
    if (desired !== membershipNow.get(key)) {
      if (desired === undefined) {
        tx.delete(queryTopicMembers).where(and(eq(queryTopicMembers.projectId, project.id), eq(queryTopicMembers.queryKey, key))).run()
      } else {
        tx.insert(queryTopicMembers).values({ projectId: project.id, queryKey: key, topicId: desired, createdAt: now })
          .onConflictDoUpdate({ target: [queryTopicMembers.projectId, queryTopicMembers.queryKey], set: { topicId: desired, createdAt: now } })
          .run()
      }
    }
    const before = membershipBefore.get(key)
    if (desired !== before) {
      assignments.push({
        query: query.query,
        from: before === undefined ? null : topicNameBefore.get(before) ?? null,
        to: desired === undefined ? null : topicNameAfter.get(desired) ?? null,
      })
    }
  }
  return { added, removed: removedRows.map(row => row.name), assignments }
}

export async function queryTopicRoutes(app: FastifyInstance) {
  // GET /projects/:name/topics
  app.get<{ Params: { name: string } }>('/projects/:name/topics', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    return reply.send(readQueryTopicList(app.db, project))
  })

  // POST /projects/:name/topics — create one topic
  app.post<{ Params: { name: string }; Body: unknown }>('/projects/:name/topics', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = queryTopicCreateRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) invalidBody(parsed.error, 'Invalid topic')
    const name = normalizeQueryTopicName(parsed.data.name)
    const description = normalizeQueryTopicDescription(parsed.data.description)
    const now = new Date().toISOString()
    const id = crypto.randomUUID()
    app.db.transaction((tx) => {
      assertTopicsSupported(tx, project)
      assertNameFree(tx, project.id, name)
      tx.insert(queryTopics).values({
        id, projectId: project.id, name, nameKey: queryTopicNameKey(name), description,
        sortOrder: nextSortOrder(tx, project.id), createdAt: now, updatedAt: now,
      }).run()
      writeAuditLog(tx, auditFromRequest(request, {
        projectId: project.id, actor: 'api', action: 'query-topic.created', entityType: 'query-topic', entityId: id,
        diff: { name, description },
      }))
    }, { behavior: 'immediate' })
    const created = readQueryTopicList(app.db, project).topics.find(topic => topic.id === id)!
    return reply.status(201).send(created)
  })

  // PATCH /projects/:name/topics/:topic — rename, describe or reorder one topic
  app.patch<{ Params: { name: string; topic: string }; Body: unknown }>('/projects/:name/topics/:topic', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = queryTopicUpdateRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) invalidBody(parsed.error, 'Invalid topic update')
    const now = new Date().toISOString()
    let topicId = ''
    app.db.transaction((tx) => {
      assertTopicsSupported(tx, project)
      const row = resolveQueryTopic(tx, project.id, request.params.topic)
      topicId = row.id
      const name = parsed.data.name === undefined ? row.name : normalizeQueryTopicName(parsed.data.name)
      if (parsed.data.name !== undefined) assertNameFree(tx, project.id, name, row.id)
      const description = parsed.data.description === undefined ? row.description : normalizeQueryTopicDescription(parsed.data.description)
      const sortOrder = parsed.data.sortOrder ?? row.sortOrder
      if (name === row.name && description === row.description && sortOrder === row.sortOrder) return
      tx.update(queryTopics).set({ name, nameKey: queryTopicNameKey(name), description, sortOrder, updatedAt: now })
        .where(eq(queryTopics.id, row.id)).run()
      writeAuditLog(tx, auditFromRequest(request, {
        projectId: project.id, actor: 'api', action: 'query-topic.updated', entityType: 'query-topic', entityId: row.id,
        diff: {
          before: { name: row.name, description: row.description, sortOrder: row.sortOrder },
          after: { name, description, sortOrder },
        },
      }))
    }, { behavior: 'immediate' })
    return reply.send(readQueryTopicList(app.db, project).topics.find(topic => topic.id === topicId)!)
  })

  // DELETE /projects/:name/topics/:topic — its queries return to Unassigned
  app.delete<{ Params: { name: string; topic: string } }>('/projects/:name/topics/:topic', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    let result: QueryTopicDeleteResultDto | undefined
    app.db.transaction((tx) => {
      // Deleting is allowed on an Advanced portfolio too: it only clears topics
      // a project kept from before its plan was published.
      const row = resolveQueryTopic(tx, project.id, request.params.topic)
      const unassigned = topicsWithQueries(tx, project.id).topics.find(topic => topic.id === row.id)?.queries ?? []
      tx.delete(queryTopicMembers).where(and(eq(queryTopicMembers.projectId, project.id), eq(queryTopicMembers.topicId, row.id))).run()
      tx.delete(queryTopics).where(eq(queryTopics.id, row.id)).run()
      writeAuditLog(tx, auditFromRequest(request, {
        projectId: project.id, actor: 'api', action: 'query-topic.deleted', entityType: 'query-topic', entityId: row.id,
        diff: { name: row.name, unassigned },
      }))
      result = { project: project.name, deleted: topicRef(row), unassigned }
    }, { behavior: 'immediate' })
    return reply.send(result!)
  })

  // PUT /projects/:name/topic-assignments — set (or clear) the topic of tracked queries
  app.put<{ Params: { name: string }; Body: unknown }>('/projects/:name/topic-assignments', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = queryTopicAssignmentsRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) invalidBody(parsed.error, 'Invalid topic assignment')
    const now = new Date().toISOString()
    let result: QueryTopicAssignmentsResultDto | undefined
    app.db.transaction((tx) => {
      assertTopicsSupported(tx, project)
      const target = parsed.data.topic === null ? null : resolveQueryTopic(tx, project.id, parsed.data.topic)
      const tracked = readTrackedQueries(tx, project.id)
      const trackedTextByKey = new Map<string, string>()
      for (const query of tracked) {
        const key = normalizeQueryText(query.query)
        if (!trackedTextByKey.has(key)) trackedTextByKey.set(key, query.query)
      }
      const requestedKeys = [...new Set(parsed.data.queries.map(normalizeQueryText))]
      const unknown = parsed.data.queries.filter(query => !trackedTextByKey.has(normalizeQueryText(query)))
      if (unknown.length > 0) {
        throw validationError(`Not tracked by "${project.name}": ${unknown.map(query => `"${query}"`).join(', ')}. Add a query before giving it a topic.`, { untrackedQueries: unknown })
      }
      const topicsById = new Map(readTopicRows(tx, project.id).map(row => [row.id, row]))
      const current = readMemberTopicIds(tx, project.id)
      const changed: QueryTopicAssignmentsResultDto['changed'] = []
      const unchanged: string[] = []
      for (const key of requestedKeys) {
        const query = trackedTextByKey.get(key)!
        const fromId = current.get(key)
        const fromRow = fromId === undefined ? undefined : topicsById.get(fromId)
        if ((fromId ?? null) === (target?.id ?? null)) {
          unchanged.push(query)
          continue
        }
        if (target === null) {
          tx.delete(queryTopicMembers).where(and(eq(queryTopicMembers.projectId, project.id), eq(queryTopicMembers.queryKey, key))).run()
        } else {
          tx.insert(queryTopicMembers).values({ projectId: project.id, queryKey: key, topicId: target.id, createdAt: now })
            .onConflictDoUpdate({ target: [queryTopicMembers.projectId, queryTopicMembers.queryKey], set: { topicId: target.id, createdAt: now } })
            .run()
        }
        changed.push({ query, from: fromRow ? topicRef(fromRow) : null })
      }
      if (changed.length > 0) {
        writeAuditLog(tx, auditFromRequest(request, {
          projectId: project.id,
          actor: 'api',
          action: target === null ? 'query-topic.unassigned' : 'query-topic.assigned',
          entityType: 'query-topic',
          entityId: target?.id ?? null,
          diff: { topic: target?.name ?? null, changed: changed.map(entry => ({ query: entry.query, from: entry.from?.name ?? null })) },
        }))
      }
      result = { project: project.name, topic: target === null ? null : topicRef(target), changed, unchanged }
    }, { behavior: 'immediate' })
    return reply.send(result!)
  })
}
