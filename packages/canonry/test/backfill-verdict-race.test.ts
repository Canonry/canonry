import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canonicalMeasurementPlanV2Json, determineAnswerMentioned, effectiveBrandNames, effectiveDomains, measurementPlanV2Schema } from '@canonry/canonry-contracts'
import { createClient, measurementPlanVersions, migrate, projects, querySnapshots, runs, type DatabaseClient } from '@canonry/canonry-db'
import { backfillProjectAnswerMentions } from '@canonry/canonry-api-routes'
import { backfillAnswerMentionsCommand, backfillAnswerVisibilityCommand } from '../src/commands/backfill.js'
import { claimSentimentAssessment } from './helpers/sentiment-assessment.js'

// The server is another process with its own connection. Its sentiment
// worker, or its rescore after a names change, can write while a backfill
// scores a page: after the page was read, before it is written. Scoring the
// answer is that moment.
const midPage = vi.hoisted(() => ({ answerText: null as string | null, serverWrite: null as (() => void) | null }))
vi.mock('@canonry/canonry-contracts', async importOriginal => {
  const actual = await importOriginal<typeof import('@canonry/canonry-contracts')>()
  return {
    ...actual,
    determineAnswerMentioned: (...args: Parameters<typeof actual.determineAnswerMentioned>) => {
      const serverWrite = midPage.serverWrite
      if (serverWrite && args[0] === midPage.answerText) {
        midPage.serverWrite = null
        serverWrite()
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
  midPage.answerText = null
  midPage.serverWrite = null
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
    const plan = measurementPlanV2Schema.parse({
      schemaVersion: 2,
      identities: { projectBrand: { canonicalHost: 'canonry.ai', ownedHosts: ['canonry.ai'], names: ['Canonry'] } },
      targets: [{ stableKey: 'harbor', label: 'Harbor Homes', aliases: ['Harbor Homes'], urlMatchers: [{ kind: 'host', host: 'harborhomes.example' }], mentionNotApplicable: false, discoveryIdentity: null }],
      groups: [{ stableKey: 'coast', label: 'Coast', targetKeys: ['harbor'], competitors: [] }],
      querySnapshots: [{ queryId: 'q-builders', queryText: 'home builders on the coast', provenance: { source: 'manual', sourceId: null, capturedAt: NOW } }],
      assignments: [{ targetKey: 'harbor', queryId: 'q-builders', queryClass: 'non-brand', executionNodeKey: 'exec-builders' }],
      executionNodes: [{ stableKey: 'exec-builders', queryId: 'q-builders', queryText: 'home builders on the coast', context: { providers: ['openai'], models: {}, location: null }, expectedSnapshots: 1 }],
      usageEdges: [{ executionNodeKey: 'exec-builders', targetKey: 'harbor', queryId: 'q-builders' }],
      compiledChecksum: 'a'.repeat(64),
    })
    const canonicalJson = canonicalMeasurementPlanV2Json(plan)
    db.insert(measurementPlanVersions).values({
      id: 'plan-1', projectId: 'p', revision: 1, canonicalJson, checksum: crypto.createHash('sha256').update(canonicalJson).digest('hex'),
      schemaVersion: 2, compiledChecksum: plan.compiledChecksum, createdAt: NOW,
    }).run()
    db.insert(runs).values({ id: 'advanced', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', measurementPlanVersionId: 'plan-1', createdAt: NOW }).run()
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
