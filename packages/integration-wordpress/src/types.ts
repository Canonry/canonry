import type { BatchItemErrorCode, WordpressEnv, WordpressMediaMimeType } from '@canonry/canonry-contracts'

export interface WordpressConnectionRecord {
  projectName: string
  url: string
  stagingUrl?: string
  username: string
  appPassword: string
  defaultEnv: WordpressEnv
  createdAt: string
  updatedAt: string
}

/**
 * The fetch every request the client makes goes through, the site's REST API,
 * its rendered pages and its llms.txt alike. Defaults to global `fetch`. A host
 * that must not let a site steer it to internal addresses passes one that
 * checks every address it dials and every redirect hop.
 */
export type WordpressFetch = (url: string, init: RequestInit) => Promise<Response>

/**
 * A stored connection plus how to reach it. `fetchImpl` and `itemErrorCode`
 * are runtime values: hand the client this shape, and the store only the
 * record without them.
 */
export interface WordpressClientConnection extends WordpressConnectionRecord {
  fetchImpl?: WordpressFetch
  /**
   * The code for one item of a batch (a page of a schema deploy) that failed
   * with `error`. Defaults to `batchItemErrorCode`. A host whose `fetchImpl`
   * throws errors of its own (an egress refusal) passes the mapping it gives
   * those errors on a whole request, so an item is coded the same way.
   */
  itemErrorCode?: (error: unknown) => BatchItemErrorCode
}

export interface WordpressSiteContext {
  env: WordpressEnv
  siteUrl: string
}

export interface WordpressRestPage {
  id: number
  slug: string
  status: string
  link?: string
  modified?: string
  modified_gmt?: string
  title?: { rendered?: string }
  content?: { rendered?: string; raw?: string }
  featured_media?: number
  meta?: Record<string, unknown>
}

export interface WordpressRestMedia {
  id?: number
  source_url?: string
  mime_type?: string
  title?: { rendered?: string; raw?: string } | string
  alt_text?: string
  media_details?: {
    width?: number
    height?: number
  }
}

export interface WordpressUploadMediaInput {
  filename: string
  mimeType?: WordpressMediaMimeType
  data: Uint8Array
  title?: string
  altText?: string
}

export class WordpressApiError extends Error {
  readonly statusCode: number
  readonly code: 'AUTH_INVALID' | 'VALIDATION_ERROR' | 'NOT_FOUND' | 'UPSTREAM_ERROR' | 'UNSUPPORTED' | 'CONFLICT' | 'UNKNOWN_OUTCOME'

  constructor(
    code: WordpressApiError['code'],
    message: string,
    statusCode: number,
  ) {
    super(message)
    this.name = 'WordpressApiError'
    this.code = code
    this.statusCode = statusCode
  }
}
