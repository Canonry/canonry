import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, onTestFinished, test } from 'vitest'

import type { ApiProject } from '../src/api.js'
import { ProjectConnectionsTab } from '../src/components/project/ProjectConnectionsTab.js'
import { ProjectSettingsTabs } from '../src/components/project/ProjectSettingsTabs.js'
import { AccountProvider, type ApiKeyAccess, type SignedInAccount } from '../src/contexts/account-context.js'
import { getToasts, resetToasts } from '../src/lib/toast-store.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

afterEach(() => {
  cleanup()
  resetToasts()
  delete window.__CANONRY_CONFIG__
})

const viewer: SignedInAccount = { name: 'Viewer', role: 'viewer' }
const google = (connectionType: 'gsc' | 'gbp' | 'ga4', propertyId: string | null) => ({ id: connectionType, domain: 'harborline.example', connectionType, propertyId, scopes: [] })
const place = (id: string, displayName: string) => ({ id, locationName: `locations/${id}`, accountName: 'accounts/1', displayName, selected: true, websiteMatchesProject: true, storefrontAddress: null })
const refusal = (message: string, details?: unknown, status = 400) => jsonResponse({ error: { code: 'VALIDATION_ERROR', message, details } }, status)

/** Every source answers "not connected" unless a test says otherwise. Writes must be named by the test. */
const EMPTY: Record<string, unknown> = {
  '/settings': { google: { configured: true }, bing: { configured: false } },
  '/google/connections': [],
  '/google/connections/gsc/sign-ins': { signIns: [] },
  '/google/connections/ga4/sign-ins': { signIns: [] },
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

const project = { id: 'p1', name: 'harborline', canonicalDomain: 'harborline.example', country: 'US', language: 'en', configRevision: 1 }

/** Project settings at an address, which decides the tab and the row that show. */
function settingsAt(link: string) {
  const root = createRootRoute()
  const settings = createRoute({
    getParentRoute: () => root,
    path: '/projects/$projectName/settings',
    component: () => <ProjectSettingsTabs project={{ ...project, locations: [], providers: [], providerModels: {} } as unknown as ApiProject} onUpdateProject={async () => {}} />,
  })
  const elsewhere = createRoute({ getParentRoute: () => root, path: '$', component: () => <p>Another page</p> })
  return createRouter({ routeTree: root.addChildren([settings, elsewhere]), history: createMemoryHistory({ initialEntries: [`/projects/harborline/settings${link}`] }) })
}

/** With a `link`, Project settings opens from an address such as `#analytics`. */
function open(answers: Record<string, unknown>, account: SignedInAccount | null = null, link?: string, apiKey?: ApiKeyAccess) {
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
  const router = settingsAt(link ?? '')
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={account} apiKey={apiKey}>
        {link ? <RouterProvider router={router as never} /> : <ProjectConnectionsTab project={project} />}
      </AccountProvider>
    </QueryClientProvider>,
  )
  return { sent, writes: () => sent.filter(request => request.includes(' ')), router }
}

const connected = () => within(screen.getByRole('region', { name: 'Connected' }))
const notConnected = () => within(screen.getByRole('region', { name: 'Not connected' }))
const button = (name: string | RegExp) => screen.getByRole('button', { name })

test('a source whose status cannot be read is named and retried, never offered as Connect', async () => {
  let down = true
  open({
    '/google/connections': () => down ? refusal('The database is busy.', undefined, 500) : [google('gsc', 'sc-domain:harborline.example')],
    // Without this list no web analytics service could be offered, and nothing would say why.
    '/web-analytics/providers': () => down ? refusal('The database is busy.', undefined, 500) : { providers: [] },
  })

  const alert = await screen.findByRole('alert')
  await waitFor(() => expect(alert.textContent).toContain('Could not load Google Search Console, Google Business Profile, Web analytics providers: The database is busy.'))
  // Bing answered, so it is still offered.
  expect(await notConnected().findByRole('button', { name: /Bing Webmaster Tools/ })).toBeTruthy()
  expect(notConnected().queryByRole('button', { name: /Google Search Console|Google Business Profile/ })).toBeNull()

  down = false
  fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
  expect((await screen.findByRole('button', { name: /Google Search Console/ })).textContent).toContain('sc-domain:harborline.example')
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(notConnected().getByRole('button', { name: /Google Business Profile/ })).toBeTruthy()
})

test('a viewer sees what is connected without controls or administrator reads', async () => {
  const answers = {
    '/google/connections': [google('gsc', 'sc-domain:harborline.example')],
    '/web-analytics/providers': { providers: [{ id: 'amplitude', displayName: 'Amplitude', credentials: [], settings: [] }] },
    '/web-analytics/status': { connections: [{ provider: 'amplitude', displayName: 'Amplitude', settings: {}, conflicts: [], revision: 'a1', lastSync: { runId: 'sync-1', status: 'cancelled', startedAt: null, finishedAt: null, error: '{"message":"Cancelled by user"}' } }] },
  }
  const asViewer = open(answers, viewer)
  await waitFor(() => fireEvent.click(connected().getByRole('button', { name: /Amplitude/ })))
  expect((await screen.findByRole('alert')).textContent).toBe('Cancelled by user')
  fireEvent.click(connected().getByRole('button', { name: /Google Search Console/ }))
  expect(within(screen.getByRole('region', { name: /Google Search Console/ })).queryByRole('button')).toBeNull()
  expect(asViewer.sent).not.toEqual(expect.arrayContaining(['/settings']))
  expect(asViewer.sent).not.toEqual(expect.arrayContaining(['/google/properties']))
  cleanup()

  const asAdmin = open(answers)
  fireEvent.click(await screen.findByRole('button', { name: /Google Search Console/ }))
  expect(button('Update now')).toBeTruthy()
  expect(button('Disconnect')).toBeTruthy()
  // Google is asked for its properties only when someone wants to change the one in use.
  expect(asAdmin.sent).toContain('/settings')
  expect(asAdmin.sent).not.toContain('/google/properties')
  fireEvent.click(button('Change property'))
  await waitFor(() => expect(asAdmin.sent).toContain('/google/properties'))
})

test('the public demo shows what is connected, without a way to change it', async () => {
  window.__CANONRY_CONFIG__ = { demo: { enabled: true, readOnly: true, sampleData: true } }
  const { writes } = open({
    '/google/connections': [google('gsc', 'sc-domain:harborline.example')],
    '/ga/status': { connected: true, propertyId: '999888', revision: 'rev-1' },
  })
  for (const [name, property] of [['Google Search Console', 'sc-domain:harborline.example'], ['Google Analytics', '999888']] as const) {
    const row = await screen.findByRole('button', { name: new RegExp(name) })
    expect(row.textContent).toContain(property)
    fireEvent.click(row)
    expect(within(screen.getByRole('region', { name: new RegExp(name) })).queryByRole('button')).toBeNull()
  }
  expect(writes()).toEqual([])
})

// Overview links here. Both sources connect through one panel, so a way to sign in is added to both at once.
test.each([
  { source: 'Google Search Console', name: 'Search Console', type: 'gsc', link: '#search-console', other: [] },
  { source: 'Google Analytics', name: 'Google Analytics', type: 'ga4', link: '#analytics', other: ['Add key file'] },
])('$source signs in with one click or your own Google app, and without either shows how to set one up', async ({ source, name, type, link, other }) => {
  const row = async () => within(await screen.findByRole('region', { name: new RegExp(source) }))
  const offered = async () => (await row()).getAllByRole('button').map(each => each.textContent).filter(label => label !== 'Copy prompt')
  for (const google of [{ configured: false, builtInSources: ['gsc', 'ga4'] }, { configured: true }]) {
    const ready = open({ '/settings': { google }, 'POST /google/connect': refusal('Stop here.') }, null, link)
    fireEvent.click(await (await row()).findByRole('button', { name: `Sign in with Google for ${name}` }))
    await waitFor(() => expect(ready.writes()).toEqual([expect.stringContaining(`"type":"${type}"`)]))
    expect((await (await row()).findByRole('alert')).textContent).toBe('Stop here.')
    // The other ways wait behind one line.
    const others = (await row()).getByRole('button', { name: /^(Add your|Update) app$/ }).closest('details')!
    expect(others.open).toBe(false)
    expect(others.querySelector('summary')!.textContent).toBe('Use your own Google Cloud project')
    cleanup()
  }

  open({ '/settings': { google: { configured: false } } }, null, link)
  expect(await (await row()).findByText('One-click sign-in is turned off on this server. Use your own Google Cloud project.')).toBeTruthy()
  expect((await row()).getByRole('button', { name: 'Add your app' }).closest('details')!.open).toBe(true)
  expect(await offered()).toEqual(['Add your app', ...other])
})

test('someone who may only change this project is told who can sign in, and can still use a key', async () => {
  open({}, null, undefined, { id: 'key', scopes: ['*'], projectId: 'p1', readOnly: false })
  fireEvent.click(await screen.findByRole('button', { name: /Google Search Console/ }))
  expect(screen.getByText('An administrator can connect it.')).toBeTruthy()
  fireEvent.click(button(/Google Analytics/))
  expect(screen.getByLabelText('Analytics property ID')).toBeTruthy()
  fireEvent.click(button(/Bing Webmaster Tools/))
  expect(screen.getByLabelText('API key')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Sign in/ })).toBeNull()
})

test('a property that changed meanwhile is not overwritten', async () => {
  const { writes } = open({
    '/ga/status': { connected: true, propertyId: '123456789', revision: 'rev-7' },
    '/ga/properties': { properties: [
      { propertyId: '123456789', displayName: 'Harborline', accountName: 'Harborline' },
      { propertyId: '987654321', displayName: 'Harborline shop', accountName: 'Harborline' },
    ] },
    'POST /ga/connect': () => refusal('The GA4 connection changed.', { reason: 'ga4-connection-changed' }, 409),
  }, null, '#analytics')
  fireEvent.click(await screen.findByRole('button', { name: 'Change property' }))
  const picker = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Google Analytics property' })
  await waitFor(() => expect(picker.value).toBe('123456789'))
  fireEvent.change(picker, { target: { value: '987654321' } })
  fireEvent.click(button('Save'))
  expect((await screen.findByRole('alert')).textContent).toBe('The GA4 connection changed.')
  expect(writes()).toEqual(['POST /ga/connect {"propertyId":"987654321","expectedRevision":"rev-7"}'])
})

test('the address decides the tab and the row, after a reload and Back too', async () => {
  const { router } = open({}, null, '?report=connections&open=c-bing')
  const expanded = () => screen.getAllByRole('button').filter(item => item.getAttribute('aria-expanded') === 'true').map(item => item.id)
  const bing = await screen.findByRole('button', { name: /Bing Webmaster Tools/ })
  expect(expanded()).toEqual(['c-bing-trigger'])
  fireEvent.click(bing)
  await waitFor(() => expect(router.state.location.search).toEqual({ report: 'connections' }))
  expect(expanded()).toEqual([])
  fireEvent.click(screen.getByRole('radio', { name: 'Project' }))
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Not connected' })).toBeNull())
  expect(router.state.location.search).toEqual({})

  await router.navigate({ to: '.', hash: 'analytics' })
  await waitFor(() => expect(expanded()).toEqual(['c-ga-trigger']))
  router.history.back()
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Not connected' })).toBeNull())
  expect(screen.getByRole('radio', { name: 'Project' }).getAttribute('aria-checked')).toBe('true')
})

test('another tab asks first when picked engines are not saved', async () => {
  const { router } = open({
    '/settings': {
      google: { configured: false }, bing: { configured: false },
      providers: [{ name: 'gemini', displayName: 'Gemini', configured: true }],
      providerCatalog: [{ name: 'gemini', displayName: 'Gemini', mode: 'api', modelConfigurable: true, defaultModel: 'gemini-2.5-flash', knownModels: [], modelValidationPattern: { source: '^gemini-', flags: '' }, modelValidationHint: '' }],
    },
    '/measurement-plan': { active: null },
    '/schedule': refusal('No schedule', undefined, 404),
    '/measurement-setup': { state: 'not_started', nextAction: 'start_setup', mode: 'none', activeRevision: null, activeSchemaVersion: null, draft: null },
  }, null, '?report=checks&open=g-all')
  const picks = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'AI checks ask' })
  fireEvent.change(picks, { target: { value: 'picked' } })
  fireEvent.click(screen.getByRole('radio', { name: 'Project' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(picks.isConnected && picks.value).toBe('picked')
  expect(router.state.location.search).toEqual({ report: 'checks', open: 'g-all' })

  fireEvent.click(screen.getByRole('radio', { name: 'Project' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }))
  await waitFor(() => expect(picks.isConnected).toBe(false))
  expect(router.state.location.search).toEqual({})
})

test.each([{ leaves: true }, { leaves: false }])('a first Analytics sync closes its own row when it ends, and nothing else (leaves: $leaves)', async ({ leaves }) => {
  let property: string | null = null
  let finishSync = () => {}
  const { sent, router } = open({
    '/google/connections': () => [google('ga4', property)],
    '/ga/status': () => ({ connected: property !== null, propertyId: property, revision: `rev-${property}` }),
    '/ga/properties': { properties: [{ propertyId: '123456789', displayName: 'Harborline', accountName: 'Harborline' }] },
    'POST /ga/connect': () => { property = '123456789'; return { connected: true, propertyId: property } },
    'POST /ga/sync': () => new Promise(resolve => { finishSync = () => resolve(jsonResponse({ rowCount: 1 })) }),
  }, null, '#analytics')
  fireEvent.click(await screen.findByRole('button', { name: 'Choose property' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Connect and sync' }))
  await waitFor(() => expect(sent.some(request => request.startsWith('POST /ga/sync'))).toBe(true))
  expect(sent).toContain('POST /ga/connect {"propertyId":"123456789","expectedRevision":"rev-null"}')

  if (leaves) {
    fireEvent.click(button(/Bing Webmaster Tools/))
    fireEvent.click(await screen.findByRole('button', { name: 'Use a key' }))
    const key = screen.getByLabelText<HTMLInputElement>('API key')
    fireEvent.change(key, { target: { value: 'typed-meanwhile' } })
    finishSync()
    await waitFor(() => expect(getToasts().some(toast => toast.title === 'Google Analytics connected')).toBe(true))
    expect(key.isConnected).toBe(true)
    expect(key.value).toBe('typed-meanwhile')
    expect(router.state.location.search).toEqual({ report: 'connections', open: 'c-bing' })
    return
  }
  finishSync()
  const row = await waitFor(() => connected().getByRole('button', { name: /Google Analytics/ }))
  expect(row.getAttribute('aria-expanded')).toBe('false')
  // The row moved to the other list, and the keyboard went with it.
  await waitFor(() => expect(document.activeElement).toBe(row))
})

test('disconnecting Google Analytics asks first and names the connection it showed', async () => {
  const statuses = [
    { connected: true, propertyId: '123456789', revision: 'rev-7' },
    { connected: true, propertyId: '987654321', revision: 'rev-8' },
    { connected: false, revision: 'rev-9' },
  ]
  const { writes } = open({
    '/ga/status': () => statuses[writes().length],
    'DELETE /ga/disconnect': () => new Response(null, { status: 204 }),
  }, null, '#analytics')
  // The link on Activity opens this row, not just the list of connections.
  expect((await screen.findByRole('button', { name: /Google Analytics/ })).getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(button('Disconnect'))
  expect(screen.getByText(/serves every project on its domain, so those are disconnected too\. The saved reports are kept, and return when you connect the same property again/)).toBeTruthy()
  fireEvent.click(button('Keep it'))
  expect(writes()).toEqual([])

  fireEvent.click(button('Disconnect'))
  fireEvent.click(button('Disconnect'))
  await waitFor(() => expect(writes()).toHaveLength(1))
  expect(writes()[0]).toContain('DELETE /ga/disconnect')
  expect(writes()[0]).toContain('rev-7')
  // A sign-in that another project made stays, so the row must not just look unchanged.
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('still reads property 987654321'))

  fireEvent.click(button('Disconnect'))
  fireEvent.click(button('Disconnect'))
  await waitFor(() => expect(screen.queryByText(/still reads property/)).toBeNull())
  expect(writes()[1]).toContain('rev-8')
  expect(notConnected().getByRole('button', { name: /Google Analytics/ })).toBeTruthy()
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
    '/google/connections': [google('gsc', 'sc-domain:harborline.example')],
    '/google/properties': () => refusal('Google sign-in has expired. Connect again.'),
  })
  fireEvent.click(await screen.findByRole('button', { name: /Google Search Console/ }))
  fireEvent.click(button('Change property'))
  expect((await screen.findByRole('alert')).textContent).toBe('Google sign-in has expired. Connect again.')
})

test('an update of the search data starts on the SEO page, the one place that buys it, and its account can be switched here', async () => {
  const markets = {
    id: 'markets', revision: 3, name: 'Tracked queries', connectionId: 'managed', capabilities: ['market-rankings'], targets: [], keywords: [], locationCode: 2250, languageCode: 'fr', limit: 100,
    scope: { kind: 'project' }, rankings: { locations: [], depth: 50, device: 'mobile', searchText: 'query' }, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  }
  const { rankings: _, ...ranked } = { ...markets, id: 'rankings', name: 'Google rankings', capabilities: ['ranked-keywords'] }
  let refuse = true
  const { sent, writes } = open({
    '/seo/context': { access: { canRun: true, canWrite: true }, connections: [
      { id: 'managed', label: 'Managed', capabilities: ['ranked-keywords', 'market-rankings'], locations: [{ code: 2250, label: 'France' }] },
      { id: 'second', label: 'Positions only', capabilities: ['market-rankings'], maxRankingDepth: 30 },
    ] },
    '/seo/profiles': () => ({ profiles: [refuse ? markets : { ...markets, connectionId: 'second', revision: 4 }, ranked] }),
    'PUT /seo/profiles/markets': () => refuse ? refusal('This source needs a country.') : { ...markets, connectionId: 'second', revision: 4 },
    '/seo/overview': { evidenceRun: null },
  })
  fireEvent.click(await screen.findByRole('button', { name: /Search data.*Google, France/ }))
  expect(within(screen.getByRole('region', { name: /Search data/ })).queryByRole('button')).toBeNull()
  expect(screen.getByRole('link', { name: 'Update in SEO' }).getAttribute('href')).toBe('/projects/harborline/seo-data')
  await waitFor(() => expect(sent).toContain('/seo/overview'))
  expect(writes()).toEqual([])

  // Only the report the second account supplies can move to it.
  expect(screen.getAllByText('Tracked queries')).toHaveLength(1)
  expect(screen.getByRole('status', { name: 'Your rankings' }).textContent).toBe('Managed')
  const source = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Tracked queries' })
  fireEvent.change(source, { target: { value: 'second' } })
  expect((await screen.findByRole('alert')).textContent).toBe('This source needs a country.')
  expect(source.value).toBe('managed')
  refuse = false
  fireEvent.change(source, { target: { value: 'second' } })
  await waitFor(() => expect(writes()).toHaveLength(2))
  const body = JSON.parse(writes()[1]!.slice(writes()[1]!.indexOf('{'))) as { expectedRevision: number; profile: Record<string, unknown> }
  expect(body.expectedRevision).toBe(3)
  expect(body.profile).toMatchObject({ connectionId: 'second', rankings: { depth: 30 }, languageCode: 'fr' })
  // The new source lists no countries of its own, and the row still names the one it reads.
  await waitFor(() => expect(source.value).toBe('second'))
  expect(screen.getByRole('button', { name: /Search data.*Google, France/ })).not.toBeNull()
})

test('every connection has a prompt for the person’s own agent, and says why where an agent cannot do it', async () => {
  const written: string[] = []
  let refused = false
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => { if (refused) throw new Error('refused'); written.push(text) } },
  })
  onTestFinished(() => { if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard); else Reflect.deleteProperty(navigator, 'clipboard') })

  const { writes } = open({}, null, '#connections')
  const row = (id: string) => within(document.getElementById(id)!)
  await screen.findByRole('button', { name: /Google Tag Manager/ })
  for (const heading of notConnected().getAllByRole('button').filter(item => item.hasAttribute('aria-expanded'))) {
    expect(within(heading.parentElement!).queryByRole('button', { name: 'Copy prompt' }), heading.textContent!).toBeTruthy()
  }

  fireEvent.click(row('c-gsc').getByRole('button', { name: 'Copy prompt' }))
  await row('c-gsc').findByRole('button', { name: 'Copied' })
  expect(written).toHaveLength(1)
  expect(written[0]).toContain('"harborline"')
  expect(written[0]).toContain('canonry_')
  // Copying neither opens the row nor changes anything.
  expect(row('c-gsc').getByRole('button', { name: /Google Search Console/ }).getAttribute('aria-expanded')).toBe('false')
  expect(writes()).toEqual([])

  // A browser that refuses the clipboard opens the row, where the text can be selected.
  refused = true
  fireEvent.click(row('c-bing').getByRole('button', { name: 'Copy prompt' }))
  expect(await row('c-bing').findByText('Have your agent do this')).toBeTruthy()
  expect(row('c-bing').getByText(/Bing Webmaster Tools.*"harborline"/s, { selector: 'pre' })).toBeTruthy()

  fireEvent.click(screen.getByRole('radio', { name: 'Client view' }))
  fireEvent.click(await screen.findByRole('button', { name: /Color and logo/ }))
  expect(row('v-look').getByText(/agent can’t/i)).toBeTruthy()
  expect(row('v-look').queryByRole('button', { name: 'Copy prompt' })).toBeNull()
})

test('someone who can only view gets no agent prompts', async () => {
  open({}, viewer, '#project')
  const rows = await waitFor(() => {
    const found = screen.getAllByRole('button').filter(item => item.hasAttribute('aria-expanded'))
    expect(found.length).toBeGreaterThan(0)
    return found
  })
  fireEvent.click(rows[0]!)
  expect(screen.queryByText(/your agent/i)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Copy prompt' })).toBeNull()
})
