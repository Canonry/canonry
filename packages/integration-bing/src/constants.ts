export const BING_WMT_API_BASE = 'https://ssl.bing.com/webmaster/api.svc/json'

// Signing in to Bing (OAuth 2.0): https://learn.microsoft.com/en-us/bingwebmaster/oauth2
export const BING_OAUTH_AUTHORIZE_URL = 'https://www.bing.com/webmasters/oauth/authorize'
// Renewals use this address too. The one in Microsoft's renewal sample
// (`/webmasters/token`) refuses a server's request, which has no Origin or
// Referer header.
export const BING_OAUTH_TOKEN_URL = 'https://www.bing.com/webmasters/oauth/token'
// Read and write, which URL and sitemap submission need. Bing accepts only the
// lower-case name, although its documentation capitalizes it.
export const BING_OAUTH_SCOPE = 'webmaster.manage'
/** All that Canonry's own Bing app asks for. */
export const BING_OAUTH_READ_SCOPE = 'webmaster.read'

// URL submission limits
export const BING_SUBMIT_URL_BATCH_LIMIT = 500
export const BING_SUBMIT_URL_DAILY_LIMIT = 10000

// HTTP request timeout (30 s) — prevents the process from hanging indefinitely
// on a slow or unresponsive Bing Webmaster Tools endpoint.
export const BING_REQUEST_TIMEOUT_MS = 30_000

// Page checks (`GetUrlInfo`) Bing answers per clock minute, for one account and
// for one site. The next is refused until the minute turns: `ThrottleHost` when
// one site used them, `ThrottleUser` when several sites on the key did.
//
// Bing does not document this. Measured on 15,774 saved page checks: up to 92 a
// minute worked through 2026-08-03, and from 2026-08-06 no minute passed 11.
// Another public project met a larger limit too, about 350 checks into a run
// paced under this one.
export const BING_PAGE_CHECKS_PER_MINUTE = 10

// Retry policy for refused Bing calls. A page check waits for the next clock
// minute plus this margin; any other call backs off from 2s, doubling to 30s.
// Over four days, all 12 checks retried after the minute turned went through,
// and the 9 that gave up did so 10 to 24 seconds before it.
export const BING_MAX_RETRIES = 4
export const BING_MINUTE_TURN_MARGIN_MS = 2_000
export const BING_RETRY_BASE_DELAY_MS = 2_000
export const BING_RETRY_MAX_DELAY_MS = 30_000

// How long to stop calling an API key that is still throttled after a full
// retry budget.
//
// Retrying is the right answer to a momentary throttle and the wrong answer to
// a sustained one. Measured on 2026-08-06: once the key was throttled, every
// call kept returning `ThrottleUser` for over an hour — including calls for a
// site that had not been touched in six days, with nothing else in flight. The
// limit is on the ACCOUNT, and more requests are what hold it open.
//
// So a call that exhausts its retries and is STILL throttled is treated as
// evidence about the key, not about that URL: further calls fail immediately
// for this window instead of adding load. It is deliberately much shorter than
// the observed penalty — long enough to break the feedback loop, short enough
// that a scheduled refresh an hour later is unaffected.
export const BING_THROTTLE_COOLDOWN_MS = 10 * 60 * 1000
