import crypto from 'node:crypto'
import { and, desc, eq, gte, lte, type SQL } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { projectNotes } from '@canonry/canonry-db'
import {
  createProjectNoteBodySchema,
  isCalendarDate,
  notFound,
  projectNoteSchema,
  projectNotesListResponseSchema,
  PROJECTS_WRITE_SCOPE,
  updateProjectNoteBodySchema,
  validationError,
  type CreateProjectNoteBody,
  type ProjectNote,
  type ProjectNotesListResponse,
  type UpdateProjectNoteBody,
} from '@canonry/canonry-contracts'
import { isEmbedSurfaceRequest, requireAdminSession, requireScope } from './auth.js'
import { auditFromRequest, resolveProject, writeAuditLog } from './helpers.js'
import { sanitizeRequestContext } from './request-context.js'

const noteDateSchema = z.string().refine(isCalendarDate, {
  message: 'Must be a valid YYYY-MM-DD calendar date.',
})

const noteBooleanQueryParamSchema = z.enum(['true', 'false']).transform(value => value === 'true')

export const projectNoteDtoSchema = projectNoteSchema
export type ProjectNoteDto = ProjectNote

export const projectNotesResponseSchema = projectNotesListResponseSchema
export type ProjectNotesResponse = ProjectNotesListResponse

export const projectNotesQuerySchema = z.object({
  from: noteDateSchema.optional(),
  to: noteDateSchema.optional(),
  since: noteDateSchema.optional(),
  until: noteDateSchema.optional(),
  clientVisible: noteBooleanQueryParamSchema.optional(),
})

export type ProjectNotesQuery = z.infer<typeof projectNotesQuerySchema>

export const projectNoteCreateRequestSchema = createProjectNoteBodySchema
export type ProjectNoteCreateRequest = CreateProjectNoteBody

export const projectNoteUpdateRequestSchema = updateProjectNoteBodySchema
export type ProjectNoteUpdateRequest = UpdateProjectNoteBody

type ProjectNoteRow = typeof projectNotes.$inferSelect

function formatProjectNote(row: ProjectNoteRow): ProjectNoteDto {
  return {
    id: row.id,
    projectId: row.projectId,
    occurredOn: row.occurredOn,
    body: row.body,
    clientVisible: Boolean(row.clientVisible),
    authorId: row.authorId,
    authorName: row.authorName,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function originLabelFromUserAgent(header: string | string[] | undefined): string {
  const ua = (sanitizeRequestContext(header) ?? '').toLowerCase()
  if (ua.includes('canonry-mcp')) return 'AI agent'
  if (ua.includes('canonry-cli')) return 'Command line'
  if (ua.includes('mozilla/')) return 'Dashboard'
  return 'API'
}

function resolveNoteAuthor(request: FastifyRequest): { authorId: string | null; authorName: string } {
  const principal = request.principal
  const delegated = principal?.delegatedUser
  if (delegated) {
    return {
      authorId: `user:${delegated.id}`,
      authorName: sanitizeRequestContext(delegated.name) ?? originLabelFromUserAgent(request.headers['user-agent']),
    }
  }
  if (principal?.kind === 'user') {
    return {
      authorId: `user:${principal.id}`,
      authorName: sanitizeRequestContext(principal.name) ?? originLabelFromUserAgent(request.headers['user-agent']),
    }
  }
  if (principal?.kind === 'api-key') {
    return {
      authorId: `api-key:${principal.id}`,
      authorName: originLabelFromUserAgent(request.headers['user-agent']),
    }
  }
  if (request.apiKey) {
    return {
      authorId: `api-key:${request.apiKey.id}`,
      authorName: originLabelFromUserAgent(request.headers['user-agent']),
    }
  }
  return {
    authorId: null,
    authorName: originLabelFromUserAgent(request.headers['user-agent']),
  }
}

function parseProjectNotesQuery(raw: unknown): ProjectNotesQuery {
  const parsed = projectNotesQuerySchema.safeParse(raw)
  if (!parsed.success) {
    throw validationError('Invalid project notes query', { issues: parsed.error.issues })
  }
  const query = parsed.data
  const lower = [query.from, query.since].filter((v): v is string => v !== undefined).sort().at(-1)
  const upper = [query.to, query.until].filter((v): v is string => v !== undefined).sort().at(0)
  if (lower !== undefined && upper !== undefined && lower > upper) {
    throw validationError('Start date must be on or before end date.')
  }
  return query
}

export async function projectNotesRoutes(app: FastifyInstance) {
  // GET /projects/:name/notes — chronological team notes (newest first).
  // Embed surfaces ALWAYS enforce client_visible = 1 regardless of query params.
  app.get<{
    Params: { name: string }
    Querystring: Record<string, unknown>
  }>('/projects/:name/notes', async (request): Promise<ProjectNotesResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const query = parseProjectNotesQuery(request.query)
    const filters: SQL[] = [eq(projectNotes.projectId, project.id)]

    if (query.from) filters.push(gte(projectNotes.occurredOn, query.from))
    if (query.since) filters.push(gte(projectNotes.occurredOn, query.since))
    if (query.to) filters.push(lte(projectNotes.occurredOn, query.to))
    if (query.until) filters.push(lte(projectNotes.occurredOn, query.until))

    if (isEmbedSurfaceRequest(request)) {
      filters.push(eq(projectNotes.clientVisible, true))
    } else if (query.clientVisible !== undefined) {
      filters.push(eq(projectNotes.clientVisible, query.clientVisible))
    }

    const rows = app.db
      .select()
      .from(projectNotes)
      .where(and(...filters))
      .orderBy(desc(projectNotes.occurredOn), desc(projectNotes.createdAt), desc(projectNotes.id))
      .all()

    return { notes: rows.map(formatProjectNote) }
  })

  // POST /projects/:name/notes — add a project note.
  app.post<{
    Params: { name: string }
    Body: unknown
  }>('/projects/:name/notes', { config: { writeScope: PROJECTS_WRITE_SCOPE } }, async (request, reply) => {
    requireAdminSession(request)
    requireScope(request, PROJECTS_WRITE_SCOPE)
    const project = resolveProject(app.db, request.params.name)

    const parsed = projectNoteCreateRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      throw validationError('Invalid project note', { issues: parsed.error.issues })
    }
    const input = parsed.data
    const { authorId, authorName } = resolveNoteAuthor(request)
    const now = new Date().toISOString()
    const id = crypto.randomUUID()

    const created = app.db.transaction((tx) => {
      const row = tx.insert(projectNotes).values({
        id,
        projectId: project.id,
        occurredOn: input.occurredOn,
        body: input.body,
        clientVisible: input.clientVisible,
        authorId,
        authorName,
        createdAt: now,
        updatedAt: now,
      }).returning().get()
      const dto = formatProjectNote(row)
      writeAuditLog(tx, auditFromRequest(request, {
        projectId: project.id,
        actor: 'api',
        action: 'note.created',
        entityType: 'project_note',
        entityId: dto.id,
        diff: dto,
      }))
      return dto
    })

    return reply.status(201).send(created)
  })

  // PATCH /projects/:name/notes/:noteId — edit an existing note owned by this project.
  app.patch<{
    Params: { name: string; noteId: string }
    Body: unknown
  }>('/projects/:name/notes/:noteId', { config: { writeScope: PROJECTS_WRITE_SCOPE } }, async (request): Promise<ProjectNoteDto> => {
    requireAdminSession(request)
    requireScope(request, PROJECTS_WRITE_SCOPE)
    const project = resolveProject(app.db, request.params.name)

    const parsed = projectNoteUpdateRequestSchema.safeParse(request.body)
    if (!parsed.success) {
      throw validationError('Invalid project note update', { issues: parsed.error.issues })
    }
    const input = parsed.data
    const noteId = request.params.noteId
    const now = new Date().toISOString()

    return app.db.transaction((tx) => {
      const existing = tx
        .select()
        .from(projectNotes)
        .where(and(eq(projectNotes.id, noteId), eq(projectNotes.projectId, project.id)))
        .get()
      if (!existing) throw notFound('Note', noteId)

      const updated = tx.update(projectNotes)
        .set({
          ...(input.occurredOn !== undefined ? { occurredOn: input.occurredOn } : {}),
          ...(input.body !== undefined ? { body: input.body } : {}),
          ...(input.clientVisible !== undefined ? { clientVisible: input.clientVisible } : {}),
          updatedAt: now,
        })
        .where(and(eq(projectNotes.id, existing.id), eq(projectNotes.projectId, project.id)))
        .returning()
        .get()
      if (!updated) throw notFound('Note', noteId)

      const before = formatProjectNote(existing)
      const after = formatProjectNote(updated)
      writeAuditLog(tx, auditFromRequest(request, {
        projectId: project.id,
        actor: 'api',
        action: 'note.updated',
        entityType: 'project_note',
        entityId: after.id,
        diff: { before, after },
      }))
      return after
    })
  })

  // DELETE /projects/:name/notes/:noteId — delete a note owned by this project.
  app.delete<{
    Params: { name: string; noteId: string }
  }>('/projects/:name/notes/:noteId', { config: { writeScope: PROJECTS_WRITE_SCOPE } }, async (request, reply) => {
    requireAdminSession(request)
    requireScope(request, PROJECTS_WRITE_SCOPE)
    const project = resolveProject(app.db, request.params.name)
    const noteId = request.params.noteId

    app.db.transaction((tx) => {
      const existing = tx
        .select()
        .from(projectNotes)
        .where(and(eq(projectNotes.id, noteId), eq(projectNotes.projectId, project.id)))
        .get()
      if (!existing) throw notFound('Note', noteId)

      tx.delete(projectNotes)
        .where(and(eq(projectNotes.id, existing.id), eq(projectNotes.projectId, project.id)))
        .run()
      writeAuditLog(tx, auditFromRequest(request, {
        projectId: project.id,
        actor: 'api',
        action: 'note.deleted',
        entityType: 'project_note',
        entityId: existing.id,
        diff: formatProjectNote(existing),
      }))
    })

    return reply.status(204).send()
  })
}
