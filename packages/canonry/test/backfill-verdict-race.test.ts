import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { count, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { determineAnswerMentioned, effectiveBrandNames, effectiveDomains, RetrievalContracts } from '@canonry/canonry-contracts'
import { createClient, migrate, projects, querySnapshots, runs, type DatabaseClient } from '@canonry/canonry-db'
import { backfillProjectAnswerMentions } from '@canonry/canonry-api-routes'
import { backfillAnswerMentionsCommand, backfillAnswerVisibilityCommand } from '../src/commands/backfill.js'
import { storeAdvancedRun } from './helpers/advanced-plan.js'
import { claimSentimentAssessment } from './helpers/sentiment-assessment.js'

// The server is another process with its own connection. Its sentiment
// worker, or its rescore after a names change, can write while a backfill
// scores a page: after the page was read, before it is written. Scoring the
// answer is that moment, and where the server reads what the backfill has
// committed so far.
const midPage = vi.hoisted(() => ({
  answerText: null as string | null,
  serverWrite: null as (() => void) | null,
  onScore: null as ((answerText: string, brandNames: readonly string[]) => void) | null,
}))
vi.mock('@canonry/canonry-contracts', async importOriginal => {
  const actual = await importOriginal<typeof import('@canonry/canonry-contracts')>()
  return {
    ...actual,
    determineAnswerMentioned: (...args: Parameters<typeof actual.determineAnswerMentioned>) => {
      midPage.onScore?.(args[0] ?? '', args[1])
      const serverWrite = midPage.serverWrite
      if (serverWrite && args[0] === midPage.answerText) {
        midPage.serverWrite = null
        serverWrite()
      }
      return actual.determineAnswerMentioned(...args)
    },
  }
})

// SQLite waits out another connection's write lock for `busy_timeout`
// (5 s) before it gives up. A test sets how long connections opened from
// then on wait, so a lock the server keeps fails the backfill's write at once.
const lockWait = vi.hoisted(() => ({ busyTimeoutMs: null as number | null }))
vi.mock('@canonry/canonry-db', async importOriginal => {
  const actual = await importOriginal<typeof import('@canonry/canonry-db')>()
  return {
    ...actual,
    createClient: (...args: Parameters<typeof actual.createClient>) => {
      const client = actual.createClient(...args)
      if (lockWait.busyTimeoutMs !== null) client.$client.pragma(`busy_timeout = ${lockWait.busyTimeoutMs}`)
      return client
    },
  }
})

// A test makes the backfill's next chunk writes fail with these SQLite codes,
// before the real write runs.
const writeFault = vi.hoisted(() => ({ codes: [] as string[], afterCommit: null as (() => void) | null }))
vi.mock('@canonry/canonry-api-routes', async importOriginal => {
  const actual = await importOriginal<typeof import('@canonry/canonry-api-routes')>()
  return {
    ...actual,
    writeRescoredSnapshots: (...args: Parameters<typeof actual.writeRescoredSnapshots>) => {
      const code = writeFault.codes.shift()
      if (code !== undefined) throw Object.assign(new Error('database is locked'), { code })
      const result = actual.writeRescoredSnapshots(...args)
      const afterCommit = writeFault.afterCommit
      writeFault.afterCommit = null
      afterCommit?.()
      return result
    },
  }
})

const NOW = '2026-12-01T00:00:00.000Z'
// Both name the brand, "Canonry"; the first means the word it shares.
const NAMESAKE = 'A canonry is the office of a canon in a cathedral chapter.'
const BRAND = 'Canonry tracks how answer engines mention a brand.'
const PROPERTY = 'Canonry lists Harbor Homes among the builders it tracks.'
// Names the brand only through its alias.
const ALIAS = 'Birdhouse ranks the answer engines that cite a site.'

const commands = [
  ['answer-visibility', backfillAnswerVisibilityCommand],
  ['answer-mentions', backfillAnswerMentionsCommand],
] as const

let tmpDir: string
let originalConfigDir: string | undefined
/** The server's connection; each backfill command opens its own. */
let db: DatabaseClient

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-backfill-verdict-'))
  const configDir = path.join(tmpDir, 'config')
  fs.mkdirSync(configDir)
  const dbPath = path.join(tmpDir, 'canonry.db')
  db = createClient(dbPath)
  migrate(db)
  originalConfigDir = process.env.CANONRY_CONFIG_DIR
  process.env.CANONRY_CONFIG_DIR = configDir
  fs.writeFileSync(path.join(configDir, 'config.yaml'), JSON.stringify({ apiUrl: 'http://localhost:4100', database: dbPath, apiKey: 'cnry_test_key', providers: {} }), 'utf-8')
  db.insert(projects).values({ id: 'p', name: 'canonry', displayName: 'Canonry', canonicalDomain: 'canonry.ai', ownedDomains: [], country: 'US', language: 'en', providers: ['openai'], createdAt: NOW, updatedAt: NOW }).run()
})

afterEach(() => {
  lockWait.busyTimeoutMs = null
  writeFault.codes = []
  writeFault.afterCommit = null
  midPage.answerText = null
  midPage.serverWrite = null
  midPage.onScore = null
  vi.restoreAllMocks()
  db.$client.close()
  if (originalConfigDir === undefined) delete process.env.CANONRY_CONFIG_DIR
  else process.env.CANONRY_CONFIG_DIR = originalConfigDir
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

/** Stored answers, scored not mentioned by an older matcher unless given, so the backfill's recompute turns them on. */
function storeAnswers(runId: string, answers: ReadonlyArray<{ id: string; answerText: string; answerMentioned?: boolean; executionId?: string }>) {
  db.insert(querySnapshots).values(answers.map(answer => ({
    id: answer.id, runId, measurementExecutionId: answer.executionId ?? null, provider: 'openai', model: 'gpt-5.4',
    citationState: 'not-cited', answerMentioned: answer.answerMentioned ?? false, answerText: answer.answerText,
    citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: NOW,
  }))).run()
}

/** The worker completes this answer's claimed assessment `wrong-subject` when the backfill scores it: after its page was read. */
function storeVerdictMidPage(runId: string, snapshotId: string, answerText: string, subjectKey: string) {
  const complete = claimSentimentAssessment(db, { projectId: 'p', runId, snapshotId, answerText, subjectKey, now: NOW })
  midPage.answerText = answerText
  midPage.serverWrite = () => complete('wrong-subject')
}

async function backfill(command: (typeof commands)[number][1], opts: { dryRun?: boolean } = {}): Promise<Record<string, unknown>> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await command({ project: 'canonry', format: 'json', ...opts })
  const output = JSON.parse(String(log.mock.calls.at(-1)?.[0])) as Record<string, unknown>
  log.mockRestore()
  return output
}

const committedMentions = () => db.select({ count: count() }).from(querySnapshots).where(eq(querySnapshots.answerMentioned, true)).get()?.count ?? 0

const stored = (id: string) => db.select({
  answerMentioned: querySnapshots.answerMentioned,
  mentionIdentity: querySnapshots.mentionIdentity,
  wrongSubjectTargetKeys: querySnapshots.wrongSubjectTargetKeys,
}).from(querySnapshots).where(eq(querySnapshots.id, id)).get()

describe('canonry backfill applies the sentiment verdict stored when it writes', () => {
  it.each(commands)('%s previews without writing, then keeps a wrong-subject verdict stored while it scores the page', async (_name, command) => {
    // The namesake's lowercase word matches the brand, or there is no race to lose.
    expect(determineAnswerMentioned(NAMESAKE, effectiveBrandNames({ displayName: 'Canonry', aliases: [] }), effectiveDomains({ canonicalDomain: 'canonry.ai', ownedDomains: [] }))).toBe(true)
    db.insert(runs).values({ id: 'r', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW }).run()
    storeAnswers('r', [{ id: 'namesake', answerText: NAMESAKE }, { id: 'brand', answerText: BRAND }])

    expect(await backfill(command, { dryRun: true })).toMatchObject({ examined: 2, updated: 0, wouldUpdate: 2, mentioned: 2 })
    expect(stored('namesake')).toEqual({ answerMentioned: false, mentionIdentity: null, wrongSubjectTargetKeys: null })

    storeVerdictMidPage('r', 'namesake', NAMESAKE, 'p')
    const output = await backfill(command)
    expect(midPage.serverWrite).toBeNull()
    expect(stored('namesake')).toEqual({ answerMentioned: false, mentionIdentity: 'wrong-subject', wrongSubjectTargetKeys: null })
    // The sibling with no verdict gets its recomputed mention.
    expect(stored('brand')).toEqual({ answerMentioned: true, mentionIdentity: null, wrongSubjectTargetKeys: null })
    expect(output).toMatchObject({ examined: 2, updated: 1, mentioned: 1 })

    // The next pass reads the verdict with the page and agrees with what is stored.
    expect(await backfill(command)).toMatchObject({ examined: 2, updated: 0, mentioned: 1 })
    expect(stored('namesake')).toEqual({ answerMentioned: false, mentionIdentity: 'wrong-subject', wrongSubjectTargetKeys: null })
  })

  it.each(commands)('%s counts what is stored once a page it had nothing to write is done', async (_name, command) => {
    db.insert(runs).values({ id: 'r', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW }).run()
    storeAnswers('r', [{ id: 'namesake', answerText: NAMESAKE, answerMentioned: true }, { id: 'brand', answerText: BRAND, answerMentioned: true }])
    storeVerdictMidPage('r', 'namesake', NAMESAKE, 'p')

    // Both mentions stand as read; the verdict stored meanwhile takes one away.
    const output = await backfill(command)
    expect(midPage.serverWrite).toBeNull()
    expect(stored('namesake')).toEqual({ answerMentioned: false, mentionIdentity: 'wrong-subject', wrongSubjectTargetKeys: null })
    expect(stored('brand')).toEqual({ answerMentioned: true, mentionIdentity: null, wrongSubjectTargetKeys: null })
    expect(output).toMatchObject({ examined: 2, updated: 0, mentioned: 1 })
  })

  it.each(commands)('%s leaves a mention it did not change as the server rescored it while it scores the page', async (_name, command) => {
    const names = (aliases: string[]) => effectiveBrandNames({ displayName: 'Canonry', aliases })
    const domains = effectiveDomains({ canonicalDomain: 'canonry.ai', ownedDomains: [] })
    expect([determineAnswerMentioned(ALIAS, names(['Birdhouse']), domains), determineAnswerMentioned(ALIAS, names([]), domains)]).toEqual([true, false])
    db.update(projects).set({ aliases: ['Birdhouse'] }).where(eq(projects.id, 'p')).run()
    db.insert(runs).values({ id: 'r', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW }).run()
    storeAnswers('r', [{ id: 'alias', answerText: ALIAS, answerMentioned: true }, { id: 'brand', answerText: BRAND }])
    // The backfill read the names with the alias. The operator removes it
    // meanwhile, and the server rescores the project with the names left.
    midPage.answerText = BRAND
    midPage.serverWrite = () => {
      db.update(projects).set({ aliases: [] }).where(eq(projects.id, 'p')).run()
      expect(backfillProjectAnswerMentions(db, 'p')).toMatchObject({ examined: 2, updated: 2, mentioned: 1 })
    }

    // The backfill changed only the brand's mention, which the server already wrote.
    const output = await backfill(command)
    expect(midPage.serverWrite).toBeNull()
    expect(stored('alias')).toEqual({ answerMentioned: false, mentionIdentity: null, wrongSubjectTargetKeys: null })
    expect(stored('brand')).toEqual({ answerMentioned: true, mentionIdentity: null, wrongSubjectTargetKeys: null })
    expect(output).toMatchObject({ examined: 2, updated: 0, mentioned: 1 })
  })

  it.each(commands)('%s writes the portfolio brand mention past a Property verdict stored while it scores the page', async (_name, command) => {
    storeAdvancedRun(db, { id: 'advanced', projectId: 'p', now: NOW })
    storeAnswers('advanced', [{ id: 'portfolio', answerText: PROPERTY, executionId: 'exec-builders' }])
    storeVerdictMidPage('advanced', 'portfolio', PROPERTY, 'harbor')

    // No Property verdict judges the brand: its recomputed mention is written,
    // and the verdict stays on the Property it judged.
    const output = await backfill(command)
    expect(midPage.serverWrite).toBeNull()
    expect(stored('portfolio')).toEqual({ answerMentioned: true, mentionIdentity: null, wrongSubjectTargetKeys: ['harbor'] })
    expect(output).toMatchObject({ examined: 1, updated: 1, mentioned: 1 })
  })
})

describe('canonry backfill answer-visibility beside a live server', () => {
  it('writes 500 answers per transaction and lets the server write between them', async () => {
    db.insert(runs).values({ id: 'r', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW }).run()
    // Zero-padded, so id order is answer order: the 501st answer starts a second chunk.
    const answers = Array.from({ length: 501 }, (_, i) => {
      const id = `answer-${String(i).padStart(3, '0')}`
      return { id, answerText: `${BRAND} ${id}` }
    })
    storeAnswers('r', answers)
    const committedWhenScored = new Map<string, number>()
    // The backfill's own scoring; the worker's completion scores the 501st again.
    midPage.onScore = answerText => {
      if (!committedWhenScored.has(answerText)) committedWhenScored.set(answerText, committedMentions())
    }
    // The worker judges the 501st answer wrong-subject while the backfill scores it.
    storeVerdictMidPage('r', 'answer-500', answers[500]!.answerText, 'p')

    const output = await backfill(backfillAnswerVisibilityCommand)
    // The 500th answer is scored before anything is written, the 501st once the first 500 are committed.
    expect([committedWhenScored.get(answers[499]!.answerText), committedWhenScored.get(answers[500]!.answerText)]).toEqual([0, 500])
    expect(midPage.serverWrite).toBeNull()
    expect(stored('answer-500')).toEqual({ answerMentioned: false, mentionIdentity: 'wrong-subject', wrongSubjectTargetKeys: null })
    expect(committedMentions()).toBe(500)
    expect(output).toMatchObject({ examined: 501, updated: 500, mentioned: 500 })
  })
})

describe('canonry backfill answer-visibility when the server changes the project names meanwhile', () => {
  const withoutAlias = effectiveBrandNames({ displayName: 'Canonry', aliases: [] })
  /** Names the brand only through its alias; stored not mentioned, so the backfill turns it on while the alias stands. */
  const aliasAnswer = (id: string, executionId?: string) => ({ id, answerText: `${ALIAS} ${id}`, executionId })
  const notMentioned = { answerMentioned: false, mentionIdentity: null, wrongSubjectTargetKeys: null }
  let serverRescoring = false

  beforeEach(() => {
    db.update(projects).set({ aliases: ['Birdhouse'] }).where(eq(projects.id, 'p')).run()
    db.insert(runs).values({ id: 'r', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW }).run()
    storeAdvancedRun(db, { id: 'advanced', projectId: 'p', now: NOW })
  })

  /** The operator edits the aliases, and the server rescores the project with the names that stand. */
  function setAliases(aliases: string[]) {
    serverRescoring = true
    try {
      db.update(projects).set({ aliases }).where(eq(projects.id, 'p')).run()
      backfillProjectAnswerMentions(db, 'p')
    } finally {
      serverRescoring = false
    }
  }

  it('reads the names again before each chunk, and rescores the chunks written before they changed', async () => {
    // 500 Simple answers fill the first chunk; the Advanced 501st is the second.
    storeAnswers('r', Array.from({ length: 500 }, (_, i) => aliasAnswer(`answer-${String(i).padStart(3, '0')}`)))
    storeAnswers('advanced', [aliasAnswer('answer-500', 'exec-builders')])
    let removed = false
    const lastScoredWith: Array<readonly string[]> = []
    midPage.onScore = (answerText, brandNames) => {
      if (serverRescoring) return
      // The alias goes while the backfill scores its first chunk.
      if (!removed) {
        removed = true
        setAliases([])
      }
      if (answerText === aliasAnswer('answer-500').answerText) lastScoredWith.push([...brandNames])
    }

    const output = await backfill(backfillAnswerVisibilityCommand)
    // The second chunk is scored only with the names stored when it is read.
    expect(lastScoredWith).toEqual([withoutAlias])
    expect(committedMentions()).toBe(0)
    expect(stored('answer-500')).toEqual(notMentioned)
    // The first pass's stale chunk rolled back; the server already rescored the answers.
    expect(output).toMatchObject({ examined: 501, updated: 0, mentioned: 0, restarts: 1 })
  })

  it.each([
    ['writes', false, RetrievalContracts['search-required-v1'], { examined: 2, updated: 1, mentioned: 0, retrievalRelabeled: 1, restarts: 1 }],
    ['previews', true, RetrievalContracts['native-auto-v1'], { examined: 2, updated: 0, wouldUpdate: 1, mentioned: 0, retrievalRelabeled: 1, restarts: 1 }],
  ] as const)('%s with the names that changed while it scored its last chunk, on Simple and Advanced runs', async (_name, dryRun, contract, counts) => {
    storeAnswers('r', [aliasAnswer('simple')])
    storeAnswers('advanced', [aliasAnswer('portfolio', 'exec-builders')])
    // Relabeled once: a run writes it in its first pass, which the second reads.
    db.update(querySnapshots).set({ retrievalContract: RetrievalContracts['native-auto-v1'] }).where(eq(querySnapshots.id, 'simple')).run()
    let removed = false
    midPage.onScore = () => {
      if (serverRescoring || removed) return
      removed = true
      setAliases([])
    }

    const output = await backfill(backfillAnswerVisibilityCommand, { dryRun })
    expect([stored('simple'), stored('portfolio')]).toEqual([notMentioned, notMentioned])
    expect(db.select({ contract: querySnapshots.retrievalContract }).from(querySnapshots).where(eq(querySnapshots.id, 'simple')).get()?.contract).toBe(contract)
    // A stale write rolls back, including its retrieval correction.
    expect(output).toMatchObject(counts)
  })

  it.each([true, false])('retries a prefix-only change during the last chunk on Simple and Advanced runs (dryRun=%s)', async dryRun => {
    const prefix = 'github.com/Canonry/canonry'
    const answerText = 'The repository documents how to run the project locally.'
    storeAnswers('r', [{ id: 'simple', answerText }])
    storeAnswers('advanced', [{ id: 'portfolio', executionId: 'exec-builders', answerText }])
    db.update(querySnapshots).set({ citedDomains: ['github.com'], citedUrls: ['https://' + prefix + '/tree/main'] }).run()
    midPage.answerText = answerText
    midPage.serverWrite = () => {
      db.update(projects).set({ ownedUrlPrefixes: [prefix] }).where(eq(projects.id, 'p')).run()
    }

    const output = await backfill(backfillAnswerVisibilityCommand, { dryRun })
    expect(output).toMatchObject({ examined: 2, mentioned: 0, restarts: 1, ...(dryRun ? { updated: 0, wouldUpdate: 2 } : { updated: 2 }) })
    const expected = dryRun
      ? { citationState: 'not-cited', rescoredOwnership: null }
      : { citationState: 'cited', rescoredOwnership: { domains: ['canonry.ai'], ownedUrlPrefixes: [prefix] } }
    expect(db.select({ citationState: querySnapshots.citationState, rescoredOwnership: querySnapshots.rescoredOwnership })
      .from(querySnapshots).all()).toEqual([expected, expected])
  })

  it('updates only this backfill’s citation credits when ownership switches between committed chunks', async () => {
    const first = 'github.com/Canonry/canonry'
    const second = 'github.com/Canonry/agent-readiness'
    const answerText = 'Both projects publish the source code for their search tools.'
    db.update(projects).set({ ownedUrlPrefixes: [first] }).run()
    storeAnswers('r', Array.from({ length: 500 }, (_, i) => ({ id: `answer-${i}`, answerText })))
    storeAnswers('advanced', [{ id: 'portfolio', executionId: 'exec-builders', answerText }])
    storeAnswers('r', [{ id: 'historical', answerText }])
    db.update(querySnapshots).set({ citedDomains: ['github.com'], citedUrls: [`https://${first}`, `https://${second}`] }).run()
    const original = { domains: ['canonry.ai'], ownedUrlPrefixes: [first] }
    db.update(querySnapshots).set({ citationState: 'cited', rescoredOwnership: original }).where(eq(querySnapshots.id, 'historical')).run()
    writeFault.afterCommit = () => {
      db.update(projects).set({ ownedUrlPrefixes: [second] }).run()
    }

    const output = await backfill(backfillAnswerVisibilityCommand)
    const credits = db.select({ citationState: querySnapshots.citationState, ownership: querySnapshots.rescoredOwnership, total: count() })
      .from(querySnapshots).groupBy(querySnapshots.citationState, querySnapshots.rescoredOwnership).orderBy(count()).all()
    expect(credits).toEqual([
      { citationState: 'cited', ownership: original, total: 1 },
      { citationState: 'cited', ownership: { domains: ['canonry.ai'], ownedUrlPrefixes: [second] }, total: 501 },
    ])
    expect(output).toMatchObject({ examined: 502, updated: 1001, mentioned: 0, restarts: 1 })
    expect(await backfill(backfillAnswerVisibilityCommand)).toMatchObject({ examined: 502, updated: 0, mentioned: 0 })
  })

  /** The server takes the alias away, then back, on each pass, for `changes` passes. */
  function flipAliasEachPass(changes: number) {
    let passes = 0
    midPage.onScore = (answerText) => {
      if (serverRescoring || answerText !== aliasAnswer('portfolio').answerText) return
      passes++
      if (passes <= changes) setAliases(passes % 2 === 1 ? [] : ['Birdhouse'])
    }
    return () => passes
  }
  const mentionedNow = { answerMentioned: true, mentionIdentity: null, wrongSubjectTargetKeys: null }

  it('starts over three times and finishes with the names stored once they settle', async () => {
    storeAnswers('r', [aliasAnswer('simple')])
    storeAnswers('advanced', [aliasAnswer('portfolio', 'exec-builders')])
    // The alias goes, comes back and goes again, then stays gone.
    const passes = flipAliasEachPass(3)

    const output = await backfill(backfillAnswerVisibilityCommand)
    expect(passes()).toBe(4)
    expect([stored('simple'), stored('portfolio')]).toEqual([notMentioned, notMentioned])
    // Every stale chunk rolled back instead of replacing the server's rescore.
    expect(output).toMatchObject({ examined: 2, updated: 0, mentioned: 0, restarts: 3 })
  })

  it('stops with PROJECT_NAMES_CHANGED when the names change after three restarts, and a run once they settle scores the answers with them', async () => {
    storeAnswers('r', [aliasAnswer('simple')])
    storeAnswers('advanced', [aliasAnswer('portfolio', 'exec-builders')])
    // The fourth pass scores without the alias, which comes back meanwhile.
    const passes = flipAliasEachPass(4)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(backfillAnswerVisibilityCommand({ project: 'canonry', format: 'json' })).rejects.toMatchObject({
      code: 'PROJECT_NAMES_CHANGED',
      exitCode: 2,
      message: 'The brand names, domains or competitors of project "canonry" changed 4 times while the backfill ran, so it may have written answers scored with names replaced since. Run the backfill again once they stop changing.',
      details: { project: 'canonry', restarts: 3 },
    })
    expect(log).not.toHaveBeenCalled()
    expect(passes()).toBe(4)
    // The stale fourth chunk rolled back; the server's newest rescore stands.
    expect([stored('simple'), stored('portfolio')]).toEqual([mentionedNow, mentionedNow])
    log.mockRestore()

    midPage.onScore = null
    expect(await backfill(backfillAnswerVisibilityCommand)).toMatchObject({ examined: 2, updated: 0, mentioned: 2 })
    expect([stored('simple'), stored('portfolio')]).toEqual([mentionedNow, mentionedNow])
  })

  it('finishes after three restarts when the next names change follows its final committed chunk', async () => {
    storeAnswers('r', [aliasAnswer('simple')])
    storeAnswers('advanced', [aliasAnswer('portfolio', 'exec-builders')])
    const passes = flipAliasEachPass(3)
    const score = midPage.onScore!
    midPage.onScore = (answerText, brandNames) => {
      score(answerText, brandNames)
      if (!serverRescoring && answerText === aliasAnswer('portfolio').answerText && passes() === 4) {
        // The server commits through its real second connection after the
        // backfill's transaction. That later change owns its own rescore.
        writeFault.afterCommit = () => setAliases(['Birdhouse'])
      }
    }
    expect(await backfill(backfillAnswerVisibilityCommand)).toMatchObject({ examined: 2, updated: 0, restarts: 3 })
    expect([stored('simple'), stored('portfolio')]).toEqual([mentionedNow, mentionedNow])
  })

  it('finishes a later project and reports the failed project when one project keeps changing its names', async () => {
    storeAnswers('r', [aliasAnswer('simple')])
    storeAnswers('advanced', [aliasAnswer('portfolio', 'exec-builders')])
    db.insert(projects).values({ id: 'other', name: 'other', displayName: 'Canonry', canonicalDomain: 'other.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW }).run()
    db.insert(runs).values({ id: 'other-run', projectId: 'other', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW }).run()
    storeAnswers('other-run', [{ id: 'other-answer', answerText: BRAND }])
    flipAliasEachPass(4)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await expect(backfillAnswerVisibilityCommand({ format: 'json' })).rejects.toMatchObject({
      code: 'BACKFILL_INCOMPLETE', exitCode: 2,
      details: { failedProjects: [{ project: 'canonry', code: 'PROJECT_NAMES_CHANGED', details: { project: 'canonry', restarts: 3 } }] },
    })
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toMatchObject({
      projects: 2, examined: 1, updated: 1, mentioned: 1, failedProjects: [{ project: 'canonry', code: 'PROJECT_NAMES_CHANGED' }],
    })
    expect(stored('other-answer')).toEqual(mentionedNow)
    midPage.onScore = null
    await backfillAnswerVisibilityCommand({ format: 'json' })
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toMatchObject({ projects: 2, examined: 3, updated: 0, mentioned: 3 })
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).not.toHaveProperty('failedProjects')
  })

  it('stops with PROJECT_NAMES_CHANGED when it sees the fourth change before a later chunk', async () => {
    // 500 Simple answers fill the first chunk; the Advanced 501st is the second.
    storeAnswers('r', Array.from({ length: 500 }, (_, i) => aliasAnswer(`answer-${String(i).padStart(3, '0')}`)))
    storeAnswers('advanced', [aliasAnswer('answer-500', 'exec-builders')])
    // Each pass, the alias flips while the first chunk is scored.
    let passes = 0
    midPage.onScore = (answerText) => {
      if (serverRescoring || answerText !== aliasAnswer('answer-000').answerText) return
      passes++
      setAliases(passes % 2 === 1 ? [] : ['Birdhouse'])
    }
    let secondChunk = 0
    const watch = midPage.onScore
    midPage.onScore = (answerText, brandNames) => {
      if (!serverRescoring && answerText === aliasAnswer('answer-500').answerText) secondChunk++
      watch(answerText, brandNames)
    }
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(backfillAnswerVisibilityCommand({ project: 'canonry', format: 'json' })).rejects.toMatchObject({
      code: 'PROJECT_NAMES_CHANGED', exitCode: 2, details: { project: 'canonry', restarts: 3 },
    })
    // Every pass stopped before its second chunk.
    expect([passes, secondChunk]).toEqual([4, 0])
  })

  it('stops a preview the same way, having written nothing', async () => {
    storeAnswers('r', [aliasAnswer('simple')])
    storeAnswers('advanced', [aliasAnswer('portfolio', 'exec-builders')])
    const passes = flipAliasEachPass(4)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(backfillAnswerVisibilityCommand({ project: 'canonry', format: 'json', dryRun: true })).rejects.toMatchObject({
      code: 'PROJECT_NAMES_CHANGED',
      exitCode: 2,
      message: 'The brand names, domains or competitors of project "canonry" changed 4 times while the preview ran, so its counts mix old and new names. Nothing was written. Run it again once they stop changing.',
      details: { project: 'canonry', restarts: 3 },
    })
    expect(log).not.toHaveBeenCalled()
    expect(passes()).toBe(4)
    // Only the server's rescores were written: the alias is back, so both are mentioned.
    expect([stored('simple'), stored('portfolio')]).toEqual([mentionedNow, mentionedNow])
  })
})

describe('canonry backfill answer-visibility when the server holds the write lock', () => {
  const mentioned = { answerMentioned: true, mentionIdentity: null, wrongSubjectTargetKeys: null }
  const notMentioned = { answerMentioned: false, mentionIdentity: null, wrongSubjectTargetKeys: null }

  beforeEach(() => {
    db.insert(runs).values({ id: 'r', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW }).run()
    storeAdvancedRun(db, { id: 'advanced', projectId: 'p', now: NOW })
    // The backfill's connection, opened next, gives up on the lock at once.
    lockWait.busyTimeoutMs = 0
  })

  it('reads, scores and writes the chunk again once the lock is free, on Simple and Advanced runs', async () => {
    storeAnswers('r', [{ id: 'simple', answerText: BRAND }])
    storeAnswers('advanced', [{ id: 'portfolio', answerText: PROPERTY, executionId: 'exec-builders' }])
    // The server takes the lock while the backfill scores the chunk, keeps it
    // through the first write, and has let it go by the second scoring.
    let scorings = 0
    midPage.onScore = (answerText) => {
      if (answerText !== BRAND) return
      scorings++
      if (scorings === 1) db.$client.exec('BEGIN IMMEDIATE')
      if (scorings === 2) db.$client.exec('COMMIT')
    }

    const output = await backfill(backfillAnswerVisibilityCommand)
    expect(scorings).toBe(2)
    expect([stored('simple'), stored('portfolio')]).toEqual([mentioned, mentioned])
    // Each answer counted once, though scored twice.
    expect(output).toMatchObject({ examined: 2, updated: 2, mentioned: 2 })
  })

  it('stops with DATABASE_LOCKED when the lock stays taken through every try, keeping the chunks written before', async () => {
    // 500 Simple answers fill the first chunk; the Advanced 501st is the second.
    storeAnswers('r', Array.from({ length: 500 }, (_, i) => {
      const id = `answer-${String(i).padStart(3, '0')}`
      return { id, answerText: `${BRAND} ${id}` }
    }))
    storeAnswers('advanced', [{ id: 'answer-500', answerText: PROPERTY, executionId: 'exec-builders' }])
    // The server takes the lock once the first chunk is written, as the
    // backfill scores the second, and keeps it.
    let tries = 0
    midPage.onScore = (answerText) => {
      if (answerText !== PROPERTY) return
      if (tries++ === 0) db.$client.exec('BEGIN IMMEDIATE')
    }
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(backfillAnswerVisibilityCommand({ project: 'canonry', format: 'json' })).rejects.toMatchObject({
      code: 'DATABASE_LOCKED',
      exitCode: 2,
      message: 'Could not write a chunk of answers for project "canonry": another process held the database write lock through 4 tries. Answers written before it stay written. Run the backfill again to finish.',
      details: { project: 'canonry', tries: 4 },
    })
    expect(log).not.toHaveBeenCalled()
    expect(tries).toBe(4)
    db.$client.exec('ROLLBACK')
    expect(committedMentions()).toBe(500)
    expect(stored('answer-500')).toEqual(notMentioned)
  })

  it('scores a chunk it tries again with the names stored once the lock is free', async () => {
    db.update(projects).set({ aliases: ['Birdhouse'] }).where(eq(projects.id, 'p')).run()
    storeAnswers('r', [{ id: 'simple', answerText: `${ALIAS} simple` }])
    storeAnswers('advanced', [{ id: 'portfolio', answerText: `${ALIAS} portfolio`, executionId: 'exec-builders' }])
    // As the backfill scores the chunk, the operator removes the alias, and
    // another server writer takes the lock until the chunk is scored again.
    const scoredWith: string[][] = []
    let writer: DatabaseClient | undefined
    midPage.onScore = (_answerText, brandNames) => {
      scoredWith.push([...brandNames])
      if (scoredWith.length === 1) {
        db.update(projects).set({ aliases: [] }).where(eq(projects.id, 'p')).run()
        writer = createClient(path.join(tmpDir, 'canonry.db'))
        writer.$client.exec('BEGIN IMMEDIATE')
      }
      if (scoredWith.length === 3) writer?.$client.exec('COMMIT')
    }

    try {
      const output = await backfill(backfillAnswerVisibilityCommand)
      const names = (aliases: string[]) => effectiveBrandNames({ displayName: 'Canonry', aliases })
      // Its second try starts over with the names stored then.
      expect(scoredWith).toEqual([names(['Birdhouse']), names(['Birdhouse']), names([]), names([])])
      expect([stored('simple'), stored('portfolio')]).toEqual([notMentioned, notMentioned])
      expect(output).toMatchObject({ examined: 2, updated: 0, mentioned: 0, restarts: 1 })
    } finally {
      writer?.$client.close()
    }
  })

  it.each(['SQLITE_BUSY_RECOVERY', 'SQLITE_BUSY_SNAPSHOT'])('reads, scores and writes the chunk again on %s, a lock it waited on', async (code) => {
    storeAnswers('r', [{ id: 'simple', answerText: BRAND }])
    storeAnswers('advanced', [{ id: 'portfolio', answerText: PROPERTY, executionId: 'exec-builders' }])
    writeFault.codes = [code]
    let scorings = 0
    midPage.onScore = (answerText) => { if (answerText === BRAND) scorings++ }

    const output = await backfill(backfillAnswerVisibilityCommand)
    expect([scorings, writeFault.codes]).toEqual([2, []])
    expect([stored('simple'), stored('portfolio')]).toEqual([mentioned, mentioned])
    expect(output).toMatchObject({ examined: 2, updated: 2, mentioned: 2 })
  })

  it('stops at once on SQLITE_LOCKED, though its message reads the same', async () => {
    storeAnswers('r', [{ id: 'simple', answerText: BRAND }])
    writeFault.codes = ['SQLITE_LOCKED']
    let scorings = 0
    midPage.onScore = () => { scorings++ }
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(backfillAnswerVisibilityCommand({ project: 'canonry', format: 'json' })).rejects.toMatchObject({ code: 'SQLITE_LOCKED', message: 'database is locked' })
    expect(scorings).toBe(1)
    expect(stored('simple')).toEqual(notMentioned)
  })

  it('stops at once, with the error itself, when a write fails for another reason', async () => {
    storeAnswers('r', [{ id: 'simple', answerText: BRAND }])
    db.$client.exec(`CREATE TRIGGER refuse_rescore BEFORE UPDATE ON query_snapshots BEGIN SELECT RAISE(ABORT, 'rescore refused'); END`)
    let scorings = 0
    midPage.onScore = () => { scorings++ }
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(backfillAnswerVisibilityCommand({ project: 'canonry', format: 'json' })).rejects.toMatchObject({
      code: 'SQLITE_CONSTRAINT_TRIGGER',
      message: 'rescore refused',
    })
    expect(scorings).toBe(1)
    expect(stored('simple')).toEqual(notMentioned)
  })
})
