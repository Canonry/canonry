import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { WEB_BOT_AUTH_MANIFEST_PREFIX, type TrafficEventGroup } from '@canonry/canonry-contracts'

import { missingPages, ServerTrafficMissingPages } from '../src/components/project/ServerTrafficMissingPages.js'
import { ServerTrafficRequests } from '../src/components/project/ServerTrafficRequests.js'
import * as csv from '../src/lib/csv.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'
import { pinClockIn2026 } from './date-display.js'

beforeEach(() => window.localStorage.clear())
afterEach(cleanup)

const group = (path: string, hits: number, rest: Partial<TrafficEventGroup> = {}): TrafficEventGroup => ({
  kind: 'crawler', path, hits, rows: 1, status: 404, agent: 'openai-gptbot', verification: 'verified',
  firstHour: '2026-10-01T00:00:00.000Z', lastHour: '2026-10-02T00:00:00.000Z', ...rest,
})
const cellsOf = (table: HTMLElement) => within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').map(cell => cell.textContent))
const headersOf = (table: HTMLElement) => within(table).getAllByRole('columnheader').map(header => header.textContent)

test('one address is one row: who asked, whether each is proven, both codes and the last time', () => {
  expect(missingPages([
    group('/contact-us', 7),
    group('/contact-us', 4, { agent: 'anthropic-claudebot', verification: 'claimed_unverified', status: 410, lastHour: '2026-10-05T00:00:00.000Z' }),
    group('/.env', 12, { verification: 'claimed_unverified' }),
    group('/favicon.ico', 11),
  ])).toEqual([
    { path: '/.env', kind: 'probe', bots: ['openai-gptbot'], verified: 'Not proven', statuses: [404], lastAsked: '2026-10-02T00:00:00.000Z', hits: 12 },
    { path: '/contact-us', kind: 'page', bots: ['openai-gptbot', 'anthropic-claudebot'], verified: 'Some', statuses: [404, 410], lastAsked: '2026-10-05T00:00:00.000Z', hits: 11 },
    { path: '/favicon.ico', kind: 'site-file', bots: ['openai-gptbot'], verified: 'Yes', statuses: [404], lastAsked: '2026-10-02T00:00:00.000Z', hits: 11 },
  ])
})

test('missing pages open simple, narrow by kind, and show who asked once someone picks those columns', () => {
  pinClockIn2026()
  const pages = missingPages([group('/contact-us', 7), group('/.env', 2, { verification: 'claimed_unverified' })])
  const list = () => render(<ServerTrafficMissingPages project="Summit Roofing" pages={pages} truncated={false} tabs={null} />)
  const { unmount } = list()
  const table = () => screen.getByRole('table', { name: 'Missing pages' })
  expect(headersOf(table())).toEqual(['Address', 'What it is', 'Last asked', 'Requests'])
  expect(cellsOf(table())).toEqual([['/contact-us', 'Page', 'Oct 2', '7'], ['/.env', 'Probe', 'Oct 2', '2']])

  fireEvent.click(screen.getByRole('tab', { name: 'Probes 1' }))
  expect(cellsOf(table())).toHaveLength(1)
  expect(screen.getByText(/looking for passwords/)).toBeTruthy()
  expect(screen.queryByText(/redirect the old address/)).toBeNull()

  // The menu stays open while columns are picked, and this browser remembers them.
  fireEvent.click(screen.getByRole('button', { name: 'Columns 4 of 7' }))
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Verified' }))
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Status code' }))
  expect(cellsOf(table())).toEqual([['/.env', 'Probe', 'Not proven', '404 Not found', 'Oct 2', '2']])
  unmount()
  list()
  expect(headersOf(table())).toEqual(['Address', 'What it is', 'Verified', 'Status code', 'Last asked', 'Requests'])
  fireEvent.click(screen.getByRole('button', { name: 'Columns 6 of 7' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Show every column' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Back to the simple view' }))
  expect(headersOf(table())).toEqual(['Address', 'What it is', 'Last asked', 'Requests'])
})

test('a file holds every column of the filtered rows, and no text that a spreadsheet would run', async () => {
  const download = vi.spyOn(csv, 'downloadCsvFile').mockImplementation(() => {})
  onTestFinished(() => download.mockRestore())
  render(<ServerTrafficMissingPages project="Summit Roofing" pages={missingPages([group('/a,b', 7), group('/.env', 2)])} truncated={false} tabs={null} />)
  fireEvent.click(screen.getByRole('tab', { name: 'Pages 1' }))
  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
  await waitFor(() => expect(download).toHaveBeenCalledOnce())
  const [name, content] = download.mock.calls[0]!
  expect(name).toMatch(/^summit-roofing-missing-pages-\d{4}-\d\d-\d\d\.csv$/)
  expect(content).toBe('Address,What it is,Asked for by,Verified,Status code,Last asked,Requests\n"/a,b",Page,openai-gptbot,Yes,404 Not found,2026-10-02T00:00:00.000Z,7')
  expect(csv.buildCsv(['Query', 'Change'], [['=1+1', -3], ['say "hi"', null]])).toBe('Query,Change\n\'=1+1,-3\n"say ""hi""",')
})

test('requests are filtered by the server, so a filter reads the whole period', async () => {
  const reads: URLSearchParams[] = []
  const event = (hour: number, botId: string, status: number, manifestId: string) => ({
    kind: 'crawler', sourceId: 's', tsHour: `2026-10-01T${String(hour).padStart(2, '0')}:00:00.000Z`, botId, operator: 'OpenAI', verificationStatus: 'verified',
    pathNormalized: '/a', pathClass: 'content', status, hits: 3, verificationManifests: [{ manifestId, manifest: null, hits: 3 }],
  })
  const byAddress = event(2, 'openai-gptbot', 200, 'openai-ips')
  const signed = event(1, 'anthropic-claudebot', 404, `${WEB_BOT_AUTH_MANIFEST_PREFIX}https://example.com:key`)
  onTestFinished(mockFetch(url => {
    const { searchParams } = new URL(url, 'http://localhost')
    if (searchParams.has('groupBy')) return jsonResponse({ groups: { entries: [group('/a', 5, { operator: 'OpenAI', status: 200 }), group('/b', 1, { operator: 'Anthropic', agent: 'anthropic-claudebot', verification: 'claimed_unverified' })], total: 2, returned: 2, truncated: false } })
    reads.push(searchParams)
    const events = searchParams.get('status') === '404' ? [signed] : [byAddress, signed]
    return jsonResponse({ events, eventRows: { total: events.length, returned: events.length, truncated: false, nextCursor: null } })
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}>
    <ServerTrafficRequests project="demo" kinds="crawler,ai-user-fetch" range={{ since: '2026-10-01T00:00:00.000Z', until: '2026-10-02T00:00:00.000Z' }} tabs={null} />
  </QueryClientProvider>)
  const table = await screen.findByRole('table', { name: 'Requests' })
  expect(headersOf(table)).toEqual(['When', 'Who', 'Why', 'Page', 'Result', 'Requests'])
  expect(cellsOf(table)).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'Columns 6 of 9' }))
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Verified' }))
  expect(cellsOf(table).map(cells => cells[headersOf(table).indexOf('Verified')])).toEqual(['Yes', 'Yes, signed'])

  fireEvent.click(await screen.findByRole('button', { name: 'All status codes' }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: '404 Not found' }))
  await waitFor(() => expect(cellsOf(screen.getByRole('table', { name: 'Requests' }))).toHaveLength(1))
  fireEvent.click(screen.getByRole('button', { name: 'Verified or not' }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: /^Not proven/ }))
  await waitFor(() => expect(reads.at(-1)!.get('verification')).toBe('claimed_unverified,unknown_ai_like'))
  expect(reads.at(-1)!.get('status')).toBe('404')
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  expect(await screen.findByRole('button', { name: 'All status codes' })).toBeTruthy()
})
