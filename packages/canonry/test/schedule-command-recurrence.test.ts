import { mockApiClient } from './helpers/mock-api-client.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScheduleDto } from '@canonry/canonry-contracts'
import { SCHEDULE_CLI_COMMANDS } from '../src/cli-commands/schedule.js'
import { dispatchRegisteredCommand } from '../src/cli-dispatch.js'

const mockGetSchedule = vi.fn()
const mockPutSchedule = vi.fn()
const mockPreviewSchedule = vi.fn()
const mockDeleteSchedule = vi.fn()
mockApiClient(() => ({ getSchedule: mockGetSchedule, putSchedule: mockPutSchedule, previewSchedule: mockPreviewSchedule, deleteSchedule: mockDeleteSchedule }))

const { disableSchedule, enableSchedule, setSchedule } = await import('../src/commands/schedule.js')

const schedule: ScheduleDto = {
  id: 'schedule-1', projectId: 'project-1', kind: 'traffic-sync', cronExpr: '', preset: null,
  recurrence: { everyDays: 14, startDate: '2026-09-23', time: '00:00' },
  timezone: 'America/New_York', enabled: false, providers: [], sourceId: 'source-1',
  lastRunAt: null, nextRunAt: null, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-09T00:00:00.000Z',
}

describe('schedule command recurrence payloads', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetSchedule.mockResolvedValue(schedule)
    mockPutSchedule.mockResolvedValue(schedule)
  })

  // A flag-only body used to be sent verbatim. PUT /schedule REPLACES the row,
  // and its schema defaults timezone to 'UTC' and providers to [], so changing
  // only the time silently relocated the schedule and dropped its pinned
  // providers (the run then fell back to the project's provider list).
  it('preserves timezone and providers when only the time is changed', async () => {
    mockGetSchedule.mockResolvedValue({
      ...schedule, kind: 'answer-visibility', sourceId: null,
      timezone: 'Etc/GMT-2', providers: ['claude', 'gemini', 'openai'],
    })

    await setSchedule('project', { everyDays: '14', startDate: '2026-09-23', at: '11:00' })

    const [, payload] = mockPutSchedule.mock.calls[0]!
    expect(payload).toMatchObject({
      recurrence: { everyDays: 14, startDate: '2026-09-23', time: '11:00' },
      timezone: 'Etc/GMT-2',
      providers: ['claude', 'gemini', 'openai'],
      expectedUpdatedAt: schedule.updatedAt,
    })
  })

  it('still creates a schedule when none exists yet', async () => {
    mockGetSchedule.mockRejectedValue(new Error('not found'))

    await setSchedule('project', { everyDays: '3650', startDate: '2026-10-01', at: '09:00', timezone: 'UTC' })

    const [, payload] = mockPutSchedule.mock.calls[0]!
    expect(payload).toMatchObject({ recurrence: { everyDays: 3650, startDate: '2026-10-01', time: '09:00' }, timezone: 'UTC' })
    // No row to guard against, so a create must not send a CAS version.
    expect(payload).not.toHaveProperty('expectedUpdatedAt')
  })

  it('sets recurrence from CLI flags and retains it when toggling with a CAS version', async () => {
    const dispatch = (action: string, days: string, date = '2026-09-23', at = '00:00') => dispatchRegisteredCommand([
      'schedule', action, 'project', '--every-days', days, '--start-date', date, '--at', at, '--timezone', 'America/New_York',
    ], 'json', SCHEDULE_CLI_COMMANDS)
    await expect.soft(dispatch('preview', '14.0000000000000001')).rejects.toMatchObject({ code: 'CLI_USAGE_ERROR' })
    await expect.soft(dispatch('set', '14.0000000000000001')).rejects.toMatchObject({ code: 'CLI_USAGE_ERROR' })
    await expect(dispatch('preview', '3651')).rejects.toMatchObject({ code: 'CLI_USAGE_ERROR' })
    await expect.soft(dispatch('set', '3651', '2026-02-30', '24:00')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { issues: [{ path: 'recurrence.everyDays' }, { path: 'recurrence.startDate' }, { path: 'recurrence.time' }] },
    })
    expect(mockPreviewSchedule).not.toHaveBeenCalled()
    expect.soft(mockGetSchedule).not.toHaveBeenCalled()
    expect(mockPutSchedule).not.toHaveBeenCalled()
    mockPreviewSchedule.mockResolvedValue({ nextRunAt: null })
    await dispatch('preview', '14')
    expect(mockPreviewSchedule).toHaveBeenCalledWith('project', expect.objectContaining({ recurrence: schedule.recurrence }))
    await dispatch('set', '14')
    // `set` now reads the current row and carries forward what the caller did
    // not set, so the payload also pins kind, sourceId and the CAS version.
    expect(mockPutSchedule).toHaveBeenNthCalledWith(1, 'project', {
      kind: 'traffic-sync',
      recurrence: { everyDays: 14, startDate: '2026-09-23', time: '00:00' }, timezone: 'America/New_York',
      sourceId: 'source-1', expectedUpdatedAt: schedule.updatedAt,
    })

    await enableSchedule('project', undefined, 'traffic-sync')
    await disableSchedule('project', undefined, 'traffic-sync')
    for (const [, payload] of mockPutSchedule.mock.calls.slice(1)) {
      expect(payload).toMatchObject({
        kind: 'traffic-sync', recurrence: schedule.recurrence, timezone: 'America/New_York',
        sourceId: 'source-1', expectedUpdatedAt: schedule.updatedAt,
      })
    }
    expect(mockPutSchedule.mock.calls[1]![1]).toMatchObject({ enabled: true })
    expect(mockPutSchedule.mock.calls[2]![1]).toMatchObject({ enabled: false })

    // The doctor prints a remove with the row's version. Dropping it here would
    // let one run late, from an old alert, delete a schedule repaired since.
    await dispatchRegisteredCommand(['schedule', 'remove', 'project', '--kind', 'traffic-sync', '--expected-updated-at', schedule.updatedAt], 'json', SCHEDULE_CLI_COMMANDS)
    expect(mockDeleteSchedule).toHaveBeenCalledExactlyOnceWith('project', 'traffic-sync', schedule.updatedAt)
  })
})
