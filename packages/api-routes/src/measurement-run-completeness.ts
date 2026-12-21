/**
 * Did a run actually produce the measurements it promised?
 *
 * Each frozen provider slot needs exactly one snapshot. A missing, duplicate
 * or unexpected row would change the denominator used by sweep readers.
 *
 * A planless run measures the live query set. A pinned plan still needs its
 * manifest even if storage lost it.
 */

import { and, eq, inArray, sql } from 'drizzle-orm'
import { measurementSlotKey, parseMeasurementRunManifestV1 } from '@canonry/canonry-contracts'
import { querySnapshots, runs, type DatabaseClient } from '@canonry/canonry-db'
import { chunks } from './keyed-visitor-state.js'

export interface MeasurementRunCompleteness {
  /** Whether this run measured a published plan at all. */
  planned: boolean
  executed: number
  expected: number
  complete: boolean
}

/** One expected manifest slot: an execution node answered by one provider. */
export interface MeasurementRunSlot {
  executionId: string
  /** Lowercased for matching. SQLite indexes the provider as stored. */
  provider: string
  /** The model the manifest froze for this slot, or null when it froze none. */
  requestedModel: string | null
}

export interface MeasurementRunSlotState {
  planned: boolean
  /** False when the run has a manifest that cannot be parsed. */
  readable: boolean
  expected: MeasurementRunSlot[]
  /** Expected slots with no snapshot row. The set a fill executes. */
  missing: MeasurementRunSlot[]
  executed: number
  /** At least one row cannot be assigned to its own expected slot. */
  hasUnboundSnapshot: boolean
}

export { measurementSlotKey }

/** Only runs with neither a pinned revision nor a manifest can skip slot validation. */
export const plannedMeasurementRun = sql<number>`(${runs.measurementPlanVersionId} is not null or ${runs.measurementManifest} is not null)`

/**
 * Which of a run's expected slots have a snapshot and which do not. The single
 * source for both "is this run complete" and "what would a fill execute", so
 * the two can never disagree about a slot.
 *
 * A slot counts as recorded once any row answers it. A row whose cited-URL
 * capture failed still carries a real answer and mention, and asking again
 * would need a second row the slot index forbids, so it is not missing.
 */
export function measurementRunSlotState(db: DatabaseClient, runId: string): MeasurementRunSlotState {
  const run = db.select({ manifest: runs.measurementManifest }).from(runs)
    .where(and(eq(runs.id, runId), plannedMeasurementRun)).get()
  if (!run) return { planned: false, readable: true, expected: [], missing: [], executed: 0, hasUnboundSnapshot: false }

  const rows = db.select(slotColumns).from(querySnapshots).where(eq(querySnapshots.runId, runId)).all()
  return slotState(run.manifest, rows)
}

const slotColumns = { executionId: querySnapshots.measurementExecutionId, provider: querySnapshots.provider }
type SlotRow = { executionId: string | null; provider: string }

function slotState(manifest: unknown, rows: readonly SlotRow[]): MeasurementRunSlotState {
  const expected = new Map<string, MeasurementRunSlot>()
  try {
    for (const slot of parseMeasurementRunManifestV1(manifest).expectedSlots) {
      const provider = slot.provider.trim().toLocaleLowerCase('en')
      expected.set(measurementSlotKey(slot.executionId, provider), {
        executionId: slot.executionId,
        provider,
        requestedModel: slot.requestedModel ?? null,
      })
    }
  } catch {
    // An unreadable manifest is not a licence to treat the run as whole.
    return { planned: true, readable: false, expected: [], missing: [], executed: 0, hasUnboundSnapshot: false }
  }

  const recorded = recordedMeasurementSlots(expected, rows)
  return {
    planned: true,
    readable: true,
    expected: [...expected.values()],
    missing: [...expected].filter(([key]) => !recorded.has(key)).map(([, slot]) => slot),
    executed: recorded.size,
    hasUnboundSnapshot: rows.length !== recorded.size,
  }
}

/** Each row must add a distinct expected key. A missing execution id, an
 * unexpected key or a duplicate after normalization leaves an extra row. */
export function recordedMeasurementSlots(expected: Pick<ReadonlySet<string>, 'has'>, rows: readonly SlotRow[]): Set<string> {
  const recorded = new Set<string>()
  for (const row of rows) {
    const executionId = row.executionId?.trim()
    if (!executionId) continue
    const key = measurementSlotKey(executionId, row.provider)
    if (expected.has(key)) recorded.add(key)
  }
  return recorded
}

export function measurementRunCompleteness(db: DatabaseClient, runId: string): MeasurementRunCompleteness {
  return completeness(measurementRunSlotState(db, runId))
}

function isCompleteMeasurement(planned: boolean, readable: boolean, missingSlots: number, hasUnboundSnapshot: boolean): boolean {
  return !planned || (readable && missingSlots === 0 && !hasUnboundSnapshot)
}

function completeness(state: MeasurementRunSlotState): MeasurementRunCompleteness {
  return {
    planned: state.planned,
    executed: state.executed,
    expected: state.expected.length,
    complete: isCompleteMeasurement(state.planned, state.readable, state.missing.length, state.hasUnboundSnapshot),
  }
}

/** Read manifests and slot identities in bounded batches, never answer bodies.
 * Planless runs have no frozen denominator and need no snapshot read. */
export function incompleteMeasurementRuns(db: DatabaseClient, runIds: readonly string[]): Set<string> {
  const incomplete = new Set<string>()
  for (const batch of chunks(runIds, 32)) {
    const planned = db.select({ id: runs.id, manifest: runs.measurementManifest })
      .from(runs)
      .where(and(inArray(runs.id, batch), plannedMeasurementRun))
      .all()
    if (!planned.length) continue

    const rows = db.select({ runId: querySnapshots.runId, ...slotColumns })
      .from(querySnapshots)
      .where(inArray(querySnapshots.runId, planned.map(run => run.id)))
      .all()
    const byRun = new Map<string, typeof rows>()
    for (const row of rows) {
      const group = byRun.get(row.runId)
      if (group) group.push(row)
      else byRun.set(row.runId, [row])
    }
    for (const run of planned) {
      const state = slotState(run.manifest, byRun.get(run.id) ?? [])
      if (!completeness(state).complete) incomplete.add(run.id)
    }
  }
  return incomplete
}
