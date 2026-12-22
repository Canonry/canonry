import React from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { RunStatuses, TrafficSourceTypes } from '@canonry/canonry-contracts'

import { LatestSyncSection, SyncNowButton } from '../src/pages/TrafficSourceDetailPage.js'

afterEach(cleanup)

const run = { runId: 'run-1', status: RunStatuses.completed, startedAt: '2026-12-01T10:00:00.000Z', finishedAt: '2026-12-01T10:01:00.000Z', error: null }

test('offers no sync for a source fed by access-log imports, which a pulled source offers', () => {
  const onSync = vi.fn()
  render(<SyncNowButton sourceType={TrafficSourceTypes['generic-log']} canSync pending={false} onSync={onSync} />)
  expect(screen.queryByRole('button')).toBeNull()
  cleanup()

  render(<SyncNowButton sourceType={TrafficSourceTypes['cloud-run']} canSync pending={false} onSync={onSync} />)
  fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
  expect(onSync).toHaveBeenCalledTimes(1)
  cleanup()

  // A read-only viewer gets no button for either.
  render(<SyncNowButton sourceType={TrafficSourceTypes['cloud-run']} canSync={false} pending={false} onSync={onSync} />)
  expect(screen.queryByRole('button')).toBeNull()
})

test('shows how far a log source\'s imports reach instead of sync runs it never has', () => {
  render(<LatestSyncSection detail={{ sourceType: TrafficSourceTypes['generic-log'], lastSyncedAt: null, latestRun: null }} canSync />)
  expect(screen.getByText('Access-log imports')).toBeTruthy()
  expect(screen.getByText(/This source holds imported access logs, so nothing syncs it\. No log has been imported yet\./)).toBeTruthy()
  expect(screen.queryByText('Latest sync run')).toBeNull()
  expect(screen.queryByText(/Sync now/)).toBeNull()
  cleanup()

  render(<LatestSyncSection detail={{ sourceType: TrafficSourceTypes['generic-log'], lastSyncedAt: '2026-12-01T13:00:00.000Z', latestRun: null }} canSync />)
  expect(screen.getByText(/Newest request read from a log: /)).toBeTruthy()
  expect(screen.queryByText(/No log has been imported yet/)).toBeNull()
})

test('shows a pulled source\'s latest sync run, or how to start one', () => {
  render(<LatestSyncSection detail={{ sourceType: TrafficSourceTypes['cloud-run'], lastSyncedAt: null, latestRun: null }} canSync action={<button type="button">Sync now</button>} />)
  expect(screen.getByText('Latest sync run')).toBeTruthy()
  expect(screen.getByText(/No traffic-sync runs recorded yet\. Select “Sync now” to start one\./)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Sync now' })).toBeTruthy()
  cleanup()

  render(<LatestSyncSection detail={{ sourceType: TrafficSourceTypes['cloud-run'], lastSyncedAt: run.finishedAt, latestRun: run }} canSync={false} />)
  expect(screen.getByText('completed')).toBeTruthy()
  expect(screen.getByText('run-1')).toBeTruthy()
  expect(screen.queryByText('Access-log imports')).toBeNull()
  cleanup()

  // The run's saved error is JSON. A person reads its message.
  render(<LatestSyncSection detail={{ sourceType: TrafficSourceTypes['cloud-run'], lastSyncedAt: null, latestRun: { ...run, status: 'cancelled', error: '{"message":"Cancelled by user"}' } }} canSync />)
  expect(screen.getByText('Cancelled by user')).toBeTruthy()
})
