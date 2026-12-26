import { expect, onTestFinished, test, vi } from 'vitest'
import { act, fireEvent, render, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import type { MeasurementPlanResponse, ProjectDto, ProjectOverviewDto } from '@canonry/canonry-contracts'
import { projectDtoSchema, projectOverviewDtoSchema, runPreviewDtoSchema } from '@canonry/canonry-contracts'

import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { heyClient } from '../src/api.js'
import { createQueryClient } from '../src/queries/query-client.js'
import { MANAGED_SWEEPS_COPY } from '../src/components/project/ManagedSweepStatus.js'
import { VISIBILITY_SCOPE_RECOVERY_COPY } from '../src/components/project/VisibilityTrendSection.js'
import { AINYC_LATEST_RUN, ainycComparison, ainycEvidence, ainycMentionShare, ainycMetrics } from './ainyc-visibility-fixture.js'
import { waitForState } from './wait-for-state.js'
import {
  getApiV1CdpStatusQueryKey,
  getApiV1ProjectsByNameMeasurementPlanQueryKey,
  getApiV1ProjectsByNameMeasurementSetupQueryKey,
  getApiV1ProjectsByNameQueryKey,
  getApiV1ProjectsByNameRunsQueryKey,
} from '@canonry/canonry-api-client/react-query'

import {
  expectTrendChartFirst, renderAt, visibilityReportResponse, measurementPlanResponse, measurementPlanV2Response,
  measurementOverviewResponse, measurementSetupResponse, simpleMeasurementSetupResponse, activeMeasurementSetupResponse,
  competitorLandscapeResponse, jsonResponse, schedule, forceNoisyFreshVisibility, contextRow, renderScopeRoute, renderedPage,
  sweepControls, openProjectMenu, loadProjectPages,
} from './project-pages-fixture.js'

loadProjectPages()

const simpleRunPreview = runPreviewDtoSchema.parse({
  previewToken: 'a'.repeat(64),
  mode: 'simple', revision: null, queryCount: 1, assignmentCount: 1,
  queryClasses: [{ queryClass: 'non-brand', queryCount: 1, assignmentCount: 1 }],
  requestCount: 1, expectedRequestCount: 1,
  engines: [{ provider: 'claude', models: ['test-model'], requestCount: 1, expectedRequestCount: 1, available: true }],
  locations: [{ location: null, requestCount: 1 }],
  admission: { refused: false, retryAfter: null, providers: {} }, activeRunId: null, canStart: true, blockedReason: null,
})

/** Puts ainyc's two Sep 29 checks behind the Simple overview's cards. */
function withAinycSweeps(dashboard: ReturnType<typeof createDashboardFixture>['dashboard']) {
  const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  const completed = project.recentRuns.find(run => run.status === 'completed')!
  project.visibilityEvidence = ainycEvidence()
  project.movementComparison = ainycComparison()
  project.queryCounts = { cited: 7, total: 14, citationNotMeasured: 0 }
  project.recentRuns = [{ ...completed, id: AINYC_LATEST_RUN.id, trigger: 'manual', createdAt: AINYC_LATEST_RUN.createdAt, startedAt: 'Sep 29, 5:59 AM' }]
  project.visibilitySweeps = [...project.recentRuns]
  // GET /overview's all-queries scores for the same sweep: 7 of 14 named, 7 of
  // 14 cited, and 1 of 14 queries each named and cited instead of you.
  project.mentionSummary = { ...project.mentionSummary, value: '50.0%', delta: '7 of 14 queries mentioned', progress: 50 }
  project.visibilitySummary = { ...project.visibilitySummary, value: '50.0%', delta: '7 of 14 queries cited', progress: 50 }
  project.mentionGaps = { ...project.mentionGaps, value: '1', delta: '1 of 14 queries', progress: 100 / 14 }
  project.gapQueries = { ...project.gapQueries, value: '1', delta: '1 of 14 queries', progress: 100 / 14 }
  return project
}

test.each([false, true])('ainyc\'s Simple overview opens on the trend chart, with no Visibility card above it (embed: %s)', async embed => {
  const html = await renderAt('/projects/project_citypoint', embed ? { enabled: true } : undefined, undefined, { configureFixture: withAinycSweeps })
  expectTrendChartFirst(html, embed)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const order = embed ? ['AI answers over time', 'Query evidence', 'Mention share']
    : ['AI Visibility', 'Queries']
  const cards = new Set(['AI answers over time', 'AI Visibility', 'Query evidence', 'Queries', 'Competitors', 'Mention share', 'Competitor gaps'])
  expect([...doc.querySelectorAll('h2, h3')].map(heading => heading.textContent).filter(text => text && cards.has(text))).toEqual(order)
  expect(html).not.toMatch(/Coverage signals|No check yet|first AI Visibility check|Compared with the|Visibility by query type/)
})

test('What changed names ainyc\'s added queries as written and dates the sweep before the change', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-05T12:00:00.000Z'))
  vi.stubEnv('TZ', 'UTC')
  onTestFinished(() => { vi.useRealTimers(); vi.unstubAllEnvs() })
  const html = await renderAt('/projects/project_citypoint', { enabled: true, projectTabs: ['overview'] }, undefined, {
    configureFixture(dashboard) {
      const project = withAinycSweeps(dashboard)
      project.mentionShareSummary = ainycMentionShare()
      project.competitors = [{ id: 'competitor_pbj', domain: 'pbjmarketing.com', citationCount: 5, totalQueries: 14, pressureLabel: '', citedQueries: [], movement: '', notes: '' }]
    },
    analyticsMetrics: ainycMetrics('all'),
  })
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const changes = doc.querySelector('details.av-wc')!

  expect(changes.querySelector('.av-wc-summary')?.textContent).toBe('Sep 29 · 3 queries added · 4 new models')
  // Stored basket keys are lowercase; the page hands the section the tracked and added query text.
  expect([...changes.querySelectorAll('.av-details-list li')].map(item => item.textContent)).toEqual([
    'Added Sep 29: Canonry, Canonry AEO agency, Canonry reviews',
    'Claude last answered with claude-sonnet-5 on Sep 29',
    'Gemini last answered with gemini-3.5-flash on Sep 29',
    'OpenAI last answered with chat-latest on Sep 29',
    'Perplexity last answered with GPT-6 Luna on Sep 29',
  ])
  expect(html).not.toContain('Query set changed')
})

test('the query list reads ainyc\'s latest sweep, ten rows at first', async () => {
  const html = await renderAt('/projects/project_citypoint?queryClass=all', undefined, undefined, {
    configureFixture(dashboard) {
      const project = withAinycSweeps(dashboard)
      project.mentionShareSummary = ainycMentionShare()
      project.competitors = [{ id: 'competitor_pbj', domain: 'pbjmarketing.com', citationCount: 5, totalQueries: 14, pressureLabel: '', citedQueries: [], movement: '', notes: '' }]
    },
  })
  const doc = new DOMParser().parseFromString(html, 'text/html')
  // The v8 query list shows 10 worst-first queries initially (`Show all 14 queries` reveals the 3 · New queries),
  // and `Gained 1` reflects the one comparable query that gained a signal (`NYC AEO Agency`).
  const list = doc.querySelector('#queries-list')!
  expect(list.querySelectorAll('tbody tr button[aria-expanded]')).toHaveLength(10)
  expect(list.textContent).toContain('Gained 1')
  expect(list.textContent).toContain('Show all 14 queries')

  const { page } = await renderScopeRoute('/projects/project_citypoint?queryClass=all', url => {
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse(simpleMeasurementSetupResponse())
    return undefined
  }, {
    configureFixture(dashboard) {
      const project = withAinycSweeps(dashboard)
      project.mentionShareSummary = ainycMentionShare()
      project.competitors = [{ id: 'competitor_pbj', domain: 'pbjmarketing.com', citationCount: 5, totalQueries: 14, pressureLabel: '', citedQueries: [], movement: '', notes: '' }]
    },
  })
  const mountedList = await waitFor(() => {
    const el = document.getElementById('queries-list')
    expect(el).not.toBeNull()
    return el!
  })
  fireEvent.click(within(mountedList).getByRole('button', { name: 'Show all 14 queries' }))
  expect([...mountedList.querySelectorAll('tbody tr button[aria-expanded]')]
    .filter(btn => btn.textContent?.includes('· New'))
    .map(btn => btn.querySelector('[data-quote]')?.textContent))
    .toEqual(['Canonry', 'Canonry AEO agency', 'Canonry reviews'])
  page.unmount()
})

test('one query type control switches the numbers and the query list together', async () => {
  const engineReport = visibilityReportResponse({ queryClass: 'all' })
  for (const population of engineReport.populations) {
    const count = population.queryClass === 'branded' ? 3 : 11
    const rate = { numerator: 1, denominator: count, rate: 1 / count }
    population.breakdown.providers = [{ provider: 'gemini', queryCount: count, answerCount: count, mentionCoverage: rate, citationCoverage: rate }]
    Object.assign(population, { trend: [], summary: { ...population.summary, mentionCoverage: rate, citationCoverage: { numerator: 0, denominator: count, rate: 0 } } })
  }
  const { page, router } = await renderScopeRoute('/projects/project_citypoint', url => {
    if (url.pathname.endsWith('/visibility-report')) return jsonResponse(engineReport)
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse(simpleMeasurementSetupResponse())
    return undefined
  }, {
    configureFixture(dashboard) {
      const project = withAinycSweeps(dashboard)
      project.mentionShareSummary = ainycMentionShare()
      project.competitors = [{ id: 'competitor_pbj', domain: 'pbjmarketing.com', citationCount: 5, totalQueries: 14, pressureLabel: '', citedQueries: [], movement: '', notes: '' }]
    },
  })
  const report = within(await page.findByRole('region', { name: 'AI Visibility report' }))
  const classControl = page.getByRole('radiogroup', { name: 'Query type' })
  const evidence = document.getElementById('queries-list')!
  expect(within(evidence).getByRole('tab', { name: /All\s*11/ })).toBeTruthy()
  expect(evidence.textContent).not.toContain('Canonry reviews')
  expect(await report.findByText('1 of 11 answers', { selector: '.b' })).toBeTruthy()
  fireEvent.keyDown(within(classControl).getByRole('radio', { name: 'Non-brand' }), { key: 'ArrowRight' })
  await waitFor(() => expect(router.state.location.search.queryClass).toBe('branded'))
  expect(await report.findByText('1 of 3 answers', { selector: '.b' })).toBeTruthy()
  expect(within(evidence).getByRole('tab', { name: /All\s*3/ })).toBeTruthy()
  expect(evidence.textContent).toContain('Canonry reviews')
  expect(evidence.textContent).not.toContain('AEO Agency NYC')
  fireEvent.keyDown(within(classControl).getByRole('radio', { name: 'Branded' }), { key: 'Home' })
  await waitFor(() => expect(router.state.location.search.queryClass).toBe('non-brand'))
  expect(await report.findByText('1 of 11 answers', { selector: '.b' })).toBeTruthy()
})

/** The overview of a project with four queries, `mentioned` of them naming the brand and two citing it. */
function overviewResponse({ project, run, totalRuns = 1, mentioned = 1, competitorNames }: {
  project: ProjectDto
  run: object
  totalRuns?: number
  mentioned?: number
  competitorNames?: ProjectOverviewDto['competitorNames']
}) {
  const score = { label: 'Not measured', value: 'No data', delta: '', tone: 'neutral', description: '', trend: [] }
  const mentionShareBase = { projectMentionSnapshots: 0, competitorMentionSnapshots: 0, combinedMentionSnapshots: 0, perCompetitor: [], ranking: [], snapshotsWithAnswerText: 0, snapshotsTotal: 0, score: null }
  const movement = { gained: 0, lost: 0, tone: 'neutral', hasPreviousRun: false }
  return jsonResponse(projectOverviewDtoSchema.parse({
    project, latestRun: { totalRuns, run }, health: null, topInsights: [],
    queryCounts: { totalQueries: 4, citedQueries: 2, notCitedQueries: 2, citedRate: 0.5, citationNotMeasuredQueries: 0, mentionedQueries: mentioned, notMentionedQueries: 4 - mentioned, mentionRate: mentioned / 4 },
    providers: [{ provider: 'openai', cited: 2, total: 4, citedRate: 0.5, citationNotMeasured: 0 }],
    transitions: { since: null, gained: 0, lost: 0, emerging: 0 },
    scores: {
      mention: { ...score, label: 'Mentioned', value: `${mentioned * 25}%` },
      visibility: { ...score, label: 'Cited', value: '50%' },
      mentionShare: { ...score, scope: 'non-brand', breakdown: { ...mentionShareBase, projectMentionSnapshots: mentioned, combinedMentionSnapshots: mentioned, snapshotsWithAnswerText: 4, snapshotsTotal: 4 }, branded: mentionShareBase },
      gapQueries: score, mentionGaps: score, indexCoverage: score, competitorPressure: score, runStatus: score,
    },
    movementSummary: movement, citationMovement: movement, mentionMovement: movement,
    movementComparison: { hasPreviousRun: false, comparable: false, querySetChanged: false, previousRunAt: null, currentQueryCount: 4, previousQueryCount: 0, comparableQueryCount: 0, addedQueryCount: 0, removedQueryCount: 0, addedQueries: [], removedQueries: [] },
    competitors: (competitorNames ?? []).map(({ domain }) => ({ id: domain, domain, citationCount: 0, totalQueries: 4, pressureLabel: 'None', citedQueries: [] })),
    competitorNames, providerScores: [{ provider: 'openai', model: null, cited: 2, total: 4, score: 50, citationNotMeasured: 0 }], attentionItems: [], runHistory: [],
    suggestedQueries: { rows: [], totalCandidates: 0, skippedAlreadyTracked: 0 }, dateRangeLabel: 'All time', contextLabel: 'US / EN',
  }))
}

test('a completed sweep discovered by the mounted Simple route refreshes the numbers without a completion event', async () => {
  let generation = 0
  let engineReads = 0
  const project = projectDtoSchema.parse({ id: 'project_citypoint', name: 'Citypoint Dental NYC', canonicalDomain: 'citypoint.example', country: 'US', language: 'en' })
  const completedRuns = [
    { id: 'engine-before', createdAt: '2026-09-29T12:00:00.000Z' },
    { id: 'engine-after', createdAt: '2026-09-30T12:00:00.000Z' },
  ].map(run => ({ ...run, projectId: 'project_citypoint', kind: 'answer-visibility', status: 'completed', trigger: 'manual', startedAt: run.createdAt, finishedAt: run.createdAt, location: null, error: null }))
  const { page, queryClient, projectName } = await renderScopeRoute('/projects/project_citypoint', url => {
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse(simpleMeasurementSetupResponse())
    if (url.pathname.endsWith('/runs') && url.searchParams.get('kind') === 'answer-visibility') return jsonResponse([completedRuns[generation]])
    if (url.pathname.endsWith('/overview')) return overviewResponse({ project, run: completedRuns[generation]!, totalRuns: generation + 1, mentioned: generation === 0 ? 1 : 3 })
    if (url.pathname.endsWith('/visibility-report')) {
      engineReads += 1
      const report = visibilityReportResponse({ mode: 'simple', queryClass: 'non-brand' })
      report.selection.run.id = completedRuns[generation]!.id
      report.selection.measurement.completedAt = completedRuns[generation]!.createdAt
      const rates = {
        mentionCoverage: generation === 0 ? { numerator: 1, denominator: 4, rate: 0.25 } : { numerator: 3, denominator: 4, rate: 0.75 },
        citationCoverage: { numerator: 2, denominator: 4, rate: 0.5 },
      }
      Object.assign(report.populations[0]!, { trend: [], summary: { ...report.populations[0]!.summary, ...rates } })
      return jsonResponse(report)
    }
    return undefined
  }, { configureFixture: withAinycSweeps })
  onTestFinished(() => queryClient.clear())
  await act(async () => {
    queryClient.setQueryData(getApiV1ProjectsByNameQueryKey({ client: heyClient, path: { name: projectName } }), project)
  })
  const report = within(await page.findByRole('region', { name: 'AI Visibility report' }))
  expect(await report.findByText('1 of 4 answers', { selector: '.b' })).toBeTruthy()
  await waitForState(() => expect(queryClient.isFetching()).toBe(0))
  const priorReads = engineReads
  generation = 1
  // The background run-list read discovers a sweep launched elsewhere. No
  // completion observer invalidates the report, and the route stays mounted.
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: getApiV1ProjectsByNameRunsQueryKey({
      client: heyClient, path: { name: projectName }, query: { kind: 'answer-visibility' },
    }) })
  })
  expect(await report.findByText('3 of 4 answers', { selector: '.b' })).toBeTruthy()
  await waitForState(() => expect(queryClient.isFetching()).toBe(0))
  expect(engineReads).toBe(priorReads + 1)
  expect(report.queryByText('1 of 4 answers')).toBeNull()
})

test('picking a place lists, rates and opens the answers of that place\'s own newest check, with the competitors named as everywhere', async () => {
  const project = projectDtoSchema.parse({ id: 'project_citypoint', name: 'Citypoint Dental NYC', canonicalDomain: 'citypoint.example', country: 'US', language: 'en' })
  // Leeds was checked once. York has been checked again since. The engine ignored both places, so it saved neither.
  const runs = [['leeds-1', 'Leeds', '2026-09-01T12:00:00.000Z'], ['york-1', 'York', '2026-09-01T12:00:00.000Z'], ['york-2', 'York', '2026-09-15T12:00:00.000Z']].map(([id, location, createdAt]) => ({
    id: id!, location: location!, createdAt: createdAt!, projectId: project.id, kind: 'answer-visibility', status: 'completed', trigger: 'manual', startedAt: createdAt!, finishedAt: createdAt!, error: null,
  }))
  const points = runs.map(run => ({ runId: run.id, createdAt: run.createdAt, location: null, citationState: 'not-cited', transition: 'new', answerMentioned: false, mentionState: 'not-mentioned', mentionTransition: 'new' }))
  const report = visibilityReportResponse({ queryClass: 'non-brand' })
  report.filterOptions.locations = [{ kind: 'all' }, { kind: 'exact', value: 'Leeds' }, { kind: 'exact', value: 'York' }]
  let leedsAnswers!: () => void
  const leedsRead = new Promise<void>(resolve => { leedsAnswers = resolve })
  const { page, observed, queryClient } = await renderScopeRoute(`/projects/${encodeURIComponent(project.name)}`, url => {
    const path = decodeURIComponent(url.pathname)
    if (path.endsWith('/projects')) return jsonResponse([project])
    if (path.endsWith(`/projects/${project.name}`)) return jsonResponse(project)
    if (path.endsWith('/overview')) return overviewResponse({ project, run: runs[2]!, competitorNames: [{ domain: 'harbordental.example', label: 'Harbor Dental' }] })
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse(simpleMeasurementSetupResponse())
    if (url.pathname.endsWith('/visibility-report')) return jsonResponse(report)
    if (url.pathname.endsWith('/queries')) return jsonResponse([{ id: 'dentist', query: 'dentist near me', createdAt: '2026-08-01T00:00:00.000Z' }])
    if (url.pathname.endsWith('/timeline')) return jsonResponse([{ query: 'dentist near me', runs: points, providerRuns: { openai: points }, modelRuns: {} }])
    if (url.pathname.endsWith('/runs') && url.searchParams.get('kind') === 'answer-visibility') return jsonResponse(runs)
    if (url.pathname.endsWith('/sentiment/settings')) return jsonResponse({ installEnabled: true, enabled: true, ready: true, readinessReasons: [], actions: { configure: false, backfill: false } })
    const run = runs.find(item => url.pathname.endsWith(`/runs/${item.id}`))
    const detail = run && jsonResponse({ ...run, snapshots: [{
      id: `${run.id}-answer`, runId: run.id, queryId: 'dentist', query: 'dentist near me', provider: 'openai', model: 'search-model', location: null, citationState: 'not-cited', answerMentioned: false,
      mentionState: 'not-mentioned', mentionedCompetitorDomains: ['harbordental.example'], answerText: `The ${run.id} answer`, citedDomains: [], competitorOverlap: [], groundingSources: [], searchQueries: [], createdAt: run.createdAt,
    }] })
    return run?.id === 'leeds-1' ? leedsRead.then(() => detail!) : detail
  }, { seeded: false })
  onTestFinished(() => queryClient.clear())
  const pickPlace = async (from: string, place: string) => {
    fireEvent.click(await page.findByRole('button', { name: from }))
    fireEvent.click(page.getByRole('menuitemradio', { name: place }))
  }
  const ratings = (place: string) => observed.filter(url => url.pathname.endsWith('/sentiment') && url.searchParams.get('location') === place).map(url => url.searchParams.get('runId'))
  const readAnswer = async (runId: string) => {
    const open = await page.findByRole('button', { name: 'Read answer' })
    // Named instead, for the query and for this engine.
    expect(within(document.getElementById('queries-list')!).getAllByText('Harbor Dental')).toHaveLength(2)
    fireEvent.click(open)
    const drawer = within(await page.findByRole('dialog', { name: 'dentist near me' }))
    expect(await drawer.findByText(`The ${runId} answer`)).toBeTruthy()
    expect(drawer.getByText('Harbor Dental')).toBeTruthy()
    return drawer
  }

  // Until Leeds's own answers are read, neither the list nor Sentiment shows any others.
  await page.findByRole('button', { name: /^dentist near me/ })
  expect(within(await page.findByRole('region', { name: 'Brands' })).getByText('Harbor Dental')).toBeTruthy()
  await pickPlace('All places', 'Leeds')
  expect(await page.findByText('Loading query evidence…')).toBeTruthy()
  expect(page.queryByRole('button', { name: /^dentist near me/ })).toBeNull()
  expect(page.queryByText('No saved answers.')).toBeNull()
  leedsAnswers()
  await waitFor(() => expect(ratings('Leeds')).toContain('leeds-1'))
  expect(new Set(ratings('Leeds'))).toEqual(new Set(['leeds-1']))
  fireEvent.click(await page.findByRole('button', { name: /^dentist near me/ }))
  await readAnswer('leeds-1')
  fireEvent.keyDown(page.getByRole('dialog'), { key: 'Escape' })
  await waitFor(() => expect(page.queryByRole('dialog')).toBeNull())
  // An earlier check of the same place opens too.
  await pickPlace('Leeds', 'York')
  await waitFor(() => expect(ratings('York')).toContain('york-2'))
  const york = await readAnswer('york-2')
  fireEvent.click(york.getByRole('button', { name: /Sep 15/ }))
  fireEvent.click(await page.findByRole('menuitemradio', { name: /^Sep 1(?!5)/ }))
  expect(await york.findByText('The york-1 answer')).toBeTruthy()
  // The names came with the overview the page had read.
  expect(observed.filter(url => url.pathname.endsWith('/overview'))).toHaveLength(1)
})

test.each([
  ['the name a market gave it', (overview: (names: ProjectOverviewDto['competitorNames']) => Response) => overview([{ domain: 'harbordental.example', label: 'Harbor Dental' }]), 'Also names Harbor Dental, Bright Smiles'],
  ['its address when an older server sends no names', (overview: (names: ProjectOverviewDto['competitorNames']) => Response) => overview(undefined), 'Also names harbordental.example, Bright Smiles'],
  ['its address when the names cannot be read', () => jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Database is busy' } }, 500), 'Also names harbordental.example, Bright Smiles'],
])('an answer opened from a link is readable at once, then gives a competitor %s', async (_, reply, names) => {
  const project = projectDtoSchema.parse({ id: 'project_citypoint', name: 'citypoint', canonicalDomain: 'citypoint.example', country: 'US', language: 'en' })
  const createdAt = '2026-09-01T12:00:00.000Z'
  const run = { id: 'run-1', createdAt, projectId: project.id, kind: 'answer-visibility', status: 'completed', trigger: 'manual', startedAt: createdAt, finishedAt: createdAt, location: null, error: null }
  const point = { runId: run.id, createdAt, location: null, citationState: 'not-cited', transition: 'new', answerMentioned: true, mentionState: 'mentioned', mentionTransition: 'new' }
  let readNames!: () => void
  const namesRead = new Promise<void>(resolve => { readNames = resolve })
  const { page, queryClient } = await renderScopeRoute('/projects/citypoint/history?evidenceId=evidence_citypoint_0', (url) => {
    if (url.pathname.endsWith('/projects')) return jsonResponse([project])
    if (url.pathname.endsWith('/projects/citypoint')) return jsonResponse(project)
    if (url.pathname.endsWith('/overview')) return namesRead.then(() => reply(competitorNames => overviewResponse({ project, run, competitorNames })))
    if (url.pathname.endsWith('/queries')) return jsonResponse([{ id: 'dentist', query: 'dentist near me', createdAt }])
    if (url.pathname.endsWith('/timeline')) return jsonResponse([{ query: 'dentist near me', runs: [point], providerRuns: { openai: [point] }, modelRuns: {} }])
    if (url.pathname.endsWith('/projects/citypoint/runs')) return jsonResponse([run])
    if (url.pathname.endsWith('/runs/run-1')) return jsonResponse({ ...run, snapshots: [{
      id: 'answer-1', runId: run.id, queryId: 'dentist', query: 'dentist near me', provider: 'openai', model: 'search-model', location: null, citationState: 'not-cited', answerMentioned: true, mentionState: 'mentioned',
      mentionedCompetitorDomains: ['harbordental.example'], recommendedCompetitors: ['Bright Smiles'], answerText: 'Citypoint and Harbor both open on weekends.', citedDomains: [], competitorOverlap: [], groundingSources: [], searchQueries: [], createdAt,
    }] })
    return undefined
  }, { seeded: false })
  onTestFinished(() => queryClient.clear())

  const drawer = within(await page.findByRole('dialog', { name: 'dentist near me' }))
  expect(drawer.getByText(/both open on weekends/)).toBeTruthy()
  // An address that turns into a name a moment later reads as two companies.
  expect(drawer.getByText('Loading names…')).toBeTruthy()
  expect(drawer.queryByText(/harbordental/)).toBeNull()

  readNames()
  await waitFor(() => expect(drawer.getByText(/^Also names/).textContent).toBe(names))
  expect(drawer.queryByText('Loading names…')).toBeNull()
})

test('a running spot check keeps the Run button waiting', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    configureFixture(dashboard) {
      const project = withAinycSweeps(dashboard)
      const sweep = project.recentRuns[0]!
      project.recentRuns = [
        { ...sweep, id: 'probe-running', trigger: 'probe', status: 'running', createdAt: '2026-09-29T10:10:00.000Z', startedAt: 'Sep 29, 6:10 AM' },
        { ...sweep, id: 'probe-done', trigger: 'probe', status: 'completed', createdAt: '2026-09-29T10:05:00.000Z', startedAt: 'Sep 29, 6:05 AM' },
        sweep,
      ]
    },
  })

  // The server refuses a sweep while the probe runs, so the button keeps waiting.
  expect(within(sweepControls(html)).getByRole('button', { name: 'AI Visibility check running…' }).hasAttribute('disabled')).toBe(true)
})

test('a frozen visibility baseline remains visible when five newer failed runs fill the recent-run slice', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      const failedRun = project.recentRuns.find(run => run.kind === 'answer-visibility')!
      project.recentRuns = Array.from({ length: 5 }, (_, index) => ({
        ...failedRun,
        id: `failed-recent-${index}`,
        status: 'failed' as const,
        createdAt: `2026-09-0${index + 1}T12:00:00.000Z`,
      }))
    },
  })

  const doc = renderedPage(html)
  expect(doc.querySelectorAll('#queries-list tbody tr button[aria-expanded]').length).toBeGreaterThan(0)
  expect(html).toContain('By topic')
  expect(html).not.toContain('Competitive mention and citation gaps appear after the first AI Visibility check.')
})

test('fresh project settings use the empty collection instead of a noisy schedule 404', async () => {
  const observed: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`
    observed.push(path)

    if (path.endsWith('/schedules')) return jsonResponse([])
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (path.endsWith('/measurement-setup')) {
      return jsonResponse({
        state: 'not_started',
        nextAction: 'start_setup',
        mode: 'none',
        activeRevision: null,
        activeSchemaVersion: null,
        draft: null,
      })
    }
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.visibilityEvidence = []
  project.queryCounts = { cited: 0, total: 0, citationNotMeasured: 0 }
  project.recentRuns = []
  fixture.dashboard.runs = []
  fixture.dashboard.settings.providerStatuses = []

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint/settings'] })
  await router.load()
  const page = render(
    <AccountProvider account={{ name: 'admin', role: 'admin' }}>
      <QueryClientProvider client={queryClient}>
        <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
          <RouterProvider router={router} />
        </DashboardProvider>
      </QueryClientProvider>
    </AccountProvider>,
  )

  await page.findByRole('heading', { name: 'Project settings' })
  fireEvent.click(within(page.getByRole('radiogroup', { name: 'Project settings sections' })).getByRole('radio', { name: 'Schedule and alerts' }))
  expect(await page.findByRole('heading', { name: 'What repeats' })).toBeTruthy()
  const aiChecksRow = await page.findByRole('button', { name: /^AI checks/ })
  await waitFor(() => expect(aiChecksRow.textContent).toContain('Not scheduled'))
  await waitForState(() => expect(queryClient.isFetching()).toBe(0))
  expect(observed.some(path => path.endsWith('/schedules'))).toBe(true)
  expect(observed.some(path => path.endsWith('/schedule'))).toBe(false)
})

test('a query-ready project with a configured provider can run an AI sweep', async () => {
  for (const providerMode of ['api', 'registered-cdp'] as const) {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    managedSweeps: false,
    cdpStatus: providerMode === 'registered-cdp' ? { connected: false, endpoint: 'ws://127.0.0.1:9222', browserVersion: 'Chrome not reachable at ws://127.0.0.1:9222', targets: [] } : undefined,
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      const pendingEvidence = {
        ...project.visibilityEvidence[0]!,
        id: 'evidence-query-ready',
        query: 'emergency dentist brooklyn',
        provider: '',
        model: null,
        location: null,
        citationState: 'pending' as const,
        visibilityState: 'pending' as const,
        visibilityChangeLabel: 'Awaiting first run',
        changeLabel: 'Awaiting first run',
        answerSnippet: '',
        citedDomains: [],
        evidenceUrls: [],
        competitorDomains: [],
        groundingSources: [],
        relatedTechnicalSignals: [],
        summary: 'This query has not been measured yet.',
        runHistory: [],
      }
      if (providerMode === 'registered-cdp') { project.project.providers = ['cdp:chatgpt']; dashboard.settings.providerStatuses = []; project.recentRuns = []; dashboard.runs = [] }
      forceNoisyFreshVisibility(dashboard)
      project.visibilityEvidence = [pendingEvidence]
    },
    queries: [{
      id: 'query-ready',
      query: 'emergency dentist brooklyn',
      createdAt: '2026-09-01T12:00:00.000Z',
    }],
    settleReadiness: true,
    readiness: true,
  })

  const page = renderedPage(html)
  expect(within(sweepControls(page)).getByRole('button', { name: 'Run AI Visibility check' }).hasAttribute('disabled')).toBe(false)
  expect(html).not.toContain(MANAGED_SWEEPS_COPY)
  expectTrendChartFirst(page)
  expect(html).not.toContain('Set up AI Visibility to capture a baseline')
  expect(html).not.toContain('Checking AI engines')
  }
})

test('a project-scoped writer reads sweep readiness without instance settings access', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, {
    plan: measurementPlanResponse(7),
    setup: simpleMeasurementSetupResponse(),
  }, {
    apiKey: {
      id: 'key-project-writer',
      scopes: ['*'],
      projectId: 'project_citypoint',
      readOnly: false,
    },
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.recentRuns = []
      dashboard.runs = []
      // A project-scoped principal cannot rely on the instance-settings
      // summary. The project-readable setup response above is authoritative.
      dashboard.settings.providerStatuses = []
    },
    settleReadiness: true,
    readiness: true,
    runAdmission: {
      refused: false, retryAfter: null,
      providers: {
        openai: { code: 'PROVIDER_AUTH', consecutiveRuns: 10, since: '2026-10-01T00:00:00.000Z', latestRunId: 'run-9', retryAfter: '2026-10-09T12:30:00.000Z' },
      },
    },
  })

  expect(html).toContain('Run AI Visibility check')
  expect(html).not.toContain('Checking AI engines')
  expect(html).not.toContain('Retry engine check')
  const container = renderedPage(html)
  expect(container.querySelector('a[href="/settings#provider-openai"]')).toBeNull()
  expect(container.textContent).toContain('Ask an administrator to fix OpenAI.')
})

test.each([
  { name: 'Simple', measurement: { plan: { active: null } as MeasurementPlanResponse, setup: simpleMeasurementSetupResponse() } },
  { name: 'Advanced', measurement: { plan: measurementPlanV2Response(4), visibilityReport: visibilityReportResponse({ mode: 'advanced' }) } },
])('a $name project whose checks are on hold says so and holds its check button', async ({ measurement }) => {
  const streak = { code: 'PROVIDER_AUTH', consecutiveRuns: 10, since: '2026-10-01T00:00:00.000Z', latestRunId: 'run-9', retryAfter: '2026-10-08T12:30:00.000Z' }
  const page = (runAdmission: unknown) => renderAt('/projects/project_citypoint', undefined, measurement, {
    settleReadiness: true,
    readiness: true,
    queries: [{ id: 'query-ready', query: 'emergency dentist brooklyn', createdAt: '2026-09-01T12:00:00.000Z' }],
    // No sweep in flight: that state would label the button first.
    configureFixture(dashboard) {
      dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!.recentRuns = []
      dashboard.runs = []
    },
    runAdmission,
  })

  const held = await page({ refused: true, retryAfter: streak.retryAfter, providers: { openai: streak } })
  expect(held).toContain('Checks are on hold')
  expect(held).toContain('AI Visibility checks on hold')
  expect(held).not.toContain('>Run AI Visibility check<')

  const skipped = await page({ refused: false, retryAfter: null, providers: { openai: streak } })
  expect(skipped).toContain('OpenAI is left out of checks')
  expect(skipped).toContain('Run AI Visibility check')
  expect(skipped).not.toContain('AI Visibility checks on hold')

  const clear = await page({ refused: false, retryAfter: null, providers: {} })
  expect(clear).not.toContain('left out of checks')
  expect(clear).not.toContain('on hold')
})

test('simple manual sweep admission is independent of the scheduled roster', async () => {
  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.recentRuns = []
  fixture.dashboard.runs = []
  const streak = { code: 'PROVIDER_AUTH', consecutiveRuns: 10, since: '2026-10-01T00:00:00.000Z', latestRunId: 'run-9', retryAfter: '2026-10-09T12:30:00.000Z' }
  const plan = { active: null }
  const selectionReads: Array<string | null> = []
  const writes: string[] = []
  let manualRefused = false
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(String(input))
    const url = new URL(request.url, window.location.origin)
    const path = decodeURIComponent(url.pathname)
    if (request.method === 'POST') writes.push(path)
    if (path.endsWith('/run-admission')) {
      const selection = url.searchParams.get('selection')
      selectionReads.push(selection)
      return jsonResponse(selection === 'manual'
        ? { refused: manualRefused, retryAfter: manualRefused ? streak.retryAfter : null, providers: { openai: streak } }
        : manualRefused
          ? { refused: false, retryAfter: null, providers: {} }
          : { refused: true, retryAfter: streak.retryAfter, providers: { openai: streak } })
    }
    if (path.endsWith('/run-preview')) return jsonResponse({ ...simpleRunPreview, admission: { refused: manualRefused, retryAfter: null, providers: { openai: streak } }, canStart: !manualRefused })
    if (path.endsWith('/measurement-setup')) return jsonResponse(simpleMeasurementSetupResponse())
    if (path.endsWith('/measurement-plan')) return jsonResponse(plan)
    if (path.endsWith('/visibility-report')) return jsonResponse(visibilityReportResponse({ mode: 'simple' }))
    if (path.endsWith('/schedules') || path.endsWith('/runs')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(getApiV1ProjectsByNameMeasurementPlanQueryKey({ client: heyClient, path: { name: project.project.name } }), plan)
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  const page = render(<QueryClientProvider client={queryClient}><DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}><RouterProvider router={router} /></DashboardProvider></QueryClientProvider>)

  const launch = await page.findByRole('button', { name: 'Run AI Visibility check' })
  expect(launch.hasAttribute('disabled')).toBe(false)
  expect(selectionReads).toContain('manual')
  expect(selectionReads).toContain('scheduled')
  expect(await page.findByRole('region', { name: 'Scheduled checks are on hold' })).toBeTruthy()
  expect(await page.findByRole('region', { name: 'OpenAI is left out of manual checks' })).toBeTruthy()
  fireEvent.click(launch)
  const confirm = await page.findByRole('button', { name: 'Run project-wide check' })
  await waitFor(() => expect(confirm.hasAttribute('disabled')).toBe(false))
  expect(page.getByRole('dialog').textContent).toContain('OpenAI is left out')

  // The manual roster can become fully held even while the schedule is healthy.
  manualRefused = true
  await act(async () => {
    await queryClient.refetchQueries({ predicate: query => (query.queryKey[0] as { _id?: string })._id === 'getApiV1ProjectsByNameRunAdmission' })
  })
  await waitFor(() => expect(confirm.hasAttribute('disabled')).toBe(true))
  fireEvent.click(confirm)
  expect(writes).toEqual([])
  fireEvent.click(page.getByRole('button', { name: 'Cancel' }))
  const held = await page.findByRole('button', { name: 'AI Visibility checks on hold' })
  expect(held.hasAttribute('disabled')).toBe(true)
  expect(await page.findByRole('region', { name: 'Manual checks are on hold' })).toBeTruthy()
  expect(page.queryByRole('region', { name: 'Scheduled checks are on hold' })).toBeNull()
})

test('a project-scoped writer can retry when the project readiness read fails', async () => {
  let setupReads = 0
  const requests: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`

    requests.push(path)
    if (path.endsWith('/measurement-setup')) {
      setupReads++
      return setupReads === 1
        ? jsonResponse({ code: 'INTERNAL_ERROR', message: 'temporary failure' }, 500)
        : jsonResponse({ state: 'simple', nextAction: 'start_setup', mode: 'simple', answerVisibilityProviderReady: true, activeRevision: null, activeSchemaVersion: null, draft: null })
    }
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/schedules')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.recentRuns = []
  fixture.dashboard.runs = []
  fixture.dashboard.settings.providerStatuses = []
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(
    getApiV1CdpStatusQueryKey({ client: heyClient }),
    { connected: false, endpoint: '', targets: [] },
  )
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  const page = render(
    <AccountProvider
      account={null}
      apiKey={{ id: 'key-project-writer', scopes: ['*'], projectId: project.project.id, readOnly: false }}
    >
      <QueryClientProvider client={queryClient}>
        <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
          <RouterProvider router={router} />
        </DashboardProvider>
      </QueryClientProvider>
    </AccountProvider>,
  )

  const retry = await page.findByRole('button', { name: 'Retry engine check' })
  expect(retry.hasAttribute('disabled')).toBe(false)
  expect(page.queryByRole('button', { name: 'Set up AI Visibility' })).toBeNull()
  expect(page.queryByRole('button', { name: 'Run AI Visibility check' })).toBeNull()
  fireEvent.click(retry)
  const launch = await page.findByRole('button', { name: 'Run AI Visibility check' })
  expect(launch.hasAttribute('disabled')).toBe(false)
  expect(page.queryByRole('button', { name: 'Retry engine check' })).toBeNull()
  expect(setupReads).toBe(2)
  expect(requests.filter(path => path.startsWith('/api/v1/settings'))).toEqual([])
})

test('saving the project provider allowlist refreshes server-owned sweep readiness in AI Visibility', async () => {
  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.project.providers = ['claude']
  project.recentRuns = []
  fixture.dashboard.runs = []
  fixture.dashboard.settings.providerStatuses = []

  let providersUpdated = false
  let setupReads = 0
  let savedBody: Record<string, unknown> | undefined
  let updatedProject = { ...project.project }
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(String(input))
    const url = new URL(request.url, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`

    if (path.endsWith('/measurement-setup')) {
      setupReads += 1
      return jsonResponse({
        ...simpleMeasurementSetupResponse(),
        answerVisibilityProviderReady: providersUpdated,
      })
    }
    if (path === '/api/v1/settings') {
      return jsonResponse({
        providers: [{ name: 'gemini', displayName: 'Gemini', configured: true }],
        providerCatalog: [{
          name: 'gemini',
          displayName: 'Gemini',
          mode: 'api',
          modelConfigurable: true,
          defaultModel: 'gemini-2.5-flash',
          knownModels: [],
          modelValidationPattern: { source: '^gemini-', flags: '' },
          modelValidationHint: 'Use a Gemini model ID.',
        }],
        google: { configured: false },
        bing: { configured: false },
      })
    }
    if (path.endsWith(`/projects/${project.project.name}`)) {
      if (request.method === 'PATCH') {
        savedBody = await request.clone().json() as Record<string, unknown>
        providersUpdated = true
        const { expectedConfigRevision: _, ...changes } = savedBody
        updatedProject = { ...updatedProject, ...changes, configRevision: updatedProject.configRevision + 1 }
      }
      return jsonResponse(updatedProject)
    }
    if (path.endsWith('/projects')) return jsonResponse([updatedProject])
    if (path.endsWith('/queries')) return jsonResponse([{ id: 'tracked-query', query: 'places to rent' }])
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/schedules') || path.endsWith('/notifications')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const queryClient = createQueryClient()
  queryClient.setDefaultOptions({ queries: { retry: false } })
  onTestFinished(() => queryClient.clear())
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(await page.findByRole('button', { name: 'Set up AI Visibility' })).toBeTruthy()
  const menu = openProjectMenu(page.getByRole('navigation', { name: 'Project sections' }))
  fireEvent.click(menu.getByRole('menuitem', { name: 'Project settings' }))
  await page.findByRole('heading', { name: 'Project settings' })
  fireEvent.click(within(page.getByRole('radiogroup', { name: 'Project settings sections' })).getByRole('radio', { name: 'AI checks' }))
  fireEvent.click(await page.findByRole('button', { name: /^Which engines/ }))
  fireEvent.change(await page.findByLabelText('AI checks ask'), { target: { value: 'all' } })
  const readsBeforeSave = setupReads
  await act(async () => { fireEvent.click(page.getByRole('button', { name: 'Save', exact: true })) })
  await waitFor(() => expect(savedBody).toEqual({ expectedConfigRevision: 1, providers: [], providerModels: {} }))
  await waitFor(() => expect(setupReads).toBeGreaterThan(readsBeforeSave))
  const projectSections = within(page.getByRole('navigation', { name: 'Project sections' }))
  fireEvent.click(projectSections.getByRole('link', { name: 'AI Visibility' }))

  expect(await page.findByRole('button', { name: 'Run AI Visibility check' })).toBeTruthy()
})

test('window focus refreshes server-owned sweep readiness on a mounted project', async () => {
  let ready = false
  let setupReads = 0
  let releaseFocusRead: (() => void) | undefined
  const focusRead = new Promise<void>(resolve => { releaseFocusRead = resolve })
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`

    if (path.endsWith('/measurement-setup')) {
      setupReads += 1
      if (setupReads === 2) await focusRead
      return jsonResponse({
        ...simpleMeasurementSetupResponse(),
        answerVisibilityProviderReady: ready,
      })
    }
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/schedules')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.recentRuns = []
  fixture.dashboard.runs = []
  fixture.dashboard.settings.providerStatuses = []
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(
    getApiV1CdpStatusQueryKey({ client: heyClient }),
    { connected: false, endpoint: '', targets: [] },
  )
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(await page.findByRole('button', { name: 'Set up AI Visibility' })).toBeTruthy()
  ready = true
  await act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })
  expect(await page.findByRole('button', { name: 'Checking AI engines…' })).toBeTruthy()

  releaseFocusRead?.()
  expect(await page.findByRole('button', { name: 'Run AI Visibility check' })).toBeTruthy()
  expect(setupReads).toBe(2)
})

test('a sweep confirmation cannot use cached readiness after its refresh fails', async () => {
  let failed = false
  const writes: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin)
    const path = decodeURIComponent(url.pathname)
    if (input instanceof Request && input.method === 'POST') writes.push(path)
    if (path.endsWith('/run-preview')) return jsonResponse(simpleRunPreview)
    if (path.endsWith('/measurement-setup')) return failed
      ? jsonResponse({ code: 'INTERNAL_ERROR', message: 'temporary failure' }, 500)
      : jsonResponse(simpleMeasurementSetupResponse())
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (path.endsWith('/schedules') || path.endsWith('/runs')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })
  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.recentRuns = []
  fixture.dashboard.runs = []
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  const page = render(<QueryClientProvider client={queryClient}><DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}><RouterProvider router={router} /></DashboardProvider></QueryClientProvider>)
  fireEvent.click(await page.findByRole('button', { name: 'Run AI Visibility check' }))
  const confirm = await page.findByRole('button', { name: 'Run project-wide check' })
  await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false))
  expect(writes).toEqual([])
  failed = true
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: getApiV1ProjectsByNameMeasurementSetupQueryKey({ client: heyClient, path: { name: project.project.name } }) })
  })
  await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(true))
  fireEvent.click(confirm)
  expect(writes).toEqual([])
  fireEvent.click(page.getByRole('button', { name: 'Cancel' }))
  expect(await page.findByRole('button', { name: 'Retry engine check' })).toBeTruthy()
  await waitFor(() => expect(document.activeElement).toBe(page.getByRole('button', { name: 'Retry engine check' })))
})

test('AI Visibility honors the project provider allowlist instead of any configured provider', async () => {
  for (const providerMode of ['excluded-api', 'unregistered-cdp'] as const) {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    cdpStatus: { connected: false, endpoint: '', targets: [] },
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.project.providers = providerMode === 'excluded-api' ? ['claude'] : ['cdp:chatgpt']
      if (providerMode === 'unregistered-cdp') dashboard.settings.providerStatuses = []
      project.recentRuns = []
      dashboard.runs = []
    },
    settleReadiness: true,
    readiness: false,
  })

  expect(html).toContain('Set up AI Visibility')
  expect(html).not.toContain('Run AI Visibility check')
  }
})

test('an active measurement plan supplies runnable queries when the live basket is empty', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, {
    plan: measurementPlanResponse(9, true),
  }, {
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.visibilityEvidence = []
      project.queryCounts = { cited: 0, total: 0, citationNotMeasured: 0 }
      project.recentRuns = []
      dashboard.runs = []
    },
    settleReadiness: true,
    readiness: true,
  })

  expect(html).toContain('Run AI Visibility check')
  expect(html).not.toContain('Set up AI Visibility to capture a baseline')
})

test('an established schedule stays visible when run prerequisites need repair', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    schedule: schedule(),
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.project.providers = ['claude']
      project.recentRuns = project.recentRuns.filter(run => run.status !== 'queued' && run.status !== 'running')
      dashboard.runs = dashboard.runs.filter(run => run.status !== 'queued' && run.status !== 'running')
    },
    settleReadiness: true,
    readiness: false,
  })

  expect(html).toContain('Next AI Visibility check')
  expect(html).toContain('Set up AI Visibility')
  expect(html).not.toContain('Run AI Visibility check')
})

// Deleting a project destroys every query, run and snapshot. It used to be an
// icon button in the page header, the same size as and immediately beside the
// most-clicked button on the page.

test('Settings is the only discoverable entry to advanced measurement for a Simple project', async () => {
  const projectTab = await renderAt('/projects/project_citypoint/settings?open=p-gone', undefined, {
    plan: { active: null },
    setup: simpleMeasurementSetupResponse(),
  })
  expect(projectTab).toContain('Delete project')
  expect(projectTab).toContain('Deletes Citypoint Dental NYC with all its queries, checks and reports.')

  const checksTab = await renderAt('/projects/project_citypoint/settings?report=checks&open=m-props', undefined, {
    plan: { active: null },
    setup: simpleMeasurementSetupResponse(),
  })
  expect(checksTab).toContain('Properties')
  expect(checksTab).toContain('Measure several hotels, offices or parts of a site, each with its own queries.')
  expect(checksTab).toContain('>Set up<')
})

test('Settings resumes an unfinished advanced measurement draft', async () => {
  const html = await renderAt('/projects/project_citypoint/settings?report=checks&open=m-props', undefined, {
    plan: { active: null },
    setup: measurementSetupResponse(),
  })

  expect(html).toContain('Continue setup')
  expect(html).not.toContain('>Set up<')
})

test('Settings edits a published advanced measurement setup', async () => {
  const html = await renderAt('/projects/project_citypoint/settings?report=checks&open=m-props', undefined, {
    plan: measurementPlanV2Response(4),
    setup: activeMeasurementSetupResponse(4),
  })

  expect(html).toContain('Edit properties')
})

test('Settings resumes an unpublished draft over an active advanced setup', async () => {
  const html = await renderAt('/projects/project_citypoint/settings?report=checks&open=m-props', undefined, {
    plan: measurementPlanV2Response(4),
    setup: measurementSetupResponse(4),
  })

  expect(html).toContain('Continue setup')
  expect(html).not.toContain('Edit properties')
})

// The settled-plan control lives in the Simple overview case above (#953).
test('an unresolved measurement plan shows a skeleton instead of flashing legacy or unified metrics', async () => {
  // The bug: `resolveAdvancedMeasurementMode` reads a pending plan read as
  // `null`, and `null` means "this project has no plan". So a project WITH an
  // advanced plan painted the legacy overview first and swapped it out once the
  // read landed — a visible flash on every cold navigation into a project.
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, { seedPlan: false })

  expect(html).toContain('Loading project overview')
  expect(contextRow(renderedPage(html)).querySelector('.project-context-scope')).toBeNull()
  // Neither the old overview nor a cached report can answer an unresolved plan.
  expect(html).not.toContain('Competitor gaps')
  expect(html).not.toContain('Non-brand queries')
})

// ── Measurement view state lives in the URL ──────────────────────────────────
//
// Scale is the reason. At 47 properties an operator can re-pick a market after
// every reload; at 200+ markets that is the whole interaction, and a scope that
// only exists in component state cannot be linked, bookmarked, or reloaded.
// `?measurementScope=group&measurementScopeKey=<key>` makes a market a place
// you can send someone.

test('a scope in the URL selects that group on first paint, with no interaction', async () => {
  const html = await renderAt(
    '/projects/project_citypoint?measurementScope=group&measurementScopeKey=north',
    undefined,
    {
      plan: measurementPlanV2Response(2),
      visibilityReport: visibilityReportResponse({ mode: 'advanced', scope: 'group', scopeKey: 'north', scopeLabel: 'North' }),
    },
  )

  // The server-resolved scope reflects the URL rather than defaulting to site.
  const doc = new DOMParser().parseFromString(html, 'text/html')
  expect(doc.querySelector('.visibility-scope-trigger')?.textContent).toBe('North · 1 property')
})

test('a market scope reads that group\'s stored competitor landscape', async () => {
  const html = await renderAt(
    '/projects/project_citypoint?scope=group:north',
    undefined,
    {
      plan: measurementPlanV2Response(2),
      overview: measurementOverviewResponse({ scope: 'group', scopeKey: 'north', scopeLabel: 'North' }),
      overviewKey: { scope: 'group', groupKey: 'north' },
      visibilityReport: visibilityReportResponse({ mode: 'advanced', scope: 'group', scopeKey: 'north', scopeLabel: 'North' }),
      competitorLandscape: competitorLandscapeResponse({
        scope: { kind: 'group', groupKey: 'north' },
        pinnedDomain: 'north-pin.example',
        observedDomain: 'north-rival.example',
      }),
      competitorLandscapeKey: { groupKey: 'north' },
    },
  )

  expect(html).toContain('north-pin.example')
  expect(html).not.toContain('pinned.example')
})

test('a query class in the URL selects that class on first paint', async () => {
  const html = await renderAt(
    '/projects/project_citypoint?queryClass=branded',
    undefined,
    {
      plan: measurementPlanV2Response(2),
      overview: measurementOverviewResponse({ queryClass: 'branded' }),
      overviewKey: { queryClass: 'branded' },
      competitorLandscape: competitorLandscapeResponse({
        scope: { kind: 'all-markets' },
        pinnedDomain: 'branded-market-pin.example',
        observedDomain: 'branded-market-rival.example',
      }),
      competitorLandscapeKey: { scope: 'all-markets', queryClass: 'branded' },
      visibilityReport: visibilityReportResponse({ mode: 'advanced', queryClass: 'branded' }),
    },
  )

  const doc = new DOMParser().parseFromString(html, 'text/html')
  const checked = doc.querySelector('[role="radiogroup"][aria-label="Query type"] [aria-checked="true"]')
  expect(checked?.textContent).toBe('Branded')
  expect(html).toContain('branded-market-pin.example')
})

test('competitor history loads on mount and follows the normalized and selected query classes', async () => {
  const observed: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`
    observed.push(path)

    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/queries')) return jsonResponse([])
    if (path.endsWith('/measurement-plan')) return jsonResponse(measurementPlanV2Response(4))
    if (path.endsWith('/measurement-setup')) return jsonResponse(activeMeasurementSetupResponse(4))
    if (url.pathname.endsWith('/notes')) return jsonResponse({ notes: [] })
    if (url.pathname.endsWith('/visibility-report')) {
      const queryClass = url.searchParams.get('queryClass') === 'branded' ? 'branded' as const : 'non-brand' as const
      return jsonResponse(visibilityReportResponse({ mode: 'advanced', queryClass }))
    }
    if (url.pathname.endsWith('/analytics/competitors')) {
      const requested = url.searchParams.get('queryClass')
      const queryClass = requested === 'branded' || requested === 'non-brand' ? requested : 'all'
      const response = competitorLandscapeResponse({
        scope: { kind: 'all-markets' },
        pinnedDomain: `${queryClass}-pin.example`,
        observedDomain: `${queryClass}-rival.example`,
      })
      return jsonResponse({
        ...response,
        filters: { ...response.filters, queryClass },
      })
    }
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  await page.findByRole('region', { name: 'Brands' })
  const brands = () => within(page.getByRole('region', { name: 'Brands' })).getByRole('list')
  const requests = () => observed.filter(path => path.includes('/analytics/competitors?'))
    .map(path => new URL(path, window.location.origin).searchParams)
  expect(await waitForState(() => within(brands()).getByTitle('non-brand-pin.example'))).toBeTruthy()
  expect(requests().some(params => params.get('queryClass') === 'non-brand')).toBe(true)
  expect(within(brands()).queryByTitle('all-pin.example')).toBeNull()

  fireEvent.click(within(page.getByLabelText('Query type')).getByRole('radio', { name: 'Branded' }))

  expect(await waitForState(() => within(brands()).getByTitle('branded-pin.example'))).toBeTruthy()
  expect(requests().some(params => params.get('queryClass') === 'branded')).toBe(true)
  expect(within(brands()).queryByTitle('non-brand-pin.example')).toBeNull()
  expect(router.state.location.search).toMatchObject({ queryClass: 'branded' })
})

test.each([
  ['also one that only an older plan tracked', () => jsonResponse(competitorLandscapeResponse({ scope: { kind: 'all-markets' } })), ['Pinned operator', 'Observed rival']],
  // The plan has a name for one of them. Setup filled in the address of the other.
  ['as the plan does while the competitor results cannot be read', () => undefined, ['The Pinned', 'observed.example']],
])('an Advanced check names every competitor it measured, %s', async (_, landscape, names) => {
  const rate = { numerator: 1, denominator: 1, rate: 1 }
  const report = visibilityReportResponse({ mode: 'advanced' })
  report.populations[0]!.competitors = ['pinned.example', 'observed.example'].map(domain => ({ domain, answerCount: 1, mentionCoverage: rate, citationCoverage: rate }))
  const plan = measurementPlanV2Response(4)
  plan.active.plan.groups[0]!.competitors = [['pinned', 'The Pinned'], ['observed', 'observed']].map(([key, label]) => ({ stableKey: key!, domain: `${key}.example`, label: label!, aliases: [] }))
  const { page, queryClient } = await renderScopeRoute('/projects/project_citypoint', (url) => {
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse(plan)
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse(activeMeasurementSetupResponse(4))
    if (url.pathname.endsWith('/visibility-report')) return jsonResponse(report)
    if (url.pathname.endsWith('/analytics/competitors')) return landscape()
    return undefined
  })
  onTestFinished(() => queryClient.clear())
  for (const name of names) {
    expect(await waitForState(() => within(page.getByRole('region', { name: 'Brands' })).getByText(name))).toBeTruthy()
  }
})

test('a stale group key fails closed instead of silently broadening to the whole site', async () => {
  const observed: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`
    observed.push(path)
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/measurement-plan')) return jsonResponse(measurementPlanV2Response(2))
    if (url.pathname.endsWith('/visibility-report')) {
      return jsonResponse({ code: 'VISIBILITY_SCOPE_NOT_FOUND', message: 'That group no longer exists.' }, 400)
    }
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, {
    initialEntries: ['/projects/project_citypoint?measurementScope=group&measurementScopeKey=deleted-market'],
  })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(await page.findByRole('heading', { name: 'AI visibility unavailable' })).toBeTruthy()
  // A failure without retired-scope details is the workspace alert's to retry;
  // the context row adds nothing.
  expect(page.getByRole('button', { name: 'Retry' })).toBeTruthy()
  expect(page.queryByRole('button', { name: VISIBILITY_SCOPE_RECOVERY_COPY.showWholeSite })).toBeNull()
  expect(page.container.querySelector('.project-context-row')).not.toBeNull()
  expect(page.container.querySelector('.project-context-row .project-context-scope')).toBeNull()
  const staleRequest = observed.find(path => path.includes('/visibility-report?'))
  expect(staleRequest).toContain('scope=group')
  expect(staleRequest).toContain('scopeKey=deleted-market')
  expect(observed.some(path => path.includes('/visibility-report?scope=project'))).toBe(false)
})
