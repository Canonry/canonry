import { expect, test } from 'vitest'

import {
  buildHighlightGroups,
  isCitedCompetitorDomain,
  summarizeSignalHistory,
  summarizeSignalsForItems,
} from '../src/components/project/EvidenceTable.js'
import type { ApiRunDetail, ApiTimelineEntry } from '../src/api.js'
import { buildEvidenceFromTimeline } from '../src/build-dashboard.js'
import { companiesNamed, competitorNamer } from '../src/lib/companies-named.js'
import type { CitationInsightVm, RunHistoryPoint } from '../src/view-models.js'

function point(overrides: Partial<RunHistoryPoint>): RunHistoryPoint {
  return {
    runId: overrides.runId ?? 'run',
    createdAt: overrides.createdAt ?? '2026-06-01T00:00:00Z',
    citationState: overrides.citationState ?? 'not-cited',
    answerMentioned: overrides.answerMentioned,
    visibilityState: overrides.visibilityState,
    ...overrides,
  }
}

function item(history: RunHistoryPoint[], overrides: Partial<CitationInsightVm> = {}): CitationInsightVm {
  return {
    id: crypto.randomUUID(),
    query: 'test query',
    provider: 'gemini',
    model: null,
    location: null,
    citationState: 'not-cited',
    answerMentioned: history.at(-1)?.answerMentioned,
    changeLabel: '',
    answerSnippet: '',
    citedDomains: [],
    evidenceUrls: [],
    citedCompetitorDomains: [],
    mentionedCompetitorDomains: [],
    competitorDomains: [],
    relatedTechnicalSignals: [],
    groundingSources: [],
    summary: '',
    runHistory: history,
    ...overrides,
  } as CitationInsightVm
}

test('one company named in several ways counts once, and two companies stay two', () => {
  const nameOf = competitorNamer([{ domain: 'shipwell.example', label: 'Shipwell' }])
  expect(companiesNamed({
    mentionedCompetitorDomains: ['www.shipwell.example', 'shipwell.example'],
    mentionedCompetitorTerms: ['Shipwell'],
    recommendedCompetitors: ['Shipwell Inc.', 'Shipwell', 'Harbor Point', 'Harbor-Point', ' HARBOR POINT ', 'Harbor Pointe', ''],
  }, nameOf)).toEqual(['Shipwell', 'Harbor Point', 'Harbor Pointe'])
  // An older answer kept no matched name, so the site's own label counts.
  expect(companiesNamed({ mentionedCompetitorDomains: ['shipwell.example'], recommendedCompetitors: ['Shipwell'] }, nameOf)).toEqual(['Shipwell'])
  // Without a tracked competitor in the answer, the same words are a company of their own.
  expect(companiesNamed({ recommendedCompetitors: ['Shipwell Inc.', 'shipwell'] }, nameOf)).toEqual(['Shipwell Inc.', 'shipwell'])
})

test('summarizeSignalHistory detects a new mention independently from citation state', () => {
  const history = [
    point({ runId: 'r1', createdAt: '2026-06-01T00:00:00Z', citationState: 'not-cited', answerMentioned: false }),
    point({ runId: 'r2', createdAt: '2026-06-02T00:00:00Z', citationState: 'not-cited', answerMentioned: true }),
  ]

  expect(summarizeSignalHistory(history, 'mentions')).toMatchObject({ label: 'New mention', tone: 'positive' })
  expect(summarizeSignalHistory(history.slice(0, 1), 'citations')).toEqual({ key: 'citations', label: 'No citation', tone: 'neutral' })
  expect(summarizeSignalHistory(history, 'citations')).toMatchObject({ label: 'No citation', tone: 'neutral', unchanged: true })
})

test('summarizeSignalHistory detects a new citation without treating it as a mention', () => {
  const history = [
    point({ runId: 'r1', createdAt: '2026-06-01T00:00:00Z', citationState: 'not-cited', answerMentioned: false }),
    point({ runId: 'r2', createdAt: '2026-06-02T00:00:00Z', citationState: 'cited', answerMentioned: false }),
  ]

  expect(summarizeSignalHistory(history, 'mentions')).toMatchObject({ label: 'No mention', tone: 'neutral' })
  expect(summarizeSignalHistory(history, 'citations')).toMatchObject({ label: 'New citation', tone: 'positive' })
})

test('summarizeSignalsForItems aggregates provider rows into latest-run chips', () => {
  const stableProvider = item([
    point({ runId: 'r1', createdAt: '2026-06-01T00:00:00Z', citationState: 'not-cited', answerMentioned: false }),
    point({ runId: 'r2', createdAt: '2026-06-02T00:00:00Z', citationState: 'not-cited', answerMentioned: false }),
  ])
  const gainingProvider = item([
    point({ runId: 'r1', createdAt: '2026-06-01T00:00:00Z', citationState: 'not-cited', answerMentioned: false }),
    point({ runId: 'r2', createdAt: '2026-06-02T00:00:00Z', citationState: 'cited', answerMentioned: true }),
  ])

  const cancelled = point({ runId: 'r3', createdAt: '2026-06-03T00:00:00Z', citationState: 'not-cited', answerMentioned: false })
  const completed = { ...gainingProvider, sourceRunId: 'r2', runHistory: [...gainingProvider.runHistory, cancelled] }
  expect(summarizeSignalsForItems([stableProvider, completed])).toEqual([
    { key: 'mentions', label: 'New mention', tone: 'positive' },
    { key: 'citations', label: 'New citation', tone: 'positive' },
  ])
  // Claude contributed both signals before Gemini took over. Only the
  // Gemini filter gained them. A newer cancelled check must stay out.
  const earlier = item([
    point({ runId: 'r1', citationState: 'cited', answerMentioned: true }),
    cancelled,
  ], { provider: 'claude', sourceSnapshotId: null, sourceRunId: null })
  expect(summarizeSignalsForItems([earlier, completed])).toEqual([
    { key: 'mentions', label: 'Still mentioned', tone: 'neutral', unchanged: true },
    { key: 'citations', label: 'Still cited', tone: 'neutral', unchanged: true },
  ])
  expect(summarizeSignalsForItems([completed]).map(signal => signal.label)).toEqual(['New mention', 'New citation'])
  expect(summarizeSignalsForItems([earlier])).toEqual([])
  expect(summarizeSignalsForItems([{ ...completed, runHistory: [cancelled] }])).toEqual([])
})

test('a previous-only engine contributes its signals only in the locations where they were observed', () => {
  const run = (id: string, location: string, createdAt: string) => ({
    id, location, createdAt, projectId: 'p1', kind: 'answer-visibility', status: 'completed', trigger: 'manual', startedAt: createdAt, finishedAt: createdAt, error: null,
  })
  const runs = [
    run('east1', 'East', '2026-06-01T00:00:00Z'), run('west1', 'West', '2026-06-01T00:00:00Z'),
    run('east2', 'East', '2026-06-02T00:00:00Z'), run('west2', 'West', '2026-06-02T00:00:00Z'),
  ]
  const answer = (runId: string, present: boolean) => {
    const { location, createdAt } = runs.find(item => item.id === runId)!
    return { runId, location, createdAt, citationState: present ? 'cited' : 'not-cited', transition: 'new', answerMentioned: present }
  }
  // Claude answered the first check only, and named the brand in the East.
  const history = [{
    query: 'test query',
    runs: [],
    providerRuns: {
      claude: [answer('east1', true), answer('west1', false)],
      gemini: [answer('east1', false), answer('west1', false), answer('east2', true), answer('west2', true)],
    },
    modelRuns: {},
  }] as unknown as ApiTimelineEntry[]
  const labels = (place: string) => {
    const own = runs.filter(item => item.location === place)
    const latest = { ...own[1]!, snapshots: [{ ...answer(own[1]!.id, true), id: `${place}-gemini`, query: 'test query', provider: 'gemini' }] } as unknown as ApiRunDetail
    return summarizeSignalsForItems(buildEvidenceFromTimeline('p1', history, [latest], [], null, 'history', { runs: own, place })).map(signal => signal.label)
  }
  expect(labels('East')).toEqual(['Still mentioned', 'Still cited'])
  expect(labels('West')).toEqual(['New mention', 'New citation'])
})

test('answer highlighting consumes mentioned competitors only', () => {
  const citationOnly = item([], {
    citedCompetitorDomains: ['rival.example'],
    mentionedCompetitorDomains: [],
    competitorDomains: ['rival.example'],
  })
  const mentionOnly = item([], {
    citedCompetitorDomains: [],
    mentionedCompetitorDomains: ['rival.example'],
    competitorDomains: ['rival.example'],
  })

  expect(buildHighlightGroups(citationOnly)).toEqual([])
  expect(buildHighlightGroups(mentionOnly)).toEqual([
    { terms: ['rival'], className: 'answer-highlight-competitor' },
  ])
})

test('answer highlighting uses the server-matched competitor terms, curated aliases included', () => {
  const aliased = item([], {
    citedCompetitorDomains: [],
    mentionedCompetitorDomains: ['spoketuneworks.example', 'qvx.example'],
    mentionedCompetitorTerms: ['TuneSpoke', 'QVX'],
    recommendedCompetitors: ['Gearloft'],
    competitorDomains: ['spoketuneworks.example', 'qvx.example'],
  })
  // No domain label is re-derived: the server said which names matched.
  expect(buildHighlightGroups(aliased)).toEqual([
    { terms: ['TuneSpoke', 'QVX', 'Gearloft'], className: 'answer-highlight-competitor' },
  ])
  // An empty server list is respected: nothing is re-derived from the domain.
  expect(buildHighlightGroups(item([], {
    mentionedCompetitorDomains: ['rival.example'],
    mentionedCompetitorTerms: [],
    competitorDomains: ['rival.example'],
  }))).toEqual([])
})

test('source competitor tagging consumes cited competitors only', () => {
  const citationOnly = item([], {
    citedCompetitorDomains: ['www.rival.example'],
    mentionedCompetitorDomains: [],
  })
  const mentionOnly = item([], {
    citedCompetitorDomains: [],
    mentionedCompetitorDomains: ['rival.example'],
  })

  expect(isCitedCompetitorDomain(citationOnly, 'rival.example')).toBe(true)
  expect(isCitedCompetitorDomain(mentionOnly, 'rival.example')).toBe(false)
})

test('a latest run without sources reads citation not measured, never a lost or missing citation', () => {
  const history = [
    point({ runId: 'r1', createdAt: '2026-06-01T00:00:00Z', citationState: 'cited', answerMentioned: true }),
    point({ runId: 'r2', createdAt: '2026-06-02T00:00:00Z', citationState: 'not-measured', answerMentioned: true }),
  ]

  expect(summarizeSignalHistory(history, 'citations')).toEqual({ key: 'citations', label: 'Citation not measured', tone: 'neutral' })
  // The mention is measured on the same answers and moves on its own.
  expect(summarizeSignalHistory(history, 'mentions')).toMatchObject({ label: 'Still mentioned' })
})

test.each([
  { name: 'a citation on both sides of a run without sources is still cited', states: ['cited', 'not-measured', 'cited'], label: 'Still cited', tone: 'neutral', unchanged: true },
  { name: 'a miss before a run without sources makes a later citation new', states: ['not-cited', 'not-measured', 'cited'], label: 'New citation', tone: 'positive' },
  { name: 'a citation after runs without sources is the first one checked', states: ['not-measured', 'cited'], label: 'First citation', tone: 'positive' },
  { name: 'a miss after a citation is lost across a run without sources', states: ['cited', 'not-measured', 'not-cited'], label: 'Lost citation', tone: 'negative' },
] as const)('$name', ({ name: _name, states, ...expected }) => {
  const history = states.map((citationState, index) => point({ runId: `r${index}`, createdAt: `2026-06-0${index + 1}T00:00:00Z`, citationState }))
  expect(summarizeSignalHistory(history, 'citations')).toEqual({ key: 'citations', ...expected })
})

test('an engine without sources does not decide the query citation signal', () => {
  const local = item([
    point({ runId: 'r1', createdAt: '2026-06-01T00:00:00Z', citationState: 'not-measured', answerMentioned: true }),
    point({ runId: 'r2', createdAt: '2026-06-02T00:00:00Z', citationState: 'not-measured', answerMentioned: true }),
  ], { provider: 'local', citationState: 'not-measured' })
  const gemini = item([
    point({ runId: 'r1', createdAt: '2026-06-01T00:00:00Z', citationState: 'not-cited', answerMentioned: false }),
    point({ runId: 'r2', createdAt: '2026-06-02T00:00:00Z', citationState: 'cited', answerMentioned: false }),
  ])

  expect(summarizeSignalsForItems([local, gemini])).toEqual([
    { key: 'mentions', label: 'Still mentioned', tone: 'neutral', unchanged: true },
    { key: 'citations', label: 'New citation', tone: 'positive' },
  ])
  expect(summarizeSignalsForItems([local])).toEqual([
    { key: 'mentions', label: 'Still mentioned', tone: 'neutral', unchanged: true },
    { key: 'citations', label: 'Citation not measured', tone: 'neutral' },
  ])
})
