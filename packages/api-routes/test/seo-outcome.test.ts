import { describe, expect, it } from 'vitest'
import { featureCompletedPropertiesSchema, seoBudgetExhausted, seoEstimateUnusable } from '@canonry/canonry-contracts'
import { buildSeoOutcome, claimSeoOutcome, resetSeoOutcomeClaimsForTest, seoFailureReason, type SeoOutcomeInput, type SeoOutcomeTask } from '../src/seo-outcome.js'

const now = '2026-10-22T12:00:00.000Z'

function task(overrides: Partial<SeoOutcomeTask> & Pick<SeoOutcomeTask, 'id' | 'status'>): SeoOutcomeTask {
  return { retryOf: null, actualMicros: null, receipts: [], ...overrides }
}

function build(input: SeoOutcomeInput) {
  const outcome = buildSeoOutcome(input)
  if (outcome) expect(featureCompletedPropertiesSchema.safeParse(outcome).success, JSON.stringify(outcome)).toBe(true)
  return outcome
}

describe('buildSeoOutcome', () => {
  it('reports nothing for non-terminal jobs', () => {
    for (const status of ['queued', 'running', 'reconciliation-required'] as const) {
      expect(build({ job: { status, createdAt: now }, tasks: [], run: { trigger: 'manual' } })).toBeNull()
    }
  })

  it('maps terminal statuses, manual triggers, counts and duration from job rows', () => {
    const outcome = build({
      job: { status: 'completed', createdAt: now, startedAt: '2026-10-22T12:00:00.000Z', finishedAt: '2026-10-22T12:00:15.000Z' },
      tasks: [
        task({ id: 'a', status: 'completed', actualMicros: 100 }),
        task({ id: 'b', status: 'completed', actualMicros: null }),
      ],
      run: { trigger: 'manual' },
    })
    expect(outcome).toEqual({
      feature: 'seo',
      operation: 'sync',
      status: 'succeeded',
      trigger: 'manual',
      durationBucket: '10s_to_1m',
      counts: { targets: 2, costMicros: 100 },
    })
  })

  it('maps cancelled jobs to a user cancellation and scheduled runs to the system surface', () => {
    const outcome = build({
      job: { status: 'cancelled', createdAt: now, finishedAt: now },
      tasks: [task({ id: 'a', status: 'cancelled' })],
      run: { trigger: 'scheduled' },
    })
    expect(outcome).toMatchObject({
      feature: 'seo',
      operation: 'sync',
      status: 'cancelled',
      trigger: 'scheduled',
      surface: 'system',
      reasonCode: 'CANCELLED_BY_USER',
      counts: { targets: 1 },
    })
    expect(outcome?.counts).not.toHaveProperty('costMicros')
  })

  it('omits the trigger for run triggers outside manual and scheduled', () => {
    const outcome = build({
      job: { status: 'completed', createdAt: now },
      tasks: [task({ id: 'a', status: 'completed' })],
      run: { trigger: 'config-apply' },
    })
    expect(outcome).not.toHaveProperty('trigger')
    expect(outcome).not.toHaveProperty('surface')
    expect(outcome).not.toHaveProperty('durationBucket')
  })

  it.each([
    [401, 'INVALID_CREDENTIALS'],
    [403, 'PERMISSION_MISSING'],
    [429, 'RATE_LIMITED'],
    [500, 'HTTP_5XX'],
    [503, 'HTTP_5XX'],
    [400, 'HTTP_4XX'],
    [404, 'HTTP_4XX'],
    [402, 'BILLING'],
    [40100, 'INVALID_CREDENTIALS'],
    [40104, 'INVALID_CREDENTIALS'],
    [40200, 'BILLING'],
    [40202, 'RATE_LIMITED'],
    [40207, 'PERMISSION_MISSING'],
    [40501, 'VALIDATION'],
    [40502, 'VALIDATION'],
    [40503, 'VALIDATION'],
    [40506, 'VALIDATION'],
    [20000, 'UNKNOWN'],
    [null, 'UNKNOWN'],
  ] as const)('maps failed task receipt status %s to %s', (statusCode, reasonCode) => {
    for (const status of ['failed', 'partial'] as const) {
      const outcome = build({
        job: { status, createdAt: now },
        tasks: [
          task({ id: 'failed', status: 'failed', receipts: [{ statusCode }], actualMicros: 25 }),
          ...(status === 'partial' ? [task({ id: 'ok', status: 'completed' })] : []),
        ],
        run: { trigger: 'manual' },
      })
      expect(outcome).toMatchObject({
        status,
        reasonCode,
        counts: { targets: status === 'partial' ? 2 : 1, failures: 1, costMicros: 25 },
      })
    }
  })

  it('uses currentSeoTasks so a retry replaces its first attempt without double counting', () => {
    const replaced = build({
      job: { status: 'completed', createdAt: now },
      tasks: [
        task({ id: 'first', status: 'failed', receipts: [{ statusCode: 429 }], actualMicros: 10 }),
        task({ id: 'retry', status: 'completed', retryOf: 'first', actualMicros: 20 }),
      ],
      run: { trigger: 'manual' },
    })
    expect(replaced).toMatchObject({ status: 'succeeded', counts: { targets: 1, costMicros: 30 } })
    expect(replaced).not.toHaveProperty('reasonCode')

    const cancelledRetry = build({
      job: { status: 'failed', createdAt: now },
      tasks: [
        task({ id: 'first', status: 'failed', receipts: [{ statusCode: 403 }] }),
        task({ id: 'retry', status: 'cancelled', retryOf: 'first' }),
      ],
      run: { trigger: 'manual' },
    })
    expect(cancelledRetry).toMatchObject({
      status: 'failed',
      reasonCode: 'PERMISSION_MISSING',
      counts: { targets: 1, failures: 1 },
    })
  })

  it('reports zero targets without inventing failure or cost counts', () => {
    const outcome = build({
      job: { status: 'completed', createdAt: now },
      tasks: [],
    })
    expect(outcome).toMatchObject({ status: 'succeeded', counts: { targets: 0 } })
    expect(outcome?.counts).not.toHaveProperty('failures')
    expect(outcome?.counts).not.toHaveProperty('costMicros')
  })
})

describe('internal cancellation and claim behavior', () => {
  it('uses an explicit override for policy cancellations instead of blaming the user', () => {
    const outcome = build({
      job: { status: 'cancelled', cancelRequested: true, createdAt: now },
      tasks: [task({ id: 'a', status: 'cancelled' })],
      run: { trigger: 'scheduled' },
      reasonOverride: 'QUOTA_EXCEEDED',
    })
    expect(outcome).toMatchObject({
      status: 'cancelled',
      reasonCode: 'QUOTA_EXCEEDED',
      trigger: 'scheduled',
      surface: 'system',
    })
  })

  it('reports a cancelled job whose reconciled task failed as failed', () => {
    const outcome = build({
      job: { status: 'cancelled', cancelRequested: true, createdAt: now },
      tasks: [task({ id: 'a', status: 'failed', actualMicros: 25, receipts: [{ statusCode: 40100 }] })],
      run: { trigger: 'manual' },
    })
    expect(outcome).toMatchObject({
      status: 'failed',
      reasonCode: 'INVALID_CREDENTIALS',
      counts: { targets: 1, failures: 1, costMicros: 25 },
    })
  })

  it('does not blame the user when a reconciled partial refresh stops on an uncertain charge', () => {
    const outcome = build({
      job: { status: 'partial', cancelRequested: true, createdAt: now },
      tasks: [
        task({ id: 'a', status: 'completed' }),
        task({ id: 'b', status: 'partial', actualMicros: 10, reconciliation: { actualCostMicros: 10, remoteTaskId: 'r', outcome: 'completed', note: 'verified' } }),
      ],
      run: { trigger: 'scheduled' },
    })
    expect(outcome).toMatchObject({ status: 'partial', reasonCode: 'UNKNOWN', trigger: 'scheduled', surface: 'system' })
  })

  it('keeps a user-cancelled partial refresh as cancelled by user', () => {
    const outcome = build({
      job: { status: 'partial', cancelRequested: true, createdAt: now },
      tasks: [task({ id: 'a', status: 'completed' }), task({ id: 'b', status: 'cancelled' })],
      run: { trigger: 'manual' },
    })
    expect(outcome).toMatchObject({ status: 'partial', reasonCode: 'CANCELLED_BY_USER' })
  })

  it('claims one outcome per job across route and runtime emitters', () => {
    resetSeoOutcomeClaimsForTest()
    expect(claimSeoOutcome('job-one')).toBe(true)
    expect(claimSeoOutcome('job-one')).toBe(false)
    expect(claimSeoOutcome('job-two')).toBe(true)
    resetSeoOutcomeClaimsForTest()
    expect(claimSeoOutcome('job-one')).toBe(true)
  })
})

describe('seoFailureReason', () => {
  it('maps known SEO refusals and leaves other errors to the default classifier', () => {
    expect(seoFailureReason(seoBudgetExhausted({ scope: 'account-day:acct', period: '2026-10-22' }))).toBe('QUOTA_EXCEEDED')
    expect(seoFailureReason(seoEstimateUnusable())).toBe('VALIDATION')
    expect(seoFailureReason(new Error('unexpected'))).toBeUndefined()
  })
})
