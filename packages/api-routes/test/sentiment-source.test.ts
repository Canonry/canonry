import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, queries, runs, querySnapshots, simpleMeasurementDefinitions, measurementPlanVersions, sentimentWorkItems, type DatabaseClient } from '@canonry/canonry-db'
import { buildSimpleMeasurementDefinition, canonicalMeasurementPlanV2Json, compileBrandAliases, createSentimentEvaluationDefinition, hostOf, matcherMatchesText, normalizeProjectAliases, sentimentClassifierInputSchema, SENTIMENT_NON_BRAND_QUERY_LIMIT, type MeasurementPlanV2 } from '@canonry/canonry-contracts'
import { SentimentService } from '../src/sentiment-service.js'
import { selectSentimentSources, type SentimentSourceAssessment } from '../src/sentiment-source.js'
import { sentimentClassifierInput, sentimentHash } from '../src/sentiment-input.js'
import { measurementPlanV2Fixture } from './measurement-plan-v2-fixture.js'
import { buildMeasurementPlanV2Manifest } from '../src/measurement-report-adapter.js'

let db: DatabaseClient
const now = '2026-09-28T00:00:00.000Z'
beforeEach(() => {
  db = createTestDatabase();
  db.insert(projects).values({ id: 'p', name: 'test', displayName: 'Changed live name', canonicalDomain: 'changed.example', country: 'US', language: 'fr', createdAt: now, updatedAt: now }).run()
  db.insert(queries).values({ id: 'q', projectId: 'p', query: 'Original reviews', createdAt: now }).run()
})
afterEach(() => { db.$client.close() })
function simple(status = 'completed', trigger = 'manual', kind = 'answer-visibility') {
  db.insert(runs).values({ id: 'r', projectId: 'p', kind, status, trigger, createdAt: now }).run()
  const definition = buildSimpleMeasurementDefinition({ capturedAt: now, identity: { displayName: 'Original', aliases: ['Original Co'], canonicalDomain: 'https://Original.Example/about', ownedDomains: [] }, country: 'US', language: 'en', location: null, engines: [{ provider: 'openai', requestedModel: 'gpt-test' }], queries: [{ queryId: 'q', queryText: 'Original reviews', provenance: null }] })
  db.insert(simpleMeasurementDefinitions).values({ runId: 'r', projectId: 'p', definition, checksum: 'test', capturedAt: now }).run()
}
// The stored execution identity as job-runner stamps it; `language` is absent on runs from before the stamp.
const stampedIdentity = (language?: string) => ({ schemaVersion: 1 as const, providers: ['gemini', 'openai'], models: {}, checksum: 'a'.repeat(64), ...(language ? { language } : {}) })
function advancedPlan(plan: MeasurementPlanV2 = measurementPlanV2Fixture(), id = 'v') {
  db.insert(measurementPlanVersions).values({ id, projectId: 'p', revision: 1, canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum: id, schemaVersion: 2, compiledChecksum: plan.compiledChecksum, createdAt: now }).run()
  return plan
}
function advancedRun(runId: string, plan: MeasurementPlanV2, identity: ReturnType<typeof stampedIdentity> | null, versionId = 'v') {
  db.insert(runs).values({ id: runId, projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', measurementPlanVersionId: versionId, measurementManifest: buildMeasurementPlanV2Manifest(plan), measurementExecutionIdentity: identity, createdAt: now }).run()
  for (const node of plan.executionNodes) for (const provider of node.context.providers) db.insert(querySnapshots).values({ id: `${runId}-${node.stableKey}-${provider}`, runId, measurementExecutionId: node.stableKey, queryText: node.queryText, provider, model: 'gpt-test', servedModel: 'gpt-test-v1', answerText: 'Harbor Homes and Bayside Homes offer homes.', rawResponse: JSON.stringify({ payload: 'x'.repeat(4096) }), citationState: 'cited', createdAt: now }).run()
}
const service = () => new SentimentService(db, { install: () => ({ enabled: true, ready: true, model: 'jev-1.13.0', reason: null }), previewSecret: 'fixture', now: () => new Date(now) })
function snapshot(id = 's', execution?: string, provider = 'openai') {
  db.insert(querySnapshots).values({ id, runId: 'r', queryId: 'q', queryText: 'Original reviews', provider, model: 'gpt-test', servedModel: 'gpt-test-v1', answerText: 'Original Co provides excellent service. Details at https://Original.Example/about.', citationState: 'cited', createdAt: now, ...(execution ? { measurementExecutionId: execution } : {}) }).run()
}
describe('sentiment frozen source selection', () => {
  it('retains the frozen Simple query after its live query is deleted', () => {
    simple(); snapshot()
    db.delete(queries).where(eq(queries.id, 'q')).run()
    const selected = selectSentimentSources(db, 'p', { runId: 'r' })
    expect(selected.assessments).toHaveLength(1)
    expect(selected.assessments[0]!.edges[0]!.queryKey).toBe('q')
  })
  it('uses frozen identity and language, preserving original URLs and source spans', () => {
    simple(); snapshot()
    const selected = selectSentimentSources(db, 'p', { runId: 'r' })
    expect(selected.assessments).toHaveLength(1)
    const input = sentimentClassifierInput(selected.assessments[0]!, createSentimentEvaluationDefinition())
    expect(input.subject.displayName).toBe('Original')
    expect(input.subject.urls).toEqual(['https://Original.Example/about'])
    expect(input.language).toBe('en')
    expect(input.sourceTextHash).toBe(sentimentHash(input.sourceText))
    for (const span of input.sentences) expect(input.sourceText.slice(span.start, span.end)).toBe(span.text)
    expect(selected.sourceCoverage).toEqual({ expected: 1, completed: 1 })
  })
  it.each([['completed', 'probe', 'answer-visibility'], ['failed', 'manual', 'answer-visibility'], ['partial', 'manual', 'answer-visibility'], ['completed', 'manual', 'site-audit']])('excludes ineligible source %s %s %s', (status, trigger, kind) => {
    simple(status, trigger, kind); snapshot()
    expect(selectSentimentSources(db, 'p', { runId: 'r' }).assessments).toEqual([])
  })
  it('rejects missing Simple provider slots despite completed status', () => {
    simple()
    expect(selectSentimentSources(db, 'p', { runId: 'r' }).skipped['incomplete-run']).toBe(1)
  })
  it('selects Advanced markets by exact frozen usage edges and deduplicates shared subjects', () => {
    const plan = measurementPlanV2Fixture()
    plan.assignments.forEach(assignment => { assignment.queryClass = 'branded' })
    plan.usageEdges.push({ executionNodeKey: 'exec-brand', targetKey: 'harbor', queryId: 'q-second-brand' })
    plan.assignments.push({ executionNodeKey: 'exec-brand', targetKey: 'harbor', queryId: 'q-second-brand', queryClass: 'branded' })
    plan.reportingScopes = [
      { stableKey: 'nearby-market', label: 'Nearby', kind: 'market', usageEdges: plan.usageEdges.filter(edge => edge.executionNodeKey === 'exec-nearby') },
      { stableKey: 'brand-market', label: 'Brand', kind: 'market', usageEdges: plan.usageEdges.filter(edge => edge.executionNodeKey === 'exec-brand' && edge.queryId === 'q-brand') },
      { stableKey: 'second-market', label: 'Second', kind: 'market', usageEdges: plan.usageEdges.filter(edge => edge.queryId === 'q-second-brand') },
    ]
    db.insert(measurementPlanVersions).values({ id: 'v', projectId: 'p', revision: 1, canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum: 'x', schemaVersion: 2, compiledChecksum: plan.compiledChecksum, createdAt: now }).run()
    db.insert(runs).values({ id: 'r', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', measurementPlanVersionId: 'v', measurementManifest: buildMeasurementPlanV2Manifest(plan), measurementExecutionIdentity: stampedIdentity('en'), createdAt: now }).run()
    snapshot('s1', 'exec-nearby'); snapshot('s2', 'exec-nearby', 'gemini'); snapshot('s3', 'exec-brand'); snapshot('s4', 'exec-brand', 'gemini')
    const all = selectSentimentSources(db, 'p', { runId: 'r' })
    expect(all.assessments).toHaveLength(6)
    const market = selectSentimentSources(db, 'p', { runId: 'r', marketKey: 'brand-market' })
    expect(market.assessments).toHaveLength(2)
    expect(market.assessments.every(item => item.edges.some(edge => edge.queryKey === 'q-brand'))).toBe(true)
    const second = selectSentimentSources(db, 'p', { runId: 'r', marketKey: 'second-market' })
    expect(second.assessments).toEqual(market.assessments)
    expect(market.assessments[0]!.edges.map(edge => edge.queryKey)).toEqual(['q-brand', 'q-second-brand'])
    expect(all.assessments[0]!.language).toBe('en')
    const service = new SentimentService(db, { install: () => ({ enabled: true, ready: true, model: 'jev-1.13.0', reason: null }), previewSecret: 'fixture', now: () => new Date(now) })
    service.configure('p', { enabled: true })
    const firstPreview = service.preview('p', { runId: 'r', marketKey: 'brand-market' })
    service.submit('p', firstPreview.previewToken!, 'first-market', 'fixture')
    const secondPreview = service.preview('p', { runId: 'r', marketKey: 'second-market' })
    service.submit('p', secondPreview.previewToken!, 'second-market', 'fixture')
    const work = db.select().from(sentimentWorkItems).all()
    expect(work).toHaveLength(2)
    expect(sentimentClassifierInputSchema.parse(work[0]!.input).context.usageEdges.map(edge => edge.marketId)).toEqual(['brand-market', 'second-market'])
    expect(sentimentClassifierInputSchema.parse(work[0]!.input).context.usageEdges.map(edge => edge.queryId)).toEqual(['q-brand', 'q-second-brand'])
    db.insert(measurementPlanVersions).values({ id: 'v2', projectId: 'p', revision: 2, canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum: 'y', schemaVersion: 2, compiledChecksum: plan.compiledChecksum, createdAt: now }).run()
    db.insert(runs).values({ id: 'later-advanced', projectId: 'p', kind: 'answer-visibility', status: 'partial', trigger: 'manual', measurementPlanVersionId: 'v2', measurementManifest: buildMeasurementPlanV2Manifest(plan), createdAt: '2026-09-29T00:00:00.000Z' }).run()
    db.insert(runs).values({ id: 'latest-simple', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: '2026-09-30T00:00:00.000Z' }).run()
    expect(service.summary('p', { mode: 'advanced', revision: 1, queryClass: 'branded', scope: 'project' }).selection).toMatchObject({ runId: 'r', revision: 1, mode: 'advanced' })
    expect(service.summary('p', { mode: 'advanced', queryClass: 'branded', scope: 'project' }).selection).toMatchObject({ runId: 'later-advanced', revision: 2, mode: 'advanced' })
  })

  it('matches a Simple subject by its frozen display name when the stored aliases are empty', () => {
    // normalizeProjectAliases strips the display name, so this is the stored shape of a brand with no extra aliases.
    expect(normalizeProjectAliases('Acme Roofing', ['Acme Roofing'])).toEqual([])
    db.insert(runs).values({ id: 'r', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: now }).run()
    const definition = buildSimpleMeasurementDefinition({ capturedAt: now, identity: { displayName: 'Acme Roofing', aliases: [], canonicalDomain: 'acmeroofing.example', ownedDomains: [] }, country: 'US', language: 'en', location: null, engines: [{ provider: 'openai', requestedModel: 'gpt-test' }], queries: [{ queryId: 'q', queryText: 'best roof repair companies', provenance: null }] })
    expect(definition.queries[0]!.queryClass).toBe('non-brand')
    db.insert(simpleMeasurementDefinitions).values({ runId: 'r', projectId: 'p', definition, checksum: 'test', capturedAt: now }).run()
    const answer = 'Acme Roofing is a top pick for roof repairs. Other firms are slower.'
    db.insert(querySnapshots).values({ id: 's', runId: 'r', queryId: 'q', queryText: 'best roof repair companies', provider: 'openai', model: 'gpt-test', servedModel: 'gpt-test-v1', answerText: answer, citationState: 'not-cited', createdAt: now }).run()
    const [assessment] = selectSentimentSources(db, 'p', { runId: 'r', queryClass: 'non-brand' }).assessments
    expect(assessment!.subject).toMatchObject({ name: 'Acme Roofing', mentionNotApplicable: false })
    expect(assessment!.subject.aliases).toContain('Acme Roofing')
    // The classifier's non-brand pre-gate matches frozen aliases, qualified aliases and URL hosts only.
    const input = sentimentClassifierInput(assessment!, createSentimentEvaluationDefinition())
    const gate = compileBrandAliases([...input.subject.aliases, ...input.subject.qualifiedAliases, ...input.subject.urls.flatMap(url => hostOf(url) ?? [])])
    expect(matcherMatchesText(gate, input.sourceText)).toBe(true)
  })

  it.each([['an identity stamped before language provenance', stampedIdentity()], ['no execution identity', null]])('skips an Advanced run with %s instead of storing an unsupported language', (_label, identity) => {
    const plan = advancedPlan()
    advancedRun('legacy', plan, identity)
    const selected = selectSentimentSources(db, 'p', { runId: 'legacy', queryClass: 'non-brand' })
    expect(selected.assessments).toEqual([])
    expect(selected.skipped).toEqual({ 'legacy-missing-language': 1 })
    const sentiment = service()
    sentiment.configure('p', { enabled: true })
    const preview = sentiment.preview('p', { runId: 'legacy', queryClass: 'non-brand' })
    expect(preview.eligibleAssessments).toBe(0)
    expect(preview.skipped).toEqual([{ runId: 'legacy', reason: 'legacy-missing-language', count: 1 }])
    advancedRun('stamped', plan, stampedIdentity('en-US'))
    const stamped = selectSentimentSources(db, 'p', { runId: 'stamped', queryClass: 'non-brand' })
    expect(stamped.assessments).toHaveLength(4)
    expect(new Set(stamped.assessments.map(item => item.language))).toEqual(new Set(['en-US']))
  })

  it('reports answers excluded only by query class for Simple and Advanced selections', () => {
    db.insert(queries).values({ id: 'q-category', projectId: 'p', query: 'best service providers', createdAt: now }).run()
    db.insert(runs).values({ id: 'r', projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: now }).run()
    const definition = buildSimpleMeasurementDefinition({ capturedAt: now, identity: { displayName: 'Original', aliases: [], canonicalDomain: 'original.example', ownedDomains: [] }, country: 'US', language: 'en', location: null, engines: [{ provider: 'openai', requestedModel: 'gpt-test' }], queries: [{ queryId: 'q', queryText: 'Original reviews', provenance: null }, { queryId: 'q-category', queryText: 'best service providers', provenance: null }] })
    expect(definition.queries.map(query => query.queryClass)).toEqual(['branded', 'non-brand'])
    db.insert(simpleMeasurementDefinitions).values({ runId: 'r', projectId: 'p', definition, checksum: 'test', capturedAt: now }).run()
    snapshot('s-brand')
    db.insert(querySnapshots).values({ id: 's-category', runId: 'r', queryId: 'q-category', queryText: 'best service providers', provider: 'openai', model: 'gpt-test', servedModel: 'gpt-test-v1', answerText: 'Original is a good option.', citationState: 'not-cited', createdAt: now }).run()
    expect(selectSentimentSources(db, 'p', { runId: 'r' })).toMatchObject({ skipped: { 'excluded-non-brand': 1 }, assessments: [{ snapshotId: 's-brand' }] })
    expect(selectSentimentSources(db, 'p', { runId: 'r', queryClass: 'non-brand' })).toMatchObject({ skipped: { 'excluded-branded': 1 }, assessments: [{ snapshotId: 's-category' }] })
    // Answers another filter already excludes are not attributed to the class.
    expect(selectSentimentSources(db, 'p', { runId: 'r', provider: 'gemini' }).skipped).toEqual({})
    const sentiment = service()
    sentiment.configure('p', { enabled: true })
    expect(sentiment.preview('p', { runId: 'r' }).skipped).toEqual([{ runId: 'r', reason: 'excluded-non-brand', count: 1 }])

    const plan = advancedPlan()
    advancedRun('advanced', plan, stampedIdentity('en'))
    // exec-brand is branded for one Property; exec-nearby is non-brand for two, on two engines each.
    expect(selectSentimentSources(db, 'p', { runId: 'advanced' })).toMatchObject({ skipped: { 'excluded-non-brand': 4 } })
    expect(selectSentimentSources(db, 'p', { runId: 'advanced' }).assessments).toHaveLength(2)
    expect(selectSentimentSources(db, 'p', { runId: 'advanced', queryClass: 'non-brand' }).skipped).toEqual({ 'excluded-branded': 2 })
  })

  it('keeps a pre-feature Simple sidecar at an empty qualified list and its pre-feature subject hash', () => {
    simple(); snapshot()
    expect(db.select().from(simpleMeasurementDefinitions).get()!.definition.identity).not.toHaveProperty('qualifiedAliases')
    const [assessment] = selectSentimentSources(db, 'p', { runId: 'r' }).assessments
    expect(assessment!.subject.identityAliases).toEqual([])
    const input = sentimentClassifierInput(assessment!, createSentimentEvaluationDefinition())
    expect(input.subject).toEqual({ id: 'p', displayName: 'Original', aliases: ['Original', 'Original Co'], qualifiedAliases: [], urls: ['https://Original.Example/about'], mentionNotApplicable: false })
    // Pinned before qualified aliases existed: a run that never opted in keeps every stored assessment's identity.
    expect(input.subjectHash).toBe('81fe08656c9a877d6b4024cb828d081abdfba1d7be6d60d8d98e827bd63b9ff1')
  })

  it('sends an opted-in Simple sidecar\'s frozen qualified aliases, sorted, whatever the live project says', () => {
    const subjectFor = (runId: string, qualifiedAliases?: string[], storedAs?: string[]) => {
      db.insert(runs).values({ id: runId, projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: now }).run()
      const built = buildSimpleMeasurementDefinition({ capturedAt: now, identity: { displayName: 'Original', aliases: ['Original Co', 'ORGNYC', 'ORG NYC'], canonicalDomain: 'https://Original.Example/about', ownedDomains: [], qualifiedAliases }, country: 'US', language: 'en', location: null, engines: [{ provider: 'openai', requestedModel: 'gpt-test' }], queries: [{ queryId: 'q', queryText: 'Original reviews', provenance: null }] })
      // `storedAs` writes the row's list directly, as a sidecar not produced by the builder.
      const definition = storedAs ? { ...built, identity: { ...built.identity, qualifiedAliases: storedAs } } : built
      db.insert(simpleMeasurementDefinitions).values({ runId, projectId: 'p', definition, checksum: runId, capturedAt: now }).run()
      db.insert(querySnapshots).values({ id: `${runId}-s`, runId, queryId: 'q', queryText: 'Original reviews', provider: 'openai', model: 'gpt-test', servedModel: 'gpt-test-v1', answerText: 'ORG NYC provides excellent service.', citationState: 'cited', createdAt: now }).run()
      const [assessment] = selectSentimentSources(db, 'p', { runId }).assessments
      return { assessment: assessment!, input: sentimentClassifierInput(assessment!, createSentimentEvaluationDefinition()) }
    }
    db.update(projects).set({ aliases: ['Original Co'], qualifiedAliases: [] }).where(eq(projects.id, 'p')).run()
    const qualified = subjectFor('qualified', ['ORGNYC', 'ORG NYC'])
    expect(qualified.assessment.subject.identityAliases).toEqual(['ORG NYC', 'ORGNYC'])
    expect(qualified.input.subject.qualifiedAliases).toEqual(['ORG NYC', 'ORGNYC'])
    // Mention names are unchanged: one spelling per brand key, as before.
    expect(qualified.input.subject.aliases).toEqual(['Original', 'Original Co', 'ORGNYC'])

    // The same frozen identity without the list differs only there, and so does its hash.
    const plain = subjectFor('plain')
    expect(plain.input.subject).toEqual({ ...qualified.input.subject, qualifiedAliases: [] })
    expect(plain.input.subjectHash).not.toBe(qualified.input.subjectHash)

    // A stored list in another order is the same identity, with the same hash.
    const unsorted = subjectFor('unsorted', undefined, ['ORGNYC', 'ORG NYC'])
    expect(unsorted.assessment.subject.identityAliases).toEqual(['ORG NYC', 'ORGNYC'])
    expect(unsorted.input.subjectHash).toBe(qualified.input.subjectHash)
  })

  it('passes an Advanced Property\'s frozen identity phrases through as qualified aliases', () => {
    const plan = measurementPlanV2Fixture()
    plan.targets[0]!.identityAliases = ['Harbor Homes Northbridge']
    advancedPlan(plan)
    advancedRun('advanced', plan, stampedIdentity('en'))
    const selected = selectSentimentSources(db, 'p', { runId: 'advanced', queryClass: 'non-brand' }).assessments
    const harbor = selected.filter(item => item.subject.key === 'harbor')
    const bayside = selected.filter(item => item.subject.key === 'bayside')
    expect(harbor.length).toBeGreaterThan(0)
    expect(bayside.length).toBeGreaterThan(0)
    for (const item of harbor) {
      expect(item.subject.identityAliases).toEqual(['Harbor Homes Northbridge'])
      expect(sentimentClassifierInput(item, createSentimentEvaluationDefinition()).subject.qualifiedAliases).toEqual(['Harbor Homes Northbridge'])
    }
    for (const item of bayside) expect(item.subject.identityAliases).toEqual([])
  })

  it('gives every Simple assessment the run\'s own non-brand queries, whatever the project tracks later', () => {
    const track = (runId: string, texts: readonly string[]) => {
      const definition = buildSimpleMeasurementDefinition({ capturedAt: now, identity: { displayName: 'Original', aliases: [], canonicalDomain: 'original.example', ownedDomains: [] }, country: 'US', language: 'en', location: null, engines: [{ provider: 'openai', requestedModel: 'gpt-test' }],
        queries: ['Original alternatives', ...texts].map(queryText => ({ queryId: queryText, queryText, provenance: null })) })
      db.insert(runs).values({ id: runId, projectId: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: now }).run()
      db.insert(simpleMeasurementDefinitions).values({ runId, projectId: 'p', definition, checksum: runId, capturedAt: now }).run()
      for (const query of definition.queries) {
        db.insert(queries).values({ id: query.queryId, projectId: 'p', query: query.queryText, createdAt: now }).onConflictDoNothing().run()
        db.insert(querySnapshots).values({ id: `${runId} ${query.queryId}`, runId, queryId: query.queryId, queryText: query.queryText, provider: 'openai', model: 'gpt-test', servedModel: 'gpt-test-v1', answerText: 'Original is sold here.', citationState: 'cited', createdAt: now }).run()
      }
      return (queryClass: 'branded' | 'non-brand') => selectSentimentSources(db, 'p', { runId, queryClass }).assessments
    }
    const told = (assessment: SentimentSourceAssessment) => sentimentClassifierInput(assessment, createSentimentEvaluationDefinition()).context.nonBrandQueries!

    const short = ['waterproof hiking boots', 'wide trail shoes']
    const assessed = track('short', short)
    db.insert(queries).values({ id: 'later', projectId: 'p', query: 'steel valves', createdAt: now }).run()
    const [branded] = assessed('branded')
    expect(told(branded!)).toEqual(short)
    // The non-brand answers are judged with the same list, and it is not part of who the subject is.
    expect(assessed('non-brand').map(told)).toEqual([short, short])
    expect(sentimentClassifierInput({ ...branded!, nonBrandQueries: [] }, createSentimentEvaluationDefinition()).subjectHash).toBe(sentimentClassifierInput(branded!, createSentimentEvaluationDefinition()).subjectHash)
    expect(track('none', [])('branded').map(told)).toEqual([[]])

    // A basket over the limit, grouped by city as baskets are: what is sent still names every city.
    const cities = ['Austin', 'Boise', 'Tulsa']
    const long = cities.flatMap(city => Array.from({ length: 10 }, (_, index) => `hiking boots in ${city} style ${index}`))
    const sent = told(track('long', long)('branded')[0]!)
    expect(sent).toHaveLength(SENTIMENT_NON_BRAND_QUERY_LIMIT)
    expect(sent).toEqual(long.filter(text => sent.includes(text)))
    for (const city of cities) expect(sent.some(text => text.includes(city)), city).toBe(true)
    // The next run sends the same ones; replacing one of them changes that one only.
    const edited = long.map(text => text === sent[0] ? 'insulated winter boots' : text)
    expect(told(track('again', long)('branded')[0]!)).toEqual(sent)
    expect(told(track('edited', edited)('branded')[0]!).filter(text => sent.includes(text))).toEqual(sent.slice(1))
  })

  it('gives an Advanced Property only its own non-brand queries, once each and up to the limit, on branded answers too', () => {
    const plan = measurementPlanV2Fixture()
    const nearby = plan.executionNodes[0]!
    const track = (targetKey: string, node: typeof nearby, queryClass: 'branded' | 'non-brand' = 'non-brand') => {
      if (!plan.executionNodes.includes(node)) plan.executionNodes.push(node)
      plan.assignments.push({ targetKey, queryId: node.queryId, queryClass, executionNodeKey: node.stableKey })
      plan.usageEdges.push({ targetKey, queryId: node.queryId, executionNodeKey: node.stableKey })
    }
    // Both Properties track `homes near harbor`. Harbor asks it from a second location; Bayside alone also asks about lofts.
    track('harbor', { ...nearby, stableKey: 'exec-nearby-inland', context: { ...nearby.context, location: { label: 'Inland', city: 'Inland', region: 'EX', country: 'US' } } })
    const loft = { queryId: 'q-loft', queryText: 'loft apartments by the bay' }
    plan.querySnapshots.push({ ...loft, provenance: { source: 'manual', sourceId: null, capturedAt: now } })
    track('bayside', { ...nearby, ...loft, stableKey: 'exec-loft' })
    // Lakeside has a branded query only, and Hillside more non-brand ones than one request carries.
    for (const [stableKey, label] of [['lakeside', 'Lakeside Homes'], ['hillside', 'Hillside Homes']] as const) plan.targets.push({ ...plan.targets[0]!, stableKey, label, aliases: [label], urlMatchers: [{ kind: 'host', host: `${stableKey}.example` }] })
    track('lakeside', plan.executionNodes.find(node => node.stableKey === 'exec-brand')!, 'branded')
    const many = Array.from({ length: SENTIMENT_NON_BRAND_QUERY_LIMIT + 3 }, (_, index) => ({ queryId: `q-hill-${index}`, queryText: `hillside homes with ${index + 1} rooms` }))
    for (const query of many) {
      plan.querySnapshots.push({ ...query, provenance: { source: 'manual', sourceId: null, capturedAt: now } })
      track('hillside', { ...nearby, ...query, stableKey: `exec-${query.queryId}` })
    }
    advancedPlan(plan)
    advancedRun('advanced', plan, stampedIdentity('en'))
    const told = (queryClass: 'branded' | 'non-brand') => Object.fromEntries(selectSentimentSources(db, 'p', { runId: 'advanced', queryClass }).assessments
      .map(item => [item.subject.key, sentimentClassifierInput(item, createSentimentEvaluationDefinition()).context.nonBrandQueries]))
    const { hillside, ...others } = told('non-brand')
    expect(others).toEqual({ harbor: ['homes near harbor'], bayside: ['loft apartments by the bay', 'homes near harbor'] })
    expect(hillside).toHaveLength(SENTIMENT_NON_BRAND_QUERY_LIMIT)
    for (const text of hillside!) expect(many.map(query => query.queryText)).toContain(text)
    expect(told('branded')).toEqual({ harbor: ['homes near harbor'], lakeside: [] })
  })

  it('never loads raw provider payloads or run manifests while selecting sources', () => {
    simple(); snapshot()
    db.update(querySnapshots).set({ rawResponse: JSON.stringify({ payload: 'x'.repeat(4096) }) }).run()
    const plan = advancedPlan()
    advancedRun('advanced', plan, stampedIdentity('en'))
    db.insert(runs).values({ id: 'partial', projectId: 'p', kind: 'answer-visibility', status: 'partial', trigger: 'manual', measurementPlanVersionId: 'v', measurementManifest: buildMeasurementPlanV2Manifest(plan), measurementExecutionIdentity: stampedIdentity('en'), createdAt: now }).run()
    const prepare = vi.spyOn(db.$client, 'prepare')
    const selected = selectSentimentSources(db, 'p', { runIds: ['r', 'advanced', 'partial'] })
    expect(selected.assessments).toHaveLength(3)
    const statements = prepare.mock.calls.map(([sql]) => String(sql))
    const snapshotReads = statements.filter(sql => /from "query_snapshots"/.test(sql))
    expect(snapshotReads.length).toBeGreaterThan(0)
    for (const sql of snapshotReads) expect(sql).not.toContain('"raw_response"')
    const runListReads = statements.filter(sql => /from "runs"/.test(sql) && /order by/.test(sql))
    expect(runListReads).toHaveLength(1)
    expect(runListReads[0]).not.toContain('"measurement_manifest"')
  })
})
