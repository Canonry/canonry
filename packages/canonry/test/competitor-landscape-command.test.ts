import { mockApiClient } from './helpers/mock-api-client.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CompetitorLandscapeResponse, CompetitorSuggestionsResponse } from '@canonry/canonry-contracts'

const mockGetCompetitorLandscape = vi.fn()
const mockSuggestCompetitors = vi.fn()

mockApiClient(() => ({ getCompetitorLandscape: mockGetCompetitorLandscape, suggestCompetitors: mockSuggestCompetitors }))

function fixture(): CompetitorLandscapeResponse {
  const row = (domain: string, pinned: boolean) => ({
    domain,
    label: domain,
    surfaceClass: pinned ? 'direct-competitor' as const : 'editorial-media' as const,
    pinned,
    mentionCount: pinned ? 2 : 0,
    shareOfVoice: pinned ? 50 : null,
    citationCount: 2,
    answeredResults: 4,
    firstSeenAt: '2026-09-01T00:00:00.000Z',
    lastSeenAt: '2026-09-01T00:00:00.000Z',
    sampleUrls: [],
  })
  return {
    window: '30d',
    scope: { kind: 'all-markets' },
    project: { ...row('acme.example', false), surfaceClass: 'own', shareOfVoice: 50 },
    pinned: [row('rival.example', true)],
    observed: [],
    otherSources: [row('guide.example', false)],
    evidence: {
      answeredResults: 4,
      sourceResults: 4,
      missingAnswerTextResults: 0,
      mentionCredits: 4,
      incompleteSourceResults: 0,
      excludedProbeResults: 1,
      excludedNonCompletedResults: 2,
    },
    marketState: null,
    filters: {
      scope: 'all-markets',
      groupKey: null,
      provider: null,
      queryClass: 'all',
      location: null,
      runId: null,
    },
    truncated: false,
  }
}

function captureLog(fn: () => Promise<void>): Promise<string> {
  const logs: string[] = []
  const original = console.log
  console.log = (...args: unknown[]) => logs.push(args.join(' '))
  return fn().finally(() => { console.log = original }).then(() => logs.join('\n'))
}

const { showCompetitorLandscape } = await import('../src/commands/competitor.js')
const { COMPETITOR_CLI_COMMANDS } = await import('../src/cli-commands/competitor.js')
const { dispatchRegisteredCommand } = await import('../src/cli-dispatch.js')

function comparisonFixture(): CompetitorLandscapeResponse {
  const data = fixture()
  const group = {
    provider: 'openai', model: 'gpt-test', servedModels: { status: 'known' as const, model: 'gpt-test-2026-09' },
    snapshotCount: 4, project: data.project, pinned: data.pinned, observed: data.observed,
    otherSources: data.otherSources, evidence: data.evidence, truncated: false,
  }
  data.modelComparison = {
    basis: 'requested-model', totalGroups: 51, truncated: true,
    groups: [
      group,
      { ...group, provider: 'gemini', model: null, servedModels: { status: 'unknown' } },
      { ...group, model: 'gpt-other', servedModels: { status: 'mixed', models: ['gpt-a', 'gpt-b'], includesUnknown: true }, truncated: true },
    ],
  }
  return data
}

describe('showCompetitorLandscape', () => {
  it('prints the basis beside the ratio and explains an unmeasured comparison', async () => {
    const response = fixture()
    response.filters.queryClass = 'non-brand'
    Object.assign(response, { basis: 'tracked', availability: 'measured', reason: null })
    mockGetCompetitorLandscape.mockResolvedValue(response)
    let output = await captureLog(() => showCompetitorLandscape('acme', {}))
    expect(output).toContain('SOV 50.0% · tracked competitors · non-brand queries')
    Object.assign(response, { basis: null, availability: 'not-measured', reason: 'no-competitors', pinned: [] })
    response.project.shareOfVoice = null
    output = await captureLog(() => showCompetitorLandscape('acme', {}))
    expect(output).toContain('SOV Not measured · non-brand queries')
    expect(output).toContain('No competitors configured.')
    // Neither the one-decimal nor the exact-100 form of a share may appear.
    expect(output).not.toMatch(/\b100(\.0)?%/)
  })

  beforeEach(() => vi.clearAllMocks())

  it('uses the server restatement flag for the exact selected population with no second request', async () => {
    const response = fixture()
    response.competitorSetChangedAt = '2026-09-15T00:00:00.000Z'
    response.competitorListRestated = true
    response.runCount = 2
    response.runIds = ['run-old', 'run-new']
    mockGetCompetitorLandscape.mockResolvedValue(response)
    let output = await captureLog(() => showCompetitorLandscape('acme', { runId: 'latest' }))
    expect(output).toContain('Competitor list changed 2026-09-15T00:00:00.000Z: earlier periods were restated')
    expect(mockGetCompetitorLandscape).toHaveBeenCalledWith('acme', expect.objectContaining({ runId: 'latest' }))

    response.competitorListRestated = false
    mockGetCompetitorLandscape.mockResolvedValue(response)
    output = await captureLog(() => showCompetitorLandscape('acme', {}))
    expect(output).not.toContain('Competitor list changed')

    response.competitorSetChangedAt = null
    response.competitorIdentityChangedAt = '2026-09-15T00:00:00.000Z'
    response.competitorListRestated = true
    mockGetCompetitorLandscape.mockResolvedValue(response)
    output = await captureLog(() => showCompetitorLandscape('acme', {}))
    expect(output).toContain('Competitor list changed 2026-09-15T00:00:00.000Z: earlier periods were restated')

    // Older servers may omit the additive flag. The CLI preserves their data
    // and does not make a capped or differently filtered second request.
    response.competitorListRestated = undefined
    mockGetCompetitorLandscape.mockResolvedValue(response)
    output = await captureLog(() => showCompetitorLandscape('acme', {}))
    expect(output).not.toContain('Competitor list changed')
    expect(mockGetCompetitorLandscape).toHaveBeenCalledTimes(4)
  })

  it('forwards explicit Advanced all-markets filters and prints the whole response for machine formats', async () => {
    const response = fixture()
    mockGetCompetitorLandscape.mockResolvedValue(response)

    const output = await captureLog(() => showCompetitorLandscape('acme', {
      window: '30d',
      scope: 'all-markets',
      provider: 'openai',
      queryClass: 'non-brand',
      format: 'jsonl',
    }))

    expect(mockGetCompetitorLandscape).toHaveBeenCalledWith('acme', {
      window: '30d',
      scope: 'all-markets',
      groupKey: undefined,
      provider: 'openai',
      queryClass: 'non-brand',
      location: undefined,
      runId: undefined,
    })
    expect(output.split('\n')).toHaveLength(1)
    expect(JSON.parse(output)).toEqual(response)
  })

  it('prints the project first, then pins before observed and source rows in human output', async () => {
    mockGetCompetitorLandscape.mockResolvedValue(fixture())
    const output = await captureLog(() => showCompetitorLandscape('acme', {}))

    expect(output.indexOf('Your brand')).toBeLessThan(output.indexOf('Pinned competitors'))
    expect(output).toContain('acme.example')
    expect(output.indexOf('Pinned competitors')).toBeLessThan(output.indexOf('Other cited sources'))
    expect(output).toContain('rival.example')
    expect(output).toContain('excluded: 1 probe, 2 non-completed')
    expect(output).not.toContain('Model comparison')
    expect(output).not.toContain('and not you')

    mockGetCompetitorLandscape.mockResolvedValue({ ...fixture(), namedInstead: { domain: 'rival.example', queries: [{ query: 'best homes', providers: ['gemini', 'openai'] }] } })
    expect(await captureLog(() => showCompetitorLandscape('acme', { namedInstead: 'rival.example' }))).toMatch(/Queries that named rival\.example and not you: 1\n {2}best homes · gemini, openai/)
    mockGetCompetitorLandscape.mockResolvedValue({ ...fixture(), namedInstead: { domain: 'rival.example', queries: [] } })
    expect(await captureLog(() => showCompetitorLandscape('acme', { namedInstead: 'rival.example' }))).toContain('Queries that named rival.example and not you: none')
  })

  it('says when observed names are the top slice of a longer list', async () => {
    const response = fixture()
    response.observedNames = [{ name: 'Harbor Lofts', answerCount: 3 }, { name: 'Pier Flats', answerCount: 2 }]
    response.observedNamesTotal = 60
    mockGetCompetitorLandscape.mockResolvedValue(response)
    const output = await captureLog(() => showCompetitorLandscape('acme', {}))
    expect(output).toContain('Names observed in answers (not a comparison set), top 2 of 60:')
    expect(output).toContain('Harbor Lofts · 3 answers')
  })

  it('prints model-group counts, requested and served identities, and comparison limits separately', async () => {
    mockGetCompetitorLandscape.mockResolvedValue(comparisonFixture())
    const output = await captureLog(() => showCompetitorLandscape('acme', { groupBy: 'model' }))

    expect(output).toContain('Model comparison · requested-model basis · 3 of 51 groups')
    expect(output).toContain('openai · requested model: gpt-test')
    expect(output).toContain('Served model evidence: gpt-test-2026-09')
    expect(output).toContain('gemini · requested model: Unknown (not recorded)')
    expect(output).toContain('Served model evidence: Unknown (not disclosed)')
    expect(output).toContain('Served model evidence: gpt-a, gpt-b, Unknown (not disclosed)')
    expect(output).toContain('Samples: 4 snapshot(s), 4 answer-text result(s), 4 source result(s).')
    expect(output).toContain('rival.example  mention 2 · citation 2 · SOV 50.0% · all queries · answers 4')
    expect(output).toContain('not form a matched-query or equal-weight comparison')
    expect(output).toContain('Additional groups are omitted')
    expect(output).toContain('Pinned competitors are complete')
  })

  it('discloses an exact requested-model filter without a model comparison', async () => {
    const response = fixture()
    response.filters.provider = 'openai'
    response.filters.model = 'gpt-test'
    mockGetCompetitorLandscape.mockResolvedValue(response)
    const output = await captureLog(() => showCompetitorLandscape('acme', { provider: 'openai', model: 'gpt-test' }))
    expect(output).toContain('Requested model filter: openai · gpt-test')
    expect(output).not.toContain('Model comparison')
  })

  it.each(['json', 'jsonl'])('keeps the full model comparison in %s output', async (format) => {
    const response = comparisonFixture()
    mockGetCompetitorLandscape.mockResolvedValue(response)
    const output = await captureLog(() => showCompetitorLandscape('acme', {
      groupBy: 'model', provider: 'openai', model: 'gpt-test', format,
    }))

    expect(mockGetCompetitorLandscape).toHaveBeenCalledWith('acme', expect.objectContaining({
      groupBy: 'model', provider: 'openai', model: 'gpt-test',
    }))
    expect(JSON.parse(output)).toEqual(response)
    if (format === 'jsonl') expect(output.split('\n')).toHaveLength(1)
  })
})

describe('competitor landscape CLI model filters', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetCompetitorLandscape.mockResolvedValue(fixture())
  })

  it.each([
    { flags: [], expected: {} },
    { flags: ['--group-key', 'north'], expected: { groupKey: 'north' } },
    { flags: ['--scope', 'project'], expected: { scope: 'project' } },
    { flags: ['--scope', 'all-markets'], expected: { scope: 'all-markets' } },
  ])('preserves portfolio scope with model comparison: $expected', async ({ flags, expected }) => {
    await captureLog(() => dispatchRegisteredCommand([
      'competitor', 'landscape', 'acme', ...flags, '--by-model', '--provider', 'openai', '--model', 'gpt-test',
      '--query-class', 'non-brand', '--location', 'nyc', '--window', '30d', '--run-id', 'run-1', '--named-instead', 'rival.example',
    ], 'json', COMPETITOR_CLI_COMMANDS).then(() => {}))

    expect(mockGetCompetitorLandscape).toHaveBeenCalledWith('acme', expect.objectContaining({
      ...expected, groupBy: 'model', provider: 'openai', model: 'gpt-test',
      queryClass: 'non-brand', location: 'nyc', window: '30d', runId: 'run-1', namedInstead: 'rival.example',
    }))
  })

  it('supports an exact model filter without requesting model grouping', async () => {
    await captureLog(() => dispatchRegisteredCommand([
      'competitor', 'landscape', 'acme', '--provider', 'gemini', '--model', 'gemini-test',
    ], 'json', COMPETITOR_CLI_COMMANDS).then(() => {}))

    expect(mockGetCompetitorLandscape.mock.calls[0]?.[1]).toMatchObject({ provider: 'gemini', model: 'gemini-test' })
    expect(mockGetCompetitorLandscape.mock.calls[0]?.[1]).not.toHaveProperty('groupBy')
  })

  it('rejects a model filter without a provider before the request', async () => {
    await expect(dispatchRegisteredCommand([
      'competitor', 'landscape', 'acme', '--by-model', '--model', 'gpt-test',
    ], 'json', COMPETITOR_CLI_COMMANDS)).rejects.toThrow('--model requires --provider')
    expect(mockGetCompetitorLandscape).not.toHaveBeenCalled()
  })

  it('keeps the default command pooled', async () => {
    await captureLog(() => dispatchRegisteredCommand(['competitor', 'landscape', 'acme'], 'json', COMPETITOR_CLI_COMMANDS).then(() => {}))
    expect(mockGetCompetitorLandscape.mock.calls[0]?.[1]).not.toHaveProperty('groupBy')
    expect(mockGetCompetitorLandscape.mock.calls[0]?.[1]).not.toHaveProperty('model')
  })
})

describe('competitor suggestion CLI', () => {
  it('passes bounded stored-evidence filters and streams candidates as JSONL', async () => {
    const response: CompetitorSuggestionsResponse = {
      project: 'acme', window: '30d', scope: { kind: 'project' },
      filters: { queryClass: 'non-brand', groupKey: null, limit: 2, minAnswers: 3 }, thresholds: { minAnswers: 3 },
      candidates: [{ domain: 'rival.example', label: 'Rival', names: [], namingAnswers: 3, citingAnswers: 3, bothAnswers: 3, pairedAnswers: 3, namedByOtherNameAnswers: 0, sweeps: 1, firstSeenAt: null, lastSeenAt: null, surfaceClass: 'direct-competitor', tracked: false, status: 'suggested', reason: null, sampleUrls: [] }],
      candidatesTotal: 1, excludedCounts: {}, unresolvedNames: [], evidence: { answeredResults: 3, sourceResults: 3, excludedProbeResults: 0, excludedNonCompletedResults: 0 }, runCount: 1, runIds: ['run-1'], countUnits: { answers: [], distinctNames: [], runs: [] }, truncated: false,
    }
    mockSuggestCompetitors.mockResolvedValue(response)
    const writes: string[] = []
    const stdoutWrite = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      writes.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString())
      return true
    }) as typeof process.stdout.write)
    await captureLog(() => dispatchRegisteredCommand([
      'competitor', 'suggest', 'acme', '--window', '30', '--min-answers', '3', '--query-class', 'non-brand', '--limit', '2',
    ], 'jsonl', COMPETITOR_CLI_COMMANDS).then(() => {}))
    stdoutWrite.mockRestore()
    expect(mockSuggestCompetitors).toHaveBeenCalledWith('acme', { window: '30d', minAnswers: 3, queryClass: 'non-brand', groupKey: undefined, limit: 2 })
    expect(JSON.parse(writes.join(''))).toMatchObject({ project: 'acme', domain: 'rival.example', filters: response.filters })
    const text = await captureLog(() => dispatchRegisteredCommand(['competitor', 'suggest', 'acme'], 'text', COMPETITOR_CLI_COMMANDS).then(() => {}))
    expect(text).toContain('both in 3, paired in 3')
  })
})
