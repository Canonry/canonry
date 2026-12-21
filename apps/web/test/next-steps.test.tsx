import { afterEach, expect, onTestFinished, test } from 'vitest'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ONBOARDING_FLOW_VERSION, onboardingTelemetryEventSchema, type OnboardingSurface } from '@canonry/canonry-contracts'

import { NextSteps } from '../src/components/shared/NextSteps.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(cleanup)

async function renderNextSteps(projectName: string, onboardingSurface?: OnboardingSurface) {
  const requests: Array<{ path: string; method?: string; body?: RequestInit['body'] }> = []
  const restore = mockFetch(async (url, init) => {
    const path = pathOf(url)
    requests.push({ path, method: init?.method, body: init?.body })
    if (path === '/api/v1/telemetry/onboarding') return jsonResponse({ accepted: true }, 202)
    return jsonResponse({})
  })
  onTestFinished(restore)

  const rootRoute = createRootRoute({
    component: () => (
      <>
        <NextSteps projectName={projectName} onboardingSurface={onboardingSurface} />
        <Outlet />
      </>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/', component: () => null }),
      createRoute({ getParentRoute: () => rootRoute, path: 'projects/$projectName/search-console', component: () => null }),
      createRoute({ getParentRoute: () => rootRoute, path: 'projects/$projectName/activity', component: () => null }),
      createRoute({ getParentRoute: () => rootRoute, path: 'projects/$projectName/settings', component: () => null }),
      createRoute({ getParentRoute: () => rootRoute, path: 'projects/$projectName/local', component: () => null }),
      createRoute({ getParentRoute: () => rootRoute, path: 'agent-setup', component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  const { container } = render(<RouterProvider router={router} />)
  return { container, requests }
}

/** The action link's accessible name: its visible verb plus its sr-only row. */
function linkNames(container: HTMLElement): string[] {
  return [...container.querySelectorAll('a')].map(a => a.textContent?.replace(/\s+/g, ' ').trim() ?? '')
}

/** The onboarding events the component sent, as the collector would validate them. */
function onboardingEvents(requests: Array<{ path: string; body?: RequestInit['body'] }>) {
  return requests
    .filter(request => request.path === '/api/v1/telemetry/onboarding')
    .map(request => onboardingTelemetryEventSchema.parse(JSON.parse(String(request.body))))
}

test('each named action links to the encoded project or the shared agent setup page', async () => {
  const { container } = await renderNextSteps('my project/v2')
  const links = [...container.querySelectorAll('a')]
  expect(links.map(link => link.getAttribute('href'))).toEqual([
    '/projects/my%20project%2Fv2/settings#scheduled-runs',
    '/agent-setup',
    '/projects/my%20project%2Fv2/search-console',
    '/projects/my%20project%2Fv2/activity',
    '/projects/my%20project%2Fv2/settings',
    '/projects/my%20project%2Fv2/local',
  ])
  expect(links.every(link => !link.hasAttribute('target'))).toBe(true)
  const rows = [...container.querySelectorAll('li')]
  expect(rows).toHaveLength(6)
  expect(rows[0]?.textContent).toContain('Scheduled checks')
  expect(rows[0]?.textContent).toContain('Re-run Agent Readiness and AI Visibility on a schedule instead of by hand.')

  // Each action link carries its row name in sr-only text, so "Set up" is not
  // one of three identical links when read out of context. Two rows share both
  // the destination and the verb, which is exactly when this matters.
  expect(linkNames(container)).toEqual([
    'Set up Scheduled checks',
    'Set up Your agent',
    'Connect Search Console',
    'Connect Google Analytics',
    'Set up Notifications',
    'Open Local presence',
  ])

  const headings = [...container.querySelectorAll('h1, h2, h3, h4')]
  expect(headings).toHaveLength(1)
  expect(headings[0]?.tagName).toBe('H2')
  expect(headings[0]?.textContent).toBe('What else this project can do')
})

test('rendering reports the finish step once on the platform surface', async () => {
  const { requests } = await renderNextSteps('my project/v2', 'platform')
  await waitFor(() => expect(onboardingEvents(requests)).toHaveLength(1))
  expect(onboardingEvents(requests)[0]).toMatchObject({
    event: 'onboarding.started',
    step: 'finish',
    resumed: false,
    surface: 'platform',
    flowVersion: ONBOARDING_FLOW_VERSION,
  })
})

test('each action reports the finish step once with its next action', async () => {
  const { requests } = await renderNextSteps('my project/v2', 'platform')
  await waitFor(() => expect(onboardingEvents(requests)).toHaveLength(1))

  const expectedActions: Array<[name: RegExp, nextAction: string]> = [
    [/Scheduled checks/, 'set_schedule'],
    [/Your agent/, 'copy_agent_command'],
    [/Search Console/, 'connect_search_console'],
    [/Google Analytics/, 'connect_analytics'],
    [/Notifications/, 'add_notification'],
    [/Local presence/, 'connect_business_profile'],
  ]
  for (const [name] of expectedActions) fireEvent.click(screen.getByRole('link', { name }))

  await waitFor(() => expect(onboardingEvents(requests)).toHaveLength(1 + expectedActions.length))
  const completed = onboardingEvents(requests).flatMap(event => event.event === 'onboarding.step_completed' ? [event] : [])
  expect(completed).toHaveLength(expectedActions.length)
  for (const event of completed) {
    expect(event).toMatchObject({
      event: 'onboarding.step_completed',
      step: 'finish',
      method: 'manual',
      surface: 'platform',
      flowVersion: ONBOARDING_FLOW_VERSION,
    })
  }
  expect(completed.map(event => event.nextAction)).toEqual(expectedActions.map(([, nextAction]) => nextAction))
})

test('without an onboarding surface no telemetry is sent', async () => {
  const { requests } = await renderNextSteps('my project/v2')
  fireEvent.click(screen.getByRole('link', { name: /Scheduled checks/ }))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(onboardingEvents(requests)).toEqual([])
})

test('clicking the same action twice reports it once', async () => {
  const { requests } = await renderNextSteps('my project/v2', 'platform')
  await waitFor(() => expect(onboardingEvents(requests)).toHaveLength(1))
  fireEvent.click(screen.getByRole('link', { name: /Scheduled checks/ }))
  await waitFor(() => expect(onboardingEvents(requests)).toHaveLength(2))
  fireEvent.click(screen.getByRole('link', { name: /Scheduled checks/ }))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(onboardingEvents(requests)).toHaveLength(2)
  const completed = onboardingEvents(requests).filter(event => event.event === 'onboarding.step_completed')
  expect(completed).toHaveLength(1)
  expect(completed[0]).toMatchObject({ nextAction: 'set_schedule' })
})
