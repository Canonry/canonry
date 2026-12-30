import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import type { AccountDto } from '@canonry/canonry-contracts'
import { AccountProvider } from '../src/contexts/account-context.js'
import { GoogleConnectionPanel } from '../src/components/project/GoogleConnectionPanel.js'
import { GOOGLE_OAUTH_COMPLETE_MESSAGE } from '../src/lib/google-oauth-popup.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

vi.mock('@tanstack/react-router', async importOriginal => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}))

let restore = () => {}
afterEach(() => { cleanup(); restore(); vi.restoreAllMocks() })

/** A saved install whose Google sign-in finishes when the test says so. */
function install(google: { configured: boolean; builtInSources?: string[] }) {
  const state = { signedIn: false, property: null as string | null }
  const requests: string[] = []
  restore = mockFetch((url, init) => {
    const path = new URL(url, 'http://localhost').pathname
    const request = `${init?.method ?? 'GET'} ${path.replace('/api/v1/', '')}`
    requests.push(request)
    switch (request) {
      case 'GET settings': return jsonResponse({ google })
      case 'GET projects/test/google/connections': return jsonResponse(state.signedIn ? [{ id: 'ga', domain: 'test.example', connectionType: 'ga4', propertyId: state.property, scopes: [], googleApp: 'canonry', createdAt: '2026-12-30', updatedAt: '2026-12-30' }] : [])
      case 'GET projects/test/ga/status': return jsonResponse({ connected: state.property !== null, propertyId: state.property, clientEmail: null, lastSyncedAt: null })
      case 'POST projects/test/google/connect': return jsonResponse({ authUrl: 'https://connect.canonry.ai/google/start?source=ga4', redirectUri: `${window.location.origin}/api/v1/google/callback` })
      case 'GET projects/test/ga/properties': return jsonResponse({ properties: [
        { propertyId: '9', displayName: 'Another site', accountName: 'Example' },
        { propertyId: '1234', displayName: 'www.test.example', accountName: 'Example' },
      ] })
      case 'POST projects/test/ga/connect':
        state.property = (JSON.parse(String(init?.body)) as { propertyId: string }).propertyId
        return jsonResponse({ connected: true, propertyId: state.property, authMethod: 'oauth' })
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

test('without the one-click sign-in, the ways to set it up yourself are open', async () => {
  install({ configured: false })
  renderPanel()
  expect(await screen.findByText(/turned off on this server/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Sign in with Google/ })).toBeNull()
  expect(screen.getByText('Use your own Google Cloud project or terminal').closest('details')?.open).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Add your app' }))
  expect(screen.getByLabelText('Client ID')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Add key file' }))
  expect(screen.getByLabelText('Analytics property ID')).toBeTruthy()
  expect(screen.getByText('canonry google connect test --type ga4')).toBeTruthy()
})

test('viewers get no connection controls and send no requests', () => {
  const { requests } = install({ configured: false, builtInSources: ['ga4'] })
  const { container } = renderPanel({ name: 'Viewer', role: 'viewer' })
  expect(container.textContent).toBe('')
  expect(requests).toEqual([])
})
