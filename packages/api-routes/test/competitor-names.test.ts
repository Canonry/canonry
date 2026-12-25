import Fastify from 'fastify'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import {
  competitors, measurementPlanDrafts, measurementPlans, measurementPlanVersions, projects, queries, querySnapshots, runs, type DatabaseClient,
} from '@canonry/canonry-db'
import { canonicalMeasurementPlanV2Json, measurementPlanV2Schema, type CompetitorAutoAlias } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { readCompetitorNames } from '../src/competitor-names.js'
import { apiRoutes } from '../src/index.js'
import { buildMeasurementPlanV2Manifest } from '../src/measurement-report-adapter.js'
import { useSharedRouteFixture } from './route-fixture.js'

const OLD = '2026-08-01T12:00:00.000Z'
const NOW = '2026-08-20T12:00:00.000Z'
const PROJECT = 'project_northwind'

let db: DatabaseClient
let app: ReturnType<typeof Fastify>

beforeAll(async () => {
  db = createTestDatabase()
  db.insert(projects).values({
    id: PROJECT, name: 'northwind', displayName: 'Northwind', canonicalDomain: 'northwind.example', ownedDomains: [],
    country: 'US', language: 'en', providers: ['openai', 'gemini'], locations: [], createdAt: NOW, updatedAt: NOW,
  }).run()
  db.insert(queries).values({ id: 'roofers', projectId: PROJECT, query: 'best roofers near me', createdAt: OLD }).run()
  app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  await app.ready()
})

useSharedRouteFixture(() => ({ app, db }))

function track(domain: string, aliases: string[] = [], names: Partial<typeof competitors.$inferInsert> = {}) {
  db.insert(competitors).values({ id: `rival_${domain}`, projectId: PROJECT, domain, aliases, provenance: 'manual', createdAt: OLD, ...names }).run()
}

/** A name Canonry detected for a site in stored answers. */
const detected = (name: string): CompetitorAutoAlias => ({
  name, directPairs: 3, cooccurrences: 3, namingAnswers: 3, precision: 1, lift: 8, nameCasedAnswers: 3, runs: 3,
  firstSeen: OLD, lastSeen: OLD, addedAt: OLD,
})

let answers = 0
/** One check with an answer for each list of names, as answers write them. */
function check(createdAt: string, provider: string, named: string[][], run: Partial<typeof runs.$inferInsert> = {}) {
  const id = `run_${++answers}`
  db.insert(runs).values({ id, projectId: PROJECT, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt, ...run }).run()
  for (const recommendedCompetitors of named) {
    db.insert(querySnapshots).values({
      id: `answer_${++answers}`, runId: id, queryId: 'roofers', queryText: 'best roofers near me', provider, citationState: 'not-cited',
      answerMentioned: false, answerText: `I recommend ${recommendedCompetitors.join(', ') || 'nobody'}.`,
      citedDomains: [], competitorOverlap: [], recommendedCompetitors, createdAt,
      ...(run.measurementPlanVersionId ? { measurementExecutionId: 'node' } : {}),
    }).run()
  }
}

const read = async (path: string) => {
  const response = await app.inject({ method: 'GET', url: `/api/v1/projects/northwind/${path}` })
  expect(response.statusCode, response.body).toBe(200)
  return response.json()
}

const byDomain = (rows: { domain: string; label: string }[]) => Object.fromEntries(rows.map(row => [row.domain, row.label]))

/** The names `answer-mentions` gives the competitors it checked. */
const mentionNames = async () => Object.fromEntries((await read('answer-mentions?window=all')).brands
  .filter((brand: { domain: string | null }) => brand.domain && brand.domain !== 'northwind.example')
  .map((brand: { domain: string; name: string }) => [brand.domain, brand.name]))

/** What an embed's Mention share card reads. */
const mentionShare = () => read('competitor-suggestions?window=all&queryClass=all&minAnswers=1&limit=10')

const pin = (domain: string, label: string, aliases: string[] = []) => ({ stableKey: domain.replaceAll('.', '-'), domain, label, aliases })
const coast = (pins: ReturnType<typeof pin>[]) => ({ stableKey: 'coast', label: 'Coast', targetKeys: ['inn'], competitors: pins })

let plans = 0
/** Publishes a revision whose one market tracks `pins`, and says how a check under it is stored. */
function publish(revision: number, pins: ReturnType<typeof pin>[]) {
  const checksum = String(revision).repeat(64)
  const plan = measurementPlanV2Schema.parse({
    schemaVersion: 2,
    identities: { projectBrand: { canonicalHost: 'northwind.example', ownedHosts: ['northwind.example'], names: ['Northwind'] } },
    targets: [{
      stableKey: 'inn', label: 'Northwind Inn', aliases: ['Northwind Inn'], urlMatchers: [{ kind: 'host', host: 'northwind.example' }],
      mentionNotApplicable: false, discoveryIdentity: null,
    }],
    groups: [coast(pins)],
    querySnapshots: [{ queryId: 'roofers', queryText: 'best roofers near me', provenance: { source: 'manual', sourceId: null, capturedAt: OLD } }],
    assignments: [{ targetKey: 'inn', queryId: 'roofers', queryClass: 'non-brand', executionNodeKey: 'node' }],
    executionNodes: [{
      stableKey: 'node', queryId: 'roofers', queryText: 'best roofers near me', expectedSnapshots: 1,
      context: { providers: ['openai'], models: {}, location: null },
    }],
    usageEdges: [{ executionNodeKey: 'node', targetKey: 'inn', queryId: 'roofers' }],
    compiledChecksum: checksum,
  })
  // Reads keep a parsed revision by its id, across the tests too.
  const versionId = `plan_${++plans}`
  db.insert(measurementPlanVersions).values({
    id: versionId, projectId: PROJECT, revision, canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum,
    schemaVersion: 2, compiledChecksum: checksum, createdAt: OLD,
  }).run()
  db.insert(measurementPlans).values({ projectId: PROJECT, activeVersionId: versionId, createdAt: OLD, updatedAt: OLD })
    .onConflictDoUpdate({ target: measurementPlans.projectId, set: { activeVersionId: versionId } }).run()
  return { measurementPlanVersionId: versionId, measurementManifest: buildMeasurementPlanV2Manifest(plan) }
}

function draft(pins: ReturnType<typeof pin>[]) {
  db.insert(measurementPlanDrafts).values({
    id: 'draft', projectId: PROJECT, createdBy: 'test', updatedBy: 'test', createdAt: NOW, updatedAt: NOW,
    authoringJson: JSON.stringify({ defaultContext: { providers: ['openai'], locations: [] }, targets: [], assignments: [], groups: [coast(pins)] }),
  }).run()
}

it('names a competitor by its saved name, else as AI answers spell it, else by its full address', () => {
  track('roofcraft.example', ['RoofCraft of Ohio', 'RoofCraft'])
  for (const domain of ['everlast-roofing.example', 'quiet-rival.example', 'peaks.example', 'hotels.com', 'booking.com', 'kayak.com']) track(domain)
  check(NOW, 'openai', [
    ['RoofCraft', 'Everlast Roofing', 'peaks', 'Hotels.com', 'Booking', 'booking.com', 'kayak.com'],
    ['Everlast Roofing', 'everlast roofing', 'Hotels.com', 'Hotels', 'Booking', 'Booking.com'],
  ])
  const nameOf = readCompetitorNames(db, PROJECT).of
  expect(nameOf('roofcraft.example')).toBe('RoofCraft of Ohio')
  // A hyphen in the address is a space in the name.
  expect(nameOf('www.everlast-roofing.example')).toBe('Everlast Roofing')
  // Named after its whole address, or after the word before the ending: the spelling most answers use.
  expect(nameOf('hotels.com')).toBe('Hotels.com')
  expect(nameOf('booking.com')).toBe('Booking')
  // An address in small letters, with or without its ending, is not a name.
  expect(['quiet-rival.example', 'www.quiet-rival.example', 'peaks.example', 'kayak.com'].map(domain => nameOf(domain)))
    .toEqual(['quiet-rival.example', 'quiet-rival.example', 'peaks.example', 'kayak.com'])
})

it('shows a name detected in answers before the address, and never a blocked one', () => {
  track('cwroofs.example', [], { autoAliases: [detected('Clearwater Roofs')] })
  track('lbroofs.example', [], { autoAliases: [detected('Lark Bay Roofs')], blockedAliases: ['Lark Bay Roofs'] })
  const nameOf = readCompetitorNames(db, PROJECT).of
  expect(nameOf('cwroofs.example')).toBe('Clearwater Roofs')
  expect(nameOf('lbroofs.example')).toBe('lbroofs.example')
})

it('shows both addresses when AI answers use one name for two tracked sites', () => {
  for (const domain of ['stayhaven.com', 'stayhaven.co.uk', 'roofcraft.example']) track(domain)
  check(NOW, 'openai', [['Stayhaven', 'RoofCraft'], ['Stayhaven']])
  const nameOf = readCompetitorNames(db, PROJECT).of
  expect(['stayhaven.com', 'stayhaven.co.uk', 'roofcraft.example'].map(domain => nameOf(domain))).toEqual(['stayhaven.com', 'stayhaven.co.uk', 'RoofCraft'])
  // A name in an answer that may mean either site stays as the answer wrote it, like one that means neither.
  const { inAnswer } = readCompetitorNames(db, PROJECT)
  expect(['Stayhaven', 'roofcraft.example', 'Everlast Roofing'].map(written => inAnswer(written))).toEqual(['Stayhaven', 'RoofCraft', 'Everlast Roofing'])
  // A name that has the ending belongs to one of them.
  check(NOW, 'openai', [['Stayhaven.com'], ['Stayhaven.com'], ['Stayhaven.com']])
  expect(['stayhaven.com', 'stayhaven.co.uk'].map(readCompetitorNames(db, PROJECT).of)).toEqual(['Stayhaven.com', 'stayhaven.co.uk'])
})

it('never gives a competitor a name that reads as the project or as another competitor', () => {
  track('northwind.test')
  track('dunes.test')
  track('beachrentals.example', ['Dunes'])
  check(NOW, 'openai', [['Northwind', 'Dunes'], ['Dunes']])
  const { all, inAnswer } = readCompetitorNames(db, PROJECT)
  // The saved "Dunes" stays. Only the one guessed from answers gives way.
  expect(byDomain(all())).toEqual({ 'northwind.test': 'northwind.test', 'dunes.test': 'dunes.test', 'beachrentals.example': 'Dunes' })
  expect(inAnswer('Northwind')).toBe('Northwind')
})

it('names a site nobody tracks as answers spell it, unless a tracked competitor has that name', () => {
  track('roofcraft.example')
  check(NOW, 'openai', [['RoofCraft', 'Everlast']])
  const { all, of } = readCompetitorNames(db, PROJECT)
  expect(['everlast.example', 'roofcraft.test', 'quiet.example'].map(of)).toEqual(['Everlast', 'roofcraft.test', 'quiet.example'])
  expect(all()).toEqual([{ domain: 'roofcraft.example', label: 'RoofCraft' }])
})

it('prefers a written name over the same word in small letters', () => {
  track('shingleco.example')
  check(NOW, 'openai', [['shingleco'], ['shingleco'], ['ShingleCo']])
  expect(readCompetitorNames(db, PROJECT).of('shingleco.example')).toBe('ShingleCo')
})

it('gives a competitor one name on every page, whatever the period, engine or query', async () => {
  track('roofcraft.example')
  track('everlast-roofing.example', ['Everlast Roofing Co'])
  track('quiet-rival.example')
  // Only an old Gemini answer writes RoofCraft as a name.
  check(OLD, 'gemini', [['RoofCraft', 'Everlast Roofing']])
  check(NOW, 'openai', [['Everlast Roofing'], []])
  const names = {
    'roofcraft.example': 'RoofCraft', 'everlast-roofing.example': 'Everlast Roofing Co', 'quiet-rival.example': 'quiet-rival.example',
  }
  for (const filters of ['window=all', 'window=all&provider=openai', 'runId=latest', 'window=all&queryClass=non-brand&groupBy=model']) {
    const report = await read(`analytics/competitors?${filters}`)
    expect(byDomain(report.pinned), filters).toEqual(names)
    for (const group of report.modelComparison?.groups ?? []) expect(byDomain(group.pinned)).toEqual(names)
  }
  expect(byDomain((await read('overview')).competitorNames)).toEqual(names)
  expect(await mentionNames()).toEqual(names)
})

it('counts the same answers whatever a competitor is called', async () => {
  track('roofcraft.example')
  check(OLD, 'openai', [['RoofCraft'], ['ROOFCRAFT Ohio'], ['Peak Roofs']])
  const counts = async () => (await read('analytics/competitors?window=all&queryClass=non-brand')).pinned
    .map((row: { mentionCount: number; shareOfVoice: number }) => [row.mentionCount, row.shareOfVoice])
  const before = await counts()
  expect(before).toEqual([[2, 100]])
  // Another spelling takes over as the name.
  check(NOW, 'openai', [])
  db.update(querySnapshots).set({ recommendedCompetitors: ['Roofcraft'] }).run()
  expect(readCompetitorNames(db, PROJECT).of('roofcraft.example')).toBe('Roofcraft')
  expect(await counts()).toEqual(before)
})

it('counts a competitor whose name starts with the project\'s own in Mention share, under its name', async () => {
  track('northwindroofing.example')
  track('peakroofs.example', ['Peak Roofs of Ohio'])
  check(NOW, 'openai', [['Northwind Roofing'], ['Northwind Roofing', 'Northwind'], ['Northwind', 'Peak Roofs']])
  const { mentionTotals, mostMentioned } = await mentionShare()
  expect(mentionTotals).toEqual({ projectMentions: 3, totalMentions: 6, competitorCount: 2 })
  expect(mostMentioned.map((row: { name: string; answerCount: number }) => [row.name, row.answerCount]))
    .toEqual([['Northwind Roofing', 2], ['Peak Roofs of Ohio', 1]])
})

it('reads answers for their spelling once, and only when a competitor has no saved name', () => {
  track('roofcraft.example', ['RoofCraft of Ohio'])
  for (let i = 0; i < 5; i++) check(NOW, 'openai', [['Everlast']])
  const prepare = vi.spyOn(db.$client, 'prepare')
  onTestFinished(() => prepare.mockRestore())
  const answerReads = () => {
    prepare.mockClear()
    const { all, inAnswer } = readCompetitorNames(db, PROJECT)
    all()
    inAnswer('Everlast')
    return prepare.mock.calls.filter(([sql]) => sql.includes('"recommended_competitors"')).length
  }
  expect(answerReads()).toBe(0)
  track('everlast.example')
  track('quiet-rival.example')
  expect(answerReads()).toBe(1)
})

it('takes the name from an Advanced market, except one that setup made from the address', async () => {
  track('seaside.example', ['Seaside Collection'])
  const run = publish(1, [
    pin('coastal-stays.example', 'Coastal Stays'),
    // Adding only a website fills in the address, or its first word.
    pin('harbor-inn.example', 'harbor-inn.example', ['Harbor Inn & Spa']),
    pin('lakehouse.example', 'lakehouse', ['Lakehouse']),
    pin('seaside.example', 'seaside'),
    pin('dunes.example', 'dunes'),
    pin('nobody.example', 'nobody'),
  ])
  check(NOW, 'openai', [['Dunes', 'Coastal']], run)

  const names = {
    'coastal-stays.example': 'Coastal Stays', 'harbor-inn.example': 'Harbor Inn & Spa', 'lakehouse.example': 'Lakehouse',
    'seaside.example': 'Seaside Collection', 'dunes.example': 'Dunes', 'nobody.example': 'nobody.example',
  }
  for (const scope of ['groupKey=coast', 'scope=all-markets']) {
    expect(byDomain((await read(`analytics/competitors?window=all&${scope}`)).pinned), scope).toEqual(names)
  }
  expect(await mentionNames()).toEqual(names)
  // The project itself tracks only one of them.
  expect(byDomain((await read('overview')).competitorNames)).toEqual(names)
})

it('keeps the name an older plan gave a competitor that only that plan tracked', async () => {
  check(OLD, 'openai', [['Legacy', 'FormerRival', 'Dunes']], publish(1, [
    pin('legacy.example', 'Legacy & Co'), pin('formerrival.example', 'formerrival'), pin('dunes.example', 'The Dunes'),
  ]))
  check(NOW, 'openai', [['Legacy']], publish(2, [pin('dunes.example', 'dunes')]))
  // The older plan named Dunes too. Its name now comes from what is tracked now.
  const names = { 'legacy.example': 'Legacy & Co', 'formerrival.example': 'FormerRival', 'dunes.example': 'Dunes' }
  expect(byDomain((await read('overview')).competitorNames)).toEqual(names)
  expect(await mentionNames()).toEqual(names)
  const { pinned, observed } = await read('analytics/competitors?window=all&scope=all-markets')
  expect(byDomain([...pinned, ...observed])).toEqual(names)
})

it('never shows a name from an unpublished draft', async () => {
  track('harbor.example', ['Harbor Dental'])
  check(NOW, 'openai', [['Harbor Dental'], ['Riverside']])
  draft([pin('harbor.example', 'Harbor Dental, acquisition target'), pin('riverside.example', 'Riverside, acquisition target')])
  for (const path of ['overview', 'analytics/competitors?window=all', 'answer-mentions?window=all']) {
    expect(JSON.stringify(await read(path)), path).not.toContain('acquisition')
  }
  expect((await mentionShare()).mostMentioned.map((row: { name: string }) => row.name)).toEqual(['Harbor Dental', 'Riverside'])
})

it('lists the competitors a draft adds to a market by the names the draft gives them', async () => {
  check(NOW, 'openai', [['Harbor Dental']], publish(1, [pin('harbor.example', 'Harbor Dental')]))
  draft([pin('harbor.example', 'Harbor'), pin('riverside.example', 'Riverside Dental')])
  expect(byDomain((await read('analytics/competitors?window=all&scope=all-markets')).pinned))
    .toEqual({ 'harbor.example': 'Harbor Dental', 'riverside.example': 'Riverside Dental' })
  expect(byDomain((await read('overview')).competitorNames)).toEqual({ 'harbor.example': 'Harbor Dental' })
})
