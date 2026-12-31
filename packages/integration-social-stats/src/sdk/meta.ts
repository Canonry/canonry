import { asRecord } from '@canonry/canonry-contracts'
import type { SocialStatsFailureKind } from '../core/errors.js'
import type { RefusalReason } from './read.js'

/**
 * What Meta's own error code means, or null when it says nothing the HTTP
 * status does not. Meta answers HTTP 400 for most refusals, so this is asked
 * first. The Graph API uses one list for Facebook and Instagram.
 * https://developers.facebook.com/docs/graph-api/guides/error-handling
 */
export function metaFailureKind(code: number): SocialStatsFailureKind | null {
  if (code === 102 || code === 190) return 'reconnect'
  if (code === 10 || (code >= 200 && code <= 299)) return 'permission'
  if (code === 4 || code === 17 || code === 32 || code === 341 || code === 613 || (code >= 80000 && code <= 80014)) return 'rate-limited'
  if (code === 1 || code === 2) return 'unavailable'
  return null
}

/** Reads the reason from a Graph API error body. Meta's prose is read, never repeated: it can quote what was sent. */
export function metaRefusal(body: unknown): RefusalReason | null {
  const error = asRecord(asRecord(body)?.error)
  if (typeof error?.code !== 'number') return null
  // A wrong app secret shares code 100 with every other bad parameter.
  if (error.code === 100 && typeof error.message === 'string' && error.message.includes('appsecret_proof')) {
    return { kind: 'reconnect', detail: 'wrong app secret' }
  }
  return { kind: metaFailureKind(error.code), detail: `code ${error.code}` }
}
