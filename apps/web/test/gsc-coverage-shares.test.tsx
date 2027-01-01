import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { GscCoverageSnapshotDto, GscCoverageSummaryDto } from '@canonry/canonry-contracts'

vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return {
    ResponsiveContainer: passthrough,
    ComposedChart: passthrough,
    Line: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Tooltip: () => null,
    CartesianGrid: () => null,
  }
})

import { GscSection } from '../src/components/project/GscSection.js'
import { choose } from './menu.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(() => {
  cleanup()
})

function inspection(url: string, indexingState: string) {
  return { id: url, url, indexingState, coverageState: null, richResults: [], referringUrls: [], inspectedAt: '2026-07-25T00:00:00.000Z' }
}

/**
 * Three of four pages indexed, but shares the counts could never produce: a
 * report that divided the counts itself would print 75.0%, so these prove the
 * section prints the server's own fractions.
 */
const COVERAGE: GscCoverageSummaryDto = {
  summary: { total: 4, indexed: 3, notIndexed: 1, deindexed: 0, percentage: 75, indexedShare: 0.9996, notIndexedShare: 0.0004 },
  lastInspectedAt: '2026-07-25T00:00:00.000Z',
  lastSyncedAt: '2026-07-25T00:00:00.000Z',
  indexed: [
    inspection('https://example.com/a', 'INDEXING_ALLOWED'),
    inspection('https://example.com/b', 'INDEXING_ALLOWED'),
    inspection('https://example.com/c', 'INDEXING_ALLOWED'),
  ],
  notIndexed: [inspection('https://example.com/d', 'BLOCKED')],
  deindexed: [],
  reasonGroups: [],
}

function renderSection(coverage: GscCoverageSummaryDto, requests: unknown[] = [], history: GscCoverageSnapshotDto[] = []) {
  const restoreFetch = mockFetch((url, init) => {
    const path = pathOf(url)
    if (path.split('?')[0]?.endsWith('/runs')) return jsonResponse([])
    if (path === '/api/v1/settings') return jsonResponse({ providers: [], providerCatalog: [], google: { configured: true }, bing: { configured: false } })
    if (path.endsWith('/google/connections')) return jsonResponse([{
      id: 'gsc-1',
      domain: 'example.com',
      connectionType: 'gsc',
      propertyId: 'sc-domain:example.com',
      sitemapUrl: 'https://example.com/sitemap.xml',
      scopes: ['https://www.googleapis.com/auth/webmasters'],
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-25T00:00:00.000Z',
    }])
    if (path.includes('/google/properties')) return jsonResponse({ sites: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }] })
    if (path.includes('/google/gsc/performance/daily')) return jsonResponse({ totals: { clicks: 0, impressions: 0, ctr: 0 }, daily: [] })
    if (path.includes('/google/gsc/performance')) return jsonResponse({ rows: [], totalMatching: 0, truncated: false, latestAvailableDate: null })
    if (path.includes('/google/gsc/coverage/history')) return jsonResponse(history)
    if (path.includes('/google/gsc/inspections') || path.includes('/google/gsc/deindexed')) return jsonResponse([])
    if (path.endsWith('/google/indexing/request')) {
      requests.push(JSON.parse(String(init?.body)))
      return jsonResponse({ summary: { succeeded: 1, failed: 0, total: 1 }, results: [] })
    }
    if (path.includes('/google/gsc/coverage')) return jsonResponse(coverage)
    if (path.includes('/google/gsc/sitemaps')) return jsonResponse({ sitemaps: [], summary: { total: 0, indexes: 0, files: 0 }, preferredSubmissionUrls: [] })
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={queryClient}><GscSection projectName="test-project" refreshNonce={0} /></QueryClientProvider>)
}

test('the coverage summary prints both server shares, never the counts divided here', async () => {
  renderSection(COVERAGE)
  fireEvent.click(await screen.findByRole('tab', { name: 'Index coverage' }))
  expect(await screen.findByText('>99.9% of 4 inspected pages')).toBeTruthy()
  expect(screen.getByText('<0.1%')).toBeTruthy()
  expect(screen.queryByText(/75(?:\.0)?%/)).toBeNull()
})

test.each([
  { indexed: 5, derivedFromImpressions: 4, explained: true },
  { indexed: 3, derivedFromImpressions: 3, explained: false },
])('the coverage tab explains a different Performance count only when there is one: $indexed', async ({ indexed, derivedFromImpressions, explained }) => {
  renderSection(COVERAGE, [], [{
    date: '2026-07-25', indexed, notIndexed: 1, unknownPages: 0, verifiedByInspection: 4, derivedFromImpressions, reasonBreakdown: {},
  }])
  fireEvent.click(await screen.findByRole('tab', { name: 'Index coverage' }))
  await screen.findByText('>99.9% of 4 inspected pages')
  if (explained) expect(await screen.findByText(/The Performance tab can show a different number of indexed pages/)).toBeTruthy()
  else expect(screen.queryByText(/can show a different number/)).toBeNull()
})

test('bulk indexing sends only the project URLs in the displayed preview, and stands where unindexed pages are listed', async () => {
  const requests: unknown[] = []
  renderSection({
    ...COVERAGE, summary: { ...COVERAGE.summary, total: 5, notIndexed: 2 },
    notIndexed: [...COVERAGE.notIndexed, inspection('https://other.example.com/moved', 'BLOCKED')],
    indexingUrls: ['https://example.com/d'],
  }, requests)
  fireEvent.click(await screen.findByRole('tab', { name: 'Index coverage' }))
  const request = { name: 'Request indexing for all unindexed project URLs (1)' }
  expect(await screen.findByRole('button', request)).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: 'Indexed 3' }))
  expect(screen.queryByRole('button', request)).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: 'Not indexed 2' }))
  fireEvent.click(screen.getByRole('button', request))
  await waitFor(() => expect(requests).toEqual([{ urls: ['https://example.com/d'] }]))
})

test('the coverage status tabs take one tab stop and switch lists from the keyboard', async () => {
  const blocked = { ...inspection('https://example.com/d', 'BLOCKED'), coverageState: 'Blocked by robots.txt' }
  renderSection({
    ...COVERAGE,
    summary: { ...COVERAGE.summary, deindexed: 1 },
    deindexed: [{ url: 'https://example.com/e', previousState: 'INDEXING_ALLOWED', currentState: 'BLOCKED', transitionDate: '2026-07-24T00:00:00.000Z' }],
    notIndexed: [blocked],
    reasonGroups: [{ reason: 'Blocked by robots.txt', count: 1, urls: [blocked] }],
  })

  fireEvent.click(await screen.findByRole('tab', { name: 'Index coverage' }))
  const all = await screen.findByRole('tab', { name: 'All 4' })
  fireEvent.keyDown(all, { key: 'ArrowRight' })
  const indexed = await screen.findByRole('tab', { name: 'Indexed 3' })
  const notIndexed = screen.getByRole('tab', { name: 'Not indexed 1' })
  const deindexed = screen.getByRole('tab', { name: 'Deindexed 1' })
  expect([indexed, notIndexed, deindexed].map(tab => tab.tabIndex)).toEqual([0, -1, -1])
  expect(within(screen.getByRole('tabpanel', { name: 'Indexed 3' })).getByTitle('https://example.com/a').textContent).toBe('example.com/a')

  indexed.focus()
  fireEvent.keyDown(indexed, { key: 'ArrowRight' })
  expect(document.activeElement).toBe(notIndexed)
  expect([indexed, notIndexed, deindexed].map(tab => tab.tabIndex)).toEqual([-1, 0, -1])
  // Open one reason's pages, then leave the tab from the keyboard.
  expect(choose('All reasons', 'Blocked by robots.txt (1)')).toEqual(['All reasons', 'Blocked by robots.txt (1)'])
  expect(screen.getByRole('button', { name: 'Request indexing for reason (1)' })).toBeTruthy()
  expect(within(screen.getByRole('tabpanel', { name: 'Not indexed 1' })).getByTitle(blocked.url)).toBeTruthy()

  fireEvent.keyDown(notIndexed, { key: 'End' })
  expect(document.activeElement).toBe(deindexed)
  const lost = within(screen.getByRole('tabpanel', { name: 'Deindexed 1' }))
  expect(lost.getByTitle('https://example.com/e')).toBeTruthy()
  // Google's own names for a state read as words.
  expect(lost.getByRole('cell', { name: 'Indexing allowed' })).toBeTruthy()
  expect(lost.getByRole('cell', { name: 'Blocked' })).toBeTruthy()

  // Coming back shows the reason list again, as a click on the tab does.
  fireEvent.keyDown(deindexed, { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(notIndexed)
  expect(screen.getByRole('button', { name: 'All reasons' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Request indexing for reason (1)' })).toBeNull()

  fireEvent.keyDown(notIndexed, { key: 'Home' })
  expect(document.activeElement).toBe(all)
  fireEvent.keyDown(all, { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(deindexed)
})
