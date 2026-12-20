import { within } from '@testing-library/react'
import { afterEach, beforeAll, expect, test } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import type { ProjectDto } from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameMeasurementPlanQueryKey,
  getApiV1ProjectsByNameSchedulesQueryKey,
  getApiV1ProjectsQueryKey,
} from '@canonry/canonry-api-client/react-query'

import { heyClient } from '../src/api.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { preloadAllLazyRoutes } from '../src/router/routes.js'

type Dashboard = ReturnType<typeof createDashboardFixture>['dashboard']

beforeAll(async () => {
  await preloadAllLazyRoutes()
}, 60_000)

afterEach(() => {
  delete window.__CANONRY_CONFIG__
})

function project(dashboard: Dashboard, id: string): ProjectDto {
  return dashboard.projects.find(entry => entry.project.id === id)!.project
}

/** Display names that differ from the stored names prove which field the chrome reads. */
function withDisplayNames(dashboard: Dashboard) {
  project(dashboard, 'project_citypoint').displayName = 'Citypoint Dental'
  const harbor = project(dashboard, 'project_harbor')
  harbor.name = 'harbor-legal'
  harbor.displayName = 'Harbor Legal Group'
}

function visibilitySchedule(overrides: { timezone?: string } = {}) {
  return {
    id: 'schedule-visibility',
    projectId: 'project_citypoint',
    kind: 'answer-visibility' as const,
    cronExpr: '30 22 * * *',
    preset: 'daily',
    timezone: 'America/New_York',
    enabled: true,
    providers: [],
    nextRunAt: '2026-09-23T02:30:00.000Z',
    lastRunAt: '2026-09-22T02:30:00.000Z',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  }
}

function advancedPlan() {
  return {
    active: {
      revision: 2,
      checksum: 'a'.repeat(64),
      createdAt: '2026-08-01T12:00:00.000Z',
      plan: {
        schemaVersion: 2 as const,
        identities: {
          projectBrand: { canonicalHost: 'citypointdental.com', ownedHosts: ['citypointdental.com'], names: ['Citypoint'] },
        },
        targets: [{
          stableKey: 'midtown',
          label: 'Midtown',
          aliases: ['Midtown'],
          urlMatchers: [{ kind: 'prefix' as const, host: 'citypointdental.com', pathPrefix: '/midtown', pathCase: 'insensitive' as const }],
          mentionNotApplicable: false,
          discoveryIdentity: 'sitemap:midtown',
        }],
        groups: [{ stableKey: 'north', label: 'North', targetKeys: ['midtown'], competitors: [] }],
        querySnapshots: [{
          queryId: 'query-midtown',
          queryText: 'dentist in midtown',
          provenance: { source: 'manual' as const, sourceId: null, capturedAt: '2026-08-01T12:00:00.000Z' },
        }],
        assignments: [{ targetKey: 'midtown', queryId: 'query-midtown', queryClass: 'non-brand' as const, executionNodeKey: 'node-midtown' }],
        executionNodes: [{
          stableKey: 'node-midtown',
          queryId: 'query-midtown',
          queryText: 'dentist in midtown',
          context: { providers: ['openai' as const], models: { openai: 'search-model' }, location: null },
          expectedSnapshots: 1,
        }],
        usageEdges: [{ executionNodeKey: 'node-midtown', targetKey: 'midtown', queryId: 'query-midtown' }],
        compiledChecksum: 'b'.repeat(64),
      },
    },
  }
}

async function renderAt(pathname: string, options: {
  embed?: boolean
  demo?: boolean
  configureFixture?: (dashboard: Dashboard) => void
  plan?: ReturnType<typeof advancedPlan>
  schedule?: ReturnType<typeof visibilitySchedule>
  seedProjectList?: boolean
} = {}) {
  if (options.embed) window.__CANONRY_CONFIG__ = { embed: { enabled: true } }
  else if (options.demo) window.__CANONRY_CONFIG__ = { demo: { enabled: true, readOnly: true, sampleData: true } }
  else delete window.__CANONRY_CONFIG__

  const fixture = createDashboardFixture({})
  options.configureFixture?.(fixture.dashboard)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // One synchronous render pass, so no query settles. Seed each read an
  // assertion depends on under the exact key the page requests.
  for (const { project: entry } of fixture.dashboard.projects) {
    const path = { name: entry.name }
    queryClient.setQueryData(
      getApiV1ProjectsByNameMeasurementPlanQueryKey({ client: heyClient, path }),
      options.plan ?? { active: null },
    )
    if (options.schedule) {
      queryClient.setQueryData(getApiV1ProjectsByNameSchedulesQueryKey({ client: heyClient, path }), [options.schedule])
    }
  }
  if (options.seedProjectList) {
    queryClient.setQueryData(getApiV1ProjectsQueryKey({ client: heyClient }), fixture.dashboard.projects.map(entry => entry.project))
  }
  const router = createAppRouter(queryClient, { initialEntries: [pathname] })
  await router.load()

  const html = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )
  return { doc: new DOMParser().parseFromString(html, 'text/html'), router }
}

function breadcrumbCurrent(doc: Document): string[] {
  return [...doc.querySelectorAll('.breadcrumb-current')].map(crumb => crumb.textContent ?? '')
}

function nextSweepLabels(doc: Document): string[] {
  return [...doc.querySelectorAll('p')]
    .map(paragraph => paragraph.textContent ?? '')
    .filter(text => text.startsWith('Next AI Visibility check'))
}

function settingsRow(doc: Document, label: string): HTMLTableRowElement | null {
  return [...doc.querySelectorAll('tr')].find(row => row.firstElementChild?.textContent === label) ?? null
}

// ── Breadcrumb ──

test.each([
  { label: 'a name URL', path: '/projects/harbor-legal', crumb: 'Harbor Legal Group' },
  { label: 'an id URL resolved by the route resolver', path: '/projects/project_harbor', crumb: 'Harbor Legal Group' },
  { label: 'a percent-encoded name URL', path: '/projects/Citypoint%20Dental%20NYC/activity', crumb: 'Citypoint Dental' },
])('the breadcrumb names the project by displayName for $label', async ({ path, crumb }) => {
  const { doc } = await renderAt(path, { configureFixture: withDisplayNames })
  expect(breadcrumbCurrent(doc)).toEqual([crumb])
  expect([...doc.querySelectorAll('h1')].map(heading => heading.textContent)).toEqual([crumb])
})

test('the breadcrumb names the project by displayName after a legacy UUID URL redirects', async () => {
  const uuid = '11111111-2222-4333-8444-555555555555'
  const { doc, router } = await renderAt(`/projects/${uuid}/activity`, {
    seedProjectList: true,
    configureFixture(dashboard) {
      const citypoint = project(dashboard, 'project_citypoint')
      citypoint.id = uuid
      citypoint.name = 'acme-co'
      citypoint.displayName = 'Acme Co'
    },
  })
  expect(router.state.location.pathname).toBe('/projects/acme-co/activity')
  expect(breadcrumbCurrent(doc)).toEqual(['Acme Co'])
})

test('the breadcrumb falls back to the project name, then to the decoded URL segment', async () => {
  const named = await renderAt('/projects/Citypoint%20Dental%20NYC')
  expect(breadcrumbCurrent(named.doc)).toEqual(['Citypoint Dental NYC'])

  const unresolved = await renderAt('/projects/not%20tracked%20yet')
  expect(breadcrumbCurrent(unresolved.doc)).toEqual(['not tracked yet'])
})

test.each([
  { stored: 'https://www.CitypointDental.com/', shown: 'https://www.CitypointDental.com/' },
  { stored: '', shown: null },
])('the context row shows the canonical domain exactly as stored ("$stored")', async ({ stored, shown }) => {
  const { doc } = await renderAt('/projects/project_citypoint/activity', {
    configureFixture(dashboard) {
      project(dashboard, 'project_citypoint').canonicalDomain = stored
    },
  })
  expect(doc.querySelector('.project-context-row')).not.toBeNull()
  expect(doc.querySelector('.project-context-domain')?.textContent ?? null).toBe(shown)
})

// ── Advanced tag (public demo only) ──

function modeTag(doc: Document): string | null {
  const tag = doc.querySelector('.project-context-row .project-mode-tag')
  return tag ? [...tag.children].map(part => part.textContent).join('|') : null
}

test('only the public demo identifies an Advanced plan by its property and market counts', async () => {
  const path = '/projects/project_citypoint/activity'
  expect(modeTag((await renderAt(path, { demo: true, plan: advancedPlan() })).doc)).toBe('Advanced|1 property · 1 market')
  expect(modeTag((await renderAt(path, { demo: true })).doc)).toBeNull()
  expect(modeTag((await renderAt(path, { plan: advancedPlan() })).doc)).toBeNull()
})

// ── Embed ──

test('an embed identifies the requested project and keeps operator actions hidden', async () => {
  const path = '/projects/project_harbor'
  const checks = { name: 'AI Visibility checks' }
  const operator = await renderAt(path, { configureFixture: withDisplayNames })
  expect(renderedRoles(operator.doc).getByRole('group', checks)).toBeTruthy()
  const { doc } = await renderAt(path, { embed: true, configureFixture: withDisplayNames })

  expect([...doc.querySelectorAll('h1')].map(heading => heading.textContent)).toEqual(['Harbor Legal Group'])
  expect(doc.querySelector('.page-header')?.textContent).toContain('harborlegal.com')
  expect(renderedRoles(doc).queryByRole('group', checks)).toBeNull()
})

// ── AI Visibility checks ──

const VISIBILITY_CHECK_ACTION = /^(Starting…|AI Visibility check running…|Checking AI engines…|Retry engine check|Set up AI Visibility|Review and publish plan|AI Visibility checks on hold|Run AI Visibility check)$/

function renderedRoles(doc: Document) {
  const container = document.createElement('div')
  container.innerHTML = doc.body.innerHTML
  return within(container)
}

test.each(['Simple', 'Advanced'])('the %s project offers the check only below the AI Visibility tab', async mode => {
  const options = { ...(mode === 'Advanced' ? { plan: advancedPlan() } : {}), schedule: visibilitySchedule() }
  const { doc } = await renderAt('/projects/project_citypoint', options)
  const page = renderedRoles(doc)
  const tabs = page.getByRole('navigation', { name: 'Project sections' })
  expect(within(tabs).getByRole('link', { name: 'AI Visibility', current: 'page' })).toBeTruthy()
  const checks = page.getByRole('group', { name: 'AI Visibility checks' })
  expect(checks.contains(page.getByRole('button', { name: VISIBILITY_CHECK_ACTION }))).toBe(true)
  expect(tabs.compareDocumentPosition(checks) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  for (const suffix of ['/search-console', '/seo-data', '/activity', '/queries', '/portfolio', '/settings']) {
    const { doc: other } = await renderAt(`/projects/project_citypoint${suffix}`, options)
    const otherPage = renderedRoles(other)
    expect(otherPage.getByRole('navigation', { name: 'Project sections' })).toBeTruthy()
    expect(otherPage.queryByRole('group', { name: 'AI Visibility checks' })).toBeNull()
    expect(otherPage.queryByRole('button', { name: VISIBILITY_CHECK_ACTION })).toBeNull()
    expect(nextSweepLabels(other)).toEqual([])
  }
})

test('Agent Readiness keeps its own scan action when an AI Visibility check is scheduled', async () => {
  const { doc } = await renderAt('/projects/project_citypoint/agent-readiness', { schedule: visibilitySchedule() })
  const page = renderedRoles(doc)
  expect(page.getByRole('button', { name: /^(Run scan|Checking scan)$/ })).toBeTruthy()
  expect(page.queryByRole('button', { name: VISIBILITY_CHECK_ACTION })).toBeNull()
  expect(nextSweepLabels(doc)).toEqual([])
})

// ── Next-sweep label ──

test('the next-sweep label is the calendar date in the schedule timezone, with no clock time', async () => {
  // 02:30 UTC on Sep 23 is still the evening of Sep 22 in New York.
  const { doc } = await renderAt('/projects/project_citypoint', { schedule: visibilitySchedule() })

  expect(nextSweepLabels(doc)).toEqual(['Next AI Visibility check Sep 22'])
  const checks = renderedRoles(doc).getByRole('group', { name: 'AI Visibility checks' })
  expect(within(checks).getByText('Next AI Visibility check Sep 22')).toBeTruthy()
})

test('an invalid schedule timezone renders no next-sweep label instead of "null" or a clock time', async () => {
  const { doc } = await renderAt('/projects/project_citypoint', { schedule: visibilitySchedule({ timezone: 'Not/A_Zone' }) })

  expect(nextSweepLabels(doc)).toEqual([])
  const checks = renderedRoles(doc).getByRole('group', { name: 'AI Visibility checks' })
  expect(checks.textContent).not.toContain('null')
})

// ── Settings ──

test('project Settings lists the project tags in a read-only Tags row', async () => {
  const { doc } = await renderAt('/projects/project_citypoint/settings')

  const row = settingsRow(doc, 'Tags')
  expect(row).not.toBeNull()
  expect([...row!.querySelectorAll('td:last-child span')].map(tag => tag.textContent)).toEqual(['local intent', 'priority'])
  expect(row!.querySelectorAll('button, input')).toHaveLength(0)
})

test('project Settings omits the Tags row when the project has no tags', async () => {
  const { doc } = await renderAt('/projects/project_citypoint/settings', {
    configureFixture(dashboard) {
      project(dashboard, 'project_citypoint').tags = []
    },
  })

  expect(settingsRow(doc, 'Display name')).not.toBeNull()
  expect(settingsRow(doc, 'Tags')).toBeNull()
})
