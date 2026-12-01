import { z } from 'zod'
import { calendarDateSchema } from './google-ads.js'

/**
 * Answerability: which of a project's evidence sources can answer a question,
 * for which dates, read from stored data only.
 *
 * An agent maps its question to signals by each signal's `answers` text and
 * reads only the signals that are `ready` and cover the period. A question no
 * signal covers has no Canonry data: the agent says what is missing instead of
 * estimating.
 */
export const answerabilitySignalSchema = z.enum([
  'ai-answers',
  'sentiment',
  'search-console',
  'google-analytics',
  'bing',
  'server-traffic',
  'business-profile',
  'agent-readiness',
  'seo-estimates',
  'backlinks',
  'chatgpt-ads',
  'google-ads',
  'tag-manager',
])
export const AnswerabilitySignals = answerabilitySignalSchema.enum
export type AnswerabilitySignal = z.infer<typeof answerabilitySignalSchema>

/**
 * - `ready`: set up, with stored data that is current.
 * - `stale`: stored data exists but is behind (a sync or check is overdue, or the source was disconnected).
 * - `failing`: the latest syncs failed in a row; any stored data stops at the last success.
 * - `empty`: set up, but nothing is stored yet.
 * - `not-set-up`: not connected or configured for this project.
 */
export const answerabilityStateSchema = z.enum(['ready', 'stale', 'failing', 'empty', 'not-set-up'])
export const AnswerabilityStates = answerabilityStateSchema.enum
export type AnswerabilityState = z.infer<typeof answerabilityStateSchema>

/** `day`: a daily series (any day in the range can be read). `check`: separate measurements at points in time. */
export const answerabilityUnitSchema = z.enum(['day', 'check'])
export const AnswerabilityUnits = answerabilityUnitSchema.enum
export type AnswerabilityUnit = z.infer<typeof answerabilityUnitSchema>

export const answerabilityCoverageSchema = z.enum(['full', 'partial', 'none'])
export const AnswerabilityCoverages = answerabilityCoverageSchema.enum
export type AnswerabilityCoverage = z.infer<typeof answerabilityCoverageSchema>

export const answerabilityQuerySchema = z.object({
  /** First day of the period the question is about, inclusive. Requires `to`. */
  from: calendarDateSchema.optional(),
  /** Last day of the period, inclusive. Requires `from`. */
  to: calendarDateSchema.optional(),
  /** Only these signals; every signal when omitted. */
  signals: z.array(answerabilitySignalSchema).min(1).optional(),
}).strict().superRefine((value, ctx) => {
  if ((value.from === undefined) !== (value.to === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'Pass both from and to, or neither.', path: [value.from === undefined ? 'from' : 'to'] })
  } else if (value.from !== undefined && value.to !== undefined && value.from > value.to) {
    ctx.addIssue({ code: 'custom', message: 'from must be on or before to.', path: ['from'] })
  }
})
export type AnswerabilityQuery = z.infer<typeof answerabilityQuerySchema>

const countSchema = z.number().int().nonnegative()
const dateTimeSchema = z.string().datetime({ offset: true })

export const answerabilityStoredSchema = z.object({
  unit: answerabilityUnitSchema,
  /** First stored day (`day`) or the day of the first check (`check`); null when nothing is stored. */
  from: calendarDateSchema.nullable(),
  /** Last stored day, or the day of the latest check. */
  to: calendarDateSchema.nullable(),
  /** Checks stored, for `check` signals; null for daily series. */
  checks: countSchema.nullable(),
})
export type AnswerabilityStored = z.infer<typeof answerabilityStoredSchema>

export const answerabilityPeriodSchema = z.object({
  coverage: answerabilityCoverageSchema,
  /** Checks inside the period, for `check` signals; null for daily series. */
  checks: countSchema.nullable(),
  note: z.string(),
})
export type AnswerabilityPeriod = z.infer<typeof answerabilityPeriodSchema>

export const answerabilitySignalDtoSchema = z.object({
  signal: answerabilitySignalSchema,
  label: z.string(),
  /** The questions this signal answers, in plain words. */
  answers: z.string(),
  state: answerabilityStateSchema,
  /** Why the signal is not `ready`; null when it is. */
  reason: z.string().nullable(),
  /** What is set up, in one sentence (engines, locations, sources); null when nothing is. */
  scope: z.string().nullable(),
  stored: answerabilityStoredSchema,
  /** The latest successful sync or check. */
  lastUpdatedAt: dateTimeSchema.nullable(),
  /** Present only when the request named a period. */
  period: answerabilityPeriodSchema.nullable(),
  /** What would make the signal ready, when it is not. Starting a sync or check needs approval. */
  nextStep: z.string().nullable(),
  /** MCP tools that read this signal's stored data. */
  readWith: z.array(z.string()),
  /** Limits to state with any answer from this signal. */
  caveats: z.array(z.string()),
})
export type AnswerabilitySignalDto = z.infer<typeof answerabilitySignalDtoSchema>

export const answerabilityDtoSchema = z.object({
  project: z.string(),
  generatedAt: dateTimeSchema,
  period: z.object({ from: calendarDateSchema, to: calendarDateSchema }).nullable(),
  /** Signal counts by state, over the signals returned. */
  summary: z.object({
    ready: countSchema,
    stale: countSchema,
    failing: countSchema,
    empty: countSchema,
    notSetUp: countSchema,
  }),
  signals: z.array(answerabilitySignalDtoSchema),
  /** The rule for a question none of the signals covers. */
  notCovered: z.string(),
})
export type AnswerabilityDto = z.infer<typeof answerabilityDtoSchema>
