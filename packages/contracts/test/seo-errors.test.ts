import fc from 'fast-check'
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
  it('resets at the first UTC midnight outside a daily or monthly period', () => {
    const day = fc.integer({ min: 11_000, max: 40_000 }).map(n => new Date(n * 86_400_000).toISOString().slice(0, 10))
    fc.assert(fc.property(day, date => {
      const month = date.slice(0, 7)
      const midnight = Date.parse(`${date}T00:00:00.000Z`)
      expect(seoBudgetResetsAt(date)).toBe(new Date(midnight + 86_400_000).toISOString())
      const nextMonth = seoBudgetResetsAt(month)!
      expect(nextMonth).toMatch(/-01T00:00:00\.000Z$/)
      expect(new Date(Date.parse(nextMonth) - 1).toISOString().slice(0, 7)).toBe(month)
    }), {
      seed: 2028, numRuns: 20,
      examples: [['2026-11-02'], ['2026-11-30'], ['2026-12-31'], ['2026-02-28'], ['2028-02-28']],
    })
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
  const PROFILE_SET = '`canonry seo profile set <project> <profile-id> --file <profile.json>`'

  it('the per-run cap names the cap and the request count, then Edit profile, then the CLI', () => {
    const error = seoRunCostCapExceeded(13)
    expect(error.code).toBe('VALIDATION_ERROR')
    const remediation = `Edit the profile to narrow it (fewer targets, keywords or market searches, or a lower limit or depth), or contact the host operator to raise the cap. From the CLI: ${PROFILE_SET}.`
    expect(error.message).toBe(`This SEO profile's estimated cost (13 provider requests) is over the host's per-run cost cap. ${remediation}`)
    expect(error.details).toEqual({ reason: 'seo-run-cost-cap', limit: 'run-cost-cap', taskCount: 13, remediation })
    expect(seoRunCostCapExceeded(1).message).toMatch(/^This SEO profile's estimated cost \(1 provider request\) /)
  })

  it('a budget refusal says this refresh is more than is left, since a smaller one may still fit', () => {
    const daily = seoBudgetExhausted({ scope: 'account-day:acct', period: '2026-11-02' })
    const remediation = 'Edit the profile to narrow it (a smaller refresh may still fit), wait for the budget to reset at 2026-11-03T00:00:00.000Z, cancel a queued refresh, or contact the host operator. From the CLI: `canonry seo runs <project>`, then `canonry seo run cancel <project> <run-id>`.'
    expect(daily.message).toBe(`This refresh's estimated cost is more than is left of the SEO funding account's daily budget, which every project on this funding account shares. Refreshes still queued or awaiting reconciliation count against it. ${remediation}`)
    expect(daily.details).toEqual({ reason: 'seo-budget-exhausted', limit: 'account-day', period: '2026-11-02', resetsAt: '2026-11-03T00:00:00.000Z', remediation })
    expect(daily.message).not.toMatch(/used up/)

    const monthly = seoBudgetExhausted({ scope: 'account-month:acct', period: '2026-12' })
    expect(monthly.message).toMatch(/^This refresh's estimated cost is more than is left of the SEO funding account's monthly budget, which every project on this funding account shares\. .*reset at 2027-01-01T00:00:00\.000Z, /)

    const project = seoBudgetExhausted({ scope: 'project-month:project-1', period: '2026-11' })
    expect(project.message).toMatch(/^This refresh's estimated cost is more than is left of this project's monthly SEO budget\. Refreshes still queued /)
    expect(project.message).not.toContain('shares')
    expect(project.details).toMatchObject({ limit: 'project-month', resetsAt: '2026-12-01T00:00:00.000Z' })
  })

  it('a budget it cannot place still says what to do', () => {
    const error = seoBudgetExhausted({ scope: 'unknown:x', period: 'later' })
    expect(error.message).toBe("This refresh's estimated cost is more than is left of an SEO budget it reserves against. Refreshes still queued or awaiting reconciliation count against it. Edit the profile to narrow it (a smaller refresh may still fit), wait for the budget to reset, cancel a queued refresh, or contact the host operator. From the CLI: `canonry seo runs <project>`, then `canonry seo run cancel <project> <run-id>`.")
    expect(error.details).toMatchObject({ limit: null })
    expect(error.details).not.toHaveProperty('resetsAt')
  })

  const everyRefusal = () => [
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

  it('no refusal carries an amount or a host config key', () => {
    for (const error of everyRefusal()) {
      const body = JSON.stringify(error.toJSON())
      expect(body).not.toMatch(/\$|USD|micro ?(usd|dollars)|"(spent|reserved|limit)Micros"/i)
      expect(body).not.toMatch(/seo\.policy|Micros|policyKey|config\.yaml/)
    }
  })

  it('every next step leads with what to do in the dashboard, and the CLI follows', () => {
    for (const error of everyRefusal()) {
      const remediation = (error.details as { remediation: string }).remediation
      expect(remediation).toMatch(/^(Edit the profile|Contact the host operator)/)
      expect(remediation.indexOf('canonry ')).toBeGreaterThan(remediation.search(/ From the CLI: | Host operators: /))
      expect(error.message.endsWith(remediation)).toBe(true)
    }
  })

  it('names the profile problems that are not limits', () => {
    expect(seoNothingToFetch()).toMatchObject({ code: 'VALIDATION_ERROR', details: { reason: 'seo-nothing-to-fetch' } })
    expect(seoNothingToFetch().message).toBe(`This SEO profile plans no provider requests: it has no targets, keywords or market searches to fetch. Edit the profile to add some. From the CLI: ${PROFILE_SET}.`)
    expect(seoEstimateUnusable().message).toBe('The SEO provider gave no usable cost estimate for this profile, so it cannot be checked against the host limits. Edit the profile to check its inputs against what the connection supports, or contact the host operator to check the SEO connection. From the CLI: `canonry seo context <project>` lists what each connection supports.')
  })

  it('a stale plan revision names both revisions and the revision to save with', () => {
    expect(seoPlanRevisionStale(2, 5).message).toBe(`This SEO profile is pinned to Advanced Measurement revision 2, but revision 5 is active. Edit the profile and save it again to use revision 5. From the CLI: set scope.expectedPlanRevision to 5 and run ${PROFILE_SET}.`)
    expect(seoPlanRevisionStale(null, 3).message).toMatch(/^This SEO profile names no Advanced Measurement revision, but revision 3 is active\. Edit the profile and save it again to use revision 3\. /)
    expect(seoPlanRevisionStale(null, 3).details).toMatchObject({ reason: 'seo-plan-revision-stale', pinnedPlanRevision: null, activePlanRevision: 3 })
  })

  it('a reconciliation block says only that the funding account needs operator verification; ids are this project\'s alone', () => {
    const own = seoReconciliationRequired({ sameProject: true, runId: 'run-1', taskId: 'task-1' })
    expect(own.message).toBe('New SEO refreshes are paused: a refresh on this funding account needs operator verification. Contact the host operator. Host operators: `canonry seo operator task task-1`, then `canonry seo operator reconcile task-1 --file <receipt>`.')
    expect(own.details).toMatchObject({ reason: 'seo-reconciliation-required', sameProject: true, runId: 'run-1', taskId: 'task-1' })

    // A run deleted from history leaves no run id, and the refresh is still this project's.
    const deleted = seoReconciliationRequired({ sameProject: true, runId: null, taskId: 'task-2' })
    expect(deleted.message).toBe('New SEO refreshes are paused: a refresh on this funding account needs operator verification. Contact the host operator. Host operators: `canonry seo operator task task-2`, then `canonry seo operator reconcile task-2 --file <receipt>`.')
    expect(deleted.details).toMatchObject({ sameProject: true, taskId: 'task-2' })
    expect(deleted.details).not.toHaveProperty('runId')

    // Another project's refresh reads the same, with no ids at all.
    const other = seoReconciliationRequired({ sameProject: false, runId: 'run-9', taskId: 'task-9' })
    expect(other.message).not.toMatch(/run-9|task-9|another project/)
    expect(other.details).toEqual({ reason: 'seo-reconciliation-required', sameProject: false, remediation: 'Contact the host operator. Host operators: `canonry seo operator task <task-id>`, then `canonry seo operator reconcile <task-id> --file <receipt>`.' })
  })
})
