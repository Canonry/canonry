import { z } from 'zod'

export const seoFundingModeSchema = z.enum(['self-hosted', 'hosted'])
export const SeoFundingModes = seoFundingModeSchema.enum
/** Whether AI answers may also run on this connection's account. Off unless set, because it spends outside `policy`. A hosted install never does. */
const aiAnswersSchema = z.boolean().optional()
/** Host-only configuration. Neither credentials nor monetary policy enter project DTOs. */
export const seoInstallConfigSchema = z.object({
  enabled: z.boolean(),
  fundingMode: seoFundingModeSchema,
  policy: z.object({
    maxRunCostMicros: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    accountDailyLimitMicros: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    accountMonthlyLimitMicros: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    projectMonthlyLimitMicros: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  }).strict(),
  connections: z.record(z.string().min(1).max(100), z.discriminatedUnion('provider', [z.object({
    provider: z.literal('dataforseo'),
    label: z.string().min(1).max(120),
    enabled: z.boolean(),
    /** Leave both out to use the account saved for AI answers (`providers.dataforseo.apiKey`, as `login:password`). */
    login: z.string().trim().min(1).max(320).optional(),
    password: z.string().min(1).max(1000).optional(),
    aiAnswers: aiAnswersSchema,
  }).strict().refine(value => (value.login === undefined) === (value.password === undefined), 'Set both login and password, or neither'), z.object({
    provider: z.literal('cloro'),
    label: z.string().min(1).max(120),
    enabled: z.boolean(),
    /** Leave it out to use the key saved for AI answers (`providers.cloro.apiKey`). */
    apiKey: z.string().trim().min(1).max(1000).optional(),
    aiAnswers: aiAnswersSchema,
    /** What one cloro credit costs this host, in microUSD (800 is $30 for 37,500 credits). cloro bills in credits, never in money. */
    creditMicros: z.number().int().positive().max(1_000_000),
  }).strict()])),
}).strict()
export type SeoInstallConfig = z.infer<typeof seoInstallConfigSchema>
