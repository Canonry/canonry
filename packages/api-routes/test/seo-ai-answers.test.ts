import crypto from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { emptySeoResults, queries, querySnapshots, runs, simpleMeasurementDefinitions } from '@canonry/canonry-db'
import {
  RunKinds, RunStatuses, RunTriggers, SeoCapabilities, buildSimpleMeasurementDefinition, canonicalSimpleMeasurementDefinitionJson, seoAiStanding, seoOverviewSchema,
  type SeoMarketRanking, type SeoOverview, type SeoProfileInput, type SeoRankedKeyword,
} from '@canonry/canonry-contracts'
import { createSeoHarness, seedSeoEvidence, seoProfileFixture } from './seo-fixture.js'
import { measurementPlanV2Fixture, publishPlanV2, seedPlanV2Sweep } from './measurement-plan-v2-fixture.js'

const CHECKED = '2026-10-26T09:00:00.000Z'
const UPDATED = '2026-10-27T12:00:00.000Z'
const target = { kind: 'domain' as const, value: 'alpha.com', includeSubdomains: true }
const provenance = { provider: 'dataforseo' as const, dataset: 'google-labs', engine: 'google' as const, locationCode: 2840, languageCode: 'en', device: 'unspecified' as const, collectedAt: UPDATED, sourceUpdatedAt: null }
const profile: SeoProfileInput = { ...seoProfileFixture, capabilities: [SeoCapabilities['ranked-keywords']], targets: [target], keywords: [] }

const harnesses: ReturnType<typeof createSeoHarness>[] = []
afterEach(async () => { await Promise.all(harnesses.splice(0).map(h => h.close())) })
type Harness = ReturnType<typeof createSeoHarness>
function harness(): Harness { const h = createSeoHarness(); harnesses.push(h); return h }

const ranked = (keyword: string, rankOrganic: number | null): SeoRankedKeyword => ({
  target, keyword, url: 'https://alpha.com/', rankOrganic, rankAbsolute: rankOrganic, searchVolume: 100, estimatedTraffic: 10, cpcUsd: null, keywordDifficulty: null, serpFeatures: [], provenance,
})
const checked = (queryText: string, patch: Partial<SeoMarketRanking> = {}): SeoMarketRanking => ({
  regionKey: 'us', regionLabel: 'US', marketKey: 'us', marketLabel: 'US', queryId: null, queryText, queryClass: 'non-brand', searchText: queryText, locationLabel: 'US',
  target, searchStatus: 'completed', rankOrganic: null, rankAbsolute: null, url: null, depth: 30, competitors: [], provenance, ...patch,
})

async function overviewAfter(h: Harness, input: { profile?: SeoProfileInput; rankedKeywords?: SeoRankedKeyword[]; marketRankings?: SeoMarketRanking[] }): Promise<SeoOverview> {
  const saved = input.profile ?? profile
  const put = await h.app.inject({ method: 'PUT', url: '/api/v1/projects/alpha/seo/profiles/main', payload: saved })
  expect(put.statusCode, put.body).toBe(200)
  seedSeoEvidence(h.db, {
    id: 'update', projectId: 'alpha', profileId: 'main', profile: saved, createdAt: UPDATED, finishedAt: UPDATED, status: 'completed',
    tasks: [{
      request: { capability: SeoCapabilities['ranked-keywords'], target, keywords: [], locationCode: 2840, languageCode: 'en', limit: 100, tag: 'update' },
      results: { ...emptySeoResults(), rankedKeywords: input.rankedKeywords ?? [], marketRankings: input.marketRankings ?? [] },
    }],
  })
  const response = await h.app.inject({ url: '/api/v1/projects/alpha/seo/overview?profileId=main' })
  expect(response.statusCode, response.body).toBe(200)
  return seoOverviewSchema.parse(response.json())
}

/** One answer per entry; null is an answer whose mention could not be measured. */
function seedSimpleCheck(h: Harness, answers: Record<string, Array<boolean | null>>): void {
  h.db.insert(runs).values({ id: 'check', projectId: 'alpha', kind: RunKinds['answer-visibility'], status: RunStatuses.completed, trigger: RunTriggers.manual, createdAt: CHECKED, finishedAt: CHECKED }).run()
  const engines = ['openai', 'gemini', 'perplexity', 'claude']
  const definition = buildSimpleMeasurementDefinition({
    capturedAt: CHECKED, identity: { displayName: 'Alpha', aliases: [], canonicalDomain: 'alpha.com', ownedDomains: [] },
    country: 'US', language: 'en', location: null, engines: engines.map(provider => ({ provider, requestedModel: null })), competitors: [],
    queries: Object.keys(answers).map((queryText, index) => ({ queryId: `q-${index}`, queryText, provenance: 'manual' })),
  })
  h.db.insert(simpleMeasurementDefinitions).values({
    runId: 'check', projectId: 'alpha', definition, capturedAt: CHECKED,
    checksum: crypto.createHash('sha256').update(canonicalSimpleMeasurementDefinitionJson(definition)).digest('hex'),
  }).run()
  Object.entries(answers).forEach(([query, mentions], index) => {
    const queryId = `q-${index}`
    h.db.insert(queries).values({ id: queryId, projectId: 'alpha', query, createdAt: CHECKED }).run()
    mentions.forEach((answerMentioned, engine) => {
      h.db.insert(querySnapshots).values({
        id: `${queryId}-${engine}`, runId: 'check', queryId, queryText: query, provider: engines[engine]!, citationState: 'not-cited',
        answerMentioned, answerText: answerMentioned === null ? null : answerMentioned ? 'Alpha is a good choice.' : 'Another company is a good choice.', citedDomains: [], createdAt: CHECKED,
      }).run()
    })
  })
}

it('calls a search strong on Google through position 10, and in AI answers from half of them', () => {
  expect(seoAiStanding(10, 2, 4)).toBe('both')
  expect(seoAiStanding(10, 1, 4)).toBe('google-only')
  expect(seoAiStanding(11, 2, 4)).toBe('ai-only')
  expect(seoAiStanding(null, 1, 4)).toBe('neither')
})

it('puts each tracked non-brand search’s Google position beside its answers, the ones AI answers miss first', async () => {
  const h = harness()
  seedSimpleCheck(h, {
    'Solar Installer': [false, false, null],
    'solar panels cost': [true, true, false],
    'solar repair': [true, false],
    'heat pumps': [false],
    'alpha reviews': [true, true],
    'not ranked yet': [true],
  })
  const overview = await overviewAfter(h, {
    rankedKeywords: [
      ranked('solar panels cost', 3), ranked('solar installer', 8), ranked('solar installer', 2), ranked('solar repair', 14),
      ranked('alpha reviews', 1), ranked('heat pumps', 25), ranked('untracked search', 1),
    ],
  })
  // The unmeasured answer is in neither count, and the branded query is left out.
  expect(overview.aiAnswers).toEqual({
    checkedAt: CHECKED,
    total: 4,
    items: [
      { keyword: 'solar installer', rankOrganic: 2, answerCount: 2, mentionedCount: 0, standing: 'google-only' },
      { keyword: 'solar repair', rankOrganic: 14, answerCount: 2, mentionedCount: 1, standing: 'ai-only' },
      { keyword: 'solar panels cost', rankOrganic: 3, answerCount: 3, mentionedCount: 2, standing: 'both' },
      { keyword: 'heat pumps', rankOrganic: 25, answerCount: 1, mentionedCount: 0, standing: 'neither' },
    ],
  })
})

it('reads tracked-query positions when the source has no ranked searches, and never guesses one', async () => {
  const h = harness()
  seedSimpleCheck(h, { 'in one market': [true], 'in two markets': [true], 'not found': [true], unfinished: [true] })
  const overview = await overviewAfter(h, {
    marketRankings: [
      checked('in one market', { rankOrganic: 4, rankAbsolute: 4 }),
      checked('in two markets', { rankOrganic: 1 }), checked('in two markets', { marketKey: 'eu', rankOrganic: 9 }),
      checked('not found'),
      checked('unfinished', { searchStatus: 'partial', depth: 10 }),
    ],
  })
  expect(overview.aiAnswers?.items.map(row => [row.keyword, row.rankOrganic, row.standing])).toEqual([
    ['not found', null, 'ai-only'],
    ['in one market', 4, 'both'],
  ])
})

it('counts a Property’s own answers on an Advanced project', async () => {
  const h = harness()
  const plan = measurementPlanV2Fixture()
  const versionId = publishPlanV2(h.db, 'alpha', plan, CHECKED)
  seedPlanV2Sweep(h.db, {
    projectId: 'alpha', runId: 'check', versionId, plan, createdAt: CHECKED,
    answer: ({ provider }) => ({ answerText: provider === 'openai' ? 'Harbor Homes is a good choice.' : 'Bayside Homes is a good choice.' }),
  })
  const overview = await overviewAfter(h, { profile: { ...profile, scope: { kind: 'project', expectedPlanRevision: 1 } }, rankedKeywords: [ranked('homes near harbor', 5), ranked('northstar reviews', 1)] })
  expect(overview.aiAnswers).toMatchObject({ checkedAt: CHECKED, total: 1, items: [{ keyword: 'homes near harbor', rankOrganic: 5, answerCount: 2 }] })
})

it('leaves the list out when nothing tracked ranks, and shows an empty one before the first check', async () => {
  const none = harness()
  expect((await overviewAfter(none, { rankedKeywords: [ranked('untracked search', 1)] })).aiAnswers).toBeUndefined()
  const unchecked = harness()
  unchecked.db.insert(queries).values({ id: 'q', projectId: 'alpha', query: 'solar installer', createdAt: CHECKED }).run()
  expect((await overviewAfter(unchecked, { rankedKeywords: [ranked('solar installer', 1)] })).aiAnswers).toEqual({ checkedAt: null, total: 0, items: [] })
})
