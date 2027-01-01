import { z } from 'zod'

export const PROJECT_NOTE_MAX_BODY_LENGTH = 500

export const projectNoteDateSchema = z.iso.date()
export const projectNoteBodyTextSchema = z.string().trim().min(1).max(PROJECT_NOTE_MAX_BODY_LENGTH)

export const projectNoteSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  occurredOn: projectNoteDateSchema,
  body: projectNoteBodyTextSchema,
  clientVisible: z.boolean(),
  authorId: z.string().nullable(),
  authorName: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
})
export type ProjectNote = z.infer<typeof projectNoteSchema>

export const projectNotesListResponseSchema = z.object({
  notes: z.array(projectNoteSchema),
})
export type ProjectNotesListResponse = z.infer<typeof projectNotesListResponseSchema>

export const createProjectNoteBodySchema = z.object({
  occurredOn: projectNoteDateSchema,
  body: projectNoteBodyTextSchema,
  clientVisible: z.boolean().default(false),
}).strict()
export type CreateProjectNoteBody = z.infer<typeof createProjectNoteBodySchema>

export const updateProjectNoteBodySchema = z.object({
  occurredOn: projectNoteDateSchema.optional(),
  body: projectNoteBodyTextSchema.optional(),
  clientVisible: z.boolean().optional(),
}).strict().refine(
  value => value.occurredOn !== undefined || value.body !== undefined || value.clientVisible !== undefined,
  { message: 'Provide at least one field to update.' },
)
export type UpdateProjectNoteBody = z.infer<typeof updateProjectNoteBodySchema>
