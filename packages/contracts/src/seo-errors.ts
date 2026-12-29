import { validationError, type AppError } from './errors.js'

/**
 * WHY AN SEO REFRESH WAS REFUSED, AND WHAT TO DO.
 *
 * One message used to cover every host limit ("SEO refresh is unavailable
 * under the current policy"), so an agent could not tell a per-run cost cap
 * from a spent budget, and a scheduled refresh stored a reason that named
 * nothing. Each refusal now names the limit and the next step, in the
 * message (CLI text output prints only the message) and in
 * `details.reason` / `details.remediation`. The dashboard shows these
 * messages too, so the next step leads with the dashboard action (Edit
 * profile, Contact the host operator) and the CLI command follows.
 *
 * Amounts and config key names stay out: financial policy never appears in
 * customer API, CLI, MCP, browser or Aero responses (docs/seo-data.md), so a
 * refusal says which limit, never what it is set to or where. The codes stay
 * `VALIDATION_ERROR` so nothing that branches on them changes.
 */

/** A host budget that SEO spending counts against. */
export type SeoBudgetLimit = 'account-day' | 'account-month' | 'project-month'

/** The budget a stored bucket scope (`account-day:<account>`, `project-month:<project>`) belongs to. */
export function seoBudgetLimitOfScope(scope: string): SeoBudgetLimit | null {
  const prefix = scope.slice(0, scope.indexOf(':'))
  return prefix === 'account-day' || prefix === 'account-month' || prefix === 'project-month' ? prefix : null
}

/**
 * When a budget period ends, as an ISO instant: the next UTC midnight for a
 * day (`YYYY-MM-DD`), the first of the next UTC month for a month
 * (`YYYY-MM`). Null for a period in neither form.
 */
export function seoBudgetResetsAt(period: string): string | null {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(period)
  if (day) return new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]) + 1)).toISOString()
  const month = /^(\d{4})-(\d{2})$/.exec(period)
  if (month) return new Date(Date.UTC(Number(month[1]), Number(month[2]), 1)).toISOString()
  return null
}

function seoRefusal(message: string, remediation: string, details: Record<string, unknown>): AppError {
  return validationError(`${message} ${remediation}`, { ...details, remediation })
}

/** The CLI path to save an edited profile, the second way through for the dashboard's Edit profile. */
const PROFILE_SET_COMMAND = '`canonry seo profile set <project> <profile-id> --file <profile.json>`'

/** What earlier refreshes really cost has reached a host budget, so no new one starts until it resets. */
export function seoBudgetExhausted(bucket: { scope: string; period: string }): AppError {
  const limit = seoBudgetLimitOfScope(bucket.scope)
  const resetsAt = seoBudgetResetsAt(bucket.period)
  const budget = limit === 'project-month'
    ? "this project's monthly SEO budget"
    : limit
      ? `the SEO funding account's ${limit === 'account-day' ? 'daily' : 'monthly'} budget, which every project on this funding account shares`
      : 'an SEO budget'
  return seoRefusal(
    `SEO refreshes have used up ${budget}.`,
    `Contact the host operator to raise it, or ${resetsAt ? `wait for it to reset at ${resetsAt}` : 'wait for it to reset'}.`,
    { reason: 'seo-budget-exhausted', limit, period: bucket.period, ...(resetsAt ? { resetsAt } : {}) },
  )
}

/** The profile plans no provider request at all, so there is nothing to fetch. */
export function seoNothingToFetch(): AppError {
  return seoRefusal(
    'This SEO profile plans no provider requests: it has no targets, keywords or market searches to fetch.',
    `Edit the profile to add some. From the CLI: ${PROFILE_SET_COMMAND}.`,
    { reason: 'seo-nothing-to-fetch' },
  )
}

/** The profile names an Advanced Measurement revision that is no longer the active one. */
export function seoPlanRevisionStale(pinned: number | null, active: number): AppError {
  return seoRefusal(
    pinned === null
      ? `This SEO profile names no Advanced Measurement revision, but revision ${active} is active.`
      : `This SEO profile is pinned to Advanced Measurement revision ${pinned}, but revision ${active} is active.`,
    `Edit the profile and save it again to use revision ${active}. From the CLI: set scope.expectedPlanRevision to ${active} and run ${PROFILE_SET_COMMAND}.`,
    { reason: 'seo-plan-revision-stale', pinnedPlanRevision: pinned, activePlanRevision: active },
  )
}
