import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, onTestFinished, test } from 'vitest'

import { ProjectConnectionsTab } from '../src/components/project/ProjectConnectionsTab.js'
import { AccountProvider, type SignedInAccount } from '../src/contexts/account-context.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

afterEach(cleanup)

const viewer: SignedInAccount = { name: 'Viewer', role: 'viewer' }
const google = (connectionType: 'gsc' | 'gbp', propertyId: string | null) => ({ id: connectionType, domain: 'harborline.example', connectionType, propertyId, scopes: [] })
const place = (id: string, displayName: string) => ({ id, locationName: `locations/${id}`, accountName: 'accounts/1', displayName, selected: true, websiteMatchesProject: true, storefrontAddress: null })
const refusal = (message: string, details?: unknown, status = 400) => jsonResponse({ error: { code: 'VALIDATION_ERROR', message, details } }, status)

/** Every source answers "not connected" unless a test says otherwise. Writes must be named by the test. */
const EMPTY: Record<string, unknown> = {
  '/settings': { google: { configured: true } },
  '/google/connections': [],
  '/google/properties': { sites: [] },
  '/ga/status': { connected: false },
  '/ga/properties': { properties: [] },
  '/bing/status': { connected: false },
  '/google-ads/status': { status: 'not-connected' },
  '/gtm/status': { status: 'not-connected' },
  '/web-analytics/providers': { providers: [] },
  '/web-analytics/status': { connections: [] },
  '/traffic/sources': { sources: [] },
  '/seo/context': { connections: [] },
  '/seo/profiles': { profiles: [] },
  '/gbp/accounts': { accounts: [] },
  '/runs': [],
}

function open(answers: Record<string, unknown>, account: SignedInAccount | null = null) {
  const sent: string[] = []
  const restore = mockFetch((url, init) => {
    const { pathname, search } = new URL(url, 'http://localhost')
    const path = pathname.replace(/^\/api\/v1(\/projects\/harborline)?/, '')
    const method = init?.method ?? 'GET'
    sent.push(method === 'GET' ? path : `${method} ${path}${search}${typeof init?.body === 'string' ? ` ${init.body}` : ''}`)
    const key = method === 'GET' ? path : `${method} ${path}`
    const answer = key in answers ? answers[key] : EMPTY[key]
    if (answer === undefined) throw new Error(`Unexpected request: ${key}`)
    const body = typeof answer === 'function' ? (answer as (query: string) => unknown)(search) : answer
    return body instanceof Response ? body : jsonResponse(body)
  })
  onTestFinished(restore)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={account}>
        <ProjectConnectionsTab project={{ id: 'p1', name: 'harborline', country: 'US', language: 'en', configRevision: 1 }} />
      </AccountProvider>
    </QueryClientProvider>,
  )
  return { sent, writes: () => sent.filter(request => request.includes(' ')) }
}

const connected = () => within(screen.getByRole('region', { name: 'Connected' }))
const notConnected = () => within(screen.getByRole('region', { name: 'Not connected' }))
const button = (name: string | RegExp) => screen.getByRole('button', { name })

test('a source whose status cannot be read is named and retried, never offered as Connect', async () => {
  let down = true
  open({ '/google/connections': () => down ? refusal('The database is busy.', undefined, 500) : [google('gsc', 'sc-domain:harborline.example')] })

  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('Could not load Google Search Console, Google Business Profile: The database is busy.')
  // Bing answered, so it is still offered.
  expect(await notConnected().findByRole('button', { name: /Bing Webmaster Tools/ })).toBeTruthy()
  expect(notConnected().queryByRole('button', { name: /Google Search Console|Google Business Profile/ })).toBeNull()

  down = false
  fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
  expect((await screen.findByRole('button', { name: /Google Search Console/ })).textContent).toContain('sc-domain:harborline.example')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(notConnected().getByRole('button', { name: /Google Business Profile/ })).toBeTruthy()
})

test('a viewer sees what is connected without controls or administrator reads', async () => {
  const answers = {
    '/google/connections': [google('gsc', null)],
    '/web-analytics/providers': { providers: [{ id: 'amplitude', displayName: 'Amplitude', credentials: [], settings: [] }] },
    '/web-analytics/status': { connections: [{ provider: 'amplitude', displayName: 'Amplitude', settings: {}, conflicts: [], revision: 'a1' }] },
  }
  const asViewer = open(answers, viewer)
  await waitFor(() => expect(connected().getByRole('button', { name: /Amplitude/ })).toBeTruthy())
  fireEvent.click(connected().getByRole('button', { name: /Google Search Console/ }))
  expect(within(screen.getByRole('region', { name: /Google Search Console/ })).queryByRole('button')).toBeNull()
  expect(asViewer.sent).not.toEqual(expect.arrayContaining(['/settings']))
  expect(asViewer.sent).not.toEqual(expect.arrayContaining(['/google/properties']))
  cleanup()

  const asAdmin = open(answers)
  fireEvent.click(await screen.findByRole('button', { name: /Google Search Console/ }))
  expect(button('Disconnect')).toBeTruthy()
  await waitFor(() => expect(asAdmin.sent).toEqual(expect.arrayContaining(['/settings', '/google/properties'])))
})

test('disconnecting Google Analytics asks first and names the connection it showed', async () => {
  const { writes } = open({
    '/ga/status': { connected: true, propertyId: '123456789', revision: 'rev-7' },
    'DELETE /ga/disconnect': () => new Response(null, { status: 204 }),
  })
  fireEvent.click(await screen.findByRole('button', { name: /Google Analytics/ }))
  fireEvent.click(button('Disconnect'))
  expect(screen.getByText(/deletes the saved GA4 reports for harborline/)).toBeTruthy()
  fireEvent.click(button('Keep it'))
  expect(writes()).toEqual([])

  fireEvent.click(button('Disconnect'))
  fireEvent.click(button('Disconnect'))
  await waitFor(() => expect(writes()).toHaveLength(1))
  expect(writes()[0]).toContain('DELETE /ga/disconnect')
  expect(writes()[0]).toContain('rev-7')
})

test('disconnecting a shared Business Profile names every project and waits for a second yes', async () => {
  let asked = 0
  const { writes } = open({
    '/google/connections': [google('gbp', null)],
    '/gbp/locations': { locations: [place('1', 'Harborline Bayside')], totalDiscovered: 1, totalSelected: 1 },
    'DELETE /gbp/connection': () => ++asked === 1
      ? refusal('Shared removal needs confirmation.', { reason: 'gbp-shared-disconnect-unconfirmed', affectedProjects: ['sibling', 'harborline'], confirmShared: 'reviewed' })
      : new Response(null, { status: 204 }),
  })
  fireEvent.click(await screen.findByRole('button', { name: /Google Business Profile/ }))
  fireEvent.click(button('Disconnect'))
  fireEvent.click(button('Disconnect'))
  expect((await screen.findByRole('alert')).textContent).toContain('for sibling, harborline')
  expect(writes()).toEqual(['DELETE /gbp/connection'])
  fireEvent.click(button('Disconnect all listed projects'))
  await waitFor(() => expect(writes()).toEqual(['DELETE /gbp/connection', 'DELETE /gbp/connection?confirmShared=reviewed']))
})

test('leaving out a place sends only that place, after Save, and a refusal reads as plain words', async () => {
  const { writes } = open({
    '/google/connections': [google('gbp', null)],
    '/gbp/locations': { locations: [place('1', 'Harborline Bayside'), place('2', 'Harborline Uptown')], totalDiscovered: 2, totalSelected: 2 },
    'PUT /gbp/locations/locations%2F2/selection': () => refusal('A Business Profile sync is running.', undefined, 409),
  })
  fireEvent.click(await screen.findByRole('button', { name: /Google Business Profile/ }))
  fireEvent.click(await screen.findByRole('checkbox', { name: /Harborline Uptown/ }))
  expect(screen.getByText(/Leaving one out deletes its saved reviews/)).toBeTruthy()
  expect(writes()).toEqual([])
  fireEvent.click(button('Save'))
  expect((await screen.findByRole('alert')).textContent).toBe('A Business Profile sync is running.')
  expect(writes()).toEqual(['PUT /gbp/locations/locations%2F2/selection {"selected":false}'])
})

test('an account list that cannot be read says why instead of opening empty', async () => {
  open({
    '/google/connections': [google('gsc', null)],
    '/google/properties': () => refusal('Google sign-in has expired. Connect again.'),
  })
  fireEvent.click(await screen.findByRole('button', { name: /Google Search Console/ }))
  expect((await screen.findByRole('alert')).textContent).toBe('Google sign-in has expired. Connect again.')
})
