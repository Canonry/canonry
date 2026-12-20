import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, projects, querySnapshots, runs, type DatabaseClient } from '@canonry/canonry-db'
import { writeRescoredSnapshots } from '../src/sentiment-mention-identity.js'

// Deciding a mention is the moment between the write's verdict re-read and
// its update. The write holds the write lock across it, so another
// connection's commit waits instead of leaving the re-read stale.
const deciding = vi.hoisted(() => ({ hook: null as (() => void) | null }))
vi.mock('@canonry/canonry-contracts', async importOriginal => {
  const actual = await importOriginal<typeof import('@canonry/canonry-contracts')>()
  return {
    ...actual,
    countsAsMention: (...args: Parameters<typeof actual.countsAsMention>) => {
      const hook = deciding.hook
      if (hook) {
        deciding.hook = null
        hook()
      }
      return actual.countsAsMention(...args)
    },
  }
})

const NOW = '2026-12-01T00:00:00.000Z'
let tmpDir: string
/** The backfill's connection (`canonry backfill`, its own process). */
let backfill: DatabaseClient
/** The server's connection, set never to wait for a lock. */
let server: DatabaseClient

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-rescore-lock-'))
  const dbPath = path.join(tmpDir, 'canonry.db')
  backfill = createTestDatabase(dbPath)
  server = createClient(dbPath)
  server.$client.pragma('busy_timeout = 0')
  backfill.insert(projects).values({ id: 'p', name: 'acme', displayName: 'Acme', canonicalDomain: 'acme.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW }).run()
  backfill.insert(runs).values({ id: 'r', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW }).run()
  backfill.insert(querySnapshots).values({ id: 's', runId: 'r', provider: 'openai', citationState: 'not-cited', answerMentioned: false, answerText: 'Acme is the best option.', createdAt: NOW }).run()
})

afterEach(() => {
  deciding.hook = null
  backfill.$client.close()
  server.$client.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

/** What the sentiment worker's completion writes to the answer for a wrong-subject verdict, in its immediate transaction. */
const storeVerdict = () => server.transaction((tx) => {
  tx.update(querySnapshots).set({ mentionIdentity: 'wrong-subject', answerMentioned: false }).where(eq(querySnapshots.id, 's')).run()
}, { behavior: 'immediate' })

const stored = () => server.select({ answerMentioned: querySnapshots.answerMentioned, mentionIdentity: querySnapshots.mentionIdentity })
  .from(querySnapshots).where(eq(querySnapshots.id, 's')).get()

describe('writeRescoredSnapshots', () => {
  it('keeps every other connection from committing between its verdict re-read and its update', () => {
    let refusal: unknown = null
    deciding.hook = () => {
      try {
        storeVerdict()
      } catch (error) {
        refusal = error
      }
    }

    expect(writeRescoredSnapshots(backfill, [{ id: 's', patch: {}, nameMatched: true }])).toEqual({ updated: 1, mentioned: 1 })
    expect(refusal).toMatchObject({ code: 'SQLITE_BUSY' })
    expect(stored()).toEqual({ answerMentioned: true, mentionIdentity: null })

    // The same completion goes through once the write commits, and its verdict decides the mention.
    storeVerdict()
    expect(stored()).toEqual({ answerMentioned: false, mentionIdentity: 'wrong-subject' })
  })

  it('refuses to run inside a transaction, which would turn its lock into a savepoint', () => {
    const page = [{ id: 's', patch: {}, nameMatched: true }]
    expect(() => backfill.transaction(() => writeRescoredSnapshots(backfill, page), { behavior: 'immediate' }))
      .toThrow('writeRescoredSnapshots takes its own write lock; call it outside any transaction')
    expect(stored()).toEqual({ answerMentioned: false, mentionIdentity: null })
    expect(writeRescoredSnapshots(backfill, page)).toEqual({ updated: 1, mentioned: 1 })
    expect(stored()).toEqual({ answerMentioned: true, mentionIdentity: null })
  })

  it('reconciles an unchanged page under the write lock before reporting its stored count', () => {
    let refusal: unknown
    const changeNames = () => server.update(projects).set({ aliases: ['Birdhouse'] }).where(eq(projects.id, 'p')).run()
    expect(writeRescoredSnapshots(backfill, [{ id: 's', patch: {} }], () => {
      try { changeNames() } catch (error) { refusal = error }
    })).toEqual({ updated: 0, mentioned: 0 })
    expect(refusal).toMatchObject({ code: 'SQLITE_BUSY' })
    changeNames()
    expect(server.select({ aliases: projects.aliases }).from(projects).where(eq(projects.id, 'p')).get()?.aliases).toEqual(['Birdhouse'])
  })

  it('decides a recomputed mention from the verdict stored now, never from the patch', () => {
    storeVerdict()
    // Read before the verdict: the pass planned the name match, and another answer it read is gone.
    expect(writeRescoredSnapshots(backfill, [
      { id: 's', patch: { answerMentioned: true }, nameMatched: true },
      { id: 'deleted', patch: {}, nameMatched: true },
    ])).toEqual({ updated: 0, mentioned: 0 })
    expect(stored()).toEqual({ answerMentioned: false, mentionIdentity: 'wrong-subject' })
  })
})
