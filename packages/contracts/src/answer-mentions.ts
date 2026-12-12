import { z } from 'zod'
import { metricsWindowSchema } from './analytics.js'
import { brandKeyFromText } from './brand-matching.js'
import { queryClassSchema } from './query-class.js'

const filter = z.string().trim().min(1)
export const answerMentionsQuerySchema = z.object({
  queryClass: queryClassSchema.optional().describe('One population, non-brand by default.'),
  queryContains: filter.optional().describe('Case-insensitive literal substring of the tracked query.'),
  brand: filter.max(200).refine(name => Boolean(brandKeyFromText(name)), 'Supply a brand name.')
    .optional().describe('Also count this name in answer prose, even if it is not tracked.'),
  provider: filter.optional(),
  targetKey: filter.optional().describe('Advanced Property key.'),
  marketKey: filter.optional().describe('Advanced reporting market key.'),
  window: metricsWindowSchema.optional().describe('Defaults to all stored history.'),
  limit: z.number().int().min(1).max(200).optional().describe('Query/provider rows per page, default 100. Totals cover all rows.'),
  offset: z.number().int().nonnegative().optional(),
}).strict()
export type AnswerMentionsQuery = z.infer<typeof answerMentionsQuerySchema>

const count = z.number().int().nonnegative()
const counts = z.object({
  answerCount: count,
  brands: z.array(z.object({
    name: z.string(),
    domain: z.string().nullable(),
    targetKey: z.string().nullable(),
    mentionCount: count,
    answerCount: count.describe('Answers checked for this identity.'),
    uncheckedCount: count.describe('Answers in scope without a mention verdict for this identity.'),
  })),
  requestedBrand: z.object({ name: z.string(), mentionCount: count }).nullable(),
  observedNames: z.array(z.object({ name: z.string(), answerCount: count }))
    .describe('Heuristically extracted names. These can overlap tracked identities and are not exhaustive.'),
})
export const answerMentionsResponseSchema = counts.extend({
  project: z.string(),
  queryClass: z.union([queryClassSchema, z.literal('pooled')]),
  queryContains: z.string().nullable(),
  provider: z.string().nullable(),
  targetKey: z.string().nullable(),
  marketKey: z.string().nullable(),
  window: metricsWindowSchema,
  rows: z.array(counts.extend({ query: z.string(), provider: z.string() })),
  totalRows: count,
  nextOffset: count.nullable(),
})
export type AnswerMentionsResponse = z.infer<typeof answerMentionsResponseSchema>
