import Fastify from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildSimpleMeasurementDefinition,
  canonicalMeasurementPlanV2Json,
  parseCsvRecords,
  resultsExportDtoSchema,
  storedSentimentClassifierInputSchema,
  visibilityCompareDtoSchema,
  type MeasurementPlanV2,
  type ResultsExportRecord,
  type SentimentClassifierOutput,
  type SentimentOutcome,
  type VisibilityCompareDto,
} from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
 measurementPlans, measurementPlanVersions, projects, queries, querySnapshots, runs,
  simpleMeasurementDefinitions, SentimentRepository, type DatabaseClient,
} from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import { SentimentService } from '../src/sentiment-service.js'
import { refreshSnapshotMentionIdentity } from '../src/sentiment-mention-identity.js'
import { buildMeasurementPlanV2Manifest } from '../src/measurement-report-adapter.js'
import { HARBOR_CONTEXT, measurementPlanV2Fixture } from './measurement-plan-v2-fixture.js'

/**
 * The results export against `visibility-compare` for the same runs, once
 * sentiment has judged a name match to be about another subject. On a Simple
 * project the stored `answerMentioned` already applies the verdict, so
 * counting `answerMentioned == true`, as the AI visibility guide's summary
 * does, gives the comparison's mention counts before and after the verdict,
 * and leaving out `mentionIdentity == "wrong-subject"` changes nothing. On an
 * Advanced portfolio `answerMentioned` is the portfolio brand, which matches
 * the project mention rate; `wrongSubjectTargetKeys` names the Properties
 * whose own figures stop counting the answer. August is never assessed: it is
 * the control with no verdict.
 */

const AUGUST = '2026-08-10T12:00:00.000Z'
const SEPTEMBER = '2026-09-10T12:00:00.000Z'
const NOW = '2026-09-28T00:00:00.000Z'
const EVALUATOR = 'jev-1.13.0'

let db: DatabaseClient
let app: ReturnType<typeof Fastify>

beforeEach(async () => {
  db = createTestDatabase()
  app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  await app.ready()
})
afterEach(async () => {
  await app.close()
  db.$client.close()
})

/** Mentioned answers, less any with a wrong-subject verdict: a count that does not rely on the stored mention applying it. */
function countedMentions(records: readonly ResultsExportRecord[]): number {
  return records.filter(record => record.answerMentioned === true && record.mentionIdentity !== 'wrong-subject').length
}

/** The JSON export's records exactly as served (no schema defaults filled in), after checking the contract. */
async function exportRecords(project: string): Promise<ResultsExportRecord[]> {
  const response = await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/results/export` })
  expect(response.statusCode, response.body).toBe(200)
  const body = response.json() as { records: ResultsExportRecord[] }
  resultsExportDtoSchema.parse(body)
  return body.records
}

/** The CSV export's rows by snapshot id, each cell under its header. */
async function exportCsvRows(project: string): Promise<Map<string, Record<string, string>>> {
  const response = await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/results/export?format=csv` })
  expect(response.statusCode, response.body).toBe(200)
  const [header, ...rows] = parseCsvRecords(response.body, (message) => { throw new Error(message) })
  const byId = new Map<string, Record<string, string>>()
  for (const row of rows) {
    if (row.physicalBlank) continue
    const cells = Object.fromEntries(header!.fields.map((column, index) => [column, row.fields[index] ?? '']))
    byId.set(cells.snapshot_id!, cells)
  }
  return byId
}

async function compare(project: string, selection = ''): Promise<VisibilityCompareDto> {
  const response = await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/visibility-compare?from=2026-08&to=2026-09${selection}` })
  expect(response.statusCode, response.body).toBe(200)
  return visibilityCompareDtoSchema.parse(response.json())
}

function metric(dto: VisibilityCompareDto, key: string) {
  const found = dto.metrics.find(candidate => candidate.key === key)
  expect(found, key).toBeDefined()
  return found!
}

/**
 * Assesses one run as the sentiment worker does: each stored verdict and the
 * snapshot's mention fields commit in one transaction
 * (`refreshSnapshotMentionIdentity`, as `SentimentWorker` applies it).
 */
function assess(projectId: string, runId: string, outcomeOf: (snapshotId: string, subjectId: string) => SentimentOutcome): void {
  const service = new SentimentService(db, {
    install: () => ({ enabled: true, ready: true, reason: null, model: EVALUATOR }),
    now: () => new Date(NOW),
    previewSecret: 'results-export-identity',
  })
  service.configure(projectId, { enabled: true })
  for (const queryClass of ['branded', 'non-brand'] as const) {
    const preview = service.preview(projectId, { runId, queryClass })
    if (preview.previewToken) service.submit(projectId, preview.previewToken, `${runId}:${queryClass}`, 'fixture')
  }
  const repository = new SentimentRepository(db)
  let completed = 0
  for (let work = repository.claim({ owner: 'test', now: NOW, leaseMs: 30_000 }); work; work = repository.claim({ owner: 'test', now: NOW, leaseMs: 30_000 })) {
    const input = storedSentimentClassifierInputSchema.parse(work.input)
    const outcome = outcomeOf(work.snapshotId, input.subject.id)
    const usage = { kind: 'reported' as const, inputTokens: 10, outputTokens: 1 }
    const result: SentimentClassifierOutput = outcome === 'favorable'
      ? { kind: 'classified', outcome, returnedModel: EVALUATOR, usage, conclusion: input.sentences.slice(0, 1), complaint: null, confidence: null }
      : { kind: 'abstained', outcome, reason: 'The answer refers to another subject.', returnedModel: EVALUATOR, usage }
    const stored = repository.completeWork(
      { workItemId: work.id, owner: 'test', now: NOW, outcome, result, returnedModel: EVALUATOR },
      (tx, item) => { refreshSnapshotMentionIdentity(tx, [item.snapshotId]) },
    )
    expect(stored).toBe(true)
    completed++
  }
  expect(completed, 'the run had answers to assess').toBeGreaterThan(0)
}

describe('results export: sentiment identity verdicts', () => {
  const SIMPLE_ID = 'acme-project'
  const SIMPLE_QUERIES = [
    { queryId: 'q-stores', queryText: 'best hardware stores', provenance: null },
    { queryId: 'q-reviews', queryText: 'acme reviews', provenance: null },
  ]
  const ENGINES = [
    { provider: 'openai', requestedModel: 'gpt-5.4' },
    { provider: 'gemini', requestedModel: 'gemini-2.5-pro' },
  ]
  /** One answer per (query, engine), the same in both months; `mentioned` is the name match a sweep stores. */
  const SIMPLE_ANSWERS: Record<string, { text: string; mentioned: boolean }> = {
    // A namesake: the text names "Acme", but the hardware store is another company.
    'q-stores:openai': { text: 'Acme Hardware on Main Street sells lumber and paint.', mentioned: true },
    'q-stores:gemini': { text: 'Acme is the best option for small shops.', mentioned: true },
    'q-reviews:openai': { text: 'Acme has strong reviews from small agencies.', mentioned: true },
    'q-reviews:gemini': { text: 'Reviews for local stores are mixed.', mentioned: false },
  }
  const namesake = (runId: string) => `${runId}-q-stores-openai`

  function seedSimpleProject(): void {
    db.insert(projects).values({ id: SIMPLE_ID, name: 'acme', displayName: 'Acme', canonicalDomain: 'acme.example', country: 'US', language: 'en', providers: ['openai', 'gemini'], createdAt: AUGUST, updatedAt: AUGUST }).run()
    for (const query of SIMPLE_QUERIES) db.insert(queries).values({ id: query.queryId, projectId: SIMPLE_ID, query: query.queryText, createdAt: AUGUST }).run()
  }

  /** A Simple sweep as the job runner stores it: the frozen definition, then one answer per slot. */
  function seedSimpleRun(runId: string, createdAt: string): void {
    db.insert(runs).values({ id: runId, projectId: SIMPLE_ID, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt, startedAt: createdAt, finishedAt: createdAt }).run()
    const definition = buildSimpleMeasurementDefinition({
      capturedAt: createdAt,
      identity: { displayName: 'Acme', aliases: [], canonicalDomain: 'acme.example', ownedDomains: [] },
      country: 'US', language: 'en', location: null, engines: ENGINES, queries: SIMPLE_QUERIES,
    })
    db.insert(simpleMeasurementDefinitions).values({ runId, projectId: SIMPLE_ID, definition, checksum: runId, capturedAt: createdAt }).run()
    for (const query of SIMPLE_QUERIES) {
      for (const engine of ENGINES) {
        const answer = SIMPLE_ANSWERS[`${query.queryId}:${engine.provider}`]!
        db.insert(querySnapshots).values({
          id: `${runId}-${query.queryId}-${engine.provider}`, runId, queryId: query.queryId, queryText: query.queryText,
          provider: engine.provider, model: engine.requestedModel, servedModel: engine.requestedModel,
          citationState: 'not-cited', answerMentioned: answer.mentioned, answerText: answer.text,
          citedDomains: [], citedUrls: [], captureStatus: 'complete', createdAt,
        }).run()
      }
    }
  }

  it('Simple: exports the verdict on a name-matched answer and counts the same mentions as visibility-compare, before and after it', async () => {
    seedSimpleProject()
    seedSimpleRun('aug', AUGUST)
    seedSimpleRun('sep', SEPTEMBER)

    // Tick 1: no verdict yet. The namesake's name match counts in both reads.
    const before = (await exportRecords('acme')).filter(record => record.runId === 'sep')
    expect(before.find(record => record.snapshotId === namesake('sep'))).toMatchObject({
      answerMentioned: true, mentionState: 'mentioned', mentionIdentity: null, wrongSubjectTargetKeys: [],
    })
    expect(countedMentions(before)).toBe(3)
    expect(metric(await compare('acme'), 'mention-rate').to).toMatchObject({ numerator: countedMentions(before), denominator: before.length })

    // Tick 2: sentiment judges September's namesake answer wrong-subject.
    assess(SIMPLE_ID, 'sep', snapshotId => snapshotId === namesake('sep')
      ? 'wrong-subject'
      : snapshotId === 'sep-q-reviews-gemini' ? 'subject-not-mentioned' : 'favorable')

    const records = await exportRecords('acme')
    const august = records.filter(record => record.runId === 'aug')
    const september = records.filter(record => record.runId === 'sep')
    const judged = september.find(record => record.snapshotId === namesake('sep'))!
    expect(judged).toMatchObject({ answerMentioned: false, mentionState: 'not-mentioned', mentionIdentity: 'wrong-subject', wrongSubjectTargetKeys: [] })
    // The text still names the brand: the verdict, not a missed match, is why it does not count.
    expect(judged.answerText).toContain('Acme')
    // The other September answers carry no verdict and keep their mention.
    expect(september.filter(record => record !== judged).map(record => [record.query, record.provider, record.answerMentioned, record.mentionIdentity]).sort()).toEqual([
      ['acme reviews', 'gemini', false, null],
      ['acme reviews', 'openai', true, null],
      ['best hardware stores', 'gemini', true, null],
    ])
    // Control: the same namesake text in August, never assessed, still counts.
    expect(august.find(record => record.snapshotId === namesake('aug'))).toMatchObject({ answerMentioned: true, mentionIdentity: null, wrongSubjectTargetKeys: [] })

    const dto = await compare('acme')
    expect(countedMentions(august)).toBe(3)
    expect(countedMentions(september)).toBe(2)
    expect(metric(dto, 'mention-rate').from).toMatchObject({ numerator: countedMentions(august), denominator: august.length })
    expect(metric(dto, 'mention-rate').to).toMatchObject({ numerator: countedMentions(september), denominator: september.length })
    // The stored mention already applies the verdict, so leaving wrong-subject out changes no count.
    expect(september.filter(record => record.answerMentioned === true)).toHaveLength(countedMentions(september))

    // The guide's summary joins each record's class from the query list; each class matches its own rate.
    const queryList = await app.inject({ method: 'GET', url: '/api/v1/projects/acme/queries' })
    const classOf = new Map((queryList.json() as Array<{ id: string; queryClass: string | null }>).map(query => [query.id, query.queryClass]))
    expect([...classOf.entries()].sort()).toEqual([['q-reviews', 'branded'], ['q-stores', 'non-brand']])
    for (const queryClass of ['branded', 'non-brand'] as const) {
      const inClass = (rows: readonly ResultsExportRecord[]) => rows.filter(record => classOf.get(record.queryId!) === queryClass)
      expect(metric(dto, `mention-rate-${queryClass}`).from, queryClass).toMatchObject({ numerator: countedMentions(inClass(august)), denominator: 2 })
      expect(metric(dto, `mention-rate-${queryClass}`).to, queryClass).toMatchObject({ numerator: countedMentions(inClass(september)), denominator: 2 })
    }
    expect(metric(dto, 'mention-rate-non-brand')).toMatchObject({ from: { numerator: 2 }, to: { numerator: 1 } })

    // The CSV carries the verdict in its own columns.
    const csv = await exportCsvRows('acme')
    expect(csv.get(namesake('sep'))).toMatchObject({ answer_mentioned: 'false', mention_state: 'not-mentioned', mention_identity: 'wrong-subject', wrong_subject_target_keys_json: '[]' })
    expect(csv.get(namesake('aug'))).toMatchObject({ answer_mentioned: 'true', mention_state: 'mentioned', mention_identity: '', wrong_subject_target_keys_json: '[]' })
  })

  const PORTFOLIO_ID = 'northstar-portfolio'
  // Names the portfolio brand and both Properties; a sweep stores the brand's match as `answerMentioned`.
  const PORTFOLIO_ANSWER = 'Harbor Homes and Bayside Homes both build near the water. Northstar lists them.'

  function seedPortfolio(plan: MeasurementPlanV2): string {
    db.insert(projects).values({ id: PORTFOLIO_ID, name: 'northstar', displayName: 'Northstar', canonicalDomain: 'northstar.example', country: 'US', language: 'en', providers: ['openai', 'gemini'], createdAt: AUGUST, updatedAt: AUGUST }).run()
    for (const query of plan.querySnapshots) db.insert(queries).values({ id: query.queryId, projectId: PORTFOLIO_ID, query: query.queryText, createdAt: AUGUST }).run()
    const versionId = 'northstar-v1'
    db.insert(measurementPlanVersions).values({ id: versionId, projectId: PORTFOLIO_ID, revision: 1, canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum: 'c'.repeat(64), schemaVersion: 2, compiledChecksum: plan.compiledChecksum, createdAt: AUGUST }).run()
    db.insert(measurementPlans).values({ projectId: PORTFOLIO_ID, activeVersionId: versionId, createdAt: AUGUST, updatedAt: AUGUST }).run()
    return versionId
  }

  /** A whole-plan sweep: one answer per expected slot, stamped with the language sentiment needs. */
  function seedPortfolioRun(plan: MeasurementPlanV2, versionId: string, runId: string, createdAt: string): void {
    const manifest = buildMeasurementPlanV2Manifest(plan)
    db.insert(runs).values({ id: runId, projectId: PORTFOLIO_ID, kind: 'answer-visibility', status: 'completed', trigger: 'manual', measurementPlanVersionId: versionId, measurementManifest: manifest, measurementExecutionIdentity: { language: 'en' }, createdAt, startedAt: createdAt, finishedAt: createdAt }).run()
    for (const slot of manifest.expectedSlots) {
      db.insert(querySnapshots).values({
        id: `${runId}-${slot.executionId}-${slot.provider}`, runId, queryId: null, queryText: slot.queryText,
        provider: slot.provider, model: 'stable-model', servedModel: `${slot.provider}-served`,
        citationState: 'not-cited', answerMentioned: true, answerText: PORTFOLIO_ANSWER,
        citedDomains: [], citedUrls: [], captureStatus: 'complete', measurementExecutionId: slot.executionId,
        location: HARBOR_CONTEXT.label, requestedContext: HARBOR_CONTEXT, supportedContext: { status: 'applied', resolved: HARBOR_CONTEXT },
        createdAt,
      }).run()
    }
  }

  it('Advanced: exports the Properties judged wrong-subject, leaves the portfolio mention as stored, and matches the project mention rate', async () => {
    const plan = measurementPlanV2Fixture()
    const versionId = seedPortfolio(plan)
    seedPortfolioRun(plan, versionId, 'aug', AUGUST)
    seedPortfolioRun(plan, versionId, 'sep', SEPTEMBER)
    // Harbor's non-brand query is shared with Bayside; Harbor alone has the branded one.
    const harborNonBrand = plan.querySnapshots.find(query => plan.assignments.some(assignment => assignment.targetKey === 'harbor' && assignment.queryClass === 'non-brand' && assignment.queryId === query.queryId))!.queryText
    expect(harborNonBrand).toBe('homes near harbor')

    // Sentiment judges Harbor wrong-subject in September's answers to that query only.
    const nodeOf = new Map(db.select({ id: querySnapshots.id, node: querySnapshots.measurementExecutionId }).from(querySnapshots).all().map(row => [row.id, row.node]))
    assess(PORTFOLIO_ID, 'sep', (snapshotId, subjectId) => subjectId === 'harbor' && nodeOf.get(snapshotId) === 'exec-nearby' ? 'wrong-subject' : 'favorable')

    const records = await exportRecords('northstar')
    const august = records.filter(record => record.runId === 'aug')
    const september = records.filter(record => record.runId === 'sep')
    const bySlot = (rows: readonly ResultsExportRecord[]) => rows.map(record => [record.query, record.provider, record.wrongSubjectTargetKeys]).sort()
    expect(bySlot(september)).toEqual([
      ['homes near harbor', 'gemini', ['harbor']],
      ['homes near harbor', 'openai', ['harbor']],
      ['northstar reviews', 'gemini', []],
      ['northstar reviews', 'openai', []],
    ])
    // Control: August was never assessed.
    expect(bySlot(august).every(([, , keys]) => Array.isArray(keys) && keys.length === 0)).toBe(true)
    // No Property verdict judges the portfolio brand, so no answer carries a project-level verdict.
    expect(records.map(record => [record.answerMentioned, record.mentionIdentity])).toEqual(records.map(() => [true, null]))

    // Portfolio brand: the export's mention count equals the comparison's project mention rate in both months.
    const dto = await compare('northstar')
    expect(metric(dto, 'mention-rate').from).toMatchObject({ numerator: countedMentions(august), denominator: august.length })
    expect(metric(dto, 'mention-rate').to).toMatchObject({ numerator: countedMentions(september), denominator: september.length })
    expect(countedMentions(september)).toBe(4)

    // Property figures count Property mentions, which the export does not carry. Every answer names
    // both Properties, and Harbor's figure stops counting exactly the September answers whose record
    // lists `harbor`: both answers to its non-brand query. The answers stay in its denominator.
    const harbor = await compare('northstar', '&scope=property&scopeKey=harbor')
    expect(metric(harbor, 'mention-rate-non-brand')).toMatchObject({ from: { numerator: 2, denominator: 2 }, to: { numerator: 0, denominator: 2 } })
    // Harbor's branded answers were judged favorable and keep counting.
    expect(metric(harbor, 'mention-rate-branded').to).toMatchObject({ numerator: 2, denominator: 2 })
    // Bayside shares the judged answers, but its own verdict was favorable.
    const bayside = await compare('northstar', '&scope=property&scopeKey=bayside')
    expect(metric(bayside, 'mention-rate-non-brand').to).toMatchObject({ numerator: 2, denominator: 2 })

    // The CSV carries the Property keys as a JSON array and leaves the project-level verdict empty.
    const csv = await exportCsvRows('northstar')
    expect(csv.get('sep-exec-nearby-openai')).toMatchObject({ answer_mentioned: 'true', mention_identity: '', wrong_subject_target_keys_json: '["harbor"]' })
    expect(csv.get('sep-exec-brand-openai')).toMatchObject({ mention_identity: '', wrong_subject_target_keys_json: '[]' })
    expect(csv.get('aug-exec-nearby-openai')).toMatchObject({ mention_identity: '', wrong_subject_target_keys_json: '[]' })
  })
})
