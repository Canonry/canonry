import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { BING_OAUTH_COMPLETE_MESSAGE, RunKinds, RunStatuses, RunTriggers, type AccountDto } from '@canonry/canonry-contracts'
import { AccountProvider } from '../src/contexts/account-context.js'
import { BingConnectionPanel } from '../src/components/project/BingConnectionPanel.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

vi.mock('@tanstack/react-router', async importOriginal => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}))

let restore = () => {}
afterEach(() => { cleanup(); restore(); vi.restoreAllMocks() })

const SITE = 'https://test.example/'
const run = { id: 'run-1', projectId: 'p', kind: RunKinds['bing-sync'], trigger: RunTriggers.manual, createdAt: '2026-12-30T00:00:00Z' }

/** A saved install. The test says when the sign-in finished and whether it selected a site. */
function install(oauth: object, authUrl = 'https://connect.canonry.ai/bing/start?return_to=x') {
  const state = { connected: false, siteUrl: null as string | null, authMethod: null as string | null, runs: [] as object[] }
  const requests: string[] = []
  restore = mockFetch((url, init) => {
    const request = `${init?.method ?? 'GET'} ${new URL(url, 'http://localhost').pathname.replace('/api/v1/', '')}`
    requests.push(request)
    switch (request) {
      case 'GET settings': return jsonResponse({ bing: { configured: false, oauth: { configured: false, redirectUri: null, ...oauth } } })
      case 'PUT settings/bing': return jsonResponse({ configured: true })
      case 'GET projects/test/bing/status': return jsonResponse({ connected: state.connected, domain: 'test.example', siteUrl: state.siteUrl, authMethod: state.authMethod, createdAt: null, updatedAt: null })
      case 'POST projects/test/bing/oauth/connect': return jsonResponse({ authUrl, redirectUri: `${window.location.origin}/api/v1/bing/callback` })
      case 'GET projects/test/bing/sites': return jsonResponse({ sites: [
        { url: 'https://other.example/', verified: true }, { url: 'https://unverified.example/', verified: false }, { url: SITE, verified: true },
      ] })
      case 'POST projects/test/bing/connect':
        if ((JSON.parse(String(init?.body)) as { apiKey?: string }).apiKey) return jsonResponse({ error: { code: 'VALIDATION_ERROR', message: 'Bing refused this key.' } }, 400)
        expect(JSON.parse(String(init?.body))).toEqual({ useSavedKey: true })
        Object.assign(state, { connected: true, authMethod: 'api-key' })
        return jsonResponse({ connected: true, domain: 'test.example', siteUrl: null, availableSites: [{ url: SITE, verified: true }] })
      case 'POST projects/test/bing/set-site':
        state.siteUrl = (JSON.parse(String(init?.body)) as { siteUrl: string }).siteUrl
        return jsonResponse({ siteUrl: state.siteUrl })
      case 'POST projects/test/bing/sync':
        state.runs = [{ ...run, status: RunStatuses.running }]
        return jsonResponse({ ...run, status: RunStatuses.queued })
      case 'GET projects/test/runs': return jsonResponse(state.runs)
      default: throw new Error('Unexpected fetch: ' + request)
    }
  })
  return { state, requests, writes: () => requests.filter(request => !request.startsWith('GET ')) }
}

function renderPanel(account: AccountDto | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><AccountProvider account={account}><BingConnectionPanel projectName="test" domain="test.example" /></AccountProvider></QueryClientProvider>)
}

async function signIn(finish: () => void) {
  const popup = { closed: false }
  vi.spyOn(window, 'open').mockReturnValue(popup as Window)
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in to Bing' }))
  await waitFor(() => expect(window.open).toHaveBeenCalled())
  finish()
  window.dispatchEvent(new MessageEvent('message', { source: popup as Window, origin: window.location.origin, data: { type: BING_OAUTH_COMPLETE_MESSAGE } }))
}

test('one sign-in starts the first sync, and its button stays off until that ends', async () => {
  const { state, requests, writes } = install({ oneClick: 'ready' })
  renderPanel()
  expect(await screen.findByText(/Read-only access/)).toBeTruthy()
  expect(requests.every(request => request.startsWith('GET ') && !request.endsWith('/sites'))).toBe(true)

  await signIn(() => Object.assign(state, { connected: true, authMethod: 'oauth', siteUrl: SITE }))
  expect((await screen.findByRole<HTMLButtonElement>('button', { name: 'Syncing…' })).disabled).toBe(true)
  await waitFor(() => expect(writes()).toEqual(['POST projects/test/bing/oauth/connect', 'POST projects/test/bing/sync']))

  state.runs = [{ ...run, status: RunStatuses.completed }]
  expect(await screen.findByText('Sync finished.', undefined, { timeout: 6_000 })).toBeTruthy()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Sync now' }).disabled).toBe(false)
}, 15_000)

test('an account with several sites asks for one, suggests the project’s and offers verified ones only', async () => {
  const { state, writes } = install({ oneClick: 'ready' })
  renderPanel()
  await signIn(() => Object.assign(state, { connected: true, authMethod: 'oauth' }))
  const picker = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Bing site' })
  await waitFor(() => expect(picker.value).toBe(SITE))
  expect([...picker.options].map(option => option.value)).toEqual(['', 'https://other.example/', SITE])
  expect(writes()).toEqual(['POST projects/test/bing/oauth/connect'])
  fireEvent.click(screen.getByRole('button', { name: 'Connect and sync' }))
  expect(await screen.findByRole('button', { name: 'Syncing…' })).toBeTruthy()
  expect(writes().slice(1)).toEqual(['POST projects/test/bing/set-site', 'POST projects/test/bing/sync'])
})

test('without the one-click sign-in, a key or an own client is open to set up', async () => {
  const { writes } = install({ oneClick: 'off', redirectUri: 'http://canonry.localhost:4100/api/v1/bing/callback' })
  renderPanel()
  expect(await screen.findByText(/turned off on this server/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Sign in to Bing' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Copy prompt' })).toBeNull()
  expect(screen.getByText('Use an API key or your own OAuth client').closest('details')?.open).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Add your client' }))
  expect(screen.getByText('http://canonry.localhost:4100/api/v1/bing/callback')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'id' } })
  fireEvent.change(screen.getByLabelText('Client secret'), { target: { value: 'secret' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save OAuth client' }))
  await waitFor(() => expect(writes()).toEqual(['PUT settings/bing']))
  fireEvent.click(screen.getByRole('button', { name: 'Use a key' }))
  // A refused key stays in its field: with the field empty, the same button would connect with the saved key.
  const key = screen.getByLabelText<HTMLInputElement>('API key')
  fireEvent.change(key, { target: { value: 'client-key' } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Bing refused this key.')
  expect(key.value).toBe('client-key')
  fireEvent.change(key, { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect with saved key' }))
  expect(await screen.findByRole('combobox', { name: 'Bing site' })).toBeTruthy()
})

test('the sign-in opens only Bing or the sign-in service', async () => {
  install({ oneClick: 'ready' }, 'https://evil.example/bing/start?x=1')
  const open = vi.spyOn(window, 'open')
  renderPanel()
  fireEvent.click(await screen.findByRole('button', { name: 'Sign in to Bing' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Unexpected OAuth redirect URL')
  expect(open).not.toHaveBeenCalled()
})

test('viewers get no connection controls and send no requests', () => {
  const { requests } = install({ oneClick: 'ready' })
  const { container } = renderPanel({ name: 'Viewer', role: 'viewer' })
  expect(container.textContent).toBe('')
  expect(requests).toEqual([])
})
