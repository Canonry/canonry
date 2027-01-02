import { randomUUID } from 'node:crypto'
import {
  operationInProgress,
  RunStatuses,
  validationError,
  type RunStatus,
  type WebflowSeoProjectSignalsDto,
  type WebflowSnapshotFailure,
  type WebflowSnapshotObservationDto,
} from '@canonry/canonry-contracts'
import { and, asc, count, desc, eq, inArray, isNull, lte, or } from 'drizzle-orm'
import type { DatabaseClient } from './client.js'
import { webflowSnapshotObservations, webflowSnapshotRuns } from './webflow-snapshot-schema.js'

const LEASE_MS = 2 * 60_000
const MAX_RESUME_AGE_MS = 24 * 60 * 60_000

export interface WebflowSnapshotAccess {
  projectId: string
  siteId: string
  connectionCreatedAt: string
}

export interface WebflowSnapshotScope extends WebflowSnapshotAccess {
  localeId: string | null
  host: string | null
}

export type WebflowSnapshotRunRow = typeof webflowSnapshotRuns.$inferSelect
export type WebflowSnapshotClaim = { run: WebflowSnapshotRunRow; owner: string }

interface ClaimInput {
  scope: WebflowSnapshotScope
  analysisRevision?: string
  full?: boolean
  resume?: string
  now: string
}

interface CheckpointInput {
  sourceRevision: string | null
  nextCursor: string | null
  catalogComplete: boolean
  total: number | null
  observations: WebflowSnapshotObservationDto[]
  projectSignals?: WebflowSeoProjectSignalsDto | null
  analysisSourceChanged?: boolean
  failure?: WebflowSnapshotFailure
  retryAt?: string | null
  host?: string | null
  now: string
}

function accessFilter(access: WebflowSnapshotAccess) {
  return and(
    eq(webflowSnapshotRuns.projectId, access.projectId),
    eq(webflowSnapshotRuns.siteId, access.siteId),
    eq(webflowSnapshotRuns.connectionCreatedAt, access.connectionCreatedAt),
  )
}

function changeInstant(now: string, deltaMs: number) {
  return new Date(Date.parse(now) + deltaMs).toISOString()
}

function wrongCheckpoint() {
  return validationError('This Webflow resume cursor is invalid, expired, or belongs to a different site, project or selection.')
}

/** Expanding a cursor and replaying a finished one must apply the same scope. */
function matchesWebflowSelection(
  run: { host: string | null; resolvedHost: string | null; localeId: string | null; full: boolean },
  host: string | null, localeId: string | null, full?: boolean,
): boolean {
  if (host !== null && host !== (run.resolvedHost ?? run.host)) return false
  if (localeId !== null && localeId !== run.localeId) return false
  return full === undefined || full === run.full
}

function webflowRevisionChanged(previous: string | null, incoming: string | null): boolean {
  return previous !== null && incoming !== null && previous !== incoming
}

interface WebflowCheckpoint {
  catalogComplete: boolean
  status: RunStatus
}

/** A later page cannot repair a gap. Only the final page needs to account for the entire catalog. */
function webflowCheckpoint(
  previous: boolean, page: boolean, total: number | null, seen: number, cursor: string | null, failure?: WebflowSnapshotFailure,
): WebflowCheckpoint {
  const continuing = failure === 'provider_rate_limited' || failure === 'interrupted' || cursor !== null
  const catalogComplete = previous && page && (continuing || total === seen)
  const status = continuing ? RunStatuses.running
    : catalogComplete && failure === undefined ? RunStatuses.completed : RunStatuses.partial
  return { status, catalogComplete }
}

export class WebflowSnapshotRepository {
  constructor(private readonly db: DatabaseClient) {}

  claim(input: ClaimInput): WebflowSnapshotClaim {
    const { scope, resume, now } = input
    // Keep expiry recorded even when the subsequent resume request is refused.
    this.db.update(webflowSnapshotRuns).set({
      status: RunStatuses.failed, finishedAt: now, updatedAt: now, leaseOwner: null, leaseUntil: null, failure: 'expired',
    }).where(and(
      eq(webflowSnapshotRuns.projectId, scope.projectId),
      eq(webflowSnapshotRuns.status, RunStatuses.running),
      lte(webflowSnapshotRuns.startedAt, changeInstant(now, -MAX_RESUME_AGE_MS)),
    )).run()

    return this.db.transaction(tx => {
      const owner = randomUUID()
      const leaseUntil = changeInstant(now, LEASE_MS)
      if (resume !== undefined) {
        const run = tx.select().from(webflowSnapshotRuns).where(and(
          accessFilter(scope),
          eq(webflowSnapshotRuns.resumeKey, resume),
          eq(webflowSnapshotRuns.status, RunStatuses.running),
        )).get()
        if (!run || !matchesWebflowSelection(run, scope.host, scope.localeId, input.full)) throw wrongCheckpoint()
        if (run.retryAt && run.retryAt > now) {
          throw operationInProgress('Webflow is limiting requests. Continue the sync after its retry time.', { retryAt: run.retryAt })
        }
        if (run.leaseUntil && run.leaseUntil > now) {
          throw operationInProgress('A Webflow sync request is already active.', { snapshotId: run.id })
        }
        const claimed = tx.update(webflowSnapshotRuns).set({ leaseOwner: owner, leaseUntil, updatedAt: now })
          .where(eq(webflowSnapshotRuns.id, run.id)).returning().get()
        return { run: claimed!, owner }
      }

      const pending = tx.select().from(webflowSnapshotRuns).where(and(
        eq(webflowSnapshotRuns.projectId, scope.projectId),
        eq(webflowSnapshotRuns.status, RunStatuses.running),
      )).get()
      if (pending) {
        if (pending.siteId === scope.siteId && pending.connectionCreatedAt === scope.connectionCreatedAt) {
          throw operationInProgress('Continue the current Webflow sync with its resume cursor.', {
            snapshotId: pending.id, resume: pending.resumeKey, retryAt: pending.retryAt,
          })
        }
        // A replacement connection invalidates the former run and its lease.
        tx.update(webflowSnapshotRuns).set({
          status: RunStatuses.cancelled, leaseOwner: null, leaseUntil: null,
          failure: 'source_changed', finishedAt: now, updatedAt: now,
        }).where(eq(webflowSnapshotRuns.id, pending.id)).run()
      }
      const run = tx.insert(webflowSnapshotRuns).values({
        ...scope, id: randomUUID(), full: input.full ?? false, status: RunStatuses.running, resumeKey: randomUUID(),
        leaseOwner: owner, leaseUntil, startedAt: now, updatedAt: now, analysisRevision: input.analysisRevision,
      }).returning().get()
      return { run, owner }
    }, { behavior: 'immediate' })
  }

  checkpoint(claim: WebflowSnapshotClaim, input: CheckpointInput): WebflowSnapshotRunRow {
    return this.db.transaction(tx => {
      const where = and(
        eq(webflowSnapshotRuns.id, claim.run.id),
        eq(webflowSnapshotRuns.status, RunStatuses.running),
        eq(webflowSnapshotRuns.leaseOwner, claim.owner),
      )
      const run = tx.select().from(webflowSnapshotRuns).where(where).get()
      if (!run) throw operationInProgress('This Webflow sync lease has changed. Use the current resume cursor.')
      if (webflowRevisionChanged(run.sourceRevision, input.sourceRevision)) {
        throw wrongCheckpoint()
      }
      if (input.observations.length) {
        tx.insert(webflowSnapshotObservations).values(input.observations.map(observation => ({
          snapshotId: run.id, identity: observation.identity, observation,
        }))).onConflictDoNothing().run()
      }
      const seen = tx.select({ value: count() }).from(webflowSnapshotObservations)
        .where(eq(webflowSnapshotObservations.snapshotId, run.id)).get()?.value ?? 0
      const total = input.total ?? run.total
      const { catalogComplete, status } = webflowCheckpoint(
        run.catalogComplete, input.catalogComplete, total, seen, input.nextCursor, input.failure,
      )
      return tx.update(webflowSnapshotRuns).set({
        status, seen, catalogComplete, nextCursor: input.nextCursor, resolvedHost: run.resolvedHost ?? input.host ?? null,
        sourceRevision: run.sourceRevision ?? input.sourceRevision,
        total,
        projectSignals: run.projectSignals ?? input.projectSignals ?? null,
        analysisSourceChanged: run.analysisSourceChanged || input.analysisSourceChanged === true,
        leaseOwner: null, leaseUntil: null, retryAt: input.retryAt ?? null, failure: input.failure ?? null,
        updatedAt: input.now, finishedAt: status === RunStatuses.running ? null : input.now,
      }).where(where).returning().get()!
    }, { behavior: 'immediate' })
  }

  terminalResume(input: ClaimInput): WebflowSnapshotRunRow | undefined {
    if (input.resume === undefined) return undefined
    const run = this.db.select().from(webflowSnapshotRuns).where(and(accessFilter(input.scope),
      eq(webflowSnapshotRuns.resumeKey, input.resume))).get()
    if (!run || run.status === RunStatuses.running || run.startedAt <= changeInstant(input.now, -MAX_RESUME_AGE_MS)) return undefined
    if (!matchesWebflowSelection(run, input.scope.host, input.scope.localeId, input.full)) throw wrongCheckpoint()
    return run
  }

  get(access: WebflowSnapshotAccess, id: string) {
    return this.db.select().from(webflowSnapshotRuns).where(and(accessFilter(access), eq(webflowSnapshotRuns.id, id))).get()
  }

  latest(scope: WebflowSnapshotScope, status?: RunStatus, { includeAllLocales = false } = {}) {
    const allLocales = isNull(webflowSnapshotRuns.localeId)
    const selectedLocale = scope.localeId === null ? allLocales : eq(webflowSnapshotRuns.localeId, scope.localeId)
    return this.db.select().from(webflowSnapshotRuns).where(and(
      accessFilter(scope),
      includeAllLocales && scope.localeId !== null ? or(selectedLocale, allLocales) : selectedLocale,
      scope.host === null ? undefined : or(eq(webflowSnapshotRuns.host, scope.host), eq(webflowSnapshotRuns.resolvedHost, scope.host)),
      status === undefined ? undefined : eq(webflowSnapshotRuns.status, status),
    )).orderBy(desc(webflowSnapshotRuns.startedAt), desc(webflowSnapshotRuns.id)).get()
  }

  releaseInterrupted(claim: WebflowSnapshotClaim, now: string) {
    this.db.update(webflowSnapshotRuns).set({
      leaseOwner: null, leaseUntil: null, failure: 'interrupted', updatedAt: now,
    }).where(and(eq(webflowSnapshotRuns.id, claim.run.id), eq(webflowSnapshotRuns.status, RunStatuses.running),
      eq(webflowSnapshotRuns.leaseOwner, claim.owner))).run()
  }

  seenIdentities(claim: WebflowSnapshotClaim, identities: string[]) {
    if (identities.length === 0) return new Set<string>()
    const table = webflowSnapshotObservations
    const rows = this.db.select({ identity: table.identity }).from(table)
      .innerJoin(webflowSnapshotRuns, eq(webflowSnapshotRuns.id, table.snapshotId))
      .where(and(accessFilter(claim.run), eq(table.snapshotId, claim.run.id),
        eq(webflowSnapshotRuns.leaseOwner, claim.owner), inArray(table.identity, identities))).all()
    return new Set(rows.map(row => row.identity))
  }

  observations(access: WebflowSnapshotAccess, snapshotId: string): WebflowSnapshotObservationDto[] {
    return this.db.select({ observation: webflowSnapshotObservations.observation })
      .from(webflowSnapshotObservations)
      .innerJoin(webflowSnapshotRuns, eq(webflowSnapshotRuns.id, webflowSnapshotObservations.snapshotId))
      .where(and(accessFilter(access), eq(webflowSnapshotRuns.id, snapshotId)))
      .orderBy(asc(webflowSnapshotObservations.identity)).all().map(row => row.observation)
  }
}
