// Decisions made by the actual request handlers after transport decoding.
// Include every refusal and default, even when the input arrays are empty.
import { parseSignature } from './translate.mjs'

function route(file, name, ensures, options = {}) {
  return { file: 'packages/api-routes/src/' + file, ...parseSignature(name), ensures, ...options }
}

const queryFlag = [
  '(outcome === true) === (value === "1" || value === "true")',
  '(outcome === false) === (value === undefined || value === "" || value === "0" || value === "false")',
]

const declaredGrant = '(declared !== undefined && declared !== "" && declared in scopes)'
const operatorAllowed = '(!operatorOnly || operatorAccess)'
const adsGrant = '("ads.activate" in scopes || "ads.approve" in scopes || "ads.write" in scopes)'
const mayReplaceBing = 'isCurrent && projectKeepsDomain && !ownedByAnotherProject && (!needsAdministrator || instanceAdministrator)'
const sitemapErrors = '(row.errors !== null && row.errors > 0)'
const sitemapWarnings = '(row.warnings !== null && row.warnings > 0)'

export const httpRules = [
  // One verified Property is a mention. Only an answer read whole, for a Property with a
  // name that counts, measures an absence. Everything else stays out of the rate, by its cause.
  route('mention-outcome.ts', 'mentionOutcome(answer)', [
    '(outcome === "mentioned") === (answer.measurable && answer.complete && answer.mentioned)',
    '(outcome === "not-mentioned") === (answer.measurable && answer.complete && !answer.mentioned && !answer.ambiguous)',
    '(outcome === "ambiguous") === (answer.measurable && answer.complete && !answer.mentioned && answer.ambiguous)',
    '(outcome === "name-unconfirmed") === (answer.asked && !answer.measurable && !answer.nameless)',
    '(outcome === "unmeasured") === (answer.measurable ? !answer.complete : (!answer.asked || answer.nameless))',
  ]),
  route('traffic-pages.ts', 'measured(covered, value)', [
    'covered || value > 0 ? outcome === value : outcome === null',
  ], { output: 'number | null' }),
  route('traffic-event-ingest.ts', 'startsWebBotAuthCoverage(isWorker, recordedAt, acceptedReport)', [
    '!outcome === (!isWorker || recordedAt !== null || !acceptedReport)',
  ]),
  route('traffic-event-ingest.ts', 'advancesTrafficProgress(requiresClaim, claimedCount)', [
    '!outcome === (requiresClaim && claimedCount <= 0)',
  ]),
  route('traffic-event-ingest.ts', 'currentWebBotAuthStart(start, supported, older, receipt)', [
    'older ==> outcome === null',
    '!older && start !== null ==> outcome === start',
    '!older && start === null ==> (supported ? outcome === receipt : outcome === null)',
  ], { output: 'string | null' }),
  route('traffic-pages.ts', 'signedWorkerCoverage(connected, supported, firstReport, synced, through, since, until, settled)', [
    '(outcome === "unmeasured") === (!connected || !supported || firstReport === null || firstReport >= until || synced < since)',
    'outcome !== "unmeasured" ==> ((outcome === "full") === (firstReport !== null && firstReport <= since && through >= settled))',
    'outcome === "unmeasured" || outcome === "partial" || outcome === "full"',
  ], { output: 'string' }),
  route('traffic-pages.ts', 'bestSignatureCoverage(full, partial)', [
    '(outcome === "full") === full',
    '(outcome === "partial") === (!full && partial)',
    '(outcome === "unmeasured") === (!full && !partial)',
  ], { output: 'string' }),
  route('agent-journey-capture.ts', 'canCorrelateAgentRequest(hasValidIp, userAgent)', [
    '!outcome === (!hasValidIp || userAgent === "")',
  ]),
  route('measurement-run-completeness.ts', 'isCompleteMeasurement(planned, readable, missingSlots, hasUnboundSnapshot)', [
    '!planned ==> outcome',
    'planned && (!readable || hasUnboundSnapshot || missingSlots !== 0) ==> !outcome',
    'planned && readable && !hasUnboundSnapshot && missingSlots === 0 ==> outcome',
  ]),
  route('same-origin.ts', 'isWriteMethod(method)', [
    'outcome === (method in ["DELETE", "PATCH", "POST", "PUT"])',
  ]),
  route('auth.ts', 'isOverviewRead(rest)', [
    'outcome === (rest !== null && rest in ["overview", "overview-summary", "visibility-report", "queries", "timeline", "competitors", "competitor-suggestions", "analytics/competitors", "analytics/metrics", "insights", "citations/visibility", "google/gsc/coverage", "bing/coverage", "notes"])',
  ]),
  route('auth.ts', 'readsAsClient(fromEmbedSurface, scopes)', [
    // Internal notes are only for callers who can write them, and never for the iframe itself.
    '!outcome === (!fromEmbedSurface && ("*" in scopes || "projects.write" in scopes))',
  ]),
  route('auth.ts', 'instanceAccess(role, projectBound, scopes)', [
    '(outcome === "viewer") === (role !== undefined && role !== "admin")',
    '(outcome === "admin") === ((role === undefined || role === "admin") && !projectBound && "*" in scopes)',
    'outcome === "admin" || outcome === "viewer" || outcome === "narrow"',
  ], { strings: ['UserRole'] }),
  route('auth.ts', 'operatorKeyAllowed(approved, viaCookie, projectBound, delegated)', [
    '!outcome === (viaCookie || projectBound || delegated || !approved)',
  ]),
  route('auth.ts', 'grantsPaidRead(scopes, allowedScopes)', [
    'outcome === ("*" in scopes || exists(s:string, s in allowedScopes && s in scopes))',
  ], ),
  route('auth.ts', 'grantsAccountAccess(scopes)', [
    'outcome === ("*" in scopes || "users.read" in scopes || "users.write" in scopes)',
  ], ),
  route('auth.ts', 'restrictedWriteDecision(scopes, declared, operatorOnly, operatorAccess)', [
    '(outcome === "operator-required") === (operatorOnly && !operatorAccess)',
    `(outcome === "declared") === (${operatorAllowed} && ${declaredGrant})`,
    `(outcome === "check-ads-route") === (${operatorAllowed} && !${declaredGrant} && ${adsGrant})`,
    `(outcome === "denied") === (${operatorAllowed} && !${declaredGrant} && !${adsGrant})`,
  ], ),
  route('auth.ts', 'researchAccess(viewerSession, allowViewers, scopes)', [
    '(outcome === "viewer-disabled") === (viewerSession && !allowViewers)',
    '(outcome === "allowed") === ((!viewerSession || allowViewers) && ("*" in scopes || "research.run" in scopes))',
    'outcome === "allowed" || outcome === "viewer-disabled" || outcome === "missing-grant"',
  ], ),
  route('keys.ts', 'keyProjectAllowed(bound, target)', [
    'bound !== null ? (outcome === (target === bound)) : outcome',
  ]),
  route('keys.ts', 'keyScopeDecision(held, target, issuing)', [
    // A narrow issuer may never default to wildcard. An already empty target can be revoked.
    '(outcome === "explicit-scopes-required") === (issuing && target.length === 0 && !("*" in held))',
    '(outcome === "broader") === (!("*" in held) && exists(s:string, s in target && !(s in held)))',
    '(outcome === "allowed") === ("*" in held || ((!issuing || target.length > 0) && forall(s:string, s in target ==> s in held)))',
  ], ),

  route('error-response.ts', 'clientErrorCode(status)', [
    '(outcome === null) === (status < 400 || status >= 500)',
    '(outcome === "AUTH_INVALID") === (status === 401)',
    '(outcome === "FORBIDDEN") === (status === 403)',
    '(outcome === "NOT_FOUND") === (status === 404)',
    '(outcome === "QUOTA_EXCEEDED") === (status === 429)',
    '(outcome === "VALIDATION_ERROR") === (status >= 400 && status < 500 && !(status in [401, 403, 404, 429]))',
  ], { output: 'string | null' }),
  route('connection-telemetry.ts', 'webhookResponseReason(result)', [
    '(outcome === undefined) === (result.status >= 200 && result.status < 300)',
    '(outcome === "TIMEOUT") === (result.status === 0 && result.timedOut === true)',
    '(outcome === "NETWORK") === (result.status === 0 && result.timedOut !== true)',
    '(outcome === "HTTP_4XX") === (result.status >= 400 && result.status < 500)',
    '(outcome === "HTTP_5XX") === (result.status >= 500)',
    '(outcome === "UNSUPPORTED") === ((result.status !== 0 && result.status < 200) || (result.status >= 300 && result.status < 400))',
  ], { output: 'string | undefined' }),
  route('runs.ts', 'runListLimit(parsed)', [
    '(outcome === null) === (parsed === null || (parsed !== undefined && parsed !== null && parsed <= 0))',
    'parsed === undefined ? outcome === 500 : true',
    'parsed !== undefined && parsed !== null && parsed > 0 ? (parsed >= 5000 ? outcome === 5000 : outcome === parsed) : true',
  ], { output: 'number | null' }),
  route('results-export.ts', 'parseFormat(value)', [
    '(outcome === "json") === (value === undefined || value === "" || value === "json")',
    '(outcome === "csv") === (value === "csv")',
    'outcome === null || outcome === "json" || outcome === "csv"',
  ], { id: 'exportFormat', output: 'string | null' }),
  route('results-export.ts', 'parseIncludeProbes(value)', queryFlag, { output: 'boolean | null' }),
  route('google.ts', 'parseReviewNegativeFlag(value)', queryFlag, { output: 'boolean | null' }),
  route('oauth-flow.ts', 'canStartOAuthFlow(activeCount, replacesExisting)', [
    'outcome === (activeCount < 256 || replacesExisting)',
  ]),
  route('oauth-flow.ts', 'oauthCanBindBrowserCookie(viaCookie, sameHostname, redirectIsHttps, requestIsHttps)', [
    'outcome === (viaCookie && sameHostname && redirectIsHttps === requestIsHttps)',
  ]),
  route('oauth-flow.ts', 'oauthPendingFlowAction(hasFlow, requiresBrowserBinding, browserCookieMatches, isCurrentGeneration, fieldsMatch, expired)', [
    '(outcome === "missing") === !hasFlow',
    '(outcome === "preserve-unmatched-browser") === (hasFlow && requiresBrowserBinding && !browserCookieMatches)',
    '(outcome === "accept") === (hasFlow && (!requiresBrowserBinding || browserCookieMatches) && isCurrentGeneration && fieldsMatch && !expired)',
    'outcome in ["missing", "preserve-unmatched-browser", "reject-and-burn", "accept"]',
  ]),
  // A sign-in to Bing is saved only while it is the newest one, on a project that
  // still has its domain, over no other project's connection. A connection that
  // another project made or uses changes only with an administrator's authority,
  // and an account without the connection's site never replaces one that has it.
  route('bing-sign-in.ts', 'bingSignInAction(isCurrent, projectKeepsDomain, ownedByAnotherProject, needsAdministrator, instanceAdministrator, accountLacksSite)', [
    `(outcome === "save") === (${mayReplaceBing} && !accountLacksSite)`,
    `(outcome === "wrong-account") === (${mayReplaceBing} && accountLacksSite)`,
    '(outcome === "replaced") === !isCurrent',
    '(outcome === "project-changed") === (isCurrent && !projectKeepsDomain)',
    '(outcome === "owned-elsewhere") === (isCurrent && projectKeepsDomain && ownedByAnotherProject)',
    'outcome in ["replaced", "project-changed", "owned-elsewhere", "needs-administrator", "wrong-account", "save"]',
  ]),
  // While Bing does not list the account's sites, nobody can say that one is missing.
  route('bing-sign-in.ts', 'bingAccountLacksSite(hasChosenSite, sitesListed, siteIsVerified)', [
    'outcome === (hasChosenSite && sitesListed && !siteIsVerified)',
  ]),
  // Signing in never moves a site that is already chosen. Without an
  // administrator it selects the project's own, unshared site or nothing.
  route('bing-sign-in.ts', 'bingSiteChoice(hasChosenSite, hasOwnSite, ownSiteIsShared, sitesOnHost, instanceAdministrator)', [
    '(outcome === "keep") === hasChosenSite',
    '(outcome === "own") === (!hasChosenSite && hasOwnSite && (!ownSiteIsShared || instanceAdministrator))',
    '(outcome === "only-on-host") === (!hasChosenSite && !hasOwnSite && instanceAdministrator && sitesOnHost === 1)',
    'outcome in ["keep", "own", "only-on-host", "none"]',
  ]),
  // A URL that Bing cannot have got is never reported as sent.
  route('bing.ts', 'bingMayHaveActed(gotCall, isThrottle, sentByStatus)', [
    'outcome === (gotCall && !isThrottle && sentByStatus)',
  ]),
  route('google.ts', 'googleOAuthDisconnectShouldRevoke(hasExistingConnection, isAdmin, sharingProjectCount)', [
    'outcome === (hasExistingConnection || isAdmin || sharingProjectCount <= 1)',
  ]),
  route('ga.ts', 'ga4DisconnectOutcome(hasServiceAccount, hasSignIn, madeElsewhere, isAdmin, ownsAlone)', [
    '(outcome === "not-connected") === (!hasServiceAccount && !hasSignIn)',
    '(outcome === "everything") === ((hasSignIn && !madeElsewhere && (isAdmin || ownsAlone)) || (hasServiceAccount && !hasSignIn))',
    '(outcome === "service-account-only") === (hasServiceAccount && hasSignIn && (madeElsewhere || (!isAdmin && !ownsAlone)))',
    '(outcome === "owned-elsewhere") === (!hasServiceAccount && hasSignIn && madeElsewhere)',
    '(outcome === "administrator-only") === (!hasServiceAccount && hasSignIn && !madeElsewhere && !isAdmin && !ownsAlone)',
  ]),
  route('helpers.ts', 'isAnotherProjectsConnection(projectId, madeBy, makerHasDomain)', [
    'outcome === (madeBy !== null && madeBy !== undefined && madeBy !== "" && madeBy !== projectId && makerHasDomain)',
  ]),
  route('google-sign-in-reuse.ts', 'signInReuse(sameWebsite, sourceSignedIn, madeElsewhere)', [
    '(outcome === "allowed") === (!sameWebsite && sourceSignedIn && !madeElsewhere)',
    '(outcome === "same-website") === sameWebsite',
    '(outcome === "no-sign-in") === (!sameWebsite && !sourceSignedIn)',
    '(outcome === "connected-elsewhere") === (!sameWebsite && sourceSignedIn && madeElsewhere)',
  ]),
  route('helpers.ts', 'isOwnUnsharedConnection(projectId, madeBy, sharedWithOthers)', [
    'outcome === ((madeBy === null || madeBy === undefined || madeBy === "" || madeBy === projectId) && !sharedWithOthers)',
  ]),

  route('sitemap-coverage.ts', 'googleSitemapState(row)', [
    '(outcome.state === "pending" && outcome.statusLabel === "Processing") === row.isPending',
    `(outcome.state === "errors" && outcome.statusLabel === "Errors") === (!row.isPending && ${sitemapErrors})`,
    `(outcome.state === "warnings" && outcome.statusLabel === "Warnings") === (!row.isPending && !${sitemapErrors} && ${sitemapWarnings})`,
    `(outcome.state === "ok" && outcome.statusLabel === "Success") === (!row.isPending && !${sitemapErrors} && !${sitemapWarnings})`,
  ], { output: 'SitemapVerdict', strings: ['SitemapState'] }),
  route('measurement-overview.ts', 'displayedState(status)', [
    '(outcome === "complete") === (status === "completed")',
    '(outcome === "partial") === (status === "partial")',
    '(outcome === "running") === (status === "running")',
    '(outcome === "queued") === (status === "queued")',
    '(outcome === "failed") === !(status in ["completed", "partial", "running", "queued"])',
  ], ),
  route('measurement-portfolio-reads.ts', 'metricReason(reason)', [
    '(outcome === "identity_ambiguous") === (reason === "identity-ambiguous")',
    '(outcome === "no_population") === (reason === "no-population")',
    '(outcome === "not_applicable") === (reason in ["aliasless", "no-competitors", "no-project-aliases"])',
    '(outcome === "citation_not_measured") === (reason === "citation-not-measured")',
    '(outcome === "evidence_incomplete") === !(reason in ["identity-ambiguous", "no-population", "aliasless", "no-competitors", "no-project-aliases", "citation-not-measured"])',
  ], { id: 'portfolioMetricReason', strings: ['MeasurementMetricReason'] }),
  route('analytics.ts', 'rateBase(rateKey, total, citationNotMeasured)', [
    'rateKey === "citationRate" ? outcome + citationNotMeasured === total : outcome === total',
  ]),
  route('project-setup.ts', 'isActive(state)', [
    'outcome === (state in ["running", "queued"])',
  ], { id: 'setupIsActive', strings: ['SetupTrackState'] }),
  route('project-setup.ts', 'hasResult(state)', [
    'outcome === (state in ["partial", "completed"])',
  ], { id: 'setupHasResult', strings: ['SetupTrackState'] }),
  route('ga-ai-referral-aggregation.ts', 'normalizeAiTrafficClass(value)', [
    '(outcome === "organic") === (value !== "paid")',
    '(outcome === "paid") === (value === "paid")',
  ], ),
  route('ga-ai-referral-aggregation.ts', 'pickWinningAttributionDimension(sessionsByDimension)', [
    '(outcome === "session") === ("session" in sessionsByDimension)',
    '(outcome === undefined) === !("session" in sessionsByDimension)',
  ], { output: 'string | undefined' }),
  route('ga-referral-groups.ts', 'isPaidSocialChannel(channelGroup)', [
    'outcome === (channelGroup === "Paid Social")',
  ], ),
  route('ga-source-mover.ts', 'moverOutranks(current, prior, incumbent)', [
    // A candidate must clear both ends of the incumbent's interval, in either direction.
    'incumbent === null ? (outcome === (current !== prior)) : (outcome === ((current > prior + incumbent && current > prior - incumbent) || (current < prior + incumbent && current < prior - incumbent)))',
  ]),
  route('ga-measurement-analysis.ts', 'windowDays(window)', [
    '(outcome === 30) === (window === "30d")',
    '(outcome === 60) === (window === "60d")',
    'outcome === 30 || outcome === 60 || outcome === 90',
  ], { id: 'gaMeasurementWindowDays', strings: ['GaMeasurementAnalysisWindow'], output: 'number' }),
  route('doctor/checks/sync-schedules.ts', 'scheduleState(stored, syncsThis, enabled, runs)', [
    // Only a schedule that exists, syncs this data, is on and can run passes. The first thing wrong names the fix.
    '(outcome === "ok") === (stored && syncsThis && enabled && runs)',
    '(outcome === "missing") === !stored',
    '(outcome === "other-source") === (stored && !syncsThis)',
    '(outcome === "disabled") === (stored && syncsThis && !enabled)',
    '(outcome === "invalid") === (stored && syncsThis && enabled && !runs)',
  ]),
  route('doctor/checks/stored-schedules.ts', 'pausedFor(enabled, savedFor, source)', [
    'enabled ? !outcome : true',
    // Turned off for another source, then moved here: nobody chose it for this one.
    'savedFor !== null && savedFor !== source ? !outcome : true',
    // With no record of the save, nothing says it moved.
    '!enabled && (savedFor === null || savedFor === source) ? outcome : true',
  ]),
  route('doctor/checks/stored-schedules.ts', 'standsAside(status, ownCause)', [
    // A recorded traffic gap is reported whatever its schedule does.
    'ownCause ? !outcome : true',
    'status in ["ok", "skipped"] ? !outcome : true',
    '!ownCause && status in ["warn", "fail"] ? outcome : true',
    '!(status in ["ok", "warn", "fail", "skipped"]) ? !outcome : true',
  ], { strings: ['CheckStatus'] }),
  route('answerability.ts', 'staleByAge(runs, enabled, ageDays, limitDays)', [
    // Only a schedule that runs stops the age from counting: one that is on but cannot run is reported, never trusted.
    '(outcome === "current") === (runs || limitDays === null || ageDays <= limitDays)',
    '(outcome === "cannot-run") === (!runs && enabled && limitDays !== null && ageDays > limitDays)',
    '(outcome === "unscheduled") === (!runs && !enabled && limitDays !== null && ageDays > limitDays)',
  ]),
  route('doctor/checks/stored-schedules.ts', 'reliesOnCombinedRefresh(takesBack, ownStored, ownOn)', [
    // A job with no schedule of its own has nothing else. One somebody turned off counts only while a combined refresh takes it back.
    '!ownStored ==> outcome',
    'ownStored && ownOn ==> !outcome',
    'ownStored && !ownOn ==> outcome === takesBack',
  ]),
  route('doctor/checks/stored-schedules.ts', 'refreshFix(anyOff, combinedOn)', [
    // A combined refresh restarts every job that is off, so it is offered only while none is. A broken one never stays on beside the jobs' own schedules.
    '(outcome === "combined") === !anyOff',
    '(outcome === "own-and-remove") === (anyOff && combinedOn)',
    '(outcome === "own") === (anyOff && !combinedOn)',
  ]),
  route('schedule-utils.ts', 'calendarRefusalReason(zoneKnown, readable, hasNextDate)', [
    // A calendar fires only with all three. An unknown zone is named first, because no other fix helps until it is known.
    '(outcome === null) === (zoneKnown && readable && hasNextDate)',
    '(outcome === "timezone-unknown") === !zoneKnown',
    '(outcome === "calendar-unreadable") === (zoneKnown && !readable)',
    '(outcome === "calendar-never-runs") === (zoneKnown && readable && !hasNextDate)',
  ], { output: 'string | null' }),
  route('doctor/checks/schedules.ts', 'offeredFix(needed, pausable)', [
    // Only a row `canPause` accepts is offered a pause, and a schedule nothing needs is never set again.
    '(outcome === "remove") === !needed',
    '(outcome === "set-or-pause") === (needed && pausable)',
    '(outcome === "set-or-remove") === (needed && !pausable)',
  ]),
  route('doctor/checks/schedules.ts', 'suggestedPreset(kind)', [
    // A suggested cadence never puts a paid sweep, a site scan or a backlink sync on a daily timer.
    '(outcome === "weekly") === (kind === "answer-visibility" || kind === "site-audit" || kind === "backlinks-sync")',
    'outcome === "weekly" || outcome === "daily"',
  ]),
  route('content.ts', 'winnabilityClassRank(winnabilityClass)', [
    'winnabilityClass !== "ownable" ? outcome === 1 : outcome === 0',
  ], { strings: ['WinnabilityClass'], output: 'number' }),
]
