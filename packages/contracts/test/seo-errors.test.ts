import { describe, expect, it } from 'vitest'
import {
  seoBudgetExhausted,
  seoBudgetLimitOfScope,
  seoBudgetResetsAt,
  seoEstimateUnusable,
  seoNothingToFetch,
  seoPlanRevisionStale,
  seoReconciliationRequired,
  seoRunCostCapExceeded,
} from '../src/seo-errors.js'

// Each SEO refusal names the limit behind it and the next step, never an
// amount or a config key: financial policy stays out of customer responses
// (docs/seo-data.md).

describe('seoBudgetResetsAt', () => {
  it.each([
    ['2026-11-02', '2026-11-03T00:00:00.000Z'],
    ['2026-11-30', '2026-12-01T00:00:00.000Z'],
    ['2026-12-31', '2027-01-01T00:00:00.000Z'],
    ['2026-02-28', '2026-03-01T00:00:00.000Z'],
    ['2028-02-28', '2028-02-29T00:00:00.000Z'],
    ['2026-11', '2026-12-01T00:00:00.000Z'],
    ['2026-12', '2027-01-01T00:00:00.000Z'],
  ])('a period of %s resets at %s (UTC)', (period, resetsAt) => {
    expect(seoBudgetResetsAt(period)).toBe(resetsAt)
  })

  it.each(['', '2026', '2026-1', 'yesterday'])('has no reset for %j', period => {
    expect(seoBudgetResetsAt(period)).toBeNull()
  })
})

describe('seoBudgetLimitOfScope', () => {
  it.each([
    ['account-day:acct', 'account-day'],
    ['account-month:acct', 'account-month'],
    ['project-month:project-1', 'project-month'],
    ['run:acct', null],
    ['account-day', null],
  ] as const)('%s belongs to %s', (scope, limit) => {
    expect(seoBudgetLimitOfScope(scope)).toBe(limit)
  })
})

describe('SEO refusals', () => {
  it('the per-run cap names the cap, the request count and the two ways through', () => {
    const error = seoRunCostCapExceeded(13)
    expect(error.code).toBe('VALIDATION_ERROR')
    expect(error.message).toBe("This SEO profile's estimated cost (13 provider requests) is over the host's per-run cost cap. Narrow it (fewer targets, keywords or market searches, or a lower limit or depth) and save it again with `canonry seo profile set`, or ask the host operator to raise the cap.")
    expect(error.details).toEqual({
      reason: 'seo-run-cost-cap',
      limit: 'run-cost-cap',
      taskCount: 13,
      remediation: 'Narrow it (fewer targets, keywords or market searches, or a lower limit or depth) and save it again with `canonry seo profile set`, or ask the host operator to raise the cap.',
    })
    expect(seoRunCostCapExceeded(1).message).toMatch(/^This SEO profile's estimated cost \(1 provider request\) /)
  })

  it('each budget names itself, who shares it and when it resets', () => {
    const daily = seoBudgetExhausted({ scope: 'account-day:acct', period: '2026-11-02' })
    expect(daily.message).toBe("The SEO funding account's daily budget is used up. Every project on this funding account shares it. Refreshes still queued or awaiting reconciliation count against it. It resets at 2026-11-03T00:00:00.000Z. Wait until then, cancel a queued refresh (`canonry seo runs <project>`, then `canonry seo run cancel <project> <run-id>`), or ask the host operator to raise this budget.")
    expect(daily.details).toEqual({ reason: 'seo-budget-exhausted', limit: 'account-day', period: '2026-11-02', resetsAt: '2026-11-03T00:00:00.000Z', remediation: expect.stringMatching(/^It resets at 2026-11-03T00:00:00\.000Z\. /) })

    const monthly = seoBudgetExhausted({ scope: 'account-month:acct', period: '2026-12' })
    expect(monthly.message).toMatch(/^The SEO funding account's monthly budget is used up\. Every project on this funding account shares it\. .* It resets at 2027-01-01T00:00:00\.000Z\. .*raise this budget\.$/)

    const project = seoBudgetExhausted({ scope: 'project-month:project-1', period: '2026-11' })
    expect(project.message).toMatch(/^This project's monthly SEO budget is used up\. Refreshes still queued /)
    expect(project.message).not.toContain('shares it')
    expect(project.details).toMatchObject({ limit: 'project-month', resetsAt: '2026-12-01T00:00:00.000Z' })
  })

  it('a budget it cannot place still says what to do', () => {
    const error = seoBudgetExhausted({ scope: 'unknown:x', period: 'later' })
    expect(error.message).toBe('An SEO budget this refresh reserves against is used up. Refreshes still queued or awaiting reconciliation count against it. Wait for the budget to reset, cancel a queued refresh (`canonry seo runs <project>`, then `canonry seo run cancel <project> <run-id>`), or ask the host operator to raise this budget.')
    expect(error.details).toMatchObject({ limit: null })
    expect(error.details).not.toHaveProperty('resetsAt')
  })

  it('no refusal carries an amount or a host config key', () => {
    const errors = [
      seoRunCostCapExceeded(2),
      seoBudgetExhausted({ scope: 'account-day:acct', period: '2026-11-02' }),
      seoBudgetExhausted({ scope: 'account-month:acct', period: '2026-11' }),
      seoBudgetExhausted({ scope: 'project-month:p', period: '2026-11' }),
      seoBudgetExhausted({ scope: 'unknown:x', period: 'later' }),
      seoNothingToFetch(),
      seoEstimateUnusable(),
      seoPlanRevisionStale(1, 2),
      seoReconciliationRequired({ sameProject: true, runId: 'run-1', taskId: 'task-1' }),
      seoReconciliationRequired({ sameProject: false }),
    ]
    for (const error of errors) {
      const body = JSON.stringify(error.toJSON())
      expect(body).not.toMatch(/\$|USD|micro ?(usd|dollars)|"(spent|reserved|limit)Micros"/i)
      expect(body).not.toMatch(/seo\.policy|Micros|policyKey|config\.yaml/)
    }
  })

  it('names the profile problems that are not limits', () => {
    expect(seoNothingToFetch()).toMatchObject({ code: 'VALIDATION_ERROR', details: { reason: 'seo-nothing-to-fetch' } })
    expect(seoNothingToFetch().message).toBe('This SEO profile plans no provider requests: it has no targets, keywords or market searches to fetch. Add some and save it again with `canonry seo profile set`.')
    expect(seoEstimateUnusable().message).toBe("The SEO provider gave no usable cost estimate for this profile, so it cannot be checked against the host limits. Check the profile's inputs against the connection's capabilities (`canonry seo context <project>`), or ask the host operator to check the SEO connection.")
  })

  it('a stale plan revision names both revisions and the value to set', () => {
    expect(seoPlanRevisionStale(2, 5).message).toBe('This SEO profile is pinned to Advanced Measurement revision 2, but revision 5 is active. Set scope.expectedPlanRevision to 5 and save it again with `canonry seo profile set <project> <profile-id> --file <json>`.')
    expect(seoPlanRevisionStale(null, 3).message).toMatch(/^This SEO profile names no Advanced Measurement revision, but revision 3 is active\. Set scope\.expectedPlanRevision to 3 /)
    expect(seoPlanRevisionStale(null, 3).details).toMatchObject({ reason: 'seo-plan-revision-stale', pinnedPlanRevision: null, activePlanRevision: 3 })
  })

  it('a reconciliation block names its own run and task, and only says "another project" otherwise', () => {
    const own = seoReconciliationRequired({ sameProject: true, runId: 'run-1', taskId: 'task-1' })
    expect(own.message).toBe('New SEO refreshes are blocked: refresh run-1 on this project ended without a confirmed result and needs reconciliation. A host operator must reconcile it: `canonry seo operator task task-1`, then `canonry seo operator reconcile task-1 --file <receipt>`.')
    expect(own.details).toMatchObject({ reason: 'seo-reconciliation-required', sameProject: true, runId: 'run-1', taskId: 'task-1' })

    // A run deleted from history leaves no run id, and the refresh is still this project's.
    const deleted = seoReconciliationRequired({ sameProject: true, runId: null, taskId: 'task-2' })
    expect(deleted.message).toBe('New SEO refreshes are blocked: a refresh on this project ended without a confirmed result and needs reconciliation. A host operator must reconcile it: `canonry seo operator task task-2`, then `canonry seo operator reconcile task-2 --file <receipt>`.')
    expect(deleted.details).toMatchObject({ sameProject: true, taskId: 'task-2' })
    expect(deleted.details).not.toHaveProperty('runId')

    const other = seoReconciliationRequired({ sameProject: false, runId: 'run-9', taskId: 'task-9' })
    expect(other.message).not.toMatch(/run-9|task-9/)
    expect(other.details).toEqual({ reason: 'seo-reconciliation-required', sameProject: false, remediation: 'A host operator must reconcile it: `canonry seo operator task <task-id>`, then `canonry seo operator reconcile <task-id> --file <receipt>`.' })
  })
})
