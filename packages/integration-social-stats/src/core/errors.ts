/**
 * Why a read failed, by what helps.
 *
 * - `reconnect`: the credentials are invalid, expired or belong to another account.
 * - `permission`: the credentials work but lack a permission this read needs.
 * - `rate-limited`: the platform's quota is used up; wait for the next sync.
 * - `unavailable`: the platform or the network failed for now.
 * - `rejected`: anything else, including an answer that cannot be read.
 */
export type SocialStatsFailureKind = 'reconnect' | 'permission' | 'rate-limited' | 'unavailable' | 'rejected'

/** A failed read. The message never carries a URL, a header or a credential. */
export class SocialStatsError extends Error {
  constructor(
    message: string,
    readonly kind: SocialStatsFailureKind,
    options: { status?: number; retryAfter?: string } = {},
  ) {
    super(message)
    this.name = 'SocialStatsError'
    if (options.status !== undefined) this.status = options.status
    if (options.retryAfter !== undefined) this.retryAfter = options.retryAfter
  }

  readonly status?: number
  /** The platform's own `Retry-After`, read by the shared retry helpers. */
  readonly retryAfter?: string
}
