import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import type { GaMeasurementAnalysisDto } from '@canonry/canonry-contracts'

import { ConversionsSection, countedEventsNote } from '../src/components/project/ConversionsSection.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  const nothing = () => null
  return {
    ResponsiveContainer: passthrough, ComposedChart: passthrough, BarChart: passthrough,
    Area: nothing, Bar: nothing, CartesianGrid: nothing, Cell: nothing, Legend: nothing, Line: nothing,
    ReferenceArea: nothing, ReferenceLine: nothing, Tooltip: nothing, XAxis: nothing, YAxis: nothing,
  }
})

afterEach(cleanup)

const PREVIOUS = { label: 'previous' as const, startDate: '2026-10-25', endDate: '2026-11-23' }
const LATEST = { label: 'latest' as const, startDate: '2026-11-24', endDate: '2026-12-23' }
const events = (previous: number, latest: number) => [{ ...PREVIOUS, eventCount: previous }, { ...LATEST, eventCount: latest }]
const visits = (previous: number, latest: number) => [{ ...PREVIOUS, sessions: previous }, { ...LATEST, sessions: latest }]
const NO_AI = { periods: [], engines: [], unattributed: { sources: [], periods: [] } }

function leads(overrides: Partial<GaMeasurementAnalysisDto['leads']> = {}): GaMeasurementAnalysisDto['leads'] {
  return {
    status: 'ready', error: null, syncedAt: '2026-12-24T04:00:00.000Z', attributionScope: 'landing-page', hostAndPathFiltersApplied: true,
    periods: events(66, 79),
    channels: [{ channelGroup: 'Organic Search', periods: events(50, 61) }, { channelGroup: 'Paid Other', periods: events(16, 18) }],
    aiEngines: { leadRateAvailable: true, leadRateUnavailableReason: null, organic: NO_AI, paid: NO_AI },
    countedEvents: { configured: ['generate_lead'], keyEventsEnabled: true, keyEvents: ['add_to_cart', 'generate_lead'], keyEventsError: null, ignoredKeyEvents: ['add_to_cart'] },
    events: [{ eventName: 'generate_lead', origin: 'both', measured: true, periods: events(66, 79) }],
    ...overrides,
  }
}

function overviewValues(keyEvents: number, sessions: number) {
  return {
    activeUsers: 0, newUsers: 0, totalUsers: 0, sessions, organicSessions: 0, views: 0, eventCount: 0, keyEvents,
    engagementRate: null, bounceRate: null, averageEngagementTimeSeconds: null,
  }
}

function renderConversions(analysisLeads = leads()) {
  onTestFinished(mockFetch((url) => {
    const path = new URL(url).pathname
    if (path.endsWith('/ga/status')) return jsonResponse({ connected: true, propertyId: '1', lastSyncedAt: '2026-12-24T04:00:00.000Z' })
    if (path.endsWith('/ga/overview')) {
      return jsonResponse({
        window: '30d',
        current: { startDate: LATEST.startDate, endDate: LATEST.endDate },
        previous: { startDate: PREVIOUS.startDate, endDate: PREVIOUS.endDate },
        totals: overviewValues(189, 5560),
        previousTotals: overviewValues(172, 5296),
        changePct: overviewValues(9.9, 5),
        days: [],
        syncedAt: '2026-12-24T04:00:00.000Z',
      })
    }
    if (path.endsWith('/ga/measurement-analysis')) {
      return jsonResponse({
        acquisition: {
          status: 'ready', error: null, syncedAt: '2026-12-24T04:00:00.000Z', pages: [], periods: visits(4000, 4300),
          channels: [{ channelGroup: 'Organic Search', periods: visits(3000, 3050) }, { channelGroup: 'Paid Other', periods: visits(1000, 1250) }],
        },
        leads: analysisLeads,
      })
    }
    if (path.endsWith('/google-ads/status')) return jsonResponse({ connected: false })
    if (path.endsWith('/projects/demo')) return jsonResponse({ id: 'p1', name: 'demo', displayName: 'Demo', canonicalDomain: 'demo.example' })
    throw new Error(`Unexpected fetch: ${url}`)
  }))
  const root = createRootRoute({ component: () => <ConversionsSection projectName="demo" projectDomain="demo.example" /> })
  const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: ['/'] }) })
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

test('names Google’s key events and the conversions Canonry counts differently, and says which events count', async () => {
  renderConversions()

  const table = await screen.findByRole('table', { name: 'Channels' })
  expect(screen.getByRole('tab', { name: /^Key events189/ })).toBeTruthy()
  // Everything counted from the project's own events is a conversion, never a second “Key events”.
  expect(within(table).getByRole('columnheader', { name: 'Conversions' })).toBeTruthy()
  expect(within(table).queryByRole('columnheader', { name: 'Key events' })).toBeNull()
  // The two rates count the same two things, so they have two names as well.
  expect(screen.getByText('Key events per 100 visits').parentElement!.textContent).toContain('3.4')
  expect(screen.getAllByText('Per 100 visits')).toHaveLength(1)
  expect(within(table).getByRole('columnheader', { name: 'Per 100 visits' })).toBeTruthy()
  expect(screen.getByText('Conversions from search')).toBeTruthy()
  expect(screen.getByText('Conversions from AI')).toBeTruthy()
  expect(screen.getByText('No conversions from AI assistants')).toBeTruthy()

  // The events behind the conversions are named beside the table, with why the two totals differ.
  const note = screen.getByRole('button', { name: 'Counts generate_lead' })
  fireEvent.click(note)
  expect((await screen.findByRole('tooltip')).textContent).toBe('Key events, at the top, also include steps on the way to a conversion: add_to_cart.')
})

test('counts the events it does not name, and leaves out one no sync has read', () => {
  const event = (eventName: string, measured = true) => ({ eventName, origin: 'key-event' as const, measured, periods: measured ? events(1, 1) : [] })
  const note = (names: string[], extra: Partial<GaMeasurementAnalysisDto['leads']> = {}) =>
    countedEventsNote(leads({ events: names.map(name => event(name)), ...extra }))

  expect(note(['purchase', 'sign_up'])?.text).toBe('Counts purchase and sign_up')
  // One more name takes no more room than “1 more”.
  expect(note(['a', 'b', 'c', 'd'])?.text).toBe('Counts a, b, c and d')
  expect(note(['a', 'b', 'c', 'd', 'e'])?.text).toBe('Counts a, b, c and 2 more')
  expect(note([])).toBeNull()
  expect(countedEventsNote(leads({ events: [event('purchase'), event('sign_up', false)] }))?.text).toBe('Counts purchase')
  // Without a step to name, the two are still explained.
  expect(note(['purchase'], { countedEvents: { ...leads().countedEvents, ignoredKeyEvents: [] } })?.detail)
    .toBe('Key events, at the top, are all the events Google Analytics marks as key. Conversions are the ones Canonry counts for this project.')
})
