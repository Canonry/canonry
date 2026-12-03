import { z } from 'zod'
import { normalizeIdentityText, normalizeQueryText } from './query-normalize.js'

/**
 * QUERY TOPICS.
 *
 * Operator-chosen groups of a Simple project's tracked queries ("Mental
 * health", "Primary care"), so reports and agents can read mention and citation
 * rates per topic. Topics are manual: nothing assigns one automatically.
 *
 * - A query belongs to at most one topic. Queries without one read as
 *   Unassigned, a reserved name no topic may take.
 * - Membership is keyed by `normalizeQueryText`, the identity the versioned
 *   query basket uses, so a query removed and added again keeps its topic.
 * - Topic names are unique per project by `queryTopicNameKey` (case and
 *   spacing ignored).
 * - Reads use CURRENT membership: a topic's history is how the queries in it
 *   today performed in the past. Every by-topic read says so
 *   (`membership: 'current'`).
 *
 * Advanced portfolios are not supported yet: their queries come from plan
 * patterns inside immutable plan versions, so their topics belong there.
 */

/** The row every by-topic read gives to tracked queries with no topic. */
export const UNASSIGNED_TOPIC_NAME = 'Unassigned'

/**
 * The topic a stored-evidence read was narrowed to (`topic=`): every figure in
 * that read covers the topic's current queries only.
 */
export const queryTopicReadFilterSchema = z.object({
  /** The topic's id; `null` when the read covers the Unassigned queries. */
  topicId: z.string().nullable(),
  name: z.string(),
  /** Always `current`: the filter selects the topic's queries as they are now. */
  membership: z.literal('current'),
})
export type QueryTopicReadFilter = z.infer<typeof queryTopicReadFilterSchema>
/** Longest topic name, in characters after trimming. */
export const QUERY_TOPIC_NAME_MAX_LENGTH = 100
/** Longest topic description, in characters after trimming. */
export const QUERY_TOPIC_DESCRIPTION_MAX_LENGTH = 500
/**
 * Highest topic `sortOrder`. A new topic goes after the last one, so without a
 * bound one large value would push every later topic past what a number holds
 * exactly. A topic created after one at the bound shares it; ties sort by name.
 */
export const QUERY_TOPIC_SORT_ORDER_MAX = 1_000_000

/** The stored spelling of a topic name: trimmed, internal whitespace collapsed. */
export function normalizeQueryTopicName(name: string): string {
  return name.trim().replace(/\s+/g, ' ')
}

/** The identity two topic names share when they differ only in case or spacing. */
export function queryTopicNameKey(name: string): string {
  return normalizeIdentityText(name)
}

/** Whether a name is the reserved Unassigned row's. */
export function isReservedQueryTopicName(name: string): boolean {
  return queryTopicNameKey(name) === queryTopicNameKey(UNASSIGNED_TOPIC_NAME)
}

/**
 * A topic name as every write surface accepts it. Checked on its stored
 * spelling (`normalizeQueryTopicName`), which the writer stores; no transform,
 * so the API documents the field as the plain string a caller sends.
 */
export const queryTopicNameSchema = z.string()
  .min(1, 'Topic name must not be empty')
  .refine(name => normalizeQueryTopicName(name).length > 0, 'Topic name must not be empty')
  .refine(
    name => normalizeQueryTopicName(name).length <= QUERY_TOPIC_NAME_MAX_LENGTH,
    `Topic name must be at most ${QUERY_TOPIC_NAME_MAX_LENGTH} characters`,
  )
  .refine(name => !isReservedQueryTopicName(name), {
    message: `"${UNASSIGNED_TOPIC_NAME}" is reserved for queries without a topic`,
  })

/** A description as a caller sends it; the writer stores it trimmed, and blank as none. */
/** A topic's position in topic lists: a whole number from 0 to {@link QUERY_TOPIC_SORT_ORDER_MAX}. */
export const queryTopicSortOrderSchema = z.number().int()
  .min(0, `Topic sortOrder must be between 0 and ${QUERY_TOPIC_SORT_ORDER_MAX}`)
  .max(QUERY_TOPIC_SORT_ORDER_MAX, `Topic sortOrder must be between 0 and ${QUERY_TOPIC_SORT_ORDER_MAX}`)

export const queryTopicDescriptionSchema = z.string().refine(
  value => value.trim().length <= QUERY_TOPIC_DESCRIPTION_MAX_LENGTH,
  `Topic description must be at most ${QUERY_TOPIC_DESCRIPTION_MAX_LENGTH} characters`,
)

/** The stored form of a description: trimmed, and `null` when blank or absent. */
export function normalizeQueryTopicDescription(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? ''
  return trimmed.length > 0 ? trimmed : null
}

export const queryTopicDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  /** Position in topic lists and by-topic reads (ascending; ties by name). */
  sortOrder: z.number().int(),
  /** The tracked queries in this topic now, by their current text, sorted by text. */
  queries: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type QueryTopicDto = z.infer<typeof queryTopicDtoSchema>

export const queryTopicListDtoSchema = z.object({
  project: z.string(),
  topics: z.array(queryTopicDtoSchema),
  /** Tracked queries with no topic, sorted by text. */
  unassigned: z.array(z.string()),
})
export type QueryTopicListDto = z.infer<typeof queryTopicListDtoSchema>

export const queryTopicCreateRequestSchema = z.object({
  name: queryTopicNameSchema,
  description: queryTopicDescriptionSchema.optional(),
})
export type QueryTopicCreateRequest = z.infer<typeof queryTopicCreateRequestSchema>

export const queryTopicUpdateRequestSchema = z.object({
  name: queryTopicNameSchema.optional(),
  /** `null` or a blank string clears the description. */
  description: queryTopicDescriptionSchema.nullable().optional(),
  sortOrder: queryTopicSortOrderSchema.optional(),
}).refine(body => body.name !== undefined || body.description !== undefined || body.sortOrder !== undefined, {
  message: 'Provide at least one of "name", "description" or "sortOrder"',
})
export type QueryTopicUpdateRequest = z.infer<typeof queryTopicUpdateRequestSchema>

/**
 * Set the topic of some tracked queries. `topic` names a topic (its id or its
 * name) or is `null` to return the queries to Unassigned. A query already in
 * another topic moves: a query belongs to at most one.
 */
export const queryTopicAssignmentsRequestSchema = z.object({
  topic: z.string().min(1).nullable(),
  queries: z.array(z.string().min(1)).min(1, '"queries" must list at least one tracked query'),
})
export type QueryTopicAssignmentsRequest = z.infer<typeof queryTopicAssignmentsRequestSchema>

export const queryTopicRefSchema = z.object({ id: z.string(), name: z.string() })
export type QueryTopicRef = z.infer<typeof queryTopicRefSchema>

export const queryTopicAssignmentsResultDtoSchema = z.object({
  project: z.string(),
  /** The topic the queries are in now; `null` when they were unassigned. */
  topic: queryTopicRefSchema.nullable(),
  /** Queries whose topic changed, with the topic each left (`null` = Unassigned). */
  changed: z.array(z.object({ query: z.string(), from: queryTopicRefSchema.nullable() })),
  /** Queries that were already where the request put them. */
  unchanged: z.array(z.string()),
})
export type QueryTopicAssignmentsResultDto = z.infer<typeof queryTopicAssignmentsResultDtoSchema>

export const queryTopicDeleteResultDtoSchema = z.object({
  project: z.string(),
  deleted: queryTopicRefSchema,
  /** The tracked queries the topic held, now Unassigned. Their answers and history are untouched. */
  unassigned: z.array(z.string()),
})
export type QueryTopicDeleteResultDto = z.infer<typeof queryTopicDeleteResultDtoSchema>

// ── Config as code ──────────────────────────────────────────────────────────

/**
 * One `spec.topics` entry. `queries` reference tracked queries by text (case
 * and surrounding whitespace ignored); each must be in the project's query set.
 */
export const configTopicSchema = z.object({
  name: queryTopicNameSchema,
  description: queryTopicDescriptionSchema.optional(),
  queries: z.array(z.string().min(1)).optional().default([]),
})
export type ConfigTopic = z.infer<typeof configTopicSchema>

export interface ConfigTopicProblem {
  /** Path under `spec`, e.g. `['topics', 1, 'queries', 0]`. */
  path: Array<string | number>
  message: string
}

/**
 * The rules a `spec.topics` list must meet on its own and against a query set:
 * names unique (case and spacing ignored), no query under two topics, and,
 * when `trackedQueries` is given, every topic query one of them. Queries match
 * by `normalizeQueryText`, as `spec.queries` reconciles them, so a query
 * repeated under one topic, in any case, is one query, as a repeat in
 * `spec.queries` is: a project tracking "Root canal" and "root canal" exports
 * both under their topic, and that export applies. Pure, so apply and export
 * check the same rules.
 */
export function findConfigTopicProblems(
  topics: ReadonlyArray<{ name: string; queries?: readonly string[] }>,
  trackedQueries?: readonly string[],
): ConfigTopicProblem[] {
  const problems: ConfigTopicProblem[] = []
  const tracked = trackedQueries ? new Set(trackedQueries.map(normalizeQueryText)) : null
  const topicByName = new Map<string, string>()
  const topicByQuery = new Map<string, { index: number; name: string }>()
  topics.forEach((topic, topicIndex) => {
    const nameKey = queryTopicNameKey(topic.name)
    const sameName = topicByName.get(nameKey)
    if (sameName !== undefined) {
      problems.push({ path: ['topics', topicIndex, 'name'], message: `Topic "${topic.name}" is listed twice (as "${sameName}" too)` })
    } else {
      topicByName.set(nameKey, topic.name)
    }
    ;(topic.queries ?? []).forEach((query, queryIndex) => {
      const key = normalizeQueryText(query)
      const path = ['topics', topicIndex, 'queries', queryIndex]
      if (tracked !== null && !tracked.has(key)) {
        problems.push({ path, message: `Topic "${topic.name}" lists "${query}", which is not one of the project's queries` })
        return
      }
      const owner = topicByQuery.get(key)
      if (owner === undefined) {
        topicByQuery.set(key, { index: topicIndex, name: topic.name })
      } else if (owner.index !== topicIndex) {
        problems.push({ path, message: `"${query}" is listed under two topics ("${owner.name}" and "${topic.name}"); a query belongs to at most one` })
      }
    })
  })
  return problems
}
