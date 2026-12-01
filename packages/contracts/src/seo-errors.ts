import { validationError, type AppError } from './errors.js'

/**
 * WHY AN SEO REFRESH WAS REFUSED, AND WHAT TO DO.
 *
 * One message used to cover every host limit ("SEO refresh is unavailable
 * under the current policy"), so an agent could not tell a per-run cost cap
 * from a spent budget, and a scheduled refresh stored a reason that named
 * nothing. Each refusal now names the limit, its config key and the next
 * step, in the message (CLI text output prints only the message) and in
 * `details.reason` / `details.remediation`.
 *
 * The amounts stay out: financial policy never appears in customer API, CLI,
 * MCP, browser or Aero responses (docs/seo-data.md). The codes stay
 * `VALIDATION_ERROR` so nothing that branches on them changes.
 */

/** A host budget one SEO admission reserves against. */
export type SeoBudgetLimit = 'account-day' | 'account-month' | 'project-month'

/** The host config key behind each SEO limit. */
export const SEO_POLICY_KEYS = {
  'run-cost-cap': 'seo.policy.maxRunCostMicros',
  'account-day': 'seo.policy.accountDailyLimitMicros',
  'account-month': 'seo.policy.accountMonthlyLimitMicros',
  'project-month': 'seo.policy.projectMonthlyLimitMicros',
} as const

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

/** The profile's estimated cost is over the per-run cap: it can be neither saved nor refreshed as it is. */
export function seoRunCostCapExceeded(taskCount: number): AppError {
  const policyKey = SEO_POLICY_KEYS['run-cost-cap']
  return seoRefusal(
    `This SEO profile's estimated cost (${taskCount} provider ${taskCount === 1 ? 'request' : 'requests'}) is over the host's per-run cost cap.`,
    `Narrow it (fewer targets, keywords or market searches, or a lower limit or depth) and save it again with \`canonry seo profile set\`, or ask the host operator to raise ${policyKey}.`,
    { reason: 'seo-run-cost-cap', limit: 'run-cost-cap', policyKey, taskCount },
  )
}

/**
 * A host budget has no room for this refresh. Refreshes still queued or
 * awaiting reconciliation hold their estimate against it, including holds
 * from earlier periods, so waiting for the reset frees only what was spent.
 */
export function seoBudgetExhausted(bucket: { scope: string; period: string }): AppError {
  const limit = seoBudgetLimitOfScope(bucket.scope)
  const policyKey = limit ? SEO_POLICY_KEYS[limit] : null
  const resetsAt = seoBudgetResetsAt(bucket.period)
  const what = limit === 'project-month'
    ? "This project's monthly SEO budget is used up."
    : limit
      ? `The SEO funding account's ${limit === 'account-day' ? 'daily' : 'monthly'} budget is used up. Every project on this funding account shares it.`
      : 'An SEO budget this refresh reserves against is used up.'
  return seoRefusal(
    `${what} Refreshes still queued or awaiting reconciliation count against it.`,
    `${resetsAt ? `It resets at ${resetsAt}. Wait until then, ` : 'Wait for the budget to reset, '}cancel a queued refresh (\`canonry seo runs <project>\`, then \`canonry seo run cancel <project> <run-id>\`), or ask the host operator to raise ${policyKey ?? 'the SEO budget in the host config'}.`,
    { reason: 'seo-budget-exhausted', limit, policyKey, period: bucket.period, ...(resetsAt ? { resetsAt } : {}) },
  )
}

/** The profile plans no provider request at all, so there is nothing to price or fetch. */
export function seoNothingToFetch(): AppError {
  return seoRefusal(
    'This SEO profile plans no provider requests: it has no targets, keywords or market searches to fetch.',
    'Add some and save it again with `canonry seo profile set`.',
    { reason: 'seo-nothing-to-fetch' },
  )
}

/** The provider's estimate cannot be checked against the host limits (not a positive whole amount). */
export function seoEstimateUnusable(): AppError {
  return seoRefusal(
    'The SEO provider gave no usable cost estimate for this profile, so it cannot be checked against the host limits.',
    "Check the profile's inputs against the connection's capabilities (`canonry seo context <project>`), or ask the host operator to check the SEO connection.",
    { reason: 'seo-estimate-unusable' },
  )
}

/** The profile names an Advanced Measurement revision that is no longer the active one. */
export function seoPlanRevisionStale(pinned: number | null, active: number): AppError {
  return seoRefusal(
    pinned === null
      ? `This SEO profile names no Advanced Measurement revision, but revision ${active} is active.`
      : `This SEO profile is pinned to Advanced Measurement revision ${pinned}, but revision ${active} is active.`,
    `Set scope.expectedPlanRevision to ${active} and save it again with \`canonry seo profile set <project> <profile-id> --file <json>\`.`,
    { reason: 'seo-plan-revision-stale', pinnedPlanRevision: pinned, activePlanRevision: active },
  )
}

/**
 * New refreshes on a funding account wait while one of its earlier requests
 * ended with no confirmed result. Only a host operator can settle it. Another
 * project's run and task ids are not the caller's to see, so they are named
 * only when the blocked refresh is this project's own.
 */
export function seoReconciliationRequired(blocking: { sameProject: boolean; runId?: string | null; taskId?: string | null }): AppError {
  // A deleted run leaves the refresh without a run id; it is still this project's.
  const runId = blocking.sameProject ? blocking.runId ?? null : null
  const taskId = blocking.sameProject ? blocking.taskId ?? null : null
  const which = !blocking.sameProject
    ? 'a refresh on another project that shares this SEO funding account'
    : runId ? `refresh ${runId} on this project` : 'a refresh on this project'
  const task = taskId ?? '<task-id>'
  return seoRefusal(
    `New SEO refreshes are blocked: ${which} ended without a confirmed result and needs reconciliation.`,
    `A host operator must reconcile it: \`canonry seo operator task ${task}\`, then \`canonry seo operator reconcile ${task} --file <receipt>\`.`,
    { reason: 'seo-reconciliation-required', sameProject: blocking.sameProject, ...(runId ? { runId } : {}), ...(taskId ? { taskId } : {}) },
  )
}
