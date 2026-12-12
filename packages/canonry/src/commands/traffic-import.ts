import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { createGunzip } from 'node:zlib'
import {
  AccessLogChunker,
  addTrafficImportResponse,
  emptyTrafficImportSummary,
  readAccessLogLines,
  TrafficLogLineIssues,
  type AccessLogChunk,
  type TrafficImportSummary,
  describeError,
  shellQuote,
  type TrafficLogFormat,
} from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { CliError, EXIT_SYSTEM_ERROR, isMachineFormat } from '../cli-error.js'
import { printJson } from '../cli-output.js'

export {
  addTrafficImportResponse,
  emptyTrafficImportSummary,
  readAccessLogLines,
  type TrafficImportSummary,
} from '@canonry/canonry-contracts'

function unreadableFile(project: string, file: string, error: unknown): CliError {
  return new CliError({
    code: 'TRAFFIC_IMPORT_FILE_UNREADABLE',
    message: `cannot read access log ${file}: ${describeError(error)}`,
    displayMessage: `Error: cannot read the access log "${file}": ${describeError(error)}`,
    details: { project, file },
  })
}

/**
 * The file's text, gunzipped when its first two bytes are the gzip magic. A
 * pipe (`--file <(zcat …)`) cannot be read at an offset, so the first bytes
 * are taken from the stream and replayed ahead of the rest.
 */
async function openAccessLog(project: string, file: string): Promise<Readable> {
  const raw = createReadStream(file)
  const chunks = raw[Symbol.asyncIterator]() as AsyncIterator<Buffer>
  const head: Buffer[] = []
  let headLength = 0
  let ended = false
  try {
    while (headLength < 2) {
      const next = await chunks.next()
      if (next.done) {
        ended = true
        break
      }
      head.push(next.value)
      headLength += next.value.length
    }
  } catch (error) {
    raw.destroy()
    throw unreadableFile(project, file, error)
  }
  const first = Buffer.concat(head)
  const gzip = first.length >= 2 && first[0] === 0x1f && first[1] === 0x8b
  async function* bytes(): AsyncGenerator<Buffer> {
    try {
      if (first.length > 0) yield first
      if (ended) return
      for (let next = await chunks.next(); !next.done; next = await chunks.next()) yield next.value
    } finally {
      raw.destroy()
    }
  }
  const source = Readable.from(bytes(), { objectMode: false })
  const stream = gzip ? source.pipe(createGunzip()) : source
  if (gzip) source.on('error', error => stream.destroy(error))
  stream.setEncoding('utf8')
  return stream
}

/** `text` ending in one full stop, so another sentence can follow it. */
function sentence(text: string): string {
  const trimmed = text.trimEnd()
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

function rerunCommand(project: string, file: string): string {
  return `canonry traffic import ${shellQuote(project)} --file ${shellQuote(file)}`
}

/**
 * A request failed after `throughLine` lines were imported. An API error keeps
 * its code, exit code and details; any other error is an interruption.
 */
function interrupted(project: string, summary: TrafficImportSummary, throughLine: number, error: unknown): unknown {
  if (summary.parts === 0) return error
  const progress = `Lines 1-${throughLine} were imported before this. Run \`${rerunCommand(project, summary.file)}\` again to finish; lines already imported are skipped.`
  const apiError = error instanceof CliError ? error : undefined
  return new CliError({
    code: apiError?.code ?? 'TRAFFIC_IMPORT_INTERRUPTED',
    message: `${sentence(apiError?.message ?? describeError(error))} ${progress}`,
    exitCode: apiError?.exitCode ?? EXIT_SYSTEM_ERROR,
    details: { ...apiError?.details, importedThroughLine: throughLine, progress: summary },
  })
}

/**
 * The file stopped reading (a truncated or corrupt gzip) after `throughLine`
 * lines, all of them sent. Running again reads the same bytes, so the file
 * must be replaced first.
 */
function unreadableAfter(project: string, summary: TrafficImportSummary, throughLine: number, error: unknown): CliError {
  if (summary.parts === 0) return unreadableFile(project, summary.file, error)
  const progress = `Lines 1-${throughLine} were imported; the rest of the file was not read. Replace the file with a complete copy, then run \`${rerunCommand(project, summary.file)}\`; lines already imported are skipped.`
  return new CliError({
    code: 'TRAFFIC_IMPORT_FILE_UNREADABLE',
    message: `${sentence(`cannot read access log ${summary.file} after line ${throughLine}: ${describeError(error)}`)} ${progress}`,
    displayMessage: `Error: ${sentence(`cannot read the access log "${summary.file}" after line ${throughLine}: ${describeError(error)}`)} ${progress}`,
    details: { project, file: summary.file, importedThroughLine: throughLine, progress: summary },
  })
}

/**
 * Import a web server access log (plain or gzip) into the project's
 * access-log traffic source. The file is read as a stream and sent in
 * requests the server bounds, one after another; lines with the same
 * timestamp stay in one request so identical lines are counted the same way
 * on every import. A failed request stops the import: re-running the same
 * command finishes it, because the server skips lines already imported. A
 * file that stops reading partway has the lines it gave sent first.
 */
export async function trafficImport(project: string, opts: {
  file: string
  logFormat: TrafficLogFormat
  format?: string
}): Promise<void> {
  const stream = await openAccessLog(project, opts.file)
  const client = createApiClient()
  let summary = emptyTrafficImportSummary(opts.file, opts.logFormat)
  let throughLine = 0
  const showProgress = !isMachineFormat(opts.format) && process.stderr.isTTY
  const send = async (chunk: Pick<AccessLogChunk, 'text' | 'firstLineNumber' | 'lines'>) => {
    const response = await client.trafficImport(project, {
      format: opts.logFormat,
      text: chunk.text,
      firstLineNumber: chunk.firstLineNumber,
    })
    summary = addTrafficImportResponse(summary, response)
    throughLine = chunk.firstLineNumber + chunk.lines - 1
    if (showProgress && summary.parts % 10 === 0) process.stderr.write(`  ${throughLine} lines sent…\n`)
  }

  const chunker = new AccessLogChunker()
  const lines = readAccessLogLines(stream)
  let readError: unknown
  let readFailed = false
  try {
    for (;;) {
      let next: IteratorResult<string>
      try {
        next = await lines.next()
      } catch (error) {
        // Stop reading, but still send the lines read so far.
        readError = error
        readFailed = true
        break
      }
      if (next.done) break
      for (const chunk of chunker.push(next.value)) await send(chunk)
    }
    for (const chunk of chunker.finish()) await send(chunk)
    // An empty file still answers with the source and its watermark.
    if (!readFailed && summary.parts === 0) await send({ text: '', firstLineNumber: 1, lines: 0 })
  } catch (error) {
    stream.destroy()
    throw interrupted(project, summary, throughLine, error)
  }
  if (readFailed) {
    stream.destroy()
    throw unreadableAfter(project, summary, throughLine, readError)
  }

  if (isMachineFormat(opts.format)) {
    printJson(summary)
    return
  }
  printTrafficImportSummary(project, summary)
}

function printTrafficImportSummary(project: string, summary: TrafficImportSummary): void {
  console.log(summary.sourceId === null
    ? `Read access log "${summary.file}" for "${project}": no line could be read, so no traffic source was created.`
    : `Imported access log "${summary.file}" into "${project}" (source ${summary.sourceId}${summary.sourceCreated ? ', created by this import' : ''}).`)
  console.log(`  Parts sent:       ${summary.parts}`)
  console.log(`  Lines read:       ${summary.linesRead}  (${summary.linesParsed} parsed, ${summary.linesSkipped} skipped)`)
  if (summary.issueCounts.length > 0) {
    console.log(`  Skipped lines:    ${summary.issueCounts.map(entry => `${entry.reason} ${entry.lines}`).join(', ')}`)
    console.log(`  First skipped:    ${summary.issues.slice(0, 5).map(issue => `line ${issue.lineNumber} (${issue.reason})`).join(', ')}`)
  }
  const clientNotFirst = summary.issueCounts.find(entry => entry.reason === TrafficLogLineIssues['client-address-not-first'])
  if (clientNotFirst) {
    console.log(`  Not read:         ${clientNotFirst.lines} lines put another field before the client address (Apache vhost_combined, or a forwarded-for list). Only lines that start with the client address are read; log in \`combined\`.`)
  }
  if (summary.selfTrafficExcluded > 0) {
    console.log(`  Self-traffic excl: ${summary.selfTrafficExcluded}  (Canonry's own tooling, not stored)`)
  }
  console.log(`  No AI or social evidence: ${summary.linesWithoutAiEvidence}  (browsers and other agents; not counted as hits)`)
  console.log(`  Imported:         ${summary.linesImported}`)
  console.log(`  Already imported: ${summary.linesDuplicate}  (skipped, never counted twice)`)
  if (summary.linesCoveredByOtherSource > 0) {
    console.log(`  Counted elsewhere: ${summary.linesCoveredByOtherSource}  (another traffic source already counted these requests; not stored)`)
  }
  console.log(`  Crawler hits:     ${summary.crawlerHits}`)
  console.log(`  AI user fetches:  ${summary.aiUserFetchHits}`)
  console.log(`  Likely fake agents: ${summary.aiUserFetchLikelyFakeHits}  (claimed an AI agent; not counted as AI user fetches)`)
  if (summary.aiUserFetchBrowserNonPageHits > 0) {
    console.log(`  Browser agent non-page: ${summary.aiUserFetchBrowserNonPageHits}  (files, data calls and form posts; only page loads count as AI user fetches)`)
  }
  console.log(`  AI referral hits: ${summary.aiReferralHits}`)
  if (summary.socialReferralHits !== undefined) console.log(`  Social requests:  ${summary.socialReferralHits}`)
  console.log(`  Unrecognized agents: ${summary.unrecognizedAgentHits}`)
  if (summary.firstRequestAt && summary.lastRequestAt) {
    console.log(`  Requests:         ${summary.firstRequestAt}  →  ${summary.lastRequestAt}`)
  }
  console.log(`  Recorded through: ${summary.recordedThrough ?? 'nothing yet'}`)
}
