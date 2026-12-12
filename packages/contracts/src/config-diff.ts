import { z } from 'zod'
import { calendarRecurrenceSchema } from './schedule.js'
import { locationContextSchema, providerModelsSchema } from './provider.js'
import { providerDispatchModesSchema } from './provider-batch.js'
import { configSourceSchema } from './project.js'
import { normalizeQueryText } from './query-normalize.js'
import { measurementConfigSchema } from './measurement.js'

function fieldChangeSchema<T extends z.ZodTypeAny>(schema: T) {
  return z.object({ before: schema.nullable(), after: schema.nullable() })
}

const projectFieldsStateSchema = z.object({
  displayName: z.string().optional(),
  canonicalDomain: z.string().optional(),
  ownedDomains: z.array(z.string()).optional(),
  ownedUrlPrefixes: z.array(z.string()).optional(),
  aliases: z.array(z.string()).optional(),
  qualifiedAliases: z.array(z.string()).optional(),
  country: z.string().optional(),
  language: z.string().optional(),
  labels: z.record(z.string(), z.string()).optional(),
  providers: z.array(z.string()).optional(),
  providerModels: providerModelsSchema.optional(),
  providerDispatchModes: providerDispatchModesSchema.optional(),
  'measurement.marketingHosts': measurementConfigSchema.shape.marketingHosts.optional(),
  'measurement.brandTerms': measurementConfigSchema.shape.brandTerms.optional(),
  'measurement.leadEventNames': measurementConfigSchema.shape.leadEventNames.optional(),
  'measurement.countKeyEvents': z.boolean().optional(),
  locations: z.array(locationContextSchema).optional(),
  defaultLocation: z.string().nullable().optional(),
  autoExtractBacklinks: z.boolean().optional(),
  negativeReviewMaxStars: z.number().int().nullable().optional(),
  siteAuditMaxPages: z.number().int().nullable().optional(),
  siteAuditDomains: z.array(z.string()).optional(),
  competitorAutoAliases: z.enum(['off', 'preview', 'apply']).optional(),
  configSource: configSourceSchema.optional(),
}).strict()

const projectFieldsChangeSchema = z.object({
  displayName: fieldChangeSchema(z.string()).optional(),
  canonicalDomain: fieldChangeSchema(z.string()).optional(),
  ownedDomains: fieldChangeSchema(z.array(z.string())).optional(),
  ownedUrlPrefixes: fieldChangeSchema(z.array(z.string())).optional(),
  aliases: fieldChangeSchema(z.array(z.string())).optional(),
  qualifiedAliases: fieldChangeSchema(z.array(z.string())).optional(),
  country: fieldChangeSchema(z.string()).optional(),
  language: fieldChangeSchema(z.string()).optional(),
  labels: fieldChangeSchema(z.record(z.string(), z.string())).optional(),
  providers: fieldChangeSchema(z.array(z.string())).optional(),
  providerModels: fieldChangeSchema(providerModelsSchema).optional(),
  providerDispatchModes: fieldChangeSchema(providerDispatchModesSchema).optional(),
  'measurement.marketingHosts': fieldChangeSchema(measurementConfigSchema.shape.marketingHosts).optional(),
  'measurement.brandTerms': fieldChangeSchema(measurementConfigSchema.shape.brandTerms).optional(),
  'measurement.leadEventNames': fieldChangeSchema(measurementConfigSchema.shape.leadEventNames).optional(),
  'measurement.countKeyEvents': fieldChangeSchema(z.boolean()).optional(),
  locations: fieldChangeSchema(z.array(locationContextSchema)).optional(),
  defaultLocation: fieldChangeSchema(z.string()).optional(),
  autoExtractBacklinks: fieldChangeSchema(z.boolean()).optional(),
  negativeReviewMaxStars: fieldChangeSchema(z.number().int()).optional(),
  siteAuditMaxPages: fieldChangeSchema(z.number().int().nullable()).optional(),
  siteAuditDomains: fieldChangeSchema(z.array(z.string())).optional(),
  competitorAutoAliases: fieldChangeSchema(z.enum(['off', 'preview', 'apply'])).optional(),
  configSource: fieldChangeSchema(configSourceSchema).optional(),
}).strict()

const scheduleStateSchema = z.object({
  cron: z.string().optional(),
  preset: z.string().optional(),
  recurrence: calendarRecurrenceSchema.optional(),
  timezone: z.string(),
  providers: z.array(z.string()),
  enabled: z.boolean(),
}).strict()

const droppedAliasSchema = z.object({
  domain: z.string(),
  alias: z.string(),
  reason: z.enum(['too-long', 'too-short', 'project-brand', 'other-competitor', 'market-competitor', 'claimed-by-alias']),
  conflictsWith: z.string().optional(),
  conflictingName: z.string().optional(),
  markets: z.array(z.string()).optional(),
}).strict()

const configStateNotificationSchema = z.object({
  id: z.string(),
  url: z.string().optional(),
  urlHost: z.string(),
  events: z.array(z.string()),
  enabled: z.boolean(),
  source: z.string().optional(),
})

const configStateTopicSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  sortOrder: z.number().int(),
  /** The tracked queries in the topic, by current text. */
  queries: z.array(z.string()),
})

export const projectConfigStateSchema = z.object({
  project: z.object({ id: z.string(), name: z.string() }),
  configRevision: z.number().int(),
  fields: projectFieldsStateSchema,
  queries: z.array(z.object({ id: z.string(), text: z.string() })),
  competitors: z.array(z.object({ id: z.string(), domain: z.string(), aliases: z.array(z.string()) })),
  topics: z.array(configStateTopicSchema),
  schedule: scheduleStateSchema.nullable(),
  notifications: z.array(configStateNotificationSchema),
  managed: z.object({ queries: z.boolean(), competitors: z.boolean(), topics: z.boolean(), schedule: z.boolean(), notifications: z.boolean() }),
  detachedSnapshotCount: z.number().int().nonnegative(),
})

export type ProjectConfigState = z.infer<typeof projectConfigStateSchema>

const notificationAddedSchema = z.object({ urlHost: z.string(), events: z.array(z.string()) })
const notificationRemovedSchema = notificationAddedSchema.extend({ id: z.string() })
const notificationKeptSchema = z.object({
  id: z.string(),
  urlHost: z.string(),
  urlChanged: z.boolean(),
  eventsBefore: z.array(z.string()),
  eventsAfter: z.array(z.string()),
})

export const applyPreviewDtoSchema = z.object({
  project: z.object({ id: z.string().nullable(), name: z.string() }),
  action: z.enum(['create', 'update', 'none']),
  changed: z.boolean(),
  configRevision: z.object({ before: z.number().int().nullable(), after: z.number().int() }),
  fields: projectFieldsChangeSchema,
  queries: z.object({
    managed: z.boolean(),
    added: z.array(z.string()),
    removed: z.array(z.string()),
    /**
     * Stored queries that differ from a kept query only in case or spaces:
     * apply merges each into that query, snapshots included. `into` names the
     * kept query by its stored spelling, the same text `respelled.from` uses
     * when apply also changes it, so an entry never names one spelling twice.
     * Optional so a newer client reads an older API.
     */
    merged: z.array(z.object({ query: z.string(), into: z.string() })).optional(),
    /** Kept queries whose stored spelling apply changes to the one the spec lists. Optional, as `merged`. */
    respelled: z.array(z.object({ from: z.string(), to: z.string() })).optional(),
    unchangedCount: z.number().int().nonnegative(),
    snapshotsDetached: z.number().int().nonnegative(),
  }),
  competitors: z.object({
    managed: z.boolean(),
    added: z.array(z.string()),
    removed: z.array(z.string()),
    aliasChanges: z.array(z.object({ domain: z.string(), before: z.array(z.string()), after: z.array(z.string()) })),
    droppedAliases: z.array(droppedAliasSchema),
  }),
  /**
   * Topic changes. `added`, `removed` and `changed` move only when the spec
   * manages topics (`managed`). `assignments` lists every tracked query whose
   * topic changes (`null` = Unassigned), managed or not: a query the apply adds
   * back rejoins the topic it had. Topic changes never touch query rows.
   */
  topics: z.object({
    managed: z.boolean(),
    added: z.array(z.string()),
    removed: z.array(z.string()),
    changed: z.array(z.object({
      name: z.string(),
      before: z.object({ name: z.string(), description: z.string().nullable(), sortOrder: z.number().int() }),
      after: z.object({ name: z.string(), description: z.string().nullable(), sortOrder: z.number().int() }),
    })),
    assignments: z.array(z.object({ query: z.string(), from: z.string().nullable(), to: z.string().nullable() })),
  }),
  schedule: z.object({
    managed: z.boolean(),
    action: z.enum(['create', 'update', 'delete', 'none']),
    before: scheduleStateSchema.nullable(),
    after: scheduleStateSchema.nullable(),
  }),
  notifications: z.object({
    managed: z.boolean(),
    added: z.array(notificationAddedSchema),
    removed: z.array(notificationRemovedSchema),
    kept: z.array(notificationKeptSchema),
    secretsRotated: z.number().int().nonnegative(),
  }),
  effects: z.array(z.enum([
    'mention-backfill',
    'competitor-rescore',
    'competitor-auto-alias-rescan',
    'schedule-reload',
    'gsc-property-update',
  ])),
})

export type ApplyPreviewDto = z.infer<typeof applyPreviewDtoSchema>

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function queryDiff(before: ProjectConfigState | null, after: ProjectConfigState): ApplyPreviewDto['queries'] {
  if (!after.managed.queries) {
    return { managed: false, added: [], removed: [], merged: [], respelled: [], unchangedCount: 0, snapshotsDetached: 0 }
  }
  // Rows, not texts: two stored spellings of one query are two rows, and a
  // text-keyed map would fold them into one and hide the merge apply makes.
  const beforeRows = before?.queries ?? []
  const beforeKeys = new Set(beforeRows.map(row => normalizeQueryText(row.text)))
  const afterIds = new Map(after.queries.map(row => [row.id, row.text]))
  const afterKeys = new Set(after.queries.map(row => normalizeQueryText(row.text)))
  // Each query apply keeps, by key, named by its stored spelling: a dropped row
  // of that key merges into it. Its new spelling, if any, is in `respelled`.
  const beforeText = new Map(beforeRows.map(row => [row.id, row.text]))
  const keptByKey = new Map(after.queries.flatMap(row => {
    const stored = beforeText.get(row.id)
    return stored === undefined ? [] : [[normalizeQueryText(stored), stored] as const]
  }))
  const dropped = beforeRows.filter(row => !afterIds.has(row.id))
  const merged = dropped.flatMap(row => {
    const into = keptByKey.get(normalizeQueryText(row.text))
    return into === undefined ? [] : [{ query: row.text, into }]
  })
  // One entry per query: the first spelling of each key not stored before.
  const added: string[] = []
  const addedKeys = new Set<string>()
  for (const row of after.queries) {
    const key = normalizeQueryText(row.text)
    if (beforeKeys.has(key) || addedKeys.has(key)) continue
    addedKeys.add(key)
    added.push(row.text)
  }
  return {
    managed: true,
    added,
    removed: dropped.filter(row => !afterKeys.has(normalizeQueryText(row.text))).map(row => row.text),
    merged,
    respelled: beforeRows.flatMap(row => {
      const text = afterIds.get(row.id)
      return text === undefined || text === row.text ? [] : [{ from: row.text, to: text }]
    }),
    unchangedCount: [...afterKeys].filter(key => beforeKeys.has(key)).length,
    snapshotsDetached: Math.max(0, after.detachedSnapshotCount - (before?.detachedSnapshotCount ?? 0)),
  }
}

function competitorDiff(before: ProjectConfigState | null, after: ProjectConfigState, droppedAliases: ApplyPreviewDto['competitors']['droppedAliases']): ApplyPreviewDto['competitors'] {
  const beforeByDomain = new Map((before?.competitors ?? []).map(row => [row.domain, row]))
  const afterByDomain = new Map(after.competitors.map(row => [row.domain, row]))
  const aliasChanges: ApplyPreviewDto['competitors']['aliasChanges'] = []
  for (const [domain, row] of afterByDomain) {
    const previous = beforeByDomain.get(domain)
    if (previous && !sameValue(previous.aliases, row.aliases)) {
      aliasChanges.push({ domain, before: previous.aliases, after: row.aliases })
    }
  }
  return {
    managed: after.managed.competitors,
    added: [...afterByDomain.entries()].filter(([domain]) => !beforeByDomain.has(domain)).map(([, row]) => row.domain),
    removed: [...beforeByDomain.entries()].filter(([domain]) => !afterByDomain.has(domain)).map(([, row]) => row.domain),
    aliasChanges,
    droppedAliases,
  }
}

function topicDiff(before: ProjectConfigState | null, after: ProjectConfigState): ApplyPreviewDto['topics'] {
  const beforeTopics = before?.topics ?? []
  const beforeById = new Map(beforeTopics.map(topic => [topic.id, topic]))
  const afterById = new Map(after.topics.map(topic => [topic.id, topic]))
  const changed: ApplyPreviewDto['topics']['changed'] = []
  for (const [id, topic] of afterById) {
    const previous = beforeById.get(id)
    if (previous && (previous.name !== topic.name || previous.description !== topic.description || previous.sortOrder !== topic.sortOrder)) {
      changed.push({
        name: topic.name,
        before: { name: previous.name, description: previous.description, sortOrder: previous.sortOrder },
        after: { name: topic.name, description: topic.description, sortOrder: topic.sortOrder },
      })
    }
  }
  // A query's topic before and after, by normalized text and topic id, so a
  // topic renamed in place is not read as a move.
  const topicOf = (topics: ProjectConfigState['topics']) => {
    const byKey = new Map<string, { id: string; name: string }>()
    for (const topic of topics) {
      for (const query of topic.queries) byKey.set(normalizeQueryText(query), { id: topic.id, name: topic.name })
    }
    return byKey
  }
  const beforeTopicOf = topicOf(beforeTopics)
  const afterTopicOf = topicOf(after.topics)
  const assignments: ApplyPreviewDto['topics']['assignments'] = []
  const seen = new Set<string>()
  for (const query of after.queries) {
    const key = normalizeQueryText(query.text)
    if (seen.has(key)) continue
    seen.add(key)
    const from = beforeTopicOf.get(key) ?? null
    const to = afterTopicOf.get(key) ?? null
    if ((from?.id ?? null) !== (to?.id ?? null)) assignments.push({ query: query.text, from: from?.name ?? null, to: to?.name ?? null })
  }
  return {
    managed: after.managed.topics,
    added: [...afterById.values()].filter(topic => !beforeById.has(topic.id)).map(topic => topic.name),
    removed: beforeTopics.filter(topic => !afterById.has(topic.id)).map(topic => topic.name),
    changed,
    assignments,
  }
}

function scheduleDiff(before: ProjectConfigState | null, after: ProjectConfigState): ApplyPreviewDto['schedule'] {
  const previous = before?.schedule ?? null
  const next = after.schedule ?? null
  let action: ApplyPreviewDto['schedule']['action'] = 'none'
  if (previous === null && next !== null) action = 'create'
  else if (previous !== null && next === null) action = 'delete'
  else if (!sameValue(previous, next)) action = 'update'
  return { managed: after.managed.schedule, action, before: previous, after: next }
}

function notificationDiff(before: ProjectConfigState | null, after: ProjectConfigState): ApplyPreviewDto['notifications'] {
  if (!after.managed.notifications) {
    return { managed: false, added: [], removed: [], kept: [], secretsRotated: 0 }
  }
  const beforeById = new Map((before?.notifications ?? []).map(row => [row.id, row]))
  const afterById = new Map(after.notifications.map(row => [row.id, row]))
  const kept: ApplyPreviewDto['notifications']['kept'] = []
  for (const [id, row] of afterById) {
    const previous = beforeById.get(id)
    if (previous && (!sameValue(previous.events, row.events) || !sameValue(previous.url, row.url))) {
      kept.push({
        id,
        urlHost: row.urlHost,
        urlChanged: !sameValue(previous.url, row.url),
        eventsBefore: previous.events,
        eventsAfter: row.events,
      })
    }
  }
  return {
    managed: true,
    added: [...afterById.entries()].filter(([id]) => !beforeById.has(id)).map(([, row]) => ({ urlHost: row.urlHost, events: row.events })),
    removed: [...beforeById.entries()].filter(([id]) => !afterById.has(id)).map(([id, row]) => ({ id, urlHost: row.urlHost, events: row.events })),
    kept,
    secretsRotated: [...afterById.keys()].filter(id => !beforeById.has(id)).length,
  }
}

export interface ConfigDiffOptions {
  droppedAliases?: ApplyPreviewDto['competitors']['droppedAliases']
  effects?: ApplyPreviewDto['effects']
}

export function diffProjectConfigState(before: ProjectConfigState | null, after: ProjectConfigState, options: ConfigDiffOptions = {}): ApplyPreviewDto {
  const fields: Record<string, { before: unknown; after: unknown }> = {}
  const fieldNames = new Set<keyof ProjectConfigState['fields']>([
    ...Object.keys(before?.fields ?? {}) as (keyof ProjectConfigState['fields'])[],
    ...Object.keys(after.fields) as (keyof ProjectConfigState['fields'])[],
  ])
  for (const field of fieldNames) {
    const previous = before?.fields[field] ?? null
    const next = after.fields[field] ?? null
    if (!sameValue(previous, next)) fields[field] = { before: previous, after: next }
  }
  const queries = queryDiff(before, after)
  const competitors = competitorDiff(before, after, options.droppedAliases ?? [])
  const topics = topicDiff(before, after)
  const schedule = scheduleDiff(before, after)
  const notifications = notificationDiff(before, after)
  const effects: ApplyPreviewDto['effects'] = []
  if (options.effects) effects.push(...options.effects)
  const changed = Object.keys(fields).length > 0
    || queries.added.length > 0 || queries.removed.length > 0 || (queries.merged?.length ?? 0) > 0 || (queries.respelled?.length ?? 0) > 0 || competitors.added.length > 0
    || competitors.removed.length > 0 || competitors.aliasChanges.length > 0 || competitors.droppedAliases.length > 0 || schedule.action !== 'none'
    || notifications.added.length > 0 || notifications.removed.length > 0 || notifications.kept.length > 0
    || queries.snapshotsDetached > 0
    || topics.added.length > 0 || topics.removed.length > 0 || topics.changed.length > 0 || topics.assignments.length > 0
  return {
    project: { id: before?.project.id ?? null, name: after.project.name },
    action: before ? (changed ? 'update' : 'none') : 'create',
    changed,
    configRevision: { before: before?.configRevision ?? null, after: after.configRevision },
    fields: fields as ApplyPreviewDto['fields'],
    queries,
    competitors,
    topics,
    schedule,
    notifications,
    effects,
  }
}
