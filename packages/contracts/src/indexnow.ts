import { z } from 'zod'

/**
 * IndexNow's rule for a key, as its own 422 answer states it: 8 to 128
 * characters, each a letter, a digit or a dash.
 */
export const INDEXNOW_KEY_PATTERN = /^[a-z0-9-]{8,128}$/i

/** The protocol's limit on URLs in one request. */
export const INDEXNOW_MAX_URLS_PER_REQUEST = 10_000

/** The most URLs one Canonry submission reads and sends, as up to five IndexNow requests. */
export const INDEXNOW_MAX_URLS_PER_CALL = 50_000
export const INDEXNOW_SUBMIT_BODY_LIMIT = 8 * 1024 * 1024

export const indexNowKeySchema = z.string().trim().regex(
  INDEXNOW_KEY_PATTERN,
  'An IndexNow key is 8 to 128 characters: letters, digits and dashes.',
)

export function isValidIndexNowKey(value: string): boolean {
  return INDEXNOW_KEY_PATTERN.test(value)
}

/**
 * A key's first and last characters: enough to tell two keys apart, never the
 * whole key. Up to four characters show at each end, and never more than half
 * of a short key.
 */
export function indexNowKeyPreview(key: string): string {
  const shown = Math.min(4, Math.floor(key.length / 4))
  return shown > 0 ? `${key.slice(0, shown)}…${key.slice(-shown)}` : '…'
}

/**
 * `text` with every occurrence of `key` replaced by its preview. The default
 * key file URL is `https://<host>/<key>.txt`, so URLs and fetch errors carry
 * the key: everything Canonry returns or logs about a key file goes through
 * here first.
 */
export function redactIndexNowKey(text: string, key: string): string {
  return key ? text.split(key).join(indexNowKeyPreview(key)) : text
}

/** Where IndexNow looks for the key file when no keyLocation is set: the root of the host. */
export function defaultIndexNowKeyFileUrl(origin: string, key: string): string {
  return new URL(`/${key}.txt`, origin).href
}

/**
 * What IndexNow did with one request. The HTTP status is kept beside it, so
 * this is a reading aid, never a replacement for the code:
 *
 * - `accepted`: 200, the URLs were submitted.
 * - `pending-key-validation`: 202, the URLs were received and IndexNow has not
 *   checked the key file yet. Normal for a new key.
 * - `rejected`: 400, 403 or 422. The request, the key or a URL is wrong;
 *   sending it again changes nothing.
 * - `rate-limited`: 429. IndexNow sends this for too many requests, and for a
 *   host it treats as spam.
 * - `failed`: a 5xx, any other answer, or no answer at all.
 */
export const indexNowSubmissionOutcomeSchema = z.enum(['accepted', 'pending-key-validation', 'rejected', 'rate-limited', 'failed'])
export type IndexNowSubmissionOutcome = z.infer<typeof indexNowSubmissionOutcomeSchema>
export const IndexNowSubmissionOutcomes = indexNowSubmissionOutcomeSchema.enum

/** The outcome for IndexNow's HTTP status; null means no answer arrived. */
export function indexNowSubmissionOutcome(httpStatus: number | null): IndexNowSubmissionOutcome {
  if (httpStatus === null) return IndexNowSubmissionOutcomes.failed
  if (httpStatus === 202) return IndexNowSubmissionOutcomes['pending-key-validation']
  if (httpStatus >= 200 && httpStatus < 300) return IndexNowSubmissionOutcomes.accepted
  if (httpStatus === 429) return IndexNowSubmissionOutcomes['rate-limited']
  if (httpStatus >= 400 && httpStatus < 500) return IndexNowSubmissionOutcomes.rejected
  return IndexNowSubmissionOutcomes.failed
}

/** True when IndexNow took the URLs: accepted, or received pending its key check. */
export function indexNowOutcomeTookUrls(submission: IndexNowSubmissionOutcome): boolean {
  return submission === IndexNowSubmissionOutcomes.accepted || submission === IndexNowSubmissionOutcomes['pending-key-validation']
}

export const indexNowSubmissionSourceSchema = z.enum(['urls', 'sitemap'])
export type IndexNowSubmissionSource = z.infer<typeof indexNowSubmissionSourceSchema>
export const IndexNowSubmissionSources = indexNowSubmissionSourceSchema.enum

/**
 * Why a key file check failed:
 * - `not-found`: HTTP 404 or 410.
 * - `http-error`: any other answer than 200.
 * - `empty`: HTTP 200 with an empty body.
 * - `different-content`: HTTP 200 with a body that is not exactly the key.
 * - `unreachable`: no answer, an answer that broke off, or this host refused
 *   to fetch the address.
 */
export const indexNowKeyFileProblemSchema = z.enum(['not-found', 'http-error', 'empty', 'different-content', 'unreachable'])
export type IndexNowKeyFileProblem = z.infer<typeof indexNowKeyFileProblemSchema>
export const IndexNowKeyFileProblems = indexNowKeyFileProblemSchema.enum

export const indexNowKeyFileCheckDtoSchema = z.object({
  host: z.string().describe('The host whose URLs this key file covers.'),
  url: z.string().describe('The key file URL, with the key shown as its preview.'),
  ok: z.boolean().describe('True when the file answered HTTP 200 with exactly the key.'),
  httpStatus: z.number().int().nullable().describe('The key file\'s HTTP status; null when no answer arrived.'),
  problem: indexNowKeyFileProblemSchema.nullable(),
  message: z.string(),
})
export type IndexNowKeyFileCheckDto = z.infer<typeof indexNowKeyFileCheckDtoSchema>

export const indexNowKeySetRequestSchema = z.strictObject({
  key: indexNowKeySchema,
  keyLocation: z.string().trim().min(1).nullable().optional()
    .describe('The key file\'s URL when it is not at the root of the host (https://<host>/<key>.txt). It must be on one of the project\'s domains. Null or omitted means the root.'),
})
export type IndexNowKeySetRequest = z.infer<typeof indexNowKeySetRequestSchema>

const indexNowSubmissionFields = {
  id: z.string(),
  submittedAt: z.string(),
  host: z.string(),
  source: indexNowSubmissionSourceSchema,
  sitemapUrl: z.string().nullable(),
  since: z.string().nullable().describe('The changed-since filter the URLs were selected with, or null.'),
  urlCount: z.number().int().nonnegative(),
  httpStatus: z.number().int().nullable().describe('IndexNow\'s HTTP status; null when no answer arrived.'),
  outcome: indexNowSubmissionOutcomeSchema,
  message: z.string().nullable().describe('IndexNow\'s own message for a refusal, or why no answer arrived.'),
}

/** One request sent to IndexNow, as the submit route reports it (its URLs are listed on the host). */
export const indexNowSubmissionRecordDtoSchema = z.object(indexNowSubmissionFields)
export type IndexNowSubmissionRecordDto = z.infer<typeof indexNowSubmissionRecordDtoSchema>

/** One recorded request to IndexNow, with the URLs it carried. */
export const indexNowSubmissionDtoSchema = z.object({
  ...indexNowSubmissionFields,
  urls: z.array(z.string()),
})
export type IndexNowSubmissionDto = z.infer<typeof indexNowSubmissionDtoSchema>

export const indexNowSubmissionsResponseDtoSchema = z.object({
  submissions: z.array(indexNowSubmissionDtoSchema),
})
export type IndexNowSubmissionsResponseDto = z.infer<typeof indexNowSubmissionsResponseDtoSchema>

export const indexNowStatusDtoSchema = z.object({
  configured: z.boolean(),
  keyPreview: z.string().nullable().describe('The key\'s first and last characters, never the whole key.'),
  keyLocation: z.string().nullable().describe('The custom key file URL, with the key shown as its preview; null when the key file sits at the root of each host.'),
  host: z.string().nullable().describe('The host the saved key file covers: keyLocation\'s host when one is saved, otherwise the project\'s own host.'),
  keyFileUrl: z.string().nullable().describe('The key file IndexNow reads for that host, with the key shown as its preview. The doctor check indexnow.key-file fetches this file.'),
  updatedAt: z.string().nullable(),
  lastSubmission: indexNowSubmissionRecordDtoSchema.nullable(),
})
export type IndexNowStatusDto = z.infer<typeof indexNowStatusDtoSchema>

export const indexNowKeyRemoveResponseDtoSchema = z.object({
  removed: z.boolean().describe('False when the project had no key.'),
})
export type IndexNowKeyRemoveResponseDto = z.infer<typeof indexNowKeyRemoveResponseDtoSchema>

/** A date (YYYY-MM-DD) or a date and time with a UTC offset. */
export const indexNowSinceSchema = z.union([z.iso.date(), z.iso.datetime({ offset: true })])

export const indexNowSubmitRequestSchema = z.strictObject({
  urls: z.array(z.string()).max(INDEXNOW_MAX_URLS_PER_CALL).optional()
    .describe('Up to 50,000 pages in an 8 MiB JSON request. Omit when using a sitemap.'),
  sitemap: z.boolean().optional()
    .describe('Submit the pages in the project\'s sitemap, https://<host>/sitemap.xml unless sitemapUrl names another.'),
  sitemapUrl: z.string().trim().min(1).optional().describe('The sitemap to read. Implies sitemap.'),
  since: indexNowSinceSchema.optional()
    .describe('Only sitemap pages whose <lastmod> is on or after this date (YYYY-MM-DD, or a date and time with an offset). Implies sitemap.'),
  approvalDigest: z.string().regex(/^[a-f0-9]{64}$/).optional()
    .describe('Required for a sitemap send. Use the digest from the dry run after approving the exact URLs.'),
  dryRun: z.boolean().optional()
    .describe('Check the key file and list the URLs that would be sent, without sending or recording anything.'),
}).refine(body => new TextEncoder().encode(JSON.stringify(body)).byteLength <= INDEXNOW_SUBMIT_BODY_LIMIT,
  'IndexNow submission JSON cannot exceed 8 MiB. Split the URLs into smaller groups.')
export type IndexNowSubmitRequest = z.infer<typeof indexNowSubmitRequestSchema>

export const indexNowRejectedUrlReasonSchema = z.enum(['invalid-url', 'not-project-domain', 'outside-key-directory'])
export type IndexNowRejectedUrlReason = z.infer<typeof indexNowRejectedUrlReasonSchema>
export const IndexNowRejectedUrlReasons = indexNowRejectedUrlReasonSchema.enum

export const indexNowRejectedUrlDtoSchema = z.object({
  url: z.string(),
  reason: indexNowRejectedUrlReasonSchema,
  message: z.string(),
})
export type IndexNowRejectedUrlDto = z.infer<typeof indexNowRejectedUrlDtoSchema>

export const indexNowHostResultDtoSchema = z.object({
  host: z.string(),
  keyFile: indexNowKeyFileCheckDtoSchema,
  urls: z.array(z.string()).describe('The URLs selected on this host: sent, or that would be sent.'),
  submissions: z.array(indexNowSubmissionRecordDtoSchema)
    .describe('The requests sent for this host, up to 10,000 URLs each, in the order of urls. Empty for a dry run or a failed key file.'),
})
export type IndexNowHostResultDto = z.infer<typeof indexNowHostResultDtoSchema>

export const indexNowSubmitResponseDtoSchema = z.object({
  dryRun: z.boolean(),
  approvalDigest: z.string().optional().describe('Returned by a sitemap preview with verified hosts. Approves only this selection.'),
  source: indexNowSubmissionSourceSchema,
  sitemapUrl: z.string().nullable(),
  since: z.string().nullable(),
  summary: z.object({
    found: z.number().int().nonnegative().describe('URLs named, or read from the sitemap, without duplicates.'),
    unchanged: z.number().int().nonnegative().describe('Sitemap URLs whose <lastmod> is before since.'),
    withoutLastmod: z.number().int().nonnegative().describe('Sitemap URLs with no readable <lastmod>, left out because since was set.'),
    rejected: z.number().int().nonnegative().describe('URLs refused before sending, listed in rejected.'),
    selected: z.number().int().nonnegative().describe('URLs that passed every filter: found minus unchanged, withoutLastmod and rejected.'),
    sent: z.number().int().nonnegative().describe('Selected URLs in requests sent to IndexNow, whatever it answered.'),
    accepted: z.number().int().nonnegative().describe('Sent URLs that IndexNow accepted (200) or received pending its key check (202).'),
    notSent: z.number().int().nonnegative().describe('Selected URLs not sent: a dry run, or their host\'s key file check failed.'),
  }),
  rejected: z.array(indexNowRejectedUrlDtoSchema),
  hosts: z.array(indexNowHostResultDtoSchema),
})
export type IndexNowSubmitResponseDto = z.infer<typeof indexNowSubmitResponseDtoSchema>
