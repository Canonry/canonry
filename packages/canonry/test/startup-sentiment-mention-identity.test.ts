import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SentimentOutcome } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, dataRepairCompletions, projects, querySnapshots, runs, type DatabaseClient } from '@canonry/canonry-db'
import { repairSentimentMentionIdentityOnStartup } from '../src/startup-sentiment-mention-identity.js'
import { storeAdvancedRun } from './helpers/advanced-plan.js'
import { claimSentimentAssessment } from './helpers/sentiment-assessment.js'

// The repair scores each answer of a chunk after reading the chunk and before
// writing it. `whileScoring` acts at that moment, as another process can.
const whileScoring = vi.hoisted(() => ({ answerText: null as string | null, act: null as (() => void) | null }))
vi.mock('@canonry/canonry-contracts', async importOriginal => {
  const actual = await importOriginal<typeof import('@canonry/canonry-contracts')>()
  return {
    ...actual,
    determineAnswerMentioned: (...args: Parameters<typeof actual.determineAnswerMentioned>) => {
      const act = whileScoring.act
      if (act && args[0] === whileScoring.answerText) {
        whileScoring.act = null
        act()
      }
      return actual.determineAnswerMentioned(...args)
    },
  }
})

const NOW = '2026-12-01T00:00:00.000Z'
// Both name the brand, "Canonry"; the first means the word it shares.
const NAMESAKE = 'A canonry is the office of a canon in a cathedral chapter.'
const BRAND = 'Canonry tracks how answer engines mention a brand.'
const PROPERTY = 'Canonry lists Harbor Homes among the builders it tracks.'

let tmpDir: string
let dbPath: string
/** The server's connection: the repair runs on it at startup. */
let db: DatabaseClient
/** `canonry backfill`'s connection, in another process. */
let backfill: DatabaseClient | undefined

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-startup-repair-'))
  dbPath = path.join(tmpDir, 'canonry.db')
  db = createTestDatabase(dbPath)
  db.insert(projects).values({ id: 'p', name: 'canonry', displayName: 'Canonry', canonicalDomain: 'canonry.ai', ownedDomains: [], country: 'US', language: 'en', providers: ['openai'], createdAt: NOW, updatedAt: NOW }).run()
  db.insert(runs).values({ id: 'r', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW }).run()
  // Completed at version 1, before the backfill race was repaired.
  db.insert(dataRepairCompletions).values({ name: 'sentiment-mention-identity', version: 1, completedAt: NOW }).run()
})

afterEach(() => {
  whileScoring.answerText = null
  whileScoring.act = null
  backfill?.$client.close()
  backfill = undefined
  db.$client.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

/** An answer as its run stored it (each text here names "Canonry"), with a completed `outcome` on `subjectKey`. */
function storeJudgedAnswer(runId: string, id: string, answerText: string, outcome: SentimentOutcome, subjectKey = 'p') {
  storeAnswer(runId, id, answerText)
  claimSentimentAssessment(db, { projectId: 'p', runId, snapshotId: id, answerText, subjectKey, now: NOW })(outcome)
}

function storeAnswer(runId: string, id: string, answerText: string, answerMentioned = true) {
  db.insert(querySnapshots).values({
    id, runId, provider: 'openai', model: 'gpt-5.4', citationState: 'not-cited', answerMentioned, answerText,
    citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: NOW,
  }).run()
}

/** What an older `canonry backfill` racing the worker left: the name match written back over a wrong-subject verdict. */
function leaveMentioned(id: string) {
  db.update(querySnapshots).set({ answerMentioned: true }).where(eq(querySnapshots.id, id)).run()
}

const stored = (id: string) => db.select({
  answerMentioned: querySnapshots.answerMentioned,
  mentionIdentity: querySnapshots.mentionIdentity,
  wrongSubjectTargetKeys: querySnapshots.wrongSubjectTargetKeys,
}).from(querySnapshots).where(eq(querySnapshots.id, id)).get()

const repairVersion = () => db.select({ version: dataRepairCompletions.version }).from(dataRepairCompletions)
  .where(eq(dataRepairCompletions.name, 'sentiment-mention-identity')).get()?.version

describe('the startup sentiment mention identity repair', () => {
  it('takes the write lock before it reads a chunk, so a backfill writing from another process waits for it', () => {
    storeJudgedAnswer('r', 'namesake', NAMESAKE, 'wrong-subject')
    leaveMentioned('namesake')
    storeAnswer('r', 'brand', BRAND, false)
    // The backfill rescores a sibling while the repair scores the namesake. With
    // no busy wait, its write fails at once instead of after the server's 5 s.
    backfill = createClient(dbPath)
    backfill.$client.pragma('busy_timeout = 0')
    const backfillWrite = () => backfill!.update(querySnapshots).set({ answerMentioned: true }).where(eq(querySnapshots.id, 'brand')).run()
    let refused: unknown
    whileScoring.answerText = NAMESAKE
    whileScoring.act = () => {
      try { backfillWrite() } catch (error) { refused = error }
    }

    expect(repairSentimentMentionIdentityOnStartup(db)).toEqual({ examined: 1, updated: 1 })
    expect(whileScoring.act).toBeNull()
    expect(refused).toMatchObject({ code: 'SQLITE_BUSY' })
    expect(stored('namesake')).toEqual({ answerMentioned: false, mentionIdentity: 'wrong-subject', wrongSubjectTargetKeys: null })
    expect(repairVersion()).toBe(2)
    // The same write lands once the repair has committed.
    expect(backfillWrite().changes).toBe(1)
    expect(stored('brand')).toEqual({ answerMentioned: true, mentionIdentity: null, wrongSubjectTargetKeys: null })
  })

  it('commits each chunk on its own and records the version only once a pass completes', () => {
    // 501 judged answers, read in two chunks of 500. The first and the last
    // were left mentioned beside wrong-subject verdicts.
    const wrongSubject = new Set(['answer-000', 'answer-500'])
    const textOf = (id: string) => `${wrongSubject.has(id) ? NAMESAKE : BRAND} (${id})`
    // One transaction, so storing 501 assessments stays quick.
    db.transaction(() => {
      for (let i = 0; i <= 500; i++) {
        const id = `answer-${String(i).padStart(3, '0')}`
        storeJudgedAnswer('r', id, textOf(id), wrongSubject.has(id) ? 'wrong-subject' : 'favorable')
      }
    })
    for (const id of wrongSubject) leaveMentioned(id)
    // Controls the repair keeps: a Simple answer judged favorable stays
    // mentioned; an Advanced answer keeps its brand mention and the Property
    // its verdict judged.
    storeAdvancedRun(db, { id: 'advanced', projectId: 'p', now: NOW })
    storeJudgedAnswer('advanced', 'portfolio', PROPERTY, 'wrong-subject', 'harbor')

    // The pass fails in its second chunk, as a crash would.
    whileScoring.answerText = textOf('answer-500')
    whileScoring.act = () => { throw new Error('repair crashed mid-pass') }
    expect(() => repairSentimentMentionIdentityOnStartup(db)).toThrow('repair crashed mid-pass')
    expect(stored('answer-000')).toEqual({ answerMentioned: false, mentionIdentity: 'wrong-subject', wrongSubjectTargetKeys: null })
    expect(stored('answer-500')).toEqual({ answerMentioned: true, mentionIdentity: 'wrong-subject', wrongSubjectTargetKeys: null })
    expect(repairVersion()).toBe(1)

    // The next start repeats the pass, and completes it.
    expect(repairSentimentMentionIdentityOnStartup(db)).toEqual({ examined: 502, updated: 1 })
    expect(stored('answer-500')).toEqual({ answerMentioned: false, mentionIdentity: 'wrong-subject', wrongSubjectTargetKeys: null })
    expect(stored('answer-001')).toEqual({ answerMentioned: true, mentionIdentity: null, wrongSubjectTargetKeys: null })
    expect(stored('portfolio')).toEqual({ answerMentioned: true, mentionIdentity: null, wrongSubjectTargetKeys: ['harbor'] })
    expect(repairVersion()).toBe(2)
    expect(repairSentimentMentionIdentityOnStartup(db)).toBeNull()
  })
})
