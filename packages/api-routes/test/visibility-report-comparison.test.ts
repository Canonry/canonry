import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify, { type FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildSimpleMeasurementDefinition,
  canonicalMeasurementPlanJson,
  canonicalMeasurementPlanV2Json,
  canonicalSimpleMeasurementDefinitionJson,
  compileMeasurementPlan,
  RunKinds,
  RunStatuses,
  RunTriggers,
  visibilityReportResponseSchema,
  type MeasurementPlanV2,
  type VisibilityReportResponse,
} from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  measurementPlans,
  measurementPlanVersions,
  projects,
  queries,
  querySnapshots,
  runs,
  simpleMeasurementDefinitions,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import { buildMeasurementPlanV2Manifest } from '../src/measurement-report-adapter.js'
import { readVisibilityReport } from '../src/visibility-report.js'
import { HARBOR_CONTEXT, measurementPlanV2Fixture } from './measurement-plan-v2-fixture.js'

const FIRST = '2026-09-01T12:00:00.000Z'
const SECOND = '2026-09-02T12:00:00.000Z'
const THIRD = '2026-09-03T12:00:00.000Z'
const SCOPED = { state: 'unavailable', reason: 'scoped-run', previousRun: null }

let directory: string
let db: DatabaseClient
let app: FastifyInstance
let projectId: string

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-visibility-comparison-'))
  db = createTestDatabase(path.join(directory, 'test.db'))
  projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId,
    name: 'northstar',
    displayName: 'Northstar',
    canonicalDomain: 'northstar.example',
    country: 'US', language: 'en',
    createdAt: FIRST, updatedAt: FIRST,
  }).run()
  app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  await app.ready()
})

afterEach(async () => {
  await app.close()
  fs.rmSync(directory, { recursive: true, force: true })
})

/** Reads the route and holds the body to the contract, including its delta refine. */
async function report(query: string): Promise<VisibilityReportResponse> {
  const response = await app.inject({ method: 'GET', url: `/api/v1/projects/northstar/visibility-report?${query}` })
  expect(response.statusCode, response.body).toBe(200)
  return visibilityReportResponseSchema.parse(response.json())
}

// Advanced fixture: two Properties share the non-brand `exec-nearby` query,
// asked of openai and gemini, so non-brand coverage has two answers and reach
// has two Properties.

interface NearbyAnswer {
  answerText: string
  cited: boolean
}

type NearbyAnswers = Record<'openai' | 'gemini', NearbyAnswer>

const HARBOR_URL = 'https://northstar.example/locations/harbor/details'

/** Mentioned 1/2, cited 1/2, Properties named 1/2. */
const FIRST_ANSWERS: NearbyAnswers = {
  openai: { answerText: 'Harbor Homes is recommended.', cited: true },
  gemini: { answerText: 'No property names are supplied.', cited: false },
}
/** Mentioned 2/2, cited 0/2, Properties named 2/2. */
const SECOND_ANSWERS: NearbyAnswers = {
  openai: { answerText: 'Harbor Homes and Bayside Homes are recommended.', cited: false },
  gemini: { answerText: 'Bayside Homes is recommended.', cited: false },
}
/** Mentioned 2/2, cited 2/2, Properties named 1/2. */
const THIRD_ANSWERS: NearbyAnswers = {
  openai: { answerText: 'Harbor Homes is recommended.', cited: true },
  gemini: { answerText: 'Harbor Homes is recommended.', cited: true },
}

/** SECOND_ANSWERS measured against FIRST_ANSWERS: openai stopped citing, gemini started naming. */
function secondVersusFirst(previousRunId: string) {
  return {
    state: 'available',
    previousRun: { id: previousRunId, createdAt: FIRST, completedAt: FIRST },
    mentionCoverage: { state: 'available', previous: { numerator: 1, denominator: 2, rate: 0.5 }, delta: 0.5 },
    citationCoverage: { state: 'available', previous: { numerator: 1, denominator: 2, rate: 0.5 }, delta: -0.5 },
    propertyReach: { state: 'available', previous: { numerator: 1, denominator: 2, rate: 0.5 }, delta: 0.5 },
    queriesLost: 1,
    queriesGained: 1,
  }
}

/** THIRD_ANSWERS measured against SECOND_ANSWERS. */
function thirdVersusSecond(previousRunId: string) {
  return {
    state: 'available',
    previousRun: { id: previousRunId, createdAt: SECOND, completedAt: SECOND },
    mentionCoverage: { state: 'available', previous: { numerator: 2, denominator: 2, rate: 1 }, delta: 0 },
    citationCoverage: { state: 'available', previous: { numerator: 0, denominator: 2, rate: 0 }, delta: 1 },
    propertyReach: { state: 'available', previous: { numerator: 2, denominator: 2, rate: 1 }, delta: -0.5 },
    queriesLost: 0,
    queriesGained: 1,
  }
}

function seedVersion(revision: number, frozenPlan: MeasurementPlanV2): string {
  const id = crypto.randomUUID()
  db.insert(measurementPlanVersions).values({
    id,
    projectId,
    revision,
    canonicalJson: canonicalMeasurementPlanV2Json(frozenPlan),
    checksum: crypto.randomUUID().replaceAll('-', '').padEnd(64, '0'),
    schemaVersion: 2,
    compiledChecksum: frozenPlan.compiledChecksum,
    createdAt: FIRST,
  }).run()
  return id
}

function activate(versionId: string): void {
  db.insert(measurementPlans).values({
    projectId,
    activeVersionId: versionId,
    createdAt: THIRD,
    updatedAt: THIRD,
  }).onConflictDoUpdate({
    target: measurementPlans.projectId,
    set: { activeVersionId: versionId, updatedAt: THIRD },
  }).run()
}

/** A schema-v1 plan version, which the v2 reader cannot reconstruct. */
function seedV1Version(): string {
  const queryId = crypto.randomUUID()
  db.insert(queries).values({ id: queryId, projectId, query: 'homes near harbor', createdAt: FIRST }).run()
  const v1Plan = compileMeasurementPlan({
    schemaVersion: 1,
    targets: [{
      stableKey: 'harbor',
      label: 'Harbor Homes',
      urls: [{ kind: 'host', host: 'northstar.example' }],
      aliases: ['Harbor Homes'],
    }],
    groups: [{ stableKey: 'regional', label: 'Regional comparison', targetKeys: ['harbor'], competitors: [] }],
    targetQuerySelections: [{ targetKey: 'harbor', queryIds: [queryId] }],
  }, {
    canonicalDomain: 'northstar.example',
    ownedDomains: [],
    brandNames: ['Northstar'],
    trackedQueries: [{ id: queryId, query: 'homes near harbor' }],
    locations: [],
    defaultContext: null,
    expectedSnapshots: 1,
  })
  const versionId = crypto.randomUUID()
  db.insert(measurementPlanVersions).values({
    id: versionId,
    projectId,
    revision: 1,
    canonicalJson: canonicalMeasurementPlanJson(v1Plan),
    checksum: 'b'.repeat(64),
    schemaVersion: 1,
    createdAt: FIRST,
  }).run()
  return versionId
}

function seedAdvancedRun(input: {
  versionId: string
  frozenPlan: MeasurementPlanV2
  createdAt: string
  nearby: NearbyAnswers
  measurementScope?: { groups: string[]; targets: string[]; queries: string[]; resolvedTargets: string[] }
}): string {
  const id = crypto.randomUUID()
  const manifest = buildMeasurementPlanV2Manifest(input.frozenPlan)
  db.insert(runs).values({
    id,
    projectId,
    kind: RunKinds['answer-visibility'],
    status: RunStatuses.completed,
    trigger: RunTriggers.manual,
    measurementPlanVersionId: input.versionId,
    measurementManifest: { schemaVersion: 1, expectedSlots: manifest.expectedSlots },
    measurementExecutionIdentity: {
      schemaVersion: 1,
      providers: ['gemini', 'openai'],
      models: { gemini: 'pin-gemini', openai: 'pin-openai' },
      checksum: 'stable-model-series',
    },
    ...(input.measurementScope === undefined ? {} : { measurementScope: input.measurementScope }),
    finishedAt: input.createdAt,
    createdAt: input.createdAt,
  }).run()
  for (const slot of manifest.expectedSlots) {
    const answer = slot.executionId === 'exec-nearby'
      ? input.nearby[slot.provider as keyof NearbyAnswers]
      : { answerText: 'Northstar is reliable.', cited: false }
    if (!answer) throw new Error(`No fixture answer for provider ${slot.provider}`)
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId: id,
      queryId: null,
      queryText: slot.queryText,
      provider: slot.provider,
      model: null,
      servedModel: `${slot.provider}-served`,
      citationState: answer.cited ? 'cited' : 'not-cited',
      answerMentioned: true,
      answerText: answer.answerText,
      citedDomains: [],
      citedUrls: answer.cited ? [HARBOR_URL] : [],
      captureStatus: 'complete',
      recommendedCompetitors: [],
      location: HARBOR_CONTEXT.label,
      measurementExecutionId: slot.executionId,
      requestedContext: HARBOR_CONTEXT,
      supportedContext: { status: 'applied', resolved: HARBOR_CONTEXT },
      createdAt: input.createdAt,
    }).run()
  }
  return id
}

// Simple fixture: one frozen query asked of openai and gemini, with one
// project Property.

interface SimpleAnswer {
  provider: 'openai' | 'gemini'
  answerText: string
  cited: boolean
  /** Another query than the one every check asks. */
  query?: string
}

/** Mentioned 1/2, cited 1/2, the project named 1/1. */
const FIRST_SIMPLE: readonly SimpleAnswer[] = [
  { provider: 'openai', answerText: 'Frozen Northstar is recommended.', cited: true },
  { provider: 'gemini', answerText: 'No brand is named.', cited: false },
]
/** Mentioned 2/2, cited 0/2, the project named 1/1. */
const SECOND_SIMPLE: readonly SimpleAnswer[] = [
  { provider: 'openai', answerText: 'Northstar is recommended.', cited: false },
  { provider: 'gemini', answerText: 'Northstar is recommended.', cited: false },
]

/** SECOND_SIMPLE measured against FIRST_SIMPLE. */
function simpleChange(previousRunId: string) {
  return {
    state: 'available',
    previousRun: { id: previousRunId, createdAt: FIRST, completedAt: FIRST },
    mentionCoverage: { state: 'available', previous: { numerator: 1, denominator: 2, rate: 0.5 }, delta: 0.5 },
    citationCoverage: { state: 'available', previous: { numerator: 1, denominator: 2, rate: 0.5 }, delta: -0.5 },
    propertyReach: { state: 'available', previous: { numerator: 1, denominator: 1, rate: 1 }, delta: 0 },
    queriesLost: 1,
    queriesGained: 1,
  }
}

function seedSimpleRun(input: {
  id: string
  capturedAt: string
  frozen: boolean
  answers: readonly SimpleAnswer[]
  openaiModel?: string
  measurementScope?: { groups: string[]; targets: string[]; queries: string[]; resolvedTargets: string[] }
}): void {
  const openaiModel = input.openaiModel ?? 'simple-pin'
  const requestedModels = { openai: openaiModel, gemini: 'gemini-pin' }
  const asked = [...new Set(input.answers.map(answer => answer.query ?? 'frozen simple query'))]
    .map(text => ({ id: text === 'frozen simple query' ? 'simple-query' : `simple-query:${text}`, text }))
  db.insert(runs).values({
    id: input.id,
    projectId,
    kind: RunKinds['answer-visibility'],
    status: RunStatuses.completed,
    trigger: RunTriggers.manual,
    ...(input.measurementScope === undefined ? {} : { measurementScope: input.measurementScope }),
    finishedAt: input.capturedAt,
    createdAt: input.capturedAt,
  }).run()
  if (input.frozen) {
    db.insert(queries).values(asked.map(({ id, text }) => ({
      id,
      projectId,
      query: text,
      createdAt: input.capturedAt,
    }))).onConflictDoNothing().run()
    const definition = buildSimpleMeasurementDefinition({
      capturedAt: input.capturedAt,
      identity: { displayName: 'Frozen Northstar', aliases: ['Northstar'], canonicalDomain: 'northstar.example', ownedDomains: [] },
      country: 'US', language: 'en', location: null,
      engines: [
        { provider: 'openai', requestedModel: requestedModels.openai },
        { provider: 'gemini', requestedModel: requestedModels.gemini },
      ],
      competitors: [{ domain: 'challenger.example', label: 'Challenger', aliases: ['Challenger'] }],
      queries: asked.map(({ id, text }) => ({ queryId: id, queryText: text, provenance: 'manual' })),
    })
    db.insert(simpleMeasurementDefinitions).values({
      runId: input.id,
      projectId,
      definition,
      checksum: crypto.createHash('sha256').update(canonicalSimpleMeasurementDefinitionJson(definition)).digest('hex'),
      capturedAt: input.capturedAt,
    }).run()
  }
  for (const answer of input.answers) {
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId: input.id,
      queryId: input.frozen ? asked.find(({ text }) => text === (answer.query ?? 'frozen simple query'))!.id : null,
      queryText: input.frozen ? answer.query ?? 'frozen simple query' : 'legacy query',
      provider: answer.provider,
      model: input.frozen ? requestedModels[answer.provider] : null,
      servedModel: `${answer.provider}-served`,
      citationState: answer.cited ? 'cited' : 'not-cited',
      answerMentioned: answer.answerText.includes('Northstar'),
      answerText: answer.answerText,
      citedDomains: [],
      citedUrls: answer.cited ? ['https://northstar.example/'] : [],
      captureStatus: 'complete',
      recommendedCompetitors: [],
      location: null,
      createdAt: input.capturedAt,
    }).run()
  }
}

describe('visibility report comparison: Advanced', () => {
  it('compares an explicit middle run with its own predecessor, which the pinned read did not load', async () => {
    const frozenPlan = measurementPlanV2Fixture()
    const versionId = seedVersion(1, frozenPlan)
    activate(versionId)
    const first = seedAdvancedRun({ versionId, frozenPlan, createdAt: FIRST, nearby: FIRST_ANSWERS })
    const second = seedAdvancedRun({ versionId, frozenPlan, createdAt: SECOND, nearby: SECOND_ANSWERS })
    const third = seedAdvancedRun({ versionId, frozenPlan, createdAt: THIRD, nearby: THIRD_ANSWERS })

    const middle = await report(`queryClass=non-brand&runId=${second}`)
    const population = middle.populations[0]!
    expect(middle.selection.run).toEqual({ id: second, explicit: true })
    expect(population.trend.map(point => point.runId)).toEqual([second])
    expect(population.summary.mentionCoverage).toEqual({ numerator: 2, denominator: 2, rate: 1 })
    expect(population.summary.citationCoverage).toEqual({ numerator: 0, denominator: 2, rate: 0 })
    expect(population.summary.propertyReach).toEqual({ numerator: 2, denominator: 2, rate: 1 })
    expect(population.comparison).toEqual(secondVersusFirst(first))

    const latest = await report('queryClass=non-brand')
    expect(latest.selection.run).toEqual({ id: third, explicit: false })
    expect(latest.populations[0]!.trend.map(point => point.runId)).toEqual([first, second, third])
    expect(latest.populations[0]!.comparison).toEqual(thirdVersusSecond(second))
  })

  it('lists the queries behind the change in one direction, and refuses a direction it does not know', async () => {
    const frozenPlan = measurementPlanV2Fixture()
    const versionId = seedVersion(1, frozenPlan)
    activate(versionId)
    seedAdvancedRun({ versionId, frozenPlan, createdAt: FIRST, nearby: FIRST_ANSWERS })
    seedAdvancedRun({ versionId, frozenPlan, createdAt: SECOND, nearby: SECOND_ANSWERS })
    seedAdvancedRun({ versionId, frozenPlan, createdAt: THIRD, nearby: THIRD_ANSWERS })

    const changesIn = async (query: string) => (await report(`queryClass=non-brand&${query}`)).populations[0]!.queries.items
      .map(row => [row.provider, row.changes ?? null])
    const gainedCitation = { mentionsLost: 0, mentionsGained: 0, citationsLost: 0, citationsGained: 1 }

    expect(await changesIn('change=gained')).toEqual([['gemini', gainedCitation], ['openai', gainedCitation]])
    expect(await changesIn('change=lost')).toEqual([])

    const refused = await app.inject({ method: 'GET', url: '/api/v1/projects/northstar/visibility-report?change=moved' })
    expect(refused.statusCode, refused.body).toBe(400)
  })

  it('compares against a previous sweep that the date window excludes', async () => {
    const frozenPlan = measurementPlanV2Fixture()
    const versionId = seedVersion(1, frozenPlan)
    activate(versionId)
    const first = seedAdvancedRun({ versionId, frozenPlan, createdAt: FIRST, nearby: FIRST_ANSWERS })
    const second = seedAdvancedRun({ versionId, frozenPlan, createdAt: SECOND, nearby: SECOND_ANSWERS })

    const from = '2026-09-02T00:00:00.000Z'
    const windowed = await report(`queryClass=non-brand&from=${encodeURIComponent(from)}`)
    expect(windowed.selection.time).toEqual({ from, to: null })
    expect(windowed.populations[0]!.trend.map(point => point.runId)).toEqual([second])
    expect(windowed.populations[0]!.comparison).toEqual(secondVersusFirst(first))
  })

  it('never uses a spot check as the previous sweep and reports scoped-run when one is selected', async () => {
    const frozenPlan = measurementPlanV2Fixture()
    const versionId = seedVersion(1, frozenPlan)
    activate(versionId)
    const first = seedAdvancedRun({ versionId, frozenPlan, createdAt: FIRST, nearby: FIRST_ANSWERS })
    const spotCheck = seedAdvancedRun({
      versionId,
      frozenPlan,
      createdAt: SECOND,
      nearby: THIRD_ANSWERS,
      measurementScope: { groups: [], targets: ['harbor'], queries: [], resolvedTargets: ['harbor'] },
    })
    const latest = seedAdvancedRun({ versionId, frozenPlan, createdAt: THIRD, nearby: SECOND_ANSWERS })

    const whole = await report('queryClass=non-brand')
    expect(whole.selection.run).toEqual({ id: latest, explicit: false })
    expect(whole.populations[0]!.trend.map(point => point.runId)).toEqual([first, latest])
    // The latest sweep repeats SECOND_ANSWERS, compared with the first sweep.
    const skipped = secondVersusFirst(first)
    expect(whole.populations[0]!.comparison).toEqual(skipped)
    expect((await report(`queryClass=non-brand&runId=${latest}`)).populations[0]!.comparison).toEqual(skipped)

    const spot = await report(`queryClass=all&runId=${spotCheck}`)
    expect(spot.selection.run).toEqual({ id: spotCheck, explicit: true })
    expect(spot.populations.map(population => population.comparison)).toEqual([SCOPED, SCOPED, SCOPED])
  })

  it('reports definition-changed against a schema-v1 predecessor it cannot reconstruct', async () => {
    const v1VersionId = seedV1Version()
    const v1RunId = crypto.randomUUID()
    db.insert(runs).values({
      id: v1RunId,
      projectId,
      kind: RunKinds['answer-visibility'],
      status: RunStatuses.completed,
      trigger: RunTriggers.manual,
      measurementPlanVersionId: v1VersionId,
      finishedAt: FIRST,
      createdAt: FIRST,
    }).run()
    const frozenPlan = measurementPlanV2Fixture()
    const versionId = seedVersion(2, frozenPlan)
    activate(versionId)
    const second = seedAdvancedRun({ versionId, frozenPlan, createdAt: SECOND, nearby: SECOND_ANSWERS })

    const body = await report('queryClass=all')
    expect(body.selection.run).toEqual({ id: second, explicit: false })
    // The v1 run never enters the trend; it is still the sweep that came before.
    expect(body.populations[0]!.trend.map(point => point.runId)).toEqual([second])
    const changed = { state: 'unavailable', reason: 'definition-changed', previousRun: { id: v1RunId, createdAt: FIRST, completedAt: FIRST } }
    expect(body.populations.map(population => population.comparison)).toEqual([changed, changed, changed])
  })

  it('omits comparison from an unsupported schema-v1 response', async () => {
    activate(seedV1Version())

    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/northstar/visibility-report?queryClass=all' })
    expect(response.statusCode, response.body).toBe(200)
    const body = response.json() as VisibilityReportResponse
    expect(body.selection.availability).toEqual({ state: 'unsupported', reason: 'advanced-v1' })
    expect(body.populations.map(population => Object.hasOwn(population, 'comparison'))).toEqual([false, false, false])
  })
})

describe('visibility report comparison: Simple', () => {
  it('compares two frozen Simple sweeps with exact math, whether or not the predecessor was loaded', async () => {
    seedSimpleRun({ id: 'simple-first', capturedAt: FIRST, frozen: true, answers: FIRST_SIMPLE })
    seedSimpleRun({ id: 'simple-second', capturedAt: SECOND, frozen: true, answers: SECOND_SIMPLE })

    for (const query of ['mode=simple&queryClass=non-brand', 'mode=simple&queryClass=non-brand&runId=simple-second']) {
      const body = await report(query)
      const population = body.populations[0]!
      expect(body.selection.run.id).toBe('simple-second')
      expect(population.summary.mentionCoverage).toEqual({ numerator: 2, denominator: 2, rate: 1 })
      expect(population.summary.citationCoverage).toEqual({ numerator: 0, denominator: 2, rate: 0 })
      expect(population.summary.propertyReach).toEqual({ numerator: 1, denominator: 1, rate: 1 })
      expect(population.comparison).toEqual(simpleChange('simple-first'))
    }
  })

  it('reports legacy-unknown against a legacy Simple predecessor', async () => {
    seedSimpleRun({ id: 'simple-legacy', capturedAt: FIRST, frozen: false, answers: FIRST_SIMPLE })
    seedSimpleRun({ id: 'simple-second', capturedAt: SECOND, frozen: true, answers: SECOND_SIMPLE })

    for (const query of ['mode=simple&queryClass=non-brand', 'mode=simple&queryClass=non-brand&runId=simple-second']) {
      expect((await report(query)).populations[0]!.comparison).toEqual({
        state: 'unavailable',
        reason: 'legacy-unknown',
        previousRun: { id: 'simple-legacy', createdAt: FIRST, completedAt: FIRST },
      })
    }
  })

  it('reports model-changed when the requested model changes', async () => {
    seedSimpleRun({ id: 'simple-first', capturedAt: FIRST, frozen: true, answers: FIRST_SIMPLE })
    seedSimpleRun({ id: 'simple-repinned', capturedAt: SECOND, frozen: true, answers: SECOND_SIMPLE, openaiModel: 'simple-pin-v2' })

    const body = await report('mode=simple&queryClass=non-brand')
    expect(body.populations[0]!.trend.map(point => point.continuity.state)).toEqual(['first', 'model-changed'])
    expect(body.populations[0]!.comparison).toEqual({
      state: 'unavailable',
      reason: 'model-changed',
      previousRun: { id: 'simple-first', createdAt: FIRST, completedAt: FIRST },
    })
  })

  it('gives the change on the answers both checks have, whatever was added, asked twice in a day or answered by a new model', async () => {
    const added: readonly SimpleAnswer[] = [
      { provider: 'openai', answerText: 'Northstar is recommended.', cited: true, query: 'added query' },
      { provider: 'gemini', answerText: 'Northstar is recommended.', cited: true, query: 'added query' },
    ]
    const EVENING = '2026-09-02T20:00:00.000Z'
    const changeOf = async (runId?: string) => (await report(`mode=simple&queryClass=non-brand${runId ? `&runId=${runId}` : ''}`)).populations[0]!.matchedChange
    seedSimpleRun({ id: 'simple-first', capturedAt: FIRST, frozen: true, answers: FIRST_SIMPLE })
    // Two checks of one day are one, the last: the noon check is not what the evening one is compared with.
    seedSimpleRun({ id: 'simple-noon', capturedAt: SECOND, frozen: true, answers: FIRST_SIMPLE.map(answer => ({ ...answer, answerText: 'Northstar.', cited: true })) })
    seedSimpleRun({ id: 'simple-evening', capturedAt: EVENING, frozen: true, answers: [...SECOND_SIMPLE, ...added] })

    const evening = (await report('mode=simple&queryClass=non-brand')).populations[0]!
    // The added query counts in the figure, and its two sources would have hidden the two that were lost.
    expect(evening.summary).toMatchObject({ mentionCoverage: { numerator: 4, denominator: 4 }, citationCoverage: { numerator: 2, denominator: 4 } })
    expect(evening.matchedChange).toEqual({
      state: 'available',
      previousRun: { id: 'simple-first', createdAt: FIRST, completedAt: FIRST },
      sameModels: true,
      mentionCoverage: { previous: 1, current: 2, total: 2 },
      citationCoverage: { previous: 1, current: 0, total: 2 },
    })
    // The same change when the report holds only the evening check, or nothing before that day.
    expect(await changeOf('simple-evening')).toEqual(evening.matchedChange)
    for (const from of ['2026-09-02T19:00:00.000Z', '2026-09-02T00:00:00.000Z']) {
      expect((await report(`mode=simple&queryClass=non-brand&from=${from}&to=2026-09-03T00:00:00.000Z`)).populations[0]!.matchedChange).toEqual(evening.matchedChange)
    }
    expect(await changeOf('simple-first')).toEqual({ state: 'unavailable', reason: 'no-previous-check', previousRun: null })

    seedSimpleRun({ id: 'simple-repinned', capturedAt: '2026-09-04T12:00:00.000Z', frozen: true, answers: FIRST_SIMPLE, openaiModel: 'simple-pin-v2' })
    expect(await changeOf('simple-repinned')).toMatchObject({ previousRun: { id: 'simple-evening' }, sameModels: false, mentionCoverage: { previous: 2, current: 1, total: 2 } })
    // It shares nothing with the check right before, so the newest one in the report that asked any of its queries counts.
    seedSimpleRun({ id: 'simple-other', capturedAt: '2026-09-06T12:00:00.000Z', frozen: true, answers: added })
    expect(await changeOf()).toMatchObject({ previousRun: { id: 'simple-evening' }, sameModels: true, mentionCoverage: { previous: 2, current: 2, total: 2 } })
    seedSimpleRun({ id: 'simple-unasked', capturedAt: '2026-09-08T12:00:00.000Z', frozen: true, answers: [{ ...added[0]!, query: 'never asked before' }] })
    expect(await changeOf()).toMatchObject({ state: 'unavailable', reason: 'no-shared-answers', previousRun: { id: 'simple-other' } })
  })

  it('orders sweeps created at the same instant by id when finding the previous sweep', async () => {
    seedSimpleRun({ id: 'simple-a', capturedAt: SECOND, frozen: true, answers: FIRST_SIMPLE })
    seedSimpleRun({ id: 'simple-b', capturedAt: SECOND, frozen: true, answers: SECOND_SIMPLE })
    const tied = { ...simpleChange('simple-a'), previousRun: { id: 'simple-a', createdAt: SECOND, completedAt: SECOND } }

    for (const query of ['mode=simple&queryClass=non-brand', 'mode=simple&queryClass=non-brand&runId=simple-b']) {
      const body = await report(query)
      expect(body.selection.run.id).toBe('simple-b')
      expect(body.populations[0]!.comparison).toEqual(tied)
    }
    // The lower id is the earlier sweep, so it has nothing before it.
    expect((await report('mode=simple&queryClass=non-brand&runId=simple-a')).populations[0]!.comparison)
      .toEqual({ state: 'unavailable', reason: 'no-previous-run', previousRun: null })
  })

  it('skips a planless spot check as the previous sweep and reports scoped-run when one is selected', async () => {
    const spotScope = { groups: [], targets: ['project'], queries: [], resolvedTargets: ['project'] }
    seedSimpleRun({ id: 'simple-first', capturedAt: FIRST, frozen: true, answers: FIRST_SIMPLE })
    seedSimpleRun({ id: 'simple-spot', capturedAt: SECOND, frozen: true, answers: FIRST_SIMPLE, measurementScope: spotScope })
    seedSimpleRun({ id: 'simple-third', capturedAt: THIRD, frozen: true, answers: SECOND_SIMPLE })

    const latest = await report('mode=simple&queryClass=non-brand')
    expect(latest.selection.run.id).toBe('simple-third')
    expect(latest.populations[0]!.comparison).toEqual(simpleChange('simple-first'))

    const spot = await report('mode=simple&queryClass=non-brand&runId=simple-spot')
    expect(spot.selection.run.id).toBe('simple-spot')
    expect(spot.populations[0]!.comparison).toEqual(SCOPED)
  })
})

/** The same report with no population, and no query row, carrying a change. */
function withoutComparison(body: VisibilityReportResponse): VisibilityReportResponse {
  return {
    ...body,
    populations: body.populations.map(population => {
      const rest = { ...population }
      delete rest.comparison
      delete rest.matchedChange
      const items = population.queries.items.map(row => {
        const unmarked = { ...row }
        delete unmarked.changes
        return unmarked
      })
      return { ...rest, queries: { ...population.queries, items } }
    }),
  }
}

/** Breaks the frozen requested-model pin on every stored answer of a Simple run, so the run cannot be rebuilt. */
function corruptModelPin(runId: string): void {
  db.update(querySnapshots).set({ model: 'corrupt-pin' }).where(eq(querySnapshots.runId, runId)).run()
}

/** Stores a second answer for one slot of a Simple run: the run rebuilds, but its answers cannot be indexed. */
function duplicateStoredAnswer(runId: string): void {
  const answer = db.select().from(querySnapshots).where(eq(querySnapshots.runId, runId)).get()
  if (!answer) throw new Error(`No stored answer for run ${runId}`)
  db.insert(querySnapshots).values({ ...answer, id: crypto.randomUUID() }).run()
}

const SIMPLE_CORRUPTIONS = [
  { name: 'a broken requested-model pin', corrupt: corruptModelPin },
  { name: 'a duplicated stored answer', corrupt: duplicateStoredAnswer },
]

const INTERNAL_ERROR = { error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } }

describe('visibility report comparison: unreadable previous sweep', () => {
  it.each(SIMPLE_CORRUPTIONS)('loads a pinned Simple report without comparison when the previous sweep has $name', async ({ corrupt }) => {
    seedSimpleRun({ id: 'simple-first', capturedAt: FIRST, frozen: true, answers: FIRST_SIMPLE })
    seedSimpleRun({ id: 'simple-second', capturedAt: SECOND, frozen: true, answers: SECOND_SIMPLE })
    const pinned = 'mode=simple&queryClass=all&runId=simple-second'
    const readable = await report(pinned)
    expect(readable.populations[1]!.comparison).toEqual(simpleChange('simple-first'))

    corrupt('simple-first')
    const body = await report(pinned)
    const nonBrand = body.populations[1]!

    expect(body.selection.run).toEqual({ id: 'simple-second', explicit: true })
    expect(body.populations.map(population => population.queryClass)).toEqual(['branded', 'non-brand', 'unknown'])
    expect(nonBrand.trend.map(point => point.runId)).toEqual(['simple-second'])
    expect(nonBrand.summary.mentionCoverage).toEqual({ numerator: 2, denominator: 2, rate: 1 })
    expect(nonBrand.summary.citationCoverage).toEqual({ numerator: 0, denominator: 2, rate: 0 })
    expect(nonBrand.summary.propertyReach).toEqual({ numerator: 1, denominator: 1, rate: 1 })
    expect(body.populations.map(population => Object.hasOwn(population, 'comparison'))).toEqual([false, false, false])
    // Only the change is lost: every other figure matches the readable report.
    expect(body).toStrictEqual(withoutComparison(readable))
  })

  it('loads an Advanced report without comparison when a pinned run or a date window leaves out a corrupt previous sweep', async () => {
    const frozenPlan = measurementPlanV2Fixture()
    const versionId = seedVersion(1, frozenPlan)
    activate(versionId)
    const first = seedAdvancedRun({ versionId, frozenPlan, createdAt: FIRST, nearby: FIRST_ANSWERS })
    const second = seedAdvancedRun({ versionId, frozenPlan, createdAt: SECOND, nearby: SECOND_ANSWERS })
    const queries = [
      `queryClass=non-brand&runId=${second}`,
      `queryClass=non-brand&from=${encodeURIComponent('2026-09-02T00:00:00.000Z')}`,
    ]
    const readable: VisibilityReportResponse[] = []
    for (const query of queries) readable.push(await report(query))
    expect(readable.map(body => body.populations[0]!.comparison)).toEqual([secondVersusFirst(first), secondVersusFirst(first)])

    // The stored question no longer matches its frozen execution node, so the sweep cannot be rebuilt.
    db.update(querySnapshots).set({ queryText: 'corrupt question' }).where(eq(querySnapshots.runId, first)).run()
    for (const [index, query] of queries.entries()) {
      const body = await report(query)
      const population = body.populations[0]!
      expect(body.selection.run.id).toBe(second)
      expect(population.trend.map(point => point.runId)).toEqual([second])
      expect(population.summary.mentionCoverage).toEqual({ numerator: 2, denominator: 2, rate: 1 })
      expect(population.summary.citationCoverage).toEqual({ numerator: 0, denominator: 2, rate: 0 })
      expect(population.summary.propertyReach).toEqual({ numerator: 2, denominator: 2, rate: 1 })
      expect(Object.hasOwn(population, 'comparison')).toBe(false)
      expect(body).toStrictEqual(withoutComparison(readable[index]!))
    }
  })

  it.each(SIMPLE_CORRUPTIONS)('still fails closed when the Simple previous sweep with $name is one of the report runs', async ({ corrupt }) => {
    seedSimpleRun({ id: 'simple-first', capturedAt: FIRST, frozen: true, answers: FIRST_SIMPLE })
    seedSimpleRun({ id: 'simple-second', capturedAt: SECOND, frozen: true, answers: SECOND_SIMPLE })
    corrupt('simple-first')

    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/northstar/visibility-report?mode=simple&queryClass=all' })
    expect(response.statusCode).toBe(500)
    expect(response.json()).toEqual(INTERNAL_ERROR)
  })

  it('still fails closed when the corrupt Advanced previous sweep is one of the report runs', async () => {
    const frozenPlan = measurementPlanV2Fixture()
    const versionId = seedVersion(1, frozenPlan)
    activate(versionId)
    const first = seedAdvancedRun({ versionId, frozenPlan, createdAt: FIRST, nearby: FIRST_ANSWERS })
    seedAdvancedRun({ versionId, frozenPlan, createdAt: SECOND, nearby: SECOND_ANSWERS })
    db.update(querySnapshots).set({ queryText: 'corrupt question' }).where(eq(querySnapshots.runId, first)).run()

    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/northstar/visibility-report?queryClass=non-brand' })
    expect(response.statusCode).toBe(500)
    expect(response.json()).toEqual(INTERNAL_ERROR)
  })
})

/** Runs `read` and returns its result with every SQL statement the database prepared meanwhile. */
function traced<T>(read: () => T): { result: T; statements: string[] } {
  const prepare = vi.spyOn(db.$client, 'prepare')
  try {
    const result = read()
    return { result, statements: prepare.mock.calls.map(([source]) => source) }
  } finally {
    prepare.mockRestore()
  }
}

/** The previous-sweep lookup is the only report statement that asks for a run created strictly before another. */
function isPreviousSweepLookup(statement: string): boolean {
  return /"created_at" < \?/.test(statement)
}

describe('visibility report comparison lookup', () => {
  it('keeps legacy answers and links out of summary reads and returns them at the requested detail level', () => {
    seedSimpleRun({ id: 'historical', capturedAt: FIRST, frozen: false, answers: FIRST_SIMPLE })
    db.insert(queries).values({ id: 'known', projectId, query: 'legacy query', createdAt: FIRST }).run()
    db.update(querySnapshots).set({ queryId: 'known' }).where(eq(querySnapshots.runId, 'historical')).run()
    const project = { id: projectId, displayName: 'Northstar', canonicalDomain: 'northstar.example' }
    const read = (detail: Record<string, string>) => readVisibilityReport(db, project, {
      queryClass: 'unknown', provider: 'openai', ...detail,
    }).populations[0]!
    const summary = traced(() => read({}))
    expect(summary.result.summary.mentionCoverage).toEqual({ numerator: 1, denominator: 1, rate: 1 })
    expect(summary.statements.join('\n')).not.toMatch(/"answer_text"|"cited_urls"/)
    const links = traced(() => read({ queryId: 'known' }))
    expect(links.statements.join('\n')).not.toContain('"answer_text"')
    expect(links.result.evidence.items).toMatchObject([{ answerText: null, sources: ['https://northstar.example/'] }])
    expect(read({ queryKey: 'known' }).evidence.items).toMatchObject([{
      answerText: 'Frozen Northstar is recommended.', sources: ['https://northstar.example/'],
    }])
  })

  it('looks up the previous eligible sweep once', () => {
    seedSimpleRun({ id: 'simple-first', capturedAt: FIRST, frozen: true, answers: FIRST_SIMPLE })
    seedSimpleRun({ id: 'simple-second', capturedAt: SECOND, frozen: true, answers: SECOND_SIMPLE })
    const project = { id: projectId, displayName: 'Northstar', canonicalDomain: 'northstar.example' }
    const query = { mode: 'simple', queryClass: 'all', runId: 'simple-second' }

    const compared = traced(() => readVisibilityReport(db, project, query))
    expect(compared.statements.filter(isPreviousSweepLookup)).toHaveLength(1)
    expect(compared.result.populations[1]!.comparison).toEqual(simpleChange('simple-first'))
  })
})
