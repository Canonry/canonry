import { expect, onTestFinished, test } from 'vitest'
import { fireEvent, render, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import type { VisibilityReportResponse } from '@canonry/canonry-contracts'

import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { heyClient } from '../src/api.js'
import { MANAGED_SCANS_COPY, MANAGED_SWEEPS_COPY, MANAGED_SWEEPS_UNAVAILABLE_COPY, MANAGED_SWEEPS_RUNNING_COPY, MANAGED_SWEEPS_NEXT_LABEL } from '../src/components/project/ManagedSweepStatus.js'
import { VISIBILITY_SCOPE_RECOVERY_COPY } from '../src/components/project/VisibilityTrendSection.js'
import { MARKET_SCOPE_COPY } from '../src/components/project/VisibilityScopePicker.js'
import { PROJECT_SCOPE_COPY } from '../src/lib/project-scope.js'
import { ainycMetrics } from './ainyc-visibility-fixture.js'
import { waitForState } from './wait-for-state.js'
import { getApiV1ProjectsByNameMeasurementPlanQueryKey, getApiV1ProjectsByNameMeasurementSetupQueryKey, getApiV1ProjectsByNameQueryKey } from '@canonry/canonry-api-client/react-query'
import { pinClockIn2026 } from './date-display.js'

import {
  expectTrendChartFirst, renderAt, visibilityReportResponse, queryTrackingWorkspaceResponse, measurementPlanV2Response,
  measurementOverviewResponse, simpleMeasurementSetupResponse, activeMeasurementSetupResponse, jsonResponse,
  forceNoisyFreshVisibility, contextRow, renderScopeRoute, renderedPage, sweepControls, openProjectMenu, loadProjectPages,
} from './project-pages-fixture.js'

loadProjectPages()

// ── Measurement scope in the project context row ─────────────────────────────

async function rowTrigger(root: ParentNode): Promise<HTMLElement> {
  return waitFor(() => {
    const trigger = contextRow(root).querySelector<HTMLElement>('.visibility-scope-trigger')
    expect(trigger).not.toBeNull()
    return trigger!
  })
}

function trackingRoute(
  workspace = queryTrackingWorkspaceResponse(),
  measurement: { plan: unknown; setup: unknown } = { plan: measurementPlanV2Response(4), setup: activeMeasurementSetupResponse(4) },
) {
  return (url: URL) => {
    const path = decodeURIComponent(url.pathname)
    if (path.endsWith('/measurement-plan')) return jsonResponse(measurement.plan)
    if (path.endsWith('/measurement-setup')) return jsonResponse(measurement.setup)
    if (path.endsWith('/query-tracking')) return jsonResponse(workspace)
    if (path.endsWith('/measurement-query-templates')) return jsonResponse({ templates: [] })
    if (path.endsWith('/discover/sessions')) return jsonResponse([])
    return undefined
  }
}

function overviewRoute(respond: (url: URL) => Response | Promise<Response>) {
  return (url: URL) => {
    const path = decodeURIComponent(url.pathname)
    if (path.endsWith('/measurement-plan')) return jsonResponse(measurementPlanV2Response(4))
    if (path.endsWith('/measurement-setup')) return jsonResponse(activeMeasurementSetupResponse(4))
    if (path.endsWith('/visibility-report')) return respond(url)
    return undefined
  }
}

test('the row shows a placeholder only while the AI Visibility report loads', async () => {
  const loading = new DOMParser().parseFromString(await renderAt('/projects/project_citypoint', undefined, { plan: measurementPlanV2Response(4) }, { seedVisibilityReport: false }), 'text/html')
  const slot = contextRow(loading).querySelector('.project-context-scope')!
  const placeholder = slot.querySelector('[role="status"]')!
  expect(placeholder.getAttribute('aria-label')).toBe('Loading measurement scope')
  expect(slot.querySelector('.visibility-scope-trigger')).toBeNull()
})

test('a scoped Advanced Agent Readiness tab says Project-wide, while unscoped and Simple tabs say nothing', async () => {
  const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html')
  const scoped = parse(await renderAt('/projects/project_citypoint/agent-readiness?measurementScope=group&measurementScopeKey=north', undefined, { plan: measurementPlanV2Response(4) }))
  const slot = contextRow(scoped).querySelector('.project-context-scope')!
  expect(slot.textContent).toBe('Project-wide')
  expect([...slot.querySelectorAll('button')].map(button => button.getAttribute('aria-label'))).toEqual(['This tab covers the whole project. Your measurement scope stays selected for AI Visibility and Queries.'])

  const unscoped = parse(await renderAt('/projects/project_citypoint/agent-readiness', undefined, { plan: measurementPlanV2Response(4) }))
  const simple = parse(await renderAt('/projects/project_citypoint/agent-readiness?measurementScope=group&measurementScopeKey=north'))
  for (const doc of [unscoped, simple]) {
    expect(contextRow(doc).querySelector('.project-context-scope')).toBeNull()
    expect(doc.body.textContent).not.toContain('Project-wide')
  }
  for (const doc of [scoped, unscoped, simple]) expect(doc.querySelector('.visibility-scope-trigger')).toBeNull()
})

test('a viewer reads setup on a scope-blind tab only when the URL is scoped', async () => {
  const setupKey = (projectName: string) => getApiV1ProjectsByNameMeasurementSetupQueryKey({ client: heyClient, path: { name: projectName } })
  const scoped = await renderScopeRoute('/projects/project_citypoint/agent-readiness?measurementScope=group&measurementScopeKey=north', trackingRoute(), { accountRole: 'viewer' })
  await waitFor(() => expect(contextRow(scoped.page.container).querySelector('.project-context-scope')?.textContent).toBe(PROJECT_SCOPE_COPY.projectWide))
  expect(scoped.observed.filter(url => url.pathname.endsWith('/measurement-setup'))).toHaveLength(1)
  expect(scoped.observed.some(url => url.pathname.endsWith('/measurement-plan'))).toBe(false)
  scoped.page.unmount()

  const unscoped = await renderScopeRoute('/projects/project_citypoint/agent-readiness', trackingRoute(), { accountRole: 'viewer' })
  // Effects have run, so an enabled read would already be fetching.
  expect(unscoped.queryClient.getQueryState(setupKey(unscoped.projectName))?.fetchStatus ?? 'idle').toBe('idle')
  expect(unscoped.observed.some(url => url.pathname.endsWith('/measurement-setup'))).toBe(false)
  expect(contextRow(unscoped.page.container).querySelector('.project-context-scope')).toBeNull()
})

test('a public demo visitor on a scope-blind tab reads the plan once for the Advanced tag, and no setup', async () => {
  window.__CANONRY_CONFIG__ = { demo: { enabled: true, readOnly: true, sampleData: true } }
  const { observed, page } = await renderScopeRoute('/projects/project_citypoint/agent-readiness', trackingRoute(), { accountRole: 'viewer' })
  await waitFor(() => expect(contextRow(page.container).querySelector('.project-mode-tag')?.textContent).toBe('Advanced1 property · 1 market'))
  expect(observed.filter(url => url.pathname.endsWith('/measurement-plan'))).toHaveLength(1)
  expect(observed.some(url => url.pathname.endsWith('/measurement-setup'))).toBe(false)
  expect(contextRow(page.container).querySelector('.project-context-scope')).toBeNull()
})

test('a viewer on Advanced tracked Queries gets exactly one scope trigger, in the row, without plan or setup reads', async () => {
  const { observed, page, queryClient, projectName } = await renderScopeRoute('/projects/project_citypoint/queries', trackingRoute(), { accountRole: 'viewer' })
  const keyOptions = { client: heyClient, path: { name: projectName } }
  expect(queryClient.getQueryState(getApiV1ProjectsByNameMeasurementSetupQueryKey(keyOptions))?.fetchStatus ?? 'idle').toBe('idle')
  expect(queryClient.getQueryState(getApiV1ProjectsByNameMeasurementPlanQueryKey(keyOptions))?.fetchStatus ?? 'idle').toBe('idle')

  expect(await page.findByText('Citypoint dentist')).toBeTruthy()
  const trigger = await rowTrigger(page.container)
  expect(trigger.textContent).toBe('Whole site')
  expect(page.container.querySelectorAll('.visibility-scope-trigger')).toHaveLength(1)
  expect(page.getByRole('region', { name: 'Tracked queries' }).querySelector('.visibility-scope-trigger')).toBeNull()
  // The row reads the body's own workspace key, so it adds no request.
  expect(observed.filter(url => url.pathname.endsWith('/query-tracking'))).toHaveLength(1)
  expect(observed.some(url => url.pathname.endsWith('/measurement-setup') || url.pathname.endsWith('/measurement-plan'))).toBe(false)
  const nav = page.getByRole('navigation', { name: 'Project sections' })
  // The open section is the current tab, not an entry inside More.
  expect(within(nav).getByRole('link', { name: 'Queries' }).getAttribute('aria-current')).toBe('page')
  fireEvent.click(within(nav).getByRole('button', { name: 'More' }))
  expect(within(nav).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
    'Opportunities', 'Conversions', 'Local presence', 'Backlinks', 'Change history',
  ])
})

test('a viewer without research access who opens Research gets the tracked table and the row trigger', async () => {
  const { observed, page } = await renderScopeRoute('/projects/project_citypoint/queries?queryWorkspace=research', trackingRoute(), { accountRole: 'viewer' })
  expect(await page.findByText('Citypoint dentist')).toBeTruthy()
  expect(page.queryByRole('tab', { name: 'Research' })).toBeNull()
  expect((await rowTrigger(page.container)).textContent).toBe('Whole site')
  expect(page.container.querySelectorAll('.visibility-scope-trigger')).toHaveLength(1)
  expect(observed.some(url => url.pathname.includes('/research'))).toBe(false)
})

test('a retired tracking scope is named in the row while the body keeps the recovery action', async () => {
  const { page, router } = await renderScopeRoute('/projects/project_citypoint/queries?measurementScope=group&measurementScopeKey=retired-group', trackingRoute())
  expect(await page.findByText('This saved group filter is unavailable in the current measurement.')).toBeTruthy()
  const row = contextRow(page.container)
  await waitFor(() => expect(row.querySelector('.project-context-scope')?.textContent).toBe('Saved scope unavailable'))
  expect(page.container.querySelector('.visibility-scope-trigger')).toBeNull()
  expect(within(row).queryByRole('button', { name: 'Show whole site' })).toBeNull()

  fireEvent.click(page.getByRole('button', { name: 'Show whole site' }))
  await waitForState(() => expect(router.state.location.search.measurementScope).toBe('project'))
  expect((await rowTrigger(page.container)).textContent).toBe('Whole site')
  expect(row.textContent).not.toContain(PROJECT_SCOPE_COPY.savedScopeUnavailable)
})

test('Simple tracked Queries have no scope trigger', async () => {
  const base = queryTrackingWorkspaceResponse()
  const simple = queryTrackingWorkspaceResponse({
    mode: 'simple', active: null, targets: [], groups: [], markets: [],
    scopeOptions: [{ id: 'project', label: 'Project', kind: 'project', targetCount: 1 }],
    tracked: base.tracked.map(row => ({ ...row, assignments: [] })),
  })
  const { page } = await renderScopeRoute('/projects/project_citypoint/queries', trackingRoute(simple, { plan: { active: null }, setup: simpleMeasurementSetupResponse() }))
  expect(await page.findByText('Citypoint dentist')).toBeTruthy()
  expect(page.container.querySelector('.visibility-scope-trigger')).toBeNull()
  expect(contextRow(page.container).querySelector('.project-context-scope')).toBeNull()
  const nav = page.getByRole('navigation', { name: 'Project sections' })
  // The open section is the current tab, not an entry inside More.
  expect(within(nav).getByRole('link', { name: 'Queries' }).getAttribute('aria-current')).toBe('page')
  fireEvent.click(within(nav).getByRole('button', { name: 'More' }))
  expect(within(nav).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
    'Opportunities', 'Conversions', 'Local presence', 'Backlinks', 'Change history', 'Project settings',
  ])
})

test.each([
  ['the Research workspace', '/projects/project_citypoint/queries?queryWorkspace=research'],
  ['the legacy Discovery route', '/projects/project_citypoint/discovery'],
])('%s has no scope trigger and no tracking read', async (_name, entry) => {
  const { observed, page } = await renderScopeRoute(entry, trackingRoute())
  expect(await page.findByRole('heading', { name: 'Describe your customer' })).toBeTruthy()
  expect(page.container.querySelector('.visibility-scope-trigger')).toBeNull()
  expect(contextRow(page.container).querySelector('.project-context-scope')).toBeNull()
  expect(observed.some(url => url.pathname.endsWith('/query-tracking'))).toBe(false)
})

test('the tracked Queries row picker closes on Escape or outside interaction, and keeps focus after a search selection', async () => {
  const base = queryTrackingWorkspaceResponse()
  const workspace = queryTrackingWorkspaceResponse({
    markets: [{ stableKey: 'new-york', label: 'New York', groupKey: 'north', usageEdges: [{ executionNodeKey: 'node-citypoint', targetKey: 'citypoint', queryId: 'query-citypoint' }] }],
    scopeOptions: [...base.scopeOptions!.slice(0, 2), { id: 'new-york', label: 'New York', kind: 'market', targetCount: 1, parentGroupIds: ['north'] }, base.scopeOptions![2]!],
  })
  const { page, router } = await renderScopeRoute('/projects/project_citypoint/queries', trackingRoute(workspace))
  expect(await page.findByText('Citypoint dentist')).toBeTruthy()
  const trigger = await rowTrigger(page.container)
  const details = trigger.closest('details')!
  fireEvent.click(trigger)
  expect(details.open).toBe(true)
  const search = within(details).getByRole('searchbox', { name: 'Search scopes' })

  search.focus()
  fireEvent.keyDown(search, { key: 'Escape' })
  expect(details.open).toBe(false)
  expect(document.activeElement).toBe(trigger)

  fireEvent.click(trigger)
  expect(details.open).toBe(true)
  fireEvent.pointerDown(search)
  expect(details.open).toBe(true)
  const querySearch = page.getByRole('searchbox', { name: 'Filter tracked queries' })
  querySearch.focus()
  fireEvent.pointerDown(querySearch)
  expect(details.open).toBe(false)
  expect(document.activeElement).toBe(querySearch)

  fireEvent.click(trigger)
  fireEvent.change(within(details).getByRole('searchbox', { name: 'Search scopes' }), { target: { value: 'New York' } })
  expect(within(details).queryByRole('button', { name: 'Select North' })).toBeNull()
  const option = within(details).getByRole('button', { name: 'Select New York' })
  option.focus()
  fireEvent.click(option)
  expect(details.open).toBe(false)
  expect(document.activeElement).toBe(trigger)
  await waitForState(() => expect(router.state.location.search).toMatchObject({ measurementScope: 'market', measurementScopeKey: 'new-york' }))
  expect(router.state.location.search.measurementMarketKey).toBeUndefined()
  await waitFor(() => expect(trigger.textContent).toBe('New York · Market'))
})

test('the tracked Queries row picker searches a large property list and browses nested Groups', async () => {
  const properties = Array.from({ length: 225 }, (_, index) => ({ stableKey: `property-${index}`, label: `Property ${index}` }))
  const workspace = queryTrackingWorkspaceResponse({
    targets: [{ stableKey: 'citypoint', label: 'Citypoint Dental' }, ...properties],
    groups: [
      { stableKey: 'metro', label: 'Metro', targetKeys: ['citypoint'] },
      { stableKey: 'north-east', label: 'North East', parentGroupKey: 'metro', targetKeys: ['citypoint'] },
    ],
    scopeOptions: [
      { id: 'project', label: 'Project', kind: 'project', targetCount: 226 },
      { id: 'metro', label: 'Metro', kind: 'group', targetCount: 1 },
      { id: 'north-east', label: 'North East', kind: 'group', targetCount: 1, parentGroupIds: ['metro'] },
      { id: 'citypoint', label: 'Citypoint Dental', kind: 'property', targetCount: 1, parentGroupIds: ['metro', 'north-east'] },
      ...properties.map(property => ({ id: property.stableKey, label: property.label, kind: 'property', targetCount: 1, parentGroupIds: [] })),
    ],
  })
  const { page, router } = await renderScopeRoute('/projects/project_citypoint/queries', trackingRoute(workspace))
  expect(await page.findByText('Citypoint dentist')).toBeTruthy()
  const trigger = await rowTrigger(page.container)
  const details = trigger.closest('details')!

  fireEvent.click(trigger)
  fireEvent.change(within(details).getByRole('searchbox', { name: 'Search scopes' }), { target: { value: 'Property 224' } })
  expect(within(details).queryByRole('button', { name: 'Select Property 223' })).toBeNull()
  fireEvent.click(within(details).getByRole('button', { name: 'Select Property 224' }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({ measurementScope: 'property', measurementScopeKey: 'property-224' }))
  await waitFor(() => expect(trigger.textContent).toBe('Property 224 · Property'))

  fireEvent.click(trigger)
  fireEvent.click(within(details).getByRole('button', { name: 'Back to all groups' }))
  expect(within(details).getByRole('button', { name: 'Select Metro' })).toBeTruthy()
  expect(within(details).queryByRole('button', { name: 'Select North East' })).toBeNull()
  expect(within(details).queryByRole('button', { name: 'Select Citypoint Dental' })).toBeNull()
  fireEvent.click(within(details).getByRole('button', { name: 'Browse Metro' }))
  expect(within(details).getByText('All properties in this group')).toBeTruthy()
  expect(within(details).getByText('Subgroups (1)', { selector: 'summary, summary > span' }).closest('details')!.open).toBe(true)
  expect(within(details).getByText('All properties (1)', { selector: 'summary, summary > span' }).closest('details')!.open).toBe(false)
  fireEvent.click(within(details).getByRole('button', { name: 'Select North East' }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({ measurementScope: 'group', measurementScopeKey: 'north-east' }))
  await waitFor(() => expect(trigger.textContent).toBe('North East · 1 property'))
}, 15_000)

test('AI Visibility makes one first-page request, normalizes without a history entry, and shows a new scope while it loads', async () => {
  let releaseNorth: (() => void) | undefined
  const northGate = new Promise<void>(resolve => { releaseNorth = resolve })
  const { observed, page, router } = await renderScopeRoute('/projects/project_citypoint', overviewRoute(async url => {
    if (url.searchParams.get('scopeKey') === 'north') {
      await northGate
      return jsonResponse(visibilityReportResponse({ mode: 'advanced', scope: 'group', scopeKey: 'north', scopeLabel: 'North', label: 'North Property' }))
    }
    return jsonResponse(visibilityReportResponse({ mode: 'advanced', queryClass: url.searchParams.get('queryClass') === 'all' ? 'all' : 'non-brand' }))
  }))
  const historyLength = router.history.length

  expect(await page.findByRole('heading', { name: 'AI Visibility' })).toBeTruthy()
  expect(await page.findByRole('button', { name: 'North' })).toBeTruthy()
  await waitForState(() => expect(router.state.location.search.queryClass).toBe('non-brand'))
  expect(router.history.length).toBe(historyLength)
  const trigger = await rowTrigger(page.container)
  expect(trigger.textContent).toBe('Whole site')
  const firstPages = observed.filter(url => url.pathname.endsWith('/visibility-report')
    && url.searchParams.get('limit') === '100' && !url.searchParams.has('cursor') && !url.searchParams.has('search') && !url.searchParams.has('queryKey'))
  expect(firstPages.map(url => url.searchParams.get('queryClass'))).toEqual(['non-brand'])

  fireEvent.click(trigger)
  fireEvent.click(within(trigger.closest('details')!).getByRole('button', { name: 'Select North' }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({ measurementScope: 'group', measurementScopeKey: 'north', queryClass: 'non-brand' }))
  // The URL owns the trigger, so it does not snap back while the report refreshes over previous data.
  await waitFor(() => expect(trigger.textContent).toBe('North · 1 property'))
  expect(page.queryByRole('status', { name: 'Loading AI visibility' })).toBeNull()
  expect(page.container.querySelector('.opacity-60')).toBeTruthy()
  expect(page.queryByRole('button', { name: 'Harbor House' })).toBeNull()
  expect(router.history.length).toBe(historyLength + 1)

  releaseNorth!()
  expect(await page.findByRole('button', { name: 'Harbor House' })).toBeTruthy()
  await waitFor(() => expect(page.container.querySelector('.opacity-60')).toBeNull())
  expect(trigger.textContent).toBe('North · 1 property')
  expect(observed.filter(url => url.pathname.endsWith('/visibility-report') && url.searchParams.get('scopeKey') === 'north' && url.searchParams.get('limit') === '100')).toHaveLength(1)
})

test.each([
  {
    kind: 'market',
    search: '?measurementScope=group&measurementScopeKey=north&measurementMarketKey=gone-market&queryClass=non-brand',
    details: { reason: 'retired-market', kind: 'market', key: 'gone-market' },
    recovery: VISIBILITY_SCOPE_RECOVERY_COPY.showAllMarkets,
    recovered: { measurementScope: 'group', measurementScopeKey: 'north', queryClass: 'non-brand' },
    trigger: 'North · 1 property',
  },
  {
    kind: 'group',
    search: '?measurementScope=group&measurementScopeKey=gone-group&queryClass=non-brand',
    details: { reason: 'retired-scope', kind: 'group', key: 'gone-group' },
    recovery: VISIBILITY_SCOPE_RECOVERY_COPY.showWholeSite,
    recovered: { measurementScope: 'project', queryClass: 'non-brand' },
    trigger: 'Whole site',
  },
] as const)('a retired $kind from the real error envelope is named in the row and recovered in the body', async ({ search, details, recovery, recovered, trigger }) => {
  const { page, router } = await renderScopeRoute(`/projects/project_citypoint${search}`, overviewRoute(url => {
    const retiredKey = url.searchParams.get(details.kind === 'market' ? 'marketKey' : 'scopeKey')
    if (retiredKey === details.key) {
      return jsonResponse({ error: { code: 'VALIDATION_ERROR', message: `${details.kind} "${details.key}" is not in this frozen definition.`, details } }, 400)
    }
    const scopeKey = url.searchParams.get('scopeKey')
    return jsonResponse(visibilityReportResponse({ mode: 'advanced', ...(scopeKey ? { scope: 'group' as const, scopeKey, scopeLabel: 'North' } : {}) }))
  }))

  expect(await page.findByRole('heading', { name: 'AI visibility unavailable' })).toBeTruthy()
  const row = contextRow(page.container)
  await waitFor(() => expect(row.querySelector('.project-context-scope')?.textContent).toBe(PROJECT_SCOPE_COPY.savedScopeUnavailable))
  expect(page.container.querySelector('.visibility-scope-trigger')).toBeNull()
  expect(page.queryByRole('button', { name: 'Retry' })).toBeNull()

  fireEvent.click(page.getByRole('button', { name: recovery }))
  await waitForState(() => expect(router.state.location.search).toMatchObject(recovered))
  expect(router.state.location.search.measurementMarketKey).toBeUndefined()
  if (details.kind === 'group') expect(router.state.location.search.measurementScopeKey).toBeUndefined()
  expect((await rowTrigger(page.container)).textContent).toBe(trigger)
  expect(row.textContent).not.toContain(PROJECT_SCOPE_COPY.savedScopeUnavailable)
})

const PROPERTY_MARKET = { id: 'north-market', label: 'North Market', kind: 'market' as const, targetCount: 1, parentGroupIds: ['north'] }

function measurementPlanV2WithMarket(assignedClass: 'branded' | 'non-brand' = 'non-brand') {
  const base = measurementPlanV2Response(4)
  return {
    active: {
      ...base.active,
      plan: {
        ...base.active.plan,
        assignments: base.active.plan.assignments.map(assignment => ({ ...assignment, queryClass: assignedClass })),
        reportingScopes: [{ stableKey: PROPERTY_MARKET.id, label: PROPERTY_MARKET.label, kind: 'market' as const, groupKey: 'north', usageEdges: base.active.plan.usageEdges }],
      },
    },
  }
}

function propertyScopeReport(queryClass: 'branded' | 'non-brand' = 'non-brand', market?: typeof PROPERTY_MARKET): VisibilityReportResponse {
  const report = visibilityReportResponse({ mode: 'advanced', queryClass, scope: 'property', scopeKey: 'harbor-house', scopeLabel: 'Harbor House' })
  report.scopeOptions.push(
    { id: 'harbor-house', label: 'Harbor House', kind: 'property', targetCount: 1, parentGroupIds: ['north'], marketKeys: [PROPERTY_MARKET.id] },
    PROPERTY_MARKET,
  )
  if (market) report.selection.market = market
  return report
}

function propertyOverviewResponse(queryClass: 'branded' | 'non-brand') {
  const metric = { state: 'available' as const, value: 0.5, numerator: 1, denominator: 2 }
  return {
    mode: 'active-v2' as const,
    scope: { kind: 'property' as const, key: 'harbor-house', label: 'Harbor House' },
    queryClass,
    measurement: { state: 'complete' as const, displayedRunId: 'run-synthetic', completed: 1, expected: 1, completedAt: '2026-08-02T12:05:00.000Z' },
    nextAction: { kind: 'none' as const },
    metrics: { propertiesMentioned: metric, mentionCoverage: metric, citationCoverage: metric, brandPresence: metric, sov: metric },
    properties: {
      items: [{ targetKey: 'harbor-house', label: 'Harbor House', mentionCoverage: metric, citationCoverage: metric, providers: [], flags: 0 }],
      nextCursor: null,
      totalEstimate: 1,
    },
    flags: { total: 0 },
  }
}

async function renderPropertyRoute(entry: string, assignedClass: 'branded' | 'non-brand' = 'non-brand') {
  const observed: URL[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin)
    observed.push(url)
    const path = decodeURIComponent(url.pathname)
    if (path.endsWith('/runs')) return jsonResponse([])
    if (path.endsWith('/measurement-plan')) return jsonResponse(measurementPlanV2WithMarket(assignedClass))
    if (path.endsWith('/measurement-setup')) {
      return jsonResponse({ state: 'operational', nextAction: 'view_measurement', mode: 'active-v2', activeRevision: 4, activeSchemaVersion: 2, draft: null })
    }
    if (path.endsWith('/visibility-report')) {
      return jsonResponse(propertyScopeReport(url.searchParams.get('queryClass') === 'non-brand' ? 'non-brand' : 'branded', PROPERTY_MARKET))
    }
    if (path.endsWith('/measurement-overview')) {
      return jsonResponse(propertyOverviewResponse(url.searchParams.get('queryClass') === 'branded' ? 'branded' : 'non-brand'))
    }
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: [entry] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )
  return { observed, page, router }
}

test('the AI Visibility row picker writes a single-market Group\'s market for a Property inside it, names that market, and writes none for the Group', async () => {
  // Server-declared links: North links exactly one market, and Harbor House sits in both.
  const withMarketLinks = (report: VisibilityReportResponse) => {
    report.scopeOptions = [
      { id: 'project', label: 'Whole site', kind: 'project', targetCount: 1 },
      { id: 'north', label: 'North', kind: 'group', targetCount: 1, marketKeys: [PROPERTY_MARKET.id] },
      { id: 'harbor-house', label: 'Harbor House', kind: 'property', targetCount: 1, parentGroupIds: ['north'], marketKeys: [PROPERTY_MARKET.id] },
      PROPERTY_MARKET,
    ]
    return report
  }
  const { page, router } = await renderScopeRoute('/projects/project_citypoint?queryClass=non-brand', overviewRoute(url => {
    const scopeKey = url.searchParams.get('scopeKey')
    if (scopeKey === 'harbor-house') return jsonResponse(withMarketLinks(propertyScopeReport('non-brand', url.searchParams.get('marketKey') === PROPERTY_MARKET.id ? PROPERTY_MARKET : undefined)))
    if (scopeKey === 'north') return jsonResponse(withMarketLinks(visibilityReportResponse({ mode: 'advanced', scope: 'group', scopeKey: 'north', scopeLabel: 'North' })))
    return jsonResponse(withMarketLinks(visibilityReportResponse({ mode: 'advanced' })))
  }))
  const trigger = await rowTrigger(page.container)
  await waitFor(() => expect(trigger.textContent).toBe('Whole site'))
  const details = trigger.closest('details')!

  fireEvent.click(trigger)
  fireEvent.click(within(details).getByRole('button', { name: MARKET_SCOPE_COPY.browse('North') }))
  fireEvent.click(within(details).getByRole('button', { name: MARKET_SCOPE_COPY.select('Harbor House') }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({
    measurementScope: 'property', measurementScopeKey: 'harbor-house', measurementMarketKey: PROPERTY_MARKET.id, queryClass: 'non-brand',
  }))
  // The trigger reads the market from the URL, so it names the drilldown's market.
  await waitFor(() => expect(trigger.textContent).toBe(`Harbor House · ${PROPERTY_MARKET.label}`))
  expect(router.state.location.search.runId).toBeUndefined()

  fireEvent.click(trigger)
  fireEvent.click(within(details).getByRole('button', { name: 'Back to all groups' }))
  fireEvent.click(within(details).getByRole('button', { name: MARKET_SCOPE_COPY.select('North') }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({ measurementScope: 'group', measurementScopeKey: 'north', queryClass: 'non-brand' }))
  expect(router.state.location.search.measurementMarketKey).toBeUndefined()
  await waitFor(() => expect(trigger.textContent).toBe('North · 1 property'))
}, 15_000)

test('the tracked Queries row picker drops a carried market when it changes scope', async () => {
  const { page, router } = await renderScopeRoute('/projects/project_citypoint/queries?measurementScope=group&measurementScopeKey=north&measurementMarketKey=new-york', trackingRoute())
  const trigger = await rowTrigger(page.container)
  await waitFor(() => expect(trigger.textContent).toBe('North · 1 property'))
  const details = trigger.closest('details')!

  fireEvent.click(trigger)
  fireEvent.change(within(details).getByRole('searchbox', { name: 'Search scopes' }), { target: { value: 'Citypoint' } })
  fireEvent.click(within(details).getByRole('button', { name: MARKET_SCOPE_COPY.select('Citypoint Dental') }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({ measurementScope: 'property', measurementScopeKey: 'citypoint' }))
  expect(router.state.location.search.measurementMarketKey).toBeUndefined()
  await waitFor(() => expect(trigger.textContent).toBe('Citypoint Dental · Property'))
})

test('a published Property scope opens the Property page, and every return keeps the report selection', async () => {
  const reportSearch = new URLSearchParams({
    measurementScope: 'property',
    measurementScopeKey: 'harbor-house',
    measurementMarketKey: PROPERTY_MARKET.id,
    queryClass: 'branded',
    measurementRunId: 'run-synthetic',
  })
  const { observed, page, router } = await renderPropertyRoute(`/projects/project_citypoint?${reportSearch}`)
  const hrefOf = (link: HTMLElement) => new URL(link.getAttribute('href')!, window.location.origin)

  // ProjectPage links by project name, not by the id this entry resolved.
  const projectPath = `/projects/${encodeURIComponent('Citypoint Dental NYC')}`
  const details = await page.findByRole('link', { name: 'Property details for Harbor House' })
  expect(hrefOf(details).pathname).toBe(`${projectPath}/properties/harbor-house`)
  expect(Object.fromEntries(hrefOf(details).searchParams)).toEqual(Object.fromEntries(reportSearch))

  fireEvent.click(details)
  expect(await page.findByRole('heading', { level: 1, name: 'Harbor House' })).toBeTruthy()
  // Property reads take no market, so the page states its wider scope instead
  // of implying the carried market filter applies to these numbers.
  const filtersButton = page.getByRole('button', { name: /Filters not applied/ })
  fireEvent.click(filtersButton)
  expect(page.getByRole('tooltip').textContent).toBe(`AI Visibility is filtered to ${PROPERTY_MARKET.label}, a saved check. This page shows the latest measurement for all markets and answer engines.`)
  expect((page.getByLabelText('Query type') as HTMLSelectElement).value).toBe('branded')
  const back = page.getByRole('link', { name: 'Back to AI Visibility' })
  expect(hrefOf(back).pathname).toBe(projectPath)
  expect(Object.fromEntries(hrefOf(back).searchParams)).toEqual(Object.fromEntries(reportSearch))
  // The market section compares markets, so its overview link returns to the whole site.
  const marketOverview = hrefOf(page.getByRole('link', { name: 'Open measurement overview' }))
  expect(marketOverview.pathname).toBe(projectPath)
  expect(Object.fromEntries(marketOverview.searchParams)).toEqual({ measurementScope: 'project', queryClass: 'branded', measurementRunId: 'run-synthetic' })

  fireEvent.change(page.getByLabelText('Query type'), { target: { value: 'non-brand' } })
  await waitFor(() => expect((page.getByLabelText('Query type') as HTMLSelectElement).value).toBe('non-brand'))
  expect(router.state.location.search).toMatchObject({ ...Object.fromEntries(reportSearch), queryClass: 'non-brand' })
  expect(router.state.location.search.runId).toBeUndefined()

  fireEvent.click(page.getByRole('link', { name: 'Back to AI Visibility' }))
  expect(await page.findByRole('link', { name: 'Property details for Harbor House' })).toBeTruthy()
  const returned = observed.filter(url => url.pathname.endsWith('/visibility-report')).at(-1)!
  expect(Object.fromEntries(returned.searchParams)).toMatchObject({
    scope: 'property', scopeKey: 'harbor-house', marketKey: PROPERTY_MARKET.id, queryClass: 'non-brand', runId: 'run-synthetic',
  })
}, 15_000)

test.each([
  ['a clean URL', '', 'non-brand'],
  ['an unclassified URL', '?queryClass=unknown', 'non-brand'],
  ['a clean URL for a branded-only Property', '', 'branded'],
] as const)('%s resolves the Property query type from its assignments and records it', async (_label, search, assignedClass) => {
  const { page, router } = await renderPropertyRoute(`/projects/project_citypoint/properties/harbor-house${search}`, assignedClass)

  expect(await page.findByRole('heading', { level: 1, name: 'Harbor House' })).toBeTruthy()
  await waitFor(() => {
    expect(router.state.location.search.queryClass).toBe(assignedClass)
    expect((page.getByLabelText('Query type') as HTMLSelectElement).value).toBe(assignedClass)
    expect(page.getByRole('link', { name: 'Back to AI Visibility' }).getAttribute('href')).toBe(`/projects/project_citypoint?queryClass=${assignedClass}`)
  })
  expect(page.queryByText(/Filters not applied/)).toBeNull()
})

test('Property details is offered only for a published Advanced Property scope outside embeds', async () => {
  const propertyPath = '/projects/project_citypoint?measurementScope=property&measurementScopeKey=harbor-house'

  const { page, projectName } = await renderScopeRoute(propertyPath, url => {
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse(measurementPlanV2Response(4))
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse(activeMeasurementSetupResponse(4))
    if (url.pathname.endsWith('/visibility-report')) return jsonResponse(propertyScopeReport())
    return undefined
  })
  const details = await page.findByRole('link', { name: 'Property details for Harbor House' })
  expect(details.getAttribute('href')).toContain(`/projects/${encodeURIComponent(projectName)}/properties/harbor-house?`)
  expect(details.getAttribute('href')).toContain('measurementScope=property&measurementScopeKey=harbor-house')
  page.unmount()

  const embedded = await renderAt(propertyPath, { enabled: true, projectTabs: ['overview'] }, { plan: measurementPlanV2Response(4), visibilityReport: propertyScopeReport() })
  // A cached operator plan and a property link must not replace the embedded
  // project overview with a single property's report.
  expectTrendChartFirst(embedded, true)
  expect(embedded).not.toContain('aria-label="AI visibility results"')
  expect(embedded).not.toContain('/properties/')

  // Simple projects keep their own overview; there is no Property to open.
  const simple = await renderAt(propertyPath)
  expect(simple).not.toContain('aria-label="AI visibility results"')
  expect(simple).not.toContain('/properties/')
})

const managedSchedule = {
  id: 'managed-schedule', projectId: 'project_citypoint', kind: 'answer-visibility',
  enabled: true, cronExpr: '0 6 * * *', timezone: 'UTC', providers: [],
  nextRunAt: '2026-09-08T06:00:00.000Z', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
}

test.each(['simple', 'advanced'] as const)('managed sweeps replaces the %s AI Visibility control for admins and viewers', async mode => {
  for (const accountRole of ['admin', 'viewer'] as const) {
    const html = await renderAt('/projects/project_citypoint', undefined,
      mode === 'advanced' ? { plan: measurementPlanV2Response(2), overview: measurementOverviewResponse() } : undefined,
      { managedSweeps: true, schedule: managedSchedule, accountRole, configureFixture(dashboard) {
        dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!.recentRuns = []
      } },
    )
    const page = renderedPage(html)
    const actions = sweepControls(page)
    expect(actions.querySelectorAll('button')).toHaveLength(0)
    expect(actions.querySelector('time')?.dateTime).toBe(managedSchedule.nextRunAt)
    expect(actions.textContent).toContain(MANAGED_SWEEPS_NEXT_LABEL)
    if (mode === 'advanced') {
      // No default range: Advanced renders no meta element at all, and the
      // actions hold nothing but the managed status.
      expect(page.querySelector('.project-context-meta')).toBeNull()
      expect(actions.querySelectorAll('p:not([role="status"])')).toHaveLength(0)
    }
    expect(html).not.toMatch(/Run AI Visibility check|Run measurement|Checking AI engines|Set up AI Visibility/)
  }
})

test('an Advanced explicit historical range updates the AI Visibility check label instead of context-row meta', async () => {
  pinClockIn2026()
  const { page } = await renderScopeRoute('/projects/project_citypoint?measurementFrom=2026-09-01T00:00:00.000Z&measurementTo=2026-09-08T23:59:59.999Z&queryClass=non-brand', url => {
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse(measurementPlanV2Response(4))
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse(activeMeasurementSetupResponse(4))
    if (url.pathname.endsWith('/visibility-report')) return jsonResponse(visibilityReportResponse({ mode: 'advanced' }))
    return undefined
  })
  // The range ends before today, so the page does not claim the newest check.
  const context = page.container.querySelector('.project-context-row')!
  await waitFor(() => expect(context.textContent).toContain('Latest check'))
  expect(context.textContent).not.toContain('Checked')
  expect(page.container.querySelector('.project-context-meta')).toBeNull()
  expect(page.container.textContent).not.toContain('2026-09-01 to 2026-09-08')
})

test.each([
  ['simple', 'queued'],
  ['advanced', 'running'],
] as const)('managed %s AI Visibility shows the %s sweep signal', async (mode, status) => {
  const html = await renderAt('/projects/project_citypoint', undefined, advancedSettings(mode),
    { managedSweeps: true, schedule: managedSchedule, configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.recentRuns = [{ ...project.recentRuns[0]!, kind: 'answer-visibility', status }]
    } },
  )
  const actions = sweepControls(html)
  expect(actions.querySelector('[role="status"]')?.textContent).toBe(MANAGED_SWEEPS_RUNNING_COPY)
  expect(actions.querySelector('time')).toBeNull()
  expect(actions.querySelector('button')).toBeNull()
})

test.each(['simple', 'advanced'] as const)('managed %s Settings locks the schedule but keeps the custom scan budget editable', async mode => {
  await renderAt('/projects/project_citypoint/settings?report=alerts&open=t-site-audit', undefined,
    mode === 'advanced' ? { plan: measurementPlanV2Response(2), overview: measurementOverviewResponse() } : undefined,
    {
      managedSweeps: true, schedule: managedSchedule, accountRole: 'admin',
      configureFixture(dashboard) {
        dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!.project.siteAuditMaxPages = 750
      },
      onScheduleReady(container) {
        const section = within(container).getByRole('heading', { name: 'What repeats' }).closest('section')!
        fireEvent.click(within(section).getByRole('button', { name: /^AI checks/ }))
        expect(section.textContent).toContain(MANAGED_SWEEPS_COPY)
        expect(within(section).queryByRole('button', { name: /Pause|Turn on|Save/ })).toBeNull()

        // Managed AI sweeps leave the Agent Readiness page budget editable.
        fireEvent.click(within(section).getByRole('button', { name: /^Agent Readiness/ }))
        expect((within(section).getByRole('combobox', { name: 'Pages to read' }) as HTMLSelectElement).value).toBe('750')
      },
    },
  )
})

test('managed AI Visibility does not label an active Agent Readiness audit scan as a sweep', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    managedSweeps: true, configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.recentRuns = [{ ...project.recentRuns[0]!, kind: 'site-audit', status: 'running' }]
    },
  })
  const checks = within(sweepControls(html))
  const status = checks.getByRole('status')
  expect(status.textContent).toBe(MANAGED_SWEEPS_UNAVAILABLE_COPY)
  expect(status.querySelector('time')).toBeNull()
  expect(checks.queryByRole('button')).toBeNull()
})

test('managed sweeps removes Simple empty-state launch instructions', async () => {
  const emptyMetrics = { ...ainycMetrics('all'), buckets: [], overall: { citationRate: null, cited: 0, total: 0, mentionRate: null, mentionedCount: 0 }, byProvider: {} }
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    managedSweeps: true, configureFixture: forceNoisyFreshVisibility, analyticsMetrics: emptyMetrics,
  })
  expect(within(sweepControls(html)).getByRole('status').textContent).toBe(MANAGED_SWEEPS_UNAVAILABLE_COPY)
  expect(html).toContain('The trend starts with the next check')
  expect(html).not.toMatch(/Run another check|Complete your first AI Visibility check|Run AI Visibility check|Engine results appear after the first AI Visibility check/)
})

test('legacy managedSweeps alone still leaves Agent Readiness audit scan controls available', async () => {
  const html = await renderAt('/projects/project_citypoint/agent-readiness', undefined, undefined, { managedSweeps: true })
  expect(html).toMatch(/Scan the site|Scan again|Checking scan/)
  expect(within(renderedPage(html)).queryByRole('group', { name: 'AI Visibility checks' })).toBeNull()
})

test('managed sweeps replaces the global batch sweep control', async () => {
  const original = await renderAt('/runs')
  expect(original).toContain('Run a check')
  const managed = await renderAt('/runs', undefined, undefined, { managedSweeps: true })
  expect(managed).not.toContain('Run a check')
  expect(managed).toContain(MANAGED_SWEEPS_COPY)
})

// Reverses #1108's deliberate Agent Readiness exclusion when site-audit is opted in.
// The legacy boolean alone remains answer-visibility-only (asserted above).
test.each(['simple', 'advanced'] as const)('managed run kinds remove %s Agent Readiness viewer launches and show the actual schedule', async mode => {
  const html = await renderAt('/projects/project_citypoint/agent-readiness', undefined,
    mode === 'advanced' ? { plan: measurementPlanV2Response(2), overview: measurementOverviewResponse() } : undefined,
    { managedRunKinds: ['answer-visibility', 'site-audit'], accountRole: 'viewer',
      scanSchedule: { ...managedSchedule, kind: 'site-audit', nextRunAt: '2026-10-01T06:00:00.000Z' },
    },
  )
  expect(html).not.toMatch(/Run scan|Checking scan|Scan settings|Check dead links/)
  expect(html).toContain('Next scan')
  expect(html).toContain('Thursday 1 Oct, 06:00 UTC')
  const container = document.createElement('div')
  container.innerHTML = html
  expect(container.querySelector('time[datetime="2026-10-01T06:00:00.000Z"]')).not.toBeNull()
})

test.each(['simple', 'advanced'] as const)('managed %s Agent Readiness hides the cold URL recovery button without losing failure copy', async mode => {
  const html = await renderAt('/projects/project_citypoint/agent-readiness?siteHealthRunId=run_failed', undefined,
    mode === 'advanced' ? { plan: measurementPlanV2Response(2), overview: measurementOverviewResponse() } : undefined,
    { managedRunKinds: ['site-audit'], accountRole: 'viewer', failedScanHandoff: true },
  )
  expect(html).toContain('Scan failed')
  expect(html).toContain('The crawl could not reach the sitemap.')
  expect(html).not.toMatch(/Run scan|Scan settings|Check dead links|Scan again|Scan the site/)
})

test.each(['simple', 'advanced'] as const)('managed %s Agent Readiness keeps admin scan controls', async mode => {
  const html = await renderAt('/projects/project_citypoint/agent-readiness', undefined,
    mode === 'advanced' ? { plan: measurementPlanV2Response(2), overview: measurementOverviewResponse() } : undefined,
    { managedRunKinds: ['site-audit'], accountRole: 'admin' },
  )
  expect(html).toMatch(/Scan the site|Scan again/)
  expect(html).not.toContain('Scans are run by your Canonry team')
})

// The API helpers cover omitted, empty and legacy configuration. Exercise
// both portfolio modes on every route with one unmanaged configuration each.
test.each(['', '/agent-readiness', '/history'])('unmanaged viewers retain the project route (%s)', async suffix => {
  for (const mode of ['simple', 'advanced'] as const) {
    const html = await renderAt(`/projects/project_citypoint${suffix}`, undefined, advancedSettings(mode), {
      accountRole: 'viewer',
      managedRunKinds: mode === 'advanced' ? [] : undefined,
    })
    const doc = renderedPage(html)
    expect(within(doc).getByRole('heading', { level: 1, name: 'Citypoint Dental NYC' })).toBeTruthy()
    expect(html).not.toContain('Scans are run by your Canonry team')
    expect(html).not.toContain(MANAGED_SWEEPS_COPY)
    if (suffix === '') {
      expect(within(sweepControls(doc)).getByRole('button', { name: /AI Visibility check running|Checking AI engines|Set up AI Visibility|Run AI Visibility check/ }).hasAttribute('disabled')).toBe(true)
      if (mode === 'simple') expectTrendChartFirst(doc)
      else expect(doc.querySelector('.visibility-scope-trigger')?.textContent).toBe('Whole site')
    } else {
      expect(within(doc).queryByRole('group', { name: 'AI Visibility checks' })).toBeNull()
      if (suffix === '/agent-readiness') expect(within(doc).getByRole('heading', { name: 'This site has not been scanned' })).toBeTruthy()
      else expect(within(within(doc).getByRole('tablist', { name: 'Project history views' })).getByRole('tab', { name: 'Made by someone' }).getAttribute('aria-selected')).toBe('true')
    }
  }
})

function whatRepeatsSection(html: string) {
  return within(renderedPage(html)).getByRole('heading', { level: 2, name: 'What repeats' }).closest('section')!
}

function advancedSettings(mode: 'simple' | 'advanced') {
  return mode === 'advanced' ? { plan: measurementPlanV2Response(2), overview: measurementOverviewResponse() } : undefined
}

function projectSettingsReads(mode: 'simple' | 'advanced') {
  return (url: URL) => {
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse(mode === 'advanced' ? measurementPlanV2Response(2) : { active: null })
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse(mode === 'advanced' ? activeMeasurementSetupResponse(2) : simpleMeasurementSetupResponse())
    if (url.pathname.endsWith('/schedules') || url.pathname.endsWith('/notifications')) return jsonResponse([])
    return undefined
  }
}

test.each(['simple', 'advanced'] as const)('%s project keeps Project settings in More and preserves the dashboard URL state', async mode => {
  const dashboardState = { queryClass: 'branded', measurementScope: 'market', measurementScopeKey: 'metro-alpha' }
  const { page, router, projectName } = await renderScopeRoute(
    `/projects/project_citypoint?${new URLSearchParams({ ...dashboardState, onboarding: 'first-run' })}`,
    projectSettingsReads(mode),
    { accountRole: 'admin' },
  )

  const menu = openProjectMenu(await page.findByRole('navigation', { name: 'Project sections' }))
  fireEvent.click(menu.getByRole('menuitem', { name: 'Project settings' }))
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe(`/projects/${projectName}/settings`))
  expect(router.state.location.search).toMatchObject(dashboardState)
  // A one-shot onboarding trigger is not dashboard state.
  expect(router.state.location.search.onboarding).toBeUndefined()
  await page.findByRole('heading', { name: 'Project settings' })
  fireEvent.click(within(page.getByRole('radiogroup', { name: 'Project settings sections' })).getByRole('radio', { name: 'Schedule and alerts' }))
  fireEvent.click(await page.findByRole('button', { name: /^Data updates/ }))
  fireEvent.change(await page.findByLabelText('Separate schedule for an integration'), { target: { value: 'bing-inspect-sitemap' } })
  expect((await page.findByLabelText('Repeats') as HTMLSelectElement).value).toBe('none')
  expect(router.state.location.search).toMatchObject(dashboardState)
  const nav = page.getByRole('navigation', { name: 'Project sections' })
  expect(within(nav).queryByRole('link', { name: 'Project settings' })).toBeNull()
  const more = within(nav).getByRole('button', { name: 'More', current: true })
  fireEvent.keyDown(more, { key: 'ArrowUp' })
  const settings = within(nav).getByRole('menuitem', { name: 'Project settings', current: 'page' })
  expect(document.activeElement).toBe(settings)
  expect(within(nav).getAllByRole('menuitem', { current: 'page' })).toEqual([settings])
})

test.each(['simple', 'advanced'] as const)('%s project hides Settings navigation and configuration from a viewer', async mode => {
  const { page, router, observed, projectName } = await renderScopeRoute('/projects/project_citypoint/settings', projectSettingsReads(mode), { accountRole: 'viewer' })

  expect(await page.findByRole('heading', { name: 'Project settings unavailable' })).toBeTruthy()
  expect(page.getByRole('heading', { level: 1, name: 'Citypoint Dental NYC' })).toBeTruthy()
  expect(page.queryByRole('group', { name: 'AI Visibility checks' })).toBeNull()
  expect(page.container.textContent).not.toContain('Scans are run by your Canonry team')
  expect(page.container.textContent).not.toContain(MANAGED_SWEEPS_COPY)
  expect(page.queryByRole('link', { name: 'Project settings', exact: true })).toBeNull()
  expect(page.getByText('Your account has view-only access to this project.')).toBeTruthy()
  expect(page.queryByRole('heading', { name: 'Project settings', exact: true })).toBeNull()
  expect(page.queryByRole('region', { name: 'Agent Readiness audit scans' })).toBeNull()
  expect(page.queryByRole('heading', { name: 'Scheduled runs' })).toBeNull()
  expect(page.queryByRole('heading', { name: 'Notifications' })).toBeNull()
  expect(observed.some(url => url.pathname.endsWith('/notifications'))).toBe(false)

  fireEvent.click(page.getByRole('link', { name: 'Return to overview' }))
  await waitForState(() => expect(router.state.location.pathname).toBe(`/projects/${projectName}`))
  const menu = openProjectMenu(await page.findByRole('navigation', { name: 'Project sections' }))
  expect(menu.queryByRole('menuitem', { name: 'Project settings' })).toBeNull()
})

test.each(['simple', 'advanced'] as const)('%s Settings hides the page budget control from a managed project writer and an embed', async mode => {
  const projectWriter = { id: 'key-project-writer', scopes: ['*'], projectId: 'project_citypoint', readOnly: false }
  const cases = [
    { label: 'managed project writer', embed: undefined, options: { apiKey: projectWriter, managedRunKinds: ['site-audit' as const] } },
    { label: 'embed', embed: { enabled: true, projectTabs: ['settings'] }, options: {} },
  ]
  for (const { label, embed, options } of cases) {
    const html = await renderAt('/projects/project_citypoint/settings?report=alerts&open=t-site-audit', embed, advancedSettings(mode), {
      ...options,
      configureFixture(dashboard) {
        dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!.project.siteAuditMaxPages = 2_500
      },
    })
    const section = whatRepeatsSection(html)
    if (!embed) {
      expect(section.textContent, label).toContain(MANAGED_SCANS_COPY)
    }
    expect(within(section).queryByRole('combobox', { name: 'Pages to read' }), label).toBeNull()
    expect(within(section).queryByRole('button', { name: /Save|Cancel/ }), label).toBeNull()
  }
})

test.each(['simple', 'advanced'] as const)('%s Settings lets a project writer edit the page budget when Agent Readiness audit scans are not managed', async mode => {
  const html = await renderAt('/projects/project_citypoint/settings?report=alerts&open=t-site-audit', undefined, advancedSettings(mode), {
    apiKey: { id: 'key-project-writer', scopes: ['*'], projectId: 'project_citypoint', readOnly: false },
    managedRunKinds: ['answer-visibility'],
  })
  const select = within(whatRepeatsSection(html)).getByRole('combobox', { name: 'Pages to read' }) as HTMLSelectElement
  expect(select.value).toBe('full')
})

test.each(['simple', 'advanced'] as const)('%s Settings saves the page budget through the project PATCH without touching other fields', async mode => {
  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.project.siteAuditMaxPages = 2_500
  project.recentRuns = []
  fixture.dashboard.runs = []

  const patches: Array<Record<string, unknown>> = []
  let stored: Record<string, unknown> = { ...project.project, aliases: ['A1 Citypoint'] }
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(String(input))
    const url = new URL(request.url, window.location.origin)
    const path = decodeURIComponent(url.pathname)
    if (path.endsWith(`/projects/${project.project.name}`)) {
      if (request.method === 'PATCH' || request.method === 'PUT') {
        const body = await request.clone().json() as Record<string, unknown>
        patches.push(body)
        stored = { ...stored, ...body }
      }
      return jsonResponse(stored)
    }
    if (path.endsWith('/projects')) return jsonResponse([stored])
    if (path.endsWith('/measurement-plan')) return jsonResponse(mode === 'advanced' ? measurementPlanV2Response(2) : { active: null })
    if (path.endsWith('/measurement-setup')) return jsonResponse(mode === 'advanced' ? activeMeasurementSetupResponse(2) : simpleMeasurementSetupResponse())
    if (path.endsWith('/schedules') || path.endsWith('/notifications') || path.endsWith('/runs')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (mode === 'advanced') {
    queryClient.setQueryData(getApiV1ProjectsByNameMeasurementPlanQueryKey({ client: heyClient, path: { name: project.project.name } }), measurementPlanV2Response(2))
  }
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint/settings?report=alerts&open=t-site-audit'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  const select = await page.findByRole('combobox', { name: 'Pages to read' }) as HTMLSelectElement
  expect(select.value).toBe('2500')

  fireEvent.change(select, { target: { value: '10000' } })
  const section = select.closest('section')!
  fireEvent.click(within(section).getByRole('button', { name: 'Save', exact: true }))
  await waitForState(() => expect(patches).toHaveLength(1))
  expect(patches[0]!.siteAuditMaxPages).toBe(10_000)
  const cached = queryClient.getQueryData(getApiV1ProjectsByNameQueryKey({ client: heyClient, path: { name: project.project.name } })) as { siteAuditMaxPages?: number | null } | undefined
  expect(cached?.siteAuditMaxPages).toBe(10_000)

  // Full site saves null, which the server stores as "no budget".
  fireEvent.click(within(section).getByRole('button', { name: /^Agent Readiness/ }))
  const selectAgain = await page.findByRole('combobox', { name: 'Pages to read' }) as HTMLSelectElement
  fireEvent.change(selectAgain, { target: { value: 'full' } })
  fireEvent.click(within(section).getByRole('button', { name: 'Save', exact: true }))
  await waitForState(() => expect(patches).toHaveLength(2))
  expect(patches[1]).toHaveProperty('siteAuditMaxPages', null)
})
