import { describe, expect, it } from 'vitest'
import { RetrievalStatuses } from '@canonry/canonry-contracts'

import {
  buildMeasurementEvidence,
  buildMeasurementOverview,
  createMeasurementOverviewEvaluator,
  buildMeasurementReport,
  classifyCitedUrl,
  normalizeMeasurementLocation,
  targetMentionedInAnswer,
  type MeasurementOverviewBuildOptions,
  type MeasurementOverviewInput,
  type MeasurementReportInput,
  type MeasurementTargetInput,
} from '../src/measurement-report.js'

/** Marks one observation's citation capture partial, leaving its answer text intact. */
function withPartialSources(ids: readonly string[]): Partial<MeasurementReportInput> {
  return {
    observations: baseInput().observations.map(observation => ids.includes(observation.id)
      ? { ...observation, citedUrlsComplete: false, historicalCitedUrlsComplete: false }
      : observation),
  }
}

const targets: MeasurementTargetInput[] = [
  {
    id: 'north',
    label: 'Northstar North',
    aliases: ['Northstar North', 'North'],
    urls: [{ id: 'north-url', mode: 'prefix', host: 'northstar.example', path: '/locations/north' }],
  },
  {
    id: 'harbor',
    label: 'Northstar Harbor',
    aliases: ['Northstar Harbor', 'Harbor'],
    urls: [{ id: 'harbor-url', mode: 'prefix', host: 'northstar.example', path: '/locations/harbor' }],
  },
  {
    id: 'shared-a',
    label: 'Shared A',
    aliases: ['Shared A'],
    urls: [{ id: 'shared-a-url', mode: 'prefix', host: 'northstar.example', path: '/shared' }],
  },
  {
    id: 'shared-b',
    label: 'Shared B',
    aliases: ['Shared B'],
    urls: [{ id: 'shared-b-url', mode: 'prefix', host: 'northstar.example', path: '/shared' }],
  },
]

function baseInput(overrides: Partial<MeasurementReportInput> = {}): MeasurementReportInput {
  return {
    revision: 7,
    ownedHosts: ['northstar.example'],
    projectBrandNames: ['Northstar'],
    projectDomain: 'northstar.example',
    targets,
    groups: [
      {
        id: 'north-region',
        label: 'North region',
        targetIds: ['north'],
        competitors: [{ domain: 'challenger.example', aliases: ['Challenger'] }],
      },
      {
        id: 'harbor-region',
        label: 'Harbor region',
        targetIds: ['north', 'harbor'],
        competitors: [{ domain: 'challenger.example', aliases: ['Challenger'] }],
      },
    ],
    expectedSlots: [
      { id: 'slot-openai', executionId: 'exec-shared', queryText: 'service near harbor', provider: 'openai', location: 'Harbor, EX' },
      { id: 'slot-gemini', executionId: 'exec-shared', queryText: 'service near harbor', provider: 'gemini', location: 'Harbor, EX' },
    ],
    usageEdges: [
      { id: 'baseline', type: 'baseline', executionId: 'exec-shared' },
      { id: 'north-edge', type: 'target', executionId: 'exec-shared', targetId: 'north' },
      { id: 'harbor-edge', type: 'target', executionId: 'exec-shared', targetId: 'harbor' },
    ],
    observations: [
      {
        id: 'observation-openai', executionId: 'exec-shared', queryText: 'service near harbor', provider: 'openai', location: 'Harbor, EX',
        answerText: 'Northstar Harbor and Challenger are comparable.',
        citedUrls: ['https://northstar.example/locations/harbor/details'], citedUrlsComplete: true,
      },
      {
        id: 'observation-gemini', executionId: null, queryText: 'service near harbor', provider: 'gemini', location: '  harbor,   ex ',
        answerText: 'Northstar North is another option.',
        citedUrls: null, citedUrlsComplete: false,
        historicalCitedUrls: ['https://northstar.example/locations/north'], historicalCitedUrlsComplete: true,
      },
    ],
    ...overrides,
  }
}

describe('attribution', () => {
  it('prefers exact over prefix over host and honors configured path case', () => {
    const routeTarget: MeasurementTargetInput = {
      id: 'route-target', label: 'Route target', aliases: [],
      urls: [
        { id: 'host', mode: 'host', host: 'northstar.example' },
        { id: 'prefix', mode: 'prefix', host: 'northstar.example', path: '/locations', pathCase: 'insensitive' },
        { id: 'exact', mode: 'exact', host: 'northstar.example', path: '/locations/Harbor' },
      ],
    }
    const edge = { id: 'route-edge', type: 'target' as const, executionId: 'exec', targetId: 'route-target' }

    expect(classifyCitedUrl('https://northstar.example/locations/Harbor', [routeTarget], [], edge))
      .toMatchObject({ classification: 'assigned', matchedUrlIds: ['exact'] })
    expect(classifyCitedUrl('https://northstar.example/locations/harbor/child', [routeTarget], [], edge))
      .toMatchObject({ classification: 'assigned', matchedUrlIds: ['prefix'] })
    expect(classifyCitedUrl('https://northstar.example/elsewhere', [routeTarget], [], edge))
      .toMatchObject({ classification: 'assigned', matchedUrlIds: ['host'] })
  })

  it('assigns all six stable attribution classes', () => {
    const targetEdge = { id: 'harbor-edge', type: 'target' as const, executionId: 'exec', targetId: 'harbor' }
    const cases = [
      ['https://northstar.example/locations/harbor/details', 'assigned'],
      ['https://northstar.example/locations/north', 'sibling'],
      ['https://northstar.example/unmapped', 'ownedUnmapped'],
      ['https://outside.example/article', 'external'],
      ['https://northstar.example/shared/article', 'ambiguous'],
      ['not a url', 'invalid'],
    ] as const

    expect(cases.map(([url]) => classifyCitedUrl(url, targets, ['northstar.example'], targetEdge).classification))
      .toEqual(cases.map(([, classification]) => classification))
  })

  it('classifies a matched URL relative to its target edge', () => {
    const url = 'https://northstar.example/locations/north'
    expect(classifyCitedUrl(url, targets, ['northstar.example'], {
      id: 'north-edge', type: 'target', executionId: 'exec', targetId: 'north',
    }).classification).toBe('assigned')
    expect(classifyCitedUrl(url, targets, ['northstar.example'], {
      id: 'harbor-edge', type: 'target', executionId: 'exec', targetId: 'harbor',
    }).classification).toBe('sibling')
  })

  it('keeps cached URL winners equivalent across assigned, sibling, and ambiguous edge projections', () => {
    const input: MeasurementReportInput = {
      revision: 1,
      ownedHosts: ['northstar.example'],
      projectBrandNames: ['Northstar'],
      projectDomain: 'northstar.example',
      targets,
      groups: [],
      expectedSlots: [{ id: 'slot', executionId: 'exec', queryText: 'query', provider: 'openai', location: null }],
      usageEdges: [
        { id: 'north', type: 'target', executionId: 'exec', targetId: 'north' },
        { id: 'harbor', type: 'target', executionId: 'exec', targetId: 'harbor' },
        { id: 'shared-a', type: 'target', executionId: 'exec', targetId: 'shared-a' },
      ],
      observations: [{
        id: 'observation', executionId: 'exec', queryText: 'query', provider: 'openai', location: null,
        answerText: 'Northstar Harbor',
        citedUrls: [
          'https://northstar.example/locations/harbor/details',
          'https://northstar.example/shared/article',
        ],
        citedUrlsComplete: true,
      }],
    }
    let uniqueSources = 0
    const report = buildMeasurementReport(input, { onSourceAttributionComputed: count => { uniqueSources = count } })
    const edges = new Map(input.usageEdges.map(edge => [edge.id, edge]))

    expect(uniqueSources).toBe(2)
    expect(report.evidence.map(row => row.classification)).toEqual([
      'assigned', 'ambiguous',
      'sibling', 'ambiguous',
      'sibling', 'ambiguous',
    ])
    for (const row of report.evidence) {
      expect(row.classification).toBe(classifyCitedUrl(
        row.sourceUrl,
        input.targets,
        input.ownedHosts,
        edges.get(row.usageEdgeId)!,
      ).classification)
    }
  })
})

describe('report kernel', () => {
  it('bridges a unique historical observation without a route or live provider read', () => {
    expect(normalizeMeasurementLocation('  Harbor,   EX ')).toBe('harbor, ex')

    const report = buildMeasurementReport(baseInput())

    expect(report.diagnostics.bridgedObservationIds).toEqual(['observation-gemini'])
    expect(report.evidence.find(row => row.observationId === 'observation-gemini')).toMatchObject({
      expectedSlotId: 'slot-gemini', bridged: true, historical: true,
    })
  })

  it('derives reporting-group population from target edges and deduplicates a shared execution', () => {
    const report = buildMeasurementReport(baseInput())
    const group = report.groups.find(candidate => candidate.id === 'harbor-region')!

    expect(group.completeness).toEqual({
      executed: 2, expected: 2, sourceCompleteObservations: 2, citationNotMeasuredObservations: 0, complete: true, sourceComplete: true, answerComplete: true,
    })
    expect(group.answerCoverage).toEqual({ numerator: 2, denominator: 2, rate: 1 })
    expect(group.targetCoverage).toEqual({ numerator: 2, denominator: 2, rate: 1 })
    expect(report.evidence.filter(row => row.usageEdgeType === 'target')).toHaveLength(4)
    expect(report.evidence.some(row => row.usageEdgeId === 'baseline')).toBe(true)
  })

  it('returns null numerator, denominator, and rate together for incomplete evidence', () => {
    const report = buildMeasurementReport(baseInput({ observations: [baseInput().observations[0]!] }))
    const group = report.groups.find(candidate => candidate.id === 'harbor-region')!

    expect(group.completeness).toMatchObject({ executed: 1, expected: 2, complete: false })
    expect(group.answerCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'incomplete' })
    expect(group.targetCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'incomplete' })
    expect(report.targets.find(target => target.id === 'harbor')?.mentionCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'incomplete' })
  })

  it('keeps every unavailable rate structurally null', () => {
    const evidenceIncomplete = buildMeasurementReport(baseInput(
      withPartialSources(['observation-openai', 'observation-gemini']),
    ))
    expect(evidenceIncomplete.groups.find(candidate => candidate.id === 'north-region')?.answerCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })

    const noPopulation = buildMeasurementReport(baseInput({
      groups: [{ id: 'empty', label: 'Empty', targetIds: ['not-a-target'], competitors: [] }],
    }))
    expect(noPopulation.groups[0]?.answerCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'no-population' })

    const aliaslessTarget: MeasurementTargetInput = { id: 'aliasless', label: 'Aliasless', aliases: [], urls: [] }
    const aliasless = buildMeasurementReport(baseInput({
      targets: [...targets, aliaslessTarget],
      usageEdges: [...baseInput().usageEdges, { id: 'aliasless-edge', type: 'target', executionId: 'exec-shared', targetId: 'aliasless' }],
    }))
    expect(aliasless.targets.find(target => target.id === 'aliasless')?.mentionCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'aliasless' })
  })

  it('computes a source-dependent rate over the source-complete observations only', () => {
    const report = buildMeasurementReport(baseInput(withPartialSources(['observation-gemini'])))
    const harbor = report.groups.find(candidate => candidate.id === 'harbor-region')!
    const north = report.groups.find(candidate => candidate.id === 'north-region')!

    // Both slots executed; only the openai observation captured its citations in full.
    expect(harbor.completeness).toEqual({
      executed: 2, expected: 2, sourceCompleteObservations: 1, citationNotMeasuredObservations: 0, complete: true, sourceComplete: false, answerComplete: true,
    })
    // The openai observation cites the harbor target, so it counts under the harbor edge
    // and not under the north edge. The gemini row contributes to neither side of the ratio
    // and is counted as unchecked, even though its partial capture still saw a north URL.
    expect(harbor.answerCoverage).toEqual({ numerator: 1, denominator: 1, rate: 1, unchecked: 1 })
    expect(north.answerCoverage).toEqual({ numerator: 0, denominator: 1, rate: 0, unchecked: 1 })
    // Target coverage counts Properties, not answers, so it carries no answer count.
    expect(harbor.targetCoverage).toEqual({ numerator: 1, denominator: 2, rate: 0.5 })
    expect(report.targets.find(target => target.id === 'harbor')?.citationCoverage)
      .toEqual({ numerator: 1, denominator: 1, rate: 1, unchecked: 1 })
    expect(report.targets.find(target => target.id === 'north')?.citationCoverage)
      .toEqual({ numerator: 0, denominator: 1, rate: 0, unchecked: 1 })
  })

  it('exposes the partial basis next to every source-dependent rate', () => {
    const report = buildMeasurementReport(baseInput(withPartialSources(['observation-gemini'])))
    const harbor = report.groups.find(candidate => candidate.id === 'harbor-region')!

    // A reader can always tell a partial basis from a full one: sourceComplete is false and
    // the contributing count sits beside the executed count on the same completeness record.
    for (const status of [harbor.completeness, ...harbor.providers.map(provider => provider.completeness)]) {
      expect(status.sourceComplete).toBe(status.sourceCompleteObservations === status.executed)
    }
    expect(harbor.providers.map(provider => [
      provider.provider, provider.completeness.sourceCompleteObservations, provider.completeness.executed,
    ])).toEqual([['gemini', 0, 1], ['openai', 1, 1]])
    expect(report.diagnostics.evidenceIncompleteObservationIds).toEqual(['observation-gemini'])
    // The provider whose only observation is partial still has no basis at all.
    expect(harbor.providers.find(provider => provider.provider === 'gemini')?.answerCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
  })

  it('withholds a source-dependent rate only when no observation is source-complete', () => {
    const report = buildMeasurementReport(baseInput(withPartialSources(['observation-openai', 'observation-gemini'])))
    const group = report.groups.find(candidate => candidate.id === 'harbor-region')!

    expect(group.completeness).toEqual({
      executed: 2, expected: 2, sourceCompleteObservations: 0, citationNotMeasuredObservations: 0, complete: true, sourceComplete: false, answerComplete: true,
    })
    expect(group.answerCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
    expect(group.targetCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
    expect(report.targets.find(target => target.id === 'harbor')?.citationCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
  })

  it('still withholds an unexecuted population as incomplete when sources are also partial', () => {
    const partial = withPartialSources(['observation-openai']).observations ?? []
    const report = buildMeasurementReport(baseInput({
      observations: partial.filter(observation => observation.id === 'observation-openai'),
    }))
    const group = report.groups.find(candidate => candidate.id === 'harbor-region')!

    expect(group.completeness).toMatchObject({ executed: 1, expected: 2, complete: false, sourceCompleteObservations: 0 })
    expect(group.answerCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'incomplete' })
    expect(group.targetCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'incomplete' })
  })

  it('leaves answer-only metrics identical when citation capture is partial', () => {
    const answerOnly = (report: ReturnType<typeof buildMeasurementReport>) => ({
      sov: report.groups.map(group => ({ id: group.id, sov: group.sov })),
      answerComplete: report.groups.map(group => group.completeness.answerComplete),
      mentions: report.targets.map(target => ({
        id: target.id,
        mentionCoverage: target.mentionCoverage,
        providers: target.providers.map(provider => ({ provider: provider.provider, mentionCoverage: provider.mentionCoverage })),
      })),
    })

    const full = answerOnly(buildMeasurementReport(baseInput()))
    expect(answerOnly(buildMeasurementReport(baseInput(withPartialSources(['observation-gemini']))))).toEqual(full)
    expect(answerOnly(buildMeasurementReport(baseInput(
      withPartialSources(['observation-openai', 'observation-gemini']),
    )))).toEqual(full)
    expect(full.mentions.find(mention => mention.id === 'harbor')?.mentionCoverage)
      .toEqual({ numerator: 1, denominator: 2, rate: 0.5 })
  })

  it('reproduces the fully captured numbers unchanged', () => {
    const report = buildMeasurementReport(baseInput())
    const harbor = report.groups.find(candidate => candidate.id === 'harbor-region')!
    const north = report.groups.find(candidate => candidate.id === 'north-region')!

    expect(harbor.answerCoverage).toEqual({ numerator: 2, denominator: 2, rate: 1 })
    expect(harbor.targetCoverage).toEqual({ numerator: 2, denominator: 2, rate: 1 })
    expect(north.answerCoverage).toEqual({ numerator: 1, denominator: 2, rate: 0.5 })
    expect(north.targetCoverage).toEqual({ numerator: 1, denominator: 1, rate: 1 })
    expect(harbor.providers.map(provider => [provider.provider, provider.answerCoverage]))
      .toEqual([['gemini', { numerator: 1, denominator: 1, rate: 1 }], ['openai', { numerator: 1, denominator: 1, rate: 1 }]])
    expect(report.targets.find(target => target.id === 'harbor')?.citationCoverage)
      .toEqual({ numerator: 1, denominator: 2, rate: 0.5 })
    expect(report.targets.find(target => target.id === 'north')?.citationCoverage)
      .toEqual({ numerator: 1, denominator: 2, rate: 0.5 })
    expect(north.completeness.sourceCompleteObservations).toBe(2)
  })

  it('keeps project and competitor answer presence symmetric and revision-pinned', () => {
    const report = buildMeasurementReport(baseInput())
    const group = report.groups.find(candidate => candidate.id === 'north-region')!

    expect(group.sov.domains).toEqual([
      { domain: 'northstar.example', own: true, presentIn: 2, of: 2 },
      { domain: 'challenger.example', own: false, presentIn: 1, of: 2 },
    ])
    expect(group.sov.providers).toEqual([
      {
        provider: 'gemini',
        domains: [
          { domain: 'northstar.example', own: true, presentIn: 1, of: 1 },
          { domain: 'challenger.example', own: false, presentIn: 0, of: 1 },
        ],
      },
      {
        provider: 'openai',
        domains: [
          { domain: 'northstar.example', own: true, presentIn: 1, of: 1 },
          { domain: 'challenger.example', own: false, presentIn: 1, of: 1 },
        ],
      },
    ])

    const renamedTarget = buildMeasurementReport(baseInput({
      targets: targets.map(target => target.id === 'north' ? { ...target, label: 'Renamed target', aliases: ['Renamed target'] } : target),
    }))
    expect(renamedTarget.groups.find(candidate => candidate.id === 'north-region')?.sov.domains)
      .toEqual(group.sov.domains)
  })

  it('does not bridge an observation when its historical slot key is ambiguous', () => {
    const report = buildMeasurementReport(baseInput({
      expectedSlots: [
        ...baseInput().expectedSlots,
        { id: 'slot-gemini-duplicate', executionId: 'other-execution', queryText: 'service near harbor', provider: 'gemini', location: 'Harbor, EX' },
      ],
    }))

    expect(report.diagnostics.ambiguousObservationIds).toEqual(['observation-gemini'])
    expect(report.diagnostics.bridgedObservationIds).toEqual([])
  })

  it('withholds duplicate observations for one expected slot', () => {
    const duplicate = { ...baseInput().observations[0]!, id: 'observation-openai-duplicate' }
    const report = buildMeasurementReport(baseInput({ observations: [...baseInput().observations, duplicate] }))

    expect(report.diagnostics.ambiguousObservationIds).toEqual(['observation-openai', 'observation-openai-duplicate'])
    expect(report.evidence.some(row => row.expectedSlotId === 'slot-openai')).toBe(false)
  })

  it('uses the longest token-aware target alias and returns aliasless N/A', () => {
    const mentionTargets: MeasurementTargetInput[] = [
      { id: 'long', label: 'Long', aliases: ['Northstar Harbor'], urls: [] },
      { id: 'short', label: 'Short', aliases: ['Harbor'], urls: [] },
      { id: 'north', label: 'North', aliases: ['North'], urls: [] },
      { id: 'aliasless', label: 'Aliasless', aliases: [], urls: [] },
    ]
    const report = buildMeasurementReport({
      revision: 1, ownedHosts: ['northstar.example'], projectBrandNames: ['Northstar'], projectDomain: 'northstar.example',
      targets: mentionTargets, groups: [],
      expectedSlots: [{ id: 'slot', executionId: 'exec', queryText: 'query', provider: 'openai', location: null }],
      usageEdges: mentionTargets.map(target => ({ id: `edge-${target.id}`, type: 'target' as const, executionId: 'exec', targetId: target.id })),
      observations: [{
        id: 'observation', executionId: 'exec', queryText: 'query', provider: 'openai', location: null,
        answerText: 'Northstar Harbor is compared with North.', citedUrls: [], citedUrlsComplete: true,
      }],
    })

    expect(report.targets.find(target => target.id === 'long')?.mentionCoverage).toEqual({ numerator: 1, denominator: 1, rate: 1 })
    expect(report.targets.find(target => target.id === 'short')?.mentionCoverage).toEqual({ numerator: 0, denominator: 1, rate: 0 })
    expect(report.targets.find(target => target.id === 'north')?.mentionCoverage).toEqual({ numerator: 1, denominator: 1, rate: 1 })
    expect(report.targets.find(target => target.id === 'aliasless')?.mentionCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'aliasless' })
  })

  it('keeps shared first-word aliases longest, Unicode-normalized, and ambiguity-aware', () => {
    const mentionTargets: MeasurementTargetInput[] = [
      { id: 'short', label: 'Short', aliases: ['Northstar'], urls: [] },
      { id: 'long-a', label: 'Long A', aliases: ['Northstar Harbor'], urls: [] },
      { id: 'long-b', label: 'Long B', aliases: ['NORTHSTAR-HARBOR'], urls: [] },
      { id: 'inner', label: 'Inner', aliases: ['Harbor'], urls: [] },
      { id: 'unique', label: 'Unique', aliases: ['Northstar North', 'northstar north'], urls: [] },
    ]
    const answer = 'Ｎｏｒｔｈｓｔａｒ Harbor and Northstar North.'
    expect(mentionTargets.map(target => targetMentionedInAnswer(answer, target.id, mentionTargets)))
      .toEqual([false, null, null, false, true])
    expect(targetMentionedInAnswer('Northstar Harbor. Harbor.', 'inner', mentionTargets)).toBe(true)
  })

  it('rebuilds alias and route indexes for each frozen definition', () => {
    const input = baseInput()
    const original = buildMeasurementReport(input)
    const changed = buildMeasurementReport({
      ...input,
      targets: input.targets.map(target => ({
        ...target,
        aliases: ['Unmentioned replacement'],
        urls: target.urls.map(url => ({ ...url, host: 'replacement.example' })),
      })),
    })
    expect(changed.targets.find(target => target.id === 'harbor')?.mentionCoverage.rate).toBe(0)
    expect(changed.targets.find(target => target.id === 'harbor')?.citationCoverage.rate).toBe(0)
    expect(buildMeasurementReport(input)).toEqual(original)
  })

  it('is deterministic when plan and observation collections are reordered', () => {
    const input = baseInput()
    const shuffled: MeasurementReportInput = {
      ...input,
      ownedHosts: [...input.ownedHosts].reverse(),
      targets: [...input.targets].reverse().map(target => ({ ...target, aliases: [...target.aliases].reverse(), urls: [...target.urls].reverse() })),
      groups: [...input.groups].reverse().map(group => ({ ...group, targetIds: [...group.targetIds].reverse(), competitors: [...group.competitors].reverse() })),
      expectedSlots: [...input.expectedSlots].reverse(),
      usageEdges: [...input.usageEdges].reverse(),
      observations: [...input.observations].reverse(),
    }

    expect(buildMeasurementReport(shuffled)).toEqual(buildMeasurementReport(input))
  })

  it('keeps a 225-target reporting denominator while attributing one shared source once', () => {
    const portfolioTargets: MeasurementTargetInput[] = Array.from({ length: 225 }, (_, index) => ({
      id: `target-${String(index).padStart(3, '0')}`,
      label: `Target ${index}`,
      aliases: [`Target ${index}`],
      urls: [{ id: `target-${index}-url`, mode: 'prefix', host: 'portfolio.example', path: `/targets/target-${index}` }],
    }))
    const targetIds = portfolioTargets.map(target => target.id)
    let uniqueSources = 0
    const report = buildMeasurementReport({
      revision: 1, ownedHosts: ['portfolio.example'], projectBrandNames: ['Portfolio'], projectDomain: 'portfolio.example',
      targets: portfolioTargets,
      groups: [{ id: 'portfolio', label: 'Portfolio', targetIds, competitors: [] }],
      expectedSlots: [{ id: 'slot', executionId: 'exec', queryText: 'query', provider: 'openai', location: null }],
      usageEdges: portfolioTargets.map(target => ({ id: `edge-${target.id}`, type: 'target' as const, executionId: 'exec', targetId: target.id })),
      observations: [{
        id: 'observation', executionId: 'exec', queryText: 'query', provider: 'openai', location: null,
        answerText: 'Target 199', citedUrls: ['https://portfolio.example/targets/target-199/details'], citedUrlsComplete: true,
      }],
    }, { onSourceAttributionComputed: count => { uniqueSources = count } })

    expect(report.groups[0]?.completeness).toMatchObject({ executed: 1, expected: 1, complete: true })
    expect(report.groups[0]?.targetCoverage).toEqual({ numerator: 1, denominator: 225, rate: 1 / 225 })
    expect(report.evidence.filter(row => row.usageEdgeType === 'target')).toHaveLength(225)
    expect(uniqueSources).toBe(1)
  })
})

function overviewInput(overrides: Partial<MeasurementOverviewInput> = {}): MeasurementOverviewInput {
  return { ...baseInput(), scopeTargetIds: ['north', 'harbor'], ...overrides }
}

describe('scoped overview', () => {
  it('counts a reused execution slot once however many properties share it', () => {
    const shared = buildMeasurementOverview(overviewInput())
    const single = buildMeasurementOverview(overviewInput({ scopeTargetIds: ['north'] }))

    // One execution answered for both properties. Two providers is two slots,
    // and adding the second property must not make it four.
    expect(shared.eligibleSlots).toBe(2)
    expect(shared.answeredSlots).toBe(2)
    expect(shared.mentionCoverage).toEqual({ numerator: 2, denominator: 2, rate: 1 })
    expect(single.eligibleSlots).toBe(2)
    expect(single.mentionCoverage).toEqual({ numerator: 1, denominator: 2, rate: 0.5 })
  })

  it('withholds mention coverage when an expected answer is missing', () => {
    const overview = buildMeasurementOverview(overviewInput({ observations: [baseInput().observations[0]!] }))

    expect(overview.eligibleSlots).toBe(2)
    expect(overview.answeredSlots).toBe(1)
    expect(overview.mentionCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
  })

  it('takes citation coverage over the checked answers and counts an unchecked one beside it', () => {
    // The gemini answer was saved, but its source capture is partial. The north
    // URL it did capture is not counted: every unchecked answer leaves both sides.
    const overview = buildMeasurementOverview(overviewInput(withPartialSources(['observation-gemini'])))

    expect(overview.citationCoverage).toEqual({ numerator: 1, denominator: 1, rate: 1, unchecked: 1 })
    expect(overview.properties.map(row => [row.targetId, row.citationCoverage])).toEqual([
      ['harbor', { numerator: 1, denominator: 1, rate: 1, unchecked: 1 }],
      ['north', { numerator: 0, denominator: 1, rate: 0, unchecked: 1 }],
    ])
    // An engine whose only answer is unchecked has nothing left to read.
    expect(overview.properties.find(row => row.targetId === 'north')!.providers).toEqual([
      { provider: 'gemini', mentionCoverage: { numerator: 1, denominator: 1, rate: 1 }, citationCoverage: { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' } },
      { provider: 'openai', mentionCoverage: { numerator: 0, denominator: 1, rate: 0 }, citationCoverage: { numerator: 0, denominator: 1, rate: 0 } },
    ])
    // Mention is a separate signal and reads both answers.
    expect(overview.mentionCoverage).toEqual({ numerator: 2, denominator: 2, rate: 1 })
  })

  it('withholds citation coverage when every answer is unchecked or one is missing', () => {
    expect(buildMeasurementOverview(overviewInput(withPartialSources(['observation-openai', 'observation-gemini']))).citationCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
    // A missing answer is not an unchecked one: the rate is withheld even beside a checked answer.
    expect(buildMeasurementOverview(overviewInput({ observations: [baseInput().observations[0]!] })).citationCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
    const partialOnly = withPartialSources(['observation-gemini']).observations!.filter(observation => observation.id === 'observation-gemini')
    expect(buildMeasurementOverview(overviewInput({ observations: partialOnly })).citationCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
  })

  it('withholds every metric with a reason instead of reporting zero', () => {
    const unanswered = buildMeasurementOverview(overviewInput({ observations: [] }))
    for (const metric of [
      unanswered.mentionCoverage,
      unanswered.citationCoverage,
      unanswered.brandPresence,
      unanswered.propertiesMentioned,
    ]) {
      expect(metric).toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
    }

    const unreached = buildMeasurementOverview(overviewInput({ scopeTargetIds: ['shared-a'] }))
    expect(unreached.eligibleSlots).toBe(0)
    expect(unreached.mentionCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'no-population' })

    const aliasless = buildMeasurementOverview(overviewInput({
      targets: [...targets, { id: 'aliasless', label: 'Aliasless', aliases: [], urls: [] }],
      usageEdges: [
        ...baseInput().usageEdges,
        { id: 'aliasless-edge', type: 'target', executionId: 'exec-shared', targetId: 'aliasless' },
      ],
      scopeTargetIds: ['aliasless'],
    }))
    expect(aliasless.mentionCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'aliasless' })
    expect(aliasless.propertiesMentioned).toEqual({ numerator: null, denominator: null, rate: null, reason: 'aliasless' })
  })

  it('reads brand presence as independent identity presence, not a shared denominator', () => {
    const overview = buildMeasurementOverview(overviewInput())

    // Both answers name the project and one also names a competitor. Presence is
    // per identity, so the competitor never subtracts from the project's rate.
    expect(overview.brandPresence).toEqual({ numerator: 2, denominator: 2, rate: 1 })
  })

  it('counts the properties mentioned at least once out of the mentionable ones', () => {
    expect(buildMeasurementOverview(overviewInput()).propertiesMentioned)
      .toEqual({ numerator: 2, denominator: 2, rate: 1 })
    expect(buildMeasurementOverview(overviewInput({ scopeTargetIds: ['north'] })).propertiesMentioned)
      .toEqual({ numerator: 1, denominator: 1, rate: 1 })
  })

  it('sums one shared denominator of named presence credits', () => {
    const overview = buildMeasurementOverview(overviewInput({
      namedIdentities: [
        { key: 'project', aliases: ['Northstar'] },
        { key: 'challenger', aliases: ['Challenger'] },
      ],
    }))

    // The openai slot credits both identities, so the denominator counts named
    // presence credits rather than the two slots they were found in.
    expect(overview.namedShareOfVoice).toEqual({
      denominator: 3,
      entries: [
        { key: 'project', credits: 2, share: 2 / 3 },
        { key: 'challenger', credits: 1, share: 1 / 3 },
      ],
    })
  })

  it('leaves the named share absent when nothing named was found', () => {
    expect(buildMeasurementOverview(overviewInput()).namedShareOfVoice).toBeNull()
    expect(buildMeasurementOverview(overviewInput({
      namedIdentities: [{ key: 'absent', aliases: ['Absent Brand'] }],
    })).namedShareOfVoice).toBeNull()
  })

  it('flags the ambiguous attribution behind a property row', () => {
    const overview = buildMeasurementOverview(overviewInput({
      scopeTargetIds: ['shared-a', 'shared-b'],
      usageEdges: [
        ...baseInput().usageEdges,
        { id: 'shared-a-edge', type: 'target', executionId: 'exec-shared', targetId: 'shared-a' },
        { id: 'shared-b-edge', type: 'target', executionId: 'exec-shared', targetId: 'shared-b' },
      ],
      observations: [{ ...baseInput().observations[0]!, citedUrls: ['https://northstar.example/shared/article'] }],
    }))

    expect(overview.properties.map(row => [row.targetId, row.flags])).toEqual([['shared-a', 1], ['shared-b', 1]])
    expect(overview.flags).toBe(2)
  })

  it('reuses prepared attribution indexes across a portfolio of market scopes', () => {
    const input = overviewInput()
    const evidencePasses: number[] = []
    const expected = buildMeasurementOverview({ ...input, scopeTargetIds: ['north'] })
    const evaluator = createMeasurementOverviewEvaluator(input, {
      onEvidenceIndexed: rows => evidencePasses.push(rows),
    })

    // A large portfolio evaluates its main scope plus every market. The work
    // that walks every attributed source must remain one preparation pass.
    for (let index = 0; index < 157; index++) {
      const targetIds = index % 2 === 0 ? ['north'] : ['harbor', 'north']
      const overview = evaluator.evaluate(targetIds)
      if (index === 0) expect(overview).toEqual(expected)
    }

    expect(evidencePasses).toEqual([6])
  })

  it('indexes shared attribution evidence once before deriving every Property row', () => {
    const evidencePasses: number[] = []
    const options: MeasurementOverviewBuildOptions = {
      onEvidenceIndexed: rows => evidencePasses.push(rows),
    }

    const overview = buildMeasurementOverview(overviewInput(), options)

    // Two observations × three usage edges × one source URL. This asserts
    // deterministic structural work instead of a machine-dependent duration.
    expect(evidencePasses).toEqual([6])
    expect(overview.properties.map(row => row.targetId)).toEqual(['harbor', 'north'])
  })
})

/** `no-sources`: answered by an engine that returns no sources (a local model). */
type CitationAnswer = 'cited' | 'not-cited' | 'unchecked' | 'unchecked-cited' | 'missing' | 'no-sources' | 'not-used' | 'not-used-cited'

const citationProvider = (answer: CitationAnswer) => answer === 'no-sources' ? 'local' : 'openai'

/** One Property over one execution per answer, each answered by one engine. */
function citationInput(answers: readonly CitationAnswer[]): MeasurementOverviewInput {
  const slots = answers.map((answer, index) => ({
    id: `slot-${String(index).padStart(2, '0')}`, executionId: `exec-${index}`, queryText: `service ${index}`,
    provider: citationProvider(answer), location: null,
  }))
  return {
    ...baseInput(),
    groups: [{ id: 'north-region', label: 'North region', targetIds: ['north'], competitors: [] }],
    expectedSlots: slots,
    usageEdges: slots.map((slot, index) => ({ id: `north-edge-${index}`, type: 'target' as const, executionId: slot.executionId, targetId: 'north' })),
    observations: answers.flatMap((answer, index) => answer === 'missing' ? [] : [{
      id: `observation-${index}`, executionId: `exec-${index}`, queryText: `service ${index}`, provider: citationProvider(answer), location: null,
      answerText: 'Northstar North is an option.',
      citedUrls: answer === 'cited' || answer === 'unchecked-cited' || answer === 'not-used-cited' ? ['https://northstar.example/locations/north'] : [],
      citedUrlsComplete: answer === 'cited' || answer === 'not-cited' || answer === 'not-used' || answer === 'not-used-cited',
      ...(answer === 'not-used' || answer === 'not-used-cited' ? { retrievalStatus: RetrievalStatuses['not-used'] } : {}),
      ...(answer === 'no-sources' ? { citationMeasured: false } : {}),
    }]),
    scopeTargetIds: ['north'],
  }
}

function northTarget(report: ReturnType<typeof buildMeasurementReport>) {
  return report.targets.find(target => target.id === 'north')!
}

/** Three cited, six not cited, one saved answer whose sources could not be checked. */
const TEN: readonly CitationAnswer[] = [
  'cited', 'cited', 'cited', 'not-cited', 'not-cited', 'not-cited', 'not-cited', 'not-cited', 'not-cited', 'unchecked',
]

describe('citation coverage over checked answers', () => {
  it('reads 3 of 9 with one unchecked on the overview, its Property row, and the revision report', () => {
    const expected = { numerator: 3, denominator: 9, rate: 3 / 9, unchecked: 1 }
    const overview = buildMeasurementOverview(citationInput(TEN))
    expect(overview.citationCoverage).toEqual(expected)
    expect(overview.properties[0]!.citationCoverage).toEqual(expected)
    expect(overview.properties[0]!.providers[0]!.citationCoverage).toEqual(expected)
    const report = buildMeasurementReport(citationInput(TEN))
    expect(northTarget(report).citationCoverage).toEqual(expected)
    expect(report.groups[0]!.answerCoverage).toEqual(expected)
    expect(report.groups[0]!.completeness).toMatchObject({ executed: 10, expected: 10, sourceCompleteObservations: 9 })
  })

  it('excludes an unchecked answer that carries a captured positive', () => {
    const answers = TEN.map((answer, index) => index === 9 ? 'unchecked-cited' as const : answer)
    const expected = { numerator: 3, denominator: 9, rate: 3 / 9, unchecked: 1 }
    expect(buildMeasurementOverview(citationInput(answers)).citationCoverage).toEqual(expected)
    expect(northTarget(buildMeasurementReport(citationInput(answers))).citationCoverage).toEqual(expected)
  })

  it('is unavailable only when every answer is unchecked', () => {
    const unavailable = { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' }
    expect(buildMeasurementOverview(citationInput(['unchecked', 'unchecked-cited'])).citationCoverage).toEqual(unavailable)
    expect(northTarget(buildMeasurementReport(citationInput(['unchecked', 'unchecked-cited']))).citationCoverage).toEqual(unavailable)
  })

  it('leaves answers written without a web search out of every citation rate and counts them beside it (#1161)', () => {
    // Three cited, six not cited, one saved answer the provider wrote with no
    // retrieval step: it cites nothing by construction, so it is not a
    // searched miss and leaves both sides of the cited rate.
    const answers: readonly CitationAnswer[] = [
      'cited', 'cited', 'cited', 'not-cited', 'not-cited', 'not-cited', 'not-cited', 'not-cited', 'not-cited', 'not-used',
    ]
    const expected = { numerator: 3, denominator: 9, rate: 3 / 9, excludedNoRetrieval: 1 }
    const overview = buildMeasurementOverview(citationInput(answers))
    expect(overview.citationCoverage).toEqual(expected)
    expect(overview.properties[0]!.citationCoverage).toEqual(expected)
    expect(overview.properties[0]!.providers[0]!.citationCoverage).toEqual(expected)
    const report = buildMeasurementReport(citationInput(answers))
    expect(northTarget(report).citationCoverage).toEqual(expected)
    expect(report.groups[0]!.answerCoverage).toEqual(expected)
    expect(report.groups[0]!.completeness).toMatchObject({ executed: 10, expected: 10, sourceCompleteObservations: 10 })
    // Mention reads the answer text, which does not need search: the
    // no-retrieval answer stays in the mention denominator.
    expect(overview.mentionCoverage).toEqual({ numerator: 10, denominator: 10, rate: 1 })
    expect(northTarget(report).mentionCoverage).toEqual({ numerator: 10, denominator: 10, rate: 1 })
  })

  it('does not count a captured positive on a no-retrieval answer', () => {
    // A stored cited URL on an answer the provider wrote without searching
    // cannot be a searched citation: the numerator reads checked answers only.
    const answers: readonly CitationAnswer[] = [
      'cited', 'cited', 'cited', 'not-cited', 'not-cited', 'not-cited', 'not-cited', 'not-cited', 'not-cited', 'not-used-cited',
    ]
    const expected = { numerator: 3, denominator: 9, rate: 3 / 9, excludedNoRetrieval: 1 }
    expect(buildMeasurementOverview(citationInput(answers)).citationCoverage).toEqual(expected)
    expect(northTarget(buildMeasurementReport(citationInput(answers))).citationCoverage).toEqual(expected)
  })

  it('is unavailable only when every answer was written without a search', () => {
    const unavailable = { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' }
    expect(buildMeasurementOverview(citationInput(['not-used', 'not-used'])).citationCoverage).toEqual(unavailable)
    expect(northTarget(buildMeasurementReport(citationInput(['not-used', 'not-used']))).citationCoverage).toEqual(unavailable)
  })

  it('still withholds the rate for a missing answer beside an unchecked one', () => {
    const answers = TEN.map((answer, index) => index === 8 ? 'missing' as const : answer)
    expect(buildMeasurementOverview(citationInput(answers)).citationCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
    expect(northTarget(buildMeasurementReport(citationInput(answers))).citationCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'incomplete' })
  })
})

describe('citation coverage beside engines that return no sources', () => {
  // TEN plus two answers from a local model: whether those cite the Property
  // was never measured, so they are in neither side and counted on their own.
  const TWELVE: readonly CitationAnswer[] = [...TEN, 'no-sources', 'no-sources']

  it('reads 3 of 9 with one unchecked and two not measured, everywhere the rate is read', () => {
    const expected = { numerator: 3, denominator: 9, rate: 3 / 9, unchecked: 1, citationNotMeasured: 2 }
    const overview = buildMeasurementOverview(citationInput(TWELVE))
    expect(overview.citationCoverage).toEqual(expected)
    expect(overview.properties[0]!.citationCoverage).toEqual(expected)
    const report = buildMeasurementReport(citationInput(TWELVE))
    expect(northTarget(report).citationCoverage).toEqual(expected)
    expect(report.groups[0]!.answerCoverage).toEqual(expected)
    // Each engine is read over its own answers: the local engine measured none.
    expect(overview.properties[0]!.providers.map(row => [row.provider, row.citationCoverage])).toEqual([
      ['local', { numerator: null, denominator: null, rate: null, reason: 'citation-not-measured' }],
      ['openai', { numerator: 3, denominator: 9, rate: 3 / 9, unchecked: 1 }],
    ])
    // Mention is independent: every answer, the local ones included, names the Property.
    expect(overview.mentionCoverage).toEqual({ numerator: 12, denominator: 12, rate: 1 })
  })

  it('keeps those answers out of the capture basis without calling it incomplete or historical', () => {
    const report = buildMeasurementReport(citationInput(TWELVE))
    expect(report.groups[0]!.completeness).toEqual({
      executed: 12, expected: 12, sourceCompleteObservations: 9, citationNotMeasuredObservations: 2,
      complete: true, sourceComplete: false, answerComplete: true,
    })
    expect(report.diagnostics).toMatchObject({
      evidenceIncompleteObservationIds: ['observation-9'],
      citationNotMeasuredObservationIds: ['observation-10', 'observation-11'],
      historicalObservationIds: [],
    })
    // With nothing partly saved, an engine without sources leaves the capture complete.
    expect(buildMeasurementReport(citationInput(['cited', 'no-sources'])).groups[0]!.completeness)
      .toMatchObject({ sourceCompleteObservations: 1, citationNotMeasuredObservations: 1, sourceComplete: true })
  })

  it('counts a skipped search separately from a source-less or partially captured answer', () => {
    const input = citationInput(['cited', 'not-cited', 'unchecked', 'not-used', 'no-sources'])
    const expected = { numerator: 1, denominator: 2, rate: 0.5, unchecked: 1, excludedNoRetrieval: 1, citationNotMeasured: 1 }
    expect(buildMeasurementOverview(input).citationCoverage).toEqual(expected)
    expect(northTarget(buildMeasurementReport(input)).citationCoverage).toEqual(expected)
  })

  it('marks each such answer not measured, never not cited', () => {
    const answers = buildMeasurementEvidence(citationInput(['not-cited', 'no-sources'])).answers
    expect(answers.map(answer => [answer.observationId, answer.cited, answer.citationMeasured, answer.evidenceComplete, answer.historical]))
      .toEqual([
        ['observation-0', false, true, true, false],
        ['observation-1', null, false, false, false],
      ])
  })

  it('names its own reason only when every answer has no sources', () => {
    const notMeasured = { numerator: null, denominator: null, rate: null, reason: 'citation-not-measured' }
    const localOnly = citationInput(['no-sources', 'no-sources'])
    expect(buildMeasurementOverview(localOnly).citationCoverage).toEqual(notMeasured)
    const report = buildMeasurementReport(localOnly)
    expect(northTarget(report).citationCoverage).toEqual(notMeasured)
    expect(report.groups[0]!.targetCoverage).toEqual(notMeasured)
    // The mention is still measured over the same answers.
    expect(northTarget(report).mentionCoverage).toEqual({ numerator: 2, denominator: 2, rate: 1 })
    // A partly saved answer could have been checked, so its reason wins.
    const partial = { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' }
    expect(buildMeasurementOverview(citationInput(['no-sources', 'unchecked'])).citationCoverage).toEqual(partial)
    expect(northTarget(buildMeasurementReport(citationInput(['no-sources', 'unchecked']))).citationCoverage).toEqual(partial)
  })
})
