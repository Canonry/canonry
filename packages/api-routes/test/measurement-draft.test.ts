import crypto from 'node:crypto'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  MEASUREMENT_GROUP_MEMBERSHIP_CSV_MAX_BYTES,
  canonicalMeasurementPlanV2,
  canonicalMeasurementPlanV2Json,
  measurementDiscoveryIdentity,
  measurementPlanV2ChecksumJson,
  measurementPlanV2Schema,
  measurementDraftApplyGroupMembershipResponseSchema,
  measurementDraftCompilePreviewResponseSchema,
  measurementDraftDiffPreviewResponseSchema,
  measurementDraftMutationResponseSchema,
  measurementDraftPreviewAssignmentsResponseSchema,
  measurementDraftPreviewGroupMembershipResponseSchema,
  measurementDraftResponseSchema,
  measurementPlanResponseSchema,
  measurementPlanVersionResponseSchema,
  measurementPlanV2PublishResponseSchema,
  measurementSetupResponseSchema,
  RunKinds,
  RunStatuses,
  RunTriggers,
  type MeasurementDraftAuthoring,
  type VisibilityReportResponse,
} from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys,
  auditLog,
  competitors,
  measurementOperationReceipts,
  measurementPlanDrafts,
  measurementPlans,
  measurementPlanVersions,
  measurementSegments,
  projects,
  queries,
  querySnapshots,
  runs,
  schedules,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { apiRoutes, type OutcomeTelemetryEvent } from '../src/index.js'
import { plansAreLabelOnlyVariants } from '../src/measurement-draft-compile.js'
import { buildMeasurementPlanV2Manifest, measurementRunExpectedSlots } from '../src/measurement-report-adapter.js'
import { hashApiKey } from '../src/auth.js'
import { sha256Hex } from '../src/measurement-draft-repo.js'
import { featureOutcomes } from './feature-outcome-capture.js'

const ROOT_KEY = 'cnry_draft_root'
const NOW = '2026-08-02T00:00:00.000Z'
const PROJECT = 'northwind'

let db: DatabaseClient
let outcomes: OutcomeTelemetryEvent[]
let app: ReturnType<typeof Fastify>
let tracked: Array<{ id: string; query: string }>
let runnableProviders: string[]

function seedKey(name: string, token: string, scopes: string[]) {
  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name,
    keyHash: hashApiKey(token),
    keyPrefix: token.slice(0, 9),
    scopes,
    projectId: null,
    createdAt: NOW,
  }).run()
}

interface RequestOptions {
  token?: string
  payload?: unknown
  ifMatch?: string
  idempotencyKey?: string
}

let idempotencyCounter = 0

function request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, options: RequestOptions = {}) {
  const headers: Record<string, string> = { authorization: `Bearer ${options.token ?? ROOT_KEY}` }
  if (options.ifMatch !== undefined) headers['if-match'] = options.ifMatch
  if (options.idempotencyKey !== undefined) headers['idempotency-key'] = options.idempotencyKey
  else if (method !== 'GET') headers['idempotency-key'] = `auto-${++idempotencyCounter}`
  return app.inject({
    method,
    url: `/api/v1/projects/${PROJECT}${url}`,
    headers,
    ...(options.payload === undefined ? {} : { payload: options.payload }),
  })
}

function action(name: string, options: RequestOptions = {}) {
  return request('POST', `/measurement-plan/draft/actions/${name}`, { payload: {}, ...options })
}

/** Starts the draft and hands back the ETag every following mutation needs. */
async function createDraft(expectedActiveRevision: number | null = null): Promise<string> {
  const created = await action('create', { payload: { expectedActiveRevision } })
  expect(created.statusCode, created.body).toBe(200)
  return created.json().etag as string
}

/** Chains actions so a test reads as a sequence rather than as ETag bookkeeping. */
class DraftSession {
  constructor(public etag: string) {}

  static async start(expectedActiveRevision: number | null = null): Promise<DraftSession> {
    return new DraftSession(await createDraft(expectedActiveRevision))
  }

  async run(name: string, payload: unknown) {
    const response = await action(name, { payload, ifMatch: this.etag })
    expect(response.statusCode, `${name}: ${response.body}`).toBe(200)
    this.etag = response.json().etag as string
    return response
  }
}

const WIDGETS_TARGET = {
  stableKey: 'widgets',
  label: 'Widgets',
  status: 'included' as const,
  aliases: ['Northwind Widgets'],
  urlMatchers: ['https://northwind.example/widgets/*'],
  source: 'manual' as const,
}

const GADGETS_TARGET = {
  stableKey: 'gadgets',
  label: 'Gadgets',
  status: 'included' as const,
  aliases: ['Northwind Gadgets'],
  urlMatchers: ['https://shop.northwind.example/gadgets/*'],
  source: 'manual' as const,
}

/** A page as a sitemap import leaves it when its name does not count as a mention yet. */
function importedPage(slug: string, label: string) {
  return {
    stableKey: slug,
    label,
    status: 'included' as const,
    aliases: [],
    urlMatchers: [`https://northwind.example/services/${slug}`],
    source: 'sitemap' as const,
    discoveryIdentity: measurementDiscoveryIdentity({ host: 'northwind.example', pathTemplate: '/services/{slug}', slug }),
  }
}

function queryId(text: string): string {
  const found = tracked.find(query => query.query === text)
  if (!found) throw new Error(`test query "${text}" was not seeded`)
  return found.id
}

/** A draft with one included Target and both of its questions classified. */
async function readyDraft(): Promise<DraftSession> {
  const session = await DraftSession.start()
  await session.run('upsert-target', { target: WIDGETS_TARGET })
  await session.run('apply-assignments', {
    targetKey: 'widgets',
    queryIds: [queryId('best widget supplier'), queryId('northwind widget reviews')],
  })
  return session
}

beforeAll(async () => {
  db = createTestDatabase()
  db.insert(projects).values({
    id: 'prj_northwind',
    name: PROJECT,
    displayName: 'Northwind',
    canonicalDomain: 'northwind.example',
    ownedDomains: ['shop.northwind.example'],
    country: 'US',
    language: 'en',
    providers: ['openai', 'gemini'],
    providerModels: { openai: 'gpt-test', gemini: 'gemini-test' },
    locations: [{ label: 'nyc', city: 'New York', region: 'NY', country: 'US' }],
    defaultLocation: 'nyc',
    createdAt: NOW,
    updatedAt: NOW,
  }).run()
  for (const text of ['best widget supplier', 'northwind widget reviews', 'widget delivery times']) {
    db.insert(queries).values({
      id: crypto.randomUUID(),
      projectId: 'prj_northwind',
      query: text,
      createdAt: NOW,
    }).run()
  }
  tracked = db.select({ id: queries.id, query: queries.query }).from(queries).all()

  app = Fastify()
  app.register(apiRoutes, { db, getRunnableProviderNames: () => runnableProviders, onOutcome: (event: OutcomeTelemetryEvent) => { outcomes.push(event) } })
  await app.ready()
})

beforeEach(() => {
  db.$client.exec('SAVEPOINT draft_fixture')
  // A new principal isolates each preview rate-limit budget on the shared server.
  seedKey('root', ROOT_KEY, ['*'])
  runnableProviders = ['gemini', 'openai']
  outcomes = []
})
afterEach(() => { db.$client.exec('ROLLBACK TO draft_fixture; RELEASE draft_fixture') })
afterAll(async () => {
  await app.close()
  db.$client.close()
})

describe('measurement draft lifecycle', () => {
  it('seeds one draft from project defaults, refuses a second and clears it on discard', async () => {
    const empty = await request('GET', '/measurement-plan/draft')
    expect(empty.statusCode).toBe(200)
    expect(measurementDraftResponseSchema.safeParse(empty.json()).success).toBe(true)
    expect(empty.json()).toEqual({ draft: null, etag: null })

    const created = await action('create', { payload: { expectedActiveRevision: null } })
    expect(created.statusCode, created.body).toBe(200)
    expect(measurementDraftMutationResponseSchema.safeParse(created.json()).success).toBe(true)
    expect(created.json()).toMatchObject({
      etag: '"mpd_1"',
      changed: true,
      counts: { targets: 0, includedTargets: 0, assignments: 0, unclassifiedAssignments: 0, groups: 0, competitors: 0 },
    })
    expect(created.headers.etag).toBe('"mpd_1"')

    const loaded = await request('GET', '/measurement-plan/draft')
    const saved = loaded.json()
    expect(measurementDraftResponseSchema.safeParse(saved).success).toBe(true)
    expect(saved.draft).toMatchObject({
      projectId: 'prj_northwind',
      schemaVersion: 2,
      baseActiveVersionId: null,
      baseActiveRevision: null,
      authoring: { targets: [], assignments: [], groups: [] },
    })
    expect(saved.draft.authoring.defaultContext).toEqual({
      providers: ['gemini', 'openai'],
      models: { gemini: 'gemini-test', openai: 'gpt-test' },
      locations: ['nyc'],
    })

    const second = await action('create', { payload: { expectedActiveRevision: null } })
    expect(second.statusCode).toBe(409)
    expect(second.json()).toMatchObject({ error: { code: 'ALREADY_EXISTS' } })
    expect(db.select().from(measurementPlanDrafts).all()).toHaveLength(1)

    const discarded = await action('discard', { ifMatch: saved.etag })
    expect(discarded.statusCode, discarded.body).toBe(200)
    expect(discarded.json()).toMatchObject({ discarded: true })
    expect((await request('GET', '/measurement-plan/draft')).json()).toEqual({ draft: null, etag: null })
  })

  it('freezes the runnable provider roster when the project uses all configured providers', async () => {
    db.update(projects).set({
      providers: [],
      providerModels: { gemini: 'gemini-test', openai: 'gpt-test', perplexity: 'sonar-test' },
    }).where(eq(projects.id, 'prj_northwind')).run()
    runnableProviders = ['perplexity', ' GEMINI ', 'gemini']

    await createDraft()
    runnableProviders = ['openai']

    const loaded = await request('GET', '/measurement-plan/draft')
    expect(loaded.json().draft.authoring.defaultContext).toEqual({
      providers: ['gemini', 'perplexity'],
      models: { gemini: 'gemini-test', perplexity: 'sonar-test' },
      locations: ['nyc'],
    })
  })
})

describe('measurement draft Property names', () => {
  it('saves the names an operator gives and returns advice on the risky ones without refusing them', async () => {
    const etag = await createDraft()
    const target = {
      ...WIDGETS_TARGET,
      aliases: ['Northwind Widgets', 'Elm Court', 'NW'],
      identityAliases: ['Northwind Widgets Larkfield', 'Larkfield Commons'],
    }
    const response = await action('upsert-target', { payload: { target }, ifMatch: etag })
    expect(response.statusCode, response.body).toBe(200)
    // The project's brand is "Northwind": "Elm Court" lacks it, "NW" is under
    // the name floor, and "Larkfield Commons" contains no stored name.
    expect(response.json()).toMatchObject({
      changed: true,
      warnings: [
        { code: 'target-name-without-brand', path: ['target', 'aliases', 1], message: '"Elm Court" does not include your brand name, so answers about other places with this name can count for this Property.' },
        { code: 'target-name-short', path: ['target', 'aliases', 2], message: '"NW" is too short to match safely. A name needs at least 4 letters or numbers, or it can match unrelated words in an answer.' },
        { code: 'target-qualified-name-without-name', path: ['target', 'identityAliases', 1], message: '"Larkfield Commons" must include one of this Property\'s names plus more words, such as a street or city. Publishing is refused until it does.' },
      ],
    })
    const authoring = JSON.parse(db.select().from(measurementPlanDrafts).get()!.authoringJson)
    expect(authoring.targets[0]).toMatchObject({ aliases: target.aliases, identityAliases: target.identityAliases })
  })

  it('returns no advice for names that carry the brand', async () => {
    const etag = await createDraft()
    const response = await action('upsert-target', { payload: { target: WIDGETS_TARGET }, ifMatch: etag })
    expect(response.json()).toMatchObject({ changed: true, warnings: [] })
  })

  it('counts the own names someone confirms, for a mention and for the class the rule gives a query', async () => {
    const session = await DraftSession.start()
    for (const target of [importedPage('delivery', 'Widget Delivery'), importedPage('supplier', 'Best Widget Supplier'), importedPage('inn', 'Inn'), WIDGETS_TARGET]) {
      await session.run('upsert-target', { target })
    }
    const queryIds = [queryId('widget delivery times'), queryId('best widget supplier')]
    await session.run('apply-assignments', { targetKeys: ['delivery', 'supplier'], queryIds })
    await session.run('classify-assignments', { queryClass: 'non-brand', assignments: [{ targetKey: 'supplier', queryId: queryIds[1] }] })

    const saved = async () => {
      const { authoring } = (await request('GET', '/measurement-plan/draft')).json().draft as { authoring: MeasurementDraftAuthoring }
      return {
        names: Object.fromEntries(authoring.targets.map(target => [target.stableKey, target.aliases])),
        classes: authoring.assignments.map(assignment => `${assignment.targetKey}: ${assignment.queryClass} by ${assignment.classificationSource}`),
      }
    }
    // "widget delivery times" says nothing about Northwind while "Widget Delivery" is only what the page address says.
    expect((await saved()).classes).toEqual([
      'delivery: non-brand by rule', 'delivery: non-brand by rule', 'supplier: non-brand by rule', 'supplier: non-brand by operator',
    ])

    const confirmed = await session.run('confirm-target-names', { targetKeys: ['delivery', 'supplier', 'inn', 'delivery'] })
    expect(confirmed.json()).toMatchObject({
      changed: true,
      warnings: [{ code: 'target-name-short', path: ['targets', 'inn', 'aliases'] }],
    })
    expect(await saved()).toEqual({
      names: { delivery: ['Widget Delivery'], supplier: ['Best Widget Supplier'], inn: [], widgets: ['Northwind Widgets'] },
      classes: ['delivery: branded by rule', 'delivery: non-brand by rule', 'supplier: non-brand by rule', 'supplier: non-brand by operator'],
    })
    const checks = (await action('compile-preview')).json().checks as Array<{ ruleId: string; path: unknown[] }>
    expect(checks.filter(check => check.path[2] === 'aliases').map(check => check.ruleId)).toEqual(['target-without-aliases'])

    // Its own name joins the names a Property has, and once is enough.
    await session.run('confirm-target-names', { targetKeys: ['widgets'] })
    expect((await saved()).names.widgets).toEqual(['Northwind Widgets', 'Widgets'])
    expect((await session.run('confirm-target-names', { targetKeys: ['widgets', 'delivery'] })).json()).toMatchObject({ changed: false, warnings: [] })

    // Without its name again, "widget delivery times" is about any delivery, whatever other name the page has.
    for (const aliases of [['Northwind Express'], []]) {
      await session.run('upsert-target', { target: { ...importedPage('delivery', 'Widget Delivery'), aliases } })
      expect((await saved()).classes[0]).toBe('delivery: non-brand by rule')
    }

    const unknown = await action('confirm-target-names', { payload: { targetKeys: ['delivery', 'gone'] }, ifMatch: session.etag })
    expect(unknown.statusCode).toBe(404)
    expect((await saved()).names.delivery).toEqual([])
  })

  it('counts a new name with the brand at once for a Property that waits for one, as an import does', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: importedPage('delivery', 'Widget Delivery') })
    await session.run('upsert-target', { target: GADGETS_TARGET })
    const rename = async (targetKey: string, label: string) => {
      await session.run('rename-target', { targetKey, label })
      const { authoring } = (await request('GET', '/measurement-plan/draft')).json().draft as { authoring: MeasurementDraftAuthoring }
      const target = authoring.targets.find(candidate => candidate.stableKey === targetKey)!
      return [target.label, ...target.aliases]
    }
    expect(await rename('delivery', 'Express Delivery')).toEqual(['Express Delivery'])
    expect(await rename('delivery', 'Northwind Delivery')).toEqual(['Northwind Delivery', 'Northwind Delivery'])
    // From here on the new name is a display name only, as for any Property with names.
    expect(await rename('delivery', 'Delivery')).toEqual(['Delivery', 'Northwind Delivery'])
    expect(await rename('gadgets', 'Northwind Tools')).toEqual(['Northwind Tools', 'Northwind Gadgets'])
  })

  // "n w" alone is no brand in a query. Only the Property's whole name makes this one branded.
  it('asks the class rule again when a new name begins to count', async () => {
    db.update(projects).set({ displayName: 'N&W' }).where(eq(projects.id, 'prj_northwind')).run()
    db.insert(queries).values({ id: 'qry_hours', projectId: 'prj_northwind', query: 'n w widget delivery hours', createdAt: NOW }).run()
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: importedPage('delivery', 'Widget Delivery') })
    await session.run('apply-assignments', { targetKey: 'delivery', queryIds: ['qry_hours'] })
    const classes = async () => {
      const { authoring } = (await request('GET', '/measurement-plan/draft')).json().draft as { authoring: MeasurementDraftAuthoring }
      return authoring.assignments.map(assignment => assignment.queryClass)
    }
    expect(await classes()).toEqual(['non-brand'])
    await session.run('rename-target', { targetKey: 'delivery', label: 'N W Widget Delivery' })
    expect(await classes()).toEqual(['branded'])
  })
})

describe('measurement draft preconditions', () => {
  it('refuses a mutation with no If-Match and one with a stale If-Match, writing nothing either way', async () => {
    const etag = await createDraft()
    const target = {
      stableKey: 'widgets',
      label: 'Widgets',
      status: 'included',
      aliases: ['Northwind Widgets'],
      urlMatchers: ['https://northwind.example/widgets/*'],
      source: 'manual',
    }

    const before = db.select().from(measurementPlanDrafts).get()!
    const missing = await action('upsert-target', { payload: { target } })
    expect(missing.statusCode).toBe(428)
    expect(missing.json()).toMatchObject({ error: { code: 'MEASUREMENT_DRAFT_ETAG_REQUIRED' } })

    const stale = await action('upsert-target', { payload: { target }, ifMatch: '"mpd_99"' })
    expect(stale.statusCode).toBe(412)
    expect(stale.json()).toMatchObject({
      error: { code: 'MEASUREMENT_DRAFT_ETAG_STALE', details: { expectedEtag: '"mpd_99"', actualEtag: '"mpd_1"' } },
    })

    // A refused precondition writes nothing at all: not the authoring, not the
    // counter, not the timestamp, and not an idempotency receipt.
    expect(db.select().from(measurementPlanDrafts).get()).toEqual(before)
    expect(db.select().from(measurementOperationReceipts)
      .where(eq(measurementOperationReceipts.operation, 'upsert-target')).all()).toEqual([])

    const accepted = await action('upsert-target', { payload: { target }, ifMatch: etag })
    expect(accepted.statusCode, accepted.body).toBe(200)
    expect(accepted.json()).toMatchObject({ etag: '"mpd_2"', changed: true, counts: { targets: 1, includedTargets: 1 } })
  })

  it('advances the ETag on every mutation and never repeats one when content returns to a previous value', async () => {
    let etag = await createDraft()
    const target = {
      stableKey: 'widgets',
      label: 'Widgets',
      status: 'included' as const,
      aliases: ['Northwind Widgets'],
      urlMatchers: ['https://northwind.example/widgets/*'],
      source: 'manual' as const,
    }
    etag = (await action('upsert-target', { payload: { target }, ifMatch: etag })).json().etag

    const renamed = await action('rename-target', { payload: { targetKey: 'widgets', label: 'Widget range' }, ifMatch: etag })
    expect(renamed.json().etag).toBe('"mpd_3"')

    // Content is byte-identical to the mpd_2 state, so a content hash would
    // hand back "mpd_2" and let a stale writer win. The counter must not.
    const restored = await action('rename-target', { payload: { targetKey: 'widgets', label: 'Widgets' }, ifMatch: renamed.json().etag })
    expect(restored.json().etag).toBe('"mpd_4"')

    const authoring = JSON.parse(db.select().from(measurementPlanDrafts).get()!.authoringJson)
    expect(authoring.targets[0].label).toBe('Widgets')
    expect(db.select().from(measurementPlanDrafts).get()!.etagVersion).toBe(4)
  })
})

describe('measurement draft idempotency', () => {
  it('replays a repeated key, refuses the same key with different content, and requires one at all', async () => {
    const noKey = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/${PROJECT}/measurement-plan/draft/actions/create`,
      headers: { authorization: `Bearer ${ROOT_KEY}` },
      payload: { expectedActiveRevision: null },
    })
    expect(noKey.statusCode).toBe(400)
    expect(noKey.json()).toMatchObject({ error: { code: 'MEASUREMENT_IDEMPOTENCY_KEY_REQUIRED' } })

    const first = await action('create', { payload: { expectedActiveRevision: null }, idempotencyKey: 'k1' })
    expect(first.statusCode).toBe(200)

    const replay = await action('create', { payload: { expectedActiveRevision: null }, idempotencyKey: 'k1' })
    expect(replay.statusCode).toBe(200)
    expect(replay.json()).toEqual(first.json())
    expect(db.select().from(measurementPlanDrafts).all()).toHaveLength(1)

    const conflict = await action('create', { payload: { expectedActiveRevision: 3 }, idempotencyKey: 'k1' })
    expect(conflict.statusCode).toBe(409)
    expect(conflict.json()).toMatchObject({ error: { code: 'MEASUREMENT_IDEMPOTENCY_KEY_CONFLICT' } })
  })

  it('replays a stored response even after the ETag has moved on', async () => {
    const etag = await createDraft()
    const payload = { targetKey: 'widgets', label: 'Widgets' }
    await action('upsert-target', {
      payload: {
        target: {
          stableKey: 'widgets',
          label: 'Widget range',
          status: 'included',
          aliases: [],
          urlMatchers: ['northwind.example'],
          source: 'manual',
        },
      },
      ifMatch: etag,
    })
    const renamed = await action('rename-target', { payload, ifMatch: '"mpd_2"', idempotencyKey: 'rename-1' })
    expect(renamed.statusCode, renamed.body).toBe(200)

    // The retry carries the ETag it had when it first sent, which is now
    // stale. A lost response must still be recoverable, so the receipt wins.
    const retry = await action('rename-target', { payload, ifMatch: '"mpd_2"', idempotencyKey: 'rename-1' })
    expect(retry.statusCode).toBe(200)
    expect(retry.json()).toEqual(renamed.json())
    expect(db.select().from(measurementPlanDrafts).get()!.etagVersion).toBe(3)
  })

  it('accepts only one same-ETag writer and replays the winner without a second write', async () => {
    const etag = await createDraft()
    const leftPayload = { target: WIDGETS_TARGET }
    const rightPayload = { target: GADGETS_TARGET }
    const [left, right] = await Promise.all([
      action('upsert-target', { payload: leftPayload, ifMatch: etag, idempotencyKey: 'concurrent-left' }),
      action('upsert-target', { payload: rightPayload, ifMatch: etag, idempotencyKey: 'concurrent-right' }),
    ])
    expect([left.statusCode, right.statusCode].sort()).toEqual([200, 412])

    const winner = left.statusCode === 200
      ? { response: left, payload: leftPayload, key: 'concurrent-left' }
      : { response: right, payload: rightPayload, key: 'concurrent-right' }
    const replay = await action('upsert-target', {
      payload: winner.payload,
      ifMatch: etag,
      idempotencyKey: winner.key,
    })
    expect(replay.statusCode, replay.body).toBe(200)
    expect(replay.json()).toEqual(winner.response.json())
    expect(db.select().from(measurementPlanDrafts).get()!.etagVersion).toBe(2)
    expect(db.select().from(auditLog).where(eq(auditLog.action, 'measurement-draft.upsert-target')).all()).toHaveLength(1)
  })
})

describe('measurement draft typed actions', () => {
  it('proposes a class by rule and never lets a later proposal overwrite the operator', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: WIDGETS_TARGET })
    const branded = queryId('northwind widget reviews')
    const nonBrand = queryId('best widget supplier')

    await session.run('apply-assignments', { targetKey: 'widgets', queryIds: [branded, nonBrand] })
    const proposed = await request('GET', '/measurement-plan/draft/assignments')
    expect(proposed.json().items).toEqual(expect.arrayContaining([
      { targetKey: 'widgets', queryId: branded, queryClass: 'branded', classificationSource: 'rule' },
      { targetKey: 'widgets', queryId: nonBrand, queryClass: 'non-brand', classificationSource: 'rule' },
    ]))

    // The operator overrules the rule: this question is Branded for THIS Target.
    await session.run('classify-assignments', {
      queryClass: 'branded',
      assignments: [{ targetKey: 'widgets', queryId: nonBrand }],
    })
    const reapplied = await session.run('apply-assignments', { targetKey: 'widgets', queryIds: [branded, nonBrand] })
    expect(reapplied.json().changed).toBe(false)

    const settled = await request('GET', '/measurement-plan/draft/assignments')
    expect(settled.json().items).toEqual(expect.arrayContaining([
      { targetKey: 'widgets', queryId: nonBrand, queryClass: 'branded', classificationSource: 'operator' },
    ]))
  })

  it('applies and removes one query selection across multiple Targets in one mutation', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: WIDGETS_TARGET })
    await session.run('upsert-target', { target: GADGETS_TARGET })
    const beforeApply = Number(session.etag.match(/\d+/)?.[0])
    const queryIds = [queryId('best widget supplier'), queryId('widget delivery times')]

    const refused = await action('apply-assignments', {
      payload: { targetKeys: ['widgets', 'missing-property'], queryIds },
      ifMatch: session.etag,
    })
    expect(refused.statusCode).toBe(404)
    expect((await request('GET', '/measurement-plan/draft/assignments')).json().items).toEqual([])

    await session.run('apply-assignments', {
      targetKeys: ['widgets', 'gadgets', 'widgets'],
      queryIds,
    })
    expect(Number(session.etag.match(/\d+/)?.[0])).toBe(beforeApply + 1)
    expect((await request('GET', '/measurement-plan/draft/assignments')).json().items)
      .toEqual(expect.arrayContaining([
        { targetKey: 'widgets', queryId: queryIds[0], queryClass: 'non-brand', classificationSource: 'rule' },
        { targetKey: 'widgets', queryId: queryIds[1], queryClass: 'non-brand', classificationSource: 'rule' },
        { targetKey: 'gadgets', queryId: queryIds[0], queryClass: 'non-brand', classificationSource: 'rule' },
        { targetKey: 'gadgets', queryId: queryIds[1], queryClass: 'non-brand', classificationSource: 'rule' },
      ]))

    const beforeRemove = Number(session.etag.match(/\d+/)?.[0])
    await session.run('remove-assignment', {
      targetKeys: ['widgets', 'gadgets'],
      queryId: queryIds[0],
    })
    expect(Number(session.etag.match(/\d+/)?.[0])).toBe(beforeRemove + 1)
    const remaining = (await request('GET', '/measurement-plan/draft/assignments')).json().items
    expect(remaining).toHaveLength(2)
    expect(remaining.map((entry: { queryId: string }) => entry.queryId)).toEqual([queryIds[1], queryIds[1]])
  })

  it('replaces all prior Properties for the named questions while leaving other questions intact', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: WIDGETS_TARGET })
    await session.run('upsert-target', { target: GADGETS_TARGET })
    const market = queryId('best widget supplier')
    const delivery = queryId('widget delivery times')
    await session.run('apply-assignments', {
      targetKeys: ['widgets', 'gadgets'],
      queryIds: [market, delivery],
    })

    await session.run('replace-assignments', {
      targetKeys: ['gadgets'],
      queryIds: [market],
    })

    expect((await request('GET', '/measurement-plan/draft/assignments')).json().items
      .map((entry: { targetKey: string; queryId: string }) => `${entry.targetKey}/${entry.queryId}`).sort())
      .toEqual([
        `gadgets/${delivery}`,
        `gadgets/${market}`,
        `widgets/${delivery}`,
      ].sort())
  })

  it('keeps the surviving key, its assignments and its group membership across a merge', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: WIDGETS_TARGET })
    await session.run('upsert-target', { target: GADGETS_TARGET })
    await session.run('apply-assignments', { targetKey: 'widgets', queryIds: [queryId('best widget supplier')] })
    await session.run('apply-assignments', { targetKey: 'gadgets', queryIds: [queryId('widget delivery times')] })
    await session.run('upsert-group', { group: { stableKey: 'catalog', label: 'Catalog', targetKeys: ['widgets', 'gadgets'] } })

    await session.run('merge-targets', { targetKey: 'widgets', mergedKeys: ['gadgets'] })
    const draft = (await request('GET', '/measurement-plan/draft')).json().draft
    expect(draft.authoring.targets.map((target: { stableKey: string }) => target.stableKey)).toEqual(['widgets'])
    expect(draft.authoring.targets[0].aliases).toEqual(expect.arrayContaining(['Northwind Widgets', 'Northwind Gadgets']))
    expect(draft.authoring.assignments.map((assignment: { targetKey: string }) => assignment.targetKey)).toEqual(['widgets', 'widgets'])
    expect(draft.authoring.groups[0].targetKeys).toEqual(['widgets'])
  })

  it('preserves the key, assignments and membership across a rebind, and replaces the stale matcher', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', {
      target: { ...WIDGETS_TARGET, urlMatchers: ['https://northwind.example/widgets'], discoveredUrl: 'https://northwind.example/widgets' },
    })
    await session.run('apply-assignments', { targetKey: 'widgets', queryIds: [queryId('best widget supplier')] })
    await session.run('upsert-group', { group: { stableKey: 'catalog', label: 'Catalog', targetKeys: ['widgets'] } })

    await session.run('rebind-target', {
      targetKey: 'widgets',
      discoveryIdentity: 'northwind.example|/catalog/widgets',
      discoveredUrl: 'https://northwind.example/catalog/widgets',
    })
    const draft = (await request('GET', '/measurement-plan/draft')).json().draft
    expect(draft.authoring.targets[0]).toMatchObject({
      stableKey: 'widgets',
      urlMatchers: ['https://northwind.example/catalog/widgets'],
      discoveryIdentity: 'northwind.example|/catalog/widgets',
    })
    expect(draft.authoring.assignments).toHaveLength(1)
    expect(draft.authoring.groups[0].targetKeys).toEqual(['widgets'])
  })

  it('removes an assignment without deleting the project query behind it', async () => {
    const session = await readyDraft()
    const before = db.select().from(queries).all().length
    await session.run('remove-assignment', { targetKey: 'widgets', queryId: queryId('best widget supplier') })
    expect(db.select().from(queries).all()).toHaveLength(before)

    await session.run('clear-assignments', { targetKey: 'widgets' })
    expect(db.select().from(queries).all()).toHaveLength(before)
    expect((await request('GET', '/measurement-plan/draft')).json().draft.authoring.assignments).toEqual([])
  })

  it('rejects a group payload that carries queries or execution context', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: WIDGETS_TARGET })
    const rejected = await action('upsert-group', {
      payload: { group: { stableKey: 'catalog', label: 'Catalog', targetKeys: ['widgets'], providers: ['openai'] } },
      ifMatch: session.etag,
    })
    expect(rejected.statusCode).toBe(400)
    expect(rejected.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  })

  it('warns rather than silently dropping the work when an excluded Target still has assignments', async () => {
    const session = await readyDraft()
    const excluded = await session.run('exclude-target', { targetKey: 'widgets' })
    expect(excluded.json().warnings).toEqual([expect.objectContaining({ code: 'excluded-target-has-assignments' })])
    expect(excluded.json().counts).toMatchObject({ targets: 1, includedTargets: 0, assignments: 2 })
  })

  it('can exclude one Target and atomically unlink only its assignments and group memberships', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: WIDGETS_TARGET })
    await session.run('upsert-target', { target: GADGETS_TARGET })
    await session.run('apply-assignments', {
      targetKeys: ['widgets', 'gadgets'],
      queryIds: [queryId('best widget supplier'), queryId('widget delivery times')],
    })
    await session.run('upsert-group', {
      group: { stableKey: 'catalog', label: 'Catalog', targetKeys: ['widgets', 'gadgets'] },
    })
    await session.run('upsert-group', {
      group: { stableKey: 'widgets-only', label: 'Widgets only', targetKeys: ['widgets'] },
    })
    await session.run('upsert-competitor', {
      groupKey: 'catalog',
      competitor: { stableKey: 'contoso', label: 'Contoso', domain: 'contoso.example', aliases: ['Contoso'] },
    })
    const before = Number(session.etag.match(/\d+/)?.[0])
    const queryCount = db.select().from(queries).all().length

    const excluded = await session.run('exclude-target', {
      targetKey: 'widgets',
      cleanup: 'assignments-and-group-memberships',
    })

    expect(Number(session.etag.match(/\d+/)?.[0])).toBe(before + 1)
    expect(excluded.json().warnings).toEqual([])
    const authoring = (await request('GET', '/measurement-plan/draft')).json().draft.authoring
    expect(authoring.targets).toEqual(expect.arrayContaining([
      expect.objectContaining({ stableKey: 'widgets', status: 'excluded' }),
      expect.objectContaining({ stableKey: 'gadgets', status: 'included' }),
    ]))
    expect(authoring.assignments).toHaveLength(2)
    expect(new Set(authoring.assignments.map((assignment: { targetKey: string }) => assignment.targetKey)))
      .toEqual(new Set(['gadgets']))
    expect(authoring.groups).toEqual([
      expect.objectContaining({
        stableKey: 'catalog',
        targetKeys: ['gadgets'],
        competitors: [expect.objectContaining({ stableKey: 'contoso' })],
      }),
      expect.objectContaining({ stableKey: 'widgets-only', targetKeys: [], competitors: [] }),
    ])
    expect(db.select().from(queries).all()).toHaveLength(queryCount)

    const settledEtag = session.etag
    const repeated = await session.run('exclude-target', {
      targetKey: 'widgets',
      cleanup: 'assignments-and-group-memberships',
    })
    expect(repeated.json().changed).toBe(false)
    expect(session.etag).toBe(settledEtag)

    await session.run('upsert-target', { target: WIDGETS_TARGET })
    const restored = (await request('GET', '/measurement-plan/draft')).json().draft.authoring
    expect(restored.assignments).toHaveLength(2)
    expect(restored.groups.map((group: { targetKeys: string[] }) => group.targetKeys)).toEqual([['gadgets'], []])
  })

  it('replaces a complete group and competitor list in one ETag mutation', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: WIDGETS_TARGET })
    await session.run('upsert-target', { target: GADGETS_TARGET })
    await session.run('upsert-group', {
      group: { stableKey: 'catalog', label: 'Old catalog', targetKeys: ['widgets'] },
    })
    await session.run('upsert-competitor', {
      groupKey: 'catalog',
      competitor: { stableKey: 'legacy', label: 'Legacy', domain: 'legacy.example', aliases: [] },
    })
    await session.run('upsert-group', {
      group: { stableKey: 'catalog', label: 'Renamed catalog', targetKeys: ['widgets', 'gadgets'] },
    })
    expect((await request('GET', '/measurement-plan/draft')).json().draft.authoring.groups[0].competitors)
      .toEqual([expect.objectContaining({ stableKey: 'legacy' })])
    const before = Number(session.etag.match(/\d+/)?.[0])
    const staleEtag = session.etag
    const group = {
      stableKey: 'catalog',
      label: 'Product catalog',
      targetKeys: ['widgets', 'gadgets'],
      competitors: [
        { stableKey: 'contoso', label: 'Contoso', domain: 'contoso.example', aliases: ['Contoso'] },
        { stableKey: 'fabrikam', label: 'Fabrikam', domain: 'fabrikam.example', aliases: ['Fabrikam'] },
      ],
    }

    await session.run('upsert-group', { group })

    expect(Number(session.etag.match(/\d+/)?.[0])).toBe(before + 1)
    expect((await request('GET', '/measurement-plan/draft')).json().draft.authoring.groups).toEqual([group])

    const stale = await action('upsert-group', {
      ifMatch: staleEtag,
      payload: { group: { ...group, competitors: [] } },
    })
    expect(stale.statusCode).toBe(412)
    expect((await request('GET', '/measurement-plan/draft')).json()).toMatchObject({
      etag: session.etag,
      draft: { authoring: { groups: [group] } },
    })

    await session.run('upsert-group', { group: { ...group, competitors: [] } })
    expect((await request('GET', '/measurement-plan/draft')).json().draft.authoring.groups[0].competitors).toEqual([])

    const validEtag = session.etag
    const invalid = await action('upsert-group', {
      ifMatch: validEtag,
      payload: { group: { ...group, competitors: [{ ...group.competitors[0], domain: 'not a host' }] } },
    })
    expect(invalid.statusCode).toBe(400)
    expect((await request('GET', '/measurement-plan/draft')).json()).toMatchObject({
      etag: validEtag,
      draft: { authoring: { groups: [{ ...group, competitors: [] }] } },
    })
  })
})

describe('measurement draft previews', () => {
  it('previews and atomically applies reviewed CSV group membership', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: WIDGETS_TARGET })
    await session.run('upsert-target', { target: GADGETS_TARGET })
    const csv = 'property,group\nWidgets,Dallas\nGadgets,Dallas'
    const before = db.select().from(measurementPlanDrafts).get()!

    const preview = await request('POST', '/measurement-plan/draft/actions/preview-group-membership', {
      payload: { csv },
    })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(measurementDraftPreviewGroupMembershipResponseSchema.safeParse(preview.json()).success).toBe(true)
    expect(preview.json()).toMatchObject({
      draftEtag: session.etag,
      counts: { matchedRows: 2, groupsReady: 1, needsAttention: 0, addedMemberships: 2 },
      rows: [
        { dataRow: 1, status: 'matched', targetKey: 'widgets', groupKey: 'group-dallas' },
        { dataRow: 2, status: 'matched', targetKey: 'gadgets', groupKey: 'group-dallas' },
      ],
    })
    expect(db.select().from(measurementPlanDrafts).get()).toEqual(before)

    const applied = await action('apply-group-membership', {
      ifMatch: session.etag,
      payload: {
        csv,
        sourceChecksum: preview.json().sourceChecksum,
        previewChecksum: preview.json().previewChecksum,
        acceptedRows: [1, 2],
      },
    })
    expect(applied.statusCode, applied.body).toBe(200)
    expect(measurementDraftApplyGroupMembershipResponseSchema.safeParse(applied.json()).success).toBe(true)
    expect(applied.json()).toMatchObject({
      changed: true,
      appliedRows: 2,
      addedMemberships: 2,
      unchangedMemberships: 0,
      counts: { groups: 1 },
    })
    expect((await request('GET', '/measurement-plan/draft')).json().draft.authoring.groups).toEqual([{
      stableKey: 'group-dallas',
      label: 'Dallas',
      targetKeys: ['widgets', 'gadgets'],
      competitors: [],
    }])
  })

  it('rejects stale CSV previews and oversized CSV fields without changing the draft', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: WIDGETS_TARGET })
    const csv = 'property,group\nWidgets,Dallas'
    const preview = await request('POST', '/measurement-plan/draft/actions/preview-group-membership', {
      payload: { csv },
    })
    const before = db.select().from(measurementPlanDrafts).get()!
    const stale = await action('apply-group-membership', {
      ifMatch: session.etag,
      payload: {
        csv,
        sourceChecksum: preview.json().sourceChecksum,
        previewChecksum: '0'.repeat(64),
        acceptedRows: [1],
      },
    })
    expect(stale.statusCode, stale.body).toBe(409)
    expect(stale.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', details: { importCode: 'preview-checksum-mismatch' } } })
    expect(db.select().from(measurementPlanDrafts).get()).toEqual(before)

    const tooLarge = await request('POST', '/measurement-plan/draft/actions/preview-group-membership', {
      payload: { csv: `property,group\n${'a'.repeat(MEASUREMENT_GROUP_MEMBERSHIP_CSV_MAX_BYTES)},Dallas` },
    })
    expect(tooLarge.statusCode, tooLarge.body).toBe(413)
    expect(db.select().from(measurementPlanDrafts).get()).toEqual(before)
  })

  it('rate-limits each expensive preview per authenticated caller', async () => {
    await readyDraft()
    const assignmentPayload = {
      targetKeys: ['widgets'],
      queryIds: [queryId('widget delivery times')],
    }
    const groupPayload = { csv: 'property,group\nWidgets,Dallas' }

    for (let index = 0; index < 30; index += 1) {
      const response = await request('POST', '/measurement-plan/draft/actions/preview-assignments', {
        payload: assignmentPayload,
      })
      expect(response.statusCode, response.body).toBe(200)
    }

    const limited = await request('POST', '/measurement-plan/draft/actions/preview-assignments', {
      payload: assignmentPayload,
    })
    expect(limited.statusCode, limited.body).toBe(429)
    expect(limited.headers['retry-after']).toBeDefined()
    expect(limited.json()).toMatchObject({ error: { code: 'QUOTA_EXCEEDED' } })

    for (let index = 0; index < 30; index += 1) {
      const response = await request('POST', '/measurement-plan/draft/actions/preview-group-membership', {
        payload: groupPayload,
      })
      expect(response.statusCode, response.body).toBe(200)
    }
    const groupLimited = await request('POST', '/measurement-plan/draft/actions/preview-group-membership', {
      payload: groupPayload,
    })
    expect(groupLimited.statusCode, groupLimited.body).toBe(429)
    expect(groupLimited.headers['retry-after']).toBeDefined()

    const secondKey = 'cnry_draft_second'
    seedKey('second', secondKey, ['*'])
    const independent = await request('POST', '/measurement-plan/draft/actions/preview-assignments', {
      token: secondKey,
      payload: assignmentPayload,
    })
    expect(independent.statusCode, independent.body).toBe(200)
    const independentGroup = await request('POST', '/measurement-plan/draft/actions/preview-group-membership', {
      token: secondKey,
      payload: groupPayload,
    })
    expect(independentGroup.statusCode, independentGroup.body).toBe(200)
  })

  it('previews a server-resolved audience with exact assignment and provider impact without writing', async () => {
    const session = await readyDraft()
    await session.run('upsert-target', { target: GADGETS_TARGET })
    await session.run('upsert-group', {
      group: { stableKey: 'catalog', label: 'Catalog', targetKeys: ['widgets', 'gadgets'] },
    })
    const delivery = queryId('widget delivery times')
    const beforeDraft = db.select().from(measurementPlanDrafts).get()!
    const beforeAudits = db.select().from(auditLog).all()
    const beforeReceipts = db.select().from(measurementOperationReceipts).all()

    const preview = await request('POST', '/measurement-plan/draft/actions/preview-assignments', {
      payload: { groupKeys: ['catalog'], queryIds: [delivery] },
    })

    expect(preview.statusCode, preview.body).toBe(200)
    expect(measurementDraftPreviewAssignmentsResponseSchema.safeParse(preview.json()).success).toBe(true)
    expect(preview.headers.etag).toBe(session.etag)
    expect(preview.json()).toEqual(expect.objectContaining({
      draftEtag: session.etag,
      groups: [{ groupKey: 'catalog', label: 'Catalog', memberCount: 2 }],
      resolvedTargetKeys: ['gadgets', 'widgets'],
      overlapCount: 0,
      assignments: { requested: 2, added: 2, alreadyPresent: 0 },
      execution: { addedNodes: 1, addedProviderCalls: 2, fullRunNodes: 3, fullRunProviderCalls: 6 },
    }))
    expect(db.select().from(measurementPlanDrafts).get()).toEqual(beforeDraft)
    expect(db.select().from(auditLog).all()).toEqual(beforeAudits)
    expect(db.select().from(measurementOperationReceipts).all()).toEqual(beforeReceipts)

    await session.run('apply-assignments', { groupKeys: ['catalog'], queryIds: [delivery] })
    expect((await request('GET', '/measurement-plan/draft/assignments')).json().items)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ targetKey: 'widgets', queryId: delivery }),
        expect.objectContaining({ targetKey: 'gadgets', queryId: delivery }),
      ]))
  })

  it('previews assignment execution even when an unrelated group competitor needs review', async () => {
    const session = await readyDraft()
    await session.run('upsert-group', {
      group: {
        stableKey: 'dallas',
        label: 'Dallas',
        targetKeys: ['widgets'],
        competitors: [{
          stableKey: 'northwind',
          label: 'Northwind',
          domain: 'northwind.example',
          aliases: [],
        }],
      },
    })
    const compile = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(compile.json()).toMatchObject({
      ok: false,
      checks: expect.arrayContaining([expect.objectContaining({ ruleId: 'competitor-matches-project' })]),
    })

    const preview = await request('POST', '/measurement-plan/draft/actions/preview-assignments', {
      payload: { groupKeys: ['dallas'], queryIds: [queryId('widget delivery times')] },
    })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json()).toMatchObject({ assignments: { requested: 1 } })
  })

  it('reports 58 Property assignments as four provider calls for a 29-Property group', async () => {
    const session = await readyDraft()
    const targetKeys = ['widgets']
    for (let index = 2; index <= 29; index += 1) {
      const stableKey = `property-${String(index).padStart(2, '0')}`
      targetKeys.push(stableKey)
      await session.run('upsert-target', {
        target: {
          stableKey,
          label: `Property ${index}`,
          status: 'included',
          aliases: [`Property ${index}`],
          urlMatchers: [`https://northwind.example/${stableKey}`],
          source: 'manual',
        },
      })
    }
    await session.run('upsert-group', {
      group: { stableKey: 'dallas', label: 'Dallas', targetKeys },
    })

    const preview = await request('POST', '/measurement-plan/draft/actions/preview-assignments', {
      payload: {
        groupKeys: ['dallas'],
        queryIds: [queryId('best widget supplier'), queryId('northwind widget reviews')],
      },
    })

    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json()).toMatchObject({
      resolvedTargetKeys: expect.arrayContaining(targetKeys),
      assignments: { requested: 58, added: 56, alreadyPresent: 2 },
      execution: { addedNodes: 0, addedProviderCalls: 0, fullRunNodes: 2, fullRunProviderCalls: 4 },
    })
  })

  it('applies the 5,000 ceiling after group expansion and refuses preview and mutation atomically', async () => {
    const etag = await createDraft()
    const row = db.select().from(measurementPlanDrafts).get()!
    const targetKeys = Array.from({ length: 1_700 }, (_, index) => `property-${index + 1}`)
    const authoring = {
      defaultContext: { providers: ['gemini', 'openai'], locations: ['nyc'] },
      targets: targetKeys.map((stableKey, index) => ({
        stableKey,
        label: `Property ${index + 1}`,
        status: 'included',
        aliases: [],
        urlMatchers: [`https://northwind.example/${stableKey}`],
        source: 'manual',
      })),
      assignments: [],
      groups: [{ stableKey: 'big', label: 'Big', targetKeys, competitors: [] }],
    }
    db.update(measurementPlanDrafts).set({ authoringJson: JSON.stringify(authoring) })
      .where(eq(measurementPlanDrafts.id, row.id)).run()
    const payload = { groupKeys: ['big'], queryIds: tracked.map(query => query.id) }

    const preview = await request('POST', '/measurement-plan/draft/actions/preview-assignments', { payload })
    const applied = await action('apply-assignments', { payload, ifMatch: etag })

    expect(preview.statusCode, preview.body).toBe(400)
    expect(applied.statusCode, applied.body).toBe(400)
    expect(preview.json().error.message).toBe(applied.json().error.message)
    expect(preview.json().error.message).toContain('5,100 assignments')
    expect(preview.json().error.message).toContain('5,000 limit')
    expect(JSON.parse(db.select().from(measurementPlanDrafts).get()!.authoringJson).assignments).toEqual([])
  })

  it('compiles the stored draft, carries the compiled checksum and writes nothing', async () => {
    const session = await readyDraft()
    const before = db.select().from(measurementPlanDrafts).get()!

    const compiled = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(compiled.statusCode, compiled.body).toBe(200)
    expect(measurementDraftCompilePreviewResponseSchema.safeParse(compiled.json()).success).toBe(true)
    expect(compiled.json()).toMatchObject({
      ok: true,
      compiledChecksum: expect.stringMatching(/^[a-f0-9]{64}$/),
      counts: { includedTargets: 1, assignments: 2, unclassifiedAssignments: 0 },
    })
    expect(compiled.json().plan.executionNodes).toHaveLength(2)
    expect(compiled.json().plan.executionNodes[0].context).toMatchObject({
      providers: ['gemini', 'openai'],
      models: { gemini: 'gemini-test', openai: 'gpt-test' },
      location: { label: 'nyc' },
    })

    const diffed = await request('POST', '/measurement-plan/draft/actions/diff-preview', { payload: {} })
    expect(diffed.statusCode, diffed.body).toBe(200)
    expect(measurementDraftDiffPreviewResponseSchema.safeParse(diffed.json()).success).toBe(true)
    expect(diffed.json()).toMatchObject({
      ok: true,
      compiledChecksum: compiled.json().compiledChecksum,
      diff: { activeRevision: null, targets: { added: ['widgets'], removed: [], changed: [], unchanged: [] } },
    })

    // Neither preview may touch the draft, so neither may move the ETag.
    expect(db.select().from(measurementPlanDrafts).get()).toEqual(before)
    expect((await request('GET', '/measurement-plan/draft')).json().etag).toBe(session.etag)
  })

  it('compiles the same content to the same checksum whatever order it was authored in', async () => {
    const first = await readyDraft()
    const checksum = (await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })).json().compiledChecksum
    await first.run('discard', {})

    const second = await DraftSession.start()
    await second.run('upsert-target', { target: WIDGETS_TARGET })
    await second.run('apply-assignments', { targetKey: 'widgets', queryIds: [queryId('northwind widget reviews')] })
    await second.run('apply-assignments', { targetKey: 'widgets', queryIds: [queryId('best widget supplier')] })
    expect((await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })).json().compiledChecksum).toBe(checksum)
  })

  it('reports every fixable problem as a typed check instead of compiling', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: { ...WIDGETS_TARGET, urlMatchers: ['https://not-northwind.example/widgets/*'] } })
    const compiled = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(compiled.json()).toMatchObject({ ok: false, compiledChecksum: null })
    expect(compiled.json().checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ ruleId: 'target-url-matcher-unowned', severity: 'fail', path: ['targets', 0, 'urlMatchers', 0] }),
    ]))
  })

  it('blocks publish when included sitemap Targets claim the same normalized alias', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', {
      target: { ...WIDGETS_TARGET, source: 'sitemap', aliases: ['Northwind Widgets'] },
    })
    await session.run('upsert-target', {
      target: { ...GADGETS_TARGET, source: 'sitemap', aliases: ['northwind-widgets'] },
    })

    const preview = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json()).toMatchObject({
      ok: false,
      compiledChecksum: null,
      checks: expect.arrayContaining([expect.objectContaining({
        ruleId: 'target-alias-ambiguous',
        severity: 'fail',
        path: ['targets', 1, 'aliases', 0],
      })]),
    })

    const publish = await action('publish', {
      payload: { expectedActiveRevision: null, expectedCompiledChecksum: 'a'.repeat(64) },
      ifMatch: session.etag,
    })
    expect(publish.statusCode, publish.body).toBe(400)
    expect(publish.json().error.details.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ ruleId: 'target-alias-ambiguous', severity: 'fail' }),
    ]))
    expect(db.select().from(measurementPlanVersions).all()).toEqual([])
    expect(db.select().from(measurementPlanDrafts).all()).toHaveLength(1)
  })

  it('allows a normalized sitemap alias collision when only one Target is included', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', {
      target: { ...WIDGETS_TARGET, source: 'sitemap', aliases: ['Northwind Widgets'] },
    })
    await session.run('upsert-target', {
      target: { ...GADGETS_TARGET, status: 'excluded', source: 'sitemap', aliases: ['northwind-widgets'] },
    })

    const preview = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json()).toMatchObject({ ok: true, plan: { targets: [{ stableKey: 'widgets' }] } })
    expect(preview.json().checks).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ ruleId: 'target-alias-ambiguous' }),
    ]))
  })

  it('allows aliases with distinct scorer token sequences', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', {
      target: { ...WIDGETS_TARGET, source: 'sitemap', aliases: ['North Park'] },
    })
    await session.run('upsert-target', {
      target: { ...GADGETS_TARGET, source: 'sitemap', aliases: ['Northpark'] },
    })

    const preview = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json()).toMatchObject({ ok: true })
    expect(preview.json().checks).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ ruleId: 'target-alias-ambiguous' }),
    ]))
  })
})

/** Compiles the current draft and publishes it under both guards the transaction requires. */
async function publish(session: DraftSession, expectedActiveRevision: number | null) {
  const compiled = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
  expect(compiled.statusCode, compiled.body).toBe(200)
  return action('publish', {
    payload: { expectedActiveRevision, expectedCompiledChecksum: compiled.json().compiledChecksum },
    ifMatch: session.etag,
  })
}

/** Saves one completed check of a published revision, with this text as every answer. */
function saveCheck(revision: number, answerText: string): string {
  const version = db.select().from(measurementPlanVersions).where(eq(measurementPlanVersions.revision, revision)).get()!
  const { expectedSlots } = buildMeasurementPlanV2Manifest(measurementPlanV2Schema.parse(JSON.parse(version.canonicalJson)))
  const runId = `run_revision_${revision}`
  db.insert(runs).values({
    id: runId,
    projectId: 'prj_northwind',
    kind: RunKinds['answer-visibility'],
    status: RunStatuses.completed,
    trigger: RunTriggers.manual,
    measurementPlanVersionId: version.id,
    measurementManifest: { schemaVersion: 1, expectedSlots },
    measurementExecutionIdentity: { schemaVersion: 1, providers: ['gemini', 'openai'], models: { gemini: 'gemini-test', openai: 'gpt-test' }, checksum: 'test-check' },
    finishedAt: NOW,
    createdAt: NOW,
  }).run()
  for (const slot of expectedSlots) {
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId,
      queryId: null,
      queryText: slot.queryText,
      provider: slot.provider,
      model: slot.requestedModel ?? null,
      servedModel: `${slot.provider}-served`,
      citationState: 'cited',
      answerMentioned: true,
      answerText,
      citedDomains: [],
      citedUrls: ['https://northwind.example/widgets/'],
      captureStatus: 'complete',
      recommendedCompetitors: [],
      location: slot.context?.label ?? null,
      measurementExecutionId: slot.executionId,
      requestedContext: slot.context,
      supportedContext: slot.context === null ? null : { status: 'applied', resolved: slot.context },
      createdAt: NOW,
    }).run()
  }
  return runId
}

describe('measurement draft publish', () => {
  it('reads a site without the Properties that have no name yet, until one is renamed to a name that counts', async () => {
    const siteMentions = async () => {
      const report = await request('GET', '/visibility-report?queryClass=non-brand')
      const overview = await request('GET', '/measurement-overview?scope=all&queryClass=non-brand')
      expect([report.statusCode, overview.statusCode], report.body).toEqual([200, 200])
      const { mentionCoverage, notMeasuredUnconfirmed } = (report.json() as VisibilityReportResponse).populations[0]!.summary
      return { report: mentionCoverage, overview: overview.json().metrics.mentionCoverage, waiting: notMeasuredUnconfirmed }
    }
    const first = await readyDraft()
    // One name lacks the brand, and the other is too short for anyone to confirm.
    for (const page of [importedPage('delivery', 'Widget Delivery'), importedPage('inn', 'Inn')]) await first.run('upsert-target', { target: page })
    await first.run('apply-assignments', { targetKeys: ['delivery', 'inn'], queryIds: [queryId('widget delivery times')] })
    expect((await publish(first, null)).statusCode).toBe(200)
    saveCheck(1, 'Northwind Widgets is a measured result.')
    expect(await siteMentions()).toEqual({
      report: { numerator: 2, denominator: 2, rate: 1, unattributed: 2 },
      overview: { state: 'available', value: 1, numerator: 2, denominator: 2, unattributed: 2 },
      waiting: 2,
    })

    const second = await DraftSession.start(1)
    await second.run('rename-target', { targetKey: 'delivery', label: 'Northwind Widget Delivery' })
    expect((await publish(second, 1)).statusCode).toBe(200)
    saveCheck(2, 'Northwind Widgets is a measured result.')
    expect(await siteMentions()).toEqual({
      report: { numerator: 2, denominator: 4, rate: 0.5 },
      overview: { state: 'available', value: 0.5, numerator: 2, denominator: 4 },
      waiting: 1,
    })
  })

  it.each(['apply-assignments', 'apply-paired-assignments', 'route-markets'] as const)(
    'keeps reports readable when %s returns to another Property’s frozen engine',
    async (routeAction) => {
      const sourceQueryId = queryId('best widget supplier')
      const initial = await DraftSession.start()
      await initial.run('upsert-target', { target: WIDGETS_TARGET })
      await initial.run('upsert-target', { target: GADGETS_TARGET })
      await initial.run('apply-assignments', {
        targetKeys: ['widgets', 'gadgets'], queryIds: [sourceQueryId],
        contextOverride: { providers: ['gemini'], models: { gemini: 'gemini-test' }, locations: routeAction === 'apply-assignments' ? [] : ['nyc'] },
      })
      expect((await publish(initial, null)).statusCode).toBe(200)
      const original = measurementPlanV2Schema.parse(JSON.parse(db.select().from(measurementPlanVersions).get()!.canonicalJson))
      expect(original.executionNodes).toHaveLength(1)
      const originalKey = original.executionNodes[0]!.stableKey
      const session = await DraftSession.start(1)
      for (const targetKey of ['widgets', 'gadgets']) {
        await session.run('upsert-market', { market: {
          stableKey: `${targetKey}-market`, label: `${targetKey} market`, kind: 'market',
          usageEdges: [{ targetKey, queryId: sourceQueryId, executionNodeKey: originalKey }],
        } })
      }
      const selection = routeAction === 'route-markets'
        ? { marketKeys: ['widgets-market'] }
        : routeAction === 'apply-paired-assignments'
          ? { pairs: [{ targetKey: 'widgets', queryId: sourceQueryId }] }
          : { targetKeys: ['widgets'], queryIds: [sourceQueryId] }
      const route = 'openrouter:google/gemini-2.5-flash'
      await session.run(routeAction, { ...selection, contextOverride: { providers: [route] } })
      const separated = await action('compile-preview')
      const separatedPlan = measurementPlanV2Schema.parse(separated.json().plan)
      expect(separatedPlan.executionNodes).toHaveLength(2)
      expect(separatedPlan.executionNodes.map(node => node.context.providers[0]).sort()).toEqual(['gemini', route])
      expect(separatedPlan.reportingScopes?.find(scope => scope.stableKey === 'gadgets-market')?.usageEdges)
        .toEqual([{ targetKey: 'gadgets', queryId: sourceQueryId, executionNodeKey: originalKey }])

      await session.run(routeAction, {
        ...selection, contextOverride: { providers: ['gemini'], models: { gemini: 'gemini-test' } },
      })
      const published = await publish(session, 1)
      expect(published.statusCode, published.body).toBe(200)
      const queued = await request('POST', '/runs', { payload: {} })
      expect(queued.statusCode, queued.body).toBe(201)
      const run = db.select().from(runs).get()!
      const version = db.select().from(measurementPlanVersions).where(eq(measurementPlanVersions.id, run.measurementPlanVersionId!)).get()!
      const plan = measurementPlanV2Schema.parse(JSON.parse(version.canonicalJson))
      expect(measurementRunExpectedSlots(run, plan).expectedSlots).toHaveLength(1)
      expect(plan.executionNodes).toEqual(original.executionNodes)
      expect(plan.reportingScopes?.flatMap(scope => scope.usageEdges).map(edge => edge.executionNodeKey))
        .toEqual([originalKey, originalKey])
      db.update(runs).set({ status: RunStatuses.completed, finishedAt: NOW }).where(eq(runs.id, run.id)).run()
      const report = await request('GET', `/visibility-report?runId=${run.id}&queryClass=non-brand`)
      expect(report.statusCode, report.body).toBe(200)

      const merged = await DraftSession.start(published.json().active.revision as number)
      await merged.run('merge-targets', { targetKey: 'widgets', mergedKeys: ['gadgets'] })
      const mergePreview = await action('compile-preview')
      expect(mergePreview.json()).toMatchObject({ ok: true })
      expect(measurementPlanV2Schema.parse(mergePreview.json().plan).executionNodes).toHaveLength(1)
    },
  )

  it('reports a publish with the plan it made live, a no-op as skipped, a refusal as failed, and a replay not again', async () => {
    const first = await readyDraft()
    await first.run('upsert-group', { group: { stableKey: 'catalog', label: 'Catalog', targetKeys: ['widgets'], competitors: [] } })
    const compiled = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    const publishFirst = () => action('publish', {
      payload: { expectedActiveRevision: null, expectedCompiledChecksum: compiled.json().compiledChecksum },
      ifMatch: first.etag,
      idempotencyKey: 'publish-first',
    })
    const published = await publishFirst()
    expect(published.json()).toMatchObject({ published: true, active: { revision: 1 } })
    // A retry with the same key replays the receipt; the publish already reported.
    expect((await publishFirst()).json()).toEqual(published.json())

    const unchanged = await DraftSession.start(1)
    expect((await publish(unchanged, 1)).json()).toMatchObject({ published: false })
    const stale = await DraftSession.start(1)
    const moved = await action('publish', { payload: { expectedActiveRevision: 7, expectedCompiledChecksum: '0'.repeat(64) }, ifMatch: stale.etag })
    expect(moved.statusCode).toBe(409)

    const base = { feature: 'measurement', operation: 'publish', durationBucket: expect.any(String) }
    expect(featureOutcomes(outcomes)).toEqual([
      // One group, its one Target, and the two queries assigned to it.
      { ...base, status: 'succeeded', counts: { items: 1, targets: 1, queries: 2 } },
      { ...base, status: 'skipped', reasonCode: 'NO_DATA' },
      { ...base, status: 'failed', reasonCode: 'HTTP_4XX', errorName: 'AppError' },
    ])
  })

  it('preserves qualified identity phrases through publish and draft seeding, and treats changes as material', async () => {
    const session = await readyDraft()
    const identityAliases = ['Northwind Widgets in Eastport', 'Eastport Northwind Widgets']
    await session.run('upsert-target', { target: { ...WIDGETS_TARGET, identityAliases } })
    const before = (await action('compile-preview')).json().plan
    const published = await publish(session, null)
    expect(published.statusCode, published.body).toBe(200)
    const seeded = await DraftSession.start(1)
    const authoring = (await request('GET', '/measurement-plan/draft')).json().draft.authoring
    expect(authoring.targets[0].identityAliases).toEqual([...identityAliases].sort())
    const recompiled = (await action('compile-preview')).json().plan
    expect(recompiled.compiledChecksum).toBe(before.compiledChecksum)
    expect(plansAreLabelOnlyVariants(before, recompiled)).toBe(true)
    await seeded.run('upsert-target', { target: { ...authoring.targets[0], identityAliases: ['Northwind Widgets in Westhaven'] } })
    const changed = (await action('compile-preview')).json().plan
    expect(changed.compiledChecksum).not.toBe(before.compiledChecksum)
    expect(plansAreLabelOnlyVariants(before, changed)).toBe(false)
    const next = await publish(seeded, 1)
    expect(next.statusCode, next.body).toBe(200)
    const versions = db.select().from(measurementPlanVersions).all()
    expect(versions.find(version => version.revision === 2)?.comparableToVersionId).toBeNull()
  })

  it('seeds a domain-only pin with the tracked competitor\'s curated aliases, through publish', async () => {
    const session = await readyDraft()
    await session.run('upsert-group', { group: { stableKey: 'catalog', label: 'Catalog', targetKeys: ['widgets'], competitors: [] } })
    expect((await publish(session, null)).statusCode).toBe(200)
    // A Simple run would freeze these names for rival.example; an Advanced pin
    // by domain alone carries the same ones.
    db.insert(competitors).values({
      id: crypto.randomUUID(),
      projectId: 'prj_northwind',
      domain: 'rival.example',
      aliases: ['RVL Widgets', 'Rivalo'],
      provenance: 'cli',
      createdAt: NOW,
    }).run()

    const pinned = await action('pin-competitor', { payload: { expectedActiveRevision: 1, groupKey: 'catalog', domain: 'https://www.rival.example/catalog' } })
    expect(pinned.statusCode, pinned.body).toBe(200)
    expect(pinned.json().competitor).toMatchObject({ domain: 'rival.example', label: 'rival', aliases: ['RVL Widgets', 'Rivalo'] })

    // A tracked row an older build stored as a subdomain is found by its
    // registrable domain too.
    db.insert(competitors).values({
      id: crypto.randomUUID(),
      projectId: 'prj_northwind',
      domain: 'offers.vexlo.example',
      aliases: ['Vexlo Widgets'],
      provenance: 'discovery:legacy',
      createdAt: NOW,
    }).run()
    const legacy = await action('pin-competitor', { payload: { expectedActiveRevision: 1, groupKey: 'catalog', domain: 'vexlo.example' } })
    expect(legacy.statusCode, legacy.body).toBe(200)
    expect(legacy.json().competitor).toMatchObject({ domain: 'vexlo.example', aliases: ['Vexlo Widgets'] })

    // An explicit list still wins over the tracked one.
    const explicit = await action('pin-competitor', { payload: { expectedActiveRevision: 1, groupKey: 'catalog', domain: 'other-rival.example', aliases: ['Other Rival'] } })
    expect(explicit.statusCode, explicit.body).toBe(200)
    expect(explicit.json().competitor.aliases).toEqual(['Other Rival'])

    // Names added to a pin join the ones it has, and its label stays. A new pin takes the first as its label.
    const add = (domain: string, body: object) => action('pin-competitor', { payload: { expectedActiveRevision: 1, groupKey: 'catalog', domain, ...body } })
    expect((await add('rival.example', { addAliases: ['Rival Goods', 'Rivalo'] })).json().competitor).toMatchObject({ label: 'rival', aliases: ['RVL Widgets', 'Rivalo', 'Rival Goods'] })
    const added = await add('bayside.example', { addAliases: ['Bayside Goods', 'Bayside'] })
    expect(added.json().competitor).toMatchObject({ label: 'Bayside Goods', aliases: ['Bayside Goods', 'Bayside'] })
    const both = await add('bayside.example', { aliases: ['Bayside'], addAliases: ['Bay'] })
    expect(both.statusCode, both.body).toBe(400)
    expect(both.json().error).toMatchObject({ code: 'VALIDATION_ERROR' })

    const published = await publish(new DraftSession(added.json().etag as string), 1)
    expect(published.statusCode, published.body).toBe(200)
    const revision = db.select().from(measurementPlanVersions).all().find(version => version.revision === 2)!
    const frozen = JSON.parse(revision.canonicalJson) as { groups: Array<{ competitors: Array<{ domain: string; aliases: string[] }> }> }
    // The canonical revision orders competitors by domain, and each one's names A to Z.
    expect(frozen.groups[0]!.competitors.map(competitor => [competitor.domain, competitor.aliases])).toEqual([
      ['bayside.example', ['Bayside', 'Bayside Goods']],
      ['other-rival.example', ['Other Rival']],
      ['rival.example', ['RVL Widgets', 'Rival Goods', 'Rivalo']],
      ['vexlo.example', ['Vexlo Widgets']],
    ])
  })

  it.each(['changed', 'removed'])('refuses automatic pin seeding when a frozen location was %s, but permits an explicit draft review', async change => {
    const session = await readyDraft()
    await session.run('upsert-group', { group: { stableKey: 'catalog', label: 'Catalog', targetKeys: ['widgets'], competitors: [] } })
    const published = await publish(session, null)
    expect(published.statusCode, published.body).toBe(200)
    db.update(projects).set({ locations: change === 'removed' ? [] : [
      { label: 'nyc', city: 'Newark', region: 'NJ', country: 'US' },
    ] }).where(eq(projects.id, 'prj_northwind')).run()
    const pinned = await action('pin-competitor', { payload: { expectedActiveRevision: 1, groupKey: 'catalog', domain: 'rival.example' } })
    expect(pinned.statusCode, pinned.body).toBe(400)
    expect(pinned.json().error.message).toMatch(/Published location.*differs/)
    expect(db.select().from(measurementPlanDrafts).all()).toEqual([])
    const explicitDraft = await action('create', { payload: { expectedActiveRevision: 1 } })
    expect(explicitDraft.statusCode, explicitDraft.body).toBe(200)
    const assignments = (await request('GET', '/measurement-plan/draft/assignments')).json().items
    const frozenLocation = { label: 'nyc', city: 'New York', region: 'NY', country: 'US' }
    expect(assignments).toEqual(expect.arrayContaining([
      expect.objectContaining({ executionContexts: expect.arrayContaining([
        expect.objectContaining({ location: frozenLocation }),
      ]) }),
    ]))
    const refused = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(refused.statusCode, refused.body).toBe(200)
    expect(refused.json()).toMatchObject({ ok: false, checks: expect.arrayContaining([
      expect.objectContaining({ ruleId: change === 'removed' ? 'invalid-location' : 'execution-context-location-mismatch' }),
    ]) })
    db.update(projects).set({ locations: [frozenLocation] }).where(eq(projects.id, 'prj_northwind')).run()
    const compiled = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(compiled.statusCode, compiled.body).toBe(200)
    expect(compiled.json()).toMatchObject({ ok: true })
    for (const node of compiled.json().plan.executionNodes) expect(node.context.location).toEqual(frozenLocation)
  })

  it.each(['create', 'pin-competitor'])('preserves frozen per-Target models and location fan-out when %s seeds an active v2 draft', async operation => {
    const locations = [
      { label: 'nyc', city: 'New York', region: 'NY', country: 'US' },
      { label: 'la', city: 'Los Angeles', region: 'CA', country: 'US' },
    ]
    db.update(projects).set({ locations }).where(eq(projects.id, 'prj_northwind')).run()
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: WIDGETS_TARGET })
    await session.run('upsert-target', { target: GADGETS_TARGET })
    const sharedQuery = queryId('best widget supplier')
    await session.run('apply-assignments', {
      targetKey: 'widgets', queryIds: [sharedQuery],
      contextOverride: { providers: ['openai'], models: { openai: 'frozen-model-a' }, locations: [] },
    })
    await session.run('apply-assignments', {
      targetKey: 'gadgets', queryIds: [sharedQuery],
      contextOverride: { providers: ['openai'], models: { openai: 'frozen-model-b' }, locations: ['nyc', 'la'] },
    })
    await session.run('upsert-group', { group: { stableKey: 'catalog', label: 'Catalog', targetKeys: ['widgets', 'gadgets'], competitors: [] } })
    const original = canonicalMeasurementPlanV2((await action('compile-preview')).json().plan)
    const published = await publish(session, null)
    expect(published.statusCode, published.body).toBe(200)
    expect(original.executionNodes).toHaveLength(3)
    db.update(projects).set({
      providers: ['gemini'], providerModels: { gemini: 'new-default-model' },
      locations: [...locations, { label: 'chi', city: 'Chicago', region: 'IL', country: 'US' }],
    }).where(eq(projects.id, 'prj_northwind')).run()

    const seeded = await action(operation, { payload: {
      expectedActiveRevision: 1,
      ...(operation === 'pin-competitor' ? { groupKey: 'catalog', domain: 'rival.example', label: 'Rival' } : {}),
    } })
    expect(seeded.statusCode, seeded.body).toBe(200)
    const preview = await action('compile-preview')
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json().ok).toBe(true)
    const actual = canonicalMeasurementPlanV2(preview.json().plan)
    expect(actual.executionNodes).toEqual(original.executionNodes)
    expect(actual.assignments).toEqual(original.assignments)
    expect(actual.usageEdges).toEqual(original.usageEdges)
  })

  it('publishes the reviewed content in one transaction and clears the draft', async () => {
    const session = await readyDraft()
    const published = await publish(session, null)
    expect(published.statusCode, published.body).toBe(200)
    expect(measurementPlanV2PublishResponseSchema.safeParse(published.json()).success).toBe(true)
    expect(published.json()).toMatchObject({ published: true, active: { revision: 1 } })

    const versions = db.select().from(measurementPlanVersions).all()
    expect(versions).toHaveLength(1)
    expect(versions[0]).toMatchObject({
      revision: 1,
      schemaVersion: 2,
      compiledChecksum: published.json().active.compiledChecksum,
      sourceDraftId: expect.any(String),
    })
    // `checksum` is document identity and `compiled_checksum` is the review
    // guard; conflating them is what §0.45 forbids.
    expect(versions[0]!.checksum).not.toBe(versions[0]!.compiledChecksum)
    expect(db.select().from(measurementPlans).all()).toHaveLength(1)
    expect(db.select().from(measurementPlanDrafts).all()).toEqual([])
    expect(db.select().from(auditLog).where(eq(auditLog.action, 'measurement-draft.published')).all()).toHaveLength(1)

    const active = await request('GET', '/measurement-plan')
    expect(active.statusCode, active.body).toBe(200)
    expect(measurementPlanResponseSchema.safeParse(active.json()).success).toBe(true)
    expect(active.json().active.plan.schemaVersion).toBe(2)
    const detail = await request('GET', '/measurement-plan/versions/1')
    expect(detail.statusCode, detail.body).toBe(200)
    expect(measurementPlanVersionResponseSchema.safeParse(detail.json()).success).toBe(true)
    expect(detail.json().version.plan.schemaVersion).toBe(2)

    // Publishing never starts a run.
    expect(db.select().from(runs).all()).toEqual([])
  })

  it('refuses content that changed after review and preserves the draft', async () => {
    const session = await readyDraft()
    const stale = '0'.repeat(64)
    const refused = await action('publish', {
      payload: { expectedActiveRevision: null, expectedCompiledChecksum: stale },
      ifMatch: session.etag,
    })
    expect(refused.statusCode).toBe(409)
    expect(refused.json()).toMatchObject({ error: { code: 'MEASUREMENT_COMPILED_CHECKSUM_CONFLICT' } })
    expect(db.select().from(measurementPlanVersions).all()).toEqual([])
    expect(db.select().from(measurementPlans).all()).toEqual([])
    expect(db.select().from(measurementPlanDrafts).all()).toHaveLength(1)
    expect(db.select().from(measurementSegments).all()).toEqual([])
  })

  it('refuses a moved pointer and an unclassified assignment, writing nothing either way', async () => {
    const session = await readyDraft()
    const moved = await action('publish', {
      payload: { expectedActiveRevision: 7, expectedCompiledChecksum: '0'.repeat(64) },
      ifMatch: session.etag,
    })
    expect(moved.statusCode).toBe(409)
    expect(moved.json()).toMatchObject({ error: { code: 'MEASUREMENT_PLAN_REVISION_CONFLICT' } })

    await session.run('upsert-target', { target: GADGETS_TARGET })
    db.insert(queries).values({ id: 'qry_orphan', projectId: 'prj_northwind', query: 'gadget lead times', createdAt: NOW }).run()
    await session.run('apply-assignments', { targetKey: 'gadgets', queryIds: ['qry_orphan'] })
    // Force the state publish validation exists to catch.
    const row = db.select().from(measurementPlanDrafts).get()!
    const authoring = JSON.parse(row.authoringJson)
    authoring.assignments[2].queryClass = 'unclassified'
    db.update(measurementPlanDrafts).set({ authoringJson: JSON.stringify(authoring) })
      .where(eq(measurementPlanDrafts.id, row.id)).run()

    // A syntactically valid checksum, so the request reaches the recompile the
    // publish transaction performs rather than stopping at body validation.
    const refused = await action('publish', {
      payload: { expectedActiveRevision: null, expectedCompiledChecksum: 'a'.repeat(64) },
      ifMatch: session.etag,
    })
    expect(refused.statusCode, refused.body).toBe(400)
    expect(refused.json().error.details.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ ruleId: 'assignment-unclassified', severity: 'fail' }),
    ]))
    expect(db.select().from(measurementPlanVersions).all()).toEqual([])
    expect(db.select().from(measurementPlanDrafts).all()).toHaveLength(1)
  })

  it('treats content identical to the active revision as a no-op and identical to an older one as a revert', async () => {
    const first = await readyDraft()
    expect((await publish(first, null)).json()).toMatchObject({ published: true, active: { revision: 1 } })
    const revisionOne = db.select().from(measurementPlanVersions).get()!

    // B: one more Target on top of A.
    const second = await DraftSession.start(1)
    await second.run('upsert-target', { target: GADGETS_TARGET })
    await second.run('apply-assignments', { targetKey: 'gadgets', queryIds: [queryId('widget delivery times')] })
    expect((await publish(second, 1)).json()).toMatchObject({ published: true, active: { revision: 2 } })

    // Republishing B unchanged is a no-op that returns the active revision.
    const third = await DraftSession.start(2)
    const noop = await publish(third, 2)
    expect(noop.statusCode, noop.body).toBe(200)
    expect(noop.json()).toMatchObject({ published: false, active: { revision: 2 } })
    expect(db.select().from(measurementPlanVersions).all()).toHaveLength(2)
    expect(db.select().from(measurementPlanDrafts).all()).toEqual([])

    // Back to A. Identical to revision 1, so it publishes as revision 3 rather
    // than colliding: a revert is a first-class operation (§0.1).
    const fourth = await DraftSession.start(2)
    await fourth.run('clear-assignments', { targetKey: 'gadgets' })
    await fourth.run('merge-targets', { targetKey: 'widgets', mergedKeys: ['gadgets'] })
    await fourth.run('upsert-target', { target: WIDGETS_TARGET })
    const reverted = await publish(fourth, 2)
    expect(reverted.statusCode, reverted.body).toBe(200)
    expect(reverted.json()).toMatchObject({ published: true, active: { revision: 3 } })
    expect(reverted.json().active.compiledChecksum).toBe(revisionOne.compiledChecksum)
    expect(db.select().from(measurementPlanVersions).all()).toHaveLength(3)
  })

  it('round-trips frozen heterogeneous execution contexts and query provenance from an active v2 plan', async () => {
    const initialDraft = await readyDraft()
    const initialPublish = await publish(initialDraft, null)
    expect(initialPublish.statusCode, initialPublish.body).toBe(200)

    const sourceQueryId = queryId('best widget supplier')
    const sourceQueryText = 'best widget supplier'
    const version = db.select().from(measurementPlanVersions).get()!
    const active = measurementPlanV2Schema.parse(JSON.parse(version.canonicalJson))
    const originalAssignment = active.assignments.find(assignment => assignment.queryId === sourceQueryId)!
    const namedContext = active.executionNodes.find(node => node.stableKey === originalAssignment.executionNodeKey)!.context
    const nullContext = { providers: ['openai'] as const, models: {}, location: null }
    // Published imports may own stable keys that are not compiler hashes.
    const namedKey = 'imported-named-context'
    const nullKey = 'imported-location-free-context'
    const plan = measurementPlanV2Schema.parse({
      ...active,
      querySnapshots: active.querySnapshots.map(snapshot => ({
        ...snapshot,
        ...(snapshot.queryId === sourceQueryId
          ? { provenance: { source: 'discovery', sourceId: 'discovery-1', capturedAt: '1970-01-01T00:00:00.000Z' } }
          : { provenance: { source: 'research', sourceId: 'research-1', capturedAt: '1970-01-01T00:00:00.000Z' } }),
      })),
      assignments: [
        ...active.assignments.filter(assignment => assignment.queryId !== sourceQueryId),
        { ...originalAssignment, executionNodeKey: namedKey },
        { ...originalAssignment, executionNodeKey: nullKey },
      ],
      executionNodes: [
        ...active.executionNodes.filter(node => node.queryId !== sourceQueryId),
        { stableKey: namedKey, queryId: sourceQueryId, queryText: sourceQueryText, context: namedContext, expectedSnapshots: namedContext.providers.length },
        { stableKey: nullKey, queryId: sourceQueryId, queryText: sourceQueryText, context: nullContext, expectedSnapshots: nullContext.providers.length },
      ],
      usageEdges: [
        ...active.usageEdges.filter(edge => edge.queryId !== sourceQueryId),
        { executionNodeKey: namedKey, targetKey: originalAssignment.targetKey, queryId: sourceQueryId },
        { executionNodeKey: nullKey, targetKey: originalAssignment.targetKey, queryId: sourceQueryId },
      ],
      reportingScopes: [
        { stableKey: 'named-market', label: 'Named market', kind: 'market', usageEdges: [{ executionNodeKey: namedKey, targetKey: originalAssignment.targetKey, queryId: sourceQueryId }] },
        { stableKey: 'location-free-market', label: 'Location-free market', kind: 'market', usageEdges: [{ executionNodeKey: nullKey, targetKey: originalAssignment.targetKey, queryId: sourceQueryId }] },
      ],
      compiledChecksum: '0'.repeat(64),
    })
    const frozen = measurementPlanV2Schema.parse({
      ...plan,
      compiledChecksum: sha256Hex(measurementPlanV2ChecksumJson(plan)),
    })
    const frozenJson = canonicalMeasurementPlanV2Json(frozen)
    db.update(measurementPlanVersions).set({
      canonicalJson: frozenJson,
      checksum: sha256Hex(frozenJson),
      compiledChecksum: frozen.compiledChecksum,
    }).where(eq(measurementPlanVersions.id, version.id)).run()

    const seeded = await DraftSession.start(1)
    const loaded = await request('GET', '/measurement-plan/draft')
    const sourceAssignment = loaded.json().draft.authoring.assignments
      .find((assignment: { queryId: string }) => assignment.queryId === sourceQueryId)
    expect(sourceAssignment).toMatchObject({
      queryClass: originalAssignment.queryClass,
      classificationSource: originalAssignment.classificationSource === 'server' ? 'rule' : 'operator',
      executionContexts: expect.arrayContaining([
        { ...namedContext, executionNodeKey: namedKey },
        { ...nullContext, executionNodeKey: nullKey },
      ]),
      queryProvenance: { source: 'discovery', sourceId: 'discovery-1', capturedAt: '1970-01-01T00:00:00.000Z' },
    })

    // A routine audience reapply without a context override must leave the
    // frozen list untouched; it is not permission to expand defaults.
    const reapplied = await seeded.run('apply-assignments', {
      targetKey: originalAssignment.targetKey,
      queryIds: [sourceQueryId],
    })
    expect(reapplied.json()).toMatchObject({ changed: false, etag: '"mpd_1"' })

    // A frozen active override may name a provider outside an operator's new
    // default selection. Defaults are not a provider registry, so this must
    // retain the exact old node rather than reject or remap it.
    const draftRowBeforePreview = db.select().from(measurementPlanDrafts).get()!
    const authoringWithNarrowerDefault = JSON.parse(draftRowBeforePreview.authoringJson)
    authoringWithNarrowerDefault.defaultContext.providers = ['gemini']
    authoringWithNarrowerDefault.defaultContext.models = { gemini: 'gemini-test' }
    db.update(measurementPlanDrafts).set({ authoringJson: JSON.stringify(authoringWithNarrowerDefault) })
      .where(eq(measurementPlanDrafts.id, draftRowBeforePreview.id)).run()

    const preview = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(canonicalMeasurementPlanV2Json(preview.json().plan)).toBe(frozenJson)
    expect(preview.json().plan.executionNodes.map((node: { stableKey: string }) => node.stableKey).sort()).toEqual(
      frozen.executionNodes.map(node => node.stableKey).sort(),
    )

    const noOp = await publish(seeded, 1)
    expect(noOp.statusCode, noOp.body).toBe(200)
    expect(noOp.json()).toMatchObject({ published: false, active: { revision: 1, compiledChecksum: frozen.compiledChecksum } })
    expect(db.select().from(measurementPlanVersions).all()).toHaveLength(1)

    const marketRoute = await DraftSession.start(1)
    const routeRequest = {
      marketKeys: ['named-market'],
      contextOverride: { providers: ['gemini'], models: { gemini: 'gemini-test' } },
    }
    const routePreview = await request('POST', '/measurement-plan/draft/actions/preview-route-markets', { payload: routeRequest })
    expect(routePreview.statusCode, routePreview.body).toBe(200)
    expect(routePreview.json()).toMatchObject({
      draftEtag: marketRoute.etag,
      markets: [{ marketKey: 'named-market', label: 'Named market', matchedEdges: 1, changedEdges: 1 }],
      matchedEdges: 1,
      changedEdges: 1,
      execution: { fullRunNodes: expect.any(Number), fullRunProviderCalls: expect.any(Number) },
    })
    const routed = await marketRoute.run('route-markets', routeRequest)
    expect(routed.statusCode, routed.body).toBe(200)
    const routedPreview = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(routedPreview.statusCode, routedPreview.body).toBe(200)
    const routedPlan = measurementPlanV2Schema.parse(routedPreview.json().plan)
    const namedMarket = routedPlan.reportingScopes?.find(scope => scope.stableKey === 'named-market')
    expect(namedMarket).toBeDefined()
    const namedEdge = namedMarket?.usageEdges[0]
    expect(namedEdge).toBeDefined()
    if (!namedEdge) throw new Error('Routed market should retain its exact usage edge')
    const routedNode = routedPlan.executionNodes.find(node => node.stableKey === namedEdge.executionNodeKey)
    expect(routedNode).toBeDefined()
    if (!routedNode) throw new Error('Routed market should point at a compiled execution node')
    expect(routedNode.context).toEqual({ providers: ['gemini'], models: { gemini: 'gemini-test' }, location: namedContext.location })
    expect(routedPlan.reportingScopes?.find(scope => scope.stableKey === 'location-free-market')?.usageEdges)
      .toEqual([{ executionNodeKey: nullKey, targetKey: originalAssignment.targetKey, queryId: sourceQueryId }])
    await marketRoute.run('discard', {})

    const locationThenMarket = await DraftSession.start(1)
    await locationThenMarket.run('apply-assignments', {
      targetKey: originalAssignment.targetKey,
      queryIds: [sourceQueryId],
      contextOverride: { providers: ['gemini'], models: { gemini: 'gemini-test' }, locations: [] },
    })
    const locationRouteRequest = {
      marketKeys: ['named-market'],
      contextOverride: { providers: ['openai'], models: { openai: 'gpt-test' } },
    }
    const locationRoutePreview = await request('POST', '/measurement-plan/draft/actions/preview-route-markets', {
      payload: locationRouteRequest,
    })
    expect(locationRoutePreview.statusCode, locationRoutePreview.body).toBe(200)
    expect(locationRoutePreview.json()).toMatchObject({ matchedEdges: 1, changedEdges: 1 })
    await locationThenMarket.run('route-markets', locationRouteRequest)
    const locationCompile = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(locationCompile.statusCode, locationCompile.body).toBe(200)
    const locationPlan = measurementPlanV2Schema.parse(locationCompile.json().plan)
    const namedLocationEdge = locationPlan.reportingScopes?.find(scope => scope.stableKey === 'named-market')?.usageEdges[0]
    const locationFreeEdge = locationPlan.reportingScopes?.find(scope => scope.stableKey === 'location-free-market')?.usageEdges[0]
    expect(namedLocationEdge).toBeDefined()
    expect(locationFreeEdge).toBeDefined()
    expect(locationPlan.executionNodes.find(node => node.stableKey === namedLocationEdge?.executionNodeKey)?.context)
      .toEqual({ providers: ['openai'], models: { openai: 'gpt-test' }, location: null })
    expect(locationPlan.executionNodes.find(node => node.stableKey === locationFreeEdge?.executionNodeKey)?.context)
      .toEqual({ providers: ['gemini'], models: { gemini: 'gemini-test' }, location: null })
    await locationThenMarket.run('discard', {})

    for (const destructiveAction of ['replace-assignments', 'remove-assignment'] as const) {
      const cleanup = await DraftSession.start(1)
      if (destructiveAction === 'replace-assignments') {
        await cleanup.run('upsert-target', { target: GADGETS_TARGET })
        await cleanup.run('replace-assignments', { targetKeys: ['gadgets'], queryIds: [sourceQueryId] })
      } else {
        await cleanup.run('remove-assignment', { targetKey: originalAssignment.targetKey, queryId: sourceQueryId })
      }

      const cleanupPreview = await request('POST', '/measurement-plan/draft/actions/preview-route-markets', { payload: routeRequest })
      expect(cleanupPreview.statusCode, cleanupPreview.body).toBe(200)
      expect(cleanupPreview.json()).toMatchObject({
        markets: [{ marketKey: 'named-market', label: 'Named market', matchedEdges: 0, changedEdges: 0 }],
        matchedEdges: 0,
        changedEdges: 0,
      })
      const cleanupApplied = await cleanup.run('route-markets', routeRequest)
      expect(cleanupApplied.json()).toMatchObject({ changed: false })
      const cleanedDraft = (await request('GET', '/measurement-plan/draft')).json().draft
      expect(cleanedDraft.authoring.reportingScopes
        .flatMap((scope: { usageEdges: Array<{ targetKey: string; queryId: string }> }) => scope.usageEdges)
        .some((edge: { targetKey: string; queryId: string }) => (
          edge.targetKey === originalAssignment.targetKey && edge.queryId === sourceQueryId
        ))).toBe(false)
      await cleanup.run('discard', {})
    }

    const labelEdit = await DraftSession.start(1)
    await labelEdit.run('upsert-target', { target: { ...WIDGETS_TARGET, label: 'Widgets renamed' } })
    const labelPreview = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(labelPreview.statusCode, labelPreview.body).toBe(200)
    const canonicalFrozen = measurementPlanV2Schema.parse(JSON.parse(frozenJson))
    const canonicalLabelPreview = measurementPlanV2Schema.parse(JSON.parse(canonicalMeasurementPlanV2Json(labelPreview.json().plan)))
    expect(canonicalLabelPreview.reportingScopes).toEqual(canonicalFrozen.reportingScopes)
    expect(canonicalLabelPreview.assignments).toEqual(canonicalFrozen.assignments)
    expect(canonicalLabelPreview.executionNodes).toEqual(canonicalFrozen.executionNodes)

    await labelEdit.run('upsert-target', { target: GADGETS_TARGET })
    await labelEdit.run('apply-assignments', {
      targetKey: 'gadgets', queryIds: [sourceQueryId],
      contextOverride: {
        providers: namedContext.providers, models: namedContext.models,
        locations: [namedContext.location!.label],
      },
    })
    const expanded = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(expanded.statusCode, expanded.body).toBe(200)
    const canonicalExpanded = measurementPlanV2Schema.parse(JSON.parse(canonicalMeasurementPlanV2Json(expanded.json().plan)))
    expect(canonicalExpanded.executionNodes).toEqual(canonicalFrozen.executionNodes)
    expect(expanded.json().plan.usageEdges).toContainEqual({
      executionNodeKey: namedKey, targetKey: 'gadgets', queryId: sourceQueryId,
    })
  })

  it('links a cosmetic publish to the revision it supersedes and withholds the link when execution changes', async () => {
    const first = await readyDraft()
    expect((await publish(first, null)).json()).toMatchObject({ published: true, active: { revision: 1 } })
    const revisionOne = db.select().from(measurementPlanVersions)
      .where(eq(measurementPlanVersions.revision, 1)).get()!
    // A first revision supersedes nothing, so it has nothing to compare with.
    expect(revisionOne.comparableToVersionId).toBeNull()

    // A label-only rename changes the compiled checksum but not one provider
    // call, so the new revision records the one it stays comparable with.
    const second = await DraftSession.start(1)
    await second.run('upsert-target', { target: { ...WIDGETS_TARGET, label: 'Widgets Renamed' } })
    expect((await publish(second, 1)).json()).toMatchObject({ published: true, active: { revision: 2 } })
    const revisionTwo = db.select().from(measurementPlanVersions)
      .where(eq(measurementPlanVersions.revision, 2)).get()!
    expect(revisionTwo.comparableToVersionId).toBe(revisionOne.id)

    // A second label-only publish chains one step at a time: each link names
    // the revision it directly superseded.
    const third = await DraftSession.start(2)
    await third.run('upsert-target', { target: { ...WIDGETS_TARGET, label: 'Widgets Renamed Again' } })
    expect((await publish(third, 2)).json()).toMatchObject({ published: true, active: { revision: 3 } })
    const revisionThree = db.select().from(measurementPlanVersions)
      .where(eq(measurementPlanVersions.revision, 3)).get()!
    expect(revisionThree.comparableToVersionId).toBe(revisionTwo.id)

    // An ALIAS edit leaves every execution node byte-identical, but it changes
    // what stored answers MEAN: the reads re-match mention against the active
    // plan's aliases, so linking here would flip old evidence to "mentioned"
    // with zero new measurement. Meaning changes never link.
    const aliasEdit = await DraftSession.start(3)
    await aliasEdit.run('upsert-target', {
      target: { ...WIDGETS_TARGET, label: 'Widgets Renamed Again', aliases: ['Northwind Widgets', 'NW Widgets'] },
    })
    expect((await publish(aliasEdit, 3)).json()).toMatchObject({ published: true, active: { revision: 4 } })
    const aliasRevision = db.select().from(measurementPlanVersions)
      .where(eq(measurementPlanVersions.revision, 4)).get()!
    expect(aliasRevision.comparableToVersionId).toBeNull()

    // A queryClass flip is the same trap one field over: the class lives on
    // the assignment, not the execution node, and repools the basket a stored
    // answer counts against. Never linked.
    const classFlip = await DraftSession.start(4)
    await classFlip.run('classify-assignments', {
      queryClass: 'branded',
      assignments: [{ targetKey: 'widgets', queryId: queryId('best widget supplier') }],
    })
    expect((await publish(classFlip, 4)).json()).toMatchObject({ published: true, active: { revision: 5 } })
    const classRevision = db.select().from(measurementPlanVersions)
      .where(eq(measurementPlanVersions.revision, 5)).get()!
    expect(classRevision.comparableToVersionId).toBeNull()

    // Adding a Target with an assignment adds execution nodes. The prior runs
    // did not measure them, so this publish keeps today's blank-until-swept
    // semantics: no link.
    const fourth = await DraftSession.start(5)
    await fourth.run('upsert-target', { target: GADGETS_TARGET })
    await fourth.run('apply-assignments', { targetKey: 'gadgets', queryIds: [queryId('widget delivery times')] })
    expect((await publish(fourth, 5)).json()).toMatchObject({ published: true, active: { revision: 6 } })
    const revisionSix = db.select().from(measurementPlanVersions)
      .where(eq(measurementPlanVersions.revision, 6)).get()!
    expect(revisionSix.comparableToVersionId).toBeNull()
  })

  it('publishes additive market metadata without replacing a measured baseline or its stored answers', async () => {
    const initial = await readyDraft()
    await initial.run('upsert-group', { group: { stableKey: 'metro', label: 'Metro', targetKeys: ['widgets'], competitors: [] } })
    expect((await publish(initial, null)).statusCode).toBe(200)
    const originalVersion = db.select().from(measurementPlanVersions).where(eq(measurementPlanVersions.revision, 1)).get()!
    const originalPlan = measurementPlanV2Schema.parse(JSON.parse(originalVersion.canonicalJson))
    const runId = saveCheck(1, 'Northwind Widgets is a measured result.')
    const beforeRuns = db.select().from(runs).all()
    const beforeSnapshots = db.select().from(querySnapshots).all()

    const metadata = await DraftSession.start(1)
    await metadata.run('upsert-market', {
      market: {
        stableKey: 'metro-market',
        label: 'Metro market',
        kind: 'market',
        groupKey: 'metro',
        usageEdges: originalPlan.usageEdges.filter(edge => edge.queryId === queryId('best widget supplier')),
      },
    })
    expect((await publish(metadata, 1)).statusCode).toBe(200)
    const metadataVersion = db.select().from(measurementPlanVersions).where(eq(measurementPlanVersions.revision, 2)).get()!
    expect(metadataVersion.comparableToVersionId).toBe(originalVersion.id)
    const metadataPlan = measurementPlanV2Schema.parse(JSON.parse(metadataVersion.canonicalJson))
    expect(metadataPlan.reportingScopes).toEqual([expect.objectContaining({ stableKey: 'metro-market', groupKey: 'metro' })])

    const report = await request('GET', '/visibility-report?scope=market&scopeKey=metro-market&queryClass=non-brand')
    expect(report.statusCode, report.body).toBe(200)
    expect(report.json()).toMatchObject({
      selection: { run: { id: runId }, measurement: { activeRevision: 2, measuredRevision: 2, awaitingSweep: false, pendingAssignmentCount: 0 } },
      scopeOptions: expect.arrayContaining([expect.objectContaining({ id: 'metro-market', label: 'Metro market', kind: 'market' })]),
    })
    expect(db.select().from(runs).all()).toEqual(beforeRuns)
    expect(db.select().from(querySnapshots).all()).toEqual(beforeSnapshots)
  })

  it('deletes only the active-plan pointer on deactivate', async () => {
    const session = await readyDraft()
    await publish(session, null)
    db.insert(runs).values({ id: 'run_1', projectId: 'prj_northwind', status: 'completed', createdAt: NOW }).run()
    db.insert(schedules).values({
      id: 'sch_1',
      projectId: 'prj_northwind',
      kind: 'answer-visibility',
      cronExpr: '0 9 * * *',
      enabled: true,
      createdAt: NOW,
      updatedAt: NOW,
    }).run()
    const before = {
      versions: db.select().from(measurementPlanVersions).all(),
      segments: db.select().from(measurementSegments).all(),
      queries: db.select().from(queries).all(),
      runs: db.select().from(runs).all(),
      schedules: db.select().from(schedules).all(),
    }

    const wrongRevision = await request('POST', '/measurement-plan/actions/deactivate', { payload: { expectedActiveRevision: 9 } })
    expect(wrongRevision.statusCode).toBe(409)
    expect(db.select().from(measurementPlans).all()).toHaveLength(1)

    const deactivated = await request('POST', '/measurement-plan/actions/deactivate', { payload: { expectedActiveRevision: 1 } })
    expect(deactivated.statusCode, deactivated.body).toBe(200)
    expect(deactivated.json()).toEqual({ deactivated: true, previousRevision: 1 })
    expect(db.select().from(measurementPlans).all()).toEqual([])
    expect(db.select().from(measurementPlanVersions).all()).toEqual(before.versions)
    expect(db.select().from(measurementSegments).all()).toEqual(before.segments)
    expect(db.select().from(queries).all()).toEqual(before.queries)
    expect(db.select().from(runs).all()).toEqual(before.runs)
    expect(db.select().from(schedules).all()).toEqual(before.schedules)
  })
})

describe('measurement setup state', () => {
  it('reports provider readiness with the run preflight selection rules', async () => {
    runnableProviders = ['perplexity']
    expect((await request('GET', '/measurement-setup')).json()).toMatchObject({
      answerVisibilityProviderReady: false,
    })

    db.update(projects).set({ providers: [] }).where(eq(projects.id, 'prj_northwind')).run()
    expect((await request('GET', '/measurement-setup')).json()).toMatchObject({
      answerVisibilityProviderReady: true,
    })

    runnableProviders = []
    expect((await request('GET', '/measurement-setup')).json()).toMatchObject({
      answerVisibilityProviderReady: false,
    })
  })

  it('returns exactly one state in the fixed precedence', async () => {
    const simple = await request('GET', '/measurement-setup')
    expect(measurementSetupResponseSchema.safeParse(simple.json()).success).toBe(true)
    expect(simple.json()).toMatchObject({
      state: 'simple',
      nextAction: 'start_setup',
      mode: 'simple',
      answerVisibilityProviderReady: true,
      activeRevision: null,
    })

    const session = await readyDraft()
    expect((await request('GET', '/measurement-setup')).json()).toMatchObject({
      state: 'setup_in_progress',
      nextAction: 'continue_setup',
      mode: 'draft-only',
      draft: { etag: session.etag },
    })

    await publish(session, null)
    expect((await request('GET', '/measurement-setup')).json()).toMatchObject({
      state: 'awaiting_first_run',
      nextAction: 'run_measurement',
      mode: 'active-v2',
      activeRevision: 1,
      activeSchemaVersion: 2,
    })

    const active = db.select().from(measurementPlanVersions).get()!
    db.insert(runs).values({
      id: 'run_1',
      projectId: 'prj_northwind',
      status: 'completed',
      measurementPlanVersionId: active.id,
      createdAt: NOW,
    }).run()
    expect((await request('GET', '/measurement-setup')).json()).toMatchObject({ state: 'operational', nextAction: 'view_measurement' })

    // A draft over an active v1 is republish_required: republishing is the
    // blocking action, so it outranks setup_in_progress. The draft is present
    // here on purpose — without it the precedence is untested.
    db.update(measurementPlanVersions).set({ schemaVersion: 1 }).where(eq(measurementPlanVersions.id, active.id)).run()
    await DraftSession.start(1)
    expect(db.select().from(measurementPlanDrafts).all()).toHaveLength(1)
    expect((await request('GET', '/measurement-setup')).json()).toMatchObject({
      state: 'republish_required',
      nextAction: 'republish_setup',
      mode: 'active-v1',
      activeSchemaVersion: 1,
    })
  })
})

describe('measurement draft collections', () => {
  it('pages a large draft deterministically without truncating it', async () => {
    const session = await DraftSession.start()
    // 194 is the low end of the range §6 names; the ordering has to be stable
    // whatever order the rows were authored in.
    const labels = Array.from({ length: 194 }, (_, index) => `Property ${String(index).padStart(3, '0')}`)
    const row = db.select().from(measurementPlanDrafts).get()!
    const authoring = JSON.parse(row.authoringJson)
    authoring.targets = [...labels].reverse().map((label, index) => ({
      stableKey: `p${String(193 - index).padStart(3, '0')}`,
      label,
      status: 'included',
      aliases: [],
      urlMatchers: ['northwind.example'],
      source: 'manual',
    }))
    db.update(measurementPlanDrafts).set({ authoringJson: JSON.stringify(authoring) })
      .where(eq(measurementPlanDrafts.id, row.id)).run()
    void session

    const seen: string[] = []
    let cursor: string | null = null
    for (let page = 0; page < 10; page++) {
      const query: string = cursor === null ? '?limit=50' : `?limit=50&cursor=${encodeURIComponent(cursor)}`
      const response = await request('GET', `/measurement-plan/draft/targets${query}`)
      expect(response.statusCode, response.body).toBe(200)
      expect(response.json().totalEstimate).toBe(194)
      for (const target of response.json().items) seen.push(target.label)
      cursor = response.json().nextCursor
      if (cursor === null) break
    }
    expect(seen).toEqual(labels)

    const searched = await request('GET', '/measurement-plan/draft/targets?search=PROPERTY%20007')
    expect(searched.json().items.map((target: { label: string }) => target.label)).toEqual(['Property 007'])
    expect((await request('GET', '/measurement-plan/draft/targets?limit=101')).statusCode).toBe(400)
  })

  it('pages assignments and groups from the same draft', async () => {
    const session = await readyDraft()
    await session.run('upsert-group', { group: { stableKey: 'catalog', label: 'Catalog', targetKeys: ['widgets'] } })
    await session.run('upsert-competitor', {
      groupKey: 'catalog',
      competitor: { stableKey: 'rival', label: 'Rival', domain: 'rival.example', aliases: ['Rival Supply'] },
    })

    const assignments = await request('GET', '/measurement-plan/draft/assignments?limit=1')
    expect(assignments.json().items).toHaveLength(1)
    expect(assignments.json().nextCursor).toEqual(expect.any(String))

    const groups = await request('GET', '/measurement-plan/draft/groups')
    expect(groups.json().items).toEqual([expect.objectContaining({
      stableKey: 'catalog',
      competitors: [expect.objectContaining({ stableKey: 'rival', domain: 'rival.example' })],
    })])

    await session.run('remove-competitor', { groupKey: 'catalog', competitorKey: 'rival' })
    expect((await request('GET', '/measurement-plan/draft/groups')).json().items[0].competitors).toEqual([])
    await session.run('remove-group', { groupKey: 'catalog' })
    expect((await request('GET', '/measurement-plan/draft/groups')).json().items).toEqual([])
  })
})

describe('measurement query assets', () => {
  it('holds ordered references and never deletes a query when the set goes', async () => {
    const first = queryId('best widget supplier')
    const second = queryId('widget delivery times')
    const created = await request('PUT', '/measurement-query-sets/qs-core', {
      payload: { name: 'Core basket', description: null, queryIds: [second, first] },
    })
    expect(created.statusCode, created.body).toBe(201)
    expect(created.json().items.map((item: { queryId: string }) => item.queryId)).toEqual([second, first])

    const replaced = await request('PUT', '/measurement-query-sets/qs-core', {
      payload: { name: 'Core basket', description: 'reordered', queryIds: [first, second] },
    })
    expect(replaced.statusCode).toBe(200)
    expect(replaced.json().items.map((item: { queryId: string }) => item.queryId)).toEqual([first, second])
    expect((await request('GET', '/measurement-query-sets')).json().querySets).toEqual([
      expect.objectContaining({ id: 'qs-core', itemCount: 2 }),
    ])

    const missing = await request('PUT', '/measurement-query-sets/qs-bad', {
      payload: { name: 'Bad', queryIds: ['qry_nope'] },
    })
    expect(missing.statusCode).toBe(404)

    const queriesBefore = db.select().from(queries).all()
    expect((await request('DELETE', '/measurement-query-sets/qs-core')).statusCode).toBe(204)
    expect(db.select().from(queries).all()).toEqual(queriesBefore)
    expect((await request('GET', '/measurement-query-sets/qs-core')).statusCode).toBe(404)
  })

  it('expands a template additively and reports what already existed', async () => {
    const created = await request('PUT', '/measurement-query-templates/tpl-1', {
      payload: { name: 'Supplier questions', pattern: 'best {thing} supplier', variables: ['thing'] },
    })
    expect(created.statusCode, created.body).toBe(201)

    const mismatched = await request('PUT', '/measurement-query-templates/tpl-2', {
      payload: { name: 'Broken', pattern: 'best supplier', variables: ['thing'] },
    })
    expect(mismatched.statusCode).toBe(400)
    expect((await request('GET', '/measurement-query-templates')).json().templates).toMatchObject([
      { id: 'tpl-1', name: 'Supplier questions', pattern: 'best {thing} supplier', variables: ['thing'] },
    ])

    await request('PUT', '/measurement-query-sets/qs-core', { payload: { name: 'Core basket', queryIds: [] } })
    const applied = await request('POST', '/measurement-query-templates/tpl-1/apply', {
      payload: { bindings: [{ thing: 'widget' }, { thing: 'gadget' }], querySetId: 'qs-core' },
    })
    expect(applied.statusCode, applied.body).toBe(200)
    // "best widget supplier" is already a project query, so it is reported
    // rather than duplicated.
    expect(applied.json().existing).toEqual([{ queryId: queryId('best widget supplier'), queryText: 'best widget supplier' }])
    expect(applied.json().created).toEqual([{ queryId: expect.any(String), queryText: 'best gadget supplier' }])
    expect(db.select().from(queries).where(eq(queries.query, 'best gadget supplier')).all()).toHaveLength(1)
    expect((await request('GET', '/measurement-query-sets/qs-core')).json().items.map((item: { queryText: string }) => item.queryText))
      .toEqual(['best widget supplier', 'best gadget supplier'])

    const missingBinding = await request('POST', '/measurement-query-templates/tpl-1/apply', {
      payload: { bindings: [{ other: 'widget' }] },
    })
    expect(missingBinding.statusCode).toBe(400)

    expect((await request('DELETE', '/measurement-query-templates/tpl-1')).statusCode).toBe(204)
    expect(db.select().from(queries).where(eq(queries.query, 'best gadget supplier')).all()).toHaveLength(1)
  })

  // One tracked query per text, ignoring case and surrounding spaces: a
  // template expansion that matches a tracked query in another spelling is
  // that query, and two expansions that differ only in case are one query.
  it('treats an expansion in another case as the tracked query and dedupes expansions by text', async () => {
    expect((await request('PUT', '/measurement-query-templates/tpl-case', {
      payload: { name: 'Supplier questions', pattern: '{thing} supplier', variables: ['thing'] },
    })).statusCode).toBe(201)
    const before = db.select().from(queries).all().length

    const applied = await request('POST', '/measurement-query-templates/tpl-case/apply', {
      payload: { bindings: [{ thing: 'Best Widget' }, { thing: 'best gadget' }, { thing: 'BEST GADGET' }] },
    })
    expect(applied.statusCode, applied.body).toBe(200)
    expect(applied.json().existing).toEqual([{ queryId: queryId('best widget supplier'), queryText: 'best widget supplier' }])
    expect(applied.json().created).toEqual([{ queryId: expect.any(String), queryText: 'best gadget supplier' }])
    expect(db.select().from(queries).all()).toHaveLength(before + 1)
    expect(db.select().from(queries).all().filter(row => row.query.toLowerCase() === 'best widget supplier')).toHaveLength(1)
  })
})

describe('measurement operation receipts', () => {
  it('sweeps expired receipts so the table does not grow without bound', async () => {
    const session = await readyDraft()
    db.update(measurementOperationReceipts).set({ expiresAt: '2020-01-01T00:00:00.000Z' }).run()
    expect(db.select().from(measurementOperationReceipts).all().length).toBeGreaterThan(0)

    await session.run('rename-target', { targetKey: 'widgets', label: 'Widget range' })
    const remaining = db.select().from(measurementOperationReceipts).all()
    expect(remaining).toHaveLength(1)
    expect(remaining[0]!.operation).toBe('rename-target')
  })
})

describe('measurement draft compiled checksum', () => {
  /** Rewrites the stored default context, which no typed action exposes. */
  function setDefaultContext(context: unknown) {
    const row = db.select().from(measurementPlanDrafts).get()!
    const authoring = JSON.parse(row.authoringJson)
    authoring.defaultContext = context
    db.update(measurementPlanDrafts).set({ authoringJson: JSON.stringify(authoring) })
      .where(eq(measurementPlanDrafts.id, row.id)).run()
  }

  async function compiledChecksum(): Promise<string> {
    const response = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(response.statusCode, response.body).toBe(200)
    return response.json().compiledChecksum as string
  }

  it('covers provider configuration, not only the assignment list', async () => {
    await readyDraft()
    const baseline = await compiledChecksum()

    // The same questions against a different model is different work, so the
    // guard the operator reviewed has to notice it.
    setDefaultContext({ providers: ['gemini', 'openai'], models: { gemini: 'gemini-next', openai: 'gpt-test' }, locations: ['nyc'] })
    const remodelled = await compiledChecksum()
    expect(remodelled).not.toBe(baseline)

    // Same configuration, written in another order on another machine.
    setDefaultContext({ providers: ['openai', 'gemini'], models: { openai: 'gpt-test', gemini: 'gemini-next' }, locations: ['nyc'] })
    expect(await compiledChecksum()).toBe(remodelled)

    setDefaultContext({ providers: ['gemini'], models: { gemini: 'gemini-next' }, locations: ['nyc'] })
    expect(await compiledChecksum()).not.toBe(remodelled)
  })

  it('hydrates a pre-fix empty default from the runnable roster and detects roster drift', async () => {
    const session = await readyDraft()
    db.update(projects).set({ providers: [] }).where(eq(projects.id, 'prj_northwind')).run()
    setDefaultContext({ providers: [], locations: ['nyc'] })
    runnableProviders = ['openai']

    const first = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(first.statusCode, first.body).toBe(200)
    expect(first.json()).toMatchObject({ ok: true, compiledChecksum: expect.any(String) })
    expect(first.json().plan.executionNodes.map((node: { context: { providers: string[] } }) => node.context.providers))
      .toEqual([['openai'], ['openai']])

    runnableProviders = ['gemini', 'openai']
    const second = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(second.statusCode, second.body).toBe(200)
    expect(second.json()).toMatchObject({ ok: true, compiledChecksum: expect.any(String) })
    expect(second.json().compiledChecksum).not.toBe(first.json().compiledChecksum)

    const stalePublish = await action('publish', {
      payload: {
        expectedActiveRevision: null,
        expectedCompiledChecksum: first.json().compiledChecksum,
      },
      ifMatch: session.etag,
    })
    expect(stalePublish.statusCode).toBe(409)
    expect(stalePublish.json()).toMatchObject({ error: { code: 'MEASUREMENT_COMPILED_CHECKSUM_CONFLICT' } })
    expect(db.select().from(measurementPlanDrafts).all()).toHaveLength(1)
  })

  it('keeps an explicit empty assignment provider override invalid', async () => {
    const session = await readyDraft()
    db.update(projects).set({ providers: [] }).where(eq(projects.id, 'prj_northwind')).run()
    setDefaultContext({ providers: [], locations: ['nyc'] })
    runnableProviders = ['openai']
    await session.run('apply-assignments', {
      targetKey: 'widgets',
      queryIds: [queryId('best widget supplier')],
      contextOverride: { providers: [] },
    })

    const preview = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json()).toMatchObject({
      ok: false,
      compiledChecksum: null,
      checks: expect.arrayContaining([expect.objectContaining({
        ruleId: 'execution-context-no-provider',
        severity: 'fail',
        path: ['assignments', expect.any(Number), 'contextOverride', 'providers'],
      })]),
    })
  })

  it('keys an execution node on the provider map, so two contexts never collapse into one call', async () => {
    const session = await DraftSession.start()
    await session.run('upsert-target', { target: WIDGETS_TARGET })
    await session.run('upsert-target', { target: GADGETS_TARGET })
    const shared = queryId('best widget supplier')
    await session.run('apply-assignments', { targetKey: 'widgets', queryIds: [shared] })
    // Same question, same location, a different engine: that is a second
    // provider request, not a reuse of the first.
    await session.run('apply-assignments', {
      targetKey: 'gadgets',
      queryIds: [shared],
      contextOverride: { providers: ['gemini'], models: { gemini: 'gemini-test' } },
    })

    const plan = (await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })).json().plan
    const nodes = plan.executionNodes.filter((node: { queryId: string }) => node.queryId === shared)
    expect(nodes).toHaveLength(2)
    expect(nodes.map((node: { context: { providers: string[] } }) => node.context.providers).sort())
      .toEqual([['gemini'], ['gemini', 'openai']])
    expect(new Set(nodes.map((node: { stableKey: string }) => node.stableKey)).size).toBe(2)

    // Reuse across Targets adds a usage edge; it never duplicates a call.
    await session.run('apply-assignments', { targetKey: 'gadgets', queryIds: [queryId('widget delivery times')] })
    await session.run('apply-assignments', { targetKey: 'widgets', queryIds: [queryId('widget delivery times')] })
    const reused = (await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })).json().plan
    const delivery = queryId('widget delivery times')
    expect(reused.executionNodes.filter((node: { queryId: string }) => node.queryId === delivery)).toHaveLength(1)
    expect(reused.usageEdges.filter((edge: { queryId: string }) => edge.queryId === delivery)).toHaveLength(2)
  })

  it('refuses to compile two assignments that claim the same Target and question', async () => {
    await readyDraft()
    const row = db.select().from(measurementPlanDrafts).get()!
    const authoring = JSON.parse(row.authoringJson)
    // Two rows for one pair disagreeing about the class: the compiled document
    // would say both, and nothing downstream could tell which was meant.
    authoring.assignments.push({ ...authoring.assignments[0], queryClass: 'branded', classificationSource: 'operator' })
    db.update(measurementPlanDrafts).set({ authoringJson: JSON.stringify(authoring) })
      .where(eq(measurementPlanDrafts.id, row.id)).run()

    const compiled = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    expect(compiled.json()).toMatchObject({ ok: false, compiledChecksum: null })
    expect(compiled.json().checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ ruleId: 'duplicate-assignment', severity: 'fail' }),
    ]))
  })

  it('does not store a replayable receipt for a publish it refused', async () => {
    const session = await readyDraft()
    const refused = await action('publish', {
      payload: { expectedActiveRevision: null, expectedCompiledChecksum: '0'.repeat(64) },
      ifMatch: session.etag,
      idempotencyKey: 'publish-1',
    })
    expect(refused.statusCode).toBe(409)
    expect(db.select().from(measurementOperationReceipts)
      .where(eq(measurementOperationReceipts.operation, 'publish')).all()).toEqual([])

    // The same key now carries the corrected request and must go through
    // rather than replay a failure that was pinned to it.
    const compiled = await request('POST', '/measurement-plan/draft/actions/compile-preview', { payload: {} })
    const accepted = await action('publish', {
      payload: { expectedActiveRevision: null, expectedCompiledChecksum: compiled.json().compiledChecksum },
      ifMatch: session.etag,
      idempotencyKey: 'publish-1',
    })
    expect(accepted.statusCode, accepted.body).toBe(200)
    expect(accepted.json()).toMatchObject({ published: true, active: { revision: 1 } })
  })
})

describe('measurement draft hierarchy continuity', () => {
  it('keeps published revisions comparable when explicit parent navigation attaches or detaches', async () => {
    const initial = await readyDraft()
    await initial.run('upsert-group', { group: { stableKey: 'metro', label: 'Metro', targetKeys: ['widgets'], competitors: [] } })
    await initial.run('upsert-group', { group: { stableKey: 'submarket', label: 'Submarket', targetKeys: ['widgets'], competitors: [] } })
    const first = await publish(initial, null)
    expect(first.statusCode, first.body).toBe(200)
    const firstVersion = db.select().from(measurementPlanVersions).where(eq(measurementPlanVersions.revision, 1)).get()!
    const firstPlan = measurementPlanV2Schema.parse(JSON.parse(firstVersion.canonicalJson))
    const parentOnly = structuredClone(firstPlan)
    parentOnly.groups.find(group => group.stableKey === 'submarket')!.parentGroupKey = 'metro'
    expect(plansAreLabelOnlyVariants(firstPlan, parentOnly)).toBe(true)
    const changedMembership = structuredClone(firstPlan)
    changedMembership.groups.find(group => group.stableKey === 'metro')!.targetKeys = []
    expect(plansAreLabelOnlyVariants(firstPlan, changedMembership)).toBe(false)
    const changedQuery = structuredClone(firstPlan)
    changedQuery.querySnapshots[0]!.queryText = 'a changed frozen question'
    expect(plansAreLabelOnlyVariants(firstPlan, changedQuery)).toBe(false)
    const changedContext = structuredClone(firstPlan)
    changedContext.executionNodes[0]!.context.models = { ...changedContext.executionNodes[0]!.context.models, openai: 'changed-model' }
    expect(plansAreLabelOnlyVariants(firstPlan, changedContext)).toBe(false)
    const changedProvider = structuredClone(firstPlan)
    changedProvider.executionNodes[0]!.context.providers = ['openai']
    expect(plansAreLabelOnlyVariants(firstPlan, changedProvider)).toBe(false)

    const marketEdge = firstPlan.usageEdges[0]!
    const additiveMarket = structuredClone(firstPlan)
    additiveMarket.reportingScopes = [{ stableKey: 'metro-market', label: 'Metro market', kind: 'market', groupKey: 'metro', usageEdges: [marketEdge] }]
    expect(plansAreLabelOnlyVariants(firstPlan, additiveMarket)).toBe(true)
    const navigationOnlyMarket = structuredClone(additiveMarket)
    navigationOnlyMarket.reportingScopes![0]!.label = 'Metro display name'
    navigationOnlyMarket.reportingScopes![0]!.groupKey = 'submarket'
    expect(plansAreLabelOnlyVariants(additiveMarket, navigationOnlyMarket)).toBe(true)
    const changedMarketPopulation = structuredClone(additiveMarket)
    changedMarketPopulation.reportingScopes![0]!.usageEdges = []
    expect(plansAreLabelOnlyVariants(additiveMarket, changedMarketPopulation)).toBe(false)
    expect(plansAreLabelOnlyVariants(additiveMarket, firstPlan)).toBe(false)

    const attach = await DraftSession.start(1)
    await attach.run('upsert-group', { group: { stableKey: 'submarket', label: 'Submarket', parentGroupKey: 'metro', targetKeys: ['widgets'] } })
    const attached = await publish(attach, 1)
    expect(attached.statusCode, attached.body).toBe(200)
    const attachedVersion = db.select().from(measurementPlanVersions).where(eq(measurementPlanVersions.revision, 2)).get()!
    expect(attachedVersion.compiledChecksum).not.toBe(firstVersion.compiledChecksum)
    expect(attachedVersion.comparableToVersionId).toBe(firstVersion.id)

    const detach = await DraftSession.start(2)
    await detach.run('upsert-group', { group: { stableKey: 'submarket', label: 'Submarket', parentGroupKey: null, targetKeys: ['widgets'] } })
    const detached = await publish(detach, 2)
    expect(detached.statusCode, detached.body).toBe(200)
    const detachedVersion = db.select().from(measurementPlanVersions).where(eq(measurementPlanVersions.revision, 3)).get()!
    expect(detachedVersion.compiledChecksum).not.toBe(attachedVersion.compiledChecksum)
    expect(detachedVersion.comparableToVersionId).toBe(attachedVersion.id)
  })
})

describe('measurement draft hierarchy publish round-trip', () => {
  it('seeds a published hierarchy, retains it through a harmless edit, and republishes it', async () => {
    const initial = await readyDraft()
    await initial.run('upsert-group', { group: { stableKey: 'metro', label: 'Metro', targetKeys: ['widgets'], competitors: [] } })
    await initial.run('upsert-group', { group: { stableKey: 'submarket', label: 'Submarket', parentGroupKey: 'metro', targetKeys: ['widgets'], competitors: [] } })
    const first = await publish(initial, null)
    expect(first.statusCode, first.body).toBe(200)

    const seeded = await DraftSession.start(1)
    const before = (await request('GET', '/measurement-plan/draft')).json().draft.authoring
    expect(before.groups.find((group: { stableKey: string }) => group.stableKey === 'submarket').parentGroupKey).toBe('metro')
    await seeded.run('rename-target', { targetKey: 'widgets', label: 'Widgets refreshed' })
    const second = await publish(seeded, 1)
    expect(second.statusCode, second.body).toBe(200)
    const active = (await request('GET', '/measurement-plan')).json().active.plan
    expect(active.groups.find((group: { stableKey: string }) => group.stableKey === 'submarket')).toMatchObject({ parentGroupKey: 'metro', targetKeys: ['widgets'] })
  })
})
