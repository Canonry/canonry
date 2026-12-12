import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return { ResponsiveContainer: passthrough, ComposedChart: passthrough, Line: () => null, XAxis: () => null, YAxis: () => null, Tooltip: () => null, CartesianGrid: () => null }
})

import { GscSection } from '../src/components/project/GscSection.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
})

test('public demo opens synthetic AI reports while configuration and live sitemap actions stay closed', async () => {
  window.__CANONRY_CONFIG__ = { demo: { enabled: true, readOnly: true, sampleData: true } }
  const requests: string[] = []
  const restoreFetch = mockFetch((url) => {
    const path = pathOf(url)
    requests.push(path)
    if (path.endsWith('/google/connections')) return jsonResponse([{
      id: 'gsc-1', domain: 'example.com', connectionType: 'gsc', propertyId: 'sc-domain:example.com', sitemapUrl: 'https://example.com/sitemap.xml',
      scopes: [], createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-25T00:00:00.000Z',
    }])
    if (path.endsWith('/google/properties')) return jsonResponse({ sites: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }] })
    if (path.includes('/google/gsc/report?')) {
      const query = new URL(url, 'http://localhost').searchParams
      return jsonResponse({
        siteUrl: 'sc-domain:example.com', scope: 'generativeAi', type: 'web', dimension: 'page',
        startDate: query.get('startDate'), endDate: query.get('endDate'), limit: 25, offset: 0,
        nextOffset: null, responseAggregationType: 'byPage',
        rows: [{ key: 'https://example.com/roofing/', clicks: 48, impressions: 1200, ctr: 0.04, position: null }],
      })
    }
    if (path.includes('/google/gsc/performance/daily')) return jsonResponse({
      totals: { clicks: 10, impressions: 100, ctr: 0.1, position: 4, positionDays: 1, days: 1 }, daily: [], trends: { clicks: null, impressions: null, ctr: null, position: null },
      window: { startDate: '2026-07-24', endDate: '2026-07-24', latestDataDate: '2026-07-24', daysSinceLatestData: 1 },
    })
    if (path.includes('/google/gsc/performance')) return jsonResponse({ rows: [], totalMatching: 0, truncated: false, latestAvailableDate: '2026-07-24' })
    if (path.includes('/google/gsc/inspections')) return jsonResponse([])
    if (path.includes('/google/gsc/deindexed')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage/history')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage')) return jsonResponse(null)
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={{ name: 'Public demo', role: 'viewer' }}>
        <GscSection projectName="test-project" refreshNonce={0} />
      </AccountProvider>
    </QueryClientProvider>,
  )

  await waitFor(() => expect(screen.getByRole('heading', { name: 'Search performance' })).not.toBeNull())
  fireEvent.click(screen.getByRole('tab', { name: 'Inspections' }))
  const inspectionFilter = screen.getByRole('textbox', { name: 'Filter exact URL' })
  fireEvent.change(inspectionFilter, { target: { value: 'https://example.com/saved-page' } })
  expect(screen.getByLabelText('Filter exact URL')).toBe(inspectionFilter)
  expect(screen.getByText('Filter exact URL').textContent).toBe('Filter exact URL')
  expect(requests).not.toContain('/api/v1/settings')
  expect(requests.some((path) => path.includes('/google/properties'))).toBe(false)
  expect(requests.some((path) => path.includes('/google/gsc/sitemaps'))).toBe(false)
  expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Sitemaps' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Add another' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Inspect URL' })).toBeNull()
  expect(screen.queryByText('Setup & Configuration')).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: 'AI performance' }))
  await screen.findByRole('link', { name: 'https://example.com/roofing/' })
  expect(requests.some(path => path.includes('/google/gsc/report?') && path.includes('scope=generativeAi'))).toBe(true)
  expect(requests.some(path => path.includes('/google/gsc/sitemaps'))).toBe(false)
  expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull()
})

test.each([
  ['a read-only API key', { account: null, apiKey: { id: 'reader', scopes: ['read'], projectId: null, readOnly: true } }],
  ['a viewer account', { account: { name: 'Viewer', role: 'viewer' as const }, apiKey: null }],
  ['a project writer', { account: null, apiKey: { id: 'writer', scopes: ['*'], projectId: 'project-1', readOnly: false } }],
])('outside the demo, %s can read stored history without invoking account-wide Google reads', async (_label, access) => {
  const requests: string[] = []
  const restoreFetch = mockFetch((url) => {
    const path = pathOf(url)
    requests.push(path)
    if (path.split('?')[0]?.endsWith('/runs')) return jsonResponse([])
    if (path.endsWith('/google/connections')) return jsonResponse([{
      id: 'gsc-1', domain: 'example.com', connectionType: 'gsc', propertyId: null, sitemapUrl: null,
      scopes: [], createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-25T00:00:00.000Z',
    }])
    if (path.includes('/google/properties')) return jsonResponse({ sites: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }] })
    if (path.endsWith('/test-project/sitemaps')) return jsonResponse({ site: { scannedAt: null, runId: null, sitemaps: [] }, google: null, bing: null })
    if (path.includes('/google/gsc/performance/daily')) return jsonResponse({
      totals: { clicks: 10, impressions: 100, ctr: 0.1, position: 4, positionDays: 1, days: 1 }, daily: [], trends: { clicks: null, impressions: null, ctr: null, position: null },
      window: { startDate: '2026-07-24', endDate: '2026-07-24', latestDataDate: '2026-07-24', daysSinceLatestData: 1 },
    })
    if (path.includes('/google/gsc/performance')) return jsonResponse({ rows: [], totalMatching: 0, truncated: false, latestAvailableDate: '2026-07-24' })
    if (path.includes('/google/gsc/inspections')) return jsonResponse([])
    if (path.includes('/google/gsc/deindexed')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage/history')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage')) return jsonResponse(null)
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={access.account} apiKey={access.apiKey}>
        <GscSection projectName="test-project" refreshNonce={0} />
      </AccountProvider>
    </QueryClientProvider>,
  )

  await screen.findByRole('heading', { name: 'Search performance' })
  expect(screen.queryByRole('tab', { name: 'AI performance' })).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: 'Sitemaps' }))
  expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: 'Inspections' }))
  expect(screen.getByRole('heading', { name: 'Inspection log' })).toBeTruthy()
  if (access.apiKey?.projectId) {
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Setup & Configuration' }))
    expect(screen.getByRole('button', { name: 'Queue sync' }).hasAttribute('disabled')).toBe(true)
    expect(screen.queryByRole('combobox', { name: 'Property URL' })).toBeNull()
  } else {
    expect(screen.queryByRole('button', { name: 'Inspect URL' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Setup & Configuration' })).toBeNull()
  }
  expect(requests.filter(path => /\/google\/(?:properties|gsc\/report)|\/settings/.test(path))).toEqual([])
})
