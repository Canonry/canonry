import { describe, it, expect } from 'vitest'
import { sql } from 'drizzle-orm'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, runs, querySnapshots } from '@canonry/canonry-db'
import { incompleteMeasurementRuns, measurementRunCompleteness } from '../src/measurement-run-completeness.js'

function harness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-completeness-test-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const projectId = crypto.randomUUID()
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: projectId, name: 'completeness-site', displayName: 'Completeness', canonicalDomain: 'example.com',
    ownedDomains: '[]', country: 'US', language: 'en', tags: '[]', labels: '{}',
    providers: '["gemini","openai"]', locations: '[]', defaultLocation: null,
    configSource: 'api', configRevision: 1, createdAt: now, updatedAt: now,
  } as never).run()
  return { db, projectId, now }
}

describe('measurementRunCompleteness', () => {
  it('does not let a stray row inflate the count past a slot nobody answered', () => {
    // Two rows exist and two slots are expected, but only one row is
    // attributable to an expected slot (e1/openai). The second carries no
    // execution id — it is not evidence that e2/gemini ran. A raw row count
    // of 2 against an expected count of 2 would say "complete"; the manifest
    // was not.
    const { db, projectId, now } = harness()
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
    const { db, projectId, now } = harness()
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
    const { db, projectId, now } = harness()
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

  it('distinguishes an absent manifest from unreadable JSON in the same batch', () => {
    const { db, projectId, now } = harness()
    const runId = 'r-planless'
    const sweep = { projectId, status: 'completed', createdAt: now }
    db.insert(runs).values([
      { ...sweep, id: runId },
      { ...sweep, id: 'json-null', measurementManifest: sql`'null'` },
      { ...sweep, id: 'truncated', measurementManifest: sql`'{"schemaVersion":'` },
    ]).run()

    expect(measurementRunCompleteness(db, runId)).toEqual({
      planned: false, executed: 0, expected: 0, complete: true,
    })
    expect.soft(measurementRunCompleteness(db, 'json-null')).toEqual({
      planned: true, executed: 0, expected: 0, complete: false,
    })
    expect(incompleteMeasurementRuns(db, [runId, 'json-null', 'truncated'])).toEqual(new Set(['json-null', 'truncated']))
  })
})
