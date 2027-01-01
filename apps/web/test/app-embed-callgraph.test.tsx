import { afterEach, beforeAll, expect, onTestFinished, test } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { CitationStates, RunKinds, RunStatuses, RunTriggers, visibilityReportResponseSchema } from '@canonry/canonry-contracts'

import { createAppRouter } from '../src/router/router.js'
import { preloadShellDetails } from '../src/App.js'
import { ainycComparison, ainycMentionShare, ainycMovement } from './ainyc-visibility-fixture.js'

beforeAll(async () => {
  await preloadShellDetails()
})

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
})

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function canonicalPath(input: RequestInfo | URL): string {
  const raw = input instanceof Request ? input.url : String(input)
  const parsed = new URL(raw, window.location.origin)
  parsed.searchParams.delete('token')
  const search = parsed.searchParams.toString()
  return `${parsed.pathname}${search ? `?${search}` : ''}`
}

const project = {
  id: 'project_citypoint',
  name: 'citypoint',
  displayName: 'Citypoint Dental NYC',
  canonicalDomain: 'citypoint.example',
  ownedDomains: [],
  aliases: [],
  country: 'US',
  language: 'en',
  tags: [],
  labels: {},
  providers: [],
  locations: [],
  defaultLocation: null,
  autoExtractBacklinks: false,
  configSource: 'cli',
  configRevision: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const emptyMetrics = {
  window: 'all',
  buckets: [],
  overall: { citationRate: 0, cited: 0, total: 0, citationNotMeasured: 0, mentionRate: 0, mentionedCount: 0 },
  byProvider: {},
  trend: 'stable',
  mentionTrend: 'stable',
  queryChanges: [],
}

const completedRun = { id: 'run-citypoint-baseline', projectId: project.id, kind: RunKinds['answer-visibility'], status: RunStatuses.completed, trigger: RunTriggers.manual, createdAt: '2026-11-06T12:00:00.000Z', startedAt: '2026-11-06T12:00:00.000Z', finishedAt: '2026-11-06T12:01:00.000Z' }
const completedAnswer = { id: 'snapshot-citypoint', runId: completedRun.id, queryId: 'query-dentist', query: 'dentist near me', provider: 'gemini', model: 'gemini-test', citationState: CitationStates.cited, answerMentioned: true, answerText: 'Citypoint Dental NYC is one option.', citedDomains: ['citypoint.example'], citedUrls: ['https://citypoint.example'], createdAt: completedRun.finishedAt }

const baselineReport = visibilityReportResponseSchema.parse({
  selection: {
    mode: 'simple', queryClass: 'all', scope: { id: 'project', label: 'Whole site', kind: 'project', targetCount: 1 },
    provider: null, model: null, location: { kind: 'all' }, time: { from: null, to: null }, revision: null,
    run: { id: completedRun.id, explicit: false }, provenance: { kind: 'frozen-simple', definitionRevision: null },
    measurement: { state: 'measured', activeRevision: null, measuredRevision: null, awaitingSweep: false, pendingAssignmentCount: 0, completedAt: completedRun.finishedAt },
    availability: { state: 'available' },
  },
  scopeOptions: [{ id: 'project', label: 'Whole site', kind: 'project', targetCount: 1 }],
  filterOptions: { providers: ['gemini'], models: [{ provider: 'gemini', model: 'gemini-test' }], locations: [{ kind: 'none' }] },
  populations: (['branded', 'non-brand', 'unknown'] as const).map(queryClass => {
    const measured = queryClass === 'non-brand'
    const count = measured ? 1 : 0
    const rate = measured ? { numerator: 1, denominator: 1, rate: 1 } : { numerator: null, denominator: null, rate: null, reason: 'no-population' }
    return {
      queryClass,
      summary: { queryCount: count, answerCount: count, mentionCoverage: rate, citationCoverage: rate, propertyReach: rate, outcomes: { bothSignals: count, mentionedOnly: 0, citedOnly: 0, neither: 0, notMeasured: 0, total: count } },
      trend: [], queries: { items: [], total: 0, nextCursor: null }, evidence: { items: [], total: 0, nextCursor: null },
      competitorAvailability: { state: 'available' }, competitors: [], observedCompetitors: [],
      breakdown: { properties: [], groups: [], providers: measured ? [{ provider: 'gemini', queryCount: 1, answerCount: 1, mentionCoverage: rate, citationCoverage: rate }] : [] },
    }
  }),
})

const emptyCompetitorLandscape = {
  window: '30d',
  scope: { kind: 'project' },
  project: {
    domain: 'citypoint.example',
    label: 'Citypoint Dental NYC',
    surfaceClass: 'own',
    pinned: false,
    mentionCount: 0,
    shareOfVoice: null,
    citationCount: 0,
    answeredResults: 0,
    firstSeenAt: null,
    lastSeenAt: null,
    sampleUrls: [],
  },
  pinned: [],
  observed: [],
  otherSources: [],
  evidence: {
    answeredResults: 0,
    sourceResults: 0,
    missingAnswerTextResults: 0,
    mentionCredits: 0,
    incompleteSourceResults: 0,
    excludedProbeResults: 0,
    excludedNonCompletedResults: 0,
  },
  marketState: null,
  filters: {
    scope: 'project',
    groupKey: null,
    provider: null,
    queryClass: 'all',
    location: null,
    runId: null,
  },
  truncated: false,
}

const score = (label: string) => ({ label, value: 'No data', delta: '', tone: 'neutral', description: '', tooltip: '', trend: [] })

/** GET /overview after a completed sweep, enough for the Simple cards to read their own data. */
const baselineOverview = {
  project,
  latestRun: { totalRuns: 1, run: completedRun },
  health: null,
  topInsights: [],
  queryCounts: { totalQueries: 1, citedQueries: 1, notCitedQueries: 0, citedRate: 1, mentionedQueries: 1, notMentionedQueries: 0, mentionRate: 1 },
  providers: [],
  transitions: { since: null, gained: 0, lost: 0, emerging: 0 },
  scores: {
    mention: score('Mention Coverage'),
    visibility: score('Answer Visibility'),
    mentionShare: ainycMentionShare(),
    gapQueries: score('Gap Queries'),
    mentionGaps: score('Mention Gaps'),
    indexCoverage: score('Index Coverage'),
    competitorPressure: score('Competitor Pressure'),
    runStatus: score('Run Status'),
  },
  movementSummary: ainycMovement(),
  citationMovement: ainycMovement(),
  mentionMovement: ainycMovement(),
  movementComparison: ainycComparison(),
  competitors: [],
  attentionItems: [],
  runHistory: [],
  contextLabel: 'US / EN',
}

async function renderEmbedOverview(overview: typeof baselineOverview | null, projectTabs = ['overview'], selected = false) {
  const answer = selected ? { ...completedAnswer, query: 'Does Citypoint Dental NYC offer implants?', answerText: 'Citypoint Dental NYC offers implant consultations. To check availability, ask the practice for the next appointment and whether the clinician who places the implant also fits the crown. Bring your dental records if you have recent X-rays. The visit may include a discussion of treatment time, insurance coverage and the total cost. Ask for a written estimate after the consultation.' } : completedAnswer
  const runs = selected ? [{ ...completedRun, status: RunStatuses.partial, queries: [answer.query] }] : overview ? [completedRun] : []
  const landscape = !overview ? emptyCompetitorLandscape : {
    ...emptyCompetitorLandscape, runIds: [completedRun.id, 'run-citypoint-prior'], runCount: 2,
    project: { ...emptyCompetitorLandscape.project, mentionCount: 1, citationCount: 1, answeredResults: 3 },
    // A tracked site should not displace a more frequently named company.
    basis: 'tracked',
    pinned: [{
      ...emptyCompetitorLandscape.project, domain: 'smileworks.example', label: 'Smileworks',
      surfaceClass: 'direct-competitor', pinned: true, shareOfVoice: null, mentionCount: 1, citationCount: 1, answeredResults: 3,
    }],
    evidence: { ...emptyCompetitorLandscape.evidence, answeredResults: 3, sourceResults: 2 },
  }
  window.__CANONRY_CONFIG__ = {
    embed: {
      enabled: true,
      projectTabs,
      renderToken: 'render-token-callgraph',
    },
  }

  const observed = new Set<string>()
  const observedMethods: Array<{ path: string; method: string }> = []
  const disallowed: string[] = []
  let suggestionRead = 0
  const restoreFetch = (() => {
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = canonicalPath(input)
      observed.add(path)
      observedMethods.push({
        path,
        method: input instanceof Request ? input.method : init?.method ?? 'GET',
      })

      if (path === '/health') return jsonResponse({ version: 'test', databaseUrlConfigured: true })
      if (path === '/api/v1/projects') return jsonResponse([project])
      if (path === '/api/v1/runs?kind=answer-visibility') return jsonResponse(runs)
      if (path === '/api/v1/projects/citypoint') return jsonResponse(project)
      if (path === '/api/v1/projects/citypoint/runs?kind=answer-visibility') return jsonResponse(runs)
      if (path === `/api/v1/runs/${completedRun.id}` && runs.length) return jsonResponse({ ...runs[0], snapshots: [answer] })
      if (path === '/api/v1/projects/citypoint/queries') return jsonResponse(selected ? [
        { id: answer.queryId, query: answer.query, createdAt: completedRun.createdAt },
        { id: 'pending', query: 'dental implants near me', createdAt: completedRun.finishedAt },
      ] : [])
      if (path === '/api/v1/projects/citypoint/competitors') return jsonResponse([])
      if (path === '/api/v1/projects/citypoint/timeline?limit=20') {
        const points = [{ runId: completedRun.id, createdAt: completedRun.createdAt, citationState: answer.citationState, transition: 'new', answerMentioned: true }]
        return jsonResponse(selected ? [{ query: answer.query, runs: points, providerRuns: { gemini: points } }] : [])
      }
      if (path === '/api/v1/projects/citypoint/google/gsc/coverage') return jsonResponse(null)
      if (path === '/api/v1/projects/citypoint/bing/coverage') return jsonResponse(null)
      if (path === '/api/v1/projects/citypoint/insights') return jsonResponse([])
      if (path === '/api/v1/projects/citypoint/notes?clientVisible=true') return jsonResponse({ notes: [] })
      if (path === '/api/v1/projects/citypoint/overview') return jsonResponse(overview)
      if (path === '/api/v1/projects/citypoint/analytics/metrics' || (overview && path === '/api/v1/projects/citypoint/analytics/metrics?queryClass=non-brand')) return jsonResponse(emptyMetrics)
      if (path === '/api/v1/projects/citypoint/analytics/competitors?window=30d&queryClass=all') return jsonResponse(landscape)
      if (path === '/api/v1/projects/citypoint/competitor-suggestions?window=30d&queryClass=all&minAnswers=1&limit=10' && runs.length) {
        suggestionRead++
        const runIds = [suggestionRead === 1 ? 'run-citypoint-earlier' : completedRun.id, 'run-citypoint-prior']
        return jsonResponse({
          ...landscape, project: project.name, runIds,
          evidence: suggestionRead === 2 ? { ...landscape.evidence, answeredResults: 4 } : landscape.evidence,
          filters: { ...landscape.filters, minAnswers: 1, limit: 10 },
          mentionTotals: { projectMentions: 1, totalMentions: 13, competitorCount: 11 },
          mostMentioned: [
            { name: 'Park Slope Dental', answerCount: 2, domain: null, citingAnswers: null },
            { name: 'Smileworks', answerCount: 1, domain: 'smileworks.example', citingAnswers: 1 },
            ...['Bay Dental', 'Brooklyn Smiles', 'Central Dental', 'Cobble Hill Dental', 'Flatbush Dental', 'Grand Dental', 'Hudson Dental', 'Kings Dental']
              .map(name => ({ name, answerCount: 1, domain: null, citingAnswers: null })),
          ],
          candidates: [
            { domain: 'smileworks.example', names: [{ name: 'Smileworks', pairedAnswers: 1 }], namingAnswers: 1, citingAnswers: 1, pairedAnswers: 1, status: 'suggested' },
            { domain: 'healthline.com', names: [{ name: 'Healthline', pairedAnswers: 1 }], namingAnswers: 1, citingAnswers: 1, pairedAnswers: 1, status: 'excluded', reason: 'non-competitor-surface' },
          ],
        })
      }
      const url = new URL(path, window.location.origin)
      if (url.pathname === '/api/v1/projects/citypoint/visibility-report') {
        if (overview) {
          // The same engine answered two questions. Only the first named and
          // cited the business. Showing either population alone would give 0% or 100%.
          const missed = { numerator: 0, denominator: 1, rate: 0 }
          const combined = { numerator: 1, denominator: 2, rate: 0.5 }
          return jsonResponse(visibilityReportResponseSchema.parse({
            ...baselineReport,
            allQueryProviders: [{ provider: 'gemini', queryCount: 2, answerCount: 2, mentionCoverage: combined, citationCoverage: combined }],
            populations: baselineReport.populations.map(population => population.queryClass !== 'branded' ? population : {
              ...population,
              summary: { ...population.summary, queryCount: 1, answerCount: 1, mentionCoverage: missed, citationCoverage: missed,
                outcomes: { ...population.summary.outcomes, neither: 1, total: 1 } },
              breakdown: { ...population.breakdown, providers: [{ provider: 'gemini', queryCount: 1, answerCount: 1, mentionCoverage: missed, citationCoverage: missed }] },
            }),
          }))
        }
        if (selected && url.searchParams.get('runId') === completedRun.id) {
          const [empty, answered, unknown] = baselineReport.populations
          const missing = { rate: null, numerator: null, denominator: null, reason: 'evidence-incomplete' }
          const pending = { provider: 'openai', queryCount: 1, answerCount: 0, mentionCoverage: missing, citationCoverage: missing }
          return jsonResponse(visibilityReportResponseSchema.parse({
            ...baselineReport,
            selection: {
              ...baselineReport.selection, run: { id: completedRun.id, explicit: true },
              measurement: { ...baselineReport.selection.measurement, state: 'partial' },
            },
            filterOptions: { ...baselineReport.filterOptions, providers: ['gemini', 'openai'] },
            allQueryProviders: [...answered!.breakdown.providers!, pending],
            populations: [
              { ...answered, queryClass: 'branded' },
              {
                ...empty, queryClass: 'non-brand',
                summary: { ...empty!.summary, queryCount: 1, mentionCoverage: missing, citationCoverage: missing },
                breakdown: { ...empty!.breakdown, providers: [pending] },
              },
              unknown,
            ],
          }))
        }
      }

      if (path.startsWith('/api/v1/')) {
        disallowed.push(path)
        return jsonResponse({ error: 'outside embed overview allowlist' }, 403)
      }
      return jsonResponse({}, 404)
    }) as typeof fetch
    return () => {
      globalThis.fetch = realFetch
    }
  })()
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = createAppRouter(queryClient, { initialEntries: [overview ? '/projects/citypoint?queryClass=branded&measurementMarketKey=legacy&measurementLocation=Denver' : '/projects/citypoint'] })
  await router.load()

  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return { observed, observedMethods, disallowed, queryClient }
}

test('embed project overview only issues reads covered by the overview server allowlist', async () => {
  const { observed, observedMethods, disallowed } = await renderEmbedOverview(null)

  await waitFor(() => {
    expect(observed.has('/api/v1/projects/citypoint/overview')).toBe(true)
    expect(observed.has('/api/v1/projects/citypoint/analytics/metrics')).toBe(true)
  })
  expect(screen.queryByRole('heading', { name: 'By engine' })).toBeNull()
  expect([...observed].some(path => path.includes('/visibility-report') || path.includes('/citations/visibility'))).toBe(false)
  await waitFor(() => expect(observed.has('/api/v1/projects/citypoint/analytics/competitors?window=30d&queryClass=all')).toBe(true))
  const history = await screen.findByRole('region', { name: 'Mention share' })
  expect(history.closest('details')).toBeNull()

  expect(disallowed).toEqual([])
  expect(observedMethods.filter(request => request.path.includes('/analytics/competitors'))).toEqual([
    { path: '/api/v1/projects/citypoint/analytics/competitors?window=30d&queryClass=all', method: 'GET' },
  ])
  expect(Array.from(observed).some(path => path.startsWith('/api/v1/settings'))).toBe(false)
})

test('the AI Visibility page reads competitor history once when the overview names competitors', async () => {
  const rival = { id: 'competitor_rival', domain: 'rival.example', aliases: [], autoAliasNames: [], citationCount: 1, totalQueries: 1, pressureLabel: 'Low' as const, citedQueries: ['dentist near me'] }
  const { observed, observedMethods, disallowed } = await renderEmbedOverview({ ...baselineOverview, competitors: [rival] })

  await screen.findByRole('region', { name: 'Mention share' })
  await waitFor(() => expect(observed.has('/api/v1/projects/citypoint/overview')).toBe(true))
  // The page learns the competitor list from the overview. Learning it is not
  // a change on the server, so the history read already made stands.
  await screen.findByRole('table', { name: 'By engine' })
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(disallowed).toEqual([])
  expect(observedMethods.filter(request => request.path.includes('/analytics/competitors'))).toEqual([
    { path: '/api/v1/projects/citypoint/analytics/competitors?window=30d&queryClass=all', method: 'GET' },
  ])
})

test('a completed embed shows the read-only comparison and reads engine counts from the canonical report', async () => {
  const { observed, observedMethods, disallowed, queryClient } = await renderEmbedOverview(baselineOverview)

  // Until the run IDs agree, even matching counts cannot prove currency.
  const history = await screen.findByRole('region', { name: 'Mention share' })
  const retry = await within(history).findByRole('button', { name: 'Retry' })
  expect(within(history).queryByRole('rowheader', { name: /Park Slope Dental/ })).toBeNull()
  fireEvent.click(retry)
  // A partial capture can gain an answer while the run IDs stay the same.
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  const retryCounts = await within(history).findByRole('button', { name: 'Retry' })
  expect(within(history).queryByRole('rowheader', { name: /Park Slope Dental/ })).toBeNull()
  fireEvent.click(retryCounts)
  // A site match is optional. Keep the server's order, independent answer
  // and source denominators, and an unknown citation count for the leader.
  const ranking = await within(history).findByRole('table', { name: 'Most mentioned competitors' })
  const [leader, client, runnerUp] = within(ranking).getAllByRole('row').slice(1)
  expect(within(leader!).getByRole('rowheader', { name: 'Park Slope Dental' })).toBeTruthy()
  expect(within(leader!).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['2', '15.4%'])
  expect(within(client!).getByRole('rowheader', { name: /Citypoint Dental NYC/ })).toBeTruthy()
  expect(within(client!).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['1', '7.7%'])
  expect(within(runnerUp!).getByRole('rowheader', { name: 'Smileworks' })).toBeTruthy()
  expect(within(ranking).queryByText('Healthline')).toBeNull()
  fireEvent.click(within(history).getByText('Details'))
  expect(within(history).getByText(/Smileworks \(smileworks.example\).*1 of 2/)).toBeTruthy()
  expect(within(history).getAllByText(/Park Slope Dental/)).toHaveLength(1)
  const comparison = within(history).getByRole('table', { name: 'Competitors over time' })
  expect(within(comparison).getAllByText('of 2')).toHaveLength(2)
  expect(screen.queryByText('Mention gaps')).toBeNull()
  const engines = await screen.findByRole('table', { name: 'By engine' })
  expect(within(engines).getByText('Gemini')).toBeTruthy()
  expect(within(engines).getAllByText('1 of 2 answers')).toHaveLength(2)
  // An embed reports every query together: no single-class trend read.
  expect([...observed].some(path => path.includes('/analytics/metrics?queryClass='))).toBe(false)
  const reports = observedMethods.filter(request => request.path.includes('/visibility-report'))
  expect(reports).toHaveLength(1)
  expect(reports[0]!.method).toBe('GET')
  const selection = new URL(reports[0]!.path, window.location.origin).searchParams
  expect(selection.get('queryClass')).toBe('all')
  expect(selection.get('limit')).toBe('1')
  expect(disallowed).toEqual([])
  expect(Array.from(observed).some(path => path.includes('/analytics/gaps'))).toBe(false)
  expect(Array.from(observed).some(path => path.includes('/citations/visibility'))).toBe(false)
  // No topic UI in an embed, so no topic read either.
  expect(screen.queryByRole('heading', { name: 'By topic' })).toBeNull()
  expect(Array.from(observed).some(path => path.includes('/visibility-stats') || path.includes('/topics'))).toBe(false)
  expect(observedMethods.every(request => request.method === 'GET')).toBe(true)
})

test('setup answers use only the selected run when there is no whole-project baseline', async () => {
  const { observed, disallowed } = await renderEmbedOverview(null, ['overview'], true)
  // The pending non-brand query must not hide the only measured class.
  // A second configured provider returned no answer during this partial run.
  await screen.findByText('dental implants near me')
  // This saved query was added as the only check finished, so opening it says
  // it has not been checked yet, not that a check left it without an answer.
  fireEvent.click(screen.getByRole('button', { name: 'dental implants near me' }))
  expect(screen.getByText('Not checked yet. Answers will appear after the next check.')).toBeTruthy()
  expect(screen.queryByText('No answer in the latest check.')).toBeNull()
  const engines = await screen.findByRole('table', { name: 'By engine' })
  expect(within(engines).getAllByText('1 of 1 answers')).toHaveLength(2)
  expect(within(engines).queryByText(/OpenAI|ChatGPT/)).toBeNull()
  expect(screen.queryByText('0 measured queries')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Does Citypoint Dental NYC offer implants?' }))
  fireEvent.click(screen.getByRole('button', { name: 'View full answer' }))
  expect(screen.getByText(/written estimate after the consultation/)).toBeTruthy()
  const reports = [...observed].filter(path => path.includes('/visibility-report'))
  expect(reports).toHaveLength(1)
  expect(new URL(reports[0]!, window.location.origin).searchParams.get('runId')).toBe(completedRun.id)
  expect(disallowed).toEqual([])
})

test.each([[['report']], [['report', 'overview']], [['report', 'agent-readiness']], [['report', 'technical-aeo']]])(
  'a retired Report embed does not issue project analytics reads: %j',
  async (projectTabs) => {
    const { observed } = await renderEmbedOverview(null, projectTabs)
    expect(await screen.findByText(/This embed uses the retired Report tab/)).toBeTruthy()
    expect([...observed].filter(path => path.startsWith('/api/v1/projects/citypoint'))).toEqual([])
    expect(screen.queryByRole('navigation', { name: 'Project views' })).toBeNull()
  },
)
