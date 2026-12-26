import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

// Recharts needs a sized container (jsdom has none); stub it like the other
// chart-bearing section tests so we assert on the textual layer, not the SVG.
vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return {
    ResponsiveContainer: passthrough,
    ComposedChart: passthrough,
    Line: () => null,
    Area: () => null,
    XAxis: () => null,
    YAxis: () => null,
    CartesianGrid: () => null,
    Tooltip: () => null,
    Legend: () => null,
    ReferenceArea: () => null,
  }
})

import { GbpSection } from '../src/components/project/GbpSection.js'
import { AccountProvider, type ApiKeyAccess, type SignedInAccount } from '../src/contexts/account-context.js'
import { pinClockIn2026 } from './date-display.js'
import { mockFetch, jsonResponse } from './mock-fetch.js'

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
  window.history.replaceState(null, '', window.location.pathname)
})

function renderGbpSection({
  account = null,
  apiKey = null,
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
}: { account?: SignedInAccount | null; apiKey?: ApiKeyAccess | null; queryClient?: QueryClient } = {}) {
  return render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={account} apiKey={apiKey}>
        <GbpSection projectName="test-project" projectId="p1" projectDomain="harborline.example.com" />
      </AccountProvider>
    </QueryClientProvider>,
  )
}

const signedInViewer: SignedInAccount = { name: 'Viewer', role: 'viewer' }

/** Request log for a test: "METHOD /path" for every fetch the section makes. */
function recordRequests() {
  const requests: string[] = []
  return {
    requests,
    record(url: string, init?: RequestInit) {
      requests.push(`${init?.method ?? 'GET'} ${url.split('?')[0]!.replace(/^https?:\/\/[^/]+/, '')}`)
    },
  }
}

const gbpConnection = {
  id: 'conn-1',
  domain: 'harborline.example.com',
  connectionType: 'gbp',
  scopes: ['https://www.googleapis.com/auth/business.manage'],
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
}

function makeLocation(over: Record<string, unknown>) {
  return {
    id: 'loc-1', projectId: 'p1', accountName: 'accounts/1', locationName: 'locations/123',
    displayName: 'Harborline Bayside', primaryCategoryDisplayName: 'Hotel',
    storefrontAddress: '100 Example Ave, Monterey, CA', websiteUri: 'https://harborline.example.com',
    placeId: 'ChIJ-place-123', mapsUri: 'https://maps.google.com/?cid=123',
    additionalCategories: ['Boutique hotel'],
    description: 'A small hotel by the bay.',
    serviceArea: null,
    regularHours: { periods: [] },
    primaryPhone: '+13105550100',
    openStatus: 'OPEN',
    openingDate: '2024',
    selected: true, syncedAt: '2026-05-20T00:00:00.000Z',
    createdAt: '2026-05-01T00:00:00.000Z', updatedAt: '2026-05-20T00:00:00.000Z',
    ...over,
  }
}

function emptySummary() {
  return {
    scope: { locationName: null, locationCount: 1 },
    performance: {
      totals: {},
      recent7d: {},
      prior7d: {},
      deltaPct: {},
      window28: {
        startDate: '2026-11-21',
        endDate: '2026-12-18',
        totals: {},
        priorTotals: null,
        deltaPct: null,
      },
    },
    freshness: { dataThroughDate: '2026-12-18', latestStoredDate: '2026-12-19', pendingDays: 1 },
    timeseries: [],
    keywords: { total: 0, thresholdedCount: 0, thresholdedPct: 0 },
    placeActions: { total: 0, hasReservationCta: false, hasBookingCta: false, hasDirectMerchantCta: false },
    lodging: { lodgingLocationCount: 0, populatedLodgingCount: 0, emptyLodgingCount: 0 },
    profileCompleteness: {
      locationCount: 1,
      withSecondaryCategories: 0,
      secondaryCategoryTotal: 0,
      withDescription: 0,
      withServiceArea: 0,
      withHours: 0,
      withPrimaryPhone: 0,
      permanentlyClosed: 0,
      temporarilyClosed: 0,
    },
  }
}

/** The stored GBP reads a connected section makes on mount. */
function connectedGbpRead(urlPath: string, locations: unknown[], overrides: {
  summary?: unknown
  reviews?: unknown
  keywords?: unknown
  lodging?: unknown
  placeActions?: unknown
} = {}): Response | null {
  if (urlPath.endsWith('/projects/test-project/google/connections')) return jsonResponse([gbpConnection])
  if (urlPath.endsWith('/projects/test-project/gbp/summary')) return jsonResponse(overrides.summary ?? emptySummary())
  if (urlPath.endsWith('/projects/test-project/gbp/locations')) {
    return jsonResponse({ locations, totalDiscovered: locations.length, totalSelected: locations.filter((l: { selected?: boolean }) => l.selected).length })
  }
  if (urlPath.endsWith('/projects/test-project/gbp/keywords')) {
    return jsonResponse(overrides.keywords ?? { keywords: [], total: 0, thresholdedPct: 0 })
  }
  if (urlPath.endsWith('/projects/test-project/gbp/reviews')) {
    return jsonResponse(overrides.reviews ?? { negativeMaxStars: 3, locations: [], reviews: [], total: 0 })
  }
  if (urlPath.endsWith('/projects/test-project/gbp/lodging')) {
    return jsonResponse(overrides.lodging ?? { lodging: [], total: 0 })
  }
  if (urlPath.endsWith('/projects/test-project/gbp/place-actions')) {
    return jsonResponse(overrides.placeActions ?? { placeActions: [], total: 0 })
  }
  return null
}

test('renders connected GBP data: 28-day scorecard, Where people saw it, Searches, Reviews, and Profile', async () => {
  pinClockIn2026()
  const log = recordRequests()
  const restoreFetch = mockFetch((url, init) => {
    log.record(url, init)
    const urlPath = url.split('?')[0]!
    const res = connectedGbpRead(urlPath, [makeLocation({})], {
      summary: {
        scope: { locationName: null, locationCount: 1 },
        performance: {
          totals: { WEBSITE_CLICKS: 100, CALL_CLICKS: 25, BUSINESS_DIRECTION_REQUESTS: 40 },
          recent7d: {},
          prior7d: {},
          deltaPct: {},
          window28: {
            startDate: '2026-04-22',
            endDate: '2026-05-19',
            totals: {
              BUSINESS_IMPRESSIONS_MOBILE_SEARCH: 500,
              BUSINESS_IMPRESSIONS_DESKTOP_SEARCH: 200,
              BUSINESS_IMPRESSIONS_MOBILE_MAPS: 200,
              BUSINESS_IMPRESSIONS_DESKTOP_MAPS: 100,
              WEBSITE_CLICKS: 100,
              CALL_CLICKS: 25,
              BUSINESS_DIRECTION_REQUESTS: 40,
            },
            priorTotals: {
              BUSINESS_IMPRESSIONS_MOBILE_SEARCH: 400,
              BUSINESS_IMPRESSIONS_DESKTOP_SEARCH: 200,
              BUSINESS_IMPRESSIONS_MOBILE_MAPS: 100,
              BUSINESS_IMPRESSIONS_DESKTOP_MAPS: 100,
              WEBSITE_CLICKS: 80,
              CALL_CLICKS: 25,
              BUSINESS_DIRECTION_REQUESTS: 50,
            },
            deltaPct: {},
          },
        },
        freshness: { dataThroughDate: '2026-05-19', latestStoredDate: '2026-05-20', pendingDays: 1 },
        timeseries: [
          { date: '2026-05-18', pending: false, metrics: { BUSINESS_IMPRESSIONS_MOBILE_SEARCH: 40, WEBSITE_CLICKS: 12 } },
          { date: '2026-05-19', pending: false, metrics: { BUSINESS_IMPRESSIONS_MOBILE_SEARCH: 60, WEBSITE_CLICKS: 18 } },
          { date: '2026-05-20', pending: true, metrics: { BUSINESS_IMPRESSIONS_MOBILE_SEARCH: 0, WEBSITE_CLICKS: 0 } },
        ],
        keywords: { total: 3, thresholdedCount: 1, thresholdedPct: 33.333333 },
        placeActions: { total: 1, hasReservationCta: false, hasBookingCta: true, hasDirectMerchantCta: false },
        lodging: { lodgingLocationCount: 1, populatedLodgingCount: 0, emptyLodgingCount: 1 },
        profileCompleteness: {
          locationCount: 1,
          withSecondaryCategories: 1,
          secondaryCategoryTotal: 1,
          withDescription: 1,
          withServiceArea: 0,
          withHours: 1,
          withPrimaryPhone: 1,
          permanentlyClosed: 0,
          temporarilyClosed: 0,
        },
      },
      keywords: {
        keywords: [
          { locationName: 'locations/123', periodStart: '2026-04', periodEnd: '2026-04', keyword: 'bayside boutique hotel', valueCount: 50, valueThreshold: null },
          { locationName: 'locations/123', periodStart: '2026-04', periodEnd: '2026-04', keyword: 'boutique hotel bayside', valueCount: 20, valueThreshold: null },
          { locationName: 'locations/123', periodStart: '2026-04', periodEnd: '2026-04', keyword: 'hotel near the pier', valueCount: null, valueThreshold: 15 },
        ],
        total: 3,
        thresholdedPct: 33.333333,
      },
      reviews: {
        negativeMaxStars: 3,
        locations: [{
          locationName: 'locations/123',
          displayName: 'Harborline Bayside',
          reviewsAccess: 'ok',
          reviewsAccessReason: null,
          reviewsCheckedAt: '2026-05-20T00:00:00.000Z',
          rating: 4.5,
          reviewCount: 12,
          ratingOrigin: 'gbp',
          ratingObservedAt: '2026-05-20T00:00:00.000Z',
        }],
        reviews: [
          {
            locationName: 'locations/123',
            origin: 'gbp',
            reviewName: 'reviews/gbp-1',
            starRating: 5,
            negative: false,
            comment: 'Quiet rooms by the marina',
            reviewerName: 'Pat',
            createTime: '2026-05-18T15:00:00Z',
            updateTime: '2026-05-18T15:00:00Z',
            replied: false,
            replyComment: null,
            replyUpdateTime: null,
            reviewUri: null,
            firstSeenAt: '2026-05-18T15:00:00Z',
            lastSeenAt: '2026-05-18T15:00:00Z',
            alertState: 'none',
            alertStateAt: null,
          },
          {
            locationName: 'locations/123',
            origin: 'places',
            reviewName: 'reviews/places-2',
            starRating: 4,
            negative: false,
            comment: null,
            reviewerName: 'Sam',
            createTime: '2026-05-17T15:00:00Z',
            updateTime: '2026-05-17T15:00:00Z',
            replied: null,
            replyComment: null,
            replyUpdateTime: null,
            reviewUri: 'https://maps.google.com/?cid=123&review=2',
            firstSeenAt: '2026-05-17T15:00:00Z',
            lastSeenAt: '2026-05-17T15:00:00Z',
            alertState: 'none',
            alertStateAt: null,
          },
        ],
        total: 2,
      },
      lodging: {
        lodging: [{
          locationName: 'locations/123',
          populatedGroupCount: 0,
          syncedAt: '2026-05-20T00:00:00.000Z',
          attributes: { name: 'locations/123/lodging' },
        }],
        total: 1,
      },
      placeActions: {
        placeActions: [{
          locationName: 'locations/123',
          placeActionLinkName: 'locations/123/placeActionLinks/1',
          placeActionType: 'BOOK',
          uri: 'https://booking.example/harborline',
          isPreferred: false,
          providerType: 'AGGREGATOR',
        }],
        total: 1,
      },
    })
    if (res) return res
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restoreFetch)

  renderGbpSection()

  await waitFor(() => expect(screen.getByText('Website clicks')).toBeTruthy())
  expect(screen.getByRole('heading', { name: 'Local presence' })).toBeTruthy()
  expect(screen.getByText('· Google Business Profile, Apr 22 to May 19')).toBeTruthy()
  expect(screen.getByText('Stopped May 19')).toBeTruthy()

  // 28-day scorecard numbers & weighted rating.
  expect(screen.getByText('1.0K')).toBeTruthy()
  expect(screen.getByText('100')).toBeTruthy()
  expect(screen.getByText('25')).toBeTruthy()
  expect(screen.getAllByText('40').length).toBeGreaterThanOrEqual(1)
  expect(screen.getByText('No change from the 28 days before')).toBeTruthy()
  expect(screen.getByText('4.5')).toBeTruthy()
  expect(screen.getByText('out of 5 on Google')).toBeTruthy()

  // Pending lag tail (May 20) is excluded from the daily chart.
  const chartTable = screen.getByRole('table', { name: 'Times shown per day' })
  expect(within(chartTable).getAllByRole('rowheader').map(cell => cell.textContent)).toEqual(['May 18', 'May 19'])

  // Where people saw it rail.
  const rail = screen.getByRole('complementary', { name: 'Where people saw it' })
  expect(within(rail).getByText('Search on phones')).toBeTruthy()
  expect(within(rail).getByText('50.0%')).toBeTruthy()
  expect(within(rail).getByText('Search on computers')).toBeTruthy()
  expect(within(rail).getAllByText('20.0%').length).toBeGreaterThanOrEqual(1)

  // Searches tab: exact counts and privacy floor ('Under 15').
  expect(screen.getByText('Apr')).toBeTruthy()
  expect(screen.getByText('bayside boutique hotel')).toBeTruthy()
  expect(screen.getByText('Under 15')).toBeTruthy()
  expect(screen.queryByText(/privacy-thresholded/)).toBeNull()
  expect(screen.queryByText('Source evidence')).toBeNull()

  // Reviews tab: expandable rows, admin Answer button on GBP review, Open on Google on Places review.
  fireEvent.click(screen.getByRole('tab', { name: 'Reviews 2' }))
  fireEvent.click(screen.getByRole('button', { name: 'Show review from Pat' }))
  expect(screen.getByRole('button', { name: 'Answer' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Show review from Sam' }))
  expect(screen.getByText('This person left stars and no words')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Open on Google' }).getAttribute('href')).toBe('https://maps.google.com/?cid=123&review=2')

  // Profile tab: owner fields and hotel details state.
  fireEvent.click(screen.getByRole('tab', { name: 'Profile' }))
  expect(screen.getByText('1 missing')).toBeTruthy()
  expect(screen.getByText('Booking link')).toBeTruthy()
  expect(screen.getByText('Hotel details')).toBeTruthy()
  expect(screen.getByText('Missing')).toBeTruthy()

  // Single tracked location -> no place menu; retired /insights and /places are not fetched.
  expect(screen.queryByRole('button', { name: 'All places' })).toBeNull()
  expect(log.requests.some(r => r.endsWith('/insights') || r.endsWith('/gbp/places'))).toBe(false)
})

test('shows a location scope selector when multiple locations are tracked and computes weighted rating', async () => {
  pinClockIn2026()
  const summaryCalls: string[] = []
  const restoreFetch = mockFetch((url) => {
    const urlPath = url.split('?')[0]!
    if (urlPath.endsWith('/projects/test-project/gbp/summary')) {
      summaryCalls.push(url)
    }
    const res = connectedGbpRead(urlPath, [
      makeLocation({}),
      makeLocation({ id: 'loc-2', locationName: 'locations/456', displayName: 'Blue Kettle', placeId: null, mapsUri: null }),
    ], {
      reviews: {
        negativeMaxStars: 3,
        locations: [
          {
            locationName: 'locations/123', displayName: 'Harborline Bayside', reviewsAccess: 'ok',
            reviewsAccessReason: null, reviewsCheckedAt: '2026-12-18T00:00:00Z',
            rating: 4.0, reviewCount: 10, ratingOrigin: 'gbp', ratingObservedAt: '2026-12-18T00:00:00Z',
          },
          {
            locationName: 'locations/456', displayName: 'Blue Kettle', reviewsAccess: 'ok',
            reviewsAccessReason: null, reviewsCheckedAt: '2026-12-18T00:00:00Z',
            rating: 5.0, reviewCount: 30, ratingOrigin: 'places', ratingObservedAt: '2026-12-18T00:00:00Z',
          },
        ],
        reviews: [],
        total: 0,
      },
    })
    if (res) return res
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restoreFetch)

  renderGbpSection()

  // Weighted rating across both places: (4.0*10 + 5.0*30)/40 = 4.75 -> 4.8
  await waitFor(() => expect(screen.getByText('4.8')).toBeTruthy())

  const trigger = screen.getByRole('button', { name: 'All places' })
  fireEvent.click(trigger)
  const menu = screen.getByRole('menu', { name: 'Choose a place' })
  expect(within(menu).getByRole('menuitemradio', { name: 'All places' })).toBeTruthy()
  expect(within(menu).getByRole('menuitemradio', { name: 'Harborline Bayside' })).toBeTruthy()
  const blueKettle = within(menu).getByRole('menuitemradio', { name: 'Blue Kettle' })
  fireEvent.click(blueKettle)

  await waitFor(() => expect(summaryCalls.some(u => u.includes('locationName=locations%2F456'))).toBe(true))
  expect(screen.getByText('5.0')).toBeTruthy()
})

test('falls back to the aggregate scope when the scoped location is untracked', async () => {
  pinClockIn2026()
  let bTracked = true
  const summaryScopes: string[] = []
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const restoreFetch = mockFetch((url, init) => {
    const urlPath = url.split('?')[0]!
    if (urlPath.endsWith('/projects/test-project/gbp/summary')) {
      summaryScopes.push(/[?&]locationName=/.test(url) ? 'scoped' : 'aggregate')
    }
    const res = connectedGbpRead(urlPath, [
      makeLocation({}),
      makeLocation({ id: 'loc-2', locationName: 'locations/456', displayName: 'Blue Kettle', placeId: null, mapsUri: null, selected: bTracked }),
    ])
    if (res) return res
    throw new Error(`Unexpected fetch: ${url} ${init?.method ?? ''}`)
  })
  onTestFinished(restoreFetch)

  renderGbpSection({ queryClient })

  // Scope to the second location via the place menu -> reads re-fetch with ?locationName=.
  fireEvent.click(await screen.findByRole('button', { name: 'All places' }))
  fireEvent.click(within(screen.getByRole('menu', { name: 'Choose a place' })).getByRole('menuitemradio', { name: 'Blue Kettle' }))
  await waitFor(() => expect(summaryScopes).toContain('scoped'))

  // Simulate untracking the location in Project settings; locations refetch triggers fallback.
  bTracked = false
  await queryClient.invalidateQueries()

  await waitFor(() => expect(screen.queryByRole('button', { name: 'All places' })).toBeNull())
  await waitFor(() => expect(summaryScopes.at(-1)).toBe('aggregate'))
})

test('the public demo offers no connect control and makes no admin reads', async () => {
  window.__CANONRY_CONFIG__ = { demo: { enabled: true, readOnly: true, sampleData: true } }
  const log = recordRequests()
  const restoreFetch = mockFetch((url, init) => {
    log.record(url, init)
    const urlPath = url.split('?')[0]!
    // Only a GSC connection — no GBP.
    if (urlPath.endsWith('/projects/test-project/google/connections')) return jsonResponse([{ ...gbpConnection, connectionType: 'gsc' }])
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restoreFetch)

  renderGbpSection()

  await screen.findByRole('heading', { name: 'Google Business Profile is not connected' })
  expect(screen.queryByRole('link', { name: 'Connect Business Profile' })).toBeNull()
  expect(screen.queryByText('Connect using the CLI')).toBeNull()
  expect(log.requests).toEqual(['GET /api/v1/projects/test-project/google/connections'])
})

test('a signed-in viewer sees read-only empty states and no admin-only reads or reply actions', async () => {
  pinClockIn2026()
  const log = recordRequests()
  let scenario: 'disconnected' | 'no-places' | 'with-review' = 'disconnected'
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const restoreFetch = mockFetch((url, init) => {
    log.record(url, init)
    const urlPath = url.split('?')[0]!
    if (scenario === 'disconnected') {
      if (urlPath.endsWith('/projects/test-project/google/connections')) return jsonResponse([])
      throw new Error(`Unexpected fetch: ${url} ${init?.method ?? ''}`)
    }
    const locations = scenario === 'no-places' ? [] : [makeLocation({})]
    const res = connectedGbpRead(urlPath, locations, {
      reviews: scenario === 'with-review'
        ? {
            negativeMaxStars: 3,
            locations: [{
              locationName: 'locations/123', displayName: 'Harborline Bayside', reviewsAccess: 'ok',
              reviewsAccessReason: null, reviewsCheckedAt: '2026-12-18T00:00:00Z',
              rating: 5, reviewCount: 1, ratingOrigin: 'gbp', ratingObservedAt: '2026-12-18T00:00:00Z',
            }],
            reviews: [{
              locationName: 'locations/123', origin: 'gbp', reviewName: 'reviews/gbp-1',
              starRating: 5, negative: false, comment: 'Great stay', reviewerName: 'Pat',
              createTime: '2026-12-17T15:00:00Z', updateTime: '2026-12-17T15:00:00Z',
              replied: false, replyComment: null, replyUpdateTime: null, reviewUri: null,
              firstSeenAt: '2026-12-17T15:00:00Z', lastSeenAt: '2026-12-17T15:00:00Z',
              alertState: 'none', alertStateAt: null,
            }],
            total: 1,
          }
        : undefined,
    })
    if (res) return res
    throw new Error(`Unexpected fetch: ${url} ${init?.method ?? ''}`)
  })
  onTestFinished(restoreFetch)

  renderGbpSection({ account: signedInViewer, queryClient })

  // 1) Disconnected viewer sees empty state with no Connect link and no /settings read.
  await screen.findByRole('heading', { name: 'Google Business Profile is not connected' })
  expect(screen.queryByRole('link', { name: 'Connect Business Profile' })).toBeNull()
  expect(log.requests).toEqual(['GET /api/v1/projects/test-project/google/connections'])

  // 2) Connected viewer with 0 tracked places sees 'No place is followed yet' with no Choose places link and no /gbp/accounts read.
  scenario = 'no-places'
  await queryClient.invalidateQueries()
  await screen.findByRole('heading', { name: 'No place is followed yet' })
  expect(screen.queryByRole('link', { name: 'Choose places' })).toBeNull()
  expect(log.requests.some(r => r.endsWith('/gbp/accounts'))).toBe(false)

  // 3) Connected viewer with a GBP review can read it but gets no Answer button.
  scenario = 'with-review'
  await queryClient.invalidateQueries()
  const reviewsTab = await screen.findByRole('tab', { name: 'Reviews 1' })
  fireEvent.click(reviewsTab)
  fireEvent.click(screen.getByRole('button', { name: 'Show review from Pat' }))
  expect(screen.getByText('Great stay', { selector: 'p span' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Answer' })).toBeNull()
})
