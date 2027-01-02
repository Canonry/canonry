import type { SocialStatsFailureKind } from '../core/errors.js'

/** What a refused request means when the platform's own error code says nothing more. */
export function httpFailureKind(status: number): SocialStatsFailureKind {
  if (status === 401) return 'reconnect'
  if (status === 403) return 'permission'
  if (status === 429) return 'rate-limited'
  return status >= 500 ? 'unavailable' : 'rejected'
}
