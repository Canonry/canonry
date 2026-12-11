import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import {
  TRAFFIC_LOG_IMPORT_ISSUE_SAMPLE_LIMIT,
  TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH,
  TRAFFIC_LOG_IMPORT_MAX_LINES,
  TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH,
  TrafficEventConfidences,
  TrafficEvidenceKinds,
  TrafficLogLineIssues,
  trafficLogLineIssueSchema,
  TrafficSourceTypes,
  type NormalizedTrafficRequest,
  type TrafficLogFormat,
  type TrafficLogLineIssue,
  type TrafficLogLineIssueCount,
  type TrafficLogLineIssueSample,
} from '@canonry/canonry-contracts'

/** One request read from an access-log line, before it becomes a normalized traffic request. */
export interface AccessLogRequest {
  /** The client address when it is an IP address; null for `-`, a hostname or a socket path. */
  remoteIp: string | null
  /** UTC ISO 8601. */
  observedAt: string
  method: string
  /** The request target as logged: `/path?query`, an absolute URL, or `*`. */
  target: string
  status: number | null
  responseSizeBytes: number | null
  referer: string | null
  userAgent: string | null
}

export type AccessLogLineRead =
  | { ok: true, request: AccessLogRequest }
  | { ok: false, issue: TrafficLogLineIssue }

const MONTHS: ReadonlyMap<string, number> = new Map([
  ['jan', 0], ['feb', 1], ['mar', 2], ['apr', 3], ['may', 4], ['jun', 5],
  ['jul', 6], ['aug', 7], ['sep', 8], ['oct', 9], ['nov', 10], ['dec', 11],
])
// `10/Oct/2000:13:55:36 -0700`, with optional fractional seconds and an
// optional colon in the offset.
const TIMESTAMP = /^(\d{1,2})\/([a-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,9}))? ([+-])(\d{2}):?(\d{2})$/i
const METHOD = /^[a-z][\w-]{0,31}$/i
const PROTOCOL = /^HTTP\/\d+(?:\.\d+)?$/i
const ABSOLUTE_TARGET = /^https?:\/\//i
const STATUS = /^[1-5]\d\d$/
const DIGITS = /^\d+$/
const IPV4_WITH_PORT = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/
const BRACKETED_ADDRESS = /^\[([^\]]+)\](?::\d+)?$/
const HEX_PAIR = /^[\da-f]{2}$/i
// The escapes Apache (`ap_escape_logitem`) and lighttpd write besides `\xhh`;
// nginx writes `\xXX` only.
const SIMPLE_ESCAPES: ReadonlyMap<string, number> = new Map([
  ['b', 0x08], ['n', 0x0a], ['r', 0x0d], ['t', 0x09], ['v', 0x0b], ['"', 0x22], ['\\', 0x5c],
])
const UTF8 = new TextDecoder('utf-8')

/** `[time]` as UTC ISO 8601, or null when it is not a real date, time and offset. */
export function parseAccessLogTimestamp(value: string): string | null {
  const match = TIMESTAMP.exec(value.trim())
  if (!match) return null
  const [, dd, mon, yyyy, hh, mi, ss, fraction, sign, offsetHh, offsetMm] = match
  const month = MONTHS.get(mon!.toLowerCase())
  const day = Number(dd)
  const year = Number(yyyy)
  const hour = Number(hh)
  const minute = Number(mi)
  const second = Number(ss)
  const offsetHours = Number(offsetHh)
  const offsetMinutes = Number(offsetMm)
  if (month === undefined || year < 1970 || day < 1 || hour > 23 || minute > 59 || second > 60) return null
  if (offsetHours > 14 || offsetMinutes > 59) return null
  // Date.UTC rolls 31 Apr over to 1 May; a day the month lacks is not a date.
  if (new Date(Date.UTC(year, month, day)).getUTCDate() !== day) return null
  const milliseconds = fraction ? Math.floor(Number(`0.${fraction}`) * 1000) : 0
  const offsetMs = (sign === '-' ? -1 : 1) * (offsetHours * 60 + offsetMinutes) * 60_000
  const instant = Date.UTC(year, month, day, hour, minute, second, milliseconds) - offsetMs
  // Past the year 9999 the ISO text gains a sign (`+010000-…`) and no longer
  // sorts as a time.
  if (!Number.isFinite(instant) || new Date(instant).getUTCFullYear() > 9999) return null
  return new Date(instant).toISOString()
}

/** The quoted field opening at `start`: its raw (still escaped) text and the index after its closing quote. */
function readQuoted(line: string, start: number): { raw: string, end: number } | null {
  if (line.charCodeAt(start) !== 0x22) return null
  let index = start + 1
  while (index < line.length) {
    const code = line.charCodeAt(index)
    if (code === 0x5c) {
      index += 2
      continue
    }
    if (code === 0x22) return { raw: line.slice(start + 1, index), end: index + 1 }
    index += 1
  }
  return null
}

function pushUtf8(bytes: number[], text: string): void {
  for (const byte of Buffer.from(text, 'utf8')) bytes.push(byte)
}

/**
 * A logged field's text. nginx writes `"`, `\` and bytes outside printable
 * ASCII as `\xXX`; Apache writes `\"`, `\\`, `\n`/`\t`-style whitespace and
 * `\xhh`. Escaped bytes are decoded as UTF-8 together with the text around
 * them, so an escaped multi-byte character reads as that character.
 */
export function unescapeAccessLogField(raw: string): string {
  if (!raw.includes('\\')) return raw
  const bytes: number[] = []
  let plainStart = 0
  let index = 0
  while (index < raw.length) {
    if (raw.charCodeAt(index) !== 0x5c) {
      index += 1
      continue
    }
    pushUtf8(bytes, raw.slice(plainStart, index))
    const next = raw[index + 1] ?? ''
    const hex = raw.slice(index + 2, index + 4)
    const simple = SIMPLE_ESCAPES.get(next)
    if (next === 'x' && HEX_PAIR.test(hex)) {
      bytes.push(Number.parseInt(hex, 16))
      index += 4
    } else if (simple !== undefined) {
      bytes.push(simple)
      index += 2
    } else {
      // A backslash that starts no escape is kept as written.
      bytes.push(0x5c)
      index += 1
    }
    plainStart = index
  }
  pushUtf8(bytes, raw.slice(plainStart))
  return UTF8.decode(Uint8Array.from(bytes))
}

function optionalField(raw: string): string | null {
  const value = unescapeAccessLogField(raw)
  return value === '' || value === '-' ? null : value
}

/** The client address when it is an IP address (brackets and a port after them, an IPv6 zone and an IPv4 port removed). */
function clientIp(value: string): string | null {
  let address = value
  const bracketed = BRACKETED_ADDRESS.exec(address)
  if (bracketed) address = bracketed[1]!
  const zone = address.indexOf('%')
  if (zone > 0) address = address.slice(0, zone)
  const withPort = IPV4_WITH_PORT.exec(address)
  if (withPort) address = withPort[1]!
  return isIP(address) === 0 ? null : address
}

function parseRequestLine(value: string | null): { method: string, target: string } | null {
  if (!value) return null
  const parts = value.split(' ').filter(part => part.length > 0)
  if (parts.length < 2) return null
  const method = parts[0]!
  if (!METHOD.test(method)) return null
  const last = parts.at(-1)!
  const target = parts.slice(1, parts.length > 2 && PROTOCOL.test(last) ? -1 : undefined).join(' ')
  if (target !== '*' && !target.startsWith('/') && !ABSOLUTE_TARGET.test(target)) return null
  return { method: method.toUpperCase(), target }
}

/**
 * Where a combined line's first fields end: the client (`host`), the ident,
 * and the `[time]` (`timeStart` is its ` [`, `timeEnd` its `]`). The user
 * field may hold spaces, so the time starts at the first ` [` after the ident.
 */
function combinedLineFields(line: string): { hostEnd: number, identEnd: number, timeStart: number, timeEnd: number } | null {
  const hostEnd = line.indexOf(' ')
  if (hostEnd <= 0) return null
  const identEnd = line.indexOf(' ', hostEnd + 1)
  if (identEnd < 0) return null
  const timeStart = line.indexOf(' [', identEnd)
  if (timeStart < 0) return null
  const timeEnd = line.indexOf(']', timeStart + 2)
  return timeEnd < 0 ? null : { hostEnd, identEnd, timeStart, timeEnd }
}

/**
 * Read one line of nginx `combined` / Apache Combined Log Format:
 * `host ident user [time] "request" status bytes "referer" "user-agent"`,
 * with anything after the user agent ignored. `-` stands for a missing
 * referer, user agent or byte count. A line that is not that layout, or whose
 * time, request or status cannot be read, returns the reason instead.
 */
export function parseCombinedLogLine(line: string): AccessLogLineRead {
  if (line.length > TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH) return { ok: false, issue: TrafficLogLineIssues['line-too-long'] }
  const mismatch = { ok: false, issue: TrafficLogLineIssues['format-mismatch'] } as const
  const fields = combinedLineFields(line)
  if (!fields) return mismatch
  const { hostEnd, identEnd, timeStart, timeEnd } = fields
  if (line[timeEnd + 1] !== ' ') return mismatch
  const request = readQuoted(line, timeEnd + 2)
  if (!request || line[request.end] !== ' ') return mismatch
  const statusEnd = line.indexOf(' ', request.end + 1)
  if (statusEnd < 0) return mismatch
  const bytesEnd = line.indexOf(' ', statusEnd + 1)
  if (bytesEnd < 0) return mismatch
  const referer = readQuoted(line, bytesEnd + 1)
  if (!referer || line[referer.end] !== ' ') return mismatch
  const userAgent = readQuoted(line, referer.end + 1)
  if (!userAgent) return mismatch
  const rest = line.slice(userAgent.end)
  if (rest.length > 0 && !/^\s/.test(rest)) return mismatch

  // A field before the client address shifts the client into the ident
  // field and the ident into the user field, which then holds two values
  // (`- -`); or it leaves a forwarded-for list where the address belongs.
  // One value in the ident field alone is not a shift: lighttpd logs the Host
  // header there, and identd a user name.
  const host = line.slice(0, hostEnd)
  const ident = line.slice(hostEnd + 1, identEnd)
  const remoteIp = clientIp(host)
  const shifted = (ident !== '-' && line.slice(identEnd + 1, timeStart).includes(' '))
    || (remoteIp === null && clientIp(ident) !== null)
  if (host.includes(',') || shifted) {
    return { ok: false, issue: TrafficLogLineIssues['client-address-not-first'] }
  }
  const observedAt = parseAccessLogTimestamp(line.slice(timeStart + 2, timeEnd))
  if (!observedAt) return { ok: false, issue: TrafficLogLineIssues['invalid-timestamp'] }
  const requestLine = parseRequestLine(optionalField(request.raw))
  if (!requestLine) return { ok: false, issue: TrafficLogLineIssues['invalid-request-line'] }
  const statusText = line.slice(request.end + 1, statusEnd)
  if (statusText !== '-' && !STATUS.test(statusText)) return { ok: false, issue: TrafficLogLineIssues['invalid-status'] }
  const bytesText = line.slice(statusEnd + 1, bytesEnd)
  const bytes = DIGITS.test(bytesText) ? Number(bytesText) : null

  return {
    ok: true,
    request: {
      remoteIp,
      observedAt,
      method: requestLine.method,
      target: requestLine.target,
      status: statusText === '-' ? null : Number(statusText),
      responseSizeBytes: bytes !== null && Number.isSafeInteger(bytes) ? bytes : null,
      referer: optionalField(referer.raw),
      userAgent: optionalField(userAgent.raw),
    },
  }
}

/** Path, query and URL of a request target; an origin-form target takes `host`. */
function targetParts(target: string, host: string): { host: string, path: string, queryString: string | null, requestUrl: string | null } {
  if (target === '*') return { host, path: '*', queryString: null, requestUrl: null }
  try {
    // Concatenate rather than resolve, so a `//double/slash` path stays a path.
    const url = new URL(ABSOLUTE_TARGET.test(target) ? target : `https://${host}${target}`)
    return {
      host: url.hostname || host,
      path: url.pathname || '/',
      queryString: url.search ? url.search.slice(1) : null,
      requestUrl: url.href,
    }
  } catch {
    const queryStart = target.indexOf('?')
    const path = queryStart < 0 ? target : target.slice(0, queryStart)
    const query = queryStart < 0 ? '' : target.slice(queryStart + 1)
    return { host, path: path || '/', queryString: query || null, requestUrl: null }
  }
}

export const ACCESS_LOG_EVENT_ID_PREFIX = 'log:'
const FINGERPRINT_HEX_LENGTH = 16

/**
 * The event id of a log line: a hash of the line and how many identical lines
 * came before it in the same request. Two identical lines are two requests,
 * and the same line imported again gets the same id, so it is not counted twice.
 */
export function accessLogEventId(line: string, occurrence: number): string {
  const digest = createHash('sha256').update(`${occurrence}\n${line}`).digest('hex')
  return `${ACCESS_LOG_EVENT_ID_PREFIX}${digest.slice(0, FINGERPRINT_HEX_LENGTH)}`
}

/** The 8-byte fingerprint inside an access-log event id, or null for another source's id. */
export function accessLogEventFingerprint(eventId: string): Buffer | null {
  if (!eventId.startsWith(ACCESS_LOG_EVENT_ID_PREFIX)) return null
  const hex = eventId.slice(ACCESS_LOG_EVENT_ID_PREFIX.length)
  if (hex.length !== FINGERPRINT_HEX_LENGTH || !/^[0-9a-f]+$/.test(hex)) return null
  return Buffer.from(hex, 'hex')
}

export interface AccessLogReadOptions {
  format: TrafficLogFormat
  /** The site's host, for request targets that name only a path. */
  host: string
  /** Line number of the text's first line in its file. Default 1. */
  firstLineNumber?: number
  issueSampleLimit?: number
  /** A request timed after this (epoch milliseconds) is skipped as `future-timestamp`. Default: no limit. */
  notAfterMs?: number
}

export interface AccessLogRead {
  /** One normalized request per parsed line, in line order. */
  events: NormalizedTrafficRequest[]
  linesRead: number
  linesParsed: number
  linesSkipped: number
  issueCounts: TrafficLogLineIssueCount[]
  issues: TrafficLogLineIssueSample[]
  firstRequestAt: string | null
  lastRequestAt: string | null
}

/** Whether `text` fits one import request. */
export function accessLogTextWithinLimits(text: string): boolean {
  return text.length <= TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH && splitLogLines(text).length <= TRAFFIC_LOG_IMPORT_MAX_LINES
}

function splitLogLines(text: string): string[] {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/**
 * Read access-log text into normalized traffic requests. Blank lines are not
 * read; a line that cannot be read is counted by reason and skipped, never
 * failing the rest. Each parsed line becomes a `generic-log` raw request whose
 * event id is stable across imports (`accessLogEventId`).
 */
export function readAccessLogText(text: string, options: AccessLogReadOptions): AccessLogRead {
  const firstLineNumber = options.firstLineNumber ?? 1
  const sampleLimit = options.issueSampleLimit ?? TRAFFIC_LOG_IMPORT_ISSUE_SAMPLE_LIMIT
  const events: NormalizedTrafficRequest[] = []
  const issueTotals = new Map<TrafficLogLineIssue, number>()
  const issues: TrafficLogLineIssueSample[] = []
  const occurrences = new Map<string, number>()
  let linesRead = 0
  let firstRequestAt: string | null = null
  let lastRequestAt: string | null = null

  splitLogLines(text).forEach((rawLine, index) => {
    const line = rawLine.trim()
    if (!line) return
    linesRead += 1
    const parsed = parseCombinedLogLine(line)
    const read: AccessLogLineRead = parsed.ok && options.notAfterMs !== undefined && Date.parse(parsed.request.observedAt) > options.notAfterMs
      ? { ok: false, issue: TrafficLogLineIssues['future-timestamp'] }
      : parsed
    if (!read.ok) {
      issueTotals.set(read.issue, (issueTotals.get(read.issue) ?? 0) + 1)
      if (issues.length < sampleLimit) issues.push({ lineNumber: firstLineNumber + index, reason: read.issue })
      return
    }
    const occurrence = occurrences.get(line) ?? 0
    occurrences.set(line, occurrence + 1)
    const { request } = read
    const target = targetParts(request.target, options.host)
    if (firstRequestAt === null || request.observedAt < firstRequestAt) firstRequestAt = request.observedAt
    if (lastRequestAt === null || request.observedAt > lastRequestAt) lastRequestAt = request.observedAt
    events.push({
      sourceType: TrafficSourceTypes['generic-log'],
      evidenceKind: TrafficEvidenceKinds['raw-request'],
      confidence: TrafficEventConfidences.observed,
      eventId: accessLogEventId(line, occurrence),
      observedAt: request.observedAt,
      method: request.method,
      requestUrl: target.requestUrl,
      host: target.host,
      path: target.path,
      queryString: target.queryString,
      status: request.status,
      userAgent: request.userAgent,
      remoteIp: request.remoteIp,
      referer: request.referer,
      latencyMs: null,
      requestSizeBytes: null,
      responseSizeBytes: request.responseSizeBytes,
      providerResource: { type: 'access_log', labels: { format: options.format } },
      providerLabels: {},
    })
  })

  const issueCounts = trafficLogLineIssueSchema.options.flatMap((reason) => {
    const lines = issueTotals.get(reason) ?? 0
    return lines > 0 ? [{ reason, lines }] : []
  })
  return {
    events,
    linesRead,
    linesParsed: events.length,
    linesSkipped: linesRead - events.length,
    issueCounts,
    issues,
    firstRequestAt,
    lastRequestAt,
  }
}

/** The `[time]` text of a log line, used to keep same-second lines together; null when the line has none. */
export function accessLogTimestampKey(line: string): string | null {
  // Trimmed as `readAccessLogText` reads it, so an indented line keys the same.
  const trimmed = line.trim()
  const fields = combinedLineFields(trimmed)
  return fields ? trimmed.slice(fields.timeStart + 2, fields.timeEnd) : null
}

export interface AccessLogChunk {
  /** The chunk's lines joined by `\n`. */
  text: string
  /** File line number of the chunk's first line. */
  firstLineNumber: number
  lines: number
}

export interface AccessLogChunkerOptions {
  maxLines?: number
  maxTextLength?: number
  /** Lines read ahead before a chunk is closed. */
  lookahead?: number
}

interface PendingLine {
  text: string
  key: string | null
}

/**
 * Cuts a log into import requests within the API's bounds. Two identical
 * lines are two requests only when they reach the server in the same request
 * (`accessLogEventId` counts identical lines per request), and identical
 * lines share their `[time]`. So once a chunk is three quarters full it is
 * closed only where none of the next `lookahead` lines repeats a time already
 * in the chunk; at the hard bounds it is closed regardless. A line longer than
 * the line limit is shortened to one character past it, which the server still
 * skips as `line-too-long`, so one line can never overflow a request.
 */
export class AccessLogChunker {
  private readonly maxLines: number
  private readonly maxTextLength: number
  private readonly lookahead: number
  private readonly softLines: number
  private readonly softTextLength: number
  private current: string[] = []
  private currentLength = 0
  private currentFirstLine = 1
  private readonly currentKeys = new Set<string>()
  private readonly ahead: PendingLine[] = []
  private readonly aheadKeyCounts = new Map<string, number>()
  /** Lines ahead whose time is already in the current chunk. */
  private conflicts = 0
  private nextLineNumber = 1

  constructor(options: AccessLogChunkerOptions = {}) {
    this.maxLines = options.maxLines ?? TRAFFIC_LOG_IMPORT_MAX_LINES
    this.maxTextLength = options.maxTextLength ?? TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH
    this.lookahead = options.lookahead ?? 500
    this.softLines = Math.floor(this.maxLines * 0.75)
    this.softTextLength = Math.floor(this.maxTextLength * 0.75)
  }

  /** Add the file's next line; returns the chunks it closed. */
  push(line: string): AccessLogChunk[] {
    // Measured as the server measures it, after trimming.
    const trimmed = line.trim()
    // A literal cut can end in whitespace and trim back to a valid request.
    const text = trimmed.length > TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH
      ? trimmed.slice(0, TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH) + trimmed.slice(-1)
      : line.length > this.maxTextLength ? trimmed : line
    const key = accessLogTimestampKey(text)
    this.ahead.push({ text, key })
    if (key !== null) {
      this.aheadKeyCounts.set(key, (this.aheadKeyCounts.get(key) ?? 0) + 1)
      if (this.currentKeys.has(key)) this.conflicts += 1
    }
    const closed: AccessLogChunk[] = []
    while (this.ahead.length > this.lookahead) this.advance(closed)
    return closed
  }

  /** Close every remaining chunk at the end of the file. */
  finish(): AccessLogChunk[] {
    const closed: AccessLogChunk[] = []
    while (this.ahead.length > 0) this.advance(closed)
    const last = this.close()
    if (last) closed.push(last)
    return closed
  }

  private advance(closed: AccessLogChunk[]): void {
    const next = this.ahead[0]!
    const addedLength = next.text.length + (this.current.length > 0 ? 1 : 0)
    const overHard = this.current.length + 1 > this.maxLines || this.currentLength + addedLength > this.maxTextLength
    const overSoft = this.current.length >= this.softLines || this.currentLength >= this.softTextLength
    if (this.current.length > 0 && (overHard || (overSoft && this.conflicts === 0))) {
      const chunk = this.close()
      if (chunk) closed.push(chunk)
    }
    this.ahead.shift()
    if (this.current.length === 0) this.currentFirstLine = this.nextLineNumber
    this.nextLineNumber += 1
    this.currentLength += next.text.length + (this.current.length > 0 ? 1 : 0)
    this.current.push(next.text)
    if (next.key === null) return
    const remaining = (this.aheadKeyCounts.get(next.key) ?? 1) - 1
    if (remaining === 0) this.aheadKeyCounts.delete(next.key)
    else this.aheadKeyCounts.set(next.key, remaining)
    if (this.currentKeys.has(next.key)) {
      this.conflicts -= 1
    } else {
      this.currentKeys.add(next.key)
      this.conflicts += remaining
    }
  }

  private close(): AccessLogChunk | null {
    if (this.current.length === 0) return null
    const chunk = { text: this.current.join('\n'), firstLineNumber: this.currentFirstLine, lines: this.current.length }
    this.current = []
    this.currentLength = 0
    this.currentKeys.clear()
    this.conflicts = 0
    return chunk
  }
}
