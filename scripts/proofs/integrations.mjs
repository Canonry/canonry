import { AgentTrustLevels, AgentTrustReasons } from '../../packages/contracts/src/traffic.ts'
import { SENTIMENT_MODEL, SENTIMENT_OPENROUTER_MODEL } from '../../packages/contracts/src/sentiment.ts'
import { AiReferralTrafficClasses } from '../../packages/contracts/src/traffic-class.ts'

function rule(source, name, ensures, options = {}) {
  const file = 'packages/' + (source.startsWith('config/') ? '' : 'integration-') + source + '.ts'
  return { file, name, ensures, ...options }
}

const webflow = 'webflow/src/webflow-client'
const vercel = 'vercel/src/drain'
const traffic = 'traffic/src/rollup'
const amplitude = 'web-analytics/src/providers/amplitude/index'
const modelMatches = '(provider === "openrouter" ? model === "typesafe/jev-1.13" : model === "jev-1.13.0")'

const verified = '("ip-in-published-list" in reasons)'
const suspicious = '("scanner-path" in reasons || "scanner-burst" in reasons || "unusual-user-agent" in reasons)'
const documented = '(("no-ip" in reasons || "no-published-list" in reasons) && "documented-user-agent" in reasons)'

export const integrationsRules = [
  rule('config/src/sentiment', 'sentimentInstallBlock', [
    '(outcome === "invalid-config") === invalid',
    '(outcome === "install-disabled") === (!invalid && !enabled)',
    '(outcome === "unsupported-model") === (!invalid && enabled && !' + modelMatches + ')',
    '(outcome === "missing-credentials") === (!invalid && enabled && !hasKey && ' + modelMatches + ')',
    '(outcome === null) === (!invalid && enabled && hasKey && ' + modelMatches + ')',
  ], { output: 'string | null', bindings: { SENTIMENT_MODEL, SENTIMENT_OPENROUTER_MODEL } }),
  rule('typesafe/src/client', 'jevHttpFailure', [
    '(outcome === "provider-authorization") === (status === 401 || status === 403)',
    '(outcome === "provider-context-limit") === (status === 413)',
    '(outcome === "provider-rate-limit") === (status === 429)',
    '(outcome === "provider-unavailable") === (retryable && !(status in [401, 403, 413, 429]))',
    '(outcome === "provider-rejected") === (!retryable && !(status in [401, 403, 413, 429]))',
  ]),
  rule('wordpress-traffic/src/client', 'inWordpressWindow', [
    '!outcome === ((since !== undefined && at < since) || (until !== undefined && at >= until))',
  ]),
  rule('cloudflare-queue/src/client', 'completeQueueAck', [
    '!outcome === ((ack !== undefined && ack !== expectedAck) || (retry !== undefined && retry !== expectedRetry))',
  ]),
  rule(webflow, 'webflowPageError', [
    '(outcome === "upstream") === (cursor !== offset)',
    '(outcome === "conflict") === (cursor === offset && previousTotal !== undefined && total !== previousTotal)',
    '(outcome === null) === (cursor === offset && (previousTotal === undefined || total === previousTotal))',
  ], { output: 'string | null' }),
  rule(webflow, 'webflowNextOffset', [
    '(outcome === null) === (!advanced || total <= cursor)',
    'outcome === null || outcome === cursor',
  ], { output: 'number | null' }),
  rule(webflow, 'webflowWriteUnconfirmed', [
    'outcome === (method !== "GET" && (status === 408 || status >= 500 || (status >= 300 && status <= 399)))',
  ], { strings: ['Method'] }),
  rule(webflow, 'retryWebflowThrottle', [
    '!outcome === (kind !== "rate_limited" || delayMs === undefined || delayMs === null || delayMs > 5000)',
  ], { constants: ['MAX_RETRY_DELAY_MS'], strings: ['WebflowErrorKind'] }),
  rule(vercel, 'vercelDeadlineCursor', [
    '(outcome > cursor) === (cursor === start && end > start && pulls > 0)',
    'outcome >= cursor',
    'outcome > cursor ? outcome === (end - start > 300000 ? start + 300000 : end) : true',
  ], { constants: ['INITIAL_SUB_WINDOW_MS'] }),
  rule(vercel, 'vercelOverflowAction', [
    '(outcome === "narrow") === (span > 1000)',
    '(outcome === "repull") === (span <= 1000 && pages < 1000)',
    '(outcome === "truncate") === (span <= 1000 && pages >= 1000)',
  ], { constants: ['MIN_SUB_WINDOW_MS', 'FLOOR_SLICE_MAX_PAGES'] }),
  rule(traffic, 'arrivalCoversStep', [
    'outcome === (arrivedAt >= stepAt - lookback && arrivedAt <= stepAt)',
  ]),
  rule(traffic, 'standInCoversLanding', [
    'outcome === (arrival.standIn && landingAt <= arrival.at && landingAt + visitMs >= arrival.at)',
  ]),
  rule(traffic, 'preferReferralCandidate', [
    'currentHop !== nextHop ? outcome === !nextHop : outcome === (nextRank > currentRank)',
  ]),
  rule(traffic, 'referralSessionClass', [
    '(outcome === "paid") === (current === "paid" || next === "paid")',
    '(outcome === "organic") === (current !== "paid" && next !== "paid")',
  ], { bindings: { AiReferralTrafficClasses }, strings: ['AiReferralTrafficClass'] }),
  rule(amplitude, 'amplitudeUnattributedCount', [
    'outcome >= 0',
    'outcome + pages === (pages >= source ? pages : source)',
  ]),
  rule(amplitude, 'amplitudeDayComplete', [
    '!outcome === (capped || !referrer || !utm)',
  ]),
  rule('wordpress/src/wordpress-client', 'wordpressAuditFlags', [
    'outcome.noindex === (status === "publish" && seo.noindex === true)',
    'outcome.thinContent === (words < 250)',
    'outcome.missingTitle === (seo.title === null || seo.title === "")',
    'outcome.missingDescription === (seo.description === null || seo.description === "")',
    'outcome.missingSchema === (schemas === 0)',
  ], { output: 'WordpressAuditFlags', constants: ['THIN_CONTENT_WORD_COUNT'] }),
  rule('cloud-run/src/client', 'cloudRunLogOrder', [
    'explicit !== undefined ? outcome === explicit : outcome === (firstSync === true ? "timestamp desc" : "timestamp asc")',
  ]),
  rule('cloudflare-worker/src/normalize', 'cloudflareRequestUrl', [
    '(outcome === null) === (host === null)',
    'host !== null && query === null ? outcome === "https://" + host + path : true',
    'host !== null && query !== null ? outcome === "https://" + host + path + "?" + query : true',
  ], { output: 'string | null' }),
  rule('traffic/src/agent-trust', 'trustFor', [
    '(outcome === "verified") === ' + verified,
    '(outcome === "likely_fake") === (!' + verified + ' && ' + suspicious + ')',
    '(outcome === "likely_real") === (!' + verified + ' && !' + suspicious + ' && ' + documented + ')',
    '(outcome === "unknown") === (!' + verified + ' && !' + suspicious + ' && !' + documented + ')',
  ], { strings: ['AgentTrustReason'], bindings: { AgentTrustReasons, AgentTrustLevels } }),
]
