import React from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { CloudflareTrafficDeliveryModes, RunStatuses, TrafficSourceTypes } from '@canonry/canonry-contracts'

import { LatestSyncSection, SyncNowButton } from '../src/pages/TrafficSourceDetailPage.js'

afterEach(cleanup)

const pulled = { sourceType: TrafficSourceTypes['cloud-run'], config: {} }
const imported = { sourceType: TrafficSourceTypes['generic-log'], config: {} }
// A Worker sends its own requests, unless they wait in a Cloudflare Queue. A source from before Queues names no mode.
const pushed = { sourceType: TrafficSourceTypes.cloudflare, config: { deliveryMode: CloudflareTrafficDeliveryModes['direct-push'] } }
const olderPushed = { ...pushed, config: {} }
const queued = { ...pushed, config: { deliveryMode: CloudflareTrafficDeliveryModes['queue-pull'] } }
const run = { runId: 'run-1', status: RunStatuses.completed, startedAt: '2026-12-01T10:00:00.000Z', finishedAt: '2026-12-01T10:01:00.000Z', error: null }

test('offers no sync for a source that nothing syncs, which a pulled source offers', () => {
  const onSync = vi.fn()
  for (const source of [imported, pushed, olderPushed]) {
    render(<SyncNowButton source={source} canSync pending={false} onSync={onSync} />)
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()
  }

  for (const source of [pulled, queued]) {
    render(<SyncNowButton source={source} canSync pending={false} onSync={onSync} />)
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
    cleanup()
  }
  expect(onSync).toHaveBeenCalledTimes(2)

  // A read-only viewer gets no button for either.
  render(<SyncNowButton source={pulled} canSync={false} pending={false} onSync={onSync} />)
  expect(screen.queryByRole('button')).toBeNull()
})

test('shows how far a log or Worker source reaches instead of sync runs it never has', () => {
  render(<LatestSyncSection detail={{ ...imported, lastSyncedAt: null, latestRun: null }} canSync />)
  expect(screen.getByText('Access-log imports')).toBeTruthy()
  expect(screen.getByText(/This source holds imported access logs, so nothing syncs it\. No log has been imported yet\./)).toBeTruthy()
  expect(screen.queryByText('Latest sync run')).toBeNull()
  expect(screen.queryByText(/Sync now/)).toBeNull()
  cleanup()

  render(<LatestSyncSection detail={{ ...imported, lastSyncedAt: '2026-12-01T13:00:00.000Z', latestRun: null }} canSync />)
  expect(screen.getByText(/Newest request read from a log: /)).toBeTruthy()
  expect(screen.queryByText(/No log has been imported yet/)).toBeNull()
  cleanup()

  render(<LatestSyncSection detail={{ ...pushed, lastSyncedAt: null, latestRun: null }} canSync />)
  expect(screen.getByText(/The Worker on your site sends requests as they happen, so there is nothing to sync\. Nothing has arrived yet\./)).toBeTruthy()
  expect(screen.queryByText('Latest sync run')).toBeNull()
  cleanup()
  render(<LatestSyncSection detail={{ ...pushed, lastSyncedAt: '2026-12-01T13:00:00.000Z', latestRun: null }} canSync />)
  expect(screen.getByText(/Last received: /)).toBeTruthy()
})

test('shows a pulled source\'s latest sync run, or how to start one', () => {
  render(<LatestSyncSection detail={{ ...pulled, lastSyncedAt: null, latestRun: null }} canSync action={<button type="button">Sync now</button>} />)
  expect(screen.getByText('Latest sync run')).toBeTruthy()
  expect(screen.getByText(/No traffic-sync runs recorded yet\. Select “Sync now” to start one\./)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Sync now' })).toBeTruthy()
  cleanup()

  render(<LatestSyncSection detail={{ ...pulled, lastSyncedAt: run.finishedAt, latestRun: run }} canSync={false} />)
  expect(screen.getByText('completed')).toBeTruthy()
  expect(screen.getByText('run-1')).toBeTruthy()
  expect(screen.queryByText('Access-log imports')).toBeNull()
  cleanup()

  // The run's saved error is JSON. A person reads its message.
  render(<LatestSyncSection detail={{ ...pulled, lastSyncedAt: null, latestRun: { ...run, status: 'cancelled', error: '{"message":"Cancelled by user"}' } }} canSync />)
  expect(screen.getByText('Cancelled by user')).toBeTruthy()
})
