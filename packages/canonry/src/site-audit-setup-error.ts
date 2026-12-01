import { describeError, SiteAuditSetupFailureReasons as Reason, type SiteAuditSetupFailureReason } from '@canonry/canonry-contracts'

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

const SETUP_ACTION: Record<SiteAuditSetupFailureReason, string> = {
  project_missing: 'Check that the project still exists and start the audit from that project.',
  invalid_root: 'Enter the public site address without credentials.',
  dns: 'Check that the domain has a public DNS record and resolves from the Canonry server.',
  tls: 'Check the TLS certificate’s expiry date, hostname and certificate chain.',
  timeout: 'The homepage request timed out. Check its response time from the Canonry server, then retry.',
  redirect: 'Check that the homepage redirects to the intended public domain.',
  target_rejected: 'Use the address of the intended public website. Exclude private sites from the audit.',
  sitemap_rejected: 'Check the custom sitemap URL or remove it to use automatic sitemap discovery.',
  network: 'Check that the site is reachable from the Canonry server, then retry.',
  unknown: 'Check the Canonry server logs for this audit run before retrying.',
}

export function describeSiteAuditSetupError(error: unknown): string {
  return `${describeError(error)}\n${SETUP_ACTION[siteAuditSetupFailureReason(error)]}`
}
