import { desc, eq } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  gaAcquisitionDaily,
  gaAiReferrals,
  gaDailyTotals,
  gaSyncCoverage,
  gaLeadEventsDaily,
  gaMeasurementSyncStates,
  gaPageMetrics,
  gaPageWindows,
  gaSearchLandingPages,
  gaSearchLandingWindows,
  gaSocialReferrals,
  gaTrafficSnapshots,
  gaTrafficSummaries,
  gaTrafficWindowSummaries,
  gaWindowMetrics,
  projects,
} from '@canonry/canonry-db'
import { hasArchivedHistory, moveConnectionHistory, type HistorySource } from './connection-history.js'
import type { Ga4CredentialStore } from './ga.js'
import type { GoogleConnectionStore } from './google.js'
import { writeAuditLog } from './helpers.js'

type Database = FastifyInstance['db']
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

/** The connection stores a project's GA4 property resolves from. */
export interface Ga4ConnectionStores {
  ga4CredentialStore?: Ga4CredentialStore
  googleConnectionStore?: GoogleConnectionStore
}

/** A project as GA4 property resolution needs it. */
export type Ga4Project = Pick<typeof projects.$inferSelect, 'id' | 'name' | 'canonicalDomain'>

/**
 * The GA4 property a project resolves to now, in the order the GA sync
 * resolves credentials: the project's service-account connection first, then
 * the domain's OAuth (`ga4`) connection. The same property `GET /ga/status`
 * reports. Reads stored connection records only: no token refresh and no
 * Google call. Null when neither names a property.
 */
export function resolveCurrentGa4PropertyId(
  stores: Ga4ConnectionStores,
  projectName: string,
  canonicalDomain: string,
): string | null {
  const serviceAccount = stores.ga4CredentialStore?.getConnection(projectName)
  if (serviceAccount?.propertyId) return serviceAccount.propertyId
  return stores.googleConnectionStore?.getConnection(canonicalDomain, 'ga4')?.propertyId ?? null
}

/**
 * Every table a GA4 sync fills from the project's property. Only coverage and
 * Search Console landing-page windows record their property, so
 * once two properties' rows are stored, nothing tells them apart. The sync
 * state moves with them: its timestamps would turn the next property's full
 * backfill into an incremental refresh.
 */
const gaHistory: HistorySource = {
  connection: 'ga4',
  tables: [
    gaTrafficSnapshots,
    gaTrafficSummaries,
    gaTrafficWindowSummaries,
    gaWindowMetrics,
    gaDailyTotals,
    gaSyncCoverage,
    gaAiReferrals,
    gaSocialReferrals,
    gaAcquisitionDaily,
    gaLeadEventsDaily,
    gaSearchLandingPages,
    gaSearchLandingWindows,
    gaPageMetrics,
    gaPageWindows,
    gaMeasurementSyncStates,
  ],
}

/**
 * Google OAuth connections use the exact canonical domain as their store key.
 * A change can affect every project on that domain.
 */
export function projectsSharingGoogleConnection(db: Database, canonicalDomain: string): Ga4Project[] {
  return db.select({ id: projects.id, name: projects.name, canonicalDomain: projects.canonicalDomain })
    .from(projects)
    .where(eq(projects.canonicalDomain, canonicalDomain))
    .all()
}

/** A project and the GA4 property it resolved to before a connection write. */
export interface Ga4PropertyReading {
  project: Ga4Project
  propertyId: string | null
}

/** Each project's current GA4 property, read before a write that may change it. */
export function readGa4Properties(
  stores: Ga4ConnectionStores,
  gaProjects: readonly Ga4Project[],
): Ga4PropertyReading[] {
  return gaProjects.map((project) => ({
    project,
    propertyId: resolveCurrentGa4PropertyId(stores, project.name, project.canonicalDomain),
  }))
}

/**
 * The property the project's stored rows came from: the one its last sync read,
 * or else the one it had `selected`. Before syncs recorded coverage, only the
 * landing-page snapshot named theirs.
 */
function storedProperty(tx: Transaction, projectId: string, selected: string | null): string | null {
  const lastRead = tx.select({ propertyId: gaSyncCoverage.propertyId }).from(gaSyncCoverage)
    .where(eq(gaSyncCoverage.projectId, projectId)).orderBy(desc(gaSyncCoverage.syncedAt)).limit(1).get()
    ?? tx.select({ propertyId: gaSearchLandingWindows.propertyId }).from(gaSearchLandingWindows)
      .where(eq(gaSearchLandingWindows.projectId, projectId)).limit(1).get()
  return lastRead?.propertyId ?? selected
}

/**
 * After a write to a GA4 connection, and before a sync stores its rows: put away
 * the GA history of every project in `before` whose rows came from another
 * property than the one it resolves to now, and bring back what was kept for that
 * one. A project still on the same property keeps its rows, so a rotated key or a
 * repeated connect changes nothing. Each project that moves gets its own
 * `ga4.history-moved` audit entry, because the write may belong to another
 * project on the same domain.
 */
export function moveGaHistory(
  tx: Transaction,
  stores: Ga4ConnectionStores,
  before: readonly Ga4PropertyReading[],
  actor = 'api',
): void {
  for (const { project, propertyId: selected } of before) {
    const propertyId = resolveCurrentGa4PropertyId(stores, project.name, project.canonicalDomain)
    const previousPropertyId = storedProperty(tx, project.id, selected)
    if (previousPropertyId === propertyId) continue
    // Nothing says whose these rows are. They stay, unless this property has history to bring back.
    if (!previousPropertyId && !hasArchivedHistory(tx, gaHistory, project.id, propertyId)) continue
    const moved = moveConnectionHistory(tx, gaHistory, project.id, previousPropertyId, propertyId)
    if (moved.archived || moved.restored) writeAuditLog(tx, {
      projectId: project.id,
      actor,
      action: 'ga4.history-moved',
      entityType: 'ga_connection',
      entityId: propertyId,
      diff: { previousPropertyId, propertyId, ...moved },
    })
  }
}
