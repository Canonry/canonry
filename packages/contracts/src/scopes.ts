import { GBP_POSTS_WRITE_SCOPE } from './gbp-local-posts.js'
/**
 * API-key scope tokens and the read-only classifier.
 *
 * Scopes are an additive `string[]` on every `api_keys` row. The default key
 * written by `canonry init` carries `['*']` (full access). Named write scopes
 * are enforced for privileged surfaces. `read`, `embed`, and named `*.read`
 * scopes mark a key as read-only unless it also carries an explicit write
 * grant: the auth layer denies write HTTP methods while leaving authorized
 * reads open.
 *
 * These live in `contracts` (not `api-routes`) because four surfaces share the
 * same predicate: server enforcement (`auth.ts`), the `readOnly` DTO field
 * (`keys.ts`), the CLI mint path (`key create --read-only`), and the MCP
 * adapter's startup auto-detection.
 */

/** Marks a key as read-only. `canonry key create --read-only` mints `['read']`. */
export const READ_ONLY_SCOPE = 'read'

/** Full access. The default `canonry init` root key carries this. */
export const WILDCARD_SCOPE = '*'

/** Run bounded research without granting tracking or settings writes. */
export const RESEARCH_RUN_SCOPE = 'research.run'

/** Dispatch a separately bounded SEO request; no profile or general mutations. */
export const SEO_RUN_SCOPE = 'seo.run'
/** Manage SEO profiles within the host's fixed financial and capability policy. */
export const SEO_WRITE_SCOPE = 'seo.write'

/** Grants creation of a project at the install boundary. */
export const PROJECTS_WRITE_SCOPE = 'projects.write'

/** Grants access to OpenAI Ads campaign mutations. */
export const ADS_WRITE_SCOPE = 'ads.write'

/** Grants human approval of an exact OpenAI Ads activation manifest. */
export const ADS_APPROVE_SCOPE = 'ads.approve'

/** Grants execution of a separately approved OpenAI Ads activation manifest. */
export const ADS_ACTIVATE_SCOPE = 'ads.activate'

/**
 * Lets an embedded dashboard's clients add and remove their project's
 * tracked queries, and nothing else. It is restricted: a key holding it
 * reaches only the query-tracking review and save routes, which then apply the
 * dashboard's query limit and the one-change rule.
 */
export const EMBED_QUERIES_WRITE_SCOPE = 'embed.queries.write'

/** The embed scope token: keys minted for embedded dashboards. */
export const EMBED_SCOPE = 'embed'

/** Grants live, quota-consuming reads from Google Ads and Tag Manager. */
export const GOOGLE_MARKETING_LIVE_READ_SCOPE = 'google-marketing.read-live'

/** Grants connection, selection, snapshot, and contract mutations. */
export const GOOGLE_MARKETING_WRITE_SCOPE = 'google-marketing.write'

/**
 * A scope grants write capability when it is the wildcard, the bare `write`,
 * any `*.write`, or an explicit action grant (`ads.approve`, `ads.activate`,
 * `research.run`). Named action grants do not imply general write access.
 */
function grantsWrite(scope: string): boolean {
  return scope === WILDCARD_SCOPE
    || scope === 'write'
    || scope.endsWith('.write')
    || scope === ADS_APPROVE_SCOPE
    || scope === ADS_ACTIVATE_SCOPE
    || scope === RESEARCH_RUN_SCOPE
    || scope === SEO_RUN_SCOPE
}

/** Named mutation grants constrained to explicit routes; null means legacy broad access. */
export function restrictedWriteScopes(scopes: readonly string[]): readonly string[] | null {
  const writes = scopes.filter(grantsWrite)
  const restricted = new Set([ADS_WRITE_SCOPE, ADS_APPROVE_SCOPE, ADS_ACTIVATE_SCOPE, RESEARCH_RUN_SCOPE, SEO_RUN_SCOPE, SEO_WRITE_SCOPE, GBP_POSTS_WRITE_SCOPE, EMBED_QUERIES_WRITE_SCOPE])
  return writes.length > 0 && writes.every(scope => restricted.has(scope)) ? writes : null
}

/** Delegated consent cannot exceed current account authority. */
export function intersectScopes(authority: readonly string[], requested: readonly string[]): string[] {
  const effective = authority.includes(WILDCARD_SCOPE)
    ? [...requested]
    : authority.filter(scope => requested.includes(scope) || requested.includes(WILDCARD_SCOPE))
  return effective.length > 0 ? effective : [READ_ONLY_SCOPE]
}

/**
 * A key is read-only when it carries `read`, `embed`, or a named `*.read`
 * scope AND carries no write-granting scope (no `*`, no `write`, no
 * `*.write`, and no explicit action authority such as `research.run`).
 *
 * `embed` belongs here: a bare `['embed']` key only ever reads the dashboard
 * bundle (`capabilitiesForScopes` maps it to `dashboard.read` and nothing
 * else), so treating it as a writable key was a misclassification — the
 * global write gate, the keys DTO `readOnly` field, and the MCP adapter's
 * startup auto-detection all read this predicate. A legacy `['read',
 * 'embed']` key still resolves to full read (the `read` branch of
 * `capabilitiesForScopes`); only the bare `embed` shape narrows. An embed
 * key that also carries a write grant (`embed.queries.write`) is NOT
 * read-only: that grant lets it mutate tracked queries, so the write side
 * still wins, exactly as for any other `*.write` scope.
 *
 * Named observers (for example, `logs.read`) must not inherit legacy broad
 * mutations merely because the caller omitted the bare `read` marker. Empty
 * and unrecognized legacy scope lists retain their existing behavior. Explicit
 * write grants still win, subject to each route's own capability gates.
 */
export function isReadOnlyKey(scopes: readonly string[]): boolean {
  return scopes.some(scope => scope === READ_ONLY_SCOPE || scope === EMBED_SCOPE || scope.endsWith('.read')) && !scopes.some(grantsWrite)
}

/**
 * Read-capability bundles for API keys (#817). Capabilities are scope
 * tokens ending in `.read`, so `isReadOnlyKey` already classifies a key
 * carrying only capabilities as read-only and the global write gate keeps
 * applying. Bundles nest: full read includes analytics, analytics includes
 * dashboard — a broader bundle never narrows what the key could already
 * read.
 */

/** Mention/citation metrics, competitors, trend. */
export const DASHBOARD_READ_CAPABILITY = 'dashboard.read'

/** Broader analytics reads. Includes the dashboard bundle. */
export const ANALYTICS_READ_CAPABILITY = 'analytics.read'

/** Full read: exports, raw runs, full query lists. Includes both bundles. */
export const FULL_READ_CAPABILITY = 'full.read'

export type ReadCapability =
  | typeof DASHBOARD_READ_CAPABILITY
  | typeof ANALYTICS_READ_CAPABILITY
  | typeof FULL_READ_CAPABILITY

/** Narrowest first. */
export const READ_CAPABILITIES: readonly ReadCapability[] = [
  DASHBOARD_READ_CAPABILITY,
  ANALYTICS_READ_CAPABILITY,
  FULL_READ_CAPABILITY,
]

/** What each bundle includes: itself plus every bundle narrower than it. */
const CAPABILITY_INCLUDES: Record<ReadCapability, readonly ReadCapability[]> = {
  [DASHBOARD_READ_CAPABILITY]: [DASHBOARD_READ_CAPABILITY],
  [ANALYTICS_READ_CAPABILITY]: [ANALYTICS_READ_CAPABILITY, DASHBOARD_READ_CAPABILITY],
  [FULL_READ_CAPABILITY]: [FULL_READ_CAPABILITY, ANALYTICS_READ_CAPABILITY, DASHBOARD_READ_CAPABILITY],
}

/**
 * Effective read capabilities for a key's scope list.
 *
 * Backward compatibility (#817): the wildcard and the legacy `read` scope
 * map to every capability, so existing integrations keep reading exactly
 * what they read today. `embed` maps to the dashboard bundle only — the
 * surface an embedded dashboard shows. An explicit capability token grants
 * its bundle and everything narrower. Any other scope (`users.read`,
 * `google-marketing.read-live`, …) grants no capability: a key that never
 * opted into a read bundle is denied on tagged routes (default deny).
 */
export function capabilitiesForScopes(scopes: readonly string[]): ReadonlySet<ReadCapability> {
  const granted = new Set<ReadCapability>()
  const add = (capability: ReadCapability): void => {
    for (const included of CAPABILITY_INCLUDES[capability]) granted.add(included)
  }
  if (scopes.includes(WILDCARD_SCOPE) || scopes.includes(READ_ONLY_SCOPE)) {
    add(FULL_READ_CAPABILITY)
    return granted
  }
  if (scopes.includes(EMBED_SCOPE)) add(DASHBOARD_READ_CAPABILITY)
  for (const scope of scopes) {
    if (scope === DASHBOARD_READ_CAPABILITY) add(DASHBOARD_READ_CAPABILITY)
    else if (scope === ANALYTICS_READ_CAPABILITY) add(ANALYTICS_READ_CAPABILITY)
    else if (scope === FULL_READ_CAPABILITY) add(FULL_READ_CAPABILITY)
  }
  return granted
}
