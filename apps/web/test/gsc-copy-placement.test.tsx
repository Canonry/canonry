import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import type { GscCoverageSummaryDto } from '@canonry/canonry-contracts'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

// Recharts is irrelevant here and expensive to render; this suite is about
// WHERE explanatory copy lives, not about the chart.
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

// The not-yet-connected state links to Settings, and a real `Link` needs a
// router context this suite has no reason to build.
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ to, children }: { to: string; children?: React.ReactNode }) => <a href={to}>{children}</a>,
}))

import { AccountProvider } from '../src/contexts/account-context.js'
import { GscSection, GSC_MANAGED_EMPTY_COPY } from '../src/components/project/GscSection.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(() => {
  cleanup()
})

/** One page Google left out, so the report offers to request its indexing. */
const COVERAGE: GscCoverageSummaryDto = {
  summary: { total: 1, indexed: 0, notIndexed: 1, deindexed: 0, percentage: 0, indexedShare: 0, notIndexedShare: 1 },
  lastInspectedAt: '2026-07-04T00:00:00.000Z', lastSyncedAt: '2026-07-04T00:00:00.000Z',
  indexed: [], deindexed: [], reasonGroups: [], indexingUrls: ['https://example.com/a'],
  notIndexed: [{ id: 'a', url: 'https://example.com/a', indexingState: 'BLOCKED_BY_META_TAG', coverageState: null, richResults: [], referringUrls: [], inspectedAt: '2026-07-04T00:00:00.000Z' }],
}

/**
 * The copy under test lives in THREE different render states, and a test that
 * only ever arranges one of them is unfalsifiable for the other two:
 *
 *   - the data sections render when a connection exists
 *   - the property picker is inside a CLOSED "Property" row under Setup, so
 *     it is absent until something clicks it open
 *   - the connect-state line renders only with NO connection, and its other
 *     half only with NO configured OAuth app
 *
 * Asserting "this paragraph is gone" against a state that never rendered it
 * passes identically before and after the change.
 */
function renderSection({ connected, googleConfigured = true, viewer = false }: { connected: boolean; googleConfigured?: boolean; viewer?: boolean }) {
  const settingsRead = vi.fn()
  const syncs: unknown[] = []
  const signedIn = {
    id: 'gsc-1', domain: 'example.com', connectionType: 'gsc', propertyId: null, scopes: [],
    createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-04T00:00:00.000Z',
  }
  let connections: object[] = connected ? [{ ...signedIn, propertyId: 'sc-domain:example.com', sitemapUrl: 'https://example.com/sitemap.xml' }] : []
  const restoreFetch = mockFetch((url, init) => {
    const path = pathOf(url)
    if (path.endsWith('/google/gsc/sync')) {
      syncs.push(JSON.parse(String(init?.body)))
      return jsonResponse({ error: { code: 'VALIDATION_ERROR', message: 'Not in this test.' } }, 400)
    }
    if (path.split('?')[0]?.endsWith('/runs')) return jsonResponse([])
    if (path === '/api/v1/settings') {
      settingsRead()
      return jsonResponse({
        providers: [], providerCatalog: [],
        google: { configured: googleConfigured }, bing: { configured: false },
      })
    }
    if (path.endsWith('/google/connections/gsc/sign-ins')) return jsonResponse({ signIns: [{ project: 'another-site', websites: ['another.example'] }] })
    if (path.endsWith('/google/connections/gsc/reuse')) {
      connections = [signedIn]
      return jsonResponse(signedIn)
    }
    if (path.endsWith('/google/connections')) return jsonResponse(connections)
    if (path.includes('/google/properties')) {
      return jsonResponse({ sites: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }] })
    }
    if (path.includes('/google/gsc/performance/daily')) {
      return jsonResponse({
        totals: { clicks: 0, impressions: 0, ctr: 0, position: null, positionDays: 0, days: 0 },
        daily: [],
        trends: { clicks: null, impressions: null, ctr: null, position: null },
      })
    }
    if (path.includes('/google/gsc/performance')) {
      return jsonResponse({ rows: [], totalMatching: 0, truncated: false, latestAvailableDate: null })
    }
    if (path.includes('/google/gsc/query-totals')) return jsonResponse({ rows: [], totalMatching: 0, truncated: false, window: { startDate: null, endDate: null } })
    if (path.includes('/google/gsc/top-pages')) return jsonResponse({ rows: [], totals: null, totalsSource: 'property-daily', rankedFrom: null, rankedThrough: null })
    if (path.split('?')[0]?.endsWith('/trends')) return jsonResponse({ project: 'test-project', surface: 'index-coverage', window: '30d', startDate: null, endDate: null, groups: [] })
    if (path.endsWith('/test-project/sitemaps')) return jsonResponse({ site: { scannedAt: null, runId: null, sitemaps: [] }, google: null, bing: null })
    if (path.includes('/google/gsc/inspections')) return jsonResponse([])
    if (path.includes('/google/gsc/deindexed')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage/history')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage')) return jsonResponse(COVERAGE)
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const result = render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={viewer ? { name: 'analyst', role: 'viewer' } : null}>
        <GscSection projectName="test-project" refreshNonce={0} />
      </AccountProvider>
    </QueryClientProvider>,
  )
  return { ...result, settingsRead, syncs }
}

/**
 * Copy that EXPLAINS, so the rule sends it to a tooltip.
 *
 * `phrase` is anchored on wording common to the OLD paragraph and the NEW
 * tooltip, which is what makes the negative assertion mean anything: the
 * sitemap sentence was reworded on the way into the tooltip ("Google is asked
 * to refetch" -> "Submitting asks Google to refetch"), so a negative written
 * against the new phrasing was already null on `main` and could not have
 * detected the paragraph coming back.
 */
const MOVED = [
  { heading: 'Index coverage', phrase: /Indexing API is intended for eligible JobPosting/ },
  { heading: 'Sitemaps', phrase: /Submitting asks Google to read a sitemap/ },
] as const

test('connected Search Console places help beside the controls it explains', async () => {
  renderSection({ connected: true })
  await screen.findByRole('heading', { name: 'Search performance' })

  for (const { heading, phrase } of MOVED) {
    fireEvent.click(screen.getByRole('tab', { name: heading }))
    expect(await screen.findByRole('button', { name: phrase })).not.toBeNull()
    expect(screen.queryByText(phrase), `${phrase} must not be body copy`).toBeNull()
  }
  for (const heading of ['Search performance', ...MOVED.map((m) => m.heading)]) {
    fireEvent.click(screen.getByRole('tab', { name: heading === 'Search performance' ? 'Performance' : heading }))
    const el = screen.getByRole('heading', { name: heading })
    // Exact match: a nested trigger folds its aria-label into the name, so the
    // heading would read as the heading PLUS a paragraph of help text.
    expect(el.textContent?.trim(), `${heading} accessible name`).toBe(heading)
    expect(el.querySelector('button'), `${heading} must not contain the trigger`).toBeNull()
  }
})

test('a setup row says what its choice does once it is open, as every settings row does', async () => {
  renderSection({ connected: true })
  // Prove the row starts closed, so the click below is what puts the sentence
  // on the page and the assertions are not passing on absence.
  const row = await screen.findByRole('button', { name: /^Property/, expanded: false })
  expect(screen.queryByText('Syncs and URL inspections of this project use it.')).toBeNull()
  fireEvent.click(row)
  expect(screen.getByText('Syncs and URL inspections of this project use it.')).not.toBeNull()
  expect(await screen.findByRole('combobox', { name: 'Search Console property' })).not.toBeNull()
})

test('an import reads all new days, unless a number of days or all 16 months are chosen', async () => {
  const { syncs } = renderSection({ connected: true })
  const row = await screen.findByRole('button', { name: /^Import/ })
  fireEvent.click(row)
  const queue = async () => {
    const before = syncs.length
    fireEvent.click(screen.getByRole('button', { name: 'Queue sync' }))
    await waitFor(() => expect(syncs).toHaveLength(before + 1))
    await screen.findByRole('button', { name: 'Queue sync' })
    return [row.textContent, syncs.at(-1)]
  }
  expect(await queue()).toEqual(['ImportAll new days', {}])
  const days = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Days' })
  fireEvent.change(days, { target: { value: '7' } })
  expect(await queue()).toEqual(['Import7 days', { days: 7 }])
  fireEvent.change(days, { target: { value: '0' } })
  expect(await queue()).toEqual(['ImportAll new days', {}])
  // Everything is read then, so the number no longer counts.
  fireEvent.click(screen.getByRole('checkbox', { name: 'Read all 16 months again' }))
  expect([days.disabled, days.value]).toEqual([true, ''])
  expect(await queue()).toEqual(['ImportAll 16 monthsReplaces imported rows', { full: true }])
})

test('a page without a connection says so, and gives the one next step', async () => {
  // Onboarding states are exempt from the tooltip rule: the reader needs these
  // lines where they are looking. Without one-click and without the install's own
  // Google app there is nothing to sign in to yet, so the step is a different one.
  renderSection({ connected: false, googleConfigured: false })
  expect(await screen.findByRole('heading', { name: 'Google Search Console is not connected' })).not.toBeNull()
  expect(await screen.findByRole('button', { name: 'Add your app' })).not.toBeNull()
  expect(screen.queryByRole('button', { name: /^Sign in/ })).toBeNull()
  cleanup()

  renderSection({ connected: false })
  expect(await screen.findByRole('button', { name: 'Sign in with Google for Search Console' })).not.toBeNull()
  expect(screen.getByText(/^It brings the queries people search before they reach your site/)).not.toBeNull()
  expect(screen.queryByText(/OAuth|scope|authoriz/i)).toBeNull()

  // Signed in, the page names the step that is left and offers a way back.
  fireEvent.click(await screen.findByRole('button', { name: 'Use the same Google account for Search Console' }))
  expect(await screen.findByRole('heading', { name: 'Choose your Google Search Console property' })).not.toBeNull()
  expect(screen.queryByRole('heading', { name: 'Google Search Console is not connected' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Disconnect' })).not.toBeNull()
})


test('restricted readers see managed setup without requesting administrator settings', async () => {
  const { container, settingsRead } = renderSection({ connected: false, viewer: true })
  await screen.findByText(GSC_MANAGED_EMPTY_COPY)
  expect(settingsRead).not.toHaveBeenCalled()
  expect(container.querySelector('a[href="/settings"]')).toBeNull()
})
