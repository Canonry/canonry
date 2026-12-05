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

/** A host budget one SEO admission reserves against. */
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

/** The profile's estimated cost is over the per-run cap: it can be neither saved nor refreshed as it is. */
export function seoRunCostCapExceeded(taskCount: number): AppError {
  return seoRefusal(
    `This SEO profile's estimated cost (${taskCount} provider ${taskCount === 1 ? 'request' : 'requests'}) is over the host's per-run cost cap.`,
    `Edit the profile to narrow it (fewer targets, keywords or market searches, or a lower limit or depth), or contact the host operator to raise the cap. From the CLI: ${PROFILE_SET_COMMAND}.`,
    { reason: 'seo-run-cost-cap', limit: 'run-cost-cap', taskCount },
  )
}

/**
 * A host budget has no room for this refresh. It may still have room for a
 * smaller one, so the refusal says the refresh is too large for what is left,
 * not that the budget is gone. Refreshes still queued or awaiting
 * reconciliation hold their estimate against it, including holds from
 * earlier periods, so waiting for the reset frees only what was spent.
 */
export function seoBudgetExhausted(bucket: { scope: string; period: string }): AppError {
  const limit = seoBudgetLimitOfScope(bucket.scope)
  const resetsAt = seoBudgetResetsAt(bucket.period)
  const budget = limit === 'project-month'
    ? "this project's monthly SEO budget"
    : limit
      ? `the SEO funding account's ${limit === 'account-day' ? 'daily' : 'monthly'} budget, which every project on this funding account shares`
      : 'an SEO budget it reserves against'
  return seoRefusal(
    `This refresh's estimated cost is more than is left of ${budget}. Refreshes still queued or awaiting reconciliation count against it.`,
    `Edit the profile to narrow it (a smaller refresh may still fit), ${resetsAt ? `wait for the budget to reset at ${resetsAt}` : 'wait for the budget to reset'}, cancel a queued refresh, or contact the host operator. From the CLI: \`canonry seo runs <project>\`, then \`canonry seo run cancel <project> <run-id>\`.`,
    { reason: 'seo-budget-exhausted', limit, period: bucket.period, ...(resetsAt ? { resetsAt } : {}) },
  )
}

/** The profile plans no provider request at all, so there is nothing to price or fetch. */
export function seoNothingToFetch(): AppError {
  return seoRefusal(
    'This SEO profile plans no provider requests: it has no targets, keywords or market searches to fetch.',
    `Edit the profile to add some. From the CLI: ${PROFILE_SET_COMMAND}.`,
    { reason: 'seo-nothing-to-fetch' },
  )
}

/** The provider's estimate cannot be checked against the host limits (not a positive whole amount). */
export function seoEstimateUnusable(): AppError {
  return seoRefusal(
    'The SEO provider gave no usable cost estimate for this profile, so it cannot be checked against the host limits.',
    "Edit the profile to check its inputs against what the connection supports, or contact the host operator to check the SEO connection. From the CLI: `canonry seo context <project>` lists what each connection supports.",
    { reason: 'seo-estimate-unusable' },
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

/**
 * New refreshes on a funding account wait while one of its earlier requests
 * ended with no confirmed result, and only a host operator can settle it.
 * The message says no more than that, whichever project the request was
 * for. `details` and the operator command name the run and task only when
 * the request was this project's own; another project's ids are not the
 * caller's to see.
 */
export function seoReconciliationRequired(blocking: { sameProject: boolean; runId?: string | null; taskId?: string | null }): AppError {
  // A deleted run leaves the refresh without a run id; it is still this project's.
  const runId = blocking.sameProject ? blocking.runId ?? null : null
  const taskId = blocking.sameProject ? blocking.taskId ?? null : null
  const task = taskId ?? '<task-id>'
  return seoRefusal(
    'New SEO refreshes are paused: a refresh on this funding account needs operator verification.',
    `Contact the host operator. Host operators: \`canonry seo operator task ${task}\`, then \`canonry seo operator reconcile ${task} --file <receipt>\`.`,
    { reason: 'seo-reconciliation-required', sameProject: blocking.sameProject, ...(runId ? { runId } : {}), ...(taskId ? { taskId } : {}) },
  )
}
