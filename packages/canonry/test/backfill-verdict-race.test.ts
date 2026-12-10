import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canonicalMeasurementPlanV2Json, measurementPlanV2Schema } from '@canonry/canonry-contracts'
import { createClient, measurementPlanVersions, migrate, projects, querySnapshots, runs, SentimentRepository, type DatabaseClient } from '@canonry/canonry-db'
import { refreshSnapshotMentionIdentity, sentimentHash } from '@canonry/canonry-api-routes'
import { backfillAnswerMentionsCommand, backfillAnswerVisibilityCommand } from '../src/commands/backfill.js'

// The sentiment worker runs in the server, another process with its own
// connection. It can store a verdict while a backfill scores a page: after
// the page was read, before it is written. Scoring the answer is that moment.
const midPage = vi.hoisted(() => ({ answerText: null as string | null, storeVerdict: null as (() => void) | null }))
vi.mock('@canonry/canonry-contracts', async importOriginal => {
  const actual = await importOriginal<typeof import('@canonry/canonry-contracts')>()
  return {
    ...actual,
    determineAnswerMentioned: (...args: Parameters<typeof actual.determineAnswerMentioned>) => {
      const storeVerdict = midPage.storeVerdict
      if (storeVerdict && args[0] === midPage.answerText) {
        midPage.storeVerdict = null
        storeVerdict()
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
  midPage.storeVerdict = null
  vi.restoreAllMocks()
  db.$client.close()
  if (originalConfigDir === undefined) delete process.env.CANONRY_CONFIG_DIR
  else process.env.CANONRY_CONFIG_DIR = originalConfigDir
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

/** Stored answers, each scored not mentioned by an older matcher, so the backfill's recompute turns it on. */
function storeAnswers(runId: string, answers: ReadonlyArray<{ id: string; answerText: string; executionId?: string }>) {
  db.insert(querySnapshots).values(answers.map(answer => ({
    id: answer.id, runId, measurementExecutionId: answer.executionId ?? null, provider: 'openai', model: 'gpt-5.4',
    citationState: 'not-cited', answerMentioned: false, answerText: answer.answerText,
    citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: NOW,
  }))).run()
}

/**
 * The worker's claim on one answer, judged about `subjectKey` (the project
 * for Simple, a Property's stable key for Advanced). Calling the returned
 * function completes it `wrong-subject` the way the worker does: the result
 * and the snapshot's mention fields in one transaction.
 */
function claimAssessment(runId: string, snapshotId: string, answerText: string, subjectKey: string): () => void {
  const repository = new SentimentRepository(db)
  repository.putDefinition({ id: 'definition', contentHash: 'definition-hash', requestedModel: 'jev-1.13.0', definition: {}, createdAt: NOW })
  repository.configure({ projectId: 'p', enabled: true, evaluationDefinitionId: 'definition', configuration: {}, now: NOW })
  repository.admitJob({
    projectId: 'p', action: 'backfill', origin: 'backfill', enablementEpoch: 1, evaluationDefinitionId: 'definition',
    idempotencyKey: snapshotId, payloadHash: snapshotId, actor: 'test', selection: { runIds: [runId] }, now: NOW,
    work: [{ runId, snapshotId, sourceTextHash: sentimentHash(answerText), subjectHash: 'subject', input: {}, edges: [{ propertyKey: subjectKey }] }],
  })
  const work = repository.claim({ owner: 'worker', now: NOW, leaseMs: 30_000 })!
  return () => {
    repository.completeWork({ workItemId: work.id, owner: 'worker', outcome: 'wrong-subject', result: {}, returnedModel: 'jev-1.13.0', now: NOW },
      (tx, completed) => { refreshSnapshotMentionIdentity(tx, [completed.snapshotId]) })
  }
}

/** Stores the verdict when the backfill scores this answer: after its page was read. */
function storeVerdictMidPage(answerText: string, storeVerdict: () => void) {
  midPage.answerText = answerText
  midPage.storeVerdict = storeVerdict
}

async function backfill(command: (typeof commands)[number][1]): Promise<Record<string, unknown>> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await command({ project: 'canonry', format: 'json' })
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
  it.each(commands)('%s keeps a wrong-subject verdict stored while it scores the page, and writes the sibling with none', async (_name, command) => {
    db.insert(runs).values({ id: 'r', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW }).run()
    storeAnswers('r', [{ id: 'namesake', answerText: NAMESAKE }, { id: 'brand', answerText: BRAND }])
    storeVerdictMidPage(NAMESAKE, claimAssessment('r', 'namesake', NAMESAKE, 'p'))

    const output = await backfill(command)
    expect(midPage.storeVerdict).toBeNull()
    expect(stored('namesake')).toEqual({ answerMentioned: false, mentionIdentity: 'wrong-subject', wrongSubjectTargetKeys: null })
    expect(stored('brand')).toEqual({ answerMentioned: true, mentionIdentity: null, wrongSubjectTargetKeys: null })
    expect(output).toMatchObject({ examined: 2, updated: 1, mentioned: 1 })

    // The next pass reads the verdict with the page and agrees with what is stored.
    expect(await backfill(command)).toMatchObject({ examined: 2, updated: 0, mentioned: 1 })
    expect(stored('namesake')).toEqual({ answerMentioned: false, mentionIdentity: 'wrong-subject', wrongSubjectTargetKeys: null })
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
    storeVerdictMidPage(PROPERTY, claimAssessment('advanced', 'portfolio', PROPERTY, 'harbor'))

    // No Property verdict judges the brand: its recomputed mention is written,
    // and the verdict stays on the Property it judged.
    const output = await backfill(command)
    expect(midPage.storeVerdict).toBeNull()
    expect(stored('portfolio')).toEqual({ answerMentioned: true, mentionIdentity: null, wrongSubjectTargetKeys: ['harbor'] })
    expect(output).toMatchObject({ examined: 1, updated: 1, mentioned: 1 })
  })
})
