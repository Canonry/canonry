import { beforeAll, beforeEach, describe, it, expect } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import crypto from 'node:crypto'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, runs, querySnapshots, type DatabaseClient } from '@canonry/canonry-db'
import { incompleteMeasurementRuns, measurementRunCompleteness } from '../src/measurement-run-completeness.js'
import { evaluateRunFill } from '../src/run-fill.js'
import { measurementPlanV2Fixture, publishPlanV2, seedPlanV2Sweep } from './measurement-plan-v2-fixture.js'

describe('measurementRunCompleteness', () => {
  let db: DatabaseClient
  const projectId = 'completeness-site'
  const now = '2026-01-01T00:00:00Z'
  beforeAll(() => {
    db = createTestDatabase()
    db.insert(projects).values({
      id: projectId, name: projectId, displayName: 'Completeness', canonicalDomain: 'example.com',
      country: 'US', language: 'en', providers: ['gemini', 'openai'], createdAt: now, updatedAt: now,
    }).run()
    return () => { db.$client.close() }
  })
  beforeEach(() => {
    db.$client.exec('SAVEPOINT completeness')
    return () => { db.$client.exec('ROLLBACK TO completeness; RELEASE completeness') }
  })

  it('does not let a stray row inflate the count past a slot nobody answered', () => {
    // Two rows exist and two slots are expected, but only one row is
    // attributable to an expected slot (e1/openai). The second carries no
    // execution id — it is not evidence that e2/gemini ran. A raw row count
    // of 2 against an expected count of 2 would say "complete"; the manifest
    // was not.
    const runId = 'r-stray-row'
    db.insert(runs).values({
      id: runId,
      projectId,
      status: 'partial',
      measurementPlanVersionId: null,
      measurementManifest: {
        schemaVersion: 1,
        expectedSlots: [
          { executionId: 'e1', queryText: 'widget pricing', provider: 'openai', context: null },
          { executionId: 'e2', queryText: 'widget pricing', provider: 'gemini', context: null },
        ],
      },
      createdAt: now,
    }).run()
    db.insert(querySnapshots).values([
      {
        id: crypto.randomUUID(), runId, queryId: null, provider: 'openai',
        citationState: 'cited', citedDomains: [], competitorOverlap: [],
        measurementExecutionId: 'e1', createdAt: now,
      },
      {
        id: crypto.randomUUID(), runId, queryId: null, provider: 'openai',
        citationState: 'not-cited', citedDomains: [], competitorOverlap: [],
        measurementExecutionId: null, createdAt: now,
      },
    ]).run()

    expect(measurementRunCompleteness(db, runId)).toEqual({
      planned: true, executed: 1, expected: 2, complete: false,
    })
  })

  it('reports complete once every expected slot has exactly one matching row', () => {
    // Separating execution and provider with a space used to merge these slots.
    const runId = 'r-filled'
    db.insert(runs).values({
      id: runId,
      projectId,
      status: 'completed',
      measurementPlanVersionId: null,
      measurementManifest: {
        schemaVersion: 1,
        expectedSlots: [
          { executionId: 'group north', queryText: 'widget pricing', provider: 'openai', context: null },
          { executionId: 'group', queryText: 'widget pricing', provider: 'north openai', context: null },
        ],
      },
      createdAt: now,
    }).run()
    db.insert(querySnapshots).values([
      {
        id: crypto.randomUUID(), runId, queryId: null, provider: 'openai',
        citationState: 'cited', citedDomains: [], competitorOverlap: [],
        measurementExecutionId: 'group north', createdAt: now,
      },
      {
        id: crypto.randomUUID(), runId, queryId: null, provider: 'north openai',
        citationState: 'not-cited', citedDomains: [], competitorOverlap: [],
        measurementExecutionId: 'group', createdAt: now,
      },
    ]).run()

    expect(measurementRunCompleteness(db, runId)).toEqual({
      planned: true, executed: 2, expected: 2, complete: true,
    })
  })

  it.each([null, '', '   '])('fails closed when an otherwise complete run has an unbound snapshot (%j)', (executionId) => {
    const runId = `r-unbound-${executionId === null ? 'null' : executionId.length}`
    db.insert(runs).values({
      id: runId,
      projectId,
      status: 'completed',
      measurementPlanVersionId: null,
      measurementManifest: {
        schemaVersion: 1,
        expectedSlots: [
          { executionId: 'e1', queryText: 'widget pricing', provider: 'openai', context: null },
          { executionId: 'e2', queryText: 'widget pricing', provider: 'gemini', context: null },
        ],
      },
      createdAt: now,
    }).run()
    db.insert(querySnapshots).values([
      {
        id: crypto.randomUUID(), runId, queryId: null, provider: 'openai',
        citationState: 'cited', citedDomains: [], competitorOverlap: [],
        measurementExecutionId: 'e1', createdAt: now,
      },
      {
        id: crypto.randomUUID(), runId, queryId: null, provider: 'gemini',
        citationState: 'not-cited', citedDomains: [], competitorOverlap: [],
        measurementExecutionId: 'e2', createdAt: now,
      },
      {
        id: crypto.randomUUID(), runId, queryId: null, provider: 'openai',
        citationState: 'cited', citedDomains: [], competitorOverlap: [],
        measurementExecutionId: executionId, createdAt: now,
      },
    ]).run()

    expect(measurementRunCompleteness(db, runId)).toEqual({
      planned: true, executed: 2, expected: 2, complete: false,
    })
  })

  it('skips unreadable manifests and extra answers while keeping planless and normalized matches in the batch', () => {
    const runId = 'r-planless'
    const plan = measurementPlanV2Fixture()
    const versionId = publishPlanV2(db, projectId, plan, now)
    seedPlanV2Sweep(db, {
      projectId, runId: 'pinned', versionId, plan, createdAt: now, answer: () => ({ answerText: 'Harbor Homes' }),
    })
    const pinned = () => db.select().from(runs).where(eq(runs.id, 'pinned')).get()!
    expect(evaluateRunFill(db, pinned()).kind).toBe('already-complete')
    // Losing the frozen manifest cannot turn an Advanced run into a Simple one.
    db.update(runs).set({ measurementManifest: null }).where(eq(runs.id, 'pinned')).run()
    expect.soft(evaluateRunFill(db, pinned())).toMatchObject({
      kind: 'refused', code: 'manifest_unreadable', slots: { planned: true, readable: false },
    })
    const sweep = { projectId, status: 'completed', createdAt: now }
    const planned = { ...sweep, measurementManifest: {
      schemaVersion: 1,
      expectedSlots: [{ executionId: 'e1', queryText: 'widget pricing', provider: 'gemini', context: null }],
    } }
    db.insert(runs).values([
      { ...sweep, id: runId },
      { ...sweep, id: 'json-null', measurementManifest: sql`'null'` },
      { ...sweep, id: 'truncated', measurementManifest: sql`'{"schemaVersion":'` },
      { ...planned, id: 'normalized' },
      { ...planned, id: 'duplicate' },
      { ...planned, id: 'unexpected' },
    ]).run()
    // SQLite's slot index is case-sensitive. One mixed-case answer is valid.
    const answer = {
      measurementExecutionId: 'e1', provider: 'GEMINI', citationState: 'not-cited' as const,
      citedDomains: [], competitorOverlap: [], createdAt: now,
    }
    db.insert(querySnapshots).values([
      { ...answer, id: 'a', runId: 'normalized' },
      { ...answer, id: 'b', runId: 'duplicate' },
      { ...answer, id: 'c', runId: 'duplicate', provider: 'gemini', citationState: 'cited' },
      { ...answer, id: 'd', runId: 'unexpected' },
      { ...answer, id: 'e', runId: 'unexpected', provider: 'openai', citationState: 'cited' },
    ]).run()

    expect(measurementRunCompleteness(db, runId)).toEqual({
      planned: false, executed: 0, expected: 0, complete: true,
    })
    expect.soft(measurementRunCompleteness(db, 'json-null')).toEqual({
      planned: true, executed: 0, expected: 0, complete: false,
    })
    expect.soft(measurementRunCompleteness(db, 'duplicate')).toEqual({
      planned: true, executed: 1, expected: 1, complete: false,
    })
    expect(incompleteMeasurementRuns(db, [runId, 'pinned', 'json-null', 'truncated', 'normalized', 'duplicate', 'unexpected']))
      .toEqual(new Set(['pinned', 'json-null', 'truncated', 'duplicate', 'unexpected']))
  })
})
