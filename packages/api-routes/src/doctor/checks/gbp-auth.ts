import { and, eq } from 'drizzle-orm'
import { gbpLocations } from '@canonry/canonry-db'
import {
  CheckCategories,
  CheckScopes,
  CheckStatuses,
  SchedulableRunKinds,
  describeError,
  describeFetchError,
  isFetchTransportError,
  shellQuote,
} from '@canonry/canonry-contracts'
import { GOOGLE_TOKEN_URL, refreshAccessToken } from '@canonry/canonry-integration-google'
import { GBP_ACCOUNT_MANAGEMENT_BASE, GBP_SCOPE, listAccounts, GbpApiError } from '@canonry/canonry-integration-google-business-profile'
import type { CheckDefinition, CheckOutput, DoctorContext } from '../types.js'
import type { GoogleConnectionRecord } from '../../google.js'
import { unlessRefreshOff } from './stored-schedules.js'

// 4 days rather than 7. GBP metrics land daily, so a week of silence is
// already a long outage, and the shell alerting this check replaces paged at
// 4. Consolidating an alarm into the product must not quietly loosen it.
export const RECENT_SYNC_WARN_DAYS = 4
export const RECENT_SYNC_FAIL_DAYS = 30

function skippedNoProject(): CheckOutput {
  return {
    status: CheckStatuses.skipped,
    code: 'gbp.auth.no-project',
    summary: 'Project context required.',
    remediation: null,
  }
}

function storeUnavailable(): CheckOutput {
  return {
    status: CheckStatuses.skipped,
    code: 'gbp.auth.store-unavailable',
    summary: 'Google connection store is not configured for this deployment.',
    remediation: null,
  }
}

/** Whether the project still selects a GBP location: the trace of having used GBP. */
function hasSelectedLocation(ctx: DoctorContext, projectId: string): boolean {
  return !!ctx.db
    .select({ id: gbpLocations.id })
    .from(gbpLocations)
    .where(and(eq(gbpLocations.projectId, projectId), eq(gbpLocations.selected, true)))
    .limit(1)
    .get()
}

interface ResolvedGbpToken {
  accessToken: string
  conn: GoogleConnectionRecord
}

/** Resolve (and refresh) a GBP access token for the project, mirroring the
 *  GSC connection check but on the `gbp` connection type. */
async function resolveGbpToken(
  ctx: DoctorContext,
): Promise<{ ok: true; token: ResolvedGbpToken } | { ok: false; output: CheckOutput }> {
  if (!ctx.project) return { ok: false, output: skippedNoProject() }
  const store = ctx.googleConnectionStore
  if (!store) return { ok: false, output: storeUnavailable() }

  const conn = store.getConnection(ctx.project.canonicalDomain, 'gbp')
  // GBP is optional. A project with no connection and no selected location
  // never used it (or disconnected, which clears its locations), so there is
  // nothing to fix. Asked before the OAuth client check: missing Google
  // credentials are not this project's problem either.
  if (!conn && !hasSelectedLocation(ctx, ctx.project.id)) {
    return {
      ok: false,
      output: {
        status: CheckStatuses.skipped,
        code: 'gbp.auth.not-connected',
        summary: `${ctx.project.name} has not connected Google Business Profile.`,
        remediation: `Optional: run \`canonry gbp connect ${shellQuote(ctx.project.name)}\` to track a Business Profile.`,
      },
    }
  }

  const auth = ctx.getGoogleAuthConfig?.() ?? {}
  if (!auth.clientId || !auth.clientSecret) {
    return {
      ok: false,
      output: {
        status: CheckStatuses.fail,
        code: 'gbp.auth.oauth-not-configured',
        summary: 'Google OAuth client ID or secret is missing.',
        remediation: 'Set Google OAuth credentials in ~/.canonry/config.yaml under `google.clientId` and `google.clientSecret`.',
      },
    }
  }
  if (!conn) {
    // Selected locations with no connection: the project used GBP and lost
    // the connection, so its syncs have stopped.
    return {
      ok: false,
      output: {
        status: CheckStatuses.fail,
        code: 'gbp.auth.no-connection',
        summary: `No Google Business Profile connection for ${ctx.project.canonicalDomain}, but ${ctx.project.name} still has selected locations.`,
        remediation: `Run \`canonry gbp connect ${shellQuote(ctx.project.name)}\` to authorize.`,
        alert: {
          label: 'Business Profile not connected',
          line: `Business Profile isn't connected for ${ctx.project.canonicalDomain}, but locations are still selected.`,
          next: `Connect it with \`cnry gbp connect ${shellQuote(ctx.project.name)}\`, or deselect its locations.`,
        },
      },
    }
  }
  if (!conn.refreshToken) {
    return {
      ok: false,
      output: {
        status: CheckStatuses.fail,
        code: 'gbp.auth.no-refresh-token',
        summary: 'GBP connection exists but has no refresh token stored.',
        remediation: `Run \`canonry gbp connect ${shellQuote(ctx.project.name)}\` to re-authorize and capture a refresh token.`,
        details: { domain: conn.domain },
      },
    }
  }
  try {
    const tokens = await refreshAccessToken({ clientId: auth.clientId, clientSecret: auth.clientSecret }, conn.refreshToken)
    return { ok: true, token: { accessToken: tokens.access_token, conn } }
  } catch (err) {
    // No answer from Google says nothing about the grant (see google-auth).
    if (isFetchTransportError(err)) {
      const error = describeFetchError(err, GOOGLE_TOKEN_URL)
      return {
        ok: false,
        output: {
          status: CheckStatuses.fail,
          code: 'gbp.auth.refresh-unreachable',
          summary: `Could not reach Google to refresh the GBP token: ${error}`,
          remediation: 'Check that this host can resolve and connect to Google (DNS filtering, firewall, or proxy), then re-run. The stored grant was not tested.',
          details: { domain: conn.domain, error },
          alert: {
            label: "Can't reach Google",
            line: "The server couldn't reach Google, so Business Profile data didn't refresh.",
            next: "Nothing yet. If it repeats, check the server's internet or DNS.",
          },
        },
      }
    }
    const message = describeError(err)
    return {
      ok: false,
      output: {
        status: CheckStatuses.fail,
        code: 'gbp.auth.refresh-failed',
        summary: 'Refresh token rejected by Google.',
        remediation: `Run \`canonry gbp connect ${shellQuote(ctx.project.name)}\` to re-authorize. Refresh tokens are revoked if the user changes their password or the OAuth client is rotated.`,
        details: { domain: conn.domain, error: message },
      },
    }
  }
}

const connectionCheck: CheckDefinition = {
  id: 'gbp.auth.connection',
  category: CheckCategories.auth,
  scope: CheckScopes.project,
  title: 'GBP OAuth connection',
  run: async (ctx) => {
    const resolved = await resolveGbpToken(ctx)
    if (!resolved.ok) return resolved.output
    return {
      status: CheckStatuses.ok,
      code: 'gbp.auth.connected',
      summary: 'GBP OAuth connection is valid and refreshable.',
      remediation: null,
    }
  },
}

const scopesCheck: CheckDefinition = {
  id: 'gbp.auth.scopes',
  category: CheckCategories.auth,
  scope: CheckScopes.project,
  title: 'GBP granted scopes',
  run: async (ctx) => {
    if (!ctx.project) return skippedNoProject()
    const store = ctx.googleConnectionStore
    if (!store) return storeUnavailable()
    const conn = store.getConnection(ctx.project.canonicalDomain, 'gbp')
    if (!conn) {
      return {
        status: CheckStatuses.skipped,
        code: 'gbp.auth.no-connection',
        summary: 'No GBP connection — run gbp.auth.connection first.',
        remediation: null,
      }
    }
    const granted = new Set(conn.scopes ?? [])
    if (granted.has(GBP_SCOPE)) {
      return {
        status: CheckStatuses.ok,
        code: 'gbp.auth.scopes-ok',
        summary: 'The business.manage scope is granted.',
        remediation: null,
        details: { granted: [...granted] },
      }
    }
    return {
      status: CheckStatuses.fail,
      code: 'gbp.auth.required-scope-missing',
      summary: 'The required business.manage scope is not granted.',
      remediation: `Reconnect to grant the scope: \`canonry gbp connect ${shellQuote(ctx.project.name)}\`.`,
      details: { granted: [...granted], missing: [GBP_SCOPE] },
    }
  },
}

const accountAccessCheck: CheckDefinition = {
  id: 'gbp.account.access',
  category: CheckCategories.auth,
  scope: CheckScopes.project,
  title: 'GBP account access',
  run: async (ctx) => {
    if (!ctx.project) return skippedNoProject()
    const store = ctx.googleConnectionStore
    if (!store) return storeUnavailable()
    const conn = store.getConnection(ctx.project.canonicalDomain, 'gbp')
    if (!conn) {
      return {
        status: CheckStatuses.skipped,
        code: 'gbp.auth.no-connection',
        summary: 'No GBP connection — run gbp.auth.connection first.',
        remediation: null,
      }
    }
    if (!conn.gbpAccountName) {
      return {
        status: CheckStatuses.fail,
        code: 'gbp.account.none-selected',
        summary: 'GBP connection has no account selected for this project.',
        remediation: `Run \`canonry gbp locations discover ${shellQuote(ctx.project.name)} --account accounts/<id>\` to pick the account this project tracks.`,
      }
    }
    const resolved = await resolveGbpToken(ctx)
    if (!resolved.ok) {
      return {
        status: CheckStatuses.skipped,
        code: 'gbp.auth.token-unresolved',
        summary: 'Skipped — token could not be refreshed (see gbp.auth.connection).',
        remediation: null,
      }
    }
    let accounts
    try {
      accounts = await listAccounts(resolved.token.accessToken)
    } catch (err) {
      if (err instanceof GbpApiError) {
        if (err.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT') {
          return {
            status: CheckStatuses.fail,
            code: 'gbp.account.scope-insufficient',
            summary: 'The OAuth token is missing the business.manage scope.',
            remediation: `Reconnect with the business.manage scope: \`canonry gbp connect ${shellQuote(ctx.project.name)}\`.`,
            details: { reason: err.reason },
          }
        }
        // 0-QPM = the per-project access form is still pending Google approval.
        // Auth itself is fine; the API just isn't enabled yet — warn, don't fail.
        if (err.reason === 'RATE_LIMIT_EXCEEDED' && err.quotaLimitValue === 0) {
          return {
            status: CheckStatuses.warn,
            code: 'gbp.account.quota-pending',
            summary: 'Business Profile API quota is 0 QPM — the access request is still pending Google approval.',
            remediation: 'Submit / await the GBP API access form: https://support.google.com/business/contact/api_default',
            details: { reason: err.reason },
          }
        }
        return {
          status: CheckStatuses.fail,
          code: 'gbp.account.list-failed',
          summary: `Failed to list GBP accounts: ${err.message}`,
          remediation: 'Check Business Profile API availability and that the API is enabled on the GCP project, then re-run.',
          details: { reason: err.reason ?? undefined, status: err.status },
        }
      }
      if (isFetchTransportError(err)) {
        const error = describeFetchError(err, GBP_ACCOUNT_MANAGEMENT_BASE)
        return {
          status: CheckStatuses.fail,
          code: 'gbp.account.list-unreachable',
          summary: `Could not reach the Business Profile API to list GBP accounts: ${error}`,
          remediation: 'Check that this host can resolve and connect to the Business Profile API (DNS filtering, firewall, or proxy), then re-run. Account access was not tested.',
          details: { error },
        }
      }
      const message = describeError(err)
      return {
        status: CheckStatuses.fail,
        code: 'gbp.account.list-failed',
        summary: 'Failed to list GBP accounts for the authorized account.',
        remediation: 'Check Business Profile API availability, then re-run.',
        details: { error: message },
      }
    }
    const match = accounts.find((a) => a.name === conn.gbpAccountName)
    if (!match) {
      return {
        status: CheckStatuses.fail,
        code: 'gbp.account.not-accessible',
        summary: `Tracked account "${conn.gbpAccountName}" is not in the authorized user's accessible accounts.`,
        remediation:
          `Either reconnect with a Google account that manages "${conn.gbpAccountName}", ` +
          `or re-point the project: \`canonry gbp locations discover ${shellQuote(ctx.project.name)} --account <accounts/id> --switch-account\`.`,
        details: {
          trackedAccount: conn.gbpAccountName,
          accessibleAccounts: accounts.map((a) => a.name),
        },
      }
    }
    return {
      status: CheckStatuses.ok,
      code: 'gbp.account.accessible',
      summary: `Tracked account "${conn.gbpAccountName}" is accessible.`,
      remediation: null,
      details: { trackedAccount: conn.gbpAccountName },
    }
  },
}

const recentSyncCheck: CheckDefinition = {
  id: 'gbp.data.recent-sync',
  category: CheckCategories.integrations,
  scope: CheckScopes.project,
  title: 'GBP recent sync',
  run: unlessRefreshOff({ kind: SchedulableRunKinds['gbp-sync'], data: 'Business Profile', code: 'gbp.data.schedule-off' }, (ctx) => {
    if (!ctx.project) return skippedNoProject()
    const selected = ctx.db
      .select({ locationName: gbpLocations.locationName, syncedAt: gbpLocations.syncedAt })
      .from(gbpLocations)
      .where(and(eq(gbpLocations.projectId, ctx.project.id), eq(gbpLocations.selected, true)))
      .all()

    if (selected.length === 0) {
      return {
        status: CheckStatuses.skipped,
        code: 'gbp.data.no-selected-locations',
        summary: 'No selected GBP locations for this project.',
        remediation: null,
      }
    }

    const syncTimes = selected
      .map((l) => l.syncedAt)
      .filter((s): s is string => Boolean(s))
      .map((s) => new Date(s).getTime())
      .filter((t) => !Number.isNaN(t))

    if (syncTimes.length === 0) {
      return {
        status: CheckStatuses.warn,
        code: 'gbp.data.never-synced',
        summary: `${selected.length} selected location(s) have never been synced.`,
        remediation: `Run \`canonry gbp sync ${shellQuote(ctx.project.name)}\` to pull performance + local signals.`,
        details: { selectedLocations: selected.length },
      }
    }

    const newest = Math.max(...syncTimes)
    const ageDays = (Date.now() - newest) / (1000 * 60 * 60 * 24)
    const details = { selectedLocations: selected.length, newestSyncAgeDays: Math.round(ageDays) }

    if (ageDays > RECENT_SYNC_FAIL_DAYS) {
      return {
        status: CheckStatuses.fail,
        code: 'gbp.data.stale',
        summary: `Most recent GBP sync was ${Math.round(ageDays)} days ago (> ${RECENT_SYNC_FAIL_DAYS}d).`,
        remediation: `Run \`canonry gbp sync ${shellQuote(ctx.project.name)}\` or set a gbp-sync schedule.`,
        details,
      }
    }
    if (ageDays > RECENT_SYNC_WARN_DAYS) {
      return {
        status: CheckStatuses.warn,
        code: 'gbp.data.aging',
        summary: `Most recent GBP sync was ${Math.round(ageDays)} days ago (> ${RECENT_SYNC_WARN_DAYS}d).`,
        remediation: `Run \`canonry gbp sync ${shellQuote(ctx.project.name)}\` or set a gbp-sync schedule to keep data fresh.`,
        details,
      }
    }
    return {
      status: CheckStatuses.ok,
      code: 'gbp.data.fresh',
      summary: `Most recent GBP sync was ${Math.round(ageDays)} day(s) ago.`,
      remediation: null,
      details,
    }
  }),
}

export const GBP_AUTH_CHECKS: readonly CheckDefinition[] = [
  connectionCheck,
  scopesCheck,
  accountAccessCheck,
  recentSyncCheck,
]

// Re-export for tests that need direct access to specific checks.
export const GBP_AUTH_CHECK_BY_ID = Object.fromEntries(
  GBP_AUTH_CHECKS.map((check) => [check.id, check]),
) as Record<string, CheckDefinition>
