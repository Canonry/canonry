import React from 'react'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'

vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return { ResponsiveContainer: passthrough, ComposedChart: passthrough, Line: () => null, ReferenceArea: () => null, XAxis: () => null, YAxis: () => null, Tooltip: () => null, CartesianGrid: () => null }
})

import type { TrendsResponse } from '@canonry/canonry-contracts'
import { BacklinksSection } from '../src/components/project/BacklinksSection.js'
import { pinClockIn2026 } from './date-display.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

function oneReleaseTrend(): TrendsResponse {
  const figure = (key: string, label: string, unit: 'count' | 'fraction' | 'score', value: number) => ({
    key, label, unit, better: unit === 'count' || unit === 'score' ? 'higher' as const : 'neither' as const, value, asOf: '2026-09-01', change: null,
    series: [{ date: '2026-09-01', observedAt: null, label: 'Jul-Sep 2026', value }], recordedFrom: '2026-09-01',
  })
  return {
    project: 'test-project', surface: 'backlinks', window: 'all', startDate: '2026-09-01', endDate: '2026-09-01',
    groups: [{ key: 'backlinks', label: 'Backlinks', figures: [
      figure('referring-domains', 'Referring domains', 'count', 12),
      figure('hosts', 'Total linking hosts', 'count', 25),
      figure('top-10-concentration', 'Top-10 concentration', 'fraction', 0.5),
      figure('domain-authority', 'Domain authority', 'score', 54),
    ] }],
  }
}

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
})

test('public demo retains stored backlinks without administrator controls', async () => {
  pinClockIn2026()
  window.__CANONRY_CONFIG__ = { demo: { enabled: true, readOnly: true, sampleData: true } }
  const restoreFetch = mockFetch((url) => {
    const path = pathOf(url).split('?')[0]
    if (path === '/api/v1/backlinks/syncs/latest') return jsonResponse(null)
    if (path === '/api/v1/backlinks/status') return jsonResponse({ duckdbInstalled: true })
    if (path === '/api/v1/projects/test-project/runs') return jsonResponse([])
    // One release so far: the figures stand alone, with no trend to chart yet.
    if (path === '/api/v1/projects/test-project/trends') return jsonResponse(oneReleaseTrend())
    if (path === '/api/v1/projects/test-project/backlinks/summary') return jsonResponse({
      projectId: 'p1', release: 'cc-main-2026-jul-aug-sep', targetDomain: 'example.com',
      totalLinkingDomains: 12, totalHosts: 25, top10HostsShare: '0.5', domainAuthority: 54,
      queriedAt: '2026-09-01T00:00:00.000Z', source: 'commoncrawl',
    })
    if (path === '/api/v1/projects/test-project/backlinks/domains') return jsonResponse({
      source: 'commoncrawl', summary: null, total: 1, rows: [{ linkingDomain: 'linker.com', numHosts: 3, source: 'commoncrawl' }],
    })
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restoreFetch)

  render(<BacklinksSection projectName="test-project" projectDomain="example.com" />)

  // The page names its site before the release is read, never the project's short name.
  expect(screen.getByText('example.com')).not.toBeNull()
  await waitFor(() => expect(screen.getByText('linker.com')).not.toBeNull())
  expect(screen.getByText('example.com · Common Crawl, Jul to Sep')).not.toBeNull()

  // Domain authority cobalt ring + Sites linking to you headline figures.
  const daLabel = screen.getByText('Domain authority')
  const daCard = daLabel.closest('.tab')!
  expect(within(daCard).getByText('54')).not.toBeNull()
  expect(within(daCard).getByText('out of 100, first reading')).not.toBeNull()
  const arc = daCard.querySelector('circle.arc')
  expect(arc?.getAttribute('stroke')).toBe('var(--you)')
  expect(arc?.getAttribute('stroke-dasharray')).toBe('54 100')

  const sitesLabel = screen.getByText('Sites linking to you')
  const sitesCard = sitesLabel.closest('.tab')!
  expect(within(sitesCard).getByText('12')).not.toBeNull()
  expect(within(sitesCard).getByText('First reading')).not.toBeNull()

  // Single release shows empty-trend message; retired metrics and admin controls stay absent.
  expect(screen.getByText('The trend starts with the next release')).not.toBeNull()
  expect(screen.getByRole('link', { name: 'Visit linker.com' }).getAttribute('href')).toBe('https://linker.com')
  expect(screen.queryByText('Top-10 concentration')).toBeNull()
  expect(screen.queryByText('Total linking hosts')).toBeNull()
  expect(screen.queryByText('Referring domains')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Read the newest release' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Open admin' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Re-run extract' })).toBeNull()
})
