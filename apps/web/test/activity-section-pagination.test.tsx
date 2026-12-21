import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

// Recharts needs a sized container (jsdom has none); stub it like the other
// chart-bearing section tests so we assert on the textual layer, not the SVG.
vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return {
    ResponsiveContainer: passthrough,
    ComposedChart: passthrough,
    BarChart: passthrough,
    Bar: () => null,
    Line: () => null,
    Area: () => null,
    XAxis: () => null,
    YAxis: () => null,
    CartesianGrid: () => null,
    Tooltip: () => null,
    Legend: () => null,
    ReferenceArea: () => null,
    Cell: () => null,
  }
})

import { ClickThroughActivity } from '../src/components/project/ActivitySection.js'
import type { ApiGaTrafficAiLandingPage } from '../src/api.js'
import { mockFetch, jsonResponse } from './mock-fetch.js'

afterEach(() => {
  cleanup()
})

function emptyBucket() {
  return { sessions: 0, sharePct: 0, sharePctDisplay: '0%' }
}

/** A full ApiGaTraffic fixture with a parametrizable set of AI landing-page rows. */
function makeTraffic(aiReferralLandingPages: ApiGaTrafficAiLandingPage[]) {
  return {
    totalSessions: 0,
    totalOrganicSessions: 0,
    totalDirectSessions: 0,
    totalUsers: 0,
    topPages: [],
    aiReferrals: [],
    aiReferralLandingPages,
    aiSessionsDeduped: 0,
    paidAiSessionsDeduped: 0,
    organicAiSessionsDeduped: 0,
    aiSessionsBySession: 0,
    paidAiSessionsBySession: 0,
    organicAiSessionsBySession: 0,
    socialReferrals: [],
    socialSessions: 0,
    socialUsers: 0,
    channelBreakdown: {
      organic: emptyBucket(),
      social: emptyBucket(),
      direct: emptyBucket(),
      ai: emptyBucket(),
      other: emptyBucket(),
    },
    organicSharePct: 0,
    aiSharePct: 0,
    aiSharePctBySession: 0,
    paidAiSharePct: 0,
    paidAiSharePctBySession: 0,
    organicAiSharePct: 0,
    organicAiSharePctBySession: 0,
    socialSharePct: 0,
    directSharePct: 0,
    organicSharePctDisplay: '0%',
    aiSharePctDisplay: '0%',
    aiSharePctBySessionDisplay: '0%',
    paidAiSharePctDisplay: '0%',
    paidAiSharePctBySessionDisplay: '0%',
    organicAiSharePctDisplay: '0%',
    organicAiSharePctBySessionDisplay: '0%',
    socialSharePctDisplay: '0%',
    directSharePctDisplay: '0%',
    otherSessions: 0,
    otherSharePct: 0,
    otherSharePctDisplay: '0%',
    lastSyncedAt: '2026-06-09T00:00:00.000Z',
    periodStart: '2026-05-10',
    periodEnd: '2026-06-09',
  }
}

/** N AI landing-page rows with descending sessions so sort order is deterministic. */
function makeLandingPages(count: number): ApiGaTrafficAiLandingPage[] {
  return Array.from({ length: count }, (_, i) => ({
    source: 'chatgpt.com',
    medium: 'referral',
    trafficClass: 'organic',
    sourceDimension: 'session' as const,
    landingPage: `/page-${String(i).padStart(3, '0')}`,
    sessions: count - i,
  }))
}

function renderPanel(landingPages: ApiGaTrafficAiLandingPage[]) {
  const restoreFetch = mockFetch((url) => {
    const urlPath = url.split('?')[0]!
    if (urlPath.endsWith('/projects/test-project/ga/status')) {
      return jsonResponse({
        connected: true,
        propertyId: '123456',
        clientEmail: 'svc@example.com',
        lastSyncedAt: '2026-06-09T00:00:00.000Z',
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: '2026-06-09T00:00:00.000Z',
      })
    }
    if (urlPath.endsWith('/projects/test-project/ga/traffic')) {
      return jsonResponse(makeTraffic(landingPages))
    }
    if (urlPath.endsWith('/projects/test-project/ga/overview')) {
      return jsonResponse({
        window: '30d',
        current: { startDate: '2026-05-10', endDate: '2026-06-09' },
        previous: { startDate: null, endDate: null },
        totals: { activeUsers: 0, newUsers: 0, totalUsers: 0, sessions: 100, organicSessions: 0, views: 0, eventCount: 0, keyEvents: 0, engagementRate: null, bounceRate: null, averageEngagementTimeSeconds: null },
        previousTotals: { activeUsers: null, newUsers: null, totalUsers: null, sessions: null, organicSessions: null, views: null, eventCount: null, keyEvents: null, engagementRate: null, bounceRate: null, averageEngagementTimeSeconds: null },
        changePct: { activeUsers: null, newUsers: null, totalUsers: null, sessions: null, organicSessions: null, views: null, eventCount: null, keyEvents: null, engagementRate: null, bounceRate: null, averageEngagementTimeSeconds: null },
        days: [],
        syncedAt: '2026-06-09T00:00:00.000Z',
      })
    }
    if (urlPath.endsWith('/api/v1/status')) return jsonResponse({ projects: [] })
    if (urlPath.endsWith('/projects/test-project/ga/ai-referral-daily')) return jsonResponse({ days: [], sources: [], totalSessions: 0, totalPaidSessions: 0, totalOrganicSessions: 0 })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <ClickThroughActivity projectName="test-project" />
    </QueryClientProvider>,
  )
}

/** AI landing pages show top 5 rows with an "All N pages" link into the full list view. */
async function openAiLandingPages() {
  const link = await screen.findByRole('button', { name: /^All \d+ pages$/ })
  fireEvent.click(link)
  await screen.findByRole('heading', { name: 'Pages AI visitors land on' })
}

test('shows 10 landing pages first, steps by 100, and expands all rows', async () => {
  renderPanel(makeLandingPages(120))
  await openAiLandingPages()

  // Initial view: first 10 rows render, the 11th does not.
  expect(screen.getByRole('heading', { name: '120 pages' })).toBeTruthy()
  expect(screen.getByText('Showing 10 of 120')).toBeTruthy()
  expect(screen.getByText('/page-000')).toBeTruthy()
  expect(screen.getByText('/page-009')).toBeTruthy()
  expect(screen.queryByText('/page-010')).toBeNull()

  // Step by 100 when more than 100 rows remain.
  fireEvent.click(screen.getByRole('button', { name: 'Show 100 more' }))
  await waitFor(() => expect(screen.getByText('Showing 110 of 120')).toBeTruthy())
  expect(screen.getByText('/page-109')).toBeTruthy()
  expect(screen.queryByText('/page-110')).toBeNull()

  // Fewer than 100 remain: offer "Show all 120 pages" and reveal the rest.
  fireEvent.click(screen.getByRole('button', { name: 'Show all 120 pages' }))
  await waitFor(() => expect(screen.getByText('/page-119')).toBeTruthy())
  expect(screen.queryByText(/^Showing /)).toBeNull()

  // Collapses back to 10 rows via "Show fewer".
  fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
  await waitFor(() => expect(screen.getByText('Showing 10 of 120')).toBeTruthy())
  expect(screen.queryByText('/page-010')).toBeNull()
})

test('renders no show-more or search controls when there are 10 or fewer rows', async () => {
  renderPanel(makeLandingPages(10))
  await openAiLandingPages()

  expect(screen.getByRole('heading', { name: '10 pages' })).toBeTruthy()
  expect(screen.getByText('/page-009')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /^Show / })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull()
  expect(screen.queryByRole('searchbox', { name: 'Find a page' })).toBeNull()
})

test('middle-truncates long URLs while preserving the full value for filtering and accessibility', async () => {
  const landingPage = `/audit?olref=${'summer-launch-'.repeat(8)}&campaign=summer-launch&content=footer-link`
  renderPanel([
    {
      source: 'chatgpt.com',
      medium: 'referral',
      sourceDimension: 'manual_utm',
      landingPage,
      sessions: 50,
      users: 9,
    },
    ...makeLandingPages(30),
  ])
  await openAiLandingPages()

  expect(screen.getByText('Showing 10 of 31')).toBeTruthy()
  const expectedDisplay = `${[...landingPage].slice(0, 36).join('')}…${[...landingPage].slice(-18).join('')}`
  const displayedUrl = screen.getByText(expectedDisplay)
  expect(displayedUrl.getAttribute('aria-hidden')).toBe('true')
  expect(displayedUrl.parentElement?.getAttribute('title')).toBe(landingPage)
  expect(displayedUrl.parentElement?.querySelector('.sr-only')?.textContent).toBe(landingPage)

  const filter = screen.getByRole('searchbox', { name: 'Find a page' })
  fireEvent.change(filter, { target: { value: 'olref campaign summer footer' } })

  await waitFor(() => expect(screen.queryByText('/page-000')).toBeNull())
  expect(screen.getByText(expectedDisplay)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /^Show / })).toBeNull()

  fireEvent.change(filter, { target: { value: 'campaign=missing' } })
  await waitFor(() => expect(screen.getByText('No matches')).toBeTruthy())

  fireEvent.click(screen.getByRole('button', { name: 'Clear find a page' }))
  await waitFor(() => expect(screen.getByText('Showing 10 of 31')).toBeTruthy())
})
