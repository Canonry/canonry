/**
 * Did a run actually produce the measurements it promised?
 *
 * A run pinned to a plan carries a manifest of expected provider slots. Rows
 * missing from that manifest are not a smaller measurement, they are an
 * unfinished one: a rate taken over what did land would be a rate over a
 * partial denominator, and an insight derived from it states a conclusion
 * about questions nobody answered. Nor may a plan-pinned run carry an extra
 * unbound snapshot: a row with no execution id cannot be reconciled to the
 * frozen denominator, even if every expected slot happened to arrive.
 *
 * A run with no manifest is reported complete. Planless runs measure the live
 * query set and have no promise to fall short of, so nothing about their
 * existing behaviour changes.
 */

import { and, eq, inArray, isNotNull } from 'drizzle-orm'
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
  /** Lowercased, the key the manifest and the snapshot index both use. */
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
  hasUnboundSnapshot: boolean
}

export { measurementSlotKey }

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
  const run = db.select({ manifest: runs.measurementManifest }).from(runs).where(eq(runs.id, runId)).get()
  if (run?.manifest == null) return { planned: false, readable: true, expected: [], missing: [], executed: 0, hasUnboundSnapshot: false }

  const rows = db.select(slotColumns).from(querySnapshots).where(eq(querySnapshots.runId, runId)).all()
  return slotState(run.manifest, rows)
}

const slotColumns = { executionId: querySnapshots.measurementExecutionId, provider: querySnapshots.provider }

function slotState(manifest: unknown, rows: readonly { executionId: string | null; provider: string }[]): MeasurementRunSlotState {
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

  // A raw row count is a cardinality check, not a slot check: two rows
  // answering the same expected slot and zero rows answering another would
  // still clear a `>= expected` bar. Compare against the manifest's own slot
  // identity instead, so a slot only counts once it is actually filled. Rows
  // with no execution id predate plan execution and cannot be attributed to
  // any slot.
  const recorded = new Set<string>()
  let hasUnboundSnapshot = false
  for (const row of rows) {
    const executionId = row.executionId?.trim()
    if (!executionId) {
      hasUnboundSnapshot = true
      continue
    }
    const key = measurementSlotKey(executionId, row.provider)
    if (expected.has(key)) recorded.add(key)
  }

  return {
    planned: true,
    readable: true,
    expected: [...expected.values()],
    missing: [...expected].filter(([key]) => !recorded.has(key)).map(([, slot]) => slot),
    executed: recorded.size,
    hasUnboundSnapshot,
  }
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
      .where(and(inArray(runs.id, batch), isNotNull(runs.measurementManifest)))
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
      if (run.manifest === null) continue
      const state = slotState(run.manifest, byRun.get(run.id) ?? [])
      if (!completeness(state).complete) incomplete.add(run.id)
    }
  }
  return incomplete
}
