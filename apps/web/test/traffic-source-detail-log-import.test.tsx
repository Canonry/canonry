import React from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { CloudflareTrafficDeliveryModes, RunStatuses, TrafficSourceStatuses, TrafficSourceTypes } from '@canonry/canonry-contracts'

import { LatestSyncSection, SyncNowButton } from '../src/pages/TrafficSourceDetailPage.js'

afterEach(cleanup)

const source = { status: TrafficSourceStatuses.connected, lastSyncedAt: null, latestRun: null, config: {} }
const pulled = { ...source, sourceType: TrafficSourceTypes['cloud-run'] }
const imported = { ...source, sourceType: TrafficSourceTypes['generic-log'] }
// A Worker sends its own requests, unless they wait in a Cloudflare Queue.
const pushed = { ...source, sourceType: TrafficSourceTypes.cloudflare, config: { deliveryMode: CloudflareTrafficDeliveryModes['direct-push'] } }
const queued = { ...pushed, config: { deliveryMode: CloudflareTrafficDeliveryModes['queue-pull'] } }
const run = { runId: 'run-1', status: RunStatuses.completed, startedAt: '2026-12-01T10:00:00.000Z', finishedAt: '2026-12-01T10:01:00.000Z', error: null }

test('offers no sync for a source that nothing syncs, which a pulled source offers', () => {
  const onSync = vi.fn()
  for (const source of [imported, pushed]) {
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
  render(<LatestSyncSection detail={imported} canSync />)
  expect(screen.getByText('Access-log imports')).toBeTruthy()
  expect(screen.getByText(/This source holds imported access logs, so nothing syncs it\. No log has been imported yet\./)).toBeTruthy()
  expect(screen.queryByText('Latest sync run')).toBeNull()
  expect(screen.queryByText(/Sync now/)).toBeNull()
  cleanup()

  render(<LatestSyncSection detail={{ ...imported, lastSyncedAt: run.finishedAt }} canSync />)
  expect(screen.getByText(/Newest request read from a log: /)).toBeTruthy()
  expect(screen.queryByText(/No log has been imported yet/)).toBeNull()
  cleanup()

  render(<LatestSyncSection detail={pushed} canSync />)
  expect(screen.getByText(/The Worker on your site sends requests as they happen, so there is nothing to sync\. Nothing has arrived yet\./)).toBeTruthy()
  expect(screen.queryByText('Latest sync run')).toBeNull()
  cleanup()
  // The server refuses a Worker whose source is not connected, so nothing arrives "as it happens".
  render(<LatestSyncSection detail={{ ...pushed, status: TrafficSourceStatuses.paused, lastSyncedAt: run.finishedAt }} canSync />)
  expect(screen.getByText(/This source is paused, so Canonry does not take what its Worker sends\. Last received: \d+d ago\./)).toBeTruthy()
  expect(screen.queryByText(/as they happen/)).toBeNull()
})

test('shows a pulled source\'s latest sync run, or how to start one', () => {
  render(<LatestSyncSection detail={pulled} canSync action={<button type="button">Sync now</button>} />)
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
  render(<LatestSyncSection detail={{ ...pulled, latestRun: { ...run, status: 'cancelled', error: '{"message":"Cancelled by user"}' } }} canSync />)
  expect(screen.getByText('Cancelled by user')).toBeTruthy()
})
