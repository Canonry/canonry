import { expect, onTestFinished } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { fireEvent, render, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import type { CompetitorLandscapeResponse, EmbedClientConfig, MeasurementPlanResponse, MeasurementPlanV2, VisibilityReportResponse } from '@canonry/canonry-contracts'
import { runPreviewDtoSchema, queryTrackingWorkspaceResponseSchema, visibilityReportResponseSchema } from '@canonry/canonry-contracts'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { heyClient } from '../src/api.js'
import { parseVisibilitySelection, visibilityReportFirstPageQuery } from '../src/lib/measurement-view-url.js'
import type { VisibilitySelectionState } from '../src/lib/measurement-view-url.js'
import { AINYC_LATEST_RUN, ainycComparison, ainycEvidence } from './ainyc-visibility-fixture.js'
import { waitForState } from './wait-for-state.js'
import {
  getApiV1CdpStatusQueryKey,
  getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey,
  getApiV1ProjectsByNameAgentReadinessRunsQueryKey,
  getApiV1ProjectsByNameMeasurementOverviewInfiniteQueryKey,
  getApiV1ProjectsByNameMeasurementPlanQueryKey,
  getApiV1ProjectsByNameMeasurementSetupQueryKey,
  getApiV1ProjectsByNameMeasurementReportQueryKey,
  getApiV1ProjectsByNameQueriesQueryKey,
  getApiV1ProjectsByNameAnalyticsCompetitorsQueryKey,
  getApiV1ProjectsByNameSchedulesQueryKey,
  getApiV1ProjectsByNameScheduleQueryKey,
  getApiV1ProjectsByNameRunAdmissionQueryKey,
  getApiV1ProjectsByNameVisibilityReportQueryKey,
} from '@canonry/canonry-api-client/react-query'

export const simpleRunPreview = runPreviewDtoSchema.parse({
  mode: 'simple', revision: null, queryCount: 1, assignmentCount: 1,
  queryClasses: [{ queryClass: 'non-brand', queryCount: 1, assignmentCount: 1 }],
  requestCount: 1, expectedRequestCount: 1,
  engines: [{ provider: 'claude', models: ['test-model'], requestCount: 1, expectedRequestCount: 1, available: true }],
  locations: [{ location: null, requestCount: 1 }],
  admission: { refused: false, retryAfter: null, providers: {} }, activeRunId: null, canStart: true, blockedReason: null,
})

export type EmbedBlock = Pick<EmbedClientConfig, 'enabled' | 'views' | 'projectTabs'>

/** The Simple overview opens on the trend chart: no Visibility card or table above it. */
export function expectTrendChartFirst(page: string | ParentNode) {
  const doc = typeof page === 'string' ? new DOMParser().parseFromString(page, 'text/html') : page
  expect(doc.querySelector('#overview-brief-title')).toBeNull()
  expect(doc.querySelector('table[aria-label="Visibility by query type"]')).toBeNull()
  expect(doc.querySelector('.av-card-title')?.textContent).toBe('AI answers over time')
}

export async function renderAt(
  pathname: string,
  embed?: EmbedBlock,
  measurement?: {
    plan: MeasurementPlanResponse
    setup?: ReturnType<typeof measurementSetupResponse>
      | ReturnType<typeof simpleMeasurementSetupResponse>
      | ReturnType<typeof activeMeasurementSetupResponse>
    report?: ReturnType<typeof measurementReportResponse>
    overview?: ReturnType<typeof measurementOverviewResponse>
    overviewKey?: { scope?: 'all' | 'group'; groupKey?: string; queryClass?: 'all' | 'non-brand' | 'branded' }
    competitorLandscape?: ReturnType<typeof competitorLandscapeResponse> | CompetitorLandscapeResponse
    competitorLandscapeKey?: {
      window?: '7d' | '30d' | '90d' | 'all'
      queryClass?: 'all' | 'non-brand' | 'branded'
      groupKey?: string
      scope?: 'all-markets'
    }
    visibilityReport?: VisibilityReportResponse
  },
  /**
   * `seedPlan: false` leaves the measurement-plan query unseeded, which is the
   * cold-navigation state: the read is in flight and the surface is not yet
   * decidable. These render one synchronous pass, so an unseeded query stays
   * pending for the whole render.
   */
  options: {
    cdpStatus?: { connected: boolean; endpoint: string; browserVersion?: string; targets: [] }
    schedule?: unknown
    managedSweeps?: boolean
    managedRunKinds?: NonNullable<NonNullable<Window['__CANONRY_CONFIG__']>['dashboard']>['managedRunKinds']
    scanSchedule?: unknown
    failedScanHandoff?: boolean
    accountRole?: 'admin' | 'viewer'
    seedPlan?: boolean
    seedVisibilityReport?: boolean
    apiKey?: { id: string; scopes: string[]; projectId: string | null; readOnly: boolean }
    queries?: Array<{ id: string; query: string; createdAt: string }>
    settleReadiness?: boolean
    onScheduleReady?: (container: HTMLElement) => void
    readiness?: boolean
    configureFixture?: (dashboard: ReturnType<typeof createDashboardFixture>['dashboard']) => void
    /**
     * The status of this project's most recent readable Agent Readiness audit scan, or
     * undefined for a project that has never been scanned (what the
     * fresh-project fixtures mean).
     */
    siteHealthScan?: 'completed' | 'partial' | 'failed'
    /** GET /analytics/metrics for every window, so the trend and What changed render in one pass. */
    analyticsMetrics?: unknown
    /** Canonical report for the By engine card, scoped separately from the report workspace. */
    engineReport?: VisibilityReportResponse
    /** GET /run-admission: whether the next sweep would be refused, or leave providers out. */
    runAdmission?: unknown
  } = {},
): Promise<string> {
  if (embed) window.__CANONRY_CONFIG__ = { embed }
  else delete window.__CANONRY_CONFIG__
  if (options.managedSweeps !== undefined || options.managedRunKinds !== undefined) {
    window.__CANONRY_CONFIG__ = { ...window.__CANONRY_CONFIG__, dashboard: { managedSweeps: options.managedSweeps, managedRunKinds: options.managedRunKinds } }
  }

  const fixture = createDashboardFixture({})
  options.configureFixture?.(fixture.dashboard)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const projectName = fixture.dashboard.projects.find(project => project.project.id === 'project_citypoint')!.project.name
  if (options.analyticsMetrics !== undefined) {
    // The trend's key carries its window, competitor frame and sweep revision; the prefix seeds all of them.
    queryClient.setQueryDefaults(['analytics-metrics'], { initialData: options.analyticsMetrics })
  }
  if (options.engineReport !== undefined) {
    queryClient.setQueryData([{ ...getApiV1ProjectsByNameVisibilityReportQueryKey({ client: heyClient, path: { name: projectName }, query: { queryClass: 'all', limit: 1 } })[0], tags: ['none'] }], options.engineReport)
  }
  if (options.cdpStatus !== undefined) {
    queryClient.setQueryData(
      getApiV1CdpStatusQueryKey({ client: heyClient }),
      options.cdpStatus,
    )
  }
  queryClient.setQueryData(
    getApiV1ProjectsByNameQueriesQueryKey({ client: heyClient, path: { name: projectName } }),
    options.queries ?? [],
  )
  if (options.schedule !== undefined) {
    queryClient.setQueryData(
      getApiV1ProjectsByNameScheduleQueryKey({ client: heyClient, path: { name: projectName }, query: { kind: 'answer-visibility' } }),
      options.schedule,
    )
    queryClient.setQueryData(
      getApiV1ProjectsByNameSchedulesQueryKey({ client: heyClient, path: { name: projectName } }),
      [options.schedule],
    )
  }
  if (options.runAdmission !== undefined) {
    for (const selection of ['manual', 'scheduled'] as const) {
      queryClient.setQueryData(getApiV1ProjectsByNameRunAdmissionQueryKey({ client: heyClient, path: { name: projectName }, query: { selection } }), options.runAdmission)
    }
  }
  if (options.scanSchedule !== undefined) {
    queryClient.setQueryData(
      getApiV1ProjectsByNameScheduleQueryKey({ client: heyClient, path: { name: projectName }, query: { kind: 'site-audit' } }),
      options.scanSchedule,
    )
  }
  queryClient.setQueryData(
    getApiV1ProjectsByNameAgentReadinessRunsQueryKey({ client: heyClient, path: { name: projectName }, query: { limit: 20 } }),
    {
      project: projectName,
      scans: options.siteHealthScan
        ? [{
            runId: 'run_scanned',
            status: options.siteHealthScan,
            createdAt: '2026-09-01T00:00:00.000Z',
            startedAt: '2026-09-01T00:00:00.000Z',
            finishedAt: '2026-09-01T00:05:00.000Z',
            hasCrawlData: options.siteHealthScan !== 'failed',
          }]
        : [],
    },
  )
  if (options.failedScanHandoff) {
    queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
      client: heyClient, path: { name: projectName, runId: 'run_failed' },
    }), { project: projectName, runId: 'run_failed', status: 'failed', phase: 'failed', attempt: null,
      layout: { state: 'pending', layoutVersion: null, failureCode: null, updatedAt: null },
      error: 'The crawl could not reach the sitemap.',
    })
  }
  if (options.seedPlan !== false) {
    queryClient.setQueryData(
      getApiV1ProjectsByNameMeasurementPlanQueryKey({ client: heyClient, path: { name: projectName } }),
      measurement?.plan ?? { active: null },
    )
  }
  const settledSetup = options.settleReadiness
    ? {
        ...(measurement?.setup ?? simpleMeasurementSetupResponse()),
        answerVisibilityProviderReady: options.readiness
          ?? measurement?.setup?.answerVisibilityProviderReady
          ?? false,
      }
    : measurement?.setup
  if (settledSetup) {
    queryClient.setQueryData(
      getApiV1ProjectsByNameMeasurementSetupQueryKey({ client: heyClient, path: { name: projectName } }),
      settledSetup,
    )
  }
  if (measurement?.report && measurement.plan.active) {
    queryClient.setQueryData(
      getApiV1ProjectsByNameMeasurementReportQueryKey({
        client: heyClient,
        path: { name: projectName },
        query: { revision: measurement.plan.active.revision },
      }),
      measurement.report,
    )
  }
  if (measurement?.overview) {
    // Seed under the EXACT scope/class the page is expected to request. A test
    // that seeds `all` and asserts a group rendered proves nothing: the page
    // would read the seeded `all` page either way. Seeding only the group key
    // is what makes "did the URL drive the request?" observable — get it wrong
    // and the surface paints a skeleton instead.
    const q = {
      scope: measurement.overviewKey?.scope ?? 'all',
      ...(measurement.overviewKey?.groupKey ? { groupKey: measurement.overviewKey.groupKey } : {}),
      queryClass: measurement.overviewKey?.queryClass ?? 'all',
      limit: 50,
    }
    queryClient.setQueryData(
      getApiV1ProjectsByNameMeasurementOverviewInfiniteQueryKey({
        client: heyClient,
        path: { name: projectName },
        query: q,
      }),
      { pages: [measurement.overview], pageParams: [{ path: { name: projectName }, query: q }] },
    )
  }
  if (measurement?.competitorLandscape) {
    const q = {
      window: measurement.competitorLandscapeKey?.window ?? '30d',
      // Advanced history follows the shared query-type selection. Simple
      // history retains its separate non-brand share-of-voice scope.
      queryClass: measurement.plan.active?.plan.schemaVersion === 2
        ? measurement.competitorLandscapeKey?.queryClass ?? 'all'
        : 'non-brand',
      ...(measurement.competitorLandscapeKey?.groupKey ? { groupKey: measurement.competitorLandscapeKey.groupKey } : {}),
      ...(measurement.competitorLandscapeKey?.scope ? { scope: measurement.competitorLandscapeKey.scope } : {}),
    }
    queryClient.setQueryData(
      getApiV1ProjectsByNameAnalyticsCompetitorsQueryKey({
        client: heyClient,
        path: { name: projectName },
        query: q,
      }),
      measurement.competitorLandscape,
    )
  }
  if (options.seedVisibilityReport !== false) {
    const url = new URL(pathname, 'http://localhost')
    const selection = parseVisibilitySelection(Object.fromEntries(url.searchParams.entries()))
    const report = measurement?.visibilityReport ?? visibilityReportResponse({
        mode: measurement?.plan?.active?.plan.schemaVersion === 2 ? 'advanced' : 'simple',
        queryClass: selection.queryClass,
        scope: selection.measurementScope,
        scopeKey: selection.measurementScopeKey,
      })
    // Fresh-project fixtures must not be seeded with a measured report.
    const project = fixture.dashboard.projects.find(entry => entry.project.name === projectName)!
    if (!measurement && options.configureFixture && project.queryCounts.total === 0) {
      report.selection.run.id = null
      report.selection.measurement.state = 'not-measured'
      report.selection.measurement.completedAt = null
      report.populations = []
    }
    queryClient.setQueryData(
      getApiV1ProjectsByNameVisibilityReportQueryKey(visibilityReportQuery(projectName, selection)), report,
    )
  }
  const router = createAppRouter(queryClient, { initialEntries: [pathname] })
  await router.load()

  const tree = (
    <AccountProvider account={options.accountRole ? { name: 'operator', role: options.accountRole } : null} apiKey={options.apiKey}>
      <QueryClientProvider client={queryClient}>
        <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
          <RouterProvider router={router} />
        </DashboardProvider>
      </QueryClientProvider>
    </AccountProvider>
  )
  if ((!options.settleReadiness || !settledSetup) && !options.onScheduleReady) return renderToStaticMarkup(tree)

  // Sweep-readiness assertions need the authoritative refetch to settle. Most
  // route snapshots intentionally stay synchronous; this opt-in branch mounts
  // only the tests that make a claim about the post-fetch sweep action.
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    if (decodeURIComponent(url.pathname).endsWith('/measurement-setup')) {
      return jsonResponse(settledSetup ?? simpleMeasurementSetupResponse())
    }
    if (url.pathname.endsWith('/schedules')) return jsonResponse(options.schedule ? [options.schedule] : [])
    if (url.pathname.endsWith('/schedule') && options.schedule) return jsonResponse(options.schedule)
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  let page: ReturnType<typeof render> | undefined
  try {
    page = render(tree)
    if (options.settleReadiness) await waitForState(() => {
      expect(queryClient.getQueryState(
        getApiV1ProjectsByNameMeasurementSetupQueryKey({ client: heyClient, path: { name: projectName } }),
      )?.fetchStatus).toBe('idle')
    })
    if (options.onScheduleReady) await waitForState(() => {
      expect(queryClient.getQueryState(
        getApiV1ProjectsByNameSchedulesQueryKey({ client: heyClient, path: { name: projectName } }),
      )?.fetchStatus).toBe('idle')
    })
    options.onScheduleReady?.(page.container)
    return page.container.innerHTML
  } finally {
    page?.unmount()
    globalThis.fetch = realFetch
  }
}

export function visibilityReportQuery(projectName: string, selection: VisibilitySelectionState) {
  return { client: heyClient, path: { name: projectName }, query: visibilityReportFirstPageQuery(selection) }
}

export function visibilityReportResponse(overrides: {
  mode?: 'simple' | 'advanced'
  queryClass?: 'all' | 'non-brand' | 'branded' | 'unknown'
  scope?: 'project' | 'group' | 'market' | 'property'
  scopeKey?: string
  scopeLabel?: string
  label?: string
  targetKey?: string
  queryKey?: string
  nextCursor?: string | null
  total?: number
  evidence?: boolean
} = {}): VisibilityReportResponse {
  const mode = overrides.mode ?? 'simple'
  const queryClass = overrides.queryClass ?? 'non-brand'
  const scopeKind = overrides.scope ?? 'project'
  const scopeId = scopeKind === 'project' ? 'project' : overrides.scopeKey ?? `${scopeKind}-synthetic`
  const scopeLabel = overrides.scopeLabel ?? (scopeKind === 'project' ? 'Whole site' : 'North')
  const rate = { numerator: 1, denominator: 1, rate: 1 }
  const classes = queryClass === 'all'
    ? ['branded', 'non-brand', 'unknown'] as const
    : [queryClass]
  const revision = mode === 'advanced' ? 4 : null
  const query = overrides.label ?? 'Harbor House'
  const queryKey = overrides.queryKey ?? 'visibility-query-old'
  const total = overrides.total ?? 1

  return visibilityReportResponseSchema.parse({
    selection: {
      mode,
      queryClass,
      scope: { id: scopeId, label: scopeLabel, kind: scopeKind, targetCount: 1 },
      provider: null,
      model: null,
      location: { kind: 'all' },
      time: { from: null, to: null },
      revision,
      run: { id: 'run-synthetic', explicit: false },
      provenance: mode === 'advanced'
        ? { kind: 'frozen-advanced', definitionRevision: 4 }
        : { kind: 'frozen-simple', definitionRevision: null },
      measurement: {
        state: 'measured',
        activeRevision: revision,
        measuredRevision: revision,
        awaitingSweep: false,
        pendingAssignmentCount: 0,
        completedAt: '2026-08-02T12:05:00.000Z',
      },
      availability: { state: 'available' },
    },
    scopeOptions: [
      { id: 'project', label: 'Whole site', kind: 'project', targetCount: 1 },
      { id: 'north', label: 'North', kind: 'group', targetCount: 1 },
    ],
    filterOptions: { providers: ['openai'], models: [{ provider: 'openai', model: 'search-model' }], locations: [{ kind: 'all' }] },
    populations: classes.map(populationClass => ({
      queryClass: populationClass,
      summary: {
        queryCount: 1,
        answerCount: 1,
        mentionCoverage: rate,
        citationCoverage: rate,
        propertyReach: rate,
        outcomes: { bothSignals: 1, mentionedOnly: 0, citedOnly: 0, neither: 0, notMeasured: 0, total: 1 },
      },
      trend: [{
        runId: 'run-synthetic',
        createdAt: '2026-08-02T12:05:00.000Z',
        revision,
        provenance: mode === 'advanced'
          ? { kind: 'frozen-advanced', definitionRevision: 4 }
          : { kind: 'frozen-simple', definitionRevision: null },
        queryCount: 1,
        answerCount: 1,
        mentionCoverage: rate,
        citationCoverage: rate,
        continuity: { state: 'first', comparedRunId: null },
      }],
      queries: {
        items: [{
          queryKey,
          queryId: 'query-old',
          query,
          provider: 'openai',
          model: 'search-model',
          location: null,
          targetKeys: [overrides.targetKey ?? 'harbor-house'],
          answerCount: 1,
          mentionCoverage: rate,
          citationCoverage: rate,
        }],
        nextCursor: overrides.nextCursor ?? null,
        total,
      },
      evidence: {
        items: overrides.evidence ? [{
          answerId: 'answer-synthetic',
          runId: 'run-synthetic',
          queryKey,
          query,
          provider: 'openai',
          model: 'search-model',
          location: null,
          targetKeys: [overrides.targetKey ?? 'harbor-house'],
          mentioned: true,
          cited: true,
          answerText: 'Stored answer text.',
          createdAt: '2026-08-02T12:05:00.000Z',
          sources: ['https://locations.example/harbor-house'],
          observedCompetitors: [],
        }] : [],
        nextCursor: null,
        total: overrides.evidence ? 1 : 0,
      },
      competitorAvailability: { state: 'available' },
      competitors: [],
      observedCompetitors: [],
      breakdown: {
        properties: [{ id: 'harbor-house', label: 'Harbor House', queryCount: 1, mentionCoverage: rate, citationCoverage: rate }],
        groups: [{ id: 'north', label: 'North', queryCount: 1, mentionCoverage: rate, citationCoverage: rate }],
      },
    })),
  })
}

export function queryTrackingWorkspaceResponse(overrides: Record<string, unknown> = {}) {
  const context = { providers: ['openai'], models: { openai: 'search-model' }, location: null }
  return queryTrackingWorkspaceResponseSchema.parse({
    mode: 'advanced',
    workspaceVersion: `qtw_${'a'.repeat(64)}`,
    active: { revision: 4, compiledChecksum: 'b'.repeat(64) },
    defaultContexts: [context],
    targets: [{ stableKey: 'citypoint', label: 'Citypoint Dental' }],
    groups: [{ stableKey: 'north', label: 'North', targetKeys: ['citypoint'] }],
    markets: [],
    // Server-built, as `planScopeOptions` builds them for tracking: no market links.
    scopeOptions: [
      { id: 'project', label: 'Project', kind: 'project', targetCount: 1 },
      { id: 'north', label: 'North', kind: 'group', targetCount: 1 },
      { id: 'citypoint', label: 'Citypoint Dental', kind: 'property', targetCount: 1, parentGroupIds: ['north'] },
    ],
    tracked: [{
      queryId: 'query-citypoint',
      queryText: 'Citypoint dentist',
      normalizedText: 'citypoint dentist',
      provenance: { source: 'manual', sourceId: null, capturedAt: '2026-09-04T12:00:00.000Z' },
      state: 'tracked',
      lastMeasuredAt: '2026-09-04T12:10:00.000Z',
      assignments: [{
        targetKey: 'citypoint', groupKeys: ['north'], marketKeys: [], queryClass: 'branded', classificationSource: 'frozen', contexts: [context],
      }],
    }],
    savedSources: { research: [], discovery: [] },
    ...overrides,
  })
}

export function measurementPlanResponse(revision: number, populated = false) {
  return {
    active: {
      revision,
      checksum: 'a'.repeat(64),
      createdAt: '2026-08-01T12:00:00.000Z',
      plan: {
        schemaVersion: 1 as const,
        defaultContext: null,
        effectiveOwnedHosts: ['locations.example'],
        projectCanonicalHost: 'locations.example',
        projectBrandNames: ['Locations'],
        targets: populated ? [{
          stableKey: 'harbor-house',
          label: 'Harbor House',
          urls: [{ kind: 'prefix' as const, host: 'locations.example', pathPrefix: '/harbor-house', pathCase: 'insensitive' as const }],
          aliases: ['Harbor House'],
          mentionNotApplicable: false,
        }] : [],
        groups: [],
        targetQuerySelections: populated ? [{ targetKey: 'harbor-house', queryIds: ['query-old'] }] : [],
        querySnapshots: populated ? [{ queryId: 'query-old', queryText: 'old service query' }] : [],
        executionNodes: [],
        usageEdges: [],
        warnings: [],
      },
    },
  }
}

export function measurementPlanV2Response(revision: number): {
  active: Omit<NonNullable<MeasurementPlanResponse['active']>, 'plan'> & { plan: MeasurementPlanV2 }
} {
  return {
    active: {
      revision,
      checksum: 'a'.repeat(64),
      createdAt: '2026-08-01T12:00:00.000Z',
      plan: {
        schemaVersion: 2 as const,
        identities: {
          projectBrand: {
            canonicalHost: 'locations.example',
            ownedHosts: ['locations.example'],
            names: ['Locations'],
          },
        },
        targets: [{
          stableKey: 'harbor-house',
          label: 'Harbor House',
          aliases: ['Harbor House'],
          urlMatchers: [{ kind: 'prefix' as const, host: 'locations.example', pathPrefix: '/harbor-house', pathCase: 'insensitive' as const }],
          mentionNotApplicable: false,
          discoveryIdentity: 'sitemap:harbor-house',
        }],
        groups: [{ stableKey: 'north', label: 'North', targetKeys: ['harbor-house'], competitors: [] }],
        querySnapshots: [{
          queryId: 'query-old',
          queryText: 'old service query',
          provenance: { source: 'manual' as const, sourceId: null, capturedAt: '2026-08-01T12:00:00.000Z' },
        }],
        assignments: [{ targetKey: 'harbor-house', queryId: 'query-old', queryClass: 'non-brand' as const, executionNodeKey: 'node-old' }],
        executionNodes: [{
          stableKey: 'node-old',
          queryId: 'query-old',
          queryText: 'old service query',
          context: { providers: ['openai' as const], models: { openai: 'search-model' }, location: null },
          expectedSnapshots: 1,
        }],
        usageEdges: [{ executionNodeKey: 'node-old', targetKey: 'harbor-house', queryId: 'query-old' }],
        compiledChecksum: 'b'.repeat(64),
      },
    },
  }
}

export function measurementOverviewResponse(overrides: {
  scope?: 'all' | 'group'
  scopeKey?: string
  scopeLabel?: string
  nextCursor?: string | null
  totalEstimate?: number
  label?: string
  targetKey?: string
  queryClass?: 'all' | 'non-brand' | 'branded'
} = {}) {
  return {
    mode: 'active-v2' as const,
    scope: {
      kind: overrides.scope ?? 'all',
      ...(overrides.scopeKey ? { key: overrides.scopeKey } : {}),
      label: overrides.scopeLabel ?? 'All Properties',
    },
    queryClass: (overrides.queryClass ?? 'non-brand') as 'all' | 'non-brand' | 'branded',
    measurement: {
      state: 'complete' as const,
      displayedRunId: 'run-synthetic',
      completed: 1,
      expected: 1,
      completedAt: '2026-08-02T12:05:00.000Z',
    },
    nextAction: { kind: 'none' as const },
    metrics: {
      propertiesMentioned: { state: 'available' as const, value: 1, numerator: 1, denominator: 1 },
      mentionCoverage: { state: 'available' as const, value: 1, numerator: 1, denominator: 1 },
      citationCoverage: { state: 'available' as const, value: 1, numerator: 1, denominator: 1 },
      brandPresence: { state: 'available' as const, value: 1, numerator: 1, denominator: 1 },
      sov: { state: 'available' as const, value: 1, numerator: 1, denominator: 1 },
    },
    properties: {
      items: [{
        targetKey: overrides.targetKey ?? 'harbor-house',
        label: overrides.label ?? 'Harbor House',
        mentionCoverage: { state: 'available' as const, value: 1, numerator: 1, denominator: 1 },
        citationCoverage: { state: 'available' as const, value: 1, numerator: 1, denominator: 1 },
        flags: 0,
      }],
      nextCursor: overrides.nextCursor ?? null,
      totalEstimate: overrides.totalEstimate ?? 1,
    },
    flags: { total: 0 },
  }
}

export function measurementSetupResponse(revision: number | null = null) {
  return {
    state: 'setup_in_progress' as const,
    nextAction: 'continue_setup' as const,
    mode: revision === null ? 'draft-only' as const : 'active-v2' as const,
    answerVisibilityProviderReady: true,
    activeRevision: revision,
    activeSchemaVersion: revision === null ? null : 2 as const,
    draft: { etag: '"mpd_7"', updatedAt: '2026-08-02T12:00:00.000Z' },
  }
}

export function simpleMeasurementSetupResponse() {
  return {
    state: 'simple' as const,
    nextAction: 'start_setup' as const,
    mode: 'simple' as const,
    answerVisibilityProviderReady: true,
    activeRevision: null,
    activeSchemaVersion: null,
    draft: null,
  }
}

export function activeMeasurementSetupResponse(revision: number) {
  return {
    state: 'operational' as const,
    nextAction: 'view_measurement' as const,
    mode: 'active-v2' as const,
    answerVisibilityProviderReady: true,
    activeRevision: revision,
    activeSchemaVersion: 2 as const,
    draft: null,
  }
}

export function measurementDraftResponse() {
  return {
    draft: {
      id: 'draft-synthetic',
      projectId: 'project_citypoint',
      schemaVersion: 2 as const,
      baseActiveVersionId: 'version-7',
      baseActiveRevision: 7,
      authoring: {
        defaultContext: { providers: ['openai' as const], models: { openai: 'search-model' }, locations: [] },
        targets: [{
          stableKey: 'harbor-house',
          label: 'Harbor House',
          status: 'included' as const,
          aliases: ['Harbor House'],
          urlMatchers: ['https://locations.example/harbor-house'],
          source: 'sitemap' as const,
          discoveredUrl: 'https://locations.example/harbor-house',
          discoveryIdentity: 'sitemap:harbor-house',
        }],
        assignments: [{
          targetKey: 'harbor-house',
          queryId: 'query-old',
          queryClass: 'non-brand' as const,
          classificationSource: 'rule' as const,
        }],
        groups: [],
      },
      createdBy: { kind: 'user' as const, id: 'user-editor', label: 'Editor' },
      updatedBy: { kind: 'user' as const, id: 'user-editor', label: 'Editor' },
      createdAt: '2026-08-01T12:00:00.000Z',
      updatedAt: '2026-08-02T12:00:00.000Z',
    },
    etag: '"mpd_7"',
  }
}

export function measurementReportResponse(revision: number) {
  return {
    revision,
    run: {
      id: 'run-synthetic',
      status: 'completed' as const,
      createdAt: '2026-08-02T12:00:00.000Z',
      startedAt: '2026-08-02T12:00:00.000Z',
      finishedAt: '2026-08-02T12:05:00.000Z',
    },
    groups: [],
    targets: [{
      id: 'harbor-house',
      label: 'Harbor House',
      completeness: { executed: 1, expected: 1, sourceCompleteObservations: 1, complete: true, sourceComplete: true, answerComplete: true },
      citationCoverage: { numerator: 1, denominator: 1, rate: 1 },
      mentionCoverage: { numerator: 1, denominator: 1, rate: 1 },
      providers: [],
    }],
    evidence: [],
    diagnostics: {
      bridgedObservationIds: [],
      historicalObservationIds: [],
      evidenceIncompleteObservationIds: [],
      ambiguousObservationIds: [],
      unmatchedObservationIds: [],
    },
  }
}

export function competitorLandscapeResponse({
  scope = { kind: 'project' as const },
  pinnedLabel = 'Pinned operator',
  observedLabel = 'Observed rival',
  pinnedDomain = 'pinned.example',
  observedDomain = 'observed.example',
}: {
  scope?: { kind: 'project' } | { kind: 'group'; groupKey: string } | { kind: 'all-markets' }
  pinnedLabel?: string
  observedLabel?: string
  /** The card names competitors by display name and domain, so a test tells responses apart by these. */
  pinnedDomain?: string
  observedDomain?: string
} = {}) {
  const row = (domain: string, label: string, pinned: boolean, shareOfVoice: number) => ({
    domain,
    label,
    surfaceClass: pinned || domain === 'citypoint.example' ? (domain === 'citypoint.example' ? 'own' as const : 'direct-competitor' as const) : 'direct-competitor' as const,
    pinned,
    mentionCount: shareOfVoice,
    shareOfVoice,
    citationCount: 2,
    answeredResults: 8,
    firstSeenAt: '2026-08-01T00:00:00.000Z',
    lastSeenAt: '2026-08-07T00:00:00.000Z',
    sampleUrls: [`https://${domain}/`],
  })
  return {
    window: '30d' as const,
    scope,
    project: row('citypoint.example', 'Citypoint', false, 50),
    pinned: [row(pinnedDomain, pinnedLabel, true, 0)],
    observed: [row(observedDomain, observedLabel, false, 25)],
    otherSources: [],
    evidence: {
      answeredResults: 8,
      sourceResults: 8,
      missingAnswerTextResults: 0,
      mentionCredits: 4,
      incompleteSourceResults: 0,
      excludedProbeResults: 0,
      excludedNonCompletedResults: 0,
    },
    filters: {
      scope: scope.kind === 'all-markets' ? 'all-markets' as const : 'project' as const,
      groupKey: scope.kind === 'group' ? scope.groupKey : null,
      provider: null,
      queryClass: 'non-brand' as const,
      location: null,
      runId: null,
    },
    truncated: false,
  }
}

/** Simple overviews keep their own controls: no results toolbar and no Filters button. */
export function expectNoResultsToolbar(doc: ParentNode) {
  expect(doc.querySelector('.visibility-results-toolbar')).toBeNull()
  expect([...doc.querySelectorAll('button')].filter(button => /^Filters/.test(button.textContent ?? ''))).toEqual([])
}

export function expectNoScopePicker(root: ParentNode) {
  expect(contextRow(root).querySelector('.project-context-scope')).toBeNull()
  expect(root.querySelector('.visibility-scope-trigger')).toBeNull()
}

export function openEvidence(page: HTMLElement) {
  const section = page.querySelector<HTMLDetailsElement>('#evidence-section')
  expect(section).not.toBeNull()
  expect(section!.open).toBe(true)
  expect(section!.querySelector('.evidence-table')).not.toBeNull()
  expect(section!.textContent).toContain('Mentions')
  expect(section!.textContent).toContain('Citations')
  return section!
}

// The fixture's Citypoint project has a queued AI sweep; dropping it leaves only the completed one.
export function dashboardFixture(sweepActive: boolean) {
  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  if (!sweepActive) project.recentRuns = project.recentRuns.filter(run => run.status !== 'queued' && run.status !== 'running')
  expect(project.recentRuns.some(run => run.kind === 'answer-visibility' && run.status === 'queued')).toBe(sweepActive)
  return fixture
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

export function schedule(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sched-1',
    projectId: 'project_citypoint',
    kind: 'answer-visibility' as const,
    cronExpr: '0 6 * * *',
    preset: 'daily',
    timezone: 'UTC',
    enabled: true,
    providers: [],
    nextRunAt: '2026-08-07T06:00:00.000Z',
    lastRunAt: '2026-08-06T06:00:00.000Z',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    ...overrides,
  }
}

export function forceNoisyFreshVisibility(dashboard: ReturnType<typeof createDashboardFixture>['dashboard']) {
  const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  const emptyMentionBreakdown = {
    projectMentionSnapshots: 0,
    competitorMentionSnapshots: 0,
    combinedMentionSnapshots: 0,
    ranking: [],
    perCompetitor: [],
    snapshotsWithAnswerText: 0,
    snapshotsTotal: 0,
    score: null,
  }

  project.visibilityEvidence = []
  project.queryCounts = { cited: 0, total: 0, citationNotMeasured: 0 }
  project.recentRuns = []
  project.mentionSummary.value = 'No data'
  project.mentionSummary.delta = 'Run a check first'
  project.visibilitySummary.value = 'No data'
  project.visibilitySummary.delta = 'Run a check first'
  project.mentionShareSummary.value = 'No data'
  project.mentionShareSummary.delta = 'Run a check first'
  project.mentionShareSummary.breakdown = { ...emptyMentionBreakdown }
  project.mentionShareSummary.branded = { ...emptyMentionBreakdown }
  dashboard.runs = []
}

/** Puts ainyc's two Sep 29 checks behind the Simple overview's cards. */
export function withAinycSweeps(dashboard: ReturnType<typeof createDashboardFixture>['dashboard']) {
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

// ── Measurement scope in the project context row ─────────────────────────────

export function contextRow(root: ParentNode): HTMLElement {
  const row = root.querySelector<HTMLElement>('.project-context-row')
  if (!row) throw new Error('Missing .project-context-row')
  return row
}

export async function rowTrigger(root: ParentNode): Promise<HTMLElement> {
  return waitFor(() => {
    const trigger = contextRow(root).querySelector<HTMLElement>('.visibility-scope-trigger')
    expect(trigger).not.toBeNull()
    return trigger!
  })
}

export async function renderScopeRoute(
  entry: string,
  respond: (url: URL) => Response | Promise<Response> | undefined,
  options: { accountRole?: 'admin' | 'viewer'; configureFixture?: (dashboard: ReturnType<typeof createDashboardFixture>['dashboard']) => void } = {},
) {
  const observed: URL[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin)
    observed.push(url)
    const response = await respond(url)
    if (response) return response
    // Only the run lists; Agent Readiness's own `/agent-readiness/runs` has another shape.
    if (/^\/api\/v1\/(?:projects\/[^/]+\/)?runs$/.test(decodeURIComponent(url.pathname))) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  options.configureFixture?.(fixture.dashboard)
  const projectName = fixture.dashboard.projects.find(project => project.project.id === 'project_citypoint')!.project.name
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: [entry] })
  await router.load()
  const page = render(
    <AccountProvider account={options.accountRole ? { name: 'operator', role: options.accountRole } : null}>
      <QueryClientProvider client={queryClient}>
        <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
          <RouterProvider router={router} />
        </DashboardProvider>
      </QueryClientProvider>
    </AccountProvider>,
  )
  return { observed, page, router, queryClient, projectName }
}

export function trackingRoute(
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

export function overviewRoute(respond: (url: URL) => Response | Promise<Response>) {
  return (url: URL) => {
    const path = decodeURIComponent(url.pathname)
    if (path.endsWith('/measurement-plan')) return jsonResponse(measurementPlanV2Response(4))
    if (path.endsWith('/measurement-setup')) return jsonResponse(activeMeasurementSetupResponse(4))
    if (path.endsWith('/visibility-report')) return respond(url)
    return undefined
  }
}

export const PROPERTY_MARKET = { id: 'north-market', label: 'North Market', kind: 'market' as const, targetCount: 1, parentGroupIds: ['north'] }

export function measurementPlanV2WithMarket(assignedClass: 'branded' | 'non-brand' = 'non-brand') {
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

export function propertyScopeReport(queryClass: 'branded' | 'non-brand' = 'non-brand', market?: typeof PROPERTY_MARKET): VisibilityReportResponse {
  const report = visibilityReportResponse({ mode: 'advanced', queryClass, scope: 'property', scopeKey: 'harbor-house', scopeLabel: 'Harbor House' })
  report.scopeOptions.push(
    { id: 'harbor-house', label: 'Harbor House', kind: 'property', targetCount: 1, parentGroupIds: ['north'], marketKeys: [PROPERTY_MARKET.id] },
    PROPERTY_MARKET,
  )
  if (market) report.selection.market = market
  return report
}

export function propertyOverviewResponse(queryClass: 'branded' | 'non-brand') {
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

export async function renderPropertyRoute(entry: string, assignedClass: 'branded' | 'non-brand' = 'non-brand') {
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

export const managedSchedule = {
  id: 'managed-schedule', projectId: 'project_citypoint', kind: 'answer-visibility',
  enabled: true, cronExpr: '0 6 * * *', timezone: 'UTC', providers: [],
  nextRunAt: '2026-09-08T06:00:00.000Z', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
}

export function renderedPage(html: string) {
  const container = document.createElement('div')
  container.innerHTML = html
  return container
}

export function sweepControls(page: string | HTMLElement) {
  return within(typeof page === 'string' ? renderedPage(page) : page).getByRole('group', { name: 'AI Visibility checks' })
}

// Project Settings' "Agent Readiness audit scans" section: the saved page budget every
// scan without its own budget uses. Simple and Advanced share the section.
export function siteHealthScansSection(html: string) {
  return within(renderedPage(html)).getByRole('heading', { level: 2, name: 'Agent Readiness audit scans' }).closest('section')!
}

export function advancedSettings(mode: 'simple' | 'advanced') {
  return mode === 'advanced' ? { plan: measurementPlanV2Response(2), overview: measurementOverviewResponse() } : undefined
}

export function projectSettingsReads(mode: 'simple' | 'advanced') {
  return (url: URL) => {
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse(mode === 'advanced' ? measurementPlanV2Response(2) : { active: null })
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse(mode === 'advanced' ? activeMeasurementSetupResponse(2) : simpleMeasurementSetupResponse())
    if (url.pathname.endsWith('/schedules') || url.pathname.endsWith('/notifications')) return jsonResponse([])
    return undefined
  }
}

export function openProjectMenu(nav: HTMLElement) {
  fireEvent.click(within(nav).getByRole('button', { name: 'More' }))
  return within(within(nav).getByRole('menu', { name: 'More project sections' }))
}
