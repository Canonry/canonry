import { SiteAuditSetupFailureReasons as Reason, type SiteAuditSetupFailureReason } from '@canonry/canonry-contracts'

/** Keep the operator's original message locally and only send the bounded reason. */
export class SiteAuditSetupError extends Error {
  constructor(readonly reason: SiteAuditSetupFailureReason, message: string) {
    super(message)
  }
}

const DNS_CODES = new Set(['ENOTFOUND', 'ENODATA', 'EAI_AGAIN'])
const CERT_CODES = new Set([
  'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'CERT_REVOKED', 'CERT_UNTRUSTED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT',
])
const NETWORK_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE'])

export function siteAuditSetupFailureReason(error: unknown): SiteAuditSetupFailureReason {
  // Native transport errors carry codes. Wrappers can retain them on Error.cause.
  // Limit traversal even when a dependency constructs a circular cause chain.
  for (let depth = 0; depth < 5 && error instanceof Error; depth++, error = error.cause) {
    if (error instanceof SiteAuditSetupError) return error.reason
    const code = 'code' in error ? error.code : undefined
    if (typeof code !== 'string') continue
    if (DNS_CODES.has(code)) return Reason.dns
    if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return Reason.timeout
    if (CERT_CODES.has(code) || code.startsWith('ERR_TLS_') || code.startsWith('ERR_SSL_')) return Reason.tls
    if (NETWORK_CODES.has(code)) return Reason.network
  }
  return Reason.unknown
}
