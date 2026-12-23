import { mockApiClient } from './helpers/mock-api-client.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RunCompletenessDto, RunFillDto, RunFillResponseDto } from '@canonry/canonry-contracts'

const client = {
  fillRun: vi.fn<(id: string, body: unknown) => Promise<RunFillResponseDto>>(),
  getRunCompleteness: vi.fn<(id: string) => Promise<RunCompletenessDto>>(),
  triggerRun: vi.fn(),
}
mockApiClient(() => client)

const { runCli } = await import('../src/cli.js')
const { fillRun } = await import('../src/commands/run.js')

function fill(id: string, status: RunFillDto['status']): RunFillDto {
  return { id, runId: 'run-1', projectId: 'p', status, providers: ['claude'], expected: 2, filled: status === 'completed' ? 2 : 0, error: null, createdAt: '2026-09-23T10:00:00Z', startedAt: null, finishedAt: null }
}
function completeness(status: RunCompletenessDto['status'], latestFill: RunFillDto | null): RunCompletenessDto {
  const done = status === 'completed'
  return { runId: 'run-1', status, planned: true, readable: true, expected: 4, executed: done ? 4 : 2, missing: done ? 0 : 2, missingByProvider: done ? {} : { claude: 2 }, fillable: false, refusal: null, latestFill, capture: { answers: 0, byProvider: [] } }
}

afterEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('canonry run fill', () => {
  it('--dry-run reaches the handler and previews without queueing', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    client.fillRun.mockResolvedValue({ outcome: 'dry-run', completeness: completeness('partial', null), fill: null })
    expect(await runCli(['run', 'fill', 'run-1', '--dry-run', '--format', 'json'])).toBe(0)
    expect(client.fillRun).toHaveBeenCalledWith('run-1', { dryRun: true })
  })

  it('--dry-run without a run id is a usage error, never a real sweep of a project named "fill"', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    expect(await runCli(['run', 'fill', '--dry-run'])).toBe(1)
    expect(client.triggerRun).not.toHaveBeenCalled()
    expect(client.fillRun).not.toHaveBeenCalled()
  })

  it('--wait finishes when a retry by another client completes the run', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    client.fillRun.mockResolvedValue({ outcome: 'queued', completeness: completeness('partial', fill('ours', 'queued')), fill: fill('ours', 'queued') })
    client.getRunCompleteness
      // Ours ended and someone else's retry is already the latest attempt.
      .mockResolvedValueOnce(completeness('partial', fill('retry', 'running')))
      .mockResolvedValueOnce(completeness('completed', fill('retry', 'completed')))
    const done = fillRun('run-1', { wait: true, format: 'json' })
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(done).resolves.toBeUndefined()
    expect(client.getRunCompleteness).toHaveBeenCalledTimes(2)
  })
})

describe('canonry run completeness', () => {
  it('prints the capture status counts of a run with no plan, and whether a plan run can be filled', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line?: unknown) => { lines.push(String(line)) })
    client.getRunCompleteness.mockResolvedValue({
      ...completeness('completed', null),
      planned: false, expected: 0, executed: 0,
      capture: {
        answers: 30,
        byProvider: [
          { provider: 'gemini', answers: 10, complete: 8, partial: 1, failed: 1, unsupported: 0, notRecorded: 0 },
          { provider: 'openai', answers: 10, complete: 10, partial: 0, failed: 0, unsupported: 0, notRecorded: 0 },
          { provider: 'perplexity', answers: 10, complete: 6, partial: 0, failed: 0, unsupported: 0, notRecorded: 4 },
        ],
      },
    })

    expect(await runCli(['run', 'completeness', 'run-1', '--format', 'text'])).toBe(0)
    expect(client.getRunCompleteness).toHaveBeenCalledWith('run-1')
    expect(lines).toEqual([
      'Run: run-1',
      '  Status:   completed',
      '  Not a measurement-plan run: there are no expected answers to count.',
      '  Cited pages captured, of 30 stored answers:',
      '    gemini: 8 complete, 1 partial, 1 failed',
      '    openai: 10 complete',
      '    perplexity: 6 complete, 4 not recorded',
    ])

    // A plan run says whether its missing answers can be filled in now. One that has them all has nothing to wait for.
    for (const [run, fillable] of [
      [{ ...completeness('partial', null), fillable: true }, 'yes'],
      [completeness('partial', fill('ours', 'running')), 'not right now (a sweep or another fill is running)'],
      [completeness('completed', fill('ours', 'completed')), 'no. Nothing is missing.'],
      // A refusal says more than that.
      [{ ...completeness('completed', null), refusal: { code: 'manifest_unreadable', message: 'Its stored answers do not map to distinct planned slots.' } }, 'no. Its stored answers do not map to distinct planned slots.'],
    ] as const) {
      lines.length = 0
      client.getRunCompleteness.mockResolvedValue(run)
      expect(await runCli(['run', 'completeness', 'run-1', '--format', 'text'])).toBe(0)
      expect(lines).toContain(`  Fillable: ${fillable}`)
    }
  })
})
