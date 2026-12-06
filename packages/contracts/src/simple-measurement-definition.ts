import { z } from 'zod'
import { locationContextSchema, providerNameSchema } from './provider.js'
import { effectiveBrandNames, resolveProjectQualifiedAliases } from './project.js'
import { compileQueryClassifier, queryClassSchema } from './query-class.js'
import { compareText } from './text-order.js'

/** First immutable snapshot format for a planless simple measurement run. */
export const SIMPLE_MEASUREMENT_DEFINITION_SCHEMA_VERSION = 1 as const

const nonBlankStringSchema = z.string().refine(value => value.trim().length > 0, {
  message: 'Must not be blank',
})

const simpleMeasurementIdentitySchema = z.object({
  // These fields intentionally preserve their stored presentation. The shared
  // matcher derives its normalized form separately when classifying queries.
  displayName: z.string(),
  aliases: z.array(z.string()),
  canonicalDomain: z.string(),
  ownedDomains: z.array(z.string()),
  // Sentiment-only: the aliases the evaluator is told are this brand's own
  // names. Omitted when empty, so a sidecar that never opted in keeps its
  // checksum. No bounds or matcher rules here: a later change to the write
  // rules must never make a stored sidecar unreadable.
  qualifiedAliases: z.array(z.string()).optional(),
}).strict()

const simpleMeasurementEngineSchema = z.object({
  provider: providerNameSchema.refine(value => value.trim().length > 0, {
    message: 'Provider must not be blank',
  }),
  // Preserve the requested model exactly; null does not claim a served model.
  // A legacy empty value can resolve to an adapter default.
  requestedModel: z.string().nullable(),
}).strict()

/**
 * Frozen competitor identity for a planless run. Omission is meaningful: rows
 * captured before this field existed did not promise a competitor set and must
 * not be relabelled from today's project configuration.
 */
const simpleMeasurementCompetitorSchema = z.object({
  // This is a snapshot of legacy dispatch inputs, not a competitor write API.
  // Stored identifiers may be labels, URLs, or blank. Preserve them exactly;
  // readers derive hostname attribution separately when the value supports it.
  domain: z.string(),
  label: z.string(),
  aliases: z.array(z.string()),
}).strict()

const simpleMeasurementQueryInputSchema = z.object({
  queryId: nonBlankStringSchema,
  // The legacy runner can dispatch a stored empty query. Preserve that exact
  // selected input rather than making first capture change its behavior.
  queryText: z.string(),
  provenance: z.string().nullable(),
}).strict()

const simpleMeasurementQuerySchema = simpleMeasurementQueryInputSchema.extend({
  queryClass: queryClassSchema.nullable(),
}).strict()

function addCollectionIssues(
  value: {
    engines: readonly { provider: string }[]
    queries: readonly { queryId: string }[]
    competitors?: readonly { domain: string }[]
  },
  ctx: z.RefinementCtx,
): void {
  const engineProviders = new Set<string>()
  value.engines.forEach((engine, index) => {
    const key = engine.provider.trim().toLocaleLowerCase('en')
    if (engineProviders.has(key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['engines', index, 'provider'],
        message: `Duplicate engine provider "${engine.provider}"`,
      })
    }
    engineProviders.add(key)
  })

  const queryIds = new Set<string>()
  value.queries.forEach((query, index) => {
    if (queryIds.has(query.queryId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['queries', index, 'queryId'],
        message: `Duplicate query id "${query.queryId}"`,
      })
    }
    queryIds.add(query.queryId)
  })

  const competitorDomains = new Set<string>()
  value.competitors?.forEach((competitor, index) => {
    const key = competitor.domain
    if (competitorDomains.has(key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['competitors', index, 'domain'],
        message: `Duplicate competitor domain "${competitor.domain}"`,
      })
    }
    competitorDomains.add(key)
  })
}

const simpleMeasurementDefinitionInputSchema = z.object({
  capturedAt: z.string().datetime(),
  identity: simpleMeasurementIdentitySchema,
  country: z.string(),
  language: z.string(),
  location: locationContextSchema.nullable(),
  engines: z.array(simpleMeasurementEngineSchema).min(1),
  /** Missing on historical sidecars; an empty array means the captured set was intentionally empty. */
  competitors: z.array(simpleMeasurementCompetitorSchema).optional(),
  queries: z.array(simpleMeasurementQueryInputSchema),
}).strict().superRefine(addCollectionIssues)

/** Inputs captured at dispatch. Query classes are derived only from this identity snapshot. */
export type SimpleMeasurementDefinitionInput = z.input<typeof simpleMeasurementDefinitionInputSchema>

/**
 * An immutable input snapshot for a future simple measurement run.
 *
 * It is deliberately separate from measurement-plan v2: a planless run has no
 * assignment graph, but it still needs a frozen basket, identity, context, and
 * engine/model selection before provider work begins.
 */
export const simpleMeasurementDefinitionSchema = z.object({
  schemaVersion: z.literal(SIMPLE_MEASUREMENT_DEFINITION_SCHEMA_VERSION),
  capturedAt: z.string().datetime(),
  identity: simpleMeasurementIdentitySchema,
  country: z.string(),
  language: z.string(),
  // Requested adapter input, not proof that the provider applied this context.
  location: locationContextSchema.nullable(),
  engines: z.array(simpleMeasurementEngineSchema).min(1),
  competitors: z.array(simpleMeasurementCompetitorSchema).optional(),
  queries: z.array(simpleMeasurementQuerySchema),
}).strict().superRefine(addCollectionIssues)

export type SimpleMeasurementDefinition = z.output<typeof simpleMeasurementDefinitionSchema>

/** Every name a frozen competitor set contributes: each label, then its aliases. */
export function simpleMeasurementCompetitorNames(
  competitors: readonly { label: string; aliases: readonly string[] }[] | undefined,
): string[] {
  return competitors?.flatMap(competitor => [competitor.label, ...competitor.aliases]) ?? []
}

/**
 * Clone and validate a dispatch-time simple-run definition.
 *
 * `compileQueryClassifier` and `effectiveBrandNames` remain the only class
 * authority. An unusable captured identity produces null rather than claiming
 * every query is non-brand.
 */
export function buildSimpleMeasurementDefinition(
  input: SimpleMeasurementDefinitionInput,
): SimpleMeasurementDefinition {
  const parsed = simpleMeasurementDefinitionInputSchema.parse(input)
  const classifier = compileQueryClassifier(effectiveBrandNames(parsed.identity))
  // Stale entries (no longer an alias, or now a competitor's name) are dropped
  // rather than thrown: capture must never block a sweep over a sentiment input.
  const qualifiedAliases = resolveProjectQualifiedAliases(
    { displayName: parsed.identity.displayName, aliases: parsed.identity.aliases },
    parsed.identity.qualifiedAliases,
    simpleMeasurementCompetitorNames(parsed.competitors),
  ).value

  return simpleMeasurementDefinitionSchema.parse({
    schemaVersion: SIMPLE_MEASUREMENT_DEFINITION_SCHEMA_VERSION,
    capturedAt: parsed.capturedAt,
    identity: {
      displayName: parsed.identity.displayName,
      aliases: [...parsed.identity.aliases],
      canonicalDomain: parsed.identity.canonicalDomain,
      ownedDomains: [...parsed.identity.ownedDomains],
      ...(qualifiedAliases.length ? { qualifiedAliases } : {}),
    },
    country: parsed.country,
    language: parsed.language,
    location: parsed.location === null
      ? null
      : {
          label: parsed.location.label,
          city: parsed.location.city,
          region: parsed.location.region,
          country: parsed.location.country,
          ...(parsed.location.timezone === undefined ? {} : { timezone: parsed.location.timezone }),
        },
    engines: parsed.engines.map(engine => ({
      provider: engine.provider,
      requestedModel: engine.requestedModel,
    })),
    ...(parsed.competitors === undefined ? {} : {
      competitors: parsed.competitors.map(competitor => ({
        domain: competitor.domain,
        label: competitor.label,
        aliases: [...competitor.aliases],
      })),
    }),
    // Do not normalize or deduplicate text here. Different selected query IDs
    // can legitimately have equivalent text and represent separate executions.
    queries: parsed.queries.map(query => ({
      queryId: query.queryId,
      queryText: query.queryText,
      provenance: query.provenance,
      queryClass: classifier?.classify(query.queryText) ?? null,
    })),
  })
}

/**
 * Stable serialization for checksums and equality checks. It orders set-like
 * arrays without altering the exact strings retained by the definition.
 */
export function canonicalSimpleMeasurementDefinitionJson(definition: SimpleMeasurementDefinition): string {
  const parsed = simpleMeasurementDefinitionSchema.parse(definition)
  return JSON.stringify({
    schemaVersion: parsed.schemaVersion,
    capturedAt: parsed.capturedAt,
    identity: {
      displayName: parsed.identity.displayName,
      aliases: [...parsed.identity.aliases].sort(compareText),
      canonicalDomain: parsed.identity.canonicalDomain,
      ownedDomains: [...parsed.identity.ownedDomains].sort(compareText),
      // Absent and empty serialize alike, so pre-feature checksums never move.
      ...(parsed.identity.qualifiedAliases?.length
        ? { qualifiedAliases: [...parsed.identity.qualifiedAliases].sort(compareText) }
        : {}),
    },
    country: parsed.country,
    language: parsed.language,
    location: parsed.location === null
      ? null
      : {
          label: parsed.location.label,
          city: parsed.location.city,
          region: parsed.location.region,
          country: parsed.location.country,
          ...(parsed.location.timezone === undefined ? {} : { timezone: parsed.location.timezone }),
        },
    engines: [...parsed.engines]
      .map(engine => ({ provider: engine.provider, requestedModel: engine.requestedModel }))
      .sort((left, right) => compareText(left.provider, right.provider)),
    ...(parsed.competitors === undefined ? {} : {
      competitors: [...parsed.competitors]
        .map(competitor => ({
          domain: competitor.domain,
          label: competitor.label,
          aliases: [...competitor.aliases].sort(compareText),
        }))
        .sort((left, right) => compareText(left.domain, right.domain)),
    }),
    queries: [...parsed.queries]
      .map(query => ({
        queryId: query.queryId,
        queryText: query.queryText,
        provenance: query.provenance,
        queryClass: query.queryClass,
      }))
      .sort((left, right) => compareText(left.queryId, right.queryId)),
  })
}

/** The two fields a stored answer names its query by. */
export interface FrozenSimpleAnswerQuery {
  queryId: string | null
  queryText: string | null
}

/**
 * Find the frozen query each stored answer of a Simple run measured.
 *
 * An answer names its query twice: by `queryId` and by the exact `queryText`
 * it was sent with, both equal to a frozen query's when the run wrote it. The
 * text never changes afterwards, but the id can: deleting a query sets it to
 * null, and folding a case or spacing variant into the tracked spelling
 * (`Root canal` / `root canal`) moves it to the kept row, which the frozen
 * definition may hold under another text or not at all. So the id decides
 * while the frozen query it names has the answer's text (or the answer has
 * none); otherwise the one frozen query with exactly that text does. With
 * neither, the id's frozen query is returned, if any, for the caller to
 * reject as corrupt, so a mismatch no repair explains still fails loudly.
 */
export function frozenSimpleQueryResolver<Query extends { queryId: string; queryText: string }>(
  frozenQueries: readonly Query[],
): (answer: FrozenSimpleAnswerQuery) => Query | undefined {
  const byId = new Map<string, Query>()
  const byText = new Map<string, Query[]>()
  for (const query of frozenQueries) {
    if (!byId.has(query.queryId)) byId.set(query.queryId, query)
    const named = byText.get(query.queryText)
    if (named) named.push(query)
    else byText.set(query.queryText, [query])
  }
  return (answer) => {
    const identified = answer.queryId ? byId.get(answer.queryId) : undefined
    if (identified && (answer.queryText === null || identified.queryText === answer.queryText)) return identified
    const named = answer.queryText === null ? [] : byText.get(answer.queryText) ?? []
    return named.length === 1 ? named[0] : identified
  }
}
