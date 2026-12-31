import {
  AgentTrustLevels,
  AgentTrustReasons,
  pathWithoutQuery,
  type AgentTrust,
  type AgentTrustReason,
  type TrafficVerificationManifest,
} from '@canonry/canonry-contracts'
import type { AiCrawlerRule } from './types.js'

/**
 * Bump when the scanner checks below change, so stored agent traffic is
 * assessed again under the new rules (`traffic-reclassify.ts`).
 */
export const AGENT_TRUST_RULES_VERSION = 4

/**
 * Path segments a user-triggered fetch has no reason to request. `cgi-bin` is
 * left out on purpose: older sites still serve real pages from it.
 */
const SCANNER_SEGMENTS = new Set([
  'wp-login.php', 'xmlrpc.php', 'phpmyadmin', 'phpunit', 'eval-stdin.php', 'phpinfo.php',
  // Debug consoles of web frameworks, and the Vite dev server's file access.
  '_profiler', '_debugbar', '_ignition', '__debug__', 'elmah.axd', 'trace.axd', '@fs',
])
// Encoded parent-directory steps. Checked on the raw path because a failed
// decode must not hide them.
const ENCODED_TRAVERSAL = /(?:%2e%2e|%2e\.|\.%2e)(?:\/|\\|%2f|%5c|$)|\.\.(?:%2f|%5c)|%252e%252e/i
// Netlify serves functions and images from its hidden folder.
const NETLIFY_PUBLIC = new Set(['functions', 'edge-functions', 'images'])
// Files that hold keys, credentials or server settings. They count only at
// the site root or inside folders like these, so a product page whose name
// mentions a secret is not one.
const CONFIG_FOLDERS = new Set(['config', 'configs', 'conf', 'keys', 'secrets', 'credentials', 'private', 'certs', 'ssl', 'backup', 'backups'])
const SECRET_EXTENSIONS = new Set(['pem', 'key', 'p12', 'pfx', 'jks', 'keystore', 'ppk', 'kdbx', 'ovpn', 'tfstate', 'tfvars', 'sql', 'bak', 'swp'])
const CREDENTIAL_FILE = /(?:^|[-_.])(?:credentials?|secrets?|service[-_]?account(?:[-_]?key)?|private[-_]?key|access[-_]?keys?|adminsdk(?:[-_][\w-]+)?)\.(?:json|ya?ml|toml|ini|conf|cfg|xml|txt|js|env|properties)$/
const SSH_KEY_FILE = /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/
const SECRET_FILES = new Set([
  'key.json', 'keyfile.json', 'sa.json', 'gcp-key.json', 'gcp-service.json', 'gc-service.json', 'firebase-admin.json',
  'docker-compose.yml', 'docker-compose.yaml', 'serverless.yml', 'serverless.yaml', 'rclone.conf',
  'appsettings.json', 'local.settings.json', 'application.properties', 'application.yml', 'application.yaml',
  'values.yaml', 'web.config', 'configuration.php', 'settings.py', 'database.yml', 'parameters.yml', 'env.json', 'env.js',
])
// The Node `config` package layout, such as `config/production.json`.
const ENVIRONMENT_CONFIG = /^(?:production|prod|development|dev|staging|default|local|test)\.(?:json|ya?ml|js|toml)$/
// Files a web app's pages load by themselves from the site root: Blazor
// WebAssembly's settings (`appsettings.json`, `appsettings.Production.json`)
// and single-page apps' runtime settings (`env.js`, `env.json`). A browser
// agent's page asks for them, so they are not probes from one.
const BROWSER_APP_ROOT_FILE = /^(?:appsettings(?:\.[\w-]+)?\.json|env\.js|env\.json)$/
// Hidden-folder endpoints a web app's pages call or link to, matched on the
// decoded path's segments: Azure App Service and Static Web Apps sign-in
// (`/.auth/me`, `/.auth/refresh`, `/.auth/login/<provider>` and its
// `/callback`, `/.auth/logout` and its default landing page
// `/.auth/logout/complete`, `/.auth/purge/<provider>`), and anything under
// Netlify Identity and Git Gateway (the Decap CMS editor).
const BROWSER_APP_ENDPOINT = /^(?:\.auth\/(?:me|refresh|logout(?:\/complete)?|login\/[^/]+(?:\/callback)?|purge\/[^/]+)|\.netlify\/(?:identity|git)(?:\/.*)?)$/

/** Reasons in display order. The first reason of a likely fake request keys its hourly bucket. */
const REASON_ORDER: readonly AgentTrustReason[] = [
  AgentTrustReasons['scanner-path'],
  AgentTrustReasons['scanner-burst'],
  AgentTrustReasons['unusual-user-agent'],
  AgentTrustReasons['web-bot-auth'],
  AgentTrustReasons['ip-in-published-list'],
  AgentTrustReasons['ip-outside-published-list'],
  AgentTrustReasons['no-ip'],
  AgentTrustReasons['no-published-list'],
  AgentTrustReasons['documented-user-agent'],
]

export interface AgentTrustAssessment {
  trust: AgentTrust
  trustReasons: AgentTrustReason[]
}

export interface AgentTrustInput {
  rule: Pick<AiCrawlerRule, 'documentedUserAgents' | 'browser'>
  userAgent: string
  /** Raw request path; the query string is ignored. */
  path: string
  /** The IP list consulted or the verified Web Bot Auth signer and key. */
  verification: { verified: boolean; manifest: TrafficVerificationManifest | null; webBotAuth?: true }
  /** Whether the operator publishes an IP list for this agent at all. */
  listPublished: boolean
}

function isHiddenSegment(segment: string, next: string | undefined): boolean {
  if (!segment.startsWith('.') || segment === '.' || segment === '.well-known') return false
  return !(segment === '.netlify' && next !== undefined && NETLIFY_PUBLIC.has(next))
}

function isSecretFile(folders: readonly string[], file: string): boolean {
  if (!folders.every(folder => CONFIG_FOLDERS.has(folder))) return false
  if (folders.length > 0 && ENVIRONMENT_CONFIG.test(file)) return true
  const dot = file.lastIndexOf('.')
  const extension = dot > 0 ? file.slice(dot + 1) : ''
  return SECRET_EXTENSIONS.has(extension) || SECRET_FILES.has(file) || SSH_KEY_FILE.test(file)
    || CREDENTIAL_FILE.test(file) || /^appsettings\.[\w-]+\.json$/.test(file)
}

export interface ScannerPathOptions {
  /**
   * The request claims a hosted browser agent (`AiCrawlerRule.browser`). Its
   * pages load app files a link fetcher never asks for, so the files in
   * `BROWSER_APP_ROOT_FILE` and the endpoints in `BROWSER_APP_ENDPOINT` are
   * not probes. Every other check applies, `wp-login.php` included, and the
   * key, credential and secret-file checks apply inside those endpoints too.
   */
  browser?: boolean
}

/**
 * True when the path asks for secrets, keys, server settings, version-control
 * data, hidden files, debug consoles or admin logins, or steps out of the web
 * root. Real user-triggered fetches follow links a person asked about;
 * scanners wearing an agent user agent request these.
 */
export function isScannerPath(rawPath: string, options: ScannerPathOptions = {}): boolean {
  const browser = options.browser === true
  const pathOnly = pathWithoutQuery(rawPath).toLowerCase()
  if (ENCODED_TRAVERSAL.test(pathOnly)) return true
  let decoded = pathOnly
  try {
    decoded = decodeURIComponent(pathOnly)
  } catch {
    // Keep the raw form; the encoded check above already ran on it.
  }
  const segments = decoded.split(/[\\/]+/).filter(Boolean)
  const appEndpoint = browser && BROWSER_APP_ENDPOINT.test(segments.join('/'))
  for (const [index, segment] of segments.entries()) {
    if (segment === '..' || segment.endsWith('..')) return true
    if (SCANNER_SEGMENTS.has(segment) || segment.startsWith('wp-config') || segment.endsWith('.env')) return true
    if (!(appEndpoint && index === 0) && isHiddenSegment(segment, segments[index + 1])) return true
    // Process environment and mounted cluster secrets.
    if (segment === 'proc' && segments[index + 1] === 'self') return true
    if (segment === 'var' && segments[index + 1] === 'run' && segments[index + 2] === 'secrets') return true
  }
  const file = segments.at(-1)
  if (file === undefined) return false
  // The upload folder of old rich-text editors, asked for as a folder.
  if (segments[0] === 'userfiles' && !file.includes('.')) return true
  if (browser && segments.length === 1 && BROWSER_APP_ROOT_FILE.test(file)) return false
  // Inside an app endpoint the file is checked as if it sat at the site root,
  // so a key or credential file there (`/.auth/login/id_rsa`) is still a probe.
  return isSecretFile(appEndpoint ? [] : segments.slice(0, -1), file)
}

export function sortAgentTrustReasons(reasons: Iterable<AgentTrustReason>): AgentTrustReason[] {
  const present = new Set(reasons)
  return REASON_ORDER.filter(reason => present.has(reason))
}

/**
 * The verdict for a request whose client asked for scanner paths in the same
 * burst (`findScannerBursts`). Verified requests keep their verdict.
 * A request already judged likely fake keeps its own reasons.
 */
export function withScannerBurst<T extends AgentTrustAssessment>(assessment: T): T {
  if (assessment.trust === AgentTrustLevels.verified || assessment.trust === AgentTrustLevels.likely_fake) return assessment
  return {
    ...assessment,
    trust: AgentTrustLevels.likely_fake,
    trustReasons: sortAgentTrustReasons([...assessment.trustReasons, AgentTrustReasons['scanner-burst']]),
  }
}

function verificationReason(verified: boolean, signed: boolean, hasManifest: boolean, listPublished: boolean): AgentTrustReason {
  if (verified) return signed ? AgentTrustReasons['web-bot-auth'] : AgentTrustReasons['ip-in-published-list']
  if (hasManifest) return AgentTrustReasons['ip-outside-published-list']
  return listPublished ? AgentTrustReasons['no-ip'] : AgentTrustReasons['no-published-list']
}

/**
 * Per-request trust, independent of how requests were batched, so every
 * source and transport reaches the same verdict for the same request. A
 * verified signature or IP wins. Otherwise any fake signal makes the request
 * likely fake. A request that could not be checked
 * but carries the operator's exact published user agent is likely real.
 * Everything else is unknown.
 */
export function assessAgentTrust(input: AgentTrustInput): AgentTrustAssessment {
  const { verified, webBotAuth, manifest } = input.verification
  const reasons = new Set<AgentTrustReason>([verificationReason(verified, webBotAuth === true, manifest !== null, input.listPublished)])
  const documented = input.rule.documentedUserAgents
  if (documented && documented.length > 0) {
    reasons.add(documented.some(pattern => pattern.test(input.userAgent.trim()))
      ? AgentTrustReasons['documented-user-agent']
      : AgentTrustReasons['unusual-user-agent'])
  }
  if (isScannerPath(input.path, { browser: input.rule.browser === true })) reasons.add(AgentTrustReasons['scanner-path'])
  const trustReasons = sortAgentTrustReasons(reasons)
  return { trust: trustFor(trustReasons), trustReasons }
}

function trustFor(reasons: readonly AgentTrustReason[]): AgentTrust {
  if (reasons.includes(AgentTrustReasons['web-bot-auth']) || reasons.includes(AgentTrustReasons['ip-in-published-list'])) return AgentTrustLevels.verified
  // An IP missing from a published list is never on its own evidence of a fake:
  // operator snapshots rotate, and a vendored list can lag real egress.
  if (reasons.includes(AgentTrustReasons['scanner-path']) || reasons.includes(AgentTrustReasons['scanner-burst'])
    || reasons.includes(AgentTrustReasons['unusual-user-agent'])) return AgentTrustLevels.likely_fake
  const unchecked = reasons.includes(AgentTrustReasons['no-ip']) || reasons.includes(AgentTrustReasons['no-published-list'])
  return unchecked && reasons.includes(AgentTrustReasons['documented-user-agent']) ? AgentTrustLevels.likely_real : AgentTrustLevels.unknown
}
