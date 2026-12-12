import {
  IndexNowSubmissionOutcomes,
  indexNowOutcomeTookUrls,
  shellQuote,
  type IndexNowKeySetRequest,
  type IndexNowSubmissionOutcome,
  type IndexNowSubmissionRecordDto,
  type IndexNowSubmitRequest,
  type IndexNowSubmitResponseDto,
} from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { type CliExitCode, CliError, EXIT_SYSTEM_ERROR, EXIT_USER_ERROR, isMachineFormat, mostSevereExitCode } from '../cli-error.js'
import { printJson } from '../cli-output.js'

/** URLs a text listing shows per host; JSON output always carries all of them. */
const URLS_SHOWN_PER_HOST = 10

/** One part of a submission that did not go through, as `indexnow submit` reports it. */
export interface IndexNowSubmitProblem {
  code: 'INDEXNOW_URL_REJECTED' | 'INDEXNOW_KEY_FILE_FAILED' | 'INDEXNOW_REJECTED' | 'INDEXNOW_SUBMIT_FAILED'
  exitCode: CliExitCode
  /** The host for a key file or IndexNow failure; null for a refused URL. */
  host: string | null
  /** The refused URL; null for a host-level failure. */
  url: string | null
  urlCount: number
  error: string
}

function outcomeLabel(outcome: IndexNowSubmissionOutcome): string {
  switch (outcome) {
    case IndexNowSubmissionOutcomes.accepted: return 'accepted'
    case IndexNowSubmissionOutcomes['pending-key-validation']: return 'received, key file not checked yet'
    case IndexNowSubmissionOutcomes.rejected: return 'rejected'
    case IndexNowSubmissionOutcomes['rate-limited']: return 'too many requests'
    case IndexNowSubmissionOutcomes.failed: return 'failed'
  }
}

function statusLabel(httpStatus: number | null): string {
  return httpStatus === null ? 'no answer' : `HTTP ${httpStatus}`
}

function urlCount(count: number): string {
  return `${count} ${count === 1 ? 'URL' : 'URLs'}`
}

/**
 * What did not go through, one entry per refused URL, failed key file and
 * request IndexNow did not take. A refusal is the caller's to fix (exit 1);
 * a rate limit or a lost answer may pass later (exit 2). A dry run reports
 * only what would stop the real submission: refused URLs and key files.
 */
export function indexNowSubmitProblems(result: IndexNowSubmitResponseDto): IndexNowSubmitProblem[] {
  const problems: IndexNowSubmitProblem[] = result.rejected.map((rejected) => ({
    code: 'INDEXNOW_URL_REJECTED',
    exitCode: EXIT_USER_ERROR,
    host: null,
    url: rejected.url,
    urlCount: 1,
    error: rejected.message,
  }))
  for (const host of result.hosts) {
    if (!host.keyFile.ok) {
      problems.push({
        code: 'INDEXNOW_KEY_FILE_FAILED',
        exitCode: EXIT_USER_ERROR,
        host: host.host,
        url: null,
        urlCount: host.urls.length,
        error: host.keyFile.message,
      })
      continue
    }
    // Sending stops at the first request IndexNow does not take, so a host
    // has at most one; the URLs never sent after it count with it.
    const unsent = host.urls.length - host.submissions.reduce((total, sent) => total + sent.urlCount, 0)
    for (const submission of host.submissions) {
      if (indexNowOutcomeTookUrls(submission.outcome)) continue
      const refused = submission.outcome === IndexNowSubmissionOutcomes.rejected
      problems.push({
        code: refused ? 'INDEXNOW_REJECTED' : 'INDEXNOW_SUBMIT_FAILED',
        exitCode: refused ? EXIT_USER_ERROR : EXIT_SYSTEM_ERROR,
        host: host.host,
        url: null,
        urlCount: submission.urlCount + unsent,
        error: `${statusLabel(submission.httpStatus)}${submission.message ? `: ${submission.message}` : ''}`,
      })
    }
  }
  return problems
}

/** The error `indexnow submit` exits with after printing, or null when everything went through. */
export function indexNowSubmitError(project: string, result: IndexNowSubmitResponseDto): CliError | null {
  const problems = indexNowSubmitProblems(result)
  if (problems.length === 0) return null
  const affected = problems.reduce((total, problem) => total + problem.urlCount, 0)
  const considered = result.summary.rejected + result.summary.selected
  const verb = result.dryRun ? 'would not be sent' : affected === 1 ? 'was not accepted' : 'were not accepted'
  const counts = new Map<string, number>()
  for (const problem of problems) counts.set(problem.code, (counts.get(problem.code) ?? 0) + 1)
  const reasons = problems.map((problem) => `${problem.url ?? problem.host}: ${problem.code}: ${problem.error}`)
  const head = `${affected} of ${urlCount(considered)} ${verb}`
  return new CliError({
    code: 'INDEXNOW_SUBMIT_INCOMPLETE',
    message: `${head}: ${reasons.join('; ')}`,
    displayMessage: `Error: ${head} (${[...counts].map(([code, count]) => `${count} ${code}`).join(', ')}).`,
    exitCode: mostSevereExitCode(problems.map((problem) => problem.exitCode)),
    details: { project, dryRun: result.dryRun, summary: result.summary, problems },
  })
}

function printSubmission(submission: IndexNowSubmissionRecordDto): void {
  const detail = submission.message ? `: ${submission.message}` : ''
  console.log(`  Sent ${urlCount(submission.urlCount)}: ${outcomeLabel(submission.outcome)} (${statusLabel(submission.httpStatus)})${detail}`)
}

function printSubmitResult(project: string, result: IndexNowSubmitResponseDto): void {
  const { summary } = result
  console.log(`IndexNow submission for ${project}${result.dryRun ? ' (dry run: nothing sent)' : ''}`)
  if (result.sitemapUrl) {
    console.log(`Source: ${result.sitemapUrl}${result.since ? `, changed since ${result.since}` : ''}`)
  }
  const filtered = [
    summary.unchanged > 0 ? `${summary.unchanged} unchanged` : null,
    summary.withoutLastmod > 0 ? `${summary.withoutLastmod} without lastmod` : null,
    summary.rejected > 0 ? `${summary.rejected} refused` : null,
  ].filter((part): part is string => part !== null)
  console.log(`Found ${urlCount(summary.found)}${filtered.length > 0 ? `: ${filtered.join(', ')}, ${summary.selected} selected` : ''}`)

  for (const host of result.hosts) {
    console.log()
    console.log(host.keyFile.ok ? `${host.host}: key file OK (${host.keyFile.url})` : `${host.host}: key file failed: ${host.keyFile.message}`)
    if (result.dryRun || !host.keyFile.ok) {
      console.log(`  ${result.dryRun && host.keyFile.ok ? 'Would send' : 'Not sent'}: ${urlCount(host.urls.length)}`)
      for (const url of host.urls.slice(0, URLS_SHOWN_PER_HOST)) console.log(`    ${url}`)
      if (host.urls.length > URLS_SHOWN_PER_HOST) console.log(`    and ${host.urls.length - URLS_SHOWN_PER_HOST} more (--format json lists them all)`)
      continue
    }
    for (const submission of host.submissions) printSubmission(submission)
    const unsent = host.urls.length - host.submissions.reduce((total, sent) => total + sent.urlCount, 0)
    if (unsent > 0) console.log(`  Not sent: ${urlCount(unsent)} (stopped after the request above)`)
  }

  if (result.rejected.length > 0) {
    console.log()
    console.log('Refused before sending:')
    for (const rejected of result.rejected) console.log(`  ${rejected.url}: ${rejected.message}`)
  }

  console.log()
  if (result.dryRun) {
    console.log(`Would send ${urlCount(summary.notSent - notSentForKeyFiles(result))}.`)
    if (result.approvalDigest) {
      console.log(result.hosts.some(host => host.urls.length > URLS_SHOWN_PER_HOST)
        ? 'Preview with --format json to review every URL and get the approval digest.'
        : `After reviewing these URLs, replace --dry-run with --approval-digest ${result.approvalDigest}.`)
    }
  } else if (summary.selected === 0 && summary.rejected === 0) {
    console.log('Nothing to send.')
  } else {
    console.log(`Sent ${summary.sent}, accepted ${summary.accepted}, not sent ${summary.notSent}.`)
  }
}

function notSentForKeyFiles(result: IndexNowSubmitResponseDto): number {
  return result.hosts.reduce((total, host) => total + (host.keyFile.ok ? 0 : host.urls.length), 0)
}

export async function indexNowStatus(project: string, format?: string): Promise<void> {
  const status = await createApiClient().indexNowStatus(project)
  if (isMachineFormat(format)) {
    printJson(status)
    return
  }
  if (!status.configured) {
    console.log(`No IndexNow key is saved for ${project}. Save one with "canonry indexnow set-key ${shellQuote(project)} <key>".`)
    return
  }
  console.log(`IndexNow key: ${status.keyPreview}`)
  if (status.keyFileUrl) console.log(`Key file: ${status.keyFileUrl}`)
  if (status.keyLocation) console.log(`Custom key location: ${status.keyLocation}`)
  if (status.updatedAt) console.log(`Saved: ${status.updatedAt}`)
  const last = status.lastSubmission
  console.log(last
    ? `Last submission: ${last.submittedAt}, ${last.host}, ${urlCount(last.urlCount)}, ${outcomeLabel(last.outcome)} (${statusLabel(last.httpStatus)})`
    : 'Last submission: none')
  console.log(`Check the key file with "canonry doctor --project ${shellQuote(project)} --check indexnow.key-file".`)
}

export async function indexNowSetKey(project: string, key: string, opts: { keyLocation?: string; format?: string }): Promise<void> {
  const body: IndexNowKeySetRequest = { key }
  if (opts.keyLocation !== undefined) body.keyLocation = opts.keyLocation
  const status = await createApiClient().indexNowSetKey(project, body)
  if (isMachineFormat(opts.format)) {
    printJson(status)
    return
  }
  console.log(`Saved IndexNow key ${status.keyPreview} for ${project}.`)
  if (status.keyFileUrl) console.log(`The site must serve the key, and nothing else, at ${status.keyFileUrl}`)
  console.log(`Check it with "canonry doctor --project ${shellQuote(project)} --check indexnow.key-file".`)
}

export async function indexNowRemoveKey(project: string, format?: string): Promise<void> {
  const result = await createApiClient().indexNowRemoveKey(project)
  if (isMachineFormat(format)) {
    printJson(result)
    return
  }
  console.log(result.removed ? `Removed the IndexNow key for ${project}.` : `${project} had no IndexNow key.`)
}

export async function indexNowSubmit(project: string, opts: {
  urls: string[]
  sitemap: boolean
  sitemapUrl?: string
  since?: string
  approvalDigest?: string
  dryRun: boolean
  format?: string
}): Promise<void> {
  const body: IndexNowSubmitRequest = {}
  if (opts.urls.length > 0) body.urls = opts.urls
  if (opts.sitemap) body.sitemap = true
  if (opts.sitemapUrl !== undefined) body.sitemapUrl = opts.sitemapUrl
  if (opts.since !== undefined) body.since = opts.since
  if (opts.approvalDigest !== undefined) body.approvalDigest = opts.approvalDigest
  if (opts.dryRun) body.dryRun = true
  const result = await createApiClient().indexNowSubmit(project, body)
  if (isMachineFormat(opts.format)) printJson(result)
  else printSubmitResult(project, result)
  const error = indexNowSubmitError(project, result)
  if (error) throw error
}

export async function indexNowSubmissions(project: string, opts: { limit?: number; format?: string }): Promise<void> {
  const result = await createApiClient().indexNowSubmissions(project, opts.limit === undefined ? undefined : { limit: opts.limit })
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  if (result.submissions.length === 0) {
    console.log(`No IndexNow submissions recorded for ${project}.`)
    return
  }
  for (const submission of result.submissions) {
    const source = submission.sitemapUrl ? `sitemap ${submission.sitemapUrl}${submission.since ? ` since ${submission.since}` : ''}` : 'named URLs'
    console.log(`${submission.submittedAt}  ${submission.host}  ${urlCount(submission.urlCount)}  ${outcomeLabel(submission.outcome)} (${statusLabel(submission.httpStatus)})`)
    console.log(`  From ${source}${submission.message ? `. ${submission.message}` : ''}`)
  }
}
