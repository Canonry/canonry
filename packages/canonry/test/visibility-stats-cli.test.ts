import { mockApiClient } from './helpers/mock-api-client.js'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import type { VisibilityCompareDto, VisibilityStatsDto } from '@canonry/canonry-contracts'

const mockGetVisibilityStats = vi.fn()
const mockGetVisibilityCompare = vi.fn()

mockApiClient(() => ({
  getVisibilityStats: mockGetVisibilityStats,
  getVisibilityCompare: mockGetVisibilityCompare,
}))

/** Capture process.stdout.write (jsonl path) AND console.log (text/json path). */
function captureOutput(fn: () => Promise<void>): { run: Promise<void>; text: () => string; lines: () => string[] } {
  let buf = ''
  const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    buf += String(chunk)
    return true
  })
  const logSpy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    buf += `${args.join(' ')}\n`
  })
  const run = fn().finally(() => {
    writeSpy.mockRestore()
    logSpy.mockRestore()
  })
  return { run, text: () => buf, lines: () => buf.split('\n').filter(Boolean) }
}

const { showVisibilityCompare, showVisibilityStats } = await import('../src/commands/visibility-stats.js')

const data: VisibilityStatsDto = {
  project: 'acme',
  groupBy: 'provider',
  window: { since: null, until: null, lastRuns: 3, runCount: 3 },
  totals: { total: 6, citationNotMeasured: 0, checked: 5, mentioned: 3, cited: 4, mentionRate: 0.6, citedRate: 0.6667 },
  byProvider: [
    { provider: 'gemini', total: 3, citationNotMeasured: 0, checked: 3, mentioned: 2, cited: 2, mentionRate: 0.6667, citedRate: 0.6667, firstObserved: '2026-06-01T00:00:00.000Z', lastObserved: '2026-06-05T00:00:00.000Z' },
    { provider: 'openai', total: 3, citationNotMeasured: 0, checked: 2, mentioned: 1, cited: 2, mentionRate: 0.5, citedRate: 0.6667, firstObserved: '2026-06-01T00:00:00.000Z', lastObserved: '2026-06-05T00:00:00.000Z' },
  ],
  queries: [
    {
      queryId: 'q1',
      query: 'best AEO platform',
      total: 4,
      citationNotMeasured: 0,
      checked: 4,
      mentioned: 3,
      cited: 3,
      mentionRate: 0.75,
      citedRate: 0.75,
      firstObserved: '2026-06-01T00:00:00.000Z',
      lastObserved: '2026-06-05T00:00:00.000Z',
      providers: [
        { provider: 'gemini', total: 2, citationNotMeasured: 0, checked: 2, mentioned: 2, cited: 2, mentionRate: 1, citedRate: 1, firstObserved: '2026-06-01T00:00:00.000Z', lastObserved: '2026-06-05T00:00:00.000Z' },
        { provider: 'openai', total: 2, citationNotMeasured: 0, checked: 2, mentioned: 1, cited: 1, mentionRate: 0.5, citedRate: 0.5, firstObserved: '2026-06-01T00:00:00.000Z', lastObserved: '2026-06-05T00:00:00.000Z' },
      ],
    },
    {
      queryId: 'q2',
      query: 'AI search optimization',
      total: 2,
      citationNotMeasured: 0,
      checked: 1,
      mentioned: 0,
      cited: 1,
      mentionRate: 0,
      citedRate: 0.5,
      firstObserved: '2026-06-01T00:00:00.000Z',
      lastObserved: '2026-06-05T00:00:00.000Z',
      providers: [],
    },
  ],
}

function compareData(queryClass: 'non-brand' | 'pooled'): VisibilityCompareDto {
  const window = (month: string) => ({
    month,
    since: `${month}-01T00:00:00.000Z`,
    until: `${month}-28T23:59:59.999Z`,
    runCount: 6,
    lowRunCount: false,
  })
  const period = { availability: 'available' as const, point: 0.5, ciLow: 0.2, ciHigh: 0.8, numerator: 2, denominator: 4 }
  return {
    project: 'acme',
    from: window('2026-05'),
    to: window('2026-06'),
    basket: { queryCount: 1, excludedFromOnly: 0, excludedToOnly: 0, providers: ['openai'], excludedProviders: [] },
    metrics: [{
      key: 'mention-share-of-voice',
      label: 'Named share of voice',
      queryClass,
      driftRobust: true,
      from: period,
      to: period,
      rateRatio: 1,
      direction: 'flat',
      verdict: 'within-noise',
    }],
    queriesMentioned: { from: { count: 1, of: 1 }, to: { count: 1, of: 1 } },
    byProvider: [],
    modelChanges: [],
    continuity: { status: 'comparable', comparedProviders: ['openai'], providers: [] },
    competitors: { from: [], to: [] },
  }
}

describe('showVisibilityStats', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetVisibilityStats.mockResolvedValue(data)
  })

  it('json emits the full DTO unchanged', async () => {
    const cap = captureOutput(() => showVisibilityStats('acme', { format: 'json', byProvider: true }))
    await cap.run
    expect(JSON.parse(cap.text())).toEqual(data)
  })

  it('jsonl streams one record per query, stamped with project + runCount', async () => {
    const cap = captureOutput(() => showVisibilityStats('acme', { format: 'jsonl', byProvider: true }))
    await cap.run
    const rows = cap.lines().map((l) => JSON.parse(l))
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ project: 'acme', runCount: 3, queryId: 'q1', mentionRate: 0.75 })
    // each record is self-contained and carries the nested providers
    expect(rows[0].providers).toHaveLength(2)
  })

  it('passes since/until/lastRuns/groupBy through to the client', async () => {
    await showVisibilityStats('acme', { since: '2026-06-01', groupBy: 'provider', format: 'json' })
    expect(mockGetVisibilityStats).toHaveBeenCalledWith('acme', {
      since: '2026-06-01',
      until: undefined,
      lastRuns: undefined,
      groupBy: 'provider',
    })

    await showVisibilityStats('acme', { lastRuns: 5, format: 'json' })
    expect(mockGetVisibilityStats).toHaveBeenLastCalledWith('acme', {
      since: undefined,
      until: undefined,
      lastRuns: 5,
      groupBy: undefined,
    })
  })

  it('text renders both signals, the sample-size fractions, and a TOTAL row', async () => {
    const cap = captureOutput(() => showVisibilityStats('acme', { format: undefined, byProvider: true }))
    await cap.run
    const out = cap.text()
    expect(out).toContain('best AEO platform')
    expect(out).toContain('TOTAL')
    // cited shows cited/total; mentioned shows mentioned/checked
    expect(out).toContain('3/4') // q1 cited/total AND mentioned/checked are both 3/4
    expect(out).toContain('75.0%')
    // per-provider pooled section
    expect(out).toContain('By provider (pooled across queries)')
    expect(out).toContain('gemini')
  })

  it('text prints the class split under TOTAL, non-brand first, and skips an empty class', async () => {
    mockGetVisibilityStats.mockResolvedValue({
      ...data,
      byQueryClass: {
        nonBrand: { total: 4, citationNotMeasured: 0, checked: 4, mentioned: 1, cited: 2, mentionRate: 0.25, citedRate: 0.5 },
        branded: { total: 2, citationNotMeasured: 0, checked: 1, mentioned: 1, cited: 2, mentionRate: 1, citedRate: 1 },
        unclassified: { total: 0, citationNotMeasured: 0, checked: 0, mentioned: 0, cited: 0, mentionRate: null, citedRate: null },
      },
    })
    const cap = captureOutput(() => showVisibilityStats('acme', {}))
    await cap.run
    const lines = cap.lines()
    const total = lines.findIndex((line) => line.startsWith('TOTAL'))
    expect(lines[total + 1]).toMatch(/^ {2}non-brand\s+2\/4\s+50(\.0)?%\s+1\/4\s+25(\.0)?%/)
    expect(lines[total + 2]).toMatch(/^ {2}branded\s+2\/2/)
    expect(cap.text()).not.toContain('unclassified')
  })

  it('text reads an engine without sources as n/m and takes Cited over the measured answers only', async () => {
    mockGetVisibilityStats.mockResolvedValue({
      ...data,
      totals: { total: 6, citationNotMeasured: 2, checked: 6, mentioned: 3, cited: 2, mentionRate: 0.5, citedRate: 0.5 },
      byProvider: [
        { provider: 'local', total: 2, citationNotMeasured: 2, checked: 2, mentioned: 1, cited: 0, mentionRate: 0.5, citedRate: null, firstObserved: '2026-06-01T00:00:00.000Z', lastObserved: '2026-06-05T00:00:00.000Z' },
        { provider: 'openai', total: 4, citationNotMeasured: 0, checked: 4, mentioned: 2, cited: 2, mentionRate: 0.5, citedRate: 0.5, firstObserved: '2026-06-01T00:00:00.000Z', lastObserved: '2026-06-05T00:00:00.000Z' },
      ],
    } satisfies VisibilityStatsDto)
    const cap = captureOutput(() => showVisibilityStats('acme', { byProvider: true }))
    await cap.run
    const lines = cap.lines()
    expect(lines).toContain('Cited = cited/measured snapshots (n/m: the engine returns no sources) · Mentioned = mentioned/checked (checked excludes "not checked")')
    // 2 cited of the 4 answers that could cite; the 2 without sources are out of the base.
    expect(lines.find((line) => line.startsWith('TOTAL'))).toMatch(/^TOTAL\s+2\/4\s+50(\.0)?%\s+3\/6\s+50(\.0)?%/)
    // The local engine measured no citation: n/m and no rate, never 0/2 or 0%.
    expect(lines.find((line) => line.startsWith('  local'))).toMatch(/^ {2}local\s+n\/m\s+—\s+1\/2\s+50(\.0)?%/)
  })

  it('text reads every answer as measured from a server that predates citationNotMeasured', async () => {
    // An older server sends no citationNotMeasured: it counted every answer as measured.
    const older = <T extends { citationNotMeasured: number }>({ citationNotMeasured: _notMeasured, ...counts }: T) => counts
    mockGetVisibilityStats.mockResolvedValue({
      ...data,
      totals: older(data.totals),
      byProvider: data.byProvider.map(older),
      queries: data.queries.map(query => ({ ...older(query), providers: query.providers.map(older) })),
    })
    const cap = captureOutput(() => showVisibilityStats('acme', { byProvider: true }))
    await cap.run
    const lines = cap.lines()
    expect(lines.find((line) => line.startsWith('TOTAL'))).toMatch(/^TOTAL\s+4\/6\s+66\.7%\s+3\/5\s+60(\.0)?%/)
    expect(lines.find((line) => line.startsWith('  gemini'))).toMatch(/^ {2}gemini\s+2\/3\s+66\.7%/)
    expect(cap.text()).not.toContain('NaN')
  })

  it('text renders an empty-state hint when there are no rows', async () => {
    mockGetVisibilityStats.mockResolvedValue({
      ...data,
      queries: [],
      byProvider: [],
      totals: { total: 0, citationNotMeasured: 0, checked: 0, mentioned: 0, cited: 0, mentionRate: null, citedRate: null },
      window: { since: null, until: null, lastRuns: null, runCount: 0 },
    } satisfies VisibilityStatsDto)
    const cap = captureOutput(() => showVisibilityStats('acme', {}))
    await cap.run
    expect(cap.text()).toContain('No answer-visibility snapshots')
  })

  it('prints the API basis and availability beside the class-scoped figure', async () => {
    const share = { basis: 'observed', availability: 'measured', reason: null, queryClass: 'non-brand', percent: 25, competitorCount: 3, projectMentions: 3, competitorMentions: 9, snapshotsWithAnswerText: 3, perCompetitor: [] }
    mockGetVisibilityStats.mockResolvedValue({ ...data, shareOfVoice: share })
    let output = captureOutput(() => showVisibilityStats('acme', { shareOfVoice: true }))
    await output.run
    expect(output.text()).toContain('Share of voice (non-brand queries): 25.0% · observed competitors')
    mockGetVisibilityStats.mockResolvedValue({ ...data, shareOfVoice: { ...share, percent: null, availability: 'not-measured', reason: 'insufficient-observed' } })
    output = captureOutput(() => showVisibilityStats('acme', { shareOfVoice: true }))
    await output.run
    expect(output.text()).toContain('Not measured · observed competitors')
    expect(output.text()).toContain('Requires 3 observed competitors mentioned in at least 3 answers each.')
  })

  it('prints an older server share (no availability field) as a 0..100 percent', async () => {
    const legacy = { queryClass: 'non-brand' as const, percent: 25, competitorCount: 3, projectMentions: 3, competitorMentions: 9, snapshotsWithAnswerText: 3, perCompetitor: [] }
    mockGetVisibilityStats.mockResolvedValue({ ...data, shareOfVoice: legacy })
    let cap = captureOutput(() => showVisibilityStats('acme', { shareOfVoice: true }))
    await cap.run
    expect(cap.text()).toContain('Share of voice (non-brand queries): 25.0%  (you 3 vs competitors 9 brand mentions across 3 answers)')

    mockGetVisibilityStats.mockResolvedValue({ ...data, shareOfVoice: { ...legacy, percent: 0.04 } })
    cap = captureOutput(() => showVisibilityStats('acme', { shareOfVoice: true }))
    await cap.run
    expect(cap.text()).toContain('Share of voice (non-brand queries): <0.1%  (you 3')
  })

  it('prints the project rank and each competitor rank and share', async () => {
    const share = {
      basis: 'tracked', availability: 'measured', reason: null, queryClass: 'non-brand', percent: 40, competitorCount: 2,
      projectMentions: 4, competitorMentions: 6, snapshotsWithAnswerText: 8, projectRank: 1,
      perCompetitor: [
        { domain: 'harbor.example', mentions: 3, share: 30, rank: 2 },
        { domain: 'summit.example', mentions: 3, share: 30, rank: 2 },
      ],
    }
    mockGetVisibilityStats.mockResolvedValue({ ...data, shareOfVoice: share })
    let cap = captureOutput(() => showVisibilityStats('acme', { shareOfVoice: true }))
    await cap.run
    expect(cap.text()).toContain('  You rank 1 of 3 by brand mentions')
    expect(cap.text()).toContain('  2. harbor.example: 3  (30.0%)')
    expect(cap.text()).toContain('  2. summit.example: 3  (30.0%)')

    // A server that predates rank and share prints the plain counts.
    const { projectRank: _rank, ...older } = share
    mockGetVisibilityStats.mockResolvedValue({ ...data, shareOfVoice: { ...older, perCompetitor: older.perCompetitor.map(({ domain, mentions }) => ({ domain, mentions })) } })
    cap = captureOutput(() => showVisibilityStats('acme', { shareOfVoice: true }))
    await cap.run
    expect(cap.text()).not.toContain('You rank')
    expect(cap.text()).toContain('  harbor.example: 3\n')
  })

  it('adds a Mention share column to the by-topic table when rows carry a share', async () => {
    const counts = { citationNotMeasured: 0, citationMeasured: 6, firstObserved: '2026-06-01T00:00:00.000Z', lastObserved: '2026-07-01T00:00:00.000Z', providers: [] }
    const rowShare = (percent: number | null) => ({
      basis: 'tracked', availability: 'measured', reason: null, queryClass: 'non-brand', percent, competitorCount: 2,
      projectMentions: 2, competitorMentions: 4, snapshotsWithAnswerText: 6, projectRank: 2, perCompetitor: [],
    })
    mockGetVisibilityStats.mockResolvedValue({
      ...data,
      groupBy: 'topic',
      byTopic: {
        membership: 'current',
        queryClass: 'non-brand',
        rows: [
          { topicId: 't1', name: 'Therapy', queryCount: 2, otherClassQueryCount: 0, total: 6, checked: 6, mentioned: 2, cited: 2, mentionRate: 0.333333, citedRate: 0.333333, ...counts, shareOfVoice: rowShare(33.333333) },
          { topicId: null, name: 'Unassigned', queryCount: 1, otherClassQueryCount: 0, total: 6, checked: 6, mentioned: 0, cited: 0, mentionRate: 0, citedRate: 0, ...counts, shareOfVoice: rowShare(null) },
        ],
      },
    })
    const cap = captureOutput(() => showVisibilityStats('acme', { groupBy: 'topic', shareOfVoice: true }))
    await cap.run
    const lines = cap.lines()
    expect(lines.find(line => line.startsWith('Topic'))).toMatch(/Ment%\s+Mention share$/)
    expect(lines.find(line => line.startsWith('Therapy'))).toMatch(/33\.3%$/)
    expect(lines.find(line => line.startsWith('Unassigned'))).toMatch(/—$/)
    expect(cap.text()).toContain("Mention share = your mentions out of all mentions of you and your tracked competitors in that topic's answers")
  })

  it('names the observed competitors under the by-topic table when the frame is observed', async () => {
    const counts = { citationNotMeasured: 0, citationMeasured: 4, firstObserved: '2026-06-01T00:00:00.000Z', lastObserved: '2026-07-01T00:00:00.000Z', providers: [] }
    const share = {
      basis: 'observed', availability: 'measured', reason: null, queryClass: 'non-brand', percent: 16.666667, competitorCount: 3,
      projectMentions: 1, competitorMentions: 5, snapshotsWithAnswerText: 4, projectRank: 3, perCompetitor: [],
    }
    mockGetVisibilityStats.mockResolvedValue({
      ...data,
      groupBy: 'topic',
      byTopic: {
        membership: 'current',
        queryClass: 'non-brand',
        rows: [
          { topicId: 't1', name: 'Therapy', queryCount: 2, otherClassQueryCount: 0, total: 4, checked: 4, mentioned: 1, cited: 0, mentionRate: 0.25, citedRate: 0, ...counts, shareOfVoice: share },
          { topicId: null, name: 'Unassigned', queryCount: 0, otherClassQueryCount: 0, total: 0, checked: 0, mentioned: 0, cited: 0, mentionRate: null, citedRate: null, ...counts, citationMeasured: 0, shareOfVoice: { ...share, percent: null, projectRank: null, reason: 'no-answers', availability: 'not-measured', projectMentions: 0, competitorMentions: 0, snapshotsWithAnswerText: 0 } },
        ],
      },
    })
    const cap = captureOutput(() => showVisibilityStats('acme', { groupBy: 'topic', shareOfVoice: true }))
    await cap.run
    expect(cap.text()).toContain("Mention share = your mentions out of all mentions of you and the observed competitors (one set for every topic) in that topic's answers")
    expect(cap.text()).not.toContain('your tracked competitors')
    // The empty Unassigned row is noise beside a topic.
    expect(cap.lines().some(line => line.startsWith('Unassigned'))).toBe(false)
  })

  it('keeps the Unassigned row when the read is narrowed to it, so the table is never header-only', async () => {
    const counts = { citationNotMeasured: 0, citationMeasured: 0, firstObserved: null, lastObserved: null, providers: [] }
    mockGetVisibilityStats.mockResolvedValue({
      ...data,
      groupBy: 'topic',
      topic: { topicId: null, name: 'Unassigned', membership: 'current' },
      byTopic: {
        membership: 'current',
        queryClass: 'non-brand',
        rows: [{ topicId: null, name: 'Unassigned', queryCount: 0, otherClassQueryCount: 0, total: 0, checked: 0, mentioned: 0, cited: 0, mentionRate: null, citedRate: null, ...counts }],
      },
    })
    const cap = captureOutput(() => showVisibilityStats('acme', { groupBy: 'topic', topic: 'Unassigned' }))
    await cap.run
    const lines = cap.lines()
    const header = lines.findIndex(line => /^Topic\s+Queries/.test(line))
    expect(header).toBeGreaterThan(-1)
    expect(lines[header + 2]).toMatch(/^Unassigned\s+0\s+0\s+0\/0/)
    expect(mockGetVisibilityStats).toHaveBeenCalledWith('acme', expect.objectContaining({ groupBy: 'topic', topic: 'Unassigned' }))
  })

  it('distinguishes a missing competitor frame from a configured frame with no mentions', async () => {
    const share = {
      queryClass: 'non-brand' as const,
      percent: null,
      competitorCount: 0,
      projectMentions: 0,
      competitorMentions: 0,
      snapshotsWithAnswerText: 2,
      perCompetitor: [],
    }
    mockGetVisibilityStats.mockResolvedValue({ ...data, shareOfVoice: share })
    let cap = captureOutput(() => showVisibilityStats('acme', { shareOfVoice: true }))
    await cap.run
    expect(cap.text()).toContain('— (no competitors configured)')

    mockGetVisibilityStats.mockResolvedValue({
      ...data,
      shareOfVoice: { ...share, competitorCount: 1 },
    })
    cap = captureOutput(() => showVisibilityStats('acme', { shareOfVoice: true }))
    await cap.run
    expect(cap.text()).toContain('— (no brands mentioned in scope)')
    expect(cap.text()).not.toContain('no competitors configured')
  })
})

describe('showVisibilityCompare', () => {
  it.each([
    ['non-brand', 'Named share of voice · non-brand queries'],
    ['pooled', 'Named share of voice · pooled queries; classification unavailable'],
  ] as const)('prints the metric query class for %s scope', async (queryClass, expected) => {
    mockGetVisibilityCompare.mockResolvedValue(compareData(queryClass))
    const cap = captureOutput(() => showVisibilityCompare('acme', { from: '2026-05', to: '2026-06' }))
    await cap.run
    expect(cap.text()).toContain(expected)
  })

  it('prints preserved observations without presenting project-only counts as share', async () => {
    const dto = compareData('non-brand')
    const unavailable = {
      availability: 'no-competitive-frame' as const,
      point: null,
      ciLow: null,
      ciHigh: null,
      numerator: 3,
      denominator: 0,
    }
    dto.metrics[0] = {
      ...dto.metrics[0]!,
      from: unavailable,
      to: { ...unavailable, numerator: 2 },
      rateRatio: null,
      direction: null,
      verdict: 'insufficient-data',
    }
    mockGetVisibilityCompare.mockResolvedValue(dto)

    const cap = captureOutput(() => showVisibilityCompare('acme', { from: '2026-05', to: '2026-06' }))
    await cap.run

    expect(cap.text()).toContain('unavailable: no competitive frame (3 observed)')
    expect(cap.text()).toContain('unavailable: no competitive frame (2 observed)')
    // An exact 100% reads '100%' now, so match either form of a full share.
    expect(cap.text()).not.toMatch(/\b100(?:\.0)?%/)
  })
})

describe('monthly class metric presentation', () => {
  it('prints the distinct frozen Advanced cohort and preserves the complete JSON response', async () => {
    const dto = compareData('non-brand')
    dto.classComparison = { from: dto.from, to: dto.to, basket: { ...dto.basket, queryCount: 3, providers: ['gemini'], excludedProviders: ['openai'] }, continuity: { status: 'comparable', comparedProviders: ['gemini'], providers: [{ provider: 'openai', status: 'model-discontinuous', fromModels: ['old'], toModels: ['new'] }] }, modelChanges: [{ provider: 'openai', fromModels: ['old'], toModels: ['new'] }] }
    dto.metrics.push({ ...dto.metrics[0]!, key: 'mention-rate-branded', label: 'Mention rate', queryClass: 'branded', driftRobust: false })
    mockGetVisibilityCompare.mockResolvedValue(dto)
    const human = captureOutput(() => showVisibilityCompare('acme', { from: '2026-05', to: '2026-06' }))
    await human.run
    expect(human.text()).toContain('Class metrics basket (frozen Advanced): 3 queries; engines: gemini')
    expect(human.text()).toContain('Mention rate · branded queries · class basket')
    expect(human.text()).toContain('Class basket excludes openai: old -> new (model-discontinuous)')
    const machine = captureOutput(() => showVisibilityCompare('acme', { from: '2026-05', to: '2026-06', scope: 'property', scopeKey: 'harbor', marketKey: 'market', provider: 'gemini', format: 'json' }))
    await machine.run
    expect(JSON.parse(machine.text())).toEqual(dto)
    expect(mockGetVisibilityCompare).toHaveBeenLastCalledWith('acme', '2026-05', '2026-06', { scope: 'property', scopeKey: 'harbor', marketKey: 'market', provider: 'gemini', location: undefined })
  })

  it('warns when the class basket has fewer sweeps than the floor even if the project frame does not', async () => {
    const dto = compareData('non-brand')
    dto.from = { ...dto.from, runCount: 20, lowRunCount: false }
    dto.to = { ...dto.to, runCount: 20, lowRunCount: false }
    dto.classComparison = { from: { ...dto.from, runCount: 3, lowRunCount: true }, to: { ...dto.to, runCount: 20, lowRunCount: false }, basket: dto.basket, continuity: dto.continuity, modelChanges: [] }
    mockGetVisibilityCompare.mockResolvedValue(dto)
    const human = captureOutput(() => showVisibilityCompare('acme', { from: '2026-05', to: '2026-06' }))
    await human.run
    const lines = human.lines()
    expect(lines.find(line => line.startsWith('Sweeps:'))).toBe('Sweeps: 2026-05 20, 2026-06 20')
    expect(lines.find(line => line.startsWith('Class basket sweeps:'))).toBe(
      `Class basket sweeps: 2026-05 3, 2026-06 20; continuity: ${dto.continuity.status}  (below the 5-sweep floor — class intervals are wide, a "moved" verdict is unlikely to be reachable)`,
    )
  })
})

describe('monthly comparison row order', () => {
  // The API's order: share of voice, the two pooled rates, then the class rates.
  function allMetrics(classAvailability: 'available' | 'classification-unavailable'): VisibilityCompareDto {
    const dto = compareData('non-brand')
    const base = dto.metrics[0]!
    const classPeriod = { ...base.from, availability: classAvailability }
    type Metric = VisibilityCompareDto['metrics'][number]
    const row = (key: Metric['key'], label: string, queryClass: Metric['queryClass'], driftRobust = false): Metric => {
      const classRate = key.startsWith('mention-rate-') || key.startsWith('cited-rate-')
      return { ...base, key, label, queryClass, driftRobust, ...(classRate ? { from: classPeriod, to: classPeriod } : {}) }
    }
    dto.metrics = [
      row('mention-share-of-voice', 'Named share of voice', 'non-brand', true),
      { ...row('cited-share-of-voice', 'Cited share of voice', 'non-brand', true), from: { ...base.from, point: 0.2, ciLow: 0.0362, ciHigh: 0.6245, numerator: 1, denominator: 5 } },
      row('mention-rate', 'Named rate', 'all'),
      row('cited-rate', 'Cited rate', 'all'),
      row('mention-rate-branded', 'Mention rate', 'branded'),
      row('cited-rate-branded', 'Cited rate', 'branded'),
      row('mention-rate-non-brand', 'Mention rate', 'non-brand'),
      row('cited-rate-non-brand', 'Cited rate', 'non-brand'),
    ]
    return dto
  }
  const metricLabels = (lines: string[]) => lines.filter(line => line.startsWith('  ') && line.includes(' · ')).map(line => line.trim().split('  ')[0])

  it('leads with share of voice, then the class rates, and labels the two pooled rates last', async () => {
    const dto = allMetrics('available')
    mockGetVisibilityCompare.mockResolvedValue(dto)
    const human = captureOutput(() => showVisibilityCompare('acme', { from: '2026-05', to: '2026-06' }))
    await human.run
    expect(metricLabels(human.lines())).toEqual([
      'Named share of voice · non-brand queries *',
      'Cited share of voice · non-brand queries *',
      'Mention rate · non-brand queries',
      'Cited rate · non-brand queries',
      'Mention rate · branded queries',
      'Cited rate · branded queries',
      'Named rate · branded and non-brand pooled',
      'Cited rate · branded and non-brand pooled',
    ])
    // June's cell first, then May's: 1 of 5 reads 20.0% with its interval.
    expect(human.lines().find(line => line.includes('Cited share of voice'))).toMatch(/\*\s+50\.0% \[20\.0%, 80\.0%\]\s+20\.0% \[3\.6%, 62\.5%\]\s+within noise$/)
    expect(human.lines()).toContain('  Rows marked "branded and non-brand pooled" mix both query classes, kept for compatibility; quote the non-brand or branded row instead.')
    // JSON keeps the API's order.
    const machine = captureOutput(() => showVisibilityCompare('acme', { from: '2026-05', to: '2026-06', format: 'json' }))
    await machine.run
    expect(JSON.parse(machine.text())).toEqual(dto)
  })

  it('does not point at class rows the comparison could not fill', async () => {
    mockGetVisibilityCompare.mockResolvedValue(allMetrics('classification-unavailable'))
    const human = captureOutput(() => showVisibilityCompare('acme', { from: '2026-05', to: '2026-06' }))
    await human.run
    expect(human.lines()).toContain('  Rows marked "branded and non-brand pooled" mix both query classes; this comparison could not split them by class.')
    expect(human.text()).not.toContain('quote the non-brand or branded row instead')
  })
})

describe('monthly comparison selection', () => {
  it('prints the selection a scoped table covers', async () => {
    const dto = compareData('non-brand')
    dto.selection = { scope: 'property', scopeKey: 'harbor', marketKey: 'coastal', provider: 'gemini', location: 'Harbor' }
    mockGetVisibilityCompare.mockResolvedValue(dto)
    const human = captureOutput(() => showVisibilityCompare('acme', { from: '2026-05', to: '2026-06' }))
    await human.run
    expect(human.lines()[1]).toBe('Selection: property harbor · market coastal · engine gemini · location Harbor')
  })

  it('refuses an unknown scope as a usage error (exit 1) before calling the API', async () => {
    const { VISIBILITY_STATS_CLI_COMMANDS } = await import('../src/cli-commands/visibility-stats.js')
    const command = VISIBILITY_STATS_CLI_COMMANDS.find(spec => spec.path.join(' ') === 'visibility-compare')!
    mockGetVisibilityCompare.mockClear()
    await expect(command.run({ positionals: ['acme'], values: { from: '2026-05', to: '2026-06', scope: 'region' }, format: 'json', dryRun: false }))
      .rejects.toMatchObject({ code: 'CLI_USAGE_ERROR', exitCode: 1, message: '--scope must be one of: project, group, market, property' })
    expect(mockGetVisibilityCompare).not.toHaveBeenCalled()
  })
})
