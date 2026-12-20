import React from 'react'
import { File as StreamFile } from 'node:buffer'
import { gzipSync } from 'node:zlib'
import { afterEach, expect, test, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { waitForState } from './wait-for-state.js'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { emptyTrafficImportSummary, TrafficLogFormats, type TrafficLogImportResponse } from '@canonry/canonry-contracts'
import { buildAccessLogFixture } from '../../../packages/integration-traffic/test/fixtures/access-log-fixture.js'
import { importServerTrafficLog } from '../src/api.js'
import { useTrafficLogUpload } from '../src/hooks/use-traffic-log-upload.js'

vi.mock('../src/api.js', () => ({ importServerTrafficLog: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

const log = buildAccessLogFixture(Date.UTC(2026, 10, 20)).text
function file(text: string | Uint8Array, name: string): File {
  return new StreamFile([text], name) as unknown as File
}
function receipt(imported: number, duplicate = 0): TrafficLogImportResponse {
  return { ...emptyTrafficImportSummary('', TrafficLogFormats.combined), sourceId: 'log-source', linesImported: imported, linesDuplicate: duplicate }
}
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(props => useTrafficLogUpload(props), { wrapper, initialProps: { projectName: 'first-site', canImport: true } })
}

test('streams gzip in bounded parts, preserves confirmed partial counts and retries without losing the next file', async () => {
  // The shared mixed server log includes corrupt lines and an over-limit
  // log tail. Repetition makes the compressed file span several API requests.
  const large = file(gzipSync(log.repeat(130)), 'access.log.2.gz')
  const next = file(log, 'access.log')
  const post = vi.mocked(importServerTrafficLog)
  post.mockResolvedValueOnce(receipt(24)).mockRejectedValueOnce(new Error('Connection lost'))
  const hook = setup()
  act(() => { hook.result.current.addFiles([large, next]); hook.result.current.start(); hook.result.current.start() })
  await waitForState(() => expect(hook.result.current.files[0]?.status).toBe('failed'))
  expect(post).toHaveBeenCalledTimes(2)
  expect(hook.result.current.files[0]).toMatchObject({ attempt: 1, summary: { parts: 1, linesImported: 24 }, error: { message: 'Connection lost' } })
  expect(hook.result.current.files[1]?.status).toBe('queued')
  const requests = post.mock.calls.map(([, body]) => body)
  expect(requests[0]!.text).toContain('GPTBot')
  expect(requests[0]!.text.length).toBeLessThanOrEqual(1_048_576)
  expect(requests[1]!.firstLineNumber).toBeGreaterThan(requests[0]!.firstLineNumber!)

  post.mockReset().mockResolvedValue(receipt(0, 24))
  act(() => hook.result.current.retry(hook.result.current.files[0]!.id))
  await waitForState(() => expect(hook.result.current.files[0]?.status).toBe('complete'))
  expect(hook.result.current.files[0]).toMatchObject({ attempt: 2, bytesRead: large.size, summary: { linesImported: 0 } })
  expect(hook.result.current.files[0]!.summary!.linesDuplicate).toBeGreaterThan(0)
  expect(hook.result.current.files[1]?.status).toBe('queued')
  post.mockReset().mockResolvedValue(receipt(24))
  act(() => hook.result.current.start())
  await waitForState(() => expect(hook.result.current.files[1]?.status).toBe('complete'))
  expect(post).toHaveBeenCalledTimes(1)
  expect(post.mock.calls[0]![0]).toBe('first-site')
})

test('stop, project changes and lost write authority block stale receipts and subsequent queued writes', async () => {
  const post = vi.mocked(importServerTrafficLog)
  let acknowledge: (value: TrafficLogImportResponse) => void = () => {}
  post.mockImplementation(() => new Promise(resolve => { acknowledge = resolve }))
  const hook = setup()
  act(() => { hook.result.current.addFiles([file(log, 'one.log'), file(log, 'two.log')]); hook.result.current.start() })
  await waitForState(() => expect(post).toHaveBeenCalledTimes(1))
  const firstSignal = post.mock.calls[0]![2]
  act(() => hook.result.current.stop())
  expect(firstSignal.aborted).toBe(true)
  await act(async () => { acknowledge(receipt(24)) })
  expect(hook.result.current.files.map(entry => entry.status)).toEqual(['stopped', 'queued'])
  expect(hook.result.current.files[0]!.summary!.parts).toBe(0)
  expect(post).toHaveBeenCalledTimes(1)

  act(() => hook.result.current.retry(hook.result.current.files[0]!.id))
  await waitForState(() => expect(post).toHaveBeenCalledTimes(2))
  const acknowledgeOldProject = acknowledge
  hook.rerender({ projectName: 'second-site', canImport: true })
  expect(post.mock.calls[1]![2].aborted).toBe(true)
  expect(hook.result.current.files).toEqual([])
  expect(post).toHaveBeenCalledTimes(2)

  act(() => { hook.result.current.addFiles([file(log, 'new-site.log')]); hook.result.current.start() })
  await waitForState(() => expect(post).toHaveBeenCalledTimes(3))
  expect(post.mock.calls[2]![0]).toBe('second-site')
  // The old finalizer must not clear a replacement that's already importing.
  await act(async () => { acknowledgeOldProject(receipt(24)) })
  expect(hook.result.current.busy).toBe(true)
  expect(hook.result.current.files[0]?.status).toBe('importing')
  hook.rerender({ projectName: 'second-site', canImport: false })
  expect(post.mock.calls[2]![2].aborted).toBe(true)
  await act(async () => { acknowledge(receipt(24)) })
  act(() => { hook.result.current.addFiles([file(log, 'denied.log')]); hook.result.current.start() })
  expect(hook.result.current.files).toEqual([])
  expect(post).toHaveBeenCalledTimes(3)
  hook.rerender({ projectName: 'second-site', canImport: true })
  post.mockResolvedValue(receipt(24))
  act(() => { hook.result.current.addFiles([file(log, 'allowed.log')]); hook.result.current.start() })
  await waitForState(() => expect(hook.result.current.files[0]?.status).toBe('complete'))
  expect(post).toHaveBeenCalledTimes(4)
})
