import { createHash } from 'node:crypto'
import { defaultSearchSitemapUrl, googleConnectionTypeSchema, RunKinds, type RefreshKind } from '@canonry/canonry-contracts'
import { adsConnections, gbpLocations, googleAdsConnections, gtmConnections, measurementPlans, projects, type DatabaseClient } from '@canonry/canonry-db'
import { and, asc, eq } from 'drizzle-orm'
import { getOpenAiAdsConnection } from './ads-config.js'
import type { CanonryConfig, GoogleConnectionType } from './config.js'
import { getBingConnection } from './bing-config.js'
import { getGa4Connection } from './ga4-config.js'
import { getGoogleAdsConnection } from './google-ads-config.js'
import { getGoogleConnection } from './google-config.js'
import { getGtmConnection } from './gtm-config.js'

/** Bind an unstarted receipt to its saved account and selection across restarts. */
export function refreshRevision(db: DatabaseClient, projectId: string, kind: RefreshKind, domain: string, config: CanonryConfig): string {
  const scope = refreshScope(db, projectId, kind, domain, config)
  return createHash('sha256').update(JSON.stringify([projectId, kind, domain, scope])).digest('hex')
}

function refreshScope(db: DatabaseClient, projectId: string, kind: RefreshKind, domain: string, config: CanonryConfig) {
  const googleScope = (type: GoogleConnectionType) => {
    const conn = getGoogleConnection(config, domain, type)
    if (!conn) return null
    // Token refresh changes updatedAt. OAuth consent rotates grantId.
    const scope = [conn.grantId ?? conn.createdAt, conn.propertyId ?? null, conn.createdByProjectId ?? null]
    // A successful GSC sync also refreshes coverage for the selected sitemap.
    if (type === googleConnectionTypeSchema.enum.gsc && conn.propertyId) scope.push(conn.sitemapUrl || defaultSearchSitemapUrl(conn.propertyId, domain))
    return scope
  }
  const projectName = () => db.select({ name: projects.name }).from(projects).where(eq(projects.id, projectId)).get()?.name
  switch (kind) {
    case RunKinds['gsc-sync']:
      return googleScope('gsc')
    case RunKinds['bing-inspect-sitemap']:
    case RunKinds['bing-sync']: {
      const conn = getBingConnection(config, domain)
      // Bing writes this timestamp on key, sign-in or site changes, never when a sync renews a sign-in.
      return conn ? [conn.siteUrl ?? null, conn.createdByProjectId ?? null, conn.createdAt, conn.updatedAt] : null
    }
    case RunKinds['ga-sync']: {
      const name = projectName()
      const serviceAccount = name ? getGa4Connection(config, name) : undefined
      if (serviceAccount?.clientEmail && serviceAccount.privateKey && serviceAccount.propertyId) {
        return ['service-account', serviceAccount.propertyId, serviceAccount.clientEmail, serviceAccount.createdAt, serviceAccount.updatedAt]
      }
      return ['oauth', googleScope('ga4')]
    }
    case RunKinds['gbp-sync']: {
      const locations = db.select({ id: gbpLocations.id, account: gbpLocations.accountName, location: gbpLocations.locationName })
        .from(gbpLocations).where(and(eq(gbpLocations.projectId, projectId), eq(gbpLocations.selected, true)))
        .orderBy(asc(gbpLocations.id)).all()
      return [googleScope('gbp'), locations]
    }
    case RunKinds['ads-sync']: {
      const account = db.select({ id: adsConnections.id, account: adsConnections.adAccountId })
        .from(adsConnections).where(eq(adsConnections.projectId, projectId)).get()
      const name = projectName()
      const conn = name ? getOpenAiAdsConnection(config, name) : undefined
      return [account, conn ? [conn.adAccountId ?? null, conn.createdAt, conn.updatedAt] : null]
    }
    case RunKinds['google-ads-sync']: {
      const selection = db.select({
        id: googleAdsConnections.id, generation: googleAdsConnections.selectionGeneration,
        customer: googleAdsConnections.selectedCustomerId, manager: googleAdsConnections.selectedLoginCustomerId,
      }).from(googleAdsConnections).where(eq(googleAdsConnections.projectId, projectId)).get()
      const conn = getGoogleAdsConnection(config, projectId)
      return [selection, conn?.credentialGeneration ?? conn?.createdAt ?? null]
    }
    case RunKinds['gtm-sync']: {
      const selection = db.select({
        id: gtmConnections.id, generation: gtmConnections.selectionGeneration,
        account: gtmConnections.selectedAccountId, container: gtmConnections.selectedContainerId, workspace: gtmConnections.selectedWorkspaceId,
      }).from(gtmConnections).where(eq(gtmConnections.projectId, projectId)).get()
      const conn = getGtmConnection(config, projectId)
      return [selection, conn?.credentialGeneration ?? conn?.createdAt ?? null]
    }
    case RunKinds['web-analytics-sync']: {
      const sources = (config.webAnalytics?.connections ?? []).filter(conn => conn.projectId === projectId)
      const plan = sources.some(conn => conn.targetKey !== undefined)
        ? db.select({ activeVersionId: measurementPlans.activeVersionId }).from(measurementPlans)
          .where(eq(measurementPlans.projectId, projectId)).get()
        : undefined
      return [plan, sources.map(conn => JSON.stringify([
        conn.provider, conn.targetKey ?? null, conn.revision ?? null, conn.connectedAt,
      ])).sort()]
    }
    case RunKinds['social-stats-sync']:
      // Every stored post names its account, so whichever accounts are connected
      // when the sync starts are the right ones. Reading them here would drop a
      // day's readings when config.yaml changes after the receipt is saved.
      return null
  }
}
