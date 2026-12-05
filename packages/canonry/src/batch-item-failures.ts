import { batchItemRefusal, type BatchItemErrorCode } from '@canonry/canonry-contracts'
import { type CliExitCode, CliError, errorCodeFor, exitCodeFor, mostSevereExitCode } from './cli-error.js'

/** One item a batch endpoint answered 200 for but did not do, as the CLI reports it. */
export interface FailedBatchItem {
  code: string
  exitCode: CliExitCode
  error: string
}

/**
 * The code and exit code one failed item counts as. The item's code from the
 * server goes through `exitCodeFor` exactly as a refused request's would: a
 * code whose status is below 500 is the caller's to fix (exit 1), anything
 * else may pass on a retry (exit 2). A server that predates per-item codes
 * sends none, and such an item counts as any unclassified failure does
 * (`CLI_ERROR`, exit 2).
 */
export function failedItemOutcome(code: BatchItemErrorCode | undefined, error: string): Pick<FailedBatchItem, 'code' | 'exitCode'> {
  const refusal = code ? batchItemRefusal(code, error) : undefined
  return { code: errorCodeFor(refusal), exitCode: exitCodeFor(refusal) }
}

/**
 * The text line for a failed indexing request the provider never took, or
 * null for every other item. Only `sent: false` changes what a person does
 * next: asking again cannot submit the URL twice. `sent: true` covers a
 * refusal and a failure the provider may have acted on, so "yes" would claim
 * more than is known; it prints nothing, as does a server older than the
 * field. JSON output carries the field whenever the server sent it.
 */
export function itemSentLine(sent: boolean | undefined): string | null {
  return sent === false ? '  Sent: no (asking again cannot submit it twice)' : null
}

/**
 * What a batch command throws after printing its results when some items
 * failed: its own `*_INCOMPLETE` code, the exit code of the most severe failed
 * item (2 if any may pass on a retry, otherwise 1), and every failed item with
 * its code in `details.failed`. Exit 0 means every item succeeded.
 *
 * The message names each failed item, one clause per distinct code and reason
 * so a reason many items share is said once. The display message for a person
 * only counts them by code: the command has already printed each one.
 */
export function batchIncompleteError<T extends FailedBatchItem>(options: {
  code: string
  project: string
  total: number
  failed: readonly T[]
  /** The item's name in the message: its URL, sitemap URL, or slug. */
  labelOf: (item: T) => string
  /** What each item was, singular and plural: `['Bing submission', 'Bing submissions']`. */
  noun: readonly [string, string]
}): CliError {
  const { failed, total, noun } = options
  const nounFor = (count: number) => (count === 1 ? noun[0] : noun[1])
  const groups = new Map<string, T[]>()
  for (const item of failed) {
    const key = `${item.code}: ${item.error}`
    groups.set(key, [...(groups.get(key) ?? []), item])
  }
  const reasons = [...groups].map(([reason, items]) =>
    items.length === 1 ? `${options.labelOf(items[0]!)}: ${reason}` : `${items.length} ${nounFor(items.length)}: ${reason}`,
  )
  const countsByCode = new Map<string, number>()
  for (const item of failed) countsByCode.set(item.code, (countsByCode.get(item.code) ?? 0) + 1)
  const counts = [...countsByCode].map(([code, count]) => `${count} ${code}`).join(', ')
  const head = `${failed.length} of ${total} ${nounFor(total)} failed`
  return new CliError({
    code: options.code,
    message: `${head}: ${reasons.join('; ')}`,
    displayMessage: `Error: ${head} (${counts}).`,
    exitCode: mostSevereExitCode(failed.map(item => item.exitCode)),
    details: { project: options.project, total, failed },
  })
}
