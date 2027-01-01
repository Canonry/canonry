import React from 'react'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { BacklinkSummaryDto, TrendsResponse } from '@canonry/canonry-contracts'

// jsdom has no layout, so Recharts is stubbed; the axis tick formatter is kept
// so a test can read the labels the chart would print.
const ticks: { format?: (value: string) => string } = {}
vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return {
    ResponsiveContainer: passthrough,
    ComposedChart: passthrough,
    Line: () => null,
    CartesianGrid: () => null,
    XAxis: ({ tickFormatter }: { tickFormatter?: (value: string) => string }) => {
      ticks.format = tickFormatter
      return null
    },
    YAxis: () => null,
    Tooltip: () => null,
  }
})

import { BacklinksSection } from '../src/components/project/BacklinksSection.js'
import { pinClockIn2026 } from './date-display.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(cleanup)

/** Two releases as the trends read returns them: dated by the window's last month, named by the window. */
function releaseTrend(links: [number, number] = [19, 17]): TrendsResponse {
  const reading = (date: string, label: string, value: number) => ({ date, observedAt: null, label, value })
  const figure = (key: string, label: string, unit: 'count' | 'fraction' | 'score', from: number, to: number) => ({
    key, label, unit, better: unit === 'count' || unit === 'score' ? 'higher' as const : 'neither' as const, value: to, asOf: '2026-10-01',
    change: { difference: to - from, ratio: (to - from) / from, tone: unit === 'count' && to < from ? 'worse' as const : 'neutral' as const,
      basis: { type: 'first-in-window' as const, date: '2026-07-01', observedAt: null, label: 'May-Jul 2026' } },
    series: [reading('2026-07-01', 'May-Jul 2026', from), reading('2026-10-01', 'Aug-Oct 2026', to)],
    recordedFrom: '2026-07-01',
  })
  return {
    project: 'test-project', surface: 'backlinks', window: 'all', startDate: '2026-07-01', endDate: '2026-10-01',
    groups: [{ key: 'backlinks', label: 'Backlinks', figures: [
      figure('referring-domains', 'Referring domains', 'count', ...links),
      figure('hosts', 'Total linking hosts', 'count', 185, 93),
      figure('top-10-concentration', 'Top-10 concentration', 'fraction', 0.92973, 0.903226),
      figure('domain-authority', 'Domain authority', 'score', 42, 54),
    ] }],
  }
}

const busy = () => jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Database is busy' } }, 500)

/** A project with two releases read. `domains` answers each read of the linking sites. */
function renderBacklinks(domains: (query: URLSearchParams) => Response | Promise<Response>, trends: () => Response = () => jsonResponse(releaseTrend()), newest: Partial<BacklinkSummaryDto> = {}) {
  pinClockIn2026()
  const restore = mockFetch((url) => {
    const [path, query] = pathOf(url).split('?')
    if (path === '/api/v1/backlinks/syncs/latest') return jsonResponse(null)
    if (path === '/api/v1/backlinks/status') return jsonResponse({ duckdbInstalled: true })
    if (path === '/api/v1/projects/test-project/runs') return jsonResponse([])
    if (path === '/api/v1/projects/test-project/trends') return trends()
    if (path === '/api/v1/projects/test-project/backlinks/summary') return jsonResponse({
      projectId: 'p1', release: 'cc-main-2026-aug-sep-oct', targetDomain: 'example.com',
      totalLinkingDomains: 17, totalHosts: 93, top10HostsShare: '0.903226', domainAuthority: 54,
      queriedAt: '2026-10-26T06:06:36.303Z', source: 'commoncrawl', ...newest,
    })
    if (path === '/api/v1/projects/test-project/backlinks/domains') return domains(new URLSearchParams(query))
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restore)

  render(<BacklinksSection projectName="test-project" projectDomain="example.com" />)
}

const linkingSites = (...rows: string[]) => jsonResponse({
  source: 'commoncrawl', summary: null, total: rows.length, rows: rows.map(linkingDomain => ({ linkingDomain, numHosts: 3, source: 'commoncrawl' })),
})

test('the backlinks card names each release by its crawl window', async () => {
  renderBacklinks(() => linkingSites('linker.com'))

  // Domain authority is selected by default when 2+ readings exist.
  const daTab = await screen.findByRole('tab', { name: 'Domain authority 54 out of 100' })
  expect(daTab.getAttribute('aria-selected')).toBe('true')
  expect(screen.getByText('out of 100, was 42 in Jul')).toBeTruthy()
  expect([ticks.format?.('2026-07-01'), ticks.format?.('2026-10-01')]).toEqual(['May-Jul 2026', 'Aug-Oct 2026'])
  const daTable = screen.getByRole('table', { name: 'Domain authority per release' })
  expect(within(daTable).getAllByRole('rowheader').map(cell => cell.textContent)).toEqual(['May-Jul 2026', 'Aug-Oct 2026'])
  expect(within(daTable).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['42', '54'])

  // Switching to Sites linking to you plots referring domains by the same crawl windows.
  const sitesTab = screen.getByRole('tab', { name: 'Sites linking to you 17' })
  fireEvent.click(sitesTab)
  expect(sitesTab.getAttribute('aria-selected')).toBe('true')
  expect(screen.getByText('Was 19 in Jul')).toBeTruthy()
  expect([ticks.format?.('2026-07-01'), ticks.format?.('2026-10-01')]).toEqual(['May-Jul 2026', 'Aug-Oct 2026'])
  const sitesTable = screen.getByRole('table', { name: 'Sites linking to you per release' })
  expect(within(sitesTable).getAllByRole('rowheader').map(cell => cell.textContent)).toEqual(['May-Jul 2026', 'Aug-Oct 2026'])
  expect(within(sitesTable).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['19', '17'])

  // The ring's hover names the release too. A 0 is a site near the bottom as well as one the release leaves out.
  expect(screen.getByTitle('Domain authority 54 of 100 in Common Crawl (Aug to Oct)')).toBeTruthy()
  cleanup()
  renderBacklinks(() => linkingSites(), undefined, { domainAuthority: 0 })
  expect(await screen.findByTitle('Domain authority 0 of 100 in Common Crawl (Aug to Oct)')).toBeTruthy()
})

test('a release lists whole domains, so a subdomain has its domain\'s score and a site on a shared platform has nothing measured', async () => {
  const none = () => jsonResponse(releaseTrend([0, 0]))
  renderBacklinks(() => linkingSites(), none, { targetDomain: 'stays.example.com', totalLinkingDomains: 0 })
  expect(await screen.findByRole('tab', { name: 'Domain authority of example.com 54 out of 100' })).toBeTruthy()
  // Nobody counted the links to the subdomain, so there is no 0, no line of zeros and no empty list.
  expect(screen.queryByRole('tab', { name: /^Sites linking to you/ })).toBeNull()
  expect(screen.getByText('Only whole domains are counted')).toBeTruthy()
  expect(screen.queryByRole('region', { name: 'Sites linking to you' })).toBeNull()

  cleanup()
  const unranked = releaseTrend([0, 0])
  unranked.groups[0]!.figures = unranked.groups[0]!.figures.filter(figure => figure.key !== 'domain-authority')
  renderBacklinks(() => linkingSites(), () => jsonResponse(unranked), { targetDomain: 'stays.wordpress.com', totalLinkingDomains: 0, domainAuthority: null })
  expect(await screen.findByText('Only whole domains are ranked')).toBeTruthy()
  expect(screen.getAllByText('Not measured')).toHaveLength(2)
  expect(screen.getByText('Common Crawl lists whole domains, so it has nothing for stays.wordpress.com')).toBeTruthy()
  expect(screen.queryByText(/next release/)).toBeNull()
})

test('a list or history of linking sites that did not load is an error with a retry, never a release with no links', async () => {
  let answer = busy
  let history = busy
  renderBacklinks(() => answer(), () => history())

  // Without the history nobody can say this is the first reading.
  const historyAlert = await screen.findByText('Release history could not be loaded')
  expect(screen.getByText('out of 100')).toBeTruthy()
  expect(screen.queryByText(/first reading/i)).toBeNull()
  history = () => jsonResponse(releaseTrend())
  fireEvent.click(within(historyAlert.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Try again' }))

  expect(await screen.findByRole('tab', { name: 'Sites linking to you 17' })).toBeTruthy()
  const alert = await screen.findByText('Could not load the linking sites: Database is busy')
  // A count that did not load is not a count of none, so its tab stays, without a number.
  await waitFor(() => expect(within(screen.getByRole('tablist', { name: 'Sites filter' })).getAllByRole('tab').map(tab => tab.textContent)).toEqual(['All 17', 'New', 'Gone']))
  expect(screen.queryByText('No sites link here in this release')).toBeNull()
  answer = () => linkingSites()
  fireEvent.click(within(alert.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('No sites link here in this release')).toBeTruthy()
  expect(screen.queryByText(/Could not load/)).toBeNull()

  // More rows asked for one list never land in the next one.
  cleanup()
  let release!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  const page = (total: number, sites: string[]) => jsonResponse({
    source: 'commoncrawl', summary: null, total, rows: sites.map(linkingDomain => ({ linkingDomain, numHosts: 3, source: 'commoncrawl' })),
  })
  renderBacklinks(async (query) => {
    if (query.get('change') === 'new') return page(1, ['new.example'])
    if (query.get('change') === 'gone') return page(0, [])
    if (query.get('offset') === '0') return page(12, Array.from({ length: 10 }, (_, index) => `site-${index}.example`))
    await slow
    return page(12, ['late-1.example', 'late-2.example'])
  })
  fireEvent.click(await screen.findByRole('button', { name: /^Show all 12/ }))
  fireEvent.click(await screen.findByRole('tab', { name: /^New/ }))
  expect(await screen.findByText('new.example')).toBeTruthy()
  await act(async () => { release(); await slow })
  await waitFor(() => expect(screen.queryByText('site-0.example')).toBeNull())
  expect(screen.queryByText('late-1.example')).toBeNull()
})
