import { AppError, CANONRY_COMMUNITY_LINKS, formatValidationIssues } from '@canonry/canonry-contracts'
import type { z } from 'zod'
/**
 * Output contract an agent can pick per call:
 *   text  — human-readable, decorated (default). Not a stable parse target.
 *   json  — one pretty-printed JSON document (the full envelope).
 *   jsonl — newline-delimited JSON: the command's primary collection, one
 *           self-contained record per line. The agent-friendly machine format —
 *           no envelope-key guessing, no `jq` flattening, greppable line by line.
 */
export type CliFormat = 'text' | 'json' | 'jsonl'

/**
 * True for the machine-readable formats (`json`, `jsonl`). Accepts a loose
 * `string | undefined` so command handlers (which type `format?: string`) can
 * gate their JSON-output branch on it: a command that doesn't *stream* a jsonl
 * collection should still emit its JSON document for `--format jsonl` rather
 * than falling through to decorated human text (a trap for an agent that asked
 * for machine output).
 */
export function isMachineFormat(format: string | undefined): boolean {
  return format === 'json' || format === 'jsonl'
}

/**
 * Exit codes follow a convention agents can branch on:
 *   0 = success
 *   1 = user error (bad input, not found, validation — do not retry)
 *   2 = system error (network, provider failure, internal — may retry)
 */
export const EXIT_USER_ERROR = 1
export const EXIT_SYSTEM_ERROR = 2
/** The exit code of a failed command. */
export type CliExitCode = typeof EXIT_USER_ERROR | typeof EXIT_SYSTEM_ERROR

type CliErrorOptions = {
  code: string
  message: string
  displayMessage?: string
  details?: Record<string, unknown>
  exitCode?: CliExitCode
}

export class CliError extends Error {
  readonly code: string
  readonly displayMessage?: string
  readonly details?: Record<string, unknown>
  readonly exitCode: CliExitCode

  constructor(options: CliErrorOptions) {
    super(options.message)
    this.name = 'CliError'
    this.code = options.code
    this.displayMessage = options.displayMessage
    this.details = options.details
    this.exitCode = options.exitCode ?? EXIT_USER_ERROR
  }
}

export function usageError(
  displayMessage: string,
  options?: {
    message?: string
    details?: Record<string, unknown>
  },
): CliError {
  const firstLine = displayMessage.split('\n', 1)[0] ?? 'Error: invalid command usage'
  return new CliError({
    code: 'CLI_USAGE_ERROR',
    message: options?.message ?? firstLine.replace(/^Error:\s*/, ''),
    displayMessage,
    details: options?.details,
  })
}

/**
 * Check input the caller supplied (a file, stdin or a flag value) against its
 * schema. A mismatch is the caller's to fix, so it refuses with
 * `VALIDATION_ERROR` and exit 1, as the API and the MCP tools do, and names
 * every field that failed. A raw `ZodError` would leave the CLI as `CLI_ERROR`
 * with exit 2, which tells an agent the CLI broke and a retry may help.
 *
 * `what` names the input in the message: `The measurement plan` reads
 * "The measurement plan is not valid: targets.0.stableKey: …".
 */
export function parseCliInput<TSchema extends z.ZodType>(
  schema: TSchema,
  input: unknown,
  what: string,
  details?: Record<string, unknown>,
): z.output<TSchema> {
  const parsed = schema.safeParse(input)
  if (parsed.success) return parsed.data
  const { issues } = parsed.error
  throw new CliError({
    code: 'VALIDATION_ERROR',
    message: `${what} is not valid: ${formatValidationIssues(issues)}`,
    // The MCP envelope's shape for the same refusal (`mcp/results.ts`).
    details: { ...details, issues: issues.map(issue => ({ path: issue.path.map(String).join('.'), message: issue.message })) },
  })
}

/**
 * Returns true if the error looks like "this endpoint doesn't exist on the server".
 * Used by clients that want to fall back to an older API path when talking to a
 * server predating a new composite endpoint. Narrow on 404/405 only — do NOT
 * treat other HTTP errors (auth, 500s, network) as a fallback signal.
 */
export function isEndpointMissing(err: unknown): boolean {
  if (!(err instanceof CliError)) return false
  const status = err.details?.httpStatus
  return status === 404 || status === 405
}

export function systemError(
  message: string,
  options?: {
    displayMessage?: string
    details?: Record<string, unknown>
  },
): CliError {
  return new CliError({
    code: 'CLI_SYSTEM_ERROR',
    message,
    displayMessage: options?.displayMessage,
    details: options?.details,
    exitCode: EXIT_SYSTEM_ERROR,
  })
}

/** Local AppErrors and HTTP responses must tell agents the same retry policy. */
export function httpExitCode(status: number): CliExitCode {
  return status < 500 ? EXIT_USER_ERROR : EXIT_SYSTEM_ERROR
}

/**
 * The exit code for an error a command threw. A `CliError` carries its own. An
 * `AppError` from contracts (`validationError`, `notFound`, …) is the caller's
 * mistake when its HTTP status is below 500, as it is on the API. Anything
 * else is a system failure, which an agent may retry.
 */
export function exitCodeFor(err: unknown): CliExitCode {
  if (err instanceof CliError) return err.exitCode
  if (err instanceof AppError) return httpExitCode(err.statusCode)
  return EXIT_SYSTEM_ERROR
}

/** The code an error a command threw reports: its own when it has one, else `CLI_ERROR`. */
export function errorCodeFor(err: unknown): string {
  return err instanceof CliError || err instanceof AppError ? err.code : 'CLI_ERROR'
}

/**
 * The exit code of a command that did several things and failed at some of
 * them: the most severe of the failed items' codes. A system failure (2, worth
 * retrying) outranks a refusal (1). A command none of whose items failed exits
 * 0 and does not ask.
 */
export function mostSevereExitCode(codes: Iterable<CliExitCode>): CliExitCode {
  for (const code of codes) if (code === EXIT_SYSTEM_ERROR) return EXIT_SYSTEM_ERROR
  return EXIT_USER_ERROR
}

export function printCliError(err: unknown, format: CliFormat): void {
  if (isMachineFormat(format)) {
    const envelope = err instanceof CliError || err instanceof AppError
      ? { error: { code: errorCodeFor(err), message: err.message, ...(err.details ? { details: err.details } : {}) } }
      : { error: { code: errorCodeFor(err), message: err instanceof Error ? err.message : 'An unexpected error occurred' } }
    // One line in json and jsonl alike: stderr is a stream of records (the
    // update notice and the setup nudge are one JSON line each), so an agent
    // reads it line by line and never reassembles a multi-line blob.
    console.error(JSON.stringify(envelope))
    return
  }

  if (err instanceof CliError && err.displayMessage) {
    console.error(err.displayMessage)
  } else if (err instanceof Error) {
    console.error(`Error: ${err.message}`)
  } else {
    console.error('An unexpected error occurred')
  }
  // A person at a terminal hitting something unexpected gets pointed at help.
  // Usage errors and machine formats never carry the hint.
  const unexpected = exitCodeFor(err) === EXIT_SYSTEM_ERROR
  if (unexpected && process.stderr.isTTY) {
    console.error(`\nNeed help? Run 'canonry support' or ask in the Canonry Discord: ${CANONRY_COMMUNITY_LINKS.discord}`)
  }
}
