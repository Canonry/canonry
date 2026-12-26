import { describe, expect, it } from 'vitest'
import { answerServiceCatalogFields, MEASUREMENT_DRAFT_MAX_TARGETS, measurementDraftAuthoringSchema, routeFamiliesOf } from '@canonry/canonry-contracts'
import { createFakeAnswerServiceAdapter, FAKE_SERVICE_ID, fakeServiceDescriptor } from '@canonry/canonry-provider-answer-services/testing'
import { compileMeasurementDraft } from '../src/measurement-draft-compile.js'
import { invalidProviderSelections } from '../src/provider-models.js'
import type { ProviderAdapterInfo } from '../src/settings.js'

/** The description a host publishes for the test-only answer service, built the way the server builds it. */
function fakeServiceInfo(): ProviderAdapterInfo {
  const adapter = createFakeAnswerServiceAdapter()
  return {
    name: adapter.name, displayName: adapter.displayName, mode: 'api', modelConfigurable: false,
    defaultModel: adapter.modelRegistry.defaultModel, knownModels: adapter.modelRegistry.knownModels,
    modelValidationPattern: adapter.modelRegistry.validationPattern, modelValidationHint: adapter.modelRegistry.validationHint,
    kind: adapter.kind!, capabilities: adapter.capabilities!, routes: adapter.routes!,
    ...answerServiceCatalogFields(fakeServiceDescriptor),
  }
}

describe('measurement draft compiler', () => {
  it('freezes OpenRouter route models and refuses a conflicting model override', () => {
    const route = 'openrouter:google/gemini-2.5-flash'
    const authoring = measurementDraftAuthoringSchema.parse({
      defaultContext: { providers: ['gemini', route], models: { gemini: 'gemini-2.5-flash' }, locations: [] },
      targets: [{ stableKey: 'widgets', label: 'Widgets', status: 'included', aliases: ['Northwind Widgets'], urlMatchers: ['https://northwind.example/widgets/*'], source: 'manual' }],
      assignments: [{ targetKey: 'widgets', queryId: 'q-one', queryClass: 'non-brand', classificationSource: 'operator' }],
      groups: [],
    })
    const context = { canonicalDomain: 'northwind.example', ownedDomains: [], brandNames: ['Northwind'], locations: [], trackedQueries: [{ id: 'q-one', query: 'best widget supplier' }] }
    const result = compileMeasurementDraft(authoring, context)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('route draft should compile')
    expect(result.plan.executionNodes[0]!.context.models).toEqual({ gemini: 'gemini-2.5-flash', [route]: 'google/gemini-2.5-flash' })
    expect(result.plan.executionNodes[0]!.expectedSnapshots).toBe(2)
    const conflict = compileMeasurementDraft({ ...authoring, defaultContext: { ...authoring.defaultContext, models: { [route]: 'openai/gpt-5' } } }, context)
    expect(conflict.ok).toBe(false)
    expect(conflict.checks).toContainEqual(expect.objectContaining({ ruleId: 'invalid-provider-model', severity: 'fail' }))
  })

  it('refuses a profile that does not run visibility sweeps, as the simple path does, in both execution blocks', () => {
    const adapters = [fakeServiceInfo()]
    const families = routeFamiliesOf(adapters)
    const sweepProfile = `${FAKE_SERVICE_ID}:cited`
    const researchOnly = `${FAKE_SERVICE_ID}:results`
    const base = {
      targets: [{ stableKey: 'widgets', label: 'Widgets', status: 'included', aliases: ['Northwind Widgets'], urlMatchers: ['https://northwind.example/widgets/*'], source: 'manual' }],
      assignments: [{ targetKey: 'widgets', queryId: 'q-one', queryClass: 'non-brand', classificationSource: 'operator' }],
      groups: [],
    }
    const context = { canonicalDomain: 'northwind.example', ownedDomains: [], brandNames: ['Northwind'], locations: [], trackedQueries: [{ id: 'q-one', query: 'best widget supplier' }], routeFamilies: families, providerAdapters: adapters }
    // The simple path refuses the research-only profile.
    expect(invalidProviderSelections(['gemini', researchOnly], ['gemini', FAKE_SERVICE_ID], adapters, 'visibility-sweep')).toEqual([researchOnly])

    const refused = compileMeasurementDraft(measurementDraftAuthoringSchema.parse({ ...base, defaultContext: { providers: ['gemini', researchOnly], locations: [] } }), context)
    expect(refused.ok).toBe(false)
    expect(refused.checks).toContainEqual(expect.objectContaining({ ruleId: 'invalid-provider-model', severity: 'fail', message: 'Results only · Fake Answers (fake-answers:results) does not run visibility sweeps; choose a profile that does.' }))

    // An exact context seeded from a published revision follows the same rule.
    const exact = compileMeasurementDraft(measurementDraftAuthoringSchema.parse({
      ...base,
      defaultContext: { providers: ['gemini'], locations: [] },
      assignments: [{ ...base.assignments[0], executionContexts: [{ providers: ['gemini', researchOnly], models: {}, location: null }] }],
    }), context)
    expect(exact.ok).toBe(false)
    expect(exact.checks).toContainEqual(expect.objectContaining({ ruleId: 'invalid-provider-model', severity: 'fail', message: expect.stringContaining('does not run visibility sweeps') }))

    const accepted = compileMeasurementDraft(measurementDraftAuthoringSchema.parse({ ...base, defaultContext: { providers: ['gemini', sweepProfile], locations: [] } }), context)
    expect(accepted.ok).toBe(true)
    if (!accepted.ok) throw new Error('a sweep profile should compile')
    expect(accepted.plan.executionNodes[0]!.expectedSnapshots).toBe(2)
    expect(accepted.plan.executionNodes[0]!.context.models).toEqual({ [sweepProfile]: 'cited' })
  })

  it.each(['Northwind Widgets', 'Eastport', 'NorthwindWidgets in Eastport'])('refuses identity context that does not qualify the Property name: %s', identityAlias => {
    const authoring = measurementDraftAuthoringSchema.parse({
      defaultContext: { providers: ['openai'], locations: [] },
      targets: [{ stableKey: 'widgets', label: 'Widgets', status: 'included', aliases: ['Northwind Widgets'], identityAliases: [identityAlias], urlMatchers: ['https://northwind.example/widgets/*'], source: 'manual' }],
      assignments: [{ targetKey: 'widgets', queryId: 'query-one', queryClass: 'non-brand', classificationSource: 'operator' }],
      groups: [],
    })
    const result = compileMeasurementDraft(authoring, { canonicalDomain: 'northwind.example', ownedDomains: [], brandNames: ['Northwind'], locations: [], trackedQueries: [{ id: 'query-one', query: 'widget supplier' }] })
    expect(result.ok).toBe(false)
    expect(result.checks).toContainEqual(expect.objectContaining({ ruleId: 'target-identity-alias-unqualified', severity: 'fail' }))
  })

  it.each([
    ['America/New_York', 'America/Chicago'],
    ['America/New_York', undefined],
    [undefined, 'America/New_York'],
  ])('refuses frozen timezone drift from %s to %s', (frozenTimezone, configuredTimezone) => {
    const place = { label: 'market', city: 'Example City', region: 'EX', country: 'US' }
    const authoring = measurementDraftAuthoringSchema.parse({
      defaultContext: { providers: ['openai'], locations: ['market'] },
      targets: [{
        stableKey: 'widgets', label: 'Widgets', status: 'included', aliases: [],
        urlMatchers: ['https://northwind.example/widgets/*'], source: 'manual',
      }],
      assignments: [{
        targetKey: 'widgets', queryId: 'question-one', queryClass: 'non-brand', classificationSource: 'operator',
        executionContexts: [{
          providers: ['openai'], models: {}, executionNodeKey: 'frozen-market-context',
          location: { ...place, ...(frozenTimezone === undefined ? {} : { timezone: frozenTimezone }) },
        }],
      }],
      groups: [],
    })
    const result = compileMeasurementDraft(authoring, {
      canonicalDomain: 'northwind.example', ownedDomains: [], brandNames: ['Northwind'],
      locations: [{ ...place, ...(configuredTimezone === undefined ? {} : { timezone: configuredTimezone }) }],
      trackedQueries: [{ id: 'question-one', query: 'first question' }],
    })
    expect(result.ok).toBe(false)
    expect(result.checks).toContainEqual(expect.objectContaining({ ruleId: 'execution-context-location-mismatch', severity: 'fail' }))
  })

  it('gives newly authored exact contexts distinct keys when only timezone differs', () => {
    const keys = ['America/New_York', 'America/Chicago'].map(timezone => {
      const location = { label: 'market', city: 'Example City', region: 'EX', country: 'US', timezone }
      const authoring = measurementDraftAuthoringSchema.parse({
        defaultContext: { providers: ['openai'], locations: [] },
        targets: [{
          stableKey: 'widgets', label: 'Widgets', status: 'included', aliases: [],
          urlMatchers: ['https://northwind.example/widgets/*'], source: 'manual',
        }],
        assignments: [{
          targetKey: 'widgets', queryId: 'question-one', queryClass: 'non-brand', classificationSource: 'operator',
          executionContexts: [{ providers: ['openai'], models: {}, location }],
        }],
        groups: [],
      })
      const result = compileMeasurementDraft(authoring, {
        canonicalDomain: 'northwind.example', ownedDomains: [], brandNames: ['Northwind'], locations: [location],
        trackedQueries: [{ id: 'question-one', query: 'first question' }],
      })
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error('Expected a valid exact context')
      return result.plan.executionNodes[0]!.stableKey
    })
    expect(keys[0]).not.toBe(keys[1])
  })

  it('refuses a frozen execution key reused by a different question', () => {
    const authoring = measurementDraftAuthoringSchema.parse({
      defaultContext: { providers: ['openai'], locations: [] },
      targets: [{
        stableKey: 'widgets', label: 'Widgets', status: 'included', aliases: [],
        urlMatchers: ['https://northwind.example/widgets/*'], source: 'manual',
      }],
      assignments: ['question-one', 'question-two'].map(queryId => ({
        targetKey: 'widgets', queryId, queryClass: 'non-brand', classificationSource: 'operator',
        executionContexts: [{ providers: ['openai'], models: {}, location: null, executionNodeKey: 'shared-imported-key' }],
      })),
      groups: [],
    })
    const result = compileMeasurementDraft(authoring, {
      canonicalDomain: 'northwind.example', ownedDomains: [], brandNames: ['Northwind'], locations: [],
      trackedQueries: [{ id: 'question-one', query: 'first question' }, { id: 'question-two', query: 'second question' }],
    })
    expect(result.ok).toBe(false)
    expect(result.checks).toContainEqual(expect.objectContaining({ ruleId: 'execution-key-conflict', severity: 'fail' }))
  })

  it.each([
    ['https://northwind.example/apartments/harbor-point/*', 'https://northwind.example/Apartments/Harbor-Point/*'],
    ['https://northwind.example/apartments/harbor-point/', 'https://northwind.example/APARTMENTS/harbor-point/'],
  ])('refuses two Properties claiming rules that differ only in path case, as matching ignores it: %s and %s', (first, second) => {
    const authoring = measurementDraftAuthoringSchema.parse({
      defaultContext: { providers: ['openai'], locations: [] },
      targets: [
        { stableKey: 'harbor', label: 'Harbor Point', status: 'included', aliases: ['Harbor Point'], urlMatchers: [first], source: 'manual' },
        { stableKey: 'harbor-east', label: 'Harbor Point East', status: 'included', aliases: ['Harbor Point East'], urlMatchers: [second], source: 'manual' },
      ],
      assignments: [
        { targetKey: 'harbor', queryId: 'q-best', queryClass: 'non-brand', classificationSource: 'operator' },
        { targetKey: 'harbor-east', queryId: 'q-best', queryClass: 'non-brand', classificationSource: 'operator' },
      ],
      groups: [],
    })
    const result = compileMeasurementDraft(authoring, {
      canonicalDomain: 'northwind.example', ownedDomains: [], brandNames: ['Northwind'], locations: [],
      trackedQueries: [{ id: 'q-best', query: 'best apartments downtown' }],
    })
    expect(result.ok).toBe(false)
    expect(result.checks).toContainEqual(expect.objectContaining({
      ruleId: 'target-url-matcher-ambiguous', severity: 'fail', path: ['targets', 1, 'urlMatchers', 0],
    }))
  })

  it('lets one Property repeat its own rule in another case', () => {
    const authoring = measurementDraftAuthoringSchema.parse({
      defaultContext: { providers: ['openai'], locations: [] },
      targets: [{
        stableKey: 'harbor', label: 'Harbor Point', status: 'included', aliases: ['Harbor Point'],
        urlMatchers: ['https://northwind.example/apartments/harbor-point/*', 'https://northwind.example/Apartments/Harbor-Point/*'], source: 'manual',
      }],
      assignments: [{ targetKey: 'harbor', queryId: 'q-best', queryClass: 'non-brand', classificationSource: 'operator' }],
      groups: [],
    })
    const result = compileMeasurementDraft(authoring, {
      canonicalDomain: 'northwind.example', ownedDomains: [], brandNames: ['Northwind'], locations: [],
      trackedQueries: [{ id: 'q-best', query: 'best apartments downtown' }],
    })
    expect(result.checks.filter(check => check.ruleId === 'target-url-matcher-ambiguous')).toEqual([])
  })

  it('counts only included Properties against the limit, so leaving some out makes a setup publishable again', () => {
    const limitCheck = (included: number) => {
      const targets = Array.from({ length: MEASUREMENT_DRAFT_MAX_TARGETS + 1 }, (_, index) => ({
        stableKey: `p-${index}`, label: `Property ${index}`, status: index < included ? 'included' as const : 'excluded' as const,
        aliases: [], urlMatchers: [`https://northwind.example/p/${index}`], source: 'manual' as const,
      }))
      return compileMeasurementDraft({ defaultContext: { providers: ['openai'], locations: [] }, targets, assignments: [], groups: [] }, {
        canonicalDomain: 'northwind.example', ownedDomains: [], brandNames: ['Northwind'], locations: [], trackedQueries: [],
      }).checks.filter(check => check.ruleId === 'target-limit-exceeded')
    }
    expect(limitCheck(MEASUREMENT_DRAFT_MAX_TARGETS)).toEqual([])
    expect(limitCheck(MEASUREMENT_DRAFT_MAX_TARGETS + 1)).toEqual([expect.objectContaining({ severity: 'fail', path: ['targets'] })])
  })

  it('uses original Property indices for every unassigned Property', () => {
    const authoring = measurementDraftAuthoringSchema.parse({
      defaultContext: { providers: ['openai'], locations: [] },
      targets: [
        {
          stableKey: 'widgets',
          label: 'Widgets',
          status: 'included',
          aliases: ['Northwind Widgets'],
          urlMatchers: ['https://northwind.example/widgets/*'],
          source: 'manual',
        },
        {
          stableKey: 'archived',
          label: 'Archived',
          status: 'excluded',
          aliases: ['Northwind Archived'],
          urlMatchers: ['https://northwind.example/archived/*'],
          source: 'manual',
        },
        {
          stableKey: 'gadgets',
          label: 'Gadgets',
          status: 'included',
          aliases: ['Northwind Gadgets'],
          urlMatchers: ['https://northwind.example/gadgets/*'],
          source: 'manual',
        },
        {
          stableKey: 'services',
          label: 'Services',
          status: 'included',
          aliases: ['Northwind Services'],
          urlMatchers: ['https://northwind.example/services/*'],
          source: 'manual',
        },
      ],
      assignments: [{
        targetKey: 'widgets',
        queryId: 'q-best-widgets',
        queryClass: 'non-brand',
        classificationSource: 'operator',
      }],
      groups: [],
    })

    const result = compileMeasurementDraft(authoring, {
      canonicalDomain: 'northwind.example',
      ownedDomains: [],
      brandNames: ['Northwind'],
      locations: [],
      trackedQueries: [{ id: 'q-best-widgets', query: 'best widget supplier' }],
    })

    expect(result.ok).toBe(true)
    expect(result.checks.filter(check => check.ruleId === 'target-without-assignments'))
      .toEqual([
        expect.objectContaining({ path: ['targets', 2] }),
        expect.objectContaining({ path: ['targets', 3] }),
      ])
  })

  it('retains exact market edge membership and rebuilds one unambiguous successor', () => {
    const base = measurementDraftAuthoringSchema.parse({
      defaultContext: { providers: ['openai'], locations: [] },
      targets: [{
        stableKey: 'widgets', label: 'Widgets', status: 'included', aliases: ['Northwind Widgets'],
        urlMatchers: ['https://northwind.example/widgets/*'], source: 'manual',
      }],
      assignments: [{ targetKey: 'widgets', queryId: 'q-best-widgets', queryClass: 'non-brand', classificationSource: 'operator' }],
      groups: [{ stableKey: 'collection', label: 'Collection', targetKeys: ['widgets'], competitors: [] }],
    })
    const context = {
      canonicalDomain: 'northwind.example', ownedDomains: [], brandNames: ['Northwind'], locations: [],
      trackedQueries: [{ id: 'q-best-widgets', query: 'best widget supplier' }],
    }
    const initial = compileMeasurementDraft(base, context)
    expect(initial.ok).toBe(true)
    if (!initial.ok) return
    const edge = initial.plan.usageEdges[0]!

    const changed = compileMeasurementDraft({
      ...base,
      defaultContext: { providers: ['gemini'], locations: [] },
      reportingScopes: [{ stableKey: 'alpha', label: 'Alpha', kind: 'market', groupKey: 'collection', usageEdges: [edge] }],
    }, context)

    expect(changed.ok).toBe(true)
    if (!changed.ok) return
    expect(changed.plan.reportingScopes?.[0]?.usageEdges).toEqual(changed.plan.usageEdges)
    expect(changed.plan.reportingScopes?.[0]?.groupKey).toBe('collection')
    expect(changed.checks).toContainEqual(expect.objectContaining({ ruleId: 'reporting-scope-edge-rebuilt', severity: 'warn' }))
  })

  it('prunes a removed market member explicitly rather than broadening its Target scope', () => {
    const authoring = measurementDraftAuthoringSchema.parse({
      defaultContext: { providers: ['openai'], locations: [] },
      targets: [{
        stableKey: 'widgets', label: 'Widgets', status: 'included', aliases: ['Northwind Widgets'],
        urlMatchers: ['https://northwind.example/widgets/*'], source: 'manual',
      }],
      assignments: [],
      groups: [],
      reportingScopes: [{
        stableKey: 'alpha', label: 'Alpha', kind: 'market',
        usageEdges: [{ executionNodeKey: 'old-execution', targetKey: 'widgets', queryId: 'q-removed' }],
      }],
    })
    const result = compileMeasurementDraft(authoring, {
      canonicalDomain: 'northwind.example', ownedDomains: [], brandNames: ['Northwind'], locations: [],
      trackedQueries: [],
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.plan.reportingScopes?.[0]?.usageEdges).toEqual([])
    expect(result.checks).toContainEqual(expect.objectContaining({ ruleId: 'reporting-scope-edge-pruned', severity: 'warn' }))
  })
})
