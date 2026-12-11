import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import {
  TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH,
  TRAFFIC_LOG_IMPORT_MAX_LINES,
  TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH,
  TrafficLogFormats,
  TrafficLogLineIssues,
  TrafficSourceTypes,
  readAccessLogLines,
} from '@canonry/canonry-contracts'
import {
  AccessLogChunker,
  accessLogEventFingerprint,
  accessLogTextWithinLimits,
  accessLogTimestampKey,
  buildTrafficProbeReport,
  hasAiTrafficEvidence,
  isSelfTraffic,
  parseAccessLogTimestamp,
  parseCombinedLogLine,
  readAccessLogText,
  unescapeAccessLogField,
  type AccessLogChunk,
} from '../src/index.js'
import {
  ACCESS_LOG_FIXTURE_EXPECTED,
  ACCESS_LOG_SITE_HOST,
  CHATGPT_USER_IP,
  CHATGPT_USER_UA,
  CHROME_UA,
  GPTBOT_IP,
  GPTBOT_UA,
  buildAccessLogFixture,
  clfTime,
  combinedLine,
} from './fixtures/access-log-fixture.js'
import { unrecognizedAgentName } from '../src/unlisted-agents.js'

const BASE = Date.UTC(2026, 11, 7)
const CLAUDE_AGENT_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-Agent/1.0) Chrome/154.0.0.0 Safari/537.36'
const read = (text: string, firstLineNumber?: number) =>
  readAccessLogText(text, { format: TrafficLogFormats.combined, host: ACCESS_LOG_SITE_HOST, firstLineNumber })

describe('parseAccessLogTimestamp', () => {
  it('reads the time in its own offset and returns UTC', () => {
    // The Apache documentation's example.
    expect(parseAccessLogTimestamp('10/Oct/2000:13:55:36 -0700')).toBe('2000-10-10T20:55:36.000Z')
    expect(parseAccessLogTimestamp('07/Dec/2026:07:45:00 +0530')).toBe('2026-12-07T02:15:00.000Z')
    expect(parseAccessLogTimestamp('07/Dec/2026:07:00:00 +05:45')).toBe('2026-12-07T01:15:00.000Z')
    expect(parseAccessLogTimestamp('06/Dec/2026:21:10:00 -0500')).toBe('2026-12-07T02:10:00.000Z')
    expect(parseAccessLogTimestamp('07/dec/2026:13:55:36.123 +0000')).toBe('2026-12-07T13:55:36.123Z')
  })

  it('refuses a time that is not a real date, time or offset', () => {
    for (const value of ['31/Feb/2026:10:00:00 +0000', '29/Feb/2026:10:00:00 +0000', '10/Foo/2026:10:00:00 +0000', '10/Oct/2026:24:00:00 +0000', '10/Oct/2026:10:61:00 +0000', '10/Oct/2026:10:00:61 +0000', '10/Oct/2026:10:00:00 +1500', '10/Oct/2026:10:00:00 +0060', '31/Dec/1969:23:59:59 +0000', '10/Oct/2026:10:00:00', '2026-10-10T10:00:00Z']) {
      expect(parseAccessLogTimestamp(value), value).toBeNull()
    }
    expect(parseAccessLogTimestamp('29/Feb/2028:10:00:00 +0000')).toBe('2028-02-29T10:00:00.000Z')
    // The edges of each field: a leap second, the largest minutes offset, the first year.
    expect(parseAccessLogTimestamp('31/Dec/2016:23:59:60 +0000')).toBe('2017-01-01T00:00:00.000Z')
    expect(parseAccessLogTimestamp('10/Oct/2026:10:00:00 +0059')).toBe('2026-10-10T09:01:00.000Z')
    expect(parseAccessLogTimestamp('01/Jan/1970:00:00:00 +0000')).toBe('1970-01-01T00:00:00.000Z')
    // In UTC this is the year 10000, whose ISO text (`+010000-…`) sorts before 2026.
    expect(parseAccessLogTimestamp('31/Dec/9999:23:59:59 -0500')).toBeNull()
    expect(parseAccessLogTimestamp('31/Dec/9999:23:59:59 +0000')).toBe('9999-12-31T23:59:59.000Z')
  })
})

describe('unescapeAccessLogField', () => {
  it('decodes nginx and Apache escapes, with escaped bytes read as UTF-8', () => {
    expect(unescapeAccessLogField('q=\\x22ai\\x22')).toBe('q="ai"')
    expect(unescapeAccessLogField('Agent \\"quoted\\" \\\\ path')).toBe('Agent "quoted" \\ path')
    expect(unescapeAccessLogField('caf\\xC3\\xA9 \\xE2\\x80\\x99s')).toBe('café ’s')
    expect(unescapeAccessLogField('tab\\there')).toBe('tab\there')
    // Apache and lighttpd write a backspace as `\b`.
    expect(unescapeAccessLogField('back\\bspace')).toBe('back\bspace')
    // A backslash that starts no escape is kept as written; no server writes `\f`.
    expect(unescapeAccessLogField('C:\\qdir \\x4 \\f')).toBe('C:\\qdir \\x4 \\f')
  })
})

describe('parseCombinedLogLine', () => {
  it('reads every field of a combined line', () => {
    const line = combinedLine({
      client: GPTBOT_IP, at: Date.UTC(2026, 11, 7, 1, 5), offset: 60, request: 'GET /pricing?plan=pro HTTP/1.1',
      status: 200, bytes: 18234, referer: 'https://chatgpt.com/', userAgent: GPTBOT_UA,
    })
    expect(parseCombinedLogLine(line)).toEqual({
      ok: true,
      request: {
        remoteIp: GPTBOT_IP, observedAt: '2026-12-07T01:05:00.000Z', method: 'GET', target: '/pricing?plan=pro',
        status: 200, responseSizeBytes: 18234, referer: 'https://chatgpt.com/', userAgent: GPTBOT_UA,
      },
    })
  })

  it('reads `-` as a missing referer, user agent, size or status', () => {
    const read = parseCombinedLogLine(`198.51.100.9 - - [${clfTime(BASE)}] "HEAD / HTTP/1.0" - - "-" "-"`)
    expect(read).toEqual({
      ok: true,
      request: { remoteIp: '198.51.100.9', observedAt: '2026-12-07T00:00:00.000Z', method: 'HEAD', target: '/', status: null, responseSizeBytes: null, referer: null, userAgent: null },
    })
  })

  it('takes the client address from IPv6, bracketed (with or without a port), zoned and ip:port forms, and leaves a hostname unread', () => {
    const client = (value: string) => {
      const read = parseCombinedLogLine(`${value} - - [${clfTime(BASE)}] "GET / HTTP/1.1" 200 1 "-" "${CHROME_UA}"`)
      return read.ok ? read.request.remoteIp : read.issue
    }
    expect(client('2001:db8::1')).toBe('2001:db8::1')
    expect(client('[2001:db8::1]')).toBe('2001:db8::1')
    expect(client('[2001:db8::1]:51234')).toBe('2001:db8::1')
    expect(client('fe80::1%eth0')).toBe('fe80::1')
    expect(client('198.51.100.61:51234')).toBe('198.51.100.61')
    expect(client('crawl-66-249-66-1.googlebot.com')).toBeNull()
    expect(client('unix:')).toBeNull()
  })

  it('skips a line whose first field is not the client address, when the address comes after it', () => {
    const rest = `- - [${clfTime(BASE)}] "GET /pricing HTTP/1.1" 200 18234 "-" "${GPTBOT_UA}"`
    const notFirst = { ok: false, issue: TrafficLogLineIssues['client-address-not-first'] }
    // Apache's vhost_combined: `%v:%p %h %l %u %t ...`.
    expect(parseCombinedLogLine(`www.example.com:443 ${GPTBOT_IP} ${rest}`)).toEqual(notFirst)
    expect(parseCombinedLogLine(`www.example.com:80 [2001:db8::1] ${rest}`)).toEqual(notFirst)
    // A vhost that is itself an address (Apache's fallback server name, or a
    // request to the server's IP), a client logged by name, and an
    // authenticated user: the field after the first is the client.
    expect(parseCombinedLogLine(`127.0.1.1:80 ${GPTBOT_IP} ${rest}`)).toEqual(notFirst)
    expect(parseCombinedLogLine(`www.example.com:443 crawl-66-249-66-1.googlebot.com ${rest}`)).toEqual(notFirst)
    expect(parseCombinedLogLine(`www.example.com:443 ${GPTBOT_IP} - alice [${clfTime(BASE)}] "GET /pricing HTTP/1.1" 200 18234 "-" "${GPTBOT_UA}"`)).toEqual(notFirst)
    // nginx `$host $remote_addr - $remote_user …` for a request to the bare server IP.
    expect(parseCombinedLogLine(`203.0.113.5 ${GPTBOT_IP} ${rest}`)).toEqual(notFirst)
    // A host name, then the address in the ident field and one value after it.
    expect(parseCombinedLogLine(`www.example.com ${GPTBOT_IP} - [${clfTime(BASE)}] "GET /pricing HTTP/1.1" 200 18234 "-" "${GPTBOT_UA}"`)).toEqual(notFirst)
    // A forwarded-for list logged where the client address belongs, with or without spaces.
    expect(parseCombinedLogLine(`${GPTBOT_IP}, 10.0.0.1 ${rest}`)).toEqual(notFirst)
    expect(parseCombinedLogLine(`${GPTBOT_IP}, 10.0.0.2, 10.0.0.1 ${rest}`)).toEqual(notFirst)
    expect(parseCombinedLogLine(`${GPTBOT_IP},10.0.0.1 ${rest}`)).toEqual(notFirst)
    // Control: the same line with the address first is read, and a hostname
    // or a socket in that field stays an address Canonry cannot read.
    expect(parseCombinedLogLine(`${GPTBOT_IP} ${rest}`)).toMatchObject({ ok: true, request: { remoteIp: GPTBOT_IP, target: '/pricing' } })
    expect(parseCombinedLogLine(`crawl-66-249-66-1.googlebot.com ${rest}`)).toMatchObject({ ok: true, request: { remoteIp: null } })
    expect(parseCombinedLogLine(`unix: ${rest}`)).toMatchObject({ ok: true, request: { remoteIp: null } })
    // A client logged by name with an identd user: the ident is no address.
    expect(parseCombinedLogLine(`crawl-66-249-66-1.googlebot.com bob - [${clfTime(BASE)}] "GET /pricing HTTP/1.1" 200 18234 "-" "${GPTBOT_UA}"`)).toMatchObject({ ok: true, request: { remoteIp: null } })
  })

  it('reads a client address followed by a value in the ident field, as lighttpd and identd log', () => {
    const line = (prefix: string) => parseCombinedLogLine(`${prefix} [${clfTime(BASE)}] "GET /pricing HTTP/1.1" 200 18234 "-" "${GPTBOT_UA}"`)
    // lighttpd's default `%h %V %u`: the Host header, a name or an address, where ident belongs.
    expect(line(`${GPTBOT_IP} www.example.com -`)).toMatchObject({ ok: true, request: { remoteIp: GPTBOT_IP } })
    expect(line(`${GPTBOT_IP} 203.0.113.5 -`)).toMatchObject({ ok: true, request: { remoteIp: GPTBOT_IP } })
    // An identd answer, and a user name with a space after an empty ident.
    expect(line(`${GPTBOT_IP} bob -`)).toMatchObject({ ok: true, request: { remoteIp: GPTBOT_IP } })
    expect(line(`${GPTBOT_IP} - John Smith`)).toMatchObject({ ok: true, request: { remoteIp: GPTBOT_IP } })
  })

  it('reads the request line forms servers log', () => {
    const target = (request: string) => {
      const read = parseCombinedLogLine(`198.51.100.9 - - [${clfTime(BASE)}] "${request}" 200 1 "-" "${CHROME_UA}"`)
      return read.ok ? `${read.request.method} ${read.request.target}` : read.issue
    }
    expect(target('get /a?b=1 HTTP/2.0')).toBe('GET /a?b=1')
    expect(target('GET /legacy')).toBe('GET /legacy')
    expect(target('GET https://www.example.com/x HTTP/1.1')).toBe('GET https://www.example.com/x')
    expect(target('OPTIONS * HTTP/1.1')).toBe('OPTIONS *')
    expect(target('GET /search?q=\\x22ai\\x22 HTTP/1.1')).toBe('GET /search?q="ai"')
    expect(target('CONNECT www.example.com:443 HTTP/1.1')).toBe(TrafficLogLineIssues['invalid-request-line'])
    expect(target('-')).toBe(TrafficLogLineIssues['invalid-request-line'])
    expect(target('\\x16\\x03\\x01\\x02\\x00\\x01')).toBe(TrafficLogLineIssues['invalid-request-line'])
    expect(target('GET')).toBe(TrafficLogLineIssues['invalid-request-line'])
  })

  it('names why a line cannot be read', () => {
    const ok = `198.51.100.9 - - [${clfTime(BASE)}] "GET / HTTP/1.1" 200 1 "-" "${CHROME_UA}"`
    expect(parseCombinedLogLine(`${ok} "203.0.113.1, 10.0.0.1"`).ok).toBe(true)
    expect(parseCombinedLogLine(`${ok}junk`)).toEqual({ ok: false, issue: TrafficLogLineIssues['format-mismatch'] })
    expect(parseCombinedLogLine(`198.51.100.9 - - [${clfTime(BASE)}] "GET / HTTP/1.1" 200 1`)).toEqual({ ok: false, issue: TrafficLogLineIssues['format-mismatch'] })
    expect(parseCombinedLogLine(`198.51.100.9 - - [${clfTime(BASE)}] "GET / HTTP/1.1 200 1 "-" "-"`)).toEqual({ ok: false, issue: TrafficLogLineIssues['format-mismatch'] })
    expect(parseCombinedLogLine('{"msg":"upstream timed out"}')).toEqual({ ok: false, issue: TrafficLogLineIssues['format-mismatch'] })
    expect(parseCombinedLogLine(`198.51.100.9 - - [31/Feb/2026:10:00:00 +0000] "GET / HTTP/1.1" 200 1 "-" "-"`)).toEqual({ ok: false, issue: TrafficLogLineIssues['invalid-timestamp'] })
    expect(parseCombinedLogLine(`198.51.100.9 - - [${clfTime(BASE)}] "GET / HTTP/1.1" 999 1 "-" "-"`)).toEqual({ ok: false, issue: TrafficLogLineIssues['invalid-status'] })
    expect(parseCombinedLogLine(`198.51.100.9 - - [${clfTime(BASE)}] "GET /${'a'.repeat(TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH)} HTTP/1.1" 200 1 "-" "-"`)).toEqual({ ok: false, issue: TrafficLogLineIssues['line-too-long'] })
    // A line exactly at the limit is read; one character more is not.
    const sized = (length: number) => {
      const line = (path: string) => `198.51.100.9 - - [${clfTime(BASE)}] "GET /${path} HTTP/1.1" 200 1 "-" "-"`
      return line('a'.repeat(length - line('').length))
    }
    expect(sized(TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH)).toHaveLength(TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH)
    expect(parseCombinedLogLine(sized(TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH)).ok).toBe(true)
    expect(parseCombinedLogLine(sized(TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH + 1))).toEqual({ ok: false, issue: TrafficLogLineIssues['line-too-long'] })
  })
})

describe('readAccessLogText', () => {
  const fixture = buildAccessLogFixture(BASE)

  it('skips a request timed further ahead than the clock skew it allows', () => {
    const importAt = BASE + 12 * 3_600_000
    const line = (at: number) => combinedLine({ client: GPTBOT_IP, at, request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, userAgent: GPTBOT_UA })
    const text = [
      line(importAt - 60_000),
      // A server clock a few minutes fast.
      line(importAt + 10 * 60_000),
      line(importAt + 2 * 86_400_000),
      `${GPTBOT_IP} - - [31/Dec/9999:23:59:59 -0500] "GET /pricing HTTP/1.1" 200 18234 "-" "${GPTBOT_UA}"`,
    ].join('\n')
    const result = readAccessLogText(text, { format: TrafficLogFormats.combined, host: ACCESS_LOG_SITE_HOST, notAfterMs: importAt + 86_400_000 })
    expect(result.events.map(event => event.observedAt)).toEqual([new Date(importAt - 60_000).toISOString(), new Date(importAt + 10 * 60_000).toISOString()])
    expect(result.issueCounts).toEqual([{ reason: TrafficLogLineIssues['invalid-timestamp'], lines: 1 }, { reason: TrafficLogLineIssues['future-timestamp'], lines: 1 }])
    expect(result.issues).toEqual([{ lineNumber: 3, reason: TrafficLogLineIssues['future-timestamp'] }, { lineNumber: 4, reason: TrafficLogLineIssues['invalid-timestamp'] }])
    expect(result.lastRequestAt).toBe(new Date(importAt + 10 * 60_000).toISOString())
    // Control: without a limit, the far line is read.
    expect(read(text).linesParsed).toBe(3)
  })

  it('counts every line of a mixed log by what became of it, and never stops on a bad one', () => {
    const result = read(fixture.text)
    expect(result.linesRead).toBe(ACCESS_LOG_FIXTURE_EXPECTED.linesRead)
    expect(result.linesParsed).toBe(ACCESS_LOG_FIXTURE_EXPECTED.linesParsed)
    expect(result.linesSkipped).toBe(ACCESS_LOG_FIXTURE_EXPECTED.linesSkipped)
    expect(result.linesRead).toBe(result.linesParsed + result.linesSkipped)
    expect(result.issueCounts).toEqual(ACCESS_LOG_FIXTURE_EXPECTED.issueCounts)
    expect(result.issueCounts.reduce((sum, entry) => sum + entry.lines, 0)).toBe(result.linesSkipped)
    // File line numbers: the junk starts at line 48, after two blank lines that are not read.
    expect(result.issues).toEqual([
      { lineNumber: 48, reason: 'invalid-request-line' },
      { lineNumber: 49, reason: 'format-mismatch' },
      { lineNumber: 50, reason: 'format-mismatch' },
      { lineNumber: 51, reason: 'format-mismatch' },
      { lineNumber: 52, reason: 'invalid-timestamp' },
      { lineNumber: 53, reason: 'invalid-status' },
      { lineNumber: 54, reason: 'line-too-long' },
      { lineNumber: 55, reason: 'invalid-request-line' },
    ])
    expect(read(fixture.text, 1001).issues[0]).toEqual({ lineNumber: 1048, reason: 'invalid-request-line' })
    expect(result.firstRequestAt).toBe(new Date(fixture.at(0, 15, 0)).toISOString())
    expect(result.lastRequestAt).toBe(new Date(fixture.at(13, 0, 0)).toISOString())
  })

  it('makes a generic-log request with the path, query and host a live source would', () => {
    const { events } = read(fixture.text)
    const byPath = (path: string) => events.filter(event => event.path === path)
    const docsSetup = byPath('/docs/setup').find(event => event.queryString === 'ref=chat')!
    expect(docsSetup).toMatchObject({
      sourceType: TrafficSourceTypes['generic-log'], host: ACCESS_LOG_SITE_HOST, requestUrl: `https://${ACCESS_LOG_SITE_HOST}/docs/setup?ref=chat`,
      observedAt: new Date(fixture.at(2, 15, 0)).toISOString(), status: 200, method: 'GET',
    })
    expect(byPath('/docs/api')[0]).toMatchObject({ host: ACCESS_LOG_SITE_HOST, requestUrl: `https://${ACCESS_LOG_SITE_HOST}/docs/api` })
    expect(byPath('*')[0]).toMatchObject({ method: 'OPTIONS', requestUrl: null, userAgent: null, responseSizeBytes: null })
    expect(byPath('/search')[0]).toMatchObject({ queryString: 'q=%22ai%20visibility%22' })
    // Written in UTC-05:00 on the previous local day.
    expect(events.find(event => event.userAgent?.includes('OAI-SearchBot'))!.observedAt).toBe(new Date(fixture.at(2, 10, 0)).toISOString())
  })

  it('gives identical lines different ids in one request and the same ids every time', () => {
    const twin = combinedLine({ client: GPTBOT_IP, at: BASE, request: 'GET /blog/ai-visibility HTTP/1.1', status: 200, bytes: 22011, userAgent: GPTBOT_UA })
    const first = read(`${twin}\n${twin}\n`).events.map(event => event.eventId)
    expect(new Set(first).size).toBe(2)
    expect(read(`${twin}\r\n${twin}\r\n`).events.map(event => event.eventId)).toEqual(first)
    // Alone in a request, the line reads as the first of its kind.
    expect(read(twin).events.map(event => event.eventId)).toEqual([first[0]])
    for (const id of first) expect(accessLogEventFingerprint(id)).toHaveLength(8)
    expect(accessLogEventFingerprint('ray-123')).toBeNull()
  })

  it('keeps agents\' file requests and form posts, which only the crawler and user-fetch rules name', () => {
    const lines = [
      combinedLine({ client: GPTBOT_IP, at: BASE + 60_000, request: 'GET /assets/app.js HTTP/1.1', status: 200, bytes: 120331, userAgent: GPTBOT_UA }),
      combinedLine({ client: GPTBOT_IP, at: BASE + 120_000, request: 'POST /api/search HTTP/1.1', status: 200, bytes: 512, userAgent: GPTBOT_UA }),
      combinedLine({ client: CHATGPT_USER_IP, at: BASE + 180_000, request: 'GET /logo.png HTTP/1.1', status: 200, bytes: 4410, userAgent: CHATGPT_USER_UA }),
    ]
    const { events } = read(lines.join('\n'))
    expect(events.map(hasAiTrafficEvidence)).toEqual([true, true, true])
    expect(buildTrafficProbeReport(events, { generatedAt: 'x' }).totals).toMatchObject({ crawlerHits: 2, aiUserFetchHits: 1, unknownHits: 0 })
  })

  it('keeps a browser agent\'s asset requests, which count apart from its page loads', () => {
    const lines = [
      combinedLine({ client: '198.51.100.20', at: BASE + 60_000, request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, userAgent: CLAUDE_AGENT_UA }),
      combinedLine({ client: '198.51.100.20', at: BASE + 61_000, request: 'GET /_next/static/chunks/main.js HTTP/1.1', status: 200, bytes: 90210, referer: `https://${ACCESS_LOG_SITE_HOST}/pricing`, userAgent: CLAUDE_AGENT_UA }),
    ]
    const { events } = read(lines.join('\n'))
    expect(events.map(hasAiTrafficEvidence)).toEqual([true, true])
    expect(buildTrafficProbeReport(events, { generatedAt: 'x' }).totals).toMatchObject({ aiUserFetchHits: 1, aiUserFetchBrowserNonPageHits: 1, unknownHits: 0 })
  })

  it('stores only what the full log would roll up: the AI evidence filter drops no bucket', () => {
    const { events } = read(fixture.text)
    // Canonry's own requests name an agent, as an unlisted bot would; the
    // predicate itself leaves them out.
    const own = events.filter(isSelfTraffic)
    expect(own.map(unrecognizedAgentName)).toEqual(own.map(() => expect.any(String)))
    expect(own.map(hasAiTrafficEvidence)).toEqual(own.map(() => false))
    const kept = events.filter(hasAiTrafficEvidence)
    expect(kept).toHaveLength(ACCESS_LOG_FIXTURE_EXPECTED.linesImported)
    expect(events.filter(isSelfTraffic)).toHaveLength(ACCESS_LOG_FIXTURE_EXPECTED.selfTrafficExcluded)
    expect(events.length - kept.length - ACCESS_LOG_FIXTURE_EXPECTED.selfTrafficExcluded).toBe(ACCESS_LOG_FIXTURE_EXPECTED.linesWithoutAiEvidence)

    const all = buildTrafficProbeReport(events, { generatedAt: 'x' })
    const filtered = buildTrafficProbeReport(kept, { generatedAt: 'x' })
    expect(filtered.crawlerEventsHourly).toEqual(all.crawlerEventsHourly)
    expect(filtered.aiUserFetchEventsHourly).toEqual(all.aiUserFetchEventsHourly)
    expect(filtered.aiUserFetchLikelyFakeHourly).toEqual(all.aiUserFetchLikelyFakeHourly)
    expect(filtered.aiReferralEventsHourly).toEqual(all.aiReferralEventsHourly)
    expect(filtered.unrecognizedAgentEventsHourly).toEqual(all.unrecognizedAgentEventsHourly)
    expect(filtered.totals.aiUserFetchBrowserNonPageHits).toBe(all.totals.aiUserFetchBrowserNonPageHits)
    expect(all.totals).toMatchObject({
      crawlerHits: ACCESS_LOG_FIXTURE_EXPECTED.crawlerHits,
      aiUserFetchHits: ACCESS_LOG_FIXTURE_EXPECTED.aiUserFetchHits,
      aiUserFetchLikelyFakeHits: ACCESS_LOG_FIXTURE_EXPECTED.aiUserFetchLikelyFakeHits,
      aiReferralHits: ACCESS_LOG_FIXTURE_EXPECTED.aiReferralHits,
      selfTrafficExcluded: ACCESS_LOG_FIXTURE_EXPECTED.selfTrafficExcluded,
    })
    // Browsers make up the rest of the full log's unknown hits; the filtered
    // log's only unknown hit is the unrecognized bot.
    expect(all.totals.unknownHits).toBe(ACCESS_LOG_FIXTURE_EXPECTED.linesWithoutAiEvidence + ACCESS_LOG_FIXTURE_EXPECTED.unrecognizedAgentHits)
    expect(filtered.totals.unknownHits).toBe(ACCESS_LOG_FIXTURE_EXPECTED.unrecognizedAgentHits)
  })
})

describe('accessLogTimestampKey', () => {
  it('reads the time field after the client and ident fields, whatever brackets the client has', () => {
    const time = clfTime(BASE)
    const rest = `- - [${time}] "GET / HTTP/1.1" 200 1 "-" "-"`
    expect(accessLogTimestampKey(`198.51.100.9 ${rest}`)).toBe(time)
    expect(accessLogTimestampKey(`[2001:db8::1] ${rest}`)).toBe(time)
    expect(accessLogTimestampKey(`[2001:db8::1]:51234 ${rest}`)).toBe(time)
    expect(accessLogTimestampKey(`198.51.100.9 - jane doe [${time}] "GET / HTTP/1.1" 200 1 "-" "-"`)).toBe(time)
    expect(accessLogTimestampKey('{"msg":"upstream timed out"}')).toBeNull()
  })

  it('reads an indented line as the server does, after trimming it', () => {
    const time = clfTime(BASE)
    const line = `198.51.100.9 - - [${time}] "GET / HTTP/1.1" 200 1 "-" "-"`
    expect(accessLogTimestampKey(`  ${line}`)).toBe(time)
    expect(accessLogTimestampKey(`\t${line}`)).toBe(time)
    expect(read(`  ${line}`).events).toHaveLength(1)
  })
})

describe('AccessLogChunker', () => {
  function chunkAll(lines: readonly string[], options?: ConstructorParameters<typeof AccessLogChunker>[0]): AccessLogChunk[] {
    const chunker = new AccessLogChunker(options)
    const chunks = lines.flatMap(line => chunker.push(line))
    return [...chunks, ...chunker.finish()]
  }
  const key = (line: string) => line.slice(line.indexOf('[') + 1, line.indexOf(']'))

  it('splits a log at seconds no other request shares, keeping every line once and in order', () => {
    // Groups of three requests per second, so a cut at a fixed line count would split them.
    const lines = Array.from({ length: 60 }, (_, index) => combinedLine({
      client: '198.51.100.9', at: BASE + Math.floor(index / 3) * 1000, request: 'GET /pricing HTTP/1.1', status: 200, bytes: 1, userAgent: CHROME_UA,
    }))
    const chunks = chunkAll(lines, { maxLines: 10, lookahead: 4 })
    expect(chunks.flatMap(chunk => chunk.text.split('\n'))).toEqual(lines)
    let next = 1
    for (const chunk of chunks) {
      expect(chunk.firstLineNumber).toBe(next)
      expect(chunk.lines).toBeLessThanOrEqual(10)
      next += chunk.lines
    }
    const seen = new Map<string, number>()
    chunks.forEach((chunk, index) => {
      for (const line of chunk.text.split('\n')) {
        const owner = seen.get(key(line))
        expect(owner ?? index, `second ${key(line)} split across requests`).toBe(index)
        seen.set(key(line), index)
      }
    })
    // Cut at the soft limit (three quarters of 10) as soon as a second ends.
    expect(chunks.map(chunk => chunk.lines)).toEqual([9, 9, 9, 9, 9, 9, 6])
  })

  it('keeps indented lines that share a second in one request', () => {
    const lines = Array.from({ length: 60 }, (_, index) => `  ${combinedLine({
      client: '198.51.100.9', at: BASE + Math.floor(index / 3) * 1000, request: 'GET /pricing HTTP/1.1', status: 200, bytes: 1, userAgent: CHROME_UA,
    })}`)
    const chunks = chunkAll(lines, { maxLines: 10, lookahead: 4 })
    expect(chunks.map(chunk => chunk.lines)).toEqual([9, 9, 9, 9, 9, 9, 6])
    expect(chunks.flatMap(chunk => chunk.text.split('\n'))).toEqual(lines)
  })

  it('splits a second only at the hard limit, and counts blank lines in line numbers', () => {
    const same = combinedLine({ client: '198.51.100.9', at: BASE, request: 'GET / HTTP/1.1', status: 200, bytes: 1, userAgent: CHROME_UA })
    const chunks = chunkAll(['', ...Array.from({ length: 12 }, () => same)], { maxLines: 8, lookahead: 4 })
    expect(chunks.map(chunk => [chunk.firstLineNumber, chunk.lines])).toEqual([[1, 8], [9, 5]])
  })

  it('closes a chunk at the text limit, even inside a second it would rather not split', () => {
    // One second throughout: no cut is clean, so only a hard limit closes a
    // chunk, and the text limit binds before the line limit.
    const lines = Array.from({ length: 300 }, (_, index) => combinedLine({
      client: '198.51.100.9', at: BASE, request: `GET /guides/page-${index} HTTP/1.1`, status: 200, bytes: 1, userAgent: CHROME_UA,
    }))
    const chunks = chunkAll(lines, { maxLines: 1_000, maxTextLength: 10_000, lookahead: 50 })
    expect(chunks.length).toBeGreaterThanOrEqual(Math.ceil(lines.join('\n').length / 10_000))
    for (const chunk of chunks) expect(chunk.text.length).toBeLessThanOrEqual(10_000)
    expect(chunks.flatMap(chunk => chunk.text.split('\n'))).toEqual(lines)
  })

  it('cuts an over-long line just past the limit, so the server still skips it as too long', () => {
    const long = combinedLine({ client: '198.51.100.9', at: BASE, request: `GET /?q=${'A'.repeat(40_000)} HTTP/1.1`, status: 414, bytes: 0, userAgent: CHROME_UA })
    const [chunk] = chunkAll([long])
    expect(chunk!.text).toHaveLength(TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH + 1)
    expect(read(chunk!.text).issueCounts).toEqual([{ reason: TrafficLogLineIssues['line-too-long'], lines: 1 }])
  })

  it('measures direct and streamed lines after trimming, even when whitespace spans reads', async () => {
    const line = (path: string) => combinedLine({ client: GPTBOT_IP, at: BASE, request: `GET /${path} HTTP/1.1`, status: 200, bytes: 1, userAgent: GPTBOT_UA })
    const full = line('a'.repeat(TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH - line('').length))
    const padding = ' \t'.repeat(20_000)
    const [whole] = chunkAll([`   ${full}`])
    expect(whole!.text).toBe(`   ${full}`)
    expect(read(whole!.text).linesParsed).toBe(1)
    const [padded] = chunkAll([padding + full], { maxTextLength: full.length })
    expect.soft(padded!.text).toHaveLength(full.length)
    // A cut in the middle of the spaces would leave a valid-looking request.
    const [cut] = chunkAll([`   ${full}${padding}x`])
    expect(cut!.text).toHaveLength(TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH + 1)
    expect.soft(read(cut!.text).issueCounts).toEqual([{ reason: TrafficLogLineIssues['line-too-long'], lines: 1 }])

    async function streamed(reads: string[], maxTextLength?: number) {
      const lines: string[] = []
      for await (const text of readAccessLogLines(Readable.from(reads))) lines.push(text)
      return chunkAll(lines, { maxTextLength })
    }
    const [chunk] = await streamed(['   ', full.slice(0, -1), full.slice(-1), padding, '\r\n', full, padding, 'x'])
    expect.soft(read(chunk!.text)).toMatchObject({
      linesParsed: 1,
      issues: [{ lineNumber: 2, reason: TrafficLogLineIssues['line-too-long'] }],
    })

    // Reintroducing padding after a read boundary would split the pair
    // and reset the identical request's occurrence number in the next chunk.
    const same = line('pricing')
    const pair = await streamed([padding, '   ', same, '\n', same], 2 * same.length + 1)
    const events = pair.flatMap(part => read(part.text).events)
    expect(new Set(events.map(event => event.eventId)).size).toBe(2)
  })

  it('keeps every request of a large log inside the API bounds', () => {
    const lines = Array.from({ length: 12_000 }, (_, index) => combinedLine({
      client: `198.51.100.${index % 200}`, at: BASE + Math.floor(index / 4) * 1000, request: `GET /page/${index} HTTP/1.1`, status: 200, bytes: index, userAgent: CHROME_UA,
    }))
    const chunks = chunkAll(lines)
    expect(chunks.length).toBeGreaterThan(2)
    for (const chunk of chunks) {
      expect(chunk.lines).toBeLessThanOrEqual(TRAFFIC_LOG_IMPORT_MAX_LINES)
      expect(chunk.text.length).toBeLessThanOrEqual(TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH)
      expect(accessLogTextWithinLimits(chunk.text)).toBe(true)
    }
    expect(chunks.reduce((sum, chunk) => sum + chunk.lines, 0)).toBe(lines.length)
    expect(accessLogTextWithinLimits(lines.slice(0, TRAFFIC_LOG_IMPORT_MAX_LINES + 1).join('\n'))).toBe(false)
  })
})
