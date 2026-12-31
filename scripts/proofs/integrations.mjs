import { parseSignature } from './translate.mjs'

function rule(source, name, ensures, options = {}) {
  const file = 'packages/' + (source.startsWith('config/') ? '' : 'integration-') + source + '.ts'
  return { file, ...parseSignature(name), ensures, ...options }
}

const webflow = 'webflow/src/webflow-client'
const vercel = 'vercel/src/drain'
const traffic = 'traffic/src/rollup'
const amplitude = 'web-analytics/src/providers/amplitude/index'
const metaQuota = '(code in [4, 17, 32, 341, 613] || (code >= 80000 && code <= 80014))'
const metaPermission = '(code === 10 || (code >= 200 && code <= 299))'
const metaKnown = '(code in [102, 190] || ' + metaPermission + ' || ' + metaQuota + ')'
const metaOther = '(!appSecretRefused && !' + metaKnown + ')'
const metaDown = '(code in [1, 2] || status >= 500)'
const modelMatches = '(provider === "openrouter" ? model === "typesafe/jev-1.13" : model === "jev-1.13.0")'

const bingClientRefused = '(code !== null && code in ["invalid_client", "unauthorized_client"])'
const bingIsBusy = '(passes || (code !== null && code in ["temporarily_unavailable", "server_error"]))'

const verified = '("ip-in-published-list" in reasons || "web-bot-auth" in reasons)'
const suspicious = '("scanner-path" in reasons || "scanner-burst" in reasons || "unusual-user-agent" in reasons)'
const documented = '(("no-ip" in reasons || "no-published-list" in reasons) && "documented-user-agent" in reasons)'

export const integrationsRules = [
  rule('config/src/sentiment', 'sentimentInstallBlock(invalid, enabled, provider, model, hasKey)', [
    '(outcome === "invalid-config") === invalid',
    '(outcome === "install-disabled") === (!invalid && !enabled)',
    '(outcome === "unsupported-model") === (!invalid && enabled && !' + modelMatches + ')',
    '(outcome === "missing-credentials") === (!invalid && enabled && !hasKey && ' + modelMatches + ')',
    '(outcome === null) === (!invalid && enabled && hasKey && ' + modelMatches + ')',
  ], { output: 'string | null' }),
  rule('typesafe/src/client', 'jevHttpFailure(status, retryable)', [
    '(outcome === "provider-authorization") === (status === 401 || status === 403)',
    '(outcome === "provider-context-limit") === (status === 413)',
    '(outcome === "provider-rate-limit") === (status === 429)',
    '(outcome === "provider-unavailable") === (retryable && !(status in [401, 403, 413, 429]))',
    '(outcome === "provider-rejected") === (!retryable && !(status in [401, 403, 413, 429]))',
  ]),
  // Meta answers HTTP 400 for most refusals, so its own code decides before the status does.
  rule('social-stats/src/providers/facebook/failure', 'facebookFailureKind(status, code, appSecretRefused)', [
    '(outcome === "reconnect") === (appSecretRefused || code in [102, 190] || (' + metaOther + ' && !' + metaDown + ' && status === 401))',
    '(outcome === "permission") === ((!appSecretRefused && ' + metaPermission + ') || (' + metaOther + ' && !' + metaDown + ' && status === 403))',
    '(outcome === "rate-limited") === ((!appSecretRefused && ' + metaQuota + ') || (' + metaOther + ' && !' + metaDown + ' && status === 429))',
    '(outcome === "unavailable") === (' + metaOther + ' && ' + metaDown + ')',
    'outcome in ["reconnect", "permission", "rate-limited", "unavailable", "rejected"]',
  ]),
  // Waiting helps only while Bing is away or busy. Any other refusal is about the
  // instance's own client, or else the person has to sign in again.
  rule('bing/src/oauth', 'tokenRefusal(passes, status, code)', [
    '(outcome === "client") === (' + bingClientRefused + ' || (!' + bingIsBusy + ' && code === null && status === 401))',
    '(outcome === "bing") === (!' + bingClientRefused + ' && ' + bingIsBusy + ')',
    'outcome in ["bing", "client", "grant"]',
  ]),
  // An odd lifetime never makes a token that lasts for days, or a date that does not exist.
  rule('bing/src/oauth', 'tokenLifetimeSeconds(seconds)', [
    'outcome === (seconds > 0 && seconds <= 86400 ? seconds : 3599)',
  ]),
  // A token that Bing refused is never used again, and one that ends within a minute is renewed first.
  rule('bing/src/sign-in', 'tokenIsUsable(wasRefused, expiresAt, now)', [
    'outcome === (!wasRefused && expiresAt - 60000 > now)',
  ]),
  rule('wordpress-traffic/src/client', 'inWordpressWindow(at, since, until)', [
    '!outcome === ((since !== undefined && at < since) || (until !== undefined && at >= until))',
  ]),
  rule('cloudflare-worker/src/web-bot-auth', 'currentSignature(created, expires, observed)', [
    '!outcome === (created >= expires || observed + 10 < created || observed >= expires || created + 300 < observed)',
  ]),
  rule('cloudflare-worker/src/web-bot-auth', 'directoryTtl(created, expires, now)', [
    '(outcome === 0) === (created >= expires || now >= expires)',
    'outcome !== 0 ==> outcome > 0 && outcome <= 60 && outcome <= expires - now',
    'outcome !== 0 ==> (outcome === 60 || outcome === expires - now)',
  ], { output: 'number' }),
  rule('cloudflare-worker/src/web-bot-auth', 'activeKey(start, end, observed)', [
    '!outcome === ((start !== undefined && observed < start) || (end !== undefined && observed >= end))',
  ]),
  rule('cloudflare-queue/src/client', 'completeQueueAck(ack, retry, expectedAck, expectedRetry)', [
    '!outcome === ((ack !== undefined && ack !== expectedAck) || (retry !== undefined && retry !== expectedRetry))',
  ]),
  rule('google/src/failures', 'googleRefreshFailure(status, refreshError)', [
    '(outcome === "rate-limited") === (status === 429)',
    '(outcome === "sign-in-ended") === (status !== 429 && refreshError === "invalid_grant")',
    '(outcome === "app-refused") === (refreshError !== "invalid_grant" && status !== null && status !== 429 && status >= 400 && status < 500)',
    '(outcome === "unavailable") === (refreshError !== "invalid_grant" && (status === null || status < 400 || status >= 500))',
  ]),
  rule(webflow, 'webflowPageError(cursor, offset, previousTotal, total)', [
    '(outcome === "upstream") === (cursor !== offset)',
    '(outcome === "conflict") === (cursor === offset && previousTotal !== undefined && total !== previousTotal)',
    '(outcome === null) === (cursor === offset && (previousTotal === undefined || total === previousTotal))',
  ], { output: 'string | null' }),
  rule(webflow, 'webflowNextOffset(cursor, total, advanced)', [
    '(outcome === null) === (!advanced || total <= cursor)',
    'outcome === null || outcome === cursor',
  ], { output: 'number | null' }),
  rule(webflow, 'webflowWriteUnconfirmed(method, status)', [
    'outcome === (method !== "GET" && (status === 408 || status >= 500 || (status >= 300 && status <= 399)))',
  ], { strings: ['Method'] }),
  rule(webflow, 'retryWebflowThrottle(kind, delayMs)', [
    '!outcome === (kind !== "rate_limited" || delayMs === undefined || delayMs === null || delayMs > 5000)',
  ], { strings: ['WebflowErrorKind'] }),
  rule(vercel, 'vercelDeadlineCursor(cursor, start, end, pulls)', [
    '(outcome > cursor) === (cursor === start && end > start && pulls > 0)',
    'outcome >= cursor',
    'outcome > cursor ? outcome === (end - start > 300000 ? start + 300000 : end) : true',
  ], ),
  rule(vercel, 'vercelOverflowAction(span, pages)', [
    '(outcome === "narrow") === (span > 1000)',
    '(outcome === "repull") === (span <= 1000 && pages < 1000)',
    '(outcome === "truncate") === (span <= 1000 && pages >= 1000)',
  ], ),
  rule(traffic, 'arrivalCoversStep(arrivedAt, stepAt, lookback)', [
    'outcome === (arrivedAt >= stepAt - lookback && arrivedAt <= stepAt)',
  ]),
  rule(traffic, 'standInCoversLanding(arrival, landingAt, visitMs)', [
    'outcome === (arrival.standIn && landingAt <= arrival.at && landingAt + visitMs >= arrival.at)',
  ]),
  rule(traffic, 'preferReferralCandidate(currentHop, nextHop, currentRank, nextRank)', [
    'currentHop !== nextHop ? outcome === !nextHop : outcome === (nextRank > currentRank)',
  ]),
  rule(traffic, 'referralSessionClass(current, next)', [
    '(outcome === "paid") === (current === "paid" || next === "paid")',
    '(outcome === "organic") === (current !== "paid" && next !== "paid")',
  ], { strings: ['AiReferralTrafficClass'] }),
  rule(amplitude, 'amplitudeUnattributedCount(source, pages)', [
    'outcome >= 0',
    'outcome + pages === (pages >= source ? pages : source)',
  ]),
  rule(amplitude, 'amplitudeDayComplete(referrer, utm, capped)', [
    '!outcome === (capped || !referrer || !utm)',
  ]),
  rule('wordpress/src/wordpress-client', 'wordpressAuditFlags(status, seo, words, schemas)', [
    'outcome.noindex === (status === "publish" && seo.noindex === true)',
    'outcome.thinContent === (words < 250)',
    'outcome.missingTitle === (seo.title === null || seo.title === "")',
    'outcome.missingDescription === (seo.description === null || seo.description === "")',
    'outcome.missingSchema === (schemas === 0)',
  ], { output: 'WordpressAuditFlags' }),
  rule('cloud-run/src/client', 'cloudRunLogOrder(explicit, firstSync)', [
    'explicit !== undefined ? outcome === explicit : outcome === (firstSync === true ? "timestamp desc" : "timestamp asc")',
  ]),
  rule('cloudflare-worker/src/normalize', 'cloudflareRequestUrl(host, path, query)', [
    '(outcome === null) === (host === null)',
    'host !== null && query === null ? outcome === "https://" + host + path : true',
    'host !== null && query !== null ? outcome === "https://" + host + path + "?" + query : true',
  ], { output: 'string | null' }),
  rule('traffic/src/classifier', 'canMeasureBot(hasToken, signedAvailable)', [
    '!outcome === (!hasToken && !signedAvailable)',
  ]),
  rule('traffic/src/classifier', 'signatureMatches(source, agent, registered)', [
    '!outcome === (source !== "cloudflare" || registered === undefined || registered !== agent)',
  ], { strings: ['TrafficSourceType'] }),
  rule('traffic/src/agent-trust', 'verificationReason(verified, signed, hasManifest, listPublished)', [
    '(outcome === "web-bot-auth") === (verified && signed)',
    '(outcome === "ip-in-published-list") === (verified && !signed)',
    '(outcome === "ip-outside-published-list") === (!verified && hasManifest)',
    '(outcome === "no-ip") === (!verified && !hasManifest && listPublished)',
    '(outcome === "no-published-list") === (!verified && !hasManifest && !listPublished)',
  ]),
  rule('traffic/src/agent-trust', 'trustFor(reasons)', [
    '(outcome === "verified") === ' + verified,
    '(outcome === "likely_fake") === (!' + verified + ' && ' + suspicious + ')',
    '(outcome === "likely_real") === (!' + verified + ' && !' + suspicious + ' && ' + documented + ')',
    '(outcome === "unknown") === (!' + verified + ' && !' + suspicious + ' && !' + documented + ')',
  ], { strings: ['AgentTrustReason'] }),
]
