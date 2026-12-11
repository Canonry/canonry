import anthropicRanges from '../../src/ip-ranges/anthropic.json' with { type: 'json' }
import chatgptUserRanges from '../../src/ip-ranges/chatgpt-user.json' with { type: 'json' }
import googlebotRanges from '../../src/ip-ranges/googlebot.json' with { type: 'json' }
import gptbotRanges from '../../src/ip-ranges/gptbot.json' with { type: 'json' }
import oaiSearchbotRanges from '../../src/ip-ranges/oai-searchbot.json' with { type: 'json' }
import perplexitybotRanges from '../../src/ip-ranges/perplexitybot.json' with { type: 'json' }
import { TrafficLogLineIssues } from '@canonry/canonry-contracts'
import { firstPublishedIp } from './vendored-ranges.js'

/**
 * A web server access log as nginx `combined` and Apache Combined Log Format
 * write it: AI crawlers (verified and spoofed), AI user fetches, AI referrals
 * with their follow-on requests and a redirect hop, a scanner posing as
 * ChatGPT-User, Canonry's own traffic, an unrecognized bot, browsers, health
 * checks, and the junk real logs hold (TLS handshakes, error-log lines, a
 * common-format line, an impossible date, an over-long line). Clients are
 * IPv4, IPv6, bracketed IPv6 and ip:port; times use several UTC offsets.
 *
 * Crawler addresses come from the vendored publisher snapshots, so the weekly
 * range refresh cannot invalidate them; every other address is in an RFC 5737
 * or RFC 3849 documentation range, which no publisher lists.
 */

export const ACCESS_LOG_SITE_HOST = 'www.example.com'

export const GPTBOT_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)'
export const OAI_SEARCHBOT_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.3; +https://openai.com/searchbot'
export const CHATGPT_USER_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot'
export const CLAUDEBOT_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)'
export const CLAUDE_USER_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +claude-user@anthropic.com)'
export const PERPLEXITYBOT_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)'
export const GOOGLEBOT_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/131.0.6778.204 Safari/537.36'
export const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
export const SAFARI_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
export const FIREFOX_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:133.0) Gecko/20100101 Firefox/133.0'
export const AUDIT_UA = 'AINYC-AEO-Audit/4.2.0 (+https://canonry.ai)'
export const NEW_BOT_UA = 'Mozilla/5.0 (compatible; NovaIndexBot/1.0; +https://novaindex.example/bot)'

export const GPTBOT_IP = firstPublishedIp(gptbotRanges, 4)
export const SEARCHBOT_IP = firstPublishedIp(oaiSearchbotRanges, 4)
export const CHATGPT_USER_IP = firstPublishedIp(chatgptUserRanges, 4)
export const ANTHROPIC_IP = firstPublishedIp(anthropicRanges, 4)
export const PERPLEXITYBOT_IP = firstPublishedIp(perplexitybotRanges, 4)
export const GOOGLEBOT_IPV6 = firstPublishedIp(googlebotRanges, 6)
export const SPOOFED_BOT_IP = '203.0.113.7'
export const SCANNER_IP = '203.0.113.66'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** `dd/Mon/yyyy:HH:MM:SS ±hhmm` for a UTC instant, written in the given offset (minutes east of UTC). */
export function clfTime(utcMs: number, offsetMinutes = 0): string {
  const local = new Date(utcMs + offsetMinutes * 60_000)
  const sign = offsetMinutes < 0 ? '-' : '+'
  const abs = Math.abs(offsetMinutes)
  return `${pad(local.getUTCDate())}/${MONTHS[local.getUTCMonth()]}/${local.getUTCFullYear()}:${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())} ${sign}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`
}

export interface CombinedLineFields {
  client: string
  at: number
  offset?: number
  user?: string
  request: string
  status: string | number
  bytes: string | number
  referer?: string
  userAgent?: string
  /** Fields after the user agent, such as nginx `main`'s `"$http_x_forwarded_for"`. */
  extra?: string
}

/** One combined-format line. `request`, `referer` and `userAgent` are written as logged (already escaped). */
export function combinedLine(fields: CombinedLineFields): string {
  return `${fields.client} - ${fields.user ?? '-'} [${clfTime(fields.at, fields.offset)}] "${fields.request}" ${fields.status} ${fields.bytes} "${fields.referer ?? '-'}" "${fields.userAgent ?? '-'}"${fields.extra ?? ''}`
}

export interface AccessLogFixture {
  text: string
  /** Every line of `text`, blank lines included, in file order. */
  lines: string[]
  /** UTC midnight the fixture's times count from. */
  base: number
  at: (hour: number, minute: number, second?: number) => number
}

/** The mixed log, timed on the UTC day starting at `base`. */
export function buildAccessLogFixture(base: number): AccessLogFixture {
  const at = (hour: number, minute: number, second = 0) => base + hour * 3_600_000 + minute * 60_000 + second * 1000
  const ref = (path: string) => `https://${ACCESS_LOG_SITE_HOST}${path}`
  const lines: string[] = [
    // Browsers, no AI evidence.
    combinedLine({ client: '198.51.100.60', at: at(0, 15, 0), request: 'GET / HTTP/1.1', status: 200, bytes: 5123, referer: 'https://www.google.com/', userAgent: CHROME_UA }),
    combinedLine({ client: '198.51.100.60', at: at(0, 15, 1), request: 'GET /assets/app.css HTTP/1.1', status: 200, bytes: 8812, referer: ref('/'), userAgent: CHROME_UA }),
    combinedLine({ client: '198.51.100.60', at: at(0, 15, 1), request: 'GET /assets/app.js HTTP/1.1', status: 200, bytes: 120331, referer: ref('/'), userAgent: CHROME_UA }),
    combinedLine({ client: '198.51.100.60', at: at(0, 15, 2), request: 'GET /favicon.ico HTTP/1.1', status: 404, bytes: 153, referer: ref('/'), userAgent: CHROME_UA }),
    combinedLine({ client: '198.51.100.60', at: at(0, 16, 10), request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, referer: ref('/'), userAgent: CHROME_UA }),
    combinedLine({ client: '198.51.100.60', at: at(0, 17, 40), request: 'POST /api/contact HTTP/1.1', status: 201, bytes: 64, referer: ref('/pricing'), userAgent: CHROME_UA }),
    // AI crawlers. The second GPTBot line is logged twice in the same second: two requests.
    combinedLine({ client: GPTBOT_IP, at: at(1, 5, 0), request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, userAgent: GPTBOT_UA }),
    combinedLine({ client: GPTBOT_IP, at: at(1, 6, 0), request: 'GET /blog/ai-visibility HTTP/1.1', status: 200, bytes: 22011, userAgent: GPTBOT_UA }),
    combinedLine({ client: GPTBOT_IP, at: at(1, 6, 0), request: 'GET /blog/ai-visibility HTTP/1.1', status: 200, bytes: 22011, userAgent: GPTBOT_UA }),
    combinedLine({ client: GPTBOT_IP, at: at(1, 6, 30), request: 'GET /robots.txt HTTP/1.1', status: 200, bytes: 312, userAgent: GPTBOT_UA }),
    combinedLine({ client: GPTBOT_IP, at: at(1, 7, 0), request: 'GET /old-page HTTP/1.1', status: 404, bytes: 153, userAgent: GPTBOT_UA }),
    // The GPTBot user agent from an address OpenAI does not publish.
    combinedLine({ client: SPOOFED_BOT_IP, at: at(1, 20, 0), request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, userAgent: GPTBOT_UA }),
    // Bracketed IPv6 in UTC+05:45, then unbracketed IPv6.
    combinedLine({ client: '[2001:db8::2]', at: at(1, 30, 0), offset: 345, request: 'GET /blog/ai-visibility HTTP/2.0', status: 200, bytes: 22011, referer: 'https://news.ycombinator.com/', userAgent: SAFARI_UA }),
    combinedLine({ client: '2001:db8:85a3::8a2e:370:7334', at: at(1, 30, 5), request: 'GET /assets/app.css HTTP/2.0', status: 200, bytes: 8812, referer: ref('/blog/ai-visibility'), userAgent: SAFARI_UA }),
    // UTC-05:00: written on the previous local day.
    combinedLine({ client: SEARCHBOT_IP, at: at(2, 10, 0), offset: -300, request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, userAgent: OAI_SEARCHBOT_UA }),
    // ip:port client.
    combinedLine({ client: '198.51.100.61:51234', at: at(2, 0, 0), request: 'GET /docs/setup HTTP/1.1', status: 200, bytes: 9001, userAgent: FIREFOX_UA }),
    // AI user fetches in UTC+05:30, one by absolute-form target.
    combinedLine({ client: CHATGPT_USER_IP, at: at(2, 15, 0), offset: 330, request: 'GET /docs/setup?ref=chat HTTP/1.1', status: 200, bytes: 9001, userAgent: CHATGPT_USER_UA }),
    combinedLine({ client: CHATGPT_USER_IP, at: at(2, 16, 0), offset: 330, request: 'GET /docs/setup HTTP/1.1', status: 304, bytes: 0, userAgent: CHATGPT_USER_UA }),
    combinedLine({ client: CHATGPT_USER_IP, at: at(2, 20, 0), offset: 330, request: `GET https://${ACCESS_LOG_SITE_HOST}/docs/api HTTP/1.1`, status: 200, bytes: 4410, userAgent: CHATGPT_USER_UA }),
    // A user name with a space (Apache %u).
    combinedLine({ client: '198.51.100.62', at: at(2, 30, 0), user: 'jane doe', request: 'GET /account HTTP/1.1', status: 302, bytes: 0, referer: ref('/pricing'), userAgent: CHROME_UA }),
    combinedLine({ client: ANTHROPIC_IP, at: at(3, 0, 0), request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, userAgent: CLAUDE_USER_UA }),
    combinedLine({ client: PERPLEXITYBOT_IP, at: at(3, 10, 0), offset: 60, request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, userAgent: PERPLEXITYBOT_UA }),
    // Health checks: curl, and a load balancer's OPTIONS * with no user agent or size.
    combinedLine({ client: '198.51.100.63', at: at(3, 30, 0), request: 'HEAD / HTTP/1.1', status: 200, bytes: 0, userAgent: 'curl/8.7.1' }),
    combinedLine({ client: '10.0.0.5', at: at(3, 45, 0), request: 'OPTIONS * HTTP/1.1', status: 200, bytes: '-' }),
    combinedLine({ client: GOOGLEBOT_IPV6, at: at(4, 0, 0), request: 'GET / HTTP/1.1', status: 200, bytes: 5123, userAgent: GOOGLEBOT_UA }),
    // nginx `main`: "$http_x_forwarded_for" after the user agent.
    combinedLine({ client: '198.51.100.64', at: at(4, 15, 0), request: 'GET /pricing?plan=pro HTTP/1.1', status: 200, bytes: 18300, referer: 'https://duckduckgo.com/', userAgent: FIREFOX_UA, extra: ' "203.0.113.200, 10.0.0.1"' }),
    // An escaped quote inside the user agent.
    combinedLine({ client: '198.51.100.65', at: at(4, 20, 0), request: 'GET /blog/ai-visibility HTTP/1.1', status: 200, bytes: 22011, referer: 'https://www.bing.com/', userAgent: `${CHROME_UA} \\"embedded\\"` }),
    combinedLine({ client: ANTHROPIC_IP, at: at(4, 30, 0), request: 'GET /blog/ai-visibility HTTP/1.1', status: 200, bytes: 22011, userAgent: CLAUDEBOT_UA }),
    '',
    // AI referrals. A ChatGPT arrival by utm in UTC-08:00, then two requests
    // of the same visit whose same-site referer still carries the utm.
    combinedLine({ client: '198.51.100.23', at: at(5, 0, 0), offset: -480, request: 'GET /pricing?utm_source=chatgpt.com HTTP/1.1', status: 200, bytes: 18234, userAgent: CHROME_UA }),
    combinedLine({ client: '198.51.100.23', at: at(5, 0, 1), offset: -480, request: 'GET /assets/app.css HTTP/1.1', status: 200, bytes: 8812, referer: ref('/pricing?utm_source=chatgpt.com'), userAgent: CHROME_UA }),
    combinedLine({ client: '198.51.100.23', at: at(5, 1, 0), offset: -480, request: 'GET /signup HTTP/1.1', status: 200, bytes: 7120, referer: ref('/pricing?utm_source=chatgpt.com'), userAgent: CHROME_UA }),
    combinedLine({ client: '2001:db8::1', at: at(6, 0, 0), request: 'GET /blog/ai-visibility HTTP/2.0', status: 200, bytes: 22011, referer: 'https://www.perplexity.ai/', userAgent: SAFARI_UA }),
    // A redirect hop from ChatGPT, then the page it lands on.
    combinedLine({ client: '198.51.100.24', at: at(7, 0, 0), request: 'GET /old-pricing HTTP/1.1', status: 301, bytes: 162, referer: 'https://chatgpt.com/', userAgent: FIREFOX_UA }),
    combinedLine({ client: '198.51.100.24', at: at(7, 0, 1), request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, referer: 'https://chatgpt.com/', userAgent: FIREFOX_UA }),
    // nginx writes a quote inside the request as \x22.
    combinedLine({ client: '198.51.100.25', at: at(8, 0, 0), request: 'GET /search?q=\\x22ai%20visibility\\x22 HTTP/1.1', status: 200, bytes: 3011, referer: 'https://claude.ai/', userAgent: CHROME_UA }),
    // A scanner claiming ChatGPT-User: the probe, then a page two minutes later.
    combinedLine({ client: SCANNER_IP, at: at(9, 0, 0), request: 'GET /.env HTTP/1.1', status: 404, bytes: 153, userAgent: CHATGPT_USER_UA }),
    combinedLine({ client: SCANNER_IP, at: at(9, 2, 0), request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, userAgent: CHATGPT_USER_UA }),
    // Canonry's own traffic.
    combinedLine({ client: '198.51.100.40', at: at(10, 0, 0), request: 'GET /sitemap.xml HTTP/1.1', status: 200, bytes: 2210, userAgent: AUDIT_UA }),
    combinedLine({ client: '198.51.100.40', at: at(10, 0, 5), request: 'HEAD / HTTP/1.1', status: 200, bytes: 0, userAgent: 'Canonry site-liveness (+https://canonry.ai/docs/doctor)' }),
    // A bot no rule names, and its static file (not counted for it).
    combinedLine({ client: '198.51.100.50', at: at(11, 0, 0), request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, userAgent: NEW_BOT_UA }),
    combinedLine({ client: '198.51.100.50', at: at(11, 0, 1), request: 'GET /assets/app.js HTTP/1.1', status: 200, bytes: 120331, userAgent: NEW_BOT_UA }),
    combinedLine({ client: '198.51.100.66', at: at(12, 0, 0), request: 'GET / HTTP/1.1', status: 200, bytes: 5123 }),
    combinedLine({ client: '198.51.100.66', at: at(12, 0, 1), request: 'GET /wp-login.php HTTP/1.1', status: 404, bytes: 153, userAgent: CHROME_UA }),
    // A double click: two identical requests in the same second.
    combinedLine({ client: '198.51.100.67', at: at(13, 0, 0), request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, referer: ref('/'), userAgent: FIREFOX_UA }),
    combinedLine({ client: '198.51.100.67', at: at(13, 0, 0), request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, referer: ref('/'), userAgent: FIREFOX_UA }),
    '',
    // Junk. A TLS handshake sent to the plain-HTTP port, as nginx logs it.
    combinedLine({ client: '198.51.100.99', at: at(13, 5, 0), request: '\\x16\\x03\\x01\\x02\\x00\\x01\\x00\\x01\\xFC\\x03\\x03', status: 400, bytes: 157 }),
    // A Common Log Format line (no referer or user agent).
    `198.51.100.70 - - [${clfTime(at(13, 6, 0))}] "GET / HTTP/1.1" 200 5123`,
    // A JSON log line and an nginx error-log line in the same file.
    '{"time":"2026-12-07T13:07:00Z","level":"error","msg":"upstream timed out"}',
    '2026/12/07 13:07:30 [error] 1204#1204: *88 open() "/var/www/html/apple-touch-icon.png" failed (2: No such file or directory), client: 198.51.100.71',
    // 31 February.
    `198.51.100.72 - - [31/Feb/2026:13:08:00 +0000] "GET / HTTP/1.1" 200 5123 "-" "${CHROME_UA}"`,
    combinedLine({ client: '198.51.100.73', at: at(13, 9, 0), request: 'GET / HTTP/1.1', status: 999, bytes: 0, userAgent: CHROME_UA }),
    // A request too long to read (an injection attempt in the query).
    combinedLine({ client: '198.51.100.74', at: at(13, 10, 0), request: `GET /search?q=${'A'.repeat(17_000)} HTTP/1.1`, status: 414, bytes: 0, userAgent: CHROME_UA }),
    // An empty request: the client connected and closed.
    combinedLine({ client: '198.51.100.75', at: at(13, 11, 0), request: '-', status: 400, bytes: 0 }),
  ]
  return { text: `${lines.join('\n')}\n`, lines, base, at }
}

/**
 * What the fixture holds, by construction. Kept next to the fixture so a
 * change to one is a change to the other.
 */
export const ACCESS_LOG_FIXTURE_EXPECTED = {
  linesRead: 53,
  linesParsed: 45,
  linesSkipped: 8,
  issueCounts: [
    { reason: TrafficLogLineIssues['format-mismatch'], lines: 3 },
    { reason: TrafficLogLineIssues['invalid-timestamp'], lines: 1 },
    { reason: TrafficLogLineIssues['invalid-request-line'], lines: 2 },
    { reason: TrafficLogLineIssues['invalid-status'], lines: 1 },
    { reason: TrafficLogLineIssues['line-too-long'], lines: 1 },
  ],
  selfTrafficExcluded: 2,
  linesWithoutAiEvidence: 19,
  linesImported: 24,
  crawlerHits: 10,
  aiUserFetchHits: 4,
  aiUserFetchLikelyFakeHits: 2,
  aiReferralHits: 7,
  unrecognizedAgentHits: 1,
} as const
