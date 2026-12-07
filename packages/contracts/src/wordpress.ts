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

export const WORDPRESS_POST_REFERENCE_META_KEY = '_canonry_reference'

const wordpressPostReferenceSchema = z.string().min(1).max(200)
  .refine(value => value === value.trim() && !hasControlChar(value), {
    message: 'reference must not have leading or trailing whitespace or control characters',
  })

export const wordpressPostStatusFilterSchema = z.enum(['draft', 'pending', 'future', 'publish'])

export const wordpressListPostsInputSchema = z.strictObject({
  status: wordpressPostStatusFilterSchema.optional(),
  reference: wordpressPostReferenceSchema.optional(),
  cursor: z.string().min(1).max(500).optional(),
})
export type WordpressListPostsInput = z.infer<typeof wordpressListPostsInputSchema>

const wordpressPostTermsSchema = z.array(z.number().int().positive())
const wordpressPostInputFields = {
  title: z.string().refine(value => value.trim().length > 0, 'title must not be empty'),
  slug: z.string().min(1).max(200).regex(/^(?:[a-z0-9_-]|%[0-9a-f]{2})+$/u,
    'slug must be a WordPress slug using lowercase letters, digits, hyphens, underscores, or percent-encoded characters'),
  content: z.string().optional(),
  excerpt: z.string().optional(),
  categories: wordpressPostTermsSchema.optional(),
  tags: wordpressPostTermsSchema.optional(),
  author: z.number().int().positive().optional(),
  featuredMedia: z.number().int().nonnegative().optional(),
}

export const wordpressCreatePostInputSchema = z.strictObject({
  ...wordpressPostInputFields,
  reference: wordpressPostReferenceSchema.optional(),
  noReference: z.literal(true).optional(),
}).refine(input => (input.reference !== undefined) !== (input.noReference === true), {
  message: 'Provide reference or explicitly opt out with noReference',
})
export type WordpressCreatePostInput = z.infer<typeof wordpressCreatePostInputSchema>

export const wordpressUpdatePostInputSchema = z.strictObject(wordpressPostInputFields).partial().extend({
  expectedModified: z.iso.datetime({ offset: true }),
}).refine(input => Object.keys(wordpressPostInputFields).some(key => input[key as keyof typeof wordpressPostInputFields] !== undefined), {
  message: 'Provide at least one post field to update',
})
export type WordpressUpdatePostInput = z.infer<typeof wordpressUpdatePostInputSchema>

export const wordpressCreatePostRequestSchema = wordpressCreatePostInputSchema.safeExtend({
  env: wordpressEnvSchema.optional(),
})
export const wordpressUpdatePostRequestSchema = wordpressUpdatePostInputSchema.safeExtend({
  env: wordpressEnvSchema.optional(),
})

export const wordpressPostSummaryDtoSchema = z.object({
  id: z.number().int().positive(),
  slug: z.string(),
  title: z.string(),
  status: z.string(),
  modifiedAt: z.iso.datetime().nullable(),
  link: z.string().nullable(),
  reference: z.string().nullable(),
})
export type WordpressPostSummaryDto = z.infer<typeof wordpressPostSummaryDtoSchema>

export const wordpressPostListDtoSchema = z.object({
  env: wordpressEnvSchema,
  posts: z.array(wordpressPostSummaryDtoSchema),
  nextCursor: z.string().nullable(),
})
export type WordpressPostListDto = z.infer<typeof wordpressPostListDtoSchema>

export const wordpressPostDetailDtoSchema = wordpressPostSummaryDtoSchema.extend({
  env: wordpressEnvSchema,
  content: z.string(),
  excerpt: z.string(),
  categories: wordpressPostTermsSchema,
  tags: wordpressPostTermsSchema,
  author: z.number().int().nonnegative(),
  featuredMedia: z.number().int().nonnegative(),
})
export type WordpressPostDetailDto = z.infer<typeof wordpressPostDetailDtoSchema>

export const wordpressPostCreateDtoSchema = wordpressPostDetailDtoSchema.extend({
  adopted: z.boolean(),
})
export type WordpressPostCreateDto = z.infer<typeof wordpressPostCreateDtoSchema>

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

export const wordpressPageSchemaDtoSchema = z.object({
  env: wordpressEnvSchema,
  slug: z.string(),
  blocks: z.array(wordpressSchemaBlockDtoSchema),
})
export type WordpressPageSchemaDto = z.infer<typeof wordpressPageSchemaDtoSchema>

export const wordpressStagingStatusDtoSchema = z.object({
  stagingConfigured: z.boolean(),
  stagingUrl: z.string().nullable(),
  wpStagingActive: z.boolean(),
  adminUrl: z.string(),
})
export type WordpressStagingStatusDto = z.infer<typeof wordpressStagingStatusDtoSchema>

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

export const WORDPRESS_MEDIA_MAX_BYTES = 10 * 1024 * 1024
/** JSON space for base64 image bytes and their REST or MCP request envelope. */
export const WORDPRESS_MEDIA_UPLOAD_BODY_LIMIT = 16 * 1024 * 1024
export const WORDPRESS_MEDIA_MAX_BASE64_LENGTH = Math.ceil(WORDPRESS_MEDIA_MAX_BYTES / 3) * 4
export const WORDPRESS_MEDIA_MAX_FILENAME_LENGTH = 255

export const WORDPRESS_MEDIA_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const

export const wordpressMediaMimeTypeSchema = z.enum(WORDPRESS_MEDIA_MIME_TYPES)
export type WordpressMediaMimeType = z.infer<typeof wordpressMediaMimeTypeSchema>

export const wordpressMediaDtoSchema = z.object({
  id: z.number().int().positive(),
  sourceUrl: z.string(),
  mimeType: z.string(),
  title: z.string().optional(),
  altText: z.string().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
})
export type WordpressMediaDto = z.infer<typeof wordpressMediaDtoSchema>

const WORDPRESS_MEDIA_EXTENSION_TO_MIME: Readonly<Record<string, WordpressMediaMimeType>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

const WORDPRESS_MEDIA_MIME_SET: ReadonlySet<string> = new Set(WORDPRESS_MEDIA_MIME_TYPES)

const BASE64_DECODE_TABLE = (() => {
  const table = new Int16Array(128).fill(-1)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  for (let i = 0; i < alphabet.length; i += 1) {
    table[alphabet.charCodeAt(i)] = i
  }
  return table
})()

export function detectWordpressMediaMimeType(bytes: Uint8Array): WordpressMediaMimeType | null {
  if (
    bytes.length >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (
    bytes.length >= 3
    && bytes[0] === 0xff
    && bytes[1] === 0xd8
    && bytes[2] === 0xff
  ) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 12
    && bytes[0] === 0x52
    && bytes[1] === 0x49
    && bytes[2] === 0x46
    && bytes[3] === 0x46
    && bytes[8] === 0x57
    && bytes[9] === 0x45
    && bytes[10] === 0x42
    && bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  if (
    bytes.length >= 6
    && bytes[0] === 0x47
    && bytes[1] === 0x49
    && bytes[2] === 0x46
    && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39)
    && bytes[5] === 0x61
  ) {
    return 'image/gif'
  }
  return null
}

export function expectedWordpressMediaMimeForFilename(filename: string): WordpressMediaMimeType | null {
  const dotIndex = filename.lastIndexOf('.')
  if (dotIndex <= 0) return null
  const ext = filename.slice(dotIndex).toLowerCase()
  return WORDPRESS_MEDIA_EXTENSION_TO_MIME[ext] ?? null
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function validateWordpressMediaFilename(
  filename: string,
): { ok: true; filename: string; expectedMimeType: WordpressMediaMimeType } | { ok: false; message: string } {
  if (typeof filename !== 'string' || filename.length === 0) {
    return { ok: false, message: 'filename is required and must be a non-empty string' }
  }
  if (filename.length > WORDPRESS_MEDIA_MAX_FILENAME_LENGTH) {
    return { ok: false, message: `filename must be at most ${WORDPRESS_MEDIA_MAX_FILENAME_LENGTH} characters` }
  }
  if (filename !== filename.trim()) {
    return { ok: false, message: 'filename must not have leading or trailing whitespace' }
  }
  if (
    hasControlChar(filename)
    || filename.includes('/')
    || filename.includes('\\')
    || filename.includes('..')
    || filename.includes('"')
    || filename.startsWith('.')
  ) {
    return { ok: false, message: 'filename must be a path-safe single filename without traversal or control characters' }
  }
  const dotIndex = filename.lastIndexOf('.')
  if (dotIndex <= 0 || filename.slice(0, dotIndex).trim().length === 0) {
    return { ok: false, message: 'filename must include a non-empty name and allowed image extension (.png, .jpg, .jpeg, .webp, .gif)' }
  }
  const expectedMimeType = expectedWordpressMediaMimeForFilename(filename)
  if (!expectedMimeType) {
    return { ok: false, message: 'filename must end with an allowed image extension (.png, .jpg, .jpeg, .webp, .gif)' }
  }
  return { ok: true, filename, expectedMimeType }
}

export function validateWordpressMediaBytes(
  bytes: Uint8Array,
  opts: { filename: string; mimeType?: string },
): { ok: true; filename: string; mimeType: WordpressMediaMimeType } | { ok: false; message: string } {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    return { ok: false, message: 'Media file must not be empty' }
  }
  if (bytes.byteLength > WORDPRESS_MEDIA_MAX_BYTES) {
    return { ok: false, message: 'Media file exceeds maximum allowed size of 10 MB' }
  }

  const filenameCheck = validateWordpressMediaFilename(opts.filename)
  if (!filenameCheck.ok) return filenameCheck

  if (opts.mimeType !== undefined && !WORDPRESS_MEDIA_MIME_SET.has(opts.mimeType)) {
    return { ok: false, message: 'Unsupported mimeType; allowed types are image/png, image/jpeg, image/webp, image/gif' }
  }

  const detectedMimeType = detectWordpressMediaMimeType(bytes)
  if (!detectedMimeType) {
    return { ok: false, message: 'Unsupported or unrecognized image format; file magic bytes must be PNG, JPEG, WebP, or GIF' }
  }

  if (opts.mimeType !== undefined && opts.mimeType !== detectedMimeType) {
    return { ok: false, message: `Media mimeType "${opts.mimeType}" does not match file contents (detected ${detectedMimeType})` }
  }

  if (filenameCheck.expectedMimeType !== detectedMimeType) {
    return { ok: false, message: `Filename "${opts.filename}" extension does not match file contents (detected ${detectedMimeType})` }
  }

  return { ok: true, filename: filenameCheck.filename, mimeType: detectedMimeType }
}

export function decodeWordpressMediaBase64(
  dataBase64: string,
): { ok: true; bytes: Uint8Array } | { ok: false; message: string } {
  if (typeof dataBase64 !== 'string' || dataBase64.length === 0) {
    return { ok: false, message: 'dataBase64 must be a valid non-empty base64 string' }
  }
  if (dataBase64.length > WORDPRESS_MEDIA_MAX_BASE64_LENGTH) {
    return { ok: false, message: 'Media file exceeds maximum allowed size of 10 MB' }
  }
  if (dataBase64.length % 4 !== 0) {
    return { ok: false, message: 'dataBase64 must be a valid non-empty base64 string' }
  }

  let padding = 0
  if (dataBase64.endsWith('==')) padding = 2
  else if (dataBase64.endsWith('=')) padding = 1

  const byteLength = (dataBase64.length / 4) * 3 - padding
  if (byteLength <= 0) {
    return { ok: false, message: 'Media file must not be empty' }
  }
  if (byteLength > WORDPRESS_MEDIA_MAX_BYTES) {
    return { ok: false, message: 'Media file exceeds maximum allowed size of 10 MB' }
  }

  const out = new Uint8Array(byteLength)
  let outOffset = 0
  const dataLen = dataBase64.length - padding

  for (let i = 0; i < dataBase64.length; i += 4) {
    const c0 = dataBase64.charCodeAt(i)
    const c1 = dataBase64.charCodeAt(i + 1)
    const v0 = c0 < 128 ? BASE64_DECODE_TABLE[c0]! : -1
    const v1 = c1 < 128 ? BASE64_DECODE_TABLE[c1]! : -1
    if (v0 < 0 || v1 < 0) {
      return { ok: false, message: 'dataBase64 must be a valid non-empty base64 string' }
    }

    const isLast = i + 4 === dataBase64.length
    if (isLast && padding === 2) {
      if ((v1 & 0x0f) !== 0) {
        return { ok: false, message: 'dataBase64 must be a valid non-empty base64 string' }
      }
      out[outOffset++] = (v0 << 2) | (v1 >> 4)
      break
    }

    if (i + 2 >= dataLen) {
      return { ok: false, message: 'dataBase64 must be a valid non-empty base64 string' }
    }
    const c2 = dataBase64.charCodeAt(i + 2)
    const v2 = c2 < 128 ? BASE64_DECODE_TABLE[c2]! : -1
    if (v2 < 0) {
      return { ok: false, message: 'dataBase64 must be a valid non-empty base64 string' }
    }

    if (isLast && padding === 1) {
      if ((v2 & 0x03) !== 0) {
        return { ok: false, message: 'dataBase64 must be a valid non-empty base64 string' }
      }
      out[outOffset++] = (v0 << 2) | (v1 >> 4)
      out[outOffset++] = ((v1 & 0x0f) << 4) | (v2 >> 2)
      break
    }

    const c3 = dataBase64.charCodeAt(i + 3)
    const v3 = c3 < 128 ? BASE64_DECODE_TABLE[c3]! : -1
    if (v3 < 0) {
      return { ok: false, message: 'dataBase64 must be a valid non-empty base64 string' }
    }

    out[outOffset++] = (v0 << 2) | (v1 >> 4)
    out[outOffset++] = ((v1 & 0x0f) << 4) | (v2 >> 2)
    out[outOffset++] = ((v2 & 0x03) << 6) | v3
  }

  return { ok: true, bytes: out }
}
