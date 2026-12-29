import crypto from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { claimSearchSite, reconnectProject } from '@canonry/canonry-api-routes'
import type { DatabaseClient } from '@canonry/canonry-db'
import { runs, projects, gscUrlInspections } from '@canonry/canonry-db'
import { describeGoogleFailure, disabledSearchConsoleApi, inspectUrl } from '@canonry/canonry-integration-google'
import type { CanonryConfig } from './config.js'
import { gscJobAccessToken } from './gsc-job-token.js'
import { getGoogleAuthConfig, getGoogleConnection } from './google-config.js'
import { fetchAndParseSitemap } from './sitemap-parser.js'
import { checkSiteBlocks } from './discoverability.js'
import { writeCoverageSnapshot } from './gsc-coverage-snapshot.js'
import { createLogger } from './logger.js'
import { inspectUrlsPaced, isRetryableGscInspectError, INSPECT_FAILFAST_THRESHOLD, INSPECT_SWEEP_MAX_URLS, INSPECT_DAILY_QUOTA } from './gsc-inspect-paced.js'
import { defaultSearchSitemapUrl, describeError, FeatureNames, googleOAuthSetupSteps, OutcomeReasonCodes, OutcomeStatuses, RunKinds, parseRichResultIssues, RunStatuses, SearchCrawlers } from '@canonry/canonry-contracts'
import { claimSyncRun, isRunningSync, requireRunningSync, SyncRunStopped, syncRunInState } from './sync-claim.js'
import { googleRunFailure, startRunOutcome, syncFinalStatus, syncStopped, withOutcomeReason } from './sync-outcome.js'

const log = createLogger('InspectSitemap')

interface InspectSitemapOptions {
  sitemapUrl?: string
  config: CanonryConfig
  /** Persists a refreshed access token; defaults to the active config.yaml. */
  saveConfigPatch?: (patch: Partial<CanonryConfig>) => void
}

/**
 * Inspect the sitemap's URLs and refresh the project's index coverage.
 *
 * Resolves false when the run is not this worker's to start (cancelled while
 * queued, or already started) or is cancelled while it runs, and true once it
 * records the run's result.
 */
export async function executeInspectSitemap(
  db: DatabaseClient,
  runId: string,
  projectId: string,
  opts: InspectSitemapOptions,
): Promise<boolean> {
  const kind = RunKinds['inspect-sitemap']
  if (!claimSyncRun(db, runId, projectId, kind)) return false
  const running = syncRunInState(runId, projectId, kind, RunStatuses.running)
  const reportOutcome = startRunOutcome(db, runId, FeatureNames.search_console, 'inspect')
  // The error a breaker trip wraps, so the outcome reports its cause.
  let abortCause: unknown
  let reconnectFrom: string | null | undefined

  try {
    const { clientId: googleClientId, clientSecret: googleClientSecret } = getGoogleAuthConfig(opts.config)
    if (!googleClientId || !googleClientSecret) {
      throw withOutcomeReason(new Error(`Google OAuth is not configured in the local Canonry config. ${googleOAuthSetupSteps()}`), OutcomeReasonCodes.NOT_CONNECTED)
    }

    const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
    if (!project) {
      throw withOutcomeReason(new Error(`Project not found: ${projectId}`), OutcomeReasonCodes.NOT_FOUND)
    }

    const conn = getGoogleConnection(opts.config, project.canonicalDomain, 'gsc')
    reconnectFrom = reconnectProject(db, project, conn)
    if (!conn || !conn.refreshToken) {
      throw withOutcomeReason(new Error('No GSC connection found or connection is incomplete'), OutcomeReasonCodes.NOT_CONNECTED)
    }

    if (!conn.propertyId) {
      throw withOutcomeReason(
        new Error('No GSC property selected. List the sites with "canonry google properties <project>", then pick one with "canonry google set-property <project> <url>".'),
        OutcomeReasonCodes.PROPERTY_NOT_FOUND,
      )
    }
    const propertyId = conn.propertyId
    claimSearchSite(db, 'google', project, propertyId)

    const assertRunning = () => requireRunningSync(db, running)
    const accessToken = await gscJobAccessToken(opts, conn, googleClientId, googleClientSecret, assertRunning)

    // Determine sitemap URL: explicit > stored on connection > default
    const sitemapUrl = opts.sitemapUrl || conn.sitemapUrl || defaultSearchSitemapUrl(conn.propertyId, project.canonicalDomain)
    if (!sitemapUrl) throw withOutcomeReason(new Error('Cannot determine a sitemap URL for this Search Console property'), OutcomeReasonCodes.VALIDATION)
    log.info('sitemap.fetch', { runId, projectId, sitemapUrl })

    // The run is checked before each sitemap file is fetched, so a cancel
    // during the download of an index fetches none of its remaining children.
    const urls = await fetchAndParseSitemap(sitemapUrl, propertyId, { beforeRequest: assertRunning })
    // A cancel during the last file stops here, before any worker takes a slot
    // on the rate gate that every sweep of this property shares.
    assertRunning()
    log.info('sitemap.parsed', { runId, projectId, urlCount: urls.length, sitemapUrl })

    if (urls.length === 0) {
      throw withOutcomeReason(new Error('No URLs found in sitemap'), OutcomeReasonCodes.NO_DATA)
    }

    // A sweep larger than the budget cannot finish: at ~7.1s and one quota unit
    // per URL it would run for hours, exhaust the property's 2000/day partway,
    // and trip the consecutive-failure breaker — surfacing as a failure when
    // what actually happened is that the allowance ran out. Cap it and say so,
    // rather than starting work that cannot complete.
    const skipped = Math.max(0, urls.length - INSPECT_SWEEP_MAX_URLS)
    const targetUrls = skipped > 0 ? urls.slice(0, INSPECT_SWEEP_MAX_URLS) : urls
    if (skipped > 0) {
      log.warn('sitemap.over-budget', {
        runId,
        projectId,
        sitemapUrls: urls.length,
        inspecting: targetUrls.length,
        skipped,
        dailyQuota: INSPECT_DAILY_QUOTA,
        note: `Sitemap has ${urls.length} pages; Google allows ${INSPECT_DAILY_QUOTA} URL inspections per property per day. Inspecting the first ${targetUrls.length}; ${skipped} pages will not have a verdict from this run.`,
      })
    }

    let lastInspectError: unknown
    const inspectedUrls: string[] = []
    const { inspected, errors, aborted, abortError } = await inspectUrlsPaced(
      targetUrls,
      {
        // Every request, a retry included, starts only while the run is running.
        inspectOne: (pageUrl) => {
          requireRunningSync(db, running)
          return inspectUrl(accessToken, pageUrl, propertyId)
        },
        onResult: (pageUrl, result, index) => {
          const ir = result.inspectionResult
          const idx = ir.indexStatusResult
          const mob = ir.mobileUsabilityResult
          const rich = ir.richResultsResult
          const inspectedAt = new Date().toISOString()

          // A response that lands after a cancel is not saved.
          db.transaction((tx) => {
            requireRunningSync(tx, running)
            tx.insert(gscUrlInspections).values({
              id: crypto.randomUUID(),
              projectId,
              syncRunId: runId,
              url: pageUrl,
              indexingState: idx?.indexingState ?? null,
              verdict: idx?.verdict ?? null,
              coverageState: idx?.coverageState ?? null,
              pageFetchState: idx?.pageFetchState ?? null,
              robotsTxtState: idx?.robotsTxtState ?? null,
              crawlTime: idx?.lastCrawlTime ?? null,
              lastCrawlResult: idx?.crawlResult ?? null,
              isMobileFriendly: mob?.verdict === 'PASS' ? true : mob?.verdict === 'FAIL' ? false : null,
              richResults: rich?.detectedItems?.map((d) => d.richResultType) ?? [],
              richResultIssues: parseRichResultIssues(rich, idx?.lastCrawlTime),
              referringUrls: idx?.referringUrls ?? [],
              inspectedAt,
              createdAt: inspectedAt,
            }).run()
          }, { behavior: 'immediate' })
          inspectedUrls.push(pageUrl)

          log.info('inspect.url-done', { runId, projectId, url: pageUrl, progress: `${index + 1}/${urls.length}` })
        },
        onError: (pageUrl, err) => {
          // A cancel ends the sweep. Its stop, or any failure that lands after
          // it, throws here, so this worker stops instead of logging the page
          // and taking its next URL. The driver then stops the other workers:
          // none takes another URL or rate slot, and the promise rejects once
          // the requests in flight are answered. `onResult` saves none of them.
          requireRunningSync(db, running)
          lastInspectError = err
          log.error('inspect.url-failed', { runId, projectId, url: pageUrl, error: describeError(err) })
        },
      },
      {
        // Google meters URL Inspection per PROPERTY, so every sweep on this
        // property queues behind one clock. Latent rather than urgent here (a
        // property has one project today), but the per-call gate had the same
        // defect Bing was bitten by, and a manual sweep racing the chained
        // coverage refresh is exactly the overlap it fails on.
        rateGateKey: `gsc:${propertyId}`,
        // A cancelled run stays cancelled, so nothing is retried once it is:
        // not its stop, which the GSC predicate alone would retry because it
        // reads an error without a status as a network failure, and not a
        // request that failed after the cancel, whose backoff and retry slot
        // would hold the rate gate every sweep of this property shares.
        // An API that is off refuses every page alike, so it is not retried either.
        isRetryable: (err) => !(err instanceof SyncRunStopped) && !disabledSearchConsoleApi(err) && isRetryableGscInspectError(err) && isRunningSync(db, running),
        abortOnError: (err) => disabledSearchConsoleApi(err) !== null,
        log: {
          info: (action, ctx) => log.info(action, { runId, projectId, ...ctx }),
          error: (action, ctx) => log.error(action, { runId, projectId, ...ctx }),
        },
      },
    )

    if (aborted) {
      abortCause = abortError
      // An API that is off refuses every page, so it is the whole cause and no other is guessed.
      if (disabledSearchConsoleApi(abortError)) throw abortError
      const detail = describeError(abortError)
      throw new Error(
        `URL inspection aborted after ${INSPECT_FAILFAST_THRESHOLD} consecutive rate/access failures (likely GSC URL Inspection quota exhaustion or property access loss). Last error: ${detail}`,
      )
    }

    // What the site itself tells Googlebot about each page, stored on this
    // run's rows beside Google's verdict.
    const siteBlocks = await checkSiteBlocks({
      urls: inspectedUrls,
      crawler: SearchCrawlers.googlebot,
      connectedSite: propertyId,
      assertRunning,
      save: (url, check) => {
        db.transaction((tx) => {
          requireRunningSync(tx, running)
          tx.update(gscUrlInspections).set(check)
            .where(and(eq(gscUrlInspections.projectId, projectId), eq(gscUrlInspections.syncRunId, runId), eq(gscUrlInspections.url, url)))
            .run()
        }, { behavior: 'immediate' })
      },
    })
    log.info('inspect.site-blocks', { runId, projectId, ...siteBlocks })

    // Over-budget is a partial result even when every attempted URL succeeded —
    // pages were left unverified and the run should not read as complete.
    const status = syncFinalStatus(inspected, errors + skipped)

    // Record the status and the coverage snapshot together, and only while the
    // run is still running: a cancelled run keeps its state and writes no coverage.
    // Single writer — see gsc-coverage-snapshot.ts. This run chains off
    // gsc-sync and rewrites the same (project, date) row, so computing coverage
    // independently here silently overwrote what gsc-sync derived and reset the
    // provenance columns to their defaults.
    const coverage = db.transaction((tx) => {
      // Too few pages failed to stop the sweep, so the run saves the last cause here.
      const error = errors > 0 ? describeError(lastInspectError) : null
      const finished = tx.update(runs)
        .set({ status, error, finishedAt: new Date().toISOString() })
        .where(running).run()
      if (finished.changes !== 1) return null
      return writeCoverageSnapshot(tx, projectId, runId)
    })
    if (coverage === null) return syncStopped(reportOutcome)
    const snapIndexed = coverage.indexed
    const snapNotIndexed = coverage.notIndexed

    log.info('inspect.completed', { runId, projectId, inspected, errors, total: urls.length, indexed: snapIndexed, notIndexed: snapNotIndexed })
    const counts = { urls: inspected, failures: errors, skipped }
    if (status === RunStatuses.completed) {
      reportOutcome({ status: OutcomeStatuses.succeeded, counts })
    } else {
      // Over budget with no failed URL is the daily inspection quota capping the sweep.
      const failure = errors > 0 ? googleRunFailure(lastInspectError) : { reasonCode: OutcomeReasonCodes.QUOTA_EXCEEDED }
      reportOutcome({ status: status === RunStatuses.partial ? OutcomeStatuses.partial : OutcomeStatuses.failed, ...failure, counts })
    }
    return true
  } catch (err) {
    const errorMsg = describeGoogleFailure(err, 'gsc', reconnectFrom)
    const finished = db.update(runs)
      .set({ status: RunStatuses.failed, error: errorMsg, finishedAt: new Date().toISOString() })
      .where(running).run()
    // The run was cancelled: the worker stopped, or a request failed after the cancel.
    if (finished.changes !== 1) return syncStopped(reportOutcome)

    log.error('inspect.failed', { runId, projectId, error: errorMsg })
    const failure = googleRunFailure(abortCause ?? err)
    reportOutcome({
      status: failure.reasonCode === OutcomeReasonCodes.NO_DATA ? OutcomeStatuses.skipped : OutcomeStatuses.failed,
      ...failure,
    })
    throw err
  }
}
