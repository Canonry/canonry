import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  seoBudgetExhausted,
  seoBudgetLimitOfScope,
  seoBudgetResetsAt,
  seoNothingToFetch,
  seoPlanRevisionStale,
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

  it('a budget refusal names the spent budget, who shares it and when it resets', () => {
    const daily = seoBudgetExhausted({ scope: 'account-day:acct', period: '2026-11-02' })
    const remediation = 'Contact the host operator to raise it, or wait for it to reset at 2026-11-03T00:00:00.000Z.'
    expect(daily.message).toBe(`SEO refreshes have used up the SEO funding account's daily budget, which every project on this funding account shares. ${remediation}`)
    expect(daily.details).toEqual({ reason: 'seo-budget-exhausted', limit: 'account-day', period: '2026-11-02', resetsAt: '2026-11-03T00:00:00.000Z', remediation })

    const monthly = seoBudgetExhausted({ scope: 'account-month:acct', period: '2026-12' })
    expect(monthly.message).toMatch(/account's monthly budget, .*reset at 2027-01-01T00:00:00\.000Z\.$/)

    const project = seoBudgetExhausted({ scope: 'project-month:project-1', period: '2026-11' })
    expect(project.message).toMatch(/^SEO refreshes have used up this project's monthly SEO budget\. /)
    expect(project.message).not.toContain('shares')
    expect(project.details).toMatchObject({ limit: 'project-month', resetsAt: '2026-12-01T00:00:00.000Z' })
  })

  it('a budget it cannot place still says what to do', () => {
    const error = seoBudgetExhausted({ scope: 'unknown:x', period: 'later' })
    expect(error.message).toBe('SEO refreshes have used up an SEO budget. Contact the host operator to raise it, or wait for it to reset.')
    expect(error.details).toMatchObject({ limit: null })
    expect(error.details).not.toHaveProperty('resetsAt')
  })

  const everyRefusal = () => [
    seoBudgetExhausted({ scope: 'account-day:acct', period: '2026-11-02' }),
    seoBudgetExhausted({ scope: 'account-month:acct', period: '2026-11' }),
    seoBudgetExhausted({ scope: 'project-month:p', period: '2026-11' }),
    seoBudgetExhausted({ scope: 'unknown:x', period: 'later' }),
    seoNothingToFetch(),
    seoPlanRevisionStale(1, 2),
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
      const command = remediation.indexOf('canonry ')
      if (command >= 0) expect(command).toBeGreaterThan(remediation.search(/ From the CLI: /))
      expect(error.message.endsWith(remediation)).toBe(true)
    }
  })

  it('names the profile problems that are not limits', () => {
    expect(seoNothingToFetch()).toMatchObject({ code: 'VALIDATION_ERROR', details: { reason: 'seo-nothing-to-fetch' } })
    expect(seoNothingToFetch().message).toBe(`This SEO profile plans no provider requests: it has no targets, keywords or market searches to fetch. Edit the profile to add some. From the CLI: ${PROFILE_SET}.`)
  })

  it('a stale plan revision names both revisions and the revision to save with', () => {
    expect(seoPlanRevisionStale(2, 5).message).toBe(`This SEO profile is pinned to Advanced Measurement revision 2, but revision 5 is active. Edit the profile and save it again to use revision 5. From the CLI: set scope.expectedPlanRevision to 5 and run ${PROFILE_SET}.`)
    expect(seoPlanRevisionStale(null, 3).message).toMatch(/^This SEO profile names no Advanced Measurement revision, but revision 3 is active\. Edit the profile and save it again to use revision 3\. /)
    expect(seoPlanRevisionStale(null, 3).details).toMatchObject({ reason: 'seo-plan-revision-stale', pinnedPlanRevision: null, activePlanRevision: 3 })
  })
})
