import { afterEach, expect, test } from 'vitest'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { cleanup, render } from '@testing-library/react'

import { NextSteps } from '../src/components/shared/NextSteps.js'

afterEach(cleanup)

async function renderNextSteps(projectName: string) {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <NextSteps projectName={projectName} />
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
  return render(<RouterProvider router={router} />).container
}

/** The action link's accessible name: its visible verb plus its sr-only row. */
function linkNames(container: HTMLElement): string[] {
  return [...container.querySelectorAll('a')].map(a => a.textContent?.replace(/\s+/g, ' ').trim() ?? '')
}

test('each named action links to the encoded project or the shared agent setup page', async () => {
  const container = await renderNextSteps('my project/v2')
  const links = [...container.querySelectorAll('a')]
  expect(links.map(link => link.getAttribute('href'))).toEqual([
    '/projects/my%20project%2Fv2/search-console',
    '/projects/my%20project%2Fv2/activity',
    '/projects/my%20project%2Fv2/settings',
    '/projects/my%20project%2Fv2/settings',
    '/projects/my%20project%2Fv2/local',
    '/agent-setup',
  ])
  expect(links.every(link => !link.hasAttribute('target'))).toBe(true)
  const rows = [...container.querySelectorAll('li')]
  expect(rows).toHaveLength(6)
  expect(rows[0]?.textContent).toContain('Search Console')
  expect(rows[0]?.textContent).toContain('Compare answer engines with the queries you already rank for.')

  // Each action link carries its row name in sr-only text, so "Set up" is not
  // one of three identical links when read out of context. Two rows share both
  // the destination and the verb, which is exactly when this matters.
  expect(linkNames(container)).toEqual([
    'Connect Search Console',
    'Connect Google Analytics',
    'Set up Scheduled checks',
    'Set up Notifications',
    'Open Local presence',
    'Set up Your agent',
  ])

  const headings = [...container.querySelectorAll('h1, h2, h3, h4')]
  expect(headings).toHaveLength(1)
  expect(headings[0]?.tagName).toBe('H2')
  expect(headings[0]?.textContent).toBe('What else this project can do')
})
