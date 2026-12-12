import { conflict, isProviderAvailable, isSweepProvider } from '@canonry/canonry-contracts'
import { assertOpenRouterRouteScope } from './provider-models.js'
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { queries, querySnapshots, type DatabaseClient } from '@canonry/canonry-db'
import { AppError, keywordGenerateRequestSchema, queryGenerateRequestSchema, validationError, notImplemented, internalError, notFound, providerAuthError, providerError, providerRateLimited, classifyProviderErrorMessage, describeError, queryTextMatcher, uniqueQueryTexts, type QueryDto } from '@canonry/canonry-contracts'
import { auditFromRequest, resolveProject, writeAuditLog } from './helpers.js'
import { readQueryClasses } from './query-class-read.js'
import { assertQueryCatalogMutationAllowed, assertQueryReplacementAllowed, changedQueryIdsForReplace, diffStoredProjectQueries, preserveSnapshotQueryText, replaceProjectQueries } from './query-replace.js'
import { appendProjectQueries, mergeCaseVariantQueriesEverywhere } from './query-identity.js'

/**
 * Turn a raw provider failure into an error that keeps its KIND.
 *
 * Generation calls an answer provider, so its failures are provider failures:
 * a bad key, a rate limit, a dropped connection. Collapsing all of them into
 * `INTERNAL_ERROR` left the dashboard unable to tell the caller what to do,
 * and left the onboarding funnel recording `unknown` for every block on the
 * step with the worst recovery. An `AppError` thrown from deeper in the stack
 * already carries a meaningful code and is passed through untouched.
 */
function generationFailure(err: unknown, fallbackMessage: string): AppError {
  if (err instanceof AppError) return err
  const message = err instanceof Error ? describeError(err) : fallbackMessage
  switch (classifyProviderErrorMessage(message)) {
    // Billing has no error code of its own on the wire. It is an account
    // problem the operator fixes in the provider's console, as with a bad key,
    // and not a limit to wait out; the message names which one it is.
    case 'PROVIDER_AUTH':
    case 'PROVIDER_BILLING':
      return providerAuthError(message)
    // The provider's limit, not the caller's: it passes, so exit 2.
    case 'RATE_LIMITED':
      return providerRateLimited(message)
    case 'PROVIDER_UNAVAILABLE':
    case 'NETWORK':
    case 'TIMEOUT':
      return providerError(message)
    // A malformed provider response and an unrecognized failure are both ours
    // to explain, not the caller's to retry.
    case 'PARSE_ERROR':
    case 'UNKNOWN':
      return internalError(message)
  }
}

/**
 * The project's tracked queries as every `/queries` route returns them, each
 * with the class it is measured under (`readQueryClasses`). The class is read
 * here, once, so the list and the response to a write never disagree.
 */
function projectQueryDtos(db: DatabaseClient, project: ReturnType<typeof resolveProject>): QueryDto[] {
  const rows = db.select().from(queries).where(eq(queries.projectId, project.id)).all()
  const classes = readQueryClasses(db, project, rows)
  return rows.map(r => ({ id: r.id, query: r.query, createdAt: r.createdAt, queryClass: classes.get(r.id) ?? null }))
}

export interface QueryRoutesOptions {
  onGenerateQueries?: (provider: string, count: number, project: {
    domain: string; displayName?: string; country: string; language: string; existingQueries: string[]
  }) => Promise<string[]>
  /** Valid provider names from registered adapters — used to reject unknown providers */
  validProviderNames?: string[]
}

/** How often the merge pass for stored case-variant pairs runs after the one at startup. */
export const CASE_VARIANT_MERGE_INTERVAL_MS = 60 * 60 * 1000

export async function queryRoutes(app: FastifyInstance, opts: QueryRoutesOptions) {
  // Pairs stored before one-query-per-text was enforced merge into one row
  // at startup, then hourly, so a pair a running sweep held back merges once
  // it finishes. Pairs that cannot merge: the
  // `queries.identity.case-variants` doctor check.
  let caseVariantMergeTimer: ReturnType<typeof setInterval> | undefined
  const mergeCaseVariants = (): void => {
    try {
      const result = mergeCaseVariantQueriesEverywhere(app.db, (projectId, error) => {
        app.log.error({ projectId, error: describeError(error) }, 'Case-variant query merge failed for a project')
      })
      if (result.merged > 0) app.log.info({ projects: result.projects, merged: result.merged }, 'Merged case-variant queries')
    } catch (error) {
      app.log.error({ error: describeError(error) }, 'Case-variant query merge pass failed')
    }
  }
  app.addHook('onReady', async () => {
    mergeCaseVariants()
    caseVariantMergeTimer = setInterval(mergeCaseVariants, CASE_VARIANT_MERGE_INTERVAL_MS)
    caseVariantMergeTimer.unref()
  })
  app.addHook('onClose', async () => {
    if (caseVariantMergeTimer) clearInterval(caseVariantMergeTimer)
  })

  // GET /projects/:name/queries
  app.get<{ Params: { name: string } }>('/projects/:name/queries', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    return reply.send(projectQueryDtos(app.db, project))
  })

  // PUT /projects/:name/queries — replace all (declarative)
  app.put<{
    Params: { name: string }
    Body: { queries?: string[]; replacement?: string[]; expectedQueries?: string[] }
  }>('/projects/:name/queries', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    // Only legacy, unconditional requests carry "queries". Older servers
    // must reject a guarded write instead of silently ignoring its condition.
    const { queries: legacy, replacement, expectedQueries } = request.body ?? {}
    const guarded = replacement !== undefined || expectedQueries !== undefined
    if (guarded && (legacy !== undefined || !Array.isArray(replacement) || !Array.isArray(expectedQueries)
      || expectedQueries.some(text => typeof text !== 'string'))) {
      throw validationError('Send replacement and expectedQueries together as arrays of query texts, without queries.')
    }
    const proposed = guarded ? replacement : legacy
    if (!Array.isArray(proposed) || proposed.some(text => typeof text !== 'string')) {
      throw validationError('Body must contain an array of query texts')
    }

    const now = new Date().toISOString()

    // Atomic replace in a single transaction. Unchanged texts keep their
    // EXISTING rows (query row ids anchor every historical snapshot's FK);
    // only genuinely removed rows are deleted — after the query_text
    // safety net stamps their text onto any referencing snapshot. See
    // `cnry backfill snapshot-attribution` for the recovery path when
    // this safety net wasn't yet in place.
    app.db.transaction((tx) => {
      // A write precondition, checked under the same lock as the replacement.
      // Compare exact spellings because a replace can also change casing in place.
      if (expectedQueries !== undefined) {
        const expected = new Set(expectedQueries)
        const saved = tx.select({ query: queries.query }).from(queries).where(eq(queries.projectId, project.id)).all()
        if (saved.length !== expected.size || saved.some(row => !expected.has(row.query))) {
          throw conflict('Tracked queries changed. Review the latest saved queries before replacing them.')
        }
      }
      assertQueryReplacementAllowed(tx, { projectId: project.id, projectName: project.name }, proposed)
      replaceProjectQueries(tx, project.id, proposed, now)

      writeAuditLog(tx, auditFromRequest(request, {
        projectId: project.id,
        actor: 'api',
        action: 'queries.replaced',
        entityType: 'query',
        diff: { queries: proposed },
      }))
    }, { behavior: 'immediate' })

    return reply.send(projectQueryDtos(app.db, project))
  })

  app.post<{
    Params: { name: string }
    Body: { queries: string[] }
  }>('/projects/:name/queries/replace-preview', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const body = request.body
    if (!body || !Array.isArray(body.queries)) {
      throw validationError('Body must contain a "queries" array')
    }

    const currentRows = app.db.select().from(queries).where(eq(queries.projectId, project.id)).all()
    const currentTexts = currentRows.map(r => r.query)

    // Report exactly what the replace will do: the SAME diff that
    // replaceProjectQueries executes. Kept rows retain their ids (their
    // snapshots stay attached), same-normalized-text duplicates reparent onto
    // the kept row, and only genuinely removed rows detach their snapshots
    // (queryId → NULL; queryText preserves the snapshot's self-description).
    const diff = diffStoredProjectQueries(app.db, project.id, body.queries)
    assertQueryCatalogMutationAllowed(
      app.db,
      { projectId: project.id, projectName: project.name },
      changedQueryIdsForReplace(diff),
      diff.insertedTexts.length > 0,
    )
    const removed = diff.removed.map(r => r.text)
    const added = diff.insertedTexts
    const unchanged = diff.kept.map(k => k.currentText)
    // Rows that differ from a kept row only in case or spaces merge into it,
    // with their snapshots; a kept row sent in another spelling takes it. The
    // kept row is named by its stored spelling, as `respelled.from` names it.
    const keptText = new Map(diff.kept.map(k => [k.id, k.currentText]))
    const merged = diff.duplicates.map(d => ({ query: d.text, into: keptText.get(d.keptId) ?? d.text }))
    const respelled = diff.kept.filter(k => k.currentText !== k.incomingText).map(k => ({ from: k.currentText, to: k.incomingText }))

    const removedIds = diff.removed.map(r => r.id)
    let snapshotsDetached = 0
    let affectedQueries = 0
    if (removedIds.length > 0) {
      const snapshotCount = app.db
        .select({ n: sql<number>`count(*)` })
        .from(querySnapshots)
        .where(inArray(querySnapshots.queryId, removedIds))
        .get()
      snapshotsDetached = snapshotCount?.n ?? 0
      const distinctAffected = app.db
        .select({ n: sql<number>`count(distinct ${querySnapshots.queryId})` })
        .from(querySnapshots)
        .where(inArray(querySnapshots.queryId, removedIds))
        .get()
      affectedQueries = distinctAffected?.n ?? 0
    }

    return reply.send({
      project: { id: project.id, name: project.name },
      current: currentTexts,
      // The basket the replace stores: each query once, trimmed, no blank.
      proposed: uniqueQueryTexts(body.queries),
      diff: { added, removed, unchanged, merged, respelled },
      snapshotImpact: { affectedQueries, snapshotsDetached },
    })
  })

  // DELETE /projects/:name/queries — remove specific queries
  app.delete<{
    Params: { name: string }
    Body: { queries: string[] }
  }>('/projects/:name/queries', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const body = request.body
    if (!body || !Array.isArray(body.queries) || body.queries.length === 0) {
      throw validationError('Body must contain a non-empty "queries" array')
    }
    if (body.queries.some(query => typeof query !== 'string')) {
      throw validationError('"queries" must contain only strings')
    }

    app.db.transaction((tx) => {
      const existing = tx.select()
        .from(queries)
        .where(eq(queries.projectId, project.id))
        .all()
      // A query is named in any spelling, as an add names it, so "root
      // canal" removes the stored "Root canal".
      const named = queryTextMatcher(body.queries)
      const removedRows = existing.filter(q => named(q.query))
      const idsToDelete = removedRows.map(q => q.id)
      assertQueryCatalogMutationAllowed(
        tx,
        { projectId: project.id, projectName: project.name },
        idsToDelete,
      )

      if (idsToDelete.length > 0) {
        // Preserve query_text on associated snapshots before the FK
        // detaches. See queries.replaced handler above for rationale.
        preserveSnapshotQueryText(tx, project.id, idsToDelete)
        for (const id of idsToDelete) {
          tx.delete(queries).where(eq(queries.id, id)).run()
        }

        writeAuditLog(tx, auditFromRequest(request, {
          projectId: project.id,
          actor: 'api',
          action: 'queries.deleted',
          entityType: 'query',
          diff: { deleted: removedRows.map(row => row.query) },
        }))
      }
    }, { behavior: 'immediate' })

    return reply.send(projectQueryDtos(app.db, project))
  })

  // DELETE /projects/:name/queries/:id — remove one query by row id.
  app.delete<{
    Params: { name: string; id: string }
  }>('/projects/:name/queries/:id', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    app.db.transaction((tx) => {
      const query = tx.select()
        .from(queries)
        .where(and(eq(queries.projectId, project.id), eq(queries.id, request.params.id)))
        .get()
      if (!query) throw notFound('Query', request.params.id)
      assertQueryCatalogMutationAllowed(
        tx,
        { projectId: project.id, projectName: project.name },
        [query.id],
      )

      // Preserve query_text on associated snapshots before the FK detaches.
      preserveSnapshotQueryText(tx, project.id, [query.id])
      tx.delete(queries).where(eq(queries.id, query.id)).run()

      writeAuditLog(tx, auditFromRequest(request, {
        projectId: project.id,
        actor: 'api',
        action: 'queries.deleted',
        entityType: 'query',
        entityId: query.id,
        diff: { deleted: [query.query] },
      }))
    }, { behavior: 'immediate' })

    return reply.status(204).send()
  })

  // POST /projects/:name/queries — append (skip duplicates)
  app.post<{
    Params: { name: string }
    Body: { queries: string[] }
  }>('/projects/:name/queries', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const body = request.body
    if (!body || !Array.isArray(body.queries)) {
      throw validationError('Body must contain a "queries" array')
    }

    const now = new Date().toISOString()
    // A query differing from a tracked one only in case or surrounding spaces
    // is that query: it is not stored again, and the list returned shows the
    // spelling it is tracked under.
    app.db.transaction((tx) => {
      const { added, alreadyTracked } = appendProjectQueries(tx, project.id, body.queries, now, 'cli')
      if (added.length > 0) {
        writeAuditLog(tx, auditFromRequest(request, {
          projectId: project.id,
          actor: 'api',
          action: 'queries.appended',
          entityType: 'query',
          diff: { added, ...(alreadyTracked.length > 0 ? { alreadyTracked } : {}) },
        }))
      }
    }, { behavior: 'immediate' })

    return reply.send(projectQueryDtos(app.db, project))
  })
  // POST /projects/:name/queries/generate — auto-generate query suggestions
  app.post<{
    Params: { name: string }
    Body: { provider: string; count?: number }
  }>('/projects/:name/queries/generate', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const parsed = queryGenerateRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      throw validationError('Invalid query generation request', {
        issues: parsed.error.issues.map(issue => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      })
    }

    const body = parsed.data
    const provider = body.provider.trim().toLowerCase()
    const validNames = opts.validProviderNames ?? []
    if (validNames.length && (!isSweepProvider(provider) || !isProviderAvailable(provider, validNames))) {
      throw validationError(`Unknown provider "${body.provider}". Valid providers: ${validNames.join(', ')}`, {
        provider: body.provider,
        validProviders: validNames,
      })
    }
    assertOpenRouterRouteScope(request, [provider], project.providers)
    const count = body.count ?? 5

    if (!opts.onGenerateQueries) {
      throw notImplemented('Query generation is not supported in this deployment')
    }

    const existingRows = app.db.select().from(queries).where(eq(queries.projectId, project.id)).all()
    const existingQueries = existingRows.map(r => r.query)

    try {
      const generated = await opts.onGenerateQueries(provider, count, {
        domain: project.canonicalDomain,
        displayName: project.displayName,
        country: project.country,
        language: project.language,
        existingQueries,
      })
      return reply.send({ queries: generated, provider })
    } catch (err) {
      request.log.error({ err }, 'Query generation failed')
      throw generationFailure(err, 'Failed to generate queries')
    }
  })

  // Legacy aliases for pre-queries API clients. These keep old clients working
  // while storing everything in the canonical queries table.
  app.get<{ Params: { name: string } }>('/projects/:name/keywords', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const rows = app.db.select().from(queries).where(eq(queries.projectId, project.id)).all()
    return reply.send(rows.map(r => ({ id: r.id, keyword: r.query, createdAt: r.createdAt })))
  })

  app.put<{
    Params: { name: string }
    Body: { keywords: string[] }
  }>('/projects/:name/keywords', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const body = request.body
    if (!body || !Array.isArray(body.keywords)) {
      throw validationError('Body must contain a "keywords" array')
    }

    const now = new Date().toISOString()

    app.db.transaction((tx) => {
      assertQueryReplacementAllowed(tx, { projectId: project.id, projectName: project.name }, body.keywords)
      replaceProjectQueries(tx, project.id, body.keywords, now)

      writeAuditLog(tx, auditFromRequest(request, {
        projectId: project.id,
        actor: 'api',
        action: 'queries.replaced',
        entityType: 'query',
        diff: { queries: body.keywords },
      }))
    }, { behavior: 'immediate' })

    const rows = app.db.select().from(queries).where(eq(queries.projectId, project.id)).all()
    return reply.send(rows.map(r => ({ id: r.id, keyword: r.query, createdAt: r.createdAt })))
  })

  app.delete<{
    Params: { name: string }
    Body: { keywords: string[] }
  }>('/projects/:name/keywords', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const body = request.body
    if (!body || !Array.isArray(body.keywords) || body.keywords.length === 0) {
      throw validationError('Body must contain a non-empty "keywords" array')
    }
    if (body.keywords.some(keyword => typeof keyword !== 'string')) {
      throw validationError('"keywords" must contain only strings')
    }

    app.db.transaction((tx) => {
      const existing = tx.select()
        .from(queries)
        .where(eq(queries.projectId, project.id))
        .all()
      // A phrase is named in any spelling, as `DELETE /queries` names it.
      const named = queryTextMatcher(body.keywords)
      const removedRows = existing.filter(q => named(q.query))
      const idsToDelete = removedRows.map(q => q.id)
      assertQueryCatalogMutationAllowed(
        tx,
        { projectId: project.id, projectName: project.name },
        idsToDelete,
      )

      if (idsToDelete.length > 0) {
        preserveSnapshotQueryText(tx, project.id, idsToDelete)
        for (const id of idsToDelete) {
          tx.delete(queries).where(eq(queries.id, id)).run()
        }

        writeAuditLog(tx, auditFromRequest(request, {
          projectId: project.id,
          actor: 'api',
          action: 'queries.deleted',
          entityType: 'query',
          diff: { deleted: removedRows.map(row => row.query) },
        }))
      }
    }, { behavior: 'immediate' })

    const rows = app.db.select().from(queries).where(eq(queries.projectId, project.id)).all()
    return reply.send(rows.map(r => ({ id: r.id, keyword: r.query, createdAt: r.createdAt })))
  })

  app.post<{
    Params: { name: string }
    Body: { keywords: string[] }
  }>('/projects/:name/keywords', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const body = request.body
    if (!body || !Array.isArray(body.keywords)) {
      throw validationError('Body must contain a "keywords" array')
    }

    const now = new Date().toISOString()
    app.db.transaction((tx) => {
      const { added, alreadyTracked } = appendProjectQueries(tx, project.id, body.keywords, now, 'cli')
      if (added.length > 0) {
        writeAuditLog(tx, auditFromRequest(request, {
          projectId: project.id,
          actor: 'api',
          action: 'queries.appended',
          entityType: 'query',
          diff: { added, ...(alreadyTracked.length > 0 ? { alreadyTracked } : {}) },
        }))
      }
    }, { behavior: 'immediate' })

    const rows = app.db.select().from(queries).where(eq(queries.projectId, project.id)).all()
    return reply.send(rows.map(r => ({ id: r.id, keyword: r.query, createdAt: r.createdAt })))
  })

  app.post<{
    Params: { name: string }
    Body: { provider: string; count?: number }
  }>('/projects/:name/keywords/generate', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    const parsed = keywordGenerateRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      throw validationError('Invalid keyword generation request', {
        issues: parsed.error.issues.map(issue => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      })
    }

    const body = parsed.data
    const provider = body.provider.trim().toLowerCase()
    const validNames = opts.validProviderNames ?? []
    if (validNames.length && (!isSweepProvider(provider) || !isProviderAvailable(provider, validNames))) {
      throw validationError(`Unknown provider "${body.provider}". Valid providers: ${validNames.join(', ')}`, {
        provider: body.provider,
        validProviders: validNames,
      })
    }
    assertOpenRouterRouteScope(request, [provider], project.providers)
    const count = body.count ?? 5

    if (!opts.onGenerateQueries) {
      throw notImplemented('Keyword generation is not supported in this deployment')
    }

    const existingRows = app.db.select().from(queries).where(eq(queries.projectId, project.id)).all()
    const existingQueries = existingRows.map(r => r.query)

    try {
      const generated = await opts.onGenerateQueries(provider, count, {
        domain: project.canonicalDomain,
        displayName: project.displayName,
        country: project.country,
        language: project.language,
        existingQueries,
      })
      return reply.send({ keywords: generated, provider })
    } catch (err) {
      request.log.error({ err }, 'Keyword generation failed')
      throw generationFailure(err, 'Failed to generate keywords')
    }
  })
}
