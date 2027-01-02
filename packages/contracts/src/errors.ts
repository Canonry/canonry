import { shellQuote } from './shell.js'

export type ErrorCode =
  | 'NOT_FOUND'
  | 'ALREADY_EXISTS'
  | 'CONFLICT'
  | 'UNKNOWN_OUTCOME'
  | 'VALIDATION_ERROR'
  | 'AUTH_REQUIRED'
  | 'AUTH_INVALID'
  | 'FORBIDDEN'
  | 'QUOTA_EXCEEDED'
  | 'PROVIDER_ERROR'
  | 'PROVIDER_AUTH'
  | 'NO_PROVIDER'
  | 'NO_QUERIES'
  | 'PROVIDERS_FAILING'
  | 'RUN_IN_PROGRESS'
  | 'OPERATION_IN_PROGRESS'
  | 'UNSUPPORTED_KIND'
  | 'RUN_NOT_CANCELLABLE'
  | 'RUN_CANCELLED'
  | 'NOT_IMPLEMENTED'
  | 'INTERNAL_ERROR'
  | 'INTEGRATION_NOT_CONNECTED'
  | 'DELIVERY_FAILED'
  | 'AGENT_BUSY'
  | 'MISSING_DEPENDENCY'
  | 'RUNTIME_STATE_MISSING'
  | 'SCHEDULE_VERSION_CONFLICT'
  | 'PROJECT_REVISION_CONFLICT'
  | 'MEASUREMENT_PLAN_REVISION_CONFLICT'
  | 'MEASUREMENT_COMPILED_CHECKSUM_CONFLICT'
  | 'MEASUREMENT_RUN_REVISION_MISMATCH'
  | 'MEASUREMENT_DRAFT_ETAG_REQUIRED'
  | 'MEASUREMENT_DRAFT_ETAG_STALE'
  | 'MEASUREMENT_IDEMPOTENCY_KEY_REQUIRED'
  | 'MEASUREMENT_IDEMPOTENCY_KEY_CONFLICT'
  | 'QUERY_TRACKING_PREVIEW_STALE'
  | 'EMBED_QUERY_LIMIT'
  | 'RESEARCH_DAILY_LIMIT_EXCEEDED'
  | 'RUN_FILL_REFUSED'
  | 'RUN_FILL_IN_PROGRESS'
  | 'STORED_ONLY_REFUSED'

export class AppError extends Error {
  readonly code: ErrorCode
  readonly statusCode: number
  readonly details?: Record<string, unknown>

  constructor(
    code: ErrorCode,
    message: string,
    statusCode: number,
    details?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'AppError'
    this.code = code
    this.statusCode = statusCode
    this.details = details
  }

  toJSON() {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
      },
    }
  }
}

export function notFound(entity: string, id: string): AppError {
  return new AppError('NOT_FOUND', `${entity} '${id}' not found`, 404)
}

export function alreadyExists(entity: string, id: string): AppError {
  return new AppError('ALREADY_EXISTS', `${entity} '${id}' already exists`, 409)
}

export function conflict(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('CONFLICT', message, 409, details)
}

export function unknownOutcome(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('UNKNOWN_OUTCOME', message, 502, details)
}

export function validationError(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('VALIDATION_ERROR', message, 400, details)
}

/**
 * An integration the caller asked to sync was never connected for this
 * project. Still a 400 with the caller's message, but with its own code so
 * a scheduled refresh can tell "nothing to sync" apart from a real failure
 * without matching on message text.
 */
export function integrationNotConnected(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('INTEGRATION_NOT_CONNECTED', message, 400, details)
}

export function authRequired(message = 'Authentication required'): AppError {
  return new AppError('AUTH_REQUIRED', message, 401)
}

export function authInvalid(): AppError {
  return new AppError('AUTH_INVALID', 'Invalid API key', 401)
}

export function forbidden(message = 'Forbidden', details?: Record<string, unknown>): AppError {
  return new AppError('FORBIDDEN', message, 403, details)
}

export function storedOnlyRefused(message = 'Stored-only mode refuses live or write operations', details?: Record<string, unknown>): AppError {
  return new AppError('STORED_ONLY_REFUSED', message, 403, details)
}

/**
 * A limit refused the request. Pass `message` when the limit is local and
 * known (a read already running, an interval not yet over), so the caller
 * reads which one and when to retry instead of a bare "quota exceeded".
 */
export function quotaExceeded(metric: string, details?: Record<string, unknown>, message?: string): AppError {
  return new AppError('QUOTA_EXCEEDED', message ?? `Quota exceeded for ${metric}`, 429, details)
}

export function researchDailyLimitExceeded(
  projectName: string,
  limit: number,
  date: string,
): AppError {
  return new AppError(
    'RESEARCH_DAILY_LIMIT_EXCEEDED',
    `The shared research run limit for this project has been reached today (${limit}). Try again tomorrow or ask an administrator.`,
    429,
    { projectName, limit, date },
  )
}

export function providerError(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('PROVIDER_ERROR', message, 502, details)
}

/** The `details.reason` of a `PROVIDER_ERROR` that a third party's rate limit caused. */
export const PROVIDER_RATE_LIMITED_REASON = 'provider-rate-limited'

/**
 * A third-party service (Google, Bing, an answer provider) turned away one of
 * Canonry's own calls as a rate limit, after whatever retries its client makes.
 *
 * This is `PROVIDER_ERROR` (502), never `QUOTA_EXCEEDED` (429). The caller did
 * nothing wrong and the limit passes, so the CLI exits 2 (worth retrying
 * later), as it does for the same throttle on one item of a batch. A 429 would
 * also tell an HTTP client that it was the one sending too fast.
 * `QUOTA_EXCEEDED` is kept for Canonry's own limits on the caller (the request
 * budget, sign-in attempts, daily caps) and for a provider gate that waiting
 * does not lift. The reason lets a caller tell a throttle from an outage
 * without reading the message.
 */
export function providerRateLimited(message: string, details?: Record<string, unknown>): AppError {
  return providerError(message, { ...details, reason: PROVIDER_RATE_LIMITED_REASON })
}

/**
 * True for the error `providerRateLimited` builds, in any shape that carries
 * `code` and `details`: an `AppError`, a CLI error, or a client's copy of the
 * API envelope.
 */
export function isProviderRateLimited(err: unknown): boolean {
  if (err === null || typeof err !== 'object') return false
  const { code, details } = err as { code?: unknown; details?: unknown }
  return code === 'PROVIDER_ERROR'
    && details !== null
    && typeof details === 'object'
    && (details as { reason?: unknown }).reason === PROVIDER_RATE_LIMITED_REASON
}

/**
 * An upstream answer provider rejected our credentials.
 *
 * Deliberately NOT `authInvalid`: that is 401 and means the CALLER's canonry
 * key is bad, and the dashboard's response interceptor treats any 401 as an
 * expired session and signs the user out. A stale Gemini key must never log
 * someone out of their own instance, so this is a 502 like every other
 * upstream failure, with its own code so callers can tell it apart from a
 * network blip.
 */
export function providerAuthError(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('PROVIDER_AUTH', message, 502, details)
}

/**
 * How to make an answer provider runnable: save its key in Settings, or with
 * the CLI. Every refusal whose cause is a missing provider ends with it.
 */
export const PROVIDER_SETUP_STEPS = 'Add a provider key in Settings. From the CLI: `canonry settings provider <name> --api-key <key>`.'

export function noProvider(projectName: string, details?: Record<string, unknown>): AppError {
  return new AppError(
    'NO_PROVIDER',
    `No runnable answer provider is configured for '${projectName}'. ${PROVIDER_SETUP_STEPS}`,
    503,
    { ...details, reason: 'provider-not-configured', projectName, remediation: PROVIDER_SETUP_STEPS },
  )
}

/**
 * A snapshot with no provider selected found none configured that runs one:
 * the same cause, code and status as a run with no provider, without the
 * project a snapshot does not have.
 */
export function noSnapshotProvider(): AppError {
  return new AppError(
    'NO_PROVIDER',
    `No answer provider that runs snapshots is configured. ${PROVIDER_SETUP_STEPS}`,
    503,
    { reason: 'provider-not-configured', remediation: PROVIDER_SETUP_STEPS },
  )
}

/**
 * Every provider a run would use has failed run after run on its account (a
 * rejected key or no credit left), so queueing another would only spend
 * quota failing the same way. 422 like `NO_QUERIES`: the project cannot run as
 * configured, the operator fixes it, and the CLI exits 1. Never 401, which the
 * dashboard reads as an expired session.
 */
export function providersFailing(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('PROVIDERS_FAILING', message, 422, details)
}

export function noQueries(projectName: string): AppError {
  return new AppError(
    'NO_QUERIES',
    `Project '${projectName}' has no tracked queries. Add at least one query before starting a run.`,
    422,
    { projectName },
  )
}

/**
 * How to get past a run that is still queued or running: wait for it, or
 * cancel it where the CLI can. The plain step comes first, since the
 * dashboard shows this message too; the CLI command follows, with the
 * project name shell-quoted so it copies as one argument.
 */
function activeRunRemediation(projectName: string, kind: string, activeRunId?: string): string {
  const project = shellQuote(projectName)
  if (kind === 'research') {
    return activeRunId
      ? `Wait for it to finish, then retry. From the CLI: \`canonry research show ${project} ${shellQuote(activeRunId)}\`.`
      : `Wait for it to finish, then retry. From the CLI: \`canonry research list ${project}\`.`
  }
  return activeRunId
    ? `Wait for it to finish or cancel it, then retry. From the CLI: \`canonry run show ${shellQuote(activeRunId)}\`, or \`canonry run cancel ${project} ${shellQuote(activeRunId)}\`.`
    : `Wait for it to finish or cancel it, then retry. From the CLI: \`canonry run cancel ${project}\`.`
}

/**
 * A schedule refused because its kind calls no answer engine, so it takes no
 * providers: integration, traffic and backlinks syncs, site audits and SEO.
 */
export function providersNotApplicable(kind: string): AppError {
  const remediation = 'Send the schedule without providers. From the CLI: leave out `--provider`.'
  return validationError(`"providers" is not valid for kind "${kind}". ${remediation}`, {
    reason: 'providers-not-applicable', kind, remediation,
  })
}

export function runInProgress(projectName: string, kind = 'answer-visibility', activeRunId?: string): AppError {
  const remediation = activeRunRemediation(projectName, kind, activeRunId)
  return new AppError(
    'RUN_IN_PROGRESS',
    `A '${kind}' run${activeRunId ? ` (${activeRunId})` : ''} is already in progress for '${projectName}'. ${remediation}`,
    409,
    { projectName, kind, ...(activeRunId ? { activeRunId } : {}), reason: 'run-in-progress', remediation },
  )
}

/**
 * A run that stopped before it finished: a caller cancelled it, or a newer run
 * of the same work superseded it. `details.reason` says which. The message says
 * what the run kept: some syncs stop before they store anything, and a GA4 sync
 * keeps what it saved before the cancel.
 */
export function runCancelled(runId: string, message: string, details?: Record<string, unknown>): AppError {
  return new AppError('RUN_CANCELLED', message, 409, { ...details, runId })
}

/**
 * A query edit refused because a sweep without a measurement plan is queued
 * or running: it reads the tracked queries as they are, so they are locked
 * until it ends. The caller never asked for a run, so the message says what
 * is locked and why rather than only that a run exists.
 */
export function trackedQueriesLockedByRun(projectName: string, activeRunId: string): AppError {
  const remediation = activeRunRemediation(projectName, 'answer-visibility', activeRunId)
  return new AppError(
    'RUN_IN_PROGRESS',
    `Tracked queries for '${projectName}' can't change while sweep ${activeRunId} is queued or running. ${remediation}`,
    409,
    { projectName, kind: 'answer-visibility', activeRunId, reason: 'queries-locked-by-run', remediation },
  )
}

/** What a Google OAuth client is needed for: the source to connect next, or null when the caller is already connecting. */
export type GoogleOAuthTarget = 'gsc' | 'ga4' | 'gbp' | null

const GOOGLE_OAUTH_CONNECT: Record<Exclude<GoogleOAuthTarget, null>, { dashboard: string; cli: string }> = {
  gsc: { dashboard: 'connect Search Console from the project', cli: '`canonry google connect <project>`' },
  ga4: { dashboard: 'connect Google Analytics from the project', cli: '`canonry google connect <project> --type ga4`' },
  gbp: { dashboard: 'connect Business Profile from the project', cli: '`canonry gbp connect <project>`' },
}

/**
 * `--target server` sets the client on the server the CLI talks to, local or
 * remote, and takes effect without a restart. The command's default writes
 * only this machine's config file, which a remote server never reads.
 */
const SET_GOOGLE_CLIENT_COMMAND = '`canonry settings google --client-id <id> --client-secret <secret> --target server`'

/**
 * The setup steps for an instance with no Google OAuth client: set it in
 * Settings, then connect the source the caller was after. Pass null where
 * the caller is already connecting and only needs to retry (Google Ads and
 * Tag Manager fall back to this client).
 */
export function googleOAuthSetupSteps(target: GoogleOAuthTarget = 'gsc'): string {
  if (!target) return `Set the Google OAuth client in Settings, then retry. From the CLI: ${SET_GOOGLE_CLIENT_COMMAND}.`
  const connect = GOOGLE_OAUTH_CONNECT[target]
  return `Set the Google OAuth client in Settings, then ${connect.dashboard}. From the CLI: ${SET_GOOGLE_CLIENT_COMMAND}, then ${connect.cli}.`
}

/** Google OAuth client credentials are missing from this instance's config. */
export function googleOAuthNotConfigured(target?: GoogleOAuthTarget): AppError {
  const remediation = googleOAuthSetupSteps(target)
  return validationError(`Google OAuth is not configured on this instance. ${remediation}`, {
    reason: 'google-oauth-not-configured',
    remediation,
  })
}

/**
 * Canonry's own Google app can sign in for this source, but the tokens would
 * return over plain http to another computer, where others could read them.
 */
export function googleSignInNeedsSafeAddress(target: GoogleOAuthTarget): AppError {
  const remediation = `Open Canonry at an https address, or at http://localhost on the computer that runs it, or use your own Google app. ${googleOAuthSetupSteps(target)}`
  return validationError(`The built-in Google sign-in needs a safe address to return to. ${remediation}`, {
    reason: 'google-oauth-not-configured',
    remediation,
  })
}

/** The connection was made with Canonry's own Google app, whose sign-in service is turned off here. */
export function builtInGoogleSignInOff(target: GoogleOAuthTarget): AppError {
  const remediation = `Remove CANONRY_GOOGLE_SIGN_IN_SERVICE=off from the server's environment, or use your own Google app. ${googleOAuthSetupSteps(target)}`
  return validationError(`This connection uses the built-in Google sign-in, which is turned off on this server. ${remediation}`, {
    reason: 'google-oauth-not-configured',
    remediation,
  })
}

/** How a project moves to an own Google app. Once one is saved, connecting again is all that is left. */
function ownGoogleAppSteps(projectName: string, ownAppSaved: boolean): string {
  return ownAppSaved
    ? connectSteps('gsc', projectName, { reconnect: true })
    : `Use your own Google app. ${googleOAuthSetupSteps('gsc')}`
}

/** The built-in Google sign-in only reads Search Console. `action` says what was refused. */
export function googleOwnAppNeeded(action: string, projectName: string, ownAppSaved: boolean): AppError {
  const remediation = ownGoogleAppSteps(projectName, ownAppSaved)
  return validationError(`The built-in Google sign-in can only read Search Console, so it cannot ${action}. ${remediation}`, {
    reason: 'google-own-app-needed',
    remediation,
  })
}

/** A source a refusal can send the caller to connect. */
export type ConnectableIntegration =
  | 'gsc'
  | 'ga4'
  | 'gbp'
  | 'bing'
  | 'openai-ads'
  | 'wordpress'
  | 'traffic-cloud-run'
  | 'traffic-wordpress'
  | 'traffic-vercel'
  | 'traffic-cloudflare'
  | 'cdp'

const SERVER_TRAFFIC_TAB = "the project's Server traffic tab"

/**
 * How each source is connected: the dashboard action, or null where only the
 * CLI connects it (OpenAI Ads, WordPress publishing), and the CLI command with
 * every required option, for a project argument that is already shell-quoted.
 */
const CONNECT_STEPS: Record<ConnectableIntegration, { dashboard: string | null; cli: (project: string) => string }> = {
  gsc: { dashboard: 'Connect Google Search Console from the project', cli: project => `\`canonry google connect ${project}\`` },
  ga4: {
    dashboard: 'Connect Google Analytics 4 from the project',
    cli: project => `\`canonry ga connect ${project} --property-id <id> --key-file <path>\` with a service account key, or \`canonry google connect ${project} --type ga4\`, then \`canonry ga connect ${project} --property-id <id>\``,
  },
  gbp: { dashboard: 'Connect Google Business Profile from the project', cli: project => `\`canonry gbp connect ${project}\`` },
  bing: { dashboard: 'Connect Bing Webmaster Tools from the project', cli: project => `\`canonry bing connect ${project} --sign-in\`, or with \`--api-key <key>\`` },
  'openai-ads': { dashboard: null, cli: project => `\`canonry ads connect ${project} --api-key <sdk-key>\`` },
  wordpress: { dashboard: null, cli: project => `\`canonry wordpress connect ${project} --url <url> --user <user> --app-password <password>\`` },
  'traffic-cloud-run': { dashboard: `Connect Cloud Run from ${SERVER_TRAFFIC_TAB}`, cli: project => `\`canonry traffic connect cloud-run ${project} --gcp-project <id>\`` },
  'traffic-wordpress': {
    dashboard: `Connect WordPress from ${SERVER_TRAFFIC_TAB}`,
    cli: project => `\`canonry traffic connect wordpress ${project} --url <wp-site-url> --username <wp-user> --app-password-file <path>\``,
  },
  'traffic-vercel': {
    dashboard: `Connect Vercel from ${SERVER_TRAFFIC_TAB}`,
    cli: project => `\`canonry traffic connect vercel ${project} --project-id <prj> --team-id <team> --token-file <path>\``,
  },
  'traffic-cloudflare': {
    dashboard: `Follow the Cloudflare steps in ${SERVER_TRAFFIC_TAB}`,
    cli: project => `\`canonry traffic connect cloudflare ${project} --zone-id <id> --account-id <id>\``,
  },
  // Chrome serves the whole instance, and the CLI saves its endpoint to the
  // config file, which the running server reads when it starts.
  cdp: { dashboard: 'Connect Chrome in Settings', cli: () => '`canonry cdp connect`, then restart the server' },
}

/**
 * The next step for a source that is not connected: the dashboard action
 * where one exists, then the CLI command with the project filled in
 * (shell-quoted), or `<project>` where the refusing code does not know it.
 * `reconnect` words it for a connection that exists but must be made again
 * (a revoked grant, a missing scope).
 */
export function connectSteps(integration: ConnectableIntegration, projectName?: string, options: { reconnect?: boolean } = {}): string {
  const step = CONNECT_STEPS[integration]
  const command = step.cli(projectName === undefined ? '<project>' : shellQuote(projectName))
  if (!step.dashboard) return `${options.reconnect ? 'Reconnect' : 'Connect'} it from the CLI: ${command}.`
  const dashboard = options.reconnect ? step.dashboard.replace(/^Connect /, 'Reconnect ') : step.dashboard
  return `${dashboard}. From the CLI: ${command}.`
}

/**
 * A refusal whose cause is a source that is not connected. The caller keeps
 * its own error factory, so the code it answered with before stays the same;
 * the message ends with how to connect it, and `details` says the same.
 */
export function notConnectedRefusal(
  factory: (message: string, details: Record<string, unknown>) => AppError,
  cause: string,
  integration: ConnectableIntegration,
  projectName?: string,
): AppError {
  const remediation = connectSteps(integration, projectName)
  return factory(`${cause} ${remediation}`, { reason: 'integration-not-connected', integration, remediation })
}

export function webAnalyticsNotConnected(project: string, provider?: string, targetKey?: string): AppError {
  const scope = targetKey === undefined ? '' : ` --target-key ${shellQuote(targetKey)}`
  const source = provider === undefined ? '<id>' : shellQuote(provider)
  const remediation = `Run \`canonry web-analytics connect ${shellQuote(project)} --provider ${source}${scope} --credentials-file <path>\`.`
  const cause = targetKey !== undefined
    ? `No ${provider ?? 'web analytics'} connection is bound to Property "${targetKey}" in project "${project}".`
    : provider === undefined
      ? `No web analytics provider is connected to project "${project}".`
      : `${provider} is not connected to project "${project}".`
  return integrationNotConnected(`${cause} ${remediation}`, { reason: 'integration-not-connected', integration: 'web-analytics', remediation })
}

export function operationInProgress(
  message: string,
  details?: Record<string, unknown>,
): AppError {
  return new AppError('OPERATION_IN_PROGRESS', message, 409, details)
}

export function scheduleVersionConflict(
  expectedUpdatedAt: string | null,
  actualUpdatedAt: string | null,
): AppError {
  return new AppError(
    'SCHEDULE_VERSION_CONFLICT',
    'The schedule changed since it was loaded. Reload it before saving.',
    409,
    { expectedUpdatedAt, actualUpdatedAt },
  )
}

export function projectRevisionConflict(expected: number, actual: number): AppError {
  return new AppError(
    'PROJECT_REVISION_CONFLICT',
    'The project changed since it was loaded. Reload it before saving.',
    409,
    { expected, actual },
  )
}

export function measurementPlanRevisionConflict(
  expectedActiveRevision: number | null,
  actualActiveRevision: number | null,
): AppError {
  return new AppError(
    'MEASUREMENT_PLAN_REVISION_CONFLICT',
    'The active measurement plan changed. Reload it before publishing.',
    409,
    { expectedActiveRevision, actualActiveRevision },
  )
}

/**
 * The recompile at publish time produced different content than the operator
 * reviewed. Nothing is written: republishing a document nobody looked at is the
 * failure this prevents.
 */
export function measurementCompiledChecksumConflict(
  expectedCompiledChecksum: string,
  actualCompiledChecksum: string,
): AppError {
  return new AppError(
    'MEASUREMENT_COMPILED_CHECKSUM_CONFLICT',
    'The compiled measurement plan changed after it was reviewed. Reload the review and publish again.',
    409,
    { expectedCompiledChecksum, actualCompiledChecksum },
  )
}

/**
 * A report was asked to display a run pinned to a different plan revision.
 * Joining across revisions would compare two different sets of questions, so
 * the request is refused rather than answered with a mixed basis.
 */
export function measurementRunRevisionMismatch(
  runId: string,
  runRevision: number,
  activeRevision: number | null,
): AppError {
  return new AppError(
    'MEASUREMENT_RUN_REVISION_MISMATCH',
    `Run '${runId}' measured plan revision ${runRevision}, not the active revision. Select a run pinned to the active revision.`,
    422,
    { runId, runRevision, activeRevision },
  )
}

/** A draft mutation arrived without `If-Match`, so it cannot be shown to be acting on what the caller saw. */
export function measurementDraftEtagRequired(): AppError {
  return new AppError(
    'MEASUREMENT_DRAFT_ETAG_REQUIRED',
    'This action requires the current draft ETag in `If-Match`. Reload the draft and retry.',
    428,
  )
}

export function measurementDraftEtagStale(expectedEtag: string, actualEtag: string): AppError {
  return new AppError(
    'MEASUREMENT_DRAFT_ETAG_STALE',
    'The measurement draft changed since it was loaded. Reload it and retry.',
    412,
    { expectedEtag, actualEtag },
  )
}

export function measurementIdempotencyKeyRequired(operation: string): AppError {
  return new AppError(
    'MEASUREMENT_IDEMPOTENCY_KEY_REQUIRED',
    `The '${operation}' action requires an \`Idempotency-Key\` header.`,
    400,
    { operation },
  )
}

/** Same key, different content: replaying a receipt over a changed request would silently apply the wrong one. */
export function measurementIdempotencyKeyConflict(operation: string): AppError {
  return new AppError(
    'MEASUREMENT_IDEMPOTENCY_KEY_CONFLICT',
    `The \`Idempotency-Key\` for '${operation}' was already used with a different request body.`,
    409,
    { operation },
  )
}

/**
 * A query-control review includes live query rows as well as the active plan,
 * so a plan-revision conflict alone is not enough to guard its publication.
 */
export function queryTrackingPreviewStale(
  expectedWorkspaceVersion: string,
  actualWorkspaceVersion: string,
): AppError {
  return new AppError(
    'QUERY_TRACKING_PREVIEW_STALE',
    'The query workspace changed after this preview. Reload the review and publish again.',
    409,
    { expectedWorkspaceVersion, actualWorkspaceVersion },
  )
}

/** An embedded dashboard's change would track more queries than its plan allows. */
export function embedQueryLimitReached(limit: number, attempted: number): AppError {
  return new AppError(
    'EMBED_QUERY_LIMIT',
    `This dashboard can track up to ${limit} queries. Remove one to add another.`,
    409,
    { limit, attempted },
  )
}

export function runNotCancellable(runId: string, status: string): AppError {
  return new AppError('RUN_NOT_CANCELLABLE', `Run '${runId}' is already in terminal state '${status}' and cannot be cancelled`, 409)
}

export function unsupportedKind(kind: string): AppError {
  return new AppError('UNSUPPORTED_KIND', `Kind '${kind}' is not supported in this version`, 400)
}

export function notImplemented(message: string): AppError {
  return new AppError('NOT_IMPLEMENTED', message, 501)
}

export function deliveryFailed(message: string): AppError {
  return new AppError('DELIVERY_FAILED', message, 502)
}

export function agentBusy(projectName: string): AppError {
  return new AppError(
    'AGENT_BUSY',
    `Aero is already running a turn for '${projectName}'. Retry after the current turn settles.`,
    409,
  )
}

export function missingDependency(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('MISSING_DEPENDENCY', message, 422, details)
}

export function internalError(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('INTERNAL_ERROR', message, 500, details)
}

/**
 * Fires when a runtime-essential file (DB or config) the daemon opened at
 * boot has been removed from disk while the daemon is still running. SQLite
 * holds the inode open through `unlink`, so the daemon would otherwise keep
 * serving stale data from an orphaned file with no surfacing — operator
 * deletes `~/.canonry/data.db` expecting a clean slate, daemon happily
 * returns the old projects, UI looks wrong. This 503 fails loud so the
 * operator knows to restart `canonry serve`.
 */
export function runtimeStateMissing(message: string, details?: Record<string, unknown>): AppError {
  return new AppError('RUNTIME_STATE_MISSING', message, 503, details)
}

/**
 * Render an unknown caught value as human-readable text for a log line, an
 * error field, or a message to the operator.
 *
 * `catch (err)` binds `unknown`, and the reflex is
 * `err instanceof Error ? err.message : String(err)`. That `String(err)` is
 * the problem: a thrown plain object renders `[object Object]`, so the one
 * line written to explain a failure explains nothing, and the detail is gone
 * by the time anyone reads it. Rejected promises from HTTP and SDK layers
 * throw non-`Error` objects often enough for this to be the common case, not
 * the exotic one.
 *
 * Never throws — a helper on the failure path that can itself fail would
 * replace a logged error with a crash.
 */
export function describeError(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  if (err === null || err === undefined) return 'unknown error'
  try {
    // lib.es5.d.ts types this `string`, but it genuinely returns `undefined`
    // for a function or symbol input. The assertion corrects the lib, so the
    // guard below is real rather than "unnecessary".
    const json = JSON.stringify(err) as string | undefined
    if (json !== undefined) return json
  } catch {
    // Circular references and BigInt both make JSON.stringify throw.
  }
  try {
    // The one intentional base-to-string in the monorepo. Reaching it means
    // JSON.stringify already declined the value, so '[object Object]' here is
    // the floor rather than the careless default the rule exists to catch.
    // eslint-disable-next-line @typescript-eslint/no-base-to-string
    return String(err)
  } catch {
    // A null-prototype or throwing-`toString` object cannot be stringified.
    return 'unknown error'
  }
}

/** Upper-case Node and undici error codes: `ECONNREFUSED`, `UND_ERR_CONNECT_TIMEOUT`, `ERR_SSL_…`, `CERT_HAS_EXPIRED`. */
const NETWORK_ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/
const MAX_CAUSE_DEPTH = 5
const RESOLVE_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ENODATA'])
const CONNECT_CODES = new Set(['ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'])

interface NetworkCause {
  code: string
  syscall: string | null
  hostname: string | null
  address: string | null
  port: number | null
}

function stringField(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

/** The first coded error on the error itself, its `cause` chain, or an AggregateError's first member. */
function findNetworkCause(err: unknown): NetworkCause | null {
  let node: unknown = err
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && node !== null && typeof node === 'object'; depth++) {
    const record = node as { code?: unknown; syscall?: unknown; hostname?: unknown; address?: unknown; port?: unknown; cause?: unknown; errors?: unknown }
    if (typeof record.code === 'string' && NETWORK_ERROR_CODE.test(record.code)) {
      return {
        code: record.code,
        syscall: stringField(record.syscall),
        hostname: stringField(record.hostname),
        address: stringField(record.address),
        port: typeof record.port === 'number' && Number.isInteger(record.port) ? record.port : null,
      }
    }
    node = record.cause ?? (Array.isArray(record.errors) ? (record.errors as unknown[])[0] : undefined)
  }
  return null
}

/**
 * Network failures that usually clear within seconds: a DNS lookup the
 * resolver could not answer right now, or a connection that was refused,
 * reset or timed out before a response. Many jobs starting in the same second
 * is enough to cause one. Worth one quick retry for a request that is safe to
 * repeat; never a reason to retry an HTTP error response.
 */
const TRANSIENT_NETWORK_CODES = new Set([
  'EAI_AGAIN', 'ENOTFOUND', 'ESERVFAIL', 'ETIMEOUT',
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'EHOSTUNREACH', 'ENETUNREACH',
])

export function isTransientNetworkError(err: unknown): boolean {
  const cause = findNetworkCause(err)
  return cause !== null && TRANSIENT_NETWORK_CODES.has(cause.code)
}

function requestHostname(requestUrl: string | URL | undefined): string | null {
  if (requestUrl === undefined) return null
  try {
    return stringField(new URL(requestUrl).hostname)
  } catch {
    return null
  }
}

/**
 * Render a rejected `fetch` with the network cause it hides.
 *
 * Node's fetch (undici) rejects every transport failure with the same
 * `TypeError: fetch failed` and puts the reason on `error.cause`: a DNS miss
 * (`ENOTFOUND`), a refused or reset connection, a connect timeout
 * (`UND_ERR_CONNECT_TIMEOUT`), a TLS failure (`ERR_SSL_…`). The bare message
 * cannot tell a host DNS filter that null-routes an API host from a provider
 * outage, so a sync that failed for weeks recorded only "fetch failed".
 *
 * Appends the first error code on the error or its cause chain, the host, and
 * the dialed address: `fetch failed (ECONNREFUSED connecting to
 * api.example.com at 0.0.0.0:443)`. Only the hostname of `requestUrl` is read,
 * never its path or query, and no cause message, header, or body is copied,
 * so the result carries no more secret material than `describeError(err)`.
 * Without a code anywhere it returns `describeError(err)` unchanged. Never
 * throws.
 */
export function describeFetchError(err: unknown, requestUrl?: string | URL): string {
  const message = describeError(err)
  let cause: NetworkCause | null
  try {
    cause = findNetworkCause(err)
  } catch {
    // A throwing getter on a foreign error object; the plain message stands.
    return message
  }
  if (!cause) return message

  const host = cause.hostname ?? requestHostname(requestUrl)
  const resolving = cause.syscall === 'getaddrinfo' || RESOLVE_CODES.has(cause.code)
  const connecting = cause.syscall === 'connect' || CONNECT_CODES.has(cause.code)
  const verb = resolving ? 'resolving' : connecting ? 'connecting to' : 'calling'
  const address = cause.address && cause.address !== host
    ? `${cause.address.includes(':') ? `[${cause.address}]` : cause.address}${cause.port !== null ? `:${cause.port}` : ''}`
    : null
  const parts = [cause.code, host ? `${verb} ${host}` : null, address ? `at ${address}` : null]
  return `${message} (${parts.filter((part): part is string => part !== null).join(' ')})`
}

/**
 * Whether a request got no answer at all, so the caller learned nothing about
 * what it asked. Node's fetch (undici) rejects every transport failure (DNS,
 * connect, reset, TLS) as `TypeError: fetch failed`, and a request cut off by
 * its timeout rejects as a `TimeoutError` (`AbortSignal.timeout`) or an
 * `AbortError` (an `AbortController` aborted on a timer). An error built from
 * a response the server sent, or thrown before any request, returns false.
 */
export function isFetchTransportError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true
  return err instanceof TypeError && err.message === 'fetch failed'
}

/** Concise field-aware validation text for API and CLI error envelopes. */
export function formatValidationIssues(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string {
  return issues.map(issue => `${issue.path.length ? `${issue.path.map(String).join('.')}: ` : ''}${issue.message.replace(/\s+/g, ' ')}`).join('; ')
}
