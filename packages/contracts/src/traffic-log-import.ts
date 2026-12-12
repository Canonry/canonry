import {
  TRAFFIC_LOG_IMPORT_ISSUE_SAMPLE_LIMIT,
  TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH,
  TRAFFIC_LOG_IMPORT_MAX_LINES,
  TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH,
  trafficLogLineIssueSchema,
  type TrafficLogFormat,
  type TrafficLogImportResponse,
  type TrafficLogLineIssue,
} from './traffic.js'

/**
 * Where a combined line's first fields end: the client (`host`), the ident,
 * and the `[time]` (`timeStart` is its ` [`, `timeEnd` its `]`). The user
 * field may hold spaces, so the time starts at the first ` [` after the ident.
 */
export function combinedLogLineFields(line: string): { hostEnd: number, identEnd: number, timeStart: number, timeEnd: number } | null {
  const hostEnd = line.indexOf(' ')
  if (hostEnd <= 0) return null
  const identEnd = line.indexOf(' ', hostEnd + 1)
  if (identEnd < 0) return null
  const timeStart = line.indexOf(' [', identEnd)
  if (timeStart < 0) return null
  const timeEnd = line.indexOf(']', timeStart + 2)
  return timeEnd < 0 ? null : { hostEnd, identEnd, timeStart, timeEnd }
}

/** The `[time]` text of a log line, used to keep same-second lines together; null when the line has none. */
export function accessLogTimestampKey(line: string): string | null {
  // Trimmed as `readAccessLogText` reads it, so an indented line keys the same.
  const trimmed = line.trim()
  const fields = combinedLogLineFields(trimmed)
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

/**
 * A whole file's import: the API response's fields summed over every part
 * (one request each) the file was split into, plus the file and the number
 * of parts. Bucket and sample row counts are rows written, so an hourly row
 * two parts both touched counts twice.
 */
export interface TrafficImportSummary extends TrafficLogImportResponse {
  file: string
  /** Import requests sent; not the logged requests `firstRequestAt` and `lastRequestAt` bound. */
  parts: number
}

export function emptyTrafficImportSummary(file: string, format: TrafficLogFormat): TrafficImportSummary {
  return {
    file,
    parts: 0,
    sourceId: null,
    sourceCreated: false,
    format,
    linesRead: 0,
    linesParsed: 0,
    linesSkipped: 0,
    selfTrafficExcluded: 0,
    linesWithoutAiEvidence: 0,
    linesImported: 0,
    linesDuplicate: 0,
    linesCoveredByOtherSource: 0,
    crawlerHits: 0,
    aiUserFetchHits: 0,
    aiUserFetchLikelyFakeHits: 0,
    aiUserFetchBrowserNonPageHits: 0,
    aiReferralHits: 0,
    unrecognizedAgentHits: 0,
    crawlerBucketRows: 0,
    aiUserFetchBucketRows: 0,
    aiReferralBucketRows: 0,
    sampleRows: 0,
    firstRequestAt: null,
    lastRequestAt: null,
    recordedThrough: null,
    issueCounts: [],
    issues: [],
  }
}

const SUMMED_FIELDS = [
  'linesRead', 'linesParsed', 'linesSkipped', 'selfTrafficExcluded', 'linesWithoutAiEvidence', 'linesImported',
  'linesDuplicate', 'linesCoveredByOtherSource', 'crawlerHits', 'aiUserFetchHits', 'aiUserFetchLikelyFakeHits', 'aiUserFetchBrowserNonPageHits',
  'aiReferralHits', 'unrecognizedAgentHits', 'crawlerBucketRows', 'aiUserFetchBucketRows', 'aiReferralBucketRows', 'sampleRows',
] as const satisfies ReadonlyArray<keyof TrafficLogImportResponse>

function earlier(a: string | null, b: string | null): string | null {
  if (a === null) return b
  if (b === null) return a
  return a <= b ? a : b
}

function later(a: string | null, b: string | null): string | null {
  if (a === null) return b
  if (b === null) return a
  return a >= b ? a : b
}

/** Add one request's response to the file's summary. */
export function addTrafficImportResponse(summary: TrafficImportSummary, response: TrafficLogImportResponse): TrafficImportSummary {
  const counts = new Map<TrafficLogLineIssue, number>()
  for (const entry of [...summary.issueCounts, ...response.issueCounts]) {
    counts.set(entry.reason, (counts.get(entry.reason) ?? 0) + entry.lines)
  }
  const next: TrafficImportSummary = {
    ...summary,
    parts: summary.parts + 1,
    // Null only while no request has parsed a line and the project has no log source.
    sourceId: response.sourceId ?? summary.sourceId,
    sourceCreated: summary.sourceCreated || response.sourceCreated,
    format: response.format,
    firstRequestAt: earlier(summary.firstRequestAt, response.firstRequestAt),
    lastRequestAt: later(summary.lastRequestAt, response.lastRequestAt),
    recordedThrough: later(summary.recordedThrough, response.recordedThrough),
    issueCounts: trafficLogLineIssueSchema.options
      .filter(reason => (counts.get(reason) ?? 0) > 0)
      .map(reason => ({ reason, lines: counts.get(reason)! })),
    issues: [...summary.issues, ...response.issues].slice(0, TRAFFIC_LOG_IMPORT_ISSUE_SAMPLE_LIMIT),
  }
  if (response.socialReferralHits !== undefined) {
    next.socialReferralHits = (summary.socialReferralHits ?? 0) + response.socialReferralHits
  }
  for (const field of SUMMED_FIELDS) next[field] = summary[field] + response[field]
  return next
}

/**
 * Keep at most the line limit plus one non-space unit to signal overflow.
 * Excess whitespace is harmless until a later read makes it interior.
 */
function appendAccessLogFragment(pending: string | undefined, fragment: string): string {
  const limit = TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH
  const current = pending ?? ''
  if (current.length > limit) return current
  // An empty pending line already dropped oversized indentation. Keep
  // dropping it across reads so request boundaries never depend on read size.
  if (pending !== '' && current.length + fragment.length <= limit) return current + fragment

  const prefix = current.trimStart()
  const rest = prefix ? fragment : fragment.trimStart()
  const room = limit - prefix.length
  return prefix + rest.slice(0, room) + rest.slice(room).trimStart().charAt(0)
}

/** Read physical lines without LF, applying the server's limit after trimming. */
export async function* readAccessLogLines(input: AsyncIterable<string>): AsyncGenerator<string> {
  let pending: string | undefined
  for await (const data of input) {
    let start = 0
    while (start < data.length) {
      const newline = data.indexOf('\n', start)
      const end = newline === -1 ? data.length : newline
      pending = appendAccessLogFragment(pending, data.slice(start, end))
      if (newline === -1) break
      yield pending
      pending = undefined
      start = newline + 1
    }
  }
  if (pending !== undefined) yield pending
}
