import {
  CheckCategories,
  CheckScopes,
  CheckStatuses,
  GoogleApps,
  describeError,
  describeFetchError,
  googleAppOfConnection,
  googleOAuthSetupSteps,
  isSafeSignInAddress,
  isFetchTransportError,
  shellQuote,
} from '@canonry/canonry-contracts'
import {
  googleTokenUrl,
  type GoogleClient,
  GSC_API_BASE,
  GSC_SCOPE,
  GSC_READONLY_SCOPE,
  INDEXING_SCOPE,
  GoogleApiError,
  disabledSearchConsoleApi,
  googleRefreshRepair,
  listSites,
  refreshAccessToken,
} from '@canonry/canonry-integration-google'
import { reconnectProject } from '../../helpers.js'
import type { CheckDefinition, CheckOutput, DoctorContext } from '../types.js'
import { googleApiDisabledResult, googleRefreshUnavailableResult } from './google-api-disabled.js'

interface ResolvedToken {
  accessToken: string
  refreshFailedReason?: string
}

/** The app this project's Search Console connection signed in with, or the one a new sign-in could use, and its client. */
function searchConsoleApp(ctx: DoctorContext) {
  const connection = ctx.project && ctx.googleConnectionStore?.getConnection(ctx.project.canonicalDomain, 'gsc')
  const { clientId, clientSecret } = ctx.getGoogleAuthConfig?.() ?? {}
  const own: GoogleClient | null = clientId && clientSecret ? { clientId, clientSecret } : null
  const app = googleAppOfConnection(Boolean(connection), connection?.googleApp, own !== null)
  if (app === GoogleApps.own) return { app, client: own }
  const client: GoogleClient | null = ctx.googleSignInService ? { signInService: ctx.googleSignInService } : null
  return { app, client }
}

async function resolveAccessToken(ctx: DoctorContext): Promise<{ ok: true; token: ResolvedToken } | { ok: false; output: CheckOutput }> {
  if (!ctx.project) {
    return { ok: false, output: skippedNoProject() }
  }
  const store = ctx.googleConnectionStore
  if (!store) {
    return {
      ok: false,
      output: {
        status: CheckStatuses.skipped,
        code: 'google.auth.store-unavailable',
        summary: 'Google connection store is not configured for this deployment.',
        remediation: null,
      },
    }
  }
  const { client } = searchConsoleApp(ctx)
  if (!client) {
    return {
      ok: false,
      output: {
        status: CheckStatuses.fail,
        code: 'google.auth.oauth-not-configured',
        summary: 'Google OAuth client ID or secret is missing.',
        remediation: 'Set Google OAuth credentials in ~/.canonry/config.yaml under `google.clientId` and `google.clientSecret`.',
      },
    }
  }
  const conn = store.getConnection(ctx.project.canonicalDomain, 'gsc')
  if (!conn) {
    return {
      ok: false,
      output: {
        status: CheckStatuses.fail,
        code: 'google.auth.no-connection',
        summary: `No GSC connection for ${ctx.project.canonicalDomain}.`,
        remediation: `Run \`canonry google connect ${shellQuote(ctx.project.name)} --type gsc\` to authorize.`,
      },
    }
  }
  if (!conn.refreshToken) {
    return {
      ok: false,
      output: {
        status: CheckStatuses.fail,
        code: 'google.auth.no-refresh-token',
        summary: 'GSC connection exists but has no refresh token stored.',
        remediation: `Run \`canonry google connect ${shellQuote(ctx.project.name)} --type gsc\` to re-authorize and capture a refresh token.`,
        details: { domain: conn.domain },
      },
    }
  }
  try {
    const tokens = await refreshAccessToken(client, conn.refreshToken)
    return { ok: true, token: { accessToken: tokens.access_token } }
  } catch (err) {
    // No answer from Google says nothing about the grant, so this must not
    // read as a rejected token (or supersede the sync failure that names DNS).
    if (isFetchTransportError(err)) {
      const error = describeFetchError(err, googleTokenUrl(client))
      return {
        ok: false,
        output: {
          status: CheckStatuses.fail,
          code: 'google.auth.refresh-unreachable',
          summary: `Could not reach Google to refresh the GSC token: ${error}`,
          remediation: 'Check that this host can resolve and connect to Google (DNS filtering, firewall, or proxy), then re-run. The stored grant was not tested.',
          details: { domain: conn.domain, error },
          alert: {
            label: "Can't reach Google",
            line: "The server couldn't reach Google, so Search Console data didn't refresh.",
            next: "Nothing yet. If it repeats, check the server's internet or DNS.",
          },
        },
      }
    }
    const message = describeError(err)
    const repair = googleRefreshRepair(err, 'gsc', reconnectProject(ctx.db, ctx.project, conn))
    if (!repair) {
      return { ok: false, output: googleRefreshUnavailableResult('google.auth.refresh-unreachable', 'Search Console', message, { domain: conn.domain }) }
    }
    return {
      ok: false,
      output: {
        status: CheckStatuses.fail,
        code: 'google.auth.refresh-failed',
        ...repair,
        details: { domain: conn.domain, error: message },
      },
    }
  }
}

function skippedNoProject(): CheckOutput {
  return {
    status: CheckStatuses.skipped,
    code: 'google.auth.no-project',
    summary: 'Project context required.',
    remediation: null,
  }
}

const connectionCheck: CheckDefinition = {
  id: 'google.auth.connection',
  category: CheckCategories.auth,
  scope: CheckScopes.project,
  title: 'GSC OAuth connection',
  run: async (ctx) => {
    const resolved = await resolveAccessToken(ctx)
    if (!resolved.ok) return resolved.output
    return {
      status: CheckStatuses.ok,
      code: 'google.auth.connected',
      summary: 'GSC OAuth connection is valid and refreshable.',
      remediation: null,
    }
  },
}

const propertyAccessCheck: CheckDefinition = {
  id: 'google.auth.property-access',
  category: CheckCategories.auth,
  scope: CheckScopes.project,
  title: 'GSC property access',
  run: async (ctx) => {
    if (!ctx.project) return skippedNoProject()
    const store = ctx.googleConnectionStore
    if (!store) {
      return {
        status: CheckStatuses.skipped,
        code: 'google.auth.store-unavailable',
        summary: 'Google connection store is not configured for this deployment.',
        remediation: null,
      }
    }
    const conn = store.getConnection(ctx.project.canonicalDomain, 'gsc')
    if (!conn) {
      return {
        status: CheckStatuses.skipped,
        code: 'google.auth.no-connection',
        summary: 'No GSC connection — run google.auth.connection first.',
        remediation: null,
      }
    }
    if (!conn.propertyId) {
      return {
        status: CheckStatuses.fail,
        code: 'google.auth.no-property-selected',
        summary: 'GSC connection has no property selected.',
        remediation: `Run \`canonry google properties ${shellQuote(ctx.project.name)}\` to list available properties, then \`canonry google set-property ${shellQuote(ctx.project.name)} <siteUrl>\`.`,
      }
    }
    const resolved = await resolveAccessToken(ctx)
    if (!resolved.ok) {
      return {
        status: CheckStatuses.skipped,
        code: 'google.auth.token-unresolved',
        summary: 'Skipped — token could not be refreshed (see google.auth.connection).',
        remediation: null,
      }
    }
    let sites
    try {
      sites = await listSites(resolved.token.accessToken)
    } catch (err) {
      const disabledApi = disabledSearchConsoleApi(err)
      if (disabledApi) return googleApiDisabledResult('google.auth.api-disabled', 'Search Console', disabledApi)
      if (err instanceof GoogleApiError && err.status === 403) {
        return {
          status: CheckStatuses.fail,
          code: 'google.auth.principal-forbidden',
          summary: 'The authorized Google account is forbidden from listing GSC sites.',
          remediation: `Reconnect with a Google account that has access in Search Console: \`canonry google connect ${shellQuote(ctx.project.name)} --type gsc\`.`,
          details: { error: err.message },
        }
      }
      if (isFetchTransportError(err)) {
        const error = describeFetchError(err, GSC_API_BASE)
        return {
          status: CheckStatuses.fail,
          code: 'google.auth.list-sites-unreachable',
          summary: `Could not reach Search Console to list the authorized account's sites: ${error}`,
          remediation: 'Check that this host can resolve and connect to the Search Console API (DNS filtering, firewall, or proxy), then re-run. Property access was not tested.',
          details: { error },
        }
      }
      const message = describeError(err)
      return {
        status: CheckStatuses.fail,
        code: 'google.auth.list-sites-failed',
        summary: 'Failed to list GSC sites for the authorized account.',
        remediation: 'Check Google Search Console availability, then re-run.',
        details: { error: message },
      }
    }
    const match = sites.find((site) => site.siteUrl === conn.propertyId)
    if (!match) {
      return {
        status: CheckStatuses.fail,
        code: 'google.auth.property-not-accessible',
        summary: `Selected property "${conn.propertyId}" is not in the authorized account's accessible sites list.`,
        remediation:
          `Either grant the authorizing Google account access to "${conn.propertyId}" in Search Console, ` +
          `or run \`canonry google set-property ${shellQuote(ctx.project.name)} <siteUrl>\` to pick an accessible site.`,
        details: {
          selectedProperty: conn.propertyId,
          accessibleSites: sites.map((s) => s.siteUrl),
        },
      }
    }
    if (match.permissionLevel === 'siteUnverifiedUser') {
      return {
        status: CheckStatuses.fail,
        code: 'google.auth.property-unverified',
        summary: `Selected property "${conn.propertyId}" is present but unverified (permission: siteUnverifiedUser); Search Console reads will 403.`,
        remediation:
          `Re-verify the property in Search Console for the authorizing account ` +
          `(for a sc-domain property this is a google-site-verification DNS TXT record), ` +
          `then re-run \`canonry google sync ${shellQuote(ctx.project.name)}\`.`,
        details: {
          selectedProperty: conn.propertyId,
          permissionLevel: match.permissionLevel,
        },
      }
    }
    return {
      status: CheckStatuses.ok,
      code: 'google.auth.property-accessible',
      summary: `Property "${conn.propertyId}" is accessible (permission: ${match.permissionLevel}).`,
      remediation: null,
      details: {
        selectedProperty: conn.propertyId,
        permissionLevel: match.permissionLevel,
      },
    }
  },
}

const redirectUriCheck: CheckDefinition = {
  id: 'google.auth.redirect-uri',
  category: CheckCategories.auth,
  scope: CheckScopes.project,
  title: 'OAuth redirect URI',
  run: async (ctx) => {
    if (!ctx.project) return skippedNoProject()
    const { app, client } = searchConsoleApp(ctx)
    if (!client) {
      return {
        status: CheckStatuses.fail,
        code: 'google.auth.oauth-not-configured',
        summary: 'Google OAuth client ID or secret is missing.',
        remediation: 'Set `google.clientId` and `google.clientSecret` in ~/.canonry/config.yaml.',
      }
    }
    if (app === GoogleApps.canonry) {
      const usable = !ctx.redirectUri || isSafeSignInAddress(ctx.redirectUri)
      return {
        status: usable ? CheckStatuses.ok : CheckStatuses.warn,
        code: usable ? 'google.auth.redirect-uri-built-in' : 'google.auth.redirect-uri-not-safe',
        summary: usable
          ? 'The built-in Google sign-in needs no redirect URI setup.'
          : `The built-in Google sign-in needs https or a local address, not ${ctx.redirectUri}.`,
        remediation: usable ? null : googleOAuthSetupSteps('gsc'),
      }
    }
    if (!ctx.redirectUri) {
      return {
        status: CheckStatuses.warn,
        code: 'google.auth.redirect-uri-auto-detected',
        summary: 'No publicUrl configured — OAuth callback will be auto-detected from request headers each connect.',
        remediation:
          'Set `publicUrl` in ~/.canonry/config.yaml so canonry uses a stable redirect URI ' +
          '(e.g. http://localhost:4100). Then register that exact URI in Google Cloud Console under your OAuth client.',
      }
    }
    let parsed
    try {
      parsed = new URL(ctx.redirectUri)
    } catch {
      return {
        status: CheckStatuses.fail,
        code: 'google.auth.redirect-uri-invalid',
        summary: `Configured redirect URI is not a valid URL: ${ctx.redirectUri}`,
        remediation: 'Set `publicUrl` to a valid http(s) URL in ~/.canonry/config.yaml.',
        details: { redirectUri: ctx.redirectUri },
      }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        status: CheckStatuses.fail,
        code: 'google.auth.redirect-uri-invalid',
        summary: `Redirect URI must use http or https: ${ctx.redirectUri}`,
        remediation: 'Set `publicUrl` to an http(s) URL.',
        details: { redirectUri: ctx.redirectUri },
      }
    }
    return {
      status: CheckStatuses.ok,
      code: 'google.auth.redirect-uri-configured',
      summary: `Redirect URI is ${ctx.redirectUri}.`,
      remediation: `Ensure this exact URI is listed in your OAuth client's authorized redirect URIs in Google Cloud Console.`,
      details: { redirectUri: ctx.redirectUri },
    }
  },
}

const scopesCheck: CheckDefinition = {
  id: 'google.auth.scopes',
  category: CheckCategories.auth,
  scope: CheckScopes.project,
  title: 'GSC granted scopes',
  run: async (ctx) => {
    if (!ctx.project) return skippedNoProject()
    const store = ctx.googleConnectionStore
    if (!store) {
      return {
        status: CheckStatuses.skipped,
        code: 'google.auth.store-unavailable',
        summary: 'Google connection store is not configured for this deployment.',
        remediation: null,
      }
    }
    const conn = store.getConnection(ctx.project.canonicalDomain, 'gsc')
    if (!conn) {
      return {
        status: CheckStatuses.skipped,
        code: 'google.auth.no-connection',
        summary: 'No GSC connection — run google.auth.connection first.',
        remediation: null,
      }
    }
    const granted = new Set(conn.scopes ?? [])
    const hasFullGscScope = granted.has(GSC_SCOPE)
    const hasReadOnlyGscScope = granted.has(GSC_READONLY_SCOPE)
    const hasIndexingScope = granted.has(INDEXING_SCOPE)
    if (!hasFullGscScope && !hasReadOnlyGscScope) {
      return {
        status: CheckStatuses.fail,
        code: 'google.auth.required-scope-missing',
        summary: 'Neither the full nor read-only Search Console scope is granted, so GSC reads will fail.',
        remediation: `Reconnect to grant a Search Console scope: \`canonry google connect ${shellQuote(ctx.project.name)} --type gsc\`.`,
        details: { granted: [...granted], missing: [GSC_SCOPE, GSC_READONLY_SCOPE] },
      }
    }
    if (conn.googleApp === GoogleApps.canonry && hasReadOnlyGscScope) {
      return {
        status: CheckStatuses.ok,
        code: 'google.auth.scopes-read-only',
        summary: 'The built-in Google sign-in reads Search Console. Submitting sitemaps and requesting indexing need your own Google app.',
        remediation: null,
        details: { granted: [...granted] },
      }
    }
    if (hasFullGscScope && hasIndexingScope) {
      return {
        status: CheckStatuses.ok,
        code: 'google.auth.scopes-ok',
        summary: 'All required GSC scopes are granted.',
        remediation: null,
        details: { granted: [...granted] },
      }
    }
    if (!hasFullGscScope) {
      const missing = [GSC_SCOPE, ...(hasIndexingScope ? [] : [INDEXING_SCOPE])]
      return {
        status: CheckStatuses.warn,
        code: 'google.auth.sitemap-write-scope-missing',
        summary: hasIndexingScope
          ? 'The read-only Search Console scope supports existing GSC reads, but sitemap submission is unavailable.'
          : 'The read-only Search Console scope supports existing GSC reads, but sitemap submission and the Indexing API are unavailable.',
        remediation: `Reconnect to grant the full Search Console webmasters scope: \`canonry google connect ${shellQuote(ctx.project.name)} --type gsc\`.`,
        details: { granted: [...granted], missing },
      }
    }
    return {
      status: CheckStatuses.warn,
      code: 'google.auth.indexing-scope-missing',
      summary: `Indexing API scope is not granted — \`canonry google request-indexing ${shellQuote(ctx.project.name)}\` will fail.`,
      remediation: `Reconnect to grant missing scopes: \`canonry google connect ${shellQuote(ctx.project.name)} --type gsc\`.`,
      details: { granted: [...granted], missing: [INDEXING_SCOPE] },
    }
  },
}

export const GOOGLE_AUTH_CHECKS: readonly CheckDefinition[] = [
  connectionCheck,
  propertyAccessCheck,
  redirectUriCheck,
  scopesCheck,
]

// Re-export for tests that need direct access to specific checks.
export const GOOGLE_AUTH_CHECK_BY_ID = Object.fromEntries(
  GOOGLE_AUTH_CHECKS.map((check) => [check.id, check]),
) as Record<string, CheckDefinition>
