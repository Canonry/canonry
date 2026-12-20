import { mockApiClient } from './helpers/mock-api-client.js'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { captureLog } from './helpers/command-output.js'
import type { ScheduleDto } from '@canonry/canonry-contracts'

const mockGetSchedule = vi.fn()

mockApiClient(() => ({ getSchedule: mockGetSchedule }))

const { showSchedule } = await import('../src/commands/schedule.js')

const schedule: ScheduleDto = {
  kind: 'answer-visibility',
  preset: 'daily',
  cronExpr: '0 9 * * *',
  timezone: 'UTC',
  enabled: true,
  providers: ['openai'],
  sourceId: null,
  lastRunAt: null,
  nextRunAt: null,
} as unknown as ScheduleDto

describe('showSchedule — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetSchedule.mockResolvedValue(schedule)
  })

  it('emits the same document for JSON and JSONL', async () => {
    const jsonOut = await captureLog(() => showSchedule('demo', 'json'))
    const jsonlOut = await captureLog(() => showSchedule('demo', 'jsonl'))

    expect(jsonlOut).toBe(jsonOut)
    expect(JSON.parse(jsonlOut)).toMatchObject({ kind: 'answer-visibility', cronExpr: '0 9 * * *' })
    expect(jsonlOut).not.toMatch(/Kind:/)
    expect(jsonlOut).not.toMatch(/Cron:/)
  })

  it('no format → human text output is unchanged (prints the decorated table)', async () => {
    const out = await captureLog(() => showSchedule('demo', undefined))
    expect(out).toMatch(/Kind:\s+answer-visibility/)
    expect(out).toMatch(/Cron:\s+0 9 \* \* \*/)
    expect(() => JSON.parse(out)).toThrow()
  })
})
