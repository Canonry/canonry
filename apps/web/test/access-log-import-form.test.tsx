import React, { useState } from 'react'
import { File as StreamFile } from 'node:buffer'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { emptyTrafficImportSummary, TrafficLogFormats, WILDCARD_SCOPE } from '@canonry/canonry-contracts'
import { buildAccessLogFixture } from '../../../packages/integration-traffic/test/fixtures/access-log-fixture.js'

import { AccessLogImportButton, AccessLogImportForm } from '../src/components/server-traffic/AccessLogImportForm.js'
import { ConnectSourceDrawer } from '../src/components/server-traffic/ConnectSourceDrawer.js'
import { Sheet, SheetContent } from '../src/components/ui/sheet.js'
import { AccountProvider, type SignedInAccount } from '../src/contexts/account-context.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

vi.mock('@tanstack/react-router', async importOriginal => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => vi.fn(),
}))

afterEach(() => { cleanup(); delete window.__CANONRY_CONFIG__ })

const projectName = 'client-site'
const trafficPath = `/api/v1/projects/${projectName}/traffic`
// Normal server lines from the existing mixed, production-shaped log fixture.
// The reader's gzip, over-limit and multipart boundaries have separate coverage.
const log = buildAccessLogFixture(Date.UTC(2026, 10, 20)).text.split('\n').slice(0, 12).join('\n') + '\n'
const file = (name: string) => new StreamFile([log], name) as unknown as File
const receipt = (sourceId = 'log-source') => ({
  ...emptyTrafficImportSummary('', TrafficLogFormats.combined),
  sourceId, sourceCreated: true, linesRead: 12, linesParsed: 12, linesImported: 12,
})

function withAccount(children: React.ReactNode, options: { account?: SignedInAccount; pending?: boolean; scopedWriter?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  onTestFinished(() => client.clear())
  return <QueryClientProvider client={client}>
    <AccountProvider account={options.account ?? null} apiKeyPending={options.pending}
      apiKey={options.scopedWriter ? { id: 'project-writer', projectId: 'client-project', readOnly: false, scopes: [WILDCARD_SCOPE] } : undefined}>
      {children}
    </AccountProvider>
  </QueryClientProvider>
}

test('keeps every selected file and the drawer after the first success until the operator views traffic', async () => {
  const connected = vi.fn()
  let imports = 0
  let finishSecond: () => void = () => {}
  onTestFinished(mockFetch((url, init) => {
    expect(pathOf(url)).toBe(`${trafficPath}/import`)
    expect(init?.method).toBe('POST')
    imports++
    return imports === 1 ? jsonResponse(receipt('first-source'))
      : new Promise(resolve => { finishSecond = () => resolve(jsonResponse(receipt('second-source'))) })
  }))
  function Drawer() {
    const [open, setOpen] = useState(true)
    return <ConnectSourceDrawer open={open} onOpenChange={setOpen} projectName={projectName} onSourceConnected={connected} />
  }
  render(withAccount(<Drawer />))
  fireEvent.click(screen.getByRole('button', { name: /Access-log files/ }))
  const input = screen.getByLabelText('Access-log files')
  fireEvent.change(input, { target: { files: [file('access.log'), file('access.log.1')] } })
  fireEvent.click(screen.getByRole('button', { name: 'Import files' }))
  await waitFor(() => expect(imports).toBe(2))

  const dialog = screen.getByRole('dialog', { name: 'Import access logs' })
  const table = within(dialog).getByRole('table', { name: 'Selected access-log files' })
  // The second request starts before React shows that file as importing, and
  // View traffic appears one render after the first receipt. Wait for both.
  await within(table).findByText('Importing')
  const viewTraffic = await screen.findByRole('button', { name: 'View traffic' }) as HTMLButtonElement
  expect(within(table).getByText('access.log')).toBeTruthy()
  expect(within(table).getByText('access.log.1')).toBeTruthy()
  expect(within(table).getByText('Done')).toBeTruthy()
  expect((input as HTMLInputElement).disabled).toBe(true)
  expect(viewTraffic.disabled).toBe(true)
  expect(connected).not.toHaveBeenCalled()

  await act(async () => { finishSecond() })
  await waitFor(() => expect(within(table).getAllByText('Done')).toHaveLength(2))
  expect(screen.getByRole('dialog', { name: 'Import access logs' })).toBeTruthy()
  expect(connected).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'View traffic' }))
  expect(connected).toHaveBeenCalledExactlyOnceWith('first-source')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('hides imports without authority and requires an explicit source switch followed by an explicit retry', async () => {
  const requests: string[] = []
  let activated = false
  onTestFinished(mockFetch((url, init) => {
    const path = pathOf(url)
    expect(init?.method).toBe('POST')
    requests.push(path)
    if (path === `${trafficPath}/sources/staged-log/activate`) {
      activated = true
      return jsonResponse({ id: 'staged-log', sourceType: 'generic-log', status: 'connected' })
    }
    expect(path).toBe(`${trafficPath}/import`)
    if (String(init?.body).includes('invalid access log')) {
      return jsonResponse({ ...emptyTrafficImportSummary('', TrafficLogFormats.combined), sourceId: 'staged-log', linesRead: 1, linesSkipped: 1 })
    }
    return activated ? jsonResponse(receipt('staged-log')) : jsonResponse({ error: {
      code: 'VALIDATION_ERROR', message: 'The log source is staged while another source records traffic.',
      details: { reason: 'traffic-log-source-staged', sourceId: 'staged-log', recordingSourceId: 'cloud-source' },
    } }, 400)
  }))

  for (const gate of ['viewer', 'embed', 'demo', 'pending'] as const) {
    window.__CANONRY_CONFIG__ = gate === 'embed' ? { embed: { enabled: true } }
      : gate === 'demo' ? { demo: { enabled: true, readOnly: true, sampleData: true } } : {}
    render(withAccount(<>
      <AccessLogImportButton projectName={projectName} />
      <Sheet open><SheetContent>
        <AccessLogImportForm projectName={projectName} onClose={vi.fn()} onDone={vi.fn()} />
      </SheetContent></Sheet>
    </>, { account: gate === 'viewer' ? { name: 'Client', role: 'viewer' } : undefined, pending: gate === 'pending' }))
    expect(screen.queryByRole('button', { name: 'Import logs' }), gate).toBeNull()
    expect(screen.queryByLabelText('Access-log files'), gate).toBeNull()
    expect(screen.queryByRole('button', { name: 'Import files' }), gate).toBeNull()
    expect(requests, gate).toEqual([])
    cleanup()
  }

  delete window.__CANONRY_CONFIG__
  // A project-scoped writer is allowed even though it is not an administrator.
  render(withAccount(<AccessLogImportButton projectName={projectName} />, { scopedWriter: true }))
  fireEvent.click(screen.getByRole('button', { name: 'Import logs' }))
  fireEvent.change(screen.getByLabelText('Access-log files'), { target: { files: [file('origin.log'), file('next.log')] } })
  fireEvent.click(screen.getByRole('button', { name: 'Import files' }))
  expect(await screen.findByText('VALIDATION_ERROR · traffic-log-source-staged')).toBeTruthy()
  expect(requests).toEqual([`${trafficPath}/import`])
  expect(screen.getByText('Queued')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Switch to log imports…' }))
  const confirmation = screen.getByRole('group', { name: 'Switch to log imports' })
  expect(requests).toEqual([`${trafficPath}/import`])
  fireEvent.click(within(confirmation).getByRole('button', { name: 'Cancel' }))
  expect(requests).toEqual([`${trafficPath}/import`])
  fireEvent.click(screen.getByRole('button', { name: 'Switch to log imports…' }))
  fireEvent.click(within(screen.getByRole('group', { name: 'Switch to log imports' })).getByRole('button', { name: 'Switch to log imports' }))
  await screen.findByText('Log imports are now the recording source. Retry the failed file when ready.')
  expect(requests).toEqual([`${trafficPath}/import`, `${trafficPath}/sources/staged-log/activate`])

  // A sibling file can be staged again while the earlier failed row remains.
  // Another operator switched the recording source after our acknowledgement.
  activated = false
  fireEvent.click(screen.getByRole('button', { name: 'Import remaining' }))
  await waitFor(() => expect(requests).toHaveLength(3))
  await waitFor(() => expect(screen.queryByText('Log imports are now the recording source. Retry the failed file when ready.')).toBeNull())
  expect(screen.getAllByText('VALIDATION_ERROR · traffic-log-source-staged')).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'Switch to log imports…' }))
  fireEvent.click(within(screen.getByRole('group', { name: 'Switch to log imports' })).getByRole('button', { name: 'Switch to log imports' }))
  await screen.findByText('Log imports are now the recording source. Retry the failed file when ready.')
  expect(requests).toHaveLength(4)

  // The same file's next attempt is a fresh refusal episode too.
  activated = false
  fireEvent.click(screen.getByRole('button', { name: 'Retry origin.log' }))
  await screen.findByText('Attempt 2')
  await waitFor(() => expect(requests).toHaveLength(5))
  await waitFor(() => expect(screen.queryByText('Log imports are now the recording source. Retry the failed file when ready.')).toBeNull())
  expect(screen.getAllByText('VALIDATION_ERROR · traffic-log-source-staged')).toHaveLength(2)
  // Removing the newest refusal cannot make the previous activation current again.
  fireEvent.click(screen.getByRole('button', { name: 'Remove origin.log' }))
  expect(screen.queryByText('Log imports are now the recording source. Retry the failed file when ready.')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Switch to log imports…' }))
  fireEvent.click(within(screen.getByRole('group', { name: 'Switch to log imports' })).getByRole('button', { name: 'Switch to log imports' }))
  await screen.findByText('Log imports are now the recording source. Retry the failed file when ready.')
  expect(requests).toHaveLength(6)

  // Confirmation changes the source; retry remains a separate explicit write.
  fireEvent.click(screen.getByRole('button', { name: 'Retry next.log' }))
  await screen.findByText('Done')
  expect(requests).toHaveLength(7)
  expect(screen.getByText('Attempt 2')).toBeTruthy()

  // A second operator activates the source between two files. A parsed
  // receipt makes the earlier refusal stale, even while its row remains.
  activated = false
  const skipped = new StreamFile(['invalid access log\n'], 'skipped.log')
  fireEvent.change(screen.getByLabelText('Access-log files'), { target: { files: [file('old.log'), skipped] } })
  fireEvent.click(screen.getByRole('button', { name: 'Import remaining' }))
  await screen.findByRole('button', { name: 'Switch to log imports…' })
  fireEvent.click(screen.getByRole('button', { name: 'Import remaining' }))
  await waitFor(() => expect(screen.getAllByText('Done')).toHaveLength(2))
  expect(screen.getByRole('button', { name: 'Switch to log imports…' })).toBeTruthy()
  activated = true
  fireEvent.change(screen.getByLabelText('Access-log files'), { target: { files: [file('new.log')] } })
  fireEvent.click(screen.getByRole('button', { name: 'Import remaining' }))
  await waitFor(() => expect(screen.getAllByText('Done')).toHaveLength(3))
  expect(screen.queryByRole('button', { name: 'Switch to log imports…' })).toBeNull()
  expect(requests.slice(7)).toEqual(Array(3).fill(`${trafficPath}/import`))
})
