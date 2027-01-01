import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { RunKinds, RunStatuses, RunTriggers, type AccountDto } from '@canonry/canonry-contracts'
import { AccountProvider } from '../src/contexts/account-context.js'
import { GoogleConnectionPanel } from '../src/components/project/GoogleConnectionPanel.js'
import { GOOGLE_OAUTH_COMPLETE_MESSAGE } from '../src/lib/google-oauth-popup.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

vi.mock('@tanstack/react-router', async importOriginal => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}))

let restore = () => {}
afterEach(() => { cleanup(); restore(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

/** A saved install whose Google sign-in finishes when the test says so. */
function install(google: { configured: boolean; builtInSources?: string[] }, signIns: Array<{ project: string; websites: string[] }> = []) {
  const state = { signedIn: false, property: null as string | null }
  const revision = () => `${state.signedIn} ${state.property}`
  const requests: string[] = []
  restore = mockFetch((url, init) => {
    const path = new URL(url, 'http://localhost').pathname
    const request = `${init?.method ?? 'GET'} ${path.replace('/api/v1/', '')}`
    requests.push(request)
    switch (request) {
      case 'GET settings': return jsonResponse({ google })
      case 'GET projects/test/google/connections/ga4/sign-ins': return jsonResponse({ signIns: state.signedIn ? [] : signIns })
      case 'POST projects/test/google/connections/ga4/reuse':
        expect(JSON.parse(String(init?.body))).toEqual({ fromProject: 'other-client' })
        state.signedIn = true
        return jsonResponse({ id: 'ga', domain: 'test.example', connectionType: 'ga4', propertyId: null, scopes: [], createdAt: '2026-12-31', updatedAt: '2026-12-31' })
      case 'GET projects/test/google/connections': return jsonResponse(state.signedIn ? [{ id: 'ga', domain: 'test.example', connectionType: 'ga4', propertyId: state.property, scopes: [], googleApp: 'canonry', createdAt: '2026-12-30', updatedAt: '2026-12-30' }] : [])
      case 'GET projects/test/ga/status': return jsonResponse({ connected: state.property !== null, propertyId: state.property, clientEmail: null, lastSyncedAt: null, revision: revision() })
      case 'POST projects/test/google/connect': return jsonResponse({ authUrl: 'https://connect.canonry.ai/google/start?source=ga4', redirectUri: `${window.location.origin}/api/v1/google/callback` })
      case 'GET projects/test/ga/properties': return jsonResponse({ properties: [
        { propertyId: '9', displayName: 'Another site', accountName: 'Example' },
        { propertyId: '1234', displayName: 'www.test.example', accountName: 'Example' },
      ] })
      case 'POST projects/test/ga/connect': {
        const { propertyId, expectedRevision } = JSON.parse(String(init?.body)) as { propertyId: string; expectedRevision?: string }
        if (expectedRevision !== undefined && expectedRevision !== revision()) {
          return jsonResponse({ error: { code: 'CONFLICT', message: 'The GA4 connection changed.', details: { reason: 'ga4-connection-changed' } } }, 409)
        }
        state.property = propertyId
        return jsonResponse({ connected: true, propertyId: state.property, authMethod: 'oauth' })
      }
      case 'GET projects/test/runs': return jsonResponse([])
      case 'POST projects/test/ga/sync': return jsonResponse({ id: 'queued' })
      default: throw new Error('Unexpected fetch: ' + request)
    }
  })
  return { state, requests }
}

function renderPanel(account: AccountDto | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><AccountProvider account={account}><GoogleConnectionPanel projectName="test" domain="test.example" sources={['ga4']} /></AccountProvider></QueryClientProvider>)
}

test('one sign-in leads to the suggested property and its first sync', async () => {
  const { state, requests } = install({ configured: false, builtInSources: ['gsc', 'ga4'] })
  const popup = { closed: false }
  vi.spyOn(window, 'open').mockReturnValue(popup as Window)
  renderPanel()
  const signIn = await screen.findByRole('button', { name: 'Sign in with Google for Google Analytics' })
  // Opening the page reads saved state only. Google is asked after the sign-in.
  expect(requests.every(request => request.startsWith('GET ') && !request.endsWith('/properties'))).toBe(true)

  fireEvent.click(signIn)
  await waitFor(() => expect(window.open).toHaveBeenCalled())
  state.signedIn = true
  window.dispatchEvent(new MessageEvent('message', {
    source: popup as Window, origin: window.location.origin, data: { type: GOOGLE_OAUTH_COMPLETE_MESSAGE, connectionType: 'ga4' },
  }))
  const picker = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Google Analytics property' })
  await waitFor(() => expect(picker.value).toBe('1234'))
  expect(requests).not.toContain('POST projects/test/ga/connect')

  fireEvent.click(screen.getByRole('button', { name: 'Connect and sync' }))
  expect(await screen.findByRole('button', { name: 'Sync now' })).toBeTruthy()
  expect(state.property).toBe('1234')
  await waitFor(() => expect(requests.filter(request => request.startsWith('POST '))).toEqual([
    'POST projects/test/google/connect', 'POST projects/test/ga/connect', 'POST projects/test/ga/sync',
  ]))
})

test('the Google account of another website leads straight to the property, with no Google window', async () => {
  const { requests } = install({ configured: false, builtInSources: ['ga4'] }, [
    { project: 'first-client', websites: ['first.example'] },
    { project: 'other-client', websites: ['a.example', 'b.example', 'c.example'] },
  ])
  vi.spyOn(window, 'open')
  renderPanel()
  const accounts = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Already connected' })
  expect([...accounts.options].map(option => option.text)).toEqual(['first.example', 'a.example and 2 other websites'])
  fireEvent.change(accounts, { target: { value: 'other-client' } })
  fireEvent.click(screen.getByRole('button', { name: 'Use the same Google account for Google Analytics' }))

  const picker = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Google Analytics property' })
  await waitFor(() => expect(picker.value).toBe('1234'))
  expect(screen.queryByRole('combobox', { name: 'Already connected' })).toBeNull()
  expect(window.open).not.toHaveBeenCalled()
  expect(requests.filter(request => request.startsWith('POST '))).toEqual(['POST projects/test/google/connections/ga4/reuse'])
})

test('a property someone else connected meanwhile is shown, never replaced or synced', async () => {
  const { state, requests } = install({ configured: true })
  renderPanel()
  await screen.findByRole('button', { name: 'Sign in with Google for Google Analytics' })
  fireEvent.click(screen.getByText(/your own Google Cloud project/, { selector: 'summary' }))
  fireEvent.click(screen.getByRole('button', { name: 'Add key file' }))
  fireEvent.change(screen.getByLabelText('Analytics property ID'), { target: { value: '1234' } })
  const key = new File([JSON.stringify({ client_email: 'reader@example.com', private_key: 'made-up' })], 'key.json', { type: 'application/json' })
  fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [key] } })
  await screen.findByText('key.json')
  // Someone signs in elsewhere. This page has not read it yet.
  state.signedIn = true
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Connect Analytics' }).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Connect Analytics' }))
  // The refusal brings the saved state, so the same page offers the sign-in's own next step.
  fireEvent.click(await screen.findByRole('button', { name: 'Choose property' }))
  await waitFor(() => expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Google Analytics property' }).value).toBe('1234'))
  state.property = '555'
  fireEvent.click(screen.getByRole('button', { name: 'Connect and sync' }))

  expect(await screen.findByText(/Property 555/)).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toBe('The GA4 connection changed.')
  expect(state.property).toBe('555')
  expect(requests.filter(request => request.startsWith('POST '))).toEqual(['POST projects/test/ga/connect', 'POST projects/test/ga/connect'])
})

test('without the one-click sign-in, the ways to set it up yourself are open', async () => {
  install({ configured: false })
  renderPanel()
  expect(await screen.findByText(/turned off on this server/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Sign in with Google/ })).toBeNull()
  expect(screen.getByText('Use your AI agent or your own Google Cloud project').closest('details')?.open).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Add your app' }))
  expect(screen.getByLabelText('Client ID')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Add key file' }))
  expect(screen.getByLabelText('Analytics property ID')).toBeTruthy()

  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { ...window.navigator, clipboard: { writeText } })
  fireEvent.click(screen.getByRole('button', { name: 'Copy prompt' }))
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy()
  const prompt = screen.getByLabelText<HTMLTextAreaElement>('Your AI agent').value
  expect(writeText).toHaveBeenCalledWith(prompt)
  expect(prompt).toContain('Connect Google Analytics to my Canonry project "test"')
  expect(prompt).toContain('test.example')
  expect(prompt).not.toContain('Search Console')
})

test('viewers get no connection controls and send no requests', () => {
  const { requests } = install({ configured: false, builtInSources: ['ga4'] })
  const { container } = renderPanel({ name: 'Viewer', role: 'viewer' })
  expect(container.textContent).toBe('')
  expect(requests).toEqual([])
})

test('a Search Console sync keeps its button off until the run ends, and a failed run says why', async () => {
  const run = { id: 'run-1', projectId: 'p', kind: RunKinds['gsc-sync'], trigger: RunTriggers.manual, createdAt: '2026-12-30T00:00:00Z' }
  let runs: object[] = []
  let started = 0
  restore = mockFetch((url, init) => {
    const { pathname, search } = new URL(url, 'http://localhost')
    switch (`${init?.method ?? 'GET'} ${pathname.replace('/api/v1/', '')}`) {
      case 'GET settings': return jsonResponse({ google: { configured: false, builtInSources: ['gsc'] } })
      case 'GET projects/test/google/connections': return jsonResponse([{ id: 'gsc', domain: 'test.example', connectionType: 'gsc', propertyId: 'sc-domain:test.example', scopes: [], createdAt: '2026-12-30', updatedAt: '2026-12-30' }])
      case 'GET projects/test/runs':
        expect(search).toContain('kind=gsc-sync')
        return jsonResponse(runs)
      case 'POST projects/test/google/gsc/sync':
        started += 1
        runs = [{ ...run, status: RunStatuses.running }]
        return jsonResponse({ ...run, status: RunStatuses.queued })
      default: throw new Error('Unexpected fetch: ' + url)
    }
  })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><AccountProvider account={null}><GoogleConnectionPanel projectName="test" sources={['gsc']} /></AccountProvider></QueryClientProvider>)

  fireEvent.click(await screen.findByRole('button', { name: 'Sync now' }))
  await waitFor(() => expect(started).toBe(1))
  // The request has answered and the run goes on, through at least one more read of its status.
  await new Promise(resolve => { setTimeout(resolve, 2_500) })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Syncing…' }).disabled).toBe(true)

  runs = [{ ...run, status: RunStatuses.completed }]
  expect(await screen.findByText('Sync finished.', undefined, { timeout: 4_000 })).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Sync now' }).disabled).toBe(false)

  runs = [{ ...run, id: 'run-2', status: RunStatuses.failed, error: { message: 'Google refused the request' } }]
  await client.invalidateQueries()
  expect((await screen.findByRole('alert')).textContent).toContain('Google refused the request')
}, 15_000)
