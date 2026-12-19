import { describe, it, expect } from 'vitest'
import { AppError, connectSteps, describeError, describeFetchError, googleOAuthNotConfigured, googleOAuthSetupSteps, integrationNotConnected, isFetchTransportError, isProviderRateLimited, isTransientNetworkError, noProvider, noSnapshotProvider, notConnectedRefusal, notFound, PROVIDER_SETUP_STEPS, providerError, providersNotApplicable, providerRateLimited, queryTrackingPreviewStale, quotaExceeded, researchDailyLimitExceeded, runInProgress, trackedQueriesLockedByRun, validationError, webAnalyticsNotConnected } from '../src/errors.js'

describe('describeError', () => {
  it('returns the message of an Error', () => {
    expect(describeError(new Error('boom'))).toBe('boom')
    expect(describeError(new TypeError('bad type'))).toBe('bad type')
  })

  it('returns the message of an AppError subclass', () => {
    expect(describeError(notFound('Project', 'acme'))).toBe("Project 'acme' not found")
    expect(describeError(validationError('"queries" must be non-empty'))).toBe(
      '"queries" must be non-empty',
    )
    expect(describeError(new AppError('INTERNAL_ERROR', 'oops', 500))).toBe('oops')
  })

  it('preserves an empty Error message rather than substituting a placeholder', () => {
    // The caller threw an Error with nothing in it; inventing text here would
    // claim detail the throw site never provided.
    expect(describeError(new Error(''))).toBe('')
  })

  it('returns a thrown string unchanged', () => {
    expect(describeError('plain failure')).toBe('plain failure')
    expect(describeError('')).toBe('')
  })

  it('reports null and undefined as "unknown error"', () => {
    expect(describeError(null)).toBe('unknown error')
    expect(describeError(undefined)).toBe('unknown error')
  })

  it('serializes a plain object instead of rendering "[object Object]"', () => {
    // The whole point of the helper: String({code:'E'}) is '[object Object]',
    // which is the useless log line this replaces.
    expect(describeError({ code: 'E_LIMIT', message: 'rate limited' })).toBe(
      '{"code":"E_LIMIT","message":"rate limited"}',
    )
    expect(describeError({})).toBe('{}')
  })

  it('serializes an array', () => {
    expect(describeError([1, 'two'])).toBe('[1,"two"]')
    expect(describeError([])).toBe('[]')
  })

  it('renders primitives the way String() did, so migrated call sites do not change', () => {
    expect(describeError(42)).toBe('42')
    expect(describeError(0)).toBe('0')
    expect(describeError(true)).toBe('true')
    expect(describeError(false)).toBe('false')
  })

  it('falls back to String() when JSON.stringify throws on a circular reference', () => {
    const circular: Record<string, unknown> = { name: 'loop' }
    circular.self = circular
    expect(describeError(circular)).toBe('[object Object]')
  })

  it('falls back to String() when JSON.stringify throws on a BigInt', () => {
    expect(describeError(BigInt(7))).toBe('7')
  })

  it('falls back to String() when JSON.stringify returns undefined', () => {
    // Functions and symbols are not JSON-representable.
    expect(describeError(Symbol('token'))).toBe('Symbol(token)')
    expect(describeError(function named() {})).toContain('named')
  })

  it('reports "unknown error" when the value cannot be stringified at all', () => {
    // Circular AND null-prototype: JSON.stringify throws, then String() throws
    // too. The helper must still return, not propagate a second failure out of
    // the catch block that was handling the first one.
    const hostile = Object.create(null) as Record<string, unknown>
    hostile.self = hostile
    expect(describeError(hostile)).toBe('unknown error')
  })

  it('never throws, whatever it is handed', () => {
    const throwingToString = {
      toString() {
        throw new Error('nope')
      },
      toJSON() {
        throw new Error('also nope')
      },
    }
    expect(() => describeError(throwingToString)).not.toThrow()
    expect(describeError(throwingToString)).toBe('unknown error')
  })

  it('uses a custom toJSON when the value defines one', () => {
    expect(describeError({ toJSON: () => ({ reason: 'quota' }) })).toBe('{"reason":"quota"}')
  })

  it('serializes an AppError-shaped plain object thrown by a non-Error path', () => {
    expect(describeError({ error: { code: 'NOT_FOUND', message: 'gone' } })).toBe(
      '{"error":{"code":"NOT_FOUND","message":"gone"}}',
    )
  })
})

// Shapes Node's fetch (undici) rejects with: a `TypeError('fetch failed')`
// whose `cause` is the system or undici error that names the failure.
function fetchFailed(cause: unknown): TypeError {
  return new TypeError('fetch failed', { cause })
}

describe('describeFetchError', () => {
  it('names a refused connection, the host, and the dialed address (a DNS filter answering 0.0.0.0)', () => {
    const err = fetchFailed(Object.assign(new Error('connect ECONNREFUSED 0.0.0.0:443'), {
      errno: -111, code: 'ECONNREFUSED', syscall: 'connect', address: '0.0.0.0', port: 443,
    }))
    const text = describeFetchError(err, 'https://api.example.com/v1/customers:search?key=query-secret')
    expect(text).toBe('fetch failed (ECONNREFUSED connecting to api.example.com at 0.0.0.0:443)')
    expect(text).not.toContain('query-secret')
    expect(text).not.toContain('/v1')
  })

  it('names a DNS miss with the hostname the resolver was asked for', () => {
    const err = fetchFailed(Object.assign(new Error('getaddrinfo ENOTFOUND api.example.com'), {
      errno: -3008, code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: 'api.example.com',
    }))
    expect(describeFetchError(err)).toBe('fetch failed (ENOTFOUND resolving api.example.com)')
  })

  it.each([
    ['an undici connect timeout', 'UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error (attempted address: api.example.com:443, timeout: 10000ms)', 'fetch failed (UND_ERR_CONNECT_TIMEOUT connecting to api.example.com)'],
    ['a TLS alert', 'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR', 'SSL routines:ssl3_read_bytes:tlsv1 alert internal error', 'fetch failed (ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR calling api.example.com)'],
    ['a reset socket', 'ECONNRESET', 'read ECONNRESET', 'fetch failed (ECONNRESET calling api.example.com)'],
  ])('names %s by its code and the request host', (_label, code, message, expected) => {
    const err = fetchFailed(Object.assign(new Error(message), { code }))
    expect(describeFetchError(err, new URL('https://api.example.com/path'))).toBe(expected)
  })

  it('reads the first member of an AggregateError and brackets an IPv6 address', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED ::1:443'), {
      code: 'ECONNREFUSED', syscall: 'connect', address: '::1', port: 443,
    })
    const err = fetchFailed(new AggregateError([refused], 'all addresses failed'))
    expect(describeFetchError(err, 'https://api.example.com/')).toBe('fetch failed (ECONNREFUSED connecting to api.example.com at [::1]:443)')
  })

  it('copies no cause message text, only the code and host', () => {
    const err = fetchFailed(Object.assign(new Error('connect ECONNREFUSED for Bearer token-value'), { code: 'ECONNREFUSED' }))
    const text = describeFetchError(err, 'https://api.example.com/')
    expect(text).toBe('fetch failed (ECONNREFUSED connecting to api.example.com)')
    expect(text).not.toContain('token-value')
  })

  it('returns describeError unchanged when nothing carries a code', () => {
    expect(describeFetchError(new TypeError('fetch failed'), 'https://api.example.com/')).toBe('fetch failed')
    // AbortSignal.timeout rejects with a DOMException whose legacy `code` is a number.
    const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    expect(describeFetchError(timeout, 'https://api.example.com/')).toBe('The operation was aborted due to timeout')
    expect(describeFetchError('plain failure')).toBe('plain failure')
  })

  it('omits the host clause when there is no hostname and no parseable URL', () => {
    const err = fetchFailed(Object.assign(new Error('x'), { code: 'ECONNRESET' }))
    expect(describeFetchError(err, 'not a url')).toBe('fetch failed (ECONNRESET)')
  })

  it('never throws on a hostile cause', () => {
    const hostile = new TypeError('fetch failed')
    Object.defineProperty(hostile, 'cause', { get() { throw new Error('nope') } })
    expect(describeFetchError(hostile, 'https://api.example.com/')).toBe('fetch failed')
  })
})

describe('isFetchTransportError', () => {
  it('recognizes a request that got no answer', () => {
    expect(isFetchTransportError(fetchFailed(Object.assign(new Error('getaddrinfo ENOTFOUND api.example.com'), { code: 'ENOTFOUND' })))).toBe(true)
    expect(isFetchTransportError(new TypeError('fetch failed'))).toBe(true)
    expect(isFetchTransportError(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))).toBe(true)
    expect(isFetchTransportError(new DOMException('This operation was aborted', 'AbortError'))).toBe(true)
  })

  it('rejects an error built from a response, or thrown before any request', () => {
    class ProviderAuthError extends Error {}
    expect(isFetchTransportError(new ProviderAuthError('Token refresh failed (400): invalid_grant'))).toBe(false)
    expect(isFetchTransportError(new Error('invalid_grant'))).toBe(false)
    expect(isFetchTransportError(new TypeError('Failed to parse URL from not a url'))).toBe(false)
    expect(isFetchTransportError(Object.assign(new Error('unsupported key'), { code: 'ERR_OSSL_UNSUPPORTED' }))).toBe(false)
    expect(isFetchTransportError('fetch failed')).toBe(false)
    expect(isFetchTransportError(null)).toBe(false)
  })
})

describe('isTransientNetworkError', () => {
  it('recognizes lookups and connections that usually clear in a second, at any depth', () => {
    expect(isTransientNetworkError(fetchFailed(Object.assign(new Error('getaddrinfo EAI_AGAIN oauth2.googleapis.com'), { code: 'EAI_AGAIN' })))).toBe(true)
    expect(isTransientNetworkError(Object.assign(new Error('queryA ESERVFAIL example.com'), { code: 'ESERVFAIL' }))).toBe(true)
    expect(isTransientNetworkError(fetchFailed(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })))).toBe(true)
  })

  it('never treats an HTTP failure or an unrelated error as worth a retry', () => {
    expect(isTransientNetworkError(new Error('Token refresh failed (400): invalid_grant'))).toBe(false)
    expect(isTransientNetworkError(Object.assign(new Error('unsupported key'), { code: 'ERR_OSSL_UNSUPPORTED' }))).toBe(false)
    expect(isTransientNetworkError(Object.assign(new Error('queryAaaa ENODATA example.com'), { code: 'ENODATA' }))).toBe(false)
    expect(isTransientNetworkError(null)).toBe(false)
  })
})

describe('query tracking errors', () => {
  it('exposes only workspace fingerprints on a stale preview', () => {
    const error = queryTrackingPreviewStale('qtw_expected', 'qtw_actual')
    expect(error).toMatchObject({
      code: 'QUERY_TRACKING_PREVIEW_STALE',
      statusCode: 409,
      details: { expectedWorkspaceVersion: 'qtw_expected', actualWorkspaceVersion: 'qtw_actual' },
    })
    expect(error.details).toEqual({ expectedWorkspaceVersion: 'qtw_expected', actualWorkspaceVersion: 'qtw_actual' })
  })
})

describe('research errors', () => {
  it('returns a typed daily-limit error with operator-readable details', () => {
    expect(researchDailyLimitExceeded('demo', 20, '2026-09-08')).toMatchObject({
      code: 'RESEARCH_DAILY_LIMIT_EXCEEDED',
      statusCode: 429,
      details: { projectName: 'demo', limit: 20, date: '2026-09-08' },
    })
  })
})

// An agent reads the message (CLI text output prints nothing else) and
// branches on details: both carry the cause and the next step. The dashboard
// shows these messages too, so the plain step comes first and the CLI follows.
describe('errors that name their cause and next step', () => {
  it('providersNotApplicable names the kind, then says to send no providers, keeping the validation code', () => {
    const remediation = 'Send the schedule without providers. From the CLI: leave out `--provider`.'
    const error = providersNotApplicable('site-audit')
    expect(error).toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 })
    expect(error.message).toBe(`"providers" is not valid for kind "site-audit". ${remediation}`)
    expect(error.details).toEqual({ reason: 'providers-not-applicable', kind: 'site-audit', remediation })
  })

  it('runInProgress names the run, says wait or cancel, then gives the CLI, keeping the code', () => {
    const error = runInProgress('demo', 'answer-visibility', 'run-7')
    expect(error.code).toBe('RUN_IN_PROGRESS')
    expect(error.statusCode).toBe(409)
    const remediation = 'Wait for it to finish or cancel it, then retry. From the CLI: `canonry run show run-7`, or `canonry run cancel demo run-7`.'
    expect(error.message).toBe(`A 'answer-visibility' run (run-7) is already in progress for 'demo'. ${remediation}`)
    expect(error.details).toEqual({ projectName: 'demo', kind: 'answer-visibility', activeRunId: 'run-7', reason: 'run-in-progress', remediation })
  })

  it('shell-quotes a project name the CLI would split', () => {
    expect(runInProgress('Acme UK', 'answer-visibility', 'run-7').message).toContain("`canonry run cancel 'Acme UK' run-7`")
    expect(trackedQueriesLockedByRun("it's", 'run-7').message).toContain("`canonry run cancel 'it'\\''s' run-7`")
  })

  it('runInProgress without a run id still says what to do', () => {
    expect(runInProgress('demo').message).toBe("A 'answer-visibility' run is already in progress for 'demo'. Wait for it to finish or cancel it, then retry. From the CLI: `canonry run cancel demo`.")
  })

  it('a research run has no cancel command, so it is waited on, not cancelled', () => {
    const error = runInProgress('demo', 'research', 'research-1')
    expect(error.message).toBe("A 'research' run (research-1) is already in progress for 'demo'. Wait for it to finish, then retry. From the CLI: `canonry research show demo research-1`.")
    expect(error.message).not.toContain('cancel')
  })

  it('trackedQueriesLockedByRun says the queries are locked by a sweep the caller never asked for', () => {
    const error = trackedQueriesLockedByRun('demo', 'run-7')
    expect(error.code).toBe('RUN_IN_PROGRESS')
    expect(error.message).toBe("Tracked queries for 'demo' can't change while sweep run-7 is queued or running. Wait for it to finish or cancel it, then retry. From the CLI: `canonry run show run-7`, or `canonry run cancel demo run-7`.")
    expect(error.details).toMatchObject({ activeRunId: 'run-7', reason: 'queries-locked-by-run' })
  })

  it('googleOAuthNotConfigured points at Settings first, then the CLI, with the right connect step for each source', () => {
    // `--target server` writes the client to the server the CLI talks to; the default writes only the local config file.
    const setClient = '`canonry settings google --client-id <id> --client-secret <secret> --target server`'
    const error = googleOAuthNotConfigured()
    expect(error.code).toBe('VALIDATION_ERROR')
    expect(error.message).toBe(`Google OAuth is not configured on this instance. Set the Google OAuth client in Settings, then connect Search Console from the project. From the CLI: ${setClient}, then \`canonry google connect <project>\`.`)
    expect(error.details).toEqual({ reason: 'google-oauth-not-configured', remediation: googleOAuthSetupSteps() })
    // GA4 connects with --type ga4; pointing it at Search Console's connect would set up the wrong source.
    expect(googleOAuthNotConfigured('ga4').message).toBe(`Google OAuth is not configured on this instance. Set the Google OAuth client in Settings, then connect Google Analytics from the project. From the CLI: ${setClient}, then \`canonry google connect <project> --type ga4\`.`)
    expect(googleOAuthNotConfigured('gbp').message).toMatch(/then connect Business Profile from the project\. From the CLI: .*, then `canonry gbp connect <project>`\.$/)
    expect(googleOAuthSetupSteps(null)).toBe(`Set the Google OAuth client in Settings, then retry. From the CLI: ${setClient}.`)
  })

  it('connectSteps leads with the dashboard action, then the CLI command with every required input', () => {
    expect(connectSteps('gsc', 'demo')).toBe('Connect Google Search Console from the project. From the CLI: `canonry google connect demo`.')
    expect(connectSteps('bing', 'demo')).toBe('Connect Bing Webmaster Tools from the project. From the CLI: `canonry bing connect demo --api-key <key>`.')
    expect(connectSteps('traffic-vercel', 'demo')).toBe("Connect Vercel from the project's Server traffic tab. From the CLI: `canonry traffic connect vercel demo --project-id <prj> --team-id <team> --token-file <path>`.")
    // GA4 connects with a service account key, or through Google sign-in and then a property.
    expect(connectSteps('ga4', 'demo')).toBe('Connect Google Analytics 4 from the project. From the CLI: `canonry ga connect demo --property-id <id> --key-file <path>` with a service account key, or `canonry google connect demo --type ga4`, then `canonry ga connect demo --property-id <id>`.')
  })

  it('connectSteps gives only the CLI where no dashboard connects the source', () => {
    expect(connectSteps('openai-ads', 'demo')).toBe('Connect it from the CLI: `canonry ads connect demo --api-key <sdk-key>`.')
    expect(connectSteps('wordpress', 'demo')).toBe('Connect it from the CLI: `canonry wordpress connect demo --url <url> --user <user> --app-password <password>`.')
  })

  it('connectSteps shell-quotes a real name, keeps <project> when the name is unknown, and says Reconnect for a broken connection', () => {
    expect(connectSteps('gbp', "Acme's site")).toBe("Connect Google Business Profile from the project. From the CLI: `canonry gbp connect 'Acme'\\''s site'`.")
    expect(connectSteps('bing')).toBe('Connect Bing Webmaster Tools from the project. From the CLI: `canonry bing connect <project> --api-key <key>`.')
    expect(connectSteps('gbp', 'demo', { reconnect: true })).toBe('Reconnect Google Business Profile from the project. From the CLI: `canonry gbp connect demo`.')
    expect(connectSteps('openai-ads', 'demo', { reconnect: true })).toBe('Reconnect it from the CLI: `canonry ads connect demo --api-key <sdk-key>`.')
  })

  it('connectSteps for Chrome says the server reads the CLI\'s endpoint only when it restarts', () => {
    expect(connectSteps('cdp')).toBe('Connect Chrome in Settings. From the CLI: `canonry cdp connect`, then restart the server.')
  })

  it('a refusal for a missing answer provider ends with the command that adds one', () => {
    const setup = 'Add a provider key in Settings. From the CLI: `canonry settings provider <name> --api-key <key>`.'
    expect(PROVIDER_SETUP_STEPS).toBe(setup)
    const run = noProvider('demo')
    expect(run).toMatchObject({ code: 'NO_PROVIDER', statusCode: 503 })
    expect(run.message).toBe(`No runnable answer provider is configured for 'demo'. ${setup}`)
    expect(run.details).toEqual({ reason: 'provider-not-configured', projectName: 'demo', remediation: setup })
    const snapshot = noSnapshotProvider()
    expect(snapshot).toMatchObject({ code: 'NO_PROVIDER', statusCode: 503 })
    expect(snapshot.message).toBe(`No answer provider that runs snapshots is configured. ${setup}`)
    expect(snapshot.details).toEqual({ reason: 'provider-not-configured', remediation: setup })
  })

  it('notConnectedRefusal keeps the caller\'s error code and carries the step in details', () => {
    const notConnected = notConnectedRefusal(integrationNotConnected, 'No GBP connection found for this project.', 'gbp', 'demo')
    expect(notConnected).toMatchObject({
      code: 'INTEGRATION_NOT_CONNECTED',
      statusCode: 400,
      message: 'No GBP connection found for this project. Connect Google Business Profile from the project. From the CLI: `canonry gbp connect demo`.',
      details: { reason: 'integration-not-connected', integration: 'gbp', remediation: 'Connect Google Business Profile from the project. From the CLI: `canonry gbp connect demo`.' },
    })
    expect(notConnectedRefusal(validationError, 'No GA4 connection found.', 'ga4', 'demo').code).toBe('VALIDATION_ERROR')
  })

  it('quotes a web analytics project name and keeps the Property when the provider is unknown', () => {
    const error = webAnalyticsNotConnected('Acme UK', undefined, 'harbor')
    const step = "Run `canonry web-analytics connect 'Acme UK' --provider <id> --target-key harbor --credentials-file <path>`."
    expect(error.code).toBe('INTEGRATION_NOT_CONNECTED')
    expect(error.message).toBe(`No web analytics connection is bound to Property "harbor" in project "Acme UK". ${step}`)
    expect(error.details?.remediation).toBe(step)
  })

  it('quotaExceeded keeps its generic message unless the caller knows the limit', () => {
    expect(quotaExceeded('provider requests').message).toBe('Quota exceeded for provider requests')
    const local = quotaExceeded('live reads', { reason: 'min-interval' }, 'Live reads are limited to one a minute. Retry in 5 s.')
    expect(local).toMatchObject({ code: 'QUOTA_EXCEEDED', statusCode: 429, message: 'Live reads are limited to one a minute. Retry in 5 s.', details: { reason: 'min-interval' } })
  })
})

// A provider's rate limit passes, so it is a 502 PROVIDER_ERROR (CLI exit 2)
// with a reason that tells it from an outage. Canonry's own limits on the
// caller stay QUOTA_EXCEEDED (429, exit 1).
describe('provider rate limits', () => {
  it('providerRateLimited builds a 502 PROVIDER_ERROR that carries the reason and the caller\'s details', () => {
    const error = providerRateLimited('Bing is throttling the account this key belongs to.', { upstreamStatus: 400 })
    expect(error).toBeInstanceOf(AppError)
    expect(error.statusCode).toBe(502)
    expect(error.toJSON()).toEqual({
      error: {
        code: 'PROVIDER_ERROR',
        message: 'Bing is throttling the account this key belongs to.',
        details: { upstreamStatus: 400, reason: 'provider-rate-limited' },
      },
    })
    expect(providerRateLimited('Try again later.').details).toEqual({ reason: 'provider-rate-limited' })
  })

  it('keeps its reason when the caller\'s details name another', () => {
    expect(providerRateLimited('Try again later.', { reason: 'bing-throttled' }).details).toEqual({ reason: 'provider-rate-limited' })
  })

  it('isProviderRateLimited tells a provider rate limit from every other error', () => {
    expect(isProviderRateLimited(providerRateLimited('Try again later.'))).toBe(true)
    // The envelope's fields as a client holds them, with no AppError class.
    expect(isProviderRateLimited({ code: 'PROVIDER_ERROR', details: { reason: 'provider-rate-limited' } })).toBe(true)
    expect(isProviderRateLimited(providerError('Bing could not read this query.'))).toBe(false)
    expect(isProviderRateLimited(quotaExceeded('preview requests'))).toBe(false)
    expect(isProviderRateLimited({ code: 'QUOTA_EXCEEDED', details: { reason: 'provider-rate-limited' } })).toBe(false)
    expect(isProviderRateLimited({ code: 'PROVIDER_ERROR', details: null })).toBe(false)
    expect(isProviderRateLimited(null)).toBe(false)
    expect(isProviderRateLimited('provider-rate-limited')).toBe(false)
  })
})
