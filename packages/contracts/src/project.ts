import { z } from 'zod'
import { validationError } from './errors.js'
import { locationContextSchema, providerModelsSchema, providerNameSchema, type LocationContext } from './provider.js'
import { dedupeStable } from './text-order.js'
import { measurementConfigSchema, defaultMeasurementConfig } from './measurement.js'
import { providerDispatchModesSchema } from './provider-batch.js'
import { brandLabelFromDomain, normalizeOwnedUrlPrefix, normalizeProjectDomain } from './url-normalize.js'
import { brandKeyFromText } from './brand-matching.js'
import { gbpNegativeReviewMaxStarsSchema } from './gbp.js'
import { SITE_AUDIT_MAX_EXTRA_SITES, siteAuditPageBudgetSchema } from './technical-aeo.js'
import { MIN_DOMAIN_BRAND_KEY_LENGTH } from './answer-visibility.js'
import { competitorDomainSchema, competitorEntrySchema, type CompetitorAliasProjectIdentity } from './competitor-aliases.js'
import { competitorAutoAliasSchema } from './competitor-auto-aliases.js'
import { queryClassSchema } from './query-class.js'

export const configSourceSchema = z.enum(['cli', 'api', 'config-file'])
export type ConfigSource = z.infer<typeof configSourceSchema>

export function findDuplicateLocationLabels(locations: readonly Pick<LocationContext, 'label'>[]): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()

  for (const location of locations) {
    if (seen.has(location.label)) {
      duplicates.add(location.label)
      continue
    }
    seen.add(location.label)
  }

  return [...duplicates]
}

export function hasLocationLabel(
  locations: readonly Pick<LocationContext, 'label'>[],
  label: string | null | undefined,
): boolean {
  if (!label) return true
  return locations.some(location => location.label === label)
}

/**
 * Resolve the location set for a per-run operation (e.g. a discovery session)
 * against a project's configured locations.
 *
 * - `requestedLabels` omitted / empty → returns every configured project
 *   location (the "use all service areas" default). A project with no
 *   locations resolves to `[]`, leaving location-unaware callers unchanged.
 * - `requestedLabels` provided → returns the matching subset, in requested
 *   order, deduped. Matching is case-insensitive and whitespace-trimmed.
 * - An unknown label throws `validationError` so the caller surfaces a 400
 *   rather than silently dropping the override.
 */
/**
 * Order a location list so the project's default location (by label) leads.
 * Discovery probes measure from `locations[0]`, and sweeps measure from
 * `project.defaultLocation` — this keeps the two geo semantics identical.
 * Stable for the rest of the list; a missing/unknown default is a no-op.
 */
export function orderLocationsDefaultFirst(
  locations: readonly LocationContext[],
  defaultLabel: string | null | undefined,
): LocationContext[] {
  if (!defaultLabel) return [...locations]
  const index = locations.findIndex(l => l.label === defaultLabel)
  if (index <= 0) return [...locations]
  return [locations[index]!, ...locations.slice(0, index), ...locations.slice(index + 1)]
}

export function resolveLocations(
  projectLocations: readonly LocationContext[],
  requestedLabels: readonly string[] | undefined,
): LocationContext[] {
  const normalizedRequest = (requestedLabels ?? [])
    .map(label => label.trim())
    .filter(label => label.length > 0)
  if (normalizedRequest.length === 0) return [...projectLocations]

  const byLabel = new Map(projectLocations.map(loc => [loc.label.toLowerCase(), loc]))
  const resolved: LocationContext[] = []
  const seen = new Set<string>()
  for (const label of normalizedRequest) {
    const key = label.toLowerCase()
    if (seen.has(key)) continue
    const match = byLabel.get(key)
    if (!match) {
      throw validationError(
        `Location "${label}" is not configured for this project. Add it to the project's locations or omit the locations override.`,
      )
    }
    seen.add(key)
    resolved.push(match)
  }
  return resolved
}

/**
 * What answer-derived competitor alias detection does for a project
 * (`projects.competitor_auto_aliases`) in the unattended passes the local
 * server queues after a completed or partial sweep (probes excluded), a
 * competitor add (REST, apply, discovery promote), an unblock, and a market
 * pin write that changes the pins. A curated alias edit, a competitor
 * removal, a block and a project edit queue none.
 * - `off`: no unattended pass runs;
 * - `preview` (the default for every project): the pass scores the stored
 *   answers and logs what it would add or remove, and the dry run
 *   (`GET /competitor-auto-aliases`) shows the evidence, but no name is
 *   stored;
 * - `apply`: the pass stores the names that qualify and removes the stored
 *   names it no longer keeps; the read-time competitor matchers then use
 *   them (and history is restated).
 * An explicit apply (`POST /competitor-auto-aliases`, `canonry competitor
 * aliases detect --apply`) runs one pass and stores its result in every mode.
 * Short of removing the competitor, a stored name leaves only through a
 * block, a write whose identity claims it, or a storing pass (an
 * `apply`-mode pass or an explicit apply) that drops it; switching to `off`
 * or `preview` never deletes one.
 */
export const competitorAutoAliasModeSchema = z.enum(['off', 'preview', 'apply'])
export type CompetitorAutoAliasMode = z.infer<typeof competitorAutoAliasModeSchema>
export const COMPETITOR_AUTO_ALIAS_MODES = competitorAutoAliasModeSchema.options
export const DEFAULT_COMPETITOR_AUTO_ALIAS_MODE: CompetitorAutoAliasMode = 'preview'

/** The request and config-spec field: optional, omitted keeps the stored mode. */
export const competitorAutoAliasModeInputSchema = competitorAutoAliasModeSchema.optional()
  .describe('Answer-derived competitor alias detection mode for the unattended passes queued after a completed or partial sweep, a competitor add, an unblock or a market pin write that changes pins: `off` (no pass), `preview` (the pass logs what it would add or remove and stores nothing; a new project starts here) or `apply` (the pass stores detected names and removes stored ones it no longer keeps, which restates every period\'s competitor counts). Omit to keep the stored mode. An explicit apply (POST /projects/{name}/competitor-auto-aliases) stores in every mode.')

/** Owned domains an Agent Readiness scan covers besides the main domain, as written (see `resolveSiteAuditDomains`). */
export const siteAuditDomainsSchema = z.array(z.string().trim().min(1).max(253)).max(SITE_AUDIT_MAX_EXTRA_SITES)

/** Bounds for `qualifiedAliases` on project writes (see `resolveProjectQualifiedAliases`). */
export const PROJECT_QUALIFIED_ALIAS_LIMIT = 20
export const PROJECT_QUALIFIED_ALIAS_MAX_LENGTH = 200

export const PROJECT_OWNED_URL_PREFIX_LIMIT = 20
export const ownedUrlPrefixesSchema = z.array(
  z.string().overwrite(value => normalizeOwnedUrlPrefix(value) ?? '')
    .min(1, 'Use a public host and path such as github.com/Canonry/canonry. Omit wildcards, queries and fragments. Only HTTP and HTTPS are supported.'),
).max(PROJECT_OWNED_URL_PREFIX_LIMIT)
  .overwrite(values => dedupeStable(values, true))
  .describe('URLs that count as project citations on shared hosts. Match the exact host and path or its descendants, ignoring case and www. Omit to keep the current list or send [] to clear it.')

export const projectUpsertRequestSchema = z.object({
  displayName: z.string().min(1),
  canonicalDomain: z.string().min(1),
  ownedDomains: z.array(z.string().min(1)).optional(),
  ownedUrlPrefixes: ownedUrlPrefixesSchema.optional(),
  aliases: z.array(z.string()).optional(),
  country: z.string().length(2),
  language: z.string().min(2),
  tags: z.array(z.string()).optional(),
  labels: z.record(z.string(), z.string()).optional(),
  providers: z.array(providerNameSchema).optional(),
  providerModels: providerModelsSchema.optional(),
  /**
   * Provider -> `sync` or `batch` for SCHEDULED sweeps. Omitted leaves the
   * stored preference unchanged; `{}` clears it.
   */
  providerDispatchModes: providerDispatchModesSchema.optional(),
  locations: z.array(locationContextSchema).optional(),
  defaultLocation: z.string().nullable().optional(),
  measurement: measurementConfigSchema.optional(),
  autoExtractBacklinks: z.boolean().optional(),
  /**
   * Aliases the sentiment evaluator is told are this brand's own names. Each
   * entry must already be one of `aliases`. Omitted keeps the stored list,
   * minus names that no longer qualify; `[]` clears.
   */
  qualifiedAliases: z.array(z.string().trim().min(1).max(PROJECT_QUALIFIED_ALIAS_MAX_LENGTH))
    .max(PROJECT_QUALIFIED_ALIAS_LIMIT).optional(),
  /**
   * Highest star rating that counts as a negative Google review for this
   * project's `review.negative` webhook (1-4). Omit to keep the stored value;
   * null resets to the default of 3.
   */
  negativeReviewMaxStars: gbpNegativeReviewMaxStarsSchema.nullable().optional(),
  /**
   * Agent Readiness page budget for scans that set none, manual or scheduled (1 to
   * 50,000). Omit to keep the stored value; null means the full site.
   */
  siteAuditMaxPages: siteAuditPageBudgetSchema.nullable().optional(),
  /**
   * Owned domains every Agent Readiness scan covers besides the main domain,
   * unless the scan names its own. Each must be one of `ownedDomains`. Omit to
   * keep the stored list, minus domains that are no longer owned; `[]` scans
   * the main domain only.
   */
  siteAuditDomains: siteAuditDomainsSchema.optional(),
  /**
   * Answer-derived competitor alias detection: `off`, `preview` (log only) or
   * `apply` (`competitorAutoAliasModeSchema`). Omit to keep the stored mode; a
   * new project starts in `preview`.
   */
  competitorAutoAliases: competitorAutoAliasModeInputSchema,
  configSource: configSourceSchema.optional(),
})

export type ProjectUpsertRequest = z.infer<typeof projectUpsertRequestSchema>

/**
 * Existing-project partial update. The outer object is strict so a typo can
 * never become a successful no-op. Measurement lists merge one level in the
 * route, with each named list replacing that list and omitted lists preserved.
 */
export const projectPatchRequestSchema = z.object({
  displayName: z.string().min(1).optional(),
  canonicalDomain: z.string().min(1).optional(),
  ownedDomains: z.array(z.string().min(1)).optional(),
  ownedUrlPrefixes: ownedUrlPrefixesSchema.optional(),
  aliases: z.array(z.string()).optional(),
  country: z.string().length(2).optional(),
  language: z.string().min(2).optional(),
  tags: z.array(z.string()).optional(),
  labels: z.record(z.string(), z.string()).optional(),
  providers: z.array(providerNameSchema).optional(),
  providerModels: providerModelsSchema.optional(),
  providerDispatchModes: providerDispatchModesSchema.optional(),
  locations: z.array(locationContextSchema).optional(),
  defaultLocation: z.string().nullable().optional(),
  measurement: measurementConfigSchema.partial().strict().optional(),
  autoExtractBacklinks: z.boolean().optional(),
  qualifiedAliases: z.array(z.string().trim().min(1).max(PROJECT_QUALIFIED_ALIAS_MAX_LENGTH))
    .max(PROJECT_QUALIFIED_ALIAS_LIMIT).optional(),
  negativeReviewMaxStars: gbpNegativeReviewMaxStarsSchema.nullable().optional(),
  siteAuditMaxPages: siteAuditPageBudgetSchema.nullable().optional(),
  siteAuditDomains: siteAuditDomainsSchema.optional(),
  competitorAutoAliases: competitorAutoAliasModeInputSchema,
  expectedConfigRevision: z.number().int().positive().optional(),
}).strict()

export type ProjectPatchRequest = z.infer<typeof projectPatchRequestSchema>

/**
 * Body for create-only project creation. `name` is intentionally separate from
 * the upsert path parameter: the API normalizes it before persistence and
 * refuses a collision instead of changing an existing project's configuration.
 */
export const projectCreateRequestSchema = projectUpsertRequestSchema.extend({
  name: z.string().trim().min(1).max(120),
})

export type ProjectCreateRequest = z.infer<typeof projectCreateRequestSchema>

/**
 * Canonical project route key for the domain-first launchpad.
 *
 * Names stay URL-safe and stable across casing, whitespace, punctuation, and
 * common accented presentation variants. An empty result is invalid and must
 * be rejected by the caller rather than silently inventing a fallback key.
 */
export function normalizeProjectName(input: string): string {
  return input
    .trim()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export const projectDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  displayName: z.string().optional(),
  canonicalDomain: z.string(),
  ownedDomains: z.array(z.string()).default([]),
  ownedUrlPrefixes: z.array(z.string()).default([]),
  aliases: z.array(z.string()).default([]),
  /** Operator-chosen subset of `aliases` that Simple sentiment treats as this brand's own names. */
  qualifiedAliases: z.array(z.string()).default([]),
  country: z.string().length(2),
  language: z.string().min(2),
  tags: z.array(z.string()).default([]),
  labels: z.record(z.string(), z.string()).default({}),
  // Provider names this project sweeps against (subset of available providers).
  // The server emits this on every project response (see GET /projects/:name in
  // packages/api-routes/src/projects.ts) — the schema was historically missing
  // the field even though the wire shape always included it. Add it here so
  // ProjectDto consumers (web + CLI ApiClient) typecheck against the real
  // response surface.
  providers: z.array(z.string()).default([]),
  /** Per-project model overrides; an empty map inherits instance settings. */
  providerModels: providerModelsSchema.default({}),
  /**
   * How scheduled sweeps dispatch each provider. An unlisted provider runs
   * `sync`. A `batch` entry takes effect only on a full plan sweep, for a
   * provider this instance can batch; otherwise that provider runs sync.
   */
  providerDispatchModes: providerDispatchModesSchema.default({}),
  locations: z.array(locationContextSchema).default([]),
  defaultLocation: z.string().nullable().optional(),
  measurement: measurementConfigSchema.default(defaultMeasurementConfig),
  autoExtractBacklinks: z.boolean().default(false),
  /** Negative Google review threshold in stars; null means the default of 3. */
  negativeReviewMaxStars: gbpNegativeReviewMaxStarsSchema.nullable().optional(),
  /** Agent Readiness page budget for scans that set none; null means the full site (up to 50,000 pages). */
  siteAuditMaxPages: siteAuditPageBudgetSchema.nullable().optional(),
  /**
   * Owned domains every Agent Readiness scan covers besides the main domain
   * (bare hosts), unless the scan names its own. Empty means the main domain only.
   */
  siteAuditDomains: z.array(z.string()).default([]),
  /**
   * Answer-derived competitor alias detection mode (`competitorAutoAliasModeSchema`).
   * Absent only from a server that predates the setting.
   */
  competitorAutoAliases: competitorAutoAliasModeSchema.optional()
    .describe('Answer-derived competitor alias detection mode for the unattended passes queued after a completed or partial sweep, a competitor add, an unblock or a market pin write that changes pins. `preview` (every project\'s default): the pass scores the stored answers and logs what it would add or remove, storing nothing. `apply`: the pass stores the detected names and removes stored ones it no longer keeps; the read-time competitor matchers then use them, restating every period\'s competitor counts (see competitorIdentityChangedAt). `off`: no pass runs. An explicit apply (POST /projects/{name}/competitor-auto-aliases) stores in every mode; switching to preview or off keeps names already stored. Absent only from a server that predates the setting.'),
  /** Persisted answer-field pass still owed; null means clear. Does not track alias detection. */
  answerFieldsRecompute: z.enum(['full', 'competitors']).nullable().optional(),
  configSource: configSourceSchema.default('cli'),
  configRevision: z.number().int().positive().default(1),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
})

export type ProjectDto = z.infer<typeof projectDtoSchema>

export const projectDefaultLocationResponseSchema = z.object({
  defaultLocation: z.string(),
})
export type ProjectDefaultLocationResponse = z.infer<typeof projectDefaultLocationResponseSchema>

export const queryDtoSchema = z.object({
  id: z.string(),
  query: z.string(),
  createdAt: z.string(),
  /**
   * The class this query is measured under, resolved by the server so every
   * surface that lists queries shows the same one. Without an active schema v2
   * measurement plan it is `compileQueryClassifier(effectiveBrandNames(project))`
   * over the query text. With one it is the class stored on the query's
   * assignments in the active revision.
   *
   * `null` means no single class exists, never a default: the project has no
   * usable brand name, the query has no assignment in the active revision, or
   * its assignments carry both classes.
   * Optional so a row from an older server still parses: an absent field means
   * the server did not report a class, which is not the same as `null`.
   */
  queryClass: queryClassSchema.nullable().optional(),
})

export type QueryDto = z.infer<typeof queryDtoSchema>

/** @deprecated Legacy alias kept for the `/keywords` back-compat surface. New code should use {@link queryDtoSchema}. */
export const keywordDtoSchema = z.object({
  id: z.string(),
  keyword: z.string(),
  createdAt: z.string(),
})

/** @deprecated Legacy alias kept for the `/keywords` back-compat surface. New code should use {@link QueryDto}. */
export type KeywordDto = z.infer<typeof keywordDtoSchema>

export const queryBatchRequestSchema = z.object({
  queries: z.array(z.string().trim().min(1)).min(1),
})

export type QueryBatchRequest = z.infer<typeof queryBatchRequestSchema>

/** @deprecated Legacy alias kept for the `/keywords` back-compat surface. New code should use {@link queryBatchRequestSchema}. */
export const keywordBatchRequestSchema = z.object({
  keywords: z.array(z.string().trim().min(1)).min(1),
})

/** @deprecated Legacy alias kept for the `/keywords` back-compat surface. New code should use {@link QueryBatchRequest}. */
export type KeywordBatchRequest = z.infer<typeof keywordBatchRequestSchema>

export const queryGenerateRequestSchema = z.object({
  provider: providerNameSchema,
  count: z.number().int().min(1).max(20).optional(),
})

export type QueryGenerateRequest = z.infer<typeof queryGenerateRequestSchema>

export const queryGenerateResponseSchema = z.object({
  queries: z.array(z.string()),
  provider: z.string(),
})
export type QueryGenerateResponse = z.infer<typeof queryGenerateResponseSchema>

/** @deprecated Legacy alias kept for the `/keywords/generate` back-compat surface. New code should use {@link queryGenerateRequestSchema}. */
export const keywordGenerateRequestSchema = queryGenerateRequestSchema
/** @deprecated Legacy alias kept for the `/keywords/generate` back-compat surface. New code should use {@link QueryGenerateRequest}. */
export type KeywordGenerateRequest = QueryGenerateRequest

/** The legacy `/keywords/generate` response: the suggestions {@link queryGenerateResponseSchema} sends as `queries`, under `keywords`. */
export const keywordGenerateResponseSchema = z.object({
  keywords: z.array(z.string()),
  provider: z.string(),
})
export type KeywordGenerateResponse = z.infer<typeof keywordGenerateResponseSchema>

export const competitorDtoSchema = z.object({
  id: z.string(),
  domain: z.string(),
  /**
   * Operator-curated names this competitor goes by in answer text, layered onto
   * the domain label by every competitor mention matcher. Always present;
   * `[]` means the domain label alone identifies it.
   */
  aliases: z.array(z.string()),
  /**
   * Names detected automatically from the project's own stored answers, each
   * with the evidence that applied it. Matched exactly like curated aliases
   * (curated wins a conflict). Absent from servers before auto-detection.
   */
  autoAliases: z.array(competitorAutoAliasSchema).optional(),
  /** Names the operator blocked from auto-detection; never applied again until unblocked. */
  blockedAliases: z.array(z.string()).optional(),
  /**
   * Present only on a block or unblock of a competitor an Advanced market pins
   * without tracking it project-wide: the active plan's markets (group keys)
   * that pin it. Its `aliases` are then its plan label and aliases, and `id`
   * names its stored market names, not a project competitor.
   */
  marketKeys: z.array(z.string()).optional(),
  createdAt: z.string(),
})

export type CompetitorDto = z.infer<typeof competitorDtoSchema>

export const competitorBatchRequestSchema = z.object({
  // Removal accepts legacy rows written before domain validation so operators
  // can clean them up instead of making invalid stored data permanent.
  competitors: z.array(z.string().trim().min(1)).min(1),
})

export type CompetitorBatchRequest = z.infer<typeof competitorBatchRequestSchema>

/**
 * `POST /projects/{name}/competitors`: each entry is a bare domain or
 * `{ domain, aliases }`. Aliases on an already-tracked domain are added to its
 * stored list; a bare domain leaves stored aliases alone.
 */
export const competitorAppendRequestSchema = z.object({
  competitors: z.array(competitorEntrySchema).min(1),
  acknowledgeBulkAdd: z.boolean().optional(),
})

export type CompetitorAppendRequest = z.infer<typeof competitorAppendRequestSchema>

export const competitorReplaceRequestSchema = z.object({
  competitors: z.array(competitorDomainSchema),
  acknowledgeBulkAdd: z.boolean().optional(),
})
export type CompetitorReplaceRequest = z.infer<typeof competitorReplaceRequestSchema>

/** Returns deduplicated list of all domains owned by the project. */
export function effectiveDomains(project: { canonicalDomain: string; ownedDomains?: string[] }): string[] {
  const all = [project.canonicalDomain, ...(project.ownedDomains ?? [])]
  const seen = new Set<string>()
  const result: string[] = []
  for (const d of all) {
    const trimmed = d.trim()
    if (!trimmed) continue
    const norm = normalizeProjectDomain(trimmed)
    if (seen.has(norm)) continue
    seen.add(norm)
    result.push(trimmed)
  }
  return result
}

/**
 * Canonical alias list for persistence. Trims each entry, drops empties,
 * case-insensitively dedupes, and silently filters any alias that equals the
 * displayName (case-insensitive) — that one is already covered by the primary
 * brand name. Single source of truth — every write surface must call this so
 * persisted state stays canonical.
 */
export function normalizeProjectAliases(
  displayName: string | null | undefined,
  aliases: readonly string[] | null | undefined,
): string[] {
  if (!aliases || aliases.length === 0) return []
  const displayKey = displayName?.trim().toLowerCase() ?? ''
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of aliases) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (key === displayKey) continue
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
  }
  return result
}

export type ProjectQualifiedAliasRejectionReason = 'not-an-alias' | 'display-name' | 'too-short' | 'competitor-collision'

/**
 * Resolves the operator-chosen subset of a project's aliases that Simple
 * sentiment tells the evaluator are this brand's own names. Entries are
 * trimmed, blanks skipped, and duplicates dropped case-insensitively, never by
 * brand key: "Acme Co" and "AcmeCo" are both kept because the evaluator sees
 * each literal spelling. Each kept entry is returned in its stored alias
 * spelling and the list is sorted by code unit. An entry is rejected when it
 * is not a stored alias, shares the display name's brand key, has a brand key
 * shorter than `MIN_DOMAIN_BRAND_KEY_LENGTH`, or shares a brand key with a
 * competitor name. It never changes mention detection or query classes.
 */
export function resolveProjectQualifiedAliases(
  identity: { displayName?: string | null; aliases?: readonly string[] | null },
  requested: readonly string[] | null | undefined,
  competitorNames: readonly string[] = [],
): { value: string[]; rejected: { name: string; reason: ProjectQualifiedAliasRejectionReason }[] } {
  const stored = new Map<string, string>()
  for (const alias of normalizeProjectAliases(identity.displayName, identity.aliases)) {
    stored.set(alias.toLowerCase(), alias)
  }
  const displayKey = brandKeyFromText(identity.displayName ?? '')
  const competitorKeys = new Set(competitorNames.map(brandKeyFromText).filter(key => key.length > 0))
  const value: string[] = []
  const rejected: { name: string; reason: ProjectQualifiedAliasRejectionReason }[] = []
  const seen = new Set<string>()
  for (const raw of requested ?? []) {
    const name = raw.trim()
    if (!name) continue
    const lower = name.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    const alias = stored.get(lower)
    if (alias === undefined) {
      rejected.push({ name, reason: 'not-an-alias' })
      continue
    }
    const key = brandKeyFromText(alias)
    if (displayKey && key === displayKey) {
      rejected.push({ name, reason: 'display-name' })
    } else if (key.length < MIN_DOMAIN_BRAND_KEY_LENGTH) {
      rejected.push({ name, reason: 'too-short' })
    } else if (competitorKeys.has(key)) {
      rejected.push({ name, reason: 'competitor-collision' })
    } else {
      value.push(alias)
    }
  }
  return { value: value.sort(), rejected }
}

/**
 * Returns the brand-name identities used for mention detection: `displayName`
 * (when set), normalized aliases, then every owned domain's registrable
 * brand label. Domain labels use the same four-character key floor as
 * `extractAnswerMentions`; a shorter label contributes only its normalized
 * full domain, so `ai.com` is identity evidence while bare `AI` is not unless
 * the operator approved it as a display name or alias. Identity-equivalent
 * entries collapse with the same key used by `extractAnswerMentions`.
 */
export function effectiveBrandNames(project: {
  displayName?: string | null
  aliases?: string[] | null
  canonicalDomain?: string | null
  ownedDomains?: string[] | null
}): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  const add = (name: string) => {
    const key = brandKeyFromText(name)
    if (!key || seen.has(key)) return
    seen.add(key)
    names.push(name)
  }
  const display = project.displayName?.trim() ?? ''
  if (display) add(display)
  for (const alias of normalizeProjectAliases(project.displayName, project.aliases)) {
    add(alias)
  }
  for (const domain of effectiveDomains({
    canonicalDomain: project.canonicalDomain ?? '',
    ownedDomains: project.ownedDomains ?? [],
  })) {
    const domainBrand = brandLabelFromDomain(domain)
    if (brandKeyFromText(domainBrand).length >= MIN_DOMAIN_BRAND_KEY_LENGTH) {
      add(domainBrand)
    } else {
      const exactDomain = normalizeProjectDomain(domain)
      if (exactDomain.includes('.')) add(exactDomain)
    }
  }
  return names
}

/**
 * The brand name to suggest for a new project's website: its domain label in
 * title case ("summit-roofing.com" gives "Summit Roofing"). A label below the
 * brand-key floor stays the full domain ("ai.com"), so the suggestion never
 * adds a short word as a brand name that mention matching does not already use
 * (`effectiveBrandNames` adds the same label for longer ones).
 */
export function suggestedBrandName(domain: string): string {
  const normalized = normalizeProjectDomain(domain)
  const label = brandLabelFromDomain(normalized)
  if (brandKeyFromText(label).length < MIN_DOMAIN_BRAND_KEY_LENGTH) return normalized
  return label
    .split('-')
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

/**
 * The project identity a competitor alias must stay clear of: its brand names
 * (`effectiveBrandNames`) and its own domains (canonical plus owned), which
 * answer prose can write out as hosts. Every competitor alias write plans
 * against this (`planCompetitorAliases`).
 */
export function competitorAliasProjectIdentity(project: {
  displayName?: string | null
  aliases?: string[] | null
  canonicalDomain?: string | null
  ownedDomains?: string[] | null
}): CompetitorAliasProjectIdentity {
  return {
    brandNames: effectiveBrandNames(project),
    domains: effectiveDomains({
      canonicalDomain: project.canonicalDomain ?? '',
      ownedDomains: project.ownedDomains ?? [],
    }).map(normalizeProjectDomain),
  }
}
