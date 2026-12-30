import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { AccountProvider } from '../src/contexts/account-context.js'
import { GoogleConnectionPanel } from '../src/components/project/GoogleConnectionPanel.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

vi.mock('@tanstack/react-router', async importOriginal => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}))

afterEach(() => { cleanup(); vi.restoreAllMocks() })

test('read-only Google grant offers an explicit property selection and initial sync', async () => {
  let connected = false
  const requests: string[] = []
  const restore = mockFetch((url, init) => {
    const path = new URL(url, 'http://localhost').pathname
    requests.push((init?.method ?? 'GET') + ' ' + path)
    if (path.endsWith('/settings')) return jsonResponse({ google: { configured: false, builtInSources: ['gsc', 'ga4'] } })
    if (path.endsWith('/google/connections')) return jsonResponse([{ id: 'ga', domain: 'test.example', connectionType: 'ga4', propertyId: connected ? '1234' : null, scopes: ['https://www.googleapis.com/auth/analytics.readonly'], googleApp: 'canonry', createdAt: '2026-12-30', updatedAt: '2026-12-30' }])
    if (path.endsWith('/ga/status')) return jsonResponse({ connected, propertyId: connected ? '1234' : null, clientEmail: null, lastSyncedAt: null })
    if (path.endsWith('/ga/properties')) return jsonResponse({ properties: [{ propertyId: '1234', displayName: 'Website', accountName: 'Example' }] })
    if (path.endsWith('/ga/connect')) {
      expect(JSON.parse(String(init?.body))).toEqual({ propertyId: '1234' })
      connected = true
      return jsonResponse({ connected: true, propertyId: '1234', authMethod: 'oauth' })
    }
    if (path.endsWith('/ga/sync')) return jsonResponse({ id: 'queued' })
    throw new Error('Unexpected fetch: ' + url)
  })
  try {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><AccountProvider account={null}><GoogleConnectionPanel projectName="test" sources={['ga4']} /></AccountProvider></QueryClientProvider>)
    expect(requests).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Connect Google' }))
    fireEvent.click(await screen.findByRole('button', { name: 'List properties' }))
    const picker = await screen.findByRole('combobox', { name: 'Google Analytics 4 property' })
    expect(screen.getByRole('button', { name: 'Connect & sync' })).toHaveProperty('disabled', true)
    fireEvent.change(picker, { target: { value: '1234' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect & sync' }))
    await waitFor(() => expect(requests).toContain('POST /api/v1/projects/test/ga/sync'))
    expect(requests.filter(x => x === 'POST /api/v1/projects/test/ga/connect')).toHaveLength(1)
    expect(await screen.findByText('Property: 1234')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeTruthy()
  } finally { restore() }
})

test('viewers cannot start the authorization flow', () => {
  const client = new QueryClient()
  render(<QueryClientProvider client={client}><AccountProvider account={{ name: 'Viewer', role: 'viewer' }}><GoogleConnectionPanel projectName="test" /></AccountProvider></QueryClientProvider>)
  expect(screen.queryByRole('button', { name: 'Connect Google' })).toBeNull()
})
