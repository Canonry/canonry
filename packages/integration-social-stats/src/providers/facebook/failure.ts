import type { SocialStatsFailureKind } from '../../core/errors.js'

/**
 * What a refused Graph request means. Meta puts the reason in its own error
 * code and often answers HTTP 400 for all of them, so the code is read before
 * the status. Zero means Meta sent no code. A wrong app secret shares code 100
 * with every other bad parameter, so the caller tells the two apart.
 * https://developers.facebook.com/docs/graph-api/guides/error-handling
 */
export function facebookFailureKind(status: number, code: number, appSecretRefused: boolean): SocialStatsFailureKind {
  if (appSecretRefused || code === 102 || code === 190) return 'reconnect'
  if (code === 10 || (code >= 200 && code <= 299)) return 'permission'
  if (code === 4 || code === 17 || code === 32 || code === 341 || code === 613 || (code >= 80000 && code <= 80014)) return 'rate-limited'
  if (code === 1 || code === 2 || status >= 500) return 'unavailable'
  if (status === 401) return 'reconnect'
  if (status === 403) return 'permission'
  if (status === 429) return 'rate-limited'
  return 'rejected'
}
