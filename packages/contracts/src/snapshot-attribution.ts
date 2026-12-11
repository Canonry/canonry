import { z } from 'zod'
import { queryClassSchema } from './query-class.js'

export const projectSearchTargetCitationStateSchema = z.enum(['cited', 'not-cited', 'not-measured', 'unchecked'])
export const ProjectSearchTargetCitationStates = projectSearchTargetCitationStateSchema.enum
export type ProjectSearchTargetCitationState = z.infer<typeof projectSearchTargetCitationStateSchema>

export const projectSearchTargetAttributionSchema = z.object({
  targetKey: z.string(),
  label: z.string(),
  queryClass: queryClassSchema.nullable(),
  marketKeys: z.array(z.string()),
  citationState: projectSearchTargetCitationStateSchema,
  mentioned: z.boolean().nullable(),
})
export type ProjectSearchTargetAttributionDto = z.infer<typeof projectSearchTargetAttributionSchema>

export const projectSearchSnapshotMeasurementSchema = z.object({
  revision: z.number().int().positive(),
  executionId: z.string(),
  targets: z.array(projectSearchTargetAttributionSchema),
})
export type ProjectSearchSnapshotMeasurementDto = z.infer<typeof projectSearchSnapshotMeasurementSchema>
