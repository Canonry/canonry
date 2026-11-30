import crypto from 'node:crypto'
import { and, eq, desc } from 'drizzle-orm'
import type { DatabaseClient } from '@canonry/canonry-db'
import { runs, projects, bingUrlInspections, bingCoverageSnapshots } from '@canonry/canonry-db'
import { RunStatuses, defaultSearchSitemapUrl, describeError, FeatureNames, OutcomeReasonCodes, OutcomeStatuses, OutcomePhases, OutcomeOperationKinds, buildOutcomeDiagnostics, type OutcomePhase } from '@canonry/canonry-contracts'
import { BingApiError, getUrlInfo, getCrawlIssues, isBlockingCrawlIssue, parseBingDate } from '@canonry/canonry-integration-bing'
import type { CanonryConfig } from './config.js'
import { fetchAndParseSitemap } from './sitemap-parser.js'
import { enrichInspectedUrlsWithDiscoverability, type DiscoverabilityCheckerOptions } from './discoverability.js'
import { inspectUrlsPaced } from './gsc-inspect-paced.js'
import type { PacedInspectDeps } from './gsc-inspect-paced.js'
import { credentialGateKey, sharedRateGate } from './inspect-rate-gate.js'
import { isRetryableHttpError } from '@canonry/canonry-contracts'
import { createLogger } from './logger.js'
import { runFailure, startRunOutcome, withOutcomeReason } from './sync-outcome.js'

const log = createLogger('BingInspectSitemap')

/** Bing reports throttling as a 400 with its own error code, which the generic classifier reads as a client error. */
function bingRunFailure(err: unknown): ReturnType<typeof runFailure> {
  return runFailure(err, err instanceof BingApiError && err.isThrottle ? OutcomeReasonCodes.RATE_LIMITED : undefined)
}

/**
 * Minimum spacing between Bing inspection request starts, across every sweep
 * sharing the API key.
 *
 * Twice the GSC figure, because Bing's ceiling is unpublished and the cost of
 * probing it is high: once the account throttles, the block outlasts the run
 * and takes every other project on the key with it.
 */
export const BING_INSPECT_SPACING_MS = 2_000

/**
 * Pages one run checks: never-checked pages first, then the stalest. The rest
 * rotate in on later runs, so a 200-page sitemap is fully re-checked about
 * every ten days of daily runs.
 *
 * Bing allows far fewer page checks than a sitemap holds. Measured on the
 * shared key in November 2026: a lone project's run was throttled after about
 * 70 Bing calls in two and a half minutes (its data sync's calls and about 33
 * page checks), and a run that kept checking until Bing refused it ended
 * partial every day on every project. A batch of 20 after the data sync's
 * 25 to 35 calls stays well under that, so a run finishes the work it planned
 * instead of being cut off, and leaves the key unthrottled for the next job.
 */
export const BING_INSPECT_RUN_MAX_URLS = 20

interface BingInspectSitemapOptions {
  sitemapUrl?: string
  config: CanonryConfig
  /**
   * Pacing/backoff seam for tests. Production leaves it unset and gets the real
   * ~1 req/sec spacing; a test injects an instant `sleep` so a sweep with
   * retries does not spend real seconds. Without this a 3-URL fixture with one
   * failing URL takes longer than a default test timeout.
   */
  pacedDeps?: Pick<PacedInspectDeps, 'sleep' | 'jitter'>
  /**
   * Discoverability-check seam for tests, same shape as `pacedDeps`.
   * Production leaves it unset and gets the guarded fetch; a test injects a
   * stub fetch so the post-inspect pass never touches the network.
   */
  discoverabilityDeps?: Pick<DiscoverabilityCheckerOptions, 'fetchImpl' | 'sleep'>
}

export async function executeBingInspectSitemap(
  db: DatabaseClient,
  runId: string,
  projectId: string,
  opts: BingInspectSitemapOptions,
): Promise<void> {
  // Coverage inspects URLs; `sync` is the separate Webmaster data refresh.
  const reportOutcome = startRunOutcome(db, runId, FeatureNames.bing, 'inspect')
  // The error an all-failed sweep wraps, so the outcome reports its cause.
  let abortCause: unknown
  let total = 0
  let inspected = 0
  let errors = 0
  let phase: OutcomePhase = OutcomePhases.setup
  const startedAt = new Date().toISOString()
  db.update(runs).set({ status: RunStatuses.running, startedAt }).where(eq(runs.id, runId)).run()

  try {
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
    if (!project) {
      throw withOutcomeReason(new Error(`Project not found: ${projectId}`), OutcomeReasonCodes.NOT_FOUND)
    }

    const conn = opts.config.bing?.connections?.find((c) => c.domain === project.canonicalDomain)
    if (!conn) {
      throw withOutcomeReason(
        new Error('No Bing connection found for this project. Run "canonry bing connect <project>" first.'),
        OutcomeReasonCodes.NOT_CONNECTED,
      )
    }
    if (!conn.siteUrl) {
      throw withOutcomeReason(
        new Error('No Bing site configured. Run "canonry bing set-site <project> <url>" first.'),
        OutcomeReasonCodes.PROPERTY_NOT_FOUND,
      )
    }

    const sitemapUrl = opts.sitemapUrl ?? defaultSearchSitemapUrl(conn.siteUrl, project.canonicalDomain)
    if (!sitemapUrl) throw withOutcomeReason(new Error('Cannot determine a sitemap URL for this Bing site'), OutcomeReasonCodes.VALIDATION)
    log.info('sitemap.fetch', { runId, projectId, sitemapUrl })

    phase = OutcomePhases.crawl
    const sitemapUrls = await fetchAndParseSitemap(sitemapUrl)
    total = sitemapUrls.length
    log.info('sitemap.parsed', { runId, projectId, urlCount: sitemapUrls.length, sitemapUrl })

    if (sitemapUrls.length === 0) {
      throw withOutcomeReason(new Error('No URLs found in sitemap'), OutcomeReasonCodes.NO_DATA)
    }

    // Diff vs already-tracked URLs so the log clearly distinguishes new
    // discoveries from re-inspections of the existing tracked set.
    const trackedRows = db
      .select({ url: bingUrlInspections.url, inspectedAt: bingUrlInspections.inspectedAt })
      .from(bingUrlInspections)
      .where(eq(bingUrlInspections.projectId, projectId))
      .all()
    const trackedUrls = new Set(trackedRows.map((r) => r.url))
    const lastInspected = new Map<string, string>()
    for (const row of trackedRows) {
      if (row.inspectedAt > (lastInspected.get(row.url) ?? '')) lastInspected.set(row.url, row.inspectedAt)
    }
    const discovered = sitemapUrls.filter((u) => !trackedUrls.has(u))
    log.info('sitemap.diff', {
      runId,
      projectId,
      sitemapTotal: sitemapUrls.length,
      alreadyTracked: sitemapUrls.length - discovered.length,
      newlyDiscovered: discovered.length,
    })

    // Fetch blocking crawl issues once. An ordinary lookup error can fall
    // back to no issues; an exhausted account throttle must stop all reads.
    let blockedUrls = new Set<string>()
    phase = OutcomePhases['provider-request']
    try {
      await sharedRateGate(credentialGateKey('bing', conn.apiKey)).take(
        BING_INSPECT_SPACING_MS,
        opts.pacedDeps?.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
      )
      const issues = await getCrawlIssues(conn.apiKey, conn.siteUrl)
      for (const issue of issues) {
        if (issue.Url && isBlockingCrawlIssue(issue.IssueType ?? null)) {
          blockedUrls.add(issue.Url)
        }
      }
      log.info('crawl-issues.loaded', { runId, projectId, blockedCount: blockedUrls.size })
    } catch (err) {
      log.warn('crawl-issues.lookup-failed', {
        runId,
        projectId,
        error: describeError(err),
      })
      // The client has already exhausted retries and paused the account. A
      // best-effort enrichment cannot justify starting another inspection.
      if (err instanceof BingApiError && err.isThrottle) throw err
      blockedUrls = new Set()
    }

    // Saved successes are our resume cursor: finish never-inspected URLs
    // first, then refresh the stalest. A batch or throttle must not keep
    // replaying the same successful prefix of a sitemap forever.
    const dueUrls = [...sitemapUrls].sort((a, b) => (lastInspected.get(a) ?? '').localeCompare(lastInspected.get(b) ?? ''))
    const targetUrls = dueUrls.slice(0, BING_INSPECT_RUN_MAX_URLS)
    // Pages left for later runs by the batch: planned, not missing work.
    const rotated = sitemapUrls.length - targetUrls.length
    log.info('inspect.batch', {
      runId,
      projectId,
      sitemapUrls: sitemapUrls.length,
      inspecting: targetUrls.length,
      neverInspected: discovered.length,
      rotated,
    })

    // Narrowed once here — the guard above proves it, but TypeScript cannot
    // carry that through the callback closure below.
    const siteUrl = conn.siteUrl

    let lastInspectError: unknown
    let lastInspectFailurePhase: OutcomePhase | undefined
    // URLs that got a stored row this run — the discoverability pass below
    // enriches exactly these, never older rows from earlier runs.
    const inspectedUrls: string[] = []

    // Paced through the shared driver rather than a bare setTimeout loop: it
    // adds jitter (so two overlapping sweeps don't phase-lock), per-URL retry,
    // and a consecutive-failure circuit breaker. Without the breaker a wholly
    // throttled property grinds the entire sitemap against a wall, spending the
    // daily allowance to produce nothing.
    //
    // The retry predicate is Bing's, not the GSC default: Bing reports a
    // throttle as `400` with `ErrorCode 5`, which the GSC predicate does not
    // recognise — so the breaker would never trip and every failure would look
    // permanent.
    const outcome = await inspectUrlsPaced(
      targetUrls,
      {
        inspectOne: (pageUrl) => {
          phase = OutcomePhases['provider-request']
          return getUrlInfo(conn.apiKey, siteUrl, pageUrl)
        },
        onResult: (pageUrl, result) => {
          phase = OutcomePhases.persistence
          const inspectedAt = new Date().toISOString()
          const httpCode = result.HttpStatus ?? result.HttpCode ?? null
          const lastCrawledDate = parseBingDate(result.LastCrawledDate)
          const inIndexDate = parseBingDate(result.InIndexDate)
          const discoveryDate = parseBingDate(result.DiscoveryDate)

          // Mirrors the derivation in packages/api-routes/src/bing.ts inspect-url:
          // GetUrlInfo no longer ships an InIndex flag, so DocumentSize and a
          // recent successful crawl are the positive signals.
          let derivedInIndex: boolean | null = null
          if (result.DocumentSize != null && result.DocumentSize > 0) {
            derivedInIndex = true
          } else if (lastCrawledDate != null) {
            derivedInIndex = httpCode != null && httpCode >= 400 ? false : true
          } else if (discoveryDate != null) {
            derivedInIndex = false
          }
          if (derivedInIndex === true && blockedUrls.has(pageUrl)) {
            derivedInIndex = false
          }

          db.insert(bingUrlInspections).values({
            id: crypto.randomUUID(),
            projectId,
            url: pageUrl,
            httpCode,
            inIndex: derivedInIndex,
            lastCrawledDate,
            inIndexDate,
            inspectedAt,
            syncRunId: runId,
            createdAt: inspectedAt,
            documentSize: result.DocumentSize ?? null,
            anchorCount: result.AnchorCount ?? null,
            discoveryDate,
          }).run()

          inspected++
          inspectedUrls.push(pageUrl)
          log.info('inspect.url-done', { runId, projectId, url: pageUrl, progress: `${inspected}/${targetUrls.length}` })
        },
        onError: (pageUrl, err) => {
          errors++
          lastInspectError = err
          lastInspectFailurePhase = phase
          log.error('inspect.url-failed', {
            runId,
            projectId,
            url: pageUrl,
            error: describeError(err),
          })
        },
      },
      {
        isRetryable: isRetryableHttpError,
        abortOnError: (err) => err instanceof BingApiError && err.isThrottle,
        concurrency: 1,
        // Bing meters the ACCOUNT, and one API key serves every project here,
        // so all sweeps on that key must queue behind one clock. Without this
        // the daily `data-refresh` fired three sweeps in the same millisecond,
        // each politely pacing itself and collectively tripling the rate.
        rateGateKey: credentialGateKey('bing', conn.apiKey),
        spacingMs: BING_INSPECT_SPACING_MS,
        // The Bing client already retries (BING_MAX_RETRIES, Retry-After aware).
        // Retrying again here MULTIPLIED it: 5 client attempts x 4 driver
        // attempts = 20 requests for one throttled URL, so the breaker's
        // five-failure budget spent ~100 requests and inspected nothing.
        maxRetries: 0,
        log,
        ...opts.pacedDeps,
      },
    )

    if (outcome.aborted) {
      log.error('inspect.circuit-break', {
        runId,
        projectId,
        inspected,
        errors,
        attempted: inspected + errors,
        remaining: total - inspected,
        note: 'Bing inspection stopped early after sustained failures; the remaining pages were not attempted.',
      })
    }

    // A sweep that measured NOTHING must not publish a coverage snapshot.
    //
    // The snapshot is built from all stored inspections, so writing one here
    // re-stamps months-old rows with a fresh `created_at` — the dashboard then
    // shows a freshly-dated coverage figure that no request contributed to.
    // Worse, the run was recorded `partial` with a NULL error (errors=5 !=
    // sitemapUrls=45), so a totally failed sweep was indistinguishable from a
    // mostly-successful one. The GSC sweep already throws in this situation;
    // this brings Bing in line.
    if (inspected === 0 && errors > 0) {
      abortCause = outcome.abortError ?? lastInspectError
      // `abortError` is `unknown`; stringifying it blind renders a plain object
      // as "[object Object]", which is exactly the useless error text this
      // branch exists to replace.
      const detail = describeError(abortCause)
      throw new Error(
        `Bing inspection failed for every URL attempted (${errors} of ${targetUrls.length}); ` +
          `coverage was left unchanged rather than re-dated from stored inspections. Last error: ${detail}`,
      )
    }

    // Local discoverability (issue #357): the provider verdict says what the
    // engine thinks; the site's own robots.txt / meta robots / X-Robots-Tag
    // say what the site tells it. Read for Bingbot and record the result on
    // the same rows, before the coverage snapshot is derived from them.
    const discoverability = await enrichInspectedUrlsWithDiscoverability(
      inspectedUrls,
      ['bingbot'],
      (url, check) => {
        db.update(bingUrlInspections)
          .set({ localBlocked: check.localBlocked, localBlockReason: check.localBlockReason })
          .where(
            and(
              eq(bingUrlInspections.projectId, projectId),
              eq(bingUrlInspections.syncRunId, runId),
              eq(bingUrlInspections.url, url),
            ),
          )
          .run()
      },
      opts.discoverabilityDeps ?? {},
    )
    log.info('inspect.discoverability', { runId, projectId, ...discoverability })

    // Coverage snapshot — pick the latest definitive (non-null) inspection per
    // URL across all history, mirroring the GET /bing/coverage logic so the
    // snapshot row matches what users see in the dashboard.
    phase = OutcomePhases.persistence
    const allInspections = db
      .select()
      .from(bingUrlInspections)
      .where(eq(bingUrlInspections.projectId, projectId))
      .orderBy(desc(bingUrlInspections.inspectedAt))
      .all()

    const latestByUrl = new Map<string, typeof allInspections[number]>()
    const definitiveByUrl = new Map<string, typeof allInspections[number]>()
    for (const row of allInspections) {
      if (!latestByUrl.has(row.url)) latestByUrl.set(row.url, row)
      if (!definitiveByUrl.has(row.url) && row.inIndex != null) definitiveByUrl.set(row.url, row)
    }
    for (const [url, latest] of latestByUrl) {
      if (latest.inIndex == null) {
        const def = definitiveByUrl.get(url)
        if (def) latestByUrl.set(url, def)
      }
    }

    let snapIndexed = 0
    let snapNotIndexed = 0
    let snapUnknown = 0
    for (const [, row] of latestByUrl) {
      if (row.inIndex === true) snapIndexed++
      else if (row.inIndex === false) snapNotIndexed++
      else snapUnknown++
    }

    const snapshotDate = new Date().toISOString().split('T')[0]!
    const snapNow = new Date().toISOString()
    db.insert(bingCoverageSnapshots).values({
      id: crypto.randomUUID(),
      projectId,
      syncRunId: runId,
      date: snapshotDate,
      indexed: snapIndexed,
      notIndexed: snapNotIndexed,
      unknown: snapUnknown,
      createdAt: snapNow,
    }).onConflictDoUpdate({
      target: [bingCoverageSnapshots.projectId, bingCoverageSnapshots.date],
      set: {
        indexed: snapIndexed,
        notIndexed: snapNotIndexed,
        unknown: snapUnknown,
        createdAt: snapNow,
        syncRunId: runId,
      },
    }).run()

    // Zero-measurement failures were rejected above. A run that checked its
    // whole batch is complete: the pages it left are the rotation's next
    // batches, not missing work. Only a batch cut short (a failed page, or a
    // throttle that stopped the run) is partial.
    const status = errors > 0 || outcome.aborted ? RunStatuses.partial : RunStatuses.completed

    // A `partial` run used to carry a NULL error, so the one surface that could
    // have told the operator "0 of 45 URLs were inspected" said nothing at all.
    // Whatever degraded the run gets written down.
    const degradedReason =
      status === RunStatuses.completed
        ? null
        : outcome.aborted
          ? `Stopped after provider failures; ${targetUrls.length - inspected} of ${targetUrls.length} pages in this run's batch were not inspected (${targetUrls.length - inspected - errors} not attempted).`
          : `${errors} of ${targetUrls.length} pages could not be inspected.`

    db.update(runs)
      .set({ status, error: degradedReason, finishedAt: new Date().toISOString() })
      .where(eq(runs.id, runId))
      .run()

    log.info('inspect.completed', {
      runId,
      projectId,
      inspected,
      errors,
      attempted: inspected + errors,
      remaining: total - inspected,
      total: sitemapUrls.length,
      newlyDiscovered: discovered.length,
      indexed: snapIndexed,
      notIndexed: snapNotIndexed,
      unknown: snapUnknown,
    })
    const counts = { urls: inspected, attempts: inspected + errors, failures: errors, skipped: total - inspected - errors }
    const diagnostics = buildOutcomeDiagnostics(lastInspectError ?? outcome.abortError, {
      phase: lastInspectFailurePhase ?? phase, remainingWork: total - inspected,
    })
    if (status === RunStatuses.completed) {
      reportOutcome({ status: OutcomeStatuses.succeeded, operationKind: OutcomeOperationKinds['url-coverage'], counts, diagnostics })
    } else {
      const failure = lastInspectError ?? outcome.abortError
      reportOutcome({
        status: OutcomeStatuses.partial,
        operationKind: OutcomeOperationKinds['url-coverage'],
        ...(failure === undefined ? { reasonCode: OutcomeReasonCodes.QUOTA_EXCEEDED } : bingRunFailure(failure)),
        counts,
        diagnostics,
      })
    }
  } catch (err) {
    const errorMsg = describeError(err)
    db.update(runs)
      .set({ status: RunStatuses.failed, error: errorMsg, finishedAt: new Date().toISOString() })
      .where(eq(runs.id, runId))
      .run()

    log.error('inspect.failed', { runId, projectId, error: errorMsg })
    const failure = bingRunFailure(abortCause ?? err)
    reportOutcome({
      status: failure.reasonCode === OutcomeReasonCodes.NO_DATA ? OutcomeStatuses.skipped : OutcomeStatuses.failed,
      operationKind: OutcomeOperationKinds['url-coverage'],
      ...failure,
      ...(total > 0 ? { counts: { urls: inspected, attempts: inspected + errors, failures: errors, skipped: total - inspected - errors } } : {}),
      diagnostics: buildOutcomeDiagnostics(abortCause ?? err, { phase, ...(total > 0 ? { remainingWork: total - inspected } : {}) }),
    })
    throw err
  }
}
