import { expect, test } from 'vitest'
import type { MeasurementDraftDiff, MeasurementPlanV2 } from '@canonry/canonry-contracts'
import type { MeasurementPlanResponse } from '@canonry/canonry-api-client'

import { countedChanges, eachRun, publishedChanges, setupIssues } from '../src/components/project/advanced-measurement/setup-checks.js'
import { coverageLabels, type SetupImportDraft } from '../src/components/project/advanced-measurement/setup-model.js'
import { initialStepFor, recoveredStepFor, setupStepStatuses, type AdvancedMeasurementSetupStep } from '../src/components/project/advanced-measurement/setup-steps.js'
import { setupGroups, setupQueries } from '../src/components/project/advanced-measurement/setup-view.js'
import { sitemapImportInput } from '../src/components/project/advanced-measurement/sitemap-rules.js'
import { QUERIES, draftFixture, expectNoInternalWords, group, property, type Draft } from './advanced-measurement-draft-fixture.js'

type Path = (string | number)[]
const check = (ruleId: string, path: Path, severity: 'fail' | 'warn' = 'fail') => ({ ruleId, path, severity, message: `Target compiler message for ${ruleId}.` })

test('has its own words for everything the server checks, and names what each check points at', () => {
  const { authoring } = draftFixture({
    targets: [{ ...property(1), identityAliases: ['Property 001 Harbor'] }, property(2, 'excluded')],
    assignedQueryIds: ['q-nearby', 'q-dropped'],
    groups: [group('Waterfront', ['property-001', 'property-002', 'property-404'], ['rival.example', 'www.rival.example'])],
  })
  authoring.defaultContext = { providers: ['gemini'], models: { gemini: 'gemini-old' }, locations: ['Dallas'] }
  // The model and the location are the project's own here, and only the engine is chosen.
  authoring.assignments[0]!.contextOverride = { providers: ['gemini'] }
  authoring.reportingScopes = [{ stableKey: 'market-texas', label: 'Texas', kind: 'market', usageEdges: [] }]
  const nearby = 'Property 001 · event venues nearby'
  const reported: [ruleId: string, path: Path, affected?: string][] = [
    ['invalid-project-identity', ['identities', 'projectBrand', 'canonicalHost'], 'Project domain'],
    ['target-limit-exceeded', ['targets']],
    ['duplicate-target-key', ['targets', 0, 'stableKey'], 'Property 001'],
    ['no-included-targets', ['targets']],
    ['target-url-matcher-invalid', ['targets', 0, 'urlMatchers', 0], 'Property 001 · https://portfolio.example/properties/property-001'],
    ['target-url-matcher-unowned', ['targets', 0, 'urlMatchers', 0], 'Property 001 · https://portfolio.example/properties/property-001'],
    ['target-url-matcher-ambiguous', ['targets', 0, 'urlMatchers', 0], 'Property 001 · https://portfolio.example/properties/property-001'],
    ['target-identity-alias-unqualified', ['targets', 0, 'identityAliases', 0], 'Property 001 · Property 001 Harbor'],
    ['target-without-aliases', ['targets', 0, 'aliases'], 'Property 001'],
    ['duplicate-group-key', ['groups', 0, 'stableKey'], 'Waterfront'],
    ['group-unknown-target', ['groups', 0, 'targetKeys', 2], 'Waterfront · a Property'],
    ['group-excluded-target', ['groups', 0, 'targetKeys', 1], 'Waterfront · Property 002'],
    ['competitor-invalid-domain', ['groups', 0, 'competitors', 0, 'domain'], 'Waterfront · rival.example'],
    ['competitor-matches-project', ['groups', 0, 'competitors', 0, 'domain'], 'Waterfront · rival.example'],
    ['competitor-duplicate', ['groups', 0, 'competitors', 1], 'Waterfront · www.rival.example'],
    ['execution-context-no-provider', ['assignments', 0, 'contextOverride', 'providers'], nearby],
    ['invalid-provider-model', ['assignments', 0, 'contextOverride', 'models', 'gemini'], `${nearby} · gemini-old`],
    ['invalid-location', ['assignments', 0, 'contextOverride', 'locations', 0], `${nearby} · Dallas`],
    ['execution-context-location-mismatch', ['assignments', 0, 'executionContexts', 0, 'location'], nearby],
    ['duplicate-execution-context', ['assignments', 0, 'executionContexts'], nearby],
    ['execution-key-conflict', ['assignments', 0, 'executionContexts'], nearby],
    ['duplicate-assignment', ['assignments', 0], nearby],
    ['assignment-unknown-target', ['assignments', 0, 'targetKey'], nearby],
    ['assignment-excluded-target', ['assignments', 0, 'targetKey'], nearby],
    ['assignment-unknown-query', ['assignments', 1, 'queryId'], 'Property 001 · an unavailable query'],
    ['assignment-unclassified', ['assignments', 0, 'queryClass'], nearby],
    ['assignment-query-provenance-conflict', ['assignments', 0, 'queryProvenance'], nearby],
    ['query-limit-exceeded', ['assignments']],
    ['target-without-assignments', ['targets', 0], 'Property 001'],
    ['reporting-scope-duplicate-key', ['reportingScopes', 0, 'stableKey'], 'Texas'],
    ['reporting-scope-duplicate-edge', ['reportingScopes', 0, 'usageEdges', 0], 'Texas'],
    ['reporting-scope-edge-rebuilt', ['reportingScopes', 0, 'usageEdges', 0], 'Texas'],
    ['reporting-scope-edge-pruned', ['reportingScopes', 0, 'usageEdges', 0], 'Texas'],
    ['invalid-compiled-plan', ['targets', 0, 'label'], 'Property 001'],
    ['compiled-plan-too-large', []],
  ]
  for (const [ruleId, path, affected] of reported) {
    const issues = setupIssues([check(ruleId, path)], { authoring, queries: QUERIES })
    expect(issues, ruleId).toHaveLength(1)
    const [{ title, detail }] = issues as [typeof issues[number]]
    expect(title, ruleId).not.toContain('unexpected')
    expect(detail.split(' Affected: ')[1], ruleId).toBe(affected && `${affected}.`)
    expectNoInternalWords(`${title} ${detail}`)
  }

  // A newer server can check something this version has no words for.
  const unknown = setupIssues([check('future-check', ['targets', 0]), check('future-hint', ['targets', 0], 'warn')], { authoring, queries: QUERIES })
  expect(unknown.map(({ title, blocking }) => [title, blocking])).toEqual([
    ['An unexpected setup issue blocks publishing', true],
    ['An unexpected setup issue needs a look', false],
  ])
  expectNoInternalWords(unknown.map(issue => issue.detail).join(' '))
})

test('says once what many items need, and names the first three', () => {
  const targets = Array.from({ length: 194 }, (_, index) => property(index + 1))
  const { authoring } = draftFixture({ targets, assignedQueryIds: ['q-nearby'] })
  const issues = setupIssues([
    ...targets.map((_, index) => check('execution-context-no-provider', ['assignments', index, 'contextOverride', 'providers'])),
    ...targets.map((_, index) => check('target-without-aliases', ['targets', index, 'aliases'], 'warn')),
  ], { authoring, queries: QUERIES })
  expect(issues.map(({ step, blocking, detail }) => [step, blocking, detail])).toEqual([
    ['queries', true, 'Connect an engine to the project, or choose one when you assign. 194 query assignments need an engine. Affected: Property 001 · event venues nearby, Property 002 · event venues nearby, Property 003 · event venues nearby and 191 more.'],
    ['properties', false, 'Without a name a Property can be cited, but never mentioned. 194 Properties need a name. Affected: Property 001, Property 002, Property 003 and 191 more.'],
  ])
})

test('names every Property that shares a mention name, also the one the server does not report', () => {
  const targets = ['The Harbor', 'the harbor', 'THE HARBOR'].map((alias, index) => ({ ...property(index + 1), aliases: [alias] }))
  const { authoring } = draftFixture({ targets: [...targets, { ...property(4, 'excluded'), aliases: ['The Harbor'] }], assignedQueryIds: ['q-nearby'] })
  expect(setupIssues([1, 2].map(index => check('target-alias-ambiguous', ['targets', index, 'aliases', 0])), { authoring, queries: QUERIES })).toEqual([
    expect.objectContaining({
      step: 'properties', blocking: true, title: '“the harbor” counts as a mention for 3 Properties',
      detail: 'Property 001, Property 002 and Property 003 all use it. Keep it on one of them.',
      propertyIds: ['property-001', 'property-002', 'property-003'],
    }),
  ])
})

test('tells apart a first publish, counted changes, changes that are not counted and none', () => {
  const none = { added: [], removed: [], changed: [], unchanged: [] }
  const diff = (changes: Partial<MeasurementDraftDiff> = {}): MeasurementDraftDiff => ({
    activeRevision: 4, targets: none, groups: none, assignments: { added: 0, removed: 0, reclassified: 0 }, execution: { addedNodeKeys: [], removedNodeKeys: [] }, ...changes,
  })
  const published = { revision: 4, plan: { schemaVersion: 2, compiledChecksum: 'a' } } as MeasurementPlanResponse['active']
  const said = (changes: string | null, compiledChecksum = 'a', active = published) => publishedChanges({ baseActiveRevision: 4, compiledChecksum, changes }, active)

  expect(countedChanges([], diff({ activeRevision: null, targets: { ...none, added: ['property-001'] } }))).toBeNull()
  expect(countedChanges([check('active-revision-schema-v1', [], 'warn')], diff())).toBe('Existing results stay visible after you publish this setup.')
  const counted = countedChanges([], diff({
    targets: { ...none, added: ['property-001'] }, groups: { ...none, changed: ['group-a'], removed: ['group-b'] }, assignments: { added: 1, removed: 2, reclassified: 1 },
  }))
  expect(counted).toBe('1 Property change, 4 query assignment changes, 2 group changes')
  expect(said(counted, 'b')).toBe(counted)
  expect(countedChanges([], diff())).toBeNull()
  expect(said(null, 'b')).toBe('Changes to markets or answer engines only.')
  expect(said(null)).toBe('No changes from the published setup.')
  expect(said(null, 'a', { ...published!, revision: 5 })).toBeNull()
})

test('says how far each step is, and opens the first one that has work left', () => {
  const both = [property(1), property(2)]
  const cases: [draft: Draft, opens: AdvancedMeasurementSetupStep, line: string[]][] = [
    [draftFixture(), 'import', ['open', 'locked', 'locked', 'locked']],
    [draftFixture({ targets: [property(1), property(2, 'proposed')] }), 'properties', ['done 2 pages', 'open 1, no groups', 'open', 'open']],
    [draftFixture({ targets: [property(1, 'excluded')] }), 'properties', ['done 1 page', 'open', 'locked', 'locked']],
    [draftFixture({ targets: both, groups: [group('Harbor', ['property-001'])] }), 'queries', ['done 2 pages', 'done 2, 1 in no group', 'open', 'open']],
    [draftFixture({ targets: both, groups: [group('Harbor', ['property-001', 'property-002'])], assignedQueryIds: ['q-nearby'] }), 'review', ['done 2 pages', 'done 2 in 1 group', 'done 1 of 2 assigned', 'open']],
    [draftFixture({ targets: both, assignedQueryIds: ['q-nearby', 'q-private'], baseActiveRevision: 4 }), 'properties', ['done 2 pages', 'done 2, no groups', 'done 2 of 2 assigned', 'open']],
  ]
  for (const [draft, opens, line] of cases) {
    const statuses = setupStepStatuses(draft.authoring, setupQueries(draft.authoring, QUERIES), [])
    expect(Object.values(statuses).map(({ state, note, locked }) => [locked ? 'locked' : state, note].filter(Boolean).join(' '))).toEqual(line)
    expect(initialStepFor(draft)).toBe(opens)
  }
  const partly = draftFixture({ targets: both, assignedQueryIds: ['q-nearby'] })
  partly.authoring.assignments.pop()
  expect(setupStepStatuses(partly.authoring, setupQueries(partly.authoring, QUERIES), []).queries).toEqual({ state: 'open', note: '1 of 2 assigned', locked: false })
})

test('stays on the open step after a change elsewhere, unless nothing is left to do there', () => {
  const measured = draftFixture({ targets: [property(1)], assignedQueryIds: ['q-nearby'] })
  const cases: [draft: Draft | null, current: AdvancedMeasurementSetupStep, next: AdvancedMeasurementSetupStep][] = [
    [measured, 'review', 'review'],
    [measured, 'import', 'import'],
    [draftFixture({ targets: [property(1)] }), 'review', 'queries'],
    [draftFixture({ targets: [property(1, 'excluded')] }), 'queries', 'properties'],
    [draftFixture(), 'queries', 'import'],
    [null, 'review', 'import'],
  ]
  for (const [draft, current, next] of cases) expect(recoveredStepFor(draft, current)).toBe(next)
})

test('reads a typed page pattern, and the words that skip pages', () => {
  const typed: SetupImportDraft = {
    sitemapUrl: 'portfolio.example', folderIds: [], skippedPages: '', examplePropertyUrl: 'https://portfolio.example/hotels/example-place',
    preferredHost: '', propertyPathPattern: '', additionalHost: '', additionalPathPattern: '',
  }
  expect(sitemapImportInput({ ...typed, skippedPages: 'archive, /hotels/*-directory\nformer-*\n*preview*, archive' })).toEqual({
    sitemapUrl: 'https://portfolio.example/sitemap.xml',
    rule: {
      primary: { host: 'portfolio.example', pathTemplate: '/hotels/{slug}' },
      excludedSlugPatterns: [
        { kind: 'contains', value: 'archive' }, { kind: 'suffix', value: '-directory' }, { kind: 'prefix', value: 'former-' }, { kind: 'contains', value: 'preview' },
      ],
    },
  })
  for (const [wrong, message] of [
    [{ sitemapUrl: ' ' }, 'Add a sitemap URL.'],
    [{ skippedPages: '**' }, 'Pages to skip must name some text besides *.'],
    [{ propertyPathPattern: '/*/rooms/*' }, 'Property URL pattern must contain exactly one * or {slug} segment.'],
    [{ examplePropertyUrl: '' }, 'Add one example Property page so Canonry can identify the matching URLs.'],
    [{ examplePropertyUrl: 'https://portfolio.example/' }, 'Example Property page must be a valid web address.'],
  ] as const) expect(() => sitemapImportInput({ ...typed, ...wrong })).toThrow(message)
})

test('counts what one run asks for, and only promises what the plan holds', () => {
  const node = (queryId: string, providers: string[], place: string | null = null) => ({
    queryId, expectedSnapshots: providers.length, context: { providers, models: {}, location: place && { label: place } },
  })
  const run = (...executionNodes: ReturnType<typeof node>[]) => eachRun({ executionNodes } as unknown as MeasurementPlanV2)
  expect(run(node('q-nearby', ['gemini']))).toBe('1 provider request: 1 query on 1 answer engine')
  expect(run(...['q-nearby', 'q-private'].flatMap(id => ['Dallas', 'Austin'].map(place => node(id, ['gemini', 'openai'], place)))))
    .toBe('8 provider requests: 2 queries on 2 answer engines from 2 locations')
  expect(run(node('q-nearby', ['gemini', 'openai'], 'Dallas'), node('q-private', ['gemini'], 'Austin')))
    .toBe('3 provider requests: 2 queries on up to 2 answer engines from up to 2 locations')
})

test('names the Properties of a query the short way: all, then whole groups, then one by one', () => {
  const properties = [1, 2, 3, 4].map(index => ({ id: `property-00${index}`, name: `Property 00${index}` }))
  const groups = setupGroups(draftFixture({
    groups: [group('Pier', ['property-001']), group('Harbor', ['property-001', 'property-002']), group('Hills', ['property-003', 'property-004']), group('Empty', [])],
  }).authoring)
  const labels = (...indexes: number[]) => coverageLabels(indexes.map(index => `property-00${index}`), properties, groups)
  expect(labels(1, 2, 3, 4)).toEqual(['Every Property'])
  expect(labels(3, 1, 2)).toEqual(['Harbor', 'Property 003'])
  expect(labels(1, 4)).toEqual(['Pier', 'Property 004'])
  expect(labels()).toEqual([])
  expect(coverageLabels(['property-001'], properties.slice(0, 1), [])).toEqual(['Property 001'])
})
