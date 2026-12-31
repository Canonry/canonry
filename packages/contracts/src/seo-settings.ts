import { z } from 'zod'
import { seoCapabilitySchema, seoProviderSchema } from './seo.js'

/**
 * What SEO data may cost, in microUSD (1,000,000 is $1). AI answers on the same account are not counted.
 * Requests stop once the recorded charges reach a limit, so the request that reaches it can pass it.
 */
export const seoSpendingLimitsSchema = z.object({
  maxRunCostMicros: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).describe('One update sends no further request once it has cost this much.'),
  accountDailyLimitMicros: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).describe('One account sends no further request that day once it has cost this much.'),
  accountMonthlyLimitMicros: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).describe('One account sends no further request that month once it has cost this much.'),
  projectMonthlyLimitMicros: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).describe('One project sends no further request that month once it has cost this much.'),
}).strict()
export type SeoSpendingLimits = z.infer<typeof seoSpendingLimitsSchema>

/** `usd-micros` is a price, typed in dollars and saved in microUSD. The value of the other kinds is never returned. */
export const seoAccountFieldKindSchema = z.enum(['text', 'secret', 'usd-micros'])
export const SeoAccountFieldKinds = seoAccountFieldKindSchema.enum
export const seoAccountFieldSchema = z.object({
  key: z.string(), label: z.string(), kind: seoAccountFieldKindSchema, help: z.string().optional(),
}).strict()
export type SeoAccountField = z.infer<typeof seoAccountFieldSchema>

/** Whose credentials an SEO account runs on: its own, the key saved for AI answers from the same vendor, or none yet. */
export const seoAccountSourceSchema = z.enum(['own', 'ai-answers', 'missing'])
export const SeoAccountSources = seoAccountSourceSchema.enum

/** Credential-free: a login, password or key is only ever named in `savedFields`. */
export const seoSettingsDtoSchema = z.object({
  enabled: z.boolean(),
  editable: z.boolean(),
  notEditableReason: z.string().nullable(),
  aiAnswersAllowed: z.boolean().describe('Whether an account here may also run AI answers. Never on a hosted install.'),
  revision: z.string(),
  limits: seoSpendingLimitsSchema.nullable().describe('Null until someone sets them, and no account can be added before. Also null when a hosted install withholds them from the caller.'),
  accounts: z.array(z.object({
    id: z.string(), provider: seoProviderSchema, label: z.string(), enabled: z.boolean(),
    source: seoAccountSourceSchema,
    aiAnswers: z.boolean().describe('Whether AI answers may run on this account\'s own credentials. That spending is outside `limits`.'),
    savedFields: z.array(z.string()),
    prices: z.record(z.string(), z.number()).describe('Saved `usd-micros` fields by key.'),
    reports: z.array(seoCapabilitySchema),
    aiAnswerProjectCount: z.number().int().nonnegative().describe('Projects whose AI checks run on this account. Zero while AI answers have a key of their own.'),
    projectCount: z.number().int().nonnegative().describe('Projects with a saved SEO profile that reads from this account.'),
  }).strict()),
  providers: z.array(z.object({
    id: seoProviderSchema, displayName: z.string(), keyUrl: z.string(), reports: z.array(seoCapabilitySchema),
    fields: z.array(seoAccountFieldSchema),
    keySavedForAiAnswers: z.boolean().describe('Whether an account can be added without credentials of its own.'),
  }).strict()),
}).strict()
export type SeoSettingsDto = z.infer<typeof seoSettingsDtoSchema>

export const seoAccountUpdateSchema = z.object({
  provider: seoProviderSchema.optional().describe('Required for a new account, and fixed after that.'),
  label: z.string().trim().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  aiAnswers: z.boolean().optional(),
  values: z.record(z.string(), z.union([z.string().min(1).max(1000), z.number()]).nullable()).optional()
    .describe('Vendor fields by key, from `providers[].fields`. Null removes one. Credentials left out of a new account mean the key saved for AI answers.'),
}).strict()
export type SeoAccountUpdate = z.infer<typeof seoAccountUpdateSchema>

/** One change, saved whole or not at all. What it leaves out stays. */
export const seoSettingsUpdateSchema = z.object({
  expectedRevision: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
  limits: seoSpendingLimitsSchema.partial().optional(),
  endAiAnswers: z.boolean().optional()
    .describe('Confirms a change that leaves projects listed in `aiAnswerProjectCount` without the account their AI checks run on.'),
  accounts: z.record(z.string().min(1).max(100), seoAccountUpdateSchema.nullable()).optional()
    .describe('Accounts to add or change, by id. Null removes one; its saved results stay.'),
}).strict().refine(value => value.enabled !== undefined || value.limits !== undefined || value.accounts !== undefined, 'Change at least one setting')
export type SeoSettingsUpdate = z.infer<typeof seoSettingsUpdateSchema>
