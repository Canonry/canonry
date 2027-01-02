import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createClient, projects, querySnapshots, runs } from '@canonry/canonry-db'
import { createTestDatabase } from '../../db/test/fixture.js'
import { readRunSnapshotEvidenceFingerprint, snapshotEvidenceFingerprint } from '../src/snapshot-evidence-fingerprint.js'

type SnapshotRow = typeof querySnapshots.$inferSelect

function row(overrides: Partial<SnapshotRow> = {}): SnapshotRow {
  return {
    id: 'snap-1',
    runId: 'run-1',
    queryId: 'q-1',
    queryText: 'best widgets',
    provider: 'claude',
    model: 'claude-sonnet-4-6',
    servedModel: null,
    citationState: 'cited',
    answerMentioned: true,
    mentionIdentity: null,
    wrongSubjectTargetKeys: null,
    answerText: 'Acme is a good pick.',
    citedDomains: ['acme.com'],
    citedUrls: null,
    captureStatus: null,
    sourceCount: null,
    resolvedCount: null,
    captureVersion: null,
    retrievalStatus: null,
    retrievalContract: null,
    competitorOverlap: [],
    recommendedCompetitors: [],
    location: null,
    measurementExecutionId: 'exec-1',
    requestedContext: null,
    supportedContext: null,
    screenshotPath: null,
    rawResponse: null,
    dispatchMode: null,
    providerBatchId: null,
    stopReason: null,
    usage: null,
    createdAt: '2026-09-24T00:00:00.000Z',
    ...overrides,
  }
}

describe('snapshotEvidenceFingerprint', () => {
  it('ignores how an answer was dispatched and what it cost', () => {
    const before = snapshotEvidenceFingerprint([row()])
    expect(snapshotEvidenceFingerprint([row({
      dispatchMode: 'batch',
      providerBatchId: 'batch-1',
      stopReason: 'end_turn',
      usage: {
        inputTokens: 1, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 1, searchCount: 1,
        pricingTier: 'batch', estimatedCostMicros: 10, priceSource: 'default',
      },
    })])).toBe(before)
  })

  it('counts a sentiment identity verdict only once one is stored', () => {
    // A row read before the verdict columns existed carries neither key.
    const { mentionIdentity: _identity, wrongSubjectTargetKeys: _targets, ...preUpgrade } = row()
    const before = snapshotEvidenceFingerprint([preUpgrade as SnapshotRow])
    expect(snapshotEvidenceFingerprint([row({ mentionIdentity: null, wrongSubjectTargetKeys: null })])).toBe(before)
    expect(snapshotEvidenceFingerprint([row({ mentionIdentity: 'wrong-subject' })])).not.toBe(before)
    expect(snapshotEvidenceFingerprint([row({ wrongSubjectTargetKeys: ['harbor'] })])).not.toBe(before)
  })

  it('changes when what the answer said changes, and ignores row order', () => {
    const second = row({ id: 'snap-2', provider: 'openai' })
    expect(snapshotEvidenceFingerprint([row({ answerText: 'Acme is not recommended.' })])).not.toBe(snapshotEvidenceFingerprint([row()]))
    expect(snapshotEvidenceFingerprint([second, row()])).toBe(snapshotEvidenceFingerprint([row(), second]))
  })

  it('reuses the cached run fingerprint while unchanged and invalidates on same-connection and cross-connection writes', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-fp-cache-'))
    const dbPath = path.join(tmpDir, 'test.db')
    const db = createTestDatabase(dbPath)
    const writer = createClient(dbPath)
    try {
      const now = '2026-09-24T00:00:00.000Z'
      db.insert(projects).values({
        id: 'p1', name: 'acme', displayName: 'Acme', canonicalDomain: 'acme.com',
        country: 'US', language: 'en', providers: [], createdAt: now, updatedAt: now,
      }).run()
      db.insert(runs).values({ id: 'run-1', projectId: 'p1', status: 'completed', createdAt: now, finishedAt: now }).run()
      db.insert(querySnapshots).values({
        id: 'snap-1', runId: 'run-1', queryId: null, queryText: 'best widgets', provider: 'claude',
        citationState: 'cited', answerMentioned: true, answerText: 'Acme is recommended.',
        citedDomains: ['acme.com'], competitorOverlap: [], recommendedCompetitors: [], createdAt: now,
      }).run()

      const first = readRunSnapshotEvidenceFingerprint(db, 'run-1')
      expect(first.snapshots).toHaveLength(1)
      expect(first.evidenceFingerprint).toBe(snapshotEvidenceFingerprint(first.snapshots!))

      // Unchanged DB returns the cached fingerprint without re-reading snapshots.
      const second = readRunSnapshotEvidenceFingerprint(db, 'run-1')
      expect(second.snapshots).toBeNull()
      expect(second.evidenceFingerprint).toBe(first.evidenceFingerprint)

      // Same-connection write advances total_changes() and invalidates immediately.
      db.update(querySnapshots).set({ mentionIdentity: 'wrong-subject' }).where(eq(querySnapshots.id, 'snap-1')).run()
      const afterSameConn = readRunSnapshotEvidenceFingerprint(db, 'run-1')
      expect(afterSameConn.snapshots).toHaveLength(1)
      expect(afterSameConn.evidenceFingerprint).not.toBe(first.evidenceFingerprint)
      expect(afterSameConn.evidenceFingerprint).toBe(snapshotEvidenceFingerprint(afterSameConn.snapshots!))

      // Cross-connection WAL commit advances PRAGMA data_version and invalidates immediately.
      writer.update(querySnapshots).set({ answerText: 'Acme is no longer mentioned.' }).where(eq(querySnapshots.id, 'snap-1')).run()
      const afterOtherConn = readRunSnapshotEvidenceFingerprint(db, 'run-1')
      expect(afterOtherConn.snapshots).toHaveLength(1)
      expect(afterOtherConn.evidenceFingerprint).not.toBe(afterSameConn.evidenceFingerprint)
      expect(afterOtherConn.evidenceFingerprint).toBe(snapshotEvidenceFingerprint(afterOtherConn.snapshots!))
    } finally {
      db.$client.close()
      writer.$client.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
