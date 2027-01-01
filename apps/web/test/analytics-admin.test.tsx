import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, onTestFinished, test } from 'vitest'
import { ProviderSettings } from '../src/components/project/AnalyticsSources.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

afterEach(cleanup)

function mountSettings(reconnectRequired = false) {
  const writes: unknown[] = []
  const targets = [{ stableKey: 'harbor', label: 'Harbor Homes' }, { stableKey: 'bay', label: 'Bay Rentals' }]
  const connections = targets.map(({ stableKey }) => ({
    reconnectRequired: reconnectRequired && stableKey === 'harbor',
    provider: 'amplitude', displayName: 'Amplitude', countUnit: 'page_views', settings: {},
    connectedAt: '2026-10-02T12:00:00Z', updatedAt: '2026-10-02T12:00:00Z', revision: 'revision-' + stableKey,
    targetKey: stableKey, dataFrom: null, dataThrough: null,
    lastSync: reconnectRequired ? null : { runId: 'sync-' + stableKey, status: 'cancelled', startedAt: null, finishedAt: null, error: '{"message":"Cancelled by user"}' },
  }))
  onTestFinished(mockFetch((url, init) => {
    const path = new URL(url).pathname
    if (path.endsWith('/web-analytics/providers')) return jsonResponse({ providers: [{
      id: 'amplitude', displayName: 'Amplitude', description: 'Page views', countUnit: 'page_views',
      credentials: [{ key: 'apiKey', label: 'API key', kind: 'secret', required: true, description: 'Project key' }], settings: [], maxSyncDays: 180,
    }] })
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: { revision: 5, plan: { targets } } })
    if (path.endsWith('/web-analytics/status')) {
      if (reconnectRequired && !url.includes('includeConflicts=true')) return jsonResponse({
        error: { code: 'CONFLICT', message: 'Reconnect before reading.', details: { reason: 'web-analytics-connection-changed' } },
      }, 409)
      return jsonResponse({ connections })
    }
    if (path.endsWith('/web-analytics/connect')) {
      writes.push(JSON.parse(String(init?.body)))
      return jsonResponse({ verification: { notes: [] }, clearedStoredData: true })
    }
    if (path.endsWith('/web-analytics/sync')) {
      writes.push(JSON.parse(String(init?.body)))
      return jsonResponse({ syncs: [] })
    }
    throw new Error(`Unexpected request to ${path}`)
  }))
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ProviderSettings projectName="homes" source="amplitude" targetKey={reconnectRequired ? 'harbor' : undefined} />
  </QueryClientProvider>)
  return writes
}

test('whole-project sync reviews and refreshes all linked Properties without a project account', async () => {
  const writes = mountSettings()
  fireEvent.change(await screen.findByRole('combobox', { name: 'Amplitude sync period' }), { target: { value: '7' } })
  fireEvent.click(screen.getByRole('button', { name: 'Sync all Amplitude connections' }))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText('Harbor Homes')).toBeTruthy()
  expect(dialog.getByText('Bay Rentals')).toBeTruthy()
  expect(writes).toEqual([])
  fireEvent.click(dialog.getByRole('button', { name: 'Confirm sync' }))
  await waitFor(() => expect(writes).toEqual([{ provider: 'amplitude', days: 7 }]))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  fireEvent.change(screen.getByRole('combobox', { name: 'Amplitude scope' }), { target: { value: 'harbor' } })
  expect(screen.getByText('Cancelled by user')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Sync Amplitude' }))
  fireEvent.click(screen.getByRole('button', { name: 'Confirm sync' }))
  await waitFor(() => expect(writes[1]).toEqual({ provider: 'amplitude', targetKey: 'harbor', days: 7 }))
})

test('a conflicted source can be reconnected without offering stale counts or hiding a healthy sibling', async () => {
  const writes = mountSettings(true)
  const scope = await screen.findByRole('combobox', { name: 'Amplitude scope' })
  expect(screen.getByText('Reconnect required')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Sync Amplitude' })).toBeNull()
  fireEvent.change(scope, { target: { value: 'bay' } })
  expect(screen.getByRole('button', { name: 'Sync Amplitude' })).toBeTruthy()
  fireEvent.change(scope, { target: { value: 'harbor' } })
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect Amplitude' }))
  fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'replacement' } })
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(screen.getByRole('button', { name: 'Verify and reconnect' }))
  await waitFor(() => expect(writes).toEqual([{
    provider: 'amplitude', targetKey: 'harbor', expectedRevision: 'revision-harbor',
    credentials: { apiKey: 'replacement' }, settings: {},
  }]))
})
