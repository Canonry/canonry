import { z } from 'zod'
import { batchItemErrorCodeSchema } from './batch-item-errors.js'

export const wordpressEnvSchema = z.enum(['live', 'staging'])
export type WordpressEnv = z.infer<typeof wordpressEnvSchema>

export const wordpressConnectionDtoSchema = z.object({
  projectName: z.string(),
  url: z.string(),
  stagingUrl: z.string().optional(),
  username: z.string(),
  defaultEnv: wordpressEnvSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type WordpressConnectionDto = z.infer<typeof wordpressConnectionDtoSchema>

export const wordpressSiteStatusDtoSchema = z.object({
  url: z.string(),
  reachable: z.boolean(),
  pageCount: z.number().nullable().optional(),
  version: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  plugins: z.array(z.string()).optional(),
  authenticatedUser: z.object({
    id: z.number(),
    slug: z.string(),
  }).nullable().optional(),
})
export type WordpressSiteStatusDto = z.infer<typeof wordpressSiteStatusDtoSchema>

export const wordpressStatusDtoSchema = z.object({
  connected: z.boolean(),
  projectName: z.string(),
  defaultEnv: wordpressEnvSchema,
  live: wordpressSiteStatusDtoSchema.nullable(),
  staging: wordpressSiteStatusDtoSchema.nullable(),
  adminUrl: z.string().nullable().optional(),
})
export type WordpressStatusDto = z.infer<typeof wordpressStatusDtoSchema>

export const wordpressPageSummaryDtoSchema = z.object({
  id: z.number(),
  slug: z.string(),
  title: z.string(),
  status: z.string(),
  modifiedAt: z.string().nullable().optional(),
  link: z.string().nullable().optional(),
})
export type WordpressPageSummaryDto = z.infer<typeof wordpressPageSummaryDtoSchema>

export const wordpressPageListDtoSchema = z.object({
  env: wordpressEnvSchema,
  pages: z.array(wordpressPageSummaryDtoSchema),
})
export type WordpressPageListDto = z.infer<typeof wordpressPageListDtoSchema>

export const wordpressSeoStateDtoSchema = z.object({
  title: z.string().nullable(),
  description: z.string().nullable(),
  noindex: z.boolean().nullable(),
  writable: z.boolean().default(false),
  writeTargets: z.array(z.string()).default([]),
})
export type WordpressSeoStateDto = z.infer<typeof wordpressSeoStateDtoSchema>

export const wordpressSchemaBlockDtoSchema = z.object({
  type: z.string(),
  json: z.record(z.string(), z.unknown()),
})
export type WordpressSchemaBlockDto = z.infer<typeof wordpressSchemaBlockDtoSchema>

export const wordpressPageDetailDtoSchema = wordpressPageSummaryDtoSchema.extend({
  env: wordpressEnvSchema,
  content: z.string(),
  featuredMedia: z.number().int().nonnegative().nullable().optional(),
  seo: wordpressSeoStateDtoSchema,
  schemaBlocks: z.array(wordpressSchemaBlockDtoSchema).default([]),
})
export type WordpressPageDetailDto = z.infer<typeof wordpressPageDetailDtoSchema>

export const wordpressDiffPageDtoSchema = wordpressPageDetailDtoSchema.extend({
  contentHash: z.string(),
  contentSnippet: z.string(),
})
export type WordpressDiffPageDto = z.infer<typeof wordpressDiffPageDtoSchema>

export const wordpressManualAssistDtoSchema = z.object({
  manualRequired: z.literal(true),
  targetUrl: z.string(),
  adminUrl: z.string().nullable().optional(),
  content: z.string(),
  nextSteps: z.array(z.string()).default([]),
})
export type WordpressManualAssistDto = z.infer<typeof wordpressManualAssistDtoSchema>

export const wordpressLlmsTxtDtoSchema = z.object({
  env: wordpressEnvSchema,
  url: z.string(),
  /** The file's text; null when the site does not serve /llms.txt or the fetch fails. */
  content: z.string().nullable(),
})
export type WordpressLlmsTxtDto = z.infer<typeof wordpressLlmsTxtDtoSchema>

export const wordpressAuditIssueDtoSchema = z.object({
  slug: z.string(),
  severity: z.enum(['high', 'medium', 'low']),
  code: z.enum([
    'noindex',
    'missing-seo-title',
    'missing-meta-description',
    'missing-schema',
    'thin-content',
  ]),
  message: z.string(),
})
export type WordpressAuditIssueDto = z.infer<typeof wordpressAuditIssueDtoSchema>

export const wordpressAuditPageDtoSchema = z.object({
  slug: z.string(),
  title: z.string(),
  status: z.string(),
  wordCount: z.number(),
  seo: wordpressSeoStateDtoSchema,
  schemaPresent: z.boolean(),
  issues: z.array(wordpressAuditIssueDtoSchema).default([]),
})
export type WordpressAuditPageDto = z.infer<typeof wordpressAuditPageDtoSchema>

export const wordpressAuditDtoSchema = z.object({
  env: wordpressEnvSchema,
  pages: z.array(wordpressAuditPageDtoSchema),
  issues: z.array(wordpressAuditIssueDtoSchema),
})
export type WordpressAuditDto = z.infer<typeof wordpressAuditDtoSchema>

export const wordpressBulkMetaEntryResultDtoSchema = z.object({
  slug: z.string(),
  status: z.enum(['applied', 'skipped', 'manual']),
  error: z.string().optional(),
  manualAssist: wordpressManualAssistDtoSchema.optional(),
})
export type WordpressBulkMetaEntryResultDto = z.infer<typeof wordpressBulkMetaEntryResultDtoSchema>

export const wordpressBulkMetaResultDtoSchema = z.object({
  env: wordpressEnvSchema,
  strategy: z.enum(['plugin', 'manual']),
  results: z.array(wordpressBulkMetaEntryResultDtoSchema),
})
export type WordpressBulkMetaResultDto = z.infer<typeof wordpressBulkMetaResultDtoSchema>

export const wordpressSchemaDeployEntryResultDtoSchema = z.object({
  slug: z.string(),
  status: z.enum(['deployed', 'stripped', 'skipped', 'failed']),
  schemasInjected: z.array(z.string()).optional(),
  manualAssist: wordpressManualAssistDtoSchema.optional(),
  error: z.string().optional(),
  code: batchItemErrorCodeSchema.optional().describe(
    'Set on every page not deployed: FORBIDDEN when WordPress stripped the schema (the user lacks unfiltered_html) or refused the credentials, NOT_FOUND when the page does not exist, VALIDATION_ERROR for an unsupported schema type or another rejected write (the CLI exits 1); PROVIDER_ERROR when WordPress was rate limited, failed (5xx) or did not answer (the CLI exits 2).',
  ),
})
export type WordpressSchemaDeployEntryResultDto = z.infer<typeof wordpressSchemaDeployEntryResultDtoSchema>

export const wordpressSchemaDeployResultDtoSchema = z.object({
  env: wordpressEnvSchema,
  results: z.array(wordpressSchemaDeployEntryResultDtoSchema),
})
export type WordpressSchemaDeployResultDto = z.infer<typeof wordpressSchemaDeployResultDtoSchema>

export const wordpressSchemaStatusPageDtoSchema = z.object({
  slug: z.string(),
  title: z.string(),
  canonrySchemas: z.array(z.string()),
  thirdPartySchemas: z.array(z.string()),
  hasCanonrySchema: z.boolean(),
})
export type WordpressSchemaStatusPageDto = z.infer<typeof wordpressSchemaStatusPageDtoSchema>

export const wordpressSchemaStatusResultDtoSchema = z.object({
  env: wordpressEnvSchema,
  pages: z.array(wordpressSchemaStatusPageDtoSchema),
})
export type WordpressSchemaStatusResultDto = z.infer<typeof wordpressSchemaStatusResultDtoSchema>

export const wordpressOnboardStepDtoSchema = z.object({
  name: z.string(),
  status: z.enum(['completed', 'skipped', 'failed']),
  summary: z.string().optional(),
  error: z.string().optional(),
})
export type WordpressOnboardStepDto = z.infer<typeof wordpressOnboardStepDtoSchema>

export const wordpressOnboardResultDtoSchema = z.object({
  projectName: z.string(),
  steps: z.array(wordpressOnboardStepDtoSchema),
})
export type WordpressOnboardResultDto = z.infer<typeof wordpressOnboardResultDtoSchema>

export const wordpressDiffDtoSchema = z.object({
  slug: z.string(),
  live: wordpressDiffPageDtoSchema,
  staging: wordpressDiffPageDtoSchema,
  hasDifferences: z.boolean(),
  differences: z.object({
    title: z.boolean(),
    slug: z.boolean(),
    content: z.boolean(),
    seoTitle: z.boolean(),
    seoDescription: z.boolean(),
    noindex: z.boolean(),
    schema: z.boolean(),
  }),
})
export type WordpressDiffDto = z.infer<typeof wordpressDiffDtoSchema>
