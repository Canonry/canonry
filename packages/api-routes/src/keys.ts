import crypto from 'node:crypto'
import { desc, eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { apiKeys, dashboardSessions, projects } from '@canonry/canonry-db'
import {
  FULL_READ_CAPABILITY,
  createApiKeyRequestSchema,
  forbidden,
  isReadOnlyKey,
  notFound,
  validationError,
  type ApiKeyDto,
  type CreatedApiKeyDto,
} from '@canonry/canonry-contracts'
import { hashApiKey, requireAdminSession, requireScope } from './auth.js'
import { auditFromRequest, writeAuditLog } from './helpers.js'

/**
 * Scope required to mint or revoke API keys.
 *
 * Minting a key is a privilege-granting operation: a caller who can create
 * keys can hand themselves a `['*']` key and bypass every other gate. Revoking
 * a key cuts off another principal's access. Both are gated behind
 * `keys.write`. The default key written by `canonry init` carries `['*']`,
 * which satisfies this gate by wildcard; narrower delegate keys must opt in
 * explicitly. Listing keys is ungated (any valid bearer) because the list DTO
 * exposes only safe metadata — never a hash or plaintext.
 */
export const KEYS_WRITE_SCOPE = 'keys.write'

/**
 * Map a raw `api_keys` row to the SAFE public DTO (never exposes `keyHash`).
 *
 * `projectNames` maps project id to name so a scoped key can report which
 * project it reaches.
 *
 * The null-name arm is unreachable today and deliberately kept: `projectId`
 * cascade-deletes with the project (`schema.ts`), so a scoped key cannot
 * outlive the project it names and a lookup miss cannot happen. It is here so
 * that relaxing the cascade later degrades to "scoped, name unknown" rather
 * than silently to full-instance, which is the dangerous direction to be wrong
 * in on a list an operator reads to decide who may hold a key.
 */
function toApiKeyDto(
  row: typeof apiKeys.$inferSelect,
  projectNames: ReadonlyMap<string, string>,
): ApiKeyDto {
  const scopes = Array.isArray(row.scopes) ? row.scopes : []
  const projectId = row.projectId ?? null
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.keyPrefix,
    scopes,
    projectId,
    projectName: projectId ? projectNames.get(projectId) ?? null : null,
    readOnly: isReadOnlyKey(scopes),
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt ?? null,
    revokedAt: row.revokedAt ?? null,
  }
}

/**
 * Project id to name for every project a key could be scoped to. Read once per
 * request rather than per row: the list is small and unfiltered here because a
 * caller who can list keys can already list projects.
 */
function projectNameById(db: FastifyInstance['db']): Map<string, string> {
  return new Map(db.select().from(projects).all().map(p => [p.id, p.name]))
}

export async function keysRoutes(app: FastifyInstance) {
  // List keys — ungated for any valid bearer (a key's own authority is already
  // described by its scopes), but closed to a view-only account: the list of
  // keys is who can reach this install, which is an administrator's business.
  // Returns SAFE metadata only. A project-scoped key sees only keys scoped to
  // that same project, never full-instance or sibling-project keys.
  app.get('/keys', { config: { readCapability: FULL_READ_CAPABILITY } }, async (request) => {
    requireAdminSession(request)
    const scopedProjectId = request.apiKey?.projectId
    const rows = scopedProjectId
      ? app.db
        .select()
        .from(apiKeys)
        .where(eq(apiKeys.projectId, scopedProjectId))
        .orderBy(desc(apiKeys.createdAt))
        .all()
      : app.db
        .select()
        .from(apiKeys)
        .orderBy(desc(apiKeys.createdAt))
        .all()
    const names = projectNameById(app.db)
    return { keys: rows.map(row => toApiKeyDto(row, names)) }
  })

  // Introspect the CURRENT key — the one that authenticated this request.
  // Ungated read (a read-only key can call it; GET passes the read-only gate).
  // Lets a caller (or the MCP adapter at startup) discover whether its
  // configured key is read-only without listing every key on the instance.
  app.get('/keys/self', async (request) => {
    // `request.apiKey` is attached by authPlugin on every non-skip-path
    // request. Absent only when auth is skipped (test harness) — surface a
    // clear 404 rather than a confusing miss.
    const id = request.apiKey?.id
    if (!id) {
      throw notFound('API key', 'self')
    }
    const row = app.db.select().from(apiKeys).where(eq(apiKeys.id, id)).get()
    if (!row) {
      throw notFound('API key', id)
    }
    return {
      ...toApiKeyDto({ ...row, scopes: request.apiKey?.scopes ?? row.scopes }, projectNameById(app.db)),
      operator: request.operatorAccess === true,
      namedAccount: row.delegatedUserId !== null,
    }
  })

  // Create a key — requires the keys.write scope. Mints a `cnry_…` token,
  // stores only its sha256 hash + prefix, and returns the plaintext ONCE.
  //
  // Capability scopes narrow a READ key to a subset of read endpoints:
  // `dashboard.read` (visibility/dashboard), `analytics.read` (broader
  // analytics, includes dashboard), `full.read` (exports, raw runs, full
  // query lists; includes both bundles). Capabilities are scope tokens,
  // stored in the same `scopes` array and verified server-side by the auth
  // plugin — a legacy `read` key keeps every capability, `embed` keeps only
  // the dashboard bundle. See `capabilitiesForScopes` (#817).
  app.post('/keys', async (request) => {
    requireAdminSession(request)
    requireScope(request, KEYS_WRITE_SCOPE)

    const parsed = createApiKeyRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      throw validationError('Invalid API key request', { issues: parsed.error.issues })
    }
    const { name, scopes, projectId } = parsed.data

    // A project-scoped key may only mint keys for ITS OWN project — minting an
    // unscoped key (projectId omitted) or a sibling-scoped one would let a
    // scoped key escalate out of its own boundary.
    const requesterProjectId = request.apiKey?.projectId
    if (requesterProjectId && projectId !== requesterProjectId) {
      throw forbidden('A project-scoped key can only mint keys scoped to its own project.')
    }

    // A project-scoped key must reference a real project — validate before
    // minting so a typo cannot create an orphan key that 403s every request.
    if (projectId) {
      const proj = app.db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).get()
      if (!proj) {
        throw notFound('Project', projectId)
      }
    }

    const raw = `cnry_${crypto.randomBytes(16).toString('hex')}`
    const keyHash = hashApiKey(raw)
    const keyPrefix = raw.slice(0, 9)
    const id = crypto.randomUUID()
    const now = new Date().toISOString()

    // Scope attenuation: a non-wildcard caller cannot escalate privilege by
    // minting a wildcard key or granting scopes it does not itself hold.
    const callerScopes = request.principal?.scopes ?? request.apiKey?.scopes
    const callerHasWildcard = !callerScopes || callerScopes.includes('*')
    if (!callerHasWildcard && (!scopes || scopes.length === 0)) {
      throw forbidden('A narrow API key must specify explicit scopes within its own permissions.')
    }
    const effectiveScopes = scopes ?? ['*']
    if (!callerHasWildcard) {
      const held = new Set(callerScopes)
      const disallowed = effectiveScopes.filter(scope => scope === '*' || !held.has(scope))
      if (disallowed.length > 0) {
        throw forbidden('Cannot create an API key with scopes broader than the authenticating key.')
      }
    }

    app.db.transaction((tx) => {
      tx.insert(apiKeys).values({
        id,
        name,
        keyHash,
        keyPrefix,
        scopes: effectiveScopes,
        projectId: projectId ?? null,
        createdAt: now,
      }).run()
      // Audit the creation. Never log the plaintext or the hash — only the
      // safe identifiers (prefix + scopes) so the trail is useful without
      // leaking key material.
      writeAuditLog(tx, auditFromRequest(request, {
        actor: 'api',
        action: 'api-key.created',
        entityType: 'api-key',
        entityId: id,
        diff: { name, keyPrefix, scopes: effectiveScopes, projectId: projectId ?? null },
      }))
    })

    const dto: CreatedApiKeyDto = {
      id,
      name,
      keyPrefix,
      scopes: effectiveScopes,
      projectId: projectId ?? null,
      // Resolved from the project the caller just named, so the response says
      // what the key reaches without a second round trip.
      projectName: projectId ? projectNameById(app.db).get(projectId) ?? null : null,
      readOnly: isReadOnlyKey(effectiveScopes),
      createdAt: now,
      lastUsedAt: null,
      revokedAt: null,
      key: raw,
    }
    return dto
  })

  // Revoke a key — requires the keys.write scope. Sets `revokedAt`; revocation
  // takes effect immediately because `authPlugin` rejects any key whose
  // `revokedAt` is set on every request.
  app.post<{ Params: { id: string } }>('/keys/:id/revoke', async (request) => {
    requireAdminSession(request)
    requireScope(request, KEYS_WRITE_SCOPE)
    const { id } = request.params

    const row = app.db.select().from(apiKeys).where(eq(apiKeys.id, id)).get()
    if (!row) {
      throw notFound('API key', id)
    }

    // Footgun guard: revoking the key you're currently authenticating with
    // would lock the caller out mid-session. Refuse and tell them to use a
    // different key.
    if (request.apiKey?.id === id) {
      throw validationError('Cannot revoke the API key you are currently authenticating with')
    }

    const requesterProjectId = request.apiKey?.projectId
    if (requesterProjectId && row.projectId !== requesterProjectId) {
      throw forbidden('A project-scoped key can only revoke keys scoped to its own project.')
    }

    // Scope attenuation on revoke: a narrow delegate key cannot revoke a key
    // that holds broader scopes (such as the install's root `['*']` key).
    const callerScopes = request.principal?.scopes ?? request.apiKey?.scopes
    if (callerScopes && !callerScopes.includes('*')) {
      const held = new Set(callerScopes)
      const targetScopes = Array.isArray(row.scopes) ? row.scopes : []
      if (targetScopes.some(scope => scope === '*' || !held.has(scope))) {
        throw forbidden('Cannot revoke an API key with scopes broader than the authenticating key.')
      }
    }

    // Idempotent: already revoked → return as-is, no second audit entry.
    if (row.revokedAt) {
      return toApiKeyDto(row, projectNameById(app.db))
    }

    const now = new Date().toISOString()
    app.db.transaction((tx) => {
      tx.delete(dashboardSessions).where(eq(dashboardSessions.apiKeyId, id)).run()
      tx.update(apiKeys).set({ revokedAt: now }).where(eq(apiKeys.id, id)).run()
      writeAuditLog(tx, auditFromRequest(request, {
        actor: 'api',
        action: 'api-key.revoked',
        entityType: 'api-key',
        entityId: id,
        diff: { name: row.name, keyPrefix: row.keyPrefix },
      }))
    })

    return toApiKeyDto({ ...row, revokedAt: now }, projectNameById(app.db))
  })
}
