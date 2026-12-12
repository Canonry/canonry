import { createLogger } from './logger.js'
import { asRecord, describeError, formatRunErrorOneLine, inclusiveDayCount, reportMonthsForDoctor, RunKinds, type RunErrorDto, type RunKind } from '@canonry/canonry-contracts'
import { syncRunClaimKey } from '@canonry/canonry-api-routes'

const log = createLogger('DataRefresh')

/**
 * Minimal structural view of the integration-sync calls a data-refresh needs.
 * `ApiClient` satisfies this, and tests can inject a fake without the full client.
 */
export interface DataRefreshClient {
  gscSync(project: string, body?: { days?: number; full?: boolean }): Promise<unknown>
  bingInspectSitemap(project: string, body?: { sitemapUrl?: string }): Promise<unknown>
  /** Bing search performance, crawl stats, sitemaps, site settings and keyword demand. */
  bingSync(project: string): Promise<unknown>
  gaSync(project: string, body?: { days?: number; only?: string }): Promise<unknown>
  triggerGbpSync(
    project: string,
    body?: { locationNames?: string[]; daysOfMetrics?: number; monthsOfKeywords?: number },
  ): Promise<unknown>
  /** OpenAI / ChatGPT Ads — intentionally distinct from Google Ads. */
  triggerAdsSync(project: string): Promise<unknown>
  /** Queues bounded, read-only Google Ads evidence collection. */
  triggerGoogleAdsSync(project: string): Promise<unknown>
  /** Queues bounded, read-only Google Tag Manager evidence collection. */
  triggerGtmSync(project: string): Promise<unknown>
  /** Web analytics providers (Amplitude first): every connected provider, synchronously. */
  webAnalyticsSync(project: string, body?: { provider?: string; days?: number }): Promise<unknown>
  /** Read the exact saved failure from a sync response, scoped to its project and kind. */
  failedRun(project: string, kind: RunKind, runId: string): Promise<FailedRunSummary | null>
}

/** The exact failed run a sync response named: its id, parsed stored error, and creation time. */
export interface FailedRunSummary {
  id: string
  error: RunErrorDto | null
  createdAt: string
}

export interface ScheduledSyncClaims {
  add(key: string): void
  delete(key: string): void
}

/**
 * The GA window a scheduled refresh syncs: the last 30 days, except through
 * UTC day 3, when it reaches back to the first day of the closed month the
 * monthly report is built from. A date inside the latest sync with no GA row
 * then provably had no traffic, instead of reading as unknown.
 */
export function gaRefreshDays(now: Date = new Date()): number {
  const [reportMonth] = reportMonthsForDoctor(undefined, now)
  const reach = inclusiveDayCount(`${reportMonth}-01`, now.toISOString().slice(0, 10)) ?? 0
  return Math.max(30, reach)
}

/**
 * How an integration's sync endpoint finishes. `synchronous` endpoints (GA)
 * fetch and store before they answer, so a resolved call is a completed sync.
 * `queued` endpoints only insert a run row and hand it to a background
 * executor: a resolved call proves the run was accepted, and its real outcome
 * lands later on that run row. The `<integration>.sync.recent-failures` doctor
 * checks grade the run rows of Google Ads, GTM, GBP, GSC and GA. Bing
 * `bing-inspect-sitemap` runs are not graded (`bing-sync` runs are), and OpenAI Ads is covered only
 * by `ads.data.recent-sync`.
 */
type RefreshCompletion = 'synchronous' | 'queued'

/** The run a queued endpoint answered with: a `RunDto` carries `id`, the GBP and OpenAI Ads responses `runId`. */
function queuedRun(result: unknown): { runId: string | null; runStatus: string | null } {
  const record = asRecord(result)
  const runId = record?.runId ?? record?.id
  const runStatus = record?.status
  return {
    runId: typeof runId === 'string' ? runId : null,
    runStatus: typeof runStatus === 'string' ? runStatus : null,
  }
}

/** The server error code on a rejection, if it carries one (`CliError.code` is the server's `AppError` code verbatim). */
function errorCodeOf(reason: unknown): string | null {
  if (reason !== null && typeof reason === 'object' && 'code' in reason) {
    const code = (reason as { code?: unknown }).code
    return typeof code === 'string' ? code : null
  }
  return null
}

/** The HTTP status on a rejection, if it carries one (`CliError.details.httpStatus`, set by `ApiClient.invoke`). */
function httpStatusOf(reason: unknown): number | null {
  if (reason !== null && typeof reason === 'object' && 'details' in reason) {
    const status = (reason as { details?: { httpStatus?: unknown } }).details?.httpStatus
    return typeof status === 'number' ? status : null
  }
  return null
}

/** Whether the endpoint answered with a 5xx: a real server failure, not a refused request or a transport failure. */
function isServerError(reason: unknown): boolean {
  const status = httpStatusOf(reason)
  return status !== null && status >= 500 && status <= 599
}

/** Stored error text for a log line, truncated to 300 characters. */
const MAX_RUN_ERROR_CHARS = 300

function runErrorText(error: RunErrorDto | null): string {
  const text = error ? formatRunErrorOneLine(error) : 'no error was recorded'
  return text.slice(0, MAX_RUN_ERROR_CHARS)
}

/**
 * Read only the saved run named by this response. Missing receipts and failed
 * lookups leave the original error intact; another run never substitutes.
 */
async function failedRunInWindow(
  client: DataRefreshClient,
  projectName: string,
  kind: RunKind,
  reason: unknown,
  startedAt: Date,
  finishedAt: Date,
): Promise<FailedRunSummary | null> {
  const runId = asRecord(asRecord(reason)?.details)?.runId
  if (typeof runId !== 'string' || runId.length === 0) return null
  let run: FailedRunSummary | null
  try {
    run = await client.failedRun(projectName, kind, runId)
  } catch {
    return null
  }
  if (!run) return null
  if (run.createdAt < startedAt.toISOString() || run.createdAt > finishedAt.toISOString()) return null
  return run
}

/**
 * Refresh every data integration for a project in one shot: GSC, Bing (index
 * coverage and the full data sync), GA,
 * GBP, OpenAI / ChatGPT Ads, Google Ads, Google Tag Manager, and every
 * connected web analytics provider.
 *
 * Each integration's sync endpoint owns its own run-row lifecycle and self-gates
 * when that integration isn't connected (a clear error, logged here rather than
 * thrown). Per-integration isolation is via `Promise.allSettled`, so one failure
 * never blocks the others — mirroring the external cron this replaces. This
 * function never rejects: the caller treats it as fire-and-forget.
 *
 * Logs `integration.refreshed` only for a sync that completed before its
 * endpoint answered, `integration.queued` (with the run id) for one that was
 * only accepted, and `integration.refresh-failed` for an endpoint that refused.
 * An endpoint that refuses because the integration was never connected logs
 * `integration.skipped` instead, and a synchronous sync that failed
 * server-side names the run it failed in on its `integration.refresh-failed`
 * line (`runId` plus its stored error, truncated to 300 characters).
 */
export async function refreshAllIntegrations(
  client: DataRefreshClient,
  projectName: string,
  now: Date = new Date(),
  claims?: ScheduledSyncClaims,
): Promise<void> {
  const integrations: Array<{ name: string; kind: RunKind; completion: RefreshCompletion; run: () => Promise<unknown> }> = [
    { name: 'gsc', kind: RunKinds['gsc-sync'], completion: 'queued', run: () => client.gscSync(projectName, {}) },
    { name: 'bing', kind: RunKinds['bing-inspect-sitemap'], completion: 'queued', run: () => client.bingInspectSitemap(projectName, {}) },
    { name: 'bing-sync', kind: RunKinds['bing-sync'], completion: 'queued', run: () => client.bingSync(projectName) },
    { name: 'ga', kind: RunKinds['ga-sync'], completion: 'synchronous', run: () => client.gaSync(projectName, { days: gaRefreshDays(now) }) },
    { name: 'gbp', kind: RunKinds['gbp-sync'], completion: 'queued', run: () => client.triggerGbpSync(projectName, {}) },
    // `ads` remains the OpenAI / ChatGPT Ads integration. For scheduled
    // refreshes, Google providers have explicit names and fan out only here.
    { name: 'ads', kind: RunKinds['ads-sync'], completion: 'queued', run: () => client.triggerAdsSync(projectName) },
    { name: 'google-ads', kind: RunKinds['google-ads-sync'], completion: 'queued', run: () => client.triggerGoogleAdsSync(projectName) },
    { name: 'gtm', kind: RunKinds['gtm-sync'], completion: 'queued', run: () => client.triggerGtmSync(projectName) },
    // Every connected web analytics provider, the last 30 days (the sync's default).
    { name: 'web-analytics', kind: RunKinds['web-analytics-sync'], completion: 'synchronous', run: () => client.webAnalyticsSync(projectName, {}) },
  ]

  const results = await Promise.allSettled(integrations.map(async (integration) => {
    const key = syncRunClaimKey(projectName, integration.kind)
    claims?.add(key)
    try {
      return await integration.run()
    } finally {
      claims?.delete(key)
    }
  }))

  const finishedAt = new Date()
  for (let idx = 0; idx < results.length; idx++) {
    const result = results[idx]!
    const { name: integration, kind, completion } = integrations[idx]!
    if (result.status === 'rejected') {
      const reason: unknown = result.reason
      // Never connected is not a failure: it is the expected state of an
      // integration the project never set up, so it logs as skipped.
      if (errorCodeOf(reason) === 'INTEGRATION_NOT_CONNECTED') {
        log.info('integration.skipped', { projectName, integration, reason: 'not-connected' })
        continue
      }
      const message = describeError(reason)
      // A synchronous sync that failed server-side names the run it failed in.
      if (completion === 'synchronous' && isServerError(reason)) {
        const run = await failedRunInWindow(client, projectName, kind, reason, now, finishedAt)
        if (run) {
          log.warn('integration.refresh-failed', { projectName, integration, error: message, runId: run.id, runError: runErrorText(run.error) })
          continue
        }
      }
      log.warn('integration.refresh-failed', { projectName, integration, error: message })
      continue
    }
    switch (completion) {
      case 'synchronous':
        log.info('integration.refreshed', { projectName, integration })
        break
      case 'queued':
        log.info('integration.queued', { projectName, integration, ...queuedRun(result.value) })
        break
      default: {
        const _exhaustive: never = completion
        void _exhaustive
        break
      }
    }
  }
}
