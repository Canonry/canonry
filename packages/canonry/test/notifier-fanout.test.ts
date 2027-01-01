import { mockWebhookDelivery } from './helpers/mock-webhook-delivery.js'
import { it, expect, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { deliverWebhook, measurementRunCompleteness } from '@canonry/canonry-api-routes'
import { CitationStates, RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import type { CitationState, LocationContext, MentionIdentity, RunStatus, RunTrigger, WebhookPayload } from '@canonry/canonry-contracts'
import { createSchemaFixture } from '../../db/test/fixture.js'
import {
  projects,
  queries,
  querySnapshots,
  runs,
  notifications,
  auditLog,
} from '@canonry/canonry-db'
import { Notifier } from '../src/notifier.js'

mockWebhookDelivery()

// Regression suite for #480 fan-out behavior in the citation-change notifier.
// The pre-#480 logic compared `runs[0]` vs `runs[1]` for the run-completed
// webhook, which under --all-locations fan-out compared the sibling location's
// CURRENT run as if it were "previous" — firing spurious citation.lost /
// citation.gained events on every multi-location sweep.

const PREVIOUS_AT = '2026-10-01T00:00:00.000Z'
const CURRENT_AT = '2026-10-03T00:00:00.000Z'
const CURRENT_FINISHED_AT = '2026-10-03T00:00:02.000Z'
const LOCATION = { label: 'florida', city: 'Orlando', region: 'Florida', country: 'US' }
const MICHIGAN: LocationContext = { label: 'michigan', city: 'Detroit', region: 'Michigan', country: 'US' }
/**
 * `Planned` runs carry a measurement manifest but no measurement plan version:
 * they take the project-level comparison with the incomplete-manifest gate.
 * As in every plan run, only the answers say which location was asked from.
 * Sweeps of a schema v2 plan are covered in notifier-advanced.test.ts.
 */
const MODES = ['Simple', 'Planned'] as const

/** The stored mention fields of one answer; omitted fields are stored null. */
interface StoredMention { answerText?: string | null; answerMentioned?: boolean | null; mentionIdentity?: MentionIdentity | null }
/** Answers that never wrote the project's name, so every older harness case compares two equal mentions. */
const NO_MENTION: StoredMention = { answerMentioned: false }
/** How an answer is saved when its engine ignored the location its run asked from. OpenRouter always does. */
const IGNORED = { location: null, supportedContext: { status: 'ignored' as const } }
const IGNORES_LOCATION = 'openrouter:acme/scout-1'

function notificationHarness(
  planned: boolean, locations: LocationContext[] = [LOCATION],
  events: WebhookPayload['event'][] = ['citation.gained', 'citation.lost'],
  tracked = [{ queryId: 'roof-query', query: 'roof coating' }],
  /** Every seeded run holds the same answer from each of these engines. */
  engines = ['gemini'],
) {
  const db = createSchemaFixture()
  const projectId = 'probe-notifications'
  db.insert(projects).values({
    id: projectId, name: 'probe-notifications', displayName: 'Probe Notifications',
    canonicalDomain: 'coatings.example', country: 'US', language: 'en',
    locations, createdAt: PREVIOUS_AT, updatedAt: CURRENT_AT,
  }).run()
  db.insert(queries).values(tracked.map(({ queryId, query }) => ({
    id: queryId, projectId, query, createdAt: PREVIOUS_AT,
  }))).run()
  db.insert(notifications).values({
    id: 'citation-hook', projectId, channel: 'webhook', enabled: true,
    config: { url: 'https://hooks.example/citations', events },
    createdAt: PREVIOUS_AT, updatedAt: PREVIOUS_AT,
  }).run()

  function snapshot(
    runId: string, createdAt: string, citationState: CitationState,
    context: LocationContext = LOCATION, provider = 'gemini',
    executionId: string | null = planned ? `roof-${provider}-execution` : null,
    mention: StoredMention = NO_MENTION,
  ) {
    db.insert(querySnapshots).values({
      id: `${runId}${provider === 'gemini' ? '' : `-${provider}`}-snapshot`,
      runId, queryId: 'roof-query', queryText: 'roof coating', provider,
      ...(provider === IGNORES_LOCATION ? IGNORED : { location: context.label }), citationState,
      answerText: mention.answerText ?? null, answerMentioned: mention.answerMentioned ?? null,
      mentionIdentity: mention.mentionIdentity ?? null,
      citedDomains: citationState === CitationStates.cited ? ['coatings.example'] : [],
      measurementExecutionId: executionId, requestedContext: context, createdAt,
    }).run()
  }

  function seed(
    id: string, createdAt: string, citationState: CitationState,
    trigger: RunTrigger = RunTriggers.manual, status: RunStatus = RunStatuses.completed,
    finishedAt: string | null = createdAt,
    slot: { context?: LocationContext; provider?: string; mention?: StoredMention } = {},
  ) {
    const context = slot.context ?? LOCATION
    const providers = slot.provider ? [slot.provider] : engines
    db.insert(runs).values({
      id, projectId, kind: RunKinds['answer-visibility'], trigger, status,
      location: planned ? null : context.label, createdAt, finishedAt,
      measurementManifest: planned ? {
        schemaVersion: 1,
        expectedSlots: providers.map(provider => ({ executionId: `roof-${provider}-execution`, queryText: 'roof coating', provider, context })),
      } : null,
    }).run()
    if (status !== RunStatuses.completed) return
    for (const provider of providers) snapshot(id, createdAt, citationState, context, provider, undefined, slot.mention)
  }

  async function complete(runId = 'current', origin?: 'fill') {
    await new Notifier(db, 'https://canonry.test').onRunCompleted(runId, projectId, origin ? { origin } : undefined)
  }

  function assertDelivered(expected: WebhookPayload[]) {
    // SQLite may return different queries and engines in any order. Keep event
    // order, multiplicity and every field of every delivered transition exact.
    const byQuery = (payload: WebhookPayload) => ({
      ...payload, transitions: [...payload.transitions].sort((a, b) => a.query.localeCompare(b.query) || a.provider.localeCompare(b.provider)),
    })
    expect(vi.mocked(deliverWebhook).mock.calls.map(([, body]) => byQuery(body as WebhookPayload))).toEqual(expected.map(byQuery))
    expect(db.select().from(auditLog).all().map(row => ({
      projectId: row.projectId, actor: row.actor, action: row.action,
      entityType: row.entityType, entityId: row.entityId, diff: JSON.parse(row.diff!),
    }))).toEqual(expected.map(payload => ({
      projectId, actor: 'scheduler', action: 'notification.sent',
      entityType: 'notification', entityId: 'citation-hook', diff: { event: payload.event, error: null },
    })))
  }

  async function dispatch(expectedEvent: 'citation.gained' | 'citation.lost' | null) {
    await complete()
    assertDelivered(expectedEvent === null ? [] : [expectedPayload(expectedEvent,
      { id: 'current', status: 'completed', finishedAt: CURRENT_FINISHED_AT }, [{
        query: 'roof coating', provider: 'gemini', location: 'florida',
        from: expectedEvent === 'citation.gained' ? 'not-cited' : 'cited',
        to: expectedEvent === 'citation.gained' ? 'cited' : 'not-cited',
      }])])
  }
  return { db, projectId, seed, snapshot, complete, assertDelivered, dispatch }
}

/** None of the tracked queries names "Probe Notifications". */
function expectedPayload(
  event: WebhookPayload['event'], run: WebhookPayload['run'], transitions: WebhookPayload['transitions'],
): WebhookPayload {
  return {
    source: 'canonry', event,
    project: { name: 'probe-notifications', canonicalDomain: 'coatings.example' },
    run, transitions: transitions.map(transition => ({ ...transition, queryClass: 'non-brand' })),
    dashboardUrl: 'https://canonry.test/projects/probe-notifications',
  }
}

const WINNER_CASES = [
  { policy: 'later finish beats larger ID', flFinish: '2026-10-03T00:00:03.000Z', miFinish: CURRENT_FINISHED_AT, winner: 'current-fl', loser: 'current-mi', winnerFinish: '2026-10-03T00:00:03.000Z' },
  { policy: 'larger ID breaks equal finish', flFinish: CURRENT_FINISHED_AT, miFinish: CURRENT_FINISHED_AT, winner: 'current-mi', loser: 'current-fl', winnerFinish: CURRENT_FINISHED_AT },
] as const
// Each policy sees both callback orders. A complete manifest uses the same
// election as a run without a manifest.
it.each(WINNER_CASES.flatMap((row, index) => [
  { ...row, mode: 'Simple', order: index === 0 ? 'winner first' : 'loser first' },
  { ...row, mode: 'Planned', order: index === 0 ? 'loser first' : 'winner first' },
]))(
  '$mode delivers one combined fanout loss: $policy, $order', async ({ mode, order, flFinish, miFinish, winner, loser, winnerFinish }) => {
    // The second engine ignores its location and moves as the first does: it
    // lost Michigan's citation too, and nothing in Florida.
    const { db, projectId, seed, complete, assertDelivered } = notificationHarness(
      mode === 'Planned', [LOCATION, MICHIGAN], undefined, undefined, ['gemini', IGNORES_LOCATION],
    )
    seed('previous-fl', PREVIOUS_AT, CitationStates['not-cited'])
    seed('previous-mi', PREVIOUS_AT, CitationStates.cited, RunTriggers.manual, RunStatuses.completed, PREVIOUS_AT, { context: MICHIGAN })
    seed('current-fl', CURRENT_AT, CitationStates['not-cited'], RunTriggers.manual, RunStatuses.completed, flFinish)
    seed('current-mi', CURRENT_AT, CitationStates['not-cited'], RunTriggers.manual, RunStatuses.completed, miFinish, { context: MICHIGAN })
    db.insert(runs).values({
      id: 'queued-traffic', projectId, kind: RunKinds['traffic-sync'], status: RunStatuses.queued,
      trigger: RunTriggers.scheduled, createdAt: CURRENT_AT,
    }).run()
    const expected = expectedPayload('citation.lost', { id: winner, status: 'completed', finishedAt: winnerFinish }, [
      { query: 'roof coating', provider: 'gemini', location: 'michigan', from: 'cited', to: 'not-cited' },
      { query: 'roof coating', provider: IGNORES_LOCATION, location: null, from: 'cited', to: 'not-cited' },
    ])
    await complete(order === 'winner first' ? winner : loser)
    assertDelivered(order === 'winner first' ? [expected] : [])
    await complete(order === 'winner first' ? loser : winner)
    assertDelivered([expected])
  },
)

it.each([
  { mode: 'Simple', status: RunStatuses.queued },
  { mode: 'Planned', status: RunStatuses.running },
])(
  '$mode waits for a $status fanout sibling before delivering its eligible loss', async ({ mode, status }) => {
    // Michigan stays cited, which never hides Florida's loss, also for the
    // engine that ignores its location.
    const { db, seed, snapshot, complete, assertDelivered } = notificationHarness(
      mode === 'Planned', [LOCATION, MICHIGAN], undefined, undefined, ['gemini', IGNORES_LOCATION],
    )
    seed('previous-fl', PREVIOUS_AT, CitationStates.cited)
    seed('previous-mi', PREVIOUS_AT, CitationStates.cited, RunTriggers.manual, RunStatuses.completed, PREVIOUS_AT, { context: MICHIGAN })
    seed('current-fl', CURRENT_AT, CitationStates['not-cited'], RunTriggers.manual, RunStatuses.completed, CURRENT_FINISHED_AT)
    seed('current-mi', CURRENT_AT, CitationStates.cited, RunTriggers.manual, status, null, { context: MICHIGAN })
    await complete('current-fl')
    assertDelivered([])
    db.update(runs).set({ status: RunStatuses.completed, finishedAt: '2026-10-03T00:00:03.000Z' }).where(eq(runs.id, 'current-mi')).run()
    snapshot('current-mi', CURRENT_AT, CitationStates.cited, MICHIGAN)
    snapshot('current-mi', CURRENT_AT, CitationStates.cited, MICHIGAN, IGNORES_LOCATION)
    await complete('current-mi')
    assertDelivered([expectedPayload('citation.lost', { id: 'current-mi', status: 'completed', finishedAt: '2026-10-03T00:00:03.000Z' }, [
      { query: 'roof coating', provider: 'gemini', location: 'florida', from: 'cited', to: 'not-cited' },
      { query: 'roof coating', provider: IGNORES_LOCATION, location: null, from: 'cited', to: 'not-cited' },
    ])])
  },
)

it.each(MODES)('%s emits no citation event without a prior answer from that location, then uses the stored prior group', async mode => {
  const { seed, complete, assertDelivered } = notificationHarness(mode === 'Planned', [LOCATION, MICHIGAN])
  seed('current-fl', CURRENT_AT, CitationStates.cited, RunTriggers.manual, RunStatuses.completed, CURRENT_FINISHED_AT)
  seed('current-mi', CURRENT_AT, CitationStates.cited, RunTriggers.manual, RunStatuses.completed, CURRENT_FINISHED_AT, { context: MICHIGAN })
  await complete('current-mi')
  assertDelivered([])
  const gained = (...locations: string[]) => expectedPayload('citation.gained', { id: 'current-mi', status: 'completed', finishedAt: CURRENT_FINISHED_AT },
    locations.map(location => ({ query: 'roof coating', provider: 'gemini', location, from: 'not-cited', to: 'cited' })))
  // Michigan was not asked before, so its first answer gains nothing.
  seed('previous-fl', PREVIOUS_AT, CitationStates['not-cited'])
  await complete('current-mi')
  assertDelivered([gained('florida')])
  seed('previous-mi', PREVIOUS_AT, CitationStates['not-cited'], RunTriggers.manual, RunStatuses.completed, PREVIOUS_AT, { context: MICHIGAN })
  await complete('current-mi')
  assertDelivered([gained('florida'), gained('florida', 'michigan')])
})

it('holds a correctly bound missing-slot loss until stored fill, without sending run.completed twice', async () => {
  const { db, seed, snapshot, complete, assertDelivered } = notificationHarness(true, [LOCATION], ['run.completed', 'citation.gained', 'citation.lost'])
  seed('previous', PREVIOUS_AT, CitationStates.cited, RunTriggers.manual, RunStatuses.completed, PREVIOUS_AT, { provider: 'openai' })
  seed('current', CURRENT_AT, CitationStates['not-cited'], RunTriggers.manual, RunStatuses.partial, CURRENT_FINISHED_AT, { provider: 'openai' })
  db.update(runs).set({ measurementManifest: { schemaVersion: 1, expectedSlots: [
    { executionId: 'e1', queryText: 'roof coating', provider: 'openai', context: LOCATION },
    { executionId: 'e2', queryText: 'roof coating', provider: 'gemini', context: LOCATION },
  ] } }).where(eq(runs.id, 'current')).run()
  snapshot('current', CURRENT_AT, CitationStates['not-cited'], LOCATION, 'openai', 'e1')
  expect(measurementRunCompleteness(db, 'current')).toEqual({ planned: true, executed: 1, expected: 2, complete: false })
  await complete()
  const partial = expectedPayload('run.completed', { id: 'current', status: 'partial', finishedAt: CURRENT_FINISHED_AT }, [])
  assertDelivered([partial])
  snapshot('current', CURRENT_AT, CitationStates['not-cited'], LOCATION, 'gemini', 'e2')
  db.update(runs).set({ status: RunStatuses.completed, error: null }).where(eq(runs.id, 'current')).run()
  expect(measurementRunCompleteness(db, 'current')).toEqual({ planned: true, executed: 2, expected: 2, complete: true })
  await complete('current', 'fill')
  assertDelivered([partial, expectedPayload('citation.lost', { id: 'current', status: 'completed', finishedAt: CURRENT_FINISHED_AT }, [
    { query: 'roof coating', provider: 'openai', location: 'florida', from: 'cited', to: 'not-cited' },
  ])])
})

const HISTORY_CASES = [
  { name: 'false gain', previous: CitationStates.cited, probe: CitationStates['not-cited'], current: CitationStates.cited, event: null, probes: 1 },
  { name: 'false loss', previous: CitationStates['not-cited'], probe: CitationStates.cited, current: CitationStates['not-cited'], event: null, probes: 1 },
  { name: 'real gain', previous: CitationStates['not-cited'], probe: CitationStates.cited, current: CitationStates.cited, event: 'citation.gained', probes: 1 },
  { name: 'real loss', previous: CitationStates.cited, probe: CitationStates['not-cited'], current: CitationStates['not-cited'], event: 'citation.lost', probes: 1 },
  { name: 'history beyond the eight-row window', previous: CitationStates['not-cited'], probe: CitationStates.cited, current: CitationStates.cited, event: 'citation.gained', probes: 9 },
  { name: 'ordinary gain', previous: CitationStates['not-cited'], probe: CitationStates.cited, current: CitationStates.cited, event: 'citation.gained', probes: 0 },
  { name: 'ordinary loss', previous: CitationStates.cited, probe: CitationStates['not-cited'], current: CitationStates['not-cited'], event: 'citation.lost', probes: 0 },
] as const

it.each(MODES.flatMap(mode => HISTORY_CASES.map(row => ({ mode, ...row }))))(
  '$mode ignores stored probes in citation history: $name', async ({ mode, previous, probe, current, event, probes }) => {
    const { seed, dispatch } = notificationHarness(mode === 'Planned')
    seed('z-previous', PREVIOUS_AT, previous)
    for (let index = 0; index < probes; index++) {
      seed(`probe-${index}`, `2026-10-02T00:${String(index).padStart(2, '0')}:00.000Z`, probe, RunTriggers.probe)
    }
    seed('current', CURRENT_AT, current, RunTriggers.manual, RunStatuses.completed, CURRENT_FINISHED_AT)
    await dispatch(event)
  },
)

const GROUP_CASES = ['pending sibling', 'completed winner', 'previous population', 'current population'] as const
it.each(MODES.flatMap(mode => GROUP_CASES.map(poison => ({ mode, poison }))))(
  '$mode ignores stored probes in citation groups: $poison', async ({ mode, poison }) => {
    const { seed, dispatch } = notificationHarness(mode === 'Planned')
    seed('z-previous', PREVIOUS_AT, CitationStates.cited)
    seed('current', CURRENT_AT, CitationStates['not-cited'], RunTriggers.manual, RunStatuses.completed, CURRENT_FINISHED_AT)
    seed(
      'zz-probe', poison === 'previous population' ? PREVIOUS_AT : CURRENT_AT,
      CitationStates['not-cited'], RunTriggers.probe,
      poison === 'pending sibling' ? RunStatuses.running : RunStatuses.completed,
      poison === 'pending sibling' ? null
        : poison === 'completed winner' ? '2026-10-03T00:00:03.000Z'
          : poison === 'previous population' ? '2026-10-01T00:00:01.000Z' : '2026-10-03T00:00:01.000Z',
    )
    await dispatch('citation.lost')
  },
)

// A spot check (a run limited to a list of queries) is not a sweep. It is never
// the sweep a later sweep diffs against: with it as the baseline, a loss it
// happened to see first is hidden and a query it saw uncited reads as gained.
const SPOT_CHECK_CASES = [
  { name: 'false gain', previous: CitationStates.cited, spot: CitationStates['not-cited'], current: CitationStates.cited, event: null },
  { name: 'hidden loss', previous: CitationStates.cited, spot: CitationStates['not-cited'], current: CitationStates['not-cited'], event: 'citation.lost' },
] as const
it.each(MODES.flatMap(mode => SPOT_CHECK_CASES.map(row => ({ mode, ...row }))))(
  '$mode never diffs a sweep against a spot check: $name', async ({ mode, previous, spot, current, event }) => {
    const { db, seed, dispatch } = notificationHarness(mode === 'Planned')
    seed('z-previous', PREVIOUS_AT, previous)
    seed('spot-check', '2026-10-02T00:00:00.000Z', spot)
    db.update(runs).set({ queries: ['roof coating'] }).where(eq(runs.id, 'spot-check')).run()
    seed('current', CURRENT_AT, current, RunTriggers.manual, RunStatuses.completed, CURRENT_FINISHED_AT)
    await dispatch(event)
  },
)

it.each(MODES)('%s sends run.completed for a spot check and no change events', async mode => {
  const { db, seed, complete, assertDelivered } = notificationHarness(mode === 'Planned', [LOCATION], ['run.completed', 'citation.gained', 'citation.lost'])
  seed('previous', PREVIOUS_AT, CitationStates.cited)
  seed('spot-check', CURRENT_AT, CitationStates['not-cited'], RunTriggers.manual, RunStatuses.completed, CURRENT_FINISHED_AT)
  db.update(runs).set({ queries: ['roof coating'] }).where(eq(runs.id, 'spot-check')).run()
  await complete('spot-check')
  // Diffed against the cited sweep before it, this would also send citation.lost.
  assertDelivered([expectedPayload('run.completed', { id: 'spot-check', status: 'completed', finishedAt: CURRENT_FINISHED_AT }, [])])
})

// Local (no web access) returns no sources, so its citation is never measured.
// Its first sweep after the upgrade must not report its older stored misses
// moving to `not-measured`, while a measured engine's real loss still fires.
it.each(MODES)('%s reports no transition into or out of a citation that was not measured', async mode => {
  const { db, seed, complete, assertDelivered } = notificationHarness(mode === 'Planned', [LOCATION], ['run.completed', 'citation.gained', 'citation.lost'])
  seed('previous', PREVIOUS_AT, CitationStates.cited)
  seed('current', CURRENT_AT, CitationStates['not-cited'], RunTriggers.manual, RunStatuses.completed, CURRENT_FINISHED_AT)
  const local = (runId: string, createdAt: string, citationState: CitationState) => ({
    id: `${runId}-local-snapshot`, runId, queryId: 'roof-query', queryText: 'roof coating', provider: 'local',
    location: LOCATION.label, citationState, answerMentioned: true, citedDomains: [],
    // Recorded by the Local adapter: it has no retrieval step.
    retrievalStatus: 'not-applicable' as const,
    measurementExecutionId: mode === 'Planned' ? 'roof-local-execution' : null, requestedContext: LOCATION, createdAt,
  })
  // The older row stored a miss for Local; the new one stores `not-measured`.
  db.insert(querySnapshots).values([
    local('previous', PREVIOUS_AT, CitationStates['not-cited']),
    local('current', CURRENT_AT, CitationStates['not-measured']),
  ]).run()
  if (mode === 'Planned') {
    for (const runId of ['previous', 'current']) {
      db.update(runs).set({ measurementManifest: { schemaVersion: 1, expectedSlots: [
        { executionId: 'roof-gemini-execution', queryText: 'roof coating', provider: 'gemini', context: LOCATION },
        { executionId: 'roof-local-execution', queryText: 'roof coating', provider: 'local', context: LOCATION },
      ] } }).where(eq(runs.id, runId)).run()
    }
  }

  await complete()
  const finished = { id: 'current', status: 'completed', finishedAt: CURRENT_FINISHED_AT }
  const geminiLoss = [{ query: 'roof coating', provider: 'gemini', location: 'florida', from: 'cited', to: 'not-cited' }]
  assertDelivered([
    expectedPayload('run.completed', finished, geminiLoss),
    expectedPayload('citation.lost', finished, geminiLoss),
  ])
})

// Mention changes are their own events: a brand named in the answer text,
// compared apart from the answer's source links. The project is "Probe
// Notifications"; the answer text decides the mention, read as the timeline
// reads it.
const NAMES_BRAND = 'For roof coating, Probe Notifications is a strong choice.'
const NAMES_OTHER = 'For roof coating, Acme Roofing is a strong choice.'
const UNCHECKED: StoredMention = {}
const ALL_RUN_EVENTS: WebhookPayload['event'][] = ['run.completed', 'citation.lost', 'citation.gained', 'mention.lost', 'mention.gained']
const FINISHED = { id: 'current', status: 'completed', finishedAt: CURRENT_FINISHED_AT }
const lostMentions = (...texts: string[]) => texts.map(query => ({
  query, provider: 'gemini', location: 'florida', from: 'mentioned', to: 'not-mentioned',
}))
const gainedMentions = (...texts: string[]) => texts.map(query => ({
  query, provider: 'gemini', location: 'florida', from: 'not-mentioned', to: 'mentioned',
}))

// One history per query. The citation holds throughout, so only mentions
// can change. Neither unchecked answer nor the unchanged verdict may leak
// into either notification.
const MENTION_CASES: ReadonlyArray<{ query: string; previous: StoredMention; current: StoredMention }> = [
  { query: 'roof coating', previous: { answerText: NAMES_BRAND }, current: { answerText: NAMES_OTHER } },
  { query: 'flat roof sealant', previous: { answerText: NAMES_OTHER }, current: { answerText: NAMES_BRAND } },
  { query: 'roof coating companies', previous: { answerText: NAMES_BRAND }, current: { answerText: NAMES_BRAND, mentionIdentity: 'wrong-subject' } },
  { query: 'roof restoration', previous: { answerText: NAMES_OTHER, answerMentioned: true }, current: { answerText: NAMES_BRAND, answerMentioned: false } },
  { query: 'roof coating reviews', previous: { answerMentioned: true }, current: { answerMentioned: false } },
  { query: 'roof maintenance', previous: UNCHECKED, current: { answerText: NAMES_BRAND } },
  { query: 'commercial roof coating', previous: { answerText: NAMES_BRAND }, current: UNCHECKED },
  { query: 'roof waterproofing', previous: { answerText: NAMES_BRAND }, current: { answerText: NAMES_BRAND } },
]

it.each(MODES)('%s delivers exactly the lost and gained mentions across two sweeps', async mode => {
  const planned = mode === 'Planned'
  const answers = MENTION_CASES.map((row, index) => ({
    ...row, queryId: `roof-query-${index}`, executionId: `roof-execution-${index}`,
  }))
  const { db, projectId, complete, assertDelivered } = notificationHarness(planned, [LOCATION], ALL_RUN_EVENTS, answers)
  const expectedSlots = answers.map(({ executionId, query }) => ({
    executionId, queryText: query, provider: 'gemini', context: LOCATION,
  }))
  for (const [id, createdAt, finishedAt] of [['previous', PREVIOUS_AT, PREVIOUS_AT], ['current', CURRENT_AT, CURRENT_FINISHED_AT]] as const) {
    db.insert(runs).values({
      id, projectId, kind: RunKinds['answer-visibility'], trigger: RunTriggers.manual, status: RunStatuses.completed,
      location: planned ? null : LOCATION.label, createdAt, finishedAt,
      measurementManifest: planned ? { schemaVersion: 1, expectedSlots } : null,
    }).run()
    db.insert(querySnapshots).values(answers.map(row => ({
      id: `${id}-${row.queryId}`, runId: id, queryId: row.queryId, queryText: row.query, provider: 'gemini',
      location: LOCATION.label, requestedContext: LOCATION, measurementExecutionId: planned ? row.executionId : null,
      createdAt, citationState: CitationStates.cited, citedDomains: ['coatings.example'], ...row[id],
    }))).run()
  }
  await complete()
  assertDelivered([
    expectedPayload('run.completed', FINISHED, []),
    expectedPayload('mention.lost', FINISHED, lostMentions('roof coating', 'roof coating companies', 'roof coating reviews')),
    expectedPayload('mention.gained', FINISHED, gainedMentions('flat roof sealant', 'roof restoration')),
  ])
})

it.each(MODES)('%s reports a lost citation and a gained mention on one answer as separate events', async mode => {
  const { seed, complete, assertDelivered } = notificationHarness(mode === 'Planned', [LOCATION], ALL_RUN_EVENTS)
  seed('previous', PREVIOUS_AT, CitationStates.cited, RunTriggers.manual, RunStatuses.completed, PREVIOUS_AT, { mention: { answerText: NAMES_OTHER } })
  seed('current', CURRENT_AT, CitationStates['not-cited'], RunTriggers.manual, RunStatuses.completed, CURRENT_FINISHED_AT, { mention: { answerText: NAMES_BRAND } })
  await complete()
  const lostCitation = [{ query: 'roof coating', provider: 'gemini', location: 'florida', from: 'cited', to: 'not-cited' }]
  assertDelivered([
    // run.completed keeps carrying citation transitions only.
    expectedPayload('run.completed', FINISHED, lostCitation),
    expectedPayload('citation.lost', FINISHED, lostCitation),
    expectedPayload('mention.gained', FINISHED, gainedMentions('roof coating')),
  ])
})

// Merging two spellings of a query moves both spellings' answers onto the
// kept one, so a sweep that asked both holds two answers for one key, here one
// that used the location and one that ignored it. It was cited, and mentioned,
// if either answer was, and an answer that was never measured or checked says
// neither; the order the two rows are stored in never decides an alert.
it.each([
  { name: 'cited and named again: no change', citationState: CitationStates.cited, answerText: NAMES_BRAND, mergedNow: {}, lost: false },
  { name: 'neither now: both lost', citationState: CitationStates['not-cited'], answerText: NAMES_OTHER, mergedNow: { citationState: CitationStates['not-measured'], answerText: null }, lost: true },
].flatMap(row => ['a', 'z'].map(order => ({ ...row, order }))))('reads a sweep that answered two merged spellings as one answer per engine: $name ($order)', async ({ citationState, answerText, mergedNow, lost, order }) => {
  const { db, seed, complete, assertDelivered } = notificationHarness(false, [LOCATION], ALL_RUN_EVENTS)
  // The kept spelling was cited and named the brand; the merged one never is
  // or does. Its id sorts before or after the kept answer's, so either is read last.
  seed('previous', PREVIOUS_AT, CitationStates.cited, RunTriggers.manual, RunStatuses.completed, PREVIOUS_AT, { mention: { answerText: NAMES_BRAND } })
  seed('current', CURRENT_AT, citationState, RunTriggers.manual, RunStatuses.completed, CURRENT_FINISHED_AT, { mention: { answerText } })
  db.update(querySnapshots).set(IGNORED).where(eq(querySnapshots.runId, 'previous')).run()
  const merged = (runId: string, createdAt: string) => ({
    id: `${runId}-${order}-merged-snapshot`, runId, queryId: 'roof-query', queryText: 'Roof coating', provider: 'gemini',
    location: LOCATION.label, citationState: CitationStates['not-cited'], answerText: NAMES_OTHER, citedDomains: [],
    requestedContext: LOCATION, createdAt,
  })
  // A deleted query's answers name no tracked query, so its loss is never sent.
  const deleted = { queryId: null, queryText: 'roof paint' }
  db.insert(querySnapshots).values([
    merged('previous', PREVIOUS_AT), { ...merged('current', CURRENT_AT), ...IGNORED, ...mergedNow },
    { ...merged('previous', PREVIOUS_AT), ...deleted, id: 'previous-deleted', citationState: CitationStates.cited, answerText: NAMES_BRAND },
    { ...merged('current', CURRENT_AT), ...deleted, id: 'current-deleted' },
  ]).run()
  await complete()
  const lostCitation = [{ query: 'roof coating', provider: 'gemini', location: 'florida', from: 'cited', to: 'not-cited' }]
  assertDelivered(lost
    ? [
        expectedPayload('run.completed', FINISHED, lostCitation),
        expectedPayload('citation.lost', FINISHED, lostCitation),
        expectedPayload('mention.lost', FINISHED, lostMentions('roof coating')),
      ]
    : [expectedPayload('run.completed', FINISHED, [])])
})

it('sends a mention event only to the webhooks that list it', async () => {
  const { db, projectId, seed, complete } = notificationHarness(false, [LOCATION], ['citation.lost', 'citation.gained'])
  db.insert(notifications).values({
    id: 'mention-hook', projectId, channel: 'webhook', enabled: true,
    config: { url: 'https://hooks.example/mentions', events: ['mention.lost'] },
    createdAt: PREVIOUS_AT, updatedAt: PREVIOUS_AT,
  }).run()
  seed('previous', PREVIOUS_AT, CitationStates.cited, RunTriggers.manual, RunStatuses.completed, PREVIOUS_AT, { mention: { answerText: NAMES_BRAND } })
  seed('current', CURRENT_AT, CitationStates.cited, RunTriggers.manual, RunStatuses.completed, CURRENT_FINISHED_AT, { mention: { answerText: NAMES_OTHER } })
  await complete()
  expect(vi.mocked(deliverWebhook).mock.calls.map(([target, body]) => [target.url.href, body])).toEqual([
    ['https://hooks.example/mentions', expectedPayload('mention.lost', FINISHED, lostMentions('roof coating'))],
  ])
})
