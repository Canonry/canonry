import { waitForState } from './wait-for-state.js'
import React from 'react'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import {
  getApiV1ProjectsByNameVisibilityReportQueryKey,
  getApiV1ProjectsByNameMeasurementPlanQueryKey,
  getApiV1ProjectsByNameMeasurementSetupQueryKey,
  getApiV1ProjectsByNameQueriesQueryKey,
  getApiV1ProjectsByNameQueryTrackingQueryKey,
} from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../src/api.js'
import { QueriesSection } from '../src/components/project/DiscoverySection.js'
import { RESEARCH_COPY } from '../src/components/project/ResearchQueriesSection.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { getToasts, resetToasts } from '../src/lib/toast-store.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
})

const workspaceVersion = `qtw_${'a'.repeat(64)}`
const previewToken = `qtp_${'b'.repeat(64)}`
const checksum = 'c'.repeat(64)

const context = {
  providers: ['openai'],
  models: { openai: 'gpt-5' },
  location: { label: 'New York', city: 'New York', region: 'NY', country: 'US' },
}

const active = { revision: 4, compiledChecksum: checksum }
const selectedContext = { providers: ['openai'], models: { openai: 'gpt-5' }, location: 'New York' }

/** A query saved before sources were recorded has none. */
type TrackedProvenance = { source: string; sourceId: string | null; capturedAt: string } | null

function workspace() {
  return {
    mode: 'advanced',
    workspaceVersion,
    active: active as typeof active | null,
    defaultContexts: [context],
    targets: [{ stableKey: 'acme', label: 'Acme' }],
    groups: [{ stableKey: 'north-east', label: 'North East', targetKeys: ['acme'] }],
    markets: [{ stableKey: 'new-york', label: 'New York', usageEdges: [{ executionNodeKey: 'node-acme', targetKey: 'acme', queryId: 'query-acme' }] }],
    tracked: [
      {
        queryId: 'query-acme',
        queryText: 'Acme pricing',
        normalizedText: 'acme pricing',
        provenance: { source: 'manual', sourceId: null, capturedAt: '2026-09-04T12:00:00.000Z' } as TrackedProvenance,
        state: 'tracked', lastMeasuredAt: '2026-09-04T12:10:00.000Z',
        assignments: [{
          targetKey: 'acme', groupKeys: ['north-east'], marketKeys: ['new-york'],
          queryClass: 'branded', classificationSource: 'frozen', contexts: [context],
        }],
      },
      {
        queryId: 'query-category',
        queryText: 'Best AEO platform',
        normalizedText: 'best aeo platform',
        provenance: { source: 'research', sourceId: 'research-query-1', capturedAt: '2026-09-04T12:00:00.000Z' } as TrackedProvenance,
        state: 'awaiting-sweep', lastMeasuredAt: null,
        assignments: [{
          targetKey: 'acme', groupKeys: [], marketKeys: [],
          queryClass: 'non-brand', classificationSource: 'server', contexts: [context],
        }],
      },
    ],
    savedSources: {
      research: [{ researchRunId: 'research-run-1', researchRunQueryId: 'research-query-1', queryText: 'How do teams compare AEO platforms?', createdAt: '2026-09-04T11:00:00.000Z' }],
      discovery: [{ discoverySessionId: 'discovery-session-1', discoveryProbeId: 'discovery-probe-1', queryText: 'What does Acme cost?', createdAt: '2026-09-04T10:00:00.000Z' }],
    },
  }
}

function preview(overrides: Record<string, unknown> = {}) {
  return {
    mode: 'advanced', workspaceVersion, previewToken, reviewedAt: '2026-09-04T12:15:00.000Z', active, tracked: workspace().tracked,
    diff: { added: [], removed: [], reused: [], unchanged: [], noOp: false },
    workload: {
      existingNodes: 2, existingProviderCalls: 2,
      nextSweepNodes: 3, nextSweepProviderCalls: 3,
      addedNodes: 1, addedProviderCalls: 1,
      removedNodes: 0, removedProviderCalls: 0,
    },
    ...overrides,
  }
}

function renderWorkspace(props: Partial<React.ComponentProps<typeof QueriesSection>> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const base = {
    projectName: 'demo',
    queryWorkspace: 'tracked' as const,
    onQueryWorkspaceChange: vi.fn(),
    researchMode: 'find' as const,
    onResearchModeChange: vi.fn(),
    selection: { measurementScope: 'project' as const, queryClass: 'all' as const },
    onSelectionChange: vi.fn(),
    onTrackingQueryIdChange: vi.fn(),
  }
  const all = { ...base, ...props }
  render(<QueryClientProvider client={queryClient}><QueriesSection {...all} /></QueryClientProvider>)
  return { ...all, queryClient }
}

function renderViewerWorkspace(props: Partial<React.ComponentProps<typeof QueriesSection>> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const all = {
    projectName: 'demo',
    queryWorkspace: 'tracked' as const,
    researchMode: 'find' as const,
    selection: { measurementScope: 'project' as const, queryClass: 'all' as const },
    ...props,
  }
  render(
    <AccountProvider account={{ name: 'viewer', role: 'viewer' }}>
      <QueryClientProvider client={queryClient}><QueriesSection {...all} /></QueryClientProvider>
    </AccountProvider>,
  )
  return all
}

test('omits the Research workspace for a viewer when paid research is not enabled', async () => {
  installWorkspaceApi()
  renderViewerWorkspace()

  await screen.findByText('Acme pricing')
  expect(screen.queryByRole('tab', { name: 'Research' })).toBeNull()
})

test('gives an opted-in viewer the direct query test without exposing discovery or settings', async () => {
  ;(window as unknown as { __CANONRY_CONFIG__: unknown }).__CANONRY_CONFIG__ = {
    research: { allowViewers: true, viewerDailyRunLimit: 7 },
  }
  const requests: Array<{ path: string; method: string; body?: unknown }> = []
  const project = {
    id: 'project_demo', name: 'demo', canonicalDomain: 'demo.example', ownedDomains: ['demo.example'], aliases: [],
    country: 'US', language: 'en', tags: [], labels: {}, providers: ['openai'], providerModels: {},
    locations: [], defaultLocation: null, autoExtractBacklinks: false, configSource: 'api', configRevision: 1,
  }
  const restore = mockFetch((url, init) => {
    const path = new URL(url).pathname
    const method = init?.method ?? 'GET'
    requests.push({ path, method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
    if (path === '/api/v1/projects/demo') return jsonResponse(project)
    if (path === '/api/v1/projects/demo/query-tracking' && method === 'GET') return jsonResponse({ mode: 'simple', workspaceVersion: 'qtw_viewer', active: null, targets: [], groups: [], markets: [], tracked: [], savedSources: { research: [], discovery: [] }, defaultContexts: [] })
    if (path === '/api/v1/projects/demo/research/runs' && method === 'GET') return jsonResponse({ runs: [], providers: [
      { name: 'openai', displayName: 'OpenAI', modelConfigurable: true, defaultModel: 'gpt-5-mini', knownModels: [{ id: 'gpt-5-mini', displayName: 'GPT-5 mini' }, { id: 'gpt-5', displayName: 'GPT-5' }] },
      { name: 'gemini', displayName: 'Gemini', modelConfigurable: true, defaultModel: 'gemini-2.5-flash', knownModels: [{ id: 'gemini-2.5-flash', displayName: 'Gemini Flash' }] },
    ] })
    if (path === '/api/v1/projects/demo/research/batches' && method === 'POST') {
      return jsonResponse({ runs: [{
        id: 'research-1', projectId: project.id, status: 'queued', provider: 'openai', requestedModel: null,
        resolvedModel: 'gpt-5-mini', location: null, totalQueries: 1, completedQueries: 0, failedQueries: 0,
        error: null, initiatedBy: { kind: 'user', id: 'viewer-user', name: 'viewer', role: 'viewer' },
        startedAt: null, finishedAt: null, createdAt: '2026-09-08T12:00:00.000Z', queries: [],
      }] }, 202)
    }
    throw new Error(`Unexpected fetch: ${method} ${path}`)
  })
  onTestFinished(restore)
  renderViewerWorkspace({ queryWorkspace: 'research', researchMode: 'find' })

  expect(await screen.findByRole('heading', { name: 'Test queries' })).toBeTruthy()
  expect(screen.queryByRole('tab', { name: 'Find queries' })).toBeNull()
  expect(await screen.findByLabelText('Answer engine')).toBeTruthy()
  expect((screen.getByRole('button', { name: RESEARCH_COPY.runAction }) as HTMLButtonElement).disabled).toBe(true)
  expect((await screen.findByRole('option', { name: `${RESEARCH_COPY.inheritedModel} · GPT-5 Mini` }) as HTMLOptionElement).selected).toBe(true)
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'gpt-5' } })
  fireEvent.change(screen.getByLabelText('Answer engine'), { target: { value: 'gemini' } })
  expect((await screen.findByRole('option', { name: `${RESEARCH_COPY.inheritedModel} · Gemini 2.5 Flash` }) as HTMLOptionElement).selected).toBe(true)

  fireEvent.change(screen.getByRole('textbox', { name: 'Queries' }), { target: { value: 'Which AEO platform fits an agency?' } })
  const run = screen.getByRole('button', { name: RESEARCH_COPY.runAction }) as HTMLButtonElement
  await waitFor(() => expect(run.disabled).toBe(false))
  fireEvent.click(run)
  await waitForState(() => expect(requests.some(request => request.method === 'POST')).toBe(true))
  expect(requests.find(request => request.method === 'POST')?.body).toMatchObject({
    runs: [{ queries: ['Which AEO platform fits an agency?'], location: null }],
  })
  expect(requests.find(request => request.method === 'POST')?.body).toMatchObject({ runs: [{ provider: 'gemini', model: 'gemini-2.5-flash' }] })
  expect(requests.some(request => request.path === '/api/v1/settings')).toBe(false)
  expect(screen.queryByRole('button', { name: 'Review for tracking' })).toBeNull()
})

function installWorkspaceApi(
  onRequest?: (path: string, body: unknown, method: string, url: URL) => Response | Promise<Response>,
  templates: unknown[] = [],
  workspaceResponse = workspace(),
) {
  const restore = mockFetch((url, init) => {
    const path = new URL(url).pathname
    const method = init?.method ?? 'GET'
    if (path === '/api/v1/projects/demo/query-tracking' && method === 'GET') return jsonResponse(workspaceResponse)
    if (path === '/api/v1/projects/demo/measurement-query-templates' && method === 'GET') return jsonResponse({ templates })
    // A Simple workspace also reads its topics; these projects have none.
    if (path === '/api/v1/projects/demo/topics' && method === 'GET') return jsonResponse({ project: 'demo', topics: [], unassigned: [] })
    if (onRequest) return onRequest(path, init?.body ? JSON.parse(String(init.body)) : undefined, method, new URL(url))
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restore)
}

test.each(['simple', 'advanced'] as const)('pairs only matching saved %s observations and keeps the requested model and sources with their own answer', async mode => {
  const advanced = mode === 'advanced'
  const data = workspace()
  data.mode = mode
  if (!advanced) {
    data.active = null
    for (const row of data.tracked) row.assignments = []
  }
  const runs = ['first', 'other-context', 'older-plan', 'latest', 'probe'].map((id, index) => ({
    id, projectId: 'project-demo', kind: 'answer-visibility', status: 'completed',
    trigger: id === 'probe' ? 'probe' : 'manual', createdAt: `2026-09-0${index + 1}T14:00:00Z`,
    ...(advanced ? { measurementPlanVersionId: id === 'older-plan' ? 'plan-3' : 'plan-4' } : {}),
  }))
  const olderPlanPreviewKeys: string[] = []
  const requests: string[] = []
  installWorkspaceApi((path, _body, method, url) => {
    requests.push(`${method} ${path}`)
    if (path.endsWith('/runs')) return jsonResponse(runs)
    const run = runs.find(candidate => candidate.id === (url.searchParams.get('runId') ?? path.split('/').pop()))!
    const latest = run.id === 'latest'
    const other = run.id === 'other-context'
    const answerId = `snapshot-${run.id}`
    const queryKey = advanced ? other ? 'query-acme:alternate' : 'query-acme:ny' : 'query-acme'
    const provider = 'openai'
    if (path.endsWith('/visibility-report')) {
      const previewKey = url.searchParams.get('queryKey')
      const olderPlan = advanced && run.id === 'older-plan'
      if (olderPlan && previewKey) olderPlanPreviewKeys.push(previewKey)
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        mode, scope: advanced ? 'property' : 'project', queryClass: advanced ? 'branded' : 'all',
        ...(advanced && !previewKey ? { queryId: 'query-acme' } : { queryKey }),
        ...(advanced ? { scopeKey: 'acme' } : {}),
      })
      // Two distinct failure cases. The older plan detail is stale, while
      // the first run detail has the right revision but the wrong market.
      const measuredRevision = !advanced ? null : olderPlan ? previewKey ? 2 : 3 : 4
      const marketKeys = !advanced ? [] : run.id === 'first' && previewKey ? ['different-market'] : ['ny']
      const query = { queryId: 'query-acme', queryKey, sourceSnapshotIds: [answerId], marketKeys }
      const answer = {
        answerId, queryKey, provider, query: 'Acme pricing', runId: run.id, createdAt: run.createdAt,
        location: other && !advanced ? 'Boston' : 'New York', targetKeys: [advanced ? 'acme' : 'project'],
        model: !advanced && run.id === 'older-plan' ? null : latest ? 'gpt-5-2026-09-03' : 'gpt-4.1', mentioned: latest,
        ...(other ? { cited: null, citationUnavailableReason: 'citation-not-measured' } : { cited: !latest }),
        answerText: previewKey ? `Recorded excerpt for ${run.id}` : null,
        sources: other ? [] : [`https://example.org/${run.id}`],
      }
      const includeBoston = olderPlan && !previewKey
      return jsonResponse({
        selection: { mode, run: { id: run.id }, measurement: { state: 'measured', measuredRevision }, availability: { state: 'available' } },
        scopeOptions: [{ kind: 'property', id: 'acme', label: 'Acme North' }, { kind: 'market', id: 'ny', label: 'US buyers' }],
        populations: [{
          queryClass: 'branded',
          queries: { items: includeBoston ? [query, { ...query, queryKey: 'query-acme:bos', sourceSnapshotIds: ['snapshot-bos'] }] : [query] },
          evidence: { items: includeBoston ? [answer, { ...answer, answerId: 'snapshot-bos', queryKey: 'query-acme:bos', location: 'Boston' }] : [answer] },
        }],
      })
    }
    return jsonResponse({ ...run, snapshots: [
      { id: 'another-answer', runId: run.id, provider, answerText: 'Another query in this run' },
      { id: answerId, runId: run.id, provider, model: latest ? 'gpt-5' : 'gpt-4.1', answerText: latest ? 'Acme has new pricing.' : 'See the earlier price list.',
        ...(!latest && {
          captureStatus: 'partial', sourceCount: 2, resolvedCount: 1,
          citedUrls: ['https://example.org/first'], citedDomains: ['example.org', 'acme.example'],
          groundingSources: [
            { uri: 'https://example.org/first', title: 'Pricing comparison' },
            { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/unresolved', title: 'Acme pricing guide' },
          ],
        }),
      },
    ] })
  }, [], data)
  renderViewerWorkspace({ selection: advanced
    ? { measurementScope: 'property', measurementScopeKey: 'acme', queryClass: 'branded' }
    : { measurementScope: 'project', queryClass: 'non-brand' } })
  const opener = await screen.findByRole('button', { name: 'View history for Acme pricing' })
  expect(opener.textContent).toBe('Acme pricing')
  expect(requests).toEqual([])
  fireEvent.click(opener)
  const dialog = within(await screen.findByRole('dialog', { name: 'Query history' }))
  const row = (await dialog.findByText('gpt-5-2026-09-03')).closest('tr')!
  expect(await within(row).findByText('Recorded excerpt for latest')).toBeTruthy()
  const table = within(dialog.getByRole('table', { name: 'Saved observations' }))
  const columns = table.getAllByRole('columnheader')
  const signal = (tr: Element, label: string) => tr.children[columns.indexOf(table.getByRole('columnheader', { name: label }))]!
  expect(within(signal(row, 'Mentioned') as HTMLElement).getByText('Yes')).toBeTruthy()
  expect(within(signal(row, 'Cited') as HTMLElement).getByText('No')).toBeTruthy()
  const skipped = (await dialog.findByText('Recorded excerpt for other-context')).closest('tr')!
  expect(signal(skipped, 'Cited').textContent).toContain('Not measured')
  if (advanced) {
    const locations = dialog.getByRole('combobox', { name: 'Filter by saved scope and location' })
    const newYork = within(locations).getByRole('option', { name: /Acme North · Market · US buyers · Requested location · New York/ }) as HTMLOptionElement
    expect(table.getByText(/Requested location · Boston/)).toBeTruthy()
    expect(olderPlanPreviewKeys).toEqual([])
    fireEvent.change(locations, { target: { value: newYork.value } })
    await waitFor(() => expect(olderPlanPreviewKeys).toEqual(['query-acme:ny']))
    expect(table.queryByText(/Requested location · Boston/)).toBeNull()
    await waitFor(() => expect(table.getAllByText('Preview unavailable')).toHaveLength(2))
    expect(table.queryByText('Recorded excerpt for older-plan')).toBeNull()
    expect(table.queryByText('Recorded excerpt for first')).toBeNull()
    expect(table.getByText('Recorded excerpt for latest')).toBeTruthy()
  }
  const models = dialog.getByRole('combobox', { name: 'Filter by engine and served model' }) as HTMLSelectElement
  const latestModel = within(models).getByRole('option', { name: /gpt-5-2026-09-03/ }) as HTMLOptionElement
  fireEvent.change(models, { target: { value: latestModel.value } })
  expect(table.queryByText('Recorded excerpt for other-context')).toBeNull()
  expect(table.getByText('Recorded excerpt for latest')).toBeTruthy()
  expect(requests.some(path => path.startsWith('GET /api/v1/runs/'))).toBe(false)
  fireEvent.click(within(row).getByRole('button', { name: 'View answer' }))
  expect(await dialog.findByText('Acme has new pricing.')).toBeTruthy()
  const select = await dialog.findByRole('combobox', { name: 'Compare models' }) as HTMLSelectElement
  expect(select.options).toHaveLength(2)
  fireEvent.change(select, { target: { value: select.options[1].value } })
  const before = (await dialog.findByText('See the earlier price list.')).closest('article')!
  const after = dialog.getByText('Acme has new pricing.').closest('article')!
  expect(within(before).getByRole('link').getAttribute('href')).toBe('https://example.org/first')
  expect(within(after).getByRole('link').getAttribute('href')).toBe('https://example.org/latest')
  expect(before.textContent).toContain('1 of 2 source links resolved')
  expect(before.textContent).toContain('acme.example')
  expect(before.textContent).toContain('Acme pricing guide')
  expect(after.textContent).not.toContain('source links resolved')
  expect(before.textContent).toContain('Not mentioned')
  expect(after.textContent).toContain('Requested model · gpt-5')
  expect(after.textContent).toContain('Served model · gpt-5-2026-09-03')
  expect(dialog.queryByText('Another query in this run')).toBeNull()
  expect(requests.filter(path => path.endsWith('/visibility-report'))).toHaveLength(advanced ? 8 : 4)
  expect(requests.filter(path => path.startsWith('GET /api/v1/runs/'))).toEqual(['GET /api/v1/runs/latest', 'GET /api/v1/runs/first'])
  fireEvent.click(dialog.getByRole('button', { name: 'Close query history' }))
  await waitFor(() => expect(document.activeElement).toBe(opener))
})

function chooseContext(location = 'New York') {
  const control = screen.getByLabelText('Location and engines') as HTMLSelectElement
  const details = control.closest('details')
  if (details && !details.open) fireEvent.click(details.querySelector('summary')!)
  const option = [...control.options].find(candidate => candidate.text.includes(location))
  if (!option) throw new Error(`No ${location} context option was rendered`)
  fireEvent.change(control, { target: { value: option.value } })
}

function installScrollSpy() {
  const scrollIntoView = vi.fn()
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
  onTestFinished(() => {
    if (descriptor) Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor)
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
  })
  return scrollIntoView
}

test('leaves no destination after the last Property is unticked and requires an explicit Every Property choice', async () => {
  const requests: unknown[] = []
  installWorkspaceApi((path, body) => {
    if (path.endsWith('/query-tracking/preview')) {
      requests.push(body)
      return jsonResponse(preview())
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace({ selection: { measurementScope: 'property', measurementScopeKey: 'acme', queryClass: 'all' } })
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  fireEvent.change(screen.getByLabelText('Query'), { target: { value: 'How does Acme compare?' } })
  chooseContext()
  const review = screen.getByRole('button', { name: 'Review changes' })
  fireEvent.click(screen.getByRole('button', { name: 'Change what this query is checked for' }))
  const everyProperty = screen.getByRole('checkbox', { name: 'Every Property (1)' })
  // The button that opened the choices is gone, so the first of them has the focus.
  expect(document.activeElement).toBe(everyProperty)
  fireEvent.click(screen.getByRole('checkbox', { name: 'Acme' }))
  expect(everyProperty).toHaveProperty('checked', false)
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(review)
  expect(screen.getByRole('alert').textContent).toBe('Tick at least one Property, group or market.')
  expect(document.activeElement).toBe(everyProperty)
  expect(requests).toEqual([])

  fireEvent.click(everyProperty)
  expect(screen.queryByRole('alert')).toBeNull()
  // Every Property says it all, so the single ones are put away.
  expect(screen.queryByRole('checkbox', { name: 'Acme' })).toBeNull()
  fireEvent.click(review)
  await screen.findByRole('heading', { name: 'Confirm tracked query changes' })
  expect(requests).toEqual([{
    expectedWorkspaceVersion: workspaceVersion,
    additions: [{ input: { source: 'manual', text: 'How does Acme compare?' }, audience: { targetKeys: ['acme'] }, contexts: [selectedContext] }],
    removals: [],
  }])
})

test('names what is missing at its field, and only once someone asks for a review', async () => {
  const requests: unknown[] = []
  installWorkspaceApi((path, body) => {
    requests.push({ path, body })
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace()
  await screen.findByText('Acme pricing')
  const add = screen.getByRole('button', { name: 'Add query' })
  fireEvent.click(add)

  const checkFor = screen.getByRole('group', { name: 'Check for' })
  expect(within(checkFor).getAllByRole('checkbox')).toHaveLength(4)
  for (const name of ['Every Property (1)', 'Acme', 'North East (1)', 'New York (1)']) {
    expect(within(checkFor).getByRole('checkbox', { name })).toHaveProperty('checked', false)
  }
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getAllByRole('button', { name: 'Cancel' })).toHaveLength(1)

  const review = screen.getByRole('button', { name: 'Review changes' })
  const alerts = () => screen.queryAllByRole('alert').map(alert => alert.textContent)
  fireEvent.click(review)
  expect(alerts()).toEqual(['Write a query.', 'Tick at least one Property, group or market.', 'Choose a location and engines.'])
  expect(document.activeElement).toBe(screen.getByLabelText('Query'))

  // Each line goes once its field is filled, and the next review starts at the first one left.
  fireEvent.change(screen.getByLabelText('Query'), { target: { value: 'How does Acme compare?' } })
  chooseContext()
  expect(alerts()).toEqual(['Tick at least one Property, group or market.'])
  fireEvent.click(review)
  expect(document.activeElement).toBe(within(checkFor).getByRole('checkbox', { name: 'Every Property (1)' }))
  expect(requests).toEqual([])

  // The button above the list leads back to the open form and what is typed in it.
  fireEvent.click(add)
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Add query' }))
  expect(screen.getByLabelText('Query')).toHaveProperty('value', 'How does Acme compare?')

  // A form that is opened again starts without them.
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(add)
  expect(alerts()).toEqual([])
})

test('sends Every Property as the explicit list of every Property key', async () => {
  const data = workspace()
  data.targets.push({ stableKey: 'beta', label: 'Beta' }, { stableKey: 'gamma', label: 'Gamma' })
  let previewBody: unknown
  installWorkspaceApi((path, body) => {
    if (path === '/api/v1/projects/demo/query-tracking/preview') {
      previewBody = body
      return jsonResponse(preview())
    }
    throw new Error(`Unexpected fetch: ${path}`)
  }, [], data)
  renderWorkspace()
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  fireEvent.change(screen.getByLabelText('Query'), { target: { value: 'Which platform fits our team?' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Every Property (3)' }))
  chooseContext()
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))

  await screen.findByRole('heading', { name: 'Confirm tracked query changes' })
  expect(previewBody).toEqual({
    expectedWorkspaceVersion: workspaceVersion,
    additions: [{
      input: { source: 'manual', text: 'Which platform fits our team?' },
      audience: { targetKeys: ['acme', 'beta', 'gamma'] },
      contexts: [selectedContext],
    }],
    removals: [],
  })
})

test.each([
  ['property', 'acme', 'Acme', { targetKeys: ['acme'] }],
  ['group', 'north-east', 'North East (1)', { groupKeys: ['north-east'] }],
  ['market', 'new-york', 'New York (1)', { marketKeys: ['new-york'] }],
] as const)('pre-ticks only the selected %s when Add opens from its view', async (scope, key, checkbox, audience) => {
  let previewBody: unknown
  installWorkspaceApi((path, body) => {
    if (path === '/api/v1/projects/demo/query-tracking/preview') {
      previewBody = body
      return jsonResponse(preview())
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace({ selection: { measurementScope: scope, measurementScopeKey: key, queryClass: 'all' } })
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  fireEvent.change(screen.getByLabelText('Query'), { target: { value: 'Which platform fits our team?' } })
  const change = screen.queryByRole('button', { name: 'Change what this query is checked for' })
  if (change) fireEvent.click(change)

  const checkFor = screen.getByRole('group', { name: 'Check for' })
  for (const name of ['Every Property (1)', 'Acme', 'North East (1)', 'New York (1)']) {
    expect(within(checkFor).getByRole('checkbox', { name })).toHaveProperty('checked', name === checkbox)
  }
  if (scope !== 'market') chooseContext()
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))

  await screen.findByRole('heading', { name: 'Confirm tracked query changes' })
  expect(previewBody).toEqual({
    expectedWorkspaceVersion: workspaceVersion,
    additions: [{
      input: { source: 'manual', text: 'Which platform fits our team?' },
      audience,
      ...(scope === 'market' ? {} : { contexts: [selectedContext] }),
    }],
    removals: [],
  })
})

test('starts with the question, preserves written text, and keeps required measurement controls outside optional options', async () => {
  installWorkspaceApi()
  renderWorkspace()
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  const text = screen.getByLabelText('Query')
  const source = screen.getByLabelText('Query source')
  expect(text.compareDocumentPosition(source) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.getByRole('option', { name: 'Write a query' })).toBeTruthy()
  fireEvent.change(text, { target: { value: 'Which platform fits our team?' } })
  fireEvent.change(source, { target: { value: 'research' } })
  fireEvent.change(source, { target: { value: 'manual' } })
  expect((screen.getByLabelText('Query') as HTMLTextAreaElement).value).toBe('Which platform fits our team?')
  const options = screen.getByLabelText('Classification').closest('details')!
  expect(options).not.toBeNull()
  expect(options.open).toBe(false)
  expect(screen.getByText('Measurement options', { selector: 'summary' })).toBeTruthy()
  expect(screen.getByLabelText('Location and engines').closest('details')).toBeNull()
})

test('opens Property Add with a compact destination and expands assignments only on Change', async () => {
  const data = workspace()
  data.targets.push(...Array.from({ length: 224 }, (_, index) => ({ stableKey: `property-${index}`, label: `Property ${index}` })))
  installWorkspaceApi(undefined, [], data)
  renderWorkspace({ selection: { measurementScope: 'property', measurementScopeKey: 'acme', queryClass: 'all' } })
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  expect(within(screen.getByRole('group', { name: 'Check for' })).getByText('Acme')).toBeTruthy()
  expect(screen.queryByRole('checkbox', { name: 'Property 223' })).toBeNull()
  expect(screen.getByRole('combobox', { name: 'Location and engines' }).closest('details')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Change what this query is checked for' }))
  expect(screen.getByRole('checkbox', { name: 'Acme' })).toBeTruthy()
  // The list is as long as the portfolio, so it opens in parts and the search covers all of it.
  expect(screen.queryByRole('checkbox', { name: 'Property 223' })).toBeNull()
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find by name' }), { target: { value: 'Property 223' } })
  expect(screen.getByRole('checkbox', { name: 'Property 223' })).toBeTruthy()
  expect(screen.queryByRole('checkbox', { name: 'Acme' })).toBeNull()
})

test.each(['group', 'market'] as const)('keeps the selected %s kind in the removal caption and leaves the scope picker to the context row', async kind => {
  const data = workspace()
  data.groups[0]!.label = 'Metro Beta'
  data.markets[0]!.label = 'Metro Beta'
  installWorkspaceApi(undefined, [], data)
  renderWorkspace({ selection: { measurementScope: kind, measurementScopeKey: kind === 'group' ? 'north-east' : 'new-york', queryClass: 'all' } })
  await screen.findByText('Acme pricing')
  const kindLabel = kind === 'group' ? 'Group' : 'Market'
  expect(document.querySelector('.visibility-scope-trigger')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Remove Acme pricing' }))
  expect(screen.getByText(`Only assignments in Metro Beta · ${kindLabel} will be removed. Earlier results stay unchanged.`)).toBeTruthy()
})

test('distinguishes this property from shared assignments and deduplicates group and market names', async () => {
  const data = workspace()
  data.targets.push({ stableKey: 'beta', label: 'Beta' })
  data.groups[0]!.label = 'Metro Alpha'
  data.markets[0]!.label = 'Metro Alpha'
  data.tracked[0]!.assignments.push({ ...data.tracked[0]!.assignments[0]!, targetKey: 'beta', queryClass: 'non-brand' })
  installWorkspaceApi(undefined, [], data)
  renderWorkspace({ selection: { measurementScope: 'property', measurementScopeKey: 'acme', queryClass: 'all' } })
  const shared = (await screen.findByText('Acme pricing')).closest('tr')!
  expect(within(shared).getByText('This property · Shared with 1 other property')).toBeTruthy()
  expect(within(shared).getAllByText('Metro Alpha')).toHaveLength(1)
  fireEvent.click(within(shared).getByRole('button', { name: /Metro Alpha · Assigned relationships/ }))
  expect(screen.getByText('Acme · Groups: Metro Alpha · Markets: Metro Alpha')).toBeTruthy()
  expect(screen.queryByText(/Beta · Groups/)).toBeNull()
  const direct = screen.getByText('Best AEO platform').closest('tr')!
  expect(within(direct).getByText('This property only')).toBeTruthy()
  const filter = screen.getByRole('searchbox', { name: 'Filter tracked queries' })
  fireEvent.change(filter, { target: { value: 'Metro Alpha' } })
  expect(screen.getByText('Acme pricing')).toBeTruthy()
  expect(screen.queryByText('Best AEO platform')).toBeNull()
  fireEvent.change(filter, { target: { value: 'non-brand' } })
  expect(screen.getByText('Best AEO platform')).toBeTruthy()
  expect(screen.queryByText('Acme pricing')).toBeNull()
  // Beta shares this query, but is outside the current property selection.
  fireEvent.change(filter, { target: { value: 'Beta' } })
  expect(screen.queryByText('Acme pricing')).toBeNull()
})

test('shows only in-group properties and relationships for a shared query', async () => {
  const data = workspace()
  data.targets = [
    { stableKey: 'acme', label: 'Acme' },
    { stableKey: 'beta', label: 'Beta' },
    { stableKey: 'gamma', label: 'Gamma' },
    { stableKey: 'delta', label: 'Delta' },
  ]
  data.groups = [
    { stableKey: 'uptown', label: 'Uptown', targetKeys: ['acme', 'beta', 'gamma'] },
    { stableKey: 'downtown', label: 'Downtown', targetKeys: ['acme', 'delta'] },
  ]
  data.tracked[0]!.assignments = [
    { ...data.tracked[0]!.assignments[0]!, targetKey: 'acme', groupKeys: ['uptown', 'downtown'], marketKeys: [] },
    { ...data.tracked[0]!.assignments[0]!, targetKey: 'beta', groupKeys: ['uptown'], marketKeys: [] },
    { ...data.tracked[0]!.assignments[0]!, targetKey: 'gamma', groupKeys: ['uptown'], marketKeys: [] },
    { ...data.tracked[0]!.assignments[0]!, targetKey: 'delta', groupKeys: ['downtown'], marketKeys: [] },
  ]
  installWorkspaceApi(undefined, [], data)
  renderWorkspace({ selection: { measurementScope: 'group', measurementScopeKey: 'uptown', queryClass: 'all' } })

  const row = (await screen.findByText('Acme pricing')).closest('tr')!
  const scope = within(row).getByText('3 properties in this group · Shared with 1 other property')
  expect(screen.getByText('Queries belong to properties, so a shared query can also cover other groups.')).toBeTruthy()
  fireEvent.click(scope)
  const details = within(screen.getByText('Assigned relationships').closest('tr')!)
  expect(details.getByText('Acme · Groups: Uptown')).toBeTruthy()
  expect(details.getByText('Beta · Groups: Uptown')).toBeTruthy()
  expect(details.getByText('Gamma · Groups: Uptown')).toBeTruthy()
  expect(details.queryByText(/Delta/)).toBeNull()
  expect(details.queryByText(/Downtown/)).toBeNull()
})

const advancedResetNotice = 'After you publish, AI Visibility keeps showing the last check until the next check. Property pages and competitor results show no numbers until then. Past answers are kept.'
const sweepActiveMessage = 'A check is queued or running. Publish after it finishes.'
const removalDiff = { added: [], removed: [{ queryId: 'query-acme', queryText: 'Acme pricing', assignmentCount: 1 }], reused: [], unchanged: [], noOp: false }
const removalWorkload = { existingNodes: 2, existingProviderCalls: 2, nextSweepNodes: 1, nextSweepProviderCalls: 1, addedNodes: 0, addedProviderCalls: 0, removedNodes: 1, removedProviderCalls: 1 }
// The preview's `tracked` is the post-change state, so a whole-query removal drops the row.
const trackedAfterRemoval = workspace().tracked.filter(row => row.queryId !== 'query-acme')

async function reviewRemoval() {
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Acme pricing' }))
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  return screen.findByRole('heading', { name: /^(Confirm tracked query changes|No tracking changes)$/ })
}

test('focuses the preview outcome and shows the sweep workload under the heading', async () => {
  const scrollIntoView = installScrollSpy()
  installWorkspaceApi(path => {
    if (path.endsWith('/query-tracking/preview')) return jsonResponse(preview({ tracked: trackedAfterRemoval, diff: removalDiff, workload: removalWorkload }))
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace()
  const heading = await reviewRemoval()
  await waitFor(() => expect(document.activeElement).toBe(heading))
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
  // Visible under the heading, not folded into a disclosure.
  expect(screen.getByText('−1 query · +0 / −1 answers per check · next check asks 1').closest('details')).toBeNull()
  expect(screen.getByText(advancedResetNotice)).toBeTruthy()
})

test('keeps added and removed queries and answers separate in the workload line', async () => {
  const added = [
    { queryId: 'query-new-1', queryText: 'Acme hours', assignmentCount: 1 },
    { queryId: 'query-new-2', queryText: 'Acme parking', assignmentCount: 1 },
  ]
  installWorkspaceApi(path => {
    if (path.endsWith('/query-tracking/preview')) return jsonResponse(preview({
      tracked: trackedAfterRemoval,
      diff: { ...removalDiff, added },
      workload: { existingNodes: 1228, existingProviderCalls: 1228, nextSweepNodes: 1236, nextSweepProviderCalls: 1236, addedNodes: 12, addedProviderCalls: 12, removedNodes: 4, removedProviderCalls: 4 },
    }))
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace()
  await reviewRemoval()
  expect(screen.getByText('+2 queries · −1 query · +12 / −4 answers per check · next check asks 1,236')).toBeTruthy()
})

test('counts a location-scoped removal as answers, not as a query leaving tracking', async () => {
  let previewBody: unknown
  installWorkspaceApi((path, body) => {
    if (path.endsWith('/query-tracking/preview')) {
      previewBody = body
      // The server lists the query as removed while it stays tracked for its other assignments.
      return jsonResponse(preview({ diff: removalDiff, workload: removalWorkload }))
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace({ selection: { measurementScope: 'property', measurementScopeKey: 'acme', queryClass: 'all' } })
  await reviewRemoval()
  expect(previewBody).toEqual({ expectedWorkspaceVersion: workspaceVersion, additions: [], removals: [{ queryId: 'query-acme', audience: { targetKeys: ['acme'] } }] })
  expect(screen.getByText('+0 / −1 answers per check · next check asks 1')).toBeTruthy()
  expect(screen.queryByText(/−1 query/)).toBeNull()
})

test.each([
  { name: 'a simple preview', mode: 'simple', noOp: false, subcopy: 'Changes apply to future checks. Earlier results stay unchanged.' },
  { name: 'an advanced no-op preview', mode: 'advanced', noOp: true, subcopy: 'This request leaves tracking unchanged.' },
])('shows no reset notice for $name', async ({ mode, noOp, subcopy }) => {
  installWorkspaceApi(path => {
    if (path.endsWith('/query-tracking/preview')) return jsonResponse(preview({ mode, diff: noOp ? { ...removalDiff, removed: [], noOp } : removalDiff }))
    throw new Error(`Unexpected fetch: ${path}`)
  }, [], { ...workspace(), mode })
  renderWorkspace()
  await reviewRemoval()
  expect(screen.getByText(subcopy)).toBeTruthy()
  expect(screen.queryByText(advancedResetNotice)).toBeNull()
})

test.each([
  { name: 'an advanced commit', mode: 'advanced', committed: true, title: 'Tracked queries updated', detail: 'New numbers after the next check.' },
  { name: 'a simple commit', mode: 'simple', committed: true, title: 'Tracked queries updated', detail: undefined },
  { name: 'a no-op commit', mode: 'advanced', committed: false, title: 'No tracked-query change', detail: undefined },
])('names when new numbers arrive only after $name', async ({ mode, committed, title, detail }) => {
  resetToasts()
  onTestFinished(resetToasts)
  installWorkspaceApi(path => {
    if (path.endsWith('/query-tracking/preview')) return jsonResponse(preview({ mode, diff: removalDiff }))
    if (path.endsWith('/query-tracking/commit')) return jsonResponse({ committed, mode, workspaceVersion, reviewedAt: '2026-09-04T12:15:00.000Z', active, diff: removalDiff, workload: removalWorkload })
    throw new Error(`Unexpected fetch: ${path}`)
  }, [], { ...workspace(), mode })
  renderWorkspace()
  await reviewRemoval()
  fireEvent.click(screen.getByRole('button', { name: 'Confirm changes' }))
  await waitFor(() => expect(getToasts().map(toast => toast.title)).toEqual([title]))
  expect(getToasts()[0]!.detail).toBe(detail)
})

test.each(['simple', 'advanced'])('closes and resets a successful Add query in %s mode', async mode => {
  installWorkspaceApi(path => {
    if (path.endsWith('/query-tracking/preview')) return jsonResponse(preview({ mode }))
    if (path.endsWith('/query-tracking/commit')) return jsonResponse({ committed: true, mode, workspaceVersion, reviewedAt: '2026-09-04T12:15:00.000Z', active, diff: preview().diff, workload: preview().workload })
    throw new Error(`Unexpected fetch: ${path}`)
  }, [], { ...workspace(), mode, savedSources: { research: [], discovery: [] } })
  renderWorkspace({ selection: { measurementScope: mode === 'advanced' ? 'property' : 'project', measurementScopeKey: mode === 'advanced' ? 'acme' : undefined, queryClass: 'all' } })
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  fireEvent.change(screen.getByRole('textbox', { name: /^(Query|Question)$/ }), { target: { value: 'A new query' } })
  if (mode === 'advanced') chooseContext()
  const review = () => fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  review()
  await screen.findByRole('button', { name: 'Confirm changes' })
  // A change after the review takes it away: what is confirmed is what was reviewed.
  fireEvent.change(screen.getByRole('textbox', { name: /^(Query|Question)$/ }), { target: { value: 'Another new query' } })
  expect(screen.queryByRole('button', { name: 'Confirm changes' })).toBeNull()
  review()
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm changes' }))
  await waitFor(() => expect(screen.queryByRole('textbox', { name: /^(Query|Question)$/ })).toBeNull())
  const add = screen.getByRole('button', { name: 'Add query' })
  expect(document.activeElement).toBe(add)
  fireEvent.click(add)
  expect(screen.getByRole('textbox', { name: /^(Query|Question)$/ })).toHaveProperty('value', '')
})

test.each([true, false])('pauses Confirm while a sweep is queued or running (sweepActive=%s)', async (sweepActive) => {
  const commits: unknown[] = []
  installWorkspaceApi((path, body) => {
    if (path.endsWith('/query-tracking/preview')) return jsonResponse(preview({ diff: removalDiff, workload: removalWorkload }))
    if (path.endsWith('/query-tracking/commit')) {
      commits.push(body)
      return jsonResponse({ committed: true, mode: 'advanced', workspaceVersion, reviewedAt: '2026-09-04T12:15:00.000Z', active, diff: removalDiff, workload: removalWorkload })
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace({ publishGuard: { sweepActive } })
  await reviewRemoval()
  const confirm = screen.getByRole('button', { name: 'Confirm changes' }) as HTMLButtonElement
  expect(confirm.disabled).toBe(sweepActive)
  if (sweepActive) {
    expect(screen.getByRole('status').textContent).toBe(sweepActiveMessage)
    fireEvent.click(confirm)
    // A commit reaches fetch only after the mutation's async onMutate, so let a task pass before asserting none went out.
    await act(() => new Promise(resolve => setTimeout(resolve, 0)))
    expect(commits).toEqual([])
  } else {
    expect(screen.queryByText(sweepActiveMessage)).toBeNull()
    fireEvent.click(confirm)
    await waitForState(() => expect(commits).toHaveLength(1))
  }
})

test('clears the previous confirmation while a changed draft awaits a new preview', async () => {
  let requests = 0
  let finishPreview: ((response: Response) => void) | undefined
  installWorkspaceApi(path => {
    if (path.endsWith('/query-tracking/preview')) {
      requests += 1
      if (requests === 1) return jsonResponse(preview())
      return new Promise<Response>(resolve => { finishPreview = resolve })
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace()
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  fireEvent.change(screen.getByLabelText('Query'), { target: { value: 'New question' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Acme' }))
  chooseContext()
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  await screen.findByRole('heading', { name: 'Confirm tracked query changes' })

  fireEvent.change(screen.getByLabelText('Query'), { target: { value: 'Acme pricing' } })
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  await waitFor(() => expect(finishPreview).toBeTypeOf('function'))
  expect(screen.queryByRole('button', { name: 'Confirm changes' })).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Confirm tracked query changes' })).toBeNull()

  finishPreview!(jsonResponse(preview({ diff: { added: [], removed: [], reused: [], unchanged: [], noOp: true } })))
  const noOp = await screen.findByRole('heading', { name: 'No tracking changes' })
  expect(document.activeElement).toBe(noOp)
  expect(screen.getByRole('button', { name: 'Confirm changes' }).hasAttribute('disabled')).toBe(true)
})

test('renders a searchable tracked table, delegates the URL-owned workspace, and leaves scope to the context row', async () => {
  installWorkspaceApi()
  const props = renderWorkspace()

  expect(await screen.findByRole('heading', { name: 'Queries' })).toBeTruthy()
  expect(await screen.findByText('Acme pricing')).toBeTruthy()
  expect(screen.getByText('Best AEO platform')).toBeTruthy()
  expect(screen.queryByText('Measurement setup')).toBeNull()
  expect(screen.queryByText('Tracked basket')).toBeNull()
  expect(screen.queryByText('Versioned query assignments')).toBeNull()

  fireEvent.change(screen.getByRole('searchbox', { name: 'Filter tracked queries' }), { target: { value: 'pricing' } })
  expect(screen.getByText('Acme pricing')).toBeTruthy()
  expect(screen.queryByText('Best AEO platform')).toBeNull()

  expect(document.querySelector('.visibility-scope-trigger')).toBeNull()
  expect(screen.queryByRole('searchbox', { name: 'Search scopes' })).toBeNull()

  fireEvent.click(screen.getByRole('tab', { name: 'Research' }))
  expect(props.onQueryWorkspaceChange).toHaveBeenCalledWith('research')
})

test('filters tracked queries by the URL-owned query type and exposes each assignment relationship', async () => {
  installWorkspaceApi()
  const props = renderWorkspace({ selection: { measurementScope: 'project', queryClass: 'branded' } })

  await screen.findByText('Acme pricing')
  expect(screen.queryByText('Best AEO platform')).toBeNull()
  expect(screen.getByText('1 query')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Branded' }))
  const queryTypes = within(screen.getByRole('menu', { name: 'Query type' })).getAllByRole('menuitemradio')
  expect(queryTypes.map(choice => choice.textContent)).toEqual(['All query types', 'Non-brand', 'Branded', 'Unclassified'])
  expect(queryTypes.filter(choice => choice.getAttribute('aria-checked') === 'true').map(choice => choice.textContent)).toEqual(['Branded'])

  fireEvent.click(queryTypes[1]!)
  expect(props.onSelectionChange).toHaveBeenCalledWith({ queryClass: 'non-brand' })

  const row = screen.getByText('Acme pricing').closest('tr')!
  const table = within(row.closest('table')!)
  const headers = table.getAllByRole('columnheader')
  const cell = (name: string) => row.cells[headers.indexOf(table.getByRole('columnheader', { name }))]!
  expect(cell('Property').textContent).toBe('Acme')
  const scope = within(cell('Market')).getByRole('button', { name: /New York · Assigned relationships/, expanded: false })
  expect(table.queryByText(/Groups: North East/)).toBeNull()
  fireEvent.click(scope)
  const details = document.getElementById(scope.getAttribute('aria-controls')!)!
  expect(within(details).getByText('Acme · Groups: North East · Markets: New York')).toBeTruthy()
  expect(details.querySelector('td')?.colSpan).toBe(headers.length)
  fireEvent.click(scope)
  expect(table.queryByText(/Groups: North East/)).toBeNull()
})

test('lets measurement and action columns size to their contents inside the scrollable tracked table', async () => {
  installWorkspaceApi()
  renderWorkspace()

  await screen.findByText('Acme pricing')
  const table = screen.getByRole('table')
  expect(table.classList.contains('table-auto')).toBe(true)
  expect(table.classList.contains('measurement-responsive-table')).toBe(true)
  expect(table.classList.contains('table-fixed')).toBe(false)
  expect(table.querySelector('colgroup')).toBeNull()
  expect(table.parentElement?.classList.contains('overflow-x-auto')).toBe(true)

  for (const row of workspace().tracked) {
    const edit = screen.getByRole('button', { name: `Edit ${row.queryText}` })
    const remove = screen.getByRole('button', { name: `Remove ${row.queryText}` })
    const actionCell = edit.closest('td')!
    const measurementCell = actionCell.previousElementSibling!
    expect(remove.closest('td')).toBe(actionCell)
    expect(actionCell.classList.contains('whitespace-nowrap')).toBe(true)
    expect(actionCell.classList.contains('measurement-table-actions')).toBe(true)
    expect(measurementCell.classList.contains('whitespace-nowrap')).toBe(true)
    expect(edit.parentElement?.classList.contains('min-w-max')).toBe(true)
    expect(within(measurementCell as HTMLElement).getByText(row.state === 'tracked' ? 'Measured' : 'Awaiting check for current setup')).toBeTruthy()
    if (row.state === 'tracked' && row.lastMeasuredAt) expect(measurementCell.querySelector('time')?.dateTime).toBe(row.lastMeasuredAt)
  }
})

function workspaceInMode(mode: 'simple' | 'advanced') {
  const data = workspace()
  data.mode = mode
  if (mode === 'simple') {
    data.active = null
    data.tracked = data.tracked.map(row => ({ ...row, assignments: [] }))
  }
  return data
}

/** Each body row as [query, source], read under the table's own Source header. */
function sourceCells(table: HTMLElement): string[][] {
  const column = within(table).getAllByRole('columnheader').findIndex(header => header.textContent === 'Source')
  return within(table).getAllByRole('row').slice(1).map(row => [row.children[0]!.textContent ?? '', row.children[column]?.textContent ?? ''])
}

test.each(['simple', 'advanced'] as const)('leaves the Source column out in %s mode when no query in view has a recorded source', async mode => {
  const data = workspaceInMode(mode)
  data.tracked = data.tracked.map(row => ({ ...row, provenance: null }))
  installWorkspaceApi(undefined, [], data)
  renderWorkspace()

  const table = (await screen.findByText('Acme pricing')).closest('table')!
  expect(within(table).queryByRole('columnheader', { name: 'Source' })).toBeNull()
  expect(within(table).queryByText('Not recorded')).toBeNull()
  // Every row still has exactly the cells its header names.
  const columns = within(table).getAllByRole('columnheader').length
  expect(columns).toBe(mode === 'advanced' ? 6 : 3)
  for (const row of within(table).getAllByRole('row').slice(1)) expect(row.children).toHaveLength(columns)
})

test.each(['simple', 'advanced'] as const)('shows the Source column in %s mode once a query in view has one, naming the queries without one', async mode => {
  const data = workspaceInMode(mode)
  data.tracked = [data.tracked[0]!, { ...data.tracked[1]!, provenance: null }]
  installWorkspaceApi(undefined, [], data)
  renderWorkspace()

  const table = (await screen.findByText('Acme pricing')).closest('table')!
  expect(within(table).getAllByRole('columnheader').length).toBe(mode === 'advanced' ? 7 : 4)
  expect(sourceCells(table)).toEqual([['Acme pricing', 'Added by hand'], ['Best AEO platform', 'Not recorded']])
})

test('keeps multi-property assignments compact in a large tracked table without a body scope picker', async () => {
  const scaled = workspace()
  scaled.targets = Array.from({ length: 225 }, (_, index) => ({ stableKey: `property-${index}`, label: `Property ${index}` }))
  scaled.groups = [{ stableKey: 'metro-alpha', label: 'Metro Alpha', targetKeys: scaled.targets.slice(0, 15).map(target => target.stableKey) }]
  scaled.markets = []
  scaled.tracked[0]!.assignments = scaled.targets.slice(0, 15).map(target => ({
    ...scaled.tracked[0]!.assignments[0]!, targetKey: target.stableKey, groupKeys: ['metro-alpha'], marketKeys: [],
  }))
  installWorkspaceApi(undefined, [], scaled)
  renderWorkspace()

  await screen.findByText('Acme pricing')
  const shared = screen.getByRole('button', { name: /15 properties · Assigned relationships/ })
  expect(screen.queryByText(/Property 14 · Groups/)).toBeNull()
  fireEvent.click(shared)
  expect(screen.getByText('Property 14 · Groups: Metro Alpha')).toBeTruthy()
  expect(screen.queryByRole('combobox', { name: 'Measurement scope' })).toBeNull()
  expect(document.querySelector('.visibility-scope-trigger')).toBeNull()
})

test('focuses and scrolls an opened assignment editor without hijacking assignment checkbox focus', async () => {
  installWorkspaceApi()
  const scrollIntoView = installScrollSpy()
  renderWorkspace()

  await screen.findByText('Acme pricing')
  const add = screen.getByRole('button', { name: 'Add query' })
  add.focus()
  fireEvent.click(add)

  const heading = await screen.findByRole('heading', { name: 'Add query' })
  await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' }))
  expect(heading.getAttribute('tabindex')).toBe('-1')
  expect(document.activeElement).toBe(heading)

  const group = screen.getByRole('checkbox', { name: 'North East (1)' })
  group.focus()
  fireEvent.click(group)
  expect(document.activeElement).toBe(group)
})

test('requires a selected context for an advanced addition, then uses the server preview and keeps no-op confirmation disabled', async () => {
  const requests: Array<{ path: string; body: unknown }> = []
  installWorkspaceApi((path, body) => {
    requests.push({ path, body })
    if (path === '/api/v1/projects/demo/query-tracking/preview') {
      return jsonResponse(preview({
        diff: { added: [], removed: [], reused: [], unchanged: [{ queryId: 'query-acme', queryText: 'Acme pricing', assignmentCount: 1 }], noOp: true },
        workload: { existingNodes: 2, existingProviderCalls: 2, nextSweepNodes: 2, nextSweepProviderCalls: 2, addedNodes: 0, addedProviderCalls: 0, removedNodes: 0, removedProviderCalls: 0 },
      }))
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace()

  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  fireEvent.change(screen.getByLabelText('Query'), { target: { value: 'Acme pricing' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Acme' }))
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  expect(screen.getByRole('alert').textContent).toBe('Choose a location and engines.')
  expect(document.activeElement).toBe(screen.getByLabelText('Location and engines'))
  expect(requests).toEqual([])
  chooseContext()
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))

  await screen.findByText('No tracking changes')
  expect(screen.getByRole('button', { name: 'Confirm changes' }).hasAttribute('disabled')).toBe(true)
  const unchanged = screen.getByText('1 unchanged query').closest('details')
  expect(unchanged?.open).toBe(false)
  expect(requests).toHaveLength(1)
  expect(requests[0]).toEqual({
    path: '/api/v1/projects/demo/query-tracking/preview',
    body: {
      expectedWorkspaceVersion: workspaceVersion,
      additions: [{ input: { source: 'manual', text: 'Acme pricing' }, audience: { targetKeys: ['acme'] }, contexts: [selectedContext] }],
      removals: [],
    },
  })
})

test('sends one explicitly selected context for a new advanced group assignment', async () => {
  let previewBody: Record<string, unknown> | undefined
  const contexts = [
    context,
    { ...context, location: { label: 'Chicago', city: 'Chicago', region: 'IL', country: 'US' } },
  ]
  installWorkspaceApi((path, body) => {
    if (path === '/api/v1/projects/demo/query-tracking/preview') {
      previewBody = body as Record<string, unknown>
      return jsonResponse(preview({
        diff: { added: [{ queryId: 'query-new-group', queryText: 'New group query', assignmentCount: 1 }], removed: [], reused: [], unchanged: [], noOp: false },
        tracked: [{
          queryId: 'query-new-group', queryText: 'New group query', normalizedText: 'new group query',
          provenance: { source: 'manual', sourceId: null, capturedAt: '2026-09-04T12:15:00.000Z' },
          state: 'awaiting-sweep', lastMeasuredAt: null,
          assignments: [{ targetKey: 'acme', groupKeys: ['north-east'], marketKeys: [], queryClass: 'non-brand', classificationSource: 'server', contexts: [context] }],
        }],
      }))
    }
    throw new Error(`Unexpected fetch: ${path}`)
  }, [], { ...workspace(), defaultContexts: contexts })
  renderWorkspace()

  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  fireEvent.change(screen.getByLabelText('Query'), { target: { value: 'New group query' } })
  fireEvent.click(screen.getByRole('checkbox', { name: /^North East/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  expect(previewBody).toBeUndefined()
  chooseContext('New York')
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))

  await screen.findByText('Confirm tracked query changes')
  expect(screen.getByText('Acme · Group: North East · New York · OpenAI (gpt-5)')).toBeTruthy()
  expect(previewBody).toEqual({
    expectedWorkspaceVersion: workspaceVersion,
    additions: [{
      input: { source: 'manual', text: 'New group query' },
      audience: { groupKeys: ['north-east'] },
      contexts: [selectedContext],
    }],
    removals: [],
  })
})

test('requires an explicit context when a market is combined with a group', async () => {
  let previewBody: Record<string, unknown> | undefined
  installWorkspaceApi((path, body) => {
    if (path === '/api/v1/projects/demo/query-tracking/preview') {
      previewBody = body as Record<string, unknown>
      return jsonResponse(preview())
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace()

  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  fireEvent.change(screen.getByLabelText('Query'), { target: { value: 'Mixed scope query' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'New York (1)' }))
  expect(screen.queryByLabelText('Location and engines')).toBeNull()

  fireEvent.click(screen.getByRole('checkbox', { name: 'North East (1)' }))
  expect(screen.getByText('1 group, 1 market ticked')).toBeTruthy()
  expect(screen.getByLabelText('Location and engines')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  expect(previewBody).toBeUndefined()
  chooseContext()
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))

  await screen.findByText('Confirm tracked query changes')
  expect(previewBody).toEqual({
    expectedWorkspaceVersion: workspaceVersion,
    additions: [{
      input: { source: 'manual', text: 'Mixed scope query' },
      audience: { groupKeys: ['north-east'], marketKeys: ['new-york'] },
      contexts: [selectedContext],
    }],
    removals: [],
  })
}, 10_000)

test('requires a preview before removing a named tracked query and commits its exact review token', async () => {
  const requests: Array<{ path: string; body: Record<string, unknown> }> = []
  installWorkspaceApi((path, body) => {
    requests.push({ path, body: body as Record<string, unknown> })
    if (path === '/api/v1/projects/demo/query-tracking/preview') {
      return jsonResponse(preview({
        diff: { added: [], removed: [{ queryId: 'query-acme', queryText: 'Acme pricing', assignmentCount: 1 }], reused: [], unchanged: [], noOp: false },
        workload: { existingNodes: 2, existingProviderCalls: 2, nextSweepNodes: 1, nextSweepProviderCalls: 1, addedNodes: 0, addedProviderCalls: 0, removedNodes: 1, removedProviderCalls: 1 },
      }))
    }
    if (path === '/api/v1/projects/demo/query-tracking/commit') {
      return jsonResponse({ committed: true, mode: 'advanced', workspaceVersion, reviewedAt: '2026-09-04T12:15:00.000Z', active, diff: preview().diff, workload: preview().workload })
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace()

  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Remove Acme pricing' }))
  expect(screen.getByText('Remove “Acme pricing” from future tracking?')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))

  await screen.findByText('1 removed')
  fireEvent.click(screen.getByRole('button', { name: 'Confirm changes' }))
  await waitFor(() => expect(requests).toHaveLength(2))
  expect(requests[0].body).toEqual({ expectedWorkspaceVersion: workspaceVersion, additions: [], removals: [{ queryId: 'query-acme' }] })
  expect(requests[1].body).toEqual({
    expectedWorkspaceVersion: workspaceVersion,
    additions: [],
    removals: [{ queryId: 'query-acme' }],
    previewToken,
    reviewedAt: '2026-09-04T12:15:00.000Z',
  })
})

test('keeps removal open when the parent reflects the selected query through URL state', async () => {
  installWorkspaceApi()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function RoutedWorkspace() {
    const [trackingQueryId, setTrackingQueryId] = React.useState<string>()
    return <QueriesSection projectName="demo" trackingQueryId={trackingQueryId} onTrackingQueryIdChange={setTrackingQueryId} />
  }
  render(<QueryClientProvider client={queryClient}><RoutedWorkspace /></QueryClientProvider>)

  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Remove Acme pricing' }))
  expect(await screen.findByRole('heading', { name: 'Remove query' })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Edit query' })).toBeNull()
})

test('describes removed assignments without attributing the retained Property to the removal', async () => {
  const shared = workspace()
  const retained = { ...shared.tracked[0]!.assignments[0]!, targetKey: 'beta', groupKeys: [], marketKeys: [] }
  shared.targets.push({ stableKey: 'beta', label: 'Beta' })
  shared.tracked[0]!.assignments.push(retained)
  installWorkspaceApi((path) => {
    if (path.endsWith('/query-tracking/preview')) return jsonResponse(preview({
      tracked: [{ ...shared.tracked[0], assignments: [retained] }],
      diff: { added: [], removed: [{ queryId: 'query-acme', queryText: 'Acme pricing', assignmentCount: 1 }], reused: [], unchanged: [], noOp: false },
    }))
    throw new Error(`Unexpected fetch: ${path}`)
  }, [], shared)
  renderWorkspace({ selection: { measurementScope: 'property', measurementScopeKey: 'acme', queryClass: 'all' } })
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Remove Acme pricing' }))
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  const removed = await screen.findByRole('region', { name: 'Removed queries' })
  expect(within(removed).getByText('1 assignment removed')).toBeTruthy()
  expect(removed.textContent).not.toContain('Beta')
})

test.each([
  { measurementScope: 'property' as const, measurementScopeKey: 'acme', audience: { targetKeys: ['acme'] } },
  { measurementScope: 'group' as const, measurementScopeKey: 'north-east', audience: { groupKeys: ['north-east'] } },
  { measurementScope: 'market' as const, measurementScopeKey: 'new-york', audience: { marketKeys: ['new-york'] } },
])('removes only the selected $measurementScope audience of a shared query', async ({ measurementScope, measurementScopeKey, audience }) => {
  let previewBody: unknown
  const shared = workspace()
  shared.targets.push({ stableKey: 'beta', label: 'Beta' })
  shared.tracked[0]!.assignments.push({
    targetKey: 'beta', groupKeys: [], marketKeys: [], queryClass: 'non-brand', classificationSource: 'operator',
    contexts: [{ ...context, location: { label: 'Chicago', city: 'Chicago', region: 'IL', country: 'US' } }],
  })
  installWorkspaceApi((path, body) => {
    if (path.endsWith('/query-tracking/preview')) {
      previewBody = body
      return jsonResponse(preview())
    }
    throw new Error(`Unexpected fetch: ${path}`)
  }, [], shared)
  renderWorkspace({ selection: { measurementScope, measurementScopeKey, queryClass: 'all' } })

  const query = await screen.findByText('Acme pricing')
  expect(within(query.closest('tr')!).getByText('Branded')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Remove Acme pricing' }))
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  await screen.findByText('Confirm tracked query changes')
  expect(previewBody).toEqual({ expectedWorkspaceVersion: workspaceVersion, additions: [], removals: [{ queryId: 'query-acme', audience }] })
})

test.each([
  { measurementScope: 'project' as const, measurementScopeKey: undefined, audience: undefined },
  { measurementScope: 'property' as const, measurementScopeKey: 'acme', audience: { targetKeys: ['acme'] } },
  { measurementScope: 'group' as const, measurementScopeKey: 'north-east', audience: { groupKeys: ['north-east'] } },
  { measurementScope: 'market' as const, measurementScopeKey: 'new-york', audience: { marketKeys: ['new-york'] } },
])('edits shared query text within $measurementScope without reconstructing its classes or contexts', async ({ measurementScope, measurementScopeKey, audience }) => {
  let previewBody: unknown
  const shared = workspace()
  shared.targets.push({ stableKey: 'beta', label: 'Beta' })
  shared.tracked[0]!.assignments.push({
    targetKey: 'beta', groupKeys: [], marketKeys: [], queryClass: 'non-brand', classificationSource: 'operator',
    contexts: [{ ...context, location: { label: 'Chicago', city: 'Chicago', region: 'IL', country: 'US' } }],
  })
  installWorkspaceApi((path, body) => {
    if (path.endsWith('/query-tracking/preview')) {
      previewBody = body
      return jsonResponse(preview())
    }
    throw new Error(`Unexpected fetch: ${path}`)
  }, [], shared)
  renderWorkspace({ selection: { measurementScope, measurementScopeKey, queryClass: 'all' } })

  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Edit Acme pricing' }))
  fireEvent.change(screen.getByLabelText('Query text'), { target: { value: 'Acme fees' } })
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  await screen.findByText('Confirm tracked query changes')
  expect(previewBody).toEqual({
    expectedWorkspaceVersion: workspaceVersion, additions: [], removals: [],
    edits: [{ queryId: 'query-acme', ...(audience ? { audience } : {}), text: 'Acme fees' }],
  })
  expect(screen.queryByLabelText('Query source')).toBeNull()
  expect(screen.queryByLabelText('Location and engines')).toBeNull()
  expect(screen.queryByRole('checkbox', { name: 'Beta' })).toBeNull()
  expect(screen.getByText('Locations and engines stay unchanged.')).toBeTruthy()
})

test('reviews an untouched multi-property edit as a no-op without rewriting classifications', async () => {
  let previewBody: unknown
  const shared = workspace()
  shared.targets.push({ stableKey: 'beta', label: 'Beta' })
  shared.tracked[0]!.assignments.push({
    targetKey: 'beta', groupKeys: [], marketKeys: [], queryClass: 'non-brand', classificationSource: 'operator',
    contexts: [{ ...context, location: { label: 'Chicago', city: 'Chicago', region: 'IL', country: 'US' } }],
  })
  installWorkspaceApi((path, body) => {
    if (path.endsWith('/query-tracking/preview')) {
      previewBody = body
      return jsonResponse(preview({ diff: { added: [], removed: [], reused: [], unchanged: [], noOp: true } }))
    }
    throw new Error(`Unexpected fetch: ${path}`)
  }, [], shared)
  renderWorkspace()
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Edit Acme pricing' }))
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  await screen.findByText('No tracking changes')
  expect(previewBody).toEqual({ expectedWorkspaceVersion: workspaceVersion, additions: [], removals: [], edits: [{ queryId: 'query-acme', text: 'Acme pricing' }] })
  expect(screen.getByRole('button', { name: 'Confirm changes' }).hasAttribute('disabled')).toBe(true)
})

test('sends an automatic classification edit only after an explicit operator choice', async () => {
  let previewBody: unknown
  installWorkspaceApi((path, body) => {
    if (path.endsWith('/query-tracking/preview')) {
      previewBody = body
      return jsonResponse(preview())
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace({ selection: { measurementScope: 'property', measurementScopeKey: 'acme', queryClass: 'all' } })
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Edit Acme pricing' }))
  fireEvent.change(screen.getByLabelText('Classification'), { target: { value: 'auto' } })
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  await screen.findByText('Confirm tracked query changes')
  expect(previewBody).toEqual({
    expectedWorkspaceVersion: workspaceVersion, additions: [], removals: [],
    edits: [{ queryId: 'query-acme', audience: { targetKeys: ['acme'] }, text: 'Acme pricing', queryClass: null }],
  })
})

test.each(['simple', 'advanced'])('commits a resolved template query edit in %s mode without expanding its source', async (mode) => {
  const requests: Array<{ path: string; body: unknown }> = []
  const saved = workspace()
  installWorkspaceApi((path, body) => {
    requests.push({ path, body })
    if (path.endsWith('/query-tracking/preview')) return jsonResponse(preview({ mode }))
    if (path.endsWith('/query-tracking/commit')) return jsonResponse({ committed: true, mode, workspaceVersion, reviewedAt: '2026-09-04T12:15:00.000Z', active, diff: preview().diff, workload: preview().workload })
    throw new Error(`Unexpected fetch: ${path}`)
  }, [], {
    ...saved, mode,
    tracked: [{
      ...saved.tracked[0],
      provenance: {
        source: 'template', sourceId: 'template-1', capturedAt: '2026-09-04T12:00:00.000Z',
        template: { templateId: 'template-1', templateVersion: 'v1', template: '{property} pricing', variables: { property: 'Acme' }, output: 'Acme pricing' },
      },
    }],
  })
  renderWorkspace()
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Edit Acme pricing' }))
  expect((screen.getByLabelText('Query text') as HTMLTextAreaElement).value).toBe('Acme pricing')
  fireEvent.change(screen.getByLabelText('Query text'), { target: { value: 'Acme fees' } })
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  await screen.findByText('Confirm tracked query changes')
  fireEvent.click(screen.getByRole('button', { name: 'Confirm changes' }))
  await waitFor(() => expect(requests).toHaveLength(2))
  expect(requests[1]).toEqual({
    path: '/api/v1/projects/demo/query-tracking/commit',
    body: {
      expectedWorkspaceVersion: workspaceVersion, additions: [], removals: [],
      edits: [{ queryId: 'query-acme', text: 'Acme fees' }],
      previewToken, reviewedAt: '2026-09-04T12:15:00.000Z',
    },
  })
})

test('promotes a saved research query as source provenance, never an answer or a sweep request', async () => {
  let previewBody: Record<string, unknown> | undefined
  installWorkspaceApi((path, body) => {
    if (path === '/api/v1/projects/demo/query-tracking/preview') {
      previewBody = body as Record<string, unknown>
      return jsonResponse(preview({
        diff: { added: [{ queryId: 'query-research', queryText: 'How do teams compare AEO platforms?', assignmentCount: 1 }], removed: [], reused: [], unchanged: [], noOp: false },
      }))
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace()

  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  fireEvent.change(screen.getByLabelText('Query source'), { target: { value: 'research' } })
  fireEvent.change(screen.getByLabelText('Saved research query'), { target: { value: 'research-query-1' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Acme' }))
  chooseContext()
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))

  await screen.findByText('1 added')
  expect(screen.getByText('Only the query is added, not its answer.')).toBeTruthy()
  expect(previewBody).toEqual({
    expectedWorkspaceVersion: workspaceVersion,
    additions: [{ input: { source: 'research', researchRunQueryId: 'research-query-1' }, audience: { targetKeys: ['acme'] }, contexts: [selectedContext] }],
    removals: [],
  })
})

test.each(['research', 'discovery'] as const)('tracks a selected saved %s result through Research navigation, assignment, review, and confirmation', async (source) => {
  const writes: Array<{ path: string; body: unknown }> = []
  const data = workspace()
  const queryText = source === 'research' ? 'How do teams compare AEO platforms?' : 'What does Acme cost?'
  const sourceInput = source === 'research'
    ? { source, researchRunQueryId: 'research-query-1' }
    : { source, discoveryProbeId: 'discovery-probe-1' }
  const added = {
    ...data.tracked[1]!, queryId: 'query-promoted', queryText, normalizedText: queryText.toLowerCase(),
    provenance: { source, sourceId: source === 'research' ? 'research-query-1' : 'discovery-probe-1', capturedAt: '2026-09-04T12:00:00.000Z' },
    assignments: [{ ...data.tracked[1]!.assignments[0]!, groupKeys: [], marketKeys: ['new-york'] }],
  }
  const reviewed = preview({
    tracked: [...data.tracked, added],
    diff: { added: [{ queryId: added.queryId, queryText, assignmentCount: 1 }], removed: [], reused: [], unchanged: [], noOp: false },
  })
  const run = {
    id: 'research-run-1', projectId: 'project-demo', status: 'completed', provider: 'openai', requestedModel: 'gpt-5', resolvedModel: 'gpt-5',
    scope: source === 'research' ? { kind: 'market', key: 'new-york', label: 'New York', planRevision: 4 } : null, location: context.location, totalQueries: 2, completedQueries: 2, failedQueries: 0, error: null,
    startedAt: '2026-09-04T10:00:00.000Z', finishedAt: '2026-09-04T10:01:00.000Z', createdAt: '2026-09-04T10:00:00.000Z',
  }
  const researchQuery = (id: string, text: string) => ({
    id, query: text, position: 0, status: 'completed', requestedModel: 'gpt-5', resolvedModel: 'gpt-5', servedModel: 'gpt-5',
    answerText: `Saved answer for ${text}`, groundingSources: [{ uri: 'https://rival.example/source', title: 'Saved research source' }],
    citedDomains: ['rival.example'], searchQueries: [], namedCompetitors: ['Rival'], citedCompetitorDomains: ['rival.example'],
    answerMentioned: false, citationState: 'not-cited', error: null,
    startedAt: run.startedAt, finishedAt: run.finishedAt, createdAt: run.createdAt,
  })
  const session = {
    id: 'discovery-session-1', projectId: 'project-demo', status: 'completed', icpDescription: 'Operators comparing AEO services',
    probeCount: 2, citedCount: 1, aspirationalCount: 1, wastedCount: 0, competitorMap: [{ domain: 'rival.example', hits: 2 }],
    createdAt: '2026-09-04T10:00:00.000Z',
  }
  installWorkspaceApi((path, body, method) => {
    if (method !== 'GET') writes.push({ path, body })
    if (path === '/api/v1/projects/demo/discover/sessions' && method === 'GET') return jsonResponse(source === 'discovery' ? [session] : [])
    if (path === '/api/v1/projects/demo/discover/sessions/discovery-session-1' && method === 'GET') {
      return jsonResponse({ ...session, probes: [
        { id: 'discovery-other', sessionId: session.id, projectId: session.projectId, query: 'Another discovery question', bucket: 'cited', citationState: 'cited', citedDomains: ['demo.example'], answerMentioned: true, createdAt: session.createdAt },
        { id: 'discovery-probe-1', sessionId: session.id, projectId: session.projectId, query: queryText, bucket: 'aspirational', citationState: 'not-cited', citedDomains: ['rival.example'], answerMentioned: false, createdAt: session.createdAt },
      ] })
    }
    if (path === '/api/v1/projects/demo/research/runs' && method === 'GET') return jsonResponse({ runs: [run] })
    if (path === '/api/v1/projects/demo/research/runs/research-run-1' && method === 'GET') {
      return jsonResponse({ ...run, queries: [researchQuery('research-other', 'Another research question'), researchQuery('research-query-1', queryText)] })
    }
    if (path === '/api/v1/projects/demo' && method === 'GET') return jsonResponse({ name: 'demo', locations: [context.location], providers: [], providerModels: {}, defaultLocation: null })
    if (path === '/api/v1/settings' && method === 'GET') return jsonResponse({ providers: [], providerCatalog: [] })
    if (path === '/api/v1/projects/demo/query-tracking/preview' && method === 'POST') return jsonResponse(reviewed)
    if (path === '/api/v1/projects/demo/query-tracking/commit' && method === 'POST') {
      data.tracked.push(added)
      return jsonResponse({ committed: true, mode: 'advanced', workspaceVersion, reviewedAt: reviewed.reviewedAt, active, diff: reviewed.diff, workload: reviewed.workload })
    }
    throw new Error(`Unexpected ${method}: ${path}`)
  }, [], data)
  const selectedProperty = { measurementScope: 'property' as const, measurementScopeKey: 'acme', queryClass: 'all' as const, provider: 'gemini', location: 'Boston' }
  const onSelectionChange = vi.fn()
  renderWorkspace({ queryWorkspace: undefined, researchMode: undefined, selection: selectedProperty, onSelectionChange })

  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('tab', { name: 'Research', exact: true }))
  if (source === 'research') {
    fireEvent.click(screen.getByRole('tab', { name: 'Test queries' }))
    fireEvent.click(await screen.findByRole('button', { name: queryText }))
    expect(await screen.findByText(`Saved answer for ${queryText}`)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Review for tracking' }))
  } else {
    expect(screen.getByRole('tab', { name: 'Find queries', exact: true }).getAttribute('aria-selected')).toBe('true')
    const result = await screen.findByText(queryText)
    fireEvent.click(within(result.closest('tr')!).getByRole('button', { name: 'Review for tracking' }))
  }

  expect(await screen.findByRole('heading', { name: 'Add query' })).toBeTruthy()
  expect(screen.getByRole('tab', { name: 'Tracked' }).getAttribute('aria-selected')).toBe('true')
  expect((screen.getByLabelText(source === 'research' ? 'Saved research query' : 'Discovery query') as HTMLSelectElement).value).toBe(source === 'research' ? 'research-query-1' : 'discovery-probe-1')
  if (source === 'research') {
    expect(onSelectionChange).toHaveBeenCalledWith({ measurementScope: 'market', measurementScopeKey: 'new-york' })
    expect(screen.queryByLabelText('Location and engines')).toBeNull()
  } else {
    expect(onSelectionChange).not.toHaveBeenCalled()
    expect(screen.getByRole('checkbox', { name: 'Acme' })).toHaveProperty('checked', false)
    expect((screen.getByLabelText('Location and engines') as HTMLSelectElement).value).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Acme' }))
    chooseContext()
  }
  expect(writes).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  await screen.findByText('1 added')
  expect(writes).toEqual([{
    path: '/api/v1/projects/demo/query-tracking/preview',
    body: { expectedWorkspaceVersion: workspaceVersion, additions: [{ input: sourceInput, audience: source === 'research' ? { marketKeys: ['new-york'] } : { targetKeys: ['acme'] }, ...(source === 'research' ? {} : { contexts: [selectedContext] }) }], removals: [] },
  }])
  fireEvent.click(screen.getByRole('button', { name: 'Confirm changes' }))
  await waitForState(() => expect(writes).toHaveLength(2))
  expect(writes[1]).toEqual({
    path: '/api/v1/projects/demo/query-tracking/commit',
    body: { ...(writes[0]!.body as Record<string, unknown>), previewToken, reviewedAt: reviewed.reviewedAt },
  })
  const tracked = within(screen.getByRole('region', { name: 'Tracked queries' }))
  const query = await tracked.findByRole('button', { name: `View history for ${queryText}` })
  expect(query.textContent).toBe(queryText)
  expect(within(query.closest('tr')!).getByText('Awaiting check for current setup')).toBeTruthy()
}, 15_000)

test.each([false, true])('keeps reused-query classifications collapsed until requested (no-op: %s)', async noOp => {
  const data = workspace()
  data.targets.push({ stableKey: 'beta', label: 'Beta' })
  const existing = data.tracked[0]!
  const reused = { ...existing, assignments: [
    { ...existing.assignments[0]!, queryClass: 'non-brand' },
    { ...existing.assignments[0]!, targetKey: 'beta', queryClass: 'branded' },
  ] }
  installWorkspaceApi(path => {
    if (path.endsWith('/query-tracking/preview')) return jsonResponse(preview({
      tracked: [reused], diff: { added: [], removed: [], reused: [{ queryId: existing.queryId, queryText: existing.queryText, assignmentCount: 1 }], unchanged: [], noOp },
    }))
    throw new Error(`Unexpected fetch: ${path}`)
  }, [], data)
  renderWorkspace({ selection: { measurementScope: 'property', measurementScopeKey: 'acme', queryClass: 'all' } })
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  fireEvent.change(screen.getByLabelText('Query'), { target: { value: 'Acme pricing' } })
  fireEvent.click(screen.getByText('Measurement options', { selector: 'summary' }))
  fireEvent.change(screen.getByLabelText('Classification'), { target: { value: 'non-brand' } })
  chooseContext()
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  const results = await screen.findByRole('region', { name: 'Reused queries' })
  const summary = within(results).getByText('Classifications · 2 properties', { selector: 'summary' })
  const disclosure = summary.closest('details')!
  expect(disclosure.open).toBe(false)
  fireEvent.click(summary)
  expect(disclosure.open).toBe(true)
  expect(within(results).getByText(/^Acme · Non-brand ·/)).toBeTruthy()
  expect(within(results).getByText(/^Beta · Branded ·/)).toBeTruthy()
})

test('sends an explicit class only when the operator overrides server classification', async () => {
  let previewBody: Record<string, unknown> | undefined
  installWorkspaceApi((path, body) => {
    if (path === '/api/v1/projects/demo/query-tracking/preview') {
      previewBody = body as Record<string, unknown>
      return jsonResponse(preview())
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  renderWorkspace()

  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  fireEvent.change(screen.getByLabelText('Query'), { target: { value: 'Enterprise AEO platform' } })
  fireEvent.change(screen.getByLabelText('Classification'), { target: { value: 'non-brand' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Acme' }))
  chooseContext()
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))

  await screen.findByText('Confirm tracked query changes')
  expect(previewBody).toEqual({
    expectedWorkspaceVersion: workspaceVersion,
    additions: [{ input: { source: 'manual', text: 'Enterprise AEO platform' }, audience: { targetKeys: ['acme'] }, contexts: [selectedContext], queryClass: 'non-brand' }],
    removals: [],
  })
})

test('does not offer a template source when this portfolio has no saved templates', async () => {
  installWorkspaceApi()
  renderWorkspace()

  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))

  const source = screen.getByLabelText('Query source') as HTMLSelectElement
  expect([...source.options].map(option => option.textContent)).not.toContain('Saved template')
  expect(source.getAttribute('aria-describedby')).toBeNull()
})

test('requires a market for a saved market template before sending its identity and pattern for expansion', async () => {
  let previewBody: Record<string, unknown> | undefined
  const template = {
    id: 'template-market', projectId: 'project-demo', name: 'Market comparison', description: null,
    pattern: 'Best {property} provider in {market}', variables: ['property', 'market'],
    createdAt: '2026-09-01T12:00:00.000Z', updatedAt: '2026-09-04T12:00:00.000Z',
  }
  installWorkspaceApi((path, body) => {
    if (path === '/api/v1/projects/demo/query-tracking/preview') {
      previewBody = body as Record<string, unknown>
      return jsonResponse(preview())
    }
    throw new Error(`Unexpected fetch: ${path}`)
  }, [template])
  renderWorkspace()

  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  fireEvent.change(screen.getByLabelText('Query source'), { target: { value: 'template' } })
  fireEvent.change(screen.getByLabelText('Saved template'), { target: { value: 'template-market' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Acme' }))
  chooseContext()
  expect(screen.getByLabelText('Saved template').parentElement?.textContent).toContain('This template also needs a market. Tick one under Check for.')
  expect(screen.queryByRole('alert')).toBeNull()
  const review = screen.getByRole('button', { name: 'Review changes' })
  fireEvent.click(review)
  expect(screen.getByRole('alert').textContent).toBe('Tick a market for this template.')
  expect(previewBody).toBeUndefined()

  // Only the template asks for a market.
  fireEvent.change(screen.getByLabelText('Query source'), { target: { value: 'manual' } })
  fireEvent.change(screen.getByLabelText('Query'), { target: { value: 'How does Acme compare?' } })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.change(screen.getByLabelText('Query source'), { target: { value: 'template' } })
  expect(screen.getByRole('alert').textContent).toBe('Tick a market for this template.')

  // "Every Property" hides the markets, so it has to go first.
  const every = screen.getByRole('checkbox', { name: /^Every Property/ })
  fireEvent.click(every)
  expect(screen.queryByRole('checkbox', { name: 'New York (1)' })).toBeNull()
  expect(screen.getByRole('alert').textContent).toBe('Untick Every Property, then tick a market for this template.')
  expect(screen.getByLabelText('Saved template').parentElement?.textContent).toContain('This template also needs a market. Untick Every Property under Check for, then tick one.')
  fireEvent.click(every)
  fireEvent.click(screen.getByRole('checkbox', { name: 'Acme' }))

  fireEvent.click(screen.getByRole('checkbox', { name: 'New York (1)' }))
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(review)

  await screen.findByText('Confirm tracked query changes')
  expect(previewBody).toEqual({
    expectedWorkspaceVersion: workspaceVersion,
    additions: [{
      input: {
        source: 'template', templateId: 'template-market', templateVersion: '2026-09-04T12:00:00.000Z',
        template: 'Best {property} provider in {market}',
      },
      audience: { targetKeys: ['acme'], marketKeys: ['new-york'] },
      contexts: [selectedContext],
    }],
    removals: [],
  })
})

test.each(['non-brand', 'branded'] as const)('keeps all Simple tracked rows visible when the shared URL carries %s', async queryClass => {
  const data = workspace()
  data.mode = 'simple'
  data.active = null
  data.tracked = data.tracked.map(row => ({ ...row, assignments: [] }))
  installWorkspaceApi(undefined, [], data)
  renderWorkspace({ selection: { measurementScope: 'project', queryClass } })

  expect(await screen.findByText('Acme pricing')).toBeTruthy()
  expect(screen.getByText('Best AEO platform')).toBeTruthy()
  expect(screen.queryByRole('combobox', { name: 'Query type' })).toBeNull()
  expect(screen.queryByRole('columnheader', { name: 'Class' })).toBeNull()
  expect(screen.queryByRole('columnheader', { name: 'Scope' })).toBeNull()
  expect(screen.queryByText(/No published measurement|Publish your measurement setup/)).toBeNull()
  expect(screen.queryByText('Unknown')).toBeNull()
})

test('keeps simple measurements classifier-only with no Check for choices and never submits an operator override', async () => {
  let previewBody: Record<string, unknown> | undefined
  installWorkspaceApi((path, body) => {
    if (path === '/api/v1/projects/demo/query-tracking/preview') {
      previewBody = body as Record<string, unknown>
      return jsonResponse(preview({ mode: 'simple' }))
    }
    throw new Error(`Unexpected fetch: ${path}`)
  }, [], { ...workspace(), mode: 'simple' })
  renderWorkspace()

  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  expect(screen.queryByLabelText('Classification')).toBeNull()
  expect(screen.queryByLabelText('Location and engines')).toBeNull()
  expect(screen.queryByRole('group', { name: 'Check for' })).toBeNull()
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.queryByText('Measurement options')).toBeNull()
  fireEvent.change(screen.getByLabelText('Query'), { target: { value: 'How does Acme compare?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))

  await screen.findByText('Confirm tracked query changes')
  expect(previewBody).toEqual({
    expectedWorkspaceVersion: workspaceVersion,
    additions: [{ input: { source: 'manual', text: 'How does Acme compare?' } }],
    removals: [],
  })
})

test.each([
  { project: 'a simple project', mode: 'simple' as const },
  { project: 'an Advanced project without markets', mode: 'advanced' as const },
])('tells $project that a market template cannot be used, without sending anyone to Check for', async ({ mode }) => {
  const template = {
    id: 'template-market', projectId: 'project-demo', name: 'Market comparison', description: null,
    pattern: 'Best {property} provider in {market}', variables: ['property', 'market'],
    createdAt: '2026-09-01T12:00:00.000Z', updatedAt: '2026-09-04T12:00:00.000Z',
  }
  installWorkspaceApi(undefined, [template], { ...workspace(), mode, groups: [], markets: [] })
  renderWorkspace()

  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Add query' }))
  fireEvent.change(screen.getByLabelText('Query source'), { target: { value: 'template' } })
  fireEvent.change(screen.getByLabelText('Saved template'), { target: { value: 'template-market' } })
  const useless = 'This template needs a market, and this project has no markets. Write a query instead.'
  expect(screen.getByText(useless)).toBeTruthy()
  expect(screen.queryByText(/under Check for/)).toBeNull()
  if (mode === 'advanced') {
    fireEvent.click(screen.getByRole('checkbox', { name: /^Every Property/ }))
    chooseContext()
  }
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  expect(screen.getAllByRole('alert').map(alert => alert.textContent)).toEqual([useless])
  expect(document.activeElement).toBe(screen.getByLabelText('Saved template'))
})


test('refreshes cached measurement and query state for the published project', async () => {
  installWorkspaceApi((path) => {
    if (path.endsWith('/query-tracking/preview')) return jsonResponse(preview())
    if (path.endsWith('/query-tracking/commit')) return jsonResponse({ committed: true, mode: 'advanced', workspaceVersion, reviewedAt: '2026-09-04T12:15:00.000Z', active: { ...active, revision: 5 }, diff: preview().diff, workload: preview().workload })
    throw new Error(`Unexpected fetch: ${path}`)
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300_000 } } })
  const options = { client: heyClient, path: { name: 'demo' } }
  const changedKeys = [
    getApiV1ProjectsByNameVisibilityReportQueryKey({ ...options, query: { scope: 'property', scopeKey: 'acme' } }),
    getApiV1ProjectsByNameMeasurementPlanQueryKey(options),
    getApiV1ProjectsByNameMeasurementSetupQueryKey(options),
    getApiV1ProjectsByNameQueriesQueryKey(options),
  ]
  const unrelatedKey = getApiV1ProjectsByNameVisibilityReportQueryKey({ client: heyClient, path: { name: 'another-project' } })
  for (const key of [...changedKeys, unrelatedKey]) queryClient.setQueryData(key, { cached: true })
  render(<QueryClientProvider client={queryClient}><QueriesSection projectName="demo" /></QueryClientProvider>)
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: 'Remove Acme pricing' }))
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm changes' }))
  await waitFor(() => {
    for (const key of changedKeys) expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true)
  })
  expect(queryClient.getQueryState(unrelatedKey)?.isInvalidated).toBe(false)
})

test.each(['preview', 'commit'] as const)('refreshes a stale workspace after %s fails so the same draft can be reviewed again', async failedOperation => {
  const refreshedVersion = `qtw_${'d'.repeat(64)}`
  let stale = false
  let refused = false
  const reviewedVersions: unknown[] = []
  const restore = mockFetch((url, init) => {
    const path = new URL(url).pathname
    if (path.endsWith('/query-tracking')) return jsonResponse({ ...workspace(), workspaceVersion: stale ? refreshedVersion : workspaceVersion })
    if (path.endsWith('/measurement-query-templates')) return jsonResponse({ templates: [] })
    if (path.endsWith('/query-tracking/preview')) {
      reviewedVersions.push(JSON.parse(String(init?.body)).expectedWorkspaceVersion)
      if (failedOperation !== 'preview' || refused) return jsonResponse(preview({ workspaceVersion: stale ? refreshedVersion : workspaceVersion }))
    }
    if (path.endsWith(`/query-tracking/${failedOperation}`)) {
      stale = true
      refused = true
      return jsonResponse({ error: { code: 'QUERY_TRACKING_PREVIEW_STALE', message: 'Workspace changed. Review again.' } }, 409)
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restore)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300_000 } } })
  render(<QueryClientProvider client={queryClient}><QueriesSection projectName="demo" /></QueryClientProvider>)
  await screen.findByText('Acme pricing')
  fireEvent.click(screen.getByRole('button', { name: /Assigned relationships for Acme pricing/ }))
  expect(screen.getByText('Assigned relationships')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Remove Acme pricing' }))
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  if (failedOperation === 'commit') fireEvent.click(await screen.findByRole('button', { name: 'Confirm changes' }))
  await waitFor(() => expect(refused).toBe(true))
  await waitFor(() => expect(queryClient.getQueryCache().getAll().some(query => (query.state.data as { workspaceVersion?: string } | undefined)?.workspaceVersion === refreshedVersion)).toBe(true))
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }))
  await screen.findByRole('button', { name: 'Confirm changes' })
  expect(reviewedVersions).toEqual([workspaceVersion, refreshedVersion])
  expect(screen.queryByText('Assigned relationships')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove Acme pricing')
})


test.each([
  ['group', 'north-east'],
  ['property', 'acme'],
  ['market', 'new-york'],
] as const)('offers explicit recovery for a retired tracked-query %s scope', async (measurementScope, measurementScopeKey) => {
  const data = workspace()
  if (measurementScope === 'group') data.groups = []
  if (measurementScope === 'property') data.targets = []
  if (measurementScope === 'market') data.markets = []
  installWorkspaceApi(undefined, [], data)
  const props = renderWorkspace({ selection: { measurementScope, measurementScopeKey, queryClass: 'branded' } })

  expect(await screen.findByText(`This saved ${measurementScope} filter is unavailable in the current measurement.`)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Add query' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Edit Acme pricing' })).toBeNull()
  expect(props.onTrackingQueryIdChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Show whole site' }))
  expect(props.onSelectionChange).toHaveBeenCalledWith({ measurementScope: 'project', measurementScopeKey: undefined })
})

test('hides an open scoped action when a workspace publication retires its group', async () => {
  const data = workspace()
  installWorkspaceApi(undefined, [], data)
  const props = renderWorkspace({
    selection: { measurementScope: 'group', measurementScopeKey: 'north-east', queryClass: 'branded' },
    trackingQueryId: 'query-acme',
  })

  await screen.findByRole('heading', { name: 'Edit query' })
  data.groups = []
  await props.queryClient.invalidateQueries({
    queryKey: getApiV1ProjectsByNameQueryTrackingQueryKey({ client: heyClient, path: { name: 'demo' } }),
  })

  expect(await screen.findByText('This saved group filter is unavailable in the current measurement.')).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Edit query' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Add query' })).toBeNull()
  expect(props.onTrackingQueryIdChange).toHaveBeenCalledWith(undefined)
})

test('unassigned legacy records remain accessible without promising a future portfolio measurement', async () => {
  const data = workspace()
  data.tracked[0]!.assignments = []
  installWorkspaceApi(undefined, [], data)
  renderWorkspace({ selection: { measurementScope: 'project', queryClass: 'unknown' } })
  const row = (await screen.findByText('Acme pricing')).closest('tr')!
  expect(within(row).getByText('Not in current plan')).toBeTruthy()
  expect(within(row).queryByText('Awaiting check for current setup')).toBeNull()
  expect(screen.queryByText('Best AEO platform')).toBeNull()
})

test('the Query and Research workspace tabs each take one tab stop and switch from the keyboard', async () => {
  installWorkspaceApi((path, _body, method) => {
    if (method === 'GET' && path === '/api/v1/projects/demo/discover/sessions') return jsonResponse([])
    if (method === 'GET' && path === '/api/v1/projects/demo/research/runs') return jsonResponse({ runs: [] })
    if (method === 'GET' && path === '/api/v1/projects/demo') return jsonResponse({ name: 'demo', locations: [context.location], providers: [], providerModels: {}, defaultLocation: null })
    if (method === 'GET' && path === '/api/v1/settings') return jsonResponse({ providers: [], providerCatalog: [] })
    throw new Error(`Unexpected ${method}: ${path}`)
  })
  renderWorkspace({ queryWorkspace: undefined, researchMode: undefined })

  const tracked = await screen.findByRole('tab', { name: 'Tracked' })
  const research = screen.getByRole('tab', { name: 'Research' })
  expect([tracked.tabIndex, research.tabIndex]).toEqual([0, -1])
  expect(await within(screen.getByRole('tabpanel', { name: 'Tracked' })).findByText('Acme pricing')).toBeTruthy()

  tracked.focus()
  fireEvent.keyDown(tracked, { key: 'End' })
  expect(document.activeElement).toBe(research)
  expect([tracked.tabIndex, research.tabIndex]).toEqual([-1, 0])
  const researchPanel = screen.getByRole('tabpanel', { name: 'Research' })
  const find = within(researchPanel).getByRole('tab', { name: 'Find queries' })
  const testQueries = within(researchPanel).getByRole('tab', { name: 'Test queries' })
  expect([find.tabIndex, testQueries.tabIndex]).toEqual([0, -1])
  expect(within(researchPanel).getByRole('tabpanel', { name: 'Find queries' })).toBeTruthy()

  find.focus()
  fireEvent.keyDown(find, { key: 'ArrowRight' })
  expect(document.activeElement).toBe(testQueries)
  expect([find.tabIndex, testQueries.tabIndex]).toEqual([-1, 0])
  expect(within(researchPanel).getByRole('tabpanel', { name: 'Test queries' })).toBeTruthy()
  fireEvent.keyDown(testQueries, { key: 'Home' })
  expect(document.activeElement).toBe(find)

  fireEvent.keyDown(research, { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(tracked)
  expect(await within(screen.getByRole('tabpanel', { name: 'Tracked' })).findByText('Acme pricing')).toBeTruthy()
})
