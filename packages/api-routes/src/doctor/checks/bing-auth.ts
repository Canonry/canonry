import { and, desc, eq, inArray } from 'drizzle-orm'
import {
  BING_RECONNECT_ELSEWHERE,
  bingSignInFailure,
  CheckCategories,
  CheckScopes,
  CheckStatuses,
  describeError,
  shellQuote,
  type BingSignInReason,
} from '@canonry/canonry-contracts'
import { auditLog, bingCoverageSnapshots, bingKeywordStats, bingTrafficDaily, bingUrlInspections } from '@canonry/canonry-db'
import { getSites } from '@canonry/canonry-integration-bing'
import { reconnectProject } from '../../helpers.js'
import type { CheckDefinition, DoctorContext, ProjectInfo } from '../types.js'

const BING_CONNECTION_ENTITY = 'bing_connection'
const BING_CONNECTED_ACTION = 'bing.connected'
const BING_DISCONNECTED_ACTION = 'bing.disconnected'

/**
 * Whether a project with no Bing connection used Bing and lost it, as opposed
 * to never connecting or disconnecting on purpose.
 *
 * The connection itself lives in the config file, so the database trace of
 * past use is the data a connected project stores: coverage snapshots, URL
 * inspections and keyword stats. Disconnecting keeps those rows (unlike GBP,
 * whose disconnect clears its data), so stored data alone would fail every
 * project that ever disconnected, forever. The connect and disconnect routes
 * both write the audit log: when the latest of those two entries is a
 * disconnect, the operator chose to stop, and there is nothing to fix.
 *
 * That entry is read for the connection, by its domain, not for the project.
 * Every project on a domain shares the one connection and stores data through
 * it, but the audit row carries only the project that ran the command, and
 * only the owning project may disconnect. Read per project, the others would
 * fail for good after a deliberate disconnect, with no command left to clear
 * it.
 */
function lostBingConnection(ctx: DoctorContext, project: ProjectInfo): boolean {
  const hasRow = (row: unknown): boolean => row !== undefined
  const storedData =
    hasRow(ctx.db.select({ id: bingCoverageSnapshots.id }).from(bingCoverageSnapshots)
      .where(eq(bingCoverageSnapshots.projectId, project.id)).limit(1).get())
    || hasRow(ctx.db.select({ id: bingUrlInspections.id }).from(bingUrlInspections)
      .where(eq(bingUrlInspections.projectId, project.id)).limit(1).get())
    || hasRow(ctx.db.select({ id: bingKeywordStats.id }).from(bingKeywordStats)
      .where(eq(bingKeywordStats.projectId, project.id)).limit(1).get())
    || hasRow(ctx.db.select({ id: bingTrafficDaily.id }).from(bingTrafficDaily)
      .where(eq(bingTrafficDaily.projectId, project.id)).limit(1).get())
  if (!storedData) return false

  const lastChange = ctx.db
    .select({ action: auditLog.action })
    .from(auditLog)
    .where(and(
      eq(auditLog.entityType, BING_CONNECTION_ENTITY),
      eq(auditLog.entityId, project.canonicalDomain),
      inArray(auditLog.action, [BING_CONNECTED_ACTION, BING_DISCONNECTED_ACTION]),
    ))
    .orderBy(desc(auditLog.createdAt))
    .limit(1)
    .get()
  return lastChange?.action !== BING_DISCONNECTED_ACTION
}

/** The check's code for a sign-in that cannot be used. The error carries the cause and the repair. */
const SIGN_IN_CODES: Record<BingSignInReason, string> = {
  'bing-sign-in-ended': 'bing.auth.sign-in-ended',
  'bing-oauth-client-refused': 'bing.auth.oauth-client-refused',
  'bing-oauth-not-configured': 'bing.auth.oauth-not-configured',
  'bing-connection-changed': 'bing.auth.connection-changed',
  'bing-sign-in-not-saved': 'bing.auth.sign-in-not-saved',
}

/** Both ways to connect, for a project name that is already shell-quoted. */
const connectCommands = (project: string) =>
  `\`canonry bing connect ${project} --api-key <key>\` or \`canonry bing connect ${project} --sign-in\``

export const BING_AUTH_CHECKS: readonly CheckDefinition[] = [
  {
    id: 'bing.auth.connection',
    category: CheckCategories.auth,
    scope: CheckScopes.project,
    title: 'Bing WMT connection',
    run: async (ctx) => {
      if (!ctx.project) {
        return {
          status: CheckStatuses.skipped,
          code: 'bing.auth.no-project',
          summary: 'Project context required.',
          remediation: null,
        }
      }

      const store = ctx.bingConnectionStore
      if (!store) {
        return {
          status: CheckStatuses.skipped,
          code: 'bing.auth.store-unavailable',
          summary: 'Bing connection store is not configured for this deployment.',
          remediation: null,
        }
      }

      const conn = store.getConnection(ctx.project.canonicalDomain)
      if (!conn) {
        // Bing is optional: a project that never used it, or disconnected it,
        // has nothing to fix.
        if (!lostBingConnection(ctx, ctx.project)) {
          return {
            status: CheckStatuses.skipped,
            code: 'bing.auth.not-connected',
            summary: `${ctx.project.name} has not connected Bing Webmaster Tools.`,
            remediation: `Optional: run ${connectCommands(shellQuote(ctx.project.name))} to track Bing indexing.`,
          }
        }
        return {
          status: CheckStatuses.fail,
          code: 'bing.auth.no-connection',
          summary: `No Bing connection for ${ctx.project.canonicalDomain}, but ${ctx.project.name} has stored Bing data from an earlier connection.`,
          remediation: `Run ${connectCommands(shellQuote(ctx.project.name))} to authorize.`,
        }
      }

      const credential = store.getCredential?.(ctx.project) ?? conn.apiKey
      if (!credential) {
        const reconnect = reconnectProject(ctx.db, ctx.project, conn)
        return {
          status: CheckStatuses.fail,
          code: 'bing.auth.no-api-key',
          summary: 'Bing connection exists but has no API key or sign-in stored.',
          remediation: reconnect === null
            ? BING_RECONNECT_ELSEWHERE
            : `Run ${connectCommands(shellQuote(reconnect))} to re-authorize.`,
        }
      }

      const isKey = typeof credential === 'string'
      try {
        await getSites(credential)
        return {
          status: CheckStatuses.ok,
          code: 'bing.auth.connected',
          summary: isKey ? 'Bing API key is valid and can list sites.' : 'The sign-in to Bing works and can list sites.',
          remediation: null,
        }
      } catch (err) {
        const signIn = bingSignInFailure(err)
        if (signIn) {
          return { status: CheckStatuses.fail, code: SIGN_IN_CODES[signIn.reason], summary: signIn.cause, remediation: signIn.remediation }
        }
        const message = describeError(err)
        return {
          status: CheckStatuses.fail,
          code: 'bing.auth.verification-failed',
          summary: isKey ? 'Bing API key verification failed.' : `Canonry could not check the sign-in to Bing. ${message}`,
          remediation: isKey
            ? 'Verify your Bing API key is correct and active in Bing Webmaster Tools.'
            : 'Bing did not end the sign-in. Run the check again in a few minutes.',
          details: { error: message },
        }
      }
    },
  },
  {
    id: 'bing.auth.site-access',
    category: CheckCategories.auth,
    scope: CheckScopes.project,
    title: 'Bing site access',
    run: async (ctx) => {
      if (!ctx.project) {
        return {
          status: CheckStatuses.skipped,
          code: 'bing.auth.no-project',
          summary: 'Project context required.',
          remediation: null,
        }
      }

      const store = ctx.bingConnectionStore
      if (!store) {
        return {
          status: CheckStatuses.skipped,
          code: 'bing.auth.store-unavailable',
          summary: 'Bing connection store is not configured.',
          remediation: null,
        }
      }

      const conn = store.getConnection(ctx.project.canonicalDomain)
      const credential = store.getCredential?.(ctx.project) ?? conn?.apiKey
      if (!conn || !credential) {
        return {
          status: CheckStatuses.skipped,
          code: 'bing.auth.no-connection',
          summary: 'Skipped — no Bing connection (see bing.auth.connection).',
          remediation: null,
        }
      }

      if (!conn.siteUrl) {
        return {
          status: CheckStatuses.fail,
          code: 'bing.auth.no-site-selected',
          summary: 'Bing connection has no site URL selected.',
          remediation: `Run \`canonry bing sites ${shellQuote(ctx.project.name)}\` to see available sites, then \`canonry bing set-site ${shellQuote(ctx.project.name)} <url>\`.`,
        }
      }

      try {
        const sites = await getSites(credential)
        const match = sites.find((s) => s.Url === conn.siteUrl)

        if (!match) {
          return {
            status: CheckStatuses.fail,
            code: 'bing.auth.site-not-found',
            summary: `Configured site "${conn.siteUrl}" is not in the authorized account's site list.`,
            remediation: `Add and verify "${conn.siteUrl}" in Bing Webmaster Tools, or pick an existing site using \`canonry bing set-site ${shellQuote(ctx.project.name)} <url>\`.`,
            details: {
              configuredSite: conn.siteUrl,
              // The rest of the account is for a caller who may list its sites (`bing sites`).
              ...(ctx.callerIsInstanceAdministrator === false ? {} : { availableSites: sites.map((s) => s.Url) }),
            },
          }
        }

        if (!match.IsVerified) {
          return {
            status: CheckStatuses.fail,
            code: 'bing.auth.site-not-verified',
            summary: `Site "${conn.siteUrl}" is registered but not verified in Bing.`,
            remediation: 'Complete site verification in Bing Webmaster Tools (DNS, HTML file, or Meta tag).',
            details: { siteUrl: conn.siteUrl },
          }
        }

        return {
          status: CheckStatuses.ok,
          code: 'bing.auth.site-verified',
          summary: `Site "${conn.siteUrl}" is verified and accessible.`,
          remediation: null,
        }
      } catch (err) {
        if (bingSignInFailure(err)) {
          return {
            status: CheckStatuses.skipped,
            code: 'bing.auth.token-unresolved',
            summary: 'Skipped — the sign-in to Bing cannot be used (see bing.auth.connection).',
            remediation: null,
          }
        }
        const message = describeError(err)
        return {
          status: CheckStatuses.fail,
          code: 'bing.auth.site-check-failed',
          summary: 'Failed to verify Bing site access.',
          remediation: 'Check Bing Webmaster Tools availability.',
          details: { error: message },
        }
      }
    },
  },
]
